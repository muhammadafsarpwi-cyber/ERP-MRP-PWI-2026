import { ForbiddenException } from '@nestjs/common';
import { HrDivisionScopeService, applyHrDepartmentScope, applyHrEmployeeScope } from './hr-division-scope.service';
import { HrService } from './hr.service';
import { HrRegularizationsService } from './hr-regularizations.service';
import { HrOvertimeService } from './hr-overtime.service';
import { HrAdvancesService } from './hr-advances.service';
import { HrDashboardService } from './hr-dashboard.service';

const DIV_A = 'd0000000-0000-0000-0000-00000000000a';
const DIV_B = 'd0000000-0000-0000-0000-00000000000b';
const restricted = { allowedDivisionIds: [DIV_A] };
const unrestricted = { allowedDivisionIds: 'ALL' };

function makeQb() {
  const qb: any = { calls: [] as Array<[string, any?]> };
  for (const m of ['where', 'andWhere', 'leftJoin', 'select', 'addSelect']) {
    qb[m] = jest.fn((sql: string, params?: any) => {
      qb.calls.push([sql, params]);
      return qb;
    });
  }
  qb.getRawMany = jest.fn(async () => [{ id: 'emp-a' }]);
  return qb;
}

describe('HrDivisionScopeService (HR row-level division scope)', () => {
  function svc(rowsBySql: (sql: string, params: any[]) => any[]) {
    const dataSource = { query: jest.fn(async (sql: string, params: any[]) => rowsBySql(sql, params)) };
    return { scope: new HrDivisionScopeService(dataSource as any), dataSource };
  }

  it('unrestricted callers are never queried or blocked', async () => {
    const { scope, dataSource } = svc(() => []);
    await scope.assertRecord(unrestricted, 'leaveRequest', 'x');
    await scope.assertBody(unrestricted, { employeeId: 'e1', departmentId: 'd1' });
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it.each(['shiftRoster', 'leaveRequest', 'regularization', 'overtime', 'advance', 'employee'] as const)(
    '%s: own division allowed, other division / no division refused, missing left to the service',
    async (kind) => {
      const divisionFor: Record<string, string | null | undefined> = { mine: DIV_A, theirs: DIV_B, unassigned: null };
      const { scope } = svc((_sql, [id]) => (id in divisionFor ? [{ divisionId: divisionFor[id] }] : []));
      await expect(scope.assertRecord(restricted, kind, 'mine')).resolves.toBeUndefined();
      await expect(scope.assertRecord(restricted, kind, 'theirs')).rejects.toThrow(ForbiddenException);
      await expect(scope.assertRecord(restricted, kind, 'unassigned')).rejects.toThrow(ForbiddenException);
      await expect(scope.assertRecord(restricted, kind, 'missing')).resolves.toBeUndefined();
    },
  );

  it('queries the right table for each record kind', async () => {
    const { scope, dataSource } = svc(() => [{ divisionId: DIV_A }]);
    for (const [kind, table] of [
      ['shiftRoster', 'hr_shift_roster'], ['leaveRequest', 'hr_leave_requests'], ['regularization', 'hr_regularizations'],
      ['overtime', 'hr_overtime'], ['advance', 'hr_advances'],
    ] as const) {
      await scope.assertRecord(restricted, kind, 'id');
      expect(dataSource.query.mock.calls.at(-1)![0]).toContain(`FROM ${table} r`);
    }
  });

  it('assertBody checks employeeId and departmentId, including array bodies', async () => {
    const { scope } = svc((sql, [id]) => {
      if (sql.includes('FROM departments WHERE id')) return [{ divisionId: id === 'dept-a' ? DIV_A : DIV_B }];
      return [{ divisionId: id === 'emp-a' ? DIV_A : DIV_B }];
    });
    await expect(scope.assertBody(restricted, { employeeId: 'emp-a' })).resolves.toBeUndefined();
    await expect(scope.assertBody(restricted, { employeeId: 'emp-b' })).rejects.toThrow(ForbiddenException);
    await expect(scope.assertBody(restricted, { departmentId: 'dept-b' })).rejects.toThrow(ForbiddenException);
    await expect(scope.assertBody(restricted, [{ departmentId: 'dept-a' }, { departmentId: 'dept-b' }])).rejects.toThrow(ForbiddenException);
    await expect(scope.assertBody(restricted, [{ departmentId: 'dept-a' }])).resolves.toBeUndefined();
  });

  it('filterOptions narrows divisions, sections, departments and employees (employees checked in the DB)', async () => {
    const { scope } = svc(() => [{ id: 'emp-a' }]);
    const out = await scope.filterOptions(restricted, {
      companyId: 'co',
      divisions: [{ id: DIV_A }, { id: DIV_B }],
      sections: [{ id: 's1', divisionId: DIV_A }, { id: 's2', divisionId: DIV_B }],
      departments: [{ id: 'dept-a', divisionId: DIV_A }, { id: 'dept-b', divisionId: DIV_B }],
      employees: [{ id: 'emp-a' }, { id: 'emp-b', departmentId: 'dept-a' }],
      shifts: [{ id: 'sh1' }],
    });
    expect(out.divisions).toEqual([{ id: DIV_A }]);
    expect(out.sections.map((s: any) => s.id)).toEqual(['s1']);
    expect(out.departments.map((d: any) => d.id)).toEqual(['dept-a']);
    expect(out.employees.map((e: any) => e.id)).toEqual(['emp-a']);
    expect(out.shifts).toEqual([{ id: 'sh1' }]); // untouched
  });

  it('filterEmployeeRows keeps only employees in allowed departments', async () => {
    const { scope } = svc(() => [{ id: 'dept-a' }]);
    const rows = await scope.filterEmployeeRows(restricted, [
      { id: 1, departmentId: 'dept-a' }, { id: 2, departmentId: 'dept-b' }, { id: 3, departmentId: null },
    ]);
    expect(rows.map((r) => r.id)).toEqual([1]);
  });

  it('a caller with an empty division set sees nothing', async () => {
    const { scope } = svc(() => []);
    expect(await scope.filterEmployeeRows({ allowedDivisionIds: [] }, [{ departmentId: 'dept-a' }])).toEqual([]);
  });
});

describe('HR query filters', () => {
  it('applyHrDepartmentScope / applyHrEmployeeScope', () => {
    let qb = makeQb();
    applyHrDepartmentScope(qb, 'e.department_id', 'ALL');
    applyHrEmployeeScope(qb, 'a.employee_id', undefined);
    expect(qb.andWhere).not.toHaveBeenCalled();

    qb = makeQb();
    applyHrDepartmentScope(qb, 'e.department_id', [DIV_A]);
    expect(qb.calls[0][0]).toContain('e.department_id IN (SELECT');
    expect(qb.calls[0][1]).toEqual({ hrScopeDivisionIds: [DIV_A] });

    qb = makeQb();
    applyHrEmployeeScope(qb, 'a.employee_id', []);
    expect(qb.calls[0][0]).toBe('1 = 0');
  });

  const expectScoped = (qb: any) =>
    expect(qb.calls).toEqual(expect.arrayContaining([['d.divisionId IN (:...allowedDivisionIds)', { allowedDivisionIds: [DIV_A] }]]));
  const expectNotScoped = (qb: any) =>
    expect(qb.calls.some(([sql]: [string]) => sql.includes('allowedDivisionIds'))).toBe(false);

  it.each([
    ['regularizations', HrRegularizationsService.prototype, (s: any, qb: any, o: any) => s.applyFilters(qb, 'co', o)],
    ['overtime', HrOvertimeService.prototype, (s: any, qb: any, o: any) => s.applyFilters(qb, 'co', o)],
    ['advances', HrAdvancesService.prototype, (s: any, qb: any, o: any) => s.applyFilters(qb, 'co', o)],
    ['attendance register', HrService.prototype, (s: any, qb: any, o: any) => s.applyRegisterFilters(qb, 'co', { ...o, from: '2026-11-01', to: '2026-11-28' })],
    ['shift roster', HrService.prototype, (s: any, qb: any, o: any) => s.applyRosterFilters(qb, 'co', '2026-11-28', o)],
    ['leave requests', HrService.prototype, (s: any, qb: any, o: any) => s.applyLeaveQueryFilters(qb, 'co', o)],
  ])('%s list filter applies the caller\'s divisions (and nothing when unrestricted)', (_name, proto, apply) => {
    const service = Object.create(proto);
    const scopedQb = makeQb();
    apply(service, scopedQb, { allowedDivisionIds: [DIV_A] });
    expectScoped(scopedQb);

    const openQb = makeQb();
    apply(service, openQb, { allowedDivisionIds: 'ALL' });
    expectNotScoped(openQb);
  });

  it('HR dashboard: a restricted caller is narrowed even without an explicit division filter', async () => {
    const qb = makeQb();
    const service = Object.create(HrDashboardService.prototype);
    service.employeeRepo = { createQueryBuilder: () => qb };
    expect(await service.getScopedEmployeeIds('co', {})).toBeNull(); // unrestricted: whole company, unchanged
    expect(await service.getScopedEmployeeIds('co', { allowedDivisionIds: [DIV_A] })).toEqual(['emp-a']);
    expectScoped(qb);
  });
});
