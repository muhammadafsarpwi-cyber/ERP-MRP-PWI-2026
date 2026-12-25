import { Controller, Get, Post, Patch, Delete, Body, Param, Query, Req, HttpCode, HttpStatus, UseGuards , UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { PurchaseOrderService } from '../services/purchase-order.service';
import { CreatePurchaseOrderDto, UpdatePurchaseOrderDto, AddPoImportUpdateDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { ProcurementAuditInterceptor } from '../interceptors/procurement-audit.interceptor';
import { buildActorContext } from '../utils/procurement-actor.util';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { assertCompanyInScope, resolveScopedCompanyId } from '../../../common/company-scope.util';
import { assertDivisionInScope } from '../../../common/division-scope.util';

@ApiTags('procurement/orders')
@Controller('procurement/orders')
// H5: DivisionScopeGuard rejects an explicit out-of-scope divisionId and
// publishes req.allowedDivisionIds for the list filter / by-id checks below.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@UseInterceptors(ProcurementAuditInterceptor)
@ApiBearerAuth()
export class PurchaseOrderController {
  constructor(private readonly service: PurchaseOrderService) {}

  /**
   * Load a PO and refuse it when it belongs to another company or to a
   * division outside the caller's scope (POs with no division are
   * company-wide). Every :id route goes through this.
   */
  private async scopedPo(req: any, id: string) {
    const po = await this.service.findOne(id);
    if (po.companyId) assertCompanyInScope(req, po.companyId);
    if (po.divisionId) assertDivisionInScope(po.divisionId, req.allowedDivisionIds);
    return po;
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.create')
  @ApiOperation({ summary: 'Create purchase order' })
  async create(@Req() req: any, @Body() dto: CreatePurchaseOrderDto) {
    dto.companyId = resolveScopedCompanyId(req, dto.companyId);
    const po = await this.service.create(dto, req?.erpUser?.id);
    return { success: true, data: po, message: 'Purchase order created successfully' };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.view')
  @ApiOperation({ summary: 'List purchase orders' })
  async findAll(
    @Query('page') page?: number, @Query('limit') limit?: number, @Query('search') search?: string,
    @Query('companyId') companyId?: string, @Query('supplierId') supplierId?: string,
    @Query('status') status?: string, @Query('origin') origin?: string,
    @Query('sortField') sortField?: string, @Query('sortOrder') sortOrder?: string,
    @Req() req?: any,
    @Query('divisionId') divisionId?: string, @Query('stage') stage?: string, @Query('payment') payment?: string,
    @Query('dateFrom') dateFrom?: string, @Query('dateTo') dateTo?: string,
    @Query('includeSummary') includeSummary?: string,
  ) {
    const result = await this.service.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search,
      companyId: resolveScopedCompanyId(req, companyId),
      allowedDivisionIds: req?.allowedDivisionIds,
      supplierId, status, origin, sortField, sortOrder,
      divisionId, stage, payment, dateFrom, dateTo, includeSummary: includeSummary === 'true',
    });
    return { success: true, ...result };
  }

  @Get('next-number')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.view')
  @ApiOperation({ summary: 'Suggested division-prefixed PO number (PO-<DIV>-YYYYMMDD-NNNN)' })
  async nextNumber(@Req() req: any, @Query('divisionId') divisionId?: string, @Query('companyId') companyId?: string) {
    const scopedCompanyId = resolveScopedCompanyId(req, companyId);
    const poNumber = await this.service.suggestPoNumber(scopedCompanyId, divisionId || null);
    return { success: true, data: { poNumber } };
  }

  @Get('item-rates/latest')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.view')
  @ApiOperation({ summary: 'Get latest purchase prices for all items' })
  async getLatestItemRates() {
    const rates = await this.service.getLatestItemRates();
    return { success: true, data: rates };
  }

  @Get(':id/import-updates')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.view')
  @ApiOperation({ summary: 'Get import milestone & date revision history for a PO' })
  async getImportUpdates(@Req() req: any, @Param('id') id: string) {
    await this.scopedPo(req, id);
    const updates = await this.service.getImportUpdates(id);
    return { success: true, data: updates };
  }

  @Post(':id/import-updates')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.create')
  @ApiOperation({ summary: 'Add an import milestone update or date revision to a PO' })
  async addImportUpdate(@Param('id') id: string, @Body() dto: AddPoImportUpdateDto, @Req() req: any) {
    await this.scopedPo(req, id);
    const result = await this.service.addImportUpdate(id, dto, {
      id: req.user?.id,
      name: req.user?.fullName || req.user?.email || 'User',
    });
    return { success: true, data: result, message: 'Import milestone updated' };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.view')
  @ApiOperation({ summary: 'Get purchase order by ID' })
  async findOne(@Req() req: any, @Param('id') id: string) {
    const po = await this.scopedPo(req, id);
    return { success: true, data: po };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update purchase order' })
  async update(@Req() req: any, @Param('id') id: string, @Body() dto: UpdatePurchaseOrderDto) {
    await this.scopedPo(req, id);
    const po = await this.service.update(id, dto, req.user?.id, req);
    return { success: true, data: po, message: 'Purchase order updated successfully' };
  }

  @Patch(':id/submit')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit purchase order' })
  async submit(@Req() req: any, @Param('id') id: string) {
    await this.scopedPo(req, id);
    const po = await this.service.submit(id, req?.erpUser?.id);
    return { success: true, data: po, message: 'Purchase order submitted' };
  }

  @Patch(':id/approve')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve purchase order' })
  async approve(@Req() req: any, @Param('id') id: string) {
    await this.scopedPo(req, id);
    const po = await this.service.approve(id, req?.erpUser?.id);
    return { success: true, data: po, message: 'Purchase order approved' };
  }

  @Patch(':id/cancel')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel purchase order' })
  async cancel(@Req() req: any, @Param('id') id: string, @Body() body: { reason?: string; force?: boolean }) {
    await this.scopedPo(req, id);
    const ctx = await buildActorContext(req, this.service.manager);
    const po = await this.service.cancel(id, body?.reason || '', req?.erpUser?.id, ctx, { force: body?.force === true });
    return { success: true, data: po, message: 'Purchase order cancelled' };
  }

  @Patch(':id/reopen')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.update', 'procurement.order.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reopen a cancelled, closed or approved purchase order (Administrator only)' })
  async reopen(@Req() req: any, @Param('id') id: string, @Body() body: { reason?: string }) {
    await this.scopedPo(req, id);
    const po = await this.service.reopen(id, await buildActorContext(req, this.service.manager), body?.reason);
    return { success: true, data: po, message: 'Purchase order reopened' };
  }

  @Patch(':id/close')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close purchase order' })
  async close(@Req() req: any, @Param('id') id: string) {
    await this.scopedPo(req, id);
    const po = await this.service.close(id, req?.erpUser?.id);
    return { success: true, data: po, message: 'Purchase order closed' };
  }

  @Post(':id/lines')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.create')
  @ApiOperation({ summary: 'Add line to purchase order' })
  async addLine(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    await this.scopedPo(req, id);
    const line = await this.service.addLine(id, dto);
    return { success: true, data: line, message: 'PO line added' };
  }

  @Delete(':id/lines/:lineId')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.update', 'procurement.order.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove line from purchase order' })
  async removeLine(@Req() req: any, @Param('id') id: string, @Param('lineId') lineId: string) {
    await this.scopedPo(req, id);
    await this.service.removeLine(id, lineId);
    return { success: true, message: 'PO line removed' };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.delete', 'procurement.order.cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete purchase order' })
  async remove(@Req() req: any, @Param('id') id: string) {
    await this.scopedPo(req, id);
    const removed = await this.service.remove(id, await buildActorContext(req, this.service.manager));
    return { success: true, data: removed, message: 'Purchase order deleted successfully' };
  }
}
