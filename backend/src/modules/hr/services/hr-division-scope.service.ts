import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  DivisionAccess,
  assertDivisionInScope,
  isUnrestricted,
  toDivisionList,
} from '../../../common/division-scope.util';

/**
 * HR records belong to a division through their employee:
 *   record.employee_id → hr_employees.department_id → departments.division_id
 *
 * Employees with no department belong to no division, so a division-restricted
 * caller cannot see them (people data is not company-wide master data).
 * Unrestricted callers ('ALL' / unresolved) are never filtered.
 */
export type HrRecordKind = 'employee' | 'shiftRoster' | 'leaveRequest' | 'regularization' | 'overtime' | 'advance';

const RECORD_TABLES: Record<Exclude<HrRecordKind, 'employee'>, string> = {
  shiftRoster: 'hr_shift_roster',
  leaveRequest: 'hr_leave_requests',
  regularization: 'hr_regularizations',
  overtime: 'hr_overtime',
  advance: 'hr_advances',
};

@Injectable()
export class HrDivisionScopeService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** Division access published by DivisionScopeGuard for this request. */
  access(req: any): DivisionAccess | undefined {
    return req?.allowedDivisionIds;
  }

  /** The division of one HR record (via its employee). `found: false` when the record does not exist. */
  async recordDivision(kind: HrRecordKind, id: string): Promise<{ found: boolean; divisionId: string | null }> {
    const sql =
      kind === 'employee'
        ? `SELECT d.division_id AS "divisionId"
             FROM hr_employees e
             LEFT JOIN departments d ON d.id = e.department_id
            WHERE e.id = $1`
        : `SELECT d.division_id AS "divisionId"
             FROM ${RECORD_TABLES[kind]} r
             JOIN hr_employees e ON e.id = r.employee_id
             LEFT JOIN departments d ON d.id = e.department_id
            WHERE r.id = $1`;
    const rows = await this.dataSource.query(sql, [id]);
    if (!rows?.length) return { found: false, divisionId: null };
    return { found: true, divisionId: rows[0].divisionId ?? null };
  }

  /**
   * Refuse a record in another division. A missing record is left to the
   * service, which answers 404 as before.
   */
  async assertRecord(req: any, kind: HrRecordKind, id: string): Promise<void> {
    const access = this.access(req);
    if (isUnrestricted(access)) return;
    const { found, divisionId } = await this.recordDivision(kind, id);
    if (!found) return;
    assertDivisionInScope(divisionId, access, 'You do not have access to this employee\'s division.');
  }

  async assertDepartment(req: any, departmentId: string): Promise<void> {
    const access = this.access(req);
    if (isUnrestricted(access)) return;
    const rows = await this.dataSource.query(`SELECT division_id AS "divisionId" FROM departments WHERE id = $1`, [departmentId]);
    if (!rows?.length) return; // unknown department: the service validates it
    assertDivisionInScope(rows[0].divisionId ?? null, access, 'You do not have access to this department\'s division.');
  }

  /** Checks the employee and/or department a create/update body points at. */
  async assertBody(req: any, body: any): Promise<void> {
    if (isUnrestricted(this.access(req)) || !body || typeof body !== 'object') return;
    const items = Array.isArray(body) ? body : [body];
    for (const item of items) {
      if (typeof item?.employeeId === 'string' && item.employeeId) await this.assertRecord(req, 'employee', item.employeeId);
      if (typeof item?.departmentId === 'string' && item.departmentId) await this.assertDepartment(req, item.departmentId);
    }
  }

  /** Department ids inside the caller's divisions; `null` = unrestricted. */
  async allowedDepartmentIds(req: any): Promise<Set<string> | null> {
    const access = this.access(req);
    if (isUnrestricted(access)) return null;
    const ids = toDivisionList(access);
    if (ids.length === 0) return new Set();
    const rows = await this.dataSource.query(`SELECT id FROM departments WHERE division_id = ANY($1::uuid[])`, [ids]);
    return new Set(rows.map((r: { id: string }) => String(r.id)));
  }

  /** Employee ids (from `ids`) whose department is in the caller's divisions; `null` = unrestricted. */
  async allowedEmployeeIds(req: any, ids: string[]): Promise<Set<string> | null> {
    const access = this.access(req);
    if (isUnrestricted(access)) return null;
    const divisionIds = toDivisionList(access);
    if (divisionIds.length === 0 || ids.length === 0) return new Set();
    const rows = await this.dataSource.query(
      `SELECT e.id FROM hr_employees e JOIN departments d ON d.id = e.department_id
        WHERE e.id = ANY($1::uuid[]) AND d.division_id = ANY($2::uuid[])`,
      [ids, divisionIds],
    );
    return new Set(rows.map((r: { id: string }) => String(r.id)));
  }

  /**
   * Narrow the divisions / sections / departments / employees dropdown lists
   * returned by the *Options endpoints. Employees are checked in the database
   * (not every options payload carries their departmentId).
   */
  async filterOptions<T>(req: any, payload: T): Promise<T> {
    const access = this.access(req);
    if (isUnrestricted(access) || !payload || typeof payload !== 'object') return payload;
    const divisionIds = new Set(toDivisionList(access));
    const inDivision = (id?: string | null) => !!id && divisionIds.has(id);
    const src: any = payload;
    const out: any = { ...src };
    if (Array.isArray(src.divisions)) out.divisions = src.divisions.filter((d: any) => inDivision(d?.id));
    if (Array.isArray(src.sections)) out.sections = src.sections.filter((s: any) => inDivision(s?.divisionId));
    if (Array.isArray(src.departments)) out.departments = src.departments.filter((d: any) => inDivision(d?.divisionId));
    if (Array.isArray(src.employees)) {
      const ids = src.employees.map((e: any) => e?.id).filter((id: unknown): id is string => typeof id === 'string');
      const allowed = (await this.allowedEmployeeIds(req, ids)) ?? new Set<string>();
      out.employees = src.employees.filter((e: any) => typeof e?.id === 'string' && allowed.has(e.id));
    }
    return out;
  }

  /** Narrow a plain employee list (each row has departmentId). */
  async filterEmployeeRows<T extends { departmentId?: string | null }>(req: any, rows: T[]): Promise<T[]> {
    const allowed = await this.allowedDepartmentIds(req);
    if (allowed === null || !Array.isArray(rows)) return rows;
    return rows.filter((r) => !!r?.departmentId && allowed.has(r.departmentId));
  }
}

/**
 * Query-builder filter for HR queries that do not join departments as `d`:
 * keeps rows whose employee's department belongs to the allowed divisions.
 *
 * @param employeeDepartmentColumn e.g. `e.department_id`
 */
export function applyHrDepartmentScope(qb: any, employeeDepartmentColumn: string, access: DivisionAccess | undefined): void {
  if (isUnrestricted(access)) return;
  const ids = toDivisionList(access);
  if (ids.length === 0) {
    qb.andWhere('1 = 0');
    return;
  }
  qb.andWhere(
    `${employeeDepartmentColumn} IN (SELECT hr_scope_d.id FROM departments hr_scope_d WHERE hr_scope_d.division_id IN (:...hrScopeDivisionIds))`,
    { hrScopeDivisionIds: ids },
  );
}

/** Same as {@link applyHrDepartmentScope} for a column holding an employee id. */
export function applyHrEmployeeScope(qb: any, employeeIdColumn: string, access: DivisionAccess | undefined): void {
  if (isUnrestricted(access)) return;
  const ids = toDivisionList(access);
  if (ids.length === 0) {
    qb.andWhere('1 = 0');
    return;
  }
  qb.andWhere(
    `${employeeIdColumn} IN (SELECT hr_scope_e.id FROM hr_employees hr_scope_e JOIN departments hr_scope_d ON hr_scope_d.id = hr_scope_e.department_id WHERE hr_scope_d.division_id IN (:...hrScopeDivisionIds))`,
    { hrScopeDivisionIds: ids },
  );
}
