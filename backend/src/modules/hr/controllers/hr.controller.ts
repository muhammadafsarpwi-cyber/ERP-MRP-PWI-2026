import { Controller, Get, Post, Patch, Delete, Param, Query, Body, UseGuards, Request, HttpCode, HttpStatus, ForbiddenException, Optional } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { HrService } from '../services/hr.service';
import { HrRegularizationsService } from '../services/hr-regularizations.service';
import { HrOvertimeService } from '../services/hr-overtime.service';
import { HrAdvancesService } from '../services/hr-advances.service';
import { HrDivisionScopeService } from '../services/hr-division-scope.service';
import { resolveScopedCompanyId } from '../../../common/company-scope.util';
import { PermissionService } from '../../permission/services/permission.service';
import {
  HR_PAYROLL_UPDATE_PERMISSION, HR_PAYROLL_VIEW_PERMISSION, filterPayHistory, stripEmployeePay, stripEmployeePayRows,
  stripOvertimePay,
} from '../hr-pay-privacy.util';
import { HrPayrollService } from '../services/hr-payroll.service';
import { HrPayrollRunService } from '../services/hr-payroll-run.service';
import {
  CreateHrDesignationDto, CreateHrEmployeeDto, UpdateHrEmployeeDto, CreateHrAttendanceDto,
  CreateHrLeaveRequestDto, UpdateHrLeaveRequestDto, ApproveHrLeaveDto, RejectHrLeaveDto,
  CreateHrLeaveTypeDto, CreateHrShiftDto, CreateHrHolidayDto,
  GetMyAttendanceDto, GetAttendanceRegisterDto, GetShiftRosterDto, GetLiveMapDto,
  CreateHrShiftRosterDto, UpdateHrShiftRosterDto, GetLeaveRequestsDto,
  CreateRegularizationDto, UpdateRegularizationDto, RegularizationDecisionDto, GetRegularizationsDto,
  CreateOvertimeDto, UpdateOvertimeDto, ApproveOvertimeDto, RejectOvertimeDto, GetOvertimeDto,
  CreateAdvanceDto, UpdateAdvanceDto, ApproveAdvanceDto, RejectAdvanceDto,
  DisburseAdvanceDto, RecoverAdvanceDto, GetAdvancesDto,
  UpdateAdvanceInstallmentDto, PauseAdvanceDeductionDto, ResumeAdvanceDeductionDto,
  UpdateHrPayrollSettingsDto, CreateHrAllowanceTypeDto, UpdateHrAllowanceTypeDto,
  UpdateHrEmployeeCompensationDto, UpsertHrEmployeeAllowanceDto,
  CreatePayrollRunDto, UpdatePayrollLineDto, GetPayrollRunsDto, GetPayrollCostingSummaryDto,
} from '../dto';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { DivisionScopeGuard, SkipDivisionScope } from '../../auth/guards/division-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';

@ApiTags('hr')
@Controller('hr')
// H5: rejects an explicit out-of-scope divisionId (query/body/params) and
// denies callers with no division access at all.
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard)
@ApiBearerAuth()
export class HrController {
  constructor(
    private readonly hrService: HrService,
    private readonly regularizationService: HrRegularizationsService,
    private readonly overtimeService: HrOvertimeService,
    private readonly advancesService: HrAdvancesService,
    // H5: every HR record is checked against the caller's divisions through
    // its employee (employee → department → division).
    private readonly hrScope: HrDivisionScopeService,
    private readonly payrollService: HrPayrollService,
    private readonly payrollRunService: HrPayrollRunService,
    // Salary privacy: pay fields are returned only to `hr.payroll.view`
    // holders. Optional so unit tests may omit it (then pay is always hidden).
    @Optional() private readonly permissionService?: PermissionService,
  ) {}

  /** True when the caller holds the given payroll permission. */
  private async hasPayrollPermission(req: any, code: string): Promise<boolean> {
    const userId = req?.erpUser?.id;
    if (!userId || !this.permissionService) return false;
    try {
      return await this.permissionService.checkUserPermission(userId, code);
    } catch {
      return false;
    }
  }

  /** Strips pay fields from employee-shaped data unless the caller holds `hr.payroll.view`. */
  private async maskPay<T>(req: any, data: T): Promise<T> {
    if (await this.hasPayrollPermission(req, HR_PAYROLL_VIEW_PERMISSION)) return data;
    if (Array.isArray(data)) return stripEmployeePayRows(data) as unknown as T;
    return stripEmployeePay(data);
  }

  /** Strips the overtime pay block (rate / amounts) unless the caller holds `hr.payroll.view`. */
  private async maskOvertimePay<T>(req: any, data: T): Promise<T> {
    if (await this.hasPayrollPermission(req, HR_PAYROLL_VIEW_PERMISSION)) return data;
    return stripOvertimePay(data);
  }

  /** Pay fields may be written only by `hr.payroll.update` holders. */
  private async assertPayWriteAllowed(req: any, dto: { monthlySalary?: unknown; currency?: unknown }): Promise<void> {
    const touchesPay = (dto?.monthlySalary !== undefined && dto?.monthlySalary !== null) || dto?.currency !== undefined;
    if (!touchesPay) return;
    if (!(await this.hasPayrollPermission(req, HR_PAYROLL_UPDATE_PERMISSION))) {
      throw new ForbiddenException(`Missing required permission: ${HR_PAYROLL_UPDATE_PERMISSION} (salary and currency changes)`);
    }
  }

  // ---- Shift Roster ----
  @Get('shift-roster/options')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.shift_roster.view')
  async shiftRosterOptions(@Request() req: any) {
    const data = await this.hrScope.filterOptions(req, await this.hrService.getShiftRosterOptions(req.user?.id));
    return { success: true, data };
  }

  @Get('shift-roster')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.shift_roster.view')
  async shiftRoster(@Query() query: GetShiftRosterDto, @Request() req: any) {
    const data = await this.hrService.getShiftRoster(req.user?.id, { ...query, allowedDivisionIds: this.hrScope.access(req) });
    return { success: true, data };
  }

  @Get('shift-roster/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.shift_roster.view')
  async shiftRosterById(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'shiftRoster', id);
    const data = await this.hrService.getShiftRosterById(req.user?.id, id);
    return { success: true, data };
  }

  @Post('shift-roster')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.shift_roster.create')
  async createShiftRoster(@Body() dto: CreateHrShiftRosterDto, @Request() req: any) {
    await this.hrScope.assertBody(req, dto);
    const data = await this.hrService.createShiftRoster(req.user?.id, dto);
    return { success: true, data, message: 'Shift assignment created' };
  }

  @Patch('shift-roster/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.shift_roster.update')
  async updateShiftRoster(@Param('id') id: string, @Body() dto: UpdateHrShiftRosterDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'shiftRoster', id);
    await this.hrScope.assertBody(req, dto);
    const data = await this.hrService.updateShiftRoster(req.user?.id, id, dto);
    return { success: true, data, message: 'Shift assignment updated' };
  }

  @Delete('shift-roster/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.shift_roster.delete')
  @HttpCode(HttpStatus.OK)
  async deleteShiftRoster(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'shiftRoster', id);
    const data = await this.hrService.softDeleteShiftRoster(req.user?.id, id);
    return { success: true, data, message: 'Shift assignment removed' };
  }

  // ---- Live Map ----
  @Get('live-map/options')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.live_map.view')
  async liveMapOptions(@Request() req: any) {
    const data = await this.hrScope.filterOptions(req, await this.hrService.getLiveMapOptions(req.user?.id));
    return { success: true, data };
  }

  @Get('live-map')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.live_map.view')
  async liveMap(@Query() query: GetLiveMapDto, @Request() req: any) {
    const data = await this.hrService.getLiveMap(req.user?.id, { ...query, allowedDivisionIds: this.hrScope.access(req) });
    return { success: true, data };
  }

  // ---- Designations ----
  @Get('designations')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.designation.view')
  async listDesignations(@Query('companyId') companyId: string, @Request() req: any) {
    const data = await this.hrService.listDesignations(resolveScopedCompanyId(req, companyId));
    return { success: true, data };
  }

  @Post('designations')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.designation.manage')
  async createDesignation(@Body() dto: CreateHrDesignationDto, @Request() req: any) {
    const data = await this.hrService.createDesignation({ ...dto, companyId: resolveScopedCompanyId(req, dto.companyId) });
    return { success: true, data, message: 'Designation created' };
  }

  // ---- Employees ----
  @Get('employees/lookup')
  @UseGuards(PermissionGuard)
  @RequirePermission(
    'hr.employee.view',
    'hr.attendance.view',
    'hr.shift_roster.view',
    'hr.leave.view',
    'hr.overtime.view',
    'hr.regularization.view',
    'hr.advance.view',
    'hr.payroll.view',
    'hr.final_settlement.view',
    'manufacturing.production.entries.view',
    'manufacturing.packing.view',
    'manufacturing.rework_return.view',
    'maintenance.job_card.create',
    'store.issue.create',
  )
  async employeeLookup(@Request() req: any, @Query('departmentId') departmentId?: string) {
    try {
      const data = await this.hrScope.filterEmployeeRows(req, await this.hrService.getEmployeeLookup(req.user?.id, departmentId, resolveScopedCompanyId(req)));
      return { success: true, data: Array.isArray(data) ? data : [] };
    } catch {
      return { success: true, data: [] };
    }
  }

  @Get('employees')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.view')
  async listEmployees(
    @Request() req: any,
    @Query('companyId') companyId?: string, @Query('page') page?: number, @Query('limit') limit?: number,
    @Query('search') search?: string, @Query('status') status?: string,
    @Query('departmentId') departmentId?: string, @Query('designationId') designationId?: string,
    @Query('divisionId') divisionId?: string, @Query('sectionId') sectionId?: string,
  ) {
    // req.user has no defaultCompanyId (it fell through to a hardcoded company); use the scoped company.
    const effectiveCompanyId = resolveScopedCompanyId(req, companyId);
    const result = await this.hrService.listEmployees(effectiveCompanyId, { page, limit, search, status, departmentId, designationId, divisionId, sectionId, allowedDivisionIds: this.hrScope.access(req) });
    await this.maskPay(req, result.data);
    return { success: true, ...result };
  }

  @Get('employees/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.view')
  async findEmployee(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.maskPay(req, await this.hrService.findEmployee(id));
    return { success: true, data };
  }

  @Post('employees')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.create')
  async createEmployee(@Body() dto: CreateHrEmployeeDto, @Request() req: any) {
    await this.hrScope.assertBody(req, dto);
    await this.assertPayWriteAllowed(req, dto);
    const data = await this.maskPay(req, await this.hrService.createEmployee({ ...dto, companyId: resolveScopedCompanyId(req, dto.companyId) }));
    return { success: true, data, message: 'Employee created' };
  }

  @Post('employees/bulk')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.create')
  async bulkImportEmployees(@Body() body: { companyId: string; employees: any[] }, @Request() req: any) {
    await this.hrScope.assertBody(req, body.employees || []);
    const data = await this.hrService.bulkImportEmployees(body.companyId, body.employees || []);
    return { success: true, data, message: `Processed ${data.total} employees: ${data.created} created, ${data.updated} updated.` };
  }

  @Patch('employees/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.update')
  async updateEmployee(@Param('id') id: string, @Body() dto: UpdateHrEmployeeDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    await this.hrScope.assertBody(req, dto);
    await this.assertPayWriteAllowed(req, dto);
    const data = await this.maskPay(req, await this.hrService.updateEmployee(id, dto, req.erpUser?.id ?? null));
    return { success: true, data, message: 'Employee updated' };
  }

  @Delete('employees/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.delete')
  async deleteEmployee(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.maskPay(req, await this.hrService.deleteEmployee(id, req.erpUser?.id ?? null));
    return { success: true, data, message: 'Employee deactivated' };
  }

  @Post('employees/:id/skills')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.update')
  async addSkill(@Param('id') id: string, @Body() dto: any, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.hrService.addSkill(id, dto);
    return { success: true, data, message: 'Skill added' };
  }

  @Post('employees/:id/training')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.update')
  async addTraining(@Param('id') id: string, @Body() dto: any, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.hrService.addTraining(id, dto);
    return { success: true, data, message: 'Training added' };
  }

  @Post('employees/:id/documents')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.update')
  async addDocument(@Param('id') id: string, @Body() dto: any, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.hrService.addDocument(id, dto);
    return { success: true, data, message: 'Document added' };
  }

  @Get('employees/:id/histories')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.employee.view')
  async listHistories(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const rows = await this.hrService.listHistories(id);
    const data = (await this.hasPayrollPermission(req, HR_PAYROLL_VIEW_PERMISSION)) ? rows : filterPayHistory(rows);
    return { success: true, data };
  }

  // ---- Attendance ----
  @Get('my-attendance')
  @SkipDivisionScope() // self-service: the caller's own attendance
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.view')
  async myAttendance(@Query() query: GetMyAttendanceDto, @Request() req: any) {
    const data = await this.hrService.getMyAttendance(req.user?.id, query);
    return { success: true, data };
  }

  @Get('attendance-register/options')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.view')
  async attendanceRegisterOptions(@Request() req: any) {
    const data = await this.hrScope.filterOptions(req, await this.hrService.getAttendanceRegisterOptions(req.user?.id));
    return { success: true, data };
  }

  @Get('attendance-register')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.view')
  async attendanceRegister(@Query() query: GetAttendanceRegisterDto, @Request() req: any) {
    const data = await this.hrService.getAttendanceRegister(req.user?.id, { ...query, allowedDivisionIds: this.hrScope.access(req) });
    return { success: true, data };
  }

  @Get('attendance')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.view')
  async listAttendance(
    @Query('companyId') companyId: string, @Query('page') page?: number, @Query('limit') limit?: number,
    @Query('employeeId') employeeId?: string, @Query('from') from?: string, @Query('to') to?: string,
    @Request() req?: any,
  ) {
    const result = await this.hrService.listAttendance(resolveScopedCompanyId(req, companyId), { page, limit, employeeId, from, to, allowedDivisionIds: this.hrScope.access(req) });
    await this.maskPay(req, result.data);
    return { success: true, ...result };
  }

  @Post('attendance')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.manage')
  async recordAttendance(@Body() dto: CreateHrAttendanceDto, @Request() req: any) {
    await this.hrScope.assertBody(req, dto);
    const data = await this.hrService.recordAttendance(dto);
    return { success: true, data, message: 'Attendance recorded' };
  }

  // ---- Leave ----
  @Get('leave-types')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.view')
  async listLeaveTypes(@Query('companyId') companyId: string, @Request() req: any) {
    const data = await this.hrService.listLeaveTypes(resolveScopedCompanyId(req, companyId));
    return { success: true, data };
  }

  @Post('leave-types')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.manage')
  async createLeaveType(@Body() dto: CreateHrLeaveTypeDto, @Request() req: any) {
    const data = await this.hrService.createLeaveType({ ...dto, companyId: resolveScopedCompanyId(req, dto.companyId) });
    return { success: true, data, message: 'Leave type created' };
  }

  @Get('leave-requests/options')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.view')
  async leaveRequestOptions(@Request() req: any) {
    const data = await this.hrScope.filterOptions(req, await this.hrService.getLeaveRequestOptions(req.user?.id));
    return { success: true, data };
  }

  @Get('leave-requests')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.view')
  async listLeaveRequests(@Query() query: GetLeaveRequestsDto, @Request() req: any) {
    const data = await this.hrService.listLeaveRequests(req.user?.id, { ...query, allowedDivisionIds: this.hrScope.access(req) });
    return { success: true, data };
  }

  @Get('leave-requests/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.view')
  async leaveRequestById(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'leaveRequest', id);
    const data = await this.hrService.getLeaveRequestById(req.user?.id, id);
    return { success: true, data };
  }

  @Post('leave-requests')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.create')
  async createLeaveRequest(@Body() dto: CreateHrLeaveRequestDto, @Request() req: any) {
    await this.hrScope.assertBody(req, dto);
    const data = await this.hrService.createLeaveRequest(req.user?.id, dto);
    return { success: true, data, message: 'Leave request submitted' };
  }

  @Patch('leave-requests/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.update')
  async updateLeaveRequest(@Param('id') id: string, @Body() dto: UpdateHrLeaveRequestDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'leaveRequest', id);
    await this.hrScope.assertBody(req, dto);
    const data = await this.hrService.updateLeaveRequest(req.user?.id, id, dto);
    return { success: true, data, message: 'Leave request updated' };
  }

  @Delete('leave-requests/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.delete')
  @HttpCode(HttpStatus.OK)
  async deleteLeaveRequest(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'leaveRequest', id);
    const data = await this.hrService.deleteLeaveRequest(req.user?.id, id);
    return { success: true, data, message: 'Leave request removed' };
  }

  @Patch('leave-requests/:id/approve')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.manage')
  @HttpCode(HttpStatus.OK)
  async approveLeave(@Param('id') id: string, @Body() dto: ApproveHrLeaveDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'leaveRequest', id);
    const data = await this.hrService.approveLeave(req.user?.id, id, dto);
    return { success: true, data, message: 'Leave approved' };
  }

  @Patch('leave-requests/:id/reject')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.manage')
  @HttpCode(HttpStatus.OK)
  async rejectLeave(@Param('id') id: string, @Body() dto: RejectHrLeaveDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'leaveRequest', id);
    const data = await this.hrService.rejectLeave(req.user?.id, id, dto);
    return { success: true, data, message: 'Leave rejected' };
  }

  @Patch('leave-requests/:id/cancel')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.leave.manage')
  @HttpCode(HttpStatus.OK)
  async cancelLeave(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'leaveRequest', id);
    const data = await this.hrService.cancelLeave(req.user?.id, id);
    return { success: true, data, message: 'Leave cancelled' };
  }

  // ---- Shifts ----
  @Get('shifts')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.view')
  async listShifts(@Query('companyId') companyId: string, @Request() req: any) {
    const data = await this.hrService.listShifts(resolveScopedCompanyId(req, companyId));
    return { success: true, data };
  }

  @Post('shifts')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.manage')
  async createShift(@Body() dto: CreateHrShiftDto, @Request() req: any) {
    const data = await this.hrService.createShift({ ...dto, companyId: resolveScopedCompanyId(req, dto.companyId) });
    return { success: true, data, message: 'Shift created' };
  }

  // ---- Holidays ----
  @Get('holidays')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.view')
  async listHolidays(@Query('companyId') companyId: string, @Request() req: any) {
    const data = await this.hrService.listHolidays(resolveScopedCompanyId(req, companyId));
    return { success: true, data };
  }

  @Post('holidays')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.manage')
  async createHoliday(@Body() dto: CreateHrHolidayDto, @Request() req: any) {
    const data = await this.hrService.createHoliday({ ...dto, companyId: resolveScopedCompanyId(req, dto.companyId) });
    return { success: true, data, message: 'Holiday created' };
  }

  // ---- Attendance Regularizations ----
  @Get('regularizations/options')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.regularization.view')
  async regularizationOptions(@Request() req: any) {
    const data = await this.hrScope.filterOptions(req, await this.regularizationService.getRegularizationOptions(req.user?.id));
    return { success: true, data };
  }

  @Get('regularizations')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.regularization.view')
  async listRegularizations(@Query() query: GetRegularizationsDto, @Request() req: any) {
    const data = await this.regularizationService.listRegularizations(req.user?.id, { ...query, allowedDivisionIds: this.hrScope.access(req) });
    return { success: true, data };
  }

  @Get('regularizations/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.regularization.view')
  async regularizationById(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'regularization', id);
    const data = await this.regularizationService.getById(req.user?.id, id);
    return { success: true, data };
  }

  @Post('regularizations')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.regularization.create')
  async createRegularization(@Body() dto: CreateRegularizationDto, @Request() req: any) {
    await this.hrScope.assertBody(req, dto);
    const data = await this.regularizationService.create(req.user?.id, dto);
    return { success: true, data, message: 'Regularization submitted successfully.' };
  }

  @Patch('regularizations/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.regularization.update')
  async updateRegularization(@Param('id') id: string, @Body() dto: UpdateRegularizationDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'regularization', id);
    await this.hrScope.assertBody(req, dto);
    const data = await this.regularizationService.update(req.user?.id, id, dto);
    return { success: true, data, message: 'Regularization updated' };
  }

  @Delete('regularizations/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.regularization.delete')
  @HttpCode(HttpStatus.OK)
  async deleteRegularization(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'regularization', id);
    const data = await this.regularizationService.delete(req.user?.id, id);
    return { success: true, data, message: 'Regularization removed' };
  }

  @Patch('regularizations/:id/approve')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.regularization.approve')
  @HttpCode(HttpStatus.OK)
  async approveRegularization(@Param('id') id: string, @Body() dto: RegularizationDecisionDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'regularization', id);
    const data = await this.regularizationService.approve(req.user?.id, id, dto);
    return { success: true, data, message: 'Regularization approved successfully.' };
  }

  @Patch('regularizations/:id/reject')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.regularization.approve')
  @HttpCode(HttpStatus.OK)
  async rejectRegularization(@Param('id') id: string, @Body() dto: RegularizationDecisionDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'regularization', id);
    const data = await this.regularizationService.reject(req.user?.id, id, dto);
    return { success: true, data, message: 'Regularization rejected.' };
  }

  // ---- Overtime Approvals ----
  @Get('overtime/options')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.view')
  async overtimeOptions(@Request() req: any) {
    const data = await this.hrScope.filterOptions(req, await this.overtimeService.getOvertimeOptions(req.user?.id));
    return { success: true, data };
  }

  @Get('overtime')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.view')
  async listOvertime(@Query() query: GetOvertimeDto, @Request() req: any) {
    const data = await this.maskOvertimePay(req, await this.overtimeService.listOvertime(req.user?.id, { ...query, allowedDivisionIds: this.hrScope.access(req) }));
    return { success: true, data };
  }

  @Get('overtime/:id/history')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.view')
  async overtimeHistory(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'overtime', id);
    const detail = await this.overtimeService.getById(req.user?.id, id);
    return { success: true, data: detail.history ?? [] };
  }

  @Get('overtime/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.view')
  async overtimeById(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'overtime', id);
    const data = await this.maskOvertimePay(req, await this.overtimeService.getById(req.user?.id, id));
    return { success: true, data };
  }

  @Post('overtime')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.create')
  async createOvertime(@Body() dto: CreateOvertimeDto, @Request() req: any) {
    await this.hrScope.assertBody(req, dto);
    const data = await this.maskOvertimePay(req, await this.overtimeService.create(req.user?.id, dto));
    return { success: true, data, message: 'Overtime request submitted successfully.' };
  }

  @Patch('overtime/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.update')
  async updateOvertime(@Param('id') id: string, @Body() dto: UpdateOvertimeDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'overtime', id);
    await this.hrScope.assertBody(req, dto);
    const data = await this.maskOvertimePay(req, await this.overtimeService.update(req.user?.id, id, dto));
    return { success: true, data, message: 'Overtime request updated' };
  }

  @Patch('overtime/:id/approve')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.approve')
  @HttpCode(HttpStatus.OK)
  async approveOvertime(@Param('id') id: string, @Body() dto: ApproveOvertimeDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'overtime', id);
    const data = await this.maskOvertimePay(req, await this.overtimeService.approve(req.user?.id, id, dto));
    return { success: true, data, message: 'Overtime approved successfully.' };
  }

  @Patch('overtime/:id/reject')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.approve')
  @HttpCode(HttpStatus.OK)
  async rejectOvertime(@Param('id') id: string, @Body() dto: RejectOvertimeDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'overtime', id);
    const data = await this.maskOvertimePay(req, await this.overtimeService.reject(req.user?.id, id, dto));
    return { success: true, data, message: 'Overtime rejected.' };
  }

  @Delete('overtime/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.overtime.delete')
  @HttpCode(HttpStatus.OK)
  async deleteOvertime(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'overtime', id);
    const data = await this.overtimeService.delete(req.user?.id, id);
    return { success: true, data, message: 'Overtime request removed' };
  }

  // ---- Employee Advances ----
  @Get('advances/options')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.view')
  async getAdvanceOptions(@Request() req: any) {
    const data = await this.hrScope.filterOptions(req, await this.advancesService.getAdvanceOptions(req.user?.id));
    return { success: true, data };
  }

  @Get('advances')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.view')
  async listAdvances(@Request() req: any, @Query() query: GetAdvancesDto) {
    const data = await this.advancesService.listAdvances(req.user?.id, { ...(query as Record<string, any>), allowedDivisionIds: this.hrScope.access(req) });
    return { success: true, data };
  }

  @Get('advances/:id/history')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.view')
  async getAdvanceDetailWithHistory(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.getById(req.user?.id, id);
    return { success: true, data };
  }

  @Get('advances/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.view')
  async getAdvanceDetail(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.getById(req.user?.id, id);
    return { success: true, data };
  }

  @Post('advances')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.create')
  @HttpCode(HttpStatus.CREATED)
  async createAdvance(@Body() dto: CreateAdvanceDto, @Request() req: any) {
    await this.hrScope.assertBody(req, dto);
    const data = await this.advancesService.create(req.user?.id, dto);
    return { success: true, data, message: 'Advance request created' };
  }

  @Patch('advances/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.update')
  @HttpCode(HttpStatus.OK)
  async updateAdvance(@Param('id') id: string, @Body() dto: UpdateAdvanceDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    await this.hrScope.assertBody(req, dto);
    const data = await this.advancesService.update(req.user?.id, id, dto);
    return { success: true, data, message: 'Advance updated' };
  }

  @Patch('advances/:id/submit')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.update')
  @HttpCode(HttpStatus.OK)
  async submitAdvance(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.submit(req.user?.id, id);
    return { success: true, data, message: 'Advance submitted for approval' };
  }

  @Delete('advances/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.delete')
  @HttpCode(HttpStatus.OK)
  async deleteAdvance(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.delete(req.user?.id, id);
    return { success: true, data, message: 'Advance request removed' };
  }

  @Patch('advances/:id/approve')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.approve')
  @HttpCode(HttpStatus.OK)
  async approveAdvance(@Param('id') id: string, @Body() dto: ApproveAdvanceDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.approve(req.user?.id, id, dto);
    return { success: true, data, message: 'Advance approved' };
  }

  @Patch('advances/:id/reject')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.reject')
  @HttpCode(HttpStatus.OK)
  async rejectAdvance(@Param('id') id: string, @Body() dto: RejectAdvanceDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.reject(req.user?.id, id, dto);
    return { success: true, data, message: 'Advance rejected' };
  }

  @Post('advances/:id/disburse')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.disburse')
  @HttpCode(HttpStatus.OK)
  async disburseAdvance(@Param('id') id: string, @Body() dto: DisburseAdvanceDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.disburse(req.user?.id, id, dto);
    return { success: true, data, message: 'Loan disbursed' };
  }

  @Post('advances/:id/recover')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.recover')
  @HttpCode(HttpStatus.OK)
  async recoverAdvance(@Param('id') id: string, @Body() dto: RecoverAdvanceDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.recover(req.user?.id, id, dto);
    return { success: true, data, message: 'Loan recovery recorded' };
  }

  @Patch('advances/:id/installment')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.approve', 'hr.payroll.update')
  @HttpCode(HttpStatus.OK)
  async setAdvanceInstallment(@Param('id') id: string, @Body() dto: UpdateAdvanceInstallmentDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.setInstallment(req.user?.id, id, dto);
    return { success: true, data, message: 'Installment updated' };
  }

  @Patch('advances/:id/pause-deduction')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.approve', 'hr.payroll.update')
  @HttpCode(HttpStatus.OK)
  async pauseAdvanceDeduction(@Param('id') id: string, @Body() dto: PauseAdvanceDeductionDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.pauseDeduction(req.user?.id, id, dto);
    return { success: true, data, message: 'Payroll deduction paused' };
  }

  @Patch('advances/:id/resume-deduction')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.advance.approve', 'hr.payroll.update')
  @HttpCode(HttpStatus.OK)
  async resumeAdvanceDeduction(@Param('id') id: string, @Body() dto: ResumeAdvanceDeductionDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'advance', id);
    const data = await this.advancesService.resumeDeduction(req.user?.id, id, dto);
    return { success: true, data, message: 'Payroll deduction resumed' };
  }

  // ---- Payroll foundations: rules, allowance master, compensation ----
  @Get('payroll/settings')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.attendance.view', 'hr.payroll.view')
  async payrollSettings(@Request() req: any) {
    const data = await this.payrollService.getSettings(resolveScopedCompanyId(req));
    return { success: true, data };
  }

  @Patch('payroll/settings')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.update')
  async updatePayrollSettings(@Body() dto: UpdateHrPayrollSettingsDto, @Request() req: any) {
    const data = await this.payrollService.updateSettings(resolveScopedCompanyId(req), dto, req.erpUser?.id ?? null);
    return { success: true, data, message: 'Attendance and overtime rules saved' };
  }

  @Get('payroll/allowance-types')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.view')
  async allowanceTypes(@Request() req: any) {
    const data = await this.payrollService.listAllowanceTypes(resolveScopedCompanyId(req));
    return { success: true, data };
  }

  @Post('payroll/allowance-types')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.update')
  async createAllowanceType(@Body() dto: CreateHrAllowanceTypeDto, @Request() req: any) {
    const data = await this.payrollService.createAllowanceType(resolveScopedCompanyId(req), dto, req.erpUser?.id ?? null);
    return { success: true, data, message: 'Allowance type created' };
  }

  @Patch('payroll/allowance-types/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.update')
  async updateAllowanceType(@Param('id') id: string, @Body() dto: UpdateHrAllowanceTypeDto, @Request() req: any) {
    const data = await this.payrollService.updateAllowanceType(resolveScopedCompanyId(req), id, dto, req.erpUser?.id ?? null);
    return { success: true, data, message: 'Allowance type updated' };
  }

  @Get('employees/:id/compensation')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.view')
  async employeeCompensation(@Param('id') id: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.payrollService.getCompensation(resolveScopedCompanyId(req), id);
    return { success: true, data };
  }

  @Patch('employees/:id/compensation')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.update')
  async updateEmployeeCompensation(@Param('id') id: string, @Body() dto: UpdateHrEmployeeCompensationDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.payrollService.updateCompensation(resolveScopedCompanyId(req), id, dto, req.erpUser?.id ?? null);
    return { success: true, data, message: 'Compensation saved' };
  }

  @Post('employees/:id/allowances')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.update')
  async upsertEmployeeAllowance(@Param('id') id: string, @Body() dto: UpsertHrEmployeeAllowanceDto, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.payrollService.upsertEmployeeAllowance(resolveScopedCompanyId(req), id, dto, req.erpUser?.id ?? null);
    return { success: true, data, message: 'Allowance saved' };
  }

  @Delete('employees/:id/allowances/:allowanceId')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.update')
  @HttpCode(HttpStatus.OK)
  async removeEmployeeAllowance(@Param('id') id: string, @Param('allowanceId') allowanceId: string, @Request() req: any) {
    await this.hrScope.assertRecord(req, 'employee', id);
    const data = await this.payrollService.removeEmployeeAllowance(resolveScopedCompanyId(req), id, allowanceId, req.erpUser?.id ?? null);
    return { success: true, data, message: 'Allowance removed' };
  }

  // ---- Payroll engine (Phase 3). Company from the caller's scope; division checked per run. ----
  /** Acting user's ERP id — required for approve / post audit and segregation of duties. */
  private actorId(req: any): string {
    const id = req?.erpUser?.id;
    if (!id) throw new ForbiddenException('User account is not provisioned');
    return id;
  }

  @Get('payroll/divisions')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.create')
  async payrollRunDivisions(@Request() req: any) {
    const data = await this.payrollRunService.listRunDivisions(resolveScopedCompanyId(req), this.hrScope.access(req));
    return { success: true, data };
  }

  @Get('payroll/runs')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.view')
  async payrollRuns(@Query() query: GetPayrollRunsDto, @Request() req: any) {
    const data = await this.payrollRunService.listRuns(resolveScopedCompanyId(req), this.hrScope.access(req), query);
    return { success: true, data };
  }

  @Get('payroll/costing-summary')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.view')
  async payrollCostingSummary(@Query() query: GetPayrollCostingSummaryDto, @Request() req: any) {
    const data = await this.payrollRunService.costingSummary(resolveScopedCompanyId(req), this.hrScope.access(req), query);
    return { success: true, data };
  }

  @Get('payroll/runs/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.view')
  async payrollRun(@Param('id') id: string, @Request() req: any) {
    const data = await this.payrollRunService.getRun(resolveScopedCompanyId(req), this.hrScope.access(req), id);
    return { success: true, data };
  }

  @Get('payroll/runs/:id/export')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.export')
  async payrollRunExport(@Param('id') id: string, @Request() req: any) {
    const data = await this.payrollRunService.getRun(resolveScopedCompanyId(req), this.hrScope.access(req), id, true);
    return { success: true, data };
  }

  @Post('payroll/runs')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.create')
  async createPayrollRun(@Body() dto: CreatePayrollRunDto, @Request() req: any) {
    const data = await this.payrollRunService.createRun(resolveScopedCompanyId(req), this.hrScope.access(req), dto, this.actorId(req));
    return { success: true, data, message: 'Payroll calculated' };
  }

  @Post('payroll/runs/:id/recalculate')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.create')
  @HttpCode(HttpStatus.OK)
  async recalculatePayrollRun(@Param('id') id: string, @Request() req: any) {
    const data = await this.payrollRunService.recalculate(resolveScopedCompanyId(req), this.hrScope.access(req), id, this.actorId(req));
    return { success: true, data, message: 'Payroll recalculated' };
  }

  @Delete('payroll/runs/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.create')
  @HttpCode(HttpStatus.OK)
  async deletePayrollRun(@Param('id') id: string, @Request() req: any) {
    const data = await this.payrollRunService.deleteRun(resolveScopedCompanyId(req), this.hrScope.access(req), id);
    return { success: true, data, message: 'Draft payroll deleted' };
  }

  @Patch('payroll/runs/:id/lines/:lineId')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.update')
  async updatePayrollLine(@Param('id') id: string, @Param('lineId') lineId: string, @Body() dto: UpdatePayrollLineDto, @Request() req: any) {
    const data = await this.payrollRunService.updateLine(resolveScopedCompanyId(req), this.hrScope.access(req), id, lineId, dto, this.actorId(req));
    return { success: true, data, message: 'Payroll line updated' };
  }

  @Patch('payroll/runs/:id/approve')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.approve')
  @HttpCode(HttpStatus.OK)
  async approvePayrollRun(@Param('id') id: string, @Request() req: any) {
    const data = await this.payrollRunService.approve(resolveScopedCompanyId(req), this.hrScope.access(req), id, this.actorId(req));
    return { success: true, data, message: 'Payroll approved' };
  }

  @Patch('payroll/runs/:id/reopen')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.approve')
  @HttpCode(HttpStatus.OK)
  async reopenPayrollRun(@Param('id') id: string, @Request() req: any) {
    const data = await this.payrollRunService.reopen(resolveScopedCompanyId(req), this.hrScope.access(req), id, this.actorId(req));
    return { success: true, data, message: 'Payroll returned to draft' };
  }

  @Post('payroll/runs/:id/post')
  @UseGuards(PermissionGuard)
  @RequirePermission('hr.payroll.approve')
  @HttpCode(HttpStatus.OK)
  async postPayrollRun(@Param('id') id: string, @Request() req: any) {
    const data = await this.payrollRunService.post(resolveScopedCompanyId(req), this.hrScope.access(req), id, this.actorId(req));
    return { success: true, data, message: 'Payroll posted to the general ledger' };
  }
}
