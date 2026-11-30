import {
  divisionUnit,
  formatQtyParts,
  mergeQtyParts,
  sellingUnitOf,
  sumByUnit,
} from './salesAnalyticsUi';

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

describe('salesAnalyticsUi: division selling units', () => {
  it('maps each sales division to its selling unit', () => {
    expect(sellingUnitOf({ divisionCode: 'DIV-001-SPI', name: 'Spoke Division' })).toBe('GRS');
    expect(sellingUnitOf({ divisionCode: 'DIV-002-CCD', name: 'Control Cable Division' })).toBe('M');
    expect(sellingUnitOf({ divisionCode: 'DIV-005-WRD', name: 'WRD Division' })).toBe('KG');
  });

  it('returns no unit for divisions that do not sell finished goods', () => {
    expect(sellingUnitOf({ divisionCode: 'DIV-004-MDE51', name: 'Main Division E-51' })).toBeNull();
    expect(sellingUnitOf({ divisionCode: 'DIV-003-NB', name: 'NB Division' })).toBeNull();
    expect(sellingUnitOf(null)).toBeNull();
  });

  it('divisionUnit falls back to GRS only for callers that already hold a sales division', () => {
    expect(divisionUnit({ divisionCode: 'DIV-002-CCD', name: 'Control Cable Division' })).toBe('M');
    expect(divisionUnit(undefined)).toBe('GRS');
  });
});

describe('salesAnalyticsUi: quantities never mix units', () => {
  it('merges quantities per unit and keeps first-seen order', () => {
    expect(
      mergeQtyParts([
        { qty: 881750, unit: 'M' },
        { qty: 31700, unit: 'GRS' },
        { qty: 250, unit: 'M' },
      ]),
    ).toEqual([
      { unit: 'M', qty: 882000 },
      { unit: 'GRS', qty: 31700 },
    ]);
  });

  it('formats split totals instead of adding units together', () => {
    expect(formatQtyParts([{ qty: 881750, unit: 'M' }, { qty: 31700, unit: 'GRS' }], fmt)).toBe(
      '881,750 M · 31,700 GRS',
    );
  });

  it('drops zero units but never shows an empty or bare value', () => {
    expect(formatQtyParts([{ qty: 0, unit: 'M' }, { qty: 500, unit: 'GRS' }], fmt)).toBe('500 GRS');
    expect(formatQtyParts([{ qty: 0, unit: 'M' }], fmt)).toBe('0 M');
    expect(formatQtyParts([], fmt)).toBe('—');
  });

  it('sums a field per row unit, preferring the division tag over the row uom', () => {
    const rows = [
      { __unit: 'M', uom: 'GRS', deliveredQuantity: 100 },
      { __unit: 'GRS', deliveredQuantity: 40 },
      { uom: 'KG', deliveredQuantity: 5 },
      { deliveredQuantity: 7 },
    ];
    expect(sumByUnit(rows, 'deliveredQuantity', 'GRS')).toEqual([
      { unit: 'M', qty: 100 },
      { unit: 'GRS', qty: 47 },
      { unit: 'KG', qty: 5 },
    ]);
  });
});
