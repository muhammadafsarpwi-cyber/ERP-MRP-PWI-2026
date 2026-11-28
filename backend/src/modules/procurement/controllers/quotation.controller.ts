import { Controller, Get, Post, Patch, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { QuotationService } from '../services/quotation.service';
import { CreateQuotationDto } from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';

@ApiTags('procurement/quotations')
@Controller('procurement/quotations')
// H5: rejects an explicit out-of-scope divisionId (query/body/params) and
// denies callers with no division access at all.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class QuotationController {
  constructor(private readonly service: QuotationService) {}

  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.create')
  @ApiOperation({ summary: 'Create quotation' })
  async create(@Body() dto: CreateQuotationDto) {
    const quotation = await this.service.create(dto);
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
  async evaluate(@Param('id') id: string, @Body('evaluationNotes') evaluationNotes: string) {
    const quotation = await this.service.evaluate(id, evaluationNotes);
    return { success: true, data: quotation, message: 'Quotation evaluated' };
  }

  @Patch(':id/select')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.select')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Select quotation as winning and reject competing bids' })
  async select(@Param('id') id: string) {
    const quotation = await this.service.select(id);
    return { success: true, data: quotation, message: 'Quotation selected and competing bids rejected' };
  }

  @Post(':id/select')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.select')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Select/award quotation as winning (POST alias)' })
  async selectPost(@Param('id') id: string) {
    const quotation = await this.service.select(id);
    return { success: true, data: quotation, message: 'Quotation awarded and competing bids rejected' };
  }

  @Post(':id/award')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.select')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Award quotation as winning' })
  async award(@Param('id') id: string) {
    const quotation = await this.service.select(id);
    return { success: true, data: quotation, message: 'Quotation awarded and competing bids rejected' };
  }

  @Post(':id/convert-to-po')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.order.create')
  @ApiOperation({ summary: 'Convert winning quotation directly into a Draft Purchase Order' })
  async convertToPo(
    @Param('id') id: string,
    @Body() body?: { warehouseId?: string; expectedDeliveryDate?: string; notes?: string },
  ) {
    const po = await this.service.convertToPo(id, body);
    return { success: true, data: po, message: 'Draft Purchase Order created from quotation' };
  }

  @Patch(':id/reject')
  @UseGuards(PermissionGuard)
  @RequirePermission('procurement.quotation.evaluate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject quotation' })
  async reject(@Param('id') id: string) {
    const quotation = await this.service.reject(id);
    return { success: true, data: quotation, message: 'Quotation rejected' };
  }
}
