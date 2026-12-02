import {
  Controller, Get, Post, Patch, Delete, Body, Param, Req, Query, UseGuards, HttpCode, HttpStatus, BadRequestException, NotFoundException, ForbiddenException, UploadedFile, UseInterceptors, HttpException, Logger,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery, ApiConsumes } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { IsNumber, Min, IsOptional, IsString, MaxLength, IsDateString } from 'class-validator';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { divisionScopeFromRequest, narrowWhereByDivision } from '../../../common/division-scope.util';
import { StockLedgerService } from '../services/stock-ledger.service';
import { InventoryBalanceService } from '../services/inventory-balance.service';
import { RawMaterialReceivingService, RawMaterialReceiptOverrideContext } from '../services/raw-material-receiving.service';
import { extractAuditActor, isSuperAdministratorRequest } from '../../../common/utils/admin-override.util';
import { ProcurementAuditInterceptor } from '../../procurement/interceptors/procurement-audit.interceptor';
import { CreateRawMaterialReceiptDto, CreateRawMaterialReturnDto, UpdateRawMaterialReceiptDto, UpdateRawMaterialReturnDto, RawMaterialReceivingReportQuery, WhatsAppReceiptShareDto } from '../dto/raw-material-receiving.dto';
import { Division, Section, Department } from '../../organization/entities';
import { Warehouse } from '../../organization/entities/warehouse.entity';
import { Item } from '../../item/entities/item.entity';
import { Uom } from '../../item/entities/uom.entity';
import { StockLedger } from '../entities';
import { IsUUID } from '../../../common/uuid-loose.validator';

class CreateInventoryReceiptDto {
  @IsUUID('loose')
  itemId!: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  quantity!: number;

  @IsUUID('loose')
  uomId!: string;

  @IsUUID('loose')
  divisionId!: string;

  @IsUUID('loose')
  sectionId!: string;

  @IsUUID('loose')
  departmentId!: string;

  @IsUUID('loose')
  warehouseId!: string;

  @IsOptional()
  @IsDateString()
  receiptDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

class CreateInventoryReturnDto {
  @IsUUID('loose')
  itemId!: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  quantity!: number;

  @IsUUID('loose')
  uomId!: string;

  @IsUUID('loose')
  divisionId!: string;

  @IsUUID('loose')
  sectionId!: string;

  @IsUUID('loose')
  departmentId!: string;

  @IsUUID('loose')
  warehouseId!: string;

  @IsOptional()
  @IsDateString()
  returnDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

class UpdateInventoryReceiptDto {
  @IsUUID('loose')
  itemId!: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  quantity!: number;

  @IsUUID('loose')
  uomId!: string;

  @IsUUID('loose')
  divisionId!: string;

  @IsUUID('loose')
  sectionId!: string;

  @IsUUID('loose')
  departmentId!: string;

  @IsUUID('loose')
  warehouseId!: string;

  @IsOptional()
  @IsDateString()
  transactionDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

/**
 * Raw Material Receiving — a thin, org-scoped stock-in that reuses the existing
 * stock ledger + inventory balance architecture (never a second inventory system).
 * Division / Section / Department are REQUIRED so the receiving is traceable by
 * organizational production area, and are validated against the org hierarchy.
 *
 * POST /api/v1/inventory/receipts
 *   → validate org hierarchy (division→section→department)
 *   → StockLedgerService.create(direction IN, transactionType RECEIPT, org ids)
 *   → InventoryBalanceService.updateBalance(direction IN)
 *
 * POST /api/v1/inventory/receipts/return
 *   → validate org hierarchy + available stock
 *   → atomic: StockLedgerService.create(direction OUT, transactionType RETURN_OUT, org ids)
 *   → InventoryBalanceService.updateBalance(direction OUT) inside the same transaction
 *
 * PROMPT #26 — every handler on this controller is division-sensitive, so
 * `DivisionScopeGuard` runs (layer 4 of the guard chain) and each handler
 * forwards the SERVER-resolved scope into the service via
 * `this.divisionScope(req)`. A client can therefore never widen its own view
 * by editing `?divisionId=…`, a body field, localStorage, or route params.
 */
@ApiTags('inventory receipt')
@Controller('inventory/receipts')
@UseInterceptors(ProcurementAuditInterceptor)
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class InventoryReceiptController {
  constructor(
    private readonly ledgerService: StockLedgerService,
    private readonly balanceService: InventoryBalanceService,
    private readonly rawMaterialService: RawMaterialReceivingService,
    @InjectRepository(Division)
    private readonly divisionRepo: Repository<Division>,
    @InjectRepository(Section)
    private readonly sectionRepo: Repository<Section>,
    @InjectRepository(Department)
    private readonly departmentRepo: Repository<Department>,
    @InjectRepository(Warehouse)
    private readonly warehouseRepo: Repository<Warehouse>,
    @InjectRepository(Item)
    private readonly itemRepo: Repository<Item>,
    @InjectRepository(Uom)
    private readonly uomRepo: Repository<Uom>,
    @InjectRepository(StockLedger)
    private readonly ledgerRepo: Repository<StockLedger>,
  ) {}

  private getCompanyId(req: any): string {
    const companyId = req.erpUser?.defaultCompanyId || req.orgScopes?.[0]?.companyId;
    if (!companyId) {
      throw new BadRequestException('No company scope found. Set a default company or assign an org scope.');
    }
    return companyId;
  }

  /**
   * PROMPT #26 — the effective division scope the guard chain resolved for this
   * request. Deliberately reads ONLY from `request.allowedDivisionIds` (server
   * derived), never from the body/query, so a tampered `?divisionId=` cannot
   * change what the service filters with.
   *
   * `undefined` = unrestricted (SUPER_ADMIN / company-wide scope) => no filter.
   * `[]`        = deny-all => service query matches nothing.
   */
  private divisionScope(req: any): string[] | undefined {
    return divisionScopeFromRequest(req);
  }

  /**
   * Reject a body/query division reference that is outside the caller's scope.
   * Used by the legacy single-item ledger endpoints below, which validate the
   * org hierarchy inline instead of going through `RawMaterialReceivingService`.
   */
  private assertDivisionInScope(req: any, divisionId: string | null | undefined): void {
    const scope = this.divisionScope(req);
    if (scope === undefined) return;
    if (!divisionId || scope.length === 0 || !scope.includes(divisionId)) {
      throw new ForbiddenException('You do not have access to this division.');
    }
  }

  /** Super Administrator override authority (server-derived) for over-receipts. */
  private async receiptOverrideContext(req: any): Promise<RawMaterialReceiptOverrideContext> {
    return {
      isSuperAdmin: await isSuperAdministratorRequest(req, this.divisionRepo.manager),
      actor: extractAuditActor(req),
    };
  }

  private async validateOrg(divisionId: string, sectionId: string, departmentId: string, companyId: string): Promise<void> {
    const division = await this.divisionRepo.findOne({ where: { id: divisionId, companyId } });
    if (!division) throw new NotFoundException(`Division '${divisionId}' not found in this company.`);
    if (division.status !== 'ACTIVE') throw new BadRequestException('Division is not ACTIVE.');

    const section = await this.sectionRepo.findOne({ where: { id: sectionId } });
    if (!section) throw new NotFoundException(`Section '${sectionId}' not found.`);
    if (section.divisionId !== divisionId) {
      throw new BadRequestException(`Section does not belong to the selected Division.`);
    }

    const department = await this.departmentRepo.findOne({ where: { id: departmentId } });
    if (!department) throw new NotFoundException(`Department '${departmentId}' not found.`);
    if (department.sectionId && department.sectionId !== sectionId) {
      throw new BadRequestException(`Department does not belong to the selected Section.`);
    }
    if (department.divisionId && department.divisionId !== divisionId) {
      throw new BadRequestException(`Department does not belong to the selected Division.`);
    }
  }

  /**
   * Raw Material classification enforcement for the Receiving / Return workflow.
   * The Item Master record is the authoritative source: the item must exist,
   * be ACTIVE, be classified as RAW_MATERIAL, belong to the company, and —
   * when the item carries an organizational assignment — match the selected
   * Division → Section → Department hierarchy.
   */
  private async validateRawMaterialItem(
    itemId: string,
    companyId: string,
    divisionId: string,
    sectionId: string,
    departmentId: string,
  ): Promise<Item> {
    const item = await this.itemRepo.findOne({ where: { id: itemId, companyId } });
    if (!item) throw new NotFoundException(`Item '${itemId}' not found in this company.`);
    if (item.status !== 'ACTIVE') throw new BadRequestException('Item is not ACTIVE.');
    if (item.itemType !== 'RAW_MATERIAL') {
      throw new BadRequestException(
        `Item '${item.itemCode}' is classified as ${item.itemType} and is not a Raw Material. Only RAW MATERIAL items can be received or returned.`,
      );
    }
    if (item.divisionId && item.divisionId !== divisionId) {
      throw new BadRequestException(`Item '${item.itemCode}' does not belong to the selected Division.`);
    }
    if (item.sectionId && item.sectionId !== sectionId) {
      throw new BadRequestException(`Item '${item.itemCode}' does not belong to the selected Section.`);
    }
    if (item.departmentId && item.departmentId !== departmentId) {
      throw new BadRequestException(`Item '${item.itemCode}' does not belong to the selected Department.`);
    }
    return item;
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.opening_stock.create')
  @ApiOperation({ summary: 'Raw material receiving — posts a real inventory stock IN' })
  async create(@Body() dto: CreateInventoryReceiptDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    this.assertDivisionInScope(req, dto.divisionId);
    await this.validateOrg(dto.divisionId, dto.sectionId, dto.departmentId, companyId);
    await this.validateRawMaterialItem(dto.itemId, companyId, dto.divisionId, dto.sectionId, dto.departmentId);
    const ledger = await this.ledgerService.create({
      companyId,
      transactionType: 'RECEIPT',
      transactionDate: dto.receiptDate ? new Date(dto.receiptDate) : new Date(),
      itemId: dto.itemId,
      warehouseId: dto.warehouseId,
      quantity: dto.quantity,
      uomId: dto.uomId,
      direction: 'IN',
      referenceType: 'RECEIPT',
      referenceNumber: dto.reference ?? undefined,
      notes: dto.notes ?? 'Raw material receiving',
      createdBy: req.erpUser?.id ?? undefined,
      divisionId: dto.divisionId,
      sectionId: dto.sectionId,
      departmentId: dto.departmentId,
    });
    await this.balanceService.updateBalance(
      companyId, dto.itemId, dto.warehouseId, null, null, dto.uomId, dto.quantity, 'IN',
    );
    return { success: true, data: ledger };
  }

  @Post('return')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.adjustment.create')
  @ApiOperation({ summary: 'Raw material return — posts a real inventory stock OUT (atomic)' })
  async createReturn(@Body() dto: CreateInventoryReturnDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    this.assertDivisionInScope(req, dto.divisionId);
    await this.validateOrg(dto.divisionId, dto.sectionId, dto.departmentId, companyId);
    await this.validateRawMaterialItem(dto.itemId, companyId, dto.divisionId, dto.sectionId, dto.departmentId);

    const warehouse = await this.warehouseRepo.findOne({ where: { id: dto.warehouseId, companyId } });
    if (!warehouse) throw new NotFoundException(`Warehouse '${dto.warehouseId}' not found in this company.`);
    if (warehouse.status !== 'ACTIVE') throw new BadRequestException('Warehouse is not ACTIVE.');

    const uom = await this.uomRepo.findOne({ where: { id: dto.uomId } });
    if (!uom) throw new NotFoundException(`UOM '${dto.uomId}' not found.`);

    const available = await this.balanceService.getAvailableStock(
      companyId, dto.itemId, dto.warehouseId, undefined, undefined,
    );
    if (Number(dto.quantity) > available) {
      throw new BadRequestException(
        `Insufficient available stock for this raw material in the selected warehouse. Available: ${available}, requested: ${dto.quantity}.`,
      );
    }

    const result = await this.ledgerRepo.manager.transaction(async (manager) => {
      const ledger = await this.ledgerService.create({
        companyId,
        transactionType: 'RETURN_OUT',
        transactionDate: dto.returnDate ? new Date(dto.returnDate) : new Date(),
        itemId: dto.itemId,
        warehouseId: dto.warehouseId,
        quantity: dto.quantity,
        uomId: dto.uomId,
        direction: 'OUT',
        referenceType: 'RETURN_OUT',
        referenceNumber: dto.reference ?? undefined,
        notes: dto.reason ?? 'Raw material return',
        createdBy: req.erpUser?.id ?? undefined,
        divisionId: dto.divisionId,
        sectionId: dto.sectionId,
        departmentId: dto.departmentId,
      }, manager);
      await this.balanceService.updateBalance(
        companyId, dto.itemId, dto.warehouseId, null, null, dto.uomId, dto.quantity, 'OUT', manager,
      );
      return ledger;
    });

    return { success: true, data: result };
  }

  /**
   * ─────────────────────────────────────────────────────────────────────────
   * Multi-item Raw Material Receiving / Return (Production workflow)
   * Header + lines model with Gate Pass Weight vs Received Weight tracking.
   * Stock movements post to the SAME stock ledger / inventory balances.
   * ─────────────────────────────────────────────────────────────────────────
   */

  @Get('gate-pass/form-data')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view', 'manufacturing.material_receiving.create', 'manufacturing.material_return.create')
  @ApiOperation({ summary: 'Form reference data for the multi-item receiving/return form' })
  async getGatePassFormData(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.getFormReferenceData(companyId, this.divisionScope(req));
    return { success: true, data };
  }

  @Get('po-fulfillment/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view')
  @ApiOperation({ summary: 'Get PO blanket fulfillment progress and remaining balance' })
  async getPoFulfillment(@Param('id') poId: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.getPoFulfillment(companyId, poId);
    return { success: true, data };
  }

  @Post('gate-pass')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.create')
  @ApiOperation({ summary: 'Create a multi-item raw material receipt (Gate Pass). Posts stock IN for received quantities only.' })
  async createMultiReceipt(@Body() dto: CreateRawMaterialReceiptDto, @Req() req: any) {
    try {
      const companyId = this.getCompanyId(req);
      // Defence in depth: `DivisionScopeGuard` already rejects an out-of-scope
      // body `divisionId`, and `RawMaterialReceivingService.createReceipt` asserts
      // it again. Re-checking here means the controller boundary is self-defending
      // even if the guard chain is ever reordered.
      this.assertDivisionInScope(req, dto.divisionId);
      const data = await this.rawMaterialService.createReceipt(
        companyId, dto, req.erpUser?.id, this.divisionScope(req), await this.receiptOverrideContext(req),
      );
      const alreadyProcessed = (data as any)?.alreadyProcessed === true;
      return {
        success: true,
        data,
        ...(alreadyProcessed
          ? { alreadyProcessed: true, message: 'Gate Pass already processed in inventory. No duplicate posting was created.' }
          : {}),
      };
    } catch (err: any) {
      if (err instanceof HttpException) throw err;
      Logger.error(`[InventoryReceiptController] Gate pass creation failed: ${err.message}`, err.stack);
      throw new BadRequestException(err?.message || 'Failed to save raw material receipt.');
    }
  }

  @Get('gate-pass')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view')
  @ApiOperation({ summary: 'List multi-item raw material receipts' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'gatePassNo', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  async listMultiReceipts(
    @Req() req: any,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('status') status?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('gatePassNo') gatePassNo?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const result = await this.rawMaterialService.findAllReceipts(
      companyId,
      {
        page: Number(page) || 1,
        limit: Number(limit) || 20,
        status,
        divisionId,
        sectionId,
        departmentId,
        warehouseId,
        gatePassNo,
        dateFrom,
        dateTo,
      },
      this.divisionScope(req),
    );
    return { success: true, ...result };
  }

  @Get('gate-pass/audit-summary')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view')
  @ApiOperation({ summary: 'Get item-wise & KPI audit summary for Raw Material Receiving with separate Opening Stock and strict GP Received reconciliation' })
  async getGatePassAuditSummary(
    @Req() req: any,
    @Query('status') status?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('gatePassNo') gatePassNo?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.getGatePassAuditSummary(
      companyId,
      {
        status,
        divisionId,
        sectionId,
        departmentId,
        warehouseId,
        gatePassNo,
        dateFrom,
        dateTo,
      },
      this.divisionScope(req),
    );
    return { success: true, data };
  }

  @Get('gate-pass/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view')
  @ApiOperation({ summary: 'Receipt detail with lines + ledger entries' })
  async getMultiReceipt(@Param('id') id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.findReceiptById(companyId, id, this.divisionScope(req));
    return { success: true, data };
  }

  @Get('gate-pass/:id/inventory')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.view')
  @ApiOperation({ summary: 'READ-ONLY current inventory (on-hand/reserved/available) for every item received in a receipt, from the existing inventory_balances source of truth' })
  async getReceiptInventory(@Param('id') id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.getReceiptInventory(companyId, id, this.divisionScope(req));
    return { success: true, data };
  }

  @Patch('gate-pass/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.update')
  @ApiOperation({ summary: 'Update a multi-item receipt (delta-based stock handling)' })
  async updateMultiReceipt(@Param('id') id: string, @Body() dto: UpdateRawMaterialReceiptDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.updateReceipt(
      id, companyId, dto, req.erpUser?.id, this.divisionScope(req), await this.receiptOverrideContext(req),
    );
    return { success: true, data, message: 'Receipt updated successfully.' };
  }

  @Delete('gate-pass/:id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.delete')
  @ApiOperation({ summary: 'Delete a multi-item receipt — reverses posted stock atomically' })
  async removeMultiReceipt(@Param('id') id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    await this.rawMaterialService.removeReceipt(id, companyId, this.divisionScope(req), req.erpUser?.id);
    return { success: true, message: 'Receipt deleted and inventory balance reversed.' };
  }

  @Post('gate-pass/:id/documents')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.update')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a photo (PHOTO) or supporting document (ATTACHMENT) for a receipt' })
  async uploadReceiptDocument(
    @Param('id') id: string,
    @UploadedFile() file: any,
    @Req() req: any,
    @Body('kind') kind?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.addReceiptDocument(
      companyId, id, kind === 'PHOTO' ? 'PHOTO' : 'ATTACHMENT', file, req.erpUser?.id, this.divisionScope(req),
    );
    return { success: true, data };
  }

  @Get('gate-pass/:id/documents')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view')
  @ApiOperation({ summary: 'List photos/attachments for a receipt' })
  async listReceiptDocuments(@Param('id') id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.listReceiptDocuments(companyId, id, this.divisionScope(req));
    return { success: true, data };
  }

  @Delete('gate-pass/:id/documents/:docId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.update')
  @ApiOperation({ summary: 'Remove a receipt document and delete its stored file' })
  async removeReceiptDocument(
    @Param('id') id: string,
    @Param('docId') docId: string,
    @Req() req: any,
  ) {
    const companyId = this.getCompanyId(req);
    await this.rawMaterialService.removeReceiptDocument(companyId, id, docId, this.divisionScope(req));
    return { success: true, message: 'Document removed.' };
  }

  @Post('gate-pass/:id/whatsapp-share')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view')
  @ApiOperation({ summary: 'Share receipt details via the real WhatsApp provider when configured; otherwise signals unconfigured for a manual wa.me fallback' })
  async shareReceiptWhatsApp(
    @Param('id') id: string,
    @Body() dto: WhatsAppReceiptShareDto,
    @Req() req: any,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.shareReceiptWhatsApp(
      companyId, id, dto, req.erpUser?.id, this.divisionScope(req),
    );
    return { success: true, data };
  }

  @Get('material-balances')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view')
  @ApiOperation({ summary: 'Get current balances and production usage for all raw materials' })
  async getRawMaterialsStockAndUsage(
    @Query('warehouseId') warehouseId: string | undefined,
    @Req() req: any,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.getRawMaterialsStockAndUsage(
      companyId, warehouseId, this.divisionScope(req),
    );
    return { success: true, data };
  }

  @Get('items/:itemId/ledger')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.view')
  @ApiOperation({ summary: 'Get stock movement ledger history for an item' })
  async getItemLedgerHistory(
    @Param('itemId') itemId: string,
    @Query('warehouseId') warehouseId: string | undefined,
    @Req() req: any,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.getItemLedgerHistory(
      companyId, itemId, warehouseId, this.divisionScope(req),
    );
    return { success: true, data };
  }

  @Post('return-multi')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.create')
  @ApiOperation({ summary: 'Create a multi-item raw material return. Posts stock OUT (atomic).' })
  async createMultiReturn(@Body() dto: CreateRawMaterialReturnDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    this.assertDivisionInScope(req, dto.divisionId);
    const data = await this.rawMaterialService.createReturn(
      companyId, dto, req.erpUser?.id, this.divisionScope(req),
    );
    return { success: true, data };
  }

  @Get('returns')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.view')
  @ApiOperation({ summary: 'List raw material returns' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'sourceNo', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  async listMultiReturns(
    @Req() req: any,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('status') status?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('sourceNo') sourceNo?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const result = await this.rawMaterialService.findAllReturns(
      companyId,
      {
        page: Number(page) || 1,
        limit: Number(limit) || 20,
        status,
        divisionId,
        sectionId,
        departmentId,
        warehouseId,
        sourceNo,
        dateFrom,
        dateTo,
      },
      this.divisionScope(req),
    );
    return { success: true, ...result };
  }

  @Get('returns/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.view')
  @ApiOperation({ summary: 'Return detail with lines + ledger entries' })
  async getMultiReturn(@Param('id') id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.findReturnById(companyId, id, this.divisionScope(req));
    return { success: true, data };
  }

  @Patch('returns/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.update')
  @ApiOperation({ summary: 'Update a raw material return (delta-based stock handling)' })
  async updateMultiReturn(@Param('id') id: string, @Body() dto: UpdateRawMaterialReturnDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.updateReturn(id, companyId, dto, req.erpUser?.id, this.divisionScope(req));
    return { success: true, data, message: 'Return updated successfully.' };
  }

  @Delete('returns/:id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.delete')
  @ApiOperation({ summary: 'Delete a raw material return — reverses posted stock atomically' })
  async removeMultiReturn(@Param('id') id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    await this.rawMaterialService.removeReturn(id, companyId, this.divisionScope(req));
    return { success: true, message: 'Return deleted and inventory balance reversed.' };
  }

  @Post('returns/:id/documents')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.update')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a photo (PHOTO) or supporting document (ATTACHMENT) for a return' })
  async uploadReturnDocument(
    @Param('id') id: string,
    @UploadedFile() file: any,
    @Req() req: any,
    @Body('kind') kind?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.addReturnDocument(
      companyId, id, kind === 'PHOTO' ? 'PHOTO' : 'ATTACHMENT', file, req.erpUser?.id, this.divisionScope(req),
    );
    return { success: true, data };
  }

  @Get('returns/:id/documents')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.view')
  @ApiOperation({ summary: 'List photos/attachments for a return' })
  async listReturnDocuments(@Param('id') id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.listReturnDocuments(companyId, id, this.divisionScope(req));
    return { success: true, data };
  }

  @Delete('returns/:id/documents/:docId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.update')
  @ApiOperation({ summary: 'Remove a return document and delete its stored file' })
  async removeReturnDocument(
    @Param('id') id: string,
    @Param('docId') docId: string,
    @Req() req: any,
  ) {
    const companyId = this.getCompanyId(req);
    await this.rawMaterialService.removeReturnDocument(companyId, id, docId, this.divisionScope(req));
    return { success: true, message: 'Document removed.' };
  }

  @Post('returns/:id/whatsapp-share')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_return.view')
  @ApiOperation({ summary: 'Share return details via WhatsApp' })
  async shareReturnWhatsApp(
    @Param('id') id: string,
    @Body() dto: WhatsAppReceiptShareDto,
    @Req() req: any,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.shareReturnWhatsApp(
      companyId, id, dto, req.erpUser?.id, this.divisionScope(req),
    );
    return { success: true, data };
  }

  @Get('report')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.material_receiving.report')
  @ApiOperation({ summary: 'Raw material receiving/return report (Gate Pass vs Received vs Difference) + legacy ledger' })
  @ApiQuery({ type: RawMaterialReceivingReportQuery })
  async getReport(@Req() req: any, @Query() query: RawMaterialReceivingReportQuery) {
    const companyId = this.getCompanyId(req);
    const data = await this.rawMaterialService.getReport(companyId, query, this.divisionScope(req));
    return { success: true, data };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.opening_stock.view', 'inventory.opening_stock.create', 'manufacturing.material_receiving.view', 'manufacturing.material_return.view')
  @ApiOperation({ summary: 'List raw material receiving / return history (real ledger entries)' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'transactionType', required: false })
  @ApiQuery({ name: 'direction', required: false })
  async findAll(
    @Req() req: any,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('transactionType') transactionType?: string,
    @Query('direction') direction?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const result = await this.ledgerService.findAll({
      page: Number(page) || 1,
      limit: Number(limit) || 20,
      companyId,
      transactionType: transactionType || undefined,
      direction: direction || undefined,
      divisionId,
      sectionId,
      departmentId,
    }, this.divisionScope(req));
    return { success: true, ...result };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.adjustment.update', 'manufacturing.material_receiving.update')
  @ApiOperation({ summary: 'Edit a receiving/return transaction — reverses original balance, applies new values (atomic)' })
  async update(@Param('id') id: string, @Body() dto: UpdateInventoryReceiptDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const entry = await this.ledgerService.findOneByCompany(id, companyId);
    if (entry.transactionType !== 'RECEIPT' && entry.transactionType !== 'RETURN_OUT') {
      throw new BadRequestException(`Transaction type '${entry.transactionType}' cannot be edited through this endpoint.`);
    }
    // The stored row must be readable AND the new target division must be writable.
    this.assertDivisionInScope(req, entry.divisionId);
    this.assertDivisionInScope(req, dto.divisionId);

    await this.validateOrg(dto.divisionId, dto.sectionId, dto.departmentId, companyId);
    await this.validateRawMaterialItem(dto.itemId, companyId, dto.divisionId, dto.sectionId, dto.departmentId);

    const warehouse = await this.warehouseRepo.findOne({ where: { id: dto.warehouseId, companyId } });
    if (!warehouse) throw new NotFoundException(`Warehouse '${dto.warehouseId}' not found in this company.`);
    if (warehouse.status !== 'ACTIVE') throw new BadRequestException('Warehouse is not ACTIVE.');

    const uom = await this.uomRepo.findOne({ where: { id: dto.uomId } });
    if (!uom) throw new NotFoundException(`UOM '${dto.uomId}' not found.`);

    const originalDir = entry.direction as 'IN' | 'OUT'; // 'IN' for RECEIPT, 'OUT' for RETURN_OUT
    const result = await this.ledgerRepo.manager.transaction(async (manager) => {
      // Reverse the original balance effect
      const reverseDir = originalDir === 'IN' ? 'OUT' : 'IN';
      await this.balanceService.updateBalance(
        companyId, entry.itemId, entry.warehouseId, null, null, entry.uomId, entry.quantity, reverseDir, manager, true,
      );

      // Update the ledger row (keep id, transactionType, direction, audit fields)
      const updated = await this.ledgerService.update(id, {
        transactionDate: dto.transactionDate ? new Date(dto.transactionDate) : new Date(),
        itemId: dto.itemId,
        warehouseId: dto.warehouseId,
        quantity: dto.quantity,
        uomId: dto.uomId,
        referenceNumber: dto.reference ?? null,
        notes: dto.notes ?? null,
        divisionId: dto.divisionId,
        sectionId: dto.sectionId,
        departmentId: dto.departmentId,
      }, manager);

      // Apply the new balance effect (same direction as original type)
      await this.balanceService.updateBalance(
        companyId, dto.itemId, dto.warehouseId, null, null, dto.uomId, dto.quantity, originalDir, manager,
      );

      return updated;
    });

    return { success: true, data: result, message: 'Transaction updated successfully.' };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.adjustment.delete', 'manufacturing.material_receiving.delete')
  @ApiOperation({ summary: 'Delete a receiving/return transaction — reverses the original balance effect atomically' })
  async remove(@Param('id') id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const entry = await this.ledgerService.findOneByCompany(id, companyId);
    if (entry.transactionType !== 'RECEIPT' && entry.transactionType !== 'RETURN_OUT') {
      throw new BadRequestException(`Transaction type '${entry.transactionType}' cannot be deleted through this endpoint.`);
    }
    this.assertDivisionInScope(req, entry.divisionId);

    await this.ledgerRepo.manager.transaction(async (manager) => {
      const reverseDir = entry.direction === 'IN' ? 'OUT' : 'IN';
      await this.balanceService.updateBalance(
        companyId, entry.itemId, entry.warehouseId, null, null, entry.uomId, entry.quantity, reverseDir, manager, true,
      );
      await this.ledgerService.remove(entry.id, manager);
    });

    return { success: true, message: 'Transaction deleted and inventory balance reversed.' };
  }

  @Get('organization/divisions')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.opening_stock.view', 'inventory.opening_stock.create', 'manufacturing.material_receiving.view', 'manufacturing.material_return.view')
  @ApiOperation({ summary: 'Divisions for the user company scope, narrowed to the caller effective division access' })
  async getDivisions(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.divisionRepo.find({
      where: narrowWhereByDivision({ companyId, isActive: true, status: 'ACTIVE' as any }, 'id', this.divisionScope(req)),
      order: { name: 'ASC' },
    });
    return { success: true, data };
  }

  @Get('organization/sections')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.opening_stock.view', 'inventory.opening_stock.create', 'manufacturing.material_receiving.view', 'manufacturing.material_return.view')
  @ApiOperation({ summary: 'Sections for a division, narrowed to the caller effective division access' })
  @ApiQuery({ name: 'divisionId', required: false })
  async getSections(@Query('divisionId') divisionId: string | undefined, @Req() req: any) {
    const where: any = narrowWhereByDivision({ status: 'ACTIVE' }, 'divisionId', this.divisionScope(req));
    if (divisionId) where.divisionId = divisionId;
    const data = await this.sectionRepo.find({
      where,
      order: { name: 'ASC' },
    });
    return { success: true, data };
  }

  @Get('organization/departments')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.opening_stock.view', 'inventory.opening_stock.create', 'manufacturing.material_receiving.view', 'manufacturing.material_return.view')
  @ApiOperation({ summary: 'Departments for a division and section, narrowed to the caller effective division access' })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  async getDepartments(
    @Query('divisionId') divisionId: string | undefined,
    @Query('sectionId') sectionId: string | undefined,
    @Req() req: any,
  ) {
    const where: any = narrowWhereByDivision({ status: 'ACTIVE' }, 'divisionId', this.divisionScope(req));
    if (divisionId) where.divisionId = divisionId;
    if (sectionId) where.sectionId = sectionId;
    const data = await this.departmentRepo.find({
      where,
      order: { name: 'ASC' },
    });
    return { success: true, data };
  }

  @Get('reference-data')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.opening_stock.view', 'inventory.opening_stock.create', 'manufacturing.material_receiving.view', 'manufacturing.material_return.view')
  @ApiOperation({ summary: 'Warehouses, items, and UOMs for the receiving form' })
  async getReferenceData(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    const [warehouses, items, uoms] = await Promise.all([
      this.warehouseRepo.find({
        where: { companyId, status: 'ACTIVE' as any },
        order: { name: 'ASC' },
      }),
      this.itemRepo.find({
        // Items are company master data: an item with no division assignment
        // belongs to no division, so keeping it cannot leak another division.
        where: narrowWhereByDivision(
          { companyId, status: 'ACTIVE' as any },
          'divisionId',
          this.divisionScope(req),
          { includeUnassigned: true },
        ),
        order: { itemCode: 'ASC' },
        take: 200,
      }),
      this.uomRepo.find({
        where: { status: 'ACTIVE' as any },
        order: { code: 'ASC' },
      }),
    ]);
    return { success: true, data: { warehouses, items, uoms } };
  }

  @Get('raw-materials')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.opening_stock.view', 'inventory.opening_stock.create', 'manufacturing.material_receiving.view', 'manufacturing.material_return.view')
  @ApiOperation({ summary: 'RAW MATERIAL items for the receiving/return item selectors (org + type filtered)' })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async getRawMaterials(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('limit') limit?: number,
  ) {
    const companyId = this.getCompanyId(req);
    const where: any = narrowWhereByDivision(
      { companyId, status: 'ACTIVE', itemType: 'RAW_MATERIAL' },
      'divisionId',
      this.divisionScope(req),
      { includeUnassigned: true },
    );
    if (divisionId) where.divisionId = divisionId;
    if (sectionId) where.sectionId = sectionId;
    if (departmentId) where.departmentId = departmentId;
    const data = await this.itemRepo.find({
      where,
      order: { itemCode: 'ASC' },
      take: Number(limit) || 200,
    });
    return { success: true, data };
  }
}
