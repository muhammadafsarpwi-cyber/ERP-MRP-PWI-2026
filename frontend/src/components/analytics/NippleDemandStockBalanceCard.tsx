import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Card,
  Grid,
  Space,
  Table,
  Tag,
  Button,
  Tooltip,
  Popover,
  Progress,
  Segmented,
  InputNumber,
  DatePicker,
  Switch,
  Drawer,
  Modal,
  Form,
  Input,
  Select,
  Dropdown,
  message,
  theme,
} from 'antd';
import {
  BuildOutlined,
  ReloadOutlined,
  PrinterOutlined,
  FilePdfOutlined,
  FileExcelOutlined,
  ShoppingCartOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  ClockCircleOutlined,
  CalendarOutlined,
  EditOutlined,
  PlusCircleOutlined,
  TableOutlined,
  AppstoreOutlined,
  WarningOutlined,
  DownOutlined,
  SlidersOutlined,
  InboxOutlined,
  DatabaseOutlined,
  GlobalOutlined,
  ContainerOutlined,
  FileTextOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import type { TagProps } from 'antd';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import apiService from '../../services/api';
import { useUserStore } from '../../store/userStore';
import { plannerImportNote } from '../../pages/procurement/plannerImportDraft';
import type { PlannerImportDraft, PlannerProcurementRouteState } from '../../pages/procurement/plannerImportDraft';
import {
  matchesTabRefresh,
  tabSessionCache,
  TAB_REFRESH_EVENT,
} from '../../services/tabSessionCache';
import { updateNipplePlanningConfig } from '../../services/nippleAlertsService';
import { formatDecimal, formatNumberInputWithCommas, roundToTwoDecimals } from '../../utils/numberFormat';
import { packedAgainstOrders } from '../../utils/spokeNipplePosition';
import { usePermission } from '../../hooks/usePermission';
import { getCompanyName } from '../../utils/companyProfile';
import { buildWhatsAppShareUrl, renderWhatsAppTemplate } from '../../utils/whatsappTemplateRenderer';
import { makePeLinerDemandRow } from './peLinerDemandRows';
import type { PeLinerDemandItem } from './peLinerDemandRows';
import {
  exportNippleMrpExcel,
  exportNippleMrpPdf,
  printNippleMrpReport,
} from '../../utils/nippleMrpExport';

export interface NippleDemandStockBalanceCardProps {
  /** Pre-computed rows (used by SalesAnalyticsDashboard). When omitted, fetches live from /sales/analytics/dashboard. */
  dataSource?: any[];
  /** Optional external loading flag when dataSource is provided. */
  loading?: boolean;
  /** Optional top margin override. */
  marginTop?: number;
  /**
   * 'sales' keeps the compact 6-column Sales Intelligence layout.
   * 'inventory' enables PDF/Excel/Print View actions, Linked Purchase Orders (POs),
   * Import Requirement / Unordered Balance tracking, and the Time-Phased Shipment Plan Matrix.
   */
  mode?: 'sales' | 'inventory';
  planner?: 'nipple' | 'pe-liner';
}

interface ShipmentRequisition {
  id: string;
  requisitionCode: string;
  title?: string;
  notes?: string;
  description?: string;
  status: string;
}

function PlannerTag({ color, style, ...props }: TagProps) {
  const { token } = theme.useToken();
  const tones: Record<string, [string, string, string]> = {
    success: [token.colorSuccessText, token.colorSuccessBg, token.colorSuccessBorder],
    warning: [token.colorWarningText, token.colorWarningBg, token.colorWarningBorder],
    error: [token.colorErrorText, token.colorErrorBg, token.colorErrorBorder],
    info: [token.colorInfoText, token.colorInfoBg, token.colorInfoBorder],
    primary: [token.colorPrimaryText, token.colorPrimaryBg, token.colorPrimaryBorder],
  };
  const key = color === 'red' || color === 'volcano' ? 'error' : color === 'green' ? 'success'
    : color === 'orange' || color === 'gold' ? 'warning' : color === 'blue' || color === 'cyan' || color === 'processing' ? 'info'
    : color === 'purple' || color === 'geekblue' ? 'primary' : color;
  const tone = key ? tones[key] : undefined;
  return <Tag {...props} style={tone ? { color: tone[0], background: tone[1], borderColor: tone[2], ...style } : style} />;
}

const IMPORT_STAGE_OPTIONS = [
  { value: 'ORDER_PLACED', label: 'Order Placed' },
  { value: 'UNDER_PRODUCTION', label: 'Under Production' },
  { value: 'READY_TO_SHIP', label: 'Ready to Ship' },
  { value: 'ON_VESSEL', label: 'On Vessel (Sailing)' },
  { value: 'AT_PORT', label: 'Arrived at Port' },
  { value: 'CUSTOMS_CLEARANCE', label: 'Customs Clearance' },
  { value: 'CLEARED', label: 'Cleared / In Transit to Factory' },
];

function toIsoDate(val: any, fallbackIso: string): string {
  if (!val) return fallbackIso;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

function daysBetweenDates(startIso: string, endIso: string): number {
  const d1 = new Date(`${startIso.slice(0, 10)}T00:00:00Z`).getTime();
  const d2 = new Date(`${endIso.slice(0, 10)}T00:00:00Z`).getTime();
  if (isNaN(d1) || isNaN(d2)) return 0;
  return Math.max(0, Math.round((d2 - d1) / (1000 * 60 * 60 * 24)));
}

/**
 * Shared Nipple Demand & Stock Balance calculation used by both
 * Sales Intelligence and Inventory Nipple Demand & Balance.
 */
export function computeNippleDemandRows(
  nippleAnalytics: any[],
  topItems: any[] = [],
  poByItemCode?: Record<string, any[]>,
): any[] {
  // Single source of truth: backend `nippleAnalytics` (canonical rules in
  // spoke-nipple-position.util). No client-side fallback with hard-coded stock —
  // an empty / failed response shows an empty table instead of invented numbers.
  const rawList: any[] = Array.isArray(nippleAnalytics) ? nippleAnalytics : [];

  return rawList
    .map((r: any) => {
      const normalizedSpokeSets = Array.isArray(r.linkedSpokeSets)
        ? r.linkedSpokeSets.map((s: any) => {
            const ordQty = Math.max(0, Number(s.orderedQuantity) || 0);
            const matchItem = (topItems || []).find((ti: any) =>
              (ti.itemName || '').includes(s.spokeName),
            );
            const dispatchedQty = Math.max(
              0,
              Math.round(
                (Number(s.dispatchedQuantity ?? matchItem?.dispatchedQuantity ?? matchItem?.deliveredQuantity) || 0) *
                  100,
              ) / 100,
            );
            const pendingOrderQty =
              s.pendingOrderQuantity !== undefined
                ? Math.max(0, Math.round(Number(s.pendingOrderQuantity) * 100) / 100)
                : Math.max(0, Math.round((ordQty - dispatchedQty) * 100) / 100);

            let rawPacked = s.packedQuantity;
            if (rawPacked === undefined) {
              rawPacked = matchItem?.withNippleFgrAvailable ?? matchItem?.finishedGoodsAvailable ?? 0;
            }
            const packedQty = Math.max(0, Math.round((Number(rawPacked) || 0) * 100) / 100);
            const withoutNippleQty = Math.max(
              0,
              Math.round(
                (Number(s.withoutNippleQuantity ?? matchItem?.withoutNippleFgrGrs) || 0) * 100,
              ) / 100,
            );
            // Shared rule: cartons of one spoke set only cover that spoke set's orders.
            const applied = packedAgainstOrders(pendingOrderQty, packedQty);
            const balanceToPackQty = applied.balanceToPackQty;

            return {
              ...s,
              orderedQuantity: ordQty,
              dispatchedQuantity: dispatchedQty,
              pendingOrderQuantity: pendingOrderQty,
              packedQuantity: packedQty,
              socPackedQuantity: Math.max(0, Number(s.socPackedQuantity) || 0),
              safetyStockQuantity: Math.max(0, Number(s.safetyStockQuantity) || 0),
              unassignedQuantity: Math.max(0, Number(s.unassignedQuantity) || 0),
              recordExcessQuantity: Math.max(0, Number(s.recordExcessQuantity) || 0),
              packedAppliedQuantity: applied.appliedQty,
              packedBeyondOrdersQuantity: applied.beyondOrdersQty,
              withoutNippleQuantity: withoutNippleQty,
              withoutNippleBatchCount: Math.max(0, Number(s.withoutNippleBatchCount) || 0),
              withoutNippleCartonCount: Math.max(0, Number(s.withoutNippleCartonCount) || 0),
              safetyStockBatchCount: Math.max(0, Number(s.safetyStockBatchCount) || 0),
              safetyStockCartonCount: Math.max(0, Number(s.safetyStockCartonCount) || 0),
              balanceToPackQuantity: balanceToPackQty,
              pendingQuantity: balanceToPackQty,
            };
          })
        : [];

      const sumSpoke = (k: string, fallback: unknown = 0) =>
        normalizedSpokeSets.length > 0
          ? Math.round(normalizedSpokeSets.reduce((sum: number, s: any) => sum + Number(s[k] || 0), 0) * 100) / 100
          : Math.max(0, Math.round((Number(fallback) || 0) * 100) / 100);
      const socPackedFgr = sumSpoke('socPackedQuantity', r.socPackedFgr);
      const safetyStockFullSetFgr = sumSpoke('safetyStockQuantity', r.safetyStockFullSetFgr);
      const unassignedFullSetFgr = sumSpoke('unassignedQuantity', r.unassignedFullSetFgr);
      const packingRecordExcessFgr = sumSpoke('recordExcessQuantity', r.packingRecordExcessFgr);
      const packedAppliedFgr = sumSpoke('packedAppliedQuantity', r.packedAppliedFgr);
      const packedBeyondOrdersFgr = sumSpoke('packedBeyondOrdersQuantity', r.packedBeyondOrdersFgr);
      const withoutNippleBatchCount = sumSpoke('withoutNippleBatchCount');
      const withoutNippleCartonCount = sumSpoke('withoutNippleCartonCount');
      const safetyStockBatchCount = sumSpoke('safetyStockBatchCount');
      const safetyStockCartonCount = sumSpoke('safetyStockCartonCount');

      const grossDemand =
        normalizedSpokeSets.length > 0
          ? Math.round(
              normalizedSpokeSets.reduce((sum: number, s: any) => sum + Number(s.orderedQuantity || 0), 0) *
                100,
            ) / 100
          : Math.max(0, Number(r.totalDemand ?? 0));

      const totalDispatched =
        normalizedSpokeSets.length > 0
          ? Math.max(
              0,
              Math.round(
                normalizedSpokeSets.reduce(
                  (sum: number, s: any) => sum + Number(s.dispatchedQuantity || 0),
                  0,
                ) * 100,
              ) / 100,
            )
          : Math.max(0, Math.round(Number(r.totalDispatched ?? 0) * 100) / 100);

      const netPendingOrder =
        normalizedSpokeSets.length > 0
          ? Math.max(
              0,
              Math.round(
                normalizedSpokeSets.reduce(
                  (sum: number, s: any) => sum + Number(s.pendingOrderQuantity || 0),
                  0,
                ) * 100,
              ) / 100,
            )
          : Math.max(0, Math.round((grossDemand - totalDispatched) * 100) / 100);

      const packed =
        normalizedSpokeSets.length > 0
          ? Math.max(
              0,
              Math.round(
                normalizedSpokeSets.reduce((sum: number, s: any) => sum + Number(s.packedQuantity || 0), 0) *
                  100,
              ) / 100,
            )
          : Math.max(
              0,
              Math.round(
                Number(r.packedWithNipplesFgr ?? r.packedInCartonsFgr ?? r.totalPackedInSpokes ?? 0) * 100,
              ) / 100,
            );

      const withoutNippleCartonsFgr =
        normalizedSpokeSets.length > 0
          ? Math.max(
              0,
              Math.round(
                normalizedSpokeSets.reduce(
                  (sum: number, s: any) => sum + Number(s.withoutNippleQuantity || 0),
                  0,
                ) * 100,
              ) / 100,
            )
          : Math.max(0, Math.round(Number(r.withoutNippleCartonsFgr ?? 0) * 100) / 100);

      // Balance to Pack = Pending Order - Packed applied to orders (per spoke set, summed).
      const remainingToPack =
        normalizedSpokeSets.length > 0
          ? sumSpoke('balanceToPackQuantity')
          : Math.max(0, Math.round((netPendingOrder - Math.min(netPendingOrder, packed)) * 100) / 100);

      const netPending = remainingToPack;

      const fgStock = Math.max(
        0,
        Math.round(Number(r.currentUnpackedNippleStock ?? r.currentFgStock ?? r.fgStock ?? 0) * 100) / 100,
      );

      // Total Combined Stock = [Packed with Nipple (FGR)] + [Current Unpacked Nipple Stock (SPI-NP-006)]
      const totalAvailableStock = Math.round((packed + fgStock) * 100) / 100;

      // Exact Packable Balance & Net Shortage (compare Unpacked Nipple Stock directly against Remaining to Pack without double-adding Packed FGR)
      const packableFromStockGrs = Math.min(fgStock, remainingToPack);
      const finalBalanceShortage = Math.round((remainingToPack - fgStock) * 100) / 100;
      const netDeficitRequired = Math.max(0, finalBalanceShortage);
      const stockSurplus = Math.max(0, Math.round((fgStock - remainingToPack) * 100) / 100);

      // Step 3 (Advanced 3-Month Sales Forecasting & Safety Stock Buffer)
      const rolling3MonthVolume = Number(r.rolling3MonthVolume ?? Math.max(grossDemand, fgStock));
      const monthlyAvgConsumption = Number(r.monthlyAvgConsumption ?? Math.round((rolling3MonthVolume / 3) * 100) / 100);
      const trendMinMonthly = Number(r.trendMinMonthly ?? Math.round(monthlyAvgConsumption * 0.85));
      const trendMaxMonthly = Number(r.trendMaxMonthly ?? Math.round(monthlyAvgConsumption * 1.15));
      const threeMonthForecast = Math.round(Math.max(rolling3MonthVolume * 1.1, remainingToPack + monthlyAvgConsumption));
      const safetyStockBuffer = Math.round(
        Math.max(monthlyAvgConsumption * 0.75, threeMonthForecast * 0.25, rolling3MonthVolume > 0 ? 500 : 0),
      );
      const recommendedOrderQty = Math.round(netDeficitRequired + safetyStockBuffer);

      // Step 4 (Linked Purchase Orders & Import Requirement Balance — only active/open POs with pendingQuantity > 0)
      const codeKey = String(r.itemCode || '').trim().toUpperCase();
      const externalPos = poByItemCode && poByItemCode[codeKey] ? poByItemCode[codeKey] : null;
      const rawLinkedPos: any[] =
        externalPos !== null
          ? externalPos
          : Array.isArray(r.linkedPurchaseOrders)
          ? r.linkedPurchaseOrders
          : [];

      const CLOSED_PO_STATUSES = ['FULLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED', 'VOID'];
      const linkedPurchaseOrders: any[] = rawLinkedPos.filter((p: any) => {
        const st = String(p.status || 'DRAFT').toUpperCase();
        if (CLOSED_PO_STATUSES.includes(st)) return false;
        const ord = Number(p.orderedQuantity || 0);
        const rcv = Number(p.receivedQuantity || 0);
        const openQty = p.pendingQuantity !== undefined ? Number(p.pendingQuantity) : Math.max(0, ord - rcv);
        return openQty > 0;
      });

      const totalPoOrdered = Math.round(
        linkedPurchaseOrders.reduce((s: number, p: any) => s + Number(p.orderedQuantity || 0), 0) * 100,
      ) / 100;
      const totalPoReceived = Math.round(
        linkedPurchaseOrders.reduce((s: number, p: any) => s + Number(p.receivedQuantity || 0), 0) * 100,
      ) / 100;
      const openPoPendingQty = Math.round(
        linkedPurchaseOrders.reduce((s: number, p: any) => s + Number(p.pendingQuantity || 0), 0) * 100,
      ) / 100;

      // Net remaining import requirement after deducting open/in-transit POs
      const remainingImportRequirement = Math.max(0, Math.round((netDeficitRequired - openPoPendingQty) * 100) / 100);
      const remainingTargetImportReq = Math.max(0, Math.round((recommendedOrderQty - openPoPendingQty) * 100) / 100);
      const poSurplusAfterDeficit = Math.max(0, Math.round((openPoPendingQty - netDeficitRequired) * 100) / 100);

      let importStatus: 'STOCK_SUFFICIENT' | 'PO_COVERED' | 'PARTIAL_PO_PLACED' | 'IMPORT_REQUIRED_NO_PO' =
        'STOCK_SUFFICIENT';
      if (netDeficitRequired <= 0) {
        importStatus = 'STOCK_SUFFICIENT';
      } else if (openPoPendingQty >= netDeficitRequired) {
        importStatus = 'PO_COVERED';
      } else if (openPoPendingQty > 0) {
        importStatus = 'PARTIAL_PO_PLACED';
      } else {
        importStatus = 'IMPORT_REQUIRED_NO_PO';
      }

      return {
        ...r,
        linkedSpokeSets: normalizedSpokeSets,
        totalDemand: grossDemand,
        totalOrderDemand: grossDemand,
        totalDispatched,
        netPendingOrder,
        totalPackedInSpokes: packed,
        packedWithNipplesFgr: packed,
        packedInCartonsFgr: packed,
        socPackedFgr,
        safetyStockFullSetFgr,
        unassignedFullSetFgr,
        packingRecordExcessFgr,
        packedAppliedFgr,
        packedBeyondOrdersFgr,
        withoutNippleCartonsFgr,
        withoutNippleBatchCount,
        withoutNippleCartonCount,
        safetyStockBatchCount,
        safetyStockCartonCount,
        remainingToPack,
        netPendingDemand: remainingToPack,
        fgStock,
        currentFgStock: fgStock,
        currentUnpackedNippleStock: fgStock,
        packableFromStockGrs,
        totalAvailableStock,
        balance: finalBalanceShortage,
        finalBalanceShortage,
        netDeficitRequired,
        stockSurplus,
        rolling3MonthVolume,
        monthlyAvgConsumption,
        trendMinMonthly,
        trendMaxMonthly,
        threeMonthForecast,
        safetyStockBuffer,
        recommendedOrderQty,
        linkedPurchaseOrders,
        totalPoOrdered,
        totalPoReceived,
        openPoPendingQty,
        remainingImportRequirement,
        remainingTargetImportReq,
        poSurplusAfterDeficit,
        importStatus,
        status: finalBalanceShortage > 0 ? 'SHORTAGE' : finalBalanceShortage === 0 && remainingToPack > 0 ? 'EXACT' : 'SUFFICIENT',
      };
    })
    .filter((r: any) => r.totalDemand > 0 || r.fgStock > 0)
    .sort((a: any, b: any) => String(a.itemCode || '').localeCompare(String(b.itemCode || '')));
}

/** Tab-session cache keys (memory + sessionStorage) so revisits and filter switches render instantly. */
const NIPPLE_BASE_CACHE_KEY = 'nipple-demand:base:v2';
const nipplePlanCacheKey = (safetyMonths: number, horizonIso: string, includeFgrStock: boolean) =>
  `nipple-demand:plan:v2:${safetyMonths}:${horizonIso}:${includeFgrStock ? 1 : 0}`;

const PE_LINER_ORDER: Record<string, number> = {
  'CCD-221002': 1, // 5mm (CCD-FGR-001)
  'CCD-212003': 2, // 6mm (CCD-FGR-002)
  'CCD-221004': 3, // 7mm (CCD-FGR-003)
  'CCD-221013': 4, // 8mm (CCD-FGR-004)
  'CCD-221014': 5, // 9mm (CCD-FGR-005)
};

function extractPeLinerSizeMm(row: any): number {
  const text = `${row?.itemName || ''} ${row?.itemCode || ''}`;
  const match = text.match(/(\d+(?:\.\d+)?)\s*mm\b/i);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

function comparePeLinerRows(a: any, b: any): number {
  const codeA = String(a?.itemCode || '').trim().toUpperCase();
  const codeB = String(b?.itemCode || '').trim().toUpperCase();
  const rankA = PE_LINER_ORDER[codeA] ?? Number.POSITIVE_INFINITY;
  const rankB = PE_LINER_ORDER[codeB] ?? Number.POSITIVE_INFINITY;
  if (rankA !== rankB) return rankA - rankB;

  const sizeA = extractPeLinerSizeMm(a);
  const sizeB = extractPeLinerSizeMm(b);
  if (sizeA !== sizeB) return sizeA - sizeB;

  return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' });
}

interface NippleBaseSnapshot {
  nippleAnalytics: any[];
  topItems: any[];
}

export const NippleDemandStockBalanceCard: React.FC<NippleDemandStockBalanceCardProps> = ({
  dataSource,
  loading: externalLoading = false,
  marginTop = 16,
  mode,
  planner = 'nipple',
}) => {
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const { can, canInDivision, isAdmin } = usePermission();
  const isPe = planner === 'pe-liner';
  const material = isPe ? 'PE Liner' : 'Nipple';
  const unit = isPe ? 'M' : 'GRS';
  const digits = isPe ? 2 : 0;
  const remarksKey = isPe ? 'pwi_pe_liner_report_remarks' : 'pwi_nipple_report_remarks';
  const baseCacheKey = isPe ? 'pe-liner-demand:base:v2' : NIPPLE_BASE_CACHE_KEY;
  const canEditItem = (row: any) => !isPe || isAdmin || canInDivision('item.update', row.divisionId);
  const canCreatePo = isAdmin || can('procurement.order.create');
  const canCreatePr = isAdmin || can('procurement.requisition.create');
  const canViewPr = isAdmin || can('procurement.requisition.view');
  const formatPrimaryQuantity = (quantity: number) =>
    `${formatDecimal(quantity, isPe && Math.abs(quantity % 1) >= 0.005 ? 2 : 0)} ${unit}`;
  const formatSecondaryKg = (quantity: number, row?: { gramsPerMeter?: number | null }) =>
    isPe && row?.gramsPerMeter ? `${formatDecimal((quantity * row.gramsPerMeter) / 1000, 2)} KG` : null;
  const formatQuantity = (quantity: number, row?: { gramsPerMeter?: number | null }) => {
    const primary = formatPrimaryQuantity(quantity);
    const secondary = formatSecondaryKg(quantity, row);
    return secondary ? `${primary} / ${secondary}` : primary;
  };
  const renderStackedQuantity = (
    quantity: number,
    row?: { gramsPerMeter?: number | null },
    options?: {
      color?: string;
      fontSize?: number;
      prefix?: string;
      suffix?: string;
      align?: 'left' | 'center' | 'right';
      secondaryColor?: string;
      secondaryLabel?: string;
    },
  ) => {
    const primary = `${options?.prefix ?? ''}${formatPrimaryQuantity(quantity)}${options?.suffix ?? ''}`;
    const secondary = options?.secondaryLabel ?? formatSecondaryKg(quantity, row);
    const alignItems =
      options?.align === 'left' ? 'flex-start' : options?.align === 'center' ? 'center' : 'flex-end';
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems,
          lineHeight: 1.25,
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        <span
          style={{
            fontWeight: 800,
            fontSize: options?.fontSize ?? 13.5,
            color: options?.color ?? token.colorText,
            whiteSpace: 'nowrap',
          }}
        >
          {primary}
        </span>
        {secondary && (
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: options?.secondaryColor ?? token.colorTextSecondary,
              whiteSpace: 'nowrap',
              marginTop: 1,
            }}
          >
            {secondary}
          </span>
        )}
      </div>
    );
  };
  const screens = Grid.useBreakpoint();
  const isControlled = dataSource !== undefined;
  const resolvedMode: 'sales' | 'inventory' = mode || (isControlled ? 'sales' : 'inventory');
  const isInventoryMode = resolvedMode === 'inventory';

  // View Mode: 'summary' (Demand & Stock Summary) vs 'matrix' (Time-Phased Shipment Plan Excel Matrix)
  const [viewMode, setViewMode] = useState<'summary' | 'matrix'>('summary');
  const [safetyMonths, setSafetyMonths] = useState<number>(isPe ? 5 : 4);
  const [targetArrivalMonth, setTargetArrivalMonth] = useState<dayjs.Dayjs>(() => dayjs().add(4, 'month'));
  const [includeFgrStock, setIncludeFgrStock] = useState<boolean>(false);

  const cachedBase = useMemo(
    () => (isControlled ? undefined : tabSessionCache.get<NippleBaseSnapshot>(baseCacheKey)),
    [baseCacheKey, isControlled],
  );
  const [baseLoading, setBaseLoading] = useState(false);
  const [planLoading, setPlanLoading] = useState(false);
  const internalLoading = baseLoading || planLoading;
  const [nippleAnalytics, setNippleAnalytics] = useState<any[]>(() => cachedBase?.nippleAnalytics || []);
  const [topItems, setTopItems] = useState<any[]>(() => cachedBase?.topItems || []);
  const [serverShipmentPlan, setServerShipmentPlan] = useState<any | null>(null);
  const [loadError, setLoadError] = useState('');
  const [whatsAppPreview, setWhatsAppPreview] = useState('');

  // Manage Import Shipments Drawer state
  const [shipmentDrawerOpen, setShipmentDrawerOpen] = useState(false);
  const [editingMilestone, setEditingMilestone] = useState<any | null>(null);
  const [savingShipmentUpdate, setSavingShipmentUpdate] = useState(false);
  const [shipmentForm] = Form.useForm();
  const [importRequisitions, setImportRequisitions] = useState<ShipmentRequisition[]>([]);
  const [importRequisitionsLoading, setImportRequisitionsLoading] = useState(false);
  const [importRequisitionsError, setImportRequisitionsError] = useState(false);
  const [preparingDraft, setPreparingDraft] = useState(false);
  const draftRequestPending = useRef(false);

  // Report Remarks (English / Urdu) for PDF, Excel & Print exports
  const [reportRemarks, setReportRemarks] = useState<string>(() => {
    try {
      return localStorage.getItem(remarksKey) || '';
    } catch {
      return '';
    }
  });
  const [remarksPopoverOpen, setRemarksPopoverOpen] = useState(false);

  // Hybrid 4-Month Advance Lead-Time Planning Modal state
  const [planningDrawerOpen, setPlanningDrawerOpen] = useState(false);
  const [savingPlanningId, setSavingPlanningId] = useState<string | null>(null);
  const [savingAllPlanning, setSavingAllPlanning] = useState(false);
  const [planningEdits, setPlanningEdits] = useState<
    Record<
      string,
      {
        manualMonthlyUsageGrs: number | null;
        importLeadTimeMonths: number;
        safetyBufferMonths: number;
        gramsPerMeter?: number | null;
      }
    >
  >({});

  const horizonIso = useMemo(
    () => targetArrivalMonth.endOf('month').format('YYYY-MM-DD'),
    [targetArrivalMonth],
  );

  // Latest-request guards so a slow, superseded response never overwrites newer data.
  const baseReqSeq = useRef(0);
  const planReqSeq = useRef(0);

  /**
   * Demand & stock rows (nippleAnalytics) — independent of the planning filters, so they
   * are fetched once per visit. Stale-while-revalidate: a cached snapshot renders at once
   * and the spinner only shows when there is nothing to show yet.
   * Linked POs come with each nipple row from the backend (no extra /procurement/orders call).
   */
  const fetchBase = useCallback(async (force = false) => {
    const seq = ++baseReqSeq.current;
    const hasCached = tabSessionCache.has(baseCacheKey);
    if (!hasCached || force) setBaseLoading(true);
    try {
      setLoadError('');
      if (isPe) {
        const response = await apiService.get<{ data: PeLinerDemandItem[] }>('/inventory/import-demand/pe-liner', undefined,
          { forceRefresh: true });
        if (seq !== baseReqSeq.current) return;
        setNippleAnalytics(response.data);
        tabSessionCache.set(baseCacheKey, { nippleAnalytics: response.data, topItems: [] });
        return;
      }
      const salesRes = await apiService
        .get<any>('/sales/analytics/dashboard', { period: 'all' }, force ? { forceRefresh: true } : undefined)
        .catch(() => null);
      if (seq !== baseReqSeq.current) return;
      const d = salesRes?.data;
      if (d) {
        const snapshot: NippleBaseSnapshot = {
          nippleAnalytics: d.nippleAnalytics || d.itemSection?.nippleAnalytics || [],
          topItems: d.itemSection?.topSellingFinishedGoods || [],
        };
        setNippleAnalytics(snapshot.nippleAnalytics);
        setTopItems(snapshot.topItems);
        tabSessionCache.set(baseCacheKey, snapshot);
      }
    } catch {
      if (seq === baseReqSeq.current) setLoadError('Live PE Liner demand could not be loaded. Refresh to try again.');
    } finally {
      if (seq === baseReqSeq.current) setBaseLoading(false);
    }
  }, [baseCacheKey, isPe]);

  /** Time-phased shipment plan — the only data that depends on the planning filters. */
  const fetchPlan = useCallback(
    async (force = false) => {
      if (isPe) return;
      const seq = ++planReqSeq.current;
      const key = nipplePlanCacheKey(safetyMonths, horizonIso, includeFgrStock);
      const cached = force ? undefined : tabSessionCache.get<any>(key);
      if (cached) setServerShipmentPlan(cached); // 0 ms filter switch for combinations already seen
      if (!cached) setPlanLoading(true);
      try {
        const planRes = await apiService
          .get<any>(
            '/sales/analytics/nipple-shipment-plan',
            {
              safetyMonths,
              horizonDate: horizonIso,
              includeFgrStock: includeFgrStock ? 'true' : 'false',
            },
            force ? { forceRefresh: true } : undefined,
          )
          .catch(() => null);
        if (seq !== planReqSeq.current) return;
        if (planRes?.data) {
          setServerShipmentPlan(planRes.data);
          tabSessionCache.set(key, planRes.data);
        }
      } finally {
        if (seq === planReqSeq.current) setPlanLoading(false);
      }
    },
    [safetyMonths, horizonIso, includeFgrStock, isPe],
  );

  /** Full reload after a save / on Reload: bypasses browser and server caches. */
  const fetchLive = useCallback(async () => {
    await Promise.all([fetchBase(true), fetchPlan(true)]);
  }, [fetchBase, fetchPlan]);

  useEffect(() => {
    if (!isControlled) fetchBase(false);
  }, [isControlled, fetchBase]);

  useEffect(() => {
    if (!isControlled) fetchPlan(false);
  }, [isControlled, fetchPlan]);

  // Workspace "refresh tab" and upstream data changes (packing, deliveries, POs) force a reload.
  const fetchLiveRef = useRef(fetchLive);
  fetchLiveRef.current = fetchLive;
  useEffect(() => {
    if (isControlled) return undefined;
    const onTabRefresh = (e: Event) => {
      if (
        matchesTabRefresh(e, '/inventory/nipple-demand') ||
        matchesTabRefresh(e, '/inventory/pe-liner-demand') ||
        matchesTabRefresh(e, '/sales/orders') ||
        matchesTabRefresh(e, '/sales/analytics') ||
        matchesTabRefresh(e, '/sales/deliveries') ||
        matchesTabRefresh(e, '/production/entries') ||
        matchesTabRefresh(e, '/procurement/orders')
      ) {
        fetchLiveRef.current();
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, onTabRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, onTabRefresh);
  }, [isControlled]);

  const computedInternal = useMemo(
    () => (isControlled ? [] : isPe ? nippleAnalytics.map(makePeLinerDemandRow) : computeNippleDemandRows(nippleAnalytics, topItems)),
    [isControlled, isPe, nippleAnalytics, topItems],
  );

  const rows = useMemo(() => {
    const base = isControlled ? dataSource || [] : computedInternal;
    return [...base]
      .map((r: any) => {
        const editKey = String(r.itemId || r.itemCode || '');
        const edit = planningEdits[editKey];
        const autoMonthly = Number(r.monthlyAvgConsumption || Number(r.rolling3MonthVolume || 0) / 3 || 0);
        const savedMonthlyForecast = r.manualMonthlyUsageGrs == null
          ? null
          : roundToTwoDecimals(Number(r.manualMonthlyUsageGrs));
        const manualMonthlyUsageGrs = edit ? edit.manualMonthlyUsageGrs : savedMonthlyForecast;
        const importLeadTimeMonths = edit
          ? edit.importLeadTimeMonths
          : Number(r.importLeadTimeMonths ?? 4);
        const safetyBufferMonths = edit
          ? edit.safetyBufferMonths
          : Number(r.safetyBufferMonths ?? 1);

        const effectiveMonthlyUsage =
          manualMonthlyUsageGrs !== null && (isPe || manualMonthlyUsageGrs > 0)
            ? roundToTwoDecimals(manualMonthlyUsageGrs)
            : roundToTwoDecimals(autoMonthly);
        const usageSource: 'MANUAL' | 'AUTO' =
          manualMonthlyUsageGrs !== null && (isPe || manualMonthlyUsageGrs > 0) ? 'MANUAL' : 'AUTO';

        const unpackedStock = Number(r.currentUnpackedNippleStock ?? r.currentFgStock ?? r.fgStock ?? 0);
        const leadDate = isPe ? dayjs(r.asOf).add(Math.floor(importLeadTimeMonths), 'month')
          .add(Math.round((importLeadTimeMonths % 1) * 30), 'day').format('YYYY-MM-DD') : undefined;
        const openPo = isPe ? r.linkedPurchaseOrders.reduce((sum: number, po: any) =>
          sum + (po.planningEligible && po.etaDate <= leadDate! ? po.pendingQuantity : 0), 0) : Number(r.openPoPendingQty || 0);
        const remToPack = Number(r.remainingToPack ?? r.netPendingDemand ?? 0);
        const demandNeedingRaw = isPe
          ? Number(r.netRawLinerRequired ?? remToPack)
          : remToPack;
        const totalPipelineSupply = Math.round((unpackedStock + openPo) * 100) / 100;
        const netAvailableAfterPendingOrders = Math.round((totalPipelineSupply - demandNeedingRaw) * 100) / 100;
        const coverageMonths =
          effectiveMonthlyUsage > 0
            ? Number((netAvailableAfterPendingOrders / effectiveMonthlyUsage).toFixed(1))
            : 999;
        const projectedStockoutDate =
          effectiveMonthlyUsage > 0 && coverageMonths < 999
            ? dayjs().add(Math.max(0, Math.round(coverageMonths * 30)), 'day').format('YYYY-MM-DD')
            : null;
        const targetCoverageMonths = Math.round((importLeadTimeMonths + safetyBufferMonths) * 100) / 100;
        const targetStockNeeded = Math.round(effectiveMonthlyUsage * targetCoverageMonths);
        const orderTodayQty = Math.max(0, Math.round(targetStockNeeded - netAvailableAfterPendingOrders));
        const reorderAlertStatus: 'ORDER_TODAY' | 'COVERED' =
          coverageMonths < importLeadTimeMonths || orderTodayQty > 0 ? 'ORDER_TODAY' : 'COVERED';

        return {
          ...r,
          manualMonthlyUsageGrs,
          importLeadTimeMonths,
          safetyBufferMonths,
          effectiveMonthlyUsage,
          usageSource,
          totalPipelineSupply,
          netAvailableAfterPendingOrders,
          coverageMonths,
          projectedStockoutDate,
          targetCoverageMonths,
          targetStockNeeded,
          orderTodayQty,
          reorderAlertStatus,
          savedMonthlyForecast,
          gramsPerMeterEdit: edit?.gramsPerMeter !== undefined ? edit.gramsPerMeter : r.gramsPerMeter,
          ...(isPe && {
            threeMonthForecast: effectiveMonthlyUsage * importLeadTimeMonths,
            safetyStockBuffer: effectiveMonthlyUsage * safetyBufferMonths,
            recommendedOrderQty: targetStockNeeded,
            remainingImportRequirement: Math.max(0, r.netDeficitRequired - openPo),
          }),
        };
      })
      .sort((a: any, b: any) =>
        isPe
          ? comparePeLinerRows(a, b)
          : String(a.itemCode || '').localeCompare(String(b.itemCode || '')),
      );
  }, [isControlled, dataSource, computedInternal, planningEdits, isPe]);

  const isLoading = isControlled ? externalLoading : internalLoading;

  // Compute Time-Phased Shipment Plan dynamically (reactive to safetyMonths, targetArrivalMonth, includeFgrStock, and live POs)
  const timePhasedPlan = useMemo(() => {
    const todayIso = (isPe && rows[0]?.asOf) || new Date().toISOString().slice(0, 10);
    const shipmentMap = new Map<
      string,
      {
        poId: string;
        poNumber: string;
        fileNumber: string;
        lcTtNumber: string | null;
        vendorName: string;
        etaDate: string;
        importStage: string;
        status: string;
        purchaseOrigin: string;
        totalShipmentQtyGrs: number;
        itemQuantities: Record<string, number>;
      }
    >();

    // Merge open shipments from rows (which already merge /procurement/orders and /sales/analytics/dashboard)
    for (const r of rows) {
      const code = String(r.itemCode || '').trim().toUpperCase();
      const pos: any[] = Array.isArray(r.linkedPurchaseOrders) ? r.linkedPurchaseOrders : [];
      for (const po of pos) {
        const pendingGrs = Number(po.pendingQuantity || 0);
        if (pendingGrs <= 0 && !isPe) continue;
        const poKey = String(po.poId || po.poCode);
        const etaIso = isPe ? (po.etaDate || '') : toIsoDate(po.etaDate || po.expectedDeliveryDate || po.orderDate, todayIso);
        let entry = shipmentMap.get(poKey);
        if (!entry) {
          entry = {
            poId: po.poId,
            poNumber: po.poCode,
            fileNumber: po.lcTtNumber || po.fileNumber || po.poCode,
            lcTtNumber: po.lcTtNumber || null,
            vendorName: po.supplierName || 'Overseas Supplier',
            etaDate: etaIso,
            importStage: po.importStage || 'READY_TO_SHIP',
            status: po.status || 'DRAFT',
            purchaseOrigin: po.purchaseOrigin || 'IMPORT',
            totalShipmentQtyGrs: 0,
            itemQuantities: {},
          };
          shipmentMap.set(poKey, entry);
        }
        entry.itemQuantities[code] = Math.round(((entry.itemQuantities[code] || 0) + pendingGrs) * 100) / 100;
        entry.totalShipmentQtyGrs = Math.round((entry.totalShipmentQtyGrs + pendingGrs) * 100) / 100;
      }
    }

    // Fallback to serverShipmentPlan milestones if shipmentMap is empty
    const allShipments =
      shipmentMap.size > 0
        ? Array.from(shipmentMap.values()).sort((a, b) => {
            const cmp = a.etaDate.localeCompare(b.etaDate);
            return cmp !== 0 ? cmp : a.poNumber.localeCompare(b.poNumber);
          })
        : Array.isArray(serverShipmentPlan?.shipmentMilestones)
        ? serverShipmentPlan.shipmentMilestones
        : [];
    const shipmentMilestones = isPe ? allShipments.filter((m: any) => m.etaDate >= todayIso && m.etaDate <= horizonIso) : allShipments;

    const matrixRows = rows.map((r: any, idx: number) => {
      const code = String(r.itemCode || '').trim().toUpperCase();
      const last3MonthSales = Math.round(Number(r.rolling3MonthVolume ?? r.totalDemand ?? 0) * 100) / 100;
      const monthlyAverage = isPe ? Number(r.effectiveMonthlyUsage || 0) : Math.round((last3MonthSales / 3) * 100) / 100;
      const dailyConsumptionRate = Math.round((monthlyAverage / 30) * 10000) / 10000;
      const forecastSafetyStock = isPe ? monthlyAverage * (safetyMonths === 5 ? r.importLeadTimeMonths + r.safetyBufferMonths : safetyMonths)
        : Math.round(monthlyAverage * safetyMonths);

      const unpackedFgStock = Math.round(Number(r.currentFgStock ?? r.fgStock ?? 0) * 100) / 100;
      const packedInCartonsFgr = Math.round(Number(r.packedInCartonsFgr ?? r.totalPackedInSpokes ?? 0) * 100) / 100;
      const totalAvailableStock = Math.round((unpackedFgStock + packedInCartonsFgr) * 100) / 100;
      const finishedApplied = isPe ? Number(r.packedAppliedFgr || 0) : packedInCartonsFgr;
      const stockInHand = includeFgrStock
        ? isPe ? unpackedFgStock + finishedApplied : totalAvailableStock
        : unpackedFgStock;

      const peDemand = isPe
        ? Math.max(0, Number(includeFgrStock ? r.netPendingOrder : r.remainingToPack) - Number(r.spiralWipCovered || 0))
        : 0;
      let runningStock = isPe ? stockInHand - peDemand : stockInHand;
      let prevDate = todayIso;
      let hasStockoutAlert = false;

      const milestoneProjections: Record<string, any> = {};
      const milestoneList = shipmentMilestones.map((ms: any, msIdx: number) => {
        const shipmentQtyGrs = Number(ms.itemQuantities?.[code] || 0);
        const daysElapsed =
          msIdx === 0
            ? daysBetweenDates(todayIso, ms.etaDate)
            : daysBetweenDates(prevDate, ms.etaDate);
        const materialConsumedTillEta = Math.round(daysElapsed * dailyConsumptionRate);
        const stockBeforeShipment = Math.round(runningStock - materialConsumedTillEta);
        const isStockoutBeforeArrival = stockBeforeShipment < 0;
        if (isStockoutBeforeArrival) hasStockoutAlert = true;

        const stockAfterShipment = Math.round(stockBeforeShipment + shipmentQtyGrs);

        const nextEta =
          msIdx + 1 < shipmentMilestones.length
            ? shipmentMilestones[msIdx + 1].etaDate
            : horizonIso;
        const daysTillNextEta = daysBetweenDates(ms.etaDate, nextEta);
        const materialConsumedTillNextEta = Math.round(daysTillNextEta * dailyConsumptionRate);

        runningStock = stockAfterShipment;
        prevDate = ms.etaDate;

        const proj = {
          poId: ms.poId,
          poNumber: ms.poNumber,
          fileNumber: ms.fileNumber,
          vendorName: ms.vendorName,
          etaDate: ms.etaDate,
          daysElapsed,
          materialConsumedTillEta,
          stockBeforeShipment,
          isStockoutBeforeArrival,
          shipmentQtyGrs,
          daysTillNextEta,
          materialConsumedTillNextEta,
          stockAfterShipment,
        };
        milestoneProjections[ms.poId || ms.poNumber] = proj;
        return proj;
      });

      const endingProjectedStock = isPe
        ? runningStock - daysBetweenDates(prevDate, horizonIso) * dailyConsumptionRate
        : Math.round(runningStock);
      const safeInMonths =
        monthlyAverage > 0 ? Number((endingProjectedStock / monthlyAverage).toFixed(2)) : 999;
      const recommendedOrderQty = Math.max(0, Math.round(forecastSafetyStock - endingProjectedStock));

      return {
        ...r,
        sNo: idx + 1,
        last3MonthSales,
        monthlyAverage,
        dailyConsumptionRate,
        forecastSafetyStock,
        unpackedFgStock,
        packedInCartonsFgr,
        stockInHand,
        milestoneProjections,
        milestoneList,
        endingProjectedStock,
        safeInMonths,
        matrixRecommendedOrderQty: recommendedOrderQty,
        hasStockoutAlert,
      };
    });

    return {
      asOfDate: todayIso,
      horizonDate: horizonIso,
      safetyMonths,
      shipmentMilestones,
      allShipments,
      manageableShipments: isPe ? allShipments.filter((m: any) => m.purchaseOrigin === 'IMPORT') : allShipments,
      matrixRows,
    };
  }, [rows, safetyMonths, horizonIso, includeFgrStock, serverShipmentPlan, isPe]);

  // Summary totals for Inventory header strip & print/export
  const totals = useMemo(() => {
    return timePhasedPlan.matrixRows.reduce(
      (acc: any, r: any) => {
        acc.totalDemand += Number(r.totalDemand || 0);
        acc.totalDispatched += Number(r.totalDispatched || 0);
        acc.netPendingOrder += Number(r.netPendingOrder || 0);
        acc.remainingToPack += Number(r.remainingToPack ?? r.netPendingDemand ?? 0);
        acc.netPendingDemand += Number(r.remainingToPack ?? r.netPendingDemand ?? 0);
        acc.packedFgr += Number(r.packedWithNipplesFgr ?? r.packedInCartonsFgr ?? r.totalPackedInSpokes ?? 0);
        acc.withoutNippleCartonsFgr += Number(r.withoutNippleCartonsFgr || 0);
        acc.socPackedFgr += Number(r.socPackedFgr || 0);
        acc.safetyStockFullSetFgr += Number(r.safetyStockFullSetFgr || 0);
        acc.unassignedFullSetFgr += Number(r.unassignedFullSetFgr || 0);
        acc.packingRecordExcessFgr += Number(r.packingRecordExcessFgr || 0);
        acc.packedAppliedFgr += Number(r.packedAppliedFgr || 0);
        acc.withoutNippleCartonCount += Number(r.withoutNippleCartonCount || 0);
        acc.currentFg += Number(r.currentUnpackedNippleStock ?? r.currentFgStock ?? r.fgStock ?? 0);
        acc.packableFromStockGrs += Number(r.packableFromStockGrs || 0);
        acc.spiralWipStock += Number(r.spiralWipStock || 0);
        acc.netRawLinerRequired += Number(r.netRawLinerRequired ?? r.remainingToPack ?? 0);
        acc.totalAvailableStock += Number(r.totalAvailableStock || 0);
        acc.netDeficitRequired += Number(r.netDeficitRequired || 0);
        acc.stockSurplus += Number(r.stockSurplus || 0);
        acc.recommendedOrderQty += Number(r.recommendedOrderQty || 0);
        acc.openPoPendingQty += Number(r.openPoPendingQty || 0);
        acc.totalPoOrdered += Number(r.totalPoOrdered || 0);
        acc.totalPoReceived += Number(r.totalPoReceived || 0);
        acc.remainingImportRequirement += Number(r.remainingImportRequirement || 0);
        acc.remainingTargetImportReq += Number(r.remainingTargetImportReq || 0);
        acc.last3MonthSales += Number(r.last3MonthSales || 0);
        acc.monthlyAverage += Number(r.monthlyAverage || 0);
        acc.forecastSafetyStock += Number(r.forecastSafetyStock || 0);
        acc.stockInHand += Number(r.stockInHand || 0);
        acc.endingProjectedStock += Number(r.endingProjectedStock || 0);
        acc.matrixRecommendedOrderQty += Number(r.matrixRecommendedOrderQty || 0);
        acc.orderTodayQty += Number(r.orderTodayQty || 0);
        acc.effectiveMonthlyUsage += Number(r.effectiveMonthlyUsage || 0);
        return acc;
      },
      {
        totalDemand: 0,
        totalDispatched: 0,
        netPendingOrder: 0,
        remainingToPack: 0,
        netPendingDemand: 0,
        packedFgr: 0,
        withoutNippleCartonsFgr: 0,
        socPackedFgr: 0,
        safetyStockFullSetFgr: 0,
        unassignedFullSetFgr: 0,
        packingRecordExcessFgr: 0,
        packedAppliedFgr: 0,
        withoutNippleCartonCount: 0,
        currentFg: 0,
        packableFromStockGrs: 0,
        spiralWipStock: 0,
        netRawLinerRequired: 0,
        totalAvailableStock: 0,
        netDeficitRequired: 0,
        stockSurplus: 0,
        recommendedOrderQty: 0,
        openPoPendingQty: 0,
        totalPoOrdered: 0,
        totalPoReceived: 0,
        remainingImportRequirement: 0,
        remainingTargetImportReq: 0,
        last3MonthSales: 0,
        monthlyAverage: 0,
        forecastSafetyStock: 0,
        stockInHand: 0,
        endingProjectedStock: 0,
        matrixRecommendedOrderQty: 0,
        orderTodayQty: 0,
        effectiveMonthlyUsage: 0,
      },
    );
  }, [timePhasedPlan]);

  // Open Manage Import Shipments Drawer
  const openEditShipmentDrawer = useCallback(
    (milestone?: any) => {
      if (!canCreatePo && !canViewPr) return;
      const target = milestone && timePhasedPlan.manageableShipments.includes(milestone)
        ? milestone : timePhasedPlan.manageableShipments[0] || null;
      if (!target) shipmentForm.resetFields();
      setEditingMilestone(target);
      if (target) {
        shipmentForm.setFieldsValue({
          poId: target.poId,
          fileNumber: target.lcTtNumber || target.fileNumber || target.poNumber,
          etaDate: target.etaDate ? dayjs(target.etaDate) : undefined,
          stage: target.importStage || 'READY_TO_SHIP',
          remarks: `Updated ETA / File # from ${material} Time-Phased MRP Matrix`,
        });
      }
      setShipmentDrawerOpen(true);
    },
    [timePhasedPlan.manageableShipments, shipmentForm, material, canCreatePo, canViewPr],
  );

  const plannerCompanyId = rows[0]?.companyId || useUserStore.getState().user?.defaultCompanyId;
  useEffect(() => {
    if (!shipmentDrawerOpen || !canViewPr) return;
    let request: AbortController | undefined;
    const loadRequisitions = async () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setImportRequisitionsLoading(true);
      setImportRequisitionsError(false);
      const matching: ShipmentRequisition[] = [];
      const limit = 100;
      try {
        for (let page = 1; !controller.signal.aborted; page++) {
          const { data, total } = await apiService.get<{ data: ShipmentRequisition[]; total: number }>(
            '/procurement/requisitions', { origin: 'IMPORT', companyId: plannerCompanyId, page, limit },
            { signal: controller.signal, silent: true, forceRefresh: true },
          );
          matching.push(...data.filter((pr) => pr.status !== 'CANCELLED' && (
            pr.notes?.includes(plannerImportNote(planner))
            || pr.description?.startsWith(`Generated from the ${material} Shipment Plan (`)
          )));
          if (page * limit >= total || data.length < limit) break;
        }
        if (!controller.signal.aborted) setImportRequisitions(matching);
      } catch {
        if (!controller.signal.aborted) setImportRequisitionsError(true);
      } finally {
        if (!controller.signal.aborted) setImportRequisitionsLoading(false);
      }
    };
    const refresh = (event: Event) => {
      if (matchesTabRefresh(event, '/procurement/requisitions')) void loadRequisitions();
    };
    void loadRequisitions();
    window.addEventListener(TAB_REFRESH_EVENT, refresh);
    return () => {
      request?.abort();
      window.removeEventListener(TAB_REFRESH_EVENT, refresh);
    };
  }, [shipmentDrawerOpen, canViewPr, planner, plannerCompanyId, material]);

  const handleSaveShipmentMilestone = async () => {
    try {
      const values = await shipmentForm.validateFields();
      if (!values.poId) {
        message.warning('Please select a Purchase Order shipment to update.');
        return;
      }
      setSavingShipmentUpdate(true);
      const newEta = values.etaDate ? dayjs(values.etaDate).format('YYYY-MM-DD') : undefined;
      await apiService.post(`/procurement/orders/${values.poId}/import-updates`, {
        milestoneType: 'ETA',
        stage: values.stage || 'READY_TO_SHIP',
        newDate: newEta,
        lcTtNumber: values.fileNumber,
        fileNumber: values.fileNumber,
        remarks: values.remarks || `Updated from ${material} Time-Phased Shipment Plan`,
      });
      message.success('Import Shipment ETA & File # updated successfully');
      setShipmentDrawerOpen(false);
      fetchLive();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Failed to update shipment milestone');
    } finally {
      setSavingShipmentUpdate(false);
    }
  };

  const openProcurementDraft = async (documentType: 'PR' | 'PO', itemCode?: string) => {
    if (draftRequestPending.current || (documentType === 'PR' ? !canCreatePr : !canCreatePo)) return;
    const candidates = rows.filter((row: any) => row.itemId && (!itemCode || row.itemCode === itemCode)
      && (!isPe || !row.needsPlanningReview));
    const proposed = candidates.map((row: any) => {
      const recommended = Number(isPe ? row.orderTodayQty
        : row.orderTodayQty || row.remainingImportRequirement || row.recommendedOrderQty || 0);
      const stockUom = String(row.baseUom || '').toUpperCase();
      const quantity = isPe
        ? Number((stockUom === 'KG' ? recommended * Number(row.gramsPerMeter) / 1000 : recommended).toFixed(2))
        : Math.round(recommended);
      return { row, stockUom, quantity };
    }).filter(({ quantity }) => Number.isFinite(quantity) && quantity > 0);

    if (!proposed.length) {
      message.info(`No ${material} item is ready for replenishment. Review the reorder alerts and units.`);
      return;
    }

    draftRequestPending.current = true;
    setPreparingDraft(true);
    try {
      const companyId = proposed[0].row.companyId || useUserStore.getState().user?.defaultCompanyId;
      const divisionCode = isPe ? 'DIV-002-CCD' : 'DIV-001-SPI';
      const warehouseCode = isPe ? 'CCD-MWH-066' : 'WH-002';
      const [divisions, warehouses, grossUnits] = await Promise.all([
        apiService.get<{ data: { id: string; divisionCode: string; name: string }[] }>(
          '/divisions', { search: divisionCode, companyId, status: 'ACTIVE' },
        ),
        apiService.get<{ data: { id: string; warehouseCode: string; name: string; companyId: string; divisionId?: string }[] }>(
          '/warehouses', { search: warehouseCode, companyId, status: 'ACTIVE' },
        ),
        isPe ? undefined : apiService.get<{ data: { id: string; code: string }[] }>(
          '/master-data/uom', { search: 'GRS', status: 'ACTIVE' },
        ),
      ]);
      const division = divisions.data.find((entry) => entry.divisionCode === divisionCode);
      const warehouse = warehouses.data.find((entry) => entry.warehouseCode === warehouseCode
        && (!entry.divisionId || entry.divisionId === division?.id));
      if (!division || !warehouse) {
        message.error(`Could not find active warehouse ${warehouseCode} for division ${divisionCode}.`);
        return;
      }
      const grossUom = grossUnits?.data.find((entry) => entry.code.toUpperCase() === 'GRS');
      const lines = proposed.map(({ row, stockUom, quantity }) => ({
        itemId: row.itemId,
        itemCode: row.itemCode,
        itemName: row.itemName,
        uomId: isPe ? row.baseUomId : grossUom?.id,
        uomCode: isPe ? stockUom : 'GRS',
        quantity,
      }));
      if (lines.some((line) => !line.uomId || !line.uomCode)) {
        message.error('Could not resolve the unit of measure for one or more recommended items.');
        return;
      }
      const draft: PlannerImportDraft = {
        planner,
        companyId: warehouse.companyId,
        division: { id: division.id, code: division.divisionCode, name: division.name },
        warehouse: { id: warehouse.id, warehouseCode, name: warehouse.name, divisionId: division.id },
        title: `${material} Import Replenishment (${safetyMonths}M Safety Target)`,
        requiredDate: horizonIso,
        lines,
      };
      const state: PlannerProcurementRouteState = { plannerImportDraft: draft };
      navigate(documentType === 'PR' ? '/procurement/requisitions' : '/procurement/orders', { state });
    } catch {
      message.error('Could not prepare the import draft. Please try again.');
    } finally {
      draftRequestPending.current = false;
      setPreparingDraft(false);
    }
  };

  /** Edits a row's usage. Null returns it to Auto. Nothing is stored until Save. */
  const setManualUsage = (row: any, value: number | null) => {
    const key = String(row.itemId || row.itemCode);
    setPlanningEdits((previous) => ({
      ...previous,
      [key]: {
        ...previous[key],
        manualMonthlyUsageGrs: value,
        importLeadTimeMonths: previous[key]?.importLeadTimeMonths ?? Number(row.importLeadTimeMonths ?? 4),
        safetyBufferMonths: previous[key]?.safetyBufferMonths ?? Number(row.safetyBufferMonths ?? 1),
      },
    }));
  };

  const renderUsageMode = (row: any) => {
    const isManual = row.usageSource === 'MANUAL';
    const auto = roundToTwoDecimals(Number(row.monthlyAvgConsumption || 0));
    return (
      <div role="group" aria-label={`Usage mode for ${row.itemCode}`} className="pe-usage-mode">
        <button type="button" aria-pressed={!isManual} disabled={!canEditItem(row)}
          onClick={() => setManualUsage(row, null)}>Auto</button>
        <button type="button" aria-pressed={isManual} disabled={!canEditItem(row)}
          onClick={() => { if (!isManual) setManualUsage(row, row.savedMonthlyForecast ?? auto); }}>Manual</button>
      </div>
    );
  };

  /** The 3-month averages, with the one Auto uses marked. Dispatched sales are for reference only. */
  const renderUsageAverages = (row: any) => {
    const averages: Array<{ label: string; basis: string; value: number | null }> = [
      { label: 'Store Issues 3M Avg', basis: 'Store Issues', value: row.storeIssuesAvg },
      { label: 'Spiral Production 3M Avg', basis: 'Spiral Production', value: row.spiralUsageAvg },
      { label: 'Sales 3M Avg', basis: 'Sales Dispatch', value: row.salesMonthlyMeters },
    ];
    if (!averages.some((average) => average.basis === row.autoUsageBasis)) {
      averages.push({ label: `${row.autoUsageBasis} 3M Avg`, basis: row.autoUsageBasis, value: row.monthlyAvgConsumption });
    }
    return averages.map(({ label, basis, value }) => (
      <div key={basis} style={{ fontSize: 11, color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
        {label}: <strong style={{ color: token.colorText }}>{value == null ? 'Not available' : `${formatQuantity(value, row)} per month`}</strong>
        {basis === row.autoUsageBasis && (
          <span style={{ color: token.colorPrimaryText, fontWeight: 600 }}> (Auto uses this)</span>
        )}
      </div>
    ));
  };

  const savePlanning = async (row: any) => {
    if (!isPe) return updateNipplePlanningConfig(row.itemId, {
      manualMonthlyUsageGrs: row.manualMonthlyUsageGrs ?? null,
      importLeadTimeMonths: Number(row.importLeadTimeMonths ?? 4),
      safetyBufferMonths: Number(row.safetyBufferMonths ?? 1),
    });
    const request: Record<string, unknown> = {
      importLeadTimeMonths: row.importLeadTimeMonths,
      safetyBufferMonths: row.safetyBufferMonths,
    };
    if (row.gramsPerMeterEdit !== row.gramsPerMeter) request.gramsPerMeter = row.gramsPerMeterEdit;
    if (planningEdits[row.itemId]?.manualMonthlyUsageGrs !== undefined && row.manualMonthlyUsageGrs !== row.savedMonthlyForecast) {
      request.monthlyForecast = row.manualMonthlyUsageGrs;
      request.forecastUnit = 'M';
    }
    await apiService.patch(`/inventory/import-demand/${row.itemId}`, request);
    setPlanningEdits((previous) => {
      const next = { ...previous };
      delete next[row.itemId];
      return next;
    });
  };

  const formatTotal = (field: string) => {
    const quantity = Number(totals[field] || 0);
    if (!isPe) return formatQuantity(quantity);
    if (field === 'spiralWipStock') {
      const kilograms = timePhasedPlan.matrixRows.reduce((total, row) => total + Number(row.spiralWipKg ?? 0), 0);
      return `${formatPrimaryQuantity(quantity)} / ${formatDecimal(kilograms, 2)} KG`;
    }
    const valueOf = (row: any) => {
      if (field === 'currentFg') return row.currentFgStock;
      if (field === 'packedFgr') return row.packedWithNipplesFgr;
      return row[field];
    };
    const kilograms = timePhasedPlan.matrixRows.reduce((total, row) => total + (
      field === 'currentFg' && row.baseUom === 'KG' ? row.available
        : Number(valueOf(row) || 0) * Number(row.gramsPerMeter || 0) / 1000), 0);
    return `${formatPrimaryQuantity(quantity)} / ${formatDecimal(kilograms, 2)} KG`;
  };

  const getExportOptions = useCallback(
    () => ({
      rows,
      totals,
      timePhasedPlan: {
        ...timePhasedPlan,
        baseDateIso: timePhasedPlan.asOfDate,
        horizonIso: timePhasedPlan.horizonDate,
      },
      viewMode,
      safetyMonths,
      horizonIso,
      includeFgrStock,
      isInventoryMode,
      remarks: reportRemarks,
      peLiner: isPe,
    }),
    [rows, totals, timePhasedPlan, viewMode, safetyMonths, horizonIso, includeFgrStock, isInventoryMode, reportRemarks, isPe],
  );

  // Formatted Multi-Sheet .xlsx Excel Export Handler
  const handleExportExcel = useCallback(() => {
    exportNippleMrpExcel(getExportOptions());
  }, [getExportOptions]);

  // Executive A4 Landscape PDF Export Handler
  const handleExportPdf = useCallback(() => {
    exportNippleMrpPdf(getExportOptions());
  }, [getExportOptions]);

  // Clean A4 Landscape Print View Handler
  const handlePrintView = useCallback(() => {
    printNippleMrpReport(getExportOptions());
  }, [getExportOptions]);

  const openWhatsAppPreview = () => {
    const lines = rows.map((row: any) =>
      isPe
        ? `*${row.itemCode} — ${row.itemName}*\nPending: ${formatQuantity(row.netPendingOrder, row)} · Balance to Produce: ${formatQuantity(row.netRawLinerRequired ?? row.remainingToPack, row)}\nSpiral Production WIP: ${row.spiralWipCode || 'No Match'} · ${formatPrimaryQuantity(row.spiralWipStock ?? 0)}${row.spiralWipKg == null ? '' : ` / ${formatDecimal(row.spiralWipKg, 2)} KG`}\nPE Liner Inventory: ${formatQuantity(row.currentFgStock, row)} · Order Today: ${formatQuantity(row.orderTodayQty, row)}`
        : `*${row.itemCode} — ${row.itemName}*\nPending: ${formatQuantity(row.netPendingOrder, row)} · Balance: ${formatQuantity(row.remainingToPack, row)}\nAvailable: ${formatQuantity(row.currentFgStock, row)} · Order: ${formatQuantity(row.orderTodayQty, row)}`,
    );
    setWhatsAppPreview(renderWhatsAppTemplate('*{company}*\n*{material} Demand & Stock Balance*\nAs of {date}\n\n{lines}\n\n{remarks}', {
      company: getCompanyName(), material, date: timePhasedPlan.asOfDate, lines: lines.join('\n\n'), remarks: reportRemarks,
    }));
  };

  // Compact Executive Summary Table Columns (all 5 Nipple items fit on a single screen)
  const baseColumns: any[] = [
    {
      title: isPe ? 'PE Liner Product / Parent FG' : 'Nipple Product',
      key: 'itemName',
      width: 225,
      minWidth: 210,
      fixed: 'left',
      render: (_: any, r: any) => {
        const spokeSets: any[] = Array.isArray(r.linkedSpokeSets) ? r.linkedSpokeSets : [];
        const uom = r.uom || 'GRS';

        const spokePopoverContent = (
          <div style={{ minWidth: 420, maxWidth: 520 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingBottom: 6,
                marginBottom: 8,
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <span style={{ fontWeight: 700, fontSize: 12.5, color: token.colorText }}>
                {r.itemName} ({r.itemCode}) — {isPe ? 'Parent Finished Goods' : 'Spoke Set Breakdown'}
              </span>
              <PlannerTag color="purple" style={{ margin: 0, fontWeight: 700, fontSize: 10.5 }}>
                {spokeSets.length} {isPe ? 'Parent FG' : spokeSets.length === 1 ? 'Spoke Set' : 'Spoke Sets'}
              </PlannerTag>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {spokeSets.map((s: any, idx: number) => {
                const ord = Math.max(0, Number(s.orderedQuantity || 0));
                const disp = Math.max(0, Number(s.dispatchedQuantity || 0));
                const pendOrder =
                  s.pendingOrderQuantity !== undefined
                    ? Math.max(0, Number(s.pendingOrderQuantity))
                    : Math.max(0, ord - disp);
                const packed = Math.max(0, Number(s.packedQuantity || 0));
                const socPacked = Math.max(0, Number(s.socPackedQuantity || 0));
                const safetyPacked = Math.max(0, Number(s.safetyStockQuantity || 0));
                const withoutNipple = Math.max(0, Number(s.withoutNippleQuantity || 0));
                const wnBatches = Math.max(0, Number(s.withoutNippleBatchCount || 0));
                const wnCartons = Math.max(0, Number(s.withoutNippleCartonCount || 0));
                const balToPack =
                  s.balanceToPackQuantity !== undefined
                    ? Math.max(0, Number(s.balanceToPackQuantity))
                    : Math.max(0, pendOrder - packed);
                const sUom = s.uom || uom;

                return (
                  <div
                    key={idx}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 6,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorFillAlter,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <span style={{ fontWeight: 700, fontSize: 12, color: token.colorText }}>
                        {s.spokeName}
                      </span>
                      <PlannerTag
                        color={balToPack > 0 ? 'error' : 'success'}
                        style={{ margin: 0, fontWeight: 700, fontSize: 10.5 }}
                      >
                        Bal to Pack: {formatDecimal(balToPack, 0)} {sUom}
                      </PlannerTag>
                    </div>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(4, 1fr)',
                        gap: 6,
                        marginTop: 5,
                        paddingTop: 4,
                        borderTop: `1px dashed ${token.colorBorderSecondary}`,
                        fontSize: 11,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 10, color: token.colorTextTertiary }}>Total Order</div>
                        <div style={{ fontWeight: 700, color: token.colorInfoText }}>
                          {formatDecimal(ord, 0)} {sUom}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 10, color: token.colorTextTertiary }}>Dispatched</div>
                        <div style={{ fontWeight: 700, color: token.colorSuccessText }}>
                          -{formatDecimal(disp, 0)} {sUom}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 10, color: token.colorTextTertiary }}>Pending Order</div>
                        <div style={{ fontWeight: 700, color: token.colorText }}>
                          {formatDecimal(pendOrder, 0)} {sUom}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 10, color: token.colorTextTertiary }}>{isPe ? 'Ready to Dispatch' : 'Packed (with Nipple)'}</div>
                        <div style={{ fontWeight: 700, color: token.colorInfo }}>
                          {formatDecimal(packed, 0)} {sUom}
                        </div>
                        <div style={{ fontSize: 10, color: token.colorTextTertiary }}>
                          SOC {formatDecimal(socPacked, 0)} + Safety {formatDecimal(safetyPacked, 0)}
                        </div>
                      </div>
                    </div>
                    {!isPe && withoutNipple > 0 && (
                      <div style={{ marginTop: 4 }}>
                        <PlannerTag
                          color="warning"
                          style={{ margin: 0, fontSize: 10, fontWeight: 600, padding: '0 6px' }}
                        >
                          Without Nipple: {`${formatDecimal(withoutNipple, 0)} ${sUom}`}
                          {wnBatches > 0 ? ` · ${wnBatches} ${wnBatches === 1 ? 'batch' : 'batches'}` : ''}
                          {wnCartons > 0 ? ` · ${formatDecimal(wnCartons, 0)} CTN` : ''}
                        </PlannerTag>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div
              style={{
                fontWeight: 700,
                color: token.colorText,
                fontSize: 13,
                lineHeight: 1.3,
                whiteSpace: 'normal',
                wordBreak: 'break-word',
              }}
            >
              {r.itemName}
            </div>
            <Space size={4} wrap>
              <PlannerTag
                color="cyan"
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  margin: 0,
                  padding: '0 6px',
                  borderRadius: 4,
                  lineHeight: '18px',
                }}
              >
                {r.itemCode}
              </PlannerTag>
              {spokeSets.length > 0 ? (
                <Popover
                  content={spokePopoverContent}
                  trigger={['click', 'hover']}
                  placement="bottomLeft"
                >
                  <PlannerTag
                    color="purple"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      margin: 0,
                      padding: '0 7px',
                      borderRadius: 10,
                      lineHeight: '18px',
                      cursor: 'pointer',
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {spokeSets.length} {isPe ? 'Parent FG' : spokeSets.length === 1 ? 'Spoke Set' : 'Spoke Sets'}{' '}
                    <DownOutlined style={{ fontSize: 8, marginLeft: 2 }} />
                  </PlannerTag>
                </Popover>
              ) : (
                <span style={{ fontSize: 10.5, color: token.colorTextTertiary }}>{isPe ? 'No Parent FG Mapping' : '0 Spoke Sets'}</span>
              )}
            </Space>
          </div>
        );
      },
    },
    {
      title: 'Pending Order',
      key: 'pendingOrderCol',
      width: 150,
      minWidth: 145,
      align: 'right',
      render: (_: any, r: any) => {
        const totalOrd = Math.max(0, Number(r.totalDemand || 0));
        const totalDisp = Math.max(0, Number(r.totalDispatched || 0));
        const netPendOrder = Math.max(
          0,
          Number(r.netPendingOrder !== undefined ? r.netPendingOrder : Math.max(0, totalOrd - totalDisp)),
        );
        return (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontVariantNumeric: 'tabular-nums' }}>
            {renderStackedQuantity(netPendOrder, r, { color: token.colorText })}
            <span style={{ fontSize: 10.5, color: token.colorTextSecondary, whiteSpace: 'normal', textAlign: 'right', lineHeight: 1.3 }}>
              Gross Ord: <strong>{formatDecimal(totalOrd, 0)}</strong> · Disp:{' '}
              <strong style={{ color: token.colorSuccessText }}>{formatDecimal(totalDisp, 0)}</strong>
            </span>
          </div>
        );
      },
    },
    {
      title: isPe ? 'Ready to Dispatch' : 'Packed (with Nipple)',
      key: 'packedWithNippleCol',
      width: 155,
      minWidth: 150,
      align: 'right',
      render: (_: any, r: any) => {
        const packedFgr = Math.max(0, Number(r.packedWithNipplesFgr ?? r.packedInCartonsFgr ?? r.totalPackedInSpokes ?? 0));
        const socFgr = Math.max(0, Number(r.socPackedFgr || 0));
        const safetyFgr = Math.max(0, Number(r.safetyStockFullSetFgr || 0));
        const unassignedFgr = Math.max(0, Number(r.unassignedFullSetFgr || 0));
        const excessFgr = Math.max(0, Number(r.packingRecordExcessFgr || 0));
        const uom = r.uom || 'GRS';
        return (
          <Tooltip
            title={
              <div style={{ fontVariantNumeric: 'tabular-nums' }}>
                <div style={{ fontWeight: 700 }}>{isPe ? 'Parent Finished Goods Available:' : 'Full Sets in SPI-FGDW-007:'} {formatDecimal(packedFgr, 2)} {uom}</div>
                <div>SOC Packed (awaiting dispatch): {formatDecimal(socFgr, 2)}</div>
                <div>Safety Stock (completed full sets): {formatDecimal(safetyFgr, 2)}</div>
                {unassignedFgr > 0 && <div>Unassigned (no open SOC or Safety batch): {formatDecimal(unassignedFgr, 2)}</div>}
                {excessFgr > 0 && (
                  <div style={{ marginTop: 4, color: token.colorWarningText }}>
                    Packing records exceed stock by {formatDecimal(excessFgr, 2)} {uom} (dispatched under another SOC or item)
                  </div>
                )}
              </div>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontVariantNumeric: 'tabular-nums', cursor: 'help' }}>
              {renderStackedQuantity(packedFgr, r, { color: token.colorInfo })}
              <span style={{ fontSize: 10.5, color: token.colorTextTertiary, whiteSpace: 'normal', textAlign: 'right', lineHeight: 1.3 }}>
                SOC {formatDecimal(socFgr, 0)} · Safety {formatDecimal(safetyFgr, 0)}
                {unassignedFgr > 0 ? ` · Other ${formatDecimal(unassignedFgr, 0)}` : ''}
              </span>
            </div>
          </Tooltip>
        );
      },
    },
    ...(!isPe
      ? [
          {
            title: 'Without Nipple',
            key: 'withoutNippleCol',
            width: 145,
            minWidth: 140,
            align: 'right',
            render: (_: any, r: any) => {
              const wnFgr = Math.max(0, Number(r.withoutNippleCartonsFgr || 0));
              const wnBatches = Math.max(0, Number(r.withoutNippleBatchCount || 0));
              const wnCartons = Math.max(0, Number(r.withoutNippleCartonCount || 0));
              const uom = r.uom || 'GRS';
              return (
                <Tooltip title="Batches awaiting nipple installation.">
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontVariantNumeric: 'tabular-nums' }}>
                    <span style={{ fontWeight: 800, fontSize: 13.5, color: wnFgr > 0 ? token.colorWarningText : token.colorTextTertiary, whiteSpace: 'nowrap' }}>
                      {formatDecimal(wnFgr, 0)} {uom}
                    </span>
                    <span style={{ fontSize: 10.5, color: token.colorTextTertiary, whiteSpace: 'normal', textAlign: 'right', lineHeight: 1.3 }}>
                      {wnBatches > 0
                        ? `${formatDecimal(wnCartons, 0)} CTN · ${wnBatches} ${wnBatches === 1 ? 'batch' : 'batches'}`
                        : 'None'}
                    </span>
                  </div>
                </Tooltip>
              );
            },
          },
        ]
      : []),
    ...(isPe
      ? [
          {
            title: 'Spiral Production WIP',
            key: 'spiralWipCol',
            width: 165,
            minWidth: 155,
            align: 'right',
            render: (_: any, r: any) => {
              const spiralWip = Math.max(0, Number(r.spiralWipStock || 0));
              const remToPack = Math.max(0, Number(r.remainingToPack ?? r.netPendingDemand ?? 0));
              const netRawReq = Number(r.netRawLinerRequired ?? remToPack);
              const spiralKg = r.spiralWipKg == null ? 'Weight Unavailable' : `${formatDecimal(r.spiralWipKg, 2)} KG`;
              if (!r.spiralWipCode) return <PlannerTag color="warning">No Spiral Core Match</PlannerTag>;
              return (
                <Tooltip
                  title={
                    <div style={{ fontVariantNumeric: 'tabular-nums' }}>
                      <div style={{ fontWeight: 700 }}>
                        {r.spiralWipCode}
                        {r.spiralWipName ? ` — ${r.spiralWipName}` : ''}
                      </div>
                      <div>Available Spiral Core: {formatPrimaryQuantity(spiralWip)} / {spiralKg}</div>
                      <div>Applied to Matching Finished Goods: {formatPrimaryQuantity(Number(r.spiralWipCovered ?? 0))}</div>
                      <div style={{ fontWeight: 700, marginTop: 2 }}>
                        Net Raw PE Liner Required: {formatQuantity(netRawReq, r)}
                      </div>
                    </div>
                  }
                >
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontVariantNumeric: 'tabular-nums', cursor: 'help' }}>
                    {renderStackedQuantity(spiralWip, r, { color: token.colorInfoText, secondaryLabel: spiralKg })}
                    <span style={{ fontSize: 10.5, color: token.colorTextSecondary, whiteSpace: 'normal', textAlign: 'right', lineHeight: 1.3 }}>
                      {r.spiralWipCode} · Net Raw Liner:{' '}
                      <strong style={{ color: netRawReq > 0 ? token.colorErrorText : token.colorSuccessText, whiteSpace: 'nowrap' }}>
                        {formatPrimaryQuantity(netRawReq)}
                      </strong>
                    </span>
                    {r.spiralWipNeedsReview && <PlannerTag color="warning">Review Spiral Units</PlannerTag>}
                  </div>
                </Tooltip>
              );
            },
          },
        ]
      : []),
    {
      title: isPe ? 'Balance to Produce' : 'Balance to Pack',
      key: 'balanceToPackCol',
      width: 155,
      minWidth: 150,
      align: 'right',
      render: (_: any, r: any) => {
        const netPendOrder = Math.max(0, Number(r.netPendingOrder || 0));
        const applied = Math.max(0, Number(r.packedAppliedFgr || 0));
        const beyond = Math.max(0, Number(r.packedBeyondOrdersFgr || 0));
        const remToPack = Math.max(0, Number(r.remainingToPack ?? r.netPendingDemand ?? 0));
        const spiralWipCovered = isPe ? Number(r.spiralWipCovered ?? 0) : 0;
        const balanceToProduce = isPe ? Number(r.netRawLinerRequired ?? remToPack) : remToPack;
        const pctPacked = netPendOrder > 0 ? Math.min(100, Math.round(((applied + spiralWipCovered) / netPendOrder) * 100)) : 100;
        const uom = r.uom || 'GRS';
        return (
          <Tooltip
            title={
              <div style={{ fontVariantNumeric: 'tabular-nums' }}>
                <div>Pending Order: {formatDecimal(netPendOrder, 2)} {uom}</div>
                <div>− {isPe ? 'Produced FG applied to these orders:' : 'Packed applied to these orders:'} {formatDecimal(applied, 2)}</div>
                <div style={{ fontWeight: 700 }}>= {isPe ? 'Remaining After Finished Goods' : 'Balance to Pack'}: {formatDecimal(remToPack, 2)} {uom}</div>
                {isPe && (
                  <>
                    <div>− Spiral Production WIP Applied: {formatDecimal(spiralWipCovered, 2)} M</div>
                    <div style={{ fontWeight: 700 }}>= Balance to Produce: {formatQuantity(balanceToProduce, r)}</div>
                  </>
                )}
                {beyond > 0 && (
                  <div style={{ marginTop: 4 }}>
                    Packed beyond open orders: {formatDecimal(beyond, 2)} {uom} ({isPe ? 'parent stock exceeds open demand' : 'that spoke set has no pending order to fill'})
                  </div>
                )}
              </div>
            }
          >
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontVariantNumeric: 'tabular-nums', cursor: 'help' }}>
              {renderStackedQuantity(balanceToProduce, r, {
                color: balanceToProduce > 0 ? token.colorErrorText : token.colorSuccessText,
              })}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%', maxWidth: 118 }}>
                <Progress
                  percent={pctPacked}
                  size="small"
                  showInfo={false}
                  strokeColor={pctPacked >= 100 ? token.colorSuccess : token.colorInfo}
                  style={{ margin: 0, flex: 1 }}
                />
                <span style={{ fontSize: 10, color: token.colorTextSecondary, fontWeight: 600, whiteSpace: 'nowrap' }}>{pctPacked}%</span>
              </div>
            </div>
          </Tooltip>
        );
      },
    },
    {
      title: isPe ? 'PE Liner Inventory' : (
        <>
          Unpacked Stock
          <br />
          (SPI-NP-006)
        </>
      ),
      key: 'unpackedStockCol',
      width: 165,
      minWidth: 155,
      align: 'right',
      render: (_: any, r: any) => {
        const currentFg = Math.max(
          0,
          Number(r.currentUnpackedNippleStock ?? r.currentFgStock ?? r.fgStock ?? 0),
        );
        const remToPack = Math.max(0, Number(r.remainingToPack ?? r.netPendingDemand ?? 0));
        const spiralWip = Math.max(0, Number(r.spiralWipStock || 0));
        const netRawReq = Math.max(0, Number(r.netRawLinerRequired ?? Math.max(0, remToPack - spiralWip)));
        const packableNow = Math.max(
          0,
          Number(r.packableFromStockGrs ?? Math.min(currentFg, remToPack)),
        );
        const packableKg = formatSecondaryKg(packableNow, r);
        const netRawKg = formatSecondaryKg(netRawReq, r);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontVariantNumeric: 'tabular-nums' }}>
            {isPe && r.baseUom === 'KG' && !r.gramsPerMeter ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.25 }}>
                <span style={{ fontWeight: 800, fontSize: 13.5, color: token.colorSuccess, whiteSpace: 'nowrap' }}>
                  {formatDecimal(r.available, 2)} KG
                </span>
                <span style={{ fontSize: 10.5, fontWeight: 600, color: token.colorWarningText, whiteSpace: 'nowrap' }}>
                  Rate Required
                </span>
              </div>
            ) : (
              renderStackedQuantity(currentFg, r, { color: token.colorSuccess })
            )}
            {isPe ? (
              netRawReq > 0 ? (
                <div style={{ fontSize: 10.5, color: token.colorTextSecondary, textAlign: 'right', lineHeight: 1.3, whiteSpace: 'normal' }}>
                  Net Raw Req:{' '}
                  <strong style={{ color: token.colorText, whiteSpace: 'nowrap' }}>
                    {formatPrimaryQuantity(netRawReq)}
                  </strong>
                  {netRawKg && (
                    <div style={{ fontSize: 10, color: token.colorTextTertiary, whiteSpace: 'nowrap' }}>
                      {netRawKg}
                    </div>
                  )}
                </div>
              ) : (
                <span style={{ fontSize: 10.5, fontWeight: 600, color: token.colorSuccessText, whiteSpace: 'nowrap' }}>
                  Covered by Spiral Production WIP
                </span>
              )
            ) : (
              <div style={{ fontSize: 10.5, color: token.colorTextSecondary, textAlign: 'right', lineHeight: 1.3, whiteSpace: 'normal' }}>
                Packable:{' '}
                <strong style={{ color: token.colorText, whiteSpace: 'nowrap' }}>
                  {formatPrimaryQuantity(packableNow)}
                </strong>
                {packableKg && (
                  <div style={{ fontSize: 10, color: token.colorTextTertiary, whiteSpace: 'nowrap' }}>
                    {packableKg}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: (
        <>
          Net Position
          <br />
          &amp; Status
        </>
      ),
      dataIndex: 'balance',
      key: 'balance',
      width: 185,
      minWidth: 175,
      align: 'center',
      render: (_: any, r: any) => {
        const currentFg = Math.max(
          0,
          Number(r.currentUnpackedNippleStock ?? r.currentFgStock ?? r.fgStock ?? 0),
        );
        const remToPack = Math.max(0, Number(r.remainingToPack ?? r.netPendingDemand ?? 0));
        const netReq = isPe
          ? Math.max(0, Number(r.netRawLinerRequired ?? Math.max(0, remToPack - Number(r.spiralWipStock || 0))))
          : remToPack;
        const finalShortage = Number(
          r.finalBalanceShortage !== undefined ? r.finalBalanceShortage : netReq - currentFg,
        );
        if (isPe && r.needsPlanningReview) return <PlannerTag color="warning">Review Units</PlannerTag>;
        const isShortage = finalShortage > 0;
        const surplusGrs = Math.max(0, Number(r.stockSurplus ?? currentFg - netReq));
        const positionQty = isShortage ? finalShortage : surplusGrs;
        const positionKg = formatSecondaryKg(positionQty, r);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, fontVariantNumeric: 'tabular-nums' }}>
            <PlannerTag
              color={isShortage ? 'error' : 'success'}
              icon={isShortage ? <ExclamationCircleOutlined /> : <CheckCircleOutlined />}
              style={{
                margin: 0,
                fontWeight: 800,
                fontSize: 11.5,
                padding: '2px 9px',
                borderRadius: 12,
                whiteSpace: 'nowrap',
              }}
            >
              {isShortage
                ? `${formatPrimaryQuantity(finalShortage)} Deficit`
                : `+${formatPrimaryQuantity(surplusGrs)} Surplus`}
            </PlannerTag>
            {positionKg && (
              <span style={{ fontSize: 11, fontWeight: 600, color: token.colorTextSecondary, whiteSpace: 'nowrap' }}>
                {positionKg}
              </span>
            )}
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                color: isShortage ? token.colorErrorText : token.colorSuccessText,
                whiteSpace: 'nowrap',
              }}
            >
              {isShortage
                ? isInventoryMode
                  ? 'Import Required'
                  : 'Shortage'
                : 'Stock Sufficient'}
            </span>
          </div>
        );
      },
    },
    {
      title: (
        <>
          {isPe ? '4M Forecast' : '3M Forecast'}
          <br />
          &amp; Target
        </>
      ),
      key: 'forecastAndSafetyStock',
      width: 180,
      minWidth: 175,
      align: 'right',
      render: (_: any, r: any) => {
        const forecast3M = Number(r.threeMonthForecast || 0);
        const safetyBuffer = Number(r.safetyStockBuffer || 0);
        const recOrder = Number(r.recommendedOrderQty || 0);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontVariantNumeric: 'tabular-nums' }}>
            {renderStackedQuantity(recOrder, r, {
              prefix: 'Target: ',
              fontSize: 13,
              color: token.colorPrimaryText,
            })}
            <span style={{ fontSize: 10.5, color: token.colorTextSecondary, whiteSpace: 'normal', textAlign: 'right', lineHeight: 1.3 }}>
              {isPe ? 'Lead:' : '3M:'} <strong style={{ color: token.colorPrimaryText }}>{formatDecimal(forecast3M, 0)}</strong> · Buf:{' '}
              <strong style={{ color: token.colorWarningText }}>{formatDecimal(safetyBuffer, 0)}</strong>
            </span>
          </div>
        );
      },
    },
  ];

  const inventoryExtraColumns: any[] = isInventoryMode
    ? [
        {
          title: (
            <>
              4M Lead-Time
              <br />
              &amp; Order Today
            </>
          ),
          key: 'leadTimeCoverage',
          width: 195,
          minWidth: 185,
          align: 'right',
          render: (_: any, r: any) => {
            const effUsage = Number(r.effectiveMonthlyUsage || 0);
            const isManual = r.usageSource === 'MANUAL';
            const cov = Number(r.coverageMonths ?? 999);
            const leadM = Number(r.importLeadTimeMonths ?? 4);
            const orderToday = Number(r.orderTodayQty || 0);
            const isOrderToday = cov < leadM || orderToday > 0;
            const stockoutStr = r.projectedStockoutDate
              ? dayjs(r.projectedStockoutDate).format('DD MMM YYYY')
              : '—';
            const orderTodayKg = formatSecondaryKg(orderToday, r);
            return (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3, fontVariantNumeric: 'tabular-nums' }}>
                <Space size={4}>
                  <span style={{ fontSize: 11, color: token.colorTextSecondary, whiteSpace: 'nowrap' }}>
                    {formatDecimal(effUsage, 0)}/mo
                  </span>
                  <PlannerTag
                    color={isManual ? 'purple' : 'default'}
                    style={{ margin: 0, fontSize: 9.5, lineHeight: '14px', padding: '0 4px', cursor: 'pointer' }}
                    onClick={() => setPlanningDrawerOpen(true)}
                  >
                    {isManual ? 'Manual' : 'Auto'}
                  </PlannerTag>
                </Space>
                <PlannerTag
                  color={isOrderToday ? (cov < 2 ? 'red' : 'orange') : 'green'}
                  style={{ margin: 0, fontWeight: 700, fontSize: 10.5, borderRadius: 6, whiteSpace: 'nowrap' }}
                >
                  {isOrderToday
                    ? `ORDER TODAY (${leadM}M Lead)`
                    : `Covered ${cov >= 999 ? '999' : cov.toFixed(1)}M`}
                </PlannerTag>
                {isOrderToday ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: 1.25 }}>
                    <span style={{ fontSize: 10.5, color: token.colorErrorText, fontWeight: 700, whiteSpace: 'nowrap' }}>
                      Order: {formatPrimaryQuantity(orderToday)}
                    </span>
                    {orderTodayKg && (
                      <span style={{ fontSize: 10, color: token.colorTextSecondary, fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {orderTodayKg}
                      </span>
                    )}
                    <span style={{ fontSize: 10, color: token.colorTextTertiary, whiteSpace: 'nowrap' }}>
                      Out: {stockoutStr}
                    </span>
                  </div>
                ) : (
                  <span style={{ fontSize: 10, color: token.colorTextTertiary, whiteSpace: 'nowrap' }}>
                    Stockout: {stockoutStr}
                  </span>
                )}
              </div>
            );
          },
        },
        {
          title: (
            <>
              Open POs
              <br />
              &amp; Action
            </>
          ),
          key: 'linkedPurchaseOrders',
          width: 220,
          minWidth: 210,
          align: 'right',
          fixed: 'right',
          render: (_: any, r: any) => {
            const CLOSED_PO_STATUSES = ['FULLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED', 'VOID'];
            const pos: any[] = (r.linkedPurchaseOrders || []).filter((p: any) => {
              const st = String(p.status || 'DRAFT').toUpperCase();
              if (CLOSED_PO_STATUSES.includes(st)) return false;
              const openQty =
                p.pendingQuantity !== undefined
                  ? Number(p.pendingQuantity)
                  : Math.max(0, Number(p.orderedQuantity || 0) - Number(p.receivedQuantity || 0));
              return openQty > 0;
            });
            const uom = r.uom || 'GRS';
            const openPoTotal = Math.max(0, Number(r.openPoPendingQty || 0));
            const netUnordered = Math.max(0, Number(r.remainingImportRequirement || 0));
            const grossDeficit = Math.max(0, Number(r.netDeficitRequired || 0));

            const poPopoverContent = (
              <div style={{ minWidth: 360, maxWidth: 440 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    paddingBottom: 6,
                    marginBottom: 8,
                    borderBottom: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <span style={{ fontWeight: 700, fontSize: 12.5, color: token.colorText }}>
                    {r.itemName} — Open Import POs
                  </span>
                  <PlannerTag color="blue" style={{ margin: 0, fontWeight: 700 }}>
                    In-Transit: {formatDecimal(openPoTotal, 0)} {uom}
                  </PlannerTag>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {pos.map((p: any, idx: number) => {
                    const openQty = Number(p.pendingQuantity || 0);
                    const rcvdQty = Number(p.receivedQuantity || 0);
                    const stageLabel = p.importStage
                      ? String(p.importStage).replace(/_/g, ' ')
                      : String(p.status || 'DRAFT').replace(/_/g, ' ');
                    return (
                      <div
                        key={idx}
                        style={{
                          padding: '6px 9px',
                          borderRadius: 6,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          background: token.colorFillAlter,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <Space size={4}>
                            <ShoppingCartOutlined style={{ color: token.colorInfoText, fontSize: 12 }} />
                            <span style={{ fontWeight: 800, fontSize: 12, color: token.colorText }}>
                              {p.poCode}
                            </span>
                            <PlannerTag
                              color={p.purchaseOrigin === 'IMPORT' ? 'blue' : 'cyan'}
                              style={{ fontSize: 9.5, fontWeight: 700, margin: 0, padding: '0 5px', lineHeight: '16px' }}
                            >
                              {p.purchaseOrigin || 'IMPORT'}
                            </PlannerTag>
                          </Space>
                          <PlannerTag
                            color="processing"
                            style={{ fontSize: 9.5, fontWeight: 700, margin: 0, padding: '0 5px', lineHeight: '16px' }}
                          >
                            {stageLabel}
                          </PlannerTag>
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: token.colorTextSecondary,
                            marginTop: 2,
                          }}
                        >
                          {p.supplierName}
                          {p.etaDate || p.expectedDeliveryDate ? ` · ETA: ${String(p.etaDate || p.expectedDeliveryDate).slice(0, 10)}` : isPe ? ' · ETA Required' : ''}
                        </div>
                        <div style={{ fontSize: 11, marginTop: 3, display: 'flex', gap: 8 }}>
                          <span style={{ color: token.colorTextSecondary }}>
                            Ord: <strong style={{ color: token.colorText }}>{formatDecimal(p.orderedQuantity, 0)}</strong>
                          </span>
                          {rcvdQty > 0 && (
                            <span style={{ color: token.colorSuccessText }}>
                              · Rcvd: <strong>{formatDecimal(rcvdQty, 0)}</strong>
                            </span>
                          )}
                          <span style={{ color: token.colorPrimaryText, fontWeight: 700 }}>
                            · Open: <strong>{formatQuantity(openQty, r)}</strong>
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );

            return (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  gap: 4,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <Space size={4} wrap style={{ justifyContent: 'flex-end' }}>
                  {pos.length > 0 ? (
                    <Popover content={poPopoverContent} trigger={['click', 'hover']} placement="bottomRight">
                      <PlannerTag
                        color="blue"
                        icon={<ShoppingCartOutlined />}
                        style={{
                          margin: 0,
                          fontWeight: 700,
                          fontSize: 11,
                          padding: '1px 7px',
                          borderRadius: 10,
                          cursor: 'pointer',
                        }}
                      >
                        {pos.length} {pos.length === 1 ? 'Open PO' : 'Open POs'} · {formatDecimal(openPoTotal, 0)} {uom}{' '}
                        <DownOutlined style={{ fontSize: 8, marginLeft: 2 }} />
                      </PlannerTag>
                    </Popover>
                  ) : (
                    <PlannerTag
                      color="default"
                      style={{
                        margin: 0,
                        fontWeight: 600,
                        fontSize: 10.5,
                        padding: '0 7px',
                        borderRadius: 10,
                        color: token.colorTextTertiary,
                      }}
                    >
                      No Open PO
                    </PlannerTag>
                  )}
                  {(Number(r.orderTodayQty || 0) > 0 || netUnordered > 0 || grossDeficit > 0) && (
                    <Button
                      size="small"
                      type="primary"
                      danger={Number(r.orderTodayQty || 0) > 0 || netUnordered > 0}
                      icon={<PlusCircleOutlined />}
                      disabled={!canCreatePo && !canCreatePr}
                      style={{ height: 22, fontSize: 11, padding: '0 8px', fontWeight: 700 }}
                      onClick={() => void openProcurementDraft(canCreatePr ? 'PR' : 'PO', r.itemCode)}
                    >
                      Order
                    </Button>
                  )}
                </Space>
                <span style={{ fontSize: 10, color: token.colorTextSecondary }}>
                  {grossDeficit <= 0 ? (
                    <span style={{ color: token.colorSuccessText, fontWeight: 600 }}>Covered by Stock</span>
                  ) : netUnordered > 0 ? (
                    <span style={{ color: token.colorErrorText, fontWeight: 700 }}>
                      Still to Order: {formatDecimal(netUnordered, 0)} {uom}
                    </span>
                  ) : (
                    <span style={{ color: token.colorPrimaryText, fontWeight: 700 }}>Covered by Open PO</span>
                  )}
                </span>
              </div>
            );
          },
        },
      ]
    : [];

  const summaryColumns = useMemo(
    () =>
      [...baseColumns, ...inventoryExtraColumns].map((col) => {
        const minW = col.minWidth ?? col.width;
        return {
          ...col,
          onHeaderCell: () => ({
            style: {
              whiteSpace: 'normal' as const,
              wordBreak: 'normal' as const,
              lineHeight: 1.3,
              padding: '10px 12px',
              minWidth: minW,
              background: token.colorBgElevated,
              borderBottom: `1.5px solid ${token.colorBorder}`,
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.02em',
            },
          }),
          onCell: () => ({
            style: {
              padding: '10px 12px',
              minWidth: minW,
              verticalAlign: 'middle' as const,
            },
          }),
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [baseColumns, inventoryExtraColumns, token.colorBorder, token.colorBgElevated],
  );

  // Excel-Style Time-Phased Shipment Projection Columns
  const matrixColumns: any[] = useMemo(() => {
    const leftSticky: any[] = [
      {
        title: 'S.No',
        dataIndex: 'sNo',
        key: 'sNo',
        width: 60,
        align: 'center',
        fixed: 'left',
        render: (val: number) => <span style={{ fontWeight: 700, color: token.colorTextSecondary }}>{val}</span>,
      },
      {
        title: isPe ? 'Product (PE Liner)' : 'Product (Nipple)',
        key: 'productNipple',
        width: 210,
        fixed: 'left',
        render: (_: any, r: any) => (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, whiteSpace: 'nowrap' }}>
            <div style={{ fontWeight: 700, color: token.colorText, fontSize: 13 }}>{r.itemName}</div>
            <Space size={4}>
              <PlannerTag color="cyan" style={{ fontSize: 10, fontWeight: 700, margin: 0, padding: '0 6px' }}>
                {r.itemCode}
              </PlannerTag>
              {r.hasStockoutAlert && (
                <PlannerTag color="error" icon={<WarningOutlined />} style={{ fontSize: 10, fontWeight: 700, margin: 0 }}>
                  Stockout Alert
                </PlannerTag>
              )}
            </Space>
          </div>
        ),
      },
      {
        title: 'Last 3M Sales',
        key: 'last3MonthSales',
        width: 125,
        align: 'right',
        render: (_: any, r: any) => (
          <div>
            <div style={{ fontWeight: 800, fontSize: 13, color: token.colorInfoText }}>
              {formatQuantity(r.last3MonthSales, r)}
            </div>
            <div style={{ fontSize: 10.5, color: token.colorTextTertiary }}>Rolling 90d</div>
          </div>
        ),
      },
      {
        title: 'Monthly Avg',
        key: 'monthlyAverage',
        width: 125,
        align: 'right',
        render: (_: any, r: any) => (
          <div>
            <div style={{ fontWeight: 800, fontSize: 13, color: token.colorText }}>
              {formatQuantity(r.monthlyAverage, r)}
            </div>
            <div style={{ fontSize: 10.5, color: token.colorTextTertiary }}>
              ~{formatQuantity(r.dailyConsumptionRate, r)} per day
            </div>
          </div>
        ),
      },
      {
        title: `${safetyMonths}M Safety Target`,
        key: 'forecastSafetyStock',
        width: 135,
        align: 'right',
        render: (_: any, r: any) => (
          <div>
            <div style={{ fontWeight: 800, fontSize: 13, color: token.colorPrimaryText }}>
              {formatQuantity(r.forecastSafetyStock, r)}
            </div>
            <div style={{ fontSize: 10.5, color: token.colorTextTertiary }}>
              {safetyMonths} × Monthly Avg
            </div>
          </div>
        ),
      },
      {
        title: 'Stock in Hand',
        key: 'stockInHand',
        width: 130,
        align: 'right',
        render: (_: any, r: any) => (
          <div>
            <div style={{ fontWeight: 800, fontSize: 13.5, color: token.colorInfo }}>
              {formatQuantity(r.stockInHand, r)}
            </div>
            <div style={{ fontSize: 10, color: token.colorTextTertiary }}>
              {isPe
                ? includeFgrStock
                  ? 'Raw Liner + Produced FG'
                  : 'PE Liner Inventory'
                : includeFgrStock
                ? 'FG + FGR Packed'
                : 'Unpacked FG'}
            </div>
          </div>
        ),
      },
    ];

    const dynamicShipmentGroups: any[] = timePhasedPlan.shipmentMilestones.map((ms: any, idx: number) => {
      const msKey = ms.poId || ms.poNumber;
      return {
        title: (
          <div
            onClick={() => openEditShipmentDrawer(ms)}
            style={{
              cursor: 'pointer',
              padding: '2px 6px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 2,
            }}
            title="Click to edit ETA Date or File #"
          >
            <Space size={6}>
              <PlannerTag color="blue" style={{ margin: 0, fontWeight: 800, fontSize: 10.5 }}>
                SHIPMENT #{idx + 1}
              </PlannerTag>
              <span style={{ fontWeight: 800, fontSize: 12, color: token.colorText }}>{ms.vendorName}</span>
              <EditOutlined style={{ fontSize: 11, color: token.colorInfoText }} />
            </Space>
            <Space size={6} style={{ fontSize: 11 }}>
              <PlannerTag color="purple" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                File: {ms.fileNumber}
              </PlannerTag>
              <PlannerTag color="cyan" icon={<CalendarOutlined />} style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                ETA: {ms.etaDate}
              </PlannerTag>
            </Space>
          </div>
        ),
        key: `shipment_group_${msKey}`,
        children: [
          {
            title: 'Stock Before',
            key: `before_${msKey}`,
            width: 115,
            align: 'right',
            render: (_: any, r: any) => {
              const p = r.milestoneProjections?.[msKey];
              const val = Number(p?.stockBeforeShipment ?? r.stockInHand ?? 0);
              const isNeg = val < 0;
              return (
                <div
                  style={{
                    padding: '3px 6px',
                    borderRadius: 4,
                    background: isNeg ? token.colorErrorBg : 'transparent',
                    border: isNeg ? `1px solid ${token.colorErrorBorder}` : 'none',
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: 12.5, color: isNeg ? token.colorErrorText : token.colorText }}>
                    {formatDecimal(val, 0)}
                  </div>
                  <div style={{ fontSize: 9.5, color: isNeg ? token.colorErrorText : token.colorTextTertiary }}>
                    {isNeg ? 'Stockout!' : `${p?.daysElapsed || 0}d burn`}
                  </div>
                </div>
              );
            },
          },
          {
            title: 'Shipment Qty (+)',
            key: `ship_qty_${msKey}`,
            width: 125,
            align: 'right',
            render: (_: any, r: any) => {
              const p = r.milestoneProjections?.[msKey];
              const qty = Number(p?.shipmentQtyGrs || 0);
              return (
                <div>
                  <div
                    style={{
                      fontWeight: 800,
                      fontSize: 13,
                      color: qty > 0 ? token.colorInfoText : token.colorTextTertiary,
                    }}
                  >
                    {qty > 0 ? '+' : ''}{formatQuantity(qty, r)}
                  </div>
                  <div style={{ fontSize: 9.5, color: token.colorTextTertiary }}>{ms.poNumber}</div>
                </div>
              );
            },
          },
          {
            title: 'Consumed (-)',
            key: `consumed_${msKey}`,
            width: 120,
            align: 'right',
            render: (_: any, r: any) => {
              const p = r.milestoneProjections?.[msKey];
              const consumed = Number(p?.materialConsumedTillEta || 0);
              const nextConsumed = Number(p?.materialConsumedTillNextEta || 0);
              return (
                <Tooltip
                  title={`Consumed before arrival (${p?.daysElapsed || 0}d): ${formatQuantity(consumed, r)} | Next window (${p?.daysTillNextEta || 0}d): ${formatQuantity(nextConsumed, r)}`}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 12, color: token.colorWarningText }}>
                      -{formatQuantity(consumed, r)}
                    </div>
                    <div style={{ fontSize: 9.5, color: token.colorTextTertiary }}>
                      Next: -{formatDecimal(nextConsumed, 0)}
                    </div>
                  </div>
                </Tooltip>
              );
            },
          },
          {
            title: 'Stock After',
            key: `after_${msKey}`,
            width: 120,
            align: 'right',
            render: (_: any, r: any) => {
              const p = r.milestoneProjections?.[msKey];
              const after = Number(p?.stockAfterShipment ?? r.stockInHand ?? 0);
              const isNeg = after < 0;
              return (
                <div>
                  <div
                    style={{
                      fontWeight: 800,
                      fontSize: 13,
                      color: isNeg ? token.colorErrorText : token.colorSuccess,
                    }}
                  >
                    {formatQuantity(after, r)}
                  </div>
                  <div style={{ fontSize: 9.5, color: token.colorTextTertiary }}>Post-Arrival</div>
                </div>
              );
            },
          },
        ],
      };
    });

    const rightSticky: any[] = [
      {
        title: 'Safe in Months',
        key: 'safeInMonths',
        width: 135,
        align: 'center',
        fixed: 'right',
        render: (_: any, r: any) => {
          const m = Number(r.safeInMonths || 0);
          const color = m < 1.5 ? 'error' : m < 3.5 ? 'warning' : 'success';
          return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
              <PlannerTag color={color} style={{ fontWeight: 800, fontSize: 12.5, padding: '2px 8px', margin: 0 }}>
                {m >= 99 ? '99+ Months' : `${m.toFixed(2)} Months`}
              </PlannerTag>
              <span style={{ fontSize: 10, color: token.colorTextTertiary }}>
                End: {formatQuantity(r.endingProjectedStock, r)}
              </span>
            </div>
          );
        },
      },
      {
        title: 'Recommended Order to Vendor',
        key: 'matrixRecommendedOrderQty',
        width: 185,
        align: 'right',
        fixed: 'right',
        render: (_: any, r: any) => {
          const rec = Number(r.matrixRecommendedOrderQty || 0);
          return (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3 }}>
              {rec > 0 ? (
                <PlannerTag
                  color="success"
                  style={{
                    fontWeight: 800,
                    fontSize: 13,
                    padding: '3px 10px',
                    margin: 0,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  {formatQuantity(rec, r)}
                </PlannerTag>
              ) : (
                <PlannerTag color="default" style={{ fontWeight: 700, fontSize: 11.5, margin: 0 }}>
                  {formatQuantity(0, r)} (Covered)
                </PlannerTag>
              )}
              <span style={{ fontSize: 10, color: token.colorTextSecondary }}>
                To reach {safetyMonths}M Target
              </span>
            </div>
          );
        },
      },
    ];

    return [...leftSticky, ...dynamicShipmentGroups, ...rightSticky];
  }, [token, safetyMonths, includeFgrStock, timePhasedPlan.shipmentMilestones, openEditShipmentDrawer]);

  return (
    <>
      <Card
        style={{ marginTop }}
        title={
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              width: '100%',
            }}
          >
              {/* Left Zone: Primary Workflow & View Switcher */}
              <Space size={8} wrap>
                <Space size={6} style={{ marginRight: 4 }}>
                  <BuildOutlined style={{ color: token.colorPrimary, fontSize: 18 }} />
                  <span style={{ fontWeight: 700, fontSize: 15, color: token.colorText }}>
                    {material} Demand &amp; Stock Balance
                  </span>
                  <PlannerTag color="cyan" style={{ fontWeight: 700, borderRadius: 12, margin: 0 }}>
                    {isPe ? 'Meters and Kilograms' : 'All in GRS'}
                  </PlannerTag>
                </Space>
                {isInventoryMode && (
                  <Segmented
                    size="middle"
                    value={viewMode}
                    onChange={(val) => setViewMode(val as 'summary' | 'matrix')}
                    options={[
                      {
                        label: (
                          <Space size={4}>
                            <AppstoreOutlined />
                            <span>Demand &amp; Stock Balance</span>
                          </Space>
                        ),
                        value: 'summary',
                      },
                      {
                        label: (
                          <Space size={4}>
                            <TableOutlined />
                            <span>Time-Phased Shipment Plan</span>
                          </Space>
                        ),
                        value: 'matrix',
                      },
                    ]}
                  />
                )}
                {isInventoryMode && (
                  <>
                    <Dropdown.Button
                      size="middle"
                      type="primary"
                      disabled={!canCreatePr && !canCreatePo}
                      loading={preparingDraft}
                      onClick={() => void openProcurementDraft(canCreatePr ? 'PR' : 'PO')}
                      menu={{
                        items: [
                          { key: 'PR', label: 'Purchase Requisition (PR)', disabled: !canCreatePr },
                          { key: 'PO', label: 'Draft Purchase Order (PO)', disabled: !canCreatePo },
                        ],
                        onClick: ({ key }) => void openProcurementDraft(key === 'PO' ? 'PO' : 'PR'),
                      }}
                      style={{ fontWeight: 600 }}
                    >
                      Generate Import PR / PO
                    </Dropdown.Button>
                    <Button
                      size="middle"
                      icon={<ContainerOutlined />}
                      disabled={!canCreatePo && !canViewPr}
                      onClick={() => openEditShipmentDrawer()}
                    >
                      Manage Shipments
                    </Button>
                    <Button
                      size="middle"
                      icon={<SlidersOutlined />}
                      onClick={() => setPlanningDrawerOpen(true)}
                    >
                      Planning Parameters
                    </Button>
                  </>
                )}
                <Popover
                  open={remarksPopoverOpen}
                  onOpenChange={setRemarksPopoverOpen}
                  trigger="click"
                  placement="bottomRight"
                  title={<span style={{ fontWeight: 700 }}>Report Remarks</span>}
                  content={
                    <div style={{ width: 320 }}>
                      <Input.TextArea
                        rows={3}
                        dir="auto"
                        placeholder="Enter remarks or shipment instructions"
                        value={reportRemarks}
                        onChange={(e) => {
                          const val = e.target.value;
                          setReportRemarks(val);
                          try {
                            localStorage.setItem(remarksKey, val);
                          } catch {
                            // ignore
                          }
                        }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
                        <Button
                          size="small"
                          onClick={() => {
                            setReportRemarks('');
                            try {
                              localStorage.removeItem(remarksKey);
                            } catch {
                              // ignore
                            }
                          }}
                        >
                          Clear
                        </Button>
                        <Button size="small" type="primary" onClick={() => setRemarksPopoverOpen(false)}>
                          Done
                        </Button>
                      </div>
                    </div>
                  }
                >
                  <Tooltip title="Add report remarks">
                    <Button
                      size="middle"
                      icon={<FileTextOutlined />}
                      type={reportRemarks.trim() ? 'primary' : 'default'}
                      ghost={Boolean(reportRemarks.trim())}
                    >
                      Remarks{reportRemarks.trim() ? ' ✓' : ''}
                    </Button>
                  </Tooltip>
                </Popover>
              </Space>

              {/* Right Zone: Cohesive Document Export Group */}
              <Space.Compact size="middle">
                <Tooltip title="Open clean A4 Landscape Print View">
                  <Button icon={<PrinterOutlined />} onClick={handlePrintView}>
                    Print View
                  </Button>
                </Tooltip>
                <Tooltip title="Download Executive A4 Landscape PDF Report">
                  <Button
                    icon={<FilePdfOutlined />}
                    style={{ color: token.colorError, borderColor: token.colorErrorBorder, fontWeight: 600 }}
                    onClick={handleExportPdf}
                  >
                    PDF
                  </Button>
                </Tooltip>
                <Tooltip title="Download Formatted Multi-Sheet Excel (.xlsx) Workbook">
                  <Button
                    icon={<FileExcelOutlined />}
                    style={{ color: token.colorSuccess, borderColor: token.colorSuccessBorder, fontWeight: 600 }}
                    onClick={handleExportExcel}
                  >
                    Excel (.xlsx)
                  </Button>
                </Tooltip>
                <Button icon={<WhatsAppOutlined />} disabled={!rows.length} onClick={openWhatsAppPreview}>WhatsApp</Button>
                {!isControlled && (
                  <Tooltip title="Refresh Live Data">
                    <Button icon={<ReloadOutlined />} onClick={() => fetchLive()} loading={isLoading}>
                      Refresh
                    </Button>
                  </Tooltip>
                )}
              </Space.Compact>
            </div>
        }
      >
        {isInventoryMode && viewMode === 'matrix' && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              padding: '8px 12px',
              marginBottom: 10,
              borderRadius: 8,
              border: `1px solid ${token.colorBorderSecondary}`,
              background: `${token.colorFillAlter}`,
            }}
          >
            <Space size={16} wrap>
              <Space size={6}>
                <span style={{ fontSize: 12, fontWeight: 700, color: token.colorText }}>
                  Safety Target (Months):
                </span>
                <InputNumber
                  size="small"
                  min={1}
                  max={12}
                  step={0.5}
                  value={safetyMonths}
                  onChange={(v) => setSafetyMonths(Number(v || 4))}
                  style={{ width: 75 }}
                />
              </Space>
              <Space size={6}>
                <span style={{ fontSize: 12, fontWeight: 700, color: token.colorText }}>
                  Target Arrival Month:
                </span>
                <DatePicker
                  size="small"
                  picker="month"
                  value={targetArrivalMonth}
                  onChange={(d) => d && setTargetArrivalMonth(d)}
                  allowClear={false}
                />
              </Space>
              <Space size={6}>
                <span style={{ fontSize: 12, fontWeight: 600, color: token.colorTextSecondary }}>
                  {isPe ? 'Include Produced Finished Goods:' : 'Include FGR Packed Cartons in Stock in Hand:'}
                </span>
                <Switch
                  size="small"
                  checked={includeFgrStock}
                  onChange={(checked) => setIncludeFgrStock(checked)}
                />
              </Space>
            </Space>
            <Space size={8} wrap>
              <PlannerTag color="blue" style={{ margin: 0, fontWeight: 700 }}>
                Active Open Shipments: {timePhasedPlan.shipmentMilestones.length}
              </PlannerTag>
              <PlannerTag color="green" style={{ margin: 0, fontWeight: 700 }}>
                Total Recommended Order: {formatTotal('matrixRecommendedOrderQty')}
              </PlannerTag>
            </Space>
          </div>
        )}

        {loadError && <Alert type="error" showIcon message={loadError} style={{ marginBottom: token.marginSM }} />}
        {isPe && rows.some((row: any) => row.needsPlanningReview) && (
          <Alert type="warning" showIcon message="Review the units and conversion rates before ordering the affected PE Liner items."
            style={{ marginBottom: token.marginSM }} />
        )}
        {/* Executive 4-Card KPI Strip with Icons & Visual Depth */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(225px, 1fr))',
            gap: 12,
            marginBottom: 14,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {[
            {
              key: 'pending',
              label: 'Total Pending Order',
              value: `${formatTotal('netPendingOrder')}`,
              valColor: token.colorText,
              accent: token.colorPrimary,
              iconBg: token.colorPrimaryBg,
              icon: <ShoppingCartOutlined />,
              pills: [
                `Gross Ord: ${formatDecimal(totals.totalDemand, 0)}`,
                `Disp: ${formatTotal('totalDispatched')}`,
              ],
            },
            {
              key: 'pack',
              label: isPe ? 'Balance to Produce' : 'Remaining to Pack',
              value: `${formatTotal('remainingToPack')}`,
              valColor: token.colorError,
              accent: token.colorError,
              iconBg: token.colorErrorBg,
              icon: <InboxOutlined />,
              pills: isPe
                ? [
                    `Ready to Dispatch: ${formatTotal('packedFgr')}`,
                    `Spiral Production WIP: ${formatTotal('spiralWipStock')}`,
                    `Net Raw Req: ${formatTotal('netRawLinerRequired')}`,
                  ]
                : [
                    `Packed (w/ Nipple): ${formatDecimal(totals.packedFgr, 0)} = SOC ${formatDecimal(totals.socPackedFgr, 0)} + Safety ${formatDecimal(totals.safetyStockFullSetFgr, 0)}` +
                      (totals.unassignedFullSetFgr > 0 ? ` + Other ${formatDecimal(totals.unassignedFullSetFgr, 0)}` : ''),
                    ...(totals.withoutNippleCartonsFgr > 0
                      ? [
                          `Without Nipple: ${formatDecimal(totals.withoutNippleCartonsFgr, 0)} GRS` +
                            (totals.withoutNippleCartonCount > 0 ? ` / ${formatDecimal(totals.withoutNippleCartonCount, 0)} CTN` : ''),
                        ]
                      : ['No Without Nipple batches']),
                  ],
            },
            {
              key: 'stock',
              label: isPe ? 'PE Liner Inventory (M & KG)' : 'Unpacked Nipple Stock (SPI-NP-006)',
              value: `${formatTotal('currentFg')}`,
              valColor: token.colorSuccess,
              accent: token.colorSuccess,
              iconBg: token.colorSuccessBg,
              icon: <DatabaseOutlined />,
              pills: isPe
                ? [
                    `Spiral Production WIP: ${formatTotal('spiralWipStock')}`,
                    `Surplus: +${formatTotal('stockSurplus')}`,
                  ]
                : [
                    `Packable Now: ${formatDecimal(totals.packableFromStockGrs, 0)}`,
                    `Surplus: +${formatTotal('stockSurplus')}`,
                  ],
            },
            {
              key: 'deficit',
              label: isPe ? 'Net Position & Import Cover' : 'Net Deficit / In-Transit POs',
              subtitle: isPe ? '4M Lead Time + 1M Safety' : undefined,
              value: `${formatTotal('netDeficitRequired')} Deficit`,
              extraValue: isInventoryMode ? `PO: ${formatTotal('openPoPendingQty')}` : undefined,
              valColor: totals.netDeficitRequired > 0 ? token.colorError : token.colorSuccess,
              accent: token.colorInfo,
              iconBg: token.colorInfoBg,
              icon: <GlobalOutlined />,
              pills: isInventoryMode
                ? [
                    `Order Today (4M): ${formatTotal('orderTodayQty')}`,
                    `${safetyMonths}M Target: ${formatTotal('forecastSafetyStock')}`,
                  ]
                : [
                    `3M Burn: ${formatDecimal(totals.last3MonthSales, 0)}`,
                    `Target Order: ${formatTotal('recommendedOrderQty')}`,
                  ],
            },
          ].map((kpi) => (
            <div
              key={kpi.key}
              style={{
                position: 'relative',
                overflow: 'hidden',
                padding: '12px 14px',
                borderRadius: token.borderRadiusLG,
                border: `1px solid ${token.colorBorderSecondary}`,
                borderTop: `3px solid ${kpi.accent}`,
                background: `linear-gradient(135deg, ${token.colorBgContainer} 0%, ${token.colorFillAlter} 100%)`,
                boxShadow: token.boxShadowTertiary,
              }}
            >
              {/* Subtle Watermark Icon */}
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  right: -4,
                  bottom: -10,
                  fontSize: 56,
                  color: kpi.accent,
                  opacity: 0.08,
                  pointerEvents: 'none',
                  lineHeight: 1,
                }}
              >
                {kpi.icon}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: token.colorTextSecondary,
                      fontWeight: 600,
                      lineHeight: 1.3,
                      whiteSpace: 'normal',
                      overflowWrap: 'break-word',
                    }}
                  >
                    {kpi.label}
                  </div>
                  {'subtitle' in kpi && kpi.subtitle && (
                    <div
                      style={{
                        fontSize: 10.5,
                        color: token.colorTextTertiary,
                        fontWeight: 500,
                        lineHeight: 1.25,
                        marginTop: 1,
                        whiteSpace: 'normal',
                      }}
                    >
                      {kpi.subtitle}
                    </div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', marginTop: 3 }}>
                    <span style={{ fontSize: 18, fontWeight: 800, color: kpi.valColor, lineHeight: 1.2 }}>
                      {kpi.value}
                    </span>
                    {kpi.extraValue && (
                      <span style={{ fontSize: 12.5, fontWeight: 700, color: token.colorInfo }}>
                        · {kpi.extraValue}
                      </span>
                    )}
                  </div>
                </div>
                <div
                  style={{
                    flexShrink: 0,
                    width: 34,
                    height: 34,
                    borderRadius: 10,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: kpi.iconBg,
                    color: kpi.accent,
                    fontSize: 17,
                  }}
                >
                  {kpi.icon}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8, position: 'relative' }}>
                {kpi.pills.map((pill) => (
                  <span
                    key={pill}
                    style={{
                      fontSize: 10.5,
                      fontWeight: 600,
                      color: token.colorTextSecondary,
                      background: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      borderRadius: 6,
                      padding: '1px 7px',
                    }}
                  >
                    {pill}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>

        {isInventoryMode && viewMode === 'matrix' ? (
          <Table
            size="small"
            bordered
            loading={isLoading}
            dataSource={timePhasedPlan.matrixRows}
            rowKey="itemCode"
            pagination={false}
            scroll={{
              x: 1100 + timePhasedPlan.shipmentMilestones.length * 480,
            }}
            columns={matrixColumns}
          />
        ) : (
          <Table
            size="small"
            loading={isLoading}
            dataSource={rows}
            rowKey="itemCode"
            pagination={false}
            tableLayout="auto"
            scroll={{ x: 'max-content' }}
            columns={summaryColumns}
          />
        )}
      </Card>

      <Modal title="WhatsApp Preview" open={Boolean(whatsAppPreview)} onCancel={() => setWhatsAppPreview('')}
        onOk={() => window.open(buildWhatsAppShareUrl(whatsAppPreview), '_blank', 'noopener,noreferrer')}
        okText="Open WhatsApp" cancelText="Close">
        <Input.TextArea readOnly value={whatsAppPreview} autoSize={{ minRows: 6, maxRows: 16 }} />
      </Modal>

      {/* Inline Shipment ETA / File # Quick-Edit Drawer */}
      <Drawer
        title="Manage Incoming Shipments (ETA & File Number)"
        width={480}
        open={shipmentDrawerOpen}
        onClose={() => setShipmentDrawerOpen(false)}
        extra={
          <Button type="primary" disabled={!canCreatePo} loading={savingShipmentUpdate} onClick={handleSaveShipmentMilestone}>
            Save Update
          </Button>
        }
      >
        {canViewPr && (
          <Card size="small" title="Import Requisitions" style={{ marginBottom: token.marginMD }}>
            {importRequisitionsError ? (
              <Alert type="error" showIcon message="Could not load import requisitions." />
            ) : (
              <Table
                size="small"
                rowKey="id"
                loading={importRequisitionsLoading}
                dataSource={importRequisitions}
                pagination={importRequisitions.length > 5 ? { pageSize: 5, size: 'small' } : false}
                locale={{ emptyText: 'No import requisitions yet.' }}
                columns={[
                  {
                    title: 'Requisition',
                    dataIndex: 'requisitionCode',
                    render: (code: string, pr: ShipmentRequisition) => (
                      <div>
                        <Button type="link" style={{ padding: 0 }} onClick={() => {
                          const state: PlannerProcurementRouteState = { plannerRequisitionCode: code };
                          navigate('/procurement/requisitions', { state });
                        }}>{code}</Button>
                        {pr.title && <div>{pr.title}</div>}
                      </div>
                    ),
                  },
                  { title: 'Status', dataIndex: 'status', render: (status: string) =>
                    status.toLowerCase().replace(/(^|_)([a-z])/g, (_, separator, letter) => `${separator ? ' ' : ''}${letter.toUpperCase()}`) },
                ]}
              />
            )}
          </Card>
        )}
        <Form form={shipmentForm} layout="vertical" disabled={!canCreatePo}>
          <Form.Item
            name="poId"
            label="Select Open Import Purchase Order"
            rules={[{ required: true, message: 'Please select a Purchase Order' }]}
          >
            <Select
              placeholder="Choose open import PO"
              onChange={(poId) => {
                const found = timePhasedPlan.manageableShipments.find((m: any) => m.poId === poId);
                if (found) {
                  setEditingMilestone(found);
                  shipmentForm.setFieldsValue({
                    fileNumber: found.lcTtNumber || found.fileNumber || found.poNumber,
                    etaDate: found.etaDate ? dayjs(found.etaDate) : undefined,
                    stage: found.importStage || 'READY_TO_SHIP',
                  });
                }
              }}
              options={timePhasedPlan.manageableShipments.map((m: any) => ({
                value: m.poId,
                label: `${m.poNumber} — ${m.vendorName} (${formatQuantity(m.totalShipmentQtyGrs)})`,
              }))}
            />
          </Form.Item>

          {editingMilestone && (
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 6,
                border: `1px solid ${token.colorBorderSecondary}`,
                background: token.colorFillAlter,
                marginBottom: 16,
                fontSize: 12,
              }}
            >
              <div style={{ fontWeight: 700, color: token.colorText }}>
                Vendor: {editingMilestone.vendorName}
              </div>
              <div style={{ color: token.colorTextSecondary, marginTop: 2 }}>
                PO Code: <strong>{editingMilestone.poNumber}</strong> · Open Qty:{' '}
                <strong>{formatQuantity(editingMilestone.totalShipmentQtyGrs)}</strong>
              </div>
            </div>
          )}

          <Form.Item
            name="fileNumber"
            label="Import File # / LC-TT Reference (e.g. File 12/27)"
            rules={[{ required: true, message: 'Please enter File # or LC reference' }]}
          >
            <Input placeholder="e.g. File 12/27 or LC-2026-09" />
          </Form.Item>

          <Form.Item
            name="etaDate"
            label="Expected Arrival Date (ETA)"
            rules={[{ required: true, message: 'Please select ETA date' }]}
          >
            <DatePicker style={{ width: '100%' }} format="YYYY-MM-DD" />
          </Form.Item>

          <Form.Item name="stage" label="Current Shipment Stage">
            <Select options={IMPORT_STAGE_OPTIONS} />
          </Form.Item>

          <Form.Item name="remarks" label="Revision Remarks / Notes">
            <Input.TextArea rows={3} placeholder="Reason for ETA update or shipment notes..." />
          </Form.Item>
        </Form>
      </Drawer>

      {/* Hybrid 4-Month Advance Lead-Time & Monthly Usage Planning Parameters Modal */}
      <Modal
        centered
        width={screens.md ? (isPe ? 'min(1180px, 95vw)' : 960) : '95vw'}
        title={
          <Space size={8}>
            <SlidersOutlined style={{ color: token.colorPrimary }} />
            <span>Import Lead-Time &amp; Monthly Usage Planning Parameters</span>
          </Space>
        }
        open={planningDrawerOpen}
        onCancel={() => setPlanningDrawerOpen(false)}
        footer={[
          <Button key="close" onClick={() => setPlanningDrawerOpen(false)}>
            Close
          </Button>,
          <Button
            key="save-all"
            type="primary"
            loading={savingAllPlanning}
            disabled={rows.every((r: any) => !r.itemId || !canEditItem(r))}
            onClick={async () => {
              const validRows = rows.filter((r: any) => Boolean(r.itemId) && canEditItem(r));
              if (validRows.length === 0) return;
              setSavingAllPlanning(true);
              try {
                await Promise.all(validRows.map(savePlanning));
                message.success(`Saved planning parameters for all ${validRows.length} ${material} items`);
                if (!isControlled) fetchLive();
              } catch (err: any) {
                message.error(err?.response?.data?.message || err?.message || 'Failed to save planning parameters');
              } finally {
                setSavingAllPlanning(false);
              }
            }}
          >
            Save All Parameters
          </Button>,
        ]}
      >
        {isPe && (
          <style>{`
            .pe-usage-mode {
              display: inline-flex;
              gap: ${token.marginXXS}px;
              padding: ${token.paddingXXS}px;
              background: ${token.colorFillAlter};
              border: 1px solid ${token.colorBorder};
              border-radius: 22px;
            }
            .pe-usage-mode > button {
              padding: 0 ${token.paddingSM}px;
              font: inherit;
              font-size: ${token.fontSizeSM}px;
              font-weight: 600;
              line-height: ${token.controlHeightSM - 2}px;
              color: ${token.colorText};
              background: ${token.colorBgContainer};
              border: 1px solid ${token.colorBorder};
              border-radius: 999px;
              cursor: pointer;
            }
            .pe-usage-mode > button[aria-pressed="true"] {
              font-weight: 700;
              color: ${token.colorTextLightSolid};
              background: ${token.colorPrimary};
              border-color: ${token.colorPrimary};
              box-shadow: ${token.boxShadowSecondary};
            }
            .pe-usage-mode > button[aria-pressed="false"]:not(:disabled):hover {
              color: ${token.colorPrimaryText};
              background: ${token.colorPrimaryBg};
              border-color: ${token.colorPrimaryHover};
            }
            .pe-usage-mode > button:focus-visible { outline: 2px solid ${token.colorPrimary}; outline-offset: 2px; }
            .pe-usage-mode > button:disabled { cursor: not-allowed; opacity: 0.6; }
          `}</style>
        )}
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 14, borderRadius: token.borderRadiusLG }}
          message="How 4-Month Advance Lead-Time Planning Works"
          description={
            <span style={{ fontSize: 12.5 }}>
              {isPe ? 'Auto uses the higher of the store issue and Spiral production averages over the last 90 days. The sales average is cable dispatched in the same period, for comparison only. Manual uses the monthly figure you enter. Save the row to keep a change.'
                : 'Manual usage overrides the automatic rolling three-month sales average.'} <strong>Lead Time + Safety Buffer</strong> sets your target survival horizon,
              recalculating <strong>Coverage Months</strong>, <strong>Projected Stockout Date</strong>, and{' '}
              <strong>Order Today ({unit})</strong> live.
            </span>
          }
        />
        <Table
          size="small"
          scroll={{ x: isPe ? 1100 : 840 }}
          rowKey={(r: any) => r.itemId || r.itemCode}
          pagination={false}
          dataSource={rows}
          columns={[
            {
              title: `${material} Item`,
              key: 'item',
              width: isPe ? 340 : 215,
              render: (_: any, r: any) => {
                const isManual = r.usageSource === 'MANUAL';
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <Space size={6}>
                      <span style={{ fontWeight: 700, fontSize: 12.5, color: token.colorText }}>{r.itemName}</span>
                      <PlannerTag color={isManual ? 'purple' : 'default'} style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>
                        {isManual ? 'Manual' : 'Auto'}
                      </PlannerTag>
                    </Space>
                    <div style={{ fontSize: 11, color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
                      {r.itemCode}
                      {!isPe && <> · Auto 3M Avg: <strong>{formatQuantity(Number(r.monthlyAvgConsumption || 0), r)}</strong> per month</>}
                    </div>
                    {isPe && renderUsageAverages(r)}
                  </div>
                );
              },
            },
            {
              title: isPe ? 'Monthly Usage (M / Month)' : `Manual Usage (${unit} / Month)`,
              key: 'manualUsage',
              width: isPe ? 200 : 155,
              render: (_: any, r: any) => {
                const isManual = r.usageSource === 'MANUAL';
                const usage = Number(r.effectiveMonthlyUsage || 0);
                const belowAuto = isPe && isManual && usage < roundToTwoDecimals(Number(r.monthlyAvgConsumption || 0));
                const preview = formatSecondaryKg(usage, { gramsPerMeter: r.gramsPerMeterEdit });
                const input = (
                  <InputNumber
                    min={0}
                    precision={2}
                    step={0.01}
                    formatter={formatNumberInputWithCommas}
                    aria-label={`Manual monthly usage for ${r.itemCode}`}
                    placeholder={isPe ? formatDecimal(Number(r.monthlyAvgConsumption || 0), 2) : 'Auto (3M Avg)'}
                    style={{ width: '100%' }}
                    value={r.manualMonthlyUsageGrs ?? null}
                    disabled={!canEditItem(r)}
                    onChange={(val) => setManualUsage(r, val == null ? null : roundToTwoDecimals(Number(val)))}
                  />
                );
                if (!isPe) return input;
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: token.marginXXS }}>
                    {renderUsageMode(r)}
                    {input}
                    <span style={{ fontSize: 11, color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
                      {preview ? `${preview} per month` : 'Enter grams per meter to see KG'}
                    </span>
                    {belowAuto && (
                      <span style={{ fontSize: 11, color: token.colorWarningText }}>Below the Auto average. Orders may be too low.</span>
                    )}
                    {r.manualMonthlyUsageGrs !== r.savedMonthlyForecast && (
                      <span style={{ fontSize: 11, fontWeight: 600, color: token.colorPrimaryText }}>Not saved yet</span>
                    )}
                  </div>
                );
              },
            },
            ...(isPe ? [{
              title: 'Grams per Meter',
              key: 'grams',
              width: 120,
              render: (_: unknown, row: any) => (
                <InputNumber min={0.000001} max={999999999} precision={2} step={0.01}
                  value={row.gramsPerMeterEdit} disabled={!canEditItem(row)} style={{ width: '100%' }}
                  onChange={(value) => setPlanningEdits((previous) => ({
                    ...previous,
                    [row.itemId]: {
                      ...(previous[row.itemId] ?? { manualMonthlyUsageGrs: row.manualMonthlyUsageGrs,
                        importLeadTimeMonths: row.importLeadTimeMonths, safetyBufferMonths: row.safetyBufferMonths }),
                      gramsPerMeter: value,
                    },
                  }))} />
              ),
            }] : []),
            {
              title: 'Lead (Months)',
              key: 'lead',
              width: 90,
              align: 'center',
              render: (_: any, r: any) => {
                const key = String(r.itemId || r.itemCode);
                return (
                  <InputNumber
                    min={0.5}
                    max={24}
                    step={0.5}
                    style={{ width: '100%' }}
                    value={r.importLeadTimeMonths}
                    disabled={!canEditItem(r)}
                    onChange={(val) => {
                      setPlanningEdits((prev) => ({
                        ...prev,
                        [key]: {
                          ...prev[key],
                          manualMonthlyUsageGrs:
                            prev[key]?.manualMonthlyUsageGrs !== undefined
                              ? prev[key].manualMonthlyUsageGrs
                              : r.manualMonthlyUsageGrs ?? null,
                          importLeadTimeMonths: Number(val || 4),
                          safetyBufferMonths: prev[key]?.safetyBufferMonths ?? Number(r.safetyBufferMonths ?? 1),
                        },
                      }));
                    }}
                  />
                );
              },
            },
            {
              title: 'Buffer (Mo)',
              key: 'buffer',
              width: 90,
              align: 'center',
              render: (_: any, r: any) => {
                const key = String(r.itemId || r.itemCode);
                return (
                  <InputNumber
                    min={0}
                    max={12}
                    step={0.5}
                    style={{ width: '100%' }}
                    value={r.safetyBufferMonths}
                    disabled={!canEditItem(r)}
                    onChange={(val) => {
                      setPlanningEdits((prev) => ({
                        ...prev,
                        [key]: {
                          ...prev[key],
                          manualMonthlyUsageGrs:
                            prev[key]?.manualMonthlyUsageGrs !== undefined
                              ? prev[key].manualMonthlyUsageGrs
                              : r.manualMonthlyUsageGrs ?? null,
                          importLeadTimeMonths: prev[key]?.importLeadTimeMonths ?? Number(r.importLeadTimeMonths ?? 4),
                          safetyBufferMonths: Number(val ?? 1),
                        },
                      }));
                    }}
                  />
                );
              },
            },
            {
              title: 'Coverage & Stockout',
              key: 'coverage',
              width: 155,
              align: 'center',
              render: (_: any, r: any) => {
                const cov = Number(r.coverageMonths ?? 999);
                const leadM = Number(r.importLeadTimeMonths ?? 4);
                const isAtRisk = cov < leadM;
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                    <PlannerTag color={isAtRisk ? 'red' : 'green'} style={{ margin: 0, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                      {cov >= 999 ? '999M Safe' : `${cov.toFixed(1)}M ${isAtRisk ? 'Risk' : 'Safe'}`}
                    </PlannerTag>
                    <span style={{ fontSize: 10.5, color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
                      Out: {r.projectedStockoutDate ? dayjs(r.projectedStockoutDate).format('DD MMM YY') : '—'}
                    </span>
                  </div>
                );
              },
            },
            {
              title: 'Order Today',
              key: 'orderToday',
              width: 115,
              align: 'right',
              render: (_: any, r: any) => {
                const qty = Number(r.orderTodayQty || 0);
                return (
                  <span
                    style={{
                      fontWeight: 700,
                      fontSize: 12.5,
                      fontVariantNumeric: 'tabular-nums',
                      color: qty > 0 ? token.colorError : token.colorSuccess,
                    }}
                  >
                    {formatQuantity(qty, r)}
                  </span>
                );
              },
            },
            {
              title: 'Action',
              key: 'save',
              width: 80,
              align: 'center',
              render: (_: any, r: any) => (
                <Button
                  size="small"
                  type="primary"
                  loading={savingPlanningId === r.itemId}
                  disabled={!r.itemId || savingAllPlanning || !canEditItem(r)}
                  onClick={async () => {
                    if (!r.itemId) return;
                    setSavingPlanningId(r.itemId);
                    try {
                      await savePlanning(r);
                      message.success(`Saved planning config for ${r.itemCode}`);
                      if (!isControlled) fetchLive();
                    } catch (err: any) {
                      message.error(err?.response?.data?.message || err?.message || 'Failed to save planning config');
                    } finally {
                      setSavingPlanningId(null);
                    }
                  }}
                >
                  Save
                </Button>
              ),
            },
          ]}
        />
      </Modal>
    </>
  );
};

export default NippleDemandStockBalanceCard;
