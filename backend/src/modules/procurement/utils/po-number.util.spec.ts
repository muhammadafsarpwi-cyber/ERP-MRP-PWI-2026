import { divisionPoPrefix, nextPoNumber, normalizePoNumber, poNumberStem } from './po-number.util';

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

  it('builds the stem with and without a division', () => {
    expect(poNumberStem('SPD', 2026)).toBe('PO-SPD-2026-');
    expect(poNumberStem('', 2026)).toBe('PO-2026-');
  });

  it('continues from the highest numeric sequence and ignores custom tails', () => {
    expect(nextPoNumber('PO-SPD-2026-', ['PO-SPD-2026-0003', 'PO-SPD-2026-0011', 'PO-SPD-2026-A1', 'PO-CCD-2026-0099'])).toBe('PO-SPD-2026-0012');
    expect(nextPoNumber('PO-CCD-2026-', [])).toBe('PO-CCD-2026-0001');
  });

  it('trims and collapses whitespace', () => {
    expect(normalizePoNumber('  PO-SPD-2026-0001 ')).toBe('PO-SPD-2026-0001');
    expect(normalizePoNumber(undefined)).toBe('');
  });
});
