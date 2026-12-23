import {
  Controller, Get, Post, Put, Patch, Delete, Body, Param, Query, UseGuards, Req,
  UseInterceptors, UploadedFile, ParseFilePipeBuilder,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiParam, ApiQuery, ApiConsumes, ApiBody } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards';
import { PermissionGuard, RequirePermission } from '../../auth/guards';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, divisionFilterFromRequest } from '../../auth/guards/division-scope.guard';
import { CurrentUser, CurrentUserId } from '../../../common/decorators/user.decorator';
import { MaintenanceJobCardService } from '../services';
import {
  CreateJobCardDto, UpdateJobCardDto, AssignJobCardDto, StartJobCardDto,
  AddJobCardPartDto, WaitingForPartsDto, AddWorkLogDto, RejectJobCardDto, JobCardQueryDto, JobCardReasonDto, JobCardCostConfirmationDto,
} from '../dto';
import { MaintenanceActorContext } from '../services/maintenance-job-card.service';
import { buildActorContext } from '../../procurement/utils/procurement-actor.util';
import { MaintenanceCompanyScopeGuard, MaintenanceScope } from '../guards/maintenance-company-scope.guard';

@ApiTags('Maintenance - Job Cards')
@ApiBearerAuth()
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard, MaintenanceCompanyScopeGuard)
@MaintenanceScope('job_card')
@Controller('master-data/maintenance/job-cards')
export class MaintenanceJobCardController {
  constructor(private readonly jobCardService: MaintenanceJobCardService) {}

  /** Administrator / Super Administrator context, from the authenticated request only (never client flags). */
  private async actor(req: any): Promise<MaintenanceActorContext> {
    const ctx = await buildActorContext(req);
    return { isAdmin: ctx.isAdmin, isSuperAdmin: ctx.isSuperAdmin, actor: ctx.actor };
  }

  /** Divisions the caller may see; undefined = unrestricted. */
  private divisions(req: any): string[] | undefined {
    return divisionFilterFromRequest(req.allowedDivisionIds);
  }

  @Post('import')
  @RequirePermission('maintenance.job_card.create')
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'companyId'],
      properties: {
        file: { type: 'string', format: 'binary', description: 'CSV file with headers: machineCode, complaint, jobCardNo (optional), priority, maintenanceType, description, requestedAt, assignedDepartmentId' },
        companyId: { type: 'string' },
      },
    },
  })
  @ApiOperation({ summary: 'Bulk import job cards from a CSV file' })
  importCsv(
    @UploadedFile(
      new ParseFilePipeBuilder()
        .addMaxSizeValidator({ maxSize: 5 * 1024 * 1024 })
        .build({ errorHttpStatusCode: 400 }),
    )
    file: any,
    @Body('companyId') companyId: string,
    @CurrentUser() user: any,
  ) {
    return this.jobCardService.importCsv(file, companyId, user.id);
  }

  @Post()
  @RequirePermission('maintenance.job_card.create')
  @ApiOperation({ summary: 'Create a new job card' })
  async create(@Body() dto: CreateJobCardDto, @CurrentUser() user: any, @Req() req: any) {
    return this.jobCardService.create(dto, user.id, await this.actor(req));
  }

  @Get()
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'List job cards with filters' })
  findAll(@Query() query: JobCardQueryDto, @Req() req: any) {
    return this.jobCardService.findAll(query, this.divisions(req));
  }

  @Get('dashboard')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Job card dashboard summary' })
  dashboard(
    @Req() req: any,
    @Query('companyId') companyId: string,
    @Query('machineId') machineId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('search') search?: string,
  ) {
    return this.jobCardService.getDashboard(companyId, machineId, divisionId, sectionId, departmentId, search, this.divisions(req));
  }

  @Get('chart-data')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Chart data for maintenance dashboard' })
  chartData(
    @Req() req: any,
    @Query('companyId') companyId: string,
    @Query('machineId') machineId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('search') search?: string,
  ) {
    return this.jobCardService.getChartData(companyId, machineId, divisionId, sectionId, departmentId, search, this.divisions(req));
  }

  @Get('kpi-trends')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Monthly MTTR / MTBF / MTTA / cost trends with next-month projection' })
  kpiTrends(
    @Req() req: any,
    @Query('companyId') companyId: string,
    @Query('machineId') machineId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('search') search?: string,
    @Query('months') months?: string,
  ) {
    return this.jobCardService.getKpiTrends({
      companyId, machineId, divisionId, sectionId, departmentId, search,
      allowedDivisionIds: this.divisions(req),
      months: months ? Number(months) : undefined,
    });
  }

  @Get('reports')
  @RequirePermission('maintenance.reports.view')
  @ApiOperation({ summary: 'Maintenance reports data' })
  reports(
    @Req() req: any,
    @Query('companyId') companyId: string,
    @Query('machineId') machineId?: string,
    @Query('divisionId') divisionId?: string,
    @Query('sectionId') sectionId?: string,
    @Query('departmentId') departmentId?: string,
    @Query('search') search?: string,
  ) {
    return this.jobCardService.getReports(companyId, machineId, divisionId, sectionId, departmentId, search, this.divisions(req));
  }

  @Get('machine/:machineId/stats')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Get maintenance statistics for a machine' })
  @ApiParam({ name: 'machineId', type: String })
  getMachineStats(@Param('machineId') machineId: string) {
    return this.jobCardService.getMachineStats(machineId);
  }

  @Get('machine/:machineId')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Get job card history for a machine' })
  @ApiParam({ name: 'machineId', type: String })
  getMachineHistory(@Param('machineId') machineId: string) {
    return this.jobCardService.getMachineHistory(machineId);
  }

  @Get('stock-check')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Check available stock for a spare part item' })
  stockCheck(
    @Query('companyId') companyId: string,
    @Query('itemId') itemId: string,
    @Query('warehouseId') warehouseId?: string,
  ) {
    return this.jobCardService.checkStock(companyId, itemId, warehouseId);
  }

  @Get(':id')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Get job card by ID' })
  @ApiParam({ name: 'id', type: String })
  async findOne(@Param('id') id: string) {
    const jobCard = await this.jobCardService.findOneWithMetrics(id);
    return { success: true, data: jobCard };
  }

  @Patch(':id')
  @RequirePermission('maintenance.job_card.update')
  @ApiOperation({ summary: 'Update job card' })
  @ApiParam({ name: 'id', type: String })
  async update(@Param('id') id: string, @Body() dto: UpdateJobCardDto, @CurrentUser() user: any, @Req() req: any) {
    return this.jobCardService.update(id, dto, user.id, await this.actor(req));
  }

  @Delete(':id')
  @RequirePermission('maintenance.job_card.delete')
  @ApiOperation({ summary: 'Delete job card (reason required). Issued spare parts are reversed into Store; closed or cancelled cards need an Administrator.' })
  @ApiParam({ name: 'id', type: String })
  @ApiQuery({ name: 'reason', required: false })
  async remove(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Req() req: any,
    @Body() body?: JobCardReasonDto,
    @Query('reason') reasonQuery?: string,
  ) {
    return this.jobCardService.remove(id, user.id, body?.reason ?? reasonQuery, await this.actor(req));
  }

  @Post(':id/cancel')
  @RequirePermission('maintenance.job_card.update')
  @ApiOperation({ summary: 'Cancel job card (reason required). Issued spare parts are reversed into Store; in-progress or closed cards need an Administrator.' })
  @ApiParam({ name: 'id', type: String })
  async cancel(@Param('id') id: string, @Body() body: JobCardReasonDto, @CurrentUser() user: any, @Req() req: any) {
    return this.jobCardService.cancel(id, user.id, body?.reason || '', await this.actor(req));
  }

  @Get(':id/part-sources')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Stores and linkable Store Issue Note lines for adding a spare part' })
  @ApiParam({ name: 'id', type: String })
  getPartSources(@Param('id') id: string) {
    return this.jobCardService.getPartSources(id);
  }

  @Get('machine/:machineId/parts-history')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Every spare part / material line issued to a machine across its job cards, with Store Issue Note numbers (reversed lines included)' })
  @ApiParam({ name: 'machineId', type: String })
  getMachinePartsHistory(@Param('machineId') machineId: string) {
    return this.jobCardService.getMachinePartsHistory(machineId);
  }

  @Get(':id/time-metrics')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Time breakdown: reported, waiting / response, parts hold, on hold, active working, total closure' })
  @ApiParam({ name: 'id', type: String })
  getTimeMetrics(@Param('id') id: string) {
    return this.jobCardService.getTimeMetrics(id);
  }

  @Post(':id/reopen')
  @RequirePermission('maintenance.job_card.update')
  @ApiOperation({ summary: 'Administrator: reopen a closed (to In Progress) or cancelled (to Open) job card, reason required' })
  @ApiParam({ name: 'id', type: String })
  async reopen(@Param('id') id: string, @Body() body: JobCardReasonDto, @CurrentUser() user: any, @Req() req: any) {
    return this.jobCardService.reopen(id, user.id, body?.reason || '', await this.actor(req));
  }

  @Get(':id/cost-summary')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Spare parts and material cost of a job card, with every issued line' })
  @ApiParam({ name: 'id', type: String })
  getCostSummary(@Param('id') id: string) {
    return this.jobCardService.getCostSummary(id);
  }

  @Post(':id/assign')
  @RequirePermission('maintenance.job_card.assign')
  @ApiOperation({ summary: 'Assign technicians to job card' })
  @ApiParam({ name: 'id', type: String })
  assign(@Param('id') id: string, @Body() dto: AssignJobCardDto, @CurrentUser() user: any) {
    return this.jobCardService.assign(id, dto, user.id);
  }

  @Post(':id/start')
  @RequirePermission('maintenance.job_card.start')
  @ApiOperation({ summary: 'Start working on job card (optionally re-assign technicians, team and initial remarks)' })
  @ApiParam({ name: 'id', type: String })
  start(@Param('id') id: string, @CurrentUser() user: any, @Body() dto?: StartJobCardDto) {
    return this.jobCardService.start(id, user.id, dto);
  }

  @Post(':id/hold')
  @RequirePermission('maintenance.job_card.hold')
  @ApiOperation({ summary: 'Put job card on hold' })
  @ApiParam({ name: 'id', type: String })
  hold(@Param('id') id: string, @CurrentUser() user: any, @Body('remarks') remarks?: string) {
    return this.jobCardService.hold(id, user.id, remarks);
  }

  @Post(':id/waiting-for-parts')
  @RequirePermission('maintenance.job_card.update')
  @ApiOperation({ summary: 'Request a part and hold the job card until it arrives' })
  @ApiParam({ name: 'id', type: String })
  async waitingForParts(@Param('id') id: string, @Body() dto: WaitingForPartsDto, @CurrentUser() user: any, @Req() req: any) {
    return this.jobCardService.waitingForParts(id, dto, user.id, await this.actor(req));
  }

  @Post(':id/resume')
  @RequirePermission('maintenance.job_card.update')
  @ApiOperation({ summary: 'Resume job card from hold/parts' })
  @ApiParam({ name: 'id', type: String })
  resume(@Param('id') id: string, @CurrentUser() user: any) {
    return this.jobCardService.resumeFromHold(id, user.id);
  }

  @Post(':id/complete')
  @RequirePermission('maintenance.job_card.complete')
  @ApiOperation({ summary: 'Complete job card' })
  @ApiParam({ name: 'id', type: String })
  complete(@Param('id') id: string, @Body() dto: { diagnosis?: string; correctiveAction?: string; preventiveAction?: string; rootCauseCategoryId?: string; failureCategoryId?: string; remarks?: string; parts?: any[]; costConfirmed?: boolean; confirmedTotalCost?: number }, @CurrentUser() user: any) {
    return this.jobCardService.complete(id, dto, user.id);
  }

  @Post(':id/close')
  @RequirePermission('maintenance.job_card.close')
  @ApiOperation({ summary: 'Close job card' })
  @ApiParam({ name: 'id', type: String })
  close(@Param('id') id: string, @CurrentUser() user: any, @Body() body?: JobCardCostConfirmationDto) {
    return this.jobCardService.close(id, user.id, body?.remarks, body);
  }

  @Post(':id/submit-for-verification')
  @RequirePermission('maintenance.job_card.close')
  @ApiOperation({ summary: 'Submit job card for verification (also used to resubmit a returned job card)' })
  @ApiParam({ name: 'id', type: String })
  submitForVerification(@Param('id') id: string, @CurrentUser() user: any, @Body() body?: any) {
    const remarks = typeof body === 'string' ? body : body?.remarks;
    return this.jobCardService.submitForVerification(id, user.id, remarks, typeof body === 'object' ? body : undefined);
  }

  @Post(':id/verify')
  @RequirePermission('maintenance.job_card.verify')
  @ApiOperation({ summary: 'Verify job card' })
  @ApiParam({ name: 'id', type: String })
  verify(@Param('id') id: string, @CurrentUser() user: any, @Body() body?: JobCardCostConfirmationDto) {
    return this.jobCardService.verify(id, user.id, body?.remarks, body);
  }

  @Post(':id/approve')
  @RequirePermission('maintenance.job_card.approve')
  @ApiOperation({ summary: 'Approve job card' })
  @ApiParam({ name: 'id', type: String })
  approve(@Param('id') id: string, @CurrentUser() user: any, @Body() body?: JobCardCostConfirmationDto) {
    return this.jobCardService.approve(id, user.id, body?.remarks, body);
  }

  @Post(':id/reject')
  @RequirePermission('maintenance.job_card.reject')
  @ApiOperation({ summary: 'Reject job card' })
  @ApiParam({ name: 'id', type: String })
  reject(@Param('id') id: string, @Body() dto: RejectJobCardDto, @CurrentUser() user: any) {
    return this.jobCardService.reject(id, dto, user.id);
  }

  @Get(':id/parts')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Get spare parts used in job card' })
  @ApiParam({ name: 'id', type: String })
  getParts(@Param('id') id: string) {
    return this.jobCardService.getParts(id);
  }

  @Post(':id/parts')
  @RequirePermission('maintenance.job_card.update')
  @ApiOperation({ summary: 'Add spare part to job card' })
  @ApiParam({ name: 'id', type: String })
  async addPart(@Param('id') id: string, @Body() dto: AddJobCardPartDto, @CurrentUser() user: any, @Req() req: any) {
    return this.jobCardService.addPart(id, dto, user.id, await this.actor(req));
  }

  @Delete(':id/parts/:partId')
  @RequirePermission('maintenance.job_card.update', 'maintenance.job_card.delete')
  @ApiOperation({ summary: 'Remove spare part from job card (reverses stock)' })
  @ApiParam({ name: 'id', type: String })
  @ApiParam({ name: 'partId', type: String })
  @ApiQuery({ name: 'reason', required: false })
  async removePart(
    @Param('id') id: string,
    @Param('partId') partId: string,
    @CurrentUser() user: any,
    @Req() req: any,
    @Body() body?: JobCardReasonDto,
    @Query('reason') reasonQuery?: string,
  ) {
    return this.jobCardService.removePart(id, partId, user.id, body?.reason ?? reasonQuery, await this.actor(req));
  }

  @Get(':id/work-logs')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Get work logs for job card' })
  @ApiParam({ name: 'id', type: String })
  getWorkLogs(@Param('id') id: string) {
    return this.jobCardService.getWorkLogs(id);
  }

  @Post(':id/work-logs')
  @RequirePermission('maintenance.job_card.update')
  @ApiOperation({ summary: 'Add work log to job card' })
  @ApiParam({ name: 'id', type: String })
  async addWorkLog(@Param('id') id: string, @Body() dto: AddWorkLogDto, @CurrentUser() user: any, @Req() req: any) {
    return this.jobCardService.addWorkLog(id, dto, user.id, await this.actor(req));
  }

  @Get(':id/attachments')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Get attachments for job card' })
  @ApiParam({ name: 'id', type: String })
  getAttachments(@Param('id') id: string) {
    return this.jobCardService.getAttachments(id);
  }

  @Post(':id/attachments')
  @RequirePermission('maintenance.job_card.update')
  @ApiOperation({ summary: 'Add attachment to job card' })
  @ApiParam({ name: 'id', type: String })
  addAttachment(@Param('id') id: string, @Body() dto: { fileName: string; fileUrl: string; mimeType?: string; fileSize?: number; description?: string }, @CurrentUser() user: any) {
    return this.jobCardService.addAttachment(id, dto, user.id);
  }

  @Get(':id/history')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Get status history for job card' })
  @ApiParam({ name: 'id', type: String })
  getHistory(@Param('id') id: string) {
    return this.jobCardService.getHistory(id);
  }

  @Get(':id/technicians')
  @RequirePermission('maintenance.job_card.view')
  @ApiOperation({ summary: 'Get assigned technicians' })
  @ApiParam({ name: 'id', type: String })
  getTechnicians(@Param('id') id: string) {
    return this.jobCardService.getTechnicians(id);
  }
}
