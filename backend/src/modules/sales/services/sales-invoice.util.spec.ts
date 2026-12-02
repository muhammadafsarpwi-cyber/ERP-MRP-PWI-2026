import { parseCreditDaysFromTerms, resolvePaymentTermsAndDueDate } from './sales-invoice.util';

describe('sales-invoice.util — credit terms and due dates (C1)', () => {
  describe('parseCreditDaysFromTerms', () => {
    it.each([
      ['1 Week', 7],
      ['2 Weeks', 14],
      ['1 Month', 30],
      ['3 Months', 90],
      ['Net 7 Days', 7],
      ['Net 30 Days', 30],
      ['Net 90 Days', 90],
      ['Cash On Delivery / 15 Days', 15],
      ['Bill-to-Bill', 0],
      ['Bill to Bill', 0],
      ['Cash / Immediate', 0],
      ['Advance Payment', 0],
      ['', 0],
      [null, 0],
    ])('reads "%s" as %i days', (terms, days) => {
      expect(parseCreditDaysFromTerms(terms as any, null)).toBe(days);
    });

    it('prefers explicit credit days over the label', () => {
      expect(parseCreditDaysFromTerms('Net 30 Days', 45)).toBe(45);
    });
  });

  describe('resolvePaymentTermsAndDueDate', () => {
    it('adds the customer credit period to the invoice date', () => {
      expect(
        resolvePaymentTermsAndDueDate({ invoiceDate: '2026-11-22', customerPaymentTerms: '1 Month' }),
      ).toEqual({ paymentTerms: '1 Month', dueDate: '2026-12-22' });
      expect(
        resolvePaymentTermsAndDueDate({ invoiceDate: '2026-11-22', customerPaymentTerms: '1 Week' }).dueDate,
      ).toBe('2026-11-29');
      expect(
        resolvePaymentTermsAndDueDate({ invoiceDate: '2026-11-22', customerPaymentTerms: '3 Months' }).dueDate,
      ).toBe('2027-02-20');
    });

    it('uses the invoice date for Bill-to-Bill and for customers with no terms', () => {
      expect(
        resolvePaymentTermsAndDueDate({ invoiceDate: '2026-11-22', customerPaymentTerms: 'Bill-to-Bill' }).dueDate,
      ).toBe('2026-11-22');
      expect(resolvePaymentTermsAndDueDate({ invoiceDate: '2026-11-22' })).toEqual({
        paymentTerms: 'Cash / Immediate',
        dueDate: '2026-11-22',
      });
    });

    it('never copies an older delivery expected date as the due date', () => {
      const r = resolvePaymentTermsAndDueDate({
        invoiceDate: '2026-11-22',
        customerCreditDays: 0,
        fallbackExpectedDate: '2026-10-10',
      });
      expect(r.dueDate).toBe('2026-11-22');
    });

    it('raises an explicit due date earlier than the invoice date to the invoice date', () => {
      expect(
        resolvePaymentTermsAndDueDate({ invoiceDate: '2026-11-22', requestedDueDate: '2026-10-01' }).dueDate,
      ).toBe('2026-11-22');
      expect(
        resolvePaymentTermsAndDueDate({ invoiceDate: '2026-11-22', requestedDueDate: '2026-12-31' }).dueDate,
      ).toBe('2026-12-31');
    });

    it('uses customer credit days when no terms label is set', () => {
      expect(
        resolvePaymentTermsAndDueDate({ invoiceDate: '2026-11-22', customerCreditDays: 15 }),
      ).toEqual({ paymentTerms: 'Net 15 Days', dueDate: '2026-12-07' });
    });
  });
});
