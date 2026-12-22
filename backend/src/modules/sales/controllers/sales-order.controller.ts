import { Controller, Get, Post, Patch, Delete, Body, Param, Query, Req, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { SalesOrderService } from '../services/sales-order.service';
import { CreateSalesOrderDto } from '../dto';
import { CreditOverrideDto } from '../dto/customer-receipt.dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { divisionScopeFromRequest } from '../../../common/division-scope.util';

type SocLifecycleBody = { reason?: string; forceCascade?: boolean };
const lifecycleOpts = (body?: SocLifecycleBody) => ({
  reason: typeof body?.reason === 'string' ? body.reason : undefined,
  forceCascade: body?.forceCascade === true,
});

@ApiTags('sales/orders')
@Controller('sales/orders')
// PROMPT #27 — `DivisionScopeGuard` rejects an explicit out-of-scope
// `divisionId` (query / body / route) with 403 and publishes the server-derived
// `request.allowedDivisionIds` that every handler below forwards to the
// service. Runs AFTER `OrgScopeGuard`, which is what populates `request.erpUser`
// and `request.orgScopes` — the guard re-uses them rather than re-querying.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class SalesOrderController {
  constructor(private readonly service: SalesOrderService) {}

  /**
   * The caller's effective division scope for this request.
   *
   * Single accessor so no handler can accidentally read the raw
   * `request.allowedDivisionIds` (where `'ALL'` vs `[]` vs `undefined` are easy
   * to confuse) — `divisionScopeFromRequest` normalises that to the
   * `string[] | undefined` a service should filter with:
   *   `undefined` → unrestricted, `[]` → deny-all, `[ids…]` → restrict.
   */
  private divisionScope(req: any): string[] | undefined {
    return divisionScopeFromRequest(req);
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.view')
  @ApiOperation({ summary: 'List sales orders' })
  async findAll(
    @Req() req: any,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('customerId') customerId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('currency') currency?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('status') status?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortField') sortField?: string,
    @Query('sortOrder') sortOrder?: string,
  ) {
    const companyId = req.erpUser?.defaultCompanyId;
    const result = await this.service.findAll({
      page: Number(page) || 1,
      limit: Number(limit) || 20,
      search,
      companyId,
      customerId,
      divisionId,
      currency,
      dateFrom,
      dateTo,
      status,
      sortBy: sortBy || sortField,
      sortField: sortBy || sortField,
      sortOrder,
      allowedDivisionIds: this.divisionScope(req),
    });
    return { success: true, ...result };
  }

  @Get('meta/customers')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.view')
  @ApiOperation({ summary: 'List sales customers for dropdowns' })
  async getCustomers(@Req() req: any, @Query('divisionId') divisionId?: string) {
    const companyId = req.erpUser?.defaultCompanyId;
    const customers = await this.service.getCustomers(companyId, divisionId);
    return { success: true, data: customers };
  }

  @Get('meta/next-number')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.view')
  @ApiOperation({ summary: 'Get next auto-generated SOC/order number' })
  async getNextOrderNumber(@Req() req: any, @Query('prefix') prefix?: string) {
    const companyId = req.erpUser?.defaultCompanyId;
    const nextNumber = await this.service.getNextOrderNumber(companyId, prefix || 'SOC-');
    return { success: true, data: nextNumber };
  }

  @Get('command-overview')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.order_command.view', 'sales.orders.view')
  @ApiOperation({ summary: 'Get all-time sales order command & fulfillment overview with Ready Packed aging' })
  async getCommandOverview(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('customerId') customerId?: string,
  ) {
    const companyId = req.erpUser?.defaultCompanyId;
    const overview = await this.service.getCommandOverview(
      companyId,
      { divisionId, customerId },
      this.divisionScope(req),
    );
    return { success: true, data: overview };
  }

  @Get('month-activity')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.view')
  @ApiOperation({ summary: 'Opening pending, ordered and dispatched quantities of the current month, per unit' })
  async getMonthActivity(
    @Req() req: any,
    @Query('divisionId') divisionId?: string,
    @Query('customerId') customerId?: string,
    @Query('currency') currency?: string,
    @Query('search') search?: string,
  ) {
    const data = await this.service.getMonthActivity({
      companyId: req.erpUser?.defaultCompanyId,
      divisionId,
      customerId,
      currency,
      search,
      allowedDivisionIds: this.divisionScope(req),
    });
    return { success: true, data };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.view')
  @ApiOperation({ summary: 'Get sales order by ID' })
  async findOne(@Req() req: any, @Param('id') id: string) {
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.findOne(id, companyId, this.divisionScope(req));
    return { success: true, data: order };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.create')
  @ApiOperation({ summary: 'Create sales order' })
  async create(@Req() req: any, @Body() dto: CreateSalesOrderDto) {
    const userId = req.user?.id;
    dto.companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.create(dto, userId, this.divisionScope(req), req);
    return { success: true, data: order, message: 'Sales order created successfully' };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.update')
  @ApiOperation({ summary: 'Update sales order' })
  async update(@Req() req: any, @Param('id') id: string, @Body() dto: Partial<CreateSalesOrderDto>) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.update(id, dto, userId, companyId, this.divisionScope(req), req);
    return { success: true, data: order, message: 'Sales order updated successfully' };
  }

  @Patch(':id/confirm')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm sales order' })
  async confirm(@Req() req: any, @Param('id') id: string, @Body() body?: CreditOverrideDto) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.confirm(id, userId, companyId, this.divisionScope(req), body, req);
    return { success: true, data: order, message: 'Sales order confirmed' };
  }

  @Patch(':id/process')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Process sales order' })
  async process(@Req() req: any, @Param('id') id: string) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.process(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: order, message: 'Sales order processing started' };
  }

  @Patch(':id/ship')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ship sales order' })
  async ship(@Req() req: any, @Param('id') id: string) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.ship(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: order, message: 'Sales order shipped' };
  }

  @Patch(':id/deliver')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deliver sales order' })
  async deliver(@Req() req: any, @Param('id') id: string) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.deliver(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: order, message: 'Sales order delivered' };
  }

  @Patch(':id/revert-delivery')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.revert_delivery')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Admin-only: Revert a Delivered or Shipped sales order back to Processing or Confirmed' })
  async revertDelivery(@Req() req: any, @Param('id') id: string, @Body() body?: SocLifecycleBody) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.revertDeliveredOrder(id, userId, companyId, this.divisionScope(req), lifecycleOpts(body), req);
    return {
      success: true,
      data: order,
      message: `Sales order reverted to ${order.status}`,
    };
  }

  @Patch(':id/close')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close sales order' })
  async close(@Req() req: any, @Param('id') id: string, @Body() body?: SocLifecycleBody) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.close(id, userId, companyId, this.divisionScope(req), lifecycleOpts(body), req);
    return { success: true, data: order, message: 'Sales order closed' };
  }

  @Patch(':id/reopen')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Administrator: reopen a Cancelled or Closed sales order (reason required)' })
  async reopen(@Req() req: any, @Param('id') id: string, @Body() body?: SocLifecycleBody) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.reopen(id, userId, companyId, this.divisionScope(req), lifecycleOpts(body), req);
    return { success: true, data: order, message: `Sales order reopened (${order.status})` };
  }

  @Patch(':id/cancel')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel sales order' })
  async cancel(@Req() req: any, @Param('id') id: string, @Body() body?: SocLifecycleBody) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.cancel(id, userId, companyId, this.divisionScope(req), lifecycleOpts(body), req);
    return { success: true, data: order, message: 'Sales order cancelled' };
  }

  @Post(':id/convert-to-delivery')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.update')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Convert sales order to delivery' })
  async convertToDelivery(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: { warehouseId?: string; deliveryDate?: string; carrier?: string; trackingNumber?: string; notes?: string; lines?: Array<{ itemId: string; quantity: number }> },
  ) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const delivery = await this.service.convertToDelivery(id, dto, userId, companyId, this.divisionScope(req));
    return { success: true, data: delivery, message: `Delivery ${delivery.deliveryNumber} created successfully` };
  }

  @Post(':id/create-production-order')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.update')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create production order from sales order demand' })
  async createProductionOrder(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: {
      orderItemId?: string;
      salesOrderItemId?: string;
      routingId?: string;
      bomId?: string;
      plannedQuantity?: number;
      rawMaterialWarehouseId?: string;
      finishedGoodsWarehouseId?: string;
      dueDate?: string;
      plannedStartDate?: string;
      plannedEndDate?: string;
      priority?: any;
      remarks?: string;
    },
  ) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const po = await this.service.createProductionOrder(id, dto, userId, companyId, this.divisionScope(req));
    return { success: true, data: po, message: `Production order ${po.orderNumber} created successfully` };
  }

  @Get(':id/traceability')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.view')
  @ApiOperation({ summary: 'Get complete sales order traceability chain' })
  async getTraceability(@Req() req: any, @Param('id') id: string) {
    const companyId = req.erpUser?.defaultCompanyId;
    const result = await this.service.getOrderTraceability(id, companyId, this.divisionScope(req));
    return { success: true, data: result };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.orders.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Move a Draft sales order to the Recycle Bin (reversible)' })
  async remove(@Req() req: any, @Param('id') id: string, @Body() body?: SocLifecycleBody) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const order = await this.service.remove(id, userId, companyId, this.divisionScope(req), lifecycleOpts(body), req);
    return { success: true, data: order, message: 'Sales order moved to the Recycle Bin' };
  }
}
