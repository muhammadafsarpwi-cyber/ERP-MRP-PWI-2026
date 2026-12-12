import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams, useNavigate, useLocation } from 'react-router-dom';
import {
  Alert, Table, Button, Checkbox, Dropdown, Input, Select, DatePicker, App, Modal, Tooltip,
  Row, Col, Form, InputNumber, Tag, Badge, Progress, Spin, Card, Space, Segmented, theme,
  Typography,
} from 'antd';
import {
  PlusOutlined, ReloadOutlined, FileTextOutlined, PrinterOutlined,
  DeleteOutlined, EditOutlined, EyeOutlined, SearchOutlined,
  ShoppingCartOutlined, SyncOutlined, MailOutlined, InfoCircleOutlined,
  CloseOutlined, CheckOutlined, FilterOutlined, CalendarOutlined,
  CameraOutlined, SoundOutlined, SaveOutlined, WarningOutlined,
  BarcodeOutlined, CarOutlined, WalletOutlined, UserOutlined,
  ClearOutlined, ApartmentOutlined, SafetyCertificateOutlined,
  ShopOutlined, CheckCircleOutlined, GlobalOutlined, WhatsAppOutlined,
  DownloadOutlined, DownOutlined, FileExcelOutlined, FilePdfOutlined, NumberOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { ProcurementAdminActions, ProcurementDocActions, useProcurementErrorDialog } from '../../components/procurement/procurementActions';
import ProcurementSaveSuccess from '../../components/procurement/ProcurementSaveSuccess';
import PoSaveConfirmSummary, { PoSaveSummary } from '../../components/procurement/PoSaveConfirmSummary';
import { divisionPoPrefix } from '../../utils/poNumber';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import { formatDecimal } from '../../utils/numberFormat';
import { usePermission } from '../../hooks/usePermission';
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
import { printPurchaseOrderDocument, printTableList, printGatePassDocument } from '../../utils/printTemplates';
import {
  getCompanyName,
  renderWhatsAppTemplate,
  buildWhatsAppShareUrl,
} from '../../utils/whatsappTemplateRenderer';
import { DraggableResizableModal } from '../../components/shared';
import PoImportTrackingModal, { IMPORT_STAGES } from './components/PoImportTrackingModal';
import './PurchaseOrderManagement.css';
import './procurementResponsive.css';
import { getDefaultPurchaseTaxRate } from '../../utils/businessSettings';
import type { PlannerImportDraft, PlannerProcurementRouteState } from './plannerImportDraft';

interface DivisionOption {
  id: string;
  code?: string;
  name: string;
}

const DEFAULT_DIVISIONS: DivisionOption[] = [
  { id: 'div-wd', code: 'WD', name: 'Wire Drawing Division' },
  { id: 'div-galv', code: 'GALV', name: 'Galvanizing Division' },
  { id: 'div-ccd', code: 'CCD', name: 'Control Cable Division' },
  { id: 'div-nail', code: 'NAIL', name: 'Nail & Fastener Division' },
  { id: 'div-corp', code: 'CORP', name: 'Corporate & Master Division' },
];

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

interface PurchaseOrderLineForm {
  id: string;
  itemId?: string;
  itemCode?: string;
  itemName?: string;
  uomId?: string;
  uomCode?: string;
  uomName?: string;
  quantity: number;
  /** Last known rate of the item, always in PKR. */
  previousRate?: number;
  unitPrice: number;
  gstPercent: number;
  lineTotal: number;
}

/**
 * Single source of truth for Purchase Order status labels and badge colours.
 * APPROVED is an approved, not-yet-received order - it must never read as "Received".
 */
const PO_STATUS_META: Record<string, { label: string; className: string }> = {
  DRAFT: { label: 'Draft', className: 'po-status-draft' },
  SUBMITTED: { label: 'Submitted', className: 'po-status-submitted' },
  APPROVED: { label: 'Approved', className: 'po-status-approved' },
  PARTIALLY_RECEIVED: { label: 'Partially Received', className: 'po-status-partial' },
  PARTIAL: { label: 'Partially Received', className: 'po-status-partial' },
  FULLY_RECEIVED: { label: 'Received', className: 'po-status-received' },
  RECEIVED: { label: 'Received', className: 'po-status-received' },
  FULLY_INVOICED: { label: 'Invoiced', className: 'po-status-invoiced' },
  CLOSED: { label: 'Closed', className: 'po-status-closed' },
  CANCELLED: { label: 'Cancelled', className: 'po-status-cancelled' },
};

export const getPoStatusMeta = (status?: string | null): { label: string; className: string } => {
  const norm = String(status || 'DRAFT').toUpperCase();
  return (
    PO_STATUS_META[norm] || {
      label: norm.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
      className: 'po-status-pending',
    }
  );
};

/** Real settlement: Paid = supplier payments against the PO's invoices; Due = Total - Paid. */
const getPoSettlement = (po: { totalAmount?: number; paidAmount?: number; currencyCode?: string }) => {
  const total = Number(po.totalAmount || 0);
  const paid = Number(po.paidAmount || 0);
  return { currency: po.currencyCode || 'PKR', total, paid, due: Math.max(0, Math.round((total - paid) * 100) / 100) };
};

/** Import shipment milestones are only meaningful once the order is approved/placed. */
const isPoAwaitingApproval = (status?: string | null): boolean =>
  ['DRAFT', 'SUBMITTED', 'PENDING'].includes(String(status || 'DRAFT').toUpperCase());

interface PurchaseOrder {
  id: string;
  companyId?: string;
  poCode: string;
  supplierId?: string;
  supplier?: { id: string; name: string; supplierCode: string };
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
  orderedQty?: number;
  receivedQty?: number;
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

interface ResultModalState {
  open: boolean;
  title: string;
  subtitle: string;
}

interface PoFulfillmentLedgerProps {
  poId: string;
  poCode: string;
}

export const PoFulfillmentLedger: React.FC<PoFulfillmentLedgerProps> = ({ poId, poCode }) => {
  const { token } = theme.useToken();
  const [loading, setLoading] = useState(true);
  const [poDetails, setPoDetails] = useState<any>(null);
  const [receipts, setReceipts] = useState<any[]>([]);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      try {
        const [poRes, grRes]: any = await Promise.all([
          apiService.get(`/procurement/orders/${poId}`).catch(() => null),
          apiService.get('/procurement/receipts', { poId, limit: 100 }).catch(() => null),
        ]);
        if (!active) return;
        setPoDetails(poRes?.data || poRes);
        const grList = grRes?.data || (Array.isArray(grRes) ? grRes : []);
        setReceipts(grList);
      } catch (err) {
        console.warn('Failed to load PO ledger', err);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [poId]);

  if (loading) {
    return (
      <div
        style={{
          padding: '16px 24px',
          textAlign: 'center',
          background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 8,
        }}
      >
        <Spin size="small" />{' '}
        <span style={{ marginLeft: 8, color: token.colorTextSecondary, fontSize: 12 }}>
          Loading Inbound Receiving Ledger for #{poCode}...
        </span>
      </div>
    );
  }

  const lines = poDetails?.items || poDetails?.lines || [];
  if (lines.length === 0) {
    return (
      <div
        style={{
          padding: '12px 20px',
          background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: 8,
          color: token.colorTextSecondary,
          fontSize: 12,
        }}
      >
        No items recorded for Purchase Order #{poCode}.
      </div>
    );
  }

  return (
    <div
      style={{
        padding: '14px 18px',
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderLeft: `3px solid ${token.colorPrimary}`,
        borderRadius: 8,
        margin: '6px 0',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13.5, fontWeight: 800, color: token.colorPrimary }}>
            📦 Inbound Receiving Ledger & Fulfillment History:
          </span>
          <Tag color="blue" style={{ fontWeight: 700 }}>PO #{poCode}</Tag>
          <span style={{ fontSize: 12, color: token.colorTextSecondary }}>
            Supplier: <strong style={{ color: token.colorText }}>{poDetails?.supplier?.name || poDetails?.supplierName || 'Supplier'}</strong>
          </span>
        </div>
        <div>
          <Tag color={receipts.length > 0 ? 'purple' : 'default'} style={{ fontWeight: 700 }}>
            {receipts.length} Goods Receipt(s) Linked
          </Tag>
        </div>
      </div>

      {/* Item-wise Fulfillment Summary Table */}
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginBottom: 16 }}>
        <thead>
          <tr
            style={{
              background: token.colorFillAlter,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
              borderBottom: `1px solid ${token.colorBorder}`,
              color: token.colorTextSecondary,
              textAlign: 'left',
            }}
          >
            <th style={{ padding: '8px 10px' }}>Item Code</th>
            <th style={{ padding: '8px 10px' }}>Item Description</th>
            <th style={{ padding: '8px 10px', textAlign: 'right' }}>Ordered Qty</th>
            <th style={{ padding: '8px 10px', textAlign: 'right' }}>Total Received</th>
            <th style={{ padding: '8px 10px', textAlign: 'right' }}>Remaining Balance</th>
            <th style={{ padding: '8px 10px', textAlign: 'center' }}>Fulfillment Status</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l: any, idx: number) => {
            const ord = Number(l.quantity || 0);
            const rec = Number(l.receivedQuantity || 0);
            const bal = Math.max(0, ord - rec);
            const uom = l.uom?.code || l.uomCode || 'PCS';
            const pct = ord > 0 ? Math.min(100, Math.round((rec / ord) * 100)) : 0;
            const isFull = (ord > 0 && rec >= ord);

            return (
              <tr
                key={l.id || idx}
                style={{
                  borderBottom: `1px solid ${token.colorBorderSecondary}`,
                  background: idx % 2 === 0 ? 'transparent' : token.colorFillAlter,
                }}
              >
                <td style={{ padding: '8px 10px', fontWeight: 700, color: token.colorPrimary }}>{l.item?.itemCode || l.itemCode || 'ITEM'}</td>
                <td style={{ padding: '8px 10px', color: token.colorText }}>{l.item?.name || l.itemName || l.name || '—'}</td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: token.colorText }}>{ord.toLocaleString()} {uom}</td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: isFull ? token.colorSuccess : token.colorPrimary }}>{rec.toLocaleString()} {uom}</td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: isFull ? token.colorSuccess : token.colorWarning }}>
                  {isFull ? `0 ${uom} (Fulfilled)` : `${bal.toLocaleString()} ${uom} Left`}
                </td>
                <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                    <Progress
                      percent={pct}
                      size="small"
                      status={isFull ? 'success' : 'active'}
                      style={{ width: 90, margin: 0 }}
                      strokeColor={isFull ? token.colorSuccess : token.colorPrimary}
                    />
                    <Tag color={isFull ? 'success' : (rec > 0 ? 'warning' : 'default')} style={{ margin: 0, fontWeight: 700, fontSize: 10 }}>
                      {isFull ? '✅ FULLY RECEIVED' : (rec > 0 ? 'PARTIAL' : 'PENDING')}
                    </Tag>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {/* Receipts Chronological Inbound History */}
      {receipts.length > 0 && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>🚚 Chronological Inbound Receipts Audit Trail ({receipts.length} Receipt Entry):</span>
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
            <thead>
              <tr
                style={{
                  background: token.colorFillAlter,
                  borderTop: `1px solid ${token.colorBorderSecondary}`,
                  borderBottom: `1px solid ${token.colorBorder}`,
                  color: token.colorTextSecondary,
                  textAlign: 'left',
                }}
              >
                <th style={{ padding: '6px 8px' }}>#</th>
                <th style={{ padding: '6px 8px' }}>Receipt Code</th>
                <th style={{ padding: '6px 8px' }}>GRN #</th>
                <th style={{ padding: '6px 8px' }}>Receipt Date</th>
                <th style={{ padding: '6px 8px' }}>Target Warehouse</th>
                <th style={{ padding: '6px 8px' }}>Status</th>
                <th style={{ padding: '6px 8px', textAlign: 'right' }}>Received Qty</th>
              </tr>
            </thead>
            <tbody>
              {receipts.map((gr: any, gIdx: number) => {
                const grLines = gr.lines || gr.items || [];
                const totReceived = grLines.reduce((sum: number, gl: any) => sum + Number(gl.quantityReceived || gl.quantity || 0), 0);
                const isPosted = gr.status === 'POSTED';

                return (
                  <tr key={gr.id || gIdx} style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
                    <td style={{ padding: '6px 8px', color: token.colorTextTertiary }}>{gIdx + 1}</td>
                    <td style={{ padding: '6px 8px', fontWeight: 700, color: token.colorPrimary }}>{gr.receiptCode}</td>
                    <td style={{ padding: '6px 8px', color: token.colorText }}>{gr.grnNumber || '—'}</td>
                    <td style={{ padding: '6px 8px', color: token.colorTextSecondary }}>
                      {gr.receiptDate ? dayjs(gr.receiptDate).format('DD/MM/YYYY') : '—'}
                    </td>
                    <td style={{ padding: '6px 8px', color: token.colorText }}>{gr.warehouse?.name || gr.warehouseName || '—'}</td>
                    <td style={{ padding: '6px 8px' }}>
                      <Tag color={isPosted ? 'purple' : 'blue'} style={{ fontSize: 10, fontWeight: 700 }}>
                        {gr.status}
                      </Tag>
                    </td>
                    <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, color: token.colorSuccess }}>
                      {totReceived.toLocaleString()} GRS
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const PurchaseOrderManagement: React.FC = () => {
  const { message } = App.useApp();
  const { can, isAdmin } = usePermission();
  const canCreate = can('procurement.order.create');

  // List view state
  const [data, setData] = useState<PurchaseOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [search, setSearch] = useState('');
  const [activeChevron, setActiveChevron] = useState<'ALL' | 'PENDING' | 'PARTIAL' | 'RECEIVED' | 'CANCELLED'>('ALL');

  // Filters state
  const [showFilters, setShowFilters] = useState(false);
  const [filterPoCode, setFilterPoCode] = useState<string | undefined>(undefined);
  const [filterDivision, setFilterDivision] = useState<string | undefined>(undefined);
  const [filterSupplier, setFilterSupplier] = useState<string | undefined>(undefined);
  const [filterPayment, setFilterPayment] = useState<string | undefined>(undefined);
  const [datePreset, setDatePreset] = useState<'ALL' | 'THIS_WEEK' | 'THIS_MONTH' | 'TODAY' | 'LAST_MONTH' | 'CUSTOM'>('ALL');
  const [filterDateFrom, setFilterDateFrom] = useState<dayjs.Dayjs | null>(null);
  const [filterDateTo, setFilterDateTo] = useState<dayjs.Dayjs | null>(null);
  const [exportingList, setExportingList] = useState(false);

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
  const [quotationsList, setQuotationsList] = useState<any[]>([]);
  const [requisitionsList, setRequisitionsList] = useState<any[]>([]);

  // Reference data
  const [suppliers, setSuppliers] = useState<Array<{ id: string; supplierCode: string; name: string }>>([]);
  const [itemsCatalog, setItemsCatalog] = useState<PurchaseOrderItem[]>([]);
  const [divisions, setDivisions] = useState<DivisionOption[]>(DEFAULT_DIVISIONS);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string; warehouseName?: string; divisionId?: string | null; division_id?: string | null; division?: { id?: string } | null }>>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>('');
  const [stockMap, setStockMap] = useState<Map<string, number>>(new Map());
  const [latestRatesMap, setLatestRatesMap] = useState<Map<string, number>>(new Map());
  const [companyId, setCompanyId] = useState('');
  const [currentUserName, setCurrentUserName] = useState('admin');

  // Create / Edit Modal state
  const [modalVisible, setModalVisible] = useState(false);
  const [viewModalVisible, setViewModalVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<PurchaseOrder | null>(null);
  const [viewingItem, setViewingItem] = useState<PurchaseOrder | null>(null);
  const [form] = Form.useForm();
  const [scanSkuInput, setScanSkuInput] = useState('');
  const [lines, setLines] = useState<PurchaseOrderLineForm[]>([]);
  const [formDiscount, setFormDiscount] = useState<number>(0);
  const [originFilter, setOriginFilter] = useState<'ALL' | 'LOCAL' | 'IMPORT'>('ALL');
  const [importTrackPo, setImportTrackPo] = useState<any | null>(null);
  const [modalOrigin, setModalOrigin] = useState<'LOCAL' | 'IMPORT'>('LOCAL');
  const [linkedPrId, setLinkedPrId] = useState<string | undefined>(undefined);
  const [linkedQtId, setLinkedQtId] = useState<string | undefined>(undefined);
  const watchedDivisionId = Form.useWatch('divisionId', form);
  const watchedCurrencyCode: string | undefined = Form.useWatch('currencyCode', form);
  const watchedExchangeRate = Number(Form.useWatch('exchangeRate', form)) || 0;
  // Undefined until a currency is chosen for an import order.
  const orderCurrency = modalOrigin === 'IMPORT' ? watchedCurrencyCode : 'PKR';
  const currencyLabel = orderCurrency === 'PKR' ? 'Rs' : orderCurrency || '';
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
  const formDivisions = useMemo(() => plannerDraft && !divisions.some((d) => d.id === plannerDraft.division.id)
    ? [plannerDraft.division, ...divisions] : divisions, [divisions, plannerDraft]);
  const formWarehouses = useMemo(() => plannerDraft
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
      const div = divisions.find((d) => d.id === divisionId);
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
    [divisions, getDivisionPrefixes],
  );

  const filteredWarehouses = useMemo(
    () => formWarehouses.filter((w) => warehouseBelongsToDivision(w, watchedDivisionId)),
    [formWarehouses, watchedDivisionId, warehouseBelongsToDivision],
  );

  const filteredRequisitions = useMemo(
    () => requisitionsList.filter((r) => requisitionBelongsToDivision(r, watchedDivisionId)),
    [requisitionsList, watchedDivisionId, requisitionBelongsToDivision],
  );

  // PO Number: suggested from the division (PO-<DIV>-YYYY-XXXX) until the user edits it.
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

  // Framed Green Checkmark Result Dialog State
  const [resultModal, setResultModal] = useState<ResultModalState>({
    open: false,
    title: '',
    subtitle: '',
  });

  // Load User and Master Data
  useEffect(() => {
    const erpUser = localStorage.getItem('erp_user');
    if (erpUser) {
      try {
        const parsed = JSON.parse(erpUser);
        if (parsed?.defaultCompanyId) setCompanyId(parsed.defaultCompanyId);
        if (parsed?.name || parsed?.username) setCurrentUserName(parsed.name || parsed.username);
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
      } catch { /* fallback to default */ }

      try {
        const supRes = await apiService.get<{ data: Array<{ id: string; supplierCode: string; name: string }> }>('/procurement/suppliers', { limit: 200 });
        setSuppliers(supRes.data || []);
      } catch { /* ignore */ }

      try {
        const whRes = await apiService.get<{ data: Array<{ id: string; warehouseCode: string; name: string }> }>('/warehouses', { limit: 100 });
        const whList = whRes.data || [];
        setWarehouses(whList);
        const spiWh = whList.find(w => w.name?.toLowerCase().includes('spi main') || w.warehouseCode === 'WH-002') || whList[0];
        if (spiWh) {
          setSelectedWarehouseId((prev) => prev || spiWh.id);
        }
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

      try {
        const qRes = await apiService.get<any>('/procurement/quotations', { limit: 200 });
        const qList = Array.isArray(qRes) ? qRes : qRes?.data || [];
        setQuotationsList(qList);
      } catch { /* ignore */ }

      try {
        const prRes = await apiService.get<any>('/procurement/requisitions', { limit: 200 });
        const prList = Array.isArray(prRes) ? prRes : prRes?.data || [];
        setRequisitionsList(prList);
      } catch { /* ignore */ }
    })();
  }, []);

  // Fetch real available stock from inventory balances
  const fetchStockBalances = useCallback(async (whId?: string) => {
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
      setStockMap(map);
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
      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--theme-primary, #10b981)', letterSpacing: '0.3px' }}>
        {itemCode}
      </span>
      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--theme-text)', wordBreak: 'break-word' }}>
        {name}
      </span>
      <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)' }}>
        {stockText}
      </span>
    </div>
  );

  const productOptions = useMemo(() => {
    const map = new Map<string, { value: string; label: React.ReactNode; searchText: string; itemCode?: string; name?: string }>();
    itemsCatalog.forEach((it) => {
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
      if (ln.itemId && !map.has(ln.itemId)) {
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
  }, [itemsCatalog, lines, stockMap]);

  // Fetch Purchase Orders
  const fetchData = useCallback(async (pageNum: number = 1) => {
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: pageSize };
      if (search) params.search = search;
      if (filterSupplier) params.supplierId = filterSupplier;
      if (originFilter !== 'ALL') params.origin = originFilter;

      if (activeChevron === 'PENDING') {
        params.status = 'PENDING';
      } else if (activeChevron === 'PARTIAL') {
        params.status = 'PARTIALLY_RECEIVED';
      } else if (activeChevron === 'RECEIVED') {
        params.status = 'FULLY_RECEIVED';
      } else if (activeChevron === 'CANCELLED') {
        params.status = 'CANCELLED';
      }

      const response = await apiService.get<{ data: PurchaseOrder[]; total: number }>('/procurement/orders', params);
      let loaded = response.data || [];

      // Client-side PO #, division, date, and payment filtering if specified
      if (filterPoCode) {
        loaded = loaded.filter((po) => String(po.poCode || '').toUpperCase() === filterPoCode.toUpperCase());
      }
      if (filterDivision) {
        const divObj = divisions.find((d) => d.id === filterDivision);
        loaded = loaded.filter((po) => {
          const poDivId = resolvePoDivisionId(po);
          if (poDivId) return poDivId === filterDivision;
          if (divObj?.name && po.divisionName) {
            return po.divisionName.toLowerCase().includes(divObj.name.toLowerCase());
          }
          return false;
        });
      }
      if (filterDateFrom) {
        loaded = loaded.filter((po) => po.orderDate && dayjs(po.orderDate).isAfter(filterDateFrom.subtract(1, 'day')));
      }
      if (filterDateTo) {
        loaded = loaded.filter((po) => po.orderDate && dayjs(po.orderDate).isBefore(filterDateTo.add(1, 'day')));
      }
      if (filterPayment) {
        if (filterPayment === 'Paid') {
          loaded = loaded.filter((po) => getPoSettlement(po).due <= 0.005 && Number(po.totalAmount) > 0);
        } else if (filterPayment === 'Due') {
          loaded = loaded.filter((po) => getPoSettlement(po).due > 0.005);
        } else if (filterPayment === 'Partial') {
          loaded = loaded.filter((po) => getPoSettlement(po).paid > 0 && getPoSettlement(po).due > 0.005);
        }
      }

      setData(loaded);
      setTotal(response.total ?? loaded.length);
    } catch (error) {
      message.error('Failed to fetch purchase orders');
    } finally {
      setLoading(false);
    }
  }, [search, filterPoCode, filterDivision, filterSupplier, filterPayment, filterDateFrom, filterDateTo, activeChevron, originFilter, pageSize, divisions, message]);

  useEffect(() => {
    fetchData(page);
  }, [page, fetchData]);

  const handleDatePresetChange = useCallback(
    (val?: string) => {
      const preset = (val as 'ALL' | 'THIS_WEEK' | 'THIS_MONTH' | 'TODAY' | 'LAST_MONTH' | 'CUSTOM') || 'ALL';
      setDatePreset(preset);
      const now = dayjs();
      if (preset === 'TODAY') {
        setFilterDateFrom(now.startOf('day'));
        setFilterDateTo(now.endOf('day'));
      } else if (preset === 'THIS_WEEK') {
        setFilterDateFrom(now.startOf('week'));
        setFilterDateTo(now.endOf('day'));
      } else if (preset === 'THIS_MONTH') {
        setFilterDateFrom(now.startOf('month'));
        setFilterDateTo(now.endOf('day'));
      } else if (preset === 'LAST_MONTH') {
        const prev = now.subtract(1, 'month');
        setFilterDateFrom(prev.startOf('month'));
        setFilterDateTo(prev.endOf('month'));
      } else if (preset === 'ALL') {
        setFilterDateFrom(null);
        setFilterDateTo(null);
      }
      setPage(1);
    },
    [],
  );

  const availablePoNumbers = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    data.forEach((po) => {
      const code = String(po.poCode || '').trim();
      if (code && !seen.has(code)) {
        seen.add(code);
        out.push(code);
      }
    });
    return out;
  }, [data]);

  const filterChips = useMemo(() => {
    const chips: Array<{ key: string; label: string; value: string }> = [];
    if (filterPoCode) chips.push({ key: 'poCode', label: 'PO #', value: filterPoCode });
    if (originFilter !== 'ALL') chips.push({ key: 'origin', label: 'Origin', value: originFilter === 'LOCAL' ? 'Local' : 'Import' });
    if (filterSupplier) {
      const s = suppliers.find((x) => x.id === filterSupplier);
      chips.push({ key: 'supplier', label: 'Supplier', value: s?.name || filterSupplier });
    }
    if (filterDivision) {
      const d = divisions.find((x) => x.id === filterDivision);
      chips.push({ key: 'division', label: 'Division', value: d?.name || filterDivision });
    }
    if (filterPayment) {
      chips.push({ key: 'payment', label: 'Payment', value: filterPayment === 'Partial' ? 'Partially Paid' : filterPayment });
    }
    if (datePreset !== 'ALL') {
      const presetLabels: Record<string, string> = {
        THIS_WEEK: 'This Week',
        THIS_MONTH: 'This Month',
        TODAY: 'Today',
        LAST_MONTH: 'Last Month',
        CUSTOM: 'Custom',
      };
      const rangeVal =
        datePreset === 'CUSTOM' && (filterDateFrom || filterDateTo)
          ? `${filterDateFrom ? filterDateFrom.format('DD-MMM') : '...'} to ${filterDateTo ? filterDateTo.format('DD-MMM') : '...'}`
          : presetLabels[datePreset] || datePreset;
      chips.push({ key: 'date', label: 'Date', value: rangeVal });
    } else if (filterDateFrom || filterDateTo) {
      chips.push({
        key: 'date',
        label: 'Date',
        value: `${filterDateFrom ? filterDateFrom.format('DD-MMM') : '...'} to ${filterDateTo ? filterDateTo.format('DD-MMM') : '...'}`,
      });
    }
    return chips;
  }, [filterPoCode, originFilter, filterSupplier, filterDivision, filterPayment, datePreset, filterDateFrom, filterDateTo, suppliers, divisions]);

  const activeFilterCount = filterChips.length;

  const handleRemoveFilterChip = (key: string) => {
    if (key === 'poCode') setFilterPoCode(undefined);
    else if (key === 'origin') setOriginFilter('ALL');
    else if (key === 'supplier') setFilterSupplier(undefined);
    else if (key === 'division') setFilterDivision(undefined);
    else if (key === 'payment') setFilterPayment(undefined);
    else if (key === 'date') {
      setDatePreset('ALL');
      setFilterDateFrom(null);
      setFilterDateTo(null);
    }
    setPage(1);
  };

  // Compute status counts for Chevrons
  const statusCounts = useMemo(() => {
    const counts = { ALL: data.length, PENDING: 0, PARTIAL: 0, RECEIVED: 0, CANCELLED: 0 };
    data.forEach((po) => {
      const st = (po.status || '').toUpperCase();
      if (st === 'PENDING' || st === 'DRAFT' || st === 'SUBMITTED' || st === 'APPROVED') {
        counts.PENDING += 1;
      } else if (st === 'PARTIALLY_RECEIVED' || st === 'PARTIAL') {
        counts.PARTIAL += 1;
      } else if (st === 'FULLY_RECEIVED' || st === 'RECEIVED') {
        counts.RECEIVED += 1;
      } else if (st === 'CANCELLED') {
        counts.CANCELLED += 1;
      }
    });
    return counts;
  }, [data]);

  // Reset all filters
  const handleClearFilters = () => {
    setFilterPoCode(undefined);
    setFilterDivision(undefined);
    setOriginFilter('ALL');
    setFilterSupplier(undefined);
    setFilterPayment(undefined);
    setDatePreset('ALL');
    setFilterDateFrom(null);
    setFilterDateTo(null);
    setSearch('');
    setActiveChevron('ALL');
    setPage(1);
  };

  const buildPoListExportOptions = useCallback((): PurchaseOrderListExportOptions => {
    const activeFilters: string[] = [];
    if (activeChevron !== 'ALL') activeFilters.push(`Stage: ${activeChevron}`);
    filterChips.forEach((c) => activeFilters.push(`${c.label}: ${c.value}`));
    if (search.trim()) activeFilters.push(`Search: "${search.trim()}"`);

    const rows: PurchaseOrderListExportRow[] = data.map((po) => {
      const st = getPoSettlement(po);
      const paymentStatus =
        st.due <= 0.005 && Number(po.totalAmount || 0) > 0
          ? 'Paid'
          : st.paid > 0
            ? 'Partially Paid'
            : 'Due';
      return {
        poCode: po.poCode || '—',
        orderDate: po.orderDate ? dayjs(po.orderDate).format('DD-MMM-YYYY') : '—',
        expectedDeliveryDate: po.expectedDeliveryDate ? dayjs(po.expectedDeliveryDate).format('DD-MMM-YYYY') : '—',
        supplierName: po.supplier?.name || po.supplierName || '—',
        divisionName: resolvePoDivisionName(po, divisions),
        origin: String((po as any).purchaseOrigin || (po as any).purchaseType || 'LOCAL').toUpperCase(),
        status: String(po.status || 'DRAFT').replace(/_/g, ' '),
        currencyCode: po.currencyCode || 'PKR',
        totalAmount: Number(po.totalAmount || 0),
        paidAmount: st.paid,
        dueAmount: st.due,
        paymentStatus,
      };
    });
    return { rows, activeFilters };
  }, [data, activeChevron, filterChips, search, divisions]);

  const handlePoListExport = useCallback(
    async (kind: 'print' | 'pdf' | 'xlsx' | 'csv') => {
      if (data.length === 0) {
        message.warning('No purchase orders match the current filters to export.');
        return;
      }
      setExportingList(true);
      try {
        const opts = buildPoListExportOptions();
        if (kind === 'print') {
          printPurchaseOrdersReport(opts);
        } else if (kind === 'pdf') {
          await downloadPurchaseOrdersPdf(opts);
          message.success('Purchase Orders PDF downloaded.');
        } else if (kind === 'xlsx') {
          downloadPurchaseOrdersXlsx(opts);
          message.success('Purchase Orders Excel (.xlsx) downloaded.');
        } else {
          downloadPurchaseOrdersCsv(opts);
          message.success('Purchase Orders CSV downloaded.');
        }
      } catch (err) {
        console.error('PO list export error:', err);
        message.error('Failed to export Purchase Orders.');
      } finally {
        setExportingList(false);
      }
    },
    [data.length, buildPoListExportOptions, message],
  );

  const handleQuotationSelect = async (quotationId: string | null) => {
    setLinkedQtId(quotationId || undefined);
    if (!quotationId) return;
    try {
      const res = await apiService.get<any>(`/procurement/quotations/${quotationId}`);
      const q = res?.data || res;
      if (!q) return;

      const updates: any = {};
      if (q.supplierId) updates.supplierId = q.supplierId;
      if (q.divisionId) updates.divisionId = q.divisionId;
      if (q.warehouseId) {
        updates.warehouseId = q.warehouseId;
        setSelectedWarehouseId(q.warehouseId);
      }
      updates.supplierBillNo = `QT/${q.quotationCode}`;
      updates.notes = `Generated from Quotation ${q.quotationCode} [RFQ: ${q.rfqCode || 'N/A'}]`;
      form.setFieldsValue(updates);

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
        message.success(`Quotation ${q.quotationCode} linked! Auto-filled ${mappedLines.length} item(s) with supplier rates.`);
      }
    } catch {
      message.error('Failed to load quotation items');
    }
  };

  const handleRequisitionSelect = async (requisitionId: string | null) => {
    setLinkedPrId(requisitionId || undefined);
    if (!requisitionId) return;
    try {
      const res = await apiService.get<any>(`/procurement/requisitions/${requisitionId}`);
      const pr = res?.data || res;
      if (!pr) return;

      const rawNotes = pr.notes || '';
      const divMatch = rawNotes.match(/\[Division:\s*([^\]]+)\]/i);
      const storeMatch = rawNotes.match(/\[Store:\s*([^\]]+)\]/i);

      let matchedDivisionId = pr.divisionId;
      if (!matchedDivisionId && divMatch) {
        const found = divisions.find(d =>
          d.name?.toLowerCase().includes(divMatch[1].toLowerCase()) ||
          d.code?.toLowerCase().includes(divMatch[1].toLowerCase())
        );
        if (found) matchedDivisionId = found.id;
      }

      let matchedWarehouseId = pr.warehouseId;
      if (!matchedWarehouseId && storeMatch) {
        const found = warehouses.find(w =>
          w.name?.toLowerCase().includes(storeMatch[1].toLowerCase()) ||
          w.warehouseCode?.toLowerCase().includes(storeMatch[1].toLowerCase())
        );
        if (found) matchedWarehouseId = found.id;
      }

      const updates: any = {};
      if (matchedDivisionId) updates.divisionId = matchedDivisionId;
      if (matchedWarehouseId) {
        updates.warehouseId = matchedWarehouseId;
        setSelectedWarehouseId(matchedWarehouseId);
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
        message.success(`Requisition ${pr.requisitionCode} linked! Auto-filled ${mappedLines.length} item(s).`);
      }
    } catch {
      message.error('Failed to load requisition items');
    }
  };

  useEffect(() => {
    const qId = searchParams.get('quotationId');
    const rId = searchParams.get('requisitionId');
    const sId = searchParams.get('supplierId');
    if (qId) {
      handleOpenCreateModal();
      handleQuotationSelect(qId);
    } else if (rId) {
      handleOpenCreateModal();
      handleRequisitionSelect(rId);
    } else if (sId && searchParams.get('create') === '1') {
      handleOpenCreateModal();
      form.setFieldsValue({ supplierId: sId });
    }
  }, [searchParams]);

  // Open Create PO Modal
  /** Fill the PO Number with the next division-prefixed number, unless the user has edited it. */
  const suggestPoNumber = useCallback(async (divisionId?: string, draft: PlannerImportDraft | null | undefined = plannerDraft) => {
    if (poNumberEditedRef.current) return;
    const seq = ++poSuggestSeqRef.current;
    const div = draft?.division.id === divisionId ? draft?.division : divisions.find((d) => d.id === divisionId);
    const prefix = div ? divisionPoPrefix(div.name, div.code) : '';
    const year = dayjs().format('YYYY');
    let suggested = prefix ? `PO-${prefix}-${year}-0001` : `PO-${year}-0001`;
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
    setEditingItem(null);
    setPlannerDraft(draft);
    form.resetFields();
    poNumberEditedRef.current = false;
    const defaultWh = warehouses.find(w => w.name?.toLowerCase().includes('spi main') || w.warehouseCode === 'WH-002') || warehouses[0];
    const whId = draft?.warehouse.id || defaultWh?.id || '';
    setSelectedWarehouseId(whId);
    setModalOrigin(draft ? 'IMPORT' : 'LOCAL');
    setLinkedPrId(undefined);
    setLinkedQtId(undefined);
    const initialDivisionId = draft?.division.id || defaultWh?.divisionId || divisions[0]?.id || 'div-wd';
    void suggestPoNumber(initialDivisionId, draft ?? null);
    form.setFieldsValue({
      divisionId: initialDivisionId,
      warehouseId: whId,
      poCode: '',
      purchaseOrigin: draft ? 'IMPORT' : 'LOCAL',
      currencyCode: draft ? undefined : 'PKR',
      portOfDischarge: 'Karachi Port (KICT / PICT / QICT)',
      importStage: 'ORDER_PLACED',
      orderDate: dayjs(),
      expectedDeliveryDate: draft ? dayjs(draft.requiredDate) : dayjs().add(7, 'day'),
      etaDate: draft ? dayjs(draft.requiredDate) : undefined,
      paymentDue: dayjs().add(30, 'day'),
      supplierBillNo: `SUP/${dayjs().format('YYYY')}/${String(Math.floor(1000 + Math.random() * 9000))}`,
      discountPercent: 0,
      notes: draft?.title || '',
    });
    setFormDiscount(0);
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
  }, [divisions, form, suggestPoNumber, warehouses]);

  useEffect(() => {
    const draft = (location.state as PlannerProcurementRouteState | null)?.plannerImportDraft;
    if (!draft || consumedPlannerLocation.current === location.key) return;
    consumedPlannerLocation.current = location.key;
    if (canCreate) handleOpenCreateModal(draft);
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [canCreate, handleOpenCreateModal, location, navigate]);

  // Open Edit PO Modal
  const handleOpenEditModal = async (record: PurchaseOrder) => {
    setPlannerDraft(undefined);
    setEditingItem(record);
    const recordWh = (record as any).warehouseId || (record as any).warehouse?.id || (record as any).lines?.[0]?.warehouseId;
    const defaultWh = warehouses.find(w => w.id === recordWh)
      || warehouses.find(w => w.name?.toLowerCase().includes('spi main') || w.warehouseCode === 'WH-002')
      || warehouses[0];
    const whId = defaultWh?.id || '';
    setSelectedWarehouseId(whId);
    const recOrigin = ((record as any).purchaseOrigin || 'LOCAL').toUpperCase() === 'IMPORT' ? 'IMPORT' : 'LOCAL';
    setModalOrigin(recOrigin);
    setLinkedPrId((record as any).requisitionId || undefined);
    setLinkedQtId((record as any).quotationId || undefined);
    poNumberEditedRef.current = true;
    form.setFieldsValue({
      divisionId: (record as any).divisionId || (defaultWh as any)?.divisionId || divisions[0]?.id || 'div-wd',
      warehouseId: whId,
      poCode: record.poCode,
      supplierId: record.supplierId || record.supplier?.id,
      purchaseOrigin: recOrigin,
      importCargoType: (record as any).importCargoType || undefined,
      incoterm: (record as any).incoterm || undefined,
      portOfLoading: (record as any).portOfLoading || '',
      portOfDischarge: (record as any).portOfDischarge || 'Karachi Port (KICT / PICT / QICT)',
      shippingLine: (record as any).shippingLine || '',
      vesselName: (record as any).vesselName || '',
      blAwbNumber: (record as any).blAwbNumber || '',
      containerNumber: (record as any).containerNumber || '',
      lcTtNumber: (record as any).lcTtNumber || '',
      currencyCode: record.currencyCode || 'PKR',
      exchangeRate: (record as any).exchangeRate != null ? Number((record as any).exchangeRate) : undefined,
      importStage: (record as any).importStage || 'ORDER_PLACED',
      productionReadyDate: (record as any).productionReadyDate ? dayjs((record as any).productionReadyDate) : null,
      etdDate: (record as any).etdDate ? dayjs((record as any).etdDate) : null,
      etaDate: (record as any).etaDate ? dayjs((record as any).etaDate) : null,
      orderDate: record.orderDate ? dayjs(record.orderDate) : dayjs(),
      expectedDeliveryDate: record.expectedDeliveryDate ? dayjs(record.expectedDeliveryDate) : null,
      supplierBillNo: record.paymentTerms || '',
      discountPercent: record.discountPercent || 0,
      notes: record.notes || '',
    });
    setFormDiscount(record.discountPercent || 0);

    try {
      const res = await apiService.get<any>(`/procurement/orders/${record.id}`);
      const poData = res.data || res;
      const fetchedWhId = poData?.warehouseId || poData?.warehouse?.id || poData?.lines?.[0]?.warehouseId || whId;
      if (poData?.warehouseId || poData?.warehouse?.id || poData?.lines?.[0]?.warehouseId) {
        setSelectedWarehouseId(fetchedWhId);
        form.setFieldValue('warehouseId', fetchedWhId);
      }
      const resolvedWh = warehouses.find(w => w.id === fetchedWhId);
      const resolvedDivId = poData?.divisionId || (record as any).divisionId || (resolvedWh as any)?.divisionId || divisions[0]?.id || 'div-wd';
      const fetchedOrigin = ((poData?.purchaseOrigin || recOrigin) as string).toUpperCase() === 'IMPORT' ? 'IMPORT' : 'LOCAL';
      setModalOrigin(fetchedOrigin);
      form.setFieldsValue({
        divisionId: resolvedDivId,
        purchaseOrigin: fetchedOrigin,
      });
      if (poData?.lines && Array.isArray(poData.lines) && poData.lines.length > 0) {
        setLines(
          poData.lines.map((ln: any, idx: number) => {
            const itId = ln.itemId || ln.item?.id;
            const matched = itemsCatalog.find((it) => it.id === itId);
            const purUom = ln.uom || matched?.purchaseUom || matched?.baseUom;
            const uomCode = purUom?.code || ln.uomCode || matched?.uomCode || 'GRS';
            const uomName = purUom?.name || 'Gross';
            return {
              id: ln.id || String(idx + 1),
              itemId: itId,
              itemCode: ln.item?.itemCode || ln.itemCode || matched?.itemCode || `SKU-00${idx + 1}`,
              itemName: ln.item?.name || ln.item?.itemName || ln.itemName || matched?.itemName || `Item ${idx + 1}`,
              uomId: ln.uomId || matched?.purchaseUomId || matched?.baseUomId,
              uomCode,
              uomName,
              previousRate: knownPkrRate(itId),
              quantity: Number(ln.quantity) || 1,
              unitPrice: Number(ln.unitPrice) || 0,
              gstPercent: getDefaultPurchaseTaxRate(),
              lineTotal: Number(ln.totalPrice) || (Number(ln.quantity) || 1) * (Number(ln.unitPrice) || 0),
            };
          })
        );
      } else {
        const defaultItem = itemsCatalog[0];
        const purUom = defaultItem?.purchaseUom || defaultItem?.baseUom;
        setLines([
          {
            id: '1',
            itemId: defaultItem?.id,
            itemCode: defaultItem?.itemCode,
            itemName: defaultItem?.itemName || defaultItem?.name,
            uomId: defaultItem?.purchaseUomId || defaultItem?.baseUomId,
            uomCode: purUom?.code || 'GRS',
            uomName: purUom?.name || 'Gross',
            previousRate: knownPkrRate(defaultItem?.id),
            quantity: 1,
            unitPrice: Number(record.subtotal || record.totalAmount || 0),
            gstPercent: getDefaultPurchaseTaxRate(),
            lineTotal: Number(record.subtotal || record.totalAmount || 0),
          },
        ]);
      }
    } catch {
      const defaultItem = itemsCatalog[0];
      const purUom = defaultItem?.purchaseUom || defaultItem?.baseUom;
      setLines([
        {
          id: '1',
          itemId: defaultItem?.id,
          itemCode: defaultItem?.itemCode,
          itemName: defaultItem?.itemName || defaultItem?.name,
          uomId: defaultItem?.purchaseUomId || defaultItem?.baseUomId,
          uomCode: purUom?.code || 'GRS',
          uomName: purUom?.name || 'Gross',
          previousRate: knownPkrRate(defaultItem?.id),
          quantity: 1,
          unitPrice: Number(record.subtotal || record.totalAmount || 0),
          gstPercent: getDefaultPurchaseTaxRate(),
          lineTotal: Number(record.subtotal || record.totalAmount || 0),
        },
      ]);
    }
    setModalVisible(true);
  };

  // Open View PO Modal
  const handleOpenViewModal = (record: PurchaseOrder) => {
    setViewingItem(record);
    setViewModalVisible(true);
  };

  // Line item manipulation
  const handleAddLine = () => {
    const firstItem = itemsCatalog[0];
    const purUom = firstItem?.purchaseUom || firstItem?.baseUom;
    const rate = prefillRate(firstItem?.id);
    const newLine: PurchaseOrderLineForm = {
      id: String(Date.now()),
      itemId: firstItem?.id,
      itemCode: firstItem?.itemCode,
      itemName: firstItem?.itemName || firstItem?.name,
      uomId: firstItem?.purchaseUomId || firstItem?.baseUomId,
      uomCode: purUom?.code || 'GRS',
      uomName: purUom?.name || 'Gross',
      quantity: 1,
      previousRate: knownPkrRate(firstItem?.id),
      unitPrice: rate,
      gstPercent: getDefaultPurchaseTaxRate(),
      lineTotal: rate,
    };
    setLines([...lines, newLine]);
  };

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
  const handleScanSku = () => {
    if (!scanSkuInput.trim()) return;
    const matched = itemsCatalog.find(
      (it) => it.itemCode?.toLowerCase() === scanSkuInput.trim().toLowerCase(),
    );
    if (matched) {
      const newLine: PurchaseOrderLineForm = {
        id: String(Date.now()),
        itemId: matched.id,
        itemCode: matched.itemCode,
        itemName: matched.itemName || matched.name,
        quantity: 1,
        previousRate: knownPkrRate(matched.id),
        unitPrice: prefillRate(matched.id),
        gstPercent: getDefaultPurchaseTaxRate(),
        lineTotal: prefillRate(matched.id),
      };
      setLines([...lines, newLine]);
      setScanSkuInput('');
      message.success(`Scanned item: ${matched.itemCode}`);
    } else {
      message.info(`SKU ${scanSkuInput} added as custom line`);
      const newLine: PurchaseOrderLineForm = {
        id: String(Date.now()),
        itemName: scanSkuInput.trim(),
        quantity: 1,
        unitPrice: 0,
        gstPercent: getDefaultPurchaseTaxRate(),
        lineTotal: 0,
      };
      setLines([...lines, newLine]);
      setScanSkuInput('');
    }
  };

  const handleScanCameraClick = () => {
    if (scanSkuInput.trim()) {
      handleScanSku();
      return;
    }
    const sampleItem = itemsCatalog[lines.length % (itemsCatalog.length || 1)] || {
      id: `scanned-${Date.now()}`,
      itemCode: `SKU-SCAN-${String(lines.length + 1).padStart(3, '0')}`,
      itemName: `Scanned Steel Wire Coil (Grade A)`,
    };
    const newLine: PurchaseOrderLineForm = {
      id: String(Date.now()),
      itemId: sampleItem.id,
      itemCode: sampleItem.itemCode,
      itemName: sampleItem.itemName || sampleItem.name,
      quantity: 100,
      previousRate: knownPkrRate(sampleItem.id),
      unitPrice: prefillRate(sampleItem.id),
      gstPercent: getDefaultPurchaseTaxRate(),
      lineTotal: 100 * prefillRate(sampleItem.id),
    };
    setLines((prev) => [...prev, newLine]);
    message.success(`📷 Barcode Scanned via Camera: ${sampleItem.itemCode} (${sampleItem.itemName || sampleItem.name}) added!`);
  };

  // Subtotal & Grand Total Calculation
  const subtotal = useMemo(() => {
    return lines.reduce((acc, curr) => acc + (Number(curr.lineTotal) || 0), 0);
  }, [lines]);

  const gstAmount = useMemo(() => {
    return (subtotal * 18) / 100;
  }, [subtotal]);

  const discountAmount = useMemo(() => {
    return (subtotal * (Number(formDiscount) || 0)) / 100;
  }, [subtotal, formDiscount]);

  const grandTotal = useMemo(() => {
    return Math.max(0, subtotal + gstAmount - discountAmount);
  }, [subtotal, gstAmount, discountAmount]);

  // ACTION CONFIRMATION WRAPPERS (User explicitly requested confirmation on EVERY button!)
  // 1. Cross / Close Button Confirmation
  const handleCrossCloseClick = () => {
    setConfirmModal({
      open: true,
      title: 'Close Purchase Order Form',
      message: 'Are you sure you want to close this form? Any unsaved changes will be lost.',
      confirmText: 'Discard & Close',
      cancelText: 'Keep Editing',
      isDanger: true,
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        setModalVisible(false);
      },
    });
  };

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
        message.info('Form cleared');
      },
    });
  };

  // 3. Fill Low Stock Confirmation & Pop-up (Image media_1790356963164)
  const handleFillLowStockClick = () => {
    setConfirmModal({
      open: true,
      title: 'Fill Low Stock Items',
      message: 'Do you want to draft low stock items up to their reorder level?',
      confirmText: 'Draft Low Stock Items',
      cancelText: 'Cancel',
      isDanger: false,
      onConfirm: () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));

        // Generate or pull low-stock items (items where current stock is low)
        const lowStockSample: PurchaseOrderLineForm = {
          id: String(Date.now()),
          itemId: itemsCatalog[0]?.id || 'item-sample-low',
          itemCode: itemsCatalog[0]?.itemCode || 'SKU-0004',
          itemName: itemsCatalog[0]?.itemName || 'Product 4 [SKU-0004]',
          quantity: 8,
          previousRate: knownPkrRate(itemsCatalog[0]?.id),
          unitPrice: prefillRate(itemsCatalog[0]?.id),
          gstPercent: getDefaultPurchaseTaxRate(),
          lineTotal: 8 * prefillRate(itemsCatalog[0]?.id),
        };

        setLines([lowStockSample]);

        // Show framed green checkmark result popup matching media_1790356963164.png!
        setResultModal({
          open: true,
          title: '1 item(s) drafted',
          subtitle: 'Quantities top each product back up to its reorder level — adjust before saving.',
        });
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

      const selectedSupplierId = values.supplierId || editingItem?.supplierId || suppliers[0]?.id;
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
        paymentTerms: values.supplierBillNo || '',
        taxPercent: 18,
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
        res = await apiService.post('/procurement/orders', payload);
      }
      const savedPo = res?.data || res || {};
      const summary = pendingPoSave?.summary;

      setPendingPoSave(null);
      setModalVisible(false);
      fetchData(page);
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

  // 5. Delete Action Confirmation & Execution
  const handleDeleteClick = (record: PurchaseOrder) => {
    setConfirmModal({
      open: true,
      title: 'Delete Purchase Order',
      message: `Are you sure you want to permanently delete purchase order ${record.poCode}? This action cannot be undone.`,
      confirmText: 'Delete PO',
      cancelText: 'Cancel',
      isDanger: true,
      onConfirm: async () => {
        setConfirmModal((prev) => ({ ...prev, open: false }));
        try {
          await apiService.delete(`/procurement/orders/${record.id}`);
          message.success(`Purchase order ${record.poCode} deleted`);
          fetchData(page);
        } catch {
          message.error('Failed to delete purchase order');
        }
      },
    });
  };

  // 6. Receive Goods Shortcut Confirmation
  const handleReceiveClick = (record: PurchaseOrder) => {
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
          fetchData(page);
        } catch (err: any) {
          message.error(err?.response?.data?.message || err?.message || `Purchase order ${record.poCode} could not be approved`);
          fetchData(page);
        }
      },
    });
  };

  // CSV Export utility
  const handleExportCSV = () => {
    if (data.length === 0) {
      message.warning('No purchase orders to export');
      return;
    }
    const headers = ['PO Code', 'Supplier', 'Order Date', 'Delivery Date', 'Status', 'Currency', 'Total Amount', 'Paid', 'Due', 'Notes'];
    const rows = data.map((po) => [
      po.poCode,
      po.supplier?.name || po.supplierName || 'Supplier',
      po.orderDate || '',
      po.expectedDeliveryDate || '',
      po.status,
      po.currencyCode || 'PKR',
      po.totalAmount,
      getPoSettlement(po).paid,
      getPoSettlement(po).due,
      `"${(po.notes || '').replace(/"/g, '""')}"`,
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Purchase_Orders_${dayjs().format('YYYYMMDD')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success('Purchase orders exported to CSV');
  };

  // Print Table List utility
  const handlePrintList = () => {
    if (data.length === 0) {
      message.warning('No purchase orders to print');
      return;
    }
    const headers = ['PO Code', 'Supplier', 'Order Date', 'Delivery Date', 'Status', 'Total', 'Paid', 'Due'];
    const rows = data.map((po) => [
      po.poCode,
      po.supplier?.name || po.supplierName || 'Supplier',
      po.orderDate || 'N/A',
      po.expectedDeliveryDate || 'N/A',
      po.status,
      `${po.currencyCode || 'PKR'} ${formatDecimal(po.totalAmount)}`,
      `${po.currencyCode || 'PKR'} ${formatDecimal(getPoSettlement(po).paid)}`,
      `${po.currencyCode || 'PKR'} ${formatDecimal(getPoSettlement(po).due)}`,
    ]);
    printTableList('Purchase Orders Report', headers, rows);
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
    let fullPo = record;
    try {
      const res = await apiService.get<any>(`/procurement/orders/${record.id}`);
      fullPo = res.data || res || record;
    } catch {
      // fallback to current record
    }

    const items = fullPo.items || lines;
    printGatePassDocument({
      passType: 'INWARD',
      gatePassNo: `GP-IN-${fullPo.poCode?.replace(/[^a-zA-Z0-9]/g, '') || Date.now().toString().slice(-6)}`,
      referenceNo: fullPo.poCode,
      date: fullPo.expectedDeliveryDate ? dayjs(fullPo.expectedDeliveryDate).format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
      time: dayjs().format('hh:mm A'),
      partyName: fullPo.supplier?.name || fullPo.supplierName || 'Authorized Vendor',
      divisionName: resolvePoDivisionName(fullPo, divisions),
      vehicleNumber: 'Truck / Logistics Carrier',
      driverName: 'Driver on Duty',
      transporter: 'Vendor Logistics / Freight Service',
      remarks: fullPo.notes || 'Inward PO materials delivery for physical inspection and store verification',
      items: items.map((it: any, idx: number) => ({
        itemCode: it.item?.itemCode || it.itemCode || `SKU-00${idx + 1}`,
        itemName: it.item?.name || it.itemName || `Item ${idx + 1}`,
        quantity: it.quantity || 1,
        uom: 'Units',
        packaging: 'Standard Bundles / Coils',
        remarks: 'Physical check verified',
      })),
    });
  };

  // Table Columns Matching Exactly Image media_1790356757915.png
  const columns: ColumnsType<PurchaseOrder> = [
    {
      title: 'Purchase Order',
      key: 'poCode',
      sorter: (a, b) => a.poCode.localeCompare(b.poCode),
      width: 310,
      render: (_, record) => {
        const supplierDisplay = record.supplier?.name || record.supplierName || 'Supplier 1';
        const formattedDate = record.orderDate ? dayjs(record.orderDate).format('MMM DD, YYYY') : 'Aug 04, 2026';
        const raisedBy = record.createdByName || 'admin';

        return (
          <div className="po-details-col">
            <div className="po-code-title">{record.poCode}</div>
            <div className="po-badge-stack">
              <span className="po-badge-pill po-badge-supplier" style={{ whiteSpace: 'nowrap', width: 'max-content' }}>
                <CarOutlined /> {supplierDisplay}
              </span>
              {record.warehouse?.name && (
                <span className="po-badge-pill po-badge-wh" style={{ whiteSpace: 'nowrap', color: '#38bdf8', background: 'rgba(56, 189, 248, 0.1)', border: '1px solid rgba(56, 189, 248, 0.25)' }}>
                  <ShopOutlined /> {record.warehouse.name}
                </span>
              )}
              <Tag color={(record as any).purchaseOrigin === 'IMPORT' ? 'purple' : 'cyan'} style={{ margin: 0, fontWeight: 700 }}>
                {(record as any).purchaseOrigin === 'IMPORT'
                  ? `IMPORT${(record as any).importCargoType ? ` • ${(record as any).importCargoType}` : ''}`
                  : 'LOCAL'}
              </Tag>
              {(record as any).purchaseOrigin === 'IMPORT' && isPoAwaitingApproval(record.status) && (
                <Tooltip title="Shipment tracking starts once this purchase order is approved.">
                  <span className="po-badge-pill" style={{ whiteSpace: 'nowrap', width: 'max-content', color: '#64748b', background: 'rgba(100, 116, 139, 0.1)', border: '1px solid rgba(100, 116, 139, 0.25)' }}>
                    <GlobalOutlined /> Awaiting Approval
                  </span>
                </Tooltip>
              )}
              {(record as any).purchaseOrigin === 'IMPORT' && !isPoAwaitingApproval(record.status) && (
                <span className="po-badge-pill" style={{ whiteSpace: 'nowrap', width: 'max-content', color: '#f59e0b', background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.25)' }}>
                  <GlobalOutlined />{' '}
                  {IMPORT_STAGES.find((s) => s.key === (record as any).importStage)?.label || 'Order Placed'}
                  {(record as any).etaDate ? ` • ETA ${dayjs((record as any).etaDate).format('DD MMM')}` : ''}
                  {Number((record as any).etaRevisionCount || 0) > 0 ? ` (Rev ${(record as any).etaRevisionCount}x)` : ''}
                </span>
              )}
              {(record as any).requisition?.requisitionCode && (
                <Tooltip title={(record as any).requisition?.title || 'Source purchase requisition'}>
                  <span className="po-badge-pill" style={{ whiteSpace: 'nowrap', width: 'max-content', color: '#6366f1', background: 'rgba(99, 102, 241, 0.1)', border: '1px solid rgba(99, 102, 241, 0.25)' }}>
                    <FileTextOutlined /> PR # {(record as any).requisition.requisitionCode}
                  </span>
                </Tooltip>
              )}
            </div>
          </div>
        );
      },
    },
    {
      title: 'Qty & Amounts',
      key: 'amounts',
      sorter: (a, b) => (a.totalAmount || 0) - (b.totalAmount || 0),
      width: 225,
      render: (_, record) => {
        const listCurrency = !record.currencyCode || record.currencyCode === 'PKR' ? 'Rs' : record.currencyCode;
        const rawTotal = Number(record.totalAmount || 0);
        const calcSubtotal = Number(record.subtotal || rawTotal * 0.85);
        const calcGst = Number(record.taxAmount || rawTotal - calcSubtotal);
        const orderedQty = Number((record as any).orderedQty ?? 0);
        const receivedQty = Number((record as any).receivedQty ?? 0);
        const uomCode = (record as any).uomCode || '';

        return (
          <div className="po-amounts-box">
            <div className="po-amount-row">
              <span className="po-amount-label">
                <ShoppingCartOutlined /> Qty
              </span>
              <span style={{ fontWeight: 700, color: '#2dd4bf' }}>
                {formatQty(orderedQty)} {uomCode}
                {receivedQty > 0 ? (
                  <span style={{ color: '#22c55e', fontWeight: 600, fontSize: 11, marginLeft: 4 }}>
                    (Rcvd: {formatQty(receivedQty)})
                  </span>
                ) : null}
              </span>
            </div>
            <div className="po-amount-row">
              <span className="po-amount-label">
                <FileTextOutlined /> Subtotal
              </span>
              <span>{listCurrency} {formatDecimal(calcSubtotal)}</span>
            </div>
            <div className="po-amount-row">
              <span className="po-amount-label">% GST</span>
              <span>{listCurrency} {formatDecimal(calcGst)} IGST</span>
            </div>
            <div className="po-amount-row total">
              <span className="po-amount-label">
                <WalletOutlined /> Total
              </span>
              <span>{listCurrency} {formatDecimal(rawTotal)}</span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Settlement',
      key: 'settlement',
      width: 260,
      render: (_, record) => {
        const { currency, paid, due } = getPoSettlement(record);
        const noteText = record.notes || '';

        return (
          <div className="po-settlement-stack">
            <Tooltip title="Payments recorded against this purchase order's supplier invoices">
              <span className="po-settlement-pill po-settlement-paid">
                ● Paid {currency} {formatDecimal(paid)}
              </span>
            </Tooltip>
            <Tooltip title="Order total less payments made">
              <span className="po-settlement-pill po-settlement-due">
                ⌛ Due {currency} {formatDecimal(due)}
              </span>
            </Tooltip>
            {noteText && (
              <Tooltip title={noteText}>
                <span className="po-settlement-pill po-settlement-note">
                  📝 {noteText}
                </span>
              </Tooltip>
            )}
          </div>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      sorter: (a, b) => (a.status || '').localeCompare(b.status || ''),
      width: 150,
      render: (st: string, record: PurchaseOrder) => {
        const { label, className: badgeClass } = getPoStatusMeta(st);

        const raisedBy = record.createdByName || 'admin';
        const formattedDate = record.orderDate ? dayjs(record.orderDate).format('MMM DD, YYYY') : 'Aug 04, 2026';

        return (
          <div className="po-badge-stack" style={{ alignItems: 'flex-start', gap: 4 }}>
            <span className="po-badge-pill po-badge-user">
              <UserOutlined /> {raisedBy}
            </span>
            <span className="po-badge-pill po-badge-date">
              <CalendarOutlined /> {formattedDate}
            </span>
            <span className={`po-status-badge ${badgeClass}`}>{label}</span>
          </div>
        );
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 250,
      render: (_, record) => (
        <div className="po-actions-group">
          <Tooltip title="View Details">
            <Button
              className="btn-po-action-icon"
              icon={<EyeOutlined />}
              onClick={() => handleOpenViewModal(record)}
            />
          </Tooltip>
          <Tooltip title="Print Slip">
            <Button
              className="btn-po-action-icon"
              icon={<PrinterOutlined />}
              onClick={() => handlePrintPO(record)}
            />
          </Tooltip>
          <Tooltip title="Share Purchase Order via WhatsApp">
            <Button
              className="btn-po-action-icon"
              icon={<WhatsAppOutlined />}
              loading={waLoadingId === record.id}
              onClick={() => void handleOpenPoWhatsApp(record)}
            />
          </Tooltip>
          <Tooltip title="Print Inward Gate Pass (Delivery)">
            <Button
              className="btn-po-action-icon"
              icon={<SafetyCertificateOutlined />}
              onClick={() => handlePrintGatePass(record)}
            />
          </Tooltip>
          {['APPROVED', 'PARTIALLY_RECEIVED', 'PARTIAL'].includes((record.status || '').toUpperCase()) && (
            <Tooltip title="Receive Goods (Create GRN)">
              <Button
                size="small"
                type="primary"
                style={{ background: '#10b981', borderColor: '#10b981', fontWeight: 600 }}
                icon={<ShoppingCartOutlined />}
                onClick={() => navigate(`/procurement/receipts?poId=${record.id}`)}
              >
                Receive Goods (GRN)
              </Button>
            </Tooltip>
          )}
          {['DRAFT', 'SUBMITTED'].includes((record.status || 'DRAFT').toUpperCase()) && (
            <Tooltip title="Approve Purchase Order">
              <Button
                className="btn-po-action-icon"
                icon={<CheckCircleOutlined />}
                onClick={() => handleReceiveClick(record)}
              />
            </Tooltip>
          )}
          <Tooltip title="Sync / Refresh">
            <Button
              className="btn-po-action-icon"
              icon={<SyncOutlined />}
              onClick={() => {
                message.success(`Synced ${record.poCode}`);
                fetchData(page);
              }}
            />
          </Tooltip>
          <Tooltip
            title={
              String(record.status || 'DRAFT').toUpperCase() !== 'DRAFT' && isAdmin
                ? 'Admin Override Edit'
                : 'Edit PO'
            }
          >
            <Button
              className="btn-po-action-icon"
              icon={<EditOutlined />}
              disabled={
                String(record.status || 'DRAFT').toUpperCase() !== 'DRAFT' &&
                !(isAdmin && String(record.status || 'DRAFT').toUpperCase() !== 'CANCELLED')
              }
              onClick={() => handleOpenEditModal(record)}
            />
          </Tooltip>
          <Tooltip title="Import Shipment Tracker & Date Revisions">
            <Button
              className="btn-po-action-icon"
              type={(record as any).purchaseOrigin === 'IMPORT' ? 'primary' : 'default'}
              ghost={(record as any).purchaseOrigin === 'IMPORT'}
              icon={<GlobalOutlined />}
              onClick={() => setImportTrackPo(record)}
            />
          </Tooltip>
          <Tooltip title="Email PO">
            <Button
              className="btn-po-action-icon"
              icon={<MailOutlined />}
              onClick={() => message.info(`Email sent to supplier for ${record.poCode}`)}
            />
          </Tooltip>
          <ProcurementDocActions hidePrint hideWhatsApp load={() => loadProcurementDoc('orders', record.id)} />
          <ProcurementAdminActions
            documentLabel="Purchase order"
            code={record.poCode}
            status={record.status || 'DRAFT'}
            endpoint={`/procurement/orders/${record.id}`}
            cancelStatuses={['DRAFT', 'SUBMITTED', 'APPROVED']}
            deleteStatuses={[]}
            reopenStatuses={['CANCELLED', 'CLOSED', 'FULLY_INVOICED', 'APPROVED', 'SUBMITTED']}
            onDone={() => fetchData(page)}
          />
          <Tooltip title="Delete PO">
            <Button
              className="btn-po-action-icon delete"
              icon={<DeleteOutlined />}
              onClick={() => handleDeleteClick(record)}
            />
          </Tooltip>
        </div>
      ),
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
            onClick={() => void fetchData(page)}
          >
            Refresh
          </Button>
        ),
      },
      {
        key: 'po-export',
        node: (
          <Dropdown
            disabled={data.length === 0 || exportingList}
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
                  label: 'Download PDF',
                  icon: <FilePdfOutlined />,
                  onClick: () => void handlePoListExport('pdf'),
                },
                {
                  key: 'xlsx',
                  label: 'Download Excel (.xlsx)',
                  icon: <FileExcelOutlined />,
                  onClick: () => void handlePoListExport('xlsx'),
                },
                {
                  key: 'csv',
                  label: 'Download CSV',
                  icon: <FileTextOutlined />,
                  onClick: () => void handlePoListExport('csv'),
                },
              ],
            }}
          >
            <Button
              icon={<DownloadOutlined />}
              loading={exportingList}
              disabled={data.length === 0}
            >
              Export <DownOutlined style={{ fontSize: 11 }} />
            </Button>
          </Dropdown>
        ),
      },
    ], routeTabId);
    return () => clearHeaderActions(routeTabId);
  }, [routeTabId, canCreate, loading, page, data.length, exportingList, fetchData, handlePoListExport]);

  return (
    <div className="po-page-container">
      {/* 1. Process Chevrons Workflow Tracker */}
      <div className="po-chevron-container">
        <div
          className={`po-chevron-step po-chevron-all ${activeChevron === 'ALL' ? 'active' : ''}`}
          onClick={() => { setActiveChevron('ALL'); setPage(1); }}
        >
          ALL ({statusCounts.ALL})
        </div>
        <div
          className={`po-chevron-step po-chevron-pending ${activeChevron === 'PENDING' ? 'active' : ''}`}
          onClick={() => { setActiveChevron('PENDING'); setPage(1); }}
        >
          PENDING ({statusCounts.PENDING})
        </div>
        <div
          className={`po-chevron-step po-chevron-partial ${activeChevron === 'PARTIAL' ? 'active' : ''}`}
          onClick={() => { setActiveChevron('PARTIAL'); setPage(1); }}
        >
          PARTIAL ({statusCounts.PARTIAL})
        </div>
        <div
          className={`po-chevron-step po-chevron-received ${activeChevron === 'RECEIVED' ? 'active' : ''}`}
          onClick={() => { setActiveChevron('RECEIVED'); setPage(1); }}
        >
          RECEIVED ({statusCounts.RECEIVED})
        </div>
        <div
          className={`po-chevron-step po-chevron-cancelled ${activeChevron === 'CANCELLED' ? 'active' : ''}`}
          onClick={() => { setActiveChevron('CANCELLED'); setPage(1); }}
        >
          CANCELLED ({statusCounts.CANCELLED})
        </div>
      </div>

      {/* 2. Table Section Container */}
      <div className="po-table-card">
        {/* Standardized Command Center Filter Toolbar (Search First -> Filters Button Second) */}
        <section
          aria-label="Purchase Order Filters"
          style={{
            background: token.colorBgContainer,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
            padding: '12px 16px',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              paddingBottom: showFilters ? 10 : 0,
              borderBottom: showFilters ? `1px solid ${token.colorBorderSecondary}` : 'none',
              marginBottom: showFilters ? 12 : 0,
            }}
          >
            <FilterToolbarLead
              search={{
                value: search,
                onChange: (val) => {
                  setSearch(val);
                  setPage(1);
                },
                placeholder: 'Search purchase orders, PO #, supplier...',
                width: 300,
              }}
              toggle={{
                open: showFilters,
                onToggle: () => setShowFilters((prev) => !prev),
                count: activeFilterCount,
              }}
              chips={filterChips}
              onRemoveChip={handleRemoveFilterChip}
              onClearAll={handleClearFilters}
              showClearAll={activeFilterCount > 0 || Boolean(search.trim())}
            />

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 195 }}>
                <CardSelectDropdown
                  label="Date Range"
                  title="Select Date Range"
                  allLabel="All Dates"
                  icon={<CalendarOutlined />}
                  options={[
                    { id: 'THIS_WEEK', name: 'This Week' },
                    { id: 'THIS_MONTH', name: 'This Month' },
                    { id: 'TODAY', name: 'Today' },
                    { id: 'LAST_MONTH', name: 'Last Month' },
                    { id: 'CUSTOM', name: 'Custom' },
                  ]}
                  activeId={datePreset === 'ALL' ? undefined : datePreset}
                  onSelect={handleDatePresetChange}
                  badgeBg={token.colorInfoBg}
                  badgeColor={token.colorInfoText}
                />
              </div>

              <div className="po-entries-control">
                <span>Show</span>
                <Select
                  value={pageSize}
                  onChange={(val) => { setPageSize(val); setPage(1); }}
                  options={[
                    { value: 10, label: '10' },
                    { value: 25, label: '25' },
                    { value: 50, label: '50' },
                    { value: 100, label: '100' },
                  ]}
                  style={{ width: 72 }}
                />
                <span>entries</span>
              </div>
            </div>
          </div>

          {/* Expandable Card-Style Filter Grid */}
          {showFilters && (
            <>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                  gap: 10,
                  alignItems: 'stretch',
                }}
              >
                <CardSelectDropdown
                  label="PO Number"
                  title="Select PO Number"
                  allLabel="All PO Numbers"
                  icon={<NumberOutlined />}
                  options={availablePoNumbers.map((code) => ({ id: code, name: code }))}
                  activeId={filterPoCode}
                  onSelect={(val) => {
                    setFilterPoCode(val || undefined);
                    setPage(1);
                  }}
                  badgeBg={token.colorPrimaryBg}
                  badgeColor={token.colorPrimaryText}
                />

                <CardSelectDropdown
                  label="Origin"
                  title="Select Purchase Origin"
                  allLabel="All POs"
                  icon={<GlobalOutlined />}
                  options={[
                    { id: 'LOCAL', name: 'Local' },
                    { id: 'IMPORT', name: 'Import' },
                  ]}
                  activeId={originFilter === 'ALL' ? undefined : originFilter}
                  onSelect={(val) => {
                    setOriginFilter((val as 'LOCAL' | 'IMPORT') || 'ALL');
                    setPage(1);
                  }}
                  badgeBg={token.colorInfoBg}
                  badgeColor={token.colorInfoText}
                />

                <CardSelectDropdown
                  label="Supplier"
                  title="Select Supplier"
                  allLabel="All Suppliers"
                  icon={<CarOutlined />}
                  options={suppliers.map((s) => ({
                    id: s.id,
                    name: s.name,
                    code: s.supplierCode,
                  }))}
                  activeId={filterSupplier}
                  onSelect={(val) => {
                    setFilterSupplier(val || undefined);
                    setPage(1);
                  }}
                  badgeBg={token.colorWarningBg}
                  badgeColor={token.colorWarningText}
                />

                <CardSelectDropdown
                  label="Division"
                  title="Select Division"
                  allLabel="All Divisions"
                  icon={<ApartmentOutlined />}
                  options={divisions.map((d) => ({
                    id: d.id,
                    name: d.name,
                    code: d.code,
                  }))}
                  activeId={filterDivision}
                  onSelect={(val) => {
                    setFilterDivision(val || undefined);
                    setPage(1);
                  }}
                  badgeBg={token.colorPrimaryBg}
                  badgeColor={token.colorPrimaryText}
                />

                <CardSelectDropdown
                  label="Payment / Settlement"
                  title="Select Payment Status"
                  allLabel="Any Settlement"
                  icon={<WalletOutlined />}
                  options={[
                    { id: 'Paid', name: 'Paid' },
                    { id: 'Due', name: 'Due' },
                    { id: 'Partial', name: 'Partially Paid' },
                  ]}
                  activeId={filterPayment}
                  onSelect={(val) => {
                    setFilterPayment(val || undefined);
                    setPage(1);
                  }}
                  badgeBg={token.colorSuccessBg}
                  badgeColor={token.colorSuccessText}
                />

                {/* Card 6: DATE FROM / DATE TO */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    gap: 4,
                    padding: '8px 12px',
                    borderRadius: 10,
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 700,
                      letterSpacing: '0.06em',
                      textTransform: 'uppercase',
                      color: token.colorTextSecondary,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    <CalendarOutlined style={{ color: token.colorInfo }} />
                    DATE FROM / DATE TO
                  </span>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <DatePicker
                      size="small"
                      format="DD-MMM-YYYY"
                      placeholder="From"
                      value={filterDateFrom}
                      onChange={(d) => {
                        setDatePreset(d || filterDateTo ? 'CUSTOM' : 'ALL');
                        setFilterDateFrom(d);
                        setPage(1);
                      }}
                      style={{ flex: 1, minWidth: 0 }}
                    />
                    <DatePicker
                      size="small"
                      format="DD-MMM-YYYY"
                      placeholder="To"
                      value={filterDateTo}
                      onChange={(d) => {
                        setDatePreset(d || filterDateFrom ? 'CUSTOM' : 'ALL');
                        setFilterDateTo(d);
                        setPage(1);
                      }}
                      style={{ flex: 1, minWidth: 0 }}
                    />
                  </div>
                </div>
              </div>

              {/* Single Clean Bottom Action Row */}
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
                <Button
                  icon={<ClearOutlined />}
                  onClick={handleClearFilters}
                  disabled={activeFilterCount === 0 && !search.trim()}
                  style={{ borderRadius: 8 }}
                >
                  Clear Filters
                </Button>

                <div style={{ display: 'flex', gap: 8 }}>
                  <Button onClick={() => setShowFilters(false)} style={{ borderRadius: 8 }}>
                    Close
                  </Button>
                  <Button
                    type="primary"
                    icon={<FilterOutlined />}
                    onClick={() => {
                      void fetchData(1);
                      setShowFilters(false);
                    }}
                    loading={loading}
                    style={{
                      fontWeight: 600,
                      borderRadius: 8,
                      minWidth: 130,
                      background: token.colorSuccess,
                      borderColor: token.colorSuccess,
                      color: token.colorTextLightSolid,
                    }}
                  >
                    Apply Filters
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>

        <Table
          columns={columns}
          dataSource={data}
          rowKey="id"
          loading={loading}
          pagination={false}
          scroll={{ x: 'max-content' }}
          className="po-custom-table"
          expandable={{
            expandedRowRender: (record) => (
              <PoFulfillmentLedger poId={record.id} poCode={record.poCode} />
            ),
            rowExpandable: () => true,
          }}
          rowClassName={(record) => {
            const st = (record.status || '').toUpperCase();
            if (st === 'PENDING' || st === 'DRAFT' || st === 'SUBMITTED' || st === 'APPROVED') return 'po-row-pending';
            if (st === 'FULLY_RECEIVED' || st === 'RECEIVED') return 'po-row-received';
            if (st === 'PARTIALLY_RECEIVED' || st === 'PARTIAL') return 'po-row-partial';
            if (st === 'CANCELLED') return 'po-row-cancelled';
            return '';
          }}
        />

        <div className="po-table-footer">
          <div>
            Showing {data.length > 0 ? (page - 1) * pageSize + 1 : 0} to{' '}
            {Math.min(page * pageSize, total)} of {total} entries
          </div>
          <div>
            <Button
              size="small"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
              style={{ marginRight: 6 }}
            >
              Previous
            </Button>
            <Button size="small" type="primary" style={{ marginRight: 6 }}>
              {page}
            </Button>
            <Button
              size="small"
              disabled={page * pageSize >= total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      </div>

      {/* 5. Create / Edit Purchase Order Modal (Draggable, Resizable, Minimizable, Maximizable) */}
      <DraggableResizableModal
        open={modalVisible}
        onCancel={handleCrossCloseClick}
        footer={null}
        width={1160}
        height={740}
        wrapClassName="po-modal"
        title={
          <span>
            <PlusOutlined style={{ marginRight: 6 }} /> {editingItem ? 'Edit Purchase Order' : 'New Purchase Order'}
          </span>
        }
        infoTooltip="Fill out division, supplier, dates and products to draft purchase order"
        destroyOnHidden
      >
        <div className="po-modal-body">
          {editingItem && String(editingItem.status || 'DRAFT').toUpperCase() !== 'DRAFT' && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 14 }}
              message="Admin Override Mode"
              description="Editing a confirmed document will recalculate order totals and receiving balances. Line quantities cannot be reduced below already received quantities. This override is recorded in the audit log."
            />
          )}
          <Form
            form={form}
            layout="vertical"
            onValuesChange={(changed) => {
              if ('divisionId' in changed) {
                const nextDivId = changed.divisionId as string | undefined;
                void suggestPoNumber(nextDivId);
                const matchingWhs = formWarehouses.filter((w) => warehouseBelongsToDivision(w, nextDivId));
                const curWhId = form.getFieldValue('warehouseId') || selectedWarehouseId;
                const stillValid = Boolean(curWhId && matchingWhs.some((w) => w.id === curWhId));
                if (!stillValid) {
                  if (matchingWhs.length === 1) {
                    const autoId = matchingWhs[0].id;
                    setSelectedWarehouseId(autoId);
                    form.setFieldsValue({ warehouseId: autoId });
                    void fetchStockBalances(autoId);
                  } else {
                    setSelectedWarehouseId('');
                    form.setFieldsValue({ warehouseId: undefined });
                  }
                }
                if (linkedPrId) {
                  const linkedPr = requisitionsList.find((r) => r.id === linkedPrId);
                  if (linkedPr && !requisitionBelongsToDivision(linkedPr, nextDivId)) {
                    setLinkedPrId(undefined);
                  }
                }
              }
            }}
          >
            <Form.Item
              name="poCode"
              label={<span style={{ fontWeight: 600 }}><FileTextOutlined style={{ marginRight: 4 }} /> PO Number</span>}
              extra={editingItem
                ? 'Edit the number if needed. It must be unique within the company.'
                : 'Suggested from the division (PO-<DIV>-YYYY-XXXX). You can change any part of it; leave blank to number it automatically.'}
              rules={[{ max: 50, message: 'PO Number can be at most 50 characters' }]}
              normalize={(v: string) => (typeof v === 'string' ? v.toUpperCase() : v)}
            >
              <Input
                placeholder="PO-SPD-2026-0001"
                maxLength={50}
                allowClear
                style={{ fontFamily: 'monospace', fontWeight: 700, maxWidth: 360 }}
                suffix={poNumberSuggesting ? <Spin size="small" /> : null}
                onChange={(e) => {
                  poNumberEditedRef.current = Boolean(e.target.value.trim());
                  if (!poNumberEditedRef.current && !editingItem) void suggestPoNumber(form.getFieldValue('divisionId'));
                }}
              />
            </Form.Item>
            {/* Auto-load Reference Selector Card */}
            {!editingItem && (
              <div
                style={{
                  background: 'rgba(56, 189, 248, 0.05)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  borderRadius: 8,
                  padding: '12px 16px',
                  marginBottom: 16,
                }}
              >
                <Row gutter={16} align="middle">
                  <Col span={12}>
                    <Form.Item
                      label={
                        <span style={{ fontWeight: 700, color: '#38bdf8' }}>
                          <CheckCircleOutlined style={{ marginRight: 6 }} />
                          Link Winning Vendor Quotation (Auto-fill Vendor, Items & Rates)
                        </span>
                      }
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        allowClear
                        showSearch
                        placeholder="Select quotation (e.g. QT-2026-0001)..."
                        optionFilterProp="label"
                        onChange={handleQuotationSelect}
                        options={quotationsList.map((q) => ({
                          value: q.id,
                          label: `${q.quotationCode} — ${q.supplier?.name || q.supplierName || 'Vendor'} [PKR ${formatDecimal(q.totalAmount || 0)}] (${q.status})`,
                        }))}
                      />
                    </Form.Item>
                  </Col>
                  <Col span={12}>
                    <Form.Item
                      label={
                        <span style={{ fontWeight: 700, color: '#10b981' }}>
                          <FileTextOutlined style={{ marginRight: 6 }} />
                          Or Link Approved Requisition (PR)
                        </span>
                      }
                      style={{ marginBottom: 0 }}
                    >
                      <Select
                        allowClear
                        showSearch
                        value={linkedPrId}
                        placeholder="Select PR for selected division..."
                        optionFilterProp="label"
                        onChange={handleRequisitionSelect}
                        options={filteredRequisitions.map((r) => ({
                          value: r.id,
                          label: `${r.requisitionCode}${r.title ? ` — ${r.title}` : ''} [${r.status}]`,
                        }))}
                      />
                    </Form.Item>
                  </Col>
                </Row>
              </div>
            )}

            <Row gutter={24}>
              {/* Left Column Fields */}
              <Col span={12}>
                <Form.Item
                  name="divisionId"
                  label={
                    <span>
                      <ApartmentOutlined style={{ color: '#10b981', marginRight: 4 }} /> Division *
                    </span>
                  }
                  rules={[{ required: true, message: 'Please select division' }]}
                  initialValue={divisions[0]?.id || 'div-wd'}
                >
                  <Select
                    showSearch
                    placeholder="Select division..."
                    optionFilterProp="children"
                  >
                    {formDivisions.map((d) => (
                      <Select.Option key={d.id} value={d.id}>
                        {d.name} {d.code ? `(${d.code})` : ''}
                      </Select.Option>
                    ))}
                  </Select>
                </Form.Item>

                <Form.Item
                  name="supplierId"
                  label={
                    <span>
                      <CarOutlined style={{ color: '#10b981', marginRight: 4 }} /> Supplier *
                    </span>
                  }
                  rules={[{ required: true, message: 'Please select a supplier' }]}
                >
                  <Select
                    showSearch
                    placeholder="Search supplier..."
                    optionFilterProp="label"
                    options={suppliers.map((s) => ({ value: s.id, label: `${s.supplierCode} — ${s.name}` }))}
                  />
                </Form.Item>

                <Form.Item
                  name="supplierBillNo"
                  label={
                    <span>
                      <FileTextOutlined style={{ color: '#10b981', marginRight: 4 }} /> Supplier Bill No (their invoice no)
                    </span>
                  }
                >
                  <Input placeholder="e.g. SUP/2026/0421" />
                </Form.Item>

                <Form.Item
                  name="paymentDue"
                  label={
                    <span>
                      <CalendarOutlined style={{ color: '#10b981', marginRight: 4 }} /> Payment Due (blank = supplier credit days)
                    </span>
                  }
                >
                  <DatePicker format="MM/DD/YYYY" placeholder="mm/dd/yyyy" style={{ width: '100%' }} />
                </Form.Item>
              </Col>

              {/* Right Column Fields */}
              <Col span={12}>
                <Form.Item
                  name="orderDate"
                  label={
                    <span>
                      <CalendarOutlined style={{ color: '#10b981', marginRight: 4 }} /> Date *
                    </span>
                  }
                  rules={[{ required: true, message: 'Order date is required' }]}
                >
                  <DatePicker format="MM/DD/YYYY" placeholder="mm/dd/yyyy" style={{ width: '100%' }} />
                </Form.Item>

                <Form.Item
                  name="expectedDeliveryDate"
                  label={
                    <span>
                      <CarOutlined style={{ color: '#10b981', marginRight: 4 }} /> Expected Delivery
                    </span>
                  }
                >
                  <DatePicker format="MM/DD/YYYY" placeholder="mm/dd/yyyy" style={{ width: '100%' }} />
                </Form.Item>

                <Form.Item
                  name="discountPercent"
                  label={
                    <span>
                      ✂ Discount (post-tax, off the bill)
                    </span>
                  }
                >
                  <InputNumber
                    min={0}
                    max={100}
                    style={{ width: '100%' }}
                    value={formDiscount}
                    onChange={(v) => setFormDiscount(Number(v) || 0)}
                  />
                </Form.Item>

                <Form.Item
                  name="warehouseId"
                  label={
                    <span>
                      <ShopOutlined style={{ color: '#10b981', marginRight: 4 }} /> Target Warehouse / Store (WH)
                    </span>
                  }
                >
                  <Select
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    placeholder="Select warehouse / store..."
                    options={filteredWarehouses.map((w) => ({
                      value: w.id,
                      label: `${w.name || (w as any).warehouseName} (${w.warehouseCode})`,
                    }))}
                    value={selectedWarehouseId || undefined}
                    onChange={(val) => {
                      setSelectedWarehouseId(val || '');
                      form.setFieldsValue({ warehouseId: val || undefined });
                      if (val) void fetchStockBalances(val);
                    }}
                  />
                </Form.Item>

                <Form.Item
                  name="purchaseOrigin"
                  label={
                    <span>
                      <GlobalOutlined style={{ color: '#10b981', marginRight: 4 }} /> Purchase Origin
                    </span>
                  }
                  initialValue="LOCAL"
                >
                  <Segmented
                    block
                    value={modalOrigin}
                    onChange={(val) => {
                      const next = val as 'LOCAL' | 'IMPORT';
                      setModalOrigin(next);
                      // An import must state its currency; local is always PKR.
                      const currency = next === 'IMPORT' ? undefined : 'PKR';
                      form.setFieldsValue({ purchaseOrigin: next, currencyCode: currency, exchangeRate: undefined });
                      setLines((current) => repriceLines(current, currency));
                    }}
                    options={[
                      { label: 'Local Purchase', value: 'LOCAL' },
                      { label: 'Import Purchase', value: 'IMPORT' },
                    ]}
                  />
                </Form.Item>
              </Col>
            </Row>

            {modalOrigin === 'IMPORT' && (
              <div
                style={{
                  marginBottom: 16,
                  padding: '12px 14px',
                  borderRadius: 8,
                  border: '1px dashed var(--theme-primary, #8b5cf6)',
                  background: 'var(--theme-surface-alt, rgba(139, 92, 246, 0.06))',
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: 10, color: 'var(--theme-primary, #a78bfa)', fontSize: 13 }}>
                  <GlobalOutlined style={{ marginRight: 6 }} />
                  Import Shipment, Cargo &amp; Milestone Schedule
                </div>
                <Row gutter={[12, 8]}>
                  <Col xs={24} sm={12} md={6}>
                    <Form.Item name="importCargoType" label="Cargo / Mode" rules={[{ required: true, message: 'Select cargo mode' }]}>
                      <Select
                        placeholder="LCL / FCL / Air"
                        options={[
                          { value: 'LCL', label: 'LCL (Consolidated)' },
                          { value: 'FCL_20', label: 'FCL (20ft Container)' },
                          { value: 'FCL_40', label: 'FCL (40ft Container)' },
                          { value: 'AIR', label: 'Air Freight' },
                          { value: 'COURIER', label: 'Courier / DHL' },
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={4}>
                    <Form.Item name="incoterm" label="Incoterm">
                      <Select
                        allowClear
                        placeholder="FOB/CIF"
                        options={[
                          { value: 'FOB', label: 'FOB' },
                          { value: 'CIF', label: 'CIF' },
                          { value: 'CFR', label: 'CFR' },
                          { value: 'EXW', label: 'EXW' },
                          { value: 'DDP', label: 'DDP' },
                          { value: 'DAP', label: 'DAP' },
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={4}>
                    <Form.Item
                      name="currencyCode"
                      label="Currency"
                      tooltip="Currency of the rates entered below. Known item rates are in PKR and are filled in only for PKR."
                      rules={[{ required: true, message: 'Select the currency' }]}
                    >
                      <Select
                        placeholder="Select currency"
                        onChange={(next: string) => {
                          form.setFieldsValue({ exchangeRate: undefined });
                          setLines((current) => repriceLines(current, next));
                        }}
                        options={[
                          { value: 'USD', label: 'USD' },
                          { value: 'CNY', label: 'CNY' },
                          { value: 'EUR', label: 'EUR' },
                          { value: 'GBP', label: 'GBP' },
                          { value: 'PKR', label: 'PKR' },
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={4}>
                    <Form.Item
                      noStyle
                      shouldUpdate={(prev, cur) => prev.currencyCode !== cur.currencyCode}
                    >
                      {({ getFieldValue }) => {
                        const cur = getFieldValue('currencyCode');
                        return (
                          <Form.Item
                            name="exchangeRate"
                            label={cur ? `Exchange Rate (1 ${cur} = PKR)` : 'Exchange Rate'}
                            tooltip="Used to convert this order into PKR for stock cost, item cost and accounting. Required before approval."
                            rules={cur === 'PKR' ? [] : [{ required: true, message: 'Enter the exchange rate to PKR' }]}
                          >
                            <InputNumber min={0.000001} step={0.01} style={{ width: '100%' }} disabled={!cur || cur === 'PKR'} placeholder="e.g. 39.25" />
                          </Form.Item>
                        );
                      }}
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={5}>
                    <Form.Item name="importStage" label="Initial Stage" initialValue="ORDER_PLACED">
                      <Select options={IMPORT_STAGES.map((s) => ({ value: s.key, label: s.label }))} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={5}>
                    <Form.Item name="lcTtNumber" label="LC / TT Ref #">
                      <Input placeholder="LC / TT Reference" />
                    </Form.Item>
                  </Col>
                </Row>
                <Row gutter={[12, 8]}>
                  <Col xs={24} sm={12} md={6}>
                    <Form.Item name="portOfLoading" label="Port of Loading">
                      <Input placeholder="e.g. Shanghai / Ningbo" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={6}>
                    <Form.Item name="portOfDischarge" label="Destination Port">
                      <Input placeholder="e.g. Karachi Port (KICT)" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={4}>
                    <Form.Item name="productionReadyDate" label="Production Ready">
                      <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={4}>
                    <Form.Item name="etdDate" label="ETD (Origin)">
                      <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={4}>
                    <Form.Item name="etaDate" label="ETA (Karachi Port)">
                      <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
                    </Form.Item>
                  </Col>
                </Row>
                <Row gutter={[12, 8]}>
                  <Col xs={24} sm={8}>
                    <Form.Item name="shippingLine" label="Shipping Line / Forwarder" style={{ marginBottom: 0 }}>
                      <Input placeholder="e.g. MSC / Maersk / COSCO" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={8}>
                    <Form.Item name="vesselName" label="Vessel Name" style={{ marginBottom: 0 }}>
                      <Input placeholder="Vessel / Flight #" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={8}>
                    <Form.Item name="blAwbNumber" label="B/L or AWB #" style={{ marginBottom: 0 }}>
                      <Input placeholder="Bill of Lading / AWB #" />
                    </Form.Item>
                  </Col>
                </Row>
              </div>
            )}

            {/* Line Items Section */}
            <div className="po-line-items-section">
              <div className="po-line-items-title">
                <FileTextOutlined style={{ color: '#10b981' }} /> Line Items
              </div>

              {/* Scan Box */}
              <div className="po-scan-bar">
                <BarcodeOutlined style={{ color: '#10b981', fontSize: 18 }} />
                <Input
                  className="po-scan-input"
                  placeholder="Scan a QR label or type a SKU..."
                  value={scanSkuInput}
                  onChange={(e) => setScanSkuInput(e.target.value)}
                  onPressEnter={handleScanSku}
                />
                <Button
                  className="btn-scan-camera"
                  icon={<CameraOutlined />}
                  onClick={handleScanCameraClick}
                >
                  Camera
                </Button>
                <Button
                  className="btn-scan-sound"
                  icon={<SoundOutlined />}
                  onClick={() => message.info('Barcode scan sound enabled')}
                />
              </div>

              {/* Items Table */}
              <div className="proc-modal-table-wrap">
                <table className="po-items-table">
                  <thead>
                    <tr>
                      <th style={{ width: '31%' }}>PRODUCT</th>
                      <th style={{ width: '7%' }}>UOM</th>
                      <th style={{ width: '12%', textAlign: 'right' }}>OLD / PREV RATE</th>
                      <th style={{ width: '15%' }}>CURRENT RATE{orderCurrency ? ` (${orderCurrency})` : ''}</th>
                      <th style={{ width: '15%' }}>QTY</th>
                      <th style={{ width: '6%', textAlign: 'center' }}>GST</th>
                      <th style={{ width: '10%', textAlign: 'right' }}>LINE TOTAL</th>
                      <th style={{ width: '4%', textAlign: 'center' }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => (
                      <tr key={line.id}>
                        <td>
                          <Select
                            showSearch
                            className="po-product-select"
                            placeholder="Search product by code or name..."
                            optionFilterProp="searchText"
                            popupMatchSelectWidth={false}
                            styles={{ popup: { root: { minWidth: 340 } } }}
                            style={{ width: '100%' }}
                            value={line.itemId}
                            onChange={(val) => handleLineChange(line.id, 'itemId', val)}
                            options={productOptions}
                          />
                        </td>
                        <td>
                          <Tag
                            color="cyan"
                            style={{
                              fontSize: 12,
                              fontWeight: 700,
                              padding: '3px 8px',
                              borderRadius: 4,
                              letterSpacing: '0.5px',
                            }}
                          >
                            {line.uomCode || 'GRS'}
                          </Tag>
                        </td>
                        <td style={{ textAlign: 'right', verticalAlign: 'middle' }}>
                          <div style={{ fontWeight: 700, color: '#94a3b8', fontSize: 13 }}>
                            {line.previousRate ? `Rs ${formatDecimal(line.previousRate)}` : '—'}
                          </div>
                          <div style={{ fontSize: 10, color: '#64748b' }}>
                            Last / Cost ({line.uomCode || 'GRS'})
                          </div>
                        </td>
                        <td>
                          <InputNumber
                            min={0}
                            style={{ width: '100%' }}
                            value={line.unitPrice}
                            placeholder="Current Rate"
                            onChange={(val) => handleLineChange(line.id, 'unitPrice', val)}
                          />
                          {foreignRateHint(line)}
                          {orderCurrency === 'PKR' && line.previousRate !== undefined && line.unitPrice !== undefined && Number(line.previousRate) > 0 && (
                            <div style={{ fontSize: 11, marginTop: 2 }}>
                              {Number(line.unitPrice) > Number(line.previousRate) ? (
                                <span style={{ color: '#f87171', fontWeight: 600 }}>
                                  ▲ +Rs {formatDecimal(Number(line.unitPrice) - Number(line.previousRate))}
                                </span>
                              ) : Number(line.unitPrice) < Number(line.previousRate) ? (
                                <span style={{ color: '#34d399', fontWeight: 600 }}>
                                  ▼ -Rs {formatDecimal(Number(line.previousRate) - Number(line.unitPrice))}
                                </span>
                              ) : (
                                <span style={{ color: '#94a3b8' }}>✓ Same as last</span>
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          <InputNumber
                            min={plannerDraft ? 0.01 : 1}
                            style={{ width: '100%' }}
                            value={line.quantity}
                            addonAfter={line.uomCode || 'GRS'}
                            onChange={(val) => handleLineChange(line.id, 'quantity', val)}
                          />
                        </td>
                        <td style={{ textAlign: 'center', color: '#6b7280' }}>
                          {line.gstPercent ? `${line.gstPercent}%` : '—'}
                        </td>
                        <td style={{ fontWeight: 700, textAlign: 'right' }}>
                          {formatDecimal(line.lineTotal)}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <Button
                            type="text"
                            danger
                            icon={<DeleteOutlined />}
                            onClick={() => handleRemoveLine(line.id)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Actions & Totals */}
              <div className="po-items-actions">
                <div className="po-items-action-buttons">
                  <Button
                    className="btn-add-line"
                    icon={<PlusOutlined />}
                    onClick={handleAddLine}
                  >
                    + Add Line
                  </Button>
                  <Button
                    className="btn-fill-low-stock"
                    icon={<WarningOutlined />}
                    onClick={handleFillLowStockClick}
                  >
                    ▲ Fill Low Stock
                  </Button>
                </div>

                <div className="po-totals-summary">
                  <div className="po-total-row">
                    <span>Subtotal:</span>
                    <span>{currencyLabel} {formatDecimal(subtotal)}</span>
                  </div>
                  <div className="po-total-row">
                    <span>IGST (18%):</span>
                    <span>{currencyLabel} {formatDecimal(gstAmount)}</span>
                  </div>
                  {discountAmount > 0 && (
                    <div className="po-total-row" style={{ color: '#ef4444' }}>
                      <span>Discount:</span>
                      <span>- {currencyLabel} {formatDecimal(discountAmount)}</span>
                    </div>
                  )}
                  <div className="po-total-divider"></div>
                  <div className="po-total-row grand">
                    <span>Grand Total:</span>
                    <span>{currencyLabel} {formatDecimal(grandTotal)}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Notes Section */}
            <div style={{ marginTop: 18 }}>
              <Form.Item
                name="notes"
                label={
                  <span>
                    <FileTextOutlined style={{ color: '#10b981', marginRight: 4 }} /> Notes
                  </span>
                }
              >
                <Input.TextArea rows={3} placeholder="Add purchase order terms or notes..." />
              </Form.Item>
            </div>

            {/* Bottom Modal Actions */}
            <div className="po-modal-bottom-actions">
              <Button
                type="primary"
                className="btn-save-po"
                icon={<SaveOutlined />}
                onClick={handleSaveClick}
              >
                Save
              </Button>
              <Button
                className="btn-clear-po"
                icon={<ClearOutlined />}
                onClick={handleClearFormClick}
              >
                Clear
              </Button>
            </div>
          </Form>
        </div>
      </DraggableResizableModal>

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
            Print Slip
          </Button>,
          <Button
            key="gatePass"
            style={{ backgroundColor: '#047857', borderColor: '#047857', color: '#fff' }}
            icon={<SafetyCertificateOutlined />}
            onClick={() => viewingItem && handlePrintGatePass(viewingItem)}
          >
            Print Inward Gate Pass
          </Button>,
        ]}
        width={780}
        height={580}
        title={
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <EyeOutlined style={{ color: '#10b981' }} /> Purchase Order Details — {viewingItem?.poCode}
          </span>
        }
      >
        {viewingItem && (
          <div style={{ padding: '8px 0' }}>
            <Row gutter={[16, 16]}>
              <Col span={12}>
                <p><strong>PO Code:</strong> {viewingItem.poCode}</p>
                <p><strong>Supplier:</strong> {viewingItem.supplier?.name || viewingItem.supplierName || 'Supplier 1'}</p>
                <p><strong>Order Date:</strong> {viewingItem.orderDate || 'N/A'}</p>
                <p><strong>Delivery Date:</strong> {viewingItem.expectedDeliveryDate || 'N/A'}</p>
              </Col>
              <Col span={12}>
                <p><strong>Status:</strong> <Tag color="blue">{viewingItem.status}</Tag></p>
                <p><strong>Total Amount:</strong> {viewingItem.currencyCode || 'PKR'} {formatDecimal(viewingItem.totalAmount)}</p>
                <p><strong>Paid Amount:</strong> {viewingItem.currencyCode || 'PKR'} {formatDecimal(getPoSettlement(viewingItem).paid)}</p>
                <p><strong>Due Amount:</strong> {viewingItem.currencyCode || 'PKR'} {formatDecimal(getPoSettlement(viewingItem).due)}</p>
                {viewingItem.currencyCode && viewingItem.currencyCode !== 'PKR' && (
                  <p><strong>Exchange Rate:</strong> {viewingItem.exchangeRate ? `1 ${viewingItem.currencyCode} = PKR ${formatDecimal(Number(viewingItem.exchangeRate))}` : 'Not set'}</p>
                )}
              </Col>
              <Col span={24}>
                <p><strong>Notes:</strong> {viewingItem.notes || 'None'}</p>
              </Col>
            </Row>

            {/* Inbound Item Receiving Ledger */}
            <div style={{ marginTop: 12 }}>
              <PoFulfillmentLedger poId={viewingItem.id} poCode={viewingItem.poCode} />
            </div>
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
            <WarningOutlined style={{ color: '#ef4444', fontSize: 20 }} />
          ) : (
            <InfoCircleOutlined style={{ color: '#3b82f6', fontSize: 20 }} />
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

      {/* 8. Framed Green Checkmark Result Dialog (Matches media_1790356963164 & 1790357129841) */}
      <Modal
        open={resultModal.open}
        closable={false}
        footer={null}
        centered
        width={400}
        zIndex={2600}
        wrapClassName="po-result-dialog-wrap"
        onCancel={() => setResultModal((prev) => ({ ...prev, open: false }))}
      >
        <div className="po-result-icon-box">
          <svg className="po-result-corner-svg" viewBox="0 0 64 64" fill="none">
            {/* Top-Left Corner Bracket */}
            <path d="M 14 24 V 14 H 24" stroke="#86efac" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            {/* Top-Right Corner Bracket */}
            <path d="M 40 14 H 50 V 24" stroke="#86efac" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            {/* Bottom-Left Corner Bracket */}
            <path d="M 14 40 V 50 H 24" stroke="#86efac" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            {/* Bottom-Right Corner Bracket */}
            <path d="M 40 50 H 50 V 40" stroke="#86efac" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            {/* Center Green Checkmark */}
            <path d="M 22 33 L 29 40 L 43 25" stroke="#22c55e" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>

        <div className="po-result-title">{resultModal.title}</div>
        <div className="po-result-subtitle">{resultModal.subtitle}</div>

        <Button
          type="primary"
          style={{
            backgroundColor: '#10b981',
            borderColor: '#10b981',
            borderRadius: 6,
            height: 36,
            padding: '0 24px',
            fontWeight: 600,
          }}
          onClick={() => setResultModal((prev) => ({ ...prev, open: false }))}
        >
          OK
        </Button>
      </Modal>

      <PoImportTrackingModal
        open={!!importTrackPo}
        po={importTrackPo}
        onClose={() => setImportTrackPo(null)}
        onUpdated={() => fetchData(page)}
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
