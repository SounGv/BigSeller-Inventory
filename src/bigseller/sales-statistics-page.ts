import type { Page } from 'playwright';

const ORDER_STATS_URL = 'https://www.bigseller.com/web/statis/order.htm';
const STORE_STATS_URL = 'https://www.bigseller.com/web/statis/store.htm';
const LIST_STATS_API = 'https://www.bigseller.com/api/v1/listStatsData.json';
const STORE_DETAIL_API = 'https://www.bigseller.com/api/v1/getStoreAnalysisDetail.json';
const SHOP_GROUP_API = 'https://www.bigseller.com/api/v1/shop/group/page.json';

export const ORDER_STATS_PAGE = ORDER_STATS_URL;
export const STORE_STATS_PAGE = STORE_STATS_URL;

type ApiRow = Record<string, unknown>;

/**
 * BigSeller's two statistics pages ("สถิติคำสั่งซื้อ" and "สถิติร้านค้า") read from internal JSON endpoints that the logged-in
 * browser session can call directly (found by watching the pages' own requests, 2026-12-09). Day rows come back one per
 * calendar day in the range; the store table comes back as one row per shop for the whole range.
 */
export class BigSellerSalesStatisticsPage {
  constructor(private readonly page: Page) {}

  private async getJson(url: string, params?: Record<string, string>): Promise<{ code: number; msg: string; data?: unknown }> {
    const res = await this.page.request.get(params ? `${url}?${new URLSearchParams(params)}` : url);
    if (!res.ok()) throw new Error(`${url} returned HTTP ${res.status()}`);
    return (await res.json()) as { code: number; msg: string; data?: unknown };
  }

  /** The id of a shop group by its exact name, or an error that lists the names that exist. */
  async shopGroupId(groupName: string): Promise<string> {
    const body = await this.getJson(SHOP_GROUP_API);
    const groups = (body.data ?? []) as { id: number; groupName: string }[];
    const match = groups.find((g) => g.groupName === groupName);
    if (!match) throw new Error(`No shop group named "${groupName}". Available: ${groups.map((g) => g.groupName).join(', ')}`);
    return String(match.id);
  }

  /** One row per day between the two ISO dates, for the shops of one group. */
  async fetchOrderDays(groupName: string, fromIso: string, toIso: string): Promise<ApiRow[]> {
    const shopGroupIds = await this.shopGroupId(groupName);
    const res = await this.page.request.post(LIST_STATS_API, {
      form: { currency: 'THB', platform: '', queryType: 'day', beginDate: fromIso, endDate: toIso, evalationOrder: '0', shopIds: '', shopGroupIds, type: 'order' },
    });
    if (!res.ok()) throw new Error(`listStatsData.json returned HTTP ${res.status()}`);
    const body = (await res.json()) as { code: number; msg: string; data?: { datas?: ApiRow[] } };
    if (body.code !== 0 || !body.data?.datas) throw new Error(`listStatsData.json returned code=${body.code}: ${body.msg}`);
    return body.data.datas;
  }

  /** One row per shop (all shops) for the whole range. */
  async fetchStoreTable(fromIso: string, toIso: string): Promise<ApiRow[]> {
    const body = await this.getJson(STORE_DETAIL_API, { currency: 'THB', platform: '', queryType: 'day', beginDate: fromIso, endDate: toIso, evalationOrder: '0', shopIds: '' });
    if (body.code !== 0 || !Array.isArray(body.data)) throw new Error(`getStoreAnalysisDetail.json returned code=${body.code}: ${body.msg}`);
    return body.data as ApiRow[];
  }
}
