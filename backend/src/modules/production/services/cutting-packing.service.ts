import {
  BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource, EntityManager, SelectQueryBuilder } from 'typeorm';
import { applyDivisionScopeFilter, assertDivisionInScope } from '../../../common/division-scope.util';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { populateAuditNames } from '../../organization/helpers/audit-names';
import { CuttingPackingQueryDto, SaveCuttingPackingDto } from '../dto/cutting-packing.dto';
import { ProductionEntry, ProductionEntryItem, ProductionEntryItemKind } from '../entities';
import { CuttingPackingEntry } from '../entities/cutting-packing-entry.entity';
import { CUT_TO_LENGTH_TAG } from './cut-to-length.util';
import { COUNT_UOMS, LENGTH_UOMS, loadOpenOrderLines } from './cutting-packing-orders.util';
import { ensureCuttingPackingSchema } from './cutting-packing.schema';

const CCD_DIVISION_CODES = ['DIV-002-CCD', 'DIV-CCD'];
const DEFAULT_STATION = 'CUT-01';
/** INPUT (consumed) lines of a daily entry start here, as in ProductionEntryService. */
const FIRST_INPUT_LINE = 1010;
const MAX_ATTEMPTS = 3;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (v: number, dp: number) => Math.round((v + Number.EPSILON) * 10 ** dp) / 10 ** dp;
const r4 = (v: number) => round(v, 4);
const show = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });
const todayPkt = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
/** Noon in Pakistan, the business timestamp every production posting uses. */
const postingDate = (day: string) => new Date(`${day}T12:00:00+05:00`);
const distinct = (values: string[]) => [...new Map(values.map((v) => v.trim()).filter(Boolean)
  .map((v) => [v.toLowerCase(), v])).values()];

/** Net metres, KG and scrap of a cut. The only place these are calculated on the server. */
export function calculateCut(input: { inputMetres: number; outputPcs: number; cutLengthMm: number; weightPerMetre: number }) {
  const netMetres = r4((input.outputPcs * input.cutLengthMm) / 1000);
  const scrapMetres = r4(input.inputMetres - netMetres);
  return {
    netMetres,
    scrapMetres,
    netWeightKg: r4(netMetres * input.weightPerMetre),
    scrapWeightKg: r4(scrapMetres * input.weightPerMetre),
  };
}

interface Context { divisionId: string; divisionCode: string; divisionName: string; departmentId: string; departmentCode: string; departmentName: string; sectionId: string }
interface Actor { companyId: string; userId?: string; allowedDivisionIds?: string[] }

@Injectable()
export class CuttingPackingService implements OnModuleInit {
  private readonly logger = new Logger(CuttingPackingService.name);
  private schemaReady: Promise<void> | null = null;

  constructor(
    private readonly dataSource: DataSource,
    private readonly stockLedgerService: StockLedgerService,
    private readonly inventoryBalanceService: InventoryBalanceService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureReady();
    } catch {
      // Logged in ensureReady; the first request retries.
    }
  }

  private ensureReady(): Promise<void> {
    if (!this.schemaReady) {
      this.schemaReady = ensureCuttingPackingSchema(this.dataSource).catch((err) => {
        this.schemaReady = null;
        this.logger.error(`Cutting & Packing table could not be verified: ${err}`);
        throw new ServiceUnavailableException('Cutting & Packing is not ready yet. Please try again in a moment.');
      });
    }
    return this.schemaReady;
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  /** The one division and department this module works for, inside the caller's scope. */
  private async context(actor: Actor, runner: { query: EntityManager['query'] } = this.dataSource): Promise<Context> {
    const [row] = await runner.query(
      `SELECT d.id AS "divisionId", d.division_code AS "divisionCode", d.name AS "divisionName",
              dep.id AS "departmentId", dep.department_code AS "departmentCode", dep.name AS "departmentName",
              COALESCE(dep.section_id, (SELECT s.id FROM sections s WHERE s.division_id = d.id ORDER BY s.created_at LIMIT 1)) AS "sectionId"
         FROM divisions d
         JOIN departments dep ON dep.division_id = d.id AND dep.is_active = true AND dep.name ILIKE 'cutting%pack%'
        WHERE d.company_id = $1 AND d.division_code = ANY($2)
        ORDER BY dep.created_at LIMIT 1`,
      [actor.companyId, CCD_DIVISION_CODES],
    );
    if (!row?.sectionId) {
      throw new BadRequestException('Set up a "Cutting & Packing" department in the Control Cable Division first.');
    }
    assertDivisionInScope(row.divisionId, actor.allowedDivisionIds, 'You do not have access to the Control Cable Division.');
    return row;
  }

  /** Everything the entry sheet needs, with live on-hand per store. */
  async formData(actor: Actor) {
    await this.ensureReady();
    const ctx = await this.context(actor);
    const [warehouses, items, balances, shifts, operators, stations, orderLines] = await Promise.all([
      this.dataSource.query(
        `SELECT id, name, warehouse_code AS code FROM warehouses
          WHERE company_id = $1 AND division_id = $2 AND warehouse_type = 'FINISHED_GOODS' AND status = 'ACTIVE' AND is_active = true
          ORDER BY warehouse_code`,
        [actor.companyId, ctx.divisionId],
      ),
      this.dataSource.query(
        `SELECT i.id, i.name, i.item_code AS code, UPPER(TRIM(u.code)) AS uom,
                i.weight_per_piece::float AS "weightPerPiece",
                i.finished_weight_per_meter::float AS "finishedWeightPerMetre",
                i.weight_per_meter::float AS "weightPerMetre"
           FROM items i JOIN uoms u ON u.id = i.base_uom_id
          WHERE i.company_id = $1 AND i.division_id = $2 AND i.item_type = 'FINISHED_GOOD'
            AND i.status = 'ACTIVE' AND i.is_active = true AND UPPER(TRIM(u.code)) = ANY($3)
          ORDER BY i.item_code`,
        [actor.companyId, ctx.divisionId, [...LENGTH_UOMS, ...COUNT_UOMS]],
      ),
      this.dataSource.query(
        `SELECT b.item_id AS "itemId", b.warehouse_id AS "warehouseId", SUM(b.on_hand)::float AS "onHand"
           FROM inventory_balances b
           JOIN items i ON i.id = b.item_id AND i.division_id = $2 AND i.item_type = 'FINISHED_GOOD'
           JOIN warehouses w ON w.id = b.warehouse_id AND w.division_id = $2 AND w.warehouse_type = 'FINISHED_GOODS'
          WHERE b.company_id = $1 AND b.status = 'ACTIVE'
          GROUP BY b.item_id, b.warehouse_id`,
        [actor.companyId, ctx.divisionId],
      ),
      this.dataSource.query(
        `SELECT id, TRIM(REGEXP_REPLACE(name, '\\s+', ' ', 'g')) AS name, TRIM(REGEXP_REPLACE(shift_code, '\\s+', ' ', 'g')) AS code,
                planned_hours::float AS "plannedHours"
           FROM shifts WHERE company_id = $1 AND status = 'ACTIVE' AND is_active = true ORDER BY shift_code`,
        [actor.companyId],
      ),
      this.dataSource.query(
        `SELECT TRIM(CONCAT_WS(' ', e.first_name, e.last_name)) AS name, e.employee_code AS code
           FROM hr_employees e JOIN departments dep ON dep.id = e.department_id
          WHERE e.company_id = $1 AND dep.division_id = $2 AND e.is_active = true AND e.status = 'ACTIVE'
          ORDER BY (e.department_id = $3) DESC, 1`,
        [actor.companyId, ctx.divisionId, ctx.departmentId],
      ),
      this.dataSource.query(
        `SELECT machine_code AS station FROM machines WHERE company_id = $1 AND department_id = $2 AND is_active = true
         UNION SELECT station_no FROM ccd_cutting_packing_entries WHERE company_id = $1 AND deleted_at IS NULL
         ORDER BY 1`,
        [actor.companyId, ctx.departmentId],
      ),
      loadOpenOrderLines(this.dataSource, actor.companyId, ctx.divisionId),
    ]);
    const stock = new Map<string, Record<string, number>>();
    for (const b of balances) stock.set(b.itemId, { ...stock.get(b.itemId), [b.warehouseId]: b.onHand });
    const withStock = items.map((i: any) => ({ ...i, stock: stock.get(i.id) ?? {} }));
    return {
      division: { id: ctx.divisionId, code: ctx.divisionCode, name: ctx.divisionName },
      department: { id: ctx.departmentId, code: ctx.departmentCode, name: ctx.departmentName },
      warehouses,
      coils: withStock.filter((i: any) => LENGTH_UOMS.includes(i.uom)),
      cutItems: withStock.filter((i: any) => COUNT_UOMS.includes(i.uom)),
      shifts,
      operators,
      stations: distinct([DEFAULT_STATION, ...stations.map((s: any) => String(s.station))]),
      orderLines,
      today: todayPkt(),
    };
  }

  private filtered(actor: Actor, query: CuttingPackingQueryDto): SelectQueryBuilder<CuttingPackingEntry> {
    const qb = this.dataSource.getRepository(CuttingPackingEntry).createQueryBuilder('c')
      .leftJoin('c.inputItem', 'coil').leftJoin('c.outputItem', 'piece')
      .where('c.companyId = :companyId', { companyId: actor.companyId })
      .andWhere('c.isActive = true');
    applyDivisionScopeFilter(qb, 'c.divisionId', actor.allowedDivisionIds);
    if (query.dateFrom) qb.andWhere('c.entryDate >= :dateFrom', { dateFrom: query.dateFrom });
    if (query.dateTo) qb.andWhere('c.entryDate <= :dateTo', { dateTo: query.dateTo });
    if (query.shiftId) qb.andWhere('c.shiftId = :shiftId', { shiftId: query.shiftId });
    if (query.inputItemId) qb.andWhere('c.inputItemId = :inputItemId', { inputItemId: query.inputItemId });
    if (query.outputItemId) qb.andWhere('c.outputItemId = :outputItemId', { outputItemId: query.outputItemId });
    if (query.search) {
      qb.andWhere(
        `(c.entryNumber ILIKE :search OR c.operatorName ILIKE :search OR c.stationNo ILIKE :search OR c.remarks ILIKE :search
          OR coil.name ILIKE :search OR coil.itemCode ILIKE :search OR piece.name ILIKE :search OR piece.itemCode ILIKE :search)`,
        { search: `%${query.search.replace(/[\\%_]/g, '\\$&')}%` },
      );
    }
    return qb;
  }

  async findAll(actor: Actor, query: CuttingPackingQueryDto) {
    await this.ensureReady();
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [[rows, total], summary] = await Promise.all([
      this.filtered(actor, query)
        .addSelect(['coil.id', 'coil.name', 'coil.itemCode', 'piece.id', 'piece.name', 'piece.itemCode'])
        .leftJoin('c.shift', 'shift').addSelect(['shift.id', 'shift.name', 'shift.shiftCode'])
        .leftJoin('c.warehouse', 'store').addSelect(['store.id', 'store.name', 'store.warehouseCode'])
        .leftJoin('c.productionEntry', 'daily').addSelect(['daily.id', 'daily.entryNumber'])
        .orderBy('c.entryDate', 'DESC').addOrderBy('c.entryNumber', 'DESC')
        .skip((page - 1) * limit).take(limit)
        .getManyAndCount(),
      this.filtered(actor, query).select([
        'COUNT(*)::int AS "entries"',
        'COALESCE(SUM(c.input_metres), 0)::float AS "inputMetres"',
        'COALESCE(SUM(c.output_pcs), 0)::float AS "outputPcs"',
        'COALESCE(SUM(c.net_metres), 0)::float AS "netMetres"',
        'COALESCE(SUM(c.net_weight_kg), 0)::float AS "netWeightKg"',
        'COALESCE(SUM(c.scrap_metres), 0)::float AS "scrapMetres"',
        'COALESCE(SUM(c.scrap_weight_kg), 0)::float AS "scrapWeightKg"',
      ]).getRawOne(),
    ]);
    await populateAuditNames(this.dataSource, rows);
    return { data: rows.map((row) => this.present(row)), total, page, limit, summary };
  }

  private present(c: CuttingPackingEntry) {
    const ref = (o: any, code: string) => (o ? { id: o.id, name: String(o.name ?? '').replace(/\s+/g, ' ').trim(), code: String(o[code] ?? '').replace(/\s+/g, ' ').trim() } : null);
    return {
      id: c.id,
      entryNumber: c.entryNumber,
      entryDate: c.entryDate,
      shiftId: c.shiftId,
      shift: ref(c.shift, 'shiftCode'),
      stationNo: c.stationNo,
      operatorName: c.operatorName,
      warehouseId: c.warehouseId,
      warehouse: ref(c.warehouse, 'warehouseCode'),
      inputItemId: c.inputItemId,
      inputItem: ref(c.inputItem, 'itemCode'),
      inputMetres: num(c.inputMetres),
      outputItemId: c.outputItemId,
      outputItem: ref(c.outputItem, 'itemCode'),
      cutLengthMm: num(c.cutLengthMm),
      outputPcs: num(c.outputPcs),
      targetPcs: num(c.targetPcs),
      netMetres: num(c.netMetres),
      weightPerMetre: num(c.weightPerMetre),
      netWeightKg: num(c.netWeightKg),
      scrapMetres: num(c.scrapMetres),
      scrapWeightKg: num(c.scrapWeightKg),
      runningHours: num(c.runningHours),
      overtimeHours: num(c.overtimeHours),
      remarks: c.remarks,
      customerId: c.customerId,
      salesOrderId: c.salesOrderId,
      salesOrderItemId: c.salesOrderItemId,
      dailyEntryId: c.productionEntryId,
      dailyEntryNumber: c.productionEntry?.entryNumber ?? null,
      createdByName: (c as any).createdByName ?? null,
      updatedAt: c.updatedAt,
    };
  }

  // ── Writes ───────────────────────────────────────────────────────────────

  create(actor: Actor, dto: SaveCuttingPackingDto) {
    return this.write(actor, async (m) => {
      const ctx = await this.context(actor, m);
      const values = await this.validate(m, actor, ctx, dto);
      const repo = m.getRepository(CuttingPackingEntry);
      const daily = await this.dailyRow(m, actor, ctx, values);
      const saved = await repo.save(repo.create({
        ...values,
        companyId: actor.companyId,
        divisionId: ctx.divisionId,
        sectionId: ctx.sectionId,
        departmentId: ctx.departmentId,
        entryNumber: await this.nextNumber(m, 'ccd_cutting_packing_entries', 'CCP', actor.companyId, values.entryDate),
        productionEntryId: daily,
        createdBy: actor.userId ?? null,
        updatedBy: actor.userId ?? null,
      } as Partial<CuttingPackingEntry>));
      await this.post(m, saved, actor.userId);
      await this.syncDaily(m, daily, actor.userId);
      return { id: saved.id, entryNumber: saved.entryNumber };
    });
  }

  update(actor: Actor, id: string, dto: SaveCuttingPackingDto) {
    return this.write(actor, async (m) => {
      const ctx = await this.context(actor, m);
      const current = await this.load(m, actor, id);
      const values = await this.validate(m, actor, ctx, dto, current);
      const previousDaily = current.productionEntryId;
      const before = { ...current } as CuttingPackingEntry;
      const daily = await this.dailyRow(m, actor, ctx, values);
      const after = await m.getRepository(CuttingPackingEntry).save(
        Object.assign(current, values, { productionEntryId: daily, updatedBy: actor.userId ?? null }),
      );
      const restock = previousDaily !== daily || before.warehouseId !== after.warehouseId || before.entryDate !== after.entryDate
        || before.inputItemId !== after.inputItemId || before.outputItemId !== after.outputItemId
        || num(before.inputMetres) !== num(after.inputMetres) || num(before.outputPcs) !== num(after.outputPcs);
      if (restock) await this.post(m, after, actor.userId, before);
      await this.syncDaily(m, daily, actor.userId);
      if (previousDaily && previousDaily !== daily) await this.syncDaily(m, previousDaily, actor.userId);
      return { id: after.id, entryNumber: after.entryNumber };
    });
  }

  remove(actor: Actor, id: string) {
    return this.write(actor, async (m) => {
      const current = await this.load(m, actor, id);
      await this.move(m, current, 'COIL', 'IN', actor.userId, 'deleted');
      await this.move(m, current, 'PIECES', 'OUT', actor.userId, 'deleted');
      await m.getRepository(CuttingPackingEntry).save(Object.assign(current, {
        isActive: false, deletedAt: new Date(), deletedBy: actor.userId ?? null, updatedBy: actor.userId ?? null,
      }));
      if (current.productionEntryId) await this.syncDaily(m, current.productionEntryId, actor.userId);
      return { id: current.id, entryNumber: current.entryNumber };
    });
  }

  /**
   * One transaction per write, one write at a time per company: numbering and the daily roll-up read
   * the other cuts of the day. Retried when another module took the same daily entry number.
   */
  private async write<T>(actor: Actor, work: (m: EntityManager) => Promise<T>): Promise<T> {
    await this.ensureReady();
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.dataSource.transaction(async (m) => {
          await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`ccd-cutting-packing:${actor.companyId}`]);
          return work(m);
        });
      } catch (err: any) {
        const code = err?.driverError?.code ?? err?.code;
        if (attempt < MAX_ATTEMPTS && ['23505', '40P01', '40001'].includes(code)) continue;
        if (code === '23505') {
          throw new ConflictException('This run clashes with another Daily Production Entry. Refresh and try again.');
        }
        throw err;
      }
    }
  }

  private async load(m: EntityManager, actor: Actor, id: string): Promise<CuttingPackingEntry> {
    const entry = await m.getRepository(CuttingPackingEntry).findOne({ where: { id, companyId: actor.companyId, isActive: true } });
    if (!entry) throw new NotFoundException('Cutting & Packing entry not found.');
    assertDivisionInScope(entry.divisionId, actor.allowedDivisionIds);
    return entry;
  }

  /** Checks every reference and returns the row to store, with all figures recalculated. */
  private async validate(m: EntityManager, actor: Actor, ctx: Context, dto: SaveCuttingPackingDto, current?: CuttingPackingEntry) {
    const day = new Date(`${dto.entryDate}T00:00:00Z`);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== dto.entryDate) throw new BadRequestException('Enter a valid date.');
    if (dto.entryDate > todayPkt()) throw new BadRequestException('The date cannot be in the future.');
    if (num(dto.overtimeHours) > dto.runningHours) {
      throw new BadRequestException('Overtime is part of the running hours, so it cannot be more than them.');
    }

    const [shift] = await m.query('SELECT id FROM shifts WHERE id = $1 AND company_id = $2', [dto.shiftId, actor.companyId]);
    if (!shift) throw new BadRequestException('Select a valid shift.');

    const [store] = await m.query(
      `SELECT id FROM warehouses WHERE id = $1 AND company_id = $2 AND division_id = $3 AND warehouse_type = 'FINISHED_GOODS'
          AND (id = $4::uuid OR (status = 'ACTIVE' AND is_active = true))`,
      [dto.warehouseId, actor.companyId, ctx.divisionId, current?.warehouseId ?? null],
    );
    if (!store) throw new BadRequestException('Select an active Control Cable Finished Goods store.');

    const inputUomId = await this.finishedItem(m, actor, ctx, dto.inputItemId, LENGTH_UOMS, current?.inputItemId,
      'Select an active Control Cable finished coil measured in metres.');
    const outputUomId = await this.finishedItem(m, actor, ctx, dto.outputItemId, COUNT_UOMS, current?.outputItemId,
      'Select an active Control Cable cut-length item measured in pieces.');

    const figures = calculateCut(dto);
    if (figures.scrapMetres < 0) {
      throw new BadRequestException(
        `${show(dto.outputPcs)} pieces of ${show(dto.cutLengthMm)} mm need ${show(figures.netMetres)} M, but only ${show(dto.inputMetres)} M of coil is entered.`,
      );
    }

    const stationNo = dto.stationNo.replace(/\s+/g, ' ').toUpperCase();
    const machines = await m.query(
      'SELECT id, department_id AS "departmentId" FROM machines WHERE company_id = $1 AND UPPER(TRIM(machine_code)) = $2 AND is_active = true',
      [actor.companyId, stationNo],
    );
    const machine = machines.find((x: any) => x.departmentId === ctx.departmentId);
    if (machines.length && !machine) {
      throw new BadRequestException(`${stationNo} is a machine of another department. Enter a Cutting & Packing station.`);
    }

    return {
      entryDate: dto.entryDate,
      shiftId: dto.shiftId,
      machineId: (machine?.id ?? null) as string | null,
      stationNo,
      operatorName: distinct(dto.operatorName.split('/')).join('/'),
      warehouseId: dto.warehouseId,
      inputItemId: dto.inputItemId,
      inputUomId,
      inputMetres: dto.inputMetres,
      outputItemId: dto.outputItemId,
      outputUomId,
      cutLengthMm: dto.cutLengthMm,
      outputPcs: dto.outputPcs,
      targetPcs: num(dto.targetPcs),
      weightPerMetre: dto.weightPerMetre,
      ...figures,
      runningHours: dto.runningHours,
      overtimeHours: num(dto.overtimeHours),
      remarks: dto.remarks || null,
      ...await this.orderLink(m, actor, ctx, dto, figures.netMetres, current),
    };
  }

  /** The customer order a cut is made for. It must be open, ask for this item and still need this much. */
  private async orderLink(
    m: EntityManager, actor: Actor, ctx: Context, dto: SaveCuttingPackingDto, netMetres: number, current?: CuttingPackingEntry,
  ): Promise<Pick<CuttingPackingEntry, 'customerId' | 'salesOrderId' | 'salesOrderItemId'>> {
    const pick = ({ customerId, salesOrderId, salesOrderItemId }: Partial<Pick<CuttingPackingEntry, 'customerId' | 'salesOrderId' | 'salesOrderItemId'>>) => (
      { customerId: customerId ?? null, salesOrderId: salesOrderId ?? null, salesOrderItemId: salesOrderItemId ?? null });
    const sent = pick(dto);
    const link = Object.values(sent).some(Boolean) ? sent : pick(current ?? {});
    if (!Object.values(link).some(Boolean)) return link;
    if (!link.customerId || !link.salesOrderId || !link.salesOrderItemId) {
      throw new BadRequestException('Select the customer, the sales order and its item.');
    }
    // An edit that asks no more of the same order is a correction. It stays possible after the order was closed.
    if (current?.salesOrderItemId === link.salesOrderItemId && current.salesOrderId === link.salesOrderId && current.customerId === link.customerId
      && current.inputItemId === dto.inputItemId && current.outputItemId === dto.outputItemId
      && netMetres <= num(current.netMetres) && dto.outputPcs <= num(current.outputPcs)) return link;

    const [line] = await loadOpenOrderLines(m, actor.companyId, ctx.divisionId, { orderItemId: link.salesOrderItemId, exceptCutId: current?.id });
    if (!line || line.orderId !== link.salesOrderId || line.customerId !== link.customerId) {
      throw new BadRequestException('This sales order item is not open for that customer. Refresh and select an open one.');
    }
    const name = `${line.name} [${line.code}]`;
    if (line.itemId !== (line.kind === 'COIL' ? dto.inputItemId : dto.outputItemId)) {
      throw new BadRequestException(line.kind === 'COIL'
        ? `${line.orderNumber} orders ${name}. Cut it from that coil.`
        : `${line.orderNumber} orders ${name}. Select it as the cut-length item.`);
    }
    const quantity = line.unit === 'M' ? netMetres : dto.outputPcs;
    if (quantity > line.remaining + 0.00005) {
      throw new BadRequestException(
        `${line.orderNumber} still needs ${show(line.remaining)} ${line.unit} of ${name}, but this cut makes ${show(quantity)} ${line.unit}.`,
      );
    }
    return link;
  }

  /** The base unit id of a Control Cable finished item. An item already on the entry may be inactive by now. */
  private async finishedItem(
    m: EntityManager, actor: Actor, ctx: Context, id: string, uoms: string[], currentId: string | undefined, message: string,
  ): Promise<string> {
    const [item] = await m.query(
      `SELECT i.base_uom_id AS "uomId" FROM items i JOIN uoms u ON u.id = i.base_uom_id
        WHERE i.id = $1 AND i.company_id = $2 AND i.division_id = $3 AND i.item_type = 'FINISHED_GOOD'
          AND UPPER(TRIM(u.code)) = ANY($4) AND (i.id = $5::uuid OR (i.status = 'ACTIVE' AND i.is_active = true))`,
      [id, actor.companyId, ctx.divisionId, uoms, currentId ?? null],
    );
    if (!item) throw new BadRequestException(message);
    return item.uomId;
  }

  /** Next `PREFIX-YYYY-NNNNN`. Both tables are unique per company and number, so a race is retried, never doubled. */
  private async nextNumber(
    m: EntityManager, table: 'ccd_cutting_packing_entries' | 'production_entries', prefix: 'CCP' | 'PE', companyId: string, day: string,
  ): Promise<string> {
    const year = day.slice(0, 4);
    const [row] = await m.query(
      `SELECT COALESCE(MAX(SUBSTRING(entry_number FROM '[0-9]+$')::int), 0) AS last FROM ${table} WHERE company_id = $1 AND entry_number ~ $2`,
      [companyId, `^${prefix}-${year}-[0-9]{1,9}$`],
    );
    return `${prefix}-${year}-${String(num(row?.last) + 1).padStart(5, '0')}`;
  }

  // ── Stock ────────────────────────────────────────────────────────────────

  /** Coil out, pieces in. On an edit the previous movement is reversed, coil first, so only the difference must be in stock. */
  private async post(m: EntityManager, c: CuttingPackingEntry, userId?: string, before?: CuttingPackingEntry): Promise<void> {
    if (before) await this.move(m, before, 'COIL', 'IN', userId, 'edited');
    await this.move(m, c, 'COIL', 'OUT', userId);
    await this.move(m, c, 'PIECES', 'IN', userId);
    if (before) await this.move(m, before, 'PIECES', 'OUT', userId, 'edited');
  }

  /** One balance change with its ledger row. `reversal` says why an earlier movement is undone. */
  private async move(
    m: EntityManager, c: CuttingPackingEntry, side: 'COIL' | 'PIECES', direction: 'IN' | 'OUT', userId?: string, reversal?: 'edited' | 'deleted',
  ): Promise<void> {
    const coil = side === 'COIL';
    const itemId = coil ? c.inputItemId : c.outputItemId;
    const uomId = coil ? c.inputUomId : c.outputUomId;
    const quantity = num(coil ? c.inputMetres : c.outputPcs);

    // The balance row is locked and moved first, then checked, so two runs can never share the same stock.
    await this.inventoryBalanceService.updateBalance(c.companyId, itemId, c.warehouseId, null, null, uomId, quantity, direction, m, true);
    if (direction === 'OUT') await this.assertNotNegative(m, c, itemId, quantity, coil, reversal);

    const family = coil ? 'PRODUCTION_CONSUMPTION' : 'PRODUCTION_RECEIPT';
    const breakdown = coil
      ? `${show(quantity)} M coil used: ${show(num(c.netMetres))} M cut + ${show(num(c.scrapMetres))} M scrap`
      : `${show(quantity)} PCS of ${show(num(c.cutLengthMm))} mm = ${show(num(c.netMetres))} M, ${show(num(c.netWeightKg))} KG`;
    await this.stockLedgerService.create({
      companyId: c.companyId,
      // The reversal note prefix is parsed by stock-movement.classifier.ts.
      transactionType: reversal ? 'PRODUCTION_REVERSAL' : family,
      transactionDate: postingDate(c.entryDate),
      itemId,
      warehouseId: c.warehouseId,
      quantity,
      uomId,
      direction,
      referenceType: 'PRODUCTION_ENTRY',
      referenceId: c.productionEntryId ?? undefined,
      referenceNumber: c.entryNumber,
      notes: reversal
        ? `Reversal of ${family} for ${c.entryNumber} (Cutting & Packing entry ${reversal})`
        : `CCD Cutting & Packing ${c.entryNumber}: ${breakdown}`,
      createdBy: userId,
      divisionId: c.divisionId,
      sectionId: c.sectionId,
      departmentId: c.departmentId,
    }, m);
  }

  private async assertNotNegative(
    m: EntityManager, c: CuttingPackingEntry, itemId: string, quantity: number, coil: boolean, reversal?: string,
  ): Promise<void> {
    const [row] = await m.query(
      `SELECT i.name, i.item_code AS code,
              (SELECT COALESCE(SUM(b.on_hand), 0)::float FROM inventory_balances b
                WHERE b.company_id = $1 AND b.item_id = i.id AND b.warehouse_id = $3 AND b.status = 'ACTIVE') AS "onHand"
         FROM items i WHERE i.id = $2`,
      [c.companyId, itemId, c.warehouseId],
    );
    const left = num(row?.onHand);
    if (left >= -0.00005) return;
    const unit = coil ? 'M' : 'PCS';
    const name = `${row?.name} [${row?.code}]`;
    throw new BadRequestException(reversal
      ? `${name} is short by ${show(-left)} ${unit} for this change. Cut pieces from ${c.entryNumber} have already left the store.`
      : `Not enough stock of ${name}. Available ${show(Math.max(0, r4(left + quantity)))} ${unit}, needed ${show(quantity)} ${unit}.`);
  }

  // ── Daily Production Entry ───────────────────────────────────────────────

  /** The daily entry for this date, shift, station and cut item. Created empty when there is none; syncDaily fills it. */
  private async dailyRow(
    m: EntityManager, actor: Actor, ctx: Context,
    v: { entryDate: string; shiftId: string; stationNo: string; machineId: string | null; operatorName: string; outputItemId: string; outputUomId: string; warehouseId: string },
  ): Promise<string> {
    const rows = await m.query(
      `SELECT id, entry_number AS "entryNumber", is_active AS "isActive", starts_with(COALESCE(remarks, ''), $7) AS "ours"
         FROM production_entries
        WHERE company_id = $1 AND department_id = $2 AND entry_date = $3 AND shift_id = $4 AND machine_no = $5 AND item_id = $6
          AND deleted_at IS NULL
        ORDER BY is_active DESC, created_at LIMIT 20 FOR UPDATE`,
      [actor.companyId, ctx.departmentId, v.entryDate, v.shiftId, v.stationNo, v.outputItemId, CUT_TO_LENGTH_TAG],
    );
    const manual = rows.find((r: any) => r.isActive && !r.ours);
    if (manual) {
      throw new ConflictException(
        `${manual.entryNumber} already records this item for the same date, shift and station. Delete that Daily Production Entry first, or use another station.`,
      );
    }
    const own = rows.find((r: any) => r.ours);
    if (own) return own.id;

    const repo = m.getRepository(ProductionEntry);
    const created = await repo.save(repo.create({
      companyId: actor.companyId,
      entryNumber: await this.nextNumber(m, 'production_entries', 'PE', actor.companyId, v.entryDate),
      divisionId: ctx.divisionId,
      sectionId: ctx.sectionId,
      departmentId: ctx.departmentId,
      entryDate: v.entryDate,
      shiftId: v.shiftId,
      machineId: v.machineId,
      machineNo: v.stationNo,
      operatorName: v.operatorName,
      itemId: v.outputItemId,
      uomId: v.outputUomId,
      targetQuantity: 0,
      warehouseId: v.warehouseId,
      rawMaterialWarehouseId: v.warehouseId,
      remarks: CUT_TO_LENGTH_TAG,
      createdBy: actor.userId ?? null,
      updatedBy: actor.userId ?? null,
    } as Partial<ProductionEntry>));
    return created.id;
  }

  /** Recomputes one daily entry from all its cuts, so repeating it always gives the same result. */
  private async syncDaily(m: EntityManager, dailyId: string, userId?: string): Promise<void> {
    const repo = m.getRepository(ProductionEntry);
    const daily = await repo.findOne({ where: { id: dailyId } });
    if (!daily) throw new ConflictException('The linked Daily Production Entry is missing. Contact the administrator.');
    const cuts = await m.getRepository(CuttingPackingEntry).find({
      where: { productionEntryId: dailyId, isActive: true }, order: { entryNumber: 'ASC' },
    });
    const sum = (pick: (c: CuttingPackingEntry) => unknown) => r4(cuts.reduce((s, c) => s + num(pick(c)), 0));

    const pcs = sum((c) => c.outputPcs);
    const target = sum((c) => c.targetPcs);
    const [shift] = await m.query('SELECT planned_hours::float AS planned FROM shifts WHERE id = $1', [daily.shiftId]);
    const planned = num(shift?.planned);
    const overtime = Math.min(24, sum((c) => c.overtimeHours));
    // A station cannot run longer than its shift. "+OT" shifts already plan 12 hours.
    const available = Math.min(24, planned >= 12 ? Math.max(planned, 8 + overtime) : (planned || 24) + overtime);
    const running = Math.min(available, sum((c) => c.runningHours));
    // The database only lets an entry name a store that holds all its receipts, so mixed stores stay blank.
    const stores = [...new Set(cuts.map((c) => c.warehouseId))];
    const store = stores.length === 1 ? stores[0] : stores.length ? null : daily.warehouseId;
    const lengths = [...new Set(cuts.map((c) => num(c.cutLengthMm)))];
    const achievement = target > 0 ? Math.min(99999, round((pcs / target) * 100, 2)) : 0;
    const efficiency = round((running / available) * 100, 2);
    const [receipt] = await m.query(
      `SELECT id FROM stock_ledger WHERE reference_type = 'PRODUCTION_ENTRY' AND reference_id = $1 AND transaction_type = 'PRODUCTION_RECEIPT'
        ORDER BY created_at DESC LIMIT 1`,
      [dailyId],
    );

    // Sales counts all pieces of a daily entry for the SOC its remarks name, so only an entry made for one SOC names it.
    const orderIds = [...new Set(cuts.map((c) => c.salesOrderId))];
    const [order] = orderIds.length === 1 && orderIds[0]
      ? await m.query('SELECT order_number AS "orderNumber" FROM erp_sales.sales_orders WHERE id = $1 AND company_id = $2', [orderIds[0], daily.companyId])
      : [];

    // No cuts left: the row is switched off, not binned, because the Recycle Bin would restore it without stock.
    const lastCut = cuts[cuts.length - 1];
    Object.assign(daily, {
      isActive: cuts.length > 0,
      operatorName: distinct(cuts.flatMap((c) => c.operatorName.split('/'))).join('/').slice(0, 255) || daily.operatorName,
      machineId: lastCut?.machineId ?? daily.machineId,
      warehouseId: store,
      rawMaterialWarehouseId: store,
      actualQuantity: pcs,
      targetQuantity: target,
      achievementPercentage: achievement,
      efficiencyPercentage: efficiency,
      runningHours: running,
      overtimeHours: overtime,
      processScrapKg: sum((c) => c.scrapWeightKg),
      inventoryReferenceId: cuts.length ? receipt?.id ?? null : null,
      // Daily reports read "Weight: n KG" from here. See cut-to-length.util.ts.
      remarks: [
        `${CUT_TO_LENGTH_TAG} Cut size: ${lengths.join(', ')} mm`,
        `Net: ${sum((c) => c.netMetres)} M`,
        `Weight: ${sum((c) => c.netWeightKg)} KG`,
        `Cutting loss: ${sum((c) => c.scrapMetres)} M`,
        `Refs: ${cuts.map((c) => c.entryNumber).join(', ')}`,
        ...(order ? [`SOC: ${order.orderNumber}`] : []),
      ].join(' | '),
      updatedBy: userId ?? null,
    });
    await repo.save(daily);

    const lines = m.getRepository(ProductionEntryItem);
    await lines.delete({ productionEntryId: dailyId });
    if (!cuts.length) return;
    const coils = new Map<string, { uomId: string; warehouseId: string; metres: number }>();
    for (const c of cuts) {
      const key = `${c.inputItemId}|${c.warehouseId}`;
      coils.set(key, { uomId: c.inputUomId, warehouseId: c.warehouseId, metres: r4((coils.get(key)?.metres ?? 0) + num(c.inputMetres)) });
    }
    const audit = { companyId: daily.companyId, productionEntryId: dailyId, createdBy: userId ?? null, updatedBy: userId ?? null };
    await lines.save(lines.create([
      {
        ...audit, lineNumber: 1, entryKind: ProductionEntryItemKind.OUTPUT, itemId: daily.itemId, uomId: daily.uomId,
        targetQuantity: target, actualQuantity: pcs, runningHours: running, achievementPercentage: achievement, efficiencyPercentage: efficiency,
      },
      ...[...coils].map(([key, coil], i) => ({
        ...audit, lineNumber: FIRST_INPUT_LINE + i * 10, entryKind: ProductionEntryItemKind.INPUT, itemId: key.split('|')[0],
        uomId: coil.uomId, sourceWarehouseId: coil.warehouseId, actualQuantity: coil.metres,
      })),
    ] as Partial<ProductionEntryItem>[]));
  }
}
