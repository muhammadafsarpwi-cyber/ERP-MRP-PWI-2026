import { Controller, Get, Post, Patch, Delete, Body, Param, Query, Req, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { SalesInvoiceService } from '../services/sales-invoice.service';
import { ArReversalService } from '../services/ar-reversal.service';
import { CreateSalesInvoiceDto } from '../dto';
import { RecordInvoicePaymentDto } from '../dto/customer-receipt.dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { divisionScopeFromRequest } from '../../../common/division-scope.util';

@ApiTags('sales/invoices')
@Controller('sales/invoices')
// PROMPT #27 — invoices carry no `division_id`; they inherit the billing
// order's. The guard still belongs here so an explicit out-of-scope
// `divisionId` is refused before the service ever runs.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class SalesInvoiceController {
  constructor(
    private readonly service: SalesInvoiceService,
    private readonly reversalService: ArReversalService,
  ) {}

  /** Server-derived division scope for this request (see SalesOrderController). */
  private divisionScope(req: any): string[] | undefined {
    return divisionScopeFromRequest(req);
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.view')
  @ApiOperation({ summary: 'List sales invoices' })
  async findAll(
    @Req() req: any,
    @Query('page') page?: number, @Query('limit') limit?: number, @Query('search') search?: string,
    @Query('customerId') customerId?: string, @Query('divisionId') divisionId?: string,
    @Query('status') status?: string, @Query('sortField') sortField?: string, @Query('sortOrder') sortOrder?: string,
  ) {
    const companyId = req.erpUser?.defaultCompanyId;
    const result = await this.service.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search, companyId, customerId, status, sortField, sortOrder,
      divisionId, allowedDivisionIds: this.divisionScope(req),
    });
    return { success: true, ...result };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.view')
  @ApiOperation({ summary: 'Get sales invoice by ID' })
  async findOne(@Req() req: any, @Param('id') id: string) {
    const companyId = req.erpUser?.defaultCompanyId;
    const invoice = await this.service.findOne(id, companyId, this.divisionScope(req));
    return { success: true, data: invoice };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.create')
  @ApiOperation({ summary: 'Create sales invoice' })
  async create(@Req() req: any, @Body() dto: CreateSalesInvoiceDto) {
    const userId = req.user?.id;
    dto.companyId = req.erpUser?.defaultCompanyId;
    const invoice = await this.service.create(dto, userId);
    return { success: true, data: invoice, message: 'Sales invoice created successfully' };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.update')
  @ApiOperation({ summary: 'Update sales invoice' })
  async update(@Req() req: any, @Param('id') id: string, @Body() dto: Partial<CreateSalesInvoiceDto>) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const invoice = await this.service.update(id, dto, userId, companyId, this.divisionScope(req), req);
    return { success: true, data: invoice, message: 'Sales invoice updated successfully' };
  }

  @Patch(':id/post')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.post')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Post sales invoice' })
  async post(@Req() req: any, @Param('id') id: string) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const invoice = await this.service.post(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: invoice, message: 'Sales invoice posted' };
  }

  @Patch(':id/record-payment')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.post')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record payment for sales invoice via unified Receipt & Ledger engine' })
  async recordPayment(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: RecordInvoicePaymentDto,
  ) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    const invoice = await this.service.recordPayment(id, body, userId, companyId, this.divisionScope(req));
    return {
      success: true,
      data: invoice,
      receipt: (invoice as any).receipt || null,
      message: (invoice as any).receipt?.receiptNumber
        ? `Payment recorded (${(invoice as any).receipt.receiptNumber})`
        : 'Payment recorded successfully',
    };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Move an unpaid invoice to the Recycle Bin (reversible)' })
  async remove(@Req() req: any, @Param('id') id: string, @Body() body: any, @Query('reason') reasonQuery?: string) {
    const userId = req.user?.id;
    const companyId = req.erpUser?.defaultCompanyId;
    // A reason routes to the Administrator path, which reverses a posted invoice first.
    const reason = body?.reason ?? reasonQuery;
    if (reason) {
      const data = await this.reversalService.deleteInvoice(id, reason, body?.force === true, req, companyId, this.divisionScope(req));
      return { success: true, data, message: `Invoice ${data.invoiceNo} reversed and moved to the Recycle Bin` };
    }
    const invoice = await this.service.remove(id, userId, companyId, this.divisionScope(req));
    return { success: true, data: invoice, message: 'Invoice moved to the Recycle Bin' };
  }

  @Patch(':id/admin-cancel')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.post', 'sales.invoices.update', 'sales.invoices.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Administrator: cancel and reverse a posted invoice (optional forced cascade of payments and credit notes)' })
  async adminCancel(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const data = await this.reversalService.cancelInvoice(
      id, body?.reason, body?.force === true, req, req.erpUser?.defaultCompanyId, this.divisionScope(req),
    );
    return { success: true, data, message: `Invoice ${data.invoiceNo} cancelled and reversed` };
  }

  @Patch(':id/reopen')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.invoices.post', 'sales.invoices.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Administrator: reopen a cancelled invoice (re-posted when it had been posted)' })
  async reopen(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const data = await this.reversalService.reopenInvoice(id, body?.reason, req, req.erpUser?.defaultCompanyId, this.divisionScope(req));
    return { success: true, data, message: `Invoice ${data.invoiceNo} reopened` };
  }
}
