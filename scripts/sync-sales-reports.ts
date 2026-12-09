import 'dotenv/config';
import { withBigSellerPage } from '../src/utils/browser-runner.js';
import { ensureSessionValid } from '../src/bigseller/auth.js';
import { BigSellerSalesStatisticsPage, ORDER_STATS_PAGE } from '../src/bigseller/sales-statistics-page.js';
import { SheetsClient } from '../src/sheets/sheets-client.js';
import {
  ORDER_REPORT_HEADERS, STORE_REPORT_HEADERS, diffAgainstSheet, orderDayToRecord, staleBlockRows, storeRowToRecord, thaiDateText,
  type DiffReport, type ReportRecord,
} from '../src/services/sales-reports-service.js';
import { logger } from '../src/utils/logger.js';

/**
 * Daily order reports (online / offline) and the per-shop report from BigSeller into the team report workbook:
 * tabs "รายงานคำสั่งซื้อ ออนไลน์ (BigSeller)", "รายงานคำสั่งซื้อ ออฟไลน์ (BigSeller)" and "รายงานร้านค้า (BigSeller)", the ones
 * the dashboard's sales pages read and that used to be pasted by hand. Same headers and date text, so Apps Script is unchanged.
 *
 * Order tabs: the last SALES_REPORT_DAYS days ending yesterday (default 3, BigSeller revises cancellations and refunds
 * afterwards) or SALES_REPORT_FROM / SALES_REPORT_TO for a backfill. Keyed by date: changed rows are overwritten in
 * place, new days appended, nothing deleted.
 * Shop tab: one block "first of the month .. yesterday" (or STORE_REPORT_FROM / STORE_REPORT_TO). Keyed by period + shop.
 * The block from an earlier run of the same month (same start, older end) is superseded and its rows are deleted.
 *
 * DRY_RUN is true unless set to false: prints the DryRun report and writes nothing. Nothing is written when a header
 * differs from the expected one or a fetch fails. After a real write every tab is read back and compared.
 */
const DRY_RUN = (process.env.DRY_RUN ?? 'true').toLowerCase() === 'true';
const DAYS = Number(process.env.SALES_REPORT_DAYS ?? 3);
const TABS = {
  online: { tab: process.env.SHEET_ORDER_REPORT_ONLINE ?? 'รายงานคำสั่งซื้อ ออนไลน์ (BigSeller)', group: process.env.ORDER_GROUP_ONLINE ?? 'ONLINE SHP TIK LAZ' },
  offline: { tab: process.env.SHEET_ORDER_REPORT_OFFLINE ?? 'รายงานคำสั่งซื้อ ออฟไลน์ (BigSeller)', group: process.env.ORDER_GROUP_OFFLINE ?? 'OFFLINE ALL' },
  store: { tab: process.env.SHEET_STORE_REPORT ?? 'รายงานร้านค้า (BigSeller)' },
};
const quoted = (name: string) => `'${name.replace(/'/g, "''")}'`;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function windows() {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const to = process.env.SALES_REPORT_TO ?? iso(yesterday);
  const fromDate = new Date(`${to}T12:00:00`);
  fromDate.setDate(fromDate.getDate() - (DAYS - 1));
  const storeTo = process.env.STORE_REPORT_TO ?? to;
  return {
    orders: { from: process.env.SALES_REPORT_FROM ?? iso(fromDate), to },
    store: { from: process.env.STORE_REPORT_FROM ?? `${storeTo.slice(0, 8)}01`, to: storeTo },
  };
}

function assertHeader(stored: string[][], expected: readonly string[], tab: string) {
  const header = (stored[0] ?? []).map((h) => String(h ?? '').trim());
  const missing = expected.filter((h) => !header.includes(h));
  if (missing.length > 0) throw new Error(`Tab "${tab}" is missing expected header(s): ${missing.join(', ')}. Nothing written.`);
}

function printReport(label: string, tab: string, report: DiffReport, extra: Record<string, unknown> = {}) {
  console.log(JSON.stringify({
    tab: label, sheet: tab, dry_run: DRY_RUN, rows_in: report.rows_in, matched: report.matched, to_insert: report.to_insert.length,
    to_update: report.to_update.length, skipped: report.skipped, duplicate_count: report.duplicate_count, ...extra,
    sample_diff: report.to_update.slice(0, 3).map((d) => ({ key: d.key, row: d.rowNumber, changed: d.changed.slice(0, 4) })),
    sample_insert: report.to_insert.slice(0, 3),
  }, null, 2));
}

async function main() {
  const teamSheetId = process.env.TEAM_REPORT_SPREADSHEET_ID;
  if (!teamSheetId) throw new Error('TEAM_REPORT_SPREADSHEET_ID is not set in .env');
  const win = windows();

  let online: ReportRecord[] = [];
  let offline: ReportRecord[] = [];
  let store: ReportRecord[] = [];
  await withBigSellerPage('sync-sales-reports', async (page) => {
    await ensureSessionValid(page, ORDER_STATS_PAGE);
    const api = new BigSellerSalesStatisticsPage(page);
    online = (await api.fetchOrderDays(TABS.online.group, win.orders.from, win.orders.to)).map(orderDayToRecord);
    offline = (await api.fetchOrderDays(TABS.offline.group, win.orders.from, win.orders.to)).map(orderDayToRecord);
    store = (await api.fetchStoreTable(win.store.from, win.store.to)).map((row) => storeRowToRecord(row, win.store.from, win.store.to));
  });

  const sheets = await SheetsClient.create(teamSheetId);
  const jobs = [
    { label: 'online', tab: TABS.online.tab, rows: online, headers: ORDER_REPORT_HEADERS, keys: ['วันที่'] },
    { label: 'offline', tab: TABS.offline.tab, rows: offline, headers: ORDER_REPORT_HEADERS, keys: ['วันที่'] },
    { label: 'store', tab: TABS.store.tab, rows: store, headers: STORE_REPORT_HEADERS, keys: ['ช่วงเริ่มต้น', 'ช่วงสิ้นสุด', 'ชื่อเล่นร้านค้าใน BigSeller'] },
  ];

  const plans = [];
  for (const job of jobs) {
    const stored = await sheets.readAll(quoted(job.tab));
    assertHeader(stored, job.headers, job.tab);
    const report = diffAgainstSheet(stored, job.rows, job.headers, job.keys);
    const stale = job.label === 'store' ? staleBlockRows(stored, thaiDateText(win.store.from), thaiDateText(win.store.to)) : [];
    const window = job.label === 'store' ? `${win.store.from} .. ${win.store.to}` : `${win.orders.from} .. ${win.orders.to}`;
    printReport(job.label, job.tab, report, { window, ...(job.label === 'store' ? { stale_rows_to_delete: stale.length, stale_row_numbers: stale.slice(0, 5) } : {}) });
    plans.push({ job, report, stale });
  }

  if (DRY_RUN) {
    await logger.info('[DRY_RUN] nothing written');
    return;
  }

  for (const { job, report } of plans) {
    const changed = [...report.to_insert, ...report.to_update.map((u) => job.rows.find((r) => job.keys.map((k) => String(r[k] ?? '').trim()).join('::') === u.key)!)];
    if (changed.length === 0) continue;
    await sheets.upsertRows(quoted(job.tab), changed, { headers: [...job.headers], keyColumns: job.keys });
  }

  // Superseded month-to-date shop block, re-read just before deleting so the row numbers are current.
  const storeJob = jobs[2];
  const freshStore = await sheets.readAll(quoted(storeJob.tab));
  const stale = staleBlockRows(freshStore, thaiDateText(win.store.from), thaiDateText(win.store.to));
  if (stale.length > 0) await sheets.deleteRows(storeJob.tab, stale); // deleteRows looks the tab up by its plain title, unlike the A1 ranges

  // Read back every tab: every incoming row must now equal what is stored, and no superseded block may remain.
  for (const job of jobs) {
    const after = await sheets.readAll(quoted(job.tab));
    const check = diffAgainstSheet(after, job.rows, job.headers, job.keys);
    if (check.to_insert.length > 0 || check.to_update.length > 0) {
      throw new Error(`Read-back mismatch in "${job.tab}": ${check.to_insert.length} missing, ${check.to_update.length} different`);
    }
    if (job.label === 'store' && staleBlockRows(after, thaiDateText(win.store.from), thaiDateText(win.store.to)).length > 0) {
      throw new Error('Read-back: superseded shop block still present');
    }
  }
  await logger.info('sync:sales-reports wrote and read back OK');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
