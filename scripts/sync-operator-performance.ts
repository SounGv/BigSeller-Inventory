import 'dotenv/config';
import { withBigSellerPage } from '../src/utils/browser-runner.js';
import { ensureSessionValid } from '../src/bigseller/auth.js';
import { BigSellerOperatorPerformancePage, OPERATOR_PERFORMANCE_URL } from '../src/bigseller/operator-performance-page.js';
import { SheetsClient } from '../src/sheets/sheets-client.js';
import {
  OPERATOR_PERFORMANCE_EXPORT_HEADERS,
  buildOperatorPerformanceDryRunReport,
  buildOperatorPerformanceKey,
  parseOperatorPerformanceRow,
  type OperatorPerformanceRow,
} from '../src/services/operator-performance-service.js';
import { logger } from '../src/utils/logger.js';

/**
 * Work per person per day (BigSeller "รายงานผลการทำงาน") into the tab "ผลงานพนักงาน (BigSeller)" of the team
 * report workbook, which the dashboard page "ผลงานรายคน" reads. Same columns and date text as the export that
 * used to be pasted by hand, so Apps Script needs no change.
 *
 * Window: the last OPERATOR_PERFORMANCE_DAYS days ending yesterday (default 3: BigSeller revises a day's counts a
 * little afterwards), or an explicit OPERATOR_PERFORMANCE_FROM / OPERATOR_PERFORMANCE_TO (YYYY-MM-DD) for a backfill.
 * Rows are keyed date + operator: a changed row is overwritten in place, a new one is appended, nothing is deleted.
 * DRY_RUN is true unless set to false: it prints the DryRun report and writes nothing. Nothing is written when the
 * scrape fails. After a real write the tab is read back and every written row is compared.
 */
const TAB = process.env.SHEET_OPERATOR_PERFORMANCE ?? 'ผลงานพนักงาน (BigSeller)';
const DAYS = Number(process.env.OPERATOR_PERFORMANCE_DAYS ?? 3);
const DRY_RUN = (process.env.DRY_RUN ?? 'true').toLowerCase() === 'true';
const KEY_COLUMNS = ['วันที่', 'โอเปอเรเตอร์'];
const NAME_TAB = process.env.SHEET_OPERATOR_NAMES ?? 'รายชื่อพนักงาน (BigSeller)';
// A tab name with spaces or brackets must be quoted inside an A1 range.
const quoted = (name: string) => `'${name.replace(/'/g, "''")}'`;

// local time of this machine, which is Asia/Bangkok (same assumption as sync-sales-daily)
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function windowToPull(): { from: string; to: string } {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const to = process.env.OPERATOR_PERFORMANCE_TO ?? iso(yesterday);
  if (process.env.OPERATOR_PERFORMANCE_FROM) return { from: process.env.OPERATOR_PERFORMANCE_FROM, to };
  const from = new Date(`${to}T12:00:00`);
  from.setDate(from.getDate() - (DAYS - 1));
  return { from: iso(from), to };
}

async function main() {
  const teamSheetId = process.env.TEAM_REPORT_SPREADSHEET_ID;
  if (!teamSheetId) throw new Error('TEAM_REPORT_SPREADSHEET_ID is not set in .env (the team report workbook, not GOOGLE_SHEETS_SPREADSHEET_ID)');
  const { from, to } = windowToPull();

  let incoming: Record<string, string>[] = [];
  await withBigSellerPage('sync-operator-performance', async (page) => {
    await ensureSessionValid(page, OPERATOR_PERFORMANCE_URL);
    incoming = await new BigSellerOperatorPerformancePage(page).fetchRows(from, to);
  });

  const sheets = await SheetsClient.create(teamSheetId);
  let stored: string[][] | null = null;
  try {
    stored = await sheets.readAll(quoted(TAB));
  } catch {
    stored = null; // tab not created yet
  }

  const existingByKey = new Map<string, OperatorPerformanceRow>();
  if (stored && stored.length > 1) {
    const header = stored[0].map((h) => String(h ?? '').trim());
    for (const cells of stored.slice(1)) {
      const raw: Record<string, string> = {};
      header.forEach((h, i) => (raw[h] = String(cells[i] ?? '')));
      const parsed = parseOperatorPerformanceRow(raw);
      if (parsed.ok) existingByKey.set(buildOperatorPerformanceKey(parsed.row), parsed.row);
    }
  }

  // Accounts the dashboard cannot turn into a name: the Apps Script drops their work, so say so here.
  const namedAccounts = new Set((await sheets.readAll(quoted(NAME_TAB))).slice(1).map((cells) => String(cells[0] ?? '').trim()).filter(Boolean));
  const accountsWithoutName = [...new Set(incoming.map((raw) => String(raw['โอเปอเรเตอร์'] ?? '').trim()))].filter((op) => op && op !== '-' && !namedAccounts.has(op));

  const report = buildOperatorPerformanceDryRunReport(incoming, existingByKey);
  const { writable, sample_diff: sampleDiff, ...summary } = report;
  console.log(JSON.stringify({
    window: `${from} .. ${to}`, tab: TAB, tab_exists: stored !== null, dry_run: DRY_RUN, rows_to_write: writable.length, ...summary,
    sample_diff: sampleDiff.map((d) => ({ key: d.key, existing: d.existing ? 'row stored' : null, pick_parcels: d.incoming.metrics.pickParcels, pack_parcels: d.incoming.metrics.packParcels })),
    days: [...new Set(writable.map((r) => r.date))].length, accounts_without_name: accountsWithoutName,
  }, null, 2));
  if (report.rejected.length > 0) throw new Error(`${report.rejected.length} row(s) rejected, nothing written`);
  if (DRY_RUN || writable.length === 0) {
    await logger.info(DRY_RUN ? '[DRY_RUN] nothing written' : 'nothing new or changed');
    return;
  }
  if (stored === null) throw new Error(`Tab "${TAB}" does not exist in the team workbook. Create it with the export headers first.`);

  // The tab keeps the date as the text BigSeller prints ("07 ก.ย. 2026"); rebuild it from the scraped rows.
  const rawByKey = new Map<string, Record<string, string>>();
  for (const raw of incoming) {
    const parsed = parseOperatorPerformanceRow(raw);
    if (parsed.ok) rawByKey.set(buildOperatorPerformanceKey(parsed.row), raw);
  }
  const records = writable.map((row) => {
    const raw = rawByKey.get(buildOperatorPerformanceKey(row))!;
    const record: Record<string, string | number> = { 'วันที่': raw['วันที่'], 'โอเปอเรเตอร์': row.operator };
    for (const header of OPERATOR_PERFORMANCE_EXPORT_HEADERS.slice(2)) record[header] = Number(String(raw[header] ?? '').replace(/,/g, '') || 0);
    return record;
  });
  await sheets.upsertRows(quoted(TAB), records, { headers: [...OPERATOR_PERFORMANCE_EXPORT_HEADERS], keyColumns: KEY_COLUMNS });

  // Read back every written row and compare, as the data-safety rule requires.
  const after = await sheets.readAll(quoted(TAB));
  const header = after[0].map((h) => String(h ?? '').trim());
  const readBack = new Map<string, OperatorPerformanceRow>();
  for (const cells of after.slice(1)) {
    const raw: Record<string, string> = {};
    header.forEach((h, i) => (raw[h] = String(cells[i] ?? '')));
    const parsed = parseOperatorPerformanceRow(raw);
    if (parsed.ok) readBack.set(buildOperatorPerformanceKey(parsed.row), parsed.row);
  }
  const bad = writable.filter((row) => {
    const got = readBack.get(buildOperatorPerformanceKey(row));
    return !got || Object.keys(row.metrics).some((k) => got.metrics[k] !== row.metrics[k]);
  });
  if (bad.length > 0) throw new Error(`Read-back mismatch for ${bad.length} row(s), first: ${buildOperatorPerformanceKey(bad[0])}`);
  await logger.info(`sync:operator-performance wrote ${writable.length} row(s), read back OK`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
