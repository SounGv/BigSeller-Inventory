import 'dotenv/config';
import { withBigSellerPage } from '../src/utils/browser-runner.js';
import { ensureSessionValid } from '../src/bigseller/auth.js';
import { BigSellerSalesItemsReportPage, SALES_ITEMS_URL, type ChannelGroup } from '../src/bigseller/sales-items-report-page.js';
import { SheetsClient } from '../src/sheets/sheets-client.js';
import { logger } from '../src/utils/logger.js';

/**
 * Daily sales per channel group (online / offline / all without LockStock and claims) from BigSeller's own stats
 * report (the same call as sync:sales-summary) into the tab "สรุปยอดขายรายวัน", newest day first.
 *
 * The whole tab is replaced each run with the last SALES_DAILY_DAYS days (default 35), because BigSeller revises the
 * "effective sales" of past days afterwards (cancellations, refunds: 17 Nov 2026 fell by 744k after two weeks), so a day is
 * never final. Today is "ยังไม่มีข้อมูล" while BigSeller shows nothing for it (its stats do not count the current day).
 * Nothing is written when the scrape fails: the tab keeps its last good content. DRY_RUN=true prints the rows only.
 */
const TAB = process.env.SHEET_SALES_DAILY ?? 'สรุปยอดขายรายวัน';
const DAYS = Number(process.env.SALES_DAILY_DAYS ?? 35);
const CHANNELS: { key: ChannelGroup; label: string }[] = [
  { key: 'online', label: 'ออนไลน์' },
  { key: 'offline', label: 'ออฟไลน์' },
  { key: 'all_excl_lockstock', label: 'รวม (ไม่รวม LockStock/เคลม)' },
];
const HEADERS = ['วันที่', 'กลุ่มช่องทาง', 'ยอดขาย (บาท)', 'สถานะ', 'เวลาที่ดึง (เวลาไทย)', 'แหล่งข้อมูล'];

// local time of this machine, which is Asia/Bangkok (same assumption as sales-summary-service)
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const stamp = (d: Date) => `${iso(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

async function main() {
  const now = new Date();
  const today = iso(now);
  const days: string[] = [];
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    days.push(iso(d));
  }

  const rows: Record<string, string | number>[] = [];
  await withBigSellerPage('sync-sales-daily', async (page) => {
    await ensureSessionValid(page, SALES_ITEMS_URL);
    await page.goto(SALES_ITEMS_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    const report = new BigSellerSalesItemsReportPage(page);
    for (const date of days) {
      const perChannel = [];
      for (const c of CHANNELS) {
        perChannel.push({ c, s: await report.fetchDailySummary(c.key, date) });
        await page.waitForTimeout(700); // pace the requests (rate limit lessons from cancelled-orders-page.ts)
      }
      const noFigures = perChannel.every(({ s }) => !s.salesCount && !s.salesVolumeCount && !s.effectiveSalesAmount && !s.efficientsOrders);
      for (const { c, s } of perChannel) {
        const waiting = date === today && noFigures;
        rows.push({
          [HEADERS[0]]: date,
          [HEADERS[1]]: c.label,
          [HEADERS[2]]: waiting ? 'ยังไม่มีข้อมูล' : s.effectiveSalesAmount,
          [HEADERS[3]]: waiting ? 'BigSeller ยังไม่นับวันนี้' : date === today ? 'ชั่วคราว' : 'ล่าสุด (BigSeller ปรับย้อนหลังได้)',
          [HEADERS[4]]: stamp(new Date()),
          [HEADERS[5]]: 'BigSeller items.htm (sync:sales-daily)',
        });
      }
    }
  });

  if (rows.length !== days.length * CHANNELS.length) throw new Error(`expected ${days.length * CHANNELS.length} rows, got ${rows.length}`);
  rows.sort((a, b) => String(b[HEADERS[0]]).localeCompare(String(a[HEADERS[0]])));
  const sheets = await SheetsClient.create();
  await sheets.replaceAll(TAB, HEADERS, rows); // DRY_RUN=true only logs
  await logger.info(`sync:sales-daily: ${rows.length} row(s) for ${days[0]}..${today} into ${TAB}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
