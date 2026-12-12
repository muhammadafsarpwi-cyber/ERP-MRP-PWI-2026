import { Controller, Get, Param, Query, Req, UseGuards, BadRequestException, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { ProductionInventoryReportService, PRODUCTION_MOVEMENT_TYPES } from '../services';

@ApiTags('production/inventory-report')
@Controller('production')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class ProductionInventoryReportController {
  constructor(
    private readonly reportService: ProductionInventoryReportService,
  ) {}

  private getCompanyId(req: any): string {
    const companyId = req.erpUser?.defaultCompanyId || req.orgScopes?.[0]?.companyId;
    if (!companyId) {
      throw new BadRequestException('No company scope found. Set a default company or assign an org scope.');
    }
    return companyId;
  }

  /** Division list a service may filter with; `undefined` = unrestricted. */
  private divisions(req: any): string[] | undefined {
    return divisionFilterFromRequest(req.allowedDivisionIds);
  }

  @Get('inventory-report')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.inventory_report.view', 'manufacturing.production.entries.report')
  @ApiOperation({
    summary:
      'Production Inventory Report — real inventory balance + stock ledger aggregates (Opening/IN/OUT/Closing, Produced, Required, Available, Shortage) filtered by Division/Department/Item/ItemType/MovementType/Date',
  })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'itemId', required: false })
  @ApiQuery({ name: 'itemType', required: false })
  @ApiQuery({ name: 'movementType', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  async report(@Req() req: any, @Query() query: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.reportService.getReport(companyId, {
      divisionId: query.divisionId,
      departmentId: query.departmentId,
      itemId: query.itemId,
      itemType: query.itemType,
      movementType: query.movementType,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('inventory-report/movement-types')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.inventory_report.view', 'manufacturing.production.entries.report')
  @ApiOperation({ summary: 'Stock ledger movement types available for the report filter (mirrors the DB CHECK constraint)' })
  async movementTypes() {
    return { success: true, data: PRODUCTION_MOVEMENT_TYPES };
  }

  @Get('inventory-report/bulk-ledger')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.item_wise_ledger.view', 'manufacturing.inventory_report.view', 'manufacturing.production.entries.report')
  @ApiOperation({
    summary: 'Single-query bulk ledger summary (OP/IN/OUT/Closing, produced, period & month scrap, packing split) for Item-Wise Production Ledger',
  })
  @ApiQuery({ name: 'cutoffDate', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'scrapFrom', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'warehouseDivisionId', required: false, description: 'Count only stock movements in warehouses owned by this division' })
  async bulkLedger(@Req() req: any, @Query() query: any) {
    if (query.warehouseDivisionId && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(query.warehouseDivisionId))) {
      throw new BadRequestException('warehouseDivisionId must be a valid division id');
    }
    const companyId = this.getCompanyId(req);
    const data = await this.reportService.getBulkLedger(companyId, {
      cutoffDate: query.cutoffDate || query.dateTo,
      dateFrom: query.dateFrom,
      scrapFrom: query.scrapFrom,
      divisionId: query.divisionId,
      warehouseDivisionId: query.warehouseDivisionId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('inventory-report/:itemId/ledger')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.item_wise_ledger.view', 'manufacturing.inventory_report.view', 'manufacturing.production.entries.report')
  @ApiOperation({ summary: 'Item stock-ledger drill-down with running balance for the Production Inventory Report' })
  @ApiParam({ name: 'itemId' })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'movementType', required: false })
  async itemLedger(@Req() req: any, @Param('itemId', ParseUUIDPipe) itemId: string, @Query() query: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.reportService.getItemLedger(companyId, itemId, {
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
      movementType: query.movementType,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }
}