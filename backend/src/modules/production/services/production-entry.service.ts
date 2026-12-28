import { AreaBreakdownMachine, getMachineBreakdownState, listMachinesUnderBreakdown, MachineBreakdownState } from '../../maintenance/services/machine-breakdown.util';
import { consolidatePackingBatches, PACKING_DOCUMENT_KEY_SQL, packingPlannedHours, SPOKE_PACKING_BATCH_SQL, withPackingShiftHours } from './packing-consolidation.util';
import { CREW_OVERTIME_SQL, loadShiftCrews, manpowerOvertime, OvertimeLine, ShiftCrew, shiftSlotKey } from './shift-crew.util';
import { CUT_TO_LENGTH_KG_SQL, CUT_TO_LENGTH_SQL, isCutToLengthEntry, withCutToLengthFigures } from './cut-to-length.util';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { exactPackingSocPatterns, isCustomerPackingSoc, packingSoc, packingSocOptions, requirePackingSoc } from './production-open-stock.service';
import { normalizeSoc as normalizePackingSoc, toGrs } from '../../sales/services/sales-delivery-packing-gate';
import { isOpenWithoutNipplePacking } from '../../sales/services/spoke-nipple-position.util';
import { AdminAuditActor } from '../../../common/utils/admin-override.util';
import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException, Logger, Inject, Optional, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { normalizePackingStyle } from '../../../common/packing-style.util';
import { Repository, EntityManager, DeepPartial, In, DataSource, ILike, QueryFailedError } from 'typeorm';
import {
  ProductionEntry,
  ProductionEntryItem,
  ProductionEntryItemKind,
  ProductionEntryDowntime,
  Machine,
  MachineStatus,
  Shift,
  DowntimeReason,
  DowntimeReasonStatus,
} from '../entities';
import type { ProductionEntryNestedItem } from '../entities';
import { CreateProductionEntryDto, UpdateProductionEntryDto, CreateMachineDto, CreateDowntimeReasonDto } from '../dto';
import { Item, Uom, UomConversion } from '../../item/entities';
import { Division, Section, Department, Warehouse, WarehouseType } from '../../organization/entities';
import { BillOfMaterials, BomLine, BomStatus } from '../../bom/entities';
import { ProductionOrder, ProductionOrderOperation } from '../entities';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import {
  MachineTargetService,
  calculateProratedTarget,
} from '../../machine-target/services/machine-target.service';
import { MachineTarget } from '../../machine-target/entities/machine-target.entity';
import { ProductionRoutingService } from '../../production-routing/services/production-routing.service';
import { populateAuditNames } from '../../organization/helpers/audit-names';
import {
  familyOf,
  supportedConversions,
} from '../../item/services/uom-conversion.calculator';
import { BarcodeService } from '../../barcode/services/barcode.service';
import { BarcodeEntityType } from '../../barcode/entities/barcode.entity';
import { ToolLifecycleService } from '../../machine-tooling/services/tool-lifecycle.service';
import { applyDivisionScopeFilter, isUnrestricted } from '../../../common/division-scope.util';
import { classifyLedgerMovement, REVERSAL_ORIGIN_PATTERN } from '../../../common/stock-movement.classifier';

const ENTRY_REFERENCE_TYPE = 'PRODUCTION_ENTRY';
/**
 * Nipple stock issued by "Complete Nipple" on a hand-packing batch. A separate
 * reference type so the edit-time delta engine (which only reconciles
 * ENTRY_REFERENCE_TYPE rows) can never mistake it for its own posting and
 * reverse it. Delete still reverses it (see reverseInventoryPostings).
 */
export const NIPPLE_COMPLETION_REFERENCE_TYPE = 'PRODUCTION_ENTRY_NIPPLE';
const HAND_PACKING_PCS_PER_GROSS = 144;
const HAND_PACKING_PCS_PER_CARTON = 1440;

/**
 * Component-wise packing rejection / scrap line (Hand Packing). The rejected
 * pieces of ONE BOM component are ADDED to that component's consumption
 * requirement, so its source store is deducted Required + Rejected. The packed
 * Finished Good output quantity is never reduced by component scrap.
 */
interface ComponentRejectionLine {
  itemId: string;
  componentItemCode?: string;
  componentItemName?: string;
  warehouseId?: string | null;
  /** Rejected quantity in whole pieces (PCS) of this component. */
  quantityPcs?: number;
  /** Rejected quantity converted to KG via the component's per-piece weight. */
  quantityKg?: number;
  /** Item Master per-piece weight (KG) of the component (audit). */
  weightPerPieceKg?: number;
  /** Row rejection % on KG: RejKG ÷ (ReqKG + RejKG) × 100 (audit). */
  rejectionPct?: number;
  /** Short operator scrap reason for THIS component row (e.g. "Head Crack"). */
  remarks?: string | null;
  /** Alias of `remarks` — clients may send either field name. */
  scrapReason?: string | null;
}

interface ComponentConsumptionOverride {
  itemId: string;
  quantity: number;
  uomId?: string | null;
  warehouseId?: string | null;
}

/** `production_entry_items` lines holding the posting path's raw-material consumption audit start here. */
const INPUT_AUDIT_LINE_NUMBER = 1000;
/** INPUT lines recording nipples issued by "Complete Nipple" (rebuilt from the ledger). */
const NIPPLE_AUDIT_LINE_NUMBER = 2000;

/**
 * A nipple COMPONENT (e.g. FG-NP-001 "225X17 Front Wheel Nipple"). Packed spoke
 * sets are named "<spoke>__<nipple>" and are not components, so a "__" name
 * never counts even though it mentions "Nipple".
 */
export function isNippleComponentItem(item: { itemCode?: string | null; name?: string | null } | null | undefined): boolean {
  if (!item) return false;
  const code = (item.itemCode || '').toLowerCase();
  const name = (item.name || '').toLowerCase();
  if (name.includes('__')) return false;
  return /(^|[^a-z])np([^a-z]|$)/.test(code) || name.includes('nipple');
}

/**
 * Strips the posting path's INPUT audit lines (lineNumber >= 1000) from an
 * incoming payload. Those lines record what was CONSUMED for the entry — never
 * operator-entered production output. Letting them through would rebuild the
 * entry quantity from consumption (100 produced + 102 consumed = 202) and hand
 * `buildProductionOutputs` the raw material itself as an extra finished good.
 *
 * `undefined` is preserved so PATCH semantics survive (`undefined` = "leave the
 * child collection alone", see `persistChildren`).
 */
const onlyOutputLines = <T extends { lineNumber?: number | null; id?: string | null }>(
  items?: T[],
  auditLineIds?: ReadonlySet<string>,
): T[] | undefined =>
  items === undefined
    ? undefined
    : items.filter((line) =>
      Number(line?.lineNumber ?? 0) < INPUT_AUDIT_LINE_NUMBER
      && !(line?.id && auditLineIds?.has(String(line.id))),
    );

/** `itemId|warehouseId` → net quantity already posted for one movement family. */
type MovementBucket = Map<string, number>;

/** A production item line as accepted by the posting path. */
interface OutputLine {
  itemId?: string | null;
  uomId?: string | null;
  actualQuantity?: number;
  scrapQuantity?: number;
}

/** One unreconciled difference between the original posting and the edit. */
interface DeltaLine {
  family: 'receipt' | 'consumption' | 'scrap';
  itemId: string;
  warehouseId: string;
  oldQty: number;
  newQty: number;
  uomId: string | null;
}

/** What this entry has ALREADY posted, read back from `stock_ledger`. */
interface PostedMovements {
  /** Finished goods received IN. */
  receipts: MovementBucket;
  /** Raw material issued OUT. */
  consumptions: MovementBucket;
  /** Scrap recorded OUT (audit trail, never touches the balance). */
  scraps: MovementBucket;
  /** `itemId|warehouseId` → the UOM the movement was posted in. */
  uoms: Map<string, string | null>;
  /** False when a reversal row cannot be attributed to the movement it undoes. */
  reliable: boolean;
  /** True when the entry has at least one posted movement. */
  seen: boolean;
  /** `itemId|warehouseId` → latest transaction date posted for it (reversals are never dated earlier). */
  lastDates?: Map<string, Date>;
}

const movementKey = (itemId: string, warehouseId: string): string => `${itemId}|${warehouseId}`;

const bumpBucket = (bucket: MovementBucket, key: string, delta: number): void => {
  const next = (bucket.get(key) ?? 0) + delta;
  if (Math.abs(next) < 1e-9) bucket.delete(key);
  else bucket.set(key, next);
};

/**
 * PHASE 3 — CANONICAL OVERTIME AGGREGATE (KPI `totalOvertime`).
 *
 * Overtime is ALWAYS the persisted production_entries.overtime_hours; the only
 * fallback is the legacy remarks encoding `OT: X h` — the exact rule the
 * create/update paths apply before they persist the column. It is deliberately
 * NOT `running_hours - <planned>`: planned hours come from the shifts master
 * (8h for GENERAL / SHIFT-A,B,C but 12h for GENERAL (Day), GENERAL (Night) and
 * E2E12), so re-deriving on read manufactures overtime that was never recorded
 * — which is what made the KPI and the OT column disagree.
 *
 * MUST stay equivalent to entryOvertimeHours() in
 * frontend/src/pages/production/entries/overtimeHours.ts, so the KPI total and
 * the table's OT column can never report different hours for the same rows.
 */
const OVERTIME_SUM_SQL =
  "CASE WHEN COALESCE(pe.overtime_hours, 0) > 0 THEN pe.overtime_hours " +
  "WHEN pe.remarks ~* 'OT:\\s*([0-9]+(?:\\.[0-9]+)?)\\s*h' " +
  "THEN COALESCE((regexp_match(pe.remarks, 'OT:\\s*([0-9]+(?:\\.[0-9]+)?)\\s*h', 'i'))[1]::numeric, 0) " +
  "ELSE 0 END";

/* ── TARGET GRID — the SQL twin of the frontend target engine ─────────────
   `displayRunningHours` (frontend/.../downtimeHours.ts → effectiveRunning):

       planned ≥ 12 → available = max(planned, 8 + OT): the 12 hours already hold the overtime
       planned > 0  → available = planned + OT
       both         → clamp(available − downtime, 0, available)
       planned = 0  → the persisted running_hours column (legacy fallback)

   Aliases required: `pe` = production_entries, `sh` = shifts.
   MUST stay equivalent to that helper or the KPI totals and the grid's
   TARGET column would disagree on the same rows. */
const DISPLAY_RUN_HOURS_SQL =
  (() => {
    const overtime = `GREATEST(${OVERTIME_SUM_SQL}, 0)`;
    const avail =
      `(CASE WHEN sh.planned_hours >= 12 THEN GREATEST(sh.planned_hours, 8 + ${overtime}) ` +
      `ELSE COALESCE(sh.planned_hours, 0) + ${overtime} END)`;
    return (
      `CASE WHEN COALESCE(sh.planned_hours, 0) > 0 ` +
      `THEN GREATEST(0, LEAST(${avail}, ${avail} - COALESCE(pe.downtime_hours, 0))) ` +
      `ELSE COALESCE(pe.running_hours, 0) END`
    );
  })();

/* THE TARGET THE GRID RENDERS — the locked Target Master rate, read straight
   off the linked machine_targets row and scaled over the real run hours:

       rate > 0 and hours > 0 → rate × hours        (4,320 × 7 = 30,240)
       otherwise              → the entry's own stored plan figure
                                (no run hours to scale over, or no linked
                                master because it is a manual entry)

   The zero-hour case matters: a machine down for the whole shift has
   stored = 0, so its target is 0 and Achievement reads `—` — it must NOT be
   inflated to the full master standard, which would invent a 34,560 target
   for a line that never turned.

   It deliberately never touches actual floor output, and never divides the
   stored snapshot by an assumed 8 hours — that snapshot is taken at SAVE time
   and goes stale the moment the hour matrix is edited, which is why only 179
   of 211 master-linked rows still satisfy stored ÷ running = master rate.
   Aliases required: `pe`, `sh`, and `mt` = machine_targets. */
const PRORATED_TARGET_SQL =
  // `ROUND(rate, 4)` mirrors `hydrateMasterTargetRates`, which ships the rate
  // already rounded to 4 decimals, so the KPI total and the grid's TARGET
  // column agree to the last digit instead of drifting by a few milli-units
  // across two hundred rows.
  (() => {
    const rate = `ROUND((mt.target_quantity / NULLIF(mt.standard_hours, 0))::numeric, 4)`;
    const hours = DISPLAY_RUN_HOURS_SQL;
    return (
      `CASE WHEN ${rate} > 0 AND (${hours}) > 0 ` +
      `THEN ROUND(${rate} * (${hours}), 4) ` +
      `ELSE COALESCE(pe.target_quantity, 0) END`
    );
  })();

/* ── Report weight model (authoritative UOM-aware conversions) ────────────
   The production report's Scrap is stored/displayed in KG and the Actual
   quantity is unit-agnostic (PCS / M / KG...). For reporting we derive a
   comparable "Actual KG" from the Item Master weight data only:
     · PCS / count   → Actual × weight_per_piece
     · M / MTR/...   → Actual × weight_per_meter
     · KG (weight)   → Actual (never re-multiplied)
     · other UOM     → null (no invented conversion)
   Scrap % is then Scrap KG ÷ Actual KG × 100 (null when Actual KG is 0 —
   never Infinity/NaN). These are derived report values, NOT persisted.          */
const UOM_WEIGHT = new Set(['KG', 'KGS', 'KGM', 'KILOGRAM', 'KILOGRAMS']);
const UOM_LENGTH = new Set(['M', 'MTR', 'METER', 'METRE', 'METERS', 'METRES']);
const UOM_COUNT = new Set(['PCS', 'PC', 'PIECE', 'PIECES', 'EA', 'NOS', 'NO', 'UNIT']);

/* ── Unit-aware SQL converters for the executive KPI summary ─────────────
   `scrap_quantity` / `actual_quantity` are stored in the ENTRY'S OWN UOM
   (PCS for spokes, KG for wire, M for PVC ...). Summing them raw and calling
   the result "KG" (the old behaviour) mixed pieces into kilograms and showed
   an impossible 19,117 KG rejection. These expressions convert each row to a
   real KG figure and a real PCS figure through the Item Master weights,
   mirroring calcActualKg() above. Aliases required: `uom` and `item`.      */
const SQL_UOM = "UPPER(TRIM(COALESCE(uom.code, '')))";
const SQL_IS_KG = `${SQL_UOM} IN ('KG','KGS','KGM','KILOGRAM','KILOGRAMS')`;
const SQL_IS_LEN = `(${SQL_UOM} IN ('M','MTR','METER','METRE','METERS','METRES') OR COALESCE(item.weight_per_meter, 0) > 0)`;
const SQL_IS_GRS = `${SQL_UOM} IN ('GRS','GROSS')`;
const SQL_IS_CNT = `(${SQL_UOM} IN ('PCS','PC','PIECE','PIECES','EA','NOS','NO','UNIT') OR COALESCE(item.weight_per_piece, 0) > 0)`;
/** Normalised physical unit class of an entry: PCS (GRS folded in), M, KG, or the raw code. */
const SQL_UOM_CLASS =
  `CASE WHEN ${SQL_IS_KG} THEN 'KG' ` +
  `WHEN ${SQL_UOM} IN ('M','MTR','METER','METRE','METERS','METRES') THEN 'M' ` +
  `WHEN ${SQL_IS_GRS} OR ${SQL_UOM} IN ('PCS','PC','PIECE','PIECES','EA','NOS','NO','UNIT') THEN 'PCS' ` +
  `WHEN ${SQL_UOM} = '' THEN 'UNIT' ELSE ${SQL_UOM} END`;
/** GRS rows are expressed in PCS inside the PCS class (1 GRS = 144 PCS). */
const SQL_UOM_CLASS_FACTOR = `(CASE WHEN ${SQL_IS_GRS} THEN 144 ELSE 1 END)`;

export interface ProductionUomBucket {
  /** KG, M, PCS, or the entry's own code (e.g. GRS, BKTS). */
  uom: string;
  entries: number;
  target: number;
  actual: number;
  scrap: number;
}

const sqlQtyToKg = (col: string): string =>
  `CASE WHEN ${SQL_IS_KG} THEN COALESCE(${col}, 0) ` +
  `WHEN ${SQL_IS_LEN} THEN COALESCE(${col}, 0) * COALESCE(item.weight_per_meter, 0) ` +
  `WHEN ${SQL_IS_GRS} THEN COALESCE(${col}, 0) * 144 * COALESCE(item.weight_per_piece, 0) ` +
  `WHEN ${SQL_IS_CNT} THEN COALESCE(${col}, 0) * COALESCE(item.weight_per_piece, 0) ` +
  `ELSE 0 END`;
/**
 * Rejection of an entry in KG. `scrap_quantity` is the total of all its items
 * and is weighed as the main one; what a line records for another item is then
 * corrected to that item's own weight. Entries that hold their rejection on
 * the entry only, or on the main item, keep their figure.
 */
const REJECT_WEIGHT_GAP_SQL =
  `CASE WHEN ${SQL_IS_KG} OR COALESCE(pe.scrap_quantity, 0) <= 0 THEN 0 ELSE COALESCE((` +
  `SELECT SUM(line.scrap_quantity * CASE ` +
  `WHEN ${SQL_IS_LEN} THEN COALESCE(NULLIF(made.weight_per_meter, 0) - COALESCE(item.weight_per_meter, 0), 0) ` +
  `WHEN ${SQL_IS_GRS} THEN COALESCE(NULLIF(made.weight_per_piece, 0) - COALESCE(item.weight_per_piece, 0), 0) * 144 ` +
  `WHEN ${SQL_IS_CNT} THEN COALESCE(NULLIF(made.weight_per_piece, 0) - COALESCE(item.weight_per_piece, 0), 0) ELSE 0 END) ` +
  `FROM production_entry_items line JOIN items made ON made.id = line.item_id ` +
  `WHERE line.production_entry_id = pe.id AND line.entry_kind = 'OUTPUT' AND line.deleted_at IS NULL ` +
  `AND line.scrap_quantity > 0 AND line.item_id <> pe.item_id AND COALESCE(line.uom_id, pe.uom_id) = pe.uom_id), 0) END`;
const REJECT_KG_SQL = `((${sqlQtyToKg('pe.scrap_quantity')}) + ${REJECT_WEIGHT_GAP_SQL})`;
const sqlQtyToPcs = (col: string): string =>
  `CASE WHEN ${SQL_IS_KG} THEN (CASE WHEN COALESCE(item.weight_per_piece, 0) > 0 THEN COALESCE(${col}, 0) / item.weight_per_piece ELSE 0 END) ` +
  `WHEN ${SQL_IS_LEN} THEN 0 ` +
  `WHEN ${SQL_IS_GRS} THEN COALESCE(${col}, 0) * 144 ` +
  `WHEN ${SQL_IS_CNT} THEN COALESCE(${col}, 0) ` +
  `ELSE 0 END`;

/** Good output of an entry row. Cut-to-length pieces carry their own KG, so the Item Master weight is not needed. */
const ACTUAL_KG_SQL = `CASE WHEN ${CUT_TO_LENGTH_SQL} THEN ${CUT_TO_LENGTH_KG_SQL} ELSE (${sqlQtyToKg('pe.actual_quantity')}) END`;
const ACTUAL_PCS_SQL = `CASE WHEN ${CUT_TO_LENGTH_SQL} THEN COALESCE(pe.actual_quantity, 0) ELSE (${sqlQtyToPcs('pe.actual_quantity')}) END`;

/** Cut-to-length rows mirror their cutting entries, so changing them here would leave stock and register apart. */
function assertNotCutToLength(entry: { remarks?: unknown }): void {
  if (isCutToLengthEntry(entry)) {
    throw new BadRequestException('This entry comes from CCD Cutting & Packing. Change or delete it in that register.');
  }
}

export function calcActualKg(
  uomCode: string,
  actualQuantity: number,
  weightPerPiece: number | null | undefined,
  weightPerMeter: number | null | undefined,
): number | null {
  const u = (uomCode || '').toUpperCase().trim();
  if (UOM_WEIGHT.has(u)) return Math.round(actualQuantity * 10000) / 10000;
  // Condition 1: Meter-Based Products (active weight_per_meter or LENGTH UOM)
  if (UOM_LENGTH.has(u) || (weightPerMeter != null && Number(weightPerMeter) > 0)) {
    return weightPerMeter == null ? null : Math.round(actualQuantity * Number(weightPerMeter) * 10000) / 10000;
  }
  // Condition 2: Piece-Based Products (active weight_per_piece or COUNT UOM)
  if (UOM_COUNT.has(u) || (weightPerPiece != null && Number(weightPerPiece) > 0)) {
    return weightPerPiece == null ? null : Math.round(actualQuantity * Number(weightPerPiece) * 10000) / 10000;
  }
  return null;
}

export function calcScrapPct(scrapQuantity: number, actualKg: number | null | undefined): number | null {
  if (actualKg == null || actualKg <= 0) return null;
  return Math.round((scrapQuantity / actualKg) * 10000) / 100;
}

/** Administrator context of the caller, built from the authenticated request only. */
export interface ProductionEntryActor {
  isAdmin?: boolean;
  actor?: AdminAuditActor;
}

/** Who is posting, shared by the single-entry and the batch path. */
export interface ProductionEntryCaller {
  companyId: string;
  userId?: string;
  allowedDivisionIds?: string[];
  actor?: ProductionEntryActor;
}

/** A validated entry that has not been written yet, see `prepareEntry`. */
export interface PreparedProductionEntry {
  dto: CreateProductionEntryDto;
  entry: ProductionEntry;
  outputs: NonNullable<CreateProductionEntryDto['items']>;
  shouldPostInventory: boolean;
  warehouseId: string | null;
  sourceStoreId: string | null;
  breakdownOverride: { state: MachineBreakdownState; reason: string } | null;
  packingSocNo: ReturnType<typeof packingSoc>;
  hasPackingAssignment: boolean;
}


@Injectable()
export class ProductionEntryService {
  constructor(
    @InjectRepository(ProductionEntry)
    private readonly entryRepo: Repository<ProductionEntry>,
    @InjectRepository(ProductionEntryItem)
    private readonly entryItemRepo: Repository<ProductionEntryItem>,
    @InjectRepository(ProductionEntryDowntime)
    private readonly entryDowntimeRepo: Repository<ProductionEntryDowntime>,
    @InjectRepository(Machine)
    private readonly machineRepo: Repository<Machine>,
    @InjectRepository(Shift)
    private readonly shiftRepo: Repository<Shift>,
    @InjectRepository(DowntimeReason)
    private readonly downtimeReasonRepo: Repository<DowntimeReason>,
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(UomConversion)
    private readonly uomConversionRepo: Repository<UomConversion>,
    @InjectRepository(Division)
    private readonly divisionRepo: Repository<Division>,
    @InjectRepository(Section)
    private readonly sectionRepo: Repository<Section>,
    @InjectRepository(Department)
    private readonly departmentRepo: Repository<Department>,
    @InjectRepository(ProductionOrder)
    private readonly productionOrderRepo: Repository<ProductionOrder>,
    @InjectRepository(ProductionOrderOperation)
    private readonly productionOrderOperationRepo: Repository<ProductionOrderOperation>,
    @InjectRepository(BillOfMaterials)
    private readonly bomRepo: Repository<BillOfMaterials>,
    @InjectRepository(BomLine)
    private readonly bomLineRepo: Repository<BomLine>,
    @InjectRepository(Warehouse)
    private readonly warehouseRepo: Repository<Warehouse>,
    @InjectRepository(Uom)
    private readonly uomRepo: Repository<Uom>,
    private readonly stockLedgerService: StockLedgerService,
    private readonly inventoryBalanceService: InventoryBalanceService,
    private readonly machineTargetService: MachineTargetService,
    private readonly productionRoutingService: ProductionRoutingService,
    private readonly barcodeService: BarcodeService,
    @Optional()
    @Inject(forwardRef(() => ToolLifecycleService))
    private readonly toolLifecycleService?: ToolLifecycleService,
  ) {}

  // ─── Division scope helpers (Prompt #16 §16/§18/§19) ──────────────────────

  /**
   * Read-by-ID / write authorization (§18 / §19). Throws 403 when the record
   * sits in a division the caller may not access, and 404 when the record is
   * simply absent — never leaking that a foreign record exists beyond the
   * refusal itself.
   *
   * `divisionId` may be `null` for records whose division is not yet known
   * (e.g. before a department is chosen); those inherit the company's access
   * and are not filtered.
   */
  private assertDivisionAccess(
    allowedDivisionIds: string[] | undefined,
    divisionId: string | null | undefined,
    label = 'record',
  ): void {
    if (isUnrestricted(allowedDivisionIds)) return;
    if (!divisionId) return;
    if ((allowedDivisionIds as string[]).includes(divisionId)) return;
    throw new ForbiddenException(`You do not have access to the ${label} in this division.`);
  }
  private readonly logger = new Logger(ProductionEntryService.name);

  // ─── Queries ────────────────────────────────────────────────────────────────

  async findAll(companyId: string, filters?: {
    page?: number;
    limit?: number;
    divisionId?: string;
    sectionId?: string;
    departmentId?: string;
    dateFrom?: string;
    dateTo?: string;
    shiftId?: string;
    machineNo?: string;
    machineId?: string;
    itemId?: string;
    uomId?: string;
    search?: string;
    productionOrderId?: string;
    sortBy?: string;
    sortDir?: 'ASC' | 'DESC';
    allowedDivisionIds?: string[];
    status?: string;
    chevronKey?: string;
    warehouseId?: string;
    allDates?: boolean;
    /** Packing stock only (Without-Nipple + Safety Stock batches), any date. */
    stockView?: boolean;
    packingSocNo?: string;
    /** One entry per Spoke Packing date + division + shift (see packing-consolidation.util.ts). */
    consolidatePacking?: boolean;
  }): Promise<{
    data: ProductionEntry[];
    total: number;
    page: number;
    limit: number;
    summary: {
      total: number;
      actual: number;
      target: number;
      scrap: number;
      processScrap?: number;
      actualKg?: number;
      actualPcs?: number;
      rejectKg?: number;
      rejectPcs?: number;
      byUom?: ProductionUomBucket[];
      /** Man-hours of people, never a sum over machines (see `manpowerOvertime`). */
      overtime: number;
      overtimeDetail?: { operators: number; perPerson: number | null; machineHours: number; machines: number };
      downtime: number;
      efficiency: number;
      counts: {
        all: number;
        COMPLETED: number;
        IN_PROGRESS: number;
        DRAFT: number;
        WITH_SCRAP: number;
        WITH_DOWNTIME: number;
      };
    };
  }> {
    const {
      page = 1,
      limit: rawLimit,
      divisionId,
      sectionId,
      departmentId,
      dateFrom,
      dateTo,
      shiftId,
      machineNo,
      machineId,
      itemId,
      uomId,
      search,
      productionOrderId,
      sortBy,
      sortDir = 'DESC',
      allowedDivisionIds,
      status,
      chevronKey,
      warehouseId,
      allDates,
      stockView,
      packingSocNo,
      consolidatePacking,
    } = filters || {};

    const packingSocFilter = exactPackingSocPatterns(packingSocNo);

    const hasExplicitDateWindow = Boolean(dateFrom || dateTo);
    const hasNarrowingFilter = Boolean(search?.trim() || productionOrderId || machineId || itemId || stockView || packingSocFilter);
    const effectiveDateFrom =
      dateFrom ||
      (!hasExplicitDateWindow && !hasNarrowingFilter && !allDates
        ? new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
        : undefined);
    const requestedLimit = Number(rawLimit) || 50;
    const limit = !hasExplicitDateWindow && !hasNarrowingFilter && !allDates
      ? Math.min(requestedLimit, 200)
      : Math.min(requestedLimit, 10000);

    const qb = this.entryRepo.createQueryBuilder('pe');
    const canNarrowSelect =
      typeof (qb as any).leftJoin === 'function' &&
      typeof (qb as any).select === 'function' &&
      typeof (qb as any).addSelect === 'function';

    if (canNarrowSelect) {
      qb.select(['pe'])
        .leftJoin('pe.division', 'division')
        .addSelect(['division.id', 'division.name', 'division.divisionCode'])
        .leftJoin('pe.section', 'section')
        .addSelect(['section.id', 'section.name', 'section.sectionCode'])
        .leftJoin('pe.department', 'department')
        .addSelect(['department.id', 'department.name', 'department.departmentCode'])
        .leftJoin('pe.shift', 'shift')
        .addSelect(['shift.id', 'shift.name', 'shift.shiftCode', 'shift.plannedHours'])
        .leftJoin('pe.item', 'item')
        .addSelect([
          'item.id',
          'item.itemCode',
          'item.name',
          'item.itemType',
          'item.baseUomId',
          'item.weightPerPiece',
          'item.piecesPerKg',
          'item.weightPerMeter',
          'item.lengthPerPiece',
          'item.wireSizeMm',
        ])
        .leftJoin('pe.uom', 'uom')
        .addSelect(['uom.id', 'uom.code', 'uom.symbol', 'uom.name'])
        .leftJoin('pe.machine', 'machine')
        .addSelect(['machine.id', 'machine.machineCode', 'machine.name'])
        .leftJoin('pe.rawMaterialWarehouse', 'rawMaterialWarehouse')
        .addSelect(['rawMaterialWarehouse.id', 'rawMaterialWarehouse.name', 'rawMaterialWarehouse.warehouseCode'])
        .leftJoin('pe.warehouse', 'warehouse')
        .addSelect(['warehouse.id', 'warehouse.name', 'warehouse.warehouseCode']);
    } else {
      qb.leftJoinAndSelect('pe.division', 'division')
        .leftJoinAndSelect('pe.section', 'section')
        .leftJoinAndSelect('pe.department', 'department')
        .leftJoinAndSelect('pe.shift', 'shift')
        .leftJoinAndSelect('pe.item', 'item')
        .leftJoinAndSelect('pe.uom', 'uom')
        .leftJoinAndSelect('pe.machine', 'machine')
        .leftJoinAndSelect('pe.rawMaterialWarehouse', 'rawMaterialWarehouse')
        .leftJoinAndSelect('pe.warehouse', 'warehouse');
    }

    qb.where('pe.companyId = :companyId', { companyId })
      .andWhere('pe.isActive = true');

    if (divisionId) qb.andWhere('pe.divisionId = :divisionId', { divisionId });
    // Server-side division scoping (§16) — never trusts a client dropdown.
    applyDivisionScopeFilter(qb, 'pe.divisionId', allowedDivisionIds);
    if (sectionId) qb.andWhere('pe.sectionId = :sectionId', { sectionId });
    if (departmentId) qb.andWhere('pe.departmentId = :departmentId', { departmentId });
    if (effectiveDateFrom) qb.andWhere('pe.entryDate >= :dateFrom', { dateFrom: effectiveDateFrom });
    if (dateTo) qb.andWhere('pe.entryDate <= :dateTo', { dateTo });
    if (shiftId) qb.andWhere('pe.shiftId = :shiftId', { shiftId });
    if (machineNo) qb.andWhere('pe.machineNo ILIKE :machineNo', { machineNo: `%${machineNo}%` });
    if (machineId) qb.andWhere('pe.machineId = :machineId', { machineId });
    // Item filter: the entry's main item OR any item it produced (multi-item entries keep
    // extra outputs in production_entry_items). Consumed INPUT lines do not count.
    if (itemId) qb.andWhere('(pe.itemId = :itemId OR EXISTS (SELECT 1 FROM production_entry_items pei_f WHERE pei_f.production_entry_id = pe.id AND pei_f.item_id = :itemId AND pei_f.entry_kind = :itemFilterKind))', { itemId, itemFilterKind: ProductionEntryItemKind.OUTPUT });
    if (uomId) qb.andWhere('pe.uomId = :uomId', { uomId });
    if (warehouseId) qb.andWhere('(pe.rawMaterialWarehouseId = :warehouseId OR pe.warehouseId = :warehouseId)', { warehouseId });
    if (productionOrderId) qb.andWhere('pe.productionOrderId = :productionOrderId', { productionOrderId });
    if (stockView) {
      qb.andWhere(
        "(pe.packingMode = 'WITHOUT_NIPPLE' OR pe.remarks ILIKE '%safety stock%' OR pe.remarks ILIKE '%safety\\_stock%')",
      );
    }
    if (search?.trim()) {
      qb.andWhere(
        '(pe.entryNumber ILIKE :search OR pe.operatorName ILIKE :search OR pe.machineNo ILIKE :search OR item.itemCode ILIKE :search OR item.name ILIKE :search OR pe.remarks ILIKE :search)',
        { search: `%${search.trim()}%` },
      );
    }

    const packingSocCondition = "pe.machineNo ILIKE 'HAND-PACK%' AND pe.remarks ~* :socTag";
    if (packingSocFilter) qb.andWhere(packingSocCondition, { socTag: packingSocFilter.tag });

    // Build overall summary query matching all organization/date/search filters before pagination & chevron filtering
    const summaryQb = this.entryRepo.createQueryBuilder('pe')
      .leftJoin('pe.item', 'item')
      .leftJoin('pe.uom', 'uom')
      // Target Master + shift plan: the summary has to total the SAME
      // corrected target the grid's TARGET column renders (locked planned
      // hourly rate × real run hours), or the Achievement KPI and the
      // Achievement column would disagree about identical rows.
      .leftJoin(MachineTarget, 'mt', 'mt.id = pe.machineTargetId')
      .leftJoin(Shift, 'sh', 'sh.id = pe.shiftId')
      .where('pe.companyId = :companyId', { companyId })
      .andWhere('pe.isActive = true');

    if (divisionId) summaryQb.andWhere('pe.divisionId = :divisionId', { divisionId });
    applyDivisionScopeFilter(summaryQb, 'pe.divisionId', allowedDivisionIds);
    if (sectionId) summaryQb.andWhere('pe.sectionId = :sectionId', { sectionId });
    if (departmentId) summaryQb.andWhere('pe.departmentId = :departmentId', { departmentId });
    if (effectiveDateFrom) summaryQb.andWhere('pe.entryDate >= :dateFrom', { dateFrom: effectiveDateFrom });
    if (dateTo) summaryQb.andWhere('pe.entryDate <= :dateTo', { dateTo });
    if (shiftId) summaryQb.andWhere('pe.shiftId = :shiftId', { shiftId });
    if (machineNo) summaryQb.andWhere('pe.machineNo ILIKE :machineNo', { machineNo: `%${machineNo}%` });
    if (machineId) summaryQb.andWhere('pe.machineId = :machineId', { machineId });
    if (itemId) summaryQb.andWhere('(pe.itemId = :itemId OR EXISTS (SELECT 1 FROM production_entry_items pei_f WHERE pei_f.production_entry_id = pe.id AND pei_f.item_id = :itemId AND pei_f.entry_kind = :itemFilterKind))', { itemId, itemFilterKind: ProductionEntryItemKind.OUTPUT });
    if (uomId) summaryQb.andWhere('pe.uomId = :uomId', { uomId });
    if (warehouseId) summaryQb.andWhere('(pe.rawMaterialWarehouseId = :warehouseId OR pe.warehouseId = :warehouseId)', { warehouseId });
    if (productionOrderId) summaryQb.andWhere('pe.productionOrderId = :productionOrderId', { productionOrderId });
    if (stockView) {
      summaryQb.andWhere(
        "(pe.packingMode = 'WITHOUT_NIPPLE' OR pe.remarks ILIKE '%safety stock%' OR pe.remarks ILIKE '%safety\\_stock%')",
      );
    }
    if (search?.trim()) {
      summaryQb.andWhere(
        '(pe.entryNumber ILIKE :search OR pe.operatorName ILIKE :search OR pe.machineNo ILIKE :search OR item.itemCode ILIKE :search OR item.name ILIKE :search OR pe.remarks ILIKE :search)',
        { search: `%${search.trim()}%` },
      );
    }

    if (packingSocFilter) summaryQb.andWhere(packingSocCondition, { socTag: packingSocFilter.tag });

    // Per-unit breakdown: quantities are stored in each entry's own UOM (PCS for
    // spokes, M for PVC/Spiral, KG for Flattening), so the dashboard must pick
    // one physical unit instead of adding meters to pieces. Cloned before the
    // aggregate select below so it carries the exact same filters.
    const byUomQb = typeof (summaryQb as any).clone === 'function' ? summaryQb.clone() : null;
    const overtimeQb = typeof (summaryQb as any).clone === 'function' ? summaryQb.clone() : null;
    const packingShiftQb = typeof (summaryQb as any).clone === 'function' ? summaryQb.clone() : null;

    const summaryRow = await summaryQb
      .select([
        'COUNT(pe.id)::int AS "totalEntries"',
        'COUNT(DISTINCT pe.operator_name)::int AS "uniqueOperatorsCount"',
        'COALESCE(SUM(pe.target_quantity), 0)::float AS "totalTargetRaw"',
        // Corrected total: Σ (locked Target Master rate × real run hours).
        // Kept separate from totalTargetRaw so nothing else silently changes
        // meaning; the KPI cards below read this one.
        `COALESCE(SUM(${PRORATED_TARGET_SQL}), 0)::float AS "totalTarget"`,
        'COALESCE(SUM(pe.actual_quantity), 0)::float AS "totalActual"',
        'COALESCE(SUM(pe.scrap_quantity), 0)::float AS "totalScrap"',
        'COALESCE(SUM(pe.process_scrap_kg), 0)::float AS "totalProcessScrap"',
        // Unit-aware conversions (see sqlQtyToKg / sqlQtyToPcs above).
        `COALESCE(SUM(${ACTUAL_KG_SQL}), 0)::float AS "totalActualKg"`,
        `COALESCE(SUM(${ACTUAL_PCS_SQL}), 0)::float AS "totalActualPcs"`,
        `COALESCE(SUM(${REJECT_KG_SQL}), 0)::float AS "totalRejectKg"`,
        `COALESCE(SUM(${sqlQtyToPcs('pe.scrap_quantity')}), 0)::float AS "totalRejectPcs"`,
        `COALESCE(SUM(${OVERTIME_SUM_SQL}), 0)::float AS "totalOvertime"`,
        'COALESCE(SUM(pe.downtime_hours), 0)::float AS "totalDowntime"',
        'COALESCE(AVG(pe.efficiency_percentage), 0)::float AS "avgEfficiency"',
        'COUNT(CASE WHEN (pe.inventory_reference_id IS NOT NULL OR pe.actual_quantity > 0) THEN 1 END)::int AS "completedCount"',
        '0::int AS "inProgressCount"',
        'COUNT(CASE WHEN (pe.inventory_reference_id IS NULL AND pe.actual_quantity = 0) THEN 1 END)::int AS "draftCount"',
        'COUNT(CASE WHEN (pe.scrap_quantity > 0 OR COALESCE(pe.process_scrap_kg, 0) > 0) THEN 1 END)::int AS "withScrapCount"',
        'COUNT(CASE WHEN pe.downtime_hours > 0 THEN 1 END)::int AS "withDowntimeCount"',
        `COUNT(CASE WHEN ${OVERTIME_SUM_SQL} > 0 THEN 1 END)::int AS "withOvertimeCount"`,
      ])
      .getRawOne();

    // Each Spoke Packing batch row stores the full shift target. The shift has
    // one target however many batches it packed, so the repeats come off.
    const repeated = { target: 0, entries: 0, completed: 0, withScrap: 0, withDowntime: 0, withOvertime: 0 };
    const repeatedByUom = new Map<string, { target: number; entries: number }>();
    if (packingShiftQb) {
      try {
        const extra = (condition: string) => `GREATEST(COUNT(*) FILTER (WHERE ${condition}) - 1, 0)::int`;
        const shiftRows = await packingShiftQb
          .select([
            `${SQL_UOM_CLASS} AS "uom"`,
            `(SUM(${PRORATED_TARGET_SQL}) - MAX(${PRORATED_TARGET_SQL}))::float AS "target"`,
            `((SUM(${PRORATED_TARGET_SQL}) - MAX(${PRORATED_TARGET_SQL})) * MAX(${SQL_UOM_CLASS_FACTOR}))::float AS "targetInClass"`,
            '(COUNT(*) - 1)::int AS "entries"',
            `${extra('pe.inventory_reference_id IS NOT NULL OR pe.actual_quantity > 0')} AS "completed"`,
            `${extra('pe.scrap_quantity > 0 OR COALESCE(pe.process_scrap_kg, 0) > 0')} AS "withScrap"`,
            `${extra('pe.downtime_hours > 0')} AS "withDowntime"`,
            `${extra(`${OVERTIME_SUM_SQL} > 0`)} AS "withOvertime"`,
          ])
          .andWhere(SPOKE_PACKING_BATCH_SQL)
          .groupBy(PACKING_DOCUMENT_KEY_SQL)
          .addGroupBy(SQL_UOM_CLASS)
          .having('COUNT(*) > 1')
          .getRawMany();
        for (const r of shiftRows || []) {
          repeated.target += Number(r.target || 0);
          const uom = String(r.uom || 'UNIT');
          const cur = repeatedByUom.get(uom) ?? { target: 0, entries: 0 };
          cur.target += Number(r.targetInClass || 0);
          if (consolidatePacking) {
            cur.entries += Number(r.entries || 0);
            repeated.entries += Number(r.entries || 0);
            repeated.completed += Number(r.completed || 0);
            repeated.withScrap += Number(r.withScrap || 0);
            repeated.withDowntime += Number(r.withDowntime || 0);
            repeated.withOvertime += Number(r.withOvertime || 0);
          }
          repeatedByUom.set(uom, cur);
        }
      } catch (err) {
        this.logger.warn(`Packing shift target correction failed: ${(err as Error)?.message}`);
      }
    }

    const totalTarget = Math.max(0, Number(summaryRow?.totalTarget || 0) - repeated.target);
    const totalActual = Number(summaryRow?.totalActual || 0);

    let byUom: ProductionUomBucket[] = [];
    if (byUomQb) {
      try {
        const rows = await byUomQb
          .select([
            `${SQL_UOM_CLASS} AS "uom"`,
            'COUNT(pe.id)::int AS "entries"',
            `COALESCE(SUM((${PRORATED_TARGET_SQL}) * ${SQL_UOM_CLASS_FACTOR}), 0)::float AS "target"`,
            `COALESCE(SUM(pe.actual_quantity * ${SQL_UOM_CLASS_FACTOR}), 0)::float AS "actual"`,
            `COALESCE(SUM(pe.scrap_quantity * ${SQL_UOM_CLASS_FACTOR}), 0)::float AS "scrap"`,
          ])
          .groupBy(SQL_UOM_CLASS)
          .getRawMany();
        byUom = (rows || [])
          .map((r: any) => ({
            uom: String(r.uom || 'UNIT'),
            entries: Number(r.entries || 0) - (repeatedByUom.get(String(r.uom || 'UNIT'))?.entries || 0),
            target: Math.round((Number(r.target || 0) - (repeatedByUom.get(String(r.uom || 'UNIT'))?.target || 0)) * 100) / 100,
            actual: Math.round(Number(r.actual || 0) * 100) / 100,
            scrap: Math.round(Number(r.scrap || 0) * 100) / 100,
          }))
          .sort((a, b) => b.entries - a.entries);
      } catch (err) {
        this.logger.warn(`Per-UOM summary breakdown failed: ${(err as Error)?.message}`);
        byUom = [];
      }
    }

    // Overtime is a figure of people, not of machines: 5 operators who stayed 4 h
    // worked 20 man-hours, whether they ran one machine or eleven.
    let totalOvertime = Number(summaryRow?.totalOvertime || 0);
    let overtimeDetail: { operators: number; perPerson: number | null; machineHours: number; machines: number } | undefined;
    if (overtimeQb) {
      try {
        const { lines, crews } = await this.readOvertime(companyId, (where) => overtimeQb.clone()
          .select([
            'pe.id AS "id"',
            `TO_CHAR(pe.entry_date, 'YYYY-MM-DD') AS "date"`,
            'pe.shift_id AS "shiftId"',
            'pe.department_id AS "departmentId"',
            'pe.operator_name AS "operatorName"',
            `CASE WHEN pe.machine_no ILIKE 'HAND-PACK%' THEN NULL
                  ELSE COALESCE(pe.machine_id::text, NULLIF(LOWER(TRIM(pe.machine_no)), '')) END AS "machine"`,
            `(${OVERTIME_SUM_SQL})::float AS "hours"`,
          ])
          .andWhere(where)
          .getRawMany());
        const { manHours, operators, perPerson, machineHours, machines } = manpowerOvertime(lines, crews);
        totalOvertime = manHours;
        overtimeDetail = { operators, perPerson, machineHours, machines };
      } catch (err) {
        this.logger.warn(`Man-hour overtime total failed: ${(err as Error)?.message}`);
      }
    }

    const summary = {
      total: Number(summaryRow?.totalEntries || 0) - repeated.entries,
      actual: totalActual,
      target: totalTarget,
      scrap: Number(summaryRow?.totalScrap || 0),
      // Report-only process waste (off-cuts/trimmings) — additive, never merged
      // into `scrap` above so product-rejection KPIs keep their meaning.
      processScrap: Number(summaryRow?.totalProcessScrap || 0),
      // Real (unit-converted) figures for the Scrap & Rejection KPI card.
      actualKg: Math.round(Number(summaryRow?.totalActualKg || 0) * 100) / 100,
      actualPcs: Math.round(Number(summaryRow?.totalActualPcs || 0)),
      rejectKg: Math.round(Number(summaryRow?.totalRejectKg || 0) * 100) / 100,
      rejectPcs: Math.round(Number(summaryRow?.totalRejectPcs || 0)),
      overtime: totalOvertime,
      overtimeDetail,
      downtime: Number(summaryRow?.totalDowntime || 0),
      efficiency: totalTarget > 0 ? Math.round((totalActual / totalTarget) * 10000) / 100 : Number(summaryRow?.avgEfficiency || 0),
      uniqueOperators: Number(summaryRow?.uniqueOperatorsCount || 0),
      byUom,
      counts: {
        all: Number(summaryRow?.totalEntries || 0) - repeated.entries,
        COMPLETED: Number(summaryRow?.completedCount || 0) - repeated.completed,
        IN_PROGRESS: Number(summaryRow?.inProgressCount || 0),
        DRAFT: Number(summaryRow?.draftCount || 0),
        WITH_SCRAP: Number(summaryRow?.withScrapCount || 0) - repeated.withScrap,
        WITH_DOWNTIME: Number(summaryRow?.withDowntimeCount || 0) - repeated.withDowntime,
        WITH_OVERTIME: Number(summaryRow?.withOvertimeCount || 0) - repeated.withOvertime,
      },
    };

    // A packing shift found by a chevron or status is shown whole, not only the
    // batches that match, so its output still compares with the daily target.
    const wholeDocumentsQb = consolidatePacking ? qb.clone() : null;

    // Apply status and chevron filters to the table query
    if (chevronKey === 'COMPLETED' || status === 'COMPLETED') {
      qb.andWhere('(pe.inventoryReferenceId IS NOT NULL OR pe.actualQuantity > 0)');
    } else if (chevronKey === 'IN_PROGRESS' || status === 'IN_PROGRESS') {
      qb.andWhere('FALSE');
    } else if (chevronKey === 'DRAFT' || status === 'DRAFT') {
      qb.andWhere('(pe.inventoryReferenceId IS NULL AND pe.actualQuantity = 0)');
    } else if (chevronKey === 'WITH_SCRAP') {
      qb.andWhere('(pe.scrapQuantity > 0 OR COALESCE(pe.processScrapKg, 0) > 0)');
    } else if (chevronKey === 'WITH_DOWNTIME') {
      qb.andWhere('pe.downtimeHours > 0');
    } else if (chevronKey === 'WITH_OVERTIME') {
      qb.andWhere((await this.hasShiftCrews()) ? `(${OVERTIME_SUM_SQL} > 0 OR ${CREW_OVERTIME_SQL})` : `(${OVERTIME_SUM_SQL} > 0)`);
    }

    const sortMap: Record<string, string> = {
      entryDate: 'pe.entryDate',
      createdAt: 'pe.createdAt',
      department: 'department.name',
      machineNo: 'pe.machineNo',
      item: 'item.name',
      actualQuantity: 'pe.actualQuantity',
      targetQuantity: 'pe.targetQuantity',
    };
    const orderColumn = sortMap[sortBy ?? 'entryDate'] ?? 'pe.entryDate';

    if (wholeDocumentsQb) {
      // Page over DOCUMENTS (one per packing shift, one per other entry), then
      // load every row behind the documents of this page.
      const direction = sortDir === 'ASC' ? 'ASC' : 'DESC';
      const documentSort: Record<string, string> = {
        'pe.createdAt': 'MAX(pe.created_at)',
        'department.name': 'MAX(department.name)',
        'pe.machineNo': 'MAX(pe.machine_no)',
        'item.name': 'MAX(item.name)',
        'pe.actualQuantity': 'SUM(pe.actual_quantity)',
        'pe.targetQuantity': 'MAX(pe.target_quantity)',
      };
      const documentsQb = qb.clone();
      const counted = await qb.clone()
        .select(`COUNT(DISTINCT ${PACKING_DOCUMENT_KEY_SQL})::int`, 'total')
        .getRawOne();
      const documents: Array<{ key: string }> = await documentsQb
        .select(PACKING_DOCUMENT_KEY_SQL, 'key')
        .groupBy(PACKING_DOCUMENT_KEY_SQL)
        .orderBy(documentSort[orderColumn] ?? 'MAX(pe.entry_date)', direction)
        .addOrderBy('MAX(pe.created_at)', 'DESC')
        .addOrderBy('MIN(pe.id::text)', 'ASC')
        .offset((page - 1) * limit)
        .limit(limit)
        .getRawMany();
      const members: Array<{ key: string; ids: string }> = documents.length === 0 ? [] : await wholeDocumentsQb.clone()
        .select(PACKING_DOCUMENT_KEY_SQL, 'key')
        .addSelect(`STRING_AGG(pe.id::text, ',' ORDER BY pe.created_at, pe.id)`, 'ids')
        .andWhere(`${PACKING_DOCUMENT_KEY_SQL} = ANY(:documentKeys)`, { documentKeys: documents.map((d) => d.key) })
        .groupBy(PACKING_DOCUMENT_KEY_SQL)
        .getRawMany();
      const idsByKey = new Map(members.map((m) => [m.key, String(m.ids).split(',')]));
      const groups = documents.map((d) => idsByKey.get(d.key) ?? []);
      const ids = groups.flat();
      let entries: ProductionEntry[] = [];
      if (ids.length > 0) {
        if (canNarrowSelect) {
          wholeDocumentsQb.leftJoin('pe.downtimeReason', 'entryReason', 'entryReason.companyId = pe.companyId')
            .addSelect(['entryReason.id', 'entryReason.name']);
        }
        entries = await wholeDocumentsQb.andWhere('pe.id = ANY(:documentRowIds)', { documentRowIds: ids }).getMany();
        await this.hydrateListEntries(entries, companyId);
      }
      const byId = new Map(entries.map((e) => [e.id, e]));
      const data = groups
        .map((g) => g.map((entryId) => byId.get(entryId)).filter((e): e is ProductionEntry => !!e))
        .filter((g) => g.length > 0)
        .map(consolidatePackingBatches);
      return { data, total: Number(counted?.total || 0), page, limit, summary };
    }

    qb.orderBy(orderColumn, sortDir === 'ASC' ? 'ASC' : 'DESC');
    if (packingSocFilter) qb.addOrderBy('pe.id', 'DESC');
    if (orderColumn === 'pe.entryDate') qb.addOrderBy('pe.createdAt', 'DESC');

    qb.skip((page - 1) * limit).take(limit);

    // A single parent reason cannot multiply rows or affect pagination.
    if (canNarrowSelect) {
      qb.leftJoin('pe.downtimeReason', 'entryReason', 'entryReason.companyId = pe.companyId')
        .addSelect(['entryReason.id', 'entryReason.name']);
    }
    const [data, total] = await qb.getManyAndCount();
    await this.hydrateListEntries(data, companyId);
    return { data, total, page, limit, summary };
  }

  private async hydrateListEntries(data: ProductionEntry[], companyId: string): Promise<void> {
    data.forEach(withPackingShiftHours);
    await populateAuditNames(this.entryRepo.manager.connection, data);
    await this.hydrateMasterTargetRates(data);
    await this.hydrateNestedItems(data);
    await Promise.all([
      this.hydrateReceiptWarehouses(data, companyId),
      this.hydrateDowntimes(data, companyId),
      this.hydrateShiftCrews(data, companyId),
    ]);
    data.forEach(withCutToLengthFigures);
  }

  /** False while the crew table is missing, so lists keep working without it. */
  private async hasShiftCrews(): Promise<boolean> {
    try {
      const [row] = await this.entryRepo.manager.query(`SELECT to_regclass('public.production_shift_crews') IS NOT NULL AS found`);
      return Boolean(row?.found);
    } catch {
      return false;
    }
  }

  /** Attaches the crew of each entry's shift: null when none is recorded, left out when it could not be read. */
  private async hydrateShiftCrews(entries: ProductionEntry[], companyId: string): Promise<void> {
    const runner = this.entryRepo.manager;
    if (!entries.length || !runner?.query) return;
    const slotOf = (e: ProductionEntry) => ({ departmentId: e.departmentId, shiftId: e.shiftId, date: String(e.entryDate) });
    try {
      const crews = await loadShiftCrews(runner, companyId, entries.map(slotOf));
      for (const entry of entries) Object.assign(entry, { shiftCrew: crews.get(shiftSlotKey(slotOf(entry))) ?? null });
    } catch (err) {
      this.logger.warn(`Shift crews unavailable: ${(err as Error)?.message}`);
    }
  }

  /**
   * Entries with overtime and the crews of their shifts. `read` runs the caller's
   * query with one more condition; without the crew table it falls back to the
   * overtime recorded on the entries.
   */
  private async readOvertime(companyId: string, read: (where: string) => Promise<any[]>): Promise<{ lines: any[]; crews: Map<string, ShiftCrew> }> {
    const recorded = `(${OVERTIME_SUM_SQL}) > 0`;
    try {
      const lines = await read(`(${recorded} OR ${CREW_OVERTIME_SQL})`);
      return { lines, crews: await loadShiftCrews(this.entryRepo.manager, companyId, lines) };
    } catch (err) {
      this.logger.warn(`Shift crews unavailable for overtime: ${(err as Error)?.message}`);
      return { lines: await read(recorded), crews: new Map() };
    }
  }

  /** `findOne` for the screens: the entry plus the crew of its shift. */
  async findOneWithCrew(id: string, companyId: string, allowedDivisionIds?: string[]): Promise<ProductionEntry> {
    const entry = await this.findOne(id, companyId, allowedDivisionIds);
    await this.hydrateShiftCrews([entry], companyId);
    return entry;
  }

  private async hydrateDowntimes(entries: ProductionEntry[], companyId: string) {
    if (!entries.length) return;
    type Stop = { id: string; reason: string | null; minutes: number; remarks: string | null };
    const byEntry = new Map<string, Stop[]>();
    // Restrict children to the authorized page. Join reason names in the same query
    // for older records that only have a lookup ID.
    try {
      const rows = await this.entryDowntimeRepo.createQueryBuilder('dt')
        .leftJoin('dt.downtimeReason', 'reason', 'reason.companyId = dt.companyId')
        .select(['dt.id', 'dt.productionEntryId', 'dt.downtimeHours', 'dt.downtimeReasonText',
          'dt.remarks', 'reason.id', 'reason.name'])
        .where('dt.companyId = :companyId', { companyId })
        .andWhere('dt.productionEntryId IN (:...ids)', { ids: entries.map(e => e.id) })
        .andWhere('dt.isActive = true')
        .orderBy('dt.productionEntryId', 'ASC')
        .addOrderBy('dt.lineNumber', 'ASC')
        .addOrderBy('dt.id', 'ASC')
        .getMany();
      for (const row of rows) {
        const stops = byEntry.get(row.productionEntryId) ?? [];
        stops.push({
          id: row.id,
          reason: row.downtimeReasonText?.trim() || row.downtimeReason?.name || null,
          minutes: Math.round(Number(row.downtimeHours) * 6000) / 100,
          remarks: row.remarks,
        });
        byEntry.set(row.productionEntryId, stops);
      }
    } catch (error) {
      // Legacy databases may lack the child table. Keep the parent hours available.
      if (!(error instanceof QueryFailedError) || error.driverError?.code !== '42P01') throw error;
      this.logger.warn('Downtime lines unavailable. Using entry totals.');
    }
    for (const entry of entries) {
      Object.assign(entry, { downtimes: byEntry.get(entry.id) ?? [] });
    }
  }

  /**
   * Ultra-fast query for Hand Packing & Packing Department Hub.
   * Directly fetches only packing entries without heavy audit/target joins.
   */
  async findPackingEntries(
    companyId: string,
    limit = 200,
    search?: string,
    opts: { allowedDivisionIds?: string[]; divisionId?: string } = {},
  ): Promise<any[]> {
    const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
    let searchClause = '';
    const params: any[] = [companyId];
    // Division isolation: only the caller's divisions (and the one picked).
    let divisionClause = '';
    if (Array.isArray(opts.allowedDivisionIds)) {
      params.push(opts.allowedDivisionIds);
      divisionClause += ` AND pe.division_id = ANY($${params.length}::uuid[])`;
    }
    if (opts.divisionId) {
      params.push(opts.divisionId);
      divisionClause += ` AND pe.division_id = $${params.length}::uuid`;
    }
    if (search?.trim()) {
      params.push(`%${search.trim()}%`);
      searchClause = ` AND (pe.remarks ILIKE $${params.length} OR pe.entry_number ILIKE $${params.length} OR it.item_code ILIKE $${params.length} OR it.name ILIKE $${params.length})`;
    } else {
      searchClause = ` AND pe.entry_date >= (CURRENT_DATE - INTERVAL '60 days')`;
    }
    params.push(safeLimit);
    const limitParam = `$${params.length}`;

    // The NEWEST rows within the limit (the old ASC + LIMIT returned the oldest
    // ones once the window held more than the limit), still returned oldest first.
    const rows = await this.entryRepo.query(
      `SELECT * FROM (SELECT pe.id, pe.entry_number AS "entryNumber", pe.entry_date AS "entryDate", pe.created_at AS "createdAt",
              pe.machine_no AS "machineNo", pe.operator_name AS "operatorName", pe.actual_quantity AS "actualQuantity",
              pe.remarks, pe.company_id AS "companyId", pe.inventory_reference_id AS "inventoryReferenceId",
              pe.packing_mode AS "packingMode",
              pe.item_id AS "itemId",
              it.item_code AS "itemCode", it.name AS "itemName", it.weight_per_piece AS "itemWeightPerPiece",
              it.selling_price AS "itemSellingPrice", it.cost_price AS "itemCostPrice",
              sh.id AS "shiftId", sh.name AS "shiftName",
              w.id AS "warehouseId", w.name AS "warehouseName", w.warehouse_code AS "warehouseCode"
       FROM production_entries pe
       LEFT JOIN items it ON it.id = pe.item_id
       LEFT JOIN shifts sh ON sh.id = pe.shift_id
       LEFT JOIN warehouses w ON w.id = pe.warehouse_id
       WHERE pe.company_id = $1
         AND pe.is_active = true
         AND (
           pe.remarks ILIKE '%[hand packing]%'
           OR pe.remarks ILIKE '%customer:%'
           OR pe.machine_no ILIKE 'hand-pack%'
           OR pe.remarks ILIKE '%[packing]%'
         )
         ${searchClause}${divisionClause}
       ORDER BY pe.entry_date DESC, pe.created_at DESC
       LIMIT ${limitParam}) newest
       ORDER BY "entryDate" ASC, "createdAt" ASC`,
      params,
    );

    return (rows || []).map((r: any) => ({
      id: r.id,
      entryNumber: r.entryNumber,
      entryDate: r.entryDate,
      createdAt: r.createdAt,
      machineNo: r.machineNo,
      operatorName: r.operatorName,
      actualQuantity: Number(r.actualQuantity || 0),
      remarks: r.remarks,
      packingMode: r.packingMode || 'FULL_SET',
      status: r.inventoryReferenceId ? 'POSTED' : 'COMPLETED',
      itemId: r.itemId,
      item: {
        id: r.itemId,
        itemCode: r.itemCode,
        name: r.itemName,
        weightPerPiece: r.itemWeightPerPiece ? Number(r.itemWeightPerPiece) : null,
        sellingPrice: r.itemSellingPrice ? Number(r.itemSellingPrice) : null,
        costPrice: r.itemCostPrice ? Number(r.itemCostPrice) : null,
      },
      shift: { id: r.shiftId, name: r.shiftName },
      warehouse: { id: r.warehouseId, name: r.warehouseName, warehouseCode: r.warehouseCode },
    }));
  }

  /**
   * TARGET GRID — ship the LOCKED planned hourly rate with every entry.
   *
   * Reads it straight from the row's own `machine_targets` snapshot record
   * (`target_quantity ÷ standard_hours`, e.g. SPK-01 = 34,560 ÷ 8 = 4,320/h)
   * so the browser never has to invent one. A single batched query per page —
   * no N+1, and the rate travels with the row the entry already points at,
   * so a later master revision cannot retroactively rewrite history.
   *
   * Deliberately NOT derived from `production_entries.target_quantity`: that
   * snapshot was prorated at SAVE time and silently goes stale when the hour
   * matrix is edited afterwards (only 179 of 211 master-linked rows still
   * satisfy `stored ÷ running = master rate` — SPK-01 / Tanveer Hussain holds
   * 12,960, i.e. 4,320 × 3 saved hours, on a row that now displays 7).
   *
   * Entries with no machine-linked target (manual entries) keep `null`; the
   * frontend falls back to their stored plan figure rather than guessing.
   */
  private async hydrateMasterTargetRates(entries: ProductionEntry[]): Promise<void> {
    if (!entries?.length) return;
    const ids = [...new Set(entries.map((e) => e.machineTargetId).filter((v): v is string => !!v))];
    if (!ids.length) {
      for (const e of entries) {
        e.targetPerHour = null;
        e.targetStandardHours = null;
        e.targetStandardQuantity = null;
      }
      return;
    }

    let targets: MachineTarget[] = [];
    try {
      targets = await this.entryRepo.manager
        .getRepository(MachineTarget)
        .find({ where: { id: In(ids) } });
    } catch {
      // The Target Master table is optional in some deployments; degrade to
      // "no rate" rather than failing the whole list over a display field.
      targets = [];
    }

    const byId = new Map(targets.map((t) => [t.id as string, t]));
    for (const e of entries) {
      const t = e.machineTargetId ? byId.get(e.machineTargetId) : undefined;
      if (!t) {
        e.targetPerHour = null;
        e.targetStandardHours = null;
        e.targetStandardQuantity = null;
        continue;
      }
      const qty = Number(t.targetQuantity);
      const std = Number(t.standardHours);
      e.targetPerHour = Number.isFinite(qty) && Number.isFinite(std) && std > 0
        ? Number((qty / std).toFixed(4))
        : null;
      e.targetStandardHours = Number.isFinite(std) && std > 0 ? std : null;
      e.targetStandardQuantity = Number.isFinite(qty) && qty > 0 ? qty : null;
    }
  }

  /**
   * MULTI-ITEM ACCORDION — ship each entry's produced child lines with the row.
   *
   * A production document can hold several items (an Inner + an Outer, two
   * spoke variants …) while `production_entries.item_id` only names the FIRST
   * one, so the grid showed a single product for a multi-product document.
   * One batched `In(ids)` query per page feeds the row's expand (➕) toggle —
   * no N+1, and nothing is aggregated or recomputed: the client renders
   * exactly what the child table holds.
   *
   * OUTPUT lines only. INPUT lines are consumed raw material and carry no
   * good production, so including them would show "0 pieces" rows that look
   * like production. A missing child table degrades to "no child lines"
   * rather than failing the list.
   */
  private async hydrateNestedItems(entries: ProductionEntry[]): Promise<void> {
    if (!entries?.length) return;
    const ids = [...new Set(entries.map((e) => e.id).filter((v): v is string => !!v))];
    if (!ids.length) return;

    const byEntry = new Map<string, ProductionEntryNestedItem[]>();
    try {
      const rows = await this.entryItemRepo.find({
        where: { productionEntryId: In(ids), entryKind: ProductionEntryItemKind.OUTPUT },
        relations: ['item', 'uom'],
        order: { lineNumber: 'ASC' },
      });
      for (const row of rows) {
        const list = byEntry.get(row.productionEntryId) ?? [];
        list.push({
          lineNumber: Number(row.lineNumber ?? 0),
          itemId: row.itemId ?? null,
          itemCode: row.item?.itemCode ?? null,
          itemName: row.item?.name ?? row.item?.shortName ?? null,
          uomCode: row.uom?.code ?? null,
          targetQuantity: this.round4(Number(row.targetQuantity ?? 0)),
          actualQuantity: this.round4(Number(row.actualQuantity ?? 0)),
          scrapQuantity: this.round4(Number(row.scrapQuantity ?? 0)),
          // Raw Item Master weight data — the client converts to KG with the
          // shared productionWeight helper, so grid and report agree.
          weightPerPiece: row.item?.weightPerPiece ?? null,
          weightPerMeter: row.item?.weightPerMeter ?? null,
          remarks: row.remarks ?? null,
        });
        byEntry.set(row.productionEntryId, list);
      }
    } catch {
      /* child table may not exist for legacy entries */
    }

    for (const e of entries) e.nestedItems = byEntry.get(e.id) ?? [];
  }

  /**
   * Hydrates the outbound receipt warehouse for each production entry from the stock ledger.
   * Single batched query per page matching PRODUCTION_RECEIPT movements.
   */
  private async hydrateReceiptWarehouses(entries: ProductionEntry[], companyId: string): Promise<void> {
    if (!entries?.length) return;
    const entryIds = entries.map((e) => e.id);
    try {
      const rows = await this.entryRepo.manager.query(
        `SELECT sl.reference_id, sl.warehouse_id, w.name AS warehouse_name, w.warehouse_code AS warehouse_code
         FROM stock_ledger sl
         LEFT JOIN warehouses w ON w.id = sl.warehouse_id
         WHERE sl.company_id = $1
           AND sl.reference_type = 'PRODUCTION_ENTRY'
           AND sl.transaction_type = 'PRODUCTION_RECEIPT'
           AND sl.reference_id = ANY($2)`,
        [companyId, entryIds],
      );
      const map = new Map<string, { id: string; name: string; warehouseCode: string }>();
      for (const r of rows) {
        if (r.reference_id && r.warehouse_id && !map.has(r.reference_id)) {
          map.set(r.reference_id, {
            id: r.warehouse_id,
            name: r.warehouse_name || '',
            warehouseCode: r.warehouse_code || '',
          });
        }
      }
      for (const e of entries) {
        const wh = map.get(e.id);
        if (wh) {
          (e as any).warehouseId = wh.id;
          (e as any).warehouse = wh;
        }
      }
    } catch {
      /* non-critical */
    }
  }

  async findOne(id: string, companyId: string, allowedDivisionIds?: string[]): Promise<ProductionEntry> {
    const entry = await this.entryRepo.findOne({
      where: { id, companyId },
      relations: [
        'division',
        'section',
        'department',
        'shift',
        'item.baseUom',
        'item.productionInItem',
        'item.productionInItem.baseUom',
        'item.productionInItem2',
        'item.productionInItem2.baseUom',
        'item.productionInItem3',
        'item.productionInItem3.baseUom',
        'uom',
        'machine',
        'downtimeReason',
        'productionOrder',
        'rawMaterialWarehouse',
        'warehouse',
      ],
    });
    if (!entry || !entry.isActive) {
      throw new NotFoundException(`Production Entry with ID '${id}' not found`);
    }
    // §18 — guessing an ID must not bypass the list filter.
    this.assertDivisionAccess(allowedDivisionIds, entry.divisionId, 'production entry');
    // Attach child production item lines + downtime lines for edit-mode UI
    try {
      const [items, downtimes] = await Promise.all([
        this.entryItemRepo.find({
          where: { productionEntryId: id },
          order: { lineNumber: 'ASC' },
          relations: ['item', 'uom', 'sourceWarehouse'],
        }),
        this.entryDowntimeRepo.find({
          where: { productionEntryId: id },
          order: { lineNumber: 'ASC' },
          relations: ['downtimeReason'],
        }),
      ]);
      (entry as any).items = items;
      (entry as any).componentItems = (items || []).filter((it) => it.entryKind === ProductionEntryItemKind.INPUT);
      (entry as any).downtimes = downtimes;
    } catch { /* child tables may not exist for legacy entries */ }
    // Attach the receipt warehouse from stock ledger when entry posted to inventory
    if (entry.inventoryReferenceId) {
      try {
        const ledgerRes = await this.stockLedgerService.findAll({
          companyId,
          referenceId: entry.id,
          referenceType: 'PRODUCTION_ENTRY',
          limit: 10,
        });
        const receiptMvt = (ledgerRes.data || []).find((m) => m.transactionType === 'PRODUCTION_RECEIPT');
        if (receiptMvt) {
          (entry as any).warehouseId = receiptMvt.warehouseId;
          (entry as any).warehouse = receiptMvt.warehouse;
        }
      } catch { /* ledger lookup non-critical */ }
    }
    // Attach the item's effective production route when available (for UI display).
    if (entry.itemId) {
      try {
        (entry as any).route = await this.productionRoutingService.getEffectiveRouteForItem(entry.itemId, companyId);
      } catch {
        (entry as any).route = null;
      }
    }
    // Same locked Target Master rate the grid ships — see hydrateMasterTargetRates.
    await this.hydrateMasterTargetRates([entry]);
    return withCutToLengthFigures(withPackingShiftHours(entry));
  }

  /**
   * Department-wise production report.
   * Groups by Division → Section → Department → Item/UOM so that quantities
   * with different UOMs are never added together.
   */
  async getReport(companyId: string, filters: {
    divisionId?: string;
    sectionId?: string;
    departmentId?: string;
    dateFrom?: string;
    dateTo?: string;
    shiftId?: string;
    machineNo?: string;
    machineId?: string;
    itemId?: string;
    uomId?: string;
    productionOrderId?: string;
    allowedDivisionIds?: string[];
  }): Promise<any> {
    /**
     * DATA SOURCE (Item Master driven — COMPLETE production-class catalogue):
     *
     * The report STARTS from the authoritative Products & Items records and LEFT
     * JOINs production/scrap aggregates. EVERY active Item Master record whose
     * Item Type is a production class — RAW_MATERIAL, WORK_IN_PROGRESS,
     * SEMI_FINISHED, FINISHED_GOOD — is a report row, regardless of whether it
     * has any production transaction. Items without transactions show their
     * Target/Actual/Scrap as zero (never dropped, never blank).
     *
     * No relational "production-flow" restriction (machine targets / BOM /
     * routings / entries) is applied to the item set: any such restriction
     * silently drops legitimate Item Master raw materials (the root cause of
     * "raw materials missing from the report"). Company isolation is enforced
     * via company_id on every item.
     *
     * Division/Department grouping uses the Item Master's OWN organizational
     * relationship (item.division_id / section / department), so the report is
     * Division → Department → Items from the authoritative Item record.
     *
     * Per-item master weights (weight_per_piece / weight_per_meter / weight)
     * are passed through unchanged — never computed, never defaulted to zero.
     */
    const { divisionId, sectionId, departmentId, dateFrom, dateTo, shiftId, machineNo, machineId, itemId, uomId, productionOrderId, allowedDivisionIds } = filters;

    // Production-class Item Types shown in the report (authoritative Item Master values).
    const ITEM_TYPE_FILTER = "i.item_type IN ('RAW_MATERIAL','WORK_IN_PROGRESS','SEMI_FINISHED','FINISHED_GOOD')";

    const itemWhere: string[] = ['i.company_id = $1'];
    const itemParams: unknown[] = [companyId];
    if (divisionId) { itemParams.push(divisionId); itemWhere.push(`i.division_id = $${itemParams.length}`); }
    // §16 — restrict the report's Item Master rows to the caller's divisions.
    if (allowedDivisionIds !== undefined && !isUnrestricted(allowedDivisionIds)) {
      if (allowedDivisionIds.length === 0) {
        itemWhere.push('FALSE');
      } else {
        const placeholders = allowedDivisionIds.map((id) => {
          itemParams.push(id);
          return `$${itemParams.length}`;
        });
        itemWhere.push(`i.division_id IN (${placeholders.join(', ')})`);
      }
    }
    if (sectionId) { itemParams.push(sectionId); itemWhere.push(`i.section_id = $${itemParams.length}`); }
    if (departmentId) { itemParams.push(departmentId); itemWhere.push(`i.department_id = $${itemParams.length}`); }
    if (itemId) { itemParams.push(itemId); itemWhere.push(`i.id = $${itemParams.length}`); }
    if (uomId) {
      itemParams.push(uomId);
      itemWhere.push(`(i.base_uom_id = $${itemParams.length}
        OR EXISTS (SELECT 1 FROM production_entries upe WHERE upe.item_id = i.id AND upe.uom_id = $${itemParams.length}))`);
    }

    const items = await this.itemRepo.manager.query(
      `SELECT
         i.id, i.item_code, i.name, i.item_type, i.material_role_usage,
         i.weight, i.weight_per_piece, i.weight_per_meter, i.weight_uom_id,
         wu.code AS weight_uom_code,
         idv.id AS item_division_id, idv.name AS item_division_name,
         isec.id AS item_section_id, isec.name AS item_section_name,
         idept.id AS item_department_id, idept.name AS item_department_name,
         bu.id AS base_uom_id, bu.code AS base_uom_code
       FROM items i
       LEFT JOIN uoms wu ON wu.id = i.weight_uom_id
       LEFT JOIN divisions idv ON idv.id = i.division_id
       LEFT JOIN sections isec ON isec.id = i.section_id
       LEFT JOIN departments idept ON idept.id = i.department_id
       LEFT JOIN uoms bu ON bu.id = i.base_uom_id
       WHERE i.company_id = $1 AND i.is_active = true
         AND ${ITEM_TYPE_FILTER}
         AND ${itemWhere.join(' AND ')}
       ORDER BY idv.name, isec.name, idept.name, i.item_code`,
      itemParams,
    );

    // Real production aggregates (target/actual/scrap/hours) per item + UOM.
    // Org/date/shift/machine/order filters apply ONLY to the entries aggregated —
    // the Item Master rows themselves always survive (their values become zero).
    // `deleted_at IS NULL`: this feeds a REPORT (target/actual/scrap per item),
    // so a row moved to the Recycle Bin must stop inflating the totals. Note the
    // Item-Master EXISTS probe above deliberately keeps NO such filter — those
    // rows survive regardless, per the comment.
    const aggWhere: string[] = ['pe.company_id = $1', 'pe.is_active = true', 'pe.deleted_at IS NULL'];
    const aggParams: unknown[] = [companyId];
    if (dateFrom) { aggParams.push(dateFrom); aggWhere.push(`pe.entry_date >= $${aggParams.length}`); }
    if (dateTo) { aggParams.push(dateTo); aggWhere.push(`pe.entry_date <= $${aggParams.length}`); }
    if (shiftId) { aggParams.push(shiftId); aggWhere.push(`pe.shift_id = $${aggParams.length}`); }
    if (machineNo) { aggParams.push(`%${machineNo}%`); aggWhere.push(`pe.machine_no ILIKE $${aggParams.length}`); }
    if (machineId) { aggParams.push(machineId); aggWhere.push(`pe.machine_id = $${aggParams.length}`); }
    if (productionOrderId) { aggParams.push(productionOrderId); aggWhere.push(`pe.production_order_id = $${aggParams.length}`); }
    // §16 — the aggregates behind those rows must also be division-scoped.
    if (allowedDivisionIds !== undefined && !isUnrestricted(allowedDivisionIds)) {
      if (allowedDivisionIds.length === 0) {
        aggWhere.push('FALSE');
      } else {
        const placeholders = allowedDivisionIds.map((id) => {
          aggParams.push(id);
          return `$${aggParams.length}`;
        });
        aggWhere.push(`pe.division_id IN (${placeholders.join(', ')})`);
      }
    }

    // Batches of one Spoke Packing shift share ONE target and ONE set of shift
    // hours: each batch carries its share by packed quantity, so the items of a
    // shift add up to the single daily target.
    const agg = await this.itemRepo.manager.query(
      `WITH scoped AS (
         SELECT pe.item_id, pe.uom_id, uom.code AS uom_code,
                pe.target_quantity, pe.actual_quantity, pe.scrap_quantity,
                ${REJECT_WEIGHT_GAP_SQL} AS reject_weight_gap,
                COALESCE(pe.process_scrap_kg, 0) AS process_scrap_kg,
                CASE WHEN ${SPOKE_PACKING_BATCH_SQL} THEN GREATEST(8 + ${OVERTIME_SUM_SQL} - COALESCE(pe.downtime_hours, 0), 0)
                     ELSE pe.running_hours END AS running_hours,
                pe.downtime_hours,
                CASE WHEN ${SPOKE_PACKING_BATCH_SQL} AND sh.planned_hours >= 12 THEN 8 + GREATEST(${OVERTIME_SUM_SQL}, 0)
                     ELSE COALESCE(NULLIF(sh.planned_hours, 0), pe.running_hours + pe.downtime_hours) END AS planned_hours,
                CASE WHEN ${CUT_TO_LENGTH_SQL} THEN ${CUT_TO_LENGTH_KG_SQL} END AS cut_kg,
                ${SPOKE_PACKING_BATCH_SQL} AS is_packing,
                ${PACKING_DOCUMENT_KEY_SQL} AS document_key
           FROM production_entries pe
           LEFT JOIN shifts sh ON sh.id = pe.shift_id
           LEFT JOIN uoms uom ON uom.id = pe.uom_id
           LEFT JOIN items item ON item.id = pe.item_id
          WHERE ${aggWhere.join(' AND ')}
       ), shared AS (
         SELECT s.*,
                CASE WHEN NOT s.is_packing THEN 1
                     WHEN SUM(s.actual_quantity) OVER w > 0 THEN s.actual_quantity / SUM(s.actual_quantity) OVER w
                     ELSE 1.0 / COUNT(*) OVER w END AS share,
                MAX(s.target_quantity) OVER w AS shift_target,
                MAX(s.running_hours) OVER w AS shift_running,
                MAX(s.planned_hours) OVER w AS shift_planned
           FROM scoped s
         WINDOW w AS (PARTITION BY s.document_key)
       )
       SELECT item_id, uom_id, uom_code,
              SUM(shift_target * share) AS target_quantity,
              SUM(actual_quantity) AS actual_quantity,
              SUM(scrap_quantity) AS scrap_quantity,
              SUM(reject_weight_gap) AS reject_weight_gap,
              SUM(process_scrap_kg) AS process_scrap_kg,
              CASE WHEN COUNT(cut_kg) = COUNT(*) THEN SUM(cut_kg) END AS cut_kg,
              SUM(shift_running * share) AS running_hours,
              SUM(downtime_hours) AS downtime_hours,
              SUM(shift_planned * share) AS planned_hours,
              COUNT(*) AS entry_count
         FROM shared
        GROUP BY item_id, uom_id, uom_code`,
      aggParams,
    );

    const aggByItem = new Map<string, any[]>();
    for (const row of agg) {
      const bucket = aggByItem.get(row.item_id) ?? [];
      bucket.push(row);
      aggByItem.set(row.item_id, bucket);
    }

    interface ItemGroup {
      itemId: string;
      itemCode: string;
      itemName: string;
      /** Item Master classification (RAW_MATERIAL, WORK_IN_PROGRESS, FINISHED_GOOD, …) — lets report tabs isolate raw-material scrap. */
      itemType: string;
      /** Material Role / Usage from the Item Master (e.g. 'Process Component Materials'). */
      materialRoleUsage: string;
      /** Item Master Division name (source of truth for mapping). */
      itemDivisionName: string;
      /** Item Master Section name. */
      itemSectionName: string;
      /** Item Master Department name. */
      itemDepartmentName: string;
      departmentId: string | null;
      divisionId: string | null;
      sectionId: string | null;
      uomId: string | null;
      uomCode: string;
      /** Item Master weight fields (passed through, null preserved — never computed, never zeroed). */
      baseWeight: number | null;
      weightPerPiece: number | null;
      weightPerMeter: number | null;
      weightUomCode: string | null;
      targetQuantity: number;
      actualQuantity: number;
      scrapQuantity: number;
      /** KG to add to the rejection weighed as this item: part of it was other items of the same entries. */
      rejectWeightGapKg?: number;
      processScrapKg: number;
      /** KG recorded by CCD Cutting & Packing, when every entry of this row came from there. */
      cutKg?: number | null;
      runningHours: number;
      downtimeHours: number;
      plannedHours: number;
      entryCount: number;
    }
    interface DeptGroup {
      departmentId: string;
      departmentCode: string;
      departmentName: string;
      divisionId: string | null;
      divisionName: string;
      sectionId: string | null;
      sectionName: string;
      itemsMap: Map<string, ItemGroup>;
    }

    const deptMap = new Map<string, DeptGroup>();

    const addToDept = (item: { divisionId: string | null; divisionName: string; sectionId: string | null; sectionName: string; departmentId: string | null; departmentName: string }, g: ItemGroup) => {
      const deptKey = item.departmentId ?? `unassigned-${item.divisionId ?? 'none'}-${item.sectionId ?? 'none'}`;
      let d = deptMap.get(deptKey);
      if (!d) {
        d = {
          departmentId: item.departmentId ?? deptKey,
          departmentCode: '',
          departmentName: item.departmentName ?? 'Unassigned',
          divisionId: item.divisionId,
          divisionName: item.divisionName || '–',
          sectionId: item.sectionId,
          sectionName: item.sectionName || '–',
          itemsMap: new Map(),
        };
        deptMap.set(deptKey, d);
      }
      d.itemsMap.set(`${g.itemId}:${g.uomId}`, g);
    };

    // Build one ItemGroup row per (item, uom): real aggregates from production
    // entries or COALESCE 0 for items without any transaction in scope.
    for (const it of items) {
      const base = {
        itemId: it.id,
        itemCode: it.item_code,
        itemName: it.name,
        itemType: it.item_type ?? '',
        materialRoleUsage: it.material_role_usage ?? '',
        itemDivisionName: it.item_division_name ?? '',
        itemSectionName: it.item_section_name ?? '',
        itemDepartmentName: it.item_department_name ?? '',
        departmentId: it.item_department_id ?? null,
        divisionId: it.item_division_id ?? null,
        sectionId: it.item_section_id ?? null,
      };
      const org = {
        divisionId: base.divisionId,
        divisionName: base.itemDivisionName,
        sectionId: base.sectionId,
        sectionName: base.itemSectionName,
        departmentId: base.departmentId,
        departmentName: base.itemDepartmentName,
      };
      const rows = aggByItem.get(it.id);
      if (rows && rows.length > 0) {
        for (const r of rows) {
addToDept(org, {
            ...base,
            uomId: r.uom_id ?? null,
            uomCode: r.uom_code ?? '',
            baseWeight: it.weight === null || it.weight === undefined ? null : Number(it.weight),
            weightPerPiece: it.weight_per_piece === null || it.weight_per_piece === undefined ? null : Number(it.weight_per_piece),
            weightPerMeter: it.weight_per_meter === null || it.weight_per_meter === undefined ? null : Number(it.weight_per_meter),
            weightUomCode: it.weight_uom_code ?? null,
            targetQuantity: Number(r.target_quantity),
            actualQuantity: Number(r.actual_quantity),
            scrapQuantity: Number(r.scrap_quantity),
            rejectWeightGapKg: Number(r.reject_weight_gap || 0),
            processScrapKg: Number(r.process_scrap_kg || 0),
            cutKg: r.cut_kg === null || r.cut_kg === undefined ? null : Number(r.cut_kg),
            runningHours: Number(r.running_hours),
            downtimeHours: Number(r.downtime_hours),
            plannedHours: Number(r.planned_hours),
            entryCount: Number(r.entry_count),
          });
        }
      } else {
        // Relevant configured item with NO production/scrap transaction in scope
        // — must STILL appear with zero values (§7 hard requirement).
        addToDept(org, {
          ...base,
          uomId: it.base_uom_id ?? null,
          uomCode: it.base_uom_code ?? '',
          baseWeight: it.weight === null || it.weight === undefined ? null : Number(it.weight),
          weightPerPiece: it.weight_per_piece === null || it.weight_per_piece === undefined ? null : Number(it.weight_per_piece),
          weightPerMeter: it.weight_per_meter === null || it.weight_per_meter === undefined ? null : Number(it.weight_per_meter),
          weightUomCode: it.weight_uom_code ?? null,
          targetQuantity: 0,
          actualQuantity: 0,
          scrapQuantity: 0,
          processScrapKg: 0,
          runningHours: 0,
          downtimeHours: 0,
          plannedHours: 0,
          entryCount: 0,
        });
      }
    }

    const decorate = (g: ItemGroup) => {
      // Derived report values (never persisted): Actual KG derives from Item
      // Master weights; Scrap % is against Actual KG (never Actual PCS).
      const actualKg = g.cutKg ?? calcActualKg(g.uomCode, g.actualQuantity, g.weightPerPiece, g.weightPerMeter);
      return {
        itemId: g.itemId,
        itemCode: g.itemCode,
        itemName: g.itemName,
        itemType: g.itemType,
        materialRoleUsage: g.materialRoleUsage,
        itemDivisionName: g.itemDivisionName,
        itemSectionName: g.itemSectionName,
        itemDepartmentName: g.itemDepartmentName,
        uomId: g.uomId,
        uomCode: g.uomCode,
        baseWeight: g.baseWeight,
        weightPerPiece: g.weightPerPiece,
        weightPerMeter: g.weightPerMeter,
        weightUomCode: g.weightUomCode,
        targetQuantity: this.round4(g.targetQuantity),
        actualQuantity: this.round4(g.actualQuantity),
        actualKg,
        scrapPct: calcScrapPct(g.scrapQuantity, actualKg),
        scrapQuantity: this.round4(g.scrapQuantity),
        rejectWeightGapKg: this.round4(g.rejectWeightGapKg || 0),
        processScrapKg: this.round4(g.processScrapKg || 0),
        runningHours: this.round2(g.runningHours),
        downtimeHours: this.round2(g.downtimeHours),
        plannedHours: this.round2(g.plannedHours),
        entryCount: g.entryCount,
        achievementPercentage: g.targetQuantity > 0 ? this.round2((g.actualQuantity / g.targetQuantity) * 100) : null,
        efficiencyPercentage: g.plannedHours > 0 ? this.round2((g.runningHours / g.plannedHours) * 100) : null,
      };
    };

    const departments = [...deptMap.values()].map((d) => {
      const itemsList = [...d.itemsMap.values()].map(decorate).sort((a, b) => a.itemCode.localeCompare(b.itemCode));
      return {
        departmentId: d.departmentId,
        departmentCode: d.departmentCode,
        departmentName: d.departmentName,
        divisionId: d.divisionId,
        divisionName: d.divisionName,
        sectionId: d.sectionId,
        sectionName: d.sectionName,
        items: itemsList,
        totalsByUom: [...new Set(itemsList.map((i) => i.uomCode))].map((uomCode) => {
          const groupItems = itemsList.filter((i) => i.uomCode === uomCode);
          const target = this.round4(groupItems.reduce((s, i) => s + i.targetQuantity, 0));
          const actual = this.round4(groupItems.reduce((s, i) => s + i.actualQuantity, 0));
          const planned = groupItems.reduce((s, i) => s + i.plannedHours, 0);
          return {
            uomCode,
            targetQuantity: target,
            actualQuantity: actual,
            scrapQuantity: this.round4(groupItems.reduce((s, i) => s + i.scrapQuantity, 0)),
            runningHours: this.round2(groupItems.reduce((s, i) => s + i.runningHours, 0)),
            downtimeHours: this.round2(groupItems.reduce((s, i) => s + i.downtimeHours, 0)),
            achievementPercentage: target > 0 ? this.round2((actual / target) * 100) : null,
            efficiencyPercentage: planned > 0 ? this.round2((groupItems.reduce((s, i) => s + i.runningHours, 0) / planned) * 100) : null,
            entryCount: groupItems.reduce((s, i) => s + i.entryCount, 0),
          };
        }),
      };
    });

    // Grand totals: aggregate ACROSS all departments per UOM (never sum across UOMs)
    const grandUomMap = new Map<string, ItemGroup>();
    for (const d of deptMap.values()) {
      for (const g of d.itemsMap.values()) {
        const key = `${g.itemId}:${g.uomId}`;
        const existing = grandUomMap.get(key);
        if (existing) {
          existing.targetQuantity += g.targetQuantity;
          existing.actualQuantity += g.actualQuantity;
          existing.scrapQuantity += g.scrapQuantity;
          existing.runningHours += g.runningHours;
          existing.downtimeHours += g.downtimeHours;
          existing.plannedHours += g.plannedHours;
          existing.entryCount += g.entryCount;
        } else {
          grandUomMap.set(key, { ...g });
        }
      }
    }
    const grandTotalsByUom = [...new Set([...grandUomMap.values()].map((g) => g.uomCode))].map((uomCode) => {
      const groups = [...grandUomMap.values()].filter((g) => g.uomCode === uomCode);
      const target = this.round4(groups.reduce((s, g) => s + g.targetQuantity, 0));
      const actual = this.round4(groups.reduce((s, g) => s + g.actualQuantity, 0));
      const running = this.round2(groups.reduce((s, g) => s + g.runningHours, 0));
      const planned = this.round2(groups.reduce((s, g) => s + g.plannedHours, 0));
      return {
        uomCode,
        targetQuantity: target,
        actualQuantity: actual,
        scrapQuantity: this.round4(groups.reduce((s, g) => s + g.scrapQuantity, 0)),
        runningHours: running,
        downtimeHours: this.round2(groups.reduce((s, g) => s + g.downtimeHours, 0)),
        plannedHours: planned,
        achievementPercentage: target > 0 ? this.round2((actual / target) * 100) : null,
        efficiencyPercentage: planned > 0 ? this.round2((running / planned) * 100) : null,
        entryCount: groups.reduce((s, g) => s + g.entryCount, 0),
      };
    });

    return {
      filters: filters ?? {},
      entryCount: agg.reduce((s: number, r: any) => s + Number(r.entry_count), 0),
      departments,
      grandTotalsByUom,
    };
  }

  // ─── Masters ────────────────────────────────────────────────────────────────

  async findMachines(
    companyId: string,
    filters?: { departmentId?: string; search?: string; allowedDivisionIds?: string[]; status?: MachineStatus },
  ): Promise<Machine[]> {
    const qb = this.machineRepo.createQueryBuilder('m')
      .leftJoinAndSelect('m.department', 'department')
      .where('m.companyId = :companyId', { companyId })
      .andWhere('m.isActive = true');
    const targetStatus = filters?.status ?? MachineStatus.ACTIVE;
    qb.andWhere('m.status = :targetStatus', { targetStatus });
    if (filters?.departmentId) qb.andWhere('m.departmentId = :departmentId', { departmentId: filters.departmentId });
    if (filters?.search) qb.andWhere('(m.machineCode ILIKE :search OR m.name ILIKE :search)', { search: `%${filters.search}%` });
    applyDivisionScopeFilter(qb, 'm.divisionId', filters?.allowedDivisionIds);
    qb.orderBy('m.machineCode', 'ASC');
    return qb.getMany();
  }

  async createMachine(dto: CreateMachineDto, companyId: string, userId?: string): Promise<Machine> {
    let divisionId: string | null = null;
    let sectionId: string | null = null;
    if (dto.departmentId) {
      const department = await this.validateDepartment(dto.departmentId);
      divisionId = department.divisionId ?? null;
      sectionId = department.sectionId ?? null;
    }
    const existing = await this.machineRepo.findOne({
      where: { companyId, machineCode: dto.machineCode, isActive: true },
    });
    if (existing) throw new ConflictException(`Machine '${dto.machineCode}' already exists in this company`);
    const machine = this.machineRepo.create({
      companyId,
      machineCode: dto.machineCode,
      name: dto.name,
      departmentId: dto.departmentId ?? null,
      divisionId,
      sectionId,
      description: dto.description ?? null,
      createdBy: userId ?? null,
      updatedBy: userId ?? null,
    });
    const saved = await this.machineRepo.save(machine);
    // Canonical stable deep-link payload (same as MachineService.create)
    saved.qrPayload = `/production/machines/${saved.id}`;
    return this.machineRepo.save(saved);
  }

  async findShifts(
    companyId: string,
    departmentId?: string,
    sectionId?: string,
    divisionId?: string,
  ): Promise<Shift[]> {
    if (departmentId) {
      const targetShifts = await this.shiftRepo
        .createQueryBuilder('s')
        .innerJoin(
          'machine_targets',
          'mt',
          'mt.shift_id = s.id AND mt.is_active = true AND mt.status = :status',
          { status: 'ACTIVE' },
        )
        .innerJoin(
          'machines',
          'm',
          'mt.machine_id = m.id AND m.is_active = true AND m.department_id = :departmentId',
          { departmentId },
        )
        .where('s.company_id = :companyId AND s.is_active = true', { companyId })
        .orderBy('s.shift_code', 'ASC')
        .getMany();

      if (targetShifts.length > 0) {
        return targetShifts;
      }
    } else if (sectionId) {
      const targetShifts = await this.shiftRepo
        .createQueryBuilder('s')
        .innerJoin(
          'machine_targets',
          'mt',
          'mt.shift_id = s.id AND mt.is_active = true AND mt.status = :status',
          { status: 'ACTIVE' },
        )
        .innerJoin(
          'machines',
          'm',
          'mt.machine_id = m.id AND m.is_active = true',
        )
        .leftJoin('departments', 'd', 'm.department_id = d.id')
        .where(
          's.company_id = :companyId AND s.is_active = true AND (m.section_id = :sectionId OR d.section_id = :sectionId)',
          { companyId, sectionId },
        )
        .orderBy('s.shift_code', 'ASC')
        .getMany();

      if (targetShifts.length > 0) {
        return targetShifts;
      }
    } else if (divisionId) {
      const targetShifts = await this.shiftRepo
        .createQueryBuilder('s')
        .innerJoin(
          'machine_targets',
          'mt',
          'mt.shift_id = s.id AND mt.is_active = true AND mt.status = :status',
          { status: 'ACTIVE' },
        )
        .innerJoin(
          'machines',
          'm',
          'mt.machine_id = m.id AND m.is_active = true',
        )
        .leftJoin('departments', 'd', 'm.department_id = d.id')
        .where(
          's.company_id = :companyId AND s.is_active = true AND (m.division_id = :divisionId OR d.division_id = :divisionId)',
          { companyId, divisionId },
        )
        .orderBy('s.shift_code', 'ASC')
        .getMany();

      if (targetShifts.length > 0) {
        return targetShifts;
      }
    }

    return this.shiftRepo.find({
      where: { companyId, isActive: true },
      order: { shiftCode: 'ASC' },
    });
  }

  async findDowntimeReasons(companyId: string): Promise<DowntimeReason[]> {
    const effectiveCompanyId = companyId || '7725aa04-a270-4314-9e82-90949cbe7791';
    const active = await this.downtimeReasonRepo.find({
      where: { companyId: effectiveCompanyId, isActive: true },
      order: { name: 'ASC', id: 'ASC' },
    });
    // Keep existing foreign keys without renaming master records used by older entries.
    const options = [
      ['Material Shortage', 'Material Shortage'],
      ['Bobbin Not Available', 'Bobbin not available'],
      ['Setup / Die & Machine Setting', 'Setup / Changeover'],
      ['Manpower / Operator Shortage', 'Manpower Unavailable'],
      ['No Order / Waiting', 'No Order / Waiting'],
      ['Power Outage / Load Shedding', 'Power Failure'],
      ['Electrical Maintenance', 'Electric Maintenance'],
      ['Mechanical Maintenance', 'Machine Maintenance'],
      ['Other', 'Other'],
    ];
    return options.flatMap(([name, legacy]) => {
      const row = active.find(r => r.name === name) ?? active.find(r => r.name === legacy);
      return row ? [Object.assign(row, { name })] : [];
    });
  }

  async createDowntimeReason(
    companyId: string,
    dto: CreateDowntimeReasonDto,
    userId?: string,
  ): Promise<DowntimeReason> {
    const trimmedName = (dto.name || '').trim();
    if (!trimmedName) {
      throw new BadRequestException('Downtime reason name is required');
    }

    const effectiveCompanyId = companyId || '7725aa04-a270-4314-9e82-90949cbe7791';

    // Deduplication guard: return existing active reason if matched (case-insensitive)
    const existing = await this.downtimeReasonRepo.findOne({
      where: { companyId: effectiveCompanyId, name: ILike(trimmedName), isActive: true },
    });
    if (existing) {
      return existing;
    }

    // Auto-generate code if omitted
    let candidateCode = dto.code
      ? dto.code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 45)
      : trimmedName.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 30);
    if (!candidateCode) {
      candidateCode = 'CUST';
    }

    let finalCode = candidateCode;
    let suffix = 1;
    while (await this.downtimeReasonRepo.findOne({ where: { companyId: effectiveCompanyId, code: finalCode } })) {
      finalCode = `${candidateCode.slice(0, 35)}_${suffix++}`;
    }

    const reason = this.downtimeReasonRepo.create({
      companyId: effectiveCompanyId,
      code: finalCode,
      name: trimmedName,
      description: dto.description?.trim() || 'Custom downtime reason added from shop floor entry',
      status: DowntimeReasonStatus.ACTIVE,
      isActive: true,
      createdBy: userId || null,
      updatedBy: userId || null,
    });

    return this.downtimeReasonRepo.save(reason);
  }

  /**
   * Duplicate-prevention UX: for a production date + shift combination, flag
   * every machine in the organizational scope as ENTERED or ENTRY_REQUIRED.
   * Purely advisory — the authoritative guard remains assertNoDuplicate()
   * (service) plus the partial unique index uq_prod_entries_unique_submission
   * (database). Matching is by machine_no (the same denormalized value the
   * duplicate check uses), case-insensitive.
   */
  async getMachineEntryStatus(
    companyId: string,
    filters: {
      entryDate: string;
      shiftId: string;
      divisionId?: string;
      sectionId?: string;
      departmentId?: string;
      allowedDivisionIds?: string[];
    },
  ): Promise<{
    data: Array<{
      id: string;
      systemCode: string;
      machineCode: string;
      name: string;
      machineStatus?: string;
      status: 'ENTERED' | 'ENTRY_REQUIRED';
      entryCount: number;
      divisionId: string | null;
      sectionId: string | null;
      departmentId: string | null;
      departmentName: string | null;
      targetQuantity?: number | null;
      /** Highest item target when the machine's item targets differ, else null. */
      targetQuantityMax?: number | null;
      actualQuantity?: number;
      uom?: string | null;
      achievementPercentage?: number | null;
      variance?: number | null;
      primaryEntryId?: string | null;
      remarks?: string | null;
      entries: Array<{
        id: string;
        entryId?: string;
        itemId: string;
        itemCode?: string | null;
        itemName: string | null;
        targetQuantity: number;
        actualQuantity: number;
        uom?: string | null;
        remarks?: string | null;
        operatorName?: string | null;
      }>;
    }>;
    meta: {
      totalMachines: number;
      enteredCount: number;
      entryRequiredCount: number;
      entryDate: string;
      shiftId: string;
    };
  }> {
    const { entryDate, shiftId, divisionId, sectionId, departmentId, allowedDivisionIds } = filters;

    const shift = await this.shiftRepo.findOne({
      where: { id: shiftId, companyId, isActive: true },
    });
    if (!shift) {
      throw new BadRequestException(`Shift '${shiftId}' not found for this company`);
    }

    const machinesQb = this.machineRepo
      .createQueryBuilder('m')
      .leftJoinAndSelect('m.department', 'department')
      .where('m.companyId = :companyId', { companyId })
      .andWhere('m.isActive = true')
      // Machines under maintenance (open breakdown job card) stay in the fleet:
      // operators still enter production and downtime hours for them.
      .andWhere('m.status IN (:...fleetStatuses)', { fleetStatuses: [MachineStatus.ACTIVE, MachineStatus.MAINTENANCE] });
    if (divisionId) machinesQb.andWhere('m.divisionId = :divisionId', { divisionId });
    applyDivisionScopeFilter(machinesQb, 'm.divisionId', allowedDivisionIds);
    if (sectionId) machinesQb.andWhere('m.sectionId = :sectionId', { sectionId });
    if (departmentId) machinesQb.andWhere('m.departmentId = :departmentId', { departmentId });
    machinesQb.orderBy('m.machineCode', 'ASC');
    const machines = await machinesQb.getMany();

    const entriesQb = this.entryRepo
      .createQueryBuilder('pe')
      .leftJoin('pe.item', 'item')
      .leftJoin('pe.uom', 'uom')
      .select([
        'pe.id',
        'pe.machineNo',
        'pe.itemId',
        'pe.targetQuantity',
        'pe.actualQuantity',
        'pe.operatorName',
        // Remarks / Reason: the fleet WhatsApp report prints it below 70%.
        'pe.remarks',
        'item.name',
        'uom.code',
        'uom.symbol',
      ])
      .where('pe.companyId = :companyId', { companyId })
      .andWhere('pe.isActive = true')
      .andWhere('pe.entryDate = :entryDate', { entryDate })
      .andWhere('pe.shiftId = :shiftId', { shiftId });
    if (divisionId) entriesQb.andWhere('pe.divisionId = :divisionId', { divisionId });
    applyDivisionScopeFilter(entriesQb, 'pe.divisionId', allowedDivisionIds);
    if (sectionId) entriesQb.andWhere('pe.sectionId = :sectionId', { sectionId });
    if (departmentId) entriesQb.andWhere('pe.departmentId = :departmentId', { departmentId });
    const entries = await entriesQb.getMany();
    await this.hydrateNestedItems(entries);
    // An operator saved as an HR employee code or id prints as the employee's
    // full name (the field normally holds the name itself).
    const operatorNames = await this.resolveOperatorNames(companyId, entries.map((e) => e.operatorName));
    for (const e of entries) {
      const key = (e.operatorName || '').trim();
      if (key && operatorNames.has(key.toUpperCase())) e.operatorName = operatorNames.get(key.toUpperCase())!;
    }

    let activeTargets: any[] = [];
    if (typeof (this.machineTargetService as any)?.findActiveTargetsForShift === 'function') {
      try {
        activeTargets = await this.machineTargetService.findActiveTargetsForShift(
          companyId,
          shiftId,
          entryDate,
          machines.map((m) => m.id),
        );
      } catch (err) {
        this.logger.warn(`Machine target lookup failed: ${(err as Error)?.message}`);
        activeTargets = [];
      }
    }
    // Shift target per machine. Item targets that differ give a min to max
    // range; they are alternatives, so they are never added together, and only
    // targets in the newest target's unit are compared.
    const targetsByMachineId = new Map<string, { min: number; max: number; uomId: string; uom: any }>();
    for (const t of activeTargets) {
      if (!t.machineId) continue;
      const qty = Number(t.targetQuantity);
      const range = targetsByMachineId.get(t.machineId);
      if (!range) {
        targetsByMachineId.set(t.machineId, { min: qty, max: qty, uomId: t.uomId, uom: t.uom });
      } else if (range.uomId === t.uomId) {
        range.min = Math.min(range.min, qty);
        range.max = Math.max(range.max, qty);
      }
    }

    const entriesByMachineNo = new Map<string, ProductionEntry[]>();
    for (const e of entries) {
      const key = (e.machineNo ?? '').trim().toLowerCase();
      if (!key) continue;
      const bucket = entriesByMachineNo.get(key);
      if (bucket) bucket.push(e);
      else entriesByMachineNo.set(key, [e]);
    }

    const data = machines.map((m) => {
      const machineEntries = entriesByMachineNo.get(m.machineCode.trim().toLowerCase()) ?? [];
      const hasEntries = machineEntries.length > 0;
      const targetRecord = targetsByMachineId.get(m.id);

      let targetQuantity: number | null = null;
      let targetQuantityMax: number | null = null;
      let actualQuantity = 0;
      let uom: string | null = null;
      const useShiftTarget = () => {
        targetQuantity = targetRecord ? targetRecord.min : null;
        targetQuantityMax = targetRecord && targetRecord.max > targetRecord.min ? targetRecord.max : null;
      };

      if (hasEntries) {
        actualQuantity = machineEntries.reduce((sum, e) => sum + Number(e.actualQuantity || 0), 0);
        targetQuantity = machineEntries.reduce((sum, e) => sum + Number(e.targetQuantity || 0), 0);
        if (!targetQuantity && targetRecord) useShiftTarget();
        const firstWithUom = machineEntries.find((e: any) => e.uom?.code || e.uom?.symbol);
        uom = (firstWithUom as any)?.uom?.code ?? (firstWithUom as any)?.uom?.symbol ?? targetRecord?.uom?.code ?? null;
      } else {
        actualQuantity = 0;
        useShiftTarget();
        uom = targetRecord?.uom?.code ?? targetRecord?.uom?.symbol ?? null;
      }

      const achievementPercentage = targetQuantity && targetQuantity > 0
        ? Number(((actualQuantity / targetQuantity) * 100).toFixed(2))
        : null;

      // A range has no single figure to be short of until an item is entered.
      const variance = targetQuantity !== null && targetQuantityMax === null
        ? Number((actualQuantity - targetQuantity).toFixed(4))
        : null;

      const machineItems: Array<{
        id: string;
        entryId: string;
        itemId: string;
        itemCode?: string | null;
        itemName: string | null;
        targetQuantity: number;
        actualQuantity: number;
        uom?: string | null;
        remarks?: string | null;
        operatorName?: string | null;
      }> = [];

      for (const e of machineEntries) {
        if (e.nestedItems && e.nestedItems.length > 0) {
          for (const ni of e.nestedItems) {
            machineItems.push({
              id: `${e.id}_${ni.lineNumber || ni.itemId}`,
              entryId: e.id,
              itemId: ni.itemId || e.itemId,
              itemCode: ni.itemCode || null,
              itemName: ni.itemName || (e.item as any)?.name || null,
              targetQuantity: Number(ni.targetQuantity || 0),
              actualQuantity: Number(ni.actualQuantity || 0),
              uom: ni.uomCode ?? (e.uom as any)?.code ?? (e.uom as any)?.symbol ?? null,
              remarks: (e.remarks || '').trim() || null,
              operatorName: (e.operatorName || '').trim() || null,
            });
          }
        } else {
          machineItems.push({
            id: e.id,
            entryId: e.id,
            itemId: e.itemId,
            itemCode: (e.item as any)?.itemCode ?? null,
            itemName: (e.item as any)?.name ?? null,
            targetQuantity: Number(e.targetQuantity || 0),
            actualQuantity: Number(e.actualQuantity || 0),
            uom: (e.uom as any)?.code ?? (e.uom as any)?.symbol ?? null,
            remarks: (e.remarks || '').trim() || null,
            operatorName: (e.operatorName || '').trim() || null,
          });
        }
      }

      const primaryEntryId = machineEntries[0]?.id ?? null;
      const machineRemarks = Array.from(
        new Set(machineEntries.map((e) => (e.remarks || '').trim()).filter(Boolean)),
      ).join('\n') || null;

      return {
        id: m.id,
        systemCode: m.machineId,
        machineCode: m.machineCode,
        name: m.name,
        machineStatus: m.status,
        status: (hasEntries ? 'ENTERED' : 'ENTRY_REQUIRED') as 'ENTERED' | 'ENTRY_REQUIRED',
        entryCount: machineEntries.length,
        primaryEntryId,
        remarks: machineRemarks,
        divisionId: m.divisionId,
        sectionId: m.sectionId,
        departmentId: m.departmentId,
        departmentName: m.department?.name ?? null,
        targetQuantity,
        targetQuantityMax,
        actualQuantity,
        uom,
        achievementPercentage,
        variance,
        entries: machineItems,
      };
    });

    const enteredCount = data.filter((d) => d.status === 'ENTERED').length;
    return {
      data,
      meta: {
        totalMachines: data.length,
        enteredCount,
        entryRequiredCount: data.length - enteredCount,
        entryDate,
        shiftId,
      },
    };
  }

  /**
   * HR full names for operator values that are an employee code (e.g.
   * "EMP-0012") or an employee id. Keys are upper-cased; plain names are left
   * out (they are already what should print).
   */
  private async resolveOperatorNames(companyId: string, values: Array<string | null | undefined>): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const candidates = [...new Set(values.map((v) => (v || '').trim()).filter((v) => v && (uuid.test(v) || /\d/.test(v)) && v.length <= 64))];
    if (!candidates.length) return result;
    const ids = candidates.filter((v) => uuid.test(v));
    const codes = candidates.filter((v) => !uuid.test(v)).map((v) => v.toUpperCase());
    try {
      const rows: Array<{ id: string; code: string | null; name: string | null }> = await this.entryRepo.manager.query(
        `SELECT e.id::text AS id, e.employee_code AS code,
                NULLIF(TRIM(CONCAT_WS(' ', e.first_name, e.last_name)), '') AS name
           FROM hr_employees e
          WHERE e.company_id = $1
            AND (e.id::text = ANY($2::text[]) OR UPPER(e.employee_code) = ANY($3::text[]))`,
        [companyId, ids, codes],
      );
      for (const r of rows || []) {
        if (!r.name) continue;
        result.set(String(r.id).toUpperCase(), r.name);
        if (r.code) result.set(String(r.code).toUpperCase(), r.name);
      }
    } catch (err) {
      this.logger.warn(`operator name lookup skipped: ${(err as any)?.message || err}`);
    }
    return result;
  }

  /**
   * Aggregates production entries by Operator and Date to eliminate duplicate
   * operator counts and duplicate overtime when operators log multiple machine entries
   * on the same date.
   */
  /**
   * Production Dashboard scrap & overtime analytics, aggregated in SQL over
   * the FULL selected period (no 60-day / 200-row list window).
   *
   * Scrap: `scrap_quantity` is stored in the entry's own UOM (M, PCS, KG…) and
   * is converted to real KG through the Item Master weights (weight per meter
   * / per piece) — a meter is never labelled as a kilogram. Process scrap is
   * already KG. Packing & plating have no cutting scrap, so their process
   * scrap is reported as part rejection (same rule as the department rows).
   *
   * Overtime: man-hours of people (see `manpowerOvertime`): crew count x hours
   * per person for a shift with a crew, else one figure per operator and date,
   * never the sum over machines. Machine-wise overtime is MAX per (machine,
   * date, shift). Missing overtime is never invented.
   */
  async getDashboardAnalytics(
    companyId: string,
    filters: {
      divisionId?: string;
      sectionId?: string;
      departmentId?: string;
      dateFrom?: string;
      dateTo?: string;
      allowedDivisionIds?: string[];
    } = {},
  ) {
    const scoped = () => {
      const qb = this.entryRepo
        .createQueryBuilder('pe')
        .leftJoin('pe.department', 'department')
        .leftJoin('pe.machine', 'machine')
        .leftJoin('pe.uom', 'uom')
        .leftJoin('pe.item', 'item')
        .where('pe.companyId = :companyId', { companyId })
        .andWhere('pe.isActive = true');
      if (filters.divisionId) qb.andWhere('pe.divisionId = :divisionId', { divisionId: filters.divisionId });
      applyDivisionScopeFilter(qb, 'pe.divisionId', filters.allowedDivisionIds);
      if (filters.sectionId) qb.andWhere('pe.sectionId = :sectionId', { sectionId: filters.sectionId });
      if (filters.departmentId) qb.andWhere('pe.departmentId = :departmentId', { departmentId: filters.departmentId });
      if (filters.dateFrom) qb.andWhere('pe.entryDate >= :dateFrom', { dateFrom: filters.dateFrom });
      if (filters.dateTo) qb.andWhere('pe.entryDate <= :dateTo', { dateTo: filters.dateTo });
      return qb;
    };

    // Cut-to-length rows sit in a packing department but do lose material to cutting.
    const NO_CUTTING_SQL = `((COALESCE(department.name, '') ILIKE '%pack%' OR COALESCE(department.name, '') ILIKE '%plat%') AND NOT ${CUT_TO_LENGTH_SQL})`;
    const PART_REJECT_KG_SQL =
      `${REJECT_KG_SQL} + CASE WHEN ${NO_CUTTING_SQL} THEN COALESCE(pe.process_scrap_kg, 0) ELSE 0 END`;
    const PROCESS_SCRAP_KG_SQL = `CASE WHEN ${NO_CUTTING_SQL} THEN 0 ELSE COALESCE(pe.process_scrap_kg, 0) END`;
    const HAS_SCRAP_SQL = '(COALESCE(pe.scrap_quantity, 0) > 0 OR COALESCE(pe.process_scrap_kg, 0) > 0)';
    const MACHINE_CODE_SQL = "COALESCE(machine.machine_code, pe.machine_no, 'Unassigned')";
    const r2 = (v: unknown) => Math.round(Number(v || 0) * 100) / 100;

    const scrapSelect = [
      `COUNT(*) FILTER (WHERE ${HAS_SCRAP_SQL})::int AS "entries"`,
      `COALESCE(SUM(${PART_REJECT_KG_SQL}), 0)::float AS "partRejectKg"`,
      `COALESCE(SUM(${PROCESS_SCRAP_KG_SQL}), 0)::float AS "processScrapKg"`,
      `COALESCE(SUM(${ACTUAL_KG_SQL}), 0)::float AS "producedKg"`,
    ];

    const [machineRows, departmentRows, { lines: otRows, crews }] = await Promise.all([
      scoped()
        .select([
          'pe.machine_id AS "machineId"',
          `${MACHINE_CODE_SQL} AS "machineCode"`,
          'MAX(machine.name) AS "machineName"',
          'pe.department_id AS "departmentId"',
          'MAX(department.name) AS "departmentName"',
          ...scrapSelect,
        ])
        .groupBy('pe.machine_id')
        .addGroupBy(MACHINE_CODE_SQL)
        .addGroupBy('pe.department_id')
        .getRawMany(),
      scoped()
        .select([
          'pe.department_id AS "departmentId"',
          'MAX(department.name) AS "departmentName"',
          ...scrapSelect,
        ])
        .groupBy('pe.department_id')
        .getRawMany(),
      this.readOvertime(companyId, (where) => scoped()
        .select([
          'pe.id AS "id"',
          `TO_CHAR(pe.entry_date, 'YYYY-MM-DD') AS "date"`,
          'pe.shift_id AS "shiftId"',
          'pe.department_id AS "departmentId"',
          'department.name AS "departmentName"',
          'pe.machine_id AS "machineId"',
          `${MACHINE_CODE_SQL} AS "machineCode"`,
          'pe.operator_name AS "operatorName"',
          `(${OVERTIME_SUM_SQL})::float AS "hours"`,
        ])
        .andWhere(where)
        .getRawMany()),
    ]);

    const mapScrap = (r: any) => ({
      entries: Number(r.entries || 0),
      partRejectKg: r2(r.partRejectKg),
      processScrapKg: r2(r.processScrapKg),
      totalScrapKg: r2(Number(r.partRejectKg || 0) + Number(r.processScrapKg || 0)),
      producedKg: r2(r.producedKg),
    });

    // ── Overtime ──────────────────────────────────────────────────────────
    const machineSlot = new Map<string, { machine: string; hours: number }>(); // machine|date|shift
    const deptNames = new Map<string, string>();
    const linesByDept = new Map<string, OvertimeLine[]>();
    const machineInfo = new Map<string, { machineId: string | null; machineCode: string; departmentId: string | null }>();

    for (const r of otRows) {
      const dept = String(r.departmentId || 'unassigned');
      deptNames.set(dept, r.departmentName || 'Unassigned');
      if (!linesByDept.has(dept)) linesByDept.set(dept, []);
      linesByDept.get(dept)!.push(r);

      const hours = Number(r.hours || 0);
      if (!(hours > 0)) continue; // the crew's overtime only
      const machineKey = r.machineId ? String(r.machineId) : `code:${r.machineCode}`;
      machineInfo.set(machineKey, { machineId: r.machineId || null, machineCode: r.machineCode, departmentId: r.departmentId || null });
      const slotKey = `${machineKey}|${r.date}|${r.shiftId || ''}`;
      const slot = machineSlot.get(slotKey);
      if (!slot || hours > slot.hours) machineSlot.set(slotKey, { machine: machineKey, hours });
    }

    const overtime = manpowerOvertime(otRows, crews);
    const overtimeByDept = [...linesByDept].map(([dept, lines]) => ({ dept, ...manpowerOvertime(lines, crews) }));
    // Operator's home department = where most of their overtime was worked.
    const homeDept = new Map<string, { dept: string; hours: number }>();
    for (const { dept, people } of overtimeByDept) {
      for (const { key, hours } of people) {
        if (hours > (homeDept.get(key)?.hours ?? 0)) homeDept.set(key, { dept, hours });
      }
    }

    const perMachine = new Map<string, number>();
    for (const v of machineSlot.values()) perMachine.set(v.machine, (perMachine.get(v.machine) || 0) + v.hours);

    const deptId = (k: string) => (k === 'unassigned' ? null : k);

    return {
      scrap: {
        byMachine: machineRows
          .map((r: any) => ({
            machineId: r.machineId || null,
            machineCode: r.machineCode,
            machineName: r.machineName || r.machineCode,
            departmentId: r.departmentId || null,
            departmentName: r.departmentName || 'Unassigned',
            ...mapScrap(r),
          }))
          .filter((r) => r.totalScrapKg > 0 || r.producedKg > 0),
        byDepartment: departmentRows.map((r: any) => ({
          departmentId: r.departmentId || null,
          departmentName: r.departmentName || 'Unassigned',
          ...mapScrap(r),
        })),
      },
      overtime: {
        totalHours: overtime.manHours,
        byOperator: overtime.people
          .map((p) => {
            const dept = homeDept.get(p.key)?.dept ?? 'unassigned';
            return { ...p, departmentId: deptId(dept), departmentName: deptNames.get(dept) || 'Unassigned' };
          })
          .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name)),
        byOperatorDepartment: overtimeByDept
          .flatMap(({ dept, people }) => people.map(({ key, name, hours }) => ({
            key, name, departmentId: deptId(dept), departmentName: deptNames.get(dept) || 'Unassigned', hours,
          })))
          .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name)),
        byDepartment: overtimeByDept
          .filter((d) => d.manHours > 0)
          .map(({ dept, manHours }) => ({ departmentId: deptId(dept), departmentName: deptNames.get(dept) || 'Unassigned', hours: manHours }))
          .sort((a, b) => b.hours - a.hours),
        byMachine: [...perMachine.entries()]
          .map(([key, hours]) => {
            const info = machineInfo.get(key)!;
            return {
              machineId: info.machineId,
              machineCode: info.machineCode,
              departmentId: info.departmentId,
              departmentName: deptNames.get(info.departmentId || 'unassigned') || 'Unassigned',
              hours: r2(hours),
            };
          })
          .sort((a, b) => b.hours - a.hours || a.machineCode.localeCompare(b.machineCode)),
      },
    };
  }

  async getOperatorDailySummary(
    companyId: string,
    filters: {
      entryDate?: string;
      dateFrom?: string;
      dateTo?: string;
      departmentId?: string;
      divisionId?: string;
      shiftId?: string;
    },
  ) {
    const qb = this.entryRepo.createQueryBuilder('pe');
    qb.where('pe.company_id = :companyId', { companyId });

    if (filters.entryDate) {
      qb.andWhere('pe.entry_date = :entryDate', { entryDate: filters.entryDate });
    } else {
      if (filters.dateFrom) {
        qb.andWhere('pe.entry_date >= :dateFrom', { dateFrom: filters.dateFrom });
      }
      if (filters.dateTo) {
        qb.andWhere('pe.entry_date <= :dateTo', { dateTo: filters.dateTo });
      }
    }

    if (filters.departmentId) {
      qb.andWhere('pe.department_id = :departmentId', { departmentId: filters.departmentId });
    }
    if (filters.divisionId) {
      qb.andWhere('pe.division_id = :divisionId', { divisionId: filters.divisionId });
    }
    if (filters.shiftId) {
      qb.andWhere('pe.shift_id = :shiftId', { shiftId: filters.shiftId });
    }

    // LEVEL 1: Collapse multiple machine entries per operator and date
    qb.select([
      'pe.operator_name AS "operatorName"',
      'pe.entry_date AS "entryDate"',
      'COUNT(pe.id)::int AS "entriesCount"',
      'COUNT(DISTINCT pe.machine_no)::int AS "machinesCount"',
      'SUM(COALESCE(pe.actual_quantity, 0))::float AS "totalActualQty"',
      'SUM(COALESCE(pe.running_hours, 0))::float AS "totalRunningHours"',
      `MAX(${OVERTIME_SUM_SQL})::float AS "operatorOvertime"`,
    ]);
    qb.groupBy('pe.operator_name');
    qb.addGroupBy('pe.entry_date');

    const rawRows = await qb.getRawMany();

    // LEVEL 2: Roll up per operator across dates in the filter
    const operatorMap = new Map<string, {
      operatorName: string;
      totalActualQty: number;
      totalRunningHours: number;
      totalOtHours: number;
      entriesCount: number;
      machinesCount: number;
      activeDays: number;
    }>();

    for (const r of rawRows) {
      const op = (r.operatorName || '').trim() || 'Unknown Operator';
      const ot = Number(r.operatorOvertime || 0);
      const actual = Number(r.totalActualQty || 0);
      const run = Number(r.totalRunningHours || 0);
      const entries = Number(r.entriesCount || 0);
      const machines = Number(r.machinesCount || 0);

      if (!operatorMap.has(op)) {
        operatorMap.set(op, {
          operatorName: op,
          totalActualQty: 0,
          totalRunningHours: 0,
          totalOtHours: 0,
          entriesCount: 0,
          machinesCount: 0,
          activeDays: 0,
        });
      }
      const item = operatorMap.get(op)!;
      item.totalActualQty += actual;
      item.totalRunningHours += run;
      item.totalOtHours += ot; // Each date's max OT is added once per date
      item.entriesCount += entries;
      item.machinesCount = Math.max(item.machinesCount, machines);
      item.activeDays += 1;
    }

    const operatorBreakdown = Array.from(operatorMap.values())
      .map((o) => ({
        ...o,
        totalOtHours: Math.round(o.totalOtHours * 10) / 10,
        totalActualQty: Math.round(o.totalActualQty * 100) / 100,
        totalRunningHours: Math.round(o.totalRunningHours * 10) / 10,
      }))
      .sort((a, b) => b.totalOtHours - a.totalOtHours);

    const uniqueActiveOperators = operatorMap.size;
    const totalOvertimeHours = Math.round(
      operatorBreakdown.reduce((sum, op) => sum + op.totalOtHours, 0) * 10,
    ) / 10;
    const avgOtPerOperator = uniqueActiveOperators > 0
      ? Math.round((totalOvertimeHours / uniqueActiveOperators) * 10) / 10
      : 0;

    return {
      uniqueActiveOperators,
      totalOvertimeHours,
      avgOtPerOperator,
      operatorBreakdown,
      dailyBreakdown: rawRows,
    };
  }

  // ─── Commands ───────────────────────────────────────────────────────────────

  /**
   * PROMPT-11: everything the Daily Entry form needs in ONE call —
   * machine-target resolution (item-aware), the shift's planned hours and,
   * when available, the item's effective production route.
   * Route absence is NOT an error: daily entries are valid without routing.
   */
  async resolveEntryContext(
    companyId: string,
    query: { machineId?: string; shiftId?: string; productionDate?: string; itemId?: string; uomId?: string },
  ): Promise<any> {
    const resolution = await this.machineTargetService.resolve(query as any, companyId);
    const shift = query.shiftId
      ? await this.shiftRepo.findOne({ where: { id: query.shiftId, companyId } })
      : null;
    const effectiveItemId = query.itemId ?? resolution.item?.id ?? null;
    let route: any = null;
    if (effectiveItemId) {
      try {
        route = await this.productionRoutingService.getEffectiveRouteForItem(effectiveItemId, companyId);
      } catch {
        route = null;
      }
    }
    return {
      ...resolution,
      plannedHours: Number(shift?.plannedHours ?? 0),
      route,
    };
  }

  async listPackingSocOptions(companyId: string, itemId: string, divisions?: string[]) {
    return (await packingSocOptions(this.entryRepo.manager, companyId, itemId, divisions))
      .filter((option) => option.remainingGross > 0);
  }

  private async validatePackingAssignment(
    manager: EntityManager, entry: ProductionEntry, soc: string, outputs: OutputLine[],
    divisions?: string[], excludeEntryId?: string,
  ): Promise<void> {
    const lines = [{ itemId: entry.itemId, uomId: entry.uomId, actualQuantity: entry.actualQuantity },
      ...outputs.filter((line) => line.itemId && line.itemId !== entry.itemId && Number(line.actualQuantity) > 0)];
    const quantities = new Map<string, number>();
    for (const line of lines) {
      const itemId = line.itemId!;
      const [unit] = await manager.query(
        'SELECT u.code, i.packaging_size FROM public.uoms u JOIN public.items i ON i.id = $2 WHERE u.id = $1',
        [line.uomId ?? entry.uomId, itemId],
      );
      const gross = toGrs(line.actualQuantity, unit?.code, unit?.packaging_size);
      if (gross == null || gross <= 0) throw new BadRequestException('Enter a positive packing quantity with a supported unit.');
      quantities.set(itemId, (quantities.get(itemId) ?? 0) + gross);
    }
    let destination: Awaited<ReturnType<typeof requirePackingSoc>> | undefined;
    for (const [itemId, gross] of quantities) {
      destination = await requirePackingSoc(manager, entry.companyId, itemId, soc, gross, divisions, excludeEntryId);
    }
    if (!destination) throw new BadRequestException('Select an item for this packing assignment.');
    entry.remarks = (entry.remarks || '').replace(/(\bSOC:\s*)[^|\]\r\n]+/i, (_, prefix) => prefix + destination.orderNumber + ' ');
    entry.remarks = /\bCustomer:/i.test(entry.remarks)
      ? entry.remarks.replace(/(\bCustomer:\s*)[^|\]\r\n]+/i, (_, prefix) => prefix + destination.customer + ' ')
      : entry.remarks + ' | Customer: ' + destination.customer;
  }

  /**
   * Scrap guards for Daily Production Entry (create and edit):
   *  - Product Rejection may not exceed the good production of the same line
   *    (both are in the line's own unit).
   *  - Process Scrap (KG) must be below the produced weight, and is not
   *    accepted on stages without cutting scrap (Spiral, Packing, Plating).
   *  - Rejection above 5 % of production needs a written reason.
   * Violations are 400 Bad Request with a plain-English message.
   */
  private async assertScrapRules(
    companyId: string,
    input: {
      departmentId?: string | null;
      itemId?: string | null;
      uomId?: string | null;
      actualQuantity?: number | null;
      scrapQuantity?: number | null;
      processScrapKg?: number | null;
      items?: Array<{ itemId?: string | null; uomId?: string | null; actualQuantity?: number; scrapQuantity?: number; remarks?: string | null }>;
      reasonTexts: Array<string | null | undefined>;
      checkScrap: boolean;
      checkProcessScrap: boolean;
    },
  ): Promise<void> {
    const n = (v: unknown) => {
      const x = Number(v);
      return Number.isFinite(x) ? x : 0;
    };
    const fmt = (v: number) => String(Math.round(v * 10000) / 10000);
    const outputLines = (input.items ?? []).filter((l) => l && (l.itemId || l.actualQuantity !== undefined || l.scrapQuantity !== undefined));
    const lines = outputLines.length > 0
      ? outputLines.map((l) => ({ itemId: l.itemId || input.itemId || null, uomId: l.uomId || null, actual: n(l.actualQuantity), scrap: n(l.scrapQuantity), remarks: l.remarks }))
      : [{ itemId: input.itemId || null, uomId: input.uomId || null, actual: n(input.actualQuantity), scrap: n(input.scrapQuantity), remarks: null as string | null | undefined }];

    const itemIds = Array.from(new Set(lines.map((l) => l.itemId).filter((x): x is string => !!x)));
    const items = itemIds.length ? await this.itemRepo.find({ where: itemIds.map((id) => ({ id, companyId })) as any, relations: ['baseUom'] }) : [];
    const itemById = new Map(items.map((i) => [i.id, i]));
    const uomIds = Array.from(new Set(lines.map((l) => l.uomId).filter((x): x is string => !!x)));
    const uoms = uomIds.length ? await this.uomRepo.find({ where: uomIds.map((id) => ({ id })) as any }) : [];
    const uomCodeById = new Map(uoms.map((u) => [u.id, String(u.code || '').toUpperCase().trim()]));
    const unitOf = (l: (typeof lines)[number]) =>
      (l.uomId && uomCodeById.get(l.uomId)) || String(itemById.get(l.itemId || '')?.baseUom?.code || '').toUpperCase().trim() || '';
    const isKg = (u: string) => ['KG', 'KGS', 'KGM', 'KILOGRAM', 'KILOGRAMS'].includes(u);
    const isLen = (u: string) => ['M', 'MTR', 'METER', 'METRE', 'METERS', 'METRES'].includes(u);
    const toKg = (qty: number, l: (typeof lines)[number]) => {
      const u = unitOf(l);
      const it = itemById.get(l.itemId || '');
      if (isKg(u)) return qty;
      if (isLen(u) && n(it?.weightPerMeter) > 0) return qty * n(it?.weightPerMeter);
      if (n(it?.weightPerPiece) > 0) return qty * n(it?.weightPerPiece);
      return null;
    };

    if (input.checkScrap) {
      for (const l of lines) {
        if (l.scrap > 0 && l.scrap > l.actual + 1e-9) {
          const u = unitOf(l) || 'units';
          throw new BadRequestException(
            `Product Rejection (${fmt(l.scrap)} ${u}) cannot be greater than the good production (${fmt(l.actual)} ${u}). Enter both quantities in the entry's own unit.`,
          );
        }
      }
      const totalActual = lines.reduce((sum, l) => sum + l.actual, 0);
      const totalScrap = lines.reduce((sum, l) => sum + l.scrap, 0);
      if (totalActual > 0 && totalScrap / totalActual > 0.05) {
        const pct = Math.round((totalScrap / totalActual) * 10000) / 100;
        const reason = [...input.reasonTexts, ...lines.map((l) => l.remarks)].some((t) => String(t ?? '').trim().length > 0);
        if (!reason) {
          throw new BadRequestException(
            `Product Rejection is ${pct}% of production (above 5%). Enter the defect reason or remarks before saving.`,
          );
        }
      }
    }

    const proc = n(input.processScrapKg);
    if (input.checkProcessScrap && proc > 0) {
      const dept = input.departmentId ? await this.departmentRepo.findOne({ where: { id: input.departmentId } }) : null;
      const stage = String(dept?.name || '').trim();
      const noCuttingScrap = /spiral/i.test(stage) || (/pack|plat/i.test(stage) && !/cutting/i.test(stage));
      if (noCuttingScrap) {
        throw new BadRequestException(
          `Process Scrap (KG) is not recorded on the ${stage} stage. Record rejected product as Product Rejection instead.`,
        );
      }
      let producedKg = 0;
      let allConverted = true;
      for (const l of lines) {
        const kg = toKg(l.actual, l);
        if (kg === null) { allConverted = false; producedKg += l.actual; } else producedKg += kg;
      }
      if (producedKg > 0 && proc >= producedKg) {
        throw new BadRequestException(
          `Process Scrap (${fmt(proc)} KG) must be less than the production (${fmt(producedKg)} ${allConverted ? 'KG' : 'in the entry unit'}). Check that the produced quantity was not typed into the scrap field.`,
        );
      }
    }
  }

  async create(
    dto: CreateProductionEntryDto,
    companyId: string,
    userId?: string,
    allowedDivisionIds?: string[],
    actor?: ProductionEntryActor,
  ): Promise<ProductionEntry> {
    const caller: ProductionEntryCaller = { companyId, userId, allowedDivisionIds, actor };
    const prepared = await this.prepareEntry(dto, caller);
    const { entry, hasPackingAssignment } = prepared;
    // Atomic: entry creation + inventory posting in one transaction. If the
    // posting fails (insufficient stock, unknown source store, etc.) the entry
    // row is rolled back too — no orphaned/unposted production records.
    const saved = prepared.shouldPostInventory || hasPackingAssignment || prepared.breakdownOverride
      ? await this.entryRepo.manager.transaction((manager) =>
          this.postPreparedEntry(manager, prepared, caller, hasPackingAssignment))
      : await this.entryRepo.save(entry);

    if (!hasPackingAssignment) {
      await this.persistChildren(saved.id, companyId, prepared.outputs, dto.downtimes ?? [], userId, false);
    }
    await this.finishSavedEntry(saved, companyId, userId);
    return saved;
  }

  /**
   * Every check and lookup of a new entry, without writing anything: division
   * scope, scrap rules, machine target, organisation, duplicates and stores.
   * `withoutNumber` leaves `entryNumber` empty for a caller that numbers its
   * entries itself (see `assignEntryNumbers`). `overtimeStated` keeps an
   * overtime of 0 that was entered as such, instead of deriving it.
   */
  async prepareEntry(
    dto: CreateProductionEntryDto,
    caller: ProductionEntryCaller,
    options: { withoutNumber?: boolean; overtimeStated?: boolean } = {},
  ): Promise<PreparedProductionEntry> {
    const { companyId, userId, allowedDivisionIds, actor } = caller;
    // §19 — never trust a client-supplied division id.
    this.assertDivisionAccess(allowedDivisionIds, dto.divisionId, 'production entry');
    // Production Entry Date: `productionDate` is the operator-facing alias for
    // the calendar day the production occurred — when provided it wins over
    // `entryDate` and is normalized ONCE here so target resolution, duplicate
    // prevention and the stored row all agree on the same day.
    if (dto.productionDate?.trim()) {
      dto.entryDate = dto.productionDate.trim();
    }
    await this.assertScrapRules(companyId, {
      departmentId: dto.departmentId,
      itemId: dto.itemId,
      uomId: dto.uomId,
      actualQuantity: dto.actualQuantity,
      scrapQuantity: dto.scrapQuantity,
      processScrapKg: dto.processScrapKg,
      items: dto.items as any,
      reasonTexts: [dto.rejectionRemarks, dto.remarks],
      checkScrap: true,
      checkProcessScrap: true,
    });
    let ot = dto.overtimeHours ? Number(dto.overtimeHours) : 0;
    if (ot <= 0) {
      const match = dto.remarks?.match(/OT:\s*(\d+(?:\.\d+)?)\s*h/i);
      if (match) {
        ot = Number(match[1]);
      }
    }
    let effectiveWorkingHours = Number(dto.runningHours || 0);
    const shift = await this.shiftRepo.findOne({ where: { id: dto.shiftId, companyId } });
    const shiftPlanned = Number(shift?.plannedHours ?? 0);
    const is12hShift = shiftPlanned >= 12;
    const baseDutyHours = is12hShift ? 8 : shiftPlanned;
    if (shiftPlanned > 0 && ot > 0 && Number(dto.downtimeHours || 0) === 0) {
      const expectedTotal = is12hShift ? (8 + ot) : (shiftPlanned + ot);
      if (effectiveWorkingHours < expectedTotal && effectiveWorkingHours === baseDutyHours) {
        effectiveWorkingHours = expectedTotal;
        dto.runningHours = effectiveWorkingHours;
      }
    }

    // ERP-00016: resolve the machine target FIRST so the final UOM/target feed
    // the standard validations (target governs the entry UOM when linked).
    const mt = await this.resolveMachineTarget(companyId, {
      machineId: dto.machineId ?? null,
      shiftId: dto.shiftId,
      entryDate: dto.entryDate,
      workingHours: effectiveWorkingHours,
      itemId: dto.itemId,
      requestedUomId: dto.uomId ?? null,
      manualTargetQuantity: dto.targetQuantity,
    });

    // A machine set to Inactive / Retired in Machine Master takes no new
    // production until it is switched back on there. Existing entries on it
    // stay viewable and editable.
    if (dto.machineId) {
      const target = await this.machineRepo.findOne({ where: { id: dto.machineId, companyId } });
      if (target && (target.status === MachineStatus.INACTIVE || target.status === MachineStatus.RETIRED)) {
        throw new BadRequestException(
          `Machine ${target.machineCode} is ${target.status === MachineStatus.RETIRED ? 'Retired' : 'Inactive'} in Machine Master. Set it to Active there before entering production.`,
        );
      }
    }

    // C3: an open breakdown job card is advisory only. The entry is saved and
    // the posting is noted in the activity log.
    const breakdownOverride = await this.noteMachineBreakdownForEntry(
      companyId,
      dto.machineId ?? null,
      dto.entryDate,
      actor,
      dto.breakdownOverrideReason,
    );

    const resolved = await this.validateAndResolve(companyId, {
      divisionId: dto.divisionId,
      sectionId: dto.sectionId,
      departmentId: dto.departmentId,
      entryDate: dto.entryDate,
      shiftId: dto.shiftId,
      machineId: dto.machineId ?? null,
      machineNo: dto.machineNo ?? null,
      itemId: dto.itemId,
      uomId: mt ? mt.uomId : (dto.uomId as string),
      productionOrderId: dto.productionOrderId ?? null,
      productionOrderOperationId: dto.productionOrderOperationId ?? null,
      downtimeReasonId: dto.downtimeReasonId ?? null,
      targetQuantity: mt ? mt.calculatedTarget : (dto.targetQuantity as number),
      actualQuantity: dto.actualQuantity,
      scrapQuantity: dto.scrapQuantity,
      runningHours: dto.runningHours,
      downtimeHours: dto.downtimeHours,
      postToInventory: dto.postToInventory ?? false,
      warehouseId: dto.warehouseId ?? null,
    }, { uomExempt: !!mt });
    await this.assertReceiptStore(companyId, dto.warehouseId ?? null, dto.departmentId, dto.divisionId);

    if (this.isHandPackingRef(resolved.machineNo) || this.isHandPackingRef(dto.remarks)) {
      const batchCode = (dto.remarks?.match(/Batch:\s*([A-Za-z0-9-_]+)/i)?.[1]) || 'PKG';
      resolved.machineNo = `HAND-PACK-${batchCode}-${Date.now()}`;
    }

    await this.assertNoDuplicate(companyId, dto.departmentId, dto.entryDate, dto.shiftId, resolved.machineNo, dto.itemId, dto.remarks);

    // Raw Material Source Warehouse — where the exact Item Master production IN
    // items are deducted when the entry posts to inventory. TASK #37: resolved
    // server-side (explicit value validated, else the company's ACTIVE
    // RAW_MATERIAL store, else its first ACTIVE warehouse) — never hardcoded.
    const requestedSource = dto.rawMaterialWarehouseId ?? null;
    if (requestedSource) {
      await this.validateRawMaterialWarehouse(requestedSource, companyId);
    }
    const sourceStoreId = resolved.shouldPostInventory
      ? await this.resolveRawMaterialSourceStore(companyId, requestedSource)
      : null;

    if (ot <= 0) {
      const match = dto.remarks?.match(/OT:\s*(\d+(?:\.\d+)?)\s*h/i);
      if (match) {
        ot = Number(match[1]);
      } else if (!options.overtimeStated) {
        // PHASE 4 — derived OT counts TOTAL duty hours (running + downtime),
        // so a breakdown hour never eats overtime. See deriveOvertime().
        ot = this.deriveOvertime(dto.runningHours, dto.downtimeHours, resolved.plannedHours);
      }
    }
    const is12h = Number(resolved.plannedHours || 0) >= 12;
    // A machine of a 12-hour shift that states its overtime may run all 12 hours, whatever part of them is overtime.
    const totalPlanned = is12h ? Math.max(options.overtimeStated ? resolved.plannedHours : 0, 8 + ot)
      : ((resolved.plannedHours > 0) ? (resolved.plannedHours + ot) : 0);
    const effectiveRunning = (totalPlanned > 0 && dto.downtimeHours > 0 && (dto.runningHours + dto.downtimeHours > totalPlanned))
      ? this.round2(Math.max(0, totalPlanned - dto.downtimeHours))
      : dto.runningHours;

    const derivedPackingMode = dto.packingMode || (() => {
      const remarks = String(dto.remarks || '');
      if (remarks.includes('ONLY_OUTER') || remarks.includes('Only Outer')) return 'OUTER_ONLY';
      if (remarks.includes('ONLY_INNER') || remarks.includes('Only Inner')) return 'INNER_ONLY';
      if (remarks.includes('WITHOUT_NIPPLE') || remarks.includes('Without Nipple')) return 'WITHOUT_NIPPLE';
      return 'FULL_SET';
    })();

    const entry = this.entryRepo.create({
      companyId,
      entryNumber: options.withoutNumber ? null : await this.generateEntryNumber(companyId),
      productionOrderId: dto.productionOrderId ?? null,
      productionOrderOperationId: dto.productionOrderOperationId ?? null,
      divisionId: dto.divisionId,
      sectionId: dto.sectionId,
      departmentId: dto.departmentId,
      entryDate: dto.entryDate,
      shiftId: dto.shiftId,
      machineId: dto.machineId ?? null,
      machineNo: resolved.machineNo,
      operatorName: dto.operatorName.trim(),
      supervisorName: dto.supervisorName?.trim() ?? null,
      coilSize: dto.coilSize?.trim() ?? null,
      itemId: dto.itemId,
      uomId: mt ? mt.uomId : (dto.uomId as string),
      targetQuantity: mt ? mt.calculatedTarget : (dto.targetQuantity as number),
      machineTargetId: (mt?.machineTargetId && mt.machineTargetId !== '00000000-0000-0000-0000-000000000000') ? mt.machineTargetId : null,
      standardHours: mt?.standardHours ?? null,
      calculatedTarget: mt?.calculatedTarget ?? null,
      actualQuantity: dto.actualQuantity,
      achievementPercentage: this.computeAchievement(
        dto.actualQuantity,
        mt ? mt.calculatedTarget : (dto.targetQuantity as number),
      ),
      efficiencyPercentage: this.computeEfficiency(effectiveRunning, totalPlanned > 0 ? totalPlanned : resolved.plannedHours),
      runningHours: effectiveRunning,
      overtimeHours: ot,
      downtimeHours: dto.downtimeHours,
      downtimeReasonId: dto.downtimeReasonId ?? null,
      downtimeReasonText: dto.downtimeReason ?? null,
      scrapQuantity: dto.scrapQuantity,
      processScrapKg: dto.processScrapKg ?? 0,
      packingMode: derivedPackingMode,
      remarks: this.withRejectionRemarks(dto.remarks, dto.rejectionRemarks),
      rawMaterialWarehouseId: sourceStoreId,
      warehouseId: resolved.warehouseId ?? dto.warehouseId ?? null,
      createdBy: userId ?? null,
      updatedBy: userId ?? null,
    });

    const packingSocNo = packingSoc(entry.remarks);
    return {
      dto,
      entry,
      outputs: onlyOutputLines(dto.items) ?? [],
      shouldPostInventory: resolved.shouldPostInventory,
      warehouseId: resolved.warehouseId,
      sourceStoreId,
      breakdownOverride,
      packingSocNo,
      hasPackingAssignment: this.isHandPackingRef(entry) && isCustomerPackingSoc(packingSocNo),
    };
  }

  /**
   * Writes one prepared entry inside the caller's transaction: the entry row,
   * its stock movements (every production item posts its own OUT/IN pair), its
   * item and downtime lines when `withChildren`, and the breakdown note.
   */
  async postPreparedEntry(
    manager: EntityManager,
    prepared: PreparedProductionEntry,
    caller: ProductionEntryCaller,
    withChildren: boolean,
  ): Promise<ProductionEntry> {
    const { dto, entry, outputs } = prepared;
    const { companyId, userId, allowedDivisionIds, actor } = caller;
    if (prepared.hasPackingAssignment) {
      await this.validatePackingAssignment(manager, entry, prepared.packingSocNo, outputs, allowedDivisionIds);
    }
    const saved = await manager.getRepository(ProductionEntry).save(entry);
    if (prepared.shouldPostInventory) {
      await this.postInventoryAndConsume(
        manager, companyId, saved, prepared.warehouseId!, prepared.sourceStoreId,
        outputs, userId, dto.componentWarehouses,
        dto.componentRejections, dto.componentConsumptions,
      );
    }
    if (withChildren) {
      await this.persistChildren(saved.id, companyId, outputs, dto.downtimes ?? [], userId, false, manager);
    }
    await this.auditBreakdownOverride(manager, saved, prepared.breakdownOverride, actor, userId, 'created');
    return saved;
  }

  /** Best-effort follow-ups of a committed entry; a failure here never undoes the entry. */
  async finishSavedEntry(saved: ProductionEntry, companyId: string, userId?: string): Promise<void> {
    // Auto-create centralized barcode registry entry
    try {
      await this.barcodeService.ensureBarcodeForEntity(
        companyId,
        BarcodeEntityType.PRODUCTION_ENTRY,
        saved.id,
        `PE-${saved.id.substring(0, 8)}`,
        `Production Entry ${saved.entryDate}`,
        userId,
      );
    } catch (err) {
      this.logger.warn(`Failed to create centralized barcode for production entry ${saved.id}: ${err}`);
    }

    // Live Closed-Loop Tool Life Accumulation: update Current Life on active tools for this machine
    if (this.toolLifecycleService && saved.machineId) {
      try {
        await this.toolLifecycleService.syncActiveToolsForMachine(companyId, saved.machineId);
      } catch (err) {
        this.logger.warn(`Active tool life sync skipped for machine ${saved.machineId}: ${err}`);
      }
    }
  }

  /**
   * Numbers entries that were saved without one, in order, as the last step of
   * their transaction. A number taken by another user in the meantime only
   * undoes this step, which then retries further along the sequence.
   */
  async assignEntryNumbers(manager: EntityManager, companyId: string, entries: ProductionEntry[]): Promise<void> {
    if (!entries.length) return;
    const ids = entries.map((e) => e.id);
    const attempts = 5;
    for (let attempt = 1; ; attempt += 1) {
      const next = await this.generateEntryNumber(companyId);
      const cut = next.lastIndexOf('-') + 1;
      const first = Number(next.slice(cut)) + (attempt - 1) * entries.length;
      const numbers = entries.map((_, i) => next.slice(0, cut) + String(first + i).padStart(5, '0'));
      try {
        await manager.transaction(async (savepoint) => {
          await savepoint.query(
            `UPDATE production_entries pe SET entry_number = v.entry_number
               FROM unnest($1::uuid[], $2::text[]) AS v(id, entry_number)
              WHERE pe.id = v.id AND pe.company_id = $3`,
            [ids, numbers, companyId],
          );
          await savepoint.query(
            `UPDATE stock_ledger sl SET reference_number = v.entry_number
               FROM unnest($1::uuid[], $2::text[]) AS v(id, entry_number)
              WHERE sl.reference_id = v.id AND sl.reference_type = $3 AND sl.company_id = $4`,
            [ids, numbers, ENTRY_REFERENCE_TYPE, companyId],
          );
        });
        entries.forEach((e, i) => { e.entryNumber = numbers[i]; });
        return;
      } catch (err) {
        const code = err instanceof QueryFailedError ? String((err as any).code ?? (err as any).driverError?.code ?? '') : '';
        if (attempt >= attempts || !['23505', '40P01'].includes(code)) throw err;
      }
    }
  }

  /**
   * The materials and stores the posting engine would draw on for one output
   * item, without touching stock. `perUnit` is the material used per output unit.
   */
  async planEntryInputs(
    companyId: string,
    output: { itemId: string; uomId: string },
    stores: { sourceStoreId: string | null; componentWarehouses?: Array<{ itemId: string; warehouseId: string }> },
  ): Promise<Array<{ itemId: string; warehouseId: string; perUnit: number }>> {
    const routing = await this.safeGetEffectiveRouting(companyId, output.itemId);
    // Planned for 1,000 units: the engine rounds each requirement to 4 decimals.
    const basis = 1000;
    const plan = await this.consumeForProductionItem(
      this.entryRepo.manager, companyId,
      { ...output, actualQuantity: basis, scrapQuantity: 0 },
      { id: '', machineNo: '', entryDate: '' },
      stores.sourceStoreId,
      this.resolveRoutingInputsForOutput(routing, output.itemId),
      undefined, stores.componentWarehouses, true,
    );
    return plan.map((p) => ({ itemId: p.itemId, warehouseId: p.warehouseId, perUnit: p.required / basis }));
  }

  async update(
    id: string,
    dto: UpdateProductionEntryDto,
    companyId: string,
    userId?: string,
    allowedDivisionIds?: string[],
    actor?: ProductionEntryActor,
  ): Promise<ProductionEntry> {
    try {
      return await this.updateEntry(id, dto, companyId, userId, allowedDivisionIds, actor);
    } catch (err) {
      throw this.toUpdateHttpError(err, id);
    }
  }

  /**
   * Database failures while writing an entry become a descriptive 400 instead
   * of a bare "500 Internal server error". HTTP exceptions pass through
   * untouched; anything unrecognised is logged and re-thrown as-is.
   */
  toUpdateHttpError(err: unknown, id: string): unknown {
    if (!(err instanceof QueryFailedError)) return err;
    const pgErr = err as QueryFailedError & { code?: string; detail?: string; constraint?: string; column?: string };
    const code = String(pgErr.code ?? (pgErr as any).driverError?.code ?? '');
    const detail = String(pgErr.detail ?? (pgErr as any).driverError?.detail ?? '').trim();
    this.logger.error(`Production entry ${id} write failed [${code}]: ${pgErr.message}${detail ? ` | ${detail}` : ''}`);
    switch (code) {
      case '23505':
        return new ConflictException(`This change duplicates an existing record${detail ? `: ${detail}` : '.'}`);
      case '23503':
        return new BadRequestException(`A referenced record does not exist or is in use${detail ? `: ${detail}` : '.'}`);
      case '23502':
        return new BadRequestException(`A required value is missing${pgErr.column ? ` (${pgErr.column})` : ''}.`);
      case '23514':
        return new BadRequestException(
          `The change breaks a data rule${pgErr.constraint ? ` (${pgErr.constraint})` : ''}, for example stock that would go negative.`,
        );
      case '22P02':
      case '22003':
      case '22007':
      case '22008':
        return new BadRequestException(`A value has an invalid format or is out of range: ${pgErr.message}`);
      case '40001':
      case '40P01':
      case '55P03':
      case '57014':
        return new ConflictException('The entry is busy with another change. Please try saving again.');
      default:
        return err;
    }
  }

  private async updateEntry(
    id: string,
    dto: UpdateProductionEntryDto,
    companyId: string,
    userId?: string,
    allowedDivisionIds?: string[],
    actor?: ProductionEntryActor,
  ): Promise<ProductionEntry> {
    const entry = await this.getRawEntry(id, companyId);
    const prevRemarksBeforeUpdate = String(entry.remarks || '');
    const prevEntryDateStr = entry.entryDate
      ? (typeof entry.entryDate === 'string'
        ? String(entry.entryDate).slice(0, 10)
        : new Date(entry.entryDate).toISOString().slice(0, 10))
      : new Date().toISOString().slice(0, 10);
    // §19 — a CCD-scoped user must not be able to edit an SPD record.
    this.assertDivisionAccess(allowedDivisionIds, entry.divisionId, 'production entry');
    assertNotCutToLength(entry);

    const merged = {
      divisionId: dto.divisionId ?? entry.divisionId,
      sectionId: dto.sectionId ?? entry.sectionId,
      departmentId: dto.departmentId ?? entry.departmentId,
      // Production Entry Date alias wins over entryDate on update as well.
      entryDate: dto.productionDate?.trim() || dto.entryDate || entry.entryDate,
      shiftId: dto.shiftId ?? entry.shiftId,
      machineId: dto.machineId !== undefined ? dto.machineId : entry.machineId,
      machineNo: dto.machineNo ?? entry.machineNo,
      itemId: dto.itemId ?? entry.itemId,
      uomId: dto.uomId ?? entry.uomId,
      productionOrderId: dto.productionOrderId !== undefined ? dto.productionOrderId : entry.productionOrderId,
      productionOrderOperationId: dto.productionOrderOperationId !== undefined ? dto.productionOrderOperationId : entry.productionOrderOperationId,
      downtimeReasonId: dto.downtimeReasonId !== undefined ? dto.downtimeReasonId : entry.downtimeReasonId,
      targetQuantity: dto.targetQuantity ?? Number(entry.targetQuantity),
      actualQuantity: dto.actualQuantity ?? Number(entry.actualQuantity),
      scrapQuantity: dto.scrapQuantity ?? Number(entry.scrapQuantity),
      // Report-only: an omitted field must not wipe the audited value on a
      // partial update. Never read by the posting path (no stock impact).
      processScrapKg: dto.processScrapKg !== undefined ? dto.processScrapKg : Number(entry.processScrapKg || 0),
      runningHours: dto.runningHours ?? Number(entry.runningHours),
      overtimeHours: dto.overtimeHours !== undefined ? Number(dto.overtimeHours) : Number(entry.overtimeHours || 0),
      downtimeHours: dto.downtimeHours ?? Number(entry.downtimeHours),
      rawMaterialWarehouseId: dto.rawMaterialWarehouseId !== undefined ? (dto.rawMaterialWarehouseId ?? null) : entry.rawMaterialWarehouseId ?? null,
      warehouseId: dto.warehouseId !== undefined ? (dto.warehouseId ?? null) : entry.warehouseId ?? null,
    };
    // §19 — moving an existing record INTO a division must also be authorized.
    this.assertDivisionAccess(allowedDivisionIds, merged.divisionId, 'production entry');

    // Scrap guards run only when this edit touches the quantities, so partial
    // updates (dates, remarks) of older entries are never blocked.
    const touchesQty = dto.actualQuantity !== undefined || dto.scrapQuantity !== undefined || Array.isArray(dto.items);
    const touchesProc = dto.processScrapKg !== undefined || (dto.departmentId !== undefined && dto.departmentId !== entry.departmentId);
    if (touchesQty || touchesProc) {
      await this.assertScrapRules(companyId, {
        departmentId: merged.departmentId,
        itemId: merged.itemId,
        uomId: merged.uomId,
        actualQuantity: merged.actualQuantity,
        scrapQuantity: merged.scrapQuantity,
        processScrapKg: merged.processScrapKg,
        items: dto.items as any,
        reasonTexts: [dto.rejectionRemarks, dto.remarks ?? entry.remarks],
        checkScrap: touchesQty,
        checkProcessScrap: touchesProc,
      });
    }

    let ot = merged.overtimeHours ? Number(merged.overtimeHours) : 0;
    if (ot <= 0) {
      const match = (dto.remarks ?? entry.remarks)?.match(/OT:\s*(\d+(?:\.\d+)?)\s*h/i);
      if (match) {
        ot = Number(match[1]);
      }
    }
    let effectiveWorkingHours = Number(merged.runningHours || 0);
    const shift = await this.shiftRepo.findOne({ where: { id: merged.shiftId, companyId } });
    const shiftPlanned = Number(shift?.plannedHours ?? 0);
    const is12hShift = shiftPlanned >= 12;
    const baseDutyHours = is12hShift ? 8 : shiftPlanned;
    if (shiftPlanned > 0 && ot > 0 && Number(merged.downtimeHours || 0) === 0) {
      const expectedTotal = is12hShift ? (8 + ot) : (shiftPlanned + ot);
      if (effectiveWorkingHours < expectedTotal && effectiveWorkingHours === baseDutyHours) {
        effectiveWorkingHours = expectedTotal;
        merged.runningHours = effectiveWorkingHours;
      }
    }

    // C3: moving an entry onto a machine or date under breakdown is advisory
    // only and is noted in the activity log. Editing other fields is not.
    const mergedDateStr = String((merged.entryDate as any) instanceof Date ? (merged.entryDate as any).toISOString() : merged.entryDate).slice(0, 10);
    const breakdownOverride =
      merged.machineId && (merged.machineId !== entry.machineId || mergedDateStr !== prevEntryDateStr)
        ? await this.noteMachineBreakdownForEntry(companyId, merged.machineId, mergedDateStr, actor, dto.breakdownOverrideReason)
        : null;

    // ERP-00016: re-resolve the target when machine/shift/date/hours changed.
    const mt = await this.resolveMachineTarget(companyId, {
      machineId: merged.machineId,
      shiftId: merged.shiftId,
      entryDate: merged.entryDate,
      workingHours: effectiveWorkingHours,
      itemId: merged.itemId,
      requestedUomId: merged.uomId,
      manualTargetQuantity: undefined,
    });
    if (mt) {
      merged.uomId = mt.uomId;
      merged.targetQuantity = mt.calculatedTarget;
    }

    const resolved = await this.validateAndResolve(companyId, merged, { uomExempt: !!mt });
    // Only when the edit moves the store or the department, so other edits of an older entry are never blocked.
    if (merged.warehouseId !== (entry.warehouseId ?? null) || merged.departmentId !== entry.departmentId || merged.divisionId !== entry.divisionId) {
      await this.assertReceiptStore(companyId, merged.warehouseId, merged.departmentId, merged.divisionId);
    }

    const duplicateExcluding = await this.entryRepo
      .createQueryBuilder('pe')
      .where('pe.companyId = :companyId', { companyId })
      .andWhere('pe.departmentId = :departmentId', { departmentId: merged.departmentId })
      .andWhere('pe.entryDate = :entryDate', { entryDate: merged.entryDate })
      .andWhere('pe.shiftId = :shiftId', { shiftId: merged.shiftId })
      .andWhere('pe.machineNo = :machineNo', { machineNo: resolved.machineNo })
      .andWhere('pe.itemId = :itemId', { itemId: merged.itemId })
      .andWhere('pe.id != :id', { id })
      .andWhere('pe.isActive = true')
      .getOne();
    if (duplicateExcluding) {
      throw new ConflictException(
        `Another active entry already exists for this department/date/shift/machine/item (${duplicateExcluding.id})`,
      );
    }

    const is12h = Number(resolved.plannedHours || 0) >= 12;
    // A 12-hour shift without overtime was entered that way on the machine: a later edit must not turn it into 4 hours.
    const keepsNoOvertime = is12h && merged.shiftId === entry.shiftId;
    if (ot <= 0) {
      const match = (dto.remarks ?? entry.remarks)?.match(/OT:\s*(\d+(?:\.\d+)?)\s*h/i);
      if (match) {
        ot = Number(match[1]);
      } else if (!keepsNoOvertime) {
        // PHASE 4 — same canonical rule as create: duty (running + downtime)
        // minus the shift's planned hours. Breakdown must not reduce OT.
        ot = this.deriveOvertime(merged.runningHours, merged.downtimeHours, resolved.plannedHours);
      }
    }
    // Up to the 12 hours of the shift the entry holds what was recorded, whatever part of it is overtime.
    const recordedHours = Math.min(resolved.plannedHours, this.round2(merged.runningHours + merged.downtimeHours));
    const totalPlanned = is12h ? Math.max(8 + ot, recordedHours) : ((resolved.plannedHours > 0) ? (resolved.plannedHours + ot) : 0);
    const effectiveRunning = (totalPlanned > 0 && merged.downtimeHours > 0 && (merged.runningHours + merged.downtimeHours > totalPlanned))
      ? this.round2(Math.max(0, totalPlanned - merged.downtimeHours))
      : merged.runningHours;

    // ── DELTA SNAPSHOT ────────────────────────────────────────────────────────
    // Captured BEFORE the entity is overwritten, so every comparison below is
    // against the ORIGINAL persisted values and never against the incoming
    // payload. Reading them after Object.assign made "old" === "new", which is
    // why the ledger could not tell an unchanged entry from a re-quantified one.
    const prevActual = Number(entry.actualQuantity);
    const prevScrap = Number(entry.scrapQuantity);
    const prevItemId = entry.itemId;
    // Warehouse identity is stock too. Before this, a warehouse-only edit (same
    // quantities, different store) left `reconcile` false: the DOCUMENT moved to
    // the new warehouse while its ledger rows and balances stayed where they
    // were — the same split that stranded the CCD-SP-002 ghost rows, reachable
    // through the ordinary edit screen instead of ad-hoc SQL. The delta engine
    // already keys receipts by `itemId|warehouseId`, so once the edit is
    // admitted it emits OUT+reversal in the old store and IN+receipt in the new
    // one with no extra machinery.
    const prevWarehouseId = entry.warehouseId ?? null;
    const prevRawMaterialWarehouseId = entry.rawMaterialWarehouseId ?? null;
    const prevPackingMode = (entry as any).packingMode ?? null;
    // INPUT audit lines belong to the posting path, never to the client. They
    // are recognised both by the lineNumber convention and by identity, so a
    // payload that echoes them back without a lineNumber still cannot
    // re-classify raw-material consumption as production output.
    let childRows: ProductionEntryItem[] = [];
    try {
      childRows = await this.entryItemRepo.find({ where: { productionEntryId: entry.id } });
    } catch { /* child table may not exist for legacy entries */ }
    const auditLineIds = new Set(
      childRows
        .filter((row) => row.entryKind === ProductionEntryItemKind.INPUT
          || Number(row.lineNumber ?? 0) >= INPUT_AUDIT_LINE_NUMBER)
        .map((row) => String(row.id)),
    );
    const requestedItems = onlyOutputLines(dto.items, auditLineIds);

    Object.assign(entry, {
      ...merged,
      runningHours: effectiveRunning,
      overtimeHours: ot,
      machineNo: resolved.machineNo,
      operatorName: dto.operatorName?.trim() ?? entry.operatorName,
      supervisorName: dto.supervisorName !== undefined ? (dto.supervisorName?.trim() ?? null) : entry.supervisorName,
      coilSize: dto.coilSize !== undefined ? (dto.coilSize?.trim() ?? null) : entry.coilSize,
      machineTargetId: (mt?.machineTargetId && mt.machineTargetId !== '00000000-0000-0000-0000-000000000000') ? mt.machineTargetId : null,
      standardHours: mt?.standardHours ?? null,
      calculatedTarget: mt?.calculatedTarget ?? null,
      achievementPercentage: this.computeAchievement(merged.actualQuantity, merged.targetQuantity),
      efficiencyPercentage: this.computeEfficiency(effectiveRunning, totalPlanned > 0 ? totalPlanned : resolved.plannedHours),
      downtimeReasonText: dto.downtimeReason !== undefined ? (dto.downtimeReason ?? null) : entry.downtimeReasonText,
      packingMode: dto.packingMode ?? entry.packingMode ?? 'FULL_SET',
      remarks: this.withRejectionRemarks(
        dto.remarks !== undefined ? dto.remarks : entry.remarks,
        dto.rejectionRemarks,
      ),
      updatedBy: userId ?? null,
    });

    const quantityOrItemChanged = (dto.actualQuantity !== undefined && Number(dto.actualQuantity) !== prevActual)
      || (dto.scrapQuantity !== undefined && Number(dto.scrapQuantity) !== prevScrap)
      || (dto.itemId !== undefined && dto.itemId !== prevItemId)
      || (dto.packingMode !== undefined && dto.packingMode !== prevPackingMode)
      || (dto.componentConsumptions !== undefined && dto.componentConsumptions.length > 0)
      || (requestedItems !== undefined && requestedItems.length > 0);
    // Moving the receipt store or the consumption store is a stock change even
    // when every quantity is untouched: the postings must follow the document
    // into the new warehouse. Without this an edit could re-point
    // `production_entries.warehouse_id` and leave the ledger behind — the exact
    // split the database guard (migration 1808) now refuses at commit.
    const warehouseChanged = prevWarehouseId !== null
      && resolved.warehouseId != null
      && resolved.warehouseId !== prevWarehouseId;
    const sourceWarehouseChanged = prevRawMaterialWarehouseId !== null
      && merged.rawMaterialWarehouseId != null
      && merged.rawMaterialWarehouseId !== prevRawMaterialWarehouseId;
    // Nothing that feeds inventory moved and no line collection was supplied
    // (e.g. a remarks-only PATCH) → do not touch the ledger at all.
    const reconcile = !!resolved.warehouseId
      && (quantityOrItemChanged || requestedItems !== undefined || warehouseChanged || sourceWarehouseChanged);
    const outputLines: OutputLine[] = requestedItems ?? [];

    const saved = await this.entryRepo.manager.transaction(async (manager) => {
      // Serialize edits of the same entry: the stock delta below is measured
      // against what is already posted, so two concurrent edits must not both
      // read the same baseline and post the difference twice.
      if (typeof (manager as any)?.getRepository === 'function') {
        const lockRepo: any = manager.getRepository(ProductionEntry);
        const lockQb: any = typeof lockRepo?.createQueryBuilder === 'function'
          ? lockRepo.createQueryBuilder('pe_lock')
          : null;
        if (typeof lockQb?.setLock === 'function') {
          const locked = await lockQb.setLock('pessimistic_write').where('pe_lock.id = :id', { id: entry.id }).getOne();
          if (locked && this.isHandPackingRef(entry)
            && normalizePackingSoc(packingSoc(locked.remarks)) !== normalizePackingSoc(packingSoc(prevRemarksBeforeUpdate))) {
            throw new BadRequestException('The SOC changed while this entry was being edited. Refresh and try again.');
          }
        }
      }
      if (this.isHandPackingRef(entry)) {
        const nextSoc = packingSoc(entry.remarks);
        const socChanged = normalizePackingSoc(nextSoc) !== normalizePackingSoc(packingSoc(prevRemarksBeforeUpdate));
        if (socChanged && /SHIFTED FROM SAFETY STOCK|ALLOCATED FROM SAFETY STOCK/i.test(prevRemarksBeforeUpdate)) {
          throw new BadRequestException('Use Reassign SOC for a shifted packing entry.');
        }
        if (isCustomerPackingSoc(nextSoc) && (socChanged || quantityOrItemChanged || dto.uomId !== undefined || requestedItems !== undefined)) {
          const assignedOutputs = requestedItems ?? await manager.getRepository(ProductionEntryItem).find({
            where: { productionEntryId: entry.id, entryKind: ProductionEntryItemKind.OUTPUT, isActive: true },
          });
          await this.validatePackingAssignment(manager, entry, nextSoc, assignedOutputs, allowedDivisionIds, entry.id);
        }
      }
      let previous: PostedMovements | null = null;
      // Nipples of a batch that went through "Complete Nipple" belong to that
      // flow: this edit must neither reverse nor re-post them.
      const nippleOwnedByCompletion = await this.isNippleOwnedByCompletion(manager, entry);
      (entry as any).nippleOwnedByCompletion = nippleOwnedByCompletion;

      if (reconcile) {
        // What this document has ALREADY posted — the "original stored value"
        // every delta is measured against. Never the live balance: that one
        // already includes this entry, which is what caused the double
        // deduction when the edit screen re-read it as a fresh baseline.
        previous = await this.readPostedMovements(manager, companyId, entry.id, {
          skipNippleConsumption: nippleOwnedByCompletion,
        });
        const posted = entry.inventoryReferenceId != null || previous.seen;
        if (posted && !previous.reliable) {
          // The prior state cannot be reconstructed (reversal rows whose origin
          // is unreadable): restate the document — reverse everything first,
          // then post the new quantities. Net stock movement is still exact.
          await this.reverseInventoryPostings(manager, entry, companyId, userId, {
            skipNippleConsumption: nippleOwnedByCompletion,
          });
          entry.inventoryReferenceId = null;
        }
      }

      const updated = await manager.getRepository(ProductionEntry).save(entry);
      await this.auditBreakdownOverride(manager, updated, breakdownOverride, actor, userId, 'updated');
      (updated as any).nippleOwnedByCompletion = nippleOwnedByCompletion;
      await this.persistChildren(updated.id, companyId, requestedItems, dto.downtimes, userId, true, manager);

      if (!reconcile || !resolved.warehouseId || !previous) return updated;

      const posted = entry.inventoryReferenceId != null || previous.seen;
      if (!posted) {
        // Never entered the ledger: post it once, exactly as create() does.
        if (quantityOrItemChanged) {
          await this.postInventoryAndConsume(
            manager, companyId, updated, resolved.warehouseId, merged.rawMaterialWarehouseId,
            outputLines, userId, dto.componentWarehouses, dto.componentRejections, dto.componentConsumptions,
          );
        }
        return updated;
      }

      if (previous.reliable) {
        const plan = await this.planInventoryPostings(
          manager, companyId, updated, merged.rawMaterialWarehouseId, outputLines, userId,
          dto.componentWarehouses, dto.componentRejections, dto.componentConsumptions,
        );
        await this.applyInventoryDelta(
          manager, companyId, updated, outputLines, resolved.warehouseId,
          merged.rawMaterialWarehouseId, previous, plan, userId,
        );
      } else {
        await this.postInventoryAndConsume(
          manager, companyId, updated, resolved.warehouseId, merged.rawMaterialWarehouseId,
          outputLines, userId, dto.componentWarehouses, dto.componentRejections, dto.componentConsumptions,
        );
      }
      return updated;
    });

    // Saving rewrote the entry's child lines; restore the INPUT lines that show
    // nipples issued by "Complete Nipple" (rebuilt from the ledger).
    if (this.isHandPackingRef(saved)) {
      await this.syncCompletionNippleAuditLines(this.entryRepo.manager, companyId, saved.id);
    }

    // Auto-record SHIFTED_TO_SOC movement log if a Safety Stock packing entry was reassigned to a customer SOC via Edit
    try {
      const nextRemarks = String(saved.remarks || '');
      const wasSafetyStock =
        /SOC:\s*SAFETY[_\s-]*STOCK/i.test(prevRemarksBeforeUpdate) ||
        /Customer:\s*SAFETY\s*STOCK/i.test(prevRemarksBeforeUpdate);
      const nextSocMatch = nextRemarks.match(/SOC:\s*([^|\]]+)/i);
      const nextCustMatch = nextRemarks.match(/Customer:\s*([^|\]]+)/i);
      const nextSoc = nextSocMatch ? nextSocMatch[1].trim() : '';
      const nextCust = nextCustMatch ? nextCustMatch[1].trim() : '';
      const isNowCustomerSoc =
        Boolean(nextSoc) &&
        !/^SAFETY[_\s-]*STOCK$/i.test(nextSoc) &&
        nextSoc !== 'N/A' &&
        nextSoc !== '—';

      if (wasSafetyStock && isNowCustomerSoc) {
        const shiftDateStr = new Date().toISOString().slice(0, 10);
        let taggedRemarks = nextRemarks;
        if (!/Orig\.\s*Packed:/i.test(taggedRemarks)) {
          taggedRemarks += ` | Orig. Packed: ${prevEntryDateStr}`;
        }
        if (!/SHIFTED FROM SAFETY STOCK/i.test(taggedRemarks)) {
          taggedRemarks += ` | [SHIFTED FROM SAFETY STOCK on ${shiftDateStr}] | Allocated from Safety Stock`;
          saved.remarks = taggedRemarks;
          await this.entryRepo.update(saved.id, { remarks: taggedRemarks });
        }

        const batchNo = (taggedRemarks.match(/Batch:\s*([^|\]]+)/i)?.[1] || saved.entryNumber || 'PKG-BATCH').trim();
        const pcs = Number(saved.actualQuantity || 0);
        const ctnMatch = taggedRemarks.match(/Cartons:\s*([\d.]+)/i);
        const grsMatch = taggedRemarks.match(/\(([\d.]+)\s*Gross/i) || taggedRemarks.match(/Gross:\s*([\d.]+)/i);
        const cartons = ctnMatch ? Number(ctnMatch[1]) : Math.round((pcs / 1440) * 100) / 100;
        const gross = grsMatch ? Number(grsMatch[1]) : Math.round((pcs / 144) * 100) / 100;
        const fgItem = saved.itemId
          ? await this.itemRepo.findOne({ where: { id: saved.itemId } }).catch(() => null)
          : null;

        await this.recordPackingActivityLog({
          companyId,
          productionEntryId: saved.id,
          sourceEntryId: saved.id,
          entryNumber: saved.entryNumber || null,
          batchNo,
          activityType: 'SHIFTED_TO_SOC',
          activityDate: shiftDateStr,
          originalPackedDate: prevEntryDateStr,
          itemId: saved.itemId || null,
          itemCode: fgItem?.itemCode || null,
          itemName: fgItem?.name || null,
          fromCustomer: 'SAFETY STOCK',
          fromSoc: 'SAFETY_STOCK',
          customerName: nextCust || 'Customer',
          socNo: nextSoc,
          cartons,
          gross,
          pcs,
          status: 'SHIFTED_TO_SOC',
          notes: `Safety Stock -> ${nextCust || 'Customer'} (${nextSoc}) · ${cartons} CTN (${gross} GRS) · Originally packed ${prevEntryDateStr}`,
          createdBy: userId ?? null,
        });
      }
    } catch (shiftLogErr: any) {
      this.logger.warn(`Auto SHIFTED_TO_SOC log on update skipped: ${shiftLogErr?.message || shiftLogErr}`);
    }

    // Live Closed-Loop Tool Life Accumulation: update Current Life on active tools for this machine
    if (this.toolLifecycleService && saved.machineId) {
      try {
        await this.toolLifecycleService.syncActiveToolsForMachine(companyId, saved.machineId);
      } catch (err) {
        this.logger.warn(`Active tool life sync skipped for machine ${saved.machineId}: ${err}`);
      }
    }

    return saved;
  }

  // ─── Multi-item / multi-downtime child persistence ──────────────────────────

  private async persistChildren(
    entryId: string,
    companyId: string,
    items?: Array<{ lineNumber?: number; itemId?: string | null; uomId?: string | null; targetQuantity?: number; actualQuantity?: number; scrapQuantity?: number; runningHours?: number; routingCode?: string | null; remarks?: string | null }>,
    downtimes?: Array<{ lineNumber?: number; downtimeReasonId?: string | null; downtimeReason?: string | null; downtimeHours: number; remarks?: string | null }>,
    userId?: string,
    replace = false,
    manager?: EntityManager,
  ): Promise<void> {
    // Inside an edit's transaction the child rows must be written with that
    // transaction, so a failed stock posting also rolls the lines back.
    const txItemRepo: any = manager?.getRepository?.(this.entryItemRepo.target);
    const txDowntimeRepo: any = manager?.getRepository?.(this.entryDowntimeRepo.target);
    const itemRepo = typeof txItemRepo?.delete === 'function' ? txItemRepo : this.entryItemRepo;
    const downtimeRepo = typeof txDowntimeRepo?.delete === 'function' ? txDowntimeRepo : this.entryDowntimeRepo;
    if (replace) {
      // PATCH semantics (TASK #39 round-trip): only replace a child collection
      // when the request actually carries it. Omitting the array must never wipe
      // persisted child rows — this is what made a remarks-only PATCH silently
      // delete every production item + downtime line of an entry.
      if (items !== undefined) await itemRepo.delete({ productionEntryId: entryId });
      if (downtimes !== undefined) await downtimeRepo.delete({ productionEntryId: entryId });
    }
    if (items && items.length) {
      const rows = items.map((it, idx) =>
        this.entryItemRepo.create({
          companyId,
          productionEntryId: entryId,
          lineNumber: it.lineNumber ?? idx + 1,
          itemId: it.itemId ?? null,
          uomId: it.uomId ?? null,
          targetQuantity: it.targetQuantity ?? 0,
          actualQuantity: it.actualQuantity ?? 0,
          scrapQuantity: it.scrapQuantity ?? 0,
          runningHours: it.runningHours ?? 0,
          routingCode: it.routingCode ?? null,
          remarks: it.remarks ?? null,
          createdBy: userId ?? null,
          updatedBy: userId ?? null,
        }),
      );
      await itemRepo.save(rows);
    }
    if (downtimes && downtimes.length) {
      const rows = downtimes.map((dt, idx) =>
        this.entryDowntimeRepo.create({
          companyId,
          productionEntryId: entryId,
          lineNumber: dt.lineNumber ?? idx + 1,
          downtimeReasonId: dt.downtimeReasonId ?? null,
          downtimeReasonText: dt.downtimeReason ?? null,
          downtimeHours: dt.downtimeHours ?? 0,
          remarks: dt.remarks ?? null,
          createdBy: userId ?? null,
          updatedBy: userId ?? null,
        }),
      );
      await downtimeRepo.save(rows);
    }
  }

  // ─── Edit-mode inventory reconciliation (delta ledger) ─────────────────────

  /**
   * Reads back everything this entry has ALREADY posted, net of its reversals.
   * This is the "original stored value" every edit delta is measured against —
   * never the live balance, which already reflects this document.
   *
   * NOTE the deliberate difference from `common/stock-movement.classifier`:
   * that module answers "did this row move `inventory_balances`?" and so
   * reports scrap as neutral. This method answers "what did this DOCUMENT
   * post?" — scrap is part of that record and is tracked in its own bucket.
   * Only the reversal-origin parsing is shared, because a second copy of that
   * regex is exactly how the two answers came apart last time.
   */
  private async readPostedMovements(
    manager: EntityManager,
    companyId: string,
    entryId: string,
    opts: { skipNippleConsumption?: boolean } = {},
  ): Promise<PostedMovements> {
    const movements: PostedMovements = {
      receipts: new Map(),
      consumptions: new Map(),
      scraps: new Map(),
      uoms: new Map(),
      reliable: true,
      seen: false,
      lastDates: new Map(),
    };
    let rows: Array<Record<string, any>> = [];
    try {
      rows = await manager.query(
        `SELECT sl.transaction_type, sl.item_id, sl.warehouse_id, sl.uom_id, sl.quantity, sl.direction, sl.notes,
                sl.transaction_date, i.item_code, i.name AS item_name
           FROM stock_ledger sl
           LEFT JOIN items i ON i.id = sl.item_id
          WHERE sl.company_id = $1 AND sl.reference_type = $2 AND sl.reference_id = $3`,
        [companyId, ENTRY_REFERENCE_TYPE, entryId],
      );
      if (opts.skipNippleConsumption) {
        // Nipples of a completion-owned entry are not this engine's to diff:
        // drop nipple consumption rows (and their reversals) entirely.
        // A production entry only ever CONSUMES nipple components, so every
        // consumption or reversal row of one belongs to that family (older
        // reversal rows do not always keep a readable origin note).
        rows = rows.filter((row) =>
          !((row.transaction_type === 'PRODUCTION_CONSUMPTION' || row.transaction_type === 'PRODUCTION_REVERSAL')
            && isNippleComponentItem({ itemCode: row.item_code, name: row.item_name })));
      }
      for (const row of rows) {
        if (!row.item_id || !row.warehouse_id || !row.transaction_date) continue;
        const key = movementKey(String(row.item_id), String(row.warehouse_id));
        const d = new Date(row.transaction_date);
        const prev = movements.lastDates!.get(key);
        if (!prev || d > prev) movements.lastDates!.set(key, d);
      }
    } catch (err) {
      // Without the prior state no delta can be trusted — the caller falls back
      // to restating the entry (reverse + repost) rather than guessing.
      this.logger.warn(`Could not read prior stock movements for production entry ${entryId}: ${err}`);
      movements.reliable = false;
      return movements;
    }

    const bucketFor = (type: string): MovementBucket | null => {
      if (type === 'PRODUCTION_RECEIPT') return movements.receipts;
      if (type === 'PRODUCTION_CONSUMPTION') return movements.consumptions;
      if (type === 'PRODUCTION_SCRAP') return movements.scraps;
      return null;
    };
    /** Direction a movement family is posted in when it is NOT a reversal. */
    const naturalDirection = (type: string): string =>
      type === 'PRODUCTION_RECEIPT' ? 'IN' : 'OUT';

    for (const row of rows) {
      const qty = Number(row.quantity) || 0;
      if (qty <= 0) continue;
      const itemId = String(row.item_id ?? '');
      const warehouseId = String(row.warehouse_id ?? '');
      if (!itemId || !warehouseId) {
        movements.reliable = false;
        continue;
      }
      movements.seen = true;
      const key = movementKey(itemId, warehouseId);
      if (row.uom_id && !movements.uoms.has(key)) movements.uoms.set(key, String(row.uom_id));

      const type = String(row.transaction_type ?? '');
      let sign = 1;
      let family = type;

      if (type === 'PRODUCTION_REVERSAL') {
        // The reversed family is only recoverable from the note written when the
        // reversal was raised. If that cannot be read the entry's true prior
        // state is unknown, and the caller must restate it the safe way.
        const parsed = REVERSAL_ORIGIN_PATTERN.exec(String(row.notes ?? ''));
        if (!parsed) {
          movements.reliable = false;
          continue;
        }
        family = parsed[1];
        sign = -1;
      } else if (String(row.direction ?? '') !== naturalDirection(type)) {
        sign = -1;
      }

      const bucket = bucketFor(family);
      if (!bucket) continue;
      bumpBucket(bucket, key, sign * qty);
    }
    return movements;
  }

  /**
   * Rewrites the INPUT audit lines so the entry keeps an exact per-store record
   * of what it deducted (the edit screen reads them back as "Consumed (This
   * Entry)"). `persistChildren` drops every child row on save, so this restores
   * them from the plan even when the ledger itself did not move.
   */
  private async writeInputAuditLines(
    companyId: string,
    entry: ProductionEntry,
    consumed: Array<{ itemId: string; uomId: string | null; quantity: number; warehouseId: string; scrap?: number }>,
    routingCode: string | null,
    userId?: string,
    manager?: EntityManager,
  ): Promise<void> {
    // Must run on the caller's transaction: persistChildren() has already
    // deleted (and so row-locked) this entry's child lines inside it. A second
    // pool connection would wait on those locks until statement_timeout
    // (120 s) and the edit failed with a 500 for every posted entry.
    const txRepo: any = manager?.getRepository?.(this.entryItemRepo.target);
    const itemRepo: Repository<ProductionEntryItem> = typeof txRepo?.delete === 'function' ? txRepo : this.entryItemRepo;
    await itemRepo.delete({ productionEntryId: entry.id, entryKind: ProductionEntryItemKind.INPUT });
    if (!consumed.length) return;

    const byItem = new Map<string, { itemId: string; uomId: string | null; quantity: number; warehouseId: string; scrap?: number }>();
    for (const line of consumed) {
      const key = `${line.itemId}|${line.warehouseId}`;
      const existing = byItem.get(key);
      if (existing) {
        existing.quantity += line.quantity;
        existing.scrap = Number(existing.scrap || 0) + Number(line.scrap || 0);
      } else byItem.set(key, { ...line });
    }
    const rows = [...byItem.values()].map((line, idx) =>
      itemRepo.create({
        companyId,
        productionEntryId: entry.id,
        lineNumber: INPUT_AUDIT_LINE_NUMBER + (idx + 1) * 10,
        entryKind: ProductionEntryItemKind.INPUT,
        itemId: line.itemId,
        uomId: line.uomId,
        sourceWarehouseId: line.warehouseId,
        targetQuantity: this.round4(line.quantity),
        actualQuantity: this.round4(line.quantity),
        scrapQuantity: this.round4(Number(line.scrap || 0)),
        runningHours: 0,
        routingCode,
        remarks: Number(line.scrap) > 0
          ? 'Raw material consumption (incl. component-level packing scrap)'
          : 'Routing-configured raw material consumption (exact item)',
        createdBy: userId ?? null,
        updatedBy: userId ?? null,
      }),
    );
    await itemRepo.save(rows);
  }

  /**
   * Computes what this entry WOULD consume, without touching the ledger.
   * Stock is deliberately not validated here: an edit only has to cover the
   * DELTA it adds, which `applyInventoryDelta` checks against the live balance.
   */
  private async planInventoryPostings(
    manager: EntityManager,
    companyId: string,
    entry: ProductionEntry,
    sourceStoreId: string | null,
    lines: OutputLine[],
    userId?: string,
    componentWarehouses?: Array<{ itemId: string; warehouseId: string }>,
    componentRejections?: ComponentRejectionLine[],
    componentConsumptions?: ComponentConsumptionOverride[],
  ): Promise<{
    lines: Array<{ itemId: string; uomId: string | null; warehouseId: string; quantity: number; scrap?: number }>;
    routingCode: string | null;
  }> {
    const routing = await this.safeGetEffectiveRouting(companyId, entry.itemId);
    const outputs = this.buildProductionOutputs(entry, lines);
    const planned: Array<{ itemId: string; uomId: string | null; warehouseId: string; quantity: number; scrap?: number }> = [];
    const activeOutputsCount = outputs.filter(
      (o) => Number(o.actualQuantity) > 0 || Number(o.scrapQuantity || 0) > 0,
    ).length;
    const scopedComponentConsumptions = activeOutputsCount <= 1 ? componentConsumptions : undefined;

    for (const output of outputs) {
      if (Number(output.actualQuantity) <= 0 && Number(output.scrapQuantity || 0) <= 0) continue;
      const outputRouting = output.itemId === entry.itemId
        ? routing
        : (await this.safeGetEffectiveRouting(companyId, output.itemId)) || routing;
      const configuredInputs = this.resolveRoutingInputsForOutput(outputRouting, output.itemId);
      const consumed = await this.consumeForProductionItem(
        manager, companyId, output, entry, sourceStoreId, configuredInputs, userId, componentWarehouses, true,
        componentRejections, scopedComponentConsumptions,
      );
      for (const line of consumed) {
        planned.push({ itemId: line.itemId, uomId: line.uomId, warehouseId: line.warehouseId, quantity: line.required, scrap: line.scrap });
      }
    }
    return { lines: planned, routingCode: (routing as any)?.routingCode ?? null };
  }

  /**
   * A stock-movement UOM is mandatory (`stock_ledger.uom_id` and
   * `inventory_balances.uom_id` are foreign keys). Prefer the UOM the delta was
   * planned or originally posted in, then the component's base UOM, then the
   * entry's own UOM — never an empty/unknown id.
   */
  private async resolveMovementUomId(
    entry: ProductionEntry,
    itemId: string,
    uomId: string | null | undefined,
  ): Promise<string> {
    if (uomId) return uomId;
    try {
      const component = await this.itemRepo.findOne({ where: { id: itemId }, select: ['id', 'baseUomId'] });
      if (component?.baseUomId) return component.baseUomId;
    } catch { /* fall through */ }
    return entry.uomId;
  }

  /**
   * Resolves the exact business date timestamp for stock ledger postings.
   * Production entries represent factory output on `entryDate` (which is often
   * backdated). Stamping them at local noon (PKT UTC+5) ensures they land
   * unambiguously on the business day in both UTC and local reporting.
   */
  private resolveBusinessTransactionDate(entryDate?: string | Date | null): Date {
    if (!entryDate) return new Date();
    const dateStr = typeof entryDate === 'string'
      ? entryDate.slice(0, 10)
      : entryDate.toISOString().slice(0, 10);
    const parsed = new Date(`${dateStr}T12:00:00+05:00`);
    return isNaN(parsed.getTime()) ? new Date() : parsed;
  }

  /**
   * DELTA RECONCILIATION — adjusts `stock_ledger` by exactly
   *
   *     Delta = New Entered Quantity − Original Stored Quantity
   *
   * instead of blindly re-posting the whole document. Consequences:
   *
   *   • an unchanged entry writes ZERO ledger rows;
   *   • 100 → 105 KG moves stock by 5 KG, not by a 100-out/105-in churn;
   *   • nothing is reversed first, so a half-applied edit can never double
   *     deplete the raw-material store.
   *
   * Reductions are written as `PRODUCTION_REVERSAL` rows (the movement family
   * the system already understands) so later reads net them out correctly.
   * Scrap is the exception: it never moved stock, so less scrap is a scrap row going IN.
   */
  private async applyInventoryDelta(
    manager: EntityManager,
    companyId: string,
    entry: ProductionEntry,
    lines: OutputLine[],
    receiptWarehouseId: string,
    sourceStoreId: string | null,
    previous: PostedMovements,
    plan: { lines: Array<{ itemId: string; uomId: string | null; warehouseId: string; quantity: number; scrap?: number }>; routingCode: string | null },
    userId?: string,
  ): Promise<void> {
    // ── 1. What the entry posts NOW ───────────────────────────────────────
    const handPacking = this.isHandPackingRef(entry);
    const deferFgReceipt = handPacking && this.isWithoutNippleEntry(entry);
    const newReceipts: MovementBucket = new Map();
    const newScraps: MovementBucket = new Map();
    const newUoms = new Map<string, string | null>();
    for (const output of this.buildProductionOutputs(entry, lines)) {
      const actual = Number(output.actualQuantity) || 0;
      const scrap = Number(output.scrapQuantity) || 0;
      const key = movementKey(output.itemId, receiptWarehouseId);
      if (actual > 0 && !deferFgReceipt) {
        bumpBucket(newReceipts, key, actual);
        newUoms.set(key, output.uomId);
      }
      // Packing rejects parts, never the finished set: its scrap rows are on the components, as create() writes them.
      if (scrap > 0 && !handPacking) bumpBucket(newScraps, key, scrap);
    }
    const newConsumptions: MovementBucket = new Map();
    for (const line of plan.lines) {
      const key = movementKey(line.itemId, line.warehouseId);
      bumpBucket(newConsumptions, key, line.quantity);
      if (handPacking && Number(line.scrap) > 0) bumpBucket(newScraps, key, Number(line.scrap));
      if (line.uomId) newUoms.set(key, line.uomId);
    }

    // ── 2. Diff the two states ────────────────────────────────────────────
    const diffFamily = (
      family: 'receipt' | 'consumption' | 'scrap',
      before: MovementBucket,
      after: MovementBucket,
    ): Array<DeltaLine> => {
      const keys = new Set([...before.keys(), ...after.keys()]);
      const out: DeltaLine[] = [];
      for (const key of keys) {
        const [itemId, warehouseId] = key.split('|');
        const oldQty = before.get(key) ?? 0;
        const newQty = after.get(key) ?? 0;
        if (Math.abs(newQty - oldQty) < 1e-9) continue;
        out.push({
          family,
          itemId,
          warehouseId,
          oldQty,
          newQty,
          uomId: newUoms.get(key) ?? previous.uoms.get(key) ?? null,
        });
      }
      return out;
    };

    const deltas = [
      ...diffFamily('receipt', previous.receipts, newReceipts),
      ...diffFamily('consumption', previous.consumptions, newConsumptions),
      ...diffFamily('scrap', previous.scraps, newScraps),
    ];

    // Restore the consumption audit lines regardless: the ledger may be flat
    // while the child rows were just replaced by `persistChildren`.
    await this.writeInputAuditLines(companyId, entry, plan.lines, plan.routingCode, userId, manager);
    if (!deltas.length) return;


    // ── 3. Validate every NEW deduction before writing anything ───────────
    for (const delta of deltas) {
      const change = delta.newQty - delta.oldQty;
      if (delta.family !== 'consumption' || change <= 0) continue;
      const available = await this.inventoryBalanceService.getAvailableStock(
        companyId, delta.itemId, delta.warehouseId, undefined, undefined, manager,
      );
      // Only the EXTRA quantity is checked: what this entry already consumed
      // is not part of `change`, so 50 → 53 cartons needs 3 more, not 53.
      // No shortage is let through — not for spokes and not for nipples.
      if (available + 1e-6 < change) {
        const component = await this.itemRepo.findOne({ where: { id: delta.itemId }, relations: ['baseUom'] });
        const uomCode = component?.baseUom?.code ?? '';
        throw new BadRequestException(
          `Raw material stock is insufficient. Required: ${this.round4(change)} ${uomCode} | Available: ${this.round4(available)} ${uomCode}`,
        );
      }
    }

    // ── 4. Post only the difference ───────────────────────────────────────
    let referenceId = entry.inventoryReferenceId;
    for (const delta of deltas) {
      const change = this.round4(delta.newQty - delta.oldQty);
      if (Math.abs(change) < 1e-9) continue;

      const increasing = change > 0;
      const quantity = Math.abs(change);
      const familyType = delta.family === 'receipt'
        ? 'PRODUCTION_RECEIPT'
        : delta.family === 'consumption' ? 'PRODUCTION_CONSUMPTION' : 'PRODUCTION_SCRAP';
      const direction: 'IN' | 'OUT' = delta.family === 'receipt'
        ? (increasing ? 'IN' : 'OUT')
        : (increasing ? 'OUT' : 'IN');

      const uomId = await this.resolveMovementUomId(entry, delta.itemId, delta.uomId);

      // A reversal is never dated before the posting it undoes (a 4 Nov
      // reversal of 14–16 Nov consumption distorted every period report).
      const entryBusinessDate = this.resolveBusinessTransactionDate(entry.entryDate);
      const lastPosted = previous.lastDates?.get(movementKey(delta.itemId, delta.warehouseId));
      const transactionDate = !increasing && lastPosted && lastPosted > entryBusinessDate ? lastPosted : entryBusinessDate;

      const posted = await this.stockLedgerService.create({
        companyId,
        // Less scrap stays a scrap row going IN: stock read from the ledger leaves scrap rows
        // out, but would count a PRODUCTION_REVERSAL of one as stock that came back.
        transactionType: increasing || delta.family === 'scrap' ? familyType : 'PRODUCTION_REVERSAL',
        transactionDate,
        itemId: delta.itemId,
        warehouseId: delta.warehouseId,
        quantity,
        uomId,
        direction,
        referenceType: ENTRY_REFERENCE_TYPE,
        referenceId: entry.id,
        referenceNumber: entry.entryNumber || undefined,
        notes: increasing
          ? `Inventory delta for production entry (${entry.machineNo}, ${entry.entryDate})`
          : `Reversal of ${familyType} for production entry (${entry.machineNo}, ${entry.entryDate})`,
        createdBy: userId ?? undefined,
      }, manager);

      // Scrap is an audit trail: posting it never moved the balance, so its
      // adjustment must not either (this used to inflate finished-goods stock
      // on every edit).
      if (delta.family !== 'scrap') {
        // A component issue never drives a store negative (nipples or spokes —
        // that is how SPL Spoke Plating ended at −43,200 FG-NP-001).
        const allowNegative = delta.family !== 'consumption';
        await this.inventoryBalanceService.updateBalance(
          companyId, delta.itemId, delta.warehouseId, null, null, uomId, quantity, direction, manager, allowNegative,
        );
      }

      if (delta.family === 'receipt' && increasing && !referenceId) {
        entry.inventoryReferenceId = posted.id;
        await manager.getRepository(ProductionEntry).update(entry.id, { inventoryReferenceId: posted.id });
        referenceId = posted.id;
      }
    }
  }

  /**
   * Classify one `stock_ledger` row of a production entry.
   *
   * Delegates to `common/stock-movement.classifier`, which is the single
   * authority for "did this row move the balance, and which way?". It used to
   * be an inline copy here — and a second, subtly different copy lived in the
   * Store module's ledger-delete path, which is how the two drifted apart and
   * produced phantom "System Book Stock". One rule set, one place.
   */
  private classifyPostedMovement(m: Record<string, any>): { family: string; sign: 1 | -1 } | null {
    return classifyLedgerMovement(m);
  }

  /**
   * Reverse every stock movement this entry still holds — receipt, consumption
   * and their partial reversals — and put `inventory_balances` back exactly
   * where it would have been had the document never posted.
   *
   * NET, NOT ROW-FOR-ROW. Mirroring each original row only works the first
   * time: an entry that was edited down already carries a partial reversal, so
   * re-posting the full original would take the family past zero and quietly
   * corrupt the balance (this is how a delete could over- or under-state stock
   * and then need a manual "Adjust"). Netting per family is idempotent and
   * self-correcting — a group that is already square emits nothing, a
   * half-reversed group is topped up to exactly zero.
   *
   * This is the deletion sync: it runs on delete, and it needs no flag on the
   * entry row to decide whether there is anything to undo. The ledger is the
   * only authority for "did this document ever move stock?".
   */
  private async reverseInventoryPostings(
    manager: EntityManager,
    entry: ProductionEntry,
    companyId: string,
    userId?: string,
    opts: {
      /** Edit-time restate of a completion-owned entry: leave its nipples alone. */
      skipNippleConsumption?: boolean;
      /** Delete: also give back nipples issued by "Complete Nipple". */
      includeNippleCompletion?: boolean;
      /**
       * Delete of a completion-owned entry: give back at most this many nipple
       * PCS. An older parent can still carry nipples it issued for split-off
       * batches; those belong to the split-off entries, not to this one.
       */
      nippleReversalCapPcs?: number;
    } = {},
  ): Promise<void> {
    try {
      const referenceTypes = opts.includeNippleCompletion
        ? [ENTRY_REFERENCE_TYPE, NIPPLE_COMPLETION_REFERENCE_TYPE]
        : [ENTRY_REFERENCE_TYPE];
      let movements: Array<Record<string, any>> = await manager.query(
        `SELECT sl.*, i.item_code AS _item_code, i.name AS _item_name
           FROM stock_ledger sl
           LEFT JOIN items i ON i.id = sl.item_id
          WHERE sl.company_id = $1
            AND sl.reference_type = ANY($2::text[])
            AND sl.reference_id = $3`,
        [companyId, referenceTypes, entry.id],
      );
      if (opts.skipNippleConsumption) {
        movements = movements.filter((m) =>
          !((m.transaction_type === 'PRODUCTION_CONSUMPTION' || m.transaction_type === 'PRODUCTION_REVERSAL')
            && isNippleComponentItem({ itemCode: m._item_code, name: m._item_name })));
      }
      if (!movements.length) return;

      const groups = new Map<
        string,
        {
          family: string;
          referenceType: string;
          itemId: string;
          warehouseId: string;
          uomId: any;
          locationId: any;
          batchId: any;
          net: number;
          lastDate: Date | null;
          isNipple: boolean;
        }
      >();

      for (const m of movements) {
        const qty = Number(m.quantity) || 0;
        if (qty <= 0) continue;
        const classified = this.classifyPostedMovement(m);
        if (!classified) continue;

        const refType = String(m.reference_type || ENTRY_REFERENCE_TYPE);
        const key = `${refType}|${classified.family}|${m.item_id}|${m.warehouse_id}`;
        const group = groups.get(key) ?? {
          family: classified.family,
          referenceType: refType,
          itemId: m.item_id,
          warehouseId: m.warehouse_id,
          uomId: m.uom_id ?? null,
          locationId: m.location_id ?? null,
          batchId: m.batch_id ?? null,
          net: 0,
          lastDate: null,
          isNipple: isNippleComponentItem({ itemCode: m._item_code, name: m._item_name }),
        };
        group.net += classified.sign * qty;
        if (m.uom_id && !group.uomId) group.uomId = m.uom_id;
        if (m.location_id && !group.locationId) group.locationId = m.location_id;
        if (m.batch_id && !group.batchId) group.batchId = m.batch_id;
        if (m.transaction_date) {
          const d = new Date(m.transaction_date);
          if (!group.lastDate || d > group.lastDate) group.lastDate = d;
        }
        groups.set(key, group);
      }

      const entryBusinessDate = this.resolveBusinessTransactionDate(entry.entryDate);
      let nippleCapLeft = opts.nippleReversalCapPcs;

      for (const g of groups.values()) {
        // Never dated before the postings it undoes.
        const transactionDate = g.lastDate && g.lastDate > entryBusinessDate ? g.lastDate : entryBusinessDate;
        if (Math.abs(g.net) < 1e-9) continue; // already square — no-op

        // A receipt ADDS to the balance, a consumption REMOVES from it, so the
        // quantity this group currently holds on the books is the signed net
        // flipped for consumption. That is what has to come back off.
        const balanceSign = g.family === 'PRODUCTION_CONSUMPTION' ? -1 : 1;
        const held = balanceSign * g.net;
        const direction: 'IN' | 'OUT' = held > 0 ? 'OUT' : 'IN';
        let quantity = Math.abs(g.net);
        if (nippleCapLeft !== undefined && g.isNipple && g.family === 'PRODUCTION_CONSUMPTION' && g.net > 0) {
          quantity = Math.min(quantity, Math.max(0, nippleCapLeft));
          nippleCapLeft -= quantity;
          if (quantity < 1e-9) continue;
        }

        // The ledger row must ALSO walk `net` back to zero for
        // readPostedMovements, and a PRODUCTION_REVERSAL row always SUBTRACTS
        // its quantity from the family — so it only fits a group that is still
        // positive. A group already reversed past zero needs the ORIGINAL
        // family row (which adds) to climb back to zero.
        const decreasing = g.net > 0;

        await this.stockLedgerService.create({
          companyId,
          transactionType: decreasing ? 'PRODUCTION_REVERSAL' : g.family,
          transactionDate,
          itemId: g.itemId,
          warehouseId: g.warehouseId,
          quantity,
          uomId: g.uomId,
          direction,
          // Keep the reversal in the same reference family it undoes, so each
          // family nets to zero on its own.
          referenceType: g.referenceType,
          referenceId: entry.id,
          referenceNumber: entry.entryNumber || undefined,
          notes: decreasing
            ? `Reversal of ${g.family} for production entry (${entry.machineNo}, ${entry.entryDate})`
            : `Net-position correction of ${g.family} for production entry (${entry.machineNo}, ${entry.entryDate})`,
          createdBy: userId ?? undefined,
        }, manager);

        await this.inventoryBalanceService.updateBalance(
          companyId,
          g.itemId,
          g.warehouseId,
          g.locationId || null,
          g.batchId || null,
          g.uomId,
          quantity,
          direction,
          manager,
          true,
        );
      }
    } catch (err) {
      this.logger.error(`Failed to reverse inventory postings for entry ${entry.id}: ${err}`);
      throw err;
    }
  }

  async remove(id: string, companyId: string, userId?: string, allowedDivisionIds?: string[]): Promise<void> {
    const entry = await this.entryRepo.findOne({ where: { id, companyId } });
    if (!entry) {
      // Company isolation: a row outside the caller's tenant must look exactly
      // like a row that does not exist, so the two cannot be told apart.
      throw new NotFoundException(`Production Entry with ID '${id}' not found`);
    }
    // §19 — deletion must respect the caller's division scope too.
    this.assertDivisionAccess(allowedDivisionIds, entry.divisionId, 'production entry');
    assertNotCutToLength(entry);
    await this.entryRepo.manager.transaction(async (manager) => {
      // ALWAYS run. The old gate was `if (entry.inventoryReferenceId)`, which
      // silently skipped the reversal for every document whose flag had been
      // cleared (a ledger-row delete, a prior delete, or an entry that posted
      // consumption but never a receipt) — those entries vanished from the
      // entry grid while their stock stayed in `inventory_balances` forever,
      // showing up as phantom "System Book Stock" on the Production Item Open
      // Stock matrix. reverseInventoryPostings nets the ledger to zero and does
      // nothing when there is nothing to undo, so it is safe unconditionally.
      //
      // Nipples: "Complete Nipple" stock is given back too. An entry still
      // waiting for nipples never had its own nipples deducted, so any nipple
      // rows it holds were issued for split-off batches and stay put; a
      // completed, completion-owned entry gives back at most its own pieces.
      const nippleOwned = await this.isNippleOwnedByCompletion(manager, entry);
      const pendingNipple = this.isHandPackingRef(entry) && this.isWithoutNippleEntry(entry);
      await this.reverseInventoryPostings(manager, entry, companyId, userId, {
        includeNippleCompletion: true,
        skipNippleConsumption: pendingNipple,
        nippleReversalCapPcs: nippleOwned && !pendingNipple ? Number(entry.actualQuantity) || 0 : undefined,
      });
      entry.inventoryReferenceId = null;
      entry.isActive = false;
      // RECYCLE BIN — this is a recoverable delete, not a destroy. The row is
      // stamped so every live grid/report stops seeing it (TypeORM appends
      // `deleted_at IS NULL`) while the document itself stays fully intact and
      // one UPDATE away from coming back. Its child production lines are
      // stamped in the same transaction so a restored parent can never come
      // back half-populated.
      //
      // Recovery and permanent purge live in the Recycle Bin module
      // (`modules/recycle-bin`), which is the single tray that owns every
      // trash operation across modules.
      //
      // A repeated delete must not rewrite the original deletion timestamp —
      // the bin's retention window is measured from it.
      if (!entry.deletedAt) {
        entry.deletedAt = new Date();
        entry.deletedBy = userId ?? null;
      }
      entry.updatedBy = userId ?? null;
      await manager.getRepository(ProductionEntry).save(entry);
      await manager
        .getRepository(ProductionEntryItem)
        .createQueryBuilder()
        .update(ProductionEntryItem)
        .set({ deletedAt: entry.deletedAt, deletedBy: entry.deletedBy })
        .where('production_entry_id = :id', { id: entry.id })
        .execute();
    });

    if (this.toolLifecycleService && entry.machineId) {
      try {
        await this.toolLifecycleService.syncActiveToolsForMachine(companyId, entry.machineId);
      } catch (err) {
        this.logger.warn(`Active tool life sync skipped on delete for machine ${entry.machineId}: ${err}`);
      }
    }
  }

  // ─── Validation & resolution ────────────────────────────────────────────────

  /**
   * ERP-00016: resolve the applicable Machine Target for a production entry.
   * Returns null when no machine is linked (legacy manual-target flow).
   * When a machine IS linked the target is authoritative:
   *  - no configured target → clear business error (never silently zero)
   *  - user-supplied targetQuantity → rejected (auto-calculated instead)
   *  - incompatible UOM → rejected
   *
   * ERP-00018/PROMPT-11: targets may be scoped to an Item. Resolution is
   * two-step so both configurations keep working:
   *  1. try the exact machine+shift+ITEM target first
   *  2. fall back to the legacy generic (item-less) target when no
   *     item-specific configuration exists for this machine+shift+date
   */
  private async resolveMachineTarget(
    companyId: string,
    v: {
      machineId: string | null;
      shiftId: string;
      entryDate: string;
      workingHours: number;
      itemId?: string | null;
      requestedUomId?: string | null;
      manualTargetQuantity?: number | null;
    },
  ): Promise<{
    machineTargetId: string | null;
    uomId: string;
    uomCode: string;
    standardHours: number;
    standardTarget: number;
    calculatedTarget: number;
    usedGeneralFallback: boolean;
    itemScoped: boolean;
  } | null> {
    if (!v.machineId) return null;

    if (Number(v.workingHours) <= 0) {
      let resolvedTarget: any = null;
      let usedGeneralFallback = false;
      let itemScoped = false;
      try {
        if (v.itemId) {
          const res = await this.machineTargetService.resolveEffectiveEntity(
            companyId, v.machineId, v.shiftId, v.entryDate, true, undefined, v.itemId,
          );
          if (res?.target) {
            resolvedTarget = res.target;
            usedGeneralFallback = res.usedGeneralFallback;
            itemScoped = true;
          }
        }
        if (!resolvedTarget) {
          const res = await this.machineTargetService.resolveEffectiveEntity(
            companyId, v.machineId, v.shiftId, v.entryDate, true,
          );
          if (res?.target) {
            resolvedTarget = res.target;
            usedGeneralFallback = res.usedGeneralFallback;
            itemScoped = false;
          }
        }
      } catch {
        // Target resolution is optional for 100% downtime shifts
      }

      let fallbackUomId = resolvedTarget?.uomId || v.requestedUomId;
      let fallbackUomCode = resolvedTarget?.uom?.code || 'KG';
      if (!fallbackUomId && v.itemId) {
        const item = await this.itemRepo.findOne({ where: { id: v.itemId, companyId } });
        if (item?.baseUomId) {
          fallbackUomId = item.baseUomId;
          const uom = await this.uomRepo.findOne({ where: { id: fallbackUomId } });
          fallbackUomCode = uom?.code || 'KG';
        }
      }
      if (!fallbackUomId) {
        const defaultUom = await this.uomRepo.findOne({ where: { companyId, isActive: true } });
        fallbackUomId = defaultUom?.id || null as any;
        fallbackUomCode = defaultUom?.code || 'KG';
      }
      return {
        machineTargetId: resolvedTarget?.id ?? null,
        uomId: fallbackUomId,
        uomCode: fallbackUomCode,
        standardHours: resolvedTarget ? Number(resolvedTarget.standardHours) : 8,
        standardTarget: 0,
        calculatedTarget: 0,
        usedGeneralFallback,
        itemScoped,
      };
    }

    let resolution = v.itemId
      ? await this.machineTargetService.resolveEffectiveEntity(
          companyId, v.machineId, v.shiftId, v.entryDate, true, undefined, v.itemId,
        )
      : { target: null as any, usedGeneralFallback: false };
    let itemScoped = !!resolution.target;
    if (!resolution.target && v.itemId) {
      // Legacy fallback: machine/shift has no target for THIS item — a generic
      // (item-less) target still governs the entry.
      resolution = await this.machineTargetService.resolveEffectiveEntity(
        companyId, v.machineId, v.shiftId, v.entryDate, true,
      );
      itemScoped = false;
    }
    if (!resolution.target) {
      throw new BadRequestException(
        'No active target is configured for this machine and shift. Configure one in the Machine Target Master before recording production.',
      );
    }
    const t = resolution.target;
    const calculated = calculateProratedTarget(t.targetQuantity, t.standardHours, v.workingHours);

    // ERP-00016: targetQuantity is auto-resolved from the Machine Target Master and calculatedTarget is authoritative.
    // Client-echoed target quantities do not block entry creation or updates.
    if (v.requestedUomId && v.requestedUomId !== t.uomId && Number(v.workingHours) > 0) {
      const uomCode = (t as any).uom?.code ?? t.uomId;
      throw new BadRequestException(
        `Incompatible UOM for this entry: the resolved machine target for item '${t.item?.itemCode ?? 'generic'}' is configured in '${uomCode}'. Record production in the target's UOM.`,
      );
    }

    return {
      machineTargetId: t.id,
      uomId: t.uomId,
      uomCode: (t as any).uom?.code ?? '',
      standardHours: Number(t.standardHours),
      standardTarget: Number(t.targetQuantity),
      calculatedTarget: calculated,
      usedGeneralFallback: resolution.usedGeneralFallback,
      itemScoped,
    };
  }

  /** C3: machine breakdown state for the Production Entry form banner. */
  /** Machines under breakdown in an area on the entry date (warning for entries posted without a machine). */
  async getAreaBreakdowns(
    companyId: string,
    area: { divisionId?: string; sectionId?: string; departmentId?: string },
    entryDate: string,
  ): Promise<AreaBreakdownMachine[]> {
    return listMachinesUnderBreakdown(this.entryRepo.manager, companyId, area, entryDate);
  }

  async getMachineBreakdownStatus(companyId: string, machineId: string, entryDate: string): Promise<MachineBreakdownState> {
    if (!machineId) throw new BadRequestException('machineId is required');
    const date = String(entryDate || new Date().toISOString()).slice(0, 10);
    return getMachineBreakdownState(this.entryRepo.manager, companyId, machineId, date);
  }

  /**
   * C3: an open breakdown job card on the machine for the entry date is an
   * advisory warning only. Operators can always save production for the hours
   * the machine ran before or after the breakdown. Returns the breakdown to
   * note in the activity log, or null when the machine is not under breakdown.
   */
  private async noteMachineBreakdownForEntry(
    companyId: string,
    machineId: string | null | undefined,
    entryDate: string | Date | null | undefined,
    _actor: ProductionEntryActor | undefined,
    overrideReason: string | null | undefined,
  ): Promise<{ state: MachineBreakdownState; reason: string } | null> {
    if (!machineId || !entryDate) return null;
    const date = String(entryDate instanceof Date ? entryDate.toISOString() : entryDate).slice(0, 10);
    const state = await getMachineBreakdownState(this.entryRepo.manager, companyId, machineId, date);
    if (!state.inBreakdown) return null;
    const reason = String(overrideReason ?? '').trim();
    return { state, reason: reason.slice(0, 500) };
  }

  private async auditBreakdownOverride(
    manager: EntityManager,
    entry: ProductionEntry,
    override: { state: MachineBreakdownState; reason: string } | null,
    actor: ProductionEntryActor | undefined,
    userId: string | undefined,
    verb: 'created' | 'updated',
  ): Promise<void> {
    if (!override) return;
    const cards = override.state.jobCards.map((c) => c.jobCardNo).join(', ');
    await recordActivityLog(manager, {
      actor: actor?.actor ?? null,
      actorId: userId ?? null,
      action: 'PRODUCTION_ON_MACHINE_UNDER_BREAKDOWN',
      targetType: 'production_entries',
      targetId: entry.id,
      targetName: `${override.state.machineCode ?? ''} ${override.state.entryDate}`.trim(),
      details:
        `Production entry ${verb} against machine ${override.state.machineCode} under breakdown on ${override.state.entryDate}` +
        `${cards ? ` (Job Card ${cards})` : ''}.${override.reason ? ` Note: ${override.reason}` : ''}`,
    });
  }

  private async validateAndResolve(companyId: string, v: {
    divisionId: string;
    sectionId: string;
    departmentId: string;
    entryDate: string;
    shiftId: string;
    machineId: string | null;
    machineNo: string | null;
    itemId: string;
    uomId: string | null;
    productionOrderId: string | null;
    productionOrderOperationId: string | null;
    downtimeReasonId: string | null;
    targetQuantity: number;
    actualQuantity: number;
    scrapQuantity: number;
    runningHours: number;
    downtimeHours: number;
    postToInventory?: boolean;
    warehouseId?: string | null;
  }, opts?: { uomExempt?: boolean }): Promise<{ machineNo: string; plannedHours: number; shouldPostInventory: boolean; warehouseId: string | null }> {
    const isZeroProdShift = Number(v.runningHours || 0) <= 0 && Number(v.actualQuantity || 0) <= 0;
    // Numeric guards (DTO covers create; update merges raw values)
    if (v.targetQuantity === undefined || v.targetQuantity === null) {
      if (isZeroProdShift) {
        v.targetQuantity = 0;
      } else {
        throw new BadRequestException(
          'targetQuantity is required when the entry is not linked to a machine with a configured target',
        );
      }
    }
    if (!isZeroProdShift && !(v.targetQuantity > 0)) {
      throw new BadRequestException('targetQuantity must be greater than 0');
    }
    if (!(v.actualQuantity >= 0)) throw new BadRequestException('actualQuantity must be >= 0');
    if (!(v.scrapQuantity >= 0)) throw new BadRequestException('scrapQuantity must be >= 0');
    if (!(v.runningHours >= 0)) throw new BadRequestException('runningHours must be >= 0');
    if (!(v.downtimeHours >= 0)) throw new BadRequestException('downtimeHours must be >= 0');

    // Organization chain: Division → Section → Department
    const division = await this.divisionRepo.findOne({ where: { id: v.divisionId } });
    if (!division) throw new NotFoundException(`Division with ID '${v.divisionId}' not found`);
    if (division.status !== 'ACTIVE') throw new BadRequestException(`Division '${division.name}' is not ACTIVE`);

    const section = await this.sectionRepo.findOne({ where: { id: v.sectionId } });
    if (!section) throw new NotFoundException(`Section with ID '${v.sectionId}' not found`);
    if (section.divisionId !== v.divisionId) {
      throw new BadRequestException(`Section '${section.name}' does not belong to division '${division.name}'`);
    }

    await this.validateDepartment(v.departmentId, v.divisionId, v.sectionId);

    // Shift
    const shift = await this.shiftRepo.findOne({ where: { id: v.shiftId, companyId } });
    if (!shift || !shift.isActive) throw new NotFoundException(`Shift with ID '${v.shiftId}' not found in this company`);

    // Machine: resolve machine_no from master when linked
    let machineNo = v.machineNo?.trim();
    if (v.machineId) {
      const machine = await this.machineRepo.findOne({ where: { id: v.machineId, companyId } });
      if (!machine || !machine.isActive) throw new NotFoundException(`Machine with ID '${v.machineId}' not found in this company`);
      if (!machineNo) {
        // ERP-00016: derive from the master — clients only need to pick the machine
        machineNo = machine.machineCode;
      } else if (machine.machineCode !== machineNo) {
        throw new BadRequestException(`machineNo '${machineNo}' does not match machine '${machine.machineCode}' selected from the machine master`);
      }
      if (machine.departmentId && machine.departmentId !== v.departmentId) {
        const machineDept = await this.departmentRepo.findOne({ where: { id: machine.departmentId } });
        throw new BadRequestException(`Machine '${machine.machineCode}' belongs to department '${machineDept?.name ?? machine.departmentId}', not the selected department`);
      }
    } else {
      if (!machineNo) throw new BadRequestException('machineId or machineNo is required');
      // Free-text machine number: if it matches a registered machine of this
      // company, it must belong to the selected department.
      const registered = await this.machineRepo
        .createQueryBuilder('m')
        .where('m.companyId = :companyId', { companyId })
        .andWhere('m.machineCode ILIKE :code', { code: machineNo })
        .getOne();
      if (registered && registered.isActive && registered.departmentId && registered.departmentId !== v.departmentId) {
        const machineDept = await this.departmentRepo.findOne({ where: { id: registered.departmentId } });
        throw new BadRequestException(`Machine '${registered.machineCode}' belongs to department '${machineDept?.name ?? registered.departmentId}', not the selected department`);
      }
    }

    // Item: must exist in company and be usable for production
    const item = await this.itemRepo.findOne({ where: { id: v.itemId, companyId } });
    if (!item) throw new NotFoundException(`Item with ID '${v.itemId}' not found in this company`);
    if (item.status !== 'ACTIVE') throw new BadRequestException(`Item '${item.itemCode}' is not ACTIVE`);

    // UOM: item-driven validity (base UOM or defined conversion path).
    // Exempt when a machine target governs the entry — the target's UOM is
    // authoritative in that case.
    if (opts?.uomExempt) {
      // target UOM already applied upstream
    } else if (!v.uomId) {
      throw new BadRequestException(
        'uomId is required when the entry is not linked to a machine with a configured target',
      );
    } else {
      await this.assertUomValidForItem(item, v.uomId);
    }

    // Optional Production Order linkage
    if (v.productionOrderId) {
      const order = await this.productionOrderRepo.findOne({ where: { id: v.productionOrderId, companyId } });
      if (!order) throw new NotFoundException(`Production Order with ID '${v.productionOrderId}' not found in this company`);
      if (order.productId !== v.itemId) {
        throw new BadRequestException(`Daily entry item does not match production order product ('${item.itemCode}' vs order product)`);
      }
      if (v.productionOrderOperationId) {
        const op = await this.productionOrderOperationRepo.findOne({
          where: { id: v.productionOrderOperationId, productionOrderId: v.productionOrderId },
        });
        if (!op) throw new NotFoundException(`Production Order Operation '${v.productionOrderOperationId}' not found on the given production order`);
      }
    }

    if (v.downtimeReasonId) {
      const reason = await this.downtimeReasonRepo.findOne({ where: { id: v.downtimeReasonId, companyId } });
      if (!reason || !reason.isActive) throw new NotFoundException(`Downtime Reason with ID '${v.downtimeReasonId}' not found in this company`);
    }

    // Inventory posting rules: single authoritative posting point
    let shouldPostInventory = false;
    if (v.postToInventory) {
      if (v.productionOrderId) {
        throw new BadRequestException(
          'postToInventory is not allowed for order-linked entries: inventory is posted once when the Production Order is completed',
        );
      }
      if (!isZeroProdShift) {
        if (!v.warehouseId) {
          throw new BadRequestException('warehouseId is required when postToInventory is true');
        }
        shouldPostInventory = true;
      }
    }

    // Planned hours come from the Shift master (ERP-00013). When the shift row
    // carries planned hours they are authoritative: downtime can never exceed
    // them (12h shift cannot have 13h of downtime).
    const plannedHours = await this.resolvePlannedHoursById(companyId, v.shiftId, v.runningHours, v.downtimeHours);
    if (plannedHours > 0 && v.downtimeHours > plannedHours) {
      throw new BadRequestException(
        `downtimeHours (${v.downtimeHours}) cannot exceed the selected shift's planned hours (${plannedHours})`,
      );
    }
    return { machineNo, plannedHours: packingPlannedHours(machineNo, plannedHours), shouldPostInventory, warehouseId: v.warehouseId ?? null };
  }

  /**
   * Output is received only into the store linked to the producing department in the
   * warehouse master (Spiral into SP Spiral Department, Packing into FG Dispatch).
   * A department without a linked store may use any store of its own division.
   */
  private async assertReceiptStore(
    companyId: string,
    warehouseId: string | null,
    departmentId: string,
    divisionId: string,
  ): Promise<void> {
    if (!warehouseId) return;
    const linked = ((await this.warehouseRepo.find({
      where: { companyId, departmentId, status: 'ACTIVE', isActive: true } as any,
    })) ?? []).filter((w) => w.departmentId === departmentId);
    if (linked.some((w) => w.id === warehouseId)) return;

    const chosen = await this.warehouseRepo.findOne({ where: { id: warehouseId, companyId } });
    if (linked.length) {
      const department = await this.departmentRepo.findOne({ where: { id: departmentId } });
      throw new BadRequestException(
        `${department?.name ?? 'This department'} output must be received into ${linked.map((w) => w.name).join(' or ')}, not ${chosen?.name ?? 'the selected store'}. Change the destination store and save again.`,
      );
    }
    if (chosen?.divisionId && chosen.divisionId !== divisionId) {
      throw new BadRequestException(`${chosen.name} belongs to another division. Select a destination store of this entry's division.`);
    }
  }

  private async validateDepartment(departmentId: string, divisionId?: string, sectionId?: string): Promise<Department> {
    const department = await this.departmentRepo.findOne({ where: { id: departmentId } });
    if (!department) throw new NotFoundException(`Department with ID '${departmentId}' not found`);
    if (department.status !== 'ACTIVE') throw new BadRequestException(`Department '${department.name}' is not ACTIVE`);
    if (divisionId) {
      if (department.divisionId && department.divisionId !== divisionId) {
        throw new BadRequestException(`Department '${department.name}' does not belong to the selected division`);
      }
      if (department.sectionId && sectionId && department.sectionId !== sectionId) {
        throw new BadRequestException(`Department '${department.name}' does not belong to the selected section`);
      }
      if (department.divisionId && !department.sectionId && sectionId) {
        throw new BadRequestException(`Department '${department.name}' has no section assignment; select its own section`);
      }
    }
    return department;
  }

  /**
   * UOM is item-driven: accepted when equal to the item's base UOM, when a
   * conversion path exists in uom_conversions, or when the PROMPT-09
   * conversion calculator can derive one from the item's own data
   * (weightPerPiece / piecesPerKg / weightPerMeter / lengthPerPiece).
   */
  private async assertUomValidForItem(item: Item, uomId: string): Promise<void> {
    if (item.baseUomId === uomId) return;
    const direct = await this.uomConversionRepo.findOne({ where: { fromUomId: uomId, toUomId: item.baseUomId } });
    if (direct) return;
    const inverse = await this.uomConversionRepo.findOne({ where: { fromUomId: item.baseUomId, toUomId: uomId } });
    if (inverse) return;

    // Derived-conversion fallback (PROMPT-09 calculator): same-family UOMs are
    // always compatible; cross-family works when the item carries enough data.
    const uomRepo = this.uomConversionRepo.manager.getRepository('Uom');
    const [requestedUom, baseUom] = await Promise.all([
      (uomRepo as any).findOne({ where: { id: uomId } }),
      (uomRepo as any).findOne({ where: { id: item.baseUomId } }),
    ]);
    const reqFamily = familyOf((requestedUom ?? {}) as any);
    const baseFamily = familyOf((baseUom ?? {}) as any);
    if (reqFamily && baseFamily) {
      if (reqFamily === baseFamily) return;
      const supported = supportedConversions({
        weightPerPiece: item.weightPerPiece,
        piecesPerKg: item.piecesPerKg,
        weightPerMeter: item.weightPerMeter,
        lengthPerPiece: item.lengthPerPiece,
      }).some(
        (c) => c.available &&
          ((c.from === reqFamily && c.to === baseFamily) || (c.from === baseFamily && c.to === reqFamily)),
      );
      if (supported) return;
      throw new BadRequestException(
        `UOM '${(requestedUom as any)?.code ?? uomId}' requires conversion data that item '${item.itemCode}' does not have (e.g. length per piece or piece weight for ${reqFamily} ↔ ${baseFamily}).`,
      );
    }

    throw new BadRequestException(
      `UOM '${(requestedUom as any)?.code ?? uomId}' is not valid for item '${item.itemCode}' (base UOM or a defined conversion required)`,
    );
  }

  private async assertNoDuplicate(
    companyId: string,
    departmentId: string,
    entryDate: string,
    shiftId: string,
    machineNo: string,
    itemId: string,
    remarks?: string | null,
  ): Promise<void> {
    if (this.isHandPackingRef(machineNo) || this.isHandPackingRef(remarks)) {
      // Hand packing operations allow multiple batch entries for the same product in a single shift
      return;
    }
    const dup = await this.entryRepo.findOne({
      where: { companyId, departmentId, entryDate, shiftId, machineNo, itemId, isActive: true },
    });
    if (dup) {
      throw new ConflictException(
        `An active production entry already exists for this department/date/shift/machine/item combination (entry ${dup.id}). Update the existing entry instead.`,
      );
    }
  }

  // ─── Calculations ───────────────────────────────────────────────────────────

  /** Achievement % = Actual / Target × 100 */
  private computeAchievement(actual: number, target: number): number {
    if (!(target > 0)) return 0;
    return Math.round((actual / target) * 100 * 100) / 100;
  }

  /**
   * Efficiency % = Running Hours / Planned Hours × 100.
   *
   * Documented assumption (ERP-00013): there is no formal shift calendar or
   * time-log module yet. Planned hours come from the Shift master row
   * (planned_hours). When the shift has no planned hours, planned time falls
   * back to running + downtime for that entry.
   */
  private computeEfficiency(runningHours: number, plannedHours: number): number {
    if (!(plannedHours > 0)) return 0;
    return Math.round((runningHours / plannedHours) * 100 * 100) / 100;
  }

  /**
   * PHASE 4 — canonical OVERTIME derivation (write side, used by create AND
   * update when the request carries no explicit OT and no `OT: X h` remark).
   *
   *   OT = TOTAL shift hours (running + downtime) − shift planned hours
   *
   * A breakdown hour is still duty time, so it must NEVER eat overtime:
   *   12h duty (11h running + 1h breakdown) on an 8h shift → 4h OT,
   *   NOT `11 − 8 = 3h` (the old running-only rule).
   *
   * The standard is the shift master's planned hours (8h for GENERAL /
   * SHIFT-A/B/C, 12h for GENERAL (Day) / GENERAL (Night) / E2E12) — never a
   * hardcoded 8. A shift without a plan has no standard → no derived OT (0).
   * This mirrors the frontend rule the KPI/column read (see
   * frontend/src/pages/production/entries/overtimeHours.ts): the value derived
   * here is persisted to overtime_hours, which is the ONE source both surfaces
   * report.
   */
  private deriveOvertime(runningHours: number, downtimeHours: number, plannedHours: number): number {
    if (!(plannedHours > 0)) return 0;
    const dutyHours = this.round2(Number(runningHours || 0) + Number(downtimeHours || 0));
    const threshold = plannedHours >= 12 ? 8 : plannedHours;
    return dutyHours > threshold ? this.round2(dutyHours - threshold) : (plannedHours >= 12 ? 4 : 0);
  }

  private resolvePlannedHours(entry: ProductionEntry): number {
    const planned = Number((entry.shift as any)?.plannedHours ?? 0);
    if (planned > 0) return planned;
    return Number(entry.runningHours) + Number(entry.downtimeHours);
  }

  private async resolvePlannedHoursById(companyId: string, shiftId: string, runningHours: number, downtimeHours: number): Promise<number> {
    const shift = await this.shiftRepo.findOne({ where: { id: shiftId, companyId } });
    const planned = Number(shift?.plannedHours ?? 0);
    if (planned > 0) return planned;
    return runningHours + downtimeHours;
  }

  // ─── Inventory integration ─────────────────────────────────────────────────

  /**
   * Make-to-stock receipt: goes through the EXISTING stock ledger mechanism
   * (PRODUCTION_RECEIPT IN + balance update). Scrap follows the existing
   * PRODUCTION_SCRAP audit-trail convention. Order-driven entries never post
   * here — Production Order completion is the single authoritative posting
   * point (avoids double-posting).
   */
  /**
   * Atomic inventory posting for production entries that post to inventory:
   *  1. automatically deduct every ACTIVE BOM raw material from the Raw
   *     Material Source Warehouse (validated up-front, never partial),
   *  2. then post the finished-good production receipt exactly as before.
   * Runs inside a DB transaction so either all inventory changes commit or none do.
   */
  /**
   * The set of production items no longer than 4 (TASK #37-F), each an
   * independent OUTPUT: its own Item Master production IN consumed OUT and its
   * own good output received IN. The entry's own item is always included
   * (it is the first/primary production item); repeatable child lines are the
   * additional items, de-duplicated by item id (lines are authoritative).
   */
  private buildProductionOutputs(
    entry: ProductionEntry,
    lines?: Array<{
      itemId?: string | null;
      uomId?: string | null;
      actualQuantity?: number;
      scrapQuantity?: number;
    }>,
  ): Array<{ itemId: string; uomId: string; actualQuantity: number; scrapQuantity: number }> {
    const outputs = new Map<string, { itemId: string; uomId: string; actualQuantity: number; scrapQuantity: number }>();
    for (const line of lines ?? []) {
      if (!line.itemId) continue;
      if (!outputs.has(line.itemId)) {
        // EVERY line posts its OWN quantity. `entry.actualQuantity` is the
        // DOCUMENT TOTAL — proven live on 274 entries: it equals Σ children on
        // 271 of them and equals the parent line's own figure on 0 of them
        // (e.g. 83,500 + 30,000 = 113,500 while the parent row holds 83,500).
        //
        // Reading the total for the parent line credited the WHOLE multi-item
        // document to the parent part and left its siblings to be posted
        // separately on top, so the parent's stock ledger absorbed every other
        // part's output: 40,000 posted where that part made 10,000. Across the
        // live data that inflated 18 of 41 items by ~494K phantom pieces.
        //
        // Scrap is shared out below, once every line is known.
        outputs.set(line.itemId, {
          itemId: line.itemId,
          uomId: line.uomId ?? entry.uomId,
          actualQuantity: Number(line.actualQuantity ?? 0),
          scrapQuantity: Number(line.scrapQuantity ?? 0),
        });
      }
    }
    if (!outputs.has(entry.itemId)) {
      // The parent has NO line of its own (legacy payloads / requests that
      // carry only sibling rows), so the entry total is the only figure
      // available for it. Whenever the parent line IS present — the normal
      // case — its own quantity above is authoritative instead.
      outputs.set(entry.itemId, {
        itemId: entry.itemId,
        uomId: entry.uomId,
        actualQuantity: Number(entry.actualQuantity),
        scrapQuantity: Number(entry.scrapQuantity),
      });
    }
    // `entry.scrapQuantity` is the DOCUMENT TOTAL as well. The other items keep
    // what their own line records and the parent takes the rest, so the material
    // of every rejected piece is issued once and from its own item. Most entries
    // hold their scrap at entry level only: there the parent carries all of it.
    let unassigned = Number(entry.scrapQuantity) || 0;
    for (const output of outputs.values()) {
      if (output.itemId === entry.itemId || output.uomId !== entry.uomId) continue;
      output.scrapQuantity = Math.min(output.scrapQuantity, unassigned);
      unassigned = this.round4(unassigned - output.scrapQuantity);
    }
    outputs.get(entry.itemId)!.scrapQuantity = unassigned;
    const result = [...outputs.values()];
    // Only genuine Hand Packing entries (recognised by machine number or
    // remarks, the same test used everywhere else) may exceed 4 items. A
    // missing machine link alone (machine number typed, no Machine Master
    // record) no longer exempts an entry from the limit.
    const isHandPacking = this.isHandPackingRef(entry);

    if (!isHandPacking && result.length > 4) {
      throw new BadRequestException('A maximum of 4 production items per entry is allowed');
    }
    return result;
  }

  private async postInventoryAndConsume(
    manager: EntityManager,
    companyId: string,
    entry: ProductionEntry,
    warehouseId: string,
    sourceStoreId: string | null,
    lines: Array<{
      itemId?: string | null;
      uomId?: string | null;
      actualQuantity?: number;
      scrapQuantity?: number;
    }>,
    userId?: string,
    componentWarehouses?: Array<{ itemId: string; warehouseId: string }>,
    componentRejections?: ComponentRejectionLine[],
    componentConsumptions?: ComponentConsumptionOverride[],
  ): Promise<void> {
    // TASK #35/#37: idempotency guard — inventory movement happens EXACTLY ONCE per
    // production entry. When the receipt ledger id is already recorded this entry
    // has already posted its consumption + output; skipping prevents duplicate
    // stock ledger transactions if the posting path is ever invoked again.
    if (entry.inventoryReferenceId) {
      return;
    }

    // Routing-configured raw materials: the ACTIVE (or synthetically derived)
    // routing of the entry's item carries the EXACT configured input item IDs
    // and source warehouses. When available they are authoritative for
    // consumption, replacing the BOM/Item-Master guess. Absent routing (or
    // legacy setups) falls back to the existing BOM + Item Master behavior.
    const routing = await this.safeGetEffectiveRouting(companyId, entry.itemId);

    // Each production item posts independently (input OUT → output IN).
    const outputs = this.buildProductionOutputs(entry, lines);
    const activeOutputsCount = outputs.filter(
      (o) => Number(o.actualQuantity) > 0 || Number(o.scrapQuantity || 0) > 0,
    ).length;
    const scopedComponentConsumptions = activeOutputsCount <= 1 ? componentConsumptions : undefined;

    const consumedInputs: Array<{ itemId: string; uomId: string | null; required: number; warehouseId: string; scrap?: number }> = [];

    const deferFgReceiptForMissingNipples = this.isHandPackingRef(entry) && this.isWithoutNippleEntry(entry);

    for (const output of outputs) {
      if (Number(output.actualQuantity) <= 0 && Number(output.scrapQuantity || 0) <= 0) {
        // Zero production / 100% downtime: no raw material consumption or inventory receipt needed
        continue;
      }
      const outputRouting = output.itemId === entry.itemId
        ? routing
        : (await this.safeGetEffectiveRouting(companyId, output.itemId)) || routing;
      const configuredInputs = this.resolveRoutingInputsForOutput(outputRouting, output.itemId);
      const consumed = await this.consumeForProductionItem(
        manager, companyId, output, entry, sourceStoreId, configuredInputs, userId, componentWarehouses,
        false, componentRejections, scopedComponentConsumptions,
      );
      consumedInputs.push(...consumed);

      // Business Rule: WITHOUT_NIPPLE batches deduct Inner & Outer spokes immediately,
      // but NEVER enter SPI FG Dispatch Warehouse until "+ Add Nipple" completes them into FULL_SET.
      if (deferFgReceiptForMissingNipples) {
        continue;
      }

      const receipt = await this.stockLedgerService.create({
        companyId,
        transactionType: 'PRODUCTION_RECEIPT',
        transactionDate: this.resolveBusinessTransactionDate(entry.entryDate),
        itemId: output.itemId,
        warehouseId,
        quantity: output.actualQuantity,
        uomId: output.uomId,
        direction: 'IN',
        referenceType: ENTRY_REFERENCE_TYPE,
        referenceId: entry.id,
        referenceNumber: entry.entryNumber || undefined,
        notes: `Daily production receipt (${entry.machineNo}, ${entry.entryDate})`,
        createdBy: userId ?? undefined,
      }, manager);
      if (!entry.inventoryReferenceId) {
        // Write the ledger reference back onto the entry (audit + double-posting guard)
        entry.inventoryReferenceId = receipt.id;
        await manager.getRepository(ProductionEntry).update(entry.id, { inventoryReferenceId: receipt.id });
      }
      await this.inventoryBalanceService.updateBalance(
        companyId, output.itemId, warehouseId, null, null, output.uomId, output.actualQuantity, 'IN', manager,
      );

      // Destination warehouse receives net good pieces; output scrap is audited on production entries.
    }

    // Audit the exact configured inputs that were consumed as INPUT-kind entry
    // lines (deduplicated by item + source warehouse, quantities summed). These
    // rows carry the routing-configured item IDs — never the BOM guess. The
    // quantity is the TOTAL deduction (requirement + component rejection) and
    // `scrapQuantity` isolates the component-level rejected pieces within it.
    if (consumedInputs.length) {
      const byItem = new Map<string, { itemId: string; uomId: string | null; required: number; warehouseId: string; scrap: number }>();
      for (const c of consumedInputs) {
        const key = `${c.itemId}|${c.warehouseId}`;
        const existing = byItem.get(key);
        if (existing) {
          existing.required += c.required;
          existing.scrap += Number(c.scrap || 0);
        } else {
          byItem.set(key, { itemId: c.itemId, uomId: c.uomId, required: c.required, warehouseId: c.warehouseId, scrap: Number(c.scrap || 0) });
        }
      }
      const rows = [...byItem.values()].map((c, idx) => {
        const row = this.entryItemRepo.create({
          companyId,
          productionEntryId: entry.id,
          lineNumber: 1000 + (idx + 1) * 10,
          entryKind: ProductionEntryItemKind.INPUT,
          itemId: c.itemId,
          uomId: c.uomId,
          sourceWarehouseId: c.warehouseId,
          targetQuantity: this.round4(c.required),
          actualQuantity: this.round4(c.required),
          scrapQuantity: this.round4(c.scrap || 0),
          runningHours: 0,
          routingCode: (routing as any)?.routingCode ?? null,
          remarks: c.scrap > 0
            ? 'Raw material consumption (incl. component-level packing scrap)'
            : 'Routing-configured raw material consumption (exact item)',
          createdBy: userId ?? null,
          updatedBy: userId ?? null,
        });
        return row;
      });
      await manager.getRepository(ProductionEntryItem).save(rows);
    }
  }

  // ─── Routing-aware raw-material resolution ───────────────────────────────────

  /**
   * Loads the effective routing for an item without letting the absence of one
   * break posting — falling back to the legacy BOM/Item-Master path.
   */
  private async safeGetEffectiveRouting(companyId: string, itemId: string): Promise<any | null> {
    try {
      return await this.productionRoutingService.getEffectiveRouteForItem(itemId, companyId);
    } catch {
      return null;
    }
  }

  /**
   * Returns the EXACT configured input item IDs (and their configured source
   * warehouses) for the operation that produces the given output item. Returns
   * null when the routing carries no operations/inputs, so the caller keeps the
   * legacy BOM path.
   */
  private resolveRoutingInputsForOutput(
    routing: any | null,
    outputItemId: string,
  ): Array<{ itemId: string; uomId: string | null; quantity: number; sourceWarehouseId: string | null }> | null {
    if (!routing || !Array.isArray(routing.operations)) return null;
    const producing = routing.operations.filter(
      (op: any) => Array.isArray(op.outputs) && op.outputs.some((o: any) => o.itemId === outputItemId),
    );
    if (!producing.length) return null;
    const inputs = producing.flatMap((op: any) =>
      (op.inputs ?? []).map((i: any) => ({
        itemId: i.itemId as string,
        uomId: i.uomId ?? null,
        quantity: Number(i.quantity ?? 1),
        sourceWarehouseId: i.sourceWarehouseId ?? null,
      })),
    );
    return inputs.length ? inputs : null;
  }

  // ─── Automatic raw-material consumption per production item ──────────────────

  /**
   * Deducts the raw materials required to produce ONE output item from the Raw
   * Material Source Warehouse, in the same transaction as the output receipt.
   * The exact IN Item (Item Master productionInItemId) is the authoritative
   * consumed material for the output; ACTIVE BOM lines are consumed in addition,
   * and the IN Item is auto-added 1:1 per production unit when the BOM does not
   * already deduct it. Validates ALL component stock before any deduction, so an
   * insufficient component rejects the whole posting with no partial deduction.
   * The consumption basis is the total output (good + scrap) — raw material is
   * consumed for the rejected output too.
   */
  private buildExplicitConsumptionMap(
    componentConsumptions?: ComponentConsumptionOverride[],
  ): Map<string, ComponentConsumptionOverride> {
    const map = new Map<string, ComponentConsumptionOverride>();
    for (const cc of componentConsumptions || []) {
      if (!cc?.itemId || !(Number(cc.quantity) > 0)) continue;
      const prev = map.get(cc.itemId);
      if (prev) {
        prev.quantity = this.round4(Number(prev.quantity) + Number(cc.quantity));
        if (!prev.warehouseId && cc.warehouseId) prev.warehouseId = cc.warehouseId;
        if (!prev.uomId && cc.uomId) prev.uomId = cc.uomId;
      } else {
        map.set(cc.itemId, {
          itemId: cc.itemId,
          quantity: this.round4(Number(cc.quantity)),
          uomId: cc.uomId ?? null,
          warehouseId: cc.warehouseId ?? null,
        });
      }
    }
    return map;
  }

  private async consumeForProductionItem(
    manager: EntityManager,
    companyId: string,
    output: { itemId: string; uomId: string; actualQuantity: number; scrapQuantity: number },
    entryRef: { id: string; machineNo: string; entryDate: string; entryNumber?: string | null },
    sourceStoreId: string | null,
    routingInputs?: Array<{ itemId: string; uomId: string | null; quantity: number; sourceWarehouseId: string | null }> | null,
    userId?: string,
    componentWarehouses?: Array<{ itemId: string; warehouseId: string }>,
    plan = false,
    componentRejections?: ComponentRejectionLine[],
    componentConsumptions?: ComponentConsumptionOverride[],
  ): Promise<Array<{ itemId: string; uomId: string | null; required: number; warehouseId: string; scrap?: number }>> {
    // Routing-configured materials take precedence (exact Item IDs + source
    // warehouses from the operation's inputs, scaled by good + scrap).
    // Manual Hand Packing entries always use the BOM configuration per Finished Good carton.
    if (routingInputs && routingInputs.length && !this.isHandPackingRef(entryRef)) {
      return this.consumeRoutingInputs(
        manager,
        companyId,
        output,
        entryRef,
        sourceStoreId,
        routingInputs,
        userId,
        plan,
        componentWarehouses,
        componentConsumptions,
      );
    }

    const explicitConsumptionMap = this.buildExplicitConsumptionMap(componentConsumptions);
    const compWarehouseMap = new Map((componentWarehouses || []).map((cw) => [cw.itemId, cw.warehouseId]));
    const product = await this.itemRepo.findOne({ where: { id: output.itemId }, relations: ['baseUom'] });
    const authoritativeInItemIds = [
      product?.productionInItemId,
      (product as any)?.productionInItemId2,
      (product as any)?.productionInItemId3,
    ].filter((id): id is string => !!id);
    const authoritativeInItemId = authoritativeInItemIds[0] ?? null;

    // ── MULTI-INPUT INVENTORY DEDUCTION HOOK FOR MULTI-WIRE ASSEMBLY (WIP-CS-006) ──
    if (product?.itemCode === 'WIP-CS-006') {
      const strip005 = (product.productionInItemId
        ? await this.itemRepo.findOne({ where: { id: product.productionInItemId }, relations: ['baseUom'] })
        : null) || (await this.itemRepo.findOne({ where: { itemCode: 'FLAT-STRIP-005', companyId }, relations: ['baseUom'] }));

      const strip006 = ((product as any).productionInItemId2
        ? await this.itemRepo.findOne({ where: { id: (product as any).productionInItemId2 }, relations: ['baseUom'] })
        : null) || (await this.itemRepo.findOne({ where: { itemCode: 'FLAT-STRIP-006', companyId }, relations: ['baseUom'] }));

      if (!strip005 || !strip006) {
        throw new BadRequestException('Dual raw materials for WIP-CS-006 (FLAT-STRIP-005 and FLAT-STRIP-006) could not be found.');
      }

      let fallbackWh = sourceStoreId;
      if (!fallbackWh) {
        const ccdFtWh = await this.warehouseRepo.findOne({
          where: { warehouseCode: 'CCD-FT-001', companyId },
        });
        fallbackWh = ccdFtWh?.id ?? null;
      }
      const wh005 = explicitConsumptionMap.get(strip005.id)?.warehouseId || compWarehouseMap.get(strip005.id) || fallbackWh;
      const wh006 = explicitConsumptionMap.get(strip006.id)?.warehouseId || compWarehouseMap.get(strip006.id) || fallbackWh;
      if (!wh005 || !wh006) {
        throw new BadRequestException('Raw Material Source Warehouse for WIP-CS-006 could not be determined.');
      }

      const rawOutputQty = Number(output.actualQuantity) + Number(output.scrapQuantity || 0);
      const inputMeters = (product.baseUomId && output.uomId && output.uomId !== product.baseUomId)
        ? await this.convertQty(output.uomId, product.baseUomId, rawOutputQty)
        : rawOutputQty;
      const activeBom = await this.findActiveBom(companyId, output.itemId);
      const activeBomLines = activeBom ? await this.bomLineRepo.find({ where: { bomId: activeBom.id } }) : [];
      const bomBaseQty = Math.max(1, Number(activeBom?.baseQuantity || 1));
      const bom005 = activeBomLines.find((bl) => bl.itemId === strip005.id);
      const bom006 = activeBomLines.find((bl) => bl.itemId === strip006.id);
      const bomRatio005 = bom005 && Number(bom005.quantity) > 0 && Number(bom005.quantity) !== 1
        ? Number(bom005.quantity) / bomBaseQty
        : 0;
      const bomRatio006 = bom006 && Number(bom006.quantity) > 0 && Number(bom006.quantity) !== 1
        ? Number(bom006.quantity) / bomBaseQty
        : 0;
      const wpm005 = Number(strip005.weightPerMeter) > 0
        ? Number(strip005.weightPerMeter)
        : (bomRatio005 > 0 ? bomRatio005 : 0.037);
      const wpm006 = Number(strip006.weightPerMeter) > 0
        ? Number(strip006.weightPerMeter)
        : (bomRatio006 > 0 ? bomRatio006 : 0.045);
      const explicit005 = explicitConsumptionMap.get(strip005.id);
      const explicit006 = explicitConsumptionMap.get(strip006.id);
      const req005 = this.resolveConsumptionQty(
        explicit005?.quantity, this.round4(inputMeters * wpm005), inputMeters, product, strip005,
      );
      const req006 = this.resolveConsumptionQty(
        explicit006?.quantity, this.round4(inputMeters * wpm006), inputMeters, product, strip006,
      );

      const avail005 = await this.inventoryBalanceService.getAvailableStock(
        companyId, strip005.id, wh005, undefined, undefined, manager,
      );
      const avail006 = await this.inventoryBalanceService.getAvailableStock(
        companyId, strip006.id, wh006, undefined, undefined, manager,
      );

      const requirements = [
        {
          line: {
            id: `cs006-in-${strip005.id}`,
            itemId: strip005.id,
            quantity: 1,
            uomId: explicit005?.uomId || strip005.baseUomId,
            scrapFactor: 0,
            yieldPercentage: 100,
            lineNumber: 1,
          } as BomLine,
          required: req005,
          uomCode: strip005.baseUom?.code || 'KG',
          available: avail005,
          warehouseId: wh005,
          scrapPcs: 0,
          scrapQty: 0,
          scrapRemarks: '',
        },
        {
          line: {
            id: `cs006-in-${strip006.id}`,
            itemId: strip006.id,
            quantity: 1,
            uomId: explicit006?.uomId || strip006.baseUomId,
            scrapFactor: 0,
            yieldPercentage: 100,
            lineNumber: 2,
          } as BomLine,
          required: req006,
          uomCode: strip006.baseUom?.code || 'KG',
          available: avail006,
          warehouseId: wh006,
          scrapPcs: 0,
          scrapQty: 0,
          scrapRemarks: '',
        },
      ];

      const missing = plan ? undefined : requirements.find((r) => r.available < r.required);
      if (missing) {
        throw new BadRequestException(
          `Raw material stock is insufficient. Required: ${this.round4(missing.required)} ${missing.uomCode} | Available: ${this.round4(missing.available)} ${missing.uomCode}`,
        );
      }

      const consumed: Array<{ itemId: string; uomId: string | null; required: number; warehouseId: string; scrap?: number }> = [];
      for (const r of requirements) {
        const targetUomId = r.line.uomId;
        consumed.push({ itemId: r.line.itemId, uomId: targetUomId ?? null, required: r.required, warehouseId: r.warehouseId, scrap: r.scrapQty });
        if (plan) continue;
        await this.stockLedgerService.create({
          companyId,
          transactionType: 'PRODUCTION_CONSUMPTION',
          transactionDate: this.resolveBusinessTransactionDate(entryRef.entryDate),
          itemId: r.line.itemId,
          warehouseId: r.warehouseId,
          quantity: r.required,
          uomId: targetUomId,
          direction: 'OUT',
          referenceType: ENTRY_REFERENCE_TYPE,
          referenceId: entryRef.id,
          referenceNumber: entryRef.entryNumber || undefined,
          notes: `Multi-input raw material consumption for production entry (${entryRef.machineNo}, ${entryRef.entryDate}) - ${r.line.itemId === strip005.id ? 'FLAT-STRIP-005' : 'FLAT-STRIP-006'}`,
          createdBy: userId ?? undefined,
        }, manager);
        await this.inventoryBalanceService.updateBalance(
          companyId, r.line.itemId, r.warehouseId, null, null, targetUomId, r.required, 'OUT', manager,
        );
      }
      return consumed;
    }

    const bom = await this.findActiveBom(companyId, output.itemId);
    if (!bom && !authoritativeInItemId) {
      // No input defined for this output — nothing to consume. An explicitly
      // assigned source store signals intent to consume, so its absence of any
      // mapped input is a configuration error; otherwise this is a valid
      // receipt-only production item.
      if (sourceStoreId) {
        throw new BadRequestException('No ACTIVE BOM exists for this production item and no Item Master production IN item is mapped.');
      }
      return [];
    }
    if (!sourceStoreId && (!componentWarehouses || !componentWarehouses.length)) {
      throw new BadRequestException(
        'Raw Material Source Warehouse could not be determined for this company. Assign an ACTIVE RAW MATERIAL warehouse or pass rawMaterialWarehouseId.',
      );
    }

    // Component-wise packing scrap: itemId → rejected PCS to ADD to that
    // component's consumption (its source store loses Required + Rejected).
    // The packed FG output quantity is never reduced by component scrap.
    const compRejectionMap = new Map<string, number>();
    // itemId → operator scrap reason for the audit trail ("Head Crack", …).
    const compRejectionRemarksMap = new Map<string, string>();
    for (const cr of componentRejections || []) {
      const pcs = Number(cr?.quantityPcs || 0);
      if (cr?.itemId && pcs > 0) {
        compRejectionMap.set(cr.itemId, (compRejectionMap.get(cr.itemId) || 0) + pcs);
        const reason = String(cr?.remarks || cr?.scrapReason || '').trim();
        if (reason) {
          const prior = compRejectionRemarksMap.get(cr.itemId);
          compRejectionRemarksMap.set(cr.itemId, prior ? `${prior}; ${reason}` : reason);
        }
      }
    }
    const lines = bom ? await this.bomLineRepo.find({ where: { bomId: bom.id }, order: { lineNumber: 'ASC' } }) : [];
    // Production basis includes scrap: both the good output and the rejected
    // output consumed raw material.
    const productionQty = Number(output.actualQuantity) + Number(output.scrapQuantity || 0);

    // Hand Packing: BOM is defined per 1 Finished Good Carton (10 GRS / 1,440 PCS).
    // The carton basis is the packed production quantity (good + entry-level
    // scrap, if any — the entry form now reports scrap per COMPONENT, so
    // entry-level scrapQuantity is 0 and productionQty == actualQuantity).
    // Component-level rejected pieces are added per line below, never by
    // shrinking the finished output.
    const isHandPacking = this.isHandPackingRef(entryRef);
    const entryRemarks = String((entryRef as any)?.remarks || '');
    const entryPackingMode = String((entryRef as any)?.packingMode || (entryRef as any)?.packing_mode || '');

    const ctnMatch = entryRemarks.match(/Cartons:\s*(\d+(?:\.\d+)?)/i);
    const parsedCartons = ctnMatch ? parseFloat(ctnMatch[1]) : 0;

    const isCSProduct = entryRemarks.includes('CS Packing') ||
      (product?.itemCode || '').toUpperCase().includes('011') ||
      (product?.itemCode || '').toUpperCase().includes('012') ||
      (product?.itemCode || '').toUpperCase().includes('CS');
    const pcsPerCarton = isCSProduct ? 1520 : HAND_PACKING_PCS_PER_CARTON;

    const handPackingCartons = isHandPacking && bom
      ? (parsedCartons > 0
          ? parsedCartons
          : (await this.toPcs(output.uomId, productionQty)) / pcsPerCarton / Number(bom.baseQuantity || 1))
      : 0;

    const requirements: Array<{ line: BomLine; required: number; uomCode: string; available: number; warehouseId: string; scrapPcs: number; scrapQty: number; scrapRemarks: string }> = [];
    const isWithoutNipple = isHandPacking && (
      entryPackingMode === 'WITHOUT_NIPPLE' ||
      entryRemarks.includes('WITHOUT_NIPPLE') ||
      entryRemarks.includes('Without Nipple')
    );
    const isOnlyInner = isHandPacking && (
      entryPackingMode === 'INNER_ONLY' ||
      entryRemarks.includes('ONLY_INNER') ||
      entryRemarks.includes('Only Inner')
    );
    const isOnlyOuter = isHandPacking && (
      entryPackingMode === 'OUTER_ONLY' ||
      entryRemarks.includes('ONLY_OUTER') ||
      entryRemarks.includes('Only Outer')
    );

    for (const line of lines) {
      let component = await this.itemRepo.findOne({ where: { id: line.itemId }, relations: ['baseUom'] });
      const isLineNipple = component && (
        (component.itemCode || '').toLowerCase().includes('np') ||
        (component.name || '').toLowerCase().includes('nipple')
      );

      // Automated Defense: Ensure hand packing nipple line matches the operator's explicitly chosen nipple or declared FG specification
      if (isHandPacking && isLineNipple) {
        const chosenNippleMatch = entryRemarks.match(/(?:NippleItem|NippleCode|Pending Nipple|Without Nipple):\s*([^\s(|]+)/i);
        const chosenNippleCode = chosenNippleMatch ? chosenNippleMatch[1].trim() : null;
        if (chosenNippleCode) {
          // Only match on the UUID primary key when the token IS a UUID — an item
          // code such as "FG-NP-001" cast to uuid makes Postgres throw (HTTP 500).
          const chosenIsUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(chosenNippleCode);
          const matchedChosen = await this.itemRepo.findOne({
            where: chosenIsUuid
              ? [
                  { companyId, itemCode: chosenNippleCode },
                  { companyId, id: chosenNippleCode },
                ]
              : [{ companyId, itemCode: chosenNippleCode }],
            relations: ['baseUom'],
          });
          if (matchedChosen && matchedChosen.id !== component?.id) {
            component = matchedChosen;
            line.itemId = matchedChosen.id;
          }
        } else if (product?.name?.includes('__')) {
          const declaredNippleName = product.name.split('__')[1]?.trim();
          if (declaredNippleName && component) {
            const normComp = (component.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            const normDecl = declaredNippleName.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (!normComp.includes(normDecl) && !normDecl.includes(normComp)) {
              // Find the exact declared nipple item in the company
              const matchedNipple = await this.itemRepo.findOne({
                where: [
                  { companyId, name: declaredNippleName },
                  { companyId, name: ILike(`%${declaredNippleName}%`) },
                ],
                relations: ['baseUom'],
              });
              if (matchedNipple && matchedNipple.id !== component.id) {
                component = matchedNipple;
                line.itemId = matchedNipple.id;
              }
            }
          }
        }
      }

      const isLineInner = component && (
        (component.itemCode || '').toLowerCase().includes('inn') ||
        (component.name || '').toLowerCase().includes('inner')
      );
      const isLineOuter = component && (
        (component.itemCode || '').toLowerCase().includes('out') ||
        (component.name || '').toLowerCase().includes('outer')
      );

      if (isWithoutNipple && isLineNipple) {
        // Pack Without Nipple: Nipple deduction is deferred until arrival
        continue;
      }
      if (isHandPacking && isLineNipple && (entryRef as any)?.nippleOwnedByCompletion) {
        // Nipples of this batch were issued by "Complete Nipple" — an edit must
        // not deduct them again (or deduct a different nipple from the spokes'
        // store, as PE-2026-01378 did on 23 Nov).
        continue;
      }
      if (isOnlyInner && isLineOuter) {
        // Exclude Outer spoke from deduction when packing Only Inner
        continue;
      }
      if (isOnlyOuter && isLineInner) {
        // Exclude Inner spoke from deduction when packing Only Outer
        continue;
      }

      let required = isHandPacking
        ? await this.computeHandPackingRequirement(line, handPackingCartons)
        : this.resolveConsumptionQty(
            explicitConsumptionMap.get(line.itemId)?.quantity,
            await this.computeBomRequirement(companyId, output, bom!, line, productionQty),
            productionQty, product, component,
          );

      if (isHandPacking && ((isOnlyInner && isLineInner) || (isOnlyOuter && isLineOuter))) {
        // When packing only inner or only outer, the single spoke takes the full carton quantity (doubled)
        required = this.round4(required * 2);
      }
      // Component-level rejection / scrap: convert the rejected PCS quantity
      // into the component's stock UOM (PCS→unit factor, or KG via the Item
      // Master per-piece weight) and ADD it to the requirement. `scrapPcs` is
      // kept for human-readable notes; `scrapQty` is the same scrap expressed
      // in the component's stock UOM so every ledger/audit quantity stays in
      // the SAME unit as the consumption line it belongs to.
      const scrapPcs = compRejectionMap.get(line.itemId) || 0;
      // Operator-entered scrap reason for this component row ("Head Crack",
      // "Bent Wire", …) — carried into the PRODUCTION_SCRAP audit note below.
      const scrapRemarks = compRejectionRemarksMap.get(line.itemId) || '';
      let scrapQty = 0;
      if (scrapPcs > 0) {
        scrapQty = this.convertComponentScrapPcsToBaseUom(component?.baseUom?.code, component?.weightPerPiece, scrapPcs);
        required = this.round4(required + scrapQty);
      }
      const uomCode = component?.baseUom?.code ?? (await this.uomRepo.findOne({ where: { id: line.uomId } }))?.code ?? '';
      let effectiveWh = compWarehouseMap.get(line.itemId);
      if (!effectiveWh && componentWarehouses && componentWarehouses.length > 0) {
        const lineItem = component || (await this.itemRepo.findOne({ where: { id: line.itemId } }));
        if (lineItem) {
          for (const cw of componentWarehouses) {
            const cwItem = await this.itemRepo.findOne({ where: { id: cw.itemId } });
            if (cwItem) {
              const isLineNipple = (lineItem.itemCode?.toLowerCase().includes('np') || lineItem.name?.toLowerCase().includes('nipple'));
              const isCwNipple = (cwItem.itemCode?.toLowerCase().includes('np') || cwItem.name?.toLowerCase().includes('nipple'));
              if ((isLineNipple && isCwNipple) || cwItem.itemCode === lineItem.itemCode) {
                effectiveWh = cw.warehouseId;
                break;
              }
            }
          }
        }
      }
      if (!effectiveWh && isHandPacking) {
        const lineItem = component || (await this.itemRepo.findOne({ where: { id: line.itemId } }));
        const isLineNipple = lineItem && (lineItem.itemCode?.toLowerCase().includes('np') || lineItem.name?.toLowerCase().includes('nipple'));
        const isLineSpoke = lineItem && (
          (lineItem.itemCode || '').toUpperCase().startsWith('WIP-SPL') ||
          (lineItem.itemCode || '').toUpperCase().startsWith('NIP-SPL') ||
          (lineItem.name || '').toLowerCase().includes('spoke') ||
          (lineItem.name || '').toLowerCase().includes('inner') ||
          (lineItem.name || '').toLowerCase().includes('outer')
        );
        if (isLineNipple) {
          const nippleWh = await this.warehouseRepo.findOne({
            where: [
              { warehouseCode: 'WH-002', companyId },
              { warehouseCode: 'WH-001', companyId },
            ],
          });
          if (nippleWh) effectiveWh = nippleWh.id;
        } else if (isLineSpoke) {
          const platingWh = await this.warehouseRepo.findOne({
            where: [
              { warehouseCode: 'SPI-PL-004', companyId },
              { name: ILike('%Plating%'), companyId },
            ],
          });
          if (platingWh) effectiveWh = platingWh.id;
        }
      }
      // Nipples come from a nipple store — never from the spokes' source store
      // (PE-2026-02422 sent 43,200 FG-NP-001 to SPL Spoke Plating). A store the
      // screen pre-filled is kept only when it really is a nipple store.
      const lineIsNippleComponent = isHandPacking && isNippleComponentItem(component);
      if (lineIsNippleComponent) {
        effectiveWh = await this.resolveNippleStore(
          manager, companyId, line.itemId, (entryRef as any)?.divisionId ?? null, effectiveWh ?? null, false,
        );
      }
      if (!effectiveWh) {
        effectiveWh = sourceStoreId ?? undefined;
      }
      effectiveWh =
        (await this.enforceSpiralCoreSourceWarehouse(
          companyId,
          product?.itemCode,
          component?.itemCode,
          effectiveWh ?? null,
        )) ?? undefined;
      if (!effectiveWh) {
        throw new BadRequestException(
          `Raw Material Source Warehouse could not be determined for component '${component?.itemCode ?? line.itemId}'. Assign an ACTIVE RAW MATERIAL warehouse or select a source store for this component.`,
        );
      }
      let available = await this.inventoryBalanceService.getAvailableStock(
        companyId, line.itemId, effectiveWh, undefined, undefined, manager,
      );
      // A plan only resolves WHERE consumption belongs; stock-driven relocation
      // is a posting decision (and `available` already excludes this entry's own
      // deduction while editing, so it would relocate spuriously).
      if (!plan && available < required && !lineIsNippleComponent) {
        // Fallback: check if the component exists in WH-002 or main warehouse
        const alternateWhs = await this.warehouseRepo.find({
          where: [
            { warehouseCode: 'WH-002', companyId },
            { warehouseCode: 'WH-001', companyId },
          ],
        });
        for (const altWh of alternateWhs) {
          if (altWh.id !== effectiveWh) {
            const altStock = await this.inventoryBalanceService.getAvailableStock(
              companyId, line.itemId, altWh.id, undefined, undefined, manager,
            );
            if (altStock >= required) {
              effectiveWh = altWh.id;
              available = altStock;
              break;
            }
          }
        }
      }
      requirements.push({ line, required, uomCode, available, warehouseId: effectiveWh, scrapPcs, scrapQty, scrapRemarks });
    }

    // The exact Item Master IN items (productionInItemId, _2, _3) are consumed.
    // When the ACTIVE BOM does not already deduct one of them, add its converted per-unit requirement.
    if (!(isHandPacking && bom)) {
      const seenAuthIds = new Set<string>();
      for (const inItemId of authoritativeInItemIds) {
        if (!inItemId || seenAuthIds.has(inItemId)) continue;
        seenAuthIds.add(inItemId);
        if (requirements.some((r) => r.line.itemId === inItemId)) continue;

        const component = await this.itemRepo.findOne({ where: { id: inItemId }, relations: ['baseUom'] });
        const productBaseUomId = product?.baseUomId ?? output.uomId;
        const goodQty = Number(output.actualQuantity);
        const scrapQty = Number(output.scrapQuantity || 0);
        const totalProdQty = goodQty + scrapQty;
        const qtyInBase = output.uomId === productBaseUomId
          ? totalProdQty
          : await this.convertQty(output.uomId, productBaseUomId, totalProdQty);
        const units = qtyInBase / Number(bom?.baseQuantity || 1);
        const explicitIn = explicitConsumptionMap.get(inItemId);
        const convertedRequired = this.resolveConsumptionQty(
          explicitIn?.quantity,
          await this.convertProductQtyToComponentUom(product, component, units),
          units, product, component,
        );
        const uomId = explicitIn?.uomId ?? component?.baseUomId ?? output.uomId;
        const uomCode = component?.baseUom?.code ?? '';
        const effectiveInWh = await this.enforceSpiralCoreSourceWarehouse(
          companyId,
          product?.itemCode,
          component?.itemCode,
          explicitIn?.warehouseId || compWarehouseMap.get(inItemId) || sourceStoreId || null,
        );
        if (!effectiveInWh) {
          throw new BadRequestException(
            `Raw Material Source Warehouse could not be determined for authoritative IN item '${component?.itemCode ?? inItemId}'.`,
          );
        }
        const available = await this.inventoryBalanceService.getAvailableStock(
          companyId, inItemId, effectiveInWh, undefined, undefined, manager,
        );
        requirements.push({
          line: {
            id: `auto-in-${inItemId}`,
            itemId: inItemId,
            quantity: 1,
            uomId,
            scrapFactor: 0,
            yieldPercentage: 100,
            lineNumber: 999,
          } as BomLine,
          required: this.round4(convertedRequired),
          uomCode,
          available,
          warehouseId: effectiveInWh,
          scrapPcs: 0,
          scrapQty: 0,
          // Single IN-item consumption path: component-level packing scrap is
          // BOM-component based and never maps onto this legacy fallback row.
          scrapRemarks: '',
        });
      }
    }

    // Validate ALL components before touching stock — never partial.
    // Skipped while planning: an edit only has to cover the DELTA it adds, which
    // the reconciliation checks against the live balance instead.
    const missing = plan ? undefined : requirements.find((r) => r.available < r.required);
    if (missing) {
      throw new BadRequestException(
        `Raw material stock is insufficient. Required: ${this.round4(missing.required)} ${missing.uomCode} | Available: ${this.round4(missing.available)} ${missing.uomCode}`,
      );
    }

    const consumed: Array<{ itemId: string; uomId: string | null; required: number; warehouseId: string; scrap?: number }> = [];
    for (const r of requirements) {
      const effectiveWh = r.warehouseId || sourceStoreId!;
      const compItem = await this.itemRepo.findOne({ where: { id: r.line.itemId }, select: ['id', 'baseUomId'] });
      const targetUomId = compItem?.baseUomId || r.line.uomId;
      consumed.push({ itemId: r.line.itemId, uomId: targetUomId ?? null, required: r.required, warehouseId: effectiveWh, scrap: r.scrapQty });
      if (plan) continue;
      // NOTE: `r.required` is the TOTAL deduction (BOM requirement for the
      // packed production + the component-level rejected pieces), so the
      // source store loses exactly Required + Rejected for this component.
      await this.stockLedgerService.create({
        companyId,
        transactionType: 'PRODUCTION_CONSUMPTION',
        transactionDate: this.resolveBusinessTransactionDate(entryRef.entryDate),
        itemId: r.line.itemId,
        warehouseId: effectiveWh,
        quantity: r.required,
        uomId: targetUomId,
        direction: 'OUT',
        referenceType: ENTRY_REFERENCE_TYPE,
        referenceId: entryRef.id,
        referenceNumber: entryRef.entryNumber || undefined,
        notes: r.scrapPcs > 0
          ? `Automatic raw material consumption for production entry (${entryRef.machineNo}, ${entryRef.entryDate}) — includes ${this.round4(r.scrapPcs)} PCS component part rejection`
          : `Automatic raw material consumption for production entry (${entryRef.machineNo}, ${entryRef.entryDate})`,
        createdBy: userId ?? undefined,
      }, manager);
      await this.inventoryBalanceService.updateBalance(
        companyId, r.line.itemId, effectiveWh, null, null, targetUomId, r.required, 'OUT', manager,
      );
      // Component-level part rejection: audit trail only (the rejected
      // pieces are already part of the consumption deduction above — no
      // balance impact here, mirroring the FG-level scrap posting). The
      // quantity is expressed in the component's stock UOM so it stays
      // consistent with the consumption line; the note carries the PCS count
      // operators entered on the packing form.
      if (r.scrapPcs > 0) {
        await this.stockLedgerService.create({
          companyId,
          transactionType: 'PRODUCTION_SCRAP',
          transactionDate: this.resolveBusinessTransactionDate(entryRef.entryDate),
          itemId: r.line.itemId,
          warehouseId: effectiveWh,
          quantity: this.round4(r.scrapQty),
          uomId: targetUomId,
          direction: 'OUT',
          referenceType: ENTRY_REFERENCE_TYPE,
          referenceId: entryRef.id,
          referenceNumber: entryRef.entryNumber || undefined,
          notes: r.scrapRemarks
            ? `Component-level part rejection for production entry (${entryRef.machineNo}, ${entryRef.entryDate}) — ${this.round4(r.scrapPcs)} PCS; reason: ${r.scrapRemarks}; audit trail, quantity already deducted with the component consumption`
            : `Component-level part rejection for production entry (${entryRef.machineNo}, ${entryRef.entryDate}) — ${this.round4(r.scrapPcs)} PCS; audit trail, quantity already deducted with the component consumption`,
          createdBy: userId ?? undefined,
        }, manager);
      }
    }
    // INPUT audit lines are only written by the real posting path; planning
    // returns them so the reconciliation can diff against the original state.
    return plan ? consumed : [];
  }

  /**
   * Consumes the EXACT routing-configured inputs for one production output.
   * Per-unit configured quantity is scaled by the output basis (good + scrap);
   * each input's configured source warehouse takes precedence over the company
   * default source store. Validates ALL stock before any deduction (never
   * partial) and records the consumed materials as INPUT-kind entry lines.
   */
  private async consumeRoutingInputs(
    manager: EntityManager,
    companyId: string,
    output: { itemId: string; uomId: string; actualQuantity: number; scrapQuantity: number },
    entryRef: { id: string; machineNo: string; entryDate: string; entryNumber?: string | null },
    sourceStoreId: string | null,
    routingInputs: Array<{ itemId: string; uomId: string | null; quantity: number; sourceWarehouseId: string | null }>,
    userId?: string,
    plan = false,
    componentWarehouses?: Array<{ itemId: string; warehouseId: string }>,
    componentConsumptions?: ComponentConsumptionOverride[],
  ): Promise<Array<{ itemId: string; uomId: string | null; required: number; warehouseId: string }>> {
    const compWarehouseMap = new Map((componentWarehouses || []).map((cw) => [cw.itemId, cw.warehouseId]));
    const explicitConsumptionMap = this.buildExplicitConsumptionMap(componentConsumptions);

    const checks: Array<{ itemId: string; warehouseId: string; required: number; uomCode: string; available: number }> = [];
    const consumed: Array<{ itemId: string; uomId: string; required: number; warehouseId: string }> = [];
    const product = await this.itemRepo.findOne({ where: { id: output.itemId }, relations: ['baseUom'] });
    const activeBom = routingInputs.length > 1 ? await this.findActiveBom(companyId, output.itemId) : null;
    const activeBomLines = activeBom ? await this.bomLineRepo.find({ where: { bomId: activeBom.id } }) : [];
    const bomBaseQty = Math.max(1, Number(activeBom?.baseQuantity || 1));

    const prodUom = (product?.baseUom?.code || '').toUpperCase();
    const prodFamily = (product?.baseUom?.uomType || '').toUpperCase();
    const isProdLength = prodFamily === 'LENGTH' || prodUom === 'M' || prodUom === 'METER';
    const rawOutputQty = Number(output.actualQuantity) + Number(output.scrapQuantity || 0);
    const totalProdQty = (product?.baseUomId && output.uomId && output.uomId !== product.baseUomId)
      ? await this.convertQty(output.uomId, product.baseUomId, rawOutputQty)
      : rawOutputQty;
    const prodWpm = Number(product?.weightPerMeter || 0);

    for (const inp of routingInputs) {
      const component = await this.itemRepo.findOne({ where: { id: inp.itemId }, relations: ['baseUom'] });
      const compCodeUpper = (component?.itemCode || '').toUpperCase();
      const explicitCons = explicitConsumptionMap.get(inp.itemId);
      // Priority: explicit consumption store -> explicit component warehouse -> routing input store -> entry Raw Material store -> FT WIP store fallback
      let warehouseId =
        explicitCons?.warehouseId ??
        compWarehouseMap.get(inp.itemId) ??
        inp.sourceWarehouseId ??
        sourceStoreId ??
        null;
      warehouseId = await this.enforceSpiralCoreSourceWarehouse(
        companyId,
        product?.itemCode,
        component?.itemCode,
        warehouseId,
      );
      if (!warehouseId) {
        throw new BadRequestException(
          `Raw Material Source Warehouse could not be determined for routing input '${component?.itemCode ?? inp.itemId}'. Assign an ACTIVE RAW MATERIAL warehouse, pass rawMaterialWarehouseId, or set a source warehouse on the routing input.`,
        );
      }
      const compUom = (component?.baseUom?.code || '').toUpperCase();
      const compFamily = (component?.baseUom?.uomType || '').toUpperCase();
      const isCompWeight = compFamily === 'WEIGHT' || compUom === 'KG';
      const inpQty = Number(inp.quantity || 1);
      const compWpm = Number((component as any)?.weightPerMeter || 0);
      const matchedBomLine = activeBomLines.find((bl) => bl.itemId === inp.itemId);
      const bomRatio =
        matchedBomLine && Number(matchedBomLine.quantity) > 0 && Number(matchedBomLine.quantity) !== 1
          ? Number(matchedBomLine.quantity) / bomBaseQty
          : 0;

      const isStaleCombinedInpQty =
        routingInputs.length > 1 &&
        isProdLength &&
        isCompWeight &&
        compWpm > 0 &&
        prodWpm > 0 &&
        Math.abs(inpQty - prodWpm) < 0.0005 &&
        Math.abs(inpQty - compWpm) > 0.0005;

      let required: number;
      if (routingInputs.length > 1 && isProdLength && isCompWeight && compWpm > 0 && (inpQty === 1 || inpQty <= 0 || isStaleCombinedInpQty)) {
        // Authoritative per-component Item Master kg/m (e.g. FLAT-STRIP-005 = 0.037, FLAT-STRIP-006 = 0.045)
        required = this.round4(totalProdQty * compWpm);
      } else if (inpQty > 0 && inpQty !== 1) {
        required = this.round4(inpQty * totalProdQty);
      } else if (isProdLength && isCompWeight && compWpm > 0) {
        required = this.round4(totalProdQty * compWpm);
      } else if (bomRatio > 0) {
        // Fallback to exact BOM line quantity_per_unit ratio
        required = this.round4(totalProdQty * bomRatio);
      } else if (routingInputs.length > 1 && isProdLength && isCompWeight && compCodeUpper.startsWith('FLAT-STRIP')) {
        const knownStripWpm = compCodeUpper === 'FLAT-STRIP-005' ? 0.037 : compCodeUpper === 'FLAT-STRIP-006' ? 0.045 : 0;
        required = knownStripWpm > 0
          ? this.round4(totalProdQty * knownStripWpm)
          : this.round4(await this.convertProductQtyToComponentUom(product, component, totalProdQty));
      } else {
        required = this.round4(await this.convertProductQtyToComponentUom(product, component, totalProdQty));
      }
      required = this.resolveConsumptionQty(explicitCons?.quantity, required, totalProdQty, product, component);
      const uomCode = component?.baseUom?.code ?? '';
      const available = await this.inventoryBalanceService.getAvailableStock(
        companyId, inp.itemId, warehouseId, undefined, undefined, manager,
      );
      checks.push({ itemId: inp.itemId, warehouseId, required, uomCode, available });
      consumed.push({
        itemId: inp.itemId,
        uomId: explicitCons?.uomId ?? inp.uomId ?? component?.baseUomId ?? output.uomId,
        required,
        warehouseId,
      });
    }

    // Planning skips the availability gate: the edit only has to cover the DELTA
    // it adds, which `applyInventoryDelta` validates against the live balance.
    const missing = plan ? undefined : checks.find((c) => c.available < c.required);
    if (missing) {
      throw new BadRequestException(
        `Raw material stock is insufficient. Required: ${this.round4(missing.required)} ${missing.uomCode} | Available: ${this.round4(missing.available)} ${missing.uomCode}`,
      );
    }

    if (plan) return consumed;

    for (const c of consumed) {
      await this.stockLedgerService.create({
        companyId,
        transactionType: 'PRODUCTION_CONSUMPTION',
        transactionDate: this.resolveBusinessTransactionDate(entryRef.entryDate),
        itemId: c.itemId,
        warehouseId: c.warehouseId,
        quantity: c.required,
        uomId: c.uomId,
        direction: 'OUT',
        referenceType: ENTRY_REFERENCE_TYPE,
        referenceId: entryRef.id,
        referenceNumber: entryRef.entryNumber || undefined,
        notes: `Routing-configured raw material consumption for production entry (${entryRef.machineNo}, ${entryRef.entryDate})`,
        createdBy: userId ?? undefined,
      }, manager);
      await this.inventoryBalanceService.updateBalance(
        companyId, c.itemId, c.warehouseId, null, null, c.uomId, c.required, 'OUT', manager,
      );
    }
    return consumed;
  }

  /**
   * Loads the ACTIVE BOM for an item, scoped to the company and effective on
   * today's date. Falls back to any company-matching BOM for test setups.
   */
  private async findActiveBom(companyId: string, productId: string): Promise<BillOfMaterials | null> {
    const boms = await this.bomRepo.find({ where: { companyId, productId, status: BomStatus.ACTIVE } });
    if (!boms.length) return null;
    const now = new Date();
    const valid = boms.filter((b) =>
      (!b.effectiveFrom || new Date(b.effectiveFrom) <= now) &&
      (!b.effectiveTo || new Date(b.effectiveTo) >= now),
    );
    return (valid.length ? valid : boms)[0];
  }

  /**
   * Nipple item for a spoke set, from its name ("<spoke>__<nipple spec>") matched against the
   * company's FG-NP-* items. Throws instead of guessing when no single nipple item matches.
   */
  private async resolveNippleCodeForSpokeSet(companyId: string, fgItem: Item | null | undefined): Promise<string> {
    const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const name = String(fgItem?.name || '');
    const spec = norm(name.includes('__') ? name.split('__').slice(1).join(' ') : name.split('_').slice(1).join(' '));
    if (spec) {
      const nipples = await this.itemRepo
        .createQueryBuilder('i')
        .where('i.companyId = :companyId', { companyId })
        .andWhere("i.itemCode LIKE 'FG-NP-%'")
        .getMany();
      const specCore = spec.replace(/nipple$/, '');
      const hits = nipples.filter((n) => {
        const nn = norm(n.name).replace(/nipple$/, '').replace(/frontwheel/, '');
        return nn && specCore && (nn === specCore || nn.includes(specCore) || specCore.includes(nn));
      });
      if (hits.length === 1) return hits[0].itemCode;
    }
    throw new BadRequestException(
      `Cannot tell which nipple item ${fgItem?.itemCode || 'this spoke set'} uses. Add "NippleCode: FG-NP-xxx" to the batch remarks, then add nipples again.`,
    );
  }

  /** True when the entry represents an incomplete Hand Packing batch awaiting nipples (WITHOUT_NIPPLE). */
  private isWithoutNippleEntry(entryRef: any): boolean {
    if (!entryRef) return false;
    const mode = String(entryRef?.packingMode ?? entryRef?.packing_mode ?? '').toUpperCase().trim();
    if (mode === 'WITHOUT_NIPPLE') return true;
    if (mode === 'FULL_SET') return false;
    const rem = String(entryRef?.remarks ?? '').toUpperCase();
    if (rem.includes('STATUS: COMPLETED') || rem.includes('SPOKEPACKINGMODE: FULL_SET')) {
      return false;
    }
    return rem.includes('WITHOUT_NIPPLE') || rem.includes('WITHOUT NIPPLE');
  }

  /** True when the production entry is a manual Hand Packing entry (no machine). */
  private isHandPackingRef(entryRef: any): boolean {
    if (!entryRef) return false;
    if (typeof entryRef === 'string') {
      const s = entryRef.toLowerCase();
      return s.includes('hand packing') || s.includes('hand-pack') || s.includes('[hand packing]') || s.includes('pkg-');
    }
    const machineNo = String(entryRef?.machineNo || '').toLowerCase();
    const remarks = String(entryRef?.remarks || '').toLowerCase();
    return (
      machineNo.includes('hand packing') ||
      machineNo.includes('hand-pack') ||
      remarks.includes('[hand packing]') ||
      remarks.includes('hand packing') ||
      remarks.includes('pkg-')
    );
  }

  /**
   * Chooses between the consumption the entry form sent and the server's own figure.
   * The form's figure can lag the typed output by a digit (PE-2026-04517 sent 1,832 for
   * 17,662 + 66; PE-2026-05644 sent 964.95 for 9,288 + 36.95), so:
   *   - same unit on both sides (PCS → PCS, M → M, KG → KG): the server figure is exact and always wins;
   *   - different units (M → KG): the form's figure stands unless it is more than 25% off.
   *     Normal weight-per-unit differences stay within that; a missing digit never does.
   */
  private resolveConsumptionQty(
    submitted: number | string | null | undefined,
    serverQty: number,
    outputQty: number,
    product: Item | null | undefined,
    component: Item | null | undefined,
  ): number {
    const sent = Number(submitted);
    if (!(sent > 0)) return serverQty;
    const productUom = (product?.baseUom?.code || '').toUpperCase();
    const sameUnit =
      (!!productUom && productUom === (component?.baseUom?.code || '').toUpperCase()) ||
      (this.isCountUomItem(product) && this.isCountUomItem(component));
    if (sameUnit) return serverQty;
    // Units differ but nothing was converted: no weight is set up, so there is no figure to compare with.
    if (!(serverQty > 0) || Math.abs(serverQty - outputQty) < 0.0001) return this.round4(sent);
    const ratio = sent / serverQty;
    if (ratio >= 0.75 && ratio <= 1.25) return this.round4(sent);
    this.logger.warn(
      `Consumption of ${component?.itemCode ?? 'component'} for ${product?.itemCode ?? 'item'}: form sent ${sent}, used ${serverQty} for output ${outputQty}`,
    );
    return serverQty;
  }

  /** Factory packing unit factors by UOM code (PCS / GRS / CTN). */
  /** True when the item is stocked in a count UOM (PCS / GRS / CTN …), where conversions are exact. */
  private isCountUomItem(item: Item | null | undefined): boolean {
    if (!item?.baseUom) return false;
    if ((item.baseUom.uomType || '').toUpperCase() === 'COUNT') return true;
    return this.packingFactorToPcs(item.baseUom.code || '') !== null;
  }

  private packingFactorToPcs(code: string): number | null {
    const c = (code || '').toUpperCase();
    if (c === 'PCS' || c === 'PC' || c === 'EA' || c === 'NOS') return 1;
    if (c === 'GRS' || c === 'GROSS') return HAND_PACKING_PCS_PER_GROSS;
    if (c === 'CTN' || c === 'CARTON') return HAND_PACKING_PCS_PER_CARTON;
    return null;
  }

  /** Converts a quantity expressed in the given UOM into PCS. */
  private async toPcs(uomId: string | null, qty: number): Promise<number> {
    if (!uomId) return qty;
    const uom = await this.uomRepo.findOne({ where: { id: uomId } });
    const factor = this.packingFactorToPcs(uom?.code || '');
    return factor !== null ? qty * factor : qty;
  }

  /**
   * Hand Packing requirement: BOM line quantity is per 1 Finished Good Carton.
   * Result is expressed in the component's base UOM (the unit its stock is kept in).
   */
  private async computeHandPackingRequirement(line: BomLine, cartons: number): Promise<number> {
    const qtyInLineUom = Number(line.quantity) * cartons;
    const component = await this.itemRepo.findOne({ where: { id: line.itemId }, relations: ['baseUom'] });
    const lineUom = await this.uomRepo.findOne({ where: { id: line.uomId } });
    const lineFactor = this.packingFactorToPcs(lineUom?.code || '');
    const compFactor = this.packingFactorToPcs(component?.baseUom?.code || '');
    if (lineFactor !== null && compFactor !== null) {
      return this.round4((qtyInLineUom * lineFactor) / compFactor);
    }
    if (component?.baseUomId && component.baseUomId !== line.uomId) {
      return this.round4(await this.convertQty(line.uomId, component.baseUomId, qtyInLineUom));
    }
    return this.round4(qtyInLineUom);
  }

  /**
   * Converts a component-level rejected quantity expressed in PCS into the
   * component's stock (base) UOM:
   *   · count UOMs (PCS / GRS / CTN) → PCS ÷ unit factor
   *   · weight UOMs (KG) → PCS × the Item Master per-piece weight
   * Unknown UOMs pass the piece count through unchanged.
   */
  private convertComponentScrapPcsToBaseUom(
    baseUomCode: string | null | undefined,
    weightPerPiece: number | null | undefined,
    scrapPcs: number,
  ): number {
    const factor = this.packingFactorToPcs(baseUomCode || '');
    if (factor !== null) return this.round4(scrapPcs / factor);
    const code = (baseUomCode || '').toUpperCase();
    if (code === 'KG' || code === 'KILOGRAM') {
      const wpp = Number(weightPerPiece || 0);
      return this.round4(wpp > 0 ? scrapPcs * wpp : 0);
    }
    return this.round4(scrapPcs);
  }

  /**
   * Merges the operator's free-form rejection remarks into the entry remarks
   * as a "| Rejection Remarks: …" fragment (machine entry log audit string).
   *   · `undefined`/omitted → passthrough: any existing fragment is preserved
   *     (clients that do not manage the field never lose the audit string).
   *   · `null` / empty      → the fragment is REMOVED (explicit clear).
   *   · value               → the fragment is REPLACED, never stacked, so
   *     repeated edits cannot duplicate it.
   */
  private withRejectionRemarks(
    remarks: string | null | undefined,
    rejectionRemarks?: string | null,
  ): string | null {
    const base = String(remarks || '').trim();
    if (rejectionRemarks === undefined) return base || null;
    const cleaned = base
      .replace(/\s*\|\s*Rejection Remarks:[^|]*/gi, '')
      .replace(/\s*\|\s*$/, '')
      .trim();
    const reason = String(rejectionRemarks || '').trim();
    if (!reason) return cleaned || null;
    const fragment = `Rejection Remarks: ${reason}`;
    return cleaned ? `${cleaned} | ${fragment}` : fragment;
  }

  /**
   * Correct BOM requirement for the output's total production quantity
   * (good converted + scrap in KG):
   */
  private async computeBomRequirement(
    companyId: string,
    output: { itemId: string; uomId: string; actualQuantity?: number; scrapQuantity?: number },
    bom: BillOfMaterials,
    line: BomLine,
    productionQty: number,
  ): Promise<number> {
    const product = await this.itemRepo.findOne({ where: { id: output.itemId }, relations: ['baseUom'] });
    const productBaseUomId = product?.baseUomId ?? output.uomId;
    const goodQty = output.actualQuantity !== undefined ? Number(output.actualQuantity) : productionQty;
    const scrapQty = Number(output.scrapQuantity || 0);
    const totalProdQty = goodQty + scrapQty;
    const qtyInBase = output.uomId === productBaseUomId
      ? totalProdQty
      : await this.convertQty(output.uomId, productBaseUomId, totalProdQty);
    const units = qtyInBase / Number(bom.baseQuantity || 1);
    const component = await this.itemRepo.findOne({ where: { id: line.itemId }, relations: ['baseUom'] });
    const compUom = (component?.baseUom?.code || '').toUpperCase();
    let req: number;
    if (Number(line.quantity || 1) === 1 && line.uomId === component?.baseUomId) {
      const convertedTotal = await this.convertProductQtyToComponentUom(product, component, units);
      req = convertedTotal * (1 + Number(line.scrapFactor || 0)) / (Number(line.yieldPercentage || 100) / 100);
    } else {
      req = units * Number(line.quantity) * (1 + Number(line.scrapFactor || 0)) / (Number(line.yieldPercentage || 100) / 100);
      if (component?.baseUomId && component.baseUomId !== line.uomId) {
        req = await this.convertQty(line.uomId, component.baseUomId, req);
      }
    }
    return this.round4(req);
  }

  /**
   * Converts a product quantity into its raw-material component's UOM
   * using Item Master conversions (weightPerPiece, piecesPerKg, weightPerMeter)
   * or standard UOM conversions table.
   */
  private async convertProductQtyToComponentUom(
    product: Item | null,
    component: Item | null,
    quantity: number,
  ): Promise<number> {
    if (!product || !component || quantity <= 0) return quantity;

    const prodUom = (product.baseUom?.code || '').toUpperCase();
    const compUom = (component.baseUom?.code || '').toUpperCase();
    const prodFamily = (product.baseUom?.uomType || '').toUpperCase();
    const compFamily = (component.baseUom?.uomType || '').toUpperCase();

    // If both UOM codes match, 1:1
    if (prodUom && compUom && prodUom === compUom) return quantity;

    const isProdCount = prodFamily === 'COUNT' || prodUom === 'PCS' || prodUom === 'EA';
    const isCompWeight = compFamily === 'WEIGHT' || compUom === 'KG';
    const isProdLength = prodFamily === 'LENGTH' || prodUom === 'M' || prodUom === 'METER';
    const isProdWeight = prodFamily === 'WEIGHT' || prodUom === 'KG';
    const isCompCount = compFamily === 'COUNT' || compUom === 'PCS' || compUom === 'EA';
    const isCompLength = compFamily === 'LENGTH' || compUom === 'M' || compUom === 'METER';

    // Product in PCS/COUNT and Component in KG/WEIGHT: qty × weightPerPiece (or qty ÷ piecesPerKg)
    if (isProdCount && isCompWeight) {
      const wpp = Number(product.weightPerPiece || 0);
      const ppk = Number(product.piecesPerKg || 0);
      if (wpp > 0) return this.round4(quantity * wpp);
      if (ppk > 0) return this.round4(quantity / ppk);
    }

    // Product in METER/LENGTH and Component in KG/WEIGHT:
    // Prefer component's own Item Master kg/m (e.g. FLAT-STRIP-005 = 0.037, FLAT-STRIP-006 = 0.045),
    // falling back to product's kg/m only when the component itself has no per-meter weight (e.g. single raw wire RM-WIRE-*).
    if (isProdLength && isCompWeight) {
      const compWpm = Number((component as any)?.weightPerMeter || 0);
      const prodWpm = Number(
        product.weightPerMeter ||
          (product as any).finishedWeightPerMeter ||
          0,
      );
      const wpm = compWpm > 0 ? compWpm : prodWpm;
      if (wpm > 0) return this.round4(quantity * wpm);
    }

    // Product in KG/WEIGHT and Component in PCS/COUNT: qty ÷ weightPerPiece (or qty × piecesPerKg)
    if (isProdWeight && isCompCount) {
      const wpp = Number(product.weightPerPiece || 0);
      const ppk = Number(product.piecesPerKg || 0);
      if (wpp > 0) return this.round4(quantity / wpp);
      if (ppk > 0) return this.round4(quantity * ppk);
    }

    // Product in KG/WEIGHT and Component in METER/LENGTH: qty ÷ weightPerMeter
    if (isProdWeight && isCompLength) {
      const wpm = Number(product.weightPerMeter || 0);
      if (wpm > 0) return this.round4(quantity / wpm);
    }

    // Fallback: check standard uomConversion table
    try {
      if (product.baseUomId && component.baseUomId) {
        return await this.convertQty(product.baseUomId, component.baseUomId, quantity);
      }
    } catch {
      // no UOM conversion record found
    }

    return quantity;
  }

  private async convertQty(fromUomId: string | null, toUomId: string, quantity: number): Promise<number> {
    if (!fromUomId || fromUomId === toUomId) return quantity;
    let conv = await this.uomConversionRepo.findOne({ where: { fromUomId, toUomId } });
    if (conv) return quantity * Number(conv.conversionFactor);
    conv = await this.uomConversionRepo.findOne({ where: { fromUomId: toUomId, toUomId: fromUomId } });
    if (conv && Number(conv.conversionFactor) !== 0) return quantity / Number(conv.conversionFactor);
    throw new BadRequestException(`No UOM conversion defined between UOMs '${fromUomId}' and '${toUomId}'`);
  }

  private async validateRawMaterialWarehouse(warehouseId: string, companyId: string): Promise<void> {
    const wh = await this.warehouseRepo.findOne({ where: { id: warehouseId, companyId } });
    if (!wh) throw new BadRequestException('Raw Material Source Warehouse not found for this company.');
    if (wh.status !== 'ACTIVE') throw new BadRequestException('Raw Material Source Warehouse is not ACTIVE.');
  }

  private async resolveFlatteningWipWarehouse(companyId: string): Promise<Warehouse | null> {
    const byCode = await this.warehouseRepo.findOne({
      where: [
        { warehouseCode: 'CCD-FT-022', companyId },
        { warehouseCode: 'CCD-FT-001', companyId },
      ],
    });
    if (byCode) return byCode;
    return this.warehouseRepo.findOne({
      where: {
        companyId,
        warehouseType: WarehouseType.WORK_IN_PROGRESS,
        name: ILike('%Flatten%'),
      } as any,
    });
  }

  private async enforceSpiralCoreSourceWarehouse(
    companyId: string,
    productCode: string | undefined,
    componentCode: string | undefined,
    warehouseId: string | null | undefined,
  ): Promise<string | null> {
    const isSpiralOrStrip =
      String(productCode || '').toUpperCase().startsWith('WIP-CS') ||
      String(componentCode || '').toUpperCase().startsWith('FLAT-STRIP');
    if (!isSpiralOrStrip) {
      return warehouseId ?? null;
    }

    if (!warehouseId) {
      const ftWh = await this.resolveFlatteningWipWarehouse(companyId);
      return ftWh?.id ?? null;
    }

    const wh = await this.warehouseRepo.findOne({ where: { id: warehouseId, companyId } });
    if (
      wh &&
      (wh.warehouseType === WarehouseType.RAW_MATERIAL ||
        String(wh.warehouseCode || '').toUpperCase() === 'CCD-RM-011')
    ) {
      throw new BadRequestException(
        `Spiral Core (WIP-CS-*) and Flattened Strip (FLAT-STRIP-*) consumption must use the Flattening WIP Warehouse (CCD-FT-022), not ${wh.name} (${wh.warehouseCode}).`,
      );
    }

    return warehouseId;
  }

  /**
   * TASK #37-C: resolve the store where the Item Master production IN items are
   * deducted from. An explicit value is validated and honored; otherwise the
   * company's ACTIVE RAW_MATERIAL warehouse is used, falling back to its first
   * ACTIVE warehouse. Never hardcoded, and independent of the production
   * department (the input belongs to its own source store).
   */
  private async resolveRawMaterialSourceStore(companyId: string, explicitId: string | null): Promise<string | null> {
    if (explicitId) {
      await this.validateRawMaterialWarehouse(explicitId, companyId);
      return explicitId;
    }
    let stores = await this.warehouseRepo.find({
      where: { companyId, warehouseType: WarehouseType.RAW_MATERIAL, status: 'ACTIVE' } as any,
    });
    if (!stores?.length) {
      stores = await this.warehouseRepo.find({ where: { companyId, status: 'ACTIVE' } as any });
    }
    return stores?.[0]?.id ?? null;
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private round4(n: number): number {
    return Math.round(n * 10000) / 10000;
  }

  private round2(n: number): number {
    return Math.round(n * 100) / 100;
  }

  private async getRawEntry(id: string, companyId: string): Promise<ProductionEntry> {
    const entry = await this.entryRepo.findOne({ where: { id, companyId } });
    if (!entry || !entry.isActive) {
      throw new NotFoundException(`Production Entry with ID '${id}' not found`);
    }
    return entry;
  }

  /**
   * Generate the human-readable entry reference (PE-YYYY-NNNNN), year-based and
   * company-scoped. Mirrors the production-order sequence pattern: scans the
   * most recent entries for the max numeric suffix, then increments. The year
   * prefix guarantees year transitions never collide and keeps refs readable.
   */
  private async generateEntryNumber(companyId: string): Promise<string> {
    const year = String(new Date().getFullYear());
    let rows: any[] = [];
    if (typeof this.entryRepo.query === 'function') {
      rows = await this.entryRepo.query(
        `SELECT entry_number FROM production_entries
         WHERE company_id = $1 AND entry_number LIKE $2
         ORDER BY created_at DESC LIMIT 200`,
        [companyId, `PE-${year}-%`],
      );
    } else if (typeof this.entryRepo.find === 'function') {
      rows = await this.entryRepo.find({
        where: { companyId },
        select: ['entryNumber'],
        take: 200,
      });
    }
    let maxSeq = 0;
    for (const row of rows) {
      const num = row.entry_number ?? row.entryNumber;
      const match = new RegExp(`^PE-${year}-(\\d+)$`).exec(String(num ?? ''));
      if (match) maxSeq = Math.max(maxSeq, parseInt(match[1], 10));
    }
    return `PE-${year}-${String(maxSeq + 1).padStart(5, '0')}`;
  }

  /**
   * True when this hand-packing entry's nipple stock belongs to the
   * "Complete Nipple" flow rather than to the edit-time delta engine. For such
   * an entry an edit must neither reverse nor re-post nipples — that is how
   * 216,000 PCS of FG-NP-001 were silently returned to stock (PE-2026-01856).
   *
   * Older entries lost their remarks markers on later edits, so the ledger is
   * checked too: the engine always dates its rows on the entry date, completion
   * dates them on the completion day; and an entry that carried nipples for
   * split-off batches holds more nipples than its own packed pieces.
   */
  private async isNippleOwnedByCompletion(manager: EntityManager, entry: ProductionEntry): Promise<boolean> {
    if (!this.isHandPackingRef(entry)) return false;
    if (this.isWithoutNippleEntry(entry)) return true;
    const remarks = String(entry.remarks || '');
    if (/Nipple Stock Deducted|Partial Completed|Partial Completion from/i.test(remarks)) return true;
    const rows: Array<{ owned: boolean }> = await manager.query(
      `SELECT (
          EXISTS (SELECT 1 FROM packing_activity_logs l
                   WHERE l.activity_type = 'NIPPLE_COMPLETED'
                     AND (l.production_entry_id = $2 OR l.source_entry_id = $2))
          OR EXISTS (SELECT 1 FROM stock_ledger s
                      WHERE s.company_id = $1 AND s.reference_id = $2 AND s.reference_type = $3)
          OR EXISTS (SELECT 1 FROM stock_ledger s JOIN items i ON i.id = s.item_id
                      WHERE s.company_id = $1 AND s.reference_id = $2 AND s.reference_type = $4
                        AND s.transaction_type = 'PRODUCTION_CONSUMPTION'
                        AND (LOWER(i.item_code) ~ '(^|[^a-z])np([^a-z]|$)' OR (LOWER(i.name) LIKE '%nipple%' AND i.name NOT LIKE '%\\_\\_%'))
                        AND (s.transaction_date AT TIME ZONE 'Asia/Karachi')::date <> $5::date)
          OR COALESCE((SELECT SUM(CASE WHEN s.direction = 'OUT' THEN s.quantity ELSE -s.quantity END)
                         FROM stock_ledger s JOIN items i ON i.id = s.item_id
                        WHERE s.company_id = $1 AND s.reference_id = $2
                          AND s.transaction_type IN ('PRODUCTION_CONSUMPTION', 'PRODUCTION_REVERSAL')
                          AND (LOWER(i.item_code) ~ '(^|[^a-z])np([^a-z]|$)' OR (LOWER(i.name) LIKE '%nipple%' AND i.name NOT LIKE '%\\_\\_%'))), 0)
             > $6::numeric * 1.01
        ) AS owned`,
      [
        entry.companyId,
        entry.id,
        NIPPLE_COMPLETION_REFERENCE_TYPE,
        ENTRY_REFERENCE_TYPE,
        typeof entry.entryDate === 'string'
          ? String(entry.entryDate).slice(0, 10)
          : new Date(entry.entryDate as any).toISOString().slice(0, 10),
        Number(entry.actualQuantity) || 0,
      ],
    );
    return !!rows?.[0]?.owned;
  }

  /**
   * The store nipples are issued from. Never the spokes' source store (that is
   * how SPL Spoke Plating went to −43,200 FG-NP-001).
   *
   * A requested store is accepted only if it is a nipple store for this item
   * (it has received the item, or is named as a nipple store). Otherwise the
   * store in the entry's division that has received the item and holds stock is
   * chosen. `strict` (an explicit user choice) refuses an invalid request
   * instead of overriding it.
   */
  private async resolveNippleStore(
    manager: EntityManager,
    companyId: string,
    nippleItemId: string,
    divisionId: string | null | undefined,
    requestedWarehouseId: string | null | undefined,
    strict: boolean,
  ): Promise<string> {
    const receivesSql = `EXISTS (SELECT 1 FROM stock_ledger s
                                  WHERE s.company_id = $1 AND s.item_id = $2 AND s.warehouse_id = w.id
                                    AND s.direction = 'IN'
                                    AND s.transaction_type NOT IN ('PRODUCTION_REVERSAL', 'PRODUCTION_RECEIPT'))`;
    if (requestedWarehouseId) {
      const ok: Array<{ id: string }> = await manager.query(
        `SELECT w.id FROM warehouses w
          WHERE w.company_id = $1 AND w.id = $3 AND (w.name ILIKE '%nipple%' OR ${receivesSql})`,
        [companyId, nippleItemId, requestedWarehouseId],
      );
      if (ok.length) return requestedWarehouseId;
      if (strict) {
        throw new BadRequestException(
          'The selected warehouse is not a nipple store for this nipple item. Choose the store the nipples are kept in.',
        );
      }
      this.logger.warn(
        `Ignoring non-nipple warehouse ${requestedWarehouseId} for nipple item ${nippleItemId}; resolving the nipple store instead.`,
      );
    }
    const rows: Array<{ id: string; same_div: boolean }> = await manager.query(
      `SELECT w.id, (w.division_id IS NOT DISTINCT FROM $3::uuid) AS same_div
         FROM warehouses w
         LEFT JOIN (SELECT warehouse_id, SUM(on_hand) AS on_hand
                      FROM inventory_balances
                     WHERE company_id = $1 AND item_id = $2 AND status = 'ACTIVE'
                     GROUP BY warehouse_id) b ON b.warehouse_id = w.id
        WHERE w.company_id = $1 AND (w.name ILIKE '%nipple%' OR ${receivesSql})
        ORDER BY (w.division_id IS NOT DISTINCT FROM $3::uuid) DESC,
                 (COALESCE(b.on_hand, 0) > 0) DESC,
                 (w.name ILIKE '%nipple%') DESC,
                 COALESCE(b.on_hand, 0) DESC
        LIMIT 1`,
      [companyId, nippleItemId, divisionId ?? null],
    );
    if (!rows.length) {
      throw new BadRequestException(
        'No nipple store found for this nipple item. Receive the nipples into a store first, or select the store.',
      );
    }
    if (divisionId && !rows[0].same_div) {
      this.logger.warn(`No nipple store in division ${divisionId} for item ${nippleItemId}; using store ${rows[0].id}.`);
    }
    return rows[0].id;
  }

  /**
   * Rebuild the INPUT lines that show the nipples "Complete Nipple" issued for
   * an entry, from its NIPPLE_COMPLETION ledger rows. Editing an entry rewrites
   * its child lines, so they are restored from the ledger (the authority)
   * rather than trusted to survive.
   */
  private async syncCompletionNippleAuditLines(manager: EntityManager, companyId: string, entryId: string): Promise<void> {
    const repo = manager.getRepository(ProductionEntryItem);
    await repo
      .createQueryBuilder()
      .delete()
      .where('productionEntryId = :entryId AND entryKind = :kind AND lineNumber >= :start', {
        entryId,
        kind: ProductionEntryItemKind.INPUT,
        start: NIPPLE_AUDIT_LINE_NUMBER,
      })
      .execute();
    const rows: Array<{ item_id: string; warehouse_id: string; uom_id: string | null; net: string }> = await manager.query(
      `SELECT item_id, warehouse_id, MAX(uom_id::text) AS uom_id,
              SUM(CASE WHEN direction = 'OUT' THEN quantity ELSE -quantity END) AS net
         FROM stock_ledger
        WHERE company_id = $1 AND reference_id = $2 AND reference_type = $3
        GROUP BY item_id, warehouse_id`,
      [companyId, entryId, NIPPLE_COMPLETION_REFERENCE_TYPE],
    );
    const lines = rows
      .filter((r) => Number(r.net) > 0)
      .map((r, idx) =>
        repo.create({
          companyId,
          productionEntryId: entryId,
          lineNumber: NIPPLE_AUDIT_LINE_NUMBER + (idx + 1) * 10,
          entryKind: ProductionEntryItemKind.INPUT,
          itemId: r.item_id,
          uomId: r.uom_id,
          sourceWarehouseId: r.warehouse_id,
          targetQuantity: this.round4(Number(r.net)),
          actualQuantity: this.round4(Number(r.net)),
          scrapQuantity: 0,
          remarks: 'Nipples issued by Complete Nipple',
        }),
      );
    if (lines.length) await repo.save(lines);
  }

  /**
   * Complete a batch that was packed WITHOUT_NIPPLE:
   * Deducts pending nipple requirement from WH-002 (SPI Nipple Packing Warehouse)
   * in inventory_balances, logs PRODUCTION_CONSUMPTION in stock_ledger,
   * and updates entry remarks to COMPLETED.
   */
  async completePendingNippleBatch(
    entryId: string,
    dto: { warehouseId?: string; completionDate?: string; completedCartons?: number },
    companyId: string,
    userId?: string,
    allowedDivisionIds?: string[],
  ) {
    // ONE transaction with the batch row locked: a double click or a retry
    // waits for the first request, then finds the batch already completed;
    // any failure (e.g. not enough nipples) rolls back every write.
    return this.entryRepo.manager.transaction(async (manager: EntityManager) => {
      const entryRepo = manager.getRepository(ProductionEntry);
      const entryItemRepo = manager.getRepository(ProductionEntryItem);
      const entry = await entryRepo
        .createQueryBuilder('pe')
        .setLock('pessimistic_write')
        .where('pe.id = :id AND pe.companyId = :companyId', { id: entryId, companyId })
        .getOne();
      if (!entry) {
        throw new NotFoundException(`Production entry ${entryId} not found`);
      }
      // A batch of another division cannot be completed by guessing its id.
      this.assertDivisionAccess(allowedDivisionIds, entry.divisionId, 'production entry');
      if (!this.isWithoutNippleEntry(entry)) {
        throw new BadRequestException(
          `Batch ${entry.entryNumber || entryId} is already completed (${entry.packingMode || 'FULL_SET'}) and cannot receive additional nipples.`,
        );
      }

      const remarks = entry.remarks || '';
      const match =
        remarks.match(/Pending Nipple:\s*([A-Za-z0-9_-]+)\s*\(([\d.]+)\s*GRS\s*(?:\/\s*([\d.]+)\s*PCS)?\)/i) ||
        remarks.match(/Without Nipple:\s*([A-Za-z0-9_-]+)\s*\(([\d.]+)\s*GRS/i);

      const ctnMatch = remarks.match(/Cartons:\s*(\d+(?:\.\d+)?)/i);
      const totalCartons = ctnMatch ? parseFloat(ctnMatch[1]) : Math.max(1, Math.round(Number(entry.actualQuantity || 0) / 1440));
      const requestedCartons = Number(dto.completedCartons || 0);
      const isPartial = totalCartons > 0 && requestedCartons > 0 && requestedCartons < totalCartons;
      const completedCartons = isPartial ? requestedCartons : totalCartons;
      const ratio = totalCartons > 0 ? (completedCartons / totalCartons) : 1;

      const completionDateStr = dto.completionDate || new Date().toISOString().slice(0, 10);
      const origPackedDateStr = entry.entryDate
        ? (typeof entry.entryDate === 'string'
          ? String(entry.entryDate).slice(0, 10)
          : new Date(entry.entryDate).toISOString().slice(0, 10))
        : completionDateStr;
      const batchMatch = remarks.match(/Batch:\s*([^|\]]+)/i);
      const batchNo = batchMatch ? batchMatch[1].trim() : (entry.entryNumber || 'PKG-BATCH');
      const custMatch = remarks.match(/Customer:\s*([^|\]]+)/i);
      const customerName = custMatch ? custMatch[1].trim() : 'SAFETY STOCK';
      const socMatch = remarks.match(/SOC:\s*([^|\]]+)/i);
      const socNo = socMatch ? socMatch[1].trim() : 'SAFETY_STOCK';
      const fgItem = entry.itemId
        ? await this.itemRepo.findOne({ where: { id: entry.itemId } }).catch(() => null)
        : null;
      // Resolved below from the nipple item (never a hard-coded store).
      let targetWhId = '';

      let totalPendingGross = 0;
      let totalPendingPcs = 0;
      let deductedPcs = 0;
      let deductedGross = 0;
      let nippleItemCode = '';
      let nippleWpp = 0.00167;

      if (match) {
        nippleItemCode = match[1].trim();
        totalPendingGross = parseFloat(match[2]) || 0;
        totalPendingPcs = match[3] ? parseFloat(match[3]) : Math.round(totalPendingGross * 144);
      } else {
        const qtyMatch = remarks.match(/Cartons:\s*[\d.]+\s*\(\s*([\d.]+)\s*Gross(?:\s*\/\s*([\d.]+)\s*PCS)?\s*\)/i);
        const nipCodeMatch = remarks.match(/NippleCode:\s*([A-Za-z0-9_-]+)/i);
        // No nipple code on the batch (e.g. remarks rewritten by a Safety Stock shift):
        // resolve it from the spoke set's own name ("...__125-S9 Nipple" -> FG-NP-005)
        // instead of assuming FG-NP-001, which deducted the wrong nipple.
        nippleItemCode = nipCodeMatch
          ? nipCodeMatch[1].trim()
          : await this.resolveNippleCodeForSpokeSet(companyId, fgItem);
        // Quantities come from the batch's own pieces (CS items pack 10.556 GRS/CTN, not 10).
        const batchPcs = Number(entry.actualQuantity) || 0;
        totalPendingPcs = qtyMatch && qtyMatch[2] ? parseFloat(qtyMatch[2]) : (batchPcs || Math.round(totalCartons * 10 * 144));
        totalPendingGross = qtyMatch && parseFloat(qtyMatch[1])
          ? parseFloat(qtyMatch[1])
          : Math.round((totalPendingPcs / 144) * 100) / 100;
      }

      deductedGross = Math.round((totalPendingGross * ratio) * 100) / 100;
      deductedPcs = Math.round(totalPendingPcs * ratio);

      let nippleItem: Item | null = null;
      if (nippleItemCode && deductedPcs > 0) {
        nippleItem = await this.itemRepo.findOne({
          where: [{ itemCode: nippleItemCode, companyId }, { itemCode: nippleItemCode }],
          relations: ['baseUom'],
        });
        if (!nippleItem) {
          // Used to complete the batch silently WITHOUT deducting any nipple.
          throw new BadRequestException(`Nipple item ${nippleItemCode} was not found; the batch was not completed.`);
        }
        if (Number(nippleItem.weightPerPiece) > 0) {
          nippleWpp = Number(nippleItem.weightPerPiece);
        }
        targetWhId = await this.resolveNippleStore(
          manager, companyId, nippleItem.id, entry.divisionId, dto.warehouseId ?? null, !!dto.warehouseId,
        );
      }

      /**
       * Issue the nipples against the entry that now holds the completed pieces
       * (the split-off entry on a partial completion), under its own reference
       * type so a later edit of either entry can never reverse them.
       */
      const postNippleConsumption = async (owner: ProductionEntry) => {
        if (!nippleItem || deductedPcs <= 0) return;
        await this.inventoryBalanceService.updateBalance(
          companyId,
          nippleItem.id,
          targetWhId,
          null,
          null,
          nippleItem.baseUomId,
          deductedPcs,
          'OUT',
          manager,
        );
        await this.stockLedgerService.create({
          companyId,
          transactionType: 'PRODUCTION_CONSUMPTION',
          transactionDate: new Date(completionDateStr),
          itemId: nippleItem.id,
          warehouseId: targetWhId,
          quantity: deductedPcs,
          uomId: nippleItem.baseUomId,
          direction: 'OUT',
          referenceType: NIPPLE_COMPLETION_REFERENCE_TYPE,
          referenceId: owner.id,
          referenceNumber: owner.entryNumber ?? undefined,
          notes: isPartial
            ? `Nipple stock issued for Batch ${batchNo} partial completion (${completedCartons} of ${totalCartons} Cartons: ${deductedGross} GRS / ${deductedPcs} PCS) — split from ${entry.entryNumber}`
            : `Nipple stock issued for Batch ${batchNo} completion (${deductedGross} GRS / ${deductedPcs} PCS)`,
          createdBy: userId,
        }, manager);
        await this.syncCompletionNippleAuditLines(manager, companyId, owner.id);
      };

      const wtMatch = remarks.match(/Weight:\s*([\d.]+)\s*KG/i);
      const origWeightKg = wtMatch ? parseFloat(wtMatch[1]) : 0;
      const addedNippleWeightKg = Math.round(deductedPcs * nippleWpp * 10) / 10;

      if (isPartial) {
        const remainingCartons = Math.round((totalCartons - completedCartons) * 100) / 100;
        const remainingGross = Math.round((totalPendingGross - deductedGross) * 100) / 100;
        const remainingPcs = Math.max(0, Math.round(totalPendingPcs - deductedPcs));
        const remainingRatio = totalCartons > 0 ? (remainingCartons / totalCartons) : 0;
        const remainingWeightKg = origWeightKg > 0 ? Math.round(origWeightKg * remainingRatio * 10) / 10 : 0;
        const completedWeightKg = origWeightKg > 0 ? Math.round((origWeightKg * ratio + addedNippleWeightKg) * 10) / 10 : 0;

        entry.actualQuantity = Number(remainingPcs);
        entry.packingMode = 'WITHOUT_NIPPLE';
        let updatedRemarks = remarks
          .replace(
            /Cartons:\s*[\d.]+\s*\(\s*[\d.]+\s*Gross(?:\s*\/\s*[\d.]+\s*PCS)?\s*\)/i,
            `Cartons: ${remainingCartons} (${remainingGross} Gross / ${remainingPcs} PCS)`,
          )
          .replace(/Without Nipple:\s*[^|]+/gi, `Without Nipple: ${nippleItemCode} (${remainingGross} GRS)`)
          .replace(
            /Pending Nipple:\s*[^|]+/gi,
            `Pending Nipple: ${nippleItemCode} (${remainingGross} GRS / ${remainingPcs} PCS)`,
          )
          .replace(/\|?\s*Partial Completed:[^|]+/gi, '')
          .trim();
        if (remainingWeightKg > 0 && /Weight:\s*[\d.]+\s*KG/i.test(updatedRemarks)) {
          updatedRemarks = updatedRemarks.replace(/Weight:\s*[\d.]+\s*KG/i, `Weight: ${remainingWeightKg} KG`);
        }
        updatedRemarks += ` | Partial Completed: ${completionDateStr} (${completedCartons} of ${totalCartons} CTN completed with nipples, ${remainingCartons} CTN remaining in Safety Stock)`;
        entry.remarks = updatedRemarks;
        await entryRepo.save(entry);

        let completedRemarks = remarks
          .replace(
            /Cartons:\s*[\d.]+\s*\(\s*[\d.]+\s*Gross(?:\s*\/\s*[\d.]+\s*PCS)?\s*\)/i,
            `Cartons: ${completedCartons} (${deductedGross} Gross / ${deductedPcs} PCS)`,
          )
          .replace(/Status:\s*WITHOUT_NIPPLE/gi, 'Status: COMPLETED')
          .replace(/SpokePackingMode:\s*WITHOUT_NIPPLE/gi, 'SpokePackingMode: FULL_SET')
          .replace(/\|?\s*Without Nipple:[^|]+/gi, '')
          .replace(/\|?\s*Pending Nipple:[^|]+/gi, '')
          .replace(/\|?\s*Partial Completed:[^|]+/gi, '')
          .replace(/\|?\s*(?:Component Scrap|Part Rejection):[^|]+/gi, '')
          .replace(/\|?\s*(?:Scrap Detail|Reject Detail):[^|]+/gi, '')
          .replace(/\|?\s*(?:Scrap Reasons|Fault Reasons):[^|]+/gi, '')
          .trim();
        if (completedWeightKg > 0 && /Weight:\s*[\d.]+\s*KG/i.test(completedRemarks)) {
          completedRemarks = completedRemarks.replace(/Weight:\s*[\d.]+\s*KG/i, `Weight: ${completedWeightKg} KG`);
        }
        if (!/Status:\s*COMPLETED/i.test(completedRemarks)) {
          completedRemarks += ' | Status: COMPLETED';
        }
        completedRemarks += ` | Orig. Packed: ${origPackedDateStr} | Nipple Stock Deducted: ${completionDateStr} (${deductedGross} GRS / ${deductedPcs} PCS from WH-002) | Partial Completion from ${entry.entryNumber} (${completedCartons} of ${totalCartons} CTN) | Completed by User`;

        const lockedPackingTargetPcs = Math.round(
          (125 + Math.max(0, Number(entry.overtimeHours) || 0) * (125 / 8)) * 1440,
        );

        const completedEntry = entryRepo.create({
          companyId: entry.companyId,
          entryNumber: await this.generateEntryNumber(companyId),
          productionOrderId: entry.productionOrderId,
          productionOrderOperationId: entry.productionOrderOperationId,
          divisionId: entry.divisionId,
          sectionId: entry.sectionId,
          departmentId: entry.departmentId,
          entryDate: entry.entryDate,
          shiftId: entry.shiftId,
          machineId: entry.machineId,
          machineNo: `HAND-PACK-NP-${Date.now()}`.slice(0, 50),
          operatorName: entry.operatorName,
          supervisorName: entry.supervisorName,
          coilSize: entry.coilSize,
          itemId: entry.itemId,
          uomId: entry.uomId,
          targetQuantity: lockedPackingTargetPcs,
          actualQuantity: Number(deductedPcs),
          overtimeHours: Number(entry.overtimeHours) || 0,
          packingMode: 'FULL_SET',
          rawMaterialWarehouseId: entry.rawMaterialWarehouseId,
          warehouseId: entry.warehouseId,
          remarks: completedRemarks,
          createdBy: userId ?? null,
          updatedBy: userId ?? null,
        });
        await entryRepo.save(completedEntry);
        await postNippleConsumption(completedEntry);

        // Sync OUTPUT lines in production_entry_items for both shrunken parent and new child entry
        await entryItemRepo
          .createQueryBuilder()
          .update(ProductionEntryItem)
          .set({
            actualQuantity: Number(remainingPcs),
            targetQuantity: Math.max(0, Math.round(Number(entry.targetQuantity || 0) * remainingRatio)),
          })
          .where('productionEntryId = :entryId AND lineNumber < :auditStart', {
            entryId: entry.id,
            auditStart: INPUT_AUDIT_LINE_NUMBER,
          })
          .execute();

        if (completedEntry.itemId) {
          const childOutputLine = entryItemRepo.create({
            companyId,
            productionEntryId: completedEntry.id,
            lineNumber: 1,
            entryKind: ProductionEntryItemKind.OUTPUT,
            itemId: completedEntry.itemId,
            uomId: completedEntry.uomId,
            targetQuantity: Number(completedEntry.targetQuantity || deductedPcs),
            actualQuantity: Number(deductedPcs),
            scrapQuantity: 0,
            remarks: completedRemarks,
          });
          await entryItemRepo.save(childOutputLine);
        }

        // Business Rule: A WITHOUT_NIPPLE batch was never credited to SPI FG Dispatch Warehouse.
        // Completing nipples credits ONLY the completed quantity (+IN) once—never post PRODUCTION_REVERSAL (OUT).
        const fgWhId = entry.warehouseId || completedEntry.warehouseId;
        const fgUomId = entry.uomId || fgItem?.baseUomId;
        if (entry.itemId && fgWhId && fgUomId && deductedPcs > 0) {
          await this.inventoryBalanceService.updateBalance(
            companyId,
            entry.itemId,
            fgWhId,
            null,
            null,
            fgUomId,
            deductedPcs,
            'IN',
            manager,
          );

          const fgReceipt = await this.stockLedgerService.create({
            companyId,
            transactionType: 'PRODUCTION_RECEIPT',
            transactionDate: new Date(completionDateStr),
            itemId: entry.itemId,
            warehouseId: fgWhId,
            quantity: deductedPcs,
            uomId: fgUomId,
            direction: 'IN',
            referenceType: 'PRODUCTION_ENTRY',
            referenceId: completedEntry.id,
            referenceNumber: completedEntry.entryNumber ?? undefined,
            notes: `Daily production receipt on nipple completion (${completedCartons} CTN / ${deductedGross} GRS, from ${entry.entryNumber})`,
            createdBy: userId,
          }, manager);
          if (fgReceipt?.id) {
            await entryRepo.update(completedEntry.id, { inventoryReferenceId: fgReceipt.id });
            completedEntry.inventoryReferenceId = fgReceipt.id;
          }
        }

        await this.recordPackingActivityLog({
          companyId,
          productionEntryId: completedEntry.id,
          sourceEntryId: entry.id,
          entryNumber: completedEntry.entryNumber || entry.entryNumber || null,
          batchNo,
          activityType: 'NIPPLE_COMPLETED',
          activityDate: completionDateStr,
          originalPackedDate: origPackedDateStr,
          itemId: entry.itemId || null,
          itemCode: fgItem?.itemCode || null,
          itemName: fgItem?.name || null,
          customerName,
          socNo,
          cartons: completedCartons,
          gross: deductedGross,
          pcs: deductedPcs,
          nippleItemCode: nippleItemCode || null,
          status: 'COMPLETED',
          notes: `Nipples added (${completedCartons} CTN / ${deductedGross} GRS) — Partial completion from ${entry.entryNumber} (Originally packed ${origPackedDateStr})`,
          createdBy: userId ?? null,
        }, manager);

        return {
          success: true,
          message: `Partial batch completed! ${completedCartons} Cartons finalized with ${deductedGross} GRS (${deductedPcs.toLocaleString()} PCS) of nipple ${nippleItemCode} deducted from WH-002. Remaining ${remainingCartons} Cartons (${remainingGross} GRS) remain in Safety Stock.`,
          isPartial: true,
          completedCartons,
          remainingCartons,
          remainingGross,
          remainingPcs,
          deductedPcs,
          deductedGross,
          nippleItemCode,
          completedEntryId: completedEntry.id,
        };
      } else {
        let cleanRemarks = remarks
          .replace(/Status:\s*WITHOUT_NIPPLE/gi, 'Status: COMPLETED')
          .replace(/SpokePackingMode:\s*WITHOUT_NIPPLE/gi, 'SpokePackingMode: FULL_SET')
          .replace(/\|?\s*Without Nipple:[^|]+/gi, '')
          .replace(/\|?\s*Pending Nipple:[^|]+/gi, '')
          .replace(/\|?\s*Partial Completed:[^|]+/gi, '')
          .trim();
        if (origWeightKg > 0 && /Weight:\s*[\d.]+\s*KG/i.test(cleanRemarks)) {
          const fullWeightKg = Math.round((origWeightKg + addedNippleWeightKg) * 10) / 10;
          cleanRemarks = cleanRemarks.replace(/Weight:\s*[\d.]+\s*KG/i, `Weight: ${fullWeightKg} KG`);
        }
        if (!/Status:\s*COMPLETED/i.test(cleanRemarks)) {
          cleanRemarks += ' | Status: COMPLETED';
        }
        cleanRemarks += ` | Orig. Packed: ${origPackedDateStr} | Nipple Stock Deducted: ${completionDateStr} (${deductedGross} GRS / ${deductedPcs} PCS from WH-002) | Completed by User`;

        entry.remarks = cleanRemarks;
        entry.packingMode = 'FULL_SET';
        await entryRepo.save(entry);
        await postNippleConsumption(entry);

        // Idempotently ensure the completed FULL_SET entry has its FG receipt posted in stock_ledger & inventory_balances
        const fgWhIdFull = entry.warehouseId;
        const fgUomIdFull = entry.uomId || fgItem?.baseUomId;
        const fullEntryPcs = Number(entry.actualQuantity || deductedPcs || 0);
        if (entry.itemId && fgWhIdFull && fgUomIdFull && fullEntryPcs > 0) {
          const existingReceipts: Array<{ net_pcs: string | number }> = await manager.query(
            `SELECT COALESCE(SUM(CASE WHEN transaction_type = 'PRODUCTION_RECEIPT' THEN quantity
                                      WHEN transaction_type = 'PRODUCTION_REVERSAL' THEN -quantity
                                      ELSE 0 END), 0) AS net_pcs
               FROM public.stock_ledger
              WHERE company_id = $1
                AND item_id = $2
                AND (reference_id = $3 OR reference_number = $4)
                AND transaction_type IN ('PRODUCTION_RECEIPT', 'PRODUCTION_REVERSAL')`,
            [companyId, entry.itemId, entry.id, entry.entryNumber || ''],
          );
          const existingNetPcs = Number(existingReceipts?.[0]?.net_pcs || 0);
          const missingPcs = Math.max(0, fullEntryPcs - existingNetPcs);
          if (missingPcs > 0) {
            await this.inventoryBalanceService.updateBalance(
              companyId,
              entry.itemId,
              fgWhIdFull,
              null,
              null,
              fgUomIdFull,
              missingPcs,
              'IN',
              manager,
            );
            const fgReceiptFull = await this.stockLedgerService.create({
              companyId,
              transactionType: 'PRODUCTION_RECEIPT',
              transactionDate: new Date(completionDateStr),
              itemId: entry.itemId,
              warehouseId: fgWhIdFull,
              quantity: missingPcs,
              uomId: fgUomIdFull,
              direction: 'IN',
              referenceType: 'PRODUCTION_ENTRY',
              referenceId: entry.id,
              referenceNumber: entry.entryNumber ?? undefined,
              notes: `Daily production receipt on nipple completion (${totalCartons} CTN / ${deductedGross} GRS)`,
              createdBy: userId,
            }, manager);
            if (fgReceiptFull?.id) {
              await entryRepo.update(entry.id, { inventoryReferenceId: fgReceiptFull.id });
              entry.inventoryReferenceId = fgReceiptFull.id;
            }
          }
        }

        await this.recordPackingActivityLog({
          companyId,
          productionEntryId: entry.id,
          sourceEntryId: entry.id,
          entryNumber: entry.entryNumber || null,
          batchNo,
          activityType: 'NIPPLE_COMPLETED',
          activityDate: completionDateStr,
          originalPackedDate: origPackedDateStr,
          itemId: entry.itemId || null,
          itemCode: fgItem?.itemCode || null,
          itemName: fgItem?.name || null,
          customerName,
          socNo,
          cartons: totalCartons,
          gross: deductedGross,
          pcs: deductedPcs,
          nippleItemCode: nippleItemCode || null,
          status: 'COMPLETED',
          notes: `Nipples added (${totalCartons} CTN / ${deductedGross} GRS) — Full batch completed (Originally packed ${origPackedDateStr})`,
          createdBy: userId ?? null,
        }, manager);

        return {
          success: true,
          message: `Batch completed successfully! ${deductedGross} GRS (${deductedPcs.toLocaleString()} PCS) of nipple ${nippleItemCode} deducted from SPI Nipple Packing Warehouse (WH-002).`,
          isPartial: false,
          completedCartons: totalCartons,
          remainingCartons: 0,
          deductedPcs,
          deductedGross,
          nippleItemCode,
        };
      }
    });
  }

  /**
   * Persist a transaction-dated packing movement event (NIPPLE_COMPLETED / SHIFTED_TO_SOC)
   * without duplicating physical spoke production entries.
   */
  private async recordPackingActivityLog(log: {
    companyId: string;
    productionEntryId?: string | null;
    sourceEntryId?: string | null;
    entryNumber?: string | null;
    batchNo: string;
    activityType: 'NIPPLE_COMPLETED' | 'SHIFTED_TO_SOC';
    activityDate: string;
    originalPackedDate?: string | null;
    itemId?: string | null;
    itemCode?: string | null;
    itemName?: string | null;
    fromCustomer?: string | null;
    fromSoc?: string | null;
    customerName?: string | null;
    socNo?: string | null;
    cartons: number;
    gross: number;
    pcs: number;
    nippleItemCode?: string | null;
    status: string;
    notes?: string | null;
    createdBy?: string | null;
  }, manager?: EntityManager) {
    try {
      await (manager ?? this.entryRepo.manager).query(
        `INSERT INTO public.packing_activity_logs (
          company_id, production_entry_id, source_entry_id, entry_number, batch_no,
          activity_type, activity_date, original_packed_date, item_id, item_code, item_name,
          from_customer, from_soc, customer_name, soc_no, cartons, gross, pcs,
          nipple_item_code, status, notes, created_by
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10, $11,
          $12, $13, $14, $15, $16, $17, $18,
          $19, $20, $21, $22
        )
        ON CONFLICT (production_entry_id, activity_type, activity_date)
        WHERE production_entry_id IS NOT NULL
        DO UPDATE SET
          cartons = EXCLUDED.cartons,
          gross = EXCLUDED.gross,
          pcs = EXCLUDED.pcs,
          customer_name = EXCLUDED.customer_name,
          soc_no = EXCLUDED.soc_no,
          status = EXCLUDED.status,
          notes = EXCLUDED.notes`,
        [
          log.companyId,
          log.productionEntryId || null,
          log.sourceEntryId || null,
          log.entryNumber || null,
          log.batchNo,
          log.activityType,
          log.activityDate,
          log.originalPackedDate || null,
          log.itemId || null,
          log.itemCode || null,
          log.itemName || null,
          log.fromCustomer || null,
          log.fromSoc || null,
          log.customerName || null,
          log.socNo || null,
          log.cartons,
          log.gross,
          log.pcs,
          log.nippleItemCode || null,
          log.status,
          log.notes || null,
          log.createdBy || null,
        ],
      );
    } catch (err) {
      this.logger.warn(`Failed to write packing_activity_logs row: ${err?.message || err}`);
    }
  }

  /**
   * Read transaction-dated packing movement events (Nipple Completions & Safety Stock Shifts)
   * for the Packing Production Register and Single-Line Packing Activity & SOC Ledger.
   */
  /**
   * What an entry has already taken out of each store, net of its reversals.
   * The edit screen adds this back to the live balance: the balance already
   * excludes these pieces, so without it 50 → 53 cartons is wrongly checked
   * against the 4 cartons left instead of 4 + 50 = 54.
   */
  async findPostedConsumption(entryId: string, companyId: string, allowedDivisionIds?: string[]) {
    const entry = await this.entryRepo.findOne({ where: { id: entryId, companyId } });
    if (!entry || !entry.isActive) {
      throw new NotFoundException(`Production Entry with ID '${entryId}' not found`);
    }
    this.assertDivisionAccess(allowedDivisionIds, entry.divisionId, 'production entry');
    const nippleManagedByCompletion = await this.isNippleOwnedByCompletion(this.entryRepo.manager, entry);
    const rows: Array<Record<string, any>> = await this.entryRepo.manager.query(
      `SELECT sl.item_id AS "itemId", sl.warehouse_id AS "warehouseId", sl.reference_type AS "referenceType",
              i.item_code AS "itemCode", i.name AS "itemName",
              SUM(CASE WHEN sl.direction = 'OUT' THEN sl.quantity ELSE -sl.quantity END)::float AS quantity
         FROM stock_ledger sl
         LEFT JOIN items i ON i.id = sl.item_id
        WHERE sl.company_id = $1 AND sl.reference_id = $2
          AND sl.reference_type IN ($3, $4)
          AND sl.transaction_type IN ('PRODUCTION_CONSUMPTION', 'PRODUCTION_REVERSAL')
        GROUP BY 1, 2, 3, 4, 5`,
      [companyId, entryId, 'PRODUCTION_ENTRY', NIPPLE_COMPLETION_REFERENCE_TYPE],
    );
    // Reversals of the finished-good receipt are PRODUCTION_REVERSAL IN on the FG
    // item; only components the entry actually consumed have a positive net.
    const consumption = rows
      .map((r) => ({
        itemId: r.itemId,
        warehouseId: r.warehouseId,
        itemCode: r.itemCode,
        itemName: r.itemName,
        quantity: Math.round(Number(r.quantity || 0) * 10000) / 10000,
        // Nipples posted by "Complete Nipple" stay with that flow: an edit
        // neither re-checks nor re-posts them.
        managedByCompletion: r.referenceType === NIPPLE_COMPLETION_REFERENCE_TYPE
          || (nippleManagedByCompletion && isNippleComponentItem({ itemCode: r.itemCode, name: r.itemName })),
      }))
      .filter((r) => r.quantity > 1e-6);
    return { entryId, entryNumber: entry.entryNumber, nippleManagedByCompletion, consumption };
  }

  /**
   * Cartons / gross / pieces already packed against one customer SOC, per FG
   * item (keyed by item id and by item code). Replaces two 1,000-row downloads.
   * `excludeEntryId` leaves out the entry being edited, so its own cartons are
   * not counted twice.
   */
  async findPackingSocSummary(
    companyId: string,
    socNo: string,
    opts: { allowedDivisionIds?: string[]; excludeEntryId?: string } = {},
  ) {
    const soc = String(socNo || '').trim();
    if (!soc) return {};
    const bySoc = await this.findPackingSocSummaries(companyId, [soc], opts);
    return bySoc[soc] || {};
  }

  /**
   * The one implementation behind `findPackingSocSummary`, for one or many
   * SOCs in a single pair of queries. Sales Intelligence (Order Fulfillment,
   * Items & FG) calls this so it shows exactly what Daily Packing Entry shows.
   *
   * Rows: active hand-packing production entries ready for dispatch and opening-stock packing
   * rows in `stock_ledger` whose remarks / notes contain the SOC number (same
   * as `ILIKE '%SOC%'`). Result: SOC (as passed in) -> item id AND item code ->
   * packed cartons / gross / pieces.
   *
   * Hand-packing entries are saved with a batch-specific machine number
   * ("HAND-PACK-PKG-2026-0001-1796015245012", "HAND-PACK-NP-…"), so the filter
   * is a prefix match. An exact `machine_no = 'HAND-PACK'` only found old
   * entries and returned nothing for current SOCs (e.g. SOC-2026-05831).
   */
  async findPackingSocSummaries(
    companyId: string,
    socNos: string[],
    opts: { allowedDivisionIds?: string[]; excludeEntryId?: string } = {},
  ): Promise<Record<string, Record<string, { packedCartons: number; packedGross: number; packedPcs: number }>>> {
    const socs = Array.from(new Set((socNos || []).map((s) => String(s || '').trim().slice(0, 100)).filter(Boolean)));
    if (socs.length === 0) return {};
    const likes = socs.map((soc) => `%${soc.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
    const params: any[] = [companyId, likes];
    let scope = '';
    if (Array.isArray(opts.allowedDivisionIds)) {
      params.push(opts.allowedDivisionIds);
      scope = ` AND pe.division_id = ANY($${params.length}::uuid[])`;
    }
    let exclude = '';
    if (opts.excludeEntryId) {
      params.push(opts.excludeEntryId);
      exclude = ` AND pe.id <> $${params.length}::uuid`;
    }
    const entries: Array<Record<string, any>> = await this.entryRepo.manager.query(
      `SELECT pe.item_id AS "itemId", i.item_code AS "itemCode", pe.remarks, pe.packing_mode AS "packingMode", pe.actual_quantity::float AS pcs
         FROM production_entries pe
         LEFT JOIN items i ON i.id = pe.item_id
        WHERE pe.company_id = $1 AND pe.is_active = true AND pe.deleted_at IS NULL AND pe.machine_no ILIKE 'HAND-PACK%'
          AND pe.remarks ILIKE ANY($2::text[])${scope}${exclude}`,
      params,
    );
    const osParams: any[] = [companyId, likes];
    let osScope = '';
    if (Array.isArray(opts.allowedDivisionIds)) {
      osParams.push(opts.allowedDivisionIds);
      osScope = ` AND i.division_id = ANY($${osParams.length}::uuid[])`;
    }
    const openStock: Array<Record<string, any>> = await this.entryRepo.manager.query(
      `SELECT sl.item_id AS "itemId", i.item_code AS "itemCode", sl.notes AS remarks, sl.quantity::float AS pcs
         FROM stock_ledger sl
         LEFT JOIN items i ON i.id = sl.item_id
        WHERE sl.company_id = $1
          AND sl.reference_type IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')
          AND sl.notes ILIKE ANY($2::text[])${osScope}`,
      osParams,
    );
    const result: Record<string, Record<string, { packedCartons: number; packedGross: number; packedPcs: number }>> = {};
    const add = (soc: string, key: string | null | undefined, ctn: number, grs: number, pcs: number) => {
      if (!key) return;
      const stats = result[soc] || (result[soc] = {});
      const cur = stats[key] || (stats[key] = { packedCartons: 0, packedGross: 0, packedPcs: 0 });
      cur.packedCartons += ctn;
      cur.packedGross += grs;
      cur.packedPcs += pcs;
    };
    const lowerSocs = socs.map((soc) => [soc, normalizePackingSoc(soc)] as const);
    for (const row of [...entries.filter((entry) => !isOpenWithoutNipplePacking(entry)), ...openStock]) {
      const text = String(row.remarks || '');
      const assignedSoc = normalizePackingSoc(packingSoc(text));
      const pcs = Number(row.pcs || 0);
      const ctnMatch = text.match(/Cartons:\s*([\d.]+)/i) || text.match(/\[([\d.]+)\s*CTN/i);
      const grsMatch = text.match(/Gross:\s*([\d.]+)/i) || text.match(/\(([\d.]+)\s*Gross/i) || text.match(/([\d.]+)\s*GRS/i);
      const ctn = ctnMatch ? Number(ctnMatch[1]) : Math.round(pcs / 1440);
      const grs = grsMatch ? Number(grsMatch[1]) : Math.round(pcs / 144);
      for (const [soc, lowerSoc] of lowerSocs) {
        // Same match as ILIKE '%<soc>%'
        if (assignedSoc !== lowerSoc) continue;
        add(soc, row.itemId, ctn, grs, pcs);
        if (row.itemCode && row.itemCode !== row.itemId) add(soc, row.itemCode, ctn, grs, pcs);
      }
    }
    return result;
  }

  /**
   * Packing styles packed against one or many SOCs, per FG item (keyed by item id
   * and item code): the "Style:" of each Daily Packing Entry batch (MH Packing,
   * OEM Packing, Plain White Poly Bag, ...) with its cartons / gross / pieces.
   * Same rows as `findPackingSocSummaries` (active HAND-PACK% entries and
   * opening-stock packing rows whose remarks / notes name the SOC), so the
   * quantities add up to the packed figures shown everywhere else.
   * Used by Sales Delivery so dispatch staff see which packing to load.
   */
  async findPackingSocStyles(
    companyId: string,
    socNos: string[],
    opts: { allowedDivisionIds?: string[] } = {},
  ): Promise<Record<string, Record<string, PackingSocStyle[]>>> {
    const socs = Array.from(new Set((socNos || []).map((s) => String(s || '').trim().slice(0, 100)).filter(Boolean)));
    if (socs.length === 0) return {};
    const likes = socs.map((soc) => `%${soc.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
    const params: any[] = [companyId, likes];
    let scope = '';
    if (Array.isArray(opts.allowedDivisionIds)) {
      params.push(opts.allowedDivisionIds);
      scope = ` AND pe.division_id = ANY($${params.length}::uuid[])`;
    }
    const entries: Array<Record<string, any>> = await this.entryRepo.manager.query(
      `SELECT pe.item_id AS "itemId", i.item_code AS "itemCode", pe.remarks, pe.packing_mode AS "packingMode", pe.actual_quantity::float AS pcs
         FROM production_entries pe
         LEFT JOIN items i ON i.id = pe.item_id
        WHERE pe.company_id = $1 AND pe.is_active = true AND pe.deleted_at IS NULL AND pe.machine_no ILIKE 'HAND-PACK%'
          AND pe.remarks ILIKE ANY($2::text[])${scope}`,
      params,
    );
    const osParams: any[] = [companyId, likes];
    let osScope = '';
    if (Array.isArray(opts.allowedDivisionIds)) {
      osParams.push(opts.allowedDivisionIds);
      osScope = ` AND i.division_id = ANY($${osParams.length}::uuid[])`;
    }
    const openStock: Array<Record<string, any>> = await this.entryRepo.manager.query(
      `SELECT sl.item_id AS "itemId", i.item_code AS "itemCode", sl.notes AS remarks, sl.quantity::float AS pcs
         FROM stock_ledger sl
         LEFT JOIN items i ON i.id = sl.item_id
        WHERE sl.company_id = $1
          AND sl.reference_type IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')
          AND sl.notes ILIKE ANY($2::text[])${osScope}`,
      osParams,
    );
    const result: Record<string, Record<string, PackingSocStyle[]>> = {};
    const add = (soc: string, key: string | null | undefined, style: string, batchNo: string, ctn: number, grs: number, pcs: number) => {
      if (!key) return;
      const byItem = result[soc] || (result[soc] = {});
      const list = byItem[key] || (byItem[key] = []);
      let cur = list.find((x) => x.style.toLowerCase() === style.toLowerCase());
      if (!cur) {
        cur = { style, cartons: 0, gross: 0, pcs: 0, batchNos: [] };
        list.push(cur);
      }
      cur.cartons += ctn;
      cur.gross += grs;
      cur.pcs += pcs;
      if (batchNo && !cur.batchNos.includes(batchNo)) cur.batchNos.push(batchNo);
    };
    const lowerSocs = socs.map((soc) => [soc, normalizePackingSoc(soc)] as const);
    for (const row of [...entries.filter((entry) => !isOpenWithoutNipplePacking(entry)), ...openStock]) {
      const text = String(row.remarks || '');
      const assignedSoc = normalizePackingSoc(packingSoc(text));
      const pcs = Number(row.pcs || 0);
      const ctnMatch = text.match(/Cartons:\s*([\d.]+)/i) || text.match(/\[([\d.]+)\s*CTN/i);
      const grsMatch = text.match(/Gross:\s*([\d.]+)/i) || text.match(/\(([\d.]+)\s*Gross/i) || text.match(/([\d.]+)\s*GRS/i);
      const ctn = ctnMatch ? Number(ctnMatch[1]) : Math.round(pcs / 1440);
      const grs = grsMatch ? Number(grsMatch[1]) : Math.round(pcs / 144);
      const style = normalizePackingStyle(text.match(/Style:\s*([^|\]\n]+)/i)?.[1]) || 'Not recorded';
      const batchNo = (text.match(/Batch:\s*([^|\s\]]+)/i)?.[1] || '').trim();
      for (const [soc, lowerSoc] of lowerSocs) {
        if (assignedSoc !== lowerSoc) continue;
        add(soc, row.itemId, style, batchNo, ctn, grs, pcs);
        if (row.itemCode && row.itemCode !== row.itemId) add(soc, row.itemCode, style, batchNo, ctn, grs, pcs);
      }
    }
    for (const byItem of Object.values(result)) {
      for (const list of Object.values(byItem)) list.sort((a, b) => b.gross - a.gross);
    }
    return result;
  }

  async findPackingActivityLedger(
    companyId: string,
    limit = 500,
    opts: { allowedDivisionIds?: string[]; divisionId?: string; entryIds?: string[]; dateFrom?: string; dateTo?: string; packingSocNo?: string } = {},
  ) {
    const packingSocFilter = exactPackingSocPatterns(opts.packingSocNo);
    try {
      const safeLimit = Math.min(Math.max(Number(limit) || 500, 1), 2000);
      // Division isolation: an activity belongs to the division of the batch it
      // was recorded on (or the batch it was split from).
      const params: any[] = packingSocFilter ? [companyId, packingSocFilter.number, packingSocFilter.tag] : [companyId, safeLimit];
      const where: string[] = ['pal.company_id = $1'];
      if (packingSocFilter) {
        where.push(`(pal.soc_no ~* $2 OR pal.from_soc ~* $2
          OR (NULLIF(BTRIM(pal.soc_no), '') IS NULL AND COALESCE(pe.remarks, src.remarks) ~* $3))`);
      }
      const divisionExpr = 'COALESCE(pe.division_id, src.division_id)';
      if (Array.isArray(opts.allowedDivisionIds)) {
        params.push(opts.allowedDivisionIds);
        where.push(`${divisionExpr} = ANY($${params.length}::uuid[])`);
      }
      if (opts.divisionId) {
        params.push(opts.divisionId);
        where.push(`${divisionExpr} = $${params.length}::uuid`);
      }
      if (opts.entryIds?.length) {
        params.push(opts.entryIds);
        where.push(`(pal.production_entry_id = ANY($${params.length}::uuid[]) OR pal.source_entry_id = ANY($${params.length}::uuid[]))`);
      }
      if (opts.dateFrom) {
        params.push(opts.dateFrom);
        where.push(`pal.activity_date >= $${params.length}::date`);
      }
      if (opts.dateTo) {
        params.push(opts.dateTo);
        where.push(`pal.activity_date <= $${params.length}::date`);
      }
      const rows = await this.entryRepo.manager.query(
        `SELECT
           pal.id,
           pal.production_entry_id AS "productionEntryId",
           pal.source_entry_id AS "sourceEntryId",
           pal.entry_number AS "entryNumber",
           pal.batch_no AS "batchNo",
           pal.activity_type AS "activityType",
           TO_CHAR(pal.activity_date, 'YYYY-MM-DD') AS "activityDate",
           TO_CHAR(pal.original_packed_date, 'YYYY-MM-DD') AS "originalPackedDate",
           pal.item_id AS "itemId",
           COALESCE(pal.item_code, i.item_code) AS "itemCode",
           COALESCE(pal.item_name, i.name) AS "itemName",
           pal.from_customer AS "fromCustomer",
           pal.from_soc AS "fromSoc",
           pal.customer_name AS "customerName",
           pal.soc_no AS "socNo",
           pal.cartons::float AS cartons,
           pal.gross::float AS gross,
           pal.pcs::float AS pcs,
           pal.nipple_item_code AS "nippleItemCode",
           pal.status,
           pal.notes,
           pal.created_at AS "createdAt"
         FROM public.packing_activity_logs pal
         LEFT JOIN public.items i ON i.id = pal.item_id
         LEFT JOIN public.production_entries pe ON pe.id = pal.production_entry_id
         LEFT JOIN public.production_entries src ON src.id = pal.source_entry_id
         WHERE ${where.join(' AND ')}
         ORDER BY pal.activity_date DESC, pal.created_at DESC
         ${packingSocFilter ? '' : 'LIMIT $2'}`,
        params,
      );
      return rows;
    } catch (err) {
      if (packingSocFilter) throw err;
      this.logger.warn(`packing_activity_logs query skipped: ${err?.message || err}`);
      return [];
    }
  }
}

/**
 * Standalone TypeORM helper for extracting de-duplicated operator daily summary.
 */
export interface PackingSocStyle {
  style: string;
  cartons: number;
  gross: number;
  pcs: number;
  batchNos: string[];
}

export async function getOperatorDailySummary(
  dataSource: DataSource,
  companyId: string,
  entryDate: string,
) {
  const operatorWiseTotals = await dataSource
    .createQueryBuilder()
    .select([
      'pe.operator_name AS "operatorName"',
      'COUNT(DISTINCT pe.machine_no)::int AS "machinesCount"',
      'COUNT(pe.id)::int AS "entriesCount"',
      'SUM(COALESCE(pe.actual_quantity, 0))::float AS "totalActualQty"',
      'MAX(COALESCE(pe.overtime_hours, 0))::float AS "operatorOvertime"',
    ])
    .from(ProductionEntry, 'pe')
    .where('pe.company_id = :companyId', { companyId })
    .andWhere('pe.entry_date = :entryDate', { entryDate })
    .groupBy('pe.operator_name')
    .orderBy('"operatorOvertime"', 'DESC')
    .getRawMany();

  const uniqueActiveOperators = operatorWiseTotals.length;
  const trueTotalOvertime = Math.round(
    operatorWiseTotals.reduce((sum, op) => sum + Number(op.operatorOvertime || 0), 0) * 10,
  ) / 10;
  const avgOtPerOperator = uniqueActiveOperators > 0
    ? Math.round((trueTotalOvertime / uniqueActiveOperators) * 10) / 10
    : 0;

  return {
    uniqueActiveOperators,
    totalOvertimeHours: trueTotalOvertime,
    avgOtPerOperator,
    operatorBreakdown: operatorWiseTotals,
  };
}

