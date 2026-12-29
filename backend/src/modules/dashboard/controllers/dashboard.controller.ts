import {
  Controller,
  Get,
  Query,
  Param,
  Req,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { DashboardService } from '../services/dashboard.service';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

@ApiTags('dashboard')
@Controller('dashboard')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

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

  @Get('summary')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiOperation({ summary: 'Dashboard KPI summary — counts for items, machines, entries, targets, POs, SOs, inventory' })
  async summary(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getSummary(companyId, {
      divisionId, sectionId, departmentId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('executive-kpis')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiOperation({ summary: 'Executive KPI gauges — production, dispatch, maintenance, low stock and purchase orders' })
  async executiveKpis(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getExecutiveKpis(companyId, {
      divisionId, dateFrom, dateTo,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('dispatch-trend')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiOperation({ summary: 'Daily shipment quantities by unit for the latest eight calendar quarters' })
  async dispatchTrend(@Req() req: any, @Query('divisionId') divisionId?: string) {
    if (divisionId && !UUID.test(divisionId)) throw new BadRequestException('Invalid division ID.');
    const data = await this.dashboardService.getDispatchTrend(this.getCompanyId(req), {
      divisionId, allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('last-entry-date')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view', 'manufacturing.production.entries.report', 'manufacturing.inventory_report.view', 'manufacturing.item_wise_ledger.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiOperation({ summary: 'Get the date of the most recent production entry' })
  async lastEntryDate(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getLastEntryDate(companyId, {
      divisionId, sectionId, departmentId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('production')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view')
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'shiftId', required: false })
  @ApiQuery({ name: 'machineId', required: false })
  @ApiQuery({ name: 'itemId', required: false })
  @ApiOperation({ summary: 'Production summary — department-wise target vs actual vs scrap with achievement %' })
  async production(
    @Req() req: any,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('shiftId') shiftId?: string,
    @Query('machineId') machineId?: string,
    @Query('itemId') itemId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getProductionSummary(companyId, {
      dateFrom, dateTo, divisionId, sectionId, departmentId, shiftId, machineId, itemId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('department-ledger')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view')
  @ApiQuery({ name: 'departmentId', required: false, description: 'Selected department ID or code' })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiOperation({ summary: 'Department-wise Inflow/Outflow Production Ledger' })
  async departmentLedger(
    @Req() req: any,
    @Query('departmentId') departmentId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getDepartmentProductionLedger(companyId, {
      departmentId,
      divisionId,
      dateFrom,
      dateTo,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('production/downtime-reasons')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view')
  @ApiQuery({ name: 'departmentId', required: true })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'shiftId', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiOperation({ summary: 'Downtime hours of one stage by reason, with its maintenance job cards (read only)' })
  async stageDowntime(
    @Req() req: any,
    @Query('departmentId') departmentId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('shiftId') shiftId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    if (!departmentId || ![departmentId, divisionId, sectionId, shiftId].every((id) => !id || UUID.test(id))) {
      throw new BadRequestException('A valid departmentId is required, and other ids must be valid.');
    }
    if (![dateFrom, dateTo].every((date) => !date || ISO_DATE.test(date))) {
      throw new BadRequestException('Dates must use the YYYY-MM-DD format.');
    }
    const data = await this.dashboardService.getStageDowntime(companyId, {
      departmentId, divisionId, sectionId, shiftId, dateFrom, dateTo,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('production/trend')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view')
  @ApiQuery({ name: 'days', required: false, description: 'Number of trailing days (default 14, max 90)' })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'shiftId', required: false })
  @ApiQuery({ name: 'machineId', required: false })
  @ApiQuery({ name: 'itemId', required: false })
  @ApiOperation({ summary: 'Production trend — daily target vs actual vs scrap for the last N days' })
  async productionTrend(
    @Req() req: any,
    @Query('days') days?: number,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('shiftId') shiftId?: string,
    @Query('machineId') machineId?: string,
    @Query('itemId') itemId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const d = Math.min(Math.max(Number(days) || 31, 1), 90);
    const data = await this.dashboardService.getProductionTrend(companyId, d, {
      divisionId, sectionId, departmentId, shiftId, machineId, itemId,
      dateFrom, dateTo,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('machines/performance')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiOperation({ summary: 'Machine performance — per-machine entry count, target vs actual, achievement %' })
  async machinePerformance(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getMachinePerformance(companyId, {
      divisionId, sectionId, departmentId, dateFrom, dateTo,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('items/overview')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view', 'manufacturing.inventory_report.view', 'manufacturing.item_wise_ledger.view', 'item.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiQuery({ name: 'itemType', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiOperation({ summary: 'Item overview — items with stock levels and production counts' })
  async itemOverview(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('itemType') itemType?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getItemOverview(companyId, {
      divisionId, sectionId, departmentId, itemType, status, search,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('items/:itemId/route')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.routing.view', 'manufacturing.production.entries.view', 'item.view')
  @ApiOperation({ summary: 'Get effective production route for an item' })
  async itemRoute(
    @Req() req: any,
    @Param('itemId') itemId: string,
  ) {
    const companyId = this.getCompanyId(req);
    if (!itemId) throw new BadRequestException('itemId is required');
    const data = await this.dashboardService.getItemRoute(companyId, itemId);
    return { success: true, data };
  }

  @Get('inventory')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'inventory.view', 'manufacturing.inventory_report.view')
  @ApiQuery({ name: 'warehouseId', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiOperation({ summary: 'Inventory summary — warehouse stock, low stock items, recent transactions' })
  async inventory(
    @Req() req: any,
    @Query('warehouseId') warehouseId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getInventorySummary(companyId, {
      warehouseId,
      divisionId,
      sectionId,
      departmentId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('procurement/summary')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'procurement.order.view')
  @ApiOperation({ summary: 'Purchase order summary — recent POs and status breakdown' })
  async procurementSummary(@Req() req: any, @Query('divisionId') divisionId?: string) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getPurchaseOrderSummary(companyId, {
      divisionId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('sales/summary')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'sales.analytics.view', 'sales.orders.view')
  @ApiOperation({ summary: 'Sales order summary — recent SOs and status breakdown' })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  async salesSummary(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    if (dateFrom !== undefined || dateTo !== undefined) {
      const valid = (date: string) => typeof date === 'string' && ISO_DATE.test(date) &&
        Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
      if (!dateFrom || !dateTo || !valid(dateFrom) || !valid(dateTo) || dateFrom > dateTo) {
        throw new BadRequestException('Provide a valid start and end date in YYYY-MM-DD order.');
      }
    }
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getSalesOrderSummary(companyId, {
      divisionId, dateFrom, dateTo,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('sales/top-customers')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'sales.analytics.view', 'sales.orders.view', 'customer.analytics.view')
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiOperation({ summary: 'Period & division-scoped Total Order Load (prior open pending + new orders) and Top 3 Customers' })
  async salesTopCustomers(
    @Req() req: any,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('divisionId') divisionId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getSalesTopCustomersAndLoad(companyId, {
      dateFrom,
      dateTo,
      divisionId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('schedule')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiOperation({ summary: 'Today and upcoming dispatch / production schedule' })
  async schedule(@Req() req: any, @Query('divisionId') divisionId?: string) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getDashboardSchedule(companyId, {
      divisionId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('calendar-activity')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view')
  @ApiQuery({ name: 'year', required: false })
  @ApiQuery({ name: 'month', required: false })
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiOperation({ summary: 'Monthly production entry dates for calendar indicators' })
  async calendarActivity(
    @Req() req: any,
    @Query('year') year?: number,
    @Query('month') month?: number,
    @Query('divisionId') divisionId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const now = new Date();
    const y = Number(year) || now.getFullYear();
    const m = Number(month) || (now.getMonth() + 1);
    const data = await this.dashboardService.getCalendarActivity(companyId, y, m, {
      divisionId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('alerts')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiQuery({ name: 'departmentId', required: false })
  @ApiOperation({ summary: 'Dashboard alerts — low stock, machine issues, expired targets, overdue POs, missing routes, missing conversions' })
  async alerts(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getAlerts(companyId, {
      divisionId, sectionId, departmentId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('activity')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view')
  @ApiQuery({ name: 'limit', required: false, description: 'Max records (default 15, max 50)' })
  @ApiOperation({ summary: 'Recent activity — last N audit log entries' })
  async activity(
    @Req() req: any,
    @Query('limit') limit?: number,
  ) {
    const l = Math.min(Math.max(Number(limit) || 15, 1), 50);
    const data = await this.dashboardService.getRecentActivity(req.orgScopes?.[0]?.companyId || req.erpUser?.defaultCompanyId, l);
    return { success: true, data };
  }

  @Get('divisions')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view', 'manufacturing.production.entries.report', 'manufacturing.inventory_report.view', 'manufacturing.item_wise_ledger.view', 'manufacturing.production.planning.view', 'manufacturing.open_stock.view', 'manufacturing.packing.view', 'manufacturing.rework_return.view', 'manufacturing.units.view', 'manufacturing.traceability.view', 'inventory.view', 'inventory.opening_stock.view', 'inventory.ledger.view', 'inventory.adjustment.view', 'inventory.transfer.view', 'sales.orders.view', 'sales.order_command.view', 'sales.division_review.view', 'sales.analytics.view', 'sales.finished_goods.view', 'store.view', 'workspace.reports.view', 'hr.dashboard.view', 'hr.employee.view', 'item.view', 'division.view')
  @ApiOperation({ summary: 'List divisions for filter dropdown' })
  // NOTE: the handler method is `listDivisions` (not `divisions`) so it does
  // not collide with the private `divisions(req)` scope helper. The HTTP
  // endpoint (`GET /dashboard/divisions`) is unchanged.
  async listDivisions(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getFilterDivisions(companyId, this.divisions(req));
    return { success: true, data };
  }

  @Get('sections')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view', 'manufacturing.production.entries.report', 'manufacturing.inventory_report.view', 'manufacturing.item_wise_ledger.view', 'manufacturing.production.planning.view', 'manufacturing.open_stock.view', 'manufacturing.packing.view', 'manufacturing.rework_return.view', 'manufacturing.units.view', 'inventory.view', 'inventory.opening_stock.view', 'inventory.ledger.view', 'workspace.reports.view', 'item.view', 'section.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiOperation({ summary: 'List sections for filter dropdown (optionally by division)' })
  async sections(@Req() req: any, @Query('divisionId') divisionId?: string) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getFilterSections(companyId, divisionId, this.divisions(req));
    return { success: true, data };
  }

  @Get('departments')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view', 'manufacturing.production.entries.report', 'manufacturing.inventory_report.view', 'manufacturing.item_wise_ledger.view', 'manufacturing.production.planning.view', 'manufacturing.open_stock.view', 'manufacturing.packing.view', 'manufacturing.rework_return.view', 'manufacturing.units.view', 'inventory.view', 'inventory.opening_stock.view', 'inventory.ledger.view', 'workspace.reports.view', 'hr.dashboard.view', 'hr.employee.view', 'department.view')
  @ApiQuery({ name: 'divisionId', required: false })
  @ApiQuery({ name: 'sectionId', required: false })
  @ApiOperation({ summary: 'List departments for filter dropdown' })
  async departments(@Req() req: any, @Query('divisionId') divisionId?: string, @Query('sectionId') sectionId?: string) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getFilterDepartments(companyId, {
      divisionId, sectionId,
      allowedDivisionIds: this.divisions(req),
    });
    return { success: true, data };
  }

  @Get('shifts')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('workspace.dashboard.view', 'manufacturing.dashboard.view', 'manufacturing.production.entries.view', 'manufacturing.production.entries.report', 'manufacturing.inventory_report.view', 'manufacturing.item_wise_ledger.view', 'manufacturing.packing.view', 'manufacturing.units.view', 'workspace.reports.view', 'hr.shift_roster.view')
  async shifts(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    const data = await this.dashboardService.getFilterShifts(companyId);
    return { success: true, data };
  }
}
