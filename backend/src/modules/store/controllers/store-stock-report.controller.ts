import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { PermissionService } from '../../permission/services/permission.service';
import { StockAgingQueryDto, StockLedgerQueryDto } from '../dto/store.dto';
import { StoreStockReportService } from '../services/store-stock-report.service';

@Controller('store/stock-report')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, PermissionGuard, DivisionScopeGuard)
@RequireOrgScope()
export class StoreStockReportController {
  constructor(
    private readonly reports: StoreStockReportService,
    private readonly permissions: PermissionService,
  ) {}

  @Get('options')
  @RequirePermission('store.ledger.view')
  getOptions(@Req() req: any) {
    return this.reports.getOptions(req.companyId, req.allowedDivisionIds);
  }

  @Get('ledger')
  @RequirePermission('store.ledger.view')
  getLedger(@Req() req: any, @Query() query: StockLedgerQueryDto) {
    return this.reports.getLedger(req.companyId, query, req.allowedDivisionIds);
  }

  /**
   * Stock values are costs, so they are sent only to a caller who may see costs.
   * One permission only: the role's division limits are looked up by a single code.
   */
  @Get('aging')
  @RequirePermission('store.reports.view')
  async getAging(@Req() req: any, @Query() query: StockAgingQueryDto) {
    const costs = await this.permissions.checkUserPermission(req.erpUser.id, 'inventory.reports.view');
    return this.reports.getAging(req.companyId, query, costs, req.allowedDivisionIds);
  }
}
