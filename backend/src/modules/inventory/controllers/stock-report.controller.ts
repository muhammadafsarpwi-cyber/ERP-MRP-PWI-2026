import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery, ApiBearerAuth } from '@nestjs/swagger';
import { StockLedgerService } from '../services/stock-ledger.service';
import { InventoryBalanceService } from '../services/inventory-balance.service';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { divisionScopeFromRequest, explicitDivisionFilter } from '../../../common/division-scope.util';

@ApiTags('inventory/reports')
@Controller('inventory/reports')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard)
@ApiBearerAuth()
export class StockReportController {
  constructor(
    private readonly stockLedgerService: StockLedgerService,
    private readonly inventoryBalanceService: InventoryBalanceService,
  ) {}

  /** Resolve the caller's company scope (authoritative when no explicit filter is sent). */
  // H4: a requested companyId must be inside the caller's org scope.
  private resolveCompanyId(req: any, queryCompanyId?: string): string {
    return resolveScopedCompanyId(req, queryCompanyId);
  }

  @Get('stock-summary')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.reports.view')
  @ApiOperation({ summary: 'Get stock summary report' })
  @ApiQuery({ name: 'companyId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  async getStockSummary(
    @Req() req: any,
    @Query('companyId') companyId?: string,
    @Query('warehouseId') warehouseId?: string,
  ) {
    const resolvedCompanyId = this.resolveCompanyId(req, companyId);
    const result = await this.stockLedgerService.getStockSummary(resolvedCompanyId, warehouseId);
    return { success: true, data: result };
  }

  @Get('store-ledger/warehouses')
  @UseGuards(PermissionGuard, DivisionScopeGuard)
  @RequireOrgScope()
  @RequirePermission('store.ledger.view')
  async storeWarehouses(@Req() req: any) {
    const data = await this.stockLedgerService.storeWarehouses(
      this.resolveCompanyId(req), divisionScopeFromRequest(req),
    );
    return { success: true, data };
  }

  @Get('store-ledger')
  @UseGuards(PermissionGuard, DivisionScopeGuard)
  @RequireOrgScope()
  @RequirePermission('store.ledger.view')
  @ApiOperation({ summary: 'Store and raw material warehouse movements' })
  async storeLedger(@Req() req: any, @Query() query: {
    page?: string; limit?: string; search?: string; divisionId?: string; warehouseId?: string;
    direction?: string; transactionType?: string; dateFrom?: string; dateTo?: string;
    priorityTier?: string;
  }) {
    const result = await this.stockLedgerService.findAll({
      companyId: this.resolveCompanyId(req),
      storeLedger: true,
      page: Math.max(1, Number(query.page) || 1),
      limit: Math.min(500, Math.max(1, Number(query.limit) || 20)),
      divisionId: query.divisionId,
      warehouseId: query.warehouseId,
      search: query.search,
      transactionType: query.transactionType,
      direction: query.direction,
      priorityTier: query.priorityTier,
      transactionDateFrom: query.dateFrom ? new Date(query.dateFrom) : undefined,
      transactionDateTo: query.dateTo ? new Date(query.dateTo) : undefined,
    }, divisionScopeFromRequest(req));
    return { success: true, ...result };
  }

  @Get('ledger')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('inventory.reports.view')
  @ApiOperation({ summary: 'Get stock ledger report' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'search', required: false, description: 'Free-text search across item code, name, reference, notes' })
  @ApiQuery({ name: 'companyId', required: false })
  @ApiQuery({ name: 'itemId', required: false })
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'transactionType', required: false })
  @ApiQuery({ name: 'direction', required: false })
  @ApiQuery({ name: 'referenceType', required: false })
  @ApiQuery({ name: 'referenceId', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'sortField', required: false })
  @ApiQuery({ name: 'sortOrder', required: false })
  @ApiQuery({ name: 'storeItemsOnly', required: false, description: 'true = only items marked as Store Items' })
  @ApiQuery({ name: 'priorityTier', required: false, description: 'HIGH_CRITICAL, MEDIUM_CONSUMABLE or GENERAL_STORE' })
  async getLedger(
    @Req() req: any,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('companyId') companyId?: string,
    @Query('itemId') itemId?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('transactionType') transactionType?: string,
    @Query('direction') direction?: string,
    @Query('referenceType') referenceType?: string,
    @Query('referenceId') referenceId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('sortField') sortField?: string,
    @Query('sortOrder') sortOrder?: string,
    @Query('divisionId') divisionId?: string,
    @Query('storeItemsOnly') storeItemsOnly?: string,
    @Query('priorityTier') priorityTier?: string,
  ) {
    const resolvedCompanyId = this.resolveCompanyId(req, companyId);
    const divisionFilter = explicitDivisionFilter(req, divisionId);
    if (divisionFilter && divisionFilter.length === 0) {
      return { success: true, data: [], total: 0 };
    }
    const result = await this.stockLedgerService.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search, companyId: resolvedCompanyId, itemId, warehouseId,
      divisionId: divisionFilter?.[0],
      transactionType, direction, referenceType, referenceId,
      transactionDateFrom: dateFrom ? new Date(dateFrom) : undefined,
      transactionDateTo: dateTo ? new Date(dateTo) : undefined,
      storeItemsOnly: storeItemsOnly === 'true',
      priorityTier,
    });
    return { success: true, ...result };
  }
}
