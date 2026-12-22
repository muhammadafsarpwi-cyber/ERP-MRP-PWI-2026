import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { getCompanyName } from '../../utils/companyProfile';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Alert, Descriptions, Table, Button, Form, Input, Select, App, Modal,
  Row, Col, Tooltip, Tag, Badge, Popover, Progress, Spin, theme,
} from 'antd';
import {
  PlusOutlined, EditOutlined, SearchOutlined, EyeOutlined, EyeInvisibleOutlined, CheckOutlined,
  CarOutlined, InboxOutlined, StopOutlined, ReloadOutlined, FileExcelOutlined,
  PrinterOutlined, FilterOutlined, CloseCircleOutlined, UserOutlined,
  CalendarOutlined, NumberOutlined, ShopOutlined, FileTextOutlined,
  BranchesOutlined, SafetyCertificateOutlined, ApartmentOutlined, WarningFilled,
  CloseOutlined, ClearOutlined, DeleteOutlined, CheckCircleOutlined,
  LoadingOutlined, WarningOutlined, RollbackOutlined, WhatsAppOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import SocPackedBatchPicker, { useSocPackedBatches } from '../../components/sales/SocPackedBatchPicker';
import {
  type BatchLine,
  batchScopeOf,
  batchTagText,
  findBatchIssues,
  lineBatchKey,
  lineBatchScope,
  lineBatchTag,
  orderLineKeyOf,
  parseBatchTag,
  scopesNeedingBatch,
  stripBatchTag,
} from '../../components/sales/socPackedBatches.util';
import { AdminOverrideBanner } from '../../components/shared/AdminOverrideNotice';
import { formatDecimal, formatSmartCurrency } from '../../utils/numberFormat';
import { ERPLineItems, ERPLine, DraggableResizableModal, PreConfirmVerificationCard, TableColumnSelector, useColumnVisibility } from '../../components/shared';
import { resolveEffectiveTaxPercent, summarizeLinesTaxVerification } from '../../utils/salesTaxVerification';
import { matchesTabRefresh, TAB_REFRESH_EVENT, tabSessionCache, triggerTabRefresh } from '../../services/tabSessionCache';
import {
  getLookupsSnapshot,
  prefetchAllLookups,
  fetchCachedCustomers,
} from '../../services/lookupsCache';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import { usePermission } from '../../hooks/usePermission';
import dayjs from 'dayjs';
import isSameOrBefore from 'dayjs/plugin/isSameOrBefore';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import './SalesInvoiceManagement.css';
import { printDeliveryNoteDocument, printTableList, printGatePassDocument } from '../../utils/printTemplates';
import {
  PackingStylesBySoc,
  collectDeliverySocs,
  formatPackingStyle,
  loadPackingStylesForSocs,
  lookupLinePackingStyles,
  withPackingStyleText,
} from '../../utils/packingStyles';
import {
  SOC_PACKING_SHORTFALL,
  MIN_PACKING_OVERRIDE_REASON,
  SocPackingAvailability,
  findLinePackingShortfalls,
  isSuperAdminUser,
  lineRequestedGrs,
  linePackingPosition,
  lineSocNo,
  loadSocPackingAvailability,
} from '../../utils/socPackingGate';

/** Ready packing style of a SOC item (FGR Available), for the Delivery Note line picker. */
interface ReadyPackingStyle {
  packingStyle: string;
  readyCartons: number;
  readyQty: number;
  uom: string;
}

/** SOC + item a delivery line's packing style belongs to ('' when the line has neither). */
const packingStyleScopeOf = (line: any): string => {
  const soc = lineSocNo(line);
  return soc && line?.itemId ? `${soc.toUpperCase()}__${line.itemId}` : '';
};

/** The line's chosen packing style, ignored once its SOC or item changed. */
const chosenPackingStyleOf = (line: any): string => {
  const style = String(line?.packingStyle || '').trim();
  if (!style) return '';
  return line?.packingStyleFor && line.packingStyleFor !== packingStyleScopeOf(line) ? '' : style;
};
import {
  openWhatsAppWithTemplate,
} from '../../utils/whatsappTemplateRenderer';

/** Delivery Note statuses whose goods have left stock (DISPATCHED is treated exactly like SHIPPED). */
const DISPATCHED_DN_STATUSES = new Set(['CONFIRMED', 'DELIVERED', 'SHIPPED', 'DISPATCHED']);
/** Backend error code: a delivery would dispatch more than the SOC ordered quantity still open. */
const SOC_OVER_DISPATCH = 'SOC_OVER_DISPATCH';
/** Minimum length of an Administrator reason (matches the backend). */
const MIN_ADMIN_REASON_LENGTH = 10;

dayjs.extend(isSameOrBefore);
dayjs.extend(isSameOrAfter);

interface SalesDelivery {
  id: string;
  deliveryNumber: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  createdByName?: string | null;
  updatedByName?: string | null;
  salesOrderId: string;
  salesOrderNumber?: string;
  customerPo?: string | null;
  salesOrder?: {
    id?: string;
    orderNumber?: string;
    customerPo?: string | null;
    divisionId?: string;
    division?: { id?: string; name?: string; divisionCode?: string };
    section?: { id?: string; name?: string; sectionCode?: string };
    items?: any[];
  };
  divisionId?: string;
  divisionCode?: string | null;
  divisionName?: string;
  sectionName?: string;
  customerId: string;
  companyName?: string;
  deliveryDate: string;
  expectedDate: string;
  warehouseId: string;
  shipToAddress?: string;
  carrier: string;
  trackingNumber: string;
  gatePassNumber?: string | null;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  status: string;
  stockPostingVerified?: boolean;
  stockPostingPending?: boolean;
  notes?: string;
  lines?: any[];
  primaryUom?: string;
  primaryPackagingUnit?: string;
  totalDispatchQuantity?: number;
  totalDispatchCartons?: number;
  totalOrderQuantity?: number;
  totalOrderCartons?: number;
  totalPreviousQuantity?: number;
  totalPreviousCartons?: number;
  totalDeliveredQuantity?: number;
  totalDeliveredCartons?: number;
  totalBalanceQuantity?: number;
  totalBalanceCartons?: number;
  completionPercent?: number;
  isCompleted?: boolean;
  salesOrderNumbers?: string[];
  salesOrdersSummary?: any[];
  itemsSummary?: Array<{
    itemId?: string;
    itemCode?: string;
    itemName?: string;
    socNumber?: string;
    orderedQuantity: number;
    orderedCartons: number;
    previousDispatchedQuantity?: number;
    previousDispatchedCartons?: number;
    dispatchedQuantity: number;
    dispatchedCartons: number;
    totalShippedQuantity: number;
    totalShippedCartons: number;
    balanceQuantity: number;
    balanceCartons: number;
    completionPercent?: number;
    isCompleted: boolean;
    uom?: string;
    packagingUnit?: string;
    packagingSize?: number;
  }>;
  relatedInvoices?: Array<{
    id: string;
    invoiceNumber?: string;
    invoiceNo?: string;
    invoiceDate: string;
    status: string;
    totalAmount: number;
    paidAmount?: number;
  }>;
  invoicedInvoice?: {
    id: string;
    invoiceNo: string;
    status: string;
    totalAmount: number;
    balance: number;
  } | null;
  invoicedInvoiceNo?: string | null;
  isInvoiced?: boolean;
}

interface DeliveryActionConfirmState {
  visible: boolean;
  actionKey: 'view' | 'print_challan' | 'gate_pass' | 'edit' | 'ship' | 'deliver' | 'confirm' | 'invoice' | 'cancel' | 'restore' | 'delete' | string;
  title: string;
  actionBadge: string;
  badgeBg: string;
  badgeColor: string;
  icon: React.ReactNode;
  iconBg: string;
  iconColor: string;
  record: SalesDelivery | null;
  question: string;
  description: string;
  impactDetails: string[];
  confirmBtnText: string;
  confirmBtnColor: string;
  isDanger?: boolean;
  loading: boolean;
  loadingStep?: string;
  completed?: boolean;
  successMessage?: string;
  errorMessage?: string | null;
}

const initialConfirmModalState: DeliveryActionConfirmState = {
  visible: false,
  actionKey: 'view',
  title: '',
  actionBadge: '',
  badgeBg: '',
  badgeColor: '',
  icon: null,
  iconBg: '',
  iconColor: '',
  record: null,
  question: '',
  description: '',
  impactDetails: [],
  confirmBtnText: 'Confirm',
  confirmBtnColor: '#2563eb',
  isDanger: false,
  loading: false,
  loadingStep: '',
  completed: false,
  successMessage: '',
  errorMessage: null,
};

const LEGACY_DELIVERIES_CACHE_KEY = '/sales/deliveries';
const LEGACY_ORDERS_MODAL_CACHE_KEY = '/sales/deliveries:sales-orders';
const SALES_DELIVERIES_CACHE_KEY = '/sales/deliveries:v4';
const SALES_ORDERS_MODAL_CACHE_KEY = '/sales/deliveries:sales-orders:v2';

const DELIVERY_STAGES = ['ALL', 'DRAFT', 'CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED'] as const;
type DeliveryStage = typeof DELIVERY_STAGES[number];
const deliveryStatus = (status?: string) => (status || '').trim().toUpperCase();
// DELIVERED is final: it never offers a workflow action again.
const legacyConfirmableDeliveryStatuses = new Set(['SHIPPED', 'DISPATCHED']);
const needsDeliveryConfirmation = (delivery: SalesDelivery) => {
  const status = deliveryStatus(delivery.status);
  if (status === 'DRAFT') return delivery.stockPostingVerified !== true;
  return legacyConfirmableDeliveryStatuses.has(status) &&
    (delivery.stockPostingVerified === false || (delivery.stockPostingVerified === undefined && delivery.stockPostingPending === true));
};
/** Stock-out is missing or does not match the lines of a delivery that should already have posted it. */
const needsStockReconcile = (delivery: SalesDelivery) =>
  ['CONFIRMED', 'SHIPPED', 'DISPATCHED'].includes(deliveryStatus(delivery.status)) && delivery.stockPostingVerified === false;
const isDeliveryInvoiced = (delivery: SalesDelivery) =>
  Boolean(delivery.isInvoiced || delivery.invoicedInvoiceNo || delivery.invoicedInvoice?.invoiceNo);
const deliveryAuditTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatDeliveryUpdater(delivery: SalesDelivery): string {
  const name = delivery.updatedByName?.trim();
  const updatedAt = Date.parse(delivery.updatedAt || '');
  const createdAt = Date.parse(delivery.createdAt || '');
  if (!name || !Number.isFinite(updatedAt) || updatedAt <= createdAt) return '—';
  return `${name} · ${deliveryAuditTime.format(updatedAt)} PKT`;
}

const normalizeSalesUomCode = (raw?: string | null): string => {
  const upper = String(raw || '').toUpperCase().trim();
  if (!upper) return '';
  if (['M', 'MTR', 'METER', 'METRE', 'METERS', 'METRES'].includes(upper)) return 'M';
  if (['GRS', 'GROSS'].includes(upper)) return 'GRS';
  if (['KG', 'KGS', 'KILOGRAM', 'KILOGRAMS'].includes(upper)) return 'KG';
  if (['PC', 'PCS', 'PIECE', 'PIECES'].includes(upper)) return 'PCS';
  if (['COIL', 'COILS'].includes(upper)) return 'COILS';
  if (['CTN', 'CARTON', 'CARTONS'].includes(upper)) return 'CTN';
  if (['SET', 'SETS'].includes(upper)) return 'SET';
  if (['ROLL', 'ROLLS'].includes(upper)) return 'ROLL';
  return upper;
};

const isMeterUomCode = (uom?: string | null): boolean => normalizeSalesUomCode(uom) === 'M';

const resolveDivisionDefaultUom = (divisionCode?: string | null, divisionName?: string | null): string => {
  const divHint = `${divisionCode || ''} ${divisionName || ''}`.trim();
  if (/DIV-002|CCD|CABLE/i.test(divHint)) return 'M';
  if (/DIV-003|WRD|WIRE/i.test(divHint)) return 'KG';
  return 'GRS';
};

const formatPkgUnitLabel = (rawPkgUnit?: string | null, uomCode?: string, singular?: boolean): string => {
  const raw = String(rawPkgUnit || '').trim();
  if (/^(ctn|carton|cartons)$/i.test(raw)) return singular ? 'Carton' : 'CTN';
  if (/^(coil|coils)$/i.test(raw)) return singular ? 'Coil' : 'Coils';
  if (/^(roll|rolls)$/i.test(raw)) return singular ? 'Roll' : 'Rolls';
  if (/^(bag|bags)$/i.test(raw)) return singular ? 'Bag' : 'Bags';
  if (/^(bundle|bundles)$/i.test(raw)) return singular ? 'Bundle' : 'Bundles';
  if (raw) return raw;
  const normUom = normalizeSalesUomCode(uomCode);
  if (normUom === 'M' || normUom === 'KG') return singular ? 'Coil' : 'Coils';
  return singular ? 'Carton' : 'CTN';
};

const formatQtyClean = (val?: number | null): string => {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n - Math.round(n)) < 0.005) {
    return Math.round(n).toLocaleString('en-US');
  }
  return Number(n.toFixed(2)).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
};

const resolveDeliveryUnits = (
  record: Partial<SalesDelivery> | null | undefined,
  divisionsList: Array<{ id: string; divisionCode: string; name: string }>,
  singularPkg = false,
): { uom: string; pkgUnit: string; defaultPkgSize: number } => {
  const divId = record?.divisionId || record?.salesOrder?.divisionId || record?.salesOrder?.division?.id;
  const matchedDiv = divId ? divisionsList.find((d) => d.id === divId) : undefined;
  const divCode = record?.divisionCode || record?.salesOrder?.division?.divisionCode || matchedDiv?.divisionCode;
  const divName = record?.divisionName || record?.salesOrder?.division?.name || matchedDiv?.name;

  const firstSummary = (record?.itemsSummary || []).find((i) => Boolean(i?.uom || i?.packagingUnit));
  const firstLine = (record?.lines || []).find((l: any) => Boolean(l));

  const resolvedUom =
    normalizeSalesUomCode(record?.primaryUom) ||
    normalizeSalesUomCode(firstSummary?.uom) ||
    normalizeSalesUomCode(
      firstLine?.uom?.code ||
        firstLine?.uomCode ||
        firstLine?.item?.salesUom?.code ||
        firstLine?.item?.baseUom?.code,
    ) ||
    resolveDivisionDefaultUom(divCode, divName);

  const rawPkg =
    record?.primaryPackagingUnit ||
    firstSummary?.packagingUnit ||
    firstLine?.packagingUnit ||
    firstLine?.item?.packagingUnit ||
    null;

  const pkgUnit = formatPkgUnitLabel(rawPkg, resolvedUom, singularPkg);
  const explicitSize = Number(firstSummary?.packagingSize || firstLine?.packagingSize || firstLine?.item?.packagingSize) || 0;
  const defaultPkgSize =
    explicitSize > 1
      ? explicitSize
      : resolvedUom === 'M'
        ? 250
        : resolvedUom === 'KG'
          ? 1
          : 10;

  return { uom: resolvedUom, pkgUnit, defaultPkgSize };
};

const computeDeliveryQuantities = (
  record: SalesDelivery,
  divisionsList: Array<{ id: string; divisionCode: string; name: string }>,
) => {
  const units = resolveDeliveryUnits(record, divisionsList);
  const scaleCtn = (qty: number, explicitCtn?: number | null): number => {
    if (explicitCtn !== undefined && explicitCtn !== null && Number.isFinite(Number(explicitCtn))) {
      return Number(explicitCtn);
    }
    if (units.defaultPkgSize > 1) {
      return Number((qty / units.defaultPkgSize).toFixed(2));
    }
    return Number(qty.toFixed(2));
  };

  const dispQty = Number(record.totalDispatchQuantity ?? 0);
  const dispCtn = scaleCtn(dispQty, record.totalDispatchCartons);
  const orderQty = Number(record.totalOrderQuantity ?? 0);
  const orderCtn = scaleCtn(orderQty, record.totalOrderCartons);
  const balQty = Number(record.totalBalanceQuantity ?? (orderQty > 0 ? Math.max(0, orderQty - dispQty) : 0));
  const balCtn = scaleCtn(balQty, record.totalBalanceCartons);
  const cumQty = Number(
    record.totalDeliveredQuantity ?? (orderQty > 0 ? Math.max(0, orderQty - balQty) : dispQty),
  );
  const cumCtn = scaleCtn(cumQty, record.totalDeliveredCartons);
  const prevQty = Number(record.totalPreviousQuantity ?? Math.max(0, cumQty - dispQty));
  const prevCtn = scaleCtn(prevQty, record.totalPreviousCartons);
  const isDone = Boolean(record.isCompleted) || (orderQty > 0 && balQty <= 0.001);
  const pct =
    record.completionPercent != null
      ? Number(record.completionPercent)
      : orderQty > 0
        ? Math.min(100, Math.round((cumQty / orderQty) * 100))
        : 100;

  return {
    ...units,
    orderQty,
    orderCtn,
    prevQty,
    prevCtn,
    dispQty,
    dispCtn,
    cumQty,
    cumCtn,
    balQty,
    balCtn,
    isDone,
    pct,
  };
};

interface NormalizedSocOrderItem {
  itemId?: string;
  itemCode?: string;
  itemName?: string;
  quantity: number;
  uomCode: string;
  packagingSize: number;
  packagingUnit: string;
  packageQuantity: number;
}

interface NormalizedSocOrderMeta {
  id?: string;
  orderNumber?: string;
  customerPo?: string | null;
  divisionCode?: string | null;
  divisionName?: string | null;
  items: NormalizedSocOrderItem[];
}

const roundDelivery2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

/** SOC-2026-5832 and SOC-2026-05832 are the same order (matches backend normalizeSoc). */
const normalizeSocKey = (raw?: string | null): string =>
  String(raw ?? '').toUpperCase().replace(/\s+/g, '').replace(/-0+(\d)/g, '-$1');

const inferCleanPackagingSize = (
  rawSize: any,
  uomCode: string,
  itemName?: string | null,
  qty?: number,
  explicitPkgCount?: any,
): number => {
  const numericSize = Number(rawSize);
  if (Number.isFinite(numericSize) && numericSize > 1) return numericSize;
  const q = Number(qty) || 0;
  const exp = Number(explicitPkgCount);
  if (q > 0 && Number.isFinite(exp) && exp > 0) {
    // Guard against legacy /10 carton bug on meter cable items
    const looksLikeLegacyDiv10 = uomCode === 'M' && q >= 50 && Math.abs(exp - q / 10) < 0.02;
    if (!looksLikeLegacyDiv10) {
      const ratio = q / exp;
      if (ratio > 1.01) return Math.round(ratio * 1000) / 1000;
    }
  }
  if (uomCode === 'M') {
    const lower = String(itemName || '').toLowerCase();
    return lower.includes('5 mm') || lower.includes('6 mm') ? 500 : 250;
  }
  if (uomCode === 'KG') return 1;
  return 10;
};

const calcCleanPackageCount = (
  qty: number,
  pkgSize: number,
  uomCode: string,
  explicitPkg?: any,
): number => {
  const q = Number(qty) || 0;
  if (q <= 0) return 0;
  if (pkgSize > 1) return roundDelivery2(q / pkgSize);
  const exp = Number(explicitPkg);
  if (Number.isFinite(exp) && exp > 0) {
    const looksLikeLegacyDiv10 = uomCode === 'M' && q >= 50 && Math.abs(exp - q / 10) < 0.02;
    if (!looksLikeLegacyDiv10) return roundDelivery2(exp);
  }
  if (uomCode === 'GRS') return roundDelivery2(q / 10);
  return roundDelivery2(q);
};

/**
 * WhatsApp packaging breakdown for a Delivery Challan, computed per line from
 * each item's own pack size (e.g. 12 Coils × 250 M = 3,000 M) — the same
 * breakdown the invoice description carries — never from an aggregate guess.
 */
const buildDeliveryWhatsAppPackaging = (
  record: SalesDelivery,
  divisionsList: Array<{ id: string; divisionCode: string; name: string }>,
  fallbackUom: string,
): { itemLines: string; packagingLabel: string; totalPackages: string } => {
  const divId = record.divisionId || record.salesOrder?.divisionId || record.salesOrder?.division?.id;
  const matchedDiv = divId ? divisionsList.find((d) => d.id === divId) : undefined;
  const divHint = `${record.divisionCode || record.salesOrder?.division?.divisionCode || matchedDiv?.divisionCode || ''} ${
    record.divisionName || record.salesOrder?.division?.name || matchedDiv?.name || ''
  }`;
  const isCcd = /DIV-002|CCD|CONTROL\s*CABLE|CABLE/i.test(divHint);
  const isSpoke = /SPOKE|SPD|SPI|DIV-001/i.test(divHint);

  const srcLines: any[] = Array.isArray(record.lines) ? record.lines : [];
  const findSrcLine = (itemId?: string) => (itemId ? srcLines.find((l) => (l?.itemId || l?.item?.id) === itemId) : undefined);

  type PkgRow = { label: string; qty: number; uom: string; pkgCount: number; pkgSize: number; pkgUnit: string };
  const rows: PkgRow[] =
    Array.isArray(record.itemsSummary) && record.itemsSummary.length > 0
      ? record.itemsSummary.map((it) => {
          const src = findSrcLine(it.itemId);
          const uom = normalizeSalesUomCode(it.uom || src?.uom?.code || src?.uomCode) || fallbackUom;
          const qty = Number(it.dispatchedQuantity || 0);
          const rawSize = it.packagingSize || src?.packagingSize || src?.item?.packagingSize;
          // Meter cable: trust the item's pack size, never back-solve it from a cached carton total.
          const pkgSize = inferCleanPackagingSize(rawSize, uom, it.itemName, qty, uom === 'M' ? undefined : it.dispatchedCartons);
          return {
            label: `${it.itemCode || ''} ${it.itemName || 'Item'}`.trim(),
            qty,
            uom,
            pkgSize,
            pkgCount: calcCleanPackageCount(qty, pkgSize, uom, it.dispatchedCartons),
            pkgUnit: formatPkgUnitLabel(it.packagingUnit || src?.packagingUnit || src?.item?.packagingUnit || (isCcd ? 'Coils' : ''), uom),
          };
        })
      : srcLines.map((ln) => {
          const uom = normalizeSalesUomCode(ln.uom?.code || ln.uomCode) || fallbackUom;
          const qty = Number(ln.quantity || 0);
          const name = ln.item?.name || ln.description || 'Item';
          const pkgSize = inferCleanPackagingSize(ln.packagingSize || ln.item?.packagingSize, uom, name, qty, uom === 'M' ? undefined : ln.packageQuantity);
          return {
            label: `${ln.item?.itemCode || ln.itemCode || ''} ${name}`.trim(),
            qty,
            uom,
            pkgSize,
            pkgCount: calcCleanPackageCount(qty, pkgSize, uom, ln.packageQuantity),
            pkgUnit: formatPkgUnitLabel(ln.packagingUnit || ln.item?.packagingUnit || (isCcd ? 'Coils' : ''), uom),
          };
        });

  const itemLines =
    rows.length > 0
      ? rows
          .slice(0, 8)
          .map((r, idx) => {
            const breakdown = r.pkgCount > 0 && r.pkgSize > 1 ? ` (${formatQtyClean(r.pkgCount)} ${r.pkgUnit} × ${formatQtyClean(r.pkgSize)} ${r.uom})` : '';
            return `${idx + 1}. *${r.label}*${breakdown}: ${formatQtyClean(r.qty)} ${r.uom}`;
          })
          .join('\n')
      : 'See Delivery Challan details.';

  const totalCount = roundDelivery2(rows.reduce((s, r) => s + r.pkgCount, 0));
  const packagingLabel = isCcd ? 'Total Coils' : isSpoke ? 'Total Cartons' : 'Total Packages';
  const unitWord = isCcd ? 'Coils' : isSpoke ? 'Cartons' : rows[0]?.pkgUnit || 'Packages';
  return {
    itemLines,
    packagingLabel,
    totalPackages: totalCount > 0 ? `${formatQtyClean(totalCount)} ${unitWord}` : '—',
  };
};

const extractSocTokenFromText = (raw?: string | null): string | undefined => {
  if (!raw) return undefined;
  const bracketMatch = String(raw).match(/\[SOC:\s*([^\]]+)\]/i);
  if (bracketMatch?.[1]) return bracketMatch[1].trim();
  const inlineMatch = String(raw).match(/\bSOC[:\s]+(SOC-[A-Za-z0-9-]+|[A-Za-z0-9-]+)\b/i);
  if (inlineMatch?.[1]) return inlineMatch[1].trim();
  return undefined;
};

/**
 * Computes strict chronological point-in-time cumulative progress per SOC and per item
 * across all non-cancelled deliveries (sorted ascending by deliveryDate, then deliveryNumber),
 * never relying on retroactive final order balances.
 */
const reconcileDeliveriesPointInTime = (
  rawDeliveries: SalesDelivery[],
  salesOrdersList: any[],
  divisionsList: Array<{ id: string; divisionCode: string; name: string }>,
): SalesDelivery[] => {
  if (!Array.isArray(rawDeliveries) || rawDeliveries.length === 0) return [];

  const socOrderByNum = new Map<string, NormalizedSocOrderMeta>();
  const socOrderById = new Map<string, NormalizedSocOrderMeta>();

  const registerSocOrder = (so: any, fallbackDiv?: { divisionCode?: string | null; name?: string | null }) => {
    if (!so) return;
    const orderNum = so.orderNumber ? String(so.orderNumber).trim() : '';
    const soId = so.id ? String(so.id).trim() : '';
    if (!orderNum && !soId) return;

    const existing = (orderNum ? socOrderByNum.get(normalizeSocKey(orderNum)) : undefined) || (soId ? socOrderById.get(soId) : undefined);
    const rawItems = Array.isArray(so.items) ? so.items : [];
    if (existing && existing.items.length > 0 && rawItems.length === 0) return;

    const soDivId = so.divisionId || so.division_id || so.division?.id;
    const matchedDiv = soDivId ? divisionsList.find((d) => d.id === soDivId) : undefined;
    const divCode = so.division?.divisionCode || matchedDiv?.divisionCode || fallbackDiv?.divisionCode || null;
    const divName = so.division?.name || matchedDiv?.name || fallbackDiv?.name || null;
    const defaultDivUom = resolveDivisionDefaultUom(divCode, divName);

    const normalizedItems: NormalizedSocOrderItem[] = rawItems.map((oi: any) => {
      const itemObj = oi.item || {};
      const itemName = oi.itemName || itemObj.name || oi.description || 'Item';
      const uomCode =
        normalizeSalesUomCode(
          oi.uomCode || oi.uom?.code || itemObj.salesUom?.code || itemObj.baseUom?.code,
        ) || defaultDivUom;
      const qty = roundDelivery2(Number(oi.quantity ?? oi.order_qty ?? 0));
      const pkgSize = inferCleanPackagingSize(
        oi.packagingSize ?? itemObj.packagingSize ?? itemObj.packaging_size,
        uomCode,
        itemName,
        qty,
        oi.packageQuantity,
      );
      const pkgUnit = formatPkgUnitLabel(
        oi.packagingUnit ?? itemObj.packagingUnit ?? itemObj.packaging_unit,
        uomCode,
      );
      const pkgQty = calcCleanPackageCount(qty, pkgSize, uomCode, oi.packageQuantity);
      return {
        itemId: oi.itemId || oi.item_id || itemObj.id || undefined,
        itemCode: oi.itemCode || itemObj.itemCode || itemObj.item_code || undefined,
        itemName,
        quantity: qty,
        uomCode,
        packagingSize: pkgSize,
        packagingUnit: pkgUnit,
        packageQuantity: pkgQty,
      };
    });

    const meta: NormalizedSocOrderMeta = {
      id: soId || existing?.id,
      orderNumber: orderNum || existing?.orderNumber,
      customerPo: so.customerPo ?? existing?.customerPo ?? null,
      divisionCode: divCode,
      divisionName: divName,
      items: normalizedItems.length > 0 ? normalizedItems : (existing?.items || []),
    };

    if (orderNum) socOrderByNum.set(normalizeSocKey(orderNum), meta);
    if (soId) socOrderById.set(soId, meta);
  };

  (salesOrdersList || []).forEach((so) => registerSocOrder(so));
  rawDeliveries.forEach((d) => {
    if (d.salesOrder) {
      registerSocOrder(d.salesOrder, { divisionCode: d.divisionCode, name: d.divisionName });
    }
  });

  interface PreparedLine {
    lineIdx: number;
    socKey: string;
    socDisplay: string;
    itemId?: string;
    itemCode?: string;
    itemName: string;
    uomCode: string;
    packagingSize: number;
    packagingUnit: string;
    dispatchedQty: number;
    dispatchedPkg: number;
    fallbackOrderedQty: number;
    fallbackOrderedPkg: number;
    fallbackPrevQty?: number;
  }

  const preparedLinesByDelivery = new Map<string, PreparedLine[]>();
  const headerSocKeyByDelivery = new Map<string, { socKey: string; socDisplay: string }>();

  for (const d of rawDeliveries) {
    const units = resolveDeliveryUnits(d, divisionsList);
    const soFromId = d.salesOrderId ? socOrderById.get(d.salesOrderId) : undefined;
    const rawHeaderSoc =
      d.salesOrder?.orderNumber ||
      soFromId?.orderNumber ||
      (Array.isArray(d.salesOrderNumbers) && d.salesOrderNumbers.length > 0 ? d.salesOrderNumbers[0] : undefined) ||
      (d.salesOrderNumber ? String(d.salesOrderNumber).split(',')[0].trim() : undefined);

    const headerSocDisplay = rawHeaderSoc ? String(rawHeaderSoc).trim() : '';
    const headerSocKey = headerSocDisplay
      ? normalizeSocKey(headerSocDisplay)
      : (d.salesOrderId ? `ID:${d.salesOrderId}` : '');

    if (headerSocKey) {
      headerSocKeyByDelivery.set(d.id, {
        socKey: headerSocKey,
        socDisplay: headerSocDisplay || headerSocKey,
      });
    }

    const rawLines = Array.isArray(d.lines) ? d.lines : [];
    const rawSummary = Array.isArray(d.itemsSummary) ? d.itemsSummary : [];
    const count = Math.max(rawLines.length, rawSummary.length);
    const prepared: PreparedLine[] = [];

    for (let idx = 0; idx < count; idx++) {
      const ln: any = rawLines[idx];
      const sm: any =
        rawSummary[idx] ||
        (ln
          ? rawSummary.find(
              (s) =>
                (ln.itemId && s.itemId === ln.itemId) ||
                (ln.item?.itemCode && s.itemCode === ln.item.itemCode),
            )
          : undefined);

      const lineSocRaw =
        sm?.socNumber ||
        ln?.socNumber ||
        ln?.salesOrderNumber ||
        extractSocTokenFromText(ln?.description) ||
        headerSocDisplay;
      const socDisplay = lineSocRaw ? String(lineSocRaw).trim() : '';
      const socKey = socDisplay ? normalizeSocKey(socDisplay) : headerSocKey;

      const rawName = sm?.itemName || ln?.item?.name || ln?.itemName || ln?.description || `Item ${idx + 1}`;
      const cleanName = String(rawName)
        .replace(/\s*\[(?:SOC|Batch):\s*[^\]]+\]/gi, '')
        .replace(/\s*\(\d+(?:\.\d+)?\s*(?:CTN|Carton|Coil|Coils)[^)]*\)/gi, '')
        .trim();

      const itemId = sm?.itemId || ln?.itemId || ln?.item?.id || undefined;
      const itemCode = sm?.itemCode || ln?.item?.itemCode || ln?.itemCode || undefined;
      const uomCode =
        normalizeSalesUomCode(
          sm?.uom || ln?.uom?.code || ln?.uomCode || ln?.item?.salesUom?.code || ln?.item?.baseUom?.code,
        ) || units.uom;
      const dispatchedQty = roundDelivery2(Number(ln?.quantity ?? sm?.dispatchedQuantity ?? 0));
      const explicitDispPkg = sm?.dispatchedCartons ?? ln?.cartons ?? ln?.packageQuantity;
      const pkgSize = inferCleanPackagingSize(
        sm?.packagingSize ?? ln?.packagingSize ?? ln?.item?.packagingSize,
        uomCode,
        cleanName,
        dispatchedQty,
        explicitDispPkg,
      );
      const pkgUnit = formatPkgUnitLabel(
        sm?.packagingUnit || ln?.packagingUnit || ln?.item?.packagingUnit,
        uomCode,
      );
      const dispatchedPkg = calcCleanPackageCount(dispatchedQty, pkgSize, uomCode, explicitDispPkg);
      const fallbackOrderedQty = roundDelivery2(Number(sm?.orderedQuantity ?? ln?.orderQuantity ?? 0));
      const fallbackOrderedPkg =
        fallbackOrderedQty > 0
          ? calcCleanPackageCount(fallbackOrderedQty, pkgSize, uomCode, sm?.orderedCartons ?? ln?.orderCartons)
          : 0;

      prepared.push({
        lineIdx: idx,
        socKey,
        socDisplay,
        itemId,
        itemCode,
        itemName: cleanName || 'Item',
        uomCode,
        packagingSize: pkgSize,
        packagingUnit: pkgUnit,
        dispatchedQty,
        dispatchedPkg,
        fallbackOrderedQty,
        fallbackOrderedPkg,
        fallbackPrevQty:
          sm?.previousDispatchedQuantity !== undefined
            ? Number(sm.previousDispatchedQuantity)
            : undefined,
      });
    }

    preparedLinesByDelivery.set(d.id, prepared);
  }

  // Group non-cancelled deliveries per SOC and sort chronologically (deliveryDate ASC, deliveryNumber ASC)
  const deliveriesBySoc = new Map<string, SalesDelivery[]>();
  const seenDelivPerSoc = new Map<string, Set<string>>();

  for (const d of rawDeliveries) {
    if (String(d.status || '').toUpperCase() === 'CANCELLED') continue;
    const pLines = preparedLinesByDelivery.get(d.id) || [];
    const headerMeta = headerSocKeyByDelivery.get(d.id);
    const socKeys = new Set<string>();
    pLines.forEach((pl) => {
      if (pl.socKey) socKeys.add(pl.socKey);
    });
    if (socKeys.size === 0 && headerMeta?.socKey) {
      socKeys.add(headerMeta.socKey);
    }
    socKeys.forEach((socKey) => {
      let seen = seenDelivPerSoc.get(socKey);
      if (!seen) {
        seen = new Set();
        seenDelivPerSoc.set(socKey, seen);
      }
      if (!seen.has(d.id)) {
        seen.add(d.id);
        const list = deliveriesBySoc.get(socKey) || [];
        list.push(d);
        deliveriesBySoc.set(socKey, list);
      }
    });
  }

  for (const [socKey, list] of deliveriesBySoc.entries()) {
    list.sort((a, b) => {
      const da = String(a.deliveryDate || '').slice(0, 10);
      const db = String(b.deliveryDate || '').slice(0, 10);
      if (da !== db) return da.localeCompare(db);
      const na = String(a.deliveryNumber || '');
      const nb = String(b.deliveryNumber || '');
      if (na !== nb) return na.localeCompare(nb, undefined, { numeric: true, sensitivity: 'base' });
      const ca = String((a as any).createdAt || a.id || '');
      const cb = String((b as any).createdAt || b.id || '');
      return ca.localeCompare(cb);
    });
    deliveriesBySoc.set(socKey, list);
  }

  // Per-(deliveryId, lineIdx) and per-(deliveryId, socKey) point-in-time results
  const computedItemByDelivLine = new Map<string, NonNullable<SalesDelivery['itemsSummary']>[number]>();
  const computedSocByDeliv = new Map<string, any[]>();

  for (const [socKey, sortedDelivs] of deliveriesBySoc.entries()) {
    const firstDeliv = sortedDelivs[0];
    // A line tagged for another SOC must never borrow the DN header order's quantities.
    const headerMatchesSoc = headerSocKeyByDelivery.get(firstDeliv?.id)?.socKey === socKey;
    const socOrder =
      socOrderByNum.get(socKey) ||
      (headerMatchesSoc && firstDeliv?.salesOrderId ? socOrderById.get(firstDeliv.salesOrderId) : undefined);

    const firstUnits = resolveDeliveryUnits(firstDeliv, divisionsList);
    const findApiSoc = (deliv: SalesDelivery | undefined): any =>
      ((deliv as any)?.salesOrdersSummary || []).find((s: any) => normalizeSocKey(s?.socNumber) === socKey);
    const origFirstSocSummary = findApiSoc(firstDeliv);
    const firstHasSingleSoc = ((firstDeliv as any)?.salesOrdersSummary || []).length <= 1;

    let socOrderQty = 0;
    let socOrderPkg = 0;
    if (socOrder && socOrder.items.length > 0) {
      socOrderQty = roundDelivery2(socOrder.items.reduce((acc, oi) => acc + oi.quantity, 0));
      socOrderPkg = roundDelivery2(socOrder.items.reduce((acc, oi) => acc + oi.packageQuantity, 0));
    } else {
      socOrderQty = roundDelivery2(
        Number(origFirstSocSummary?.totalOrderQuantity ?? (firstHasSingleSoc ? firstDeliv?.totalOrderQuantity : 0) ?? 0),
      );
      const rawOrderPkg =
        origFirstSocSummary?.totalOrderCartons ?? (firstHasSingleSoc ? firstDeliv?.totalOrderCartons : undefined);
      socOrderPkg =
        socOrderQty > 0 && Number(rawOrderPkg) > 0
          ? roundDelivery2(Number(rawOrderPkg))
          : calcCleanPackageCount(socOrderQty, firstUnits.defaultPkgSize, firstUnits.uom, rawOrderPkg);
    }

    // One packaging ratio per SOC: every SOC-level carton figure is derived from its base quantity,
    // so Ordered, Previous, This, Cumulative and Balance can never mix cartons with base units.
    const socPkgSize =
      socOrderQty > 0 && socOrderPkg > 0 ? socOrderQty / socOrderPkg : firstUnits.defaultPkgSize;
    const socToPkg = (qty: number): number =>
      socPkgSize > 1 ? roundDelivery2(qty / socPkgSize) : roundDelivery2(qty);

    // Seed prior dispatch from THIS SOC's own point-in-time history (never the DN-wide total across SOCs).
    const seedPrevQty = Number(
      origFirstSocSummary?.previousQuantity ?? origFirstSocSummary?.previousDispatchedQuantity ?? 0,
    );
    let runningSocQty = Number.isFinite(seedPrevQty) && seedPrevQty > 0 ? roundDelivery2(seedPrevQty) : 0;

    const runningItemQty = new Map<string, number>();

    sortedDelivs.forEach((deliv, seqIdx) => {
      const pLines = (preparedLinesByDelivery.get(deliv.id) || []).filter((pl) => pl.socKey === socKey);
      // Prefer the server's point-in-time previous for this SOC: it sees every delivery, not just the loaded page.
      const apiSoc = seqIdx === 0 ? origFirstSocSummary : findApiSoc(deliv);
      const apiPrevQty = Number(apiSoc?.previousQuantity ?? apiSoc?.previousDispatchedQuantity);
      const socPrevQty = roundDelivery2(Number.isFinite(apiPrevQty) && apiPrevQty >= 0 ? apiPrevQty : runningSocQty);

      let thisSocQty = 0;
      let primarySocUom = firstUnits.uom;
      let primarySocPkgUnit = firstUnits.pkgUnit;

      pLines.forEach((pl, idxInSoc) => {
        const matchedSoi = socOrder?.items.find(
          (oi) =>
            (oi.itemId && pl.itemId && oi.itemId === pl.itemId) ||
            (oi.itemCode && pl.itemCode && oi.itemCode.toUpperCase() === pl.itemCode.toUpperCase()),
        );

        const resolvedUom = matchedSoi?.uomCode || pl.uomCode || firstUnits.uom;
        const resolvedPkgSize = matchedSoi?.packagingSize || pl.packagingSize || firstUnits.defaultPkgSize;
        const resolvedPkgUnit = matchedSoi?.packagingUnit || pl.packagingUnit || firstUnits.pkgUnit;
        const toPkg = (qty: number): number => calcCleanPackageCount(qty, resolvedPkgSize, resolvedUom);

        if (idxInSoc === 0) {
          primarySocUom = resolvedUom;
          primarySocPkgUnit = resolvedPkgUnit;
        }

        const itemTrackKey =
          matchedSoi?.itemId ||
          pl.itemId ||
          (matchedSoi?.itemCode || pl.itemCode
            ? `CODE:${String(matchedSoi?.itemCode || pl.itemCode).toUpperCase()}`
            : `NAME:${pl.itemName.toUpperCase()}`);

        const apiItemPrev = Number(pl.fallbackPrevQty);
        const prevQty = roundDelivery2(
          Number.isFinite(apiItemPrev) && apiItemPrev >= 0 ? apiItemPrev : runningItemQty.get(itemTrackKey) || 0,
        );
        const dispQty = pl.dispatchedQty;
        const cumQty = roundDelivery2(prevQty + dispQty);
        runningItemQty.set(itemTrackKey, cumQty);
        thisSocQty = roundDelivery2(thisSocQty + dispQty);

        const ordQty = matchedSoi ? matchedSoi.quantity : pl.fallbackOrderedQty;
        const balQty = ordQty > 0 ? Math.max(0, roundDelivery2(ordQty - cumQty)) : 0;
        const pct =
          ordQty > 0
            ? Math.min(100, Math.round((cumQty / ordQty) * 100))
            : dispQty > 0
              ? 100
              : 0;
        const isDone = ordQty > 0 && balQty <= 0.001;

        computedItemByDelivLine.set(`${deliv.id}:${pl.lineIdx}`, {
          itemId: pl.itemId || matchedSoi?.itemId,
          itemCode: pl.itemCode || matchedSoi?.itemCode,
          itemName: pl.itemName || matchedSoi?.itemName || 'Item',
          socNumber: pl.socDisplay || socOrder?.orderNumber || undefined,
          orderedQuantity: ordQty,
          orderedCartons: toPkg(ordQty),
          previousDispatchedQuantity: prevQty,
          previousDispatchedCartons: toPkg(prevQty),
          dispatchedQuantity: dispQty,
          dispatchedCartons: toPkg(dispQty),
          totalShippedQuantity: cumQty,
          totalShippedCartons: toPkg(cumQty),
          balanceQuantity: balQty,
          balanceCartons: toPkg(balQty),
          completionPercent: pct,
          isCompleted: isDone,
          uom: resolvedUom,
          packagingUnit: resolvedPkgUnit,
          packagingSize: resolvedPkgSize,
        });
      });

      if (pLines.length === 0) {
        thisSocQty = roundDelivery2(Number(apiSoc?.thisDeliveryQuantity ?? deliv.totalDispatchQuantity ?? 0));
      }

      const socCumQty = roundDelivery2(socPrevQty + thisSocQty);
      runningSocQty = socCumQty;

      const socBalQty = socOrderQty > 0 ? Math.max(0, roundDelivery2(socOrderQty - socCumQty)) : 0;
      const socPct = socOrderQty > 0 ? Math.min(100, Math.round((socCumQty / socOrderQty) * 100)) : 100;
      const socDone = socOrderQty > 0 && socBalQty <= 0.001;

      const socDisplayLabel =
        socOrder?.orderNumber ||
        pLines[0]?.socDisplay ||
        apiSoc?.socNumber ||
        headerSocKeyByDelivery.get(deliv.id)?.socDisplay ||
        socKey;

      const listForDeliv = computedSocByDeliv.get(deliv.id) || [];
      listForDeliv.push({
        socNumber: socDisplayLabel,
        salesOrderId: socOrder?.id || (headerMatchesSoc ? deliv.salesOrderId : null) || apiSoc?.salesOrderId || null,
        uom: primarySocUom,
        packagingUnit: primarySocPkgUnit,
        dispatchOrdinal: seqIdx + 1,
        totalSocDispatches: sortedDelivs.length,
        isFinalDispatch: socDone,
        previousQuantity: socPrevQty,
        previousCartons: socToPkg(socPrevQty),
        previousDispatchedQuantity: socPrevQty,
        previousDispatchedCartons: socToPkg(socPrevQty),
        thisDeliveryQuantity: thisSocQty,
        thisDeliveryCartons: socToPkg(thisSocQty),
        totalOrderQuantity: socOrderQty,
        totalOrderCartons: socOrderPkg,
        totalShippedQuantity: socCumQty,
        totalShippedCartons: socToPkg(socCumQty),
        balanceQuantity: socBalQty,
        balanceCartons: socToPkg(socBalQty),
        completionPercent: socPct,
        isCompleted: socDone,
      });
      computedSocByDeliv.set(deliv.id, listForDeliv);
    });
  }

  // Assemble reconciled delivery records
  return rawDeliveries.map((d) => {
    const units = resolveDeliveryUnits(d, divisionsList);
    const isCancelled = String(d.status || '').toUpperCase() === 'CANCELLED';
    const pLines = preparedLinesByDelivery.get(d.id) || [];
    const itemsSummary = pLines.map((pl) => {
      const fromTimeline = computedItemByDelivLine.get(`${d.id}:${pl.lineIdx}`);
      if (fromTimeline) return fromTimeline;
      return {
        itemId: pl.itemId,
        itemCode: pl.itemCode,
        itemName: pl.itemName,
        socNumber: pl.socDisplay || undefined,
        orderedQuantity: pl.fallbackOrderedQty,
        orderedCartons: pl.fallbackOrderedPkg,
        previousDispatchedQuantity: 0,
        previousDispatchedCartons: 0,
        dispatchedQuantity: pl.dispatchedQty,
        dispatchedCartons: pl.dispatchedPkg,
        totalShippedQuantity: isCancelled ? 0 : pl.dispatchedQty,
        totalShippedCartons: isCancelled ? 0 : pl.dispatchedPkg,
        balanceQuantity:
          pl.fallbackOrderedQty > 0
            ? Math.max(0, roundDelivery2(pl.fallbackOrderedQty - (isCancelled ? 0 : pl.dispatchedQty)))
            : 0,
        balanceCartons:
          pl.fallbackOrderedPkg > 0
            ? Math.max(0, roundDelivery2(pl.fallbackOrderedPkg - (isCancelled ? 0 : pl.dispatchedPkg)))
            : 0,
        completionPercent:
          pl.fallbackOrderedQty > 0
            ? Math.min(100, Math.round(((isCancelled ? 0 : pl.dispatchedQty) / pl.fallbackOrderedQty) * 100))
            : 100,
        isCompleted: false,
        uom: pl.uomCode,
        packagingUnit: pl.packagingUnit,
        packagingSize: pl.packagingSize,
      };
    });

    const socSummaries = computedSocByDeliv.get(d.id);
    if (!socSummaries || socSummaries.length === 0) {
      const dispQty =
        itemsSummary.length > 0
          ? roundDelivery2(itemsSummary.reduce((acc, it) => acc + it.dispatchedQuantity, 0))
          : roundDelivery2(Number(d.totalDispatchQuantity ?? 0));
      const dispPkg =
        itemsSummary.length > 0
          ? roundDelivery2(itemsSummary.reduce((acc, it) => acc + it.dispatchedCartons, 0))
          : calcCleanPackageCount(dispQty, units.defaultPkgSize, units.uom, d.totalDispatchCartons);
      return {
        ...d,
        primaryUom: itemsSummary[0]?.uom || units.uom,
        primaryPackagingUnit: itemsSummary[0]?.packagingUnit || units.pkgUnit,
        totalDispatchQuantity: dispQty,
        totalDispatchCartons: dispPkg,
        itemsSummary: itemsSummary.length > 0 ? itemsSummary : d.itemsSummary,
      };
    }

    const totalOrderQuantity = roundDelivery2(socSummaries.reduce((s, x) => s + x.totalOrderQuantity, 0));
    const totalOrderCartons = roundDelivery2(socSummaries.reduce((s, x) => s + x.totalOrderCartons, 0));
    const totalPreviousQuantity = roundDelivery2(socSummaries.reduce((s, x) => s + x.previousQuantity, 0));
    const totalPreviousCartons = roundDelivery2(socSummaries.reduce((s, x) => s + x.previousCartons, 0));
    const totalDispatchQuantity = roundDelivery2(socSummaries.reduce((s, x) => s + x.thisDeliveryQuantity, 0));
    const totalDispatchCartons = roundDelivery2(socSummaries.reduce((s, x) => s + x.thisDeliveryCartons, 0));
    const totalDeliveredQuantity = roundDelivery2(socSummaries.reduce((s, x) => s + x.totalShippedQuantity, 0));
    const totalDeliveredCartons = roundDelivery2(socSummaries.reduce((s, x) => s + x.totalShippedCartons, 0));
    const totalBalanceQuantity = roundDelivery2(socSummaries.reduce((s, x) => s + x.balanceQuantity, 0));
    const totalBalanceCartons = roundDelivery2(socSummaries.reduce((s, x) => s + x.balanceCartons, 0));
    const completionPercent =
      totalOrderQuantity > 0
        ? Math.min(100, Math.round((totalDeliveredQuantity / totalOrderQuantity) * 100))
        : totalOrderCartons > 0
          ? Math.min(100, Math.round((totalDeliveredCartons / totalOrderCartons) * 100))
          : 100;
    const isCompleted =
      (totalOrderQuantity > 0 && totalBalanceQuantity <= 0.001) ||
      (totalOrderQuantity === 0 && totalOrderCartons > 0 && totalBalanceCartons <= 0.001);

    return {
      ...d,
      primaryUom: itemsSummary[0]?.uom || socSummaries[0]?.uom || units.uom,
      primaryPackagingUnit: itemsSummary[0]?.packagingUnit || socSummaries[0]?.packagingUnit || units.pkgUnit,
      salesOrdersSummary: socSummaries,
      itemsSummary,
      totalOrderQuantity,
      totalOrderCartons,
      totalPreviousQuantity,
      totalPreviousCartons,
      totalDispatchQuantity,
      totalDispatchCartons,
      totalDeliveredQuantity,
      totalDeliveredCartons,
      totalBalanceQuantity,
      totalBalanceCartons,
      completionPercent,
      isCompleted,
    };
  });
};

const SalesDeliveryManagement: React.FC = () => {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const stageColors = {
    ALL: { background: token.colorFillSecondary, color: token.colorText, borderColor: token.colorBorder },
    DRAFT: { background: token.colorFillTertiary, color: token.colorTextSecondary, borderColor: token.colorTextTertiary },
    CONFIRMED: { background: token.purple1, color: token.purple8, borderColor: token.purple6 },
    SHIPPED: { background: token.blue1, color: token.blue8, borderColor: token.blue6 },
    DELIVERED: { background: token.colorSuccessBg, color: token.colorSuccessText, borderColor: token.colorSuccess },
    CANCELLED: { background: token.colorErrorBg, color: token.colorErrorText, borderColor: token.colorError },
  };
  const statusBadgeStyle = (status?: string) => {
    const stage = deliveryStatus(status);
    return DELIVERY_STAGES.find((value) => value === stage)
      ? stageColors[stage as DeliveryStage]
      : stage === 'DISPATCHED' ? stageColors.SHIPPED : stageColors.ALL;
  };
  const location = useLocation();
  const navigate = useNavigate();
  const {
    can,
    isAdmin,
    user: permissionUser,
    allowedDivisions,
    allowedDivisionIds,
    divisionsUnrestricted,
  } = usePermission();
  // SOC Packing Checkpoint: only a Super Administrator may use the emergency override.
  const isSuperAdmin = isSuperAdminUser(permissionUser);
  // Management-only financial KPI reveal toggle (Super Admin, Admin, Sales Manager, Finance Manager, Director)
  const canRevealFinancialValue = useMemo(() => {
    if (isAdmin || isSuperAdmin) return true;
    const u = permissionUser as any;
    const roleStrings: string[] = [];
    if (u?.roleName) roleStrings.push(String(u.roleName));
    if (u?.roleCode) roleStrings.push(String(u.roleCode));
    if (typeof u?.role === 'string') {
      roleStrings.push(u.role);
    } else if (u?.role) {
      if (u.role.name) roleStrings.push(String(u.role.name));
      if (u.role.roleCode) roleStrings.push(String(u.role.roleCode));
    }
    if (Array.isArray(u?.roles)) {
      for (const r of u.roles) {
        if (typeof r === 'string') roleStrings.push(r);
        else if (r) {
          if (r.name) roleStrings.push(String(r.name));
          if (r.roleCode) roleStrings.push(String(r.roleCode));
        }
      }
    }
    const allowedTokens = [
      'super admin',
      'super_admin',
      'superadmin',
      'administrator',
      'admin',
      'sales manager',
      'sales_manager',
      'finance manager',
      'finance_manager',
      'director',
    ];
    return roleStrings
      .map((s) => s.trim().toLowerCase())
      .some((r) => allowedTokens.some((tok) => r === tok || r.includes(tok)));
  }, [isAdmin, isSuperAdmin, permissionUser]);
  const [showFinancialValue, setShowFinancialValue] = useState(false);
  const canCreate = can('sales.deliveries.create');
  const canUpdate = can('sales.deliveries.update');
  const canConfirm = can('sales.deliveries.confirm');
  const canDelete = can('sales.deliveries.delete');
  const canExport = can('sales.deliveries.export');
  const canPrint = can('sales.deliveries.print');
  const canCreateInvoice = can('sales.invoices.create');
  const canViewInvoice = can('sales.invoices.view');
  const routeTabId = location.pathname || '/sales/deliveries';

  useEffect(() => {
    const store = useHeaderActions.getState();
    store.claimActionsSlot(routeTabId);
    return () => store.releaseActionsSlot(routeTabId);
  }, [routeTabId]);

  const initialDeliveriesCache = useMemo(
    () => tabSessionCache.get<{ data: SalesDelivery[]; total: number; nextGatePassNumber?: string }>(SALES_DELIVERIES_CACHE_KEY),
    [],
  );

  const [data, setData] = useState<SalesDelivery[]>(() => initialDeliveriesCache?.data || []);
  const [nextGatePassSuggestion, setNextGatePassSuggestion] = useState<string>(
    () => initialDeliveriesCache?.nextGatePassNumber || 'GP-0001',
  );
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(() => initialDeliveriesCache?.total || 0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Chevron Process filter state
  const [activeChevron, setActiveChevron] = useState<DeliveryStage>('ALL');

  // Filter States
  const [filtersCollapsed, setFiltersCollapsed] = useState(true);
  const [filterDivision, setFilterDivision] = useState<string | undefined>(undefined);
  const [divisions, setDivisions] = useState<Array<{ id: string; divisionCode: string; name: string }>>([]);
  const [filterCarrier, setFilterCarrier] = useState<string | undefined>(undefined);
  const [filterCustomer, setFilterCustomer] = useState<string | undefined>(undefined);
  const [filterSoc, setFilterSoc] = useState<string | undefined>(undefined);
  const [filterQuickPeriod, setFilterQuickPeriod] = useState<string>('THIS_WEEK');
  const [filterDateFrom, setFilterDateFrom] = useState<string | undefined>(() =>
    dayjs().startOf('week').format('YYYY-MM-DD'),
  );
  const [filterDateTo, setFilterDateTo] = useState<string | undefined>(() =>
    dayjs().endOf('week').format('YYYY-MM-DD'),
  );
  const [search, setSearch] = useState('');
  const [saveSuccessModal, setSaveSuccessModal] = useState<{
    open: boolean;
    title: string;
    dnNumber: string;
    gpNumber: string;
    customerDisplay: string;
    creditPolicyWarning?: string;
  } | null>(null);
  const divisionDefaultAppliedRef = useRef(false);

  // Authorized divisions list (respecting user division restrictions)
  const selectableDivisions = useMemo(() => {
    if (!divisionsUnrestricted && allowedDivisionIds.length > 0) {
      const allowedSet = new Set(allowedDivisionIds);
      const filtered = divisions.filter((d) => allowedSet.has(d.id));
      return filtered.length > 0 ? filtered : allowedDivisions;
    }
    return divisions;
  }, [divisions, divisionsUnrestricted, allowedDivisionIds, allowedDivisions]);

  const isDivisionRestricted = !divisionsUnrestricted && selectableDivisions.length > 0;
  const isDivisionLocked = isDivisionRestricted && selectableDivisions.length === 1;

  // Auto-select allowed division for restricted users, or default to Spoke Division (DIV-001-SPI) on initial load
  useEffect(() => {
    if (selectableDivisions.length === 0) return;

    if (isDivisionRestricted) {
      if (!filterDivision || !selectableDivisions.some((d) => d.id === filterDivision)) {
        setFilterDivision(selectableDivisions[0].id);
      }
      divisionDefaultAppliedRef.current = true;
      return;
    }

    if (!divisionDefaultAppliedRef.current) {
      const spokeDiv =
        selectableDivisions.find((d) => (d.divisionCode || '').toUpperCase() === 'DIV-001-SPI') ||
        selectableDivisions.find((d) => (d.name || '').toLowerCase().includes('spoke'));
      if (spokeDiv) {
        setFilterDivision(spokeDiv.id);
      }
      divisionDefaultAppliedRef.current = true;
    }
  }, [selectableDivisions, isDivisionRestricted, filterDivision]);

  const handleQuickPeriodChange = useCallback((preset: string) => {
    setFilterQuickPeriod(preset);
    const now = dayjs();
    const curQuarterStartMonth = Math.floor(now.month() / 3) * 3;
    const fmt = (d: dayjs.Dayjs) => d.format('YYYY-MM-DD');

    switch (preset) {
      case 'THIS_WEEK':
        setFilterDateFrom(fmt(now.startOf('week')));
        setFilterDateTo(fmt(now.endOf('week')));
        break;
      case 'THIS_MONTH':
        setFilterDateFrom(fmt(now.startOf('month')));
        setFilterDateTo(fmt(now.endOf('month')));
        break;
      case 'THIS_QUARTER': {
        const qStart = now.month(curQuarterStartMonth).startOf('month');
        const qEnd = qStart.add(2, 'month').endOf('month');
        setFilterDateFrom(fmt(qStart));
        setFilterDateTo(fmt(qEnd));
        break;
      }
      case 'LAST_WEEK': {
        const lastWk = now.subtract(1, 'week');
        setFilterDateFrom(fmt(lastWk.startOf('week')));
        setFilterDateTo(fmt(lastWk.endOf('week')));
        break;
      }
      case 'LAST_MONTH': {
        const lastMo = now.subtract(1, 'month');
        setFilterDateFrom(fmt(lastMo.startOf('month')));
        setFilterDateTo(fmt(lastMo.endOf('month')));
        break;
      }
      case 'LAST_QUARTER': {
        const prevQStart = now.month(curQuarterStartMonth).startOf('month').subtract(3, 'month');
        const prevQEnd = prevQStart.add(2, 'month').endOf('month');
        setFilterDateFrom(fmt(prevQStart));
        setFilterDateTo(fmt(prevQEnd));
        break;
      }
      default:
        setFilterDateFrom(undefined);
        setFilterDateTo(undefined);
        break;
    }
    setPage(1);
  }, []);

  // Active filter count for badge
  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filterDivision) count++;
    if (filterCarrier) count++;
    if (filterCustomer) count++;
    if (activeChevron !== 'ALL') count++;
    if (filterSoc) count++;
    if (filterDateFrom) count++;
    if (filterDateTo) count++;
    return count;
  }, [filterDivision, filterCarrier, filterCustomer, activeChevron, filterSoc, filterDateFrom, filterDateTo]);

  // Modals
  const [modalVisible, setModalVisible] = useState(false);
  const [detailVisible, setDetailVisible] = useState(false);
  const [detailItem, setDetailItem] = useState<SalesDelivery | null>(null);
  // Packing styles (MH Packing, OEM Packing, Plain White Poly Bag, ...) from Daily Packing Entry
  const [detailPackingStyles, setDetailPackingStyles] = useState<PackingStylesBySoc>({});
  const [draftPackingStyles, setDraftPackingStyles] = useState<PackingStylesBySoc>({});
  const [editingItem, setEditingItem] = useState<SalesDelivery | null>(null);
  const [warningModalVisible, setWarningModalVisible] = useState(false);
  const [preSaveConfirmVisible, setPreSaveConfirmVisible] = useState(false);
  const [pendingFormValues, setPendingFormValues] = useState<any>(null);
  const [pendingExcessWarnings, setPendingExcessWarnings] = useState<any[]>([]);
  const [pendingSavePayload, setPendingSavePayload] = useState<any>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmModal, setConfirmModal] = useState<DeliveryActionConfirmState>(initialConfirmModalState);
  const [applyingConfirmTax, setApplyingConfirmTax] = useState(false);
  const [customerCreditStatus, setCustomerCreditStatus] = useState<any>(null);
  const [creditOverrideModal, setCreditOverrideModal] = useState<{
    open: boolean;
    mode: 'save' | 'confirm';
    recordId?: string;
    message?: string;
    policy?: any;
    payload?: any;
  } | null>(null);
  const [creditOverrideReason, setCreditOverrideReason] = useState('');
  // SOC Packing Checkpoint (packed available per SOC + item, and the Super Administrator override)
  const [draftPackingAvailability, setDraftPackingAvailability] = useState<SocPackingAvailability>({});
  const [packingOverrideModal, setPackingOverrideModal] = useState<{
    open: boolean;
    mode: 'save' | 'confirm';
    message?: string;
    payload?: any;
  } | null>(null);
  const [packingOverrideReason, setPackingOverrideReason] = useState('');
  // Administrator reason prompt: forced reversal of a dispatched DN, or a
  // finished-goods stock shortfall override on confirm.
  const [adminReasonModal, setAdminReasonModal] = useState<{
    open: boolean;
    kind: 'reversal' | 'stock' | 'edit' | 'restore';
    message?: string;
    carry?: Record<string, any>;
  } | null>(null);
  const [adminReason, setAdminReason] = useState('');
  const [form] = Form.useForm();
  const [lineItems, setLineItems] = useState<ERPLine[]>([]);
  const draftSocKey = useMemo(
    () => collectDeliverySocs(lineItems.map((l) => ({ ...l, socNumber: l.salesOrderNumber }))).sort().join(','),
    [lineItems],
  );
  useEffect(() => {
    let active = true;
    if (!draftSocKey) {
      setDraftPackingAvailability({});
      return undefined;
    }
    loadSocPackingAvailability(draftSocKey.split(','), editingItem?.id).then((r) => {
      if (active) setDraftPackingAvailability(r.bySoc);
    });
    return () => {
      active = false;
    };
  }, [draftSocKey, editingItem?.id]);
  const draftPackingShortfalls = useMemo(
    () => findLinePackingShortfalls(lineItems, draftPackingAvailability),
    [lineItems, draftPackingAvailability],
  );
  // Packing Style per line: live ready styles and cartons (FGR Available) per SOC + item.
  // null = loading. Reloaded each time the form opens.
  const [readyStyles, setReadyStyles] = useState<Record<string, ReadyPackingStyle[] | null>>({});
  const readyStylesRef = useRef(readyStyles);
  readyStylesRef.current = readyStyles;
  useEffect(() => {
    // Reset the ref too, so the loader below (same commit) refetches every scope.
    readyStylesRef.current = {};
    setReadyStyles({});
  }, [modalVisible, editingItem?.id]);
  const readyStyleScopes = useMemo(
    () => Array.from(new Set(lineItems.map(packingStyleScopeOf).filter(Boolean))).sort().join('|'),
    [lineItems],
  );
  useEffect(() => {
    if (!modalVisible || !readyStyleScopes) return;
    const missing = readyStyleScopes.split('|').filter((k) => !(k in readyStylesRef.current));
    if (missing.length === 0) return;
    setReadyStyles((prev) => ({ ...prev, ...Object.fromEntries(missing.map((k) => [k, null])) }));
    missing.forEach((scope) => {
      const sep = scope.lastIndexOf('__');
      const socNo = scope.slice(0, sep);
      const itemId = scope.slice(sep + 2);
      apiService
        .get<any>('/sales/deliveries/packing-styles', {
          socNo,
          itemId,
          ...(editingItem?.id ? { excludeDeliveryId: editingItem.id } : {}),
        })
        .then((res: any) => {
          const payload = res?.data?.data ?? res?.data;
          const styles: ReadyPackingStyle[] = Array.isArray(payload?.styles) ? payload.styles : [];
          setReadyStyles((prev) => ({ ...prev, [scope]: styles }));
        })
        .catch(() => setReadyStyles((prev) => ({ ...prev, [scope]: [] })));
    });
  }, [readyStyleScopes, modalVisible, editingItem?.id]);
  // Exactly one ready style: select it on lines that have none.
  useEffect(() => {
    let changed = false;
    const next = lineItems.map((l) => {
      const scope = packingStyleScopeOf(l);
      const styles = scope ? readyStyles[scope] : null;
      if (!styles || styles.length !== 1 || chosenPackingStyleOf(l)) return l;
      changed = true;
      return { ...l, packingStyle: styles[0].packingStyle, packingStyleFor: scope } as ERPLine;
    });
    if (changed) setLineItems(next);
  }, [readyStyles, lineItems]);
  // Packed batches of the SOCs on the form. Goods of a posted delivery cannot be changed.
  const canPickBatches = !editingItem || String(editingItem.status || 'DRAFT').toUpperCase() === 'DRAFT';
  const packedBatches = useSocPackedBatches(draftSocKey, editingItem?.id, modalVisible && canPickBatches);
  const batchScopes = useMemo(() => scopesNeedingBatch(packedBatches.batches ?? []), [packedBatches.batches]);
  const batchIssues = useMemo(() => {
    if (!canPickBatches || !packedBatches.batches) return [];
    const issues = findBatchIssues(lineItems as BatchLine[], packedBatches.batches);
    // The audited packing override also lifts the batch quantity.
    return isSuperAdmin && draftPackingShortfalls.length > 0 ? issues.filter((i) => !i.overridable) : issues;
  }, [canPickBatches, packedBatches.batches, lineItems, isSuperAdmin, draftPackingShortfalls]);
  const setLinePackingStyle = (lineId: string, style: string | undefined) => {
    setLineItems((prev) =>
      prev.map((l) =>
        l.id === lineId ? ({ ...l, packingStyle: style || null, packingStyleFor: packingStyleScopeOf(l) } as ERPLine) : l,
      ),
    );
  };
  const packingStyleIssues = useMemo(() => {
    const issues: Array<{ lineIds: string[]; message: string }> = [];
    const fmt = (n: number) => formatQtyClean(Math.round(n * 100) / 100);
    const sums = new Map<string, { qty: number; lineIds: string[]; style: ReadyPackingStyle; label: string }>();
    lineItems.forEach((l) => {
      const scope = packingStyleScopeOf(l);
      const styles = scope ? readyStyles[scope] : null;
      if (!styles || styles.length === 0) return;
      const label = `${l.itemCode || l.itemName || 'Item'} · ${lineSocNo(l as any)}`;
      const chosen = chosenPackingStyleOf(l);
      if (!chosen) {
        if (styles.length > 1 && !batchScopes.has(lineBatchScope(l as BatchLine))) {
          issues.push({ lineIds: [l.id], message: `${label}: select a Packing Style (${styles.length} styles have ready stock).` });
        }
        return;
      }
      const style = styles.find((st) => st.packingStyle.toLowerCase() === chosen.toLowerCase());
      if (!style) {
        issues.push({ lineIds: [l.id], message: `${label}: "${chosen}" has no ready stock. Select another Packing Style.` });
        return;
      }
      const qty = String(style.uom).toUpperCase() === 'GRS' ? (lineRequestedGrs(l) ?? Number(l.quantity)) : Number(l.quantity);
      const key = `${scope}__${style.packingStyle.toLowerCase()}`;
      const cur = sums.get(key) || { qty: 0, lineIds: [], style, label };
      cur.qty += Number(qty) || 0;
      cur.lineIds.push(l.id);
      sums.set(key, cur);
    });
    sums.forEach(({ qty, lineIds, style, label }) => {
      if (Math.round(qty * 100) / 100 <= style.readyQty + 0.01) return;
      issues.push({
        lineIds,
        message:
          `${label}: ${fmt(qty)} ${style.uom} requested in "${style.packingStyle}", but only ${fmt(style.readyQty)} ${style.uom} ` +
          `(${fmt(style.readyCartons)} CTN) is ready. Reduce the quantity, or add a second line for another packing style.`,
      });
    });
    return issues;
  }, [lineItems, readyStyles, batchScopes]);
  useEffect(() => {
    let active = true;
    if (!draftSocKey) {
      setDraftPackingStyles({});
      return undefined;
    }
    loadPackingStylesForSocs(draftSocKey.split(',')).then((m) => {
      if (active) setDraftPackingStyles(m);
    });
    return () => {
      active = false;
    };
  }, [draftSocKey]);
  const detailSocKey = useMemo(
    () => (detailItem ? collectDeliverySocs((detailItem as any).lines || [], detailItem).sort().join(',') : ''),
    [detailItem],
  );
  useEffect(() => {
    let active = true;
    if (!detailSocKey) {
      setDetailPackingStyles({});
      return undefined;
    }
    loadPackingStylesForSocs(detailSocKey.split(',')).then((m) => {
      if (active) setDetailPackingStyles(m);
    });
    return () => {
      active = false;
    };
  }, [detailSocKey]);
  const [companyId, setCompanyId] = useState('');
  const [customers, setCustomers] = useState<Array<{ id: string; name?: string; companyName?: string; customerCode?: string; divisionId?: string }>>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string; divisionId?: string }>>([]);

  // Modal Division Filter state
  const [modalDivisionId, setModalDivisionId] = useState<string | undefined>(undefined);

  // Sales Orders & PO Cascade state (lazy-loaded on modal open instead of page mount)
  const [allSalesOrders, setAllSalesOrders] = useState<any[]>(
    () => tabSessionCache.get<any[]>(SALES_ORDERS_MODAL_CACHE_KEY) || [],
  );
  const [customerSalesOrders, setCustomerSalesOrders] = useState<any[]>([]);
  const [customerPos, setCustomerPos] = useState<string[]>([]);
  const [selectedSoInfo, setSelectedSoInfo] = useState<{ orderNumber: string; customerPo?: string; pendingCount: number } | null>(null);

  const hydratedSocIdsRef = React.useRef<Set<string>>(new Set());

  const ensureSalesOrdersLoaded = useCallback(async (forceRefresh = false): Promise<any[]> => {
    if (!forceRefresh) {
      if (allSalesOrders.length > 0) return allSalesOrders;
      const cached = tabSessionCache.get<any[]>(SALES_ORDERS_MODAL_CACHE_KEY);
      if (Array.isArray(cached) && cached.length > 0) {
        setAllSalesOrders(cached);
        return cached;
      }
    }
    try {
      const soRes = await apiService.get<any>('/sales/orders', { limit: 300 }, { useEtag: !forceRefresh });
      const list = Array.isArray(soRes) ? soRes : (soRes?.data || []);
      setAllSalesOrders(list);
      tabSessionCache.set(SALES_ORDERS_MODAL_CACHE_KEY, list);
      return list;
    } catch {
      return allSalesOrders;
    }
  }, [allSalesOrders]);

  useEffect(() => {
    // Evict legacy v1 session cache keys so stale un-enriched payloads never persist
    tabSessionCache.remove(LEGACY_DELIVERIES_CACHE_KEY);
    tabSessionCache.remove(LEGACY_ORDERS_MODAL_CACHE_KEY);
    const erpUser = localStorage.getItem('erp_user');
    if (erpUser) {
      try { const p = JSON.parse(erpUser); if (p?.defaultCompanyId) setCompanyId(p.defaultCompanyId); } catch { /* ignore */ }
    }

    // Seed divisions, customers, and warehouses synchronously from global lookupsCache
    const snap = getLookupsSnapshot();
    if (snap.divisions.length > 0) {
      setDivisions(snap.divisions as any[]);
    }
    if (snap.warehouses.length > 0) {
      setWarehouses(snap.warehouses.map((wh) => ({
        id: wh.id,
        warehouseCode: wh.warehouseCode,
        name: wh.name,
        divisionId: wh.divisionId || undefined,
      })));
    }
    if (Array.isArray(snap.customers) && snap.customers.length > 0) {
      setCustomers(snap.customers.map((cust) => ({
        id: cust.id,
        name: cust.name || cust.companyName || cust.legalName || 'Unnamed Customer',
        companyName: cust.companyName || cust.name,
        customerCode: cust.customerCode,
        divisionId: cust.divisionId || undefined,
      })));
    }

    (async () => {
      try {
        const refreshedSnap = await prefetchAllLookups();
        if (refreshedSnap.divisions.length > 0) {
          setDivisions(refreshedSnap.divisions as any[]);
        }
        if (refreshedSnap.warehouses.length > 0) {
          setWarehouses(refreshedSnap.warehouses.map((wh) => ({
            id: wh.id,
            warehouseCode: wh.warehouseCode,
            name: wh.name,
            divisionId: wh.divisionId || undefined,
          })));
        }
      } catch { /* ignore */ }
      try {
        const combinedMap = new Map<string, any>();
        try {
          const sc = await apiService.get<any>('/sales/orders/meta/customers', undefined, { useEtag: true });
          const scList = Array.isArray(sc) ? sc : (sc?.data || []);
          scList.forEach((cust: any) => {
            if (cust?.id) {
              combinedMap.set(cust.id, {
                id: cust.id,
                name: cust.companyName || cust.name || cust.legalName || 'Customer',
                companyName: cust.companyName || cust.name,
                customerCode: cust.customerCode,
                divisionId: cust.divisionId || cust.division_id || cust.division?.id,
              });
            }
          });
        } catch { /* ignore */ }

        try {
          const cachedCusts = await fetchCachedCustomers();
          cachedCusts.forEach((cust: any) => {
            if (cust?.id && !combinedMap.has(cust.id)) {
              combinedMap.set(cust.id, {
                id: cust.id,
                name: cust.name || cust.companyName || cust.legalName || 'Unnamed Customer',
                companyName: cust.companyName || cust.name,
                customerCode: cust.customerCode,
                divisionId: cust.divisionId || cust.division_id || cust.division?.id,
              });
            }
          });
        } catch { /* ignore */ }

        setCustomers(Array.from(combinedMap.values()));
      } catch { /* ignore */ }
    })();
  }, []);

  // Filter customers by selected division in modal
  const modalCustomers = useMemo(() => {
    if (!modalDivisionId) return customers;
    return customers.filter(c => {
      if (c.divisionId && c.divisionId === modalDivisionId) return true;
      return allSalesOrders.some((so: any) => so.customerId === c.id && (so.divisionId === modalDivisionId || so.division?.id === modalDivisionId));
    });
  }, [customers, modalDivisionId, allSalesOrders]);

  // Filter warehouses by selected division in modal
  const modalWarehouses = useMemo(() => {
    if (!modalDivisionId) return warehouses;
    return warehouses.filter((w: any) => w.divisionId === modalDivisionId);
  }, [warehouses, modalDivisionId]);

  const getCustomerDisplayName = useCallback((record: any): string => {
    if (!record) return '-';
    const c = record.customer;
    if (c) {
      const code = c.customerCode ? `[${c.customerCode}] ` : '';
      const name = c.companyName || c.name || c.legalName;
      if (name) return `${code}${name}`;
    }
    if (record.companyName) return record.companyName;
    if (record.customerName) return record.customerName;
    const targetId = record.customerId || (typeof record.customer === 'string' ? record.customer : record.customer?.id);
    if (targetId) {
      const found = customers.find(item => item.id === targetId);
      if (found) {
        const code = found.customerCode ? `[${found.customerCode}] ` : '';
        const name = found.companyName || found.name;
        if (name) return `${code}${name}`;
      }
    }
    return record.customerId || 'Customer';
  }, [customers]);

  const fetchData = useCallback(async (opts?: { forceRefresh?: boolean }) => {
    const forceRefresh = Boolean(opts?.forceRefresh);
    if (!forceRefresh && tabSessionCache.has(SALES_DELIVERIES_CACHE_KEY)) {
      const cached = tabSessionCache.get<{ data: SalesDelivery[]; total: number; nextGatePassNumber?: string }>(SALES_DELIVERIES_CACHE_KEY);
      if (cached) {
        setData(cached.data || []);
        setTotal(cached.total || (cached.data || []).length);
        if (cached.nextGatePassNumber) {
          setNextGatePassSuggestion(cached.nextGatePassNumber);
        }
        return;
      }
    }
    if (forceRefresh) {
      tabSessionCache.remove(SALES_DELIVERIES_CACHE_KEY);
    }
    setLoading(true);
    try {
      const limit = 300;
      const loadPage = (page: number) => apiService.get<{ data: SalesDelivery[]; total: number; nextGatePassNumber?: string }>(
        '/sales/deliveries', { page, limit }, { useEtag: !forceRefresh },
      );
      const response = await loadPage(1);
      const firstPage = response.data || [];
      const resolvedTotal = response.total ?? firstPage.length;
      const deliveriesById = new Map(firstPage.map((delivery) => [delivery.id, delivery]));
      for (let page = 2; page <= Math.ceil(resolvedTotal / limit); page++) {
        const { data: deliveries } = await loadPage(page);
        for (const delivery of deliveries || []) deliveriesById.set(delivery.id, delivery);
      }
      const items = [...deliveriesById.values()];
      setData(items);
      setTotal(resolvedTotal);
      if (response.nextGatePassNumber) {
        setNextGatePassSuggestion(response.nextGatePassNumber);
      }
      tabSessionCache.set(SALES_DELIVERIES_CACHE_KEY, {
        data: items,
        total: resolvedTotal,
        nextGatePassNumber: response.nextGatePassNumber,
      });
    } catch {
      message.error('Failed to fetch deliveries');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    void fetchData({ forceRefresh: false });
  }, [fetchData]);

  // Global header tab refresh
  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, '/sales/deliveries')) {
        void fetchData({ forceRefresh: true });
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
  }, [fetchData]);

  // Auto-hydrate linked SOC items if backend/gateway list omitted `salesOrder.items` / item-level `orderedQuantity`
  useEffect(() => {
    if (data.length === 0) return;
    const missingDeliveries = data.filter((d) => {
      if (String(d.status || '').toUpperCase() === 'CANCELLED') return false;
      const hasLinkedSoc = Boolean(d.salesOrderId || d.salesOrderNumber || d.salesOrder?.orderNumber);
      if (!hasLinkedSoc) return false;
      const hasEmbeddedOrderItems = Array.isArray(d.salesOrder?.items) && d.salesOrder!.items!.length > 0;
      const hasItemOrderedQtys =
        Array.isArray(d.itemsSummary) &&
        d.itemsSummary.length > 0 &&
        d.itemsSummary.every((it) => Number(it.orderedQuantity) > 0);
      if (hasEmbeddedOrderItems || hasItemOrderedQtys) return false;
      const key = d.salesOrderId || d.salesOrder?.orderNumber || d.salesOrderNumber || '';
      if (!key || hydratedSocIdsRef.current.has(key)) return false;
      const alreadyInState = allSalesOrders.some(
        (so: any) =>
          (d.salesOrderId && so.id === d.salesOrderId) ||
          (d.salesOrder?.orderNumber && so.orderNumber === d.salesOrder.orderNumber) ||
          (d.salesOrderNumber && so.orderNumber === d.salesOrderNumber),
      );
      return !alreadyInState;
    });

    if (missingDeliveries.length === 0) return;
    missingDeliveries.forEach((d) => {
      const key = d.salesOrderId || d.salesOrder?.orderNumber || d.salesOrderNumber || '';
      if (key) hydratedSocIdsRef.current.add(key);
    });

    void (async () => {
      const loadedList = await ensureSalesOrdersLoaded(false);
      const loadedIds = new Set((loadedList || []).map((so: any) => so.id).filter(Boolean));
      const stillMissingIds = Array.from(
        new Set(
          missingDeliveries
            .map((d) => d.salesOrderId)
            .filter((id): id is string => Boolean(id && !loadedIds.has(id))),
        ),
      ).slice(0, 5);

      if (stillMissingIds.length > 0) {
        const fetched = await Promise.all(
          stillMissingIds.map((id) =>
            apiService.get<any>(`/sales/orders/${id}`).then((r) => r?.data || r).catch(() => null),
          ),
        );
        const validExtras = fetched.filter((so) => so && so.id);
        if (validExtras.length > 0) {
          setAllSalesOrders((prev) => {
            const byId = new Map(prev.map((o: any) => [o.id, o]));
            validExtras.forEach((o: any) => byId.set(o.id, o));
            const merged = Array.from(byId.values());
            tabSessionCache.set(SALES_ORDERS_MODAL_CACHE_KEY, merged);
            return merged;
          });
        }
      }
    })();
  }, [data, allSalesOrders, ensureSalesOrdersLoaded]);

  // Strict point-in-time chronological cumulative reconciliation across all loaded deliveries
  const reconciledData = useMemo(
    () => reconcileDeliveriesPointInTime(data, allSalesOrders, divisions),
    [data, allSalesOrders, divisions],
  );

  // Chevron status counts
  const chevronCounts = useMemo(() => {
    const counts = { ALL: reconciledData.length, DRAFT: 0, CONFIRMED: 0, SHIPPED: 0, DELIVERED: 0, CANCELLED: 0 };
    for (const delivery of reconciledData) {
      const status = deliveryStatus(delivery.status);
      if (status === 'DRAFT' || status === 'CONFIRMED' || status === 'SHIPPED' || status === 'DELIVERED' || status === 'CANCELLED') {
        counts[status]++;
      }
    }
    return counts;
  }, [reconciledData]);

  // Available carriers from data
  const availableCarriers = useMemo(() => {
    const set = new Set<string>();
    reconciledData.forEach(d => { if (d.carrier) set.add(d.carrier); });
    return Array.from(set);
  }, [reconciledData]);

  // Available SOC numbers from data (sorted descending so newest SOCs appear first)
  const availableSocs = useMemo(() => {
    const set = new Set<string>();
    const addSoc = (v?: string | null) => {
      const cleaned = String(v || '').trim();
      if (cleaned && cleaned !== '—') set.add(cleaned);
    };
    reconciledData.forEach((d) => {
      addSoc(d.salesOrderNumber);
      addSoc(d.salesOrder?.orderNumber);
      if (Array.isArray(d.salesOrderNumbers)) {
        d.salesOrderNumbers.forEach((s) => addSoc(s));
      }
      if (Array.isArray(d.itemsSummary)) {
        d.itemsSummary.forEach((it) => addSoc(it.socNumber));
      }
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  }, [reconciledData]);

  // Instantaneous 0ms client-side filtering (no keystroke server refetches)
  const displayedDeliveries = useMemo(() => {
    const searchTerm = search.trim().toLowerCase();
    return reconciledData.filter(d => {
      if (activeChevron !== 'ALL' && deliveryStatus(d.status) !== activeChevron) return false;

      // Division filter
      if (filterDivision) {
        const divId = d.divisionId || (d as any).salesOrder?.divisionId || d.salesOrder?.division?.id;
        if (divId !== filterDivision && d.divisionName !== filterDivision && d.divisionCode !== filterDivision) {
          return false;
        }
      }

      // Carrier filter
      if (filterCarrier && d.carrier?.toLowerCase() !== filterCarrier.toLowerCase()) return false;

      // Customer filter
      if (filterCustomer && d.customerId !== filterCustomer) return false;

      // SOC # filter
      if (filterSoc) {
        const targetSoc = filterSoc.toLowerCase();
        const socCandidates: string[] = [];
        if (d.salesOrderNumber) socCandidates.push(d.salesOrderNumber);
        if (d.salesOrder?.orderNumber) socCandidates.push(d.salesOrder.orderNumber);
        if (Array.isArray(d.salesOrderNumbers)) socCandidates.push(...d.salesOrderNumbers);
        if (Array.isArray(d.itemsSummary)) {
          d.itemsSummary.forEach((it) => { if (it.socNumber) socCandidates.push(it.socNumber); });
        }
        if (!socCandidates.some((s) => String(s).trim().toLowerCase() === targetSoc)) return false;
      }

      // Date Range filter
      if (filterDateFrom && d.deliveryDate && dayjs(d.deliveryDate).isBefore(dayjs(filterDateFrom), 'day')) return false;
      if (filterDateTo && d.deliveryDate && dayjs(d.deliveryDate).isAfter(dayjs(filterDateTo), 'day')) return false;

      // Free-text instant search across DN#, GP#, SOC#, PO#, customer, carrier, tracking, SKU
      if (searchTerm) {
        const socTokens = Array.isArray(d.salesOrderNumbers) ? d.salesOrderNumbers.join(' ') : '';
        const itemTokens = (d.itemsSummary || [])
          .map((it) => `${it.itemCode || ''} ${it.itemName || ''} ${it.socNumber || ''}`)
          .join(' ');
        const haystack = [
          d.deliveryNumber,
          d.gatePassNumber,
          d.salesOrderNumber,
          d.salesOrder?.orderNumber,
          socTokens,
          d.customerPo,
          d.salesOrder?.customerPo,
          d.companyName,
          getCustomerDisplayName(d),
          d.carrier,
          d.trackingNumber,
          itemTokens,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(searchTerm)) return false;
      }

      return true;
    });
  }, [reconciledData, activeChevron, filterDivision, filterCarrier, filterCustomer, filterSoc, filterDateFrom, filterDateTo, search, getCustomerDisplayName]);

  // Clear all filters handler (zero network traffic)
  const handleClearAll = () => {
    setActiveChevron('ALL');
    setFilterDivision(isDivisionRestricted ? selectableDivisions[0]?.id : undefined);
    setFilterCarrier(undefined);
    setFilterCustomer(undefined);
    setFilterSoc(undefined);
    setFilterQuickPeriod('ALL');
    setFilterDateFrom(undefined);
    setFilterDateTo(undefined);
    setSearch('');
    setPage(1);
    message.info('All filters reset');
  };

  // CSV Export
  const handleExportCsv = useCallback(() => {
    if (displayedDeliveries.length === 0) {
      message.warning('No delivery records to export');
      return;
    }
    const headers = ['Delivery #', 'Gate Pass #', 'Customer', 'Delivery Date', 'Expected Date', 'Carrier', 'Tracking #', 'Subtotal', 'Tax', 'Total Amount', 'Status'];
    const rows = displayedDeliveries.map(d => {
      const cust = customers.find(c => c.id === d.customerId);
      const custName = cust?.companyName || cust?.name || d.companyName || d.customerId;
      return [
        `"${d.deliveryNumber}"`,
        `"${d.gatePassNumber || ''}"`,
        `"${custName}"`,
        `"${d.deliveryDate || ''}"`,
        `"${d.expectedDate || ''}"`,
        `"${d.carrier || ''}"`,
        `"${d.trackingNumber || ''}"`,
        d.subtotal || 0,
        d.taxAmount || 0,
        d.totalAmount || 0,
        `"${d.status}"`,
      ];
    });
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `deliveries_export_${dayjs().format('YYYYMMDD_HHmmss')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success('Deliveries exported to CSV');
  }, [displayedDeliveries, customers, message]);

  // Print
  const handlePrint = useCallback(() => {
    const headers = ['Delivery #', 'Customer', 'Date', 'Expected Date', 'Subtotal', 'Tax', 'Total Amount', 'Status'];
    const rows = displayedDeliveries.map(del => [
      del.deliveryNumber,
      getCustomerDisplayName(del),
      del.deliveryDate || '-',
      del.expectedDate || '-',
      `Rs ${formatDecimal(del.subtotal || 0)}`,
      `Rs ${formatDecimal(del.taxAmount || 0)}`,
      `Rs ${formatDecimal(del.totalAmount || 0)}`,
      del.status,
    ]);
    printTableList('Sales Delivery Notes Report', headers, rows);
  }, [displayedDeliveries, getCustomerDisplayName]);

  // Outward Gate Pass Document Print
  const handlePrintOutwardGatePass = useCallback((record: any) => {
    const lines = record.lines || [];

    const dedupeCsvTokens = (values: Array<string | null | undefined>): string[] => {
      const seen = new Set<string>();
      const out: string[] = [];
      values.forEach((val) => {
        if (!val) return;
        String(val)
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s && s !== '-')
          .forEach((tok) => {
            const key = tok.toUpperCase();
            if (!seen.has(key)) {
              seen.add(key);
              out.push(tok);
            }
          });
      });
      return out;
    };

    const extractLineSoc = (l: any): string | undefined => {
      const descMatch = String(l.description || l.itemName || '').match(/\[SOC:\s*([^\]]+)\]/i);
      const raw = l.socNumber || l.salesOrderNumber || l.salesOrder?.orderNumber || descMatch?.[1];
      return raw ? String(raw).trim() : undefined;
    };

    // Calculate unique SOC numbers across line items and delivery header
    const lineSocs = lines.map(extractLineSoc).filter(Boolean) as string[];
    const uniqueSocs = dedupeCsvTokens([
      ...lineSocs,
      record.salesOrderNumber,
      record.salesOrder?.orderNumber,
    ]);
    const socDisplay = uniqueSocs.length > 0
      ? uniqueSocs.join(', ')
      : (record.salesOrderId ? `SOC-${record.salesOrderId.slice(0, 8)}` : '-');

    // Calculate unique customer POs
    const uniquePos = dedupeCsvTokens([
      ...lines.map((l: any) => l.customerPo),
      record.customerPo,
      record.salesOrder?.customerPo,
      record.poNumber,
    ]);
    const poDisplay = uniquePos.length > 0 ? uniquePos.join(', ') : '-';

    // Calculate dispatch frequency (1st time, 2nd time, etc.)
    const soId = record.salesOrderId;
    const sameSoDeliveries = soId ? data.filter((d: any) => d.salesOrderId === soId) : [];
    const dispatchIdx = sameSoDeliveries.findIndex((d: any) => d.id === record.id);
    const dispatchSeqNum = dispatchIdx >= 0 ? dispatchIdx + 1 : (sameSoDeliveries.length > 0 ? sameSoDeliveries.length + 1 : 1);
    const dispatchSequenceText = `${dispatchSeqNum === 1 ? '1st Dispatch (First Time)' : dispatchSeqNum === 2 ? '2nd Dispatch' : dispatchSeqNum === 3 ? '3rd Dispatch' : `${dispatchSeqNum}th Dispatch`}`;

    const matchedCustomer = customers.find((c) => c.id === record.customerId) || record.customer;
    const matchedOrder = allSalesOrders.find((o: any) => o.id === record.salesOrderId) || record.salesOrder;
    const resolvedDivId = record.divisionId || matchedOrder?.divisionId || matchedOrder?.division?.id || matchedCustomer?.divisionId || modalDivisionId;
    const matchedDiv = divisions.find((d) => d.id === resolvedDivId);
    const cleanDivisionName = String(matchedDiv?.name || record.divisionName || 'Spoke Division')
      .replace(/\s*\(DIV-[^)]+\)$/i, '')
      .trim() || 'Spoke Division';

    const formatDispatchOrdinal = (n: number): string => {
      const safe = Math.max(1, Math.round(n));
      const mod100 = safe % 100;
      if (mod100 >= 11 && mod100 <= 13) return `${safe}th Dispatch`;
      switch (safe % 10) {
        case 1: return `${safe}st Dispatch`;
        case 2: return `${safe}nd Dispatch`;
        case 3: return `${safe}rd Dispatch`;
        default: return `${safe}th Dispatch`;
      }
    };

    const shippedStatuses = DISPATCHED_DN_STATUSES;

    // Build accurate per-SOC chronological dispatch sequences from backend summary & delivery register
    const summaryBySoc = new Map<string, any>();
    (Array.isArray(record.salesOrdersSummary) ? record.salesOrdersSummary : []).forEach((s: any) => {
      if (s?.socNumber) summaryBySoc.set(String(s.socNumber).trim().toUpperCase(), s);
    });

    const getDelivSocs = (del: any): string[] => {
      const dLines = Array.isArray(del?.lines) ? del.lines : [];
      return dedupeCsvTokens([
        del?.salesOrderNumber,
        del?.salesOrder?.orderNumber,
        ...dLines.map((dl: any) => extractLineSoc(dl)),
      ]);
    };

    // Sort all known non-cancelled deliveries chronologically: deliveryDate ASC, createdAt ASC, deliveryNumber ASC
    const allChronoDeliveries = [...data]
      .filter((d: any) => {
        const st = String(d?.status || 'DRAFT').toUpperCase();
        if (st === 'CANCELLED') return false;
        return shippedStatuses.has(st) || (record.id && d.id === record.id);
      })
      .sort((a: any, b: any) => {
        const da = String(a?.deliveryDate || '').slice(0, 10);
        const db = String(b?.deliveryDate || '').slice(0, 10);
        if (da !== db) return da.localeCompare(db);
        const ca = String(a?.createdAt || '');
        const cb = String(b?.createdAt || '');
        if (ca !== cb) return ca.localeCompare(cb);
        return String(a?.deliveryNumber || '').localeCompare(String(b?.deliveryNumber || ''));
      });

    if (record.id && !allChronoDeliveries.some((d: any) => d.id === record.id)) {
      allChronoDeliveries.push(record);
    }

    const socSeqLookup = new Map<string, { dispatchOrdinal: number; dispatchLabel: string; totalSocDispatches: number; isFinalDispatch?: boolean }>();
    uniqueSocs.forEach((soc) => {
      const key = soc.toUpperCase();
      const fromBackend = summaryBySoc.get(key);
      if (fromBackend?.dispatchOrdinal) {
        socSeqLookup.set(key, {
          dispatchOrdinal: Number(fromBackend.dispatchOrdinal),
          dispatchLabel: fromBackend.dispatchLabel || formatDispatchOrdinal(Number(fromBackend.dispatchOrdinal)),
          totalSocDispatches: Number(fromBackend.totalSocDispatches || fromBackend.dispatchOrdinal),
          isFinalDispatch: Boolean(fromBackend.isFinalDispatch),
        });
        return;
      }

      const matchingDelivs = allChronoDeliveries.filter((d: any) =>
        getDelivSocs(d).some((ds) => ds.toUpperCase() === key),
      );
      if (matchingDelivs.length > 0) {
        const idx = record.id ? matchingDelivs.findIndex((d: any) => d.id === record.id) : matchingDelivs.length - 1;
        const ord = idx >= 0 ? idx + 1 : matchingDelivs.length + 1;
        const tot = idx >= 0 ? matchingDelivs.length : matchingDelivs.length + 1;
        socSeqLookup.set(key, {
          dispatchOrdinal: ord,
          dispatchLabel: formatDispatchOrdinal(ord),
          totalSocDispatches: tot,
          isFinalDispatch: Boolean(fromBackend?.isCompleted),
        });
      } else {
        const ord = Number(dispatchSeqNum) || 1;
        socSeqLookup.set(key, {
          dispatchOrdinal: ord,
          dispatchLabel: formatDispatchOrdinal(ord),
          totalSocDispatches: ord,
        });
      }
    });

    // Helper: prior shipped qty across other confirmed/shipped/delivered DNs strictly matching (soc, itemId/itemCode)
    const getPriorShippedForSocItem = (soc: string | undefined, itemId: string | undefined, itemCode: string | undefined): number => {
      if (!soc) return 0;
      const socKey = soc.toUpperCase();
      let sum = 0;
      allChronoDeliveries.forEach((d: any) => {
        if (record.id && d.id === record.id) return;
        const st = String(d?.status || '').toUpperCase();
        if (!shippedStatuses.has(st)) return;
        (d.lines || []).forEach((dl: any) => {
          const dlSoc = extractLineSoc(dl) || (d.salesOrder?.orderNumber ? String(d.salesOrder.orderNumber).trim() : undefined);
          if (!dlSoc || dlSoc.toUpperCase() !== socKey) return;
          const matchesItem =
            (itemId && (dl.itemId === itemId || dl.item?.id === itemId)) ||
            (itemCode && (dl.itemCode === itemCode || dl.item?.itemCode === itemCode));
          if (matchesItem) {
            sum += Number(dl.quantity || 0);
          }
        });
      });
      return sum;
    };

    const computedItems = lines.map((it: any, idx: number) => {
      const lineSoc = extractLineSoc(it) || (uniqueSocs.length === 1 ? uniqueSocs[0] : undefined);
      const linkedOrder = (lineSoc ? allSalesOrders.find((o: any) => o.orderNumber === lineSoc) : undefined) || matchedOrder;
      const linkedOrderItem = linkedOrder?.items?.find((oi: any) =>
        (it.itemId && oi.itemId === it.itemId) || (it.itemCode && (oi.item?.itemCode === it.itemCode || oi.itemCode === it.itemCode))
      );

      const orderQty = it.orderQuantity != null
        ? Number(it.orderQuantity)
        : (it.orderedQuantity != null
          ? Number(it.orderedQuantity)
          : (linkedOrderItem?.quantity != null ? Number(linkedOrderItem.quantity) : undefined));
      const currentQty = Number(it.quantity) || 1;

      const isRecordAlreadyShipped = shippedStatuses.has(String(record.status || '').toUpperCase());
      let bal: number | undefined;
      if (it.balanceQuantity != null && isRecordAlreadyShipped) {
        bal = Number(it.balanceQuantity);
      } else if (it.orderBalance != null) {
        bal = Number(it.orderBalance) - currentQty;
      } else if (orderQty != null) {
        const priorConfirmedOther = getPriorShippedForSocItem(lineSoc, it.itemId, it.itemCode || it.item?.itemCode);
        const soShipped = Number(linkedOrderItem?.shippedQuantity ?? 0);
        const priorShipped = isRecordAlreadyShipped
          ? Math.max(soShipped, priorConfirmedOther + currentQty)
          : Math.max(soShipped, priorConfirmedOther) + currentQty;
        bal = Math.max(0, orderQty - priorShipped);
      }

      const recUnits = resolveDeliveryUnits(record, divisions, true);
      const uom =
        normalizeSalesUomCode(it.uom?.code || it.uomCode || it.uom || it.item?.salesUom?.code || it.item?.baseUom?.code) ||
        recUnits.uom;
      const isMeter = isMeterUomCode(uom);
      const pkgUnit = formatPkgUnitLabel(it.packagingUnit || it.item?.packagingUnit, uom, true);
      const pkgSize = Number(it.packagingSize || it.item?.packagingSize) || (isMeter ? 250 : uom === 'KG' ? 1 : 10);
      const pkgQty = it.packageQuantity != null
        ? Number(it.packageQuantity)
        : (pkgSize > 1 ? Number((currentQty / pkgSize).toFixed(2)) : undefined);
      const finWpm = it.finishedWeightPerMeter ?? it.item?.finishedWeightPerMeter;
      const rawWpm = it.weightPerMeter ?? it.item?.weightPerMeter;
      const effectiveWpm = isMeter
        ? ((finWpm != null && Number(finWpm) > 0) ? Number(finWpm) : ((rawWpm != null && Number(rawWpm) > 0) ? Number(rawWpm) : 0))
        : 0;
      const meterWeightKg = isMeter && effectiveWpm > 0
        ? Number((currentQty * effectiveWpm).toFixed(3))
        : (isMeter && it.totalWeightKg != null ? Number(it.totalWeightKg) : undefined);

      const rawItemName = it.item?.name || it.itemName || it.description || `Delivered Product ${idx + 1}`;
      const cleanItemName = String(rawItemName)
        .replace(/\s*\[(?:SOC|Batch):\s*[^\]]+\]/gi, '')
        .replace(/\s*\(\d+(?:\.\d+)?\s*(?:CTN|Carton|Coil|Coils)[^)]*\)/gi, '')
        .trim();

      const seqMeta = lineSoc ? socSeqLookup.get(lineSoc.toUpperCase()) : undefined;
      const rowOrdinal = it.dispatchOrdinal != null ? Number(it.dispatchOrdinal) : seqMeta?.dispatchOrdinal;
      const rowTotalDispatches = it.totalSocDispatches != null ? Number(it.totalSocDispatches) : seqMeta?.totalSocDispatches;
      const rowLabel = it.dispatchLabel || seqMeta?.dispatchLabel || (rowOrdinal ? formatDispatchOrdinal(rowOrdinal) : undefined);
      const safeBal = bal != null ? Math.max(0, Math.round(bal * 100) / 100) : undefined;
      const rowIsFinal = it.isFinalDispatch !== undefined
        ? Boolean(it.isFinalDispatch)
        : (orderQty != null && safeBal != null && safeBal <= 0.001);

      return {
        itemCode: it.itemCode || it.item?.itemCode || `SKU-00${idx + 1}`,
        itemName: cleanItemName,
        socNumber: lineSoc,
        customerPo: it.customerPo || linkedOrder?.customerPo || (uniquePos.length === 1 ? uniquePos[0] : undefined),
        orderQuantity: orderQty,
        quantity: currentQty,
        balanceQuantity: safeBal,
        dispatchOrdinal: rowOrdinal,
        dispatchLabel: rowLabel,
        totalSocDispatches: rowTotalDispatches,
        isFinalDispatch: rowIsFinal,
        uom,
        packageQuantity: pkgQty,
        packagingUnit: pkgUnit,
        packagingSize: pkgSize > 0 ? pkgSize : undefined,
        packaging: pkgQty != null && pkgQty > 0 ? `${formatQtyClean(pkgQty)} ${pkgUnit}` : (it.packaging || `${formatQtyClean(currentQty)} ${uom}`),
        weightKg: meterWeightKg,
        weightPerMeter: effectiveWpm > 0 ? effectiveWpm : undefined,
        remarks: [batchTagText(it.description), it.remarks || it.notes].filter(Boolean).join('. ') || '-',
      };
    });

    const dispatchSequences = uniqueSocs.map((soc) => {
      const meta = socSeqLookup.get(soc.toUpperCase());
      const matchingItems = computedItems.filter((ci: any) => ci.socNumber && ci.socNumber.toUpperCase() === soc.toUpperCase());
      const allSocLinesFinal = meta?.isFinalDispatch !== undefined
        ? meta.isFinalDispatch
        : (matchingItems.length > 0 && matchingItems.every((ci: any) => ci.balanceQuantity != null && ci.balanceQuantity <= 0.001));
      const ord = meta?.dispatchOrdinal || 1;
      return {
        socNumber: soc,
        dispatchOrdinal: ord,
        dispatchLabel: meta?.dispatchLabel || formatDispatchOrdinal(ord),
        totalSocDispatches: meta?.totalSocDispatches || ord,
        isFinalDispatch: allSocLinesFinal,
      };
    });

    const dispatchSequenceSummary = dispatchSequences.length > 0
      ? dispatchSequences.map((s) => `${s.socNumber}: ${s.dispatchLabel}`).join(' · ')
      : dispatchSequenceText;

    printGatePassDocument({
      passType: 'OUTWARD',
      gatePassNo: record.gatePassNumber?.trim() || `GP-OUT-${record.deliveryNumber?.replace(/[^a-zA-Z0-9]/g, '') || Date.now().toString().slice(-6)}`,
      referenceNo: record.deliveryNumber,
      customerPo: poDisplay,
      socNumber: socDisplay,
      divisionName: cleanDivisionName,
      dispatchSequence: dispatchSequenceSummary,
      dispatchSequences,
      date: record.deliveryDate ? dayjs(record.deliveryDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
      time: dayjs().format('hh:mm A'),
      partyName: record.companyName || matchedCustomer?.companyName || matchedCustomer?.name || getCustomerDisplayName(record.customerId) || 'Valued Customer',
      vehicleNumber: record.vehicleNo || record.vehicleNumber || record.trackingNumber || 'Company Vehicle Fleet',
      driverName: record.driverName || record.driver || 'Driver on Duty',
      driverCnic: record.driverCnic || record.cnic,
      transporter: record.carrier || record.transporter || 'PWI Logistics Dispatch',
      remarks: record.notes || 'Outward customer delivery dispatch under security authorization',
      items: computedItems,
    });
  }, [allSalesOrders, customers, data, divisions, getCustomerDisplayName, modalDivisionId]);

  const handleCreate = useCallback(async () => {
    setEditingItem(null);
    setSelectedSoInfo(null);
    setCustomerCreditStatus(null);
    setCustomerSalesOrders([]);
    setCustomerPos([]);
    setModalDivisionId(filterDivision || undefined);
    form.resetFields();
    form.setFieldsValue({
      divisionId: filterDivision || undefined,
      subtotal: 0, taxAmount: 0, totalAmount: 0,
      deliveryDate: dayjs().format('YYYY-MM-DD'),
      expectedDate: dayjs().add(3, 'day').format('YYYY-MM-DD'),
      gatePassNumber: nextGatePassSuggestion || 'GP-0001',
    });
    setLineItems([]);
    setModalVisible(true);
    try {
      const [, gpRes] = await Promise.all([
        ensureSalesOrdersLoaded(false),
        apiService.get<any>('/sales/deliveries/next-gate-pass').catch(() => null),
      ]);
      const suggestedGp = gpRes?.data?.nextGatePassNumber || gpRes?.nextGatePassNumber;
      if (suggestedGp) {
        setNextGatePassSuggestion(suggestedGp);
        const currentVal = form.getFieldValue('gatePassNumber');
        if (!currentVal || currentVal === nextGatePassSuggestion || currentVal === 'GP-0001') {
          form.setFieldValue('gatePassNumber', suggestedGp);
        }
      }
    } catch { /* ignore */ }
  }, [ensureSalesOrdersLoaded, form, filterDivision, nextGatePassSuggestion]);

  // Register action buttons into Main Header (Top Application Header)
  useEffect(() => {
    const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
    setHeaderActions([
      {
        key: 'new-delivery',
        node: canCreate ? (
          <Button
            className="btn-new-invoice"
            icon={<PlusOutlined />}
            onClick={handleCreate}
          >
            + New Delivery
          </Button>
        ) : null,
      },
      {
        key: 'refresh',
        node: (
          <Button
            className="btn-inv-white"
            icon={<ReloadOutlined />}
            onClick={() => void fetchData({ forceRefresh: true })}
          >
            Refresh
          </Button>
        ),
      },
      {
        key: 'csv',
        node: canExport ? (
          <Button
            className="btn-inv-white"
            icon={<FileExcelOutlined />}
            onClick={handleExportCsv}
          >
            CSV
          </Button>
        ) : null,
      },
      {
        key: 'print',
        node: canPrint ? (
          <Button
            className="btn-inv-white"
            icon={<PrinterOutlined />}
            onClick={handlePrint}
          >
            Print
          </Button>
        ) : null,
      },
    ], routeTabId);

    return () => {
      clearHeaderActions(routeTabId);
    };
  }, [routeTabId, canCreate, canExport, canPrint, handleCreate, handleExportCsv, handlePrint, fetchData]);

  const handleModalDivisionChange = (divisionId?: string) => {
    setModalDivisionId(divisionId);
    form.setFieldsValue({
      divisionId,
      customerId: undefined,
      warehouseId: undefined,
      salesOrderId: undefined,
      salesOrderIds: [],
      customerPo: undefined,
    });
    setSelectedSoInfo(null);
    setLineItems([]);
    setCustomerSalesOrders([]);
    setCustomerPos([]);
  };

  const handleCustomerChange = (customerId: string) => {
    form.setFieldsValue({ customerId, salesOrderId: undefined, salesOrderIds: [], customerPo: undefined });
    setSelectedSoInfo(null);
    setLineItems([]);
    if (customerId) {
      apiService
        .get<any>(`/sales/receipts/customer/${customerId}/credit-status`)
        .then((res) => setCustomerCreditStatus(res?.data || res))
        .catch(() => setCustomerCreditStatus(null));
    } else {
      setCustomerCreditStatus(null);
    }

    const currentDivId = modalDivisionId || form.getFieldValue('divisionId');

    // Filter active orders for this customer (not cancelled, has balance or status != DELIVERED)
    // AND matching division if division is selected
    const matchingOrders = allSalesOrders.filter((so: any) => {
      if (so.customerId !== customerId) return false;
      if (currentDivId) {
        const soDiv = so.divisionId || so.division_id || so.division?.id;
        if (soDiv && soDiv !== currentDivId) return false;
      }
      const status = (so.status || '').toUpperCase();
      if (status === 'CANCELLED') return false;
      if (so.items && Array.isArray(so.items) && so.items.length > 0) {
        const remaining = so.items.reduce((acc: number, it: any) => {
          const qty = Number(it.quantity) || 0;
          const shipped = Number(it.shippedQuantity ?? it.shipped_quantity) || 0;
          return acc + Math.max(0, qty - shipped);
        }, 0);
        return remaining > 0;
      }
      return status !== 'DELIVERED';
    });

    setCustomerSalesOrders(matchingOrders);

    // Extract unique non-empty PO numbers
    const pos = Array.from(new Set(matchingOrders.map((o: any) => o.customerPo).filter((p: any) => Boolean(p && String(p).trim())))) as string[];
    setCustomerPos(pos);
  };

  const handleSalesOrdersChange = (soIds: string | string[], preMatchedOrder?: any) => {
    const ids = Array.isArray(soIds) ? soIds : (soIds ? [soIds] : []);
    if (ids.length === 0) {
      form.setFieldsValue({ salesOrderIds: [], salesOrderId: undefined });
      setSelectedSoInfo(null);
      setLineItems([]);
      return;
    }

    const selectedOrders = ids
      .map(id => preMatchedOrder?.id === id ? preMatchedOrder : allSalesOrders.find((o: any) => o.id === id) || customerSalesOrders.find((o: any) => o.id === id))
      .filter(Boolean);

    if (selectedOrders.length === 0) {
      setSelectedSoInfo(null);
      return;
    }

    const linkedOrderNumbers = selectedOrders.map((o: any) => o.orderNumber).filter(Boolean);
    const linkedPos = Array.from(new Set(selectedOrders.map((o: any) => o.customerPo).filter(Boolean))) as string[];

    form.setFieldsValue({
      salesOrderIds: ids,
      salesOrderId: ids[0],
      customerPo: linkedPos.length > 0 ? linkedPos.join(', ') : form.getFieldValue('customerPo'),
      expectedDate: selectedOrders[0]?.deliveryDate ? dayjs(selectedOrders[0].deliveryDate).format('YYYY-MM-DD') : form.getFieldValue('expectedDate'),
    });

    // Populate balance lines from ALL selected SOCs, strictly accounting for prior dispatches
    const allPendingLines: ERPLine[] = [];
    selectedOrders.forEach((order: any) => {
      // Map already dispatched quantities per item from prior deliveries strictly for THIS specific SOC
      // Accounting for multi-SOC deliveries where each line carries its own SOC in [SOC: ...]
      const itemDispatchedMap: Record<string, number> = {};
      data.forEach((del: any) => {
        if ((del.status || '').toUpperCase() === 'CANCELLED') return;
        if (editingItem && del.id === editingItem.id) return;

        (del.lines || []).forEach((l: any) => {
          const lSoc = l.socNumber || l.salesOrderNumber || (l.description?.match(/\[SOC:\s*([^\]]+)\]/i)?.[1]?.trim()) || (l.description?.match(/SOC[:\s]+(SOC-[A-Za-z0-9-]+|[0-9A-Za-z-]+)/i)?.[1]?.trim());
          const matchesThisOrder = lSoc ? (lSoc === order.orderNumber) : (del.salesOrderId === order.id || del.salesOrderNumber === order.orderNumber);
          if (!matchesThisOrder) return;

          const keyById = String(l.itemId || l.item_id || '');
          const keyByCode = String(l.itemCode || '');
          const qty = Number(l.quantity) || 0;
          if (keyById) itemDispatchedMap[keyById] = (itemDispatchedMap[keyById] || 0) + qty;
          if (keyByCode && keyByCode !== keyById) itemDispatchedMap[keyByCode] = (itemDispatchedMap[keyByCode] || 0) + qty;
        });
      });

      const orderLines: ERPLine[] = (order.items || [])
        .map((it: any, idx: number) => {
          const qty = Number(it.quantity) || 0;
          const dbShipped = Number(it.shippedQuantity ?? it.shipped_quantity) || 0;
          const keyById = String(it.itemId || it.item_id || '');
          const keyByCode = String(it.item?.itemCode || it.itemCode || '');
          const priorShipped = (keyById ? itemDispatchedMap[keyById] : 0) || (keyByCode ? itemDispatchedMap[keyByCode] : 0) || 0;
          const totalAlreadyShipped = Math.max(dbShipped, priorShipped);
          const balance = Math.max(0, qty - totalAlreadyShipped);

          const itemObj = it.item || {};
          const itemName = itemObj.name || it.description || 'Product';
          const itemCodeStr = String(itemObj.itemCode ?? itemObj.item_code ?? it.itemCode ?? '');
          const matchedOrderDiv = divisions.find((d) => d.id === (order.divisionId || order.division?.id || modalDivisionId));
          const fallbackDivUom = resolveDivisionDefaultUom(
            matchedOrderDiv?.divisionCode || order.division?.divisionCode,
            matchedOrderDiv?.name || order.division?.name,
          );
          const uomCodeStr =
            normalizeSalesUomCode(it.uom?.code ?? it.uom?.name ?? itemObj.salesUom?.code ?? itemObj.baseUom?.code) ||
            fallbackDivUom;
          const isMeter = isMeterUomCode(uomCodeStr);
          const isCsItem = /\(cs\)/i.test(itemName) || /spk-011|spk-012/i.test(itemCodeStr);
          const defaultPkgGross = isMeter ? 250 : uomCodeStr === 'KG' ? 1 : (isCsItem ? 10.556 : 10);
          let pkgSize = Number(itemObj.packagingSize ?? itemObj.packaging_size) || defaultPkgGross;
          if (pkgSize <= 1 && isMeter) {
            const lower = itemName.toLowerCase();
            if (lower.includes('5 mm') || lower.includes('6 mm')) pkgSize = 500;
            else if (lower.includes('7 mm') || lower.includes('8 mm')) pkgSize = 250;
          }
          const pkgUnit = formatPkgUnitLabel(itemObj.packagingUnit ?? itemObj.packaging_unit, uomCodeStr);
          const pkgQty = pkgSize > 1 ? Number((balance / pkgSize).toFixed(2)) : balance;
          const unitPrice = Number(it.unitPrice ?? it.unit_price) || 0;
          const rawTaxRate = it.taxRate ?? it.tax_rate;
          const taxRate = rawTaxRate !== undefined && rawTaxRate !== null ? Number(rawTaxRate) : 18;
          const weightPerMeter = itemObj.weightPerMeter ?? itemObj.weight_per_meter ?? null;
          const finishedWeightPerMeter = itemObj.finishedWeightPerMeter ?? itemObj.finished_weight_per_meter ?? null;

          return {
            id: `so-line-${order.id}-${idx}-${Date.now()}`,
            itemId: it.itemId || it.item_id,
            itemCode: itemObj.itemCode ?? itemObj.item_code ?? it.itemCode,
            itemName,
            uomId: it.uomId ?? it.uom_id,
            uomCode: uomCodeStr,
            packagingSize: pkgSize,
            packagingUnit: pkgUnit,
            packageQuantity: pkgQty,
            weightPerMeter,
            finishedWeightPerMeter,
            quantity: balance,
            rate: unitPrice,
            taxPercent: taxRate,
            discountPercent: 0,
            lineTotal: Math.round(balance * unitPrice * (1 + taxRate / 100) * 100) / 100,
            salesOrderId: order.id,
            salesOrderNumber: order.orderNumber,
            customerPo: order.customerPo,
            orderQuantity: qty,
            pastReceived: totalAlreadyShipped,
            orderBalance: balance,
          };
        })
        .filter((line: ERPLine) => Number(line.quantity || 0) > 0);

      allPendingLines.push(...orderLines);
    });

    setLineItems(allPendingLines);
    setSelectedSoInfo({
      orderNumber: linkedOrderNumbers.join(', '),
      customerPo: linkedPos.join(', '),
      pendingCount: allPendingLines.length,
    });
    if (allPendingLines.length === 0 && selectedOrders.length > 0) {
      Modal.info({
        title: 'SOC 100% Fulfilled',
        content: `All items for the selected Sales Order Confirmation (${linkedOrderNumbers.join(', ')}) have already been completely dispatched in prior deliveries! No pending balance remains to dispatch.`,
      });
    } else {
      message.success(`${selectedOrders.length} SOC(s) linked: ${allPendingLines.length} pending balance item(s) loaded`);
    }
  };

  const handleSalesOrderChange = handleSalesOrdersChange;

  // An item added by hand is dispatched against the first linked SOC (the server
  // applies the same rule), so show that SOC on the line and offer its batches.
  const handleLineItemsChange = (lines: ERPLine[]) => {
    const linked = form.getFieldValue('salesOrderIds');
    const orderId = (Array.isArray(linked) ? linked[0] : linked) || form.getFieldValue('salesOrderId');
    const order = orderId ? [...allSalesOrders, ...customerSalesOrders].find((o: any) => o.id === orderId) : null;
    setLineItems(order?.orderNumber
      ? lines.map((l) => (l.itemId && !lineSocNo(l)
        ? { ...l, salesOrderId: order.id, salesOrderNumber: order.orderNumber, customerPo: l.customerPo || order.customerPo }
        : l))
      : lines);
  };

  const handleCustomerPoChange = (po: string) => {
    form.setFieldValue('customerPo', po);
    const matchedOrders = customerSalesOrders.filter((o: any) => o.customerPo === po);
    if (matchedOrders.length > 0) {
      handleSalesOrdersChange(matchedOrders.map((o: any) => o.id));
    }
  };

  const buildCurrentDeliveryDraft = () => {
    const values = form.getFieldsValue();
    const matchedCustomer = customers.find(c => c.id === values.customerId);
    const custName = matchedCustomer ? (matchedCustomer.companyName || matchedCustomer.name) : 'Customer';
    const soIds = Array.isArray(values.salesOrderIds) ? values.salesOrderIds : (values.salesOrderId ? [values.salesOrderId] : []);
    const matchedOrders = allSalesOrders.filter(o => soIds.includes(o.id));
    const uniqueOrderNumbers = Array.from(
      new Set([
        ...matchedOrders.map(o => o.orderNumber),
        ...lineItems.map(l => l.salesOrderNumber),
      ].filter(Boolean))
    );
    const orderNumbers = uniqueOrderNumbers.join(', ');
    const uniquePoNumbers = Array.from(new Set(matchedOrders.map(o => o.customerPo).filter(Boolean)));
    const warehouse = warehouses.find(w => w.id === values.warehouseId);
    const matchedDivision = divisions.find(d => d.id === (values.divisionId || modalDivisionId || matchedCustomer?.divisionId));
    const draftSummary = summarizeLinesTaxVerification(lineItems, 18);

    return {
      id: editingItem?.id || 'draft-preview',
      deliveryNumber: editingItem?.deliveryNumber || 'DRAFT-DN',
      salesOrderId: soIds[0] || values.salesOrderId,
      salesOrderNumber: orderNumbers || (values.salesOrderId ? `SO-${values.salesOrderId.slice(0, 8)}` : undefined),
      salesOrder: matchedOrders[0],
      customerPo: values.customerPo || uniquePoNumbers.join(', '),
      customerId: values.customerId,
      companyName: custName,
      customer: matchedCustomer,
      divisionId: values.divisionId || modalDivisionId,
      divisionName: matchedDivision?.name,
      deliveryDate: values.deliveryDate || dayjs().format('YYYY-MM-DD'),
      expectedDate: values.expectedDate,
      warehouseId: values.warehouseId,
      warehouseName: warehouse?.name,
      carrier: values.carrier || 'PWI Logistics Dispatch',
      trackingNumber: values.trackingNumber || '-',
      gatePassNumber: values.gatePassNumber?.trim() || editingItem?.gatePassNumber || null,
      notes: values.notes,
      subtotal: draftSummary.subtotal,
      taxAmount: draftSummary.taxAmount,
      totalAmount: draftSummary.grandTotal,
      status: editingItem?.status || 'DRAFT',
      lines: lineItems.map((l, idx) => {
        const uom = l.uomCode || 'M';
        const qty = Number(l.quantity) || 1;
        const rate = Number(l.rate) || 0;
        const taxPct = l.taxPercent !== undefined && l.taxPercent !== null ? Number(l.taxPercent) : 18;
        const lineSub = Math.round(qty * rate * 100) / 100;
        const lineTax = Math.round(lineSub * (taxPct / 100) * 100) / 100;
        const lineTot = Math.round((lineSub + lineTax) * 100) / 100;
        const isMeter = isMeterUomCode(uom);
        const effWpm = isMeter
          ? ((l.finishedWeightPerMeter != null && Number(l.finishedWeightPerMeter) > 0)
            ? Number(l.finishedWeightPerMeter)
            : ((l.weightPerMeter != null && Number(l.weightPerMeter) > 0) ? Number(l.weightPerMeter) : 0))
          : 0;
        const totalWeightKg = isMeter && effWpm > 0 ? Number((qty * effWpm).toFixed(3)) : undefined;
        return {
          id: l.id || `line-${idx}`,
          itemId: l.itemId,
          itemCode: l.itemCode,
          packingStyle: chosenPackingStyleOf(l) || null,
          description: (l.itemName || (l as any).description || 'Item') + (l.salesOrderNumber ? ` [SOC: ${l.salesOrderNumber}]` : '') + lineBatchTag(l as BatchLine),
          itemName: l.itemName || 'Item',
          salesOrderNumber: l.salesOrderNumber,
          socNumber: l.salesOrderNumber,
          customerPo: l.customerPo,
          orderQuantity: l.orderQuantity,
          orderBalance: l.orderBalance,
          quantity: qty,
          packageQuantity: l.packageQuantity,
          packagingUnit: l.packagingUnit,
          packagingSize: l.packagingSize,
          uomCode: uom,
          weightPerMeter: l.weightPerMeter ?? null,
          finishedWeightPerMeter: l.finishedWeightPerMeter ?? null,
          ...(totalWeightKg != null ? { totalWeightKg } : {}),
          unitPrice: rate,
          taxAmount: lineTax,
          lineTotal: lineTot,
        };
      }),
    };
  };

  const handleModalPreviewGatePass = () => {
    const draft = buildCurrentDeliveryDraft();
    if (draft.lines.length === 0) {
      message.warning('Please add at least one line item to preview the gate pass');
      return;
    }
    handlePrintOutwardGatePass(draft as any);
  };

  // Delivery challan with the packing style of each line (from Daily Packing Entry).
  const printDeliveryChallanWithPackingStyles = async (delivery: any) => {
    let printable = delivery;
    try {
      const lines = delivery?.lines || delivery?.items || [];
      const map = await loadPackingStylesForSocs(collectDeliverySocs(lines, delivery));
      printable = withPackingStyleText(delivery, map);
    } catch {
      printable = delivery;
    }
    // A line that names its batch prints exactly that batch and packing mode.
    printable = {
      ...printable,
      lines: printable?.lines?.map((l: any) => {
        const batch = batchTagText(l.description);
        if (!batch) return l;
        return {
          ...l,
          description: stripBatchTag(l.description),
          packingStyleText: l.packingStyle ? `${l.packingStyle}, ${batch}` : batch,
        };
      }),
    };
    printDeliveryNoteDocument(printable);
  };

  const handleModalPrintChallan = async () => {
    const draft = buildCurrentDeliveryDraft();
    if (draft.lines.length === 0) {
      message.warning('Please add at least one line item to print the delivery challan');
      return;
    }
    await printDeliveryChallanWithPackingStyles(draft);
  };

  const handleEdit = async (record: SalesDelivery) => {
    setEditingItem(record);
    let fullDelivery = record;
    let loadedOrders = allSalesOrders;
    try {
      const [response, soList] = await Promise.all([
        apiService.get<any>(`/sales/deliveries/${record.id}`),
        ensureSalesOrdersLoaded(false),
      ]);
      fullDelivery = (response as any)?.data || response;
      if (Array.isArray(soList) && soList.length > 0) loadedOrders = soList;
    } catch {
      // fallback to record
    }

    const matchedCustomer = customers.find(c => c.id === fullDelivery.customerId);
    const matchedWh = warehouses.find(w => w.id === fullDelivery.warehouseId);
    const matchedOrder = loadedOrders.find((o: any) => o.id === fullDelivery.salesOrderId);
    const resolvedDivId = (fullDelivery as any).divisionId || matchedCustomer?.divisionId || (matchedOrder?.divisionId || matchedOrder?.division?.id) || matchedWh?.divisionId;
    setModalDivisionId(resolvedDivId || undefined);

    if (fullDelivery.customerId) {
      const orders = loadedOrders.filter((o: any) => {
        if (o.customerId !== fullDelivery.customerId) return false;
        if (resolvedDivId) {
          const soDiv = o.divisionId || o.division_id || o.division?.id;
          if (soDiv && soDiv !== resolvedDivId) return false;
        }
        return true;
      });
      setCustomerSalesOrders(orders);
      const pos = Array.from(new Set(orders.map((o: any) => o.customerPo).filter((p: any) => Boolean(p && String(p).trim())))) as string[];
      setCustomerPos(pos);
    }
    if (fullDelivery.salesOrderId) {
      if (matchedOrder) {
        setSelectedSoInfo({
          orderNumber: matchedOrder.orderNumber,
          customerPo: (fullDelivery as any).customerPo || matchedOrder.customerPo,
          pendingCount: fullDelivery.lines?.length || 0,
        });
      }
    } else {
      setSelectedSoInfo(null);
    }

    form.setFieldsValue({
      divisionId: resolvedDivId,
      salesOrderId: fullDelivery.salesOrderId,
      salesOrderIds: fullDelivery.salesOrderId ? [fullDelivery.salesOrderId] : [],
      customerPo: (fullDelivery as any).customerPo || (fullDelivery as any).salesOrder?.customerPo,
      customerId: fullDelivery.customerId,
      deliveryDate: fullDelivery.deliveryDate ? dayjs(fullDelivery.deliveryDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
      expectedDate: fullDelivery.expectedDate ? dayjs(fullDelivery.expectedDate).format('YYYY-MM-DD') : undefined,
      warehouseId: fullDelivery.warehouseId,
      carrier: fullDelivery.carrier,
      trackingNumber: fullDelivery.trackingNumber,
      gatePassNumber: fullDelivery.gatePassNumber || '',
      notes: fullDelivery.notes,
    });
    if (fullDelivery.lines && Array.isArray(fullDelivery.lines) && fullDelivery.lines.length > 0) {
      const editUnits = resolveDeliveryUnits(fullDelivery, divisions);
      const editLines: BatchLine[] = fullDelivery.lines.map((l: any, idx: number) => {
        const descSocMatch = String(l.description || '').match(/\[SOC:\s*([^\]]+)\]/i);
        const lineSocNo = l.salesOrderNumber || l.salesOrder?.orderNumber || descSocMatch?.[1]?.trim() || matchedOrder?.orderNumber;
        const lineOrder = (lineSocNo ? loadedOrders.find((o: any) => o.orderNumber === lineSocNo) : undefined) || matchedOrder;
        const lineOrderItem = lineOrder?.items?.find((oi: any) =>
          (l.itemId && oi.itemId === l.itemId) || (l.item?.itemCode && oi.item?.itemCode === l.item.itemCode)
        );
        const rawItemName = l.item?.name || l.description || 'Item';
        const cleanItemName = String(rawItemName)
          .replace(/\s*\[(?:SOC|Batch):\s*[^\]]+\]/gi, '')
          .replace(/\s*\(\d+(?:\.\d+)?\s*(?:CTN|Carton|Coil|Coils)[^)]*\)/gi, '')
          .trim();
        const resolvedUom =
          normalizeSalesUomCode(l.uom?.code || l.uomCode || l.item?.salesUom?.code || l.item?.baseUom?.code) ||
          editUnits.uom;
        const resolvedQty = Number(l.quantity) || 1;
        const pkgSize = Number(l.item?.packagingSize || l.packagingSize) || (isMeterUomCode(resolvedUom) ? 250 : resolvedUom === 'KG' ? 1 : 10);
        const pkgUnit = formatPkgUnitLabel(l.item?.packagingUnit || l.packagingUnit, resolvedUom, true);
        const pkgQty = pkgSize > 1 ? Number((resolvedQty / pkgSize).toFixed(2)) : undefined;
        const lineOrderQty = l.orderQuantity != null
          ? Number(l.orderQuantity)
          : (lineOrderItem?.quantity != null ? Number(lineOrderItem.quantity) : undefined);

        // Sum already-shipped qty across other confirmed/shipped/delivered deliveries strictly for this SOC & item
        let priorOtherShipped = 0;
        if (lineSocNo) {
          data.forEach((del: any) => {
            if (del.id === fullDelivery.id) return;
            const st = String(del?.status || '').toUpperCase();
            if (!DISPATCHED_DN_STATUSES.has(st)) return;
            (del.lines || []).forEach((dl: any) => {
              const dlSoc = dl.socNumber || dl.salesOrderNumber || dl.description?.match(/\[SOC:\s*([^\]]+)\]/i)?.[1]?.trim() || del.salesOrder?.orderNumber;
              if (!dlSoc || dlSoc.toUpperCase() !== lineSocNo.toUpperCase()) return;
              const matches = (l.itemId && (dl.itemId === l.itemId || dl.item?.id === l.itemId)) ||
                (l.item?.itemCode && (dl.itemCode === l.item.itemCode || dl.item?.itemCode === l.item.itemCode));
              if (matches) priorOtherShipped += Number(dl.quantity || 0);
            });
          });
        }
        const soDbShipped = Number(lineOrderItem?.shippedQuantity ?? 0);
        const isCurrentShipped = DISPATCHED_DN_STATUSES.has(String(fullDelivery.status || '').toUpperCase());
        const pastShipped = Math.max(priorOtherShipped, isCurrentShipped ? Math.max(0, soDbShipped - resolvedQty) : soDbShipped);
        const preDispatchBalance = lineOrderQty != null ? Math.max(0, lineOrderQty - pastShipped) : undefined;

        const batchTag = parseBatchTag(l.description);
        const batchFor = batchTag ? lineBatchScope({ itemId: l.itemId, salesOrderNumber: lineSocNo } as BatchLine) : '';
        return {
          id: l.id || `line-${idx}`,
          ...(batchTag && batchFor
            ? { packedBatchKey: batchTag.key, packedBatchFor: batchFor, packedBatchTag: batchTag.tag }
            : {}),
          itemId: l.itemId,
          itemCode: l.item?.itemCode || l.itemCode,
          itemName: cleanItemName,
          uomId: l.uomId || l.item?.uomId,
          uomCode: resolvedUom,
          packagingSize: pkgSize || undefined,
          packagingUnit: pkgUnit,
          packageQuantity: pkgQty,
          salesOrderId: lineOrder?.id || fullDelivery.salesOrderId,
          salesOrderNumber: lineSocNo,
          packingStyle: l.packingStyle || null,
          packingStyleFor: l.packingStyle && lineSocNo && l.itemId ? `${String(lineSocNo).toUpperCase()}__${l.itemId}` : undefined,
          customerPo: lineOrder?.customerPo || (fullDelivery as any).customerPo,
          orderQuantity: lineOrderQty,
          pastReceived: lineOrderQty != null ? pastShipped : undefined,
          orderBalance: preDispatchBalance,
          warehouseId: l.warehouseId || fullDelivery.warehouseId,
          quantity: resolvedQty,
          rate: Number(l.unitPrice ?? l.rate) || 0,
          taxPercent: resolveEffectiveTaxPercent(l, 18),
          discountPercent: Number(l.discountPercent) || 0,
          lineTotal: Number(l.lineTotal) || ((Number(l.quantity) || 1) * (Number(l.unitPrice ?? l.rate) || 0)),
        };
      });
      // Lines of a SOC item loaded from batches share one SOC balance.
      const batchedScopes = new Set(editLines.filter(lineBatchKey).map(lineBatchScope));
      setLineItems(editLines.map((l) => (batchedScopes.has(lineBatchScope(l)) ? { ...l, orderLineKey: lineBatchScope(l) } : l)));
    } else {
      setLineItems([]);
    }
    setModalVisible(true);
  };

  const handleViewDetail = async (record: SalesDelivery) => {
    try {
      const response = await apiService.get<any>(`/sales/deliveries/${record.id}`);
      const data = (response as any)?.data || response;
      setDetailItem(data);
      setDetailVisible(true);
    } catch {
      setDetailItem(record);
      setDetailVisible(true);
    }
  };

  const executeSave = async (payloadOverride?: any) => {
    if (isSubmitting) return;
    const payload = payloadOverride || pendingSavePayload;
    if (!payload) return;
    // H7: an Administrator override edit of a non-draft delivery note needs a recorded reason.
    if (
      editingItem &&
      String(editingItem.status || 'DRAFT').toUpperCase() !== 'DRAFT' &&
      String(payload.adminOverrideReason || '').trim().length < MIN_ADMIN_REASON_LENGTH
    ) {
      setAdminReason('');
      setAdminReasonModal({ open: true, kind: 'edit', carry: payload });
      return;
    }
    setIsSubmitting(true);
    try {
      let res: any;
      if (editingItem) {
        res = await apiService.patch(`/sales/deliveries/${editingItem.id}`, payload);
      } else {
        res = await apiService.post('/sales/deliveries', payload);
      }
      const saved = (res as any)?.data || res || {};
      const dnNumber = saved.deliveryNumber || editingItem?.deliveryNumber || 'DN-2026-NEW';
      const gpNumber =
        saved.gatePassNumber ||
        payload.gatePassNumber ||
        editingItem?.gatePassNumber ||
        nextGatePassSuggestion ||
        'Auto-Assigned';
      const custObj = customers.find(
        (c) => c.id === (payload.customerId || editingItem?.customerId),
      );
      const custName =
        custObj?.companyName ||
        custObj?.name ||
        editingItem?.companyName ||
        (editingItem as any)?.customerName ||
        'Customer';

      const customerDisplay = `${custName}${custObj?.customerCode ? ` (${custObj.customerCode})` : ''}`;
      const isConfirmed = String(saved.status || payload.status || '').toUpperCase() === 'CONFIRMED';

      setSaveSuccessModal({
        open: true,
        title: editingItem
          ? 'Delivery Updated Successfully'
          : isConfirmed
            ? 'Delivery Confirmed Successfully'
            : 'Delivery Saved Successfully',
        dnNumber,
        gpNumber,
        customerDisplay,
        creditPolicyWarning: !editingItem && saved.creditPolicyWarning ? String(saved.creditPolicyWarning) : undefined,
      });

      setPreSaveConfirmVisible(false);
      setWarningModalVisible(false);
      setPendingSavePayload(null);
      setPendingFormValues(null);
      setPendingExcessWarnings([]);
      setModalVisible(false);
      tabSessionCache.remove(SALES_ORDERS_MODAL_CACHE_KEY);
      await fetchData({ forceRefresh: true });
    } catch (error: any) {
      const resp = error?.response?.data;
      if (resp?.code === 'CREDIT_POLICY_VIOLATION') {
        setPreSaveConfirmVisible(false);
        setWarningModalVisible(false);
        setCreditOverrideReason('');
        setCreditOverrideModal({
          open: true,
          mode: 'save',
          message: Array.isArray(resp.message) ? resp.message[0] : resp.message,
          policy: resp.policy,
          payload,
        });
        return;
      }
      if (resp?.code === SOC_PACKING_SHORTFALL && isSuperAdmin) {
        setPreSaveConfirmVisible(false);
        setWarningModalVisible(false);
        setPackingOverrideReason('');
        setPackingOverrideModal({ open: true, mode: 'save', message: resp.message, payload });
        return;
      }
      const msg = resp?.message || error?.message;
      message.error(Array.isArray(msg) ? msg[0] : (typeof msg === 'string' ? msg : 'Failed to save delivery'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmitForm = async () => {
    try {
      const values = await form.validateFields();
      if (lineItems.length === 0) {
        message.warning('Add at least one line item');
        return;
      }
      if (packingStyleIssues.length > 0) {
        message.error(packingStyleIssues[0].message);
        return;
      }
      if (batchIssues.length > 0) {
        message.error(batchIssues[0].message);
        return;
      }

      const soIds = Array.isArray(values.salesOrderIds) ? values.salesOrderIds : (values.salesOrderId ? [values.salesOrderId] : []);
      const primarySoId = soIds[0] || values.salesOrderId || null;

      // Check for excess lines over SOC balance
      const excessLines: Array<{
        itemCode: string;
        itemName: string;
        orderNumber?: string;
        orderBalance: number;
        enteredQty: number;
        excessQty: number;
        uom: string;
      }> = [];

      // Lines split over packed batches share the balance of their SOC line.
      const qtyByOrderLine = new Map<string, number>();
      lineItems.forEach((l) => {
        const key = orderLineKeyOf(l as BatchLine);
        qtyByOrderLine.set(key, (qtyByOrderLine.get(key) || 0) + Number(l.quantity || 0));
      });
      const checkedOrderLines = new Set<string>();
      lineItems.forEach((l) => {
        const key = orderLineKeyOf(l as BatchLine);
        if (checkedOrderLines.has(key)) return;
        checkedOrderLines.add(key);
        if (l.orderBalance !== undefined && l.orderBalance !== null) {
          const qty = qtyByOrderLine.get(key) || 0;
          const bal = Number(l.orderBalance || 0);
          if (qty > bal) {
            excessLines.push({
              itemCode: l.itemCode || '-',
              itemName: l.itemName || 'Item',
              orderNumber: l.salesOrderNumber,
              orderBalance: bal,
              enteredQty: qty,
              excessQty: qty - bal,
              uom: l.uomCode || 'M',
            });
          }
        }
      });

      const { divisionId, salesOrderIds, ...cleanValues } = values;

      const payload = {
        ...cleanValues,
        salesOrderId: primarySoId,
        customerPo: values.customerPo || null,
        deliveryDate: values.deliveryDate ? dayjs(values.deliveryDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
        expectedDate: values.expectedDate ? dayjs(values.expectedDate).format('YYYY-MM-DD') : null,
        carrier: values.carrier || null,
        trackingNumber: values.trackingNumber || null,
        gatePassNumber: values.gatePassNumber ? String(values.gatePassNumber).trim() : null,
        notes: values.notes || null,
        lines: lineItems.map((l) => {
          const pkgNote = l.packageQuantity && l.packagingSize ? ` (${l.packageQuantity} ${formatPkgUnitLabel(l.packagingUnit, l.uomCode)} × ${l.packagingSize} ${normalizeSalesUomCode(l.uomCode) || l.uomCode || ''})` : '';
          const socNote = l.salesOrderNumber ? ` [SOC: ${l.salesOrderNumber}]` : '';
          const qty = Number(l.quantity) || 0;
          const rate = Number(l.rate) || 0;
          const taxPct = l.taxPercent !== undefined && l.taxPercent !== null ? Number(l.taxPercent) : 18;
          const lineSub = Math.round(qty * rate * 100) / 100;
          const lineTax = Math.round(lineSub * (taxPct / 100) * 100) / 100;
          const lineTot = Math.round((lineSub + lineTax) * 100) / 100;
          return {
            // Existing line id lets the backend keep the row (Sales Returns reference it).
            ...(editingItem && l.id && !String(l.id).startsWith('line-') ? { id: l.id } : {}),
            itemId: l.itemId,
            description: (l.itemName || (l as any).description || 'Item') + pkgNote + socNote + lineBatchTag(l as BatchLine),
            quantity: qty,
            uomId: l.uomId,
            packingStyle: chosenPackingStyleOf(l) || undefined,
            warehouseId: l.warehouseId || values.warehouseId,
            unitPrice: rate,
            taxAmount: lineTax,
            lineTotal: lineTot,
          };
        }),
      };

      setPendingSavePayload(payload);
      setPendingFormValues(values);

      if (excessLines.length > 0) {
        setPendingExcessWarnings(excessLines);
        setWarningModalVisible(true);
        return;
      }

      setPreSaveConfirmVisible(true);
    } catch (error: any) {
      const resp = error?.response?.data;
      const msg = resp?.message || error?.message;
      message.error(Array.isArray(msg) ? msg[0] : (typeof msg === 'string' ? msg : 'Failed to save delivery'));
    }
  };

  const requestActionConfirmation = (
    record: SalesDelivery,
    actionKey: 'view' | 'print_challan' | 'gate_pass' | 'edit' | 'ship' | 'deliver' | 'confirm' | 'invoice' | 'cancel' | 'restore' | 'delete'
  ) => {
    const custName = getCustomerDisplayName(record) || record.companyName || 'Valued Customer';
    const dnNo = record.deliveryNumber || 'DN-XXXX';
    const soNo = record.salesOrderNumber || record.salesOrder?.orderNumber || (record.salesOrderId ? `SO-${record.salesOrderId.slice(0, 8).toUpperCase()}` : 'Direct Dispatch');
    const carrierInfo = `${record.carrier || 'Standard Transport'}${record.trackingNumber ? ` (${record.trackingNumber})` : ''}`;

    if (
      ['ship', 'deliver', 'confirm', 'invoice'].includes(actionKey) &&
      record.id &&
      (!record.lines || record.lines.length === 0)
    ) {
      apiService
        .get<any>(`/sales/deliveries/${record.id}`)
        .then((res) => {
          const full = res?.data || res;
          if (full?.id === record.id) {
            setConfirmModal((prev) =>
              prev.visible && prev.record?.id === record.id ? { ...prev, record: full } : prev,
            );
          }
        })
        .catch(() => { /* fallback to partial record */ });
    }

    switch (actionKey) {
      case 'view':
        setConfirmModal({
          visible: true,
          actionKey: 'view',
          title: 'Review & Inspect Delivery Note',
          actionBadge: 'INSPECTION & DETAILS',
          badgeBg: 'rgba(59, 130, 246, 0.15)',
          badgeColor: '#3b82f6',
          icon: <EyeOutlined />,
          iconBg: 'rgba(59, 130, 246, 0.15)',
          iconColor: '#3b82f6',
          record,
          question: `Do you want to open and review Delivery Note ${dnNo}?`,
          description: `This will fetch all dispatch items, customer specifications, carrier notes, and linked sales order allocations in the inspection viewer.`,
          impactDetails: [
            `Delivery Note: ${dnNo}`,
            `Customer: ${custName}`,
            `Linked Order: ${soNo}`,
            `Current Status: ${(record.status || 'DRAFT').toUpperCase()}`,
          ],
          confirmBtnText: 'Open Delivery Details',
          confirmBtnColor: '#2563eb',
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'print_challan':
        setConfirmModal({
          visible: true,
          actionKey: 'print_challan',
          title: 'Print Delivery Challan Document',
          actionBadge: 'DOCUMENT PRINTING',
          badgeBg: 'rgba(14, 165, 233, 0.15)',
          badgeColor: '#0284c7',
          icon: <PrinterOutlined />,
          iconBg: 'rgba(14, 165, 233, 0.15)',
          iconColor: '#0284c7',
          record,
          question: `Do you want to compile and print the Delivery Challan for ${dnNo}?`,
          description: `This will compile the official Delivery Challan document with corporate branding, item list, driver details, and signature authorization boxes for physical transport.`,
          impactDetails: [
            `Document: Official Delivery Challan`,
            `Delivery Note: ${dnNo}`,
            `Customer: ${custName}`,
            `Carrier: ${carrierInfo}`,
          ],
          confirmBtnText: 'Compile & Print Challan',
          confirmBtnColor: '#0284c7',
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'gate_pass':
        setConfirmModal({
          visible: true,
          actionKey: 'gate_pass',
          title: 'Generate Outward Gate Pass',
          actionBadge: 'SECURITY CLEARANCE',
          badgeBg: 'rgba(217, 119, 6, 0.15)',
          badgeColor: '#d97706',
          icon: <SafetyCertificateOutlined />,
          iconBg: 'rgba(217, 119, 6, 0.15)',
          iconColor: '#b45309',
          record,
          question: `Do you want to generate the Outward Gate Pass for ${dnNo}?`,
          description: `This will generate the official Outward Gate Pass document required for factory exit checkpoint clearance, vehicle inspection, and transport verification.`,
          impactDetails: [
            `Gate Pass For: ${dnNo}`,
            `Customer: ${custName}`,
            `Carrier / Driver: ${record.carrier || 'N/A'}`,
            `Vehicle / Tracking: ${record.trackingNumber || 'N/A'}`,
          ],
          confirmBtnText: 'Generate Outward Gate Pass',
          confirmBtnColor: '#b45309',
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'edit':
        setConfirmModal({
          visible: true,
          actionKey: 'edit',
          title: String(record.status || 'DRAFT').toUpperCase() !== 'DRAFT' ? 'Admin Override Edit Delivery Note' : 'Edit Delivery Note Draft',
          actionBadge: String(record.status || 'DRAFT').toUpperCase() !== 'DRAFT' ? 'ADMIN OVERRIDE' : 'MODIFY DRAFT',
          badgeBg: 'rgba(245, 158, 11, 0.15)',
          badgeColor: '#f59e0b',
          icon: <EditOutlined />,
          iconBg: 'rgba(245, 158, 11, 0.15)',
          iconColor: '#d97706',
          record,
          question: `Do you want to open Delivery Note ${dnNo} for editing?`,
          description: `This will open the delivery draft editor allowing you to modify dispatched quantities, transport carrier details, vehicle numbers, and notes.`,
          impactDetails: [
            `Delivery Note: ${dnNo}`,
            `Customer: ${custName}`,
            `Current Status: DRAFT`,
            `Only draft delivery notes can be edited.`,
          ],
          confirmBtnText: 'Open Delivery Editor',
          confirmBtnColor: '#d97706',
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'ship':
        setConfirmModal({
          visible: true,
          actionKey: 'ship',
          title: 'Confirm Shipment Dispatch',
          actionBadge: 'STATUS UPDATE: SHIPPED',
          badgeBg: stageColors.SHIPPED.background,
          badgeColor: stageColors.SHIPPED.color,
          icon: <CarOutlined />,
          iconBg: stageColors.SHIPPED.background,
          iconColor: stageColors.SHIPPED.color,
          record,
          question: `Are you sure you want to mark ${dnNo} as SHIPPED?`,
          description: `This action will advance the delivery status to SHIPPED. It officially verifies that the carrier has collected the goods and the dispatch is currently in transit.`,
          impactDetails: [
            `Delivery Note: ${dnNo}`,
            `Carrier / Transport: ${record.carrier || 'N/A'}`,
            `Vehicle / Tracking: ${record.trackingNumber || 'N/A'}`,
            `Status will advance from CONFIRMED to SHIPPED.`,
          ],
          confirmBtnText: 'Confirm & Mark as Shipped',
          confirmBtnColor: stageColors.SHIPPED.borderColor,
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'deliver':
        setConfirmModal({
          visible: true,
          actionKey: 'deliver',
          title: 'Confirm Destination Delivery',
          actionBadge: 'STATUS UPDATE: DELIVERED',
          badgeBg: stageColors.DELIVERED.background,
          badgeColor: stageColors.DELIVERED.color,
          icon: <InboxOutlined />,
          iconBg: stageColors.DELIVERED.background,
          iconColor: stageColors.DELIVERED.color,
          record,
          question: `Are you sure you want to mark ${dnNo} as DELIVERED?`,
          description: `This action updates the delivery status to DELIVERED, confirming that goods have been physically received and accepted at the customer destination.`,
          impactDetails: [
            `Delivery Note: ${dnNo}`,
            `Customer Destination: ${custName}`,
            `Destination Address: ${record.shipToAddress || 'Customer Warehouse'}`,
            `Status will become DELIVERED. This is the final stage: the delivery becomes read-only.`,
          ],
          confirmBtnText: 'Confirm Delivery Arrival',
          confirmBtnColor: stageColors.DELIVERED.borderColor,
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'confirm':
        setConfirmModal({
          visible: true,
          actionKey: 'confirm',
          title: 'Post Stock & Confirm',
          actionBadge: 'INVENTORY STOCK-OUT',
          badgeBg: stageColors.CONFIRMED.background,
          badgeColor: stageColors.CONFIRMED.color,
          icon: <CheckOutlined />,
          iconBg: stageColors.CONFIRMED.background,
          iconColor: stageColors.CONFIRMED.color,
          record,
          question: `Are you sure you want to officially post ${dnNo} and deduct inventory stock?`,
          description: `This action will finalize the delivery note and execute official stock-out transactions in the inventory ledger, reducing warehouse inventory quantities.`,
          impactDetails: [
            `Delivery Note: ${dnNo}`,
            `Ledger Effect: Deducts finished goods inventory balance`,
            `Status will become CONFIRMED.`,
          ],
          confirmBtnText: 'Post Stock & Confirm',
          confirmBtnColor: stageColors.CONFIRMED.borderColor,
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'invoice':
        if (record.isInvoiced || record.invoicedInvoiceNo || record.invoicedInvoice?.invoiceNo) {
          const existingInvNo = record.invoicedInvoiceNo || record.invoicedInvoice?.invoiceNo || 'existing invoice';
          message.warning(`Delivery Note ${dnNo} is already converted to Sales Invoice ${existingInvNo}.`);
          return;
        }
        setConfirmModal({
          visible: true,
          actionKey: 'invoice',
          title: 'Generate Official Sales Invoice',
          actionBadge: 'ACCOUNTS BILLING',
          badgeBg: 'rgba(234, 88, 12, 0.15)',
          badgeColor: '#ea580c',
          icon: <FileTextOutlined />,
          iconBg: 'rgba(234, 88, 12, 0.15)',
          iconColor: '#ea580c',
          record,
          question: `Do you want to convert Delivery Note ${dnNo} into a Sales Invoice?`,
          description: `This will create an official Sales Invoice in Sales -> Invoices carrying over all dispatched items, quantities, unit rates, 18% Sales Tax, Gate Pass #, Originating SOC #, Division, and Customer credit terms.`,
          impactDetails: [
            `Delivery Note: ${dnNo}${record.gatePassNumber ? ` | Gate Pass: ${record.gatePassNumber}` : ''}`,
            `Customer: ${custName}`,
            `Subtotal: Rs ${formatDecimal(record.subtotal || 0)} | Tax: Rs ${formatDecimal(record.taxAmount || 0)}`,
            `Grand Total: Rs ${formatDecimal(record.totalAmount || 0)}`,
          ],
          confirmBtnText: 'Convert to Sales Invoice',
          confirmBtnColor: '#ea580c',
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'cancel':
        setConfirmModal({
          visible: true,
          actionKey: 'cancel',
          title: 'Cancel Delivery Note',
          actionBadge: 'STATUS: CANCELLED',
          badgeBg: stageColors.CANCELLED.background,
          badgeColor: stageColors.CANCELLED.color,
          icon: <StopOutlined />,
          iconBg: stageColors.CANCELLED.background,
          iconColor: stageColors.CANCELLED.color,
          record,
          question: DISPATCHED_DN_STATUSES.has(String(record.status || '').toUpperCase())
            ? `Delivery Note ${dnNo} has already been dispatched. Perform an Administrator forced reversal?`
            : `Are you sure you want to CANCEL Delivery Note ${dnNo}?`,
          description: DISPATCHED_DN_STATUSES.has(String(record.status || '').toUpperCase())
            ? 'A forced reversal returns the dispatched quantities to finished-goods stock, re-derives the linked Sales Order quantities and is recorded in the activity log. A reason is required on the next step.'
            : 'This will mark the delivery order as CANCELLED and void any pending dispatch operations. Please confirm if you wish to proceed.',
          impactDetails: DISPATCHED_DN_STATUSES.has(String(record.status || '').toUpperCase())
            ? [
                `Delivery Note: ${dnNo}`,
                `Customer: ${custName}`,
                `Current status: ${String(record.status || '').toUpperCase()}. Status will change to CANCELLED.`,
                'Dispatched quantities will be returned to finished-goods stock.',
                'Refused if a live Sales Invoice exists for this delivery note.',
              ]
            : [
                `Delivery Note: ${dnNo}`,
                `Customer: ${custName}`,
                `Status will change to CANCELLED.`,
                `Dispatch operations for this note will be voided.`,
              ],
          confirmBtnText: DISPATCHED_DN_STATUSES.has(String(record.status || '').toUpperCase())
            ? 'Continue to Forced Reversal'
            : 'Yes, Cancel Delivery Note',
          confirmBtnColor: stageColors.CANCELLED.borderColor,
          isDanger: true,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'restore':
        setConfirmModal({
          visible: true,
          actionKey: 'restore',
          title: 'Restore Delivery Note to Draft',
          actionBadge: 'RESTORE TO DRAFT',
          badgeBg: stageColors.DRAFT.background,
          badgeColor: stageColors.DRAFT.color,
          icon: <RollbackOutlined />,
          iconBg: stageColors.DRAFT.background,
          iconColor: stageColors.DRAFT.color,
          record,
          question: `Restore cancelled Delivery Note ${dnNo} back to DRAFT?`,
          description: `This will reopen ${dnNo} in DRAFT status so you can edit and confirm it before shipping.`,
          impactDetails: [
            `Delivery Note: ${dnNo}`,
            `Customer: ${custName}`,
            `Status will change from CANCELLED back to DRAFT.`,
            `No stock deduction occurs until the delivery is confirmed.`,
          ],
          confirmBtnText: 'Yes, Restore to Draft',
          confirmBtnColor: stageColors.DRAFT.color,
          isDanger: false,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      case 'delete':
        setConfirmModal({
          visible: true,
          actionKey: 'delete',
          title: 'Permanently Delete Delivery Note',
          actionBadge: 'PERMANENT DELETION',
          badgeBg: 'rgba(239, 68, 68, 0.15)',
          badgeColor: '#ef4444',
          icon: <DeleteOutlined />,
          iconBg: 'rgba(239, 68, 68, 0.15)',
          iconColor: '#ef4444',
          record,
          question: `Are you sure you want to permanently DELETE Delivery Note ${dnNo}?`,
          description: `This will permanently remove this delivery note and its associated item records from the database. This action CANNOT be undone.`,
          impactDetails: [
            `Delivery Note: ${dnNo}`,
            `Customer: ${custName}`,
            `Warning: Record will be permanently removed from system.`,
            `Linked sales order allocations will be freed.`,
          ],
          confirmBtnText: 'Yes, Permanently Delete',
          confirmBtnColor: '#ef4444',
          isDanger: true,
          loading: false,
          loadingStep: '',
          completed: false,
          successMessage: '',
          errorMessage: null,
        });
        break;

      default:
        break;
    }
  };

  const executeConfirmedAction = async (overrideOptions?: {
    creditOverride?: boolean;
    creditOverrideReason?: string;
    packingOverride?: boolean;
    packingOverrideReason?: string;
    stockOverride?: boolean;
    stockOverrideReason?: string;
    forceReversal?: boolean;
    reversalReason?: string;
    restoreReason?: string;
  }) => {
    if (!confirmModal.record || !confirmModal.actionKey) return;
    const { actionKey, record } = confirmModal;

    // A dispatched Delivery Note can only be cancelled through an Administrator
    // forced reversal, which needs a recorded reason.
    if (
      actionKey === 'cancel' &&
      DISPATCHED_DN_STATUSES.has(String(record.status || '').toUpperCase()) &&
      overrideOptions?.forceReversal !== true
    ) {
      setAdminReason('');
      setAdminReasonModal({ open: true, kind: 'reversal' });
      return;
    }
    // H7: restoring a cancelled delivery note to DRAFT needs a recorded reason.
    if (actionKey === 'restore' && !overrideOptions?.restoreReason) {
      setAdminReason('');
      setAdminReasonModal({ open: true, kind: 'restore' });
      return;
    }

    setConfirmModal(prev => ({
      ...prev,
      loading: true,
      loadingStep: 'Executing action on server... Please wait.',
      errorMessage: null,
    }));

    try {
      if (actionKey === 'view') {
        await handleViewDetail(record);
        setConfirmModal(prev => ({ ...prev, visible: false, loading: false }));
      } else if (actionKey === 'edit') {
        await handleEdit(record);
        setConfirmModal(prev => ({ ...prev, visible: false, loading: false }));
      } else if (actionKey === 'print_challan') {
        await printDeliveryChallanWithPackingStyles(record);
        setConfirmModal(prev => ({ ...prev, visible: false, loading: false }));
      } else if (actionKey === 'gate_pass') {
        handlePrintOutwardGatePass(record);
        setConfirmModal(prev => ({ ...prev, visible: false, loading: false }));
      } else if (['ship', 'deliver', 'confirm', 'cancel', 'restore'].includes(actionKey)) {
        const targetLabel = actionKey === 'restore' ? 'DRAFT' : actionKey.toUpperCase();
        setConfirmModal(prev => ({
          ...prev,
          loadingStep: actionKey === 'restore'
            ? `Restoring ${record.deliveryNumber} back to DRAFT...`
            : `Updating delivery note status to ${targetLabel}...`,
        }));
        const patchBody =
          actionKey === 'cancel' && overrideOptions?.forceReversal === true
            ? { forceReversal: true, reason: overrideOptions.reversalReason }
            : actionKey === 'restore' && overrideOptions?.restoreReason
            ? { reason: overrideOptions.restoreReason }
            : actionKey === 'confirm' &&
                (overrideOptions?.creditOverride === true ||
                  overrideOptions?.packingOverride === true ||
                  overrideOptions?.stockOverride === true)
              ? {
                  ...(overrideOptions?.creditOverride === true
                    ? { creditOverride: true, creditOverrideReason: overrideOptions.creditOverrideReason }
                    : {}),
                  ...(overrideOptions?.packingOverride === true
                    ? { packingOverride: true, packingOverrideReason: overrideOptions.packingOverrideReason }
                    : {}),
                  ...(overrideOptions?.stockOverride === true
                    ? { stockOverride: true, stockOverrideReason: overrideOptions.stockOverrideReason }
                    : {}),
                }
              : undefined;
        await apiService.patch(`/sales/deliveries/${record.id}/${actionKey}`, patchBody);
        tabSessionCache.remove(SALES_ORDERS_MODAL_CACHE_KEY);
        await fetchData({ forceRefresh: true });
        if (detailVisible && detailItem?.id === record.id) {
          handleViewDetail(record);
        }
        setConfirmModal(prev => ({
          ...prev,
          loading: false,
          completed: true,
          successMessage: actionKey === 'restore'
            ? `Delivery Note ${record.deliveryNumber} restored to DRAFT successfully!`
            : `Delivery Note ${record.deliveryNumber} successfully updated to ${targetLabel}!`,
        }));
        setTimeout(() => {
          setConfirmModal(prev => ({ ...prev, visible: false, completed: false }));
        }, 1200);
      } else if (actionKey === 'invoice') {
        setConfirmModal(prev => ({
          ...prev,
          loadingStep: 'Generating Sales Invoice in accounts ledger...',
        }));
        const res = await apiService.post<any>(`/sales/deliveries/${record.id}/convert-to-invoice`, {
          invoiceDate: dayjs().format('YYYY-MM-DD'),
          notes: `Generated from Delivery Note ${record.deliveryNumber}${record.gatePassNumber ? ` (Gate Pass: ${record.gatePassNumber})` : ''}`,
        });
        const createdInvoice = res?.data || res;
        const createdInvoiceNo = createdInvoice?.invoiceNo || 'created';
        triggerTabRefresh('/sales/invoices');
        triggerTabRefresh('/dashboard');
        tabSessionCache.remove(SALES_ORDERS_MODAL_CACHE_KEY);
        await fetchData({ forceRefresh: true });
        if (detailVisible && detailItem?.id === record.id) {
          handleViewDetail(record);
        }
        setConfirmModal(prev => ({
          ...prev,
          loading: false,
          completed: true,
          successMessage: `Sales Invoice ${createdInvoiceNo} generated successfully from ${record.deliveryNumber}!`,
        }));
        setTimeout(() => {
          setConfirmModal(prev => ({ ...prev, visible: false, completed: false }));
        }, 1400);
      } else if (actionKey === 'delete') {
        setConfirmModal(prev => ({
          ...prev,
          loadingStep: `Deleting Delivery Note ${record.deliveryNumber}...`,
        }));
        await apiService.delete(`/sales/deliveries/${record.id}`);
        tabSessionCache.remove(SALES_ORDERS_MODAL_CACHE_KEY);
        await fetchData({ forceRefresh: true });
        if (detailVisible && detailItem?.id === record.id) {
          setDetailVisible(false);
        }
        setConfirmModal(prev => ({
          ...prev,
          loading: false,
          completed: true,
          successMessage: `Delivery Note ${record.deliveryNumber} has been permanently deleted.`,
        }));
        setTimeout(() => {
          setConfirmModal(prev => ({ ...prev, visible: false, completed: false }));
        }, 1200);
      }
    } catch (error: any) {
      const resp = error?.response?.data;
      if (resp?.code === 'CREDIT_POLICY_VIOLATION' && actionKey === 'confirm') {
        setConfirmModal(prev => ({ ...prev, loading: false, completed: false }));
        setCreditOverrideReason('');
        setCreditOverrideModal({
          open: true,
          mode: 'confirm',
          recordId: record.id,
          message: Array.isArray(resp.message) ? resp.message[0] : resp.message,
          policy: resp.policy,
        });
        return;
      }
      if ((resp?.code === SOC_PACKING_SHORTFALL || resp?.code === SOC_OVER_DISPATCH) && actionKey === 'confirm' && isSuperAdmin) {
        setConfirmModal(prev => ({ ...prev, loading: false, completed: false }));
        setPackingOverrideReason('');
        setPackingOverrideModal({ open: true, mode: 'confirm', message: resp.message });
        return;
      }
      if (resp?.code === 'INSUFFICIENT_FG_STOCK' && actionKey === 'confirm' && (isAdmin || isSuperAdmin)) {
        setConfirmModal(prev => ({ ...prev, loading: false, completed: false }));
        setAdminReason('');
        setAdminReasonModal({
          open: true,
          kind: 'stock',
          message: Array.isArray(resp.message) ? resp.message[0] : resp.message,
          // Keep any override already granted in this attempt (credit / packing).
          carry: overrideOptions,
        });
        return;
      }
      const msg = resp?.message || error?.message || 'Failed to complete action.';
      const displayMsg = Array.isArray(msg) ? msg[0] : (typeof msg === 'string' ? msg : 'Operation failed');
      setConfirmModal(prev => ({
        ...prev,
        loading: false,
        completed: false,
        errorMessage: displayMsg,
      }));
    }
  };

  const handleApplyConfirmTax18 = async () => {
    const rec = confirmModal.record;
    if (!rec?.id) return;
    setApplyingConfirmTax(true);
    try {
      const res = await apiService.patch<any>(`/sales/deliveries/${rec.id}/apply-tax`, { taxPercent: 18 });
      const updated = res?.data || res;
      if (updated?.id) {
        setConfirmModal(prev => ({ ...prev, record: updated, errorMessage: null }));
        if (detailVisible && detailItem?.id === updated.id) {
          setDetailItem(updated);
        }
      }
      await fetchData({ forceRefresh: true });
      message.success(`Standard 18% Tax applied to ${rec.deliveryNumber}`);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to apply 18% tax';
      message.error(Array.isArray(msg) ? msg[0] : msg);
    } finally {
      setApplyingConfirmTax(false);
    }
  };

  const handleAction = async (id: string, action: string) => {
    const targetRec = data.find(d => d.id === id) || (detailItem?.id === id ? detailItem : null);
    if (targetRec) {
      requestActionConfirmation(targetRec, action as any);
      return;
    }
    try {
      await apiService.patch(`/sales/deliveries/${id}/${action}`);
      tabSessionCache.remove(SALES_ORDERS_MODAL_CACHE_KEY);
      await fetchData({ forceRefresh: true });
    } catch (error: any) {
      const resp = error?.response?.data;
      const msg = resp?.message || error?.message;
      message.error(Array.isArray(msg) ? msg[0] : (typeof msg === 'string' ? msg : `Failed to ${action} delivery`));
    }
  };

  const handleConvertToInvoice = async (record: SalesDelivery) => {
    requestActionConfirmation(record, 'invoice');
  };

  const openLinkedInvoice = (record: SalesDelivery) => {
    const invoiceId = record.invoicedInvoice?.id;
    navigate('/sales/invoices', invoiceId ? { state: { openInvoiceId: invoiceId } } : undefined);
  };

  /** Next workflow steps for the current stage: DRAFT -> CONFIRMED -> (SHIPPED) -> DELIVERED. */
  const renderNextStepActions = (record: SalesDelivery, size: 'small' | 'middle' = 'small'): React.ReactNode[] => {
    const stage = deliveryStatus(record.status);
    const steps: React.ReactNode[] = [];
    if (canConfirm && needsDeliveryConfirmation(record)) {
      steps.push(
        <Tooltip key="confirm" title="Deducts finished-goods stock and sets the status to CONFIRMED">
          <Button size={size} icon={<CheckOutlined />} style={stageColors.CONFIRMED}
            onClick={() => requestActionConfirmation(record, 'confirm')}>
            Post Stock & Confirm
          </Button>
        </Tooltip>,
      );
    }
    if (needsStockReconcile(record)) {
      steps.push(
        <Tooltip
          key="reconcile"
          title="The stock-out for this delivery is missing or does not match its lines. Ask an Administrator to reconcile the stock ledger before shipping or delivering."
        >
          <Tag
            icon={<WarningOutlined />}
            tabIndex={0}
            style={{
              margin: 0,
              background: token.colorWarningBg,
              color: token.colorWarningText,
              borderColor: token.colorWarningBorder,
              fontWeight: token.fontWeightStrong,
            }}
          >
            Reconcile Stock
          </Tag>
        </Tooltip>,
      );
    }
    if (canConfirm && record.stockPostingVerified) {
      if (stage === 'CONFIRMED') {
        steps.push(
          <Tooltip key="ship" title="Optional: goods are with the carrier and in transit">
            <Button size={size} icon={<CarOutlined />} style={stageColors.SHIPPED}
              onClick={() => requestActionConfirmation(record, 'ship')}>
              Mark Shipped
            </Button>
          </Tooltip>,
        );
      }
      if (['CONFIRMED', 'SHIPPED', 'DISPATCHED'].includes(stage)) {
        steps.push(
          <Tooltip key="deliver" title="Final step: the customer has received the goods (DELIVERED)">
            <Button size={size} icon={<InboxOutlined />} style={stageColors.DELIVERED}
              onClick={() => requestActionConfirmation(record, 'deliver')}>
              Confirm Delivery Arrival
            </Button>
          </Tooltip>,
        );
      }
    }
    return steps;
  };

  // Pixel-Perfect Multi-line Columns mirroring Invoices Design
  const columns: ColumnsType<SalesDelivery> = [
    {
      title: 'Delivery',
      key: 'delivery',
      width: 230,
      render: (_, record) => {
        const cust = customers.find(c => c.id === record.customerId);
        const custName = cust?.companyName || cust?.name || record.companyName || 'Customer';
        const linkedInvoiceNo = record.invoicedInvoiceNo || record.invoicedInvoice?.invoiceNo;
        return (
          <div className="inv-doc-cell">
            <div className="inv-doc-code">{record.deliveryNumber}</div>
            {linkedInvoiceNo && (
              <div className="inv-sub-row">
                <Tag
                  color="success"
                  icon={<CheckCircleOutlined />}
                  style={{ margin: 0, fontWeight: 700, fontSize: 11, fontFamily: 'monospace' }}
                >
                  Invoiced: {linkedInvoiceNo}
                </Tag>
              </div>
            )}
            <div className="inv-sub-row">
              <span className="badge-inv-type">
                <CarOutlined style={{ marginRight: 3 }} /> Delivery
              </span>
              <span className="inv-sub-val" style={{ textTransform: 'uppercase' }}>
                {record.status}
              </span>
            </div>
            <div className="inv-sub-row">
              <span className="badge-inv-customer">
                <UserOutlined style={{ marginRight: 3 }} /> Customer
              </span>
              <span className="inv-sub-val" style={{ color: '#2563eb', fontWeight: 600 }}>
                {custName}
              </span>
            </div>
            <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, lineHeight: token.lineHeightSM, marginTop: token.marginXXS }}>
              <div>Created by: {record.createdByName?.trim() || '—'}</div>
              <div>Updated by: {formatDeliveryUpdater(record)}</div>
            </div>
            {(() => {
              const socList: string[] = (record as any).salesOrderNumbers && (record as any).salesOrderNumbers.length > 0
                ? (record as any).salesOrderNumbers
                : [record.salesOrderNumber || record.salesOrder?.orderNumber].filter(Boolean);
              const soSummaryList: any[] = (record as any).salesOrdersSummary || [];

              if (socList.length === 0 && !(record as any).customerPo) return null;

              return (
                <div className="inv-sub-row" style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start', marginTop: 4 }}>
                  {socList.map((soc: string, sIdx: number) => {
                    const summary = soSummaryList.find((s: any) => s.socNumber === soc);
                    const isMulti = socList.length > 1;
                    const recUnits = resolveDeliveryUnits(record, divisions);
                    const socPkgLabel = formatPkgUnitLabel(summary?.packagingUnit, recUnits.uom);
                    return (
                      <span
                        key={sIdx}
                        className="badge-inv-type"
                        style={{
                          background: sIdx === 0 ? 'rgba(56, 189, 248, 0.12)' : 'rgba(192, 132, 252, 0.14)',
                          color: sIdx === 0 ? '#0284c7' : '#9333ea',
                          borderColor: sIdx === 0 ? 'rgba(56, 189, 248, 0.35)' : 'rgba(192, 132, 252, 0.35)',
                          fontWeight: 700,
                          fontSize: 11,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          padding: '1px 6px',
                          borderRadius: 4,
                        }}
                      >
                        <BranchesOutlined style={{ marginRight: 2 }} /> {soc}
                        {summary && isMulti && (
                          <span style={{ fontSize: 10, fontWeight: 800, color: sIdx === 0 ? '#0369a1' : '#7c3aed', marginLeft: 2 }}>
                            ({formatQtyClean(summary.thisDeliveryCartons)} {socPkgLabel})
                          </span>
                        )}
                      </span>
                    );
                  })}
                  {(record as any).customerPo && (
                    <span className="inv-sub-val" style={{ color: '#fbbf24', fontSize: 11, fontWeight: 600 }}>
                      PO: {(record as any).customerPo}
                    </span>
                  )}
                </div>
              );
            })()}
          </div>
        );
      },
    },
    {
      title: 'Dates',
      key: 'dates',
      width: 235,
      render: (_, record) => {
        const isDarkSurface = (() => {
          const bg = String(token.colorBgContainer || '#ffffff').toLowerCase().trim();
          if (bg.startsWith('#')) {
            const hex = bg.length === 4 ? bg.slice(1).split('').map((c) => c + c).join('') : bg.slice(1, 7);
            const r = parseInt(hex.slice(0, 2), 16);
            const g = parseInt(hex.slice(2, 4), 16);
            const b = parseInt(hex.slice(4, 6), 16);
            if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
              return (0.299 * r + 0.587 * g + 0.114 * b) < 128;
            }
          }
          return false;
        })();

        return (
          <div className="inv-dates-cell" style={{ gap: 5 }}>
            {record.divisionName && (
              <div className="inv-date-row">
                <span
                  className="badge-inv-type"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 8px',
                    borderRadius: 4,
                    background: 'rgba(59, 130, 246, 0.12)',
                    color: isDarkSurface ? '#93C5FD' : '#2563EB',
                    border: '1px solid rgba(59, 130, 246, 0.35)',
                    fontWeight: 700,
                    fontSize: 11,
                    lineHeight: 1.4,
                    textTransform: 'uppercase',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <ApartmentOutlined />
                  <span>{record.divisionName}</span>
                </span>
              </div>
            )}
            {record.gatePassNumber && (
              <div className="inv-date-row" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 8px',
                    borderRadius: 4,
                    background: isDarkSurface ? 'rgba(99, 102, 241, 0.2)' : '#EEF2FF',
                    color: isDarkSurface ? '#C7D2FE' : '#3730A3',
                    border: isDarkSurface ? '1px solid rgba(129, 140, 248, 0.4)' : '1px solid #C7D2FE',
                    fontWeight: 700,
                    fontSize: 11,
                    lineHeight: 1.4,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <SafetyCertificateOutlined />
                  <span>Gate Pass</span>
                </span>
                <span
                  style={{
                    fontFamily: 'monospace',
                    fontWeight: 800,
                    fontSize: 12.5,
                    color: token.colorText,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {record.gatePassNumber}
                </span>
              </div>
            )}
            <div className="inv-date-row">
              <span className="badge-inv-date" style={{ whiteSpace: 'nowrap' }}>
                <CalendarOutlined style={{ marginRight: 3 }} /> Delivery Date
              </span>
              <span className="inv-date-val" style={{ whiteSpace: 'nowrap' }}>
                {record.deliveryDate ? dayjs(record.deliveryDate).format('MMM DD, YYYY') : '-'}
              </span>
            </div>
            {record.expectedDate && (
              <div className="inv-date-row">
                <span className="badge-inv-due" style={{ whiteSpace: 'nowrap' }}>
                  <CalendarOutlined style={{ marginRight: 3 }} /> Expected
                </span>
                <span className="inv-date-val" style={{ whiteSpace: 'nowrap' }}>
                  {dayjs(record.expectedDate).format('MMM DD, YYYY')}
                </span>
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: (
        <span>
          Quantities & Balance
          <div style={{ fontSize: 10, fontWeight: 'normal', color: '#64748b' }}>Ordered / Dispatched / Balance</div>
        </span>
      ),
      key: 'quantities',
      width: 265,
      render: (_, record) => {
        const soSummaryList: any[] = (record as any).salesOrdersSummary || [];
        const q = computeDeliveryQuantities(record, divisions);

        const popoverContent = (
          <div style={{ maxWidth: 420, padding: 4 }}>
            {soSummaryList.length > 0 && (
              <div style={{ marginBottom: 10 }}>
                <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 6, color: token.colorPrimary }}>
                  {soSummaryList.length > 1
                    ? `Per-SOC Breakdown (${soSummaryList.length} Orders in this Delivery)`
                    : 'Cumulative Dispatch Progress (As of This Delivery)'}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {soSummaryList.map((soc: any, sIdx: number) => {
                    const socUom = normalizeSalesUomCode(soc.uom) || q.uom;
                    const socPkg = formatPkgUnitLabel(soc.packagingUnit, socUom);
                    const sOrdCtn = Number(soc.totalOrderCartons ?? 0);
                    const sOrdQty = Number(soc.totalOrderQuantity ?? 0);
                    const sPrevCtn = Number(soc.previousCartons ?? Math.max(0, Number(soc.totalShippedCartons ?? 0) - Number(soc.thisDeliveryCartons ?? 0)));
                    const sDispCtn = Number(soc.thisDeliveryCartons ?? 0);
                    const sDispQty = Number(soc.thisDeliveryQuantity ?? 0);
                    const sCumCtn = Number(soc.totalShippedCartons ?? sDispCtn);
                    const sCumQty = Number(soc.totalShippedQuantity ?? sDispQty);
                    const sBalCtn = Number(soc.balanceCartons ?? Math.max(0, sOrdCtn - sCumCtn));
                    const sBalQty = Number(soc.balanceQuantity ?? Math.max(0, sOrdQty - sCumQty));
                    const sPct = soc.completionPercent ?? (sOrdQty > 0 ? Math.min(100, Math.round((sCumQty / sOrdQty) * 100)) : 100);
                    const sDone = Boolean(soc.isCompleted) || (sOrdQty > 0 && sBalQty <= 0.001);
                    return (
                      <div
                        key={sIdx}
                        style={{
                          padding: '6px 8px',
                          background: token.colorFillAlter,
                          borderRadius: 6,
                          border: `1px solid ${token.colorBorderSecondary}`,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontWeight: 700, fontSize: 12, color: token.colorPrimary }}>
                            <BranchesOutlined style={{ marginRight: 3 }} /> {soc.socNumber}
                          </span>
                          <span style={{ fontWeight: 700, fontSize: 11, color: sDone ? token.colorSuccess : token.colorWarning }}>
                            {sDone ? (
                              <span>
                                <CheckCircleOutlined style={{ marginRight: 3 }} /> 0 {socPkg} (0 {socUom}) · Complete
                              </span>
                            ) : (
                              `Bal After: ${formatQtyClean(sBalCtn)} ${socPkg} (${formatQtyClean(sBalQty)} ${socUom})`
                            )}
                          </span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginTop: 4, color: token.colorTextSecondary, gap: 6, flexWrap: 'wrap' }}>
                          <span>Ord: <b style={{ color: token.colorText }}>{formatQtyClean(sOrdCtn)} {socPkg}</b> ({formatQtyClean(sOrdQty)} {socUom})</span>
                          <span>Prev: <b>{formatQtyClean(sPrevCtn)} {socPkg}</b></span>
                          <span style={{ color: token.colorPrimary }}>This Disp: <b>{formatQtyClean(sDispCtn)} {socPkg}</b></span>
                          <span style={{ color: token.colorSuccess }}>
                            Cumulative: <b>{formatQtyClean(sCumCtn)} / {formatQtyClean(sOrdCtn)} {socPkg} ({sDone ? '100% Complete' : `${sPct}%`})</b>
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8, color: token.colorText }}>
              Itemized Delivery Breakdown
            </div>
            {record.itemsSummary && record.itemsSummary.length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {record.itemsSummary.map((item, idx) => {
                  const iUom = normalizeSalesUomCode(item.uom) || q.uom;
                  const iPkgUnit = formatPkgUnitLabel(item.packagingUnit, iUom);
                  const iPkgSize = Number(item.packagingSize) > 0
                    ? Number(item.packagingSize)
                    : (iUom === 'M' ? 250 : iUom === 'KG' ? 1 : 10);
                  const scaleItemPkg = (qtyVal: number, explicitPkg?: number | null) =>
                    explicitPkg != null && Number.isFinite(Number(explicitPkg))
                      ? Number(explicitPkg)
                      : (iPkgSize > 1 ? Number((qtyVal / iPkgSize).toFixed(2)) : Number(qtyVal.toFixed(2)));
                  const iOrdQty = Number(item.orderedQuantity ?? 0);
                  const iOrdCtn = scaleItemPkg(iOrdQty, item.orderedCartons);
                  const iDispQty = Number(item.dispatchedQuantity ?? 0);
                  const iDispCtn = scaleItemPkg(iDispQty, item.dispatchedCartons);
                  const iCumQty = Number(item.totalShippedQuantity ?? iDispQty);
                  const iCumCtn = scaleItemPkg(iCumQty, item.totalShippedCartons);
                  const iPrevQty = Number(item.previousDispatchedQuantity ?? Math.max(0, iCumQty - iDispQty));
                  const iPrevCtn = scaleItemPkg(iPrevQty, item.previousDispatchedCartons);
                  const iBalQty = Number(item.balanceQuantity ?? Math.max(0, iOrdQty - iCumQty));
                  const iBalCtn = scaleItemPkg(iBalQty, item.balanceCartons);
                  const iPct = item.completionPercent ?? (iOrdQty > 0 ? Math.min(100, Math.round((iCumQty / iOrdQty) * 100)) : 100);
                  const iDone = Boolean(item.isCompleted) || (iOrdQty > 0 && iBalQty <= 0.001);
                  return (
                    <div
                      key={idx}
                      style={{
                        padding: '6px 8px',
                        background: token.colorFillAlter,
                        borderRadius: 6,
                        border: `1px solid ${token.colorBorderSecondary}`,
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: 12, color: token.colorText, display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                        <span>{item.itemCode ? `[${item.itemCode}] ` : ''}{item.itemName || 'Item'}</span>
                        {item.socNumber && (
                          <Tag color="purple" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                            {item.socNumber}
                          </Tag>
                        )}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginTop: 4, color: token.colorTextSecondary, gap: 8 }}>
                        <span>
                          Ordered: <b style={{ color: token.colorText }}>{iOrdQty > 0 ? `${formatQtyClean(iOrdCtn)} ${iPkgUnit}` : '—'}</b>
                          {iOrdQty > 0 ? ` (${formatQtyClean(iOrdQty)} ${iUom})` : ''}
                        </span>
                        <span style={{ color: token.colorPrimary }}>
                          This Disp: <b>{formatQtyClean(iDispCtn)} {iPkgUnit}</b> ({formatQtyClean(iDispQty)} {iUom})
                        </span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginTop: 2, gap: 8, color: token.colorTextSecondary }}>
                        <span>
                          Prev: <b>{formatQtyClean(iPrevCtn)} {iPkgUnit}</b> · Cum:{' '}
                          <b style={{ color: token.colorSuccess }}>
                            {formatQtyClean(iCumCtn)}{iOrdCtn > 0 ? ` / ${formatQtyClean(iOrdCtn)}` : ''} {iPkgUnit} ({iPct}%)
                          </b>
                        </span>
                        <span style={{ fontWeight: 700, color: iDone ? token.colorSuccess : token.colorWarning }}>
                          {iDone ? (
                            <span>
                              <CheckCircleOutlined style={{ marginRight: 3 }} /> Bal: 0 {iPkgUnit} (0 {iUom})
                            </span>
                          ) : (
                            `Bal: ${formatQtyClean(iBalCtn)} ${iPkgUnit} (${formatQtyClean(iBalQty)} ${iUom})`
                          )}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: token.colorTextSecondary }}>
                Dispatch: {formatQtyClean(q.dispCtn)} {q.pkgUnit} ({formatQtyClean(q.dispQty)} {q.uom})
              </div>
            )}
          </div>
        );

        return (
          <Popover content={popoverContent} title={null} trigger="hover">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, cursor: 'pointer' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, color: token.colorTextSecondary, fontWeight: 500 }}>Ordered:</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: token.colorText }}>
                  {q.orderCtn > 0 ? `${formatQtyClean(q.orderCtn)} ${q.pkgUnit}` : '-'}{' '}
                  <span style={{ fontSize: 10, color: token.colorTextSecondary, fontWeight: 'normal' }}>
                    ({formatQtyClean(q.orderQty)} {q.uom})
                  </span>
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, color: token.colorPrimary, fontWeight: 600 }}>Dispatched:</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: token.colorPrimary }}>
                  {formatQtyClean(q.dispCtn)} {q.pkgUnit}{' '}
                  <span style={{ fontSize: 10, color: token.colorPrimary, fontWeight: 'normal', opacity: 0.85 }}>
                    ({formatQtyClean(q.dispQty)} {q.uom})
                  </span>
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11, color: q.isDone ? token.colorSuccess : token.colorWarning, fontWeight: 600 }}>
                  Balance After:
                </span>
                <span style={{ fontSize: 12, fontWeight: 800, color: q.isDone ? token.colorSuccess : token.colorWarning }}>
                  {q.isDone ? (
                    <Tag color="success" style={{ margin: 0, fontWeight: 700 }}>
                      <CheckCircleOutlined style={{ marginRight: 3 }} /> 0 {q.pkgUnit} (0 {q.uom})
                    </Tag>
                  ) : (
                    `${formatQtyClean(q.balCtn)} ${q.pkgUnit} (${formatQtyClean(q.balQty)} ${q.uom})`
                  )}
                </span>
              </div>
              {q.orderQty > 0 && (
                <div style={{ fontSize: 10.5, color: token.colorTextSecondary, display: 'flex', justifyContent: 'space-between' }}>
                  <span>Cumulative:</span>
                  <span style={{ fontWeight: 700, color: q.isDone ? token.colorSuccess : token.colorText }}>
                    {formatQtyClean(q.cumCtn)} / {formatQtyClean(q.orderCtn)} {q.pkgUnit} ({q.isDone ? '100% Complete' : `${q.pct}%`})
                  </span>
                </div>
              )}
              {soSummaryList.length > 1 && (
                <div style={{ marginTop: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {soSummaryList.map((soc: any, sIdx: number) => {
                    const socUom = normalizeSalesUomCode(soc.uom) || q.uom;
                    const socPkg = formatPkgUnitLabel(soc.packagingUnit, socUom);
                    return (
                      <div
                        key={sIdx}
                        style={{
                          fontSize: 10,
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          color: token.colorText,
                          background: sIdx === 0 ? 'rgba(56, 189, 248, 0.08)' : 'rgba(192, 132, 252, 0.1)',
                          border: `1px solid ${sIdx === 0 ? 'rgba(56, 189, 248, 0.25)' : 'rgba(192, 132, 252, 0.25)'}`,
                          padding: '1px 5px',
                          borderRadius: 4,
                        }}
                      >
                        <span style={{ fontWeight: 700, color: sIdx === 0 ? token.colorPrimary : '#7c3aed' }}>
                          {soc.socNumber}:
                        </span>
                        <span>
                          Disp: <b>{formatQtyClean(soc.thisDeliveryCartons)}</b> | Bal:{' '}
                          <b style={{ color: soc.isCompleted ? token.colorSuccess : token.colorWarning }}>
                            {formatQtyClean(soc.balanceCartons)}
                          </b>{' '}
                          {socPkg}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
              {q.orderQty > 0 && (
                <Progress
                  percent={q.pct}
                  size="small"
                  status={q.isDone ? 'success' : 'active'}
                  strokeColor={q.isDone ? token.colorSuccess : token.colorPrimary}
                  style={{ margin: 0 }}
                />
              )}
            </div>
          </Popover>
        );
      },
    },
    {
      title: 'Logistics',
      key: 'logistics',
      width: 200,
      render: (_, record) => {
        const wh = warehouses.find(w => w.id === record.warehouseId);
        return (
          <div className="inv-dates-cell">
            <div className="inv-date-row">
              <span className="badge-inv-terms">
                <CarOutlined style={{ marginRight: 3 }} /> Carrier
              </span>
              <span className="inv-date-val" style={{ fontWeight: 600 }}>
                {record.carrier || 'Standard Transport'}
              </span>
            </div>
            {record.trackingNumber && (
              <div className="inv-date-row">
                <span className="badge-inv-date">
                  <NumberOutlined style={{ marginRight: 3 }} /> Track #
                </span>
                <span className="inv-date-val" style={{ fontFamily: 'monospace' }}>
                  {record.trackingNumber}
                </span>
              </div>
            )}
            {wh && (
              <div className="inv-date-row">
                <span className="badge-inv-subtotal">
                  <ShopOutlined style={{ marginRight: 3 }} /> Warehouse
                </span>
                <span className="inv-date-val">{wh.name}</span>
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: 'Amounts',
      key: 'amounts',
      width: 190,
      render: (_, record) => (
        <div className="inv-amounts-cell">
          <div className="inv-amt-row">
            <span className="badge-inv-subtotal">Subtotal</span>
            <span className="inv-amt-val">Rs {formatDecimal(record.subtotal || 0)}</span>
          </div>
          <div className="inv-amt-row">
            <span className="badge-inv-tax">% Tax</span>
            <span className="inv-amt-val">Rs {formatDecimal(record.taxAmount || 0)}</span>
          </div>
          <div className="inv-amt-row amt-total-row">
            <span className="badge-inv-total">Total</span>
            <span className="inv-amt-val inv-amt-bold">Rs {formatDecimal(record.totalAmount || 0)}</span>
          </div>
        </div>
      ),
    },
    {
      title: 'Status',
      key: 'status',
      width: 130,
      align: 'center',
      render: (_, record) => {
        return <Tag style={{ ...statusBadgeStyle(record.status), fontWeight: token.fontWeightStrong, marginInlineEnd: 0 }}>
          {record.status}
        </Tag>;
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 255,
      align: 'center',
      render: (_, record) => {
        const s = deliveryStatus(record.status);
        const isDispatched = DISPATCHED_DN_STATUSES.has(s);
        const isFinal = s === 'DELIVERED';
        // After dispatch, editing and reversal are Administrator overrides; DELIVERED is read-only.
        const canEditRow = canUpdate && (s === 'DRAFT' || (isAdmin && isDispatched && !isFinal));
        const canCancelRow =
          (canUpdate || canDelete) && s !== 'CANCELLED' && !isFinal && (!isDispatched || isAdmin || isSuperAdmin);
        const nextSteps = renderNextStepActions(record);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: token.marginXXS }}>
          <div className="inv-actions-wrapper">
            <Tooltip title="View Details">
              <button
                className="inv-action-btn inv-btn-view"
                onClick={() => requestActionConfirmation(record, 'view')}
              >
                <EyeOutlined />
              </button>
            </Tooltip>
            {canPrint && (
              <Tooltip title="Print Delivery Challan">
                <button
                  className="inv-action-btn inv-btn-print"
                  onClick={() => requestActionConfirmation(record, 'print_challan')}
                >
                  <PrinterOutlined />
                </button>
              </Tooltip>
            )}
            {canPrint && (
              <Tooltip title="Print Outward Gate Pass">
                <button
                  className="inv-action-btn"
                  style={{ backgroundColor: '#b45309', color: '#fff' }}
                  onClick={() => requestActionConfirmation(record, 'gate_pass')}
                >
                  <SafetyCertificateOutlined />
                </button>
              </Tooltip>
            )}
            <Tooltip title="Share Delivery / Gate Pass via WhatsApp">
              <button
                className="inv-action-btn inv-btn-wa"
                onClick={() => {
                  const cust = customers.find((c) => c.id === record.customerId);
                  const custName =
                    record.companyName ||
                    (cust as any)?.name ||
                    (cust as any)?.companyName ||
                    'Customer';
                  const q = computeDeliveryQuantities(record, divisions);
                  const pkg = buildDeliveryWhatsAppPackaging(record, divisions, q.uom);
                  openWhatsAppWithTemplate(
                    '[DN-GP]',
                    {
                      company: getCompanyName(),
                      customer: custName,
                      doc_no: record.deliveryNumber || '',
                      gate_pass_no: record.gatePassNumber || '—',
                      soc_no: record.salesOrderNumber || record.salesOrder?.orderNumber || '—',
                      customer_po: record.customerPo || record.salesOrder?.customerPo || '—',
                      date: record.deliveryDate || '—',
                      division: record.divisionName || record.salesOrder?.division?.name || '—',
                      carrier: record.carrier || '—',
                      vehicle_no: record.trackingNumber || '—',
                      total_qty: `${formatQtyClean(q.dispQty)} ${q.uom}`,
                      packaging_label: pkg.packagingLabel,
                      total_cartons: pkg.totalPackages,
                      items: pkg.itemLines,
                    },
                    (cust as any)?.phone,
                  );
                }}
              >
                <WhatsAppOutlined />
              </button>
            </Tooltip>
            {canEditRow && (
              <Tooltip title={s === 'DRAFT' ? 'Edit Delivery' : 'Admin Override Edit'}>
                <button
                  className="inv-action-btn inv-btn-edit"
                  aria-label="Edit Delivery"
                  onClick={() => requestActionConfirmation(record, 'edit')}
                >
                  <EditOutlined />
                </button>
              </Tooltip>
            )}
            {isDispatched && (
              isDeliveryInvoiced(record) ? (
                canViewInvoice && (
                  <Tooltip title={`View Invoice ${record.invoicedInvoiceNo || record.invoicedInvoice?.invoiceNo || ''}`.trim()}>
                    <Button size="small" aria-label="View Invoice" icon={<FileTextOutlined />}
                      style={{ background: token.colorSuccessBg, color: token.colorSuccessText, borderColor: token.colorSuccessBorder }}
                      onClick={() => openLinkedInvoice(record)} />
                  </Tooltip>
                )
              ) : canCreateInvoice ? (
                <Tooltip title="Create Invoice">
                  <Button size="small" aria-label="Create Invoice" icon={<FileTextOutlined />}
                    style={{ background: token.colorWarningBg, color: token.colorWarningText, borderColor: token.colorWarningBorder }}
                    onClick={() => requestActionConfirmation(record, 'invoice')} />
                </Tooltip>
              ) : null
            )}
            {canCancelRow && (
              <Tooltip title={isDispatched ? 'Forced Reversal (Administrator)' : 'Cancel Delivery'}>
                <Button size="small" aria-label="Cancel Delivery" icon={<StopOutlined />} style={stageColors.CANCELLED}
                  onClick={() => requestActionConfirmation(record, 'cancel')} />
              </Tooltip>
            )}
            {s === 'CANCELLED' && canUpdate && (
              <Tooltip title="Restore Cancelled Delivery Back to Draft">
                <Button size="small" icon={<RollbackOutlined />} style={stageColors.DRAFT}
                  onClick={() => requestActionConfirmation(record, 'restore')}>
                  Restore to Draft
                </Button>
              </Tooltip>
            )}
            {(s === 'DRAFT' || s === 'CANCELLED') && canDelete && (
              <Tooltip title="Delete Delivery">
                <button
                  className="inv-action-btn inv-btn-cancel"
                  style={{ color: '#ef4444' }}
                  onClick={() => requestActionConfirmation(record, 'delete')}
                >
                  <DeleteOutlined />
                </button>
              </Tooltip>
            )}
          </div>
          {nextSteps.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: token.marginXXS }}>
              {nextSteps}
            </div>
          )}
          </div>
        );
      },
    },
  ];

  const { visibleColumns, selectorProps } = useColumnVisibility('pwi_cols_sales_deliveries', columns);

  // Pagination calculation
  const totalEntries = displayedDeliveries.length;
  const startEntry = totalEntries === 0 ? 0 : (page - 1) * pageSize + 1;
  const endEntry = Math.min(page * pageSize, totalEntries);
  const totalPages = Math.ceil(totalEntries / pageSize) || 1;

  const paginatedDeliveries = useMemo(() => {
    const start = (page - 1) * pageSize;
    return displayedDeliveries.slice(start, start + pageSize);
  }, [displayedDeliveries, page, pageSize]);

  // Active Sheet KPI Summary Metrics (Division / UOM Aware)
  const activeSheetMetrics = useMemo(() => {
    let totalGross = 0;
    let totalCartons = 0;
    let totalValue = 0;
    let totalOrderGross = 0;
    const itemSet = new Set<string>();
    const carrierSet = new Set<string>();
    const customerSet = new Set<string>();
    const uomBuckets = new Map<string, number>();
    const pkgBuckets = new Map<string, number>();

    displayedDeliveries.forEach(del => {
      const q = computeDeliveryQuantities(del, divisions);

      totalGross += q.dispQty;
      totalCartons += q.dispCtn;
      totalValue += Number(del.totalAmount) || 0;
      totalOrderGross += q.orderQty || q.dispQty;

      uomBuckets.set(q.uom, (uomBuckets.get(q.uom) || 0) + q.dispQty);
      pkgBuckets.set(q.pkgUnit, (pkgBuckets.get(q.pkgUnit) || 0) + q.dispCtn);

      if (del.carrier) carrierSet.add(del.carrier);
      if (del.customerId) customerSet.add(del.customerId);

      if (del.itemsSummary && del.itemsSummary.length > 0) {
        del.itemsSummary.forEach(i => {
          const key = i.itemId || i.itemCode || i.itemName;
          if (key) itemSet.add(key);
        });
      } else if (del.lines && del.lines.length > 0) {
        del.lines.forEach(l => {
          const key = l.itemId || l.itemCode || l.itemName;
          if (key) itemSet.add(key);
        });
      }
    });

    const totalNotes = displayedDeliveries.length;
    const distinctItemsCount = itemSet.size > 0 ? itemSet.size : totalNotes;
    const distinctCarriersCount = carrierSet.size;
    const distinctCustomersCount = customerSet.size;

    const uomKeys = Array.from(uomBuckets.keys());
    const pkgKeys = Array.from(pkgBuckets.keys());
    const primaryUomLabel = uomKeys.length === 1 ? uomKeys[0] : (uomKeys.length > 1 ? 'Mixed Units' : 'GRS');
    const primaryPkgLabel = pkgKeys.length === 1 ? pkgKeys[0] : (pkgKeys.length > 1 ? pkgKeys.join(' / ') : 'CTN');
    const pkgNoun = pkgKeys.length === 1 ? (pkgKeys[0] === 'CTN' ? 'Cartons' : pkgKeys[0]) : 'Packages';
    const uomBreakdownSub =
      uomKeys.length > 1
        ? Array.from(uomBuckets.entries())
            .map(([u, qty]) => `${formatQtyClean(qty)} ${u}`)
            .join(' · ')
        : undefined;
    const pkgBreakdownSub =
      pkgKeys.length > 1
        ? Array.from(pkgBuckets.entries())
            .map(([p, qty]) => `${formatQtyClean(qty)} ${p}`)
            .join(' · ')
        : undefined;

    return {
      totalNotes,
      totalGross,
      totalCartons,
      totalValue,
      totalOrderGross,
      distinctItemsCount,
      distinctCarriersCount,
      distinctCustomersCount,
      primaryUomLabel,
      primaryPkgLabel,
      pkgNoun,
      uomBreakdownSub,
      pkgBreakdownSub,
    };
  }, [displayedDeliveries, divisions]);

  const currentSheetConfig = useMemo(() => {
    const formatCompactKpi = (val: number, fallback: string): string => {
      const abs = Math.abs(val);
      const sign = val < 0 ? '-' : '';
      if (abs >= 1_000_000) {
        return `${sign}${(abs / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Mn`;
      }
      if (abs >= 1_000) {
        return `${sign}${(abs / 1_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} K`;
      }
      return fallback;
    };

    const qtyValStr = formatQtyClean(activeSheetMetrics.totalGross);
    const qtyCompactStr = formatCompactKpi(activeSheetMetrics.totalGross, qtyValStr);
    const pkgValStr = formatQtyClean(activeSheetMetrics.totalCartons);
    const uomUnit = activeSheetMetrics.primaryUomLabel;
    const pkgUnit = activeSheetMetrics.primaryPkgLabel;
    const pkgNoun = activeSheetMetrics.pkgNoun;
    const fullValStr = `Rs ${formatDecimal(activeSheetMetrics.totalValue)}`;
    const compactValStr = `Rs ${formatCompactKpi(activeSheetMetrics.totalValue, formatDecimal(activeSheetMetrics.totalValue))}`;
    const qtyFullTitle = `${qtyValStr} ${uomUnit}`;
    const valFullTitle = `${fullValStr} PKR`;

    switch (activeChevron) {
      case 'DRAFT':
        return {
          title: 'Draft Deliveries Sheet',
          stageBadge: 'STAGE 1: DRAFT & PREPARATION',
          description: 'Deliveries prepared in warehouse, awaiting vehicle dispatch clearance and gate pass generation.',
          card1: {
            title: 'Draft Deliveries',
            value: `${activeSheetMetrics.totalNotes}`,
            unit: 'Notes',
            sub: `${activeSheetMetrics.distinctCustomersCount} Customers assigned`,
            bg: 'linear-gradient(135deg, rgba(232, 154, 36, 0.22) 0%, rgba(180, 83, 9, 0.32) 100%)',
            glow: '#e89a24',
            icon: <EditOutlined />,
          },
          card2: {
            title: `Draft Dispatched Qty (${uomUnit})`,
            value: qtyCompactStr,
            fullTitle: qtyFullTitle,
            unit: uomUnit,
            sub: activeSheetMetrics.uomBreakdownSub || 'Packaged quantity ready in store',
            bg: 'linear-gradient(135deg, rgba(16, 185, 129, 0.2) 0%, rgba(6, 95, 70, 0.32) 100%)',
            glow: '#10b981',
            icon: <InboxOutlined />,
          },
          card3: {
            title: `Draft ${pkgNoun} & SKUs`,
            value: pkgValStr,
            unit: pkgUnit,
            sub: activeSheetMetrics.pkgBreakdownSub
              ? `${activeSheetMetrics.pkgBreakdownSub} | ${activeSheetMetrics.distinctItemsCount} SKUs`
              : `${activeSheetMetrics.distinctItemsCount} Product lines queued`,
            bg: 'linear-gradient(135deg, rgba(59, 130, 246, 0.2) 0%, rgba(30, 58, 138, 0.32) 100%)',
            glow: '#3b82f6',
            icon: <ShopOutlined />,
          },
          card4: {
            title: 'Draft Financial Value',
            value: compactValStr,
            fullTitle: valFullTitle,
            unit: 'PKR',
            sub: 'Pending dispatch balance',
            bg: 'linear-gradient(135deg, rgba(139, 92, 246, 0.2) 0%, rgba(91, 33, 182, 0.32) 100%)',
            glow: '#8b5cf6',
            icon: <SafetyCertificateOutlined />,
          },
        };

      case 'CONFIRMED':
      case 'SHIPPED': {
        const confirmed = activeChevron === 'CONFIRMED';
        const accent = confirmed ? token.purple6 : token.blue6;
        return {
          title: confirmed ? 'Confirmed Deliveries Sheet' : 'In-Transit Shipments Sheet',
          stageBadge: confirmed ? 'Confirmed' : 'Shipped',
          description: confirmed ? 'Delivery notes confirmed and posted.' : 'Shipments in transit.',
          card1: {
            title: confirmed ? 'Confirmed Deliveries' : 'In-Transit Shipments',
            value: `${activeSheetMetrics.totalNotes}`,
            unit: confirmed ? 'Delivery Notes' : 'Active Consignments',
            sub: confirmed
              ? `${activeSheetMetrics.distinctCustomersCount} Customers`
              : `${activeSheetMetrics.distinctCarriersCount} Carriers in transit`,
            bg: confirmed ? token.purple1 : token.blue1,
            glow: accent,
            icon: <CarOutlined />,
          },
          card2: {
            title: confirmed ? `Confirmed Quantity (${uomUnit})` : `Dispatched Quantity in Transit (${uomUnit})`,
            value: qtyCompactStr,
            fullTitle: qtyFullTitle,
            unit: uomUnit,
            sub: activeSheetMetrics.uomBreakdownSub || (confirmed ? 'Quantity on confirmed delivery notes' : 'Consignments in transit'),
            bg: 'linear-gradient(135deg, rgba(16, 185, 129, 0.2) 0%, rgba(6, 95, 70, 0.32) 100%)',
            glow: '#10b981',
            icon: <InboxOutlined />,
          },
          card3: {
            title: confirmed ? `Confirmed ${pkgNoun} & SKUs` : `In-Transit ${pkgNoun} & SKUs`,
            value: pkgValStr,
            unit: pkgUnit,
            sub: activeSheetMetrics.pkgBreakdownSub
              ? `${activeSheetMetrics.pkgBreakdownSub} | ${activeSheetMetrics.distinctItemsCount} SKUs`
              : `${activeSheetMetrics.distinctItemsCount} Product lines`,
            bg: 'linear-gradient(135deg, rgba(232, 154, 36, 0.2) 0%, rgba(180, 83, 9, 0.32) 100%)',
            glow: '#e89a24',
            icon: <ShopOutlined />,
          },
          card4: {
            title: confirmed ? 'Confirmed Net Value' : 'In-Transit Valuation',
            value: compactValStr,
            fullTitle: valFullTitle,
            unit: 'PKR',
            sub: confirmed ? 'Value of confirmed delivery notes' : 'Value of goods in transit',
            bg: 'linear-gradient(135deg, rgba(139, 92, 246, 0.2) 0%, rgba(91, 33, 182, 0.32) 100%)',
            glow: '#8b5cf6',
            icon: <SafetyCertificateOutlined />,
          },
        };
      }

      case 'DELIVERED':
        return {
          title: 'Delivered Consignments Sheet',
          stageBadge: 'Delivered',
          description: 'Shipments successfully received and acknowledged at customer destination warehouses.',
          card1: {
            title: 'Delivered Consignments',
            value: `${activeSheetMetrics.totalNotes}`,
            unit: 'Delivered Notes',
            sub: `${activeSheetMetrics.distinctCustomersCount} Satisfied customer accounts`,
            bg: token.colorSuccessBg,
            glow: token.colorSuccess,
            icon: <CheckCircleOutlined />,
          },
          card2: {
            title: `Delivered Volume (${uomUnit})`,
            value: qtyCompactStr,
            fullTitle: qtyFullTitle,
            unit: uomUnit,
            sub: activeSheetMetrics.uomBreakdownSub || 'Physical volume delivered to clients',
            bg: 'linear-gradient(135deg, rgba(14, 165, 233, 0.2) 0%, rgba(3, 105, 161, 0.32) 100%)',
            glow: '#0ea5e9',
            icon: <InboxOutlined />,
          },
          card3: {
            title: `Delivered ${pkgNoun} & SKUs`,
            value: pkgValStr,
            unit: pkgUnit,
            sub: activeSheetMetrics.pkgBreakdownSub
              ? `${activeSheetMetrics.pkgBreakdownSub} | ${activeSheetMetrics.distinctItemsCount} SKUs`
              : `${activeSheetMetrics.distinctItemsCount} Product SKUs delivered`,
            bg: 'linear-gradient(135deg, rgba(232, 154, 36, 0.2) 0%, rgba(180, 83, 9, 0.32) 100%)',
            glow: '#e89a24',
            icon: <ShopOutlined />,
          },
          card4: {
            title: 'Delivered Net Value',
            value: compactValStr,
            fullTitle: valFullTitle,
            unit: 'PKR',
            sub: 'Ready for official sales billing',
            bg: 'linear-gradient(135deg, rgba(139, 92, 246, 0.2) 0%, rgba(91, 33, 182, 0.32) 100%)',
            glow: '#8b5cf6',
            icon: <SafetyCertificateOutlined />,
          },
        };

      case 'CANCELLED':
        return {
          title: 'Cancelled Dispatches Sheet',
          stageBadge: 'STAGE: CANCELLED & VOIDED',
          description: 'Voided delivery orders; inventory allocations restored to available finished goods stock.',
          card1: {
            title: 'Cancelled Deliveries',
            value: `${activeSheetMetrics.totalNotes}`,
            unit: 'Voided Notes',
            sub: 'Removed from active shipping pipeline',
            bg: 'linear-gradient(135deg, rgba(217, 107, 107, 0.22) 0%, rgba(153, 27, 27, 0.32) 100%)',
            glow: '#d96b6b',
            icon: <StopOutlined />,
          },
          card2: {
            title: `Cancelled Volume (${uomUnit})`,
            value: qtyCompactStr,
            fullTitle: qtyFullTitle,
            unit: uomUnit,
            sub: activeSheetMetrics.uomBreakdownSub || 'Restored back to finished stock',
            bg: 'linear-gradient(135deg, rgba(232, 154, 36, 0.2) 0%, rgba(180, 83, 9, 0.32) 100%)',
            glow: '#e89a24',
            icon: <InboxOutlined />,
          },
          card3: {
            title: `Cancelled ${pkgNoun}`,
            value: pkgValStr,
            unit: pkgUnit,
            sub: `${activeSheetMetrics.distinctItemsCount} Product lines unassigned`,
            bg: 'linear-gradient(135deg, rgba(59, 130, 246, 0.2) 0%, rgba(30, 58, 138, 0.32) 100%)',
            glow: '#3b82f6',
            icon: <ShopOutlined />,
          },
          card4: {
            title: 'Cancelled Value Amount',
            value: compactValStr,
            fullTitle: valFullTitle,
            unit: 'PKR',
            sub: 'Voided transaction amount',
            bg: 'linear-gradient(135deg, rgba(139, 92, 246, 0.2) 0%, rgba(91, 33, 182, 0.32) 100%)',
            glow: '#8b5cf6',
            icon: <SafetyCertificateOutlined />,
          },
        };

      default: // 'ALL'
        return {
          title: 'All Sales Deliveries Sheet',
          stageBadge: 'GLOBAL PIPELINE REPOSITORY',
          description: 'Master sheet displaying total sales deliveries across all logistics dispatch stages.',
          card1: {
            title: 'Total Deliveries',
            value: `${activeSheetMetrics.totalNotes}`,
            unit: 'Total Notes',
            sub: `${activeSheetMetrics.distinctCustomersCount} Customers across pipeline`,
            bg: 'linear-gradient(135deg, rgba(37, 99, 235, 0.22) 0%, rgba(30, 58, 138, 0.32) 100%)',
            glow: '#3b82f6',
            icon: <CarOutlined />,
          },
          card2: {
            title: `Dispatched Quantity (${uomUnit})`,
            value: qtyCompactStr,
            fullTitle: qtyFullTitle,
            unit: uomUnit,
            sub: activeSheetMetrics.uomBreakdownSub || 'Total quantity dispatched in pipeline',
            bg: 'linear-gradient(135deg, rgba(16, 185, 129, 0.2) 0%, rgba(6, 95, 70, 0.32) 100%)',
            glow: '#10b981',
            icon: <InboxOutlined />,
          },
          card3: {
            title: `Total ${pkgNoun} & SKUs`,
            value: pkgValStr,
            unit: pkgUnit,
            sub: activeSheetMetrics.pkgBreakdownSub
              ? `${activeSheetMetrics.pkgBreakdownSub} | ${activeSheetMetrics.distinctItemsCount} Items`
              : `${activeSheetMetrics.distinctItemsCount} Items | ${activeSheetMetrics.distinctCarriersCount} Carriers`,
            bg: 'linear-gradient(135deg, rgba(232, 154, 36, 0.2) 0%, rgba(180, 83, 9, 0.32) 100%)',
            glow: '#e89a24',
            icon: <ShopOutlined />,
          },
          card4: {
            title: 'Stage Financial Value',
            value: compactValStr,
            fullTitle: valFullTitle,
            unit: 'PKR',
            sub: 'Total pipeline dispatch value',
            bg: 'linear-gradient(135deg, rgba(139, 92, 246, 0.2) 0%, rgba(91, 33, 182, 0.32) 100%)',
            glow: '#8b5cf6',
            icon: <SafetyCertificateOutlined />,
          },
        };
    }
  }, [activeChevron, activeSheetMetrics, token]);

  return (
    <div className="inv-page-container">
      {/* Main Card */}
      <div className="inv-main-card">
        {/* Card Header Title */}
        <div className="inv-card-header">
          <CarOutlined className="inv-card-header-icon" />
          <h2 className="inv-card-header-title">Deliveries</h2>
        </div>

        {/* Process Chevron Ribbon (True Interlocking Arrow Pipeline) */}
        <div className="inv-chevron-ribbon" role="group" aria-label="Delivery status">
          {DELIVERY_STAGES.map((stage, index) => {
            const selected = activeChevron === stage;
            const colors = stageColors[stage];
            return (
              <button key={stage} type="button" aria-pressed={selected}
                className={`inv-chevron-item ${selected ? 'active' : ''}`}
                style={{
                  border: 0,
                  background: colors.background,
                  boxShadow: `inset 0 -${selected ? 4 : 2}px 0 ${colors.borderColor}`,
                  zIndex: DELIVERY_STAGES.length - index,
                }}
                onClick={() => { setActiveChevron(stage); setPage(1); }}
              >
                <span style={{ color: colors.color, textShadow: 'none' }}>{stage} ({chevronCounts[stage]})</span>
              </button>
            );
          })}
        </div>

        {/* Distinctive Mint Green Accent Line */}
        <div className="inv-mint-accent-line" style={{ marginBottom: 16 }} />

        {/* Active Sheet Banner */}
        <div className="delivery-sheet-header-banner">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
              <span className="delivery-sheet-badge" style={stageColors[activeChevron]}>
                {currentSheetConfig.stageBadge}
              </span>
              <h3 className="delivery-sheet-title">{currentSheetConfig.title}</h3>
              <Tag color="blue" style={{ fontWeight: 700, borderRadius: 10, margin: 0 }}>
                {displayedDeliveries.length} Records
              </Tag>
            </div>
            <div className="delivery-sheet-subtitle">{currentSheetConfig.description}</div>
          </div>
        </div>

        {/* 4 Interactive KPI Cards for the Active Sheet */}
        <div className="delivery-kpi-grid">
          {/* Card 1 */}
          <div className="delivery-kpi-card" style={{ background: currentSheetConfig.card1.bg, borderLeft: `3px solid ${currentSheetConfig.card1.glow}` }}>
            <div className="delivery-kpi-watermark-icon" style={{ color: currentSheetConfig.card1.glow }}>
              {currentSheetConfig.card1.icon}
            </div>
            <div className="delivery-kpi-header">
              <div className="delivery-kpi-pill" style={{ background: currentSheetConfig.card1.glow }} />
              <div className="delivery-kpi-title">{currentSheetConfig.card1.title}</div>
            </div>
            <div className="delivery-kpi-value-row">
              <span className="delivery-kpi-value" style={{ color: token.colorText }}>{currentSheetConfig.card1.value}</span>
              <span className="delivery-kpi-unit">{currentSheetConfig.card1.unit}</span>
            </div>
            <div className="delivery-kpi-sub">{currentSheetConfig.card1.sub}</div>
          </div>

          {/* Card 2 */}
          <div className="delivery-kpi-card" style={{ background: currentSheetConfig.card2.bg, borderLeft: `3px solid ${currentSheetConfig.card2.glow}` }}>
            <div className="delivery-kpi-watermark-icon" style={{ color: currentSheetConfig.card2.glow }}>
              {currentSheetConfig.card2.icon}
            </div>
            <div className="delivery-kpi-header">
              <div className="delivery-kpi-pill" style={{ background: currentSheetConfig.card2.glow }} />
              <div className="delivery-kpi-title">{currentSheetConfig.card2.title}</div>
            </div>
            <div className="delivery-kpi-value-row">
              <span className="delivery-kpi-value" title={currentSheetConfig.card2.fullTitle}>
                {currentSheetConfig.card2.value}
              </span>
              <span className="delivery-kpi-unit">{currentSheetConfig.card2.unit}</span>
            </div>
            <div className="delivery-kpi-sub">{currentSheetConfig.card2.sub}</div>
          </div>

          {/* Card 3 */}
          <div className="delivery-kpi-card" style={{ background: currentSheetConfig.card3.bg, borderLeft: `3px solid ${currentSheetConfig.card3.glow}` }}>
            <div className="delivery-kpi-watermark-icon" style={{ color: currentSheetConfig.card3.glow }}>
              {currentSheetConfig.card3.icon}
            </div>
            <div className="delivery-kpi-header">
              <div className="delivery-kpi-pill" style={{ background: currentSheetConfig.card3.glow }} />
              <div className="delivery-kpi-title">{currentSheetConfig.card3.title}</div>
            </div>
            <div className="delivery-kpi-value-row">
              <span className="delivery-kpi-value">{currentSheetConfig.card3.value}</span>
              <span className="delivery-kpi-unit">{currentSheetConfig.card3.unit}</span>
            </div>
            <div className="delivery-kpi-sub">{currentSheetConfig.card3.sub}</div>
          </div>

          {/* Card 4 */}
          <div className="delivery-kpi-card" style={{ background: currentSheetConfig.card4.bg, borderLeft: `3px solid ${currentSheetConfig.card4.glow}` }}>
            <div className="delivery-kpi-watermark-icon" style={{ color: currentSheetConfig.card4.glow }}>
              {currentSheetConfig.card4.icon}
            </div>
            <div className="delivery-kpi-header" style={{ justifyContent: 'space-between', width: '100%' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div className="delivery-kpi-pill" style={{ background: currentSheetConfig.card4.glow }} />
                <div className="delivery-kpi-title">{currentSheetConfig.card4.title}</div>
              </div>
              {canRevealFinancialValue && (
                <Tooltip title={showFinancialValue ? 'Hide financial value' : 'Reveal financial value'}>
                  <Button
                    type="text"
                    size="small"
                    icon={showFinancialValue ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    onClick={() => setShowFinancialValue((prev) => !prev)}
                    aria-label={showFinancialValue ? 'Hide financial value' : 'Reveal financial value'}
                    style={{
                      color: token.colorTextSecondary,
                      width: 24,
                      height: 24,
                      minWidth: 24,
                      padding: 0,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      zIndex: 2,
                    }}
                  />
                </Tooltip>
              )}
            </div>
            <div className="delivery-kpi-value-row">
              <span
                className="delivery-kpi-value"
                title={canRevealFinancialValue && showFinancialValue ? currentSheetConfig.card4.fullTitle : undefined}
              >
                {canRevealFinancialValue && showFinancialValue ? currentSheetConfig.card4.value : 'Rs •••••••'}
              </span>
              <span className="delivery-kpi-unit">{currentSheetConfig.card4.unit}</span>
            </div>
            <div className="delivery-kpi-sub">{currentSheetConfig.card4.sub}</div>
          </div>
        </div>

        {/* Enterprise Professional Toolbar */}
        <div className="delivery-enterprise-toolbar">
          {/* Left: Modern Search Bar & Filters */}
          <div className="delivery-toolbar-left">
            <div className="delivery-search-wrapper">
              <Input
                className="delivery-search-input"
                placeholder="Search by DN#, Gate Pass#, SOC#, Customer, Carrier or Tracking..."
                prefix={<SearchOutlined className="delivery-search-icon" />}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                onPressEnter={() => setPage(1)}
                allowClear
              />
            </div>

            <Button
              className={`delivery-filter-btn ${!filtersCollapsed ? 'active' : ''}`}
              icon={<FilterOutlined />}
              onClick={() => setFiltersCollapsed((prev) => !prev)}
            >
              Filters
              {activeFilterCount > 0 && (
                <span className="delivery-filter-pill">{activeFilterCount}</span>
              )}
            </Button>

            {(activeFilterCount > 0 || search) && (
              <Button
                type="text"
                size="small"
                icon={<ClearOutlined />}
                onClick={handleClearAll}
                className="delivery-reset-btn"
              >
                Reset
              </Button>
            )}
          </div>

          {/* Right: Page Size Selector & Quick Actions */}
          <div className="delivery-toolbar-right">
            <div className="delivery-entries-pill">
              <span className="delivery-entries-label">Show:</span>
              <Select
                className="delivery-pagesize-select"
                value={pageSize}
                onChange={(val) => { setPageSize(val); setPage(1); }}
                size="small"
                popupMatchSelectWidth={false}
              >
                <Select.Option value={10}>10</Select.Option>
                <Select.Option value={25}>25</Select.Option>
                <Select.Option value={50}>50</Select.Option>
                <Select.Option value={100}>100</Select.Option>
              </Select>
              <span className="delivery-entries-label">entries</span>
            </div>

            <div className="delivery-toolbar-divider" />

            <TableColumnSelector {...selectorProps} size="small" />

            <div className="delivery-toolbar-divider" />

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <CalendarOutlined style={{ color: token.colorTextSecondary, fontSize: 13 }} />
              <Select
                size="small"
                value={filterQuickPeriod}
                onChange={handleQuickPeriodChange}
                style={{ minWidth: 152 }}
                popupMatchSelectWidth={false}
                aria-label="Quick Period"
              >
                <Select.Option value="THIS_WEEK">This Week</Select.Option>
                <Select.Option value="THIS_MONTH">This Month</Select.Option>
                <Select.Option value="THIS_QUARTER">This Quarter</Select.Option>
                <Select.Option value="LAST_WEEK">Last Week</Select.Option>
                <Select.Option value="LAST_MONTH">Last Month</Select.Option>
                <Select.Option value="LAST_QUARTER">Last Quarter</Select.Option>
                <Select.Option value="ALL">Custom / All Dates</Select.Option>
              </Select>
            </div>
          </div>
        </div>

        {/* Collapsible Panel with ALL Filters */}
        {!filtersCollapsed && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              padding: '12px 14px',
              background: 'var(--theme-surface-subtle, rgba(0, 0, 0, 0.02))',
              border: '1px solid var(--theme-border, #e2e8f0)',
              borderRadius: 8,
              marginBottom: 14,
            }}
          >
            {/* Header: Title + Active Count */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 6, borderBottom: '1px dashed var(--theme-border, #e2e8f0)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <FilterOutlined style={{ color: 'var(--theme-primary, #3b82f6)', fontSize: 14 }} />
                <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--theme-text, #1e293b)' }}>
                  Filter Deliveries
                </span>
                {activeFilterCount > 0 && (
                  <Tag color="blue" style={{ margin: 0, borderRadius: 10, fontSize: 11, fontWeight: 600 }}>
                    {activeFilterCount} Active
                  </Tag>
                )}
              </div>
            </div>

            {/* Grid of the 6 Filter Boxes */}
            <div className="inv-filter-boxes-grid">
              {/* Box 1: DIVISION */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <ApartmentOutlined /> DIVISION
                </div>
                <Select
                  placeholder="All divisions"
                  allowClear={!isDivisionRestricted}
                  disabled={isDivisionLocked}
                  className="inv-filter-box-select"
                  value={filterDivision}
                  onChange={(val) => setFilterDivision(val)}
                >
                  {selectableDivisions.map(d => (
                    <Select.Option key={d.id} value={d.id}>{d.name} ({d.divisionCode})</Select.Option>
                  ))}
                </Select>
              </div>

              {/* Box 2: CARRIER */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <CarOutlined /> CARRIER
                </div>
                <Select
                  placeholder="All carriers"
                  allowClear
                  className="inv-filter-box-select"
                  value={filterCarrier}
                  onChange={(val) => setFilterCarrier(val)}
                >
                  {availableCarriers.map(c => (
                    <Select.Option key={c} value={c}>{c}</Select.Option>
                  ))}
                </Select>
              </div>

              {/* Box 3: CUSTOMER */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <UserOutlined /> CUSTOMER
                </div>
                <Select
                  placeholder="All customers"
                  allowClear
                  showSearch
                  optionFilterProp="children"
                  className="inv-filter-box-select"
                  value={filterCustomer}
                  onChange={(val) => setFilterCustomer(val)}
                >
                  {customers.map(c => (
                    <Select.Option key={c.id} value={c.id}>
                      {c.customerCode ? `[${c.customerCode}] ` : ''}{c.companyName || c.name}
                    </Select.Option>
                  ))}
                </Select>
              </div>

              {/* Box 4: STATUS */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <CheckOutlined /> STATUS
                </div>
                <Select
                  placeholder="All statuses"
                  allowClear
                  className="inv-filter-box-select"
                  value={activeChevron === 'ALL' ? undefined : activeChevron}
                  onChange={(stage: DeliveryStage | undefined) => { setActiveChevron(stage ?? 'ALL'); setPage(1); }}
                >
                  {DELIVERY_STAGES.map((stage) => (
                    <Select.Option key={stage} value={stage}>{stage === 'ALL' ? 'All statuses' : stage}</Select.Option>
                  ))}
                </Select>
              </div>

              {/* Box 5: SOC # */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <NumberOutlined /> SOC #
                </div>
                <Select
                  placeholder="All SOCs"
                  allowClear
                  showSearch
                  optionFilterProp="children"
                  className="inv-filter-box-select"
                  value={filterSoc}
                  onChange={(val) => {
                    setFilterSoc(val);
                    setPage(1);
                  }}
                >
                  {availableSocs.map(soc => (
                    <Select.Option key={soc} value={soc}>{soc}</Select.Option>
                  ))}
                </Select>
              </div>

              {/* Box 6: DATE FROM */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <CalendarOutlined /> DATE FROM
                </div>
                <Input
                  type="date"
                  className="inv-filter-date"
                  value={filterDateFrom || ''}
                  onChange={(e) => {
                    setFilterQuickPeriod('ALL');
                    setFilterDateFrom(e.target.value || undefined);
                  }}
                />
              </div>

              {/* Box 7: DATE TO */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <CalendarOutlined /> DATE TO
                </div>
                <Input
                  type="date"
                  className="inv-filter-date"
                  value={filterDateTo || ''}
                  onChange={(e) => {
                    setFilterQuickPeriod('ALL');
                    setFilterDateTo(e.target.value || undefined);
                  }}
                />
              </div>
            </div>

            {/* Footer with Clear Filters and Apply Filters inside */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                paddingTop: 8,
                borderTop: '1px solid var(--theme-border, #e2e8f0)',
              }}
            >
              <Button
                icon={<ClearOutlined />}
                onClick={handleClearAll}
                danger={activeFilterCount > 0}
              >
                Clear Filters
              </Button>

              <div style={{ display: 'flex', gap: 8 }}>
                <Button onClick={() => setFiltersCollapsed(true)}>
                  Close
                </Button>
                <Button
                  type="primary"
                  icon={<FilterOutlined />}
                  onClick={() => {
                    setPage(1);
                    setFiltersCollapsed(true);
                  }}
                  loading={loading}
                  style={{ fontWeight: 600 }}
                >
                  Apply Filters
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Workflow legend: which stage deducts stock and which one ends the flow */}
        <div
          role="note"
          aria-label="Delivery workflow"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: token.marginXS,
            padding: `${token.paddingXXS}px ${token.paddingSM}px`,
            marginBottom: token.marginXS,
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadius,
            fontSize: token.fontSizeSM,
            color: token.colorTextSecondary,
          }}
        >
          <span style={{ fontWeight: token.fontWeightStrong }}>Workflow:</span>
          {([
            ['DRAFT', '1. Draft', 'No Stock Cut'],
            ['CONFIRMED', '2. Confirmed', 'Stock Deducted & Invoice Ready'],
            ['SHIPPED', '3. Shipped', 'Optional'],
            ['DELIVERED', '4. Delivered', 'Final'],
          ] as const).map(([stage, label, hint], index) => (
            <React.Fragment key={stage}>
              {index > 0 && <span aria-hidden="true" style={{ color: token.colorTextQuaternary }}>→</span>}
              <span>
                <span style={{ color: stageColors[stage].color, fontWeight: token.fontWeightStrong }}>{label}</span> ({hint})
              </span>
            </React.Fragment>
          ))}
        </div>

        {/* Custom ERP Table */}
        <Table
          columns={visibleColumns}
          dataSource={paginatedDeliveries}
          rowKey="id"
          loading={loading}
          pagination={false}
          size="small"
          className="inv-custom-table dn-compact-table"
          scroll={{ x: 'max-content' }}
        />

        {/* Custom Pagination Footer */}
        <div className="inv-pagination-footer">
          <div className="inv-pagination-info">
            Showing {startEntry} to {endEntry} of {totalEntries} entries
          </div>
          <div className="inv-pagination-buttons">
            <button
              className="inv-page-btn"
              disabled={page <= 1}
              onClick={() => setPage(prev => Math.max(1, prev - 1))}
            >
              Previous
            </button>
            <span className="inv-page-indicator">
              Page {page} of {totalPages}
            </span>
            <button
              className="inv-page-btn"
              disabled={page >= totalPages}
              onClick={() => setPage(prev => Math.min(totalPages, prev + 1))}
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Create / Edit Delivery Modal — Daily Production Entry Wizard Style with 7px Outer Translucent Frame */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingRight: 8 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 10,
                background: 'linear-gradient(135deg, #ea580c 0%, #f97316 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 4px 14px rgba(234, 88, 12, 0.38)',
                color: '#ffffff',
                fontSize: 20,
                flexShrink: 0,
              }}
            >
              <CarOutlined />
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 10.5,
                  fontWeight: 900,
                  textTransform: 'uppercase',
                  letterSpacing: '1.1px',
                  color: '#ea580c',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span>SALES &amp; DISPATCH · DELIVERY CHALLAN &amp; GATE PASS</span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: token.colorTextSecondary,
                    backgroundColor: token.colorFillAlter,
                    padding: '1px 8px',
                    borderRadius: 6,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    letterSpacing: 'normal',
                    textTransform: 'none',
                  }}
                >
                  Drag to Move
                </span>
              </div>
              <div style={{ fontSize: 19, fontWeight: 900, color: token.colorText, marginTop: 1 }}>
                {editingItem ? `Edit Delivery Note — ${editingItem.deliveryNumber || ''}` : 'Create Sales Delivery'}
              </div>
            </div>
          </div>
        }
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        minimizedTitle={editingItem ? `Edit Delivery Note — ${editingItem.deliveryNumber || ''}` : 'Create Sales Delivery'}
        width={1100}
        styles={{
          content: {
            padding: 7,
            borderRadius: 22,
            background: 'color-mix(in srgb, var(--theme-primary, #ea580c) 8%, rgba(148, 163, 184, 0.22))',
            backdropFilter: 'blur(12px)',
            border: '1px solid rgba(255, 255, 255, 0.25)',
            boxShadow: '0 24px 64px rgba(0, 0, 0, 0.28)',
          },
          header: {
            backgroundColor: token.colorBgContainer,
            borderRadius: '16px 16px 0 0',
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            padding: '14px 20px',
            marginBottom: 0,
          },
          body: {
            backgroundColor: token.colorBgLayout,
            padding: '16px 20px',
            maxHeight: 'calc(100vh - 220px)',
            overflowY: 'auto',
          },
          footer: {
            backgroundColor: token.colorBgContainer,
            borderRadius: '0 0 16px 16px',
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            padding: '12px 20px',
            marginTop: 0,
          },
        }}
        footer={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Button
                key="preview-gp"
                size="large"
                icon={<SafetyCertificateOutlined />}
                style={{
                  backgroundColor: '#0284c7',
                  borderColor: '#0284c7',
                  color: '#ffffff',
                  fontWeight: 600,
                  borderRadius: 10,
                }}
                onClick={handleModalPreviewGatePass}
              >
                Preview Gate Pass
              </Button>
              {canPrint && (
                <Button
                  key="preview-dc"
                  size="large"
                  icon={<PrinterOutlined />}
                  style={{
                    backgroundColor: '#475569',
                    borderColor: '#475569',
                    color: '#ffffff',
                    fontWeight: 600,
                    borderRadius: 10,
                  }}
                  onClick={handleModalPrintChallan}
                >
                  Print Delivery Challan
                </Button>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Button
                key="cancel"
                size="large"
                onClick={() => setModalVisible(false)}
                style={{ minWidth: 100, borderRadius: 10, fontWeight: 600 }}
              >
                Cancel
              </Button>
              <Button
                key="submit"
                type="primary"
                size="large"
                loading={isSubmitting}
                disabled={isSubmitting || (draftPackingShortfalls.length > 0 && !isSuperAdmin) || packingStyleIssues.length > 0 || batchIssues.length > 0}
                title={
                  packingStyleIssues.length > 0
                    ? 'Select a Packing Style with enough ready cartons on every line'
                    : batchIssues.length > 0
                    ? batchIssues[0].message
                    : draftPackingShortfalls.length > 0 && !isSuperAdmin
                    ? 'Delivery quantity exceeds the packed stock available for the SOC'
                    : undefined
                }
                onClick={handleSubmitForm}
                style={{
                  minWidth: 180,
                  borderRadius: 10,
                  fontWeight: 700,
                  border: 'none',
                  background: 'linear-gradient(135deg, #ea580c 0%, #f97316 100%)',
                  boxShadow: '0 4px 14px rgba(234, 88, 12, 0.35)',
                }}
              >
                {editingItem ? 'Update Delivery' : 'Save & Create Delivery'}
              </Button>
            </div>
          </div>
        }
      >
        <AdminOverrideBanner
          show={Boolean(editingItem) && String(editingItem?.status || 'DRAFT').toUpperCase() !== 'DRAFT'}
          status={editingItem?.status}
          restriction={
            String(editingItem?.status || '').toUpperCase() === 'CONFIRMED'
              ? 'This delivery has already deducted stock and credited the sales order. Items, quantities, UOM, warehouse and SOC allocation are locked; prices, tax, dates, carrier, tracking, gate pass and notes can be changed. To change goods, record a Sales Return and issue a new delivery note.'
              : 'Stock has not been deducted yet, so lines can still be changed. Stock and SOC shipped quantities are posted when the delivery is confirmed.'
          }
        />
        <Form form={form} layout="vertical">
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="divisionId" label="Division" rules={[{ required: true, message: 'Please select division' }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="Select division"
                  onChange={handleModalDivisionChange}
                  options={divisions.map((d) => ({ value: d.id, label: `${d.divisionCode ? `[${d.divisionCode}] ` : ''}${d.name}` }))}
                />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="customerId" label="Customer" rules={[{ required: true, message: 'Please select customer' }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder={modalDivisionId ? "Select customer" : "Select Division first"}
                  onChange={handleCustomerChange}
                  options={modalCustomers.map((c) => ({ value: c.id, label: `${c.customerCode ? `[${c.customerCode}] ` : ''}${c.companyName || c.name}` }))}
                />
              </Form.Item>
              {customerCreditStatus && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: -12, marginBottom: 8 }}>
                  <Tag color={customerCreditStatus.creditHold ? 'red' : customerCreditStatus.exceedsCreditLimit ? 'orange' : 'blue'} style={{ margin: 0 }}>
                    Limit: {customerCreditStatus.creditLimit > 0 ? `Rs ${formatDecimal(customerCreditStatus.creditLimit)}` : 'Unlimited'}
                  </Tag>
                  <Tag color={customerCreditStatus.currentBalance > 0 ? 'volcano' : 'green'} style={{ margin: 0 }}>
                    Bal: Rs {formatDecimal(Math.abs(customerCreditStatus.currentBalance || 0))} {customerCreditStatus.currentBalance > 0 ? 'DR' : ''}
                  </Tag>
                  <Tag style={{ margin: 0 }}>{customerCreditStatus.paymentTerms || 'Cash / Immediate'}</Tag>
                  {customerCreditStatus.creditHold && <Tag color="error" style={{ margin: 0 }}>CREDIT HOLD</Tag>}
                </div>
              )}
            </Col>
            <Col span={8}>
              <Form.Item name="warehouseId" label="Warehouse">
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={modalDivisionId ? "Select warehouse" : "Select Division first"}
                  options={modalWarehouses.map((w) => ({ value: w.id, label: `${w.warehouseCode} — ${w.name}` }))}
                />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="customerPo" label="Customer PO #">
                <Select
                  allowClear
                  showSearch
                  placeholder={customerPos.length > 0 ? "Select Customer PO" : "Select Customer first (or type PO)"}
                  onChange={handleCustomerPoChange}
                  options={customerPos.map(po => ({ value: po, label: po }))}
                  notFoundContent={customerPos.length === 0 ? "No active POs found for customer" : undefined}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="salesOrderIds" label="Sales Order Confirmation(s) (SOC #) — Multi-Select Allowed">
                <Select
                  mode="multiple"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={customerSalesOrders.length > 0 ? "Select one or more SOCs..." : "Select Customer first"}
                  onChange={(val) => handleSalesOrdersChange(val)}
                  options={customerSalesOrders.map((so) => ({
                    value: so.id,
                    label: `${so.orderNumber}${so.customerPo ? ` (PO: ${so.customerPo})` : ''} — ${so.items?.length || 0} items`,
                  }))}
                  notFoundContent={customerSalesOrders.length === 0 ? "No pending sales orders for customer" : undefined}
                />
              </Form.Item>
            </Col>
          </Row>

          {/* Active Order Banner */}
          {selectedSoInfo && (
            <div style={{
              marginBottom: 16,
              padding: '10px 14px',
              borderRadius: 6,
              background: 'rgba(37, 99, 235, 0.12)',
              border: '1px solid rgba(59, 130, 246, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <BranchesOutlined style={{ color: '#38bdf8', fontSize: 16 }} />
                <span>
                  Linked SOC: <strong style={{ color: '#38bdf8' }}>{selectedSoInfo.orderNumber}</strong>
                  {selectedSoInfo.customerPo ? <span> (Customer PO: <strong style={{ color: '#fbbf24' }}>{selectedSoInfo.customerPo}</strong>)</span> : null}
                </span>
              </div>
              <Tag color="cyan" style={{ fontWeight: 700, margin: 0 }}>
                {selectedSoInfo.pendingCount} Balance Item(s) Auto-Loaded
              </Tag>
            </div>
          )}

          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="deliveryDate" label="Delivery Date (Dispatch Date)" rules={[{ required: true, message: 'Please specify delivery date' }]}>
                <Input type="date" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="expectedDate" label="Expected Date (from Order / Agreement)">
                <Input type="date" />
              </Form.Item>
            </Col>
          </Row>

          {/* Dynamic Early / On-Time / Delayed Dispatch Tag */}
          <Form.Item
            noStyle
            shouldUpdate={(prevValues, currentValues) =>
              prevValues.deliveryDate !== currentValues.deliveryDate ||
              prevValues.expectedDate !== currentValues.expectedDate
            }
          >
            {({ getFieldValue }) => {
              const dDate = getFieldValue('deliveryDate');
              const eDate = getFieldValue('expectedDate');
              if (!dDate || !eDate) return null;
              const diffDays = dayjs(eDate).diff(dayjs(dDate), 'day');
              return (
                <div style={{
                  marginBottom: 16,
                  padding: '8px 14px',
                  borderRadius: 6,
                  background: 'rgba(15, 23, 42, 0.6)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                }}>
                  <span style={{ fontSize: 12, color: 'var(--inv-text-muted, #94a3b8)', fontWeight: 600 }}>
                    DISPATCH TIMELINE:
                  </span>
                  {diffDays > 0 ? (
                    <Tag color="cyan" style={{ fontSize: 13, padding: '4px 12px', borderRadius: 4, fontWeight: 700 }}>
                      🎉 {diffDays} {diffDays === 1 ? 'Day' : 'Days'} Early Dispatch (Ahead of Schedule)
                    </Tag>
                  ) : diffDays === 0 ? (
                    <Tag color="green" style={{ fontSize: 13, padding: '4px 12px', borderRadius: 4, fontWeight: 700 }}>
                      ⏱️ On-Time Dispatch (Matches Expected Delivery Date)
                    </Tag>
                  ) : (
                    <Tag color="volcano" style={{ fontSize: 13, padding: '4px 12px', borderRadius: 4, fontWeight: 700 }}>
                      ⚠️ Delayed Dispatch by {Math.abs(diffDays)} {Math.abs(diffDays) === 1 ? 'Day' : 'Days'}
                    </Tag>
                  )}
                  <span style={{ fontSize: 12, color: 'var(--inv-text-muted, #94a3b8)', marginLeft: 'auto' }}>
                    Delivery: {dayjs(dDate).format('DD/MM/YYYY')} vs Expected: {dayjs(eDate).format('DD/MM/YYYY')}
                  </span>
                </div>
              );
            }}
          </Form.Item>

          <Row gutter={16}>
            <Col xs={24} sm={8}>
              <Form.Item
                name="gatePassNumber"
                label="Gate Pass # (Book Serial)"
                tooltip="Auto-filled with the next sequential Gate Pass Book serial number. You may edit or enter any custom book serial anytime."
              >
                <Input
                  prefix={<SafetyCertificateOutlined style={{ color: token.colorPrimary }} />}
                  placeholder="e.g. GP-1046 or 1046"
                  style={{ fontFamily: 'monospace', fontWeight: 700 }}
                />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="carrier" label="Carrier / Transport">
                <Input placeholder="e.g. TCS / Cargo / Pakistan Railway / PWI Fleet" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="trackingNumber" label="Tracking Number / Bilty #">
                <Input placeholder="e.g. TRK-892147 / BL-4412" />
              </Form.Item>
            </Col>
          </Row>

          <ERPLineItems
            companyId={companyId}
            value={lineItems}
            onChange={handleLineItemsChange}
            showWarehouse={false}
            label="Delivery Items"
            currency="PKR"
            context="delivery"
            customerId={form.getFieldValue('customerId')}
            orderId={form.getFieldValue('salesOrderId')}
            warehouseId={form.getFieldValue('warehouseId')}
            renderLineExtra={(line) => {
              const scope = packingStyleScopeOf(line);
              const styles = scope ? readyStyles[scope] : undefined;
              const chosen = chosenPackingStyleOf(line);
              const styleIssue = packingStyleIssues.some((i) => i.lineIds.includes(line.id));
              const batch = lineBatchKey(line as BatchLine) ? batchTagText((line as BatchLine).packedBatchTag) : '';
              const stylePicker =
                batch ? (
                  <span style={{ fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorPrimaryText }}>{batch}</span>
                ) : canPickBatches && batchScopes.has(lineBatchScope(line as BatchLine)) ? (
                  <span style={{ fontSize: token.fontSizeSM, color: token.colorErrorText }}>Select the packed batch to load</span>
                ) : styles === null ? (
                  <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>Loading packing styles…</span>
                ) : styles && styles.length > 0 ? (
                  <Select
                    size="small"
                    value={chosen || undefined}
                    placeholder="Packing Style"
                    status={styleIssue ? 'error' : undefined}
                    allowClear={styles.length > 1}
                    onChange={(v) => setLinePackingStyle(line.id, v)}
                    style={{ minWidth: 260 }}
                    popupMatchSelectWidth={false}
                    options={styles.map((st) => ({
                      value: st.packingStyle,
                      label: `${st.packingStyle} · ${formatQtyClean(st.readyCartons)} CTN ready (${formatQtyClean(st.readyQty)} ${st.uom})`,
                    }))}
                  />
                ) : null;
              const pos = linePackingPosition(draftPackingAvailability, line);
              if (!pos || !pos.gated) return stylePicker;
              const short = draftPackingShortfalls.some((s) => s.lineIds.includes(line.id));
              const requested = lineRequestedGrs(line);
              return (
                <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: token.marginXS }}>
                {stylePicker}
                <Tooltip
                  title={`Packed ${formatQtyClean(pos.packedGrs)} GRS for this SOC in Daily Packing Entry, already dispatched ${formatQtyClean(pos.dispatchedGrs)} GRS${requested !== null ? `, this delivery ${formatQtyClean(requested)} GRS` : ''}.`}
                >
                  <Tag
                    color={short ? 'red' : 'green'}
                    style={{ fontSize: 10.5, fontWeight: 800, margin: 0, padding: '1px 6px', borderRadius: 4 }}
                  >
                    Packed Available for this SOC: {formatQtyClean(pos.availableGrs)} GRS
                    {short ? ' (exceeded)' : ''}
                  </Tag>
                </Tooltip>
                </span>
              );
            }}
          />
          {canPickBatches && (
            <SocPackedBatchPicker
              lines={lineItems as BatchLine[]}
              onChange={setLineItems}
              state={packedBatches}
            />
          )}
          {batchIssues.length > 0 && (
            <Alert
              type="error"
              showIcon
              style={{ margin: `${token.marginXS}px 0 ${token.marginSM}px` }}
              message="Packed batches need attention before this delivery can be saved."
              description={
                <ul style={{ margin: 0, paddingLeft: token.paddingMD }}>
                  {batchIssues.map((i) => (
                    <li key={i.message}>{i.message}</li>
                  ))}
                </ul>
              }
            />
          )}
          {packingStyleIssues.length > 0 && (
            <Alert
              type="error"
              showIcon
              style={{ margin: `${token.marginXS}px 0 ${token.marginSM}px` }}
              message="Packing Style needs attention before this delivery can be saved."
              description={
                <ul style={{ margin: 0, paddingLeft: token.paddingMD }}>
                  {packingStyleIssues.map((i) => (
                    <li key={i.message}>{i.message}</li>
                  ))}
                </ul>
              }
            />
          )}
          {draftPackingShortfalls.length > 0 && (
            <Alert
              type={isSuperAdmin ? 'warning' : 'error'}
              showIcon
              style={{ margin: '8px 0 12px' }}
              message={
                isSuperAdmin
                  ? 'Packed stock is not enough for this delivery. Saving requires a Super Administrator emergency override reason.'
                  : 'Packed stock is not enough for this delivery. Reduce the quantity or pack the cartons in Daily Packing Entry first.'
              }
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {draftPackingShortfalls.map((s) => (
                    <li key={`${s.socNo}_${s.itemCode}`}>{s.message}</li>
                  ))}
                </ul>
              }
            />
          )}
          {(() => {
            const rows = lineItems
              .map((l) => ({ line: l, styles: lookupLinePackingStyles(draftPackingStyles, { ...l, socNumber: l.salesOrderNumber }) }))
              // SOC items listed with their batches above need no second list.
              .filter((r) => r.styles.length > 0 && !lineBatchKey(r.line as BatchLine)
                && !(packedBatches.batches ?? []).some((b) => batchScopeOf(b.socNo, b.itemId) === lineBatchScope(r.line as BatchLine)));
            if (rows.length === 0) return null;
            return (
              <div
                style={{
                  margin: '8px 0 16px',
                  padding: '10px 12px',
                  border: '1px solid #fed7aa',
                  borderLeft: '4px solid #ea580c',
                  borderRadius: 8,
                  background: 'rgba(255, 237, 213, 0.35)',
                }}
              >
                <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6, color: '#c2410c' }}>
                  Packing Style to Load (from Daily Packing Entry)
                </div>
                {rows.map(({ line, styles }) => (
                  <div key={line.id} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontWeight: 700, fontSize: 12 }}>
                      {line.itemCode || line.itemName}
                      {line.salesOrderNumber ? ` · ${line.salesOrderNumber}` : ''}:
                    </span>
                    {styles.map((st) => (
                      <Tooltip key={st.style} title={st.batchNos.length ? `Batches: ${st.batchNos.join(', ')}` : undefined}>
                        <Tag color="orange" style={{ margin: 0, fontSize: 11, fontWeight: 600 }}>
                          {formatPackingStyle(st)}
                        </Tag>
                      </Tooltip>
                    ))}
                  </div>
                ))}
                <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>
                  Quantities are the total packed against the SOC, including cartons already dispatched.
                </div>
              </div>
            );
          })()}
          <Form.Item name="notes" label="Dispatch & Delivery Notes">
            <Input.TextArea rows={3} placeholder="Add any special handling or delivery instructions..." />
          </Form.Item>
        </Form>
      </DraggableResizableModal>

      {/* ── PROMINENT CONFIRMATION & WARNING MODAL ── */}
      <Modal
        open={warningModalVisible}
        onCancel={() => setWarningModalVisible(false)}
        zIndex={2600}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#ef4444' }}>
            <WarningFilled style={{ fontSize: 24, color: '#ef4444' }} />
            <span style={{ fontSize: 17, fontWeight: 800 }}>⚠️ DISPATCH QUANTITY EXCEEDS ORDER CONFIRMATION (SOC)</span>
          </div>
        }
        width={740}
        centered
        footer={[
          <Button
            key="cancel"
            size="large"
            onClick={() => setWarningModalVisible(false)}
            style={{ fontWeight: 600, height: 42, padding: '0 20px' }}
          >
            Cancel & Adjust Quantities
          </Button>,
          <Button
            key="confirm"
            type="primary"
            danger
            size="large"
            loading={isSubmitting}
            disabled={isSubmitting}
            onClick={() => {
              setWarningModalVisible(false);
              setPreSaveConfirmVisible(true);
            }}
            style={{ fontWeight: 700, height: 42, padding: '0 20px', backgroundColor: '#dc2626', borderColor: '#dc2626' }}
          >
            Proceed to Delivery Verification
          </Button>,
        ]}
      >
        <div style={{ padding: '12px 0' }}>
          <div
            style={{
              padding: '12px 16px',
              borderRadius: 8,
              background: 'rgba(239, 68, 68, 0.12)',
              border: '1.5px solid #ef4444',
              marginBottom: 16,
            }}
          >
            <div style={{ fontSize: 14, fontWeight: 700, color: '#ef4444', marginBottom: 4 }}>
              ⚠️ Dispatch quantity exceeds the approved order balance! (Order Excess Detected)
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--inv-text-primary, #cbd5e1)', lineHeight: 1.5 }}>
              The following items have quantities exceeding their approved Sales Order (SOC) balance. If you proceed with this dispatch, the order will be over-dispatched.
            </div>
          </div>

          <Table
            size="small"
            dataSource={pendingExcessWarnings}
            rowKey={(r) => `${r.itemCode}-${r.orderNumber || ''}`}
            pagination={false}
            columns={[
              {
                title: 'Item',
                key: 'item',
                render: (_, r) => (
                  <div>
                    <div style={{ fontWeight: 700 }}>{r.itemName}</div>
                    <div style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'monospace' }}>{r.itemCode}</div>
                  </div>
                ),
              },
              {
                title: 'Linked SOC #',
                dataIndex: 'orderNumber',
                key: 'orderNumber',
                render: (val) => <Tag color="geekblue" style={{ fontWeight: 700 }}>{val || 'Direct'}</Tag>,
              },
              {
                title: 'Max Order Bal',
                key: 'orderBalance',
                align: 'right',
                render: (_, r) => (
                  <span style={{ fontWeight: 600, color: '#38bdf8' }}>
                    {r.orderBalance.toLocaleString()} {r.uom}
                  </span>
                ),
              },
              {
                title: 'Entered Qty',
                key: 'enteredQty',
                align: 'right',
                render: (_, r) => (
                  <span style={{ fontWeight: 700, color: '#f87171' }}>
                    {r.enteredQty.toLocaleString()} {r.uom}
                  </span>
                ),
              },
              {
                title: 'Excess Quantity',
                key: 'excessQty',
                align: 'right',
                render: (_, r) => (
                  <Tag color="error" style={{ fontSize: 12, fontWeight: 800, padding: '2px 8px' }}>
                    +{r.excessQty.toLocaleString()} {r.uom}
                  </Tag>
                ),
              },
            ]}
          />

          <div style={{ marginTop: 14, fontSize: 12.5, color: 'var(--inv-text-muted, #94a3b8)', textAlign: 'center' }}>
            Do you really want to confirm the delivery and gate pass with this excess quantity?
          </div>
        </div>
      </Modal>

      {/* ── MANDATORY PRE-SAVE DELIVERY VERIFICATION MODAL ── */}
      <Modal
        open={preSaveConfirmVisible}
        onCancel={() => setPreSaveConfirmVisible(false)}
        width={820}
        centered
        zIndex={2600}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 10,
                background: 'linear-gradient(135deg, #ea580c 0%, #f97316 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#ffffff',
                fontSize: 20,
                boxShadow: '0 4px 12px rgba(234, 88, 12, 0.35)',
                flexShrink: 0,
              }}
            >
              <SafetyCertificateOutlined />
            </div>
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 800, color: '#ea580c', textTransform: 'uppercase', letterSpacing: '0.8px' }}>
                Pre-Save Delivery Verification
              </div>
              <div style={{ fontSize: 17, fontWeight: 800, color: token.colorText }}>
                {editingItem
                  ? `Confirm & Update Sales Delivery (${editingItem.deliveryNumber})`
                  : 'Confirm & Save Sales Delivery / Gate Pass'}
              </div>
            </div>
          </div>
        }
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingTop: 4 }}>
            <Button
              size="large"
              onClick={() => setPreSaveConfirmVisible(false)}
              disabled={isSubmitting}
              style={{ fontWeight: 700, borderRadius: 8, height: 42, padding: '0 20px' }}
            >
              Back to Edit
            </Button>
            <Button
              type="primary"
              size="large"
              icon={<CheckCircleOutlined />}
              loading={isSubmitting}
              disabled={isSubmitting}
              onClick={() => void executeSave()}
              style={{
                fontWeight: 800,
                borderRadius: 8,
                height: 44,
                padding: '0 26px',
                background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
                borderColor: '#059669',
                boxShadow: '0 4px 14px rgba(5, 150, 105, 0.35)',
              }}
            >
              {editingItem ? 'Confirm & Update Delivery' : 'Confirm & Save Delivery'}
            </Button>
          </div>
        }
      >
        {(() => {
          const vals = pendingFormValues || form.getFieldsValue();
          const selCustomer = customers.find((c) => c.id === vals?.customerId);
          const custName =
            selCustomer?.companyName ||
            selCustomer?.name ||
            editingItem?.companyName ||
            (editingItem as any)?.customerName ||
            'Selected Customer';
          const custCode = selCustomer?.customerCode || (editingItem as any)?.customer?.customerCode;

          const selDivision = divisions.find(
            (d) => d.id === (vals?.divisionId || modalDivisionId || selCustomer?.divisionId),
          );
          const selWarehouse = warehouses.find((w) => w.id === vals?.warehouseId);

          const rawSoIds: string[] = Array.isArray(vals?.salesOrderIds)
            ? vals.salesOrderIds
            : vals?.salesOrderId
              ? [vals.salesOrderId]
              : [];
          const matchedOrders = rawSoIds
            .map(
              (id) =>
                customerSalesOrders.find((o) => o.id === id) ||
                allSalesOrders.find((o) => o.id === id),
            )
            .filter(Boolean);
          const socNumbers = Array.from(
            new Set([
              ...matchedOrders.map((o: any) => o.orderNumber).filter(Boolean),
              ...lineItems.map((l) => l.salesOrderNumber).filter(Boolean),
              ...(selectedSoInfo?.orderNumber ? [selectedSoInfo.orderNumber] : []),
            ]),
          );
          const resolvedCustomerPo =
            vals?.customerPo ||
            matchedOrders.find((o: any) => o?.customerPo)?.customerPo ||
            selectedSoInfo?.customerPo ||
            null;

          const validLines = lineItems.filter((l) => l.itemId && String(l.itemId).trim() !== '');
          const verificationSummary = summarizeLinesTaxVerification(validLines, 18);
          const gatePassDisplay =
            (vals?.gatePassNumber && String(vals.gatePassNumber).trim()) ||
            editingItem?.gatePassNumber ||
            nextGatePassSuggestion ||
            'Auto-Assigned';
          const deliveryDateDisplay = vals?.deliveryDate
            ? dayjs(vals.deliveryDate).format('DD-MMM-YYYY')
            : dayjs().format('DD-MMM-YYYY');

          return (
            <div style={{ padding: '6px 0', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <PreConfirmVerificationCard
                summary={verificationSummary}
                currency="Rs"
                showSocColumn={true}
                onApplyStandardTax={() => {
                  const updatedLines = lineItems.map((l) => {
                    const q = Number(l.quantity || 0);
                    const r = Number(l.rate || 0);
                    const d = Number(l.discountPercent || 0);
                    const afterDisc = q * r * (1 - d / 100);
                    return {
                      ...l,
                      taxPercent: 18,
                      lineTotal: Math.round(afterDisc * 1.18 * 100) / 100,
                    };
                  });
                  setLineItems(updatedLines);
                  if (pendingSavePayload && Array.isArray(pendingSavePayload.lines)) {
                    setPendingSavePayload({
                      ...pendingSavePayload,
                      lines: pendingSavePayload.lines.map((pl: any) => {
                        const qty = Number(pl.quantity || 0);
                        const rate = Number(pl.unitPrice || 0);
                        const lineSub = Math.round(qty * rate * 100) / 100;
                        const lineTax = Math.round(lineSub * 0.18 * 100) / 100;
                        return {
                          ...pl,
                          taxAmount: lineTax,
                          lineTotal: Math.round((lineSub + lineTax) * 100) / 100,
                        };
                      }),
                    });
                  }
                  message.success('Standard 18% Tax applied to all delivery lines');
                }}
                headerItems={[
                  {
                    label: 'Customer',
                    value: (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>
                        <span style={{ fontWeight: 800, color: token.colorText, lineHeight: 1.3 }}>
                          {custName}
                        </span>
                        {custCode && (
                          <span
                            style={{
                              fontSize: 10.5,
                              fontWeight: 800,
                              fontFamily: 'monospace',
                              padding: '1px 6px',
                              borderRadius: 4,
                              backgroundColor: token.colorFillAlter,
                              border: `1px solid ${token.colorBorder}`,
                              color: token.colorPrimary,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {custCode}
                          </span>
                        )}
                      </div>
                    ),
                  },
                  {
                    label: 'Division & Warehouse',
                    value: selDivision ? `${selDivision.divisionCode} — ${selDivision.name}` : 'General Division',
                    subtext: selWarehouse
                      ? `WH: ${selWarehouse.warehouseCode} — ${selWarehouse.name}`
                      : undefined,
                  },
                  {
                    label: 'Sales Order(s) (SOC #)',
                    value: socNumbers.length > 0 ? socNumbers.join(', ') : 'Direct Dispatch',
                    subtext: `Customer PO #: ${resolvedCustomerPo || 'Not Provided'}`,
                  },
                  {
                    label: 'Delivery Date & Gate Pass #',
                    value: deliveryDateDisplay,
                    subtext: (
                      <span
                        style={{
                          display: 'inline-block',
                          marginTop: 2,
                          fontSize: 11,
                          fontWeight: 800,
                          fontFamily: 'monospace',
                          padding: '1px 7px',
                          borderRadius: 4,
                          backgroundColor: 'rgba(16, 185, 129, 0.14)',
                          border: '1px solid rgba(16, 185, 129, 0.35)',
                          color: '#059669',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Gate Pass: {gatePassDisplay}
                      </span>
                    ),
                  },
                ]}
              />

              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 10,
                  backgroundColor: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  fontSize: 13,
                  fontWeight: 600,
                  color: token.colorTextSecondary,
                  textAlign: 'center',
                }}
              >
                Please verify that the <strong style={{ color: token.colorText }}>Customer</strong>,{' '}
                <strong style={{ color: token.colorText }}>SOC #</strong>,{' '}
                <strong style={{ color: token.colorText }}>Gate Pass #</strong>,{' '}
                <strong style={{ color: token.colorText }}>Quantities</strong>,{' '}
                <strong style={{ color: token.colorText }}>Rates</strong>, and{' '}
                <strong style={{ color: token.colorText }}>Tax</strong> above are accurate before saving.
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Detail Modal - Reference 2-Column Split Design */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CarOutlined style={{ color: '#2563eb' }} />
            <span style={{ fontWeight: 800 }}>Delivery Note Details: {detailItem?.deliveryNumber}</span>
            {detailItem?.status && (
              <Tag style={{ ...statusBadgeStyle(detailItem.status), fontWeight: token.fontWeightStrong, marginInlineStart: token.marginXXS }}>
                {detailItem.status}
              </Tag>
            )}
            {detailItem?.divisionName && (
              <Tag color="geekblue" style={{ fontWeight: 700 }}>
                {detailItem.divisionName}
              </Tag>
            )}
          </div>
        }
        open={detailVisible}
        onCancel={() => setDetailVisible(false)}
        footer={[
          canPrint && (
            <Button key="print" icon={<PrinterOutlined />} onClick={() => detailItem && requestActionConfirmation(detailItem, 'print_challan')}>
              Print Delivery Challan
            </Button>
          ),
          canPrint && (
            <Button
              key="gatepass"
              style={{ backgroundColor: '#b45309', borderColor: '#b45309', color: '#fff' }}
              icon={<SafetyCertificateOutlined />}
              onClick={() => detailItem && requestActionConfirmation(detailItem, 'gate_pass')}
            >
              Print Outward Gate Pass
            </Button>
          ),
          ...(detailItem ? renderNextStepActions(detailItem, 'middle') : []),
          detailItem && canCreateInvoice && !isDeliveryInvoiced(detailItem) && DISPATCHED_DN_STATUSES.has(deliveryStatus(detailItem.status)) && (
            <Button
              key="invoice"
              type="primary"
              icon={<FileTextOutlined />}
              onClick={() => requestActionConfirmation(detailItem, 'invoice')}
            >
              Create Invoice
            </Button>
          ),
          detailItem && canViewInvoice && isDeliveryInvoiced(detailItem) && (
            <Button
              key="view-invoice"
              icon={<FileTextOutlined />}
              onClick={() => {
                setDetailVisible(false);
                openLinkedInvoice(detailItem);
              }}
            >
              View Invoice
            </Button>
          ),
          <Button key="close" onClick={() => setDetailVisible(false)}>
            Close
          </Button>,
        ]}
        width={1120}
      >
        {detailItem && (() => {
          const allDetailSocs: string[] = (detailItem as any).salesOrderNumbers && (detailItem as any).salesOrderNumbers.length > 0
            ? (detailItem as any).salesOrderNumbers
            : [detailItem.salesOrderNumber || detailItem.salesOrder?.orderNumber].filter(Boolean);
          const salesOrderDisplay = allDetailSocs.length > 0 ? allDetailSocs.join(', ') : (detailItem.salesOrderId ? `SO-${detailItem.salesOrderId.slice(0, 8).toUpperCase()}` : 'Direct Delivery');
          const effectiveDivision = detailItem.divisionName || detailItem.salesOrder?.division?.name || 'Control Cable Division';

          return (
            <div className="doc-split-layout">
              {/* LEFT SIDEBAR (~320px) */}
              <div className="doc-split-sidebar">
                {/* Brand & Division */}
                <div className="doc-sidebar-brand">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <ApartmentOutlined style={{ color: '#2563eb', fontSize: 16 }} />
                    <div className="doc-sidebar-company-title">{getCompanyName()}</div>
                  </div>
                  <Tag color="geekblue" style={{ fontWeight: 700, marginTop: 4, width: 'fit-content', padding: '2px 8px' }}>
                    {effectiveDivision}
                  </Tag>
                </div>

                {/* Total Box */}
                <div className="doc-sidebar-total-card">
                  <div className="doc-sidebar-total-label">TOTAL DISPATCH VALUE</div>
                  <div className="doc-sidebar-total-val">Rs {formatDecimal(detailItem.totalAmount || 0)}</div>
                  <div className="doc-sidebar-total-sub">
                    Status: <span style={{ fontWeight: 700, color: statusBadgeStyle(detailItem.status).color }}>{detailItem.status}</span>
                  </div>
                </div>

                {/* Quick Actions in Left Sidebar */}
                <div className="doc-sidebar-actions">
                  {canPrint && (
                    <Button
                      type="primary"
                      icon={<PrinterOutlined />}
                      block
                      onClick={() => requestActionConfirmation(detailItem, 'print_challan')}
                    >
                      Print Delivery Challan
                    </Button>
                  )}
                  {canPrint && (
                    <Button
                      icon={<SafetyCertificateOutlined />}
                      block
                      style={{ backgroundColor: '#b45309', borderColor: '#b45309', color: '#fff' }}
                      onClick={() => requestActionConfirmation(detailItem, 'gate_pass')}
                    >
                      Print Outward Gate Pass
                    </Button>
                  )}
                  {DISPATCHED_DN_STATUSES.has((detailItem.status || '').toUpperCase()) && (
                    (detailItem.isInvoiced || detailItem.invoicedInvoiceNo || detailItem.invoicedInvoice?.invoiceNo) ? (
                      <Button
                        icon={<CheckCircleOutlined />}
                        block
                        disabled
                        style={{
                          fontWeight: 700,
                          color: token.colorSuccess,
                          backgroundColor: token.colorSuccessBg,
                          borderColor: token.colorSuccessBorder,
                        }}
                      >
                        Invoiced: {detailItem.invoicedInvoiceNo || detailItem.invoicedInvoice?.invoiceNo}
                      </Button>
                    ) : canCreateInvoice ? (
                      <Button
                        type="primary"
                        icon={<FileTextOutlined />}
                        block
                        style={{ backgroundColor: '#ea580c', borderColor: '#ea580c' }}
                        onClick={() => requestActionConfirmation(detailItem, 'invoice')}
                      >
                        Generate Sales Invoice
                      </Button>
                    ) : null
                  )}
                </div>

                {/* From Section */}
                <div className="doc-sidebar-section">
                  <div className="doc-sidebar-section-title">
                    <ShopOutlined style={{ color: '#2563eb' }} /> FROM (DISPATCH ORIGIN)
                  </div>
                  <div style={{ fontWeight: 700, color: 'var(--inv-text-primary)' }}>
                    {effectiveDivision}
                  </div>
                  <div style={{ color: 'var(--inv-text-muted)' }}>
                    {warehouses.find(w => w.id === detailItem.warehouseId)?.name || 'Main Factory Dispatch / Store'}
                  </div>
                </div>

                {/* Bill To Section */}
                <div className="doc-sidebar-section">
                  <div className="doc-sidebar-section-title">
                    <UserOutlined style={{ color: '#16a34a' }} /> BILL TO / CUSTOMER
                  </div>
                  <div style={{ fontWeight: 700, color: 'var(--inv-text-primary)' }}>
                    {getCustomerDisplayName(detailItem)}
                  </div>
                  <div style={{ color: 'var(--inv-text-muted)' }}>
                    {detailItem.shipToAddress || 'Factory Gate Dispatch'}
                  </div>
                </div>

                {/* Document Metadata Section */}
                <div className="doc-sidebar-section">
                  <div className="doc-sidebar-section-title">
                    <FileTextOutlined style={{ color: '#f59e0b' }} /> DOCUMENT
                  </div>
                  <div className="doc-sidebar-kv">
                    <span className="doc-sidebar-k"># Number:</span>
                    <span className="doc-sidebar-v">{detailItem.deliveryNumber}</span>
                  </div>
                  <div className="doc-sidebar-kv">
                    <span className="doc-sidebar-k">Gate Pass #:</span>
                    <span className="doc-sidebar-v" style={{ fontFamily: 'monospace', fontWeight: 800, color: '#38bdf8' }}>
                      {detailItem.gatePassNumber || '-'}
                    </span>
                  </div>
                  <div className="doc-sidebar-kv" style={{ alignItems: 'flex-start' }}>
                    <span className="doc-sidebar-k">Sales Order #:</span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      {allDetailSocs.length > 0 ? (
                        allDetailSocs.map((soc: string, idx: number) => (
                          <span key={idx} className="doc-sidebar-v" style={{ color: idx === 0 ? '#38bdf8' : '#c084fc', fontWeight: 700 }}>
                            {soc}
                          </span>
                        ))
                      ) : (
                        <span className="doc-sidebar-v" style={{ color: '#38bdf8' }}>{salesOrderDisplay}</span>
                      )}
                    </div>
                  </div>
                  <div className="doc-sidebar-kv">
                    <span className="doc-sidebar-k">Customer PO #:</span>
                    <span className="doc-sidebar-v" style={{ color: '#fbbf24', fontWeight: 700 }}>
                      {detailItem.customerPo || (detailItem as any).salesOrder?.customerPo || '-'}
                    </span>
                  </div>
                  <div className="doc-sidebar-kv">
                    <span className="doc-sidebar-k">Delivery Date:</span>
                    <span className="doc-sidebar-v">{detailItem.deliveryDate ? dayjs(detailItem.deliveryDate).format('MMM DD, YYYY') : '-'}</span>
                  </div>
                  <div className="doc-sidebar-kv">
                    <span className="doc-sidebar-k">Expected Date:</span>
                    <span className="doc-sidebar-v">{detailItem.expectedDate ? dayjs(detailItem.expectedDate).format('MMM DD, YYYY') : '-'}</span>
                  </div>
                  <div className="doc-sidebar-kv">
                    <span className="doc-sidebar-k">Carrier / Fleet:</span>
                    <span className="doc-sidebar-v">{detailItem.carrier || 'Standard Fleet'}</span>
                  </div>
                  <div className="doc-sidebar-kv">
                    <span className="doc-sidebar-k">Tracking #:</span>
                    <span className="doc-sidebar-v">{detailItem.trackingNumber || '-'}</span>
                  </div>
                </div>
              </div>

              {/* RIGHT MAIN PANEL */}
              <div className="doc-split-main">
                {/* Traceability Flow */}
                <div className="doc-traceability-banner" style={{ margin: 0 }}>
                  <div className="doc-traceability-title">
                    <BranchesOutlined style={{ color: '#2563eb' }} />
                    <span>Document Traceability</span>
                  </div>
                  <Row gutter={12}>
                    <Col span={8}>
                      <div className="doc-traceability-step">
                        <div className="doc-step-label">ORIGINATING SALES ORDER</div>
                        <div className="doc-step-val" style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          {allDetailSocs.length > 0 ? (
                            allDetailSocs.map((soc: string, idx: number) => (
                              <div key={idx} style={{ color: idx === 0 ? '#38bdf8' : '#c084fc', fontWeight: 700, fontSize: 13 }}>
                                {soc}
                              </div>
                            ))
                          ) : (
                            <div style={{ color: '#38bdf8' }}>{salesOrderDisplay}</div>
                          )}
                        </div>
                      </div>
                    </Col>
                    <Col span={8}>
                      <div className="doc-traceability-step active-step">
                        <div className="doc-step-label" style={{ color: '#38bdf8' }}>DELIVERY NOTE (THIS)</div>
                        <div className="doc-step-val" style={{ color: '#60a5fa' }}>{detailItem.deliveryNumber} [{detailItem.status}]</div>
                      </div>
                    </Col>
                    <Col span={8}>
                      <div className="doc-traceability-step">
                        <div className="doc-step-label">GENERATED SALES INVOICE</div>
                        {detailItem.relatedInvoices && detailItem.relatedInvoices.length > 0 ? (
                          detailItem.relatedInvoices.map(inv => (
                            <div key={inv.id} className="doc-step-val" style={{ color: '#fb923c', fontSize: 12 }}>
                              {inv.invoiceNumber || inv.invoiceNo} [{inv.status}]
                            </div>
                          ))
                        ) : (
                          <div className="doc-step-sub" style={{ color: 'var(--inv-text-muted, #94a3b8)' }}>Pending Invoicing</div>
                        )}
                      </div>
                    </Col>
                  </Row>
                </div>

                {/* Items Table matching reference image */}
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ textTransform: 'uppercase', letterSpacing: '0.5px' }}>Dispatched Items</span>
                    <Tag color="blue">{detailItem.lines?.length || 0} ITEMS</Tag>
                  </div>
                  <Table
                    className="doc-reference-table"
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={detailItem.lines || []}
                    columns={[
                      { title: '#', key: 'idx', width: 45, align: 'center', render: (_: any, __: any, index: number) => index + 1 },
                      {
                        title: 'PRODUCT / DESCRIPTION',
                        dataIndex: 'description',
                        key: 'description',
                        render: (text: string, row: any) => {
                          const socMatch = text?.match(/\[SOC:\s*([^\]]+)\]/i);
                          const batchText = batchTagText(text);
                          const cleanText = stripBatchTag(socMatch ? text.replace(socMatch[0], '').trim() : text);
                          const lineSoc = socMatch ? socMatch[1].trim() : row.socNumber;
                          const styles = batchText ? [] : lookupLinePackingStyles(detailPackingStyles, row, detailItem);
                          return (
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <span style={{ fontWeight: 600 }}>{cleanText}</span>
                                {lineSoc && (
                                  <Tag color="purple" style={{ margin: 0, fontWeight: 700, fontSize: 11 }}>
                                    SOC: {lineSoc}
                                  </Tag>
                                )}
                              </div>
                              {batchText && (
                                <div style={{ marginTop: token.marginXXS, fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
                                  <strong style={{ color: token.colorText }}>{batchText}</strong>
                                  {row.packingStyle ? `, ${row.packingStyle}` : ''}
                                </div>
                              )}
                              {styles.length > 0 && (
                                <div style={{ marginTop: 4, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                                  <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b' }}>Packing Style:</span>
                                  {styles.map((st) => (
                                    <Tooltip key={st.style} title={st.batchNos.length ? `Batches: ${st.batchNos.join(', ')}` : undefined}>
                                      <Tag color="orange" style={{ margin: 0, fontSize: 11, fontWeight: 600 }}>
                                        {formatPackingStyle(st)}
                                      </Tag>
                                    </Tooltip>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        },
                      },
                      {
                        title: 'QTY',
                        dataIndex: 'quantity',
                        key: 'quantity',
                        width: 120,
                        align: 'right',
                        render: (v: any, row: any) => {
                          const rowUom =
                            normalizeSalesUomCode(row?.uom?.code || row?.uomCode || row?.item?.salesUom?.code || row?.item?.baseUom?.code) ||
                            resolveDeliveryUnits(detailItem, divisions).uom;
                          return `${formatQtyClean(v)} ${rowUom}`;
                        },
                      },
                      { title: 'RATE', dataIndex: 'unitPrice', key: 'unitPrice', width: 120, align: 'right', render: (v: any) => `Rs ${formatDecimal(v)}` },
                      { title: 'TAX', dataIndex: 'taxAmount', key: 'taxAmount', width: 110, align: 'right', render: (v: any) => `Rs ${formatDecimal(v || 0)}` },
                      { title: 'AMOUNT', dataIndex: 'lineTotal', key: 'lineTotal', width: 130, align: 'right', render: (v: any) => <strong>Rs ${formatDecimal(v)}</strong> },
                    ]}
                  />
                </div>

                {/* Bottom Financial Summary Box */}
                <div className="doc-summary-box">
                  <div className="doc-summary-row">
                    <span>Subtotal</span>
                    <span>Rs {formatDecimal(detailItem.subtotal)}</span>
                  </div>
                  <div className="doc-summary-row">
                    <span>Tax / GST</span>
                    <span>Rs {formatDecimal(detailItem.taxAmount)}</span>
                  </div>
                  <div className="doc-summary-row grand-total">
                    <span>Grand Total</span>
                    <span>Rs {formatDecimal(detailItem.totalAmount)}</span>
                  </div>
                </div>

                {detailItem.notes && (
                  <div style={{ padding: '10px 14px', borderRadius: 6, background: 'var(--inv-filter-card-bg)', border: '1px solid var(--inv-card-border)', fontSize: 12 }}>
                    <strong>Notes:</strong> {detailItem.notes}
                  </div>
                )}
              </div>
            </div>
          );
        })()}
      </DraggableResizableModal>

      {/* 2-Step Action Confirmation Modal */}
      <Modal
        open={confirmModal.visible}
        zIndex={2600}
        onCancel={() => {
          if (!confirmModal.loading) {
            setConfirmModal(prev => ({ ...prev, visible: false, errorMessage: null }));
          }
        }}
        footer={null}
        closable={!confirmModal.loading}
        centered
        width={
          ['ship', 'deliver', 'confirm', 'invoice'].includes(confirmModal.actionKey || '') &&
            !confirmModal.loading &&
            !confirmModal.completed
            ? 860
            : 580
        }
        maskClosable={!confirmModal.loading}
        className="delivery-action-confirm-modal"
      >
        <div style={{ padding: '8px 4px' }}>
          {confirmModal.completed ? (
            /* Completed Success State */
            <div style={{ textAlign: 'center', padding: '36px 16px' }}>
              <div
                style={{
                  width: 72,
                  height: 72,
                  borderRadius: '50%',
                  background: 'rgba(16, 185, 129, 0.15)',
                  color: '#10b981',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 38,
                  margin: '0 auto 20px',
                  border: '2px solid rgba(16, 185, 129, 0.3)',
                }}
              >
                <CheckCircleOutlined />
              </div>
              <h3 style={{ fontSize: 20, fontWeight: 700, margin: '0 0 10px', color: 'var(--inv-text-primary, #0f172a)' }}>
                Action Completed Successfully
              </h3>
              <p style={{ fontSize: 14, color: 'var(--inv-text-secondary, #475569)', margin: 0 }}>
                {confirmModal.successMessage}
              </p>
            </div>
          ) : confirmModal.loading ? (
            /* Loading Spinner State */
            <div style={{ textAlign: 'center', padding: '40px 16px' }}>
              <Spin
                indicator={
                  <LoadingOutlined
                    style={{ fontSize: 48, color: confirmModal.confirmBtnColor || '#2563eb' }}
                    spin
                  />
                }
              />
              <h3 style={{ fontSize: 18, fontWeight: 700, marginTop: 24, marginBottom: 8, color: 'var(--inv-text-primary, #0f172a)' }}>
                Processing Request
              </h3>
              <p style={{ fontSize: 14, color: 'var(--inv-text-secondary, #475569)', margin: '0 0 4px' }}>
                {confirmModal.loadingStep || 'Executing action on server... Please wait.'}
              </p>
              <span style={{ fontSize: 12, color: 'var(--inv-text-muted, #94a3b8)' }}>
                Please do not close this window or navigate away.
              </span>
            </div>
          ) : (
            /* Confirmation Inquiry State */
            <div>
              {/* Header Hero */}
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, marginBottom: 20 }}>
                <div
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 12,
                    background: confirmModal.iconBg,
                    color: confirmModal.iconColor,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 26,
                    flexShrink: 0,
                    border: `1px solid ${confirmModal.badgeColor}33`,
                  }}
                >
                  {confirmModal.icon}
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        padding: '2px 8px',
                        borderRadius: 4,
                        background: confirmModal.badgeBg,
                        color: confirmModal.badgeColor,
                        letterSpacing: 0.5,
                      }}
                    >
                      {confirmModal.actionBadge}
                    </span>
                  </div>
                  <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0, color: token.colorText }}>
                    {confirmModal.title}
                  </h2>
                </div>
              </div>

              {/* Pre-Confirmation Verification Card (Line Items, Quantities, Rates, 18% / 0% Tax Check, & Totals) */}
              {confirmModal.record && ['ship', 'deliver', 'confirm', 'invoice'].includes(confirmModal.actionKey || '') ? (
                (() => {
                  const rec = confirmModal.record!;
                  const verificationSummary = summarizeLinesTaxVerification(rec.lines, 0);
                  const statusUpper = String(rec.status || '').toUpperCase();
                  const carrierDisplay = [rec.carrier || 'Standard Transport', rec.trackingNumber]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <div style={{ marginBottom: 16 }}>
                      <PreConfirmVerificationCard
                        summary={verificationSummary}
                        currency="Rs"
                        showSocColumn={true}
                        applyingTax={applyingConfirmTax}
                        onApplyStandardTax={
                          statusUpper !== 'CANCELLED' ? handleApplyConfirmTax18 : undefined
                        }
                        headerItems={[
                          {
                            label: 'Delivery Note #',
                            value: (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span>{rec.deliveryNumber}</span>
                                <Tag style={{ ...statusBadgeStyle(rec.status), margin: 0, fontWeight: token.fontWeightStrong, fontSize: token.fontSizeSM }}>
                                  {rec.status}
                                </Tag>
                              </span>
                            ),
                          },
                          {
                            label: 'Gate Pass #',
                            value: rec.gatePassNumber || 'Not Assigned',
                          },
                          ...(rec.salesOrderNumber || rec.salesOrder?.orderNumber
                            ? [
                              {
                                label: 'Originating SOC #',
                                value: rec.salesOrderNumber || rec.salesOrder?.orderNumber || '-',
                              },
                            ]
                            : []),
                          ...(rec.divisionName || rec.salesOrder?.division?.name
                            ? [
                              {
                                label: 'Division',
                                value: rec.divisionName || rec.salesOrder?.division?.name || '-',
                              },
                            ]
                            : []),
                          {
                            label: 'Customer Name',
                            value: getCustomerDisplayName(rec) || rec.companyName || 'N/A',
                          },
                          {
                            label: 'Delivery Date',
                            value: rec.deliveryDate ? dayjs(rec.deliveryDate).format('DD-MMM-YYYY') : '-',
                          },
                          {
                            label: 'Carrier / Vehicle',
                            value: carrierDisplay,
                          },
                        ]}
                      />

                      <div
                        style={{
                          marginTop: 12,
                          padding: '9px 12px',
                          borderRadius: 8,
                          backgroundColor: token.colorFillAlter,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          fontSize: 12.5,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {confirmModal.description}
                      </div>
                    </div>
                  );
                })()
              ) : (
                <>
                  {/* Delivery Details Card */}
                  {confirmModal.record && (
                    <div
                      style={{
                        backgroundColor: token.colorFillAlter,
                        border: `1px solid ${token.colorBorderSecondary}`,
                        borderRadius: 10,
                        padding: '14px 16px',
                        marginBottom: 18,
                      }}
                    >
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 16px', fontSize: 13 }}>
                        <div>
                          <span style={{ color: token.colorTextTertiary, display: 'block', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
                            Delivery Note #
                          </span>
                          <strong style={{ color: token.colorText, fontSize: 14 }}>
                            {confirmModal.record.deliveryNumber}
                          </strong>
                        </div>
                        <div>
                          <span style={{ color: token.colorTextTertiary, display: 'block', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
                            Current Status
                          </span>
                          <Tag style={statusBadgeStyle(confirmModal.record.status)}>
                            {confirmModal.record.status}
                          </Tag>
                        </div>
                        <div>
                          <span style={{ color: token.colorTextTertiary, display: 'block', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
                            Customer
                          </span>
                          <span style={{ color: token.colorText, fontWeight: 600 }}>
                            {getCustomerDisplayName(confirmModal.record) || confirmModal.record.companyName || 'N/A'}
                          </span>
                        </div>
                        <div>
                          <span style={{ color: token.colorTextTertiary, display: 'block', fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
                            Carrier / Transport
                          </span>
                          <span style={{ color: token.colorTextSecondary }}>
                            {confirmModal.record.carrier || 'Standard Transport'} {confirmModal.record.trackingNumber ? `(${confirmModal.record.trackingNumber})` : ''}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Action Prompt & Impact Notice */}
                  <div
                    style={{
                      background: confirmModal.isDanger ? 'rgba(239, 68, 68, 0.08)' : 'rgba(59, 130, 246, 0.08)',
                      border: `1px solid ${confirmModal.isDanger ? 'rgba(239, 68, 68, 0.25)' : 'rgba(59, 130, 246, 0.25)'}`,
                      borderRadius: 10,
                      padding: '14px 16px',
                      marginBottom: 18,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                      <WarningFilled
                        style={{
                          color: confirmModal.isDanger ? '#ef4444' : '#3b82f6',
                          fontSize: 18,
                          marginTop: 2,
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 700, fontSize: 14, color: token.colorText, marginBottom: 4 }}>
                          {confirmModal.question}
                        </div>
                        <div style={{ fontSize: 13, color: token.colorTextSecondary, lineHeight: 1.5, marginBottom: 8 }}>
                          {confirmModal.description}
                        </div>

                        {/* Impact Details List */}
                        {confirmModal.impactDetails && confirmModal.impactDetails.length > 0 && (
                          <div style={{ backgroundColor: token.colorFillAlter, borderRadius: 6, padding: '8px 12px', marginTop: 8 }}>
                            {confirmModal.impactDetails.map((detail, idx) => (
                              <div key={idx} style={{ fontSize: 12, color: token.colorTextSecondary, display: 'flex', alignItems: 'center', gap: 6, margin: '2px 0' }}>
                                <span style={{ width: 4, height: 4, borderRadius: '50%', background: confirmModal.badgeColor, display: 'inline-block' }} />
                                <span>{detail}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        <div style={{ fontSize: 12, color: token.colorTextTertiary, marginTop: 8, fontStyle: 'italic' }}>
                          If this action was triggered accidentally, click Cancel to exit without making changes.
                        </div>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Error banner if previous attempt failed */}
              {confirmModal.errorMessage && (
                <div
                  style={{
                    background: 'rgba(239, 68, 68, 0.1)',
                    border: '1px solid rgba(239, 68, 68, 0.3)',
                    borderRadius: 8,
                    padding: '10px 14px',
                    marginBottom: 16,
                    color: '#ef4444',
                    fontSize: 13,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <CloseCircleOutlined style={{ fontSize: 16 }} />
                  <span>{confirmModal.errorMessage}</span>
                </div>
              )}

              {/* Action Buttons */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 20, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: 10 }}>
                  <Button
                    size="large"
                    onClick={() => setConfirmModal(prev => ({ ...prev, visible: false, errorMessage: null }))}
                    style={{ minWidth: 100, fontWeight: 600 }}
                  >
                    Cancel
                  </Button>
                  {confirmModal.record?.status?.toUpperCase() === 'DRAFT' &&
                    ['ship', 'deliver', 'confirm'].includes(confirmModal.actionKey || '') && (
                      <Button
                        size="large"
                        icon={<EditOutlined />}
                        onClick={() => {
                          const targetRecord = confirmModal.record;
                          setConfirmModal(prev => ({ ...prev, visible: false, errorMessage: null }));
                          if (targetRecord) {
                            void handleEdit(targetRecord);
                          }
                        }}
                        style={{ fontWeight: 600 }}
                      >
                        Back to Edit
                      </Button>
                    )}
                </div>
                <Button
                  size="large"
                  type="primary"
                  danger={confirmModal.isDanger}
                  style={{
                    backgroundColor: confirmModal.isDanger ? undefined : confirmModal.confirmBtnColor,
                    borderColor: confirmModal.isDanger ? undefined : confirmModal.confirmBtnColor,
                    minWidth: 180,
                    fontWeight: 700,
                  }}
                  icon={confirmModal.icon}
                  onClick={() => void executeConfirmedAction()}
                >
                  {confirmModal.confirmBtnText}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      <Modal
        title={
          adminReasonModal?.kind === 'stock'
            ? 'Insufficient Finished-Goods Stock: Administrator Override'
            : adminReasonModal?.kind === 'edit'
            ? 'Administrator Override Edit: Reason Required'
            : adminReasonModal?.kind === 'restore'
            ? 'Restore Delivery Note to Draft: Reason Required'
            : 'Forced Reversal of Dispatched Delivery Note'
        }
        open={Boolean(adminReasonModal?.open)}
        zIndex={2600}
        width={640}
        onCancel={() => setAdminReasonModal(null)}
        okText={
          adminReasonModal?.kind === 'stock'
            ? 'Override and Confirm'
            : adminReasonModal?.kind === 'edit'
            ? 'Save Changes'
            : adminReasonModal?.kind === 'restore'
            ? 'Restore to Draft'
            : 'Reverse and Cancel'
        }
        cancelText="Cancel"
        okButtonProps={{ danger: adminReasonModal?.kind === 'stock' || adminReasonModal?.kind === 'reversal' }}
        onOk={() => {
          const reason = adminReason.trim();
          if (reason.length < MIN_ADMIN_REASON_LENGTH) {
            message.error(`Enter a reason of at least ${MIN_ADMIN_REASON_LENGTH} characters`);
            return;
          }
          const ctx = adminReasonModal;
          setAdminReasonModal(null);
          if (ctx?.kind === 'stock') {
            void executeConfirmedAction({ ...(ctx.carry || {}), stockOverride: true, stockOverrideReason: reason });
          } else if (ctx?.kind === 'edit') {
            void executeSave({ ...(ctx.carry || {}), adminOverrideReason: reason });
          } else if (ctx?.kind === 'restore') {
            void executeConfirmedAction({ restoreReason: reason });
          } else {
            void executeConfirmedAction({ forceReversal: true, reversalReason: reason });
          }
        }}
      >
        {adminReasonModal && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: token.marginSM }}>
            <Alert
              type={adminReasonModal.kind === 'stock' ? 'error' : adminReasonModal.kind === 'reversal' ? 'warning' : 'info'}
              showIcon
              message={
                adminReasonModal.kind === 'stock'
                  ? adminReasonModal.message || 'Finished-goods stock is insufficient for this delivery note.'
                  : adminReasonModal.kind === 'edit'
                  ? `Delivery Note ${editingItem?.deliveryNumber || ''} is ${String(editingItem?.status || '').toUpperCase()}.`
                  : adminReasonModal.kind === 'restore'
                  ? `Delivery Note ${confirmModal.record?.deliveryNumber || ''} will be restored from CANCELLED to DRAFT.`
                  : `Delivery Note ${confirmModal.record?.deliveryNumber || ''} has already been dispatched.`
              }
            />
            <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
              {adminReasonModal.kind === 'stock'
                ? 'Confirming will post the delivery even though on-hand stock does not cover it, which can leave a negative balance. The override and your reason are recorded in the activity log as ADMIN_OVERRIDE_STOCK.'
                : adminReasonModal.kind === 'edit'
                ? 'This is an Administrator override edit of a delivery note that is no longer a draft. Your reason is recorded in the activity log with the changes.'
                : adminReasonModal.kind === 'restore'
                ? 'The delivery note returns to DRAFT so it can be edited and dispatched again. Your reason is recorded in the activity log as SALES_DELIVERY_RESTORED.'
                : 'The dispatched quantities will be returned to finished-goods stock, the linked Sales Order quantities will be re-derived and the delivery note will be cancelled. The reversal and your reason are recorded in the activity log as ADMIN_FORCED_REVERSAL.'}
            </div>
            <Input.TextArea
              rows={3}
              value={adminReason}
              onChange={(e) => setAdminReason(e.target.value)}
              placeholder={`Reason (required, at least ${MIN_ADMIN_REASON_LENGTH} characters)`}
              maxLength={500}
              showCount
            />
          </div>
        )}
      </Modal>

      <Modal
        title="SOC Dispatch Check: Emergency Override"
        open={Boolean(packingOverrideModal?.open)}
        // Above the Create Sales Delivery window (1060) and the pre-save check (2500).
        zIndex={2600}
        width={640}
        onCancel={() => setPackingOverrideModal(null)}
        okText="Override and Proceed"
        okButtonProps={{ danger: true }}
        onOk={() => {
          const reason = packingOverrideReason.trim();
          if (reason.length < MIN_PACKING_OVERRIDE_REASON) {
            message.error(`Enter an emergency override reason of at least ${MIN_PACKING_OVERRIDE_REASON} characters`);
            return;
          }
          const ctx = packingOverrideModal;
          setPackingOverrideModal(null);
          if (ctx?.mode === 'save' && ctx.payload) {
            void executeSave({ ...ctx.payload, packingOverride: true, packingOverrideReason: reason });
          } else if (ctx?.mode === 'confirm') {
            void executeConfirmedAction({ packingOverride: true, packingOverrideReason: reason });
          }
        }}
      >
        {packingOverrideModal && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Alert type="error" showIcon message={packingOverrideModal.message || 'This delivery exceeds what the SOC allows.'} />
            <div style={{ fontSize: 12.5 }}>
              This delivery takes more than the SOC allows: either more than Daily Packing Entry has packed for it, or more
              than the SOC ordered quantity still open. Only a Super Administrator can continue, and the override is recorded
              in the activity log as ADMIN_OVERRIDE_DISPATCH.
            </div>
            <Input.TextArea
              rows={3}
              value={packingOverrideReason}
              onChange={(e) => setPackingOverrideReason(e.target.value)}
              placeholder="Emergency override reason (required)"
              maxLength={500}
            />
          </div>
        )}
      </Modal>

      <Modal
        title="Credit Policy Override Authorization"
        open={Boolean(creditOverrideModal?.open)}
        // Above the Create Sales Delivery window (1060) and the pre-save check (2500);
        // with the default z-index it opened hidden behind the form.
        zIndex={2600}
        width={680}
        onCancel={() => setCreditOverrideModal(null)}
        okText="Authorize Override & Proceed"
        cancelText={isAdmin ? 'Cancel' : 'Close'}
        okButtonProps={{ danger: true, style: isAdmin ? undefined : { display: 'none' } }}
        onOk={() => {
          if (!isAdmin) return;
          if (creditOverrideReason.trim().length < 5) {
            message.error('Please enter an override reason of at least 5 characters. It is recorded in the audit trail.');
            return;
          }
          const ctx = creditOverrideModal;
          setCreditOverrideModal(null);
          if (ctx?.mode === 'save' && ctx.payload) {
            void executeSave({
              ...ctx.payload,
              creditOverride: true,
              creditOverrideReason: creditOverrideReason.trim(),
            });
          } else if (ctx?.mode === 'confirm' && ctx.recordId) {
            void executeConfirmedAction({
              creditOverride: true,
              creditOverrideReason: creditOverrideReason.trim(),
            });
          }
        }}
      >
        {creditOverrideModal && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Alert type="error" showIcon message={creditOverrideModal.message || 'Credit Policy Violation'} />
            {creditOverrideModal.policy && (
              <Descriptions size="small" bordered column={2} labelStyle={{ whiteSpace: 'nowrap' }}>
                <Descriptions.Item label="Customer">{creditOverrideModal.policy.customerName}</Descriptions.Item>
                <Descriptions.Item label="Payment Terms">
                  <span style={{ whiteSpace: 'nowrap' }}>{creditOverrideModal.policy.paymentTerms}</span>
                </Descriptions.Item>
                <Descriptions.Item label="Credit Limit">
                  <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    Rs {formatSmartCurrency(creditOverrideModal.policy.creditLimit || 0)}
                  </span>
                </Descriptions.Item>
                <Descriptions.Item label="Current Receivable">
                  <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    Rs {formatSmartCurrency(creditOverrideModal.policy.currentBalance || 0)}
                  </span>
                </Descriptions.Item>
                <Descriptions.Item label="Delivery Amount">
                  <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    Rs {formatSmartCurrency(creditOverrideModal.policy.proposedAmount || 0)}
                  </span>
                </Descriptions.Item>
                <Descriptions.Item label="Projected Balance">
                  <strong style={{ color: '#dc2626', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    Rs {formatSmartCurrency(creditOverrideModal.policy.projectedBalance || 0)}
                  </strong>
                </Descriptions.Item>
              </Descriptions>
            )}
            {creditOverrideModal.policy && (
              <div style={{ fontSize: 12, lineHeight: 1.7 }}>
                <div>Un-invoiced confirmed deliveries: <strong>Rs {formatSmartCurrency(creditOverrideModal.policy.uninvoicedDeliveriesExposure || 0)}</strong></div>
                <div>Open sales orders (undelivered): <strong>Rs {formatSmartCurrency(creditOverrideModal.policy.openOrdersExposure || 0)}</strong></div>
                <div>Overdue invoices: <strong>{creditOverrideModal.policy.overdueCount || 0}</strong> (Rs {formatSmartCurrency(creditOverrideModal.policy.overdueAmount || 0)})</div>
                {creditOverrideModal.policy.billToBill && <div>Payment terms are Bill-to-Bill: previous invoices must be settled first.</div>}
              </div>
            )}
            {!isAdmin && (
              <Alert
                type="warning"
                showIcon
                message="Administrator approval required"
                description="Only a Super Administrator or Administrator can override the customer credit policy. Please ask an Administrator to complete this action."
              />
            )}
            {isAdmin && (
              <Input.TextArea
                rows={3}
                placeholder="Reason for the Administrator override (at least 5 characters, recorded in the audit trail)"
                value={creditOverrideReason}
                onChange={(e) => setCreditOverrideReason(e.target.value)}
              />
            )}
          </div>
        )}
      </Modal>

      {/* Single Centered Delivery Save / Confirm Result Modal */}
      <Modal
        centered
        open={Boolean(saveSuccessModal?.open)}
        onCancel={() => setSaveSuccessModal(null)}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <CheckCircleOutlined style={{ color: token.colorSuccess, fontSize: 20 }} />
            <span style={{ fontWeight: 700, color: token.colorText }}>
              {saveSuccessModal?.title || 'Delivery Saved Successfully'}
            </span>
          </div>
        }
        footer={[
          <Button
            key="ok"
            type="primary"
            onClick={() => setSaveSuccessModal(null)}
            style={{ minWidth: 96, fontWeight: 600 }}
          >
            OK
          </Button>,
        ]}
        width={480}
      >
        {saveSuccessModal && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
            <div
              style={{
                padding: '10px 12px',
                borderRadius: 8,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 13,
                color: token.colorText,
              }}
            >
              <div>
                <strong>Delivery Note:</strong> {saveSuccessModal.dnNumber}
                &nbsp;&nbsp;|&nbsp;&nbsp;
                <strong>Gate Pass:</strong> {saveSuccessModal.gpNumber}
              </div>
              <div>
                <strong>Customer:</strong> {saveSuccessModal.customerDisplay}
              </div>
            </div>
            {saveSuccessModal.creditPolicyWarning && (
              <Alert
                type="warning"
                showIcon
                message="Credit Policy Notice"
                description={saveSuccessModal.creditPolicyWarning}
              />
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default SalesDeliveryManagement;
