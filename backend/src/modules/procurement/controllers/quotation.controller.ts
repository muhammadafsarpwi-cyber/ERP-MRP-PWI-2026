import { Controller, Get, Post, Patch, Delete, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req, UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { PermissionService } from '../../permission/services/permission.service';
import { QuotationService } from '../services/quotation.service';
import { CreateQuotationDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { ProcurementAuditInterceptor } from '../interceptors/procurement-audit.interceptor';
import { buildActorContext } from '../utils/procurement-actor.util';

@ApiTags('procurement/quotations')
@Controller('procurement/quotations')
// H5: rejects an explicit out-of-scope divisionId (query/body/params) and
// denies callers with no division access at all.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@UseInterceptors(ProcurementAuditInterceptor)
@ApiBearerAuth()
export class QuotationController {
  constructor(
    private readonly service: QuotationService,
    private readonly permissions: PermissionService,
  ) {}

  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.create')
  @ApiOperation({ summary: 'Create quotation' })
  async create(@Body() dto: CreateQuotationDto, @Req() req: any) {
    const quotation = await this.service.create(dto, req?.erpUser?.id);
    return { success: true, data: quotation, message: 'Quotation created successfully' };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.view')
  @ApiOperation({ summary: 'List quotations' })
  async findAll(
    @Query('page') page?: number, @Query('limit') limit?: number, @Query('search') search?: string,
    @Query('companyId') companyId?: string, @Query('supplierId') supplierId?: string,
    @Query('rfqId') rfqId?: string, @Query('status') status?: string,
    @Query('sortField') sortField?: string, @Query('sortOrder') sortOrder?: string,
    @Req() req?: any,
  ) {
    const result = await this.service.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search, companyId: resolveScopedCompanyId(req, companyId), supplierId, rfqId, status, sortField, sortOrder,
    });
    return { success: true, ...result };
  }

  @Get('statement')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.view')
  async statement(@Req() req: any, @Query('rfqId') rfqId?: string, @Query('ids') ids?: string) {
    const data = await this.service.statement(resolveScopedCompanyId(req, req.query.companyId), rfqId, ids);
    return { success: true, data };
  }

  @Get('statement-summary')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.view')
  async summary(@Req() req: any) {
    return { success: true, data: await this.service.statementSummary(resolveScopedCompanyId(req, req.query.companyId)) };
  }

  @Get('compare/:rfqId')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.view')
  @ApiOperation({ summary: 'Compare all quotations for an RFQ side by side' })
  async compareByRfq(@Param('rfqId') rfqId: string) {
    const comparison = await this.service.compareByRfq(rfqId);
    return { success: true, data: comparison };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.view')
  @ApiOperation({ summary: 'Get quotation by ID' })
  async findOne(@Param('id') id: string) {
    const quotation = await this.service.findOne(id);
    return { success: true, data: quotation };
  }

  @Patch(':id/evaluate')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.evaluate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Evaluate quotation' })
  async evaluate(@Param('id') id: string, @Body('evaluationNotes') evaluationNotes: string, @Req() req: any) {
    const quotation = await this.service.evaluate(id, evaluationNotes, req?.erpUser?.id);
    return { success: true, data: quotation, message: 'Quotation evaluated' };
  }

  @Patch(':id/select')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.select')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Select quotation as winning and reject competing bids' })
  async select(@Param('id') id: string, @Req() req: any) {
    const quotation = await this.service.select(id, req?.erpUser?.id, resolveScopedCompanyId(req, req.query.companyId));
    return { success: true, data: quotation, message: 'Quotation selected and competing bids rejected' };
  }

  @Post(':id/select')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.select')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Select/award quotation as winning (POST alias)' })
  async selectPost(@Param('id') id: string, @Req() req: any) {
    const quotation = await this.service.select(id, req?.erpUser?.id, resolveScopedCompanyId(req, req.query.companyId));
    return { success: true, data: quotation, message: 'Quotation awarded and competing bids rejected' };
  }

  @Post(':id/award')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.select')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Award quotation as winning' })
  async award(@Param('id') id: string, @Req() req: any) {
    const quotation = await this.service.select(id, req?.erpUser?.id, resolveScopedCompanyId(req, req.query.companyId));
    return { success: true, data: quotation, message: 'Quotation awarded and competing bids rejected' };
  }

  @Post(':id/convert-to-po')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.create')
  @ApiOperation({ summary: 'Convert winning quotation directly into a Draft Purchase Order' })
  async convertToPo(
    @Param('id') id: string,
    @Body() body?: { warehouseId?: string; expectedDeliveryDate?: string; notes?: string; expectedUpdatedAt?: string },
    @Req() req?: any,
  ) {
    const userId = req.erpUser.id;
    const canAward = await this.permissions.checkUserPermission(userId, 'procurement.quotation.select');
    const po = await this.service.convertToPo(id, body, userId, resolveScopedCompanyId(req, req.query.companyId), canAward);
    return { success: true, data: po, message: 'Draft Purchase Order created from quotation' };
  }

  @Patch(':id/reject')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.evaluate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject quotation' })
  async reject(@Param('id') id: string, @Req() req: any) {
    const quotation = await this.service.reject(id, req?.erpUser?.id);
    return { success: true, data: quotation, message: 'Quotation rejected' };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.create', 'procurement.quotation.evaluate')
  @ApiOperation({ summary: 'Edit quotation (open quotations; Administrators may edit any status)' })
  async update(@Param('id') id: string, @Body() dto: any, @Req() req: any) {
    const quotation = await this.service.update(id, dto, req?.erpUser?.id, await buildActorContext(req, this.service.manager));
    return { success: true, data: quotation, message: 'Quotation updated successfully' };
  }

  @Patch(':id/cancel')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.evaluate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel quotation' })
  async cancel(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: any) {
    const quotation = await this.service.cancel(id, req?.erpUser?.id, await buildActorContext(req, this.service.manager), body);
    return { success: true, data: quotation, message: 'Quotation cancelled' };
  }

  @Patch(':id/reopen')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.evaluate', 'procurement.quotation.select')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reopen a selected, rejected or cancelled quotation (Administrator only)' })
  async reopen(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: any) {
    const quotation = await this.service.reopen(id, await buildActorContext(req, this.service.manager), body?.reason);
    return { success: true, data: quotation, message: 'Quotation reopened' };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.evaluate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete quotation (Administrators may delete any status)' })
  async remove(@Param('id') id: string, @Req() req: any) {
    const removed = await this.service.remove(id, await buildActorContext(req, this.service.manager));
    return { success: true, data: removed, message: 'Quotation deleted successfully' };
  }
}
