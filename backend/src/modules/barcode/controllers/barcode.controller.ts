import { Controller, Get, Post, Patch, Body, Param, Query, HttpCode, HttpStatus, UseGuards, Req, ParseEnumPipe, ParseUUIDPipe, ForbiddenException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiQuery, ApiBearerAuth } from '@nestjs/swagger';
import { BarcodeService } from '../services/barcode.service';
import { CreateBarcodeDto, UpdateBarcodeDto } from '../dto/barcode.dto';
import { BarcodeEntityType } from '../entities/barcode.entity';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, ReadOnlyOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { intersectDivisionAccess } from '../../../common/division-scope.util';
import { DivisionAccessService } from '../../permission/services/division-access.service';
import { PermissionService } from '../../permission/services/permission.service';
import {
  BARCODE_VIEW_PERMISSIONS, BarcodeViewScopes, isPermissionedBarcode, PermissionedBarcodeType, SalesBarcodeScopes,
} from '../services/barcode-sources';

@ApiTags('barcode-management')
@Controller('barcode-management')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard)
@ReadOnlyOrgScope()
@ApiBearerAuth()
export class BarcodeController {
  constructor(
    private readonly barcodeService: BarcodeService,
    private readonly permissions: PermissionService,
    private readonly divisions: DivisionAccessService,
  ) {}

  private getCompanyId(req: any): string {
    return resolveScopedCompanyId(req, req.query?.companyId);
  }

  private async entityScope(req: any, type: PermissionedBarcodeType, barcodeScope: string[] | undefined) {
    const permission = BARCODE_VIEW_PERMISSIONS[type];
    if (!await this.permissions.checkUserPermission(req.erpUser.id, permission)) return [];
    const entityAccess = await this.divisions.getEffectiveDivisions(req.erpUser.id, permission, req.orgScopes);
    return divisionFilterFromRequest(intersectDivisionAccess(barcodeScope, entityAccess));
  }

  private async salesScopes(req: any, barcodeScope: string[] | undefined): Promise<SalesBarcodeScopes> {
    const [GATE_PASS, INVOICE] = await Promise.all([
      this.entityScope(req, BarcodeEntityType.GATE_PASS, barcodeScope),
      this.entityScope(req, BarcodeEntityType.INVOICE, barcodeScope),
    ]);
    return { GATE_PASS, INVOICE };
  }

  private async viewScopes(req: any, barcodeScope: string[] | undefined): Promise<BarcodeViewScopes> {
    const [sales, SUPPLIER] = await Promise.all([
      this.salesScopes(req, barcodeScope),
      this.entityScope(req, BarcodeEntityType.SUPPLIER, barcodeScope),
    ]);
    return { ...sales, SUPPLIER };
  }

  @Post()
  @RequirePermission('item_barcode.create')
  @ApiOperation({ summary: 'Create a barcode' })
  async create(@Body() dto: CreateBarcodeDto, @Req() req: any) {
    const companyId = this.getCompanyId(req);
    const scope = divisionFilterFromRequest(req.allowedDivisionIds);
    const targetScope = isPermissionedBarcode(dto.entityType) ? await this.entityScope(req, dto.entityType, scope) : scope;
    if (targetScope?.length === 0) throw new ForbiddenException('You do not have access to register this barcode.');
    const barcode = await this.barcodeService.create(dto, companyId, req.user?.id, targetScope);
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
    const scope = divisionFilterFromRequest(req.allowedDivisionIds);
    const result = await this.barcodeService.findAll(
      companyId, entityType, Math.max(1, Math.trunc(Number(page)) || 1),
      Math.min(1000, Math.max(1, Math.trunc(Number(limit)) || 50)),
      search, scope, await this.viewScopes(req, scope),
    );
    return { success: true, ...result };
  }

  @Get('stats')
  @RequirePermission('item_barcode.view')
  @ApiOperation({ summary: 'Get barcode statistics by entity type' })
  async getStats(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    const viewScope = divisionFilterFromRequest(req.allowedDivisionIds);
    const stats = await this.barcodeService.getStats(companyId, viewScope, await this.viewScopes(req, viewScope));
    const canSync = await this.permissions.checkUserPermission(req.erpUser.id, 'item_barcode.create');
    let needsSalesSync = false;
    if (canSync) {
      const createScope = divisionFilterFromRequest(await this.divisions.getEffectiveDivisions(
        req.erpUser.id, 'item_barcode.create', req.orgScopes,
      ));
      const syncScope = divisionFilterFromRequest(intersectDivisionAccess(viewScope, createScope));
      needsSalesSync = await this.barcodeService.needsSalesBackfill(companyId, await this.salesScopes(req, syncScope));
    }
    return { success: true, data: stats, canSync, needsSalesSync };
  }

  @Get('lookup/:barcodeValue')
  @RequirePermission('item.view')
  @ApiOperation({ summary: 'Look up a barcode value and resolve to entity' })
  @ApiParam({ name: 'barcodeValue' })
  async lookup(@Req() req: any, @Param('barcodeValue') barcodeValue: string) {
    const companyId = this.getCompanyId(req);
    const scope = divisionFilterFromRequest(req.allowedDivisionIds);
    const barcode = await this.barcodeService.findByValue(companyId, barcodeValue, scope, await this.viewScopes(req, scope));
    return { success: true, data: barcode };
  }

  @Get(':id')
  @RequirePermission('item_barcode.view')
  @ApiOperation({ summary: 'Get barcode by ID' })
  @ApiParam({ name: 'id' })
  async findOne(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    const scope = divisionFilterFromRequest(req.allowedDivisionIds);
    const barcode = await this.barcodeService.findOne(id, this.getCompanyId(req), scope, await this.viewScopes(req, scope));
    return { success: true, data: barcode };
  }

  @Patch(':id')
  @RequirePermission('item_barcode.update')
  @ApiOperation({ summary: 'Update barcode' })
  @ApiParam({ name: 'id' })
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateBarcodeDto, @Req() req: any) {
    const scope = divisionFilterFromRequest(req.allowedDivisionIds);
    const barcode = await this.barcodeService.update(id, dto, this.getCompanyId(req), scope, await this.viewScopes(req, scope));
    return { success: true, data: barcode, message: 'Barcode updated' };
  }

  @Patch(':id/deactivate')
  @RequirePermission('item_barcode.deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate barcode' })
  @ApiParam({ name: 'id' })
  async deactivate(@Param('id', ParseUUIDPipe) id: string, @Req() req: any) {
    const scope = divisionFilterFromRequest(req.allowedDivisionIds);
    const barcode = await this.barcodeService.deactivate(id, this.getCompanyId(req), scope, await this.viewScopes(req, scope));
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
    const scope = divisionFilterFromRequest(req.allowedDivisionIds);
    const scopes = await this.viewScopes(req, scope);
    if (entityType && isPermissionedBarcode(entityType) && scopes[entityType]?.length === 0) {
      throw new ForbiddenException('You do not have access to synchronize this category.');
    }
    const result = await this.barcodeService.backfill(companyId, entityType, scope, req.user?.id, scopes);
    return { success: true, data: result, message: 'Backfill completed' };
  }

  @Post('backfill/sales')
  @RequirePermission('item_barcode.create')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Synchronize missing Gate Pass and Sales Invoice barcodes' })
  async syncSales(@Req() req: any) {
    const companyId = this.getCompanyId(req);
    if (!await this.permissions.checkUserPermission(req.erpUser.id, 'item_barcode.view')) {
      throw new ForbiddenException('You do not have access to view barcode statistics.');
    }
    const viewScope = await this.divisions.getEffectiveDivisions(req.erpUser.id, 'item_barcode.view', req.orgScopes);
    const scope = divisionFilterFromRequest(intersectDivisionAccess(req.allowedDivisionIds, viewScope));
    const result = await this.barcodeService.backfill(
      companyId, undefined, scope, req.user?.id, { ...await this.salesScopes(req, scope), SUPPLIER: [] }, true,
    );
    return { success: true, data: result };
  }
}
