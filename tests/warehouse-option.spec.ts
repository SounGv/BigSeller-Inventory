import { test, expect } from '@playwright/test';
import { warehouseOptionMatches } from '../src/bigseller/sku-inventory-page.js';

test.describe('warehouseOptionMatches', () => {
  test('exact text matches', () => {
    expect(warehouseOptionMatches('STOCK_5', 'STOCK_5')).toBe(true);
    expect(warehouseOptionMatches('STOCK_1 ของหาย', 'STOCK_1 ของหาย')).toBe(true);
  });
  test('a renamed warehouse still matches by its code (names seen on 2026-12-09)', () => {
    expect(warehouseOptionMatches('STOCK_12 คลังของคืน ออนไลน์', 'STOCK_12 คลังของคืน')).toBe(true);
    expect(warehouseOptionMatches('STOCK_14 ว่าง', 'STOCK_14')).toBe(true);
    expect(warehouseOptionMatches('STOCK_13 ของเสีย รอPM', 'STOCK_13 FBS')).toBe(true);
    expect(warehouseOptionMatches('STOCK_9 ว่าง', 'STOCK_9 Buffer Stock Online')).toBe(true);
  });
  test('a different code never matches, STOCK_1 is not STOCK_12', () => {
    expect(warehouseOptionMatches('STOCK_12 คลังของคืน ออนไลน์', 'STOCK_1 ของหาย')).toBe(false);
    expect(warehouseOptionMatches('STOCK_1 ของหาย', 'STOCK_12 คลังของคืน')).toBe(false);
    expect(warehouseOptionMatches('STOCK_5', 'STOCK_4 Gifset/ของรอติด')).toBe(false);
  });
  test('the online-sync warehouse has no space and matches only itself', () => {
    expect(warehouseOptionMatches('STOCK_ซิงก์ขายออนไลน์', 'STOCK_ซิงก์ขายออนไลน์')).toBe(true);
    expect(warehouseOptionMatches('STOCK_5', 'STOCK_ซิงก์ขายออนไลน์')).toBe(false);
  });
});
