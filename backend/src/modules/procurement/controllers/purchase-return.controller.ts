import { Controller, Get, Post, Patch, Delete, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req , UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { PurchaseReturnService } from '../services/purchase-return.service';
import { CreatePurchaseReturnDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { ProcurementAuditInterceptor } from '../interceptors/procurement-audit.interceptor';
import { buildActorContext } from '../utils/procurement-actor.util';

@ApiTags('procurement/returns')
@Controller('procurement/returns')
// H5: rejects an explicit out-of-scope divisionId (query/body/params) and
// denies callers with no division access at all.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@UseInterceptors(ProcurementAuditInterceptor)
@ApiBearerAuth()
export class PurchaseReturnController {
  constructor(private readonly service: PurchaseReturnService) {}

  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.create')
  @ApiOperation({ summary: 'Create purchase return' })
  async create(@Body() dto: CreatePurchaseReturnDto, @Req() req: any) {
    const purchaseReturn = await this.service.create(dto, req?.erpUser?.id);
    return { success: true, data: purchaseReturn, message: 'Purchase return created successfully' };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.view')
  @ApiOperation({ summary: 'List purchase returns' })
  async findAll(
    @Query('page') page?: number, @Query('limit') limit?: number, @Query('search') search?: string,
    @Query('companyId') companyId?: string, @Query('poId') poId?: string,
    @Query('status') status?: string, @Query('sortField') sortField?: string, @Query('sortOrder') sortOrder?: string,
    @Req() req?: any,
  ) {
    const result = await this.service.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search, companyId: resolveScopedCompanyId(req, companyId), poId, status, sortField, sortOrder,
    });
    return { success: true, ...result };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.view')
  @ApiOperation({ summary: 'Get purchase return by ID' })
  async findOne(@Param('id') id: string) {
    const purchaseReturn = await this.service.findOne(id);
    return { success: true, data: purchaseReturn };
  }

  @Patch(':id/approve')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve purchase return' })
  async approve(@Param('id') id: string, @Req() req: any) {
    const purchaseReturn = await this.service.approve(id, req?.erpUser?.id);
    return { success: true, data: purchaseReturn, message: 'Purchase return approved' };
  }

  @Patch(':id/ship')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ship purchase return' })
  async ship(@Param('id') id: string, @Req() req: any) {
    const purchaseReturn = await this.service.ship(id, req?.erpUser?.id);
    return { success: true, data: purchaseReturn, message: 'Purchase return shipped' };
  }

  @Patch(':id/complete')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.post')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete purchase return' })
  async complete(@Param('id') id: string, @Req() req: any) {
    const purchaseReturn = await this.service.complete(id, req?.erpUser?.id);
    return { success: true, data: purchaseReturn, message: 'Purchase return completed' };
  }

  @Patch(':id/cancel')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.update', 'procurement.return.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel purchase return' })
  async cancel(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: any) {
    const ctx = await buildActorContext(req, this.service.manager);
    const purchaseReturn = await this.service.cancel(id, req?.erpUser?.id, ctx, body);
    return { success: true, data: purchaseReturn, message: 'Purchase return cancelled' };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.update')
  @ApiOperation({ summary: 'Edit purchase return (DRAFT; Administrators may edit approved / shipped returns)' })
  async update(@Param('id') id: string, @Body() dto: any, @Req() req: any) {
    const purchaseReturn = await this.service.update(id, dto, req?.erpUser?.id, await buildActorContext(req, this.service.manager));
    return { success: true, data: purchaseReturn, message: 'Purchase return updated successfully' };
  }

  @Patch(':id/reopen')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.update', 'procurement.return.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reopen a cancelled purchase return as DRAFT (Administrator only)' })
  async reopen(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: any) {
    const purchaseReturn = await this.service.reopen(id, await buildActorContext(req, this.service.manager), body?.reason);
    return { success: true, data: purchaseReturn, message: 'Purchase return reopened as draft' };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.return.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete purchase return' })
  async remove(@Param('id') id: string, @Req() req: any) {
    const removed = await this.service.remove(id, await buildActorContext(req, this.service.manager));
    return { success: true, data: removed, message: 'Purchase return deleted successfully' };
  }
}
