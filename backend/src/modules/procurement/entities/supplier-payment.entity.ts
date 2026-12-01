import { Entity, Column, ManyToOne, JoinColumn } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';
import { Supplier } from './supplier.entity';
import { PurchaseInvoice } from './purchase-invoice.entity';

/**
 * One persisted supplier payment (AP subledger debit). Amounts are held in the
 * invoice/document currency and in the company base currency (PKR).
 */
@Entity('supplier_payments')
export class SupplierPayment extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @Column({ name: 'supplier_id', type: 'uuid' })
  supplierId: string;

  @ManyToOne(() => Supplier)
  @JoinColumn({ name: 'supplier_id' })
  supplier: Supplier;

  @Column({ name: 'invoice_id', type: 'uuid', nullable: true })
  invoiceId: string | null;

  @ManyToOne(() => PurchaseInvoice)
  @JoinColumn({ name: 'invoice_id' })
  invoice: PurchaseInvoice;

  @Column({ name: 'payment_number', type: 'varchar', length: 50 })
  paymentNumber: string;

  @Column({ name: 'payment_date', type: 'date' })
  paymentDate: string;

  @Column({ name: 'currency_code', type: 'varchar', length: 3, default: 'PKR' })
  currencyCode: string;

  @Column({ name: 'exchange_rate', type: 'decimal', precision: 18, scale: 6, default: 1 })
  exchangeRate: number;

  /** Amount settled, in the document currency (gross, before withholding tax). */
  @Column({ type: 'decimal', precision: 18, scale: 4 })
  amount: number;

  /** Amount settled, in the company base currency (PKR). */
  @Column({ name: 'amount_base', type: 'decimal', precision: 18, scale: 4 })
  amountBase: number;

  @Column({ name: 'wht_amount', type: 'decimal', precision: 18, scale: 4, default: 0 })
  whtAmount: number;

  @Column({ name: 'payment_mode', type: 'varchar', length: 30, nullable: true })
  paymentMode: string | null;

  @Column({ name: 'bank_account_id', type: 'uuid', nullable: true })
  bankAccountId: string | null;

  @Column({ name: 'cheque_number', type: 'varchar', length: 50, nullable: true })
  chequeNumber: string | null;

  @Column({ name: 'cheque_date', type: 'date', nullable: true })
  chequeDate: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  reference: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ name: 'journal_id', type: 'uuid', nullable: true })
  journalId: string | null;

  @Column({ type: 'varchar', length: 20, default: 'POSTED' })
  status: string;
}
