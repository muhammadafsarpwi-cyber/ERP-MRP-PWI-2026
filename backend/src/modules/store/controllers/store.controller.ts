import { Controller, Get, Post, Put, Patch, Delete, Body, Param, Query, UseGuards, Req } from '@nestjs/common';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { divisionScopeFromRequest } from '../../../common/division-scope.util';
import { StoreService } from '../services/store.service';
import { StoreDashboardService } from '../services/store-dashboard.service';
import { StoreMaterialTraceService } from '../services/store-material-trace.service';
import {
  CreateStoreDto,
  UpdateStoreDto,
  CreateStoreItemDto,
  UpdateStoreItemDto,
  CreateMaterialRequestDto,
  UpdateMaterialRequestDto,
  ApproveRejectDto,
  ConvertToPrDto,
  UpdateEtaDto,
  CreateMaterialIssueDto,
  CreateMaterialReturnDto,
  UpdateMaterialIssuelinesDto,
  UpdateMaterialReturnLinesDto,
  StoreAdminActionDto,
  AdminEditMaterialRequestDto,
  StorePostOverrideDto,
  AdminEditToolRunDto,
} from '../dto/store.dto';
import { buildActorContext } from '../../procurement/utils/procurement-actor.util';
import { StoreActorContext } from '../services/store.service';

// PROMPT #27 — every store document here (stores, store_items, material
// requests / issues / returns) is division-scoped. The guard refuses an
// explicit out-of-scope `divisionId` from query, BODY or route with 403 —
// including on create, so a caller cannot mint a record attributed to a
// division they do not hold — and publishes the server-derived scope that
// `StoreService` intersects into every list and by-id lookup.
@Controller('store')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, PermissionGuard, DivisionScopeGuard)
@RequireOrgScope()
export class StoreController {
  constructor(
    private readonly storeService: StoreService,
    private readonly storeDashboardService: StoreDashboardService,
    private readonly storeMaterialTraceService: StoreMaterialTraceService,
  ) {}

  private getCompanyId(req: any): string {
    return req.erpUser?.defaultCompanyId || req.orgScopes?.[0]?.companyId;
  }

  private getUserId(req: any): string {
    return req.erpUser?.id || req.user?.id;
  }

  /**
   * Effective division scope for this request, taken from the server-side
   * auth context by `DivisionScopeGuard` — never from the query string.
   */
  private divisionScope(req: any): string[] | undefined {
    return divisionScopeFromRequest(req);
  }

  /**
   * Administrator / Super Administrator context, resolved from the
   * authenticated request only (never from client flags).
   */
  private async actor(req: any): Promise<StoreActorContext> {
    const ctx = await buildActorContext(req);
    return { ...ctx, userId: this.getUserId(req) };
  }

  // ==================== STORE MASTER ====================

  @Get('stores')
  @RequirePermission('store.view')
  async findAllStores(@Req() req: any, @Query() query: any) {
    return this.storeService.findAllStores(this.getCompanyId(req), query, this.divisionScope(req));
  }

  @Get('stores/:id')
  @RequirePermission('store.view')
  async findStoreById(@Param('id') id: string, @Req() req: any) {
    return this.storeService.findStoreById(id, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('stores')
  @RequirePermission('store.create')
  async createStore(@Body() dto: CreateStoreDto, @Req() req: any) {
    const companyId = this.getCompanyId(req) || dto.companyId;
    return this.storeService.createStore({ ...dto, companyId }, this.getUserId(req));
  }

  @Put('stores/:id')
  @RequirePermission('store.update')
  async updateStore(@Param('id') id: string, @Body() dto: UpdateStoreDto, @Req() req: any) {
    return this.storeService.updateStore(id, dto, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Delete('stores/:id')
  @RequirePermission('store.delete')
  async deleteStore(@Param('id') id: string, @Req() req: any) {
    return this.storeService.deleteStore(id, this.getCompanyId(req), this.divisionScope(req));
  }

  // ==================== STORE ITEMS ====================

  @Get('stores/:storeId/items')
  @RequirePermission('store.item.view')
  async findStoreItems(@Param('storeId') storeId: string, @Query() query: any, @Req() req: any) {
    return this.storeService.findStoreItems(storeId, query, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('stores/:storeId/items')
  @RequirePermission('store.item.create')
  async createStoreItem(@Param('storeId') storeId: string, @Body() body: CreateStoreItemDto, @Req() req: any) {
    return this.storeService.createStoreItem(storeId, body.itemId, body, this.getUserId(req), this.getCompanyId(req));
  }

  @Put('store-items/:id')
  @RequirePermission('store.item.update')
  async updateStoreItem(@Param('id') id: string, @Body() dto: UpdateStoreItemDto, @Req() req: any) {
    return this.storeService.updateStoreItem(id, dto, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  // Administrator overrides on Store Items (Item Master items flagged Store Item).
  @Patch('items/:itemId/admin-deactivate')
  @RequirePermission('store.item.view')
  async adminDeactivateStoreItem(@Param('itemId') itemId: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminSetStoreItemStatus(itemId, false, body?.reason, await this.actor(req), this.getCompanyId(req));
  }

  @Patch('items/:itemId/admin-reactivate')
  @RequirePermission('store.item.view')
  async adminReactivateStoreItem(@Param('itemId') itemId: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminSetStoreItemStatus(itemId, true, body?.reason, await this.actor(req), this.getCompanyId(req));
  }

  @Delete('items/:itemId/admin')
  @RequirePermission('store.item.view')
  async adminDeleteStoreItem(@Param('itemId') itemId: string, @Query('reason') reason: string, @Req() req: any) {
    return this.storeService.adminDeleteStoreItem(itemId, reason, await this.actor(req), this.getCompanyId(req));
  }

  @Put('items/:itemId/inline-sync')
  @RequirePermission('store.item.update')
  async syncStoreItemInline(
    @Param('itemId') itemId: string,
    @Body() body: { storeId?: string; locationDetail?: string | null; minStock?: number; reorderLevel?: number; maxStock?: number },
    @Req() req: any,
  ) {
    return this.storeService.syncStoreItemInline(itemId, body, this.getUserId(req), this.getCompanyId(req));
  }

  // ==================== MATERIAL REQUESTS ====================

  @Get('material-requests')
  @RequirePermission('store.request.view')
  async findAllMaterialRequests(@Req() req: any, @Query() query: any) {
    return this.storeService.findAllMaterialRequests(this.getCompanyId(req), {
      ...query,
      mine: query.mine === 'true',
      userId: query.mine === 'true' ? this.getUserId(req) : undefined,
    }, this.divisionScope(req));
  }

  @Get('material-requests/:id')
  @RequirePermission('store.request.view')
  async findMaterialRequestById(@Param('id') id: string, @Req() req: any) {
    return this.storeService.findMaterialRequestById(id, this.getCompanyId(req), this.divisionScope(req));
  }

  @Get('material-requests/:id/timeline')
  @RequirePermission('store.request.view')
  async getRequestTimeline(@Param('id') id: string, @Req() req: any) {
    return this.storeService.getRequestTimeline(id, this.getCompanyId(req), this.divisionScope(req));
  }

  @Get('material-requests/:id/eta')
  @RequirePermission('store.eta.view')
  async getEtaInfo(@Param('id') id: string, @Req() req: any) {
    return this.storeService.getEtaInfo(id, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests')
  @RequirePermission('store.request.create')
  async createMaterialRequest(@Body() dto: CreateMaterialRequestDto, @Req() req: any) {
    return this.storeService.createMaterialRequest({ ...dto, companyId: this.getCompanyId(req) } as any, this.getUserId(req));
  }

  @Put('material-requests/:id')
  @RequirePermission('store.request.update')
  async updateMaterialRequest(@Param('id') id: string, @Body() dto: UpdateMaterialRequestDto, @Req() req: any) {
    return this.storeService.updateMaterialRequest(id, dto, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests/:id/submit')
  @RequirePermission('store.request.submit')
  async submitMaterialRequest(@Param('id') id: string, @Req() req: any) {
    return this.storeService.submitMaterialRequest(id, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests/:id/approve')
  @RequirePermission('store.request.approve')
  async approveMaterialRequest(@Param('id') id: string, @Req() req: any, @Body() body: ApproveRejectDto) {
    return this.storeService.approveMaterialRequest(id, this.getUserId(req), body?.remarks, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests/:id/gm-approve')
  @RequirePermission('store.request.gm_approve')
  async gmApproveMaterialRequest(@Param('id') id: string, @Req() req: any, @Body() body: ApproveRejectDto) {
    return this.storeService.gmApproveMaterialRequest(id, this.getUserId(req), body?.remarks, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests/:id/reject')
  @RequirePermission('store.request.reject')
  async rejectMaterialRequest(@Param('id') id: string, @Req() req: any, @Body() body: ApproveRejectDto) {
    return this.storeService.rejectMaterialRequest(id, this.getUserId(req), body?.remarks, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests/:id/gm-reject')
  @RequirePermission('store.request.gm_approve')
  async gmRejectMaterialRequest(@Param('id') id: string, @Req() req: any, @Body() body: ApproveRejectDto) {
    return this.storeService.gmRejectMaterialRequest(id, this.getUserId(req), body?.remarks, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests/:id/cancel')
  @RequirePermission('store.request.update', 'store.request.delete')
  async cancelMaterialRequest(@Param('id') id: string, @Req() req: any) {
    return this.storeService.cancelMaterialRequest(id, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Delete('material-requests/:id')
  @RequirePermission('store.request.delete')
  async removeMaterialRequest(@Param('id') id: string, @Req() req: any) {
    return this.storeService.removeMaterialRequest(id, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  // Administrator overrides: any status, mandatory reason, atomic reversal, activity_logs audit.
  @Put('material-requests/:id/admin-edit')
  @RequirePermission('store.request.view')
  async adminEditMaterialRequest(@Param('id') id: string, @Body() body: AdminEditMaterialRequestDto, @Req() req: any) {
    return this.storeService.adminEditMaterialRequest(id, body, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Patch('material-requests/:id/admin-cancel')
  @RequirePermission('store.request.view')
  async adminCancelMaterialRequest(@Param('id') id: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminCancelMaterialRequest(id, body?.reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Patch('material-requests/:id/admin-reopen')
  @RequirePermission('store.request.view')
  async adminReopenMaterialRequest(@Param('id') id: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminReopenMaterialRequest(id, body?.reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Delete('material-requests/:id/admin')
  @RequirePermission('store.request.view')
  async adminDeleteMaterialRequest(@Param('id') id: string, @Query('reason') reason: string, @Req() req: any) {
    return this.storeService.adminDeleteMaterialRequest(id, reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests/:id/convert-pr')
  @RequirePermission('store.request.convert')
  async convertRequestToPr(
    @Param('id') id: string,
    @Req() req: any,
    @Body() body: ConvertToPrDto,
  ) {
    return this.storeService.convertRequestToPr(id, this.getUserId(req), this.getCompanyId(req), body, this.divisionScope(req));
  }

  @Post('material-requests/:id/acknowledge')
  @RequirePermission('store.request.acknowledge')
  async acknowledgeForProcurement(@Param('id') id: string, @Req() req: any) {
    return this.storeService.acknowledgeForProcurement(id, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-requests/:id/eta')
  @RequirePermission('store.eta.update')
  async updateEta(
    @Param('id') id: string,
    @Req() req: any,
    @Body() body: UpdateEtaDto,
  ) {
    return this.storeService.updateEta(id, this.getUserId(req), body, this.getCompanyId(req), this.divisionScope(req));
  }

  // ==================== MATERIAL ISSUES ====================

  @Get(['issues/part-machine-history', 'issue-notes/part-machine-history'])
  @RequirePermission('store.issue.view')
  async getPartMachineHistory(
    @Req() req: any,
    @Query('machineId') machineId: string,
    @Query('itemId') itemId: string,
    @Query('asOfDate') asOfDate?: string,
    @Query('excludeIssueId') excludeIssueId?: string,
  ) {
    return this.storeService.getPartMachineHistory(
      this.getCompanyId(req),
      machineId,
      itemId,
      asOfDate,
      excludeIssueId,
    );
  }

  @Get('issues/personnel-suggestions')
  @RequirePermission('store.issue.view')
  async getIssuePersonnelSuggestions(
    @Req() req: any,
    @Query('departmentId') departmentId?: string,
    @Query('machineId') machineId?: string,
  ) {
    return this.storeService.getIssuePersonnelSuggestions(
      this.getCompanyId(req),
      departmentId,
      machineId,
    );
  }

  @Get(['material-issues', 'issues'])
  @RequirePermission('store.issue.view')
  async findAllMaterialIssues(@Req() req: any, @Query() query: any) {
    return this.storeService.findAllMaterialIssues(this.getCompanyId(req), query, this.divisionScope(req));
  }

  @Get(['material-issues/:id', 'issues/:id'])
  @RequirePermission('store.issue.view')
  async findMaterialIssueById(@Param('id') id: string, @Req() req: any) {
    return this.storeService.findMaterialIssueById(id, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-issues')
  @RequirePermission('store.issue.create')
  async createMaterialIssue(@Body() dto: CreateMaterialIssueDto, @Req() req: any) {
    return this.storeService.createMaterialIssue({ ...dto, companyId: this.getCompanyId(req) } as any, this.getUserId(req), await this.actor(req));
  }

  @Put('material-issues/:id')
  @RequirePermission('store.issue.update')
  async updateMaterialIssue(@Param('id') id: string, @Body() body: UpdateMaterialIssuelinesDto, @Req() req: any) {
    const { reason, ...payload } = body;
    return this.storeService.updateMaterialIssue(
      id,
      payload,
      this.getUserId(req),
      this.getCompanyId(req),
      this.divisionScope(req),
      await this.actor(req),
      reason,
    );
  }

  @Post('material-issues/:id/post')
  @RequirePermission('store.issue.post')
  async postMaterialIssue(@Param('id') id: string, @Req() req: any, @Body() body?: StorePostOverrideDto) {
    return this.storeService.postMaterialIssue(
      id,
      this.getUserId(req),
      this.getCompanyId(req),
      this.divisionScope(req),
      await this.actor(req),
      body?.overrideReason,
    );
  }

  @Post('material-issues/:id/cancel')
  @RequirePermission('store.issue.cancel')
  async cancelMaterialIssue(@Param('id') id: string, @Req() req: any) {
    return this.storeService.cancelMaterialIssue(id, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Delete('material-issues/:id')
  @RequirePermission('store.issue.delete', 'store.issue.cancel')
  async removeMaterialIssue(@Param('id') id: string, @Req() req: any) {
    return this.storeService.removeMaterialIssue(id, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  // Administrator overrides (C3): any status, mandatory reason, atomic stock + GL reversal, activity_logs audit.

  @Patch('material-issues/:id/admin-cancel')
  @RequirePermission('store.issue.cancel')
  async adminCancelMaterialIssue(@Param('id') id: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminCancelMaterialIssue(id, body?.reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Patch('material-issues/:id/admin-reopen')
  @RequirePermission('store.issue.cancel')
  async adminReopenMaterialIssue(@Param('id') id: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminReopenMaterialIssue(id, body?.reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Delete('material-issues/:id/admin')
  @RequirePermission('store.issue.delete', 'store.issue.cancel')
  async adminDeleteMaterialIssue(@Param('id') id: string, @Query('reason') reason: string, @Req() req: any) {
    return this.storeService.adminDeleteMaterialIssue(id, reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  // ==================== MATERIAL RETURNS ====================

  @Get('material-returns')
  @RequirePermission('store.return.view')
  async findAllMaterialReturns(@Req() req: any, @Query() query: any) {
    return this.storeService.findAllMaterialReturns(this.getCompanyId(req), query, this.divisionScope(req));
  }

  @Get('material-returns/:id')
  @RequirePermission('store.return.view')
  async findMaterialReturnById(@Param('id') id: string, @Req() req: any) {
    return this.storeService.findMaterialReturnById(id, this.getCompanyId(req), this.divisionScope(req));
  }

  @Post('material-returns')
  @RequirePermission('store.return.create')
  async createMaterialReturn(@Body() dto: CreateMaterialReturnDto, @Req() req: any) {
    return this.storeService.createMaterialReturn({ ...dto, companyId: this.getCompanyId(req) } as any, this.getUserId(req), await this.actor(req));
  }

  @Put('material-returns/:id')
  @RequirePermission('store.return.update')
  async updateMaterialReturn(@Param('id') id: string, @Body() body: UpdateMaterialReturnLinesDto, @Req() req: any) {
    return this.storeService.updateMaterialReturn(
      id,
      body.lines,
      this.getUserId(req),
      this.getCompanyId(req),
      this.divisionScope(req),
      await this.actor(req),
      body.reason,
    );
  }

  @Post('material-returns/:id/post')
  @RequirePermission('store.return.post')
  async postMaterialReturn(@Param('id') id: string, @Req() req: any, @Body() body?: StorePostOverrideDto) {
    return this.storeService.postMaterialReturn(
      id,
      this.getUserId(req),
      this.getCompanyId(req),
      this.divisionScope(req),
      await this.actor(req),
      body?.overrideReason,
    );
  }

  @Post('material-returns/:id/cancel')
  @RequirePermission('store.return.update', 'store.return.delete')
  async cancelMaterialReturn(@Param('id') id: string, @Req() req: any) {
    return this.storeService.cancelMaterialReturn(id, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Delete('material-returns/:id')
  @RequirePermission('store.return.delete')
  async removeMaterialReturn(@Param('id') id: string, @Req() req: any) {
    return this.storeService.removeMaterialReturn(id, this.getUserId(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Patch('material-returns/:id/admin-cancel')
  @RequirePermission('store.return.update', 'store.return.delete')
  async adminCancelMaterialReturn(@Param('id') id: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminCancelMaterialReturn(id, body?.reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Patch('material-returns/:id/admin-reopen')
  @RequirePermission('store.return.update', 'store.return.delete')
  async adminReopenMaterialReturn(@Param('id') id: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminReopenMaterialReturn(id, body?.reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  @Delete('material-returns/:id/admin')
  @RequirePermission('store.return.delete')
  async adminDeleteMaterialReturn(@Param('id') id: string, @Query('reason') reason: string, @Req() req: any) {
    return this.storeService.adminDeleteMaterialReturn(id, reason, await this.actor(req), this.getCompanyId(req), this.divisionScope(req));
  }

  // ==================== STOCK VS LEDGER RECONCILIATION ====================

  @Get('stock-reconciliation')
  @RequirePermission('store.view')
  async getStockReconciliation(@Req() req: any, @Query('storeId') storeId?: string) {
    return this.storeService.getStockReconciliation(this.getCompanyId(req), { storeId }, this.divisionScope(req));
  }

  // ==================== MACHINE TOOLING & BELT LIFE HISTORY ====================

  @Get('tool-life-history')
  @RequirePermission('store.view')
  async getToolLifeHistory(
    @Req() req: any,
    @Query('machineId') machineId?: string,
    @Query('itemId') itemId?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.storeService.getToolLifeHistory(this.getCompanyId(req), { machineId, itemId, status, search, from, to });
  }

  // Administrator overrides on machine tooling runs (reason + activity_logs audit, machine row locked).
  @Patch('tool-runs/:id/admin-close')
  @RequirePermission('store.view')
  async adminCloseToolRun(@Param('id') id: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminToolRun('close', this.getCompanyId(req), id, body?.reason, await this.actor(req));
  }

  @Patch('tool-runs/:id/admin-reopen')
  @RequirePermission('store.view')
  async adminReopenToolRun(@Param('id') id: string, @Body() body: StoreAdminActionDto, @Req() req: any) {
    return this.storeService.adminToolRun('reopen', this.getCompanyId(req), id, body?.reason, await this.actor(req));
  }

  @Put('tool-runs/:id/admin-edit')
  @RequirePermission('store.view')
  async adminEditToolRun(@Param('id') id: string, @Body() body: AdminEditToolRunDto, @Req() req: any) {
    return this.storeService.adminToolRun('edit', this.getCompanyId(req), id, body?.reason, await this.actor(req), body);
  }

  @Delete('tool-runs/:id/admin')
  @RequirePermission('store.view')
  async adminVoidToolRun(@Param('id') id: string, @Query('reason') reason: string, @Req() req: any) {
    return this.storeService.adminToolRun('void', this.getCompanyId(req), id, reason, await this.actor(req));
  }

  // ==================== DASHBOARD ====================

  @Get('dashboard')
  @RequirePermission('store.view')
  async getDashboard(@Req() req: any) {
    return this.storeService.getDashboard(this.getCompanyId(req), this.divisionScope(req));
  }

  @Get('dashboard/summary')
  @RequirePermission('store.view')
  async getDashboardSummary(@Req() req: any, @Query() query: any) {
    return this.storeDashboardService.getSummary(this.getCompanyId(req), query, this.divisionScope(req));
  }

  // ==================== MATERIAL LIFECYCLE HISTORY & ETA ====================
  //
  // PROMPT #27 — these three endpoints were the last unscoped surfaces in this
  // controller. The two DELETEs are destructive writes against
  // `stock_ledger`, which carries a real `division_id`, so a caller holding
  // only `store.item.view` could previously delete another division's ledger
  // row. All three now receive the server-derived scope.

  @Get('lifecycle/items/:itemId')
  @RequirePermission('store.item.view')
  async getItemLifecycle(@Req() req: any, @Param('itemId') itemId: string, @Query() query: any) {
    return this.storeMaterialTraceService.getItemLifecycle(
      this.getCompanyId(req), itemId, query, this.divisionScope(req),
    );
  }

  @Delete('lifecycle/ledger/:id')
  @RequirePermission('store.ledger.delete', 'store.item.delete')
  async deleteLedgerRow(@Req() req: any, @Param('id') id: string) {
    return this.storeMaterialTraceService.deleteLedgerRow(this.getCompanyId(req), id, this.divisionScope(req));
  }

  @Delete('lifecycle/ledger/item/:itemId/dummy')
  @RequirePermission('store.ledger.delete', 'store.item.delete')
  async deleteDummyLedgerRows(@Req() req: any, @Param('itemId') itemId: string) {
    return this.storeMaterialTraceService.deleteDummyLedgerRows(
      this.getCompanyId(req), itemId, this.divisionScope(req),
    );
  }
}