import { Column, Entity, JoinColumn, ManyToOne } from 'typeorm';
import { SoftDeletableEntity } from '../../../common/soft-deletable.entity';
import { Item } from '../../item/entities/item.entity';
import { Warehouse } from '../../organization/entities/warehouse.entity';
import { ProductionEntry } from './production-entry.entity';
import { Shift } from './shift.entity';

/** One Control Cable cut-to-length run: a finished coil (M) cut into finished pieces (PCS) in the same store. */
@Entity('ccd_cutting_packing_entries')
export class CuttingPackingEntry extends SoftDeletableEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  /** CCP-YYYY-NNNNN */
  @Column({ name: 'entry_number', type: 'varchar', length: 30 })
  entryNumber: string;

  @Column({ name: 'division_id', type: 'uuid' })
  divisionId: string;

  @Column({ name: 'section_id', type: 'uuid' })
  sectionId: string;

  @Column({ name: 'department_id', type: 'uuid' })
  departmentId: string;

  @Column({ name: 'entry_date', type: 'date' })
  entryDate: string;

  @Column({ name: 'shift_id', type: 'uuid' })
  shiftId: string;

  @ManyToOne(() => Shift)
  @JoinColumn({ name: 'shift_id' })
  shift: Shift;

  @Column({ name: 'machine_id', type: 'uuid', nullable: true })
  machineId: string | null;

  @Column({ name: 'station_no', type: 'varchar', length: 50 })
  stationNo: string;

  @Column({ name: 'operator_name', type: 'varchar', length: 255 })
  operatorName: string;

  /** Finished Goods store the coil leaves and the pieces enter. */
  @Column({ name: 'warehouse_id', type: 'uuid' })
  warehouseId: string;

  @ManyToOne(() => Warehouse)
  @JoinColumn({ name: 'warehouse_id' })
  warehouse: Warehouse;

  @Column({ name: 'input_item_id', type: 'uuid' })
  inputItemId: string;

  @ManyToOne(() => Item)
  @JoinColumn({ name: 'input_item_id' })
  inputItem: Item;

  @Column({ name: 'input_uom_id', type: 'uuid' })
  inputUomId: string;

  /** Coil length used, scrap included. This is what leaves stock. */
  @Column({ name: 'input_metres', type: 'numeric', precision: 19, scale: 4 })
  inputMetres: number;

  @Column({ name: 'output_item_id', type: 'uuid' })
  outputItemId: string;

  @ManyToOne(() => Item)
  @JoinColumn({ name: 'output_item_id' })
  outputItem: Item;

  @Column({ name: 'output_uom_id', type: 'uuid' })
  outputUomId: string;

  @Column({ name: 'cut_length_mm', type: 'numeric', precision: 12, scale: 3 })
  cutLengthMm: number;

  @Column({ name: 'output_pcs', type: 'numeric', precision: 19, scale: 4 })
  outputPcs: number;

  @Column({ name: 'target_pcs', type: 'numeric', precision: 19, scale: 4, default: 0 })
  targetPcs: number;

  /** outputPcs x cutLengthMm / 1000 */
  @Column({ name: 'net_metres', type: 'numeric', precision: 19, scale: 4 })
  netMetres: number;

  @Column({ name: 'weight_per_metre', type: 'numeric', precision: 15, scale: 6 })
  weightPerMetre: number;

  /** netMetres x weightPerMetre */
  @Column({ name: 'net_weight_kg', type: 'numeric', precision: 19, scale: 4 })
  netWeightKg: number;

  /** inputMetres - netMetres */
  @Column({ name: 'scrap_metres', type: 'numeric', precision: 19, scale: 4, default: 0 })
  scrapMetres: number;

  @Column({ name: 'scrap_weight_kg', type: 'numeric', precision: 19, scale: 4, default: 0 })
  scrapWeightKg: number;

  @Column({ name: 'running_hours', type: 'numeric', precision: 6, scale: 2, default: 0 })
  runningHours: number;

  /** The part of runningHours worked as overtime. */
  @Column({ name: 'overtime_hours', type: 'numeric', precision: 6, scale: 2, default: 0 })
  overtimeHours: number;

  @Column({ type: 'text', nullable: true })
  remarks: string | null;

  /** The customer order (SOC) this cut is made for. Null on cuts made without one. */
  @Column({ name: 'customer_id', type: 'uuid', nullable: true })
  customerId: string | null;

  @Column({ name: 'sales_order_id', type: 'uuid', nullable: true })
  salesOrderId: string | null;

  @Column({ name: 'sales_order_item_id', type: 'uuid', nullable: true })
  salesOrderItemId: string | null;

  /** The Daily Production Entry this run is consolidated into. */
  @Column({ name: 'production_entry_id', type: 'uuid', nullable: true })
  productionEntryId: string | null;

  @ManyToOne(() => ProductionEntry, { nullable: true })
  @JoinColumn({ name: 'production_entry_id' })
  productionEntry: ProductionEntry | null;
}
