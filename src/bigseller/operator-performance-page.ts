import type { Page } from '@playwright/test';
import { OPERATOR_PERFORMANCE_METRICS } from '../services/operator-performance-service.js';

export const OPERATOR_PERFORMANCE_URL = 'https://www.bigseller.com/web/statis/packagedAnalytics.htm';
const PAGE_LIST_API = '/api/v1/packagedAnalytics/pageList.json';

/**
 * JSON field BigSeller's report page returns for each metric, keyed by the metric key of
 * `OPERATOR_PERFORMANCE_METRICS`. Confirmed live 2026-12-09 by reading the page's own
 * `packagedAnalytics/pageList.json` call against the table the page showed (first row 01 ธ.ค. 2026,
 * toon@UJR3010716: 538 parcels picked, 392 packed).
 */
export const OPERATOR_PERFORMANCE_API_FIELDS: Record<string, string> = {
  manageOrders: 'arrangeOrdersNum',
  printLabel: 'printFaceSheetNum',
  printPickList: 'printPickNum',
  pdaPick: 'pdaPickNum',
  ship: 'deliverGoodsNum',
  printInvoice: 'printInvoiceNum',
  pickWaveCount: 'pickWaveNum',
  pickParcels: 'pickParcelsNum',
  pickSku: 'pickSkuNum',
  scanPhotoOrders: 'scanSendImageOrderNum',
  scanPhotoMessages: 'scanSendImageMessageNum',
  sortWaveCount: 'sortWaveNum',
  sortParcels: 'sortParcelsNum',
  sortSku: 'sortSkuNum',
  packWaveCount: 'packWaveNum',
  packParcels: 'packParcelsNum',
  packSku: 'packSkuNum',
  inspectWaveCount: 'inspectionWareCount',
  inspectParcels: 'inspectionPackageCount',
  inspectSku: 'inspectionSkuCount',
  pickSingleSkuSingleQty: 'pickSingleItemSingularNum',
  pickSingleSkuMultiQty: 'pickSingleItemPluralNum',
  pickMultiSku: 'pickMultipleItemsMixedNum',
  sortSingleSkuSingleQty: 'sortSingleItemSingularNum',
  sortSingleSkuMultiQty: 'sortSingleItemPluralNum',
  sortMultiSku: 'sortMultipleItemsMixedNum',
  packSingleSkuSingleQty: 'packSingleItemSingularNum',
  packSingleSkuMultiQty: 'packSingleItemPluralNum',
  packMultiSku: 'packMultipleItemsMixedNum',
};

/**
 * Turns one API row into the same shape as a row of the tab (header -> text), so the existing
 * parser and DryRun report in `operator-performance-service.ts` read it unchanged. A field the API
 * leaves out becomes an empty cell, which the parser counts as 0 like the sheet does.
 */
export function apiRowToExportRow(apiRow: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {
    'วันที่': String(apiRow.statisticalDate ?? ''),
    'โอเปอเรเตอร์': String(apiRow.operator ?? ''),
  };
  for (const metric of OPERATOR_PERFORMANCE_METRICS) {
    const value = apiRow[OPERATOR_PERFORMANCE_API_FIELDS[metric.key]];
    out[metric.header] = value === undefined || value === null ? '' : String(value);
  }
  return out;
}

/**
 * Reads BigSeller's "รายงานผลการทำงาน" (one row per operator per day) for a date range through the
 * same internal call the page makes — undocumented, same caveats as the other pages here. All rows
 * come back in one response (128 rows for 8 days; pageNum/pageSize are ignored), today's date returns
 * none because BigSeller does not count the current day, and the daily total row is not included.
 * Call it from a page that already holds a valid session.
 */
export class BigSellerOperatorPerformancePage {
  constructor(private readonly page: Page) {}

  async fetchRows(startIso: string, endIso: string): Promise<Record<string, string>[]> {
    await this.page.goto(OPERATOR_PERFORMANCE_URL, { waitUntil: 'domcontentloaded' });
    await this.page.waitForTimeout(2500);
    const body = { platformList: [], warehouseIdList: [], uidList: [], workType: 0, startTime: startIso, endTime: endIso, shopIds: [] };
    const result = await this.page.evaluate(
      async ({ api, payload }) => {
        const res = await fetch(api, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
        return { status: res.status, json: await res.json().catch(() => null) };
      },
      { api: PAGE_LIST_API, payload: body },
    );
    const json = result.json as { code?: number; msg?: string; data?: { listData?: Record<string, unknown>[] } } | null;
    if (result.status !== 200 || !json || json.code !== 0 || !Array.isArray(json.data?.listData)) {
      throw new Error(`packagedAnalytics/pageList failed: HTTP ${result.status}, code ${json?.code}, ${json?.msg ?? 'no body'}`);
    }
    return json.data.listData.map(apiRowToExportRow);
  }
}
