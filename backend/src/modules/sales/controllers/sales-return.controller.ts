import { Controller, Get, Post, Patch, Body, Param, Query, Req, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { SalesReturnService } from '../services/sales-return.service';
import { ArReversalService } from '../services/ar-reversal.service';
import { CreateSalesReturnDto, ReceiveSalesReturnDto, RejectSalesReturnDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { divisionScopeFromRequest } from '../../../common/division-scope.util';

@ApiTags('sales/returns')
@Controller('sales/returns')
// PROMPT #27 — returns inherit the source order's division; the guard refuses
// an explicit out-of-scope `divisionId` before the service runs.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class SalesReturnController {
  constructor(
    private readonly service: SalesReturnService,
    private readonly reversalService: ArReversalService,
  ) {}

  /** Server-derived division scope for this request (see SalesOrderController). */
  private divisionScope(req: any): string[] | undefined {
    return divisionScopeFromRequest(req);
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.view')
  @ApiOperation({ summary: 'List sales returns' })
  async findAll(
    @Req() req: any,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
    @Query('customerId') customerId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('status') status?: string,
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
      status,
      sortField,
      sortOrder,
      divisionId,
      allowedDivisionIds: this.divisionScope(req),
    });
    return { success: true, ...result };
  }

  @Get('invoice/:invoiceId/returnable-items')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.view')
  @ApiOperation({ summary: 'Get returnable items with delivered and returned quantities for an invoice' })
  async getReturnableItems(@Req() req: any, @Param('invoiceId') invoiceId: string) {
    const companyId = req.erpUser?.defaultCompanyId;
    const data = await this.service.getReturnableItems(invoiceId, companyId, this.divisionScope(req));
    return { success: true, data };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.view')
  @ApiOperation({ summary: 'Get sales return by ID with full traceability chain' })
  async findOne(@Req() req: any, @Param('id') id: string) {
    const companyId = req.erpUser?.defaultCompanyId;
    const salesReturn = await this.service.findOne(id, companyId, this.divisionScope(req));
    return { success: true, data: salesReturn };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.create')
  @ApiOperation({ summary: 'Create sales return' })
  async create(@Req() req: any, @Body() dto: CreateSalesReturnDto) {
    const userId = req.user?.id;
    dto.companyId = req.erpUser?.defaultCompanyId;
    const salesReturn = await this.service.create(dto, userId);
    return { success: true, data: salesReturn, message: 'Sales return created successfully' };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.update')
  @ApiOperation({ summary: 'Update sales return (DRAFT; Administrators may override later statuses)' })
  async update(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const salesReturn = await this.service.update(id, dto, userId, companyId, this.divisionScope(req), req);
    return { success: true, data: salesReturn, message: 'Sales return updated successfully' };
  }

  @Patch(':id/submit')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Submit sales return for approval' })
  async submit(@Req() req: any, @Param('id') id: string) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const salesReturn = await this.service.submit(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: salesReturn, message: 'Sales return submitted successfully' };
  }

  @Patch(':id/approve')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve sales return' })
  async approve(@Req() req: any, @Param('id') id: string) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const salesReturn = await this.service.approve(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: salesReturn, message: 'Sales return approved' };
  }

  @Patch(':id/receive')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Receive returned finished goods into inventory' })
  async receive(@Req() req: any, @Param('id') id: string, @Body() body?: ReceiveSalesReturnDto) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const salesReturn = await this.service.receiveStock(id, body?.warehouseId, userId, companyId, this.divisionScope(req));
    return { success: true, data: salesReturn, message: 'Finished goods stock received into inventory successfully' };
  }

  @Patch(':id/credit-note')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate Credit Note and post credit to Customer Ledger' })
  async generateCreditNote(@Req() req: any, @Param('id') id: string) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const salesReturn = await this.service.generateCreditNote(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: salesReturn, message: 'Credit Note generated and posted to Customer Ledger' };
  }

  @Patch(':id/reject')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject sales return' })
  async reject(@Req() req: any, @Param('id') id: string, @Body() body: RejectSalesReturnDto) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const salesReturn = await this.service.reject(id, body?.reason, userId, companyId, this.divisionScope(req));
    return { success: true, data: salesReturn, message: 'Sales return rejected' };
  }

  @Patch(':id/cancel')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel sales return' })
  async cancel(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    // A reason routes to the Administrator path, which can also undo a posted
    // credit note and returned stock. Without one, only unposted returns cancel.
    if (body?.reason) {
      const data = await this.reversalService.reverseCreditNote(id, body.reason, req, companyId, this.divisionScope(req), 'CANCEL');
      return { success: true, data, message: `Sales return ${data.returnNumber} cancelled and reversed` };
    }
    const salesReturn = await this.service.cancel(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: salesReturn, message: 'Sales return cancelled' };
  }

  @Patch(':id/reverse-credit-note')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Administrator: reverse a posted credit note (GL, invoice balance and customer ledger restored)' })
  async reverseCreditNote(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const data = await this.reversalService.reverseCreditNote(
      id, body?.reason, req, req.erpUser?.defaultCompanyId, this.divisionScope(req), 'REVERSE',
    );
    return { success: true, data, message: `Credit note ${data.creditNoteNumber || data.returnNumber} reversed` };
  }

  @Patch(':id/reopen')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.returns.approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Administrator: reopen a cancelled or rejected sales return' })
  async reopen(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const data = await this.reversalService.reopenReturn(id, body?.reason, req, req.erpUser?.defaultCompanyId, this.divisionScope(req));
    return { success: true, data, message: `Sales return ${data.returnNumber} reopened` };
  }
}
