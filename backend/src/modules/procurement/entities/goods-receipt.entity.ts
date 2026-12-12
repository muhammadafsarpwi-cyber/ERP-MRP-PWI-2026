import { Entity, Column, ManyToOne, JoinColumn, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';
import { Company } from '../../organization/entities/company.entity';
import { PurchaseOrder } from './purchase-order.entity';
import { Supplier } from './supplier.entity';
import { Warehouse } from '../../organization/entities/warehouse.entity';
import { Division } from '../../organization/entities/division.entity';
import { GoodsReceiptLine } from './goods-receipt-line.entity';

@Entity('goods_receipts')
export class GoodsReceipt extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @ManyToOne(() => Company)
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @Column({ name: 'receipt_code', type: 'varchar', length: 50 })
  receiptCode: string;

  @Column({ name: 'po_id', type: 'uuid', nullable: true })
  poId: string | null;

  @ManyToOne(() => PurchaseOrder, { nullable: true })
  @JoinColumn({ name: 'po_id' })
  po: PurchaseOrder | null;

  @Column({ name: 'supplier_id', type: 'uuid' })
  supplierId: string;

  @ManyToOne(() => Supplier)
  @JoinColumn({ name: 'supplier_id' })
  supplier: Supplier;

  @Column({ name: 'warehouse_id', type: 'uuid' })
  warehouseId: string;

  @ManyToOne(() => Warehouse)
  @JoinColumn({ name: 'warehouse_id' })
  warehouse: Warehouse;

  @Column({ name: 'division_id', type: 'uuid', nullable: true })
  divisionId: string | null;

  @ManyToOne(() => Division, { nullable: true, createForeignKeyConstraints: false })
  @JoinColumn({ name: 'division_id' })
  division?: Division | null;

  @Column({ name: 'receipt_date', type: 'timestamp with time zone', nullable: true })
  receiptDate: Date | null;

  @Column({ name: 'delivery_note_number', type: 'varchar', length: 100, nullable: true })
  deliveryNoteNumber: string | null;

  @Column({ name: 'grn_number', type: 'varchar', length: 100, nullable: true })
  grnNumber: string | null;

  @Column({ type: 'varchar', length: 20, default: 'DRAFT' })
  status: string;

  /** Document currency (defaults to the purchase order currency). */
  @Column({ name: 'currency_code', type: 'varchar', length: 3, nullable: true })
  currencyCode: string | null;

  /** Document currency -> company base currency (PKR). 1 for PKR documents; null until set. */
  @Column({ name: 'exchange_rate', type: 'decimal', precision: 18, scale: 6, nullable: true })
  exchangeRate: number | null;

  @Column({ name: 'inspected_by', type: 'uuid', nullable: true })
  inspectedBy: string | null;

  @Column({ name: 'inspected_at', type: 'timestamp with time zone', nullable: true })
  inspectedAt: Date | null;

  @Column({ name: 'posted_by', type: 'uuid', nullable: true })
  postedBy: string | null;

  @Column({ name: 'posted_at', type: 'timestamp with time zone', nullable: true })
  postedAt: Date | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @OneToMany(() => GoodsReceiptLine, (line) => line.receipt)
  lines: GoodsReceiptLine[];
}
