import { Controller, Get, Post, Patch, Delete, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req, UseInterceptors } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiQuery, ApiBearerAuth } from '@nestjs/swagger';
import { SupplierService } from '../services/supplier.service';
import { SupplierLedgerService } from '../services/supplier-ledger.service';
import { assertCompanyInScope } from '../../../common/company-scope.util';
import { CreateSupplierDto, CreateSupplierItemDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { ProcurementAuditInterceptor } from '../interceptors/procurement-audit.interceptor';

@ApiTags('procurement/suppliers')
@Controller('procurement/suppliers')
// H5: rejects an explicit out-of-scope divisionId (query/body/params) and
// denies callers with no division access at all.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@UseInterceptors(ProcurementAuditInterceptor)
@ApiBearerAuth()
export class SupplierController {
  constructor(
    private readonly supplierService: SupplierService,
    private readonly ledgerService: SupplierLedgerService,
  ) {}

  @Get('balances')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier.view')
  @ApiOperation({ summary: 'Accounts Payable balance and unbilled receipts per supplier (base currency)' })
  async balances(@Query('companyId') companyId: string | undefined, @Req() req: any) {
    const data = await this.ledgerService.getBalances(resolveScopedCompanyId(req, companyId));
    return { success: true, data };
  }

  @Get(':id/ledger')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier.view')
  @ApiOperation({ summary: 'Supplier Ledger (AP subledger): invoices, payments, debit notes, open invoices and POs' })
  async ledger(
    @Param('id') id: string,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Req() req: any,
  ) {
    const supplier = await this.supplierService.findOne(id);
    assertCompanyInScope(req, supplier.companyId);
    const data = await this.ledgerService.getLedger(id, supplier.companyId, { from, to });
    return { success: true, data };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier.create')
  @ApiOperation({ summary: 'Create a supplier' })
  async create(@Body() dto: CreateSupplierDto, @Req() req: any) {
    const companyId = resolveScopedCompanyId(req, dto.companyId);
    const userId = req.erpUser?.id || req.user?.id;
    const supplier = await this.supplierService.create({ ...dto, companyId }, userId);
    return { success: true, data: supplier, message: 'Supplier created successfully' };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier.view')
  @ApiOperation({ summary: 'List suppliers' })
  async findAll(
    @Query('page') page?: number, @Query('limit') limit?: number, @Query('search') search?: string,
    @Query('companyId') companyId?: string, @Query('status') status?: string,
    @Query('sortField') sortField?: string, @Query('sortOrder') sortOrder?: string,
    @Req() req?: any,
  ) {
    const result = await this.supplierService.findAll({
      page: Number(page) || 1, limit: Number(limit) || 20, search, companyId: resolveScopedCompanyId(req, companyId), status, sortField, sortOrder,
    });
    return { success: true, ...result };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier.view')
  @ApiOperation({ summary: 'Get supplier by ID' })
  async findOne(@Param('id') id: string, @Req() req: any) {
    const supplier = await this.supplierService.findOne(id);
    assertCompanyInScope(req, supplier.companyId);
    return { success: true, data: supplier };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier.update')
  @ApiOperation({ summary: 'Update supplier' })
  async update(@Param('id') id: string, @Body() dto: Partial<CreateSupplierDto>, @Req() req: any) {
    const supplier = await this.supplierService.update(id, dto, req?.erpUser?.id);
    return { success: true, data: supplier, message: 'Supplier updated successfully' };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete supplier' })
  async remove(@Param('id') id: string) {
    const supplier = await this.supplierService.findOne(id);
    await this.supplierService.remove(id);
    return { success: true, data: { id, supplierCode: supplier.supplierCode, status: 'INACTIVE' }, message: 'Supplier deactivated successfully' };
  }

  @Post(':id/items')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier_item.create')
  @ApiOperation({ summary: 'Add item to supplier' })
  async addItem(@Param('id') id: string, @Body() dto: CreateSupplierItemDto) {
    const supplier = await this.supplierService.findOne(id);
    const item = await this.supplierService.addItem(id, dto, supplier.companyId);
    return { success: true, data: item, message: 'Supplier item added successfully' };
  }

  @Patch(':id/items/:itemId')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier_item.update')
  @ApiOperation({ summary: 'Update supplier item' })
  async updateItem(@Param('itemId') itemId: string, @Body() dto: Partial<CreateSupplierItemDto>) {
    const item = await this.supplierService.updateItem(itemId, dto);
    return { success: true, data: item, message: 'Supplier item updated successfully' };
  }

  @Delete(':id/items/:itemId')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.supplier_item.delete', 'procurement.supplier_item.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove supplier item' })
  async removeItem(@Param('itemId') itemId: string) {
    await this.supplierService.removeItem(itemId);
    return { success: true, message: 'Supplier item removed successfully' };
  }
}
