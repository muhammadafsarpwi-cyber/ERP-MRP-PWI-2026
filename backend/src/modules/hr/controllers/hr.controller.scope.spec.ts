import { ForbiddenException } from '@nestjs/common';
import { HrController } from './hr.controller';

const CO = 'c0000000-0000-0000-0000-00000000000a';
const OTHER_CO = 'c0000000-0000-0000-0000-00000000000b';
const DIV_A = 'd0000000-0000-0000-0000-00000000000a';

/**
 * Wiring test: every HR route that touches a record or an employee goes
 * through HrDivisionScopeService BEFORE the HR service runs, lists carry the
 * caller's division access, and dropdowns are filtered.
 */
describe('HrController — division scope wiring (HR row level)', () => {
  const req = { user: { id: 'auth-1' }, erpUser: { defaultCompanyId: CO }, orgScopes: [{ companyId: CO }], allowedDivisionIds: [DIV_A] };
  let hr: any, reg: any, ot: any, adv: any, scope: any, controller: HrController;
  const proxy = () => new Proxy({}, { get: (t: any, k: string) => (t[k] ??= jest.fn(async () => ({ data: [], total: 0 }))) });

  beforeEach(() => {
    hr = proxy(); reg = proxy(); ot = proxy(); adv = proxy();
    scope = {
      access: jest.fn((r: any) => r.allowedDivisionIds),
      assertRecord: jest.fn(async (_r: any, _kind: string, id: string) => {
        if (id === 'foreign') throw new ForbiddenException('nope');
      }),
      assertBody: jest.fn(async (_r: any, body: any) => {
        const items = Array.isArray(body) ? body : [body];
        if (items.some((b: any) => b?.employeeId === 'foreign' || b?.departmentId === 'foreign')) throw new ForbiddenException('nope');
      }),
      filterOptions: jest.fn(async (_r: any, p: any) => ({ ...p, filtered: true })),
      filterEmployeeRows: jest.fn(async (_r: any, rows: any) => rows),
    };
    controller = new HrController(hr, reg, ot, adv, scope);
  });

  const byId: Array<[string, string, any, (c: any) => Promise<any>]> = [
    ['shiftRosterById', 'shiftRoster', () => hr.getShiftRosterById, (c) => c.shiftRosterById('foreign', req)],
    ['updateShiftRoster', 'shiftRoster', () => hr.updateShiftRoster, (c) => c.updateShiftRoster('foreign', {}, req)],
    ['deleteShiftRoster', 'shiftRoster', () => hr.softDeleteShiftRoster, (c) => c.deleteShiftRoster('foreign', req)],
    ['findEmployee', 'employee', () => hr.findEmployee, (c) => c.findEmployee('foreign', req)],
    ['updateEmployee', 'employee', () => hr.updateEmployee, (c) => c.updateEmployee('foreign', {}, req)],
    ['deleteEmployee', 'employee', () => hr.deleteEmployee, (c) => c.deleteEmployee('foreign', req)],
    ['addSkill', 'employee', () => hr.addSkill, (c) => c.addSkill('foreign', {}, req)],
    ['addTraining', 'employee', () => hr.addTraining, (c) => c.addTraining('foreign', {}, req)],
    ['addDocument', 'employee', () => hr.addDocument, (c) => c.addDocument('foreign', {}, req)],
    ['listHistories', 'employee', () => hr.listHistories, (c) => c.listHistories('foreign', req)],
    ['leaveRequestById', 'leaveRequest', () => hr.getLeaveRequestById, (c) => c.leaveRequestById('foreign', req)],
    ['updateLeaveRequest', 'leaveRequest', () => hr.updateLeaveRequest, (c) => c.updateLeaveRequest('foreign', {}, req)],
    ['deleteLeaveRequest', 'leaveRequest', () => hr.deleteLeaveRequest, (c) => c.deleteLeaveRequest('foreign', req)],
    ['approveLeave', 'leaveRequest', () => hr.approveLeave, (c) => c.approveLeave('foreign', {}, req)],
    ['rejectLeave', 'leaveRequest', () => hr.rejectLeave, (c) => c.rejectLeave('foreign', {}, req)],
    ['cancelLeave', 'leaveRequest', () => hr.cancelLeave, (c) => c.cancelLeave('foreign', req)],
    ['regularizationById', 'regularization', () => reg.getById, (c) => c.regularizationById('foreign', req)],
    ['updateRegularization', 'regularization', () => reg.update, (c) => c.updateRegularization('foreign', {}, req)],
    ['deleteRegularization', 'regularization', () => reg.delete, (c) => c.deleteRegularization('foreign', req)],
    ['approveRegularization', 'regularization', () => reg.approve, (c) => c.approveRegularization('foreign', {}, req)],
    ['rejectRegularization', 'regularization', () => reg.reject, (c) => c.rejectRegularization('foreign', {}, req)],
    ['overtimeById', 'overtime', () => ot.getById, (c) => c.overtimeById('foreign', req)],
    ['overtimeHistory', 'overtime', () => ot.getById, (c) => c.overtimeHistory('foreign', req)],
    ['updateOvertime', 'overtime', () => ot.update, (c) => c.updateOvertime('foreign', {}, req)],
    ['approveOvertime', 'overtime', () => ot.approve, (c) => c.approveOvertime('foreign', {}, req)],
    ['rejectOvertime', 'overtime', () => ot.reject, (c) => c.rejectOvertime('foreign', {}, req)],
    ['deleteOvertime', 'overtime', () => ot.delete, (c) => c.deleteOvertime('foreign', req)],
    ['getAdvanceDetail', 'advance', () => adv.getById, (c) => c.getAdvanceDetail('foreign', req)],
    ['getAdvanceDetailWithHistory', 'advance', () => adv.getById, (c) => c.getAdvanceDetailWithHistory('foreign', req)],
    ['updateAdvance', 'advance', () => adv.update, (c) => c.updateAdvance('foreign', {}, req)],
    ['submitAdvance', 'advance', () => adv.submit, (c) => c.submitAdvance('foreign', req)],
    ['deleteAdvance', 'advance', () => adv.delete, (c) => c.deleteAdvance('foreign', req)],
    ['approveAdvance', 'advance', () => adv.approve, (c) => c.approveAdvance('foreign', {}, req)],
    ['rejectAdvance', 'advance', () => adv.reject, (c) => c.rejectAdvance('foreign', {}, req)],
    ['disburseAdvance', 'advance', () => adv.disburse, (c) => c.disburseAdvance('foreign', {}, req)],
    ['recoverAdvance', 'advance', () => adv.recover, (c) => c.recoverAdvance('foreign', {}, req)],
  ];

  it.each(byId)('%s checks the %s\'s division first and never reaches the service when refused', async (_n, kind, svcFn, call) => {
    await expect(call(controller)).rejects.toThrow(ForbiddenException);
    expect(scope.assertRecord).toHaveBeenCalledWith(req, kind, 'foreign');
    expect(svcFn()).not.toHaveBeenCalled();
  });

  const creates: Array<[string, any, (c: any) => Promise<any>]> = [
    ['createShiftRoster', () => hr.createShiftRoster, (c) => c.createShiftRoster({ employeeId: 'foreign' }, req)],
    ['createEmployee', () => hr.createEmployee, (c) => c.createEmployee({ departmentId: 'foreign' }, req)],
    ['bulkImportEmployees', () => hr.bulkImportEmployees, (c) => c.bulkImportEmployees({ companyId: CO, employees: [{ departmentId: 'foreign' }] }, req)],
    ['recordAttendance', () => hr.recordAttendance, (c) => c.recordAttendance({ employeeId: 'foreign' }, req)],
    ['createLeaveRequest', () => hr.createLeaveRequest, (c) => c.createLeaveRequest({ employeeId: 'foreign' }, req)],
    ['createRegularization', () => reg.create, (c) => c.createRegularization({ employeeId: 'foreign' }, req)],
    ['createOvertime', () => ot.create, (c) => c.createOvertime({ employeeId: 'foreign' }, req)],
    ['createAdvance', () => adv.create, (c) => c.createAdvance({ employeeId: 'foreign' }, req)],
  ];

  it.each(creates)('%s refuses an employee/department in another division', async (_n, svcFn, call) => {
    await expect(call(controller)).rejects.toThrow(ForbiddenException);
    expect(svcFn()).not.toHaveBeenCalled();
  });

  it('moving an employee to another division\'s department is refused', async () => {
    scope.assertRecord.mockResolvedValue(undefined);
    await expect(controller.updateEmployee('mine', { departmentId: 'foreign' }, req)).rejects.toThrow(ForbiddenException);
    expect(hr.updateEmployee).not.toHaveBeenCalled();
  });

  it.each([
    ['shiftRoster', (c: any) => c.shiftRoster({ page: 1 }, req), () => hr.getShiftRoster, 1],
    ['liveMap', (c: any) => c.liveMap({}, req), () => hr.getLiveMap, 1],
    ['attendanceRegister', (c: any) => c.attendanceRegister({}, req), () => hr.getAttendanceRegister, 1],
    ['listLeaveRequests', (c: any) => c.listLeaveRequests({}, req), () => hr.listLeaveRequests, 1],
    ['listRegularizations', (c: any) => c.listRegularizations({}, req), () => reg.listRegularizations, 1],
    ['listOvertime', (c: any) => c.listOvertime({}, req), () => ot.listOvertime, 1],
    ['listAdvances', (c: any) => c.listAdvances(req, {}), () => adv.listAdvances, 1],
  ])('%s passes the caller\'s division access to the service', async (_n, call, svcFn, argIndex) => {
    await call(controller);
    expect(svcFn().mock.calls[0][argIndex]).toEqual(expect.objectContaining({ allowedDivisionIds: [DIV_A] }));
  });

  it('employee list uses the scoped company (no hardcoded fallback) and carries division access', async () => {
    await controller.listEmployees(req);
    expect(hr.listEmployees).toHaveBeenCalledWith(CO, expect.objectContaining({ allowedDivisionIds: [DIV_A] }));
    await expect(controller.listEmployees(req, OTHER_CO)).rejects.toThrow(ForbiddenException);
  });

  it('attendance list uses the scoped company and carries division access', async () => {
    await controller.listAttendance(undefined as any, 1, 20, undefined, undefined, undefined, req);
    expect(hr.listAttendance).toHaveBeenCalledWith(CO, expect.objectContaining({ allowedDivisionIds: [DIV_A] }));
  });

  it.each([
    ['shiftRosterOptions'], ['liveMapOptions'], ['attendanceRegisterOptions'], ['leaveRequestOptions'],
    ['regularizationOptions'], ['overtimeOptions'], ['getAdvanceOptions'],
  ])('%s dropdowns are filtered', async (name) => {
    const res = await (controller as any)[name](req);
    expect(scope.filterOptions).toHaveBeenCalledTimes(1);
    expect(res.data.filtered).toBe(true);
  });

  it('employee lookup is filtered', async () => {
    hr.getEmployeeLookup.mockResolvedValue([{ id: 1, departmentId: 'x' }]);
    await controller.employeeLookup(req);
    expect(scope.filterEmployeeRows).toHaveBeenCalledWith(req, [{ id: 1, departmentId: 'x' }]);
  });
});
