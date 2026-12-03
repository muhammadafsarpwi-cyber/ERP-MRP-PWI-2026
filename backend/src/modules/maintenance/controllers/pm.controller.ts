import {
  Controller, Get, Post, Put, Delete, Body, Param, Query, UseGuards, Req,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards';
import { PermissionGuard, RequirePermission } from '../../auth/guards';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { CurrentUser } from '../../../common/decorators/user.decorator';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { buildActorContext } from '../../procurement/utils/procurement-actor.util';
import { MaintenancePmService } from '../services';
import { MaintenanceActorContext } from '../services/maintenance-job-card.service';
import { MaintenanceCompanyScopeGuard, MaintenanceScope } from '../guards/maintenance-company-scope.guard';
import {
  CreatePmPlanDto, UpdatePmPlanDto, GenerateScheduleDto, PmReasonDto, AdminUpdatePmScheduleDto, RaisePmJobCardDto,
} from '../dto';

@ApiTags('Maintenance - Preventive Maintenance')
@ApiBearerAuth()
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, PermissionGuard, MaintenanceCompanyScopeGuard)
@MaintenanceScope('pm')
@Controller('master-data/maintenance/pm')
export class MaintenancePmController {
  constructor(private readonly pmService: MaintenancePmService) {}

  /** Administrator / Super Administrator context, from the authenticated request only. */
  private async actor(req: any): Promise<MaintenanceActorContext> {
    const ctx = await buildActorContext(req);
    return { isAdmin: ctx.isAdmin, isSuperAdmin: ctx.isSuperAdmin, actor: ctx.actor };
  }

  @Post('plans')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Create PM plan' })
  createPlan(@Body() dto: CreatePmPlanDto, @CurrentUser() user: any) {
    return this.pmService.createPlan(dto, user.id);
  }

  @Get('plans')
  @RequirePermission('maintenance.pm.view')
  @ApiOperation({ summary: 'List PM plans (own company when none is given)' })
  findAllPlans(@Req() req: any, @Query('companyId') companyId?: string) {
    return this.pmService.findAllPlans(resolveScopedCompanyId(req, companyId));
  }

  @Get('plans/:id')
  @RequirePermission('maintenance.pm.view')
  @ApiOperation({ summary: 'Get PM plan by ID' })
  findOnePlan(@Param('id') id: string) {
    return this.pmService.findOnePlan(id);
  }

  @Put('plans/:id')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Update PM plan' })
  updatePlan(@Param('id') id: string, @Body() dto: UpdatePmPlanDto, @CurrentUser() user: any) {
    return this.pmService.updatePlan(id, dto, user.id);
  }

  @Delete('plans/:id')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Deactivate PM plan (optional reason, audited)' })
  async removePlan(@Param('id') id: string, @Query('reason') reason: string | undefined, @CurrentUser() user: any, @Req() req: any) {
    return this.pmService.removePlan(id, user.id, reason, await this.actor(req));
  }

  @Post('plans/:id/generate-schedules')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Generate PM schedules for a plan' })
  generateSchedules(@Param('id') id: string, @Body() dto: GenerateScheduleDto, @CurrentUser() user: any) {
    return this.pmService.generateSchedules(id, dto, user.id);
  }

  @Get('schedules')
  @RequirePermission('maintenance.pm.view')
  @ApiOperation({ summary: 'List PM schedules (own company when none is given)' })
  findSchedules(@Req() req: any, @Query('companyId') companyId?: string) {
    return this.pmService.findSchedules(resolveScopedCompanyId(req, companyId));
  }

  @Post('schedules/:id/complete')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Mark PM schedule as completed (moves the plan next due date forward)' })
  completeSchedule(@Param('id') id: string, @CurrentUser() user: any) {
    return this.pmService.completeSchedule(id, user.id);
  }

  @Post('schedules/:id/skip')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Skip PM schedule' })
  skipSchedule(@Param('id') id: string, @CurrentUser() user: any) {
    return this.pmService.skipSchedule(id, user.id);
  }

  @Post('schedules/:id/raise-job-card')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Raise a Preventive Maintenance job card for this schedule' })
  async raiseScheduleJobCard(@Param('id') id: string, @Body() dto: RaisePmJobCardDto, @CurrentUser() user: any, @Req() req: any) {
    return this.pmService.raiseScheduleJobCard(id, user.id, await this.actor(req), dto?.adminReason);
  }

  @Put('schedules/:id')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Administrator: reschedule a PM schedule (reason required, audited)' })
  async adminUpdateSchedule(@Param('id') id: string, @Body() dto: AdminUpdatePmScheduleDto, @CurrentUser() user: any, @Req() req: any) {
    return this.pmService.adminUpdateSchedule(id, dto, user.id, await this.actor(req));
  }

  @Post('schedules/:id/cancel')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Cancel a PM schedule (reason required, audited)' })
  async cancelSchedule(@Param('id') id: string, @Body() dto: PmReasonDto, @CurrentUser() user: any, @Req() req: any) {
    return this.pmService.cancelSchedule(id, dto?.reason, user.id, await this.actor(req));
  }

  @Post('schedules/:id/reopen')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Administrator: reopen a completed / skipped / cancelled PM schedule (reason required)' })
  async reopenSchedule(@Param('id') id: string, @Body() dto: PmReasonDto, @CurrentUser() user: any, @Req() req: any) {
    return this.pmService.reopenSchedule(id, dto?.reason, user.id, await this.actor(req));
  }

  @Delete('schedules/:id')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Move a PM schedule to the Recycle Bin (Administrator reason for history rows)' })
  async removeSchedule(@Param('id') id: string, @Query('reason') reason: string | undefined, @CurrentUser() user: any, @Req() req: any) {
    return this.pmService.removeSchedule(id, user.id, reason, await this.actor(req));
  }

  @Get('component-life-alarms')
  @RequirePermission('maintenance.pm.view')
  @ApiOperation({ summary: 'Component runs at Due Soon (>= 85%) or Life Reached (>= 100%) life' })
  componentLifeAlarms(
    @Req() req: any,
    @Query('companyId') companyId?: string,
    @Query('machineId') machineId?: string,
    @Query('level') level?: string,
  ) {
    return this.pmService.componentLifeAlarms(resolveScopedCompanyId(req, companyId), { machineId, level });
  }

  @Post('component-life/:id/raise-job-card')
  @RequirePermission('maintenance.pm.manage')
  @ApiOperation({ summary: 'Raise a Preventive Maintenance job card for a component run at its life alarm' })
  async raiseComponentPm(@Param('id') id: string, @Body() dto: RaisePmJobCardDto, @CurrentUser() user: any, @Req() req: any) {
    return this.pmService.raiseComponentPmJobCard(id, user.id, await this.actor(req), { adminReason: dto?.adminReason });
  }
}
