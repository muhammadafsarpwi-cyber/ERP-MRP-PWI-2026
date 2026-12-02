import { documentTransactionDate, expandToolSlots, localDateKey, slotKey } from './store-posting.util';

describe('store-posting.util', () => {
  describe('documentTransactionDate (H3)', () => {
    const now = new Date(2026, 11, 2, 15, 42, 7);

    it('keeps the real posting time for a document dated today', () => {
      expect(documentTransactionDate('2026-12-02', now)).toBe(now);
    });

    it('stamps a back-dated document at 12:00 local on its own date, never the posting date', () => {
      const d = documentTransactionDate('2026-10-05', now);
      expect(localDateKey(d)).toBe('2026-10-05');
      expect(d.getHours()).toBe(12);
    });

    it('accepts Date values and full ISO strings', () => {
      expect(localDateKey(documentTransactionDate(new Date(2026, 8, 17, 9, 0), now))).toBe('2026-09-17');
      expect(localDateKey(documentTransactionDate('2026-09-17T00:00:00.000Z', now))).toBe('2026-09-17');
    });

    it('falls back to now for a missing or invalid date', () => {
      expect(documentTransactionDate(null, now)).toBe(now);
      expect(documentTransactionDate('not-a-date', now)).toBe(now);
    });
  });

  describe('expandToolSlots (H2)', () => {
    it('one unit occupies the given slot, or the whole machine when no slot is given', () => {
      expect(expandToolSlots('Belt Slot 1', 1)).toEqual(['Belt Slot 1']);
      expect(expandToolSlots('', 1)).toEqual([null]);
      expect(expandToolSlots(undefined, 1)).toEqual([null]);
    });

    it('splits a whole quantity above 1 into one numbered position per unit', () => {
      expect(expandToolSlots('Belt Slot', 3)).toEqual(['Belt Slot 1', 'Belt Slot 2', 'Belt Slot 3']);
      expect(expandToolSlots(null, 2)).toEqual(['Unit 1', 'Unit 2']);
    });

    it('uses an explicit comma-separated list when it names exactly one slot per unit', () => {
      expect(expandToolSlots('Bearing #1, Bearing #4', 2)).toEqual(['Bearing #1', 'Bearing #4']);
    });

    it('keeps fractional or very large quantities (MTR / KG) as a single position', () => {
      expect(expandToolSlots('Feed Belt', 2.5)).toEqual(['Feed Belt']);
      expect(expandToolSlots('Wire', 500)).toEqual(['Wire']);
    });

    it('matches slots case-insensitively', () => {
      expect(slotKey(' belt slot 1 ')).toBe(slotKey('BELT SLOT 1'));
      expect(slotKey(null)).toBe('');
    });
  });
});
