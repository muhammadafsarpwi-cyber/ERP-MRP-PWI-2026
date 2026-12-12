import { Controller, Get, Post, Patch, Delete, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req, UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { GoodsReceiptService } from '../services/goods-receipt.service';
import { CreateGoodsReceiptDto, UpdateGoodsReceiptDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { ProcurementAuditInterceptor } from '../interceptors/procurement-audit.interceptor';

/**
 * Store users work on the same receipts, so the create / edit / receive /
 * inspect / post handlers also accept the matching store.receive.* right (the
 * same rights that gate /store/receipts). Cancel, reopen and delete stay
 * procurement-only on purpose.
 */
@ApiTags('procurement/receipts')
@Controller('procurement/receipts')
@UseGuards(SupabaseJwtGuard)
@UseInterceptors(ProcurementAuditInterceptor)
@ApiBearerAuth()
export class GoodsReceiptController {
  constructor(private readonly service: GoodsReceiptService) {}

  private getCompanyId(req: any): string | undefined {
    return req.erpUser?.defaultCompanyId || req.orgScopes?.[0]?.companyId;
  }

  private getUserId(req: any): string | undefined {
    return req.erpUser?.id;
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.create', 'store.receive.create')
  @ApiOperation({ summary: 'Create goods receipt' })
  async create(@Body() dto: CreateGoodsReceiptDto, @Req() req: any) {
    const ctx = await this.service.buildOverrideContext(req);
    const receipt = await this.service.create(dto, this.getUserId(req), ctx);
    return { success: true, data: receipt, message: 'Goods receipt created successfully' };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.view')
  @ApiOperation({ summary: 'List goods receipts' })
  async findAll(
    @Query('page') page?: number, @Query('limit') limit?: number, @Query('search') search?: string,
    @Query('companyId') companyId?: string, @Query('poId') poId?: string,
    @Query('status') status?: string, @Query('sortField') sortField?: string, @Query('sortOrder') sortOrder?: string,
  ) {
    const result = await this.service.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search, companyId, poId, status, sortField, sortOrder,
    });
    return { success: true, ...result };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.view')
  @ApiOperation({ summary: 'Get goods receipt by ID' })
  async findOne(@Param('id') id: string) {
    const receipt = await this.service.findOne(id);
    return { success: true, data: receipt };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.update', 'procurement.receipt.create', 'store.receive.update', 'store.receive.create')
  @ApiOperation({ summary: 'Update goods receipt' })
  async update(@Param('id') id: string, @Body() dto: UpdateGoodsReceiptDto, @Req() req: any) {
    const ctx = await this.service.buildOverrideContext(req);
    const receipt = await this.service.update(id, dto, this.getUserId(req), this.getCompanyId(req), ctx);
    return { success: true, data: receipt, message: 'Goods receipt updated successfully' };
  }

  @Patch(':id/cancel')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.update', 'procurement.receipt.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel / Reverse goods receipt' })
  async cancel(@Param('id') id: string, @Req() req: any) {
    const ctx = await this.service.buildOverrideContext(req);
    const receipt = await this.service.cancel(id, this.getUserId(req), this.getCompanyId(req), ctx);
    return { success: true, data: receipt, message: 'Goods receipt cancelled and stock reversed successfully' };
  }

  @Patch(':id/receive')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.update', 'procurement.receipt.create', 'store.receive.update', 'store.receive.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark goods receipt as received' })
  async receive(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.receive(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt marked as received' };
  }

  @Patch(':id/inspect')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.inspect', 'store.receive.update', 'store.receive.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Inspect goods receipt' })
  async inspect(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.inspect(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt moved to inspection' };
  }

  @Patch(':id/accept')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.inspect', 'store.receive.update', 'store.receive.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept goods receipt' })
  async accept(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.accept(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt accepted' };
  }

  @Patch(':id/reject')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.inspect', 'store.receive.update', 'store.receive.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject goods receipt' })
  async reject(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.reject(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt rejected' };
  }

  @Patch(':id/post')
  @RequireOrgScope()
  @UseGuards(OrgScopeGuard)
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.post', 'store.receive.post')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Post goods receipt' })
  async post(@Param('id') id: string, @Req() req: any) {
    const ctx = await this.service.buildOverrideContext(req);
    const receipt = await this.service.post(id, this.getUserId(req), this.getCompanyId(req), ctx);
    return { success: true, data: receipt, message: 'Goods receipt posted' };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete goods receipt' })
  async remove(@Param('id') id: string, @Req() req: any) {
    const ctx = await this.service.buildOverrideContext(req);
    const removed = await this.service.remove(id, { ...ctx, userId: this.getUserId(req) }, this.getCompanyId(req));
    return { success: true, data: removed, message: 'Goods receipt deleted successfully' };
  }

  @Patch(':id/reopen')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.receipt.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reopen a cancelled or rejected goods receipt as DRAFT (Administrator only)' })
  async reopen(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: any) {
    const ctx = await this.service.buildOverrideContext(req);
    const receipt = await this.service.reopen(id, { ...ctx, userId: this.getUserId(req) }, this.getCompanyId(req), body?.reason);
    return { success: true, data: receipt, message: 'Goods receipt reopened as draft' };
  }
}
