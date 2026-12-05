import { Controller, Get, Post, Patch, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req, ParseEnumPipe, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiQuery, ApiBearerAuth } from '@nestjs/swagger';
import { BarcodeService } from '../services/barcode.service';
import { CreateBarcodeDto, UpdateBarcodeDto } from '../dto/barcode.dto';
import { BarcodeEntityType } from '../entities/barcode.entity';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, ReadOnlyOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';

@ApiTags('barcode-management')
@Controller('barcode-management')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard)
@ReadOnlyOrgScope()
@ApiBearerAuth()
export class BarcodeController {
  constructor(private readonly barcodeService: BarcodeService) {}

  private getCompanyId(req: any): string {
    return resolveScopedCompanyId(req, req.query?.companyId);
  }

  @Post()
  @RequirePermission('item_barcode.create')
  @ApiOperation({ summary: 'Create a barcode' })
  async create(@Body() dto: CreateBarcodeDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const barcode = await this.barcodeService.create(dto, companyId, req.user?.id, divisionFilterFromRequest(req.allowedDivisionIds));
    return { success: true, data: barcode, message: 'Barcode created' };
  }

  @Get()
  @RequirePermission('item_barcode.view')
  @ApiOperation({ summary: 'List all barcodes' })
  @ApiQuery({ name: 'entityType', required: false, enum: BarcodeEntityType })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'search', required: false })
  async findAll(
    @Req() req: any,
    @Query('entityType', new ParseEnumPipe(BarcodeEntityType, { optional: true })) entityType?: BarcodeEntityType,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('search') search?: string,
  ) {
    const companyId = this.getCompanyId(req);
    const result = await this.barcodeService.findAll(
      companyId, entityType, Math.max(1, Math.trunc(Number(page)) || 1),
      Math.min(1000, Math.max(1, Math.trunc(Number(limit)) || 50)),
      search, divisionFilterFromRequest(req.allowedDivisionIds),
    );
    return { success: true, ...result };
  }

  @Get('stats')
  @RequirePermission('item_barcode.view')
  @ApiOperation({ summary: 'Get barcode statistics by entity type' })
  async getStats(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    const stats = await this.barcodeService.getStats(companyId, divisionFilterFromRequest(req.allowedDivisionIds));
    return { success: true, data: stats };
  }

  @Get('lookup/:barcodeValue')
  @RequirePermission('item.view')
  @ApiOperation({ summary: 'Look up a barcode value and resolve to entity' })
  @ApiParam({ name: 'barcodeValue' })
  async lookup(@Req() req: any, @Param('barcodeValue') barcodeValue: string) {
    const companyId = this.getCompanyId(req);
    const barcode = await this.barcodeService.findByValue(companyId, barcodeValue, divisionFilterFromRequest(req.allowedDivisionIds));
    return { success: true, data: barcode };
  }

  @Get(':id')
  @RequirePermission('item_barcode.view')
  @ApiOperation({ summary: 'Get barcode by ID' })
  @ApiParam({ name: 'id' })
  async findOne(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    const barcode = await this.barcodeService.findOne(id, this.getCompanyId(req), divisionFilterFromRequest(req.allowedDivisionIds));
    return { success: true, data: barcode };
  }

  @Patch(':id')
  @RequirePermission('item_barcode.update')
  @ApiOperation({ summary: 'Update barcode' })
  @ApiParam({ name: 'id' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBarcodeDto, @Req() req: any) {
    const barcode = await this.barcodeService.update(id, dto, this.getCompanyId(req), divisionFilterFromRequest(req.allowedDivisionIds));
    return { success: true, data: barcode, message: 'Barcode updated' };
  }

  @Patch(':id/deactivate')
  @RequirePermission('item_barcode.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate barcode' })
  @ApiParam({ name: 'id' })
  async deactivate(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    const barcode = await this.barcodeService.deactivate(id, this.getCompanyId(req), divisionFilterFromRequest(req.allowedDivisionIds));
    return { success: true, data: barcode, message: 'Barcode deactivated' };
  }

  @Post('backfill')
  @RequirePermission('item_barcode.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Backfill barcodes for existing entities' })
  @ApiQuery({ name: 'entityType', required: false, enum: BarcodeEntityType })
  async backfill(
    @Req() req: any,
    @Query('entityType', new ParseEnumPipe(BarcodeEntityType, { optional: true })) entityType?: BarcodeEntityType,
  ) {
    const companyId = this.getCompanyId(req);
    const result = await this.barcodeService.backfill(companyId, entityType, divisionFilterFromRequest(req.allowedDivisionIds), req.user?.id);
    return { success: true, data: result, message: 'Backfill completed' };
  }
}
