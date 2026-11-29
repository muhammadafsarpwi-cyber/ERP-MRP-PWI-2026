/**
 * Cross-module parity: Customer Analytics / Daily Packing Entry vs Nipple Demand & Stock Balance.
 *
 * Same fixture and same expected totals as
 * backend/src/modules/sales/services/spoke-nipple-parity.spec.ts (which also
 * asserts this rules file is byte-identical to the backend copy).
 *
 *   SOC-2026-00101 Processing : SPK-006 ordered 1000, confirmed DN 300, DRAFT DN 200 (ignored)
 *                               SPK-001 ordered  500, confirmed DN 600 (over-delivered)
 *                               SPK-010 not ordered, confirmed DN 100 (off-order)
 *   SOC-2026-00102 Delivered  : SPK-006 ordered  400, confirmed DN 350
 *   SOC-2026-00103 Cancelled  : SPK-006 ordered  900
 *   Packing (SPK-006): 500 -> "SOC-2026-101", 60 shifted from Safety Stock -> 00101,
 *                      380 -> 00102, 90 -> 00103 (cancelled), Safety 200 + 100 converted,
 *                      150 Without Nipple (15 CTN)
 *   Packing (SPK-001): 80 Without Nipple (8 CTN)
 *
 * Expected: Pending 700 · SOC Packed 240 · Safety 300 · Packed w/ Nipple 540 ·
 *           Without Nipple 230 (23 CTN) · 125-S9 balance to pack 160
 */
import {
  classifyPackingBatch,
  computeSocPositionByItem,
  computeSocReadyToDispatchByItem,
  computeSpokePackedPositionByItem,
  isOpenWithoutNipplePacking,
  isSocCommitted,
  normalizeSocNo,
  packingSocTag,
  balanceToPackQty,
} from './spokeNipplePosition';
import { reconcileCustomerSocContracts } from '../pages/customers/safetyStockBufferUtils';
import { computeNippleDemandRows } from '../components/analytics/NippleDemandStockBalanceCard';

const EXPECTED = {
  pendingTotal: 700,
  socPackedTotal: 240,
  safetyStockTotal: 300,
  packedWithNippleTotal: 540,
  withoutNippleTotal: 230,
  withoutNippleCartons: 23,
  s9BalanceToPack: 160,
};

const SOCS = [
  { id: 'A', no: 'SOC-2026-00101', status: 'Processing', lines: [{ item: 'SPI-FG-SPK-006', qty: 1000 }, { item: 'SPI-FG-SPK-001', qty: 500 }] },
  { id: 'B', no: 'SOC-2026-00102', status: 'Delivered', lines: [{ item: 'SPI-FG-SPK-006', qty: 400 }] },
  { id: 'C', no: 'SOC-2026-00103', status: 'Cancelled', lines: [{ item: 'SPI-FG-SPK-006', qty: 900 }] },
];
const DELIVERIES = [
  { so: 'A', status: 'CONFIRMED', item: 'SPI-FG-SPK-006', qty: 300 },
  { so: 'A', status: 'DRAFT', item: 'SPI-FG-SPK-006', qty: 200 },
  { so: 'A', status: 'CONFIRMED', item: 'SPI-FG-SPK-001', qty: 600 },
  { so: 'A', status: 'CONFIRMED', item: 'SPI-FG-SPK-010', qty: 100 },
  { so: 'B', status: 'CONFIRMED', item: 'SPI-FG-SPK-006', qty: 350 },
];
const PACKING = [
  { item: 'SPI-FG-SPK-006', packingMode: 'FULL_SET', remarks: '[HAND PACKING] Customer: Acme | SOC: SOC-2026-101 | Cartons: 50', qty: 500 },
  {
    item: 'SPI-FG-SPK-006',
    packingMode: 'WITHOUT_NIPPLE',
    remarks: '[HAND PACKING] Customer: Acme | SOC: SOC-2026-00101 | [SHIFTED FROM SAFETY STOCK] | Allocated from Safety Stock',
    qty: 60,
  },
  { item: 'SPI-FG-SPK-006', packingMode: 'FULL_SET', remarks: '[HAND PACKING] Customer: Acme | SOC: SOC-2026-00102 | Cartons: 38', qty: 380 },
  { item: 'SPI-FG-SPK-006', packingMode: 'FULL_SET', remarks: '[HAND PACKING] Customer: Acme | SOC: SOC-2026-00103 | Cartons: 9', qty: 90 },
  { item: 'SPI-FG-SPK-006', packingMode: 'FULL_SET', remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 20', qty: 200 },
  {
    item: 'SPI-FG-SPK-006',
    packingMode: 'FULL_SET',
    remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 10 | SpokePackingMode: WITHOUT_NIPPLE | Nipple Added: FG-NP-005',
    qty: 100,
  },
  {
    item: 'SPI-FG-SPK-006',
    packingMode: 'WITHOUT_NIPPLE',
    remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 15 (150 Gross) | Status: WITHOUT_NIPPLE',
    qty: 150,
  },
  {
    item: 'SPI-FG-SPK-001',
    packingMode: 'WITHOUT_NIPPLE',
    remarks: '[HAND PACKING] SOC: SAFETY_STOCK | Customer: SAFETY STOCK | Cartons: 8 | Without Nipple: FG-NP-001 (80 GRS)',
    qty: 80,
  },
];

const round2 = (n: number) => Math.round(n * 100) / 100;
const dispatchedOn = (so: string, item: string) =>
  DELIVERIES.filter((d) => d.so === so && d.item === item && !['DRAFT', 'CANCELLED', 'VOID'].includes(d.status)).reduce(
    (a, d) => a + d.qty,
    0,
  );

/**
 * Customer Analytics path: committed SOCs -> SOC items (own deliveries, own SOC-tagged
 * full-set packing; Without Nipple and Safety Stock excluded) -> reconcile.
 */
function customerAnalyticsTotals() {
  const raw = SOCS.filter((s) => isSocCommitted(s.status)).map((s) => {
    const items = s.lines.map((l) => {
      const disp = dispatchedOn(s.id, l.item);
      const packed = PACKING.filter(
        (p) =>
          p.item === l.item &&
          classifyPackingBatch(p) === 'SOC' &&
          normalizeSocNo(packingSocTag(p.remarks)) === normalizeSocNo(s.no),
      ).reduce((a, p) => a + p.qty, 0);
      return {
        key: `${s.id}-${l.item}`,
        itemCode: l.item,
        itemName: l.item,
        orderedPcs: l.qty * 144,
        packedPcs: packed * 144,
        dispatchedPcs: disp * 144,
        pcsPerCarton: 1440,
        grossPerCarton: 10,
        isOrderItem: true,
        primaryUom: 'GRS',
        isGrossUnit: true,
        orderedQtyRaw: l.qty,
        packedQtyRaw: packed,
        dispatchedQtyRaw: disp,
      };
    });
    return { orderId: s.id, socNumber: s.no, status: s.status.toUpperCase(), isOfficialOrder: true, items };
  });
  const rec = reconcileCustomerSocContracts(raw);
  return {
    pending: round2(rec.reduce((a, s) => a + s.totalPendingQty, 0)),
    ready: round2(rec.reduce((a, s) => a + s.totalReadyToDispatchQty, 0)),
  };
}

/** Daily Packing Entry path: Safety Stock modal + Without Nipple queue. */
function dailyPackingEntryTotals() {
  const held = PACKING.filter((p) => isOpenWithoutNipplePacking(p));
  const safety = PACKING.filter((p) => classifyPackingBatch(p) === 'SAFETY_STOCK');
  return {
    withoutNipple: round2(held.reduce((a, p) => a + p.qty, 0)),
    withoutNippleBatches: held.length,
    safety: round2(safety.reduce((a, p) => a + p.qty, 0)),
    safetyBatches: safety.length,
  };
}

/** Nipple Demand path: shared rules -> backend nippleAnalytics shape -> card computation. */
function nippleCardRows() {
  const lines = SOCS.flatMap((s) =>
    s.lines.map((l) => ({ salesOrderId: s.id, orderStatus: s.status, itemKey: l.item, orderedQty: l.qty })),
  );
  const dels = DELIVERIES.map((d) => ({ salesOrderId: d.so, deliveryStatus: d.status, itemKey: d.item, qty: d.qty }));
  const pos = computeSocPositionByItem(lines, dels);
  const batches = PACKING.map((p) => ({ itemKey: p.item, remarks: p.remarks, packingMode: p.packingMode, qty: p.qty }));
  const ready = computeSocReadyToDispatchByItem(
    SOCS.map((s) => ({ orderId: s.id, orderNumber: s.no, customerKey: 'cu', status: s.status })),
    lines,
    dels,
    batches
      .filter((b) => classifyPackingBatch(b) === 'SOC')
      .map((b) => ({ socNo: packingSocTag(b.remarks), itemKey: b.itemKey, qty: b.qty })),
  );
  const packed = computeSpokePackedPositionByItem(batches, ready);
  const spokeSet = (code: string) => {
    const p = pos.get(code) || { orderedQty: 0, dispatchedQty: 0, pendingQty: 0 };
    const k = packed.get(code);
    return {
      spokeName: code,
      orderedQuantity: p.orderedQty,
      dispatchedQuantity: p.dispatchedQty,
      pendingOrderQuantity: p.pendingQty,
      packedQuantity: k?.packedWithNippleQty || 0,
      socPackedQuantity: k?.socPackedQty || 0,
      safetyStockQuantity: k?.safetyStockQty || 0,
      withoutNippleQuantity: k?.withoutNippleQty || 0,
      withoutNippleBatchCount: k?.withoutNippleBatches || 0,
      withoutNippleCartonCount: k?.withoutNippleCartons || 0,
      safetyStockBatchCount: k?.safetyStockBatches || 0,
      balanceToPackQuantity: balanceToPackQty(p.pendingQty, k?.packedWithNippleQty || 0),
    };
  };
  return computeNippleDemandRows([
    { itemCode: 'FG-NP-005', itemName: '125-S9 Nipple', currentFgStock: 2000, linkedSpokeSets: [spokeSet('SPI-FG-SPK-006')] },
    { itemCode: 'FG-NP-001', itemName: '225X17 Nipple', currentFgStock: 0, linkedSpokeSets: [spokeSet('SPI-FG-SPK-001')] },
  ]);
}

const sumRows = (rows: any[], k: string) => round2(rows.reduce((a: number, r: any) => a + Number(r[k] || 0), 0));

describe('Spoke / Nipple cross-module parity', () => {
  test('Pending: Customer Analytics == Nipple Demand', () => {
    const ca = customerAnalyticsTotals();
    const rows = nippleCardRows();
    expect(ca.pending).toBe(EXPECTED.pendingTotal);
    expect(sumRows(rows, 'netPendingOrder')).toBe(ca.pending);
  });

  test('SOC Packed: Customer Analytics Ready to Dispatch == Nipple Demand SOC component', () => {
    const ca = customerAnalyticsTotals();
    const rows = nippleCardRows();
    expect(ca.ready).toBe(EXPECTED.socPackedTotal);
    expect(sumRows(rows, 'socPackedFgr')).toBe(ca.ready);
  });

  test('Safety Stock and Without Nipple: Daily Packing Entry == Nipple Demand', () => {
    const dpe = dailyPackingEntryTotals();
    const rows = nippleCardRows();
    expect(dpe.safety).toBe(EXPECTED.safetyStockTotal);
    expect(dpe.safetyBatches).toBe(2);
    expect(dpe.withoutNipple).toBe(EXPECTED.withoutNippleTotal);
    expect(dpe.withoutNippleBatches).toBe(2);
    expect(sumRows(rows, 'safetyStockFullSetFgr')).toBe(dpe.safety);
    expect(sumRows(rows, 'withoutNippleCartonsFgr')).toBe(dpe.withoutNipple);
    expect(sumRows(rows, 'withoutNippleCartonCount')).toBe(EXPECTED.withoutNippleCartons);
  });

  test('Packed (w/ Nipple) = SOC Packed + Safety Stock; balance to pack uses it', () => {
    const rows = nippleCardRows();
    expect(sumRows(rows, 'packedWithNipplesFgr')).toBe(EXPECTED.packedWithNippleTotal);
    expect(sumRows(rows, 'packedWithNipplesFgr')).toBe(round2(sumRows(rows, 'socPackedFgr') + sumRows(rows, 'safetyStockFullSetFgr')));
    const s9 = rows.find((r: any) => r.itemCode === 'FG-NP-005');
    expect(s9.remainingToPack).toBe(EXPECTED.s9BalanceToPack);
  });

  test('a batch shifted from Safety Stock to a SOC is not Without Nipple', () => {
    expect(
      isOpenWithoutNipplePacking({
        packingMode: 'WITHOUT_NIPPLE',
        remarks: 'Customer: CROWN FIT PAKISTAN | SOC: SOC-2026-05819 | Allocated from Safety Stock',
      }),
    ).toBe(false);
  });

  test('empty backend response yields no rows (no hard-coded fallback stock)', () => {
    expect(computeNippleDemandRows([], [{ itemName: 'X__225X17 Nipple', orderedQuantity: 10 }])).toEqual([]);
  });
});
