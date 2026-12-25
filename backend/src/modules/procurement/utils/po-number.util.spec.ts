import { divisionPoPrefix, normalizePoNumber, resolvePoDivisionId } from './po-number.util';

describe('po-number.util', () => {
  it.each([
    ['Control Cable Division', 'DIV-002-CCD', 'CCD'],
    ['Spoke Division', 'DIV-001-SPI', 'SPD'],
    ['Outer Casing Division', 'DIV-009', 'OCD'],
    ['Wire Rod Drawing Division', 'DIV-010', 'WRD'],
    ['WRD Division', 'DIV-005-WRD', 'WRD'],
    ['NB Division', 'DIV-003-NB', 'NB'],
    ['New Product Division', 'DIV-NPD', 'NPD'],
    ['Finance & Administration Division', 'DIV-444', 'FAD'],
  ])('maps %s (%s) to %s', (name, code, prefix) => {
    expect(divisionPoPrefix(name, code)).toBe(prefix);
  });

  it('trims and collapses whitespace', () => {
    expect(normalizePoNumber('  PO-SPD-2026-0001 ')).toBe('PO-SPD-2026-0001');
    expect(normalizePoNumber(undefined)).toBe('');
  });
});

describe('resolvePoDivisionId', () => {
  it('resolves the division from the target warehouse when none is given', async () => {
    const db = { query: jest.fn(async () => [{ division_id: 'div-ccd' }]) };
    await expect(resolvePoDivisionId(db, { warehouseId: 'wh-1' })).resolves.toBe('div-ccd');
    await expect(resolvePoDivisionId(db, { divisionId: 'div-x', warehouseId: 'wh-1' })).resolves.toBe('div-x');
    await expect(resolvePoDivisionId(db, {})).resolves.toBeNull();
  });
});
