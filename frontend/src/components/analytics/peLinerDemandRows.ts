export interface PeLinerDemandItem {
  itemId: string;
  itemCode: string;
  name: string;
  companyId: string;
  divisionId: string | null;
  asOf: string;
  gramsPerMeter: number | null;
  baseUomId: string;
  baseUom: string;
  available: number;
  manualForecast: number | null;
  monthly: number | null;
  source: 'Production' | 'Store Issues' | 'Manual' | null;
  alert: string;
  importLeadTimeMonths: number;
  safetyBufferMonths: number;
  spiralWipCode?: string | null;
  spiralWipName?: string | null;
  spiralWipMeters?: number;
  spiralWipKg?: number | null;
  parents: Array<{ parentCode: string; parentName: string;
    spiralWipCode?: string | null; spiralWipName?: string | null; spiralWipMeters?: number;
    ordered: number; shipped: number;
    pending: number; ready: number; recent: number; withoutLiner: number | null; needsReview: boolean }>;
  incoming: Array<{ poId: string; poCode: string; supplierName: string | null; fileNumber: string | null;
    eta: string | null; stage: string | null; status: string; origin: string; meters: number | null;
    quantity: number | null; orderedMeters: number | null; receivedMeters: number | null }>;
}

export function makePeLinerDemandRow(item: PeLinerDemandItem) {
  const isKg = item.baseUom.toUpperCase() === 'KG';
  const isMeter = ['M', 'MTR', 'METER', 'METRE'].includes(item.baseUom.toUpperCase());
  const grams = item.gramsPerMeter;
  const toMeters = (quantity: number | null) => quantity === null ? null : isMeter ? quantity
    : isKg && grams ? quantity * 1000 / grams : null;
  const parents = item.parents.map((parent) => {
    const covered = Math.min(parent.ready, parent.pending);
    return {
      ...parent, spokeName: `${parent.parentCode} · ${parent.parentName}`, uom: 'M', orderedQuantity: parent.ordered,
      dispatchedQuantity: parent.shipped, pendingOrderQuantity: parent.pending, packedQuantity: parent.ready,
      withoutNippleQuantity: parent.withoutLiner ?? 0,
      socPackedQuantity: covered, balanceToPackQuantity: Math.max(0, parent.pending - covered),
    };
  });
  const sum = (value: (row: typeof parents[number]) => number) => parents.reduce((total, parent) => total + value(parent), 0);
  const available = Math.max(0, toMeters(item.available) ?? 0);
  const remaining = sum((parent) => parent.balanceToPackQuantity);
  const ready = sum((parent) => parent.ready);
  const applied = sum((parent) => parent.socPackedQuantity);
  const spiralWipStock = Math.max(
    0,
    Number(item.spiralWipMeters ?? sum((parent) => Number(parent.spiralWipMeters || 0)) ?? 0),
  );
  const spiralWipCovered = Math.min(spiralWipStock, remaining);
  const netRawLinerRequired = Math.max(0, remaining - spiralWipStock);
  const spiralWipCode =
    item.spiralWipCode ?? parents.find((parent) => parent.spiralWipCode)?.spiralWipCode ?? null;
  const spiralWipName =
    item.spiralWipName ?? parents.find((parent) => parent.spiralWipName)?.spiralWipName ?? null;
  const linkedPurchaseOrders = item.incoming.map((po) => ({
    poId: po.poId, poCode: po.poCode, supplierName: po.supplierName, fileNumber: po.fileNumber,
    etaDate: po.eta, importStage: po.stage, status: po.status, purchaseOrigin: po.origin,
    pendingQuantity: po.meters ?? 0, orderedQuantity: po.orderedMeters ?? 0, receivedQuantity: po.receivedMeters ?? 0,
    planningEligible: Boolean(po.eta && po.eta >= item.asOf), uom: 'M',
  }));
  const sumPo = (key: 'orderedQuantity' | 'receivedQuantity' | 'pendingQuantity') =>
    linkedPurchaseOrders.reduce((total, po) => total + po[key], 0);
  const lead = item.importLeadTimeMonths || 4;
  const safety = item.safetyBufferMonths ?? 1;
  const recent = sum((parent) => parent.recent);
  const actual = item.source === 'Production' || item.source === 'Store Issues' ? toMeters(item.monthly) : null;
  const monthly = actual ?? recent / 3;
  const deficit = Math.max(0, netRawLinerRequired - available);
  const stockSurplus = Math.max(0, available - netRawLinerRequired);
  const finalBalanceShortage = netRawLinerRequired - available;
  return {
    ...item, itemName: item.name, uom: 'M', linkedSpokeSets: parents, linkedPurchaseOrders,
    spiralWipCode, spiralWipName, spiralWipStock, spiralWipCovered, netRawLinerRequired,
    totalDemand: sum((parent) => parent.ordered), totalDispatched: sum((parent) => parent.shipped),
    netPendingOrder: sum((parent) => parent.pending), packedWithNipplesFgr: ready, packedInCartonsFgr: ready,
    packedAppliedFgr: applied, socPackedFgr: applied, unassignedFullSetFgr: Math.max(0, ready - applied),
    withoutNippleCartonsFgr: sum((parent) => parent.withoutNippleQuantity),
    withoutLinerTracked: parents.some((parent) => parent.withoutLiner != null),
    packedBeyondOrdersFgr: Math.max(0, ready - applied), remainingToPack: remaining, netPendingDemand: remaining,
    currentFgStock: available, currentUnpackedNippleStock: available, packableFromStockGrs: Math.min(available, netRawLinerRequired),
    totalAvailableStock: available + spiralWipStock + ready,
    finalBalanceShortage, netDeficitRequired: deficit, stockSurplus,
    openPoPendingQty: sumPo('pendingQuantity'), totalPoOrdered: sumPo('orderedQuantity'), totalPoReceived: sumPo('receivedQuantity'),
    remainingImportRequirement: Math.max(0, deficit - sumPo('pendingQuantity')),
    recommendedOrderQty: Math.max(0, deficit + monthly * (lead + safety)),
    importLeadTimeMonths: lead, safetyBufferMonths: safety, monthlyAvgConsumption: monthly,
    manualMonthlyUsageGrs: toMeters(item.manualForecast), rolling3MonthVolume: recent, hasPostedUse: actual !== null,
    needsPlanningReview: !grams || (!isKg && !isMeter) || item.alert === 'Review UOM' || parents.some((parent) => parent.needsReview),
  };
}
