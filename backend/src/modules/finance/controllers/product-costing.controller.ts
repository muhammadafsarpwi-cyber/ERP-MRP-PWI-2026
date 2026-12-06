import { Body, Controller, ForbiddenException, Get, Put, Query, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { ProductCostingService } from '../services/product-costing.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@ApiTags('finance')
@Controller('finance/costing-sheet')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard)
@ApiBearerAuth()
export class ProductCostingController {
  constructor(private readonly costing: ProductCostingService) {}

  private resolveCompany(req: any, requestedCompanyId?: string): string {
    const scopes = req?.orgScopes || [];
    if (!scopes.length) {
      const fallback = req?.erpUser?.defaultCompanyId || requestedCompanyId;
      if (fallback) return fallback;
      throw new ForbiddenException('No organizational access scope assigned');
    }
    if (requestedCompanyId) {
      if (!scopes.some((s: any) => s.companyId === requestedCompanyId)) {
        throw new ForbiddenException('Company ID is outside your organization scope');
      }
      return requestedCompanyId;
    }
    const defaultCompanyId = req.erpUser?.defaultCompanyId;
    if (defaultCompanyId && scopes.some((s: any) => s.companyId === defaultCompanyId)) {
      return defaultCompanyId;
    }
    return scopes[0].companyId;
  }

  private userId(req: any): string | null {
    const id = req?.user?.id;
    return typeof id === 'string' && UUID.test(id) ? id : null;
  }

  @Get()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('finance.report.pl')
  @ApiOperation({ summary: 'Product costing & margin sheet: live output, material recipe, rates, overheads, selling prices' })
  async getSheet(
    @Request() req: any,
    @Query('division') division?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('companyId') companyId?: string,
  ) {
    const resolvedCompanyId = this.resolveCompany(req, companyId);
    const key = this.costing.parseDivision(division);
    const period = this.costing.parsePeriod(from, to);
    const data = await this.costing.getSheet(resolvedCompanyId, key, period.from, period.to);
    return { success: true, data };
  }

  @Get('overheads')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('finance.report.pl')
  @ApiOperation({ summary: 'Saved factory overhead period presets for a division' })
  async listOverheads(
    @Request() req: any,
    @Query('division') division?: string,
    @Query('companyId') companyId?: string,
  ) {
    const resolvedCompanyId = this.resolveCompany(req, companyId);
    const data = await this.costing.listOverheadPresets(resolvedCompanyId, this.costing.parseDivision(division));
    return { success: true, data };
  }

  @Put('overheads')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('finance.journal.create')
  @ApiOperation({ summary: 'Save factory overheads for a division and period' })
  async saveOverheads(@Request() req: any, @Body() body: any, @Query('companyId') companyId?: string) {
    const resolvedCompanyId = this.resolveCompany(req, companyId || body?.companyId);
    const data = await this.costing.saveOverheads(resolvedCompanyId, this.userId(req), body || {});
    return { success: true, data };
  }

  @Put('profile')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('finance.journal.create')
  @ApiOperation({ summary: 'Save material recipe, rate and selling price overrides for a division' })
  async saveProfile(@Request() req: any, @Body() body: any, @Query('companyId') companyId?: string) {
    const resolvedCompanyId = this.resolveCompany(req, companyId || body?.companyId);
    const data = await this.costing.saveProfile(resolvedCompanyId, this.userId(req), body || {});
    return { success: true, data };
  }
}
