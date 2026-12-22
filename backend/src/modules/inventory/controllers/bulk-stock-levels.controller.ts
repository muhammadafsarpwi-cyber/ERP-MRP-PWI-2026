import { Body, Controller, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { divisionScopeFromRequest } from '../../../common/division-scope.util';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { BulkStockLevelsDto } from '../dto/bulk-stock-levels.dto';
import { BulkStockLevelsService } from '../services/bulk-stock-levels.service';

@ApiTags('inventory/items')
@Controller('inventory/items')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard)
@ApiBearerAuth()
export class BulkStockLevelsController {
  constructor(private readonly service: BulkStockLevelsService) {}

  @Post('bulk-stock-levels')
  @RequirePermission('store.item.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set reorder level, target stock and preferred supplier of many store items; validateOnly checks without saving' })
  async bulkStockLevels(@Body() dto: BulkStockLevelsDto, @Req() req: any) {
    const data = await this.service.apply(dto, {
      companyId: resolveScopedCompanyId(req),
      userId: req?.erpUser?.id || null,
      email: req?.erpUser?.email || req?.user?.email || null,
      scope: divisionScopeFromRequest(req),
    });
    return { success: true, data };
  }
}
