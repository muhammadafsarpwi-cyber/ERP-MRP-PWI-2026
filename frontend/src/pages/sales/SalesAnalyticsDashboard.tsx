import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Card, Row, Col, Table, Tabs, Select, DatePicker, Button,
  Tag, Progress, Space, Typography, App, Drawer, Descriptions,
  Segmented, Dropdown, Tooltip, Alert, Input,
} from 'antd';
import {
  DashboardOutlined, ShoppingCartOutlined, InboxOutlined,
  CheckCircleOutlined, ClockCircleOutlined, DollarOutlined,
  BarChartOutlined, ReloadOutlined, FileExcelOutlined, PrinterOutlined,
  UserOutlined, AppstoreOutlined, BuildOutlined, ArrowUpOutlined,
  AlertOutlined, SafetyCertificateOutlined,
  FileTextOutlined, SwapOutlined, TrophyOutlined,
  RollbackOutlined, TableOutlined, WhatsAppOutlined, DownOutlined,
  SearchOutlined, GoldOutlined, FilePdfOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { formatDecimal } from '../../utils/numberFormat';
import {
  NippleDemandStockBalanceCard,
  computeNippleDemandRows,
} from '../../components/analytics/NippleDemandStockBalanceCard';
import CustomerItemDispatchMatrix, { type DispatchMatrixHeaderActions } from './CustomerItemDispatchMatrix';
import PageHeader from '../../components/shared/PageHeader';
import {
  ExecutiveKpiCard,
  SectionCaption,
  useAnalyticsSurfaceVars,
  usePrintMode,
  divisionUnit,
  packUnitFor,
  packUnitWord,
  diagonalExpandIcon,
  SA_TABLE_EXPANDABLE,
  sellingUnitOf,
  divisionLabel,
  formatQtyParts,
  mergeQtyParts,
  sumByUnit,
  type AnalyticsDivision,
  type QtyPart,
} from './salesAnalyticsUi';
import usePermission from '../../hooks/usePermission';
import FgrAvailablePanel from './FgrAvailablePanel';
import { splitFulfillmentOrders, fgrUnitOf, fgrPackUnitOf, filterFgrRows, type FgrRow } from './fulfillmentView.util';
import { applyFgrItemMasters, buildFgrAvailableDispatchWhatsApp, type FgrItemMaster } from './fgrAvailableWhatsApp';
import { buildWhatsAppShareUrl } from '../../utils/whatsappTemplateRenderer';
import { findDefaultOrderCommandDivision } from './orderCommandFilters.util';
import {
  exportSalesAnalyticsExcel,
  exportSalesAnalyticsPdf,
  printSalesAnalyticsReport,
  type ReportColumn,
  type ReportSection,
  type SalesAnalyticsReport,
} from './salesAnalyticsExport';
import './SalesInvoiceManagement.css';

const { Title, Text } = Typography;
const { RangePicker } = DatePicker;

interface ActionKpiCardProps {
  value: string | number;
  label: string;
  icon: React.ReactNode;
  /** Semantic accent colour for the card's accent bar and icon badge. */
  accent: string;
  actionText?: string;
  onAction?: () => void;
  prefix?: string;
  suffix?: string;
  stepBadge?: string;
  subLabel?: string;
}

/** Compact executive KPI card (formats numeric values; see ExecutiveKpiCard). */
const ActionKpiCard: React.FC<ActionKpiCardProps> = ({
  value,
  label,
  icon,
  accent,
  actionText,
  onAction,
  prefix,
  suffix,
  stepBadge,
  subLabel,
}) => (
  <ExecutiveKpiCard
    value={typeof value === 'number' ? formatDecimal(value, 0) : value}
    label={label}
    icon={icon}
    accent={accent}
    prefix={prefix}
    suffix={suffix}
    step={stepBadge}
    sub={subLabel}
    actionText={actionText}
    onAction={onAction}
  />
);

// Types
interface DashboardKPIs {
  totalSalesOrders: number;
  openOrders: number;
  ordersInProduction: number;
  finishedGoodsReady: number;
  pendingDelivery: number;
  deliveredOrders: number;
  invoicedAmount: number;
  paidAmount: number;
  outstandingAmount: number;
  grossSales?: number;
  returnCount?: number;
  returnAmount?: number;
  creditNotesCount?: number;
  creditNoteAmount?: number;
  netSales?: number;
  reconciledOutstanding?: number;
  // 5-Step Management Analytics Flow (in Gross / GRS)
  totalOrderDemand?: number;
  dispatchedVolume?: number;
  netPendingOrders?: number;
  availableFgStock?: number;
  netDeficitForProduction?: number;
}

interface PipelineStage {
  stage: string;
  title: string;
  count: number;
  value: number;
  unit: string;
  color: string;
}

interface CustomerAnalytics {
  customerId: string;
  masterCustomerId?: string;
  customerCode: string;
  customerName: string;
  customerStatus: string;
  paymentTerms: string;
  totalQuotations: number;
  totalSalesOrders: number;
  orderedQuantity: number;
  producedQuantity: number;
  deliveredQuantity: number;
  returnedQuantity?: number;
  netSoldQuantity?: number;
  invoicedAmount: number;
  paidAmount: number;
  returnAmount?: number;
  creditNoteAmount?: number;
  netSales?: number;
  outstandingAmount: number;
  lastOrderDate: string | null;
  lastDeliveryDate: string | null;
  lastInvoiceDate: string | null;
  lastSaleDate?: string | null;
  lastReturnDate?: string | null;
}

interface ItemSalesAnalysis {
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uom: string;
  customerCount: number;
  orderedQuantity: number;
  producedQuantity: number;
  finishedGoodsAvailable: number;
  deliveredQuantity: number;
  invoicedQuantity: number;
  returnedQuantity: number;
  netSoldQuantity: number;
  salesAmount: number;
  invoicedValue?: number;
  returnValue?: number;
  netSalesValue?: number;
  averageSellingPrice: number;
  lastSaleDate: string | null;
}

interface MatrixCell {
  customerId: string;
  customerCode: string;
  customerName: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  ordered: number;
  produced: number;
  delivered: number;
  returned?: number;
  netSold?: number;
  invoiced: number;
  paid?: number;
  outstanding?: number;
}

interface OrderFulfillment {
  orderId: string;
  orderNumber: string;
  customerId: string;
  customerName: string;
  orderDate: string;
  status: string;
  orderedQuantity: number;
  producedQuantity: number;
  finishedGoodsAvailable: number;
  deliveredQuantity: number;
  remainingDeliveryQuantity: number;
  fulfillmentPercentage: number;
  items: Array<{
    itemId: string;
    itemCode: string;
    itemName: string;
    orderedQuantity: number;
    producedQuantity: number;
    finishedGoodsAvailable: number;
    deliveredQuantity: number;
    remainingDeliveryQuantity: number;
    fulfillmentPercentage: number;
  }>;
}

interface FinishedGoodsAvailability {
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  onHand: number;
  reserved: number;
  available: number;
  openSalesOrderQuantity: number;
  safetyStock: number;
  requiredStock: number;
  projectedBalance: number;
  status: string;
}

interface CustomerOutstanding {
  customerId: string;
  customerCode: string;
  customerName: string;
  invoiceCount: number;
  invoiceAmount: number;
  paidAmount: number;
  outstanding: number;
  oldestOutstandingDate: string | null;
  latestInvoiceDate: string | null;
  paymentTerms: string;
  customerStatus: string;
}

export const renderItemNameWithParts = (name: string, code?: string) => {
  if (!name) return <span>—</span>;
  const hasUnderscore = name.includes('_');
  if (!hasUnderscore) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, whiteSpace: 'nowrap' }}>
        <span style={{ fontWeight: 700, color: 'var(--sa-text, var(--inv-text-primary))', fontSize: 13, letterSpacing: -0.2 }}>
          {name}
        </span>
        {code && (
          <div>
            <Tag color="cyan" style={{ fontSize: 10.5, fontWeight: 700, margin: 0, padding: '0.5px 6px', borderRadius: 4, letterSpacing: 0.5 }}>
              {code}
            </Tag>
          </div>
        )}
      </div>
    );
  }

  const [spokePart, ...nippleParts] = name.split('_');
  const nipplePart = nippleParts.join('_').trim();

  // Dynamic distinct colors for different nipple types
  const getNippleColor = (n: string) => {
    const upper = n.toUpperCase();
    if (upper.includes('RM')) return 'geekblue';
    if (upper.includes('CD')) return 'purple';
    if (upper.includes('S9') || upper.includes('125')) return 'cyan';
    if (upper.includes('225')) return 'blue';
    if (upper.includes('FRONT') || upper.includes('DS')) return 'orange';
    return 'volcano';
  };

  const tagColor = getNippleColor(nipplePart);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, whiteSpace: 'nowrap' }}>
      <span style={{ fontWeight: 700, color: 'var(--sa-text, var(--inv-text-primary))', fontSize: 13, letterSpacing: -0.2 }}>
        {spokePart.trim()}
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 1 }}>
        {nipplePart && (
          <Tag color={tagColor} style={{ fontWeight: 700, fontSize: 11, margin: 0, padding: '0.5px 7px', borderRadius: 4 }}>
            {nipplePart}
          </Tag>
        )}
        {code && (
          <Tag color="geekblue" style={{ fontSize: 10.5, fontWeight: 800, margin: 0, padding: '0.5px 7px', borderRadius: 4, letterSpacing: 0.5 }}>
            {code}
          </Tag>
        )}
      </div>
    </div>
  );
};

const TAB_TITLES: Record<string, string> = {
  dashboard: 'Pipeline Overview',
  customer_analytics: 'Customer Rankings',
  item_analytics: 'Items & FG',
  dispatch_matrix: 'Dispatch Matrix',
  fulfillment: 'Order Fulfillment',
  fgr_available: 'FGR Available',
  outstanding: 'Statements',
};

const PERIOD_LABELS: Record<string, string> = {
  all: 'All Time',
  today: 'Today',
  this_week: 'This Week',
  this_month: 'This Month',
  this_quarter: 'This Quarter',
  this_year: 'This Year',
  custom: 'Custom Range',
};

const STAGE_UNIT_LABEL: Record<string, string> = {
  QUOTATION: 'quotes',
  SALES_ORDER: 'orders',
  PRODUCTION: 'entries',
  DELIVERY: 'dispatches',
  INVOICE: 'invoices',
  SALES_RETURN: 'returns',
  CREDIT_NOTE: 'notes',
  PAYMENT: 'payments',
};

const getStageMeta = (stage: string) => {
  switch (stage) {
    case 'QUOTATION':
      return { icon: <FileTextOutlined />, subLabel: 'Quoted Pipeline', bg: 'rgba(24, 144, 255, 0.08)' };
    case 'SALES_ORDER':
      return { icon: <ShoppingCartOutlined />, subLabel: 'Gross Order Book', bg: 'rgba(168, 85, 247, 0.09)' };
    case 'PRODUCTION':
      return { icon: <BuildOutlined />, subLabel: 'Shopfloor Demand', bg: 'rgba(249, 115, 22, 0.08)' };
    case 'FINISHED_GOODS':
      return { icon: <InboxOutlined />, subLabel: 'Warehouse FG Stock', bg: 'rgba(20, 184, 166, 0.09)' };
    case 'DELIVERY':
      return { icon: <SwapOutlined />, subLabel: 'Dispatched Goods', bg: 'rgba(234, 179, 8, 0.08)' };
    case 'INVOICE':
      return { icon: <DollarOutlined />, subLabel: 'Billed Revenue', bg: 'rgba(59, 130, 246, 0.09)' };
    case 'SALES_RETURN':
      return { icon: <RollbackOutlined />, subLabel: 'Returns / Reversals', bg: 'rgba(239, 68, 68, 0.08)' };
    case 'CREDIT_NOTE':
      return { icon: <SafetyCertificateOutlined />, subLabel: 'Credit Adjustments', bg: 'rgba(168, 85, 247, 0.08)' };
    case 'PAYMENT':
      return { icon: <CheckCircleOutlined />, subLabel: 'Collected Inflow', bg: 'rgba(34, 197, 94, 0.09)' };
    default:
      return { icon: <BarChartOutlined />, subLabel: 'Pipeline Stage', bg: 'rgba(255, 255, 255, 0.04)' };
  }
};

// ===================== DIVISION-SCOPED DATA HELPERS =====================

interface DashboardDivisionPart {
  division: AnalyticsDivision | null;
  unit: string;
  kpis: Partial<DashboardKPIs>;
  pipeline: PipelineStage[];
  topCustomers: any[];
  topItems: any[];
  nipple: any[];
}

interface MergedPipelineStage extends PipelineStage {
  /** Quantity value per unit (empty for PKR stages). */
  valueParts: QtyPart[];
}

interface ExecutiveMetrics {
  totalOrderDemand: number;
  dispatchedVolume: number;
  netPendingOrders: number;
  availableFgStock: number;
  netDeficitForProduction: number;
}

/** Tag rows with the division they were loaded for and that division's unit. */
const tagDivisionRows = (rows: any[] | undefined, division: AnalyticsDivision | null, unit: string): any[] =>
  (Array.isArray(rows) ? rows : []).map((r) => ({
    ...r,
    __unit: unit,
    __divisionId: division?.id,
    __divisionName: division?.name,
  }));

const collectDivisionRows = (
  results: Array<{ division: AnalyticsDivision | null; unit: string; res: any }>,
): any[] => results.flatMap(({ division, unit, res }) => (res?.success ? tagDivisionRows(res.data, division, unit) : []));

/** Sum every numeric field across objects; a field absent everywhere stays absent. */
const sumNumericFields = (items: Array<Record<string, any>>): Record<string, number> => {
  const out: Record<string, number> = {};
  items.forEach((obj) => {
    Object.keys(obj || {}).forEach((k) => {
      const v = Number(obj[k]);
      if (obj[k] !== null && obj[k] !== undefined && obj[k] !== '' && Number.isFinite(v)) {
        out[k] = (out[k] || 0) + v;
      }
    });
  });
  return out;
};

/** Merge per-division pipelines: counts and PKR values add up, quantities stay split by unit. */
const mergePipelineParts = (parts: DashboardDivisionPart[]): MergedPipelineStage[] => {
  const byStage = new Map<string, MergedPipelineStage>();
  parts.forEach((part) => {
    part.pipeline.forEach((p) => {
      const isMoney = p.unit === 'PKR';
      const existing = byStage.get(p.stage);
      const valuePart = isMoney ? [] : [{ qty: Number(p.value) || 0, unit: part.unit }];
      if (!existing) {
        byStage.set(p.stage, {
          ...p,
          count: Number(p.count) || 0,
          value: isMoney ? Number(p.value) || 0 : 0,
          valueParts: valuePart,
        });
      } else {
        existing.count += Number(p.count) || 0;
        if (isMoney) existing.value += Number(p.value) || 0;
        existing.valueParts = mergeQtyParts([...existing.valueParts, ...valuePart]);
      }
    });
  });
  return Array.from(byStage.values());
};

/**
 * Rankings loaded per division. Money and order-count metrics rank across all
 * rows; a quantity metric ranks within each division, because GRS, M and KG
 * cannot be compared.
 */
const rerankAcrossDivisions = (rows: any[], metric: string, multiDivision: boolean): any[] => {
  if (!multiDivision) return rows;
  const byValue = (a: any, b: any) => (Number(b.metricValue) || 0) - (Number(a.metricValue) || 0);
  if (metric !== 'deliveredQuantity') {
    return [...rows].sort(byValue).map((r, idx) => ({ ...r, rank: idx + 1 }));
  }
  const groups = new Map<string, any[]>();
  rows.forEach((r) => {
    const key = String(r.__divisionId || '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  });
  return Array.from(groups.values()).flatMap((g) => [...g].sort(byValue).map((r, idx) => ({ ...r, rank: idx + 1 })));
};

/** The 5-step demand → dispatch → pending → FG → deficit flow for one division (one unit). */
const computeExecutiveMetrics = (
  kpis: Partial<DashboardKPIs>,
  topItems: any[],
  fulfillmentRows: any[],
): ExecutiveMetrics => {
  const sum = (rows: any[], field: string) => rows.reduce((s, r) => s + (Number(r[field]) || 0), 0);
  // 1. Total order demand
  const demand = Number(
    kpis.totalOrderDemand !== undefined
      ? kpis.totalOrderDemand
      : topItems.length > 0
      ? sum(topItems, 'orderedQuantity')
      : sum(fulfillmentRows, 'orderedQuantity'),
  );
  // 2. Dispatched volume
  const dispatched = Number(
    kpis.dispatchedVolume !== undefined
      ? kpis.dispatchedVolume
      : topItems.length > 0
      ? sum(topItems, 'deliveredQuantity')
      : sum(fulfillmentRows, 'deliveredQuantity'),
  );
  // 3. Net pending orders = demand − dispatched
  const pending = Number(kpis.netPendingOrders !== undefined ? kpis.netPendingOrders : Math.max(0, demand - dispatched));
  // 4. Available FG stock (floor stock + packed)
  const fgStock = Number(
    kpis.availableFgStock !== undefined
      ? kpis.availableFgStock
      : kpis.finishedGoodsReady !== undefined && kpis.finishedGoodsReady < 50000
      ? kpis.finishedGoodsReady
      : sum(topItems, 'finishedGoodsAvailable'),
  );
  // 5. Net deficit for production = pending − FG stock
  const deficit = Number(
    kpis.netDeficitForProduction !== undefined ? kpis.netDeficitForProduction : Math.max(0, pending - fgStock),
  );
  return {
    totalOrderDemand: Math.round(demand),
    dispatchedVolume: Math.round(dispatched),
    netPendingOrders: Math.round(pending),
    availableFgStock: Math.round(fgStock),
    netDeficitForProduction: Math.round(deficit),
  };
};

export const SalesAnalyticsDashboard: React.FC = () => {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');
  const urlDivisionId = searchParams.get('divisionId') || undefined;

  // Active Tab (legacy ?tab=matrix links open the merged Dispatch Matrix tab)
  const normalizeTab = (tab: string | null): string | null => (tab === 'matrix' ? 'dispatch_matrix' : tab);
  const [activeTab, setActiveTab] = useState<string>(normalizeTab(urlTab) || 'dashboard');

  useEffect(() => {
    const next = normalizeTab(urlTab);
    if (next) {
      setActiveTab(next);
    }
  }, [urlTab]);

  const surfaceVars = useAnalyticsSurfaceVars();
  const printMode = usePrintMode();

  // Dispatch Matrix tab registers its own export / WhatsApp / refresh handlers here
  const matrixActionsRef = useRef<DispatchMatrixHeaderActions | null>(null);
  const [matrixLoading, setMatrixLoading] = useState<boolean>(false);

  // ===================== MASTER DIVISION FILTER =====================
  // Every tab is scoped to one division so customers and units (GRS / M / KG)
  // are never mixed. "All Divisions" loads each division separately and keeps
  // quantities split by unit.
  const { allowedDivisions, divisionsUnrestricted } = usePermission();
  const [divisions, setDivisions] = useState<AnalyticsDivision[]>([]);
  const [divisionId, setDivisionId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let list: AnalyticsDivision[] = [];
      try {
        const res: any = await apiService.get<any>('/divisions');
        const raw: any[] = Array.isArray(res)
          ? res
          : Array.isArray(res?.data?.data)
          ? res.data.data
          : Array.isArray(res?.data?.items)
          ? res.data.items
          : Array.isArray(res?.data)
          ? res.data
          : Array.isArray(res?.items)
          ? res.items
          : [];
        list = raw
          .filter((d: any) => d && d.isActive !== false)
          .map((d: any) => ({
            id: String(d.id || '').trim(),
            divisionCode: String(d.divisionCode || d.code || '').trim(),
            name: String(d.name || '').trim(),
          }))
          .filter((d) => d.id && d.name);
      } catch (err) {
        console.error('Failed to load divisions:', err);
      }
      if (list.length === 0) {
        list = allowedDivisions.map((d) => ({ id: d.id, divisionCode: d.divisionCode, name: d.name }));
      }
      if (!divisionsUnrestricted) {
        const allowed = new Set(allowedDivisions.map((d) => d.id));
        list = list.filter((d) => allowed.has(d.id));
      }
      // Sales Analytics lists only divisions that sell finished goods.
      list = list.filter((d) => sellingUnitOf(d) !== null);
      if (cancelled) return;
      setDivisions(list);
      setDivisionId((prev) => {
        if (prev && (prev === 'ALL' || list.some((d) => d.id === prev))) return prev;
        if (urlDivisionId === 'ALL' && list.length > 1) return 'ALL';
        if (urlDivisionId && list.some((d) => d.id === urlDivisionId)) return urlDivisionId;
        return findDefaultOrderCommandDivision(list)?.id || list[0]?.id || 'ALL';
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [allowedDivisions, divisionsUnrestricted, urlDivisionId]);

  const isAllDivisions = divisionId === 'ALL';
  const activeDivision = useMemo(
    () => (divisionId && divisionId !== 'ALL' ? divisions.find((d) => d.id === divisionId) : undefined),
    [divisionId, divisions],
  );
  const primaryUnit = activeDivision ? divisionUnit(activeDivision) : divisions.length === 1 ? divisionUnit(divisions[0]) : 'GRS';

  /** Divisions to query: one for a specific division, each allowed one for All Divisions. */
  const divisionScopes = useMemo<Array<AnalyticsDivision | null>>(() => {
    if (!divisionId) return [];
    if (divisionId === 'ALL') return divisions;
    return [activeDivision || { id: divisionId, divisionCode: '', name: 'Selected Division' }];
  }, [divisionId, divisions, activeDivision]);

  const divisionOptions = useMemo(
    () => [
      ...divisions.map((d) => ({ value: d.id, label: divisionLabel(d) })),
      ...(divisions.length > 1 ? [{ value: 'ALL', label: 'All Divisions' }] : []),
    ],
    [divisions],
  );

  // Filters
  const [period, setPeriod] = useState<string>('this_week');
  const [dateRange, setDateRange] = useState<[dayjs.Dayjs | null, dayjs.Dayjs | null] | null>(null);
  const [rankingMetric, setRankingMetric] = useState<string>('salesAmount');
  const [outstandingOnly, setOutstandingOnly] = useState<boolean>(false);
  const [customerViewMode, setCustomerViewMode] = useState<string>('table');

  // Loading States
  const [loading, setLoading] = useState<boolean>(false);

  // Data States
  const [kpis, setKpis] = useState<DashboardKPIs>({
    totalSalesOrders: 0,
    openOrders: 0,
    ordersInProduction: 0,
    finishedGoodsReady: 0,
    pendingDelivery: 0,
    deliveredOrders: 0,
    invoicedAmount: 0,
    paidAmount: 0,
    outstandingAmount: 0,
  });
  const [dashboardParts, setDashboardParts] = useState<DashboardDivisionPart[]>([]);
  /** Committed orders with no division (only checked in All Divisions). */
  const [unassignedOrderCount, setUnassignedOrderCount] = useState<number>(0);
  const [pipeline, setPipeline] = useState<MergedPipelineStage[]>([]);
  const [topCustomers, setTopCustomers] = useState<any[]>([]);
  const [topItems, setTopItems] = useState<any[]>([]);
  const [nippleAnalytics, setNippleAnalytics] = useState<any[]>([]);
  const [customerAnalytics, setCustomerAnalytics] = useState<CustomerAnalytics[]>([]);
  const [customerRankings, setCustomerRankings] = useState<any[]>([]);
  const [itemAnalytics, setItemAnalytics] = useState<ItemSalesAnalysis[]>([]);
  const [fulfillmentData, setFulfillmentData] = useState<OrderFulfillment[]>([]);
  const [fgAvailability, setFgAvailability] = useState<FinishedGoodsAvailability[]>([]);
  // Order Fulfillment: activity in the selected period (per division unit) and live FGR stock
  const [periodActivity, setPeriodActivity] = useState<Array<{ unit: string; data: any }>>([]);
  const [fgrRows, setFgrRows] = useState<FgrRow[]>([]);
  const [fgrSearch, setFgrSearch] = useState<string>('');
  const [fulfillmentSearch, setFulfillmentSearch] = useState<string>('');
  const [fulfillmentView, setFulfillmentView] = useState<string>('pending');
  const [outstandingReport, setOutstandingReport] = useState<CustomerOutstanding[]>([]);

  // Drawer / Statement States
  const [statementDrawerVisible, setStatementDrawerVisible] = useState<boolean>(false);
  const [selectedCustomer, setSelectedCustomer] = useState<any>(null);
  const [statementEntries, setStatementEntries] = useState<any[]>([]);
  const [statementLoading, setStatementLoading] = useState<boolean>(false);

  const buildPeriodParams = useCallback(() => {
    const params: Record<string, string> = { period };
    if (period === 'custom' && dateRange && dateRange[0] && dateRange[1]) {
      params.dateFrom = dateRange[0].format('YYYY-MM-DD');
      params.dateTo = dateRange[1].format('YYYY-MM-DD');
    }
    return params;
  }, [period, dateRange]);

  /** Call an analytics endpoint once per division in scope. */
  const fetchPerDivision = useCallback(
    async (path: string, params: Record<string, string>) =>
      Promise.all(
        divisionScopes.map(async (division) => {
          const res = await apiService.get<any>(path, division ? { ...params, divisionId: division.id } : params);
          return { division, unit: division ? divisionUnit(division) : 'GRS', res };
        }),
      ),
    [divisionScopes],
  );

  // Load Main Dashboard
  const loadDashboardData = useCallback(async () => {
    if (divisionScopes.length === 0) return;
    setLoading(true);
    try {
      const periodParams = buildPeriodParams();
      const [results, companyWide] = await Promise.all([
        fetchPerDivision('/sales/analytics/dashboard', periodParams),
        // All Divisions adds divisions up one by one, so an order with no
        // division would vanish; compare with the company-wide order count.
        divisionId === 'ALL'
          ? apiService.get<any>('/sales/analytics/dashboard', periodParams).catch(() => null)
          : Promise.resolve(null),
      ]);
      const parts: DashboardDivisionPart[] = results
        .filter((r) => r.res?.success && r.res?.data)
        .map(({ division, unit, res }) => {
          const d = res.data;
          return {
            division,
            unit,
            kpis: d.kpis || {},
            pipeline: d.salesPipeline || [],
            topCustomers: tagDivisionRows(d.customerSection?.topCustomersBySalesAmount, division, unit),
            topItems: tagDivisionRows(d.itemSection?.topSellingFinishedGoods, division, unit),
            nipple: d.nippleAnalytics || d.itemSection?.nippleAnalytics || [],
          };
        });
      setDashboardParts(parts);
      const perDivisionOrders = parts.reduce((sum, p) => sum + (Number(p.kpis.totalSalesOrders) || 0), 0);
      const companyOrders = Number(companyWide?.data?.kpis?.totalSalesOrders) || 0;
      setUnassignedOrderCount(companyWide?.success ? Math.max(0, companyOrders - perDivisionOrders) : 0);
      setKpis({
        totalSalesOrders: 0,
        openOrders: 0,
        ordersInProduction: 0,
        finishedGoodsReady: 0,
        pendingDelivery: 0,
        deliveredOrders: 0,
        invoicedAmount: 0,
        paidAmount: 0,
        outstandingAmount: 0,
        ...sumNumericFields(parts.map((p) => p.kpis)),
      });
      setPipeline(mergePipelineParts(parts));
      const salesValue = (r: any) => Number(r.invoicedAmount > 0 ? r.invoicedAmount : r.salesOrderAmount || r.salesAmount || r.netSalesValue || 0);
      setTopCustomers(parts.flatMap((p) => p.topCustomers).sort((a, b) => salesValue(b) - salesValue(a)));
      setTopItems(parts.flatMap((p) => p.topItems).sort((a, b) => salesValue(b) - salesValue(a)));
      // Nipple demand is a Spoke (GRS) concept
      setNippleAnalytics(parts.filter((p) => p.unit === 'GRS').flatMap((p) => p.nipple));
    } catch (err: any) {
      console.error('Failed to load dashboard:', err);
      message.error('Failed to load the Pipeline Overview');
    } finally {
      setLoading(false);
    }
  }, [divisionScopes, divisionId, fetchPerDivision, buildPeriodParams, message]);

  // Item-master weights and coil / carton sizes for FGR Available (the FGR API carries none).
  // Read fresh on every tab load and Refresh, so an item edited since is counted.
  const fgrItemMastersRef = useRef<Map<string, FgrItemMaster> | null>(null);
  const loadFgrItemMasters = useCallback(async (): Promise<Map<string, FgrItemMaster>> => {
    try {
      const res = await apiService.get<{ data?: FgrItemMaster[] }>(
        '/items',
        { view: 'directory', itemTypes: 'FINISHED_GOOD', limit: '5000' },
        { silent: true },
      );
      const list = Array.isArray(res?.data) ? res.data : [];
      const map = new Map(list.filter((i) => i?.id).map((i) => [String(i.id), i] as [string, FgrItemMaster]));
      if (map.size > 0) fgrItemMastersRef.current = map;
      return map.size > 0 ? map : fgrItemMastersRef.current || map;
    } catch {
      return fgrItemMastersRef.current || new Map();
    }
  }, []);

  // Load Tab-specific data
  const loadTabData = useCallback(async (tab: string) => {
    if (divisionScopes.length === 0) return;
    setLoading(true);
    try {
      const params = buildPeriodParams();

      if (tab === 'customer_analytics') {
        const [custResults, rankResults] = await Promise.all([
          fetchPerDivision('/sales/analytics/customer-analytics', params),
          fetchPerDivision('/sales/analytics/customer-rankings', { ...params, metric: rankingMetric }),
        ]);
        setCustomerAnalytics(collectDivisionRows(custResults));
        setCustomerRankings(rerankAcrossDivisions(collectDivisionRows(rankResults), rankingMetric, divisionScopes.length > 1));
      } else if (tab === 'item_analytics') {
        setItemAnalytics(collectDivisionRows(await fetchPerDivision('/sales/analytics/item-analytics', params)));
      } else if (tab === 'fulfillment') {
        const [fulResults, fgResults, activityResults, fgrResults, fgrMasters] = await Promise.all([
          fetchPerDivision('/sales/analytics/order-fulfillment', params),
          fetchPerDivision('/sales/analytics/finished-goods-availability', params),
          fetchPerDivision('/sales/analytics/fulfillment-period-activity', params),
          fetchPerDivision('/sales/analytics/fgr-available', {}),
          loadFgrItemMasters(),
        ]);
        setFulfillmentData(collectDivisionRows(fulResults));
        setFgAvailability(collectDivisionRows(fgResults));
        setPeriodActivity(
          activityResults
            .filter((r) => r.res?.success && r.res?.data)
            .map(({ unit, res }) => ({ unit, data: res.data })),
        );
        setFgrRows(applyFgrItemMasters(collectDivisionRows(fgrResults), fgrMasters));
      } else if (tab === 'fgr_available') {
        const [fgrResults, fgrMasters] = await Promise.all([
          fetchPerDivision('/sales/analytics/fgr-available', {}),
          loadFgrItemMasters(),
        ]);
        setFgrRows(applyFgrItemMasters(collectDivisionRows(fgrResults), fgrMasters));
      } else if (tab === 'outstanding') {
        // Amounts only (PKR), so All Divisions is a single company-wide call.
        const res = await apiService.get<any>('/sales/analytics/customer-outstanding', {
          ...params,
          ...(divisionId && divisionId !== 'ALL' ? { divisionId } : {}),
          outstandingOnly: outstandingOnly ? 'true' : 'false',
        });
        if (res?.success) setOutstandingReport(res.data || []);
      }
    } catch (err: any) {
      console.error(`Failed to load tab ${tab}:`, err);
      const msg = err?.response?.data?.message;
      message.error(
        Array.isArray(msg)
          ? String(msg[0])
          : `Failed to load ${tab.replace(/_/g, ' ')}`,
      );
    } finally {
      setLoading(false);
    }
  }, [divisionScopes, divisionId, fetchPerDivision, loadFgrItemMasters, buildPeriodParams, rankingMetric, outstandingOnly, message]);

  useEffect(() => {
    if (!divisionId || activeTab === 'dispatch_matrix') {
      return;
    }
    if (activeTab === 'dashboard') {
      loadDashboardData();
    } else {
      loadTabData(activeTab);
    }
  }, [activeTab, divisionId, loadDashboardData, loadTabData]);

  // Open Statement Drawer
  const handleOpenStatement = async (cust: any) => {
    setSelectedCustomer(cust);
    setStatementDrawerVisible(true);
    setStatementLoading(true);
    try {
      // Same division as the page; All Divisions shows the full ledger.
      const statementDivisionId = cust.__divisionId || (divisionId && divisionId !== 'ALL' ? divisionId : undefined);
      const res = await apiService.get<any>(
        `/customer/customers/${cust.customerId || cust.id}/statement`,
        statementDivisionId ? { divisionId: statementDivisionId } : undefined,
      );
      if (res?.success) {
        setStatementEntries(res.data.entries || []);
      }
    } catch (err: any) {
      // Fallback: show an empty statement but never fail silently
      console.error('Failed to load customer statement:', err);
      setStatementEntries([]);
      const msg = err?.response?.data?.message;
      message.error(Array.isArray(msg) ? String(msg[0]) : 'Failed to load customer statement');
    } finally {
      setStatementLoading(false);
    }
  };

  // CSV Export Helper (internal __ fields are dropped)
  const handleExportCSV = (data: any[], filename: string) => {
    if (!data || data.length === 0) {
      message.warning('No data available to export');
      return;
    }
    const rows = data.map((obj) => {
      const out: Record<string, unknown> = {};
      Object.keys(obj).forEach((k) => {
        if (!k.startsWith('__')) out[k] = obj[k];
      });
      if (obj.__divisionName) out.division = obj.__divisionName;
      if (obj.__unit) out.unit = obj.__unit;
      return out;
    });
    const headers = Object.keys(rows[0]);
    const cell = (val: unknown) => {
      const text = val !== null && typeof val === 'object' ? JSON.stringify(val) : String(val ?? '');
      return `"${text.replace(/"/g, '""')}"`;
    };
    const lines = [headers.map(cell).join(','), ...rows.map((obj) => headers.map((h) => cell(obj[h])).join(','))];
    // UTF-8 BOM so Excel opens the file with the correct encoding
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${filename}_${dayjs().format('YYYYMMDD_HHmm')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // ===================== UNIT HELPERS =====================
  /** Unit of a customer- or order-level row: the division's selling unit. */
  const unitOf = (r: any): string => r?.__unit || r?.uom || primaryUnit;
  /** Unit of an item-level row: the item's own sales unit, else the division's. */
  const itemUnitOf = (r: any): string => r?.uom || r?.__unit || primaryUnit;
  const fmtQty = (n: number, unit: string) => `${formatDecimal(Number(n) || 0, 0)} ${unit}`;
  const fmtParts = (parts: QtyPart[]) => formatQtyParts(parts, (n) => formatDecimal(n, 0));
  /** KPI value + suffix: one unit → number with unit suffix; several → "881,750 M · 31,700 GRS". */
  const qtyKpi = (parts: QtyPart[]): { value: string; suffix?: string } => {
    const merged = mergeQtyParts(parts);
    if (merged.length <= 1) {
      return { value: formatDecimal(merged[0]?.qty || 0, 0), suffix: merged[0]?.unit || primaryUnit };
    }
    return { value: fmtParts(merged) };
  };

  // ===================== NIPPLE ANALYTICS COMPUTATION =====================
  const computedNippleAnalytics = useMemo(
    () => computeNippleDemandRows(nippleAnalytics, topItems.filter((i) => (i.__unit || 'GRS') === 'GRS')),
    [nippleAnalytics, topItems],
  );

  // ===================== 5-STEP MANAGEMENT ANALYTICS FLOW (per division unit) =====================
  const executiveParts = useMemo(() => {
    if (dashboardParts.length === 0) {
      return [{ unit: primaryUnit, metrics: computeExecutiveMetrics(kpis, topItems, fulfillmentData) }];
    }
    return dashboardParts.map((p) => ({
      unit: p.unit,
      metrics: computeExecutiveMetrics(
        p.kpis,
        p.topItems,
        fulfillmentData.filter((f: any) => !p.division || f.__divisionId === p.division.id),
      ),
    }));
  }, [dashboardParts, kpis, topItems, fulfillmentData, primaryUnit]);

  const execKpi = (key: keyof ExecutiveMetrics) =>
    qtyKpi(executiveParts.map((p) => ({ qty: p.metrics[key], unit: p.unit })));
  const dashboardUnits = mergeQtyParts(executiveParts.map((p) => ({ qty: 0, unit: p.unit }))).map((p) => p.unit);

  // ===================== COLUMNS =====================

  /** Division column, shown only when All Divisions is selected. */
  const divisionColumn: ColumnsType<any> = isAllDivisions
    ? [
        {
          title: 'Division',
          key: '__divisionName',
          width: 160,
          render: (_: unknown, r: any) => (
            <Tag style={{ margin: 0, whiteSpace: 'nowrap' }}>
              {r.__divisionName || '—'}
              {r.__unit ? ` · ${r.__unit}` : ''}
            </Tag>
          ),
        },
      ]
    : [];

  // Customer Analytics Columns
  const customerColumns: ColumnsType<CustomerAnalytics> = [
    {
      title: 'Customer Code',
      dataIndex: 'customerCode',
      key: 'customerCode',
      width: 120,
      render: (code) => <Tag color="blue" style={{ fontWeight: 600 }}>{code}</Tag>,
    },
    {
      title: 'Customer Name',
      dataIndex: 'customerName',
      key: 'customerName',
      width: 160,
      render: (name) => <span style={{ fontWeight: 500 }}>{name}</span>,
    },
    ...divisionColumn,
    {
      title: 'Orders',
      dataIndex: 'totalSalesOrders',
      key: 'totalSalesOrders',
      align: 'right',
      width: 80,
    },
    {
      title: 'Ordered Qty',
      dataIndex: 'orderedQuantity',
      key: 'orderedQuantity',
      align: 'right',
      width: 120,
      render: (qty, r) => fmtQty(qty, unitOf(r)),
    },
    {
      title: 'Produced Qty',
      dataIndex: 'producedQuantity',
      key: 'producedQuantity',
      align: 'right',
      width: 105,
      render: (qty, r) => <span style={{ color: '#fa8c16' }}>{fmtQty(qty, unitOf(r))}</span>,
    },
    {
      title: 'Delivered Qty',
      dataIndex: 'deliveredQuantity',
      key: 'deliveredQuantity',
      align: 'right',
      width: 105,
      render: (qty, r) => <span style={{ color: '#1890ff' }}>{fmtQty(qty, unitOf(r))}</span>,
    },
    {
      title: 'Returned Qty',
      dataIndex: 'returnedQuantity',
      key: 'returnedQuantity',
      align: 'right',
      width: 105,
      render: (qty, r) => (
        <span style={{ color: (qty || 0) > 0 ? '#ff4d4f' : 'inherit', fontWeight: (qty || 0) > 0 ? 600 : 400 }}>
          {fmtQty(qty || 0, unitOf(r))}
        </span>
      ),
    },
    {
      title: 'Net Sold Qty',
      dataIndex: 'netSoldQuantity',
      key: 'netSoldQuantity',
      align: 'right',
      width: 105,
      render: (qty, r) => {
        const net = qty !== undefined ? qty : Math.max(0, (r.deliveredQuantity || 0) - (r.returnedQuantity || 0));
        return <span style={{ color: '#52c41a', fontWeight: 600 }}>{fmtQty(net, unitOf(r))}</span>;
      },
    },
    {
      title: 'Invoiced Amount',
      dataIndex: 'invoicedAmount',
      key: 'invoicedAmount',
      align: 'right',
      width: 130,
      render: (val) => `PKR ${formatDecimal(val, 2)}`,
    },
    {
      title: 'Return / Credit',
      key: 'creditNoteAmount',
      align: 'right',
      width: 130,
      render: (_, r) => {
        const ret = r.creditNoteAmount !== undefined ? r.creditNoteAmount : (r.returnAmount || 0);
        return <span style={{ color: ret > 0 ? '#fa8c16' : 'inherit' }}>PKR {formatDecimal(ret, 2)}</span>;
      },
    },
    {
      title: 'Net Sales',
      dataIndex: 'netSales',
      key: 'netSales',
      align: 'right',
      width: 130,
      render: (val, r) => {
        const net = val !== undefined ? val : Math.max(0, (r.invoicedAmount || 0) - (r.creditNoteAmount || r.returnAmount || 0));
        return <strong style={{ color: '#1890ff' }}>PKR {formatDecimal(net, 2)}</strong>;
      },
    },
    {
      title: 'Paid Amount',
      dataIndex: 'paidAmount',
      key: 'paidAmount',
      align: 'right',
      width: 130,
      render: (val) => <span style={{ color: '#52c41a' }}>PKR {formatDecimal(val, 2)}</span>,
    },
    {
      title: 'Outstanding',
      dataIndex: 'outstandingAmount',
      key: 'outstandingAmount',
      align: 'right',
      width: 130,
      render: (val) => (
        <span style={{ fontWeight: 700, color: val > 0 ? '#ff4d4f' : '#52c41a' }}>
          PKR {formatDecimal(val, 2)}
        </span>
      ),
    },
    {
      title: 'Last Order',
      dataIndex: 'lastOrderDate',
      key: 'lastOrderDate',
      width: 100,
      render: (d) => d || '—',
    },
    {
      title: 'Last Sale',
      dataIndex: 'lastSaleDate',
      key: 'lastSaleDate',
      width: 100,
      render: (d, r) => d || r.lastInvoiceDate || '—',
    },
    {
      title: 'Last Return',
      dataIndex: 'lastReturnDate',
      key: 'lastReturnDate',
      width: 100,
      render: (d) => (d ? <Tag color="volcano">{d}</Tag> : '—'),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 100,
      fixed: 'right',
      render: (_, record) => (
        <Button
          type="link"
          size="small"
          icon={<FileTextOutlined />}
          onClick={() => handleOpenStatement(record)}
        >
          Statement
        </Button>
      ),
    },
  ];

  // Customer Dynamic Ranking Columns
  const rankingColumns: ColumnsType<any> = [
    {
      title: isAllDivisions && rankingMetric === 'deliveredQuantity' ? 'Rank in Division' : 'Rank',
      dataIndex: 'rank',
      key: 'rank',
      width: 90,
      align: 'center',
      render: (r) => (
        <Tag color={r === 1 ? 'gold' : r === 2 ? 'cyan' : r === 3 ? 'orange' : 'default'} style={{ fontWeight: 700 }}>
          #{r}
        </Tag>
      ),
    },
    {
      title: 'Customer Code',
      dataIndex: 'customerCode',
      key: 'customerCode',
      width: 130,
      render: (code) => <Tag color="blue">{code}</Tag>,
    },
    {
      title: 'Customer Name',
      dataIndex: 'customerName',
      key: 'customerName',
      render: (name) => <span style={{ fontWeight: 600 }}>{name}</span>,
    },
    ...divisionColumn,
    {
      title: 'Ranked Metric Value',
      dataIndex: 'metricValue',
      key: 'metricValue',
      align: 'right',
      render: (val, r) => (
        <span style={{ fontWeight: 700, color: '#a855f7', whiteSpace: 'nowrap' }}>
          {rankingMetric.includes('Amount')
            ? `PKR ${formatDecimal(val, 2)}`
            : rankingMetric === 'deliveredQuantity'
            ? fmtQty(val, unitOf(r))
            : `${formatDecimal(val, 0)} ${Number(val) === 1 ? 'order' : 'orders'}`}
        </span>
      ),
    },
    {
      title: 'Orders',
      dataIndex: 'orders',
      key: 'orders',
      align: 'right',
      width: 90,
    },
    {
      title: 'Delivered Qty',
      dataIndex: 'delivered',
      key: 'delivered',
      align: 'right',
      width: 140,
      render: (val, r) => <span style={{ whiteSpace: 'nowrap' }}>{fmtQty(val, unitOf(r))}</span>,
    },
    {
      title: 'Invoiced Amount',
      dataIndex: 'invoiced',
      key: 'invoiced',
      align: 'right',
      width: 140,
      render: (val) => `PKR ${formatDecimal(val, 2)}`,
    },
    {
      title: 'Paid Amount',
      dataIndex: 'paid',
      key: 'paid',
      align: 'right',
      width: 140,
      render: (val) => <span style={{ color: '#10b981', fontWeight: 600 }}>PKR {formatDecimal(val, 2)}</span>,
    },
    {
      title: 'Outstanding',
      dataIndex: 'outstanding',
      key: 'outstanding',
      align: 'right',
      width: 140,
      render: (val) => (
        <span style={{ fontWeight: 700, color: val > 0 ? '#ef4444' : '#10b981' }}>
          PKR {formatDecimal(val, 2)}
        </span>
      ),
    },
  ];

  // Item Analytics Columns
  const itemColumns: ColumnsType<ItemSalesAnalysis> = [
    {
      title: 'Item Code',
      dataIndex: 'itemCode',
      key: 'itemCode',
      width: 120,
      render: (code) => <Tag color="geekblue" style={{ fontWeight: 600 }}>{code}</Tag>,
    },
    {
      title: 'Item Name',
      dataIndex: 'itemName',
      key: 'itemName',
      width: 260,
      render: (name) => renderItemNameWithParts(name),
    },
    ...divisionColumn,
    {
      title: 'Unit',
      key: 'uom',
      width: 70,
      render: (_, r) => itemUnitOf(r),
    },
    {
      title: 'Customers',
      dataIndex: 'customerCount',
      key: 'customerCount',
      align: 'right',
      width: 90,
    },
    {
      title: 'Ordered',
      dataIndex: 'orderedQuantity',
      key: 'orderedQuantity',
      align: 'right',
      width: 120,
      render: (qty, r) => fmtQty(qty, itemUnitOf(r)),
    },
    {
      title: 'Produced',
      dataIndex: 'producedQuantity',
      key: 'producedQuantity',
      align: 'right',
      width: 100,
      render: (qty, r) => <span style={{ color: '#fa8c16' }}>{fmtQty(qty, itemUnitOf(r))}</span>,
    },
    {
      title: 'FG Available',
      dataIndex: 'finishedGoodsAvailable',
      key: 'finishedGoodsAvailable',
      align: 'right',
      width: 140,
      render: (qty, r: any) => (
        <div style={{ textAlign: 'right' }}>
          <span style={{ color: '#0891b2', fontWeight: 700 }}>
            {fmtQty(qty, itemUnitOf(r))}
          </span>
          {r.baseQuantity > 0 && r.baseUom && r.baseUom !== r.uom && (
            <div style={{ fontSize: 10.5, color: 'var(--inv-text-secondary, #cbd5e1)', fontWeight: 600 }}>
              ({formatDecimal(r.baseQuantity, 0)} {r.baseUom})
            </div>
          )}
        </div>
      ),
    },
    {
      title: 'Delivered',
      dataIndex: 'deliveredQuantity',
      key: 'deliveredQuantity',
      align: 'right',
      width: 100,
      render: (qty, r) => <span style={{ color: '#1890ff' }}>{fmtQty(qty, itemUnitOf(r))}</span>,
    },
    {
      title: 'Returned',
      dataIndex: 'returnedQuantity',
      key: 'returnedQuantity',
      align: 'right',
      width: 100,
      render: (qty, r) => (
        <span style={{ color: (qty || 0) > 0 ? '#ff4d4f' : 'inherit', fontWeight: (qty || 0) > 0 ? 600 : 400 }}>
          {fmtQty(qty || 0, itemUnitOf(r))}
        </span>
      ),
    },
    {
      title: 'Net Sold',
      dataIndex: 'netSoldQuantity',
      key: 'netSoldQuantity',
      align: 'right',
      width: 100,
      render: (qty, r) => {
        const net = qty !== undefined ? qty : Math.max(0, (r.deliveredQuantity || 0) - (r.returnedQuantity || 0));
        return <span style={{ color: '#52c41a', fontWeight: 600 }}>{fmtQty(net, itemUnitOf(r))}</span>;
      },
    },
    {
      title: 'Invoiced Value',
      dataIndex: 'salesAmount',
      key: 'salesAmount',
      align: 'right',
      width: 130,
      render: (val, r) => `PKR ${formatDecimal(r.invoicedValue ?? val, 2)}`,
    },
    {
      title: 'Return Value',
      dataIndex: 'returnValue',
      key: 'returnValue',
      align: 'right',
      width: 120,
      render: (val) => {
        const ret = val || 0;
        return <span style={{ color: ret > 0 ? '#fa8c16' : 'inherit' }}>PKR {formatDecimal(ret, 2)}</span>;
      },
    },
    {
      title: 'Net Sales Value',
      dataIndex: 'netSalesValue',
      key: 'netSalesValue',
      align: 'right',
      width: 130,
      render: (val, r) => {
        const net = val !== undefined ? val : Math.max(0, (r.salesAmount || 0) - (r.returnValue || 0));
        return <strong style={{ color: '#1890ff' }}>PKR {formatDecimal(net, 2)}</strong>;
      },
    },
    {
      title: 'Avg Price',
      dataIndex: 'averageSellingPrice',
      key: 'averageSellingPrice',
      align: 'right',
      width: 110,
      render: (val) => `PKR ${formatDecimal(val, 2)}`,
    },
    {
      title: 'Last Sale',
      dataIndex: 'lastSaleDate',
      key: 'lastSaleDate',
      width: 105,
      render: (d) => d || '—',
    },
  ];

  // Customer × Item Matrix Columns
  const matrixColumns: ColumnsType<MatrixCell> = [
    {
      title: 'Customer',
      dataIndex: 'customerName',
      key: 'customerName',
      width: 180,
      render: (_, r) => <span><strong>{r.customerCode}</strong> — {r.customerName}</span>,
    },
    {
      title: 'Finished Good Item',
      dataIndex: 'itemName',
      key: 'itemName',
      width: 240,
      render: (name, r: any) => renderItemNameWithParts(name, r.itemCode),
    },
    {
      title: 'Unit',
      key: 'uom',
      width: 70,
      render: (_, r) => itemUnitOf(r),
    },
    {
      title: 'Ordered',
      dataIndex: 'ordered',
      key: 'ordered',
      align: 'right',
      width: 95,
      render: (val, r) => fmtQty(val, itemUnitOf(r)),
    },
    {
      title: 'Produced',
      dataIndex: 'produced',
      key: 'produced',
      align: 'right',
      width: 95,
      render: (val, r) => <span style={{ color: '#fa8c16' }}>{fmtQty(val, itemUnitOf(r))}</span>,
    },
    {
      title: 'Delivered',
      dataIndex: 'delivered',
      key: 'delivered',
      align: 'right',
      width: 95,
      render: (val, r) => <span style={{ color: '#1890ff' }}>{fmtQty(val, itemUnitOf(r))}</span>,
    },
    {
      title: 'Returned',
      dataIndex: 'returned',
      key: 'returned',
      align: 'right',
      width: 95,
      render: (val, r) => (
        <span style={{ color: (val || 0) > 0 ? '#ff4d4f' : 'inherit' }}>
          {fmtQty(val || 0, itemUnitOf(r))}
        </span>
      ),
    },
    {
      title: 'Net Sold',
      dataIndex: 'netSold',
      key: 'netSold',
      align: 'right',
      width: 95,
      render: (val, r) => {
        const net = val !== undefined ? val : Math.max(0, (r.delivered || 0) - (r.returned || 0));
        return <span style={{ color: '#52c41a', fontWeight: 600 }}>{fmtQty(net, itemUnitOf(r))}</span>;
      },
    },
    {
      title: 'Invoiced Amount',
      dataIndex: 'invoiced',
      key: 'invoiced',
      align: 'right',
      width: 130,
      render: (val) => `PKR ${formatDecimal(val, 2)}`,
    },
    {
      title: 'Paid Amount',
      dataIndex: 'paid',
      key: 'paid',
      align: 'right',
      width: 130,
      render: (val) => <span style={{ color: '#52c41a' }}>PKR {formatDecimal(val || 0, 2)}</span>,
    },
    {
      title: 'Outstanding',
      dataIndex: 'outstanding',
      key: 'outstanding',
      align: 'right',
      width: 130,
      render: (val, r) => {
        const bal = val !== undefined ? val : Math.max(0, (r.invoiced || 0) - (r.paid || 0));
        return (
          <span style={{ fontWeight: 700, color: bal > 0 ? '#ff4d4f' : '#52c41a' }}>
            PKR {formatDecimal(bal, 2)}
          </span>
        );
      },
    },
  ];

  // Order Fulfillment Summary (totals stay split by unit)
  //   Order demand / pending balance: active (open) orders only.
  //   Packed / delivered: actual activity within the selected period.
  //   Ready FG: live warehouse FG balance (same figure as the FGR Available tab).
  const fulfillmentSummary = useMemo(() => {
    const openRows = fulfillmentData.filter((r) => !['delivered', 'closed'].includes(String(r.status || '').toLowerCase()));
    const ordered = sumByUnit(openRows, 'orderedQuantity', primaryUnit);
    const remaining = sumByUnit(openRows, 'remainingDeliveryQuantity', primaryUnit);
    const packedInPeriod = mergeQtyParts(periodActivity.map((p) => ({ unit: p.unit, qty: Number(p.data?.packedQty) || 0 })));
    const dispatchedInPeriod = mergeQtyParts(periodActivity.map((p) => ({ unit: p.unit, qty: Number(p.data?.dispatchedQty) || 0 })));
    const packingBatches = periodActivity.reduce((s, p) => s + (Number(p.data?.packingBatches) || 0), 0);
    const packedCartons = periodActivity.reduce((s, p) => s + (Number(p.data?.packedCartons) || 0), 0);
    // Packages split by division: Coils for Control Cable, CTN for Spoke.
    const packedPackages = mergeQtyParts(
      periodActivity.map((p) => ({ unit: packUnitFor(p.unit), qty: Number(p.data?.packedCartons) || 0 })),
    );
    const deliveryNotes = periodActivity.reduce((s, p) => s + (Number(p.data?.deliveryNotes) || 0), 0);
    const fgAvailable = mergeQtyParts(fgrRows.map((r) => ({ unit: fgrUnitOf(r), qty: Number(r.readyQty) || 0 })));
    // Fulfillment rate: cumulative delivered vs ordered across every listed order.
    const allOrdered = sumByUnit(fulfillmentData, 'orderedQuantity', primaryUnit);
    const allDelivered = sumByUnit(fulfillmentData, 'deliveredQuantity', primaryUnit);
    const qtyOf = (parts: QtyPart[], unit: string) => parts.find((x) => x.unit === unit)?.qty || 0;
    const rates = (allOrdered.length > 0 ? allOrdered : [{ unit: primaryUnit, qty: 0 }]).map(({ unit, qty }) => ({
      unit,
      deliveredPct: qty > 0 ? Math.round((qtyOf(allDelivered, unit) / qty) * 100) : 0,
    }));
    return {
      totalOrdersCount: fulfillmentData.length,
      openOrdersCount: openRows.length,
      ordered,
      remaining,
      packedInPeriod,
      dispatchedInPeriod,
      packingBatches,
      packedCartons,
      packedPackages,
      deliveryNotes,
      fgAvailable,
      allOrdered,
      allDelivered,
      fulfillmentRateText: rates.length <= 1 ? `${rates[0]?.deliveredPct ?? 0}%` : rates.map((r) => `${r.deliveredPct}% ${r.unit}`).join(' · '),
      lowestFulfillmentPct: Math.min(...rates.map((r) => r.deliveredPct)),
      units: rates.map((r) => r.unit),
    };
  }, [fulfillmentData, periodActivity, fgrRows, primaryUnit]);

  const periodText =
    period === 'custom' && dateRange?.[0] && dateRange?.[1]
      ? `${dateRange[0].format('DD MMM')} – ${dateRange[1].format('DD MMM YYYY')}`
      : PERIOD_LABELS[period] || period;

  const fulfillmentSplit = useMemo(
    () => splitFulfillmentOrders(fulfillmentData, fulfillmentSearch),
    [fulfillmentData, fulfillmentSearch],
  );

  // Order Fulfillment Columns
  const fulfillmentColumns: ColumnsType<OrderFulfillment> = [
    {
      title: 'Order No',
      dataIndex: 'orderNumber',
      key: 'orderNumber',
      width: 140,
      render: (no) => <Tag color="purple" style={{ fontWeight: 600 }}>{no}</Tag>,
    },
    {
      title: 'Customer',
      dataIndex: 'customerName',
      key: 'customerName',
      width: 200,
    },
    ...divisionColumn,
    {
      title: 'Order Date',
      dataIndex: 'orderDate',
      key: 'orderDate',
      width: 110,
      render: (d) => d ? dayjs(d).format('YYYY-MM-DD') : '—',
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (st) => <Tag color={st === 'Delivered' ? 'green' : st === 'Confirmed' ? 'blue' : 'orange'}>{st}</Tag>,
    },
    {
      title: 'Ordered',
      dataIndex: 'orderedQuantity',
      key: 'orderedQuantity',
      align: 'right',
      width: 100,
      render: (qty, r) => fmtQty(qty, unitOf(r)),
    },
    {
      title: 'Produced',
      dataIndex: 'producedQuantity',
      key: 'producedQuantity',
      align: 'right',
      width: 100,
      render: (qty, r) => <span style={{ color: '#fa8c16' }}>{fmtQty(qty, unitOf(r))}</span>,
    },
    {
      title: 'FG Available',
      dataIndex: 'finishedGoodsAvailable',
      key: 'finishedGoodsAvailable',
      align: 'right',
      width: 110,
      render: (qty, r) => <span style={{ color: '#13c2c2', fontWeight: 600 }}>{fmtQty(qty, unitOf(r))}</span>,
    },
    {
      title: 'Delivered',
      dataIndex: 'deliveredQuantity',
      key: 'deliveredQuantity',
      align: 'right',
      width: 100,
      render: (qty, r) => <span style={{ color: '#52c41a' }}>{fmtQty(qty, unitOf(r))}</span>,
    },
    {
      title: 'Remaining',
      dataIndex: 'remainingDeliveryQuantity',
      key: 'remainingDeliveryQuantity',
      align: 'right',
      width: 100,
      render: (qty, r) => <span style={{ color: qty > 0 ? '#ff4d4f' : '#52c41a' }}>{fmtQty(qty, unitOf(r))}</span>,
    },
    {
      title: 'Fulfillment %',
      dataIndex: 'fulfillmentPercentage',
      key: 'fulfillmentPercentage',
      width: 160,
      render: (pct) => (
        <Progress
          percent={pct}
          size="small"
          status={pct >= 100 ? 'success' : pct > 0 ? 'active' : 'normal'}
        />
      ),
    },
  ];

  // Finished Goods Planning Columns
  const fgPlanningColumns: ColumnsType<FinishedGoodsAvailability> = [
    {
      title: 'Item Code',
      dataIndex: 'itemCode',
      key: 'itemCode',
      width: 125,
      render: (code) => <Tag color="blue">{code}</Tag>,
    },
    {
      title: 'Item Name',
      dataIndex: 'itemName',
      key: 'itemName',
      width: 240,
      render: (name, r: any) => renderItemNameWithParts(name, r.itemCode),
    },
    {
      title: 'Order Demand (Total / Pending)',
      key: 'orderDemandStacked',
      align: 'right',
      width: 195,
      render: (_, r: any) => {
        const netPending = Number(r.netPendingDemand ?? r.openSalesOrderQuantity ?? 0);
        const totalOrd = Number(r.totalOrderDemand || netPending);
        const uom = itemUnitOf(r);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, textAlign: 'right', whiteSpace: 'nowrap' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: 'var(--inv-text-muted, #94a3b8)', fontWeight: 600 }}>
                Total Order Demand:
              </span>
              <span style={{ fontWeight: 800, fontSize: 13, color: '#3b82f6' }}>
                {formatDecimal(totalOrd, 0)} {uom}
              </span>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                borderTop: '1px dashed rgba(148, 163, 184, 0.2)',
                paddingTop: 3,
              }}
            >
              <span style={{ fontSize: 10.5, color: 'var(--inv-text-muted, #94a3b8)', fontWeight: 600 }}>
                Net Pending Demand:
              </span>
              <span style={{ fontWeight: 800, fontSize: 13, color: '#ef4444' }}>
                {formatDecimal(netPending, 0)} {uom}
              </span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Available Stock (FGR + FG)',
      key: 'availableStockStacked',
      align: 'right',
      width: 210,
      render: (_, r: any) => {
        const packedFgr = Number(r.packedInCartonsFgr ?? r.reserved ?? 0);
        const currentFg = Number(r.available ?? Math.max(0, (r.onHand || 0) - (r.reserved || 0)));
        const totalAvail = Number(r.totalAvailableStock ?? (packedFgr + currentFg));
        const uom = itemUnitOf(r);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, textAlign: 'right', whiteSpace: 'nowrap' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: 'var(--inv-text-muted, #94a3b8)', fontWeight: 600 }}>
                Packed in {packUnitWord(packUnitFor(uom, r.__divisionName))} (FGR):
              </span>
              <span style={{ fontWeight: 700, fontSize: 12.5, color: '#38bdf8' }}>
                {formatDecimal(packedFgr, 0)} {uom}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: 'var(--inv-text-muted, #94a3b8)', fontWeight: 600 }}>
                Current FG Stock:
              </span>
              <span style={{ fontWeight: 700, fontSize: 12.5, color: '#22c55e' }}>
                {formatDecimal(currentFg, 0)} {uom}
              </span>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                borderTop: '1px solid rgba(56, 189, 248, 0.25)',
                paddingTop: 3,
              }}
            >
              <span style={{ fontSize: 10, color: '#94a3b8', fontWeight: 700 }}>
                Total Available Stock:
              </span>
              <span style={{ fontWeight: 800, fontSize: 12.5, color: 'var(--sa-text)' }}>
                {formatDecimal(totalAvail, 0)} {uom}
              </span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Balance / Shortage',
      key: 'finalBalanceShortage',
      align: 'right',
      width: 190,
      render: (_, r: any) => {
        const packedFgr = Number(r.packedInCartonsFgr ?? r.reserved ?? 0);
        const currentFg = Number(r.available ?? Math.max(0, (r.onHand || 0) - (r.reserved || 0)));
        const totalAvail = Number(r.totalAvailableStock ?? (packedFgr + currentFg));
        const netPending = Number(r.netPendingDemand ?? r.openSalesOrderQuantity ?? 0);
        const finalShortage = Number(r.finalBalanceShortage ?? (netPending - totalAvail));
        const isShortage = finalShortage > 0;
        const uom = itemUnitOf(r);
        return (
          <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
            <div style={{ fontWeight: 800, fontSize: 13.5, color: isShortage ? '#ef4444' : '#22c55e' }}>
              {isShortage ? `${formatDecimal(finalShortage, 0)} ${uom} Deficit` : `0 ${uom} Shortage`}
            </div>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: isShortage ? '#f87171' : '#4ade80', marginTop: 2 }}>
              {isShortage
                ? `Output Req: ${formatDecimal(finalShortage, 0)} ${uom}`
                : `Surplus: +${formatDecimal(Math.abs(finalShortage), 0)} ${uom}`}
            </div>
          </div>
        );
      },
    },
    {
      title: '3-Month Forecast & Safety Stock',
      key: 'forecastAndSafety',
      align: 'right',
      width: 225,
      render: (_, r: any) => {
        const uom = itemUnitOf(r);
        const netPending = Number(r.netPendingDemand ?? r.openSalesOrderQuantity ?? 0);
        const totalOrd = Number(r.totalOrderDemand || netPending);
        const monthlyAvg = Number(r.monthlyAvgConsumption ?? Math.round((totalOrd / 3) * 100) / 100);
        const forecast3M = Number(r.threeMonthForecast ?? Math.round(Math.max(totalOrd * 1.1, netPending + monthlyAvg)));
        const safetyBuffer = Number(r.safetyStockBuffer ?? Math.max(Number(r.safetyStock || 0), Math.round(forecast3M * 0.25), totalOrd > 0 ? 500 : 0));
        const trendMin = Number(r.trendMinMonthly ?? Math.round(monthlyAvg * 0.85));
        const trendMax = Number(r.trendMaxMonthly ?? Math.round(monthlyAvg * 1.15));
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, textAlign: 'right', whiteSpace: 'nowrap' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: 'var(--inv-text-muted, #94a3b8)', fontWeight: 600 }}>
                3M Sales Forecast:
              </span>
              <span style={{ fontWeight: 800, fontSize: 12.5, color: '#a855f7' }}>
                {formatDecimal(forecast3M, 0)} {uom}
              </span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 10.5, color: 'var(--inv-text-muted, #94a3b8)', fontWeight: 600 }}>
                Safety Stock Buffer:
              </span>
              <span style={{ fontWeight: 700, fontSize: 12, color: '#f59e0b' }}>
                {formatDecimal(safetyBuffer, 0)} {uom}
              </span>
            </div>
            <div style={{ fontSize: 10, color: '#94a3b8', borderTop: '1px dashed rgba(148, 163, 184, 0.2)', paddingTop: 2 }}>
              3M Trend: {formatDecimal(trendMin, 0)}–{formatDecimal(trendMax, 0)} {uom}/mo
            </div>
          </div>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 155,
      render: (st) => {
        let color = 'green';
        let text = 'Above Requirement';
        if (st === 'SHORTAGE') {
          color = 'error';
          text = 'Stock Shortage';
        } else if (st === 'BELOW_REQUIREMENT') {
          color = 'warning';
          text = 'Below Safety Stock';
        } else if (st === 'AT_REQUIREMENT') {
          color = 'blue';
          text = 'At Requirement';
        }
        return <Tag color={color} style={{ whiteSpace: 'nowrap' }}>{text}</Tag>;
      },
    },
  ];

  // Customer Outstanding Columns
  const outstandingColumns: ColumnsType<CustomerOutstanding> = [
    {
      title: 'Customer Code',
      dataIndex: 'customerCode',
      key: 'customerCode',
      width: 130,
      render: (c) => <Tag color="blue">{c}</Tag>,
    },
    {
      title: 'Customer Name',
      dataIndex: 'customerName',
      key: 'customerName',
    },
    {
      title: 'Invoice Count',
      dataIndex: 'invoiceCount',
      key: 'invoiceCount',
      align: 'right',
      width: 110,
    },
    {
      title: 'Invoiced Amount',
      dataIndex: 'invoiceAmount',
      key: 'invoiceAmount',
      align: 'right',
      width: 140,
      render: (val) => `PKR ${formatDecimal(val, 2)}`,
    },
    {
      title: 'Paid Amount',
      dataIndex: 'paidAmount',
      key: 'paidAmount',
      align: 'right',
      width: 140,
      render: (val) => <span style={{ color: '#52c41a' }}>PKR {formatDecimal(val, 2)}</span>,
    },
    {
      title: 'Outstanding Balance',
      dataIndex: 'outstanding',
      key: 'outstanding',
      align: 'right',
      width: 150,
      render: (val) => (
        <span style={{ fontWeight: 700, color: val > 0 ? '#ff4d4f' : '#52c41a' }}>
          PKR {formatDecimal(val, 2)}
        </span>
      ),
    },
    {
      title: 'Oldest Invoice',
      dataIndex: 'oldestOutstandingDate',
      key: 'oldestOutstandingDate',
      width: 120,
      render: (d) => d || '—',
    },
    {
      title: 'Latest Invoice',
      dataIndex: 'latestInvoiceDate',
      key: 'latestInvoiceDate',
      width: 120,
      render: (d) => d || '—',
    },
    {
      title: 'Action',
      key: 'action',
      width: 100,
      render: (_, r) => (
        <Button size="small" type="link" onClick={() => handleOpenStatement(r)}>
          Ledger
        </Button>
      ),
    },
  ];

  // ===================== SINGLE PAGE HEADER: ACTIVE TAB ACTIONS =====================
  const isDispatchTab = activeTab === 'dispatch_matrix';
  // Tabs that show live data and ignore the period filter
  const isLiveTab = isDispatchTab || activeTab === 'fgr_available';
  const headerLoading = isDispatchTab ? matrixLoading : loading;

  const exportOptions: Array<{ key: string; label: string; run: () => void }> = (() => {
    switch (activeTab) {
      case 'dashboard':
        return [
          { key: 'top_customers', label: 'Top Customers', run: () => handleExportCSV(topCustomers, 'Top_Customers') },
          { key: 'top_items', label: 'Top Finished Goods', run: () => handleExportCSV(topItems, 'Top_Finished_Goods') },
          { key: 'nipple', label: 'Nipple Demand & Stock', run: () => handleExportCSV(computedNippleAnalytics, 'Nipple_Demand_Stock') },
        ];
      case 'customer_analytics':
        return [{
          key: 'customers',
          label: 'Customer Rankings',
          run: () => handleExportCSV(customerViewMode === 'rankings' ? customerRankings : customerAnalytics, 'Customer_Sales_Analytics'),
        }];
      case 'item_analytics':
        return [{ key: 'items', label: 'Items & FG', run: () => handleExportCSV(itemAnalytics, 'Item_Sales_Analytics') }];
      case 'dispatch_matrix':
        return [{ key: 'matrix', label: 'Dispatch Matrix', run: () => matrixActionsRef.current?.exportExcel() }];
      case 'fulfillment':
        return [
          { key: 'fulfillment', label: 'Order Fulfillment', run: () => handleExportCSV(fulfillmentData, 'Order_Fulfillment') },
          { key: 'fg', label: 'FG Planning', run: () => handleExportCSV(fgAvailability, 'FG_Planning') },
        ];
      case 'fgr_available':
        return [{ key: 'fgr', label: 'FGR Available', run: () => handleExportCSV(fgrRows, 'FGR_Available') }];
      case 'outstanding':
        return [{ key: 'outstanding', label: 'Customer Statements', run: () => handleExportCSV(outstandingReport, 'Customer_Outstanding') }];
      default:
        return [];
    }
  })();

  // FGR Available on WhatsApp: the rows on screen (search applied), copied and opened in WhatsApp.
  const handleShareFgrWhatsApp = async () => {
    const rows = filterFgrRows(fgrRows, fgrSearch);
    if (rows.length === 0) {
      message.warning('There is no ready FGR stock to share');
      return;
    }
    const divisionText = isAllDivisions ? 'All Divisions' : activeDivision ? divisionLabel(activeDivision) : '';
    const text = buildFgrAvailableDispatchWhatsApp({
      rows,
      // Same item masters as the table on screen (read on tab load / Refresh).
      itemMasters: fgrItemMastersRef.current || new Map(),
      warehouse: divisionText ? `FG Dispatch Warehouse · ${divisionText}` : 'FG Dispatch Warehouse',
    });
    try {
      await navigator.clipboard.writeText(text);
      message.success('FGR Available report copied to the clipboard');
    } catch {
      // Clipboard can be blocked; WhatsApp still opens with the full text.
    }
    window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
  };

  // ===================== ACTIVE TAB REPORT (Excel / PDF / Print View) =====================
  const reportDivisionText = isAllDivisions ? 'All Divisions' : activeDivision ? divisionLabel(activeDivision) : 'Division';
  const reportPeriodText = isLiveTab
    ? 'Live stock'
    : period === 'custom' && dateRange?.[0] && dateRange?.[1]
      ? `${dateRange[0].format('DD MMM YYYY')} – ${dateRange[1].format('DD MMM YYYY')}`
      : PERIOD_LABELS[period] || period;
  const dateText = (d: unknown) => (d ? dayjs(d as string).format('DD MMM YYYY') : '');
  const divCol: ReportColumn[] = isAllDivisions ? [{ title: 'Division' }] : [];
  const divCell = (r: any) => (isAllDivisions ? [r.__divisionName || ''] : []);
  const QTY: Pick<ReportColumn, 'format' | 'total'> = { format: 'qty', total: 'unit' };
  const PKR: Pick<ReportColumn, 'format' | 'total'> = { format: 'money', total: 'sum' };
  const INT: Pick<ReportColumn, 'format' | 'total'> = { format: 'int', total: 'sum' };

  const buildActiveTabReport = (): SalesAnalyticsReport => {
    const sections: ReportSection[] = [];
    const summary: string[] = [];
    let tabTitle = TAB_TITLES[activeTab] || 'Report';
    let period = reportPeriodText;
    let division = reportDivisionText;

    switch (activeTab) {
      case 'dashboard': {
        const metrics: Array<[keyof ExecutiveMetrics, string]> = [
          ['totalOrderDemand', '1. Total Order Demand'],
          ['dispatchedVolume', '2. Dispatched Volume'],
          ['netPendingOrders', '3. Net Pending Orders'],
          ['availableFgStock', '4. Available FG Stock'],
          ['netDeficitForProduction', '5. Net Deficit for Production'],
        ];
        sections.push({
          title: 'Demand & Fulfillment Flow',
          columns: [{ title: 'Step' }, { title: 'Unit' }, { title: 'Quantity', format: 'qty' }],
          rows: metrics.flatMap(([key, label]) => executiveParts.map((p) => [label, p.unit, p.metrics[key]])),
          noTotals: true,
        });
        sections.push({
          title: 'Top Customers',
          columns: [{ title: 'Customer Code' }, { title: 'Customer' }, ...divCol, { title: 'Unit' }, { title: 'Total Demand', ...QTY }, { title: 'Orders', ...INT }, { title: 'Sales / Order Value (PKR)', ...PKR }, { title: 'Outstanding (PKR)', ...PKR }],
          rows: topCustomers.map((r: any) => [r.customerCode || '', r.customerName || '', ...divCell(r), unitOf(r), Number(r.orderedQuantity) || 0, Number(r.totalSalesOrders) || 0, Number(r.invoicedAmount > 0 ? r.invoicedAmount : r.salesOrderAmount || 0), Number(r.outstandingAmount) || 0]),
          rowUnits: topCustomers.map((r: any) => unitOf(r)),
        });
        sections.push({
          title: 'Top Finished Goods',
          columns: [{ title: 'Item Code' }, { title: 'Finished Good' }, ...divCol, { title: 'Unit' }, { title: 'Order Demand', ...QTY }, { title: 'FG Ready (Packed)', ...QTY }, { title: 'Remaining to Pack', ...QTY }, { title: 'Sales Value (PKR)', ...PKR }],
          rows: topItems.map((r: any) => {
            const ord = Number(r.orderedQuantity) || 0;
            const fg = Number(r.finishedGoodsAvailable) || 0;
            return [r.itemCode || '', r.itemName || '', ...divCell(r), itemUnitOf(r), ord, fg, Math.max(0, ord - fg), Number(r.salesAmount > 0 ? r.salesAmount : r.netSalesValue || 0)];
          }),
          rowUnits: topItems.map((r: any) => itemUnitOf(r)),
        });
        break;
      }
      case 'customer_analytics': {
        if (customerViewMode === 'rankings') {
          const metricLabel: Record<string, string> = {
            salesAmount: 'Sales / Invoiced Value',
            deliveredQuantity: 'Delivered Quantity',
            paidAmount: 'Paid Amount',
            outstandingAmount: 'Outstanding Balance',
            orderCount: 'Total Order Count',
          };
          tabTitle = 'Customer Rankings (Ranked Leaderboard)';
          summary.push(`Ranked by: ${metricLabel[rankingMetric] || rankingMetric}`);
          const metricFormat: ReportColumn = rankingMetric.includes('Amount')
            ? { title: 'Ranked Value (PKR)', ...PKR }
            : rankingMetric === 'deliveredQuantity'
              ? { title: 'Ranked Quantity', ...QTY }
              : { title: 'Ranked Orders', ...INT };
          sections.push({
            columns: [{ title: 'Rank', format: 'int' }, { title: 'Customer Code' }, { title: 'Customer' }, ...divCol, { title: 'Unit' }, metricFormat, { title: 'Orders', ...INT }, { title: 'Delivered Qty', ...QTY }, { title: 'Invoiced (PKR)', ...PKR }, { title: 'Paid (PKR)', ...PKR }, { title: 'Outstanding (PKR)', ...PKR }],
            rows: customerRankings.map((r: any) => [Number(r.rank) || null, r.customerCode || '', r.customerName || '', ...divCell(r), unitOf(r), Number(r.metricValue) || 0, Number(r.orders) || 0, Number(r.delivered) || 0, Number(r.invoiced) || 0, Number(r.paid) || 0, Number(r.outstanding) || 0]),
            rowUnits: customerRankings.map((r: any) => unitOf(r)),
          });
        } else {
          tabTitle = 'Customer Rankings (All Customers)';
          sections.push({
            columns: [{ title: 'Customer Code' }, { title: 'Customer' }, ...divCol, { title: 'Unit' }, { title: 'Orders', ...INT }, { title: 'Ordered', ...QTY }, { title: 'Produced', ...QTY }, { title: 'Delivered', ...QTY }, { title: 'Returned', ...QTY }, { title: 'Net Sold', ...QTY }, { title: 'Invoiced (PKR)', ...PKR }, { title: 'Return / Credit (PKR)', ...PKR }, { title: 'Net Sales (PKR)', ...PKR }, { title: 'Paid (PKR)', ...PKR }, { title: 'Outstanding (PKR)', ...PKR }, { title: 'Last Order' }, { title: 'Last Sale' }],
            rows: customerAnalytics.map((r: any) => {
              const credit = Number(r.creditNoteAmount ?? r.returnAmount ?? 0);
              const delivered = Number(r.deliveredQuantity) || 0;
              const returned = Number(r.returnedQuantity) || 0;
              return [r.customerCode || '', r.customerName || '', ...divCell(r), unitOf(r), Number(r.totalSalesOrders) || 0, Number(r.orderedQuantity) || 0, Number(r.producedQuantity) || 0, delivered, returned, Number(r.netSoldQuantity ?? delivered - returned), Number(r.invoicedAmount) || 0, credit, Number(r.netSales ?? (Number(r.invoicedAmount) || 0) - credit), Number(r.paidAmount) || 0, Number(r.outstandingAmount) || 0, dateText(r.lastOrderDate), dateText(r.lastSaleDate)];
            }),
            rowUnits: customerAnalytics.map((r: any) => unitOf(r)),
          });
        }
        break;
      }
      case 'item_analytics': {
        sections.push({
          columns: [{ title: 'Item Code' }, { title: 'Item' }, ...divCol, { title: 'Unit' }, { title: 'Customers', format: 'int' }, { title: 'Ordered', ...QTY }, { title: 'Produced', ...QTY }, { title: 'FG Available', ...QTY }, { title: 'Delivered', ...QTY }, { title: 'Returned', ...QTY }, { title: 'Net Sold', ...QTY }, { title: 'Invoiced Value (PKR)', ...PKR }, { title: 'Return Value (PKR)', ...PKR }, { title: 'Net Sales Value (PKR)', ...PKR }, { title: 'Avg Price (PKR)', format: 'money' }, { title: 'Last Sale' }],
          rows: itemAnalytics.map((r: any) => {
            const delivered = Number(r.deliveredQuantity) || 0;
            const returned = Number(r.returnedQuantity) || 0;
            const invoiced = Number(r.salesAmount ?? r.invoicedValue ?? 0);
            const retVal = Number(r.returnValue) || 0;
            return [r.itemCode || '', r.itemName || '', ...divCell(r), itemUnitOf(r), Number(r.customerCount) || 0, Number(r.orderedQuantity) || 0, Number(r.producedQuantity) || 0, Number(r.finishedGoodsAvailable) || 0, delivered, returned, Number(r.netSoldQuantity ?? delivered - returned), invoiced, retVal, Number(r.netSalesValue ?? invoiced - retVal), Number(r.averageSellingPrice) || 0, dateText(r.lastSaleDate)];
          }),
          rowUnits: itemAnalytics.map((r: any) => itemUnitOf(r)),
        });
        break;
      }
      case 'dispatch_matrix': {
        const m = matrixActionsRef.current?.getReport();
        if (m) {
          sections.push(...m.sections);
          period = m.period;
          division = m.division;
          tabTitle = `Dispatch Matrix (${m.view})`;
        }
        break;
      }
      case 'fulfillment': {
        const delivered = fulfillmentView === 'delivered';
        const rows = delivered ? fulfillmentSplit.delivered : fulfillmentSplit.pending;
        tabTitle = `Order Fulfillment (${delivered ? 'Delivered Orders' : 'Pending / Active Orders'})`;
        summary.push(
          `Open order demand: ${fmtParts(fulfillmentSummary.ordered)} · Pending delivery: ${fmtParts(fulfillmentSummary.remaining)} · Ready FG: ${fmtParts(fulfillmentSummary.fgAvailable)} · Fulfillment rate: ${fulfillmentSummary.fulfillmentRateText}`,
        );
        if (fulfillmentSearch.trim()) summary.push(`Search: "${fulfillmentSearch.trim()}"`);
        sections.push({
          title: delivered ? 'Delivered Orders' : 'Pending / Active Orders',
          columns: [{ title: 'Order No' }, { title: 'Customer' }, ...divCol, { title: 'Order Date' }, { title: 'Status' }, { title: 'Unit' }, { title: 'Ordered', ...QTY }, { title: 'Produced', ...QTY }, { title: 'FG Available', ...QTY }, { title: 'Delivered', ...QTY }, { title: 'Remaining', ...QTY }, { title: 'Fulfillment %', format: 'pct' }],
          rows: rows.map((r: any) => [r.orderNumber || '', r.customerName || '', ...divCell(r), dateText(r.orderDate), String(r.status || '').replace(/_/g, ' '), unitOf(r), Number(r.orderedQuantity) || 0, Number(r.producedQuantity) || 0, Number(r.finishedGoodsAvailable) || 0, Number(r.deliveredQuantity) || 0, Number(r.remainingDeliveryQuantity) || 0, Number(r.fulfillmentPercentage) || 0]),
          rowUnits: rows.map((r: any) => unitOf(r)),
        });
        sections.push({
          title: 'FG Planning: Safety Stock & Open Demand',
          columns: [{ title: 'Item Code' }, { title: 'Item' }, ...divCol, { title: 'Unit' }, { title: 'Total Order Demand', ...QTY }, { title: 'Net Pending Demand', ...QTY }, { title: 'Packed (FGR)', ...QTY }, { title: 'Current FG Stock', ...QTY }, { title: 'Total Available', ...QTY }, { title: 'Balance (+ Surplus / - Deficit)', ...QTY }, { title: 'Status' }],
          rows: fgAvailability.map((r: any) => {
            const packedFgr = Number(r.packedInCartonsFgr ?? r.reserved ?? 0);
            const currentFg = Number(r.available ?? Math.max(0, (r.onHand || 0) - (r.reserved || 0)));
            const totalAvail = Number(r.totalAvailableStock ?? packedFgr + currentFg);
            const netPending = Number(r.netPendingDemand ?? r.openSalesOrderQuantity ?? 0);
            const shortage = Number(r.finalBalanceShortage ?? netPending - totalAvail);
            return [r.itemCode || '', r.itemName || '', ...divCell(r), itemUnitOf(r), Number(r.totalOrderDemand || netPending), netPending, packedFgr, currentFg, totalAvail, -shortage, String(r.status || '').replace(/_/g, ' ')];
          }),
          rowUnits: fgAvailability.map((r: any) => itemUnitOf(r)),
        });
        break;
      }
      case 'fgr_available': {
        const rows = filterFgrRows(fgrRows, fgrSearch);
        if (fgrSearch.trim()) summary.push(`Filter: "${fgrSearch.trim()}"`);
        const packs = mergeQtyParts(rows.map((r) => ({ unit: fgrPackUnitOf(r), qty: Number(r.readyCartons) || 0 })));
        const fmtParts2 = (parts: QtyPart[]) => formatQtyParts(parts, (n) => formatDecimal(n, 2));
        const totalKg = Math.round(rows.reduce((s, r) => s + (Number(r.readyWeightKg) || 0), 0) * 100) / 100;
        summary.push(
          `Total ready FGR stock: ${fmtParts2(rows.map((r) => ({ unit: fgrUnitOf(r), qty: Number(r.readyQty) || 0 })))} · ${packs.length > 0 ? fmtParts2(packs) : '0 CTN'} · Total Weight: ${formatDecimal(totalKg, 2)} KG · ${rows.length} lines`,
        );
        const packTitles = Array.from(new Set(rows.map(fgrPackUnitOf)));
        // Package columns total per package unit (col 6), Ready Qty per selling unit (col 9).
        const off = divCol.length;
        sections.push({
          columns: [{ title: 'Customer' }, ...divCol, { title: 'SOC #' }, { title: 'Item Code' }, { title: 'Item' }, { title: 'Packing Style' }, { title: 'Package Unit' }, { title: `Ready ${packTitles.length > 0 ? packTitles.join(' / ') : 'CTN'}`, ...QTY, unitColumn: 5 + off }, { title: 'Short in Warehouse', ...QTY, unitColumn: 5 + off }, { title: 'Unit' }, { title: 'Ready Qty', ...QTY, unitColumn: 8 + off }, { title: 'Weight (KG)', format: 'qty', total: 'sum' }, { title: 'Packed Since' }],
          rows: rows.map((r) => [r.customerName || '', ...divCell(r), r.socNo || 'Not tagged', r.itemCode || '', r.itemName || '', r.packingStyle || '', fgrPackUnitOf(r), Number(r.readyCartons) || 0, Number(r.shortfallCartons) || 0, fgrUnitOf(r), Number(r.readyQty) || 0, Number(r.readyWeightKg) || 0, dateText(r.oldestPackedAt)]),
        });
        break;
      }
      case 'outstanding': {
        tabTitle = `Statements (${outstandingOnly ? 'Outstanding Only' : 'All Customers'})`;
        sections.push({
          columns: [{ title: 'Customer Code' }, { title: 'Customer' }, ...divCol, { title: 'Invoices', ...INT }, { title: 'Invoiced (PKR)', ...PKR }, { title: 'Paid (PKR)', ...PKR }, { title: 'Outstanding (PKR)', ...PKR }, { title: 'Oldest Invoice' }, { title: 'Latest Invoice' }],
          rows: outstandingReport.map((r: any) => [r.customerCode || '', r.customerName || '', ...divCell(r), Number(r.invoiceCount) || 0, Number(r.invoiceAmount) || 0, Number(r.paidAmount) || 0, Number(r.outstanding) || 0, dateText(r.oldestOutstandingDate), dateText(r.latestInvoiceDate)]),
        });
        break;
      }
      default:
        break;
    }
    return { tabTitle, division, period, sections, summary };
  };

  const runReportExport = (kind: 'excel' | 'pdf' | 'print') => {
    const report = buildActiveTabReport();
    try {
      const ok =
        kind === 'excel'
          ? exportSalesAnalyticsExcel(report)
          : kind === 'pdf'
            ? exportSalesAnalyticsPdf(report)
            : printSalesAnalyticsReport(report);
      if (!ok) message.warning('There is no data on this tab to export');
    } catch (err) {
      console.error('Sales Analytics export failed:', err);
      message.error('Export failed. Please try again.');
    }
  };

  /** Clean print of the open customer statement (no drawer or page chrome). */
  const printCustomerStatement = () => {
    if (!selectedCustomer) return;
    const ok = printSalesAnalyticsReport({
      tabTitle: `Customer Statement: ${selectedCustomer.customerName || ''}`,
      division: selectedCustomer.__divisionName || reportDivisionText,
      period: 'Full ledger',
      summary: [
        `Customer Code: ${selectedCustomer.customerCode || '—'} · Payment Terms: ${selectedCustomer.paymentTerms || 'Net 30 Days'} · Outstanding Balance: PKR ${formatDecimal(selectedCustomer.outstanding || selectedCustomer.outstandingAmount || 0, 2)}`,
      ],
      sections: [
        {
          title: 'Chronological Ledger Entries',
          columns: [{ title: 'Date' }, { title: 'Doc Number' }, { title: 'Type' }, { title: 'Description' }, { title: 'Debit (PKR)', ...PKR }, { title: 'Credit (PKR)', ...PKR }, { title: 'Balance (PKR)', format: 'money' }, { title: 'Status' }],
          rows: statementEntries.map((e: any) => [dateText(e.transactionDate), e.documentNumber || '', String(e.documentType || '').replace(/_/g, ' '), e.reference || e.description || '', Number(e.debit) || 0, Number(e.credit) || 0, Number(e.runningBalance) || 0, e.status || 'POSTED']),
        },
      ],
    });
    if (!ok) message.warning('There are no ledger entries to print');
  };

  const handleHeaderRefresh = () => {
    if (isDispatchTab) {
      matrixActionsRef.current?.refresh();
    } else if (activeTab === 'dashboard') {
      void loadDashboardData();
    } else {
      void loadTabData(activeTab);
    }
  };

  const divisionSelect = (ariaLabel: string, width: number) => (
    <Select
      aria-label={ariaLabel}
      value={divisionId ?? undefined}
      onChange={(val) => setDivisionId(val)}
      loading={!divisionId}
      placeholder="Division"
      style={{ width }}
      popupMatchSelectWidth={false}
      options={divisionOptions}
    />
  );

  const headerExtra = (
    <Space size={8} wrap>
      {divisionSelect('Analytics Division', 270)}
      {!isLiveTab && (
        <Select
          aria-label="Analytics Period"
          value={period}
          onChange={(val) => setPeriod(val)}
          style={{ width: 150 }}
          options={[
            { value: 'all', label: 'All Time' },
            { value: 'today', label: 'Today' },
            { value: 'this_week', label: 'This Week' },
            { value: 'this_month', label: 'This Month' },
            { value: 'this_quarter', label: 'This Quarter' },
            { value: 'this_year', label: 'This Year' },
            { value: 'custom', label: 'Custom Range' },
          ]}
        />
      )}
      {!isLiveTab && period === 'custom' && (
        <RangePicker
          value={dateRange}
          onChange={(dates) => setDateRange(dates as any)}
          style={{ width: 240 }}
        />
      )}
      <Dropdown
        trigger={['click']}
        menu={{
          items: [
            { key: 'xlsx', label: 'Excel workbook (.xlsx)', icon: <FileExcelOutlined /> },
            ...(exportOptions.length > 0 ? [{ type: 'divider' as const }] : []),
            ...exportOptions.map((o) => ({ key: `csv:${o.key}`, label: `${o.label} raw data (.csv)`, icon: <FileTextOutlined /> })),
          ],
          onClick: ({ key }) => {
            if (key === 'xlsx') runReportExport('excel');
            else exportOptions.find((o) => `csv:${o.key}` === key)?.run();
          },
        }}
      >
        <Button icon={<FileExcelOutlined />} title={`Export ${TAB_TITLES[activeTab] || 'this tab'} to Excel`}>
          Export Excel <DownOutlined style={{ fontSize: 10 }} />
        </Button>
      </Dropdown>
      <Tooltip title={`Executive PDF of ${TAB_TITLES[activeTab] || 'this tab'}`}>
        <Button icon={<FilePdfOutlined />} onClick={() => runReportExport('pdf')}>
          Export PDF
        </Button>
      </Tooltip>
      <Tooltip title="Clean printable report of this tab (no sidebar or buttons)">
        <Button icon={<PrinterOutlined />} onClick={() => runReportExport('print')}>
          Print View
        </Button>
      </Tooltip>
      {activeTab === 'fgr_available' && (
        <Tooltip title="Copy the FGR Available report and open WhatsApp">
          <Button
            icon={<WhatsAppOutlined />}
            onClick={() => void handleShareFgrWhatsApp()}
            style={{ color: '#16a34a', borderColor: '#86efac' }}
          >
            WhatsApp
          </Button>
        </Tooltip>
      )}
      {isDispatchTab && (
        <Tooltip title="Share the dispatch summary on WhatsApp">
          <Button
            icon={<WhatsAppOutlined />}
            onClick={() => matrixActionsRef.current?.shareWhatsApp()}
            style={{ color: '#16a34a', borderColor: '#86efac' }}
          >
            WhatsApp
          </Button>
        </Tooltip>
      )}
      <Button icon={<ReloadOutlined />} onClick={handleHeaderRefresh} loading={headerLoading}>
        Refresh
      </Button>
    </Space>
  );

  const tabLabel = (icon: React.ReactNode, text: string) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
      {icon}
      {text}
    </span>
  );

  return (
    <div className="sales-invoice-container sa-root" style={surfaceVars}>
      <PageHeader
        icon={<DashboardOutlined />}
        title="Sales Intelligence & Analytics"
        subtitle="Orders, production, dispatch, invoicing and receivables in one view"
        extra={headerExtra}
      />

      {/* Print-only heading: the app header is hidden when printing */}
      <div className="sa-print-title">
        Sales Intelligence & Analytics: {TAB_TITLES[activeTab] || 'Report'}
        <small>
          {isAllDivisions ? 'All Divisions' : activeDivision ? divisionLabel(activeDivision) : 'Division'}
          {!isLiveTab ? ` · ${PERIOD_LABELS[period] || period}` : ' · Live stock'}
          {!isLiveTab && period === 'custom' && dateRange?.[0] && dateRange?.[1]
            ? ` (${dateRange[0].format('DD MMM YYYY')} – ${dateRange[1].format('DD MMM YYYY')})`
            : ''}
          {` · Printed ${dayjs().format('DD MMM YYYY, HH:mm')}`}
        </small>
      </div>

      {/* Folder tabs */}
      <Tabs
        className="sa-folder-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        type="card"
        tabBarGutter={4}
        items={[
          {
            key: 'dashboard',
            label: tabLabel(<DashboardOutlined />, 'Pipeline Overview'),
            children: (
              <div>
                {isAllDivisions && unassignedOrderCount > 0 && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    message={`${unassignedOrderCount} sales ${unassignedOrderCount === 1 ? 'order has' : 'orders have'} no division and ${unassignedOrderCount === 1 ? 'is' : 'are'} not included in these totals.`}
                    description="Assign a division to these orders so their quantities are counted in the correct unit."
                  />
                )}
                {/* Row 1: Executive Sales Demand & Fulfillment Flow (5-Step Formula) */}
                <SectionCaption
                  extra={
                    dashboardUnits.includes('GRS') ? (
                      <Tag style={{ margin: 0, fontSize: 11, fontWeight: 500, textTransform: 'none', letterSpacing: 0 }}>
                        1 GRS = 144 PCS
                      </Tag>
                    ) : undefined
                  }
                >
                  Demand & Fulfillment Flow ({dashboardUnits.join(' · ')})
                </SectionCaption>
                <div className="sa-kpi-grid">
                  {/* Step 1: Total Order Demand (Gross) */}
                  <ActionKpiCard
                    stepBadge="1"
                    {...execKpi('totalOrderDemand')}
                    label="Total Order Demand"
                    subLabel="Total customer order volume"
                    icon={<ShoppingCartOutlined />}
                    accent="#7c3aed"
                    actionText="View order book"
                    onAction={() => navigate('/sales/orders')}
                  />

                  {/* Step 2: Dispatched / Delivered Volume */}
                  <ActionKpiCard
                    stepBadge="2"
                    {...execKpi('dispatchedVolume')}
                    label="Dispatched Volume"
                    subLabel="Stock shipped to customers"
                    icon={<CheckCircleOutlined />}
                    accent="#10b981"
                    actionText="Delivery history"
                    onAction={() => navigate('/sales/deliveries')}
                  />

                  {/* Step 3: Net Pending Orders (Demand Breakdown) */}
                  <ActionKpiCard
                    stepBadge="3"
                    {...execKpi('netPendingOrders')}
                    label="Net Pending Orders"
                    subLabel="Demand - Dispatched"
                    icon={<ClockCircleOutlined />}
                    accent="#f59e0b"
                    actionText="Demand breakdown"
                    onAction={() => setActiveTab('fulfillment')}
                  />

                  {/* Step 4: Available FG Stock (Ready + Packed) */}
                  <ActionKpiCard
                    stepBadge="4"
                    {...execKpi('availableFgStock')}
                    label="Available FG Stock"
                    subLabel="Floor stock + packed cartons"
                    icon={<AppstoreOutlined />}
                    accent="#0284c7"
                    actionText="View FG inventory"
                    onAction={() => setActiveTab('fulfillment')}
                  />

                  {/* Step 5: Net Deficit for Production */}
                  <ActionKpiCard
                    stepBadge="5"
                    {...execKpi('netDeficitForProduction')}
                    label="Net Deficit for Production"
                    subLabel="Pending Demand - Available FG"
                    icon={<BuildOutlined />}
                    accent="#e11d48"
                    actionText="Production backlog"
                    onAction={() => setActiveTab('fulfillment')}
                  />
                </div>

                {/* Row 2: Financial Reconciliation (Audited Ledger Totals) */}
                <SectionCaption>Financial Summary</SectionCaption>
                <div className="sa-kpi-grid">
                    <ActionKpiCard
                      value={formatDecimal(kpis.grossSales !== undefined ? kpis.grossSales : kpis.invoicedAmount, 2)}
                      prefix="PKR"
                      label="Gross Sales (Invoiced)"
                      icon={<DollarOutlined />}
                      accent="#2563eb"
                      actionText="All sales invoices"
                      onAction={() => navigate('/sales/invoices')}
                    />
                    <ActionKpiCard
                      value={formatDecimal(kpis.creditNoteAmount !== undefined ? kpis.creditNoteAmount : (kpis.returnAmount || 0), 2)}
                      prefix="PKR"
                      label={`Returns & Credit (${kpis.creditNotesCount || kpis.returnCount || 0} CNs)`}
                      icon={<RollbackOutlined />}
                      accent="#dc2626"
                      actionText="View returns"
                      onAction={() => navigate('/sales/returns')}
                    />
                    <ActionKpiCard
                      value={formatDecimal(kpis.netSales !== undefined ? kpis.netSales : ((kpis.grossSales ?? kpis.invoicedAmount) - (kpis.creditNoteAmount ?? 0)), 2)}
                      prefix="PKR"
                      label="Net Sales (Audited)"
                      icon={<FileTextOutlined />}
                      accent="#64748b"
                      actionText="View invoices"
                      onAction={() => navigate('/sales/invoices')}
                    />
                    <ActionKpiCard
                      value={formatDecimal(kpis.paidAmount, 2)}
                      prefix="PKR"
                      label="Customer Payments Received"
                      icon={<ArrowUpOutlined />}
                      accent="#10b981"
                      actionText="Customer statements"
                      onAction={() => setActiveTab('outstanding')}
                    />
                    <ActionKpiCard
                      value={formatDecimal(kpis.reconciledOutstanding !== undefined ? kpis.reconciledOutstanding : kpis.outstandingAmount, 2)}
                      prefix="PKR"
                      label="Outstanding Receivables"
                      icon={<DollarOutlined />}
                      accent="#f59e0b"
                      actionText="Chase unpaid invoices"
                      onAction={() => setActiveTab('outstanding')}
                    />
                </div>

                {/* Visual Sales Pipeline (5 in Top Row, 4 in Bottom Row) */}
                <Card
                  title={
                    <Space>
                      <BarChartOutlined style={{ color: '#722ed1' }} />
                      <span>Sales & Returns Pipeline</span>
                    </Space>
                  }
                  style={{ marginBottom: 24 }}
                >
                  <div className="sa-pipeline-grid">
                    {pipeline.slice(0, 9).map((p, idx) => {
                      const meta = getStageMeta(p.stage);
                      const isFg = p.stage === 'FINISHED_GOODS';
                      const fgStock = isFg ? execKpi('availableFgStock') : null;
                      const qtyValue = fmtParts(p.valueParts || []);
                      const valueLine =
                        p.stage === 'PRODUCTION'
                          ? `${qtyValue} produced`
                          : isFg
                          ? 'Ready warehouse stock'
                          : p.unit === 'PKR'
                          ? `PKR ${formatDecimal(p.value, 0)}`
                          : qtyValue;
                      return (
                        <ExecutiveKpiCard
                          key={p.stage}
                          step={String(idx + 1)}
                          label={p.title}
                          value={fgStock ? fgStock.value : formatDecimal(p.count, 0)}
                          suffix={fgStock ? fgStock.suffix : STAGE_UNIT_LABEL[p.stage] || p.unit}
                          sub={valueLine}
                          accent={p.color}
                          icon={meta.icon}
                          title={meta.subLabel}
                        />
                      );
                    })}
                  </div>
                </Card>

                {/* Highlights: Top Customers & Top Finished Goods */}
                <Row gutter={[16, 16]}>
                  <Col xs={24} xl={10}>
                    <Card
                      title={
                        <Space>
                          <UserOutlined style={{ color: '#1890ff' }} />
                          <span>Top Customers by Sales Value</span>
                        </Space>
                      }
                      extra={
                        <Button type="link" size="small" onClick={() => setActiveTab('customer_analytics')}>
                          View All
                        </Button>
                      }
                    >
                      <Table
                        expandable={SA_TABLE_EXPANDABLE}
                        size="small"
                        dataSource={topCustomers}
                        rowKey={(r: any) => `${r.customerId}_${r.__divisionId || ''}`}
                        pagination={false}
                        scroll={{ x: 680 }}
                        columns={[
                          { 
                            title: 'Customer', 
                            key: 'customerName',
                            width: 200,
                            render: (_, r: any) => (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, whiteSpace: 'nowrap' }}>
                                <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--sa-text, var(--inv-text-primary))', letterSpacing: -0.2 }}>
                                  {r.customerName}
                                </div>
                                {r.customerCode && (
                                  <div>
                                    <Tag color="gold" style={{ fontSize: 10.5, fontWeight: 800, margin: 0, padding: '0.5px 7px', borderRadius: 4, letterSpacing: 0.5 }}>
                                      {r.customerCode}
                                    </Tag>
                                  </div>
                                )}
                              </div>
                            ),
                          },
                          { 
                            title: 'Items & Total Demand', 
                            key: 'itemsDemand', 
                            align: 'right',
                            width: 140,
                            render: (_, r: any) => (
                              <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                                <div style={{ fontWeight: 800, color: 'var(--theme-accent, #38bdf8)', fontSize: 13 }}>
                                  {fmtQty(r.orderedQuantity || 0, unitOf(r))}
                                </div>
                                <div style={{ fontSize: 11, color: 'var(--inv-text-muted, #94a3b8)', fontWeight: 600, marginTop: 1 }}>
                                  {r.totalItemsCount ? `${r.totalItemsCount} Item(s)` : 'All Items'}
                                </div>
                              </div>
                            ),
                          },
                          { 
                            title: 'Orders', 
                            dataIndex: 'totalSalesOrders', 
                            key: 'totalSalesOrders', 
                            align: 'right',
                            width: 75,
                            render: (val) => <Tag color="blue" style={{ fontWeight: 700, borderRadius: 10 }}>{formatDecimal(val || 0, 0)}</Tag>,
                          },
                          {
                            title: 'Sales / Order Value',
                            key: 'salesVal',
                            align: 'right',
                            width: 135,
                            render: (_, r: any) => {
                              const val = r.invoicedAmount > 0 ? r.invoicedAmount : (r.salesOrderAmount || 0);
                              return (
                                <span style={{ fontWeight: 700, color: '#10b981', fontVariantNumeric: 'tabular-nums' }}>
                                  PKR {formatDecimal(val, 0)}
                                </span>
                              );
                            },
                          },
                          {
                            title: 'Outstanding',
                            dataIndex: 'outstandingAmount',
                            key: 'outstandingAmount',
                            align: 'right',
                            width: 130,
                            render: (val) => (
                              <span style={{ color: Number(val || 0) > 0 ? '#f87171' : '#34d399', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                                PKR {formatDecimal(val || 0, 0)}
                              </span>
                            ),
                          },
                        ]}
                      />
                    </Card>
                  </Col>
                  <Col xs={24} xl={14}>
                    <Card
                      title={
                        <Space>
                          <AppstoreOutlined style={{ color: '#52c41a' }} />
                          <span style={{ color: 'var(--sa-text, var(--inv-text-primary))', fontWeight: 700 }}>Top Selling Finished Goods</span>
                        </Space>
                      }
                      extra={
                        <Button type="link" size="small" onClick={() => setActiveTab('item_analytics')}>
                          View All
                        </Button>
                      }
                    >
                      <Table
                        expandable={SA_TABLE_EXPANDABLE}
                        size="small"
                        dataSource={topItems}
                        rowKey={(r: any) => `${r.itemId}_${r.__divisionId || ''}`}
                        pagination={false}
                        scroll={{ x: 880 }}
                        columns={[
                          { 
                            title: 'Finished Good', 
                            key: 'itemName',
                            width: 360,
                            render: (_, r: any) => renderItemNameWithParts(r.itemName, r.itemCode),
                          },
                          { 
                            title: 'Order Demand', 
                            dataIndex: 'orderedQuantity', 
                            key: 'orderedQuantity', 
                            align: 'right',
                            width: 130,
                            render: (val, r: any) => (
                              <span style={{ fontWeight: 800, color: 'var(--theme-accent, #38bdf8)', fontSize: 13 }}>
                                {fmtQty(val || 0, itemUnitOf(r))}
                              </span>
                            ),
                          },
                          {
                            title: 'FG Ready (Packed)',
                            dataIndex: 'finishedGoodsAvailable',
                            key: 'finishedGoodsAvailable',
                            align: 'right',
                            width: 145,
                            render: (val, r: any) => {
                              const pcs = r.baseQuantity || (Number(val || 0) * 144);
                              const ctns = Math.round(Number(val || 0) / 20);
                              return (
                                <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                                  <Tag color={Number(val || 0) > 0 ? 'cyan' : 'default'} style={{ fontWeight: 700, fontSize: 12 }}>
                                    {fmtQty(val || 0, itemUnitOf(r))}
                                  </Tag>
                                  {Number(val || 0) > 0 && itemUnitOf(r) === 'GRS' && (
                                    <div style={{ fontSize: 10.5, color: 'var(--inv-text-secondary, #cbd5e1)', marginTop: 2, fontWeight: 600 }}>
                                      {formatDecimal(pcs, 0)} PCS {ctns > 0 ? `· ${ctns} CTN` : ''}
                                    </div>
                                  )}
                                </div>
                              );
                            },
                          },
                          {
                            title: 'Remaining to Pack',
                            key: 'remainingToPack',
                            align: 'right',
                            width: 145,
                            render: (_, r: any) => {
                              const ord = Number(r.orderedQuantity || 0);
                              const fgr = Number(r.finishedGoodsAvailable || 0);
                              const rem = Math.max(0, ord - fgr);
                              const remPcs = rem * 144;
                              const remCtns = Math.round(rem / 20);
                              return (
                                <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                                  <Tag color={rem > 0 ? 'orange' : 'green'} style={{ fontWeight: 800, fontSize: 12 }}>
                                    {fmtQty(rem, itemUnitOf(r))}
                                  </Tag>
                                  <div style={{ fontSize: 10.5, color: rem > 0 ? '#fb923c' : '#4ade80', marginTop: 2, fontWeight: 600 }}>
                                    {rem <= 0
                                      ? 'Fully packed'
                                      : itemUnitOf(r) === 'GRS'
                                      ? `${formatDecimal(remPcs, 0)} PCS ${remCtns > 0 ? `· ${remCtns} CTN` : ''}`
                                      : 'To pack'}
                                  </div>
                                </div>
                              );
                            },
                          },
                          {
                            title: 'Sales Value',
                            key: 'salesVal',
                            align: 'right',
                            width: 130,
                            render: (_, r: any) => {
                              const val = r.salesAmount > 0 ? r.salesAmount : (r.netSalesValue || 0);
                              return (
                                <span style={{ fontWeight: 700, color: '#10b981', fontVariantNumeric: 'tabular-nums' }}>
                                  PKR {formatDecimal(val, 0)}
                                </span>
                              );
                            },
                          },
                        ]}
                      />
                    </Card>
                  </Col>
                </Row>

                {/* Nipple Demand & Finished Goods Stock Balance Table (Shared with Inventory Reports) */}
                <NippleDemandStockBalanceCard dataSource={computedNippleAnalytics} marginTop={16} />
              </div>
            ),
          },
          {
            key: 'customer_analytics',
            label: tabLabel(<TrophyOutlined />, 'Customer Rankings'),
            children: (
              <div>
                {/* Ranking selector bar */}
                {/* Mode & Ranking Selector Bar */}
                <Row justify="space-between" align="middle" style={{ marginBottom: 16 }}>
                  <Col>
                    <Space size="middle">
                      <Space size={6}>
                        <Text type="secondary" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                          Division
                        </Text>
                        {divisionSelect('Ranking Division', 270)}
                      </Space>
                      <Segmented
                        className="sa-no-print"
                        value={customerViewMode}
                        onChange={(val) => setCustomerViewMode(val as string)}
                        options={[
                          { label: 'All Customers', value: 'table' },
                          { label: 'Ranked Leaderboard', value: 'rankings' },
                        ]}
                      />
                      {customerViewMode === 'rankings' && (
                        <Space>
                          <TrophyOutlined style={{ color: '#faad14' }} />
                          <Text strong>Rank by</Text>
                          <Select
                            value={rankingMetric}
                            onChange={(val) => {
                              setRankingMetric(val);
                              loadTabData('customer_analytics');
                            }}
                            style={{ width: 190 }}
                            options={[
                              { value: 'salesAmount', label: 'Sales / Invoiced Value' },
                              { value: 'deliveredQuantity', label: 'Delivered Quantity' },
                              { value: 'paidAmount', label: 'Paid Amount' },
                              { value: 'outstandingAmount', label: 'Outstanding Balance' },
                              { value: 'orderCount', label: 'Total Order Count' },
                            ]}
                          />
                        </Space>
                      )}
                    </Space>
                  </Col>
                </Row>

                <Table
                  expandable={SA_TABLE_EXPANDABLE}
                  dataSource={customerViewMode === 'rankings' ? customerRankings : customerAnalytics}
                  columns={customerViewMode === 'rankings' ? rankingColumns : customerColumns}
                  rowKey={(r: any) => `${r.customerId}_${r.__divisionId || ''}`}
                  loading={loading}
                  scroll={{ x: 'max-content' }}
                  pagination={printMode ? false : { pageSize: 15 }}
                />
              </div>
            ),
          },
          {
            key: 'item_analytics',
            label: tabLabel(<AppstoreOutlined />, 'Items & FG'),
            children: (
              <div>
                <SectionCaption>Finished goods sales performance and stock</SectionCaption>

                <Table
                  expandable={SA_TABLE_EXPANDABLE}
                  dataSource={itemAnalytics}
                  columns={itemColumns}
                  rowKey={(r: any) => `${r.itemId}_${r.__divisionId || ''}`}
                  loading={loading}
                  scroll={{ x: 'max-content' }}
                  pagination={printMode ? false : { pageSize: 15 }}
                />
              </div>
            ),
          },
          {
            key: 'dispatch_matrix',
            label: tabLabel(<TableOutlined />, 'Dispatch Matrix'),
            children: (
              <CustomerItemDispatchMatrix
                initialDivisionId={urlDivisionId}
                divisionId={divisionId ?? undefined}
                onDivisionChange={setDivisionId}
                allowedDivisions={divisions}
                actionsRef={matrixActionsRef}
                onLoadingChange={setMatrixLoading}
                billingColumns={matrixColumns}
              />
            ),
          },
          {
            key: 'fulfillment',
            label: tabLabel(<SafetyCertificateOutlined />, 'Order Fulfillment'),
            children: (
              <div>
                {/* Fulfillment KPI Summary Cards */}
                <SectionCaption>Order Fulfillment Summary ({fulfillmentSummary.units.join(' · ')} · {periodText})</SectionCaption>
                <div className="sa-kpi-grid">
                    <ActionKpiCard
                      {...qtyKpi(fulfillmentSummary.ordered)}
                      label="Total Order Demand"
                      icon={<ShoppingCartOutlined />}
                      accent="#7c3aed"
                      subLabel={`Open order demand · ${fulfillmentSummary.openOrdersCount} active order${fulfillmentSummary.openOrdersCount === 1 ? '' : 's'}`}
                    />
                    <ActionKpiCard
                      {...qtyKpi(fulfillmentSummary.packedInPeriod)}
                      label="Total Packed / Produced"
                      icon={<BuildOutlined />}
                      accent="#0284c7"
                      subLabel={`Packed in selected period (${periodText}) · ${
                        fulfillmentSummary.packedPackages.length > 0
                          ? fmtParts(fulfillmentSummary.packedPackages)
                          : `0 ${packUnitFor(primaryUnit, activeDivision?.name)}`
                      }`}
                    />
                    <ActionKpiCard
                      {...qtyKpi(fulfillmentSummary.fgAvailable)}
                      label="Ready FG Available"
                      icon={<InboxOutlined />}
                      accent="#0d9488"
                      subLabel="Live warehouse FG balance"
                      actionText="View FGR Available"
                      onAction={() => setActiveTab('fgr_available')}
                    />
                    <ActionKpiCard
                      {...qtyKpi(fulfillmentSummary.dispatchedInPeriod)}
                      label="Delivered to Customers"
                      icon={<CheckCircleOutlined />}
                      accent="#16a34a"
                      subLabel={`Dispatched in selected period (${periodText}) · ${fulfillmentSummary.deliveryNotes} delivery note${fulfillmentSummary.deliveryNotes === 1 ? '' : 's'}`}
                    />
                    <ActionKpiCard
                      {...qtyKpi(fulfillmentSummary.remaining)}
                      label="Pending Delivery Balance"
                      icon={<ClockCircleOutlined />}
                      accent="#ea580c"
                      subLabel="Remaining open order balance"
                    />
                    <ActionKpiCard
                      value={fulfillmentSummary.fulfillmentRateText}
                      label="Overall Fulfillment Rate"
                      icon={<SafetyCertificateOutlined />}
                      accent={fulfillmentSummary.lowestFulfillmentPct >= 80 ? '#059669' : '#6366f1'}
                      subLabel={`${fmtParts(fulfillmentSummary.allDelivered)} of ${fmtParts(fulfillmentSummary.allOrdered)} · all listed orders`}
                    />
                </div>

                <Row gutter={[16, 16]}>
                  {/* Fulfillment Table */}
                  <Col span={24}>
                    <Card
                      title={
                        <Space>
                          <ShoppingCartOutlined style={{ color: '#722ed1' }} />
                          <span>Sales Order Fulfillment</span>
                        </Space>
                      }
                      extra={
                        <Input
                          allowClear
                          prefix={<SearchOutlined />}
                          placeholder="Search by SOC #, Customer name, or Item..."
                          value={fulfillmentSearch}
                          onChange={(e) => setFulfillmentSearch(e.target.value)}
                          style={{ width: 340 }}
                          aria-label="Search orders"
                        />
                      }
                      style={{ marginBottom: 24 }}
                    >
                      <Tabs
                        size="small"
                        activeKey={fulfillmentView}
                        onChange={setFulfillmentView}
                        style={{ marginBottom: 4 }}
                        items={[
                          { key: 'pending', label: `Pending / Active Orders (${fulfillmentSplit.pending.length})` },
                          { key: 'delivered', label: `Delivered Orders (${fulfillmentSplit.delivered.length})` },
                        ]}
                      />
                      <Table
                        dataSource={fulfillmentView === 'delivered' ? fulfillmentSplit.delivered : fulfillmentSplit.pending}
                        columns={fulfillmentColumns}
                        rowKey="orderId"
                        loading={loading}
                        scroll={{ x: 'max-content' }}
                        pagination={printMode ? false : { pageSize: 10 }}
                        expandable={{
                          expandIcon: diagonalExpandIcon,
                          expandedRowRender: (record: any) => {
                            if (!record.items || record.items.length === 0) {
                              return <div style={{ padding: '8px 16px', color: '#8c8c8c' }}>No item line details available</div>;
                            }
                            return (
                              <div style={{ margin: '8px 0', background: 'rgba(0,0,0,0.02)', padding: '12px', borderRadius: 6 }}>
                                <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 12, color: 'var(--inv-text-secondary, #64748b)' }}>
                                  ORDER ITEM BREAKDOWN ({record.orderNumber})
                                </div>
                                <Table
                                  expandable={SA_TABLE_EXPANDABLE}
                                  dataSource={record.items}
                                  rowKey={(r: any) => `${r.itemId}_${r.__divisionId || ''}`}
                                  pagination={false}
                                  size="small"
                                  columns={[
                                    {
                                      title: 'Item Name',
                                      dataIndex: 'itemName',
                                      key: 'itemName',
                                      render: (name: string, it: any) => renderItemNameWithParts(name, it.itemCode),
                                    },
                                    {
                                      title: 'Ordered',
                                      dataIndex: 'orderedQuantity',
                                      key: 'orderedQuantity',
                                      align: 'right',
                                      render: (qty: number) => fmtQty(qty, unitOf(record)),
                                    },
                                    {
                                      title: 'Produced',
                                      dataIndex: 'producedQuantity',
                                      key: 'producedQuantity',
                                      align: 'right',
                                      render: (qty: number) => <span style={{ color: '#fa8c16' }}>{fmtQty(qty, unitOf(record))}</span>,
                                    },
                                    {
                                      title: 'FG Available',
                                      dataIndex: 'finishedGoodsAvailable',
                                      key: 'finishedGoodsAvailable',
                                      align: 'right',
                                      render: (qty: number) => <span style={{ color: '#13c2c2', fontWeight: 600 }}>{fmtQty(qty, unitOf(record))}</span>,
                                    },
                                    {
                                      title: 'Delivered',
                                      dataIndex: 'deliveredQuantity',
                                      key: 'deliveredQuantity',
                                      align: 'right',
                                      render: (qty: number) => <span style={{ color: '#52c41a' }}>{fmtQty(qty, unitOf(record))}</span>,
                                    },
                                    {
                                      title: 'Remaining',
                                      dataIndex: 'remainingDeliveryQuantity',
                                      key: 'remainingDeliveryQuantity',
                                      align: 'right',
                                      render: (qty: number) => <span style={{ color: qty > 0 ? '#ff4d4f' : '#52c41a' }}>{fmtQty(qty, unitOf(record))}</span>,
                                    },
                                    {
                                      title: 'Fulfillment %',
                                      dataIndex: 'fulfillmentPercentage',
                                      key: 'fulfillmentPercentage',
                                      width: 140,
                                      render: (pct: number) => (
                                        <Progress
                                          percent={pct}
                                          size="small"
                                          status={pct >= 100 ? 'success' : pct > 0 ? 'active' : 'normal'}
                                        />
                                      ),
                                    },
                                  ]}
                                />
                              </div>
                            );
                          },
                          rowExpandable: (record: any) => Boolean(record.items && record.items.length > 0),
                        }}
                      />
                    </Card>
                  </Col>

                  {/* Safety Stock & Open Orders FG Planning */}
                  <Col span={24}>
                    <Card
                      title={
                        <Space>
                          <AlertOutlined style={{ color: '#fa8c16' }} />
                          <span>FG Planning: Safety Stock & Open Demand</span>
                        </Space>
                      }
                    >
                      <Table
                        expandable={SA_TABLE_EXPANDABLE}
                        dataSource={fgAvailability}
                        columns={fgPlanningColumns}
                        rowKey={(r: any) => `${r.itemId}_${r.__divisionId || ''}`}
                        loading={loading}
                        scroll={{ x: 'max-content' }}
                        pagination={printMode ? false : { pageSize: 10 }}
                      />
                    </Card>
                  </Col>
                </Row>
              </div>
            ),
          },
          {
            key: 'fgr_available',
            label: tabLabel(<GoldOutlined />, 'FGR Available'),
            children: (
              <FgrAvailablePanel
                rows={fgrRows}
                loading={loading}
                printMode={printMode}
                showDivision={divisionScopes.length > 1}
                search={fgrSearch}
                onSearchChange={setFgrSearch}
              />
            ),
          },
          {
            key: 'outstanding',
            label: tabLabel(<FileTextOutlined />, 'Statements'),
            children: (
              <div>
                <Row justify="space-between" align="middle" style={{ marginBottom: 16 }}>
                  <Col>
                    <Space>
                      <Segmented
                        className="sa-no-print"
                        value={outstandingOnly ? 'outstanding' : 'all'}
                        onChange={(val) => {
                          setOutstandingOnly(val === 'outstanding');
                          loadTabData('outstanding');
                        }}
                        options={[
                          { label: 'All Customers', value: 'all' },
                          { label: 'Outstanding Only', value: 'outstanding' },
                        ]}
                      />
                    </Space>
                  </Col>
                </Row>

                <Table
                  expandable={SA_TABLE_EXPANDABLE}
                  dataSource={outstandingReport}
                  columns={outstandingColumns}
                  rowKey={(r: any) => `${r.customerId}_${r.__divisionId || ''}`}
                  loading={loading}
                  scroll={{ x: 'max-content' }}
                  pagination={printMode ? false : { pageSize: 15 }}
                />
              </div>
            ),
          },
        ]}
      />

      {/* Customer Statement Drawer */}
      <Drawer
        title={
          <Space>
            <FileTextOutlined style={{ color: '#1890ff' }} />
            <span>Customer Statement: {selectedCustomer?.customerName}</span>
            <Tag style={{ margin: 0 }}>
              {selectedCustomer?.__divisionName ||
                (isAllDivisions ? 'All Divisions' : activeDivision ? divisionLabel(activeDivision) : '')}
            </Tag>
          </Space>
        }
        width="min(750px, 100vw)"
        open={statementDrawerVisible}
        onClose={() => setStatementDrawerVisible(false)}
        extra={
          <Button icon={<PrinterOutlined />} onClick={printCustomerStatement} disabled={statementLoading}>
            Print Statement
          </Button>
        }
      >
        {selectedCustomer && (
          <div>
            <Descriptions bordered size="small" column={2} style={{ marginBottom: 20 }}>
              <Descriptions.Item label="Customer Code">
                <Tag color="blue">{selectedCustomer.customerCode}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="Status">
                <Tag color="green">{selectedCustomer.customerStatus || 'ACTIVE'}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="Payment Terms">
                {selectedCustomer.paymentTerms || 'Net 30 Days'}
              </Descriptions.Item>
              <Descriptions.Item label="Outstanding Balance">
                <span style={{ fontWeight: 700, color: '#ff4d4f' }}>
                  PKR {formatDecimal(selectedCustomer.outstanding || selectedCustomer.outstandingAmount || 0, 2)}
                </span>
              </Descriptions.Item>
            </Descriptions>

            <Title level={5}>Chronological Ledger Entries</Title>
            <Table
              expandable={SA_TABLE_EXPANDABLE}
              size="small"
              loading={statementLoading}
              dataSource={statementEntries}
              rowKey={(r, idx) => r.id || String(idx)}
              pagination={false}
              columns={[
                {
                  title: 'Date',
                  dataIndex: 'transactionDate',
                  key: 'transactionDate',
                  render: (d) => dayjs(d).format('YYYY-MM-DD'),
                },
                {
                  title: 'Doc Number',
                  dataIndex: 'documentNumber',
                  key: 'documentNumber',
                  render: (num) => <strong>{num}</strong>,
                },
                {
                  title: 'Type',
                  dataIndex: 'documentType',
                  key: 'documentType',
                  render: (t) => {
                    let color = 'blue';
                    if (t === 'CREDIT_NOTE') color = 'purple';
                    else if (t === 'CUSTOMER_PAYMENT') color = 'green';
                    else if (t === 'OPENING_BALANCE') color = 'gold';
                    else if (t === 'SALES_RETURN') color = 'volcano';
                    return <Tag color={color}>{t}</Tag>;
                  },
                },
                {
                  title: 'Description',
                  key: 'description',
                  render: (_, r) => <span>{r.reference || r.description || '—'}</span>,
                },
                {
                  title: 'Debit',
                  dataIndex: 'debit',
                  key: 'debit',
                  align: 'right',
                  render: (val) => Number(val) > 0 ? formatDecimal(val, 2) : '—',
                },
                {
                  title: 'Credit',
                  dataIndex: 'credit',
                  key: 'credit',
                  align: 'right',
                  render: (val) => Number(val) > 0 ? <span style={{ color: '#52c41a' }}>{formatDecimal(val, 2)}</span> : '—',
                },
                {
                  title: 'Balance',
                  dataIndex: 'runningBalance',
                  key: 'runningBalance',
                  align: 'right',
                  render: (val) => <strong>{formatDecimal(val, 2)}</strong>,
                },
                {
                  title: 'Status',
                  dataIndex: 'status',
                  key: 'status',
                  render: (st) => <Tag color={st === 'POSTED' ? 'green' : 'default'}>{st || 'POSTED'}</Tag>,
                },
              ]}
            />
          </div>
        )}
      </Drawer>
    </div>
  );
};

export default SalesAnalyticsDashboard;
