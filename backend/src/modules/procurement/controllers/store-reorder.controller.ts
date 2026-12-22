import { Body, Controller, ForbiddenException, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { divisionScopeFromRequest } from '../../../common/division-scope.util';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { PermissionService } from '../../permission/services/permission.service';
import { CreateReorderRequisitionsDto, ReorderWorkbenchQueryDto, UpdateItemLinksDto } from '../dto/store-reorder.dto';
import { ReorderActor, StoreReorderService } from '../services/store-reorder.service';

@ApiTags('procurement/store-reorder')
@Controller('procurement/store-reorder')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard)
@ApiBearerAuth()
export class StoreReorderController {
  // One permission code per route: the division guard cannot resolve a role's division limit from a list of codes.
  constructor(
    private readonly service: StoreReorderService,
    private readonly permissions: PermissionService,
  ) {}

  private actor(req: any): ReorderActor {
    return {
      companyId: resolveScopedCompanyId(req),
      userId: req?.erpUser?.id || null,
      email: req?.erpUser?.email || req?.user?.email || null,
      scope: divisionScopeFromRequest(req),
    };
  }

  @Get()
  @RequirePermission('store.replenishment.view')
  @ApiOperation({ summary: 'Store items at or below their reorder level, with live stock' })
  async workbench(@Query() query: ReorderWorkbenchQueryDto, @Req() req: any) {
    const { companyId, scope } = this.actor(req);
    return { success: true, data: await this.service.getWorkbench(companyId, query, scope) };
  }

  @Get('parties')
  @RequirePermission('store.item.view')
  @ApiOperation({ summary: 'Supplier and customer names for the Store pickers' })
  async parties(@Req() req: any) {
    const { companyId, scope } = this.actor(req);
    return { success: true, data: await this.service.getParties(companyId, scope) };
  }

  @Get('item-links')
  @RequirePermission('store.item.view')
  @ApiOperation({ summary: 'Preferred supplier, linked customer and lead time of store items' })
  async itemLinks(@Req() req: any) {
    const { companyId, scope } = this.actor(req);
    return { success: true, data: await this.service.getItemLinks(companyId, scope) };
  }

  @Put('item-links/:itemId')
  @RequirePermission('store.item.update')
  @ApiOperation({ summary: 'Set or clear the preferred supplier, linked customer and lead time of a store item' })
  async updateItemLinks(@Param('itemId') itemId: string, @Body() dto: UpdateItemLinksDto, @Req() req: any) {
    return { success: true, data: await this.service.updateItemLinks(itemId, dto, this.actor(req)) };
  }

  @Post('requisitions')
  @RequirePermission('procurement.requisition.create')
  @ApiOperation({ summary: 'Create purchase requisitions (one per store) from selected low-stock items' })
  async createRequisitions(@Body() dto: CreateReorderRequisitionsDto, @Req() req: any) {
    const actor = this.actor(req);
    if (dto.submit && !(actor.userId && await this.permissions.checkUserPermission(actor.userId, 'procurement.requisition.submit'))) {
      throw new ForbiddenException('You can save this requisition as a draft, but you cannot submit it for approval.');
    }
    return { success: true, data: await this.service.createRequisitions(dto, actor) };
  }
}
