import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Alert, Table, Button, Form, Input, Select, App,
  InputNumber, Row, Col, Descriptions, Divider, Tooltip, Tag, Modal, Badge, Checkbox, theme,
} from 'antd';
import {
  PlusOutlined, EditOutlined, SearchOutlined, EyeOutlined, CheckOutlined,
  CarOutlined, InboxOutlined, StopOutlined, ReloadOutlined, FileExcelOutlined,
  PrinterOutlined, FilterOutlined, CloseCircleOutlined, UserOutlined, BarcodeOutlined,
  CalendarOutlined, ShoppingCartOutlined, DollarOutlined, CheckCircleOutlined,
  BuildOutlined, BranchesOutlined, SendOutlined, DownOutlined, UpOutlined, ApartmentOutlined,
  DatabaseOutlined, SaveOutlined, CloseOutlined, ClearOutlined, AppstoreOutlined,
  ExclamationCircleOutlined, InfoCircleOutlined, ClockCircleOutlined, RightCircleOutlined, WhatsAppOutlined,
  RollbackOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import { AdminOverrideBanner } from '../../components/shared/AdminOverrideNotice';
import { formatDecimal, formatNumber, formatSmartCurrency } from '../../utils/numberFormat';
import { ERPLineItems, ERPLine, DraggableResizableModal, SaveResultDialog, PreConfirmVerificationCard, TableColumnSelector, useColumnVisibility } from '../../components/shared';
import type { SaveResultData, SaveResultPhase } from '../../components/shared/SaveResultDialog';
import { resolveEffectiveTaxPercent, summarizeLinesTaxVerification } from '../../utils/salesTaxVerification';
import { matchesTabRefresh, TAB_REFRESH_EVENT, triggerTabRefresh } from '../../services/tabSessionCache';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import { usePermission } from '../../hooks/usePermission';
import dayjs from 'dayjs';
import isSameOrBefore from 'dayjs/plugin/isSameOrBefore';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import './SalesInvoiceManagement.css';
import { printSalesOrderDocument, printTableList, printLoadingAdviceSlip } from '../../utils/printTemplates';
import {
  DEFAULT_COMPANY_NAME,
  openWhatsAppWithTemplate,
} from '../../utils/whatsappTemplateRenderer';

dayjs.extend(isSameOrBefore);
dayjs.extend(isSameOrAfter);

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

const STATUS_OPTIONS = ['All statuses', 'Draft', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Closed', 'Cancelled'];

export interface ResolvedOrderCustomer {
  name: string;
  code: string;
  displayWithCode: string;
}

export function normalizeSalesUomCode(raw?: string | null): string {
  const cleaned = String(raw || '').trim().toUpperCase();
  if (!cleaned) return '';
  if (cleaned === 'METER' || cleaned === 'METERS' || cleaned === 'MTR' || cleaned === 'MTRS') return 'M';
  if (cleaned === 'GROSS') return 'GRS';
  if (cleaned === 'KILOGRAM' || cleaned === 'KILOGRAMS' || cleaned === 'KGS') return 'KG';
  return cleaned;
}

export function resolveDivisionDefaultUom(
  division?: { divisionCode?: string; name?: string } | null,
): string {
  if (!division) return '';
  const code = String(division.divisionCode || '').trim().toUpperCase();
  const name = String(division.name || '').trim().toLowerCase();
  if (code.includes('CCD') || name.includes('control cable') || name.includes('cable')) return 'M';
  if (code.includes('SPI') || name.includes('spoke')) return 'GRS';
  if (code.includes('WRD') || name.includes('wire')) return 'KG';
  return '';
}

export function resolveOrderLineUom(
  item: any,
  division?: { divisionCode?: string; name?: string } | null,
): string {
  const fromItem = normalizeSalesUomCode(
    item?.uom?.code ||
    item?.uomCode ||
    item?.item?.salesUom?.code ||
    item?.item?.baseUom?.code,
  );
  if (fromItem) return fromItem;
  return resolveDivisionDefaultUom(division) || 'Units';
}

export function resolveOrderUomLabel(
  record: { divisionId?: string | null; division?: { id?: string; divisionCode?: string; name?: string } | null; items?: any[] } | null | undefined,
  divisionsList: Array<{ id: string; divisionCode: string; name: string }> = [],
): string {
  if (!record) return 'Units';
  const div = record.division || divisionsList.find((d) => d.id === record.divisionId) || null;
  const items = record.items || [];
  const uoms = Array.from(
    new Set(items.map((it: any) => resolveOrderLineUom(it, div)).filter(Boolean)),
  );
  if (uoms.length === 1) return uoms[0];
  if (uoms.length > 1) return uoms.join('/');
  return resolveDivisionDefaultUom(div) || 'Units';
}

export interface UomKpiBucket {
  uom: string;
  demand: number;
  delivered: number;
  remaining: number;
}

export interface SalesOrderKpiSummary {
  totalOrdersCount: number;
  totalDemandQty: number;
  totalDeliveredQty: number;
  remainingBalanceQty: number;
  dispatchPercentage: string;
  balancePercentage: string;
  totalGrossAmount: number;
  primaryUom: string;
  isMixedUom: boolean;
  uomBuckets: UomKpiBucket[];
}

export function summarizeSalesOrderKpis(
  orders: Array<Pick<SalesOrder, 'totalAmount' | 'divisionId' | 'division' | 'items'>>,
  divisionsList: Array<{ id: string; divisionCode: string; name: string }> = [],
  activeDivisionId?: string,
  totalCount?: number,
): SalesOrderKpiSummary {
  const list = orders || [];
  const totalOrdersCount = totalCount || list.length;
  const activeDivision = activeDivisionId
    ? divisionsList.find((d) => d.id === activeDivisionId) || null
    : null;

  let totalDemandQty = 0;
  let totalDeliveredQty = 0;
  let totalGrossAmount = 0;
  const bucketMap = new Map<string, UomKpiBucket>();

  list.forEach((ord) => {
    totalGrossAmount += Number(ord.totalAmount || 0);
    const ordDiv = ord.division || divisionsList.find((d) => d.id === ord.divisionId) || activeDivision;
    const items = ord.items || [];
    items.forEach((it: any) => {
      const demand = Number(it.quantity || it.orderedQuantity || 0);
      const delivered = Number(it.deliveredQuantity ?? it.shippedQuantity ?? 0);
      const remaining = Math.max(0, demand - delivered);
      totalDemandQty += demand;
      totalDeliveredQty += delivered;

      const uom = resolveOrderLineUom(it, ordDiv);
      const existing = bucketMap.get(uom) || { uom, demand: 0, delivered: 0, remaining: 0 };
      existing.demand += demand;
      existing.delivered += delivered;
      existing.remaining += remaining;
      bucketMap.set(uom, existing);
    });
  });

  const uomBuckets = Array.from(bucketMap.values()).sort((a, b) => b.demand - a.demand);
  const isMixedUom = uomBuckets.length > 1;
  const primaryUom =
    uomBuckets.length >= 1
      ? uomBuckets[0].uom
      : resolveDivisionDefaultUom(activeDivision) || 'Units';

  const remainingBalanceQty = Math.max(0, totalDemandQty - totalDeliveredQty);
  const dispatchPercentage = totalDemandQty > 0 ? ((totalDeliveredQty / totalDemandQty) * 100).toFixed(1) : '0.0';
  const balancePercentage = totalDemandQty > 0 ? ((remainingBalanceQty / totalDemandQty) * 100).toFixed(1) : '100.0';

  return {
    totalOrdersCount,
    totalDemandQty,
    totalDeliveredQty,
    remainingBalanceQty,
    dispatchPercentage,
    balancePercentage,
    totalGrossAmount,
    primaryUom,
    isMixedUom,
    uomBuckets,
  };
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
  color?: string;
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
    diffs.push({ field: 'SOC Number', oldVal: oldSoc, newVal: newSoc, color: '#2563eb' });
  }

  // 1b. Customer PO #
  const oldPo = (original.customerPo || '').trim() || '-';
  const newPo = (values.customerPo ? String(values.customerPo).trim() : '') || '-';
  if (oldPo !== newPo) {
    diffs.push({ field: 'Customer PO #', oldVal: oldPo, newVal: newPo, color: '#0284c7' });
  }

  // 2. Customer
  if (values.customerId && values.customerId !== original.customerId) {
    const oldC = customersList.find(c => c.id === original.customerId);
    const newC = customersList.find(c => c.id === values.customerId);
    diffs.push({
      field: 'Customer',
      oldVal: oldC?.name || oldC?.companyName || original.customer?.companyName || original.customer?.name || 'Previous Customer',
      newVal: newC?.name || newC?.companyName || 'New Customer',
      color: '#059669',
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
      color: '#7c3aed',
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
      oldVal: `PKR ${oldTotal.toLocaleString()}`,
      newVal: `PKR ${Math.round(newTotal).toLocaleString()}`,
      color: '#059669',
    });
  }

  return diffs;
}

const SalesOrderManagement: React.FC = () => {
  const { message } = App.useApp();
  const { can, canAny, isAdmin } = usePermission();
  const navigate = useNavigate();
  const canCreate = can('sales.orders.create');
  const canUpdate = can('sales.orders.update');
  const canApprove = can('sales.orders.approve');
  const canDelete = can('sales.orders.delete');
  const canExport = can('sales.orders.export');
  const canPrint = can('sales.orders.print');
  const canRevertDelivery = can('sales.orders.revert_delivery');

  const [data, setData] = useState<SalesOrder[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sortBy, setSortBy] = useState<'orderDate' | 'orderNumber' | 'division' | 'customer' | 'totalQty' | 'totalAmount'>('orderNumber');
  const [sortOrder, setSortOrder] = useState<'ASC' | 'DESC'>('ASC');

  // Chevron Process filter state
  const [activeChevron, setActiveChevron] = useState<string>('ALL');

  // Filter States
  const [filterDivision, setFilterDivision] = useState<string | undefined>(undefined);
  const [filterCurrency, setFilterCurrency] = useState<string | undefined>(undefined);
  const [filterCustomer, setFilterCustomer] = useState<string | undefined>(undefined);
  const [filterStatus, setFilterStatus] = useState<string | undefined>(undefined);
  const [filterDateFrom, setFilterDateFrom] = useState<string | undefined>(undefined);
  const [filterDateTo, setFilterDateTo] = useState<string | undefined>(undefined);
  const [filtersCollapsed, setFiltersCollapsed] = useState<boolean>(true);
  const [search, setSearch] = useState('');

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
  const [sections, setSections] = useState<Array<{ id: string; name: string; sectionCode?: string; divisionId?: string }>>([]);
  const { token } = theme.useToken();
  const [selectedDivision, setSelectedDivision] = useState<string | undefined>(undefined);
  const selectedCustomerId = Form.useWatch('customerId', form);
  const watchedDeliveryDate = Form.useWatch('deliveryDate', form);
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
    color: string;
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
                divisionId: c.divisionId || c.division_id || null,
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
                  divisionId: cust.divisionId || cust.division_id || null,
                });
              } else if (!existing.divisionId && (cust.divisionId || cust.division_id)) {
                existing.divisionId = cust.divisionId || cust.division_id;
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

  const fetchData = useCallback(async (
    pageNum: number = 1,
    currentLimit: number = pageSize,
    currentSortBy: 'orderDate' | 'orderNumber' | 'division' | 'customer' | 'totalQty' | 'totalAmount' = sortBy,
    currentSortOrder: 'ASC' | 'DESC' = sortOrder,
  ) => {
    setLoading(true);
    try {
      const params: any = {
        page: pageNum,
        limit: currentLimit,
        sortBy: currentSortBy,
        sortField: currentSortBy,
        sortOrder: currentSortOrder,
      };
      if (search) params.search = search;
      if (filterCustomer) params.customerId = filterCustomer;
      if (filterDivision) params.divisionId = filterDivision;
      if (filterCurrency) params.currency = filterCurrency;
      if (filterDateFrom) params.dateFrom = filterDateFrom;
      if (filterDateTo) params.dateTo = filterDateTo;
      if (filterStatus && filterStatus !== 'All statuses') {
        params.status = filterStatus;
      } else if (activeChevron !== 'ALL') {
        const chevronStatusMap: Record<string, string> = {
          DRAFT: 'Draft',
          PROCESSING: 'Confirmed,Processing',
          DELIVERED: 'Shipped,Delivered',
          CANCELLED: 'Cancelled,Closed',
        };
        if (chevronStatusMap[activeChevron]) {
          params.status = chevronStatusMap[activeChevron];
        }
      }
      const response = await apiService.get<{ data: SalesOrder[]; total: number }>('/sales/orders', params);
      setData(response.data || []);
      setTotal(response.total || 0);
    } catch {
      message.error('Failed to fetch orders');
    } finally {
      setLoading(false);
    }
  }, [search, filterCustomer, filterStatus, filterDivision, filterCurrency, filterDateFrom, filterDateTo, activeChevron, pageSize, sortBy, sortOrder, message]);

  useEffect(() => {
    fetchData(page, pageSize, sortBy, sortOrder);
  }, [page, pageSize, sortBy, sortOrder, fetchData]);

  // Global header tab refresh
  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, '/sales/orders')) {
        void fetchData(page, pageSize);
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
  }, [fetchData, page, pageSize]);

  // Chevron status counts
  const chevronCounts = useMemo(() => {
    return {
      all: total || data.length,
      draft: data.filter(d => (d.status || '').toLowerCase() === 'draft').length,
      processing: data.filter(d => ['confirmed', 'processing'].includes((d.status || '').toLowerCase())).length,
      delivered: data.filter(d => ['shipped', 'delivered'].includes((d.status || '').toLowerCase())).length,
      cancelled: data.filter(d => ['cancelled', 'closed'].includes((d.status || '').toLowerCase())).length,
    };
  }, [data, total]);

  // Preserve authoritative server-side global multi-page sort order (never re-sort locally)
  const displayedOrders = useMemo(() => {
    return data.filter(d => {
      const status = (d.status || '').toLowerCase();
      // Chevron filter
      if (activeChevron === 'DRAFT' && status !== 'draft') return false;
      if (activeChevron === 'PROCESSING' && !['confirmed', 'processing'].includes(status)) return false;
      if (activeChevron === 'DELIVERED' && !['shipped', 'delivered'].includes(status)) return false;
      if (activeChevron === 'CANCELLED' && !['cancelled', 'closed'].includes(status)) return false;

      // Division filter
      if (filterDivision && d.divisionId !== filterDivision) return false;

      // Currency filter
      if (filterCurrency && d.currency?.toUpperCase() !== filterCurrency.toUpperCase()) return false;

      // Customer filter
      if (filterCustomer && d.customerId !== filterCustomer) return false;

      // Status filter
      if (filterStatus && filterStatus !== 'All statuses' && status !== filterStatus.toLowerCase()) return false;

      // Date Range filter
      if (filterDateFrom && d.orderDate && dayjs(d.orderDate).isBefore(dayjs(filterDateFrom), 'day')) return false;
      if (filterDateTo && d.orderDate && dayjs(d.orderDate).isAfter(dayjs(filterDateTo), 'day')) return false;

      return true;
    });
  }, [data, activeChevron, filterDivision, filterCurrency, filterCustomer, filterStatus, filterDateFrom, filterDateTo]);

  // Authoritative Action KPI Metrics for Sales Orders (dynamic division/item UOM)
  const kpiMetrics = useMemo(
    () => summarizeSalesOrderKpis(displayedOrders, divisions, filterDivision, total),
    [displayedOrders, divisions, filterDivision, total],
  );

  // Available currencies
  const availableCurrencies = useMemo(() => {
    const set = new Set<string>(['PKR', 'USD', 'EUR', 'GBP']);
    data.forEach(d => { if (d.currency) set.add(d.currency); });
    return Array.from(set);
  }, [data]);

  const activeFilterCount = [filterDivision, filterCurrency, filterCustomer, filterStatus, filterDateFrom, filterDateTo].filter(Boolean).length;

  // Clear all filters handler
  const handleClearAll = () => {
    setActiveChevron('ALL');
    setFilterDivision(undefined);
    setFilterCurrency(undefined);
    setFilterCustomer(undefined);
    setFilterStatus(undefined);
    setFilterDateFrom(undefined);
    setFilterDateTo(undefined);
    setSearch('');
    setPage(1);
    void fetchData(1, pageSize);
    message.info('All filters reset');
  };

  // CSV Export
  const handleExportCsv = useCallback(() => {
    if (displayedOrders.length === 0) {
      message.warning('No order records to export');
      return;
    }
    const headers = ['SOC / Order #', 'Customer', 'Order Date', 'Delivery Date', 'Currency', 'Subtotal', 'Discount', 'Tax', 'Freight', 'Total Amount', 'Status'];
    const rows = displayedOrders.map(o => {
      const custName = getCustomerDisplayName(o);
      return [
        `"${o.orderNumber}"`,
        `"${custName}"`,
        `"${o.orderDate || ''}"`,
        `"${o.deliveryDate || ''}"`,
        `"${o.currency || 'PKR'}"`,
        o.subtotal || 0,
        o.discountAmount || 0,
        o.taxAmount || 0,
        o.freightAmount || 0,
        o.totalAmount || 0,
        `"${o.status}"`,
      ];
    });
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `sales_orders_soc_${dayjs().format('YYYYMMDD_HHmmss')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success('Sales orders (SOC) exported to CSV');
  }, [displayedOrders, getCustomerDisplayName, message]);

  // Print
  const handlePrint = useCallback(() => {
    const headers = ['Order #', 'Customer', 'Date', 'Delivery Date', 'Subtotal', 'Tax', 'Total Amount', 'Status'];
    const rows = displayedOrders.map(ord => [
      ord.orderNumber,
      getCustomerDisplayName(ord),
      ord.orderDate || '-',
      ord.deliveryDate || '-',
      `Rs ${formatDecimal(ord.subtotal || 0)}`,
      `Rs ${formatDecimal(ord.taxAmount || 0)}`,
      `Rs ${formatDecimal(ord.totalAmount || 0)}`,
      ord.status,
    ]);
    printTableList('Sales Orders Report', headers, rows);
  }, [displayedOrders, getCustomerDisplayName]);

  const handleCreate = useCallback(async () => {
    setEditingItem(null);
    setSelectedDivision(undefined);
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
  }, [form]);

  // Register action buttons into Main Header (Top Application Header)
  useEffect(() => {
    const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
    setHeaderActions([
      {
        key: 'new-order',
        node: canCreate ? (
          <Button
            className="btn-new-invoice"
            icon={<PlusOutlined />}
            onClick={handleCreate}
          >
            + New Sales Order
          </Button>
        ) : null,
      },
      {
        key: 'refresh',
        node: (
          <Button
            className="btn-inv-white"
            icon={<ReloadOutlined />}
            onClick={() => fetchData(page, pageSize)}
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
        key: 'fg-inventory',
        node: (
          <Button
            className="btn-inv-white"
            icon={<DatabaseOutlined />}
            onClick={() => navigate('/sales/finished-goods')}
          >
            FG Inventory
          </Button>
        ),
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
    ]);

    return () => {
      clearHeaderActions();
    };
  }, [page, pageSize, canCreate, canExport, canPrint, handleCreate, handleExportCsv, handlePrint, fetchData, navigate]);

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
        ? ` Updated fields: ${diffs.map(d => `${d.field} (${d.oldVal} ➔ ${d.newVal})`).join(', ')}.`
        : '';

      const diffExtraNode = diffs.length > 0 ? (
        <div style={{ marginTop: 12, padding: '10px 14px', background: 'rgba(37, 99, 235, 0.05)', border: '1px solid rgba(37, 99, 235, 0.2)', borderRadius: 8, textAlign: 'left' }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: '#2563eb', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 }}>
            🔄 Updated Fields:
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {diffs.map((d, i) => (
              <div key={i} style={{ fontSize: 12.5, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: '#64748b', fontWeight: 600 }}>{d.field}:</span>
                <span style={{ fontWeight: 700, color: d.color || '#2563eb' }}>{d.oldVal} ➔ {d.newVal}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null;

      setSaveResultPhase('success');
      setSaveResultSuccessTitle(isEdit ? 'Sales Order Updated Successfully' : 'Sales Order Created Successfully');
      setSaveResultData({
        title: isEdit ? 'Sales Order Updated Successfully' : 'Sales Order Created Successfully',
        message: `Sales Order ${orderNum} for "${custName}" has been successfully ${isEdit ? 'updated' : 'recorded'}.${diffSummaryText}`,
        recordType: 'Order Number',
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
      fetchData(page, pageSize);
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
          ? `Sales order status has been restored to "${revertedStatus}" and item balances recalculated from confirmed Sales Deliveries.`
          : `The sales order workflow transition to "${displayLabel}" has completed.`,
        recordType: 'Sales Order',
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
      fetchData(page, pageSize);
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

  const confirmWorkflowAction = async (record: SalesOrder, action: string, actionLabel: string, color: string) => {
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
      color,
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
      fetchData(page, pageSize);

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

      Modal.success({
        title: 'Loading Advice / Delivery Note Generated',
        width: 600,
        centered: true,
        content: (
          <div style={{ marginTop: 12 }}>
            <div style={{ padding: '12px 16px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 8, marginBottom: 16 }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: '#166534', marginBottom: 6 }}>
                ✅ Loading Advice #{deliveryData.deliveryNumber || 'Created'}
              </div>
              <div style={{ fontSize: 12.5, color: '#334155', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div><strong>Sales Order / SOC:</strong> {deliveryOrder.orderNumber}</div>
                <div><strong>Customer:</strong> {resolveSalesOrderCustomer(deliveryOrder, customers).displayWithCode}</div>
                <div><strong>Dispatch Date:</strong> {deliveryDate}</div>
                {deliveryCarrier && <div><strong>Transporter:</strong> {deliveryCarrier}</div>}
                {deliveryTracking && <div><strong>Vehicle / Bilty #:</strong> {deliveryTracking}</div>}
              </div>
            </div>
            <p style={{ fontSize: 13, color: '#475569', margin: 0 }}>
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
                      company: DEFAULT_COMPANY_NAME,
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
        okText: '🖨️ Print Loading Advice Slip',
        okButtonProps: { style: { backgroundColor: '#059669', borderColor: '#059669', height: 38, fontWeight: 700 } },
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
      fetchData(page, pageSize);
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

  // Pixel-Perfect Multi-line Columns mirroring Invoices Design
  const columns: ColumnsType<SalesOrder> = [
    {
      title: 'Order Date / Dates',
      key: 'dates',
      width: 195,
      sorter: true,
      sortOrder: antdSortOrderFor('orderDate'),
      render: (_, record) => (
        <div className="inv-dates-cell" style={{ whiteSpace: 'nowrap' }}>
          <div className="inv-date-row" style={{ whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="badge-inv-date" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
              <CalendarOutlined style={{ marginRight: 3 }} /> Order
            </span>
            <span className="inv-date-val" style={{ whiteSpace: 'nowrap', fontWeight: 700, fontSize: 12.5, color: 'var(--inv-text-primary, #0f172a)' }}>
              {record.orderDate ? dayjs(record.orderDate).format('DD-MMM-YYYY') : '-'}
            </span>
          </div>
          {record.deliveryDate && (
            <div className="inv-date-row" style={{ whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="badge-inv-due" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                <CarOutlined style={{ marginRight: 3 }} /> Delivery
              </span>
              <span className="inv-date-val" style={{ whiteSpace: 'nowrap', fontWeight: 600, fontSize: 12, color: 'var(--theme-accent, #0284c7)' }}>
                {dayjs(record.deliveryDate).format('DD-MMM-YYYY')}
              </span>
            </div>
          )}
        </div>
      ),
    },
    {
      title: 'Sales Order / SOC',
      key: 'order',
      width: 180,
      sorter: true,
      sortOrder: antdSortOrderFor('orderNumber'),
      render: (_, record) => {
        return (
          <div className="inv-doc-cell" style={{ whiteSpace: 'nowrap' }}>
            <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--theme-accent, #2563eb)', letterSpacing: 0.3, whiteSpace: 'nowrap' }}>
              {record.orderNumber}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, whiteSpace: 'nowrap' }}>
              <span style={{
                background: 'var(--inv-filter-card-bg, #f1f5f9)',
                color: 'var(--inv-text-secondary, #475569)',
                border: '1px solid var(--inv-filter-card-border, #cbd5e1)',
                borderRadius: 3,
                padding: '1px 6px',
                fontSize: 10.5,
                fontWeight: 700,
                textTransform: 'uppercase',
                whiteSpace: 'nowrap'
              }}>
                {record.currency || 'PKR'}
              </span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Division',
      key: 'division',
      width: 160,
      sorter: true,
      sortOrder: antdSortOrderFor('division'),
      render: (_, record) => {
        const div = record.division || divisions.find(d => d.id === record.divisionId);
        if (!div) return <span style={{ color: 'var(--inv-text-muted, #64748b)', fontSize: 12 }}>-</span>;
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, whiteSpace: 'nowrap' }}>
            <div>
              <span style={{
                background: 'var(--inv-badge-customer-bg, #f0f9ff)',
                color: 'var(--inv-badge-customer-text, #0369a1)',
                border: '1px solid var(--inv-badge-customer-border, #bae6fd)',
                borderRadius: 3,
                padding: '1px 6px',
                fontSize: 11,
                fontFamily: 'monospace',
                fontWeight: 800,
                whiteSpace: 'nowrap'
              }}>
                {div.divisionCode}
              </span>
            </div>
            <span style={{ fontWeight: 700, color: 'var(--theme-accent, #0284c7)', fontSize: 12.5, whiteSpace: 'nowrap' }}>
              <ApartmentOutlined style={{ marginRight: 4 }} />
              {div.name}
            </span>
          </div>
        );
      },
    },
    {
      title: 'Customer',
      key: 'customer',
      width: 260,
      sorter: true,
      sortOrder: antdSortOrderFor('customer'),
      render: (_, record) => {
        const c = record.customer;
        const resolvedCust = resolveSalesOrderCustomer(record, customers);
        const custCode = resolvedCust.code;
        const compName = resolvedCust.name;
        const phone = (c as any)?.phone || (record as any).phone;
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, whiteSpace: 'nowrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap', whiteSpace: 'nowrap' }}>
              {custCode && (
                <span style={{
                  background: 'var(--inv-filter-card-bg, #f1f5f9)',
                  color: 'var(--inv-text-secondary, #1e293b)',
                  border: '1px solid var(--inv-filter-card-border, #cbd5e1)',
                  borderRadius: 3,
                  padding: '1px 6px',
                  fontSize: 11,
                  fontFamily: 'monospace',
                  fontWeight: 800,
                  whiteSpace: 'nowrap'
                }}>
                  <BarcodeOutlined style={{ marginRight: 4, color: 'var(--inv-text-muted, #64748b)' }} />
                  {custCode}
                </span>
              )}
              {phone && (
                <span style={{ fontSize: 11, color: 'var(--inv-text-muted, #64748b)', whiteSpace: 'nowrap' }}>
                  {phone}
                </span>
              )}
            </div>
            <div
              style={{
                fontWeight: 700,
                fontSize: 13,
                color: 'var(--inv-text-primary, #0f172a)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}
              title={compName}
            >
              <UserOutlined style={{ color: 'var(--theme-accent, #0284c7)', fontSize: 12.5, flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{compName}</span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Items & Qty',
      key: 'itemsQty',
      width: 175,
      sorter: true,
      sortOrder: antdSortOrderFor('totalQty'),
      render: (_, record) => {
        const items = record.items || [];
        const itemCount = items.length;
        const totalQty = items.reduce((sum: number, it: any) => sum + Number(it.quantity || it.orderedQuantity || 0), 0);
        const deliveredQty = items.reduce((sum: number, it: any) => sum + Number(it.deliveredQuantity || 0), 0);
        const remainingQty = Math.max(0, totalQty - deliveredQty);
        const uomLabel = resolveOrderUomLabel(record, divisions);

        const tooltipContent = items.length > 0 ? (
          <div style={{ maxHeight: 340, overflowY: 'auto', padding: '2px', width: 380, maxWidth: '100%', boxSizing: 'border-box' }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              paddingBottom: 8,
              marginBottom: 8,
              borderBottom: '1px solid var(--inv-card-border, #e2e8f0)',
              fontWeight: 700,
              fontSize: 12,
              color: 'var(--inv-text-primary, #0f172a)',
            }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <AppstoreOutlined style={{ color: '#2563eb', fontSize: 13 }} />
                <span>Order Items Breakdown</span>
              </span>
              <span style={{
                background: 'var(--inv-badge-customer-bg, #eff6ff)',
                color: 'var(--inv-badge-customer-text, #1d4ed8)',
                padding: '1px 8px',
                borderRadius: 12,
                fontSize: 10.5,
                fontWeight: 700,
                border: '1px solid var(--inv-badge-customer-border, #bfdbfe)'
              }}>
                {items.length} {items.length === 1 ? 'Item' : 'Items'}
              </span>
            </div>
            {items.map((it: any, idx: number) => {
              const name = it.item?.name || it.description || `Item #${idx + 1}`;
              const code = it.item?.code || it.itemCode;
              const q = Number(it.quantity || it.orderedQuantity || 0);
              const del = Number(it.deliveredQuantity || 0);
              const bal = Math.max(0, q - del);
              const u = it.uom?.code || it.uomCode || uomLabel;
              return (
                <div
                  key={idx}
                  style={{
                    padding: '8px 10px',
                    marginBottom: 6,
                    background: 'var(--inv-table-row-even, #f8fafc)',
                    border: '1px solid var(--inv-table-border, #e2e8f0)',
                    borderRadius: 6,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    boxSizing: 'border-box',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1, overflow: 'hidden' }}>
                      <span style={{ color: '#2563eb', fontWeight: 800, fontSize: 11, flexShrink: 0 }}>#{idx + 1}</span>
                      <span style={{
                        fontWeight: 600,
                        color: 'var(--inv-text-primary, #1e293b)',
                        fontSize: 12,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap'
                      }} title={name}>
                        {name}
                      </span>
                    </div>
                    {code && (
                      <span style={{
                        fontSize: 10,
                        background: 'var(--inv-badge-type-bg, #f3e8ff)',
                        color: 'var(--inv-badge-type-text, #7c3aed)',
                        border: '1px solid var(--inv-badge-type-border, #ddd6fe)',
                        borderRadius: 4,
                        padding: '0 5px',
                        fontWeight: 700,
                        whiteSpace: 'nowrap',
                        flexShrink: 0,
                      }}>
                        {code}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 2, gap: 6 }}>
                    <span style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: 'var(--inv-badge-customer-text, #1e40af)',
                      background: 'var(--inv-badge-customer-bg, #eff6ff)',
                      border: '1px solid var(--inv-badge-customer-border, #bfdbfe)',
                      padding: '1px 7px',
                      borderRadius: 4,
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}>
                      Qty: {formatNumber(q, 0)} {u}
                    </span>
                    {del > 0 ? (
                      <div style={{ display: 'flex', gap: 5, fontSize: 10.5, whiteSpace: 'nowrap' }}>
                        <span style={{ color: '#16a34a', fontWeight: 700 }}>
                          Del: {formatNumber(del, 0)}
                        </span>
                        <span style={{ color: 'var(--inv-text-muted, #94a3b8)' }}>·</span>
                        <span style={{ color: bal > 0 ? '#ea580c' : '#16a34a', fontWeight: 700 }}>
                          Bal: {formatNumber(bal, 0)}
                        </span>
                      </div>
                    ) : (
                      <span style={{ fontSize: 10.5, color: 'var(--inv-text-muted, #64748b)', fontStyle: 'italic', whiteSpace: 'nowrap' }}>Pending Dispatch</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null;

        return (
          <Tooltip
            title={tooltipContent}
            placement="top"
            overlayStyle={{ maxWidth: 420 }}
            overlayInnerStyle={{
              backgroundColor: 'var(--inv-card-bg, #ffffff)',
              color: 'var(--inv-text-primary, #0f172a)',
              border: '1px solid var(--inv-card-border, #cbd5e1)',
              borderRadius: 10,
              padding: '10px 12px',
              boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.15), 0 8px 10px -6px rgba(0, 0, 0, 0.08)',
              maxWidth: 420,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, cursor: items.length > 0 ? 'pointer' : 'default', whiteSpace: 'nowrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{
                  background: 'var(--inv-badge-customer-bg, #eff6ff)',
                  color: 'var(--inv-badge-customer-text, #1d4ed8)',
                  border: '1px solid var(--inv-badge-customer-border, #bfdbfe)',
                  borderRadius: 4,
                  padding: '1px 7px',
                  fontSize: 10.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  whiteSpace: 'nowrap'
                }}>
                  <AppstoreOutlined />
                  {itemCount} {itemCount === 1 ? 'Item' : 'Items'}
                </span>
              </div>
              <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--inv-text-primary, #0f172a)', whiteSpace: 'nowrap' }}>
                {formatNumber(totalQty, 2)} <span style={{ fontSize: 11, color: 'var(--inv-text-muted, #64748b)', fontWeight: 600 }}>{uomLabel}</span>
              </div>
              {deliveredQty > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 1, marginTop: 1 }}>
                  <span style={{
                    background: 'var(--inv-badge-paid-bg, #ecfdf5)',
                    color: 'var(--inv-badge-paid-text, #059669)',
                    border: '1px solid var(--inv-badge-paid-border, #a7f3d0)',
                    borderRadius: 3,
                    padding: '0.5px 5px',
                    fontSize: 9.5,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    display: 'inline-block',
                    width: 'fit-content',
                  }}>
                    Delivered: {formatNumber(deliveredQty, 2)}
                  </span>
                  {remainingQty > 0 && (
                    <span style={{
                      background: 'var(--inv-badge-due-bg, #fff7ed)',
                      color: 'var(--inv-badge-due-text, #c2410c)',
                      border: '1px solid var(--inv-badge-due-border, #fed7aa)',
                      borderRadius: 3,
                      padding: '0.5px 5px',
                      fontSize: 9.5,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      display: 'inline-block',
                      width: 'fit-content',
                    }}>
                      Remaining: {formatNumber(remainingQty, 2)} {uomLabel}
                    </span>
                  )}
                </div>
              )}
            </div>
          </Tooltip>
        );
      },
    },
    {
      title: 'Amounts',
      key: 'amounts',
      width: 215,
      sorter: true,
      sortOrder: antdSortOrderFor('totalAmount'),
      render: (_, record) => {
        const curr = record.currency || 'PKR';
        return (
          <div className="inv-amounts-cell" style={{ whiteSpace: 'nowrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, whiteSpace: 'nowrap' }}>
              <span style={{ fontSize: 11, color: 'var(--inv-text-muted, #64748b)', fontWeight: 600 }}>Subtotal:</span>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--inv-text-primary, #334155)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {curr} {formatNumber(record.subtotal || 0, 2)}
              </span>
            </div>
            {Number(record.discountAmount || 0) > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, whiteSpace: 'nowrap' }}>
                <span style={{ fontSize: 11, color: '#ea580c', fontWeight: 600 }}>Discount:</span>
                <span style={{ fontSize: 12, fontWeight: 600, color: '#ea580c', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                  -{formatNumber(record.discountAmount, 2)}
                </span>
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, whiteSpace: 'nowrap' }}>
              <span style={{ fontSize: 11, color: 'var(--inv-text-muted, #64748b)', fontWeight: 600 }}>Tax:</span>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--inv-text-primary, #334155)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {curr} {formatNumber(record.taxAmount || 0, 2)}
              </span>
            </div>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              marginTop: 3,
              paddingTop: 4,
              borderTop: '1px dashed var(--inv-table-border, #cbd5e1)',
              whiteSpace: 'nowrap'
            }}>
              <span style={{
                fontSize: 11,
                fontWeight: 800,
                background: 'var(--inv-badge-paid-bg, #dcfce7)',
                color: 'var(--inv-badge-paid-text, #15803d)',
                border: '1px solid var(--inv-badge-paid-border, #bbf7d0)',
                padding: '1px 6px',
                borderRadius: 3,
                whiteSpace: 'nowrap'
              }}>
                Total
              </span>
              <span style={{
                fontSize: 13.5,
                fontWeight: 800,
                color: '#10b981',
                fontVariantNumeric: 'tabular-nums',
                whiteSpace: 'nowrap'
              }}>
                {curr} {formatNumber(record.totalAmount || 0, 2)}
              </span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Status',
      key: 'status',
      width: 130,
      align: 'center',
      render: (_, record) => {
        const s = (record.status || '').toLowerCase();
        let cls = 'status-pending';
        if (s === 'delivered' || s === 'closed') cls = 'status-paid';
        else if (s === 'confirmed' || s === 'processing' || s === 'shipped') cls = 'status-partial';
        else if (s === 'cancelled') cls = 'status-cancelled';

        return (
          <span className={`inv-status-pill ${cls}`}>
            {record.status}
          </span>
        );
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 270,
      align: 'center',
      render: (_, record) => {
        const s = (record.status || '').toLowerCase();
        return (
          <div className="inv-actions-wrapper">
            <Tooltip title="View Details">
              <button className="inv-action-btn inv-btn-view" onClick={() => handleViewDetail(record)}>
                <EyeOutlined />
              </button>
            </Tooltip>
            {canPrint && (
              <Tooltip title="Print Order">
                <button className="inv-action-btn inv-btn-print" onClick={() => printSalesOrderDocument(record)}>
                  <PrinterOutlined />
                </button>
              </Tooltip>
            )}
            <Tooltip title="Share Sales Order / SOC via WhatsApp">
              <button
                className="inv-action-btn inv-btn-wa"
                onClick={() => {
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
                    : 'See Sales Order details.';
                  openWhatsAppWithTemplate(
                    '[SO-CONFIRM]',
                    {
                      company: DEFAULT_COMPANY_NAME,
                      customer: custMeta.displayWithCode,
                      doc_no: record.orderNumber || '',
                      customer_po: record.customerPo || '—',
                      date: record.orderDate || '—',
                      delivery_date: record.deliveryDate || '—',
                      division: ordDiv?.name || '—',
                      status: (record.status || 'Draft').toUpperCase(),
                      amount: `${record.currency || 'Rs'} ${formatDecimal(record.totalAmount || 0)}`,
                      items: itemLines,
                      link: typeof window !== 'undefined' ? window.location.origin : '',
                    },
                    (custObj as any)?.phone,
                  );
                }}
              >
                <WhatsAppOutlined />
              </button>
            </Tooltip>
            {canUpdate && (
              <Tooltip title={s !== 'draft' && isAdmin ? 'Admin Override Edit' : 'Edit Order'}>
                <button
                  className="inv-action-btn inv-btn-edit"
                  onClick={() => handleEdit(record)}
                  disabled={s !== 'draft' && !(isAdmin && s !== 'cancelled')}
                >
                  <EditOutlined />
                </button>
              </Tooltip>
            )}
            {s === 'draft' && canApprove && (
              <Tooltip title="Confirm Order">
                <button
                  className="inv-action-btn inv-btn-pay"
                  style={{ backgroundColor: '#2563eb', color: '#fff' }}
                  onClick={() => confirmWorkflowAction(record, 'confirm', 'Confirm Order', '#2563eb')}
                >
                  <CheckOutlined />
                </button>
              </Tooltip>
            )}
            {['confirmed', 'processing'].includes(s) && canUpdate && (
              <Tooltip title="Plan Production (MRP Requirement)">
                <button
                  className="inv-action-btn"
                  style={{ backgroundColor: '#8b5cf6', color: '#fff' }}
                  onClick={() => handleOpenPlanProduction(record)}
                >
                  <BuildOutlined />
                </button>
              </Tooltip>
            )}
            {canRevertDelivery && ['delivered', 'shipped', 'closed'].includes(s) && (
              <Tooltip title="Revert to Processing (Admin Undo)">
                <button
                  type="button"
                  className="inv-action-btn"
                  aria-label="Revert to Processing"
                  style={{ backgroundColor: '#d97706', color: '#fff' }}
                  onClick={() => confirmWorkflowAction(record, 'revert-delivery', 'Revert to Processing', '#d97706')}
                >
                  <RollbackOutlined />
                </button>
              </Tooltip>
            )}
            {canApprove && (s === 'delivered' || (isAdmin && ['confirmed', 'processing', 'shipped'].includes(s))) && (
              <Tooltip title={s === 'delivered' ? 'Close Order' : 'Short-Close Order (Administrator)'}>
                <button
                  type="button"
                  className="inv-action-btn"
                  aria-label="Close Order"
                  style={{ backgroundColor: token.colorSuccess, color: token.colorWhite }}
                  onClick={() => confirmWorkflowAction(record, 'close', 'Close Order', token.colorSuccess)}
                >
                  <CheckCircleOutlined />
                </button>
              </Tooltip>
            )}
            {canApprove && isAdmin && ['cancelled', 'closed'].includes(s) && (
              <Tooltip title="Reopen Order (Administrator)">
                <button
                  type="button"
                  className="inv-action-btn"
                  aria-label="Reopen Order"
                  style={{ backgroundColor: token.colorPrimary, color: token.colorWhite }}
                  onClick={() => confirmWorkflowAction(record, 'reopen', 'Reopen Order', token.colorPrimary)}
                >
                  <ReloadOutlined />
                </button>
              </Tooltip>
            )}
            {!['cancelled', 'closed'].includes(s) && canApprove && (isAdmin || !['delivered', 'shipped'].includes(s)) && (
              <Tooltip title="Cancel Order">
                <button
                  className="inv-action-btn inv-btn-cancel"
                  onClick={() => confirmWorkflowAction(record, 'cancel', 'Cancel Order', token.colorError)}
                >
                  <StopOutlined />
                </button>
              </Tooltip>
            )}
            {canDelete && (s === 'draft' || isAdmin) && (
              <Tooltip title={s === 'draft' ? 'Move to Recycle Bin' : 'Move to Recycle Bin (Administrator)'}>
                <button
                  type="button"
                  className="inv-action-btn inv-btn-cancel"
                  aria-label="Move to Recycle Bin"
                  onClick={() => confirmWorkflowAction(record, 'delete', 'Move to Recycle Bin', token.colorError)}
                >
                  <CloseCircleOutlined />
                </button>
              </Tooltip>
            )}
          </div>
        );
      },
    },
  ];

  const { visibleColumns, selectorProps } = useColumnVisibility('pwi_cols_sales_orders', columns);

  // Pagination calculation
  const totalEntries = total > 0 ? total : displayedOrders.length;
  const startEntry = totalEntries === 0 ? 0 : (page - 1) * pageSize + 1;
  const endEntry = Math.min(page * pageSize, totalEntries);
  const totalPages = Math.ceil(totalEntries / pageSize) || 1;

  const renderKpiQuantityValue = (
    totalVal: number,
    bucketKey: 'demand' | 'delivered' | 'remaining',
  ) => {
    if (!kpiMetrics.isMixedUom) {
      return (
        <>
          {formatNumber(totalVal, 2)}{' '}
          <span style={{ fontSize: 13, opacity: 0.85 }}>{kpiMetrics.primaryUom}</span>
        </>
      );
    }
    const visibleBuckets = kpiMetrics.uomBuckets.slice(0, 2);
    const extraCount = kpiMetrics.uomBuckets.length - visibleBuckets.length;
    const fullBreakdownText = kpiMetrics.uomBuckets
      .map((b) => `${formatNumber(b[bucketKey], 2)} ${b.uom}`)
      .join(' · ');

    const content = (
      <span
        style={{
          fontSize: 16,
          lineHeight: 1.25,
          display: 'inline-flex',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          gap: '2px 6px',
        }}
      >
        {visibleBuckets.map((b, idx) => (
          <React.Fragment key={b.uom}>
            {idx > 0 && <span style={{ opacity: 0.65 }}>·</span>}
            <span>
              {formatNumber(b[bucketKey], 2)}{' '}
              <span style={{ fontSize: 12, opacity: 0.85 }}>{b.uom}</span>
            </span>
          </React.Fragment>
        ))}
        {extraCount > 0 && (
          <span style={{ fontSize: 11.5, opacity: 0.85 }}>+{extraCount} more</span>
        )}
      </span>
    );

    return extraCount > 0 ? (
      <Tooltip title={fullBreakdownText}>{content}</Tooltip>
    ) : (
      content
    );
  };

  return (
    <div className="inv-page-container">
      {/* Main Card */}
      <div className="inv-main-card">
        {/* Card Header Title */}
        <div className="inv-card-header">
          <ShoppingCartOutlined className="inv-card-header-icon" />
          <h2 className="inv-card-header-title">Sales Orders</h2>
        </div>

        {/* Authoritative Action KPI Metric Cards for Sales Orders */}
        <div className="pipeline-grid-5" style={{ marginBottom: 18 }}>
          <div
            className="action-kpi-card"
            style={{ background: 'linear-gradient(135deg, #4f46e5 0%, #3730a3 100%)', cursor: 'pointer' }}
            onClick={() => setActiveChevron('ALL')}
          >
            <div className="action-kpi-body">
              <div className="action-kpi-val">{formatNumber(kpiMetrics.totalOrdersCount, 0)}</div>
              <div className="action-kpi-label">Total Sales Orders / SOCs</div>
              <div className="action-kpi-watermark"><ShoppingCartOutlined /></div>
            </div>
            <div className="action-kpi-footer">
              <span>All Booked Orders</span>
              <RightCircleOutlined style={{ fontSize: 13 }} />
            </div>
          </div>

          <div
            className="action-kpi-card"
            style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' }}
          >
            <div className="action-kpi-body">
              <div className="action-kpi-val">
                {renderKpiQuantityValue(kpiMetrics.totalDemandQty, 'demand')}
              </div>
              <div className="action-kpi-label">Total Demand Quantity</div>
              <div className="action-kpi-watermark"><AppstoreOutlined /></div>
            </div>
            <div className="action-kpi-footer">
              <span>Customer Order Demand</span>
            </div>
          </div>

          <div
            className="action-kpi-card"
            style={{ background: 'linear-gradient(135deg, #059669 0%, #047857 100%)' }}
          >
            <div className="action-kpi-body">
              <div className="action-kpi-val">
                {renderKpiQuantityValue(kpiMetrics.totalDeliveredQty, 'delivered')}
              </div>
              <div className="action-kpi-label">Dispatched Quantity</div>
              <div className="action-kpi-watermark"><SendOutlined /></div>
            </div>
            <div className="action-kpi-footer">
              <span>{kpiMetrics.dispatchPercentage}% Dispatched</span>
            </div>
          </div>

          <div
            className="action-kpi-card"
            style={{ background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)' }}
          >
            <div className="action-kpi-body">
              <div className="action-kpi-val">
                {renderKpiQuantityValue(kpiMetrics.remainingBalanceQty, 'remaining')}
              </div>
              <div className="action-kpi-label">Remaining Balance Qty</div>
              <div className="action-kpi-watermark"><ClockCircleOutlined /></div>
            </div>
            <div className="action-kpi-footer">
              <span>{kpiMetrics.balancePercentage}% Balance to Deliver</span>
            </div>
          </div>

          <div
            className="action-kpi-card"
            style={{ background: 'linear-gradient(135deg, #7c3aed 0%, #5b21b6 100%)' }}
          >
            <div className="action-kpi-body">
              <div className="action-kpi-val" style={{ fontSize: 20 }}>
                <span style={{ fontSize: 14, opacity: 0.85, marginRight: 4 }}>PKR</span>
                {formatNumber(kpiMetrics.totalGrossAmount, 0)}
              </div>
              <div className="action-kpi-label">Gross Order Value</div>
              <div className="action-kpi-watermark"><DollarOutlined /></div>
            </div>
            <div className="action-kpi-footer">
              <span>Total Commercial Bookings</span>
            </div>
          </div>
        </div>

        {/* Process Chevron Ribbon (True Interlocking Arrow Pipeline) */}
        <div className="inv-chevron-ribbon">
          <div
            className={`inv-chevron-item chev-all ${activeChevron === 'ALL' ? 'active' : ''}`}
            onClick={() => setActiveChevron('ALL')}
          >
            ALL ({chevronCounts.all})
          </div>
          <div
            className={`inv-chevron-item chev-pending ${activeChevron === 'DRAFT' ? 'active' : ''}`}
            onClick={() => setActiveChevron('DRAFT')}
          >
            DRAFT ({chevronCounts.draft})
          </div>
          <div
            className={`inv-chevron-item chev-partial ${activeChevron === 'PROCESSING' ? 'active' : ''}`}
            onClick={() => setActiveChevron('PROCESSING')}
          >
            PROCESSING ({chevronCounts.processing})
          </div>
          <div
            className={`inv-chevron-item chev-paid ${activeChevron === 'DELIVERED' ? 'active' : ''}`}
            onClick={() => setActiveChevron('DELIVERED')}
          >
            DELIVERED ({chevronCounts.delivered})
          </div>
          <div
            className={`inv-chevron-item chev-cancelled ${activeChevron === 'CANCELLED' ? 'active' : ''}`}
            onClick={() => setActiveChevron('CANCELLED')}
          >
            CANCELLED ({chevronCounts.cancelled})
          </div>
        </div>

        {/* Distinctive Mint Green Accent Line */}
        <div className="inv-mint-accent-line" />

        {/* Controls Row: Search Bar & Unified Filters Button & Show Entries */}
        <div className="inv-controls-row" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
          <div className="inv-search-control" style={{ flex: '1 1 240px', maxWidth: 360 }}>
            <Input
              className="inv-search-input"
              placeholder="Search orders, customer..."
              prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onPressEnter={() => fetchData(1, pageSize)}
              allowClear
            />
          </div>

          {/* Single Unified "Filters" Button */}
          <Button
            icon={<FilterOutlined />}
            onClick={() => setFiltersCollapsed((prev) => !prev)}
            type={!filtersCollapsed ? 'primary' : 'default'}
            style={{ fontWeight: 600 }}
          >
            Filters
            {activeFilterCount > 0 && (
              <Badge
                count={activeFilterCount}
                style={{
                  marginLeft: 6,
                  backgroundColor: !filtersCollapsed ? '#ffffff' : 'var(--theme-primary, #3b82f6)',
                  color: !filtersCollapsed ? 'var(--theme-primary, #3b82f6)' : '#ffffff',
                }}
              />
            )}
          </Button>
          <Tooltip title="Toggle global sort direction across all pages (ASC / DESC)">
            <Button
              icon={sortOrder === 'ASC' ? <UpOutlined /> : <DownOutlined />}
              onClick={() => {
                const nextOrder = sortOrder === 'ASC' ? 'DESC' : 'ASC';
                setSortOrder(nextOrder);
                setPage(1);
              }}
              style={{ fontWeight: 600 }}
            >
              {sortOrder === 'ASC' ? 'Order: First ➔ New (ASC)' : 'Order: New ➔ First (DESC)'}
            </Button>
          </Tooltip>

          <div style={{ flex: 1 }} />

          <TableColumnSelector {...selectorProps} />

          <div className="inv-entries-control">
            <span>Show</span>
            <Select
              className="inv-entries-select"
              value={pageSize}
              onChange={(val) => { setPageSize(val); setPage(1); }}
            >
              <Select.Option value={10}>10</Select.Option>
              <Select.Option value={25}>25</Select.Option>
              <Select.Option value={50}>50</Select.Option>
              <Select.Option value={100}>100</Select.Option>
            </Select>
            <span>entries</span>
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
            {/* Header: Title + Active Count + Close */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 6, borderBottom: '1px dashed var(--theme-border, #e2e8f0)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <FilterOutlined style={{ color: 'var(--theme-primary, #3b82f6)', fontSize: 14 }} />
                <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--theme-text, #1e293b)' }}>
                  Filter Sales Orders
                </span>
                {activeFilterCount > 0 && (
                  <Tag color="blue" style={{ margin: 0, borderRadius: 10, fontSize: 11, fontWeight: 600 }}>
                    {activeFilterCount} Active
                  </Tag>
                )}
              </div>
              <Button
                type="text"
                size="small"
                icon={<CloseOutlined />}
                onClick={() => setFiltersCollapsed(true)}
                style={{ color: 'var(--theme-text-muted, #64748b)', fontSize: 12 }}
                title="Close Filters"
              >
                Close
              </Button>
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
                  allowClear
                  className="inv-filter-box-select"
                  value={filterDivision}
                  onChange={(val) => setFilterDivision(val)}
                >
                  {divisions.map(d => (
                    <Select.Option key={d.id} value={d.id}>{d.name} ({d.divisionCode})</Select.Option>
                  ))}
                </Select>
              </div>

              {/* Box 2: CURRENCY */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <DollarOutlined /> CURRENCY
                </div>
                <Select
                  placeholder="All currencies"
                  allowClear
                  className="inv-filter-box-select"
                  value={filterCurrency}
                  onChange={(val) => setFilterCurrency(val)}
                >
                  {availableCurrencies.map(c => (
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
                  placeholder={filterDivision ? "Customers of selected division" : "All customers"}
                  allowClear
                  showSearch
                  optionFilterProp="children"
                  className="inv-filter-box-select"
                  value={filterCustomer}
                  onChange={(val) => setFilterCustomer(val)}
                >
                  {customers
                    .filter(c => !filterDivision || c.divisionId === filterDivision)
                    .map(c => (
                      <Select.Option key={c.id} value={c.id}>
                        {c.companyName || c.name}{c.customerCode ? ` (${c.customerCode})` : ''}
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
                  value={filterStatus}
                  onChange={(val) => setFilterStatus(val)}
                >
                  {STATUS_OPTIONS.map(s => (
                    <Select.Option key={s} value={s}>{s}</Select.Option>
                  ))}
                </Select>
              </div>

              {/* Box 5: DATE FROM */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <CalendarOutlined /> DATE FROM
                </div>
                <Input
                  type="date"
                  className="inv-filter-date"
                  value={filterDateFrom || ''}
                  onChange={(e) => setFilterDateFrom(e.target.value || undefined)}
                />
              </div>

              {/* Box 6: DATE TO */}
              <div className="inv-filter-box-item">
                <div className="inv-filter-box-label">
                  <CalendarOutlined /> DATE TO
                </div>
                <Input
                  type="date"
                  className="inv-filter-date"
                  value={filterDateTo || ''}
                  onChange={(e) => setFilterDateTo(e.target.value || undefined)}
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
                    fetchData(1, pageSize);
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

        {/* Custom ERP Table */}
        <Table
          columns={visibleColumns}
          dataSource={displayedOrders}
          rowKey="id"
          loading={loading}
          pagination={false}
          onChange={handleTableChange}
          className="inv-custom-table"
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

      {/* Create / Edit Order Modal — Styled in the Daily Production Entry Wizard Pattern */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', paddingRight: 12, gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 10,
                  background: 'linear-gradient(135deg, #ea580c 0%, #f97316 100%)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  boxShadow: '0 4px 14px rgba(234, 88, 12, 0.45)',
                  color: '#ffffff',
                  fontSize: 20,
                  flexShrink: 0,
                }}
              >
                <ShoppingCartOutlined />
              </div>
              <div>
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
                  <span>COMMERCIAL ORDER BOOKING TERMINAL • ENTERPRISE SOC INTERFACE</span>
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
                    🖱️ Drag to Move
                  </span>
                </div>
                <div style={{ fontSize: 19, fontWeight: 900, color: token.colorText, marginTop: 1 }}>
                  {editingItem ? `Edit Sales Order / SOC: ${editingItem.orderNumber}` : 'Sales Order / SOC Booking Wizard'}
                </div>
              </div>
            </div>

            {/* Progression Step Pills */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <div
                style={{
                  padding: '5px 13px',
                  borderRadius: 20,
                  backgroundColor: '#ea580c',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: 11.5,
                }}
              >
                1 Order & Customer
              </div>
              <span style={{ color: token.colorTextTertiary, fontSize: 11 }}>➔</span>
              <div
                style={{
                  padding: '5px 13px',
                  borderRadius: 20,
                  backgroundColor: lineItems.some((l) => l.itemId) ? '#0284c7' : token.colorFillAlter,
                  color: lineItems.some((l) => l.itemId) ? '#ffffff' : token.colorTextSecondary,
                  fontWeight: 800,
                  fontSize: 11.5,
                }}
              >
                2 Line Items ({lineItems.filter((l) => l.itemId).length})
              </div>
              <span style={{ color: token.colorTextTertiary, fontSize: 11 }}>➔</span>
              <div
                style={{
                  padding: '5px 13px',
                  borderRadius: 20,
                  backgroundColor: confirmOrderVisible ? '#10b981' : token.colorFillAlter,
                  color: confirmOrderVisible ? '#ffffff' : token.colorTextTertiary,
                  fontWeight: 800,
                  fontSize: 11.5,
                }}
              >
                3 Confirm & Save
              </div>
            </div>
          </div>
        }
        open={modalVisible}
        onOk={handleSubmitForm}
        onCancel={() => {
          setModalVisible(false);
          setEditingItem(null);
          setLineItems([]);
        }}
        width={1220}
        footer={
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
              padding: '6px 4px',
            }}
          >
            {/* Left Live Summary Badges */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  padding: '5px 12px',
                  borderRadius: 8,
                  backgroundColor: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  fontSize: 12,
                  fontWeight: 700,
                  color: token.colorTextSecondary,
                }}
              >
                Items: <strong style={{ color: token.colorText }}>{lineItems.filter((l) => l.itemId).length}</strong>
              </span>
              <span
                style={{
                  padding: '5px 12px',
                  borderRadius: 8,
                  backgroundColor: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  fontSize: 12,
                  fontWeight: 700,
                  color: token.colorTextSecondary,
                }}
              >
                Packages:{' '}
                <strong style={{ color: '#059669' }}>
                  {formatDecimal(
                    lineItems.reduce((s, l) => s + Number(l.packageQuantity || 0), 0),
                    2,
                  )}{' '}
                  {lineItems.find((l) => l.packagingUnit)?.packagingUnit || 'Pkg'}
                </strong>
              </span>
              <span
                style={{
                  padding: '5px 12px',
                  borderRadius: 8,
                  backgroundColor: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  fontSize: 12,
                  fontWeight: 700,
                  color: token.colorTextSecondary,
                }}
              >
                Total Qty:{' '}
                <strong style={{ color: '#0284c7' }}>
                  {formatDecimal(
                    lineItems.reduce((s, l) => s + Number(l.quantity || 0), 0),
                    2,
                  )}{' '}
                  {lineItems.find((l) => l.uomCode)?.uomCode || 'Units'}
                </strong>
              </span>
            </div>

            {/* Right Cancel + Large Prominent SAVE Button */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <Button
                onClick={() => {
                  setModalVisible(false);
                  setEditingItem(null);
                  setLineItems([]);
                }}
                style={{
                  height: 48,
                  padding: '0 22px',
                  borderRadius: 10,
                  fontWeight: 700,
                  fontSize: 14,
                }}
              >
                Cancel
              </Button>
              <Button
                type="primary"
                icon={<SaveOutlined style={{ fontSize: 17 }} />}
                onClick={handleSubmitForm}
                style={{
                  height: 50,
                  minWidth: 260,
                  padding: '0 28px',
                  background: 'linear-gradient(135deg, #ea580c 0%, #f97316 100%)',
                  borderColor: '#ea580c',
                  borderRadius: 12,
                  fontSize: 16,
                  fontWeight: 900,
                  letterSpacing: '0.4px',
                  boxShadow: '0 6px 18px rgba(234, 88, 12, 0.35)',
                }}
              >
                {editingItem ? 'SAVE & UPDATE ORDER ➔' : 'SAVE SALES ORDER / SOC ➔'}
              </Button>
            </div>
          </div>
        }
      >
        <AdminOverrideBanner
          show={Boolean(editingItem) && String(editingItem?.status || 'Draft').toUpperCase() !== 'DRAFT'}
          status={editingItem?.status}
          restriction="Items can be replaced, added or re-priced. An item that has already been dispatched cannot be removed, and its quantity cannot go below the dispatched quantity. Linked production orders stay attached to the line of the same item."
        />
        <Form form={form} layout="vertical">
          {/* Outer Bordered Container matching Daily Production Entry Wizard */}
          <div
            style={{
              backgroundColor: token.colorFillAlter,
              border: `1.5px solid ${token.colorBorder}`,
              borderRadius: 16,
              padding: '18px 20px',
              marginBottom: 18,
            }}
          >
            <div style={{ marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: token.colorText }}>
                Step 1: Division Scope, Customer Account & Delivery Schedule
              </h3>
              <div style={{ color: token.colorTextSecondary, fontSize: 12.5, marginTop: 2 }}>
                Select target manufacturing division, verified customer account, and scheduled delivery date before adding finished goods line items.
              </div>
            </div>

            {/* 3 High-Contrast Selection Cards */}
            <Row gutter={[16, 16]}>
              {/* CARD 1: MANUFACTURING & SOC SCOPE */}
              <Col xs={24} md={8}>
                <div
                  style={{
                    backgroundColor: token.colorBgContainer,
                    border: `1.5px solid ${token.colorBorderSecondary}`,
                    borderRadius: 14,
                    padding: '16px 18px',
                    boxShadow: '0 2px 10px rgba(0, 0, 0, 0.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    minHeight: 285,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
                      <div
                        style={{
                          width: 42,
                          height: 42,
                          borderRadius: 10,
                          background: 'linear-gradient(135deg, rgba(59, 130, 246, 0.2) 0%, rgba(37, 99, 235, 0.1) 100%)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#3b82f6',
                          fontSize: 20,
                        }}
                      >
                        <AppstoreOutlined />
                      </div>
                      <div>
                        <div style={{ fontSize: 15.5, fontWeight: 800, color: token.colorText }}>Manufacturing Area</div>
                        <div style={{ fontSize: 11, color: token.colorTextSecondary }}>SOC Number & Division Selection</div>
                      </div>
                    </div>

                    <Form.Item
                      name="socNumber"
                      style={{ marginBottom: 10 }}
                      label={
                        <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>
                          SOC Number <span style={{ color: '#ef4444' }}>*</span>
                        </span>
                      }
                      rules={[{ required: true, message: 'Please enter SOC sequence number' }]}
                    >
                      <Input
                        addonBefore={<span style={{ fontWeight: 800, color: '#2563eb' }}>SOC-</span>}
                        placeholder="e.g. 2026-05827"
                        style={{ fontWeight: 700 }}
                        disabled={Boolean(editingItem)}
                      />
                    </Form.Item>

                    <Form.Item
                      name="divisionId"
                      style={{ marginBottom: 10 }}
                      label={
                        <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>
                          Select Manufacturing Division <span style={{ color: '#ef4444' }}>*</span>
                        </span>
                      }
                      rules={[{ required: true, message: 'Please select division' }]}
                    >
                      <Select
                        placeholder="Select division (Spoke, Control Cable...)"
                        options={divisions.map((d) => ({ value: d.id, label: `${d.name} (${d.divisionCode})` }))}
                        onChange={(val) => {
                          const prev = selectedDivision;
                          setSelectedDivision(val);
                          form.setFieldsValue({ sectionId: undefined, customerId: undefined });
                          if (prev && val !== prev && lineItems.length > 0) {
                            setLineItems([]);
                            message.info('Division changed: line items and customer reset to match selected division.');
                          }
                        }}
                        allowClear
                      />
                    </Form.Item>

                    <Form.Item
                      name="sectionId"
                      style={{ marginBottom: 0 }}
                      label={<span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>Operational Section (Optional)</span>}
                    >
                      <Select
                        placeholder="All Sections in Division"
                        allowClear
                        options={sections
                          .filter((s) => !selectedDivision || s.divisionId === selectedDivision)
                          .map((s) => ({ value: s.id, label: `${s.name} (${s.sectionCode || ''})` }))}
                      />
                    </Form.Item>
                  </div>

                  <div
                    style={{
                      marginTop: 12,
                      padding: '9px 12px',
                      borderRadius: 10,
                      backgroundColor: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <div style={{ fontSize: 10.5, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700 }}>
                      Verified Manufacturing Scope:
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#2563eb', marginTop: 2 }}>
                      {selectedDivision
                        ? (() => {
                          const divObj = divisions.find((d) => d.id === selectedDivision);
                          return divObj ? `${divObj.name} (${divObj.divisionCode})` : 'Selected Division';
                        })()
                        : 'Please Select Division First'}
                    </div>
                  </div>
                </div>
              </Col>

              {/* CARD 2: CUSTOMER ACCOUNT & CURRENCY */}
              <Col xs={24} md={8}>
                <div
                  style={{
                    backgroundColor: token.colorBgContainer,
                    border: `1.5px solid ${token.colorBorderSecondary}`,
                    borderRadius: 14,
                    padding: '16px 18px',
                    boxShadow: '0 2px 10px rgba(0, 0, 0, 0.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    minHeight: 285,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
                      <div
                        style={{
                          width: 42,
                          height: 42,
                          borderRadius: 10,
                          background: 'linear-gradient(135deg, rgba(234, 88, 12, 0.2) 0%, rgba(194, 65, 12, 0.1) 100%)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#ea580c',
                          fontSize: 20,
                        }}
                      >
                        <UserOutlined />
                      </div>
                      <div>
                        <div style={{ fontSize: 15.5, fontWeight: 800, color: token.colorText }}>Customer Account</div>
                        <div style={{ fontSize: 11, color: token.colorTextSecondary }}>Customer Code, Name & Currency</div>
                      </div>
                    </div>

                    <Form.Item
                      name="customerId"
                      style={{ marginBottom: 12 }}
                      label={
                        <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>
                          Select Customer <span style={{ color: '#ef4444' }}>*</span>
                        </span>
                      }
                      rules={[{ required: true, message: 'Please select customer' }]}
                    >
                      <Select
                        showSearch
                        optionFilterProp="label"
                        placeholder={selectedDivision ? 'Select customer for this division...' : '⚠️ Select Division first'}
                        disabled={!selectedDivision && !editingItem}
                        notFoundContent={selectedDivision ? 'No customers found for this division' : 'Select Division first'}
                        options={customers
                          .filter((c) => {
                            if (!selectedDivision) return false;
                            return c.divisionId === selectedDivision;
                          })
                          .map((c) => ({
                            value: c.id,
                            label: `${c.companyName || c.name}${c.customerCode ? ` (${c.customerCode})` : ''}`,
                          }))}
                      />
                    </Form.Item>

                    <Form.Item
                      name="currency"
                      style={{ marginBottom: 0 }}
                      label={<span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>Order Currency</span>}
                    >
                      <Select
                        options={[
                          { value: 'PKR', label: 'PKR — Pakistani Rupee' },
                          { value: 'USD', label: 'USD — US Dollar' },
                          { value: 'EUR', label: 'EUR — Euro' },
                          { value: 'GBP', label: 'GBP — British Pound' },
                        ]}
                      />
                    </Form.Item>
                  </div>

                  <div
                    style={{
                      marginTop: 12,
                      padding: '9px 12px',
                      borderRadius: 10,
                      backgroundColor: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <div style={{ fontSize: 10.5, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700 }}>
                      Selected Customer Account:
                    </div>
                    {selectedCustomerId ? (
                      (() => {
                        const custObj = customers.find((c) => c.id === selectedCustomerId);
                        return (
                          <div style={{ marginTop: 2 }}>
                            <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ea580c' }}>
                              <UserOutlined style={{ marginRight: 5 }} />
                              {custObj?.companyName || custObj?.name || 'Customer Selected'}
                            </div>
                            {custObj?.customerCode && (
                              <div style={{ fontSize: 11.5, fontWeight: 800, color: token.colorTextSecondary, fontFamily: 'monospace', marginTop: 2 }}>
                                <BarcodeOutlined style={{ marginRight: 4, color: '#ea580c' }} />
                                {custObj.customerCode}
                              </div>
                            )}
                            {customerCreditStatus && (
                              <div style={{ marginTop: 6, fontSize: 11, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                <Tag color={customerCreditStatus.creditHold ? 'red' : customerCreditStatus.exceedsCreditLimit ? 'orange' : 'blue'} style={{ margin: 0 }}>
                                  Limit: {customerCreditStatus.creditLimit > 0 ? `Rs ${formatDecimal(customerCreditStatus.creditLimit)}` : 'Unlimited'}
                                </Tag>
                                <Tag color={customerCreditStatus.currentBalance > 0 ? 'volcano' : 'green'} style={{ margin: 0 }}>
                                  Bal: Rs {formatDecimal(Math.abs(customerCreditStatus.currentBalance || 0))} {customerCreditStatus.currentBalance > 0 ? 'DR' : ''}
                                </Tag>
                                <Tag color="geekblue" style={{ margin: 0 }}>
                                  {customerCreditStatus.paymentTerms || 'Cash / Immediate'}
                                </Tag>
                                {customerCreditStatus.creditHold && <Tag color="error" style={{ margin: 0 }}>CREDIT HOLD</Tag>}
                              </div>
                            )}
                          </div>
                        );
                      })()
                    ) : (
                      <div style={{ fontSize: 13, fontWeight: 800, color: token.colorTextTertiary, marginTop: 2 }}>
                        No Customer Selected Yet
                      </div>
                    )}
                  </div>
                </div>
              </Col>

              {/* CARD 3: ORDER & DELIVERY SCHEDULE */}
              <Col xs={24} md={8}>
                <div
                  style={{
                    backgroundColor: token.colorBgContainer,
                    border: `1.5px solid ${token.colorBorderSecondary}`,
                    borderRadius: 14,
                    padding: '16px 18px',
                    boxShadow: '0 2px 10px rgba(0, 0, 0, 0.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    minHeight: 285,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
                      <div
                        style={{
                          width: 42,
                          height: 42,
                          borderRadius: 10,
                          background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.2) 0%, rgba(5, 150, 105, 0.1) 100%)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#10b981',
                          fontSize: 20,
                        }}
                      >
                        <CalendarOutlined />
                      </div>
                      <div>
                        <div style={{ fontSize: 15.5, fontWeight: 800, color: token.colorText }}>Order & Delivery Dates</div>
                        <div style={{ fontSize: 11, color: token.colorTextSecondary }}>Booking & Dispatch Schedule</div>
                      </div>
                    </div>

                    <Row gutter={10}>
                      <Col span={12}>
                        <Form.Item
                          name="orderDate"
                          style={{ marginBottom: 10 }}
                          label={
                            <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>
                              Order Date <span style={{ color: '#ef4444' }}>*</span>
                            </span>
                          }
                          rules={[{ required: true }]}
                        >
                          <Input type="date" style={{ fontWeight: 700 }} />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item
                          name="deliveryDate"
                          style={{ marginBottom: 10 }}
                          label={<span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>Expected Delivery</span>}
                        >
                          <Input type="date" style={{ fontWeight: 700 }} />
                        </Form.Item>
                      </Col>
                    </Row>

                    {/* Rapid Touch Delivery Date Selectors matching Daily Production Entry */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginTop: 2 }}>
                      <Button
                        size="small"
                        onClick={() => form.setFieldsValue({ deliveryDate: dayjs().add(7, 'day').format('YYYY-MM-DD') })}
                        style={{
                          height: 32,
                          fontSize: 11.5,
                          fontWeight: 700,
                          backgroundColor: token.colorFillAlter,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          color: token.colorText,
                        }}
                      >
                        +7 Days
                      </Button>
                      <Button
                        size="small"
                        onClick={() => form.setFieldsValue({ deliveryDate: dayjs().add(15, 'day').format('YYYY-MM-DD') })}
                        style={{
                          height: 32,
                          fontSize: 11.5,
                          fontWeight: 700,
                          backgroundColor: token.colorFillAlter,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          color: token.colorText,
                        }}
                      >
                        +15 Days
                      </Button>
                      <Button
                        size="small"
                        onClick={() => form.setFieldsValue({ deliveryDate: dayjs().add(30, 'day').format('YYYY-MM-DD') })}
                        style={{
                          height: 32,
                          fontSize: 11.5,
                          fontWeight: 700,
                          backgroundColor: token.colorFillAlter,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          color: token.colorText,
                        }}
                      >
                        +30 Days
                      </Button>
                    </div>

                    <Row gutter={10} style={{ marginTop: 10 }}>
                      <Col span={13}>
                        <Form.Item
                          name="customerPo"
                          style={{ marginBottom: 0 }}
                          label={
                            <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>
                              Customer PO #
                            </span>
                          }
                        >
                          <Input
                            placeholder="e.g. PO-2026-0412"
                            maxLength={100}
                            allowClear
                            style={{ fontWeight: 700 }}
                          />
                        </Form.Item>
                      </Col>
                      <Col span={11}>
                        <Form.Item
                          name="customerPoDate"
                          style={{ marginBottom: 0 }}
                          label={
                            <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary }}>
                              PO Date <span style={{ fontWeight: 500, opacity: 0.7 }}>(Opt.)</span>
                            </span>
                          }
                        >
                          <Input type="date" style={{ fontWeight: 600 }} />
                        </Form.Item>
                      </Col>
                    </Row>
                  </div>

                  <div
                    style={{
                      marginTop: 12,
                      padding: '9px 12px',
                      borderRadius: 10,
                      backgroundColor: token.colorFillAlter,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <div style={{ fontSize: 10.5, color: token.colorTextSecondary, textTransform: 'uppercase', fontWeight: 700 }}>
                      Scheduled Delivery Date:
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#10b981', marginTop: 2 }}>
                      {watchedDeliveryDate ? dayjs(watchedDeliveryDate).format('dddd, DD-MMMM-YYYY') : 'Standard Lead-Time Schedule'}
                    </div>
                  </div>
                </div>
              </Col>
            </Row>
          </div>

          {/* Non-blocking Credit Limit Informational Notice (SOC booking is never blocked by credit limit) */}
          {(() => {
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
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
          })()}

          {/* Step 2: Order Line Items inside a Bordered Card */}
          <div
            style={{
              backgroundColor: token.colorBgContainer,
              border: `1.5px solid ${token.colorBorder}`,
              borderRadius: 16,
              padding: '16px 18px',
              marginBottom: 16,
              boxShadow: '0 2px 10px rgba(0, 0, 0, 0.04)',
            }}
          >
            <ERPLineItems
              companyId={companyId}
              value={lineItems}
              onChange={(nextLines) => {
                setLineItems(nextLines);
                const s = summarizeLinesTaxVerification(nextLines, 18);
                const disc = Number(form.getFieldValue('discountAmount') || 0);
                const frt = Number(form.getFieldValue('freightAmount') || 0);
                form.setFieldsValue({
                  subtotal: s.subtotal,
                  taxAmount: s.taxAmount,
                  totalAmount: Math.max(0, Math.round((s.grandTotal - disc + frt) * 100) / 100),
                });
              }}
              showWarehouse={false}
              label="Step 2: Order Line Items (Finished Goods)"
              currency={form.getFieldValue('currency') || 'PKR'}
              divisionId={selectedDivision}
              defaultItemType="FINISHED_GOOD"
              context="sales"
              customerId={selectedCustomerId}
              orderId={editingItem?.id}
            />
          </div>

          {/* Step 3: Addresses, Commercial Adjustments & Special Instructions inside a Bordered Card */}
          <div
            style={{
              backgroundColor: token.colorBgContainer,
              border: `1.5px solid ${token.colorBorderSecondary}`,
              borderRadius: 14,
              padding: '14px 18px',
            }}
          >
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item name="shipToAddress" label={<span style={{ fontWeight: 700 }}>Ship-To Delivery Address</span>} style={{ marginBottom: 10 }}>
                  <Input.TextArea rows={2} placeholder="Factory / Site destination address" />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item name="billToAddress" label={<span style={{ fontWeight: 700 }}>Bill-To Billing Address</span>} style={{ marginBottom: 10 }}>
                  <Input.TextArea rows={2} placeholder="Head office / billing address" />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={16}>
              <Col xs={12} md={6}>
                <Form.Item name="discountAmount" label={<span style={{ fontWeight: 700 }}>Discount</span>} style={{ marginBottom: 10 }}>
                  <InputNumber style={{ width: '100%' }} min={0} precision={2} />
                </Form.Item>
              </Col>
              <Col xs={12} md={6}>
                <Form.Item name="taxAmount" label={<span style={{ fontWeight: 700 }}>Tax</span>} style={{ marginBottom: 10 }}>
                  <InputNumber style={{ width: '100%' }} min={0} precision={2} />
                </Form.Item>
              </Col>
              <Col xs={12} md={6}>
                <Form.Item name="freightAmount" label={<span style={{ fontWeight: 700 }}>Freight / Transport</span>} style={{ marginBottom: 10 }}>
                  <InputNumber style={{ width: '100%' }} min={0} precision={2} />
                </Form.Item>
              </Col>
              <Col xs={12} md={6}>
                <Form.Item name="totalAmount" label={<span style={{ fontWeight: 700 }}>Total (Auto)</span>} style={{ marginBottom: 10 }}>
                  <InputNumber style={{ width: '100%' }} min={0} precision={2} disabled />
                </Form.Item>
              </Col>
            </Row>
            <Form.Item name="notes" label={<span style={{ fontWeight: 700 }}>Terms & Special Instructions</span>} style={{ marginBottom: 0 }}>
              <Input.TextArea rows={2} placeholder="Add production notes, payment terms, or delivery specs..." />
            </Form.Item>
          </div>
        </Form>
      </DraggableResizableModal>

      {/* Detail Modal with Full ERP Document Traceability */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShoppingCartOutlined style={{ color: '#2563eb' }} />
            <span>Sales Order Confirmation (SOC Details): {detailItem?.orderNumber}</span>
          </div>
        }
        open={detailVisible}
        onCancel={() => setDetailVisible(false)}
        footer={[
          ['confirmed', 'processing'].includes((detailItem?.status || '').toLowerCase()) && canUpdate && (
            <Button
              key="planProd"
              icon={<BuildOutlined />}
              style={{ backgroundColor: '#8b5cf6', borderColor: '#8b5cf6', color: '#fff' }}
              onClick={() => detailItem && handleOpenPlanProduction(detailItem)}
            >
              Plan Production
            </Button>
          ),
          canRevertDelivery && ['delivered', 'shipped', 'closed'].includes((detailItem?.status || '').toLowerCase()) && (
            <Button
              key="revertDelivery"
              icon={<RollbackOutlined />}
              style={{ backgroundColor: '#d97706', borderColor: '#d97706', color: '#fff', fontWeight: 600 }}
              onClick={() =>
                detailItem &&
                confirmWorkflowAction(detailItem, 'revert-delivery', 'Revert to Processing', '#d97706')
              }
            >
              Revert to Processing
            </Button>
          ),
          canPrint && (
            <Button key="print" icon={<PrinterOutlined />} type="default" onClick={() => detailItem && printSalesOrderDocument(detailItem)}>
              Print SOC Document
            </Button>
          ),
          <Button key="close" onClick={() => setDetailVisible(false)}>
            Close
          </Button>,
        ]}
        width={1020}
      >
        {detailItem && (
          <>
            {/* Document Traceability Chain */}
            <div className="doc-traceability-banner">
              <div className="doc-traceability-title">
                <BranchesOutlined style={{ color: '#2563eb' }} />
                <span>Document Traceability Pipeline</span>
              </div>
              <Row gutter={[12, 10]}>
                <Col span={6}>
                  <div className="doc-traceability-step">
                    <div className="doc-step-label">1. ORIGINATING QUOTATION</div>
                    <div className="doc-step-val" style={{ color: detailItem.relatedQuotation ? '#38bdf8' : 'var(--inv-text-muted, #94a3b8)' }}>
                      {detailItem.relatedQuotation?.quotationNumber || 'Direct Order'}
                    </div>
                    {detailItem.relatedQuotation && (
                      <div className="doc-step-sub" style={{ color: '#10b981' }}>
                        Rs {formatDecimal(detailItem.relatedQuotation.totalAmount || 0)}
                      </div>
                    )}
                  </div>
                </Col>
                <Col span={6}>
                  <div className="doc-traceability-step active-step">
                    <div className="doc-step-label" style={{ color: '#38bdf8' }}>2. SALES ORDER CONFIRMATION (SOC)</div>
                    <div className="doc-step-val" style={{ color: '#60a5fa' }}>{detailItem.orderNumber}</div>
                    <div className="doc-step-sub" style={{ color: '#38bdf8' }}>
                      {detailItem.currency || 'PKR'} {formatSmartCurrency(detailItem.totalAmount || 0)}
                    </div>
                  </div>
                </Col>
                <Col span={6}>
                  <div className="doc-traceability-step">
                    <div className="doc-step-label">3. PRODUCTION ORDERS</div>
                    {detailItem.linkedProductionOrders && detailItem.linkedProductionOrders.length > 0 ? (
                      detailItem.linkedProductionOrders.map((po) => (
                        <div key={po.id} className="doc-step-val" style={{ color: '#a78bfa', fontSize: 12 }}>
                          {po.orderNumber} ({po.completedQuantity}/{po.plannedQuantity})
                        </div>
                      ))
                    ) : (
                      <div className="doc-step-sub" style={{ color: 'var(--inv-text-muted, #94a3b8)' }}>Pending Planning</div>
                    )}
                  </div>
                </Col>
                <Col span={6}>
                  <div className="doc-traceability-step">
                    <div className="doc-step-label">4. DELIVERIES / INVOICES</div>
                    {detailItem.linkedDeliveries && detailItem.linkedDeliveries.length > 0 ? (
                      detailItem.linkedDeliveries.map((dn) => (
                        <div key={dn.id} className="doc-step-val" style={{ color: '#34d399', fontSize: 12 }}>
                          {dn.deliveryNumber} [{dn.status}]
                        </div>
                      ))
                    ) : (
                      <div className="doc-step-sub" style={{ color: 'var(--inv-text-muted, #94a3b8)' }}>No Deliveries Yet</div>
                    )}
                    {detailItem.linkedInvoices && detailItem.linkedInvoices.length > 0 && (
                      detailItem.linkedInvoices.map((inv) => (
                        <div key={inv.id} className="doc-step-val" style={{ color: '#fb923c', fontSize: 12 }}>
                          {inv.invoiceNumber} [{inv.status}]
                        </div>
                      ))
                    )}
                  </div>
                </Col>
              </Row>
            </div>

            {/* Executive Balanced Header Grid: Even distribution across 4 distinct parameter cards */}
            <div className="soc-header-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, margin: '14px 0 16px' }}>
              {/* Card 1: Order & Client Identity */}
              <div style={{ background: 'var(--theme-surface-2, rgba(255,255,255,0.04))', border: '1px solid var(--theme-border, rgba(148,163,184,0.2))', borderRadius: 8, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>
                  Order & Client Identity
                </div>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: '#38bdf8' }}>{detailItem.orderNumber}</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text, #f8fafc)', marginTop: 2 }}>{getCustomerDisplayName(detailItem)}</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                  <span className={`inv-status-pill ${['delivered', 'closed'].includes(detailItem.status?.toLowerCase()) ? 'status-paid' : 'status-pending'}`}>
                    {detailItem.status}
                  </span>
                  <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                    {detailItem.relatedQuotation?.quotationNumber || 'Direct Order'}
                  </Tag>
                </div>
              </div>

              {/* Card 2: Operational Org & Dates */}
              <div style={{ background: 'var(--theme-surface-2, rgba(255,255,255,0.04))', border: '1px solid var(--theme-border, rgba(148,163,184,0.2))', borderRadius: 8, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>
                  Operational Parameters
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Division:</span>
                  <span style={{ fontWeight: 600, color: '#a855f7' }}>{detailItem.division?.divisionCode || detailItem.division?.name || divisions.find(d => d.id === detailItem.divisionId)?.divisionCode || 'General'}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Order Date:</span>
                  <span style={{ fontWeight: 600 }}>{detailItem.orderDate ? dayjs(detailItem.orderDate).format('MMM DD, YYYY') : '-'}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Delivery Date:</span>
                  <span style={{ fontWeight: 600, color: '#f59e0b' }}>{detailItem.deliveryDate ? dayjs(detailItem.deliveryDate).format('MMM DD, YYYY') : '-'}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Customer PO #:</span>
                  <span style={{ fontWeight: 700, color: detailItem.customerPo ? '#0284c7' : 'var(--theme-text-muted, #94a3b8)' }}>
                    {detailItem.customerPo || '—'}
                    {detailItem.customerPoDate ? ` (${dayjs(detailItem.customerPoDate).format('DD-MMM-YY')})` : ''}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Currency:</span>
                  <span style={{ fontWeight: 600 }}>{detailItem.currency || 'PKR'}</span>
                </div>
              </div>

              {/* Card 3: Fulfillment & Production Volumes */}
              <div style={{ background: 'var(--theme-surface-2, rgba(255,255,255,0.04))', border: '1px solid var(--theme-border, rgba(148,163,184,0.2))', borderRadius: 8, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>
                  Fulfillment Status
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Total Items:</span>
                  <span style={{ fontWeight: 700 }}>{detailItem.items?.length || 0} Line Items</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Ordered Volume:</span>
                  <span style={{ fontWeight: 700, color: '#38bdf8' }}>
                    {formatDecimal((detailItem.items || []).reduce((s: number, i: any) => s + Number(i.quantity || 0), 0))}{' '}
                    {resolveOrderUomLabel(detailItem, divisions)}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Delivered Volume:</span>
                  <span style={{ fontWeight: 700, color: '#10b981' }}>
                    {formatDecimal(
                      ['delivered', 'closed'].includes(detailItem.status?.toLowerCase())
                        ? (detailItem.items || []).reduce((s: number, i: any) => s + Number(i.quantity || 0), 0)
                        : (detailItem.items || []).reduce((s: number, i: any) => s + Number(i.deliveredQuantity ?? i.shippedQuantity ?? 0), 0)
                    )}{' '}
                    {resolveOrderUomLabel(detailItem, divisions)}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Status Health:</span>
                  <span style={{ fontWeight: 700, color: ['delivered', 'closed'].includes(detailItem.status?.toLowerCase()) ? '#10b981' : '#f59e0b' }}>
                    {['delivered', 'closed'].includes(detailItem.status?.toLowerCase()) ? '100% Fulfilled' : 'In Pipeline'}
                  </span>
                </div>
              </div>

              {/* Card 4: Commercial Ledger Breakdown */}
              <div style={{ background: 'var(--theme-surface-2, rgba(255,255,255,0.04))', border: '1px solid var(--theme-border, rgba(148,163,184,0.2))', borderRadius: 8, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>
                  Financial Ledger
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Subtotal:</span>
                  <span>{detailItem.currency || 'Rs'} {formatDecimal(detailItem.subtotal)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Tax & Freight:</span>
                  <span>{detailItem.currency || 'Rs'} {formatDecimal((Number(detailItem.taxAmount) || 0) + (Number(detailItem.freightAmount) || 0))}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <span style={{ color: 'var(--theme-text-muted, #94a3b8)' }}>Discount:</span>
                  <span style={{ color: Number(detailItem.discountAmount) > 0 ? '#ef4444' : 'inherit' }}>
                    {Number(detailItem.discountAmount) > 0 ? `- ${detailItem.currency || 'Rs'} ${formatDecimal(detailItem.discountAmount)}` : 'Rs 0.00'}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, paddingTop: 4, borderTop: '1px solid var(--theme-border, rgba(148,163,184,0.2))' }}>
                  <span style={{ fontWeight: 800, fontSize: 12, color: 'var(--theme-text, #f8fafc)' }}>Net Total:</span>
                  <span style={{ fontWeight: 800, fontSize: 15, color: '#16a34a' }}>
                    {detailItem.currency || 'Rs'} {formatDecimal(detailItem.totalAmount)}
                  </span>
                </div>
              </div>
            </div>

            {/* Optional Notes or Ship-to Address Strip */}
            {(detailItem.notes || detailItem.shipToAddress) && (
              <div style={{ background: 'var(--theme-surface-2, rgba(255,255,255,0.03))', border: '1px solid var(--theme-border, rgba(148,163,184,0.15))', borderRadius: 6, padding: '8px 12px', fontSize: 12, margin: '0 0 12px', display: 'flex', gap: 16 }}>
                {detailItem.notes && (
                  <div><span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>Notes: </span><span>{detailItem.notes}</span></div>
                )}
                {detailItem.shipToAddress && (
                  <div><span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 600 }}>Shipping: </span><span>{detailItem.shipToAddress}</span></div>
                )}
              </div>
            )}

            {detailItem.items && detailItem.items.length > 0 && (() => {
              const isDelivered = String(detailItem.status || '').toLowerCase() === 'delivered' || String(detailItem.status || '').toLowerCase() === 'closed';

              const fulfillmentItems = (detailItem.items || []).map((it: any) => {
                const ful = (detailItem.itemFulfillment || []).find((f: any) => f.orderItemId === it.id || f.itemId === it.itemId);
                const ordered = Number(it.quantity || 0);
                let delivered = Number(it.deliveredQuantity ?? ful?.deliveredQuantity ?? it.shippedQuantity ?? 0);
                let produced = Number(it.producedQuantity ?? ful?.producedQuantity ?? 0);
                let available = Number(it.availableStock ?? ful?.availableStock ?? 0);
                let remaining = it.remainingDeliveryQuantity !== undefined
                  ? Number(it.remainingDeliveryQuantity)
                  : (ful?.remainingDeliveryQuantity !== undefined ? Number(ful.remainingDeliveryQuantity) : Math.max(0, ordered - delivered));

                if (isDelivered || String(it.status || '').toLowerCase() === 'delivered') {
                  delivered = ordered;
                  produced = Math.max(produced, ordered);
                  available = 0;
                  remaining = 0;
                }

                return {
                  ...it,
                  orderedQuantity: ordered,
                  deliveredQuantity: delivered,
                  producedQuantity: produced,
                  availableStock: available,
                  remainingDeliveryQuantity: remaining,
                };
              });

              return (
                <>
                  <Divider orientation="left" style={{ margin: '14px 0 10px', fontWeight: 700, fontSize: 13 }}>
                    Fulfillment & Finished Goods Inventory Breakdown
                  </Divider>
                  <Table
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={fulfillmentItems}
                    columns={[
                      {
                        title: 'Item Description',
                        dataIndex: 'description',
                        key: 'description',
                        render: (desc, r) => (
                          <div>
                            <div style={{ fontWeight: 600 }}>{desc}</div>
                            {r.itemCode && <div style={{ fontSize: 11, color: '#64748b' }}>Code: {r.itemCode}</div>}
                          </div>
                        ),
                      },
                      {
                        title: 'Ordered',
                        dataIndex: 'orderedQuantity',
                        key: 'orderedQuantity',
                        width: 95,
                        align: 'right',
                        render: (v) => <span style={{ fontWeight: 700 }}>{formatDecimal(v)}</span>,
                      },
                      {
                        title: 'Produced',
                        dataIndex: 'producedQuantity',
                        key: 'producedQuantity',
                        width: 95,
                        align: 'right',
                        render: (v) => <span style={{ color: '#7c3aed', fontWeight: 600 }}>{formatDecimal(v || 0)}</span>,
                      },
                      {
                        title: 'FG Available',
                        dataIndex: 'availableStock',
                        key: 'availableStock',
                        width: 105,
                        align: 'right',
                        render: (v) => (
                          <span style={{ color: Number(v || 0) > 0 ? '#16a34a' : '#64748b', fontWeight: 600 }}>
                            {formatDecimal(v || 0)}
                          </span>
                        ),
                      },
                      {
                        title: 'Delivered',
                        dataIndex: 'deliveredQuantity',
                        key: 'deliveredQuantity',
                        width: 95,
                        align: 'right',
                        render: (v) => <span style={{ color: '#059669', fontWeight: 700 }}>{formatDecimal(v || 0)}</span>,
                      },
                      {
                        title: 'Remaining',
                        dataIndex: 'remainingDeliveryQuantity',
                        key: 'remainingDeliveryQuantity',
                        width: 95,
                        align: 'right',
                        render: (v) => {
                          const rem = Number(v || 0);
                          return <span style={{ color: rem > 0 ? '#ea580c' : '#10b981', fontWeight: 700 }}>{formatDecimal(rem)}</span>;
                        },
                      },
                      {
                        title: 'Unit Price',
                        dataIndex: 'unitPrice',
                        key: 'unitPrice',
                        width: 110,
                        align: 'right',
                        render: (v) => `${detailItem.currency || 'Rs'} ${formatDecimal(v)}`,
                      },
                      {
                        title: 'Line Total',
                        dataIndex: 'lineTotal',
                        key: 'lineTotal',
                        width: 120,
                        align: 'right',
                        render: (v) => `${detailItem.currency || 'Rs'} ${formatDecimal(v)}`,
                      },
                    ]}
                  />
                </>
              );
            })()}
          </>
        )}
      </DraggableResizableModal>

      {/* Downstream Workflow: Create Loading Advice / Delivery Note Modal */}
      <DraggableResizableModal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <SendOutlined style={{ color: '#059669' }} />
            <span>Create Loading Advice / Delivery Note — Order #{deliveryOrder?.orderNumber}</span>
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
            background: 'var(--inv-filter-card-bg, rgba(255,255,255,0.04))',
            border: '1px solid var(--inv-filter-card-border, #e2e8f0)',
            borderRadius: 8,
            fontSize: 12.5,
            color: 'var(--inv-text-primary, inherit)'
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
              placeholder="Delivery instructions, driver contact, etc..."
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
                    <div style={{ fontWeight: 600, color: 'var(--inv-text-primary, #0f172a)' }}>{r.description}</div>
                    {r.itemCode && <div style={{ fontSize: 11, color: 'var(--inv-text-muted, #64748b)' }}>Code: {r.itemCode}</div>}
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
                render: (v, r) => <span style={{ color: '#059669', fontWeight: 600 }}>{formatDecimal(v || 0)} {r.uom}</span>,
              },
              {
                title: 'Remaining',
                dataIndex: 'remainingQuantity',
                key: 'remainingQuantity',
                width: 95,
                align: 'right',
                render: (v, r) => <span style={{ color: '#ea580c', fontWeight: 700 }}>{formatDecimal(v)} {r.uom}</span>,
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
                    style={{ width: '100%', fontWeight: 700, color: '#059669' }}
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
                    <span style={{ fontWeight: 600, color: after === 0 ? '#16a34a' : '#64748b' }}>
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
            <BuildOutlined style={{ color: '#7c3aed' }} />
            <span>Plan Production — Order #{prodOrder?.orderNumber}</span>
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
            background: 'var(--inv-filter-card-bg, rgba(255,255,255,0.04))',
            border: '1px solid var(--inv-filter-card-border, #e2e8f0)',
            borderRadius: 8,
            fontSize: 12.5,
            color: 'var(--inv-text-primary, inherit)'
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
                    <div style={{ fontWeight: 600, color: 'var(--inv-text-primary, #0f172a)' }}>{r.description}</div>
                    {r.itemCode && <div style={{ fontSize: 11, color: 'var(--inv-text-muted, #64748b)' }}>Code: {r.itemCode}</div>}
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
                render: (v, r) => <span style={{ color: '#7c3aed', fontWeight: 600 }}>{formatDecimal(v || 0)} {r.uom}</span>,
              },
              {
                title: 'FG In-Stock',
                dataIndex: 'availableStock',
                key: 'availableStock',
                width: 95,
                align: 'right',
                render: (v, r) => (
                  <span style={{ color: Number(v || 0) > 0 ? '#16a34a' : '#64748b', fontWeight: 600 }}>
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
                  <span style={{ color: v > 0 ? '#dc2626' : '#16a34a', fontWeight: 700 }}>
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
            {confirmTarget?.action === 'revert-delivery' ? (
              <RollbackOutlined style={{ color: confirmTarget?.color || '#d97706', fontSize: 18 }} />
            ) : (
              <CheckCircleOutlined style={{ color: confirmTarget?.color || '#2563eb', fontSize: 18 }} />
            )}
            <span>{confirmTarget?.actionLabel}: Order #{confirmTarget?.record.orderNumber}</span>
          </div>
        }
        open={confirmModalVisible}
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
            style={{ backgroundColor: confirmTarget?.color || '#2563eb', borderColor: confirmTarget?.color || '#2563eb', fontWeight: 700 }}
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
            <div style={{ fontSize: 13, color: token.colorTextSecondary }}>
              Please verify line items, rates, and tax breakdown below before confirming{' '}
              <strong style={{ color: token.colorText }}>{confirmTarget.actionLabel}</strong>:
            </div>
            <PreConfirmVerificationCard
              summary={summarizeLinesTaxVerification(confirmTarget.items, 0)}
              currency={confirmTarget.record.currency || 'PKR'}
              showSocColumn={false}
              headerItems={[
                {
                  label: 'Order #',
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'linear-gradient(135deg, #ea580c 0%, #f97316 100%)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#ffffff',
                fontSize: 18,
                boxShadow: '0 4px 12px rgba(234, 88, 12, 0.35)',
              }}
            >
              <CheckCircleOutlined />
            </div>
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '1px', color: '#ea580c' }}>
                STEP 3 • FINAL PRE-SAVE VERIFICATION
              </div>
              <div style={{ fontSize: 17, fontWeight: 900, color: token.colorText }}>
                {editingItem ? 'Confirm Sales Order / SOC Update' : 'Confirm Sales Order / SOC Before Saving'}
              </div>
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
              style={{
                height: 46,
                padding: '0 22px',
                borderRadius: 10,
                fontWeight: 700,
                fontSize: 13.5,
              }}
            >
              ← Back to Edit Order
            </Button>
            <Button
              type="primary"
              icon={<CheckCircleOutlined style={{ fontSize: 16 }} />}
              onClick={() => {
                if (isAdminOverrideEdit && adminEditReason.trim().length < 10) {
                  message.error('Enter a reason of at least 10 characters for this Administrator override edit.');
                  return;
                }
                void executeOrderSave(pendingOrderValues);
              }}
              style={{
                height: 48,
                minWidth: 260,
                padding: '0 26px',
                background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
                borderColor: '#059669',
                borderRadius: 12,
                fontSize: 15.5,
                fontWeight: 900,
                letterSpacing: '0.4px',
                boxShadow: '0 6px 18px rgba(5, 150, 105, 0.35)',
              }}
            >
              {editingItem ? 'CONFIRM & UPDATE ORDER ➔' : 'CONFIRM & SAVE ORDER ➔'}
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
                  message.success('Standard 18% Tax applied to all sales order lines');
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
                Please confirm that the selected <strong style={{ color: token.colorText }}>Customer</strong>,{' '}
                <strong style={{ color: token.colorText }}>Items</strong>,{' '}
                <strong style={{ color: token.colorText }}>Rates</strong>, and{' '}
                <strong style={{ color: token.colorText }}>Tax</strong> above are correct before saving.
              </div>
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
                placeholder="Enter authorized finance/director approval note (recorded permanently in Order Audit Notes)..."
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
