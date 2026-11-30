import { normalizePackingStyle } from './packing-style.util';

describe('normalizePackingStyle', () => {
  it('merges the Poly Bag spelling of Customer Branded Printed Bag and keeps other styles as written', () => {
    expect(normalizePackingStyle('Customer Branded Printed Bag (Poly Bag)')).toBe('Customer Branded Printed Bag');
    expect(normalizePackingStyle('  customer branded printed bag  (poly bag) ')).toBe('Customer Branded Printed Bag');
    expect(normalizePackingStyle('Customer Branded Printed Bag')).toBe('Customer Branded Printed Bag');
    expect(normalizePackingStyle('Customer Branded Printed Box')).toBe('Customer Branded Printed Box');
    expect(normalizePackingStyle('Plain White Poly Bag (Without Sticker)')).toBe('Plain White Poly Bag (Without Sticker)');
    expect(normalizePackingStyle(undefined)).toBe('');
  });
});
