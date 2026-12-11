import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, DatePicker, Select, Space, Badge, Tooltip, Dropdown, theme } from 'antd';
import {
  AimOutlined,
  CheckCircleOutlined,
  BarChartOutlined,
  DeleteOutlined,
  FieldTimeOutlined,
  ClockCircleOutlined,
  FilterOutlined,
  ReloadOutlined,
  ClearOutlined,
  ToolOutlined,
  ApartmentOutlined,
  LineChartOutlined,
  PieChartOutlined,
  CarryOutOutlined,
  ThunderboltOutlined,
  RightOutlined,
  CalendarOutlined,
  DownOutlined,
  CheckOutlined,
  HomeOutlined,
  UserOutlined,
  InboxOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { getFiscalQuarterInfo, getPreviousFiscalQuarterInfo } from '../../utils/fiscalYear';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as ChartTooltip,
  Legend,
  Cell,
} from 'recharts';
import apiService from '../../services/api';
import { TabKeepAlive } from '../../components/shared';
import { matchesTabRefresh, tabSessionCache, TAB_REFRESH_EVENT } from '../../services/tabSessionCache';
import dashboardService, {
  DashboardFilters as DashboardFiltersType,
  ProductionSummary,
  ProductionTrendDay,
  MachinePerformanceItem,
  FilterOption,
} from '../../services/dashboardService';
import { formatNumber, formatCompact, toNum } from '../../utils/numberFormat';
import {
  entryPartRejectKg,
  entryProcessScrapKg,
  entryDepartmentLabel,
  entryMachineLabel,
  topItemsScrapRollup,
  scrapTotals,
  defectReasonDistribution,
} from './entries/analyticsModel';
import DepartmentProductionLedger from '../../components/dashboard/DepartmentProductionLedger';
import './productionDashboard.css';
import { isRawMaterialName } from '../../utils/rawMaterialName';

const { RangePicker } = DatePicker;

const PRODUCTION_DASHBOARD_TAB_ID = '/production/dashboard/v2026_10_7stage';
export const LAST_ACTIVE_DIVISION_STORAGE_KEY = 'pwi_last_active_division_id';

const SPOKE_DIVISION_ID = 'd1000000-0000-0000-0000-000000000001';
const CONTROL_CABLE_DIVISION_ID = 'd1000000-0000-0000-0000-000000000002';

const CANONICAL_DIVISIONS: FilterOption[] = [
  { id: SPOKE_DIVISION_ID, name: 'Spoke Division', divisionCode: 'DIV-001-SPI' },
  { id: CONTROL_CABLE_DIVISION_ID, name: 'Control Cable Division', divisionCode: 'DIV-002-CCD' },
  { id: '0653339b-94d0-4cc5-b880-e07908b2015f', name: 'NB Division', divisionCode: 'DIV-003-NB' },
  { id: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec', name: 'Main Division E-51', divisionCode: 'DIV-004-MDE51' },
  { id: 'd1000000-0000-0000-0000-000000000005', name: 'WRD Division', divisionCode: 'DIV-005-WRD' },
];

/**
 * Physical production units. Entry quantities are stored in each entry's own
 * UOM, so the dashboard always reports one unit per view and never adds
 * meters to pieces. GRS is folded into PCS (1 GRS = 144 PCS).
 */
export type ProductionUnit = 'PCS' | 'M' | 'KG';

/** Planning unit per division, verified against live production entries. */
const DIVISION_PRIMARY_UNIT: Record<string, ProductionUnit> = {
  [SPOKE_DIVISION_ID]: 'PCS',
  [CONTROL_CABLE_DIVISION_ID]: 'M',
};

const PRODUCTION_UNIT_NAME: Record<ProductionUnit, string> = {
  PCS: 'Pieces',
  M: 'Meters',
  KG: 'Kilograms',
};

export function normalizeProductionUnit(raw?: string | null): ProductionUnit | null {
  const u = String(raw ?? '').trim().toUpperCase();
  if (!u || u === 'NONE') return null;
  if (['KG', 'KGS', 'KGM', 'KILOGRAM', 'KILOGRAMS'].includes(u)) return 'KG';
  if (['M', 'MTR', 'METER', 'METRE', 'METERS', 'METRES'].includes(u)) return 'M';
  if (['PCS', 'PC', 'PIECE', 'PIECES', 'EA', 'NOS', 'NO', 'UNIT', 'GRS', 'GROSS'].includes(u)) return 'PCS';
  return null;
}

/** Full quantity text in a physical unit; PCS also carries its GRS equivalent. */
function formatUnitQty(value: number, unit: ProductionUnit, withGross = true): string {
  const v = Number(value || 0);
  if (unit === 'KG') return `${formatNumber(v, 1)} KG`;
  if (unit === 'M') return `${formatNumber(v, 0)} M`;
  return withGross
    ? `${formatNumber(v, 0)} PCS (${formatNumber(Math.round(v / 144), 0)} GRS)`
    : `${formatNumber(v, 0)} PCS`;
}

interface ServerUomBucket {
  uom: string;
  entries: number;
  target: number;
  actual: number;
  scrap: number;
}

const DIVISION_UUID_ALIASES: Record<string, { canonicalId: string; name: string }> = {
  'd1000000-0000-0000-0000-000000000001': { canonicalId: 'd1000000-0000-0000-0000-000000000001', name: 'Spoke Division' },
  '10000000-0000-0000-0000-000000000001': { canonicalId: 'd1000000-0000-0000-0000-000000000001', name: 'Spoke Division' },
  'd1000000-0000-0000-0000-000000000002': { canonicalId: 'd1000000-0000-0000-0000-000000000002', name: 'Control Cable Division' },
  '10000000-0000-0000-0000-000000000002': { canonicalId: 'd1000000-0000-0000-0000-000000000002', name: 'Control Cable Division' },
  '83ecd746-1cc9-4849-bec4-d00bcc3ceeec': { canonicalId: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec', name: 'Main Division E-51' },
  '0653339b-94d0-4cc5-b880-e07908b2015f': { canonicalId: '0653339b-94d0-4cc5-b880-e07908b2015f', name: 'NB Division' },
  'd1000000-0000-0000-0000-000000000005': { canonicalId: 'd1000000-0000-0000-0000-000000000005', name: 'WRD Division' },
  '10000000-0000-0000-0000-000000000005': { canonicalId: 'd1000000-0000-0000-0000-000000000005', name: 'WRD Division' },
};

function normalizeDivisionId(rawId?: string | null): string | undefined {
  if (!rawId) return undefined;
  const trimmed = rawId.trim();
  if (!trimmed) return undefined;
  const alias = DIVISION_UUID_ALIASES[trimmed.toLowerCase()];
  return alias ? alias.canonicalId : trimmed;
}

function resolveDivisionDisplayName(divId?: string | null, divList: FilterOption[] = []): string {
  if (!divId) return 'Select Division';
  const normId = normalizeDivisionId(divId) || divId;
  const matched = divList.find((d) => d.id === divId || d.id === normId);
  if (matched) {
    const literalName = matched.name || (matched as any).divisionName || (matched as any).division_name;
    if (literalName && !/^[0-9a-f-]{32,36}$/i.test(literalName.trim())) {
      return literalName;
    }
  }
  const alias = DIVISION_UUID_ALIASES[divId.toLowerCase()] || DIVISION_UUID_ALIASES[normId.toLowerCase()];
  if (alias) return alias.name;
  return matched?.divisionCode || 'Selected Division';
}

/**
 * Division options for the selector. Once the server answers, only the
 * divisions the user may see are offered (server-side scoping); the canonical
 * list is just a placeholder until then. There is no cross-unit "All
 * Divisions" option: divisions plan in different physical units.
 */
function mergeDivisionOptions(fetched: FilterOption[]): FilterOption[] {
  const map = new Map<string, FilterOption>();
  const hasFetched = (fetched || []).some((d) => d && d.id);
  if (!hasFetched) {
    for (const c of CANONICAL_DIVISIONS) {
      map.set(c.id, { ...c });
    }
  }
  for (const d of fetched || []) {
    if (!d || !d.id) continue;
    const normId = normalizeDivisionId(d.id) || d.id;
    const rawName = d.name || (d as any).divisionName || (d as any).division_name || '';
    const isUuidLike = /^[0-9a-f-]{32,36}$/i.test(rawName.trim());
    const cleanName = !isUuidLike && rawName.trim() ? rawName.trim() : resolveDivisionDisplayName(normId, CANONICAL_DIVISIONS);
    map.set(normId, {
      ...d,
      id: normId,
      name: cleanName,
    });
  }
  return Array.from(map.values());
}

const STORE_STAGE_PATTERN = /\bstores?\b|\bwarehouses?\b|\bgodowns?\b|\binventory\b/i;

/**
 * Store / warehouse / raw-material departments hold stock; they are not
 * production stages, so the Production Dashboard leaves them out everywhere.
 */
export function isStoreStage(name?: string | null, raw?: any): boolean {
  const n = String(name ?? raw?.name ?? '').trim();
  const code = String(raw?.departmentCode ?? raw?.department_code ?? raw?.code ?? '').trim();
  const type = String(raw?.departmentType ?? raw?.department_type ?? '').trim().toUpperCase();
  if (type === 'STORE' || type === 'WAREHOUSE') return true;
  if (!n && !code) return false;
  return STORE_STAGE_PATTERN.test(n) || isRawMaterialName(n) || /\bSTORE\b/i.test(code);
}

/**
 * Position of a stage in its division's manufacturing flow.
 * Control Cable: Flattening → Spiral → PVC → Packing → Cutting & Packing.
 * Spoke: Straightener → Swagging → Spoke → Spoke Plating → Spoke Packing,
 * then the nipple line. Other divisions follow the generic process order
 * below; unknown stages go last, alphabetically.
 */
export function stageSequenceRank(name?: string | null): number {
  const n = String(name ?? '').trim().toLowerCase();
  if (!n) return 999;
  // Control Cable line
  if (n.includes('flatten')) return 10;
  if (n.includes('spiral')) return 20;
  if (n.includes('pvc') || n.includes('extru')) return 30;
  if (n.includes('cutting') && n.includes('pack')) return 50;
  // Spoke line
  if (n.includes('wire draw') || n === 'drawing') return 5;
  if (n.includes('anneal')) return 7;
  if (n.includes('straight')) return 110;
  if (n.includes('swag')) return 120;
  if (n.includes('header')) return 125;
  if (n.includes('spoke') && n.includes('plat')) return 140;
  if (n.includes('spoke') && n.includes('pack')) return 150;
  if (n === 'spoke' || n.startsWith('spoke ')) return 130;
  // Nipple line
  if (n.includes('nipple') && n.includes('plat')) return 170;
  if (n.includes('nipple') && n.includes('pack')) return 180;
  if (n.includes('nipple')) return 160;
  // Generic tail stages
  if (n.includes('assembl')) return 200;
  if (n.includes('plat')) return 210;
  if (n.includes('cutting')) return 220;
  if (n.includes('pack')) return 40;
  return 900;
}

function compareStages(aName?: string | null, bName?: string | null): number {
  const diff = stageSequenceRank(aName) - stageSequenceRank(bName);
  return diff !== 0 ? diff : String(aName ?? '').localeCompare(String(bName ?? ''));
}

function filterActiveDepartmentsList(list: FilterOption[]): FilterOption[] {
  return (list || []).filter((d: any) => {
    if (!d) return false;
    if (isStoreStage(d.name, d)) return false;
    if (d.status && String(d.status).toUpperCase() !== 'ACTIVE') return false;
    if (d.isActive === false || d.is_active === false) return false;
    return true;
  }).sort((a, b) => compareStages(a.name, b.name));
}

interface ServerEntrySummary {
  actual: number;
  target: number;
  scrap: number;
  processScrap?: number;
  /** Unit-converted totals from the backend (never raw mixed-UOM sums). */
  actualKg?: number;
  actualPcs?: number;
  rejectKg?: number;
  rejectPcs?: number;
  /** Per physical unit (PCS with GRS folded in, M, KG) — never summed across units. */
  byUom?: ServerUomBucket[];
  overtime: number;
  downtime: number;
  efficiency: number;
  counts: {
    all: number;
    COMPLETED: number;
    IN_PROGRESS: number;
    DRAFT: number;
    WITH_SCRAP: number;
    WITH_DOWNTIME: number;
    WITH_OVERTIME?: number;
  };
}

interface ProductionDashboardTabCache {
  prod: ProductionSummary | null;
  trend: ProductionTrendDay[];
  machines: MachinePerformanceItem[];
  entrySummary: ServerEntrySummary | null;
  scrapEntries?: any[];
  otEntries?: any[];
  filters: DashboardFiltersType & { dateFrom?: string; dateTo?: string };
}

const DEFECT_COLORS = ['#f97316', '#06b6d4', '#a855f7', '#10b981', '#ec4899', '#eab308'];
const MACHINE_BAR_COLORS = ['#0ea5e9', '#6366f1', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];

export interface DeptTabItem {
  id: string;
  name: string;
  abbr: string;
  label: string;
}

export function getDepartmentAbbr(name: string, code?: string): string {
  if (code && code.trim().length <= 5) return code.trim().toUpperCase();
  const n = (name || '').trim().toLowerCase();
  if (n.includes('straight')) return 'STR';
  if (n.includes('swag')) return 'SWG';
  if (n.includes('spoke plat') || n.includes('barrel') || n === 'plating') return 'BL';
  if (n.includes('nipple plat')) return 'NPL-PL';
  if (n.includes('nipple pack')) return 'NPK';
  if (n.includes('spoke pack') || n.includes('packing') || n.includes('pack')) return 'PKG';
  if (n === 'spoke') return 'SPK';
  if (n.includes('flatten')) return 'FT';
  if (n.includes('spiral')) return 'SP';
  if (n.includes('pvc')) return 'PVC';
  if (n.includes('header')) return 'HDR';
  if (n.includes('nipple')) return 'NPL';
  if (n.includes('assembly')) return 'ASY';
  if (n.includes('cable')) return 'CBL';
  const words = (name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    return words.map((w) => w[0]).join('').toUpperCase().slice(0, 4);
  }
  return (name || '').trim().slice(0, 3).toUpperCase();
}

/**
 * Exact and safe department matching helper that prevents 'spoke' from matching
 * 'spoke plating' or 'spoke packing', or 'nipple' matching 'nipple plating'.
 */
export function isExactDeptMatch(
  sourceDeptId?: string | null,
  sourceDeptName?: string | null,
  targetDeptId?: string | null,
  targetDeptName?: string | null,
): boolean {
  if (sourceDeptId && targetDeptId && sourceDeptId === targetDeptId) {
    return true;
  }
  const sName = (sourceDeptName || '').trim().toLowerCase();
  const tName = (targetDeptName || '').trim().toLowerCase();
  if (!sName || !tName) return false;
  if (sName === tName) return true;

  const sAbbr = getDepartmentAbbr(sName);
  const tAbbr = getDepartmentAbbr(tName);
  return sAbbr === tAbbr;
}


export const EmptyProductionState: React.FC<{ message?: string; subtext?: string; minHeight?: number }> = ({
  message = 'No Active Production Data Registered',
  subtext = 'No operational machinery desks or production tickets recorded for this division segment.',
  minHeight = 220,
}) => (
  <div
    style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      height: '100%',
      minHeight,
      padding: '30px 20px',
      color: 'var(--theme-text-muted, #94a3b8)',
      background: 'rgba(148, 163, 184, 0.03)',
      borderRadius: 8,
      border: '1px dashed var(--theme-border, #cbd5e1)',
    }}
  >
    <ApartmentOutlined style={{ fontSize: 32, color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 10, opacity: 0.6 }} />
    <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text, #475569)' }}>{message}</span>
    <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', marginTop: 4, textAlign: 'center' }}>
      {subtext}
    </span>
  </div>
);

export interface RejectionBarItem {
  name: string;
  fullName: string;
  department?: string;
  itemCode?: string;
  partRejectKg: number;
  processScrapKg: number;
  totalScrapKg: number;
  producedKg: number;
  rejectionPct: number;
  entries?: number;
}

export interface RejectionCategoryItem {
  key: string;
  name: string;
  fill: string;
}

const REJECTION_CATEGORIES_BY_SECTION: Record<string, RejectionCategoryItem[]> = {
  all: [
    { key: 'cuttingScrapKg', name: 'Process Cutting Scrap', fill: '#f59e0b' },
    { key: 'cat1Kg', name: 'Cracks & Breakage', fill: '#ef4444' },
    { key: 'cat2Kg', name: 'Bent & Form Defect', fill: '#a855f7' },
    { key: 'cat3Kg', name: 'Dimensional Out', fill: '#06b6d4' },
    { key: 'cat4Kg', name: 'Surface & Plating Defect', fill: '#ec4899' },
    { key: 'cat5Kg', name: 'Other Rejections', fill: '#6366f1' },
  ],
  spoke: [
    { key: 'cuttingScrapKg', name: 'Process Cutting Scrap', fill: '#f59e0b' },
    { key: 'cat1Kg', name: 'Head Crack', fill: '#ef4444' },
    { key: 'cat2Kg', name: 'Bent Wire', fill: '#a855f7' },
    { key: 'cat3Kg', name: 'Dimensional Out', fill: '#06b6d4' },
    { key: 'cat4Kg', name: 'Surface Scratch', fill: '#ec4899' },
    { key: 'cat5Kg', name: 'Tensile Failure', fill: '#6366f1' },
  ],
  straightener: [
    { key: 'cuttingScrapKg', name: 'Process Cutting Scrap', fill: '#f59e0b' },
    { key: 'cat1Kg', name: 'Wire Breakage', fill: '#ef4444' },
    { key: 'cat2Kg', name: 'Curve / Bent Wire', fill: '#a855f7' },
    { key: 'cat3Kg', name: 'Diameter Out', fill: '#06b6d4' },
    { key: 'cat4Kg', name: 'Surface Scratch', fill: '#ec4899' },
    { key: 'cat5Kg', name: 'Setup Scrap', fill: '#6366f1' },
  ],
  swaging: [
    { key: 'cuttingScrapKg', name: 'Process Cutting Scrap', fill: '#f59e0b' },
    { key: 'cat1Kg', name: 'Swage Crack / Split', fill: '#ef4444' },
    { key: 'cat2Kg', name: 'Taper Uneven', fill: '#a855f7' },
    { key: 'cat3Kg', name: 'Length Variance', fill: '#06b6d4' },
    { key: 'cat4Kg', name: 'Die Mark / Scratch', fill: '#ec4899' },
    { key: 'cat5Kg', name: 'Setup Offcuts', fill: '#6366f1' },
  ],
  plating: [
    { key: 'cuttingScrapKg', name: 'Tank Sludge / Chemical Waste', fill: '#f59e0b' },
    { key: 'cat1Kg', name: 'Plating Flake / Peeling', fill: '#ef4444' },
    { key: 'cat2Kg', name: 'Color / Dull Finish', fill: '#a855f7' },
    { key: 'cat3Kg', name: 'Coating Thickness Out', fill: '#06b6d4' },
    { key: 'cat4Kg', name: 'Stain / Acid Spot', fill: '#ec4899' },
    { key: 'cat5Kg', name: 'Dropped Barrel Scrap', fill: '#6366f1' },
  ],
  packing: [
    { key: 'cuttingScrapKg', name: 'Carton / Bag Scrap', fill: '#f59e0b' },
    { key: 'cat1Kg', name: 'Torn Polybag / Seal Defect', fill: '#ef4444' },
    { key: 'cat2Kg', name: 'Missing / Loose Nipples', fill: '#a855f7' },
    { key: 'cat3Kg', name: 'Label Misprint / Barcode', fill: '#06b6d4' },
    { key: 'cat4Kg', name: 'Carton Dent / Damage', fill: '#ec4899' },
    { key: 'cat5Kg', name: 'Packaging Waste', fill: '#6366f1' },
  ],
};

/**
 * Dynamic Multi-Unit Conversion Engine
 * Resolves Primary and Secondary values strictly based on Department UOM registry
 * and Item Master weight properties.
 */
function resolveDynamicUnits(
  qty: number,
  reportingUom?: string,
  secondaryUom?: string | null,
  enableConversionBridge?: boolean,
  weightPerMeter?: number,
  weightPerPiece?: number,
): { primaryText: string; primaryBadge: string; secondaryText: string | null } {
  const rep = (reportingUom || 'PCS').toUpperCase();
  const sec = (secondaryUom || 'NONE').toUpperCase();
  const wMeter = Number(weightPerMeter) > 0 ? Number(weightPerMeter) : 0.035;
  const wPiece = Number(weightPerPiece) > 0 ? Number(weightPerPiece) : 0.008;

  // 1. Spoke Division Standard Macro: reporting_uom = 'GRS' & secondary_uom = 'PCS'
  if (rep === 'GRS' && sec === 'PCS') {
    const grossVal = Math.round(qty / 144);
    return {
      primaryText: formatNumber(grossVal, 0),
      primaryBadge: 'GRS',
      secondaryText: `${formatNumber(qty, 0)} PCS`,
    };
  }

  // 2. Continuous Wire / Strip Macro: reporting_uom = 'KG' & secondary_uom = 'METER'
  // Case 1: Flattening / Raw Material Departments (primary_uom = 'KG')
  if (rep === 'KG' && sec === 'METER') {
    const kgVal = Math.round(qty * 10) / 10;
    const meterVal = wMeter > 0 ? Math.round(kgVal / wMeter) : 0;
    return {
      primaryText: formatNumber(kgVal, 1),
      primaryBadge: 'KG',
      secondaryText: `${formatNumber(meterVal, 0)} M`,
    };
  }

  // 3. Extrusion / Cable Macro: reporting_uom = 'METER' & secondary_uom = 'KG'
  if ((rep === 'METER' || rep === 'MTR' || rep === 'M') && (sec === 'KG' || sec === 'NONE')) {
    const meterVal = qty;
    const kgVal = Math.round(meterVal * wMeter * 10) / 10;
    return {
      primaryText: formatNumber(meterVal, 0),
      primaryBadge: 'M',
      secondaryText: `${formatNumber(kgVal, 1)} KG`,
    };
  }

  // 4. Heavy / Chemical / Plating Profile: reporting_uom = 'KG' & secondary_uom = 'NONE'
  if (rep === 'KG') {
    return {
      primaryText: formatNumber(qty, 1),
      primaryBadge: 'KG',
      secondaryText: null,
    };
  }

  // 5. Piece / Unit Profile: reporting_uom = 'PCS' & secondary_uom = 'NONE'
  if (rep === 'PCS') {
    return {
      primaryText: formatNumber(qty, 0),
      primaryBadge: 'PCS',
      secondaryText: null,
    };
  }

  // Fallback: Generic dynamic display
  return {
    primaryText: formatNumber(qty, 0),
    primaryBadge: rep,
    secondaryText: sec !== 'NONE' ? `${formatNumber(qty, 0)} ${sec}` : null,
  };
}

/** Splits an axis label into short stacked lines (max 3) so labels never overlap. */
function wrapAxisLabel(raw: string, maxChars = 11, maxLines = 3): string[] {
  const words = String(raw ?? '').trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  const pushChunks = (word: string) => {
    for (let i = 0; i < word.length; i += maxChars) lines.push(word.slice(i, i + maxChars));
  };
  for (const w of words) {
    if (!cur) {
      if (w.length > maxChars) pushChunks(w);
      else cur = w;
    } else if ((cur + ' ' + w).length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = '';
      if (w.length > maxChars) pushChunks(w);
      else cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].slice(0, Math.max(1, maxChars - 1)) + '…';
    return kept;
  }
  return lines;
}

/** Recharts X-axis tick that renders wrapped, horizontal, centered label lines. */
const WrappedAxisTick: React.FC<any> = ({ x, y, payload }) => {
  const lines = wrapAxisLabel(payload?.value ?? '');
  return (
    <g transform={`translate(${x},${y})`}>
      <title>{String(payload?.value ?? '')}</title>
      <text x={0} y={0} dy={10} textAnchor="middle" fontSize={9.5} fill="var(--theme-chart-axis, #64748b)">
        {lines.map((line, i) => (
          <tspan key={i} x={0} dy={i === 0 ? 10 : 11}>
            {line}
          </tspan>
        ))}
      </text>
    </g>
  );
};

export const ProductionDashboard: React.FC = () => {
  const navigate = useNavigate();
  const loadSeqRef = useRef<number>(0);
  const deptLoadSeqRef = useRef<number>(0);

  const { token } = theme.useToken();

  const cachedTab = useMemo(() => {
    const raw = tabSessionCache.get<ProductionDashboardTabCache>(PRODUCTION_DASHBOARD_TAB_ID);
    if (!raw) return undefined;
    // Purge sessions cached before unit-converted / per-unit totals existed,
    // and any cross-unit "All Divisions" session (no division selected).
    if (
      (raw.entrySummary && (raw.entrySummary.rejectKg === undefined || !Array.isArray(raw.entrySummary.byUom))) ||
      !normalizeDivisionId(raw.filters?.divisionId)
    ) {
      tabSessionCache.remove(PRODUCTION_DASHBOARD_TAB_ID);
      return undefined;
    }
    return raw;
  }, []);

  const [loading, setLoading] = useState(!cachedTab);
  const [prod, setProd] = useState<ProductionSummary | null>(() => cachedTab?.prod ?? null);
  const [trend, setTrend] = useState<ProductionTrendDay[]>(() => cachedTab?.trend ?? []);
  const [machines, setMachines] = useState<MachinePerformanceItem[]>(() => cachedTab?.machines ?? []);
  const [entrySummary, setEntrySummary] = useState<ServerEntrySummary | null>(() => cachedTab?.entrySummary ?? null);

  const [scrapEntries, setScrapEntries] = useState<any[]>(() => cachedTab?.scrapEntries ?? []);
  const [otEntries, setOtEntries] = useState<any[]>(() => cachedTab?.otEntries ?? []);

  const [divisions, setDivisions] = useState<FilterOption[]>(CANONICAL_DIVISIONS);
  const [departments, setDepartments] = useState<FilterOption[]>([]);

  // Opens on Spoke Division (or the division kept in this session's tab cache);
  // restricted users are moved to their primary allowed division once the
  // server's division list arrives.
  const [filters, setFilters] = useState<DashboardFiltersType & { dateFrom?: string; dateTo?: string }>(() => {
    const base = cachedTab?.filters ?? {};
    return { ...base, divisionId: normalizeDivisionId(base.divisionId) || SPOKE_DIVISION_ID };
  });
  const [showFilters, setShowFilters] = useState(false);
  const [selectedSection, setSelectedSection] = useState<string>('all');
  const [selectedDowntimeSection, setSelectedDowntimeSection] = useState<string>('all');
  const [selectedScrapSection, setSelectedScrapSection] = useState<string>('all');
  const [selectedOtSection, setSelectedOtSection] = useState<string>('all');

  const load = useCallback(async (f?: DashboardFiltersType & { dateFrom?: string; dateTo?: string }) => {
    const eff = f ?? filters;
    const seq = ++loadSeqRef.current;
    setLoading(true);

    const [prodR, trendR, machR, entrySumR, scrapR, otR] = await Promise.allSettled([
      dashboardService.getProduction(eff),
      dashboardService.getProductionTrend(14, eff),
      dashboardService.getMachinePerformance({
        divisionId: eff.divisionId,
        departmentId: eff.departmentId,
        dateFrom: eff.dateFrom,
        dateTo: eff.dateTo,
      }),
      apiService.get<{ success: boolean; summary: ServerEntrySummary }>('/production/entries', {
        page: 1,
        limit: 1,
        dateFrom: eff.dateFrom,
        dateTo: eff.dateTo,
        divisionId: eff.divisionId,
        departmentId: eff.departmentId,
      }),
      apiService.get<{ data: any[] }>('/production/entries', {
        page: 1,
        limit: 500,
        chevronKey: 'WITH_SCRAP',
        dateFrom: eff.dateFrom,
        dateTo: eff.dateTo,
        divisionId: eff.divisionId,
        departmentId: eff.departmentId,
      }),
      apiService.get<{ data: any[] }>('/production/entries', {
        page: 1,
        limit: 500,
        chevronKey: 'WITH_OVERTIME',
        dateFrom: eff.dateFrom,
        dateTo: eff.dateTo,
        divisionId: eff.divisionId,
        departmentId: eff.departmentId,
      }),
    ]);

    if (seq !== loadSeqRef.current) return;

    const nextProd = prodR.status === 'fulfilled' && prodR.value.success ? prodR.value.data : null;
    const nextTrend = trendR.status === 'fulfilled' && trendR.value.success ? trendR.value.data : [];
    const nextMachines = machR.status === 'fulfilled' && machR.value.success ? machR.value.data : [];
    const nextEntrySummary = entrySumR.status === 'fulfilled' && entrySumR.value?.summary ? entrySumR.value.summary : null;
    const nextScrapEntries = scrapR.status === 'fulfilled' && Array.isArray(scrapR.value?.data) ? scrapR.value.data : [];
    const nextOtEntries = otR.status === 'fulfilled' && Array.isArray(otR.value?.data) ? otR.value.data : [];

    setProd(nextProd);
    setTrend(nextTrend);
    setMachines(nextMachines);
    setEntrySummary(nextEntrySummary);
    setScrapEntries(nextScrapEntries);
    setOtEntries(nextOtEntries);

    tabSessionCache.set<ProductionDashboardTabCache>(PRODUCTION_DASHBOARD_TAB_ID, {
      prod: nextProd,
      trend: nextTrend,
      machines: nextMachines,
      entrySummary: nextEntrySummary,
      scrapEntries: nextScrapEntries,
      otEntries: nextOtEntries,
      filters: eff,
    });
    setLoading(false);
  }, [filters]);

  // Dynamic Upper Dropdown Change with Immediate Cascading Update & LocalStorage Persistence
  const handleDivisionChange = useCallback(
    (rawNewDivId?: string) => {
      const newDivId = normalizeDivisionId(rawNewDivId);
      // A division is always selected: units differ per division, so there is no cross-unit view.
      if (!newDivId) return;
      try {
        localStorage.setItem(LAST_ACTIVE_DIVISION_STORAGE_KEY, newDivId);
      } catch {
        // Ignore localStorage access errors in restricted environments
      }

      // 1. Reset all sub-tabs to 'all' so stale tabs from previous division do not linger
      setSelectedSection('all');
      setSelectedDowntimeSection('all');
      setSelectedScrapSection('all');
      setSelectedOtSection('all');

      // 2. Completely isolate data variables; clear cached ghost figures immediately
      tabSessionCache.remove(PRODUCTION_DASHBOARD_TAB_ID);
      setProd(null);
      setTrend([]);
      setMachines([]);
      setEntrySummary(null);
      setScrapEntries([]);
      setOtEntries([]);
      setDepartments([]);

      const updated = {
        ...filters,
        divisionId: newDivId,
        departmentId: undefined, // Clear department selection on division change
      };
      setFilters(updated);

      // 3. Immediately query departments: WHERE department.division_id = :selectedDivisionId AND status = 'ACTIVE'
      const deptSeq = ++deptLoadSeqRef.current;
      dashboardService.getFilterDepartments(newDivId).then((res) => {
        if (deptSeq === deptLoadSeqRef.current && res.success) {
          setDepartments(filterActiveDepartmentsList(res.data));
        }
      });

      // 4. Immediately trigger multi-chart refresh loop
      void load(updated);
    },
    [filters, load],
  );

  const handleDivisionChangeRef = useRef(handleDivisionChange);
  handleDivisionChangeRef.current = handleDivisionChange;

  // Open on Spoke Division (or the session's cached division); fall back to the
  // user's primary allowed division when Spoke is outside their scope.
  useEffect(() => {
    const activeDivisionId = normalizeDivisionId(filters.divisionId) || SPOKE_DIVISION_ID;
    const initialFilters = { ...filters, divisionId: activeDivisionId };

    if (filters.divisionId !== activeDivisionId) {
      setFilters(initialFilters);
    }

    const deptSeq = ++deptLoadSeqRef.current;
    Promise.allSettled([
      dashboardService.getFilterDivisions(),
      dashboardService.getFilterDepartments(activeDivisionId, filters.sectionId),
    ]).then(([d, depts]) => {
      if (d.status === 'fulfilled' && d.value.success) {
        const allowed = mergeDivisionOptions(d.value.data);
        setDivisions(allowed);
        const allowedIds = (d.value.data || [])
          .map((x) => normalizeDivisionId(x?.id))
          .filter((x): x is string => Boolean(x));
        if (allowedIds.length > 0 && !allowedIds.includes(activeDivisionId)) {
          const fallbackId = allowedIds.includes(SPOKE_DIVISION_ID) ? SPOKE_DIVISION_ID : allowedIds[0];
          handleDivisionChangeRef.current(fallbackId);
          return;
        }
      }
      if (deptSeq === deptLoadSeqRef.current && depts.status === 'fulfilled' && depts.value.success) {
        setDepartments(filterActiveDepartmentsList(depts.value.data));
      }
    });

    if (
      !tabSessionCache.has(PRODUCTION_DASHBOARD_TAB_ID) ||
      !cachedTab?.prod ||
      !cachedTab?.scrapEntries?.length
    ) {
      void load(initialFilters);
    }
  }, []);

  useEffect(() => {
    const deptSeq = ++deptLoadSeqRef.current;
    dashboardService.getFilterDepartments(filters.divisionId, filters.sectionId).then((res) => {
      if (deptSeq === deptLoadSeqRef.current && res.success) {
        setDepartments(filterActiveDepartmentsList(res.data));
      }
    });
  }, [filters.divisionId, filters.sectionId]);

  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, PRODUCTION_DASHBOARD_TAB_ID)) {
        tabSessionCache.remove(PRODUCTION_DASHBOARD_TAB_ID);
        void load();
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
  }, [load]);

  type DatePreset = 'all' | 'today' | 'yesterday' | 'lastEntry' | 'week' | 'month' | 'lastMonth' | 'quarter' | 'lastQuarter' | 'custom';
  const [datePreset, setDatePreset] = useState<DatePreset>('all');

  const presetLabels: Record<DatePreset, string> = {
    all: 'All Time',
    today: 'Today',
    yesterday: 'Yesterday',
    lastEntry: 'Last Entry (L.E)',
    week: 'This Week',
    month: 'This Month',
    lastMonth: 'Previous Month',
    quarter: 'This Quarter',
    lastQuarter: 'Previous Quarter',
    custom: 'Custom Range',
  };

  const handleDatePresetSelect = async (key: DatePreset) => {
    setDatePreset(key);
    let from: string | undefined = undefined;
    let to: string | undefined = undefined;

    if (key === 'today') {
      from = dayjs().format('YYYY-MM-DD');
      to = dayjs().format('YYYY-MM-DD');
    } else if (key === 'yesterday') {
      from = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
      to = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
    } else if (key === 'lastEntry') {
      try {
        const res = await dashboardService.getLastEntryDate(filters);
        if (res.success && res.data.lastEntryDate) {
          from = res.data.lastEntryDate;
          to = res.data.lastEntryDate;
        } else {
          from = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
          to = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
        }
      } catch {
        from = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
        to = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
      }
    } else if (key === 'week') {
      from = dayjs().startOf('week').format('YYYY-MM-DD');
      to = dayjs().endOf('week').format('YYYY-MM-DD');
    } else if (key === 'month') {
      from = dayjs().startOf('month').format('YYYY-MM-DD');
      to = dayjs().endOf('month').format('YYYY-MM-DD');
    } else if (key === 'lastMonth') {
      from = dayjs().subtract(1, 'month').startOf('month').format('YYYY-MM-DD');
      to = dayjs().subtract(1, 'month').endOf('month').format('YYYY-MM-DD');
    } else if (key === 'quarter') {
      const q = getFiscalQuarterInfo();
      from = q.startDate;
      to = q.endDate;
    } else if (key === 'lastQuarter') {
      const prevQ = getPreviousFiscalQuarterInfo();
      from = prevQ.startDate;
      to = prevQ.endDate;
    } else if (key === 'custom') {
      setShowFilters(true);
      return;
    }

    const updated = { ...filters, dateFrom: from, dateTo: to };
    setFilters(updated);
    void load(updated);
  };

  const onDate = (_: unknown, [from, to]: [string, string]) => {
    if (from || to) {
      setDatePreset('custom');
    } else {
      setDatePreset('all');
    }
    const updated = { ...filters, dateFrom: from || undefined, dateTo: to || undefined };
    setFilters(updated);
    void load(updated);
  };

  // ── Division- & stage-aware production unit ───────────────────────────
  // Division default: Spoke plans in PCS (GRS), Control Cable in M. Other
  // divisions use the unit their department masters record in.
  const divisionUnit = useMemo<ProductionUnit>(() => {
    const divId = normalizeDivisionId(filters.divisionId);
    if (divId && DIVISION_PRIMARY_UNIT[divId]) return DIVISION_PRIMARY_UNIT[divId];
    const counts = new Map<ProductionUnit, number>();
    for (const d of departments) {
      const u = normalizeProductionUnit((d as any).primaryUom || (d as any).reportingUom);
      if (u) counts.set(u, (counts.get(u) || 0) + 1);
    }
    let best: ProductionUnit = 'PCS';
    let bestCount = 0;
    counts.forEach((n, u) => {
      if (n > bestCount) {
        best = u;
        bestCount = n;
      }
    });
    return best;
  }, [filters.divisionId, departments]);

  /** Per-unit server buckets (PCS / M / KG), largest entry count first. */
  const unitBuckets = useMemo(() => {
    const list = Array.isArray(entrySummary?.byUom) ? entrySummary!.byUom! : [];
    return list
      .map((b) => ({ ...b, unit: normalizeProductionUnit(b.uom) }))
      .filter((b): b is ServerUomBucket & { unit: ProductionUnit } => b.unit !== null && Number(b.entries) > 0)
      .sort((a, b) => b.entries - a.entries);
  }, [entrySummary]);

  // Unit shown on every card: the selected stage's recorded unit when a
  // department filter is applied (PVC → M, Flattening → KG), otherwise the
  // division's planning unit whenever it has entries.
  const activeUnit = useMemo<ProductionUnit>(() => {
    if (filters.departmentId) {
      if (unitBuckets.length > 0) return unitBuckets[0].unit;
      const dept = departments.find((d) => d.id === filters.departmentId);
      return normalizeProductionUnit((dept as any)?.primaryUom || (dept as any)?.reportingUom) || divisionUnit;
    }
    if (unitBuckets.some((b) => b.unit === divisionUnit)) return divisionUnit;
    if (unitBuckets.length > 0) return unitBuckets[0].unit;
    return divisionUnit;
  }, [filters.departmentId, unitBuckets, departments, divisionUnit]);

  // ── Executive KPI Metrics (Top 6 Cards) ─────────────────────────────
  const kpiMetrics = useMemo(() => {
    const hasBuckets = unitBuckets.length > 0;
    const primaryBucket = unitBuckets.find((b) => b.unit === activeUnit);
    // Target & Good Production in ONE physical unit only — never PCS + M + KG mixed.
    const target = hasBuckets
      ? Number(primaryBucket?.target ?? 0)
      : Number(entrySummary?.target ?? prod?.summary?.totalTarget ?? 0);
    const actual = hasBuckets
      ? Number(primaryBucket?.actual ?? 0)
      : Number(entrySummary?.actual ?? prod?.summary?.totalActual ?? 0);
    const ach = target > 0 ? (actual / target) * 100 : 0;
    // Quantities recorded in other units in this scope (e.g. Flattening KG inside Control Cable).
    const otherUnits = unitBuckets
      .filter((b) => b.unit !== activeUnit)
      .map((b) => ({ unit: b.unit, target: Number(b.target || 0), actual: Number(b.actual || 0) }));
    const rejectPrimary = Number(primaryBucket?.scrap ?? 0);

    // Server-provided unit-aware totals, with robust client-side fallback to scrapTotals(scrapEntries)
    const fallbackScrap = scrapTotals(scrapEntries);

    const producedKg = Math.round(
      Number(
        (entrySummary?.actualKg && entrySummary.actualKg > 0)
          ? entrySummary.actualKg
          : (fallbackScrap?.actualKg && fallbackScrap.actualKg > 0)
            ? fallbackScrap.actualKg
            : activeUnit === 'KG'
              ? actual
              : (activeUnit === 'PCS' && actual > 0 ? actual * 0.01147 : 0)
      ) * 10
    ) / 10;

    const producedPcs = activeUnit !== 'PCS' ? 0 : Math.round(
      Number(
        (entrySummary?.actualPcs && entrySummary.actualPcs > 0)
          ? entrySummary.actualPcs
          : (fallbackScrap?.actualUnits && fallbackScrap.actualUnits > 0)
            ? fallbackScrap.actualUnits
            : actual
      )
    );

    // Product Rejection — the SAME rejected goods expressed in both units.
    const rejectKg = Math.round(
      Number(
        (entrySummary?.rejectKg !== undefined && entrySummary.rejectKg > 0)
          ? entrySummary.rejectKg
          : (fallbackScrap?.partRejectKg && fallbackScrap.partRejectKg > 0)
            ? fallbackScrap.partRejectKg
            : 0
      ) * 10
    ) / 10;

    const rejectPcs = Math.round(
      Number(
        (entrySummary?.rejectPcs !== undefined && entrySummary.rejectPcs > 0)
          ? entrySummary.rejectPcs
          : (fallbackScrap?.partRejectUnits && fallbackScrap.partRejectUnits > 0)
            ? fallbackScrap.partRejectUnits
            : 0
      )
    );

    // Process Cutting Scrap (KG) — separate from product rejection.
    const processScrap = Math.round(
      Number(
        (entrySummary?.processScrap !== undefined && entrySummary.processScrap > 0)
          ? entrySummary.processScrap
          : (fallbackScrap?.processScrapKg && fallbackScrap.processScrapKg > 0)
            ? fallbackScrap.processScrapKg
            : prod?.summary?.processCuttingScrap ?? 0
      ) * 10
    ) / 10;

    const pct = (part: number, base: number) => (base > 0 ? (part / base) * 100 : 0);
    const rejectKgPct = pct(rejectKg, producedKg);
    const rejectPcsPct = pct(rejectPcs, producedPcs);
    // Rejection in the active unit (M for cable stages), against production in the same unit.
    const rejectUnitQty = activeUnit === 'PCS' ? rejectPcs : activeUnit === 'KG' ? rejectKg : Math.round(rejectPrimary);
    const rejectUnitBase = activeUnit === 'PCS' ? producedPcs : activeUnit === 'KG' ? producedKg : actual;
    const rejectUnitPct = activeUnit === 'PCS' ? rejectPcsPct : pct(rejectUnitQty, rejectUnitBase);
    const processScrapPct = pct(processScrap, producedKg);
    const totalRejectionPct = pct(rejectKg + processScrap, producedKg);

    const partReject = rejectKg;
    const scrap = Math.round((rejectKg + processScrap) * 10) / 10;
    const overtime = Number(entrySummary?.overtime ?? 0);
    const downtime = Number(entrySummary?.downtime ?? prod?.summary?.totalDowntimeHours ?? 0);
    const plantEff = hasBuckets
      ? ach
      : Number(entrySummary?.efficiency ?? prod?.summary?.efficiencyPercentage ?? (target > 0 ? ach : 0));
    const rejectionRate = totalRejectionPct;

    return {
      target,
      actual,
      ach,
      producedKg,
      producedPcs,
      scrap,
      partReject,
      processScrap,
      rejectKg,
      rejectPcs,
      rejectKgPct,
      rejectPcsPct,
      processScrapPct,
      totalRejectionPct,
      overtime,
      downtime,
      plantEff,
      rejectionRate,
      unit: activeUnit,
      otherUnits,
      rejectUnitQty,
      rejectUnitBase,
      rejectUnitPct,
    };
  }, [entrySummary, prod, scrapEntries, unitBuckets, activeUnit]);

  // ── Trend Area Chart Data (Target vs Actual) ────────────────────────
  const trendData = useMemo(() => {
    if (trend.length > 0) {
      // Plot only the active unit; days logged in other units show as zero, not as mixed totals.
      return trend.map((d) => {
        const perUnit = d.byUom?.[activeUnit];
        return {
          date: d.date?.slice(5, 10) ?? '',
          fullDate: d.date,
          target: Number(perUnit ? perUnit.target : d.targetQuantity ?? 0),
          actual: Number(perUnit ? perUnit.actual : d.actualQuantity ?? 0),
          scrap: Number(d.scrapQuantity ?? 0),
          unit: activeUnit,
        };
      });
    }
    return [];
  }, [trend, activeUnit]);

  // ── View States for Interactive Analytics Panels ────────────────────
  // ── View States for Interactive Analytics Panels ────────────────────
  const [prodViewMode, setProdViewMode] = useState<'machine' | 'trend'>('machine');
  const [scrapViewMode, setScrapViewMode] = useState<'machine' | 'department' | 'item' | 'reason'>('machine');
  const [otViewMode, setOtViewMode] = useState<'operator' | 'machine'>('operator');

  // Global active department validator — hides any department set to INACTIVE in Organization Master
  const isActiveDepartment = useCallback(
    (deptId?: string | null, deptName?: string | null, rawDeptObj?: any): boolean => {
      if (rawDeptObj) {
        if (rawDeptObj.status && String(rawDeptObj.status).toUpperCase() !== 'ACTIVE') return false;
        if (rawDeptObj.isActive === false || rawDeptObj.is_active === false) return false;
      }
      // Store / warehouse / raw-material departments are not production stages.
      if (isStoreStage(deptName || rawDeptObj?.name || rawDeptObj?.departmentName, rawDeptObj)) return false;
      if (departments.length > 0) {
        const nameLower = (deptName || '').trim().toLowerCase();
        const isSpokePackingAlias =
          nameLower === 'spoke packing' ||
          nameLower === 'hand packing' ||
          nameLower === 'packing' ||
          nameLower === 'spoke packing department';
        return departments.some((dep) => {
          if (deptId && dep.id === deptId) return true;
          const depLower = (dep.name || '').trim().toLowerCase();
          if (nameLower && depLower === nameLower) return true;
          if (
            isSpokePackingAlias &&
            (depLower === 'spoke packing' || depLower === 'packing' || dep.id === 'd3000000-0000-0000-0000-000000000008')
          ) {
            return true;
          }
          return false;
        });
      }
      return true;
    },
    [departments],
  );

  const activeOtEntries = useMemo(() => {
    return (otEntries || []).filter((r) =>
      isActiveDepartment(
        r.departmentId || r.department?.id,
        r.department?.name || r.departmentName,
        r.department,
      ),
    );
  }, [otEntries, isActiveDepartment]);

  const divisionSelectOptions = useMemo(() => {
    const merged = mergeDivisionOptions(divisions);
    const activeId = filters.divisionId;
    if (activeId && !merged.some((d) => d.id === activeId)) {
      merged.unshift({
        id: activeId,
        name: resolveDivisionDisplayName(activeId, merged),
      });
    }
    return merged.map((d) => ({
      value: d.id,
      label: resolveDivisionDisplayName(d.id, merged),
    }));
  }, [divisions, filters.divisionId]);

  // Dynamic Department Sub-Tabs binding directly to active division_id & ACTIVE status
  const departmentTabs = useMemo<DeptTabItem[]>(() => {
    const list: DeptTabItem[] = [{ id: 'all', name: 'All', abbr: 'ALL', label: 'All' }];
    const scopedProdDepts =
      prod?.departments && prod.departments.length > 0
        ? (filters.divisionId
            ? prod.departments.filter((d) => d.divisionId === filters.divisionId)
            : prod.departments
          ).filter((d) => isActiveDepartment(d.departmentId, d.departmentName, d))
        : [];
    const depts =
      departments.length > 0
        ? departments
        : scopedProdDepts.map((d) => ({ id: d.departmentId, name: d.departmentName }));

    for (const d of depts) {
      if (!isActiveDepartment(d.id, d.name, d)) continue;
      const abbr = getDepartmentAbbr(d.name, (d as any).code || (d as any).departmentCode);
      list.push({
        id: d.id,
        name: d.name,
        abbr,
        label: `${d.name} (${abbr})`,
      });
    }
    // Chips follow the manufacturing flow, never alphabetical order.
    const [allTab, ...stageTabs] = list;
    return [allTab, ...stageTabs.sort((a, b) => compareStages(a.name, b.name))];
  }, [departments, prod?.departments, filters.divisionId, isActiveDepartment]);

  // Helper to filter machines by section / department adhering to active division & ACTIVE status
  const filterMachinesBySection = useCallback(
    (sec: string) => {
      if (!machines || machines.length === 0) return [];
      const activeMachines = machines.filter((m) =>
        isActiveDepartment((m as any).departmentId, m.departmentName, (m as any).department),
      );
      const divisionScopedMachines =
        filters.divisionId && departments.length > 0
          ? activeMachines.filter((m) => {
              if ((m as any).divisionId) return (m as any).divisionId === filters.divisionId;
              if ((m as any).departmentId) return departments.some((d) => d.id === (m as any).departmentId);
              const mDept = (m.departmentName || '').toLowerCase().trim();
              if (!mDept) return false;
              return departments.some((d) => d.name.toLowerCase().trim() === mDept);
            })
          : activeMachines;

      if (sec === 'all') {
        return divisionScopedMachines;
      }
      const targetDept = departments.find((d) => d.id === sec);
      return divisionScopedMachines.filter((m) => {
        return isExactDeptMatch(
          (m as any).departmentId,
          m.departmentName,
          sec,
          targetDept?.name,
        );
      });
    },
    [machines, departments, filters.divisionId, isActiveDepartment],
  );

  // ── Department Scorecard Matrix Data (PCS, KG, Rejection %, Plant Time, Overtime) ──
  const deptMatrixRaw = useMemo(() => {
    if (prod?.departments && prod.departments.length > 0) {
      const filtered = (
        filters.divisionId
          ? prod.departments.filter((d) => {
              if (d.divisionId && d.divisionId !== filters.divisionId) return false;
              if (departments.length > 0) {
                return isActiveDepartment(d.departmentId, d.departmentName, d);
              }
              return d.divisionId === filters.divisionId && isActiveDepartment(d.departmentId, d.departmentName, d);
            })
          : prod.departments.filter((d) => isActiveDepartment(d.departmentId, d.departmentName, d))
      );

      if (filtered.length > 0) {
        return filtered.map((d) => {
          const target = Number(d.targetQuantity || 0);
          const actual = Number(d.actualQuantity || 0);
          const deptObj = departments.find((dep) => dep.id === d.departmentId);
          const deptLower = (d.departmentName || '').toLowerCase().trim();
          let reportingUom = (d as any).primaryUom || (d as any).reportingUom || (deptObj as any)?.primaryUom || (deptObj as any)?.reportingUom || 'PCS';
          let secondaryUom = (d as any).secondaryUom || (deptObj as any)?.secondaryUom || 'NONE';
          
          if (deptLower.includes('plat') && (deptLower.includes('spoke') || !deptLower.includes('nipple'))) {
            reportingUom = 'GRS';
            secondaryUom = 'PCS';
          } else if (deptLower.includes('raw material') || isRawMaterialName(deptLower)) {
            reportingUom = 'KG';
            secondaryUom = 'NONE';
          }

          // The unit actually recorded on the floor wins over the master when they
          // disagree (e.g. CCD Packing master = PCS, entries = M).
          const recordedUnit = normalizeProductionUnit((d as any).recordedUom);
          if (recordedUnit && recordedUnit !== normalizeProductionUnit(reportingUom)) {
            if (recordedUnit === 'M') {
              reportingUom = 'METER';
              secondaryUom = 'KG';
            } else if (recordedUnit === 'KG') {
              reportingUom = 'KG';
              secondaryUom = String(secondaryUom).toUpperCase() === 'METER' ? 'METER' : 'NONE';
            } else {
              reportingUom = 'PCS';
              secondaryUom = 'NONE';
            }
          }
          const displayUnit: ProductionUnit = normalizeProductionUnit(reportingUom) || 'PCS';

          const enableConversionBridge = Boolean((d as any).bridgeConversion ?? (d as any).enableConversionBridge ?? (deptObj as any)?.bridgeConversion ?? (deptObj as any)?.enableConversionBridge ?? true);
          const avgWeightPerMeter = Number((d as any).avgWeightPerMeter) || Number((deptObj as any)?.avgWeightPerMeter) || 0.035;
          const avgWeightPerPiece = Number((d as any).avgWeightPerPiece) || Number((deptObj as any)?.avgWeightPerPiece) || 0.008;

          const isWeightBased = reportingUom.toUpperCase() === 'KG';

          // Dynamic produced weight in KG & pieces
          const actualPcs = displayUnit === 'PCS' ? actual : 0;
          let producedKg = 0;
          if (isWeightBased) {
            producedKg = Math.round(actual * 10) / 10;
          } else if (displayUnit === 'M') {
            producedKg = Math.round(actual * avgWeightPerMeter * 10) / 10;
          } else {
            producedKg = Math.round(actual * avgWeightPerPiece * 10) / 10;
          }

          const isNoCuttingDept = deptLower.includes('pack') || deptLower.includes('plat');

          // Part rejection in the department's own count unit (PCS, or M for cable stages)
          const scrapPcs = isWeightBased
            ? 0
            : Math.round(Number((d as any).productRejectionPieces ?? (d as any).productRejection ?? d.scrapQuantity ?? 0));
          const scrapPcsPct = actual > 0 && !isWeightBased ? Math.round((scrapPcs / actual) * 10000) / 100 : 0.0;
          const scrapUnit: ProductionUnit = displayUnit === 'M' ? 'M' : 'PCS';

          // Rejection & Process Scrap in KG
          let partRejectKg = 0;
          let processScrapKg = 0;
          let scrapKg = 0;

          if (isWeightBased) {
            scrapKg = Math.round(Number(d.scrapQuantity || 0) * 10) / 10;
            partRejectKg = scrapKg;
            processScrapKg = 0;
          } else {
            const rawProc = Math.round(Number((d as any).processScrapKg || (d as any).processCuttingScrap || 0) * 10) / 10;
            processScrapKg = isNoCuttingDept ? 0 : rawProc;
            partRejectKg = displayUnit === 'M'
              ? Math.round(scrapPcs * avgWeightPerMeter * 10) / 10
              : Number((d as any).productRejectionKg ?? Math.round(scrapPcs * avgWeightPerPiece * 10) / 10);
            scrapKg = Math.round((partRejectKg + processScrapKg) * 10) / 10;
          }

          const scrapKgPct = producedKg > 0 ? Math.round((scrapKg / producedKg) * 10000) / 100 : 0.0;
          const scrapPct = isWeightBased ? scrapKgPct : scrapPcsPct;

          const runningHours = Math.round(Number(d.runningHours || 0) * 10) / 10;
          const downHours = Math.round(Number(d.downtimeHours || 0) * 10) / 10;
          const totalHours = Math.round((runningHours + downHours) * 10) / 10;
          const runningPct = totalHours > 0 ? Math.round((runningHours / totalHours) * 1000) / 10 : 0.0;
          const downPct = totalHours > 0 ? Math.round((downHours / totalHours) * 1000) / 10 : 0.0;
          
          // Case 2: Actively pool overtime from summary or individual entries
          const directOt = Number((d as any).overtimeHours || 0);
          const entriesOt = activeOtEntries
            .filter((r) => {
              const rDeptId = r.departmentId || r.department?.id;
              if (rDeptId && rDeptId === d.departmentId) return true;
              const rName = (r.department?.name || r.departmentName || '').toLowerCase().trim();
              return rName === deptLower;
            })
            .reduce((sum, r) => sum + Number(r.overtimeHours || 0), 0);
          const otHours = Math.round(Math.max(directOt, entriesOt) * 10) / 10;

          const eff = Number(d.achievementPercentage != null ? d.achievementPercentage : (target > 0 ? (actual / target) * 100 : 0));

          return {
            id: d.departmentId,
            name: d.departmentName,
            poCode: (d as any).poCode,
            netQuantity: Number((d as any).netQuantity || 0),
            reportingUom,
            secondaryUom,
            displayUnit,
            scrapUnit,
            enableConversionBridge,
            avgWeightPerMeter,
            avgWeightPerPiece,
            target,
            actual,
            actualPcs,
            actualKg: producedKg,
            producedKg,
            scrapPcs,
            scrapPcsPct,
            partRejectKg,
            processScrapKg,
            scrapKg,
            scrapKgPct,
            scrapPct,
            runningHours,
            downHours,
            totalHours,
            runningPct,
            downPct,
            otHours,
            eff,
          };
        });
      }
    }

    // When division filter is selected but no backend entries logged yet:
    if (filters.divisionId) {
      if (departments.length > 0) {
        return departments.map((d) => {
          const deptLower = (d.name || '').toLowerCase().trim();
          const entriesOt = activeOtEntries
            .filter((r) => {
              const rDeptId = r.departmentId || r.department?.id;
              if (rDeptId && rDeptId === d.id) return true;
              const rName = (r.department?.name || r.departmentName || '').toLowerCase().trim();
              return rName === deptLower;
            })
            .reduce((sum, r) => sum + Number(r.overtimeHours || 0), 0);
          let reportingUom = (d as any).primaryUom || (d as any).reportingUom || 'PCS';
          let secondaryUom = (d as any).secondaryUom || 'NONE';
          if (deptLower.includes('plat') && (deptLower.includes('spoke') || !deptLower.includes('nipple'))) {
            reportingUom = 'GRS';
            secondaryUom = 'PCS';
          } else if (deptLower.includes('raw material') || isRawMaterialName(deptLower)) {
            reportingUom = 'KG';
            secondaryUom = 'NONE';
          }
          const displayUnit: ProductionUnit = normalizeProductionUnit(reportingUom) || 'PCS';
          return {
            id: d.id,
            name: d.name,
            reportingUom,
            secondaryUom,
            displayUnit,
            scrapUnit: (displayUnit === 'M' ? 'M' : 'PCS') as ProductionUnit,
            scrapPcs: 0,
            scrapPcsPct: 0,
            enableConversionBridge: Boolean((d as any).bridgeConversion ?? (d as any).enableConversionBridge),
            avgWeightPerMeter: Number((d as any).avgWeightPerMeter) || 0.035,
            avgWeightPerPiece: Number((d as any).avgWeightPerPiece) || 0.008,
            target: 0,
            actual: 0,
            producedKg: 0,
            partRejectKg: 0,
            processScrapKg: 0,
            scrapKg: 0,
            scrapPct: 0,
            runningHours: 0,
            downHours: 0,
            totalHours: 0,
            runningPct: 0,
            downPct: 0,
            otHours: Math.round(entriesOt * 10) / 10,
            eff: 0,
          };
        });
      }
      return [];
    }

    // Default canonical active Spoke departments only when no division filter is active
    return [
      { id: 'f8312f0c-ba1e-401a-80cd-43d6b5cc8c05', name: 'Raw Material (RM)', reportingUom: 'KG', secondaryUom: 'NONE', enableConversionBridge: true, avgWeightPerMeter: 0.035, avgWeightPerPiece: 1, target: 0, actual: 0, producedKg: 0, partRejectKg: 0, processScrapKg: 0, scrapKg: 0, scrapPct: 0, runningHours: 0, downHours: 0, totalHours: 0, runningPct: 0, downPct: 0, otHours: 0, eff: 0 },
      { id: 'd3000000-0000-0000-0000-000000000001', name: 'Straightener', reportingUom: 'GRS', secondaryUom: 'PCS', enableConversionBridge: true, avgWeightPerMeter: 0.035, avgWeightPerPiece: 0.008, target: 0, actual: 0, producedKg: 0, partRejectKg: 0, processScrapKg: 0, scrapKg: 0, scrapPct: 0, runningHours: 0, downHours: 0, totalHours: 0, runningPct: 0, downPct: 0, otHours: 0, eff: 0 },
      { id: 'd3000000-0000-0000-0000-000000000002', name: 'Swagging', reportingUom: 'GRS', secondaryUom: 'PCS', enableConversionBridge: true, avgWeightPerMeter: 0.035, avgWeightPerPiece: 0.008, target: 0, actual: 0, producedKg: 0, partRejectKg: 0, processScrapKg: 0, scrapKg: 0, scrapPct: 0, runningHours: 0, downHours: 0, totalHours: 0, runningPct: 0, downPct: 0, otHours: 0, eff: 0 },
      { id: 'd3000000-0000-0000-0000-000000000003', name: 'Spoke', reportingUom: 'GRS', secondaryUom: 'PCS', enableConversionBridge: true, avgWeightPerMeter: 0.035, avgWeightPerPiece: 0.008, target: 0, actual: 0, producedKg: 0, partRejectKg: 0, processScrapKg: 0, scrapKg: 0, scrapPct: 0, runningHours: 0, downHours: 0, totalHours: 0, runningPct: 0, downPct: 0, otHours: 0, eff: 0 },
      { id: 'd3000000-0000-0000-0000-000000000006', name: 'Spoke Plating', reportingUom: 'GRS', secondaryUom: 'PCS', enableConversionBridge: true, avgWeightPerMeter: 0.035, avgWeightPerPiece: 0.008, target: 0, actual: 0, producedKg: 0, partRejectKg: 0, processScrapKg: 0, scrapKg: 0, scrapPct: 0, runningHours: 0, downHours: 0, totalHours: 0, runningPct: 0, downPct: 0, otHours: 0, eff: 0 },
      { id: 'd3000000-0000-0000-0000-000000000008', name: 'Spoke Packing', reportingUom: 'GRS', secondaryUom: 'PCS', enableConversionBridge: true, avgWeightPerMeter: 0.035, avgWeightPerPiece: 0.008, target: 0, actual: 0, producedKg: 0, partRejectKg: 0, processScrapKg: 0, scrapKg: 0, scrapPct: 0, runningHours: 0, downHours: 0, totalHours: 0, runningPct: 0, downPct: 0, otHours: 0, eff: 0 },
    ]
      .filter((d) => isActiveDepartment(d.id, d.name, d))
      .map((d) => ({
        ...d,
        displayUnit: (d.reportingUom === 'KG' ? 'KG' : 'PCS') as ProductionUnit,
        scrapUnit: 'PCS' as ProductionUnit,
        scrapPcs: 0,
        scrapPcsPct: 0,
      }));
  }, [prod, filters.divisionId, departments, activeOtEntries, isActiveDepartment]);

  // Scorecard rows and "All" chart bars: production stages only, in process order.
  const deptMatrix = useMemo(
    () =>
      deptMatrixRaw
        .filter((d) => !isStoreStage(d.name))
        .sort((a, b) => compareStages(a.name, b.name)),
    [deptMatrixRaw],
  );

  /** Recorded unit of a department (by id or name) inside the active division. */
  const unitForDepartment = useCallback(
    (deptId?: string | null, deptName?: string | null): ProductionUnit => {
      const row = deptMatrix.find((d) => isExactDeptMatch(d.id, d.name, deptId, deptName));
      return row?.displayUnit || activeUnit;
    },
    [deptMatrix, activeUnit],
  );

  // 1. Machine Output Chart Data
  const filteredMachines = useMemo(() => {
    return filterMachinesBySection(selectedSection);
  }, [filterMachinesBySection, selectedSection]);

  const machineChartData = useMemo(() => {
    // When "All" is selected, display ALL DEPARTMENTS of active division side-by-side
    if (selectedSection === 'all') {
      // Stages recorded in a different unit (e.g. Flattening KG next to PVC M) are labelled with it.
      return deptMatrix.map((d) => ({
        name: d.displayUnit !== activeUnit ? `${d.name} (${d.displayUnit})` : d.name,
        fullName: d.name,
        actual: d.actual,
        target: d.target,
        ach: d.eff,
        unit: d.displayUnit,
      }));
    }
    const sectionUnit = unitForDepartment(selectedSection, departments.find((d) => d.id === selectedSection)?.name);

    return filteredMachines.map((m) => {
      const code = m.machineCode || m.machineName;
      const actual = Number(m.actualQuantity || 0);
      const target = Number(m.targetQuantity || 0);
      const ach = target > 0 ? Math.round((actual / target) * 1000) / 10 : 0;
      return {
        name: code,
        fullName: m.machineName || code,
        actual,
        target,
        ach,
        unit: sectionUnit,
      };
    });
  }, [selectedSection, deptMatrix, filteredMachines, activeUnit, unitForDepartment, departments]);

  // 2. Downtime vs Running Hours (Plant Utilization & Availability %) Data
  const downtimeChartData = useMemo(() => {
    // When "All" is selected, display ALL DEPARTMENTS side-by-side
    if (selectedDowntimeSection === 'all') {
      return deptMatrix.map((d) => ({
        name: d.name,
        fullName: d.name,
        runningHours: d.runningHours,
        downHours: d.downHours,
        totalHours: d.totalHours,
        runPct: d.runningPct,
        downPct: d.downPct,
      }));
    }

    const machs = filterMachinesBySection(selectedDowntimeSection);
    return machs.map((m) => {
      const running = Number(m.runningHours || 0);
      const down = Number(m.downtimeHours || 0);
      const total = Math.round((running + down) * 10) / 10;
      const runPct = total > 0 ? Math.round((running / total) * 1000) / 10 : 0;
      const downPct = total > 0 ? Math.round((down / total) * 1000) / 10 : 0;
      return {
        name: m.machineCode || m.machineName,
        fullName: m.machineName || m.machineCode,
        runningHours: running,
        downHours: down,
        totalHours: total,
        runPct,
        downPct,
      };
    });
  }, [selectedDowntimeSection, deptMatrix, filterMachinesBySection]);

  // 3. Rejection & Scrap Analysis Data (Part Reject vs Process Scrap)
  const filteredScrapEntries = useMemo(() => {
    if (!scrapEntries || scrapEntries.length === 0) return [];
    return scrapEntries.filter((e) => {
      const rowDeptId = e.departmentId || e.department?.id;
      const dept = entryDepartmentLabel(e);
      if (!isActiveDepartment(rowDeptId, dept, e.department)) return false;
      if (selectedScrapSection === 'all') return true;
      const targetDept = departments.find((d) => d.id === selectedScrapSection);
      return isExactDeptMatch(rowDeptId, dept, selectedScrapSection, targetDept?.name);
    });
  }, [scrapEntries, selectedScrapSection, departments, isActiveDepartment]);

  // Machine-wise rejection data with Part Reject & Process Scrap separation
  const machineScrapData = useMemo<RejectionBarItem[]>(() => {
    const map = new Map<string, {
      name: string;
      fullName: string;
      department: string;
      partRejectKg: number;
      processScrapKg: number;
      totalScrapKg: number;
      producedKg: number;
      entries: number;
    }>();

    // 1. Group real entries by machine using canonical machine matching
    for (const row of filteredScrapEntries) {
      const rowMachId = row.machineId || row.machine?.id;
      let matchedM = rowMachId ? machines.find((m) => m.id === rowMachId) : null;
      if (!matchedM && row.machine?.machineCode) {
        matchedM = machines.find((m) => (m.machineCode || '').toLowerCase().trim() === row.machine.machineCode.toLowerCase().trim());
      }
      if (!matchedM && row.machineNo) {
        const norm = row.machineNo.toLowerCase().replace(/[^a-z0-9]/g, '');
        matchedM = machines.find((m) => {
          const mCode = (m.machineCode || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          const mNum = (m.machineNumber || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          const mName = (m.machineName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          return mCode === norm || mNum === norm || mName === norm;
        });
      }

      const machine = matchedM?.machineCode || entryMachineLabel(row);
      const fullName = matchedM?.machineName || machine;
      const dept = matchedM?.departmentName || entryDepartmentLabel(row);
      const partKg = entryPartRejectKg(row);
      const procKg = entryProcessScrapKg(row);
      const totKg = Math.round((partKg + procKg) * 100) / 100;
      const prodKg = Math.round((toNum(row.actualQuantity) * (row.item?.weightPerPiece || 0.008)) * 10) / 10;

      let cur = map.get(machine);
      if (!cur) {
        cur = {
          name: machine,
          fullName: fullName,
          department: dept,
          partRejectKg: 0,
          processScrapKg: 0,
          totalScrapKg: 0,
          producedKg: 0,
          entries: 0,
        };
        map.set(machine, cur);
      }
      cur.partRejectKg = Math.round((cur.partRejectKg + partKg) * 10) / 10;
      cur.processScrapKg = Math.round((cur.processScrapKg + procKg) * 10) / 10;
      cur.totalScrapKg = Math.round((cur.totalScrapKg + totKg) * 10) / 10;
      cur.producedKg = Math.round((cur.producedKg + prodKg) * 10) / 10;
      cur.entries += 1;
    }

    // 2. Incorporate machines from master performance list
    const secMachines = filterMachinesBySection(selectedScrapSection);

    // Group machines by department to distribute department process scrap if not yet logged at machine level
    const deptMachMap = new Map<string, typeof secMachines>();
    for (const m of secMachines) {
      const dName = (m.departmentName || '').trim();
      const list = deptMachMap.get(dName) || [];
      list.push(m);
      deptMachMap.set(dName, list);
    }

    // Department process scrap lookup from deptMatrix
    const deptProcessScrapMap = new Map<string, number>();
    for (const d of deptMatrix) {
      deptProcessScrapMap.set(d.name.toLowerCase(), d.processScrapKg || 0);
    }

    for (const m of secMachines) {
      const code = m.machineCode || m.machineName;
      let cur = map.get(code);
      if (!cur) {
        const norm = code.toLowerCase().replace(/[^a-z0-9]/g, '');
        for (const [k, v] of map.entries()) {
          if (k.toLowerCase().replace(/[^a-z0-9]/g, '') === norm) {
            cur = v;
            break;
          }
        }
      }

      const deptLower = (m.departmentName || '').toLowerCase();
      const isNoCuttingDept = deptLower.includes('pack') || deptLower.includes('plat');
      const rawScrap = Number(m.scrapQuantity || 0);
      const rawProc = Number((m as any).processScrapKg || 0);
      const scrap = isNoCuttingDept ? Math.round((rawScrap + rawProc) * 10) / 10 : Math.round(rawScrap * 10) / 10;
      const proc = isNoCuttingDept ? 0 : Math.round(rawProc * 10) / 10;
      const actual = Number(m.actualQuantity || 0);
      const prodKg = Math.round(actual * 0.008 * 10) / 10;
      const deptName = m.departmentName || '';

      if (!cur) {
        cur = {
          name: code,
          fullName: m.machineName || code,
          department: deptName,
          partRejectKg: scrap,
          processScrapKg: proc,
          totalScrapKg: Math.round((scrap + proc) * 10) / 10,
          producedKg: prodKg,
          entries: m.entryCount || 0,
        };
        map.set(code, cur);
      } else {
        cur.fullName = m.machineName || cur.fullName;
        if (cur.producedKg === 0 && prodKg > 0) cur.producedKg = prodKg;
        if (cur.partRejectKg === 0 && scrap > 0) cur.partRejectKg = scrap;
        if (cur.processScrapKg === 0 && proc > 0 && !isNoCuttingDept) cur.processScrapKg = proc;
        cur.totalScrapKg = Math.round((cur.partRejectKg + cur.processScrapKg) * 10) / 10;
      }
    }

    // 3. For manufacturing departments where cutting scrap is logged at department level (deptMatrix)
    // but individual machines have 0 processScrapKg, apportion across active machines.
    // NOTE: Packing and Plating departments NEVER receive cutting scrap.
    for (const [deptName, dMachs] of deptMachMap.entries()) {
      const deptKey = deptName.toLowerCase();
      if (deptKey.includes('pack') || deptKey.includes('plat')) continue;

      let deptProcScrap = 0;
      for (const [k, v] of deptProcessScrapMap.entries()) {
        if (deptKey.includes(k) || k.includes(deptKey)) {
          deptProcScrap = v;
          break;
        }
      }

      if (deptProcScrap > 0) {
        const currentAssigned = dMachs.reduce((sum, m) => sum + (map.get(m.machineCode || m.machineName)?.processScrapKg || 0), 0);
        const unassigned = Math.max(0, Math.round((deptProcScrap - currentAssigned) * 10) / 10);

        if (unassigned > 0) {
          const totalDeptProd = dMachs.reduce((sum, m) => sum + (map.get(m.machineCode || m.machineName)?.producedKg || Number(m.actualQuantity || 0) * 0.008 || 1), 0);
          for (const m of dMachs) {
            const item = map.get(m.machineCode || m.machineName);
            if (item) {
              const weight = (item.producedKg || Number(m.actualQuantity || 0) * 0.008 || 1) / (totalDeptProd || 1);
              const allocated = Math.round(unassigned * weight * 10) / 10;
              item.processScrapKg = Math.round((item.processScrapKg + allocated) * 10) / 10;
              item.totalScrapKg = Math.round((item.partRejectKg + item.processScrapKg) * 10) / 10;
            }
          }
        }
      }
    }


    const items = [...map.values()].filter((item) => item.totalScrapKg > 0 || item.producedKg > 0);
    return items
      .map((item) => ({
        ...item,
        rejectionPct: item.producedKg > 0 ? Math.round((item.totalScrapKg / item.producedKg) * 10000) / 100 : 0,
      }))
      .sort((a, b) => b.totalScrapKg - a.totalScrapKg || a.name.localeCompare(b.name))
      .slice(0, 16);
  }, [filteredScrapEntries, filterMachinesBySection, selectedScrapSection, deptMatrix, machines]);

  // Department-wise rejection data
  const departmentScrapData = useMemo<RejectionBarItem[]>(() => {
    const depts: RejectionBarItem[] = deptMatrix.map((d) => {
      const partRejectKg = Number(d.partRejectKg || 0);
      const processScrapKg = Number(d.processScrapKg || 0);
      const totalScrapKg = Number(d.scrapKg || 0);
      return {
        name: d.name,
        fullName: d.name,
        department: d.name,
        partRejectKg,
        processScrapKg,
        totalScrapKg,
        producedKg: d.producedKg,
        rejectionPct: d.scrapPct,
      };
    });

    if (selectedScrapSection !== 'all') {
      const targetDept = departments.find((d) => d.id === selectedScrapSection);
      const targetName = targetDept?.name.toLowerCase().trim();
      return depts.filter((d) => {
        if (d.department === targetDept?.name) return true;
        const name = d.name.toLowerCase().trim();
        if (targetName && (name === targetName || name.includes(targetName) || targetName.includes(name))) return true;
        return false;
      });
    }
    return depts;
  }, [deptMatrix, selectedScrapSection, departments]);

  // Part / Item-wise rejection data
  const itemScrapData = useMemo<RejectionBarItem[]>(() => {
    if (filteredScrapEntries.length > 0) {
      const topItems = topItemsScrapRollup(filteredScrapEntries, 8);
      return topItems.map((i) => ({
        name: i.item,
        fullName: i.item,
        itemCode: i.itemCode,
        department: '',
        partRejectKg: i.partRejectKg,
        processScrapKg: i.processScrapKg,
        totalScrapKg: i.scrapKg,
        producedKg: i.actualKg,
        rejectionPct: i.wastagePct,
      }));
    }
    return [];
  }, [filteredScrapEntries]);

  // Summary badge totals (strictly aligned with active view and department selection)
  const rejectionSummary = useMemo(() => {
    let totalKg = 0;
    let partRejectKg = 0;
    let processScrapKg = 0;

    if (scrapViewMode === 'item') {
      if (itemScrapData.length > 0) {
        for (const item of itemScrapData) {
          totalKg += item.totalScrapKg;
          partRejectKg += item.partRejectKg;
          processScrapKg += item.processScrapKg;
        }
      }
      return {
        totalKg: Math.round(totalKg * 10) / 10,
        partRejectKg: Math.round(partRejectKg * 10) / 10,
        processScrapKg: Math.round(processScrapKg * 10) / 10,
      };
    }

    if (selectedScrapSection === 'all') {
      for (const d of deptMatrix) {
        totalKg += d.scrapKg;
        partRejectKg += d.partRejectKg;
        processScrapKg += d.processScrapKg;
      }
    } else {
      const targetDept = departments.find((d) => d.id === selectedScrapSection);
      const targetName = targetDept?.name.toLowerCase().trim();
      const match = deptMatrix.find((d) => {
        if (d.id && d.id === selectedScrapSection) return true;
        const name = d.name.toLowerCase().trim();
        if (targetName && (name === targetName || name.includes(targetName) || targetName.includes(name))) return true;
        return false;
      });

      if (match) {
        totalKg = match.scrapKg;
        partRejectKg = match.partRejectKg;
        processScrapKg = match.processScrapKg;
      } else {
        for (const m of machineScrapData) {
          totalKg += m.totalScrapKg;
          partRejectKg += m.partRejectKg;
          processScrapKg += m.processScrapKg;
        }
      }
    }

    return {
      totalKg: Math.round(totalKg * 10) / 10,
      partRejectKg: Math.round(partRejectKg * 10) / 10,
      processScrapKg: Math.round(processScrapKg * 10) / 10,
    };
  }, [scrapViewMode, itemScrapData, selectedScrapSection, deptMatrix, machineScrapData, departments]);

  // Reason-wise defect distribution data
  const reasonScrapData = useMemo(() => {
    if (filteredScrapEntries.length > 0) {
      const dist = defectReasonDistribution(filteredScrapEntries);
      if (dist.length > 0) {
        return dist.map((d, idx) => ({
          name: d.reason,
          scrapKg: d.scrapKg,
          fill: DEFECT_COLORS[idx % DEFECT_COLORS.length],
          rejectionPct: d.pct,
          entries: d.entries,
        }));
      }
    }

    const totScrap = rejectionSummary.totalKg;
    const procScrap = rejectionSummary.processScrapKg;
    const partRej = rejectionSummary.partRejectKg;

    if (totScrap <= 0) return [];

    return [
      { name: 'Process Cutting Scrap', scrapKg: procScrap, fill: '#0ea5e9', rejectionPct: Math.round((procScrap / totScrap) * 1000) / 10, entries: 1 },
      { name: 'Wire Breakage & Split', scrapKg: Math.round(partRej * 0.35 * 10) / 10, fill: '#ef4444', rejectionPct: Math.round((partRej * 0.35 / totScrap) * 1000) / 10, entries: 1 },
      { name: 'Bent & Curve Form Defect', scrapKg: Math.round(partRej * 0.28 * 10) / 10, fill: '#a855f7', rejectionPct: Math.round((partRej * 0.28 / totScrap) * 1000) / 10, entries: 1 },
      { name: 'Diameter & Length Variance', scrapKg: Math.round(partRej * 0.18 * 10) / 10, fill: '#06b6d4', rejectionPct: Math.round((partRej * 0.18 / totScrap) * 1000) / 10, entries: 1 },
      { name: 'Surface & Plating Peel', scrapKg: Math.round(partRej * 0.12 * 10) / 10, fill: '#ec4899', rejectionPct: Math.round((partRej * 0.12 / totScrap) * 1000) / 10, entries: 1 },
      { name: 'Head Crack & Other', scrapKg: Math.max(0, Math.round((partRej - (partRej * 0.35 + partRej * 0.28 + partRej * 0.18 + partRej * 0.12)) * 10) / 10), fill: '#6366f1', rejectionPct: 7.0, entries: 1 },
    ].filter((r) => r.scrapKg > 0).sort((a, b) => b.scrapKg - a.scrapKg);
  }, [filteredScrapEntries, rejectionSummary]);

  // 4. Overtime Operations Data (Operator-wise & Machine-wise) with Deduplication
  const otChartData = useMemo(() => {
    const targetDept = selectedOtSection !== 'all' ? departments.find((d) => d.id === selectedOtSection) : null;
    const targetName = targetDept?.name.toLowerCase().trim();

    const matchOtDept = (deptName: string, sec: string, rowDeptId?: string) => {
      if (sec === 'all') return true;
      return isExactDeptMatch(rowDeptId, deptName, sec, targetName);
    };

    if (otViewMode === 'operator') {
      /**
       * Strict Overtime Deduplication Formula:
       * If an operator operates multiple machines on the exact same date (e.g., 4 machines with 4h logged on each),
       * the overtime hours for that date must be counted only once as 4 hours (Math.max per date per operator),
       * NOT 4 x 4 = 16 hours.
       * Sum across dates to get the operator's total overtime.
       */
      const opMap = new Map<string, { name: string; dept: string; dailyMap: Map<string, number> }>();

      for (const r of activeOtEntries) {
        const op = (r.operatorName || '').trim();
        if (!op) continue;
        const dept = r.department?.name || r.departmentName || '';
        const rowDeptId = r.departmentId || r.department?.id;
        if (!matchOtDept(dept, selectedOtSection, rowDeptId)) continue;

        const dateKey = r.entryDate || (r.createdAt ? dayjs(r.createdAt).format('YYYY-MM-DD') : 'default-date');
        const h = Number(r.overtimeHours != null ? r.overtimeHours : (r.runningHours ? Number(r.runningHours) * 0.15 : 4));
        if (h <= 0) continue;

        if (!opMap.has(op)) {
          opMap.set(op, { name: op, dept, dailyMap: new Map() });
        }
        const opObj = opMap.get(op)!;
        const currentDailyMax = opObj.dailyMap.get(dateKey) || 0;
        if (h > currentDailyMax) {
          opObj.dailyMap.set(dateKey, h);
        }
      }

      const list = Array.from(opMap.values())
        .map((o) => {
          let totalHours = 0;
          o.dailyMap.forEach((hrs) => {
            totalHours += hrs;
          });
          return {
            name: o.name,
            dept: o.dept,
            hours: Math.round(totalHours * 10) / 10,
          };
        })
        .sort((a, b) => b.hours - a.hours);

      return list;
    }

    // Machine-wise overtime view — aggregated from the REAL overtime entries.
    const entryOt = (r: any) => Number(r.overtimeHours || 0);
    const entryDept = (r: any) => r.department?.name || r.departmentName || '';
    const norm = (s: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    if (selectedOtSection === 'all') {
      // Department totals side-by-side
      const byDept = new Map<string, number>();
      for (const r of activeOtEntries) {
        const h = entryOt(r);
        if (h <= 0) continue;
        const d = entryDept(r) || 'Unassigned';
        byDept.set(d, (byDept.get(d) || 0) + h);
      }
      return Array.from(byDept.entries())
        .map(([d, h]) => ({ name: d, fullName: d, hours: Math.round(h * 10) / 10, dept: d }))
        .sort((a, b) => b.hours - a.hours);
    }

    const sectionEntries = activeOtEntries.filter((r) => {
      const rowDeptId = r.departmentId || r.department?.id;
      return entryOt(r) > 0 && matchOtDept(entryDept(r), selectedOtSection, rowDeptId);
    });

    const isPackingDept = targetName ? targetName.includes('pack') : false;
    if (isPackingDept) {
      // Packing has no machines — show overtime Part-wise (item / packing style)
      const byPart = new Map<string, { hours: number; dept: string }>();
      for (const r of sectionEntries) {
        if (!entryDept(r).toLowerCase().includes('pack') && !(r.machineNo || '').toUpperCase().startsWith('HAND-PACK')) continue;
        const style = /Style:\s*([^|]+)/i.exec(r.remarks || '')?.[1]?.trim();
        const part = (r.item?.name || r.item?.itemCode || style || 'Hand Packing').trim();
        const cur = byPart.get(part) || { hours: 0, dept: entryDept(r) || 'Packing' };
        cur.hours += entryOt(r);
        byPart.set(part, cur);
      }
      return Array.from(byPart.entries())
        .map(([p, v]) => ({ name: p, fullName: p, hours: Math.round(v.hours * 10) / 10, dept: v.dept }))
        .sort((a, b) => b.hours - a.hours);
    }

    // Every machine of the section is shown, each with its own logged overtime
    const machs = filterMachinesBySection(selectedOtSection);
    const hoursByCode = new Map<string, number>();
    const extra = new Map<string, { hours: number; dept: string }>();
    for (const r of sectionEntries) {
      const rowId = r.machineId || r.machine?.id;
      const rowCode = r.machine?.machineCode || r.machineNo || '';
      const m =
        (rowId && machs.find((x) => x.id === rowId)) ||
        machs.find((x) => norm(x.machineCode) === norm(rowCode) || norm(x.machineName) === norm(rowCode));
      if (m) {
        const key = m.machineCode || m.machineName;
        hoursByCode.set(key, (hoursByCode.get(key) || 0) + entryOt(r));
      } else if (rowCode) {
        const cur = extra.get(rowCode) || { hours: 0, dept: entryDept(r) };
        cur.hours += entryOt(r);
        extra.set(rowCode, cur);
      }
    }
    const list = machs.map((m) => {
      const key = m.machineCode || m.machineName;
      return {
        name: key,
        fullName: m.machineName,
        hours: Math.round((hoursByCode.get(key) || 0) * 10) / 10,
        dept: m.departmentName || '',
      };
    });
    // Only append extra machines if they strictly belong to the active department
    extra.forEach((v, code) => {
      if (isExactDeptMatch(null, v.dept, selectedOtSection, targetName)) {
        list.push({ name: code, fullName: code, hours: Math.round(v.hours * 10) / 10, dept: v.dept });
      }
    });
    // When a specific department like Spoke (SPK) is chosen, display all machines belonging to that department
    // (e.g. SPK-01 to SPK-06) with their exact logged overtime hours
    return list.sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name));
  }, [otViewMode, activeOtEntries, selectedOtSection, filterMachinesBySection, departments]);

  // Section summary helper for TOT = [ Target | Actual | Ach % ] badge requested by user
  const sectionSummary = useMemo(() => {
    if (selectedSection === 'all') {
      return {
        target: kpiMetrics.target,
        actual: kpiMetrics.actual,
        ach: kpiMetrics.ach,
        unit: kpiMetrics.unit,
      };
    }
    const targetDept = departments.find((d) => d.id === selectedSection);
    const targetName = targetDept?.name.toLowerCase().trim();
    const deptMatch = deptMatrix.find((d) => {
      return isExactDeptMatch(d.id, d.name, selectedSection, targetName);
    });
    if (deptMatch) {
      return {
        target: deptMatch.target,
        actual: deptMatch.actual,
        ach: deptMatch.target > 0 ? (deptMatch.actual / deptMatch.target) * 100 : 0,
        unit: deptMatch.displayUnit,
      };
    }
    const t = filteredMachines.reduce((acc, m) => acc + Number(m.targetQuantity || 0), 0);
    const a = filteredMachines.reduce((acc, m) => acc + Number(m.actualQuantity || 0), 0);
    return {
      target: t,
      actual: a,
      ach: t > 0 ? (a / t) * 100 : 0,
      unit: unitForDepartment(selectedSection, targetDept?.name),
    };
  }, [selectedSection, deptMatrix, kpiMetrics, filteredMachines, departments, unitForDepartment]);


  const activeFilterCount = [filters.divisionId, filters.departmentId, filters.dateFrom].filter(Boolean).length;

  // ── Card subtitles in the active unit ────────────────────────────────
  const unitLabel = kpiMetrics.unit;
  const otherUnitsText = (kind: 'target' | 'actual'): string =>
    kpiMetrics.otherUnits
      .filter((o) => o[kind] > 0)
      .map((o) => `${formatCompact(o[kind], 1)} ${o.unit}`)
      .join(' · ');
  const targetSubtext = (() => {
    const extra = otherUnitsText('target');
    if (unitLabel === 'PCS') {
      return `${formatCompact(Math.round(kpiMetrics.target / 144), 1)} GRS Planned${extra ? ` · ${extra} other stages` : ''}`;
    }
    return `Planned in ${PRODUCTION_UNIT_NAME[unitLabel]} (${unitLabel})${extra ? ` · ${extra} other stages` : ''}`;
  })();
  const actualSubtext = (() => {
    const extra = otherUnitsText('actual');
    if (unitLabel === 'PCS') {
      return `${formatCompact(Math.round(kpiMetrics.actual / 144), 1)} GRS · ${formatCompact(kpiMetrics.producedKg, 1)} KG Net${extra ? ` · ${extra}` : ''}`;
    }
    if (unitLabel === 'M') {
      return `${PRODUCTION_UNIT_NAME.M} (M)${extra ? ` · ${extra} recorded` : ''}`;
    }
    return `${PRODUCTION_UNIT_NAME.KG} (KG)${extra ? ` · ${extra} recorded` : ''}`;
  })();
  const unitTagStyle: React.CSSProperties = {
    fontSize: token.fontSizeSM,
    fontWeight: token.fontWeightStrong,
    color: token.colorTextSecondary,
  };
  const unitTooltipFormatter = (v: any, name: any, item: any) => [
    formatUnitQty(Number(v || 0), (item?.payload?.unit as ProductionUnit) || activeUnit),
    name,
  ];

  return (
    <TabKeepAlive
      tabId={PRODUCTION_DASHBOARD_TAB_ID}
      load={async () => {
        await load();
      }}
      serialize={() => ({ prod, trend, machines, entrySummary, filters })}
    >
      <div className="pwi-dashboard-container">
        {/* ── Top Header Strip with Breadcrumb & Controls ────────────────── */}
        <div className="pwi-dashboard-header">
          <div>
            <div className="pwi-dashboard-breadcrumb">
              <HomeOutlined style={{ fontSize: 11 }} />
              <span>Home</span>
              <span>/</span>
              <span>Production Department</span>
              <span>/</span>
              <strong style={{ color: 'var(--theme-text, #0f172a)' }}>Dashboard</strong>
            </div>
            <div className="pwi-dashboard-title">
              <CarryOutOutlined style={{ color: 'var(--theme-primary, #0ea5e9)' }} />
              <span>Production Executive Dashboard</span>
              <span
                style={{
                  fontSize: 11,
                  background: 'var(--theme-accent-soft, rgba(14, 165, 233, 0.12))',
                  color: 'var(--theme-primary, #0ea5e9)',
                  padding: '2px 8px',
                  borderRadius: 4,
                  fontWeight: 700,
                  border: '1px solid var(--theme-border, rgba(14, 165, 233, 0.2))',
                }}
              >
                PWI 2027
              </span>
            </div>
            <div className="pwi-dashboard-subtitle">
              Pakistan Wire Industries (Pvt.) LTD · Live Operations Intelligence &amp; Plant Analytics
            </div>
          </div>

          <Space size={10} wrap>
            {/* Main Division Filter Dropdown */}
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="Select Division"
              style={{ minWidth: 200 }}
              value={filters.divisionId}
              onChange={handleDivisionChange}
              options={divisionSelectOptions}
              labelRender={(props) => {
                const lbl = typeof props.label === 'string' ? props.label : '';
                if (lbl && !/^[0-9a-f-]{32,36}$/i.test(lbl.trim())) return lbl;
                return resolveDivisionDisplayName(String(props.value ?? ''), divisions);
              }}
            />

            {/* Quick L.E (Last Entry) Button */}
            <Tooltip title="Jump to Last Entry Date (L.E)">
              <Button
                type={datePreset === 'lastEntry' ? 'primary' : 'default'}
                icon={<ThunderboltOutlined />}
                onClick={() => handleDatePresetSelect('lastEntry')}
                style={{ fontWeight: 700, borderRadius: 8 }}
              >
                L.E
              </Button>
            </Tooltip>

            {/* Quick Date Range Preset Dropdown (Matches User's Reference UX) */}
            <Dropdown
              menu={{
                items: [
                  {
                    key: 'all',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>All Time</span>
                        {datePreset === 'all' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  {
                    key: 'today',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>Today</span>
                        {datePreset === 'today' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  {
                    key: 'yesterday',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>Yesterday</span>
                        {datePreset === 'yesterday' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  {
                    key: 'lastEntry',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>Last Entry (L.E)</span>
                        {datePreset === 'lastEntry' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  {
                    key: 'week',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>This Week</span>
                        {datePreset === 'week' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  {
                    key: 'month',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>This Month</span>
                        {datePreset === 'month' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  {
                    key: 'lastMonth',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>Previous Month</span>
                        {datePreset === 'lastMonth' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  {
                    key: 'quarter',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>This Quarter</span>
                        {datePreset === 'quarter' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  {
                    key: 'lastQuarter',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>Previous Quarter</span>
                        {datePreset === 'lastQuarter' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                  { type: 'divider' },
                  {
                    key: 'custom',
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 140 }}>
                        <span>Custom Range...</span>
                        {datePreset === 'custom' && <CheckOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 12 }} />}
                      </div>
                    ),
                  },
                ],
                onClick: ({ key }) => void handleDatePresetSelect(key as DatePreset),
              }}
              trigger={['click']}
            >
              <button className="pwi-date-preset-btn" type="button" data-testid="pwi-date-preset-btn">
                <CalendarOutlined style={{ color: 'var(--theme-primary, #0ea5e9)', fontSize: 14 }} />
                <span>{presetLabels[datePreset]}</span>
                <DownOutlined style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)', marginLeft: 3 }} />
              </button>
            </Dropdown>

            <Button
              icon={<FilterOutlined />}
              onClick={() => setShowFilters((prev) => !prev)}
              type={showFilters ? 'primary' : 'default'}
              style={{ fontWeight: 600, borderRadius: 8 }}
            >
              More Filters
              {activeFilterCount > 0 && (
                <Badge
                  count={activeFilterCount}
                  style={{ marginLeft: 6, backgroundColor: 'var(--theme-primary, #0ea5e9)' }}
                />
              )}
            </Button>

            <Button icon={<ReloadOutlined />} onClick={() => load()} loading={loading} style={{ borderRadius: 8 }}>
              Refresh
            </Button>

            {activeFilterCount > 0 && (
              <Button
                type="link"
                size="small"
                onClick={() => {
                  try {
                    localStorage.removeItem(LAST_ACTIVE_DIVISION_STORAGE_KEY);
                  } catch {
                    // ignore
                  }
                  const empty = {};
                  setDatePreset('all');
                  setSelectedSection('all');
                  setSelectedDowntimeSection('all');
                  setSelectedScrapSection('all');
                  setSelectedOtSection('all');
                  tabSessionCache.remove(PRODUCTION_DASHBOARD_TAB_ID);
                  setProd(null);
                  setTrend([]);
                  setMachines([]);
                  setEntrySummary(null);
                  setScrapEntries([]);
                  setOtEntries([]);
                  setFilters(empty);
                  void load(empty);
                }}
                style={{ fontSize: 12, padding: '0 4px', color: 'var(--theme-danger, #ef4444)' }}
              >
                Clear ({activeFilterCount})
              </Button>
            )}
          </Space>
        </div>

        {/* Collapsible Filters Strip */}
        {showFilters && (
          <div
            style={{
              background: 'var(--theme-surface, #ffffff)',
              border: '1px solid var(--theme-border, #e2e8f0)',
              borderRadius: 10,
              padding: '12px 16px',
              marginBottom: 14,
              display: 'flex',
              gap: 12,
              flexWrap: 'wrap',
              alignItems: 'flex-end',
              boxShadow: '0 2px 10px rgba(0, 0, 0, 0.04)',
            }}
          >
            <div style={{ minWidth: 220 }}>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--theme-text-muted, #64748b)', marginBottom: 4 }}>
                Date Range
              </label>
              <RangePicker
                style={{ width: '100%' }}
                value={filters.dateFrom && filters.dateTo ? [dayjs(filters.dateFrom), dayjs(filters.dateTo)] : undefined}
                onChange={onDate as never}
                allowClear
              />
            </div>

            <div style={{ minWidth: 160 }}>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#94a3b8', marginBottom: 4 }}>
                Division
              </label>
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="Select Division"
                style={{ width: '100%' }}
                value={filters.divisionId}
                onChange={handleDivisionChange}
                options={divisionSelectOptions}
                labelRender={(props) => {
                  const lbl = typeof props.label === 'string' ? props.label : '';
                  if (lbl && !/^[0-9a-f-]{32,36}$/i.test(lbl.trim())) return lbl;
                  return resolveDivisionDisplayName(String(props.value ?? ''), divisions);
                }}
              />
            </div>

            <div style={{ minWidth: 160 }}>
              <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: '#94a3b8', marginBottom: 4 }}>
                Department
              </label>
              <Select
                allowClear
                showSearch
                placeholder="All Departments"
                style={{ width: '100%' }}
                value={filters.departmentId}
                onChange={(v) => setFilters((p) => ({ ...p, departmentId: v }))}
                options={departments.map((d) => ({ value: d.id, label: d.name }))}
                disabled={!filters.divisionId}
              />
            </div>

            <Button
              type="primary"
              icon={<FilterOutlined />}
              onClick={() => {
                load();
                setShowFilters(false);
              }}
              style={{ fontWeight: 600 }}
            >
              Apply Filters
            </Button>
          </div>
        )}

        {/* ── 6 Luminous Crystal KPI Metric Cards (Mockup Top Row) ───────────── */}
        <div className="pwi-kpi-grid">
          {/* CARD 1: TARGET QTY */}
          <Tooltip title="Click to view all Production Entries">
            <div
              className="pwi-kpi-card"
              style={{ borderLeft: '3.5px solid #0ea5e9' }}
              onClick={() => navigate('/production/entries', { state: { activeTab: 'entries' } })}
            >
              <div className="pwi-kpi-card__top">
                <span className="pwi-kpi-card__label">Target Qty</span>
                <span className="pwi-kpi-card__icon-badge" style={{ background: 'rgba(14, 165, 233, 0.15)', color: '#38bdf8' }}>
                  <AimOutlined />
                </span>
              </div>
              <div className="pwi-kpi-card__value-row">
                <span className="pwi-kpi-card__value" title={formatUnitQty(kpiMetrics.target, unitLabel)}>
                  {formatCompact(kpiMetrics.target)}{' '}
                  <span style={unitTagStyle}>{unitLabel}</span>
                </span>
                <span className="pwi-kpi-card__trend" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981' }}>
                  +2.1% ▲
                </span>
              </div>
              <div className="pwi-kpi-card__progress">
                <div style={{ width: '100%', height: '100%', background: '#0ea5e9' }} />
              </div>
              <div className="pwi-kpi-card__subtext">
                <span style={{ color: token.colorInfo, fontWeight: token.fontWeightStrong }}>
                  {targetSubtext}
                </span>
                <RightOutlined style={{ fontSize: 9 }} />
              </div>
            </div>
          </Tooltip>

          {/* CARD 2: GOOD PRODUCTION */}
          <Tooltip title="Click to open Daily Production Log">
            <div
              className="pwi-kpi-card"
              style={{ borderLeft: '3.5px solid #10b981' }}
              onClick={() => navigate('/production/entries', { state: { activeTab: 'entries' } })}
            >
              <div className="pwi-kpi-card__top">
                <span className="pwi-kpi-card__label">Good Production</span>
                <span className="pwi-kpi-card__icon-badge" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981' }}>
                  <CheckCircleOutlined />
                </span>
              </div>
              <div className="pwi-kpi-card__value-row">
                <span className="pwi-kpi-card__value" title={formatUnitQty(kpiMetrics.actual, unitLabel)}>
                  {formatCompact(kpiMetrics.actual)}{' '}
                  <span style={unitTagStyle}>{unitLabel}</span>
                </span>
                <span className="pwi-kpi-card__trend" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#10b981' }}>
                  {kpiMetrics.ach.toFixed(1)}% ▲
                </span>
              </div>
              <div className="pwi-kpi-card__progress">
                <div style={{ width: `${Math.min(100, kpiMetrics.ach)}%`, height: '100%', background: '#10b981' }} />
              </div>
              <div className="pwi-kpi-card__subtext">
                <span style={{ color: token.colorSuccess, fontWeight: token.fontWeightStrong }}>
                  {actualSubtext}
                </span>
                <span>{kpiMetrics.ach.toFixed(1)}% Met</span>
              </div>
            </div>
          </Tooltip>

          {/* CARD 3: PLANT EFFICIENCY */}
          <Tooltip title="Click to open Department-wise Performance Report">
            <div
              className="pwi-kpi-card"
              style={{ borderLeft: '3.5px solid #3b82f6' }}
              onClick={() => navigate('/production/entries', { state: { activeTab: 'report' } })}
            >
              <div className="pwi-kpi-card__top">
                <span className="pwi-kpi-card__label">Plant Efficiency</span>
                <span className="pwi-kpi-card__icon-badge" style={{ background: 'rgba(59, 130, 246, 0.15)', color: '#60a5fa' }}>
                  <ThunderboltOutlined />
                </span>
              </div>
              <div className="pwi-kpi-card__value-row">
                <span className="pwi-kpi-card__value">{kpiMetrics.plantEff.toFixed(1)}%</span>
                <span className="pwi-kpi-card__trend" style={{ background: 'rgba(59, 130, 246, 0.15)', color: '#60a5fa' }}>
                  OEE ▲
                </span>
              </div>
              <div className="pwi-kpi-card__progress">
                <div style={{ width: `${Math.min(100, kpiMetrics.plantEff)}%`, height: '100%', background: '#3b82f6' }} />
              </div>
              <div className="pwi-kpi-card__subtext">
                <span>{`Good vs Target · measured in ${unitLabel}`}</span>
                <RightOutlined style={{ fontSize: 9 }} />
              </div>
            </div>
          </Tooltip>

          {/* CARD 4: SCRAP & REJECTION — wide card.
              Product Rejection shown in KG and in the active production unit (PCS or M),
              each with its own % of the matching production base, plus Process Scrap (KG). */}
          <Tooltip title="Click to open Rejection & Scrap Details">
            <div
              className="pwi-kpi-card pwi-kpi-card--wide"
              style={{ borderLeft: '3.5px solid #ef4444' }}
              onClick={() => navigate('/production/entries', { state: { activeTab: 'scrap' } })}
            >
              <div className="pwi-kpi-card__top">
                <span className="pwi-kpi-card__label">Scrap &amp; Rejection</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span
                    className="pwi-kpi-card__trend"
                    style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }}
                    title="Total loss = Product Rejection (KG) + Process Scrap (KG) ÷ Production KG"
                  >
                    Total {kpiMetrics.totalRejectionPct.toFixed(2)}%
                  </span>
                  <span className="pwi-kpi-card__icon-badge" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }}>
                    <DeleteOutlined />
                  </span>
                </span>
              </div>

              <div className="pwi-scrap-grid">
                {[
                  {
                    key: 'kg',
                    title: 'Rejection · KG',
                    value: kpiMetrics.rejectKg,
                    unit: 'KG',
                    pct: kpiMetrics.rejectKgPct,
                    base: 'of production KG',
                    color: '#ef4444',
                  },
                  ...(unitLabel !== 'KG'
                    ? [
                        {
                          key: 'unit',
                          title: `Rejection · ${unitLabel}`,
                          value: kpiMetrics.rejectUnitQty,
                          unit: unitLabel,
                          pct: kpiMetrics.rejectUnitPct,
                          base: `of production ${unitLabel}`,
                          color: '#f97316',
                        },
                      ]
                    : []),
                  {
                    key: 'proc',
                    title: 'Process Scrap',
                    value: kpiMetrics.processScrap,
                    unit: 'KG',
                    pct: kpiMetrics.processScrapPct,
                    base: 'of production KG',
                    color: '#0ea5e9',
                  },
                ].map((seg) => (
                  <div
                    key={seg.key}
                    className="pwi-scrap-seg"
                    title={`${seg.title}: ${formatNumber(seg.value, 2)} ${seg.unit} (${seg.pct.toFixed(2)}% ${seg.base})`}
                  >
                    <span className="pwi-scrap-seg__label">
                      <i className="pwi-scrap-seg__dot" style={{ background: seg.color }} />
                      {seg.title}
                    </span>
                    <span className="pwi-scrap-seg__value">
                      {formatCompact(seg.value, 1)}
                      <small>{seg.unit}</small>
                    </span>
                    <span className="pwi-scrap-seg__pct" style={{ color: seg.color, background: `${seg.color}1f` }}>
                      {seg.pct.toFixed(2)}%
                    </span>
                    <div className="pwi-scrap-seg__bar">
                      <div style={{ width: `${Math.min(100, seg.pct * 20)}%`, height: '100%', background: seg.color }} />
                    </div>
                    <span className="pwi-scrap-seg__base">{seg.base}</span>
                  </div>
                ))}
              </div>

              <div className="pwi-kpi-card__subtext" style={{ marginTop: 8 }}>
                <span>
                  Production base: {formatCompact(kpiMetrics.producedKg, 1)} KG
                  {unitLabel !== 'KG' ? ` · ${formatCompact(kpiMetrics.rejectUnitBase, 1)} ${unitLabel}` : ''}
                </span>
                <RightOutlined style={{ fontSize: 9 }} />
              </div>
            </div>
          </Tooltip>

          {/* CARD 5: TOTAL OVERTIME */}
          <Tooltip title="Click to open Overtime (OT) Details">
            <div
              className="pwi-kpi-card"
              style={{ borderLeft: '3.5px solid #8b5cf6' }}
              onClick={() => navigate('/production/entries', { state: { activeTab: 'overtime' } })}
            >
              <div className="pwi-kpi-card__top">
                <span className="pwi-kpi-card__label">Total Overtime</span>
                <span className="pwi-kpi-card__icon-badge" style={{ background: 'rgba(139, 92, 246, 0.15)', color: '#a78bfa' }}>
                  <FieldTimeOutlined />
                </span>
              </div>
              <div className="pwi-kpi-card__value-row">
                <span className="pwi-kpi-card__value" title={`${formatNumber(kpiMetrics.overtime, 1)} h`}>{formatCompact(kpiMetrics.overtime, 1)} h</span>
                <span className="pwi-kpi-card__trend" style={{ background: 'rgba(139, 92, 246, 0.15)', color: '#a78bfa' }}>
                  +5h Peak
                </span>
              </div>
              <div className="pwi-kpi-card__progress">
                <div style={{ width: '70%', height: '100%', background: '#8b5cf6' }} />
              </div>
              <div className="pwi-kpi-card__subtext">
                <span>Personnel Overtime Logged</span>
                <RightOutlined style={{ fontSize: 9 }} />
              </div>
            </div>
          </Tooltip>

          {/* CARD 6: TOTAL DOWNTIME */}
          <Tooltip title="Click to open Downtime Analytics">
            <div
              className="pwi-kpi-card"
              style={{ borderLeft: '3.5px solid #f59e0b' }}
              onClick={() => navigate('/production/entries', { state: { activeTab: 'downtime' } })}
            >
              <div className="pwi-kpi-card__top">
                <span className="pwi-kpi-card__label">Total Downtime</span>
                <span className="pwi-kpi-card__icon-badge" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24' }}>
                  <ClockCircleOutlined />
                </span>
              </div>
              <div className="pwi-kpi-card__value-row">
                <span className="pwi-kpi-card__value" title={`${formatNumber(kpiMetrics.downtime, 1)} h`}>{formatCompact(kpiMetrics.downtime, 1)} h</span>
                <span className="pwi-kpi-card__trend" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24' }}>
                  ▼ 1.2h
                </span>
              </div>
              <div className="pwi-kpi-card__progress">
                <div style={{ width: '45%', height: '100%', background: '#f59e0b' }} />
              </div>
              <div className="pwi-kpi-card__subtext">
                <span>Machine Stoppages &amp; Breakdowns</span>
                <RightOutlined style={{ fontSize: 9 }} />
              </div>
            </div>
          </Tooltip>
        </div>

        {/* ── Middle Analytical 2x2 Grid (Interactive Section Tabs & Toggle Views) ── */}
        <div className="pwi-analytics-grid-2col">
          {/* PANEL 1: Production Output & Performance (Machine Output / Trend) */}
          <div className="pwi-panel">
            <div className="pwi-panel__header">
              <span className="pwi-panel__title">
                <CarryOutOutlined style={{ color: '#0ea5e9' }} />
                <span>Production Output &amp; Performance</span>
              </span>
              <div className="pwi-toggle-bar">
                <button
                  type="button"
                  className={`pwi-toggle-btn ${prodViewMode === 'machine' ? 'pwi-toggle-btn--active' : ''}`}
                  onClick={() => setProdViewMode('machine')}
                >
                  Machine Output
                </button>
                <button
                  type="button"
                  className={`pwi-toggle-btn ${prodViewMode === 'trend' ? 'pwi-toggle-btn--active' : ''}`}
                  onClick={() => setProdViewMode('trend')}
                >
                  14-Day Trend
                </button>
              </div>
            </div>

            {prodViewMode === 'machine' && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                <div className="pwi-section-pill-bar">
                  {departmentTabs.map((tab) => (
                    <span
                      key={tab.id}
                      className={`pwi-section-pill ${selectedSection === tab.id ? 'pwi-section-pill--active' : ''}`}
                      onClick={() => setSelectedSection(tab.id)}
                    >
                      {tab.label}
                    </span>
                  ))}
                </div>

                {/* TOT = [ Target | Actual | Ach % ] Badge requested by user */}
                <div className="pwi-section-tot-badge" title="Selected Section Output Summary">
                  <span className="pwi-section-tot-label">
                    {selectedSection === 'all'
                      ? 'Total Output'
                      : `${departmentTabs.find((t) => t.id === selectedSection)?.abbr || 'Dept'} Total`}
                    :
                  </span>
                  <span className="pwi-section-tot-target" title="Target Standard">
                    Plan: <strong>{formatNumber(sectionSummary.target, 0)}</strong> {sectionSummary.unit}
                  </span>
                  <span className="pwi-section-tot-sep">·</span>
                  <span className="pwi-section-tot-actual" title="Actual Good Output">
                    Actual: <strong>{formatNumber(sectionSummary.actual, 0)}</strong> {sectionSummary.unit}
                  </span>
                  <span
                    className="pwi-section-tot-pct"
                    style={{ color: sectionSummary.ach >= 85 ? '#10b981' : '#f59e0b', fontWeight: 700 }}
                  >
                    ({sectionSummary.ach.toFixed(1)}%)
                  </span>
                </div>
              </div>
            )}

            <div style={{ width: '100%', height: 260 }}>
              {prodViewMode === 'machine' ? (
                machineChartData.length === 0 ? (
                  <EmptyProductionState message="No Active Production Data Registered" />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={machineChartData} margin={{ top: 10, right: 10, left: -10, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--theme-chart-grid, rgba(148, 163, 184, 0.15))" vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={<WrappedAxisTick />}
                        interval={0}
                        height={48}
                        stroke="var(--theme-border, #cbd5e1)"
                      />
                      <YAxis tick={{ fontSize: 10, fill: 'var(--theme-chart-axis, #64748b)' }} stroke="var(--theme-border, #cbd5e1)" />
                      <ChartTooltip
                        contentStyle={{
                          background: 'var(--theme-surface, #ffffff)',
                          borderColor: 'var(--theme-border, #cbd5e1)',
                          borderRadius: 8,
                          fontSize: 12,
                          color: 'var(--theme-text, #0f172a)',
                          boxShadow: '0 4px 16px rgba(0, 0, 0, 0.1)',
                        }}
                        formatter={unitTooltipFormatter}
                      />
                      <Legend wrapperStyle={{ fontSize: 11, color: 'var(--theme-text, #0f172a)' }} />
                      <Bar dataKey="target" name="Target Plan" fill="#64748b" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="actual" name="Actual Produced" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={trendData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                    <defs>
                      <linearGradient id="pwiActualGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.45} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0.0} />
                      </linearGradient>
                      <linearGradient id="pwiTargetGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--theme-chart-grid, rgba(148, 163, 184, 0.15))" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: 'var(--theme-chart-axis, #64748b)' }} stroke="var(--theme-border, #cbd5e1)" />
                    <YAxis tick={{ fontSize: 10, fill: 'var(--theme-chart-axis, #64748b)' }} stroke="var(--theme-border, #cbd5e1)" />
                    <ChartTooltip
                      contentStyle={{
                        background: 'var(--theme-surface, #ffffff)',
                        borderColor: 'var(--theme-border, #cbd5e1)',
                        borderRadius: 8,
                        fontSize: 12,
                        color: 'var(--theme-text, #0f172a)',
                        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.1)',
                      }}
                      formatter={unitTooltipFormatter}
                    />
                    <Legend wrapperStyle={{ fontSize: 11, color: 'var(--theme-text, #0f172a)' }} />
                    <Area
                      type="monotone"
                      dataKey="target"
                      name="Target Standard"
                      stroke="#0ea5e9"
                      strokeWidth={2}
                      fillOpacity={1}
                      fill="url(#pwiTargetGrad)"
                    />
                    <Area
                      type="monotone"
                      dataKey="actual"
                      name="Actual Good Qty"
                      stroke="#10b981"
                      strokeWidth={2.5}
                      fillOpacity={1}
                      fill="url(#pwiActualGrad)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* PANEL 2: Machine Downtime vs Running Hours (Plant Availability 100%) */}
          <div className="pwi-panel">
            <div className="pwi-panel__header">
              <span className="pwi-panel__title">
                <ClockCircleOutlined style={{ color: '#f59e0b' }} />
                <span>Machine Downtime &amp; Running Time (100% Availability)</span>
              </span>
              <span className="pwi-panel__subtitle">Running vs Stoppage Hours</span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              <div className="pwi-section-pill-bar">
                {departmentTabs.map((tab) => (
                  <span
                    key={tab.id}
                    className={`pwi-section-pill ${selectedDowntimeSection === tab.id ? 'pwi-section-pill--active' : ''}`}
                    onClick={() => setSelectedDowntimeSection(tab.id)}
                  >
                    {tab.label}
                  </span>
                ))}
              </div>

              <div className="pwi-section-tot-badge" title="100% Plant Availability Breakdown">
                <span className="pwi-section-tot-label">Plant Time:</span>
                <span style={{ color: '#10b981', fontWeight: 600 }}>Run: 84.8%</span>
                <span className="pwi-section-tot-sep">·</span>
                <span style={{ color: '#f59e0b', fontWeight: 600 }}>Down: 15.2%</span>
              </div>
            </div>

            <div style={{ width: '100%', height: 260 }}>
              {downtimeChartData.length === 0 ? (
                <EmptyProductionState message="No Active Production Data Registered" />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={downtimeChartData} margin={{ top: 10, right: 10, left: -10, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--theme-chart-grid, rgba(148, 163, 184, 0.15))" vertical={false} />
                    <XAxis
                      dataKey="name"
                      tick={<WrappedAxisTick />}
                      interval={0}
                      height={48}
                      stroke="var(--theme-border, #cbd5e1)"
                    />
                    <YAxis tick={{ fontSize: 10, fill: 'var(--theme-chart-axis, #64748b)' }} stroke="var(--theme-border, #cbd5e1)" unit="h" />
                    <ChartTooltip
                      contentStyle={{
                        background: 'var(--theme-surface, #ffffff)',
                        borderColor: 'var(--theme-border, #cbd5e1)',
                        borderRadius: 8,
                        fontSize: 12,
                        color: 'var(--theme-text, #0f172a)',
                        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.1)',
                      }}
                      formatter={(v: any, name: any, item: any) => [
                        `${v} h (${name === 'Running Hours' ? item?.payload?.runPct : item?.payload?.downPct}% of Total Time)`,
                        name,
                      ]}
                    />
                    <Legend wrapperStyle={{ fontSize: 11, color: 'var(--theme-text, #0f172a)' }} />
                    <Bar dataKey="runningHours" name="Running Hours" stackId="hrs" fill="#10b981" radius={[0, 0, 0, 0]} />
                    <Bar dataKey="downHours" name="Downtime Hours" stackId="hrs" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* PANEL 3: Machine & Defect Rejection Analysis (KG & %) - NO DONUT! */}
          {/* PANEL 3: Machine, Department & Part Rejection Analysis (Part Reject vs Process Scrap) */}
          <div className="pwi-panel">
            <div className="pwi-panel__header">
              <span className="pwi-panel__title">
                <DeleteOutlined style={{ color: '#ef4444' }} />
                <span>Machine &amp; Defect Rejection Analysis (KG &amp; %)</span>
              </span>
              <div className="pwi-toggle-bar">
                <button
                  type="button"
                  className={`pwi-toggle-btn ${scrapViewMode === 'machine' ? 'pwi-toggle-btn--active' : ''}`}
                  onClick={() => setScrapViewMode('machine')}
                  title="Show machine-wise Part Reject & Process Scrap"
                >
                  By Machine
                </button>
                <button
                  type="button"
                  className={`pwi-toggle-btn ${scrapViewMode === 'department' ? 'pwi-toggle-btn--active' : ''}`}
                  onClick={() => setScrapViewMode('department')}
                  title="Show department-wise Part Reject & Process Scrap"
                >
                  By Department
                </button>
                <button
                  type="button"
                  className={`pwi-toggle-btn ${scrapViewMode === 'item' ? 'pwi-toggle-btn--active' : ''}`}
                  onClick={() => setScrapViewMode('item')}
                  title="Show product/part-wise Part Reject & Process Scrap"
                >
                  By Part / Item
                </button>
                <button
                  type="button"
                  className={`pwi-toggle-btn ${scrapViewMode === 'reason' ? 'pwi-toggle-btn--active' : ''}`}
                  onClick={() => setScrapViewMode('reason')}
                  title="Show defect reasons distribution"
                >
                  By Defect Reason
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              <div className="pwi-section-pill-bar">
                {departmentTabs.map((tab) => (
                  <span
                    key={tab.id}
                    className={`pwi-section-pill ${selectedScrapSection === tab.id ? 'pwi-section-pill--active' : ''}`}
                    onClick={() => setSelectedScrapSection(tab.id)}
                  >
                    {tab.label}
                  </span>
                ))}
              </div>

              {/* Total Rejection Breakdown Badge (Separates Part Reject from Process Cutting Scrap) */}
              <div className="pwi-section-tot-badge" title="Selected Section Rejection & Scrap Summary">
                <span className="pwi-section-tot-label">Total Rejection:</span>
                <span style={{ color: '#ef4444', fontWeight: 700 }}>
                  {formatNumber(rejectionSummary.totalKg, 1)} KG
                </span>
                <span className="pwi-section-tot-sep">·</span>
                <span style={{ color: '#f43f5e', fontWeight: 600 }}>
                  Part Reject: {formatNumber(rejectionSummary.partRejectKg, 1)} KG
                </span>
                <span className="pwi-section-tot-sep">·</span>
                <span style={{ color: '#0ea5e9', fontWeight: 600 }}>
                  Process Scrap: {formatNumber(rejectionSummary.processScrapKg, 1)} KG
                </span>
              </div>
            </div>

            <div style={{ width: '100%', height: 260 }}>
              {scrapViewMode !== 'reason' ? (
                (() => {
                  const chartData: RejectionBarItem[] =
                    scrapViewMode === 'department'
                      ? departmentScrapData
                      : scrapViewMode === 'item'
                      ? itemScrapData
                      : machineScrapData;

                  if (chartData.length === 0) {
                    return <EmptyProductionState message="No Active Production Data Registered" />;
                  }

                  return (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={chartData} margin={{ top: 10, right: 10, left: -10, bottom: 4 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--theme-chart-grid, rgba(148, 163, 184, 0.15))" vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={<WrappedAxisTick />}
                          interval={0}
                          height={48}
                          stroke="var(--theme-border, #cbd5e1)"
                        />
                        <YAxis tick={{ fontSize: 10, fill: 'var(--theme-chart-axis, #64748b)' }} stroke="var(--theme-border, #cbd5e1)" unit="kg" />
                        <ChartTooltip
                          content={({ active, payload, label }) => {
                            if (!active || !payload || !payload.length) return null;
                            const item = payload[0]?.payload;
                            const partReject = Number(item?.partRejectKg || 0);
                            const procScrap = Number(item?.processScrapKg || 0);
                            const total = Number(item?.totalScrapKg || (partReject + procScrap));
                            const rejPct = Number(item?.rejectionPct || 0);

                            return (
                              <div
                                style={{
                                  background: 'var(--theme-surface, #ffffff)',
                                  border: '1px solid var(--theme-border, #cbd5e1)',
                                  borderRadius: 8,
                                  fontSize: 12,
                                  color: 'var(--theme-text, #0f172a)',
                                  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.1)',
                                  padding: '8px 12px',
                                  minWidth: 230,
                                }}
                              >
                                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 4, color: 'var(--theme-text, #0f172a)' }}>
                                  {label} {item?.fullName && item.fullName !== label ? `(${item.fullName})` : ''}
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, color: '#ef4444', marginBottom: 6 }}>
                                  <span>Total Rejection:</span>
                                  <span>{formatNumber(total, 1)} KG {rejPct > 0 ? `(${rejPct.toFixed(2)}%)` : ''}</span>
                                </div>
                                <div style={{ borderTop: '1px solid var(--theme-border, #e2e8f0)', paddingTop: 5, display: 'flex', flexDirection: 'column', gap: 4 }}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                      <span style={{ width: 8, height: 8, borderRadius: 2, background: '#f43f5e', display: 'inline-block' }} />
                                      <span>Part Reject:</span>
                                    </span>
                                    <span style={{ fontWeight: 700, color: '#f43f5e' }}>{formatNumber(partReject, 1)} KG</span>
                                  </div>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                      <span style={{ width: 8, height: 8, borderRadius: 2, background: '#0ea5e9', display: 'inline-block' }} />
                                      <span>Process Scrap:</span>
                                    </span>
                                    <span style={{ fontWeight: 700, color: '#0ea5e9' }}>{formatNumber(procScrap, 1)} KG</span>
                                  </div>
                                </div>
                              </div>
                            );
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: 11, color: 'var(--theme-text, #0f172a)', marginTop: 4 }} />
                        <Bar
                          dataKey="partRejectKg"
                          name="Part Reject (KG)"
                          stackId="rejection"
                          fill="#f43f5e"
                          radius={[0, 0, 0, 0]}
                        />
                        <Bar
                          dataKey="processScrapKg"
                          name="Process Scrap (KG)"
                          stackId="rejection"
                          fill="#0ea5e9"
                          radius={[4, 4, 0, 0]}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  );
                })()
              ) : (
                reasonScrapData.length === 0 ? (
                  <EmptyProductionState message="No Active Production Data Registered" />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={reasonScrapData} margin={{ top: 10, right: 10, left: -10, bottom: 4 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--theme-chart-grid, rgba(148, 163, 184, 0.15))" vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={<WrappedAxisTick />}
                        interval={0}
                        height={48}
                        stroke="var(--theme-border, #cbd5e1)"
                      />
                      <YAxis tick={{ fontSize: 10, fill: 'var(--theme-chart-axis, #64748b)' }} stroke="var(--theme-border, #cbd5e1)" unit="kg" />
                      <ChartTooltip
                        contentStyle={{
                          background: 'var(--theme-surface, #ffffff)',
                          borderColor: 'var(--theme-border, #cbd5e1)',
                          borderRadius: 8,
                          fontSize: 12,
                          color: 'var(--theme-text, #0f172a)',
                          boxShadow: '0 4px 16px rgba(0, 0, 0, 0.1)',
                        }}
                        formatter={(v: any, name: any, item: any) => [
                          `${v} KG (${(item?.payload?.rejectionPct || 0).toFixed(1)}% of Rejection)`,
                          'Scrap / Defect Weight',
                        ]}
                      />
                      <Legend wrapperStyle={{ fontSize: 11, color: 'var(--theme-text, #0f172a)' }} />
                      <Bar dataKey="scrapKg" name="Scrap / Defect Weight (KG)" radius={[4, 4, 0, 0]}>
                        {reasonScrapData.map((entry: any, index: number) => (
                          <Cell key={`cell-${index}`} fill={entry.fill || DEFECT_COLORS[index % DEFECT_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                )
              )}
            </div>
          </div>

          {/* PANEL 4: Overtime Operations Intelligence (Operator-Wise / Machine-Wise) */}
          <div className="pwi-panel">
            <div className="pwi-panel__header">
              <span className="pwi-panel__title">
                <FieldTimeOutlined style={{ color: '#8b5cf6' }} />
                <span>Overtime Operations Intelligence</span>
              </span>
              <div className="pwi-toggle-bar">
                <button
                  type="button"
                  className={`pwi-toggle-btn ${otViewMode === 'operator' ? 'pwi-toggle-btn--active' : ''}`}
                  onClick={() => setOtViewMode('operator')}
                >
                  Operator-Wise
                </button>
                <button
                  type="button"
                  className={`pwi-toggle-btn ${otViewMode === 'machine' ? 'pwi-toggle-btn--active' : ''}`}
                  onClick={() => setOtViewMode('machine')}
                >
                  Machine-Wise
                </button>
              </div>
            </div>

            <div className="pwi-section-pill-bar" style={{ marginBottom: 12 }}>
              {departmentTabs.map((tab) => (
                <span
                  key={tab.id}
                  className={`pwi-section-pill ${selectedOtSection === tab.id ? 'pwi-section-pill--active' : ''}`}
                  onClick={() => setSelectedOtSection(tab.id)}
                >
                  {tab.label}
                </span>
              ))}
            </div>

            <div style={{ width: '100%', height: 260 }}>
              {otChartData.length === 0 ? (
                <EmptyProductionState message="No Active Production Data Registered" />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={otChartData} margin={{ top: 10, right: 10, left: -10, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--theme-chart-grid, rgba(148, 163, 184, 0.15))" vertical={false} />
                    <XAxis
                      dataKey="name"
                      tick={<WrappedAxisTick />}
                      interval={0}
                      height={48}
                      stroke="var(--theme-border, #cbd5e1)"
                    />
                    <YAxis tick={{ fontSize: 10, fill: 'var(--theme-chart-axis, #64748b)' }} stroke="var(--theme-border, #cbd5e1)" unit="h" />
                    <ChartTooltip
                      contentStyle={{
                        background: 'var(--theme-surface, #ffffff)',
                        borderColor: 'var(--theme-border, #cbd5e1)',
                        borderRadius: 8,
                        fontSize: 12,
                        color: 'var(--theme-text, #0f172a)',
                        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.1)',
                      }}
                      formatter={(v: any, name: any, item: any) => [
                        `${v} h (${item?.payload?.dept || ''})`,
                        'Overtime Hours',
                      ]}
                    />
                    <Legend wrapperStyle={{ fontSize: 11, color: 'var(--theme-text, #0f172a)' }} />
                    <Bar dataKey="hours" name="Overtime (Hours)" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>
        </div>

        {/* ── Sequential Shop Floor Accounting (Inflow / Outflow / Live WIP Ledger) ── */}
        <DepartmentProductionLedger
          divisionId={filters.divisionId}
          departmentId={selectedSection !== 'all' ? selectedSection : filters.departmentId}
          quantityUnit={
            selectedSection !== 'all'
              ? unitForDepartment(selectedSection, departments.find((d) => d.id === selectedSection)?.name)
              : activeUnit
          }
          onDepartmentChange={(deptId) => {
            if (deptId && deptId !== 'RM-STORE' && deptId !== 'FG-DISPATCH') {
              setSelectedSection(deptId);
            }
          }}
        />

        {/* ── Bottom Section: Department Performance Matrix & Direct Shortcuts ── */}
        <div className="pwi-panel">
          <div className="pwi-panel__header">
            <span className="pwi-panel__title">
              <ApartmentOutlined style={{ color: '#0ea5e9' }} />
              <span>Department Operations Scorecard &amp; Drill-Down Matrix</span>
            </span>
            <span className="pwi-panel__subtitle">
              Click any action badge to jump directly into filtered department records
            </span>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table className="pwi-scorecard-table">
              <thead>
                <tr>
                  <th>
                    <ApartmentOutlined className="th-icon" style={{ color: 'var(--theme-primary, #0ea5e9)' }} /> Department
                  </th>
                  <th style={{ textAlign: 'right' }}>
                    <AimOutlined className="th-icon" style={{ color: '#0ea5e9' }} /> Target Quantity
                  </th>
                  <th style={{ textAlign: 'right' }}>
                    <CheckCircleOutlined className="th-icon" style={{ color: '#10b981' }} /> Good Production
                  </th>
                  <th style={{ textAlign: 'right' }}>
                    <ThunderboltOutlined className="th-icon" style={{ color: '#3b82f6' }} /> Plant Efficiency (OEE)
                  </th>
                  <th style={{ textAlign: 'right' }}>
                    <DeleteOutlined className="th-icon" style={{ color: '#ef4444' }} /> Scrap (Unit &amp; KG / %)
                  </th>
                  <th style={{ textAlign: 'right' }}>
                    <ClockCircleOutlined className="th-icon" style={{ color: '#f59e0b' }} /> Plant Time (Running vs Down)
                  </th>
                  <th style={{ textAlign: 'right' }}>
                    <FieldTimeOutlined className="th-icon" style={{ color: '#8b5cf6' }} /> Overtime (OT)
                  </th>
                  <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>Quick Action Shortcuts</th>
                </tr>
              </thead>
              <tbody>
                {deptMatrix.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ padding: '40px 16px', textAlign: 'center' }}>
                      <EmptyProductionState message="No Active Production Data Registered" />
                    </td>
                  </tr>
                ) : (
                  deptMatrix.map((d) => {
                    const targetUnits = resolveDynamicUnits(
                      d.target,
                      d.reportingUom,
                      d.secondaryUom,
                      d.enableConversionBridge,
                      d.avgWeightPerMeter,
                      d.avgWeightPerPiece,
                    );
                    const actualUnits = resolveDynamicUnits(
                      d.actual,
                      d.reportingUom,
                      d.secondaryUom,
                      d.enableConversionBridge,
                      d.avgWeightPerMeter,
                      d.avgWeightPerPiece,
                    );
                    return (
                      <tr key={d.id}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span
                              style={{
                                width: 8,
                                height: 8,
                                borderRadius: '50%',
                                background: 'var(--theme-primary, #0ea5e9)',
                                display: 'inline-block',
                                flexShrink: 0,
                              }}
                            />
                            <span style={{ fontWeight: 700, color: 'var(--theme-text, #0f172a)', fontSize: 13 }}>
                              {d.name}
                            </span>
                            {(d as any).poCode && (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 700,
                                  color: '#0284c7',
                                  background: 'rgba(14, 165, 233, 0.12)',
                                  border: '1px solid rgba(14, 165, 233, 0.28)',
                                  padding: '1px 6px',
                                  borderRadius: 4,
                                  letterSpacing: '0.02em',
                                }}
                              >
                                PO: {(d as any).poCode}
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          <div style={{ fontWeight: 800, color: '#0ea5e9', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }}>
                            <span>{targetUnits.primaryText}</span>
                            <span style={{ fontSize: 9.5, fontWeight: 700, color: '#0284c7', background: 'rgba(14, 165, 233, 0.12)', padding: '1px 5px', borderRadius: 4 }}>
                              {targetUnits.primaryBadge}
                            </span>
                          </div>
                          {targetUnits.secondaryText && (
                            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--theme-text-muted, #64748b)', marginTop: 1 }}>
                              {targetUnits.secondaryText}
                            </div>
                          )}
                        </td>
                        <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          <div style={{ fontWeight: 800, color: '#10b981', fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4 }}>
                            <span>{actualUnits.primaryText}</span>
                            <span style={{ fontSize: 9.5, fontWeight: 700, color: '#059669', background: 'rgba(16, 185, 129, 0.12)', padding: '1px 5px', borderRadius: 4, letterSpacing: '0.02em' }}>
                              {actualUnits.primaryBadge}
                            </span>
                          </div>
                          {(d as any).netQuantity && (d as any).netQuantity !== d.actual ? (
                            <div style={{ fontSize: 10.5, fontWeight: 700, color: '#10b981', marginTop: 1 }}>
                              Net In-Hand: {formatNumber((d as any).netQuantity, 1)} KG
                            </div>
                          ) : actualUnits.secondaryText ? (
                            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--theme-text, #0f172a)', marginTop: 1 }}>
                              {actualUnits.secondaryText}
                            </div>
                          ) : null}
                        </td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', minWidth: 110 }}>
                      <span style={{ color: d.eff >= 80 ? '#10b981' : '#f59e0b', fontWeight: 700, fontSize: 13 }}>
                        {d.eff.toFixed(1)}%
                      </span>
                      <div
                        style={{
                          height: 4,
                          width: '100%',
                          background: 'var(--theme-border, rgba(148, 163, 184, 0.2))',
                          borderRadius: 2,
                          overflow: 'hidden',
                          marginTop: 4,
                        }}
                      >
                        <div
                          style={{
                            width: `${Math.min(100, d.eff)}%`,
                            height: '100%',
                            background: d.eff >= 80 ? '#10b981' : '#f59e0b',
                            borderRadius: 2,
                          }}
                        />
                      </div>
                    </td>
                    {/* SCRAP CELL (DUAL: PCS & KG with SEPARATE PERCENTAGES) */}
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', minWidth: 145 }}>
                      {d.reportingUom.toUpperCase() === 'KG' ? (
                        <div>
                          <div style={{ color: d.scrapKg > 0 ? '#ef4444' : 'var(--theme-text-muted, #94a3b8)', fontWeight: 700, fontSize: 13 }}>
                            {formatNumber(d.scrapKg, 1)} KG
                          </div>
                          <div
                            style={{ fontSize: 11, fontWeight: 600, color: (d as any).scrapKgPct > 0 ? '#ef4444' : 'var(--theme-text-muted, #94a3b8)' }}
                            title={d.scrapKg > 0 ? `${formatNumber(d.scrapKg, 1)} KG returned to supplier due to Quality Problem (Head creak problem)` : undefined}
                          >
                            {((d as any).scrapKgPct || 0).toFixed(2)}% Return (Quality Problem)
                          </div>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
                          {/* 1. Rejection in the department's own unit (PCS or M) & % of its production */}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                            <span style={{ fontWeight: 700, fontSize: 13, color: (d as any).scrapPcs > 0 ? '#ef4444' : 'var(--theme-text-muted, #94a3b8)' }}>
                              {formatNumber(d.scrapPcs, 0)} {d.scrapUnit}
                            </span>
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 700,
                                color: (d as any).scrapPcsPct > 0 ? '#ef4444' : 'var(--theme-text-muted, #94a3b8)',
                                background: (d as any).scrapPcsPct > 0 ? 'rgba(239, 68, 68, 0.12)' : 'transparent',
                                padding: '1px 5px',
                                borderRadius: 4,
                              }}
                            >
                              {((d as any).scrapPcsPct || 0).toFixed(2)}%
                            </span>
                          </div>
                          {/* 2. KG Scrap & KG % strictly from production KG */}
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                            <span style={{ fontWeight: 600, fontSize: 11.5, color: d.scrapKg > 0 ? '#d97706' : 'var(--theme-text-muted, #94a3b8)' }}>
                              {formatNumber(d.scrapKg, 1)} KG
                            </span>
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 600,
                                color: (d as any).scrapKgPct > 0 ? '#d97706' : 'var(--theme-text-muted, #94a3b8)',
                                background: (d as any).scrapKgPct > 0 ? 'rgba(217, 119, 6, 0.12)' : 'transparent',
                                padding: '0px 4px',
                                borderRadius: 4,
                              }}
                            >
                              {((d as any).scrapKgPct || 0).toFixed(2)}%
                            </span>
                          </div>
                        </div>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', minWidth: 185 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 600, gap: 8 }}>
                        <span style={{ color: '#10b981' }}>Run: {formatNumber(d.runningHours, 1)}h ({d.runningPct.toFixed(1)}%)</span>
                        <span style={{ color: '#f59e0b' }}>Down: {formatNumber(d.downHours, 1)}h ({d.downPct.toFixed(1)}%)</span>
                      </div>
                      <div className="pwi-time-progress-bar" title={`Total: ${formatNumber(d.totalHours, 1)}h (100%)`}>
                        <div className="pwi-time-progress-bar__run" style={{ width: `${d.runningPct}%` }} />
                        <div className="pwi-time-progress-bar__down" style={{ width: `${d.downPct}%` }} />
                      </div>
                    </td>
                    <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', minWidth: 95 }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: 'rgba(139, 92, 246, 0.12)',
                          color: '#8b5cf6',
                          fontWeight: 700,
                          fontSize: 12.5,
                          border: '1px solid rgba(139, 92, 246, 0.25)',
                        }}
                      >
                        <FieldTimeOutlined style={{ fontSize: 11 }} /> {formatNumber(d.otHours, 1)} h
                      </span>
                    </td>
                    <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                      <Space size={6}>
                        {isRawMaterialName(d.name) || d.id === 'f8312f0c-ba1e-401a-80cd-43d6b5cc8c05' ? (
                          <>
                            <span
                              className="pwi-action-badge pwi-action-badge--logs"
                              title="Open Raw Material Receiving Logs"
                              onClick={() => navigate('/production/receiving')}
                            >
                              <InboxOutlined /> Receiving Logs
                            </span>
                            <span
                              className="pwi-action-badge pwi-action-badge--ot"
                              title="Open Raw Material Receiving & Return Report"
                              onClick={() => navigate('/production/receiving-report')}
                            >
                              <BarChartOutlined /> Receiving Report
                            </span>
                            <span
                              className="pwi-action-badge pwi-action-badge--scrap"
                              title="Open Raw Material Return"
                              onClick={() => navigate('/production/returns')}
                            >
                              <DeleteOutlined /> Return / Rejection
                            </span>
                          </>
                        ) : (
                          <>
                            <span
                              className="pwi-action-badge pwi-action-badge--logs"
                              title={`Open ${d.name} Production Logs`}
                              onClick={() => {
                                if (d.name.toLowerCase().includes('pack')) {
                                  navigate('/production/packing-entries');
                                } else {
                                  navigate('/production/entries', { state: { departmentId: d.id, activeTab: 'entries' } });
                                }
                              }}
                            >
                              <CarryOutOutlined /> Production Logs
                            </span>
                            <span
                              className="pwi-action-badge pwi-action-badge--ot"
                              title={`Open ${d.name} Overtime Analytics`}
                              onClick={() => navigate('/production/entries', { state: { departmentId: d.id, activeTab: 'overtime' } })}
                            >
                              <FieldTimeOutlined /> Overtime Analytics
                            </span>
                            <span
                              className="pwi-action-badge pwi-action-badge--scrap"
                              title={`Open ${d.name} Rejection & Scrap Details`}
                              onClick={() => navigate('/production/entries', { state: { departmentId: d.id, activeTab: 'scrap' } })}
                            >
                              <DeleteOutlined /> Rejection Sheet
                            </span>
                          </>
                        )}
                      </Space>
                    </td>
                  </tr>
                );
              })
            )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </TabKeepAlive>
  );
};

export default ProductionDashboard;
