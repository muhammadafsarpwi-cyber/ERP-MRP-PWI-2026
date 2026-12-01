import { Entity, Column, ManyToOne, JoinColumn, OneToMany } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';
import { Company } from '../../organization/entities/company.entity';
import { Supplier } from './supplier.entity';
import { Quotation } from './quotation.entity';
import { PurchaseRequisition } from './purchase-requisition.entity';
import { PurchaseOrderLine } from './purchase-order-line.entity';
import { PurchaseOrderImportUpdate } from './purchase-order-import-update.entity';
import { Warehouse } from '../../organization/entities/warehouse.entity';

@Entity('purchase_orders')
export class PurchaseOrder extends BaseEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @ManyToOne(() => Company)
  @JoinColumn({ name: 'company_id' })
  company: Company;

  @Column({ name: 'po_code', type: 'varchar', length: 50 })
  poCode: string;

  @Column({ name: 'supplier_id', type: 'uuid' })
  supplierId: string;

  @ManyToOne(() => Supplier)
  @JoinColumn({ name: 'supplier_id' })
  supplier: Supplier;

  @Column({ name: 'quotation_id', type: 'uuid', nullable: true })
  quotationId: string | null;

  @ManyToOne(() => Quotation, { nullable: true })
  @JoinColumn({ name: 'quotation_id' })
  quotation: Quotation;

  @Column({ name: 'requisition_id', type: 'uuid', nullable: true })
  requisitionId: string | null;

  @ManyToOne(() => PurchaseRequisition, { nullable: true })
  @JoinColumn({ name: 'requisition_id' })
  requisition: PurchaseRequisition;

  @Column({ name: 'warehouse_id', type: 'uuid', nullable: true })
  warehouseId: string | null;

  @Column({ name: 'division_id', type: 'uuid', nullable: true })
  divisionId: string | null;

  @ManyToOne(() => Warehouse, { nullable: true })
  @JoinColumn({ name: 'warehouse_id' })
  warehouse: Warehouse | null;

  @Column({ name: 'order_date', type: 'date', nullable: true })
  orderDate: string | null;

  @Column({ name: 'expected_delivery_date', type: 'date', nullable: true })
  expectedDeliveryDate: string | null;

  @Column({ name: 'delivery_address', type: 'text', nullable: true })
  deliveryAddress: string | null;

  @Column({ name: 'payment_terms', type: 'varchar', length: 100, nullable: true })
  paymentTerms: string | null;

  @Column({ name: 'currency_code', type: 'varchar', length: 3, default: 'PKR' })
  currencyCode: string;

  /** Document currency -> company base currency (PKR). 1 for PKR documents; null until set. */
  @Column({ name: 'exchange_rate', type: 'decimal', precision: 18, scale: 6, nullable: true })
  exchangeRate: number | null;

  @Column({ name: 'subtotal', type: 'decimal', precision: 15, scale: 6, default: 0 })
  subtotal: number;

  @Column({ name: 'tax_percent', type: 'decimal', precision: 5, scale: 2, default: 0 })
  taxPercent: number;

  @Column({ name: 'tax_amount', type: 'decimal', precision: 15, scale: 6, default: 0 })
  taxAmount: number;

  @Column({ name: 'discount_percent', type: 'decimal', precision: 5, scale: 2, default: 0 })
  discountPercent: number;

  @Column({ name: 'discount_amount', type: 'decimal', precision: 15, scale: 6, default: 0 })
  discountAmount: number;

  @Column({ name: 'shipping_cost', type: 'decimal', precision: 15, scale: 6, default: 0 })
  shippingCost: number;

  @Column({ name: 'total_amount', type: 'decimal', precision: 15, scale: 6, default: 0 })
  totalAmount: number;

  @Column({ name: 'received_amount', type: 'decimal', precision: 15, scale: 6, default: 0 })
  receivedAmount: number;

  @Column({ name: 'invoiced_amount', type: 'decimal', precision: 15, scale: 6, default: 0 })
  invoicedAmount: number;

  @Column({ type: 'varchar', length: 20, default: 'DRAFT' })
  status: string;

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy: string | null;

  @Column({ name: 'approved_at', type: 'timestamp with time zone', nullable: true })
  approvedAt: Date | null;

  @Column({ name: 'received_by', type: 'uuid', nullable: true })
  receivedBy: string | null;

  @Column({ name: 'received_at', type: 'timestamp with time zone', nullable: true })
  receivedAt: Date | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledBy: string | null;

  @Column({ name: 'cancelled_at', type: 'timestamp with time zone', nullable: true })
  cancelledAt: Date | null;

  @Column({ name: 'cancellation_reason', type: 'text', nullable: true })
  cancellationReason: string | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ name: 'purchase_origin', type: 'varchar', length: 20, default: 'LOCAL' })
  purchaseOrigin: string;

  @Column({ name: 'import_cargo_type', type: 'varchar', length: 30, nullable: true })
  importCargoType: string | null;

  @Column({ name: 'incoterm', type: 'varchar', length: 20, nullable: true })
  incoterm: string | null;

  @Column({ name: 'port_of_loading', type: 'varchar', length: 150, nullable: true })
  portOfLoading: string | null;

  @Column({ name: 'port_of_discharge', type: 'varchar', length: 150, nullable: true })
  portOfDischarge: string | null;

  @Column({ name: 'shipping_line', type: 'varchar', length: 150, nullable: true })
  shippingLine: string | null;

  @Column({ name: 'vessel_name', type: 'varchar', length: 150, nullable: true })
  vesselName: string | null;

  @Column({ name: 'bl_awb_number', type: 'varchar', length: 100, nullable: true })
  blAwbNumber: string | null;

  @Column({ name: 'container_number', type: 'varchar', length: 100, nullable: true })
  containerNumber: string | null;

  @Column({ name: 'lc_tt_number', type: 'varchar', length: 100, nullable: true })
  lcTtNumber: string | null;

  @Column({ name: 'production_ready_date', type: 'date', nullable: true })
  productionReadyDate: string | null;

  @Column({ name: 'etd_date', type: 'date', nullable: true })
  etdDate: string | null;

  @Column({ name: 'eta_date', type: 'date', nullable: true })
  etaDate: string | null;

  @Column({ name: 'import_stage', type: 'varchar', length: 40, nullable: true })
  importStage: string | null;

  @Column({ name: 'eta_revision_count', type: 'int', default: 0 })
  etaRevisionCount: number;

  @OneToMany(() => PurchaseOrderLine, (line) => line.po)
  lines: PurchaseOrderLine[];

  @OneToMany(() => PurchaseOrderImportUpdate, (upd) => upd.purchaseOrder)
  importUpdates: PurchaseOrderImportUpdate[];
}
