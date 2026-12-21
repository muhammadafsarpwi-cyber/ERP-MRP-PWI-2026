import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, PipeTransform, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PermissionGuard, RequirePermission, SupabaseJwtGuard } from '../../auth/guards';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { CurrentUser } from '../../../common/decorators/user.decorator';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { isLooseUuid } from '../../../common/uuid-loose.validator';
import { MaintenanceCompanyScopeGuard, MaintenanceScope } from '../guards/maintenance-company-scope.guard';
import { MachineChecklistService } from '../services/machine-checklist.service';
import {
  ChecklistLogLookupDto, ChecklistLogQueryDto, ChecklistMachineQueryDto, CopyChecklistDto, CreateChecklistItemDto,
  LinkChecklistJobCardDto, ReorderChecklistItemsDto, SubmitChecklistLogDto, UpdateChecklistItemDto,
} from '../dto/machine-checklist.dto';

const VIEW = 'maintenance.pm.view';
const MANAGE = 'maintenance.pm.manage';
/** Technicians who start or complete job cards may also record inspections. */
const RECORD = ['maintenance.pm.manage', 'maintenance.job_card.start', 'maintenance.job_card.complete'];
/** Version-agnostic: seeded IDs such as c1000000-0000-0000-0000-000000000001 are valid here. */
const uuid: PipeTransform<string, string> = {
  transform(value: string) {
    if (!isLooseUuid(value)) throw new BadRequestException('Invalid ID.');
    return value;
  },
};

@ApiTags('Maintenance - Machine Preventive Checklists')
@ApiBearerAuth()
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard, MaintenanceCompanyScopeGuard)
@MaintenanceScope('machine')
@Controller('master-data/maintenance/checklists')
export class MachineChecklistController {
  constructor(private readonly checklists: MachineChecklistService) {}

  /** Divisions the caller may see; undefined = unrestricted. */
  private divisions(req: any): string[] | undefined {
    return divisionFilterFromRequest(req.allowedDivisionIds);
  }

  @Get('machines')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Machines in scope with their checkpoint counts' })
  machines(@Req() req: any, @Query() q: ChecklistMachineQueryDto) {
    return this.checklists.listMachines(resolveScopedCompanyId(req, q.companyId), q.divisionId, this.divisions(req));
  }

  @Get('machines/:machineId')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Checklist template and checkpoints of a machine' })
  checklist(@Req() req: any, @Param('machineId', uuid) machineId: string) {
    return this.checklists.getChecklist(machineId, this.divisions(req));
  }

  @Post('machines/:machineId/items')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Add a checkpoint to a machine' })
  createItem(@Req() req: any, @Param('machineId', uuid) machineId: string, @Body() dto: CreateChecklistItemDto, @CurrentUser() user: any) {
    return this.checklists.createItem(machineId, dto, user?.id ?? null, this.divisions(req));
  }

  @Put('machines/:machineId/items/:itemId')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Edit a checkpoint' })
  updateItem(@Req() req: any, @Param('machineId', uuid) machineId: string, @Param('itemId', uuid) itemId: string,
    @Body() dto: UpdateChecklistItemDto, @CurrentUser() user: any) {
    return this.checklists.updateItem(machineId, itemId, dto, user?.id ?? null, this.divisions(req));
  }

  @Delete('machines/:machineId/items/:itemId')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Delete a checkpoint (soft delete; history keeps its text)' })
  removeItem(@Req() req: any, @Param('machineId', uuid) machineId: string, @Param('itemId', uuid) itemId: string, @CurrentUser() user: any) {
    return this.checklists.removeItem(machineId, itemId, user?.id ?? null, this.divisions(req));
  }

  @Put('machines/:machineId/order')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Reorder checkpoints' })
  reorder(@Req() req: any, @Param('machineId', uuid) machineId: string, @Body() dto: ReorderChecklistItemsDto, @CurrentUser() user: any) {
    return this.checklists.reorder(machineId, dto, user?.id ?? null, this.divisions(req));
  }

  @Post('machines/:machineId/copy-from/:sourceMachineId')
  @RequirePermission(MANAGE)
  @ApiOperation({ summary: 'Copy Checklist From Another Machine' })
  copyFrom(@Req() req: any, @Param('machineId', uuid) machineId: string, @Param('sourceMachineId', uuid) sourceMachineId: string,
    @Body() dto: CopyChecklistDto, @CurrentUser() user: any) {
    return this.checklists.copyFrom(machineId, sourceMachineId, dto, user?.id ?? null, this.divisions(req));
  }

  @Get('logs')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Inspection history by division, machine and date range' })
  logs(@Req() req: any, @Query() q: ChecklistLogQueryDto) {
    return this.checklists.listLogs(resolveScopedCompanyId(req, q.companyId), q, this.divisions(req));
  }

  @Get('summary')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Checked today, daily compliance and flagged points' })
  summary(@Req() req: any, @Query() q: ChecklistLogQueryDto) {
    return this.checklists.summary(resolveScopedCompanyId(req, q.companyId), q, this.divisions(req));
  }

  @Get('machines/:machineId/logs/lookup')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Saved inspection for a machine, date, frequency and shift' })
  lookup(@Req() req: any, @Param('machineId', uuid) machineId: string, @Query() q: ChecklistLogLookupDto) {
    return this.checklists.lookupLog(machineId, q.inspectionDate, q.frequency, q.shift, this.divisions(req));
  }

  @Get('machines/:machineId/logs/:logId')
  @RequirePermission(VIEW)
  @ApiOperation({ summary: 'Inspection with its checkpoint results' })
  log(@Req() req: any, @Param('machineId', uuid) machineId: string, @Param('logId', uuid) logId: string) {
    return this.checklists.findLog(machineId, logId, this.divisions(req));
  }

  @Post('machines/:machineId/logs')
  @RequirePermission(...RECORD)
  @ApiOperation({ summary: 'Save an inspection (re-saving the same date, frequency and shift updates it)' })
  submit(@Req() req: any, @Param('machineId', uuid) machineId: string, @Body() dto: SubmitChecklistLogDto, @CurrentUser() user: any) {
    return this.checklists.submitLog(machineId, dto, user?.id ?? null, this.divisions(req));
  }

  @Put('machines/:machineId/logs/:logId')
  @RequirePermission(...RECORD)
  @ApiOperation({ summary: 'Update an inspection' })
  update(@Req() req: any, @Param('machineId', uuid) machineId: string, @Param('logId', uuid) logId: string,
    @Body() dto: SubmitChecklistLogDto, @CurrentUser() user: any) {
    return this.checklists.updateLog(machineId, logId, dto, user?.id ?? null, this.divisions(req));
  }

  @Patch('machines/:machineId/logs/:logId/job-card')
  @RequirePermission(...RECORD, 'maintenance.job_card.create')
  @ApiOperation({ summary: 'Link the job card raised from an inspection' })
  linkJobCard(@Req() req: any, @Param('machineId', uuid) machineId: string, @Param('logId', uuid) logId: string,
    @Body() dto: LinkChecklistJobCardDto, @CurrentUser() user: any) {
    return this.checklists.linkJobCard(machineId, logId, dto.jobCardId, user?.id ?? null, this.divisions(req));
  }
}
