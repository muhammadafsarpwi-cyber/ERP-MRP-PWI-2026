import { Body, Controller, Get, HttpCode, HttpStatus, Optional, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { OrgScopeGuard, RequireOrgScope } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { MaintenancePmService } from '../../maintenance/services/maintenance-pm.service';
import { buildActorContext } from '../../procurement/utils/procurement-actor.util';
import { CreateProductionBatchDto, ProductionBatchContextQueryDto, ProductionBatchMaterialsQueryDto } from '../dto';
import { ProductionBatchEntryService } from '../services';

/** Production Entry 2028 (Crystal Fast Sheet): one department's shift in one save. */
@ApiTags('production/batch-entries')
@Controller('production/batch-entries')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class ProductionBatchEntryController {
  constructor(
    private readonly batchService: ProductionBatchEntryService,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  private getCompanyId(req: any): string {
    return req.erpUser?.defaultCompanyId || req.orgScopes?.[0]?.companyId || '7725aa04-a270-4314-9e82-90949cbe7791';
  }

  @Get('context')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.create')
  @ApiOperation({ summary: 'Machines, targets and items of a department for one date and shift' })
  async context(@Req() req: any, @Query() query: ProductionBatchContextQueryDto) {
    const data = await this.batchService.getContext(
      this.getCompanyId(req), query, divisionFilterFromRequest(req.allowedDivisionIds),
    );
    return { success: true, data };
  }

  @Get('materials')
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.create')
  @ApiOperation({ summary: 'Materials and live stock behind items of a department' })
  async materials(@Req() req: any, @Query() query: ProductionBatchMaterialsQueryDto) {
    const data = await this.batchService.getMaterials(
      this.getCompanyId(req), query, divisionFilterFromRequest(req.allowedDivisionIds),
    );
    return { success: true, data };
  }

  @Post()
  @UseGuards(PermissionGuard)
  @RequireOrgScope()
  @RequirePermission('manufacturing.production.entries.create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Save and post one production entry per machine, all of them or none' })
  async create(@Req() req: any, @Body() dto: CreateProductionBatchDto) {
    const companyId = this.getCompanyId(req);
    const { isAdmin, actor } = await buildActorContext(req);
    const entries = await this.batchService.createBatch(dto, {
      companyId,
      userId: req.erpUser?.id,
      allowedDivisionIds: divisionFilterFromRequest(req.allowedDivisionIds),
      actor: { isAdmin, actor },
    });
    void this.raiseComponentPm(companyId, entries.map((e) => e.machineId), req.user?.id);
    return {
      success: true,
      data: entries.map((e) => ({ id: e.id, entryNumber: e.entryNumber, machineId: e.machineId, machineNo: e.machineNo })),
      message: `${entries.length} production ${entries.length === 1 ? 'entry' : 'entries'} saved`,
    };
  }

  /** Usage-based auto-PM, as after a single entry: runs after the save and never fails it. */
  private async raiseComponentPm(companyId: string, machineIds: Array<string | null>, authUserId: string | undefined): Promise<void> {
    if (!authUserId || !this.moduleRef) return;
    let pm: MaintenancePmService;
    try {
      pm = this.moduleRef.get(MaintenancePmService, { strict: false });
    } catch {
      return;
    }
    for (const machineId of machineIds) {
      if (machineId) await pm.autoRaiseComponentPm(companyId, machineId, authUserId).catch(() => undefined);
    }
  }
}
