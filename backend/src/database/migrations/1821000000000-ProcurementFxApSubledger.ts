import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Procurement Phase 2 - foreign-currency support and a real AP subledger.
 *
 *  - exchange_rate (document currency -> company base currency, PKR) on
 *    purchase orders, goods receipts, purchase invoices and purchase returns,
 *    plus currency_code on goods receipts and returns.
 *  - purchase_invoices.grn_clearing_amount / price_variance_amount (base
 *    currency): how much of GRN Clearing (2010) the posted invoice cleared and
 *    the purchase price variance routed to Purchases (5100).
 *  - raw_material_receipts.accrued_amount (base currency): the GRN accrual
 *    (DR 1210 / CR 2010) currently posted for a PO-linked raw-material receipt,
 *    so edits/removals post exact deltas.
 *  - supplier_payments: every supplier payment persisted (one row per payment)
 *    for the Supplier Ledger.
 *
 * Every statement is idempotent.
 */
export class ProcurementFxApSubledger1821000000000 implements MigrationInterface {
  name = 'ProcurementFxApSubledger1821000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE purchase_orders ADD COLUMN IF NOT EXISTS exchange_rate numeric(18,6)`);
    await queryRunner.query(`ALTER TABLE goods_receipts ADD COLUMN IF NOT EXISTS currency_code varchar(3)`);
    await queryRunner.query(`ALTER TABLE goods_receipts ADD COLUMN IF NOT EXISTS exchange_rate numeric(18,6)`);
    await queryRunner.query(`ALTER TABLE purchase_invoices ADD COLUMN IF NOT EXISTS exchange_rate numeric(18,6)`);
    await queryRunner.query(
      `ALTER TABLE purchase_invoices ADD COLUMN IF NOT EXISTS grn_clearing_amount numeric(18,4) NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE purchase_invoices ADD COLUMN IF NOT EXISTS price_variance_amount numeric(18,4) NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(`ALTER TABLE purchase_returns ADD COLUMN IF NOT EXISTS currency_code varchar(3)`);
    await queryRunner.query(`ALTER TABLE purchase_returns ADD COLUMN IF NOT EXISTS exchange_rate numeric(18,6)`);
    await queryRunner.query(
      `ALTER TABLE raw_material_receipts ADD COLUMN IF NOT EXISTS accrued_amount numeric(18,4) NOT NULL DEFAULT 0`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS supplier_payments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES companies(id),
        supplier_id uuid NOT NULL REFERENCES suppliers(id),
        invoice_id uuid REFERENCES purchase_invoices(id),
        payment_number varchar(50) NOT NULL,
        payment_date date NOT NULL DEFAULT CURRENT_DATE,
        currency_code varchar(3) NOT NULL DEFAULT 'PKR',
        exchange_rate numeric(18,6) NOT NULL DEFAULT 1,
        amount numeric(18,4) NOT NULL,
        amount_base numeric(18,4) NOT NULL,
        wht_amount numeric(18,4) NOT NULL DEFAULT 0,
        payment_mode varchar(30),
        bank_account_id uuid,
        cheque_number varchar(50),
        cheque_date date,
        reference varchar(100),
        notes text,
        journal_id uuid,
        status varchar(20) NOT NULL DEFAULT 'POSTED',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        created_by uuid,
        updated_by uuid,
        is_active boolean NOT NULL DEFAULT true,
        CONSTRAINT uq_supplier_payments_number UNIQUE (company_id, payment_number),
        CONSTRAINT ck_supplier_payments_amount CHECK (amount > 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_supplier_payments_supplier ON supplier_payments (company_id, supplier_id, payment_date)`,
    );
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_supplier_payments_invoice ON supplier_payments (invoice_id)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS supplier_payments`);
    await queryRunner.query(`ALTER TABLE raw_material_receipts DROP COLUMN IF EXISTS accrued_amount`);
    await queryRunner.query(`ALTER TABLE purchase_returns DROP COLUMN IF EXISTS exchange_rate`);
    await queryRunner.query(`ALTER TABLE purchase_returns DROP COLUMN IF EXISTS currency_code`);
    await queryRunner.query(`ALTER TABLE purchase_invoices DROP COLUMN IF EXISTS price_variance_amount`);
    await queryRunner.query(`ALTER TABLE purchase_invoices DROP COLUMN IF EXISTS grn_clearing_amount`);
    await queryRunner.query(`ALTER TABLE purchase_invoices DROP COLUMN IF EXISTS exchange_rate`);
    await queryRunner.query(`ALTER TABLE goods_receipts DROP COLUMN IF EXISTS exchange_rate`);
    await queryRunner.query(`ALTER TABLE goods_receipts DROP COLUMN IF EXISTS currency_code`);
    await queryRunner.query(`ALTER TABLE purchase_orders DROP COLUMN IF EXISTS exchange_rate`);
  }
}
