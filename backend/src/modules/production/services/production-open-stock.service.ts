import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository, InjectDataSource } from '@nestjs/typeorm';
import { Repository, DataSource, EntityManager, In } from 'typeorm';
import { Item, ItemType, Uom } from '../../item/entities';
import { Warehouse, Department, Division } from '../../organization/entities';
import { StockLedger, InventoryBalance, Batch } from '../../inventory/entities';
import { StockLedgerService } from '../../inventory/services/stock-ledger.service';
import { InventoryBalanceService } from '../../inventory/services/inventory-balance.service';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { normalizeSoc, toGrs } from '../../sales/services/sales-delivery-packing-gate';
import { loadNetDispatchedByItem } from '../../sales/services/soc-fulfilment.util';
import { applyDivisionScopeFilter, assertDivisionInScope } from '../../../common/division-scope.util';
import { REVERSAL_ORIGIN_PATTERN } from '../../../common/stock-movement.classifier';
import { PostProductionOpenStockDto, PostProductionStockAdjustmentDto } from '../dto/production-open-stock.dto';

const PRODUCTION_ITEM_TYPES = [
  ItemType.RAW_MATERIAL,
  ItemType.WORK_IN_PROGRESS,
  ItemType.SEMI_FINISHED,
  ItemType.FINISHED_GOOD,
  'FINISHED_GOODS',
  ItemType.CONSUMABLE,
];

/** Stable key for a (warehouse, item) pair — used by the reconciliation report. */
const pairKey = (warehouseId: string, itemId: string): string => `${warehouseId}|${itemId}`;

const CLOSED_SOC_STATUSES = ['DRAFT', 'CANCELLED', 'CANCELED', 'CLOSED', 'COMPLETED', 'DELIVERED', 'DISPATCHED', 'SHIPPED', 'VOID', 'REJECTED'];

export const packingSoc = (remarks: unknown): string =>
  String(remarks || '').match(/\bSOC:\s*([^|\]\r\n]+)/i)?.[1]?.trim() || '';

// Match the assignment tag, including historical SOC serials with different zero padding.
export function exactPackingSocPatterns(value: unknown) {
  const match = /^SOC-(\d+)-(\d+)$/.exec(normalizeSoc(value));
  if (!match) return undefined;
  const number = `SOC-0*${match[1]}-0*${match[2]}`;
  return {
    number: `^\\s*${number}\\s*$`,
    tag: `\\mSOC:\\s*${number}\\s*(\\||\\]|$)`,
  };
}

/** Interpret legacy hand-packing records whose stored value is explicitly documented in PCS. */
export function resolveHandPackingUom(quantity: unknown, unit: string, remarks: string): string {
  if (unit?.trim().toUpperCase() !== 'BKTS' || !/\[HAND PACKING\]/i.test(remarks)) return unit;
  const annotation = remarks.match(/\bCartons:\s*[\d,.]+\s*\([\d,.]+\s*Gross\s*\/\s*([\d,]+)\s*PCS\)/i);
  if (!annotation) return unit;

  const documentedPieces = Number(annotation[1].replace(/,/g, ''));
  return documentedPieces > 0 && Number(quantity) === documentedPieces ? 'PCS' : unit;
}

export const isCustomerPackingSoc = (soc: string): boolean =>
  Boolean(soc && !/^(SAFETY[_\s-]*STOCK|N\/A|—|-)$/i.test(soc));

const INACTIVE_SOC_LINE_STATUSES = ['DRAFT', 'CANCELLED', 'CANCELED', 'VOID', 'REJECTED', 'INACTIVE'];

type SafetyStockShift = {
  sourceId: string;
  isOpeningStock: boolean;
  shiftCartons: number;
  targetSoc: string;
  shiftDate: string;
  packagingStyle?: string;
  userId?: string;
};

async function assertSinglePackingItem(manager: EntityManager, entryId: string, itemId: string) {
  const [otherOutput] = await manager.query(
    `SELECT 1 FROM public.production_entry_items
      WHERE production_entry_id = $1 AND item_id <> $2 AND actual_quantity > 0
        AND entry_kind = 'OUTPUT' AND is_active AND deleted_at IS NULL LIMIT 1`, [entryId, itemId],
  );
  if (otherOutput) throw new BadRequestException('This packing batch has multiple items. Allocate each item separately.');
}

type PackingSocOption = { id: string; orderNumber: string; customer: string; remainingGross: number };

export async function packingSocOptions(
  manager: EntityManager, companyId: string, itemId: string, divisions?: string[],
  target?: { soc: string; excludeEntryId?: string },
): Promise<PackingSocOption[]> {
  const orders = await manager.query(
    `SELECT so.id, so.order_number, COALESCE(c.company_name, pc.name) AS customer,
            l.quantity, l.shipped_quantity, UPPER(TRIM(COALESCE(l.status,''))) AS line_status, u.code, i.packaging_size
       FROM erp_sales.sales_orders so
       JOIN erp_sales.sales_order_items l ON l.sales_order_id = so.id
       JOIN public.items i ON i.id = l.item_id AND i.company_id = so.company_id
       LEFT JOIN public.uoms u ON u.id = l.uom_id
       LEFT JOIN erp_sales.customers c ON c.id = so.customer_id
       LEFT JOIN public.customers pc ON pc.id = so.customer_id
      WHERE so.company_id = $1 AND so.deleted_at IS NULL AND l.item_id = $2
        AND ($3::uuid[] IS NULL OR COALESCE(so.division_id, i.division_id) = ANY($3::uuid[]))
        AND (NOT (UPPER(TRIM(COALESCE(so.status,''))) = ANY($4::text[])))
        AND NOT (UPPER(TRIM(COALESCE(l.status,''))) = ANY($6::text[]))
        AND l.quantity > 0
        AND ($5::text IS NULL OR UPPER(so.order_number) = UPPER($5))
      ORDER BY so.order_number, l.id${target ? ' FOR UPDATE OF so, l' : ''}`,
    [companyId, itemId, divisions ?? null, CLOSED_SOC_STATUSES, target?.soc ?? null, INACTIVE_SOC_LINE_STATUSES],
  );
  if (!orders.length) return [];
  const allocations = await manager.query(
    `SELECT pe.remarks AS label, pe.actual_quantity AS qty, u.code
       FROM public.production_entries pe LEFT JOIN public.uoms u ON u.id = pe.uom_id
      WHERE pe.company_id = $1 AND pe.item_id = $2 AND pe.deleted_at IS NULL AND pe.is_active
        AND pe.machine_no ILIKE 'HAND-PACK%' AND ($3::uuid IS NULL OR pe.id <> $3)
      UNION ALL
     SELECT pe.remarks, output.actual_quantity, u.code
       FROM public.production_entry_items output
       JOIN public.production_entries pe ON pe.id = output.production_entry_id
       LEFT JOIN public.uoms u ON u.id = COALESCE(output.uom_id, pe.uom_id)
      WHERE pe.company_id = $1 AND output.item_id = $2 AND pe.item_id <> $2
        AND pe.deleted_at IS NULL AND pe.is_active AND output.deleted_at IS NULL
        AND output.is_active AND output.entry_kind = 'OUTPUT'
        AND pe.machine_no ILIKE 'HAND-PACK%' AND ($3::uuid IS NULL OR pe.id <> $3)
      UNION ALL
     SELECT sl.notes AS label, CASE WHEN sl.direction = 'OUT' THEN -sl.quantity ELSE sl.quantity END, u.code
       FROM public.stock_ledger sl LEFT JOIN public.uoms u ON u.id = sl.uom_id
      WHERE sl.company_id = $1 AND sl.item_id = $2
        AND sl.reference_type IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')
        AND sl.notes ILIKE '%SOC:%'`,
    [companyId, itemId, target?.excludeEntryId ?? null],
  );
  const packed = new Map<string, number>();
  for (const row of allocations) {
    const key = normalizeSoc(packingSoc(row.label));
    const unit = resolveHandPackingUom(row.qty, row.code, row.label);
    const gross = toGrs(row.qty, unit, orders[0].packaging_size);
    if (key && gross != null) packed.set(key, (packed.get(key) ?? 0) + gross);
  }
  const positions = new Map<string, PackingSocOption & { ordered: number; shipped: number; hasOpen: boolean }>();
  for (const row of orders) {
    const ordered = toGrs(row.quantity, row.code, row.packaging_size);
    const shipped = toGrs(row.shipped_quantity, row.code, row.packaging_size);
    if (ordered == null || shipped == null) continue;
    const position = positions.get(row.id) ?? {
      id: row.id, orderNumber: row.order_number, customer: row.customer ?? '',
      ordered: 0, shipped: 0, remainingGross: 0, hasOpen: false,
    };
    position.ordered += ordered;
    const lineClosed = CLOSED_SOC_STATUSES.includes(row.line_status);
    position.shipped += lineClosed ? Math.max(ordered, shipped) : shipped;
    position.hasOpen ||= !lineClosed && ordered > shipped;
    positions.set(row.id, position);
  }
  return [...positions.values()].filter((position) => position.hasOpen && position.customer)
    .map(({ ordered, shipped, hasOpen, ...option }) => ({
      ...option,
      remainingGross: Math.max(0, ordered - Math.max(shipped, packed.get(normalizeSoc(option.orderNumber)) ?? 0)),
    }));
}

export async function requirePackingSoc(
  manager: EntityManager, companyId: string, itemId: string, soc: string, gross: number,
  divisions?: string[], excludeEntryId?: string,
): Promise<PackingSocOption> {
  const [position] = await packingSocOptions(manager, companyId, itemId, divisions, { soc, excludeEntryId });
  if (!position) throw new BadRequestException(`SOC ${soc} is not open with an active line for this item.`);
  if (!Number.isFinite(gross) || gross <= 0 || gross > position.remainingGross + 0.00001) {
    throw new BadRequestException(`SOC ${soc} has only ${position.remainingGross.toFixed(2)} GRS remaining for this item.`);
  }
  return position;
}

@Injectable()
export class ProductionOpenStockService {
  private readonly logger = new Logger(ProductionOpenStockService.name);

  constructor(
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(Warehouse)
    private readonly warehouseRepo: Repository<Warehouse>,
    @InjectRepository(Department)
    private readonly departmentRepo: Repository<Department>,
    @InjectRepository(Division)
    private readonly divisionRepo: Repository<Division>,
    @InjectRepository(StockLedger)
    private readonly ledgerRepo: Repository<StockLedger>,
    @InjectRepository(InventoryBalance)
    private readonly balanceRepo: Repository<InventoryBalance>,
    private readonly stockLedgerService: StockLedgerService,
    private readonly inventoryBalanceService: InventoryBalanceService,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /**
   * Get production-relevant items (RM, WIP, Semi-Finished, FG) scoped by division/department
   * and optionally annotated with current balance for a specified warehouse.
   */
  async getProductionItems(
    companyId: string,
    filter: {
      divisionId?: string;
      departmentId?: string;
      itemType?: string;
      search?: string;
      warehouseId?: string;
      allowedDivisionIds?: string[];
      /** Only return items that have balance or ledger history in `warehouseId`. */
      onlyInWarehouse?: boolean;
    },
  ) {
    const qb = this.itemRepo
      .createQueryBuilder('item')
      .leftJoinAndSelect('item.baseUom', 'baseUom')
      .leftJoinAndSelect('item.salesUom', 'salesUom')
      .leftJoinAndSelect('item.division', 'division')
      .leftJoinAndSelect('item.department', 'department')
      .leftJoinAndSelect('item.category', 'category')
      .where('item.companyId = :companyId', { companyId })
      .andWhere('item.status = :activeStatus', { activeStatus: 'ACTIVE' });

    if (filter.itemType && filter.itemType !== 'ALL') {
      qb.andWhere('item.itemType = :itemType', { itemType: filter.itemType });
    } else {
      qb.andWhere('item.itemType IN (:...prodTypes)', { prodTypes: PRODUCTION_ITEM_TYPES });
    }

    if (filter.divisionId) {
      qb.andWhere('item.divisionId = :divisionId', { divisionId: filter.divisionId });
    }
    applyDivisionScopeFilter(qb, 'item.divisionId', filter.allowedDivisionIds);

    if (filter.departmentId) {
      qb.andWhere('item.departmentId = :departmentId', { departmentId: filter.departmentId });
    }

    if (filter.search) {
      const s = filter.search.trim();
      qb.andWhere(
        '(item.itemCode ILIKE :s OR item.name ILIKE :s OR item.sku ILIKE :s)',
        { s: `%${s}%` },
      );
    }

    // Floor verification: never mix items from other stores into this warehouse.
    if (filter.onlyInWarehouse && filter.warehouseId) {
      qb.andWhere(
        `item.id IN (
          SELECT ib.item_id FROM inventory_balances ib
           WHERE ib.company_id = :companyId AND ib.warehouse_id = :whId
          UNION
          SELECT sl.item_id FROM stock_ledger sl
           WHERE sl.company_id = :companyId AND sl.warehouse_id = :whId
        )`,
        { whId: filter.warehouseId },
      );
    }

    qb.orderBy('item.itemCode', 'ASC');
    const items = await qb.getMany();

    // If warehouseId is provided, pull live balances (summed across batch/location rows)
    const balanceMap =
      filter.warehouseId && items.length > 0
        ? await this.getLiveBalanceMap(companyId, filter.warehouseId, items.map((i) => i.id))
        : new Map<string, number>();

    return items.map((item) => {
      let weightPerPiece: number | null = null;
      if (item.weightPerPiece && Number(item.weightPerPiece) > 0) {
        weightPerPiece = Number(Number(item.weightPerPiece).toFixed(6));
      } else if (item.piecesPerKg && Number(item.piecesPerKg) > 0) {
        weightPerPiece = Number((1 / Number(item.piecesPerKg)).toFixed(6));
      }

      let weightPerMeter: number | null = null;
      if (item.weightPerMeter && Number(item.weightPerMeter) > 0) {
        weightPerMeter = Number(Number(item.weightPerMeter).toFixed(6));
      }

      let finishedWeightPerMeter: number | null = null;
      if (item.finishedWeightPerMeter && Number(item.finishedWeightPerMeter) > 0) {
        finishedWeightPerMeter = Number(Number(item.finishedWeightPerMeter).toFixed(6));
      }

      const packagingSize =
        item.packagingSize !== null && item.packagingSize !== undefined && Number(item.packagingSize) > 0
          ? Number(item.packagingSize)
          : null;
      const packagingUnit = item.packagingUnit ? String(item.packagingUnit).trim() : null;

      return {
        id: item.id,
        itemCode: item.itemCode,
        name: item.name,
        itemName: item.name,
        sku: item.sku,
        itemType: item.itemType,
        costPrice: Number(item.costPrice) || 0,
        unitCost: Number(item.costPrice) || 0,
        weightPerPiece,
        piecesPerKg: item.piecesPerKg ? Number(item.piecesPerKg) : null,
        weightPerMeter,
        finishedWeightPerMeter,
        packagingType: item.packagingType || null,
        packagingSize,
        packagingUnit,
        packagingUnitName: packagingUnit,
        lengthPerPiece: item.lengthPerPiece ? Number(item.lengthPerPiece) : null,
        baseUomId: item.baseUomId,
        uomId: item.baseUomId,
        uomCode: item.baseUom?.code || item.baseUom?.symbol || 'PCS',
        baseUom: item.baseUom ? { id: item.baseUom.id, code: item.baseUom.code, symbol: item.baseUom.symbol } : null,
        salesUomId: item.salesUomId || null,
        salesUomCode: item.salesUom?.code || item.salesUom?.symbol || null,
        salesUom: item.salesUom ? { id: item.salesUom.id, code: item.salesUom.code, symbol: item.salesUom.symbol } : null,
        divisionId: item.divisionId,
        divisionCode: item.division?.divisionCode || null,
        divisionName: item.division?.name || null,
        departmentId: item.departmentId,
        departmentName: item.department?.name || null,
        currentBalance: balanceMap.get(item.id) ?? 0,
      };
    });
  }

  /**
   * Live on-hand per item in one warehouse, summed across every ACTIVE
   * inventory_balances row (batch / location splits included).
   */
  private async getLiveBalanceMap(companyId: string, warehouseId: string, itemIds: string[]) {
    const map = new Map<string, number>();
    if (itemIds.length === 0) return map;
    const rows: Array<{ itemId: string; onHand: string | null }> = await this.balanceRepo
      .createQueryBuilder('b')
      .select('b.itemId', 'itemId')
      .addSelect('COALESCE(SUM(b.onHand), 0)', 'onHand')
      .where('b.companyId = :companyId', { companyId })
      .andWhere('b.warehouseId = :warehouseId', { warehouseId })
      .andWhere('b.itemId IN (:...itemIds)', { itemIds })
      .andWhere('b.status = :status', { status: 'ACTIVE' })
      .groupBy('b.itemId')
      .getRawMany();
    rows.forEach((r) => map.set(r.itemId, Number(r.onHand) || 0));
    return map;
  }

  /** Live book stock for a single (item, warehouse) pair. */
  async getLiveItemBalance(companyId: string, itemId: string, warehouseId: string) {
    const map = await this.getLiveBalanceMap(companyId, warehouseId, [itemId]);
    return { itemId, warehouseId, onHand: map.get(itemId) ?? 0, asOf: new Date().toISOString() };
  }

  /**
   * Get production-relevant floor warehouses (e.g. FT, SP, PVC, ST, SW, PL, CCD Warehouse, SPI Warehouse)
   */
  async getProductionWarehouses(
    companyId: string,
    filter: { divisionId?: string; allowedDivisionIds?: string[] } = {},
  ) {
    const qb = this.warehouseRepo
      .createQueryBuilder('wh')
      .where('wh.companyId = :companyId', { companyId })
      .andWhere('wh.status = :status', { status: 'ACTIVE' });

    const warehouses = await qb.orderBy('wh.warehouseCode', 'ASC').getMany();

    // Annotate warehouse with division association heuristic if relevant
    return warehouses.map((w) => {
      const code = (w.warehouseCode || '').toUpperCase();
      const name = (w.name || '').toUpperCase();
      let inferredDivision: 'CCD' | 'SPI' | 'GENERAL' = 'GENERAL';
      if (code.includes('CCD') || name.includes('CCD') || code.includes('FT') || code.includes('PVC')) {
        inferredDivision = 'CCD';
      } else if (code.includes('SPI') || name.includes('SPI') || code.includes('ST') || code.includes('SW') || code.includes('PL')) {
        inferredDivision = 'SPI';
      }

      return {
        id: w.id,
        warehouseCode: w.warehouseCode,
        name: w.name,
        warehouseType: w.warehouseType,
        inferredDivision,
      };
    });
  }

  /**
   * Post Opening Stock specifically for production items & floor warehouses.
   */
  async postOpeningStock(
    companyId: string,
    dto: PostProductionOpenStockDto,
    userId?: string,
  ): Promise<{ posted: number; referenceNumber: string; lines: any[] }> {
    if (!dto.lines || dto.lines.length === 0) {
      throw new BadRequestException('At least one item line is required for opening stock');
    }
    if (!dto.warehouseId) {
      throw new BadRequestException('Target warehouse is required');
    }

    const refNumber =
      dto.referenceNumber?.trim() ||
      `PROD-OPN-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

    const txDateRaw = dto.transactionDate || (dto as any).date;
    const transactionDate = txDateRaw ? new Date(txDateRaw) : new Date();

    return await this.dataSource.transaction(async (manager) => {
      const results: any[] = [];

      for (const line of dto.lines) {
        if (!line.quantity || Number(line.quantity) <= 0) continue;

        let uomId = line.uomId;
        if (!uomId) {
          const it = await manager.getRepository(Item).findOne({ where: { id: line.itemId } });
          uomId = it?.baseUomId || '';
        }

        const lineNoteParts: string[] = [];
        if (line.customerName) lineNoteParts.push(`Customer: ${line.customerName}`);
        if (line.socNumber) lineNoteParts.push(`SOC: ${line.socNumber}`);
        if (line.cartons && Number(line.cartons) > 0) lineNoteParts.push(`Cartons: ${line.cartons}`);
        if (line.gross && Number(line.gross) > 0) lineNoteParts.push(`Gross: ${line.gross}`);
        if (line.batchNumber) lineNoteParts.push(`Batch: ${line.batchNumber}`);
        if (line.notes) lineNoteParts.push(line.notes);

        const mergedNotes = lineNoteParts.length > 0
          ? lineNoteParts.join(' | ')
          : dto.notes || `Production Item Open Stock (${refNumber})`;

        // Resolve or create batch if batchNumber string provided
        let batchId: string | undefined = undefined;
        if (line.batchNumber && typeof line.batchNumber === 'string' && line.batchNumber.trim().length > 0) {
          const bNum = line.batchNumber.trim();
          try {
            let batch = await manager.getRepository(Batch).findOne({
              where: { companyId, itemId: line.itemId, batchNumber: bNum },
            });
            if (!batch) {
              batch = manager.getRepository(Batch).create({
                companyId,
                itemId: line.itemId,
                warehouseId: dto.warehouseId,
                batchNumber: bNum,
                quantity: Number(line.quantity),
                status: 'ACTIVE',
              });
              await manager.getRepository(Batch).save(batch);
            } else {
              batch.quantity = Number(batch.quantity || 0) + Number(line.quantity);
              await manager.getRepository(Batch).save(batch);
            }
            batchId = batch.id;
          } catch (batchErr: any) {
            this.logger.warn(`Failed to resolve/create batch for ${bNum}: ${batchErr?.message || batchErr}`);
          }
        }

        // Validate UUID for referenceId (stock_ledger.reference_id is UUID column)
        const isUuid = (val?: string) => !!val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
        const refId = (line.salesOrderId && isUuid(line.salesOrderId))
          ? line.salesOrderId
          : (line.customerId && isUuid(line.customerId))
          ? line.customerId
          : undefined;

        const ledgerEntry = await this.stockLedgerService.create(
          {
            companyId,
            transactionType: 'OPENING',
            transactionDate,
            itemId: line.itemId,
            warehouseId: dto.warehouseId,
            quantity: Number(line.quantity),
            uomId,
            direction: 'IN',
            referenceType: 'PRODUCTION_ITEM_OPEN_STOCK',
            referenceNumber: refNumber,
            referenceId: refId,
            batchId: batchId || undefined,
            divisionId: dto.divisionId || null,
            sectionId: dto.sectionId || null,
            departmentId: dto.departmentId || null,
            notes: mergedNotes,
            createdBy: userId,
          },
          manager,
        );

        await this.inventoryBalanceService.updateBalance(
          companyId,
          line.itemId,
          dto.warehouseId,
          null,
          batchId || null,
          uomId,
          Number(line.quantity),
          'IN',
          manager,
        );

        results.push({
          ledgerId: ledgerEntry.id,
          itemId: line.itemId,
          quantity: Number(line.quantity),
          customerName: line.customerName || null,
          socNumber: line.socNumber || null,
          cartons: line.cartons || null,
        });
      }

      this.logger.log(
        `Production Item Open Stock posted: ${results.length} lines in warehouse ${dto.warehouseId} [Ref: ${refNumber}]`,
      );

      return {
        posted: results.length,
        referenceNumber: refNumber,
        lines: results,
      };
    });
  }

  /**
   * Post Stock Adjustment (Surplus / Shortage) for production items.
   * Handles physical count vs book stock variances with Surplus (IN) or Shortage (OUT).
   */
  async postStockAdjustment(
    companyId: string,
    dto: PostProductionStockAdjustmentDto,
    userId?: string,
  ): Promise<{ adjusted: number; referenceNumber: string; lines: any[] }> {
    if (!dto.lines || dto.lines.length === 0) {
      throw new BadRequestException('At least one item line is required for stock adjustment');
    }
    if (!dto.warehouseId) {
      throw new BadRequestException('Warehouse is required for adjustment');
    }

    const refNumber =
      dto.referenceNumber?.trim() ||
      `PROD-ADJ-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

    const txDateRaw = dto.transactionDate || (dto as any).date;
    const transactionDate = txDateRaw ? new Date(txDateRaw) : new Date();

    return await this.dataSource.transaction(async (manager) => {
      const results: any[] = [];

      for (const line of dto.lines) {
        const physical = Number(line.physicalStock ?? (line as any).physicalQuantity ?? 0);
        const current = Number(line.currentStock ?? (line as any).systemQuantity ?? 0);
        const variance = physical - current;

        if (Math.abs(variance) < 0.0001) {
          // No difference, skip
          continue;
        }

        let uomId = line.uomId;
        if (!uomId) {
          const it = await manager.getRepository(Item).findOne({ where: { id: line.itemId } });
          uomId = it?.baseUomId || '';
        }

        const direction: 'IN' | 'OUT' = variance > 0 ? 'IN' : 'OUT';
        let absQty = Math.abs(variance);
        const reasonText =
          line.reason || dto.adjustmentReason || dto.reason || (variance > 0 ? 'Physical Surplus' : 'Physical Shortfall');

        if (direction === 'OUT') {
          const currentBal = await this.inventoryBalanceService.findByItemWarehouse(
            companyId,
            line.itemId,
            dto.warehouseId,
            undefined,
            undefined,
            manager,
          );
          const currentOnHand = Number(currentBal?.onHand || 0);
          if (currentOnHand < absQty && Math.abs(currentOnHand - absQty) < 0.05) {
            absQty = currentOnHand;
          }
          if (absQty <= 0) {
            continue;
          }
        }

        const ledgerEntry = await this.stockLedgerService.create(
          {
            companyId,
            transactionType: direction === 'IN' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
            transactionDate,
            itemId: line.itemId,
            warehouseId: dto.warehouseId,
            quantity: absQty,
            uomId,
            direction,
            referenceType: 'PRODUCTION_STOCK_ADJUSTMENT',
            referenceNumber: refNumber,
            divisionId: dto.divisionId || null,
            sectionId: dto.sectionId || null,
            departmentId: dto.departmentId || null,
            notes: `${reasonText} [Diff: ${variance > 0 ? '+' : ''}${variance.toFixed(2)}] - ${line.notes || ''}`.trim(),
            createdBy: userId,
          },
          manager,
        );

        await this.inventoryBalanceService.updateBalance(
          companyId,
          line.itemId,
          dto.warehouseId,
          null,
          null,
          uomId,
          absQty,
          direction,
          manager,
        );

        results.push({
          ledgerId: ledgerEntry.id,
          itemId: line.itemId,
          variance,
          direction,
          quantity: absQty,
          newBalance: physical,
        });
      }

      this.logger.log(
        `Production Stock Adjustment posted: ${results.length} lines in warehouse ${dto.warehouseId} [Ref: ${refNumber}]`,
      );

      return {
        adjusted: results.length,
        referenceNumber: refNumber,
        lines: results,
      };
    });
  }

  /**
   * Analytics and distribution charts data for Production Item Open Stock & Adjustments
   */
  async getStats(
    companyId: string,
    filter: { divisionId?: string; warehouseId?: string; allowedDivisionIds?: string[] } = {},
  ) {
    // 1. Stock by Item Type in active balances
    const balanceQb = this.balanceRepo
      .createQueryBuilder('b')
      .innerJoin('b.item', 'item')
      .leftJoin('b.warehouse', 'wh')
      .select('item.itemType', 'itemType')
      .addSelect('COUNT(DISTINCT item.id)', 'itemCount')
      .addSelect('SUM(b.onHand)', 'totalQty')
      .where('b.companyId = :companyId', { companyId })
      .andWhere('b.status = :status', { status: 'ACTIVE' })
      .andWhere('b.onHand > 0');

    if (filter.warehouseId) {
      balanceQb.andWhere('b.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
    }
    if (filter.divisionId) {
      balanceQb.andWhere('item.divisionId = :divisionId', { divisionId: filter.divisionId });
    }
    applyDivisionScopeFilter(balanceQb, 'item.divisionId', filter.allowedDivisionIds);

    balanceQb.groupBy('item.itemType');
    const rawTypeStats = await balanceQb.getRawMany();

    // 2. Stock by Warehouse Breakdown
    const whQb = this.balanceRepo
      .createQueryBuilder('b')
      .innerJoin('b.warehouse', 'wh')
      .innerJoin('b.item', 'item')
      .select('wh.id', 'warehouseId')
      .addSelect('wh.name', 'warehouseName')
      .addSelect('wh.warehouseCode', 'warehouseCode')
      .addSelect('COUNT(DISTINCT b.itemId)', 'itemCount')
      .addSelect('SUM(b.onHand)', 'totalQty')
      .where('b.companyId = :companyId', { companyId })
      .andWhere('b.status = :status', { status: 'ACTIVE' })
      .andWhere('b.onHand > 0');

    if (filter.divisionId) {
      whQb.andWhere('item.divisionId = :divisionId', { divisionId: filter.divisionId });
    }
    applyDivisionScopeFilter(whQb, 'item.divisionId', filter.allowedDivisionIds);

    whQb.groupBy('wh.id, wh.name, wh.warehouseCode');
    const rawWhStats = await whQb.getRawMany();

    // 3. Adjustment summary (Surplus vs Shortage)
    const adjQb = this.ledgerRepo
      .createQueryBuilder('sl')
      .innerJoin('sl.item', 'item')
      .select('sl.direction', 'direction')
      .addSelect('COUNT(sl.id)', 'count')
      .addSelect('SUM(sl.quantity)', 'totalQty')
      .where('sl.companyId = :companyId', { companyId })
      .andWhere("sl.referenceType = 'PRODUCTION_STOCK_ADJUSTMENT'");

    if (filter.warehouseId) {
      adjQb.andWhere('sl.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
    }
    if (filter.divisionId) {
      adjQb.andWhere('item.divisionId = :divisionId', { divisionId: filter.divisionId });
    }
    applyDivisionScopeFilter(adjQb, 'item.divisionId', filter.allowedDivisionIds);

    adjQb.groupBy('sl.direction');
    const rawAdjStats = await adjQb.getRawMany();

    let surplusCount = 0;
    let surplusQty = 0;
    let shortageCount = 0;
    let shortageQty = 0;

    rawAdjStats.forEach((r) => {
      if (r.direction === 'IN') {
        surplusCount = Number(r.count) || 0;
        surplusQty = Number(r.totalQty) || 0;
      } else if (r.direction === 'OUT') {
        shortageCount = Number(r.count) || 0;
        shortageQty = Number(r.totalQty) || 0;
      }
    });

    const totalQty = rawTypeStats.reduce((sum, r) => sum + (Number(r.totalQty) || 0), 0);
    const totalItems = rawTypeStats.reduce((sum, r) => sum + (Number(r.itemCount) || 0), 0);

    return {
      summary: {
        totalStockQty: totalQty,
        totalItems,
        surplusCount,
        surplusQty,
        shortageCount,
        shortageQty,
        netVarianceQty: surplusQty - shortageQty,
      },
      itemTypes: rawTypeStats.map((r) => ({
        type: r.itemType,
        count: Number(r.itemCount) || 0,
        qty: Number(r.totalQty) || 0,
        percentage: totalQty > 0 ? Math.round(((Number(r.totalQty) || 0) / totalQty) * 1000) / 10 : 0,
      })),
      warehouses: rawWhStats.map((r) => ({
        id: r.warehouseId,
        code: r.warehouseCode,
        name: r.warehouseName,
        itemCount: Number(r.itemCount) || 0,
        qty: Number(r.totalQty) || 0,
      })),
      adjustments: {
        surplusCount,
        surplusQty,
        shortageCount,
        shortageQty,
      },
    };
  }

  /**
   * Historical record of Production Open Stock and Stock Adjustment transactions
   */
  async getHistory(
    companyId: string,
    filter: {
      divisionId?: string;
      departmentId?: string;
      warehouseId?: string;
      transactionType?: string;
      search?: string;
      packingSocNo?: string;
      page?: number;
      limit?: number;
      allowedDivisionIds?: string[];
    },
  ) {
    const page = Math.max(1, Number(filter.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(filter.limit) || 20));

    const qb = this.ledgerRepo
      .createQueryBuilder('sl')
      .leftJoinAndSelect('sl.item', 'item')
      .leftJoinAndSelect('sl.uom', 'uom')
      .leftJoinAndSelect('sl.warehouse', 'wh')
      .leftJoinAndSelect('sl.department', 'dept')
      .leftJoinAndSelect('sl.division', 'div')
      .where('sl.companyId = :companyId', { companyId })
      .andWhere(
        "sl.referenceType IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')",
      );

    if (filter.transactionType) {
      qb.andWhere('sl.transactionType = :txType', { txType: filter.transactionType });
    }
    if (filter.warehouseId) {
      qb.andWhere('sl.warehouseId = :warehouseId', { warehouseId: filter.warehouseId });
    }
    if (filter.departmentId) {
      qb.andWhere('sl.departmentId = :departmentId', { departmentId: filter.departmentId });
    }
    if (filter.divisionId) {
      qb.andWhere('item.divisionId = :divisionId', { divisionId: filter.divisionId });
    }
    applyDivisionScopeFilter(qb, 'item.divisionId', filter.allowedDivisionIds);

    if (filter.search) {
      const s = filter.search.trim();
      qb.andWhere(
        '(sl.referenceNumber ILIKE :s OR item.itemCode ILIKE :s OR item.name ILIKE :s OR sl.notes ILIKE :s)',
        { s: `%${s}%` },
      );
    }

    qb.orderBy('sl.transactionDate', 'DESC');
    qb.addOrderBy('sl.createdAt', 'DESC');
    const soc = exactPackingSocPatterns(filter.packingSocNo);
    if (soc) {
      qb.andWhere('sl.notes ~* :socTag', { socTag: soc.tag });
      qb.addOrderBy('sl.id', 'DESC');
    }
    qb.skip((page - 1) * limit).take(limit);

    const [data, total] = await qb.getManyAndCount();

    return {
      data: data.map((d) => {
        let parsedRate = 0;
        if (d.notes) {
          const match = d.notes.match(/@\s*([\d.]+)\s*Rs/);
          if (match && match[1]) parsedRate = parseFloat(match[1]);
        }
        return {
          id: d.id,
          transactionDate: d.transactionDate,
          transactionType: d.transactionType,
          referenceType: d.referenceType,
          referenceNumber: d.referenceNumber,
          direction: d.direction,
          quantity: Number(d.quantity) || 0,
          itemId: d.itemId,
          itemCode: d.item?.itemCode || '—',
          itemName: d.item?.name || '—',
          itemType: d.item?.itemType || '—',
          unitCost: parsedRate,
          totalCost: parsedRate * (Number(d.quantity) || 0),
          balanceAfter: Number(d.quantity) || 0,
          uomSymbol: d.uom?.symbol || d.uom?.code || 'PCS',
          uomCode: d.uom?.code || d.uom?.symbol || null,
          warehouseId: d.warehouseId,
          warehouseName: d.warehouse?.name || d.warehouse?.warehouseCode || '—',
          warehouseCode: d.warehouse?.warehouseCode || '—',
          departmentName: d.department?.name || '—',
          divisionId: d.divisionId || d.item?.divisionId || null,
          divisionCode: d.division?.divisionCode || null,
          divisionName: d.division?.name || '—',
          notes: d.notes,
          createdAt: d.createdAt,
          item: {
            id: d.item?.id || d.itemId,
            itemCode: d.item?.itemCode || '—',
            name: d.item?.name || '—',
            itemName: d.item?.name || '—',
            itemType: d.item?.itemType || '—',
            divisionId: d.item?.divisionId || null,
          },
          warehouse: {
            id: d.warehouse?.id || d.warehouseId,
            warehouseCode: d.warehouse?.warehouseCode || '—',
            warehouseName: d.warehouse?.name || '—',
            name: d.warehouse?.name || '—',
          },
        };
      }),
      total,
      page,
      limit,
    };
  }

  /**
   * Reverse/Delete a posted opening stock or adjustment transaction by its ledger ID
   *
   * APPEND-ONLY. This used to `manager.remove(StockLedger, entry)` — deleting
   * the journal row outright and clamping the balance at zero with
   * `Math.max(0, …)`. Both were silent data loss: the journal lost the
   * movement it was supposed to be the permanent record of, and the clamp
   * discarded a genuine negative so the ledger and `inventory_balances` could
   * drift apart with nothing to show for it. A reversal row is written instead,
   * and the balance is allowed to go where the arithmetic actually puts it.
   */
  async reverseTransaction(companyId: string, id: string, userId?: string) {
    const entry = await this.ledgerRepo.findOne({
      where: { id, companyId },
      relations: ['item', 'warehouse'],
    });
    if (!entry) {
      throw new BadRequestException('Transaction record not found.');
    }

    return await this.dataSource.transaction(async (manager) => {
      // The family this row belongs to decides how the reversal is worded:
      // a reversal row must name the family it undoes, or it is unreadable to
      // every consumer that parses `Reversal of <FAMILY>`.
      const family = entry.transactionType === 'PRODUCTION_REVERSAL'
        ? (REVERSAL_ORIGIN_PATTERN.exec(String(entry.notes ?? ''))?.[1] ?? null)
        : entry.transactionType;
      // Scrap is a record only: its undo stays a scrap row and leaves the balance alone.
      const isScrap = entry.transactionType === 'PRODUCTION_SCRAP';

      const reversal = await this.stockLedgerService.create(
        {
          companyId,
          transactionType: isScrap ? 'PRODUCTION_SCRAP' : 'PRODUCTION_REVERSAL',
          transactionDate: new Date(),
          itemId: entry.itemId,
          warehouseId: entry.warehouseId,
          locationId: entry.locationId ?? undefined,
          batchId: entry.batchId ?? undefined,
          quantity: Number(entry.quantity),
          uomId: entry.uomId,
          // Opposite of the original: an IN comes back OUT, and vice versa.
          direction: entry.direction === 'IN' ? 'OUT' : 'IN',
          referenceType: entry.referenceType ?? undefined,
          referenceId: entry.referenceId ?? undefined,
          referenceNumber: entry.referenceNumber ?? undefined,
          notes: family
            ? `Reversal of ${family} for transaction ${entry.referenceNumber || entry.id}`
            : `Reversal of transaction ${entry.referenceNumber || entry.id}`,
          createdBy: userId ?? undefined,
          divisionId: entry.divisionId,
        },
        manager,
      );

      const balance = isScrap ? null : await manager.findOne(InventoryBalance, {
        where: {
          companyId,
          itemId: entry.itemId,
          warehouseId: entry.warehouseId,
        },
      });

      if (balance) {
        // NO `Math.max(0, …)`. If the balance cannot absorb the reversal that
        // is a real, reportable condition — clamping it made the number look
        // tidy while leaving the ledger permanently ahead of the books.
        const delta = entry.direction === 'IN' ? -Number(entry.quantity) : Number(entry.quantity);
        balance.onHand = Number(balance.onHand) + delta;
        balance.available = Number(balance.available) + delta;
        if (Number(balance.onHand) < 0) {
          this.logger.warn(
            `Reversing ledger row ${id} drove ${entry.itemId}@${entry.warehouseId} to ` +
              `${balance.onHand} on-hand — the balance was already overstated.`,
          );
        }
        await manager.save(InventoryBalance, balance);
      }

      return {
        success: true,
        message: `Transaction ${entry.referenceNumber || entry.id} reversed successfully.`,
        // The original row is left in place (the journal is append-only); the
        // id returned is the reversal row that neutralises it.
        reversedLedgerId: reversal?.id,
        // Surfaced so the UI can warn instead of leaving a negative to be
        // discovered on a report later.
        balanceAdjusted: !!balance,
      };
    });
  }

  /**
   * Permanently delete a posted opening stock or adjustment ledger entry
   * and revert its impact on inventory_balances.
   */
  async deleteTransaction(companyId: string, id: string, userId?: string) {
    const entry = await this.ledgerRepo.findOne({
      where: { id, companyId },
      relations: ['item', 'warehouse'],
    });
    if (!entry) {
      throw new BadRequestException('Transaction record not found.');
    }

    return await this.dataSource.transaction(async (manager) => {
      // A scrap row never moved the balance, so removing it must not either.
      const balance = entry.transactionType === 'PRODUCTION_SCRAP' ? null : await manager.findOne(InventoryBalance, {
        where: {
          companyId,
          itemId: entry.itemId,
          warehouseId: entry.warehouseId,
        },
      });

      if (balance) {
        // If entry was IN, deleting it removes qty from balance (-qty)
        // If entry was OUT, deleting it restores qty back to balance (+qty)
        const delta = entry.direction === 'IN' ? -Number(entry.quantity) : Number(entry.quantity);
        balance.onHand = Number(balance.onHand) + delta;
        balance.available = Number(balance.available) + delta;
        await manager.save(InventoryBalance, balance);
      }

      await manager.remove(StockLedger, entry);

      this.logger.log(
        `Deleted stock ledger entry ${entry.referenceNumber || entry.id} (${entry.transactionType}, ${entry.quantity} ${entry.direction}) and reverted inventory balance.`,
      );

      return {
        success: true,
        message: `Transaction ${entry.referenceNumber || entry.id} deleted and stock balance updated successfully.`,
        deletedLedgerId: id,
        balanceAdjusted: !!balance,
      };
    });
  }


  /**
   * Dedicated Department Stock Breakdown & Hierarchy Matrix (Tab 5)
   * Groups items by department/warehouse with dual-unit (KG & PCS) conversion and division annotations.
   */
  async getDepartmentStockMatrix(
    companyId: string,
    filter: {
      divisionId?: string;
      search?: string;
      allowedDivisionIds?: string[];
    } = {},
  ) {
    // 1. Get all active warehouses for this company
    const whQb = this.warehouseRepo
      .createQueryBuilder('wh')
      .where('wh.companyId = :companyId', { companyId })
      .andWhere('wh.status = :status', { status: 'ACTIVE' });

    const warehouses = await whQb.orderBy('wh.warehouseCode', 'ASC').getMany();

    // 2. Query active inventory balances with onHand > 0, joining item and baseUom
    const balQb = this.balanceRepo
      .createQueryBuilder('b')
      .innerJoinAndSelect('b.item', 'item')
      .leftJoinAndSelect('item.baseUom', 'baseUom')
      .leftJoinAndSelect('item.salesUom', 'salesUom')
      .leftJoinAndSelect('item.division', 'division')
      .innerJoinAndSelect('b.warehouse', 'wh')
      .where('b.companyId = :companyId', { companyId })
      .andWhere('b.status = :status', { status: 'ACTIVE' })
      .andWhere('b.onHand > 0');

    if (filter.divisionId && filter.divisionId !== 'ALL') {
      balQb.andWhere('item.divisionId = :divisionId', { divisionId: filter.divisionId });
    }
    applyDivisionScopeFilter(balQb, 'item.divisionId', filter.allowedDivisionIds);

    if (filter.search) {
      const s = filter.search.trim().toLowerCase();
      balQb.andWhere(
        '(LOWER(wh.name) LIKE :s OR LOWER(wh.warehouseCode) LIKE :s OR LOWER(item.name) LIKE :s OR LOWER(item.itemCode) LIKE :s)',
        { s: `%${s}%` },
      );
    }

    balQb.orderBy('wh.warehouseCode', 'ASC').addOrderBy('item.itemCode', 'ASC');
    const balances = await balQb.getMany();

    // 3. Group balances by warehouseId
    const whMap = new Map<string, typeof balances>();
    for (const b of balances) {
      if (!whMap.has(b.warehouseId)) {
        whMap.set(b.warehouseId, []);
      }
      whMap.get(b.warehouseId)!.push(b);
    }

    // 4. Transform warehouses and their items
    const rows = warehouses
      .map((wh) => {
        const code = (wh.warehouseCode || '').toUpperCase();
        const name = (wh.name || '').toUpperCase();
        let inferredDivision: 'SPI' | 'CCD' | 'PWI' | 'NB' | 'WRD' | 'GENERAL' = 'GENERAL';
        let divisionCode = 'DIV-GEN';
        let divisionName = 'General Division';

        // Match WRD before SPI because WRD-*-STORE contains "ST" in "STORE".
        if (
          wh.divisionId === 'd1000000-0000-0000-0000-000000000005' ||
          code.startsWith('WRD') ||
          code.includes('WRD-') ||
          name.includes('WRD') ||
          name.includes('WIRE ROPE')
        ) {
          inferredDivision = 'WRD';
          divisionCode = 'DIV-005-WRD';
          divisionName = 'WRD Division';
        } else if (
          wh.divisionId === 'd1000000-0000-0000-0000-000000000002' ||
          code.includes('CCD') ||
          name.includes('CCD') ||
          code.includes('FT') ||
          code.includes('PVC')
        ) {
          inferredDivision = 'CCD';
          divisionCode = 'DIV-CCD';
          divisionName = 'Control Cable Division';
        } else if (
          wh.divisionId === '0653339b-94d0-4cc5-b880-e07908b2015f' ||
          code.includes('NIP') ||
          name.includes('NB ') ||
          code.startsWith('NB-')
        ) {
          inferredDivision = 'NB';
          divisionCode = 'DIV-NB';
          divisionName = 'NB Division';
        } else if (
          wh.divisionId === '83ecd746-1cc9-4849-bec4-d00bcc3ceeec' ||
          code.includes('MAIN')
        ) {
          inferredDivision = 'PWI';
          divisionCode = 'DIV-PWI';
          divisionName = 'Main Division E-51';
        } else if (
          wh.divisionId === 'd1000000-0000-0000-0000-000000000001' ||
          code.includes('SPI') ||
          name.includes('SPI') ||
          code.includes('-ST-') ||
          code.startsWith('ST-') ||
          code.includes('SW') ||
          code.includes('PL') ||
          code.includes('SP')
        ) {
          inferredDivision = 'SPI';
          divisionCode = 'DIV-SPD';
          divisionName = 'Spoke Division';
        }

        const balList = whMap.get(wh.id) || [];

        // If filtering by divisionId, check direct warehouse divisionId, inferred division, or matching items
        if (filter.divisionId && filter.divisionId !== 'ALL') {
          const hasMatchingItems = balList.length > 0;
          const matchesInferred =
            wh.divisionId === filter.divisionId ||
            (filter.divisionId === 'd1000000-0000-0000-0000-000000000001' && inferredDivision === 'SPI') ||
            (filter.divisionId === 'd1000000-0000-0000-0000-000000000002' && inferredDivision === 'CCD') ||
            (filter.divisionId === '83ecd746-1cc9-4849-bec4-d00bcc3ceeec' && inferredDivision === 'PWI') ||
            (filter.divisionId === '0653339b-94d0-4cc5-b880-e07908b2015f' && inferredDivision === 'NB') ||
            (filter.divisionId === 'd1000000-0000-0000-0000-000000000005' && inferredDivision === 'WRD');

          if (!hasMatchingItems && !matchesInferred) {
            return null;
          }
        }

        let totalWeightKg = 0;
        let totalPieces = 0;
        let totalGross = 0;
        let totalCartons = 0;
        let totalValuation = 0;

        const isFgWarehouse =
          (wh.warehouseCode || '').toUpperCase().includes('FGDW') ||
          (wh.name || '').toUpperCase().includes('DISPATCH') ||
          (wh.warehouseType || '').toUpperCase().includes('FINISHED') ||
          (wh.name || '').toUpperCase().includes('FG');

        const isNippleWarehouse =
          (wh.warehouseCode || '').toUpperCase().includes('WH-002') ||
          (wh.name || '').toLowerCase().includes('nipple') ||
          (wh.warehouseCode || '').toUpperCase().includes('NIP');

        const items = balList.map((b) => {
          const it = b.item;
          const uomCode = (it.baseUom?.code || (it as any).uomCode || 'PCS').toUpperCase();
          const salesUomCode = (it.salesUom?.code || uomCode).toUpperCase();
          const isKg = uomCode === 'KG';
          const isLinearLength = ['M', 'MTR', 'METER', 'FT', 'CM', 'MM'].includes(uomCode);
          const itemCodeUpper = (it.itemCode || '').toUpperCase();
          const isCcdItem =
            inferredDivision === 'CCD' ||
            it.divisionId === 'd1000000-0000-0000-0000-000000000002' ||
            itemCodeUpper.startsWith('CCD-');
          const qty = Number(b.onHand) || 0;
          const weightPerPiece = it.weightPerPiece ? Number(it.weightPerPiece) : 0;

          // KG <-> PCS Bidirectional Conversion (only treat non-KG items as piece-based when not linear meter/length)
          let convertedWeightKg = 0;
          let convertedPieces = 0;

          if (isKg) {
            convertedWeightKg = qty;
            convertedPieces = weightPerPiece > 0 ? Math.round(qty / weightPerPiece) : 0;
          } else if (isLinearLength) {
            convertedPieces = 0;
            const weightPerMeter = it.finishedWeightPerMeter
              ? Number(it.finishedWeightPerMeter)
              : it.weightPerMeter
                ? Number(it.weightPerMeter)
                : 0;
            convertedWeightKg = weightPerMeter > 0 ? Number((qty * weightPerMeter).toFixed(4)) : 0;
          } else {
            convertedPieces = qty;
            convertedWeightKg = weightPerPiece > 0 ? Number((qty * weightPerPiece).toFixed(4)) : 0;
          }

          // Gross Calculation (144 Pieces = 1 Gross ONLY when item uses GRS or Spoke/Nipple PCS items, never for CCD/M items)
          const usesGrossExplicit = salesUomCode === 'GRS' || uomCode === 'GRS';
          const isSpokeOrNippleOrFg =
            usesGrossExplicit ||
            (!isCcdItem &&
              !isLinearLength &&
              (inferredDivision === 'SPI' ||
                isNippleWarehouse ||
                itemCodeUpper.includes('NP') ||
                itemCodeUpper.includes('SPK') ||
                (it.name || '').toLowerCase().includes('nipple') ||
                (it.name || '').toLowerCase().includes('spoke')));

          const convertedGross =
            isSpokeOrNippleOrFg && !isCcdItem && !isLinearLength && convertedPieces > 0
              ? Number((convertedPieces / 144).toFixed(2))
              : 0;

          // Packaging Count (CTN / COIL) driven by Item Master packagingSize
          const itemPkgSize = Number(it.packagingSize) || 0;
          const isSpokeCS =
            itemCodeUpper.includes('SPK-011') ||
            itemCodeUpper.includes('SPK-012') ||
            itemCodeUpper.includes('SPK-013') ||
            (it.name || '').toUpperCase().includes('(CS)');

          let convertedCartons = 0;
          let grossPerCarton = 0;
          if (isCcdItem || isLinearLength) {
            convertedCartons = itemPkgSize > 0 ? Number((qty / itemPkgSize).toFixed(2)) : 0;
          } else {
            grossPerCarton = itemPkgSize > 0 ? itemPkgSize : isSpokeCS ? 10.555556 : 10;
            if (
              (isFgWarehouse || it.itemType === 'FINISHED_GOOD' || itemPkgSize > 0) &&
              convertedGross > 0 &&
              grossPerCarton > 0
            ) {
              const rawPcsPerCarton = grossPerCarton * 144;
              const exactPcsPerCarton =
                Math.abs(rawPcsPerCarton - Math.round(rawPcsPerCarton)) <= 0.15
                  ? Math.round(rawPcsPerCarton)
                  : rawPcsPerCarton;
              convertedCartons =
                convertedPieces > 0 && exactPcsPerCarton > 0
                  ? Number((convertedPieces / exactPcsPerCarton).toFixed(2))
                  : Number((convertedGross / grossPerCarton).toFixed(2));
            }
          }

          const unitCost = Number((it as any).unitCost ?? it.costPrice ?? 0);
          const lineValuation = convertedWeightKg > 0 ? convertedWeightKg * unitCost : convertedPieces * unitCost;

          totalWeightKg += convertedWeightKg;
          totalPieces += convertedPieces;
          totalGross += convertedGross;
          totalCartons += convertedCartons;
          totalValuation += lineValuation;

          return {
            itemId: it.id,
            itemCode: it.itemCode,
            itemName: it.name || (it as any).itemName,
            itemType: it.itemType,
            uomId: it.baseUomId,
            uomCode,
            salesUomCode,
            baseUomSymbol: it.baseUom?.symbol || uomCode,
            primaryStock: qty,
            isKg,
            weightPerPiece,
            convertedWeightKg,
            convertedPieces,
            convertedGross,
            convertedCartons,
            grossPerCarton,
            packagingSize: itemPkgSize,
            packagingUnit: it.packagingUnit || (isCcdItem || isLinearLength ? 'Coil' : 'Carton'),
            unitCost,
            totalValuation: Math.round(lineValuation * 100) / 100,
          };
        });

        return {
          warehouseId: wh.id,
          warehouseCode: wh.warehouseCode,
          warehouseName: wh.name,
          warehouseType: wh.warehouseType,
          inferredDivision,
          divisionCode,
          divisionName,
          isFgWarehouse,
          isNippleWarehouse,
          summary: {
            totalItems: items.length,
            totalWeightKg: Math.round(totalWeightKg * 100) / 100,
            totalPieces,
            totalGross: Math.round(totalGross * 100) / 100,
            totalCartons: Math.round(totalCartons * 100) / 100,
            totalValuation: Math.round(totalValuation * 100) / 100,
          },
          items,
        };
      })
      .filter(Boolean);

    return rows;
  }

  // ─── Reconciliation ─────────────────────────────────────────────────────────

  /**
   * Report drift between `stock_ledger` and `inventory_balances`.
   *
   * WHY THIS EXISTS. `getDepartmentStockMatrix` above reads
   * `inventory_balances` and presents it as "SYSTEM BOOK STOCK". That number
   * is a SNAPSHOT, and a snapshot can only ever be as correct as the last
   * write that touched it. Three separate code paths wrote the ledger without
   * updating the balance (or updated the balance without leaving the ledger
   * row), so for a while the snapshot quietly stopped meaning anything — and
   * because it was never checked against its own source, nothing surfaced the
   * drift until someone noticed the screen disagreed with the database.
   *
   * This is that check. For every (warehouse, item) pair it compares:
   *
   *   ledger net  = Σ over stock_ledger of the signed movement
   *   balance     = inventory_balances.on_hand
   *
   * and reports the difference. It is the detector for the whole class of
   * defect, not just the three instances known today.
   *
   * REPORT-ONLY BY DEFAULT, AND DELIBERATELY SO. Blindly reconciling in
   * either direction is unsafe here, because the two sides are wrong by
   * DIFFERENT amounts and in DIFFERENT directions: balances are overstated by
   * stock that was never reversed off them, while the ledger is understated by
   * rows that were hard-deleted. Picking either side as "the truth" and
   * forcing the other to match would push several warehouses negative. The
   * safe default is therefore to measure and report; writing is opt-in per
   * call and requires an explicit flag in the request, so no scheduled job,
   * no retry and no accidental double-submit can ever move a balance.
   *
   * `minAbsDrift` filters out float noise — a 0.0001 rounding artefact is not
   * drift and reporting it buries the real findings.
   */
  async reconcileBalances(
    companyId: string,
    filter: {
      divisionId?: string;
      warehouseId?: string;
      itemId?: string;
      allowedDivisionIds?: string[];
      minAbsDrift?: number;
      /** MUST be the literal string 'APPLY'. Anything else is a report. */
      apply?: string;
    } = {},
  ): Promise<{
    applied: boolean;
    scannedPairs: number;
    driftPairs: number;
    totalDrift: number;
    negativeAfterApply: number;
    rows: Array<Record<string, any>>;
  }> {
    const minAbsDrift = Number.isFinite(Number(filter.minAbsDrift)) ? Math.abs(Number(filter.minAbsDrift)) : 0.0001;
    // The write path is armed by an explicit, unambiguous confirmation string
    // rather than a boolean, because `?apply=true` is easy to send by accident
    // and impossible to send by accident THIS way.
    const applied = filter.apply === 'APPLY';

    // Ledger net per (warehouse, item). `ledgerBalanceDelta` is the single
    // rule set for "did this row move the balance, and which way?" — scrap is
    // an audit row and contributes nothing, which is exactly what keeps this
    // report honest against rows the balance never saw.
    const params: any[] = [companyId];
    let scopeSql = '';
    if (filter.warehouseId) {
      params.push(filter.warehouseId);
      scopeSql += ` AND sl.warehouse_id = $${params.length}`;
    }
    if (filter.itemId) {
      params.push(filter.itemId);
      scopeSql += ` AND sl.item_id = $${params.length}`;
    }
    if (filter.divisionId && filter.divisionId !== 'ALL') {
      params.push(filter.divisionId);
      scopeSql += ` AND item.division_id = $${params.length}`;
    }
    if (filter.allowedDivisionIds !== undefined) {
      // An EMPTY effective scope must match nothing, never everything.
      params.push(filter.allowedDivisionIds);
      scopeSql += filter.allowedDivisionIds.length
        ? ` AND item.division_id = ANY($${params.length}::uuid[])`
        : ' AND 1 = 0';
    }

    const ledgerRows: Array<Record<string, any>> = await this.dataSource.query(
      `SELECT sl.warehouse_id, sl.item_id,
              SUM(CASE
                    WHEN sl.transaction_type = 'PRODUCTION_SCRAP' THEN 0
                    WHEN sl.transaction_type = 'PRODUCTION_REVERSAL'
                         AND COALESCE(sl.notes, '') ~ '^Reversal of PRODUCTION_SCRAP' THEN 0
                    WHEN sl.direction = 'OUT' THEN -sl.quantity
                    ELSE sl.quantity
                  END) AS ledger_net,
              COUNT(*)::int AS ledger_rows
         FROM stock_ledger sl
         JOIN items item ON item.id = sl.item_id
        WHERE sl.company_id = $1${scopeSql}
        GROUP BY sl.warehouse_id, sl.item_id`,
      params,
    );

    const balanceParams: any[] = [companyId];
    let balanceScope = '';
    if (filter.warehouseId) {
      balanceParams.push(filter.warehouseId);
      balanceScope += ` AND ib.warehouse_id = $${balanceParams.length}`;
    }
    if (filter.itemId) {
      balanceParams.push(filter.itemId);
      balanceScope += ` AND ib.item_id = $${balanceParams.length}`;
    }
    if (filter.divisionId && filter.divisionId !== 'ALL') {
      balanceParams.push(filter.divisionId);
      balanceScope += ` AND item.division_id = $${balanceParams.length}`;
    }
    if (filter.allowedDivisionIds !== undefined) {
      balanceParams.push(filter.allowedDivisionIds);
      balanceScope += filter.allowedDivisionIds.length
        ? ` AND item.division_id = ANY($${balanceParams.length}::uuid[])`
        : ' AND 1 = 0';
    }

    const balanceRows: Array<Record<string, any>> = await this.dataSource.query(
      `SELECT ib.warehouse_id, ib.item_id, ib.on_hand, ib.status, ib.uom_id,
              (SELECT COUNT(*)::int FROM inventory_balances dup
                WHERE dup.company_id = ib.company_id
                  AND dup.item_id = ib.item_id
                  AND dup.warehouse_id = ib.warehouse_id) AS balance_rows
         FROM inventory_balances ib
         JOIN items item ON item.id = ib.item_id
        WHERE ib.company_id = $1${balanceScope}`,
      balanceParams,
    );

    const byKey = new Map<string, Record<string, any>>();

    for (const r of ledgerRows) {
      byKey.set(pairKey(r.warehouse_id, r.item_id), {
        warehouseId: r.warehouse_id,
        itemId: r.item_id,
        ledgerNet: Number(r.ledger_net) || 0,
        ledgerRows: r.ledger_rows,
        balanceOnHand: 0,
        balanceRows: 0,
        // The balance row's OWN uom, not the item's base UOM: the correction
        // has to be written in the unit the row was already tracked in, or it
        // forks the quantity rather than fixing it.
        uomId: null as string | null,
      });
    }
    for (const r of balanceRows) {
      const k = pairKey(r.warehouse_id, r.item_id);
      const existing = byKey.get(k);
      const onHand = Number(r.on_hand) || 0;
      if (existing) {
        existing.balanceOnHand += onHand;
        existing.balanceRows = r.balance_rows;
        existing.uomId = existing.uomId ?? r.uom_id ?? null;
      } else {
        // A balance with NO ledger behind it is the tell-tale of the defect:
        // stock on the books with no movement that can justify it.
        byKey.set(k, {
          warehouseId: r.warehouse_id,
          itemId: r.item_id,
          ledgerNet: 0,
          ledgerRows: 0,
          balanceOnHand: onHand,
          balanceRows: r.balance_rows,
          uomId: r.uom_id ?? null,
        });
      }
    }

    const detail = await this.loadReconcileDetail(
      companyId,
      [...byKey.values()].map((e) => ({ warehouseId: e.warehouseId, itemId: e.itemId })),
    );

    const rows: Array<Record<string, any>> = [];
    let totalDrift = 0;
    let driftPairs = 0;
    let negativeAfterApply = 0;
    let scannedPairs = 0;

    for (const entry of byKey.values()) {
      const drift = Number((entry.balanceOnHand - entry.ledgerNet).toFixed(4));
      if (Math.abs(drift) < minAbsDrift) continue;

      scannedPairs += 1;
      driftPairs += 1;
      totalDrift += drift;

      const meta: { itemCode?: string | null; itemName?: string | null; warehouseCode?: string | null; warehouseName?: string | null; uomId?: string | null } =
        detail.get(pairKey(entry.warehouseId, entry.itemId)) ?? {};
      rows.push({
        ...entry,
        ...meta,
        drift,
        // Two distinct root causes, and they need different repairs:
        //  - positive drift: the balance is ahead of the journal (unreversed
        //    delete, or a balance write with no ledger row);
        //  - negative drift: the journal is ahead of the balance (hard-deleted
        //    ledger rows, or a clamp that discarded a negative).
        direction: drift > 0 ? 'BALANCE_OVERSTATED' : 'LEDGER_OVERSTATED',
      });

      // Applying needs exactly one balance row (otherwise "the balance" is
      // ambiguous and the fix would have to pick one) and a UOM to write in.
      // Both are reported rather than assumed.
      if (applied && entry.balanceRows === 1 && entry.uomId) {
        const after = Number((entry.balanceOnHand - drift).toFixed(4));
        if (after < 0) negativeAfterApply += 1;
        await this.inventoryBalanceService.updateBalance(
          companyId,
          entry.itemId,
          entry.warehouseId,
          null,
          null,
          entry.uomId,
          Math.abs(drift),
          drift > 0 ? 'OUT' : 'IN',
          undefined,
          true,
        );
      }
    }

    rows.sort((a, b) => Math.abs(b.drift) - Math.abs(a.drift));

    if (applied && driftPairs) {
      this.logger.warn(
        `Reconciliation APPLIED to ${driftPairs} pair(s) for company ${companyId} ` +
          `(net ${totalDrift}). ${negativeAfterApply} went negative — investigate before ` +
          'trusting any report built on these balances.',
      );
    }

    return { applied, scannedPairs, driftPairs, totalDrift, negativeAfterApply, rows };
  }

  /**
   * Human-readable context for a set of (warehouse, item) pairs, so a drift
   * row names the item and warehouse rather than leaving two UUIDs to be
   * looked up by hand — which is how a drift report ends up never being read.
   *
   * Also surfaces duplicate balance rows, which are their own defect: the
   * report sums them, so a pair showing `balanceRows > 1` will drift for a
   * reason that has nothing to do with the ledger.
   */
  private async loadReconcileDetail(
    companyId: string,
    pairs: Array<{ warehouseId: string; itemId: string }>,
  ): Promise<Map<string, { itemCode: string; itemName: string; warehouseCode: string; warehouseName: string; uomId: string }>> {
    const out = new Map<
      string,
      { itemCode: string; itemName: string; warehouseCode: string; warehouseName: string; uomId: string }
    >();
    if (!pairs.length) return out;

    const itemIds = [...new Set(pairs.map((p) => p.itemId))];
    const warehouseIds = [...new Set(pairs.map((p) => p.warehouseId))];

    const items = await this.itemRepo
      .createQueryBuilder('i')
      .select(['i.id AS id', 'i.item_code AS "itemCode"', 'i.name AS "itemName"', 'i.base_uom_id AS "uomId"'])
      .where('i.company_id = :companyId', { companyId })
      .andWhere('i.id = ANY(:ids)', { ids: itemIds })
      .getRawMany();
    const warehouses = await this.warehouseRepo
      .createQueryBuilder('w')
      .select(['w.id AS id', 'w.warehouse_code AS "warehouseCode"', 'w.name AS "warehouseName"'])
      .where('w.company_id = :companyId', { companyId })
      .andWhere('w.id = ANY(:ids)', { ids: warehouseIds })
      .getRawMany();

    const itemById = new Map(items.map((i: any) => [i.id, i]));
    const whById = new Map(warehouses.map((w: any) => [w.id, w]));

    for (const p of pairs) {
      const i = itemById.get(p.itemId) ?? {};
      const w = whById.get(p.warehouseId) ?? {};
      out.set(pairKey(p.warehouseId, p.itemId), {
        itemCode: i.itemCode ?? null,
        itemName: i.itemName ?? null,
        warehouseCode: w.warehouseCode ?? null,
        warehouseName: w.warehouseName ?? null,
        uomId: i.uomId ?? null,
      });
    }
    return out;
  }

  /**
   * Update notes / customer / SOC allocation remarks on a stock ledger entry.
   */
  async updateNotes(companyId: string, id: string, notes: string) {
    const entry = await this.ledgerRepo.findOne({
      where: { id, companyId },
    });
    if (!entry) {
      throw new BadRequestException('Transaction record not found.');
    }
    const previousSoc = packingSoc(entry.notes);
    const nextSoc = packingSoc(notes);
    if (normalizeSoc(previousSoc) !== normalizeSoc(nextSoc)
      && (isCustomerPackingSoc(previousSoc) || isCustomerPackingSoc(nextSoc))) {
      throw new BadRequestException('Use the packing allocation workflow to change the SOC.');
    }
    entry.notes = notes;
    await this.ledgerRepo.save(entry);
    return { success: true, message: 'Stock ledger entry updated successfully', data: entry };
  }

  /**
   * Allocate stock from a Safety Stock batch (Opening Stock or Production Entry) to a Customer Order.
   * Handles partial splits cleanly: retains remaining cartons in Safety Stock, and allocates
   * requested cartons to customer with a dedicated production entry and stock ledger row.
   */
  async reassignPackingSoc(
    companyId: string, entryId: string, dto: { targetSoc: string; expectedSoc: string; reason: string },
    actor: Parameters<typeof recordActivityLog>[1]['actor'], divisions?: string[],
  ) {
    const reason = typeof dto.reason === 'string' ? dto.reason.trim() : '';
    if (!reason || reason.length > 500) throw new BadRequestException('Enter a reason of up to 500 characters.');
    if (typeof dto.targetSoc !== 'string' || !isCustomerPackingSoc(dto.targetSoc.trim())) {
      throw new BadRequestException('Select a destination SOC.');
    }
    return this.dataSource.transaction(async (manager) => {
      const [production] = await manager.query(
        `SELECT pe.*, u.code AS uom_code, i.packaging_size
           FROM public.production_entries pe
           LEFT JOIN public.uoms u ON u.id = pe.uom_id JOIN public.items i ON i.id = pe.item_id
          WHERE pe.id = $1 AND pe.company_id = $2 AND pe.is_active AND pe.deleted_at IS NULL
            AND pe.machine_no ILIKE 'HAND-PACK%' FOR UPDATE OF pe`, [entryId, companyId],
      );
      const [opening] = production ? [] : await manager.query(
        `SELECT sl.notes AS remarks, sl.reference_number AS entry_number, sl.item_id,
                sl.quantity AS actual_quantity, i.division_id, i.packaging_size, u.code AS uom_code
           FROM public.stock_ledger sl JOIN public.items i ON i.id = sl.item_id
           LEFT JOIN public.uoms u ON u.id = sl.uom_id
          WHERE sl.id = $1 AND sl.company_id = $2 AND sl.direction = 'IN'
            AND sl.reference_type IN ('PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK')
          FOR UPDATE OF sl`, [entryId, companyId],
      );
      const entry = production ?? opening;
      if (!entry) throw new BadRequestException('Packing entry was not found.');
      assertDivisionInScope(entry.division_id, divisions);
      const oldSoc = packingSoc(entry.remarks);
      if (!isCustomerPackingSoc(oldSoc) || normalizeSoc(oldSoc) !== normalizeSoc(dto.expectedSoc)) {
        throw new BadRequestException('The current SOC has changed. Refresh the packing ledger and try again.');
      }
      if (normalizeSoc(oldSoc) === normalizeSoc(dto.targetSoc)) {
        throw new BadRequestException('Select a different SOC.');
      }
      const [shift] = !production ? [] : await manager.query(
        `SELECT id FROM public.packing_activity_logs WHERE company_id = $1 AND production_entry_id = $2
           AND activity_type = 'SHIFTED_TO_SOC' LIMIT 1`, [companyId, entryId],
      );
      if (!shift && !/SHIFTED FROM SAFETY STOCK|ALLOCATED FROM SAFETY STOCK/i.test(entry.remarks)) {
        throw new BadRequestException('Only packing entries shifted from Safety Stock can be reassigned.');
      }
      if (production) await assertSinglePackingItem(manager, entryId, entry.item_id);
      const orders: Array<{ id: string; company_id: string; order_number: string }> = await manager.query(
        `SELECT id, company_id, order_number FROM erp_sales.sales_orders
          WHERE company_id = $1 AND UPPER(order_number) = ANY($2::text[]) ORDER BY id FOR UPDATE`,
        [companyId, [oldSoc.toUpperCase(), dto.targetSoc.trim().toUpperCase()]],
      );
      const oldOrder = orders.find((order) => normalizeSoc(order.order_number) === normalizeSoc(oldSoc));
      if (oldOrder) {
        const [shippedLine] = await manager.query(
          'SELECT 1 FROM erp_sales.sales_order_items WHERE sales_order_id = $1 AND item_id = $2 AND shipped_quantity > 0 LIMIT 1',
          [oldOrder.id, entry.item_id],
        );
        const dispatched = (await loadNetDispatchedByItem(manager, oldOrder)).get(entry.item_id) ?? 0;
        if (shippedLine || dispatched > 0) {
          throw new BadRequestException('This item has dispatched quantity on the original SOC and cannot be reassigned here.');
        }
      }
      const destination = await requirePackingSoc(manager, companyId, entry.item_id, dto.targetSoc.trim(),
        toGrs(entry.actual_quantity, entry.uom_code, entry.packaging_size) ?? 0, divisions);
      const oldCustomer = String(entry.remarks).match(/\bCustomer:\s*([^|\]\r\n]+)/i)?.[1]?.trim() ?? '';
      const changeTags = (label: string) => label
        .replace(/(\bSOC:\s*)[^|\]\r\n]+/gi, (_, prefix) => prefix + destination.orderNumber + ' ')
        .replace(/(\bCustomer:\s*)[^|\]\r\n]+/gi, (_, prefix) => prefix + destination.customer + ' ')
        .replaceAll('(' + oldSoc + ')', '(' + destination.orderNumber + ')')
        .trim();
      const remarks = changeTags(entry.remarks);
      if (opening) {
        await manager.query('UPDATE public.stock_ledger SET notes = $2 WHERE id = $1', [entryId, remarks]);
      } else {
        await manager.query(
          'UPDATE public.production_entries SET remarks = $1, updated_by = COALESCE($2, updated_by), updated_at = NOW() WHERE id = $3',
          [remarks, actor?.userId ?? null, entryId],
        );
        const receipts = await manager.query(
          `SELECT id, notes FROM public.stock_ledger
            WHERE company_id = $1 AND (reference_id = $2 OR reference_number = $3)
              AND reference_type = 'PRODUCTION_ENTRY' AND transaction_type = 'PRODUCTION_RECEIPT'
              AND notes ILIKE '%SOC:%' FOR UPDATE`,
          [companyId, entryId, entry.entry_number],
        );
        for (const receipt of receipts) {
          if (normalizeSoc(packingSoc(receipt.notes)) === normalizeSoc(oldSoc)) {
            await manager.query('UPDATE public.stock_ledger SET notes = $2 WHERE id = $1',
              [receipt.id, changeTags(receipt.notes)]);
          }
        }
        await manager.query(
          `UPDATE public.packing_activity_logs SET soc_no = $3::text, customer_name = $4::text,
              notes = CASE WHEN $6::text = '' THEN replace(notes, $5::text, $3::text)
                ELSE replace(replace(notes, $5::text, $3::text), $6::text, $4::text) END
            WHERE company_id = $1 AND production_entry_id = $2 AND UPPER(soc_no) = UPPER($5::text)`,
          [companyId, entryId, destination.orderNumber, destination.customer, oldSoc, oldCustomer],
        );
      }
      await recordActivityLog(manager, {
        actor, action: 'PACKING_SOC_REASSIGNED', targetType: opening ? 'stock_ledger' : 'production_entries',
        targetId: entryId, targetName: entry.entry_number,
        details: JSON.stringify({ oldSoc, newSoc: destination.orderNumber, oldCustomer, newCustomer: destination.customer,
          quantity: entry.actual_quantity, uom: entry.uom_code, reason }),
      });
      return { entryNumber: entry.entry_number, oldSoc, orderNumber: destination.orderNumber, customer: destination.customer };
    });
  }

  async allocateSafetyStock(companyId: string, dto: SafetyStockShift, divisions?: string[]) {
    return this.dataSource.transaction((manager) => this.allocateSafetyStockWithin(manager, companyId, dto, divisions));
  }

  private async allocateSafetyStockWithin(
    manager: EntityManager, companyId: string, dto: SafetyStockShift, divisions?: string[],
  ) {
    const { sourceId, isOpeningStock, shiftCartons, shiftDate, packagingStyle, userId } = dto;
    let targetCustomer: string;
    let targetSoc = typeof dto.targetSoc === 'string' ? dto.targetSoc.trim() : '';

    if (!sourceId) throw new BadRequestException('Source batch ID is required.');
    if (!targetSoc) throw new BadRequestException('Target SOC # is required.');
    if (!Number.isFinite(shiftCartons) || shiftCartons <= 0) throw new BadRequestException('Shift cartons must be greater than 0.');

    const shiftDateFormatted = shiftDate || new Date().toISOString().slice(0, 10);

    if (isOpeningStock) {
      const entry = await manager.getRepository(StockLedger).findOne({
        where: { id: sourceId, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!entry || entry.direction !== 'IN'
        || !['PRODUCTION_ITEM_OPEN_STOCK', 'PRODUCTION_STOCK_ADJUSTMENT', 'OPENING_STOCK'].includes(entry.referenceType || '')) {
        throw new BadRequestException('Source opening stock entry not found.');
      }

      const oldNotesGuard = String(entry.notes || '');
      if (
        !/Status:\s*COMPLETED/i.test(oldNotesGuard) &&
        (/WITHOUT[_\s-]*NIPPLE/i.test(oldNotesGuard) || /Pending Nipple:/i.test(oldNotesGuard))
      ) {
        throw new BadRequestException(
          'Incomplete WITHOUT_NIPPLE Safety Stock batches cannot be allocated to a Customer SOC. Complete nipples via "+ Add Nipple" first.',
        );
      }

      const totalPcs = Number(entry.quantity || 0);
      const effectiveTotalCartons = Number(oldNotesGuard.match(/Cartons:\s*([\d.]+)/i)?.[1] || oldNotesGuard.match(/\[([\d.]+)\s*CTN/i)?.[1]) || Math.round(totalPcs / 1440) || 1;
      if (isCustomerPackingSoc(packingSoc(oldNotesGuard)) || shiftCartons > effectiveTotalCartons) {
        throw new BadRequestException('The selected quantity is no longer available in Safety Stock.');
      }
      const [item] = await manager.query('SELECT division_id FROM public.items WHERE id = $1 AND company_id = $2', [entry.itemId, companyId]);
      assertDivisionInScope(item?.division_id, divisions);
      const destination = await requirePackingSoc(manager, companyId, entry.itemId, targetSoc,
        Math.round(shiftCartons * totalPcs / effectiveTotalCartons) / 144, divisions);
      targetCustomer = destination.customer;
      targetSoc = destination.orderNumber;
      const isPartial = shiftCartons < effectiveTotalCartons;

      if (isPartial) {
        const shiftPcs = Math.round(shiftCartons * (totalPcs / effectiveTotalCartons));
        const remainingPcs = Math.max(0, totalPcs - shiftPcs);
        const remainingCartons = effectiveTotalCartons - shiftCartons;
        // GRS and weight come from the batch's own pieces (CS items pack 10.556 GRS/CTN, not 10).
        const remainingGross = Math.round((remainingPcs / 144) * 100) / 100;
        const shiftGross = Math.round((shiftPcs / 144) * 100) / 100;
        const openingWeightKg = Number(String(entry.notes || '').match(/Wt:\s*([\d.]+)\s*Kg/i)?.[1] || 0);
        const shiftWeightKg = totalPcs > 0 && openingWeightKg > 0
          ? Math.round((openingWeightKg * shiftPcs / totalPcs) * 10) / 10
          : 0;

        const oldNotes = String(entry.notes || '');
        const batchMatch = oldNotes.match(/Batch:\s*([^|\]]+)/i);
        const batchNo = batchMatch ? batchMatch[1].trim() : (entry.referenceNumber || 'OPENING');

        // 1. Update original entry to retain remaining cartons in Safety Stock
        let remainingNotes = oldNotes;
        if (remainingNotes.includes('Customer:')) {
          remainingNotes = remainingNotes
            .replace(/Customer:\s*[^|\]]+/i, 'Customer: Safety Stock')
            .replace(/SOC:\s*[^|\]]+/i, 'SOC: SAFETY-STOCK')
            .replace(/\[Customer:[^\]]+\]/i, '[Customer: Safety Stock]')
            .replace(/\[SOC:[^\]]+\]/i, '[SOC: SAFETY-STOCK]');
        }
        remainingNotes = remainingNotes
          .replace(/Cartons:\s*[\d.]+/i, `Cartons: ${remainingCartons}`)
          .replace(/Gross:\s*[\d.]+/i, `Gross: ${remainingGross}`)
          .replace(/\[[\d.]+\s*CTN\s*\/\s*[\d.]+\s*GRS\]/i, `[${remainingCartons} CTN / ${remainingGross} GRS]`);

        entry.quantity = remainingPcs as any;
        entry.notes = remainingNotes;
        await manager.getRepository(StockLedger).save(entry);

        // 2. Insert new stock ledger row for Customer allocation
        const custNotes = `Customer: ${targetCustomer} | SOC: ${targetSoc} | Cartons: ${shiftCartons} | Gross: ${shiftGross} | Batch: ${batchNo} | [Customer: ${targetCustomer}] [SOC: ${targetSoc}] [${shiftCartons} CTN / ${shiftGross} GRS] | [SHIFTED FROM SAFETY STOCK on ${shiftDateFormatted}] to ${targetCustomer} (${targetSoc}) (${shiftCartons} CTN / ${shiftGross} GRS)`;

        await manager.query(`
          INSERT INTO public.stock_ledger (
            id, company_id, transaction_type, transaction_date, item_id, warehouse_id,
            quantity, uom_id, direction, reference_type, reference_number, batch_id,
            notes, created_by, created_at
          ) VALUES (
            gen_random_uuid(), $1, 'OPENING', $2, $3, $4,
            $5, $6, 'IN', 'PRODUCTION_ITEM_OPEN_STOCK', $7, $8,
            $9, $10, NOW()
          )
        `, [
          companyId,
          shiftDateFormatted,
          entry.itemId,
          entry.warehouseId,
          shiftPcs,
          entry.uomId,
          `${entry.referenceNumber || 'POS'}-AL`,
          entry.batchId,
          custNotes,
          userId || null,
        ]);

        return {
          success: true,
          message: `Successfully allocated ${shiftCartons} Cartons to ${targetCustomer} (${targetSoc}); ${remainingCartons} Cartons retained in Safety Stock.`,
          remainingCartons,
          shiftCartons,
        };
      } else {
        // Full allocation of entire opening batch
        const oldNotes = String(entry.notes || '');
        let newNotes = oldNotes;
        if (/Customer:/i.test(newNotes) && /SOC:/i.test(newNotes)) {
          newNotes = newNotes
            .replace(/Customer:\s*[^|\]]+/i, `Customer: ${targetCustomer}`)
            .replace(/SOC:\s*[^|\]]+/i, `SOC: ${targetSoc}`)
            .replace(/\[Customer:[^\]]+\]/i, `[Customer: ${targetCustomer}]`)
            .replace(/\[SOC:[^\]]+\]/i, `[SOC: ${targetSoc}]`);
        } else {
          newNotes = `Customer: ${targetCustomer} | SOC: ${targetSoc} | ${newNotes}`;
        }
        newNotes += ` | [SHIFTED FROM SAFETY STOCK on ${shiftDateFormatted}] to ${targetCustomer} (${targetSoc}) (${shiftCartons} CTN)`;

        entry.notes = newNotes;
        entry.transactionDate = shiftDateFormatted as any;
        await manager.getRepository(StockLedger).save(entry);

        return {
          success: true,
          message: `Successfully shifted entire batch (${shiftCartons} Cartons) to ${targetCustomer} (${targetSoc}).`,
          remainingCartons: 0,
          shiftCartons,
        };
      }
    } else {
      // Production entry batch allocation
      const peRows: any[] = await manager.query(`
        SELECT * FROM public.production_entries WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL
          AND is_active AND machine_no ILIKE 'HAND-PACK%' FOR UPDATE
      `, [sourceId, companyId]);

      if (peRows.length === 0) {
        throw new BadRequestException('Source production entry not found.');
      }
      const pe = peRows[0];
      await assertSinglePackingItem(manager, pe.id, pe.item_id);
      const remarks = String(pe.remarks || '');
      const preservedMode = String(pe.packing_mode || 'FULL_SET');

      // Strictly block WITHOUT_NIPPLE / incomplete batches from being allocated to a Customer SOC
      const isWithoutNippleBatch =
        preservedMode.toUpperCase() === 'WITHOUT_NIPPLE' ||
        (!/Status:\s*COMPLETED/i.test(remarks) &&
          !/Nipple Stock Deducted:/i.test(remarks) &&
          (/WITHOUT[_\s-]*NIPPLE/i.test(remarks) || /Pending Nipple:/i.test(remarks)));

      if (isWithoutNippleBatch) {
        throw new BadRequestException(
          'Incomplete WITHOUT_NIPPLE batches cannot be shifted to a Customer SOC. Please complete nipples via "+ Add Nipple" first.',
        );
      }

      const totalPcs = Number(pe.actual_quantity || 0);
      const effectiveTotalCartons = Number(remarks.match(/Cartons:\s*([\d.]+)/i)?.[1]) || Math.round(totalPcs / 1440) || 1;
      assertDivisionInScope(pe.division_id, divisions);
      if (isCustomerPackingSoc(packingSoc(remarks)) || shiftCartons > effectiveTotalCartons) {
        throw new BadRequestException('The selected quantity is no longer available in Safety Stock.');
      }
      const destination = await requirePackingSoc(manager, companyId, pe.item_id, targetSoc,
        Math.round(shiftCartons * totalPcs / effectiveTotalCartons) / 144, divisions);
      targetCustomer = destination.customer;
      targetSoc = destination.orderNumber;
      const isPartial = shiftCartons < effectiveTotalCartons;

      const batchMatch = remarks.match(/Batch:\s*([^|]+)/i);
      const batchNo = batchMatch ? batchMatch[1].trim() : 'PKG-BATCH';
      const origPackedDate = pe.entry_date
        ? (typeof pe.entry_date === 'string'
          ? String(pe.entry_date).slice(0, 10)
          : new Date(pe.entry_date).toISOString().slice(0, 10))
        : shiftDateFormatted;
      const shiftPcsCalc = Math.round(shiftCartons * (totalPcs / effectiveTotalCartons));
      // GRS and weight come from the batch's own pieces and recorded weight (CS items pack
      // 10.556 GRS/CTN, so "cartons x 10" and a fixed KG per carton were wrong for them).
      const shiftGrossCalc = Math.round((shiftPcsCalc / 144) * 100) / 100;
      const batchWeightKg = Number(remarks.match(/Weight:\s*([\d.]+)\s*KG/i)?.[1] || 0);
      const kgPerPcs = totalPcs > 0 && batchWeightKg > 0 ? batchWeightKg / totalPcs : 0;

      const logShiftActivity = async (targetEntryId: string, entryNo: string | null, loggedBatchNo: string) => {
        const itemRows: any[] = pe.item_id
          ? await manager.query(`SELECT item_code, name FROM public.items WHERE id = $1 LIMIT 1`, [pe.item_id])
          : [];
        const itemCode = itemRows[0]?.item_code || null;
        const itemName = itemRows[0]?.name || null;
        const notes = `Safety Stock -> ${targetCustomer} (${targetSoc}) · ${shiftCartons} CTN (${shiftGrossCalc} GRS) · Originally packed ${origPackedDate}`;
        await manager.query(
          `INSERT INTO public.packing_activity_logs (
            company_id, production_entry_id, source_entry_id, entry_number, batch_no,
            activity_type, activity_date, original_packed_date, item_id, item_code, item_name,
            from_customer, from_soc, customer_name, soc_no, cartons, gross, pcs,
            status, notes, created_by
          ) VALUES (
            $1, $2, $3, $4, $5,
            'SHIFTED_TO_SOC', $6, $7, $8, $9, $10,
            'SAFETY STOCK', 'SAFETY_STOCK', $11, $12, $13, $14, $15,
            'SHIFTED_TO_SOC', $16, $17
          )
          ON CONFLICT (production_entry_id, activity_type, activity_date)
          WHERE production_entry_id IS NOT NULL
          DO UPDATE SET
            customer_name = EXCLUDED.customer_name,
            soc_no = EXCLUDED.soc_no,
            cartons = EXCLUDED.cartons,
            gross = EXCLUDED.gross,
            pcs = EXCLUDED.pcs,
            notes = EXCLUDED.notes`,
          [
            companyId,
            targetEntryId,
            pe.id,
            entryNo,
            loggedBatchNo,
            shiftDateFormatted,
            origPackedDate,
            pe.item_id || null,
            itemCode,
            itemName,
            targetCustomer,
            targetSoc,
            shiftCartons,
            shiftGrossCalc,
            shiftPcsCalc,
            notes,
            userId || null,
          ],
        );
      };

      if (isPartial) {
        const shiftPcs = shiftPcsCalc;
        const remainingPcs = Math.max(0, totalPcs - shiftPcs);
        const remainingCartons = effectiveTotalCartons - shiftCartons;
        const remainingGross = Math.round((remainingPcs / 144) * 100) / 100;
        const shiftGross = shiftGrossCalc;
        const shiftWeightKg = Math.round(shiftPcs * kgPerPcs * 10) / 10;
        const remainingWeightKg = Math.round(remainingPcs * kgPerPcs * 10) / 10;

        // 1. Update original production entry to retain remaining cartons in Safety Stock on its original packing date
        let remainingRemarks = remarks
          .replace(/Customer:\s*[^|]+/i, 'Customer: SAFETY STOCK ')
          .replace(/SOC:\s*[^|]+/i, 'SOC: SAFETY_STOCK ')
          .replace(/Cartons:\s*[\d.]+/i, `Cartons: ${remainingCartons}`)
          .replace(/\(\s*[\d.]+\s*Gross/i, `(${remainingGross} Gross`)
          .replace(/\/\s*[\d.]+\s*PCS/i, `/ ${remainingPcs} PCS`)
          .replace(/Without Nipple:\s*([A-Za-z0-9_-]+)\s*\([\d.]+\s*GRS\)/i, `Without Nipple: $1 (${remainingGross} GRS)`)
          .replace(/Pending Nipple:\s*([A-Za-z0-9_-]+)\s*\([\d.]+\s*GRS(?:\s*\/\s*[\d.]+\s*PCS)?\)/i, `Pending Nipple: $1 (${remainingGross} GRS / ${remainingPcs} PCS)`)
          .replace(/Weight:\s*[\d.]+\s*KG/i, `Weight: ${remainingWeightKg} KG`);

        const lockedFormulaTargetPcs = Math.round((125 + (Math.max(0, Number(pe.overtime_hours) || 0) * (125 / 8))) * 1440);

        await manager.query(`
          UPDATE public.production_entries
          SET actual_quantity = $1, target_quantity = $4, remarks = $2, updated_at = NOW()
          WHERE id = $3
        `, [remainingPcs, remainingRemarks, pe.id, lockedFormulaTargetPcs]);

        await manager.query(`
          UPDATE public.production_entry_items
          SET actual_quantity = $1, target_quantity = $4, remarks = $2, updated_at = NOW()
          WHERE production_entry_id = $3 AND COALESCE(line_number, 1) < 1000
        `, [remainingPcs, remainingRemarks, pe.id, lockedFormulaTargetPcs]);

        // Generate a proper sequential PE-YYYY-XXXXX entry_number so child entries never have NULL entry_number
        const year = new Date().getFullYear();
        const pePrefix = `PE-${year}-`;
        const maxPeRows: any[] = await manager.query(
          `SELECT COALESCE(MAX(CAST(SUBSTRING(entry_number FROM 'PE-[0-9]{4}-([0-9]+)') AS INT)), 0) AS max_no
             FROM public.production_entries
            WHERE company_id = $1 AND entry_number ~ '^PE-[0-9]{4}-[0-9]+$'`,
          [companyId],
        );
        const generatedPeNo = `${pePrefix}${String(Number(maxPeRows?.[0]?.max_no || 0) + 1).padStart(5, '0')}`;

        // 2. Create customer production entry for shifted cartons — keep original packing date so physical output is never double-counted
        const newBatchNo = `${batchNo}-A`;
        const pendingNippleTag = preservedMode === 'WITHOUT_NIPPLE'
          ? (remarks.match(/Pending Nipple:[^|]+/i)?.[0] || '')
          : '';
        const peRemarks = `[HAND PACKING] Batch: ${newBatchNo} | Division: Spoke Division | DivCode: DIV-SPD | SOC: ${targetSoc} | Customer: ${targetCustomer} | Style: ${packagingStyle || 'Customer Box'} | Line: Spoke Boxing & Nipple Station A | OT: 0h | Cartons: ${shiftCartons} (${shiftGross} Gross / ${shiftPcs} PCS) | Weight: ${shiftWeightKg} KG | SpokePackingMode: ${preservedMode}${pendingNippleTag ? ` | ${pendingNippleTag.trim()}` : ''} | Orig. Packed: ${origPackedDate} | [SHIFTED FROM SAFETY STOCK on ${shiftDateFormatted}] | Allocated from Safety Stock (Orig. Batch: ${batchNo})`;

        const newPeInsert: any[] = await manager.query(`
          INSERT INTO public.production_entries (
            id, company_id, entry_number, division_id, section_id, department_id, warehouse_id,
            entry_date, shift_id, machine_no, operator_name, supervisor_name,
            item_id, uom_id, target_quantity, actual_quantity, scrap_quantity,
            running_hours, overtime_hours, downtime_hours, is_active, remarks, packing_mode,
            created_by, created_at, updated_at
          ) VALUES (
            gen_random_uuid(), $1, $2, $3, $4, $5, $6,
            $7, $8, $9, $10, $11,
            $12, $13, $19, $14, 0,
            $15, $20, 0, true, $16, $17, $18, NOW(), NOW()
          ) RETURNING id, entry_number
        `, [
          companyId, generatedPeNo, pe.division_id, pe.section_id, pe.department_id, pe.warehouse_id,
          origPackedDate, pe.shift_id, `HAND-PACK-${newBatchNo}-${Date.now().toString().slice(-6)}`.slice(0, 50),
          pe.operator_name, pe.supervisor_name,
          pe.item_id, pe.uom_id, shiftPcs,
          pe.running_hours ?? 8, peRemarks, preservedMode, userId || null,
          lockedFormulaTargetPcs, Number(pe.overtime_hours) || 0,
        ]);

        const newPeId = newPeInsert[0]?.id;
        const newPeNumber = newPeInsert[0]?.entry_number || generatedPeNo;

        if (newPeId) {
          await manager.query(`
            INSERT INTO public.production_entry_items (
              id, company_id, production_entry_id, line_number, entry_kind, item_id, uom_id,
              target_quantity, actual_quantity, scrap_quantity, remarks, created_at, updated_at
            ) VALUES (
              gen_random_uuid(), $1, $2, 1, 'OUTPUT', $3, $4, $5, $5, 0, $6, NOW(), NOW()
            )
          `, [companyId, newPeId, pe.item_id, pe.uom_id, shiftPcs, peRemarks]);

          // Check parent's net PRODUCTION_RECEIPT in stock_ledger and transfer or credit atomically
          const parentNetRows: any[] = await manager.query(
            `SELECT COALESCE(SUM(CASE WHEN transaction_type = 'PRODUCTION_RECEIPT' THEN quantity
                                      WHEN transaction_type = 'PRODUCTION_REVERSAL' THEN -quantity
                                      ELSE 0 END), 0) AS net_pcs
               FROM public.stock_ledger
              WHERE company_id = $1
                AND item_id = $2
                AND (reference_id = $3 OR reference_number = $4)
                AND transaction_type IN ('PRODUCTION_RECEIPT', 'PRODUCTION_REVERSAL')`,
            [companyId, pe.item_id, pe.id, pe.entry_number || ''],
          );
          const parentNetPcs = Number(parentNetRows?.[0]?.net_pcs || 0);

          if (parentNetPcs >= shiftPcs) {
            await manager.query(`
              INSERT INTO public.stock_ledger (
                id, company_id, transaction_type, transaction_date, item_id, warehouse_id,
                quantity, uom_id, direction, reference_type, reference_id, reference_number,
                notes, created_by, created_at
              ) VALUES (
                gen_random_uuid(), $1, 'PRODUCTION_REVERSAL', $2, $3, $4,
                $5, $6, 'OUT', 'PRODUCTION_ENTRY', $7, $8,
                $9, $10, NOW()
              )
            `, [
              companyId, shiftDateFormatted, pe.item_id, pe.warehouse_id,
              shiftPcs, pe.uom_id, pe.id, pe.entry_number || batchNo,
              `Reversal of PRODUCTION_RECEIPT for Safety Stock partial allocation to ${newPeNumber} (${shiftCartons} CTN)`,
              userId || null,
            ]);
          } else {
            const missingFromBalancePcs = Math.max(0, shiftPcs - Math.max(0, parentNetPcs));
            if (parentNetPcs > 0) {
              await manager.query(`
                INSERT INTO public.stock_ledger (
                  id, company_id, transaction_type, transaction_date, item_id, warehouse_id,
                  quantity, uom_id, direction, reference_type, reference_id, reference_number,
                  notes, created_by, created_at
                ) VALUES (
                  gen_random_uuid(), $1, 'PRODUCTION_REVERSAL', $2, $3, $4,
                  $5, $6, 'OUT', 'PRODUCTION_ENTRY', $7, $8,
                  $9, $10, NOW()
                )
              `, [
                companyId, shiftDateFormatted, pe.item_id, pe.warehouse_id,
                parentNetPcs, pe.uom_id, pe.id, pe.entry_number || batchNo,
                `Reversal of PRODUCTION_RECEIPT for Safety Stock partial allocation to ${newPeNumber}`,
                userId || null,
              ]);
            }
            if (missingFromBalancePcs > 0 && pe.item_id && pe.warehouse_id && pe.uom_id) {
              await this.inventoryBalanceService.updateBalance(
                companyId,
                pe.item_id,
                pe.warehouse_id,
                null,
                null,
                pe.uom_id,
                missingFromBalancePcs,
                'IN',
                manager,
              );
            }
          }

          await manager.query(`
            INSERT INTO public.stock_ledger (
              id, company_id, transaction_type, transaction_date, item_id, warehouse_id,
              quantity, uom_id, direction, reference_type, reference_id, reference_number,
              notes, created_by, created_at
            ) VALUES (
              gen_random_uuid(), $1, 'PRODUCTION_RECEIPT', $2, $3, $4,
              $5, $6, 'IN', 'PRODUCTION_ENTRY', $7, $8,
              $9, $10, NOW()
            )
          `, [
            companyId, origPackedDate, pe.item_id, pe.warehouse_id,
            shiftPcs, pe.uom_id, newPeId, newPeNumber, peRemarks, userId || null,
          ]);

          await logShiftActivity(newPeId, newPeNumber, newBatchNo);
        }

        return {
          success: true,
          message: `Successfully allocated ${shiftCartons} Cartons to ${targetCustomer} (${targetSoc}); ${remainingCartons} Cartons retained in Safety Stock.`,
          remainingCartons,
          shiftCartons,
        };
      } else {
        // Full transfer of production entry batch — preserve original packing metadata, packing_mode, and original entry_date
        let peRemarks = remarks
          .replace(/Customer:\s*[^|\]]+/i, `Customer: ${targetCustomer}`)
          .replace(/SOC:\s*[^|\]]+/i, `SOC: ${targetSoc}`)
          .replace(/Style:\s*[^|\]]+/i, `Style: ${packagingStyle || 'Customer Box'}`);
        if (!/Customer:/i.test(peRemarks) || !/SOC:/i.test(peRemarks)) {
          peRemarks = `[HAND PACKING] Batch: ${batchNo} | Customer: ${targetCustomer} | SOC: ${targetSoc} | Style: ${packagingStyle || 'Customer Box'} | Cartons: ${shiftCartons} (${shiftGrossCalc} Gross / ${shiftPcsCalc} PCS)`;
        }
        if (!/Orig\.\s*Packed:/i.test(peRemarks)) {
          peRemarks += ` | Orig. Packed: ${origPackedDate}`;
        }
        peRemarks = peRemarks.replace(/\|?\s*\[SHIFTED FROM SAFETY STOCK[^\]]*\]/gi, '').trim();
        peRemarks += ` | [SHIFTED FROM SAFETY STOCK on ${shiftDateFormatted}] | Allocated from Safety Stock`;

        await manager.query(`
          UPDATE public.production_entries
          SET remarks = $1, updated_at = NOW()
          WHERE id = $2
        `, [peRemarks, pe.id]);

        await manager.query(`
          UPDATE public.stock_ledger
          SET notes = $1
          WHERE (reference_id = $2 OR reference_number = $3)
            AND reference_type = 'PRODUCTION_ENTRY'
            AND transaction_type = 'PRODUCTION_RECEIPT'
        `, [peRemarks, pe.id, pe.entry_number || '']);

        // Idempotently ensure the shifted FULL_SET entry has its FG receipt posted in stock_ledger & inventory_balances
        if (pe.item_id && pe.warehouse_id && pe.uom_id && totalPcs > 0) {
          const existingNetRows: any[] = await manager.query(
            `SELECT COALESCE(SUM(CASE WHEN transaction_type = 'PRODUCTION_RECEIPT' THEN quantity
                                      WHEN transaction_type = 'PRODUCTION_REVERSAL' THEN -quantity
                                      ELSE 0 END), 0) AS net_pcs
               FROM public.stock_ledger
              WHERE company_id = $1
                AND item_id = $2
                AND (reference_id = $3 OR reference_number = $4)
                AND transaction_type IN ('PRODUCTION_RECEIPT', 'PRODUCTION_REVERSAL')`,
            [companyId, pe.item_id, pe.id, pe.entry_number || ''],
          );
          const existingNetPcs = Number(existingNetRows?.[0]?.net_pcs || 0);
          const missingPcs = Math.max(0, totalPcs - existingNetPcs);
          if (missingPcs > 0) {
            await this.inventoryBalanceService.updateBalance(
              companyId,
              pe.item_id,
              pe.warehouse_id,
              null,
              null,
              pe.uom_id,
              missingPcs,
              'IN',
              manager,
            );
            await manager.query(`
              INSERT INTO public.stock_ledger (
                id, company_id, transaction_type, transaction_date, item_id, warehouse_id,
                quantity, uom_id, direction, reference_type, reference_id, reference_number,
                notes, created_by, created_at
              ) VALUES (
                gen_random_uuid(), $1, 'PRODUCTION_RECEIPT', $2, $3, $4,
                $5, $6, 'IN', 'PRODUCTION_ENTRY', $7, $8,
                $9, $10, NOW()
              )
            `, [
              companyId, origPackedDate, pe.item_id, pe.warehouse_id,
              missingPcs, pe.uom_id, pe.id, pe.entry_number || batchNo, peRemarks, userId || null,
            ]);
          }
        }

        await logShiftActivity(pe.id, pe.entry_number || null, batchNo);

        return {
          success: true,
          message: `Successfully shifted entire batch (${shiftCartons} Cartons) to ${targetCustomer} (${targetSoc}).`,
          remainingCartons: 0,
          shiftCartons,
        };
      }
    }
  }
}
