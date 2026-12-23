import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { CuttingPackingQueryDto, SaveCuttingPackingDto } from '../dto';
import { CuttingPackingService } from '../services';

/** Control Cable cut-to-length register. Each entry moves stock and feeds the Daily Production Entry. */
@ApiTags('production/cutting-packing')
@Controller('production/cutting-packing')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class CuttingPackingController {
  constructor(private readonly service: CuttingPackingService) {}

  private actor(req: any) {
    return {
      companyId: req.erpUser?.defaultCompanyId || req.orgScopes?.[0]?.companyId || '7725aa04-a270-4314-9e82-90949cbe7791',
      userId: req.erpUser?.id as string | undefined,
      allowedDivisionIds: divisionFilterFromRequest(req.allowedDivisionIds),
    };
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiOperation({ summary: 'List cut-to-length entries with totals' })
  async findAll(@Req() req: any, @Query() query: CuttingPackingQueryDto) {
    return { success: true, ...(await this.service.findAll(this.actor(req), query)) };
  }

  @Get('form-data')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.view')
  @ApiOperation({ summary: 'Stores, coils, cut-length items with live stock, shifts, operators and stations' })
  async formData(@Req() req: any) {
    return { success: true, data: await this.service.formData(this.actor(req)) };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.create')
  @ApiOperation({ summary: 'Post a cut: coil out, pieces in, Daily Production Entry updated' })
  async create(@Req() req: any, @Body() dto: SaveCuttingPackingDto) {
    const data = await this.service.create(this.actor(req), dto);
    return { success: true, data, message: `${data.entryNumber} posted.` };
  }

  @Put(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.update')
  @ApiOperation({ summary: 'Change a cut and restate its stock and Daily Production Entry' })
  async update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveCuttingPackingDto) {
    const data = await this.service.update(this.actor(req), id, dto);
    return { success: true, data, message: `${data.entryNumber} updated.` };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.delete')
  @ApiOperation({ summary: 'Delete a cut and reverse its stock' })
  async remove(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.remove(this.actor(req), id);
    return { success: true, data, message: `${data.entryNumber} deleted.` };
  }
}
