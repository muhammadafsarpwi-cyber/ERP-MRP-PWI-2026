import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { intersectDivisionAccess, DivisionAccess } from '../../../common/division-scope.util';
import { BarcodeEntityType, BarcodeStatus } from '../../barcode/entities/barcode.entity';
import { JobCardStatus } from '../../maintenance/enums';
import { ComponentChange, MountingSessionRecord, ToolLifecycleStatus } from '../../machine-tooling/entities/component-change.entity';
import { computeChangeCumulativeLife, fetchLiveMachineCounters } from '../../machine-tooling/services/tool-life-calc.helper';
import { DivisionAccessService } from '../../permission/services/division-access.service';
import { PermissionService } from '../../permission/services/permission.service';
import {
  cardDowntimeMinutes, divisionCondition, maintenanceHistory, openBreakdown, openCard,
  partHistory, productionHistory, toolingHistory, toolingSessions,
} from './machine-lifecycle-queries';

export enum MachineHistorySection {
  PRODUCTION = 'production',
  MAINTENANCE = 'maintenance',
  PARTS = 'parts',
  TOOLING = 'tooling',
}

const PERMISSIONS = {
  production: 'manufacturing.production.entries.view',
  maintenance: 'maintenance.job_card.view',
  parts: 'store.issue.view',
  tooling: 'manufacturing.component_change.view',
  cost: 'manufacturing.tool_consumption.report',
} as const;

type HistoryScope = string[] | null; // null is company-wide, [] has no divisions.

export interface MachineHeader {
  id: string;
  machineCode: string;
  machineNumber: string | null;
  systemCode: string;
  machineName: string;
  divisionId: string | null;
  division: string | null;
  section: string | null;
  department: string | null;
  status: string;
  barcode: string;
  currency: string;
}

interface ToolRow extends Pick<ComponentChange,
  'machineId' | 'closedAt' | 'lifecycleStatus' | 'productionCounterAfter' |
  'accumulatedLifeBeforeCurrentSession' | 'productionSincePrevious'> {
  id: string;
  sessions: MountingSessionRecord[] | null;
  expectedLife: number | null;
  installedAt: string | null;
  cost: number | null;
  code: string;
  name: string;
  serial: string;
  slot: string | null;
  run: number | null;
  uom: string | null;
}

@Injectable()
export class MachineLifecycleService {
  constructor(
    private readonly db: DataSource,
    private readonly permissions: PermissionService,
    private readonly divisions: DivisionAccessService,
  ) {}

  private async sectionScope(userId: string, machineScope: DivisionAccess, permission: string): Promise<HistoryScope> {
    if (!await this.permissions.checkUserPermission(userId, permission)) return [];
    const permissionScope = await this.divisions.getPermissionDivisionAccess(userId, permission);
    const access = intersectDivisionAccess(machineScope, permissionScope);
    return access === 'ALL' ? null : access;
  }

  private async header(id: string, companyId: string, access: DivisionAccess): Promise<MachineHeader> {
    const [machine]: MachineHeader[] = await this.db.query(
      `SELECT m.id, m.machine_code AS "machineCode", m.machine_name AS "machineName",
              m.machine_number AS "machineNumber", m.machine_id AS "systemCode",
              m.status, m.division_id AS "divisionId", d.name AS division,
              s.name AS section, dep.name AS department, c.base_currency AS currency,
              COALESCE(b.barcode_value, m.machine_code) AS barcode
         FROM machines m
         JOIN companies c ON c.id = m.company_id
         LEFT JOIN divisions d ON d.id = m.division_id AND d.company_id = m.company_id
         LEFT JOIN sections s ON s.id = m.section_id AND s.company_id = m.company_id
         LEFT JOIN departments dep ON dep.id = m.department_id AND dep.company_id = m.company_id
         LEFT JOIN LATERAL (
           SELECT b.barcode_value FROM barcodes b
           WHERE b.company_id = m.company_id AND b.entity_type = $4 AND b.entity_id = m.id
             AND b.status = $5 AND b.is_active
           ORDER BY b.is_primary DESC, b.created_at DESC, b.id DESC LIMIT 1
         ) b ON TRUE
         WHERE m.company_id = $1 AND m.id = $2 AND m.is_active
           AND ${divisionCondition('m.division_id', 3)}`,
      [companyId, id, access === 'ALL' ? null : access, BarcodeEntityType.MACHINE, BarcodeStatus.ACTIVE],
    );
    if (!machine) throw new NotFoundException('Machine not found.');
    return machine;
  }

  private productionParams(companyId: string, machine: MachineHeader, scope: HistoryScope) {
    const references = [machine.machineCode, machine.machineNumber, machine.systemCode]
      .map((value) => value?.trim().toLowerCase()).filter(Boolean);
    return [companyId, machine.id, scope, references];
  }

  async overview(id: string, companyId: string, userId: string, access: DivisionAccess) {
    const machine = await this.header(id, companyId, access);
    const [productionScope, maintenanceScope, storeScope, toolingScope, costScope] = await Promise.all(
      Object.values(PERMISSIONS).map((permission) => this.sectionScope(userId, access, permission)),
    );
    const production = productionScope?.length !== 0;
    const maintenance = maintenanceScope?.length !== 0;
    const parts = maintenance || storeScope?.length !== 0;
    const tooling = toolingScope === null || (!!machine.divisionId && toolingScope.includes(machine.divisionId));
    const cost = costScope?.length !== 0;

    const [productionTotals, maintenanceTotals, partCount, toolCount] = await Promise.all([
      production ? this.db.query(
        `SELECT COUNT(*)::int AS total,
                CASE WHEN COUNT(DISTINCT pe.uom_id) FILTER (WHERE pe.target_quantity > 0) > 1
                     THEN AVG(100 * pe.actual_quantity / NULLIF(pe.target_quantity, 0))
                       FILTER (WHERE pe.target_quantity > 0)
                     ELSE 100 * SUM(pe.actual_quantity) FILTER (WHERE pe.target_quantity > 0)
                       / NULLIF(SUM(pe.target_quantity) FILTER (WHERE pe.target_quantity > 0), 0)
                END::float8 AS achievement,
                COUNT(DISTINCT pe.uom_id) FILTER (WHERE pe.target_quantity > 0) > 1 AS "mixedUnits"
           ${productionHistory}`,
        this.productionParams(companyId, machine, productionScope),
      ).then(([row]) => row) : null,
      maintenance ? this.db.query(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE ${openCard})::int AS open,
                COUNT(*) FILTER (WHERE jc.current_status IN ('CLOSED', 'APPROVED'))::int AS closed,
                COUNT(*) FILTER (WHERE jc.current_status = $4)::int AS cancelled,
                COALESCE(SUM(${cardDowntimeMinutes}), 0)::float8 / 60 AS "downtimeHours",
                COUNT(*) FILTER (WHERE ${openBreakdown})::int AS "openBreakdowns",
                (ARRAY_AGG(jc.job_card_no ORDER BY jc.requested_at DESC, jc.id DESC)
                  FILTER (WHERE ${openCard}))[1] AS "latestOpenCard"
           ${maintenanceHistory}`,
        [companyId, id, maintenanceScope, JobCardStatus.CANCELLED],
      ).then(([row]) => row) : null,
      parts ? this.count(`${partHistory} SELECT COUNT(*)::int AS total FROM parts`,
        [companyId, id, maintenanceScope, storeScope]) : null,
      tooling ? this.count(`SELECT COUNT(*)::int AS total ${toolingHistory}`, [companyId, id]) : null,
    ]);
    return {
      machine,
      access: { production, maintenance, parts, tooling, cost },
      summary: { production: productionTotals, maintenance: maintenanceTotals, partCount, toolCount },
    };
  }

  async page(
    id: string, companyId: string, userId: string, access: DivisionAccess,
    section: MachineHistorySection, page: number, pageSize: number,
  ) {
    const machine = await this.header(id, companyId, access);
    if (section === MachineHistorySection.PRODUCTION) {
      const scope = await this.sectionScope(userId, access, PERMISSIONS.production);
      this.requireAccess(scope?.length !== 0);
      const parameters = this.productionParams(companyId, machine, scope);
      return this.pageRows(
        `SELECT COUNT(*)::int AS total ${productionHistory}`,
        `WITH history AS (SELECT pe.* ${productionHistory})
         SELECT pe.id, pe.entry_date::text AS date, sh.name AS shift,
                i.item_code AS "itemCode", i.name AS "itemName", u.code AS uom,
                pe.target_quantity::float8 AS target, pe.actual_quantity::float8 AS actual,
                (100 * pe.actual_quantity / NULLIF(pe.target_quantity, 0))::float8 AS achievement,
                pe.scrap_quantity::float8 AS rejection, pe.remarks
           FROM history pe
           LEFT JOIN shifts sh ON sh.id = pe.shift_id AND sh.company_id = pe.company_id
           LEFT JOIN items i ON i.id = pe.item_id AND i.company_id = pe.company_id
           LEFT JOIN uoms u ON u.id = pe.uom_id
         ORDER BY pe.entry_date DESC, pe.id DESC`,
        parameters, [], page, pageSize,
      );
    }
    if (section === MachineHistorySection.MAINTENANCE) {
      const scope = await this.sectionScope(userId, access, PERMISSIONS.maintenance);
      this.requireAccess(scope?.length !== 0);
      return this.pageRows(
        `SELECT COUNT(*)::int AS total ${maintenanceHistory}`,
        `WITH history AS (SELECT jc.* ${maintenanceHistory})
         SELECT jc.id, jc.job_card_no AS "jobCardNo", jc.book_number AS "bookNumber",
                COALESCE(jc.requested_at, jc.created_at) AS "reportedAt",
                jc.complaint AS fault, COALESCE(cat.name, fail.name) AS category,
                jc.maintenance_type AS type, jc.current_status AS status,
                (${cardDowntimeMinutes})::float8 AS "downtimeMinutes",
                COALESCE(tech.names, ARRAY[]::text[]) AS technicians,
                COALESCE(NULLIF(CONCAT_WS(' ', creator.first_name, creator.last_name), ''),
                         NULLIF(CONCAT_WS(' ', reporter.first_name, reporter.last_name), '')) AS creator
           FROM history jc
           LEFT JOIN maintenance_complaint_categories cat ON cat.id = jc.complaint_category_id
             AND (cat.company_id = jc.company_id OR cat.company_id IS NULL)
           LEFT JOIN maintenance_failure_categories fail ON fail.id = jc.failure_category_id
             AND (fail.company_id = jc.company_id OR fail.company_id IS NULL)
           LEFT JOIN erp_users creator ON creator.id = jc.created_by
           LEFT JOIN erp_users reporter ON reporter.id = jc.requested_by
           LEFT JOIN LATERAL (
             SELECT ARRAY_AGG(DISTINCT x.name ORDER BY x.name) FILTER (WHERE x.name IS NOT NULL) AS names
             FROM (
               SELECT COALESCE(NULLIF(CONCAT_WS(' ', eu.first_name, eu.last_name), ''), t.technician_name) AS name
               FROM maintenance_job_card_technicians jt
               LEFT JOIN erp_users eu ON eu.id = jt.technician_user_id
               LEFT JOIN maintenance_technicians t ON t.id = jt.technician_id
               WHERE jt.job_card_id = jc.id AND jt.is_active
             ) x
           ) tech ON TRUE
         ORDER BY COALESCE(jc.requested_at, jc.created_at) DESC, jc.id DESC`,
        [companyId, id, scope], [], page, pageSize,
      );
    }
    if (section === MachineHistorySection.PARTS) {
      const [maintenance, store, cost] = await Promise.all([
        this.sectionScope(userId, access, PERMISSIONS.maintenance),
        this.sectionScope(userId, access, PERMISSIONS.parts),
        this.sectionScope(userId, access, PERMISSIONS.cost),
      ]);
      this.requireAccess(maintenance?.length !== 0 || store?.length !== 0);
      return this.pageRows(
        `${partHistory} SELECT COUNT(*)::int AS total FROM parts`,
        `${partHistory} SELECT id, code, name, event_at AS "issuedAt", reference, source, status,
                quantity::float8, uom,
                CASE WHEN ${divisionCondition('division_id', 5)} THEN total_cost::float8 END AS cost
           FROM parts ORDER BY event_at DESC, source, id DESC`,
        [companyId, id, maintenance, store], [cost], page, pageSize,
      );
    }

    return this.toolingPage(machine, companyId, userId, access, page, pageSize);
  }

  private async toolingPage(machine: MachineHeader, companyId: string, userId: string, access: DivisionAccess, page: number, pageSize: number) {
    const [tooling, cost, production] = await Promise.all([
      this.sectionScope(userId, access, PERMISSIONS.tooling),
      this.sectionScope(userId, access, PERMISSIONS.cost),
      this.sectionScope(userId, access, PERMISSIONS.production),
    ]);
    this.requireAccess(tooling === null || (!!machine.divisionId && tooling.includes(machine.divisionId)));
    const result = await this.pageRows<ToolRow>(
      `SELECT COUNT(*)::int AS total ${toolingHistory}`,
      `WITH history AS (SELECT cc.* ${toolingHistory})
       SELECT cc.id, cc.machine_id AS "machineId", cc.closed_at AS "closedAt", cc.lifecycle_status AS "lifecycleStatus",
              cc.production_counter_after AS "productionCounterAfter",
              cc.accumulated_life_before_current_session AS "accumulatedLifeBeforeCurrentSession",
              cc.production_since_previous AS "productionSincePrevious",
              installed.records AS sessions, mc.expected_life_quantity::float8 AS "expectedLife",
              COALESCE(installed.first_mounted, cc.change_date::text) AS "installedAt",
              CASE WHEN ${divisionCondition('COALESCE(jc.division_id, mi.division_id, $4::uuid)', 3)}
                   THEN cc.unit_cost::float8 END AS cost,
              COALESCE(mc.component_code, cc.new_tool_code) AS code,
              COALESCE(mc.component_name, cc.new_tool_description) AS name,
              cc.new_tool_code AS serial, CASE WHEN cc.machine_id = $2 THEN cc.slot_label END AS slot,
              cc.run_number AS run, u.code AS uom
         FROM history cc
         LEFT JOIN machine_components mc ON mc.id = cc.component_id AND mc.company_id = cc.company_id
         LEFT JOIN uoms u ON u.id = mc.uom_id
         LEFT JOIN maintenance_job_cards jc ON jc.id = cc.job_card_id AND jc.company_id = cc.company_id
         LEFT JOIN material_issues mi ON mi.id = cc.store_issue_id AND mi.company_id = cc.company_id
         ${toolingSessions}
       ORDER BY COALESCE(installed.first_mounted, cc.change_date::text) DESC, cc.id DESC`,
      [companyId, machine.id], [cost, machine.divisionId], page, pageSize,
    );

    // Tool counters are cumulative physical readings. Use a live counter only if
    // its complete underlying production history is visible to this caller.
    const active = result.rows.some((row) =>
      row.machineId === machine.id && !row.closedAt && row.lifecycleStatus === ToolLifecycleStatus.ACTIVE);
    const counters = active ? await this.visibleCounters(companyId, machine.id, production) : new Map<string, number>();
    const rows = result.rows.map((row) => {
      const onMachine = row.machineId === machine.id;
      const installed = onMachine && !row.closedAt && row.lifecycleStatus === ToolLifecycleStatus.ACTIVE;
      const sessions = (row.sessions ?? []).map((session) => ({
        number: session.sessionNo,
        installedAt: session.mountedAt,
        removedAt: session.unmountedAt ?? null,
        usage: installed && !session.unmountedAt && counters.has(machine.id)
          ? Math.max(0, (counters.get(machine.id) ?? 0) - Number(session.startCounter))
          : Number(session.sessionProduction) || 0,
      }));
      const usage = sessions.length
        ? sessions.reduce((sum, session) => sum + session.usage, 0)
        : onMachine && counters.has(machine.id)
          ? computeChangeCumulativeLife(row, counters)
          : onMachine && row.productionSincePrevious != null ? Number(row.productionSincePrevious) : null;
      return {
        id: row.id, code: row.code, name: row.name, serial: row.serial, run: row.run, slot: row.slot,
        installedAt: row.installedAt, expectedLife: row.expectedLife, uom: row.uom, usage, cost: row.cost,
        status: installed ? 'Installed' : onMachine && row.lifecycleStatus === ToolLifecycleStatus.STANDBY ? 'Standby' : 'Removed',
        sessions,
      };
    });
    return { total: result.total, rows };
  }

  private async visibleCounters(companyId: string, id: string, scope: HistoryScope) {
    if (scope?.length === 0) return new Map<string, number>();
    if (scope) {
      const [row]: Array<{ counter: number; restricted: boolean }> = await this.db.query(
        `SELECT COALESCE(SUM(actual_quantity) FILTER (WHERE division_id = ANY($3::uuid[])), 0)::float8 AS counter,
                COALESCE(BOOL_OR(division_id IS NULL OR NOT (division_id = ANY($3::uuid[]))), false) AS restricted
           FROM production_entries
           WHERE company_id = $1 AND machine_id = $2 AND is_active AND deleted_at IS NULL`,
        [companyId, id, scope],
      );
      return row.restricted ? new Map<string, number>() : new Map([[id, row.counter]]);
    }
    const counters = await fetchLiveMachineCounters(this.db.manager, companyId, [id]);
    if (!counters.has(id)) counters.set(id, 0);
    return counters;
  }

  private requireAccess(allowed: boolean) {
    if (!allowed) throw new ForbiddenException('You do not have access to this history.');
  }

  private async count(sql: string, params: unknown[]): Promise<number> {
    const [row] = await this.db.query(sql, params);
    return row.total;
  }

  private async pageRows<T>(
    countSql: string, dataSql: string, params: unknown[], dataParams: unknown[], page: number, pageSize: number,
  ): Promise<{ total: number; rows: T[] }> {
    const index = params.length + dataParams.length;
    const [total, rows] = await Promise.all([
      this.count(countSql, params),
      this.db.query<T[]>(
        dataSql + ' LIMIT $' + (index + 1) + ' OFFSET $' + (index + 2),
        [...params, ...dataParams, pageSize, (page - 1) * pageSize],
      ),
    ]);
    return { total, rows };
  }
}
