import { buildActorContext } from '../../procurement/utils/procurement-actor.util';
import { ProductionEntryActor } from '../services/production-entry.service';
import { ModuleRef } from '@nestjs/core';
import { MaintenancePmService } from '../../maintenance/services/maintenance-pm.service';
import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  UseGuards,
  Optional,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { ProductionEntryService } from '../services';
import { ResolveMachineTargetQueryDto } from '../../machine-target/dto';
import { MachineStatus } from '../entities';
import {
  CreateProductionEntryDto,
  UpdateProductionEntryDto,
  CreateMachineDto,
  CreateDowntimeReasonDto,
  MachineEntryStatusQueryDto,
} from '../dto';

@ApiTags('production/entries')
@Controller('production')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class ProductionEntryController {
  constructor(
    private readonly entryService: ProductionEntryService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  /**
   * Usage-based auto-PM: after production is posted on a machine, raise a
   * Preventive Maintenance job card for any component that reached 100 % of
   * its target life and has auto-raise switched on. Runs after the response
   * is decided and never blocks or fails the production entry.
   */
  private triggerComponentAutoPm(companyId: string, machineId: string | null | undefined, authUserId: string | undefined): void {
    if (!machineId || !authUserId || !this.moduleRef) return;
    let pm: MaintenancePmService | undefined;
    try {
      pm = this.moduleRef.get(MaintenancePmService, { strict: false });
    } catch {
      return;
    }
    if (!pm) return;
    void pm.autoRaiseComponentPm(companyId, machineId, authUserId).catch(() => undefined);
  }

  /** Administrator / Super Administrator context, from the authenticated request only. */
  private async entryActor(req: any): Promise<ProductionEntryActor> {
    const ctx = await buildActorContext(req);
    return { isAdmin: ctx.isAdmin, actor: ctx.actor };
  }

  private getCompanyId(req: any): string {
    const companyId = req.erpUser?.defaultCompanyId || req.orgScopes?.[0]?.companyId;
    return companyId || '7725aa04-a270-4314-9e82-90949cbe7791';
  }

  private getUserId(req: any): string | undefined {
    return req.erpUser?.id;
  }

  /** Division list a service may filter with; `undefined` = unrestricted. */
  private divisions(req: any): string[] | undefined {
    return divisionFilterFromRequest(req.allowedDivisionIds);
  }

  // ─── Daily Production Entries ───────────────────────────────────────────────

  @Get('entries')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'shiftId', required: false })
  @ApiQuery({ name: 'machineNo', required: false })
  @ApiQuery({ name: 'machineId', required: false })
  @ApiQuery({ name: 'itemId', required: false })
  @ApiQuery({ name: 'uomId', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'productionOrderId', required: false })
  @ApiQuery({ name: 'sortBy', required: false })
  @ApiQuery({ name: 'sortDir', required: false, enum: ['ASC', 'DESC'] })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'allDates', required: false })
  @ApiQuery({ name: 'stockView', required: false, description: 'Packing stock only: Without-Nipple and Safety Stock batches' })
  @ApiQuery({ name: 'consolidatePacking', required: false, description: 'One entry per Spoke Packing date, division and shift, with its batches as lines' })
  @ApiOperation({ summary: 'List daily production entries with organization/date/shift/machine/item/UOM/search filters' })
  async findAll(
    @Req() req: any,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('shiftId') shiftId?: string,
    @Query('machineNo') machineNo?: string,
    @Query('machineId') machineId?: string,
    @Query('itemId') itemId?: string,
    @Query('uomId') uomId?: string,
    @Query('search') search?: string,
    @Query('productionOrderId') productionOrderId?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: 'ASC' | 'DESC',
    @Query('status') status?: string,
    @Query('chevronKey') chevronKey?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('allDates') allDates?: string,
    @Query('stockView') stockView?: string,
    @Query('packingSocNo') packingSocNo?: string,
    @Query('consolidatePacking') consolidatePacking?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const result = await this.entryService.findAll(companyId, {
      page: Number(page) || 1,
      limit: limit !== undefined ? Math.min(Number(limit) || 50, 10000) : undefined,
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
      sortDir,
      status,
      chevronKey,
      warehouseId,
      allDates: allDates === 'true' || allDates === '1',
      stockView: stockView === 'true' || stockView === '1',
      packingSocNo,
      consolidatePacking: consolidatePacking === 'true' || consolidatePacking === '1',
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, ...result };
  }

  @Get('entries/report')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.report')
  @ApiOperation({ summary: 'Department-wise production report (target vs actual vs scrap, grouped by UOM)' })
  async report(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('shiftId') shiftId?: string,
    @Query('machineNo') machineNo?: string,
    @Query('machineId') machineId?: string,
    @Query('itemId') itemId?: string,
    @Query('uomId') uomId?: string,
    @Query('productionOrderId') productionOrderId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const result = await this.entryService.getReport(companyId, {
      divisionId, sectionId, departmentId, dateFrom, dateTo, shiftId, machineNo, machineId, itemId, uomId, productionOrderId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, ...result };
  }

  @Get('entries/operator-summary')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiQuery({ name: 'entryDate', required: false, description: 'Single date filter (YYYY-MM-DD)' })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'shiftId', required: false })
  @ApiOperation({ summary: 'Get de-duplicated operator daily overtime and active operator metrics' })
  async getOperatorDailySummary(
    @Req() req: any,
    @Query('entryDate') entryDate?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('departmentId') departmentId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('shiftId') shiftId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const result = await this.entryService.getOperatorDailySummary(companyId, {
      entryDate,
      dateFrom,
      dateTo,
      departmentId,
      divisionId,
      shiftId,
    });
    return { success: true, ...result };
  }

  @Get('entries/dashboard-analytics')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiOperation({ summary: 'Production Dashboard scrap (true KG) and de-duplicated overtime over the full selected period' })
  async dashboardAnalytics(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.entryService.getDashboardAnalytics(companyId, {
      divisionId, sectionId, departmentId, dateFrom, dateTo,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('entries/machine-breakdown')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiQuery({ name: 'machineId', required: true })
  @ApiQuery({ name: 'entryDate', required: true, description: 'Production date (YYYY-MM-DD)' })
  @ApiOperation({ summary: 'Is the machine under breakdown maintenance on the entry date (open breakdown job card / MAINTENANCE status)?' })
  async machineBreakdown(@Req() req: any, @Query('machineId') machineId: string, @Query('entryDate') entryDate: string) {
    const companyId = this.getCompanyId(req);
    const data = await this.entryService.getMachineBreakdownStatus(companyId, machineId, entryDate);
    return { success: true, data };
  }

  @Get('entries/area-breakdowns')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view', 'manufacturing.packing.view')
  @ApiOperation({ summary: 'Machines under breakdown maintenance in a division / section / department on the entry date' })
  async areaBreakdowns(
    @Req() req: any,
    @Query('entryDate') entryDate?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.entryService.getAreaBreakdowns(companyId, { divisionId, sectionId, departmentId }, entryDate || '');
    return { success: true, data };
  }

  @Get('entries/machine-status')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiQuery({ name: 'entryDate', required: true, description: 'Production date (YYYY-MM-DD)' })
  @ApiQuery({ name: 'shiftId', required: true })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiOperation({
    summary:
      'Per-machine entry availability for a date + shift (duplicate pre-check: ENTERED vs ENTRY_REQUIRED)',
  })
  async machineStatus(@Req() req: any, @Query() query: MachineEntryStatusQueryDto) {
    const companyId = this.getCompanyId(req);
    const result = await this.entryService.getMachineEntryStatus(companyId, {
      ...(query as MachineEntryStatusQueryDto & { allowedDivisionIds?: string[] }),
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, ...result };
  }

  @Get('entries/machine-target')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiOperation({
    summary:
      'Resolve the active Machine Target (ERP-00016/ERP-00018) for machine + shift + production date, enriched with shift planned hours and the item\'s effective production route — powers the auto-filled Target Production field',
  })
  async resolveMachineTarget(@Req() req: any, @Query() query: ResolveMachineTargetQueryDto) {
    const companyId = this.getCompanyId(req);
    const resolution = await this.entryService.resolveEntryContext(companyId, query);
    return { success: true, data: resolution };
  }

  // ─── Masters (machine / shift / downtime reason) ──────────────────────────

  @Get('machines')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'status', required: false, enum: MachineStatus })
  @ApiOperation({ summary: 'List machine master (optionally filtered by department and status, defaults to ACTIVE)' })
  async machines(
    @Req() req: any,
    @Query('departmentId') departmentId?: string,
    @Query('search') search?: string,
    @Query('status') status?: MachineStatus,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.entryService.findMachines(companyId, {
      departmentId,
      search,
      status: status || MachineStatus.ACTIVE,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Post('machines')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a machine in the machine master' })
  async createMachine(@Body() dto: CreateMachineDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const machine = await this.entryService.createMachine(dto, companyId, this.getUserId(req));
    return { success: true, data: machine, message: `Machine ${machine.machineCode} created` };
  }

  @Get('shifts')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiQuery({ name: 'departmentId', required: false, description: 'Optional department ID to filter shifts configured in machine targets' })
  @ApiQuery({ name: 'sectionId', required: false, description: 'Optional section ID to filter shifts configured in machine targets' })
  @ApiQuery({ name: 'divisionId', required: false, description: 'Optional division ID to filter shifts configured in machine targets' })
  @ApiOperation({ summary: 'List shift master' })
  async shifts(
    @Req() req: any,
    @Query('departmentId') departmentId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('divisionId') divisionId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.entryService.findShifts(companyId, departmentId, sectionId, divisionId);
    return { success: true, data };
  }

  @Get('downtime-reasons')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiOperation({ summary: 'List standardized downtime reasons' })
  async downtimeReasons(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.entryService.findDowntimeReasons(companyId);
    return { success: true, data };
  }

  @Post('downtime-reasons')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.create', 'manufacturing.production.entries.update')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a dynamic custom downtime reason' })
  async createDowntimeReason(@Body() dto: CreateDowntimeReasonDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const userId = this.getUserId(req);
    const data = await this.entryService.createDowntimeReason(companyId, dto, userId);
    return { success: true, data, message: `Downtime reason "${data.name}" created` };
  }

  @Get('entries/packing')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.packing.view', 'manufacturing.production.entries.view')
  @ApiOperation({ summary: 'Ultra-fast hand packing entries for Packing Department Hub' })
  async packingEntries(
    @Req() req: any,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('divisionId') divisionId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const data = await this.entryService.findPackingEntries(companyId, limit ? Number(limit) : 500, search, {
      allowedDivisionIds: this.divisions(req),
      divisionId: divisionId && uuid.test(divisionId) ? divisionId : undefined,
    });
    return { success: true, data };
  }

  @Get('entries/packing-activity-ledger')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.packing.view', 'manufacturing.production.entries.view')
  @ApiOperation({ summary: 'Transaction-dated packing movement events (Nipple Completions & Safety Stock Shifts)' })
  async packingActivityLedger(
    @Req() req: any,
    @Query('limit') limit?: number,
    @Query('divisionId') divisionId?: string,
    @Query('entryIds') entryIds?: string,
    @Query('packingSocNo') packingSocNo?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const date = /^\d{4}-\d{2}-\d{2}$/;
    const ids = String(entryIds || '').split(',').map((v) => v.trim()).filter((v) => uuid.test(v)).slice(0, 500);
    const data = await this.entryService.findPackingActivityLedger(companyId, limit ? Number(limit) : 500, {
      allowedDivisionIds: this.divisions(req),
      divisionId: divisionId && uuid.test(divisionId) ? divisionId : undefined,
      entryIds: ids.length ? ids : undefined,
      packingSocNo,
      dateFrom: dateFrom && date.test(dateFrom) ? dateFrom : undefined,
      dateTo: dateTo && date.test(dateTo) ? dateTo : undefined,
    });
    return { success: true, data };
  }

  @Get('entries/packing-soc-options')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.packing.view', 'manufacturing.production.entries.view')
  async packingSocOptions(@Req() req: any, @Query('itemId', ParseUUIDPipe) itemId: string) {
    return this.entryService.listPackingSocOptions(this.getCompanyId(req), itemId, this.divisions(req));
  }

  @Get('entries/packing-soc-summary')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.packing.view', 'manufacturing.production.entries.view')
  @ApiOperation({ summary: 'Cartons / gross / pieces already packed against a customer SOC, per FG item' })
  async packingSocSummary(
    @Req() req: any,
    @Query('socNo') socNo?: string,
    @Query('excludeEntryId') excludeEntryId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const data = await this.entryService.findPackingSocSummary(companyId, String(socNo || '').slice(0, 100), {
      allowedDivisionIds: this.divisions(req),
      excludeEntryId: excludeEntryId && uuid.test(excludeEntryId) ? excludeEntryId : undefined,
    });
    return { success: true, data };
  }

  @Get('entries/packing-soc-summaries')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.packing.view', 'manufacturing.production.entries.view')
  @ApiOperation({ summary: 'Packed cartons / gross / pieces for many customer SOCs at once (same figures as packing-soc-summary)' })
  async packingSocSummaries(
    @Req() req: any,
    @Query('socNos') socNos?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const socs = String(socNos || '')
      .split(',')
      .map((v) => v.trim().slice(0, 100))
      .filter(Boolean)
      .slice(0, 300);
    const data = await this.entryService.findPackingSocSummaries(companyId, socs, {
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('entries/packing-soc-styles')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission(
    'sales.deliveries.view',
    'sales.deliveries.create',
    'manufacturing.packing.view',
    'manufacturing.production.entries.view',
  )
  @ApiOperation({ summary: 'Packing styles (MH Packing, OEM Packing, Plain White Poly Bag, ...) packed against customer SOCs, per FG item' })
  async packingSocStyles(
    @Req() req: any,
    @Query('socNos') socNos?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const socs = String(socNos || '')
      .split(',')
      .map((v) => v.trim().slice(0, 100))
      .filter(Boolean)
      .slice(0, 300);
    const data = await this.entryService.findPackingSocStyles(companyId, socs, {
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  // ─── Single entry operations ────────────────────────────────────────────────

  @Get('entries/:id/posted-consumption')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view', 'manufacturing.packing.view')
  @ApiOperation({ summary: 'Stock this entry already consumed, per item and store (edit-mode add-back)' })
  async postedConsumption(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.entryService.findPostedConsumption(id, companyId, this.divisions(req));
    return { success: true, data };
  }

  @Get('entries/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view', 'manufacturing.packing.view')
  @ApiOperation({ summary: 'Get a daily production entry by ID' })
  async findOne(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const entry = await this.entryService.findOneWithCrew(id, companyId, this.divisions(req));
    return { success: true, data: entry };
  }

  @Post('entries')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.create', 'manufacturing.packing.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a daily production entry' })
  async create(@Body() dto: CreateProductionEntryDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const entry = await this.entryService.create(dto, companyId, this.getUserId(req), this.divisions(req), await this.entryActor(req));
    this.triggerComponentAutoPm(companyId, (entry as any)?.machineId, req?.user?.id);
    return { success: true, data: entry, message: 'Production entry saved' };
  }

  @Put('entries/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.update', 'manufacturing.packing.update')
  @ApiOperation({ summary: 'Update a daily production entry' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductionEntryDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const entry = await this.entryService.update(id, dto, companyId, this.getUserId(req), this.divisions(req), await this.entryActor(req));
    return { success: true, data: entry, message: 'Production entry updated' };
  }

  @Post('entries/:id/complete-nipple')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.update', 'manufacturing.packing.update')
  @ApiOperation({ summary: 'Deduct pending nipple stock from warehouse (WH-002) and complete batch' })
  async completeNipple(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: { warehouseId?: string; completionDate?: string; completedCartons?: number },
    @Req() req: any,
  ) {
    const companyId = this.getCompanyId(req);
    return this.entryService.completePendingNippleBatch(id, dto, companyId, this.getUserId(req), this.divisions(req));
  }

  @Delete('entries/:id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.delete', 'manufacturing.packing.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft-delete a daily production entry' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    await this.entryService.remove(id, companyId, this.getUserId(req), this.divisions(req));
    return { success: true, message: 'Production entry deleted' };
  }
}
