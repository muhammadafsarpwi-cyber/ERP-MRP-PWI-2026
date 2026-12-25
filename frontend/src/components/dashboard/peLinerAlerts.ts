import dayjs from 'dayjs';
import { roundToTwoDecimals } from '../../utils/numberFormat';
import { makePeLinerDemandRow, type PeLinerDemandItem } from '../analytics/peLinerDemandRows';

export interface PeLinerAlert {
  itemId: string;
  itemCode: string;
  itemName: string;
  /** Raw liner in stock, in metres. */
  stock: number;
  /** Metres on order that arrive within the lead time. Counted in the months of cover. */
  incoming: number;
  /** Metres, and the same quantity in KG when the liner's grams per metre are known. */
  orderTodayQty: number;
  orderTodayKg: number | null;
  coverageMonths: number;
  projectedStockoutDate: string | null;
  importLeadTimeMonths: number;
}

/**
 * Every plannable PE Liner (`items`) and those to order today (`alerts`), least
 * stock first. Follows the planning rule of
 * PE Liner Demand & Balance (NippleDemandStockBalanceCard): cover counts raw
 * stock plus shipments due within the lead time, less open sales orders. Keep
 * the two in step. Items with unusable units are only counted, as there.
 */
export const peLinerAlerts = (
  demand: PeLinerDemandItem[],
): { items: PeLinerAlert[]; alerts: PeLinerAlert[]; needsReview: number } => {
  const rows = demand.map(makePeLinerDemandRow);
  const items = rows.filter((r) => !r.needsPlanningReview).map((r): PeLinerAlert => {
    const lead = r.importLeadTimeMonths;
    const manual = r.manualMonthlyUsageGrs;
    const usage = roundToTwoDecimals(manual !== null && !r.hasPostedUse
      ? manual : r.monthlyAvgConsumption || r.rolling3MonthVolume / 3);
    const leadDate = dayjs(r.asOf).add(Math.floor(lead), 'month')
      .add(Math.round((lead % 1) * 30), 'day').format('YYYY-MM-DD');
    const incoming = r.linkedPurchaseOrders.reduce((sum, po) =>
      sum + (po.planningEligible && po.etaDate && po.etaDate <= leadDate ? po.pendingQuantity : 0), 0);
    const net = roundToTwoDecimals(roundToTwoDecimals(r.currentFgStock + incoming) - r.netRawLinerRequired);
    const coverageMonths = usage > 0 ? Number((net / usage).toFixed(1)) : 999;
    const targetStock = Math.round(usage * roundToTwoDecimals(lead + r.safetyBufferMonths));
    const orderTodayQty = Math.max(0, Math.round(targetStock - net));
    return {
      itemId: r.itemId,
      itemCode: r.itemCode,
      itemName: r.itemName,
      stock: r.currentFgStock,
      incoming,
      orderTodayQty,
      orderTodayKg: r.gramsPerMeter ? (orderTodayQty * r.gramsPerMeter) / 1000 : null,
      coverageMonths,
      projectedStockoutDate: usage > 0 && coverageMonths < 999
        ? dayjs().add(Math.max(0, Math.round(coverageMonths * 30)), 'day').format('YYYY-MM-DD')
        : null,
      importLeadTimeMonths: lead,
    };
  }).sort((a, b) => a.coverageMonths - b.coverageMonths
    || a.itemCode.localeCompare(b.itemCode, undefined, { numeric: true }));
  const alerts = items.filter((a) => a.orderTodayQty > 0 || a.coverageMonths < a.importLeadTimeMonths);
  return { items, alerts, needsReview: rows.filter((r) => r.needsPlanningReview).length };
};
