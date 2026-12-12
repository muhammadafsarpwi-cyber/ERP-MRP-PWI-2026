import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCompanyLogoUrl } from '../../utils/companyProfile';
import {
  Alert, Badge, Button, Card, Checkbox, Col, DatePicker, Dropdown, Empty, Grid, Input, Row, Space, Spin, Table, Tag, Tooltip,
  Typography, message, theme,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  ApartmentOutlined, AppstoreOutlined, CalendarOutlined, CheckCircleFilled, ClearOutlined, DownOutlined, ExportOutlined, FileExcelOutlined,
  FilePdfOutlined, FilterOutlined, LeftOutlined, PrinterOutlined, ReloadOutlined, RightOutlined, SafetyCertificateOutlined,
  SearchOutlined, ShopOutlined, SyncOutlined, ThunderboltOutlined, WhatsAppOutlined,
} from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { useLocation } from 'react-router-dom';
import apiService from '../../services/api';
import { useHeaderActions, type HeaderAction } from '../../components/layout/headerActionsStore';
import { ItemStockLedgerModal } from '../../components/shared';
import CardSelectDropdown from '../../components/dashboard/CardSelectDropdown';
import {
  exportProductionLedgerExcel,
  exportProductionLedgerPdf,
  printProductionLedgerReport,
  type ProductionLedgerExportFooter,
  type ProductionLedgerExportKpi,
  type ProductionLedgerExportOptions,
} from '../../utils/productionLedgerExport';
import { buildWhatsAppShareUrl, renderWhatsAppTemplate } from '../../utils/whatsappTemplateRenderer';
import {
  CHAIN_REGISTRY,
  LETTERHEAD,
  STAGE_TEXT_COLOR,
  buildChainGrid,
  buildItemWiseLedgerCss,
  buildLedgerColumns,
  departmentName,
  ensureLedgerMasterData,
  fetchBulkLedgerSnapshot,
  fmtDisplayKg,
  fmtDisplayQty,
  getUnitBreakdownSubtext,
  materializeBulkLedgerItems,
  mergeChainsByGroups,
  peekBulkLedgerSnapshot,
  resolveLedgerWindow,
  resolveStageDepartment,
  storeBulkLedgerSnapshot,
  clearBulkLedgerClientCache,
  type ChainDef,
  type LedgerMasterData,
  type LedgerMetrics,
  type ReportRow,
  loadMergedFgGroups,
} from './ItemWiseProductionLedger';

const { Text } = Typography;

/** Stock changes all day, so a held snapshot is reused only briefly before asking the server again. */
const SNAPSHOT_MAX_AGE_MS = 60_000;

/**
 * Dept-Wise Production Ledger — the Item-Wise ledger re-cut by department.
 *
 * Every row is produced by `buildChainGrid` from ItemWiseProductionLedger on
 * the very same bulk stock-ledger snapshot, item master and weight map, so a
 * figure here is identical to the same item and date on the Item-Wise page:
 *   Opening = stock_ledger before the date · Production = IN on the date ·
 *   Issuance = OUT on the date · Closing = Opening + Production − Issuance.
 * Items shared by several FG chains are listed once (their numbers come from
 * the item's own ledger, never from the chain).
 */

const TOTAL_ROW_KEY = '__DEPT_GRAND_TOTAL__';
const STAGE_ORDER = ['RM', 'ST', 'SW', 'SP', 'PL', 'FG', 'DP'];

interface DeptOption {
  id: string;
  stage: string;
  dept: string;
  label: string;
}

const deptDisplayName = (stage: string, dept: string): string => {
  if (stage === 'FG') return 'FG Hand Packing';
  return dept;
};

const isKgUom = (uom: string | null | undefined, stage: string): boolean =>
  stage === 'RM' || (uom ?? '').trim().toUpperCase() === 'KG';

const round4 = (v: number): number => Math.round(v * 10000) / 10000;

interface DeptTotals {
  uom: string;
  mixed: boolean;
  opBalance: number;
  production: number;
  subTotal: number;
  issuance: number;
  closing: number;
  productionKg: number;
  totalWeightKg: number;
  rejTodayQty: number;
  rejTodayKg: number;
  rejTotalQty: number;
  rejTotalKg: number;
  balanced: boolean;
}

const computeDeptTotals = (rows: LedgerMetrics[], stage: string): DeptTotals => {
  const uoms = new Set(rows.map((r) => (r.uomCode || (stage === 'RM' ? 'KG' : 'PCS')).trim().toUpperCase()));
  const uom = uoms.size === 1 ? Array.from(uoms)[0] : uoms.size === 0 ? (stage === 'RM' ? 'KG' : 'PCS') : 'MIXED';
  const t: DeptTotals = {
    uom,
    mixed: uoms.size > 1,
    opBalance: 0,
    production: 0,
    subTotal: 0,
    issuance: 0,
    closing: 0,
    productionKg: 0,
    totalWeightKg: 0,
    rejTodayQty: 0,
    rejTodayKg: 0,
    rejTotalQty: 0,
    rejTotalKg: 0,
    balanced: true,
  };
  rows.forEach((r) => {
    t.opBalance += r.opBalance;
    t.production += r.production;
    t.subTotal += r.subTotal;
    t.issuance += r.suppressed ? 0 : r.issuance;
    t.closing += r.closingPieces;
    const kgFactor = isKgUom(r.uomCode, r.stage) ? 1 : r.perPieceWeight;
    if (kgFactor !== null && kgFactor !== undefined) t.productionKg += r.production * kgFactor;
    if (r.totalWeight !== null && Number.isFinite(r.totalWeight)) t.totalWeightKg += r.totalWeight;
    t.rejTodayQty += r.scrapTodayPcs;
    t.rejTodayKg += r.scrapTodayKg;
    t.rejTotalQty += r.scrapMonthPcs;
    t.rejTotalKg += r.scrapMonthKg;
    if (Math.abs(r.closingPieces - (r.subTotal - r.issuance)) >= 0.005) t.balanced = false;
  });
  (['opBalance', 'production', 'subTotal', 'issuance', 'closing', 'productionKg', 'totalWeightKg',
    'rejTodayQty', 'rejTodayKg', 'rejTotalQty', 'rejTotalKg'] as const).forEach((k) => {
    t[k] = round4(t[k]);
  });
  if (Math.abs(t.closing - (t.subTotal - t.issuance)) >= 0.005) t.balanced = false;
  return t;
};

const fmtTotalQty = (v: number, uom: string): string => (uom === 'MIXED' ? fmtDisplayQty(v, 'KG') : fmtDisplayQty(v, uom));

/* ── Ledger mode (period) ─────────────────────────────────────────────── */

type LedgerPeriod = 'daily' | 'mtd' | 'ytd' | 'range';

const PERIOD_OPTIONS: Array<{ id: LedgerPeriod; name: string; code: string; subtext: string }> = [
  { id: 'daily', name: 'Daily Ledger', code: 'DAY', subtext: 'Single-day rolling balance' },
  { id: 'mtd', name: 'Month to Date', code: 'MTD', subtext: 'From the 1st of the month' },
  { id: 'ytd', name: 'Year to Date', code: 'YTD', subtext: 'From 1 January' },
  { id: 'range', name: 'Custom Date Range', code: 'RNG', subtext: 'Cumulative period window' },
];

const periodStartFor = (p: LedgerPeriod, end: Dayjs, customStart: Dayjs): Dayjs => {
  if (p === 'mtd') return end.startOf('month');
  if (p === 'ytd') return end.startOf('year');
  if (p === 'range') return customStart.isAfter(end, 'day') ? end : customStart;
  return end;
};

/* ── Item Master → department mapping ────────────────────────────────── */

const PRODUCTION_ITEM_TYPES = new Set(['RAW_MATERIAL', 'SEMI_FINISHED', 'WORK_IN_PROGRESS', 'FINISHED_GOOD', 'WIP']);

const isActiveMasterItem = (m: any): boolean =>
  Boolean(m?.itemCode) &&
  m.isActive !== false &&
  m.is_active !== false &&
  !['INACTIVE', 'DISCONTINUED'].includes(String(m.status ?? 'ACTIVE').toUpperCase());

/**
 * Stage of an Item Master row, read the same way the Item-Wise ledger reads a
 * routing department (department name first), then by the item-code series.
 */
const classifyMasterItem = (m: any): { stage: string; stageLabel: string } | null => {
  const code = String(m?.itemCode ?? '').trim().toUpperCase();
  const type = String(m?.itemType ?? '').trim().toUpperCase();
  if (type && !PRODUCTION_ITEM_TYPES.has(type)) return null;
  const deptName = String(m?.department?.name ?? m?.departmentName ?? '').toLowerCase();
  const byDept = (): string | null => {
    if (!deptName) return null;
    if (deptName.includes('store') || deptName.includes('raw material')) return code.startsWith('RM-') || type === 'RAW_MATERIAL' ? 'RM' : null;
    if (deptName.includes('straight')) return 'ST';
    if (deptName.includes('swag')) return 'SW';
    if (deptName.includes('plat')) return 'PL';
    if (deptName.includes('pack')) return 'FG';
    if (deptName.includes('spiral') || deptName.includes('spoke')) return 'SP';
    if (deptName.includes('dispatch')) return 'DP';
    return null;
  };
  const byCode = (): string | null => {
    if (code.startsWith('RM-') || type === 'RAW_MATERIAL') return 'RM';
    if (code.startsWith('WIP-ST-')) return 'ST';
    if (code.startsWith('WIP-SW-')) return 'SW';
    if (code.startsWith('WIP-SPL-')) return 'PL';
    if (code.startsWith('WIP-SP-') || code.startsWith('WIP-SPK-') || code.startsWith('WIP-CS-')) return 'SP';
    if (type === 'FINISHED_GOOD') return 'FG';
    return null;
  };
  const stage = byDept() ?? byCode();
  if (!stage) return null;
  const stageLabel = stage === 'FG' ? 'FG / Packing' : stage === 'DP' ? 'DP / Dispatch' : `${stage} Stage`;
  return { stage, stageLabel };
};

const masterItemDivision = (m: any): { id: string | null; name: string | null } => ({
  id: m?.divisionId ?? m?.division?.id ?? m?.department?.divisionId ?? m?.department?.division?.id ?? null,
  name: m?.division?.name ?? m?.divisionName ?? m?.department?.division?.name ?? null,
});

const DeptWiseProductionLedger: React.FC = () => {
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const { pathname: routePath } = useLocation();

  const [date, setDate] = useState<Dayjs>(() => dayjs().subtract(1, 'day'));
  const [draftDate, setDraftDate] = useState<Dayjs>(date);
  const [period, setPeriod] = useState<LedgerPeriod>('daily');
  const [draftPeriod, setDraftPeriod] = useState<LedgerPeriod>('daily');
  const [rangeStart, setRangeStart] = useState<Dayjs>(date);
  const [draftRangeStart, setDraftRangeStart] = useState<Dayjs>(date);
  const [divisionId, setDivisionId] = useState<string>('ALL');
  const [draftDivisionId, setDraftDivisionId] = useState<string>('ALL');
  const [deptId, setDeptId] = useState<string>('');
  const [draftDeptId, setDraftDeptId] = useState<string>('');
  const [showIdle, setShowIdle] = useState(true);
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [divisionsList, setDivisionsList] = useState<Array<{ id: string; name: string; divisionCode?: string }>>([]);
  const divisionDefaulted = useRef(false);
  /** The ledger waits for the default division, which decides the warehouses it counts. */
  const [divisionReady, setDivisionReady] = useState(false);

  const [master, setMaster] = useState<LedgerMasterData>(() => ({
    rawChains: CHAIN_REGISTRY,
    allChains: mergeChainsByGroups(CHAIN_REGISTRY, loadMergedFgGroups()),
    itemNames: {},
    weightMap: {},
    masterItems: [],
  }));
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [monthScrap, setMonthScrap] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [loadStatus, setLoadStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const requestRef = useRef(0);
  const [selectedLedgerItem, setSelectedLedgerItem] = useState<{ itemId?: string | null; itemCode: string; itemName: string } | null>(null);

  // Same window engine as the Item-Wise ledger: Daily = rolling single day,
  // every other mode = the Item-Wise "Date Range" window (Opening before the
  // start, Production / Issuance / Rejection across the period).
  const periodFrom = useMemo(() => periodStartFor(period, date, rangeStart), [period, date, rangeStart]);
  const viewMode: 'daily' | 'range' = period === 'daily' ? 'daily' : 'range';
  // A selected division counts only its own warehouses, like Production Item Open Stock.
  const win = useMemo(() => {
    const base = resolveLedgerWindow(viewMode, periodFrom, date);
    return divisionId === 'ALL'
      ? base
      : { ...base, warehouseDivisionId: divisionId, cacheKey: `${base.cacheKey}__wh:${divisionId}` };
  }, [viewMode, periodFrom, date, divisionId]);
  const endDate = win.endDate;
  const monthFrom = win.scrapFrom;
  const isPeriod = win.isRange;
  const periodLabel = PERIOD_OPTIONS.find((p) => p.id === period)?.name ?? 'Daily Ledger';

  /* ── Divisions (default: Spoke Division) ───────────────────────────── */
  useEffect(() => {
    let alive = true;
    apiService.get('/divisions', { limit: 100, status: 'ACTIVE' })
      .then((res: any) => {
        if (!alive) return;
        const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
        const active = list.filter((d: any) => d?.isActive !== false && d?.is_active !== false && d?.status !== 'INACTIVE');
        setDivisionsList(active);
        if (!divisionDefaulted.current) {
          divisionDefaulted.current = true;
          const spoke = active.find((d: any) => /spoke/i.test(String(d?.name ?? '')));
          if (spoke?.id) {
            setDivisionId(spoke.id);
            setDraftDivisionId(spoke.id);
          }
        }
      })
      .catch(() => {})
      .finally(() => { if (alive) setDivisionReady(true); });
    return () => { alive = false; };
  }, []);

  /* ── Data: identical pipeline to the Item-Wise ledger ──────────────── */
  const load = useCallback(async (force: boolean) => {
    const requestId = ++requestRef.current;
    if (!force) {
      const cached = peekBulkLedgerSnapshot(win.cacheKey, SNAPSHOT_MAX_AGE_MS);
      if (cached) {
        const m = await ensureLedgerMasterData(false);
        if (requestRef.current !== requestId) return;
        setMaster(m);
        setRows(cached.dayItems);
        setMonthScrap(cached.monthScrap);
        setError(null);
        setLoadStatus('success');
        setLoading(false);
        return;
      }
    } else {
      clearBulkLedgerClientCache();
    }
    setLoading(true);
    setLoadStatus('loading');
    setError(null);
    try {
      const m = await ensureLedgerMasterData(force);
      const snapshot = await fetchBulkLedgerSnapshot(win, force, () => m.allChains, () => m.itemNames);
      if (requestRef.current !== requestId) return;
      const finalized = materializeBulkLedgerItems(snapshot.dayItems, m.allChains, m.itemNames);
      snapshot.dayItems = finalized;
      snapshot.monthItems = finalized;
      storeBulkLedgerSnapshot(win, snapshot);
      setMaster(m);
      setRows(finalized);
      setMonthScrap(snapshot.monthScrap);
      setLoadStatus('success');
    } catch (e: any) {
      if (requestRef.current !== requestId) return;
      setRows([]);
      setMonthScrap({});
      setLoadStatus('error');
      setError(e?.response?.data?.message || 'Failed to load the Dept-Wise Production Ledger');
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [win]);

  useEffect(() => {
    if (divisionReady) void load(tick > 0);
  }, [divisionReady, load, tick]);

  /* ── Division → chains → departments ───────────────────────────────── */
  const chainsForDivision = useCallback((divId: string): ChainDef[] => {
    if (divId === 'ALL') return master.allChains;
    const divObj = divisionsList.find((d) => d.id === divId);
    return master.allChains.filter((c) =>
      (c.divisionId && c.divisionId === divId) ||
      Boolean(divObj && c.divisionName && c.divisionName.toLowerCase().trim() === divObj.name.toLowerCase().trim()),
    );
  }, [master.allChains, divisionsList]);

  /**
   * Every active Item Master row of the division that is NOT already a step of
   * one of the division's FG chains, wrapped as a one-row chain so it runs
   * through the very same `buildChainGrid` engine (e.g. WIP-CS-009 before it is
   * linked to a finished good).
   */
  const masterChainsForDivision = useCallback((divId: string, chains: ChainDef[]): ChainDef[] => {
    const divObj = divId === 'ALL' ? null : divisionsList.find((d) => d.id === divId);
    const inChains = new Set<string>();
    chains.forEach((c) => c.rows.forEach((r) => {
      const code = r.itemCode.trim().toUpperCase();
      inChains.add(code);
      if (code.startsWith('WIP-SP-')) inChains.add(code.replace('WIP-SP-', 'WIP-SPK-'));
      if (code.startsWith('WIP-SPK-')) inChains.add(code.replace('WIP-SPK-', 'WIP-SP-'));
    }));
    const out: ChainDef[] = [];
    const seen = new Set<string>();
    master.masterItems.forEach((m: any) => {
      if (!isActiveMasterItem(m)) return;
      const code = String(m.itemCode).trim();
      const upper = code.toUpperCase();
      if (inChains.has(upper) || seen.has(upper)) return;
      const div = masterItemDivision(m);
      if (divObj) {
        const sameId = div.id && div.id === divObj.id;
        const sameName = div.name && div.name.toLowerCase().trim() === divObj.name.toLowerCase().trim();
        if (!sameId && !sameName) return;
      }
      const cls = classifyMasterItem(m);
      if (!cls || cls.stage === 'DP') return;
      seen.add(upper);
      const divisionNameForItem = div.name ?? divObj?.name ?? null;
      out.push({
        key: `MASTER::${code}`,
        label: `${m.name || code} — ${code}`,
        fgItemCode: code,
        divisionId: div.id,
        divisionName: divisionNameForItem,
        rows: [{ order: 1, stage: cls.stage, stageLabel: cls.stageLabel, itemCode: code, itemLabel: m.name || undefined }],
      });
    });
    return out;
  }, [master.masterItems, divisionsList]);

  const deptOptionsFor = useCallback((chains: ChainDef[]): DeptOption[] => {
    const seen = new Map<string, DeptOption>();
    chains.forEach((c) => {
      // Same department resolution as the Item-Wise grid's Stage column.
      const grid = buildChainGrid(c, [], {}, {}, master.itemNames);
      grid.rows.forEach((r) => {
        const dept = r.deptLabel ?? resolveStageDepartment(r.stage, r.stageLabel, { itemCode: r.itemCode, itemName: r.itemName });
        const id = `${r.stage}::${dept}`;
        if (!seen.has(id)) seen.set(id, { id, stage: r.stage, dept, label: deptDisplayName(r.stage, dept) });
      });
    });
    const rank = (s: string) => {
      const i = STAGE_ORDER.indexOf(s);
      return i < 0 ? STAGE_ORDER.length : i;
    };
    return Array.from(seen.values()).sort((a, b) => rank(a.stage) - rank(b.stage) || a.label.localeCompare(b.label));
  }, [master.itemNames]);

  const divisionChains = useMemo(() => chainsForDivision(divisionId), [chainsForDivision, divisionId]);
  const divisionMasterChains = useMemo(
    () => masterChainsForDivision(divisionId, divisionChains),
    [masterChainsForDivision, divisionId, divisionChains],
  );
  const deptOptions = useMemo(
    () => deptOptionsFor([...divisionChains, ...divisionMasterChains]),
    [deptOptionsFor, divisionChains, divisionMasterChains],
  );
  const draftDeptOptions = useMemo(() => {
    const chains = chainsForDivision(draftDivisionId);
    return deptOptionsFor([...chains, ...masterChainsForDivision(draftDivisionId, chains)]);
  }, [deptOptionsFor, chainsForDivision, masterChainsForDivision, draftDivisionId]);

  useEffect(() => {
    if (deptOptions.length && !deptOptions.some((d) => d.id === deptId)) {
      const pick = deptOptions.find((d) => d.stage === 'SP') ?? deptOptions[0];
      setDeptId(pick.id);
      setDraftDeptId(pick.id);
    }
  }, [deptOptions, deptId]);

  useEffect(() => {
    if (draftDeptOptions.length && !draftDeptOptions.some((d) => d.id === draftDeptId)) {
      setDraftDeptId((draftDeptOptions.find((d) => d.stage === 'SP') ?? draftDeptOptions[0]).id);
    }
  }, [draftDeptOptions, draftDeptId]);

  const dept = useMemo(() => deptOptions.find((d) => d.id === deptId) ?? null, [deptOptions, deptId]);
  const divisionName = useMemo(() => {
    if (divisionId === 'ALL') return 'All Divisions';
    return divisionsList.find((d) => d.id === divisionId)?.name || 'Selected Division';
  }, [divisionId, divisionsList]);

  /* ── Department sheet rows (deduplicated across FG chains) ─────────── */
  const allDeptRows = useMemo<LedgerMetrics[]>(() => {
    if (!dept) return [];
    const byCode = new Map<string, LedgerMetrics>();
    divisionChains.forEach((c) => {
      const grid = buildChainGrid(c, rows, monthScrap, master.weightMap, master.itemNames, new Map());
      grid.rows.forEach((r) => {
        const rDept = r.deptLabel ?? resolveStageDepartment(r.stage, r.stageLabel, { itemCode: r.itemCode, itemName: r.itemName });
        if (r.stage !== dept.stage || rDept !== dept.dept) return;
        const k = `${r.stage}|${r.itemCode}`;
        if (!byCode.has(k)) byCode.set(k, { ...r, key: k });
      });
    });
    // Unlinked department items: seed zero ledger rows (with Item Master UOM /
    // weights) for codes the snapshot does not hold, then use the same engine.
    const deptMasterChains = divisionMasterChains.filter((c) => c.rows[0]?.stage === dept.stage);
    if (deptMasterChains.length > 0) {
      const seeded = materializeBulkLedgerItems(rows, deptMasterChains, master.itemNames);
      deptMasterChains.forEach((c) => {
        const grid = buildChainGrid(c, seeded, monthScrap, master.weightMap, master.itemNames, new Map());
        grid.rows.forEach((r) => {
          const rDept = r.deptLabel ?? resolveStageDepartment(r.stage, r.stageLabel, { itemCode: r.itemCode, itemName: r.itemName });
          if (r.stage !== dept.stage || rDept !== dept.dept) return;
          const k = `${r.stage}|${r.itemCode}`;
          if (!byCode.has(k)) byCode.set(k, { ...r, key: k });
        });
      });
    }
    return Array.from(byCode.values()).sort((a, b) =>
      a.itemCode.localeCompare(b.itemCode, undefined, { numeric: true, sensitivity: 'base' }),
    );
  }, [dept, divisionChains, divisionMasterChains, rows, monthScrap, master.weightMap, master.itemNames]);

  const activeRows = useMemo(
    () => (showIdle
      ? allDeptRows
      : allDeptRows.filter((r) =>
        r.opBalance !== 0 || r.production !== 0 || r.issuance !== 0 || r.closingPieces !== 0 || r.scrapMonthPcs !== 0 || r.scrapMonthKg !== 0)),
    [allDeptRows, showIdle],
  );

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return activeRows;
    return activeRows.filter((r) => r.itemCode.toLowerCase().includes(q) || r.itemName.toLowerCase().includes(q));
  }, [activeRows, search]);

  const totals = useMemo(() => computeDeptTotals(visibleRows, dept?.stage ?? ''), [visibleRows, dept]);

  const deptLabel = dept?.label ?? '—';
  const stageCode = dept?.stage ?? '';
  const totalLabelUom = totals.mixed ? 'Mixed UOM' : totals.uom;

  /* ── Grid (same columns as Item-Wise) + grand total row ────────────── */
  const baseColumns = useMemo(
    () => buildLedgerColumns({
      endDate,
      monthFrom,
      token,
      onOpenItemLedger: (item) => {
        if (item.itemCode) setSelectedLedgerItem(item);
      },
    }),
    [endDate, monthFrom, token],
  );

  const columns = useMemo(() => baseColumns.map((col: any) => {
    if (col.key === 'stageLabel') {
      return {
        ...col,
        render: (v: unknown, row: LedgerMetrics, i: number) => (row.key === TOTAL_ROW_KEY ? (
          <div className="iwl-stage-stack">
            <span className="iwl-stage-code" style={{ color: token.colorText }}>{row.stage}</span>
            <span className="iwl-stage-dept-name" style={{ color: token.colorTextSecondary }}>{deptLabel}</span>
          </div>
        ) : col.render(v, row, i)),
      };
    }
    if (col.key === 'item') {
      return {
        ...col,
        render: (v: unknown, row: LedgerMetrics, i: number) => (row.key === TOTAL_ROW_KEY ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '2px 4px' }}>
            <span style={{ fontWeight: 800, fontSize: 12.5, letterSpacing: '0.3px', color: token.colorText }}>
              DEPARTMENT GRAND TOTAL
            </span>
            <span style={{ fontSize: 11.5, color: token.colorTextSecondary }}>
              {visibleRows.length} item{visibleRows.length === 1 ? '' : 's'} · {totalLabelUom}
            </span>
          </div>
        ) : col.render(v, row, i)),
      };
    }
    return col;
  }), [baseColumns, token, deptLabel, visibleRows.length, totalLabelUom]);

  const totalRow = useMemo<LedgerMetrics | null>(() => {
    if (visibleRows.length === 0) return null;
    const totalPpw = totals.closing !== 0 && totals.totalWeightKg !== 0 ? round4(totals.totalWeightKg / totals.closing) : null;
    return {
      key: TOTAL_ROW_KEY,
      order: 9999,
      stage: stageCode,
      stageLabel: deptLabel,
      deptLabel,
      itemId: null,
      itemCode: '',
      itemName: 'DEPARTMENT GRAND TOTAL',
      uomCode: totals.mixed ? 'KG' : totals.uom,
      opBalance: totals.opBalance,
      production: totals.production,
      subTotal: totals.subTotal,
      issuance: totals.issuance,
      issuanceRule: 'Department total',
      issuanceDriven: true,
      suppressed: false,
      remarks: totals.balanced ? 'Op + Prod − Issuance = Closing ✓' : 'Discrepancy detected',
      prodValue: 0,
      returnOutValue: 0,
      closingPieces: totals.closing,
      perPieceWeight: totals.mixed ? null : totalPpw,
      perMeterWeight: null,
      totalWeight: totals.totalWeightKg,
      scrapToday: totals.rejTodayQty,
      scrapMonth: totals.rejTotalQty,
      scrapTodayPcs: totals.rejTodayQty,
      scrapTodayKg: totals.rejTodayKg,
      scrapMonthPcs: totals.rejTotalQty,
      scrapMonthKg: totals.rejTotalKg,
      found: true,
    };
  }, [visibleRows.length, totals, stageCode, deptLabel]);

  const tableData = useMemo(() => (totalRow ? [...visibleRows, totalRow] : visibleRows), [visibleRows, totalRow]);

  /* ── KPI values (screen + exports) ─────────────────────────────────── */
  const prodSub = getUnitBreakdownSubtext(totals.production, stageCode, totals.uom, '');
  const prodQtyText = totals.mixed ? 'Mixed UOM' : `${fmtDisplayQty(totals.production, totals.uom)} ${totals.uom}`;
  const prodSecondary = [
    !totals.mixed && prodSub ? prodSub.grossText : null,
    totals.uom === 'KG' ? null : `${fmtDisplayKg(totals.productionKg)} KG`,
  ].filter(Boolean).join(' · ');

  const kpis: ProductionLedgerExportKpi[] = [
    {
      title: 'SELECTED DEPARTMENT',
      value: `${stageCode} — ${deptLabel}`,
      sub: `${divisionName} · ${visibleRows.length} active item${visibleRows.length === 1 ? '' : 's'}`,
    },
    {
      title: isPeriod ? 'DATE RANGE' : 'PRODUCTION CUTOFF',
      value: endDate,
      sub: isPeriod ? `${periodLabel}: ${win.periodFrom} to ${endDate}` : `Anchored: ${monthFrom}`,
    },
    {
      title: isPeriod ? 'DEPT PRODUCTION (PERIOD)' : 'DEPT PRODUCTION (TODAY)',
      value: prodQtyText,
      sub: prodSecondary || (totals.uom === 'KG' ? 'Raw material weight' : '—'),
    },
    {
      title: 'DEPARTMENT RECONCILIATION',
      value: totals.balanced ? '100% Balanced' : 'Discrepancy Detected',
      sub: 'Op + Prod - Issuance = Closing',
    },
  ];

  /* ── Exports ───────────────────────────────────────────────────────── */
  const buildExportPayload = (): ProductionLedgerExportOptions => {
    const footer: ProductionLedgerExportFooter = {
      label: 'DEPARTMENT GRAND TOTAL',
      caption: `${visibleRows.length} Active Items`,
      uom: totals.mixed ? 'MIXED' : totals.uom,
      opBalance: totals.opBalance,
      production: totals.production,
      subTotal: totals.subTotal,
      issuance: totals.issuance,
      closing: totals.closing,
      totalWeightKg: totals.totalWeightKg,
      rejTodayQty: totals.rejTodayQty,
      rejTodayKg: totals.rejTodayKg,
      rejTotalQty: totals.rejTotalQty,
      rejTotalKg: totals.rejTotalKg,
    };
    const summary = {
      found: visibleRows.length,
      total: visibleRows.length,
      balanced: totals.balanced,
      totalPacked: totals.production,
      packedUom: totals.mixed ? 'PCS' : totals.uom,
    };
    return {
      companyName: LETTERHEAD.company,
      subtitle: LETTERHEAD.subtitle,
      reportTitle: 'Dept-Wise Production Ledger',
      divisionName,
      viewMode,
      endDate,
      monthFrom,
      rangeStart: win.periodFrom,
      showAll: false,
      fileStamp: `${endDate}-${dayjs().format('HHmmss')}`,
      fileBaseName: `dept-wise-production-ledger-${(dept?.label ?? 'department').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      sectionPrefix: 'DEPARTMENT: ',
      kpis,
      footer,
      summary,
      chains: [
        {
          key: dept?.id ?? 'dept',
          label: `${stageCode} — ${deptLabel} (${divisionName})`,
          fgItemCode: '',
          summary,
          rows: visibleRows.map((r) => ({
            key: r.key,
            order: r.order,
            stage: r.stage,
            stageLabel: r.stageLabel,
            departmentName: departmentName(r),
            itemCode: r.itemCode,
            itemName: r.itemName,
            splitSide: r.splitSide,
            uomCode: r.uomCode,
            opBalance: r.opBalance,
            production: r.production,
            subTotal: r.subTotal,
            issuance: r.issuance,
            suppressed: r.suppressed,
            closingPieces: r.closingPieces,
            perPieceWeight: r.perPieceWeight,
            totalWeight: r.totalWeight,
            scrapTodayPcs: r.scrapTodayPcs,
            scrapTodayKg: r.scrapTodayKg,
            scrapMonthPcs: r.scrapMonthPcs,
            scrapMonthKg: r.scrapMonthKg,
            remarks: r.remarks ?? '—',
            found: r.found,
          })),
        },
      ],
    };
  };

  const guardEmpty = (): boolean => {
    if (visibleRows.length === 0) {
      message.warning('No department items to export');
      return false;
    }
    return true;
  };

  const handleExcel = async () => {
    if (!guardEmpty()) return;
    try {
      await exportProductionLedgerExcel(buildExportPayload());
      message.success('Excel workbook exported');
    } catch {
      message.error('Excel export failed');
    }
  };

  const handlePdf = async () => {
    if (!guardEmpty()) return;
    try {
      await exportProductionLedgerPdf(buildExportPayload());
      message.success('PDF downloaded');
    } catch {
      message.error('PDF export failed');
    }
  };

  const handlePrint = async () => {
    if (!guardEmpty()) return;
    try {
      await printProductionLedgerReport(buildExportPayload());
    } catch {
      message.error('Print preparation failed');
    }
  };

  const handleWhatsApp = () => {
    if (!guardEmpty()) return;
    const q = (v: number, r: LedgerMetrics) => `${fmtDisplayQty(v, r.uomCode)} ${r.uomCode ?? ''}`.trim();
    const itemRows = visibleRows
      .map((r, i) => [
        `*${i + 1}. ${r.itemCode}* — ${r.itemName}`,
        `   Op: ${q(r.opBalance, r)} | Prod: ${q(r.production, r)} | Iss: ${q(r.issuance, r)} | Close: ${q(r.closingPieces, r)}`,
      ].join('\n'))
      .join('\n');
    const tq = (v: number) => (totals.mixed ? fmtDisplayQty(v, 'KG') : `${fmtDisplayQty(v, totals.uom)} ${totals.uom}`);
    const text = renderWhatsAppTemplate('[PROD-DEPT-LEDGER]', {
      company: LETTERHEAD.company,
      division: divisionName,
      department: `${stageCode} — ${deptLabel}`,
      date: isPeriod ? `${periodLabel}: ${win.periodFrom} to ${endDate}` : endDate,
      item_count: String(visibleRows.length),
      item_rows: itemRows,
      opening: tq(totals.opBalance),
      production: tq(totals.production),
      issuance: tq(totals.issuance),
      closing: tq(totals.closing),
      weight: `${fmtDisplayKg(totals.totalWeightKg)} KG`,
      rejection_today: `${fmtDisplayQty(totals.rejTodayQty, 'PCS')} / ${fmtDisplayKg(totals.rejTodayKg)} KG`,
      rejection_total: `${fmtDisplayQty(totals.rejTotalQty, 'PCS')} / ${fmtDisplayKg(totals.rejTotalKg)} KG`,
      reconciliation: totals.balanced ? '100% Balanced ✓' : 'Discrepancy detected',
    });
    window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
  };

  /* ── Global header actions ─────────────────────────────────────────── */
  const actionsRef = useRef({ handleExcel, handlePdf, handlePrint, handleWhatsApp });
  useEffect(() => {
    actionsRef.current = { handleExcel, handlePdf, handlePrint, handleWhatsApp };
  });

  useEffect(() => {
    const store = useHeaderActions.getState();
    store.claimActionsSlot(routePath);
    return () => {
      store.clearHeaderActions(routePath);
      store.releaseActionsSlot(routePath);
    };
  }, [routePath]);

  useEffect(() => {
    const exportItems: MenuProps['items'] = [
      { key: 'excel', icon: <FileExcelOutlined style={{ color: token.colorSuccess }} />, label: 'Export to Excel (.xlsx)' },
      { key: 'pdf', icon: <FilePdfOutlined style={{ color: token.colorError }} />, label: 'Download PDF' },
      { key: 'print', icon: <PrinterOutlined />, label: 'Print Ledger' },
      { type: 'divider' },
      { key: 'whatsapp', icon: <WhatsAppOutlined style={{ color: token.colorSuccess }} />, label: 'Share on WhatsApp' },
    ];
    const actions: HeaderAction[] = [
      {
        key: 'dwl-status',
        node: loading ? (
          <Tag icon={<SyncOutlined spin />} color="processing" style={{ height: 32, display: 'inline-flex', alignItems: 'center', fontWeight: 700, borderRadius: 16, padding: '4px 12px' }}>
            Loading...
          </Tag>
        ) : loadStatus === 'success' ? (
          <Tag icon={<CheckCircleFilled />} color="success" style={{ height: 32, display: 'inline-flex', alignItems: 'center', fontWeight: 700, borderRadius: 16, padding: '4px 12px' }}>
            Ready
          </Tag>
        ) : (
          <Tag color="error" style={{ height: 32, display: 'inline-flex', alignItems: 'center', fontWeight: 700, borderRadius: 16, padding: '4px 12px' }}>
            Load Error
          </Tag>
        ),
      },
      {
        key: 'dwl-actions',
        node: (
          <Space.Compact size="middle">
            <Tooltip title="Reload the department ledger">
              <Button
                icon={<ReloadOutlined />}
                loading={loading}
                onClick={() => setTick((t) => t + 1)}
                style={{ borderColor: token.colorBorder, background: token.colorBgContainer, fontWeight: 600 }}
              >
                Refresh
              </Button>
            </Tooltip>
            <Dropdown
              disabled={loading}
              trigger={['click']}
              menu={{
                items: exportItems,
                onClick: ({ key }) => {
                  const a = actionsRef.current;
                  if (key === 'excel') void a.handleExcel();
                  else if (key === 'pdf') void a.handlePdf();
                  else if (key === 'print') void a.handlePrint();
                  else if (key === 'whatsapp') a.handleWhatsApp();
                },
              }}
            >
              <Button
                icon={<ExportOutlined />}
                style={{ borderColor: token.colorBorder, background: token.colorBgContainer, fontWeight: 600 }}
              >
                Export <DownOutlined />
              </Button>
            </Dropdown>
          </Space.Compact>
        ),
      },
    ];
    useHeaderActions.getState().setHeaderActions(actions, routePath);
  }, [routePath, loading, loadStatus, token]);

  /* ── Filters ───────────────────────────────────────────────────────── */
  const hasDraftChanges =
    draftDivisionId !== divisionId ||
    draftDeptId !== deptId ||
    !draftDate.isSame(date, 'day') ||
    draftPeriod !== period ||
    (draftPeriod === 'range' && !draftRangeStart.isSame(rangeStart, 'day'));

  const applyFilters = () => {
    setDivisionId(draftDivisionId);
    setDeptId(draftDeptId);
    setDate(draftDate);
    setPeriod(draftPeriod);
    setRangeStart(draftRangeStart);
  };

  const clearFilters = () => {
    const spoke = divisionsList.find((d) => /spoke/i.test(d.name));
    const yest = dayjs().subtract(1, 'day');
    setDivisionId(spoke?.id ?? 'ALL');
    setDraftDivisionId(spoke?.id ?? 'ALL');
    setDate(yest);
    setDraftDate(yest);
    setPeriod('daily');
    setDraftPeriod('daily');
    setRangeStart(yest);
    setDraftRangeStart(yest);
    setSearch('');
    setShowIdle(true);
  };

  const shiftDay = (delta: number) => {
    const next = date.add(delta, 'day');
    setDate(next);
    setDraftDate(next);
  };

  const kpiCard = (
    accent: string,
    icon: React.ReactNode,
    title: string,
    value: React.ReactNode,
    sub: React.ReactNode,
  ) => (
    <Col xs={24} sm={12} lg={6} style={{ display: 'flex' }}>
      <div
        style={{
          width: '100%',
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderTop: `3px solid ${accent}`,
          borderRadius: 10,
          padding: '14px 18px',
          boxShadow: token.boxShadowTertiary,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.6px', textTransform: 'uppercase', color: token.colorTextSecondary }}>
            {title}
          </div>
          <div style={{ marginTop: 4 }}>{value}</div>
          <div style={{ fontSize: 11.5, color: token.colorTextSecondary, marginTop: 2, fontWeight: 500 }}>{sub}</div>
        </div>
        <div
          style={{
            width: 44,
            height: 44,
            flexShrink: 0,
            borderRadius: 10,
            background: token.colorFillTertiary,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 22,
            color: accent,
          }}
        >
          {icon}
        </div>
      </div>
    </Col>
  );

  const monoValue = (text: React.ReactNode, color: string, size = 22) => (
    <span style={{ fontSize: size, fontWeight: 800, color, fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}>{text}</span>
  );

  return (
    <div className="iwl-page" style={{ padding: '8px 12px' }}>
      <style>{buildItemWiseLedgerCss(token)}</style>
      <style>{`
        .dwl-total-row > td {
          background: ${token.colorFillSecondary} !important;
          border-top: 2px solid ${token.colorBorder} !important;
          font-weight: 800 !important;
        }
      `}</style>

      <Card className="iwl-card" bordered={false} title={null}>
        {/* Letterhead */}
        <div className="iwl-letterhead">
          <div className="iwl-lh-left">
            <img src={getCompanyLogoUrl()} alt="Company logo" className="iwl-lh-logo" />
            <div className="iwl-lh-titles">
              <div className="iwl-lh-company">{LETTERHEAD.company}</div>
              <div className="iwl-lh-subtitle">{LETTERHEAD.subtitle}</div>
              <div className="iwl-lh-details">
                <span className="iwl-lh-detail-item"><strong>Report Title:</strong> Dept-Wise Production Ledger</span>
                <span className="iwl-lh-detail-sep">•</span>
                <span className="iwl-lh-detail-item"><strong>Division:</strong> {divisionName}</span>
                <span className="iwl-lh-detail-sep">•</span>
                <span className="iwl-lh-detail-item"><strong>Department:</strong> {stageCode ? `${stageCode} — ${deptLabel}` : '—'}</span>
              </div>
            </div>
          </div>
          <div className="iwl-lh-right">
            <div className="iwl-lh-date-label">PRODUCTION DATE</div>
            <div className="iwl-lh-date-val">{isPeriod ? `${win.periodFrom} → ${endDate}` : endDate}</div>
          </div>
        </div>

        {/* Filter bar: Search → Filters | Prev Day / Next Day */}
        <section
          className="erp-filter-bar iwl-no-print"
          aria-label="Dept-Wise Production Ledger filters"
          style={{
            background: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 12,
            padding: '12px 16px',
            marginBottom: 14,
            boxShadow: token.boxShadowTertiary,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              paddingBottom: filtersOpen ? 10 : 0,
              borderBottom: filtersOpen ? `1px solid ${token.colorBorderSecondary}` : 'none',
              marginBottom: filtersOpen ? 12 : 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <Input
                allowClear
                prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
                placeholder="Search item code or name"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ width: screens.md ? 280 : 200, borderRadius: 8 }}
              />
              <Button
                type={filtersOpen ? 'primary' : 'default'}
                icon={<FilterOutlined />}
                onClick={() => setFiltersOpen((p) => !p)}
                style={{ fontWeight: 600, borderRadius: 8 }}
              >
                {filtersOpen ? 'Close Filters' : 'Filters'}
                {hasDraftChanges && <Badge status="processing" style={{ marginLeft: 6 }} />}
              </Button>
              <Tag style={{ margin: 0, borderRadius: 12 }}><strong>Division:</strong> {divisionName}</Tag>
              <Tag style={{ margin: 0, borderRadius: 12 }}><strong>Department:</strong> {stageCode ? `${stageCode} — ${deptLabel}` : '—'}</Tag>
              <Tag style={{ margin: 0, borderRadius: 12 }}><strong>Ledger Mode:</strong> {periodLabel}</Tag>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginLeft: 'auto' }}>
              {loading ? (
                <Text type="secondary"><SyncOutlined spin /> Loading {endDate}...</Text>
              ) : loadStatus === 'success' ? (
                <Text style={{ color: token.colorSuccess, fontWeight: 600 }}><CheckCircleFilled /> Loaded &amp; Ready</Text>
              ) : null}
              <Space.Compact>
                <Button icon={<LeftOutlined />} disabled={loading} onClick={() => shiftDay(-1)}>Prev Day</Button>
                <Button disabled={loading} onClick={() => shiftDay(1)}>Next Day <RightOutlined /></Button>
              </Space.Compact>
            </div>
          </div>

          {filtersOpen && (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: screens.lg ? 'repeat(4, 1fr)' : screens.md ? 'repeat(2, 1fr)' : '1fr',
                  gap: 10,
                }}
              >
                <CardSelectDropdown
                  label="Division"
                  title="Switch Division"
                  subtitle="Production division"
                  allLabel="All Divisions"
                  allSubtitle="Every division"
                  icon={<ShopOutlined />}
                  options={divisionsList.map((d) => ({ id: d.id, name: d.name, code: d.divisionCode, subtext: 'Production Division' }))}
                  activeId={draftDivisionId === 'ALL' ? undefined : draftDivisionId}
                  onSelect={(v) => setDraftDivisionId(v ?? 'ALL')}
                />
                <CardSelectDropdown
                  label="Department / Stage"
                  title="Select Department / Stage"
                  subtitle="Every running item of the department on one sheet"
                  hideAllOption
                  icon={<ApartmentOutlined />}
                  options={draftDeptOptions.map((d) => ({ id: d.id, name: d.label, code: d.stage, subtext: 'Production Stage' }))}
                  activeId={draftDeptId || undefined}
                  onSelect={(v) => v && setDraftDeptId(v)}
                />
                <CardSelectDropdown
                  label="Ledger Mode"
                  title="Select Ledger Mode"
                  subtitle="Single-day rolling or period window"
                  hideAllOption
                  icon={<AppstoreOutlined />}
                  options={PERIOD_OPTIONS.map((p) => ({ id: p.id, name: p.name, code: p.code, subtext: p.subtext }))}
                  activeId={draftPeriod}
                  onSelect={(v) => {
                    const next = (v as LedgerPeriod) || 'daily';
                    setDraftPeriod(next);
                    if (next === 'range' && draftRangeStart.isAfter(draftDate, 'day')) setDraftRangeStart(draftDate);
                  }}
                />
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    borderRadius: 10,
                    padding: '6px 10px',
                  }}
                >
                  <CalendarOutlined style={{ color: token.colorPrimary, fontSize: 16 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: token.colorTextSecondary, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      {draftPeriod === 'range' ? 'Date Range' : draftPeriod === 'daily' ? 'Production Date' : 'Period End Date'}
                    </div>
                    {draftPeriod === 'range' ? (
                      <DatePicker.RangePicker
                        value={[draftRangeStart, draftDate]}
                        allowClear={false}
                        format="YYYY-MM-DD"
                        variant="borderless"
                        size="small"
                        style={{ width: '100%', padding: 0, fontWeight: 700 }}
                        onChange={(v) => {
                          if (v && v[0] && v[1]) {
                            setDraftRangeStart(v[0]);
                            setDraftDate(v[1]);
                          }
                        }}
                      />
                    ) : (
                      <DatePicker
                        value={draftDate}
                        allowClear={false}
                        format="YYYY-MM-DD"
                        variant="borderless"
                        size="small"
                        style={{ width: '100%', padding: 0, fontWeight: 700 }}
                        onChange={(d) => d && setDraftDate(d)}
                      />
                    )}
                    {draftPeriod === 'mtd' || draftPeriod === 'ytd' ? (
                      <div style={{ fontSize: 10.5, color: token.colorTextTertiary }}>
                        From {periodStartFor(draftPeriod, draftDate, draftRangeStart).format('YYYY-MM-DD')}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                  paddingTop: 10,
                  marginTop: 10,
                  borderTop: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Space wrap>
                  <Checkbox checked={showIdle} onChange={(e) => setShowIdle(e.target.checked)}>
                    Include idle items (no stock or movement)
                  </Checkbox>
                  <Button icon={<ClearOutlined />} onClick={clearFilters} style={{ borderRadius: 8 }}>
                    Clear Filters
                  </Button>
                </Space>
                <Button type="primary" icon={<SearchOutlined />} onClick={applyFilters} style={{ fontWeight: 600, borderRadius: 8, minWidth: 120 }}>
                  {hasDraftChanges ? 'Apply Filters *' : 'Apply Filters'}
                </Button>
              </div>
            </>
          )}
        </section>

        {/* KPI cards */}
        <Row gutter={[16, 16]} className="iwl-no-print" style={{ marginBottom: 18 }} align="stretch">
          {kpiCard(
            token.colorPrimary,
            <ApartmentOutlined />,
            'SELECTED DEPARTMENT',
            monoValue(stageCode ? `${stageCode} — ${deptLabel}` : '—', token.colorText, 18),
            `${divisionName} · ${visibleRows.length} active item${visibleRows.length === 1 ? '' : 's'}`,
          )}
          {kpiCard(
            token.colorInfo,
            <CalendarOutlined />,
            isPeriod ? 'DATE RANGE' : 'PRODUCTION CUTOFF',
            monoValue(endDate, token.colorText, 20),
            <span style={{ color: token.colorInfo }}>
              {isPeriod ? `${periodLabel}: ${win.periodFrom} → ${endDate}` : `Anchored: ${monthFrom}`}
            </span>,
          )}
          {kpiCard(
            token.colorSuccess,
            <ThunderboltOutlined />,
            isPeriod ? 'DEPT PRODUCTION (PERIOD)' : 'DEPT PRODUCTION (TODAY)',
            monoValue(prodQtyText, token.colorSuccess, 20),
            prodSecondary || (totals.uom === 'KG' ? 'Raw material weight' : '—'),
          )}
          {kpiCard(
            totals.balanced ? token.colorPrimary : token.colorError,
            <SafetyCertificateOutlined />,
            'DEPARTMENT RECONCILIATION',
            <Tag color={totals.balanced ? 'purple' : 'error'} style={{ fontSize: 13, fontWeight: 700, padding: '3px 10px', borderRadius: 6 }}>
              {totals.balanced ? '100% Balanced ✓' : 'Discrepancy Detected'}
            </Tag>,
            'Op + Prod − Issuance = Closing',
          )}
        </Row>

        <Spin spinning={loading} size="large" tip={`Recalculating department balances for ${endDate}...`}>
          {error ? <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} /> : null}
          {visibleRows.length === 0 && !loading ? (
            <Empty
              description={
                search.trim()
                  ? 'No department items match the search'
                  : showIdle
                  ? 'No items are mapped to this department'
                  : 'No running items in this department for the selected date. Tick "Include idle items" under Filters to list every mapped item.'
              }
            />
          ) : (
            <div className="iwl-grid">
              <div className="iwl-grid-head">
                <Typography.Title level={5} className="iwl-grid-title" style={{ marginBottom: 0 }}>
                  <span style={{ color: STAGE_TEXT_COLOR[stageCode] ?? token.colorText }}>{stageCode}</span> — {deptLabel}
                  <Text type="secondary" className="iwl-grid-sub" style={{ fontSize: 12, fontWeight: 400, marginLeft: 8 }}>
                    {divisionName} · {visibleRows.length} item{visibleRows.length === 1 ? '' : 's'}
                  </Text>
                </Typography.Title>
              </div>
              <div className="iwl-grid-table">
                <Table
                  columns={columns as any}
                  dataSource={tableData}
                  rowKey="key"
                  rowClassName={(record: LedgerMetrics, index: number) => {
                    if (record.key === TOTAL_ROW_KEY) return 'dwl-total-row';
                    return index % 2 === 1 ? 'iwl-row-alt' : '';
                  }}
                  pagination={false}
                  scroll={{ x: 1400 }}
                  size="small"
                  bordered
                />
              </div>
            </div>
          )}
        </Spin>

        <Alert
          type="info"
          showIcon
          className="iwl-no-print"
          style={{ marginTop: 12 }}
          message="Department ledger rules"
          description={
            <>
              Computed <strong>{isPeriod ? `for ${win.periodFrom} to ${endDate}` : `as-on ${endDate}`}</strong> with the same stock-ledger engine as the Item-Wise Production Ledger.
              <em> Opening</em> covers every prior day, <em>Production</em> this day only, <em>Issuance</em> is the recorded OUT,
              and <strong>Closing = (Opening + Production) − Issuance</strong>. Items shared by several finished-good chains are
              listed once. Part rejection: today vs. cumulative from {monthFrom}.
            </>
          }
        />

        <ItemStockLedgerModal
          open={Boolean(selectedLedgerItem)}
          itemId={selectedLedgerItem?.itemId || null}
          itemCode={selectedLedgerItem?.itemCode}
          itemName={selectedLedgerItem?.itemName}
          onClose={() => setSelectedLedgerItem(null)}
        />
      </Card>
    </div>
  );
};

export default DeptWiseProductionLedger;
