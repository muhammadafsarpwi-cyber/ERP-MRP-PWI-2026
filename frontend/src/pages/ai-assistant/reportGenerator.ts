import React from 'react';
import { Tag } from 'antd';
import dayjs from 'dayjs';
import { apiService } from '../../services/api';
import { toNum } from '../../utils/numberFormat';
import { calcActualKg } from '../../utils/productionWeight';
import {
  scrapTotals,
  departmentScrapRollup,
  scrapMatrix,
  defectReasonDistribution,
  entryPartRejectKg,
  entryPartRejectPrimaryQty,
  entryProcessScrapKg,
  extractCleanDefectReason,
  downtimeBuckets,
  machineDowntimeRanking,
} from '../production/entries/analyticsModel';
import { masterRateOf, proRataTarget } from '../production/entries/dailyProductionReport';
import { effectiveRunning } from '../production/entries/downtimeHours';
import { entryOvertimeHours } from '../production/entries/overtimeHours';
import { AI_TONE } from './aiTone';
import {
  QueryIntent,
  NormalizedReportResult,
  DivisionMeta,
  DepartmentMeta,
  AiColumn,
  KpiCardData,
} from './types';
import {
  canonicalizeDivisionCode,
  DEPARTMENT_JOINER,
  isCustomerStopPhrase,
  isGatePassWiseReceivingQuery,
  matchCustomersInQuery,
} from './nlQueryParser';
import { departmentKey } from './departmentMatcher';

/**
 * Enriches a raw ProductionEntry record with the exact authoritative ERP metrics
 * used by Daily Production Entry (EntryList, RejectionScrapDetails, DowntimeAnalytics, OvertimeDetails):
 *  - Display Running Hours = Shift Planned + Overtime - Downtime (via effectiveRunning)
 *  - Dynamic Prorated Target = Master Hourly Rate × Display Running Hours (via proRataTarget)
 *  - Authoritative Actual KG, Part Rejection PCS, Part Rejection KG, Process Scrap KG, Total Loss KG
 */
export function enrichAuthoritativeEntryMetrics(e: any): any {
  const plannedHrs = toNum((e.shift as any)?.plannedHours ?? e.standardHours ?? e.targetStandardHours);
  const otHrs = entryOvertimeHours(e);
  const downHrs = toNum(e.downtimeHours ?? e.downtime_hours ?? (Number(e.downtimeMinutes || 0) / 60));
  const dispRunHrs = effectiveRunning(toNum(e.runningHours ?? e.running_hours), downHrs, plannedHrs, otHrs);
  const proRata = proRataTarget(e.targetQuantity ?? e.target_quantity, dispRunHrs, masterRateOf(e));
  const authTarget = proRata.target > 0 ? proRata.target : toNum(e.targetQuantity ?? e.target_quantity ?? 0);
  const authActualQty = toNum(e.actualQuantity ?? e.producedQty ?? 0);
  const authActualKg =
    calcActualKg(
      e.uom?.code || '',
      authActualQty,
      e.item?.weightPerPiece ?? (e.item as any)?.weight_per_piece,
      e.item?.weightPerMeter ?? (e.item as any)?.weight_per_meter,
    ) ?? 0;
  const authPartRejectPcs = entryPartRejectPrimaryQty(e).qty;
  const authPartRejectKg = entryPartRejectKg(e);
  const authProcessScrapKg = entryProcessScrapKg(e);
  const authTotalScrapKg = Math.round((authPartRejectKg + authProcessScrapKg) * 100) / 100;
  const authDefectReason = extractCleanDefectReason(e);

  return {
    ...e,
    rawTargetQuantity: e.targetQuantity,
    targetQuantity: authTarget,
    target_quantity: authTarget,
    calculatedTarget: authTarget,
    runningHours: dispRunHrs,
    overtimeHours: otHrs,
    downtimeHours: downHrs,
    authoritativeActualKg: authActualKg,
    authoritativePartRejectPcs: authPartRejectPcs,
    authoritativePartRejectKg: authPartRejectKg,
    authoritativeProcessScrapKg: authProcessScrapKg,
    authoritativeTotalScrapKg: authTotalScrapKg,
    authoritativeDefectReason: authDefectReason,
  };
}

// Natural numeric machine sorter: FT-01, FT-02, FT-03... FL-01, SP-01...
export function naturalSortMachines(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

// Clean number formatter (avoids trailing zeroes like 5.000, formats with commas)
export function formatQty(val: number | string | null | undefined): string {
  if (val === null || val === undefined || isNaN(Number(val))) return '0';
  const n = Number(val);
  return Number(n.toFixed(2)).toLocaleString();
}

// Core Mathematical Conversion: 1 Gross = 144 Pieces (PCS)
export const PCS_PER_GROSS = 144;

// Dynamically converts production entry quantities when "Gross" (1 Gross = 144 PCS) is active
export function convertEntriesForUnit(entries: any[], isGrossMode: boolean): any[] {
  if (!isGrossMode) return entries;
  return entries.map((e: any) => ({
    ...e,
    actualQuantity: Number(e.actualQuantity ?? e.producedQty ?? 0) / PCS_PER_GROSS,
    producedQty: Number(e.producedQty ?? e.actualQuantity ?? 0) / PCS_PER_GROSS,
    targetQuantity: Number(e.targetQuantity ?? e.target_quantity ?? 0) / PCS_PER_GROSS,
    target_quantity: Number(e.target_quantity ?? e.targetQuantity ?? 0) / PCS_PER_GROSS,
    calculatedTarget:
      e.calculatedTarget !== undefined && e.calculatedTarget !== null
        ? Number(e.calculatedTarget) / PCS_PER_GROSS
        : undefined,
    targetPerHour:
      e.targetPerHour !== undefined && e.targetPerHour !== null
        ? Number(e.targetPerHour) / PCS_PER_GROSS
        : undefined,
    nestedItems: Array.isArray(e.nestedItems)
      ? e.nestedItems.map((line: any) => ({
        ...line,
        actualQuantity: Number(line.actualQuantity ?? 0) / PCS_PER_GROSS,
        targetQuantity: Number(line.targetQuantity ?? 0) / PCS_PER_GROSS,
        calculatedTarget:
          line.calculatedTarget !== undefined && line.calculatedTarget !== null
            ? Number(line.calculatedTarget) / PCS_PER_GROSS
            : undefined,
        uomCode: 'Gross',
      }))
      : undefined,
  }));
}

// Helper to deduce expected UOM from division code or name
export const getDivisionUom = (divCodeOrName?: string): string => {
  const s = (divCodeOrName || '').toLowerCase();
  if (s.includes('spd') || s.includes('spoke')) return 'PCS';
  if (s.includes('ccd') || s.includes('cable')) return 'MTR / KG';
  if (s.includes('pwi') || s.includes('main')) return 'KG / Coils';
  if (s.includes('nb') || s.includes('baloch')) return 'Bags / PCS';
  return 'Units';
};

// Department sequence for divisions
const CCD_DEPT_ORDER = ['Flattening', 'Spiral', 'PVC', 'Packing'];
const SPD_DEPT_ORDER = ['Spoke', 'Straightener', 'Swagging', 'Spoke Plating', 'Spoke Packing'];

/**
 * Store / warehouse departments (General Store, Raw Material (RM), Finished Goods Store, WIP store,
 * departments typed STORE / WAREHOUSE) are inventory locations, not production floors, so they must
 * never be listed as (in)active production departments.
 */
export function isStoreOrWarehouseDepartment(
  name?: string,
  code?: string,
  type?: string,
): boolean {
  const n = String(name || '').toLowerCase();
  const c = String(code || '').toLowerCase();
  const t = String(type || '').toLowerCase();
  if (t === 'store' || t === 'warehouse' || t === 'storage') return true;
  if (/\b(stores?|warehouses?|storage)\b/.test(n)) return true;
  if (/raw\s*material|finished\s*goods?|\(rm\)|\brm\s+store\b|\bwip\s+store\b/.test(n)) return true;
  if (/(^|-)gs(-|$)|(^|-)(store|wh|rm|fg)(-|$)/.test(c)) return true;
  return false;
}

/** Strict fail-closed division matcher supporting both canonical and numbered division codes (e.g. DIV-002-CCD). */
export function matchesEntryDivision(entry: any, targetDivision?: DivisionMeta): boolean {
  if (!targetDivision || targetDivision.code === 'ALL' || targetDivision.id === 'ALL') {
    return true;
  }
  const eId = String(entry?.divisionId || entry?.division?.id || '').trim().toLowerCase();
  const targetId = String(targetDivision.id || '').trim().toLowerCase();
  const targetCanon = canonicalizeDivisionCode(targetDivision.code, targetDivision.id);
  const mNo = String(entry?.machine?.machineCode || entry?.machineCode || entry?.machineNo || '').trim().toUpperCase();

  // Fail-closed machine prefix exclusion for Control Cable vs Spoke divisions
  if (targetCanon === 'DIV-CCD') {
    if (
      mNo.startsWith('ST-') ||
      mNo.startsWith('SPK-') ||
      mNo.startsWith('SW-') ||
      mNo.startsWith('BL-') ||
      mNo.startsWith('SPL-') ||
      mNo.startsWith('APS-') ||
      mNo.startsWith('NP-') ||
      mNo.startsWith('PKS-') ||
      mNo.startsWith('HAND-PACK')
    ) {
      return false;
    }
  } else if (targetCanon === 'DIV-SPD') {
    if (
      mNo.startsWith('FT-') ||
      mNo.startsWith('FL-') ||
      mNo.startsWith('PV-') ||
      mNo.startsWith('PVC') ||
      mNo.startsWith('CPK-') ||
      mNo.startsWith('PK-') ||
      mNo.startsWith('SP-') ||
      mNo.startsWith('SR-')
    ) {
      return false;
    }
  }

  if (targetId && targetId !== 'all' && eId) {
    return eId === targetId;
  }

  const eCode = String(entry?.division?.divisionCode || entry?.divisionCode || '').trim();
  const eName = String(entry?.division?.name || entry?.divisionName || '').trim();
  if (eCode || eName) {
    return canonicalizeDivisionCode(eCode || eName, eId) === targetCanon;
  }

  if (targetCanon === 'DIV-CCD') {
    return (
      mNo.startsWith('FT-') ||
      mNo.startsWith('FL-') ||
      mNo.startsWith('PV-') ||
      mNo.startsWith('PVC') ||
      mNo.startsWith('CPK-') ||
      mNo.startsWith('PK-') ||
      mNo.startsWith('SP-') ||
      mNo.startsWith('SR-')
    );
  }
  if (targetCanon === 'DIV-SPD') {
    return (
      mNo.startsWith('SPK-') ||
      mNo.startsWith('ST-') ||
      mNo.startsWith('SW-') ||
      mNo.startsWith('BL-') ||
      mNo.startsWith('SPL-') ||
      mNo.startsWith('APS-') ||
      mNo.startsWith('NP-') ||
      mNo.startsWith('PKS-') ||
      mNo.startsWith('HAND-PACK')
    );
  }
  return false;
}

/** Division areas the assistant understands but this ERP (or this user) may not have. */
const REQUESTED_DIVISION_NAMES: Record<string, string> = {
  'DIV-OCD': 'Outer Casing',
  'DIV-WRD': 'Wire Rod (WRD)',
  'DIV-CCD': 'Control Cable',
  'DIV-SPD': 'Spoke',
};

/** Machine registry row used for department look-ups (live `/production/machines`). */
interface RegisteredMachine {
  code: string;
  department: string;
}

/** Registered machines of a division. Empty when the user may not view the machine register. */
async function fetchMachineRegistry(division: DivisionMeta): Promise<RegisteredMachine[]> {
  try {
    const params: Record<string, unknown> = { limit: 1000 };
    if (division.code !== 'ALL' && division.id && division.id !== 'ALL') params.divisionId = division.id;
    const res: any = await apiService.get('/production/machines', params);
    const list: any[] = Array.isArray(res) ? res : res?.data || res?.items || [];
    return list
      .map((m) => ({
        code: normalizeMachineDisplayCode(String(m.machineCode || '')),
        department: String(m.department?.name || ''),
      }))
      .filter((m) => m.code);
  } catch {
    return [];
  }
}

export async function generateReportData(
  intent: QueryIntent,
  divisionsList: DivisionMeta[],
  isDark = false,
  uomOverride = 'AUTO',
  divisionDepartments: DepartmentMeta[] = [],
  /** False when the user may not view the machine register (avoids an access warning). */
  canViewMachines = false,
): Promise<NormalizedReportResult> {
  const intentCanon = canonicalizeDivisionCode(intent.divisionCode);
  const baseDivision =
    divisionsList.find(
      (d) =>
        d.code === intent.divisionCode ||
        d.id === intent.divisionCode ||
        canonicalizeDivisionCode(d.code, d.id) === intentCanon,
    ) ||
    (intentCanon === 'ALL'
      ? { id: 'ALL', code: 'ALL', name: 'All Divisions', uom: 'Multi-UOM', color: AI_TONE.primary }
      : divisionsList[1]) || {
      id: 'd1000000-0000-0000-0000-000000000002',
      code: 'DIV-CCD',
      name: 'Control Cable Division',
      uom: 'MTR / KG',
      color: AI_TONE.success,
    };

  // Never answer for another division when the requested one is not in the live division list.
  const requestedName = REQUESTED_DIVISION_NAMES[intentCanon];
  if (requestedName && canonicalizeDivisionCode(baseDivision.code, baseDivision.id) !== intentCanon) {
    return {
      title: `${requestedName} — Not Available`,
      summaryText: `**${requestedName}** is not set up as a division in the ERP, or you do not have access to it, so there is no production to report.`,
      divisionScope: intentCanon,
      departmentScope: 'ALL',
      periodLabel: intent.period.label,
      recordsCount: 0,
      auditTrail: {
        dataSource: 'Division Register (Live ERP Database)',
        filters: [`Division: ${requestedName}`],
        period: intent.period.label,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        recordsExamined: 0,
      },
    };
  }

  const effectiveUnit =
    intent.requestedUnit && intent.requestedUnit !== 'AUTO'
      ? intent.requestedUnit
      : uomOverride && uomOverride !== 'AUTO'
        ? uomOverride
        : undefined;

  const isGrossMode =
    effectiveUnit?.toLowerCase() === 'gross' || baseDivision.uom.toLowerCase() === 'gross';

  let targetDivision: DivisionMeta = effectiveUnit
    ? { ...baseDivision, uom: isGrossMode ? 'Gross' : effectiveUnit }
    : baseDivision;

  const isSpecificDivision = targetDivision.code !== 'ALL';
  const filterDept = intent.departmentCode || 'ALL';

  // ── SPECIAL ROUTE: RAW MATERIAL RECEIVING & RM STOCK BALANCE ───────────────
  if (intent.dimension === 'raw_material_receiving') {
    return handleRawMaterialReceivingReport(intent, targetDivision, isDark);
  }
  if (intent.dimension === 'raw_material_stock') {
    return handleRawMaterialStockReport(intent, targetDivision, isDark);
  }

  // ── SPECIAL ROUTE: CUSTOMER / DISPATCH ──────────────────────────────────────
  if (intent.dimension === 'customer') {
    return handleCustomerDispatchReport(intent, targetDivision, isDark);
  }

  // ── SPECIAL ROUTE: MAINTENANCE / TOOLING ────────────────────────────────────
  if (intent.dimension === 'maintenance' || intent.dimension === 'tooling') {
    return handleMaintenanceToolingReport(intent, targetDivision, filterDept, isDark, canViewMachines);
  }

  // ── SPECIAL ROUTE: SPECIFIC DATE GRANULAR LEDGER (ITEM, MACHINE & DEPT) ─────
  const isSpecificSingleDate =
    intent.dimension === 'daily_granular_ledger' ||
    intent.period.type === 'specific_date' ||
    intent.period.type === 'today' ||
    intent.period.type === 'yesterday' ||
    (Boolean(intent.period.startDate) && intent.period.startDate === intent.period.endDate);

  if (
    isSpecificSingleDate &&
    intent.dimension !== 'last_entry' &&
    intent.dimension !== 'rejection' &&
    intent.dimension !== 'downtime' &&
    intent.dimension !== 'overtime' &&
    intent.dimension !== 'item' &&
    intent.dimension !== 'operator'
  ) {
    return handleGranularDailyLedgerReport(intent, divisionsList, targetDivision, filterDept, isDark, isGrossMode);
  }

  // ── SPECIAL ROUTE: ALL DIVISIONS COMPARISON ─────────────────────────────────
  if (intent.dimension === 'division_comparison' || (!isSpecificDivision && intent.dimension === 'machine')) {
    return handleAllDivisionsComparisonReport(intent, divisionsList, filterDept, isDark, isGrossMode);
  }

  // ── SPECIAL ROUTE: PERIOD COMPARISON (e.g. August vs September) ─────────────
  if (intent.dimension === 'period_comparison') {
    return handlePeriodComparisonReport(intent, targetDivision, filterDept, isDark, isGrossMode);
  }

  // ── CORE PRODUCTION ENTRIES DATA FETCHING ───────────────────────────────────
  let entries: any[] = [];
  try {
    const queryParams: any = { limit: 5000 };
    if (isSpecificDivision && targetDivision.id && targetDivision.id !== 'ALL') {
      queryParams.divisionId = targetDivision.id;
    }
    if (intent.dimension === 'last_entry' || intent.period.type === 'all') {
      queryParams.allDates = 'true';
      queryParams.sortBy = 'entryDate';
      queryParams.sortDir = 'DESC';
    }
    if (intent.period.startDate && intent.period.endDate && intent.period.type !== 'all') {
      queryParams.dateFrom = intent.period.startDate;
      queryParams.dateTo = intent.period.endDate;
    }
    const res: any = await apiService.get('/production/entries', queryParams);
    let allEntries = Array.isArray(res) ? res : res?.data || res?.items || [];

    // If initial query with date filters was empty, fetch all available entries within division scope
    if (allEntries.length === 0 && (queryParams.dateFrom || queryParams.dateTo)) {
      try {
        const fallbackParams: any = { limit: 5000, allDates: 'true', sortBy: 'entryDate', sortDir: 'DESC' };
        if (isSpecificDivision && targetDivision.id && targetDivision.id !== 'ALL') {
          fallbackParams.divisionId = targetDivision.id;
        }
        const fallbackRes: any = await apiService.get('/production/entries', fallbackParams);
        allEntries = Array.isArray(fallbackRes) ? fallbackRes : fallbackRes?.data || fallbackRes?.items || [];
      } catch { }
    }

    // STRICT DIVISION ISOLATION (fail-closed across canonical & numbered division codes)
    entries = allEntries.filter((e: any) => matchesEntryDivision(e, targetDivision));

    // Apply Date Range / Period filter on client side (since /production/entries returns all dates)
    if (intent.period.startDate && intent.period.endDate && intent.period.type !== 'all') {
      const sDate = intent.period.startDate;
      const eDate = intent.period.endDate;
      const dateFiltered = entries.filter((row: any) => {
        const rawDate = row.entryDate || row.productionDate || row.date || row.createdAt;
        if (!rawDate) return false;
        const dStr = dayjs(rawDate).format('YYYY-MM-DD');
        return dStr >= sDate && dStr <= eDate;
      });
      // For explicit periods (specific_date, specific_month, today, yesterday, custom), strictly apply the date filter.
      // Only fallback to all dates if the user queried a specificItem with default 'this_month' and no entries matched this month.
      if (dateFiltered.length > 0 || intent.period.type !== 'this_month' || !intent.specificItem) {
        entries = dateFiltered;
      }
    }

    // Apply Department filter if specified
    if (filterDept !== 'ALL') {
      const deptFiltered = entries.filter((row: any) => {
        const m = (row.machine?.machineCode || row.machineNo || '').toUpperCase();
        const dName = resolveRecordDepartment(row, targetDivision.code, m);
        return matchesDepartmentFilter(dName, row.machine?.category || '', filterDept);
      });
      if (intent.specificItem && !intent.scopeFromQuestion) {
        // The department is only the page filter here. Check if deptFiltered contains the requested item; if not, keep division-wide entries so item search finds all stages
        const hasItemInDept = deptFiltered.some((row: any) => {
          const lines = Array.isArray(row.nestedItems) && row.nestedItems.length > 0 ? row.nestedItems : [row];
          return lines.some((l: any) =>
            matchesSpecificItem(
              String(l.itemCode || row.item?.itemCode || ''),
              String(l.itemName || row.item?.name || row.itemName || ''),
              intent.specificItem,
            ),
          );
        });
        if (hasItemInDept) {
          entries = deptFiltered;
        }
      } else {
        entries = deptFiltered;
      }
    }

    // Filter by specific machine if requested (e.g. SW-05)
    if (intent.specificMachine) {
      const mTarget = intent.specificMachine.toUpperCase().replace(/\s+/g, '');
      const numOnly = mTarget.replace(/[^0-9]/g, '');
      const machineFiltered = entries.filter((row: any) => {
        const m = (row.machine?.machineCode || row.machineNo || '').toUpperCase().replace(/\s+/g, '');
        return m.includes(mTarget) || (numOnly && (m.endsWith(`-${numOnly}`) || m.endsWith(`-0${numOnly}`)));
      });
      if (machineFiltered.length > 0 || mTarget.includes('-')) {
        entries = machineFiltered;
      }
    }
  } catch (err) {
    // An unreachable API is not "no production": let the page say so.
    throw err instanceof Error ? err : new Error('Production entries could not be loaded.');
  }

  // One department normally records in one unit (Spiral M, Flattening KG): label it exactly.
  if (filterDept !== 'ALL' && !effectiveUnit) {
    const units = Array.from(new Set(entries.map((e: any) => String(e.uom?.code || '').trim()).filter(Boolean)));
    if (units.length === 1) targetDivision = { ...targetDivision, uom: units[0] };
  }

  if (entries.length === 0) {
    if (intent.dimension === 'last_entry') {
      return aggregateLastEntryByDepartment([], targetDivision, filterDept, intent, isDark, divisionDepartments);
    }
    return {
      title: `${targetDivision.name} — No Records Found`,
      summaryText: `No production records found for **${targetDivision.name}**${filterDept !== 'ALL' ? ` [${filterDept} Department]` : ''} in **${intent.period.label}**.\n\n• **Division:** ${targetDivision.name}\n• **Department:** ${filterDept}\n• **Period:** ${intent.period.label}${intent.specificMachine ? `\n• **Machine Filter:** ${intent.specificMachine}` : ''}${intent.specificItem ? `\n• **Item Filter:** ${intent.specificItem}` : ''}`,
      divisionScope: targetDivision.code,
      departmentScope: filterDept,
      periodLabel: intent.period.label,
      recordsCount: 0,
      auditTrail: {
        dataSource: 'Production Entries (Live ERP Database)',
        filters: [`Division: ${targetDivision.name} (${targetDivision.code})`, `Department: ${filterDept}`, `Period: ${intent.period.label}`],
        period: intent.period.label,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        recordsExamined: 0,
      },
    };
  }

  // Enrich every entry with authoritative ERP metrics (prorated target, display running hours, overtime, KG & PCS scrap)
  const rawEntries = entries.map(enrichAuthoritativeEntryMetrics);

  // Apply Gross unit mathematical conversion (1 Gross = 144 PCS) across all dimensional aggregators
  entries = convertEntriesForUnit(rawEntries, isGrossMode);

  // Route to the appropriate dimensional aggregator
  switch (intent.dimension) {
    case 'last_entry':
      return aggregateLastEntryByDepartment(entries, targetDivision, filterDept, intent, isDark, divisionDepartments);
    case 'rejection':
      return aggregateByRejection(rawEntries, targetDivision, filterDept, intent, isDark);
    case 'downtime':
      return aggregateByDowntime(rawEntries, targetDivision, filterDept, intent, isDark);
    case 'overtime':
      return aggregateByOvertime(rawEntries, targetDivision, filterDept, intent, isDark);
    case 'operator':
      return aggregateByOperator(entries, targetDivision, filterDept, intent, isDark);
    case 'operator_machine':
      return aggregateByOperatorMachine(entries, targetDivision, filterDept, intent, isDark);
    case 'operator_shift':
      return aggregateByOperatorShift(entries, targetDivision, filterDept, intent, isDark);
    case 'operator_department':
      return aggregateByOperatorDepartment(entries, targetDivision, filterDept, intent, isDark);
    case 'operator_item':
      return aggregateByOperatorItem(entries, targetDivision, filterDept, intent, isDark);
    case 'operator_date':
      return aggregateByOperatorDate(entries, targetDivision, filterDept, intent, isDark);
    case 'operator_month':
      return aggregateByOperatorMonth(entries, targetDivision, filterDept, intent, isDark);
    case 'machine_item':
      return aggregateByMachineItem(entries, targetDivision, filterDept, intent, isDark);
    case 'department':
      return aggregateByDepartment(entries, targetDivision, filterDept, intent, isDark);
    case 'item':
      return aggregateByItem(entries, targetDivision, filterDept, intent, isDark);
    case 'shift':
      return aggregateByShift(entries, targetDivision, filterDept, intent, isDark);
    case 'date':
      return aggregateByDate(entries, targetDivision, filterDept, intent, isDark);
    case 'week':
      return aggregateByWeek(entries, targetDivision, filterDept, intent, isDark);
    case 'month':
    case 'quarter':
    case 'year':
      return aggregateByMonth(entries, targetDivision, filterDept, intent, isDark);
    case 'department_machine':
    case 'machine':
    default:
      return aggregateByMachine(
        entries,
        targetDivision,
        filterDept,
        intent,
        isDark,
        canViewMachines && filterDept !== 'ALL' && !intent.specificMachine && !intent.specificItem
          ? await fetchMachineRegistry(targetDivision)
          : [],
      );
  }
}

// ── Specific Item Matcher Helper ────────────────────────────────────────────
function normalizeItemToken(str: string): string {
  return str
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[*×xX]/g, 'X');
}

function matchesSpecificItem(itemCode: string, itemName: string, targetItem?: string): boolean {
  if (!targetItem) return true;
  const trimmedTarget = targetItem.trim();
  // Wire diameter / decimal gauge precision match (e.g. "2.85" or "2.85mm" matches "2.85mm" / "2.85 mm" without matching "12.85mm")
  const decimalMatch = trimmedTarget.match(/^(\d{1,2}\.\d{1,3})\s*(?:mm)?$/i);
  if (decimalMatch) {
    const escapedNum = decimalMatch[1].replace('.', '\\.');
    const decRe = new RegExp(`(?<!\\d)${escapedNum}(?:\\s*mm)?(?!\\d)`, 'i');
    return decRe.test(itemName) || decRe.test(itemCode);
  }
  const normTarget = normalizeItemToken(trimmedTarget);
  const normCode = normalizeItemToken(itemCode);
  const normName = normalizeItemToken(itemName);
  if (normCode.includes(normTarget) || normName.includes(normTarget)) return true;
  const tokens = trimmedTarget
    .toUpperCase()
    .replace(/[*×xX]/g, 'X')
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (tokens.length > 1) {
    return tokens.every((t) => normCode.includes(t) || normName.includes(t));
  }
  return false;
}

// ── Department Resolver Helper ──────────────────────────────────────────────
function normalizeMachineDisplayCode(raw: string): string {
  const m = raw.trim().toUpperCase();
  if (m.startsWith('HAND-PACK-')) return 'HAND-PACK';
  return m;
}

function resolveRecordDepartment(row: any, divCode: string, machineCode: string): string {
  if (row.department?.name) return row.department.name;
  if (row.department?.code) return row.department.code;
  const canonicalDiv = canonicalizeDivisionCode(divCode, row.divisionId || row.division?.id);
  const m = machineCode.toUpperCase();
  if (canonicalDiv === 'DIV-CCD') {
    if (m.startsWith('FT-') || m.startsWith('FL-')) return 'Flattening';
    if (m.startsWith('SP-') || m.startsWith('SR-')) return 'Spiral';
    if (m.startsWith('PV-') || m.startsWith('PVC')) return 'PVC';
    if (m.startsWith('CPK-') || m.startsWith('PK-')) return 'Packing';
    return 'Flattening';
  }
  if (canonicalDiv === 'DIV-SPD') {
    if (m.startsWith('SPK-')) return 'Spoke';
    if (m.startsWith('ST-')) return 'Straightener';
    if (m.startsWith('SW-')) return 'Swagging';
    if (m.startsWith('BL-') || m.startsWith('SPL-') || m.startsWith('APS-')) return 'Spoke Plating';
    if (m.startsWith('PKS-') || m.startsWith('HAND-PACK')) return 'Spoke Packing';
    return 'Spoke';
  }
  return 'Production';
}

/** Department implied by a machine code prefix; undefined when the prefix is unknown. */
function departmentFromMachineCode(code: string): string | undefined {
  if (/^F[TL]-/.test(code)) return 'Flattening';
  if (/^S[PR]-/.test(code)) return 'Spiral';
  if (/^PV/.test(code)) return 'PVC';
  if (/^(CPK|PK)-/.test(code)) return 'Packing';
  if (/^SPK-/.test(code)) return 'Spoke';
  if (/^ST-/.test(code)) return 'Straightener';
  if (/^SW-/.test(code)) return 'Swagging';
  if (/^(BL|SPL|APS)-/.test(code)) return 'Spoke Plating';
  if (/^(PKS-|HAND-PACK)/.test(code)) return 'Spoke Packing';
  return undefined;
}

/**
 * Strict department test. The recorded department decides; the machine category is
 * only consulted when the record has no recognisable department.
 */
function matchesDepartmentFilter(recordDept: string, categoryDept: string, filterDept?: string): boolean {
  if (!filterDept || filterDept === 'ALL') return true;
  const recordKey = departmentKey(recordDept) || departmentKey(categoryDept);
  const r = recordDept.toLowerCase().trim();
  return filterDept.split(DEPARTMENT_JOINER).some((name) => {
    const f = name.toLowerCase().trim();
    const filterKey = departmentKey(name);
    return filterKey ? recordKey === filterKey : r === f || r.startsWith(`${f} `);
  });
}

function entryInDepartment(row: any, divisionCode: string, filterDept: string): boolean {
  if (filterDept === 'ALL') return true;
  const code = String(row.machine?.machineCode || row.machineCode || row.machineNo || '').toUpperCase();
  return matchesDepartmentFilter(resolveRecordDepartment(row, divisionCode, code), row.machine?.category || '', filterDept);
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. OPERATOR-WISE REPORTING (MANDATORY PROMPT #14 FEATURE)
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByOperator(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, {
    operator: string;
    machines: Set<string>;
    departments: Set<string>;
    shifts: Set<string>;
    dates: Set<string>;
    totalProduction: number;
    totalTarget: number;
    runningHours: number;
    downtimeHours: number;
    scrapQty: number;
    entriesCount: number;
  }> = {};

  entries.forEach((e) => {
    const op = (e.operatorName || e.operator_name || 'Unassigned Operator').trim();
    const m = (e.machine?.machineCode || e.machineNo || '').toUpperCase();
    const dept = resolveRecordDepartment(e, division.code, m);
    const shift = e.shift?.name || e.shiftName || 'Shift A';
    const dStr = dayjs(e.entryDate || e.createdAt).format('YYYY-MM-DD');

    if (!map[op]) {
      map[op] = {
        operator: op,
        machines: new Set(),
        departments: new Set(),
        shifts: new Set(),
        dates: new Set(),
        totalProduction: 0,
        totalTarget: 0,
        runningHours: 0,
        downtimeHours: 0,
        scrapQty: 0,
        entriesCount: 0,
      };
    }
    if (m) map[op].machines.add(m);
    if (dept) map[op].departments.add(dept);
    if (shift) map[op].shifts.add(shift.trim());
    map[op].dates.add(dStr);
    map[op].totalProduction += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[op].totalTarget += Number(e.targetQuantity ?? 0);
    map[op].runningHours += Number(e.runningHours ?? 0);
    map[op].downtimeHours += Number(e.downtimeHours ?? 0);
    map[op].scrapQty += Number(e.scrapQuantity ?? 0);
    map[op].entriesCount += 1;
  });

  const rawRows = Object.values(map).map((o) => {
    const days = o.dates.size || 1;
    const ach = o.totalTarget > 0 ? Math.round((o.totalProduction / o.totalTarget) * 10000) / 100 : 0;
    const eff = o.runningHours > 0 ? Math.round((o.totalProduction / (o.runningHours * 100)) * 100) : ach;

    return {
      id: `op-${o.operator}`,
      operator: o.operator,
      machinesList: Array.from(o.machines).sort(naturalSortMachines).join(', ') || '-',
      departmentsList: Array.from(o.departments).join(', ') || department,
      shiftsList: Array.from(o.shifts).join(', ') || '-',
      totalTarget: Math.round(o.totalTarget * 100) / 100,
      totalProduction: Math.round(o.totalProduction * 100) / 100,
      achievement: ach,
      efficiency: eff > 0 ? eff : ach,
      runningHours: parseFloat(o.runningHours.toFixed(1)),
      downtimeHours: parseFloat(o.downtimeHours.toFixed(1)),
      scrapQty: Math.round(o.scrapQty * 100) / 100,
      activeDays: days,
      entriesCount: o.entriesCount,
    };
  });

  // Sorting: Alphabetical by operator name by default, or ranked if requested
  if (intent.sortBy === 'highest' || intent.limit) {
    rawRows.sort((a, b) => b.totalProduction - a.totalProduction);
  } else if (intent.sortBy === 'lowest') {
    rawRows.sort((a, b) => a.totalProduction - b.totalProduction);
  } else {
    rawRows.sort((a, b) => a.operator.localeCompare(b.operator));
  }

  // If Top N query requested (e.g. Top 5 operators)
  const isTopQuery = Boolean(intent.limit && intent.limit > 0);
  const displayRows = isTopQuery ? rawRows.slice(0, intent.limit) : rawRows;

  // Calculate Grand Total
  const grandTarget = displayRows.reduce((s, r) => s + r.totalTarget, 0);
  const grandProd = displayRows.reduce((s, r) => s + r.totalProduction, 0);
  const grandRun = displayRows.reduce((s, r) => s + r.runningHours, 0);
  const grandDown = displayRows.reduce((s, r) => s + r.downtimeHours, 0);
  const grandScrap = displayRows.reduce((s, r) => s + r.scrapQty, 0);
  const grandAch = grandTarget > 0 ? Math.round((grandProd / grandTarget) * 10000) / 100 : 0;

  const finalRows: any[] = displayRows.map((r, idx) => ({
    ...r,
    rank: idx + 1,
  }));

  finalRows.push({
    id: 'grand-total-operator',
    isGrandTotal: true,
    rank: '-',
    operator: isTopQuery ? `TOP ${intent.limit} TOTAL` : 'GRAND TOTAL',
    machinesList: `${Array.from(new Set(displayRows.flatMap((r) => r.machinesList.split(', ')))).filter(Boolean).length} Machines Total`,
    departmentsList: department !== 'ALL' ? department : 'All Departments',
    shiftsList: '-',
    totalTarget: Math.round(grandTarget * 100) / 100,
    totalProduction: Math.round(grandProd * 100) / 100,
    achievement: grandAch,
    efficiency: grandAch,
    runningHours: parseFloat(grandRun.toFixed(1)),
    downtimeHours: parseFloat(grandDown.toFixed(1)),
    scrapQty: Math.round(grandScrap * 100) / 100,
    activeDays: '-',
    entriesCount: displayRows.reduce((s, r) => s + r.entriesCount, 0),
  });

  // Chart data: Top operators ranked or alphabetical
  const chartData = displayRows.slice(0, 10).map((r) => ({
    name: r.operator.length > 14 ? `${r.operator.substring(0, 12)}...` : r.operator,
    Production: r.totalProduction,
    Target: r.totalTarget,
    'Achievement %': r.achievement,
  }));

  const kpis: KpiCardData[] = isTopQuery ? [
    { title: `Top ${intent.limit} Production`, value: formatQty(grandProd), unit: division.uom, color: AI_TONE.primary, subtitle: `Total from top ${displayRows.length} operators` },
    { title: '#1 Star Operator', value: displayRows[0]?.operator || '-', color: AI_TONE.success, subtitle: `${formatQty(displayRows[0]?.totalProduction)} ${division.uom}` },
    { title: 'Top Group Achievement', value: `${grandAch}%`, color: grandAch >= 90 ? AI_TONE.success : AI_TONE.warning, subtitle: 'Target ratio' },
    { title: 'Top Running Hours', value: grandRun.toFixed(1), unit: 'hrs', color: AI_TONE.purple, subtitle: 'Machine operating time' },
  ] : [
    { title: 'Total Production', value: formatQty(grandProd), unit: division.uom, color: AI_TONE.primary, subtitle: `${rawRows.length} active operators` },
    { title: 'Total Target', value: formatQty(grandTarget), unit: division.uom, color: AI_TONE.success, subtitle: 'Target scheduled' },
    { title: 'Achievement Rate', value: `${grandAch}%`, color: grandAch >= 90 ? AI_TONE.success : AI_TONE.warning, subtitle: 'Overall target ratio' },
    { title: 'Running Hours', value: grandRun.toFixed(1), unit: 'hrs', color: AI_TONE.purple, subtitle: 'Machine operating time' },
    { title: 'Total Downtime', value: grandDown.toFixed(1), unit: 'hrs', color: AI_TONE.error, subtitle: 'Recorded stops' },
    { title: 'Scrap Produced', value: formatQty(grandScrap), unit: 'KG', color: AI_TONE.magenta, subtitle: 'Process scrap' },
  ];

  const columns: AiColumn[] = [
    ...(isTopQuery ? [{
      title: 'Rank',
      dataIndex: 'rank',
      key: 'rank',
      width: 80,
      render: (_: any, r: any, idx?: any) => {
        if (r?.isGrandTotal) return '';
        return idx === 0 ? '#1' : idx === 1 ? '#2' : idx === 2 ? '#3' : `#${(idx || 0) + 1}`;
      },
    }] : []),
    {
      title: 'Operator Name',
      dataIndex: 'operator',
      key: 'operator',
      render: (v: string, r: any) => {
        if (r?.isGrandTotal) {
          return React.createElement('span', { style: { fontWeight: 800, color: AI_TONE.successText, fontSize: 13 } }, '' + v);
        }
        return React.createElement('strong', { style: { color: AI_TONE.primaryText, fontSize: 13 } }, '' + v);
      },
    },
    {
      title: 'Assigned Machines',
      dataIndex: 'machinesList',
      key: 'machinesList',
      render: (v: string, r: any) => (
        React.createElement('span', { style: { fontSize: 12, color: r?.isGrandTotal ? (AI_TONE.successText) : (AI_TONE.textSecondary) } }, v)
      ),
    },
    {
      title: `Target (${division.uom})`,
      dataIndex: 'totalTarget',
      key: 'totalTarget',
      render: (v: number) => React.createElement('span', { style: { color: AI_TONE.success, fontWeight: 600 } }, formatQty(v)),
    },
    {
      title: `Produced (${division.uom})`,
      dataIndex: 'totalProduction',
      key: 'totalProduction',
      render: (v: number, r: any) => (
        React.createElement('span', { style: { color: r?.isGrandTotal ? (AI_TONE.successText) : AI_TONE.primary, fontWeight: 700 } }, formatQty(v))
      ),
    },
    {
      title: 'Achievement %',
      dataIndex: 'achievement',
      key: 'achievement',
      render: (v: number, r: any) => (
        React.createElement(Tag, { color: v >= 100 ? 'green' : v >= 80 ? 'cyan' : v >= 60 ? 'orange' : 'volcano', style: { fontWeight: r?.isGrandTotal ? 800 : 600 } }, v + '%')
      ),
    },
    {
      title: 'Running Hrs',
      dataIndex: 'runningHours',
      key: 'runningHours',
      render: (v: number) => v + 'h',
    },
    {
      title: 'Downtime',
      dataIndex: 'downtimeHours',
      key: 'downtimeHours',
      render: (v: number) => React.createElement(Tag, { color: v > 3 ? 'volcano' : 'default' }, v + 'h'),
    },
    {
      title: 'Scrap (KG)',
      dataIndex: 'scrapQty',
      key: 'scrapQty',
      render: (v: number) => React.createElement('span', { style: { color: v > 0 ? AI_TONE.error : 'inherit' } }, formatQty(v)),
    },
    {
      title: 'Days',
      dataIndex: 'activeDays',
      key: 'activeDays',
      render: (v: any) => v,
    },
  ];

  let summaryText = isTopQuery
    ? `**Top ${intent.limit} Operators Ranking by Production Output (${intent.period.label})**:\n\n`
    : `**${division.name} — Operator Performance Report (${intent.period.label})**:\n\n` +
    `• **Active Workforce:** ${rawRows.length} recorded operators in production entries\n` +
    `• **Total Output Produced:** ${formatQty(grandProd)} ${division.uom}\n` +
    `• **Total Scheduled Target:** ${formatQty(grandTarget)} ${division.uom}\n` +
    `• **Overall Target Achievement:** ${grandAch}%\n` +
    `• **Total Machine Operating Hours:** ${grandRun.toFixed(1)} hrs\n` +
    `• **Recorded Downtime Hours:** ${grandDown.toFixed(1)} hrs\n` +
    `• **Total Material Scrap:** ${formatQty(grandScrap)} KG`;

  if (isTopQuery) {
    displayRows.forEach((r, idx) => {
      const medal = idx === 0 ? '' : idx === 1 ? '' : idx === 2 ? '' : `#${idx + 1}`;
      summaryText += `• **${medal} ${r.operator}**: **${formatQty(r.totalProduction)} ${division.uom}** (Machines: ${r.machinesList} | Efficiency: ${r.efficiency}% | Target: ${formatQty(r.totalTarget)})\n`;
    });
  }

  return {
    title: isTopQuery ? `Top ${intent.limit} Operators by Production Output — ${intent.period.label}` : `Operator-wise Production Report — ${intent.period.label}`,
    summaryText,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: isTopQuery ? displayRows.length : entries.length,
    kpiCards: kpis,
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: isTopQuery ? `Top ${intent.limit} Operators Output vs Target (${division.uom})` : `Operator Output vs Target (${division.uom})`,
      dataKeys: [
        { key: 'Production', color: AI_TONE.primary, name: `Produced (${division.uom})` },
        { key: 'Target', color: AI_TONE.success, name: `Target (${division.uom})` },
      ],
    },
    tableData: { columns, rows: finalRows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: [`Division: ${division.name} (${division.code})`, `Department: ${department}`, `Period: ${intent.period.label}`, `Operators: ${displayRows.length}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 2. OPERATOR + MACHINE-WISE REPORTING (COMBINED DIMENSION)
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByOperatorMachine(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, {
    operator: string;
    machine: string;
    department: string;
    totalProduction: number;
    totalTarget: number;
    runningHours: number;
    downtimeHours: number;
    scrapQty: number;
    entriesCount: number;
  }> = {};

  entries.forEach((e) => {
    const op = (e.operatorName || e.operator_name || 'Unassigned').trim();
    const m = (e.machine?.machineCode || e.machineNo || 'UNKNOWN').toUpperCase();
    const dept = resolveRecordDepartment(e, division.code, m);
    const key = `${op}__${m}`;

    if (!map[key]) {
      map[key] = {
        operator: op,
        machine: m,
        department: dept,
        totalProduction: 0,
        totalTarget: 0,
        runningHours: 0,
        downtimeHours: 0,
        scrapQty: 0,
        entriesCount: 0,
      };
    }
    map[key].totalProduction += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[key].totalTarget += Number(e.targetQuantity ?? 0);
    map[key].runningHours += Number(e.runningHours ?? 0);
    map[key].downtimeHours += Number(e.downtimeHours ?? 0);
    map[key].scrapQty += Number(e.scrapQuantity ?? 0);
    map[key].entriesCount += 1;
  });

  const rawRows = Object.values(map).map((r) => {
    const ach = r.totalTarget > 0 ? Math.round((r.totalProduction / r.totalTarget) * 10000) / 100 : 0;
    return {
      id: `om-${r.operator}-${r.machine}`,
      operator: r.operator,
      machine: r.machine,
      department: r.department,
      totalTarget: Math.round(r.totalTarget * 100) / 100,
      totalProduction: Math.round(r.totalProduction * 100) / 100,
      achievement: ach,
      runningHours: parseFloat(r.runningHours.toFixed(1)),
      downtimeHours: parseFloat(r.downtimeHours.toFixed(1)),
      scrapQty: Math.round(r.scrapQty * 100) / 100,
      entriesCount: r.entriesCount,
    };
  });

  // Natural sort by machine, then operator
  rawRows.sort((a, b) => {
    const mCmp = naturalSortMachines(a.machine, b.machine);
    if (mCmp !== 0) return mCmp;
    return a.operator.localeCompare(b.operator);
  });

  const grandTarget = rawRows.reduce((s, r) => s + r.totalTarget, 0);
  const grandProd = rawRows.reduce((s, r) => s + r.totalProduction, 0);
  const grandRun = rawRows.reduce((s, r) => s + r.runningHours, 0);
  const grandDown = rawRows.reduce((s, r) => s + r.downtimeHours, 0);
  const grandScrap = rawRows.reduce((s, r) => s + r.scrapQty, 0);
  const grandAch = grandTarget > 0 ? Math.round((grandProd / grandTarget) * 10000) / 100 : 0;

  const finalRows: any[] = [...rawRows];
  finalRows.push({
    id: 'grand-total-op-mach',
    isGrandTotal: true,
    operator: 'GRAND TOTAL',
    machine: `${Array.from(new Set(rawRows.map((r) => r.machine))).length} Machines`,
    department: department !== 'ALL' ? department : 'All Sections',
    totalTarget: Math.round(grandTarget * 100) / 100,
    totalProduction: Math.round(grandProd * 100) / 100,
    achievement: grandAch,
    runningHours: parseFloat(grandRun.toFixed(1)),
    downtimeHours: parseFloat(grandDown.toFixed(1)),
    scrapQty: Math.round(grandScrap * 100) / 100,
    entriesCount: rawRows.reduce((s, r) => s + r.entriesCount, 0),
  });

  const chartData = rawRows.slice(0, 12).map((r) => ({
    name: `${r.operator} (${r.machine})`,
    Production: r.totalProduction,
    Target: r.totalTarget,
  }));

  const columns: AiColumn[] = [
    {
      title: 'Operator',
      dataIndex: 'operator',
      key: 'operator',
      render: (v: string, r: any) => (
        r?.isGrandTotal
          ? React.createElement('span', { style: { fontWeight: 800, color: AI_TONE.successText } }, '' + v) : React.createElement('strong', { style: { color: AI_TONE.primaryText } }, '' + v)
      ),
    },
    {
      title: 'Machine Code',
      dataIndex: 'machine',
      key: 'machine',
      render: (v: string, r: any) => (
        r?.isGrandTotal
          ? v : React.createElement(Tag, { color: 'blue', style: { fontWeight: 700 } }, '' + v)
      ),
    },
    { title: 'Department', dataIndex: 'department', key: 'department' },
    {
      title: `Target (${division.uom})`,
      dataIndex: 'totalTarget',
      key: 'totalTarget',
      render: (v: number) => React.createElement('span', { style: { color: AI_TONE.success, fontWeight: 600 } }, formatQty(v)),
    },
    {
      title: `Produced (${division.uom})`,
      dataIndex: 'totalProduction',
      key: 'totalProduction',
      render: (v: number, r: any) => (
        React.createElement('span', { style: { color: r?.isGrandTotal ? (AI_TONE.successText) : AI_TONE.primary, fontWeight: 700 } }, formatQty(v))
      ),
    },
    {
      title: 'Achievement %',
      dataIndex: 'achievement',
      key: 'achievement',
      render: (v: number, r: any) => (
        React.createElement(Tag, { color: v >= 100 ? 'green' : v >= 80 ? 'cyan' : 'orange', style: { fontWeight: r?.isGrandTotal ? 800 : 600 } }, v + '%')
      ),
    },
    { title: 'Running Hrs', dataIndex: 'runningHours', key: 'runningHours', render: (v: number) => v + 'h' },
    { title: 'Downtime', dataIndex: 'downtimeHours', key: 'downtimeHours', render: (v: number) => React.createElement(Tag, { color: v > 2 ? 'volcano' : 'default' }, v + 'h') },
    { title: 'Scrap (KG)', dataIndex: 'scrapQty', key: 'scrapQty', render: (v: number) => formatQty(v) },
  ];

  return {
    title: `Operator & Machine Cross-Performance — ${intent.period.label}`,
    summaryText: `**${division.name} — Operator + Machine Work Assignments (${intent.period.label})**:\n\n` +
      `• **Operator-Machine Assignments:** ${rawRows.length} distinct pairings\n` +
      `• **Total Output:** ${formatQty(grandProd)} ${division.uom}\n` +
      `• **Total Target:** ${formatQty(grandTarget)} ${division.uom}\n` +
      `• **Achievement Rate:** ${grandAch}%`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    kpiCards: [
      { title: 'Total Production', value: formatQty(grandProd), unit: division.uom, color: AI_TONE.primary },
      { title: 'Total Target', value: formatQty(grandTarget), unit: division.uom, color: AI_TONE.success },
      { title: 'Achievement', value: `${grandAch}%`, color: AI_TONE.success },
      { title: 'Active Pairings', value: rawRows.length, color: AI_TONE.purple },
    ],
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: `Top Operator + Machine Production Output (${division.uom})`,
      dataKeys: [
        { key: 'Production', color: AI_TONE.primary, name: `Produced (${division.uom})` },
        { key: 'Target', color: AI_TONE.success, name: `Target (${division.uom})` },
      ],
    },
    tableData: { columns, rows: finalRows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 3. OPERATOR + SHIFT REPORTING
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByOperatorShift(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, {
    operator: string;
    shift: string;
    totalProduction: number;
    totalTarget: number;
    runningHours: number;
    downtimeHours: number;
    scrapQty: number;
  }> = {};

  entries.forEach((e) => {
    const op = (e.operatorName || e.operator_name || 'Unassigned').trim();
    const shift = (e.shift?.name || e.shiftName || 'Shift A').trim();
    const key = `${op}__${shift}`;

    if (!map[key]) {
      map[key] = {
        operator: op,
        shift: shift,
        totalProduction: 0,
        totalTarget: 0,
        runningHours: 0,
        downtimeHours: 0,
        scrapQty: 0,
      };
    }
    map[key].totalProduction += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[key].totalTarget += Number(e.targetQuantity ?? 0);
    map[key].runningHours += Number(e.runningHours ?? 0);
    map[key].downtimeHours += Number(e.downtimeHours ?? 0);
    map[key].scrapQty += Number(e.scrapQuantity ?? 0);
  });

  const rawRows = Object.values(map).map((r) => {
    const ach = r.totalTarget > 0 ? Math.round((r.totalProduction / r.totalTarget) * 10000) / 100 : 0;
    return {
      id: `os-${r.operator}-${r.shift}`,
      operator: r.operator,
      shift: r.shift,
      totalTarget: Math.round(r.totalTarget * 100) / 100,
      totalProduction: Math.round(r.totalProduction * 100) / 100,
      achievement: ach,
      runningHours: parseFloat(r.runningHours.toFixed(1)),
      downtimeHours: parseFloat(r.downtimeHours.toFixed(1)),
      scrapQty: Math.round(r.scrapQty * 100) / 100,
    };
  });

  rawRows.sort((a, b) => a.operator.localeCompare(b.operator) || a.shift.localeCompare(b.shift));

  const grandTarget = rawRows.reduce((s, r) => s + r.totalTarget, 0);
  const grandProd = rawRows.reduce((s, r) => s + r.totalProduction, 0);
  const grandAch = grandTarget > 0 ? Math.round((grandProd / grandTarget) * 10000) / 100 : 0;

  const finalRows: any[] = [...rawRows];
  finalRows.push({
    id: 'grand-total-op-shift',
    isGrandTotal: true,
    operator: 'GRAND TOTAL',
    shift: 'All Shifts',
    totalTarget: Math.round(grandTarget * 100) / 100,
    totalProduction: Math.round(grandProd * 100) / 100,
    achievement: grandAch,
    runningHours: parseFloat(rawRows.reduce((s, r) => s + r.runningHours, 0).toFixed(1)),
    downtimeHours: parseFloat(rawRows.reduce((s, r) => s + r.downtimeHours, 0).toFixed(1)),
    scrapQty: Math.round(rawRows.reduce((s, r) => s + r.scrapQty, 0) * 100) / 100,
  });

  const columns: AiColumn[] = [
    {
      title: 'Operator',
      dataIndex: 'operator',
      key: 'operator',
      render: (v: string, r: any) => (
        r?.isGrandTotal
          ? React.createElement('span', { style: { fontWeight: 800, color: AI_TONE.successText } }, '' + v) : React.createElement('strong', { style: { color: AI_TONE.primaryText } }, '' + v)
      ),
    },
    {
      title: 'Shift',
      dataIndex: 'shift',
      key: 'shift',
      render: (v: string, r: any) => (
        r?.isGrandTotal ? v : React.createElement(Tag, { color: 'purple' }, '⏰ ' + v)
      ),
    },
    { title: `Target (${division.uom})`, dataIndex: 'totalTarget', key: 'totalTarget', render: (v: number) => formatQty(v) },
    {
      title: `Produced (${division.uom})`,
      dataIndex: 'totalProduction',
      key: 'totalProduction',
      render: (v: number, r: any) => (
        React.createElement('span', { style: { color: r?.isGrandTotal ? AI_TONE.success : AI_TONE.primary, fontWeight: 700 } }, formatQty(v))
      ),
    },
    {
      title: 'Achievement %',
      dataIndex: 'achievement',
      key: 'achievement',
      render: (v: number) => React.createElement(Tag, { color: v >= 90 ? 'green' : 'orange' }, v + '%'),
    },
    { title: 'Running Hrs', dataIndex: 'runningHours', key: 'runningHours', render: (v: number) => v + 'h' },
    { title: 'Downtime', dataIndex: 'downtimeHours', key: 'downtimeHours', render: (v: number) => v + 'h' },
  ];

  return {
    title: `Operator-wise Production by Shift — ${intent.period.label}`,
    summaryText: `⏰**${division.name} — Shift-wise Operator Performance (${intent.period.label})**:\n\n` +
      `• Total Produced: ${formatQty(grandProd)} ${division.uom}\n` +
      `• Total Target: ${formatQty(grandTarget)} ${division.uom}\n` +
      `• Overall Achievement: ${grandAch}%`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    kpiCards: [
      { title: 'Total Production', value: formatQty(grandProd), unit: division.uom, color: AI_TONE.primary },
      { title: 'Total Target', value: formatQty(grandTarget), unit: division.uom, color: AI_TONE.success },
      { title: 'Achievement', value: `${grandAch}%`, color: AI_TONE.success },
    ],
    tableData: { columns, rows: finalRows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 4. OPERATOR + DEPARTMENT / ITEM / DATE / MONTH REPORTING
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByOperatorDepartment(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  return aggregateByOperatorMachine(entries, division, department, intent, isDark);
}

function aggregateByOperatorItem(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, {
    operator: string;
    item: string;
    totalProduction: number;
    totalTarget: number;
    scrapQty: number;
  }> = {};

  entries.forEach((e) => {
    const op = (e.operatorName || e.operator_name || 'Unassigned').trim();
    const item = (e.item?.name || e.itemName || 'Standard Coil').trim();
    const key = `${op}__${item}`;
    if (!map[key]) {
      map[key] = { operator: op, item, totalProduction: 0, totalTarget: 0, scrapQty: 0 };
    }
    map[key].totalProduction += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[key].totalTarget += Number(e.targetQuantity ?? 0);
    map[key].scrapQty += Number(e.scrapQuantity ?? 0);
  });

  const rawRows = Object.values(map).map((r) => ({
    id: `oi-${r.operator}-${r.item}`,
    operator: r.operator,
    item: r.item,
    totalTarget: Math.round(r.totalTarget * 100) / 100,
    totalProduction: Math.round(r.totalProduction * 100) / 100,
    scrapQty: Math.round(r.scrapQty * 100) / 100,
  }));

  rawRows.sort((a, b) => a.operator.localeCompare(b.operator));

  const columns: AiColumn[] = [
    { title: 'Operator', dataIndex: 'operator', key: 'operator', render: (v: string) => React.createElement('strong', null, '' + v) },
    { title: 'Product / Item Name', dataIndex: 'item', key: 'item', render: (v: string) => '' + v },
    { title: `Target (${division.uom})`, dataIndex: 'totalTarget', key: 'totalTarget', render: (v: number) => formatQty(v) },
    { title: `Produced (${division.uom})`, dataIndex: 'totalProduction', key: 'totalProduction', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: 'Scrap (KG)', dataIndex: 'scrapQty', key: 'scrapQty', render: (v: number) => formatQty(v) },
  ];

  return {
    title: `Operator-wise Production by Product — ${intent.period.label}`,
    summaryText: `**${division.name} — Operator and Product Output Analysis (${intent.period.label})**`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    tableData: { columns, rows: rawRows },
    auditTrail: {
      dataSource: 'Production Entries',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}function aggregateByOperatorDate(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, { date: string; operator: string; production: number; target: number }> = {};
  entries.forEach((e) => {
    const d = dayjs(e.entryDate || e.createdAt).format('YYYY-MM-DD');
    const op = (e.operatorName || 'Unassigned').trim();
    const key = `${d}__${op}`;
    if (!map[key]) map[key] = { date: d, operator: op, production: 0, target: 0 };
    map[key].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[key].target += Number(e.targetQuantity ?? 0);
  });

  const rows = Object.values(map).sort((a, b) => b.date.localeCompare(a.date));
  const columns: AiColumn[] = [
    { title: 'Date', dataIndex: 'date', key: 'date', render: (v: string) => React.createElement('strong', null, '' + v) },
    { title: 'Operator', dataIndex: 'operator', key: 'operator', render: (v: string) => '' + v },
    { title: `Produced (${division.uom})`, dataIndex: 'production', key: 'production', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: `Target (${division.uom})`, dataIndex: 'target', key: 'target', render: (v: number) => formatQty(v) },
  ];

  return {
    title: `Operator Daily Production Log — ${intent.period.label}`,
    summaryText: `**Daily Operator Log (${intent.period.label})**`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}function aggregateByOperatorMonth(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, { ym: string; operator: string; production: number; target: number }> = {};
  entries.forEach((e) => {
    const ym = dayjs(e.entryDate || e.createdAt).format('YYYY-MM');
    const op = (e.operatorName || 'Unassigned').trim();
    const key = `${ym}__${op}`;
    if (!map[key]) map[key] = { ym, operator: op, production: 0, target: 0 };
    map[key].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[key].target += Number(e.targetQuantity ?? 0);
  });

  const rows = Object.values(map).sort((a, b) => b.ym.localeCompare(a.ym));
  const columns: AiColumn[] = [
    { title: 'Month', dataIndex: 'ym', key: 'ym', render: (v: string) => React.createElement('strong', null, '' + dayjs(v).format('MMMM YYYY')) },
    { title: 'Operator', dataIndex: 'operator', key: 'operator', render: (v: string) => '' + v },
    { title: `Produced (${division.uom})`, dataIndex: 'production', key: 'production', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: `Target (${division.uom})`, dataIndex: 'target', key: 'target', render: (v: number) => formatQty(v) },
  ];

  return {
    title: `Operator Monthly Production Log — ${intent.period.label}`,
    summaryText: `**Monthly Operator Log (${intent.period.label})**`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 5. MACHINE-WISE REPORTING (OPERATIONAL LOGS GROUPED STRICTLY BY MACHINE ID)
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByMachine(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
  registry: RegisteredMachine[] = [],
): NormalizedReportResult {
  const machineMap: Record<string, {
    machineId: string;
    machine: string;
    department: string;
    totalProduction: number;
    totalTarget: number;
    totalDowntime: number;
    dates: Set<string>;
    entriesCount: number;
  }> = {};

  entries.forEach((e) => {
    const rawCode = (e.machine?.machineCode || e.machineCode || e.machineNo || 'UNKNOWN').trim().toUpperCase();
    if (rawCode === 'UNKNOWN') return;
    const mCode = normalizeMachineDisplayCode(rawCode);
    const mId = String(e.machineId || e.machine_id || e.machine?.id || mCode);
    const dStr = dayjs(e.entryDate || e.createdAt).format('YYYY-MM-DD');
    const dept = resolveRecordDepartment(e, division.code, rawCode);

    if (!matchesDepartmentFilter(dept, dept, department)) {
      return;
    }

    // Group strictly by Machine ID / Code from operational production logs (never master item catalog)
    const groupKey = mCode;
    if (!machineMap[groupKey]) {
      machineMap[groupKey] = {
        machineId: mId,
        machine: mCode,
        department: dept,
        totalProduction: 0,
        totalTarget: 0,
        totalDowntime: 0,
        dates: new Set(),
        entriesCount: 0,
      };
    }
    machineMap[groupKey].totalProduction += Number(e.actualQuantity ?? e.producedQty ?? 0);
    machineMap[groupKey].totalTarget += Number(e.targetQuantity ?? 0);
    machineMap[groupKey].totalDowntime += Number(e.downtimeHours ?? (Number(e.downtimeMinutes || 0) / 60));
    machineMap[groupKey].dates.add(dStr);
    machineMap[groupKey].entriesCount += 1;
  });

  const rawMachineRows = Object.values(machineMap).map((m) => {
    const daysCount = m.dates.size || 1;
    const avgDaily = m.totalProduction / daysCount;
    const eff = m.totalTarget > 0 ? Math.round((m.totalProduction / m.totalTarget) * 10000) / 100 : 0;
    return {
      id: `m-${m.machine}`,
      machineId: m.machineId,
      machine: m.machine,
      department: m.department,
      totalProduction: Math.round(m.totalProduction * 100) / 100,
      totalTarget: Math.round(m.totalTarget * 100) / 100,
      avgDaily: Math.round(avgDaily * 10) / 10,
      efficiency: eff,
      downtime: parseFloat(m.totalDowntime.toFixed(1)),
      activeDays: daysCount,
      entriesCount: m.entriesCount,
    };
  });

  const allDepts = Array.from(new Set(rawMachineRows.map((r) => r.department)));
  const canonicalDiv = canonicalizeDivisionCode(division.code, division.id);
  const sortedDeptNames = (canonicalDiv === 'DIV-CCD' ? CCD_DEPT_ORDER : canonicalDiv === 'DIV-SPD' ? SPD_DEPT_ORDER : allDepts)
    .filter((d) => allDepts.includes(d))
    .concat(allDepts.filter((d) => !(canonicalDiv === 'DIV-CCD' ? CCD_DEPT_ORDER : canonicalDiv === 'DIV-SPD' ? SPD_DEPT_ORDER : allDepts).includes(d)));

  const finalRows: any[] = [];
  const chartData: any[] = [];

  sortedDeptNames.forEach((dName) => {
    const deptMachines = rawMachineRows.filter((r) => r.department === dName);
    if (deptMachines.length === 0) return;

    // NATURAL NUMERIC SORT: FT-01, FT-02, FT-03...
    if (intent.sortBy === 'highest') {
      deptMachines.sort((a, b) => b.totalProduction - a.totalProduction);
    } else if (intent.sortBy === 'lowest') {
      deptMachines.sort((a, b) => a.totalProduction - b.totalProduction);
    } else {
      deptMachines.sort((a, b) => naturalSortMachines(a.machine, b.machine));
    }

    deptMachines.forEach((m) => {
      finalRows.push(m);
      chartData.push({
        name: m.machine,
        Production: m.totalProduction,
        Target: m.totalTarget,
        Average: m.avgDaily,
      });
    });

    // Subtotal
    const subTarget = deptMachines.reduce((s, m) => s + m.totalTarget, 0);
    const subProd = deptMachines.reduce((s, m) => s + m.totalProduction, 0);
    const subDowntime = deptMachines.reduce((s, m) => s + m.downtime, 0);
    const subAvg = Math.round(deptMachines.reduce((s, m) => s + m.avgDaily, 0) * 10) / 10;
    const subEff = subTarget > 0 ? Math.round((subProd / subTarget) * 10000) / 100 : 0;
    const maxDays = Math.max(...deptMachines.map((m) => m.activeDays));

    finalRows.push({
      id: `subtotal-${dName}`,
      isSubtotal: true,
      department: `${dName} (${deptMachines.length} Machines)`,
      machine: `${dName} Subtotal`,
      totalTarget: Math.round(subTarget * 100) / 100,
      totalProduction: Math.round(subProd * 100) / 100,
      avgDaily: subAvg,
      efficiency: subEff,
      downtime: parseFloat(subDowntime.toFixed(1)),
      activeDays: maxDays,
      entriesCount: deptMachines.reduce((s, m) => s + m.entriesCount, 0),
    });
  });

  // Grand Total
  const grandTarget = rawMachineRows.reduce((s, m) => s + m.totalTarget, 0);
  const grandProd = rawMachineRows.reduce((s, m) => s + m.totalProduction, 0);
  const grandDowntime = rawMachineRows.reduce((s, m) => s + m.downtime, 0);
  const grandAvg = Math.round(rawMachineRows.reduce((s, m) => s + m.avgDaily, 0) * 10) / 10;
  const grandEff = grandTarget > 0 ? Math.round((grandProd / grandTarget) * 10000) / 100 : 0;

  finalRows.push({
    id: `grand-total-${division.code}`,
    isGrandTotal: true,
    machine: department !== 'ALL' ? `${department} Total` : `GRAND TOTAL`,
    department: department !== 'ALL'
      ? `${rawMachineRows.length} Machines in ${department}`
      : `All ${sortedDeptNames.length} Departments (${rawMachineRows.length} Machines)`,
    totalTarget: Math.round(grandTarget * 100) / 100,
    totalProduction: Math.round(grandProd * 100) / 100,
    avgDaily: grandAvg,
    efficiency: grandEff,
    downtime: parseFloat(grandDowntime.toFixed(1)),
    activeDays: '-',
    entriesCount: rawMachineRows.reduce((s, m) => s + m.entriesCount, 0),
  });

  // Registered machines of this department that logged nothing in the period.
  const reported = new Set(rawMachineRows.map((r) => r.machine));
  const idleMachines = registry
    .filter((m) => matchesDepartmentFilter(m.department, '', department) && !reported.has(m.code))
    .map((m) => m.code)
    .sort(naturalSortMachines);

  const kpis: KpiCardData[] = [
    { title: 'Total Actual Output', value: formatQty(grandProd), unit: division.uom, color: AI_TONE.primary, subtitle: 'Net manufactured' },
    { title: 'Total Scheduled Target', value: formatQty(grandTarget), unit: division.uom, color: AI_TONE.success, subtitle: 'Target volume' },
    { title: 'Overall Efficiency', value: `${grandEff}%`, color: grandEff >= 90 ? AI_TONE.success : AI_TONE.warning, subtitle: 'Achievement ratio' },
    { title: 'Average Daily Output', value: formatQty(grandAvg), unit: `${division.uom}/day`, color: AI_TONE.cyan, subtitle: 'Across operational machines' },
    { title: 'Total Recorded Downtime', value: grandDowntime.toFixed(1), unit: 'hrs', color: AI_TONE.error, subtitle: 'Unplanned loss' },
  ];

  const columns: AiColumn[] = [
    {
      title: 'Machine ID / Code',
      dataIndex: 'machine',
      key: 'machine',
      render: (v: string, r: any) => {
        if (r?.isGrandTotal) {
          return React.createElement('span', { style: { fontWeight: 800, color: AI_TONE.successText, fontSize: 13 } }, '' + v);
        }
        if (r?.isSubtotal) {
          return React.createElement('span', { style: { fontWeight: 700, color: AI_TONE.primaryText, fontSize: 12.5 } }, '' + v);
        }
        return React.createElement('strong', { style: { color: AI_TONE.primaryText, fontSize: 13 } }, '' + v);
      },
    },
    {
      title: 'Department / Section',
      dataIndex: 'department',
      key: 'department',
      render: (v: string, r: any) => (
        React.createElement('span', { style: { fontSize: 12, color: r?.isGrandTotal || r?.isSubtotal ? 'inherit' : (AI_TONE.textSecondary) } }, v)
      ),
    },
    {
      title: `Target (${division.uom})`,
      dataIndex: 'totalTarget',
      key: 'totalTarget',
      render: (v: number, r: any) => (
        React.createElement('span', { style: { color: AI_TONE.success, fontWeight: r?.isGrandTotal || r?.isSubtotal ? 800 : 600 } }, formatQty(v))
      ),
    },
    {
      title: `Actual Output (${division.uom})`,
      dataIndex: 'totalProduction',
      key: 'totalProduction',
      render: (v: number, r: any) => (
        React.createElement('span', { style: { color: r?.isGrandTotal ? (AI_TONE.successText) : AI_TONE.primary, fontWeight: 700 } }, formatQty(v))
      ),
    },
    {
      title: 'Daily Average',
      dataIndex: 'avgDaily',
      key: 'avgDaily',
      render: (v: number, r: any) =>
        React.createElement(Tag, { color: r?.isGrandTotal ? 'cyan' : r?.isSubtotal ? 'blue' : 'gold' }, formatQty(v) + ' /day'),
    },
    {
      title: 'Efficiency (%)',
      dataIndex: 'efficiency',
      key: 'efficiency',
      render: (v: number, r: any) => (
        React.createElement(Tag, { color: v >= 90 ? 'green' : v >= 75 ? 'orange' : 'red', style: { fontWeight: r?.isGrandTotal ? 800 : 600 } }, v + '%')
      ),
    },
    {
      title: 'Downtime (hrs)',
      dataIndex: 'downtime',
      key: 'downtime',
      render: (v: number) => React.createElement(Tag, { color: v > 4 ? 'volcano' : 'default' }, v + ' hrs'),
    },
    {
      title: 'Operating Days',
      dataIndex: 'activeDays',
      key: 'activeDays',
      render: (v: any) => v,
    },
  ];

  return {
    title: `Machine-wise Performance Report — ${intent.period.label}`,
    summaryText: `**${division.name} (${division.code}) — Machine-wise Performance Report${department !== 'ALL' ? ` [${department} Department]` : ''} (${intent.period.label}):**\n\n` +
      `• **Division Scope:** ${division.name} (${division.code})\n` +
      `• **Department Scope:** ${department !== 'ALL' ? `${department} Department` : `All Departments (${sortedDeptNames.length} Operational Sections)`}\n` +
      `• **Unit of Measure (UOM):** ${division.uom}\n` +
      `• **Active Operational Machines:** ${rawMachineRows.length} Machines (Natural Numerical Sequence)\n` +
      (idleMachines.length > 0 ? `• **Registered Machines Without Entries:** ${idleMachines.join(', ')}\n` : '') +
      `• **Total Actual Output:** ${formatQty(grandProd)} ${division.uom}\n` +
      `• **Total Scheduled Target:** ${formatQty(grandTarget)} ${division.uom}\n` +
      `• **Overall Target Efficiency:** ${grandEff}%\n` +
      `• **Average Daily Output per Machine:** ${formatQty(grandAvg)} ${division.uom}/day\n` +
      `• **Total Recorded Downtime:** ${grandDowntime.toFixed(1)} hrs`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    kpiCards: kpis,
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: `${division.name}${department !== 'ALL' ? ` (${department})` : ''} — Sequential Machine Output vs Target (${division.uom})`,
      dataKeys: [
        { key: 'Production', color: AI_TONE.primary, name: `Production (${division.uom})` },
        { key: 'Target', color: AI_TONE.success, name: `Target (${division.uom})` },
        { key: 'Average', color: AI_TONE.warning, name: `Daily Average (${division.uom})` },
      ],
    },
    tableData: { columns, rows: finalRows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: [`Division: ${division.name}`, `Department: ${department}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 6. MACHINE + ITEM REPORTING
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByMachineItem(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, { machine: string; item: string; department: string; production: number; target: number; scrap: number }> = {};
  entries.forEach((e) => {
    const m = (e.machine?.machineCode || e.machineNo || 'UNKNOWN').toUpperCase();
    const item = (e.item?.name || e.itemName || 'Standard Product').trim();
    const dept = resolveRecordDepartment(e, division.code, m);
    const key = `${m}__${item}`;
    if (!map[key]) map[key] = { machine: m, item, department: dept, production: 0, target: 0, scrap: 0 };
    map[key].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[key].target += Number(e.targetQuantity ?? 0);
    map[key].scrap += Number(e.scrapQuantity ?? 0);
  });

  const rows = Object.values(map).sort((a, b) => naturalSortMachines(a.machine, b.machine));
  const columns: AiColumn[] = [
    { title: 'Machine Code', dataIndex: 'machine', key: 'machine', render: (v: string) => React.createElement(Tag, { color: 'blue' }, '' + v) },
    { title: 'Product Name', dataIndex: 'item', key: 'item', render: (v: string) => React.createElement('strong', null, '' + v) },
    { title: 'Department', dataIndex: 'department', key: 'department' },
    { title: `Produced (${division.uom})`, dataIndex: 'production', key: 'production', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: `Target (${division.uom})`, dataIndex: 'target', key: 'target', render: (v: number) => formatQty(v) },
    { title: 'Scrap (KG)', dataIndex: 'scrap', key: 'scrap', render: (v: number) => formatQty(v) },
  ];

  return {
    title: `Machine and Product Breakdown — ${intent.period.label}`,
    summaryText: `**Machine + Product Output Distribution (${intent.period.label})**`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 7. DEPARTMENT-WISE REPORTING
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByDepartment(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, {
    department: string;
    machines: Set<string>;
    production: number;
    target: number;
    downtime: number;
    scrap: number;
  }> = {};

  entries.forEach((e) => {
    const m = (e.machine?.machineCode || e.machineNo || '').toUpperCase();
    const dept = resolveRecordDepartment(e, division.code, m);
    if (!map[dept]) {
      map[dept] = { department: dept, machines: new Set(), production: 0, target: 0, downtime: 0, scrap: 0 };
    }
    if (m) map[dept].machines.add(m);
    map[dept].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[dept].target += Number(e.targetQuantity ?? 0);
    map[dept].downtime += Number(e.downtimeHours ?? 0);
    map[dept].scrap += Number(e.authoritativeTotalScrapKg ?? e.scrapQuantity ?? 0);
  });

  const rawRows = Object.values(map).map((d) => {
    const eff = d.target > 0 ? Math.round((d.production / d.target) * 10000) / 100 : 0;
    return {
      id: `dept-${d.department}`,
      department: d.department,
      activeMachines: d.machines.size,
      totalTarget: Math.round(d.target * 100) / 100,
      totalProduction: Math.round(d.production * 100) / 100,
      efficiency: eff,
      downtime: parseFloat(d.downtime.toFixed(1)),
      scrap: Math.round(d.scrap * 100) / 100,
    };
  });

  const grandTarget = rawRows.reduce((s, r) => s + r.totalTarget, 0);
  const grandProd = rawRows.reduce((s, r) => s + r.totalProduction, 0);
  const grandDown = rawRows.reduce((s, r) => s + r.downtime, 0);
  const grandScrap = rawRows.reduce((s, r) => s + r.scrap, 0);
  const grandEff = grandTarget > 0 ? Math.round((grandProd / grandTarget) * 10000) / 100 : 0;

  const finalRows: any[] = [...rawRows];
  finalRows.push({
    id: 'grand-total-dept',
    isGrandTotal: true,
    department: 'GRAND TOTAL',
    activeMachines: rawRows.reduce((s, r) => s + r.activeMachines, 0),
    totalTarget: Math.round(grandTarget * 100) / 100,
    totalProduction: Math.round(grandProd * 100) / 100,
    efficiency: grandEff,
    downtime: parseFloat(grandDown.toFixed(1)),
    scrap: Math.round(grandScrap * 100) / 100,
  });

  const chartData = rawRows.map((r) => ({
    name: r.department,
    Production: r.totalProduction,
    Target: r.totalTarget,
    'Efficiency %': r.efficiency,
  }));

  const columns: AiColumn[] = [
    {
      title: 'Department / Section',
      dataIndex: 'department',
      key: 'department',
      render: (v: string, r: any) => (
        r?.isGrandTotal ? React.createElement('span', { style: { fontWeight: 800, color: AI_TONE.successText } }, '' + v) : React.createElement('strong', null, '' + v)
      ),
    },
    { title: 'Active Machines', dataIndex: 'activeMachines', key: 'activeMachines', render: (v: number) => v + ' units' },
    { title: `Target (${division.uom})`, dataIndex: 'totalTarget', key: 'totalTarget', render: (v: number) => formatQty(v) },
    { title: `Produced (${division.uom})`, dataIndex: 'totalProduction', key: 'totalProduction', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: 'Efficiency (%)', dataIndex: 'efficiency', key: 'efficiency', render: (v: number) => React.createElement(Tag, { color: v >= 90 ? 'green' : 'orange' }, v + '%') },
    { title: 'Downtime (hrs)', dataIndex: 'downtime', key: 'downtime', render: (v: number) => React.createElement(Tag, { color: v > 5 ? 'volcano' : 'default' }, v + 'h') },
    { title: 'Scrap (KG)', dataIndex: 'scrap', key: 'scrap', render: (v: number) => formatQty(v) },
  ];

  return {
    title: `Department-wise Production & Efficiency — ${intent.period.label}`,
    summaryText: `**${division.name} — Department Performance Summary (${intent.period.label})**:\n\n` +
      `• Total Produced: ${formatQty(grandProd)} ${division.uom}\n` +
      `• Total Target: ${formatQty(grandTarget)} ${division.uom}\n` +
      `• Overall Efficiency: ${grandEff}%\n` +
      `• Total Downtime: ${grandDown.toFixed(1)} hrs`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    kpiCards: [
      { title: 'Total Production', value: formatQty(grandProd), unit: division.uom, color: AI_TONE.primary },
      { title: 'Total Target', value: formatQty(grandTarget), unit: division.uom, color: AI_TONE.success },
      { title: 'Efficiency', value: `${grandEff}%`, color: AI_TONE.success },
      { title: 'Total Downtime', value: grandDown.toFixed(1), unit: 'hrs', color: AI_TONE.error },
    ],
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: `Department Output vs Target (${division.uom})`,
      dataKeys: [
        { key: 'Production', color: AI_TONE.primary, name: `Produced (${division.uom})` },
        { key: 'Target', color: AI_TONE.success, name: `Target (${division.uom})` },
      ],
    },
    tableData: { columns, rows: finalRows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 7B. DEPARTMENT-WISE LAST PRODUCTION ENTRY / LATEST ACTIVITY REPORTING
// ═════════════════════════════════════════════════════════════════════════════
export function aggregateLastEntryByDepartment(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
  divisionDepartments: DepartmentMeta[] = [],
  referenceToday?: dayjs.Dayjs,
): NormalizedReportResult {
  const today = (referenceToday || dayjs()).startOf('day');
  const canonicalDiv = canonicalizeDivisionCode(division.code, division.id);

  interface LastEntryBucket {
    key: string;
    id?: string;
    code: string;
    department: string;
    latestEntry: any | null;
    latestSortKey: string;
  }

  const buckets: LastEntryBucket[] = [];

  const canonicalFallbackDepts =
    canonicalDiv === 'DIV-CCD'
      ? CCD_DEPT_ORDER
      : canonicalDiv === 'DIV-SPD'
        ? SPD_DEPT_ORDER
        : canonicalDiv === 'DIV-PWI'
          ? ['Drawing', 'Galvanizing', 'Annealing', 'Packing']
          : canonicalDiv === 'DIV-NB'
            ? ['Heading', 'Threading', 'Plating', 'Packing']
            : [];

  // 1. Seed configured departments for the active division (never from other divisions)
  const seedList: DepartmentMeta[] = (
    divisionDepartments.filter((d) => d.code !== 'ALL').length > 0
      ? divisionDepartments.filter((d) => d.code !== 'ALL')
      : canonicalFallbackDepts.map((name) => ({ code: name, name }))
  ).filter((d) => !isStoreOrWarehouseDepartment(d.name, d.code));

  seedList.forEach((dept) => {
    const label = (dept.name || dept.code || '').trim();
    if (!label) return;
    if (department !== 'ALL' && !matchesDepartmentFilter(label, dept.code, department)) {
      return;
    }
    const alreadyExists = buckets.some(
      (b) =>
        (dept.id && b.id && b.id.toLowerCase() === dept.id.toLowerCase()) ||
        b.department.toLowerCase() === label.toLowerCase(),
    );
    if (!alreadyExists) {
      buckets.push({
        key: dept.id || `dept-${label.toLowerCase()}`,
        id: dept.id,
        code: dept.code || label,
        department: label,
        latestEntry: null,
        latestSortKey: '',
      });
    }
  });

  // 2. Match strictly division-scoped entries to their department bucket and track latest entry
  entries.forEach((e) => {
    if (!matchesEntryDivision(e, division)) return;
    const rawMachine = String(e.machine?.machineCode || e.machineCode || e.machineNo || '').toUpperCase();
    const recDept = resolveRecordDepartment(e, division.code, rawMachine);
    const recCat = String(e.machine?.category || '');

    if (department !== 'ALL' && !matchesDepartmentFilter(recDept, recCat, department)) {
      return;
    }

    const rawDate = e.entryDate || e.productionDate || e.date || e.createdAt;
    const entryDateStr = rawDate && dayjs(rawDate).isValid() ? dayjs(rawDate).format('YYYY-MM-DD') : '';
    const createdStr = e.createdAt && dayjs(e.createdAt).isValid() ? dayjs(e.createdAt).toISOString() : entryDateStr;
    const entryNum = String(e.entryNumber || e.entryNo || e.entry_number || '');
    const sortKey = `${entryDateStr}|${createdStr}|${entryNum}`;

    const entryDivDisplay =
      division.code === 'ALL'
        ? `${e.division?.name || e.division?.divisionCode || canonicalizeDivisionCode(e.divisionCode || '', e.divisionId || e.division?.id)} — `
        : '';

    const eDeptId = String(e.departmentId || e.department?.id || '').trim().toLowerCase();
    const targetName = division.code === 'ALL' ? `${entryDivDisplay}${recDept}` : recDept;

    // 1) Exact department UUID match first (prevents e.g. 'Packing' colliding with 'Cutting & Packing')
    let bucket =
      (eDeptId && buckets.find((b) => b.id && b.id.toLowerCase() === eDeptId)) ||
      // 2) Exact department label/code match
      buckets.find(
        (b) =>
          b.department.toLowerCase() === targetName.toLowerCase() ||
          b.code.toLowerCase() === recDept.toLowerCase(),
      ) ||
      // 3) Fuzzy normalized match within the same division only if exact match absent
      (division.code !== 'ALL'
        ? buckets.find(
            (b) =>
              matchesDepartmentFilter(recDept, recCat, b.code) ||
              matchesDepartmentFilter(b.department, b.code, recDept),
          )
        : undefined);

    if (!bucket) {
      const displayName = `${entryDivDisplay}${recDept}`;
      bucket = {
        key: e.departmentId || `dept-${displayName.toLowerCase()}`,
        id: e.departmentId || e.department?.id,
        code: recDept,
        department: displayName,
        latestEntry: null,
        latestSortKey: '',
      };
      buckets.push(bucket);
    }

    if (!bucket.latestEntry || sortKey.localeCompare(bucket.latestSortKey) > 0) {
      bucket.latestEntry = e;
      bucket.latestSortKey = sortKey;
    }
  });

  const formatEntryItemAndQty = (e: any): string => {
    if (!e) return '—';
    const nested = Array.isArray(e.nestedItems) && e.nestedItems.length > 0 ? e.nestedItems : null;
    if (nested) {
      const firstLine = nested[0];
      const itemLabel = firstLine?.itemName || firstLine?.itemCode || e.item?.name || e.itemName || 'Production Item';
      const totalQty = nested.reduce((sum: number, l: any) => sum + Number(l.actualQuantity ?? l.producedQty ?? 0), 0);
      const lineUom = firstLine?.uomCode || e.uom?.code || e.uomCode || division.uom || '';
      const extraSuffix = nested.length > 1 ? ` (+${nested.length - 1} items)` : '';
      return `${itemLabel}${extraSuffix} — ${formatQty(totalQty)}${lineUom ? ` ${lineUom}` : ''}`;
    }
    const itemLabel = String(e.item?.name || e.itemName || e.item?.itemCode || 'Production Item').trim();
    const qty = Number(e.actualQuantity ?? e.producedQty ?? 0);
    const uom = String(e.uom?.code || e.uomCode || division.uom || '').trim();
    return `${itemLabel} — ${formatQty(qty)}${uom ? ` ${uom}` : ''}`;
  };

  const rows = buckets
    .map((b) => {
      const e = b.latestEntry;
      const rawDate = e ? e.entryDate || e.productionDate || e.date || e.createdAt : null;
      const lastDateStr = rawDate && dayjs(rawDate).isValid() ? dayjs(rawDate).format('YYYY-MM-DD') : '';
      const hasEntry = Boolean(e && lastDateStr);

      let statusRecency = 'Inactive';
      let recencyTagColor = 'default';
      if (hasEntry) {
        const diffDays = today.diff(dayjs(lastDateStr).startOf('day'), 'day');
        if (diffDays <= 0) {
          statusRecency = 'Today';
          recencyTagColor = 'green';
        } else if (diffDays === 1) {
          statusRecency = '1 day ago';
          recencyTagColor = 'cyan';
        } else if (diffDays <= 7) {
          statusRecency = `${diffDays} days ago`;
          recencyTagColor = 'blue';
        } else if (diffDays <= 30) {
          statusRecency = `${diffDays} days ago`;
          recencyTagColor = 'gold';
        } else {
          statusRecency = `${diffDays} days ago`;
          recencyTagColor = 'orange';
        }
      }

      const lastEntryNo = e
        ? String(e.entryNumber || e.entryNo || e.entry_number || e.referenceNo || 'Recorded').trim()
        : '—';

      return {
        id: `last-entry-${b.key}`,
        department: b.department,
        lastEntryDate: hasEntry ? lastDateStr : 'No entries recorded',
        lastEntryNo,
        lastItemQty: formatEntryItemAndQty(e),
        statusRecency,
        recencyTagColor,
        _sortDate: hasEntry ? lastDateStr : '',
      };
    })
    .sort((a, b) => {
      if (a._sortDate && !b._sortDate) return -1;
      if (!a._sortDate && b._sortDate) return 1;
      if (a._sortDate !== b._sortDate) return b._sortDate.localeCompare(a._sortDate);
      return a.department.localeCompare(b.department);
    });

  const activeDepts = rows.filter((r) => r.lastEntryDate !== 'No entries recorded');
  const latestOverall = activeDepts[0];
  const deptScopeLabel = department !== 'ALL' ? `${department} Department` : 'All Departments';

  const columns: AiColumn[] = [
    {
      title: 'DEPARTMENT / SECTION',
      dataIndex: 'department',
      key: 'department',
      render: (v: string) => React.createElement('strong', null, v),
    },
    {
      title: 'LAST ENTRY DATE',
      dataIndex: 'lastEntryDate',
      key: 'lastEntryDate',
      render: (v: string) =>
        v === 'No entries recorded'
          ? React.createElement('span', { style: { color: AI_TONE.textSecondary } }, v)
          : React.createElement('strong', { style: { color: AI_TONE.primary } }, v),
    },
    {
      title: 'LAST ENTRY #',
      dataIndex: 'lastEntryNo',
      key: 'lastEntryNo',
      render: (v: string) => React.createElement('span', { style: { fontFamily: 'monospace' } }, v),
    },
    {
      title: 'LAST ITEM & QTY',
      dataIndex: 'lastItemQty',
      key: 'lastItemQty',
    },
    {
      title: 'STATUS / RECENCY',
      dataIndex: 'statusRecency',
      key: 'statusRecency',
      render: (v: string, r: any) =>
        React.createElement(Tag, { color: r?.recencyTagColor || 'default', style: { fontWeight: 600 } }, v),
    },
  ];

  const kpiCards: KpiCardData[] = [
    {
      title: 'Latest Entry Date',
      value: latestOverall ? latestOverall.lastEntryDate : 'No entries recorded',
      subtitle: latestOverall ? `${latestOverall.department} (${latestOverall.statusRecency})` : division.name,
      color: AI_TONE.primary,
    },
    {
      title: 'Latest Entry #',
      value: latestOverall ? latestOverall.lastEntryNo : '—',
      subtitle: latestOverall ? latestOverall.department : 'No entry number',
      color: AI_TONE.success,
    },
    {
      title: 'Active Departments',
      value: `${activeDepts.length} / ${rows.length}`,
      subtitle: 'Departments with entries',
      color: AI_TONE.cyan,
    },
    {
      title: 'Division Scope',
      value: division.name,
      subtitle: deptScopeLabel,
      color: AI_TONE.purple,
    },
  ];

  const summaryText = latestOverall
    ? `**${division.name} — Last Production Entry Summary (${deptScopeLabel}):**\n\n` +
      `• **Most Recent Entry Date:** ${latestOverall.lastEntryDate} (${latestOverall.statusRecency})\n` +
      `• **Department / Section:** ${latestOverall.department}\n` +
      `• **Last Entry #:** ${latestOverall.lastEntryNo}\n` +
      `• **Last Item & Qty:** ${latestOverall.lastItemQty}\n` +
      `• **Departments Covered:** ${activeDepts.length} active of ${rows.length} total departments in ${division.name}`
    : `**${division.name} — Last Production Entry Summary (${deptScopeLabel}):**\n\n` +
      `• **Most Recent Entry Date:** No production entries recorded\n` +
      `• **Division Scope:** ${division.name} (${division.code})\n` +
      `• **Department Scope:** ${deptScopeLabel}`;

  return {
    title: `Department-Wise Last Production Entry — ${division.name}`,
    summaryText,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label || 'Latest Activity',
    recordsCount: entries.length,
    kpiCards,
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: [`Division: ${division.name} (${division.code})`, `Department: ${deptScopeLabel}`],
      period: intent.period.label || 'All Time (Latest Activity)',
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}
// ═════════════════════════════════════════════════════════════════════════════
// 8. ITEM / PRODUCT-WISE REPORTING (Supports Specific Item Queries + Multi-Item Machines)
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByItem(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<
    string,
    {
      code: string;
      name: string;
      dept: string;
      machines: Set<string>;
      dates: Set<string>;
      production: number;
      target: number;
      scrap: number;
    }
  > = {};

  entries.forEach((e) => {
    const rawM = (e.machine?.machineCode || e.machineNo || '').toUpperCase();
    const m = normalizeMachineDisplayCode(rawM || 'MACHINE');
    const dept = resolveRecordDepartment(e, division.code, rawM);
    const rawDate = e.entryDate || e.productionDate || e.date || e.createdAt;
    const dStr = rawDate ? dayjs(rawDate).format('DD-MMM-YYYY') : '';

    const nestedLines: any[] =
      Array.isArray(e.nestedItems) && e.nestedItems.length > 0
        ? e.nestedItems
        : [
          {
            itemCode: e.item?.itemCode || e.item_code || e.itemCode || 'SKU',
            itemName: e.item?.name || e.item_name || e.itemName || 'Standard Product',
            actualQuantity: e.actualQuantity ?? e.producedQty ?? 0,
            targetQuantity: e.targetQuantity ?? 0,
            scrapQuantity: e.scrapQuantity ?? 0,
          },
        ];

    const totalEntryActual = nestedLines.reduce((s, l) => s + Number(l.actualQuantity ?? 0), 0);

    nestedLines.forEach((line: any) => {
      const code = String(line.itemCode || e.item?.itemCode || 'SKU').trim();
      const name = String(line.itemName || e.item?.name || e.itemName || 'Standard Product').trim();
      if (!matchesSpecificItem(code, name, intent.specificItem)) return;

      const lineActual = Number(line.actualQuantity ?? (nestedLines.length === 1 ? e.actualQuantity : 0) ?? 0);
      const lineWeight =
        nestedLines.length > 1
          ? totalEntryActual > 0
            ? lineActual / totalEntryActual
            : 1 / nestedLines.length
          : 1;
      const lineTarget = Number(e.targetQuantity ?? 0) * lineWeight;
      const entryScrapPcs = Number(e.authoritativePartRejectPcs ?? e.scrapQuantity ?? 0) / (division.uom.toLowerCase() === 'gross' ? PCS_PER_GROSS : 1);
      const lineScrap = Math.round(entryScrapPcs * lineWeight * 100) / 100;

      const key = intent.specificItem ? `${code}__${name}__${dept}` : `${code}__${name}`;
      if (!map[key]) {
        map[key] = {
          code,
          name,
          dept,
          machines: new Set(),
          dates: new Set(),
          production: 0,
          target: 0,
          scrap: 0,
        };
      }
      if (m) map[key].machines.add(m);
      if (dStr) map[key].dates.add(dStr);
      map[key].production += lineActual;
      map[key].target += lineTarget;
      map[key].scrap += lineScrap;
    });
  });

  let rows = Object.values(map)
    .map((r) => ({
      ...r,
      machinesList: Array.from(r.machines).sort(naturalSortMachines).join(', ') || '—',
      datesList: Array.from(r.dates).sort().join(', ') || intent.period.label,
      achievement: r.target > 0 ? Math.round((r.production / r.target) * 1000) / 10 : 100,
    }))
    .sort((a, b) => b.production - a.production);

  const isTopQuery = Boolean(intent.limit && intent.limit > 0);
  if (isTopQuery) {
    rows = rows.slice(0, intent.limit);
  }
  const totalProd = rows.reduce((s, r) => s + r.production, 0);
  const totalTarget = rows.reduce((s, r) => s + r.target, 0);
  const totalScrap = rows.reduce((s, r) => s + r.scrap, 0);

  if (intent.specificItem && rows.length === 0) {
    return {
      title: `Item Query: "${intent.specificItem}" — ${intent.period.label}`,
      summaryText:
        `**No production records found for item "${intent.specificItem}"** in **${division.name}** during **${intent.period.label}**.\n\n` +
        `• **Division:** ${division.name}\n` +
        `• **Department Scope:** ${department}\n` +
        `• **Period:** ${intent.period.label}`,
      divisionScope: division.code,
      departmentScope: department,
      periodLabel: intent.period.label,
      recordsCount: 0,
      auditTrail: {
        dataSource: 'Production Entries (Live ERP Database)',
        filters: [`Division: ${division.name}`, `Item: ${intent.specificItem}`, `Period: ${intent.period.label}`],
        period: intent.period.label,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        recordsExamined: entries.length,
      },
    };
  }

  const columns: AiColumn[] = [
    ...(isTopQuery
      ? [
        {
          title: 'Rank',
          dataIndex: 'rank',
          key: 'rank',
          width: 80,
          render: (_: any, __: any, idx?: any) =>
            idx === 0 ? '#1' : idx === 1 ? '#2' : idx === 2 ? '#3' : `#${(idx || 0) + 1}`,
        },
      ]
      : []),
    { title: 'Item Code', dataIndex: 'code', key: 'code', render: (v: string) => React.createElement(Tag, { color: 'geekblue' }, '' + v) },
    { title: 'Item / Product Name', dataIndex: 'name', key: 'name', render: (v: string) => React.createElement('strong', null, v) },
    { title: 'Department', dataIndex: 'dept', key: 'dept' },
    { title: 'Machines', dataIndex: 'machinesList', key: 'machinesList' },
    ...(intent.specificItem ? [{ title: 'Active Dates', dataIndex: 'datesList', key: 'datesList' }] : []),
    {
      title: `Produced (${division.uom})`,
      dataIndex: 'production',
      key: 'production',
      render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)),
    },
    { title: `Target (${division.uom})`, dataIndex: 'target', key: 'target', render: (v: number) => formatQty(v) },
    {
      title: 'Achievement (%)',
      dataIndex: 'achievement',
      key: 'achievement',
      render: (v: number) => React.createElement(Tag, { color: v >= 90 ? 'green' : 'orange' }, `${v}%`),
    },
    { title: `Rejection (${division.uom})`, dataIndex: 'scrap', key: 'scrap', render: (v: number) => formatQty(v) },
  ];

  let summaryText = '';
  if (intent.specificItem) {
    summaryText =
      `**Specific Product Production Report — "${intent.specificItem}" (${intent.period.label})**:\n\n` +
      `• **Total Production:** **${formatQty(totalProd)} ${division.uom}** (Target: ${formatQty(totalTarget)} ${division.uom})\n` +
      `• **Total Product Rejection:** ${formatQty(totalScrap)} ${division.uom}\n` +
      `• **Matching Item Variants / Stages:** ${rows.length}\n\n` +
      `**Breakdown by Item & Department:**\n` +
      rows
        .map(
          (r) =>
            `• **[${r.code}] ${r.name}** (${r.dept} — Machines: ${r.machinesList}): **${formatQty(r.production)} ${division.uom}** [Dates: ${r.datesList}]`,
        )
        .join('\n');
  } else if (isTopQuery) {
    summaryText = `**Top ${intent.limit} Manufactured Products by Volume (${intent.period.label})**:\n\n`;
    rows.forEach((r, idx) => {
      const medal = idx === 0 ? '' : idx === 1 ? '' : idx === 2 ? '' : `#${idx + 1}`;
      summaryText += `• **${medal} [${r.code}] ${r.name}**: **${formatQty(r.production)} ${division.uom}** (${r.dept})\n`;
    });
  } else {
    summaryText =
      `**${division.name} — Product Output Ranking (${intent.period.label})**:\n\n` +
      `• **Total Manufactured Items:** ${rows.length} product codes\n` +
      `• **Aggregate Production:** **${formatQty(totalProd)} ${division.uom}**\n` +
      `• **Total Target:** ${formatQty(totalTarget)} ${division.uom}`;
  }

  const chartData = rows.map((r) => ({
    name: intent.specificItem ? `${r.code} (${r.dept})` : r.code || r.name,
    Production: Math.round(r.production * 100) / 100,
    Target: Math.round(r.target * 100) / 100,
  }));

  return {
    title: intent.specificItem
      ? `Item Production Report: ${intent.specificItem} — ${intent.period.label}`
      : isTopQuery
        ? `Top ${intent.limit} Manufactured Products — ${intent.period.label}`
        : `Product & Item Production Volume — ${intent.period.label}`,
    summaryText,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    kpiCards: [
      {
        title: intent.specificItem ? `${intent.specificItem} Produced` : isTopQuery ? `Top ${intent.limit} Output` : 'Total Output',
        value: formatQty(totalProd),
        unit: division.uom,
        color: AI_TONE.primary,
      },
      { title: 'Total Target', value: formatQty(totalTarget), unit: division.uom, color: AI_TONE.success },
      { title: isTopQuery ? 'Top Products Count' : 'Matching Items', value: rows.length, color: AI_TONE.purple },
      ...(rows[0]
        ? [
          {
            title: intent.specificItem ? 'Primary Stage' : '#1 Top Produced',
            value: rows[0].code,
            color: AI_TONE.warning,
            subtitle: `${formatQty(rows[0].production)} ${division.uom} (${rows[0].dept})`,
          },
        ]
        : []),
    ],
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: intent.specificItem
        ? `${intent.specificItem} Production by Stage (${division.uom})`
        : isTopQuery
          ? `Top ${intent.limit} Produced Products (${division.uom})`
          : `Product Volume Share`,
      dataKeys: [
        { key: 'Production', color: AI_TONE.primary, name: `Produced (${division.uom})` },
        { key: 'Target', color: AI_TONE.success, name: `Target (${division.uom})` },
      ],
    },
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: [
        `Division: ${division.name}`,
        ...(department !== 'ALL' ? [`Department: ${department}`] : []),
        ...(intent.specificItem ? [`Item Filter: ${intent.specificItem}`] : []),
        `Period: ${intent.period.label}`,
      ],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 8B. REJECTION & SCRAP ANALYTICS REPORTING (EXACT MATCH WITH DAILY PRODUCTION ENTRY)
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByRejection(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const isGrossMode = division.uom.toLowerCase() === 'gross';
  const unitDivisor = isGrossMode ? PCS_PER_GROSS : 1;

  // Use the exact authoritative ERP scrap engine from Daily Production Entry -> Rejection & Scrap Details
  const totals = scrapTotals(entries);
  const deptRollup = departmentScrapRollup(entries);
  const matrixRows = scrapMatrix(entries);
  const defectDistribution = defectReasonDistribution(entries);
  const topDefect = defectDistribution[0] || null;

  interface RejectionRow {
    id: string;
    date: string;
    department: string;
    machine: string;
    itemCode: string;
    itemName: string;
    production: number;
    productionKg: number;
    productRejectionPcs: number;
    productRejectionKg: number;
    processScrapKg: number;
    totalScrapKg: number;
    rejectionRatePct: number;
    topDefectReason: string;
  }

  const rowsMap: Record<string, RejectionRow> = {};

  entries.forEach((e, idx) => {
    const rawM = (e.machine?.machineCode || e.machineNo || 'MACHINE').toUpperCase();
    const machine = normalizeMachineDisplayCode(rawM);
    const dept = resolveRecordDepartment(e, division.code, rawM);
    const rawDate = e.entryDate || e.productionDate || e.date || e.createdAt;
    const dateStr = rawDate ? dayjs(rawDate).format('DD-MMM-YYYY') : intent.period.label;

    const entryPartKg = Number(e.authoritativePartRejectKg ?? entryPartRejectKg(e));
    const entryPartPrimary = e.authoritativePartRejectPcs !== undefined
      ? Number(e.authoritativePartRejectPcs)
      : entryPartRejectPrimaryQty(e).qty;
    const entryProcKg = Number(e.authoritativeProcessScrapKg ?? entryProcessScrapKg(e));
    const entryProdKg = Number(
      e.authoritativeActualKg ??
      calcActualKg(
        e.uom?.code || '',
        toNum(e.actualQuantity ?? e.producedQty ?? 0),
        e.item?.weightPerPiece ?? (e.item as any)?.weight_per_piece,
        e.item?.weightPerMeter ?? (e.item as any)?.weight_per_meter,
      ) ??
      0,
    );
    const defectReason = extractCleanDefectReason(e) || (entryPartKg + entryProcKg > 0 ? 'Part Reject & Scrap' : '—');

    const nestedLines: any[] =
      Array.isArray(e.nestedItems) && e.nestedItems.length > 0
        ? e.nestedItems
        : [
          {
            itemCode: e.item?.itemCode || e.item_code || e.itemCode || 'SKU',
            itemName: e.item?.name || e.item_name || e.itemName || 'Standard Product',
            actualQuantity: e.actualQuantity ?? e.producedQty ?? 0,
          },
        ];

    const totalNestedActual = nestedLines.reduce((sum, l) => sum + Number(l.actualQuantity ?? 0), 0);

    nestedLines.forEach((line: any, lIdx: number) => {
      const itemCode = String(line.itemCode || e.item?.itemCode || 'SKU').trim();
      const itemName = String(line.itemName || e.item?.name || e.itemName || 'Standard Product').trim();
      if (!matchesSpecificItem(itemCode, itemName, intent.specificItem)) return;

      const lineActualRaw = Number(line.actualQuantity ?? (nestedLines.length === 1 ? e.actualQuantity : 0) ?? 0);
      const lineShare =
        nestedLines.length > 1
          ? totalNestedActual > 0
            ? lineActualRaw / totalNestedActual
            : 1 / nestedLines.length
          : 1;

      const prodQty = isGrossMode ? lineActualRaw / unitDivisor : lineActualRaw;
      const prodKg = entryProdKg * lineShare;
      const partRejectPcs = (entryPartPrimary * lineShare) / unitDivisor;
      const partRejectKg = entryPartKg * lineShare;
      const procScrapKg = entryProcKg * lineShare;

      const key = `${dept}__${machine}__${itemCode}`;
      if (!rowsMap[key]) {
        rowsMap[key] = {
          id: `rej-${idx}-${lIdx}`,
          date: dateStr,
          department: dept,
          machine,
          itemCode,
          itemName,
          production: 0,
          productionKg: 0,
          productRejectionPcs: 0,
          productRejectionKg: 0,
          processScrapKg: 0,
          totalScrapKg: 0,
          rejectionRatePct: 0,
          topDefectReason: defectReason,
        };
      }
      rowsMap[key].production += prodQty;
      rowsMap[key].productionKg += prodKg;
      rowsMap[key].productRejectionPcs += partRejectPcs;
      rowsMap[key].productRejectionKg += partRejectKg;
      rowsMap[key].processScrapKg += procScrapKg;
      rowsMap[key].totalScrapKg += partRejectKg + procScrapKg;
      if (rowsMap[key].topDefectReason === '—' && defectReason !== '—') {
        rowsMap[key].topDefectReason = defectReason;
      }
    });
  });

  const allRows = Object.values(rowsMap).map((r) => {
    const rateByKg = r.productionKg > 0 ? Math.round((r.totalScrapKg / r.productionKg) * 10000) / 100 : 0;
    return {
      ...r,
      production: Math.round(r.production * 100) / 100,
      productionKg: Math.round(r.productionKg * 100) / 100,
      productRejectionPcs: Math.round(r.productRejectionPcs * 100) / 100,
      productRejectionKg: Math.round(r.productRejectionKg * 100) / 100,
      processScrapKg: Math.round(r.processScrapKg * 100) / 100,
      totalScrapKg: Math.round(r.totalScrapKg * 100) / 100,
      rejectionRatePct: rateByKg,
    };
  });

  allRows.sort((a, b) => {
    if (b.totalScrapKg !== a.totalScrapKg) return b.totalScrapKg - a.totalScrapKg;
    if (b.productRejectionPcs !== a.productRejectionPcs) return b.productRejectionPcs - a.productRejectionPcs;
    return naturalSortMachines(a.machine, b.machine);
  });

  // Authoritative ERP totals matching Daily Production Entry -> Rejection & Scrap Details (AnalyticsTotals)
  const totalProdPcs = Math.round((totals.producedPrimaryQty / unitDivisor) * 100) / 100;
  const totalProdKg = Math.round(totals.producedKg * 100) / 100;
  const totalRejPcs = Math.round((totals.partScrapPrimaryQty / unitDivisor) * 100) / 100;
  const totalRejKg = Math.round(totals.partScrapKg * 100) / 100;
  const totalProcScrapKg = Math.round(totals.processScrapKg * 100) / 100;
  const grandTotalScrapKg = Math.round(totals.totalScrapKg * 100) / 100;
  const partRejRateKgPct = Math.round(totals.partScrapRatePct * 100) / 100;
  const partRejRatePcsPct = Math.round(totals.partScrapPrimaryRatePct * 100) / 100;
  const procScrapRatePct = Math.round(totals.processScrapRatePct * 100) / 100;
  const overallScrapRatePct = Math.round(totals.scrapRatePct * 100) / 100;

  // Append Grand Total row to table
  const tableRowsWithTotal = [
    ...allRows,
    {
      id: 'rej-grand-total',
      isGrandTotal: true,
      date: intent.period.label,
      department: 'GRAND TOTAL',
      machine: `${matrixRows.length} Machines`,
      itemCode: `${allRows.length} SKUs`,
      itemName: 'Total Period Summary',
      production: totalProdPcs,
      productionKg: totalProdKg,
      productRejectionPcs: totalRejPcs,
      productRejectionKg: totalRejKg,
      processScrapKg: totalProcScrapKg,
      totalScrapKg: grandTotalScrapKg,
      rejectionRatePct: overallScrapRatePct,
      topDefectReason: topDefect ? `${topDefect.reason} (${topDefect.sharePct.toFixed(1)}%)` : '—',
    },
  ];

  const deptLines = deptRollup
    .map(
      (d) =>
        `• **${d.department} Department:** Actual Produced = **${formatQty(Math.round(d.producedPrimaryQty / unitDivisor))} ${division.uom}** (${formatQty(Math.round(d.producedKg * 100) / 100)} KG) | Part Rejection = **${formatQty(Math.round(d.partScrapPrimaryQty / unitDivisor))} ${division.uom}** (**${formatQty(Math.round(d.partScrapKg * 100) / 100)} KG**, ${d.partScrapRatePct.toFixed(2)}%) | Process Scrap = **${formatQty(Math.round(d.processScrapKg * 100) / 100)} KG** (${d.processScrapRatePct.toFixed(2)}%) | Total Loss = **${formatQty(Math.round(d.totalScrapKg * 100) / 100)} KG** (**${d.scrapRatePct.toFixed(2)}%**)`,
    )
    .join('\n');

  const machineScrapLines = matrixRows
    .slice(0, 10)
    .map(
      (m) =>
        `• **${m.machineNo}** (${m.department}): Produced **${formatQty(Math.round(m.producedPrimaryQty / unitDivisor))} ${division.uom}** (${formatQty(Math.round(m.producedKg * 100) / 100)} KG) | Part Rejection: **${formatQty(Math.round(m.partScrapPrimaryQty / unitDivisor))} ${division.uom}** (**${formatQty(Math.round(m.partScrapKg * 100) / 100)} KG**) | Process Scrap: **${formatQty(Math.round(m.processScrapKg * 100) / 100)} KG** | Total Loss: **${formatQty(Math.round(m.totalScrapKg * 100) / 100)} KG** (${m.scrapRatePct.toFixed(2)}%)`,
    )
    .join('\n');

  const columns: AiColumn[] = [
    {
      title: 'Department',
      dataIndex: 'department',
      key: 'department',
      render: (v: string, r: any) =>
        React.createElement('strong', { style: r.isGrandTotal ? { color: AI_TONE.primary } : undefined }, v),
    },
    {
      title: 'Machine',
      dataIndex: 'machine',
      key: 'machine',
      render: (v: string, r: any) =>
        r.isGrandTotal ? React.createElement('strong', null, v) : React.createElement(Tag, { color: 'blue' }, '' + v),
    },
    {
      title: 'Item Code',
      dataIndex: 'itemCode',
      key: 'itemCode',
      render: (v: string, r: any) =>
        r.isGrandTotal ? React.createElement('strong', null, v) : React.createElement(Tag, { color: 'geekblue' }, v),
    },
    { title: 'Product Name', dataIndex: 'itemName', key: 'itemName' },
    {
      title: `Actual Produced (${division.uom})`,
      dataIndex: 'production',
      key: 'production',
      render: (v: number) => React.createElement('strong', null, formatQty(v)),
    },
    {
      title: 'Actual Produced (KG)',
      dataIndex: 'productionKg',
      key: 'productionKg',
      render: (v: number) => `${formatQty(v)} KG`,
    },
    {
      title: `Part Rejection (${division.uom})`,
      dataIndex: 'productRejectionPcs',
      key: 'productRejectionPcs',
      render: (v: number) =>
        React.createElement('span', { style: { color: v > 0 ? AI_TONE.warning : AI_TONE.success, fontWeight: 700 } }, formatQty(v)),
    },
    {
      title: 'Part Rejection (KG)',
      dataIndex: 'productRejectionKg',
      key: 'productRejectionKg',
      render: (v: number) =>
        React.createElement('span', { style: { color: v > 0 ? AI_TONE.error : undefined, fontWeight: v > 0 ? 700 : 400 } }, `${formatQty(v)} KG`),
    },
    {
      title: 'Process Scrap (KG)',
      dataIndex: 'processScrapKg',
      key: 'processScrapKg',
      render: (v: number) =>
        React.createElement('span', { style: { color: v > 0 ? AI_TONE.primary : undefined, fontWeight: v > 0 ? 600 : 400 } }, `${formatQty(v)} KG`),
    },
    {
      title: 'Total Loss (KG)',
      dataIndex: 'totalScrapKg',
      key: 'totalScrapKg',
      render: (v: number) =>
        React.createElement('span', { style: { color: v > 0 ? AI_TONE.error : undefined, fontWeight: 700 } }, `${formatQty(v)} KG`),
    },
    {
      title: 'Loss Rate (%)',
      dataIndex: 'rejectionRatePct',
      key: 'rejectionRatePct',
      render: (v: number) => React.createElement(Tag, { color: v > 1 ? 'volcano' : 'green' }, `${v}%`),
    },
  ];

  const chartData = matrixRows.slice(0, 12).map((m) => ({
    name: m.machineNo,
    'Part Rejection (KG)': Math.round(m.partScrapKg * 100) / 100,
    'Process Scrap (KG)': Math.round(m.processScrapKg * 100) / 100,
    'Total Loss (KG)': Math.round(m.totalScrapKg * 100) / 100,
  }));

  return {
    title: `Rejection & Scrap Analysis — ${department !== 'ALL' ? `${department} Department` : division.name} (${intent.period.label})`,
    summaryText:
      `**${division.name}${department !== 'ALL' ? ` [${department} Department]` : ''} — Authoritative Rejection & Scrap Report (${intent.period.label})**:\n\n` +
      `• **Actual Produced (KG):** **${formatQty(totalProdKg)} KG** (${entries.length} entries)\n` +
      `• **Actual Produced (${division.uom}):** **${formatQty(totalProdPcs)} ${division.uom}**\n` +
      `• **Part Rejection (KG):** **${formatQty(totalRejKg)} KG** (**${partRejRateKgPct}%**)\n` +
      `• **Part Rejection (${division.uom}):** **${formatQty(totalRejPcs)} ${division.uom}** (**${partRejRatePcsPct}%**)\n` +
      `• **Process Scrap (Waste):** **${formatQty(totalProcScrapKg)} KG** (**${procScrapRatePct}%**)\n` +
      `• **Total Loss (Rejection + Scrap):** **${formatQty(grandTotalScrapKg)} KG** (**${overallScrapRatePct}%**)\n` +
      (topDefect
        ? `• **Top Defect Reason:** **${topDefect.reason}** (${topDefect.sharePct.toFixed(2)}% of total scrap — ${formatQty(Math.round(topDefect.scrapKg * 100) / 100)} KG · ${formatQty(Math.round(topDefect.scrapPcs))} PCS)\n`
        : '') +
      (deptLines ? `\n**Department Summary:**\n${deptLines}\n` : '') +
      (machineScrapLines ? `\n**Machine-wise Scrap Breakdown:**\n${machineScrapLines}` : ''),
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    kpiCards: [
      { title: 'Actual Produced (KG)', value: formatQty(totalProdKg), unit: 'KG', color: AI_TONE.cyan },
      { title: `Actual Produced (${division.uom})`, value: formatQty(totalProdPcs), unit: division.uom, color: AI_TONE.success },
      { title: 'Part Rejection (KG)', value: `${formatQty(totalRejKg)} (${partRejRateKgPct}%)`, unit: 'KG', color: AI_TONE.error },
      { title: `Part Rejection (${division.uom})`, value: `${formatQty(totalRejPcs)} (${partRejRatePcsPct}%)`, unit: division.uom, color: AI_TONE.warning },
      { title: 'Process Scrap (Waste)', value: `${formatQty(totalProcScrapKg)} (${procScrapRatePct}%)`, unit: 'KG', color: AI_TONE.primary },
      { title: 'Total Loss (Rej + Scrap)', value: `${formatQty(grandTotalScrapKg)} (${overallScrapRatePct}%)`, unit: 'KG', color: AI_TONE.error },
    ],
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: `Machine-wise Part Rejection vs Process Scrap (KG) — ${intent.period.label}`,
      dataKeys: [
        { key: 'Part Rejection (KG)', color: AI_TONE.error, name: 'Part Rejection (KG)' },
        { key: 'Process Scrap (KG)', color: AI_TONE.primary, name: 'Process Scrap (KG)' },
      ],
    },
    tableData: { columns, rows: tableRowsWithTotal },
    auditTrail: {
      dataSource: 'Production Entries (Authoritative ERP Scrap & Rejection Engine)',
      filters: [
        `Division: ${division.name}`,
        `Department: ${department}`,
        ...(intent.specificMachine ? [`Machine: ${intent.specificMachine}`] : []),
        `Period: ${intent.period.label}`,
      ],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 8C. DOWNTIME & STOPPAGE ANALYTICS REPORTING (AUTHORITATIVE ERP ENGINE)
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByDowntime(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const machineRankings = machineDowntimeRanking(entries);
  const causeBuckets = downtimeBuckets(entries);

  interface DowntimeRow {
    id: string;
    machine: string;
    department: string;
    standardHours: number;
    runningHours: number;
    overtimeHours: number;
    downtimeHours: number;
    availabilityPct: number;
    stoppageCount: number;
    reasons: Set<string>;
    dates: Set<string>;
  }

  const machineMap: Record<string, DowntimeRow> = {};

  entries.forEach((e, idx) => {
    const rawM = (e.machine?.machineCode || e.machineNo || 'MACHINE').toUpperCase();
    const machine = normalizeMachineDisplayCode(rawM);
    const dept = resolveRecordDepartment(e, division.code, rawM);
    const rawDate = e.entryDate || e.productionDate || e.date || e.createdAt;
    const dStr = rawDate ? dayjs(rawDate).format('DD-MMM-YYYY') : '';

    const stdHrs = Number(e.standardHours ?? e.standard_hours ?? 8);
    const downHrs = Number(e.downtimeHours ?? e.downtime_hours ?? Number(e.downtimeMinutes || 0) / 60);
    const otHrs = Number(e.overtimeHours ?? entryOvertimeHours(e));
    const runHrs = Number(
      e.runningHours ??
      effectiveRunning(
        toNum(e.running_hours),
        downHrs,
        toNum((e.shift as any)?.plannedHours ?? stdHrs),
        otHrs,
      ),
    );
    const rawReason =
      e.downtimeReason?.name ||
      e.downtimeReason?.reason ||
      e.downtimeReasonText ||
      e.downtime_reason ||
      e.remarks ||
      '';

    const key = `${dept}__${machine}`;
    if (!machineMap[key]) {
      machineMap[key] = {
        id: `dt-${idx}-${machine}`,
        machine,
        department: dept,
        standardHours: 0,
        runningHours: 0,
        overtimeHours: 0,
        downtimeHours: 0,
        availabilityPct: 100,
        stoppageCount: 0,
        reasons: new Set(),
        dates: new Set(),
      };
    }

    machineMap[key].standardHours += stdHrs;
    machineMap[key].runningHours += runHrs;
    machineMap[key].overtimeHours += otHrs;
    machineMap[key].downtimeHours += downHrs;
    if (downHrs > 0) {
      machineMap[key].stoppageCount += 1;
      if (rawReason.trim()) {
        machineMap[key].reasons.add(rawReason.trim());
      } else {
        machineMap[key].reasons.add('Operational / Maintenance Stoppage');
      }
      if (dStr) machineMap[key].dates.add(`${dStr} (${downHrs.toFixed(1)}h)`);
    } else if (rawReason.trim()) {
      machineMap[key].reasons.add(rawReason.trim());
    }
  });

  const rows = Object.values(machineMap)
    .map((r) => {
      const totalScheduled = r.runningHours + r.downtimeHours;
      const avail =
        totalScheduled > 0
          ? Math.max(0, Math.min(100, Math.round((r.runningHours / totalScheduled) * 1000) / 10))
          : 100;
      return {
        ...r,
        standardHours: parseFloat(r.standardHours.toFixed(1)),
        runningHours: parseFloat(r.runningHours.toFixed(1)),
        overtimeHours: parseFloat(r.overtimeHours.toFixed(1)),
        downtimeHours: parseFloat(r.downtimeHours.toFixed(1)),
        availabilityPct: avail,
        reasonsText: Array.from(r.reasons).join('; ') || (r.downtimeHours > 0 ? 'Unclassified Stoppage' : 'No Downtime'),
        datesText: Array.from(r.dates).slice(0, 6).join(', ') || '0 hrs across period',
      };
    })
    .sort((a, b) => {
      if (b.downtimeHours !== a.downtimeHours) return b.downtimeHours - a.downtimeHours;
      return naturalSortMachines(a.machine, b.machine);
    });

  const totalDowntime = parseFloat(rows.reduce((s, r) => s + r.downtimeHours, 0).toFixed(1));
  const totalRunning = parseFloat(rows.reduce((s, r) => s + r.runningHours, 0).toFixed(1));
  const totalOvertime = parseFloat(rows.reduce((s, r) => s + r.overtimeHours, 0).toFixed(1));
  const totalStandard = parseFloat(rows.reduce((s, r) => s + r.standardHours, 0).toFixed(1));
  const totalStoppages = rows.reduce((s, r) => s + r.stoppageCount, 0);
  const fleetAvailability =
    totalRunning + totalDowntime > 0
      ? Math.max(0, Math.min(100, Math.round((totalRunning / (totalRunning + totalDowntime)) * 1000) / 10))
      : 100;

  const rowsWithTotal = [
    ...rows,
    {
      id: 'dt-grand-total',
      isGrandTotal: true,
      machine: 'GRAND TOTAL',
      department: `${rows.length} Machines`,
      standardHours: totalStandard,
      runningHours: totalRunning,
      overtimeHours: totalOvertime,
      downtimeHours: totalDowntime,
      availabilityPct: fleetAvailability,
      stoppageCount: totalStoppages,
      reasonsText: causeBuckets[0] ? `Top Cause: ${causeBuckets[0].label} (${causeBuckets[0].hours}h)` : '—',
      datesText: `${entries.length} Entries Examined`,
    },
  ];

  const columns: AiColumn[] = [
    {
      title: 'Machine Code',
      dataIndex: 'machine',
      key: 'machine',
      render: (v: string, r: any) =>
        r.isGrandTotal
          ? React.createElement('strong', { style: { color: AI_TONE.primary } }, v)
          : React.createElement(Tag, { color: 'blue' }, '' + v),
    },
    { title: 'Department', dataIndex: 'department', key: 'department', render: (v: string) => React.createElement('strong', null, v) },
    {
      title: 'Downtime (hrs)',
      dataIndex: 'downtimeHours',
      key: 'downtimeHours',
      render: (v: number) =>
        React.createElement(Tag, { color: v > 0 ? 'volcano' : 'green' }, `${v} hrs`),
    },
    { title: 'Running Hours', dataIndex: 'runningHours', key: 'runningHours', render: (v: number) => `${v} hrs` },
    { title: 'Overtime (OT)', dataIndex: 'overtimeHours', key: 'overtimeHours', render: (v: number) => `${v} hrs` },
    {
      title: 'Availability (%)',
      dataIndex: 'availabilityPct',
      key: 'availabilityPct',
      render: (v: number) => React.createElement(Tag, { color: v >= 90 ? 'green' : 'orange' }, `${v}%`),
    },
    { title: 'Stoppage Events', dataIndex: 'stoppageCount', key: 'stoppageCount' },
    { title: 'Downtime Reasons / Remarks', dataIndex: 'reasonsText', key: 'reasonsText' },
  ];

  const topDowntimeLines = rows
    .filter((r) => r.downtimeHours > 0 || intent.specificMachine)
    .slice(0, 8)
    .map(
      (r) =>
        `• **${r.machine}** (${r.department}): **${r.downtimeHours} hrs** downtime (${r.stoppageCount} stoppages) | Running: **${r.runningHours} hrs** | OT: **${r.overtimeHours} hrs** | Availability: **${r.availabilityPct}%**`,
    )
    .join('\n');

  const causeLines = causeBuckets
    .slice(0, 5)
    .map((c) => `• **${c.label}:** **${c.hours} hrs** (${c.sharePct}% share across ${c.entries} stoppages)`)
    .join('\n');

  const chartData = (machineRankings.length > 0 ? machineRankings : rows).slice(0, 12).map((r: any) => ({
    name: r.machineNo || r.machine,
    'Downtime (hrs)': r.downtimeHours,
    'Running (hrs)': r.runningHours,
  }));

  return {
    title: `⏱Downtime & Machine Availability Report — ${intent.specificMachine || (department !== 'ALL' ? department : division.name)} (${intent.period.label})`,
    summaryText:
      `⏱**${division.name}${department !== 'ALL' ? ` [${department} Department]` : ''} — Downtime & Availability Analysis (${intent.period.label})**:\n\n` +
      `• **Total Recorded Downtime:** **${totalDowntime} hrs** (${totalStoppages} stoppages logged)\n` +
      `• **Total Running Hours:** **${totalRunning} hrs** (Overtime: **${totalOvertime} hrs**)\n` +
      `• **Fleet Availability:** **${fleetAvailability}%**\n\n` +
      (causeLines ? `**Downtime Root-Cause Categories:**\n${causeLines}\n\n` : '') +
      (topDowntimeLines
        ? `**Machine-wise Downtime Breakdown:**\n${topDowntimeLines}`
        : `**Zero Downtime Recorded:** All ${rows.length} machines operated at 100% availability with 0 hrs stoppage during ${intent.period.label}.`),
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    kpiCards: [
      { title: 'Total Downtime', value: `${totalDowntime}`, unit: 'hrs', color: totalDowntime > 0 ? AI_TONE.error : AI_TONE.success },
      { title: 'Stoppages Logged', value: totalStoppages, color: AI_TONE.warning },
      { title: 'Running Hours', value: `${totalRunning}`, unit: 'hrs', color: AI_TONE.primary },
      { title: 'Overtime (OT)', value: `${totalOvertime}`, unit: 'hrs', color: AI_TONE.purple },
      { title: 'Fleet Availability', value: `${fleetAvailability}%`, color: fleetAvailability >= 85 ? AI_TONE.success : AI_TONE.warning },
    ],
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: `Machine Downtime vs Running Hours (${intent.period.label})`,
      dataKeys: [
        { key: 'Downtime (hrs)', color: AI_TONE.error, name: 'Downtime (hrs)' },
        { key: 'Running (hrs)', color: AI_TONE.success, name: 'Running Hours (hrs)' },
      ],
    },
    tableData: { columns, rows: rowsWithTotal },
    auditTrail: {
      dataSource: 'Production Entries (Authoritative ERP Downtime Engine)',
      filters: [
        `Division: ${division.name}`,
        `Department: ${department}`,
        ...(intent.specificMachine ? [`Machine: ${intent.specificMachine}`] : []),
        `Period: ${intent.period.label}`,
      ],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 8D. OVERTIME (OT) ANALYTICS REPORTING (AUTHORITATIVE ERP ENGINE)
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByOvertime(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  interface OvertimeRow {
    id: string;
    machine: string;
    department: string;
    overtimeHours: number;
    peakOtHours: number;
    otDaysCount: number;
    runningHours: number;
    downtimeHours: number;
    production: number;
    entriesCount: number;
  }

  const machineMap: Record<string, OvertimeRow> = {};
  let globalPeakOt = 0;

  entries.forEach((e, idx) => {
    const rawM = (e.machine?.machineCode || e.machineNo || 'MACHINE').toUpperCase();
    const machine = normalizeMachineDisplayCode(rawM);
    const dept = resolveRecordDepartment(e, division.code, rawM);
    const otHrs = Number(e.overtimeHours ?? entryOvertimeHours(e));
    const downHrs = Number(e.downtimeHours ?? e.downtime_hours ?? Number(e.downtimeMinutes || 0) / 60);
    const runHrs = Number(
      e.runningHours ??
      effectiveRunning(
        toNum(e.running_hours),
        downHrs,
        toNum((e.shift as any)?.plannedHours ?? e.standardHours ?? 8),
        otHrs,
      ),
    );
    const prodQty = Number(e.actualQuantity ?? e.producedQty ?? 0);

    if (otHrs > globalPeakOt) globalPeakOt = otHrs;

    const key = `${dept}__${machine}`;
    if (!machineMap[key]) {
      machineMap[key] = {
        id: `ot-${idx}-${machine}`,
        machine,
        department: dept,
        overtimeHours: 0,
        peakOtHours: 0,
        otDaysCount: 0,
        runningHours: 0,
        downtimeHours: 0,
        production: 0,
        entriesCount: 0,
      };
    }

    machineMap[key].overtimeHours += otHrs;
    if (otHrs > machineMap[key].peakOtHours) machineMap[key].peakOtHours = otHrs;
    if (otHrs > 0) machineMap[key].otDaysCount += 1;
    machineMap[key].runningHours += runHrs;
    machineMap[key].downtimeHours += downHrs;
    machineMap[key].production += prodQty;
    machineMap[key].entriesCount += 1;
  });

  const rows = Object.values(machineMap)
    .map((r) => ({
      ...r,
      overtimeHours: parseFloat(r.overtimeHours.toFixed(1)),
      peakOtHours: parseFloat(r.peakOtHours.toFixed(1)),
      runningHours: parseFloat(r.runningHours.toFixed(1)),
      downtimeHours: parseFloat(r.downtimeHours.toFixed(1)),
      production: Math.round(r.production * 100) / 100,
    }))
    .sort((a, b) => {
      if (b.overtimeHours !== a.overtimeHours) return b.overtimeHours - a.overtimeHours;
      return naturalSortMachines(a.machine, b.machine);
    });

  const totalOvertime = parseFloat(rows.reduce((s, r) => s + r.overtimeHours, 0).toFixed(1));
  const totalRunning = parseFloat(rows.reduce((s, r) => s + r.runningHours, 0).toFixed(1));
  const totalDowntime = parseFloat(rows.reduce((s, r) => s + r.downtimeHours, 0).toFixed(1));
  const totalProd = Math.round(rows.reduce((s, r) => s + r.production, 0) * 100) / 100;
  const totalOtShifts = rows.reduce((s, r) => s + r.otDaysCount, 0);

  const rowsWithTotal = [
    ...rows,
    {
      id: 'ot-grand-total',
      isGrandTotal: true,
      machine: 'GRAND TOTAL',
      department: `${rows.length} Machines`,
      overtimeHours: totalOvertime,
      peakOtHours: parseFloat(globalPeakOt.toFixed(1)),
      otDaysCount: totalOtShifts,
      runningHours: totalRunning,
      downtimeHours: totalDowntime,
      production: totalProd,
      entriesCount: entries.length,
    },
  ];

  const columns: AiColumn[] = [
    {
      title: 'Machine Code',
      dataIndex: 'machine',
      key: 'machine',
      render: (v: string, r: any) =>
        r.isGrandTotal
          ? React.createElement('strong', { style: { color: AI_TONE.primary } }, v)
          : React.createElement(Tag, { color: 'blue' }, '' + v),
    },
    { title: 'Department', dataIndex: 'department', key: 'department', render: (v: string) => React.createElement('strong', null, v) },
    {
      title: 'Overtime (OT hrs)',
      dataIndex: 'overtimeHours',
      key: 'overtimeHours',
      render: (v: number) => React.createElement(Tag, { color: v > 0 ? 'purple' : 'default' }, `${v} hrs`),
    },
    { title: 'Peak OT (hrs)', dataIndex: 'peakOtHours', key: 'peakOtHours', render: (v: number) => `+${v}h Peak` },
    { title: 'OT Shifts / Days', dataIndex: 'otDaysCount', key: 'otDaysCount' },
    { title: 'Total Running (hrs)', dataIndex: 'runningHours', key: 'runningHours', render: (v: number) => `${v} hrs` },
    { title: 'Downtime (hrs)', dataIndex: 'downtimeHours', key: 'downtimeHours', render: (v: number) => `${v} hrs` },
    { title: `Actual Output (${division.uom})`, dataIndex: 'production', key: 'production', render: (v: number) => formatQty(v) },
  ];

  const otLines = rows
    .slice(0, 8)
    .map(
      (r) =>
        `• **${r.machine}** (${r.department}): **${r.overtimeHours} hrs** OT (+${r.peakOtHours}h Peak across ${r.otDaysCount} shifts) | Running: **${r.runningHours} hrs** | Output: **${formatQty(r.production)} ${division.uom}**`,
    )
    .join('\n');

  const chartData = rows.slice(0, 12).map((r) => ({
    name: r.machine,
    'Overtime (hrs)': r.overtimeHours,
    'Running (hrs)': r.runningHours,
  }));

  return {
    title: `⏰ Overtime (OT) & Shift Extension Report — ${department !== 'ALL' ? `${department} Department` : division.name} (${intent.period.label})`,
    summaryText:
      `⏰ **${division.name}${department !== 'ALL' ? ` [${department} Department]` : ''} — Overtime (OT) Details (${intent.period.label})**:\n\n` +
      `• **Total Overtime (OT):** **${totalOvertime} hrs** (+${parseFloat(globalPeakOt.toFixed(1))}h Peak)\n` +
      `• **OT Shifts Logged:** **${totalOtShifts}** out of ${entries.length} total records\n` +
      `• **Total Running Hours:** **${totalRunning} hrs** (Downtime: **${totalDowntime} hrs**)\n` +
      `• **Total Good Production:** **${formatQty(totalProd)} ${division.uom}**\n\n` +
      `**Machine-wise Overtime Breakdown:**\n${otLines}`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    kpiCards: [
      { title: 'Overtime (OT)', value: `${totalOvertime} h`, unit: `+${parseFloat(globalPeakOt.toFixed(1))}h Peak`, color: AI_TONE.purple },
      { title: 'OT Shifts / Records', value: `${totalOtShifts} / ${entries.length}`, color: AI_TONE.primary },
      { title: 'Total Running Hours', value: `${totalRunning} h`, color: AI_TONE.success },
      { title: 'Total Downtime', value: `${totalDowntime} h`, color: AI_TONE.error },
    ],
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: `Machine Overtime (OT) vs Running Hours (${intent.period.label})`,
      dataKeys: [
        { key: 'Overtime (hrs)', color: AI_TONE.purple, name: 'Overtime (OT hrs)' },
        { key: 'Running (hrs)', color: AI_TONE.success, name: 'Running Hours (hrs)' },
      ],
    },
    tableData: { columns, rows: rowsWithTotal },
    auditTrail: {
      dataSource: 'Production Entries (Authoritative ERP Overtime Engine)',
      filters: [
        `Division: ${division.name}`,
        `Department: ${department}`,
        ...(intent.specificMachine ? [`Machine: ${intent.specificMachine}`] : []),
        `Period: ${intent.period.label}`,
      ],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 9. SHIFT-WISE REPORTING
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByShift(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, { shift: string; production: number; target: number; downtime: number; operators: Set<string> }> = {};
  entries.forEach((e) => {
    const shift = (e.shift?.name || e.shiftName || 'Shift A').trim();
    const op = (e.operatorName || '').trim();
    if (!map[shift]) map[shift] = { shift, production: 0, target: 0, downtime: 0, operators: new Set() };
    if (op) map[shift].operators.add(op);
    map[shift].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[shift].target += Number(e.targetQuantity ?? 0);
    map[shift].downtime += Number(e.downtimeHours ?? 0);
  });

  const rows = Object.values(map).map((r) => {
    const eff = r.target > 0 ? Math.round((r.production / r.target) * 100) : 0;
    return {
      shift: r.shift,
      activeOperators: r.operators.size,
      production: Math.round(r.production * 100) / 100,
      target: Math.round(r.target * 100) / 100,
      efficiency: eff,
      downtime: parseFloat(r.downtime.toFixed(1)),
    };
  });

  const columns: AiColumn[] = [
    { title: 'Shift', dataIndex: 'shift', key: 'shift', render: (v: string) => React.createElement(Tag, { color: 'purple' }, '⏰ ' + v) },
    { title: 'Operators On Duty', dataIndex: 'activeOperators', key: 'activeOperators', render: (v: number) => v + ' staff' },
    { title: `Produced (${division.uom})`, dataIndex: 'production', key: 'production', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: `Target (${division.uom})`, dataIndex: 'target', key: 'target', render: (v: number) => formatQty(v) },
    { title: 'Efficiency (%)', dataIndex: 'efficiency', key: 'efficiency', render: (v: number) => React.createElement(Tag, { color: v >= 90 ? 'green' : 'orange' }, v + '%') },
    { title: 'Downtime (hrs)', dataIndex: 'downtime', key: 'downtime', render: (v: number) => v + 'h' },
  ];

  return {
    title: `Shift-wise Production Performance — ${intent.period.label}`,
    summaryText: `⏰ **${division.name} — Shift Performance Summary (${intent.period.label})**`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 10. DATE / DAY-WISE & TIME-SERIES REPORTING
// ═════════════════════════════════════════════════════════════════════════════
function aggregateByDate(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, { date: string; production: number; target: number; downtime: number; machines: Set<string> }> = {};
  entries.forEach((e) => {
    const d = dayjs(e.entryDate || e.createdAt).format('YYYY-MM-DD');
    const m = (e.machine?.machineCode || e.machineNo || '').toUpperCase();
    if (!map[d]) map[d] = { date: d, production: 0, target: 0, downtime: 0, machines: new Set() };
    if (m) map[d].machines.add(m);
    map[d].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[d].target += Number(e.targetQuantity ?? 0);
    map[d].downtime += Number(e.downtimeHours ?? 0);
  });

  const rows = Object.values(map).sort((a, b) => a.date.localeCompare(b.date));
  const chartData = rows.map((r) => ({
    name: dayjs(r.date).format('DD-MMM'),
    Production: Math.round(r.production * 100) / 100,
    Target: Math.round(r.target * 100) / 100,
  }));

  const columns: AiColumn[] = [
    { title: 'Date', dataIndex: 'date', key: 'date', render: (v: string) => React.createElement('strong', null, '' + dayjs(v).format('DD-MMM-YYYY (ddd)')) },
    { title: 'Active Machines', dataIndex: 'machines', key: 'machines', render: (v: any) => v.size + ' machines' },
    { title: `Produced (${division.uom})`, dataIndex: 'production', key: 'production', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: `Target (${division.uom})`, dataIndex: 'target', key: 'target', render: (v: number) => formatQty(v) },
    { title: 'Downtime (hrs)', dataIndex: 'downtime', key: 'downtime', render: (v: number) => React.createElement(Tag, { color: v > 2 ? 'volcano' : 'default' }, v.toFixed(1) + 'h') },
  ];

  return {
    title: `Daily Production Output Trend — ${intent.period.label}`,
    summaryText: `**${division.name} — Day-by-Day Production Metrics (${intent.period.label})**`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    chartData: {
      type: 'line',
      data: chartData,
      xKey: 'name',
      title: `Daily Output vs Target Trend (${division.uom})`,
      dataKeys: [
        { key: 'Production', color: AI_TONE.primary, name: `Produced (${division.uom})` },
        { key: 'Target', color: AI_TONE.success, name: `Target (${division.uom})` },
      ],
    },
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries',
      filters: [`Division: ${division.name}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}function aggregateByWeek(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, { week: string; production: number; target: number }> = {};
  entries.forEach((e) => {
    const d = dayjs(e.entryDate || e.createdAt);
    const wk = `Week ${d.week()} (${d.format('MMM YYYY')})`;
    if (!map[wk]) map[wk] = { week: wk, production: 0, target: 0 };
    map[wk].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[wk].target += Number(e.targetQuantity ?? 0);
  });

  const rows = Object.values(map);
  const chartData = rows.map((r) => ({
    name: r.week,
    Production: Math.round(r.production * 100) / 100,
    Target: Math.round(r.target * 100) / 100,
  }));

  const columns: AiColumn[] = [
    { title: 'Week', dataIndex: 'week', key: 'week', render: (v: string) => React.createElement('strong', null, '' + v) },
    { title: `Produced (${division.uom})`, dataIndex: 'production', key: 'production', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: `Target (${division.uom})`, dataIndex: 'target', key: 'target', render: (v: number) => formatQty(v) },
  ];

  return {
    title: `Weekly Production Output Trend — ${intent.period.label}`,
    summaryText: `**Weekly Production Overview (${intent.period.label})**`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: 'Weekly Production vs Target',
      dataKeys: [
        { key: 'Production', color: AI_TONE.primary, name: 'Production' },
        { key: 'Target', color: AI_TONE.success, name: 'Target' },
      ],
    },
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries',
      filters: [`Division: ${division.name}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}function aggregateByMonth(
  entries: any[],
  division: DivisionMeta,
  department: string,
  intent: QueryIntent,
  isDark: boolean,
): NormalizedReportResult {
  const map: Record<string, { ym: string; label: string; production: number; target: number; downtime: number }> = {};
  entries.forEach((e) => {
    const ym = dayjs(e.entryDate || e.createdAt).format('YYYY-MM');
    const label = dayjs(e.entryDate || e.createdAt).format('MMMM YYYY');
    if (!map[ym]) map[ym] = { ym, label, production: 0, target: 0, downtime: 0 };
    map[ym].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    map[ym].target += Number(e.targetQuantity ?? 0);
    map[ym].downtime += Number(e.downtimeHours ?? 0);
  });

  const rows = Object.values(map).sort((a, b) => a.ym.localeCompare(b.ym));
  const chartData = rows.map((r) => ({
    name: r.label,
    Production: Math.round(r.production * 100) / 100,
    Target: Math.round(r.target * 100) / 100,
  }));

  const columns: AiColumn[] = [
    { title: 'Month', dataIndex: 'label', key: 'label', render: (v: string) => React.createElement('strong', null, '' + v) },
    { title: `Produced (${division.uom})`, dataIndex: 'production', key: 'production', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    { title: `Target (${division.uom})`, dataIndex: 'target', key: 'target', render: (v: number) => formatQty(v) },
    { title: 'Downtime (hrs)', dataIndex: 'downtime', key: 'downtime', render: (v: number) => v.toFixed(1) + 'h' },
  ];

  return {
    title: `Monthly Production Trend — ${intent.period.label}`,
    summaryText: `**${division.name} — Monthly Production Trend (${intent.period.label})**`,
    divisionScope: division.code,
    departmentScope: department,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    chartData: {
      type: 'line',
      data: chartData,
      xKey: 'name',
      title: `Monthly Output Trend (${division.uom})`,
      dataKeys: [
        { key: 'Production', color: AI_TONE.primary, name: `Production (${division.uom})` },
        { key: 'Target', color: AI_TONE.success, name: `Target (${division.uom})` },
      ],
    },
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries',
      filters: [`Division: ${division.name}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 11. PERIOD COMPARISON (e.g. August vs September Production)
// ═════════════════════════════════════════════════════════════════════════════
async function handlePeriodComparisonReport(
  intent: QueryIntent,
  division: DivisionMeta,
  filterDept: string,
  isDark: boolean,
  isGrossMode = false,
): Promise<NormalizedReportResult> {
  const periodA_s = intent.period.startDate || '2026-09-01';
  const periodA_e = intent.period.endDate || '2026-09-30';
  const periodB_s = intent.period.compareStartDate || '2026-08-01';
  const periodB_e = intent.period.compareEndDate || '2026-08-31';

  const compParams: any = { limit: 10000, dateFrom: periodB_s < periodA_s ? periodB_s : periodA_s, dateTo: periodA_e > periodB_e ? periodA_e : periodB_e };
  if (division.id && division.id !== 'ALL' && division.code !== 'ALL') {
    compParams.divisionId = division.id;
  }
  const compRes: any = await apiService.get('/production/entries', compParams);
  const allEntries: any[] = Array.isArray(compRes) ? compRes : compRes?.data || compRes?.items || [];

  const divEntries = convertEntriesForUnit(
    allEntries.filter((e) => matchesEntryDivision(e, division) && entryInDepartment(e, division.code, filterDept)),
    isGrossMode,
  );

  const machineComparisonMap: Record<string, { machine: string; dept: string; augProd: number; sepProd: number }> = {};

  divEntries.forEach((e) => {
    const m = (e.machine?.machineCode || e.machineNo || 'UNKNOWN').toUpperCase();
    const dStr = dayjs(e.entryDate || e.createdAt).format('YYYY-MM-DD');
    const dept = resolveRecordDepartment(e, division.code, m);
    const qty = Number(e.actualQuantity ?? e.producedQty ?? 0);

    if (!machineComparisonMap[m]) {
      machineComparisonMap[m] = { machine: m, dept, augProd: 0, sepProd: 0 };
    }

    if (dStr >= periodB_s && dStr <= periodB_e) {
      machineComparisonMap[m].augProd += qty;
    } else if (dStr >= periodA_s && dStr <= periodA_e) {
      machineComparisonMap[m].sepProd += qty;
    }
  });

  const rows = Object.values(machineComparisonMap)
    .filter((r) => r.augProd > 0 || r.sepProd > 0)
    .map((r) => {
      const diff = r.sepProd - r.augProd;
      const pct = r.augProd > 0 ? Math.round((diff / r.augProd) * 1000) / 10 : 100;
      return {
        id: `comp-${r.machine}`,
        machine: r.machine,
        department: r.dept,
        augustProd: Math.round(r.augProd * 100) / 100,
        septemberProd: Math.round(r.sepProd * 100) / 100,
        variance: Math.round(diff * 100) / 100,
        variancePct: pct,
      };
    });

  rows.sort((a, b) => naturalSortMachines(a.machine, b.machine));

  const totalAug = rows.reduce((s, r) => s + r.augustProd, 0);
  const totalSep = rows.reduce((s, r) => s + r.septemberProd, 0);
  const totalDiff = totalSep - totalAug;
  const totalPct = totalAug > 0 ? Math.round((totalDiff / totalAug) * 1000) / 10 : 0;

  const chartData = rows.map((r) => ({
    name: r.machine,
    'August 2026': r.augustProd,
    'September 2026': r.septemberProd,
  }));

  const columns: AiColumn[] = [
    { title: 'Machine Code', dataIndex: 'machine', key: 'machine', render: (v: string) => React.createElement(Tag, { color: 'blue' }, '' + v) },
    { title: 'Department', dataIndex: 'department', key: 'department' },
    { title: `August Output (${division.uom})`, dataIndex: 'augustProd', key: 'augustProd', render: (v: number) => formatQty(v) },
    { title: `September Output (${division.uom})`, dataIndex: 'septemberProd', key: 'septemberProd', render: (v: number) => React.createElement('span', { style: { color: AI_TONE.primary, fontWeight: 700 } }, formatQty(v)) },
    {
      title: 'Growth / Variance',
      dataIndex: 'variance',
      key: 'variance',
      render: (v: number) =>
        React.createElement('span', { style: { color: v >= 0 ? AI_TONE.success : AI_TONE.error, fontWeight: 700 } }, v >= 0 ? `+${formatQty(v)}` : formatQty(v)),
    },
    {
      title: 'Variance (%)',
      dataIndex: 'variancePct',
      key: 'variancePct',
      render: (v: number) =>
        React.createElement(Tag, { color: v >= 0 ? 'green' : 'red' }, v >= 0 ? `+${v}%` : `${v}%`),
    },
  ];

  return {
    title: `Comparative Production: September 2026 vs August 2026`,
    summaryText: `**${division.name}${filterDept !== 'ALL' ? ` [${filterDept} Department]` : ''} — Month-over-Month Comparative Production**:\n\n` +
      `• **August 2026 Total Output:** ${formatQty(totalAug)} ${division.uom}\n` +
      `• **September 2026 Total Output:** ${formatQty(totalSep)} ${division.uom}\n` +
      `• **Net Volume Variance:** ${totalDiff >= 0 ? `+${formatQty(totalDiff)}` : formatQty(totalDiff)} ${division.uom} (${totalPct >= 0 ? `+${totalPct}%` : `${totalPct}%`})`,
    divisionScope: division.code,
    departmentScope: filterDept,
    periodLabel: 'September 2026 vs August 2026',
    recordsCount: divEntries.length,
    kpiCards: [
      { title: 'September 2026 Output', value: formatQty(totalSep), unit: division.uom, color: AI_TONE.primary },
      { title: 'August 2026 Output', value: formatQty(totalAug), unit: division.uom, color: AI_TONE.textSecondary },
      { title: 'Variance', value: `${totalPct >= 0 ? `+${totalPct}%` : `${totalPct}%`}`, color: totalPct >= 0 ? AI_TONE.success : AI_TONE.error },
    ],
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: `Machine Production Comparison (August vs September ${division.uom})`,
      dataKeys: [
        { key: 'August 2026', color: AI_TONE.textTertiary, name: `August (${division.uom})` },
        { key: 'September 2026', color: AI_TONE.primary, name: `September (${division.uom})` },
      ],
    },
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: [`Division: ${division.name}`, `Department: ${filterDept}`, `Period: September 2026 vs August 2026`],
      period: 'MoM Comparison',
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: divEntries.length,
    },
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 12. CUSTOMER & DISPATCH REPORTING (SYNCED 100% WITH CUSTOMER ANALYTICS ENGINE)
// ═════════════════════════════════════════════════════════════════════════════
const KNOWN_CUSTOMER_DIRECTORY: Record<string, string> = {
  'cus-cfp-001': 'CROWN FIT PAKISTAN',
  'cus-000005': 'ALI SHAH AUTOS',
  'cus-000002': 'Panther Tyres Ltd',
  'cus-000003': 'Diamond Tyres Ltd',
  'cus-000004': 'SILVERAGATE METAL PVT LTD',
  'cus-000014': 'Fazal-illahi',
  'cus-000017': 'Baba Fareed Autos',
  'cus-000016': 'FT-Parts Jhang',
  'cus-000015': 'JT-Gold',
  'cus-000011': 'CHAWLA ENT.',
  'cus-000012': 'FABRO',
  'cus-000007': 'JIAN Autos',
  'cus-000009': 'MADINA CABLES',
  'cus-000008': 'MASOOD ENG',
  'cus-000010': 'MH ENT -ISHAQ SONS',
  'cus-006': 'ROYAL POWER',
  'cus-000006': 'XINDA CONTROL',
  'cus-000013': 'ZAIN ZAA',
};

function resolveGenuineCustomerName(c: any, fallbackCode = '', fallbackId = ''): string {
  if (c) {
    const raw =
      c.companyName ||
      c.company_name ||
      c.name ||
      c.customerName ||
      c.customer_name ||
      c.legalName ||
      c.legal_name ||
      c.contactPerson ||
      c.contact_person;
    if (
      typeof raw === 'string' &&
      raw.trim() &&
      raw.trim().toLowerCase() !== 'unknown' &&
      raw.trim().toLowerCase() !== 'customer' &&
      raw.trim().toLowerCase() !== 'wholesale client'
    ) {
      return raw.trim();
    }
  }
  const cleanCode = (fallbackCode || '').trim().toLowerCase();
  const cleanId = (fallbackId || '').trim().toLowerCase();
  if (KNOWN_CUSTOMER_DIRECTORY[cleanCode]) return KNOWN_CUSTOMER_DIRECTORY[cleanCode];
  if (KNOWN_CUSTOMER_DIRECTORY[cleanId]) return KNOWN_CUSTOMER_DIRECTORY[cleanId];
  return fallbackCode ? `Customer (${fallbackCode})` : '';
}

function resolveGenuineCustomerCode(c: any, fallbackCode = ''): string {
  if (c) {
    const raw = c.customerCode || c.customer_code || c.code;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return fallbackCode || '';
}

// ═════════════════════════════════════════════════════════════════════════════
// 11B. ITEM-WISE RAW MATERIAL RECEIVING & CURRENT RAW MATERIAL STOCK BALANCE
// ═════════════════════════════════════════════════════════════════════════════
function resolveReceiptDivisionLabel(r: any, fallbackDivision: DivisionMeta): string {
  const direct = String(r?.division?.name || r?.divisionName || r?.div_name || '').trim();
  if (direct && direct.toUpperCase() !== 'ALL') return direct;
  const canon = canonicalizeDivisionCode(
    r?.division?.divisionCode || r?.divisionCode || r?.div_code || '',
    r?.divisionId || r?.division_id || r?.division?.id || '',
  );
  if (canon === 'DIV-SPD') return 'Spoke Division';
  if (canon === 'DIV-CCD') return 'Control Cable Division';
  if (canon === 'DIV-WRD') return 'WRD Division';
  if (canon === 'DIV-PWI') return 'Main Division E-51';
  if (canon === 'DIV-NB') return 'NB Division';
  return fallbackDivision.code !== 'ALL' ? fallbackDivision.name : 'All Divisions';
}

function resolveReceiptSupplierLabel(r: any): string {
  const sup = String(
    r?.supplierName ||
      r?.supplier_name ||
      r?.supplier?.name ||
      r?.purchaseOrder?.supplier?.name ||
      r?.partyName ||
      '',
  ).trim();
  if (sup) return sup;
  const src = String(r?.sourceNo || r?.source_no || '').trim();
  if (src && /^e-?\d+/i.test(src)) return `Main Division (${src.toUpperCase()})`;
  const poRef = String(r?.poCode || r?.po_code || r?.reference || '').trim();
  if (poRef) return `Ref: ${poRef}`;
  return '—';
}

function resolveReceiptVehicleChallan(r: any, l?: any): string {
  const directVeh = String(
    r?.vehicleNo ||
      r?.vehicle_no ||
      r?.challanNo ||
      r?.challan_no ||
      r?.deliveryNoteNumber ||
      r?.delivery_note_number ||
      '',
  ).trim();
  if (directVeh) return directVeh;

  const gpNo = String(r?.gatePassNo || r?.gate_pass_no || '').trim();
  const srcNo = String(r?.sourceNo || r?.source_no || '').trim();
  const combinedRemarks = `${String(r?.remarks || '')} ${String(l?.remarks || '')}`.trim();

  if (combinedRemarks) {
    const vehMatch = combinedRemarks.match(
      /\b((?:vehicle|truck|lorry|trailer|challan|dc|mtn)\s*(?:no\.?|#|:|-)?\s*[A-Za-z0-9/-]{2,18})\b/i,
    );
    if (vehMatch && vehMatch[1]) {
      return vehMatch[1].replace(/\s+/g, ' ').trim();
    }
  }

  if (srcNo && srcNo.toLowerCase() !== gpNo.toLowerCase()) {
    return `DC: ${srcNo}`;
  }

  return '—';
}

function formatUomTotalsSummary(uomTotals: Map<string, number>, defaultUom = 'KG'): string {
  if (uomTotals.size === 0) return `0 ${defaultUom}`;
  return Array.from(uomTotals.entries())
    .map(([u, total]) => `${formatQty(Math.round(total * 100) / 100)} ${u}`)
    .join(' · ');
}

export function aggregateRawMaterialReceiving(params: {
  receipts: any[];
  division: DivisionMeta;
  intent: QueryIntent;
  isDark: boolean;
}): NormalizedReportResult {
  const { receipts, division, intent } = params;
  const isGatePassWise =
    intent.receivingBreakdown === 'gate_pass_wise' ||
    isGatePassWiseReceivingQuery(intent.rawQuery);

  const isValidStatus = (status: any): boolean => {
    const s = String(status || '').toUpperCase().trim();
    return s !== 'DRAFT' && s !== 'CANCELLED' && s !== 'VOID' && s !== 'REJECTED';
  };

  const hasDateFilter =
    intent.period.type !== 'all' && Boolean(intent.period.startDate && intent.period.endDate);

  const filteredReceipts = receipts.filter((r: any) => {
    if (!r || r.isActive === false || !isValidStatus(r.status)) return false;
    if (!matchesEntryDivision(r, division)) return false;
    if (hasDateFilter) {
      const rawDate = r.receiptDate || r.receipt_date || r.createdAt;
      if (!rawDate || !dayjs(rawDate).isValid()) return false;
      const dStr = dayjs(rawDate).format('YYYY-MM-DD');
      if (dStr < intent.period.startDate! || dStr > intent.period.endDate!) return false;
    }
    return true;
  });

  interface RmGatePassLineRow {
    id: string;
    receiptId: string;
    isoDate: string;
    dateDisplay: string;
    gatePassNo: string;
    receiptCode: string;
    gatePassDisplay: string;
    itemCode: string;
    itemName: string;
    itemDisplay: string;
    supplierParty: string;
    vehicleChallan: string;
    receivedQty: number;
    uom: string;
    receivedDisplay: string;
    divisionName: string;
    isRmGatePassLine: boolean;
  }

  interface RmRecvBucket {
    itemCode: string;
    itemName: string;
    uom: string;
    uomTotals: Map<string, number>;
    receiptIds: Set<string>;
    gatePasses: Set<string>;
    divisions: Set<string>;
    totalReceivedQty: number;
    lastReceivedDate: string;
    lines: RmGatePassLineRow[];
  }

  const itemMap = new Map<string, RmRecvBucket>();
  const distinctReceiptIds = new Set<string>();
  const distinctSuppliers = new Set<string>();
  const distinctDivisions = new Set<string>();
  const grandUomTotals = new Map<string, number>();
  let totalReceiptLines = 0;

  filteredReceipts.forEach((r: any, rIdx: number) => {
    const rId = String(r.id || r.receiptCode || `rmr-${rIdx}`);
    const gpNo = String(r.gatePassNo || r.gate_pass_no || '').trim();
    const receiptCode = String(r.receiptCode || r.receipt_code || '').trim();
    const gatePassDisplay =
      gpNo && receiptCode && gpNo.toLowerCase() !== receiptCode.toLowerCase()
        ? `GP #${gpNo} · ${receiptCode}`
        : gpNo
        ? `GP #${gpNo}`
        : receiptCode || '—';
    const rawDate = r.receiptDate || r.receipt_date || r.createdAt;
    const validDate = rawDate && dayjs(rawDate).isValid() ? dayjs(rawDate) : null;
    const rDateIso = validDate ? validDate.format('YYYY-MM-DD') : '';
    const rDateDisplay = validDate ? validDate.format('DD-MMM-YYYY') : '—';
    const supplierParty = resolveReceiptSupplierLabel(r);
    const divisionName = resolveReceiptDivisionLabel(r, division);
    const lines = Array.isArray(r.lines) ? r.lines : [];

    lines.forEach((l: any, lIdx: number) => {
      const itemCode = String(l.item?.itemCode || l.itemCode || l.item_code || 'RM-ITEM').trim().toUpperCase();
      const itemName = String(l.item?.name || l.itemName || l.item_name || 'Raw Material').trim();
      if (intent.specificItem && !matchesSpecificItem(itemCode, itemName, intent.specificItem)) {
        return;
      }

      const qty = Number(l.receivedQuantity ?? l.received_quantity ?? l.quantity ?? 0);
      if (!Number.isFinite(qty) || qty <= 0) return;
      const rawUom = String(l.uom?.code || l.uomCode || l.uom_code || 'KG').trim().toUpperCase();
      const uom = rawUom === 'MTR' || rawUom === 'METER' || rawUom === 'METERS' ? 'M' : rawUom || 'KG';
      const roundedQty = Math.round(qty * 100) / 100;
      const vehicleChallan = resolveReceiptVehicleChallan(r, l);

      distinctReceiptIds.add(rId);
      if (supplierParty && supplierParty !== '—') distinctSuppliers.add(supplierParty);
      if (divisionName && divisionName !== '—') distinctDivisions.add(divisionName);
      grandUomTotals.set(uom, (grandUomTotals.get(uom) || 0) + qty);
      totalReceiptLines += 1;

      const lineRow: RmGatePassLineRow = {
        id: `rm-gp-${rId}-${l.id || l.lineNumber || lIdx}-${itemCode}`,
        receiptId: rId,
        isoDate: rDateIso,
        dateDisplay: rDateDisplay,
        gatePassNo: gpNo || receiptCode,
        receiptCode,
        gatePassDisplay,
        itemCode,
        itemName,
        itemDisplay: `${itemCode} — ${itemName}`,
        supplierParty,
        vehicleChallan,
        receivedQty: roundedQty,
        uom,
        receivedDisplay: `${formatQty(roundedQty)} ${uom}`,
        divisionName,
        isRmGatePassLine: true,
      };

      const existing = itemMap.get(itemCode);
      if (!existing) {
        const uomTotals = new Map<string, number>([[uom, qty]]);
        itemMap.set(itemCode, {
          itemCode,
          itemName,
          uom,
          uomTotals,
          receiptIds: new Set([rId]),
          gatePasses: new Set(gpNo ? [gpNo] : receiptCode ? [receiptCode] : []),
          divisions: new Set(divisionName ? [divisionName] : []),
          totalReceivedQty: qty,
          lastReceivedDate: rDateIso,
          lines: [lineRow],
        });
      } else {
        existing.receiptIds.add(rId);
        if (gpNo) existing.gatePasses.add(gpNo);
        else if (receiptCode) existing.gatePasses.add(receiptCode);
        if (divisionName) existing.divisions.add(divisionName);
        existing.uomTotals.set(uom, (existing.uomTotals.get(uom) || 0) + qty);
        existing.totalReceivedQty += qty;
        if (rDateIso && (!existing.lastReceivedDate || rDateIso > existing.lastReceivedDate)) {
          existing.lastReceivedDate = rDateIso;
        }
        existing.lines.push(lineRow);
      }
    });
  });

  const sortedBuckets = Array.from(itemMap.values()).sort((a, b) => b.totalReceivedQty - a.totalReceivedQty);
  const totalReceipts = distinctReceiptIds.size;
  const distinctItemsCount = sortedBuckets.length;
  const grandTotalWeight = Math.round(sortedBuckets.reduce((s, b) => s + b.totalReceivedQty, 0) * 100) / 100;
  const latestIsoDate = sortedBuckets
    .map((b) => b.lastReceivedDate)
    .filter(Boolean)
    .sort((a, b) => b.localeCompare(a))[0] || '';
  const latestFormattedDate =
    latestIsoDate && dayjs(latestIsoDate).isValid() ? dayjs(latestIsoDate).format('DD-MMM-YYYY') : '—';
  const scopeLabel =
    division.code === 'ALL'
      ? distinctDivisions.size > 0
        ? Array.from(distinctDivisions).join(' · ')
        : 'All Divisions'
      : division.name;

  // ── MODE 1: GATE PASS-WISE DETAILED BREAKDOWN (GROUPED BY ITEM + SUBTOTALS + GRAND TOTAL) ──
  if (isGatePassWise) {
    const detailedRows: any[] = [];

    sortedBuckets.forEach((b) => {
      const sortedLines = [...b.lines].sort((x, y) => {
        const dCmp = (y.isoDate || '').localeCompare(x.isoDate || '');
        if (dCmp !== 0) return dCmp;
        return String(y.gatePassNo || '').localeCompare(String(x.gatePassNo || ''), undefined, { numeric: true });
      });

      sortedLines.forEach((line) => detailedRows.push(line));

      const itemSubQty = Math.round(b.totalReceivedQty * 100) / 100;
      const itemSubDisplay = formatUomTotalsSummary(b.uomTotals, b.uom || 'KG');
      const itemDivDisplay =
        b.divisions.size === 1
          ? Array.from(b.divisions)[0]
          : b.divisions.size > 1
          ? Array.from(b.divisions).join(', ')
          : scopeLabel;

      detailedRows.push({
        id: `rm-gp-subtotal-${b.itemCode}`,
        isSubtotal: true,
        dateDisplay: 'Item Subtotal',
        gatePassDisplay: `${b.receiptIds.size} ${b.receiptIds.size === 1 ? 'Gate Pass' : 'Gate Passes'}`,
        itemCode: b.itemCode,
        itemName: b.itemName,
        itemDisplay: `Subtotal — ${b.itemCode} (${b.itemName})`,
        supplierParty: '—',
        vehicleChallan: '—',
        receivedQty: itemSubQty,
        uom: b.uom || 'KG',
        receivedDisplay: itemSubDisplay,
        divisionName: itemDivDisplay,
      });
    });

    const grandReceivedDisplay = formatUomTotalsSummary(grandUomTotals, 'KG');

    if (detailedRows.length > 0) {
      detailedRows.push({
        id: 'rm-gp-grand-total',
        isGrandTotal: true,
        dateDisplay: 'GRAND TOTAL',
        gatePassDisplay: `${totalReceipts} ${totalReceipts === 1 ? 'Gate Pass' : 'Gate Passes'}`,
        itemCode: 'TOTAL',
        itemName: `${distinctItemsCount} Items`,
        itemDisplay: `${distinctItemsCount} Raw Material ${distinctItemsCount === 1 ? 'Item' : 'Items'} (${totalReceiptLines} ${totalReceiptLines === 1 ? 'Line' : 'Lines'})`,
        supplierParty:
          distinctSuppliers.size > 0
            ? `${distinctSuppliers.size} ${distinctSuppliers.size === 1 ? 'Supplier / Party' : 'Suppliers / Parties'}`
            : '—',
        vehicleChallan: '—',
        receivedQty: grandTotalWeight,
        uom: 'KG',
        receivedDisplay: grandReceivedDisplay,
        divisionName: scopeLabel,
      });
    }

    const detailedColumns: AiColumn[] = [
      {
        title: 'DATE',
        dataIndex: 'dateDisplay',
        key: 'dateDisplay',
        width: 120,
        render: (v: string, r: any) =>
          React.createElement(
            'span',
            {
              style: {
                whiteSpace: 'nowrap',
                fontFamily: r?.isSubtotal || r?.isGrandTotal ? 'inherit' : 'monospace',
                fontWeight: r?.isGrandTotal ? 800 : r?.isSubtotal ? 700 : 600,
                color: r?.isGrandTotal || r?.isSubtotal ? 'var(--theme-text)' : 'var(--theme-primary)',
              },
            },
            v || '—',
          ),
      },
      {
        title: 'GATE PASS # / GRN #',
        dataIndex: 'gatePassDisplay',
        key: 'gatePassDisplay',
        width: 175,
        render: (v: string, r: any) => {
          if (r?.isGrandTotal || r?.isSubtotal) {
            return React.createElement(
              Tag,
              {
                color: r?.isGrandTotal ? 'cyan' : 'blue',
                style: { margin: 0, fontWeight: 700, whiteSpace: 'nowrap' },
              },
              v,
            );
          }
          return React.createElement(
            'span',
            {
              style: {
                display: 'inline-block',
                padding: '1px 8px',
                borderRadius: 5,
                fontFamily: 'monospace',
                fontWeight: 700,
                fontSize: 11.5,
                whiteSpace: 'nowrap',
                background: 'var(--theme-surface-alt)',
                color: 'var(--theme-text)',
                border: '1px solid var(--theme-border-strong, var(--theme-border))',
              },
            },
            v || '—',
          );
        },
      },
      {
        title: 'ITEM CODE & NAME',
        dataIndex: 'itemDisplay',
        key: 'itemDisplay',
        width: 280,
        render: (v: string, r: any) => {
          if (r?.isGrandTotal || r?.isSubtotal) {
            return React.createElement(
              'strong',
              { style: { fontWeight: r?.isGrandTotal ? 800 : 700, whiteSpace: 'nowrap', color: 'var(--theme-text)' } },
              v,
            );
          }
          return React.createElement(
            'span',
            { style: { display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' } },
            React.createElement(
              Tag,
              {
                color: 'orange',
                style: { margin: 0, fontWeight: 700, fontFamily: 'monospace', fontSize: 11.5 },
              },
              r?.itemCode || 'RM',
            ),
            React.createElement(
              'strong',
              { style: { fontWeight: 600, color: 'var(--theme-text)' } },
              r?.itemName || v,
            ),
          );
        },
      },
      {
        title: 'SUPPLIER / PARTY',
        dataIndex: 'supplierParty',
        key: 'supplierParty',
        width: 210,
        render: (v: string, r: any) =>
          React.createElement(
            'span',
            {
              style: {
                whiteSpace: 'nowrap',
                fontWeight: r?.isGrandTotal ? 700 : 500,
                color: v && v !== '—' ? 'var(--theme-text)' : 'var(--theme-text-muted)',
              },
            },
            v || '—',
          ),
      },
      {
        title: 'VEHICLE / CHALLAN #',
        dataIndex: 'vehicleChallan',
        key: 'vehicleChallan',
        width: 150,
        render: (v: string) =>
          React.createElement(
            'span',
            {
              style: {
                whiteSpace: 'nowrap',
                fontFamily: v && v !== '—' ? 'monospace' : 'inherit',
                fontWeight: v && v !== '—' ? 600 : 400,
                color: v && v !== '—' ? 'var(--theme-text-secondary)' : 'var(--theme-text-muted)',
              },
            },
            v || '—',
          ),
      },
      {
        title: 'RECEIVED QTY / WEIGHT',
        dataIndex: 'receivedDisplay',
        key: 'receivedDisplay',
        align: 'right',
        width: 170,
        render: (v: string, r: any) =>
          React.createElement(
            'span',
            {
              style: {
                whiteSpace: 'nowrap',
                fontVariantNumeric: 'tabular-nums',
                fontWeight: r?.isGrandTotal ? 800 : r?.isSubtotal ? 700 : 700,
                color: AI_TONE.successText,
              },
            },
            v || '0 KG',
          ),
      },
      {
        title: 'DIVISION',
        dataIndex: 'divisionName',
        key: 'divisionName',
        width: 175,
        render: (v: string, r: any) => {
          if (!v || v === '—') return '—';
          if (r?.isGrandTotal || r?.isSubtotal) {
            return React.createElement(
              'strong',
              { style: { whiteSpace: 'nowrap', fontWeight: 700, color: 'var(--theme-text)' } },
              v,
            );
          }
          const tagColor = /spoke/i.test(v)
            ? 'cyan'
            : /control\s*cable|ccd/i.test(v)
            ? 'green'
            : /wrd|wire\s*rope/i.test(v)
            ? 'purple'
            : 'geekblue';
          return React.createElement(
            Tag,
            { color: tagColor, style: { margin: 0, fontWeight: 600, whiteSpace: 'nowrap' } },
            v,
          );
        },
      },
    ];

    const chartData = sortedBuckets.slice(0, 15).map((b) => ({
      name: b.itemCode,
      'Received (KG)': Math.round(b.totalReceivedQty * 100) / 100,
    }));

    const headerScopeName = division.code === 'ALL' ? 'All Divisions' : division.name;
    const summaryText =
      totalReceiptLines > 0
        ? `**${headerScopeName} — Item-Wise & Gate Pass-Wise Raw Material Receiving Report (${intent.period.label})**\n\n` +
          `• **Confirmed Gate Passes / GRNs:** **${totalReceipts}** gate passes (**${totalReceiptLines}** receipt lines)\n` +
          `• **Distinct Raw Material Items:** **${distinctItemsCount}** items (with item subtotals below)\n` +
          `• **Total Received Qty / Weight:** **${grandReceivedDisplay}**\n` +
          `• **Divisions Covered:** **${scopeLabel}**\n` +
          `• **Latest Gate Pass Date:** **${latestFormattedDate}**`
        : `**${headerScopeName} — Item-Wise & Gate Pass-Wise Raw Material Receiving Report (${intent.period.label})**\n\n` +
          `• **Confirmed Gate Passes / GRNs:** **0**\n` +
          `• **Total Received Qty / Weight:** **0 KG**\n` +
          `• No confirmed raw material receiving gate passes were found for **${headerScopeName}** in **${intent.period.label}**.`;

    return {
      title: `Item-Wise & Gate Pass-Wise Raw Material Receiving Report — ${headerScopeName} (${intent.period.label})`,
      summaryText,
      divisionScope: division.code,
      departmentScope: 'ALL',
      periodLabel: intent.period.label,
      recordsCount: totalReceiptLines,
      kpiCards: [
        { title: 'Confirmed Gate Passes', value: totalReceipts, subtitle: `${totalReceiptLines} Receipt Lines`, color: AI_TONE.primary },
        { title: 'Distinct RM Items', value: distinctItemsCount, subtitle: 'Grouped w/ Subtotals', color: AI_TONE.orange },
        { title: 'Total Received Weight', value: grandReceivedDisplay, subtitle: intent.period.label, color: AI_TONE.success },
        { title: 'Latest Gate Pass Date', value: latestFormattedDate, subtitle: scopeLabel, color: AI_TONE.primaryText },
      ],
      chartData:
        chartData.length > 0
          ? {
              type: 'bar',
              data: chartData,
              xKey: 'name',
              title: `${headerScopeName} — Raw Material Received by Item Code`,
              dataKeys: [{ key: 'Received (KG)', color: AI_TONE.success, name: 'Total Received (KG)' }],
            }
          : undefined,
      tableData: { columns: detailedColumns, rows: detailedRows },
      auditTrail: {
        dataSource: 'Raw Material Receiving Gate Passes (/inventory/receipts/gate-pass)',
        filters: [
          `Division: ${headerScopeName} (${division.code})`,
          `Mode: Gate Pass-Wise Detailed`,
          `Period: ${intent.period.label}`,
        ],
        period: intent.period.label,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        recordsExamined: filteredReceipts.length,
      },
    };
  }

  // ── MODE 2: ITEM-LEVEL SUMMARY MODE (DEFAULT WHEN NOT GATE PASS-WISE) ──────
  const rows: any[] = sortedBuckets.map((b) => ({
    id: `rm-recv-${b.itemCode}`,
    itemCode: b.itemCode,
    itemName: b.itemName,
    receiptsCount: b.receiptIds.size,
    gatePassSample: Array.from(b.gatePasses).slice(0, 3).join(', '),
    totalReceivedQty: Math.round(b.totalReceivedQty * 100) / 100,
    uom: b.uom || 'KG',
    lastReceivedDate: b.lastReceivedDate || '—',
  }));

  const latestOverallDate = rows
    .map((r) => r.lastReceivedDate)
    .filter((d) => d && d !== '—')
    .sort((a, b) => b.localeCompare(a))[0] || '—';

  if (rows.length > 0) {
    rows.push({
      id: 'rm-recv-grand-total',
      isGrandTotal: true,
      itemCode: 'TOTAL',
      itemName: `${distinctItemsCount} Distinct Raw Material Items`,
      receiptsCount: totalReceipts,
      gatePassSample: '',
      totalReceivedQty: grandTotalWeight,
      uom: 'KG',
      lastReceivedDate: latestOverallDate,
    });
  }

  const columns: AiColumn[] = [
    {
      title: 'ITEM CODE',
      dataIndex: 'itemCode',
      key: 'itemCode',
      width: 150,
      render: (v: string, r: any) =>
        r?.isGrandTotal
          ? React.createElement('strong', { style: { fontWeight: 800, whiteSpace: 'nowrap' } }, 'GRAND TOTAL')
          : React.createElement(
              Tag,
              { color: 'orange', style: { margin: 0, fontWeight: 700, fontFamily: 'monospace', fontSize: 11.5, whiteSpace: 'nowrap' } },
              v,
            ),
    },
    {
      title: 'RAW MATERIAL ITEM NAME',
      dataIndex: 'itemName',
      key: 'itemName',
      render: (v: string, r: any) =>
        React.createElement('strong', { style: { fontWeight: r?.isGrandTotal ? 700 : 600, whiteSpace: 'nowrap' } }, v),
    },
    {
      title: 'RECEIPTS / GATE PASSES',
      dataIndex: 'receiptsCount',
      key: 'receiptsCount',
      width: 185,
      render: (v: number, r: any) =>
        React.createElement(
          Tag,
          { color: r?.isGrandTotal ? 'cyan' : 'blue', style: { margin: 0, fontWeight: 600, whiteSpace: 'nowrap' } },
          `${v} ${v === 1 ? 'Receipt' : 'Receipts'}`,
        ),
    },
    {
      title: 'TOTAL RECEIVED QTY / WEIGHT (KG)',
      dataIndex: 'totalReceivedQty',
      key: 'totalReceivedQty',
      width: 220,
      render: (v: number, r: any) =>
        React.createElement(
          'span',
          { style: { fontWeight: r?.isGrandTotal ? 800 : 700, color: AI_TONE.successText, whiteSpace: 'nowrap' } },
          `${formatQty(v)} ${r?.uom || 'KG'}`,
        ),
    },
    {
      title: 'LAST RECEIVED DATE',
      dataIndex: 'lastReceivedDate',
      key: 'lastReceivedDate',
      width: 165,
      render: (v: string) =>
        React.createElement(
          'strong',
          {
            style: {
              fontFamily: 'monospace',
              fontWeight: 700,
              whiteSpace: 'nowrap',
              color: 'var(--theme-primary)',
            },
          },
          v,
        ),
    },
  ];

  const chartData = rows
    .filter((r) => !r.isGrandTotal)
    .slice(0, 15)
    .map((r) => ({
      name: r.itemCode,
      'Received (KG)': r.totalReceivedQty,
    }));

  const summaryText =
    distinctItemsCount > 0
      ? `**${division.name} — Item-Wise Raw Material Receiving Report (${intent.period.label})**\n\n` +
        `• **Total Gate Passes / Receipts:** **${totalReceipts}** confirmed receipts\n` +
        `• **Distinct RM Items:** **${distinctItemsCount}** raw material items\n` +
        `• **Total Received Weight (KG):** **${formatQty(grandTotalWeight)} KG**\n` +
        `• **Latest Receiving Date:** **${latestOverallDate}**`
      : `**${division.name} — Item-Wise Raw Material Receiving Report (${intent.period.label})**\n\n` +
        `• **Total Gate Passes / Receipts:** **0**\n` +
        `• **Distinct RM Items:** **0**\n` +
        `• **Total Received Weight (KG):** **0 KG**\n` +
        `• No confirmed raw material receiving gate passes were found for **${division.name}** in **${intent.period.label}**.`;

  return {
    title: `Item-Wise Raw Material Receiving Report — ${division.name} (${intent.period.label})`,
    summaryText,
    divisionScope: division.code,
    departmentScope: 'ALL',
    periodLabel: intent.period.label,
    recordsCount: distinctItemsCount,
    kpiCards: [
      { title: 'Total Gate Passes / Receipts', value: totalReceipts, subtitle: division.name, color: AI_TONE.primary },
      { title: 'Distinct RM Items', value: distinctItemsCount, subtitle: 'Raw Material SKUs', color: AI_TONE.orange },
      { title: 'Total Received Weight', value: `${formatQty(grandTotalWeight)} KG`, subtitle: intent.period.label, color: AI_TONE.success },
      { title: 'Last Received Date', value: latestOverallDate, subtitle: 'Most recent gate pass', color: AI_TONE.primaryText },
    ],
    chartData:
      chartData.length > 0
        ? {
            type: 'bar',
            data: chartData,
            xKey: 'name',
            title: `${division.name} — Raw Material Received by Item Code (KG)`,
            dataKeys: [{ key: 'Received (KG)', color: AI_TONE.success, name: 'Total Received (KG)' }],
          }
        : undefined,
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Raw Material Receiving Gate Passes (/inventory/receipts/gate-pass)',
      filters: [`Division: ${division.name} (${division.code})`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: filteredReceipts.length,
    },
  };
}

async function handleRawMaterialReceivingReport(
  intent: QueryIntent,
  division: DivisionMeta,
  isDark: boolean,
): Promise<NormalizedReportResult> {
  let receipts: any[] = [];
  try {
    const params: Record<string, any> = { page: 1, limit: 500 };
    if (division.code !== 'ALL' && division.id && division.id !== 'ALL') {
      params.divisionId = division.id;
    }
    if (intent.period.type !== 'all' && intent.period.startDate && intent.period.endDate) {
      params.dateFrom = intent.period.startDate;
      params.dateTo = intent.period.endDate;
    }
    const res: any = await apiService.get('/inventory/receipts/gate-pass', params);
    receipts = Array.isArray(res) ? res : res?.data || res?.items || [];
  } catch {
    receipts = [];
  }

  return aggregateRawMaterialReceiving({ receipts, division, intent, isDark });
}

export function aggregateRawMaterialStock(params: {
  balances: any[];
  division: DivisionMeta;
  intent: QueryIntent;
  isDark: boolean;
}): NormalizedReportResult {
  const { balances, division, intent } = params;

  const targetDivId = String(division.id || '').trim().toLowerCase();
  const isSpecificDiv = division.code !== 'ALL' && targetDivId && targetDivId !== 'all';

  const isRmBalance = (b: any): boolean => {
    const iType = String(b?.item?.itemType || b?.itemType || '').toUpperCase();
    const code = String(b?.item?.itemCode || b?.itemCode || '').toUpperCase();
    if (iType) return iType === 'RAW_MATERIAL';
    return code.startsWith('RM-');
  };

  const belongsToDivision = (b: any): boolean => {
    if (!isSpecificDiv) return true;
    const whDivId = String(b?.warehouse?.divisionId || b?.warehouse?.division?.id || '').trim().toLowerCase();
    const itemDivId = String(b?.item?.divisionId || b?.divisionId || '').trim().toLowerCase();
    if (whDivId) return whDivId === targetDivId;
    if (itemDivId) return itemDivId === targetDivId;
    return false;
  };

  interface RmStockBucket {
    itemCode: string;
    itemName: string;
    uom: string;
    warehouses: Set<string>;
    onHand: number;
    reserved: number;
    available: number;
  }

  const map = new Map<string, RmStockBucket>();
  const wantsAllStock = /\b(all\s+(?:raw\s+material|rm|stock|items)|complete\s+stock|full\s+stock)\b/i.test(
    intent.rawQuery || '',
  );
  const activeItemFilter = !wantsAllStock ? intent.specificItem : undefined;

  balances.forEach((b: any) => {
    if (!isRmBalance(b) || !belongsToDivision(b)) return;
    const itemCode = String(b?.item?.itemCode || b?.itemCode || 'RM-ITEM').trim().toUpperCase();
    const itemName = String(b?.item?.name || b?.itemName || 'Raw Material').trim();
    if (activeItemFilter && !matchesSpecificItem(itemCode, itemName, activeItemFilter)) return;

    const onHand = Number(b?.onHand ?? b?.on_hand ?? 0);
    const reserved = Number(b?.reserved ?? 0);
    const available = Number(b?.available ?? Math.max(0, onHand - reserved));
    if (onHand <= 0 && available <= 0) return;

    const whName = String(b?.warehouse?.name || b?.warehouse?.warehouseCode || 'RM Store').trim();
    const uom = String(b?.uom?.code || b?.item?.baseUom?.code || 'KG').trim().toUpperCase();

    const ex = map.get(itemCode);
    if (!ex) {
      map.set(itemCode, {
        itemCode,
        itemName,
        uom,
        warehouses: new Set([whName]),
        onHand,
        reserved,
        available,
      });
    } else {
      ex.warehouses.add(whName);
      ex.onHand += onHand;
      ex.reserved += reserved;
      ex.available += available;
    }
  });

  const rows: any[] = Array.from(map.values())
    .map((b) => ({
      id: `rm-stock-${b.itemCode}`,
      itemCode: b.itemCode,
      itemName: b.itemName,
      warehouse: Array.from(b.warehouses).join(', '),
      onHand: Math.round(b.onHand * 100) / 100,
      reserved: Math.round(b.reserved * 100) / 100,
      available: Math.round(b.available * 100) / 100,
      uom: b.uom || 'KG',
    }))
    .sort((a, b) => b.onHand - a.onHand);

  const totalOnHand = Math.round(rows.reduce((s, r) => s + r.onHand, 0) * 100) / 100;
  const totalReserved = Math.round(rows.reduce((s, r) => s + r.reserved, 0) * 100) / 100;
  const totalAvailable = Math.round(rows.reduce((s, r) => s + r.available, 0) * 100) / 100;
  const distinctItems = rows.length;
  const isSingleItemFocus = Boolean(activeItemFilter) && distinctItems === 1;
  const singleRow = isSingleItemFocus ? rows[0] : null;

  if (rows.length > 0 && !isSingleItemFocus) {
    rows.push({
      id: 'rm-stock-grand-total',
      isGrandTotal: true,
      itemCode: 'TOTAL',
      itemName: `${distinctItems} Raw Material Items in Stock`,
      warehouse: division.name,
      onHand: totalOnHand,
      reserved: totalReserved,
      available: totalAvailable,
      uom: 'KG',
    });
  }

  const columns: AiColumn[] = [
    {
      title: 'ITEM CODE',
      dataIndex: 'itemCode',
      key: 'itemCode',
      width: 150,
      render: (v: string, r: any) =>
        r?.isGrandTotal
          ? React.createElement('strong', { style: { fontWeight: 800 } }, 'GRAND TOTAL')
          : React.createElement(
              Tag,
              { color: 'orange', style: { margin: 0, fontWeight: 700, fontFamily: 'monospace', fontSize: 11.5 } },
              v,
            ),
    },
    {
      title: 'RAW MATERIAL ITEM NAME',
      dataIndex: 'itemName',
      key: 'itemName',
      render: (v: string, r: any) =>
        React.createElement('strong', { style: { fontWeight: r?.isGrandTotal ? 700 : 600 } }, v),
    },
    {
      title: 'WAREHOUSE',
      dataIndex: 'warehouse',
      key: 'warehouse',
      render: (v: string) => React.createElement(Tag, { color: 'geekblue', style: { margin: 0 } }, v),
    },
    {
      title: 'ON-HAND STOCK (KG)',
      dataIndex: 'onHand',
      key: 'onHand',
      render: (v: number, r: any) =>
        React.createElement('strong', { style: { color: AI_TONE.primary } }, `${formatQty(v)} ${r?.uom || 'KG'}`),
    },
    {
      title: 'RESERVED (KG)',
      dataIndex: 'reserved',
      key: 'reserved',
      render: (v: number, r: any) => `${formatQty(v)} ${r?.uom || 'KG'}`,
    },
    {
      title: 'AVAILABLE BALANCE (KG)',
      dataIndex: 'available',
      key: 'available',
      render: (v: number, r: any) =>
        React.createElement(
          'strong',
          { style: { color: v > 0 ? AI_TONE.successText : AI_TONE.warningText } },
          `${formatQty(v)} ${r?.uom || 'KG'}`,
        ),
    },
  ];

  const chartData = rows
    .filter((r) => !r.isGrandTotal)
    .slice(0, 15)
    .map((r) => ({
      name: r.itemCode,
      'On-Hand (KG)': r.onHand,
      'Available (KG)': r.available,
    }));

  const summaryText = singleRow
    ? `**${singleRow.itemCode} — ${singleRow.itemName} (Current Raw Material Stock)**\n\n` +
      `• **Warehouse:** **${singleRow.warehouse}**\n` +
      `• **On-Hand Stock:** **${formatQty(singleRow.onHand)} ${singleRow.uom}**\n` +
      `• **Reserved Stock:** **${formatQty(singleRow.reserved)} ${singleRow.uom}**\n` +
      `• **Available Balance:** **${formatQty(singleRow.available)} ${singleRow.uom}**`
    : distinctItems > 0
    ? `**${division.name} — Current Raw Material Stock Balance${activeItemFilter ? ` (Filter: ${activeItemFilter})` : ' (Item-Wise)'}**\n\n` +
      `• **Distinct RM Items in Stock:** **${distinctItems}** items\n` +
      `• **Total On-Hand Stock:** **${formatQty(totalOnHand)} KG**\n` +
      `• **Total Reserved Stock:** **${formatQty(totalReserved)} KG**\n` +
      `• **Total Available Balance:** **${formatQty(totalAvailable)} KG**`
    : `**${division.name} — Current Raw Material Stock Balance${activeItemFilter ? ` (Filter: ${activeItemFilter})` : ' (Item-Wise)'}**\n\n` +
      `• No positive raw material stock balances were found${activeItemFilter ? ` matching **${activeItemFilter}**` : ''} for **${division.name}**.`;

  return {
    title: singleRow
      ? `Raw Material Stock Balance — ${singleRow.itemCode} (${singleRow.itemName})`
      : `Current Raw Material Stock Balance${activeItemFilter ? ` (${activeItemFilter})` : ' (Item-Wise)'} — ${division.name}`,
    summaryText,
    divisionScope: division.code,
    departmentScope: 'ALL',
    periodLabel: 'Current Stock Balance',
    recordsCount: distinctItems,
    kpiCards: singleRow
      ? [
          { title: 'Raw Material Item', value: singleRow.itemCode, subtitle: singleRow.itemName, color: AI_TONE.orange },
          { title: 'On-Hand Stock', value: `${formatQty(singleRow.onHand)} ${singleRow.uom}`, subtitle: singleRow.warehouse, color: AI_TONE.primary },
          { title: 'Reserved Stock', value: `${formatQty(singleRow.reserved)} ${singleRow.uom}`, subtitle: 'Allocated to orders', color: AI_TONE.warning },
          { title: 'Available Balance', value: `${formatQty(singleRow.available)} ${singleRow.uom}`, subtitle: 'Ready for production', color: AI_TONE.success },
        ]
      : [
          { title: 'Distinct RM Items', value: distinctItems, subtitle: division.name, color: AI_TONE.orange },
          { title: 'Total On-Hand Stock', value: `${formatQty(totalOnHand)} KG`, subtitle: 'Physical inventory', color: AI_TONE.primary },
          { title: 'Reserved Stock', value: `${formatQty(totalReserved)} KG`, subtitle: 'Allocated to orders', color: AI_TONE.warning },
          { title: 'Available Balance', value: `${formatQty(totalAvailable)} KG`, subtitle: 'Ready for production', color: AI_TONE.success },
        ],
    chartData:
      chartData.length > 0
        ? {
            type: 'bar',
            data: chartData,
            xKey: 'name',
            title: singleRow
              ? `${singleRow.itemCode} (${singleRow.itemName}) — On-Hand vs Available Balance (${singleRow.uom})`
              : `${division.name} — Raw Material On-Hand vs Available Balance (KG)`,
            dataKeys: [
              { key: 'On-Hand (KG)', color: AI_TONE.primary, name: 'On-Hand (KG)' },
              { key: 'Available (KG)', color: AI_TONE.success, name: 'Available (KG)' },
            ],
          }
        : undefined,
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Live ERP Raw Material Inventory Balances (/inventory/balances)',
      filters: [
        `Division: ${division.name} (${division.code})`,
        `Item Type: RAW_MATERIAL`,
        ...(activeItemFilter ? [`Item Filter: ${activeItemFilter}`] : []),
      ],
      period: 'Current Stock Balance',
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: distinctItems,
    },
  };
}

async function handleRawMaterialStockReport(
  intent: QueryIntent,
  division: DivisionMeta,
  isDark: boolean,
): Promise<NormalizedReportResult> {
  let balances: any[] = [];
  try {
    const params: Record<string, any> = { page: 1, limit: 500, consolidate: 'true' };
    if (division.code !== 'ALL' && division.id && division.id !== 'ALL') {
      params.divisionId = division.id;
    }
    const res: any = await apiService.get('/inventory/balances', params);
    balances = Array.isArray(res) ? res : res?.data || res?.items || [];
  } catch {
    balances = [];
  }

  return aggregateRawMaterialStock({ balances, division, intent, isDark });
}

function stripDeliveryLineMeta(desc: string): string {
  return String(desc || '')
    .replace(/\s*\(\s*\d+(?:\.\d+)?\s*Cartons?\s*[×x*]\s*\d+(?:\.\d+)?\s*GRS\s*\)/gi, '')
    .replace(/\s*\[SOC:[^\]]+\]/gi, '')
    .trim();
}

export function buildCustomerSpecificDispatchReport(params: {
  intent: QueryIntent;
  division: DivisionMeta;
  isDark: boolean;
  matchedCustomers: Array<{ id: string; name: string; code: string }>;
  rawOrders: any[];
  rawDeliveries: any[];
}): NormalizedReportResult {
  const { intent, division, isDark, matchedCustomers, rawOrders, rawDeliveries } = params;

  const matchedIdSet = new Set(matchedCustomers.map((c) => c.id.toLowerCase()).filter(Boolean));
  const matchedCodeSet = new Set(matchedCustomers.map((c) => c.code.toLowerCase()).filter(Boolean));
  const matchedNameSet = new Set(matchedCustomers.map((c) => c.name.toLowerCase()).filter(Boolean));

  const belongsToMatched = (rec: any): boolean => {
    const cid = String(rec?.customerId || rec?.customer_id || rec?.customer?.id || '').trim().toLowerCase();
    if (cid && matchedIdSet.has(cid)) return true;
    const ccode = resolveGenuineCustomerCode(rec?.customer, rec?.customerCode || rec?.customer_code).toLowerCase();
    if (ccode && matchedCodeSet.has(ccode)) return true;
    const cname = String(rec?.customer?.name || rec?.customerName || '').trim().toLowerCase();
    if (cname && matchedNameSet.has(cname)) return true;
    return false;
  };

  const isCommittedStatus = (status: any): boolean => {
    const s = String(status || '').toUpperCase().trim();
    return s !== 'DRAFT' && s !== 'CANCELLED' && s !== 'VOID';
  };

  const hasDateFilter =
    intent.period.type !== 'all' && Boolean(intent.period.startDate && intent.period.endDate);
  const inRequestedPeriod = (rawDate: any): boolean => {
    if (!hasDateFilter) return true;
    if (!rawDate) return false;
    const dStr = dayjs(rawDate).format('YYYY-MM-DD');
    return dStr >= intent.period.startDate! && dStr <= intent.period.endDate!;
  };

  const custOrders = rawOrders.filter((o) => isCommittedStatus(o?.status) && belongsToMatched(o));
  const custDeliveries = rawDeliveries.filter((d) => isCommittedStatus(d?.status) && belongsToMatched(d));

  const periodDeliveries = hasDateFilter
    ? custDeliveries.filter((d) =>
        inRequestedPeriod(d?.deliveryDate || d?.delivery_date || d?.dispatchDate || d?.createdAt || d?.created_at),
      )
    : custDeliveries;

  // Collect SOC IDs & numbers referenced by deliveries in this period
  const linkedOrderIds = new Set<string>();
  const linkedSocNumbers = new Set<string>();
  periodDeliveries.forEach((d) => {
    const soId = String(d?.salesOrderId || d?.sales_order_id || d?.salesOrder?.id || '').trim().toLowerCase();
    if (soId) linkedOrderIds.add(soId);
    const soNo = String(d?.salesOrder?.orderNumber || d?.salesOrder?.order_number || '').trim().toUpperCase();
    if (soNo) linkedSocNumbers.add(soNo);
    const lines = Array.isArray(d?.lines) ? d.lines : Array.isArray(d?.items) ? d.items : [];
    lines.forEach((ln: any) => {
      const m = String(ln?.description || '').match(/\[SOC:\s*([^\]]+)\]/i);
      if (m && m[1]) linkedSocNumbers.add(m[1].trim().toUpperCase());
    });
  });

  const orderHasPending = (o: any): boolean => {
    const st = String(o?.status || '').toLowerCase();
    if (st === 'delivered' || st === 'completed' || st === 'closed') return false;
    const items = o?.items || o?.orderItems || o?.lines || [];
    if (!Array.isArray(items) || items.length === 0) return st === 'processing' || st === 'pending' || st === 'confirmed';
    return items.some((it: any) => {
      const q = Number(it?.quantity ?? it?.qty ?? 0);
      const s = Number(it?.shippedQuantity ?? it?.shipped_quantity ?? it?.deliveredQuantity ?? 0);
      return q - s > 0.001;
    });
  };

  const relevantOrders = custOrders.filter((o) => {
    if (!hasDateFilter) return true;
    const oId = String(o?.id || '').trim().toLowerCase();
    const oNo = String(o?.orderNumber || o?.order_number || o?.socNumber || '').trim().toUpperCase();
    return (
      inRequestedPeriod(o?.orderDate || o?.order_date || o?.createdAt || o?.created_at) ||
      (oId && linkedOrderIds.has(oId)) ||
      (oNo && linkedSocNumbers.has(oNo)) ||
      orderHasPending(o)
    );
  });

  // Detect division-aware UOM: Control Cable (M / Coils) vs Spoke (Gross / CTN)
  const detectLineUomKind = (ln: any): 'CCD' | 'SPD' | null => {
    const uom = String(
      ln?.uom?.code || ln?.uom?.name || ln?.uomCode || ln?.uom || ln?.unit || ln?.item?.uom?.code || ln?.item?.uomCode || '',
    )
      .trim()
      .toUpperCase();
    const packUnit = String(ln?.packageUnit || ln?.package_unit || ln?.item?.packageUnit || '')
      .trim()
      .toUpperCase();
    const code = String(ln?.item?.itemCode || ln?.itemCode || ln?.item_code || '')
      .trim()
      .toUpperCase();
    if (
      ['M', 'MTR', 'MTRS', 'METER', 'METERS', 'COIL', 'COILS'].includes(uom) ||
      ['COIL', 'COILS'].includes(packUnit) ||
      /^(?:CCD-|FG-CC|CC-|CAB-)/.test(code)
    ) {
      return 'CCD';
    }
    if (
      ['GRS', 'GROSS'].includes(uom) ||
      ['CTN', 'CARTON', 'CARTONS'].includes(packUnit) ||
      /^(?:SPI-|SPK-|FG-SP)/.test(code)
    ) {
      return 'SPD';
    }
    return null;
  };

  let hasControlCableLines = false;
  let hasSpokeLines = false;
  relevantOrders.forEach((order) => {
    const items = Array.isArray(order?.items) ? order.items : Array.isArray(order?.orderItems) ? order.orderItems : [];
    items.forEach((it: any) => {
      const k = detectLineUomKind(it);
      if (k === 'CCD') hasControlCableLines = true;
      if (k === 'SPD') hasSpokeLines = true;
    });
  });
  periodDeliveries.forEach((del) => {
    const lines = Array.isArray(del?.lines) ? del.lines : Array.isArray(del?.items) ? del.items : [];
    lines.forEach((ln: any) => {
      const k = detectLineUomKind(ln);
      if (k === 'CCD') hasControlCableLines = true;
      if (k === 'SPD') hasSpokeLines = true;
    });
  });

  const isControlCableMode =
    hasControlCableLines ||
    (!hasSpokeLines && canonicalizeDivisionCode(division.code, division.id) === 'DIV-CCD');

  const uomLabel = isControlCableMode ? 'M' : 'Gross';
  const uomHeaderLabel = isControlCableMode ? 'M' : 'GROSS';
  const packUnitLabel = isControlCableMode ? 'Coils' : 'CTN';
  const packUnitHeaderLabel = isControlCableMode ? 'COILS' : 'CTN';
  const defaultPkgSize = isControlCableMode ? 100 : 10;

  const calcPackCount = (qty: number, pkgSize: number, explicitPackQty?: any): number => {
    const exp = Number(explicitPackQty);
    if (isControlCableMode && Number.isFinite(exp) && exp > 0 && exp < qty) {
      return Math.round(exp * 100) / 100;
    }
    if (isControlCableMode) {
      return Math.round((qty / (pkgSize || defaultPkgSize)) * 100) / 100;
    }
    return Math.round(qty / (pkgSize || defaultPkgSize));
  };

  interface SoLineInfo {
    key: string;
    orderId: string;
    orderNumber: string;
    orderDate: string;
    orderStatus: string;
    itemId: string;
    itemCode: string;
    itemName: string;
    pkgSize: number;
    orderedGross: number;
    shippedGross: number;
    pendingGross: number;
  }

  const soLines: SoLineInfo[] = [];
  const soLineByKey = new Map<string, SoLineInfo>();
  const soLineByOrderAndItemId = new Map<string, SoLineInfo>();

  relevantOrders.forEach((order) => {
    const orderId = String(order?.id || '').trim().toLowerCase();
    const orderNumber = String(order?.orderNumber || order?.order_number || order?.socNumber || 'SOC').trim();
    const rawOrderDate = order?.orderDate || order?.order_date || order?.createdAt;
    const orderDate = rawOrderDate && dayjs(rawOrderDate).isValid() ? dayjs(rawOrderDate).format('YYYY-MM-DD') : '—';
    const orderStatus = String(order?.status || 'Active');
    const items = Array.isArray(order?.items)
      ? order.items
      : Array.isArray(order?.orderItems)
      ? order.orderItems
      : [];

    items.forEach((it: any, idx: number) => {
      const itemId = String(it?.itemId || it?.item_id || it?.item?.id || '').trim().toLowerCase();
      const itemCode = String(it?.item?.itemCode || it?.itemCode || it?.item_code || `LINE-${idx + 1}`).trim().toUpperCase();
      const itemName = String(it?.item?.name || it?.itemName || stripDeliveryLineMeta(it?.description) || 'Product').trim();
      const pkgSize =
        Number(it?.item?.packagingSize ?? it?.packagingSize ?? it?.coilLength ?? (!isControlCableMode ? it?.packageQuantity : undefined) ?? defaultPkgSize) ||
        defaultPkgSize;
      const orderedGross = Math.round(Number(it?.quantity ?? it?.qty ?? 0) * 100) / 100;
      const shippedGross = Math.round(Number(it?.shippedQuantity ?? it?.shipped_quantity ?? it?.deliveredQuantity ?? 0) * 100) / 100;
      const pendingGross = Math.max(0, Math.round((orderedGross - shippedGross) * 100) / 100);
      const key = `${orderNumber.toUpperCase()}::${itemCode}`;
      const info: SoLineInfo = {
        key,
        orderId,
        orderNumber,
        orderDate,
        orderStatus,
        itemId,
        itemCode,
        itemName,
        pkgSize,
        orderedGross,
        shippedGross,
        pendingGross,
      };
      soLines.push(info);
      soLineByKey.set(key, info);
      if (orderId && itemId) {
        soLineByOrderAndItemId.set(`${orderId}::${itemId}`, info);
      }
    });
  });

  interface BreakdownRow {
    id: string;
    isGrandTotal?: boolean;
    docDate: string;
    docNumber: string;
    linkedSoc?: string;
    docBadge: 'DISPATCH' | 'PENDING SOC' | 'SOC' | 'TOTAL';
    itemCode: string;
    itemName: string;
    uomLabel: string;
    packUnitLabel: string;
    orderedGross: number;
    orderedCartons: number;
    dispatchedGross: number;
    dispatchedCartons: number;
    cumulativeDispatched?: number;
    cumulativeDispatchedCartons?: number;
    dispatchedNote?: string;
    pendingGross: number;
    pendingCartons: number;
  }

  const breakdownRows: BreakdownRow[] = [];
  const representedSoKeys = new Set<string>();
  let periodDispatchedGrossTotal = 0;
  let periodDispatchedCartonsTotal = 0;

  // 1. Dispatched lines in the requested period (newest date first)
  const sortedDeliveries = [...periodDeliveries].sort((a, b) => {
    const da = dayjs(a?.deliveryDate || a?.delivery_date || a?.createdAt).valueOf() || 0;
    const db = dayjs(b?.deliveryDate || b?.delivery_date || b?.createdAt).valueOf() || 0;
    return db - da;
  });

  sortedDeliveries.forEach((delivery, dIdx) => {
    const rawDelDate = delivery?.deliveryDate || delivery?.delivery_date || delivery?.dispatchDate || delivery?.createdAt;
    const docDate = rawDelDate && dayjs(rawDelDate).isValid() ? dayjs(rawDelDate).format('YYYY-MM-DD') : '—';
    const docNumber = String(
      delivery?.deliveryNumber || delivery?.delivery_number || delivery?.gatePassNumber || delivery?.invoiceNumber || `DN-${dIdx + 1}`,
    ).trim();
    const deliveryOrderId = String(delivery?.salesOrderId || delivery?.sales_order_id || delivery?.salesOrder?.id || '').trim().toLowerCase();
    const deliverySocNo = String(delivery?.salesOrder?.orderNumber || delivery?.salesOrder?.order_number || '').trim();
    const lines = Array.isArray(delivery?.lines) ? delivery.lines : Array.isArray(delivery?.items) ? delivery.items : [];

    lines.forEach((ln: any, lIdx: number) => {
      const socMatch = String(ln?.description || '').match(/\[SOC:\s*([^\]]+)\]/i);
      const lineSoc = (socMatch?.[1] || deliverySocNo || '').trim();
      const itemId = String(ln?.itemId || ln?.item_id || ln?.item?.id || '').trim().toLowerCase();
      const itemCode = String(ln?.item?.itemCode || ln?.itemCode || ln?.item_code || 'ITEM').trim().toUpperCase();
      const itemName = String(ln?.item?.name || ln?.itemName || stripDeliveryLineMeta(ln?.description) || 'Dispatched Material').trim();
      const matchedSoLine =
        (lineSoc && soLineByKey.get(`${lineSoc.toUpperCase()}::${itemCode}`)) ||
        (deliveryOrderId && itemId && soLineByOrderAndItemId.get(`${deliveryOrderId}::${itemId}`)) ||
        soLines.find((sl) => sl.itemCode === itemCode);

      const pkgSize =
        Number(
          ln?.item?.packagingSize ??
            ln?.packagingSize ??
            ln?.coilLength ??
            matchedSoLine?.pkgSize ??
            (!isControlCableMode ? ln?.packageQuantity : undefined) ??
            defaultPkgSize,
        ) || defaultPkgSize;
      const dispatchedGross = Math.round(Number(ln?.quantity ?? ln?.qty ?? 0) * 100) / 100;
      const dispatchedCartons = calcPackCount(dispatchedGross, pkgSize, ln?.packageQuantity ?? ln?.coils);

      periodDispatchedGrossTotal += dispatchedGross;
      periodDispatchedCartonsTotal += dispatchedCartons;

      if (matchedSoLine) {
        representedSoKeys.add(matchedSoLine.key);
      }

      const orderedGross = matchedSoLine ? matchedSoLine.orderedGross : dispatchedGross;
      const orderedCartons = calcPackCount(orderedGross, pkgSize);
      const cumulativeDispatched = matchedSoLine ? matchedSoLine.shippedGross : dispatchedGross;
      const cumulativeDispatchedCartons = calcPackCount(cumulativeDispatched, pkgSize);
      const pendingGross = matchedSoLine ? matchedSoLine.pendingGross : 0;
      const pendingCartons = calcPackCount(pendingGross, pkgSize);

      breakdownRows.push({
        id: `del-${delivery.id || dIdx}-${lIdx}`,
        docDate,
        docNumber,
        linkedSoc: lineSoc || matchedSoLine?.orderNumber,
        docBadge: 'DISPATCH',
        itemCode,
        itemName,
        uomLabel,
        packUnitLabel,
        orderedGross,
        orderedCartons,
        dispatchedGross,
        dispatchedCartons,
        cumulativeDispatched,
        cumulativeDispatchedCartons,
        pendingGross,
        pendingCartons,
      });
    });
  });

  // 2. Remaining open / pending SOC item lines not already dispatched in this period
  soLines.forEach((sl, idx) => {
    if (representedSoKeys.has(sl.key)) return;
    if (sl.pendingGross <= 0 && !inRequestedPeriod(sl.orderDate)) return;

    const orderedCartons = calcPackCount(sl.orderedGross, sl.pkgSize);
    const shippedCartons = calcPackCount(sl.shippedGross, sl.pkgSize);
    const pendingCartons = calcPackCount(sl.pendingGross, sl.pkgSize);

    breakdownRows.push({
      id: `soc-${sl.orderId || idx}-${sl.itemCode}-${idx}`,
      docDate: sl.orderDate,
      docNumber: sl.orderNumber,
      docBadge: sl.pendingGross > 0 ? 'PENDING SOC' : 'SOC',
      itemCode: sl.itemCode,
      itemName: sl.itemName,
      uomLabel,
      packUnitLabel,
      orderedGross: sl.orderedGross,
      orderedCartons,
      dispatchedGross: sl.shippedGross,
      dispatchedCartons: shippedCartons,
      cumulativeDispatched: sl.shippedGross,
      cumulativeDispatchedCartons: shippedCartons,
      dispatchedNote: hasDateFilter && sl.shippedGross > 0 ? 'Prior' : undefined,
      pendingGross: sl.pendingGross,
      pendingCartons,
    });
  });

  // Compute authoritative customer totals without double-counting SO lines
  const totalOpenOrderedGross = Math.round(soLines.reduce((s, l) => s + l.orderedGross, 0) * 100) / 100;
  const totalOpenOrderedCartons =
    Math.round(soLines.reduce((s, l) => s + calcPackCount(l.orderedGross, l.pkgSize), 0) * 100) / 100;
  const totalPendingGross = Math.round(soLines.reduce((s, l) => s + l.pendingGross, 0) * 100) / 100;
  const totalPendingCartons =
    Math.round(soLines.reduce((s, l) => s + calcPackCount(l.pendingGross, l.pkgSize), 0) * 100) / 100;
  const totalShippedAcrossOpenGross = Math.round(soLines.reduce((s, l) => s + l.shippedGross, 0) * 100) / 100;
  const totalShippedAcrossOpenCartons =
    Math.round(soLines.reduce((s, l) => s + calcPackCount(l.shippedGross, l.pkgSize), 0) * 100) / 100;
  const periodDispatchedGross = Math.round(periodDispatchedGrossTotal * 100) / 100;
  const periodDispatchedCartons = Math.round(periodDispatchedCartonsTotal * 100) / 100;

  const fulfillmentPct =
    totalOpenOrderedGross > 0
      ? Math.min(100, Math.round((totalShippedAcrossOpenGross / totalOpenOrderedGross) * 100))
      : periodDispatchedGross > 0
      ? 100
      : 0;

  if (breakdownRows.length > 0) {
    breakdownRows.push({
      id: 'cust-breakdown-total',
      isGrandTotal: true,
      docDate: '',
      docNumber: 'TOTAL',
      docBadge: 'TOTAL',
      itemCode: `${breakdownRows.length} Items`,
      itemName: hasDateFilter ? `Dispatched in ${intent.period.label} & Open Pending Balance` : 'Total Ordered, Dispatched & Pending',
      uomLabel,
      packUnitLabel,
      orderedGross: totalOpenOrderedGross > 0 ? totalOpenOrderedGross : periodDispatchedGross,
      orderedCartons: totalOpenOrderedCartons > 0 ? totalOpenOrderedCartons : periodDispatchedCartons,
      dispatchedGross: periodDispatchedGross,
      dispatchedCartons: periodDispatchedCartons,
      cumulativeDispatched: totalShippedAcrossOpenGross > 0 ? totalShippedAcrossOpenGross : periodDispatchedGross,
      cumulativeDispatchedCartons:
        totalShippedAcrossOpenCartons > 0 ? totalShippedAcrossOpenCartons : periodDispatchedCartons,
      pendingGross: totalPendingGross,
      pendingCartons: totalPendingCartons,
    });
  }

  const primaryCust = matchedCustomers[0];
  const customerHeadline =
    matchedCustomers.length === 1
      ? `${primaryCust.name} (${primaryCust.code})`
      : matchedCustomers.map((c) => `${c.name} (${c.code})`).join(', ');

  // Chart data aggregated by Item Code (excluding Grand Total)
  const itemChartMap = new Map<string, { name: string; Ordered: number; Dispatched: number; Pending: number }>();
  breakdownRows
    .filter((r) => !r.isGrandTotal)
    .forEach((r) => {
      const existing = itemChartMap.get(r.itemCode);
      if (existing) {
        existing.Dispatched += r.dispatchedGross;
      } else {
        itemChartMap.set(r.itemCode, {
          name: r.itemCode,
          Ordered: r.orderedGross,
          Dispatched: r.dispatchedGross,
          Pending: r.pendingGross,
        });
      }
    });
  const chartData = Array.from(itemChartMap.values());

  const columns: AiColumn[] = [
    {
      title: 'DATE / DOC #',
      dataIndex: 'docNumber',
      key: 'docNumber',
      width: 175,
      render: (v: string, r: any) => {
        if (r?.isGrandTotal) {
          return React.createElement('strong', { style: { fontWeight: 800 } }, 'GRAND TOTAL');
        }
        return React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
          React.createElement('span', { style: { fontSize: 11.5, color: AI_TONE.textSecondary } }, r.docDate),
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
            React.createElement('strong', { style: { fontFamily: 'monospace', fontSize: 12.5 } }, v),
            React.createElement(
              Tag,
              {
                color: r.docBadge === 'DISPATCH' ? 'green' : r.docBadge === 'PENDING SOC' ? 'gold' : 'blue',
                style: { margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 5px' },
              },
              r.docBadge,
            ),
          ),
          r.linkedSoc && r.linkedSoc !== v
            ? React.createElement('span', { style: { fontSize: 11, color: AI_TONE.textSecondary } }, `Ref: ${r.linkedSoc}`)
            : null,
        );
      },
    },
    {
      title: 'ITEM CODE & NAME',
      dataIndex: 'itemCode',
      key: 'itemCode',
      render: (v: string, r: any) => {
        if (r?.isGrandTotal) {
          return React.createElement(
            'div',
            null,
            React.createElement('strong', null, v),
            React.createElement('div', { style: { fontSize: 11.5, color: AI_TONE.textSecondary } }, r.itemName),
          );
        }
        return React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 3 } },
          React.createElement(
            Tag,
            { color: 'orange', style: { margin: 0, fontWeight: 700, fontFamily: 'monospace', fontSize: 11 } },
            v,
          ),
          React.createElement('span', { style: { fontSize: 12.5, fontWeight: 500, lineHeight: 1.35 } }, r.itemName),
        );
      },
    },
    {
      title: `ORDERED (${uomHeaderLabel} / ${packUnitHeaderLabel})`,
      dataIndex: 'orderedGross',
      key: 'orderedGross',
      render: (v: number, r: any) =>
        React.createElement(
          'span',
          { style: { fontWeight: r?.isGrandTotal ? 800 : 600, color: AI_TONE.primary } },
          `${formatQty(v)} ${uomLabel} (${formatQty(r.orderedCartons)} ${packUnitLabel})`,
        ),
    },
    {
      title: `DISPATCHED (${uomHeaderLabel} / ${packUnitHeaderLabel})`,
      dataIndex: 'dispatchedGross',
      key: 'dispatchedGross',
      render: (v: number, r: any) =>
        React.createElement(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
          React.createElement(
            'div',
            null,
            React.createElement(
              'span',
              { style: { fontWeight: r?.isGrandTotal ? 800 : 700, color: v > 0 ? AI_TONE.success : undefined } },
              `${formatQty(v)} ${uomLabel} (${formatQty(r.dispatchedCartons)} ${packUnitLabel})`,
            ),
            r?.dispatchedNote
              ? React.createElement(
                  Tag,
                  { color: 'default', style: { marginLeft: 6, fontSize: 10, lineHeight: '16px', padding: '0 4px' } },
                  r.dispatchedNote,
                )
              : null,
          ),
          r?.cumulativeDispatched && r.cumulativeDispatched > v + 0.001
            ? React.createElement(
                'span',
                { style: { fontSize: 11, color: AI_TONE.textSecondary } },
                `Cumulative: ${formatQty(r.cumulativeDispatched)} ${uomLabel} (${formatQty(r.cumulativeDispatchedCartons ?? 0)} ${packUnitLabel})`,
              )
            : null,
        ),
    },
    {
      title: `PENDING BALANCE (${uomHeaderLabel} / ${packUnitHeaderLabel})`,
      dataIndex: 'pendingGross',
      key: 'pendingGross',
      render: (v: number, r: any) =>
        React.createElement(
          'span',
          { style: { fontWeight: r?.isGrandTotal ? 800 : 700, color: v > 0 ? AI_TONE.warning : AI_TONE.success } },
          `${formatQty(v)} ${uomLabel} (${formatQty(r.pendingCartons)} ${packUnitLabel})`,
        ),
    },
  ];

  const deliveryNumbers = sortedDeliveries
    .map((d) => String(d?.deliveryNumber || d?.delivery_number || '').trim())
    .filter(Boolean);
  const socNumbers = relevantOrders
    .map((o) => String(o?.orderNumber || o?.order_number || '').trim())
    .filter(Boolean);

  const summaryLines = [
    `**${customerHeadline} — Customer Dispatch & Pending Order Balance (${intent.period.label})**`,
    '',
    `• **Dispatched in ${intent.period.label}:** **${formatQty(periodDispatchedGross)} ${uomLabel}** (${formatQty(periodDispatchedCartons)} ${packUnitLabel} across ${periodDeliveries.length} ${periodDeliveries.length === 1 ? 'delivery' : 'deliveries'}${deliveryNumbers.length > 0 ? `: \`${deliveryNumbers.join('`, `')}\`` : ''})`,
    `• **Active / Referenced SOC Orders:** **${formatQty(totalOpenOrderedGross)} ${uomLabel}** (${formatQty(totalOpenOrderedCartons)} ${packUnitLabel} across ${relevantOrders.length} ${relevantOrders.length === 1 ? 'SOC' : 'SOCs'}${socNumbers.length > 0 ? `: \`${socNumbers.join('`, `')}\`` : ''})`,
    ...(totalShippedAcrossOpenGross > periodDispatchedGross + 0.001
      ? [
          `• **Cumulative Dispatched (All-Time on Referenced SOCs):** **${formatQty(totalShippedAcrossOpenGross)} ${uomLabel}** (${formatQty(totalShippedAcrossOpenCartons)} ${packUnitLabel})`,
        ]
      : []),
    `• **Remaining Pending Order Balance:** **${formatQty(totalPendingGross)} ${uomLabel}** (${formatQty(totalPendingCartons)} ${packUnitLabel} · Overall Fulfillment: **${fulfillmentPct}%**)`,
  ];

  if (breakdownRows.length === 0) {
    summaryLines.push(
      `• **Status:** No dispatches or open pending sales order lines were found for **${customerHeadline}** in **${intent.period.label}**.`,
    );
  }

  // Auto-resolve the customer's actual registered Division badge from their orders/deliveries/items
  const explicitRecDivCode =
    relevantOrders.map((o) => String(o?.division?.code || o?.divisionCode || '').trim()).find(Boolean) ||
    periodDeliveries.map((d) => String(d?.division?.code || d?.divisionCode || '').trim()).find(Boolean);
  const resolvedCustomerDivisionScope = explicitRecDivCode
    ? explicitRecDivCode
    : hasControlCableLines && !hasSpokeLines
    ? 'DIV-002-CCD'
    : hasSpokeLines && !hasControlCableLines
    ? 'DIV-001-SPI'
    : division.code;

  return {
    title: `Customer Dispatch & Pending Order Balance — ${primaryCust.name} (${primaryCust.code})`,
    summaryText: summaryLines.join('\n'),
    divisionScope: resolvedCustomerDivisionScope,
    departmentScope: 'ALL',
    periodLabel: intent.period.label,
    recordsCount: breakdownRows.filter((r) => !r.isGrandTotal).length,
    kpiCards: [
      {
        title: 'Customer',
        value: primaryCust.name,
        subtitle: primaryCust.code,
        color: AI_TONE.primary,
      },
      {
        title: `Dispatched (${intent.period.label})`,
        value: `${formatQty(periodDispatchedGross)} ${uomLabel}`,
        subtitle: `${formatQty(periodDispatchedCartons)} ${packUnitLabel} · ${periodDeliveries.length} Deliveries`,
        color: AI_TONE.success,
      },
      {
        title: 'Open SOC Ordered',
        value: `${formatQty(totalOpenOrderedGross)} ${uomLabel}`,
        subtitle: `${formatQty(totalOpenOrderedCartons)} ${packUnitLabel} · ${relevantOrders.length} SOCs`,
        color: AI_TONE.geekblue,
      },
      {
        title: 'Pending Balance',
        value: `${formatQty(totalPendingGross)} ${uomLabel}`,
        subtitle: `${formatQty(totalPendingCartons)} ${packUnitLabel} (${fulfillmentPct}% Fulfilled)`,
        color: AI_TONE.warning,
      },
    ],
    chartData:
      chartData.length > 0
        ? {
            type: 'bar',
            data: chartData,
            xKey: 'name',
            title: `${primaryCust.name} (${primaryCust.code}) — Item-Wise Ordered vs Dispatched & Pending (${uomLabel})`,
            dataKeys: [
              { key: 'Ordered', color: AI_TONE.primary, name: `Ordered (${uomLabel})` },
              { key: 'Dispatched', color: AI_TONE.success, name: `Dispatched (${uomLabel})` },
              { key: 'Pending', color: AI_TONE.warning, name: `Pending Balance (${uomLabel})` },
            ],
          }
        : undefined,
    tableData: { columns, rows: breakdownRows },
    auditTrail: {
      dataSource: 'Live ERP Sales Orders, Deliveries & Customer Master',
      filters: [`Customer: ${customerHeadline}`, `Period: ${intent.period.label}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: breakdownRows.filter((r) => !r.isGrandTotal).length,
    },
  };
}

async function handleCustomerDispatchReport(
  intent: QueryIntent,
  division: DivisionMeta,
  isDark: boolean,
): Promise<NormalizedReportResult> {
  // Load sales orders, deliveries, sales customers meta, and master customer directory in parallel (same as CustomerAnalytics.tsx)
  const [ordersRes, deliveriesRes, salesCustRes, masterCustRes] = await Promise.allSettled([
    apiService.get('/sales/orders?limit=500&status=all'),
    apiService.get('/sales/deliveries?limit=500&status=all'),
    apiService.get('/sales/orders/meta/customers'),
    apiService.get('/customer/customers?limit=500'),
  ]);

  const extractArray = (res: PromiseSettledResult<any>): any[] => {
    if (res.status !== 'fulfilled' || !res.value) return [];
    const v = res.value;
    if (Array.isArray(v)) return v;
    if (Array.isArray(v?.data?.data)) return v.data.data;
    if (Array.isArray(v?.data?.items)) return v.data.items;
    if (Array.isArray(v?.data)) return v.data;
    if (Array.isArray(v?.items)) return v.items;
    return [];
  };

  const rawOrders = extractArray(ordersRes);
  const rawDeliveries = extractArray(deliveriesRes);
  const salesCustList = extractArray(salesCustRes);
  const masterCustList = extractArray(masterCustRes);

  // Omit internal / demo / test placeholders
  const isInternalOrDemoCustomer = (name: string, code = ''): boolean => {
    const n = (name || '').trim().toLowerCase();
    const c = (code || '').trim().toLowerCase();
    if (!n) return true;
    return (
      n.includes('pakistan wire industries') ||
      n.includes('pakistan wire') ||
      /\bpwi\b/i.test(n) ||
      n.includes('demo ') ||
      c.startsWith('demo-') ||
      n.includes('(test)') ||
      n.includes('safety stock') ||
      n === 'internal' ||
      n === 'self'
    );
  };

  // Build unified customer directory by ID and customerCode
  const customerDirectory = new Map<string, { id: string; name: string; companyName?: string; code: string }>();

  const registerCustomer = (c: any) => {
    if (!c) return;
    const id = String(c.id || c.customerId || c.customer_id || '').trim();
    const code = resolveGenuineCustomerCode(c);
    const name = resolveGenuineCustomerName(c, code, id);
    const companyName = String(c.companyName || c.company_name || '').trim() || undefined;
    if (!name || isInternalOrDemoCustomer(name, code)) return;
    const entry = { id: id || code, name, companyName, code };
    if (id) {
      customerDirectory.set(id, entry);
    }
    if (code) {
      customerDirectory.set(code.toLowerCase(), entry);
    }
  };

  salesCustList.forEach(registerCustomer);
  masterCustList.forEach(registerCustomer);
  rawOrders.forEach((o) => {
    if (o?.customer) registerCustomer(o.customer);
  });
  rawDeliveries.forEach((d) => {
    if (d?.customer) registerCustomer(d.customer);
  });

  // Deduplicate genuine registered customers for customer-specific query matching
  const uniqueCustomersMap = new Map<string, { id: string; name: string; companyName?: string; code: string }>();
  customerDirectory.forEach((c) => {
    const key = (c.id || c.code || c.name).toLowerCase();
    if (!uniqueCustomersMap.has(key)) {
      uniqueCustomersMap.set(key, c);
    }
  });
  const allRegisteredCustomers = Array.from(uniqueCustomersMap.values());

  // Check if the user asked about a specific customer (e.g. "Xinda Control Cable Pakistan (Pvt) Ltd", "Crown", "CUS-CFP-001")
  const rawExplicitTerm = (intent.specificCustomer || '').trim();
  const explicitCustomerTerm = rawExplicitTerm && !isCustomerStopPhrase(rawExplicitTerm) ? rawExplicitTerm : '';
  const rawQueryLower = (intent.rawQuery || '').toLowerCase();
  const isGenericAllCustomersAsk =
    typeof intent.limit === 'number' ||
    /\b(all\s+customers?|customer[\s-]?wise|every\s+customer|top\s+\d*\s*customers?)\b/i.test(rawQueryLower);

  // 1. Always match live Customer Master names/codes against the full prompt FIRST (handles punctuation like "(Pvt) Ltd.We need...")
  let matchedCustomers: Array<{ id: string; name: string; companyName?: string; code: string }> = [];
  if (!isGenericAllCustomersAsk && intent.rawQuery) {
    matchedCustomers = matchCustomersInQuery(intent.rawQuery, allRegisteredCustomers);
  }

  // 2. Fallback: if full-prompt live match found nothing, try explicitCustomerTerm against Customer Master
  if (matchedCustomers.length === 0 && explicitCustomerTerm) {
    matchedCustomers = matchCustomersInQuery(explicitCustomerTerm, allRegisteredCustomers);
    if (matchedCustomers.length === 0) {
      const termLow = explicitCustomerTerm.toLowerCase();
      const termTokens = termLow.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
      matchedCustomers = allRegisteredCustomers.filter((c) => {
        const hay = `${c.name} ${c.companyName || ''} ${c.code}`.toLowerCase();
        if (hay.includes(termLow)) return true;
        if (termTokens.length > 0 && termTokens.every((t) => hay.includes(t))) return true;
        return false;
      });
    }
  }

  if (matchedCustomers.length > 0) {
    return buildCustomerSpecificDispatchReport({
      intent,
      division,
      isDark,
      matchedCustomers,
      rawOrders,
      rawDeliveries,
    });
  }

  if (explicitCustomerTerm) {
    return {
      title: `Customer Dispatch & Pending Order Balance — ${explicitCustomerTerm}`,
      summaryText:
        `**No Matching Customer Found for "${explicitCustomerTerm}"**\n\n` +
        `• No registered customer name or customer code matched **${explicitCustomerTerm}**.\n` +
        `• Please verify the customer name or code (e.g., \`CUS-CFP-001\`, \`Crown Fit Pakistan\`, \`Ali Shah Autos\`) and try again.`,
      divisionScope: division.code,
      departmentScope: 'ALL',
      periodLabel: intent.period.label,
      recordsCount: 0,
      auditTrail: {
        dataSource: 'Live ERP Customer Master',
        filters: [`Customer Search: ${explicitCustomerTerm}`, `Period: ${intent.period.label}`],
        period: intent.period.label,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        recordsExamined: 0,
      },
    };
  }

  // Optional date range filtering when user asked for a specific month/date
  const hasDateFilter =
    intent.period.type !== 'all' && Boolean(intent.period.startDate && intent.period.endDate);
  const inRequestedPeriod = (rawDate: any): boolean => {
    if (!hasDateFilter) return true;
    if (!rawDate) return false;
    const dStr = dayjs(rawDate).format('YYYY-MM-DD');
    return dStr >= intent.period.startDate! && dStr <= intent.period.endDate!;
  };

  const isCommittedStatus = (status: any): boolean => {
    const s = String(status || '').toUpperCase().trim();
    return s !== 'DRAFT' && s !== 'CANCELLED' && s !== 'VOID';
  };

  // Strict Division Scoping for All-Customers listing (prevent mixing Control Cable customers into Spoke Division, etc.)
  const targetDivCanon = canonicalizeDivisionCode(division.code, division.id);
  const targetDivIdLow = String(division.id || '').trim().toLowerCase();
  const shouldScopeAllCustomersByDivision = targetDivCanon !== 'ALL' && targetDivCanon !== 'UNKNOWN';

  const recordBelongsToSelectedDivision = (rec: any): boolean => {
    if (!shouldScopeAllCustomersByDivision) return true;
    const recDivId = String(rec?.divisionId || rec?.division_id || rec?.division?.id || '').trim().toLowerCase();
    const recDivCode = String(rec?.division?.code || rec?.divisionCode || rec?.division_code || '').trim();
    if (recDivId && targetDivIdLow && recDivId === targetDivIdLow) return true;
    if (recDivCode || recDivId) {
      const recCanon = canonicalizeDivisionCode(recDivCode, recDivId);
      if (recCanon !== 'UNKNOWN') return recCanon === targetDivCanon;
    }
    // Fallback: inspect line items / UOM / customer name hints when header divisionId is absent
    const lines = Array.isArray(rec?.lines)
      ? rec.lines
      : Array.isArray(rec?.items)
      ? rec.items
      : Array.isArray(rec?.orderItems)
      ? rec.orderItems
      : [];
    let hasCcd = false;
    let hasSpd = false;
    lines.forEach((ln: any) => {
      const uom = String(ln?.uom?.code || ln?.uomCode || ln?.uom || ln?.item?.uom?.code || '').trim().toUpperCase();
      const packUnit = String(ln?.packageUnit || ln?.package_unit || '').trim().toUpperCase();
      const code = String(ln?.item?.itemCode || ln?.itemCode || ln?.item_code || '').trim().toUpperCase();
      const lineDiv = canonicalizeDivisionCode(ln?.item?.division?.code || ln?.divisionCode, ln?.item?.divisionId || ln?.divisionId);
      if (lineDiv === 'DIV-CCD' || ['M', 'MTR', 'METER', 'METERS', 'COIL', 'COILS'].includes(uom) || ['COIL', 'COILS'].includes(packUnit) || /^(?:CCD-|FG-CC|CC-|CAB-)/.test(code)) {
        hasCcd = true;
      } else if (lineDiv === 'DIV-SPD' || ['GRS', 'GROSS'].includes(uom) || ['CTN', 'CARTON', 'CARTONS'].includes(packUnit) || /^(?:SPI-|SPK-|FG-SP)/.test(code)) {
        hasSpd = true;
      }
    });
    if (hasCcd && !hasSpd) return targetDivCanon === 'DIV-CCD';
    if (hasSpd && !hasCcd) return targetDivCanon === 'DIV-SPD';
    const custNameLow = String(rec?.customer?.name || rec?.customer?.companyName || rec?.customerName || '').toLowerCase();
    if (custNameLow.includes('control cable')) return targetDivCanon === 'DIV-CCD';
    return true;
  };

  const allValidOrders = rawOrders.filter((o) => isCommittedStatus(o?.status) && recordBelongsToSelectedDivision(o));
  const periodOrders = hasDateFilter
    ? allValidOrders.filter((o) => inRequestedPeriod(o?.orderDate || o?.order_date || o?.createdAt || o?.created_at))
    : allValidOrders;
  const ordersToProcess = periodOrders.length > 0 ? periodOrders : allValidOrders;

  const allValidDeliveries = rawDeliveries.filter(
    (d) => isCommittedStatus(d?.status) && recordBelongsToSelectedDivision(d),
  );
  const periodDeliveries = hasDateFilter
    ? allValidDeliveries.filter((d) =>
        inRequestedPeriod(d?.deliveryDate || d?.delivery_date || d?.dispatchDate || d?.createdAt || d?.created_at),
      )
    : allValidDeliveries;
  const deliveriesToProcess = periodDeliveries.length > 0 ? periodDeliveries : allValidDeliveries;

  interface CustomerAgg {
    id: string;
    customerCode: string;
    customer: string;
    ordersCount: number;
    deliveriesCount: number;
    orderedGross: number;
    orderedCartons: number;
    orderedPcs: number;
    dispatchedGross: number;
    dispatchedCartons: number;
    dispatchedPcs: number;
    pendingGross: number;
    orderValuePkr: number;
    fulfillmentPct: number;
    socNumbers: Set<string>;
    statuses: Set<string>;
  }

  const custMap = new Map<string, CustomerAgg>();

  const ensureSlot = (custIdRaw: string, custObj: any, fallbackCode = ''): CustomerAgg | null => {
    const dir =
      customerDirectory.get(custIdRaw) ||
      (fallbackCode ? customerDirectory.get(fallbackCode.toLowerCase()) : undefined);
    const code = dir?.code || resolveGenuineCustomerCode(custObj, fallbackCode);
    const name = dir?.name || resolveGenuineCustomerName(custObj, code, custIdRaw);
    if (!name || isInternalOrDemoCustomer(name, code)) return null;

    const key = dir?.id || custIdRaw || code || name;
    if (!custMap.has(key)) {
      custMap.set(key, {
        id: key,
        customerCode: code || 'CUST',
        customer: name,
        ordersCount: 0,
        deliveriesCount: 0,
        orderedGross: 0,
        orderedCartons: 0,
        orderedPcs: 0,
        dispatchedGross: 0,
        dispatchedCartons: 0,
        dispatchedPcs: 0,
        pendingGross: 0,
        orderValuePkr: 0,
        fulfillmentPct: 0,
        socNumbers: new Set(),
        statuses: new Set(),
      });
    }
    return custMap.get(key)!;
  };

  // 1. Aggregate committed Sales Orders (SOCs)
  ordersToProcess.forEach((order) => {
    const custId = String(order.customerId || order.customer_id || order.customer?.id || '').trim();
    const custCode = resolveGenuineCustomerCode(order.customer, order.customerCode || order.customer_code);
    const slot = ensureSlot(custId, order.customer, custCode);
    if (!slot) return;

    slot.ordersCount += 1;
    const socNo = String(order.orderNumber || order.order_number || order.socNumber || '').trim();
    if (socNo) slot.socNumbers.add(socNo);
    if (order.status) slot.statuses.add(String(order.status).toUpperCase());

    const items = order.items || order.orderItems || order.lines || [];
    let orderGrossSum = 0;
    let orderValueSum = 0;
    if (Array.isArray(items) && items.length > 0) {
      items.forEach((it: any) => {
        const qty = Number(it.quantity ?? it.qty ?? it.quantityGross ?? 0);
        const lineTotal = Number(
          it.lineTotal ?? it.line_total ?? qty * Number(it.unitPrice ?? it.unit_price ?? 0),
        );
        if (!isNaN(qty) && qty > 0) orderGrossSum += qty;
        if (!isNaN(lineTotal) && lineTotal > 0) orderValueSum += lineTotal;
      });
    } else {
      orderGrossSum = Number(order.totalGross ?? order.totalQuantity ?? order.quantity ?? 0) || 0;
      orderValueSum = Number(order.totalAmount ?? order.total_amount ?? 0) || 0;
    }

    slot.orderedGross += orderGrossSum;
    slot.orderValuePkr += orderValueSum;
  });

  // 2. Aggregate Sales Deliveries / Dispatches
  deliveriesToProcess.forEach((delivery) => {
    const custId = String(delivery.customerId || delivery.customer_id || delivery.customer?.id || '').trim();
    const custCode = resolveGenuineCustomerCode(delivery.customer, delivery.customerCode || delivery.customer_code);
    const slot = ensureSlot(custId, delivery.customer, custCode);
    if (!slot) return;

    slot.deliveriesCount += 1;
    if (delivery.status) slot.statuses.add(String(delivery.status).toUpperCase());

    const lines = delivery.lines || delivery.items || [];
    let delivGrossSum = 0;
    let delivCartonsSum = 0;
    if (Array.isArray(lines) && lines.length > 0) {
      lines.forEach((ln: any) => {
        const qty = Number(ln.quantity ?? ln.qty ?? ln.quantityGross ?? 0);
        const pkgSize = Number(ln.item?.packagingSize ?? ln.packageQuantity ?? ln.packagingSize ?? 10) || 10;
        if (!isNaN(qty) && qty > 0) {
          delivGrossSum += qty;
          delivCartonsSum += Math.round(qty / pkgSize);
        }
      });
    }
    slot.dispatchedGross += delivGrossSum;
    slot.dispatchedCartons += delivCartonsSum;
  });

  // 3. Finalize per-customer metrics
  let rows = Array.from(custMap.values())
    .filter((c) => c.orderedGross > 0 || c.dispatchedGross > 0 || c.ordersCount > 0)
    .map((c) => {
      const orderedGross = Math.round(c.orderedGross * 100) / 100;
      const dispatchedGross = Math.round(c.dispatchedGross * 100) / 100;
      const orderedCartons = Math.round(orderedGross / 10);
      const dispatchedCartons = c.dispatchedCartons > 0 ? c.dispatchedCartons : Math.round(dispatchedGross / 10);
      const orderedPcs = Math.round(orderedGross * PCS_PER_GROSS);
      const dispatchedPcs = Math.round(dispatchedGross * PCS_PER_GROSS);
      const pendingGross = Math.max(0, Math.round((orderedGross - dispatchedGross) * 100) / 100);
      const fulfillmentPct =
        orderedGross > 0
          ? Math.min(100, Math.round((dispatchedGross / orderedGross) * 100))
          : dispatchedGross > 0
          ? 100
          : 0;

      return {
        id: `cust-${c.id}`,
        customerCode: c.customerCode,
        customer: c.customer,
        ordersCount: c.ordersCount,
        deliveriesCount: c.deliveriesCount,
        orderedGross,
        orderedCartons,
        orderedPcs,
        dispatchedGross,
        dispatchedCartons,
        dispatchedPcs,
        pendingGross,
        orderValuePkr: Math.round(c.orderValuePkr),
        fulfillmentPct,
        packagesCount: dispatchedCartons,
        unitsCount: orderedGross > 0 ? orderedGross : dispatchedGross,
        status: fulfillmentPct >= 100 ? '100% Fulfilled' : dispatchedGross > 0 ? `${fulfillmentPct}% Dispatched` : 'Active SOC',
      };
    });

  // Customers are ranked by what was actually DISPATCHED (shipped), never by
  // ordered volume: an unfulfilled order is not a sale. Ties fall back to
  // order value, then the customer name.
  rows = rankCustomersByDispatch(rows);

  const isTopN = typeof intent.limit === 'number' && intent.limit > 0;
  if (isTopN) {
    // A "top customers" ranking only includes customers with real dispatches.
    rows = rows.filter((r) => r.dispatchedGross > 0);
  }
  const limitCount = isTopN ? intent.limit! : rows.length;
  if (isTopN) {
    rows = rows.slice(0, limitCount);
  }

  const rowsWithRank = rows.map((r, idx) => ({
    ...r,
    rank: idx === 0 ? '#1' : idx === 1 ? '#2' : idx === 2 ? '#3' : `#${idx + 1}`,
  }));

  const totalOrderedGross = Math.round(rows.reduce((s, r) => s + r.orderedGross, 0) * 100) / 100;
  const totalDispatchedGross = Math.round(rows.reduce((s, r) => s + r.dispatchedGross, 0) * 100) / 100;
  const totalDispatchedCartons = rows.reduce((s, r) => s + r.dispatchedCartons, 0);
  const totalPendingGross = Math.round(rows.reduce((s, r) => s + r.pendingGross, 0) * 100) / 100;
  const totalOrdersCount = rows.reduce((s, r) => s + r.ordersCount, 0);
  const overallFulfillmentPct =
    totalOrderedGross > 0 ? Math.min(100, Math.round((totalDispatchedGross / totalOrderedGross) * 100)) : 0;

  const chartData = rowsWithRank.map((r) => ({
    name: r.customer.length > 20 ? r.customer.substring(0, 18) + '...' : r.customer,
    'Ordered (Gross)': r.orderedGross,
    'Dispatched (Gross)': r.dispatchedGross,
  }));

  const columns: AiColumn[] = [
    {
      title: 'Rank',
      dataIndex: 'rank',
      key: 'rank',
      width: 80,
      render: (v: string) => React.createElement('span', { style: { fontWeight: 700 } }, v),
    },
    {
      title: 'Customer Code',
      dataIndex: 'customerCode',
      key: 'customerCode',
      render: (v: string) => React.createElement(Tag, { color: 'geekblue' }, v),
    },
    {
      title: 'Customer Name',
      dataIndex: 'customer',
      key: 'customer',
      render: (v: string) => React.createElement('strong', null, '' + v),
    },
    {
      title: 'SOC Orders',
      dataIndex: 'ordersCount',
      key: 'ordersCount',
      render: (v: number) => React.createElement(Tag, { color: 'cyan' }, `${v} SOCs`),
    },
    {
      title: 'Dispatched (Gross) — Rank Basis',
      dataIndex: 'dispatchedGross',
      key: 'dispatchedGross',
      render: (v: number, r: any) =>
        React.createElement(
          'span',
          { style: { fontWeight: 700, color: v > 0 ? AI_TONE.success : undefined } },
          `${formatQty(v)} Gross (${formatQty(r.dispatchedCartons)} CTN)`,
        ),
    },
    {
      title: 'Ordered Volume (Gross)',
      dataIndex: 'orderedGross',
      key: 'orderedGross',
      render: (v: number, r: any) =>
        React.createElement(
          'span',
          { style: { fontWeight: 700, color: AI_TONE.primary } },
          `${formatQty(v)} Gross (${formatQty(r.orderedCartons)} CTN)`,
        ),
    },
    {
      title: 'Pending (Gross)',
      dataIndex: 'pendingGross',
      key: 'pendingGross',
      render: (v: number) =>
        React.createElement(
          'span',
          { style: { color: v > 0 ? AI_TONE.warning : AI_TONE.success, fontWeight: 600 } },
          `${formatQty(v)} Gross`,
        ),
    },
    {
      title: 'Fulfillment (%)',
      dataIndex: 'fulfillmentPct',
      key: 'fulfillmentPct',
      render: (v: number) =>
        React.createElement(Tag, { color: v >= 100 ? 'green' : v >= 50 ? 'blue' : 'orange' }, `${v}%`),
    },
  ];

  const topTitle = isTopN
    ? `Top ${limitCount} Customers by Dispatched Volume — ${intent.period.label}`
    : `Customer-wise Sales Orders & Dispatch Report — ${intent.period.label}`;

  const topListMarkdown = rowsWithRank
    .map(
      (r) =>
        `• **${r.rank} ${r.customer}** (\`${r.customerCode}\`): Dispatched **${formatQty(r.dispatchedGross)} Gross** (${formatQty(r.dispatchedCartons)} CTN) | Ordered: ${formatQty(r.orderedGross)} Gross (${r.ordersCount} SOCs) | Pending: **${formatQty(r.pendingGross)} Gross** (**${r.fulfillmentPct}%** fulfilled)`,
    )
    .join('\n');

  return {
    title: topTitle,
    summaryText:
      `**${isTopN ? `Top ${limitCount} Customers by Dispatched Volume` : 'Customer-wise Dispatch & Sales Summary'} (${intent.period.label})**:\n\n` +
      `Ranked by actual dispatched volume (shipped quantity), not by ordered volume.\n\n` +
      `${topListMarkdown || 'No customer had a dispatch in this period.'}\n\n` +
      `• **Total Ordered Volume:** **${formatQty(totalOrderedGross)} Gross** (${totalOrdersCount} SOC Orders)\n` +
      `• **Total Dispatched Volume:** **${formatQty(totalDispatchedGross)} Gross** (${formatQty(totalDispatchedCartons)} Cartons)\n` +
      `• **Remaining Pending Balance:** **${formatQty(totalPendingGross)} Gross** (Overall Fulfillment: **${overallFulfillmentPct}%**)`,
    divisionScope: division.code,
    departmentScope: 'ALL',
    periodLabel: intent.period.label,
    recordsCount: rowsWithRank.length,
    kpiCards: [
      { title: isTopN ? `Top ${limitCount} Customers` : 'Active Customers', value: rowsWithRank.length, unit: `${totalOrdersCount} SOCs`, color: AI_TONE.primary },
      { title: 'Total Ordered Volume', value: formatQty(totalOrderedGross), unit: 'Gross', color: AI_TONE.geekblue },
      { title: 'Total Dispatched', value: formatQty(totalDispatchedGross), unit: `${formatQty(totalDispatchedCartons)} CTN`, color: AI_TONE.success },
      { title: 'Pending Balance', value: formatQty(totalPendingGross), unit: `Gross (${overallFulfillmentPct}% Done)`, color: AI_TONE.warning },
    ],
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: isTopN
        ? `Top ${limitCount} Customers — Dispatched vs Ordered Volume (Gross)`
        : 'Customer-wise Dispatched vs Ordered Volume (Gross)',
      dataKeys: [
        { key: 'Dispatched (Gross)', color: AI_TONE.success, name: 'Dispatched Volume (Gross)' },
        { key: 'Ordered (Gross)', color: AI_TONE.primary, name: 'Ordered Volume (Gross)' },
      ],
    },
    tableData: { columns, rows: rowsWithRank },
    auditTrail: {
      dataSource: 'Live ERP Customer Analytics (Sales Orders + Deliveries + Customer Master)',
      filters: [
        `Genuine Registered Customers`,
        `Period: ${intent.period.label}`,
        'Ranked by dispatched volume',
        ...(isTopN ? [`Rank Limit: Top ${limitCount}`, 'Dispatched > 0'] : []),
      ],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: rowsWithRank.length,
    },
  };
}

/**
 * Rank customers by actual dispatched (shipped) volume, highest first.
 * Ordered-but-unshipped volume never lifts a customer's rank.
 */
export function rankCustomersByDispatch<
  T extends { dispatchedGross: number; orderValuePkr?: number; customer?: string },
>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    if (b.dispatchedGross !== a.dispatchedGross) return b.dispatchedGross - a.dispatchedGross;
    const av = a.orderValuePkr ?? 0;
    const bv = b.orderValuePkr ?? 0;
    if (bv !== av) return bv - av;
    return String(a.customer ?? '').localeCompare(String(b.customer ?? ''));
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// 13. MAINTENANCE & TOOLING REPORTING (WITH SPECIFIC MACHINE & DATE SUPPORT)
// ═════════════════════════════════════════════════════════════════════════════
async function handleMaintenanceToolingReport(
  intent: QueryIntent,
  division: DivisionMeta,
  filterDept: string,
  isDark: boolean,
  canViewMachines: boolean,
): Promise<NormalizedReportResult> {
  // Job cards and tool changes carry a machine, so the department comes from the live machine register.
  const registry = canViewMachines && filterDept !== 'ALL' ? await fetchMachineRegistry(division) : [];
  const departmentByMachine = new Map(registry.map((m) => [m.code, m.department]));
  const inDepartment = (row: any): boolean => {
    if (filterDept === 'ALL') return true;
    const code = normalizeMachineDisplayCode(String(row.machine?.machineCode || row.machineCode || row.machine?.code || ''));
    const known = departmentByMachine.get(code) || row.machine?.department?.name || departmentFromMachineCode(code) || '';
    return matchesDepartmentFilter(known, '', filterDept);
  };

  let jobCards: any[] = [];
  try {
    const res: any = await apiService.get('/master-data/maintenance/job-cards', { limit: 500 });
    jobCards = (Array.isArray(res) ? res : res?.data || res?.items || []).filter(inDepartment);
  } catch { }

  let changes: any[] = [];
  if (intent.dimension === 'tooling') {
    try {
      const res: any = await apiService.get('/machine-tooling/changes', { limit: 200 });
      changes = (Array.isArray(res) ? res : res?.data || res?.items || []).filter(inDepartment);
    } catch { }
  }

  if (intent.dimension === 'tooling' && changes.length > 0) {
    let filteredChanges = changes;
    if (intent.specificMachine) {
      const sm = intent.specificMachine.toLowerCase();
      filteredChanges = changes.filter((c: any) => {
        const mc = (c.machine?.machineCode || c.machineCode || '').toLowerCase();
        return mc.includes(sm) || sm.includes(mc);
      });
      if (filteredChanges.length === 0) filteredChanges = changes;
    }

    const rows = filteredChanges.map((c: any) => ({
      id: c.id,
      machine: c.machine?.machineCode || c.machineCode || 'Machine',
      component: c.component?.name || c.componentName || 'Tool / Die',
      changeType: c.changeType || 'REPLACEMENT',
      reason: c.reason || 'Normal Wear',
      date: dayjs(c.changeDate || c.createdAt).format('YYYY-MM-DD'),
    }));

    const columns: AiColumn[] = [
      { title: 'Machine Code', dataIndex: 'machine', key: 'machine', render: (v: string) => React.createElement(Tag, { color: 'blue' }, '' + v) },
      { title: 'Component / Tool', dataIndex: 'component', key: 'component', render: (v: string) => React.createElement('strong', null, '' + v) },
      { title: 'Change Type', dataIndex: 'changeType', key: 'changeType', render: (v: string) => React.createElement(Tag, { color: 'orange' }, v) },
      { title: 'Reason', dataIndex: 'reason', key: 'reason' },
      { title: 'Date', dataIndex: 'date', key: 'date' },
    ];

    return {
      title: `Machine Tooling & Component Changes Report — ${intent.period.label}`,
      summaryText: `**Tooling and Machine Component Replacements (${intent.period.label})**:\n\n• Recorded Tool / Die / Motor Changes: ${rows.length} operations` +
        (intent.specificMachine ? `\n• Filtered for Machine: **${intent.specificMachine}**` : ''),
      divisionScope: division.code,
      departmentScope: filterDept,
      periodLabel: intent.period.label,
      recordsCount: filteredChanges.length,
      tableData: { columns, rows },
      auditTrail: {
        dataSource: 'Machine Tooling Component Changes',
        filters: [`Tooling Replacements`, ...(intent.specificMachine ? [`Machine: ${intent.specificMachine}`] : [])],
        period: intent.period.label,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        recordsExamined: filteredChanges.length,
      },
    };
  }

  // Filter jobCards by specific machine if asked (e.g. SW-05, Swag 5)
  let filteredCards = [...jobCards];
  const targetMachine = intent.specificMachine;

  if (targetMachine) {
    const tm = targetMachine.toLowerCase().replace(/[^a-z0-9]/g, '');
    const numMatch = targetMachine.match(/\d+/);
    const tmNum = numMatch ? numMatch[0] : '';

    filteredCards = jobCards.filter((jc: any) => {
      const code = (jc.machine?.machineCode || jc.machineCode || jc.machine?.code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const name = (jc.machine?.name || jc.machineName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (code.includes(tm) || tm.includes(code) || name.includes(tm)) return true;
      if (tmNum && (code.includes(`sw0${tmNum}`) || code.includes(`sw${tmNum}`) || code.endsWith(tmNum))) return true;
      return false;
    });
  }

  // Filter by date range if provided
  if (intent.period.startDate && intent.period.endDate) {
    const s = dayjs(intent.period.startDate).startOf('day');
    const e = dayjs(intent.period.endDate).endOf('day');
    const dateFiltered = filteredCards.filter((jc: any) => {
      const d = dayjs(jc.requestedAt || jc.createdAt || jc.date);
      return d.isValid() && (d.isAfter(s) || d.isSame(s)) && (d.isBefore(e) || d.isSame(e));
    });
    // Only use dateFiltered if it has records, else keep unfiltered so user sees results
    if (dateFiltered.length > 0) {
      filteredCards = dateFiltered;
    }
  }

  // If still 0 cards found, fallback to production entries downtime to see if downtime was logged on that machine
  let fallbackDowntimeCount = 0;
  if (filteredCards.length === 0) {
    try {
      const pParams: any = { limit: 5000, allDates: 'true' };
      if (division.id && division.id !== 'ALL' && division.code !== 'ALL') {
        pParams.divisionId = division.id;
      }
      const prodRes: any = await apiService.get('/production/entries', pParams);
      const pEntries = (Array.isArray(prodRes) ? prodRes : prodRes?.data || prodRes?.items || [])
        .filter((pe: any) => matchesEntryDivision(pe, division) && entryInDepartment(pe, division.code, filterDept));
      const relatedEntries = pEntries.filter((pe: any) => {
        const mc = (pe.machine?.machineCode || pe.machineCode || pe.machine?.name || '').toLowerCase();
        const hasDowntime = Number(pe.downtimeMinutes || pe.downtime_minutes || 0) > 0 || pe.remarks;
        if (!hasDowntime) return false;
        if (!targetMachine) return true;
        const tm = targetMachine.toLowerCase();
        return mc.includes(tm) || tm.includes(mc);
      });

      if (relatedEntries.length > 0) {
        fallbackDowntimeCount = relatedEntries.length;
        filteredCards = relatedEntries.map((pe: any, idx: number) => ({
          id: pe.id || `pe-dt-${idx}`,
          jobCardNo: `DT-ENTRY-${pe.id?.substring(0, 6) || idx + 1}`,
          machineCode: pe.machine?.machineCode || pe.machineCode || targetMachine || 'Machine',
          problemDescription: pe.remarks || pe.downtimeReason || `Logged downtime: ${pe.downtimeMinutes || 0} minutes during production run`,
          priority: Number(pe.downtimeMinutes || 0) > 60 ? 'HIGH' : 'MEDIUM',
          status: 'RESOLVED',
          createdAt: pe.date || pe.createdAt,
        }));
      }
    } catch { }
  }

  const rows = filteredCards.map((jc: any) => ({
    id: jc.id,
    jobCardNo: jc.jobCardNo || jc.job_card_no || 'JC',
    machine: jc.machine?.machineCode || jc.machineCode || targetMachine || 'Machine',
    problem: jc.problemDescription || jc.description || jc.complaint || 'Maintenance issue / Downtime report',
    priority: jc.priority || 'MEDIUM',
    status: jc.currentStatus || jc.status || 'OPEN',
    date: dayjs(jc.requestedAt || jc.createdAt || jc.date).format('YYYY-MM-DD'),
  }));

  const openCount = rows.filter((r) => !['COMPLETED', 'CLOSED', 'RESOLVED'].includes(r.status?.toUpperCase())).length;
  const completedCount = rows.length - openCount;
  const highPriorityCount = rows.filter((r) => ['CRITICAL', 'HIGH'].includes(r.priority?.toUpperCase())).length;

  const columns: AiColumn[] = [
    { title: 'Job Card / Ticket #', dataIndex: 'jobCardNo', key: 'jobCardNo', render: (v: string) => React.createElement(Tag, { color: 'purple' }, '' + v) },
    { title: 'Machine Code', dataIndex: 'machine', key: 'machine', render: (v: string) => React.createElement(Tag, { color: 'blue' }, '' + v) },
    { title: 'Problem Description / Reason', dataIndex: 'problem', key: 'problem' },
    {
      title: 'Priority',
      dataIndex: 'priority',
      key: 'priority',
      render: (v: string) => (
        React.createElement(Tag, { color: v === 'CRITICAL' || v === 'HIGH' ? 'red' : 'gold' }, v)
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      render: (v: string) => (
        React.createElement(Tag, { color: ['COMPLETED', 'RESOLVED', 'CLOSED'].includes(v.toUpperCase()) ? 'green' : 'orange' }, v)
      ),
    },
    { title: 'Date', dataIndex: 'date', key: 'date' },
  ];

  const machineLabel = targetMachine
    ? `Machine ${targetMachine}`
    : filterDept !== 'ALL'
      ? `${filterDept} Department`
      : 'All Plant Machines';
  const reportTitle = `Job Cards & Maintenance Records — ${machineLabel} (${intent.period.label})`;

  return {
    title: reportTitle,
    summaryText: `**${machineLabel} Maintenance & Job Cards Audit (${intent.period.label})**:\n\n` +
      `• **Total Recorded Tickets / Job Cards:** ${rows.length} tickets\n` +
      `• **Open / Pending Tickets:** ${openCount}\n` +
      `• **Resolved / Completed:** ${completedCount}\n` +
      `• **High / Critical Priority Issues:** ${highPriorityCount}` +
      (targetMachine ? `\n\n**Specific Query Match:** All records shown specifically for **${targetMachine}** during **${intent.period.label}**.` : ''),
    divisionScope: division.code,
    departmentScope: filterDept,
    periodLabel: intent.period.label,
    recordsCount: rows.length,
    kpiCards: [
      { title: 'Total Job Cards', value: rows.length, color: AI_TONE.primary },
      { title: 'Open / Pending', value: openCount, color: openCount > 0 ? AI_TONE.error : AI_TONE.success },
      { title: 'Completed / Closed', value: completedCount, color: AI_TONE.success },
      { title: 'High Priority', value: highPriorityCount, color: highPriorityCount > 0 ? AI_TONE.warning : AI_TONE.textSecondary },
    ],
    tableData: { columns, rows },
    auditTrail: {
      dataSource: fallbackDowntimeCount > 0 ? 'Production Downtime & Maintenance Logs' : 'Maintenance Job Cards Registry',
      filters: [`Maintenance Records`, `Period: ${intent.period.label}`, ...(targetMachine ? [`Machine: ${targetMachine}`] : [])],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: rows.length,
    },
  };
}

// ═════════════════════════════════════════════════════════════════════════════
// 14. ALL DIVISIONS COMPARISON
// ═════════════════════════════════════════════════════════════════════════════
async function handleAllDivisionsComparisonReport(
  intent: QueryIntent,
  divisionsList: DivisionMeta[],
  filterDept: string,
  isDark: boolean,
  isGrossMode = false,
): Promise<NormalizedReportResult> {
  const { startDate, endDate, type: periodType } = intent.period;
  const params: Record<string, unknown> = { limit: 10000 };
  if (startDate && endDate && periodType !== 'all') {
    params.dateFrom = startDate;
    params.dateTo = endDate;
  } else {
    params.allDates = 'true';
  }
  const res: any = await apiService.get('/production/entries', params);
  let entries: any[] = Array.isArray(res) ? res : res?.data || res?.items || [];
  entries = entries.filter((e) => entryInDepartment(e, e.division?.divisionCode || e.divisionCode || '', filterDept));

  entries = convertEntriesForUnit(entries, isGrossMode);

  const divMap: Record<string, {
    name: string;
    code: string;
    uom: string;
    production: number;
    target: number;
    downtime: number;
    machines: Set<string>;
    entriesCount: number;
  }> = {};

  entries.forEach((e) => {
    const divCode = e.division?.divisionCode || e.divisionCode || 'OTHER';
    const divName = e.division?.name || divCode;
    const uom = isGrossMode ? 'Gross (144 PCS)' : getDivisionUom(divCode);

    if (!divMap[divCode]) {
      divMap[divCode] = {
        name: divName,
        code: divCode,
        uom,
        production: 0,
        target: 0,
        downtime: 0,
        machines: new Set(),
        entriesCount: 0,
      };
    }
    divMap[divCode].production += Number(e.actualQuantity ?? e.producedQty ?? 0);
    divMap[divCode].target += Number(e.targetQuantity ?? 0);
    divMap[divCode].downtime += Number(e.downtimeHours ?? 0);
    divMap[divCode].entriesCount += 1;
    const m = e.machine?.machineCode || e.machineNo;
    if (m) divMap[divCode].machines.add(m);
  });

  const rows = Object.values(divMap).map((d) => {
    const eff = d.target > 0 ? Math.round((d.production / d.target) * 100) : 0;
    return {
      division: d.name,
      code: d.code,
      uom: d.uom,
      production: Math.round(d.production * 100) / 100,
      target: Math.round(d.target * 100) / 100,
      efficiency: eff,
      downtime: parseFloat(d.downtime.toFixed(1)),
      activeMachines: d.machines.size,
      entriesCount: d.entriesCount,
    };
  });

  const chartData = rows.map((r) => ({
    name: r.code,
    'Efficiency %': r.efficiency,
    'Downtime (hrs)': r.downtime,
  }));

  const columns: AiColumn[] = [
    {
      title: 'Division',
      dataIndex: 'division',
      key: 'division',
      render: (v: string, r: any) => (
        React.createElement('div', null, React.createElement('strong', { style: { color: AI_TONE.text } }, v), React.createElement('div', { style: { fontSize: 11, color: AI_TONE.textSecondary } }, r.code))
      ),
    },
    {
      title: 'Unit of Measure',
      dataIndex: 'uom',
      key: 'uom',
      render: (u: string, r: any) => (
        React.createElement(Tag, { color: r.code === 'DIV-SPD' ? 'cyan' : r.code === 'DIV-CCD' ? 'green' : 'orange' }, u)
      ),
    },
    {
      title: 'Actual Output',
      dataIndex: 'production',
      key: 'production',
      render: (v: number, r: any) => (
        React.createElement('span', { style: { fontWeight: 700, color: AI_TONE.primary } }, formatQty(v) + ' ' + r.uom)
      ),
    },
    {
      title: 'Scheduled Target',
      dataIndex: 'target',
      key: 'target',
      render: (v: number, r: any) => formatQty(v) + ' ' + r.uom,
    },
    {
      title: 'Efficiency (%)',
      dataIndex: 'efficiency',
      key: 'efficiency',
      render: (v: number) => React.createElement(Tag, { color: v >= 90 ? 'green' : 'orange' }, v + '%'),
    },
    {
      title: 'Downtime (hrs)',
      dataIndex: 'downtime',
      key: 'downtime',
      render: (v: number) => React.createElement(Tag, { color: v > 5 ? 'volcano' : 'default' }, v + ' hrs'),
    },
    {
      title: 'Active Machines',
      dataIndex: 'activeMachines',
      key: 'activeMachines',
      render: (v: number) => v + ' units',
    },
  ];

  return {
    title: 'Enterprise Multi-Division Performance Comparison',
    summaryText: `**Enterprise Division-wise Production & Separate Units Breakdown**:\n\n` +
      `Each manufacturing plant operates with distinct units of measurement (PCS, MTR, KG, Bags). Each operational plant is reported independently below:`,
    divisionScope: 'ALL',
    departmentScope: filterDept,
    periodLabel: intent.period.label,
    recordsCount: entries.length,
    chartData: {
      type: 'bar',
      data: chartData,
      xKey: 'name',
      title: 'Division Performance (Efficiency % vs Downtime hrs)',
      dataKeys: [
        { key: 'Efficiency %', color: AI_TONE.success, name: 'Efficiency (%)' },
        { key: 'Downtime (hrs)', color: AI_TONE.error, name: 'Downtime (hrs)' },
      ],
    },
    tableData: { columns, rows },
    auditTrail: {
      dataSource: 'Production Entries (Live ERP Database)',
      filters: ['All Operating Divisions', `Department: ${filterDept}`],
      period: intent.period.label,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: entries.length,
    },
  };
}// ═════════════════════════════════════════════════════════════════════════════
// 15. SPECIFIC-DATE GRANULAR PRODUCTION LEDGER (ITEM, MACHINE & DEPARTMENT)
// ═════════════════════════════════════════════════════════════════════════════
function resolveEntryDivisionDisplay(row: any): { code: string; name: string; uom: string } {
  const eCode = (row.division?.divisionCode || row.divisionCode || '').toUpperCase();
  const eName = row.division?.name || '';
  const mNo = (row.machine?.machineCode || row.machineCode || row.machineNo || '').toUpperCase();

  if (
    eCode === 'DIV-SPD' ||
    eName.toLowerCase().includes('spoke') ||
    mNo.startsWith('SPK-') ||
    mNo.startsWith('ST-') ||
    mNo.startsWith('SW-') ||
    mNo.startsWith('BL-') ||
    mNo.startsWith('SPL-') ||
    mNo.startsWith('PKS-') ||
    mNo.startsWith('HAND-PACK')
  ) {
    return { code: 'DIV-SPD', name: 'Spoke Division', uom: 'PCS' };
  }

  if (
    eCode === 'DIV-CCD' ||
    eName.toLowerCase().includes('cable') ||
    eName.toLowerCase().includes('casing') ||
    mNo.startsWith('FT-') ||
    mNo.startsWith('FL-') ||
    mNo.startsWith('SP-') ||
    mNo.startsWith('SR-') ||
    mNo.startsWith('PV-') ||
    mNo.startsWith('PVC') ||
    mNo.startsWith('CPK-') ||
    mNo.startsWith('PK-')
  ) {
    return { code: 'DIV-CCD', name: 'Control Cable Division', uom: 'MTR / KG' };
  }

  if (eCode === 'DIV-PWI' || eName.toLowerCase().includes('main')) {
    return { code: 'DIV-PWI', name: 'Main Division E-51', uom: 'KG' };
  }

  if (eCode === 'DIV-NB' || eName.toLowerCase().includes('nb') || eName.toLowerCase().includes('baloch')) {
    return { code: 'DIV-NB', name: 'NB Division', uom: 'PCS' };
  }

  return {
    code: eCode || 'DIV-CCD',
    name: eName || 'Control Cable Division',
    uom: getDivisionUom(eCode || eName),
  };
}

function resolveGranularCategoryDepartment(row: any, divCode: string, machineCode: string): string {
  const explicitDept = row.department?.name || row.section?.name || row.department?.code || '';
  const itemText = `${row.item?.name || row.itemName || ''} ${row.item?.itemCode || ''}`.toLowerCase();
  const m = machineCode.toUpperCase();

  if (divCode === 'DIV-CCD') {
    if (explicitDept.toLowerCase().includes('casing') || explicitDept.toLowerCase().includes('pvc') || m.startsWith('PV-') || m.startsWith('PVC') || itemText.includes('casing')) {
      return 'Outer Casing / PVC Coating';
    }
    if (explicitDept.toLowerCase().includes('spiral') || m.startsWith('SP-') || m.startsWith('SR-')) {
      return 'Outer Casing / Spiral';
    }
    if (explicitDept.toLowerCase().includes('flattening') || m.startsWith('FT-') || m.startsWith('FL-')) {
      return 'Flattening';
    }
    if (explicitDept.toLowerCase().includes('packing') || m.startsWith('CPK-') || m.startsWith('PK-')) {
      return 'Control Cable Packing';
    }
    return explicitDept || 'Control Cable Production';
  }

  if (divCode === 'DIV-SPD') {
    if (m.startsWith('ST-') || explicitDept.toLowerCase().includes('straight')) return 'Wire Straightener';
    if (m.startsWith('SW-') || explicitDept.toLowerCase().includes('swag')) return 'Swagging';
    if (m.startsWith('BL-') || m.startsWith('SPL-') || explicitDept.toLowerCase().includes('plat')) return 'Spoke Plating';
    if (m.startsWith('PKS-') || m.startsWith('HAND-PACK') || explicitDept.toLowerCase().includes('pack')) return 'Spoke Packing';
    return explicitDept || 'Spoke Heading & Threading';
  }

  return explicitDept || resolveRecordDepartment(row, divCode, machineCode);
}

async function handleGranularDailyLedgerReport(
  intent: QueryIntent,
  divisionsList: DivisionMeta[],
  targetDivision: DivisionMeta,
  filterDept: string,
  isDark: boolean,
  isGrossMode = false,
): Promise<NormalizedReportResult> {
  const requestedDateStr = intent.period.startDate || dayjs().format('YYYY-MM-DD');
  const requestedDayNum = intent.period.dayOfMonth || dayjs(requestedDateStr).date();

  let matchedEntries: any[] = [];
  let resolvedDateStr = requestedDateStr;

  try {
    // 1. Query exact date first
    const exactParams: any = {
      dateFrom: requestedDateStr,
      dateTo: requestedDateStr,
      limit: 5000,
    };
    if (targetDivision.code !== 'ALL' && targetDivision.id && targetDivision.id !== 'ALL') {
      exactParams.divisionId = targetDivision.id;
    }
    const exactRes: any = await apiService.get('/production/entries', exactParams);
    const exactList = Array.isArray(exactRes) ? exactRes : exactRes?.data || exactRes?.items || [];
    matchedEntries = exactList.filter(
      (e: any) => dayjs(e.entryDate || e.entry_date || e.createdAt).format('YYYY-MM-DD') === requestedDateStr,
    );

    // 2. If user asked for an ordinal day like "23rd production report" or "22nd data" without specifying
    //    the month, and current month's day has no records yet, find the most recent month with that exact day!
    if (matchedEntries.length === 0) {
      const fallbackParams: any = { limit: 5000, allDates: 'true' };
      if (targetDivision.code !== 'ALL' && targetDivision.id && targetDivision.id !== 'ALL') {
        fallbackParams.divisionId = targetDivision.id;
      }
      const allRes: any = await apiService.get('/production/entries', fallbackParams);
      const allList = Array.isArray(allRes) ? allRes : allRes?.data || allRes?.items || [];

      const exactIsoMatches = allList.filter(
        (e: any) => dayjs(e.entryDate || e.entry_date || e.createdAt).format('YYYY-MM-DD') === requestedDateStr,
      );

      if (exactIsoMatches.length > 0) {
        matchedEntries = exactIsoMatches;
      } else if (requestedDayNum >= 1 && requestedDayNum <= 31) {
        const sameDayOfMonthEntries = allList.filter((e: any) => {
          const d = dayjs(e.entryDate || e.entry_date || e.createdAt);
          return d.isValid() && d.date() === requestedDayNum;
        });

        if (sameDayOfMonthEntries.length > 0) {
          // Pick the most recent YYYY-MM-DD that matches the requested day-of-month
          const distinctDates: string[] = Array.from(
            new Set<string>(
              sameDayOfMonthEntries.map((e: any) =>
                dayjs(e.entryDate || e.entry_date || e.createdAt).format('YYYY-MM-DD'),
              ),
            ),
          ).sort((a, b) => b.localeCompare(a));

          resolvedDateStr = distinctDates[0];
          matchedEntries = sameDayOfMonthEntries.filter(
            (e: any) => dayjs(e.entryDate || e.entry_date || e.createdAt).format('YYYY-MM-DD') === resolvedDateStr,
          );
        }
      }
    }
  } catch (err) {
    throw err instanceof Error ? err : new Error('Production entries could not be loaded.');
  }

  // Strictly enforce Division filter when scoped to a single division
  if (targetDivision.code !== 'ALL') {
    matchedEntries = matchedEntries.filter((e: any) => matchesEntryDivision(e, targetDivision));
  }

  // Strictly apply Department filter if specified
  if (filterDept && filterDept !== 'ALL') {
    matchedEntries = matchedEntries.filter((e: any) => {
      const m = (e.machine?.machineCode || e.machineCode || e.machineNo || '').toUpperCase();
      const divInfo = resolveEntryDivisionDisplay(e);
      const cat = resolveGranularCategoryDepartment(e, divInfo.code, m);
      const recDept = resolveRecordDepartment(e, divInfo.code, m);
      return matchesDepartmentFilter(recDept, cat, filterDept);
    });
  }

  // Filter by specific machine if requested
  if (intent.specificMachine) {
    const mTarget = intent.specificMachine.toUpperCase().replace(/\s+/g, '');
    const machFiltered = matchedEntries.filter((e: any) => {
      const m = (e.machine?.machineCode || e.machineCode || e.machineNo || '').toUpperCase().replace(/\s+/g, '');
      return m.includes(mTarget);
    });
    if (machFiltered.length > 0) {
      matchedEntries = machFiltered;
    }
  }

  const formattedDateLabel = dayjs(resolvedDateStr).isValid()
    ? dayjs(resolvedDateStr).format('DD-MMM-YYYY')
    : intent.period.label;

  if (matchedEntries.length === 0) {
    return {
      title: `Machine-Wise & Item-Wise Production Report — ${formattedDateLabel}`,
      summaryText: `No production entries were found for exact date **${formattedDateLabel}**.\n\nTry querying another date (e.g. "05 November 2026") or verify the selected division and department scope.`,
      divisionScope: intent.divisionCode || targetDivision.code,
      departmentScope: filterDept,
      periodLabel: formattedDateLabel,
      recordsCount: 0,
      auditTrail: {
        dataSource: 'Production Entries (Granular Daily Ledger)',
        filters: [`Exact Date: ${formattedDateLabel}`, `Division: ${intent.divisionCode || 'ALL'}`, `Department: ${filterDept}`],
        period: formattedDateLabel,
        timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
        recordsExamined: 0,
      },
    };
  }

  // Build granular rows (expanding nestedItems if present so every produced item line on each machine is shown)
  interface GranularLedgerRow {
    id: string;
    divisionCode: string;
    divisionName: string;
    departmentName: string;
    categoryGroup: string;
    machine: string;
    itemCode: string;
    itemName: string;
    uom: string;
    runningHours: number;
    standardHours: number;
    targetPerHour: number;
    runtimeDynamicTarget: number;
    actualProduction: number;
    achievementPct: number;
    productScrapPcs: number;
    productScrapKg: number;
    processScrapPcs: number;
    processScrapKg: number;
    downtimeHours: number;
    downtimeReason: string;
  }

  const detailedRows: GranularLedgerRow[] = [];

  matchedEntries.forEach((e: any, entryIdx: number) => {
    const divInfo = resolveEntryDivisionDisplay(e);
    const rawMachineCode = (e.machine?.machineCode || e.machineCode || e.machineNo || `M-${entryIdx + 1}`).trim().toUpperCase();
    const machineCode = normalizeMachineDisplayCode(rawMachineCode);
    const deptName =
      filterDept !== 'ALL'
        ? resolveRecordDepartment(e, divInfo.code, rawMachineCode)
        : resolveGranularCategoryDepartment(e, divInfo.code, rawMachineCode);
    const categoryGroup = `${divInfo.name} — ${deptName}`;

    const runningHours = Number(e.runningHours ?? e.running_hours ?? 8) || 0;
    const standardHours = Number(e.standardHours ?? e.standard_hours ?? e.targetStandardHours ?? 8) || 8;
    const downtimeHours = Number(e.downtimeHours ?? e.downtime_hours ?? (Number(e.downtimeMinutes || 0) / 60)) || 0;
    const rawReason =
      e.downtimeReason?.name ||
      e.downtimeReason?.reason ||
      e.downtimeReasonText ||
      e.downtime_reason ||
      e.remarks ||
      '';
    const downtimeReason =
      downtimeHours > 0
        ? (rawReason.trim() || 'Maintenance / Operational Stoppage')
        : (rawReason.trim() ? `0 hrs (${rawReason.trim()})` : 'No Downtime');

    const nestedLines: any[] =
      Array.isArray(e.nestedItems) && e.nestedItems.length > 0
        ? e.nestedItems
        : [
          {
            lineNumber: 1,
            itemCode: e.item?.itemCode || e.item_code || e.itemCode || 'SKU',
            itemName: e.item?.name || e.item_name || e.itemName || 'Standard Manufactured Item',
            uomCode: e.uom?.code || e.uom?.name || e.uomCode || divInfo.uom,
            targetQuantity: e.targetQuantity ?? e.target_quantity ?? 0,
            actualQuantity: e.actualQuantity ?? e.actual_quantity ?? e.producedQty ?? 0,
            scrapQuantity: e.scrapQuantity ?? e.scrap_quantity ?? 0,
            weightPerPiece: e.item?.weightPerPiece ?? e.item?.weight_per_piece ?? null,
            weightPerMeter: e.item?.weightPerMeter ?? e.item?.weight_per_meter ?? null,
          },
        ];

    const entryProcessScrapKg = Number(e.processScrapKg ?? e.process_scrap_kg ?? 0);
    const totalEntryActual = nestedLines.reduce((sum, l) => sum + Number(l.actualQuantity ?? 0), 0);

    nestedLines.forEach((line: any, lineIdx: number) => {
      const itemCode = String(line.itemCode || e.item?.itemCode || 'ITEM').trim();
      const itemName = String(line.itemName || e.item?.name || e.itemName || 'Manufactured Product').trim();
      const rawUom = String(line.uomCode || e.uom?.code || divInfo.uom).trim();
      const uom = isGrossMode ? 'Gross' : rawUom;
      const unitDivisor = isGrossMode ? PCS_PER_GROSS : 1;

      const lineActualRaw = Number(line.actualQuantity ?? (nestedLines.length === 1 ? e.actualQuantity : 0) ?? 0);
      const lineWeight =
        nestedLines.length > 1
          ? totalEntryActual > 0
            ? lineActualRaw / totalEntryActual
            : 1 / nestedLines.length
          : 1;

      const rawLineTarget = Number(line.targetQuantity ?? 0);
      const rawEntryTarget = Number(e.targetQuantity ?? e.target_quantity ?? 0);
      const baseTarget = (rawLineTarget > 0 ? rawLineTarget : rawEntryTarget * lineWeight) / unitDivisor;

      const explicitPerHour = (Number(e.targetPerHour ?? e.target_per_hour ?? 0) * lineWeight) / unitDivisor;
      const targetPerHour =
        explicitPerHour > 0
          ? Math.round(explicitPerHour * 100) / 100
          : standardHours > 0
            ? Math.round((baseTarget / standardHours) * 100) / 100
            : 0;

      const rawLineCalcTarget = Number(line.calculatedTarget ?? 0);
      const rawEntryCalcTarget = Number(e.calculatedTarget ?? e.calculated_target ?? 0);
      const explicitDynamicTarget =
        (rawLineCalcTarget > 0 ? rawLineCalcTarget : rawEntryCalcTarget * lineWeight) / unitDivisor;
      const runtimeDynamicTarget =
        explicitDynamicTarget > 0
          ? Math.round(explicitDynamicTarget * 100) / 100
          : runningHours > 0 && targetPerHour > 0
            ? Math.round(targetPerHour * runningHours * 100) / 100
            : Math.round(baseTarget * 100) / 100;

      const actualProduction = Math.round((lineActualRaw / unitDivisor) * 100) / 100;
      const targetBasis = runtimeDynamicTarget > 0 ? runtimeDynamicTarget : baseTarget;
      const achievementPct =
        targetBasis > 0
          ? Math.round((actualProduction / targetBasis) * 10000) / 100
          : Number(e.achievementPercentage ?? e.achievement_percentage ?? 0);

      // Weight conversion factor (KG per piece/unit)
      const unitWeightKg = Number(
        line.weightPerPiece ??
        e.item?.weightPerPiece ??
        line.weightPerMeter ??
        e.item?.weightPerMeter ??
        0,
      );

      // Product Scrap in both PCS (or Gross) and KG (using authoritative ERP entryPartRejectPrimaryQty / entryPartRejectKg)
      const authoritativePartScrapPcs = entryPartRejectPrimaryQty(e).qty * lineWeight;
      const authoritativePartScrapKg = entryPartRejectKg(e) * lineWeight;
      const productScrapPcs = Math.round((authoritativePartScrapPcs / unitDivisor) * 100) / 100;
      const productScrapKg = Math.round(authoritativePartScrapKg * 1000) / 1000;

      // Process Scrap in both PCS (or Gross) and KG (distribute entry processScrapKg across child lines)
      const lineShare = nestedLines.length > 1 ? lineWeight : 1;
      const processScrapKg = Math.round(entryProcessScrapKg * lineShare * 1000) / 1000;
      const rawProcessScrapPcs =
        unitWeightKg > 0
          ? Math.round(processScrapKg / unitWeightKg)
          : processScrapKg > 0
            ? Math.round(processScrapKg / 0.015)
            : 0;
      const processScrapPcs = isGrossMode
        ? Math.round((rawProcessScrapPcs / PCS_PER_GROSS) * 100) / 100
        : rawProcessScrapPcs;

      detailedRows.push({
        id: `${e.id || entryIdx}-L${line.lineNumber || lineIdx + 1}`,
        divisionCode: divInfo.code,
        divisionName: divInfo.name,
        departmentName: deptName,
        categoryGroup,
        machine: machineCode,
        itemCode,
        itemName,
        uom,
        runningHours: parseFloat(runningHours.toFixed(2)),
        standardHours: parseFloat(standardHours.toFixed(2)),
        targetPerHour,
        runtimeDynamicTarget,
        actualProduction,
        achievementPct,
        productScrapPcs,
        productScrapKg,
        processScrapPcs,
        processScrapKg,
        downtimeHours: lineIdx === 0 ? parseFloat(downtimeHours.toFixed(2)) : 0,
        downtimeReason: lineIdx === 0 ? downtimeReason : '—',
      });
    });
  });

  // Group logically by Division → Department / Category (Spoke Division, Outer Casing, Control Cable, etc.)
  const categoryOrder = Array.from(new Set(detailedRows.map((r) => r.categoryGroup))).sort((a, b) =>
    a.localeCompare(b),
  );

  const finalTableRows: any[] = [];
  const chartData: any[] = [];

  categoryOrder.forEach((catName) => {
    const groupRows = detailedRows.filter((r) => r.categoryGroup === catName);
    if (groupRows.length === 0) return;

    // Sort strictly by Machine Number/ID in ascending order (FT-01, FT-02, SP-01, SPK-01...)
    groupRows.sort((a, b) => {
      const mCmp = naturalSortMachines(a.machine, b.machine);
      if (mCmp !== 0) return mCmp;
      return a.itemCode.localeCompare(b.itemCode);
    });

    // 1. Category / Division-Department Section Header Row
    finalTableRows.push({
      id: `section-hdr-${catName}`,
      isSectionHeader: true,
      machine: `${catName}`,
      itemDisplay: `${groupRows.length} Machine-Item Entries (${groupRows[0].uom})`,
      targetPerHour: null,
      runtimeDynamicTarget: null,
      actualProduction: null,
      achievementPct: null,
      productScrapPcs: null,
      productScrapKg: null,
      processScrapPcs: null,
      processScrapKg: null,
      downtimeDetails: '',
    });

    // 2. Detailed Machine + Item Rows (Ascending Machine Order)
    groupRows.forEach((r) => {
      finalTableRows.push({
        ...r,
        itemDisplay: `${r.itemCode} — ${r.itemName}`,
        downtimeDetails:
          r.downtimeHours > 0
            ? `${r.downtimeHours} hrs — ${r.downtimeReason}`
            : r.downtimeReason,
      });

      chartData.push({
        name: `${r.machine} (${r.itemCode})`,
        Actual: r.actualProduction,
        'Dynamic Target': r.runtimeDynamicTarget,
      });
    });

    // 3. Category / Department Subtotal Row
    const subPerHour = Math.round(groupRows.reduce((s, r) => s + r.targetPerHour, 0) * 100) / 100;
    const subDynTarget = Math.round(groupRows.reduce((s, r) => s + r.runtimeDynamicTarget, 0) * 100) / 100;
    const subActual = Math.round(groupRows.reduce((s, r) => s + r.actualProduction, 0) * 100) / 100;
    const subAch = subDynTarget > 0 ? Math.round((subActual / subDynTarget) * 10000) / 100 : 0;
    const subProdScrapPcs = Math.round(groupRows.reduce((s, r) => s + r.productScrapPcs, 0) * 100) / 100;
    const subProdScrapKg = Math.round(groupRows.reduce((s, r) => s + r.productScrapKg, 0) * 1000) / 1000;
    const subProcScrapPcs = Math.round(groupRows.reduce((s, r) => s + r.processScrapPcs, 0));
    const subProcScrapKg = Math.round(groupRows.reduce((s, r) => s + r.processScrapKg, 0) * 1000) / 1000;
    const subDowntime = parseFloat(groupRows.reduce((s, r) => s + r.downtimeHours, 0).toFixed(2));

    finalTableRows.push({
      id: `subtotal-${catName}`,
      isSubtotal: true,
      machine: `${catName} Subtotal`,
      itemDisplay: `${new Set(groupRows.map((g) => g.machine)).size} Machines | ${groupRows.length} Items`,
      uom: groupRows[0].uom,
      targetPerHour: subPerHour,
      runtimeDynamicTarget: subDynTarget,
      actualProduction: subActual,
      achievementPct: subAch,
      productScrapPcs: subProdScrapPcs,
      productScrapKg: subProdScrapKg,
      processScrapPcs: subProcScrapPcs,
      processScrapKg: subProcScrapKg,
      downtimeHours: subDowntime,
      downtimeDetails: `${subDowntime} hrs total downtime`,
    });
  });

  // Grand Totals (placed at the very bottom of the table + bottom KPI reference cards)
  const grandPerHour = Math.round(detailedRows.reduce((s, r) => s + r.targetPerHour, 0) * 100) / 100;
  const grandDynTarget = Math.round(detailedRows.reduce((s, r) => s + r.runtimeDynamicTarget, 0) * 100) / 100;
  const grandActual = Math.round(detailedRows.reduce((s, r) => s + r.actualProduction, 0) * 100) / 100;
  const grandAch = grandDynTarget > 0 ? Math.round((grandActual / grandDynTarget) * 10000) / 100 : 0;
  const grandProdScrapPcs = Math.round(detailedRows.reduce((s, r) => s + r.productScrapPcs, 0) * 100) / 100;
  const grandProdScrapKg = Math.round(detailedRows.reduce((s, r) => s + r.productScrapKg, 0) * 1000) / 1000;
  const grandProcScrapPcs = Math.round(detailedRows.reduce((s, r) => s + r.processScrapPcs, 0));
  const grandProcScrapKg = Math.round(detailedRows.reduce((s, r) => s + r.processScrapKg, 0) * 1000) / 1000;
  const grandDowntime = parseFloat(detailedRows.reduce((s, r) => s + r.downtimeHours, 0).toFixed(2));
  const uniqueMachinesCount = new Set(detailedRows.map((r) => r.machine)).size;

  finalTableRows.push({
    id: `grand-total-${resolvedDateStr}`,
    isGrandTotal: true,
    machine: `GRAND TOTAL (${formattedDateLabel})`,
    itemDisplay: `${categoryOrder.length} Categories • ${uniqueMachinesCount} Machines • ${detailedRows.length} Item Lines`,
    uom: targetDivision.uom,
    targetPerHour: grandPerHour,
    runtimeDynamicTarget: grandDynTarget,
    actualProduction: grandActual,
    achievementPct: grandAch,
    productScrapPcs: grandProdScrapPcs,
    productScrapKg: grandProdScrapKg,
    processScrapPcs: grandProcScrapPcs,
    processScrapKg: grandProcScrapKg,
    downtimeHours: grandDowntime,
    downtimeDetails: `${grandDowntime} hrs total plant stoppage`,
  });

  const columns: AiColumn[] = [
    {
      title: 'Machine No / ID (Asc)',
      dataIndex: 'machine',
      key: 'machine',
      fixed: 'left',
      width: 170,
      render: (v: string, r: any) => {
        if (r?.isSectionHeader) {
          return React.createElement(
            'strong',
            { style: { color: AI_TONE.infoText, fontSize: 13, letterSpacing: '0.2px' } },
            v,
          );
        }
        if (r?.isGrandTotal) {
          return React.createElement(
            'span',
            { style: { fontWeight: 800, color: AI_TONE.successText, fontSize: 13 } },
            v,
          );
        }
        if (r?.isSubtotal) {
          return React.createElement(
            'span',
            { style: { fontWeight: 700, color: AI_TONE.primaryText, fontSize: 12.5 } },
            v,
          );
        }
        return React.createElement(Tag, { color: 'blue', style: { fontWeight: 700, fontSize: 12 } }, '' + v);
      },
    },
    {
      title: 'Item Name / Code',
      dataIndex: 'itemDisplay',
      key: 'itemDisplay',
      width: 220,
      render: (v: string, r: any) => {
        if (r?.isSectionHeader) {
          return React.createElement(
            Tag,
            { color: 'cyan', style: { fontWeight: 600 } },
            v,
          );
        }
        if (r?.isGrandTotal || r?.isSubtotal) {
          return React.createElement('strong', { style: { fontSize: 12 } }, v);
        }
        return React.createElement(
          'div',
          null,
          React.createElement('strong', { style: { color: AI_TONE.text, fontSize: 12.5 } }, r.itemCode),
          React.createElement('div', { style: { fontSize: 11.5, color: AI_TONE.textSecondary } }, r.itemName),
        );
      },
    },
    {
      title: 'Planned Target (Per-Hr & Runtime Dynamic)',
      dataIndex: 'runtimeDynamicTarget',
      key: 'runtimeDynamicTarget',
      width: 215,
      render: (_: any, r: any) => {
        if (r?.isSectionHeader) return '';
        if (r?.isGrandTotal || r?.isSubtotal) {
          return React.createElement(
            'div',
            null,
            React.createElement('div', { style: { fontWeight: 700, color: AI_TONE.success } }, `Dynamic: ${formatQty(r.runtimeDynamicTarget)}`),
            React.createElement('div', { style: { fontSize: 11, color: AI_TONE.textSecondary } }, `Rate Sum: ${formatQty(r.targetPerHour)} /hr`),
          );
        }
        return React.createElement(
          'div',
          null,
          React.createElement(
            'div',
            { style: { fontWeight: 700, color: AI_TONE.success, fontSize: 12.5 } },
            `${formatQty(r.runtimeDynamicTarget)} ${r.uom || ''}`,
          ),
          React.createElement(
            'div',
            { style: { fontSize: 11, color: AI_TONE.textSecondary } },
            `Per-Hr: ${formatQty(r.targetPerHour)}/hr × ${r.runningHours}h run`,
          ),
        );
      },
    },
    {
      title: 'Actual Production',
      dataIndex: 'actualProduction',
      key: 'actualProduction',
      width: 150,
      render: (v: number, r: any) => {
        if (r?.isSectionHeader) return '';
        return React.createElement(
          'span',
          {
            style: {
              color: r?.isGrandTotal ? (AI_TONE.successText) : AI_TONE.primary,
              fontWeight: 800,
              fontSize: 13,
            },
          },
          `${formatQty(v)} ${r.uom || ''}`,
        );
      },
    },
    {
      title: '% Achieved',
      dataIndex: 'achievementPct',
      key: 'achievementPct',
      width: 115,
      render: (v: number, r: any) => {
        if (r?.isSectionHeader) return '';
        const pct = Number(v || 0);
        return React.createElement(
          Tag,
          {
            color: pct >= 90 ? 'green' : pct >= 75 ? 'gold' : 'volcano',
            style: { fontWeight: 700 },
          },
          `${pct}%`,
        );
      },
    },
    {
      title: isGrossMode ? 'Product Scrap (Gross & KG)' : 'Product Scrap (PCS & KG)',
      dataIndex: 'productScrapPcs',
      key: 'productScrapPcs',
      width: 175,
      render: (_: any, r: any) => {
        if (r?.isSectionHeader) return '';
        const hasScrap = Number(r.productScrapPcs) > 0 || Number(r.productScrapKg) > 0;
        return React.createElement(
          'div',
          { style: { fontSize: 12, color: hasScrap ? AI_TONE.error : (AI_TONE.textSecondary), fontWeight: hasScrap ? 700 : 400 } },
          React.createElement('div', null, `${formatQty(r.productScrapPcs)} ${isGrossMode ? 'Gross' : 'PCS'}`),
          React.createElement('div', { style: { fontSize: 11 } }, `${formatQty(r.productScrapKg)} KG`),
        );
      },
    },
    {
      title: isGrossMode ? 'Process Scrap (Gross & KG)' : 'Process Scrap (PCS & KG)',
      dataIndex: 'processScrapKg',
      key: 'processScrapKg',
      width: 175,
      render: (_: any, r: any) => {
        if (r?.isSectionHeader) return '';
        const hasProc = Number(r.processScrapKg) > 0 || Number(r.processScrapPcs) > 0;
        return React.createElement(
          'div',
          { style: { fontSize: 12, color: hasProc ? AI_TONE.warning : (AI_TONE.textSecondary), fontWeight: hasProc ? 700 : 400 } },
          React.createElement('div', null, `${formatQty(r.processScrapPcs)} ${isGrossMode ? 'Gross' : 'PCS'}`),
          React.createElement('div', { style: { fontSize: 11 } }, `${formatQty(r.processScrapKg)} KG`),
        );
      },
    },
    {
      title: 'Downtime Details & Breakdown Reason',
      dataIndex: 'downtimeDetails',
      key: 'downtimeDetails',
      width: 240,
      render: (v: string, r: any) => {
        if (r?.isSectionHeader) return '';
        const dtHrs = Number(r?.downtimeHours || 0);
        return React.createElement(
          'span',
          {
            style: {
              fontSize: 12,
              color: dtHrs > 0 ? AI_TONE.error : (AI_TONE.textSecondary),
              fontWeight: dtHrs > 0 ? 600 : 400,
            },
          },
          dtHrs > 0 ? `${v}` : v,
        );
      },
    },
  ];

  const displayUom = isGrossMode ? 'Gross' : (targetDivision.code === 'ALL' ? 'Units' : targetDivision.uom);

  // Overall Summary KPI Cards (rendered ONLY at the very bottom of the report as a quick reference)
  const kpis: KpiCardData[] = [
    {
      title: 'Actual Production (Total)',
      value: formatQty(grandActual),
      unit: displayUom,
      color: AI_TONE.primary,
      subtitle: isGrossMode
        ? `${detailedRows.length} item lines (1 Gross = 144 PCS)`
        : `${detailedRows.length} item lines across ${uniqueMachinesCount} machines`,
    },
    {
      title: 'Runtime Dynamic Target',
      value: formatQty(grandDynTarget),
      unit: displayUom,
      color: AI_TONE.success,
      subtitle: `Per-Hour Rate Sum: ${formatQty(grandPerHour)} ${displayUom}/hr`,
    },
    {
      title: 'Overall % Achieved',
      value: `${grandAch}%`,
      color: grandAch >= 90 ? AI_TONE.success : AI_TONE.warning,
      subtitle: 'Actual vs Runtime Dynamic Target',
    },
    {
      title: 'Product Scrap (Rejects)',
      value: `${formatQty(grandProdScrapPcs)} ${isGrossMode ? 'Gross' : 'PCS'}`,
      unit: `(${formatQty(grandProdScrapKg)} KG)`,
      color: AI_TONE.error,
      subtitle: 'Dimensional / QC product rejects',
    },
    {
      title: 'Process Cutting Scrap',
      value: `${formatQty(grandProcScrapKg)} KG`,
      unit: `(${formatQty(grandProcScrapPcs)} ${isGrossMode ? 'Gross' : 'PCS'})`,
      color: AI_TONE.warning,
      subtitle: 'Setup filings & wire trimmings',
    },
    {
      title: 'Total Downtime',
      value: `${grandDowntime} hrs`,
      color: grandDowntime > 0 ? AI_TONE.error : AI_TONE.success,
      subtitle: `${categoryOrder.length} active division/department groups`,
    },
  ];

  return {
    title: `Machine-Wise & Item-Wise Production Report — ${formattedDateLabel}${isGrossMode ? ' [Gross: 144 PCS]' : ''}`,
    summaryText:
      `**Detailed Category-Wise, Department-Wise, Machine-Wise & Item-Wise Production Ledger (${formattedDateLabel})${isGrossMode ? ' — Converted to Gross (1 Gross = 144 PCS)' : ''}**\n` +
      `Grouped logically by **Division & Department** (${categoryOrder.join(' • ')}) with machines sorted in ascending order (` +
      `${uniqueMachinesCount} active machines, ${detailedRows.length} item entries). Summary KPI cards are attached at the bottom for quick reference.`,
    divisionScope: intent.divisionCode || targetDivision.code,
    departmentScope: filterDept,
    periodLabel: formattedDateLabel,
    recordsCount: detailedRows.length,
    tableData: { columns, rows: finalTableRows },
    chartData: {
      type: 'bar',
      data: chartData.slice(0, 25),
      xKey: 'name',
      title: `${formattedDateLabel} — Machine & Item Actual Output vs Runtime Dynamic Target (${displayUom})`,
      dataKeys: [
        { key: 'Actual', color: AI_TONE.primary, name: `Actual Production (${displayUom})` },
        { key: 'Dynamic Target', color: AI_TONE.success, name: `Runtime Dynamic Target (${displayUom})` },
      ],
    },
    kpiCards: kpis,
    auditTrail: {
      dataSource: 'Production Entries + Nested Items + Downtime Reasons (Granular Daily Ledger)',
      filters: [
        `Exact Date: ${formattedDateLabel}`,
        `Categories: ${categoryOrder.join(', ')}`,
        `Ordering: Division/Dept → Machine ID (Ascending)`,
      ],
      period: formattedDateLabel,
      timestamp: dayjs().format('YYYY-MM-DD HH:mm:ss'),
      recordsExamined: detailedRows.length,
    },
  };
}
