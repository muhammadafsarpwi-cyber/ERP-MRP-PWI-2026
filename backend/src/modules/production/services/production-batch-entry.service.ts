import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { assertDivisionInScope } from '../../../common/division-scope.util';
import { MachineTargetService } from '../../machine-target/services/machine-target.service';
import { pickTarget } from '../../machine-target/services/target-in-force.util';
import {
  CreateProductionBatchDto, ProductionBatchContextQueryDto, ProductionBatchDowntimeDto, ProductionBatchMachineDto,
  ProductionBatchMaterialsQueryDto, ProductionBatchRejectionDto,
} from '../dto';
import type { CreateProductionEntryDto } from '../dto';
import type { ProductionEntry } from '../entities';
import { PreparedProductionEntry, ProductionEntryCaller, ProductionEntryService } from './production-entry.service';
import { ShiftCrewService } from './shift-crew.service';

/** Lookups run side by side per batch; the rest of the connection pool stays free for other users. */
const PARALLEL_LOOKUPS = 4;
/** Below this achievement an entry needs a reason, as on the Daily Production Entry form. */
const REASON_BELOW_PCT = 70;
/** Different categories on one machine; each may be entered for every item it made. */
const MAX_REJECTION_CATEGORIES = 4;
const LONG_SHIFT_HOURS = 12;
/** A 12-hour shift is 8 duty hours plus overtime, 4 hours unless stated. */
const LONG_SHIFT_DUTY_HOURS = 8;
const LONG_SHIFT_DEFAULT_OVERTIME = 4;
const OUTPUT_ITEM_TYPES = ['WORK_IN_PROGRESS', 'SEMI_FINISHED', 'FINISHED_GOOD'];

export interface BatchStore { id: string; code: string; name: string }

export interface BatchItemInput {
  itemId: string;
  itemCode: string;
  name: string;
  uom: string;
  store: BatchStore | null;
  available: number;
  /** Material used per output unit, scrap included. */
  perUnit: number;
}

export interface BatchItemOption {
  id: string;
  itemCode: string;
  name: string;
  uom: string;
  weightPerPiece: number;
  weightPerMeter: number;
  piecesPerKg: number;
}

/** What an item consumes and the live stock of it, planned by the posting engine. */
export interface BatchItemMaterials {
  itemId: string;
  inputs: BatchItemInput[];
  /** Why this item cannot be posted, e.g. no material is mapped. */
  blockReason: string | null;
}

export interface BatchMachineTarget { targetQuantity: number; standardHours: number; uom: string }

export interface BatchMachine {
  id: string;
  machineCode: string;
  name: string;
  underMaintenance: boolean;
  /** Entries already saved for this date and shift; the machine is then read-only here. */
  entries: Array<{ id: string; entryNumber: string | null; itemName: string; actualQuantity: number; uom: string }>;
  lastItemId: string | null;
  lastOperator: string | null;
  /** Target by output item id, for the shift's standard hours. */
  targets: Record<string, BatchMachineTarget>;
}

export interface ProductionBatchContext {
  department: { id: string; name: string; divisionId: string; sectionId: string };
  shift: { id: string; code: string; name: string; plannedHours: number };
  entryDate: string;
  outputStore: BatchStore | null;
  items: BatchItemOption[];
  machines: BatchMachine[];
}

interface DepartmentRow { id: string; name: string; status: string; division_id: string | null; section_id: string | null }
interface ShiftRow { id: string; shift_code: string; name: string; planned_hours: string }
interface StoreRow { id: string; warehouse_code: string; name: string; department_id: string | null; division_id: string | null; warehouse_type: string }
interface ItemRow {
  id: string; item_code: string; name: string; base_uom_id: string; uom: string | null; wire_size_mm: string | null;
  weight_per_piece: string | null; weight_per_meter: string | null; pieces_per_kg: string | null;
  inputs: Array<{ id: string; departmentId: string | null }>;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;
const toStore = (s: StoreRow | undefined): BatchStore | null => (s ? { id: s.id, code: s.warehouse_code, name: s.name } : null);
const hasOwnScreen = (departmentName: string): boolean => /spoke\s*packing|cutting/i.test(departmentName);

/** Runs `work` over `rows` with at most `limit` in flight, keeping the order. */
async function mapLimit<T, R>(rows: T[], limit: number, work: (row: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(rows.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, rows.length) }, async () => {
    while (next < rows.length) {
      const index = next;
      next += 1;
      results[index] = await work(rows[index], index);
    }
  }));
  return results;
}

/**
 * Production Entry 2028 (Crystal Fast Sheet): a whole department's shift on one
 * sheet. Every machine is validated and posted by `ProductionEntryService`, the
 * same code a single Daily Production Entry runs, so targets, stock and reports
 * cannot differ. This service only adds the department view and the one
 * transaction around all machines.
 */
@Injectable()
export class ProductionBatchEntryService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly entryService: ProductionEntryService,
    private readonly machineTargetService: MachineTargetService,
    private readonly crewService: ShiftCrewService,
  ) {}

  /**
   * Machines, targets and items of a department for one date and shift. Reads
   * only. Stock comes from `getMaterials`, which is slower: the sheet opens
   * first and the stock badges follow.
   */
  async getContext(companyId: string, query: ProductionBatchContextQueryDto, allowedDivisionIds?: string[]): Promise<ProductionBatchContext> {
    const entryDate = query.entryDate.slice(0, 10);
    const { department, shift } = await this.loadHeader(companyId, query, allowedDivisionIds);
    const [machines, items, stores, entries, lastItems, lastOperators] = await Promise.all([
      this.dataSource.query(
        `SELECT id, machine_code, machine_name AS name, status FROM machines
          WHERE company_id = $1 AND department_id = $2 AND is_active = true AND status IN ('ACTIVE', 'MAINTENANCE')`,
        [companyId, department.id],
      ) as Promise<Array<{ id: string; machine_code: string; name: string; status: string }>>,
      this.loadItems(companyId, department.id),
      this.loadStores(companyId),
      this.loadEntries(companyId, department.id, shift.id, entryDate),
      this.loadLastEntries(companyId, department.id, entryDate),
      this.loadLastEntries(companyId, department.id, entryDate, shift.id),
    ]);
    machines.sort((a, b) => a.machine_code.localeCompare(b.machine_code, undefined, { numeric: true }));
    const targets = await this.machineTargetService.findTargetsInForce(companyId, shift.id, entryDate, machines.map((m) => m.id));

    return {
      department: { id: department.id, name: department.name, divisionId: department.division_id!, sectionId: department.section_id! },
      shift: { id: shift.id, code: shift.shift_code.trim(), name: shift.name.trim(), plannedHours: Number(shift.planned_hours) },
      entryDate,
      outputStore: toStore(this.outputStore(stores, department)),
      items: items.map((i) => ({
        id: i.id,
        itemCode: i.item_code,
        name: i.name,
        uom: i.uom ?? '',
        weightPerPiece: Number(i.weight_per_piece) || 0,
        weightPerMeter: Number(i.weight_per_meter) || 0,
        piecesPerKg: Number(i.pieces_per_kg) || 0,
      })),
      machines: machines.map((m) => {
        const inForce = targets.get(m.id) ?? [];
        const byItem: Record<string, BatchMachineTarget> = {};
        for (const item of items) {
          const picked = pickTarget(inForce, item.id, item.inputs.map((i) => i.id))?.target;
          if (picked) {
            byItem[item.id] = {
              targetQuantity: Number(picked.targetQuantity),
              standardHours: Number(picked.standardHours),
              uom: picked.uom?.code ?? item.uom ?? '',
            };
          }
        }
        const last = lastItems.get(m.id)?.item_id;
        return {
          id: m.id,
          machineCode: m.machine_code,
          name: m.name,
          underMaintenance: m.status === 'MAINTENANCE',
          entries: entries
            .filter((e) => this.isEntryOf(e, m))
            .map((e) => ({
              id: e.id, entryNumber: e.entry_number, itemName: e.item_name, actualQuantity: Number(e.actual_quantity), uom: e.uom,
            })),
          lastItemId: items.some((i) => i.id === last) ? last! : null,
          lastOperator: lastOperators.get(m.id)?.operator_name ?? null,
          targets: byItem,
        };
      }),
    };
  }

  /** Materials and live stock behind items of one department. Reads only. */
  async getMaterials(companyId: string, query: ProductionBatchMaterialsQueryDto, allowedDivisionIds?: string[]): Promise<BatchItemMaterials[]> {
    const department = await this.loadDepartment(query.departmentId, allowedDivisionIds);
    const [items, stores] = await Promise.all([this.loadItems(companyId, department.id), this.loadStores(companyId)]);
    return this.loadMaterials(companyId, items.filter((i) => query.itemIds.includes(i.id)), stores, department);
  }

  /** Saves and posts every machine of the sheet, or none of them. */
  async createBatch(dto: CreateProductionBatchDto, caller: ProductionEntryCaller): Promise<ProductionEntry[]> {
    const { companyId, userId, allowedDivisionIds } = caller;
    const entryDate = dto.entryDate.slice(0, 10);
    const { department, shift } = await this.loadHeader(companyId, dto, allowedDivisionIds);
    const machineIds = dto.machines.map((m) => m.machineId);
    if (new Set(machineIds).size !== machineIds.length) throw new BadRequestException('Each machine can appear only once on the sheet.');

    const [machineRows, items, stores, existing, crew] = await Promise.all([
      this.dataSource.query(
        'SELECT id, machine_code FROM machines WHERE company_id = $1 AND department_id = $2 AND id = ANY($3::uuid[])',
        [companyId, department.id, machineIds],
      ) as Promise<Array<{ id: string; machine_code: string }>>,
      this.loadItems(companyId, department.id),
      this.loadStores(companyId),
      this.loadEntries(companyId, department.id, shift.id, entryDate),
      dto.crewOperatorIds && this.crewService.membersOf(companyId, dto.crewOperatorIds),
    ]);
    if (machineRows.length !== machineIds.length) {
      throw new BadRequestException(`A selected machine does not belong to ${department.name}. Reload the sheet.`);
    }
    // Machine order is also the lock order of the shared material balances.
    const machines = machineRows
      .map((m) => ({ ...m, line: dto.machines.find((l) => l.machineId === m.id)! }))
      .sort((a, b) => a.machine_code.localeCompare(b.machine_code, undefined, { numeric: true }));

    const checked = await mapLimit(machines, PARALLEL_LOOKUPS, async (m) => {
      try {
        this.assertNotEntered(existing, m);
        const entryDto = this.toEntryDto(dto, m.line, { department, shift, entryDate, items, stores, machineCode: m.machine_code });
        const prepared = await this.entryService.prepareEntry(entryDto, caller, {
          withoutNumber: true, overtimeStated: m.line.overtimeHours !== undefined,
        });
        this.completeLines(prepared, Boolean(m.line.remarks?.trim() || m.line.downtimes?.length));
        return { code: m.machine_code, prepared };
      } catch (err) {
        return { code: m.machine_code, error: this.entryService.toUpdateHttpError(err, m.machine_code) };
      }
    });
    this.throwIfRejected(checked);

    const saved = await this.dataSource.transaction(async (manager) => {
      await this.lockSheet(manager, [companyId, department.id, entryDate, shift.id]);
      // Another sheet may have been committed since the check above.
      const current = await this.loadEntries(companyId, department.id, shift.id, entryDate, manager);
      this.throwIfRejected(machines.map((m) => {
        try {
          this.assertNotEntered(current, m);
          return { code: m.machine_code };
        } catch (error) {
          return { code: m.machine_code, error };
        }
      }));
      const rows: ProductionEntry[] = [];
      for (const { code, prepared } of checked) {
        try {
          rows.push(await this.entryService.postPreparedEntry(manager, prepared!, caller, true));
        } catch (err) {
          this.throwIfRejected([{ code, error: this.entryService.toUpdateHttpError(err, code) }]);
        }
      }
      // Numbered last: a number is only visible to others once committed, so
      // claiming it early would block every other entry while this batch posts.
      if (crew) await this.crewService.write(manager, dto, crew, this.overtimeOf(dto, shift), caller);
      await this.entryService.assignEntryNumbers(manager, companyId, rows);
      return rows;
    });

    await mapLimit(saved, PARALLEL_LOOKUPS, (entry) => this.entryService.finishSavedEntry(entry, companyId, userId));
    return saved;
  }

  /**
   * One sheet per department, date and shift posts at a time. A second one is
   * refused at once instead of holding a connection until the first is done.
   * The lock ends with the transaction.
   */
  private async lockSheet(manager: EntityManager, key: string[]): Promise<void> {
    const [{ locked }]: Array<{ locked: boolean }> = await manager.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked', [`production-batch|${key.join('|')}`],
    );
    if (!locked) {
      throw new ConflictException('This department and shift is already being posted. Wait a minute, then go back to Shift and press Next to see the saved machines.');
    }
  }

  private assertNotEntered(entries: Array<{ machine_id: string | null; machine_no: string | null }>, machine: { id: string; machine_code: string }): void {
    if (entries.some((e) => this.isEntryOf(e, machine))) {
      throw new ConflictException('already has an entry for this date and shift. Edit it in Daily Production Entry.');
    }
  }

  // ─── Sheet line → standard entry ────────────────────────────────────────────

  /** Hours past the 8 duty hours: what was typed, else the usual 4 of a 12-hour shift. */
  private overtimeOf(dto: CreateProductionBatchDto, shift: ShiftRow): number {
    return Number(dto.overtimeHours) || (Number(shift.planned_hours) >= LONG_SHIFT_HOURS ? LONG_SHIFT_DEFAULT_OVERTIME : 0);
  }

  private toEntryDto(
    dto: CreateProductionBatchDto,
    line: ProductionBatchMachineDto,
    ctx: { department: DepartmentRow; shift: ShiftRow; entryDate: string; items: ItemRow[]; stores: StoreRow[]; machineCode: string },
  ): CreateProductionEntryDto {
    const lineItems = line.items.map((l) => {
      const item = ctx.items.find((i) => i.id === l.itemId);
      if (!item) throw new BadRequestException(`select an active item of ${ctx.department.name}.`);
      return item;
    });
    if (new Set(lineItems.map((i) => i.id)).size !== lineItems.length) throw new BadRequestException('the same item is entered twice.');
    if (lineItems.some((i) => i.base_uom_id !== lineItems[0].base_uom_id)) {
      throw new BadRequestException('items with different units cannot share one entry.');
    }

    const planned = Number(ctx.shift.planned_hours);
    const isLongShift = planned >= LONG_SHIFT_HOURS;
    const overtimeHours = line.overtimeHours ?? this.overtimeOf(dto, ctx.shift);
    const worked = (isLongShift ? LONG_SHIFT_DUTY_HOURS : planned) + overtimeHours;
    // A machine that states its own overtime runs its whole shift without any.
    const available = line.overtimeHours === undefined ? worked : Math.max(planned, worked);
    const downtimes = this.toDowntimeLines([...(dto.commonDowntime ? [dto.commonDowntime] : []), ...(line.downtimes ?? [])]);
    const downtimeHours = round2(downtimes.reduce((sum, d) => sum + d.downtimeHours, 0));
    if (downtimeHours > available) {
      throw new BadRequestException(`downtime (${downtimeHours} h) is longer than the shift (${round2(available)} h).`);
    }
    const runningHours = round2(available - downtimeHours);
    const actualQuantity = line.items.reduce((sum, l) => sum + l.actualQuantity, 0);
    const rejections = line.rejections ?? [];
    const scrapQuantity = round4(rejections.reduce((sum, r) => sum + r.quantity, 0));
    if (rejections.some((r) => r.itemId && !line.items.some((l) => l.itemId === r.itemId))) {
      throw new BadRequestException('rejection is entered for an item that is not on this machine.');
    }
    const categories = this.byCategory(rejections);
    if (categories.length > MAX_REJECTION_CATEGORIES) {
      throw new BadRequestException(`use up to ${MAX_REJECTION_CATEGORIES} different rejection categories.`);
    }
    if (runningHours <= 0 && (actualQuantity > 0 || scrapQuantity > 0)) {
      throw new BadRequestException('has output but is down for the whole shift. Correct the downtime or the output.');
    }

    const outputStore = this.outputStore(ctx.stores, ctx.department);
    if (runningHours > 0 && !outputStore) throw new BadRequestException(`no active store is linked to ${ctx.department.name}.`);
    const { sourceStoreId, componentWarehouses } = this.inputStores(ctx.stores, ctx.department, lineItems);
    const wireSize = Number(lineItems[0].wire_size_mm);
    // Same remark the entry form writes: the operator's reason, then the downtime reasons.
    const remarks = [...new Set([line.remarks?.trim(), ...downtimes.map((d) => d.downtimeReason)].filter(Boolean))].join(' | ');

    return {
      divisionId: ctx.department.division_id!,
      sectionId: ctx.department.section_id!,
      departmentId: ctx.department.id,
      entryDate: ctx.entryDate,
      shiftId: ctx.shift.id,
      machineId: line.machineId,
      machineNo: ctx.machineCode,
      operatorName: line.operatorName,
      supervisorName: dto.supervisorName?.trim() || null,
      coilSize: wireSize > 0 ? `${wireSize.toFixed(2)} mm` : null,
      itemId: lineItems[0].id,
      // Quantities are typed in the item's unit: the engine refuses a target in another one.
      uomId: lineItems[0].base_uom_id,
      actualQuantity: round4(actualQuantity),
      scrapQuantity,
      processScrapKg: line.processScrapKg ?? 0,
      rejectionRemarks: this.rejectionText(categories, lineItems[0].uom ?? '') || undefined,
      runningHours,
      overtimeHours,
      downtimeHours,
      remarks: remarks || null,
      postToInventory: true,
      warehouseId: outputStore?.id ?? null,
      rawMaterialWarehouseId: sourceStoreId,
      componentWarehouses,
      // Each item carries its own rejection, so the engine issues that item's material for it.
      items: line.items.map((l, i) => ({
        lineNumber: i + 1, itemId: l.itemId, actualQuantity: l.actualQuantity,
        scrapQuantity: round4(rejections.reduce((sum, r) => sum + ((r.itemId ?? line.items[0].itemId) === l.itemId ? r.quantity : 0), 0)),
      })),
      downtimes,
    };
  }

  /** Minutes to hours with 2 decimals; the rounded lines still add up to the rounded total. */
  private toDowntimeLines(rows: ProductionBatchDowntimeDto[]) {
    let minutes = 0;
    return rows.map((row, i) => {
      const before = round2(minutes / 60);
      minutes += row.minutes;
      return {
        lineNumber: i + 1,
        downtimeReasonId: row.downtimeReasonId ?? null,
        downtimeReason: row.downtimeReason.trim(),
        downtimeHours: round2(round2(minutes / 60) - before),
      };
    });
  }

  /** One row per category: the same one on two items counts once. */
  private byCategory(rows: ProductionBatchRejectionDto[]): Array<{ category: string; quantity: number }> {
    const totals = new Map<string, { category: string; quantity: number }>();
    for (const row of rows) {
      const category = row.category.replace(/\|/g, '/').trim();
      const known = totals.get(category.toLowerCase()) ?? { category, quantity: 0 };
      totals.set(category.toLowerCase(), { ...known, quantity: round4(known.quantity + row.quantity) });
    }
    return [...totals.values()];
  }

  /** "Head Crack" for one category, "Head Crack (12 PCS), Bent Wire (8 PCS)" for several. */
  private rejectionText(rows: Array<{ category: string; quantity: number }>, uom: string): string {
    if (rows.length <= 1) return rows[0]?.category ?? '';
    return rows.map((r) => `${r.category} (${round2(r.quantity)} ${uom})`).join(', ');
  }

  /**
   * Fills in what only the resolved target knows, then applies the low-output
   * rule. The target is already reduced for common downtime, so only the
   * machine's own downtime or remark explains a shortfall.
   */
  private completeLines({ entry, outputs }: PreparedProductionEntry, hasOwnReason: boolean): void {
    for (const line of outputs) line.uomId = entry.uomId;
    if (outputs.length === 1) {
      outputs[0].targetQuantity = Number(entry.targetQuantity);
      outputs[0].runningHours = Number(entry.runningHours);
    }
    const achievement = Number(entry.achievementPercentage);
    if (Number(entry.targetQuantity) > 0 && achievement < REASON_BELOW_PCT && !hasOwnReason) {
      throw new BadRequestException(`output is ${achievement}% of target. Record the downtime or a reason.`);
    }
  }

  private throwIfRejected(rows: Array<{ code: string; error?: unknown }>): void {
    const failed = rows.filter((r) => r.error);
    if (!failed.length) return;
    const unexpected = failed.find((r) => !(r.error instanceof HttpException));
    if (unexpected) throw unexpected.error;
    const lines = failed.map(({ code, error }) => {
      const body = (error as HttpException).getResponse() as string | { message?: string | string[] };
      const message = typeof body === 'string' ? body : body.message;
      return `${code}: ${Array.isArray(message) ? message.join(', ') : message}`;
    });
    const status = failed.length === 1 ? (failed[0].error as HttpException).getStatus() : 400;
    throw new HttpException({ statusCode: status, message: lines.join('\n') }, status);
  }

  // ─── Lookups ────────────────────────────────────────────────────────────────

  private async loadHeader(companyId: string, query: ProductionBatchContextQueryDto, allowedDivisionIds?: string[]) {
    const [department, [shift]]: [DepartmentRow, ShiftRow[]] = await Promise.all([
      this.loadDepartment(query.departmentId, allowedDivisionIds),
      this.dataSource.query(
        'SELECT id, shift_code, name, planned_hours FROM shifts WHERE id = $1 AND company_id = $2 AND is_active = true',
        [query.shiftId, companyId],
      ),
    ]);
    if (!shift) throw new NotFoundException('Shift not found.');
    if (!(Number(shift.planned_hours) > 0)) throw new BadRequestException(`Shift ${shift.name.trim()} has no planned hours.`);
    return { department, shift };
  }

  private async loadDepartment(departmentId: string, allowedDivisionIds?: string[]): Promise<DepartmentRow> {
    const [department]: DepartmentRow[] = await this.dataSource.query(
      'SELECT id, name, status, division_id, section_id FROM departments WHERE id = $1', [departmentId],
    );
    if (!department) throw new NotFoundException('Department not found.');
    assertDivisionInScope(department.division_id, allowedDivisionIds);
    if (department.status !== 'ACTIVE') throw new BadRequestException(`${department.name} is not an active department.`);
    if (!department.division_id || !department.section_id) {
      throw new BadRequestException(`${department.name} has no division or section. Set both in Organization first.`);
    }
    if (hasOwnScreen(department.name)) {
      throw new BadRequestException(`${department.name} is recorded on its own Packing screen, not on the Fast Sheet.`);
    }
    return department;
  }

  private async loadItems(companyId: string, departmentId: string): Promise<ItemRow[]> {
    return this.dataSource.query(
      `SELECT i.id, i.item_code, i.name, i.base_uom_id, u.code AS uom, i.wire_size_mm,
              i.weight_per_piece, i.weight_per_meter, i.pieces_per_kg,
              COALESCE((
                SELECT json_agg(json_build_object('id', m.id, 'departmentId', m.department_id) ORDER BY x.n)
                  FROM unnest(ARRAY[i.production_in_item_id, i.production_in_item_id_2, i.production_in_item_id_3]) WITH ORDINALITY AS x(id, n)
                  JOIN items m ON m.id = x.id
              ), '[]'::json) AS inputs
         FROM items i
         LEFT JOIN uoms u ON u.id = i.base_uom_id
        WHERE i.company_id = $1 AND i.department_id = $2 AND i.status = 'ACTIVE'
          AND i.is_active IS NOT FALSE AND i.item_type = ANY($3)
        ORDER BY i.name, i.item_code`,
      [companyId, departmentId, OUTPUT_ITEM_TYPES],
    );
  }

  private async loadStores(companyId: string): Promise<StoreRow[]> {
    return this.dataSource.query(
      `SELECT id, warehouse_code, name, department_id, division_id, warehouse_type
         FROM warehouses WHERE company_id = $1 AND status = 'ACTIVE' AND is_active IS NOT FALSE
        ORDER BY warehouse_code`,
      [companyId],
    );
  }

  /** Finished output goes to the store linked to the producing department. */
  private outputStore(stores: StoreRow[], department: DepartmentRow): StoreRow | undefined {
    return stores.find((s) => s.department_id === department.id);
  }

  /** Each material is drawn from the store of the department that makes it, else from the division's raw material store. */
  private inputStores(stores: StoreRow[], department: DepartmentRow, items: ItemRow[]) {
    const rawStoreId = stores.find((s) => s.warehouse_type === 'RAW_MATERIAL' && s.division_id === department.division_id)?.id ?? null;
    const byInput = new Map<string, string>();
    for (const input of items.flatMap((i) => i.inputs)) {
      const storeId = (input.departmentId && stores.find((s) => s.department_id === input.departmentId)?.id) || rawStoreId;
      if (storeId) byInput.set(input.id, storeId);
    }
    const componentWarehouses = [...byInput].map(([itemId, warehouseId]) => ({ itemId, warehouseId }));
    return { sourceStoreId: componentWarehouses[0]?.warehouseId ?? rawStoreId, componentWarehouses };
  }

  /** Plans each item with the posting engine and reads the live balance of what it would consume. */
  private async loadMaterials(companyId: string, items: ItemRow[], stores: StoreRow[], department: DepartmentRow): Promise<BatchItemMaterials[]> {
    const plans = await mapLimit(items, PARALLEL_LOOKUPS, async (item) => {
      try {
        const inputs = await this.entryService.planEntryInputs(
          companyId, { itemId: item.id, uomId: item.base_uom_id }, this.inputStores(stores, department, [item]),
        );
        return { item, inputs, blockReason: null };
      } catch (err) {
        if (!(err instanceof HttpException)) throw err;
        return { item, inputs: [], blockReason: err.message };
      }
    });
    const inputIds = [...new Set(plans.flatMap((p) => p.inputs.map((i) => i.itemId)))];
    const [names, balances]: [
      Array<{ id: string; item_code: string; name: string; uom: string | null }>,
      Array<{ item_id: string; warehouse_id: string; available: string }>,
    ] = await Promise.all([
      this.dataSource.query(
        'SELECT i.id, i.item_code, i.name, u.code AS uom FROM items i LEFT JOIN uoms u ON u.id = i.base_uom_id WHERE i.id = ANY($1::uuid[])',
        [inputIds],
      ),
      // Same definition as InventoryBalanceService.getAvailableStock.
      this.dataSource.query(
        `SELECT item_id, warehouse_id, SUM(on_hand - reserved) AS available FROM inventory_balances
          WHERE company_id = $1 AND item_id = ANY($2::uuid[]) AND status = 'ACTIVE' GROUP BY item_id, warehouse_id`,
        [companyId, inputIds],
      ),
    ]);
    return plans.map(({ item, inputs, blockReason }) => ({
      itemId: item.id,
      blockReason,
      inputs: inputs.map((input) => {
        const material = names.find((m) => m.id === input.itemId);
        return {
          itemId: input.itemId,
          itemCode: material?.item_code ?? '',
          name: material?.name ?? '',
          uom: material?.uom ?? '',
          store: toStore(stores.find((s) => s.id === input.warehouseId)),
          available: Number(balances.find((b) => b.item_id === input.itemId && b.warehouse_id === input.warehouseId)?.available) || 0,
          perUnit: input.perUnit,
        };
      }),
    }));
  }

  private async loadEntries(
    companyId: string, departmentId: string, shiftId: string, entryDate: string, runner: Pick<EntityManager, 'query'> = this.dataSource,
  ): Promise<Array<{
    id: string; entry_number: string | null; machine_id: string | null; machine_no: string | null; item_name: string; actual_quantity: string; uom: string;
  }>> {
    return runner.query(
      `SELECT pe.id, pe.entry_number, pe.machine_id, pe.machine_no, pe.actual_quantity,
              COALESCE(i.name, '') AS item_name, COALESCE(u.code, '') AS uom
         FROM production_entries pe
         LEFT JOIN items i ON i.id = pe.item_id
         LEFT JOIN uoms u ON u.id = pe.uom_id
        WHERE pe.company_id = $1 AND pe.department_id = $2 AND pe.shift_id = $3 AND pe.entry_date = $4
          AND pe.is_active = true AND pe.deleted_at IS NULL
        ORDER BY pe.created_at`,
      [companyId, departmentId, shiftId, entryDate],
    );
  }

  private isEntryOf(entry: { machine_id: string | null; machine_no: string | null }, machine: { id: string; machine_code: string }): boolean {
    return entry.machine_id === machine.id
      || (entry.machine_no ?? '').trim().toLowerCase() === machine.machine_code.trim().toLowerCase();
  }

  /** Newest entry per machine in the 60 days up to the sheet's date, on one shift when given. */
  private async loadLastEntries(companyId: string, departmentId: string, entryDate: string, shiftId?: string) {
    const rows: Array<{ machine_id: string; item_id: string; operator_name: string | null }> = await this.dataSource.query(
      `SELECT DISTINCT ON (machine_id) machine_id, item_id, operator_name
         FROM production_entries
        WHERE company_id = $1 AND department_id = $2 AND machine_id IS NOT NULL
          AND entry_date BETWEEN $3::date - 60 AND $3::date
          AND ($4::uuid IS NULL OR shift_id = $4::uuid)
          AND is_active = true AND deleted_at IS NULL
        ORDER BY machine_id, entry_date DESC, created_at DESC`,
      [companyId, departmentId, entryDate, shiftId ?? null],
    );
    return new Map(rows.map((r) => [r.machine_id, r]));
  }
}
