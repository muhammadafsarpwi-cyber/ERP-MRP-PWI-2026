import { isFinancialColumn, isFinancialTable } from './ai-financial-mask';

describe('AI financial mask', () => {
  it.each(['unit_cost', 'cost_price', 'selling_price', 'total_amount', 'opening_balance', 'credit_limit', 'debit', 'credit', 'stock_value', 'confirmed_total_cost', 'outstanding_balance'])(
    'masks money column %s',
    (c) => expect(isFinancialColumn(c)).toBe(true),
  );
  it.each(['actual_quantity', 'on_hand', 'credit_hold', 'credit_days', 'total_orders', 'total_production', 'downtime_minutes', 'days_overdue', 'aging_bucket', 'payment_terms'])(
    'keeps operational column %s',
    (c) => expect(isFinancialColumn(c)).toBe(false),
  );
  it('blocks finance, HR and ledger tables', () => {
    for (const t of ['customer_ledger', 'supplier_payments', 'finance_journal_lines', 'hr_employees', 'purchase_invoices']) {
      expect(isFinancialTable(t)).toBe(true);
    }
    expect(isFinancialTable('production_entries')).toBe(false);
    expect(isFinancialTable('ai_v_customer_aging')).toBe(false);
  });
});
