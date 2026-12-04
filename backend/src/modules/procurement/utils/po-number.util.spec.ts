import { divisionPoPrefix, nextPoNumber, normalizePoNumber, poNumberStem, generateDivisionPoNumber, resolvePoDivisionId } from './po-number.util';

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

describe('generateDivisionPoNumber (shared by manual PO, quotation award and auto-PR conversion)', () => {
  const fakeDb = (divisionRow: any, existing: string[]) => ({
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM divisions')) return divisionRow ? [divisionRow] : [];
      if (sql.includes('FROM warehouses')) return [{ division_id: 'div-ccd' }];
      if (sql.includes('pg_advisory_xact_lock')) return [];
      if (sql.includes('FROM purchase_orders')) return existing.map((po_code) => ({ po_code }));
      return [];
    }),
  });

  it('produces PO-<DIV>-YYYY-XXXX continuing the division sequence', async () => {
    const db = fakeDb({ name: 'Control Cable Division', division_code: 'DIV-002-CCD' }, ['PO-CCD-2026-0004', 'PO-CCD-2026-0009']);
    await expect(generateDivisionPoNumber(db, 'company-1', 'div-ccd', 2026)).resolves.toBe('PO-CCD-2026-0010');
    expect(db.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', ['po-number:company-1:PO-CCD-2026-']);
  });

  it('falls back to PO-YYYY-XXXX when the PO has no division', async () => {
    const db = fakeDb(null, ['PO-2026-0012']);
    await expect(generateDivisionPoNumber(db, 'company-1', null, 2026)).resolves.toBe('PO-2026-0013');
  });

  it('never produces a random suffix', async () => {
    const db = fakeDb({ name: 'Spoke Division', division_code: 'DIV-001-SPI' }, []);
    await expect(generateDivisionPoNumber(db, 'company-1', 'div-spd', 2026)).resolves.toBe('PO-SPD-2026-0001');
  });

  it('resolves the division from the target warehouse when none is given', async () => {
    const db = fakeDb(null, []);
    await expect(resolvePoDivisionId(db, { warehouseId: 'wh-1' })).resolves.toBe('div-ccd');
    await expect(resolvePoDivisionId(db, { divisionId: 'div-x', warehouseId: 'wh-1' })).resolves.toBe('div-x');
    await expect(resolvePoDivisionId(db, {})).resolves.toBeNull();
  });
});
