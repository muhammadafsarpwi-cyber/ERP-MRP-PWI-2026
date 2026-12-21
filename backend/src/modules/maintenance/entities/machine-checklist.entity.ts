import { Entity, Column, ManyToOne, OneToMany, JoinColumn, Index } from 'typeorm';
import { BaseEntity } from '../../../common/base.entity';
import { SoftDeletableEntity } from '../../../common/soft-deletable.entity';
import { Machine } from '../../production/entities/machine.entity';

export const CHECKLIST_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type ChecklistFrequency = typeof CHECKLIST_FREQUENCIES[number];
export const CHECKLIST_ITEM_STATUSES = ['OK', 'ATTENTION', 'FAIL'] as const;
export type ChecklistItemStatus = typeof CHECKLIST_ITEM_STATUSES[number];
export const CHECKLIST_OVERALL_STATUSES = ['PASS', 'ATTENTION', 'FAIL'] as const;
export type ChecklistOverallStatus = typeof CHECKLIST_OVERALL_STATUSES[number];

/** One preventive checklist per machine; its checkpoints live in machine_checklist_items. */
@Entity('machine_checklist_templates')
@Index(['companyId'])
export class MachineChecklistTemplate extends SoftDeletableEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @Column({ name: 'machine_id', type: 'uuid' })
  machineId: string;

  @ManyToOne(() => Machine)
  @JoinColumn({ name: 'machine_id' })
  machine: Machine;

  @Column({ name: 'division_id', type: 'uuid', nullable: true })
  divisionId: string | null;

  @Column({ name: 'title', type: 'varchar', length: 255, default: 'Preventive Checklist' })
  title: string;

  @Column({ name: 'notes', type: 'text', nullable: true })
  notes: string | null;

  @OneToMany(() => MachineChecklistItem, (item) => item.template)
  items: MachineChecklistItem[];
}

/** A machine-specific inspection point. */
@Entity('machine_checklist_items')
@Index(['machineId', 'frequency', 'sequenceNo'])
export class MachineChecklistItem extends SoftDeletableEntity {
  @Column({ name: 'template_id', type: 'uuid' })
  templateId: string;

  @ManyToOne(() => MachineChecklistTemplate, (t) => t.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'template_id' })
  template: MachineChecklistTemplate;

  @Column({ name: 'machine_id', type: 'uuid' })
  machineId: string;

  @Column({ name: 'sequence_no', type: 'integer', default: 1 })
  sequenceNo: number;

  @Column({ name: 'check_point_title', type: 'varchar', length: 255 })
  checkPointTitle: string;

  @Column({ name: 'inspection_method_or_standard', type: 'text', nullable: true })
  inspectionMethodOrStandard: string | null;

  @Column({ name: 'frequency', type: 'varchar', length: 10 })
  frequency: ChecklistFrequency;

  @Column({ name: 'is_critical', type: 'boolean', default: false })
  isCritical: boolean;
}

/** A completed inspection run of one machine for one date, frequency and shift. */
@Entity('machine_checklist_logs')
@Index(['divisionId', 'inspectionDate'])
@Index(['machineId', 'inspectionDate'])
export class MachineChecklistLog extends SoftDeletableEntity {
  @Column({ name: 'company_id', type: 'uuid' })
  companyId: string;

  @Column({ name: 'machine_id', type: 'uuid' })
  machineId: string;

  @ManyToOne(() => Machine)
  @JoinColumn({ name: 'machine_id' })
  machine: Machine;

  @Column({ name: 'division_id', type: 'uuid', nullable: true })
  divisionId: string | null;

  @Column({ name: 'template_id', type: 'uuid', nullable: true })
  templateId: string | null;

  /** Calendar date in PKT (Asia/Karachi). */
  @Column({ name: 'inspection_date', type: 'date' })
  inspectionDate: string;

  @Column({ name: 'frequency', type: 'varchar', length: 10 })
  frequency: ChecklistFrequency;

  @Column({ name: 'shift', type: 'varchar', length: 20, default: 'GENERAL' })
  shift: string;

  @Column({ name: 'inspected_by_name', type: 'varchar', length: 120 })
  inspectedByName: string;

  @Column({ name: 'overall_status', type: 'varchar', length: 12 })
  overallStatus: ChecklistOverallStatus;

  @Column({ name: 'remarks', type: 'text', nullable: true })
  remarks: string | null;

  @Column({ name: 'ok_count', type: 'integer', default: 0 })
  okCount: number;

  @Column({ name: 'attention_count', type: 'integer', default: 0 })
  attentionCount: number;

  @Column({ name: 'fail_count', type: 'integer', default: 0 })
  failCount: number;

  /** Job card raised from this inspection, when one was. */
  @Column({ name: 'job_card_id', type: 'uuid', nullable: true })
  jobCardId: string | null;

  @OneToMany(() => MachineChecklistLogItem, (i) => i.log)
  items: MachineChecklistLogItem[];
}

/** One checkpoint result inside a log; title and standard are copied so history survives template edits. */
@Entity('machine_checklist_log_items')
@Index(['logId'])
export class MachineChecklistLogItem extends BaseEntity {
  @Column({ name: 'log_id', type: 'uuid' })
  logId: string;

  @ManyToOne(() => MachineChecklistLog, (l) => l.items, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'log_id' })
  log: MachineChecklistLog;

  @Column({ name: 'item_id', type: 'uuid', nullable: true })
  itemId: string | null;

  @Column({ name: 'sequence_no', type: 'integer', default: 1 })
  sequenceNo: number;

  @Column({ name: 'check_point_title', type: 'varchar', length: 255 })
  checkPointTitle: string;

  @Column({ name: 'inspection_method_or_standard', type: 'text', nullable: true })
  inspectionMethodOrStandard: string | null;

  @Column({ name: 'is_critical', type: 'boolean', default: false })
  isCritical: boolean;

  @Column({ name: 'status', type: 'varchar', length: 12 })
  status: ChecklistItemStatus;

  @Column({ name: 'reading_or_note', type: 'varchar', length: 500, nullable: true })
  readingOrNote: string | null;
}
