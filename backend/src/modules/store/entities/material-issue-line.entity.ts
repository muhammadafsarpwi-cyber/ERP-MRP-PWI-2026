import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, ManyToOne, JoinColumn } from 'typeorm';
import { MaterialIssue } from './material-issue.entity';

@Entity('material_issue_lines')
export class MaterialIssueLine {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'issue_id', type: 'uuid' })
  issueId!: string;

  @ManyToOne(() => MaterialIssue, (mi) => mi.lines, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'issue_id' })
  issue!: MaterialIssue;

  @Column({ name: 'line_number', type: 'int' })
  lineNumber!: number;

  @Column({ name: 'item_id', type: 'uuid' })
  itemId!: string;

  @Column({ name: 'quantity', type: 'decimal', precision: 15, scale: 4 })
  quantity!: number;

  @Column({ name: 'unit_cost', type: 'decimal', precision: 19, scale: 4, nullable: true })
  unitCost?: number | null;

  @Column({ name: 'total_cost', type: 'decimal', precision: 19, scale: 4, nullable: true })
  totalCost?: number | null;

  @Column({ name: 'uom_id', type: 'uuid' })
  uomId!: string;

  @Column({ name: 'batch_id', type: 'uuid', nullable: true })
  batchId!: string | null;

  @Column({ name: 'serial_number', type: 'varchar', length: 100, nullable: true })
  serialNumber!: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  bin!: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  rack!: string | null;

  @Column({ name: 'requires_old_item_return', type: 'boolean', default: false })
  requiresOldItemReturn!: boolean;

  @Column({ name: 'old_item_returned_qty', type: 'decimal', precision: 15, scale: 4, default: 0 })
  oldItemReturnedQty!: number;

  // NULL on legacy rows whose full quantity belongs to their recorded condition.
  @Column({ name: 'old_returned_scrap_qty', type: 'decimal', precision: 15, scale: 4, nullable: true })
  oldReturnedScrapQty?: number | null;

  @Column({ name: 'old_returned_holding_qty', type: 'decimal', precision: 15, scale: 4, nullable: true })
  oldReturnedHoldingQty?: number | null;

  /**
   * Condition of the returned old part: SCRAP (damaged, logged to the scrap pool)
   * or HOLDING (reusable, stocked back into the source store). Mixed returns
   * leave this null. Only legacy rows without split fields default to scrap.
   */
  @Column({ name: 'old_item_return_condition', type: 'varchar', length: 20, nullable: true })
  oldItemReturnCondition!: 'SCRAP' | 'HOLDING' | null;

  @Column({ type: 'text', nullable: true })
  remarks!: string | null;

  /** H2: machine this line is mounted on (drives the machine tool-run lifecycle). */
  @Column({ name: 'machine_id', type: 'uuid', nullable: true })
  machineId!: string | null;

  /** H2: machine position / slot (e.g. "Belt Slot 1", "Bearing #2"); split per unit when quantity > 1. */
  @Column({ name: 'slot_label', type: 'varchar', length: 60, nullable: true })
  slotLabel!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
