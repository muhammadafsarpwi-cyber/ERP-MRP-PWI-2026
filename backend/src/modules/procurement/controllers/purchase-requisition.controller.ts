import { Controller, Get, Post, Patch, Put, Delete, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req, UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { PurchaseRequisitionService } from '../services/purchase-requisition.service';
import { CreatePurchaseRequisitionDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { ProcurementAuditInterceptor } from '../interceptors/procurement-audit.interceptor';
import { buildActorContext } from '../utils/procurement-actor.util';

@ApiTags('procurement/requisitions')
@Controller('procurement/requisitions')
// H5: rejects an explicit out-of-scope divisionId (query/body/params) and
// denies callers with no division access at all.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@UseInterceptors(ProcurementAuditInterceptor)
@ApiBearerAuth()
export class PurchaseRequisitionController {
  constructor(private readonly service: PurchaseRequisitionService) {}

  private ctx(req: any) {
    return buildActorContext(req, this.service.manager);
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.create')
  @ApiOperation({ summary: 'Create a purchase requisition' })
  async create(@Body() dto: CreatePurchaseRequisitionDto, @Req() req: any) {
    const requisition = await this.service.create(dto, req?.erpUser?.id);
    return { success: true, data: requisition, message: 'Purchase requisition created successfully' };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.view')
  @ApiOperation({ summary: 'List purchase requisitions' })
  async findAll(
    @Query('page') page?: number, @Query('limit') limit?: number, @Query('search') search?: string,
    @Query('companyId') companyId?: string, @Query('status') status?: string, @Query('origin') origin?: string,
    @Query('sortField') sortField?: string, @Query('sortOrder') sortOrder?: string,
    @Req() req?: any,
  ) {
    const result = await this.service.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search, companyId: resolveScopedCompanyId(req, companyId), status, origin, sortField, sortOrder,
    });
    return { success: true, ...result };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.view')
  @ApiOperation({ summary: 'Get purchase requisition by ID' })
  async findOne(@Param('id') id: string) {
    const requisition = await this.service.findOne(id);
    return { success: true, data: requisition };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.update')
  @ApiOperation({ summary: 'Update purchase requisition (Administrators may edit after approval)' })
  async update(@Param('id') id: string, @Body() dto: CreatePurchaseRequisitionDto, @Req() req: any) {
    const requisition = await this.service.update(id, dto, req?.erpUser?.id, await this.ctx(req));
    return { success: true, data: requisition, message: 'Purchase requisition updated successfully' };
  }

  @Put(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.update')
  @ApiOperation({ summary: 'Update purchase requisition (PUT)' })
  async updatePut(@Param('id') id: string, @Body() dto: CreatePurchaseRequisitionDto, @Req() req: any) {
    const requisition = await this.service.update(id, dto, req?.erpUser?.id, await this.ctx(req));
    return { success: true, data: requisition, message: 'Purchase requisition updated successfully' };
  }

  @Patch(':id/submit')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit purchase requisition' })
  async submit(@Param('id') id: string, @Req() req: any) {
    const requisition = await this.service.submit(id, req?.erpUser?.id);
    return { success: true, data: requisition, message: 'Purchase requisition submitted' };
  }

  @Patch(':id/approve')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve purchase requisition' })
  async approve(@Param('id') id: string, @Req() req: any) {
    const requisition = await this.service.approve(id, req?.erpUser?.id);
    return { success: true, data: requisition, message: 'Purchase requisition approved' };
  }

  @Patch(':id/cancel')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.update', 'procurement.requisition.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel purchase requisition (Administrators may cancel approved requisitions)' })
  async cancel(@Param('id') id: string, @Body() body: { reason?: string; force?: boolean }, @Req() req: any) {
    const requisition = await this.service.cancel(id, req?.erpUser?.id, await this.ctx(req), body);
    return { success: true, data: requisition, message: 'Purchase requisition cancelled' };
  }

  @Patch(':id/reopen')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.update', 'procurement.requisition.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reopen a cancelled or approved purchase requisition as DRAFT (Administrator only)' })
  async reopen(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: any) {
    const requisition = await this.service.reopen(id, await this.ctx(req), body?.reason);
    return { success: true, data: requisition, message: 'Purchase requisition reopened as draft' };
  }

  @Post(':id/lines')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.create', 'procurement.requisition.update')
  @ApiOperation({ summary: 'Add line to purchase requisition' })
  async addLine(@Param('id') id: string, @Body() dto: any, @Req() req: any) {
    const line = await this.service.addLine(id, { ...dto, createdBy: req?.erpUser?.id || null });
    return { success: true, data: line, message: 'Requisition line added successfully' };
  }

  @Delete(':id/lines/:lineId')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.update', 'procurement.requisition.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove line from purchase requisition' })
  async removeLine(@Param('id') id: string, @Param('lineId') lineId: string) {
    await this.service.removeLine(id, lineId);
    return { success: true, message: 'Requisition line removed successfully' };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.requisition.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete purchase requisition (Administrators may delete any status)' })
  async remove(@Param('id') id: string, @Query('force') force: string | undefined, @Req() req: any) {
    const removed = await this.service.remove(id, await this.ctx(req), { force: force === 'true' });
    return { success: true, data: removed, message: 'Purchase requisition deleted successfully' };
  }
}
