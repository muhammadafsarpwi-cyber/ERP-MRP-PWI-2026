import { buildOwnConsumptionIndex, addBackOwnConsumption, addBackOwnConsumptionTotal } from './packingEditStock';
import {
  buildPackingListQuery,
  packingFilterSignature,
  openStockRowMatches,
  resolvePackingOrgDefaults,
  PACKING_PAGE_SIZE,
} from './packingRegisterFilters';

/**
 * 54 cartons in store; an entry saved 50 (store shows 4); editing it to 53
 * must be checked against 4 + 50 = 54, not against the 4 that remain.
 */
describe('edit-mode available stock (54 / 50 / 53)', () => {
  const posted = {
    success: true,
    data: {
      entryId: 'pe-1',
      nippleManagedByCompletion: false,
      consumption: [
        { itemId: 'spoke-1', warehouseId: 'wh-spl', quantity: 50 },
        { itemId: 'spoke-1', warehouseId: 'wh-other', quantity: 7 },
        { itemId: 'bad', warehouseId: 'wh-spl', quantity: -3 },
      ],
    },
  };

  it('adds the entry\'s own 50 back to the 4 left in the same store', () => {
    const index = buildOwnConsumptionIndex('pe-1', posted);
    const { available, addedBack } = addBackOwnConsumption(4, index, 'spoke-1', 'wh-spl');
    expect(addedBack).toBe(50);
    expect(available).toBe(54);
    // 53 needed ≤ 54 available → not a shortage; 55 would be
    expect(53 <= available).toBe(true);
    expect(55 <= available).toBe(false);
  });

  it('only the same store counts; other items and negative rows are ignored', () => {
    const index = buildOwnConsumptionIndex('pe-1', posted);
    expect(addBackOwnConsumption(4, index, 'spoke-1', 'wh-nipple').available).toBe(4);
    expect(addBackOwnConsumption(4, index, 'bad', 'wh-spl').available).toBe(4);
    expect(addBackOwnConsumptionTotal(100, index, 'spoke-1')).toBe(157);
  });

  it('a new entry (no index) shows the live balance unchanged', () => {
    expect(addBackOwnConsumption(4, null, 'spoke-1', 'wh-spl')).toEqual({ available: 4, addedBack: 0 });
  });

  it('carries the Complete-Nipple ownership flag', () => {
    const index = buildOwnConsumptionIndex('pe-2', { data: { consumption: [], nippleManagedByCompletion: true } });
    expect(index.nippleManagedByCompletion).toBe(true);
  });
});

describe('packing register query', () => {
  it('asks for one division, the period, 100 rows a page, and scopes the side lookups', () => {
    const q = buildPackingListQuery({ datePreset: 'custom', customRange: ['2026-11-01', '2026-11-07'], divisionId: 'div-spd', shiftId: 'sh-1', itemId: 'fg-1' }, 2);
    expect(q.entries).toEqual({
      machineNo: 'HAND-PACK', page: 2, limit: PACKING_PAGE_SIZE, sortBy: 'createdAt', sortDir: 'DESC',
      divisionId: 'div-spd', dateFrom: '2026-11-01', dateTo: '2026-11-07', shiftId: 'sh-1', itemId: 'fg-1',
    });
    expect(q.openStock).toEqual({ limit: 200, divisionId: 'div-spd' });
    expect(q.activity).toEqual({ limit: 500, divisionId: 'div-spd', dateFrom: '2026-11-01', dateTo: '2026-11-07' });
  });

  it('All Dates sends no window', () => {
    const q = buildPackingListQuery({ datePreset: 'allDates', divisionId: 'div-spd' });
    expect(q.entries.allDates).toBe(true);
    expect(q.entries.dateFrom).toBeUndefined();
  });

  it('the cache signature changes with division / period / shift / item, not with status', () => {
    const base = { datePreset: 'last7Days' as const, divisionId: 'a' };
    expect(packingFilterSignature(base)).toBe(packingFilterSignature({ ...base, status: 'PENDING_NIPPLE' }));
    expect(packingFilterSignature(base)).not.toBe(packingFilterSignature({ ...base, divisionId: 'b' }));
    expect(packingFilterSignature(base)).not.toBe(packingFilterSignature({ ...base, itemId: 'fg-1' }));
  });

  it('opening-stock rows follow the period and item filter', () => {
    const f = { datePreset: 'custom' as const, customRange: ['2026-11-01', '2026-11-07'] as [string, string], itemId: 'fg-1' };
    expect(openStockRowMatches({ fgItemId: 'fg-1', isoDate: '2026-11-03' }, f)).toBe(true);
    expect(openStockRowMatches({ fgItemId: 'fg-2', isoDate: '2026-11-03' }, f)).toBe(false);
    expect(openStockRowMatches({ fgItemId: 'fg-1', isoDate: '2026-10-30' }, f)).toBe(false);
  });
});

describe('packing org defaults (no hard-coded division)', () => {
  const divisions = [
    { id: 'div-ccd', name: 'Control Cable', divisionCode: 'DIV-CCD' },
    { id: 'div-spd', name: 'Spoke Division', divisionCode: 'DIV-SPD' },
  ];
  const sections = [
    { id: 'sec-ccd-pack', name: 'CCD Packing', divisionId: 'div-ccd' },
    { id: 'sec-spd-pack', name: 'Spoke Packing Section', divisionId: 'div-spd' },
  ];
  const departments = [
    { id: 'dep-ccd-pack', name: 'Cable Packing', divisionId: 'div-ccd', sectionId: 'sec-ccd-pack', status: 'ACTIVE' },
    { id: 'dep-spd-np', name: 'Nipple Packing', divisionId: 'div-spd', sectionId: 'sec-spd-pack', status: 'ACTIVE' },
    { id: 'dep-spd-pack', name: 'Spoke Packing', divisionId: 'div-spd', sectionId: 'sec-spd-pack', status: 'ACTIVE' },
  ];

  it('a user with only the Cable division gets Cable packing — never Spoke', () => {
    const r = resolvePackingOrgDefaults(divisions, sections, departments, [{ id: 'div-ccd', name: 'Control Cable', divisionCode: 'DIV-CCD' }]);
    expect(r).toEqual({ divisionId: 'div-ccd', sectionId: 'sec-ccd-pack', departmentId: 'dep-ccd-pack' });
  });

  it('several divisions → Spoke Division and its Spoke Packing department', () => {
    const r = resolvePackingOrgDefaults(divisions, sections, departments, []);
    expect(r).toEqual({ divisionId: 'div-spd', sectionId: 'sec-spd-pack', departmentId: 'dep-spd-pack' });
  });

  it('a division without a packing department gets none from another division', () => {
    const r = resolvePackingOrgDefaults(
      [...divisions, { id: 'div-new', name: 'New', divisionCode: 'DIV-NEW' }], sections, departments,
      [{ id: 'div-new', name: 'New', divisionCode: 'DIV-NEW' }],
    );
    expect(r).toEqual({ divisionId: 'div-new', sectionId: undefined, departmentId: undefined });
  });
});

describe('stock views ignore the date range', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { isStockViewRow } = require('./HandPackingEntry');
  const row = (over: any) => ({ id: 'x', customerName: 'Uni-Bear', socNo: 'SOC-1', status: 'SAVED', ...over });

  it('Without-Nipple and Safety Stock batches are stock; customer batches and activity events are not', () => {
    expect(isStockViewRow(row({ withoutNipple: true }))).toBe(true);
    expect(isStockViewRow(row({ status: 'WITHOUT_NIPPLE' }))).toBe(true);
    expect(isStockViewRow(row({ customerName: 'SAFETY STOCK' }))).toBe(true);
    expect(isStockViewRow(row({ socNo: 'SAFETY_STOCK' }))).toBe(true);
    expect(isStockViewRow(row({}))).toBe(false);
    expect(isStockViewRow(row({ withoutNipple: true, isActivityEvent: true }))).toBe(false);
  });
});

describe('edit add-back for PKG-2026-1005 (69.4 GRS left + 140 GRS of its own = 209.4 GRS)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const m = require('./packingEditStock');
  const PCS_PER_GRS = 144;

  it('ledger add-back: remaining < required, remaining + original ≥ new required', () => {
    const remainingPcs = Math.round(69.4 * PCS_PER_GRS); // 9,994 PCS
    const index = m.buildOwnConsumptionIndex('pe-1005', { consumption: [{ itemId: 'wip-018', warehouseId: 'wh-spl', quantity: 20160 }] });
    const { available } = m.addBackOwnConsumption(remainingPcs, index, 'wip-018', 'wh-spl');
    const effective = m.stockToGrossPcs(available, 'PCS', PCS_PER_GRS).gross;
    expect(effective).toBeCloseTo(209.4, 1);
    expect(69.4 < 140).toBe(true);        // keeping 28 CTN fails without the add-back
    expect(effective - 140).toBeCloseTo(69.4, 1); // 28 CTN: +69.4 GRS surplus
    expect(effective >= 155).toBe(true);  // 31 CTN (155 GRS) passes
  });

  it('ledger-report fallback nets consumption against its reversals', () => {
    const index = m.buildOwnConsumptionIndexFromLedgerRows('pe-1005', [
      { transactionType: 'PRODUCTION_CONSUMPTION', direction: 'OUT', itemId: 'wip-018', warehouseId: 'wh-spl', quantity: '20160' },
      { transactionType: 'PRODUCTION_REVERSAL', direction: 'IN', itemId: 'wip-018', warehouseId: 'wh-spl', quantity: '1440' },
      { transactionType: 'PRODUCTION_RECEIPT', direction: 'IN', itemId: 'fg-010', warehouseId: 'wh-fg', quantity: '40320' },
    ]);
    expect(index.byKey).toEqual({ 'wip-018|wh-spl': 18720 });
  });

  it('estimate fallback: original cartons × BOM gross per carton; pending nipples never counted', () => {
    expect(m.estimateOwnDeductionGross(5, 28)).toBe(140);
    expect(m.estimateOwnDeductionGross(10, 28, { isNipple: true, pendingNipple: true })).toBe(0);
    expect(m.estimateOwnDeductionGross(10, 28, { isNipple: true })).toBe(280);
  });

  it('store balances convert by unit, not by size (62 PCS is 0.4 GRS, not 62 GRS)', () => {
    expect(m.stockToGrossPcs(62, 'PCS', PCS_PER_GRS)).toEqual({ gross: 0.4, pcs: 62 });
    expect(m.stockToGrossPcs(62, 'GRS', PCS_PER_GRS)).toEqual({ gross: 62, pcs: 8928 });
    expect(m.stockToGrossPcs(2222, undefined, PCS_PER_GRS).gross).toBe(15.4);
  });
});
