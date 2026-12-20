import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { getCompanyAddressLine, getCompanyLogoUrl, getCompanyName, getCompanyProfile, getCompanyTaxLine } from '../../utils/companyProfile';
import {
  Alert, Table, Button, Form, Input, Select, App,
  InputNumber, Descriptions, DatePicker, Tooltip,
  Modal, Tag, Badge, theme,
} from 'antd';
import {
  PlusOutlined, EditOutlined, EyeOutlined, DollarOutlined,
  PrinterOutlined, ReloadOutlined, FileExcelOutlined,
  FilterOutlined, CloseCircleOutlined, CalendarOutlined,
  ClockCircleOutlined, FileTextOutlined, UserOutlined,
  UnorderedListOutlined, PercentageOutlined, CheckCircleOutlined,
  WalletOutlined, MailOutlined, WhatsAppOutlined, StopOutlined,
  DeleteOutlined, BranchesOutlined, ShopOutlined,
  ThunderboltOutlined, BarcodeOutlined, CameraOutlined, SoundOutlined,
  SaveOutlined, ClearOutlined, CloseOutlined, SearchOutlined,
  ApartmentOutlined, SafetyCertificateOutlined, ExclamationCircleFilled, BellOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { useLocation, useNavigate } from 'react-router-dom';
import apiService from '../../services/api';
import BarcodeScanner from '../../components/shared/BarcodeScanner';
import { useItemScan } from '../../components/shared/itemScan';
import { AdminOverrideNotice } from '../../components/shared/AdminOverrideNotice';
import { formatDecimal } from '../../utils/numberFormat';
import { SaveResultDialog, PreConfirmVerificationCard, TableColumnSelector, useColumnVisibility } from '../../components/shared';
import {
  getInvoiceActionMeta,
  type InvoiceActionKey,
  type InvoiceActionMeta,
} from './salesInvoiceActionConfirm';
import { summarizeLinesTaxVerification } from '../../utils/salesTaxVerification';
import type { SaveResultData, SaveResultPhase } from '../../components/shared/SaveResultDialog';
import GlobalLoading from '../../components/shared/GlobalLoading';
import { matchesTabRefresh, TAB_REFRESH_EVENT, triggerTabRefresh } from '../../services/tabSessionCache';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import { usePermission } from '../../hooks/usePermission';
import dayjs from 'dayjs';
import isSameOrBefore from 'dayjs/plugin/isSameOrBefore';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import './SalesInvoiceManagement.css';
import { ArAdminActions } from '../../components/sales/ArAdminActions';
import { DivisionFilterSelect, useDivisionFilter } from '../../hooks/useDivisionFilter';
import { printInvoiceDocument, printPaymentReceiptVoucher, printTableList } from '../../utils/printTemplates';
import {
  openWhatsAppWithTemplate,
} from '../../utils/whatsappTemplateRenderer';
import { getDefaultCustomerPaymentTerm, getDefaultSalesTaxRate, getPaymentTermOptions } from '../../utils/businessSettings';

dayjs.extend(isSameOrBefore);
dayjs.extend(isSameOrAfter);

interface SalesInvoice {
  id: string;
  invoiceNo: string;
  documentType?: string;
  salesOrderId?: string | null;
  socNumber?: string | null;
  salesOrder?: {
    id: string;
    orderNumber?: string;
    divisionId?: string;
    division?: { id?: string; name?: string };
  } | null;
  salesDeliveryId?: string | null;
  deliveryNumber?: string | null;
  gatePassNumber?: string | null;
  divisionId?: string | null;
  divisionName?: string | null;
  relatedDelivery?: {
    id: string | null;
    deliveryNumber?: string | null;
    gatePassNumber?: string | null;
    deliveryDate?: string;
    status?: string;
  } | null;
  relatedQuotation?: { id: string; quotationNumber: string; quotationDate: string } | null;
  customerId: string;
  customer?: {
    id: string;
    companyName?: string;
    name?: string;
    customerCode?: string;
    paymentTerms?: string;
    taxNumber?: string;
    salesTaxNumber?: string;
    addressLine1?: string;
    billingAddress?: string;
    phone?: string;
  };
  companyName?: string;
  customerName?: string;
  paymentTerms?: string;
  invoiceDate: string;
  dueDate: string | null;
  subtotal: number;
  discountAmount?: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  balance: number;
  originalInvoiceAmount?: number;
  creditNoteAmount?: number;
  outstandingAmount?: number;
  status: string;
  notes?: string;
  items?: any[];
  createdAt: string;
}

interface CustomerOption {
  id: string;
  name: string;
  customerCode?: string;
  outstandingBalance?: number;
}

export interface CreateInvoiceLineItem {
  id: string;
  productId: string;
  productName: string;
  itemCode?: string;
  quantity: number;
  price: number;
  discount: number;
  gstRate: number;
  lineTotal: number;
  /** Real invoice line fields (edit mode). */
  itemId?: string | null;
  uomCode?: string | null;
  socNumber?: string | null;
  /** True for lines loaded from a saved invoice: item and quantity are fixed. */
  locked?: boolean;
}

export const DEFAULT_PRODUCTS = [
  { id: 'prod-1', name: 'High Tensile Galvanized Wire 2.5mm', code: 'PWI-GW-250', stock: 1450, uom: 'kg', price: 340 },
  { id: 'prod-2', name: 'Hard Drawn Bright Wire 3.0mm', code: 'PWI-HD-300', stock: 2890, uom: 'kg', price: 310 },
  { id: 'prod-3', name: 'Annealed Binding Wire 1.6mm', code: 'PWI-BW-160', stock: 4200, uom: 'kg', price: 295 },
  { id: 'prod-4', name: 'High Carbon Spring Steel Wire', code: 'PWI-SW-400', stock: 680, uom: 'kg', price: 480 },
  { id: 'prod-5', name: 'Galvanized Barbed Wire 2.0mm', code: 'PWI-BB-200', stock: 1120, uom: 'kg', price: 365 },
  { id: 'prod-6', name: 'SAE 1008 Wire Rod 5.5mm', code: 'PWI-ROD-55', stock: 12500, uom: 'kg', price: 260 },
  { id: 'prod-7', name: 'Chain Link Fence Wire Mesh', code: 'PWI-CH-350', stock: 350, uom: 'rolls', price: 4200 },
  { id: 'prod-8', name: 'Zinc Phosphated Wire 4.0mm', code: 'PWI-PW-001', stock: 950, uom: 'kg', price: 390 },
];

const DOCUMENT_TYPES = ['All types', 'invoice', 'quotation', 'proforma'];

const SalesInvoiceManagement: React.FC = () => {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const location = useLocation();
  const consumedOpenInvoiceKey = useRef<string | null>(null);
  const { can, canAny, isAdmin } = usePermission();
  const canCreate = can('sales.invoices.create');
  const canUpdate = can('sales.invoices.update');
  const canPost = can('sales.invoices.post');
  const canDelete = can('sales.invoices.delete');
  const canExport = can('sales.invoices.export');
  const canPrint = can('sales.invoices.print');
  const canRecordPayment = canAny('sales.receipts.create', 'sales.invoices.post', 'sales.invoices.update');
  const [data, setData] = useState<SalesInvoice[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [serverStatusCounts, setServerStatusCounts] = useState<{
    all: number;
    pending: number;
    partial: number;
    paid: number;
    cancelled: number;
  } | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Chevron Process filter state (Reference Image)
  const [activeChevron, setActiveChevron] = useState<string>('ALL');

  // Filter States
  const [filterDocType, setFilterDocType] = useState<string | undefined>(undefined);
  const [filterCustomer, setFilterCustomer] = useState<string | undefined>(undefined);
  // Division filter: invoices of one division at a time (All Divisions optional).
  const divisionFilter = useDivisionFilter({ salesOnly: true });
  const { divisionParam, ready: divisionReady } = divisionFilter;
  const [filterOverdue, setFilterOverdue] = useState<string | undefined>(undefined);
  const [filterDateFrom, setFilterDateFrom] = useState<string | undefined>(undefined);
  const [filterDateTo, setFilterDateTo] = useState<string | undefined>(undefined);
  const [showFilters, setShowFilters] = useState<boolean>(false);
  const [search, setSearch] = useState('');

  const activeFilterCount = useMemo(
    () => [filterDocType, filterCustomer, filterOverdue, filterDateFrom, filterDateTo].filter(Boolean).length,
    [filterDocType, filterCustomer, filterOverdue, filterDateFrom, filterDateTo],
  );

  // View Mode: 'list' | 'create' | 'edit' (Eliminating all 1965 cramped modals)
  const [viewMode, setViewMode] = useState<'list' | 'create' | 'edit'>('list');

  // Executive Invoice Creation / Edit State (Matching User Screenshots 2, 3, 4)
  const [createDocType, setCreateDocType] = useState<string>('invoice');
  const [createCustomerId, setCreateCustomerId] = useState<string | undefined>(undefined);
  const [createDate, setCreateDate] = useState<dayjs.Dayjs | null>(dayjs());
  const [createDueDate, setCreateDueDate] = useState<dayjs.Dayjs | null>(dayjs().add(30, 'day'));
  const [createPaymentTerms, setCreatePaymentTerms] = useState<string>(() => getDefaultCustomerPaymentTerm());
  const [createReference, setCreateReference] = useState<string>('');
  const [createOverallDiscount, setCreateOverallDiscount] = useState<number>(0);
  const [createShipping, setCreateShipping] = useState<number>(0);
  const [createNotes, setCreateNotes] = useState<string>('');
  const [scanCamera, setScanCamera] = useState(false);
  const [scanText, setScanText] = useState<string>('');
  const [createLines, setCreateLines] = useState<CreateInvoiceLineItem[]>([
    {
      id: 'line-1',
      productId: 'prod-1',
      productName: 'High Tensile Galvanized Wire 2.5mm',
      itemCode: 'PWI-GW-250',
      quantity: 100,
      price: 340,
      discount: 0,
      gstRate: 18,
      lineTotal: 40120,
    },
  ]);

  // Modals
  const [detailVisible, setDetailVisible] = useState(false);
  const [detailItem, setDetailItem] = useState<any | null>(null);
  const [editingItem, setEditingItem] = useState<SalesInvoice | null>(null);
  const [printInvoiceItem, setPrintInvoiceItem] = useState<any | null>(null);
  const [actionConfirm, setActionConfirm] = useState<{
    visible: boolean;
    meta: InvoiceActionMeta | null;
    record: SalesInvoice | null;
    submitting: boolean;
  }>({
    visible: false,
    meta: null,
    record: null,
    submitting: false,
  });

  // Save confirmation & SaveResultDialog states
  const [confirmInvoiceVisible, setConfirmInvoiceVisible] = useState(false);
  const [pendingPostToLedger, setPendingPostToLedger] = useState(false);
  const [saveResultOpen, setSaveResultOpen] = useState(false);
  const [saveResultPhase, setSaveResultPhase] = useState<SaveResultPhase>('loading');
  const [saveResultData, setSaveResultData] = useState<SaveResultData | null>(null);
  const [saveResultError, setSaveResultError] = useState<string | undefined>(undefined);
  const [saveResultSuccessTitle, setSaveResultSuccessTitle] = useState<string>('Successful');
  const [saveResultRetry, setSaveResultRetry] = useState<(() => void) | undefined>(undefined);

  // Payment Modal
  const [paymentVisible, setPaymentVisible] = useState(false);
  const [paymentInvoice, setPaymentInvoice] = useState<SalesInvoice | null>(null);
  const [paymentAmount, setPaymentAmount] = useState<number>(0);
  const [paymentMode, setPaymentMode] = useState<string>('BANK_TRANSFER');
  const [paymentBankAccountId, setPaymentBankAccountId] = useState<string | undefined>(undefined);
  const [paymentBankName, setPaymentBankName] = useState<string>('');
  const [paymentChequeNumber, setPaymentChequeNumber] = useState<string>('');
  const [paymentChequeDate, setPaymentChequeDate] = useState<dayjs.Dayjs | null>(null);
  const [paymentClearanceStatus, setPaymentClearanceStatus] = useState<string>('CLEARED');
  const [paymentDate, setPaymentDate] = useState<dayjs.Dayjs | null>(dayjs());
  const [paymentReferenceNo, setPaymentReferenceNo] = useState<string>('');
  const [paymentNotes, setPaymentNotes] = useState<string>('');
  const [bankAccounts, setBankAccounts] = useState<any[]>([]);
  const [paymentSubmitting, setPaymentSubmitting] = useState<boolean>(false);

  // 1. Fetch Customers from Authoritative Customer Master & Sales Customer Master
  const fetchCustomers = useCallback(async () => {
    try {
      const combinedMap = new Map<string, CustomerOption>();

      // 1. General customer master
      try {
        const res = await apiService.get<{ data: any[] }>('/customer/customers', { limit: 100 });
        (res.data || []).forEach((c: any) => {
          combinedMap.set(c.id, {
            id: c.id,
            name: c.companyName || c.name || c.legalName || 'Unnamed Customer',
            customerCode: c.customerCode,
          });
        });
      } catch { /* ignore */ }

      // 2. Sales customers (erp_sales.customers)
      try {
        const salesRes = await apiService.get<any[]>('/sales/orders/meta/customers');
        const list = Array.isArray(salesRes) ? salesRes : (salesRes as any)?.data || [];
        list.forEach((sc: any) => {
          if (!combinedMap.has(sc.id)) {
            combinedMap.set(sc.id, {
              id: sc.id,
              name: sc.companyName || sc.name || 'Sales Customer',
              customerCode: sc.customerCode,
            });
          }
        });
      } catch { /* ignore */ }

      setCustomers(Array.from(combinedMap.values()));
    } catch {
      // Fallback
    }
  }, []);

  const resolveCustomerParts = useCallback((record: any): { code: string | null; name: string } => {
    if (!record) return { code: null, name: '-' };
    const c = record.customer;
    if (c) {
      const name = String(c.companyName || c.name || c.legalName || '').trim();
      const code = c.customerCode ? String(c.customerCode).trim() : null;
      if (name) return { code, name };
    }
    const targetId = record.customerId || (typeof record.customer === 'string' ? record.customer : record.customer?.id);
    const found = targetId ? customers.find(item => item.id === targetId) : undefined;
    if (found) {
      return {
        code: found.customerCode ? String(found.customerCode).trim() : null,
        name: String(found.name || '').trim() || 'Customer',
      };
    }
    const fallbackName = String(record.companyName || record.customerName || record.customerId || 'Customer').trim();
    const match = fallbackName.match(/^\s*\[([^\]]+)\]\s*(.+)$/);
    if (match) return { code: match[1].trim(), name: match[2].trim() };
    return { code: null, name: fallbackName };
  }, [customers]);

  const getCustomerDisplayName = useCallback((record: any): string => {
    const { code, name } = resolveCustomerParts(record);
    return code ? `[${code}] ${name}` : name;
  }, [resolveCustomerParts]);

  const renderStackedCustomer = useCallback((record: any) => {
    const { code, name } = resolveCustomerParts(record);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
        {code && (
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
            {code}
          </span>
        )}
        <span style={{ fontWeight: 700, color: token.colorText, lineHeight: 1.3 }}>
          {name}
        </span>
      </div>
    );
  }, [resolveCustomerParts, token]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  // 2. Fetch Invoices from Backend API
  const fetchData = useCallback(async (pageNum: number = 1, currentLimit: number = pageSize) => {
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: currentLimit };
      if (search) params.search = search;
      if (filterCustomer) params.customerId = filterCustomer;
      if (divisionParam) params.divisionId = divisionParam;
      if (activeChevron && activeChevron !== 'ALL') params.status = activeChevron;
      const response = await apiService.get<{ data: SalesInvoice[]; total: number; statusCounts?: any }>('/sales/invoices', params);
      setData(response.data || []);
      setTotal(response.total || 0);
      if (response.statusCounts) {
        setServerStatusCounts(response.statusCounts);
      }
    } catch {
      message.error('Failed to fetch invoices');
    } finally {
      setLoading(false);
    }
  }, [search, filterCustomer, divisionParam, activeChevron, pageSize, message]);

  useEffect(() => {
    if (!divisionReady) return;
    fetchData(page, pageSize);
  }, [page, pageSize, fetchData, divisionReady]);

  // Global header tab refresh event listener
  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, '/sales/invoices')) {
        void fetchData(page, pageSize);
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
  }, [fetchData, page, pageSize]);

  // Chevron status counts (prefers full server-wide counts across all pages)
  const chevronCounts = useMemo(() => {
    if (serverStatusCounts) {
      return {
        all: Number(serverStatusCounts.all || 0),
        pending: Number(serverStatusCounts.pending || 0),
        partial: Number(serverStatusCounts.partial || 0),
        paid: Number(serverStatusCounts.paid || 0),
        cancelled: Number(serverStatusCounts.cancelled || 0),
      };
    }
    return {
      all: data.length,
      pending: data.filter(d => ['Pending', 'Posted', 'Draft', 'pending', 'posted', 'draft'].includes(d.status)).length,
      partial: data.filter(d => ['Partial', 'partial'].includes(d.status)).length,
      paid: data.filter(d => ['Paid', 'paid', 'Settled'].includes(d.status)).length,
      cancelled: data.filter(d => ['Cancelled', 'cancelled'].includes(d.status)).length,
    };
  }, [data, serverStatusCounts]);

  // Client-side filtering for faceted inputs & active chevron
  const displayedInvoices = useMemo(() => {
    const now = dayjs();
    return data.filter(inv => {
      // Chevron filter
      if (activeChevron === 'PENDING' && !['Pending', 'Posted', 'pending'].includes(inv.status)) return false;
      if (activeChevron === 'PARTIAL' && !['Partial', 'partial'].includes(inv.status)) return false;
      if (activeChevron === 'PAID' && !['Paid', 'paid'].includes(inv.status)) return false;
      if (activeChevron === 'CANCELLED' && !['Cancelled', 'cancelled'].includes(inv.status)) return false;

      // Document Type filter
      if (filterDocType && filterDocType !== 'All types') {
        const type = (inv.documentType || (inv.invoiceNo?.startsWith('QUO') ? 'quotation' : 'invoice')).toLowerCase();
        if (type !== filterDocType.toLowerCase()) return false;
      }

      // Customer filter
      if (filterCustomer && inv.customerId !== filterCustomer) {
        return false;
      }

      // Overdue filter
      const balance = Number(inv.balance ?? (Number(inv.totalAmount || 0) - Number(inv.paidAmount || 0)));
      const isOverdue = inv.dueDate && dayjs(inv.dueDate).isBefore(now, 'day') && balance > 0;
      if (filterOverdue === 'OVERDUE' && !isOverdue) return false;
      if (filterOverdue === 'NOT_OVERDUE' && isOverdue) return false;

      // Date Range filter
      if (filterDateFrom && dayjs(inv.invoiceDate).isBefore(dayjs(filterDateFrom), 'day')) return false;
      if (filterDateTo && dayjs(inv.invoiceDate).isAfter(dayjs(filterDateTo), 'day')) return false;

      return true;
    });
  }, [data, activeChevron, filterDocType, filterCustomer, filterOverdue, filterDateFrom, filterDateTo]);

  // Clear all filters handler
  const handleClearAll = () => {
    setActiveChevron('ALL');
    setFilterDocType(undefined);
    setFilterCustomer(undefined);
    setFilterOverdue(undefined);
    setFilterDateFrom(undefined);
    setFilterDateTo(undefined);
    setSearch('');
    setPage(1);
    void fetchData(1, pageSize);
    message.info('All invoice filters reset');
  };

  // CSV Export
  const handleExportCsv = useCallback(() => {
    if (displayedInvoices.length === 0) {
      message.warning('No invoice records to export');
      return;
    }
    const headers = ['Invoice #', 'Type', 'Customer', 'Invoice Date', 'Due Date', 'Subtotal', 'Tax', 'Total', 'Paid', 'Balance', 'Status'];
    const rows = displayedInvoices.map(inv => {
      const custName = getCustomerDisplayName(inv);
      const type = inv.documentType || (inv.invoiceNo?.startsWith('QUO') ? 'quotation' : 'invoice');
      const balance = Number(inv.balance ?? (Number(inv.totalAmount || 0) - Number(inv.paidAmount || 0)));
      return [
        `"${inv.invoiceNo}"`,
        `"${type}"`,
        `"${custName}"`,
        `"${inv.invoiceDate || ''}"`,
        `"${inv.dueDate || ''}"`,
        inv.subtotal || 0,
        inv.taxAmount || 0,
        inv.totalAmount || 0,
        inv.paidAmount || 0,
        balance,
        `"${inv.status}"`,
      ];
    });
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `invoices_export_${dayjs().format('YYYYMMDD_HHmmss')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success('Invoices exported to CSV');
  }, [displayedInvoices, getCustomerDisplayName, message]);

  // Print View
  const handlePrint = useCallback(() => {
    const headers = ['Invoice #', 'Customer', 'Date', 'Due Date', 'Subtotal', 'Tax', 'Total Amount', 'Status'];
    const rows = displayedInvoices.map(inv => [
      inv.invoiceNo,
      getCustomerDisplayName(inv),
      inv.invoiceDate || '-',
      inv.dueDate || '-',
      `Rs ${formatDecimal(inv.subtotal || 0)}`,
      `Rs ${formatDecimal(inv.taxAmount || 0)}`,
      `Rs ${formatDecimal(inv.totalAmount || 0)}`,
      inv.status,
    ]);
    printTableList('Sales Invoices Report', headers, rows);
  }, [displayedInvoices, getCustomerDisplayName]);

  // Calculation Memos for Executive Creation Workspace
  const isOverrideEditing =
    viewMode === 'edit' &&
    Boolean(editingItem) &&
    !['pending', 'draft'].includes(String(editingItem?.status || '').toLowerCase());

  const calculatedSubtotal = useMemo(() => {
    return createLines.reduce((acc, l) => acc + (Number(l.quantity || 0) * Number(l.price || 0)), 0);
  }, [createLines]);

  const calculatedLineDiscount = useMemo(() => {
    return createLines.reduce((acc, l) => acc + Number(l.discount || 0), 0);
  }, [createLines]);

  const calculatedTotalDiscount = useMemo(() => {
    return calculatedLineDiscount + Number(createOverallDiscount || 0);
  }, [calculatedLineDiscount, createOverallDiscount]);

  const calculatedTaxAmount = useMemo(() => {
    return createLines.reduce((acc, l) => {
      const taxable = Math.max(0, (Number(l.quantity || 0) * Number(l.price || 0)) - Number(l.discount || 0));
      return acc + (taxable * (Number(l.gstRate || 0) / 100));
    }, 0);
  }, [createLines]);

  const calculatedGrandTotal = useMemo(() => {
    return Math.max(0, calculatedSubtotal - calculatedTotalDiscount + calculatedTaxAmount + Number(createShipping || 0));
  }, [calculatedSubtotal, calculatedTotalDiscount, calculatedTaxAmount, createShipping]);

  // Selected customer previous balance (Exact match to Screenshots 3 & 4)
  const selectedCustomerBalance = useMemo(() => {
    if (!createCustomerId) return 0;
    const matchingInvoices = data.filter(d => d.customerId === createCustomerId);
    const sumBal = matchingInvoices.reduce((sum, inv) => sum + Number(inv.balance || inv.outstandingAmount || 0), 0);
    if (sumBal > 0) return sumBal;
    const cust = customers.find(c => c.id === createCustomerId);
    if (cust && cust.outstandingBalance) return cust.outstandingBalance;
    return 0; // No invoices and no known outstanding balance -> nothing is owed
  }, [createCustomerId, data, customers]);

  // Create Invoice (Opens Full Executive 2027 Workspace)
  const handleCreate = useCallback(() => {
    setEditingItem(null);
    setCreateDocType('invoice');
    setCreateCustomerId(customers[0]?.id);
    setCreateDate(dayjs());
    setCreateDueDate(dayjs().add(30, 'day'));
    setCreatePaymentTerms(getDefaultCustomerPaymentTerm());
    setCreateReference('');
    setCreateOverallDiscount(0);
    setCreateShipping(0);
    setCreateNotes('');
    setCreateLines([
      {
        id: `line-${Date.now()}`,
        productId: DEFAULT_PRODUCTS[0].id,
        productName: DEFAULT_PRODUCTS[0].name,
        itemCode: DEFAULT_PRODUCTS[0].code,
        quantity: 1,
        price: DEFAULT_PRODUCTS[0].price,
        discount: 0,
        gstRate: getDefaultSalesTaxRate(),
        lineTotal: Math.round(DEFAULT_PRODUCTS[0].price * 1.18),
      },
    ]);
    setViewMode('create');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [customers]);

  // Register action buttons into Main Header (Top Application Header)
  useEffect(() => {
    const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
    setHeaderActions([
      {
        key: 'new-invoice',
        node: canCreate ? (
          <Button
            className="btn-new-invoice"
            icon={<PlusOutlined />}
            onClick={handleCreate}
          >
            + New Invoice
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
  }, [page, pageSize, canCreate, canExport, canPrint, handleCreate, handleExportCsv, handlePrint, fetchData]);

  const handleEdit = async (listRecord: SalesInvoice) => {
    // Load the saved invoice so the form edits its real lines, not a placeholder.
    let record: SalesInvoice = listRecord;
    try {
      const response = await apiService.get<any>(`/sales/invoices/${listRecord.id}`);
      record = (response as any)?.data || response || listRecord;
    } catch {
      record = listRecord;
    }
    setEditingItem(record);
    setCreateDocType(record.documentType || (record.invoiceNo?.startsWith('QUO') ? 'quotation' : 'invoice'));
    setCreateCustomerId(record.customerId);
    setCreateDate(record.invoiceDate ? dayjs(record.invoiceDate) : dayjs());
    setCreateDueDate(record.dueDate ? dayjs(record.dueDate) : dayjs().add(30, 'day'));
    setCreatePaymentTerms(record.paymentTerms || getDefaultCustomerPaymentTerm());
    setCreateReference(record.notes || '');
    setCreateOverallDiscount(Number(record.discountAmount) || 0);
    setCreateShipping(0);
    setCreateNotes(record.notes || '');
    const savedItems: any[] = Array.isArray((record as any).items) ? (record as any).items : [];
    if (savedItems.length > 0) {
      const lineDiscountSum = savedItems.reduce((acc, it) => acc + Number(it.discountAmount || 0), 0);
      setCreateOverallDiscount(
        Math.max(0, Math.round((Number(record.discountAmount || 0) - lineDiscountSum) * 100) / 100),
      );
      setCreateLines(
        savedItems.map((it: any, idx: number) => {
          const qty = Number(it.quantity || 0);
          const price = Number(it.rate ?? it.unitPrice ?? 0);
          const disc = Number(it.discountAmount || 0);
          const gst = Number(it.gstRate ?? it.taxRate ?? 0);
          const taxable = Math.max(0, qty * price - disc);
          return {
            id: it.id || `line-${idx + 1}`,
            productId: `saved-${it.id || idx}`,
            productName: it.product || it.description || it.itemCode || 'Item',
            itemCode: it.itemCode || undefined,
            itemId: it.itemId || null,
            uomCode: it.uom || null,
            socNumber: it.socNumber || null,
            quantity: qty,
            price,
            discount: disc,
            gstRate: gst,
            lineTotal: Math.round(taxable * (1 + gst / 100) * 100) / 100,
            locked: true,
          };
        }),
      );
    } else {
      setCreateLines([
        {
          id: `line-${Date.now()}`,
          productId: DEFAULT_PRODUCTS[0].id,
          productName: DEFAULT_PRODUCTS[0].name,
          itemCode: DEFAULT_PRODUCTS[0].code,
          quantity: 1,
          price: Number(record.subtotal) || Number(record.totalAmount) || 0,
          discount: 0,
          gstRate: getDefaultSalesTaxRate(),
          lineTotal: Number(record.totalAmount) || 0,
        },
      ]);
    }
    setViewMode('edit');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleClearForm = () => {
    setCreateCustomerId(customers[0]?.id);
    setCreateDocType('invoice');
    setCreateDate(dayjs());
    setCreateDueDate(dayjs().add(30, 'day'));
    setCreatePaymentTerms(getDefaultCustomerPaymentTerm());
    setCreateReference('');
    setCreateOverallDiscount(0);
    setCreateShipping(0);
    setCreateNotes('');
    setCreateLines([
      {
        id: `line-${Date.now()}`,
        productId: DEFAULT_PRODUCTS[0].id,
        productName: DEFAULT_PRODUCTS[0].name,
        itemCode: DEFAULT_PRODUCTS[0].code,
        quantity: 1,
        price: DEFAULT_PRODUCTS[0].price,
        discount: 0,
        gstRate: getDefaultSalesTaxRate(),
        lineTotal: Math.round(DEFAULT_PRODUCTS[0].price * 1.18),
      },
    ]);
    message.info('Form cleared');
  };

  const handleAddLine = () => {
    const nextProd = DEFAULT_PRODUCTS[createLines.length % DEFAULT_PRODUCTS.length];
    const newLine: CreateInvoiceLineItem = {
      id: `line-${Date.now()}-${Math.random()}`,
      productId: nextProd.id,
      productName: nextProd.name,
      itemCode: nextProd.code,
      quantity: 1,
      price: nextProd.price,
      discount: 0,
      gstRate: getDefaultSalesTaxRate(),
      lineTotal: Math.round(nextProd.price * 1.18),
    };
    setCreateLines(prev => [...prev, newLine]);
  };

  const handleRemoveLine = (id: string) => {
    if (createLines.length <= 1) {
      message.warning('At least one item line is required');
      return;
    }
    setCreateLines(prev => prev.filter(l => l.id !== id));
  };

  const handleProductSelect = (lineId: string, productId: string) => {
    const prod = DEFAULT_PRODUCTS.find(p => p.id === productId);
    if (!prod) return;
    setCreateLines(lines => lines.map(line => {
      if (line.id !== lineId) return line;
      const price = prod.price;
      const qty = line.quantity || 1;
      const disc = line.discount || 0;
      const gst = line.gstRate ?? 18;
      const taxable = Math.max(0, (qty * price) - disc);
      const lineTotal = Math.round(taxable * (1 + gst / 100));
      return {
        ...line,
        productId: prod.id,
        productName: prod.name,
        itemCode: prod.code,
        price,
        lineTotal,
      };
    }));
  };

  const handleLineFieldChange = (lineId: string, field: 'quantity' | 'price' | 'discount' | 'gstRate', val: number) => {
    setCreateLines(lines => lines.map(line => {
      if (line.id !== lineId) return line;
      const updated = { ...line, [field]: Number(val || 0) };
      const qty = field === 'quantity' ? Number(val || 0) : line.quantity;
      const price = field === 'price' ? Number(val || 0) : line.price;
      const disc = field === 'discount' ? Number(val || 0) : line.discount;
      const gst = field === 'gstRate' ? Number(val || 0) : line.gstRate;
      const taxable = Math.max(0, (qty * price) - disc);
      updated.lineTotal = Math.round(taxable * (1 + gst / 100) * 100) / 100;
      return updated;
    }));
  };

  const scanInvoiceItem = useItemScan<{
    id: string; itemCode: string; name: string; sellingPrice?: number;
  }>({
    scope: [viewMode, editingItem?.id, isOverrideEditing].join(':'),
    catalog: DEFAULT_PRODUCTS.map(p => ({ id: p.id, itemCode: p.code, name: p.name, sellingPrice: p.price })),
    warn: text => message.warning(text),
    accept: item => {
      if (viewMode === 'list' || isOverrideEditing) return;
      const price = Number(item.sellingPrice || 0);
      const gstRate = getDefaultSalesTaxRate();
      const newLine: CreateInvoiceLineItem = {
        id: 'line-' + Date.now(), productId: item.id, productName: item.name, itemCode: item.itemCode,
        quantity: 1, price, discount: 0, gstRate,
        lineTotal: Math.round(price * (1 + gstRate / 100) * 100) / 100,
      };
      setCreateLines(prev => [...prev, newLine]);
      message.success('Scanned ' + item.name + ' [' + item.itemCode + ']');
    },
  });

  const handleViewDetail = async (record: SalesInvoice) => {
    try {
      const response = await apiService.get<any>(`/sales/invoices/${record.id}`);
      const itemData = response?.data || response || record;
      setDetailItem(itemData);
      setDetailVisible(true);
    } catch {
      setDetailItem(record);
      setDetailVisible(true);
    }
  };

  // Opened from a Delivery Note ("View Invoice"): show that invoice's details once.
  useEffect(() => {
    const invoiceId = (location.state as { openInvoiceId?: string } | null)?.openInvoiceId;
    if (!invoiceId || consumedOpenInvoiceKey.current === location.key) return;
    consumedOpenInvoiceKey.current = location.key;
    navigate(location.pathname + location.search, { replace: true, state: null });
    apiService
      .get<any>(`/sales/invoices/${invoiceId}`)
      .then((response) => {
        setDetailItem(response?.data || response);
        setDetailVisible(true);
      })
      .catch(() => message.error('Failed to open the linked invoice'));
  }, [location, navigate, message]);

  const handlePrintFormalInvoice = async (record?: any) => {
    const target = record || detailItem;
    if (!target) return;
    try {
      const response = await apiService.get<any>(`/sales/invoices/${target.id}`);
      const fullItem = response?.data || response || target;
      setPrintInvoiceItem(fullItem);
      printInvoiceDocument(fullItem);
    } catch {
      setPrintInvoiceItem(target);
      printInvoiceDocument(target);
    }
  };

  const handleSubmitForm = (postToLedger: boolean = false) => {
    if (!createCustomerId) {
      message.error('Please select a customer');
      return;
    }
    if (createLines.length === 0) {
      message.error('Please add at least one line item');
      return;
    }
    setPendingPostToLedger(postToLedger);
    setConfirmInvoiceVisible(true);
  };

  const executeInvoiceSave = async (postToLedger: boolean) => {
    setConfirmInvoiceVisible(false);
    setSaveResultOpen(true);
    setSaveResultPhase('loading');
    setSaveResultError(undefined);

    const isEdit = Boolean(editingItem);
    const customerObj = customers.find(c => c.id === createCustomerId);
    const custName = customerObj?.name || 'Customer';

    const payload = {
      customerId: createCustomerId,
      documentType: createDocType,
      invoiceDate: createDate ? createDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
      dueDate: createDueDate ? createDueDate.format('YYYY-MM-DD') : undefined,
      paymentTerms: createPaymentTerms,
      notes: createNotes || (createReference ? `Ref: ${createReference}` : undefined),
      subtotal: calculatedSubtotal,
      discountAmount: calculatedTotalDiscount,
      taxAmount: calculatedTaxAmount,
      totalAmount: calculatedGrandTotal,
      lines: createLines.map((l) => {
        const taxable = Math.max(0, Number(l.quantity || 0) * Number(l.price || 0) - Number(l.discount || 0));
        const ratePct = Number(l.gstRate || 0);
        const taxAmt = Math.round(((taxable * ratePct) / 100) * 100) / 100;
        return {
          ...(l.locked
            ? { id: l.id, itemId: l.itemId || undefined, uomCode: l.uomCode || undefined, socNumber: l.socNumber || undefined }
            : {}),
          itemCode: l.itemCode,
          description: l.productName,
          quantity: Number(l.quantity || 1),
          unitPrice: Number(l.price || 0),
          discountAmount: Number(l.discount || 0),
          taxRate: ratePct,
          taxAmount: taxAmt,
          lineTotal: Number(l.lineTotal || taxable + taxAmt),
        };
      }),
    };

    try {
      let createdInv: any;
      if (isEdit && editingItem) {
        const res = await apiService.patch<any>(`/sales/invoices/${editingItem.id}`, payload);
        createdInv = res?.data || res;
      } else {
        const res = await apiService.post<any>('/sales/invoices', payload);
        createdInv = res?.data || res;
        if (postToLedger && createdInv?.id) {
          try {
            await apiService.patch(`/sales/invoices/${createdInv.id}/post`, {});
          } catch {
            // Ledger posting fallback
          }
        }
      }

      setSaveResultPhase('success');
      setSaveResultSuccessTitle(
        isEdit
          ? 'Invoice Updated Successfully'
          : postToLedger
          ? 'Invoice Created & Posted to Ledger'
          : 'Invoice Draft Created Successfully'
      );
      setSaveResultData({
        title: isEdit ? 'Invoice Updated Successfully' : 'Invoice Created Successfully',
        message: postToLedger
          ? `Invoice ${createdInv?.invoiceNo || ''} was posted directly to the customer ledger.`
          : `Invoice ${createdInv?.invoiceNo || ''} has been safely saved.`,
        recordType: 'Invoice No',
        recordCode: createdInv?.invoiceNo || editingItem?.invoiceNo || 'INV-SALES',
        recordName: custName,
        tags: [
          { label: `PKR ${formatDecimal(calculatedGrandTotal)}`, color: 'green' },
          { label: postToLedger ? 'POSTED' : 'DRAFT', color: postToLedger ? 'blue' : 'default' },
        ],
      });
      setViewMode('list');
      triggerTabRefresh('/sales/deliveries');
      triggerTabRefresh('/dashboard');
      fetchData(page, pageSize);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to save invoice';
      setSaveResultPhase('error');
      setSaveResultError(Array.isArray(msg) ? msg.join(', ') : msg);
      setSaveResultRetry(() => () => executeInvoiceSave(postToLedger));
    }
  };

  const handleExecuteDeleteInvoice = async (record: SalesInvoice) => {
    setSaveResultOpen(true);
    setSaveResultPhase('loading');
    setSaveResultError(undefined);

    try {
      await apiService.delete(`/sales/invoices/${record.id}`);
      setSaveResultPhase('success');
      setSaveResultSuccessTitle('Invoice Deleted Successfully');
      setSaveResultData({
        title: 'Invoice Deleted Successfully',
        message: `Invoice ${record.invoiceNo} has been deleted.`,
        recordType: 'Invoice No',
        recordCode: record.invoiceNo,
        recordName: getCustomerDisplayName(record),
        tags: [{ label: 'DELETED', color: 'red' }],
      });
      triggerTabRefresh('/sales/deliveries');
      triggerTabRefresh('/dashboard');
      fetchData(page, pageSize);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to delete invoice';
      setSaveResultPhase('error');
      setSaveResultError(Array.isArray(msg) ? msg.join(', ') : msg);
      setSaveResultRetry(() => () => handleExecuteDeleteInvoice(record));
    }
  };

  // Post Invoice to Customer Ledger
  const handlePostInvoice = async (record: SalesInvoice) => {
    setSaveResultOpen(true);
    setSaveResultPhase('loading');
    setSaveResultError(undefined);

    try {
      await apiService.patch(`/sales/invoices/${record.id}/post`, {});
      setSaveResultPhase('success');
      setSaveResultSuccessTitle('Invoice Posted to Ledger Successfully');
      setSaveResultData({
        title: 'Invoice Posted to Ledger Successfully',
        message: `Invoice ${record.invoiceNo} has been posted. Customer account has been debited.`,
        recordType: 'Invoice No',
        recordCode: record.invoiceNo,
        recordName: getCustomerDisplayName(record),
        tags: [
          { label: 'POSTED', color: 'blue' },
          { label: `PKR ${formatDecimal(record.totalAmount)}`, color: 'green' },
        ],
      });
      triggerTabRefresh('/sales/deliveries');
      triggerTabRefresh('/dashboard');
      fetchData(page, pageSize);
      if (detailVisible) {
        handleViewDetail(record);
      }
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to post invoice';
      setSaveResultPhase('error');
      setSaveResultError(Array.isArray(msg) ? msg.join(', ') : msg);
      setSaveResultRetry(() => () => handlePostInvoice(record));
    }
  };

  // Record Payment
  const handleRecordPayment = async (record: SalesInvoice) => {
    setPaymentInvoice(record);
    const bal = Number(record.balance ?? (Number(record.totalAmount || 0) - Number(record.paidAmount || 0)));
    setPaymentAmount(bal);
    setPaymentMode('BANK_TRANSFER');
    setPaymentBankAccountId(undefined);
    setPaymentBankName('');
    setPaymentChequeNumber('');
    setPaymentChequeDate(null);
    setPaymentClearanceStatus('CLEARED');
    setPaymentDate(dayjs());
    setPaymentReferenceNo('');
    setPaymentNotes('');
    setPaymentVisible(true);
    if (bankAccounts.length === 0) {
      try {
        const res = await apiService.get<any>('/sales/receipts/bank-accounts');
        setBankAccounts(res?.data || []);
      } catch { /* ignore */ }
    }
  };

  const handlePaymentSubmit = async () => {
    if (!paymentInvoice) return;
    if (paymentAmount <= 0) {
      message.error('Payment amount must be greater than 0');
      return;
    }
    setPaymentSubmitting(true);
    try {
      const res = await apiService.patch<any>(`/sales/invoices/${paymentInvoice.id}/record-payment`, {
        paidAmount: paymentAmount,
        paymentMode,
        bankAccountId: paymentBankAccountId || undefined,
        bankName: paymentBankName || undefined,
        chequeNumber: paymentChequeNumber || undefined,
        chequeDate: paymentChequeDate ? paymentChequeDate.format('YYYY-MM-DD') : undefined,
        clearanceStatus: paymentMode === 'CHEQUE' ? paymentClearanceStatus : 'CLEARED',
        receiptDate: paymentDate ? paymentDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
        referenceNo: paymentReferenceNo || undefined,
        notes: paymentNotes || undefined,
      });
      const receipt = res?.receipt || res?.data?.receipt;
      message.success(
        receipt?.receiptNumber
          ? `Payment of Rs ${formatDecimal(paymentAmount)} recorded (${receipt.receiptNumber})`
          : `Payment of Rs ${formatDecimal(paymentAmount)} recorded successfully`,
      );
      setPaymentVisible(false);
      if (receipt) {
        printPaymentReceiptVoucher(receipt);
      }
      triggerTabRefresh('/sales/receipts');
      triggerTabRefresh('/customers');
      triggerTabRefresh('/dashboard');
      fetchData(page, pageSize);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to record payment';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setPaymentSubmitting(false);
    }
  };

  // WhatsApp share (routes through centralized Settings -> WhatsApp Messages templates)
  const handleWhatsApp = (record: SalesInvoice, mode?: 'share' | 'reminder') => {
    const custName = getCustomerDisplayName(record);
    const isQuotation =
      record.documentType === 'quotation' || record.invoiceNo?.toUpperCase().startsWith('QUO');
    const balanceVal = Number(record.balance ?? record.totalAmount ?? 0);
    const templateCode = isQuotation
      ? '[QUO-SHARE]'
      : mode === 'reminder'
        ? '[INV-REMIND]'
        : '[INV-SHARE]';

    const itemLines = Array.isArray((record as any).items) && (record as any).items.length > 0
      ? [
          '*Line Items:*',
          ...(record as any).items.slice(0, 6).map((it: any, idx: number) => {
            const name = it.description || it.item?.name || it.itemName || `Item ${idx + 1}`;
            const qty = formatDecimal(Number(it.quantity || 0));
            // Same unit the challan prints; fall back to the "(12 Coils × 250 M)" breakdown in the description.
            const descUom = String(name).match(/×\s*[\d.,]+\s*([A-Za-z]+)\s*\)/)?.[1] || '';
            const uom =
              it.uom?.code ||
              it.uomCode ||
              (typeof it.uom === 'string' ? it.uom : '') ||
              it.unit ||
              it.item?.salesUom?.code ||
              it.item?.baseUom?.code ||
              descUom ||
              '';
            return `• ${name}: ${qty}${uom ? ` ${uom}` : ''}`;
          }),
        ].join('\n')
      : '';

    const rawPhone = (record as any)?.customer?.phone || (record as any)?.customerPhone || '';
    openWhatsAppWithTemplate(
      templateCode,
      {
        customer: custName,
        company: getCompanyName(),
        doc_no: record.invoiceNo || '',
        soc_no: record.socNumber || record.salesOrder?.orderNumber || '—',
        amount: `Rs ${formatDecimal(record.totalAmount)}`,
        balance: `Rs ${formatDecimal(balanceVal)}`,
        due_date: record.dueDate || 'Immediate',
        date: record.invoiceDate || dayjs().format('YYYY-MM-DD'),
        items: itemLines,
        link: typeof window !== 'undefined' ? window.location.origin : '',
      },
      rawPhone,
    );
  };

  // Email invoice
  const handleEmail = (record: SalesInvoice) => {
    const custName = getCustomerDisplayName(record);
    const subject = `Invoice ${record.invoiceNo} from ${getCompanyName()}`;
    const body = `Dear ${custName},\n\nPlease find the details for invoice ${record.invoiceNo}.\nAmount: Rs ${formatDecimal(record.totalAmount)}\nDue Date: ${record.dueDate || 'Immediate'}\n\nThank you for your business.\n${getCompanyName()}`;
    const mailto = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.location.href = mailto;
  };

  // Cancel invoice
  const handleCancelInvoice = async (record: SalesInvoice) => {
    try {
      await apiService.patch(`/sales/invoices/${record.id}`, { status: 'Cancelled' });
      message.success(`Invoice ${record.invoiceNo} marked as Cancelled`);
      triggerTabRefresh('/sales/deliveries');
      triggerTabRefresh('/customers');
      triggerTabRefresh('/dashboard');
      fetchData(page, pageSize);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to cancel invoice';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    }
  };

  // Mandatory Pre-Action Confirmation Dialog trigger
  const requestActionConfirmation = (record: SalesInvoice, actionKey: InvoiceActionKey) => {
    setActionConfirm({
      visible: true,
      meta: getInvoiceActionMeta(actionKey, record),
      record,
      submitting: false,
    });
  };

  const closeActionConfirmation = () => {
    setActionConfirm({
      visible: false,
      meta: null,
      record: null,
      submitting: false,
    });
  };

  const executeConfirmedAction = async () => {
    const targetRecord = actionConfirm.record;
    const actionKey = actionConfirm.meta?.actionKey;
    if (!targetRecord || !actionKey) return;

    setActionConfirm((prev) => ({ ...prev, submitting: true }));
    try {
      switch (actionKey) {
        case 'view':
          closeActionConfirmation();
          await handleViewDetail(targetRecord);
          break;
        case 'print':
          closeActionConfirmation();
          await handlePrintFormalInvoice(targetRecord);
          break;
        case 'post':
          closeActionConfirmation();
          await handlePostInvoice(targetRecord);
          break;
        case 'payment':
          closeActionConfirmation();
          await handleRecordPayment(targetRecord);
          break;
        case 'email':
          closeActionConfirmation();
          handleEmail(targetRecord);
          break;
        case 'whatsapp':
          closeActionConfirmation();
          handleWhatsApp(targetRecord);
          break;
        case 'edit':
          closeActionConfirmation();
          handleEdit(targetRecord);
          break;
        case 'cancel':
          await handleCancelInvoice(targetRecord);
          closeActionConfirmation();
          break;
        case 'delete':
          closeActionConfirmation();
          await handleExecuteDeleteInvoice(targetRecord);
          break;
      }
    } catch {
      setActionConfirm((prev) => ({ ...prev, submitting: false }));
    }
  };

  // Pixel-Perfect Columns mirroring the reference screenshot
  const columns: ColumnsType<SalesInvoice> = [
    {
      title: 'Document',
      key: 'document',
      width: 280,
      render: (_, record) => {
        const type = record.documentType || (record.invoiceNo?.startsWith('QUO') ? 'quotation' : 'Tax Invoice');
        const dnNo = record.deliveryNumber || record.relatedDelivery?.deliveryNumber;
        const gpNo = record.gatePassNumber || record.relatedDelivery?.gatePassNumber;
        const socNo = record.socNumber || record.salesOrder?.orderNumber;
        return (
          <div className="inv-doc-cell">
            <div
              className="inv-doc-code"
              style={{ cursor: 'pointer', color: token.colorPrimary }}
              onClick={() => handleViewDetail(record)}
            >
              {record.invoiceNo}
            </div>
            <div className="inv-sub-row" style={{ flexWrap: 'wrap', gap: 4 }}>
              <span className="badge-inv-type">
                <FileTextOutlined style={{ marginRight: 3 }} /> {type}
              </span>
              {dnNo && (
                <Tag color="cyan" style={{ margin: 0, fontWeight: 700, fontSize: 10.5, fontFamily: 'monospace' }}>
                  DN: {dnNo}
                </Tag>
              )}
              {gpNo && (
                <Tag color="geekblue" icon={<SafetyCertificateOutlined />} style={{ margin: 0, fontWeight: 700, fontSize: 10.5, fontFamily: 'monospace' }}>
                  {gpNo}
                </Tag>
              )}
              {socNo && (
                <Tag color="purple" icon={<BranchesOutlined />} style={{ margin: 0, fontWeight: 700, fontSize: 10.5, fontFamily: 'monospace' }}>
                  {socNo}
                </Tag>
              )}
            </div>
            <div className="inv-sub-row" style={{ alignItems: 'flex-start', marginTop: 2 }}>
              <span className="badge-inv-customer" style={{ flexShrink: 0 }}>
                <UserOutlined style={{ marginRight: 3 }} /> Customer
              </span>
              {renderStackedCustomer(record)}
            </div>
          </div>
        );
      },
    },
    {
      title: 'Dates',
      key: 'dates',
      width: 230,
      render: (_, record) => {
        const balance = Number(record.balance ?? (Number(record.totalAmount || 0) - Number(record.paidAmount || 0)));
        const isOverdue = record.dueDate && dayjs(record.dueDate).isBefore(dayjs(), 'day') && balance > 0;
        const divName = record.divisionName || record.salesOrder?.division?.name;
        return (
          <div className="inv-doc-cell">
            {divName && (
              <div className="inv-sub-row">
                <Tag color="blue" icon={<ApartmentOutlined />} style={{ margin: 0, fontWeight: 700, fontSize: 10.5 }}>
                  {divName}
                </Tag>
              </div>
            )}
            <div className="inv-sub-row">
              <span className="badge-inv-date">
                <CalendarOutlined style={{ marginRight: 3 }} /> Invoice
              </span>
              <span className="inv-sub-val">{record.invoiceDate ? dayjs(record.invoiceDate).format('DD-MMM-YYYY') : '-'}</span>
            </div>
            <div className="inv-sub-row">
              <span className="badge-inv-due">
                <ClockCircleOutlined style={{ marginRight: 3 }} /> Due
              </span>
              <span className="inv-sub-val" style={{ color: isOverdue ? '#dc2626' : undefined, fontWeight: isOverdue ? 700 : 600 }}>
                {record.dueDate ? dayjs(record.dueDate).format('DD-MMM-YYYY') : 'Immediate'}
                {isOverdue && <span style={{ color: '#dc2626', marginLeft: 4 }}>▲</span>}
              </span>
            </div>
            <div className="inv-sub-row">
              <span className="badge-inv-terms">
                Terms
              </span>
              <span className="inv-sub-val">{record.paymentTerms || record.customer?.paymentTerms || 'Cash / Immediate'}</span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Amounts',
      key: 'amounts',
      width: 220,
      render: (_, record) => {
        const sub = Number(record.subtotal || 0);
        const tax = Number(record.taxAmount || 0);
        const pct = sub > 0 && tax > 0 ? Math.round((tax / sub) * 100) : 0;
        return (
          <div className="inv-doc-cell">
            <div className="inv-sub-row">
              <span className="badge-inv-subtotal">
                <UnorderedListOutlined style={{ marginRight: 3 }} /> Subtotal
              </span>
              <span className="inv-sub-val">Rs {formatDecimal(sub || record.totalAmount || 0)}</span>
            </div>
            <div className="inv-sub-row">
              <span className="badge-inv-tax">
                <PercentageOutlined style={{ marginRight: 3 }} /> {pct > 0 ? `Tax (${pct}%)` : 'Tax'}
              </span>
              <span className="inv-sub-val">Rs {formatDecimal(tax)}</span>
            </div>
            <div className="inv-sub-row">
              <span className="badge-inv-total">
                <DollarOutlined style={{ marginRight: 3 }} /> Total
              </span>
              <span className="inv-sub-val" style={{ fontWeight: 800 }}>Rs {formatDecimal(record.totalAmount || 0)}</span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Payment',
      key: 'payment',
      width: 200,
      render: (_, record) => {
        const balance = Number(record.balance ?? (Number(record.totalAmount || 0) - Number(record.paidAmount || 0)));
        return (
          <div className="inv-doc-cell">
            <div className="inv-sub-row">
              <span className="badge-inv-paid">
                <CheckCircleOutlined style={{ marginRight: 3 }} /> Paid
              </span>
              <span className="inv-sub-val" style={{ color: '#16a34a' }}>Rs {formatDecimal(record.paidAmount || 0)}</span>
            </div>
            <div className="inv-sub-row">
              <span className="badge-inv-balance">
                <WalletOutlined style={{ marginRight: 3 }} /> Balance
              </span>
              <span className="inv-sub-val" style={{ color: balance > 0 ? '#dc2626' : '#16a34a', fontWeight: 700 }}>
                Rs {formatDecimal(balance)}
              </span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      align: 'center',
      width: 135,
      render: (status: string) => {
        const st = status || 'Pending';
        const lower = st.toLowerCase();
        const label = lower === 'pending' ? 'Pending Verification' : st;
        return <span className={`status-pill status-${lower}`}>{label}</span>;
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      align: 'center',
      width: 260,
      render: (_, record) => {
        const lowerStatus = String(record.status || 'pending').toLowerCase();
        const canApprovePost = lowerStatus === 'pending' || lowerStatus === 'draft';
        return (
          <div className="inv-actions-group">
            <Tooltip title="View / Verify Invoice">
              <button
                type="button"
                className="inv-action-btn inv-btn-view"
                onClick={() => requestActionConfirmation(record, 'view')}
              >
                <EyeOutlined />
              </button>
            </Tooltip>
            {canPrint && (
              <Tooltip title="Print Tax Invoice">
                <button
                  type="button"
                  className="inv-action-btn inv-btn-print"
                  onClick={() => requestActionConfirmation(record, 'print')}
                >
                  <PrinterOutlined />
                </button>
              </Tooltip>
            )}
            {canApprovePost && canPost && (
              <Tooltip title="Approve / Post to Customer Ledger">
                <button
                  type="button"
                  className="inv-action-btn"
                  style={{ backgroundColor: '#16a34a', color: '#fff' }}
                  onClick={() => requestActionConfirmation(record, 'post')}
                >
                  <CheckCircleOutlined />
                </button>
              </Tooltip>
            )}
            {canRecordPayment && (
              <Tooltip title="Record Payment">
                <button
                  type="button"
                  className="inv-action-btn inv-btn-pay"
                  onClick={() => requestActionConfirmation(record, 'payment')}
                  disabled={lowerStatus === 'paid' || lowerStatus === 'cancelled'}
                >
                  <DollarOutlined />
                </button>
              </Tooltip>
            )}
            <Tooltip title="Email Invoice">
              <button
                type="button"
                className="inv-action-btn inv-btn-email"
                onClick={() => requestActionConfirmation(record, 'email')}
              >
                <MailOutlined />
              </button>
            </Tooltip>
            <Tooltip title="Share Invoice via WhatsApp">
              <button
                type="button"
                className="inv-action-btn inv-btn-wa"
                onClick={() => requestActionConfirmation(record, 'whatsapp')}
              >
                <WhatsAppOutlined />
              </button>
            </Tooltip>
            {Number(record.balance ?? record.totalAmount ?? 0) > 0 && lowerStatus !== 'cancelled' && (
              <Tooltip title="Send Payment Reminder via WhatsApp">
                <button
                  type="button"
                  className="inv-action-btn inv-btn-wa"
                  style={{ opacity: 0.9 }}
                  onClick={() => handleWhatsApp(record, 'reminder')}
                >
                  <BellOutlined />
                </button>
              </Tooltip>
            )}
            {canUpdate && (
              <Tooltip title={!canApprovePost && isAdmin ? 'Admin Override Edit' : 'Edit Invoice'}>
                <button
                  type="button"
                  className="inv-action-btn inv-btn-edit"
                  onClick={() => requestActionConfirmation(record, 'edit')}
                  disabled={!canApprovePost && !(isAdmin && lowerStatus !== 'cancelled')}
                >
                  <EditOutlined />
                </button>
              </Tooltip>
            )}
            {canUpdate && canApprovePost && (
              <Tooltip title="Cancel Invoice">
                <button
                  type="button"
                  className="inv-action-btn inv-btn-cancel"
                  onClick={() => requestActionConfirmation(record, 'cancel')}
                >
                  <StopOutlined />
                </button>
              </Tooltip>
            )}
            {canDelete && (
              <Tooltip title="Delete Invoice">
                <button
                  type="button"
                  className="inv-action-btn inv-btn-delete"
                  onClick={() => requestActionConfirmation(record, 'delete')}
                  disabled={!canApprovePost && lowerStatus !== 'cancelled'}
                >
                  <DeleteOutlined />
                </button>
              </Tooltip>
            )}
            {(() => {
              const no = record.invoiceNo || 'invoice';
              const base = `/sales/invoices/${record.id}`;
              const acts = [] as React.ComponentProps<typeof ArAdminActions>['actions'];
              if (!canApprovePost && lowerStatus !== 'cancelled') {
                acts.push({
                  key: 'cancel', label: 'Cancel & Reverse Invoice', method: 'patch', path: `${base}/admin-cancel`,
                  danger: true, supportsForce: true,
                  title: `Cancel and reverse invoice ${no}?`, okText: 'Cancel Invoice',
                  description: 'The revenue, tax and receivable GL journal is reversed and an offsetting entry is posted to the customer ledger. If payments or credit notes exist you will be asked to confirm a forced cascade reversal.',
                  success: `Invoice ${no} cancelled and reversed.`,
                });
                acts.push({
                  key: 'delete', label: 'Reverse & Delete Invoice', method: 'delete', path: base,
                  danger: true, supportsForce: true,
                  title: `Reverse and delete invoice ${no}?`, okText: 'Delete Invoice',
                  description: 'The invoice is fully reversed (GL and customer ledger) and moved to the Recycle Bin. If payments or credit notes exist you will be asked to confirm a forced cascade reversal.',
                  success: `Invoice ${no} reversed and moved to the Recycle Bin.`,
                });
              }
              if (lowerStatus === 'cancelled') {
                acts.push({
                  key: 'reopen', label: 'Reopen Invoice', method: 'patch', path: `${base}/reopen`,
                  title: `Reopen invoice ${no}?`, okText: 'Reopen Invoice',
                  description: 'An invoice that had been posted is posted again to the GL and the customer ledger. An unposted invoice returns to Pending.',
                  success: `Invoice ${no} reopened.`,
                });
              }
              return (
                <ArAdminActions
                  documentLabel="Invoice"
                  code={no}
                  actions={acts}
                  onDone={() => {
                    triggerTabRefresh('/customers');
                    triggerTabRefresh('/dashboard');
                    fetchData(page, pageSize);
                  }}
                />
              );
            })()}
          </div>
        );
      },
    },
  ];

  const { visibleColumns, selectorProps } = useColumnVisibility('pwi_cols_sales_invoices', columns);

  // Pagination calculation
  const totalEntries = total > 0 ? total : displayedInvoices.length;
  const startEntry = totalEntries === 0 ? 0 : (page - 1) * pageSize + 1;
  const endEntry = Math.min(page * pageSize, totalEntries);
  const totalPages = Math.ceil(totalEntries / pageSize) || 1;

  return (
    <div className="inv-page-container">
      {/* 2027 EXECUTIVE CREATION & EDITING WORKSPACE (Matching User Screenshots 2, 3, 4) */}
      {viewMode !== 'list' ? (
        <div className="create-inv-workspace">
          {/* Top Bar matching user screenshots 2, 3, 4 */}
          <div className="create-inv-top-bar">
            <div className="create-inv-header-title">
              <div className="create-inv-header-title-text">
                <ThunderboltOutlined style={{ color: '#10b981' }} />
                <span>{viewMode === 'edit' ? `Edit Invoice: ${editingItem?.invoiceNo}` : 'Create Invoice'}</span>
              </div>
              <div className="create-inv-breadcrumb">
                Home / Sales / Invoices / {viewMode === 'edit' ? 'Edit' : 'Create'}
              </div>
            </div>
            <div className="create-inv-top-actions">
              <Button
                className="btn-top-action"
                icon={<UnorderedListOutlined />}
                onClick={() => setViewMode('list')}
              >
                All Invoices
              </Button>
              <Button
                className="btn-top-action"
                icon={<ClearOutlined />}
                onClick={handleClearForm}
              >
                Clear Form
              </Button>
            </div>
          </div>

          {/* Form Card Title */}
          <div className="create-inv-card-title">
            <FileTextOutlined style={{ color: token.colorPrimary }} />
            <span>{viewMode === 'edit' ? `Invoice #${editingItem?.invoiceNo}` : 'New Invoice'}</span>
          </div>

          {viewMode === 'edit' &&
            editingItem &&
            !['pending', 'draft'].includes(String(editingItem.status || '').toLowerCase()) && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 14 }}
                message="Admin Override Mode"
                description={
                  <AdminOverrideNotice
                    status={editingItem.status}
                    restriction="Items and quantities are fixed because they must match the delivered goods; prices, discounts, GST and dates can be changed. The total cannot go below the amount already paid. When the total changes, the customer ledger entry is restated and a GL adjustment journal is posted."
                  />
                }
              />
            )}

          {/* 2-Column Responsive Field Grid */}
          <div className="create-inv-grid">
            {/* Field 1: Document Type */}
            <div className="create-inv-field">
              <label className="create-inv-label required">
                <FileTextOutlined style={{ color: '#10b981' }} /> Document Type
              </label>
              <Select
                value={createDocType}
                onChange={(val) => setCreateDocType(val)}
                style={{ width: '100%' }}
                options={[
                  { value: 'invoice', label: 'Invoice' },
                  { value: 'proforma', label: 'Proforma' },
                  { value: 'quotation', label: 'Quotation' },
                ]}
              />
            </div>

            {/* Field 2: Customer */}
            <div className="create-inv-field">
              <label className="create-inv-label required">
                <UserOutlined style={{ color: '#10b981' }} /> Customer
              </label>
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="Search or select customer..."
                value={createCustomerId}
                onChange={(val) => setCreateCustomerId(val)}
                style={{ width: '100%' }}
                options={customers.map(c => ({
                  value: c.id,
                  label: `${c.customerCode ? `[${c.customerCode}] ` : ''}${c.name}`,
                }))}
              />
            </div>

            {/* Field 3: Date */}
            <div className="create-inv-field">
              <label className="create-inv-label required">
                <CalendarOutlined style={{ color: '#10b981' }} /> Date
              </label>
              <DatePicker
                style={{ width: '100%' }}
                value={createDate}
                onChange={(d) => setCreateDate(d)}
                format="YYYY-MM-DD"
              />
            </div>

            {/* Field 4: Due Date */}
            <div className="create-inv-field">
              <label className="create-inv-label">
                <ClockCircleOutlined style={{ color: '#10b981' }} /> Due Date
              </label>
              <DatePicker
                style={{ width: '100%' }}
                value={createDueDate}
                onChange={(d) => setCreateDueDate(d)}
                format="YYYY-MM-DD"
                placeholder="mm/dd/yyyy"
              />
            </div>

            {/* Field 5: Payment Terms */}
            <div className="create-inv-field">
              <label className="create-inv-label">
                <WalletOutlined style={{ color: '#10b981' }} /> Payment Terms
              </label>
              <Select
                value={createPaymentTerms}
                onChange={(val) => setCreatePaymentTerms(val)}
                style={{ width: '100%' }}
                options={getPaymentTermOptions(createPaymentTerms)}
              />
            </div>

            {/* Field 6: Reference */}
            <div className="create-inv-field">
              <label className="create-inv-label">
                <BranchesOutlined style={{ color: '#10b981' }} /> # Reference / Originating SOC
              </label>
              <Input
                placeholder="e.g. SOC-2026-0004 or PO-8891"
                value={createReference}
                onChange={(e) => setCreateReference(e.target.value)}
              />
            </div>
          </div>

          {/* Smart Informational Banners (Matching Screenshots 3 & 4) */}
          {selectedCustomerBalance > 0 && (
            <div className="inv-form-banner banner-warning">
              <span>⚖️</span>
              <span>
                Previous balance: <strong>Rs {formatDecimal(selectedCustomerBalance)}</strong> still outstanding before this bill.
              </span>
            </div>
          )}

          <div className="inv-form-banner banner-info">
            <span>ℹ️</span>
            <span>
              {createDocType === 'invoice'
                ? 'An invoice deducts stock and posts to the ledger as a receivable.'
                : createDocType === 'quotation'
                ? 'A quotation reserves nothing — no stock movement and no ledger entry until it is raised as an invoice.'
                : 'A proforma invoice provides estimated charges prior to shipment without creating accounting receivables.'}
            </span>
          </div>

          {/* LINE ITEMS Section */}
          <div className="line-items-section">
            <div className="line-items-section-header">
              <UnorderedListOutlined /> LINE ITEMS
            </div>

            {/* Barcode Quick-Scanner Bar (Matching Screenshots 2, 3, 4) */}
            <div className="inv-barcode-scanner-box">
              <BarcodeOutlined style={{ fontSize: 18, color: '#10b981' }} />
              <input
                placeholder="Scan a QR label or type a SKU / Item Code (press Enter)..."
                value={scanText}
                onChange={(e) => setScanText(e.target.value)}
                disabled={isOverrideEditing}
                onKeyDown={event => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  scanInvoiceItem(event.currentTarget.value);
                  setScanText('');
                }}
              />
              <Button
                size="small"
                icon={<CameraOutlined />}
                disabled={isOverrideEditing}
                onClick={() => setScanCamera(true)}
              >
                Camera
              </Button>
              <Button
                size="small"
                icon={<SoundOutlined />}
                onClick={() => message.info('Scan audio beeper enabled')}
              />
            </div>

            <BarcodeScanner open={scanCamera && !isOverrideEditing} onClose={() => setScanCamera(false)}
              onScan={scanInvoiceItem} title="Scan item barcode or QR code" />

            {/* Line Items Table with High-Contrast Dark Header */}
            <div className="line-items-table-wrapper">
              <table className="line-items-table">
                <thead>
                  <tr>
                    <th style={{ width: '38%' }}>PRODUCT</th>
                    <th style={{ width: '12%', textAlign: 'right' }}>QTY</th>
                    <th style={{ width: '15%', textAlign: 'right' }}>PRICE (Rs)</th>
                    <th style={{ width: '12%', textAlign: 'right' }}>DISCOUNT</th>
                    <th style={{ width: '10%', textAlign: 'center' }}>GST</th>
                    <th style={{ width: '15%', textAlign: 'right' }}>LINE TOTAL</th>
                    <th style={{ width: '6%', textAlign: 'center' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {createLines.map((line) => (
                    <tr key={line.id}>
                      <td>
                        {line.locked ? (
                          <div style={{ fontWeight: 600, color: token.colorText, lineHeight: 1.3 }}>
                            {line.productName}
                            <div style={{ fontSize: 11, color: token.colorTextSecondary, fontWeight: 500 }}>
                              {[line.itemCode, line.uomCode, line.socNumber].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                        ) : (
                          <Select
                            showSearch
                            optionFilterProp="label"
                            style={{ width: '100%' }}
                            value={line.productId}
                            labelRender={({ label }) => label ?? [line.productName, line.itemCode].filter(Boolean).join(' / ')}
                            onChange={(val) => handleProductSelect(line.id, val)}
                            options={DEFAULT_PRODUCTS.map(p => ({
                              value: p.id,
                              label: `${p.name} [${p.code}] (${formatDecimal(p.stock)} ${p.uom})`,
                            }))}
                          />
                        )}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <InputNumber
                          style={{ width: '100%' }}
                          min={0}
                          value={line.quantity}
                          disabled={Boolean(line.locked) && isOverrideEditing}
                          onChange={(v) => handleLineFieldChange(line.id, 'quantity', v ?? 1)}
                        />
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <InputNumber
                          style={{ width: '100%' }}
                          min={0}
                          precision={2}
                          value={line.price}
                          onChange={(v) => handleLineFieldChange(line.id, 'price', v ?? 0)}
                        />
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <InputNumber
                          style={{ width: '100%' }}
                          min={0}
                          precision={2}
                          value={line.discount}
                          onChange={(v) => handleLineFieldChange(line.id, 'discount', v ?? 0)}
                        />
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <Select
                          style={{ width: '100%' }}
                          value={line.gstRate}
                          onChange={(v) => handleLineFieldChange(line.id, 'gstRate', v)}
                          options={[
                            { value: 18, label: '18%' },
                            { value: 0, label: '0% (Exempt)' },
                          ]}
                        />
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: 700, color: token.colorText }}>
                        Rs {formatDecimal(line.lineTotal)}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <Button
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          disabled={isOverrideEditing}
                          onClick={() => handleRemoveLine(line.id)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Add Line Button (Matching user screenshot 2 & 3: slate button with plus) */}
            <button className="btn-add-line-slate" onClick={handleAddLine} disabled={isOverrideEditing}>
              <PlusOutlined /> Add Line
            </button>
          </div>

          {/* Bottom Summary & Notes Grid */}
          <div className="inv-create-bottom-grid">
            <div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 14 }}>
                <div className="create-inv-field">
                  <label className="create-inv-label">
                    <PercentageOutlined style={{ color: '#10b981' }} /> Overall Discount (Rs)
                  </label>
                  <InputNumber
                    style={{ width: '100%' }}
                    min={0}
                    precision={2}
                    value={createOverallDiscount}
                    onChange={(v) => setCreateOverallDiscount(v ?? 0)}
                  />
                </div>
                <div className="create-inv-field">
                  <label className="create-inv-label">
                    <ShopOutlined style={{ color: '#10b981' }} /> Shipping / Freight (Rs)
                  </label>
                  <InputNumber
                    style={{ width: '100%' }}
                    min={0}
                    precision={2}
                    value={createShipping}
                    onChange={(v) => setCreateShipping(v ?? 0)}
                  />
                </div>
              </div>

              <div className="create-inv-field">
                <label className="create-inv-label">
                  <FileTextOutlined style={{ color: '#10b981' }} /> Billing Address / Instructions
                </label>
                <Input.TextArea
                  rows={3}
                  placeholder="Special instructions, gate pass details, delivery transport..."
                  value={createNotes}
                  onChange={(e) => setCreateNotes(e.target.value)}
                />
              </div>
            </div>

            {/* Right Financial Summary Card (Exact match to Screenshots 2 & 4) */}
            <div className="inv-create-summary-card">
              <div className="inv-create-summary-row">
                <span>Subtotal</span>
                <span>Rs {formatDecimal(calculatedSubtotal)}</span>
              </div>
              {calculatedTotalDiscount > 0 && (
                <div className="inv-create-summary-row">
                  <span>Discount</span>
                  <span style={{ color: '#ea580c' }}>- Rs {formatDecimal(calculatedTotalDiscount)}</span>
                </div>
              )}
              <div className="inv-create-summary-row">
                <span>Sales Tax / GST (18%)</span>
                <span>Rs {formatDecimal(calculatedTaxAmount)}</span>
              </div>
              {createShipping > 0 && (
                <div className="inv-create-summary-row">
                  <span>Shipping</span>
                  <span>Rs {formatDecimal(createShipping)}</span>
                </div>
              )}
              <div className="inv-create-summary-row grand-total">
                <span>Grand Total</span>
                <span>Rs {formatDecimal(calculatedGrandTotal)}</span>
              </div>
            </div>
          </div>

          {/* Footer Action Buttons */}
          <div className="inv-create-footer-actions">
            <Button onClick={() => setViewMode('list')}>
              Cancel
            </Button>
            <Button
              icon={<SaveOutlined />}
              onClick={() => handleSubmitForm(false)}
            >
              Save as Draft
            </Button>
            <Button
              type="primary"
              style={{ backgroundColor: '#10b981', borderColor: '#10b981' }}
              icon={<CheckCircleOutlined />}
              onClick={() => handleSubmitForm(true)}
            >
              Save Invoice & Post to Ledger
            </Button>
          </div>
        </div>
      ) : (
        /* Main Card */
        <div className="inv-main-card">
          {/* Card Header Title */}
          <div className="inv-card-header">
            <FileTextOutlined className="inv-card-header-icon" />
            <h2 className="inv-card-header-title">Invoices</h2>
          </div>

          {/* Process Chevron Ribbon (Reference Image) */}
          <div className="inv-chevron-ribbon">
            <div
              className={`inv-chevron-item chev-all ${activeChevron === 'ALL' ? 'active' : ''}`}
              onClick={() => { setActiveChevron('ALL'); setPage(1); }}
            >
              ALL ({chevronCounts.all})
            </div>
            <div
              className={`inv-chevron-item chev-pending ${activeChevron === 'PENDING' ? 'active' : ''}`}
              onClick={() => { setActiveChevron('PENDING'); setPage(1); }}
            >
              PENDING ({chevronCounts.pending})
            </div>
            <div
              className={`inv-chevron-item chev-partial ${activeChevron === 'PARTIAL' ? 'active' : ''}`}
              onClick={() => { setActiveChevron('PARTIAL'); setPage(1); }}
            >
              PARTIAL ({chevronCounts.partial})
            </div>
            <div
              className={`inv-chevron-item chev-paid ${activeChevron === 'PAID' ? 'active' : ''}`}
              onClick={() => { setActiveChevron('PAID'); setPage(1); }}
            >
              PAID ({chevronCounts.paid})
            </div>
            <div
              className={`inv-chevron-item chev-cancelled ${activeChevron === 'CANCELLED' ? 'active' : ''}`}
              onClick={() => { setActiveChevron('CANCELLED'); setPage(1); }}
            >
              CANCELLED ({chevronCounts.cancelled})
            </div>
          </div>

          {/* Distinctive Mint Green Accent Line */}
          <div className="inv-mint-accent-line" />

          {/* Controls Row: Search Bar & Unified Filters Button & Show Entries */}
          <div className="inv-table-controls" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
            <div className="inv-search-control" style={{ flex: '1 1 240px', maxWidth: 360 }}>
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search invoices, customer..."
                className="inv-search-input"
                prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                allowClear
              />
            </div>

            <DivisionFilterSelect filter={divisionFilter} onChange={() => setPage(1)} />

            {/* Single Unified "Filters" Button */}
            <Button
              icon={<FilterOutlined />}
              onClick={() => setShowFilters((prev) => !prev)}
              type={showFilters ? 'primary' : 'default'}
              style={{ fontWeight: 600 }}
            >
              Filters
              {activeFilterCount > 0 && (
                <Badge
                  count={activeFilterCount}
                  style={{
                    marginLeft: 6,
                    backgroundColor: showFilters ? token.colorBgContainer : token.colorPrimary,
                    color: showFilters ? token.colorPrimary : token.colorTextLightSolid,
                  }}
                />
              )}
            </Button>

            <div style={{ flex: 1 }} />

            <TableColumnSelector {...selectorProps} />

            <div className="inv-entries-control">
              <span>Show</span>
              <Select
                value={pageSize}
                onChange={(val) => {
                  setPageSize(val);
                  setPage(1);
                }}
                className="inv-entries-select"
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
          {showFilters && (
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
                    Filter Invoices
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
                  onClick={() => setShowFilters(false)}
                  style={{ color: 'var(--theme-text-muted, #64748b)', fontSize: 12 }}
                  title="Close Filters"
                >
                  Close
                </Button>
              </div>

              {/* Grid of the 5 Filter Boxes */}
              <div className="inv-filter-boxes-grid">
                {/* Box 1: DOCUMENT TYPE */}
                <div className="inv-filter-box-item">
                  <div className="inv-filter-box-label">
                    <FileTextOutlined /> DOCUMENT TYPE
                  </div>
                  <Select
                    placeholder="All types"
                    allowClear
                    className="inv-filter-box-select"
                    value={filterDocType}
                    onChange={(val) => setFilterDocType(val)}
                  >
                    {DOCUMENT_TYPES.map(t => (
                      <Select.Option key={t} value={t}>{t}</Select.Option>
                    ))}
                  </Select>
                </div>

                {/* Box 2: CUSTOMER */}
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
                        {c.customerCode ? `[${c.customerCode}] ` : ''}{c.name}
                      </Select.Option>
                    ))}
                  </Select>
                </div>

                {/* Box 3: OVERDUE */}
                <div className="inv-filter-box-item">
                  <div className="inv-filter-box-label">
                    <ClockCircleOutlined /> OVERDUE
                  </div>
                  <Select
                    placeholder="Any"
                    allowClear
                    className="inv-filter-box-select"
                    value={filterOverdue}
                    onChange={(val) => setFilterOverdue(val)}
                  >
                    <Select.Option value="OVERDUE">Overdue Only (▲)</Select.Option>
                    <Select.Option value="NOT_OVERDUE">Current / On Time</Select.Option>
                  </Select>
                </div>

                {/* Box 4: DATE FROM */}
                <div className="inv-filter-box-item">
                  <div className="inv-filter-box-label">
                    <CalendarOutlined /> DATE FROM
                  </div>
                  <DatePicker
                    placeholder="mm/dd/yyyy"
                    className="inv-filter-box-date"
                    value={filterDateFrom ? dayjs(filterDateFrom) : null}
                    onChange={(d) => setFilterDateFrom(d ? d.format('YYYY-MM-DD') : undefined)}
                  />
                </div>

                {/* Box 5: DATE TO */}
                <div className="inv-filter-box-item">
                  <div className="inv-filter-box-label">
                    <CalendarOutlined /> DATE TO
                  </div>
                  <DatePicker
                    placeholder="mm/dd/yyyy"
                    className="inv-filter-box-date"
                    value={filterDateTo ? dayjs(filterDateTo) : null}
                    onChange={(d) => setFilterDateTo(d ? d.format('YYYY-MM-DD') : undefined)}
                  />
                </div>
              </div>

              {/* Footer with Clear Filters and Close inside */}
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
                  <Button onClick={() => setShowFilters(false)}>
                    Close
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Pixel-Perfect Table */}
          {loading && data.length === 0 ? (
            <GlobalLoading
              title="Loading Sales Invoices..."
              subtitle="Fetching invoice billing registers, tax amounts, and payment statuses..."
              badgeText="SALES MODULE"
              minHeight={350}
            />
          ) : (
            <Table
              className="inv-pixel-table"
              columns={visibleColumns}
              dataSource={displayedInvoices}
              rowKey="id"
              loading={loading}
              pagination={false}
              scroll={{ x: 'max-content' }}
            />
          )}

          {/* Custom Table Footer / Pagination */}
          <div className="inv-table-footer">
            <div className="inv-showing-entries">
              Showing {startEntry} to {endEntry} of {totalEntries} entries
            </div>

            <div className="inv-custom-pagination">
              <button
                className="inv-page-btn"
                disabled={page <= 1}
                onClick={() => setPage(p => Math.max(p - 1, 1))}
              >
                Previous
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
                <button
                  key={p}
                  className={`inv-page-btn ${page === p ? 'active' : ''}`}
                  onClick={() => setPage(p)}
                >
                  {p}
                </button>
              ))}
              <button
                className="inv-page-btn"
                disabled={page >= totalPages}
                onClick={() => setPage(p => Math.min(p + 1, totalPages))}
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2027 NEXT-GEN SPLIT INVOICE DETAIL MODAL (Matching User Reference Image 3) */}
      <Modal
        open={detailVisible}
        onCancel={() => setDetailVisible(false)}
        footer={null}
        width="min(1180px, 96vw)"
        centered
        destroyOnClose
        className="inv-split-modal"
        closeIcon={null}
      >
        {detailItem && (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {/* Dark Top Header Bar */}
            <div className="inv-split-header">
              <div className="inv-split-header-left">
                <FileTextOutlined style={{ color: '#38bdf8', fontSize: 18 }} />
                <span className="inv-split-header-title">{detailItem.invoiceNo}</span>
                <span
                  className="inv-split-header-badge"
                  style={{
                    backgroundColor:
                      (detailItem.status || '').toLowerCase() === 'paid'
                        ? '#16a34a'
                        : (detailItem.status || '').toLowerCase() === 'partial'
                        ? '#ea580c'
                        : '#eab308',
                    color: '#ffffff',
                  }}
                >
                  {detailItem.status || 'Pending'}
                </span>
                {detailItem.salesOrder?.orderNumber && (
                  <span style={{ fontSize: 12, color: '#94a3b8', marginLeft: 8 }}>
                    Originating SOC: <strong style={{ color: '#38bdf8' }}>{detailItem.salesOrder.orderNumber}</strong>
                  </span>
                )}
              </div>
              <button className="inv-split-header-close" onClick={() => setDetailVisible(false)}>
                &times;
              </button>
            </div>

            {/* Split 2-Column Body */}
            <div className="inv-split-body">
              {/* Left Sidebar */}
              <div className="inv-split-sidebar">
                {/* Brand Card */}
                <div className="inv-sidebar-logo-card">
                  <div className="inv-sidebar-logo-title">{getCompanyName()}</div>
                  <div className="inv-sidebar-logo-sub">Enterprise Sales & Logistics</div>
                </div>

                {/* Big Total Card (Mint green accent, exact match to Image 3) */}
                <div className="inv-sidebar-total-box">
                  <div className="inv-sidebar-total-label">INVOICE TOTAL</div>
                  <div className="inv-sidebar-total-val">
                    Rs {formatDecimal(detailItem.totalAmount)}
                  </div>
                  <div className="inv-sidebar-total-sub">
                    {Number(detailItem.outstandingAmount ?? detailItem.balance) === 0 ? (
                      <span style={{ color: '#16a34a', fontWeight: 600 }}>Fully Paid — Ledger Settled</span>
                    ) : (
                      <span style={{ color: '#dc2626', fontWeight: 700 }}>
                        Balance Due: Rs {formatDecimal(detailItem.outstandingAmount ?? detailItem.balance)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Slate Action Buttons (Matching Image 3) */}
                <div className="inv-sidebar-actions">
                  {canPrint && (
                    <button type="button" className="inv-sidebar-btn" onClick={() => requestActionConfirmation(detailItem, 'print')}>
                      <PrinterOutlined /> Print Tax Invoice
                    </button>
                  )}
                  <button type="button" className="inv-sidebar-btn" onClick={() => requestActionConfirmation(detailItem, 'whatsapp')}>
                    <WhatsAppOutlined /> Share on WhatsApp
                  </button>
                  {canPost && ['pending', 'draft'].includes(String(detailItem.status || '').toLowerCase()) && (
                    <button
                      type="button"
                      className="inv-sidebar-btn"
                      style={{ backgroundColor: '#16a34a' }}
                      onClick={() => requestActionConfirmation(detailItem, 'post')}
                    >
                      <CheckCircleOutlined /> Approve &amp; Post to Ledger
                    </button>
                  )}
                  {canRecordPayment && Number(detailItem.outstandingAmount ?? detailItem.balance) > 0 && String(detailItem.status || '').toLowerCase() !== 'cancelled' && (
                    <button
                      type="button"
                      className="inv-sidebar-btn"
                      style={{ backgroundColor: '#2563eb' }}
                      onClick={() => requestActionConfirmation(detailItem, 'payment')}
                    >
                      <DollarOutlined /> Record Payment
                    </button>
                  )}
                </div>

                {/* From Box */}
                <div className="inv-sidebar-section">
                  <div className="inv-sidebar-sec-title">
                    <ShopOutlined /> From
                  </div>
                  <div className="inv-sidebar-firm-name">{getCompanyName()}</div>
                  <div className="inv-sidebar-firm-text">
                    {getCompanyAddressLine()}
                    {getCompanyTaxLine() && <br />}
                    {getCompanyTaxLine()}
                  </div>
                </div>

                {/* Bill To Box */}
                <div className="inv-sidebar-section">
                  <div className="inv-sidebar-sec-title">
                    <UserOutlined /> Bill To
                  </div>
                  <div style={{ marginBottom: 4 }}>
                    {renderStackedCustomer(detailItem)}
                  </div>
                  <div className="inv-sidebar-firm-text">
                    {detailItem.customer?.billingAddress || detailItem.customer?.addressLine1 || 'Industrial Area'}<br />
                    Phone: {detailItem.customer?.phone || '-'}<br />
                    NTN: {detailItem.customer?.taxNumber || '-'}
                  </div>
                </div>

                {/* Document Details Grid */}
                <div className="inv-sidebar-section">
                  <div className="inv-sidebar-sec-title">
                    <FileTextOutlined /> Document
                  </div>
                  <div className="inv-sidebar-grid">
                    <span className="inv-sidebar-grid-label"># Number:</span>
                    <span className="inv-sidebar-grid-val">{detailItem.invoiceNo}</span>

                    {(detailItem.divisionName || detailItem.salesOrder?.division?.name) && (
                      <>
                        <span className="inv-sidebar-grid-label">Division:</span>
                        <span className="inv-sidebar-grid-val" style={{ color: token.colorPrimary, fontWeight: 700 }}>
                          {detailItem.divisionName || detailItem.salesOrder?.division?.name}
                        </span>
                      </>
                    )}

                    <span className="inv-sidebar-grid-label">Date:</span>
                    <span className="inv-sidebar-grid-val">{detailItem.invoiceDate ? dayjs(detailItem.invoiceDate).format('DD-MMM-YYYY') : '-'}</span>

                    <span className="inv-sidebar-grid-label">Terms:</span>
                    <span className="inv-sidebar-grid-val">{detailItem.paymentTerms || detailItem.customer?.paymentTerms || 'Cash / Immediate'}</span>

                    <span className="inv-sidebar-grid-label">Due Date:</span>
                    <span className="inv-sidebar-grid-val" style={{ color: '#dc2626' }}>
                      {detailItem.dueDate ? dayjs(detailItem.dueDate).format('DD-MMM-YYYY') : 'Immediate'}
                    </span>

                    {(detailItem.socNumber || detailItem.salesOrder?.orderNumber) && (
                      <>
                        <span className="inv-sidebar-grid-label">SOC #:</span>
                        <span className="inv-sidebar-grid-val" style={{ color: '#2563eb' }}>
                          {detailItem.socNumber || detailItem.salesOrder?.orderNumber}
                        </span>
                      </>
                    )}

                    {(detailItem.deliveryNumber || detailItem.relatedDelivery?.deliveryNumber) && (
                      <>
                        <span className="inv-sidebar-grid-label">Delivery #:</span>
                        <span className="inv-sidebar-grid-val" style={{ color: '#059669' }}>
                          {detailItem.deliveryNumber || detailItem.relatedDelivery?.deliveryNumber}
                        </span>
                      </>
                    )}

                    {(detailItem.gatePassNumber || detailItem.relatedDelivery?.gatePassNumber) && (
                      <>
                        <span className="inv-sidebar-grid-label">Gate Pass #:</span>
                        <span className="inv-sidebar-grid-val" style={{ fontFamily: 'monospace', fontWeight: 800, color: token.colorPrimary }}>
                          {detailItem.gatePassNumber || detailItem.relatedDelivery?.gatePassNumber}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                {/* SOC-Wise Partial Delivery & Invoicing Tracking */}
                {detailItem.socTracking && (
                  <div className="inv-sidebar-section inv-trace-card" style={{ padding: 10 }}>
                    <div className="inv-sidebar-sec-title" style={{ color: '#2563eb' }}>
                      <ClockCircleOutlined /> SOC Balance Tracking
                    </div>
                    <div className="inv-sidebar-grid" style={{ fontSize: 11.5 }}>
                      <span className="inv-sidebar-grid-label">Total SOC:</span>
                      <span className="inv-sidebar-grid-val">Rs {formatDecimal(detailItem.socTracking.orderTotal)}</span>

                      <span className="inv-sidebar-grid-label">Invoiced:</span>
                      <span className="inv-sidebar-grid-val" style={{ color: '#16a34a' }}>
                        Rs {formatDecimal(detailItem.socTracking.totalInvoiced)} ({detailItem.socTracking.invoicedPercent}%)
                      </span>

                      <span className="inv-sidebar-grid-label">SOC Balance:</span>
                      <span className="inv-sidebar-grid-val" style={{ color: '#ea580c', fontWeight: 700 }}>
                        Rs {formatDecimal(detailItem.socTracking.remainingBalance)}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Right Main Content */}
              <div className="inv-split-main">
                {/* Traceability Banner */}
                <div className="inv-trace-card" style={{ marginBottom: 12 }}>
                  <div className="inv-trace-title">
                    <BranchesOutlined style={{ color: '#2563eb' }} />
                    <span>Document Pipeline & Accounting Flow</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: 11.5 }}>
                    <Tag color="blue">Order / SOC: {detailItem.socNumber || detailItem.salesOrder?.orderNumber || 'Direct Sale'}</Tag>
                    <span>&rarr;</span>
                    <Tag color="cyan">
                      Delivery: {detailItem.deliveryNumber || detailItem.relatedDelivery?.deliveryNumber || 'Direct Dispatch'}
                      {(detailItem.gatePassNumber || detailItem.relatedDelivery?.gatePassNumber)
                        ? ` (${detailItem.gatePassNumber || detailItem.relatedDelivery?.gatePassNumber})`
                        : ''}
                    </Tag>
                    <span>&rarr;</span>
                    <Tag color="purple" style={{ fontWeight: 700 }}>Invoice: {detailItem.invoiceNo}</Tag>
                    <span>&rarr;</span>
                    <Tag color={['pending', 'draft'].includes(String(detailItem.status || '').toLowerCase()) ? 'warning' : 'green'}>
                      {['pending', 'draft'].includes(String(detailItem.status || '').toLowerCase())
                        ? 'Pending Accounts Verification'
                        : detailItem.status === 'Cancelled'
                        ? 'Cancelled'
                        : 'Posted to Receivable Ledger'}
                    </Tag>
                  </div>
                </div>

                {/* Line Items Table */}
                <div style={{ flex: 1, overflowX: 'auto' }}>
                  <table className="inv-items-table">
                    <thead>
                      <tr>
                        <th style={{ width: 40, textAlign: 'center' }}>#</th>
                        <th style={{ minWidth: 220, textAlign: 'left' }}>ITEM CODE &amp; PRODUCT</th>
                        <th style={{ width: 85, textAlign: 'right' }}>QTY</th>
                        <th style={{ width: 95, textAlign: 'right' }}>RATE</th>
                        <th style={{ width: 80, textAlign: 'right' }}>DISC</th>
                        <th style={{ width: 100, textAlign: 'right' }}>TAXABLE</th>
                        <th style={{ width: 65, textAlign: 'right' }}>TAX %</th>
                        <th style={{ width: 90, textAlign: 'right' }}>TAX AMT</th>
                        <th style={{ width: 120, textAlign: 'right' }}>AMOUNT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detailItem.items || []).map((it: any, idx: number) => (
                        <tr key={it.id || idx}>
                          <td style={{ textAlign: 'center', color: token.colorTextSecondary }}>{it.index || idx + 1}</td>
                          <td>
                            {it.itemCode && (
                              <Tag color="orange" style={{ margin: '0 0 3px 0', fontFamily: 'monospace', fontWeight: 800, fontSize: 10.5 }}>
                                {it.itemCode}
                              </Tag>
                            )}
                            <div style={{ fontWeight: 700, color: token.colorText }}>{it.product || it.description}</div>
                            {it.description && it.description !== it.product && (
                              <div style={{ fontSize: 11, color: token.colorTextSecondary }}>{it.description}</div>
                            )}
                          </td>
                          <td style={{ textAlign: 'right', fontWeight: 600 }}>{it.quantity} {it.uom || 'GRS'}</td>
                          <td style={{ textAlign: 'right' }}>Rs {formatDecimal(it.rate)}</td>
                          <td style={{ textAlign: 'right', color: Number(it.discountAmount) > 0 ? '#ea580c' : token.colorTextTertiary }}>
                            {Number(it.discountAmount) > 0 ? `Rs ${formatDecimal(it.discountAmount)}` : '-'}
                          </td>
                          <td style={{ textAlign: 'right' }}>Rs {formatDecimal(it.taxableAmount ?? (it.quantity * it.rate))}</td>
                          <td style={{ textAlign: 'right', color: token.colorTextSecondary }}>{it.gstRate ?? 0}%</td>
                          <td style={{ textAlign: 'right', color: token.colorTextSecondary }}>Rs {formatDecimal(it.gstAmount ?? it.taxAmount ?? 0)}</td>
                          <td style={{ textAlign: 'right', fontWeight: 800, color: token.colorText }}>
                            Rs {formatDecimal(it.amount ?? it.lineTotal)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Financial Summary (Bottom Right matching Image 3) */}
                <div className="inv-summary-bottom-row">
                  <div className="inv-summary-card-right">
                    <div className="inv-summary-line">
                      <span>Subtotal</span>
                      <span>Rs {formatDecimal(detailItem.subtotal || detailItem.totalAmount)}</span>
                    </div>
                    {Number(detailItem.discountAmount) > 0 && (
                      <div className="inv-summary-line">
                        <span>Discount</span>
                        <span style={{ color: '#ea580c' }}>- Rs {formatDecimal(detailItem.discountAmount)}</span>
                      </div>
                    )}
                    <div className="inv-summary-line">
                      <span>Sales Tax / GST (18%)</span>
                      <span>Rs {formatDecimal(detailItem.taxAmount || 0)}</span>
                    </div>
                    <div className="inv-summary-line total">
                      <span>Grand Total</span>
                      <span>Rs {formatDecimal(detailItem.totalAmount)}</span>
                    </div>
                    <div className="inv-summary-line" style={{ marginTop: 4 }}>
                      <span style={{ color: '#16a34a', fontWeight: 600 }}>Paid Amount</span>
                      <span style={{ color: '#16a34a', fontWeight: 700 }}>Rs {formatDecimal(detailItem.paidAmount || 0)}</span>
                    </div>
                    {Number(detailItem.creditNoteAmount || 0) > 0 && (
                      <div className="inv-summary-line" style={{ marginTop: 4 }}>
                        <span style={{ color: '#7c3aed', fontWeight: 600 }}>Credit Notes (Sales Returns)</span>
                        <span style={{ color: '#7c3aed', fontWeight: 700 }}>- Rs {formatDecimal(detailItem.creditNoteAmount)}</span>
                      </div>
                    )}
                    <div className="inv-summary-line">
                      <span style={{ fontWeight: 700, color: Number(detailItem.outstandingAmount ?? detailItem.balance) > 0 ? '#dc2626' : '#16a34a' }}>
                        Balance Due
                      </span>
                      <span style={{ fontWeight: 800, fontSize: 14, color: Number(detailItem.outstandingAmount ?? detailItem.balance) > 0 ? '#dc2626' : '#16a34a' }}>
                        Rs {formatDecimal(detailItem.outstandingAmount ?? detailItem.balance ?? 0)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Record Payment Modal */}
      <Modal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <DollarOutlined style={{ color: '#10b981' }} />
            <span>Record Payment — {paymentInvoice?.invoiceNo}</span>
          </div>
        }
        open={paymentVisible}
        zIndex={2500}
        onOk={handlePaymentSubmit}
        confirmLoading={paymentSubmitting}
        onCancel={() => setPaymentVisible(false)}
        width={620}
        centered
        footer={[
          <Button
            key="multi"
            icon={<WalletOutlined />}
            onClick={() => {
              const cid = paymentInvoice?.customerId;
              const iid = paymentInvoice?.id;
              setPaymentVisible(false);
              navigate(`/sales/receipts?customerId=${encodeURIComponent(cid || '')}&invoiceId=${encodeURIComponent(iid || '')}&action=record`);
            }}
          >
            Multi-Invoice / Advance Screen
          </Button>,
          <Button key="cancel" onClick={() => setPaymentVisible(false)}>
            Cancel
          </Button>,
          <Button key="submit" type="primary" loading={paymentSubmitting} onClick={handlePaymentSubmit}>
            Record &amp; Print Receipt
          </Button>,
        ]}
      >
        {paymentInvoice && (
          <div>
            <Descriptions column={2} size="small" bordered style={{ marginBottom: 14 }}>
              <Descriptions.Item label="Invoice #">{paymentInvoice.invoiceNo}</Descriptions.Item>
              <Descriptions.Item label="Customer">
                {getCustomerDisplayName(paymentInvoice)}
              </Descriptions.Item>
              <Descriptions.Item label="Total Amount">Rs {formatDecimal(paymentInvoice.totalAmount)}</Descriptions.Item>
              <Descriptions.Item label="Balance Due">
                <span style={{ color: '#dc2626', fontWeight: 700 }}>
                  Rs {formatDecimal(paymentInvoice.balance ?? (Number(paymentInvoice.totalAmount || 0) - Number(paymentInvoice.paidAmount || 0)))}
                </span>
              </Descriptions.Item>
            </Descriptions>
            <Form layout="vertical">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <Form.Item label="Received Amount (Rs)" required style={{ marginBottom: 10 }}>
                  <InputNumber
                    style={{ width: '100%' }}
                    min={1}
                    precision={2}
                    value={paymentAmount}
                    onChange={(v) => setPaymentAmount(v ?? 0)}
                  />
                </Form.Item>
                <Form.Item label="Receipt Date" style={{ marginBottom: 10 }}>
                  <DatePicker
                    style={{ width: '100%' }}
                    value={paymentDate}
                    onChange={(v) => setPaymentDate(v)}
                    format="YYYY-MM-DD"
                  />
                </Form.Item>
                <Form.Item label="Payment Mode" style={{ marginBottom: 10 }}>
                  <Select
                    value={paymentMode}
                    onChange={(v) => setPaymentMode(v)}
                    options={[
                      { value: 'CASH', label: 'Cash' },
                      { value: 'BANK_TRANSFER', label: 'Bank Transfer / IBFT' },
                      { value: 'CHEQUE', label: 'Cheque' },
                      { value: 'ONLINE', label: 'Online / Pay Order' },
                      { value: 'OTHER', label: 'Other' },
                    ]}
                  />
                </Form.Item>
                <Form.Item label="Deposit Account (Cash / Bank GL)" style={{ marginBottom: 10 }}>
                  <Select
                    allowClear
                    placeholder="Auto (1000 Cash / 1010 Bank)"
                    value={paymentBankAccountId}
                    onChange={(v) => setPaymentBankAccountId(v)}
                    options={bankAccounts.map((b) => ({
                      value: b.id,
                      label: `${b.accountCode} — ${b.accountName}`,
                    }))}
                  />
                </Form.Item>
              </div>
              {paymentMode === 'CHEQUE' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <Form.Item label="Customer Bank Name" style={{ marginBottom: 10 }}>
                    <Input value={paymentBankName} onChange={(e) => setPaymentBankName(e.target.value)} placeholder="e.g. HBL" />
                  </Form.Item>
                  <Form.Item label="Cheque Number" style={{ marginBottom: 10 }}>
                    <Input value={paymentChequeNumber} onChange={(e) => setPaymentChequeNumber(e.target.value)} placeholder="Cheque #" />
                  </Form.Item>
                  <Form.Item label="Cheque Date" style={{ marginBottom: 10 }}>
                    <DatePicker style={{ width: '100%' }} value={paymentChequeDate} onChange={(v) => setPaymentChequeDate(v)} format="YYYY-MM-DD" />
                  </Form.Item>
                  <Form.Item label="Clearance Status" style={{ marginBottom: 10 }}>
                    <Select
                      value={paymentClearanceStatus}
                      onChange={(v) => setPaymentClearanceStatus(v)}
                      options={[
                        { value: 'CLEARED', label: 'Cleared' },
                        { value: 'PENDING_CLEARANCE', label: 'Pending Clearance (PDC)' },
                      ]}
                    />
                  </Form.Item>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <Form.Item label="Reference / Slip #" style={{ marginBottom: 0 }}>
                  <Input value={paymentReferenceNo} onChange={(e) => setPaymentReferenceNo(e.target.value)} placeholder="Slip / IBFT Reference" />
                </Form.Item>
                <Form.Item label="Notes" style={{ marginBottom: 0 }}>
                  <Input value={paymentNotes} onChange={(e) => setPaymentNotes(e.target.value)} placeholder="Payment narration" />
                </Form.Item>
              </div>
            </Form>
          </div>
        )}
      </Modal>

      {/* Mandatory Pre-Action Confirmation Dialog */}
      <Modal
        open={actionConfirm.visible}
        destroyOnClose
        zIndex={2600}
        centered
        width={640}
        onCancel={() => {
          if (!actionConfirm.submitting) {
            closeActionConfirmation();
          }
        }}
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', paddingRight: 24 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <ExclamationCircleFilled
                style={{
                  fontSize: 20,
                  color: actionConfirm.meta?.isDanger ? token.colorError : token.colorPrimary,
                }}
              />
              <span style={{ fontSize: 16, fontWeight: 700, color: token.colorText }}>
                {actionConfirm.meta?.title || 'Confirm Action'}
              </span>
            </div>
            {actionConfirm.meta && (
              <Tag color={actionConfirm.meta.badgeColor} style={{ margin: 0, fontWeight: 700 }}>
                {actionConfirm.meta.badgeLabel}
              </Tag>
            )}
          </div>
        }
        footer={[
          <Button
            key="cancel"
            onClick={closeActionConfirmation}
            disabled={actionConfirm.submitting}
          >
            Cancel
          </Button>,
          <Button
            key="confirm"
            type="primary"
            danger={Boolean(actionConfirm.meta?.isDanger)}
            loading={actionConfirm.submitting}
            onClick={() => void executeConfirmedAction()}
          >
            Confirm &amp; Proceed
          </Button>,
        ]}
      >
        {actionConfirm.record && actionConfirm.meta && (() => {
          const rec = actionConfirm.record;
          const dnNo = rec.deliveryNumber || rec.relatedDelivery?.deliveryNumber;
          const gpNo = rec.gatePassNumber || rec.relatedDelivery?.gatePassNumber;
          const subtotal = Number(rec.subtotal || 0);
          const taxAmount = Number(rec.taxAmount || 0);
          const totalAmount = Number(rec.totalAmount || 0);
          const taxPct = subtotal > 0 && taxAmount > 0 ? Math.round((taxAmount / subtotal) * 100) : 0;

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 4 }}>
              <div style={{ fontSize: 13.5, color: token.colorTextSecondary, lineHeight: 1.5 }}>
                {actionConfirm.meta.description}
              </div>

              {actionConfirm.meta.showZeroTaxWarning && (
                <Alert
                  type="warning"
                  showIcon
                  message="Tax is currently Rs 0 (0%). Are you sure you want to post this invoice without 18% Tax?"
                  style={{ fontWeight: 600 }}
                />
              )}

              <div
                style={{
                  backgroundColor: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: 10,
                  padding: '14px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                    gap: '12px 16px',
                    alignItems: 'start',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: token.colorTextTertiary, marginBottom: 4 }}>
                      Invoice #
                    </div>
                    <div style={{ fontSize: 15, fontWeight: 800, fontFamily: 'monospace', color: token.colorPrimary }}>
                      {rec.invoiceNo}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: token.colorTextTertiary, marginBottom: 4 }}>
                      DN # &amp; Gate Pass #
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <Tag color="cyan" style={{ margin: 0, fontFamily: 'monospace', fontWeight: 700 }}>
                        {dnNo || 'No DN'}
                      </Tag>
                      <Tag color="geekblue" style={{ margin: 0, fontFamily: 'monospace', fontWeight: 700 }}>
                        {gpNo || 'No GP'}
                      </Tag>
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: token.colorTextTertiary, marginBottom: 4 }}>
                      Customer
                    </div>
                    {renderStackedCustomer(rec)}
                  </div>
                </div>

                <div
                  style={{
                    borderTop: `1px solid ${token.colorBorderSecondary}`,
                    paddingTop: 10,
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: 12,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', color: token.colorTextTertiary }}>
                      Subtotal
                    </div>
                    <div style={{ fontSize: 14, fontWeight: 700, color: token.colorText }}>
                      Rs {formatDecimal(subtotal || totalAmount)}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', color: token.colorTextTertiary }}>
                      {taxPct > 0 ? `Tax (${taxPct}%)` : 'Tax (Rs 0)'}
                    </div>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 700,
                        color: taxAmount > 0 ? token.colorSuccess : token.colorWarning,
                      }}
                    >
                      Rs {formatDecimal(taxAmount)}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: token.colorTextTertiary }}>
                      Grand Total
                    </div>
                    <div style={{ fontSize: 16, fontWeight: 800, color: token.colorPrimary }}>
                      Rs {formatDecimal(totalAmount)}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Enterprise Pre-Save Invoice Confirmation Dialog */}
      <Modal
        open={confirmInvoiceVisible}
        zIndex={2500}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 16, fontWeight: 700, color: '#3b82f6' }}>
            <SaveOutlined style={{ fontSize: 18 }} />
            <span>{editingItem ? 'Confirm Invoice Update' : pendingPostToLedger ? 'Confirm Invoice & Post to Ledger' : 'Confirm Invoice Draft'}</span>
          </div>
        }
        centered
        width={780}
        onCancel={() => setConfirmInvoiceVisible(false)}
        footer={[
          <Button key="cancel" onClick={() => setConfirmInvoiceVisible(false)}>
            Cancel / Back to Edit
          </Button>,
          <Button
            key="submit"
            type="primary"
            icon={<SaveOutlined />}
            style={{ background: pendingPostToLedger ? '#16a34a' : '#2563eb', borderColor: pendingPostToLedger ? '#16a34a' : '#2563eb' }}
            onClick={() => executeInvoiceSave(pendingPostToLedger)}
          >
            {pendingPostToLedger ? 'Yes, Create & Post to Ledger' : 'Yes, Save Invoice'}
          </Button>,
        ]}
      >
        <div style={{ padding: '8px 0' }}>
          <PreConfirmVerificationCard
            summary={summarizeLinesTaxVerification(createLines, 18)}
            currency="Rs"
            showSocColumn={false}
            onApplyStandardTax={() => {
              setCreateLines((prev) =>
                prev.map((l) => {
                  const taxable = Math.max(0, Number(l.quantity || 0) * Number(l.price || 0) - Number(l.discount || 0));
                  return {
                    ...l,
                    gstRate: getDefaultSalesTaxRate(),
                    lineTotal: Math.round(taxable * 1.18),
                  };
                }),
              );
              message.success('Standard 18% Tax applied to all invoice items');
            }}
            headerItems={[
              {
                label: 'Customer',
                value: customers.find(c => c.id === createCustomerId)?.name || 'Selected Customer',
              },
              {
                label: 'Document Type',
                value: createDocType.toUpperCase(),
              },
              {
                label: 'Invoice Date',
                value: createDate ? createDate.format('DD-MMM-YYYY') : '-',
              },
              {
                label: 'Payment Terms',
                value: createPaymentTerms.toUpperCase(),
              },
              {
                label: 'Ledger Posting',
                value: (
                  <Tag color={pendingPostToLedger ? 'blue' : 'default'} style={{ margin: 0 }}>
                    {pendingPostToLedger ? 'YES — POST DIRECTLY' : 'NO — SAVE DRAFT'}
                  </Tag>
                ),
              },
            ]}
          />
        </div>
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

      {/* Official Enterprise Tax Invoice Print Template (Visible ONLY during print, Perfectly Centered on A4) */}
      {printInvoiceItem && (
        <div className="pwi-print-sheet">
          {/* Header with Official Logo, Company Legal Details, and Sales Tax Badge */}
          <div className="pwi-print-header">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                <img
                  src={getCompanyLogoUrl()}
                  alt={`${getCompanyName()} Logo`}
                  style={{ width: 66, height: 66, objectFit: 'contain' }}
                />
                <div>
                  <div className="pwi-print-company-name">{getCompanyName()}</div>
                  <div style={{ fontSize: 11, color: '#333', fontWeight: 600, marginTop: 1 }}>
                    Manufacturer of High Tensile Steel Wires, Galvanized Wires & Engineering Fasteners
                  </div>
                  <div style={{ fontSize: 10, color: '#555' }}>
                    {[getCompanyAddressLine(), getCompanyProfile().phone ? `Tel: ${getCompanyProfile().phone}` : ''].filter(Boolean).join(' | ')}
                  </div>
                  <div style={{ fontSize: 10, color: '#111', fontWeight: 700, marginTop: 1 }}>
                    {getCompanyTaxLine()}
                  </div>
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 18, fontWeight: 900, border: '2px solid #000', padding: '4px 12px', display: 'inline-block', letterSpacing: 0.5 }}>
                  SALES TAX INVOICE
                </div>
                <div style={{ fontSize: 10, fontWeight: 800, marginTop: 3, letterSpacing: 0.5 }}>
                  ORIGINAL FOR BUYER
                </div>
              </div>
            </div>
          </div>

          {/* Supplier & Buyer Two Boxes */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
            <div className="pwi-print-box">
              <div className="pwi-print-box-title">
                INVOICE & DISPATCH PARTICULARS
              </div>
              <div><strong>Invoice #:</strong> {printInvoiceItem.invoiceNo}</div>
              <div><strong>Invoice Date:</strong> {printInvoiceItem.invoiceDate}</div>
              <div><strong>Payment Terms:</strong> {printInvoiceItem.paymentTerms || getDefaultCustomerPaymentTerm()}</div>
              <div><strong>Due Date:</strong> {printInvoiceItem.dueDate || 'Immediate'}</div>
              <div><strong>Originating SOC #:</strong> <span style={{ fontWeight: 700 }}>{printInvoiceItem.socNumber || printInvoiceItem.salesOrder?.orderNumber || 'Direct Order'}</span></div>
              <div><strong>Delivery Note #:</strong> {printInvoiceItem.deliveryNumber || printInvoiceItem.relatedDelivery?.deliveryNumber || 'Direct Dispatch'}</div>
              <div><strong>Gate Pass #:</strong> {printInvoiceItem.gatePassNumber || printInvoiceItem.relatedDelivery?.gatePassNumber || '-'}</div>
            </div>

            <div className="pwi-print-box">
              <div className="pwi-print-box-title">
                BUYER / CUSTOMER DETAILS
              </div>
              <div><strong>Customer Name:</strong> <span style={{ fontWeight: 700 }}>{getCustomerDisplayName(printInvoiceItem)}</span></div>
              <div><strong>Customer Code:</strong> {printInvoiceItem.customer?.customerCode || 'N/A'}</div>
              <div><strong>Billing Address:</strong> {printInvoiceItem.customer?.billingAddress || printInvoiceItem.customer?.addressLine1 || 'Industrial Area'}</div>
              <div><strong>Contact / Phone:</strong> {printInvoiceItem.customer?.phone || '-'}</div>
              <div><strong>Buyer NTN / STRN:</strong> {printInvoiceItem.customer?.taxNumber || '-'}</div>
            </div>
          </div>

          {/* Line Items Grid */}
          <table className="pwi-print-table">
            <thead>
              <tr>
                <th style={{ width: 30, textAlign: 'center' }}>Sr</th>
                <th style={{ width: 120, textAlign: 'left' }}>Item Code</th>
                <th style={{ textAlign: 'left' }}>Description of Goods / Specifications</th>
                <th style={{ width: 55, textAlign: 'right' }}>Qty</th>
                <th style={{ width: 45, textAlign: 'center' }}>UOM</th>
                <th style={{ width: 80, textAlign: 'right' }}>Rate (PKR)</th>
                <th style={{ width: 90, textAlign: 'right' }}>Taxable Value</th>
                <th style={{ width: 70, textAlign: 'right' }}>Tax</th>
                <th style={{ width: 95, textAlign: 'right' }}>Total (PKR)</th>
              </tr>
            </thead>
            <tbody>
              {(printInvoiceItem.items || []).map((it: any, idx: number) => (
                <tr key={it.id || idx}>
                  <td style={{ textAlign: 'center' }}>{idx + 1}</td>
                  <td style={{ fontFamily: 'monospace', fontWeight: 700, color: '#c2410c' }}>{it.itemCode || '-'}</td>
                  <td><strong>{it.product || it.description}</strong></td>
                  <td style={{ textAlign: 'right' }}>{it.quantity}</td>
                  <td style={{ textAlign: 'center' }}>{it.uom || 'GRS'}</td>
                  <td style={{ textAlign: 'right' }}>{formatDecimal(it.rate)}</td>
                  <td style={{ textAlign: 'right' }}>{formatDecimal(it.taxableAmount ?? (it.quantity * it.rate))}</td>
                  <td style={{ textAlign: 'right' }}>{formatDecimal(it.gstAmount ?? it.taxAmount ?? 0)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{formatDecimal(it.amount ?? it.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{ fontWeight: 800, background: '#f8fafc' }}>
                <td colSpan={6} style={{ textAlign: 'right' }}>TOTALS:</td>
                <td style={{ textAlign: 'right' }}>{formatDecimal(printInvoiceItem.subtotal)}</td>
                <td style={{ textAlign: 'right' }}>{formatDecimal(printInvoiceItem.taxAmount)}</td>
                <td style={{ textAlign: 'right' }}>{formatDecimal(printInvoiceItem.totalAmount)}</td>
              </tr>
            </tfoot>
          </table>

          {/* Amount in words & Financial Summary */}
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10, alignItems: 'flex-start' }}>
            <div style={{ maxWidth: '58%', fontSize: 10.5 }}>
              <div><strong>Amount in Words:</strong> Pakistani Rupees (PWI Official Commercial Tax Record)</div>
              {printInvoiceItem.socTracking && (
                <div style={{ marginTop: 6, padding: '5px 8px', border: '1px dashed #666', background: '#fcfcfc' }}>
                  <strong>Originating SOC Multi-Dispatch Balance:</strong><br />
                  Total SOC: Rs {formatDecimal(printInvoiceItem.socTracking.orderTotal)} | Invoiced to date: Rs {formatDecimal(printInvoiceItem.socTracking.totalInvoiced)} | <strong>Remaining Balance: Rs {formatDecimal(printInvoiceItem.socTracking.remainingBalance)}</strong>
                </div>
              )}
            </div>
            <div className="pwi-print-summary-box">
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Subtotal:</span> <span>Rs {formatDecimal(printInvoiceItem.subtotal)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Sales Tax (18%):</span> <span>Rs {formatDecimal(printInvoiceItem.taxAmount)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, borderTop: '1px solid #000', paddingTop: 3, marginTop: 3 }}>
                <span>Net Payable:</span> <span>Rs {formatDecimal(printInvoiceItem.totalAmount)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#059669', marginTop: 3 }}>
                <span>Paid to Date:</span> <span>Rs {formatDecimal(printInvoiceItem.paidAmount || 0)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, color: '#dc2626' }}>
                <span>Balance Due:</span> <span>Rs {formatDecimal(printInvoiceItem.outstandingAmount ?? printInvoiceItem.balance ?? 0)}</span>
              </div>
            </div>
          </div>

          {/* Terms & Conditions */}
          <div className="pwi-print-terms">
            <div><strong>TERMS & CONDITIONS:</strong></div>
            <div>1. Goods once inspected, accepted and dispatched will not be returned without formal RMA authorization.</div>
            <div>2. Any discrepancies in rate or weight must be notified in writing within 48 hours of delivery note.</div>
            <div>3. Late payment surcharge at prevailing bank rates will be levied on overdue invoices.</div>
          </div>

          {/* Signatures (Tightened to fit firmly on 1 single page) */}
          <div className="pwi-print-signatures">
            <div className="pwi-print-sig-line">Prepared By</div>
            <div className="pwi-print-sig-line">Checked & Verified</div>
            <div className="pwi-print-sig-line">Customer Acceptance & Stamp</div>
            <div className="pwi-print-sig-line" style={{ fontWeight: 700 }}>For {getCompanyName()}</div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SalesInvoiceManagement;
