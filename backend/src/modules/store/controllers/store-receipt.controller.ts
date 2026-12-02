import { Controller, Get, Post, Patch, Delete, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req, BadRequestException, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { GoodsReceiptService } from '../../procurement/services/goods-receipt.service';
import { CreateGoodsReceiptDto } from '../../procurement/dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { extractAuditActor } from '../../../common/utils/admin-override.util';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { STORE_ADMIN_REASON_MIN } from '../services/store.service';

/**
 * Store-facing goods-receipt surface.
 *
 * Reuses the existing procurement goods-receipt engine (deduplication rule:
 * never duplicate GRN logic) while exposing it through the Store module's own
 * store.receive.* permission gates. This lets store/inventory roles receive and
 * post goods into store stock without being granted the full procurement
 * permission set.
 *
 * PROMPT #27 — no division filter is applied here, deliberately. Proven
 * against the live schema, not assumed:
 *   - `goods_receipts` has NO `division_id` column (its full column list is
 *     id, created_*, is_active, company_id, receipt_code, po_id, supplier_id,
 *     warehouse_id, receipt_date, delivery_note_number, grn_number, status,
 *     inspected_by, inspected_at, posted_by, posted_at, notes).
 *   - Its only organisational FK is `warehouse_id`, and `warehouses` itself has
 *     NO `division_id` — so there is no transitive path from a GRN to a
 *     division, direct or indirect.
 *   - A GRN is company-scoped: goods land in company stock and are attributed
 *     to a division only later, by the issue / return / ledger documents, all
 *     of which ARE division-scoped and enforced in `StoreService` and
 *     `StockLedgerService`.
 * The same holds for every other procurement table (purchase orders,
 * requisitions, invoices, returns, RFQs, quotations, suppliers) — none has a
 * `division_id`, and their only organisational FK is `warehouse_id`.
 *
 * The guard is still registered so that an explicit `?divisionId=` naming a
 * division the caller does not hold is refused with 403 rather than silently
 * ignored, and so the rule is uniform across every Store surface.
 */
@ApiTags('store/receipts')
@Controller('store/receipts')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, PermissionGuard, DivisionScopeGuard)
@RequireOrgScope()
@ApiBearerAuth()
export class StoreReceiptController {
  constructor(
    private readonly service: GoodsReceiptService,
    @InjectEntityManager() private readonly entityManager: EntityManager,
  ) {}

  private getCompanyId(req: any): string | undefined {
    return req.erpUser?.defaultCompanyId || req.orgScopes?.[0]?.companyId;
  }

  private getUserId(req: any): string | undefined {
    return req.erpUser?.id;
  }

  @Post()
  @RequirePermission('store.receive.create')
  @ApiOperation({ summary: 'Create goods receipt (store)' })
  async create(@Body() dto: CreateGoodsReceiptDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const receipt = await this.service.create({ ...dto, companyId: companyId || dto.companyId });
    return { success: true, data: receipt, message: 'Goods receipt created successfully' };
  }

  @Get()
  @RequirePermission('store.receive.view')
  @ApiOperation({ summary: 'List goods receipts (store)' })
  async findAll(
    @Query('page') page?: number, @Query('limit') limit?: number, @Query('search') search?: string,
    @Query('companyId') companyId?: string, @Query('poId') poId?: string,
    @Query('status') status?: string, @Query('sortField') sortField?: string, @Query('sortOrder') sortOrder?: string,
    @Req() req?: any,
  ) {
    const defaultCompanyId = this.getCompanyId(req);
    const result = await this.service.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search,
      // H1: always the caller's own company; a client-supplied companyId can only match it.
      companyId: defaultCompanyId || companyId, poId, status, sortField, sortOrder,
    });
    return { success: true, ...result };
  }

  @Get(':id')
  @RequirePermission('store.receive.view')
  @ApiOperation({ summary: 'Get goods receipt by ID (store)' })
  async findOne(@Param('id') id: string, @Req() req?: any) {
    const receipt = await this.service.findOne(id, this.getCompanyId(req));
    return { success: true, data: receipt };
  }

  @Patch(':id/receive')
  @RequirePermission('store.receive.update', 'store.receive.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark goods receipt as received (store)' })
  async receive(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.receive(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt marked as received' };
  }

  @Patch(':id/inspect')
  @RequirePermission('store.receive.update', 'store.receive.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Inspect goods receipt (store)' })
  async inspect(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.inspect(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt moved to inspection' };
  }

  @Patch(':id/accept')
  @RequirePermission('store.receive.update', 'store.receive.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept goods receipt (store)' })
  async accept(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.accept(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt accepted' };
  }

  @Patch(':id/reject')
  @RequirePermission('store.receive.update', 'store.receive.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject goods receipt (store)' })
  async reject(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.reject(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt rejected' };
  }

  @Patch(':id/post')
  @RequirePermission('store.receive.post')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Post goods receipt to stock (store)' })
  async post(@Param('id') id: string, @Req() req: any) {
    const receipt = await this.service.post(id, this.getUserId(req), this.getCompanyId(req));
    return { success: true, data: receipt, message: 'Goods receipt posted' };
  }

  /**
   * Administrator / Super Administrator context from the authenticated request
   * only (never from client flags).
   */
  private async actor(req: any) {
    const ctx = await this.service.buildOverrideContext(req);
    return { ...ctx, userId: this.getUserId(req) };
  }

  private requireReason(reason?: string | null): string {
    const text = String(reason ?? '').trim();
    if (text.length < STORE_ADMIN_REASON_MIN) {
      throw new BadRequestException(`A reason of at least ${STORE_ADMIN_REASON_MIN} characters is required for this action.`);
    }
    return text.slice(0, 500);
  }

  /** Store-level audit row carrying the operator's reason (the GRN engine writes its own reversal audit). */
  private async auditReason(req: any, action: string, receipt: any, previousStatus: string, details: string, reason: string) {
    await recordActivityLog(this.entityManager, {
      actor: extractAuditActor(req),
      actorId: this.getUserId(req),
      action,
      targetType: 'STORE_MATERIAL_RECEIPT',
      targetId: receipt.id,
      targetName: receipt.grnNumber || receipt.receiptCode || receipt.id,
      details: `[Status: ${previousStatus}] ${details} Reason: ${reason}`,
    });
  }

  @Patch(':id/cancel')
  @RequirePermission('store.receive.update', 'store.receive.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel goods receipt (store). A posted receipt is reversed by an Administrator only, with a reason.' })
  async cancel(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const existing = await this.service.findOne(id, companyId);
    const wasPosted = existing.status === 'POSTED' || Boolean((existing as any).postedAt);
    const ctx = await this.actor(req);
    let reason = String(body?.reason ?? '').trim();
    if (wasPosted) {
      if (!ctx.isAdmin) {
        throw new ForbiddenException('This receipt is posted to stock. Only an Administrator can cancel it.');
      }
      reason = this.requireReason(reason);
    }
    const receipt = await this.service.cancel(id, this.getUserId(req), companyId, ctx);
    if (wasPosted) {
      await this.auditReason(req, 'ADMIN_OVERRIDE_CANCEL', existing, existing.status,
        `Administrator cancelled posted receipt ${existing.receiptCode}; stock and GRN accrual reversed.`, reason);
    }
    return { success: true, data: receipt, message: 'Goods receipt cancelled and stock reversed successfully' };
  }

  @Patch(':id/reopen')
  @RequirePermission('store.receive.update', 'store.receive.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reopen a cancelled or rejected goods receipt as DRAFT (Administrator only, with a reason)' })
  async reopen(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: any) {
    const reason = this.requireReason(body?.reason);
    const companyId = this.getCompanyId(req);
    const ctx = await this.actor(req);
    if (!ctx.isAdmin) throw new ForbiddenException('Only an Administrator can reopen a goods receipt.');
    const existing = await this.service.findOne(id, companyId);
    const receipt = await this.service.reopen(id, ctx, companyId, reason);
    await this.auditReason(req, 'ADMIN_OVERRIDE_REOPEN', existing, existing.status,
      `Administrator reopened receipt ${existing.receiptCode} as DRAFT.`, reason);
    return { success: true, data: receipt, message: 'Goods receipt reopened as draft' };
  }

  @Delete(':id')
  @RequirePermission('store.receive.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete goods receipt (store). A posted receipt is reversed and deleted by an Administrator only, with a reason.' })
  async remove(@Param('id') id: string, @Query('reason') reasonQuery: string | undefined, @Req() req: any) {
    // H1: company-scoped lookup first - a receipt of another company is refused, never deleted.
    const companyId = this.getCompanyId(req);
    const existing = await this.service.findOne(id, companyId);
    const wasPosted = existing.status === 'POSTED' || Boolean((existing as any).postedAt);
    const ctx = await this.actor(req);
    let reason = String(reasonQuery ?? '').trim();
    if (wasPosted) {
      if (!ctx.isAdmin) {
        throw new ForbiddenException('This receipt reached stock. Only an Administrator can delete it; cancel it instead.');
      }
      reason = this.requireReason(reason);
    }
    await this.service.remove(id, ctx, companyId);
    if (wasPosted) {
      await this.auditReason(req, 'ADMIN_OVERRIDE_DELETE', existing, existing.status,
        `Administrator deleted receipt ${existing.receiptCode} after reversing its stock and GRN accrual.`, reason);
    }
    return { success: true, message: 'Goods receipt deleted successfully' };
  }
}
