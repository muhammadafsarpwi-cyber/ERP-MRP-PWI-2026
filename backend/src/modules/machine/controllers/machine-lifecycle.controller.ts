import { Controller, Get, Header, Param, ParseEnumPipe, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { DivisionAccess } from '../../../common/division-scope.util';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { OrgScopeGuard, ReadOnlyOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { MachineHistorySection, MachineLifecycleService } from '../services/machine-lifecycle.service';

interface LifecycleRequest {
  erpUser: { id: string };
  allowedDivisionIds: DivisionAccess;
}

@ApiTags('Machines')
@ApiBearerAuth()
@Controller(['machines/:id/lifecycle', 'production/machines/:id/lifecycle'])
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard)
@RequirePermission('manufacturing.machine.view')
@ReadOnlyOrgScope()
export class MachineLifecycleController {
  constructor(private readonly lifecycle: MachineLifecycleService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async overview(@Param('id', ParseUUIDPipe) id: string, @Req() req: LifecycleRequest) {
    const data = await this.lifecycle.overview(id, resolveScopedCompanyId(req), req.erpUser.id, req.allowedDivisionIds);
    return { success: true, data };
  }

  @Get(':section')
  @Header('Cache-Control', 'private, no-store')
  async page(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('section', new ParseEnumPipe(MachineHistorySection)) section: MachineHistorySection,
    @Query('page') page: string | undefined,
    @Query('pageSize') pageSize: string | undefined,
    @Req() req: LifecycleRequest,
  ) {
    const data = await this.lifecycle.page(
      id, resolveScopedCompanyId(req), req.erpUser.id, req.allowedDivisionIds, section,
      Math.min(1000000, Math.max(1, Math.trunc(Number(page)) || 1)),
      Math.min(100, Math.max(1, Math.trunc(Number(pageSize)) || 25)),
    );
    return { success: true, data };
  }
}
