import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Req, UseGuards } from '@nestjs/common';
import { IsIn, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { ImportDemandService, ImportDemandUpdate } from '../services/import-demand.service';

class ImportDemandUpdateDto implements ImportDemandUpdate {
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.000001)
  @Max(999_999_999)
  gramsPerMeter?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  @Max(9_999_999_999_999)
  monthlyForecast?: number | null;

  @IsOptional()
  @IsIn(['BASE', 'M'])
  forecastUnit?: 'BASE' | 'M';

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.5)
  @Max(24)
  importLeadTimeMonths?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(12)
  safetyBufferMonths?: number;
}

@Controller('inventory/import-demand')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard)
@RequireOrgScope()
export class ImportDemandController {
  constructor(private readonly service: ImportDemandService) {}

  @Get()
  @RequirePermission('inventory.view')
  async list(@Req() req: any) {
    return { data: await this.service.list(resolveScopedCompanyId(req), divisionFilterFromRequest(req.allowedDivisionIds)) };
  }

  @Get('pe-liner')
  @RequirePermission('inventory.view')
  async peLiner(@Req() req: any) {
    return { data: await this.service.peLiner(resolveScopedCompanyId(req), divisionFilterFromRequest(req.allowedDivisionIds)) };
  }

  @Patch(':itemId')
  @RequirePermission('item.update')
  async update(@Req() req: any, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() body: ImportDemandUpdateDto) {
    await this.service.update(resolveScopedCompanyId(req), itemId, body, req.erpUser?.id, divisionFilterFromRequest(req.allowedDivisionIds));
    return { success: true };
  }
}
