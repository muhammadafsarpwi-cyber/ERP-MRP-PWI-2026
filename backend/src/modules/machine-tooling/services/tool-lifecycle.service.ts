import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, IsNull, Repository } from 'typeorm';
import {
  ComponentChange,
  MountingSessionRecord,
  TOOL_DISPOSITION_TYPES,
  ToolLifecycleStatus,
} from '../entities/component-change.entity';
import { ComponentType, MachineComponent } from '../entities/machine-component.entity';
import { MachineComponentItem } from '../entities/machine-component-item.entity';
import { Machine } from '../../production/entities/machine.entity';
import { Item } from '../../item/entities/item.entity';
import { Uom } from '../../item/entities/uom.entity';
import { MaintenanceJobCard } from '../../maintenance/entities/maintenance-job-card.entity';
import { MaterialIssue } from '../../store/entities/material-issue.entity';
import {
  InstallToolDto,
  RemoveToolDto,
  UpdateDispositionDto,
  CreateComponentItemDto,
  UpdateComponentItemDto,
  ToolChangeoverDto,
  RemountToolDto,
} from '../dto';
import { componentSupportsMachine, normalizeComponentType, numOrNull } from './machine-component.service';
import {
  computeChangeCumulativeLife,
  fetchComponentLifeSpecs,
  fetchLiveMachineCounters,
  resolveComponentLifeSpec,
} from './tool-life-calc.helper';
import { ensureSlotScopedActiveRunIndex, ensureToolRunSlotSchema } from './tool-run-schema';
import {
  ComponentLifeUnit,
  componentLifeAlarm,
  convertProductionToLifeUnit,
  normalizeLifeUnit,
  usedInLifeUnit,
} from './component-life-alarm.util';
import { ensureComponentLifePmSchema } from '../../maintenance/services/maintenance-store-link.schema';
import { classifyComponentType, isGeneralAllocation, isSinToolingItem } from './component-type-classifier';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { AdminAuditActor } from '../../../common/utils/admin-override.util';
import { expandToolSlots, localDateKey, sinReturns, slotKey } from '../../store/services/store-posting.util';

// Only these labels describe the first/default position. Unit 2 and named
// positions remain independent even when they share the same store item.
const equivalentSlots = (label?: string | null) => {
  const first = ['', 'COMPLETE SET', 'UNIT 1'];
  const key = slotKey(label);
  return first.includes(key) ? first : [key];
};
const slotPredicate = "UPPER(BTRIM(COALESCE(cc.slot_label, ''))) IN (:...slots)";

function issuePositions(label: string | null | undefined, quantity: number): Array<string | null> {
  // Keep the legacy Unit 1, Unit 2 fallback only for unlabelled issues.
  if (!label?.trim()) return expandToolSlots(null, quantity);
  const positions = label.split(',').map(value => value.trim());
  if (positions.some(value => !value) || positions.length !== quantity) {
    throw new BadRequestException('Select one distinct machine position per issued piece.');
  }
  if (positions.join(', ').length > 60) {
    throw new BadRequestException('Keep the combined position labels within 60 characters.');
  }
  if (positions.length > 1 && positions.some(value => slotKey(value) === 'COMPLETE SET')) {
    throw new BadRequestException('Select Complete Set alone or choose individual positions.');
  }
  return positions;
}
const previousDay = (day: string) => new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
const endBeforeIssue = (day: string) => new Date(Date.parse(day + 'T00:00:00+05:00') - 1);
const pktDay = (date: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Karachi' }).format(date);

/** Who is acting on a tool run (built only from the authenticated request). */
export interface ToolRunActorContext {
  userId?: string | null;
  isAdmin?: boolean;
  actor?: AdminAuditActor;
}

/** Minimum length of the mandatory reason for an Administrator tool-run override. */
export const TOOL_RUN_ADMIN_REASON_MIN = 5;

export interface AdminEditToolRunInput {
  slotLabel?: string | null;
  issuedDate?: string | null;
  runNumber?: number | null;
  remarks?: string | null;
}

/**
 * TASK26 — Machine Tool & Component LIFECYCLE engine.
 *
 * The lifecycle is stored in `component_changes` (TASK25 extension):
 *   - install   → creates an OPEN change (closed_at IS NULL); a partial unique
 *                 index makes at most ONE active tool per company+component.
 *   - remove    → closes the open change, computes the automatic production
 *                 life = counterBefore − counterAfter (negative → rejected).
 *   - dispose   → records where the removed tool went (return/rework/scrap/...).
 *   - link-issue→ points the change at an existing POSTED material_issues row
 *                 (the store ledger already moved the stock — nothing is
 *                 duplicated).
 *
 * The machine counter is DERIVED from real `production_entries.actual_quantity`
 * (dated variant of the TASK25 SUM); the ERP has no native machine counter.
 */
@Injectable()
export class ToolLifecycleService implements OnModuleInit {
  private readonly logger = new Logger(ToolLifecycleService.name);

  constructor(
    @InjectRepository(ComponentChange)
    private readonly changeRepo: Repository<ComponentChange>,
    @InjectRepository(MachineComponent)
    private readonly componentRepo: Repository<MachineComponent>,
    @InjectRepository(MachineComponentItem)
    private readonly componentItemRepo: Repository<MachineComponentItem>,
    @InjectRepository(Machine)
    private readonly machineRepo: Repository<Machine>,
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(Uom)
    private readonly uomRepo: Repository<Uom>,
    @InjectRepository(MaintenanceJobCard)
    private readonly jobCardRepo: Repository<MaintenanceJobCard>,
    @InjectRepository(MaterialIssue)
    private readonly materialIssueRepo: Repository<MaterialIssue>,
  ) {}

  async onModuleInit() {
    try {
      // H2: machine + slot on SIN lines, run numbers and one open run per machine + component + slot.
      await ensureToolRunSlotSchema(this.changeRepo.manager);
      await ensureComponentLifePmSchema(this.changeRepo.manager as any);
    } catch (err: any) {
      this.logger.warn(`Tool run slot schema verification skipped: ${err?.message || err}`);
    }
    try {
      const colRows = await this.changeRepo.manager.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'component_changes' AND column_name IN ('lifecycle_status', 'accumulated_life_before_current_session', 'mounting_sessions', 'last_operator_name', 'last_shift_incharge_name')`,
      );
      if ((colRows?.length || 0) < 5) {
        await this.changeRepo.manager.query(`
          ALTER TABLE component_changes
            ADD COLUMN IF NOT EXISTS lifecycle_status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
            ADD COLUMN IF NOT EXISTS accumulated_life_before_current_session NUMERIC(19,4) NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS mounting_sessions JSONB NOT NULL DEFAULT '[]'::jsonb,
            ADD COLUMN IF NOT EXISTS last_operator_name VARCHAR(150),
            ADD COLUMN IF NOT EXISTS last_shift_incharge_name VARCHAR(150)
        `);
        await this.changeRepo.manager.query(`
          UPDATE component_changes
             SET lifecycle_status = 'CLOSED'
           WHERE lifecycle_status = 'ACTIVE' AND closed_at IS NOT NULL
        `);
      }
      this.logger.log('Verified component_changes lifecycle changeover & standby schema.');
      // M8: no bulk tool-run recalculation at boot. Live totals are computed on read
      // and refreshed by production entries; a full recalculation is available on
      // demand (POST machine-tooling/recalculate-life).
    } catch (err: any) {
      this.logger.warn(`Tool lifecycle schema verification skipped: ${err?.message || err}`);
    }
  }

  // ─── Derived counter ───────────────────────────────────────────────────────

  /**
   * Dated machine production counter = SUM(actual_quantity) of real production
   * entries up to (and including) `date`. This is the automatic, non-fabricated
   * basis for production life:
   *     life = deriveCounterAt(removalDate) − deriveCounterAt(installDate)
   */
  async deriveCounterAt(companyId: string, machineId: string, date: string): Promise<number> {
    const machine = await this.machineRepo.findOne({ where: { id: machineId, companyId } });
    if (!machine || !machine.isActive) {
      throw new NotFoundException(`Machine '${machineId}' not found in this company`);
    }
    const rows = await this.changeRepo.manager.query(
      `SELECT COALESCE(SUM(actual_quantity), 0)::numeric(19,4) AS counter_value
         FROM production_entries
        WHERE company_id = $1 AND machine_id = $2 AND is_active = TRUE AND deleted_at IS NULL AND entry_date <= $3`,
      [companyId, machineId, date],
    );
    return numOrNull(rows[0]?.counter_value) ?? 0;
  }

  /** Current (all-time) derived counter — matches TASK25's documented contract. */
  async currentCounter(companyId: string, machineId: string): Promise<number> {
    const machine = await this.machineRepo.findOne({ where: { id: machineId, companyId } });
    if (!machine || !machine.isActive) {
      throw new NotFoundException(`Machine '${machineId}' not found in this company`);
    }
    const rows = await this.changeRepo.manager.query(
      `SELECT COALESCE(SUM(actual_quantity), 0)::numeric(19,4) AS counter_value
         FROM production_entries
        WHERE company_id = $1 AND machine_id = $2 AND is_active = TRUE AND deleted_at IS NULL`,
      [companyId, machineId],
    );
    return numOrNull(rows[0]?.counter_value) ?? 0;
  }

  // ─── Closed-Loop Automation: Store Material Issue → Active Tools ───────────

  private async counterAtWith(manager: EntityManager, companyId: string, machineId: string, date: string): Promise<number> {
    const rows = await manager.query(
      `SELECT COALESCE(SUM(actual_quantity), 0)::numeric(19,4) AS counter_value
         FROM production_entries
        WHERE company_id = $1 AND machine_id = $2 AND is_active = TRUE AND deleted_at IS NULL AND entry_date <= $3`,
      [companyId, machineId, date],
    );
    return numOrNull(rows?.[0]?.counter_value) ?? 0;
  }

  /** Legacy header text "Machine: SPK-01 — Spoke Machine SPK-01" -> "SPK-01". */
  static parseMachineCodeFromReference(referenceDocument?: string | null): string | null {
    const refDoc = String(referenceDocument || '').trim();
    if (!refDoc || !/^Machine:\s*/i.test(refDoc)) return null;
    const raw = refDoc.replace(/^Machine:\s*/i, '').trim();
    const code = raw.split(/\s+[—–-]\s+/)[0]?.trim() || raw;
    return code || null;
  }

  /**
   * H2 - Automated "Issue -> Close Previous Run -> Start Next Run" workflow.
   *
   * Runs INSIDE the Store Issue Note posting transaction when `manager` is
   * given, so stock, GL and tool runs commit or roll back together. For every
   * line mounted on a machine (line.machineId, or the legacy "Machine: CODE"
   * header text) and every position / slot it occupies (split per unit when
   * qty > 1), it:
   *   1. locks the machine row (serialises concurrent issues to one machine),
   *   2. closes the open run on that machine + component + slot with its final
   *      lifetime production, and
   *   3. starts the next run, numbered MAX(run_number) + 1 for that slot.
   * A partial unique index allows only one open run per machine + component + slot.
   */
  async handlePostedMaterialIssue(params: {
    companyId: string;
    issueId: string;
    issueNumber: string;
    issueDate: string;
    referenceDocument?: string | null;
    lines: Array<{
      lineId?: string | null;
      itemId: string;
      quantity: number;
      oldReturnedScrapQty?: number | null;
      oldReturnedHoldingQty?: number | null;
      oldReturnedQty?: number | null;
      oldItemReturnedQty?: number;
      /** SCRAP (default) or HOLDING (reusable, stocked back into the store). */
      oldItemReturnCondition?: 'SCRAP' | 'HOLDING' | null;
      unitCost?: number | null;
      totalCost?: number | null;
      uomId?: string | null;
      remarks?: string | null;
      machineId?: string | null;
      slotLabel?: string | null;
    }>;
    userId?: string;
    manager?: EntityManager;
  }): Promise<{
    closedCount: number;
    startedCount: number;
    machineCode: string | null;
    runs: Array<{ machineId: string; itemId: string; slotLabel: string | null; runNumber: number; closedRunNumber: number | null }>;
  }> {
    const { companyId, issueId, issueNumber, issueDate, referenceDocument, lines, userId } = params;
    const em: EntityManager = params.manager ?? this.changeRepo.manager;
    const changeRepo = em.getRepository(ComponentChange);
    const componentRepo = em.getRepository(MachineComponent);
    const machineRepo = em.getRepository(Machine);
    const itemRepo = em.getRepository(Item);

    const result = { closedCount: 0, startedCount: 0, machineCode: null as string | null, runs: [] as Array<{ machineId: string; itemId: string; slotLabel: string | null; runNumber: number; closedRunNumber: number | null }> };

    if (isGeneralAllocation(referenceDocument)) return result;

    // Legacy fallback: SINs that only carry "Machine: CODE" in the header text.
    let headerMachineId: string | null = null;
    const headerCode = ToolLifecycleService.parseMachineCodeFromReference(referenceDocument);
    if (headerCode && (lines || []).some((l) => !l.machineId)) {
      const found = await machineRepo
        .createQueryBuilder('m')
        .where('m.companyId = :companyId', { companyId })
        .andWhere('m.isActive = true')
        .andWhere('(LOWER(m.machineCode) = LOWER(:code) OR LOWER(m.machineNumber) = LOWER(:code))', { code: headerCode })
        .getOne();
      if (found) headerMachineId = found.id;
      else this.logger.warn(`Material Issue ${issueNumber}: machine '${headerCode}' not found for tool tracking.`);
    }

    const candidates = (lines || []).filter(line => (line.machineId || headerMachineId)
      && line.machineId !== 'OTHER_GENERAL' && line.itemId && Number(line.quantity) > 0);
    if (!candidates.length) return result;
    const items = await itemRepo.find({
      where: { companyId, id: In([...new Set(candidates.map(line => line.itemId))]) },
      relations: ['category', 'itemTypeRef'],
    });
    const eligible = new Map(items.filter(item => isSinToolingItem(
      item.itemType, item.itemTypeRef?.code, item.itemTypeRef?.name, item.category?.categoryCode, item.category?.name,
    )).map(item => [item.id, item]));
    const byMachine = new Map<string, typeof lines>();
    for (const line of candidates) {
      const machineId = line.machineId || headerMachineId;
      if (!machineId || !eligible.has(line.itemId)) continue;
      if (!byMachine.has(machineId)) byMachine.set(machineId, []);
      byMachine.get(machineId)!.push(line);
    }
    if (byMachine.size === 0) return result;
    if (await ensureSlotScopedActiveRunIndex(em)) {
      this.logger.warn('Replaced legacy uq_component_changes_single_active with the per-slot active run index.');
    }

    const normalizedDate = String(issueDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const nowTime = new Date().toTimeString().slice(0, 5);

    for (const [machineId, machineLines] of byMachine) {
      // 1. Row lock on the machine: two SINs to the same machine wait for each other,
      //    so Run #1 -> #2 -> #3 can never collide or duplicate.
      const machine = await machineRepo
        .createQueryBuilder('m')
        .setLock('pessimistic_write')
        .where('m.id = :machineId AND m.companyId = :companyId', { machineId, companyId })
        .getOne();
      if (!machine || !machine.isActive) {
        throw new BadRequestException(`Machine for Store Issue Note ${issueNumber} was not found or is inactive.`);
      }
      result.machineCode = result.machineCode || machine.machineCode;
      const currentCounter = await this.counterAtWith(em, companyId, machine.id, previousDay(normalizedDate));

      const occupied = new Set<string>();
      for (const line of machineLines) {
        const item = eligible.get(line.itemId);
        if (!item) continue;
        const slots = issuePositions(line.slotLabel, Number(line.quantity));
        const returned = sinReturns(line);
        if (slots.length > 1 && (!Number.isInteger(returned.oldReturnedScrapQty) ||
            !Number.isInteger(returned.oldReturnedHoldingQty))) {
          throw new BadRequestException('Use whole Scrap and Holding quantities for individual machine positions.');
        }
        for (const slot of slots) {
          const key = item.id + '/' + equivalentSlots(slot)[0];
          if (occupied.has(key)) {
            throw new BadRequestException(`Duplicate position ${slot || 'Complete Set'} for ${item.itemCode} on ${machine.machineCode}.`);
          }
          occupied.add(key);
        }
        const component = await this.ensureComponentForIssue(componentRepo, companyId, machine, item, line.uomId, issueNumber, userId);
        // Split the SIN total once. The legacy unitCost is already per piece.
        const perPosition = line.totalCost && slots.length === Number(line.quantity)
          ? Number((line.totalCost / slots.length).toFixed(4)) : line.unitCost ?? null;
        const snapUnitCost = await this.resolveToolSnapshotCost(companyId, item.id, component, perPosition);

        for (const [slotIndex, slot] of slots.entries()) {
          // Use SIN position order even when a slot has no prior active run.
          const hasOldReturn = slotIndex < returned.oldItemReturnedQty;
          const oldReturnHolding = hasOldReturn && slotIndex >= returned.oldReturnedScrapQty;
          const position = { companyId, machineId: machine.id, componentId: component.id,
            itemId: item.id, slots: equivalentSlots(slot) };
          const sameItem = `cc.company_id = :companyId AND cc.machine_id = :machineId
            AND (cc.component_id = :componentId OR cc.component_id IN
              (SELECT mc.id FROM machine_components mc WHERE mc.company_id = :companyId AND mc.item_id = :itemId))
            AND cc.is_active = true AND ${slotPredicate}`;
          const prior = await changeRepo
            .createQueryBuilder('cc')
            .setLock('pessimistic_write')
            .where(sameItem, position)
            .andWhere("cc.closed_at IS NULL AND cc.lifecycle_status = 'ACTIVE'")
            .orderBy('cc.change_date', 'ASC').addOrderBy('cc.changed_at', 'ASC')
            .getMany();
          const previousActive = prior[prior.length - 1];
          if (previousActive && previousActive.changeDate > normalizedDate) {
            throw new BadRequestException(`A later run already exists for ${item.itemCode} on ${machine.machineCode}.`);
          }

          let closedRunNumber: number | null = null;
          for (const [index, run] of prior.entries()) {
            const nextDate = prior[index + 1]?.changeDate ?? normalizedDate;
            const closingCounter = nextDate === normalizedDate ? currentCounter
              : await this.counterAtWith(em, companyId, machine.id, previousDay(nextDate));
            if (run.storeIssueId && (run.mountingSessions?.length ?? 0) <= 1) {
              run.productionCounterAfter = String(await this.counterAtWith(em, companyId, machine.id, previousDay(run.changeDate)));
            }
            this.closeRunForReplacement(run, {
              machineCode: machine.machineCode,
              closingCounter,
              closedAt: endBeforeIssue(nextDate),
              issueNumber,
              hasOldReturn,
              oldReturnHolding,
              userId,
            });
            await changeRepo.save(run);
            closedRunNumber = run.runNumber ?? null;
            result.closedCount++;
          }

          // 3. Next run number for this machine + component + slot.
          const maxRow = await changeRepo
            .createQueryBuilder('cc')
            .select('COALESCE(MAX(cc.run_number), 0)', 'maxRun')
            .addSelect('COUNT(*)', 'cnt')
            .where(sameItem, position)
            .getRawOne();
          const runNumber = Math.max(Number(maxRow?.maxRun || 0), Number(maxRow?.cnt || 0)) + 1;
          const codeParts = [item.itemCode, slot, `Run #${runNumber}`].filter(Boolean);
          const newToolCode = codeParts.join(' · ').slice(0, 120);
          const initialSession: MountingSessionRecord = {
            sessionNo: 1,
            machineId: machine.id,
            machineCode: machine.machineCode,
            mountedAt: `${normalizedDate}T${nowTime}:00`,
            unmountedAt: null,
            startCounter: currentCounter,
            endCounter: null,
            sessionProduction: 0,
            action: 'MOUNTED',
            reason: `Issued via ${issueNumber}`,
          };
          const nextRun = changeRepo.create({
            companyId,
            machineId: machine.id,
            componentId: component.id,
            jobCardId: null,
            storeIssueId: issueId,
            storeIssueLineId: line.lineId || null,
            slotLabel: slot,
            runNumber,
            oldToolCode: previousActive?.newToolCode ?? null,
            newToolCode,
            newToolDescription: item.name || item.itemCode,
            changeDate: normalizedDate,
            changeTime: nowTime,
            productionCounterBefore: null,
            productionCounterAfter: String(currentCounter),
            productionSincePrevious: '0',
            accumulatedLifeBeforeCurrentSession: '0',
            lifecycleStatus: ToolLifecycleStatus.ACTIVE,
            mountingSessions: [initialSession],
            reason: `Issued via ${issueNumber}`,
            conditionStatus: 'NEW',
            remarks: line.remarks?.trim() || `Auto-started from Store Issue Note ${issueNumber}`,
            dispositionType: null,
            dispositionNote: null,
            unitCost: snapUnitCost > 0 ? String(snapUnitCost) : null,
            closedAt: null,
            changedAt: new Date(),
            changedBy: userId ?? null,
            createdBy: userId ?? null,
            updatedBy: userId ?? null,
          });
          nextRun.isActive = true;
          await changeRepo.save(nextRun);
          result.startedCount++;
          result.runs.push({ machineId: machine.id, itemId: item.id, slotLabel: slot, runNumber, closedRunNumber });
        }
      }
    }

    return result;
  }

  /** Close an open run because the next issue replaced it, freezing its lifetime production. */
  private closeRunForReplacement(
    run: ComponentChange,
    opts: {
      machineCode: string;
      closingCounter: number;
      issueNumber: string;
      hasOldReturn: boolean;
      /** The returned old part went back to store as reusable (Holding), not to scrap. */
      oldReturnHolding?: boolean;
      userId?: string;
      closeReason?: string;
      closedAt?: Date;
    },
  ): void {
    const installCounter = numOrNull(run.productionCounterAfter) ?? 0;
    const closingCounter = Math.max(installCounter, opts.closingCounter);
    const sessionProd = Number(Math.max(0, closingCounter - installCounter).toFixed(4));
    const priorAccumulated = numOrNull(run.accumulatedLifeBeforeCurrentSession) ?? 0;
    const totalAccumulated = Number((priorAccumulated + sessionProd).toFixed(4));
    const sessions = Array.isArray(run.mountingSessions) ? [...run.mountingSessions] : [];
    const closeReason =
      opts.closeReason ||
      (opts.hasOldReturn
        ? opts.oldReturnHolding
          ? `Replaced by new issue ${opts.issueNumber} (Old Returned to Holding, reusable)`
          : `Replaced by new issue ${opts.issueNumber} (Old Returned Scrap)`
        : `Replaced by new issue ${opts.issueNumber}`);
    const closedAtIso = (opts.closedAt ?? new Date()).toISOString();

    if (sessions.length > 0 && !sessions[sessions.length - 1].unmountedAt) {
      sessions[sessions.length - 1] = {
        ...sessions[sessions.length - 1],
        startCounter: installCounter,
        unmountedAt: closedAtIso,
        endCounter: closingCounter,
        sessionProduction: sessionProd,
        action: 'CLOSED',
        reason: closeReason,
      };
    } else {
      sessions.push({
        sessionNo: sessions.length + 1,
        machineId: run.machineId,
        machineCode: opts.machineCode,
        mountedAt: run.changeDate,
        unmountedAt: closedAtIso,
        startCounter: installCounter,
        endCounter: closingCounter,
        sessionProduction: sessionProd,
        action: 'CLOSED',
        reason: closeReason,
      });
    }

    run.productionCounterBefore = String(closingCounter);
    run.accumulatedLifeBeforeCurrentSession = String(totalAccumulated);
    run.productionSincePrevious = String(totalAccumulated);
    run.mountingSessions = sessions;
    run.lifecycleStatus = ToolLifecycleStatus.CLOSED;
    run.closedAt = new Date(closedAtIso);
    run.conditionStatus = opts.hasOldReturn ? 'USED' : run.conditionStatus || 'USED';
    if (opts.issueNumber) {
      run.dispositionType = opts.oldReturnHolding ? 'RETURN_TO_STORE' : 'SCRAPPED';
      run.dispositionNote = opts.oldReturnHolding ? 'Holding (Reusable)' : 'Scrapped / Replaced';
    } else {
      run.dispositionType = run.dispositionType || 'RETURN_TO_STORE';
    }
    run.reason = closeReason;
    run.updatedBy = opts.userId ?? null;
  }

  /** Find (or auto-register) the machine component for a Store Item and attach the machine to it. */
  private async ensureComponentForIssue(
    componentRepo: Repository<MachineComponent>,
    companyId: string,
    machine: Machine,
    item: Item,
    uomId: string | null | undefined,
    issueNumber: string,
    userId?: string,
  ): Promise<MachineComponent> {
    let component = await componentRepo.findOne({ where: { companyId, itemId: item.id, isActive: true } });
    if (!component) {
      component = await componentRepo.findOne({ where: { companyId, componentCode: item.itemCode, isActive: true } });
    }
    if (component) {
      const existingIds =
        Array.isArray(component.machineIds) && component.machineIds.length > 0
          ? [...component.machineIds]
          : component.machineId
            ? [component.machineId]
            : [];
      if (!existingIds.includes(machine.id)) {
        existingIds.push(machine.id);
        component.machineIds = existingIds;
        component = await componentRepo.save(component);
      }
      return component;
    }
    // M9: type from the Item Master (item type, then category), never from name keywords.
    const inferredType = classifyComponentType(item.itemType, item.category?.name, item.category?.categoryCode);
    const created = componentRepo.create({
      companyId,
      machineId: machine.id,
      machineIds: [machine.id],
      itemId: item.id,
      componentType: inferredType,
      componentName: item.name || item.itemCode,
      componentCode: item.itemCode,
      uomId: uomId || item.baseUomId || null,
      expectedLifeQuantity: '600000',
      minThreshold: '300000',
      maxThreshold: '600000',
      description: `Auto-registered from Store Issue Note ${issueNumber}`,
      createdBy: userId ?? null,
      updatedBy: userId ?? null,
    });
    created.isActive = true;
    return componentRepo.save(created);
  }

  /**
   * H2 - Machine Tooling & Belt Life History: one row per run with machine,
   * item, slot, Run #, issued / closed dates, status and total production
   * output (closed runs: frozen lifetime; active runs: live cumulative counter).
   */
  async runHistory(
    companyId: string,
    query: { machineId?: string; itemId?: string; status?: string; search?: string; from?: string; to?: string } = {},
  ): Promise<{
    data: Array<{
      id: string;
      machineId: string;
      machineCode: string | null;
      machineName: string | null;
      itemId: string | null;
      itemCode: string | null;
      itemName: string | null;
      slotLabel: string | null;
      runNumber: number | null;
      issuedDate: string;
      closedDate: string | null;
      status: 'ACTIVE' | 'STANDBY' | 'CLOSED';
      totalProduction: number;
      productionUom: string | null;
      storeIssueId: string | null;
      storeIssueNumber: string | null;
      closeReason: string | null;
    }>;
    summary: { runs: number; active: number; closed: number; machines: number };
  }> {
    const params: any[] = [companyId];
    const where: string[] = ['cc.company_id = $1', 'cc.is_active = true'];
    const add = (sql: string, value: any) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (query.machineId) add('cc.machine_id = ?', query.machineId);
    if (query.itemId) add('mc.item_id = ?', query.itemId);
    if (query.from) add('cc.change_date >= ?', query.from);
    if (query.to) add('cc.change_date <= ?', query.to);
    const status = String(query.status || '').toUpperCase();
    if (status === 'ACTIVE') where.push(`cc.closed_at IS NULL`);
    if (status === 'CLOSED') where.push(`cc.closed_at IS NOT NULL`);
    if (query.search) {
      params.push(`%${query.search}%`);
      const p = `$${params.length}`;
      where.push(
        `(m.machine_code ILIKE ${p} OR m.machine_name ILIKE ${p} OR i.item_code ILIKE ${p} OR i.name ILIKE ${p} OR cc.slot_label ILIKE ${p} OR mi.issue_number ILIKE ${p})`,
      );
    }

    const rows: any[] = await this.changeRepo.manager.query(
      `SELECT cc.id, cc.machine_id, m.machine_code, m.machine_name, mc.item_id,
              COALESCE(i.item_code, mc.component_code) AS item_code,
              COALESCE(i.name, mc.component_name) AS item_name,
              cc.slot_label, cc.run_number, cc.change_date, cc.closed_at, cc.lifecycle_status,
              cc.production_counter_after, cc.accumulated_life_before_current_session, cc.production_since_previous,
              cc.store_issue_id, mi.issue_number, cc.reason,
              (SELECT u.code FROM production_entries pe JOIN uoms u ON u.id = pe.uom_id
                WHERE pe.company_id = cc.company_id AND pe.machine_id = cc.machine_id AND pe.is_active = TRUE
                GROUP BY u.code ORDER BY COUNT(*) DESC LIMIT 1) AS production_uom
         FROM component_changes cc
         JOIN machines m ON m.id = cc.machine_id
         JOIN machine_components mc ON mc.id = cc.component_id
         LEFT JOIN items i ON i.id = mc.item_id
         LEFT JOIN material_issues mi ON mi.id = cc.store_issue_id
        WHERE ${where.join(' AND ')}
        ORDER BY m.machine_code, COALESCE(i.item_code, mc.component_code), UPPER(COALESCE(cc.slot_label, '')),
                 cc.run_number NULLS LAST, cc.change_date
        LIMIT 5000`,
      params,
    );

    const liveCounters = await fetchLiveMachineCounters(
      this.changeRepo.manager,
      companyId,
      rows.map((r) => r.machine_id),
      rows,
    );

    const data = rows.map((r) => {
      const total = computeChangeCumulativeLife(
        {
          id: r.id,
          machineId: r.machine_id,
          closedAt: r.closed_at,
          lifecycleStatus: r.lifecycle_status,
          productionCounterAfter: r.production_counter_after,
          accumulatedLifeBeforeCurrentSession: r.accumulated_life_before_current_session,
          productionSincePrevious: r.production_since_previous,
        } as any,
        liveCounters,
      );
      const lifecycle = String(r.lifecycle_status || '').toUpperCase();
      const st: 'ACTIVE' | 'STANDBY' | 'CLOSED' = r.closed_at ? 'CLOSED' : lifecycle === 'STANDBY' ? 'STANDBY' : 'ACTIVE';
      return {
        id: r.id,
        machineId: r.machine_id,
        machineCode: r.machine_code ?? null,
        machineName: r.machine_name ?? null,
        itemId: r.item_id ?? null,
        itemCode: r.item_code ?? null,
        itemName: r.item_name ?? null,
        slotLabel: r.slot_label ?? null,
        runNumber: r.run_number != null ? Number(r.run_number) : null,
        issuedDate: String(r.change_date instanceof Date ? r.change_date.toISOString() : r.change_date).slice(0, 10),
        closedDate: r.closed_at ? new Date(r.closed_at).toISOString() : null,
        status: st,
        totalProduction: Number(Number(total || 0).toFixed(4)),
        productionUom: r.production_uom ?? null,
        storeIssueId: r.store_issue_id ?? null,
        storeIssueNumber: r.issue_number ?? null,
        closeReason: r.closed_at ? r.reason ?? null : null,
      };
    });

    return {
      data,
      summary: {
        runs: data.length,
        active: data.filter((d) => d.status !== 'CLOSED').length,
        closed: data.filter((d) => d.status === 'CLOSED').length,
        machines: new Set(data.map((d) => d.machineId)).size,
      },
    };
  }

  // ─── Administrator overrides on tool runs ──────────────────────────────────
  // Administrator / Super Administrator only, mandatory reason, one transaction
  // with the machine row locked, and an activity_logs row that commits with it.

  private assertToolRunAdmin(ctx: ToolRunActorContext | undefined, action: string): string {
    if (!ctx?.isAdmin) throw new ForbiddenException(`Only an Administrator can ${action} a machine tooling run.`);
    return '';
  }

  private requireToolRunReason(reason: string | null | undefined): string {
    const text = String(reason ?? '').trim();
    if (text.length < TOOL_RUN_ADMIN_REASON_MIN) {
      throw new BadRequestException(
        `A reason of at least ${TOOL_RUN_ADMIN_REASON_MIN} characters is required for this action.`,
      );
    }
    return text.slice(0, 500);
  }

  private runLabel(run: ComponentChange): string {
    return `${run.newToolCode || 'Tool run'}${run.runNumber ? ` (Run #${run.runNumber})` : ''}`;
  }

  /** Locks the machine row, then the run row, inside `manager`'s transaction. */
  private async lockRunForAdmin(manager: EntityManager, companyId: string, runId: string): Promise<{ run: ComponentChange; machine: Machine }> {
    const repo = manager.getRepository(ComponentChange);
    const probe = await repo.findOne({ where: { id: runId, companyId, isActive: true } as any });
    if (!probe) throw new NotFoundException('This machine tooling run was not found.');
    const machine = await manager
      .getRepository(Machine)
      .createQueryBuilder('m')
      .setLock('pessimistic_write')
      .where('m.id = :machineId AND m.companyId = :companyId', { machineId: probe.machineId, companyId })
      .getOne();
    if (!machine) throw new NotFoundException('The machine of this tooling run was not found.');
    const run = await repo
      .createQueryBuilder('cc')
      .setLock('pessimistic_write')
      .where('cc.id = :runId AND cc.company_id = :companyId AND cc.is_active = true', { runId, companyId })
      .getOne();
    if (!run) throw new NotFoundException('This machine tooling run was not found.');
    return { run, machine };
  }

  private async openRunOnSlot(manager: EntityManager, run: ComponentChange, excludeId?: string): Promise<ComponentChange | null> {
    const qb = manager
      .getRepository(ComponentChange)
      .createQueryBuilder('cc')
      .where('cc.company_id = :companyId', { companyId: run.companyId })
      .andWhere('cc.machine_id = :machineId', { machineId: run.machineId })
      .andWhere('cc.component_id = :componentId', { componentId: run.componentId })
      .andWhere(slotPredicate, { slots: equivalentSlots(run.slotLabel) })
      .andWhere('cc.is_active = true')
      .andWhere('cc.closed_at IS NULL');
    if (excludeId) qb.andWhere('cc.id <> :excludeId', { excludeId });
    return qb.getOne();
  }

  /** Re-opens a closed run: its last mounting session is open again and its live production continues. */
  private reopenRunState(run: ComponentChange, note: string): void {
    const sessions = Array.isArray(run.mountingSessions) ? [...run.mountingSessions] : [];
    const last = sessions.length ? sessions[sessions.length - 1] : null;
    const lastProduction = Number(last?.sessionProduction || 0);
    if (last) {
      sessions[sessions.length - 1] = {
        ...last,
        unmountedAt: null,
        endCounter: null,
        sessionProduction: 0,
        action: 'MOUNTED',
        reason: note,
      };
    }
    run.mountingSessions = sessions;
    run.accumulatedLifeBeforeCurrentSession = String(
      Math.max(0, Number(run.accumulatedLifeBeforeCurrentSession || 0) - lastProduction),
    );
    run.productionCounterBefore = null;
    run.productionSincePrevious = null;
    run.lifecycleStatus = ToolLifecycleStatus.ACTIVE;
    run.closedAt = null;
  }

  private async auditToolRun(
    manager: EntityManager,
    ctx: ToolRunActorContext,
    action: string,
    run: ComponentChange,
    previousStatus: string,
    details: string,
    reason: string,
  ): Promise<void> {
    await recordActivityLog(manager, {
      actor: ctx.actor || null,
      actorId: ctx.userId || null,
      action,
      targetType: 'MACHINE_TOOLING_RUN',
      targetId: run.id,
      targetName: this.runLabel(run),
      details: `[Status: ${previousStatus}] ${details} Reason: ${reason}`,
    });
  }

  /** Administrator: close an open run now, with its final total production. */
  async adminCloseRun(companyId: string, runId: string, reasonInput: string, ctx: ToolRunActorContext) {
    this.assertToolRunAdmin(ctx, 'close');
    const reason = this.requireToolRunReason(reasonInput);
    await this.changeRepo.manager.transaction(async (manager) => {
      const { run, machine } = await this.lockRunForAdmin(manager, companyId, runId);
      if (run.closedAt) throw new BadRequestException('This tooling run is already closed.');
      const closingCounter = await this.counterAtWith(manager, companyId, machine.id, localDateKey(new Date()));
      this.closeRunForReplacement(run, {
        machineCode: machine.machineCode,
        closingCounter,
        issueNumber: '',
        hasOldReturn: false,
        userId: ctx.userId ?? undefined,
        closeReason: `Closed by Administrator: ${reason}`.slice(0, 255),
      });
      await manager.getRepository(ComponentChange).save(run);
      await this.auditToolRun(
        manager,
        ctx,
        'ADMIN_OVERRIDE_CLOSE',
        run,
        'ACTIVE',
        `Administrator closed ${this.runLabel(run)} on machine ${machine.machineCode}; final production ${run.accumulatedLifeBeforeCurrentSession}.`,
        reason,
      );
    });
    return this.runHistoryRow(companyId, runId);
  }

  /** Administrator: re-open a closed run (only when no other run is open on the same position). */
  async adminReopenRun(companyId: string, runId: string, reasonInput: string, ctx: ToolRunActorContext) {
    this.assertToolRunAdmin(ctx, 'reopen');
    const reason = this.requireToolRunReason(reasonInput);
    await this.changeRepo.manager.transaction(async (manager) => {
      const { run, machine } = await this.lockRunForAdmin(manager, companyId, runId);
      if (!run.closedAt) throw new BadRequestException('This tooling run is already active.');
      const open = await this.openRunOnSlot(manager, run, run.id);
      if (open) {
        throw new BadRequestException(
          `${this.runLabel(open)} is active on this machine position. Close or void it before reopening this run.`,
        );
      }
      this.reopenRunState(run, `Re-opened by Administrator: ${reason}`.slice(0, 255));
      run.reason = `Re-opened by Administrator: ${reason}`.slice(0, 255);
      run.updatedBy = ctx.userId ?? null;
      await manager.getRepository(ComponentChange).save(run);
      await this.auditToolRun(
        manager,
        ctx,
        'ADMIN_OVERRIDE_REOPEN',
        run,
        'CLOSED',
        `Administrator re-opened ${this.runLabel(run)} on machine ${machine.machineCode}; live production accumulation resumed.`,
        reason,
      );
    });
    return this.runHistoryRow(companyId, runId);
  }

  /**
   * Administrator: void (delete) a run. It leaves the history; when it was the
   * open run, the run it replaced on the same position is re-opened.
   */
  async adminVoidRun(companyId: string, runId: string, reasonInput: string, ctx: ToolRunActorContext) {
    this.assertToolRunAdmin(ctx, 'delete');
    const reason = this.requireToolRunReason(reasonInput);
    let reopenedLabel: string | null = null;
    await this.changeRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(ComponentChange);
      const { run, machine } = await this.lockRunForAdmin(manager, companyId, runId);
      const wasOpen = run.closedAt == null;
      const previousStatus = wasOpen ? 'ACTIVE' : 'CLOSED';
      run.isActive = false;
      run.lifecycleStatus = ToolLifecycleStatus.CLOSED;
      run.closedAt = run.closedAt || new Date();
      run.reason = `Voided by Administrator: ${reason}`.slice(0, 255);
      run.updatedBy = ctx.userId ?? null;
      await repo.save(run);

      if (wasOpen) {
        const prev = await repo
          .createQueryBuilder('cc')
          .setLock('pessimistic_write')
          .where('cc.company_id = :companyId', { companyId })
          .andWhere('cc.machine_id = :machineId', { machineId: run.machineId })
          .andWhere('cc.component_id = :componentId', { componentId: run.componentId })
          .andWhere(slotPredicate, { slots: equivalentSlots(run.slotLabel) })
          .andWhere('cc.is_active = true')
          .andWhere('cc.closed_at IS NOT NULL')
          .andWhere('cc.id <> :id', { id: run.id })
          .orderBy('cc.run_number', 'DESC', 'NULLS LAST')
          .addOrderBy('cc.closed_at', 'DESC')
          .getOne();
        if (prev && !(await this.openRunOnSlot(manager, prev, run.id))) {
          this.reopenRunState(prev, `Re-opened: ${this.runLabel(run)} voided`);
          prev.reason = `Re-opened: ${this.runLabel(run)} voided by Administrator`.slice(0, 255);
          prev.updatedBy = ctx.userId ?? null;
          await repo.save(prev);
          reopenedLabel = this.runLabel(prev);
        }
      }
      await this.auditToolRun(
        manager,
        ctx,
        'ADMIN_OVERRIDE_DELETE',
        run,
        previousStatus,
        `Administrator voided ${this.runLabel(run)} on machine ${machine.machineCode}` +
          (reopenedLabel ? `; ${reopenedLabel} re-opened on the same position.` : '.'),
        reason,
      );
    });
    return { id: runId, voided: true, reopenedRun: reopenedLabel };
  }

  /** Administrator: correct a run's position / slot, issued date, run number or remarks (any status). */
  async adminEditRun(companyId: string, runId: string, input: AdminEditToolRunInput, reasonInput: string, ctx: ToolRunActorContext) {
    this.assertToolRunAdmin(ctx, 'edit');
    const reason = this.requireToolRunReason(reasonInput);
    await this.changeRepo.manager.transaction(async (manager) => {
      const repo = manager.getRepository(ComponentChange);
      const { run, machine } = await this.lockRunForAdmin(manager, companyId, runId);
      const changes: string[] = [];

      if (input.slotLabel !== undefined) {
        const next = String(input.slotLabel ?? '').trim().slice(0, 60) || null;
        if ((next || '').toUpperCase() !== String(run.slotLabel || '').toUpperCase()) {
          if (!run.closedAt) {
            const clash = await this.openRunOnSlot(manager, { ...run, slotLabel: next } as ComponentChange, run.id);
            if (clash) throw new BadRequestException(`${this.runLabel(clash)} is already active on position "${next || '-'}".`);
          }
          changes.push(`position "${run.slotLabel || '-'}" -> "${next || '-'}"`);
          run.slotLabel = next;
        }
      }
      if (input.issuedDate !== undefined && input.issuedDate) {
        const d = String(input.issuedDate).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new BadRequestException('Issued Date must be a valid date (YYYY-MM-DD).');
        if (d !== String(run.changeDate).slice(0, 10)) {
          const counter = await this.counterAtWith(manager, companyId, machine.id, run.storeIssueId ? previousDay(d) : d);
          changes.push(`issued date ${String(run.changeDate).slice(0, 10)} -> ${d}`);
          run.changeDate = d;
          run.productionCounterAfter = String(counter);
          const sessions = Array.isArray(run.mountingSessions) ? [...run.mountingSessions] : [];
          if (sessions.length) sessions[0] = { ...sessions[0], mountedAt: d, startCounter: counter };
          run.mountingSessions = sessions;
        }
      }
      if (input.runNumber !== undefined && input.runNumber !== null) {
        const n = Number(input.runNumber);
        if (!Number.isInteger(n) || n < 1) throw new BadRequestException('Run # must be a whole number of 1 or more.');
        if (n !== Number(run.runNumber || 0)) {
          const dup = await repo
            .createQueryBuilder('cc')
            .where('cc.company_id = :companyId', { companyId })
            .andWhere('cc.machine_id = :machineId', { machineId: run.machineId })
            .andWhere('cc.component_id = :componentId', { componentId: run.componentId })
            .andWhere(slotPredicate, { slots: equivalentSlots(run.slotLabel) })
            .andWhere('cc.is_active = true')
            .andWhere('cc.run_number = :n', { n })
            .andWhere('cc.id <> :id', { id: run.id })
            .getOne();
          if (dup) throw new BadRequestException(`Run #${n} already exists on this machine position.`);
          changes.push(`Run #${run.runNumber ?? '-'} -> Run #${n}`);
          run.runNumber = n;
        }
      }
      if (input.remarks !== undefined && (input.remarks || null) !== (run.remarks || null)) {
        changes.push('remarks updated');
        run.remarks = String(input.remarks || '').trim() || null;
      }
      if (!changes.length) throw new BadRequestException('No changes to save.');
      run.updatedBy = ctx.userId ?? null;
      await repo.save(run);
      await this.auditToolRun(
        manager,
        ctx,
        'ADMIN_OVERRIDE_EDIT',
        run,
        run.closedAt ? 'CLOSED' : 'ACTIVE',
        `Administrator edited ${this.runLabel(run)} on machine ${machine.machineCode}: ${changes.join('; ')}.`,
        reason,
      );
    });
    return this.runHistoryRow(companyId, runId);
  }

  private async runHistoryRow(companyId: string, runId: string) {
    const run = await this.changeRepo.findOne({ where: { id: runId, companyId } as any });
    return run;
  }

  /**
   * Live Daily Production Accumulation:
   * Called automatically when a Daily Production Entry is created/updated/deleted.
   * Recomputes and persists Cumulative Life (Previous Sessions + Current Session)
   * on every ACTIVE tool currently mounted on `machineId`.
   */
  async syncActiveToolsForMachine(companyId: string, machineId: string): Promise<number> {
    if (!companyId || !machineId) return 0;
    const activeRuns = await this.changeRepo.find({
      where: { companyId, machineId, isActive: true, closedAt: IsNull() },
    });
    if (activeRuns.length === 0) return 0;

    const counters = await fetchLiveMachineCounters(this.changeRepo.manager, companyId, [machineId], activeRuns);
    for (const run of activeRuns) {
      const life = computeChangeCumulativeLife(run, counters);
      await this.changeRepo.update({ id: run.id, companyId, closedAt: IsNull(), lifecycleStatus: ToolLifecycleStatus.ACTIVE },
        { productionSincePrevious: String(life) });
    }
    return activeRuns.length;
  }

  // ─── Standby Tools (Unmounted / Reusable Tool Crib Pool) ──────────────────

  async standbyTools(
    companyId: string,
    query: { machineId?: string; componentId?: string; search?: string; page?: number; limit?: number } = {},
  ): Promise<{ data: any[]; total: number; page: number; limit: number }> {
    const { machineId, componentId, search, page = 1, limit = 100 } = query || {};
    const qb = this.changeRepo
      .createQueryBuilder('cc')
      .leftJoinAndSelect('cc.machine', 'machine')
      .leftJoinAndSelect('cc.component', 'component')
      .leftJoinAndSelect('component.item', 'componentItem')
      .leftJoinAndSelect('component.uom', 'componentUom')
      .leftJoinAndSelect('cc.storeIssue', 'storeIssue')
      .where('cc.companyId = :companyId', { companyId })
      .andWhere('cc.isActive = true')
      .andWhere('cc.lifecycleStatus = :status', { status: ToolLifecycleStatus.STANDBY });

    if (machineId) qb.andWhere('cc.machineId = :machineId', { machineId });
    if (componentId) qb.andWhere('cc.componentId = :componentId', { componentId });
    if (search) {
      qb.andWhere(
        '(component.componentCode ILIKE :search OR component.componentName ILIKE :search OR cc.newToolCode ILIKE :search OR machine.machineCode ILIKE :search)',
        { search: `%${search}%` },
      );
    }
    qb.orderBy('cc.closedAt', 'DESC').addOrderBy('cc.updatedAt', 'DESC');

    const total = await qb.getCount();
    qb.skip((page - 1) * limit).take(limit);
    const changes = await qb.getMany();

    const data = changes.map((c) => {
      const preservedLife =
        numOrNull(c.accumulatedLifeBeforeCurrentSession) ?? numOrNull(c.productionSincePrevious) ?? 0;
      const expected = numOrNull((c.component as any)?.expectedLifeQuantity);
      const sessions = Array.isArray(c.mountingSessions) ? c.mountingSessions : [];
      return {
        id: c.id,
        machineId: c.machineId,
        machine: c.machine
          ? { id: c.machine.id, machineCode: c.machine.machineCode, machineNumber: c.machine.machineNumber, name: c.machine.name }
          : null,
        componentId: c.componentId,
        component: c.component
          ? {
              id: c.component.id,
              componentCode: c.component.componentCode,
              componentName: c.component.componentName,
              componentType: c.component.componentType,
              itemId: c.component.itemId,
              expectedLifeQuantity: expected,
              uomCode: (c.component as any).uom?.code ?? null,
            }
          : null,
        toolCode: c.newToolCode,
        newToolDescription: c.newToolDescription,
        preservedLife,
        remainingLife: expected !== null ? Math.max(0, expected - preservedLife) : null,
        sessionCount: sessions.length || 1,
        mountingSessions: sessions,
        unmountedAt: c.closedAt,
        lastOperatorName: c.lastOperatorName || (c.storeIssue as any)?.operatorName || null,
        lastShiftInchargeName: c.lastShiftInchargeName || (c.storeIssue as any)?.shiftInchargeName || null,
        storeIssueId: c.storeIssueId,
        storeIssueNumber: (c.storeIssue as any)?.issueNumber ?? null,
        reason: c.reason,
        remarks: c.remarks,
        status: ToolLifecycleStatus.STANDBY,
      };
    });

    return { data, total, page, limit };
  }

  // ─── Unmount / Tool Changeover (STANDBY or Permanent CLOSE) ───────────────

  async changeoverTool(
    changeId: string,
    dto: ToolChangeoverDto,
    companyId: string,
    userId?: string,
  ): Promise<any> {
    const change = await this.changeRepo.findOne({
      where: { id: changeId, companyId, isActive: true },
      relations: ['machine', 'component', 'component.uom', 'storeIssue'],
    });
    if (!change) throw new NotFoundException(`Tool run '${changeId}' not found in this company`);
    if (change.closedAt !== null || change.lifecycleStatus !== ToolLifecycleStatus.ACTIVE) {
      throw new BadRequestException(
        `Tool '${change.newToolCode}' is currently '${change.lifecycleStatus}' and cannot be unmounted.`,
      );
    }

    const derivedAtDate =
      dto.productionCounterBefore !== undefined && dto.productionCounterBefore !== null
        ? dto.productionCounterBefore
        : await this.deriveCounterAt(companyId, change.machineId, dto.changeDate);

    const installCounter = numOrNull(change.productionCounterAfter) ?? 0;
    const closingCounter = Math.max(installCounter, derivedAtDate);
    const sessionProduction = Number(Math.max(0, closingCounter - installCounter).toFixed(4));
    const priorAccumulated = numOrNull(change.accumulatedLifeBeforeCurrentSession) ?? 0;
    const totalCumulativeLife = Number((priorAccumulated + sessionProduction).toFixed(4));

    const machineCode = change.machine?.machineCode ?? null;
    const sessions: MountingSessionRecord[] = Array.isArray(change.mountingSessions)
      ? [...change.mountingSessions]
      : [];
    const unmountIso = `${dto.changeDate}T${dto.changeTime || new Date().toTimeString().slice(0, 5)}:00`;
    const isStandby = dto.action === 'STANDBY';
    const defaultReason = isStandby
      ? 'Part / Size Changeover — Kept in Standby (Reusable)'
      : 'Tool Worn Out / Damaged — Closed Permanently';
    const finalReason = dto.reason?.trim() || defaultReason;

    if (sessions.length > 0 && !sessions[sessions.length - 1].unmountedAt) {
      sessions[sessions.length - 1] = {
        ...sessions[sessions.length - 1],
        unmountedAt: unmountIso,
        endCounter: closingCounter,
        sessionProduction,
        action: isStandby ? 'STANDBY' : 'CLOSED',
        operatorName: dto.operatorName?.trim() || sessions[sessions.length - 1].operatorName || null,
        shiftInchargeName: dto.shiftInchargeName?.trim() || sessions[sessions.length - 1].shiftInchargeName || null,
        reason: finalReason,
        remarks: dto.remarks?.trim() || null,
      };
    } else {
      sessions.push({
        sessionNo: sessions.length + 1,
        machineId: change.machineId,
        machineCode,
        mountedAt: change.changeDate,
        unmountedAt: unmountIso,
        startCounter: installCounter,
        endCounter: closingCounter,
        sessionProduction,
        action: isStandby ? 'STANDBY' : 'CLOSED',
        operatorName: dto.operatorName?.trim() || null,
        shiftInchargeName: dto.shiftInchargeName?.trim() || null,
        reason: finalReason,
        remarks: dto.remarks?.trim() || null,
      });
    }

    delete (change as any).machine;
    delete (change as any).component;
    delete (change as any).storeIssue;

    change.productionCounterBefore = String(closingCounter);
    change.accumulatedLifeBeforeCurrentSession = String(totalCumulativeLife);
    change.productionSincePrevious = String(totalCumulativeLife);
    change.mountingSessions = sessions;
    change.lifecycleStatus = isStandby ? ToolLifecycleStatus.STANDBY : ToolLifecycleStatus.CLOSED;
    change.closedAt = new Date();
    change.reason = finalReason;
    change.lastOperatorName = dto.operatorName?.trim() || change.lastOperatorName;
    change.lastShiftInchargeName = dto.shiftInchargeName?.trim() || change.lastShiftInchargeName;
    if (dto.remarks?.trim()) change.remarks = dto.remarks.trim();

    if (isStandby) {
      change.conditionStatus = dto.conditionStatus || 'USED';
      change.dispositionType = 'RETAINED';
      change.dispositionNote = 'Held in reusable Standby / Tool Crib pool after changeover';
    } else {
      change.conditionStatus = dto.conditionStatus || 'USED';
      change.dispositionType = dto.dispositionType || 'SCRAPPED';
      change.dispositionNote = dto.remarks?.trim() || 'Permanently closed via Tool Changeover';
    }
    change.updatedBy = userId ?? null;

    await this.changeRepo.save(change);
    return {
      ...(await this.lifeDetail(companyId, changeId)),
      sessionProduction,
      totalCumulativeLife,
      lifecycleStatus: change.lifecycleStatus,
    };
  }

  // ─── Re-Mount Reusable Standby Tool ───────────────────────────────────────

  async remountTool(
    changeId: string,
    dto: RemountToolDto,
    companyId: string,
    userId?: string,
  ): Promise<any> {
    const change = await this.changeRepo.findOne({
      where: { id: changeId, companyId, isActive: true },
      relations: ['machine', 'component', 'component.item', 'component.uom', 'storeIssue'],
    });
    if (!change) throw new NotFoundException(`Standby tool run '${changeId}' not found in this company`);
    if (change.lifecycleStatus !== ToolLifecycleStatus.STANDBY) {
      throw new BadRequestException(
        `Tool '${change.newToolCode}' is currently '${change.lifecycleStatus}'. Only STANDBY tools can be re-mounted.`,
      );
    }

    const targetMachine = await this.assertMachineActive(companyId, dto.machineId);

    // Ensure target machine is linked onto the unified MachineComponent and no ACTIVE tool is running on (targetMachine, targetComponent)
    let targetComponentId = change.componentId;
    if (change.component && !componentSupportsMachine(change.component, targetMachine.id)) {
      const existingIds = Array.isArray(change.component.machineIds) && change.component.machineIds.length > 0
        ? [...change.component.machineIds]
        : change.component.machineId
          ? [change.component.machineId]
          : [];
      if (!existingIds.includes(targetMachine.id)) {
        existingIds.push(targetMachine.id);
        change.component.machineIds = existingIds;
        await this.componentRepo.save(change.component);
      }
    }

    // Ensure target machine+component does not already have an ACTIVE tool mounted
    const existingActive = await this.changeRepo.findOne({
      where: { companyId, machineId: targetMachine.id, componentId: targetComponentId, isActive: true, closedAt: IsNull() },
    });
    if (existingActive) {
      throw new ConflictException(
        `Machine '${targetMachine.machineCode}' already has an ACTIVE tool ('${existingActive.newToolCode}') mounted on this component. Unmount it to Standby or Close it first.`,
      );
    }

    const currentCounter = await this.deriveCounterAt(companyId, targetMachine.id, dto.mountDate);
    const mountTime = dto.mountTime || new Date().toTimeString().slice(0, 5);
    const preservedLife =
      numOrNull(change.accumulatedLifeBeforeCurrentSession) ?? numOrNull(change.productionSincePrevious) ?? 0;

    const sessions: MountingSessionRecord[] = Array.isArray(change.mountingSessions)
      ? [...change.mountingSessions]
      : [];
    sessions.push({
      sessionNo: sessions.length + 1,
      machineId: targetMachine.id,
      machineCode: targetMachine.machineCode,
      mountedAt: `${dto.mountDate}T${mountTime}:00`,
      unmountedAt: null,
      startCounter: currentCounter,
      endCounter: null,
      sessionProduction: 0,
      action: 'REMOUNTED',
      operatorName: dto.operatorName?.trim() || null,
      shiftInchargeName: dto.shiftInchargeName?.trim() || null,
      reason: `Re-mounted from Standby pool onto ${targetMachine.machineCode}`,
      remarks: dto.remarks?.trim() || null,
    });

    delete (change as any).machine;
    delete (change as any).component;
    delete (change as any).storeIssue;

    change.machineId = targetMachine.id;
    change.componentId = targetComponentId;
    change.changeDate = dto.mountDate;
    change.changeTime = mountTime;
    change.productionCounterAfter = String(currentCounter);
    change.productionCounterBefore = null;
    change.accumulatedLifeBeforeCurrentSession = String(preservedLife);
    change.productionSincePrevious = String(preservedLife);
    change.mountingSessions = sessions;
    change.lifecycleStatus = ToolLifecycleStatus.ACTIVE;
    change.closedAt = null;
    change.dispositionType = null;
    change.dispositionNote = null;
    change.lastOperatorName = dto.operatorName?.trim() || change.lastOperatorName;
    change.lastShiftInchargeName = dto.shiftInchargeName?.trim() || change.lastShiftInchargeName;
    change.reason = `Re-mounted on ${targetMachine.machineCode} (Session #${sessions.length})`;
    if (dto.remarks?.trim()) change.remarks = dto.remarks.trim();
    change.updatedBy = userId ?? null;

    await this.changeRepo.save(change);
    return {
      ...(await this.lifeDetail(companyId, changeId)),
      preservedLife,
      sessionNumber: sessions.length,
    };
  }

  // ─── Active tools (currently installed) ────────────────────────────────────

  async activeTools(
    companyId: string,
    query: { machineId?: string; componentId?: string; search?: string; page?: number; limit?: number; alarm?: string } = {},
  ): Promise<{ data: any[]; total: number; page: number; limit: number }> {
    const { machineId, componentId, search, page = 1, limit = 50 } = query || {};
    const qb = this.changeRepo.createQueryBuilder('cc');
    const canNarrowSelect =
      typeof (qb as any).leftJoin === 'function' &&
      typeof (qb as any).select === 'function' &&
      typeof (qb as any).addSelect === 'function';

    if (canNarrowSelect) {
      qb.select(['cc'])
        .leftJoin('cc.machine', 'machine')
        .addSelect(['machine.id', 'machine.machineCode', 'machine.machineNumber', 'machine.name'])
        .leftJoin('cc.component', 'component')
        .addSelect(['component.id', 'component.componentCode', 'component.componentName', 'component.componentType', 'component.expectedLifeQuantity', 'component.minThreshold', 'component.maxThreshold', 'component.uomId', 'component.itemId', 'component.autoPmOnLifeEnd'])
        .leftJoin('component.item', 'componentItem')
        .addSelect(['componentItem.id', 'componentItem.itemCode', 'componentItem.name'])
        .leftJoin('component.uom', 'componentUom')
        .addSelect(['componentUom.id', 'componentUom.code'])
        .leftJoin('cc.jobCard', 'jobCard')
        .addSelect(['jobCard.id', 'jobCard.jobCardNo'])
        .leftJoin('cc.storeIssue', 'storeIssue')
        .addSelect(['storeIssue.id', 'storeIssue.issueNumber', 'storeIssue.operatorName', 'storeIssue.shiftInchargeName', 'storeIssue.issuedByName']);
    } else {
      qb.leftJoinAndSelect('cc.machine', 'machine')
        .leftJoinAndSelect('cc.component', 'component')
        .leftJoinAndSelect('component.item', 'componentItem')
        .leftJoinAndSelect('component.uom', 'componentUom')
        .leftJoinAndSelect('cc.jobCard', 'jobCard')
        .leftJoinAndSelect('cc.storeIssue', 'storeIssue');
    }

    qb.where('cc.companyId = :companyId', { companyId })
      .andWhere('cc.isActive = true')
      .andWhere('cc.closedAt IS NULL');

    if (machineId) qb.andWhere('cc.machineId = :machineId', { machineId });
    if (componentId) qb.andWhere('cc.componentId = :componentId', { componentId });
    if (search) {
      qb.andWhere(
        '(component.componentCode ILIKE :search OR component.componentName ILIKE :search OR cc.newToolCode ILIKE :search OR machine.machineCode ILIKE :search OR machine.name ILIKE :search)',
        { search: `%${search}%` },
      );
    }
    qb.orderBy('machine.machineCode', 'ASC').addOrderBy('component.componentCode', 'ASC');

    const total = await qb.getCount();
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 500);
    qb.skip((page - 1) * safeLimit).take(safeLimit);
    const changes = await qb.getMany();

    // One derived counter per machine (all-time SUM of active non-deleted production entries)
    const [counters, lifeSpecs] = await Promise.all([
      fetchLiveMachineCounters(
        this.changeRepo.manager,
        companyId,
        changes.map((c) => c.machineId),
        changes,
      ),
      fetchComponentLifeSpecs(this.changeRepo.manager, companyId),
    ]);

    // Batched query: production since each active tool's install date, grouped by
    // entry UOM and item factors, so it converts into pieces, metres and kilograms.
    type SinceInstall = { pieces: number; kg: number; mtr: number; kgMissing: boolean; mtrMissing: boolean };
    const sinceInstall = new Map<string, SinceInstall>();
    if (changes.length > 0 && typeof this.changeRepo.manager?.query === 'function') {
      try {
        const changeIds = changes.map((c) => c.id);
        const machineIds = changes.map((c) => c.machineId);
        const changeDates = changes.map((c) => c.changeDate);
        const wRows = await this.changeRepo.manager.query(
          `WITH targets AS (
             SELECT * FROM UNNEST($2::uuid[], $3::uuid[], $4::date[]) AS t(change_id, machine_id, since_date)
           )
           SELECT t.change_id,
                  u.code AS uom_code,
                  i.weight_per_piece, i.weight_per_meter, i.length_per_piece,
                  COALESCE(SUM(pe.actual_quantity), 0)::numeric(19,4) AS qty
             FROM targets t
             JOIN production_entries pe
               ON pe.company_id = $1
              AND pe.machine_id = t.machine_id
              AND pe.is_active = TRUE
              AND pe.deleted_at IS NULL
              AND pe.entry_date >= t.since_date
             LEFT JOIN items i ON i.id = pe.item_id
             LEFT JOIN uoms u ON u.id = pe.uom_id
            GROUP BY t.change_id, u.code, i.weight_per_piece, i.weight_per_meter, i.length_per_piece`,
          [companyId, changeIds, machineIds, changeDates],
        );
        for (const r of wRows || []) {
          if (!r?.change_id) continue;
          const acc = sinceInstall.get(r.change_id) || { pieces: 0, kg: 0, mtr: 0, kgMissing: false, mtrMissing: false };
          const input = {
            quantity: numOrNull(r.qty) ?? 0,
            entryUomCode: r.uom_code,
            weightPerPiece: numOrNull(r.weight_per_piece),
            weightPerMeter: numOrNull(r.weight_per_meter),
            lengthPerPiece: numOrNull(r.length_per_piece),
          };
          acc.pieces += input.quantity;
          const kg = convertProductionToLifeUnit(input, 'KG');
          const mtr = convertProductionToLifeUnit(input, 'MTR');
          // Entries whose item has no weight / length factor cannot be converted;
          // they are flagged so the screen can ask for the Item Master factor.
          if (kg !== null) acc.kg += kg;
          else if (input.quantity !== 0) acc.kgMissing = true;
          if (mtr !== null) acc.mtr += mtr;
          else if (input.quantity !== 0) acc.mtrMissing = true;
          sinceInstall.set(r.change_id, acc);
        }
      } catch {
        // fallback cleanly to 0s
      }
    }
    const weightMap = new Map<string, number>();
    for (const [id, v] of sinceInstall) weightMap.set(id, Number(v.kg.toFixed(2)));

    const data = changes.map((c) => {
      const installCounter = numOrNull(c.productionCounterAfter);
      const derived = counters.get(c.machineId) ?? 0;
      const lifeSpec = resolveComponentLifeSpec(c, lifeSpecs);
      const expected = lifeSpec.expectedLifeQuantity;
      const priorAccumulated = numOrNull(c.accumulatedLifeBeforeCurrentSession) ?? 0;
      const currentSessionUsed =
        installCounter !== null ? Math.max(0, Number((derived - installCounter).toFixed(4))) : derived;
      const used = computeChangeCumulativeLife(c, counters);
      // Target life is counted in the component's own unit (PCS / MTR / KG).
      const uomCode = (c.component as any)?.uom?.code ?? null;
      const lifeUnit: ComponentLifeUnit = normalizeLifeUnit(uomCode);
      const since = sinceInstall.get(c.id);
      const usedUnit = usedInLifeUnit({
        unit: lifeUnit,
        usedPieces: used,
        sinceInstallPieces: since?.pieces ?? 0,
        sinceInstallInUnit: lifeUnit === 'KG' ? (since ? since.kg : 0) : lifeUnit === 'MTR' ? (since ? since.mtr : 0) : null,
      });
      const alarm = componentLifeAlarm(usedUnit, expected);
      const lifeProgressPct = alarm.percent;
      const pmCard: any = (c as any).pmJobCard || null;
      const sessions = Array.isArray(c.mountingSessions) ? c.mountingSessions : [];
      return {
        id: c.id,
        machineId: c.machineId,
        machine: c.machine
          ? { id: c.machine.id, machineCode: c.machine.machineCode, machineNumber: c.machine.machineNumber, name: c.machine.name }
          : null,
        componentId: c.componentId,
        component: c.component
          ? {
              id: c.component.id,
              componentCode: c.component.componentCode,
              componentName: c.component.componentName,
              componentType: c.component.componentType,
              expectedLifeQuantity: expected,
              minThreshold: lifeSpec.minThreshold,
              maxThreshold: lifeSpec.maxThreshold,
              uomCode: (c.component as any).uom?.code ?? null,
            }
          : null,
        installedToolCode: c.newToolCode,
        newToolDescription: c.newToolDescription,
        installDate: c.changeDate,
        installTime: c.changeTime,
        installCounter,
        derivedCounter: derived,
        accumulatedLifeBeforeCurrentSession: priorAccumulated,
        currentSessionProduction: counters.byRun?.get(c.id) ?? currentSessionUsed,
        usedByInstalled: usedUnit,
        usedPieces: used,
        lifeUnit,
        lifeConversionMissing:
          (lifeUnit === 'KG' && !!since?.kgMissing) || (lifeUnit === 'MTR' && !!since?.mtrMissing),
        lifeProgressPct,
        alarmLevel: alarm.level,
        alarmLabel: alarm.label,
        autoPmOnLifeEnd: !!(c.component as any)?.autoPmOnLifeEnd,
        pmJobCardId: c.pmJobCardId ?? null,
        pmJobCardNo: pmCard?.jobCardNo ?? null,
        pmJobCardStatus: pmCard?.currentStatus ?? null,
        pmRaisedAt: c.pmRaisedAt ?? null,
        sessionCount: sessions.length || 1,
        mountingSessions: sessions,
        liveWeightKg: weightMap.get(c.id) ?? 0,
        remainingByInstalled: alarm.remaining,
        storeIssueId: c.storeIssueId,
        storeIssueNumber: (c.storeIssue as any)?.issueNumber ?? null,
        operatorName: c.lastOperatorName || (c.storeIssue as any)?.operatorName || null,
        shiftInchargeName: c.lastShiftInchargeName || (c.storeIssue as any)?.shiftInchargeName || null,
        issuedByName: (c.storeIssue as any)?.issuedByName ?? null,
        jobCardNo: (c.jobCard as any)?.jobCardNo ?? (c.jobCard as any)?.code ?? null,
        changeDate: c.changeDate,
        closedAt: c.closedAt,
      };
    });
    return { data, total, page, limit };
  }

  async activeToolForComponent(companyId: string, componentId: string): Promise<ComponentChange | null> {
    return this.changeRepo.findOne({
      where: { companyId, componentId, isActive: true, closedAt: null as unknown as Date },
      relations: ['machine', 'component', 'component.uom', 'jobCard', 'storeIssue'],
    });
  }

  // ─── Install ────────────────────────────────────────────────────────────────

  async install(dto: InstallToolDto, companyId: string, userId?: string): Promise<ComponentChange> {
    const machine = await this.assertMachineActive(companyId, dto.machineId);
    const component = await this.assertComponentOnMachine(companyId, dto.machineId, dto.componentId);

    const open = await this.changeRepo.findOne({
      where: { companyId, machineId: dto.machineId, componentId: dto.componentId, isActive: true, closedAt: null as unknown as Date },
    });
    if (open) {
      throw new ConflictException(
        `Component '${component.componentCode}' already has an ACTIVE tool '${open.newToolCode}' installed since ${open.changeDate}. Remove it before installing a new tool.`,
      );
    }
    if (dto.jobCardId) await this.assertJobCard(companyId, dto.jobCardId);
    if (dto.storeIssueId) await this.assertStoreIssue(companyId, dto.storeIssueId);

    const counterAfter = dto.productionCounterAfter !== undefined && dto.productionCounterAfter !== null
      ? String(dto.productionCounterAfter)
      : String(await this.deriveCounterAt(companyId, dto.machineId, dto.changeDate));

    const snapUnitCost = await this.resolveToolSnapshotCost(
      companyId,
      component.itemId,
      component,
      null,
    );

    let change = this.changeRepo.create({
      companyId,
      machineId: dto.machineId,
      componentId: dto.componentId,
      jobCardId: dto.jobCardId ?? null,
      storeIssueId: dto.storeIssueId ?? null,
      oldToolCode: null,
      newToolCode: dto.newToolCode.trim(),
      newToolDescription: dto.newToolDescription?.trim() || null,
      changeDate: dto.changeDate,
      changeTime: dto.changeTime ?? null,
      productionCounterBefore: null,
      productionCounterAfter: counterAfter,
      productionSincePrevious: null,
      reason: null,
      conditionStatus: null,
      remarks: dto.remarks?.trim() || null,
      dispositionType: null,
      dispositionNote: null,
      unitCost: snapUnitCost > 0 ? String(snapUnitCost) : null,
      closedAt: null,
      changedAt: new Date(),
      changedBy: userId ?? null,
      createdBy: userId ?? null,
      updatedBy: userId ?? null,
    });

    change.isActive = true;
    try {
      change = await this.changeRepo.save(change);
    } catch (err: any) {
      if (err?.code === '23505' && String(err?.message ?? '').includes('uq_component_changes_single_active')) {
        throw new ConflictException(
          `Component '${component.componentCode}' already has an ACTIVE tool — remove it before installing a new one.`,
        );
      }
      throw err;
    }
    return this.lifeDetail(companyId, change.id);
  }

  // ─── Remove (close) ────────────────────────────────────────────────────────

  async remove(changeId: string, dto: RemoveToolDto, companyId: string, userId?: string): Promise<ComponentChange> {
    const change = await this.changeRepo.findOne({
      where: { id: changeId, companyId, isActive: true },
      relations: ['component', 'component.uom', 'machine', 'jobCard', 'storeIssue'],
    });
    if (!change) throw new NotFoundException(`Change '${changeId}' not found in this company`);
    if (change.closedAt) {
      throw new BadRequestException(
        `Tool '${change.newToolCode}' was already removed on ${String(change.closedAt)}.`,
      );
    }

    let counterBefore = dto.productionCounterBefore;
    if (counterBefore === undefined || counterBefore === null) {
      counterBefore = await this.deriveCounterAt(companyId, change.machineId, dto.changeDate);
    }
    const counterAfter = numOrNull(change.productionCounterAfter);
    let life: string | null = null;
    if (counterAfter !== null) {
      const lifeNum = counterBefore - counterAfter;
      if (lifeNum < 0) {
        throw new BadRequestException(
          `Production counter before (${counterBefore}) is lower than the install counter (${counterAfter}); production life would be negative. Enter a valid counter read.`,
        );
      }
      life = String(Number(lifeNum.toFixed(4)));
    }

    delete (change as any).component;
    delete (change as any).machine;
    delete (change as any).jobCard;
    delete (change as any).storeIssue;
    change.changeDate = dto.changeDate;
    change.changeTime = dto.changeTime ?? null;
    change.productionCounterBefore = String(counterBefore);
    change.productionSincePrevious = life;
    change.conditionStatus = dto.conditionStatus ?? change.conditionStatus;
    change.dispositionType = dto.dispositionType ?? change.dispositionType;
    change.dispositionNote = dto.dispositionNote?.trim() || change.dispositionNote;
    change.reason = dto.reason?.trim() || change.reason;
    change.remarks = dto.remarks?.trim() || change.remarks;
    change.closedAt = new Date();
    change.updatedBy = userId ?? null;

    await this.changeRepo.save(change);
    return this.lifeDetail(companyId, changeId);
  }

  // ─── Dispose / store-issue link ────────────────────────────────────────────

  async updateDisposition(
    changeId: string,
    dto: UpdateDispositionDto,
    companyId: string,
    userId?: string,
  ): Promise<ComponentChange> {
    const change = await this.findOneOwned(companyId, changeId);
    if (dto.dispositionType !== undefined) change.dispositionType = dto.dispositionType;
    if (dto.dispositionNote !== undefined) change.dispositionNote = dto.dispositionNote?.trim() || null;
    if (dto.reason !== undefined) change.reason = dto.reason?.trim() || change.reason;
    change.updatedBy = userId ?? null;
    await this.changeRepo.save(change);
    return this.lifeDetail(companyId, changeId);
  }

  async linkStoreIssue(changeId: string, storeIssueId: string, companyId: string, userId?: string): Promise<ComponentChange> {
    const change = await this.findOneOwned(companyId, changeId);
    const issue = await this.materialIssueRepo.findOne({ where: { id: storeIssueId, companyId } });
    if (!issue) throw new NotFoundException(`Material issue '${storeIssueId}' not found in this company`);
    if (issue.status !== 'POSTED') {
      throw new BadRequestException(`Material issue '${issue.issueNumber}' is not POSTED; only posted issues can be linked.`);
    }
    change.storeIssueId = issue.id;
    change.updatedBy = userId ?? null;
    await this.changeRepo.save(change);
    return this.lifeDetail(companyId, changeId);
  }

  async lifeDetail(companyId: string, changeId: string): Promise<any> {
    const change = await this.changeRepo.findOne({
      where: { id: changeId, companyId },
      relations: ['machine', 'component', 'component.item', 'component.uom', 'jobCard', 'storeIssue', 'changedByUser'],
    });
    if (!change || !change.isActive) throw new NotFoundException(`Change '${changeId}' not found in this company`);
    const counters = await fetchLiveMachineCounters(this.changeRepo.manager, companyId, [change.machineId], [change]);
    const derived = counters.get(change.machineId) ?? 0;
    const used = computeChangeCumulativeLife(change, counters);
    const expected = numOrNull((change.component as any)?.expectedLifeQuantity);
    return {
      ...change,
      machine: change.machine,
      component: change.component,
      jobCard: change.jobCard,
      storeIssue: change.storeIssue,
      lifecycle: {
        active: change.closedAt === null,
        derivedCounter: derived,
        usedByInstalled: used,
        remainingByInstalled: expected !== null ? Math.max(0, expected - used) : null,
      },
    };
  }

  // ─── Tool Life History / Report ────────────────────────────────────────────

  async lifeReport(
    companyId: string,
    query: {
      machineId?: string;
      componentId?: string;
      dispositionType?: string;
      conditionStatus?: string;
      from?: string;
      to?: string;
      status?: string;
      search?: string;
      page?: number;
      limit?: number;
    } = {},
  ): Promise<{
    data: any[];
    total: number;
    page: number;
    limit: number;
    summary: {
      installs: number;
      active: number;
      standby: number;
      closed: number;
      withDisposition: number;
      totalProductionLife: number;
      avgLife: number | null;
      minLife: number | null;
      maxLife: number | null;
    };
  }> {
    const {
      machineId,
      componentId,
      dispositionType,
      conditionStatus,
      from,
      to,
      status,
      search,
      page = 1,
      limit = 50,
    } = query || {};

    const qb = this.changeRepo.createQueryBuilder('cc');
    const canNarrowSelect =
      typeof (qb as any).leftJoin === 'function' &&
      typeof (qb as any).select === 'function' &&
      typeof (qb as any).addSelect === 'function';

    if (canNarrowSelect) {
      qb.select(['cc'])
        .leftJoin('cc.machine', 'machine')
        .addSelect(['machine.id', 'machine.machineCode', 'machine.machineNumber', 'machine.name'])
        .leftJoin('cc.component', 'component')
        .addSelect(['component.id', 'component.componentCode', 'component.componentName', 'component.componentType', 'component.expectedLifeQuantity', 'component.minThreshold', 'component.maxThreshold', 'component.uomId', 'component.itemId', 'component.autoPmOnLifeEnd'])
        .leftJoin('component.uom', 'componentUom')
        .addSelect(['componentUom.id', 'componentUom.code'])
        .leftJoin('cc.jobCard', 'jobCard')
        .addSelect(['jobCard.id', 'jobCard.jobCardNo'])
        .leftJoin('cc.storeIssue', 'storeIssue')
        .addSelect(['storeIssue.id', 'storeIssue.issueNumber', 'storeIssue.operatorName', 'storeIssue.shiftInchargeName', 'storeIssue.issuedByName']);
    } else {
      qb.leftJoinAndSelect('cc.machine', 'machine')
        .leftJoinAndSelect('cc.component', 'component')
        .leftJoinAndSelect('component.uom', 'componentUom')
        .leftJoinAndSelect('cc.jobCard', 'jobCard')
        .leftJoinAndSelect('cc.storeIssue', 'storeIssue');
    }

    qb.where('cc.companyId = :companyId', { companyId })
      .andWhere('cc.isActive = true');

    if (machineId) qb.andWhere('cc.machineId = :machineId', { machineId });
    if (componentId) qb.andWhere('cc.componentId = :componentId', { componentId });
    if (dispositionType) qb.andWhere('cc.dispositionType = :dispositionType', { dispositionType });
    if (conditionStatus) qb.andWhere('cc.conditionStatus = :conditionStatus', { conditionStatus });
    if (from) qb.andWhere('cc.changeDate >= :from', { from });
    if (to) qb.andWhere('cc.changeDate <= :to', { to });
    // A returned tool has a closed production window but remains reusable.
    const reusable = "(cc.lifecycleStatus = 'STANDBY' OR COALESCE(cc.dispositionType, '') = 'RETURN_TO_STORE' OR COALESCE(cc.dispositionNote, '') = 'Holding (Reusable)')";
    if (status === 'ACTIVE') qb.andWhere(`cc.closedAt IS NULL AND NOT ${reusable}`);
    if (status === 'STANDBY' || status === 'HOLDING') qb.andWhere(reusable);
    if (status === 'CLOSED') qb.andWhere(`cc.closedAt IS NOT NULL AND NOT ${reusable}`);
    if (search) {
      qb.andWhere(
        '(component.componentCode ILIKE :search OR component.componentName ILIKE :search OR cc.newToolCode ILIKE :search OR cc.oldToolCode ILIKE :search OR machine.machineCode ILIKE :search OR machine.name ILIKE :search OR cc.dispositionType ILIKE :search)',
        { search: `%${search}%` },
      );
    }

    const total = await qb.getCount();
    qb.orderBy('cc.changeDate', 'DESC').addOrderBy('cc.changedAt', 'DESC').addOrderBy('cc.id', 'DESC');
    qb.skip((page - 1) * limit).take(limit);
    const changes = await qb.getMany();

    // Derive live counters for any ACTIVE rows included in the report so current life is always live
    const activeMachineIds = changes.filter((c) => c.closedAt === null).map((c) => c.machineId);
    const [liveCounters, lifeSpecs] = await Promise.all([
      fetchLiveMachineCounters(this.changeRepo.manager, companyId, activeMachineIds, changes),
      fetchComponentLifeSpecs(this.changeRepo.manager, companyId),
    ]);

    const data = changes.map((c) => {
      const installCounter = numOrNull(c.productionCounterAfter);
      const removalCounter = numOrNull(c.productionCounterBefore);
      const lifeSpec = resolveComponentLifeSpec(c, lifeSpecs);
      const expected = lifeSpec.expectedLifeQuantity;
      const priorAccumulated = numOrNull(c.accumulatedLifeBeforeCurrentSession) ?? 0;
      const holding = c.lifecycleStatus === ToolLifecycleStatus.STANDBY ||
        c.dispositionType === 'RETURN_TO_STORE' || c.dispositionNote === 'Holding (Reusable)';
      const effectiveStatus = holding ? 'HOLDING' : c.closedAt ? ToolLifecycleStatus.CLOSED : ToolLifecycleStatus.ACTIVE;
      const productionLife = computeChangeCumulativeLife(c, liveCounters);
      const lifeProgressPct =
        expected !== null && expected > 0 ? Number(((productionLife / expected) * 100).toFixed(1)) : null;
      const sessions = Array.isArray(c.mountingSessions) ? c.mountingSessions : [];

      return {
        id: c.id,
        machineId: c.machineId,
        machine: c.machine
          ? { id: c.machine.id, machineCode: c.machine.machineCode, machineNumber: c.machine.machineNumber, name: c.machine.name }
          : null,
        componentId: c.componentId,
        component: c.component
          ? {
              id: c.component.id,
              componentCode: c.component.componentCode,
              componentName: c.component.componentName,
              componentType: c.component.componentType,
              expectedLifeQuantity: expected,
              minThreshold: lifeSpec.minThreshold,
              maxThreshold: lifeSpec.maxThreshold,
              uomCode: (c.component as any)?.uom?.code ?? null,
            }
          : null,
        toolCode: c.newToolCode,
        slotLabel: c.slotLabel ?? null,
        newToolDescription: c.newToolDescription,
        oldToolCode: c.oldToolCode,
        installDate: c.changeDate,
        installTime: c.changeTime,
        removeDate: c.closedAt ? pktDay(new Date(c.closedAt)) : null,
        installCounter,
        removalCounter,
        productionLife,
        lifeProgressPct,
        accumulatedLifeBeforeCurrentSession: priorAccumulated,
        sessionCount: sessions.length || 1,
        mountingSessions: sessions,
        conditionStatus: c.conditionStatus,
        dispositionType: c.dispositionType,
        dispositionNote: c.dispositionNote,
        reason: c.reason,
        remarks: c.remarks,
        status: effectiveStatus,
        canRemount: c.lifecycleStatus === ToolLifecycleStatus.STANDBY,
        unitCost: numOrNull(c.unitCost),
        closedAt: c.closedAt,
        jobCardNo: (c.jobCard as any)?.jobCardNo ?? (c.jobCard as any)?.code ?? null,
        storeIssueNumber: (c.storeIssue as any)?.issueNumber ?? null,
        storeIssueId: c.storeIssueId,
        operatorName: c.lastOperatorName || (c.storeIssue as any)?.operatorName || null,
        shiftInchargeName: c.lastShiftInchargeName || (c.storeIssue as any)?.shiftInchargeName || null,
        issuedByName: (c.storeIssue as any)?.issuedByName ?? null,
        changedAt: c.changedAt,
        changedBy: c.changedBy,
        componentType: (c.component as any)?.componentType,
      };
    });

    const lives = data.map((r) => r.productionLife).filter((v): v is number => v !== null);
    return {
      data,
      total,
      page,
      limit,
      summary: {
        installs: data.length,
        active: data.filter((r) => r.status === ToolLifecycleStatus.ACTIVE).length,
        standby: data.filter((r) => r.status === 'HOLDING').length,
        closed: data.filter((r) => r.status === ToolLifecycleStatus.CLOSED).length,
        withDisposition: data.filter((r) => r.dispositionType).length,
        totalProductionLife: lives.length ? Number(lives.reduce((a, b) => a + b, 0).toFixed(4)) : 0,
        avgLife: lives.length ? Number((lives.reduce((a, b) => a + b, 0) / lives.length).toFixed(4)) : null,
        minLife: lives.length ? Math.min(...lives) : null,
        maxLife: lives.length ? Math.max(...lives) : null,
      },
    };
  }

  // ─── Multi-item breakdown ──────────────────────────────────────────────────

  async listComponentItems(componentId: string, companyId: string): Promise<MachineComponentItem[]> {
    await this.assertComponentOwner(companyId, componentId);
    return this.componentItemRepo.find({
      where: { componentId, companyId, isActive: true },
      relations: ['item', 'uom'],
      order: { createdAt: 'ASC' as const },
    });
  }

  async addComponentItem(
    componentId: string,
    dto: CreateComponentItemDto,
    companyId: string,
    userId?: string,
  ): Promise<MachineComponentItem> {
    const component = await this.assertComponentOwner(companyId, componentId);
    const itemId = await this.assertItem(companyId, dto.itemId);
    const uomId = dto.uomId ? await this.assertUom(dto.uomId) : null;

    const clash = await this.componentItemRepo.findOne({
      where: { companyId, componentId, itemId, isActive: true },
    });
    if (clash) {
      throw new ConflictException(`Item '${dto.itemId}' is already a breakdown line of '${component.componentCode}'.`);
    }

    const line = this.componentItemRepo.create({
      companyId,
      componentId,
      itemId,
      quantity: String(dto.quantity),
      uomId,
      notes: dto.notes?.trim() || null,
      createdBy: userId ?? null,
      updatedBy: userId ?? null,
    });
    const saved = await this.componentItemRepo.save(line);
    return (await this.componentItemRepo.findOne({
      where: { id: saved.id, companyId },
      relations: ['item', 'uom'],
    })) as MachineComponentItem;
  }

  async updateComponentItem(
    componentId: string,
    itemId: string,
    dto: UpdateComponentItemDto,
    companyId: string,
    userId?: string,
  ): Promise<MachineComponentItem> {
    const existing = await this.componentItemRepo.findOne({
      where: { id: itemId, componentId, companyId, isActive: true },
    });
    if (!existing) throw new NotFoundException(`Breakdown line '${itemId}' not found for this component`);
    if (dto.quantity !== undefined) existing.quantity = String(dto.quantity);
    if (dto.uomId !== undefined) {
      existing.uomId = dto.uomId ? await this.assertUom(dto.uomId) : null;
    }
    if (dto.notes !== undefined) existing.notes = dto.notes?.trim() || null;
    existing.updatedBy = userId ?? null;
    const saved = await this.componentItemRepo.save(existing);
    return (await this.componentItemRepo.findOne({
      where: { id: saved.id, companyId },
      relations: ['item', 'uom'],
    })) as MachineComponentItem;
  }

  async removeComponentItem(componentId: string, itemId: string, companyId: string, userId?: string): Promise<void> {
    const existing = await this.componentItemRepo.findOne({
      where: { id: itemId, componentId, companyId, isActive: true },
    });
    if (!existing) throw new NotFoundException(`Breakdown line '${itemId}' not found for this component`);
    existing.isActive = false;
    existing.updatedBy = userId ?? null;
    await this.componentItemRepo.save(existing);
  }

  // ─── Disposition helpers (exposed for the controller/report) ───────────────

  getDispositionTypes(): ReadonlyArray<string> {
    return TOOL_DISPOSITION_TYPES as ReadonlyArray<string>;
  }

  // ─── Validation helpers ────────────────────────────────────────────────────

  private async findOneOwned(companyId: string, changeId: string): Promise<ComponentChange> {
    const change = await this.changeRepo.findOne({ where: { id: changeId, companyId, isActive: true } });
    if (!change) throw new NotFoundException(`Change '${changeId}' not found in this company`);
    return change;
  }

  private async assertMachineActive(companyId: string, machineId: string): Promise<Machine> {
    const machine = await this.machineRepo.findOne({ where: { id: machineId, companyId } });
    if (!machine || !machine.isActive) throw new NotFoundException(`Machine '${machineId}' not found in this company`);
    if (machine.status !== 'ACTIVE') throw new BadRequestException(`Machine '${machine.machineCode}' is not ACTIVE`);
    return machine;
  }

  private async assertComponentOnMachine(companyId: string, machineId: string, componentId: string): Promise<MachineComponent> {
    const component = await this.componentRepo.findOne({
      where: { id: componentId, companyId, isActive: true },
      relations: ['machine'],
    });
    if (!component) throw new NotFoundException(`Component '${componentId}' not found in this company`);
    if (!componentSupportsMachine(component, machineId)) {
      throw new BadRequestException(
        `Component '${component.componentCode}' is not assigned to the selected machine. Assign the machine in Tool & Component Setup first.`,
      );
    }
    return component;
  }

  private async assertComponentOwner(companyId: string, componentId: string): Promise<MachineComponent> {
    const component = await this.componentRepo.findOne({
      where: { id: componentId, companyId, isActive: true },
    });
    if (!component) throw new NotFoundException(`Component '${componentId}' not found in this company`);
    return component;
  }

  private async assertJobCard(companyId: string, jobCardId: string): Promise<void> {
    const jobCard = await this.jobCardRepo.findOne({ where: { id: jobCardId, companyId } });
    if (!jobCard || !jobCard.isActive) throw new NotFoundException(`Job Card '${jobCardId}' not found in this company`);
  }

  private async assertStoreIssue(companyId: string, storeIssueId: string): Promise<void> {
    const issue = await this.materialIssueRepo.findOne({ where: { id: storeIssueId, companyId } });
    if (!issue) throw new NotFoundException(`Material issue '${storeIssueId}' not found in this company`);
    if (issue.status !== 'POSTED') throw new BadRequestException(`Material issue '${issue.issueNumber}' is not POSTED`);
  }

  private async assertItem(companyId: string, itemId: string): Promise<string> {
    const item = await this.itemRepo.findOne({ where: { id: itemId, companyId } });
    if (!item || !item.isActive) throw new NotFoundException(`Item '${itemId}' not found in this company`);
    return item.id;
  }

  private async assertUom(uomId: string): Promise<string> {
    const uom = await this.uomRepo.findOne({ where: { id: uomId } });
    if (!uom) throw new NotFoundException(`UOM '${uomId}' not found`);
    if (uom.status !== 'ACTIVE') throw new BadRequestException(`UOM '${uom.code}' is not ACTIVE`);
    return uom.id;
  }

  /** Public utility (used by specs) — raw component changes of a machine for counter checks. */
  async rawChangesForMachine(companyId: string, machineId: string): Promise<ComponentChange[]> {
    return this.changeRepo.find({
      where: { companyId, machineId, isActive: true },
      order: { changeDate: 'ASC' as const },
    });
  }

  /**
   * Recalculates and persists install counters (`production_counter_after`), `change_date`,
   * `mounting_sessions` window counters/production, and cumulative `production_since_previous`
   * across Store-Issue-linked and active/standby/closed `component_changes` using explicit
   * SIN windows include the issue date and end before the replacement date.
   */
  async recalculateLinkedToolRuns(options?: {
    companyId?: string;
    storeIssueId?: string;
  }): Promise<{ scanned: number; updated: number; details: Array<{ id: string; issueNumber: string | null; changeDate: string; oldAfter: number | null; newAfter: number; oldLife: number | null; newLife: number }> }> {
    if (typeof this.changeRepo?.manager?.query !== 'function') {
      return { scanned: 0, updated: 0, details: [] };
    }

    const clauses: string[] = [
      'cc.is_active = TRUE',
      "(cc.store_issue_id IS NOT NULL OR cc.closed_at IS NULL OR jsonb_array_length(COALESCE(cc.mounting_sessions, '[]'::jsonb)) > 0)",
    ];
    const params: any[] = [];
    if (options?.companyId) {
      params.push(options.companyId);
      clauses.push(`cc.company_id = $${params.length}`);
    }
    if (options?.storeIssueId) {
      params.push(options.storeIssueId);
      clauses.push(`cc.store_issue_id = $${params.length}`);
    }

    const rows: Array<{
      id: string;
      company_id: string;
      machine_id: string;
      change_date: string;
      store_issue_id: string | null;
      sin_date: string | null;
      issue_number: string | null;
      closed_at: Date | null;
      lifecycle_status: string;
      production_counter_after: string | number | null;
      production_counter_before: string | number | null;
      accumulated_life_before_current_session: string | number | null;
      production_since_previous: string | number | null;
      mounting_sessions: any;
    }> = await this.changeRepo.manager.query(
      `SELECT cc.id,
              cc.company_id,
              cc.machine_id,
              cc.change_date::text AS change_date,
              cc.store_issue_id,
              mi.issue_date::date::text AS sin_date,
              mi.issue_number,
              cc.closed_at,
              cc.lifecycle_status,
              cc.production_counter_after,
              cc.production_counter_before,
              cc.accumulated_life_before_current_session,
              cc.production_since_previous,
              cc.mounting_sessions
         FROM component_changes cc
         LEFT JOIN material_issues mi ON mi.id = cc.store_issue_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY cc.change_date ASC, cc.changed_at ASC`,
      params,
    );

    const queryWindowStats = async (
      companyId: string,
      machineId: string,
      startDate: string,
      endDate: string | null,
    ): Promise<{ counterAtStart: number; counterAtEnd: number; windowProduction: number }> => {
      const wRows: Array<{ counter_at_start: string | number; counter_at_end: string | number; window_prod: string | number }> =
        await this.changeRepo.manager.query(
          `SELECT
             COALESCE(SUM(CASE WHEN entry_date <= $3 THEN actual_quantity ELSE 0 END), 0)::numeric(19,4) AS counter_at_start,
             COALESCE(SUM(CASE WHEN ($4::date IS NULL OR entry_date <= $4::date) THEN actual_quantity ELSE 0 END), 0)::numeric(19,4) AS counter_at_end,
             COALESCE(SUM(CASE WHEN entry_date > $3 AND ($4::date IS NULL OR entry_date <= $4::date) THEN actual_quantity ELSE 0 END), 0)::numeric(19,4) AS window_prod
             FROM production_entries
            WHERE company_id = $1
              AND machine_id = $2
              AND is_active = TRUE
              AND deleted_at IS NULL`,
          [companyId, machineId, startDate, endDate],
        );
      return {
        counterAtStart: Number(wRows?.[0]?.counter_at_start || 0),
        counterAtEnd: Number(wRows?.[0]?.counter_at_end || 0),
        windowProduction: Number(wRows?.[0]?.window_prod || 0),
      };
    };

    const details: Array<{
      id: string;
      issueNumber: string | null;
      changeDate: string;
      oldAfter: number | null;
      newAfter: number;
      oldLife: number | null;
      newLife: number;
    }> = [];

    for (const r of rows || []) {
      const sessions = Array.isArray(r.mounting_sessions) ? r.mounting_sessions.map((s: any) => ({ ...s })) : [];
      const isSingleSession = sessions.length <= 1;
      const targetDate = (r.store_issue_id && isSingleSession && r.sin_date)
        ? String(r.sin_date).slice(0, 10)
        : String(r.change_date).slice(0, 10);
      const oldDate = String(r.change_date).slice(0, 10);
      const oldAfter = numOrNull(r.production_counter_after);
      const oldLife = numOrNull(r.production_since_previous);
      const isActive =
        !r.closed_at &&
        r.lifecycle_status !== ToolLifecycleStatus.STANDBY &&
        r.lifecycle_status !== ToolLifecycleStatus.CLOSED;

      let sessionsChanged = false;
      let newAfter = oldAfter ?? 0;
      let newBefore = numOrNull(r.production_counter_before);
      let newAccumulatedBeforeCurrent = numOrNull(r.accumulated_life_before_current_session) ?? 0;
      let newLife = oldLife ?? 0;

      if (sessions.length > 1) {
        // Multi-session path: sum production strictly inside each session's [mountedAt, unmountedAt] window
        let priorSum = 0;
        let activeWindowProd = 0;
        for (let idx = 0; idx < sessions.length; idx++) {
          const s = sessions[idx];
          const sMachId = s.machineId || r.machine_id;
          const mountDay = String(s.mountedAt || targetDate).slice(0, 10);
          const sStart = idx === 0 && r.store_issue_id ? previousDay(mountDay) : mountDay;
          const closeDay = r.closed_at ? pktDay(new Date(r.closed_at)) : null;
          const unmounted = s.unmountedAt ? String(s.unmountedAt).slice(0, 10) : null;
          const sEnd = closeDay && (!unmounted || closeDay < unmounted) ? closeDay : unmounted;
          const w = await queryWindowStats(r.company_id, sMachId, sStart, sEnd);
          const sessionProd = Number(w.windowProduction.toFixed(4));
          if (
            Number(s.startCounter) !== w.counterAtStart ||
            (sEnd && Number(s.endCounter) !== w.counterAtEnd) ||
            Number(s.sessionProduction) !== sessionProd
          ) {
            s.startCounter = w.counterAtStart;
            if (sEnd) s.endCounter = w.counterAtEnd;
            s.sessionProduction = sessionProd;
            sessionsChanged = true;
          }
          if (idx === sessions.length - 1 && isActive && !sEnd) {
            newAfter = w.counterAtStart;
            activeWindowProd = sessionProd;
          } else {
            priorSum = Number((priorSum + sessionProd).toFixed(4));
            if (idx === sessions.length - 1 && sEnd) {
              newBefore = w.counterAtEnd;
            }
          }
        }
        newAccumulatedBeforeCurrent = priorSum;
        newLife = Number((priorSum + activeWindowProd).toFixed(4));
      } else {
        // Single-session run: bounded window from mount/install date to unmount/closed date (or NOW if active)
        const closedDate = !isActive && r.closed_at ? pktDay(new Date(r.closed_at)) : null;
        const w = await queryWindowStats(r.company_id, r.machine_id, r.store_issue_id ? previousDay(targetDate) : targetDate, closedDate);

        if (r.store_issue_id) {
          newAfter = w.counterAtStart;
          newLife = Number(w.windowProduction.toFixed(4));
          if (closedDate) {
            newBefore = w.counterAtEnd;
            newAccumulatedBeforeCurrent = newLife;
          }
        } else if (isActive) {
          // Manual install without Store Issue: preserve manual installCounter when set, else derive
          const effectiveAfter = oldAfter ?? w.counterAtStart;
          newAfter = effectiveAfter;
          const priorAcc = numOrNull(r.accumulated_life_before_current_session) ?? 0;
          newLife = Number((priorAcc + Math.max(0, w.counterAtEnd - effectiveAfter)).toFixed(4));
        }

        if (r.store_issue_id && sessions.length === 1) {
          const s0 = sessions[0];
          if (closedDate && (Number(s0.endCounter) !== newBefore || Number(s0.sessionProduction) !== newLife)) {
            s0.endCounter = newBefore;
            s0.sessionProduction = newLife;
            sessionsChanged = true;
          }
          const timePart = typeof s0.mountedAt === 'string' && s0.mountedAt.includes('T')
            ? s0.mountedAt.slice(10)
            : 'T00:00:00';
          const expectedMountedAt = `${targetDate}${timePart}`;
          const expectedReason = isActive && r.issue_number ? `Issued via ${r.issue_number}` : s0.reason;
          if (
            s0.mountedAt !== expectedMountedAt ||
            Number(s0.startCounter) !== newAfter ||
            (expectedReason && s0.reason !== expectedReason)
          ) {
            s0.mountedAt = expectedMountedAt;
            s0.startCounter = newAfter;
            if (expectedReason) s0.reason = expectedReason;
            sessionsChanged = true;
          }
        }
      }

      const needsDateUpdate = targetDate !== oldDate;
      const needsAfterUpdate = oldAfter === null || oldAfter !== newAfter;
      const needsAccUpdate = Number(r.accumulated_life_before_current_session ?? 0) !== newAccumulatedBeforeCurrent;
      const needsLifeUpdate = oldLife === null || oldLife !== newLife;

      if (needsDateUpdate || needsAfterUpdate || needsAccUpdate || needsLifeUpdate || sessionsChanged) {
        await this.changeRepo.manager.query(
          `UPDATE component_changes
              SET change_date = $2,
                  production_counter_after = $3,
                  production_counter_before = $4,
                  accumulated_life_before_current_session = $5,
                  production_since_previous = $6,
                  mounting_sessions = $7::jsonb,
                  updated_at = NOW()
            WHERE id = $1`,
          [
            r.id,
            targetDate,
            String(newAfter),
            newBefore !== null ? String(newBefore) : null,
            String(newAccumulatedBeforeCurrent),
            String(newLife),
            JSON.stringify(sessions),
          ],
        );
        details.push({
          id: r.id,
          issueNumber: r.issue_number,
          changeDate: targetDate,
          oldAfter,
          newAfter,
          oldLife,
          newLife,
        });
      }
    }

    if (details.length > 0) {
      this.logger.log(
        `Recalculated ${details.length} tool run(s): ${details.map((d) => `${d.issueNumber || d.id} -> ${d.newLife} PCS`).join(', ')}`,
      );
    }

    return { scanned: rows?.length || 0, updated: details.length, details };
  }

  /**
   * Resolve a tool's unit cost (PKR) to snapshot on a newly mounted/issued run:
   * 1. Explicit Store Issue line unitCost (> 0)
   * 2. Component setup unitCost (> 0)
   * 3. Inventory Balance weighted average_cost / unit_cost (> 0)
   * 4. Item Master cost_price (> 0)
   * 5. Latest active GRN unit_price (> 0)
   */
  private async resolveToolSnapshotCost(
    companyId: string,
    itemId: string | null | undefined,
    component: Partial<MachineComponent> | null | undefined,
    preferredUnitCost: number | null | undefined,
  ): Promise<number> {
    if (preferredUnitCost !== null && preferredUnitCost !== undefined && Number(preferredUnitCost) > 0) {
      return Number(preferredUnitCost);
    }
    const compCost = numOrNull((component as any)?.unitCost);
    if (compCost !== null && compCost > 0) return compCost;
    if (!itemId || typeof this.changeRepo.manager?.query !== 'function') return 0;

    try {
      const rows: Array<{ cost: string | number | null }> = await this.changeRepo.manager.query(
        `SELECT COALESCE(
            (SELECT NULLIF(ib.average_cost, 0) FROM inventory_balances ib WHERE ib.company_id = $1 AND ib.item_id = $2 AND ib.status = 'ACTIVE' AND COALESCE(ib.average_cost, 0) > 0 ORDER BY ib.on_hand DESC LIMIT 1),
            (SELECT NULLIF(ib.unit_cost, 0) FROM inventory_balances ib WHERE ib.company_id = $1 AND ib.item_id = $2 AND ib.status = 'ACTIVE' AND COALESCE(ib.unit_cost, 0) > 0 ORDER BY ib.on_hand DESC LIMIT 1),
            (SELECT NULLIF(i.cost_price, 0) FROM items i WHERE i.id = $2 AND i.company_id = $1 LIMIT 1),
            (SELECT NULLIF(grl.unit_price, 0) FROM goods_receipt_lines grl JOIN goods_receipts gr ON gr.id = grl.receipt_id WHERE gr.company_id = $1 AND grl.item_id = $2 AND gr.is_active = true AND grl.is_active = true AND grl.unit_price > 0 ORDER BY COALESCE(gr.receipt_date, gr.created_at) DESC, grl.created_at DESC LIMIT 1),
            0
          ) AS cost`,
        [companyId, itemId],
      );
      return Number(rows?.[0]?.cost || 0);
    } catch {
      return 0;
    }
  }
}
