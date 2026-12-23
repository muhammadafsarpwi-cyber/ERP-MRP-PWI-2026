import { Injectable, Logger, NotFoundException, BadRequestException, ForbiddenException, ConflictException, OnModuleInit, Optional, Inject, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isLooseUuid as isUUID } from '../../../common/uuid-loose.validator';
import { Repository, DataSource, EntityManager, MoreThanOrEqual } from 'typeorm';
import { withTransaction } from '../../../common/transaction.util';
import { maintenanceMaterialCondition } from '../../../common/store-item-scope.util';
import { MaintenanceJobCard } from '../entities/maintenance-job-card.entity';
import { MaintenanceJobCardTechnician } from '../entities/maintenance-job-card-technician.entity';
import { MaintenanceJobCardPart } from '../entities/maintenance-job-card-part.entity';
import { MaintenanceJobCardAttachment } from '../entities/maintenance-job-card-attachment.entity';
import { MaintenanceJobCardStatusHistory } from '../entities/maintenance-job-card-status-history.entity';
import { MaintenanceJobCardWorkLog } from '../entities/maintenance-job-card-work-log.entity';
import { Machine } from '../../production/entities/machine.entity';
import { ErpUser } from '../../user/entities/erp-user.entity';
import { Department } from '../../organization/entities/department.entity';
import { Division } from '../../organization/entities/division.entity';
import { Section } from '../../organization/entities/section.entity';
import { MaintenanceComplaintCategory } from '../entities/maintenance-complaint-category.entity';
import { MaintenanceFailureCategory } from '../entities/maintenance-failure-category.entity';
import { MaintenanceRootCauseCategory } from '../entities/maintenance-root-cause-category.entity';
import { MaintenanceTechnician } from '../entities/maintenance-technician.entity';
import { MaintenanceTeam } from '../entities/maintenance-team.entity';
import { JobCardStatus, MaintenanceType, VALID_TRANSITIONS } from '../enums';
import { ActivityLogService } from '../../audit/services/activity-log.service';
import { MaintenanceUserResolverService } from './maintenance-user-resolver.service';
import { NotificationEngineService } from '../../notification/notification-engine.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { StockLedger } from '../../inventory/entities/stock-ledger.entity';
import { InventoryBalance } from '../../inventory/entities/inventory-balance.entity';
import { InventoryPolicy } from '../../inventory/entities/inventory-policy.entity';
import { BarcodeService } from '../../barcode/services/barcode.service';
import { BarcodeEntityType } from '../../barcode/entities/barcode.entity';
import { StoreService } from '../../store/services/store.service';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { AdminAuditActor } from '../../../common/utils/admin-override.util';
import { ensureComponentLifePmSchema, ensureJobCardCloseoutSchema, ensureMaintenanceStoreLinkSchema } from './maintenance-store-link.schema';
import { computeJobCardTimeMetrics, JobCardTimeMetrics } from './job-card-time-metrics.util';
import { downtimeMinutesSql, isWorkFinished, parsePktDateTime, recordDowntime } from './job-card-downtime.util';
import { partLineTotal, partLineTotalSql, resolvePartCost, sumPartLines } from './job-card-cost.util';
import { syncMachineMaintenanceStatus } from './machine-breakdown.util';
import { completePmForClosedJobCardTx } from './pm-completion.util';
import {
  CLOSED_JOB_CARD_STATUSES,
  FINISHED_JOB_CARD_STATUSES,
  UNPLANNED_MAINTENANCE_TYPES,
  computeMaintenanceKpis,
  isOpenJobCard,
  jobCardClosedAtMs,
  jobCardDowntimeMinutes,
} from './maintenance-kpi.util';
import {
  CreateJobCardDto,
  UpdateJobCardDto,
  AssignJobCardDto,
  StartJobCardDto,
  AddJobCardPartDto,
  WaitingForPartsDto,
  AddWorkLogDto,
  RejectJobCardDto,
  JobCardQueryDto,
} from '../dto';

/** Administrator / Super Administrator context, built from the authenticated request only. */
export interface MaintenanceActorContext {
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  actor?: AdminAuditActor;
}

/** A job card in one of these states is locked: only an Administrator may change it, with a reason. */
export const LOCKED_JOB_CARD_STATUSES: JobCardStatus[] = [JobCardStatus.CLOSED, JobCardStatus.CANCELLED, JobCardStatus.APPROVED];

/** Minimum length of a reason for an Administrator override, a cancel or a delete. */
export const MAINTENANCE_REASON_MIN = 5;

/** A machine may have only one job card in these statuses at a time. */
export const ACTIVE_JOB_CARD_STATUSES: string[] = [
  JobCardStatus.OPEN,
  JobCardStatus.ASSIGNED,
  JobCardStatus.IN_PROGRESS,
  JobCardStatus.ON_HOLD,
  JobCardStatus.WAITING_FOR_PARTS,
];

/** Marker the frontend uses to offer an Administrator override for a second active job card. */
export const ACTIVE_JOB_CARD_OVERRIDE_MARKER = 'An Administrator can open another job card with an override reason.';

/** Part stock statuses that record a demand only (nothing is issued from Store yet). */
const REQUEST_ONLY_STOCK_STATUSES = ['OUT_OF_STOCK', 'PENDING_PROCUREMENT'];
/** Role of a job card technician row that holds a typed name (external mechanic) instead of a master link. */
export const EXTERNAL_TECHNICIAN_ROLE = 'EXTERNAL';
/** How far ahead of the server clock a manually entered action time may be (keep in step with the job card window). */
const ACTION_TIME_FUTURE_TOLERANCE_MINUTES = 60;
/** Action times are compared by whole minute, the precision of the date & time picker. */
const toWholeMinute = (d: Date): number => Math.floor(d.getTime() / 60000);
/** DD/MM/YYYY HH:mm PKT, for validation messages. */
const formatActionTime = (d: Date): string => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')} PKT`;
};

@Injectable()
export class MaintenanceJobCardService implements OnModuleInit {
  private readonly logger = new Logger(MaintenanceJobCardService.name);

  async onModuleInit(): Promise<void> {
    try {
      await ensureMaintenanceStoreLinkSchema(this.dataSource);
      await ensureJobCardCloseoutSchema(this.dataSource);
      await ensureComponentLifePmSchema(this.dataSource);
    } catch (err) {
      this.logger.warn(`Could not auto-migrate maintenance_job_card_parts columns: ${err}`);
    }
  }

  constructor(
    @InjectRepository(MaintenanceJobCard)
    private readonly jobCardRepo: Repository<MaintenanceJobCard>,
    @InjectRepository(MaintenanceJobCardTechnician)
    private readonly technicianRepo: Repository<MaintenanceJobCardTechnician>,
    @InjectRepository(MaintenanceJobCardPart)
    private readonly partRepo: Repository<MaintenanceJobCardPart>,
    @InjectRepository(MaintenanceJobCardAttachment)
    private readonly attachmentRepo: Repository<MaintenanceJobCardAttachment>,
    @InjectRepository(MaintenanceJobCardStatusHistory)
    private readonly historyRepo: Repository<MaintenanceJobCardStatusHistory>,
    @InjectRepository(MaintenanceJobCardWorkLog)
    private readonly workLogRepo: Repository<MaintenanceJobCardWorkLog>,
    @InjectRepository(Machine)
    private readonly machineRepo: Repository<Machine>,
    @InjectRepository(ErpUser)
    private readonly userRepo: Repository<ErpUser>,
    @InjectRepository(Department)
    private readonly departmentRepo: Repository<Department>,
    @InjectRepository(MaintenanceComplaintCategory)
    private readonly complaintCategoryRepo: Repository<MaintenanceComplaintCategory>,
    @InjectRepository(Division)
    private readonly divisionRepo: Repository<Division>,
    @InjectRepository(Section)
    private readonly sectionRepo: Repository<Section>,
    @InjectRepository(MaintenanceFailureCategory)
    private readonly failureCategoryRepo: Repository<MaintenanceFailureCategory>,
    @InjectRepository(MaintenanceRootCauseCategory)
    private readonly rootCauseCategoryRepo: Repository<MaintenanceRootCauseCategory>,
    @InjectRepository(MaintenanceTechnician)
    private readonly maintenanceTechnicianRepo: Repository<MaintenanceTechnician>,
    @InjectRepository(MaintenanceTeam)
    private readonly teamRepo: Repository<MaintenanceTeam>,
    private readonly dataSource: DataSource,
    private readonly activityLog: ActivityLogService,
    private readonly inventoryBalanceService: InventoryBalanceService,
    private readonly userResolver: MaintenanceUserResolverService,
    private readonly notificationEngine: NotificationEngineService,
    private readonly barcodeService: BarcodeService,
    @Optional()
    @Inject(forwardRef(() => StoreService))
    private readonly storeService?: StoreService,
  ) {}

  async create(dto: CreateJobCardDto, userId: string, ctx?: MaintenanceActorContext): Promise<MaintenanceJobCard> {
    const erpUserId = await this.userResolver.resolve(userId);
    const machine = await this.machineRepo.findOne({ where: { id: dto.machineId, isActive: true } });
    if (!machine) {
      throw new NotFoundException(`Machine with ID '${dto.machineId}' not found`);
    }
    if (machine.companyId !== dto.companyId) {
      throw new BadRequestException('Selected machine does not belong to the selected company');
    }
    if (machine.divisionId !== dto.divisionId || machine.sectionId !== dto.sectionId) {
      throw new BadRequestException('Selected machine does not belong to the selected division and section');
    }

    const division = await this.divisionRepo.findOne({ where: { id: dto.divisionId, isActive: true } });
    if (!division) throw new NotFoundException(`Division with ID '${dto.divisionId}' not found`);
    if (division.companyId !== dto.companyId) throw new BadRequestException('Selected division does not belong to the selected company');

    const section = await this.sectionRepo.findOne({ where: { id: dto.sectionId, isActive: true } });
    if (!section) throw new NotFoundException(`Section with ID '${dto.sectionId}' not found`);
    if (section.divisionId !== dto.divisionId) throw new BadRequestException('Selected section does not belong to the selected division');

    if (dto.assignedDepartmentId) {
      const department = await this.departmentRepo.findOne({ where: { id: dto.assignedDepartmentId, isActive: true } });
      if (!department) {
        throw new NotFoundException(`Department with ID '${dto.assignedDepartmentId}' not found`);
      }
      if (department.companyId !== dto.companyId || (department.divisionId && department.divisionId !== dto.divisionId) || (department.sectionId && department.sectionId !== dto.sectionId)) {
        throw new BadRequestException('Selected department does not belong to the selected machine organization context');
      }
    }

    if (dto.complaintCategoryId) {
      const category = await this.complaintCategoryRepo.findOne({ where: { id: dto.complaintCategoryId, isActive: true } });
      if (!category) {
        throw new NotFoundException(`Complaint category with ID '${dto.complaintCategoryId}' not found`);
      }
      if (category.companyId && category.companyId !== dto.companyId) {
        throw new BadRequestException('Selected complaint category does not belong to the selected company');
      }
    }
    if (dto.failureCategoryId) {
      const failureCategory = await this.failureCategoryRepo.findOne({ where: { id: dto.failureCategoryId, isActive: true } });
      if (!failureCategory) throw new NotFoundException(`Failure category with ID '${dto.failureCategoryId}' not found`);
      if (failureCategory.companyId && failureCategory.companyId !== dto.companyId) throw new BadRequestException('Selected failure category does not belong to the selected company');
    }
    if (dto.rootCauseCategoryId) {
      const rootCause = await this.rootCauseCategoryRepo.findOne({ where: { id: dto.rootCauseCategoryId, isActive: true } });
      if (!rootCause) throw new NotFoundException(`Root cause category with ID '${dto.rootCauseCategoryId}' not found`);
      if (rootCause.companyId && rootCause.companyId !== dto.companyId) throw new BadRequestException('Selected root cause category does not belong to the selected company');
    }

    // One active job card per machine: fail fast before a number is taken.
    // The same check re-runs under a machine row lock inside the transaction.
    const preOverride = await this.assertNoActiveJobCardTx(this.dataSource.manager, machine, null, ctx, dto.adminReason, false);

    const jobCardNo = await this.generateJobCardNo(dto.companyId);
    const reportedAt = this.parseActionTimestamp(dto.reportedAt ?? dto.requestedAt, 'Breakdown / Reported Date & Time');

    const jobCard = this.jobCardRepo.create({
      companyId: dto.companyId,
      divisionId: dto.divisionId,
      sectionId: dto.sectionId,
      jobCardNo,
      bookNumber: dto.bookNumber?.trim() || null,
      machineId: dto.machineId,
      complaint: dto.complaint,
      priority: dto.priority || ('MEDIUM' as any),
      maintenanceType: dto.maintenanceType || MaintenanceType.BREAKDOWN,
      complaintCategoryId: dto.complaintCategoryId || null,
      failureCategoryId: dto.failureCategoryId || null,
      rootCauseCategoryId: dto.rootCauseCategoryId || null,
      assignedDepartmentId: dto.assignedDepartmentId || machine.departmentId || null,
      description: dto.description || null,
      requestedBy: dto.requestedBy || erpUserId,
      requestedAt: reportedAt,
      currentStatus: JobCardStatus.OPEN,
      createdBy: erpUserId,
      updatedBy: erpUserId,
    });

    // C3: card, its history and the machine status change commit together.
    const saved = await withTransaction(this.dataSource, async (manager) => {
      const override = (await this.assertNoActiveJobCardTx(manager, machine, null, ctx, dto.adminReason, true)) ?? preOverride;
      const row = await manager.getRepository(MaintenanceJobCard).save(jobCard);
      if (override) {
        await this.auditTx(manager, erpUserId, ctx, {
          action: 'ADMIN_OVERRIDE_SECOND_ACTIVE_JOB_CARD',
          jobCard: row,
          previousStatus: JobCardStatus.OPEN,
          details: `Job card ${row.jobCardNo} opened on machine ${override.machineCode} while ${override.existing} is still active.`,
          reason: override.reason,
        });
      }
      await manager.save(
        manager.create(MaintenanceJobCardStatusHistory, {
          jobCardId: row.id,
          fromStatus: null,
          toStatus: JobCardStatus.OPEN,
          changedBy: erpUserId,
          changedAt: reportedAt,
          remarks: 'Job card created',
        }),
      );
      await syncMachineMaintenanceStatus(manager, row.machineId, { actorId: erpUserId, source: `job card ${jobCardNo} created` });
      return row;
    });
    await this.logActivity(erpUserId, 'JOB_CARD_CREATED', saved.id, jobCardNo);
    this.emitJobCardEvent('MAINT_JOB_CARD_CREATED', saved.id, userId);

    // Auto-create centralized barcode registry entry
    try {
      await this.barcodeService.ensureBarcodeForEntity(
        dto.companyId,
        BarcodeEntityType.JOB_CARD,
        saved.id,
        jobCardNo,
        `Job Card ${jobCardNo}`,
        userId,
      );
    } catch (err) {
      this.logger.warn(`Failed to create centralized barcode for job card ${saved.id}: ${err}`);
    }

    return this.findOne(saved.id);
  }

  async importCsv(file: any, companyId: string, userId: string): Promise<any> {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    const fileName = (file.originalname || '').toLowerCase();
    if (!fileName.endsWith('.csv') && file.mimetype !== 'text/csv' && file.mimetype !== 'application/vnd.ms-excel') {
      throw new BadRequestException('Invalid file format. Please upload a CSV file.');
    }
    const content = file.buffer ? file.buffer.toString('utf8') : String(file.originalname || '');
    if (!content || !content.trim()) {
      throw new BadRequestException('The uploaded CSV file is empty.');
    }

    const rows = this.parseCsv(content);
    if (rows.length < 2) {
      throw new BadRequestException('CSV must contain a header row and at least one data row.');
    }

    const headers = rows[0].map(h => this.normalizeKey(h));
    const headerSet = new Set(headers);
    const machineKey = ['MACHINECODE', 'MACHINENUMBER', 'MACHINENO', 'MACHINEID', 'MACHINE']
      .find(k => headerSet.has(k));
    if (!machineKey) {
      throw new BadRequestException(
        'Missing required column "machineCode" (or "machineNumber"/"machineId"). Please include a column identifying the machine.',
      );
    }
    if (!headerSet.has('COMPLAINT')) {
      throw new BadRequestException('Missing required column "complaint".');
    }

    const erpUserId = await this.userResolver.resolve(userId);
    const now = new Date();
    const results: Array<{ row: number; status: string; message: string }> = [];
    let imported = 0;

    const cardsToSave: Partial<MaintenanceJobCard>[] = [];
    const pending: Array<{ rowIndex: number; card: Partial<MaintenanceJobCard>; jobCardNo?: string }> = [];
    const usedNumbers = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const raw = rows[i];
      const rowNumber = i + 1;
      const record: Record<string, string> = {};
      raw.forEach((value, idx) => { record[this.normalizeKey(headers[idx] || `col${idx}`)] = (value || '').trim(); });

      const pushError = (message: string) => results.push({ row: rowNumber, status: 'error', message });
      const card = await this.buildCardFromImport(record, companyId, erpUserId, now, machineKey, pushError);
      if (!card) continue; // an error was already pushed

      const explicitNo = record.JOBCARDNO;
      let jobCardNo: string | undefined;
      if (explicitNo) {
        if (usedNumbers.has(explicitNo)) {
          pushError(`Duplicate job card number "${explicitNo}" within the uploaded file.`);
          continue;
        }
        const dup = await this.jobCardRepo.findOne({ where: { jobCardNo: explicitNo } });
        if (dup) {
          pushError(`Duplicate job card number "${explicitNo}". This number already exists.`);
          continue;
        }
        jobCardNo = explicitNo;
        usedNumbers.add(explicitNo);
      } else {
        let candidate = await this.generateJobCardNo(companyId);
        while (usedNumbers.has(candidate)) {
          const parts = candidate.split('-');
          const seq = (parseInt(parts[parts.length - 1], 10) || 0) + 1;
          candidate = `${parts.slice(0, -1).join('-')}-${seq.toString().padStart(4, '0')}`;
        }
        jobCardNo = candidate;
        usedNumbers.add(candidate);
      }
      cardsToSave.push({ ...card, jobCardNo });
      pending.push({ rowIndex: rowNumber, card: { ...card, jobCardNo }, jobCardNo });
    }

    if (cardsToSave.length > 0) {
      await this.dataSource.transaction(async (manager) => {
        for (const p of pending) {
          const saved = await manager.save(manager.create(MaintenanceJobCard, p.card));
          await manager.save(
            manager.create(MaintenanceJobCardStatusHistory, {
              jobCardId: saved.id,
              fromStatus: null,
              toStatus: JobCardStatus.OPEN,
              changedBy: erpUserId,
              remarks: 'Imported via CSV',
            }),
          );
          imported += 1;
          results.push({ row: p.rowIndex, status: 'imported', message: `Imported job card ${p.jobCardNo}` });
        }
        const machineIds = Array.from(new Set(pending.map((p) => p.card.machineId).filter(Boolean))) as string[];
        for (const machineId of machineIds) {
          await syncMachineMaintenanceStatus(manager, machineId, { actorId: erpUserId, source: 'job cards imported via CSV' });
        }
      });
      try {
        await this.logActivity(erpUserId, 'JOB_CARDS_IMPORTED', '', `${imported} job card(s) imported`);
      } catch { /* best-effort */ }
    }

    return {
      totalRows: rows.length - 1,
      imported,
      failed: results.length - imported,
      results,
    };
  }

  private parseCsv(content: string): string[][] {
    const rows: string[][] = [];
    let field = '';
    let row: string[] = [];
    let inQuotes = false;
    const input = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    const pushField = () => { row.push(field); field = ''; };
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (inQuotes) {
        if (ch === '"') {
          if (input[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        pushField();
      } else if (ch === '\n') {
        pushField();
        rows.push(row);
        row = [];
      } else {
        field += ch;
      }
    }
    if (field.length > 0 || row.length > 0) {
      pushField();
      rows.push(row);
    }
    return rows.filter(r => !(r.length === 1 && r[0].trim() === ''));
  }

  private normalizeKey(value: string): string {
    return (value || '').trim().toUpperCase();
  }

  private async buildCardFromImport(
    record: Record<string, string>,
    companyId: string,
    erpUserId: string,
    now: Date,
    machineKey: string,
    pushError: (message: string) => void,
  ): Promise<Partial<MaintenanceJobCard> | null> {
    const machineValue = record[machineKey] || record[machineKey.toLowerCase()];
    if (!machineValue) {
      pushError('Missing machine identifier.');
      return null;
    }
    const complaint = record.COMPLAINT;
    if (!complaint) {
      pushError('Missing required "complaint".');
      return null;
    }

    let machine: Machine | null = null;
    if (isUUID(machineValue)) {
      const m = await this.machineRepo.findOne({ where: { id: machineValue, companyId, isActive: true } });
      if (m) machine = m;
    }
    if (!machine) {
      machine = await this.machineRepo
        .createQueryBuilder('m')
        .where('m.companyId = :companyId', { companyId })
        .andWhere('m.isActive = true')
        .andWhere('(m.machine_code = :v OR m.machine_number = :v OR m.machine_name = :v OR m.machine_id = :v)', { v: machineValue })
        .getOne();
    }
    if (!machine) {
      pushError(`Invalid machine "${machineValue}". No active machine matches in the selected company.`);
      return null;
    }

    const priority = record.PRIORITY ? this.normalizePriority(record.PRIORITY) : 'MEDIUM';
    const maintenanceType = record.MAINTENANCETYPE ? this.normalizeMaintenanceType(record.MAINTENANCETYPE) : undefined;

    let assignedDepartmentId: string | null = machine.departmentId || null;
    if (record.ASSIGNEDDEPARTMENTID) {
      if (!isUUID(record.ASSIGNEDDEPARTMENTID)) {
        pushError(`Invalid assignedDepartmentId "${record.ASSIGNEDDEPARTMENTID}". Must be a valid ID.`);
        return null;
      }
      const department = await this.departmentRepo.findOne({ where: { id: record.ASSIGNEDDEPARTMENTID, isActive: true } });
      if (!department) {
        pushError(`Invalid department "${record.ASSIGNEDDEPARTMENTID}". Department not found.`);
        return null;
      }
      if (department.companyId !== companyId || (department.divisionId && department.divisionId !== machine.divisionId) || (department.sectionId && department.sectionId !== machine.sectionId)) {
        pushError('Selected department does not belong to the machine organization context.');
        return null;
      }
      assignedDepartmentId = department.id;
    }

    let requestedBy: string | null = erpUserId;
    if (record.REQUESTEDBY) {
      const requester = await this.userRepo
        .createQueryBuilder('u')
        .where('(u.email = :v OR u.id = :v)', { v: record.REQUESTEDBY })
        .getOne();
      if (requester) requestedBy = requester.id;
    }

    let requestedAt: Date = now;
    if (record.REQUESTEDAT) {
      const parsed = new Date(record.REQUESTEDAT);
      if (!Number.isNaN(parsed.getTime())) requestedAt = parsed;
    }

    const invalidFields: string[] = [];
    if (record.PRIORITY && !['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(priority)) invalidFields.push('priority');
    if (record.MAINTENANCETYPE && !maintenanceType) invalidFields.push('maintenanceType');
    if (invalidFields.length) {
      pushError(`Invalid value(s): ${invalidFields.join(', ')}.`);
      return null;
    }

    return {
      companyId,
      divisionId: machine.divisionId ?? undefined,
      sectionId: machine.sectionId ?? undefined,
      machineId: machine.id,
      complaint,
      priority: priority as any,
      maintenanceType: (maintenanceType as any) || MaintenanceType.BREAKDOWN,
      assignedDepartmentId,
      description: record.DESCRIPTION || null,
      requestedBy,
      requestedAt,
      currentStatus: JobCardStatus.OPEN,
      createdBy: erpUserId,
      updatedBy: erpUserId,
    };
  }

  private normalizePriority(value: string): string {
    const v = String(value).trim().toUpperCase();
    if (v === 'CRIT' || v === 'CRITICAL') return 'CRITICAL';
    if (v === 'HIGH') return 'HIGH';
    if (v === 'LOW') return 'LOW';
    if (v === 'MED' || v === 'MEDIUM' || v === 'NORMAL' || v === 'MODERATE' || v === 'NONE') return 'MEDIUM';
    return v;
  }

  private normalizeMaintenanceType(value: string): MaintenanceType | undefined {
    const v = String(value).trim().toUpperCase();
    if (v === 'BREAKDOWN' || v === 'BREAK DOWN' || v === 'BREAKDOWN MAINTENANCE') return MaintenanceType.BREAKDOWN;
    if (v === 'PREVENTIVE' || v === 'PREVENTIVE MAINTENANCE' || v === 'PM') return MaintenanceType.PREVENTIVE;
    if (v === 'CORRECTIVE' || v === 'CORRECTIVE MAINTENANCE' || v === 'CM') return MaintenanceType.CORRECTIVE;
    if (v === 'INSPECTION' || v === 'INSPECT') return MaintenanceType.INSPECTION;
    if (v === 'EMERGENCY' || v === 'URGENT') return MaintenanceType.EMERGENCY;
    return undefined;
  }

  async findAll(query: JobCardQueryDto, allowedDivisionIds?: string[]): Promise<{ data: MaintenanceJobCard[]; total: number }> {
    const { page = 1, limit = 20, search, companyId, machineId, divisionId, sectionId, assignedDepartmentId, currentStatus, statuses, priority, maintenanceType, technicianUserId, dateFrom, dateTo } = query;

    const qb = this.jobCardRepo.createQueryBuilder('jc');
    qb.leftJoinAndSelect('jc.machine', 'machine');
    qb.leftJoinAndSelect('jc.division', 'division');
    qb.leftJoinAndSelect('jc.section', 'section');
    qb.leftJoinAndSelect('jc.assignedDepartment', 'department');
    qb.leftJoinAndSelect('machine.division', 'machineDivision');
    qb.leftJoinAndSelect('machine.section', 'machineSection');
    qb.leftJoinAndSelect('machine.department', 'machineDepartment');
    qb.leftJoinAndSelect('jc.requestedByUser', 'requester');
    qb.leftJoinAndSelect('jc.company', 'company');
    qb.leftJoinAndSelect('jc.technicians', 'technicians');
    qb.leftJoinAndSelect('technicians.technicianUser', 'technicianUser');
    qb.leftJoinAndSelect('technicians.technician', 'technicianMaster');
    qb.leftJoinAndSelect('jc.parts', 'parts');
    qb.leftJoinAndSelect('parts.item', 'partItem');
    qb.leftJoinAndSelect('parts.uom', 'partUom');

    if (allowedDivisionIds && allowedDivisionIds.length > 0) {
      qb.andWhere('(jc.divisionId IN (:...allowedDivisionIds) OR machine.divisionId IN (:...allowedDivisionIds))', { allowedDivisionIds });
    } else if (allowedDivisionIds && allowedDivisionIds.length === 0) {
      qb.andWhere('1 = 0');
    }

    if (companyId) {
      qb.andWhere('jc.companyId = :companyId', { companyId });
    }
    if (machineId) {
      qb.andWhere('jc.machineId = :machineId', { machineId });
    }
    if (divisionId) {
      qb.andWhere('(jc.divisionId = :divisionId OR machine.divisionId = :divisionId)', { divisionId });
    }
    if (sectionId) {
      qb.andWhere('(jc.sectionId = :sectionId OR machine.sectionId = :sectionId)', { sectionId });
    }
    if (assignedDepartmentId) {
      qb.andWhere('jc.assignedDepartmentId = :assignedDepartmentId', { assignedDepartmentId });
    }
    // Multi-status queue filter (e.g. "Started" = OPEN,ASSIGNED). Comma
    // separated; OR semantics. Takes precedence over a single currentStatus.
    if (statuses) {
      const list = statuses.split(',').map((s: string) => s.trim()).filter(Boolean);
      if (list.length) {
        qb.andWhere('jc.currentStatus IN (:...statuses)', { statuses: list });
      }
    } else if (currentStatus) {
      qb.andWhere('jc.currentStatus = :currentStatus', { currentStatus });
    }
    if (priority) {
      qb.andWhere('jc.priority = :priority', { priority });
    }
    if (maintenanceType) {
      qb.andWhere('jc.maintenanceType = :maintenanceType', { maintenanceType });
    }
    if (technicianUserId) {
      qb.innerJoin('maintenance_job_card_technicians', 't', 't.job_card_id = jc.id AND t.technician_user_id = :technicianUserId', { technicianUserId });
    }
    if (search) {
      qb.andWhere(
        '(jc.jobCardNo ILIKE :search OR jc.bookNumber ILIKE :search OR jc.complaint ILIKE :search OR machine.machineCode ILIKE :search OR machine.machineNumber ILIKE :search OR machine.name ILIKE :search OR machine.machineId ILIKE :search OR EXISTS (SELECT 1 FROM maintenance_job_card_technicians t2 LEFT JOIN erp_users u2 ON u2.id = t2.technician_user_id WHERE t2.job_card_id = jc.id AND (u2.display_name ILIKE :search OR u2.first_name ILIKE :search OR u2.last_name ILIKE :search OR u2.email ILIKE :search)))',
        { search: `%${search}%` },
      );
    }
    if (dateFrom) {
      qb.andWhere('jc.requestedAt >= :dateFrom', { dateFrom });
    }
    if (dateTo) {
      qb.andWhere('jc.requestedAt <= :dateTo', { dateTo: dateTo + 'T23:59:59.999Z' });
    }

    qb.orderBy('jc.requestedAt', 'DESC');
    qb.skip((page - 1) * limit);
    qb.take(limit);

    const [data, total] = await qb.getManyAndCount();
    await this.attachTimeMetrics(data);
    await this.attachUserNames(data);
    return { data, total };
  }

  /** Job card with its time breakdown (detail pop-up). */
  async findOneWithMetrics(id: string): Promise<MaintenanceJobCard & { timeMetrics?: JobCardTimeMetrics }> {
    const card = await this.findOne(id);
    await this.attachTimeMetrics([card]);
    await this.attachUserNames([card]);
    return card;
  }

  /** Time breakdown of one job card: reported, waiting, parts hold, on hold, working, total. */
  async getTimeMetrics(id: string): Promise<JobCardTimeMetrics> {
    const card = await this.findOneWithMetrics(id);
    return (card as any).timeMetrics;
  }

  /** Adds `timeMetrics` to each card from one batched status-history query. */
  private async attachTimeMetrics(cards: MaintenanceJobCard[]): Promise<void> {
    if (!cards.length) return;
    const ids = cards.map((c) => c.id);
    const rows: Array<{ job_card_id: string; to_status: string; changed_at: Date }> = await this.dataSource.query(
      `SELECT job_card_id, to_status, changed_at FROM maintenance_job_card_status_history
        WHERE job_card_id = ANY($1::uuid[]) ORDER BY changed_at ASC`,
      [ids],
    );
    const byCard = new Map<string, Array<{ toStatus: string; createdAt: Date }>>();
    for (const r of rows || []) {
      const list = byCard.get(r.job_card_id) ?? [];
      list.push({ toStatus: r.to_status, createdAt: r.changed_at });
      byCard.set(r.job_card_id, list);
    }
    const now = new Date();
    for (const card of cards) {
      (card as any).timeMetrics = computeJobCardTimeMetrics(card as any, byCard.get(card.id) ?? [], now);
    }
  }

  /** Attaches resolved display names (`createdByName`, `updatedByName`) from `erp_users`. */
  private async attachUserNames(cards: MaintenanceJobCard[]): Promise<void> {
    if (!cards.length) return;
    const ids = new Set<string>();
    for (const c of cards) {
      if (c.createdBy && isUUID(c.createdBy)) ids.add(c.createdBy);
      if (c.updatedBy && isUUID(c.updatedBy)) ids.add(c.updatedBy);
      if (c.requestedBy && isUUID(c.requestedBy)) ids.add(c.requestedBy);
    }
    const nameById = new Map<string, string>();
    if (ids.size > 0) {
      const rows: Array<{ id: string; full_name: string | null }> = await this.dataSource.query(
        `SELECT id,
                COALESCE(
                  NULLIF(TRIM(display_name), ''),
                  NULLIF(TRIM(CONCAT(COALESCE(first_name, ''), ' ', COALESCE(last_name, ''))), ''),
                  email
                ) AS full_name
           FROM erp_users
          WHERE id = ANY($1::uuid[])`,
        [Array.from(ids)],
      );
      for (const r of rows || []) {
        if (r.full_name) nameById.set(r.id, r.full_name);
      }
    }
    const formatRelUser = (u: any): string | null => {
      if (!u) return null;
      const full = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
      return (u.displayName || full || u.email || null) as string | null;
    };
    for (const c of cards) {
      const reqName = (c.requestedBy ? nameById.get(c.requestedBy) : null) || formatRelUser(c.requestedByUser);
      const createdName = (c.createdBy ? nameById.get(c.createdBy) : null) || reqName;
      const updatedName = (c.updatedBy ? nameById.get(c.updatedBy) : null) || createdName;
      if (createdName) (c as any).createdByName = createdName;
      if (updatedName) (c as any).updatedByName = updatedName;
    }
  }

  async findOne(id: string): Promise<MaintenanceJobCard> {
    const jobCard = await this.jobCardRepo.findOne({
      where: { id },
      relations: [
        'division', 'section', 'machine', 'machine.division', 'machine.section', 'machine.department', 'assignedDepartment', 'requestedByUser', 'complaintCategory', 'rootCauseCategory', 'failureCategory',
        'startedByUser', 'completedByUser', 'closedByUser', 'verifiedByUser', 'approvedByUser',
        'company',
        'team',
        'technicians',
        'technicians.technicianUser',
        'technicians.technician',
        'parts',
        'parts.item',
        'parts.uom',
      ],
    });
    if (!jobCard) {
      throw new NotFoundException(`Job Card with ID '${id}' not found`);
    }
    return jobCard;
  }

  /**
   * Detach loaded TypeORM relation objects before calling .save(jobCard) so that:
   * 1. OneToMany arrays (`technicians`, `parts`) never trigger `SET job_card_id = NULL`
   *    on child tables when rows were inserted/updated separately.
   * 2. ManyToOne relation objects (`startedByUser: null`, `completedByUser: null`, etc.)
   *    never overwrite newly assigned FK columns (`startedBy`, `completedBy`, `rootCauseCategoryId`, etc.).
   */
  private detachRelations(jobCard: MaintenanceJobCard): MaintenanceJobCard {
    delete (jobCard as any).company;
    delete (jobCard as any).division;
    delete (jobCard as any).section;
    delete (jobCard as any).machine;
    delete (jobCard as any).assignedDepartment;
    delete (jobCard as any).team;
    delete (jobCard as any).complaintCategory;
    delete (jobCard as any).requestedByUser;
    delete (jobCard as any).rootCauseCategory;
    delete (jobCard as any).failureCategory;
    delete (jobCard as any).startedByUser;
    delete (jobCard as any).completedByUser;
    delete (jobCard as any).closedByUser;
    delete (jobCard as any).verifiedByUser;
    delete (jobCard as any).approvedByUser;
    delete (jobCard as any).technicians;
    delete (jobCard as any).parts;
    return jobCard;
  }

  async update(id: string, dto: UpdateJobCardDto, userId: string, ctx?: MaintenanceActorContext): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    const { adminReason, ...changes } = dto as UpdateJobCardDto & { adminReason?: string };
    const override = this.assertEditable(jobCard, ctx, adminReason, 'edit');
    const erpUserId = await this.userResolver.resolve(userId);
    const effectiveMachineId = changes.machineId || jobCard.machineId;
    const effectiveDivisionId = changes.divisionId || jobCard.divisionId;
    const effectiveSectionId = changes.sectionId || jobCard.sectionId;
    if (changes.machineId || changes.divisionId || changes.sectionId || changes.assignedDepartmentId) {
      const machine = await this.machineRepo.findOne({ where: { id: effectiveMachineId, isActive: true } });
      if (!machine) throw new NotFoundException(`Machine with ID '${effectiveMachineId}' not found`);
      if (machine.companyId !== jobCard.companyId || machine.divisionId !== effectiveDivisionId || machine.sectionId !== effectiveSectionId) {
        throw new BadRequestException('Selected machine does not belong to the selected organization context');
      }
      const departmentId = changes.assignedDepartmentId || jobCard.assignedDepartmentId;
      if (departmentId) {
        const department = await this.departmentRepo.findOne({ where: { id: departmentId, isActive: true } });
        if (!department) throw new NotFoundException(`Department with ID '${departmentId}' not found`);
        if (department.companyId !== jobCard.companyId || (department.divisionId && department.divisionId !== effectiveDivisionId) || (department.sectionId && department.sectionId !== effectiveSectionId)) {
          throw new BadRequestException('Selected department does not belong to the selected organization context');
        }
      }
    }
    const previousMachineId = jobCard.machineId;
    const previousStatus = jobCard.currentStatus;
    // Status and lifecycle stamps only change through the workflow actions.
    for (const k of ['currentStatus', 'companyId', 'jobCardNo', 'closedAt', 'closedBy', 'cancelledAt', 'cancelledBy', 'holdsMachineStatus']) {
      delete (changes as any)[k];
    }
    if (changes.bookNumber !== undefined) {
      (changes as any).bookNumber = changes.bookNumber ? String(changes.bookNumber).trim() || null : null;
    }
    this.detachRelations(jobCard);
    Object.assign(jobCard, changes, { updatedBy: erpUserId });
    await withTransaction(this.dataSource, async (manager) => {
      let moveOverride: { reason: string; existing: string; machineCode: string } | null = null;
      if (previousMachineId !== jobCard.machineId && ACTIVE_JOB_CARD_STATUSES.includes(jobCard.currentStatus)) {
        const target = await this.machineRepo.findOne({ where: { id: jobCard.machineId } });
        if (target) moveOverride = await this.assertNoActiveJobCardTx(manager, target, jobCard.id, ctx, adminReason, true);
      }
      await manager.getRepository(MaintenanceJobCard).save(jobCard);
      if (moveOverride) {
        await this.auditTx(manager, erpUserId, ctx, {
          action: 'ADMIN_OVERRIDE_SECOND_ACTIVE_JOB_CARD',
          jobCard,
          previousStatus,
          details: `Job card ${jobCard.jobCardNo} moved to machine ${moveOverride.machineCode} while ${moveOverride.existing} is still active.`,
          reason: moveOverride.reason,
        });
      }
      if (previousMachineId !== jobCard.machineId) {
        await syncMachineMaintenanceStatus(manager, previousMachineId, { actorId: erpUserId, actor: ctx?.actor, source: `job card ${jobCard.jobCardNo} moved to another machine` });
        await syncMachineMaintenanceStatus(manager, jobCard.machineId, { actorId: erpUserId, actor: ctx?.actor, source: `job card ${jobCard.jobCardNo} edited` });
      }
      await this.auditTx(manager, erpUserId, ctx, {
        action: override ? 'ADMIN_OVERRIDE_EDIT' : 'JOB_CARD_UPDATED',
        jobCard,
        previousStatus,
        details: `Job card ${jobCard.jobCardNo} edited (fields: ${Object.keys(changes).join(', ') || 'none'}).`,
        reason: override,
      });
    });
    return this.findOne(id);
  }

  /**
   * Delete a job card (Recycle Bin). Every spare part issued from Store on it
   * is reversed first - stock back into the store and the GL journal reversed -
   * and the machine status is re-synced, all in one transaction with the audit
   * row. A closed or cancelled card can be deleted by an Administrator only.
   */
  async remove(id: string, userId: string, reasonInput?: string, ctx?: MaintenanceActorContext): Promise<void> {
    const jobCard = await this.findOne(id);
    const reason = this.requireReason(reasonInput, 'Enter a reason for deleting this job card');
    this.assertEditable(jobCard, ctx, reason, 'delete');
    const erpUserId = await this.userResolver.resolve(userId);
    const previousStatus = jobCard.currentStatus;
    await withTransaction(this.dataSource, async (manager) => {
      const locked = await this.lockJobCard(manager, id);
      const reversed = await this.reverseAllPartsTx(manager, locked, erpUserId, ctx, `Job card ${locked.jobCardNo} deleted - ${reason}`);
      const deletedAt = new Date();
      await manager.getRepository(MaintenanceJobCard).update(id, {
        isActive: false,
        deletedAt,
        deletedBy: erpUserId,
        updatedBy: erpUserId,
      } as any);
      await syncMachineMaintenanceStatus(manager, locked.machineId, { actorId: erpUserId, actor: ctx?.actor, source: `job card ${locked.jobCardNo} deleted` });
      await this.auditTx(manager, erpUserId, ctx, {
        action: LOCKED_JOB_CARD_STATUSES.includes(previousStatus) ? 'ADMIN_OVERRIDE_DELETE' : 'JOB_CARD_DELETED',
        jobCard: locked,
        previousStatus,
        details: `Job card ${locked.jobCardNo} deleted; ${reversed} Store Issue Note(s) reversed.`,
        reason,
      });
    });
  }

  /**
   * Cancel a job card. OPEN / ASSIGNED cards can be cancelled by anyone with
   * the permission; a card already in progress, closed or approved only by an
   * Administrator. Spare parts are reversed into Store and the machine status
   * re-synced in the same transaction.
   */
  async cancel(id: string, userId: string, reasonInput: string, ctx?: MaintenanceActorContext): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    const reason = this.requireReason(reasonInput, 'Enter a reason for cancelling this job card');
    if (jobCard.currentStatus === JobCardStatus.CANCELLED) {
      throw new BadRequestException('This job card is already cancelled.');
    }
    const regularAllowed = VALID_TRANSITIONS[jobCard.currentStatus]?.includes(JobCardStatus.CANCELLED);
    if (!regularAllowed && !ctx?.isAdmin) {
      throw new ForbiddenException(
        `A job card in ${jobCard.currentStatus.replace(/_/g, ' ')} status can only be cancelled by an Administrator.`,
      );
    }
    const erpUserId = await this.userResolver.resolve(userId);
    const previousStatus = jobCard.currentStatus;
    await withTransaction(this.dataSource, async (manager) => {
      const locked = await this.lockJobCard(manager, id);
      const reversed = await this.reverseAllPartsTx(manager, locked, erpUserId, ctx, `Job card ${locked.jobCardNo} cancelled - ${reason}`);
      await manager.getRepository(MaintenanceJobCard).update(id, {
        currentStatus: JobCardStatus.CANCELLED,
        cancelledAt: new Date(),
        cancelledBy: erpUserId,
        cancelReason: reason,
        updatedBy: erpUserId,
      } as any);
      await manager.save(
        manager.create(MaintenanceJobCardStatusHistory, {
          jobCardId: id,
          fromStatus: previousStatus,
          toStatus: JobCardStatus.CANCELLED,
          changedBy: erpUserId,
          remarks: `Cancelled: ${reason}`,
        }),
      );
      await syncMachineMaintenanceStatus(manager, locked.machineId, { actorId: erpUserId, actor: ctx?.actor, source: `job card ${locked.jobCardNo} cancelled` });
      await this.auditTx(manager, erpUserId, ctx, {
        action: regularAllowed ? 'JOB_CARD_CANCELLED' : 'ADMIN_OVERRIDE_CANCEL',
        jobCard: locked,
        previousStatus,
        details: `Job card ${locked.jobCardNo} cancelled; ${reversed} Store Issue Note(s) reversed.`,
        reason,
      });
    });
    return this.findOne(id);
  }

  // ---------------------------------------------------------------------------
  // Locking, audit and reversal helpers (C2)
  // ---------------------------------------------------------------------------

  /**
   * One active job card per machine. Throws 409 when the machine already has an
   * OPEN / ASSIGNED / IN PROGRESS / ON HOLD / WAITING FOR PARTS card, unless an
   * Administrator gives an override reason (returned for the audit row).
   * With `lockMachine` the machine row is locked first so two users cannot
   * open cards on the same machine at the same moment.
   */
  private async assertNoActiveJobCardTx(
    manager: EntityManager,
    machine: { id: string; machineCode?: string | null; name?: string | null },
    excludeJobCardId: string | null,
    ctx: MaintenanceActorContext | undefined,
    reasonInput: string | null | undefined,
    lockMachine: boolean,
  ): Promise<{ reason: string; existing: string; machineCode: string } | null> {
    if (lockMachine) {
      await manager.query(`SELECT id FROM machines WHERE id = $1 FOR UPDATE`, [machine.id]);
    }
    const active: Array<{ id: string; job_card_no: string; current_status: string }> = await manager.query(
      `SELECT id, job_card_no, current_status FROM maintenance_job_cards
        WHERE machine_id = $1 AND deleted_at IS NULL AND is_active = true
          AND current_status = ANY($2::text[])
          AND ($3::uuid IS NULL OR id <> $3::uuid)
        ORDER BY requested_at DESC`,
      [machine.id, ACTIVE_JOB_CARD_STATUSES, excludeJobCardId],
    );
    if (!active?.length) return null;
    const first = active[0];
    const machineCode = machine.machineCode || machine.name || 'this machine';
    const existing = `${first.job_card_no} (${String(first.current_status).replace(/_/g, ' ')})`;
    if (!ctx?.isAdmin) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'ACTIVE_JOB_CARD_EXISTS',
        existingJobCardId: first.id,
        existingJobCardNo: first.job_card_no,
        message:
          `Machine ${machineCode} already has an active job card ${existing}. ` +
          `Add remarks, work logs or spare parts to that job card instead. ${ACTIVE_JOB_CARD_OVERRIDE_MARKER}`,
      });
    }
    const reason = String(reasonInput ?? '').trim();
    if (reason.length < MAINTENANCE_REASON_MIN) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'ACTIVE_JOB_CARD_EXISTS',
        existingJobCardId: first.id,
        existingJobCardNo: first.job_card_no,
        message:
          `Machine ${machineCode} already has an active job card ${existing}. ${ACTIVE_JOB_CARD_OVERRIDE_MARKER} ` +
          `Enter an override reason of at least ${MAINTENANCE_REASON_MIN} characters.`,
      });
    }
    return { reason: reason.slice(0, 500), existing, machineCode };
  }

  /**
   * Pre-close cost confirmation. The user must have reviewed the spare parts and
   * material cost (even Rs 0.00) and the confirmed total must match the current
   * total. Stamps the confirmation on the card (saved by the
   * caller) and returns a note for the status history.
   */
  private async confirmCostForClose(
    jobCard: MaintenanceJobCard,
    input: { costConfirmed?: boolean | string; confirmedTotalCost?: number | string | null } | undefined,
    erpUserId: string,
    action: string,
  ): Promise<string> {
    const summary = await this.loadPartsCost(jobCard.id);
    const fmt = (n: number) => `Rs ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const confirmed = input?.costConfirmed === true || input?.costConfirmed === 'true';
    const raw = input?.confirmedTotalCost;
    if (!confirmed || raw === undefined || raw === null || raw === '') {
      throw new BadRequestException(
        `Review and confirm the spare parts and material cost (Total ${fmt(summary.totalCost)}, ${summary.issuedLines} issued line(s)) before you ${action} Job Card ${jobCard.jobCardNo}.`,
      );
    }
    const total = Number(raw);
    if (!Number.isFinite(total) || Math.abs(total - summary.totalCost) > 0.01) {
      throw new BadRequestException(
        `The cost of Job Card ${jobCard.jobCardNo} has changed since it was reviewed (Total Cost is now ${fmt(summary.totalCost)}). Review the cost breakdown again.`,
      );
    }
    jobCard.costConfirmedAt = new Date();
    jobCard.costConfirmedBy = erpUserId;
    jobCard.confirmedPartsCost = summary.partsCost;
    jobCard.confirmedTotalCost = summary.totalCost;
    return `Parts / material cost confirmed: ${fmt(summary.totalCost)} (${summary.issuedLines} issued line(s)${summary.requestedLines ? `, ${summary.requestedLines} requested` : ''}).`;
  }

  /**
   * Administrator reopen of a CLOSED / APPROVED (back to IN PROGRESS) or
   * CANCELLED (back to OPEN) job card. Reason required; history, machine
   * status and the activity_logs row commit together. Spare parts reversed by
   * an earlier cancel stay reversed - issue them again if still needed.
   */
  async reopen(id: string, userId: string, reasonInput: string, ctx?: MaintenanceActorContext): Promise<MaintenanceJobCard> {
    if (!ctx?.isAdmin) {
      throw new ForbiddenException('Only an Administrator can reopen a closed or cancelled job card.');
    }
    const reason = this.requireReason(reasonInput, 'Enter a reason for reopening this job card');
    const jobCard = await this.findOne(id);
    if (!LOCKED_JOB_CARD_STATUSES.includes(jobCard.currentStatus)) {
      throw new BadRequestException(`Job card ${jobCard.jobCardNo} is not closed or cancelled, so it does not need to be reopened.`);
    }
    const erpUserId = await this.userResolver.resolve(userId);
    const previousStatus = jobCard.currentStatus;
    const nextStatus = previousStatus === JobCardStatus.CANCELLED ? JobCardStatus.OPEN : JobCardStatus.IN_PROGRESS;
    await withTransaction(this.dataSource, async (manager) => {
      const locked = await this.lockJobCard(manager, id);
      const others = await this.assertNoActiveJobCardTx(
        manager,
        { id: locked.machineId, machineCode: (jobCard as any).machine?.machineCode, name: (jobCard as any).machine?.name },
        id,
        ctx,
        reason,
        true,
      );
      await manager.getRepository(MaintenanceJobCard).update(id, {
        currentStatus: nextStatus,
        closedAt: null,
        closedBy: null,
        approvedAt: null,
        approvedBy: null,
        verifiedAt: null,
        verifiedBy: null,
        cancelledAt: null,
        cancelledBy: null,
        downtimeEnd: null,
        downtimeMinutes: null,
        costConfirmedAt: null,
        costConfirmedBy: null,
        confirmedPartsCost: null,
        confirmedTotalCost: null,
        reopenedAt: new Date(),
        reopenedBy: erpUserId,
        reopenReason: reason,
        updatedBy: erpUserId,
      } as any);
      await manager.save(
        manager.create(MaintenanceJobCardStatusHistory, {
          jobCardId: id,
          fromStatus: previousStatus,
          toStatus: nextStatus,
          changedBy: erpUserId,
          remarks: `Reopened by Administrator: ${reason}`,
        }),
      );
      await syncMachineMaintenanceStatus(manager, locked.machineId, { actorId: erpUserId, actor: ctx?.actor, source: `job card ${locked.jobCardNo} reopened` });
      await this.auditTx(manager, erpUserId, ctx, {
        action: 'ADMIN_OVERRIDE_REOPEN',
        jobCard: locked,
        previousStatus,
        details:
          `Job card ${locked.jobCardNo} reopened to ${nextStatus.replace(/_/g, ' ')}.` +
          (others ? ` Machine ${others.machineCode} also has active job card ${others.existing}.` : ''),
        reason,
      });
    });
    return this.findOne(id);
  }

  /** A trimmed reason of at least MAINTENANCE_REASON_MIN characters, or a 400. */
  private requireReason(reason: string | null | undefined, prompt = 'Enter a reason'): string {
    const text = String(reason ?? '').trim();
    if (text.length < MAINTENANCE_REASON_MIN) {
      throw new BadRequestException(`${prompt} (at least ${MAINTENANCE_REASON_MIN} characters).`);
    }
    return text.slice(0, 500);
  }

  /**
   * Throws unless the card may be changed. A CLOSED / CANCELLED / APPROVED card
   * is locked: only an Administrator may change it, and only with a reason.
   * Returns the override reason when an Administrator override applies.
   */
  private assertEditable(
    jobCard: MaintenanceJobCard,
    ctx: MaintenanceActorContext | undefined,
    reason: string | null | undefined,
    action: string,
  ): string | null {
    if (!LOCKED_JOB_CARD_STATUSES.includes(jobCard.currentStatus)) return null;
    const label = jobCard.currentStatus.replace(/_/g, ' ').toLowerCase();
    if (!ctx?.isAdmin) {
      throw new ForbiddenException(
        `Job card ${jobCard.jobCardNo} is ${label} and locked. Only an Administrator can ${action} it, with a reason.`,
      );
    }
    return this.requireReason(reason, `An Administrator override reason is required to ${action} a ${label} job card`);
  }

  private async lockJobCard(manager: EntityManager, id: string): Promise<MaintenanceJobCard> {
    const locked = await manager
      .getRepository(MaintenanceJobCard)
      .createQueryBuilder('jc')
      .setLock('pessimistic_write')
      .where('jc.id = :id', { id })
      .getOne();
    if (!locked) throw new NotFoundException(`Job Card with ID '${id}' not found`);
    return locked;
  }

  /** activity_logs row written inside the caller's transaction (an action that cannot be audited does not commit). */
  private async auditTx(
    manager: EntityManager,
    erpUserId: string | null,
    ctx: MaintenanceActorContext | undefined,
    entry: { action: string; jobCard: { id: string; jobCardNo: string }; previousStatus: string; details: string; reason?: string | null },
  ): Promise<void> {
    await recordActivityLog(manager, {
      actor: ctx?.actor ? { ...ctx.actor, userId: erpUserId ?? ctx.actor.userId } : null,
      actorId: erpUserId,
      action: entry.action,
      targetType: 'maintenance_job_cards',
      targetId: entry.jobCard.id,
      targetName: entry.jobCard.jobCardNo,
      details: `[Status: ${entry.previousStatus}] ${entry.details}${entry.reason ? ` Reason: ${entry.reason}` : ''}`,
    });
  }

  /**
   * Reverse the Store impact of one job card spare part inside `manager`'s
   * transaction and mark the part reversed (soft-deleted).
   *  - SIN:        the Store Issue Note is cancelled - stock back, GL reversed.
   *  - LINKED_SIN: the link is removed only; the Store Issue Note belongs to Store.
   *  - LEGACY:     a pre-integration direct ledger issue is returned only when the
   *                ledger shows it was actually issued (never creates phantom stock).
   */
  private async reversePartTx(
    manager: EntityManager,
    jobCard: MaintenanceJobCard,
    part: MaintenanceJobCardPart,
    erpUserId: string,
    ctx: MaintenanceActorContext | undefined,
    reason: string,
  ): Promise<boolean> {
    let reversedSin = false;
    if (part.issueSource === 'SIN' && part.storeIssueId) {
      if (!this.storeService) throw new BadRequestException('Store integration is not available; the spare part cannot be reversed.');
      reversedSin = await this.storeService.reverseMaintenanceIssueTx(
        manager,
        part.storeIssueId,
        reason,
        { userId: erpUserId, isAdmin: Boolean(ctx?.isAdmin), actor: ctx?.actor },
        jobCard.jobCardNo,
      );
    } else if (!part.issueSource && part.issuedFrom && part.itemId && part.uomId) {
      const net: Array<{ qty: string | number | null }> = await manager.query(
        `SELECT COALESCE(SUM(CASE WHEN transaction_type = 'MAINTENANCE_ISSUE' THEN quantity ELSE -quantity END), 0) AS qty
           FROM stock_ledger
          WHERE reference_type = 'JOB_CARD' AND reference_id = $1 AND item_id = $2 AND warehouse_id = $3
            AND transaction_type IN ('MAINTENANCE_ISSUE', 'MAINTENANCE_RETURN')`,
        [jobCard.id, part.itemId, part.issuedFrom],
      );
      const issued = Number(net?.[0]?.qty || 0);
      const qty = Math.min(issued, Number(part.quantity || 0));
      if (qty > 0) {
        await this.writeStockMovementTx(manager, {
          companyId: jobCard.companyId,
          transactionType: 'MAINTENANCE_RETURN',
          itemId: part.itemId,
          warehouseId: part.issuedFrom,
          quantity: qty,
          uomId: part.uomId,
          direction: 'IN',
          referenceType: 'JOB_CARD',
          referenceId: jobCard.id,
          referenceNumber: jobCard.jobCardNo,
          notes: `Spare part returned from job card ${jobCard.jobCardNo}: ${reason}`.slice(0, 500),
          createdBy: erpUserId,
        });
      }
    }
    await manager.getRepository(MaintenanceJobCardPart).update(part.id, {
      deletedAt: new Date(),
      deletedBy: erpUserId,
      reversedAt: new Date(),
      reversedBy: erpUserId,
      reversalReason: reason.slice(0, 500),
      updatedBy: erpUserId,
    } as any);
    return reversedSin;
  }

  /**
   * Keep the saved cost of a card equal to its part lines when a part is added or removed after
   * the cost was confirmed (awaiting review, or an Administrator override on a closed card).
   */
  private async syncConfirmedCostTx(manager: EntityManager, jobCardId: string): Promise<void> {
    await manager.query(
      `UPDATE maintenance_job_cards jc
          SET confirmed_parts_cost = c.total, confirmed_total_cost = c.total
         FROM (SELECT COALESCE(SUM(${partLineTotalSql('p')}), 0) AS total
                 FROM maintenance_job_card_parts p
                WHERE p.job_card_id = $1 AND p.deleted_at IS NULL) c
        WHERE jc.id = $1 AND jc.cost_confirmed_at IS NOT NULL`,
      [jobCardId],
    );
  }

  /** Reverse every active spare part of a job card; returns the number of Store Issue Notes reversed. */
  private async reverseAllPartsTx(
    manager: EntityManager,
    jobCard: MaintenanceJobCard,
    erpUserId: string,
    ctx: MaintenanceActorContext | undefined,
    reason: string,
  ): Promise<number> {
    const parts = await manager.getRepository(MaintenanceJobCardPart).find({ where: { jobCardId: jobCard.id } });
    let reversed = 0;
    for (const part of parts) {
      if (await this.reversePartTx(manager, jobCard, part, erpUserId, ctx, reason)) reversed++;
    }
    if (parts.length) await this.syncConfirmedCostTx(manager, jobCard.id);
    return reversed;
  }

  /**
   * Save a status transition, its history row and the machine status sync in
   * one transaction (C3: a breakdown card that is closed / reopened moves the
   * machine status with it).
   */
  private async saveTransitionTx(
    jobCard: MaintenanceJobCard,
    previousStatus: JobCardStatus,
    erpUserId: string,
    remarks: string,
    changedAt?: Date,
  ): Promise<void> {
    await withTransaction(this.dataSource, async (manager) => {
      await manager.getRepository(MaintenanceJobCard).save(jobCard);
      await manager.save(
        manager.create(MaintenanceJobCardStatusHistory, {
          jobCardId: jobCard.id,
          fromStatus: previousStatus,
          toStatus: jobCard.currentStatus,
          changedBy: erpUserId,
          ...(changedAt ? { changedAt } : {}),
          remarks: remarks || null,
        }),
      );
      await syncMachineMaintenanceStatus(manager, jobCard.machineId, {
        actorId: erpUserId,
        source: `job card ${jobCard.jobCardNo} ${String(jobCard.currentStatus).replace(/_/g, ' ').toLowerCase()}`,
      });
      // Closing a PM job card completes the PM schedule that raised it and
      // moves the plan's next due date forward, in the same transaction.
      if (jobCard.currentStatus === JobCardStatus.CLOSED) {
        await completePmForClosedJobCardTx(manager, jobCard.id, jobCard.closedAt ?? undefined);
      }
    });
  }

  async assign(id: string, dto: AssignJobCardDto, userId: string): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.ASSIGNED);
    const previousStatus = jobCard.currentStatus;
    const erpUserId = await this.userResolver.resolve(userId);
    const selection = this.readTechnicianSelection(dto);
    if (!selection.ids.length && !selection.names.length) {
      throw new BadRequestException('At least one technician must be selected');
    }

    let assignedCount = 0;
    await withTransaction(this.dataSource, async (manager) => {
      const assignedAt = new Date();
      const result = await this.replaceTechnicianAssignments(manager, jobCard, selection, dto.teamCode, {
        erpUserId,
        assignedAt,
        startedAt: null,
        remarks: dto.remarks || null,
      });
      assignedCount = result.count;

      this.detachRelations(jobCard);
      jobCard.currentStatus = JobCardStatus.ASSIGNED;
      jobCard.assignedAt = assignedAt;
      jobCard.teamId = result.teamId;
      jobCard.updatedBy = erpUserId;
      await manager.save(jobCard);

      const history = manager.create(MaintenanceJobCardStatusHistory, {
        jobCardId: id,
        fromStatus: previousStatus,
        toStatus: JobCardStatus.ASSIGNED,
        changedBy: erpUserId,
        remarks: dto.remarks || `Assigned to ${assignedCount} technician(s)`,
      });
      await manager.save(history);
      await syncMachineMaintenanceStatus(manager, jobCard.machineId, { actorId: erpUserId, source: `job card ${jobCard.jobCardNo} assigned` });
    });

    await this.logActivity(erpUserId, 'JOB_CARD_ASSIGNED', id, jobCard.jobCardNo);
    return this.findOne(id);
  }

  /** Registered technician IDs and typed names (external mechanics), trimmed and de-duplicated. */
  private readTechnicianSelection(dto?: { technicianIds?: string[]; customTechnicianNames?: string[] }): { ids: string[]; names: string[] } {
    const ids = Array.from(new Set((dto?.technicianIds ?? []).map(t => String(t).trim()).filter(Boolean)));
    const seen = new Set<string>();
    const names: string[] = [];
    for (const raw of dto?.customTechnicianNames ?? []) {
      const name = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      names.push(name);
    }
    return { ids, names };
  }

  /**
   * Replaces a job card's technician rows. Registered technicians link to the master;
   * typed names are saved as EXTERNAL rows (no master link) with the name in remarks.
   */
  private async replaceTechnicianAssignments(
    manager: EntityManager,
    jobCard: MaintenanceJobCard,
    selection: { ids: string[]; names: string[] },
    teamCode: string | undefined,
    at: { erpUserId: string; assignedAt: Date; startedAt: Date | null; remarks: string | null },
  ): Promise<{ count: number; teamId: string | null }> {
    let technicians: MaintenanceTechnician[] = [];
    if (selection.ids.length) {
      technicians = await manager
        .getRepository(MaintenanceTechnician)
        .createQueryBuilder('t')
        .where('t.id IN (:...ids)', { ids: selection.ids })
        .getMany();
      if (technicians.length !== selection.ids.length) {
        const missing = selection.ids.filter(u => !technicians.some(t => t.id === u));
        throw new NotFoundException(`Technician(s) not found: ${missing.join(', ')}`);
      }
      const inactive = technicians.filter(t => !t.isActive || t.status !== 'ACTIVE');
      if (inactive.length) {
        throw new BadRequestException(`Technician(s) are not active: ${inactive.map(t => `${t.employeeId} ${t.technicianName}`).join(', ')}`);
      }
      // Keep the supervisor's tick order: the first ticked technician is PRIMARY.
      technicians.sort((a, b) => selection.ids.indexOf(a.id) - selection.ids.indexOf(b.id));
    }

    let teamId: string | null = jobCard.teamId || null;
    if (teamCode) {
      const team = await manager.getRepository(MaintenanceTeam).findOne({ where: { code: teamCode, companyId: jobCard.companyId, isActive: true } });
      if (!team) throw new NotFoundException(`Maintenance team '${teamCode}' not found for this company`);
      teamId = team.id;
    }

    await manager.delete(MaintenanceJobCardTechnician, { jobCardId: jobCard.id });

    const base = {
      jobCardId: jobCard.id,
      assignedAt: at.assignedAt,
      startedAt: at.startedAt,
      createdBy: at.erpUserId,
      updatedBy: at.erpUserId,
    };
    for (let i = 0; i < technicians.length; i++) {
      const t = technicians[i];
      await manager.save(manager.create(MaintenanceJobCardTechnician, {
        ...base,
        technicianId: t.id,
        technicianUserId: t.userId ?? null,
        role: i === 0 ? 'PRIMARY' : 'SECONDARY',
        remarks: at.remarks,
      }));
    }
    for (const name of selection.names) {
      await manager.save(manager.create(MaintenanceJobCardTechnician, {
        ...base,
        technicianId: null,
        technicianUserId: null,
        role: EXTERNAL_TECHNICIAN_ROLE,
        remarks: name,
      }));
    }
    return { count: technicians.length + selection.names.length, teamId };
  }

  async start(id: string, userId: string, dto?: StartJobCardDto): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.IN_PROGRESS);
    const erpUserId = await this.userResolver.resolve(userId);
    const previousStatus = jobCard.currentStatus;
    const remarks = dto?.remarks ?? undefined;
    const startedAt = this.parseActionTimestamp(
      dto?.startedAt,
      'Work Started Date & Time',
      jobCard.requestedAt ?? jobCard.createdAt,
      'Reported Date & Time',
    );

    const selection = this.readTechnicianSelection(dto);

    await withTransaction(this.dataSource, async (manager) => {
      const now = startedAt;

      if (selection.ids.length || selection.names.length) {
        const result = await this.replaceTechnicianAssignments(manager, jobCard, selection, dto?.teamCode, {
          erpUserId,
          assignedAt: now,
          startedAt: now,
          remarks: remarks || null,
        });
        jobCard.teamId = result.teamId;
        jobCard.assignedAt = jobCard.assignedAt || now;
      } else {
        await manager
          .createQueryBuilder()
          .update(MaintenanceJobCardTechnician)
          .set({ startedAt: now, updatedBy: erpUserId })
          .where('job_card_id = :id AND started_at IS NULL', { id })
          .execute();
      }

      this.detachRelations(jobCard);
      jobCard.currentStatus = JobCardStatus.IN_PROGRESS;
      jobCard.startedAt = now;
      jobCard.startedBy = erpUserId;
      jobCard.downtimeStart = jobCard.requestedAt ?? jobCard.createdAt ?? now;
      if (remarks) jobCard.remarks = remarks;
      jobCard.updatedBy = erpUserId;
      await manager.save(jobCard);

      const history = manager.create(MaintenanceJobCardStatusHistory, {
        jobCardId: id,
        fromStatus: previousStatus,
        toStatus: JobCardStatus.IN_PROGRESS,
        changedBy: erpUserId,
        changedAt: now,
        remarks: remarks || 'Job started',
      });
      await manager.save(history);
      await syncMachineMaintenanceStatus(manager, jobCard.machineId, { actorId: erpUserId, source: `job card ${jobCard.jobCardNo} started` });
    });

    await this.logActivity(erpUserId, 'JOB_CARD_STARTED', id, jobCard.jobCardNo);
    this.emitJobCardEvent('MAINT_JOB_CARD_STARTED', id, userId);
    return this.findOne(id);
  }

  async hold(id: string, userId: string, remarks?: string): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.ON_HOLD);
    const previousStatus = jobCard.currentStatus;
    const erpUserId = await this.userResolver.resolve(userId);

    this.detachRelations(jobCard);
    jobCard.currentStatus = JobCardStatus.ON_HOLD;
    if (remarks) jobCard.remarks = remarks;
    jobCard.updatedBy = erpUserId;
    await this.jobCardRepo.save(jobCard);

    await this.recordHistory(id, previousStatus, JobCardStatus.ON_HOLD, erpUserId, remarks || 'Job put on hold');
    await this.logActivity(erpUserId, 'JOB_CARD_ON_HOLD', id, jobCard.jobCardNo);
    return this.findOne(id);
  }

  /**
   * Hold a job card for a part that is not available. The part request, the status change, its
   * history and the audit row commit together, so a card is never on hold without its request.
   * The request has no cost and moves no stock until the part is issued.
   */
  async waitingForParts(id: string, dto: WaitingForPartsDto, userId: string, ctx?: MaintenanceActorContext): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    if (jobCard.currentStatus === JobCardStatus.WAITING_FOR_PARTS) {
      throw new BadRequestException(`Job card ${jobCard.jobCardNo} is already waiting for parts. Reload it to see the requested parts.`);
    }
    this.validateTransition(jobCard.currentStatus, JobCardStatus.WAITING_FOR_PARTS);
    const notes = String(dto.remarks ?? '').trim();
    if (!notes) throw new BadRequestException('Enter the reason for the hold or the procurement notes.');
    if (dto.itemId) await this.assertStoreItem(dto.itemId);
    else if (!dto.partName?.trim()) throw new BadRequestException('Select a Store Item or enter the name of the part you need.');
    const erpUserId = await this.userResolver.resolve(userId);

    await withTransaction(this.dataSource, async (manager) => {
      const locked = await this.lockJobCard(manager, id);
      if (locked.currentStatus !== jobCard.currentStatus) {
        throw new BadRequestException('This job card was changed by another user. Reload it and try again.');
      }
      const part = await this.savePartRequestTx(manager, id, erpUserId, {
        ...dto,
        stockStatus: dto.stockStatus || 'PENDING_PROCUREMENT',
        remarks: notes,
      });
      const summary = `Waiting for Spare Part: ${part.partName}${part.partCode ? ` [${part.partCode}]` : ''} - Qty: ${Number(part.quantity)} ${part.uomCode}. Reason: ${notes}`;
      await manager.getRepository(MaintenanceJobCard).update(id, {
        currentStatus: JobCardStatus.WAITING_FOR_PARTS,
        remarks: summary,
        updatedBy: erpUserId,
      } as any);
      await manager.save(
        manager.create(MaintenanceJobCardStatusHistory, {
          jobCardId: id,
          fromStatus: locked.currentStatus,
          toStatus: JobCardStatus.WAITING_FOR_PARTS,
          changedBy: erpUserId,
          remarks: summary,
        }),
      );
      await this.auditTx(manager, erpUserId, ctx, {
        action: 'JOB_CARD_WAITING_FOR_PARTS',
        jobCard: locked,
        previousStatus: locked.currentStatus,
        details: `${summary} No stock issued.`,
      });
    });
    return this.findOne(id);
  }

  async resumeFromHold(id: string, userId: string): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.IN_PROGRESS);
    const erpUserId = await this.userResolver.resolve(userId);

    const previousStatus = jobCard.currentStatus;
    this.detachRelations(jobCard);
    jobCard.currentStatus = JobCardStatus.IN_PROGRESS;
    jobCard.updatedBy = erpUserId;
    await this.jobCardRepo.save(jobCard);

    await this.recordHistory(id, previousStatus, JobCardStatus.IN_PROGRESS, erpUserId, 'Job resumed');
    await this.logActivity(erpUserId, 'JOB_CARD_RESUMED', id, jobCard.jobCardNo);
    return this.findOne(id);
  }

  /**
   * Parts sent with Complete / Submit for Review. Every spare part must already
   * be saved on the job card (issued through Store, linked to a Store Issue
   * Note, or recorded as a request): this step never creates a part and never
   * changes the quantity or cost of one, so it can never move stock or skip Store.
   */
  private async syncPartsListTx(manager: EntityManager, jobCardId: string, partsList: any[] | undefined, erpUserId: string): Promise<void> {
    if (!Array.isArray(partsList) || partsList.length === 0) return;
    const partRepo = manager.getRepository(MaintenanceJobCardPart);
    const existing = await partRepo.find({ where: { jobCardId } });
    const byId = new Map(existing.map((e) => [e.id, e]));

    for (const p of partsList) {
      const found = p?.id ? byId.get(String(p.id)) : undefined;
      if (!found) {
        const name = p?.partName || p?.name || 'A spare part';
        throw new BadRequestException(
          `${name} has not been saved on this job card. Add it from the Spare Parts grid (issued from Store) before submitting.`,
        );
      }
      if (p.remarks && p.remarks !== found.remarks) {
        await partRepo.update(found.id, { remarks: String(p.remarks).slice(0, 1000), updatedBy: erpUserId } as any);
      }
    }
  }

  async complete(id: string, dto: { diagnosis?: string; correctiveAction?: string; preventiveAction?: string; rootCauseCategoryId?: string; failureCategoryId?: string; remarks?: string; parts?: any[]; costConfirmed?: boolean; confirmedTotalCost?: number; completedAt?: string; closedAt?: string; actionAt?: string }, userId: string): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.PENDING_VERIFICATION);
    const previousStatus = jobCard.currentStatus;
    const erpUserId = await this.userResolver.resolve(userId);
    const completedAt = this.resolveClosedAt(jobCard, dto?.completedAt ?? dto?.closedAt ?? dto?.actionAt);
    const costNote = await this.confirmCostForClose(jobCard, dto, erpUserId, 'close');

    await withTransaction(this.dataSource, async (manager) => {
      const now = completedAt;
      this.detachRelations(jobCard);
      jobCard.currentStatus = JobCardStatus.PENDING_VERIFICATION;
      jobCard.completedAt = now;
      jobCard.completedBy = erpUserId;
      jobCard.diagnosis = dto.diagnosis || jobCard.diagnosis;
      jobCard.correctiveAction = dto.correctiveAction || jobCard.correctiveAction;
      jobCard.preventiveAction = dto.preventiveAction || jobCard.preventiveAction;
      if (dto.rootCauseCategoryId && isUUID(dto.rootCauseCategoryId)) {
        jobCard.rootCauseCategoryId = dto.rootCauseCategoryId;
      }
      if (dto.failureCategoryId && isUUID(dto.failureCategoryId)) {
        jobCard.failureCategoryId = dto.failureCategoryId;
      }
      jobCard.remarks = dto.remarks || jobCard.remarks;
      jobCard.updatedBy = erpUserId;

      recordDowntime(jobCard, now);

      await manager.save(jobCard);
      await this.syncPartsListTx(manager, id, dto.parts, erpUserId);

      await manager
        .createQueryBuilder()
        .update(MaintenanceJobCardTechnician)
        .set({ completedAt: now, updatedBy: erpUserId })
        .where('job_card_id = :id AND completed_at IS NULL', { id })
        .execute();

      const history = manager.create(MaintenanceJobCardStatusHistory, {
        jobCardId: id,
        fromStatus: previousStatus,
        toStatus: JobCardStatus.PENDING_VERIFICATION,
        changedBy: erpUserId,
        changedAt: now,
        remarks: `${dto.remarks || 'Job completed, submitted for review'} ${costNote}`,
      });
      await manager.save(history);
    });

    await this.logActivity(erpUserId, 'JOB_CARD_COMPLETED', id, jobCard.jobCardNo);
    this.emitJobCardEvent('MAINT_JOB_CARD_SUBMITTED', id, userId);
    return this.findOne(id);
  }

  async close(id: string, userId: string, remarks?: string, cost?: { costConfirmed?: boolean; confirmedTotalCost?: number; closedAt?: string; actionAt?: string; completedAt?: string }): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.CLOSED);
    const previousStatus = jobCard.currentStatus;
    const erpUserId = await this.userResolver.resolve(userId);
    const closedAt = this.resolveClosedAt(jobCard, cost?.closedAt ?? cost?.actionAt ?? cost?.completedAt);
    const costNote = await this.confirmCostForClose(jobCard, cost, erpUserId, 'close');

    this.detachRelations(jobCard);
    jobCard.currentStatus = JobCardStatus.CLOSED;
    jobCard.closedAt = closedAt;
    recordDowntime(jobCard, closedAt);
    jobCard.closedBy = erpUserId;
    jobCard.updatedBy = erpUserId;
    if (remarks) jobCard.remarks = remarks;
    await this.saveTransitionTx(jobCard, previousStatus, erpUserId, `${remarks || 'Job closed'} ${costNote}`, closedAt);
    await this.logActivity(erpUserId, 'JOB_CARD_CLOSED', id, jobCard.jobCardNo);
    this.emitJobCardEvent('MAINT_JOB_CARD_CLOSED', id, userId);
    return this.findOne(id);
  }

  async verify(id: string, userId: string, remarks?: string, cost?: { costConfirmed?: boolean; confirmedTotalCost?: number; closedAt?: string; actionAt?: string; completedAt?: string }): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.CLOSED);
    const previousStatus = jobCard.currentStatus;
    const erpUserId = await this.userResolver.resolve(userId);
    const closedAt = this.resolveClosedAt(jobCard, cost?.closedAt ?? cost?.completedAt);
    const actionAt = this.parseActionTimestamp(cost?.actionAt, 'Approval Date & Time', closedAt, 'Work Completed / Closed Date & Time');
    const costNote = await this.confirmCostForClose(jobCard, cost, erpUserId, 'approve and close');

    this.detachRelations(jobCard);
    jobCard.currentStatus = JobCardStatus.CLOSED;
    jobCard.verifiedAt = actionAt;
    jobCard.verifiedBy = erpUserId;
    jobCard.approvedAt = actionAt;
    jobCard.approvedBy = erpUserId;
    jobCard.closedAt = closedAt;
    recordDowntime(jobCard, closedAt);
    jobCard.closedBy = erpUserId;
    jobCard.updatedBy = erpUserId;
    if (remarks) jobCard.remarks = remarks;
    await this.saveTransitionTx(jobCard, previousStatus, erpUserId, `${remarks || 'Job verified and approved (Closed)'} ${costNote}`, actionAt);
    await this.logActivity(erpUserId, 'JOB_CARD_VERIFIED', id, jobCard.jobCardNo);
    this.emitJobCardEvent('MAINT_JOB_CARD_VERIFIED', id, userId);
    return this.findOne(id);
  }

  async approve(id: string, userId: string, remarks?: string, cost?: { costConfirmed?: boolean; confirmedTotalCost?: number; closedAt?: string; actionAt?: string; completedAt?: string }): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.CLOSED);
    const previousStatus = jobCard.currentStatus;
    const erpUserId = await this.userResolver.resolve(userId);
    const closedAt = this.resolveClosedAt(jobCard, cost?.closedAt ?? cost?.completedAt);
    const actionAt = this.parseActionTimestamp(cost?.actionAt, 'Approval Date & Time', closedAt, 'Work Completed / Closed Date & Time');
    const costNote = await this.confirmCostForClose(jobCard, cost, erpUserId, 'approve and close');

    this.detachRelations(jobCard);
    jobCard.currentStatus = JobCardStatus.CLOSED;
    jobCard.approvedAt = actionAt;
    jobCard.approvedBy = erpUserId;
    jobCard.closedAt = closedAt;
    recordDowntime(jobCard, closedAt);
    jobCard.closedBy = erpUserId;
    jobCard.updatedBy = erpUserId;
    if (remarks) jobCard.remarks = remarks;
    await this.saveTransitionTx(jobCard, previousStatus, erpUserId, `${remarks || 'Job approved'} ${costNote}`, actionAt);
    await this.logActivity(erpUserId, 'JOB_CARD_APPROVED', id, jobCard.jobCardNo);
    this.emitJobCardEvent('MAINT_JOB_CARD_APPROVED', id, userId);
    return this.findOne(id);
  }

  async reject(id: string, dto: RejectJobCardDto, userId: string): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.REJECTED);
    const previousStatus = jobCard.currentStatus;
    const erpUserId = await this.userResolver.resolve(userId);
    const minRef = jobCard.startedAt ?? jobCard.requestedAt ?? jobCard.createdAt;
    const minLabel = jobCard.startedAt ? 'Work Started Date & Time' : 'Reported Date & Time';
    const actionAt = this.parseActionTimestamp(dto?.actionAt, 'Return Date & Time', minRef, minLabel);

    this.detachRelations(jobCard);
    jobCard.currentStatus = JobCardStatus.REJECTED;
    // Returned for rework: the machine counts as down again until the rework is completed.
    jobCard.downtimeEnd = null;
    jobCard.downtimeMinutes = null;
    if (dto.reason) jobCard.remarks = dto.reason;
    jobCard.updatedBy = erpUserId;
    await this.saveTransitionTx(jobCard, previousStatus, erpUserId, dto.reason, actionAt);
    await this.logActivity(erpUserId, 'JOB_CARD_REJECTED', id, jobCard.jobCardNo);
    this.emitJobCardEvent('MAINT_JOB_CARD_REJECTED', id, userId);
    return this.findOne(id);
  }

  async submitForVerification(id: string, userId: string, remarks?: string, dto?: any): Promise<MaintenanceJobCard> {
    const jobCard = await this.findOne(id);
    this.validateTransition(jobCard.currentStatus, JobCardStatus.PENDING_VERIFICATION);
    const previousStatus = jobCard.currentStatus;
    const erpUserId = await this.userResolver.resolve(userId);
    const actionAt = this.resolveClosedAt(jobCard, dto?.completedAt ?? dto?.closedAt ?? dto?.actionAt);
    const costNote = await this.confirmCostForClose(jobCard, dto, erpUserId, 'submit');

    await withTransaction(this.dataSource, async (manager) => {
      this.detachRelations(jobCard);
      jobCard.currentStatus = JobCardStatus.PENDING_VERIFICATION;
      jobCard.completedAt = actionAt;
      jobCard.completedBy = erpUserId;
      recordDowntime(jobCard, actionAt);
      jobCard.updatedBy = erpUserId;
      if (dto?.diagnosis) jobCard.diagnosis = dto.diagnosis;
      if (dto?.correctiveAction) jobCard.correctiveAction = dto.correctiveAction;
      if (dto?.preventiveAction) jobCard.preventiveAction = dto.preventiveAction;
      if (dto?.rootCauseCategoryId && isUUID(dto.rootCauseCategoryId)) {
        jobCard.rootCauseCategoryId = dto.rootCauseCategoryId;
      }
      if (dto?.failureCategoryId && isUUID(dto.failureCategoryId)) {
        jobCard.failureCategoryId = dto.failureCategoryId;
      }
      if (remarks) jobCard.remarks = remarks;
      await manager.save(jobCard);

      if (dto?.parts) {
        await this.syncPartsListTx(manager, id, dto.parts, erpUserId);
      }
    });

    await this.recordHistory(id, previousStatus, JobCardStatus.PENDING_VERIFICATION, erpUserId, `${remarks || 'Submitted for verification'} ${costNote}`, actionAt);
    await this.logActivity(erpUserId, 'JOB_CARD_SUBMITTED_FOR_VERIFICATION', id, jobCard.jobCardNo);
    this.emitJobCardEvent('MAINT_JOB_CARD_SUBMITTED', id, userId);
    return this.findOne(id);
  }

  /**
   * C1: add a spare part to a job card. Four ways, all atomic with the audit row:
   *  1. Issue from Store (default): a Store and a Store Item are required. A
   *     Store Issue Note is created and posted in the same transaction - stock
   *     OUT at valuation cost, GL DR 5600 Repairs & Maintenance / CR 1210 Inventory.
   *  2. Link an existing posted Store Issue Note line already issued to this
   *     machine (`storeIssueLineId`): cost recorded, no second stock deduction.
   *  3. Request only (stock status OUT_OF_STOCK / PENDING_PROCUREMENT): a Store
   *     Item demand line for the procurement hold; no stock and no cost yet.
   *  4. Custom / fabricated part (`isCustom`): not a Store Item, so nothing moves in
   *     Store or the ledger; the entered name, quantity and unit cost are recorded.
   * A closed / cancelled card is locked: only an Administrator, with a reason.
   */
  async addPart(id: string, dto: AddJobCardPartDto, userId: string, ctx?: MaintenanceActorContext): Promise<MaintenanceJobCardPart> {
    const jobCard = await this.findOne(id);
    const override = this.assertEditable(jobCard, ctx, dto.adminReason, 'add spare parts to');
    const erpUserId = await this.userResolver.resolve(userId);
    const mode: 'SIN' | 'LINKED_SIN' | 'REQUESTED' | 'CUSTOM' = dto.storeIssueLineId
      ? 'LINKED_SIN'
      : dto.isCustom
      ? 'CUSTOM'
      : REQUEST_ONLY_STOCK_STATUSES.includes(String(dto.stockStatus || '').toUpperCase())
      ? 'REQUESTED'
      : 'SIN';

    if (mode === 'CUSTOM') {
      if (!dto.partName?.trim()) throw new BadRequestException('Enter the name of the custom or fabricated part.');
      if (!(resolvePartCost(Number(dto.quantity), null, dto.unitCost).unitCost! > 0)) {
        throw new BadRequestException('Enter the unit cost of the custom or fabricated part.');
      }
    } else if (mode !== 'LINKED_SIN') {
      if (!dto.itemId || !isUUID(dto.itemId)) {
        throw new BadRequestException('Select a Store Item for this spare part.');
      }
      await this.assertStoreItem(dto.itemId);
    }
    if (mode === 'SIN') {
      if (!dto.storeId || !isUUID(dto.storeId)) {
        throw new BadRequestException('Select the Store the spare part is issued from.');
      }
      if (!this.storeService) throw new BadRequestException('Store integration is not available.');
    }

    const saved = await withTransaction(this.dataSource, async (manager) => {
      const locked = await this.lockJobCard(manager, id);
      if (locked.currentStatus !== jobCard.currentStatus) {
        throw new BadRequestException('This job card was changed by another user. Reload it and try again.');
      }
      const partRepo = manager.getRepository(MaintenanceJobCardPart);
      let part: MaintenanceJobCardPart;
      let details: string;

      if (mode === 'LINKED_SIN') {
        if (!this.storeService) throw new BadRequestException('Store integration is not available.');
        const [line] = await this.storeService.findLinkableIssueLinesForMachine(manager, locked.companyId, locked.machineId, dto.storeIssueLineId);
        if (!line) {
          throw new BadRequestException(
            'This Store Issue Note line cannot be linked: it is not posted, was not issued to this machine, or is already linked to a job card.',
          );
        }
        const qty = Number(line.quantity || 0);
        const { unitCost, totalCost } = resolvePartCost(qty, line, dto.unitCost);
        part = await partRepo.save(
          partRepo.create({
            jobCardId: id,
            itemId: line.itemId,
            partName: line.itemName || 'Spare Part',
            partCode: line.itemCode || null,
            quantity: qty,
            uomId: line.uomId,
            uomCode: line.uomCode || 'Pcs',
            unitCost,
            totalCost,
            stockStatus: 'IN_STOCK',
            issueSource: 'LINKED_SIN',
            storeId: line.storeId,
            storeIssueId: line.issueId,
            storeIssueLineId: line.lineId,
            issuedAt: line.issueDate ? new Date(line.issueDate) : new Date(),
            issuedBy: erpUserId,
            createdBy: erpUserId,
            updatedBy: erpUserId,
            remarks: dto.remarks?.trim() || `Linked to Store Issue Note ${line.issueNumber}`,
          }),
        );
        details = `Linked Store Issue Note ${line.issueNumber} (${line.itemCode || line.itemName}, qty ${qty}, cost ${totalCost ?? 0}) to job card ${locked.jobCardNo}; no additional stock movement.`;
      } else if (mode === 'CUSTOM') {
        const { unitCost, totalCost } = resolvePartCost(Number(dto.quantity), null, dto.unitCost);
        const partName = dto.partName!.trim().slice(0, 255);
        part = await partRepo.save(
          partRepo.create({
            jobCardId: id,
            itemId: null,
            partName,
            partCode: dto.partCode?.trim().slice(0, 100) || null,
            quantity: Number(dto.quantity),
            uomId: null,
            uomCode: dto.uom?.trim().slice(0, 30) || 'Pcs',
            unitCost,
            totalCost,
            stockStatus: null,
            issueSource: 'CUSTOM',
            issuedAt: new Date(),
            issuedBy: erpUserId,
            createdBy: erpUserId,
            updatedBy: erpUserId,
            remarks: dto.remarks?.trim() || 'Custom / fabricated part',
          }),
        );
        details = `Custom part ${partName} (qty ${dto.quantity}, unit cost ${unitCost}, cost ${totalCost}) recorded; no Store stock or GL movement.`;
      } else {
        const item = await this.loadPartItem(manager, dto.itemId!);
        const uomId = dto.uomId && isUUID(dto.uomId) ? dto.uomId : item?.uom_id || null;

        if (mode === 'SIN') {
          const issue = await this.storeService!.issueForMaintenanceTx(manager, {
            companyId: locked.companyId,
            storeId: dto.storeId!,
            itemId: dto.itemId!,
            quantity: Number(dto.quantity),
            uomId,
            machineId: locked.machineId,
            jobCardId: locked.id,
            jobCardNo: locked.jobCardNo,
            divisionId: locked.divisionId,
            sectionId: locked.sectionId,
            departmentId: locked.assignedDepartmentId,
            userId: erpUserId,
            remarks: dto.remarks?.trim() || null,
          });
          const { unitCost, totalCost } = resolvePartCost(Number(dto.quantity), issue, dto.unitCost);
          part = await partRepo.save(
            partRepo.create({
              jobCardId: id,
              itemId: dto.itemId!,
              partName: item?.name || dto.partName || 'Spare Part',
              partCode: item?.item_code || dto.partCode || null,
              quantity: Number(dto.quantity),
              uomId: issue.uomId,
              uomCode: item?.uom_code || dto.uom || 'Pcs',
              unitCost,
              totalCost,
              stockStatus: 'IN_STOCK',
              issueSource: 'SIN',
              storeId: dto.storeId!,
              storeIssueId: issue.issueId,
              storeIssueLineId: issue.lineId,
              issuedFrom: issue.warehouseId,
              issuedAt: new Date(),
              issuedBy: erpUserId,
              createdBy: erpUserId,
              updatedBy: erpUserId,
              remarks: dto.remarks?.trim() || `Issued from Store on ${issue.issueNumber}`,
            }),
          );
          details = `Spare part ${item?.item_code || item?.name} (qty ${dto.quantity}) issued from Store on ${issue.issueNumber}; stock deducted and GL posted (cost ${issue.totalCost ?? 0}).${
            issue.totalCost === null && totalCost !== null ? ` Store holds no cost for this item, so the entered unit cost ${unitCost} is used (job card cost ${totalCost}).` : ''
          }`;
        } else {
          part = await this.savePartRequestTx(manager, id, erpUserId, dto);
          details = `Spare part ${item?.item_code || item?.name} (qty ${dto.quantity}) requested (${String(dto.stockStatus).replace(/_/g, ' ').toLowerCase()}); no stock issued.`;
        }
      }

      await this.syncConfirmedCostTx(manager, id);
      await this.auditTx(manager, erpUserId, ctx, {
        action: override ? 'ADMIN_OVERRIDE_PART_ADD' : 'JOB_CARD_PART_ADDED',
        jobCard: locked,
        previousStatus: locked.currentStatus,
        details,
        reason: override,
      });
      return part;
    });

    return saved;
  }

  /**
   * C2: remove a spare part. A part issued from Store has its Store Issue Note
   * reversed (stock back, GL reversed) in the same transaction; a linked Store
   * Issue Note is only unlinked. The part row is kept as a reversed record.
   */
  async removePart(jobCardId: string, partId: string, userId: string, reasonInput?: string, ctx?: MaintenanceActorContext): Promise<void> {
    const part = await this.partRepo.findOne({ where: { id: partId, jobCardId } });
    if (!part) throw new NotFoundException(`Spare part '${partId}' not found in job card '${jobCardId}'`);
    const jobCard = await this.findOne(jobCardId);
    const override = this.assertEditable(jobCard, ctx, reasonInput, 'remove spare parts from');
    const reason = override || String(reasonInput ?? '').trim() || `Removed from job card ${jobCard.jobCardNo}`;
    const erpUserId = await this.userResolver.resolve(userId);

    await withTransaction(this.dataSource, async (manager) => {
      const locked = await this.lockJobCard(manager, jobCardId);
      const fresh = await manager.getRepository(MaintenanceJobCardPart).findOne({ where: { id: partId, jobCardId } });
      if (!fresh) throw new NotFoundException('This spare part was already removed.');
      const reversedSin = await this.reversePartTx(manager, locked, fresh, erpUserId, ctx, reason);
      await this.syncConfirmedCostTx(manager, jobCardId);
      await this.auditTx(manager, erpUserId, ctx, {
        action: override ? 'ADMIN_OVERRIDE_PART_REMOVE' : 'JOB_CARD_PART_REMOVED',
        jobCard: locked,
        previousStatus: locked.currentStatus,
        details: `Spare part ${fresh.partCode || fresh.partName} (qty ${fresh.quantity}) removed from job card ${locked.jobCardNo}${
          reversedSin ? '; Store Issue Note reversed (stock returned, GL reversed)' : fresh.issueSource === 'LINKED_SIN' ? '; Store Issue Note unlinked' : ''
        }.`,
        reason,
      });
    });
  }

  private async loadPartItem(
    manager: EntityManager,
    itemId: string,
  ): Promise<{ name: string; item_code: string | null; uom_id: string | null; uom_code: string | null } | undefined> {
    const rows = await manager.query(
      `SELECT i.name, i.item_code, i.base_uom_id AS uom_id, u.code AS uom_code
         FROM items i LEFT JOIN uoms u ON u.id = i.base_uom_id
        WHERE i.id = $1 LIMIT 1`,
      [itemId],
    );
    return rows?.[0];
  }

  /** Save a part request line: no stock moves, and it carries no cost until the part is issued. */
  private async savePartRequestTx(
    manager: EntityManager,
    jobCardId: string,
    erpUserId: string,
    request: Pick<AddJobCardPartDto, 'itemId' | 'partName' | 'partCode' | 'quantity' | 'uomId' | 'uom' | 'stockStatus' | 'remarks'>,
  ): Promise<MaintenanceJobCardPart> {
    const item = request.itemId ? await this.loadPartItem(manager, request.itemId) : undefined;
    const partRepo = manager.getRepository(MaintenanceJobCardPart);
    return partRepo.save(
      partRepo.create({
        jobCardId,
        itemId: request.itemId || null,
        partName: item?.name || request.partName?.trim() || 'Spare Part',
        partCode: item?.item_code || request.partCode?.trim() || null,
        quantity: Number(request.quantity),
        uomId: request.uomId && isUUID(request.uomId) ? request.uomId : item?.uom_id || null,
        uomCode: item?.uom_code || request.uom?.trim() || 'Pcs',
        unitCost: null,
        totalCost: null,
        stockStatus: String(request.stockStatus).toUpperCase(),
        issueSource: 'REQUESTED',
        createdBy: erpUserId,
        updatedBy: erpUserId,
        remarks: request.remarks?.trim() || 'Awaiting stock / procurement',
      }),
    );
  }

  /** Throws unless the item is an active Item Master Store Item. */
  private async assertStoreItem(itemId: string): Promise<void> {
    const rows: Array<{ ok: boolean; label: string }> = await this.dataSource.query(
      `SELECT ${maintenanceMaterialCondition('is_store_item', 'item_type')} AS ok, COALESCE(item_code, name) AS label FROM items WHERE id = $1`,
      [itemId],
    );
    if (!rows?.[0]) throw new NotFoundException('The selected item was not found in the Item Master.');
    if (!rows[0].ok) {
      throw new BadRequestException(
        `${rows[0].label} is not a Store Item or a raw / fabricated material. Only Store Items and materials can be issued to a job card.`,
      );
    }
  }

  /**
   * Options for the spare-part form: active Stores with a linked warehouse and
   * the posted Store Issue Note lines already issued to this job card's machine
   * that are not linked to any job card yet.
   */
  async getPartSources(jobCardId: string): Promise<{ stores: any[]; linkableIssueLines: any[] }> {
    const jobCard = await this.findOne(jobCardId);
    const stores = await this.dataSource.query(
      `SELECT s.id, s.store_code AS code, s.store_name AS name, s.warehouse_id AS "warehouseId", w.name AS "warehouseName"
         FROM stores s
         LEFT JOIN warehouses w ON w.id = s.warehouse_id
        WHERE s.company_id = $1 AND s.warehouse_id IS NOT NULL
          AND COALESCE(s.status, 'ACTIVE') = 'ACTIVE'
        ORDER BY s.store_name ASC`,
      [jobCard.companyId],
    );
    const linkableIssueLines = this.storeService
      ? await this.storeService.findLinkableIssueLinesForMachine(this.dataSource.manager, jobCard.companyId, jobCard.machineId)
      : [];
    return { stores: stores || [], linkableIssueLines };
  }

  /**
   * Parts cost of one job card for the cost review, plus the Store Issue Notes posted for its
   * machine during the repair that no job card carries yet: their cost is missing from the
   * card until they are linked.
   */
  async getCostSummary(jobCardId: string) {
    const summary = await this.loadPartsCost(jobCardId);
    const rows: Array<{ lines: number | string; cost: number | string }> = await this.dataSource.query(
      `SELECT COUNT(*)::int AS lines, COALESCE(SUM(COALESCE(NULLIF(l.total_cost, 0), l.quantity * l.unit_cost, 0)), 0) AS cost
         FROM maintenance_job_cards jc
         JOIN material_issues mi ON mi.company_id = jc.company_id AND mi.status = 'POSTED' AND mi.deleted_at IS NULL
         JOIN material_issue_lines l ON l.issue_id = mi.id AND l.machine_id = jc.machine_id
        WHERE jc.id = $1
          AND mi.issue_date >= (jc.requested_at AT TIME ZONE 'Asia/Karachi')::date
          AND mi.issue_date <= (COALESCE(jc.downtime_end, jc.completed_at, NOW()) AT TIME ZONE 'Asia/Karachi')::date
          AND NOT EXISTS (SELECT 1 FROM maintenance_job_card_parts p WHERE p.store_issue_line_id = l.id AND p.deleted_at IS NULL)`,
      [jobCardId],
    );
    return {
      ...summary,
      unlinkedIssues: { lines: Number(rows?.[0]?.lines || 0), cost: partLineTotal({ totalCost: rows?.[0]?.cost }) },
    };
  }

  /**
   * Spare parts and material cost of one job card: every active line with its
   * Store Issue Note, and the total (labour is not costed - technicians are salaried).
   */
  private async loadPartsCost(jobCardId: string): Promise<{
    partsCost: number;
    totalCost: number;
    issuedLines: number;
    requestedLines: number;
    lines: Array<Record<string, any>>;
  }> {
    const lines: Array<Record<string, any>> = await this.dataSource.query(
      `SELECT p.id, COALESCE(i.name, p.part_name) AS "partName", COALESCE(i.item_code, p.part_code) AS "partCode",
              i.item_type AS "itemType", p.quantity, COALESCE(u.code, p.uom_code) AS "uomCode",
              p.unit_cost AS "unitCost", p.total_cost AS "totalCost", p.issue_source AS "issueSource",
              p.stock_status AS "stockStatus", mi.issue_number AS "issueNumber", s.store_name AS "storeName"
         FROM maintenance_job_card_parts p
         LEFT JOIN items i ON i.id = p.item_id
         LEFT JOIN uoms u ON u.id = p.uom_id
         LEFT JOIN material_issues mi ON mi.id = p.store_issue_id
         LEFT JOIN stores s ON s.id = p.store_id
        WHERE p.job_card_id = $1 AND p.deleted_at IS NULL
        ORDER BY p.created_at ASC`,
      [jobCardId],
    );
    const rows = (lines || []).map((l) => ({
      ...l,
      quantity: Number(l.quantity || 0),
      unitCost: l.unitCost == null ? null : Number(l.unitCost),
      totalCost: partLineTotal(l),
    }));
    const partsCost = sumPartLines(rows);
    const requestedLines = rows.filter((l) => String((l as any).issueSource || '').toUpperCase() === 'REQUESTED').length;
    return { partsCost, totalCost: partsCost, issuedLines: rows.length - requestedLines, requestedLines, lines: rows };
  }

  /**
   * Complete history of every spare part / material line issued to a machine
   * across all its job cards, newest first - including lines later reversed
   * (with who / why) and lines on deleted job cards.
   */
  async getMachinePartsHistory(machineId: string): Promise<Array<Record<string, any>>> {
    const rows: Array<Record<string, any>> = await this.dataSource.query(
      `SELECT p.id, p.job_card_id AS "jobCardId", jc.job_card_no AS "jobCardNo", jc.current_status AS "jobCardStatus",
              (jc.deleted_at IS NOT NULL OR jc.is_active = false) AS "jobCardDeleted",
              COALESCE(i.name, p.part_name) AS "partName", COALESCE(i.item_code, p.part_code) AS "partCode",
              i.item_type AS "itemType", p.quantity, COALESCE(u.code, p.uom_code) AS "uomCode",
              p.unit_cost AS "unitCost", p.total_cost AS "totalCost", p.issue_source AS "issueSource",
              p.stock_status AS "stockStatus", mi.issue_number AS "issueNumber", mi.issue_date AS "issueDate",
              mi.status AS "issueStatus", s.store_name AS "storeName",
              COALESCE(p.issued_at, p.created_at) AS "issuedAt", p.reversed_at AS "reversedAt", p.reversal_reason AS "reversalReason"
         FROM maintenance_job_card_parts p
         JOIN maintenance_job_cards jc ON jc.id = p.job_card_id
         LEFT JOIN items i ON i.id = p.item_id
         LEFT JOIN uoms u ON u.id = p.uom_id
         LEFT JOIN material_issues mi ON mi.id = p.store_issue_id
         LEFT JOIN stores s ON s.id = p.store_id
        WHERE jc.machine_id = $1
        ORDER BY COALESCE(p.issued_at, p.created_at) DESC`,
      [machineId],
    );
    return (rows || []).map((r) => ({
      ...r,
      quantity: Number(r.quantity || 0),
      unitCost: r.unitCost == null ? null : Number(r.unitCost),
      totalCost: partLineTotal(r),
      reversed: !!r.reversedAt,
    }));
  }

  async getParts(jobCardId: string): Promise<MaintenanceJobCardPart[]> {
    const parts = await this.partRepo.find({
      where: { jobCardId },
      relations: ['item', 'uom', 'issuedFromWarehouse'],
      order: { createdAt: 'ASC' },
    });
    // Show the Store Issue Note number on each issued / linked line.
    const issueIds = Array.from(new Set(parts.map((p: any) => p.storeIssueId).filter(Boolean)));
    if (issueIds.length) {
      const sins: Array<{ id: string; issue_number: string }> = await this.dataSource.query(
        `SELECT id, issue_number FROM material_issues WHERE id = ANY($1::uuid[])`,
        [issueIds],
      );
      const byId = new Map((sins || []).map((r) => [r.id, r.issue_number]));
      for (const p of parts as any[]) {
        if (p.storeIssueId) p.issueNumber = byId.get(p.storeIssueId) ?? null;
      }
    }
    return parts;
  }

  private async writeStockMovementTx(
    manager: EntityManager,
    params: {
      companyId: string;
      transactionType: string;
      itemId: string;
      warehouseId: string;
      quantity: number;
      uomId: string;
      direction: 'IN' | 'OUT';
      referenceType: string;
      referenceId: string;
      referenceNumber: string;
      notes: string;
      createdBy: string;
    },
  ): Promise<void> {
    const ledgerRepo = manager.getRepository(StockLedger);
    const balanceRepo = manager.getRepository(InventoryBalance);
    const policyRepo = manager.getRepository(InventoryPolicy);

    const ledger = ledgerRepo.create({
      companyId: params.companyId,
      transactionType: params.transactionType,
      transactionDate: new Date(),
      itemId: params.itemId,
      warehouseId: params.warehouseId,
      locationId: null,
      quantity: params.quantity,
      uomId: params.uomId,
      direction: params.direction,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      referenceNumber: params.referenceNumber,
      batchId: null,
      serialNumber: null,
      notes: params.notes,
      createdBy: params.createdBy,
    });
    await ledgerRepo.save(ledger);

    let balance = await balanceRepo.findOne({
      where: {
        companyId: params.companyId,
        itemId: params.itemId,
        warehouseId: params.warehouseId,
      },
    });

    if (!balance) {
      balance = balanceRepo.create({
        companyId: params.companyId,
        itemId: params.itemId,
        warehouseId: params.warehouseId,
        locationId: null,
        batchId: null,
        uomId: params.uomId,
        onHand: 0,
        reserved: 0,
        available: 0,
        status: 'ACTIVE',
      });
    }

    if (params.direction === 'IN') {
      balance.onHand = Number(balance.onHand) + params.quantity;
      balance.available = Number(balance.available) + params.quantity;
    } else {
      const newOnHand = Number(balance.onHand) - params.quantity;
      const newAvailable = Number(balance.available) - params.quantity;

      if (newOnHand < 0) {
        const policy = await policyRepo.findOne({
          where: { companyId: params.companyId, itemId: params.itemId, warehouseId: params.warehouseId },
        });
        if (!policy || !policy.allowNegativeStock) {
          throw new BadRequestException(
            `Insufficient stock. Available: ${balance.onHand}, requested: ${params.quantity}`,
          );
        }
      }

      balance.onHand = newOnHand;
      balance.available = newAvailable;
    }

    await balanceRepo.save(balance);
  }

  /** Technician work log (time only; technicians are salaried, so labour is not costed). */
  async addWorkLog(id: string, dto: AddWorkLogDto, userId: string, ctx?: MaintenanceActorContext): Promise<MaintenanceJobCardWorkLog> {
    const jobCard = await this.findOne(id);
    const override = this.assertEditable(jobCard, ctx, dto.adminReason, 'add work logs to');
    const erpUserId = await this.userResolver.resolve(userId);
    const technicianUserId = dto.technicianUserId || erpUserId;
    const startedAt = dto.startedAt ? new Date(dto.startedAt) : null;
    const endedAt = dto.endedAt ? new Date(dto.endedAt) : null;
    if (startedAt && Number.isNaN(startedAt.getTime())) throw new BadRequestException('Start time is not a valid date.');
    if (endedAt && Number.isNaN(endedAt.getTime())) throw new BadRequestException('End time is not a valid date.');
    if (startedAt && endedAt && endedAt.getTime() < startedAt.getTime()) {
      throw new BadRequestException('End time cannot be earlier than the start time.');
    }
    const durationMinutes = startedAt && endedAt ? Math.round((endedAt.getTime() - startedAt.getTime()) / 60000) : null;

    return withTransaction(this.dataSource, async (manager) => {
      const repo = manager.getRepository(MaintenanceJobCardWorkLog);
      const saved = await repo.save(
        repo.create({
          jobCardId: id,
          technicianUserId,
          startedAt,
          endedAt,
          durationMinutes,
          workDescription: dto.workDescription,
          remarks: dto.remarks || null,
        }),
      );
      await this.auditTx(manager, erpUserId, ctx, {
        action: override ? 'ADMIN_OVERRIDE_WORK_LOG_ADD' : 'JOB_CARD_WORK_LOG_ADDED',
        jobCard,
        previousStatus: jobCard.currentStatus,
        details: `Work log added (${durationMinutes ?? 0} min).`,
        reason: override,
      });
      return saved;
    });
  }

  async getWorkLogs(jobCardId: string): Promise<MaintenanceJobCardWorkLog[]> {
    return this.workLogRepo.find({
      where: { jobCardId },
      relations: ['technicianUser'],
      order: { createdAt: 'ASC' },
    });
  }

  async addAttachment(id: string, dto: { fileName: string; fileUrl: string; mimeType?: string; fileSize?: number; description?: string }, userId: string): Promise<MaintenanceJobCardAttachment> {
    const erpUserId = await this.userResolver.resolve(userId);
    const attachment = this.attachmentRepo.create({
      jobCardId: id,
      fileName: dto.fileName,
      fileUrl: dto.fileUrl,
      mimeType: dto.mimeType || null,
      fileSize: dto.fileSize || null,
      uploadedBy: erpUserId,
      createdBy: erpUserId,
      updatedBy: erpUserId,
      description: dto.description || null,
    });
    const saved = await this.attachmentRepo.save(attachment);
    const jobCard = await this.findOne(id);
    await this.logActivity(erpUserId, 'JOB_CARD_ATTACHMENT_ADDED', id, jobCard.jobCardNo);
    return saved;
  }

  async getAttachments(jobCardId: string): Promise<MaintenanceJobCardAttachment[]> {
    return this.attachmentRepo.find({
      where: { jobCardId },
      order: { uploadedAt: 'ASC' },
    });
  }

  async checkStock(companyId: string, itemId: string, warehouseId?: string): Promise<any> {
    if (warehouseId) {
      const balance = await this.inventoryBalanceService.findByItemWarehouse(companyId, itemId, warehouseId);
      const onHand = balance ? Number(balance.onHand) : 0;
      const reserved = balance ? Number(balance.reserved) : 0;
      return { balances: balance ? [balance] : [], totalOnHand: onHand, totalReserved: reserved, totalAvailable: onHand - reserved };
    }
    const result = await this.inventoryBalanceService.findAll({ companyId, itemId, limit: 100 });
    const balances = result.data;
    const totalOnHand = balances.reduce((sum, b) => sum + Number(b.onHand || 0), 0);
    const totalReserved = balances.reduce((sum, b) => sum + Number(b.reserved || 0), 0);
    const totalAvailable = balances.reduce((sum, b) => sum + Number(b.available || 0), 0);
    return { balances, totalOnHand, totalReserved, totalAvailable };
  }

  async getHistory(jobCardId: string): Promise<MaintenanceJobCardStatusHistory[]> {
    return this.historyRepo.find({
      where: { jobCardId },
      relations: ['changedByUser'],
      order: { changedAt: 'ASC' },
    });
  }

  async getTechnicians(jobCardId: string): Promise<MaintenanceJobCardTechnician[]> {
    return this.technicianRepo.find({
      where: { jobCardId },
      relations: ['technicianUser', 'technician'],
      order: { assignedAt: 'ASC' },
    });
  }

  async getMachineHistory(machineId: string): Promise<MaintenanceJobCard[]> {
    return this.jobCardRepo.find({
      where: { machineId, isActive: true },
      relations: [
        'requestedByUser',
        'technicians',
        'technicians.technicianUser',
        'technicians.technician',
        'parts',
        'parts.item',
        'parts.uom',
      ],
      order: { requestedAt: 'DESC' },
      take: 50,
    });
  }

  async getMachineStats(machineId: string): Promise<any> {
    const machine = await this.machineRepo.findOne({ where: { id: machineId }, relations: ['company', 'division', 'section', 'department'] });
    if (!machine) throw new NotFoundException(`Machine '${machineId}' not found`);

    const total = await this.jobCardRepo.count({ where: { machineId, isActive: true } });
    const approved = await this.jobCardRepo.count({ where: { machineId, isActive: true, currentStatus: JobCardStatus.APPROVED } });
    const closedOnly = await this.jobCardRepo.count({ where: { machineId, isActive: true, currentStatus: JobCardStatus.CLOSED } });
    const inProgress = await this.jobCardRepo.count({ where: { machineId, isActive: true, currentStatus: JobCardStatus.IN_PROGRESS } });
    const completed = await this.jobCardRepo.count({ where: { machineId, isActive: true, currentStatus: JobCardStatus.COMPLETED } });

    // Calculate this month's job cards count
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const thisMonthJobCards = await this.jobCardRepo.count({
      where: {
        machineId,
        isActive: true,
        requestedAt: MoreThanOrEqual(startOfMonth),
      },
    });

    const downtimeResult = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select(`SUM(${downtimeMinutesSql('jc')})`, 'totalDowntimeMinutes')
      .addSelect(`AVG(${downtimeMinutesSql('jc')})`, 'avgDowntimeMinutes')
      .addSelect('COUNT(CASE WHEN jc.maintenanceType = :bt THEN 1 END)', 'breakdownCount')
      .addSelect('COUNT(CASE WHEN jc.maintenanceType = :pt THEN 1 END)', 'preventiveCount')
      .addSelect('COUNT(CASE WHEN jc.maintenanceType = :ct THEN 1 END)', 'correctiveCount')
      .addSelect('COUNT(CASE WHEN jc.maintenanceType = :it THEN 1 END)', 'inspectionCount')
      .addSelect('COUNT(CASE WHEN jc.maintenanceType = :et THEN 1 END)', 'emergencyCount')
      .where('jc.machineId = :machineId', { machineId })
      .andWhere('jc.isActive = true')
      .setParameters({ bt: 'BREAKDOWN', pt: 'PREVENTIVE', ct: 'CORRECTIVE', it: 'INSPECTION', et: 'EMERGENCY' })
      .getRawOne();

    const byType = {
      breakdown: parseInt(downtimeResult?.breakdownCount || '0', 10),
      preventive: parseInt(downtimeResult?.preventiveCount || '0', 10),
      corrective: parseInt(downtimeResult?.correctiveCount || '0', 10),
      inspection: parseInt(downtimeResult?.inspectionCount || '0', 10),
      emergency: parseInt(downtimeResult?.emergencyCount || '0', 10),
    };

    const recentCards = await this.jobCardRepo.find({
      where: { machineId, isActive: true },
      relations: [
        'requestedByUser',
        'technicians',
        'technicians.technicianUser',
        'technicians.technician',
        'parts',
        'parts.item',
        'parts.uom',
      ],
      order: { requestedAt: 'DESC' },
      take: 10,
    });

    // Reliability KPIs: closed = CLOSED (legacy APPROVED counted as closed),
    // downtime measured from Reported At to Closed At.
    const kpiCards = await this.jobCardRepo.find({
      where: { machineId, isActive: true },
      select: ['id', 'machineId', 'maintenanceType', 'currentStatus', 'requestedAt', 'closedAt', 'approvedAt', 'completedAt', 'downtimeEnd'],
    });
    const reliability = computeMaintenanceKpis(kpiCards as any);
    const mtbf = reliability.mtbfMinutes !== null ? Math.round(reliability.mtbfMinutes / 60) : 0;

    // Calculate Spare Parts Cost Rollups (Total, This Month, This Pakistani Fiscal Quarter)
    const nowDate = new Date();
    const curYear = nowDate.getFullYear();
    const curMonth = nowDate.getMonth();
    const toFiscalQuarterKey = (dt: Date) => {
      const m = dt.getMonth() + 1;
      const y = dt.getFullYear();
      const fyStart = m >= 7 ? y : y - 1;
      const q = m >= 7 && m <= 9 ? 1 : m >= 10 ? 2 : m <= 3 ? 3 : 4;
      return `${fyStart}-Q${q}`;
    };
    const curQuarterKey = toFiscalQuarterKey(nowDate);
    let totalCost = 0;
    let thisMonthCost = 0;
    let thisQuarterCost = 0;

    const allMachineCards = await this.jobCardRepo.find({
      where: { machineId, isActive: true },
      relations: ['parts'],
      order: { requestedAt: 'DESC' },
    });

    for (const c of allMachineCards) {
      const d = c.requestedAt ? new Date(c.requestedAt) : null;
      const cardYear = d ? d.getFullYear() : 0;
      const cardMonth = d ? d.getMonth() : -1;
      const cardQuarterKey = d && !Number.isNaN(d.getTime()) ? toFiscalQuarterKey(d) : '';

      const cardSpend = sumPartLines(c.parts);

      totalCost += cardSpend;
      if (cardYear === curYear && cardMonth === curMonth) {
        thisMonthCost += cardSpend;
      }
      if (cardQuarterKey && cardQuarterKey === curQuarterKey) {
        thisQuarterCost += cardSpend;
      }
    }

    return {
      machine,
      total,
      approved,
      closed: closedOnly + approved,
      openJobs: reliability.openJobs,
      inProgress,
      completed,
      thisMonthJobCards,
      totalDowntimeMinutes: reliability.totalDowntimeMinutes || parseInt(downtimeResult?.totalDowntimeMinutes || '0', 10),
      avgDowntimeMinutes: reliability.averageDowntimeMinutes ?? Math.round(parseFloat(downtimeResult?.avgDowntimeMinutes || '0')),
      mtbfHours: mtbf,
      mtbfMinutes: reliability.mtbfMinutes,
      mttrMinutes: reliability.mttrMinutes,
      availabilityPercent: reliability.availabilityPercent,
      totalCost,
      thisMonthCost,
      thisQuarterCost,
      byType,
      recentCards,
    };
  }

  async getDashboard(
    companyId: string,
    machineId?: string,
    divisionId?: string,
    sectionId?: string,
    departmentId?: string,
    search?: string,
    allowedDivisionIds?: string[],
  ): Promise<any> {
    const qb = this.jobCardRepo.createQueryBuilder('jc');
    qb.where('jc.companyId = :companyId', { companyId });
    qb.andWhere('jc.isActive = true');
    this.applyDashboardFilters(qb, { machineId, divisionId, sectionId, departmentId, search, allowedDivisionIds });

    const total = await qb.getCount();
    const open = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.OPEN }).getCount();
    const assigned = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.ASSIGNED }).getCount();
    const inProgress = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.IN_PROGRESS }).getCount();
    const onHold = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.ON_HOLD }).getCount();
    const waitingForParts = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.WAITING_FOR_PARTS }).getCount();
    const completed = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.COMPLETED }).getCount();
    const pendingVerification = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.PENDING_VERIFICATION }).getCount();
    const verified = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.VERIFIED }).getCount();
    const closed = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.CLOSED }).getCount();
    const rejected = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.REJECTED }).getCount();
    const cancelled = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.CANCELLED }).getCount();
    const approved = await qb.clone().andWhere('jc.currentStatus = :s', { s: JobCardStatus.APPROVED }).getCount();
    const critical = await qb.clone().andWhere('jc.priority = :p AND jc.currentStatus NOT IN (:...done)', { p: 'CRITICAL', done: FINISHED_JOB_CARD_STATUSES }).getCount();
    // Closed = CLOSED plus legacy APPROVED; open = everything not finished.
    const closedTotal = closed + approved;
    const openTotal = total - closedTotal - rejected - cancelled;

    let byMaintenanceType = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select('jc.maintenanceType', 'type')
      .addSelect('COUNT(*)', 'count')
      .where('jc.companyId = :companyId', { companyId })
      .andWhere('jc.isActive = true')
      .andWhere('jc.currentStatus NOT IN (:...done)', { done: FINISHED_JOB_CARD_STATUSES })
      .groupBy('jc.maintenanceType')
      .getRawMany();

    const breakdownFilter = this.buildDashboardFilterFragment({ machineId, divisionId, sectionId, departmentId, search, allowedDivisionIds });
    if (breakdownFilter.sql) {
      byMaintenanceType = await this.jobCardRepo
        .createQueryBuilder('jc')
        .select('jc.maintenanceType', 'type')
        .addSelect('COUNT(*)', 'count')
        .where('jc.companyId = :companyId' + breakdownFilter.sql, { ...breakdownFilter.params, companyId })
        .andWhere('jc.isActive = true')
        .andWhere('jc.currentStatus NOT IN (:...done)', { done: FINISHED_JOB_CARD_STATUSES })
        .groupBy('jc.maintenanceType')
        .getRawMany();
    }

    const countForPercent = (n: number): number | null => total > 0 ? Math.round((n / total) * 1000) / 10 : null;
    const percentages = {
      total,
      open: countForPercent(open),
      assigned: countForPercent(assigned),
      inProgress: countForPercent(inProgress),
      onHold: countForPercent(onHold),
      waitingForParts: countForPercent(waitingForParts),
      completed: countForPercent(completed),
      pendingVerification: countForPercent(pendingVerification),
      verified: countForPercent(verified),
      approved: countForPercent(approved),
      closed: countForPercent(closed),
      closedTotal: countForPercent(closedTotal),
      openTotal: countForPercent(openTotal),
      rejected: countForPercent(rejected),
      cancelled: countForPercent(cancelled),
    };

    return {
      total, open, assigned, inProgress, onHold, waitingForParts,
      completed, pendingVerification, verified, closed, rejected, cancelled,
      approved, critical,
      closedTotal, openTotal,
      byMaintenanceType,
      percentages,
    };
  }

  private async computeKpis(opts: {
    companyId: string;
    machineId?: string;
    divisionId?: string;
    sectionId?: string;
    departmentId?: string;
    search?: string;
    allowedDivisionIds?: string[];
  }): Promise<{
    mttrMinutes: number | null;
    mtbfMinutes: number | null;
    mpbfMinutes: number | null;
    availabilityPercent: number | null;
    averageDowntimeMinutes: number | null;
    totalDowntimeMinutes: number | null;
    plannedDowntimeMinutes: number | null;
    unplannedDowntimeMinutes: number | null;
    activeRepairMinutes: number | null;
    waitingMinutes: number | null;
    onHoldMinutes: number | null;
    breakdownJobs: number;
    completedJobs: number;
    openJobs: number;
    overdueJobs: number | null;
    pmScheduled: number;
    pmCompletedOnTime: number;
    pmCompliancePercent: number | null;
    pmOverdue: number;
    maintenanceCost: number | null;
    downtimeTrend: Array<{ month: string; planned: number; unplanned: number; total: number }>;
    breakdownTrend: Array<{ month: string; count: number }>;
    mttrTrend: Array<{ month: string; mttr: number }>;
  }> {
    const f = this.buildDashboardFilterFragment({
      machineId: opts.machineId,
      divisionId: opts.divisionId,
      sectionId: opts.sectionId,
      departmentId: opts.departmentId,
      search: opts.search,
      allowedDivisionIds: opts.allowedDivisionIds,
    });
    const baseParams = { ...f.params, companyId: opts.companyId };

    const cards = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select(['jc.id', 'jc.machineId', 'jc.maintenanceType', 'jc.startedAt', 'jc.completedAt', 'jc.requestedAt', 'jc.closedAt', 'jc.approvedAt', 'jc.downtimeEnd', 'jc.currentStatus'])
      .where('jc.companyId = :companyId AND jc.isActive = true' + f.sql, baseParams)
      .getMany();
    const reliability = computeMaintenanceKpis(cards as any);

    const emptyMetrics = {
      mttrMinutes: null, mtbfMinutes: null, mpbfMinutes: null, availabilityPercent: null,
      averageDowntimeMinutes: null, totalDowntimeMinutes: null, plannedDowntimeMinutes: null, unplannedDowntimeMinutes: null,
      activeRepairMinutes: null, waitingMinutes: null, onHoldMinutes: null,
      breakdownJobs: 0, completedJobs: 0, openJobs: 0, overdueJobs: null,
      pmScheduled: 0, pmCompletedOnTime: 0, pmCompliancePercent: null, pmOverdue: 0, maintenanceCost: null,
      downtimeTrend: [], breakdownTrend: [], mttrTrend: [],
    };

    const cardIds = cards.map(c => c.id);
    const histories: Array<{ jobCardId: string; fromStatus: string | null; toStatus: string; changedAt: Date }> = cardIds.length
      ? await this.historyRepo
          .createQueryBuilder('h')
          .select(['h.jobCardId', 'h.fromStatus', 'h.toStatus', 'h.changedAt'])
          .where('h.jobCardId IN (:...cardIds)', { cardIds })
          .orderBy('h.changedAt', 'ASC')
          .getMany()
      : [];

    const historyByCard = new Map<string, typeof histories>();
    for (const h of histories) {
      const arr = historyByCard.get(h.jobCardId) || [];
      arr.push(h);
      historyByCard.set(h.jobCardId, arr);
    }

    let completedJobs = 0;
    let totalActiveRepair = 0;
    let totalWaiting = 0;
    let totalOnHold = 0;
    let totalDowntime = 0;
    let plannedDowntime = 0;
    let unplannedDowntime = 0;
    let downtimeCards = 0;
    let openJobs = 0;
    let earliestTs: number | null = null;
    let latestTs: number | null = null;

    const MTTR_BY_MONTH = new Map<string, { sum: number; n: number }>();
    const BREAKDOWN_BY_MONTH = new Map<string, number>();
    const DOWNTIME_BY_MONTH = new Map<string, { planned: number; unplanned: number }>();

    const PLANNED_TYPES: MaintenanceType[] = [MaintenanceType.PREVENTIVE, MaintenanceType.INSPECTION];
    const UNPLANNED_TYPES: MaintenanceType[] = [MaintenanceType.BREAKDOWN, MaintenanceType.EMERGENCY, MaintenanceType.CORRECTIVE];

    for (const card of cards) {
      const ev = historyByCard.get(card.id) || [];
      let hasCompleted = false;
      let active = 0;
      let waiting = 0;
      let onHold = 0;
      let inProgressSince: number | null = null;
      let monthKey = '';

      for (const h of ev) {
        const ts = new Date(h.changedAt).getTime();
        if (h.toStatus === JobCardStatus.IN_PROGRESS) {
          inProgressSince = ts;
        } else if (inProgressSince !== null) {
          const minutes = (ts - inProgressSince) / 60000;
          if (h.toStatus === JobCardStatus.ON_HOLD) onHold += minutes;
          else if (h.toStatus === JobCardStatus.WAITING_FOR_PARTS) waiting += minutes;
          active += minutes;
          inProgressSince = null;
        }
        if (h.toStatus === JobCardStatus.COMPLETED) hasCompleted = true;
        if (h.changedAt) {
          const d = new Date(h.changedAt);
          monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          const t = d.getTime();
          if (earliestTs === null || t < earliestTs) earliestTs = t;
          if (latestTs === null || t > latestTs) latestTs = t;
        }
      }

      // Closed = CLOSED (or legacy APPROVED); downtime runs from Reported At to
      // the entered closing time so waiting, parts hold and repair time are all counted.
      void hasCompleted;
      const downward = jobCardDowntimeMinutes(card as any);
      if (downward !== null) {
        completedJobs += 1;
        totalActiveRepair += active;
        totalDowntime += downward;
        downtimeCards += 1;
        const isPlanned = PLANNED_TYPES.includes(card.maintenanceType);
        const isUnplanned = UNPLANNED_TYPES.includes(card.maintenanceType);
        if (isPlanned) plannedDowntime += downward;
        if (isUnplanned) unplannedDowntime += downward;
        const d = new Date(jobCardClosedAtMs(card as any) as number);
        const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const dm = DOWNTIME_BY_MONTH.get(mk) || { planned: 0, unplanned: 0 };
        if (isPlanned) dm.planned += downward;
        if (isUnplanned) dm.unplanned += downward;
        DOWNTIME_BY_MONTH.set(mk, dm);
        if (isUnplanned) {
          const mt = MTTR_BY_MONTH.get(mk) || { sum: 0, n: 0 };
          mt.sum += downward;
          mt.n += 1;
          MTTR_BY_MONTH.set(mk, mt);
        }
      }

      if (card.requestedAt) {
        const d = new Date(card.requestedAt);
        const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const t = d.getTime();
        if (earliestTs === null || t < earliestTs) earliestTs = t;
        if (latestTs === null || t > latestTs) latestTs = t;
        if (card.maintenanceType === MaintenanceType.BREAKDOWN) {
          BREAKDOWN_BY_MONTH.set(mk, (BREAKDOWN_BY_MONTH.get(mk) || 0) + 1);
        }
      }

      totalWaiting += waiting;
      totalOnHold += onHold;

      if (isOpenJobCard(card.currentStatus)) {
        openJobs += 1;
      }
    }

    const breakdownCount = cards.filter(c => c.maintenanceType === MaintenanceType.BREAKDOWN).length;

    // ---- MTBF / MPBF from breakdown events per machine ----
    const failureStartByMachine = new Map<string, number[]>();
    const failureEndByMachine = new Map<string, number[]>();
    for (const card of cards) {
      if (card.maintenanceType !== MaintenanceType.BREAKDOWN) continue;
      const ev = historyByCard.get(card.id) || [];
      const inProgEv = ev.find(h => h.toStatus === JobCardStatus.IN_PROGRESS);
      const occurred = inProgEv ? new Date(inProgEv.changedAt).getTime() : (card.startedAt ? new Date(card.startedAt).getTime() : (card.requestedAt ? new Date(card.requestedAt).getTime() : NaN));
      if (!Number.isNaN(occurred)) {
        const arr = failureStartByMachine.get(card.machineId) || [];
        arr.push(occurred);
        failureStartByMachine.set(card.machineId, arr);
      }
      if (card.completedAt) {
        const arr = failureEndByMachine.get(card.machineId) || [];
        arr.push(new Date(card.completedAt).getTime());
        failureEndByMachine.set(card.machineId, arr);
      }
    }
    const meanInterval = (m: Map<string, number[]>): { avgMin: number | null; pairs: number } => {
      let sum = 0;
      let pairs = 0;
      for (const times of m.values()) {
        if (times.length < 2) continue;
        times.sort((a, b) => a - b);
        for (let i = 1; i < times.length; i++) {
          sum += (times[i] - times[i - 1]) / 60000;
          pairs += 1;
        }
      }
      return { avgMin: pairs > 0 ? sum / pairs : null, pairs };
    };
    void failureStartByMachine;
    const mpbf = meanInterval(failureEndByMachine);

    // ---- Availability % = MTBF / (MTBF + MTTR) ----
    const availabilityPercent = reliability.availabilityPercent;

    const downtimeTrend = Array.from(DOWNTIME_BY_MONTH.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, v]) => ({ month, planned: Math.round(v.planned), unplanned: Math.round(v.unplanned), total: Math.round(v.planned + v.unplanned) }));

    const breakdownTrend = Array.from(BREAKDOWN_BY_MONTH.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, count]) => ({ month, count }));

    const mttrTrend = Array.from(MTTR_BY_MONTH.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, v]) => ({ month, mttr: v.n > 0 ? Math.round(v.sum / v.n) : 0 }));

    // ---- PM metrics ----
    // `deleted_at IS NULL` is required here: this is a RAW table query
    // (`dataSource.createQueryBuilder().from(...)`), which bypasses the entity's
    // `@DeleteDateColumn` filter. Without it a schedule moved to the Recycle Bin
    // would keep counting as "PM scheduled" on the maintenance KPI dashboard.
    const pmQb = this.dataSource.createQueryBuilder()
      .from('maintenance_pm_schedules', 's')
      .innerJoin('maintenance_pm_plans', 'p', 'p.id = s.pm_plan_id')
      .innerJoin('machines', 'm', 'm.id = s.machine_id')
      .select('s.status', 'status')
      .addSelect('s.scheduled_date', 'scheduledDate')
      .addSelect('s.completed_at', 'completedAt')
      .where('s.deleted_at IS NULL');
    if (opts.machineId) pmQb.andWhere('s.machine_id = :machineId', { machineId: opts.machineId });
    if (opts.divisionId) pmQb.andWhere('m.division_id = :divisionId', { divisionId: opts.divisionId });
    if (opts.sectionId) pmQb.andWhere('m.section_id = :sectionId', { sectionId: opts.sectionId });
    if (opts.departmentId) pmQb.andWhere('m.department_id = :departmentId', { departmentId: opts.departmentId });
    const pmRows = await pmQb.getRawMany();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let pmScheduled = 0;
    let pmCompletedOnTime = 0;
    let pmOverdue = 0;
    for (const r of pmRows as Array<{ status: string; scheduledDate: Date | string; completedAt: Date | string | null }>) {
      if (r.status === 'SKIPPED') continue;
      pmScheduled += 1;
      const due = new Date(r.scheduledDate);
      if (r.status === 'COMPLETED') {
        const done = r.completedAt ? new Date(r.completedAt) : null;
        const dueEnd = new Date(due);
        dueEnd.setHours(23, 59, 59, 999);
        if (done && done.getTime() <= dueEnd.getTime()) pmCompletedOnTime += 1;
      } else if (due.getTime() < today.getTime()) {
        pmOverdue += 1;
      }
    }
    const pmCompliancePercent = pmScheduled > 0 ? Math.round((pmCompletedOnTime / pmScheduled) * 100) : null;

    // ---- Maintenance cost from job card parts ----
    let maintenanceCost: number | null = null;
    if (cardIds.length) {
      const costQb = this.partRepo
        .createQueryBuilder('p')
        .where('p.jobCardId IN (:...cardIds)', { cardIds })
        .select(`COALESCE(SUM(${partLineTotalSql('p')}), 0)`, 'total');
      const costRow = await costQb.getRawOne<{ total: string }>();
      const total = parseFloat(costRow?.total || '0');
      maintenanceCost = total > 0 ? Math.round(total) : null;
    }

    return {
      mttrMinutes: reliability.mttrMinutes,
      mtbfMinutes: reliability.mtbfMinutes,
      mpbfMinutes: mpbf.avgMin !== null ? Math.round(mpbf.avgMin) : null,
      availabilityPercent,
      averageDowntimeMinutes: downtimeCards > 0 ? Math.round(totalDowntime / downtimeCards) : null,
      totalDowntimeMinutes: downtimeCards > 0 ? Math.round(totalDowntime) : null,
      plannedDowntimeMinutes: plannedDowntime > 0 ? Math.round(plannedDowntime) : null,
      unplannedDowntimeMinutes: unplannedDowntime > 0 ? Math.round(unplannedDowntime) : null,
      activeRepairMinutes: totalActiveRepair > 0 ? Math.round(totalActiveRepair) : null,
      waitingMinutes: totalWaiting > 0 ? Math.round(totalWaiting) : null,
      onHoldMinutes: totalOnHold > 0 ? Math.round(totalOnHold) : null,
      breakdownJobs: breakdownCount,
      completedJobs,
      openJobs,
      overdueJobs: null,
      pmScheduled,
      pmCompletedOnTime,
      pmCompliancePercent,
      pmOverdue,
      maintenanceCost,
      downtimeTrend,
      breakdownTrend,
      mttrTrend,
    };
  }

  async getChartData(
    companyId: string,
    machineId?: string,
    divisionId?: string,
    sectionId?: string,
    departmentId?: string,
    search?: string,
    allowedDivisionIds?: string[],
  ): Promise<any> {
    const f = this.buildDashboardFilterFragment({ machineId, divisionId, sectionId, departmentId, search, allowedDivisionIds });
    const mWhere = (): { sql: string; params: any } => ({ sql: f.sql, params: f.params });

    const typeBreakdown = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select('jc.maintenanceType', 'type')
      .addSelect('COUNT(*)', 'count')
      .where('jc.companyId = :companyId' + mWhere().sql, { ...mWhere().params, companyId })
      .andWhere('jc.isActive = true')
      .andWhere('jc.currentStatus NOT IN (:...done)', { done: FINISHED_JOB_CARD_STATUSES })
      .groupBy('jc.maintenanceType')
      .getRawMany();

    const priorityBreakdown = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select('jc.priority', 'priority')
      .addSelect('COUNT(*)', 'count')
      .where('jc.companyId = :companyId' + mWhere().sql, { ...mWhere().params, companyId })
      .andWhere('jc.isActive = true')
      .andWhere('jc.currentStatus NOT IN (:...done)', { done: FINISHED_JOB_CARD_STATUSES })
      .groupBy('jc.priority')
      .getRawMany();

    const monthlyTrend = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select("TO_CHAR(jc.requestedAt, 'YYYY-MM')", 'month')
      .addSelect('COUNT(*)', 'count')
      .addSelect('SUM(CASE WHEN jc.currentStatus IN (:...closedStatuses) THEN 1 ELSE 0 END)', 'completed')
      .addSelect('SUM(CASE WHEN jc.maintenanceType = :bt THEN 1 ELSE 0 END)', 'breakdowns')
      .where('jc.companyId = :companyId' + mWhere().sql, { ...mWhere().params, companyId })
      .andWhere('jc.isActive = true')
      .andWhere('jc.requestedAt >= NOW() - INTERVAL \'12 months\'')
      .setParameters({ closedStatuses: CLOSED_JOB_CARD_STATUSES, bt: 'BREAKDOWN' })
      .groupBy("TO_CHAR(jc.requestedAt, 'YYYY-MM')")
      .orderBy("TO_CHAR(jc.requestedAt, 'YYYY-MM')", 'ASC')
      .getRawMany();

    const statusBreakdown = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select('jc.currentStatus', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('jc.companyId = :companyId' + mWhere().sql, { ...mWhere().params, companyId })
      .andWhere('jc.isActive = true')
      .groupBy('jc.currentStatus')
      .getRawMany();

    const k = await this.computeKpis({ companyId, machineId, divisionId, sectionId, departmentId, search, allowedDivisionIds });

    return {
      typeBreakdown,
      priorityBreakdown,
      monthlyTrend,
      statusBreakdown,
      avgDowntimeMinutes: k.averageDowntimeMinutes,
      totalDowntimeMinutes: k.totalDowntimeMinutes,
      mttrMinutes: k.mttrMinutes,
      mtbfMinutes: k.mtbfMinutes,
      mpbfMinutes: k.mpbfMinutes,
      availabilityPercent: k.availabilityPercent,
      plannedDowntimeMinutes: k.plannedDowntimeMinutes,
      unplannedDowntimeMinutes: k.unplannedDowntimeMinutes,
      activeRepairMinutes: k.activeRepairMinutes,
      waitingMinutes: k.waitingMinutes,
      onHoldMinutes: k.onHoldMinutes,
      breakdownJobs: k.breakdownJobs,
      completedJobs: k.completedJobs,
      openJobs: k.openJobs,
      overdueJobs: k.overdueJobs,
      pmScheduled: k.pmScheduled,
      pmCompletedOnTime: k.pmCompletedOnTime,
      pmCompliancePercent: k.pmCompliancePercent,
      pmOverdue: k.pmOverdue,
      maintenanceCost: k.maintenanceCost,
      downtimeTrend: k.downtimeTrend,
      breakdownTrend: k.breakdownTrend,
      mttrTrend: k.mttrTrend,
    };
  }

  /**
   * Month-by-month maintenance KPI series (MTTR, MTBF, MTTA, breakdowns, downtime,
   * spare-parts cost, PM compliance, workload) for the last N months plus a
   * linear-trend projection for next month. Everything is derived from real
   * job-card, status-history, parts and PM-schedule records; months with no
   * underlying data are returned as `null` rather than a fabricated zero.
   */
  async getKpiTrends(opts: {
    companyId: string;
    machineId?: string;
    divisionId?: string;
    sectionId?: string;
    departmentId?: string;
    search?: string;
    allowedDivisionIds?: string[];
    months?: number;
  }): Promise<any> {
    const monthsBack = Math.min(24, Math.max(3, Number(opts.months) || 6));
    const f = this.buildDashboardFilterFragment({
      machineId: opts.machineId,
      divisionId: opts.divisionId,
      sectionId: opts.sectionId,
      departmentId: opts.departmentId,
      search: opts.search,
      allowedDivisionIds: opts.allowedDivisionIds,
    });
    const baseParams = { ...f.params, companyId: opts.companyId };

    const mkKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const isOpenOrClosed = (st: string) => st !== JobCardStatus.CANCELLED && st !== JobCardStatus.REJECTED;
    const now = new Date();
    const keys: string[] = [];
    for (let i = monthsBack - 1; i >= 0; i--) keys.push(mkKey(new Date(now.getFullYear(), now.getMonth() - i, 1)));
    const nextKey = mkKey(new Date(now.getFullYear(), now.getMonth() + 1, 1));

    type Bucket = {
      opened: number; breakdowns: number; closed: number;
      repairSum: number; repairN: number; mttaSum: number; mttaN: number;
      planned: number; unplanned: number; cost: number; hasCost: boolean;
      pmScheduled: number; pmOnTime: number; mtbfSum: number; mtbfN: number;
    };
    const blank = (): Bucket => ({
      opened: 0, breakdowns: 0, closed: 0, repairSum: 0, repairN: 0, mttaSum: 0, mttaN: 0,
      planned: 0, unplanned: 0, cost: 0, hasCost: false, pmScheduled: 0, pmOnTime: 0, mtbfSum: 0, mtbfN: 0,
    });
    const buckets = new Map<string, Bucket>(keys.map(k => [k, blank()]));
    const bucketOf = (d: Date | string | null | undefined): Bucket | undefined => (d ? buckets.get(mkKey(new Date(d))) : undefined);

    const cards = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select(['jc.id', 'jc.machineId', 'jc.maintenanceType', 'jc.startedAt', 'jc.completedAt', 'jc.requestedAt', 'jc.closedAt', 'jc.approvedAt', 'jc.downtimeEnd', 'jc.currentStatus'])
      .where('jc.companyId = :companyId AND jc.isActive = true' + f.sql, baseParams)
      .getMany();
    const cardIds = cards.map(c => c.id);
    const failuresWithClose = new Map<string, Array<{ reported: number; closed: number | null }>>();

    const histories = cardIds.length
      ? await this.historyRepo
          .createQueryBuilder('h')
          .select(['h.jobCardId', 'h.toStatus', 'h.changedAt'])
          .where('h.jobCardId IN (:...cardIds)', { cardIds })
          .orderBy('h.changedAt', 'ASC')
          .getMany()
      : [];
    const historyByCard = new Map<string, typeof histories>();
    for (const h of histories) {
      const arr = historyByCard.get(h.jobCardId) || [];
      arr.push(h);
      historyByCard.set(h.jobCardId, arr);
    }

    const PLANNED: MaintenanceType[] = [MaintenanceType.PREVENTIVE, MaintenanceType.INSPECTION];
    const UNPLANNED: MaintenanceType[] = [MaintenanceType.BREAKDOWN, MaintenanceType.EMERGENCY, MaintenanceType.CORRECTIVE];
    const failuresByMachine = new Map<string, number[]>();
    const costByCard = new Map<string, number>();

    if (cardIds.length) {
      const costRows = await this.partRepo
        .createQueryBuilder('p')
        .select('p.jobCardId', 'jobCardId')
        .addSelect(`COALESCE(SUM(${partLineTotalSql('p')}), 0)`, 'total')
        .where('p.jobCardId IN (:...cardIds)', { cardIds })
        .groupBy('p.jobCardId')
        .getRawMany<{ jobCardId: string; total: string }>();
      for (const r of costRows) costByCard.set(r.jobCardId, parseFloat(r.total || '0'));
    }

    for (const card of cards) {
      const ev = historyByCard.get(card.id) || [];
      let active = 0;
      let since: number | null = null;
      for (const h of ev) {
        const ts = new Date(h.changedAt).getTime();
        if (h.toStatus === JobCardStatus.IN_PROGRESS) since = ts;
        else if (since !== null) { active += (ts - since) / 60000; since = null; }
      }

      const opened = bucketOf(card.requestedAt);
      if (opened) {
        opened.opened += 1;
        if (card.maintenanceType === MaintenanceType.BREAKDOWN) opened.breakdowns += 1;
      }
      void active;
      const isFailure = UNPLANNED_MAINTENANCE_TYPES.includes(card.maintenanceType);
      if (isFailure && card.machineId && card.requestedAt && isOpenOrClosed(card.currentStatus)) {
        const arr = failuresWithClose.get(card.machineId) || [];
        arr.push({ reported: new Date(card.requestedAt).getTime(), closed: jobCardClosedAtMs(card as any) });
        failuresWithClose.set(card.machineId, arr);
      }
      if (card.startedAt && card.requestedAt) {
        const wait = (new Date(card.startedAt).getTime() - new Date(card.requestedAt).getTime()) / 60000;
        const b = bucketOf(card.startedAt);
        if (b && wait >= 0) { b.mttaSum += wait; b.mttaN += 1; }
      }
      // Closed per month = CLOSED (legacy APPROVED) by close date; MTTR and
      // downtime run from Reported At to Closed At.
      const closedMs = jobCardClosedAtMs(card as any);
      const down = jobCardDowntimeMinutes(card as any);
      if (closedMs !== null) {
        const b = bucketOf(new Date(closedMs));
        if (b) {
          b.closed += 1;
          if (down !== null) {
            if (isFailure) { b.repairSum += down; b.repairN += 1; }
            if (PLANNED.includes(card.maintenanceType)) b.planned += down;
            else if (UNPLANNED.includes(card.maintenanceType)) b.unplanned += down;
          }
        }
      }
      const cost = costByCard.get(card.id);
      if (cost && cost > 0) {
        const b = bucketOf(closedMs !== null ? new Date(closedMs) : card.requestedAt);
        if (b) { b.cost += cost; b.hasCost = true; }
      }
    }

    void failuresByMachine;
    // MTBF per month: running time from one failure's close to the next failure's report.
    for (const list of failuresWithClose.values()) {
      list.sort((a, b) => a.reported - b.reported);
      for (let i = 1; i < list.length; i++) {
        const backInService = list[i - 1].closed ?? list[i - 1].reported;
        const b = bucketOf(new Date(list[i].reported));
        if (b) { b.mtbfSum += Math.max(0, list[i].reported - backInService) / 60000; b.mtbfN += 1; }
      }
    }

    // PM compliance per scheduled month (raw query -> must filter deleted_at itself).
    const pmQb = this.dataSource.createQueryBuilder()
      .from('maintenance_pm_schedules', 's')
      .innerJoin('maintenance_pm_plans', 'p', 'p.id = s.pm_plan_id')
      .innerJoin('machines', 'm', 'm.id = s.machine_id')
      .select('s.status', 'status')
      .addSelect('s.scheduled_date', 'scheduledDate')
      .addSelect('s.completed_at', 'completedAt')
      .where('s.deleted_at IS NULL');
    if (opts.machineId) pmQb.andWhere('s.machine_id = :machineId', { machineId: opts.machineId });
    if (opts.divisionId) pmQb.andWhere('m.division_id = :divisionId', { divisionId: opts.divisionId });
    if (opts.sectionId) pmQb.andWhere('m.section_id = :sectionId', { sectionId: opts.sectionId });
    if (opts.departmentId) pmQb.andWhere('m.department_id = :departmentId', { departmentId: opts.departmentId });
    const pmRows = await pmQb.getRawMany();
    for (const r of pmRows as Array<{ status: string; scheduledDate: Date | string; completedAt: Date | string | null }>) {
      if (r.status === 'SKIPPED') continue;
      const b = bucketOf(r.scheduledDate);
      if (!b) continue;
      b.pmScheduled += 1;
      if (r.status === 'COMPLETED' && r.completedAt) {
        const dueEnd = new Date(r.scheduledDate);
        dueEnd.setHours(23, 59, 59, 999);
        if (new Date(r.completedAt).getTime() <= dueEnd.getTime()) b.pmOnTime += 1;
      }
    }

    const METRICS = ['opened', 'breakdowns', 'closed', 'mttrMinutes', 'mttaMinutes', 'mtbfMinutes', 'plannedDowntimeMinutes', 'unplannedDowntimeMinutes', 'cost', 'pmCompliancePercent'] as const;
    const toRow = (month: string, b: Bucket) => ({
      month,
      opened: b.opened,
      breakdowns: b.breakdowns,
      closed: b.closed,
      mttrMinutes: b.repairN > 0 ? Math.round(b.repairSum / b.repairN) : null,
      mttaMinutes: b.mttaN > 0 ? Math.round(b.mttaSum / b.mttaN) : null,
      mtbfMinutes: b.mtbfN > 0 ? Math.round(b.mtbfSum / b.mtbfN) : null,
      plannedDowntimeMinutes: Math.round(b.planned),
      unplannedDowntimeMinutes: Math.round(b.unplanned),
      cost: b.hasCost ? Math.round(b.cost) : null,
      pmCompliancePercent: b.pmScheduled > 0 ? Math.round((b.pmOnTime / b.pmScheduled) * 100) : null,
    });
    const rows = keys.map(k => toRow(k, buckets.get(k)!));

    // Next-month projection per metric: recency-weighted average (weights 1,2,3) of the
    // last three months that have data, clamped to the observed range. A plain linear
    // extrapolation over so few, uneven months produced absurd values, so it is not used.
    const project = (metric: typeof METRICS[number]): number | null => {
      const vals: number[] = [];
      rows.forEach((r) => { const v = (r as any)[metric]; if (v !== null && v !== undefined) vals.push(Number(v)); });
      if (vals.length === 0) return null;
      const recent = vals.slice(-3);
      const weights = recent.map((_, i) => i + 1);
      const wSum = weights.reduce((s, w) => s + w, 0);
      let value = recent.reduce((s, v, i) => s + v * weights[i], 0) / wSum;
      value = Math.min(Math.max(value, Math.min(...vals)), Math.max(...vals));
      if (metric === 'pmCompliancePercent') value = Math.min(100, value);
      return Math.round(Math.max(0, value));
    };
    const forecast: Record<string, number | string | null> = { month: nextKey };
    for (const m of METRICS) forecast[m] = project(m);

    return { months: rows, forecast, forecastMethod: 'weighted-moving-average-3m', generatedAt: new Date().toISOString() };
  }

  async getReports(
    companyId: string,
    machineId?: string,
    divisionId?: string,
    sectionId?: string,
    departmentId?: string,
    search?: string,
    allowedDivisionIds?: string[],
  ): Promise<any> {
    const f = this.buildDashboardFilterFragment({ machineId, divisionId, sectionId, departmentId, search, allowedDivisionIds });
    const machineFilter = (): string => f.sql;
    const params = (prev?: any): any => ({ ...f.params, ...(prev || {}) });
    const topProblemMachines = await this.jobCardRepo
      .createQueryBuilder('jc')
      .leftJoin('jc.machine', 'machine')
      .select('machine.id', 'machineId')
      .addSelect('machine.machine_name', 'machineName')
      .addSelect('machine.machine_code', 'machineCode')
      .addSelect('COUNT(*)', 'jobCount')
      .addSelect('SUM(CASE WHEN jc.currentStatus IN (:...closedStatuses) THEN 1 ELSE 0 END)', 'approvedCount')
      .addSelect('SUM(CASE WHEN jc.currentStatus IN (:...closedStatuses) THEN 1 ELSE 0 END)', 'closedCount')
      .addSelect(`ROUND(SUM(${downtimeMinutesSql('jc')}))`, 'totalDowntime')
      .where('jc.companyId = :companyId' + machineFilter(), { ...params({ closedStatuses: CLOSED_JOB_CARD_STATUSES }), companyId })
      .andWhere('jc.isActive = true')
      .groupBy('machine.id')
      .addGroupBy('machine.machine_name')
      .addGroupBy('machine.machine_code')
      .orderBy('"jobCount"', 'DESC')
      .limit(10)
      .getRawMany();

    const downtimeByType = await this.jobCardRepo
      .createQueryBuilder('jc')
      .select('jc.maintenanceType', 'type')
      .addSelect('COUNT(*)', 'count')
      .addSelect(`ROUND(AVG(${downtimeMinutesSql('jc')}))`, 'avgDowntime')
      .addSelect(`ROUND(SUM(${downtimeMinutesSql('jc')}))`, 'totalDowntime')
      .where('jc.companyId = :companyId' + machineFilter(), { ...params(), companyId })
      .andWhere('jc.isActive = true')
      .andWhere(`${downtimeMinutesSql('jc')} IS NOT NULL`)
      .groupBy('jc.maintenanceType')
      .getRawMany();

    const mtbfByMachine = await this.jobCardRepo
      .createQueryBuilder('jc')
      .leftJoin('jc.machine', 'machine')
      .select('machine.id', 'machineId')
      .addSelect('machine.machine_name', 'machineName')
      .addSelect('COUNT(*)', 'totalJobs')
      .where('jc.companyId = :companyId' + machineFilter(), { ...params(), companyId })
      .andWhere('jc.isActive = true')
      .andWhere('jc.currentStatus IN (:...closedStatuses)')
      .setParameters({ ...f.params, companyId, closedStatuses: CLOSED_JOB_CARD_STATUSES })
      .groupBy('machine.id')
      .addGroupBy('machine.machine_name')
      .having('COUNT(*) > 1')
      .getRawMany();

    const costByMachine = await this.jobCardRepo
      .createQueryBuilder('jc')
      .innerJoin('jc.machine', 'machine')
      .innerJoin('jc.parts', 'p')
      .select('machine.id', 'machineId')
      .addSelect('machine.machine_name', 'machineName')
      .addSelect('machine.machine_code', 'machineCode')
      .addSelect('COUNT(DISTINCT jc.id)::int', 'jobCount')
      .addSelect(`SUM(${partLineTotalSql('p')})::float8`, 'partsCost')
      .where('jc.companyId = :companyId' + machineFilter(), { ...params(), companyId })
      .andWhere('jc.isActive = true')
      .groupBy('machine.id')
      .addGroupBy('machine.machine_name')
      .addGroupBy('machine.machine_code')
      .having(`SUM(${partLineTotalSql('p')}) > 0`)
      .orderBy('"partsCost"', 'DESC')
      .getRawMany();

    return { topProblemMachines, downtimeByType, mtbfByMachine, costByMachine };
  }

  private buildDashboardSearchClause(search: string, params: Record<string, unknown>): string {
    params.search = `%${search}%`;
    return `(jc.jobCardNo ILIKE :search OR jc.complaint ILIKE :search OR EXISTS (SELECT 1 FROM machines m WHERE m.id = jc.machineId AND (m.machine_code ILIKE :search OR m.machine_number ILIKE :search OR m.machine_name ILIKE :search OR m.machine_id ILIKE :search)) OR EXISTS (SELECT 1 FROM maintenance_job_card_technicians t2 LEFT JOIN erp_users u2 ON u2.id = t2.technician_user_id WHERE t2.job_card_id = jc.id AND (u2.display_name ILIKE :search OR u2.first_name ILIKE :search OR u2.last_name ILIKE :search OR u2.email ILIKE :search)))`;
  }

  private buildDashboardFilterFragment(opts: {
    machineId?: string;
    divisionId?: string;
    sectionId?: string;
    departmentId?: string;
    search?: string;
    allowedDivisionIds?: string[];
  }): { sql: string; params: Record<string, unknown> } {
    const clauses: string[] = [];
    const params: Record<string, unknown> = {};

    if (opts.allowedDivisionIds && opts.allowedDivisionIds.length > 0) {
      clauses.push('(jc.divisionId IN (:...allowedDivisionIds) OR EXISTS (SELECT 1 FROM machines m WHERE m.id = jc.machineId AND m.division_id IN (:...allowedDivisionIds)))');
      params.allowedDivisionIds = opts.allowedDivisionIds;
    } else if (opts.allowedDivisionIds && opts.allowedDivisionIds.length === 0) {
      clauses.push('1 = 0');
    }

    if (opts.machineId) {
      clauses.push('jc.machineId = :machineId');
      params.machineId = opts.machineId;
    }
    if (opts.divisionId) {
      clauses.push('(jc.divisionId = :divisionId OR EXISTS (SELECT 1 FROM machines m WHERE m.id = jc.machineId AND m.division_id = :divisionId))');
      params.divisionId = opts.divisionId;
    }
    if (opts.sectionId) {
      clauses.push('(jc.sectionId = :sectionId OR EXISTS (SELECT 1 FROM machines m WHERE m.id = jc.machineId AND m.section_id = :sectionId))');
      params.sectionId = opts.sectionId;
    }
    if (opts.departmentId) {
      clauses.push('jc.assignedDepartmentId = :departmentId');
      params.departmentId = opts.departmentId;
    }
    if (opts.search) {
      clauses.push(this.buildDashboardSearchClause(opts.search, params));
    }
    const sql = clauses.length ? ` AND ${clauses.join(' AND ')}` : '';
    return { sql, params };
  }

  private applyDashboardFilters(
    qb: import('typeorm').SelectQueryBuilder<any>,
    opts: {
      machineId?: string;
      divisionId?: string;
      sectionId?: string;
      departmentId?: string;
      search?: string;
      allowedDivisionIds?: string[];
    },
  ): void {
    const f = this.buildDashboardFilterFragment(opts);
    if (f.sql) {
      qb.andWhere(f.sql.replace(/^ AND /, ''), f.params);
    }
  }

  private validateTransition(current: JobCardStatus, target: JobCardStatus): void {
    const allowed = VALID_TRANSITIONS[current];
    if (!allowed || !allowed.includes(target)) {
      throw new BadRequestException(`Cannot transition from '${current}' to '${target}'`);
    }
  }

  /**
   * The Work Completed / Closed time to store. The entered time is kept as is
   * (on or after the start time); without one, a card whose work is already
   * finished keeps its recorded completion time instead of taking the current time.
   */
  private resolveClosedAt(jobCard: MaintenanceJobCard, raw?: string): Date {
    const recorded = jobCard.downtimeEnd ?? jobCard.completedAt;
    if (!raw && recorded && isWorkFinished(jobCard.currentStatus)) return new Date(recorded);
    return this.parseActionTimestamp(
      raw,
      'Work Completed / Closed Date & Time',
      jobCard.startedAt ?? jobCard.requestedAt ?? jobCard.createdAt,
      jobCard.startedAt ? 'Work Started Date & Time' : 'Breakdown / Start Time',
    );
  }

  private parseActionTimestamp(
    raw: string | undefined,
    fieldLabel: string,
    minDate?: Date | string | null,
    minLabel?: string,
  ): Date {
    const min = minDate ? new Date(minDate) : null;
    const validMin = min && !Number.isNaN(min.getTime()) ? min : null;
    if (!raw || !String(raw).trim()) {
      // The previous step may have been logged slightly ahead of the server clock.
      const now = new Date();
      return validMin && validMin.getTime() > now.getTime() ? validMin : now;
    }
    const parsed = parsePktDateTime(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`Invalid ${fieldLabel}`);
    }
    if (toWholeMinute(parsed) > toWholeMinute(new Date()) + ACTION_TIME_FUTURE_TOLERANCE_MINUTES) {
      throw new BadRequestException(
        `${fieldLabel} (${formatActionTime(parsed)}) cannot be more than ${ACTION_TIME_FUTURE_TOLERANCE_MINUTES} minutes ahead of the current time.`,
      );
    }
    if (validMin) {
      if (toWholeMinute(parsed) < toWholeMinute(validMin)) {
        throw new BadRequestException(
          `${fieldLabel} (${formatActionTime(parsed)}) cannot be earlier than ${minLabel || 'the previous step'} (${formatActionTime(validMin)}).`,
        );
      }
      // Same minute: keep the stored order exact down to the second.
      if (parsed.getTime() < validMin.getTime()) return validMin;
    }
    return parsed;
  }

  private async recordHistory(
    jobCardId: string,
    fromStatus: string | null,
    toStatus: string,
    changedBy: string,
    remarks?: string,
    changedAt?: Date,
  ): Promise<void> {
    const history = this.historyRepo.create({
      jobCardId,
      fromStatus,
      toStatus,
      changedBy,
      ...(changedAt ? { changedAt } : {}),
      remarks: remarks || null,
    });
    await this.historyRepo.save(history);
  }

  private async generateJobCardNo(_companyId: string): Promise<string> {
    const date = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date()).replace(/-/g, '');
    const prefix = `JC-${date}-`;

    // Continue the monthly sequence across legacy YYYYMM and new YYYYMMDD numbers.
    const last = await this.jobCardRepo
      .createQueryBuilder('jc')
      .withDeleted()
      .select("MAX(CAST(split_part(jc.jobCardNo, '-', 3) AS numeric))", 'lastSeq')
      .where('jc.jobCardNo ~ :pattern', { pattern: `^JC-${date.slice(0, 6)}([0-9]{2})?-[0-9]+$` })
      .getRawOne<{ lastSeq: string | null }>();
    const seq = Number(last?.lastSeq ?? 0) + 1;

    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = `${prefix}${(seq + attempt).toString().padStart(4, '0')}`;
      const exists = await this.jobCardRepo
        .createQueryBuilder('jc')
        .withDeleted()
        .where('jc.jobCardNo = :candidate', { candidate })
        .getCount();
      if (exists === 0) {
        return candidate;
      }
    }

    return `${prefix}${Date.now().toString().slice(-6)}`;
  }

  private async logActivity(userId: string, action: string, targetId: string, targetName: string): Promise<void> {
    try {
      await this.activityLog.log({
        action,
        targetType: 'maintenance_job_cards',
        targetId,
        targetName,
        actorUserId: userId,
        details: `Job Card: ${targetName}`,
      });
    } catch {
      // Activity logging is best-effort
    }
  }

  /**
   * Emit a maintenance job card notification event (created/started/closed/
   * submitted/verified/rejected/approved). Uses real record data; never throws
   * into the business flow. actorAuthUserId is the authenticated user id.
   */
  private async emitJobCardEvent(eventCode: string, id: string, actorAuthUserId?: string): Promise<void> {
    try {
      const card = await this.findOne(id);
      const context: Record<string, any> = {
        jobCardNumber: card.jobCardNo,
        title: card.complaint,
        machineCode: card.machine?.machineCode ?? card.machine?.machineNumber ?? '',
        machineName: card.machine?.name ?? card.machine?.machineNumber ?? '',
        department: card.assignedDepartment?.name ?? card.machine?.department?.name ?? '',
        priority: card.priority,
        status: card.currentStatus,
        createdByName: card.requestedByUser?.displayName ?? '',
        companyName: card.company?.legalName ?? card.company?.tradeName ?? '',
        link: `/master-data/maintenance/job-cards/${card.id}`,
      };
      await this.notificationEngine.emit({
        eventCode,
        companyId: card.companyId,
        title: `New Maintenance Job Card`,
        message: `Job Card ${card.jobCardNo} has been created for machine ${card.machine?.machineCode || ''}.`,
        entityType: 'job_card',
        entityId: card.id,
        actorAuthUserId,
        context,
      });
    } catch (error) {
      this.logger.warn(`Notification emit skipped for ${eventCode} ${id}: ${(error as Error).message}`);
    }
  }
}
