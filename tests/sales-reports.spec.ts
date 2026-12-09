import { test, expect } from '@playwright/test';
import { diffAgainstSheet, orderDayToRecord, staleBlockRows, storeRowToRecord, thaiDateText, ORDER_REPORT_HEADERS } from '../src/services/sales-reports-service.js';

test.describe('sales report rows', () => {
  test('thaiDateText prints the day, Thai month and Gregorian year', () => {
    expect(thaiDateText('2026-12-08')).toBe('08 ธ.ค. 2026');
    expect(thaiDateText('2026-11-01')).toBe('01 พ.ย. 2026');
  });

  test('an offline day from the API maps to the figures already stored for 6 Nov', () => {
    const record = orderDayToRecord({ dateStr: '06 พ.ย. 2026', orderValidAmount: 2179824.23, orderValidCount: 85, orderCount: 85, packageCount: 85, refundRate: 0, salePerOrder: 25644.99094118 });
    expect(record['ยอดขายของคำสั่งซื้อที่มีผล']).toBe(2179824.23);
    expect(record['คำสั่งซื้อที่มีผล']).toBe(85);
    expect(record['อัตราการคืนเงิน']).toBe('0%');
    expect(record['ยอดขายเฉลี่ยต่อคำสั่งซื้อ']).toBe(25644.99);
    expect(Object.keys(record)).toEqual([...ORDER_REPORT_HEADERS]);
  });

  test('refund rate prints as the sheet does, 0.00696594 -> 0.7%', () => {
    expect(orderDayToRecord({ dateStr: '06 พ.ย. 2026', refundRate: 0.00696594427244582 })['อัตราการคืนเงิน']).toBe('0.7%');
  });

  test('a shop row keeps the export column order, with refund amount under the column BigSeller names "จำนวนคำสั่งซื้อที่คืนเงิน"', () => {
    const r = storeRowToRecord({ shopName: 'Shopee Philips', validSellAmount: 15559, refundAmount: 938, refundOrderCount: 5, cancelOrderCount: 11, cancelOrderAmount: 1504 }, '2026-11-01', '2026-11-08');
    expect(r['ช่วงเริ่มต้น']).toBe('01 พ.ย. 2026');
    expect(r['จำนวนคำสั่งซื้อที่คืนเงิน']).toBe(938);
    expect(r['คำสั่งซื้อที่คืนเงิน']).toBe(5);
    expect(r['ยอดเงินคำสั่งซื้อที่ยกเลิก']).toBe(1504);
  });

  test('a shop without a name is rejected instead of written blank', () => {
    expect(() => storeRowToRecord({ shopName: '  ' }, '2026-11-01', '2026-11-08')).toThrow();
  });
});

test.describe('diffAgainstSheet', () => {
  const headers = ['วันที่', 'ยอด', 'อัตรา'];
  const stored = [headers, ['08 พ.ย. 2026', '100.5', '0%'], ['07 พ.ย. 2026', '200', '0.23%']];
  test('unchanged rows are skipped, different rows listed with the changed cell, new ones inserted', () => {
    const report = diffAgainstSheet(stored, [
      { 'วันที่': '08 พ.ย. 2026', 'ยอด': 100.5, 'อัตรา': '0%' },
      { 'วันที่': '07 พ.ย. 2026', 'ยอด': 250, 'อัตรา': '0.23%' },
      { 'วันที่': '09 พ.ย. 2026', 'ยอด': 1, 'อัตรา': '0%' },
    ], headers, ['วันที่']);
    expect(report).toMatchObject({ rows_in: 3, matched: 2, skipped: 1, duplicate_count: 0 });
    expect(report.to_insert).toHaveLength(1);
    expect(report.to_update[0]).toMatchObject({ key: '07 พ.ย. 2026', rowNumber: 3 });
    expect(report.to_update[0].changed).toEqual([{ column: 'ยอด', before: '200', after: '250' }]);
  });
  test('a repeated key in the incoming rows is counted, not written twice', () => {
    const report = diffAgainstSheet(stored, [{ 'วันที่': '09 พ.ย. 2026', 'ยอด': 1, 'อัตรา': '0%' }, { 'วันที่': '09 พ.ย. 2026', 'ยอด': 2, 'อัตรา': '0%' }], headers, ['วันที่']);
    expect(report.to_insert).toHaveLength(1);
    expect(report.duplicate_count).toBe(1);
  });
});

test('staleBlockRows finds only blocks with the same start and another end', () => {
  const stored = [
    ['ช่วงเริ่มต้น', 'ช่วงสิ้นสุด', 'ร้าน'],
    ['01 พ.ย. 2026', '08 พ.ย. 2026', 'A'],
    ['01 พ.ย. 2026', '08 พ.ย. 2026', 'B'],
    ['01 ธ.ค. 2026', '08 ธ.ค. 2026', 'A'],
    ['01 ธ.ค. 2026', '09 ธ.ค. 2026', 'A'],
  ];
  expect(staleBlockRows(stored, '01 ธ.ค. 2026', '09 ธ.ค. 2026')).toEqual([4]);
  expect(staleBlockRows(stored, '01 พ.ย. 2026', '30 พ.ย. 2026')).toEqual([2, 3]);
});
