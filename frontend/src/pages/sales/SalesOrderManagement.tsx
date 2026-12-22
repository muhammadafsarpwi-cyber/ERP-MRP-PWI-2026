import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert, App, Button, Checkbox, Col, DatePicker, Descriptions, Divider, Dropdown, Form, Input, InputNumber,
  Modal, Pagination, Row, Select, Table, Tag, Tooltip, theme,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  BuildOutlined, CheckCircleOutlined, CheckOutlined, DatabaseOutlined, DeleteOutlined, DownloadOutlined,
  EditOutlined, EyeOutlined, FileExcelOutlined, FilePdfOutlined, FilterOutlined, MoreOutlined, PlusOutlined,
  PrinterOutlined, ReloadOutlined, RollbackOutlined, SendOutlined, ShoppingCartOutlined, StopOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import apiService from '../../services/api';
import { useSheetDivisions } from '../../components/sales/SheetGuide';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { SalesOrderSheetForm } from '../../components/sales/SalesOrderSheetForm';
import { SalesSheetTitle, unitTotals } from '../../components/sales/SalesSheet';
import { formatDecimal, formatNumber, formatSmartCurrency } from '../../utils/numberFormat';
import { ERPLine, DraggableResizableModal, SaveResultDialog, PreConfirmVerificationCard, TableColumnSelector, useColumnVisibility } from '../../components/shared';
import type { SaveResultData, SaveResultPhase } from '../../components/shared/SaveResultDialog';
import { resolveEffectiveTaxPercent, summarizeLinesTaxVerification } from '../../utils/salesTaxVerification';
import { matchesTabRefresh, TAB_REFRESH_EVENT, triggerTabRefresh } from '../../services/tabSessionCache';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import { usePermission } from '../../hooks/usePermission';
import dayjs from 'dayjs';
import isSameOrBefore from 'dayjs/plugin/isSameOrBefore';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import {
  MonthActivity, StatusView, STATUS_VIEWS, buildSalesOrderReport, canViewSalesAmounts, inStatuses, isCancelled,
  normalizeSalesUomCode, resolveDivisionScope, resolveOrderLineUom,
  summarizeSalesOrderKpis,
} from './salesOrderRegister.util';
import {
  Amount, AmountAccess, MonthActivityStrip, OrderItemsTable, OrderStatusTag, QuantityCell, SalesOrderDetail,
  SalesOrderOverview, SocNumberCell, StatusPills,
  formatOrderDate, useSocVars,
} from './SalesOrderRegisterParts';
import {
  SalesAnalyticsReport, exportSalesAnalyticsExcel, exportSalesAnalyticsPdf, printSalesAnalyticsReport,
} from './salesAnalyticsExport';
import { SA_TABLE_EXPANDABLE } from './salesAnalyticsUi';
import './SalesInvoiceManagement.css';
import { printSalesOrderDocument, printLoadingAdviceSlip } from '../../utils/printTemplates';
import {
  getCompanyName,
  openWhatsAppWithTemplate,
} from '../../utils/whatsappTemplateRenderer';

dayjs.extend(isSameOrBefore);
dayjs.extend(isSameOrAfter);

export { normalizeSalesUomCode, resolveDivisionDefaultUom, resolveOrderLineUom, resolveOrderUomLabel, summarizeSalesOrderKpis } from './salesOrderRegister.util';

interface SalesOrder {
  id: string;
  orderNumber: string;
  customerId: string;
  customerPo?: string | null;
  customerPoDate?: string | null;
  customerName?: string;
  companyName?: string;
  customer?: {
    id: string;
    customerCode?: string;
    name?: string;
    companyName?: string;
    legalName?: string;
  };
  divisionId?: string | null;
  division?: {
    id: string;
    divisionCode: string;
    name: string;
  };
  sectionId?: string | null;
  section?: {
    id: string;
    name: string;
    sectionCode?: string;
  };
  shipToAddress?: string;
  billToAddress?: string;
  orderDate: string;
  deliveryDate: string;
  currency: string;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  freightAmount: number;
  totalAmount: number;
  status: string;
  notes?: string;
  items?: any[];
  itemFulfillment?: any[];
  relatedQuotation?: {
    id: string;
    quotationNumber: string;
    quotationDate?: string;
    status?: string;
    totalAmount?: number;
  } | null;
  linkedProductionOrders?: Array<{
    id: string;
    orderNumber: string;
    itemId: string;
    status: string;
    plannedQuantity: number;
    completedQuantity: number;
  }>;
  linkedDeliveries?: Array<{
    id: string;
    deliveryNumber: string;
    deliveryDate: string;
    status: string;
    totalAmount: number;
  }>;
  linkedInvoices?: Array<{
    id: string;
    invoiceNumber: string;
    invoiceDate: string;
    status: string;
    totalAmount: number;
    paidAmount?: number;
  }>;
}

const STATUS_OPTIONS = ['Draft', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Closed', 'Cancelled'];

/** The orders API returns at most 500 rows a page. */
const SUMMARY_PAGE_SIZE = 500;

interface OrderFilters {
  search?: string;
  divisionId?: string;
  currency?: string;
  customerId?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
}
const NO_FILTERS: OrderFilters = {};
/** Select value for "All divisions"; the filter itself stores no division. */
const ALL_DIVISIONS = 'ALL';

/** Query parameters for everything but the status, which the pills also control. */
const filterParams = ({ status: _status, ...rest }: OrderFilters): Record<string, string> =>
  Object.fromEntries(Object.entries(rest).filter(([, value]) => Boolean(value))) as Record<string, string>;

export interface ResolvedOrderCustomer {
  name: string;
  code: string;
  displayWithCode: string;
}

export function resolveSalesOrderCustomer(
  record: any,
  customersList: Array<{ id: string; name?: string; companyName?: string; customerCode?: string }> = [],
): ResolvedOrderCustomer {
  if (!record) return { name: '-', code: '', displayWithCode: '-' };
  const c = typeof record.customer === 'object' && record.customer !== null ? record.customer : undefined;
  const targetId = record.customerId || (typeof record.customer === 'string' ? record.customer : c?.id);
  const found = targetId ? customersList.find((item) => item.id === targetId) : undefined;

  const code = String(
    c?.customerCode ||
    found?.customerCode ||
    record.customerCode ||
    '',
  ).trim();

  const name = String(
    c?.companyName ||
    c?.name ||
    c?.legalName ||
    found?.companyName ||
    found?.name ||
    record.companyName ||
    record.customerName ||
    '',
  ).trim();

  const safeName = name || code || '-';
  const displayWithCode = code && safeName && safeName !== code ? `[${code}] ${safeName}` : safeName;
  return { name: safeName, code, displayWithCode };
}

export function buildSalesOrderPayload(values: any, lineItems: ERPLine[], editingOrderNumber?: string): any {
  let orderNumber: string | undefined;
  if (editingOrderNumber && String(editingOrderNumber).trim()) {
    orderNumber = String(editingOrderNumber).trim();
  } else if (values.socNumber) {
    const socNum = String(values.socNumber).trim();
    orderNumber = socNum ? (socNum.toUpperCase().startsWith('SOC-') ? socNum : `SOC-${socNum}`) : undefined;
  }

  // Filter out empty rows where itemId is blank or unselected
  const validLines = lineItems.filter(
    (l) => l.itemId && typeof l.itemId === 'string' && l.itemId.trim() !== '',
  );

  let calculatedSubtotal = 0;
  let calculatedTax = 0;

  const mappedItems = validLines.map((l) => {
    const qty = Number(l.quantity || 1);
    const rate = Number(l.rate || 0);
    const disc = Number(l.discountPercent || 0);
    const taxPct = l.taxPercent !== undefined && l.taxPercent !== null ? Number(l.taxPercent) : 18;
    const baseAmt = Math.round(qty * rate * (1 - disc / 100) * 100) / 100;
    const taxAmt = Math.round(baseAmt * (taxPct / 100) * 100) / 100;
    const lineTot = Math.round((baseAmt + taxAmt) * 100) / 100;
    calculatedSubtotal += baseAmt;
    calculatedTax += taxAmt;
    return {
      itemId: l.itemId,
      description: l.itemName || l.itemCode || 'Item',
      quantity: qty,
      uomId: l.uomId || 'b932052f-141f-4d78-9baf-7025e5302442',
      unitPrice: rate,
      discountPercent: disc,
      taxAmount: taxAmt,
      lineTotal: lineTot,
    };
  });

  const roundedSubtotal = Math.round(calculatedSubtotal * 100) / 100;
  const roundedTax = Math.round(calculatedTax * 100) / 100;
  const orderDiscount = Number(values.discountAmount || 0);
  const orderFreight = Number(values.freightAmount || 0);

  const payload: any = {
    ...values,
    orderNumber,
    subtotal: roundedSubtotal,
    taxAmount: roundedTax,
    totalAmount: Math.round((roundedSubtotal - orderDiscount + roundedTax + orderFreight) * 100) / 100,
    items: mappedItems,
  };

  // Prevent forbidden non-whitelisted property errors
  delete payload.socNumber;
  if (!orderNumber) {
    delete payload.orderNumber;
  }

  // Validate UUID format for divisionId, sectionId, and quotationId or delete if invalid/empty
  const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  if (!payload.divisionId || !uuidRegex.test(String(payload.divisionId).trim())) {
    delete payload.divisionId;
  }
  if (!payload.sectionId || !uuidRegex.test(String(payload.sectionId).trim())) {
    delete payload.sectionId;
  }
  if (!payload.quotationId || !uuidRegex.test(String(payload.quotationId).trim())) {
    delete payload.quotationId;
  }

  // Sanitize empty strings for date and text fields
  if (payload.deliveryDate !== undefined) {
    const d = String(payload.deliveryDate || '').trim();
    payload.deliveryDate = d ? d : null;
  }
  if (payload.orderDate !== undefined) {
    const d = String(payload.orderDate || '').trim();
    if (!d) delete payload.orderDate;
  }
  if (payload.customerPo !== undefined) {
    const po = String(payload.customerPo || '').trim();
    payload.customerPo = po ? po : null;
  }
  if (payload.customerPoDate !== undefined) {
    const poDate = String(payload.customerPoDate || '').trim();
    payload.customerPoDate = poDate ? poDate : null;
  }
  if (payload.shipToAddress !== undefined && typeof payload.shipToAddress === 'string') {
    payload.shipToAddress = payload.shipToAddress.trim() || null;
  }
  if (payload.billToAddress !== undefined && typeof payload.billToAddress === 'string') {
    payload.billToAddress = payload.billToAddress.trim() || null;
  }
  if (payload.notes !== undefined && typeof payload.notes === 'string') {
    payload.notes = payload.notes.trim() || null;
  }

  return payload;
}

export interface ChangeDiffItem {
  field: string;
  oldVal: string;
  newVal: string;
}

export function computeOrderChanges(
  original: SalesOrder | null,
  values: any,
  currentLines: ERPLine[],
  customersList: Array<{ id: string; name?: string; companyName?: string; contactPerson?: string; customerCode?: string }>,
  divisionsList: Array<{ id: string; divisionCode: string; name: string }>,
): ChangeDiffItem[] {
  if (!original || !values) return [];
  const diffs: ChangeDiffItem[] = [];

  // 1. SOC Number
  const oldSoc = original.orderNumber || '-';
  const rawNewSoc = values.socNumber ? String(values.socNumber).trim() : '';
  const newSoc = rawNewSoc ? (rawNewSoc.toUpperCase().startsWith('SOC-') ? rawNewSoc : `SOC-${rawNewSoc}`) : oldSoc;
  if (oldSoc !== newSoc && rawNewSoc) {
    diffs.push({ field: 'SOC Number', oldVal: oldSoc, newVal: newSoc });
  }

  // 1b. Customer PO #
  const oldPo = (original.customerPo || '').trim() || '-';
  const newPo = (values.customerPo ? String(values.customerPo).trim() : '') || '-';
  if (oldPo !== newPo) {
    diffs.push({ field: 'Customer PO #', oldVal: oldPo, newVal: newPo });
  }

  // 2. Customer
  if (values.customerId && values.customerId !== original.customerId) {
    const oldC = customersList.find(c => c.id === original.customerId);
    const newC = customersList.find(c => c.id === values.customerId);
    diffs.push({
      field: 'Customer',
      oldVal: oldC?.name || oldC?.companyName || original.customer?.companyName || original.customer?.name || 'Previous Customer',
      newVal: newC?.name || newC?.companyName || 'New Customer',
    });
  }

  // 3. Division
  if (values.divisionId && values.divisionId !== original.divisionId) {
    const oldD = divisionsList.find(d => d.id === original.divisionId);
    const newD = divisionsList.find(d => d.id === values.divisionId);
    diffs.push({
      field: 'Division',
      oldVal: oldD?.name || original.division?.name || 'None',
      newVal: newD?.name || 'New Division',
    });
  }

  // 4. Order Date
  const oldDate = original.orderDate ? dayjs(original.orderDate).format('YYYY-MM-DD') : '-';
  const newDate = values.orderDate ? dayjs(values.orderDate).format('YYYY-MM-DD') : oldDate;
  if (oldDate !== '-' && newDate !== oldDate) {
    diffs.push({ field: 'Order Date', oldVal: oldDate, newVal: newDate });
  }

  // 5. Delivery Date
  const oldDelDate = original.deliveryDate ? dayjs(original.deliveryDate).format('YYYY-MM-DD') : '-';
  const newDelDate = values.deliveryDate ? dayjs(values.deliveryDate).format('YYYY-MM-DD') : oldDelDate;
  if (oldDelDate !== '-' && newDelDate !== oldDelDate) {
    diffs.push({ field: 'Delivery Date', oldVal: oldDelDate, newVal: newDelDate });
  }

  // 6. Line items count & Total Amount
  const oldItemsCount = original.items?.length || 0;
  const newItemsCount = currentLines.filter(l => Boolean(l.itemId)).length;
  if (oldItemsCount !== newItemsCount) {
    diffs.push({ field: 'Line Items', oldVal: `${oldItemsCount} item(s)`, newVal: `${newItemsCount} item(s)` });
  }

  const oldTotal = Number(original.totalAmount || 0);
  const newTotal = currentLines.reduce((sum, l) => {
    const q = Number(l.quantity || 0);
    const r = Number(l.rate || 0);
    const d = Number(l.discountPercent || 0);
    const t = Number(l.taxPercent ?? 18);
    const base = q * r * (1 - d / 100);
    return sum + (base * (1 + t / 100));
  }, 0);
  if (Math.abs(oldTotal - newTotal) > 1) {
    diffs.push({
      field: 'Total Amount',
      oldVal: `${original.currency || 'PKR'} ${formatNumber(oldTotal)}`,
      newVal: `${values.currency || original.currency || 'PKR'} ${formatNumber(newTotal)}`,
    });
  }

  return diffs;
}

const SalesOrderManagement: React.FC = () => {
  const { message, modal } = App.useApp();
  const {
    can, isAdmin, user, permissions, isLoaded, divisionsUnrestricted, allowedDivisions, permissionDivisionScopes,
  } = usePermission();
  const navigate = useNavigate();
  const canCreate = can('sales.orders.create');
  const canUpdate = can('sales.orders.update');
  const canApprove = can('sales.orders.approve');
  const canDelete = can('sales.orders.delete');
  const canExport = can('sales.orders.export');
  const canPrint = can('sales.orders.print');
  const canRevertDelivery = can('sales.orders.revert_delivery');

  const [data, setData] = useState<SalesOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sortBy, setSortBy] = useState<'orderDate' | 'orderNumber' | 'division' | 'customer' | 'totalQty' | 'totalAmount'>('orderNumber');
  const [sortOrder, setSortOrder] = useState<'ASC' | 'DESC'>('ASC');

  const [statusView, setStatusView] = useState<StatusView>('ALL');

  // Filters are edited as a draft and queried only once applied.
  const [draft, setDraft] = useState<OrderFilters>(NO_FILTERS);
  const [applied, setApplied] = useState<OrderFilters>(NO_FILTERS);
  const [searchText, setSearchText] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);

  /** All orders matching the applied filters (see loadSummary). */
  const [matching, setMatching] = useState<SalesOrder[]>([]);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [monthActivity, setMonthActivity] = useState<MonthActivity | null>(null);
  const [monthLoading, setMonthLoading] = useState(true);
  const [monthFailed, setMonthFailed] = useState(false);

  // Amounts start masked on every visit; the choice is never stored.
  const amountsAllowed = canViewSalesAmounts(user, permissions || [], isAdmin);
  const [amountsShown, setAmountsShown] = useState(false);
  const amounts: AmountAccess = {
    allowed: amountsAllowed,
    visible: amountsAllowed && amountsShown,
    onToggle: () => setAmountsShown((shown) => !shown),
  };
  const socVars = useSocVars();

  // Modals
  const [modalVisible, setModalVisible] = useState(false);
  const [detailVisible, setDetailVisible] = useState(false);
  const [detailItem, setDetailItem] = useState<SalesOrder | null>(null);
  const [editingItem, setEditingItem] = useState<SalesOrder | null>(null);

  // Save confirmation & SaveResultDialog states
  const [confirmOrderVisible, setConfirmOrderVisible] = useState(false);
  // H7: Administrator override edit of a non-draft order needs a recorded reason.
  const [adminEditReason, setAdminEditReason] = useState('');
  const [pendingOrderValues, setPendingOrderValues] = useState<any>(null);
  const [saveResultOpen, setSaveResultOpen] = useState(false);
  const [saveResultPhase, setSaveResultPhase] = useState<SaveResultPhase>('loading');
  const [saveResultData, setSaveResultData] = useState<SaveResultData | null>(null);
  const [saveResultError, setSaveResultError] = useState<string | undefined>(undefined);
  const [saveResultSuccessTitle, setSaveResultSuccessTitle] = useState<string>('Successful');
  const [saveResultRetry, setSaveResultRetry] = useState<(() => void) | undefined>(undefined);
  const [form] = Form.useForm();
  const [lineItems, setLineItems] = useState<ERPLine[]>([]);
  const [companyId, setCompanyId] = useState('');
  const [customers, setCustomers] = useState<Array<{ id: string; name?: string; companyName?: string; contactPerson?: string; customerCode?: string; divisionId?: string | null }>>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string }>>([]);
  const [divisions, setDivisions] = useState<Array<{ id: string; divisionCode: string; name: string }>>([]);
  const [divisionsLoaded, setDivisionsLoaded] = useState(false);
  const [sections, setSections] = useState<Array<{ id: string; name: string; sectionCode?: string; divisionId?: string }>>([]);
  const { token } = theme.useToken();
  const [selectedDivision, setSelectedDivision] = useState<string | undefined>(undefined);
  const { only: onlyDivision } = useSheetDivisions(divisions);
  const selectedCustomerId = Form.useWatch('customerId', form);
  const watchedOrderDate = Form.useWatch('orderDate', form);
  const watchedSocNumber = Form.useWatch('socNumber', form);
  const [customerCreditStatus, setCustomerCreditStatus] = useState<any>(null);
  const [creditOverrideModal, setCreditOverrideModal] = useState<{
    open: boolean;
    policy?: any;
    message?: string;
    mode: 'save' | 'action';
    saveValues?: any;
    actionId?: string;
    actionName?: string;
  } | null>(null);
  const [creditOverrideReason, setCreditOverrideReason] = useState('');

  useEffect(() => {
    if (!modalVisible || !selectedCustomerId) {
      setCustomerCreditStatus(null);
      return;
    }
    const validLines = lineItems.filter((l) => l.itemId && String(l.itemId).trim() !== '');
    const orderEstTotal = summarizeLinesTaxVerification(validLines, 18).grandTotal;
    apiService
      .get<any>(`/sales/receipts/customer/${selectedCustomerId}/credit-status`, {
        proposedAmount: Math.round(orderEstTotal * 100) / 100,
      })
      .then((res) => setCustomerCreditStatus(res?.data || res))
      .catch(() => setCustomerCreditStatus(null));
  }, [modalVisible, selectedCustomerId, lineItems]);

  // Downstream Workflow: Delivery / Loading Advice Modal State
  interface DeliveryLineItem {
    salesOrderItemId: string;
    itemId?: string;
    itemCode?: string;
    description: string;
    uom: string;
    orderedQuantity: number;
    deliveredQuantity: number;
    remainingQuantity: number;
    quantity: number;
  }
  const [deliveryModalVisible, setDeliveryModalVisible] = useState(false);
  const [deliveryOrder, setDeliveryOrder] = useState<SalesOrder | null>(null);
  const [deliveryItems, setDeliveryItems] = useState<DeliveryLineItem[]>([]);
  const [deliveryWarehouseId, setDeliveryWarehouseId] = useState<string | undefined>(undefined);
  const [deliveryDate, setDeliveryDate] = useState<string>(dayjs().format('YYYY-MM-DD'));
  const [deliveryCarrier, setDeliveryCarrier] = useState<string>('');
  const [deliveryTracking, setDeliveryTracking] = useState<string>('');
  const [deliveryNotes, setDeliveryNotes] = useState<string>('');

  // Downstream Workflow: Production Planning Modal State
  interface ProdPlanningLine {
    salesOrderItemId: string;
    itemId: string;
    itemCode?: string;
    description: string;
    uom: string;
    orderedQuantity: number;
    producedQuantity: number;
    availableStock: number;
    shortageQuantity: number;
    plannedQuantity: number;
    selected: boolean;
  }
  const [productionModalVisible, setProductionModalVisible] = useState(false);
  const [prodOrder, setProdOrder] = useState<SalesOrder | null>(null);
  const [prodItem, setProdItem] = useState<any | null>(null);
  const [prodItemsList, setProdItemsList] = useState<ProdPlanningLine[]>([]);
  const [prodQuantity, setProdQuantity] = useState<number>(0);
  const [prodStartDate, setProdStartDate] = useState<string>(dayjs().format('YYYY-MM-DD'));
  const [prodEndDate, setProdEndDate] = useState<string>(dayjs().add(7, 'day').format('YYYY-MM-DD'));
  const [submittingAction, setSubmittingAction] = useState(false);

  // Dedicated Workflow Confirmation Modal State (with full item-wise breakdown)
  const [confirmModalVisible, setConfirmModalVisible] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<{
    record: SalesOrder;
    action: string;
    actionLabel: string;
    items: any[];
  } | null>(null);
  const [confirmActionLoading, setConfirmActionLoading] = useState(false);
  // Audited lifecycle actions (cancel / close / reopen / revert / delete) need a reason;
  // an Administrator may also force the action past downstream documents.
  const [lifecycleReason, setLifecycleReason] = useState('');
  const [lifecycleForce, setLifecycleForce] = useState(false);
  const LIFECYCLE_ACTIONS = ['cancel', 'close', 'reopen', 'revert-delivery', 'delete'];
  /** Closing a fully delivered order and recycling a draft are routine; every other lifecycle action needs a reason. */
  const lifecycleReasonRequired = (t: { action: string; record: SalesOrder }) => {
    const st = String(t.record.status || '').toLowerCase();
    if (t.action === 'close') return st !== 'delivered';
    if (t.action === 'delete') return st !== 'draft';
    return true;
  };

  useEffect(() => {
    const erpUser = localStorage.getItem('erp_user');
    if (erpUser) {
      try { const p = JSON.parse(erpUser); if (p?.defaultCompanyId) setCompanyId(p.defaultCompanyId); } catch { /* ignore */ }
    }
    (async () => {
      try {
        const combinedMap = new Map<string, any>();
        // 1. Fetch sales customers from erp_sales schema (authoritative for sales orders, quotes, deliveries)
        try {
          const sc = await apiService.get<any>('/sales/orders/meta/customers');
          const scList = Array.isArray(sc) ? sc : (sc?.data || []);
          scList.forEach((c: any) => {
            if (c?.id) {
              combinedMap.set(c.id, {
                id: c.id,
                name: c.companyName || c.name || c.legalName || 'Customer',
                companyName: c.companyName || c.name,
                customerCode: c.customerCode,
                contactPerson: c.contactPerson,
                divisionId: c.divisionId || c.division_id || c.division?.id || null,
              });
            }
          });
        } catch { /* ignore */ }

        // 2. Fetch general customer master
        try {
          const c = await apiService.get<any>('/customer/customers', { limit: 100 });
          const list = Array.isArray(c) ? c : (c?.data || c?.items || []);
          list.forEach((cust: any) => {
            if (cust?.id) {
              const existing = combinedMap.get(cust.id);
              if (!existing) {
                combinedMap.set(cust.id, {
                  id: cust.id,
                  name: cust.name || cust.companyName || cust.legalName || 'Unnamed Customer',
                  companyName: cust.companyName || cust.name,
                  contactPerson: cust.contactPerson,
                  customerCode: cust.customerCode,
                  divisionId: cust.divisionId || cust.division_id || cust.division?.id || null,
                });
              } else if (!existing.divisionId && (cust.divisionId || cust.division_id || cust.division?.id)) {
                existing.divisionId = cust.divisionId || cust.division_id || cust.division?.id;
              }
            }
          });
        } catch { /* ignore */ }

        const getCustSeq = (code?: string) => {
          const upper = String(code || '').toUpperCase().trim();
          if (upper.startsWith('DEMO-')) {
            const m = upper.match(/(\d+)$/);
            return 1000000 + (m ? parseInt(m[1], 10) : 0);
          }
          const m = upper.match(/(\d+)$/);
          return m ? parseInt(m[1], 10) : 999999;
        };
        const sortedCustomers = Array.from(combinedMap.values()).sort((a, b) => {
          const seqA = getCustSeq(a.customerCode);
          const seqB = getCustSeq(b.customerCode);
          if (seqA !== seqB) return seqA - seqB;
          return String(a.customerCode || '').localeCompare(String(b.customerCode || ''), undefined, { numeric: true });
        });
        setCustomers(sortedCustomers);
      } catch { /* ignore */ }
      try {
        const w = await apiService.get<{ data: Array<{ id: string; warehouseCode: string; name: string }> }>('/warehouses', { limit: 100 });
        setWarehouses(w.data || []);
      } catch { /* ignore */ }
      try {
        const divRes = await apiService.get<any>('/divisions', { limit: 50, status: 'ACTIVE' });
        const list = divRes.data || divRes;
        setDivisions(Array.isArray(list) ? list.filter((d: any) => d.status === 'ACTIVE' || d.isActive !== false) : []);
      } catch { /* ignore */ }
      setDivisionsLoaded(true);
      try {
        const secRes = await apiService.get<any>('/sections', { limit: 100 });
        const list = secRes.data || secRes;
        setSections(Array.isArray(list) ? list.filter((s: any) => s.status === 'ACTIVE' || s.isActive !== false) : []);
      } catch { /* ignore */ }
    })();
  }, []);

  const getCustomerDisplayName = useCallback((record: any): string => {
    return resolveSalesOrderCustomer(record, customers).displayWithCode;
  }, [customers]);

  // The status filter is finer than the pills, so it wins when both could apply.
  const statuses = useMemo(
    () => (applied.status ? [applied.status] : STATUS_VIEWS.find((v) => v.key === statusView)?.statuses || []),
    [applied.status, statusView],
  );

  const divisionScope = useMemo(() => resolveDivisionScope({
    unrestricted: divisionsUnrestricted !== false,
    allowed: allowedDivisions || [],
    master: divisions,
    roleDivisionIds: permissionDivisionScopes?.['sales.orders.view'],
  }), [divisionsUnrestricted, allowedDivisions, divisions, permissionDivisionScopes]);
  const defaultFilters = useMemo<OrderFilters>(
    () => (divisionScope.defaultId ? { divisionId: divisionScope.defaultId } : NO_FILTERS),
    [divisionScope.defaultId],
  );

  // Nothing is queried until the user's divisions are known. A different user, or
  // a changed scope, starts over: default division, no other filters, amounts masked.
  const scopeKnown = isLoaded !== false && (divisionsUnrestricted === false || (allowedDivisions || []).length > 0 || divisionsLoaded);
  const divisionLabel = divisionScope.options.find((d) => d.id === applied.divisionId)?.name
    || (divisionScope.locked ? 'No division assigned' : 'All divisions');
  const scopeKey = scopeKnown
    ? [user?.id, divisionScope.defaultId, ...divisionScope.options.map((d) => d.id)].join('|')
    : null;
  const [activeScopeKey, setActiveScopeKey] = useState<string | null>(null);
  const scopeReady = scopeKey !== null && activeScopeKey === scopeKey;
  useEffect(() => {
    if (scopeKey === null || scopeKey === activeScopeKey) return;
    setActiveScopeKey(scopeKey);
    setDraft(defaultFilters);
    setApplied(defaultFilters);
    setSearchText('');
    setStatusView('ALL');
    setPage(1);
    setData([]);
    setTotal(0);
    setMatching([]);
    setMonthActivity(null);
    setAmountsShown(false);
    setDetailVisible(false);
  }, [scopeKey, activeScopeKey, defaultFilters]);

  // Responses can arrive out of order; only the latest request of each kind counts.
  const pageRequest = useRef(0);
  const summaryRequest = useRef(0);
  const monthRequest = useRef(0);

  const loadPage = useCallback(async () => {
    const request = ++pageRequest.current;
    if (!scopeReady) return;
    setLoading(true);
    try {
      const response = await apiService.get<{ data: SalesOrder[]; total: number }>('/sales/orders', {
        ...filterParams(applied),
        ...(statuses.length > 0 ? { status: statuses.join(',') } : {}),
        page,
        limit: pageSize,
        sortBy,
        sortField: sortBy,
        sortOrder,
      });
      if (request !== pageRequest.current) return;
      // The last order of the last page was removed: step back instead of showing an empty page.
      if ((response.data || []).length === 0 && page > 1) {
        setPage(1);
        return;
      }
      setData(response.data || []);
      setTotal(response.total || 0);
    } catch {
      if (request === pageRequest.current) message.error('Orders could not be loaded. Use Refresh to try again.');
    } finally {
      if (request === pageRequest.current) setLoading(false);
    }
  }, [scopeReady, applied, statuses, page, pageSize, sortBy, sortOrder, message]);

  /** Every order matching the filters, whatever its status: the totals, the pill counts and the exports need all pages. */
  const loadSummary = useCallback(async () => {
    const request = ++summaryRequest.current;
    if (!scopeReady) return;
    setSummaryLoading(true);
    try {
      const all: SalesOrder[] = [];
      for (let p = 1; ; p += 1) {
        const response = await apiService.get<{ data: SalesOrder[]; total: number }>('/sales/orders', {
          ...filterParams(applied), page: p, limit: SUMMARY_PAGE_SIZE, sortBy: 'orderNumber', sortField: 'orderNumber', sortOrder: 'ASC',
        });
        if (request !== summaryRequest.current) return;
        const rows = response.data || [];
        all.push(...rows);
        if (rows.length === 0 || all.length >= (response.total || 0)) break;
      }
      setMatching(all);
      setSummaryFailed(false);
    } catch {
      if (request === summaryRequest.current) {
        setMatching([]);
        setSummaryFailed(true);
      }
    } finally {
      if (request === summaryRequest.current) setSummaryLoading(false);
    }
  }, [scopeReady, applied]);

  /** The month is fixed, so the status and order-date filters do not apply to it. */
  const { divisionId: monthDivision, customerId: monthCustomer, currency: monthCurrency, search: monthSearch } = applied;
  const loadMonthActivity = useCallback(async () => {
    const request = ++monthRequest.current;
    if (!scopeReady) return;
    setMonthLoading(true);
    try {
      const response = await apiService.get<{ data: MonthActivity }>('/sales/orders/month-activity', filterParams({
        divisionId: monthDivision, customerId: monthCustomer, currency: monthCurrency, search: monthSearch,
      }));
      if (request !== monthRequest.current) return;
      if (!Array.isArray(response?.data?.units)) throw new Error('Unexpected month activity response');
      setMonthActivity(response.data);
      setMonthFailed(false);
    } catch {
      if (request === monthRequest.current) {
        setMonthActivity(null);
        setMonthFailed(true);
      }
    } finally {
      if (request === monthRequest.current) setMonthLoading(false);
    }
  }, [scopeReady, monthDivision, monthCustomer, monthCurrency, monthSearch]);

  const fetchData = useCallback(() => {
    void loadPage();
    void loadSummary();
    void loadMonthActivity();
  }, [loadPage, loadSummary, loadMonthActivity]);

  useEffect(() => { void loadPage(); }, [loadPage]);
  useEffect(() => { void loadSummary(); }, [loadSummary]);
  useEffect(() => { void loadMonthActivity(); }, [loadMonthActivity]);

  // Global header tab refresh
  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, '/sales/orders')) fetchData();
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
  }, [fetchData]);

  const statusCounts = useMemo(() => {
    if (summaryFailed || (summaryLoading && matching.length === 0)) return null;
    return Object.fromEntries(
      STATUS_VIEWS.map((v) => [v.key, matching.filter((o) => inStatuses(o, v.statuses)).length]),
    ) as Record<StatusView, number>;
  }, [matching, summaryFailed, summaryLoading]);

  const selectedOrders = useMemo(() => matching.filter((o) => inStatuses(o, statuses)), [matching, statuses]);

  // Cancelled orders are not owed to anyone, so they stay out of the totals
  // unless the user is looking at cancelled orders only.
  const countedOrders = useMemo(() => {
    const live = selectedOrders.filter((o) => !isCancelled(o));
    return live.length > 0 ? live : selectedOrders;
  }, [selectedOrders]);
  const cancelledLeftOut = selectedOrders.length - countedOrders.length;

  const kpiMetrics = useMemo(
    () => summarizeSalesOrderKpis(countedOrders, divisions, applied.divisionId),
    [countedOrders, divisions, applied.divisionId],
  );

  const availableCurrencies = useMemo(
    () => Array.from(new Set(['PKR', 'USD', 'EUR', 'GBP', ...matching.map((o) => o.currency).filter(Boolean)])),
    [matching],
  );

  const activeFilterCount = [
    applied.divisionId !== defaultFilters.divisionId, applied.currency, applied.customerId, applied.status, applied.dateFrom || applied.dateTo,
  ].filter(Boolean).length;

  const applyFilters = (next: OrderFilters) => {
    if (next.status) setStatusView('ALL');
    setApplied(divisionScope.locked ? { ...next, divisionId: divisionScope.defaultId } : next);
    setPage(1);
  };

  const toggleFilters = () => {
    // Reopening starts from what is applied, not from an abandoned draft.
    if (!filtersOpen) setDraft(applied);
    setFiltersOpen(!filtersOpen);
  };

  const handleStatusView = (view: StatusView) => {
    setStatusView(view);
    if (applied.status) setApplied({ ...applied, status: undefined });
    setDraft((d) => ({ ...d, status: undefined }));
    setPage(1);
  };

  const handleClearAll = () => {
    setStatusView('ALL');
    setDraft(defaultFilters);
    setSearchText('');
    applyFilters(defaultFilters);
  };

  /** Excel, PDF and Print View share one report covering every matching order, not just this page. */
  const runReport = useCallback((output: (report: SalesAnalyticsReport) => boolean) => {
    if (summaryLoading) {
      message.info('Orders are still loading. Try again in a moment.');
      return;
    }
    if (summaryFailed) {
      message.error('The full order list could not be loaded, so the report would be incomplete. Refresh and try again.');
      return;
    }
    const division = divisionScope.options.find((d) => d.id === applied.divisionId);
    const customer = customers.find((c) => c.id === applied.customerId);
    const report = buildSalesOrderReport(selectedOrders, {
      divisions,
      customerName: getCustomerDisplayName,
      division: division ? `${division.name} (${division.divisionCode})` : divisionLabel,
      period: applied.dateFrom || applied.dateTo
        ? `${applied.dateFrom ? formatOrderDate(applied.dateFrom) : 'Start'} to ${applied.dateTo ? formatOrderDate(applied.dateTo) : 'today'}`
        : 'All dates',
      includeAmounts: amounts.visible,
      filters: [
        statuses.length > 0 ? `Status: ${statuses.join(', ')}` : '',
        customer ? `Customer: ${customer.companyName || customer.name}` : '',
        applied.currency ? `Currency: ${applied.currency}` : '',
        applied.search ? `Search: ${applied.search}` : '',
      ].filter(Boolean),
    });
    if (!output(report)) message.warning('No orders to export');
  }, [summaryLoading, summaryFailed, divisions, divisionScope, divisionLabel, customers, applied, selectedOrders, statuses, amounts.visible, getCustomerDisplayName, message]);

  const handleCreate = useCallback(async () => {
    setEditingItem(null);
    setSelectedDivision(onlyDivision);
    form.resetFields();

    let nextNum = `${dayjs().format('YYYY')}-00001`;
    try {
      const res = await apiService.get<any>('/sales/orders/meta/next-number?prefix=SOC-');
      const val = res?.data || res;
      if (typeof val === 'string') {
        nextNum = val.replace(/^(SOC|SO)-/i, '');
      }
    } catch {
      // fallback
    }

    form.setFieldsValue({
      divisionId: onlyDivision,
      socNumber: nextNum,
      customerPo: undefined,
      customerPoDate: undefined,
      currency: 'PKR',
      subtotal: 0,
      discountAmount: 0,
      taxAmount: 0,
      freightAmount: 0,
      totalAmount: 0,
      orderDate: dayjs().format('YYYY-MM-DD'),
      deliveryDate: dayjs().add(15, 'day').format('YYYY-MM-DD'),
      status: 'Draft',
    });
    setLineItems([]);
    setModalVisible(true);
  }, [form, onlyDivision]);

  // The app header carries this screen's title; without this it falls back to the menu label.
  useEffect(() => {
    const { setHeaderTitle, clearHeaderTitle } = useHeaderActions.getState();
    setHeaderTitle('Sales Order Confirmation (SOC)', undefined, '/sales/orders');
    return () => clearHeaderTitle('/sales/orders');
  }, []);

  // Register action buttons into Main Header (Top Application Header)
  useEffect(() => {
    const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
    setHeaderActions([
      {
        key: 'new-order',
        node: canCreate ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
            Create Sales Order Confirmation (SOC)
          </Button>
        ) : null,
      },
      {
        key: 'refresh',
        node: <Button icon={<ReloadOutlined />} onClick={() => fetchData()}>Refresh</Button>,
      },
      {
        key: 'export',
        node: canExport ? (
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                { key: 'excel', icon: <FileExcelOutlined />, label: 'Export Excel', onClick: () => runReport(exportSalesAnalyticsExcel) },
                { key: 'pdf', icon: <FilePdfOutlined />, label: 'Export PDF', onClick: () => runReport(exportSalesAnalyticsPdf) },
              ],
            }}
          >
            <Button icon={<DownloadOutlined />}>Export</Button>
          </Dropdown>
        ) : null,
      },
      {
        key: 'print',
        node: canPrint ? (
          <Button icon={<PrinterOutlined />} onClick={() => runReport(printSalesAnalyticsReport)}>Print View</Button>
        ) : null,
      },
      {
        key: 'fg-inventory',
        node: <Button icon={<DatabaseOutlined />} onClick={() => navigate('/sales/finished-goods')}>FG Inventory</Button>,
      },
    ]);

    return () => {
      clearHeaderActions();
    };
  }, [canCreate, canExport, canPrint, handleCreate, runReport, fetchData, navigate]);
  const handleEdit = async (record: SalesOrder) => {
    let fullOrder = record;
    try {
      const response = await apiService.get<any>(`/sales/orders/${record.id}`);
      fullOrder = (response as any)?.data || response || record;
    } catch {
      fullOrder = record;
    }

    setEditingItem(fullOrder);
    setSelectedDivision(fullOrder.divisionId || undefined);

    const rawNum = fullOrder.orderNumber || '';
    const numOnly = rawNum.replace(/^(SOC|SO)-/i, '');

    form.setFieldsValue({
      socNumber: numOnly || rawNum,
      divisionId: fullOrder.divisionId || undefined,
      sectionId: fullOrder.sectionId || undefined,
      customerId: fullOrder.customerId,
      customerPo: fullOrder.customerPo || undefined,
      customerPoDate: fullOrder.customerPoDate ? dayjs(fullOrder.customerPoDate).format('YYYY-MM-DD') : undefined,
      orderDate: fullOrder.orderDate ? dayjs(fullOrder.orderDate).format('YYYY-MM-DD') : undefined,
      deliveryDate: fullOrder.deliveryDate ? dayjs(fullOrder.deliveryDate).format('YYYY-MM-DD') : undefined,
      currency: fullOrder.currency || 'PKR',
      shipToAddress: fullOrder.shipToAddress,
      billToAddress: fullOrder.billToAddress,
      notes: fullOrder.notes,
      subtotal: fullOrder.subtotal,
      discountAmount: fullOrder.discountAmount,
      taxAmount: fullOrder.taxAmount,
      freightAmount: fullOrder.freightAmount,
      totalAmount: fullOrder.totalAmount,
    });

    if (Array.isArray(fullOrder.items) && fullOrder.items.length > 0) {
      const mappedLines: ERPLine[] = fullOrder.items.map((it: any, idx: number) => {
        const itemObj = it.item || {};
        const pSize = it.packagingSize || itemObj.packagingSize ? Number(it.packagingSize || itemObj.packagingSize) : undefined;
        const pUnit = it.packagingUnit || itemObj.packagingUnit || (itemObj.packagingType ? itemObj.packagingType.toLowerCase() : undefined);
        const qty = Number(it.quantity || 0);
        const pkgQty = (pSize && pSize > 0) ? Math.round((qty / pSize) * 100) / 100 : undefined;
        const rate = Number(it.unitPrice ?? it.rate ?? 0);
        const disc = Number(it.discountPercent ?? 0);
        const derivedTaxPct = resolveEffectiveTaxPercent(it, 18);
        const lineTot = Number(
          it.lineTotal ?? qty * rate * (1 - disc / 100) * (1 + derivedTaxPct / 100),
        );

        return {
          id: it.id || `line-${Date.now()}-${idx}`,
          itemId: it.itemId,
          itemCode: itemObj.itemCode || it.itemCode,
          itemName: itemObj.name || it.itemName || it.description,
          uomId: it.uomId,
          uomCode: it.uom?.code || it.uomCode,
          packagingType: itemObj.packagingType || undefined,
          packagingSize: pSize,
          packagingUnit: pUnit,
          packageQuantity: pkgQty,
          quantity: qty,
          rate: rate,
          discountPercent: disc,
          taxPercent: derivedTaxPct,
          lineTotal: lineTot,
        };
      });
      setLineItems(mappedLines);
    } else {
      setLineItems([]);
    }

    setModalVisible(true);
  };

  const handleViewDetail = async (record: SalesOrder) => {
    try {
      const response = await apiService.get<any>(`/sales/orders/${record.id}`);
      const data = (response as any)?.data || response;
      setDetailItem(data);
      setDetailVisible(true);
    } catch {
      setDetailItem(record);
      setDetailVisible(true);
    }
  };

  const recalculateTotals = (lines: ERPLine[]) => {
    const summary = summarizeLinesTaxVerification(lines, 18);
    const discount = Number(form.getFieldValue('discountAmount') || 0);
    const freight = Number(form.getFieldValue('freightAmount') || 0);
    form.setFieldsValue({
      subtotal: summary.subtotal,
      taxAmount: summary.taxAmount,
      totalAmount: Math.max(0, Math.round((summary.grandTotal - discount + freight) * 100) / 100),
    });
  };

  const closeOrderSheet = () => {
    setModalVisible(false);
    setEditingItem(null);
    setLineItems([]);
  };

  // Informational only: a credit limit never blocks booking an order.
  const renderCreditNotice = () => {
    if (!customerCreditStatus) return null;
    const validLines = lineItems.filter((l) => l.itemId && String(l.itemId).trim() !== '');
    const liveOrderTotal = summarizeLinesTaxVerification(validLines, 18).grandTotal;
    const creditLimit = Number(customerCreditStatus.creditLimit || 0);
    const currentBal = Number(customerCreditStatus.currentBalance || 0);
    const projectedExposure = Math.round((currentBal + liveOrderTotal) * 100) / 100;
    const exceedsLimit = creditLimit > 0 && liveOrderTotal > 0 && (liveOrderTotal > creditLimit || projectedExposure > creditLimit);
    const isOnHold = Boolean(customerCreditStatus.creditHold);

    if (!isOnHold && !exceedsLimit) return null;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 24 }}>
        {isOnHold && (
          <Alert
            type="warning"
            showIcon
            message={
              <span>
                <strong>Customer Credit Hold Active:</strong> Management credit hold is enabled for this customer
                {customerCreditStatus.creditHoldReason ? ` (${customerCreditStatus.creditHoldReason})` : ''}. An authorized override reason will be required to save or confirm.
              </span>
            }
          />
        )}
        {exceedsLimit && (
          <Alert
            type="info"
            showIcon
            message={
              <span>
                <strong>Credit Limit Notice:</strong>{' '}
                {liveOrderTotal > creditLimit ? (
                  <>
                    Order total (
                    <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      Rs {formatSmartCurrency(liveOrderTotal)}
                    </strong>
                    ) exceeds customer&apos;s{' '}
                    <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      Rs {formatSmartCurrency(creditLimit)}
                    </strong>{' '}
                    credit limit.
                  </>
                ) : (
                  <>
                    Projected exposure (
                    <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      Rs {formatSmartCurrency(projectedExposure)}
                    </strong>
                    ) exceeds customer&apos;s{' '}
                    <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                      Rs {formatSmartCurrency(creditLimit)}
                    </strong>{' '}
                    credit limit.
                  </>
                )}{' '}
                Deliveries will be checked against live receivable exposure at dispatch.
              </span>
            }
          />
        )}
      </div>
    );
  };

  const handleSubmitForm = async () => {
    try {
      const values = await form.validateFields();
      const validLines = lineItems.filter(
        (l) => l.itemId && typeof l.itemId === 'string' && l.itemId.trim() !== '',
      );
      if (validLines.length === 0) {
        message.warning('Please select at least one finished good item in the order line items table.');
        return;
      }
      setPendingOrderValues(values);
      setAdminEditReason('');
      setConfirmOrderVisible(true);
    } catch {
      // Field validation error shown by form
    }
  };

  const isAdminOverrideEdit = Boolean(editingItem) && String(editingItem?.status || 'Draft').toLowerCase() !== 'draft';

  const executeOrderSave = async (values: any, overrideOptions?: { creditOverride?: boolean; creditOverrideReason?: string }) => {
    setConfirmOrderVisible(false);
    setSaveResultOpen(true);
    setSaveResultPhase('loading');
    setSaveResultError(undefined);

    const isEdit = Boolean(editingItem);
    const customerObj = customers.find(c => c.id === values.customerId);
    const custName = customerObj?.name || customerObj?.companyName || 'Customer';
    const diffs = isEdit ? computeOrderChanges(editingItem, values, lineItems, customers, divisions) : [];

    try {
      const payload = {
        ...buildSalesOrderPayload(values, lineItems, editingItem?.orderNumber),
        ...(overrideOptions?.creditOverride ? overrideOptions : {}),
        ...(isAdminOverrideEdit ? { adminOverrideReason: adminEditReason.trim() } : {}),
      };
      let res: any;
      if (isEdit && editingItem) {
        res = await apiService.patch(`/sales/orders/${editingItem.id}`, payload);
      } else {
        res = await apiService.post('/sales/orders', payload);
      }
      const saved = res?.data || res || {};
      const orderNum = saved.orderNumber || payload.orderNumber || editingItem?.orderNumber || 'SO-RECORDED';

      const diffSummaryText = diffs.length > 0
        ? ` Updated fields: ${diffs.map(d => `${d.field} (${d.oldVal} → ${d.newVal})`).join(', ')}.`
        : '';

      const diffExtraNode = diffs.length > 0 ? (
        <div style={{ marginTop: token.marginSM, padding: token.paddingSM, background: token.colorFillAlter, border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG, textAlign: 'left' }}>
          <div style={{ fontWeight: 600, color: token.colorText, marginBottom: token.marginXS }}>Updated fields</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: token.marginXXS }}>
            {diffs.map((d) => (
              <div key={d.field} style={{ display: 'flex', justifyContent: 'space-between', gap: token.margin }}>
                <span style={{ color: token.colorTextSecondary }}>{d.field}</span>
                <span style={{ fontWeight: 600, color: token.colorText }}>{d.oldVal} → {d.newVal}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null;

      setSaveResultPhase('success');
      setSaveResultSuccessTitle(isEdit ? 'Sales Order Confirmation (SOC) Updated Successfully' : 'Sales Order Confirmation (SOC) Created Successfully');
      setSaveResultData({
        title: isEdit ? 'Sales Order Confirmation (SOC) Updated Successfully' : 'Sales Order Confirmation (SOC) Created Successfully',
        message: `Sales Order Confirmation (SOC) ${orderNum} for "${custName}" has been successfully ${isEdit ? 'updated' : 'recorded'}.${diffSummaryText}`,
        recordType: 'Sales Order Confirmation (SOC)',
        recordCode: orderNum,
        recordName: custName,
        tags: [
          { label: isEdit ? 'UPDATED' : 'CONFIRMED', color: 'green' },
          { label: `${lineItems.length} line item(s)`, color: 'blue' },
          ...diffs.map(d => ({ label: `${d.field}: ${d.newVal}`, color: 'geekblue' as const })),
        ],
        extra: diffExtraNode,
      });
      setModalVisible(false);
      setEditingItem(null);
      fetchData();
    } catch (error) {
      const errData: any = (error as any)?.response?.data;
      if (errData?.code === 'CREDIT_POLICY_VIOLATION') {
        setSaveResultOpen(false);
        setCreditOverrideReason('');
        setCreditOverrideModal({
          open: true,
          policy: errData.policy,
          message: errData.message,
          mode: 'save',
          saveValues: values,
        });
        return;
      }
      const msg: any = errData?.message || (error as any)?.message || 'Failed to save order';
      setSaveResultPhase('error');
      setSaveResultError(Array.isArray(msg) ? msg.join(', ') : msg);
      setSaveResultRetry(() => () => executeOrderSave(values));
    }
  };

  const handleAction = async (
    id: string,
    action: string,
    overrideOptions?: { creditOverride?: boolean; creditOverrideReason?: string; reason?: string; forceCascade?: boolean },
  ) => {
    setSaveResultOpen(true);
    setSaveResultPhase('loading');
    setSaveResultError(undefined);

    try {
      const res: any =
        action === 'delete'
          ? await apiService.delete(`/sales/orders/${id}`, overrideOptions || {})
          : await apiService.patch(`/sales/orders/${id}/${action}`, overrideOptions || {});
      const updatedOrder = res?.data || res;
      const isRevert = action === 'revert-delivery';
      const revertedStatus = updatedOrder?.status || 'Processing';
      const ACTION_LABELS: Record<string, string> = {
        confirm: 'Confirmed',
        cancel: 'Cancelled',
        close: 'Closed',
        reopen: 'Reopened',
        delete: 'Moved to Recycle Bin',
      };
      const displayLabel = isRevert ? `Reverted to ${revertedStatus}` : ACTION_LABELS[action] || action.toUpperCase();

      setSaveResultPhase('success');
      setSaveResultSuccessTitle(
        isRevert ? 'Order Reverted Successfully' : `Order ${displayLabel} Successfully`,
      );
      setSaveResultData({
        title: isRevert ? 'Order Reverted Successfully' : `Order ${displayLabel} Successfully`,
        message: isRevert
          ? `Sales Order Confirmation (SOC) status has been restored to "${revertedStatus}" and item balances recalculated from confirmed Sales Deliveries.`
          : `The Sales Order Confirmation (SOC) workflow transition to "${displayLabel}" has completed.`,
        recordType: 'Sales Order Confirmation (SOC)',
        recordCode: updatedOrder?.orderNumber || displayLabel.toUpperCase(),
        tags: [
          {
            label: isRevert ? String(revertedStatus).toUpperCase() : displayLabel.toUpperCase(),
            color: isRevert ? 'orange' : action === 'cancel' ? 'red' : 'green',
          },
        ],
      });
      if (detailVisible && detailItem?.id === id && updatedOrder?.id) {
        setDetailItem(updatedOrder);
      }
      triggerTabRefresh('/sales/deliveries');
      triggerTabRefresh('/sales/order-command');
      fetchData();
    } catch (err: any) {
      const errData = err?.response?.data;
      if (errData?.code === 'CREDIT_POLICY_VIOLATION') {
        setSaveResultOpen(false);
        setCreditOverrideReason('');
        setCreditOverrideModal({
          open: true,
          policy: errData.policy,
          message: errData.message,
          mode: 'action',
          actionId: id,
          actionName: action,
        });
        return;
      }
      const fallbackActionLabel = action === 'revert-delivery' ? 'revert' : action;
      const msg = errData?.message || err?.message || `Failed to ${fallbackActionLabel} order`;
      setSaveResultPhase('error');
      setSaveResultError(Array.isArray(msg) ? msg.join(', ') : msg);
      setSaveResultRetry(() => () => handleAction(id, action, overrideOptions));
    }
  };

  const confirmWorkflowAction = async (record: SalesOrder, action: string, actionLabel: string) => {
    let resolvedRecord = record;
    let items = record.items || [];
    const needsCustomerHydration =
      !record.customer?.companyName && !record.customer?.name && !record.companyName && !record.customerName;
    if (!items || items.length === 0 || needsCustomerHydration) {
      try {
        const res = await apiService.get<any>(`/sales/orders/${record.id}`);
        const fullOrder = (res as any)?.data || res;
        if (fullOrder) {
          resolvedRecord = {
            ...record,
            ...fullOrder,
            customer: fullOrder.customer || record.customer,
          };
          items = fullOrder.items || items;
        }
      } catch (err) {
        console.warn('Could not load full order details for confirmation modal:', err);
      }
    }
    setConfirmTarget({
      record: resolvedRecord,
      action,
      actionLabel,
      items,
    });
    setLifecycleReason('');
    setLifecycleForce(false);
    setConfirmModalVisible(true);
  };

  const handleOpenCreateDelivery = async (record: SalesOrder) => {
    try {
      const res = await apiService.get<any>(`/sales/orders/${record.id}`);
      const fullOrder: SalesOrder = (res as any)?.data || res;
      setDeliveryOrder(fullOrder);

      const fulfillmentMap = new Map<string, any>();
      if (Array.isArray((fullOrder as any).itemFulfillment)) {
        (fullOrder as any).itemFulfillment.forEach((f: any) => {
          fulfillmentMap.set(f.orderItemId, f);
        });
      }

      const orderItems = (fullOrder.items && fullOrder.items.length > 0) ? fullOrder.items : (record.items || []);
      const itemsToDeliver: DeliveryLineItem[] = orderItems.map((it: any, idx: number) => {
        const ful = fulfillmentMap.get(it.id);
        const ordered = Number(it.quantity || it.orderedQuantity || 0);
        const delivered = Number(ful?.deliveredQuantity ?? it.deliveredQuantity ?? 0);
        const rem = ful?.remainingDeliveryQuantity !== undefined
          ? Number(ful.remainingDeliveryQuantity)
          : Math.max(0, ordered - delivered);
        const code = ful?.itemCode || it.item?.code || (it as any).itemCode || `SKU-${idx + 1}`;
        const desc = it.description || it.item?.name || `Item #${idx + 1}`;
        const ordDiv = fullOrder.division || divisions.find((d) => d.id === fullOrder.divisionId) || null;
        const uom = normalizeSalesUomCode(ful?.uom) || resolveOrderLineUom(it, ordDiv);

        return {
          salesOrderItemId: it.id,
          itemId: it.itemId || it.item?.id,
          itemCode: code,
          description: desc,
          uom,
          orderedQuantity: ordered,
          deliveredQuantity: delivered,
          remainingQuantity: Math.max(0, rem),
          quantity: Math.max(0, rem),
        };
      });

      setDeliveryItems(itemsToDeliver);
      setDeliveryWarehouseId(warehouses[0]?.id);
      setDeliveryDate(dayjs().format('YYYY-MM-DD'));
      setDeliveryCarrier('');
      setDeliveryTracking('');
      setDeliveryNotes(`Created from Sales Order ${fullOrder.orderNumber}`);
      setDeliveryModalVisible(true);
    } catch {
      message.error('Failed to load order details for delivery');
    }
  };

  const handleSubmitCreateDelivery = async () => {
    if (!deliveryOrder) return;
    const validLines = deliveryItems.filter(i => i.quantity > 0);
    if (validLines.length === 0) {
      message.error('Please specify at least one item quantity to deliver');
      return;
    }
    for (const line of validLines) {
      if (line.quantity > line.remainingQuantity) {
        message.error(`Delivery quantity for ${line.description} cannot exceed remaining quantity (${line.remainingQuantity})`);
        return;
      }
    }
    setSubmittingAction(true);
    try {
      const payload = {
        deliveryDate,
        warehouseId: deliveryWarehouseId,
        carrier: deliveryCarrier,
        trackingNumber: deliveryTracking,
        notes: deliveryNotes,
        lines: validLines.map(l => ({
          salesOrderItemId: l.salesOrderItemId,
          itemId: l.itemId,
          quantity: l.quantity
        })),
        items: validLines.map(l => ({
          salesOrderItemId: l.salesOrderItemId,
          itemId: l.itemId,
          quantity: l.quantity
        })),
      };
      const res = await apiService.post<any>(`/sales/orders/${deliveryOrder.id}/convert-to-delivery`, payload);
      const deliveryData = (res as any)?.data || res;
      setDeliveryModalVisible(false);
      fetchData();

      const deliveryForPrint = {
        ...deliveryData,
        carrier: deliveryCarrier,
        trackingNumber: deliveryTracking,
        deliveryDate,
        customer: deliveryOrder.customer || {
          companyName: deliveryOrder.companyName || deliveryOrder.customerName,
        },
        shippingAddress: deliveryOrder.shipToAddress,
        lines: validLines.map(l => ({
          ...l,
          orderQuantity: l.orderedQuantity,
          remainingQuantity: Math.max(0, l.remainingQuantity - l.quantity),
        })),
      };

      modal.success({
        title: 'Loading Advice / Delivery Note Generated',
        width: 600,
        centered: true,
        content: (
          <div style={{ marginTop: 12 }}>
            <div style={{ padding: token.padding, background: token.colorFillAlter, border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG, marginBottom: token.margin }}>
              <div style={{ fontSize: token.fontSizeLG, fontWeight: 700, color: token.colorText, marginBottom: token.marginXS }}>
                Loading Advice {deliveryData.deliveryNumber || 'Created'}
              </div>
              <div style={{ color: token.colorTextSecondary, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div><strong>Sales Order Confirmation (SOC):</strong> {deliveryOrder.orderNumber}</div>
                <div><strong>Customer:</strong> {resolveSalesOrderCustomer(deliveryOrder, customers).displayWithCode}</div>
                <div><strong>Dispatch Date:</strong> {deliveryDate}</div>
                {deliveryCarrier && <div><strong>Transporter:</strong> {deliveryCarrier}</div>}
                {deliveryTracking && <div><strong>Vehicle / Bilty #:</strong> {deliveryTracking}</div>}
              </div>
            </div>
            <p style={{ color: token.colorTextSecondary, margin: 0 }}>
              The <strong>Loading Advice</strong> is ready for truck loading and gate pass dispatch. You can print the slip immediately or share via WhatsApp.
            </p>
            <div style={{ marginTop: 12 }}>
              <Button
                icon={<WhatsAppOutlined />}
                onClick={() => {
                  const custMeta = resolveSalesOrderCustomer(deliveryOrder, customers);
                  const custObj = customers.find((c) => c.id === deliveryOrder.customerId);
                  const itemLines = Array.isArray(deliveryForPrint?.lines)
                    ? deliveryForPrint.lines
                        .map(
                          (ln: any, idx: number) =>
                            `${idx + 1}. ${ln.description || ln.itemName || 'Item'}: *${formatDecimal(Number(ln.quantity || 0))}*`,
                        )
                        .join('\n')
                    : 'See Delivery Challan';
                  openWhatsAppWithTemplate(
                    '[DN-GP]',
                    {
                      company: getCompanyName(),
                      customer: custMeta.displayWithCode,
                      doc_no: deliveryData.deliveryNumber || 'Created',
                      gate_pass_no: deliveryData.gatePassNumber || 'Pending',
                      soc_no: deliveryOrder.orderNumber || '—',
                      customer_po: deliveryOrder.customerPo || '—',
                      date: deliveryDate,
                      division: deliveryOrder.division?.name || '—',
                      carrier: deliveryCarrier || '—',
                      vehicle_no: deliveryTracking || '—',
                      total_qty: formatDecimal(Number(deliveryData.totalDispatchQuantity || 0)),
                      total_cartons: String(deliveryData.totalDispatchCartons || '—'),
                      items: itemLines,
                    },
                    (custObj as any)?.phone,
                  );
                }}
              >
                Share Gate Pass via WhatsApp
              </Button>
            </div>
          </div>
        ),
        okText: 'Print Loading Advice Slip',
        onOk: () => {
          printLoadingAdviceSlip(deliveryForPrint, deliveryOrder);
        },
      });
    } catch (err: any) {
      const msg = err?.response?.data?.message;
      message.error(Array.isArray(msg) ? msg[0] : (msg || 'Failed to create delivery note'));
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleOpenPlanProduction = async (order: SalesOrder, item?: any) => {
    try {
      const res = await apiService.get<any>(`/sales/orders/${order.id}`);
      const full: SalesOrder = (res as any)?.data || res;
      setProdOrder(full);

      const fulfillmentMap = new Map<string, any>();
      if (Array.isArray((full as any).itemFulfillment)) {
        (full as any).itemFulfillment.forEach((f: any) => {
          fulfillmentMap.set(f.orderItemId, f);
        });
      }

      const orderItems = (full.items && full.items.length > 0) ? full.items : (order.items || []);
      const lines: ProdPlanningLine[] = orderItems.map((it: any, idx: number) => {
        const ful = fulfillmentMap.get(it.id);
        const ordered = Number(it.quantity || it.orderedQuantity || 0);
        const produced = Number(ful?.producedQuantity ?? it.producedQuantity ?? 0);
        const avail = Number(ful?.availableStock ?? 0);
        const shortage = Math.max(0, ordered - produced);
        const ordDiv = full.division || divisions.find((d) => d.id === full.divisionId) || null;
        const uom = normalizeSalesUomCode(ful?.uom) || resolveOrderLineUom(it, ordDiv);
        const code = ful?.itemCode || it.item?.code || (it as any).itemCode || `SKU-${idx + 1}`;
        const desc = it.description || it.item?.name || `Product Line #${idx + 1}`;

        const isTarget = item ? it.id === item.id : true;
        const defaultPlanned = shortage > 0 ? shortage : (ordered > 0 ? ordered : 1);

        return {
          salesOrderItemId: it.id,
          itemId: it.itemId || it.item?.id,
          itemCode: code,
          description: desc,
          uom,
          orderedQuantity: ordered,
          producedQuantity: produced,
          availableStock: avail,
          shortageQuantity: shortage,
          plannedQuantity: defaultPlanned,
          selected: isTarget,
        };
      });

      setProdItemsList(lines);
      if (lines.length > 0) {
        setProdItem(lines[0]);
        setProdQuantity(lines[0].plannedQuantity);
      }
      setProdStartDate(dayjs().format('YYYY-MM-DD'));
      setProdEndDate(full.deliveryDate ? dayjs(full.deliveryDate).format('YYYY-MM-DD') : dayjs().add(7, 'day').format('YYYY-MM-DD'));
      setProductionModalVisible(true);
    } catch {
      message.error('Failed to load order details for production planning');
    }
  };

  const handleSubmitPlanProduction = async () => {
    if (!prodOrder) return;
    const selectedLines = prodItemsList.filter(l => l.selected && l.plannedQuantity > 0);
    if (selectedLines.length === 0) {
      message.error('Please select at least one item with planned quantity > 0');
      return;
    }
    setSubmittingAction(true);
    try {
      const createdOrders: string[] = [];
      for (const line of selectedLines) {
        const payload = {
          orderItemId: line.salesOrderItemId,
          salesOrderItemId: line.salesOrderItemId,
          plannedQuantity: Number(line.plannedQuantity),
          plannedStartDate: prodStartDate,
          plannedEndDate: prodEndDate,
          dueDate: prodEndDate,
        };
        const res = await apiService.post<any>(`/sales/orders/${prodOrder.id}/create-production-order`, payload);
        const created = (res as any)?.data || res;
        if (created?.orderNumber) {
          createdOrders.push(created.orderNumber);
        }
      }
      message.success(`Production Order(s) created: ${createdOrders.join(', ') || 'Successfully'}`);
      setProductionModalVisible(false);
      fetchData();
      if (detailVisible && detailItem?.id === prodOrder.id) {
        handleViewDetail(prodOrder);
      }
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message;
      message.error(Array.isArray(msg) ? msg[0] : (msg || 'Failed to create production order'));
    } finally {
      setSubmittingAction(false);
    }
  };

  const antdSortOrderFor = (field: 'orderDate' | 'orderNumber' | 'division' | 'customer' | 'totalQty' | 'totalAmount') =>
    sortBy === field ? (sortOrder === 'ASC' ? ('ascend' as const) : ('descend' as const)) : null;

  const handleTableChange = (_pagination: any, _filters: any, sorter: any) => {
    const activeSorter = Array.isArray(sorter) ? sorter[0] : sorter;
    const colKey = String(activeSorter?.columnKey || activeSorter?.field || '');
    const columnSortMap: Record<string, 'orderDate' | 'orderNumber' | 'division' | 'customer' | 'totalQty' | 'totalAmount'> = {
      dates: 'orderDate',
      order: 'orderNumber',
      division: 'division',
      customer: 'customer',
      itemsQty: 'totalQty',
      amounts: 'totalAmount',
    };
    const nextSortBy = columnSortMap[colKey];
    if (!nextSortBy) return;

    const nextSortOrder: 'ASC' | 'DESC' =
      activeSorter?.order === 'ascend'
        ? 'ASC'
        : activeSorter?.order === 'descend'
          ? 'DESC'
          : (sortBy === nextSortBy && sortOrder === 'DESC' ? 'ASC' : 'DESC');

    setSortBy(nextSortBy);
    setSortOrder(nextSortOrder);
    setPage(1);
  };

  const shareOnWhatsApp = (record: SalesOrder) => {
    const custMeta = resolveSalesOrderCustomer(record, customers);
    const custObj = customers.find((c) => c.id === record.customerId);
    const ordDiv = record.division || divisions.find((d) => d.id === record.divisionId) || null;
    const itemLines = Array.isArray(record.items) && record.items.length > 0
      ? record.items
          .slice(0, 8)
          .map((it: any, idx: number) => {
            const desc = it.description || it.item?.name || `Item ${idx + 1}`;
            const uom = resolveOrderLineUom(it, ordDiv);
            return `${idx + 1}. *${desc}*: ${formatDecimal(Number(it.quantity || 0))}${uom ? ` ${uom}` : ''}`;
          })
          .join('\n')
      : 'See Sales Order Confirmation (SOC) details.';
    openWhatsAppWithTemplate(
      '[SO-CONFIRM]',
      {
        company: getCompanyName(),
        customer: custMeta.displayWithCode,
        doc_no: record.orderNumber || '',
        customer_po: record.customerPo || '—',
        date: record.orderDate || '—',
        delivery_date: record.deliveryDate || '—',
        division: ordDiv?.name || '—',
        status: (record.status || 'Draft').toUpperCase(),
        amount: `${record.currency || 'PKR'} ${formatDecimal(record.totalAmount || 0)}`,
        items: itemLines,
        link: typeof window !== 'undefined' ? window.location.origin : '',
      },
      (custObj as any)?.phone,
    );
  };

  /** Everything beyond View and the next step, as labelled menu entries. */
  const moreActions = (record: SalesOrder): NonNullable<MenuProps['items']> => {
    const s = (record.status || '').toLowerCase();
    const finished = ['cancelled', 'closed'].includes(s);
    const routine: NonNullable<MenuProps['items']> = [];
    const destructive: NonNullable<MenuProps['items']> = [];
    if (canUpdate && (s === 'draft' || (isAdmin && s !== 'cancelled'))) {
      routine.push({ key: 'edit', icon: <EditOutlined />, label: s === 'draft' ? 'Edit order' : 'Edit order (Administrator)', onClick: () => handleEdit(record) });
    }
    if (canPrint) {
      routine.push({ key: 'print', icon: <PrinterOutlined />, label: 'Print order', onClick: () => printSalesOrderDocument(record) });
    }
    routine.push({ key: 'whatsapp', icon: <WhatsAppOutlined />, label: 'Share via WhatsApp', onClick: () => shareOnWhatsApp(record) });
    if (canApprove && (s === 'delivered' || (isAdmin && ['confirmed', 'processing', 'shipped'].includes(s)))) {
      routine.push({
        key: 'close', icon: <CheckCircleOutlined />, label: s === 'delivered' ? 'Close order' : 'Close early (Administrator)',
        onClick: () => confirmWorkflowAction(record, 'close', 'Close Order'),
      });
    }
    if (canApprove && isAdmin && finished) {
      routine.push({ key: 'reopen', icon: <ReloadOutlined />, label: 'Reopen order (Administrator)', onClick: () => confirmWorkflowAction(record, 'reopen', 'Reopen Order') });
    }
    if (!finished && canApprove && (isAdmin || !['delivered', 'shipped'].includes(s))) {
      destructive.push({ key: 'cancel', danger: true, icon: <StopOutlined />, label: 'Cancel order', onClick: () => confirmWorkflowAction(record, 'cancel', 'Cancel Order') });
    }
    if (canDelete && (s === 'draft' || isAdmin)) {
      destructive.push({ key: 'delete', danger: true, icon: <DeleteOutlined />, label: 'Move to Recycle Bin', onClick: () => confirmWorkflowAction(record, 'delete', 'Move to Recycle Bin') });
    }
    return destructive.length > 0 ? [...routine, { type: 'divider' }, ...destructive] : routine;
  };

  /** The step this order is waiting for, if the user may take it. */
  const nextStep = (record: SalesOrder) => {
    const s = (record.status || '').toLowerCase();
    if (s === 'draft' && canApprove) {
      return { label: 'Confirm order', icon: <CheckOutlined />, run: () => confirmWorkflowAction(record, 'confirm', 'Confirm Order') };
    }
    if (['confirmed', 'processing'].includes(s) && canUpdate) {
      return { label: 'Plan production', icon: <BuildOutlined />, run: () => handleOpenPlanProduction(record) };
    }
    if (canRevertDelivery && ['delivered', 'shipped', 'closed'].includes(s)) {
      return { label: 'Revert to Processing', icon: <RollbackOutlined />, run: () => confirmWorkflowAction(record, 'revert-delivery', 'Revert to Processing') };
    }
    return null;
  };

  const columns: ColumnsType<SalesOrder> = [
    {
      title: 'Sales Order Confirmation (SOC)',
      key: 'order',
      width: 158,
      sorter: true,
      sortOrder: antdSortOrderFor('orderNumber'),
      render: (_, record) => <SocNumberCell order={record} divisions={divisions} />,
    },
    {
      title: 'Customer',
      key: 'customer',
      width: 150,
      sorter: true,
      sortOrder: antdSortOrderFor('customer'),
      render: (_, record) => {
        const customer = resolveSalesOrderCustomer(record, customers);
        const phone = (record.customer as any)?.phone || (record as any).phone;
        return (
          <div className="soc-cell">
            <span className="soc-cell-name" title={customer.name}>{customer.name}</span>
            <small>{[customer.code, phone].filter(Boolean).join(' · ')}</small>
          </div>
        );
      },
    },
    {
      title: 'Division',
      key: 'division',
      width: 112,
      sorter: true,
      sortOrder: antdSortOrderFor('division'),
      render: (_, record) => {
        const div = record.division || divisions.find((d) => d.id === record.divisionId);
        return div ? <div className="soc-cell"><span>{div.name}</span><small>{div.divisionCode}</small></div> : '-';
      },
    },
    {
      title: 'Dates',
      key: 'dates',
      width: 132,
      sorter: true,
      sortOrder: antdSortOrderFor('orderDate'),
      render: (_, record) => (
        <div className="soc-cell">
          <span>{formatOrderDate(record.orderDate)}</span>
          {record.deliveryDate && <small>Due {formatOrderDate(record.deliveryDate)}</small>}
        </div>
      ),
    },
    {
      title: 'Ordered',
      key: 'itemsQty',
      width: 128,
      align: 'right',
      sorter: true,
      sortOrder: antdSortOrderFor('totalQty'),
      render: (_, record) => <QuantityCell order={record} divisions={divisions} />,
    },
    {
      title: 'Amount',
      key: 'amounts',
      width: 138,
      align: 'right',
      // Sorting by a hidden amount would still rank the orders by value.
      sorter: amountsAllowed,
      sortOrder: antdSortOrderFor('totalAmount'),
      render: (_, record) => (
        <div className="soc-cell">
          <strong><Amount currency={record.currency || 'PKR'} value={record.totalAmount} visible={amounts.visible} /></strong>
          {amounts.visible && Number(record.discountAmount || 0) > 0 && <small>Discount {formatNumber(record.discountAmount)}</small>}
          {amounts.visible && Number(record.taxAmount || 0) > 0 && <small>Tax {formatNumber(record.taxAmount)}</small>}
        </div>
      ),
    },
    {
      title: 'Status',
      key: 'status',
      width: 104,
      render: (_, record) => <OrderStatusTag status={record.status} />,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 120,
      align: 'center',
      render: (_, record) => {
        const next = nextStep(record);
        return (
          <div className="inv-actions-wrapper">
            <Tooltip title="View details">
              <button type="button" className="inv-action-btn inv-btn-view" aria-label="View details" onClick={() => handleViewDetail(record)}>
                <EyeOutlined />
              </button>
            </Tooltip>
            {next && (
              <Tooltip title={next.label}>
                <button type="button" className="inv-action-btn inv-btn-view" aria-label={next.label} onClick={next.run}>
                  {next.icon}
                </button>
              </Tooltip>
            )}
            <Dropdown trigger={['click']} placement="bottomRight" menu={{ items: moreActions(record) }}>
              <button type="button" className="inv-action-btn inv-btn-view" aria-label="More actions" title="More actions">
                <MoreOutlined />
              </button>
            </Dropdown>
          </div>
        );
      },
    },
  ];

  const { visibleColumns, selectorProps } = useColumnVisibility('pwi_cols_sales_orders', columns);

  return (
    <div className="soc soc-page" style={socVars}>
      <p className="soc-intro">
        <strong>{scopeReady ? `${divisionLabel}:` : 'Loading division:'}</strong>
        {' '}customer orders and what is still owed
      </p>

      <SalesOrderOverview summary={kpiMetrics} loading={summaryLoading} failed={summaryFailed} cancelledLeftOut={cancelledLeftOut} amounts={amounts} />
      <MonthActivityStrip activity={monthActivity} loading={monthLoading} failed={monthFailed} registerUnits={kpiMetrics.uomBuckets.map((b) => b.uom)} />

      <section className="soc-card soc-register" aria-label="Order register">
        <div className="soc-toolbar">
          <StatusPills value={statusView} counts={statusCounts} onChange={handleStatusView} />
          <div className="soc-toolbar-end">
            <Input.Search
              placeholder="SOC, customer or PO number"
              aria-label="Search orders"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onSearch={(value) => applyFilters({ ...applied, search: value.trim() })}
              allowClear
              style={{ width: 260 }}
            />
            <Button icon={<FilterOutlined />} aria-expanded={filtersOpen} onClick={toggleFilters}>
              {activeFilterCount > 0 ? `Filters · ${activeFilterCount}` : 'Filters'}
            </Button>
            <TableColumnSelector {...selectorProps} />
          </div>
        </div>

        {filtersOpen && (
          <div className="soc-filters">
            <div className="soc-filter-grid">
              <label>
                <span className="soc-label">Division</span>
                <Select
                  disabled={divisionScope.locked}
                  placeholder="No division assigned"
                  value={draft.divisionId || (divisionScope.locked ? undefined : ALL_DIVISIONS)}
                  onChange={(value) => setDraft((d) => ({
                    ...d, divisionId: value === ALL_DIVISIONS ? undefined : value, customerId: undefined,
                  }))}
                  options={[
                    ...divisionScope.options.map((d) => ({ value: d.id, label: `${d.name} (${d.divisionCode})` })),
                    ...(divisionScope.locked ? [] : [{ value: ALL_DIVISIONS, label: 'All divisions' }]),
                  ]}
                />
              </label>
              <label>
                <span className="soc-label">Customer</span>
                <Select
                  placeholder={draft.divisionId ? 'Customers of this division' : 'All customers'}
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  value={draft.customerId}
                  onChange={(customerId) => setDraft((d) => ({ ...d, customerId }))}
                  options={customers
                    .filter((c) => !draft.divisionId || c.divisionId === draft.divisionId)
                    .map((c) => ({ value: c.id, label: `${c.companyName || c.name}${c.customerCode ? ` (${c.customerCode})` : ''}` }))}
                />
              </label>
              <label>
                <span className="soc-label">Status</span>
                <Select
                  placeholder="All statuses"
                  allowClear
                  value={draft.status}
                  onChange={(status) => setDraft((d) => ({ ...d, status }))}
                  options={STATUS_OPTIONS.map((status) => ({ value: status, label: status }))}
                />
              </label>
              <label>
                <span className="soc-label">Currency</span>
                <Select
                  placeholder="All currencies"
                  allowClear
                  value={draft.currency}
                  onChange={(currency) => setDraft((d) => ({ ...d, currency }))}
                  options={availableCurrencies.map((currency) => ({ value: currency, label: currency }))}
                />
              </label>
              <label>
                <span className="soc-label">Order date</span>
                <DatePicker.RangePicker
                  format="DD-MMM-YYYY"
                  allowEmpty={[true, true]}
                  value={[draft.dateFrom ? dayjs(draft.dateFrom) : null, draft.dateTo ? dayjs(draft.dateTo) : null]}
                  onChange={(range) => setDraft((d) => ({
                    ...d,
                    dateFrom: range?.[0]?.format('YYYY-MM-DD'),
                    dateTo: range?.[1]?.format('YYYY-MM-DD'),
                  }))}
                />
              </label>
            </div>
            <div className="soc-filter-actions">
              <Button onClick={handleClearAll}>Clear filters</Button>
              <Button
                type="primary"
                onClick={() => {
                  applyFilters({ ...draft, search: searchText.trim() });
                  setFiltersOpen(false);
                }}
              >
                Apply Filters
              </Button>
            </div>
          </div>
        )}

        <Table
          columns={visibleColumns}
          dataSource={data}
          rowKey="id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          className="inv-custom-table"
          tableLayout="fixed"
          scroll={{ x: 1080 }}
          expandable={{
            columnWidth: 44,
            ...SA_TABLE_EXPANDABLE,
            rowExpandable: (record) => (record.items || []).length > 0,
            expandedRowRender: (record) => (
              <div className="soc-items"><OrderItemsTable order={record} divisions={divisions} /></div>
            ),
          }}
        />

        <div className="soc-pagination">
          <Pagination
            current={page}
            pageSize={pageSize}
            total={total}
            showSizeChanger
            pageSizeOptions={[10, 25, 50, 100]}
            showTotal={(count, [from, to]) => `${from} to ${to} of ${count}`}
            onChange={(nextPage, nextSize) => {
              setPage(nextSize === pageSize ? nextPage : 1);
              setPageSize(nextSize);
            }}
          />
        </div>
      </section>

      {/* Create / Edit Order sheet */}
      <EngineeringSheetModal
        title={
          <SalesSheetTitle
            document="Sales Order Confirmation (SOC)"
            code={editingItem?.orderNumber || (watchedSocNumber ? `SOC-${String(watchedSocNumber).replace(/^SOC-/i, '')}` : undefined)}
            editing={Boolean(editingItem)}
          />
        }
        minimizedTitle="Sales Order Confirmation (SOC)"
        open={modalVisible}
        onCancel={closeOrderSheet}
        width={1160}
        height={800}
        footer={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
            <span style={{ color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
              {[`${lineItems.filter((l) => l.itemId).length} items`, ...unitTotals(lineItems)].join(' · ')}
            </span>
            <span style={{ display: 'flex', gap: 8 }}>
              <SheetCancelButton />
              <Button type="primary" style={{ fontWeight: 600 }} onClick={handleSubmitForm}>
                {editingItem ? 'Update Sales Order Confirmation (SOC)' : 'Create Sales Order Confirmation (SOC)'}
              </Button>
            </span>
          </div>
        }
      >
        <SalesOrderSheetForm
          form={form}
          companyId={companyId}
          editing={Boolean(editingItem)}
          orderId={editingItem?.id}
          status={editingItem?.status}
          divisions={divisions}
          divisionId={selectedDivision}
          onDivision={(val) => {
            const prev = selectedDivision;
            setSelectedDivision(val);
            form.setFieldValue('sectionId', undefined);
            const assigned = customers.find(c => c.id === form.getFieldValue('customerId'))?.divisionId;
            if (val && assigned && assigned !== val) form.setFieldValue('customerId', undefined);
            if (val && val !== prev && lineItems.length > 0) {
              setLineItems([]);
              recalculateTotals([]);
              message.info('Division changed: the order lines were cleared.');
            }
          }}
          sections={sections}
          warehouses={warehouses}
          customers={customers}
          credit={customerCreditStatus}
          creditNotice={renderCreditNotice()}
          lines={lineItems}
          onLines={(nextLines) => {
            setLineItems(nextLines);
            recalculateTotals(nextLines);
          }}
          onAdjustment={() => recalculateTotals(lineItems)}
        />
      </EngineeringSheetModal>

      {/* Detail Modal with Full ERP Document Traceability */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShoppingCartOutlined style={{ color: token.colorTextSecondary }} />
            <span>Sales Order Confirmation (SOC): {detailItem?.orderNumber}</span>
          </div>
        }
        open={detailVisible}
        onCancel={() => setDetailVisible(false)}
        footer={[
          ['confirmed', 'processing'].includes((detailItem?.status || '').toLowerCase()) && canUpdate && (
            <Button
              key="planProd"
              icon={<BuildOutlined />}
              type="primary"
              onClick={() => detailItem && handleOpenPlanProduction(detailItem)}
            >
              Plan Production
            </Button>
          ),
          canRevertDelivery && ['delivered', 'shipped', 'closed'].includes((detailItem?.status || '').toLowerCase()) && (
            <Button
              key="revertDelivery"
              icon={<RollbackOutlined />}
              onClick={() =>
                detailItem &&
                confirmWorkflowAction(detailItem, 'revert-delivery', 'Revert to Processing')
              }
            >
              Revert to Processing
            </Button>
          ),
          canPrint && (
            <Button key="print" icon={<PrinterOutlined />} type="default" onClick={() => detailItem && printSalesOrderDocument(detailItem)}>
              Print Sales Order Confirmation (SOC)
            </Button>
          ),
          <Button key="close" onClick={() => setDetailVisible(false)}>
            Close
          </Button>,
        ]}
        width={1020}
      >
        {detailItem && (
          <SalesOrderDetail order={detailItem} customer={getCustomerDisplayName(detailItem)} divisions={divisions} amounts={amounts} />
        )}
      </DraggableResizableModal>

      {/* Downstream Workflow: Create Loading Advice / Delivery Note Modal */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SendOutlined style={{ color: token.colorSuccessText }} />
            <span>Create Loading Advice / Delivery Note — Sales Order Confirmation (SOC): {deliveryOrder?.orderNumber}</span>
          </div>
        }
        open={deliveryModalVisible}
        onOk={handleSubmitCreateDelivery}
        confirmLoading={submittingAction}
        onCancel={() => setDeliveryModalVisible(false)}
        width={920}
        okText="Generate Loading Advice"
      >
        <Form layout="vertical">
          <div style={{
            display: 'flex',
            gap: 16,
            marginBottom: 14,
            padding: '10px 14px',
            background: token.colorFillAlter,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 8,
            fontSize: token.fontSize,
            color: token.colorText
          }}>
            <div><strong>Customer:</strong> {resolveSalesOrderCustomer(deliveryOrder, customers).displayWithCode}</div>
            <div><strong>Order Date:</strong> {deliveryOrder?.orderDate ? dayjs(deliveryOrder.orderDate).format('DD-MMM-YYYY') : '-'}</div>
            <div><strong>Target Delivery:</strong> {deliveryOrder?.deliveryDate ? dayjs(deliveryOrder.deliveryDate).format('DD-MMM-YYYY') : '-'}</div>
            <div><strong>Currency:</strong> {deliveryOrder?.currency || 'PKR'}</div>
          </div>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item label="Dispatch Warehouse" required>
                <Select
                  value={deliveryWarehouseId}
                  onChange={setDeliveryWarehouseId}
                  placeholder="Select source warehouse"
                  options={warehouses.map(w => ({ value: w.id, label: `${w.warehouseCode} — ${w.name}` }))}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label="Delivery Date" required>
                <Input
                  type="date"
                  value={deliveryDate}
                  onChange={(e) => setDeliveryDate(e.target.value)}
                />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item label="Transporter / Carrier">
                <Input
                  value={deliveryCarrier}
                  onChange={(e) => setDeliveryCarrier(e.target.value)}
                  placeholder="e.g. Faisal Movers / Self Truck / Cargo"
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label="Vehicle # / Bilty #">
                <Input
                  value={deliveryTracking}
                  onChange={(e) => setDeliveryTracking(e.target.value)}
                  placeholder="e.g. LES-4512 / BL-89124"
                />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item label="Dispatch Remarks / Gate Pass Instructions">
            <Input.TextArea
              rows={2}
              value={deliveryNotes}
              onChange={(e) => setDeliveryNotes(e.target.value)}
              placeholder="Delivery instructions or driver contact"
            />
          </Form.Item>

          <Divider orientation="left" style={{ margin: '14px 0 10px' }}>
            Line Items to Dispatch (Max = Remaining Balance)
          </Divider>
          <Table
            rowKey="salesOrderItemId"
            size="small"
            pagination={false}
            dataSource={deliveryItems}
            columns={[
              {
                title: 'Item Description',
                key: 'desc',
                render: (_, r) => (
                  <div>
                    <div style={{ fontWeight: 600, color: token.colorText }}>{r.description}</div>
                    {r.itemCode && <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>Code: {r.itemCode}</div>}
                  </div>
                ),
              },
              {
                title: 'Demand',
                dataIndex: 'orderedQuantity',
                key: 'orderedQuantity',
                width: 90,
                align: 'right',
                render: (v, r) => `${formatDecimal(v)} ${r.uom}`,
              },
              {
                title: 'Delivered',
                dataIndex: 'deliveredQuantity',
                key: 'deliveredQuantity',
                width: 90,
                align: 'right',
                render: (v, r) => <span style={{ color: token.colorSuccessText, fontWeight: 600 }}>{formatDecimal(v || 0)} {r.uom}</span>,
              },
              {
                title: 'Remaining',
                dataIndex: 'remainingQuantity',
                key: 'remainingQuantity',
                width: 95,
                align: 'right',
                render: (v, r) => <span style={{ color: token.colorText, fontWeight: 700 }}>{formatDecimal(v)} {r.uom}</span>,
              },
              {
                title: 'This Dispatch Qty',
                key: 'qty',
                width: 150,
                align: 'right',
                render: (_, r, idx) => (
                  <InputNumber
                    min={0}
                    max={r.remainingQuantity}
                    controls={false}
                    value={r.quantity}
                    onChange={(val) => {
                      const updated = [...deliveryItems];
                      updated[idx].quantity = Number(val || 0);
                      setDeliveryItems(updated);
                    }}
                    style={{ width: '100%', fontWeight: 700, color: token.colorSuccessText }}
                  />
                ),
              },
              {
                title: 'Bal After Ship',
                key: 'afterBal',
                width: 100,
                align: 'right',
                render: (_, r) => {
                  const after = Math.max(0, r.remainingQuantity - (r.quantity || 0));
                  return (
                    <span style={{ fontWeight: 600, color: after === 0 ? token.colorSuccessText : token.colorTextSecondary }}>
                      {formatDecimal(after)} {r.uom}
                    </span>
                  );
                },
              },
            ]}
          />
        </Form>
      </DraggableResizableModal>

      {/* Downstream Workflow: Plan Production Modal */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <BuildOutlined style={{ color: token.colorText }} />
            <span>Plan Production — Sales Order Confirmation (SOC): {prodOrder?.orderNumber}</span>
          </div>
        }
        open={productionModalVisible}
        onOk={handleSubmitPlanProduction}
        confirmLoading={submittingAction}
        onCancel={() => setProductionModalVisible(false)}
        width={920}
        okText="Create Production Order(s)"
      >
        <Form layout="vertical">
          <div style={{
            display: 'flex',
            gap: 16,
            marginBottom: 14,
            padding: '10px 14px',
            background: token.colorFillAlter,
            border: `1px solid ${token.colorBorderSecondary}`,
            borderRadius: 8,
            fontSize: token.fontSize,
            color: token.colorText
          }}>
            <div><strong>Customer:</strong> {resolveSalesOrderCustomer(prodOrder, customers).displayWithCode}</div>
            <div><strong>Order Date:</strong> {prodOrder?.orderDate ? dayjs(prodOrder.orderDate).format('DD-MMM-YYYY') : '-'}</div>
            <div><strong>Delivery Due:</strong> {prodOrder?.deliveryDate ? dayjs(prodOrder.deliveryDate).format('DD-MMM-YYYY') : '-'}</div>
            <div><strong>Total Order Lines:</strong> {prodItemsList.length}</div>
          </div>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item label="Planned Production Start Date" required>
                <Input
                  type="date"
                  value={prodStartDate}
                  onChange={(e) => setProdStartDate(e.target.value)}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item label="Planned Completion Date" required>
                <Input
                  type="date"
                  value={prodEndDate}
                  onChange={(e) => setProdEndDate(e.target.value)}
                />
              </Form.Item>
            </Col>
          </Row>

          <Divider orientation="left" style={{ margin: '14px 0 10px' }}>
            Select Line Items to Plan for Production
          </Divider>
          <Table
            rowKey="salesOrderItemId"
            size="small"
            pagination={false}
            dataSource={prodItemsList}
            columns={[
              {
                title: 'Select',
                key: 'sel',
                width: 60,
                align: 'center',
                render: (_, r, idx) => (
                  <Checkbox
                    checked={r.selected}
                    onChange={(e) => {
                      const updated = [...prodItemsList];
                      updated[idx].selected = e.target.checked;
                      setProdItemsList(updated);
                    }}
                  />
                ),
              },
              {
                title: 'Item / Product',
                key: 'item',
                render: (_, r) => (
                  <div>
                    <div style={{ fontWeight: 600, color: token.colorText }}>{r.description}</div>
                    {r.itemCode && <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>Code: {r.itemCode}</div>}
                  </div>
                ),
              },
              {
                title: 'Order Demand',
                dataIndex: 'orderedQuantity',
                key: 'orderedQuantity',
                width: 100,
                align: 'right',
                render: (v, r) => `${formatDecimal(v)} ${r.uom}`,
              },
              {
                title: 'Produced',
                dataIndex: 'producedQuantity',
                key: 'producedQuantity',
                width: 90,
                align: 'right',
                render: (v, r) => <span style={{ color: token.colorText, fontWeight: 600 }}>{formatDecimal(v || 0)} {r.uom}</span>,
              },
              {
                title: 'FG In-Stock',
                dataIndex: 'availableStock',
                key: 'availableStock',
                width: 95,
                align: 'right',
                render: (v, r) => (
                  <span style={{ color: Number(v || 0) > 0 ? token.colorSuccessText : token.colorTextSecondary, fontWeight: 600 }}>
                    {formatDecimal(v || 0)} {r.uom}
                  </span>
                ),
              },
              {
                title: 'Shortage / Net Req',
                dataIndex: 'shortageQuantity',
                key: 'shortageQuantity',
                width: 110,
                align: 'right',
                render: (v, r) => (
                  <span style={{ color: v > 0 ? token.colorError : token.colorSuccessText, fontWeight: 700 }}>
                    {formatDecimal(v)} {r.uom}
                  </span>
                ),
              },
              {
                title: 'Planned Qty',
                key: 'plannedQty',
                width: 150,
                align: 'right',
                render: (_, r, idx) => (
                  <InputNumber
                    min={1}
                    controls={false}
                    disabled={!r.selected}
                    value={r.plannedQuantity}
                    onChange={(val) => {
                      const updated = [...prodItemsList];
                      updated[idx].plannedQuantity = Number(val || 0);
                      setProdItemsList(updated);
                    }}
                    style={{ width: '100%', fontWeight: 700 }}
                  />
                ),
              },
            ]}
          />
        </Form>
      </DraggableResizableModal>

      {/* Dedicated Workflow Confirmation Modal with Item-Wise Quantity Breakdown */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {confirmTarget?.action === 'revert-delivery'
              ? <RollbackOutlined style={{ color: token.colorTextSecondary }} />
              : <CheckCircleOutlined style={{ color: token.colorTextSecondary }} />}
            <span>{confirmTarget?.actionLabel} — Sales Order Confirmation (SOC): {confirmTarget?.record.orderNumber}</span>
          </div>
        }
        open={confirmModalVisible}
        zIndex={2600}
        wrapClassName="erp-sheet-confirm-wrap soc-confirm-wrap"
        styles={{ wrapper: socVars }}
        onCancel={() => {
          if (!confirmActionLoading) {
            setConfirmModalVisible(false);
            setConfirmTarget(null);
          }
        }}
        width={820}
        footer={[
          <Button
            key="cancel"
            onClick={() => {
              setConfirmModalVisible(false);
              setConfirmTarget(null);
            }}
            disabled={confirmActionLoading}
          >
            Cancel
          </Button>,
          <Button
            key="confirm"
            type="primary"
            loading={confirmActionLoading}
            danger={['cancel', 'delete'].includes(confirmTarget?.action || '')}
            onClick={async () => {
              if (!confirmTarget) return;
              const isLifecycle = LIFECYCLE_ACTIONS.includes(confirmTarget.action);
              const reason = lifecycleReason.trim();
              if (isLifecycle && lifecycleReasonRequired(confirmTarget) && reason.length < 10) {
                message.error('Please enter a reason of at least 10 characters. It is recorded in the audit trail.');
                return;
              }
              setConfirmActionLoading(true);
              try {
                await handleAction(
                  confirmTarget.record.id,
                  confirmTarget.action,
                  isLifecycle ? { reason: reason || undefined, forceCascade: isAdmin && lifecycleForce } : undefined,
                );
                setConfirmModalVisible(false);
                setConfirmTarget(null);
                setLifecycleReason('');
                setLifecycleForce(false);
              } finally {
                setConfirmActionLoading(false);
              }
            }}
          >
            Yes, {confirmTarget?.actionLabel}
          </Button>,
        ]}
      >
        {confirmTarget && (
          <div className="soc-confirm" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {LIFECYCLE_ACTIONS.includes(confirmTarget.action) && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  padding: 12,
                  borderRadius: token.borderRadiusLG,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  background: token.colorFillQuaternary,
                }}
              >
                <div style={{ fontWeight: 600, color: token.colorText }}>
                  Reason{lifecycleReasonRequired(confirmTarget) ? ' (required)' : ' (optional)'}
                </div>
                <Input.TextArea
                  rows={2}
                  maxLength={500}
                  showCount
                  value={lifecycleReason}
                  onChange={(e) => setLifecycleReason(e.target.value)}
                  placeholder="Explain why this action is being taken. The reason is recorded in the activity log."
                />
                {isAdmin && ['cancel', 'revert-delivery'].includes(confirmTarget.action) && (
                  <Checkbox checked={lifecycleForce} onChange={(e) => setLifecycleForce(e.target.checked)}>
                    <span style={{ color: token.colorTextSecondary }}>
                      Force as Administrator: proceed even if dispatched delivery notes, production orders or packing
                      entries exist. Draft delivery notes and draft production orders are cancelled with the order;
                      dispatched delivery notes stay in place and must be reversed individually.
                    </span>
                  </Checkbox>
                )}
              </div>
            )}
            {confirmTarget.action === 'revert-delivery' && (
              <Alert
                type="warning"
                showIcon
                message="Administrator Recovery: Undo Premature Delivery Status"
                description="This action reverts the order from Delivered/Shipped and recalculates each line item's shipped and remaining balance strictly from actual confirmed Sales Deliveries (Gate Passes). The order will return to Processing (when partial deliveries exist) or Confirmed (when zero deliveries exist) so remaining items can be dispatched through Sales -> Deliveries."
              />
            )}
            <div style={{ color: token.colorTextSecondary }}>
              Please verify line items, rates, and tax breakdown below before confirming{' '}
              <strong style={{ color: token.colorText }}>{confirmTarget.actionLabel}</strong>:
            </div>
            <PreConfirmVerificationCard
              summary={summarizeLinesTaxVerification(confirmTarget.items, 0)}
              currency={confirmTarget.record.currency || 'PKR'}
              showSocColumn={false}
              headerItems={[
                {
                  label: 'Sales Order Confirmation (SOC)',
                  value: confirmTarget.record.orderNumber || '-',
                },
                {
                  label: 'Customer',
                  value: resolveSalesOrderCustomer(confirmTarget.record, customers).displayWithCode,
                },
                {
                  label: 'Current Status',
                  value: (
                    <Tag color="blue" style={{ fontWeight: 700, margin: 0 }}>
                      {confirmTarget.record.status?.toUpperCase()}
                    </Tag>
                  ),
                },
                {
                  label: 'Order Date',
                  value: confirmTarget.record.orderDate ? dayjs(confirmTarget.record.orderDate).format('DD-MMM-YYYY') : '-',
                },
              ]}
            />
          </div>
        )}
      </DraggableResizableModal>

      {/* Enterprise Pre-Save Order Confirmation Dialog (Matching Daily Production Entry Wizard Style) */}
      <Modal
        open={confirmOrderVisible}
        title={
          <div>
            <div style={{ fontSize: token.fontSizeHeading5, fontWeight: 700, color: token.colorText }}>
              {editingItem ? 'Verify Sales Order Confirmation (SOC) Update' : 'Verify Sales Order Confirmation (SOC) Before Saving'}
            </div>
            <div style={{ fontSize: token.fontSize, fontWeight: 400, color: token.colorTextSecondary }}>
              Check the customer, items, rates and tax before saving
            </div>
          </div>
        }
        centered
        width={820}
        zIndex={10050}
        onCancel={() => setConfirmOrderVisible(false)}
        footer={
          <div style={{ display: 'flex', flexDirection: 'column', gap: token.marginSM }}>
          {isAdminOverrideEdit && (
            <div
              style={{
                textAlign: 'left',
                padding: token.paddingSM,
                borderRadius: token.borderRadiusLG,
                border: `1px solid ${token.colorWarningBorder}`,
                background: token.colorWarningBg,
              }}
            >
              <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorWarningText, marginBottom: token.marginXS }}>
                Administrator override edit of a {String(editingItem?.status || '')} order. Enter the reason for this change (at least 10 characters). It is recorded in the activity log.
              </div>
              <Input.TextArea
                rows={2}
                value={adminEditReason}
                onChange={(e) => setAdminEditReason(e.target.value)}
                placeholder="Reason for editing this order (required)"
                maxLength={500}
                showCount
              />
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '6px 0' }}>
            <Button
              onClick={() => setConfirmOrderVisible(false)}
            >
              Back to edit
            </Button>
            <Button
              type="primary"
              icon={<CheckCircleOutlined />}
              onClick={() => {
                if (isAdminOverrideEdit && adminEditReason.trim().length < 10) {
                  message.error('Enter a reason of at least 10 characters for this Administrator override edit.');
                  return;
                }
                void executeOrderSave(pendingOrderValues);
              }}
            >
              {editingItem ? 'Confirm and update' : 'Confirm and save'}
            </Button>
          </div>
          </div>
        }
      >
        {(() => {
          const selCustomer = customers.find((c) => c.id === pendingOrderValues?.customerId);
          const selDivision = divisions.find((d) => d.id === (pendingOrderValues?.divisionId || selectedDivision));
          const validLines = lineItems.filter((l) => l.itemId && String(l.itemId).trim() !== '');
          const verificationSummary = summarizeLinesTaxVerification(validLines, 18);
          const curr = pendingOrderValues?.currency || 'PKR';

          return (
            <div style={{ padding: '8px 0', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <PreConfirmVerificationCard
                summary={verificationSummary}
                currency={curr}
                showSocColumn={false}
                onApplyStandardTax={() => {
                  const updated = lineItems.map((l) => {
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
                  setLineItems(updated);
                  const nextSummary = summarizeLinesTaxVerification(
                    updated.filter((l) => l.itemId && String(l.itemId).trim() !== ''),
                    18,
                  );
                  const disc = Number(form.getFieldValue('discountAmount') || 0);
                  const frt = Number(form.getFieldValue('freightAmount') || 0);
                  form.setFieldsValue({
                    subtotal: nextSummary.subtotal,
                    taxAmount: nextSummary.taxAmount,
                    totalAmount: Math.max(0, Math.round((nextSummary.grandTotal - disc + frt) * 100) / 100),
                  });
                  message.success('Standard 18% Tax applied to all Sales Order Confirmation (SOC) lines');
                }}
                headerItems={[
                  {
                    label: 'Selected Customer',
                    value: resolveSalesOrderCustomer(
                      { customerId: pendingOrderValues?.customerId, customer: selCustomer },
                      customers,
                    ).displayWithCode,
                  },
                  {
                    label: 'Division & SOC #',
                    value: `SOC-${String(pendingOrderValues?.socNumber || watchedSocNumber || '').replace(/^SOC-/i, '')}`,
                    subtext: selDivision ? `${selDivision.divisionCode} — ${selDivision.name}` : undefined,
                  },
                  {
                    label: 'Customer PO #',
                    value: pendingOrderValues?.customerPo?.trim() || 'Not Provided',
                    subtext: pendingOrderValues?.customerPoDate
                      ? `PO Date: ${dayjs(pendingOrderValues.customerPoDate).format('DD-MMM-YYYY')}`
                      : undefined,
                  },
                  {
                    label: 'Delivery Schedule',
                    value: pendingOrderValues?.deliveryDate
                      ? dayjs(pendingOrderValues.deliveryDate).format('DD-MMM-YYYY')
                      : 'Standard Lead-Time',
                  },
                ]}
              />

              {(() => {
                if (!customerCreditStatus) return null;
                const creditLimit = Number(customerCreditStatus.creditLimit || 0);
                const currentBal = Number(customerCreditStatus.currentBalance || 0);
                const orderTotal = verificationSummary.grandTotal;
                const projectedExposure = Math.round((currentBal + orderTotal) * 100) / 100;
                const exceedsLimit = creditLimit > 0 && orderTotal > 0 && (orderTotal > creditLimit || projectedExposure > creditLimit);
                if (!exceedsLimit) return null;

                return (
                  <Alert
                    type="info"
                    showIcon
                    message={
                      <span>
                        <strong>Credit Limit Notice:</strong> Order total (
                        <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                          Rs {formatSmartCurrency(orderTotal)}
                        </strong>
                        ) {orderTotal > creditLimit ? 'exceeds' : `plus current receivable brings projected exposure (`}
                        {orderTotal > creditLimit ? null : (
                          <>
                            <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                              Rs {formatSmartCurrency(projectedExposure)}
                            </strong>
                            {') above '}
                          </>
                        )}
                        customer&apos;s{' '}
                        <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                          Rs {formatSmartCurrency(creditLimit)}
                        </strong>{' '}
                        credit limit. Deliveries will be checked against live receivable exposure at dispatch.
                      </span>
                    }
                  />
                );
              })()}

            </div>
          );
        })()}
      </Modal>

      {/* Large Orbital Animated SaveResultDialog */}
      <SaveResultDialog
        open={saveResultOpen}
        phase={saveResultPhase}
        result={saveResultData}
        errorMessage={saveResultError}
        successTitle={saveResultSuccessTitle}
        onRetry={saveResultRetry}
        onClose={() => setSaveResultOpen(false)}
      />

      {/* Credit Hold Override Modal (Sales Orders only block when management credit_hold = true) */}
      <Modal
        title={
          creditOverrideModal?.policy?.creditHold
            ? 'Customer Credit Hold — Authorized Override Required'
            : 'Credit Policy Check — Authorized Override Required'
        }
        open={Boolean(creditOverrideModal?.open)}
        width={680}
        zIndex={2600}
        onCancel={() => setCreditOverrideModal(null)}
        okText="Proceed with Authorized Override"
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
          if (ctx?.mode === 'save' && ctx.saveValues) {
            void executeOrderSave(ctx.saveValues, {
              creditOverride: true,
              creditOverrideReason: creditOverrideReason.trim(),
            });
          } else if (ctx?.mode === 'action' && ctx.actionId && ctx.actionName) {
            void handleAction(ctx.actionId, ctx.actionName, {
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
              <Descriptions bordered size="small" column={2} labelStyle={{ whiteSpace: 'nowrap' }}>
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
                <Descriptions.Item label="Document Amount">
                  <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    Rs {formatSmartCurrency(creditOverrideModal.policy.proposedAmount || 0)}
                  </span>
                </Descriptions.Item>
                <Descriptions.Item label="Projected Exposure">
                  <strong style={{ color: token.colorError, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    Rs {formatSmartCurrency(creditOverrideModal.policy.projectedBalance || 0)}
                  </strong>
                </Descriptions.Item>
              </Descriptions>
            )}
            {creditOverrideModal.policy && (
              <div style={{ lineHeight: 1.7 }}>
                <div>Un-invoiced confirmed deliveries: <strong>Rs {formatSmartCurrency(creditOverrideModal.policy.uninvoicedDeliveriesExposure || 0)}</strong></div>
                <div>Open Sales Order Confirmations (SOC), undelivered: <strong>Rs {formatSmartCurrency(creditOverrideModal.policy.openOrdersExposure || 0)}</strong></div>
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
                placeholder="Enter authorized finance/director approval note (recorded permanently in Order Audit Notes)"
                value={creditOverrideReason}
                onChange={(e) => setCreditOverrideReason(e.target.value)}
              />
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};

export default SalesOrderManagement;
