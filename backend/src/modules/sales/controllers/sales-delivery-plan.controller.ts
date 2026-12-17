import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { divisionScopeFromRequest } from '../../../common/division-scope.util';
import { SalesDeliveryPlanService } from '../services/sales-delivery-plan.service';
import { SaveSalesDeliveryPlanDto } from '../dto/sales-delivery-plan.dto';

@ApiTags('sales/delivery-plans')
@Controller('sales/delivery-plans')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class SalesDeliveryPlanController {
  constructor(private readonly service: SalesDeliveryPlanService) {}

  @Get()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.deliveries.view')
  @ApiOperation({ summary: 'List customer delivery plans (multi-drop schedules)' })
  async findAll(
    @Req() req: any,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('customerId') customerId?: string,
    @Query('divisionId') divisionId?: string,
  ) {
    const data = await this.service.findAll({
      companyId: req.erpUser?.defaultCompanyId,
      from,
      to,
      customerId,
      divisionId,
      allowedDivisionIds: divisionScopeFromRequest(req),
    });
    return { success: true, data, total: data.length };
  }

  @Get('meta/items')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.deliveries.view')
  @ApiOperation({ summary: 'Items with packing and weight master data for the delivery planner' })
  async items(@Req() req: any, @Query('divisionId') divisionId?: string, @Query('search') search?: string) {
    const data = await this.service.itemOptions(req.erpUser?.defaultCompanyId, divisionId, search);
    return { success: true, data };
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.deliveries.view')
  @ApiOperation({ summary: 'Get one delivery plan' })
  async findOne(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.findOne(id, req.erpUser?.defaultCompanyId, divisionScopeFromRequest(req));
    return { success: true, data };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.deliveries.create')
  @ApiOperation({ summary: 'Create a delivery plan' })
  async create(@Req() req: any, @Body() dto: SaveSalesDeliveryPlanDto) {
    const data = await this.service.create(dto, req.erpUser?.defaultCompanyId, req.user?.id ?? null, divisionScopeFromRequest(req));
    return { success: true, data, message: 'Delivery plan saved' };
  }

  @Patch(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.deliveries.update')
  @ApiOperation({ summary: 'Update a delivery plan (replaces its drops and items)' })
  async update(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveSalesDeliveryPlanDto) {
    const data = await this.service.update(id, dto, req.erpUser?.defaultCompanyId, req.user?.id ?? null, divisionScopeFromRequest(req));
    return { success: true, data, message: 'Delivery plan updated' };
  }

  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('sales.deliveries.delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a delivery plan' })
  async remove(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const data = await this.service.remove(id, req.erpUser?.defaultCompanyId, req.user?.id ?? null, divisionScopeFromRequest(req));
    return { success: true, data, message: 'Delivery plan deleted' };
  }
}
