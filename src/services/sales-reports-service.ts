/**
 * Rows for the three report tabs the team workbook used to get by hand-pasting BigSeller exports:
 * "รายงานคำสั่งซื้อ ออนไลน์/ออฟไลน์ (BigSeller)" (one row per day) and "รายงานร้านค้า (BigSeller)" (one row per shop per
 * period). Headers are the exact export headers the Apps Script parsers match on, so the dashboard needs no change.
 * The API field behind each column was checked against rows already in the tabs on 2026-12-09 (offline 6 Nov: 2,179,824.23
 * and 85 orders match to the satang; online and per-shop figures differ slightly because BigSeller revises cancellations
 * and refunds after the day).
 */

export const ORDER_REPORT_HEADERS = [
  'วันที่', 'ยอดขายของคำสั่งซื้อที่มีผล', 'คำสั่งซื้อที่มีผล', 'คำสั่งซื้อทั้งหมด', 'จำนวนพัสดุ', 'รายได้รวม',
  'เงินอุดหนุนจากผู้ขาย', 'ยอดขายสินค้า', 'ราคาสินค้าเดิม', 'ยอดขาย', 'จำนวนคำสั่งซื้อที่คืนเงิน', 'คำสั่งซื้อที่คืนเงิน',
  'ลูกค้าที่คืนเงิน', 'อัตราการคืนเงิน', 'ยอดเงินคำสั่งซื้อที่ยกเลิก', 'คำสั่งซื้อที่ยกเลิก', 'ยอดขายเฉลี่ยต่อคำสั่งซื้อ', 'โค้ดส่วนลด',
] as const;

export const STORE_REPORT_HEADERS = [
  'ช่วงเริ่มต้น', 'ช่วงสิ้นสุด', 'ชื่อเล่นร้านค้าใน BigSeller', 'ยอดขายของคำสั่งซื้อที่มีผล', 'คำสั่งซื้อที่มีผล', 'รายได้รวม',
  'เงินอุดหนุนจากผู้ขาย', 'ราคาสินค้าเดิม', 'ยอดขาย', 'ยอดขายสินค้า', 'คำสั่งซื้อทั้งหมด', 'จำนวนพัสดุ', 'ลูกค้า',
  'จำนวนคำสั่งซื้อที่คืนเงิน', 'คำสั่งซื้อที่คืนเงิน', 'ลูกค้าที่คืนเงิน', 'ยอดขายเฉลี่ยต่อลูกค้า', 'คำสั่งซื้อที่ยกเลิก',
  'ยอดเงินคำสั่งซื้อที่ยกเลิก',
] as const;

export type ReportRecord = Record<string, string | number>;
type ApiRow = Record<string, unknown>;

const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

const money = (value: unknown): number => Math.round((Number(value) || 0) * 100) / 100;
const count = (value: unknown): number => Math.round(Number(value) || 0);

/** "2026-12-08" -> "08 ธ.ค. 2026", the date text BigSeller prints and the Apps Script reads (Gregorian year). */
export function thaiDateText(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day) throw new Error(`thaiDateText: not a YYYY-MM-DD date: "${isoDate}"`);
  return `${String(day).padStart(2, '0')} ${THAI_MONTHS[month - 1]} ${year}`;
}

/** One day of listStatsData.json (type=order) -> one row of an order report tab. */
export function orderDayToRecord(day: ApiRow): ReportRecord {
  const dateText = String(day.dateStr ?? '');
  if (!dateText) throw new Error('orderDayToRecord: the day has no dateStr');
  return {
    'วันที่': dateText,
    'ยอดขายของคำสั่งซื้อที่มีผล': money(day.orderValidAmount),
    'คำสั่งซื้อที่มีผล': count(day.orderValidCount),
    'คำสั่งซื้อทั้งหมด': count(day.orderCount),
    'จำนวนพัสดุ': count(day.packageCount),
    'รายได้รวม': money(day.grossRevenue),
    'เงินอุดหนุนจากผู้ขาย': money(day.sellerSubsidizedPrice),
    'ยอดขายสินค้า': money(day.productFinalPrice),
    'ราคาสินค้าเดิม': money(day.productOriginalPrice),
    'ยอดขาย': money(day.amount),
    'จำนวนคำสั่งซื้อที่คืนเงิน': money(day.refundAmount),
    'คำสั่งซื้อที่คืนเงิน': count(day.refundOrders),
    'ลูกค้าที่คืนเงิน': count(day.refundCustomers),
    'อัตราการคืนเงิน': `${money((Number(day.refundRate) || 0) * 100)}%`,
    'ยอดเงินคำสั่งซื้อที่ยกเลิก': money(day.orderCancelAmount),
    'คำสั่งซื้อที่ยกเลิก': count(day.orderCancelCount),
    'ยอดขายเฉลี่ยต่อคำสั่งซื้อ': money(day.salePerOrder),
    'โค้ดส่วนลด': money(day.voucherAmount),
  };
}

/** One shop of getStoreAnalysisDetail.json -> one row of "รายงานร้านค้า (BigSeller)" for the given period. */
export function storeRowToRecord(shop: ApiRow, periodStartIso: string, periodEndIso: string): ReportRecord {
  const name = String(shop.shopName ?? '').trim();
  if (!name) throw new Error('storeRowToRecord: a shop row has no shopName');
  return {
    'ช่วงเริ่มต้น': thaiDateText(periodStartIso),
    'ช่วงสิ้นสุด': thaiDateText(periodEndIso),
    'ชื่อเล่นร้านค้าใน BigSeller': name,
    'ยอดขายของคำสั่งซื้อที่มีผล': money(shop.validSellAmount),
    'คำสั่งซื้อที่มีผล': count(shop.validOrderCount),
    'รายได้รวม': money(shop.grossRevenue),
    'เงินอุดหนุนจากผู้ขาย': money(shop.sellerSubsidizedPrice),
    'ราคาสินค้าเดิม': money(shop.productOriginalPrice),
    'ยอดขาย': money(shop.sellAmountSum),
    'ยอดขายสินค้า': money(shop.productAmountSum),
    'คำสั่งซื้อทั้งหมด': count(shop.orderCountSum),
    'จำนวนพัสดุ': count(shop.packageCountSum),
    'ลูกค้า': count(shop.customerCount),
    'จำนวนคำสั่งซื้อที่คืนเงิน': money(shop.refundAmount),
    'คำสั่งซื้อที่คืนเงิน': count(shop.refundOrderCount),
    'ลูกค้าที่คืนเงิน': count(shop.refundCustomerCount),
    'ยอดขายเฉลี่ยต่อลูกค้า': money(shop.perCustomerPrice),
    'คำสั่งซื้อที่ยกเลิก': count(shop.cancelOrderCount),
    'ยอดเงินคำสั่งซื้อที่ยกเลิก': money(shop.cancelOrderAmount),
  };
}

const asNumber = (cell: string | number | undefined): number | null => {
  const text = String(cell ?? '').replace(/,/g, '').replace(/%$/, '').trim();
  if (text === '') return 0;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};

function sameCell(a: string | number | undefined, b: string | number | undefined): boolean {
  const x = asNumber(a);
  const y = asNumber(b);
  if (x !== null && y !== null) return Math.abs(x - y) < 0.005;
  return String(a ?? '').trim() === String(b ?? '').trim();
}

export interface RecordDiff {
  key: string;
  rowNumber?: number;
  changed: { column: string; before: string; after: string }[];
}

export interface DiffReport {
  rows_in: number;
  matched: number;
  to_insert: ReportRecord[];
  to_update: RecordDiff[];
  skipped: number;
  duplicate_count: number;
}

/**
 * Compares incoming rows with the tab's stored rows by key columns. `stored` includes the header row. A row is
 * "skipped" when every column already equals the stored value, so a re-run changes nothing.
 */
export function diffAgainstSheet(stored: string[][], incoming: ReportRecord[], headers: readonly string[], keyColumns: readonly string[]): DiffReport {
  const header = (stored[0] ?? []).map((h) => String(h ?? '').trim());
  const keyIdx = keyColumns.map((c) => header.indexOf(c));
  if (keyIdx.some((i) => i === -1)) throw new Error(`diffAgainstSheet: stored header is missing a key column (${keyColumns.join(', ')})`);
  const byKey = new Map<string, { cells: string[]; rowNumber: number }>();
  stored.slice(1).forEach((cells, i) => byKey.set(keyIdx.map((k) => String(cells[k] ?? '').trim()).join('::'), { cells, rowNumber: i + 2 }));

  const seen = new Set<string>();
  const report: DiffReport = { rows_in: incoming.length, matched: 0, to_insert: [], to_update: [], skipped: 0, duplicate_count: 0 };
  for (const record of incoming) {
    const key = keyColumns.map((c) => String(record[c] ?? '').trim()).join('::');
    if (seen.has(key)) { report.duplicate_count++; continue; }
    seen.add(key);
    const hit = byKey.get(key);
    if (!hit) { report.to_insert.push(record); continue; }
    report.matched++;
    const changed = headers
      .map((column) => ({ column, before: String(hit.cells[header.indexOf(column)] ?? ''), after: String(record[column] ?? '') }))
      .filter((c) => !sameCell(c.before, c.after));
    if (changed.length === 0) report.skipped++;
    else report.to_update.push({ key, rowNumber: hit.rowNumber, changed });
  }
  return report;
}

/** Row numbers (sheet rows, header = 1) of stored period blocks starting on `periodStartText` that end on another day. */
export function staleBlockRows(stored: string[][], periodStartText: string, periodEndText: string): number[] {
  const header = (stored[0] ?? []).map((h) => String(h ?? '').trim());
  const startIdx = header.indexOf('ช่วงเริ่มต้น');
  const endIdx = header.indexOf('ช่วงสิ้นสุด');
  if (startIdx === -1 || endIdx === -1) throw new Error('staleBlockRows: stored header has no period columns');
  const rows: number[] = [];
  stored.slice(1).forEach((cells, i) => {
    if (String(cells[startIdx] ?? '').trim() === periodStartText && String(cells[endIdx] ?? '').trim() !== periodEndText) rows.push(i + 2);
  });
  return rows;
}
