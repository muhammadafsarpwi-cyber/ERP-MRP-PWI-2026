import { inDivision, isReceivingStore } from '../../components/procurement/sheetDivision';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import {
  Table, Button, Checkbox, Dropdown, DatePicker, App, Modal, Tooltip, Descriptions,
  Form, theme, Typography,
} from 'antd';
import {
  PlusOutlined, ReloadOutlined, FileTextOutlined, PrinterOutlined,
  EditOutlined, EyeOutlined, MailOutlined, InfoCircleOutlined,
  CalendarOutlined, WarningOutlined, CarOutlined, WalletOutlined,
  ClearOutlined, ApartmentOutlined, SafetyCertificateOutlined, GlobalOutlined, WhatsAppOutlined,
  DownloadOutlined, DownOutlined, FileExcelOutlined, FilePdfOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import apiService from '../../services/api';
import { useItemScan } from '../../components/shared/itemScan';
import { ProcurementAdminActions, useProcurementErrorDialog } from '../../components/procurement/procurementActions';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { PurchaseOrderSheetForm, PurchaseOrderSheetTitle, type PoSheetLine as PurchaseOrderLineForm } from '../../components/procurement/PurchaseOrderSheetForm';
import ProcurementSaveSuccess from '../../components/procurement/ProcurementSaveSuccess';
import PoSaveConfirmSummary, { PoSaveSummary } from '../../components/procurement/PoSaveConfirmSummary';
import { divisionPoPrefix } from '../../utils/poNumber';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import { downloadProcurementPdf } from '../../utils/procurementDocExport';
import { formatDecimal } from '../../utils/numberFormat';
import { usePermission } from '../../hooks/usePermission';
import { useAllowedDivisions } from '../../hooks/useAllowedDivisions';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import FilterToolbarLead from '../../components/shared/FilterToolbarLead';
import CardSelectDropdown from '../../components/dashboard/CardSelectDropdown';
import {
  printPurchaseOrdersReport,
  downloadPurchaseOrdersPdf,
  downloadPurchaseOrdersXlsx,
  downloadPurchaseOrdersCsv,
  resolvePoDivisionId,
  resolvePoDivisionName,
  type PurchaseOrderListExportRow,
  type PurchaseOrderListExportOptions,
} from '../../utils/purchaseOrderListExport';
import { printPurchaseOrderDocument, printGatePassDocument } from '../../utils/printTemplates';
import {
  getCompanyName,
  renderWhatsAppTemplate,
  buildWhatsAppShareUrl,
} from '../../utils/whatsappTemplateRenderer';
import { DraggableResizableModal } from '../../components/shared';
import PoImportTrackingModal, { IMPORT_STAGES } from './components/PoImportTrackingModal';
import PoFulfillmentLedger from './components/PoFulfillmentLedger';
import PoRegisterSummary from './components/PoRegisterSummary';
import {
  EMPTY_PO_FILTERS, PO_DATE_PRESETS, PO_PAYMENTS, PO_STAGES, formatMoney, formatPoDate, getPoSettlement, getPoStatusMeta, presetRange,
  type PoDatePreset, type PoFilters, type PoListSummary, type PoPayment, type PoStage,
} from './components/purchaseOrderRegister';
import PillSwitch from '../store/components/reorder/PillSwitch';
import { diagonalExpandIcon } from '../sales/salesAnalyticsUi';
import './PurchaseOrderManagement.css';
import './procurementResponsive.css';
import { getDefaultPurchaseTaxRate } from '../../utils/businessSettings';
import type { PlannerImportDraft, PlannerProcurementRouteState } from './plannerImportDraft';

interface DivisionOption {
  id: string;
  code?: string;
  name: string;
}

/** Stable reference, so the division hook does not recompute on every render. */
const NO_DIVISIONS: [] = [];

interface PurchaseOrderItem {
  id: string;
  itemCode: string;
  itemName?: string;
  name?: string;
  reorderLevel?: number;
  currentStock?: number;
  costPrice?: number;
  purchasePrice?: number;
  standardCost?: number;
  baseUomId?: string;
  baseUom?: { id: string; code: string; name: string };
  purchaseUomId?: string;
  purchaseUom?: { id: string; code: string; name: string };
  salesUomId?: string;
  salesUom?: { id: string; code: string; name: string };
  uomId?: string;
  uomCode?: string;
}

/**
 * Known item rates are PKR, so they only fill a PKR order. Changing the currency
 * removes pre-filled PKR rates (or restores them) and keeps typed ones.
 */
function repriceLines(lines: PurchaseOrderLineForm[], currency?: string): PurchaseOrderLineForm[] {
  return lines.map((line) => {
    const known = Number(line.previousRate) || 0;
    if (!known) return line;
    const current = Number(line.unitPrice) || 0;
    const unitPrice = currency === 'PKR' ? (current || known) : (current === known ? 0 : current);
    return unitPrice === current ? line : { ...line, unitPrice, lineTotal: (Number(line.quantity) || 0) * unitPrice };
  });
}

/** Import shipment milestones are only meaningful once the order is approved/placed. */
const isPoAwaitingApproval = (status?: string | null): boolean =>
  ['DRAFT', 'SUBMITTED', 'PENDING'].includes(String(status || 'DRAFT').toUpperCase());

interface PurchaseOrder {
  id: string;
  companyId?: string;
  poCode: string;
  supplierId?: string;
  supplier?: { id: string; name: string; supplierCode: string; email?: string | null };
  supplierName?: string;
  orderDate?: string;
  expectedDeliveryDate?: string;
  deliveryAddress?: string;
  paymentTerms?: string;
  currencyCode?: string;
  subtotal?: number;
  taxAmount?: number;
  taxPercent?: number;
  discountAmount?: number;
  discountPercent?: number;
  shippingCost?: number;
  totalAmount: number;
  status: string;
  /** Ordered and received quantity per unit of measure. */
  quantities?: Array<{ uomCode: string; ordered: number; received: number }>;
  purchaseOrigin?: string;
  importCargoType?: string | null;
  importStage?: string | null;
  etaDate?: string | null;
  etaRevisionCount?: number;
  requisition?: { id: string; requisitionCode: string; title?: string } | null;
  receivedAmount?: number;
  /** Money actually paid against this PO's supplier invoices (PO currency). */
  paidAmount?: number;
  exchangeRate?: number | null;
  invoicedAmount?: number;
  notes?: string;
  divisionId?: string;
  divisionName?: string;
  warehouseId?: string;
  warehouse?: { id: string; warehouseCode: string; name: string };
  items?: any[];
  createdByName?: string;
  createdBy?: string;
  createdAt?: string;
}

interface ConfirmModalState {
  open: boolean;
  title: string;
  message: string;
  onConfirm: () => void;
  confirmText?: string;
  cancelText?: string;
  isDanger?: boolean;
}

type PoSource = {
  id: string;
  status: string;
  divisionId?: string;
  division_id?: string;
  division?: { id: string };
};
type PoQuotation = PoSource & {
  quotationCode: string;
  createdAt: string;
  supplier?: { name: string };
  supplierName?: string;
  totalAmount?: number;
  rfq?: { requisitionId?: string; divisionId?: string };
};
type PoRequisition = PoSource & { requisitionCode: string; title?: string };
type PoLinks = {
  id: string;
  quotationId?: string;
  quotationCode?: string;
  quotation?: { id: string; quotationCode?: string };
  requisitionId?: string;
  requisitionCode?: string;
  requisition?: { id: string; requisitionCode?: string };
  notes?: string;
};

// The register page and its search/date filters cannot establish whether a source is unused.
async function allSourcePages<T>(resource: string, signal?: AbortSignal, status?: string): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const result = await apiService.get<{ data: T[]; total: number }>(
      '/procurement/' + resource, { page, limit: 200, status }, { signal },
    );
    if (!Array.isArray(result.data) || !Number.isFinite(result.total)) throw new Error('Invalid purchase order source list.');
    rows.push(...result.data);
    if (rows.length >= result.total) return rows;
    if (!result.data.length) throw new Error('Incomplete purchase order source list.');
  }
}

const eligibleQuote = (q: PoQuotation) => ['APPROVED', 'SELECTED'].includes(q.status);
const quoteInDivision = (q: PoQuotation, divisionId?: string) => {
  const assigned = q.divisionId || q.division_id || q.division?.id || q.rfq?.divisionId;
  return !divisionId || !assigned || assigned === divisionId;
};

async function pendingPoSources(editingId?: string, signal?: AbortSignal) {
  const [orders, quotes, requests] = await Promise.all([
    allSourcePages<PoLinks>('orders', signal),
    allSourcePages<PoQuotation>('quotations', signal),
    allSourcePages<PoRequisition>('requisitions', signal, 'APPROVED'),
  ]);
  const usedQuotes = new Set<string>();
  const usedRequests = new Set<string>();
  const key = (value?: string) => value?.trim().toUpperCase() || '';
  for (const po of orders) {
    if (po.id === editingId) continue;
    // Older orders may only carry the generated reference in their notes.
    const quoteCode = po.notes?.match(/^(?:Generated|Converted) from Quotation\s+([^\s:]+)/im)?.[1];
    const requestCode = po.notes?.match(/^Generated from (?:Approved System )?PR\s+([^\s:]+)/im)?.[1];
    for (const ref of [po.quotationId, po.quotation?.id, po.quotationCode, po.quotation?.quotationCode, quoteCode]) {
      if (ref) usedQuotes.add(key(ref));
    }
    for (const ref of [po.requisitionId, po.requisition?.id, po.requisitionCode, po.requisition?.requisitionCode, requestCode]) {
      if (ref) usedRequests.add(key(ref));
    }
  }
  const quotations = quotes.filter(q => {
    const ordered = usedQuotes.has(key(q.id)) || usedQuotes.has(key(q.quotationCode));
    if (ordered && q.rfq?.requisitionId) usedRequests.add(key(q.rfq.requisitionId));
    return !ordered && eligibleQuote(q);
  }).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const requisitions = requests.filter(r => r.status === 'APPROVED'
    && !usedRequests.has(key(r.id)) && !usedRequests.has(key(r.requisitionCode)));
  return { quotations, requisitions };
}

const PurchaseOrderManagement: React.FC = () => {
  const { message } = App.useApp();
  const { can, isAdmin } = usePermission();
  const canCreate = can('procurement.order.create');
  const canUpdate = can('procurement.order.update');
  const canApprove = can('procurement.order.approve');

  // List view state
  const [data, setData] = useState<PurchaseOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<PoListSummary | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sort, setSort] = useState<{ field: string; order: 'ascend' | 'descend' } | null>(null);
  const [stage, setStage] = useState<PoStage>('ALL');

  // Typing and picking only change the draft. The list is queried with the applied values.
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState<PoFilters>(EMPTY_PO_FILTERS);
  const [draftFilters, setDraftFilters] = useState<PoFilters>(EMPTY_PO_FILTERS);
  const [exportingList, setExportingList] = useState(false);

  // One division at a time: the user's own default, else Spoke. Fixed when only one is allowed.
  const {
    divisions: allowedDivisions, loading: divisionsLoading, defaultDivisionId, locked: divisionLocked,
  } = useAllowedDivisions(NO_DIVISIONS);
  const activeDivisionId = filters.divisionId || defaultDivisionId;
  const activeDivision = allowedDivisions.find((d) => d.id === activeDivisionId);

  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const consumedPlannerLocation = useRef<string>();
  const [plannerDraft, setPlannerDraft] = useState<PlannerImportDraft>();
  const { token } = theme.useToken();
  const routeTabId = location.pathname || '/procurement/orders';

  useEffect(() => {
    const store = useHeaderActions.getState();
    store.claimActionsSlot(routeTabId);
    return () => store.releaseActionsSlot(routeTabId);
  }, [routeTabId]);
  const [sources, setSources] = useState<Awaited<ReturnType<typeof pendingPoSources>>>();
  const { quotations: quotationsList = [], requisitions: requisitionsList = [] } = sources ?? {};
  const requestedSource = useRef<{ quotationId?: string; requisitionId?: string }>();

  // Reference data
  const [suppliers, setSuppliers] = useState<Array<{ id: string; supplierCode: string; name: string }>>([]);
  const [itemsCatalog, setItemsCatalog] = useState<PurchaseOrderItem[]>([]);
  const [divisions, setDivisions] = useState<DivisionOption[]>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string; warehouseName?: string; warehouseType?: string; status?: string; divisionId?: string | null; division_id?: string | null; division?: { id?: string } | null }>>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>('');
  const [stockMap, setStockMap] = useState<Map<string, number>>(new Map());
  const [latestRatesMap, setLatestRatesMap] = useState<Map<string, number>>(new Map());
  const [companyId, setCompanyId] = useState('');

  // Create / Edit Modal state
  const [modalVisible, setModalVisible] = useState(false);
  const [viewModalVisible, setViewModalVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<PurchaseOrder | null>(null);
  const [viewingItem, setViewingItem] = useState<PurchaseOrder | null>(null);
  const [form] = Form.useForm();
  const [lines, setLines] = useState<PurchaseOrderLineForm[]>([]);
  const [formDiscount, setFormDiscount] = useState<number>(0);
  /** An order stores one tax rate for all of its lines. */
  const [formTaxRate, setFormTaxRate] = useState<number>(getDefaultPurchaseTaxRate);
  const [importTrackPo, setImportTrackPo] = useState<any | null>(null);
  const [modalOrigin, setModalOrigin] = useState<'LOCAL' | 'IMPORT'>('LOCAL');
  const [linkedPrId, setLinkedPrId] = useState<string | undefined>(undefined);
  const referenceRequest = useRef(0);
  const [linkedQtId, setLinkedQtId] = useState<string | undefined>(undefined);
  const watchedDivisionId = Form.useWatch('divisionId', form);
  const watchedWarehouseId: string = Form.useWatch('warehouseId', form) || '';
  // The visible field decides the warehouse, so a cleared field never saves an earlier one.
  useEffect(() => {
    if (modalVisible && selectedWarehouseId !== watchedWarehouseId) setSelectedWarehouseId(watchedWarehouseId);
  }, [modalVisible, selectedWarehouseId, watchedWarehouseId]);
  const watchedCurrencyCode: string | undefined = Form.useWatch('currencyCode', form);
  const watchedExchangeRate = Number(Form.useWatch('exchangeRate', form)) || 0;
  // Undefined until a currency is chosen for an import order.
  const orderCurrency = modalOrigin === 'IMPORT' ? watchedCurrencyCode : 'PKR';
  /** Last purchase rate, else item cost, in PKR. Undefined when neither is known. */
  const knownPkrRate = (itemId?: string): number | undefined => {
    const item = itemsCatalog.find((it) => it.id === itemId);
    return (itemId && latestRatesMap.get(itemId)) || Number(item?.costPrice) || undefined;
  };
  /** PKR rates must not be filled into a foreign-currency order. */
  const prefillRate = (itemId?: string): number => (orderCurrency === 'PKR' ? knownPkrRate(itemId) ?? 0 : 0);
  const foreignRateHint = (line: PurchaseOrderLineForm) => {
    if (orderCurrency === 'PKR' || !line.itemId) return null;
    const rate = Number(line.unitPrice) || 0;
    const pkrRate = knownPkrRate(line.itemId) ?? 0;
    const looksLikePkr = pkrRate > 0 && Math.abs(rate - pkrRate) <= pkrRate * 0.01;
    let hint = '';
    if (!orderCurrency) hint = 'Select the currency first';
    else if (!rate) hint = `Enter rate in ${orderCurrency}`;
    else if (looksLikePkr) hint = `Same as the PKR item rate. Check it is in ${orderCurrency}.`;
    else if (watchedExchangeRate) hint = `= Rs ${formatDecimal(rate * watchedExchangeRate)}`;
    return (
      <Typography.Text type={!orderCurrency || looksLikePkr ? 'warning' : 'secondary'} style={{ fontSize: 11, display: 'block', marginTop: 2 }}>
        {hint}
      </Typography.Text>
    );
  };
  const formDivisions = useMemo(() => {
    const permitted = allowedDivisions.length
      ? divisions.filter((d) => allowedDivisions.some((a) => a.id === d.id)) : divisions;
    const list = permitted.length ? permitted : allowedDivisions.map((d) => ({ id: d.id, name: d.name, code: d.divisionCode || undefined }));
    return plannerDraft && !list.some((d) => d.id === plannerDraft.division.id) ? [plannerDraft.division, ...list] : list;
  }, [allowedDivisions, divisions, plannerDraft]);
  const formWarehouses = useMemo<typeof warehouses>(() => plannerDraft
    ? [plannerDraft.warehouse, ...warehouses.filter((w) => w.id !== plannerDraft.warehouse.id)]
    : warehouses, [warehouses, plannerDraft]);

  const getDivisionPrefixes = useCallback((div?: DivisionOption): string[] => {
    if (!div) return [];
    const tokens = new Set<string>();
    const code = (div.code || '').toUpperCase().trim();
    const name = (div.name || '').toUpperCase().trim();
    if (code) {
      const parts = code.split(/[-_\s]+/).filter(Boolean);
      const last = parts[parts.length - 1];
      if (last && last.length >= 2) tokens.add(last);
    }
    if (name.includes('SPOKE') || code.includes('SPI') || code.includes('SPD')) {
      tokens.add('SPI');
      tokens.add('SPD');
    }
    if (name.includes('CONTROL CABLE') || code.includes('CCD')) {
      tokens.add('CCD');
    }
    if (name.includes('WIRE ROD') || name.includes('WIRE DRAWING') || code.includes('WRD')) {
      tokens.add('WRD');
    }
    if (name.includes('OUTER CASING') || code.includes('OCD')) {
      tokens.add('OCD');
    }
    return Array.from(tokens);
  }, []);

  const warehouseBelongsToDivision = useCallback(
    (w: any, divisionId?: string): boolean => {
      if (!divisionId) return true;
      const whDivId = w?.divisionId || w?.division_id || w?.division?.id;
      if (whDivId) return whDivId === divisionId;
      const div = formDivisions.find((d) => d.id === divisionId);
      const prefixes = getDivisionPrefixes(div);
      if (prefixes.length === 0) return false;
      const code = String(w?.warehouseCode || '').toUpperCase();
      const name = String(w?.name || w?.warehouseName || '').toUpperCase();
      return prefixes.some(
        (p) => code.startsWith(`${p}-`) || code.includes(`-${p}-`) || code.startsWith(`${p} `) || name.startsWith(`${p} `) || name.includes(`(${p}`),
      );
    },
    [formDivisions, getDivisionPrefixes],
  );

  const requisitionBelongsToDivision = useCallback(
    (r: any, divisionId?: string): boolean => {
      if (!divisionId) return true;
      const prDivId = r?.divisionId || r?.division_id || r?.division?.id;
      if (prDivId) return prDivId === divisionId;
      const div = formDivisions.find((d) => d.id === divisionId);
      if (!div) return false;
      const divName = (div.name || '').toLowerCase();
      const prDivName = String(r?.divisionName || '').toLowerCase();
      const notes = String(r?.notes || '').toLowerCase();
      if (divName && (prDivName.includes(divName) || notes.includes(`[division: ${divName}]`))) {
        return true;
      }
      const prefixes = getDivisionPrefixes(div);
      const code = String(r?.requisitionCode || '').toUpperCase();
      return prefixes.some((p) => code.includes(`-${p}-`) || code.startsWith(`PR-${p}-`));
    },
    [formDivisions, getDivisionPrefixes],
  );

  const filteredWarehouses = useMemo(
    () => formWarehouses.filter((w) => isReceivingStore(w) && warehouseBelongsToDivision(w, watchedDivisionId)),
    [formWarehouses, watchedDivisionId, warehouseBelongsToDivision],
  );

  const warehouseLabel = (w: { warehouseCode?: string; name?: string; warehouseName?: string }) =>
    [w.warehouseCode, w.name || w.warehouseName].filter(Boolean).join(' · ');

  /** Clear a warehouse of another division. Select the store when the division has only one. */
  const alignWarehouse = (divisionId?: string) => {
    const matching = formWarehouses.filter((w) => isReceivingStore(w) && warehouseBelongsToDivision(w, divisionId));
    if (matching.some((w) => w.id === form.getFieldValue('warehouseId'))) return;
    form.setFieldValue('warehouseId', matching.length === 1 ? matching[0].id : undefined);
  };

  const filteredRequisitions = useMemo(
    () => requisitionsList.filter((r) => requisitionBelongsToDivision(r, watchedDivisionId)),
    [requisitionsList, watchedDivisionId, requisitionBelongsToDivision],
  );

  // PO Number: suggested from the division (PO-<DIV>-YYYYMMDD-NNNN) until the user edits it.
  const poNumberEditedRef = useRef(false);
  const poSuggestSeqRef = useRef(0);
  const [poNumberSuggesting, setPoNumberSuggesting] = useState(false);
  const [waPreviewPo, setWaPreviewPo] = useState<{
    po: any;
    phone?: string;
    divisionLabel: string;
    warehouseLabel: string;
    paymentTerms: string;
    supplierRef?: string;
    currencyCode: string;
    lines: Array<{ itemCode: string; itemName: string; quantity: number; uom: string; unitPrice: number; totalPrice: number }>;
  } | null>(null);
  const [waIncludeRates, setWaIncludeRates] = useState(false);
  const [waLoadingId, setWaLoadingId] = useState<string | null>(null);

  const handleOpenPoWhatsApp = async (record: PurchaseOrder) => {
    setWaLoadingId(record.id);
    try {
      const res = await apiService.get<any>(`/procurement/orders/${record.id}`);
      const fullPo = (res as any)?.data || res || record;
      const rawLines: any[] = Array.isArray(fullPo.lines) && fullPo.lines.length > 0
        ? fullPo.lines
        : Array.isArray((fullPo as any).items)
          ? (fullPo as any).items
          : [];
      const mappedLines = rawLines.map((ln: any, idx: number) => {
        const catalogItem = itemsCatalog.find((ic) => ic.id === (ln.itemId || ln.item?.id));
        const itemCode = String(ln.item?.itemCode || ln.itemCode || catalogItem?.itemCode || '').trim();
        const itemName = String(
          ln.item?.name || ln.itemName || catalogItem?.name || ln.description || `Material ${idx + 1}`,
        ).trim();
        const uom = String(ln.uom?.code || ln.uomCode || catalogItem?.baseUom?.code || '').trim();
        const quantity = Number(ln.quantity || 0);
        const unitPrice = Number(ln.unitPrice ?? ln.rate ?? 0);
        const totalPrice = Number(ln.totalPrice ?? quantity * unitPrice);
        return { itemCode, itemName, quantity, uom, unitPrice, totalPrice };
      });

      const resolvedDivId = resolvePoDivisionId(fullPo) || resolvePoDivisionId(record);
      const divObj = divisions.find((d) => d.id === resolvedDivId);
      const divisionLabel = fullPo.division?.name
        ? `${fullPo.division.name}${fullPo.division.code || fullPo.division.divisionCode ? ` (${fullPo.division.code || fullPo.division.divisionCode})` : ''}`
        : divObj
          ? `${divObj.name}${divObj.code ? ` (${divObj.code})` : ''}`
          : (fullPo.divisionName || record.divisionName || 'General Division');

      const whObj = warehouses.find((w) => w.id === (fullPo.warehouseId || fullPo.warehouse?.id));
      const warehouseLabel =
        fullPo.warehouse?.name ||
        whObj?.name ||
        whObj?.warehouseName ||
        (record as any).warehouse?.name ||
        '—';

      const rawSupplierRef = String(
        fullPo.supplierBillNo || fullPo.supplierRefNo || fullPo.supplierReference || (record as any).supplierBillNo || '',
      ).trim();
      const rawPaymentTerms = String(fullPo.paymentTerms || record.paymentTerms || '').trim();
      const paymentTerms =
        rawPaymentTerms && rawPaymentTerms !== rawSupplierRef
          ? rawPaymentTerms
          : 'Standard';

      setWaIncludeRates(false);
      setWaPreviewPo({
        po: fullPo,
        phone: fullPo.supplier?.phone || (record.supplier as any)?.phone,
        divisionLabel,
        warehouseLabel,
        paymentTerms,
        supplierRef: rawSupplierRef || undefined,
        currencyCode: fullPo.currencyCode || record.currencyCode || 'PKR',
        lines: mappedLines,
      });
    } catch {
      message.error('Failed to load Purchase Order details for WhatsApp.');
    } finally {
      setWaLoadingId(null);
    }
  };

  const poWhatsAppPreviewText = useMemo(() => {
    if (!waPreviewPo) return '';
    const { po, divisionLabel, warehouseLabel, paymentTerms, supplierRef, currencyCode, lines: poLines } = waPreviewPo;
    const supName = po.supplier?.name || po.supplierName || 'Supplier';
    const itemLines =
      poLines.length > 0
        ? poLines
            .map((ln, idx) => {
              const label = ln.itemCode ? `${ln.itemCode} — ${ln.itemName}` : ln.itemName;
              const qtyText = `${formatDecimal(ln.quantity)}${ln.uom ? ` ${ln.uom}` : ''}`;
              if (!waIncludeRates) {
                return `${idx + 1}. *${label}* : ${qtyText}`;
              }
              return `${idx + 1}. *${label}* : ${qtyText} @ ${currencyCode} ${formatDecimal(ln.unitPrice)} = ${currencyCode} ${formatDecimal(ln.totalPrice)}`;
            })
            .join('\n')
        : 'No line items recorded.';
    const totalAmtStr = `${currencyCode} ${formatDecimal(Number(po.totalAmount || 0))}`;
    return renderWhatsAppTemplate(
      '[PO-SHARE]',
      {
        company: getCompanyName(),
        supplier: supName,
        doc_no: po.poCode || '',
        date: po.orderDate ? dayjs(po.orderDate).format('DD-MMM-YYYY') : '—',
        delivery_date: po.expectedDeliveryDate ? dayjs(po.expectedDeliveryDate).format('DD-MMM-YYYY') : '—',
        division: divisionLabel,
        warehouse: warehouseLabel,
        payment_terms: paymentTerms,
        supplier_ref_line: supplierRef ? `*Supplier Ref / Bill #:* ${supplierRef}\n` : '',
        status: (po.status || 'DRAFT').toUpperCase(),
        amount_line: waIncludeRates ? `*Total PO Value:* ${totalAmtStr}\n` : '',
        amount: waIncludeRates ? totalAmtStr : 'Hidden',
        items: itemLines,
      },
      false,
      { signature: true },
    );
  }, [waPreviewPo, waIncludeRates]);

  // Pre-save confirmation summary and auto-closing success pop-up.
  const [pendingPoSave, setPendingPoSave] = useState<{ summary: PoSaveSummary; values: any } | null>(null);
  const [poSaving, setPoSaving] = useState(false);
  const [savedPoSuccess, setSavedPoSuccess] = useState<{ isEdit: boolean; poNumber: string; details: Array<{ label: string; value: React.ReactNode }> } | null>(null);
  const closePoSuccess = useCallback(() => setSavedPoSuccess(null), []);
  const showSaveError = useProcurementErrorDialog();

  // Global Confirmation Modal State (required for EVERY button action)
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>({
    open: false,
    title: '',
    message: '',
    onConfirm: () => { },
  });

  // Load User and Master Data
  useEffect(() => {
    const erpUser = localStorage.getItem('erp_user');
    if (erpUser) {
      try {
        const parsed = JSON.parse(erpUser);
        if (parsed?.defaultCompanyId) setCompanyId(parsed.defaultCompanyId);
      } catch { /* ignore */ }
    }

    (async () => {
      try {
        const divRes = await apiService.get<any>('/divisions', { limit: 100, status: 'ACTIVE' });
        const d = divRes?.data || divRes;
        const list = d?.data || (Array.isArray(d) ? d : []);
        if (list.length > 0) {
          setDivisions(list.map((item: any) => ({
            id: item.id,
            code: item.code || item.divisionCode,
            name: item.name || item.divisionName,
          })));
        }
      } catch { /* the allowed divisions are used instead */ }

      try {
        const supRes = await apiService.get<{ data: Array<{ id: string; supplierCode: string; name: string }> }>('/procurement/suppliers', { limit: 200 });
        setSuppliers(supRes.data || []);
      } catch { /* ignore */ }

      try {
        const whRes = await apiService.get<{ data: Array<{ id: string; warehouseCode: string; name: string }> }>('/warehouses', { limit: 100 });
        const whList = whRes.data || [];
        setWarehouses(whList);
      } catch { /* ignore */ }

      try {
        const itemsRes = await apiService.get<any>('/master-data/items', { limit: 500 });
        const list = itemsRes?.data?.data || itemsRes?.data || (Array.isArray(itemsRes) ? itemsRes : []);
        if (Array.isArray(list) && list.length > 0) {
          setItemsCatalog(list);
        }
      } catch { /* ignore */ }

      try {
        const ratesRes = await apiService.get<any>('/procurement/orders/item-rates/latest');
        const rData = ratesRes?.data || ratesRes;
        const rMap = new Map<string, number>();
        if (rData && typeof rData === 'object') {
          Object.keys(rData).forEach((itemId) => {
            if (rData[itemId]?.lastPrice) {
              rMap.set(itemId, Number(rData[itemId].lastPrice));
            }
          });
        }
        setLatestRatesMap(rMap);
      } catch { /* ignore */ }

    })();
  }, []);

  useEffect(() => {
    if (!modalVisible) return;
    const controller = new AbortController();
    pendingPoSources(editingItem?.id, controller.signal).then(result => {
      if (!controller.signal.aborted) setSources(result);
    }).catch(() => {
      if (!controller.signal.aborted) message.error('Could not verify pending quotations and requisitions. Reopen the order to retry.');
    });
    return () => {
      controller.abort();
      referenceRequest.current++;
      setSources(undefined);
    };
  }, [modalVisible, editingItem?.id, message]);

  // Fetch real available stock from inventory balances
  const stockRequestRef = useRef(0);
  const fetchStockBalances = useCallback(async (whId?: string) => {
    // Only the latest request may fill the map. Responses can arrive out of order.
    const request = ++stockRequestRef.current;
    try {
      const params: any = { limit: 2000 };
      if (whId) params.warehouseId = whId;
      const res = await apiService.get<any>('/inventory/balances', params);
      const list = res?.data?.data || res?.data || (Array.isArray(res) ? res : []);
      const map = new Map<string, number>();
      if (Array.isArray(list)) {
        list.forEach((b: any) => {
          const itId = b.itemId || b.item_id || b.item?.id;
          if (itId) {
            const current = map.get(itId) || 0;
            const avail = Number(b.available ?? b.onHand ?? b.on_hand ?? 0);
            map.set(itId, current + avail);
          }
        });
      }
      if (request === stockRequestRef.current) setStockMap(map);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (selectedWarehouseId) {
      void fetchStockBalances(selectedWarehouseId);
    } else {
      void fetchStockBalances();
    }
  }, [selectedWarehouseId, fetchStockBalances]);

  const formatQty = (val: number): string => {
    const rounded = Math.round((Number(val) + Number.EPSILON) * 100) / 100;
    return rounded.toLocaleString(undefined, { maximumFractionDigits: 2 });
  };

  const formatStockText = (stock: unknown, isGross: boolean, uomCode?: string): string => {
    if (stock === undefined || stock === null) return '0 in stock';
    const pcs = Math.round((Number(stock) + Number.EPSILON) * 100) / 100;
    if (isGross) {
      let gross = Math.floor(pcs / 144);
      let remPcs = Math.round(((pcs % 144) + Number.EPSILON) * 100) / 100;
      if (remPcs >= 144) {
        gross += 1;
        remPcs = 0;
      }
      const grossStr =
        remPcs > 0
          ? `${gross.toLocaleString()} Gross + ${formatQty(remPcs)} pcs`
          : `${gross.toLocaleString()} Gross`;
      return `${grossStr} (${formatQty(pcs)} pcs in stock)`;
    }
    return `${formatQty(pcs)} ${uomCode || 'pcs'} in stock`;
  };

  const renderProductOptionLabel = (itemCode: string, name: string, stockText: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, lineHeight: 1.3, padding: '2px 0' }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: token.colorPrimaryText, letterSpacing: '0.3px' }}>
        {itemCode}
      </span>
      <span style={{ fontSize: 13, fontWeight: 600, color: token.colorText, wordBreak: 'break-word' }}>
        {name}
      </span>
      <span style={{ fontSize: 11, color: token.colorTextSecondary }}>
        {stockText}
      </span>
    </div>
  );

  const productOptions = useMemo(() => {
    const map = new Map<string, { value: string; label: React.ReactNode; searchText: string; itemCode?: string; name?: string }>();
    itemsCatalog.filter(it => inDivision(it, watchedDivisionId, formDivisions)).forEach((it) => {
      const name = it.itemName || it.name || it.itemCode;
      const stock = stockMap.get(it.id);
      const purUomCode = it.purchaseUom?.code || (it as any).pur_uom_code || it.uomCode;
      const isGross = purUomCode === 'GRS' || String(it.purchaseUom?.name).toLowerCase().includes('gross');
      const stockText = formatStockText(stock, isGross, purUomCode);

      map.set(it.id, {
        value: it.id,
        label: renderProductOptionLabel(it.itemCode, name, stockText),
        searchText: `${it.itemCode} ${name} ${stockText}`,
        itemCode: it.itemCode,
        name,
      });
    });
    lines.forEach((ln, idx) => {
      if (ln.itemId && !map.has(ln.itemId) &&
          inDivision(itemsCatalog.find(item => item.id === ln.itemId) || ln, watchedDivisionId, formDivisions)) {
        const name = ln.itemName || ln.itemCode || `Product ${idx + 1}`;
        const code = ln.itemCode || 'SKU';
        const stock = stockMap.get(ln.itemId);
        const isGross = ln.uomCode === 'GRS';
        const stockText = formatStockText(stock, isGross, ln.uomCode);
        map.set(ln.itemId, {
          value: ln.itemId,
          label: renderProductOptionLabel(code, name, stockText),
          searchText: `${code} ${name} ${stockText}`,
          itemCode: ln.itemCode,
          name,
        });
      }
    });
    return Array.from(map.values());
  }, [itemsCatalog, lines, stockMap, watchedDivisionId, formDivisions, token]);

  const listParams = useMemo(() => {
    const params: Record<string, string> = {};
    if (activeDivisionId) params.divisionId = activeDivisionId;
    if (search) params.search = search;
    if (stage !== 'ALL') params.stage = stage;
    if (filters.origin) params.origin = filters.origin;
    if (filters.supplierId) params.supplierId = filters.supplierId;
    if (filters.payment) params.payment = filters.payment;
    if (filters.dateFrom) params.dateFrom = filters.dateFrom.format('YYYY-MM-DD');
    if (filters.dateTo) params.dateTo = filters.dateTo.format('YYYY-MM-DD');
    if (sort) {
      params.sortField = sort.field;
      params.sortOrder = sort.order === 'ascend' ? 'ASC' : 'DESC';
    }
    return params;
  }, [activeDivisionId, search, stage, filters, sort]);

  // Only the latest request may fill the table. Responses can arrive out of order.
  const listRequest = useRef(0);
  const fetchData = useCallback(async () => {
    if (divisionsLoading) return;
    const request = ++listRequest.current;
    setLoading(true);
    try {
      const response = await apiService.get<{ data: PurchaseOrder[]; total: number; summary?: PoListSummary }>(
        '/procurement/orders', { ...listParams, page, limit: pageSize, includeSummary: true },
      );
      if (request !== listRequest.current) return;
      const rows = response.data || [];
      const count = response.total ?? rows.length;
      // The last row of the last page was deleted or cancelled.
      if (!rows.length && count > 0 && page > 1) {
        setPage(Math.max(1, Math.ceil(count / pageSize)));
        return;
      }
      setData(rows);
      setTotal(count);
      setSummary(response.summary || null);
    } catch {
      if (request === listRequest.current) message.error('Purchase orders could not be loaded. Refresh to try again.');
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [divisionsLoading, listParams, page, pageSize, message]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const updateDraft = (patch: Partial<PoFilters>) => setDraftFilters((prev) => ({ ...prev, ...patch }));

  const applyFilters = () => {
    setFilters(draftFilters);
    setSearch(searchDraft.trim());
    setPage(1);
    setShowFilters(false);
  };

  const toggleFilters = () => {
    if (!showFilters) setDraftFilters({ ...filters, divisionId: activeDivisionId });
    setShowFilters(!showFilters);
  };

  const filterChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; value: string }> = [];
    if (filters.origin) chips.push({ key: 'origin', label: 'Origin', value: filters.origin === 'LOCAL' ? 'Local' : 'Import' });
    if (filters.supplierId) {
      chips.push({ key: 'supplier', label: 'Supplier', value: suppliers.find((s) => s.id === filters.supplierId)?.name || 'Selected supplier' });
    }
    if (filters.payment) {
      chips.push({ key: 'payment', label: 'Payment', value: PO_PAYMENTS.find((p) => p.id === filters.payment)?.name || filters.payment });
    }
    if (filters.dateFrom || filters.dateTo) {
      const preset = PO_DATE_PRESETS.find((p) => p.id === filters.datePreset);
      chips.push({
        key: 'date',
        label: 'Order date',
        value: preset && preset.id !== 'CUSTOM'
          ? preset.name
          : `${filters.dateFrom ? filters.dateFrom.format('DD MMM YYYY') : 'Start'} to ${filters.dateTo ? filters.dateTo.format('DD MMM YYYY') : 'today'}`,
      });
    }
    return chips;
  }, [filters, suppliers]);

  const handleRemoveFilterChip = (key: string) => {
    const cleared: Record<string, Partial<PoFilters>> = {
      origin: { origin: undefined },
      supplier: { supplierId: undefined },
      payment: { payment: undefined },
      date: { datePreset: 'ALL', dateFrom: null, dateTo: null },
    };
    setFilters((prev) => ({ ...prev, ...cleared[key] }));
    setDraftFilters((prev) => ({ ...prev, ...cleared[key] }));
    setPage(1);
  };

  /** Back to the default division with nothing else filtered. */
  const handleClearFilters = () => {
    setFilters(EMPTY_PO_FILTERS);
    setDraftFilters({ ...EMPTY_PO_FILTERS, divisionId: defaultDivisionId });
    setSearchDraft('');
    setSearch('');
    setStage('ALL');
    setPage(1);
  };

  /** Every filtered order, not only the page on screen. */
  const buildPoListExportOptions = useCallback(async (): Promise<PurchaseOrderListExportOptions> => {
    const orders: PurchaseOrder[] = [];
    const limit = 200;
    for (let next = 1; ; next += 1) {
      const response = await apiService.get<{ data: PurchaseOrder[]; total: number }>('/procurement/orders', { ...listParams, page: next, limit });
      const rows = response.data || [];
      orders.push(...rows);
      if (rows.length < limit || orders.length >= (response.total ?? 0)) break;
    }

    const activeFilters: string[] = [];
    if (activeDivision) activeFilters.push(`Division: ${activeDivision.name}`);
    if (stage !== 'ALL') activeFilters.push(`Stage: ${PO_STAGES.find((s) => s.value === stage)?.label}`);
    filterChips.forEach((c) => activeFilters.push(`${c.label}: ${c.value}`));
    if (search) activeFilters.push(`Search: "${search}"`);

    const rows: PurchaseOrderListExportRow[] = orders.map((po) => {
      const st = getPoSettlement(po);
      return {
        poCode: po.poCode || '—',
        orderDate: po.orderDate ? dayjs(po.orderDate).format('DD-MMM-YYYY') : '—',
        expectedDeliveryDate: po.expectedDeliveryDate ? dayjs(po.expectedDeliveryDate).format('DD-MMM-YYYY') : '—',
        supplierName: po.supplier?.name || po.supplierName || '—',
        divisionName: resolvePoDivisionName(po, divisions),
        origin: po.purchaseOrigin === 'IMPORT' ? 'Import' : 'Local',
        status: getPoStatusMeta(po.status).label,
        currencyCode: st.currency,
        totalAmount: st.total,
        paidAmount: st.paid,
        dueAmount: st.due,
        paymentStatus: st.due <= 0.005 && st.total > 0 ? 'Paid' : st.paid > 0 ? 'Partially Paid' : 'Due',
      };
    });
    return { rows, activeFilters };
  }, [listParams, activeDivision, stage, filterChips, search, divisions]);

  const handlePoListExport = useCallback(
    async (kind: 'print' | 'pdf' | 'xlsx' | 'csv') => {
      setExportingList(true);
      try {
        const opts = await buildPoListExportOptions();
        if (opts.rows.length === 0) {
          message.warning('No purchase orders match the current filters.');
          return;
        }
        if (kind === 'print') {
          printPurchaseOrdersReport(opts);
        } else if (kind === 'pdf') {
          await downloadPurchaseOrdersPdf(opts);
          message.success('Purchase orders PDF downloaded');
        } else if (kind === 'xlsx') {
          downloadPurchaseOrdersXlsx(opts);
          message.success('Purchase orders Excel file downloaded');
        } else {
          downloadPurchaseOrdersCsv(opts);
          message.success('Purchase orders CSV downloaded');
        }
      } catch (err) {
        console.error('PO list export error:', err);
        message.error('Purchase orders could not be exported. Try again.');
      } finally {
        setExportingList(false);
      }
    },
    [buildPoListExportOptions, message],
  );

  const handleQuotationSelect = async (quotationId: string | null) => {
    setLinkedQtId(undefined);
    const request = ++referenceRequest.current;
    if (!quotationId) return;
    try {
      const res = await apiService.get<any>(`/procurement/quotations/${quotationId}`);
      const q = res?.data || res;
      if (!q || request !== referenceRequest.current) return;
      if (!eligibleQuote(q) || !quoteInDivision(q, form.getFieldValue('divisionId'))) {
        message.warning('This quotation is no longer eligible for this division.');
        return;
      }
      setLinkedQtId(quotationId);

      const updates: any = {};
      if (q.supplierId) updates.supplierId = q.supplierId;
      if (q.divisionId) updates.divisionId = q.divisionId;
      if (q.warehouseId) {
        updates.warehouseId = q.warehouseId;
        setSelectedWarehouseId(q.warehouseId);
      }
      if (q.paymentTerms) updates.paymentTerms = q.paymentTerms;
      updates.notes = `Generated from Quotation ${q.quotationCode} [RFQ: ${q.rfqCode || 'N/A'}]`;
      form.setFieldsValue(updates);
      if (warehouses.length) alignWarehouse(form.getFieldValue('divisionId'));

      if (q.lines && Array.isArray(q.lines) && q.lines.length > 0) {
        const mappedLines: PurchaseOrderLineForm[] = q.lines.map((l: any, idx: number) => {
          const itId = l.itemId || l.item?.id;
          const matched = itemsCatalog.find((it) => it.id === itId);
          const purUom = l.uom || matched?.purchaseUom || matched?.baseUom;
          const uomCode = purUom?.code || l.uomCode || 'KG';
          const uomName = purUom?.name || 'Kilogram';
          const qty = Number(l.quantity || 1);
          const unitRate = Number(l.unitPrice || 0);
          const gst = Number(l.taxPercent || 18);
          const lineTot = Number(l.totalPrice || (qty * unitRate));

          return {
            id: String(idx + 1),
            itemId: itId,
            itemCode: l.item?.itemCode || matched?.itemCode || `SKU-00${idx + 1}`,
            itemName: l.item?.name || matched?.itemName || matched?.name || l.itemName || 'Raw Material',
            uomId: l.uomId || matched?.purchaseUomId || matched?.baseUomId,
            uomCode,
            uomName,
            previousRate: knownPkrRate(itId),
            quantity: qty,
            unitPrice: unitRate,
            gstPercent: gst,
            lineTotal: lineTot,
          };
        });

        setLines(mappedLines);
        message.success(`Quotation ${q.quotationCode} linked. Filled ${mappedLines.length} item(s) with supplier rates.`);
      }
    } catch {
      message.error('Failed to load quotation items');
    }
  };

  const handleRequisitionSelect = async (requisitionId: string | null) => {
    setLinkedPrId(undefined);
    const request = ++referenceRequest.current;
    if (!requisitionId) return;
    try {
      const res = await apiService.get<any>(`/procurement/requisitions/${requisitionId}`);
      const pr = res?.data || res;
      if (!pr || request !== referenceRequest.current) return;
      if (pr.status !== 'APPROVED' || !requisitionBelongsToDivision(pr, form.getFieldValue('divisionId'))) {
        message.warning('This requisition is no longer eligible for this division.');
        return;
      }
      setLinkedPrId(requisitionId);

      const rawNotes = pr.notes || '';
      const divMatch = rawNotes.match(/\[Division:\s*([^\]]+)\]/i);

      let matchedDivisionId = pr.divisionId;
      if (!matchedDivisionId && divMatch) {
        const found = divisions.find(d =>
          d.name?.toLowerCase().includes(divMatch[1].toLowerCase()) ||
          d.code?.toLowerCase().includes(divMatch[1].toLowerCase())
        );
        if (found) matchedDivisionId = found.id;
      }

      const prLines: any[] = Array.isArray(pr.lines) ? pr.lines : [];

      const updates: any = {};
      if (matchedDivisionId) {
        updates.divisionId = matchedDivisionId;
        const chosen = suppliers.find(s => s.id === form.getFieldValue('supplierId'));
        if (!inDivision(chosen, matchedDivisionId, formDivisions)) updates.supplierId = undefined;
      }
      // Fill the supplier only when every line suggests the same one. Mixed or open lines stay for quotation.
      const suggested = prLines.length > 0 && prLines.every((l) => l.supplierId === prLines[0].supplierId)
        ? suppliers.find((s) => s.id === prLines[0].supplierId) : undefined;
      const keepsSupplier = !('supplierId' in updates) && form.getFieldValue('supplierId');
      if (suggested && !keepsSupplier && inDivision(suggested, matchedDivisionId, formDivisions)) {
        updates.supplierId = suggested.id;
      }
      if (pr.warehouseId) {
        updates.warehouseId = pr.warehouseId;
        setSelectedWarehouseId(pr.warehouseId);
      }
      const prOrigin = (pr.purchaseOrigin || pr.purchaseType || 'LOCAL').toUpperCase();
      updates.purchaseOrigin = prOrigin;
      setModalOrigin(prOrigin === 'IMPORT' ? 'IMPORT' : 'LOCAL');
      if (prOrigin === 'IMPORT') {
        if (pr.importCargoType) updates.importCargoType = pr.importCargoType;
        if (pr.incoterm) updates.incoterm = pr.incoterm;
        if (pr.portOfLoading) updates.portOfLoading = pr.portOfLoading;
        updates.portOfDischarge = pr.portOfDischarge || 'Karachi Port (KICT / PICT / QICT)';
        updates.currencyCode = pr.currencyCode || undefined;
        updates.exchangeRate = undefined;
        if (pr.expectedEtd) updates.etdDate = dayjs(pr.expectedEtd);
        if (pr.expectedEta) {
          updates.etaDate = dayjs(pr.expectedEta);
          updates.expectedDeliveryDate = dayjs(pr.expectedEta);
        }
      }
      updates.notes = `Generated from PR ${pr.requisitionCode}: ${pr.title || ''}`;
      form.setFieldsValue(updates);
      if (warehouses.length) alignWarehouse(form.getFieldValue('divisionId'));

      if (pr.lines && Array.isArray(pr.lines) && pr.lines.length > 0) {
        const mappedLines: PurchaseOrderLineForm[] = pr.lines.map((l: any, idx: number) => {
          const itId = l.itemId || l.item?.id;
          const matched = itemsCatalog.find((it) => it.id === itId);
          const purUom = l.uom || matched?.purchaseUom || matched?.baseUom;
          const uomCode = purUom?.code || l.uomCode || 'KG';
          const uomName = purUom?.name || 'Kilogram';
          const qty = Number(l.quantity || 1);
          const unitRate = Number(l.estimatedUnitPrice || l.unitPrice || 0);
          const lineTot = Number(l.estimatedTotalPrice || (qty * unitRate));

          return {
            id: String(idx + 1),
            itemId: itId,
            itemCode: l.item?.itemCode || matched?.itemCode || `SKU-00${idx + 1}`,
            itemName: l.justification || l.item?.name || matched?.name || 'Raw Material',
            uomId: l.uomId || matched?.purchaseUomId || matched?.baseUomId,
            uomCode,
            uomName,
            previousRate: knownPkrRate(itId),
            quantity: qty,
            unitPrice: unitRate,
            gstPercent: getDefaultPurchaseTaxRate(),
            lineTotal: lineTot,
          };
        });

        setLines(mappedLines);
        message.success(`Requisition ${pr.requisitionCode} linked. Filled ${mappedLines.length} item(s).`);
      }
    } catch {
      message.error('Failed to load requisition items');
    }
  };

  useEffect(() => {
    // The form opens on the active division, so wait until it is known.
    if (divisionsLoading) return;
    const qId = searchParams.get('quotationId');
    const rId = searchParams.get('requisitionId');
    const sId = searchParams.get('supplierId');
    if (qId || rId) {
      handleOpenCreateModal();
      requestedSource.current = qId ? { quotationId: qId } : { requisitionId: rId! };
    } else if (sId && searchParams.get('create') === '1') {
      handleOpenCreateModal();
      form.setFieldsValue({ supplierId: sId });
    }
  }, [searchParams, divisionsLoading]);

  // A direct link must pass the same pending-order check as a picker selection.
  useEffect(() => {
    const source = requestedSource.current;
    if (!modalVisible || editingItem || !sources || !source) return;
    requestedSource.current = undefined;
    if (source.quotationId && sources.quotations.some(q => q.id === source.quotationId)) {
      void handleQuotationSelect(source.quotationId);
    } else if (source.requisitionId && sources.requisitions.some(r => r.id === source.requisitionId)) {
      void handleRequisitionSelect(source.requisitionId);
    } else {
      message.warning('The requested document is not pending a purchase order.');
    }
  }, [modalVisible, editingItem, sources, searchParams]);

  // Open Create PO Modal
  /** Fill the PO Number with the next division-prefixed number, unless the user has edited it. */
  const suggestPoNumber = useCallback(async (divisionId?: string, draft: PlannerImportDraft | null | undefined = plannerDraft) => {
    if (poNumberEditedRef.current) return;
    const seq = ++poSuggestSeqRef.current;
    const div = draft?.division.id === divisionId ? draft?.division : divisions.find((d) => d.id === divisionId);
    const prefix = div ? divisionPoPrefix(div.name, div.code) : '';
    const date = dayjs().format('YYYYMMDD');
    let suggested = prefix ? `PO-${prefix}-${date}-0001` : `PO-${date}-0001`;
    setPoNumberSuggesting(true);
    try {
      const params = new URLSearchParams();
      if (divisionId && /^[0-9a-f-]{36}$/i.test(divisionId)) params.set('divisionId', divisionId);
      const targetCompanyId = draft?.companyId || companyId;
      if (targetCompanyId) params.set('companyId', targetCompanyId);
      const res: any = await apiService.get(`/procurement/orders/next-number?${params.toString()}`);
      const fromServer = res?.data?.poNumber || res?.poNumber;
      if (fromServer) suggested = fromServer;
    } catch {
      // Keep the locally built suggestion; the server still numbers the PO if this one is taken.
    } finally {
      if (seq === poSuggestSeqRef.current) setPoNumberSuggesting(false);
    }
    if (seq === poSuggestSeqRef.current && !poNumberEditedRef.current) {
      form.setFieldsValue({ poCode: suggested });
    }
  }, [companyId, divisions, form, plannerDraft]);

  const handleOpenCreateModal = useCallback((draft?: PlannerImportDraft) => {
    requestedSource.current = undefined;
    setEditingItem(null);
    setPlannerDraft(draft);
    form.resetFields();
    poNumberEditedRef.current = false;
    const initialDivisionId = draft?.division.id || activeDivisionId || formDivisions[0]?.id;
    // Goods receipts copy this warehouse, so it is filled only when there is no choice to make.
    const divisionStores = warehouses.filter((w) => isReceivingStore(w) && warehouseBelongsToDivision(w, initialDivisionId));
    const whId = draft?.warehouse.id || (divisionStores.length === 1 ? divisionStores[0].id : '');
    setSelectedWarehouseId(whId);
    setModalOrigin(draft ? 'IMPORT' : 'LOCAL');
    setLinkedPrId(undefined);
    setLinkedQtId(undefined);
    void suggestPoNumber(initialDivisionId, draft ?? null);
    form.setFieldsValue({
      divisionId: initialDivisionId,
      warehouseId: whId || undefined,
      poCode: '',
      purchaseOrigin: draft ? 'IMPORT' : 'LOCAL',
      currencyCode: draft ? undefined : 'PKR',
      portOfDischarge: 'Karachi Port (KICT / PICT / QICT)',
      importStage: 'ORDER_PLACED',
      orderDate: dayjs(),
      expectedDeliveryDate: draft ? dayjs(draft.requiredDate) : dayjs().add(7, 'day'),
      etaDate: draft ? dayjs(draft.requiredDate) : undefined,
      paymentDue: dayjs().add(30, 'day'),
      paymentTerms: '',
      discountPercent: 0,
      notes: draft?.title || '',
    });
    setFormDiscount(0);
    setFormTaxRate(getDefaultPurchaseTaxRate());
    setLines(draft?.lines.map((line, index) => ({
      ...line,
      id: `new-planner-line-${index + 1}`,
      unitPrice: 0,
      gstPercent: getDefaultPurchaseTaxRate(),
      lineTotal: 0,
    })) ?? [
      {
        id: '1',
        quantity: 1,
        unitPrice: 0,
        gstPercent: getDefaultPurchaseTaxRate(),
        lineTotal: 0,
      },
    ]);
    setModalVisible(true);
  }, [activeDivisionId, form, formDivisions, suggestPoNumber, warehouseBelongsToDivision, warehouses]);

  useEffect(() => {
    const draft = (location.state as PlannerProcurementRouteState | null)?.plannerImportDraft;
    if (!draft || consumedPlannerLocation.current === location.key) return;
    consumedPlannerLocation.current = location.key;
    if (canCreate) handleOpenCreateModal(draft);
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [canCreate, handleOpenCreateModal, location, navigate]);

  // Open Edit PO Modal
  const handleOpenEditModal = async (record: PurchaseOrder) => {
    let po: any;
    try {
      const res = await apiService.get<any>(`/procurement/orders/${record.id}`);
      po = res?.data || res;
    } catch (error) {
      // Never open the form with guessed lines: saving them would replace the real order.
      showSaveError(`Purchase order ${record.poCode} could not be opened`, error, 'The order could not be loaded. Please try again.');
      return;
    }
    setPlannerDraft(undefined);
    setEditingItem({ ...record, ...po });
    const whId: string = po.warehouseId || po.warehouse?.id || po.lines?.[0]?.warehouseId || '';
    setSelectedWarehouseId(whId);
    const origin = String(po.purchaseOrigin || 'LOCAL').toUpperCase() === 'IMPORT' ? 'IMPORT' : 'LOCAL';
    setModalOrigin(origin);
    setLinkedPrId(po.requisitionId || undefined);
    setLinkedQtId(po.quotationId || undefined);
    poNumberEditedRef.current = true;
    form.resetFields();
    form.setFieldsValue({
      divisionId: po.divisionId || warehouses.find((w) => w.id === whId)?.divisionId || undefined,
      warehouseId: whId || undefined,
      poCode: po.poCode,
      supplierId: po.supplierId || po.supplier?.id,
      purchaseOrigin: origin,
      importCargoType: po.importCargoType || undefined,
      incoterm: po.incoterm || undefined,
      portOfLoading: po.portOfLoading || '',
      portOfDischarge: po.portOfDischarge || 'Karachi Port (KICT / PICT / QICT)',
      shippingLine: po.shippingLine || '',
      vesselName: po.vesselName || '',
      blAwbNumber: po.blAwbNumber || '',
      containerNumber: po.containerNumber || '',
      lcTtNumber: po.lcTtNumber || '',
      currencyCode: po.currencyCode || 'PKR',
      exchangeRate: po.exchangeRate != null ? Number(po.exchangeRate) : undefined,
      importStage: po.importStage || 'ORDER_PLACED',
      productionReadyDate: po.productionReadyDate ? dayjs(po.productionReadyDate) : null,
      etdDate: po.etdDate ? dayjs(po.etdDate) : null,
      etaDate: po.etaDate ? dayjs(po.etaDate) : null,
      orderDate: po.orderDate ? dayjs(po.orderDate) : dayjs(),
      expectedDeliveryDate: po.expectedDeliveryDate ? dayjs(po.expectedDeliveryDate) : null,
      paymentTerms: po.paymentTerms || '',
      discountPercent: Number(po.discountPercent) || 0,
      notes: po.notes || '',
    });
    setFormDiscount(Number(po.discountPercent) || 0);
    setFormTaxRate(Number(po.taxPercent ?? getDefaultPurchaseTaxRate()));
    setLines(po.lines?.length ? po.lines.map((ln: any, idx: number) => {
      const itId = ln.itemId || ln.item?.id;
      const matched = itemsCatalog.find((it) => it.id === itId);
      const unit = ln.uom || matched?.purchaseUom || matched?.baseUom;
      return {
        id: ln.id || String(idx + 1),
        itemId: itId,
        itemCode: ln.item?.itemCode || ln.itemCode || matched?.itemCode,
        itemName: ln.item?.name || ln.itemName || matched?.itemName || matched?.name,
        uomId: ln.uomId || matched?.purchaseUomId || matched?.baseUomId,
        uomCode: unit?.code || ln.uomCode,
        uomName: unit?.name,
        previousRate: knownPkrRate(itId),
        quantity: Number(ln.quantity) || 1,
        unitPrice: Number(ln.unitPrice) || 0,
        gstPercent: getDefaultPurchaseTaxRate(),
        lineTotal: Number(ln.totalPrice) || (Number(ln.quantity) || 1) * (Number(ln.unitPrice) || 0),
      };
    }) : [blankLine()]);
    setModalVisible(true);
  };

  // Open View PO Modal
  const handleOpenViewModal = (record: PurchaseOrder) => {
    setViewingItem(record);
    setViewModalVisible(true);
  };

  // Line item manipulation
  const blankLine = (): PurchaseOrderLineForm => ({
    id: String(Date.now()), quantity: 1, unitPrice: 0, gstPercent: getDefaultPurchaseTaxRate(), lineTotal: 0,
  });

  const handleAddLine = () => setLines([...lines, blankLine()]);

  const handleRemoveLine = (lineId: string) => {
    if (lines.length <= 1) {
      message.warning('At least one line item is required');
      return;
    }
    setLines(lines.filter((l) => l.id !== lineId));
  };

  const handleLineChange = (id: string, field: keyof PurchaseOrderLineForm, val: any) => {
    setLines(
      lines.map((line) => {
        if (line.id !== id) return line;
        const updated = { ...line, [field]: val };
        if (field === 'itemId') {
          const matched = itemsCatalog.find((it) => it.id === val);
          if (matched) {
            updated.itemCode = matched.itemCode;
            updated.itemName = matched.itemName || matched.name;
            const purUom = matched.purchaseUom || matched.baseUom;
            updated.uomCode = purUom?.code || matched.uomCode || 'GRS';
            updated.uomName = purUom?.name || 'Gross';
            updated.uomId = matched.purchaseUomId || matched.baseUomId || matched.uomId;

            updated.previousRate = knownPkrRate(matched.id);
            updated.unitPrice = prefillRate(matched.id);
          }
        }
        const qty = Number(updated.quantity) || 0;
        const rate = Number(updated.unitPrice) || 0;
        updated.lineTotal = qty * rate;
        return updated;
      }),
    );
  };

  // Scan SKU barcode
  const handleScanSku = useItemScan({
    scope: [companyId, modalVisible, editingItem?.id, watchedDivisionId].join(':'),
    companyId, catalog: itemsCatalog, warn: text => message.warning(text),
    accept: matched => {
      if (!modalVisible) return;
      if (!inDivision(matched, watchedDivisionId, formDivisions)) {
        message.warning('Select an item from the current division.');
        return;
      }
      const unit = matched.purchaseUom || matched.baseUom;
      const previousRate = knownPkrRate(matched.id) || Number(matched.costPrice) || undefined;
      const unitPrice = orderCurrency === 'PKR' ? previousRate ?? 0 : 0;
      const newLine: PurchaseOrderLineForm = {
        id: String(Date.now()),
        itemId: matched.id,
        itemCode: matched.itemCode,
        itemName: matched.itemName || matched.name,
        uomId: matched.purchaseUomId || unit?.id || matched.baseUomId || matched.uomId,
        uomCode: unit?.code || matched.uomCode,
        uomName: unit?.name,
        quantity: 1,
        previousRate,
        unitPrice,
        gstPercent: getDefaultPurchaseTaxRate(),
        lineTotal: unitPrice,
      };
      setLines(current => [...current, newLine]);
      message.success('Scanned item: ' + matched.itemCode);
    },
  });

  // Subtotal & Grand Total Calculation
  const subtotal = useMemo(() => {
    return lines.reduce((acc, curr) => acc + (Number(curr.lineTotal) || 0), 0);
  }, [lines]);

  const gstAmount = useMemo(() => {
    return (subtotal * formTaxRate) / 100;
  }, [subtotal, formTaxRate]);

  const discountAmount = useMemo(() => {
    return (subtotal * (Number(formDiscount) || 0)) / 100;
  }, [subtotal, formDiscount]);

  const grandTotal = useMemo(() => {
    return Math.max(0, subtotal + gstAmount - discountAmount);
  }, [subtotal, gstAmount, discountAmount]);

  // ACTION CONFIRMATION WRAPPERS (User explicitly requested confirmation on EVERY button!)
  // 2. Clear Button Confirmation
  const handleClearFormClick = () => {
    setConfirmModal({
      open: true,
      title: 'Clear Purchase Order Form',
      message: 'Are you sure you want to reset and clear all fields in this form?',
      confirmText: 'Yes, Clear All',
      cancelText: 'Cancel',
      isDanger: true,
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        form.resetFields();
        setModalOrigin('LOCAL');
        setLines([
          {
            id: '1',
            quantity: 1,
            unitPrice: 0,
            gstPercent: getDefaultPurchaseTaxRate(),
            lineTotal: 0,
          },
        ]);
        setFormDiscount(0);
        setFormTaxRate(getDefaultPurchaseTaxRate());
        message.info('Form cleared');
      },
    });
  };

  // 3. Low stock: the shortages of the selected warehouse from the Store reorder workbench
  const handleFillLowStockClick = () => {
    const warehouse = formWarehouses.find((w) => w.id === watchedWarehouseId);
    if (!watchedDivisionId || !warehouse) {
      message.warning('Select the division and the target warehouse first.');
      return;
    }
    setConfirmModal({
      open: true,
      title: 'Add low stock items',
      message: `Add the items of ${warehouse.name} that are at or below their reorder level? Items already requested, ordered or on hold are left out.`,
      confirmText: 'Add Items',
      cancelText: 'Cancel',
      isDanger: false,
      onConfirm: async () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        try {
          const res = await apiService.get<any>('/procurement/store-reorder', { divisionId: watchedDivisionId });
          const rows: any[] = (res?.data?.rows || res?.rows || []).filter((r: any) =>
            r.warehouseId === warehouse.id && !r.hold && !r.openOrders?.length && Number(r.suggestedQuantity) > 0);
          const listed = new Set(lines.map((l) => l.itemId).filter(Boolean));
          const additions: PurchaseOrderLineForm[] = rows.filter((r) => !listed.has(r.itemId)).map((r) => {
            const item = itemsCatalog.find((it) => it.id === r.itemId);
            // Shortages are in the stock unit. The known rate fits only when the item is also bought in it.
            const sameUnit = !item?.purchaseUomId || item.purchaseUomId === r.uomId;
            const quantity = Number(r.suggestedQuantity);
            const unitPrice = sameUnit ? prefillRate(r.itemId) : 0;
            return {
              id: `new-low-stock-${r.itemId}`,
              itemId: r.itemId,
              itemCode: r.itemCode,
              itemName: r.itemName,
              uomId: r.uomId,
              uomCode: r.uomCode,
              previousRate: sameUnit ? knownPkrRate(r.itemId) : undefined,
              quantity,
              unitPrice,
              gstPercent: getDefaultPurchaseTaxRate(),
              lineTotal: quantity * unitPrice,
            };
          });
          if (!additions.length) {
            message.info(`No further low stock items to order for ${warehouse.name}.`);
            return;
          }
          setLines((current) => [...current.filter((l) => l.itemId), ...additions]);
          message.success(`${additions.length} low stock ${additions.length === 1 ? 'item' : 'items'} added. Check quantities and rates before saving.`);
        } catch (error) {
          showSaveError('Low stock items could not be loaded', error, 'Please try again.');
        }
      },
    });
  };

  // 4. Save Button Confirmation & Execution (Image media_1790357129841)
  const handleSaveClick = async () => {
    try {
      const values = await form.validateFields();
      if (lines.length === 0) {
        message.warning('Please add at least one line item');
        return;
      }

      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].itemId) {
          message.warning(`Please select a product for line #${i + 1}`);
          return;
        }
      }

      if (plannerDraft?.planner === 'pe-liner' && lines.some((line) => !(Number(line.unitPrice) > 0))) {
        message.warning('Enter an agreed unit price for each purchase order line.');
        return;
      }

      const originVal = String(values.purchaseOrigin || modalOrigin || 'LOCAL').toUpperCase() === 'IMPORT' ? 'IMPORT' : 'LOCAL';
      const currency = originVal === 'IMPORT' ? values.currencyCode : 'PKR';
      if (currency !== 'PKR' && lines.some((line) => !(Number(line.unitPrice) > 0))) {
        message.warning(`Enter the rate in ${currency} for each line.`);
        return;
      }
      const div = formDivisions.find((d) => d.id === values.divisionId);
      if (!values.divisionId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(values.divisionId))) {
        message.warning('Division is required. Please select a valid division before saving.');
        return;
      }
      const sup = suppliers.find((x) => x.id === (values.supplierId || editingItem?.supplierId));
      const wh = formWarehouses.find((w) => w.id === (values.warehouseId || selectedWarehouseId));
      setPendingPoSave({
        values,
        summary: {
          isEdit: Boolean(editingItem),
          poNumber: String(values.poCode || '').trim(),
          divisionLabel: div ? div.name : '—',
          supplierLabel: sup ? `${sup.supplierCode ? `${sup.supplierCode} — ` : ''}${sup.name}` : (editingItem?.supplier?.name || '—'),
          origin: originVal,
          currencyCode: currency,
          exchangeRate: values.exchangeRate ? Number(values.exchangeRate) : undefined,
          warehouseLabel: wh ? `${wh.warehouseCode} — ${wh.name}` : '—',
          lines: lines.map((l, idx) => {
            const it: any = itemsCatalog.find((c) => c.id === l.itemId);
            return {
              key: l.id || String(idx),
              itemCode: l.itemCode || it?.itemCode || 'ITEM',
              itemName: l.itemName || it?.name || it?.itemName || '—',
              quantity: Number(l.quantity) || 0,
              unit: l.uomCode || l.uomName || it?.uomCode || 'PCS',
              rate: Number(l.unitPrice) || 0,
              total: Number(l.lineTotal) || (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0),
            };
          }),
          subtotal,
          gstAmount,
          discountAmount,
          grandTotal,
        },
      });
    } catch {
      // form validation failed
    }
  };

  const executeSave = async (values: any) => {
    try {
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].itemId) {
          message.warning(`Please select a product for line #${i + 1}`);
          return;
        }
      }

      let targetCompanyId = plannerDraft?.companyId || editingItem?.companyId || companyId;
      if (!targetCompanyId) {
        try {
          const userStr = localStorage.getItem('erp_user');
          if (userStr) {
            const parsed = JSON.parse(userStr);
            targetCompanyId = parsed?.defaultCompanyId || parsed?.companyId;
          }
        } catch { /* ignore */ }
      }

      const selectedSupplierId = values.supplierId || editingItem?.supplierId;
      // Blank PO Number: the server generates the division-prefixed number.
      const enteredPoNumber = String(values.poCode || '').trim();
      const finalPoCode = enteredPoNumber || editingItem?.poCode || undefined;
      const selectedWh = (values.warehouseId || selectedWarehouseId || '').trim() || undefined;

      const originVal = (values.purchaseOrigin || modalOrigin || 'LOCAL').toUpperCase();
      const isImport = originVal === 'IMPORT';
      const currencyCode = isImport ? values.currencyCode : 'PKR';
      const payload: any = {
        companyId: targetCompanyId || undefined,
        divisionId: values.divisionId || undefined,
        requisitionId: linkedPrId || undefined,
        quotationId: linkedQtId || undefined,
        warehouseId: selectedWh,
        poCode: finalPoCode,
        poNumber: finalPoCode,
        supplierId: selectedSupplierId,
        orderDate: values.orderDate ? dayjs(values.orderDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
        expectedDeliveryDate: values.expectedDeliveryDate
          ? dayjs(values.expectedDeliveryDate).format('YYYY-MM-DD')
          : (isImport && values.etaDate ? dayjs(values.etaDate).format('YYYY-MM-DD') : undefined),
        paymentTerms: values.paymentTerms?.trim() || '',
        taxPercent: formTaxRate,
        discountPercent: formDiscount,
        notes: values.notes || '',
        currencyCode,
        exchangeRate: currencyCode === 'PKR' ? 1 : (Number(values.exchangeRate) || undefined),
        purchaseOrigin: originVal,
        importCargoType: isImport ? values.importCargoType : undefined,
        incoterm: isImport ? values.incoterm : undefined,
        portOfLoading: isImport ? values.portOfLoading : undefined,
        portOfDischarge: isImport ? values.portOfDischarge : undefined,
        shippingLine: isImport ? values.shippingLine : undefined,
        vesselName: isImport ? values.vesselName : undefined,
        blAwbNumber: isImport ? values.blAwbNumber : undefined,
        containerNumber: isImport ? values.containerNumber : undefined,
        lcTtNumber: isImport ? values.lcTtNumber : undefined,
        importStage: isImport ? (values.importStage || 'ORDER_PLACED') : undefined,
        productionReadyDate: isImport && values.productionReadyDate ? dayjs(values.productionReadyDate).format('YYYY-MM-DD') : undefined,
        etdDate: isImport && values.etdDate ? dayjs(values.etdDate).format('YYYY-MM-DD') : undefined,
        etaDate: isImport && values.etaDate ? dayjs(values.etaDate).format('YYYY-MM-DD') : undefined,
        lines: lines.map((l, idx) => {
          const matchedItem = itemsCatalog.find((it) => it.id === l.itemId);
          const resolvedUomId = l.uomId || matchedItem?.purchaseUomId || matchedItem?.baseUomId || undefined;
          return {
            id: (l.id && l.id.length > 20 && !l.id.includes('sample') && !l.id.startsWith('new-')) ? l.id : undefined,
            lineNumber: idx + 1,
            itemId: l.itemId,
            warehouseId: selectedWh,
            uomId: resolvedUomId,
            quantity: Number(l.quantity) || 1,
            unitPrice: Number(l.unitPrice) || 0,
            discountPercent: 0,
          };
        }),
      };

      let res: any;
      if (editingItem) {
        res = await apiService.patch(`/procurement/orders/${editingItem.id}`, payload);
      } else {
        // Another user may have converted a source since this modal opened.
        if (linkedQtId || linkedPrId) {
          const fresh = await pendingPoSources();
          setSources(fresh);
          if ((linkedQtId && !fresh.quotations.some(q => q.id === linkedQtId && quoteInDivision(q, values.divisionId)))
            || (linkedPrId && !fresh.requisitions.some(r => r.id === linkedPrId && requisitionBelongsToDivision(r, values.divisionId)))) {
            setPendingPoSave(null);
            message.warning('A linked document is no longer pending for this division. Review the order before saving.');
            return;
          }
        }
        res = await apiService.post('/procurement/orders', payload);
      }
      const savedPo = res?.data || res || {};
      const summary = pendingPoSave?.summary;

      setPendingPoSave(null);
      setModalVisible(false);
      fetchData();
      setSavedPoSuccess({
        isEdit: Boolean(editingItem),
        poNumber: savedPo.poCode || finalPoCode || '',
        details: summary ? [
          { label: 'Division', value: summary.divisionLabel },
          { label: 'Supplier', value: summary.supplierLabel },
          { label: 'Items', value: summary.lines.length },
          {
            label: 'Grand Total',
            value: `${summary.currencyCode === 'PKR' ? 'Rs' : summary.currencyCode} ${summary.grandTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          },
        ] : [],
      });
    } catch (error: any) {
      showSaveError(
        editingItem ? 'Purchase order could not be updated' : 'Purchase order could not be saved',
        error,
        'Failed to save purchase order. Please try again.',
      );
    }
  };

  const confirmPoSave = async () => {
    if (!pendingPoSave || poSaving) return;
    setPoSaving(true);
    try {
      await executeSave(pendingPoSave.values);
    } finally {
      setPoSaving(false);
    }
  };

  // 5. Approve Confirmation
  const handleApproveClick = (record: PurchaseOrder) => {
    setConfirmModal({
      open: true,
      title: 'Approve Purchase Order',
      message: `Approve purchase order ${record.poCode}? Goods are received separately through a Goods Receipt (GRN).`,
      confirmText: 'Approve PO',
      cancelText: 'Cancel',
      isDanger: false,
      onConfirm: async () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        try {
          await apiService.patch(`/procurement/orders/${record.id}/approve`);
          message.success(`Purchase order ${record.poCode} approved`);
          fetchData();
        } catch (err: any) {
          message.error(err?.response?.data?.message || err?.message || `Purchase order ${record.poCode} could not be approved`);
          fetchData();
        }
      },
    });
  };

  // Formal Purchase Order Document Print (matching reference screenshot)
  const handlePrintPO = async (record: PurchaseOrder) => {
    try {
      const res = await apiService.get<any>(`/procurement/orders/${record.id}`);
      const fullPo = res.data || res || record;
      printPurchaseOrderDocument(fullPo);
    } catch {
      printPurchaseOrderDocument(record);
    }
  };

  // Inward Delivery Gate Pass Print (for PO material arrivals)
  const handlePrintGatePass = async (record: PurchaseOrder) => {
    let po: any;
    try {
      const res = await apiService.get<any>(`/procurement/orders/${record.id}`);
      po = res?.data || res;
    } catch {
      message.error(`The gate pass of ${record.poCode} could not be prepared. Try again.`);
      return;
    }
    const poLines: any[] = po.lines || [];
    if (!poLines.length) {
      message.warning(`${record.poCode} has no items to print on a gate pass.`);
      return;
    }
    // Arrival, vehicle and driver are not known yet: the template leaves them blank for the gate.
    printGatePassDocument({
      passType: 'INWARD',
      gatePassNo: `GP-IN-${String(po.poCode || '').replace(/[^a-zA-Z0-9]/g, '')}`,
      referenceNo: po.poCode,
      partyName: po.supplier?.name || record.supplier?.name || '—',
      divisionName: resolvePoDivisionName(po, divisions),
      remarks: po.notes || '',
      items: poLines.map((line) => ({
        itemCode: line.item?.itemCode || '—',
        itemName: line.item?.name || line.description || '—',
        quantity: Number(line.quantity) || 0,
        uom: line.uom?.code || '',
      })),
    });
  };

  const handleDownloadPdf = async (record: PurchaseOrder) => {
    try {
      downloadProcurementPdf(await loadProcurementDoc('orders', record.id));
    } catch {
      message.error(`The PDF of ${record.poCode} could not be prepared. Try again.`);
    }
  };

  /** Opens a draft in the user's own mail program. Nothing is sent from here. */
  const handleEmailSupplier = (record: PurchaseOrder) => {
    const subject = `Purchase Order ${record.poCode} - ${getCompanyName()}`;
    const body = `Dear ${record.supplier?.name || 'Supplier'},\n\nPlease find our purchase order ${record.poCode} dated ${formatPoDate(record.orderDate)}.\n\nRegards,\n${getCompanyName()}`;
    window.location.href = `mailto:${record.supplier?.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };

  const sortable = (field: string) => ({ key: field, sorter: true, sortOrder: sort?.field === field ? sort.order : null });

  const columns: ColumnsType<PurchaseOrder> = [
    {
      title: 'PO Number',
      ...sortable('poCode'),
      width: 230,
      render: (_, record) => (
        <>
          <div className="po-code">{record.poCode}</div>
          {record.requisition?.requisitionCode && <div className="po-sub">From {record.requisition.requisitionCode}</div>}
        </>
      ),
    },
    {
      title: 'Supplier',
      key: 'supplier',
      width: 220,
      ellipsis: true,
      render: (_, record) => record.supplier?.name || record.supplierName || '—',
    },
    { title: 'Order Date', ...sortable('orderDate'), width: 150, render: (_, record) => formatPoDate(record.orderDate) },
    { title: 'Expected', ...sortable('expectedDeliveryDate'), width: 140, render: (_, record) => formatPoDate(record.expectedDeliveryDate) },
    {
      title: 'Origin',
      key: 'origin',
      width: 220,
      render: (_, record) => {
        if (record.purchaseOrigin !== 'IMPORT') return 'Local';
        const progress = isPoAwaitingApproval(record.status)
          ? 'Awaiting approval'
          : IMPORT_STAGES.find((s) => s.key === record.importStage)?.label || 'Order Placed';
        const revisions = Number(record.etaRevisionCount || 0);
        // The shipment stage is no longer news once everything has arrived.
        const arrived = ['FULLY_RECEIVED', 'FULLY_INVOICED', 'CLOSED', 'CANCELLED'].includes(String(record.status).toUpperCase());
        return (
          <>
            <div>Import{record.importCargoType ? ` · ${record.importCargoType.replace('_', ' ')}` : ''}</div>
            {!arrived && <div className="po-sub">
              {progress}{record.etaDate ? `, ETA ${dayjs(record.etaDate).format('DD MMM')}` : ''}{revisions ? ` (revised ${revisions}×)` : ''}
            </div>}
          </>
        );
      },
    },
    {
      title: 'Received / Ordered',
      key: 'quantity',
      width: 210,
      align: 'right',
      render: (_, record) => record.quantities?.length ? record.quantities.map((q) => {
        const percent = q.ordered > 0 ? Math.min(100, Math.round((q.received / q.ordered) * 100)) : 0;
        return (
          <div key={q.uomCode} className="po-progress">
            <div>{formatDecimal(q.received)} / <strong>{formatDecimal(q.ordered)}</strong> {q.uomCode}</div>
            <div className="po-progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}
              aria-label={`${percent}% of ${record.poCode} received${q.uomCode ? ` in ${q.uomCode}` : ''}`}>
              <span style={{ transform: `scaleX(${percent / 100})` }} />
            </div>
          </div>
        );
      }) : '—',
    },
    { title: 'Currency', key: 'currency', width: 110, align: 'center', render: (_, record) => getPoSettlement(record).currency },
    { title: 'Total', ...sortable('totalAmount'), width: 150, align: 'right', render: (_, record) => <strong>{formatMoney(record.totalAmount)}</strong> },
    { title: 'Paid', key: 'paid', width: 140, align: 'right', render: (_, record) => formatMoney(getPoSettlement(record).paid) },
    { title: 'Due', key: 'due', width: 150, align: 'right', render: (_, record) => <strong>{formatMoney(getPoSettlement(record).due)}</strong> },
    {
      title: 'Status',
      ...sortable('status'),
      width: 160,
      render: (_, record) => {
        const { label, tone } = getPoStatusMeta(record.status);
        return <span className={`po-status po-status-${tone}`}>{label}</span>;
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 180,
      render: (_, record) => {
        const status = String(record.status || 'DRAFT').toUpperCase();
        const canEdit = canUpdate && (status === 'DRAFT' || (isAdmin && status !== 'CANCELLED'));
        return (
          <div className="po-actions">
            <Tooltip title="View details">
              <Button icon={<EyeOutlined />} aria-label={`View ${record.poCode}`} onClick={() => handleOpenViewModal(record)} />
            </Tooltip>
            {(status === 'DRAFT' || status === 'SUBMITTED') && canApprove && (
              <Button size="small" type="primary" onClick={() => handleApproveClick(record)}>Approve</Button>
            )}
            {(status === 'APPROVED' || status === 'PARTIALLY_RECEIVED') && (
              <Button size="small" type="primary" onClick={() => navigate(`/procurement/receipts?poId=${record.id}`)}>Receive</Button>
            )}
            <ProcurementAdminActions
              documentLabel="Purchase order"
              code={record.poCode}
              status={status}
              endpoint={`/procurement/orders/${record.id}`}
              cancelStatuses={['DRAFT', 'SUBMITTED', 'APPROVED']}
              deleteStatuses={['DRAFT', 'CANCELLED']}
              reopenStatuses={['CANCELLED', 'CLOSED', 'FULLY_INVOICED', 'APPROVED', 'SUBMITTED']}
              canCancel={can('procurement.order.cancel')}
              canDelete={can('procurement.order.delete')}
              onDone={() => void fetchData()}
              leadingItems={[
                ...(canEdit ? [{
                  key: 'edit', icon: <EditOutlined />, label: status === 'DRAFT' ? 'Edit' : 'Edit (Administrator)',
                  onClick: () => void handleOpenEditModal(record),
                }] : []),
                ...(record.purchaseOrigin === 'IMPORT' ? [{
                  key: 'track', icon: <GlobalOutlined />, label: 'Track Shipment', onClick: () => setImportTrackPo(record),
                }] : []),
                { key: 'print', icon: <PrinterOutlined />, label: 'Print', onClick: () => void handlePrintPO(record) },
                { key: 'pdf', icon: <FilePdfOutlined />, label: 'Download PDF', onClick: () => void handleDownloadPdf(record) },
                { key: 'gatepass', icon: <SafetyCertificateOutlined />, label: 'Print Inward Gate Pass', onClick: () => void handlePrintGatePass(record) },
                {
                  key: 'whatsapp', icon: <WhatsAppOutlined />, label: 'Share on WhatsApp', disabled: waLoadingId === record.id,
                  onClick: () => void handleOpenPoWhatsApp(record),
                },
                {
                  key: 'email', icon: <MailOutlined />, disabled: !record.supplier?.email,
                  label: record.supplier?.email ? 'Email Supplier' : 'Email Supplier (no address saved)',
                  onClick: () => handleEmailSupplier(record),
                },
              ]}
            />
          </div>
        );
      },
    },
  ];

  // Register + New Purchase Order, Refresh, and Export ▾ in the top main page header
  useEffect(() => {
    const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
    setHeaderActions([
      ...(canCreate
        ? [
            {
              key: 'po-new',
              node: (
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => handleOpenCreateModal()}
                  style={{ fontWeight: 600 }}
                >
                  New Purchase Order
                </Button>
              ),
            },
          ]
        : []),
      {
        key: 'po-refresh',
        node: (
          <Button
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void fetchData()}
          >
            Refresh
          </Button>
        ),
      },
      {
        key: 'po-export',
        node: (
          <Dropdown
            disabled={total === 0 || exportingList}
            menu={{
              items: [
                {
                  key: 'print',
                  label: 'Print View',
                  icon: <PrinterOutlined />,
                  onClick: () => void handlePoListExport('print'),
                },
                {
                  key: 'pdf',
                  label: 'Export PDF',
                  icon: <FilePdfOutlined />,
                  onClick: () => void handlePoListExport('pdf'),
                },
                {
                  key: 'xlsx',
                  label: 'Export Excel',
                  icon: <FileExcelOutlined />,
                  onClick: () => void handlePoListExport('xlsx'),
                },
                {
                  key: 'csv',
                  label: 'Export CSV',
                  icon: <FileTextOutlined />,
                  onClick: () => void handlePoListExport('csv'),
                },
              ],
            }}
          >
            <Button
              icon={<DownloadOutlined />}
              loading={exportingList}
              disabled={total === 0}
            >
              Export <DownOutlined style={{ fontSize: 11 }} />
            </Button>
          </Dropdown>
        ),
      },
    ], routeTabId);
    return () => clearHeaderActions(routeTabId);
  }, [routeTabId, canCreate, loading, total, exportingList, fetchData, handleOpenCreateModal, handlePoListExport]);

  const cssVars = {
    '--po-gap': `${token.marginLG}px`, '--po-surface': token.colorBgContainer, '--po-border': token.colorBorderSecondary,
    '--po-text': token.colorText, '--po-muted': token.colorTextSecondary, '--po-track': token.colorFillSecondary,
    '--po-accent': token.colorPrimary, '--po-tint': token.colorFillAlter, '--po-small': `${token.fontSizeSM}px`,
    '--po-radius': `${token.borderRadiusLG}px`, '--po-warning': token.colorWarning, '--po-info': token.colorInfo,
    '--po-success': token.colorSuccess, '--po-error': token.colorError, '--po-neutral': token.colorTextQuaternary,
  } as React.CSSProperties;
  const draftDivisionId = draftFilters.divisionId || defaultDivisionId;
  const customDate = (field: 'dateFrom' | 'dateTo', placeholder: string) => (
    <DatePicker
      size="small"
      format="DD MMM YYYY"
      placeholder={placeholder}
      aria-label={`Order date ${placeholder.toLowerCase()}`}
      value={draftFilters[field]}
      onChange={(value) => {
        const other = field === 'dateFrom' ? draftFilters.dateTo : draftFilters.dateFrom;
        updateDraft({ [field]: value, datePreset: value || other ? 'CUSTOM' : 'ALL' });
      }}
    />
  );

  return (
    <div className="po-page" style={cssVars}>
      <PillSwitch
        label="Order stage"
        value={stage}
        options={PO_STAGES.map((s) => ({
          value: s.value,
          label: summary ? `${s.label} (${(summary.stageCounts[s.value] || 0).toLocaleString('en-US')})` : s.label,
        }))}
        onChange={(value) => { setStage(value); setPage(1); }}
      />

      <PoRegisterSummary summary={summary} divisionName={activeDivision?.name} loading={loading || divisionsLoading} />

      <div className="po-card">
        <section aria-label="Purchase order filters" className="po-toolbar">
          <FilterToolbarLead
            search={{
              value: searchDraft,
              onChange: (value) => {
                setSearchDraft(value);
                if (!value && search) { setSearch(''); setPage(1); }
              },
              onPressEnter: () => { setSearch(searchDraft.trim()); setPage(1); },
              placeholder: 'PO number or supplier, then Enter',
              ariaLabel: 'Search purchase orders by number or supplier',
              width: 300,
            }}
            toggle={{ open: showFilters, onToggle: toggleFilters, count: filterChips.length }}
            chips={filterChips}
            onRemoveChip={handleRemoveFilterChip}
            onClearAll={handleClearFilters}
            showClearAll={filterChips.length > 0 || Boolean(search)}
          />
          {showFilters && (
            <>
              <div className="po-filter-grid">
                <CardSelectDropdown
                  label="Division"
                  title="Select Division"
                  hideAllOption
                  placeholder="Select a division"
                  icon={<ApartmentOutlined />}
                  options={allowedDivisions.map((d) => ({ id: d.id, name: d.name, code: d.divisionCode || undefined }))}
                  activeId={draftDivisionId}
                  loading={divisionsLoading}
                  disabled={divisionLocked}
                  disabledReason="You have access to this division only"
                  onSelect={(id) => {
                    const supplier = suppliers.find((s) => s.id === draftFilters.supplierId);
                    updateDraft({
                      divisionId: id || defaultDivisionId,
                      supplierId: supplier && inDivision(supplier, id, divisions) ? supplier.id : undefined,
                    });
                  }}
                  badgeBg={token.colorPrimaryBg}
                  badgeColor={token.colorPrimaryText}
                />
                <CardSelectDropdown
                  label="Supplier"
                  title="Select Supplier"
                  allLabel="All Suppliers"
                  icon={<CarOutlined />}
                  options={suppliers.filter((s) => inDivision(s, draftDivisionId, divisions)).map((s) => ({ id: s.id, name: s.name, code: s.supplierCode }))}
                  activeId={draftFilters.supplierId}
                  onSelect={(id) => updateDraft({ supplierId: id || undefined })}
                  badgeBg={token.colorPrimaryBg}
                  badgeColor={token.colorPrimaryText}
                />
                <CardSelectDropdown
                  label="Origin"
                  title="Select Purchase Origin"
                  allLabel="Local and Import"
                  icon={<GlobalOutlined />}
                  options={[{ id: 'LOCAL', name: 'Local' }, { id: 'IMPORT', name: 'Import' }]}
                  activeId={draftFilters.origin}
                  onSelect={(id) => updateDraft({ origin: (id as 'LOCAL' | 'IMPORT') || undefined })}
                  badgeBg={token.colorPrimaryBg}
                  badgeColor={token.colorPrimaryText}
                />
                <CardSelectDropdown
                  label="Payment"
                  title="Select Payment Status"
                  allLabel="Any Payment Status"
                  icon={<WalletOutlined />}
                  options={PO_PAYMENTS}
                  activeId={draftFilters.payment}
                  onSelect={(id) => updateDraft({ payment: (id as PoPayment) || undefined })}
                  badgeBg={token.colorPrimaryBg}
                  badgeColor={token.colorPrimaryText}
                />
                <CardSelectDropdown
                  label="Order Date"
                  title="Select Date Range"
                  allLabel="All Dates"
                  icon={<CalendarOutlined />}
                  options={PO_DATE_PRESETS}
                  activeId={draftFilters.datePreset === 'ALL' ? undefined : draftFilters.datePreset}
                  onSelect={(id) => {
                    const datePreset = (id as PoDatePreset) || 'ALL';
                    updateDraft(datePreset === 'CUSTOM' ? { datePreset } : { datePreset, ...presetRange(datePreset) });
                  }}
                  badgeBg={token.colorPrimaryBg}
                  badgeColor={token.colorPrimaryText}
                />
                {draftFilters.datePreset === 'CUSTOM' && (
                  <div className="po-date-range">{customDate('dateFrom', 'From')}{customDate('dateTo', 'To')}</div>
                )}
              </div>
              <div className="po-filter-actions">
                <Button icon={<ClearOutlined />} onClick={handleClearFilters}>Clear Filters</Button>
                <Button type="primary" onClick={applyFilters}>Apply Filters</Button>
              </div>
            </>
          )}
        </section>

        <Table
          columns={columns}
          dataSource={data}
          rowKey="id"
          loading={loading || divisionsLoading}
          scroll={{ x: 2020 }}
          className="po-table"
          locale={{ emptyText: filterChips.length || search || stage !== 'ALL' ? 'No purchase orders match these filters' : 'No purchase orders in this division yet' }}
          expandable={{
            columnWidth: 48,
            expandIcon: diagonalExpandIcon,
            expandedRowRender: (record) => <PoFulfillmentLedger poId={record.id} poCode={record.poCode} />,
          }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: [10, 25, 50, 100],
            showTotal: (count, range) => `${range[0]} to ${range[1]} of ${count.toLocaleString('en-US')} orders`,
          }}
          onChange={(pagination, _filters, sorter, extra) => {
            if (extra.action === 'sort') {
              const next = Array.isArray(sorter) ? sorter[0] : sorter;
              setSort(next?.order ? { field: String(next.columnKey), order: next.order } : null);
              setPage(1);
              return;
            }
            const size = pagination.pageSize || pageSize;
            setPage(size === pageSize ? pagination.current || 1 : 1);
            setPageSize(size);
          }}
        />
      </div>

      {/* 5. Create / Edit Purchase Order sheet */}
      <EngineeringSheetModal
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={1160}
        height={800}
        title={<PurchaseOrderSheetTitle form={form} editing={Boolean(editingItem)} />}
        minimizedTitle="Purchase Order"
        footer={[
          <Button key="clear" type="text" onClick={handleClearFormClick}>Clear Form</Button>,
          <SheetCancelButton key="cancel" />,
          <Button key="save" type="primary" onClick={handleSaveClick} style={{ fontWeight: 600 }}>
            {editingItem ? 'Update Purchase Order' : 'Save Purchase Order'}
          </Button>,
        ]}
        destroyOnHidden
      >
        <PurchaseOrderSheetForm
          form={form}
          active={modalVisible}
          editing={Boolean(editingItem)}
          override={Boolean(editingItem) && String(editingItem?.status || 'DRAFT').toUpperCase() !== 'DRAFT'}
          onValuesChange={(changed) => {
            if (!('divisionId' in changed)) return;
            const nextDivId = changed.divisionId as string | undefined;
            void suggestPoNumber(nextDivId);
            alignWarehouse(nextDivId);
            referenceRequest.current++;
            const supplier = suppliers.find(s => s.id === form.getFieldValue('supplierId'));
            if (!inDivision(supplier, nextDivId, formDivisions)) form.setFieldValue('supplierId', undefined);
            const quote = quotationsList.find(q => q.id === linkedQtId);
            if (quote && !quoteInDivision(quote, nextDivId)) setLinkedQtId(undefined);
            if (nextDivId && nextDivId !== watchedDivisionId) {
              setLines(current => current.filter(line => {
                const item = itemsCatalog.find(it => it.id === line.itemId);
                return !line.itemId || inDivision(item || line, nextDivId, formDivisions);
              }));
            }
            const linkedPr = requisitionsList.find((r) => r.id === linkedPrId);
            if (linkedPr && !requisitionBelongsToDivision(linkedPr, nextDivId)) setLinkedPrId(undefined);
          }}
          numberLoading={poNumberSuggesting}
          onNumberInput={(value) => {
            poNumberEditedRef.current = Boolean(value.trim());
            if (!poNumberEditedRef.current && !editingItem) void suggestPoNumber(form.getFieldValue('divisionId'));
          }}
          divisions={formDivisions}
          defaultDivisionId={activeDivisionId || formDivisions[0]?.id || ''}
          suppliers={suppliers.filter(s => inDivision(s, watchedDivisionId, formDivisions)).map((s) => ({ value: s.id, label: `${s.supplierCode} · ${s.name}` }))}
          warehouses={filteredWarehouses.map((w) => ({ value: w.id, label: warehouseLabel(w) }))}
          warehouseName={(id) => {
            const saved = formWarehouses.find((w) => w.id === id);
            return saved && warehouseLabel(saved);
          }}
          quotationId={linkedQtId}
          quotations={quotationsList.filter(q => quoteInDivision(q, watchedDivisionId)).map((q) => ({
            value: q.id,
            label: `${q.quotationCode} · ${q.supplier?.name || q.supplierName || 'Supplier'} · PKR ${formatDecimal(q.totalAmount || 0)} (${q.status})`,
          }))}
          onQuotation={handleQuotationSelect}
          requisitions={filteredRequisitions.map((r) => ({
            value: r.id,
            label: `${r.requisitionCode}${r.title ? ` · ${r.title}` : ''} (${r.status})`,
          }))}
          requisitionId={linkedPrId}
          onRequisition={handleRequisitionSelect}
          origin={modalOrigin}
          onOrigin={(next) => {
            setModalOrigin(next);
            // An import must state its currency; local is always PKR.
            const currency = next === 'IMPORT' ? undefined : 'PKR';
            form.setFieldsValue({ currencyCode: currency, exchangeRate: undefined });
            setLines((current) => repriceLines(current, currency));
          }}
          onCurrency={(next) => {
            form.setFieldsValue({ exchangeRate: undefined });
            setLines((current) => repriceLines(current, next));
          }}
          importStages={IMPORT_STAGES.map((s) => ({ value: s.key, label: s.label }))}
          onDiscount={setFormDiscount}
          taxRate={formTaxRate}
          onTaxRate={setFormTaxRate}
          lines={lines}
          products={productOptions}
          minQuantity={plannerDraft ? 0.01 : 1}
          onLine={handleLineChange}
          onAddLine={handleAddLine}
          onRemoveLine={handleRemoveLine}
          onFillLowStock={handleFillLowStockClick}
          onScan={handleScanSku}
          currency={orderCurrency}
          rateHint={foreignRateHint}
          totals={{ subtotal, tax: gstAmount, discount: discountAmount, grand: grandTotal }}
        />
      </EngineeringSheetModal>

      {/* 6. View Purchase Order Details Modal (Draggable, Resizable, Minimizable, Maximizable) */}
      <DraggableResizableModal
        open={viewModalVisible}
        onCancel={() => setViewModalVisible(false)}
        footer={[
          <Button key="close" onClick={() => setViewModalVisible(false)}>
            Close
          </Button>,
          <Button
            key="print"
            type="primary"
            icon={<PrinterOutlined />}
            onClick={() => viewingItem && handlePrintPO(viewingItem)}
          >
            Print
          </Button>,
          <Button
            key="gatePass"
            icon={<SafetyCertificateOutlined />}
            onClick={() => viewingItem && handlePrintGatePass(viewingItem)}
          >
            Print Inward Gate Pass
          </Button>,
        ]}
        width={780}
        height={580}
        title={
          <span>Purchase order {viewingItem?.poCode}</span>
        }
      >
        {viewingItem && (
          <div className="po-view" style={cssVars}>
            <Descriptions
              size="small"
              column={{ xs: 1, sm: 2 }}
              items={[
                { key: 'supplier', label: 'Supplier', children: viewingItem.supplier?.name || viewingItem.supplierName || '—' },
                { key: 'status', label: 'Status', children: getPoStatusMeta(viewingItem.status).label },
                { key: 'date', label: 'Order date', children: formatPoDate(viewingItem.orderDate) },
                { key: 'expected', label: 'Expected', children: formatPoDate(viewingItem.expectedDeliveryDate) },
                { key: 'division', label: 'Division', children: resolvePoDivisionName(viewingItem, divisions) },
                { key: 'warehouse', label: 'Warehouse', children: viewingItem.warehouse?.name || '—' },
                { key: 'raised', label: 'Raised by', children: viewingItem.createdByName || '—' },
                { key: 'terms', label: 'Payment terms', children: viewingItem.paymentTerms || '—' },
                ...([
                  ['Subtotal', viewingItem.subtotal], ['GST', viewingItem.taxAmount],
                  ...(Number(viewingItem.discountAmount) ? [['Discount', viewingItem.discountAmount]] : []),
                  ...(Number(viewingItem.shippingCost) ? [['Shipping', viewingItem.shippingCost]] : []),
                  ['Total', viewingItem.totalAmount],
                  ['Paid', getPoSettlement(viewingItem).paid], ['Due', getPoSettlement(viewingItem).due],
                ] as Array<[string, unknown]>).map(([label, amount]) => ({
                  key: label, label, children: `${viewingItem.currencyCode || 'PKR'} ${formatMoney(amount)}`,
                })),
                ...(viewingItem.currencyCode && viewingItem.currencyCode !== 'PKR' ? [{
                  key: 'rate', label: 'Exchange rate',
                  children: viewingItem.exchangeRate ? `1 ${viewingItem.currencyCode} = PKR ${formatDecimal(viewingItem.exchangeRate)}` : 'Not set',
                }] : []),
                { key: 'notes', label: 'Notes', span: 'filled' as const, children: viewingItem.notes || '—' },
              ]}
            />
            <PoFulfillmentLedger poId={viewingItem.id} poCode={viewingItem.poCode} />
          </div>
        )}
      </DraggableResizableModal>

      {/* 7. Global Confirmation Dialog (Required for EVERY button click!) */}
      <Modal
        open={confirmModal.open}
        closable={false}
        footer={null}
        centered
        width={420}
        zIndex={2500}
        wrapClassName="po-confirm-dialog-wrap"
      >
        <div className="po-confirm-title">
          {confirmModal.isDanger ? (
            <WarningOutlined style={{ color: token.colorError, fontSize: 20 }} />
          ) : (
            <InfoCircleOutlined style={{ color: token.colorInfo, fontSize: 20 }} />
          )}
          <span>{confirmModal.title}</span>
        </div>
        <div className="po-confirm-text">{confirmModal.message}</div>
        <div className="po-confirm-actions">
          <Button onClick={() => setConfirmModal((prev) => ({ ...prev, open: false }))}>
            {confirmModal.cancelText || 'Cancel'}
          </Button>
          <Button
            type="primary"
            danger={confirmModal.isDanger}
            onClick={confirmModal.onConfirm}
          >
            {confirmModal.confirmText || 'Confirm'}
          </Button>
        </div>
      </Modal>

      {/* Centered pre-save summary and auto-closing (2.2 s) branded success pop-up */}
      <PoSaveConfirmSummary
        summary={pendingPoSave?.summary || null}
        saving={poSaving}
        onCancel={() => setPendingPoSave(null)}
        onConfirm={() => void confirmPoSave()}
      />
      <ProcurementSaveSuccess
        open={Boolean(savedPoSuccess)}
        onClose={closePoSuccess}
        title={savedPoSuccess?.isEdit ? 'Purchase Order Updated Successfully' : 'Purchase Order Saved Successfully'}
        referenceLabel="PO #"
        referenceNumber={savedPoSuccess?.poNumber || ''}
        details={savedPoSuccess?.details || []}
      />

      <PoImportTrackingModal
        open={!!importTrackPo}
        po={importTrackPo}
        onClose={() => setImportTrackPo(null)}
        onUpdated={() => fetchData()}
      />

      {/* Centered Purchase Order WhatsApp Preview & Rate Toggle Modal */}
      <Modal
        centered
        open={Boolean(waPreviewPo)}
        onCancel={() => setWaPreviewPo(null)}
        width={580}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <WhatsAppOutlined style={{ color: token.colorSuccess, fontSize: 18 }} />
            <span style={{ fontWeight: 700, color: token.colorText }}>
              Share Purchase Order on WhatsApp
            </span>
          </div>
        }
        footer={[
          <Button key="cancel" onClick={() => setWaPreviewPo(null)}>
            Cancel
          </Button>,
          <Button
            key="send"
            type="primary"
            icon={<WhatsAppOutlined />}
            onClick={() => {
              if (!waPreviewPo) return;
              try {
                navigator.clipboard?.writeText(poWhatsAppPreviewText).catch(() => undefined);
              } catch {
                /* ignore */
              }
              window.open(
                buildWhatsAppShareUrl(poWhatsAppPreviewText, waPreviewPo.phone),
                '_blank',
                'noopener,noreferrer',
              );
              setWaPreviewPo(null);
            }}
            style={{
              backgroundColor: token.colorSuccess,
              borderColor: token.colorSuccess,
              color: token.colorTextLightSolid,
              fontWeight: 600,
            }}
          >
            Send to WhatsApp
          </Button>,
        ]}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          <Checkbox
            checked={waIncludeRates}
            onChange={(e) => setWaIncludeRates(e.target.checked)}
            style={{ fontWeight: 600 }}
          >
            Include Unit Rates &amp; Total Amount
          </Checkbox>
          <pre
            style={{
              margin: 0,
              padding: '12px 14px',
              borderRadius: 8,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
              color: token.colorText,
              fontSize: 12.5,
              lineHeight: 1.5,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 360,
              overflowY: 'auto',
              fontFamily: 'inherit',
            }}
          >
            {poWhatsAppPreviewText}
          </pre>
        </div>
      </Modal>
    </div>
  );
};

export default PurchaseOrderManagement;
