import 'dotenv/config';
import fs from 'node:fs';
import * as XLSX from 'xlsx';
import { SheetsClient } from '../src/sheets/sheets-client.js';
import { withBigSellerPage } from '../src/utils/browser-runner.js';
import { BigSellerMovingGoodsPage } from '../src/bigseller/moving-goods-page.js';
import { MOVE_IMPORT_HEADERS } from '../src/services/move-export-service.js';
import { acquireBigSellerSessionLock } from '../src/utils/bigseller-session-lock.js';
import { humanDelay } from '../src/utils/human-delay.js';

/** One-off: leftover cartons at ZZZZ-01 -> pick positions, one document per pallet layer (top layer first), remark = pick position names. Never sends LINE. */
const LAYERS: [string, string[]][] = [['D1',['50998:8','90813:27']],['D2',['25845','45091']],['D3',['80731','16171']],['D4',['40816:16','80431']],['D5',['60147','45577']],['D6',['85779:7','40705']],['D7',['35254','20201']],['D8',['50631','20194']]];
const DRY = process.env.DRY === '1';
const dir = 'output/pallet4-moves'; fs.mkdirSync(dir, { recursive: true });
const sheets = await SheetsClient.create();
const rows = (await sheets.readAll('DB_LOCATION_CURRENT')).slice(1);
const docs: { id: string; file: string; remark: string; n: number; detail: string }[] = [];
const rowKey = (p: string) => (/^(3B|01U)-/.test(p) ? p.split('-').slice(0, 2).join('-') : p.split('-')[0]);
type E = { rank: number; layer: string; sku: string; qty: number; target: string };
const entries: E[] = []; const skipped: string[] = []; const room = new Map<string, number>();
LAYERS.forEach(([layer, items], rank) => { for (const it of items) {
  const [sku, q] = it.split(':');
  const z = rows.find((r) => r[0].toLowerCase() === sku.toLowerCase() && r[3] === 'ZZZZ-01');
  const pick = rows.filter((r) => r[0] === z?.[0] && r[4] === 'ตำแหน่งหยิบสินค้า' && r[3] !== 'ZZZZ-01');
  if (!z || pick.length !== 1) throw new Error(`${layer} ${sku}: ZZZZ-01=${!!z} pick=${pick.length}`);
  const now = Number(pick[0][5]), max = Number(pick[0][9]);
  const want = q ? Number(q) : Number(z[5]);
  const key = z[0] + '|' + pick[0][3];
  if (!room.has(key)) room.set(key, /^01U-/.test(pick[0][3]) ? Infinity : max > 0 ? Math.max(0, max - now) : Infinity); // max not set -> no cap, flagged
  const qty = Math.min(want, room.get(key)!); room.set(key, room.get(key)! - qty);
  const info = `${layer} ${z[0]} -> ${pick[0][3]} now=${now} max=${max || 'NONE'} ZZZZ-01 wants ${want} move ${qty}`;
  if (qty < want) skipped.push(info + (qty === 0 ? ' (SKIPPED)' : ' (CAPPED)'));
  if (qty > 0) entries.push({ rank, layer, sku: z[0], qty, target: pick[0][3] });
} });
const groups = new Map<string, E[]>();
for (const e of entries) { const k = rowKey(e.target); groups.set(k, [...(groups.get(k) ?? []), e]); }
// documents ordered by their topmost (lowest rank) carton; rows inside a document also top-first
const ordered = [...groups.entries()].sort((x, y) => x[1][0].rank - y[1][0].rank);
for (const [key, es] of ordered) {
  const aoa: (string|number)[][] = [[...MOVE_IMPORT_HEADERS], ...es.map((e) => [e.sku, '', 'ZZZZ-01', e.qty, e.target, e.qty])];
  const file = `${dir}/${String(docs.length + 1).padStart(2, '0')}_${key}.xlsx`;
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'SKU'); XLSX.writeFile(wb, file);
  docs.push({ id: key, file, remark: [...new Set(es.map((e) => e.target))].join(', '), n: es.length, detail: es.map((e) => `${e.layer}:${e.sku}x${e.qty}`).join(' ') });
}
console.log(['--- CAPPED/SKIPPED by max ---', ...skipped, '--- DOCS ---'].join(String.fromCharCode(10)));
console.log(docs.map((d) => `${d.id}\t${d.n} rows\t${d.remark}`).join('\n'));
if (DRY) process.exit(0);

const release = await acquireBigSellerSessionLock('create-zzzz01-moves', 6 * 60 * 1000);
if (!release) throw new Error('BigSeller session busy');
const done: string[] = [];
try {
  await withBigSellerPage('create-zzzz01-moves', async (page) => {
    const mg = new BigSellerMovingGoodsPage(page); await mg.goto(); await mg.selectWarehouse('STOCK_5');
    const seen = new Set<string>(); const init = await mg.getMostRecentDocumentNumber().catch(() => null); if (init) seen.add(init);
    for (const d of docs) {
     try {
      if (done.includes(d.id)) continue;
      let r: { ok: boolean; message: string };
      try { r = await mg.importZoneFile(d.file); } catch (e) { r = { ok: false, message: (e as Error).message }; } // never rethrow: outer retry would duplicate
      console.log(`${r.ok ? '[OK]' : '[FAIL]'} ${d.id}: ${r.message}`);
      if (!r.ok) { console.log('ABORT at first failure'); return; }
      done.push(d.id);
      const no = await mg.waitForUnseenDocument(seen); if (no) seen.add(no);
      console.log(`   doc ${no ?? '?'} remark="${d.remark}"`);
      let ok = false;
      for (let attempt = 1; attempt <= 3 && no && !ok; attempt++) {
        try {
          if ((await mg.getMostRecentDocumentNumber()) === no) await mg.setRemarkOnMostRecentDocument(d.remark);
        } catch (e) { console.log('   remark error: ' + (e as Error).message); }
        try { await mg.goto(); await mg.selectWarehouse('STOCK_5'); } catch { /* verification only */ } await page.waitForTimeout(2000);
        const txt = await page.locator('body').innerText();
        const block = txt.split(/(?=REUJRd+	)/).find((b) => b.startsWith(no)) ?? '';
        ok = block.includes(d.remark);
        if (!ok) console.log(`   remark not visible yet (attempt ${attempt})`);
      }
      console.log(ok ? '   remark verified' : '   REMARK MISSING - fix by hand: ' + d.id);
      await humanDelay(800, 1500);
     } catch (e) { console.log('ABORT (error after doc step): ' + (e as Error).message); return; }
    }
  });
} finally { release(); }
console.log(`created ${done.length}/${docs.length}`);
