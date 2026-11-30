import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { DispatchPackageService } from '../services/dispatch-package.service';
import {
  CreateDispatchPackageDto,
  ScanAddUnitDto,
  RemoveUnitDto,
  FinalizePackageDto,
  LinkGatePassDto,
  GateExitDto,
  CancelPackageDto,
  QueryDispatchPackageDto,
} from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards';

@ApiTags('dispatch/packages')
@Controller('dispatch/packages')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard)
@ApiBearerAuth()
export class DispatchPackageController {
  constructor(private readonly service: DispatchPackageService) {}

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.create')
  @ApiOperation({ summary: 'Create a new open dispatch package' })
  async createPackage(@Req() req: any, @Body() dto: CreateDispatchPackageDto) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Operator';
    const pkg = await this.service.createPackage(dto, companyId, userId, userName);
    return { success: true, data: pkg, message: `Created Package ${pkg.packageNo}` };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.view')
  @ApiOperation({ summary: 'List dispatch packages' })
  async findAll(@Req() req: any, @Query() query: QueryDispatchPackageDto) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const result = await this.service.findAll(query, companyId);
    return { success: true, ...result };
  }

  @Get('trace')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.view', 'manufacturing.units.view', 'manufacturing.traceability.view')
  @ApiOperation({ summary: 'Cross-entity traceability lookup' })
  async traceLookup(@Req() req: any, @Query('q') q: string) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const result = await this.service.traceLookup(q, companyId);
    return { success: true, ...result };
  }

  @Get('gate-verify')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.view', 'sales.dispatch_packages.post')
  @ApiOperation({ summary: 'Scan package QR code at factory gate for instant verification' })
  async gateVerify(@Req() req: any, @Query('qr') qr: string) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const result = await this.service.gateVerify(qr, companyId);
    return { success: true, data: result };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.view')
  @ApiOperation({ summary: 'Get dispatch package details with packed units and audit trail' })
  async findOne(@Req() req: any, @Param('id') id: string) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const pkg = await this.service.findOne(id, companyId);
    return { success: true, data: pkg };
  }

  @Post(':id/scan-unit')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.create', 'sales.dispatch_packages.update')
  @ApiOperation({ summary: 'Rapid mobile scan: Add a production unit to an open package' })
  async scanAndAddUnit(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: ScanAddUnitDto,
  ) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Operator';
    const result = await this.service.scanAndAddUnit(id, dto, companyId, userId, userName);
    return {
      success: true,
      data: result,
      message: `Added Coil ${result.addedUnit.coilNo} (${result.addedUnit.unitSerialNo})`,
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @RequireOrgScope()
  @UseGuards(PermissionGuard)
  @RequirePermission('sales.dispatch_packages.delete')
  @ApiOperation({ summary: 'Move a dispatch package to the Recycle Bin (recoverable soft-delete)' })
  async removePackage(@Req() req: any, @Param('id') id: string) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.erpUser?.id || req.user?.id;
    const pkg = await this.service.remove(id, companyId, userId);
    return {
      success: true,
      data: pkg,
      message: `Package ${pkg.packageNo} moved to Recycle Bin`,
    };
  }

  @Delete(':id/units/:unitId')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.update', 'sales.dispatch_packages.delete')
  @ApiOperation({ summary: 'Remove a production unit from an open package before finalization' })
  async removeUnit(
    @Req() req: any,
    @Param('id') id: string,
    @Param('unitId') unitId: string,
    @Body() dto?: RemoveUnitDto,
  ) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Operator';
    const pkg = await this.service.removeUnit(id, unitId, dto, companyId, userId, userName);
    return { success: true, data: pkg, message: 'Unit removed from package' };
  }

  @Post(':id/finalize')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.post', 'sales.dispatch_packages.update')
  @ApiOperation({ summary: 'Finalize and lock dispatch package' })
  async finalizePackage(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto?: FinalizePackageDto,
  ) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Operator';
    const pkg = await this.service.finalizePackage(id, dto, companyId, userId, userName);
    return {
      success: true,
      data: pkg,
      message: `Package ${pkg.packageNo} finalized successfully with ${pkg.totalUnits} units`,
    };
  }

  @Post(':id/link-gate-pass')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.update', 'sales.dispatch_packages.post')
  @ApiOperation({ summary: 'Link finalized package to an Outward Gate Pass / Sales Delivery' })
  async linkGatePass(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: LinkGatePassDto,
  ) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Operator';
    const pkg = await this.service.linkGatePass(id, dto, companyId, userId, userName);
    return {
      success: true,
      data: pkg,
      message: `Linked Gate Pass ${pkg.gatePassNo} to Package ${pkg.packageNo}`,
    };
  }

  @Post(':id/print')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.print')
  @ApiOperation({ summary: 'Record package document/label print in audit trail' })
  async recordPrint(@Req() req: any, @Param('id') id: string) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Operator';
    const pkg = await this.service.recordPackagePrint(id, companyId, userId, userName);
    return { success: true, data: pkg };
  }

  @Post(':id/gate-exit')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.post')
  @ApiOperation({ summary: 'Authorize factory exit at gate' })
  async gateExit(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto?: GateExitDto,
  ) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Gate Officer';
    const pkg = await this.service.gateExit(id, dto, companyId, userId, userName);
    return {
      success: true,
      data: pkg,
      message: `Factory exit confirmed for Package ${pkg.packageNo} on Gate Pass ${pkg.gatePassNo || 'N/A'}`,
    };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.update')
  @ApiOperation({ summary: 'Edit package transport / reference details (finalized or dispatched: Administrator override only)' })
  async updatePackage(@Req() req: any, @Param('id') id: string, @Body() dto: Record<string, any>) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Operator';
    const pkg = await this.service.updatePackage(id, dto || {}, companyId, userId, userName, req);
    return { success: true, data: pkg, message: `Package ${pkg.packageNo} updated` };
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.dispatch_packages.update', 'sales.dispatch_packages.delete')
  @ApiOperation({ summary: 'Cancel an open or finalized package' })
  async cancelPackage(
    @Req() req: any,
    @Param('id') id: string,
    @Body() dto: CancelPackageDto,
  ) {
    const companyId = req.erpUser?.defaultCompanyId || '00000000-0000-0000-0000-000000000001';
    const userId = req.user?.id;
    const userName = req.erpUser?.displayName || req.user?.email || 'Operator';
    const pkg = await this.service.cancelPackage(id, dto, companyId, userId, userName);
    return { success: true, data: pkg, message: `Package ${pkg.packageNo} cancelled` };
  }
}
