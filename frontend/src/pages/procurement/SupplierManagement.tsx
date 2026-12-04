import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ProcurementDocActions } from '../../components/procurement/procurementActions';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import {
  AutoComplete, Button, Form, Input, Select, App,
  InputNumber, Row, Col, Descriptions, Rate, Badge, Tooltip,
  Modal, Space, Table, Switch, Upload, DatePicker, Tag, Collapse,
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, EyeOutlined,
  EnvironmentOutlined, PhoneOutlined, MailOutlined, PrinterOutlined,
  ReloadOutlined, FileExcelOutlined, UploadOutlined, DownloadOutlined,
  FilterOutlined, CloseCircleOutlined, WalletOutlined, ArrowDownOutlined,
  HomeOutlined, BankOutlined, CheckCircleOutlined,
  BarcodeOutlined, AuditOutlined, InboxOutlined,
  CarOutlined, ShoppingOutlined, HistoryOutlined, CloseOutlined,
  UserOutlined, CalendarOutlined, ShoppingCartOutlined, PlusCircleOutlined,
  DollarCircleOutlined, FileTextOutlined, SaveOutlined, WarningOutlined,
  ApartmentOutlined, InfoCircleOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import { formatDecimal } from '../../utils/numberFormat';
import BarcodePrint from '../../components/shared/BarcodePrint';
import {
  DeleteConfirmModal,
  DraggableResizableModal,
  SaveResultDialog,
} from '../../components/shared';
import type { SaveResultData, SaveResultPhase } from '../../components/shared/SaveResultDialog';
import GlobalLoading from '../../components/shared/GlobalLoading';
import { matchesTabRefresh, TAB_REFRESH_EVENT } from '../../services/tabSessionCache';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import dayjs from 'dayjs';
import '../customers/CustomerManagement.css';
import { getDefaultSupplierPaymentTerm, getPaymentTermOptions } from '../../utils/businessSettings';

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

interface Supplier {
  id: string;
  companyId?: string;
  divisionId?: string;
  divisionName?: string;
  supplierCode: string;
  name: string;
  shortName?: string;
  contactPerson?: string;
  email?: string;
  phone?: string;
  city?: string;
  state?: string;
  country?: string;
  currencyCode: string;
  paymentTerms?: string;
  creditLimit: number;
  leadTimeDays: number;
  rating: number;
  status: string;
  taxNumber?: string;
  registrationNumber?: string;
  notes?: string;
  items?: any[];
  openingBalance?: number;
  creditDays?: number;
  bankDetails?: string;
  address?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface SupplierPurchaseOrder {
  id: string;
  poCode: string;
  orderDate?: string;
  status: string;
  currencyCode: string;
  totalAmount: number;
  receivedAmount: number;
  invoicedAmount: number;
  paidAmount: number;
  dueAmount: number;
}

/** One line of the Supplier Ledger (AP subledger), amounts in PKR. */
interface SupplierLedgerEntry {
  date: string;
  type: 'INVOICE' | 'PAYMENT' | 'DEBIT_NOTE' | 'ADJUSTMENT';
  documentNumber: string;
  reference: string | null;
  description: string;
  currencyCode: string;
  documentAmount: number | null;
  debit: number;
  credit: number;
  balance: number;
}

interface SupplierOpenInvoice {
  id: string;
  invoiceCode: string;
  supplierInvoiceNumber?: string;
  invoiceDate?: string;
  status: string;
  currencyCode: string;
  totalAmount: number;
  paidAmount: number;
  dueAmount: number;
}

interface SupplierLedgerData {
  baseCurrency: string;
  summary: {
    openingBalance: number;
    totalInvoiced: number;
    totalPaid: number;
    totalDebitNotes: number;
    balanceDue: number;
    unbilledReceipts: number;
  };
  entries: SupplierLedgerEntry[];
  openInvoices: SupplierOpenInvoice[];
  purchaseOrders: SupplierPurchaseOrder[];
}

const LEDGER_TYPE_LABEL: Record<string, { label: string; color: string }> = {
  INVOICE: { label: 'Invoice', color: 'orange' },
  PAYMENT: { label: 'Payment', color: 'green' },
  DEBIT_NOTE: { label: 'Debit Note', color: 'purple' },
  ADJUSTMENT: { label: 'Adjustment', color: 'default' },
};

const PAYMENT_MODE_OPTIONS = [
  { value: 'BANK_TRANSFER', label: 'Bank Transfer' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CASH', label: 'Cash' },
  { value: 'ONLINE', label: 'Online / Pay Order' },
];

const money = (currency: string | undefined, value: number | undefined | null) =>
  `${currency || 'PKR'} ${formatDecimal(Number(value || 0))}`;

interface SupplierSuppliedItem {
  id: string;
  itemCode: string;
  itemName: string;
  category?: string;
  unitPrice: number;
  leadTimeDays?: number;
  status?: string;
}

const STATUS_OPTIONS = ['ACTIVE', 'INACTIVE', 'SUSPENDED', 'BLACKLISTED'];

const DEFAULT_STATES = [
  'Gujarat', 'Maharashtra', 'Punjab', 'Sindh', 'Islamabad', 'Khyber Pakhtunkhwa', 'Balochistan', 'Delhi', 'Karnataka', 'Tamil Nadu'
];

const GST_MODES = [
  'SGST + CGST', 'IGST', 'Exempted', 'Standard GST'
];

const SupplierManagement: React.FC = () => {
  const { message } = App.useApp();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10); // Matches "Show 10 entries" in screenshot

  // Filter States
  const [filterState, setFilterState] = useState<string | undefined>(undefined);
  const [filterStatus, setFilterStatus] = useState<string | undefined>(undefined);
  const [filterBalance, setFilterBalance] = useState<string | undefined>(undefined);
  const [filterGstMode, setFilterGstMode] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState('');

  // Modals
  const [modalVisible, setModalVisible] = useState(false);
  const [detailVisible, setDetailVisible] = useState(false);
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [editingItem, setEditingItem] = useState<Supplier | null>(null);
  const [selectedSupplier, setSelectedSupplier] = useState<Supplier | null>(null);
  const [deleteModalVisible, setDeleteModalVisible] = useState(false);
  const [supplierToDelete, setSupplierToDelete] = useState<Supplier | null>(null);

  // Save confirmation & SaveResultDialog states
  const [confirmSaveVisible, setConfirmSaveVisible] = useState(false);
  const [pendingSupplierValues, setPendingSupplierValues] = useState<any>(null);
  const [saveResultOpen, setSaveResultOpen] = useState(false);
  const [saveResultPhase, setSaveResultPhase] = useState<SaveResultPhase>('loading');
  const [saveResultData, setSaveResultData] = useState<SaveResultData | null>(null);
  const [saveResultError, setSaveResultError] = useState<string | undefined>(undefined);
  const [saveResultSuccessTitle, setSaveResultSuccessTitle] = useState<string>('Successful');
  const [saveResultRetry, setSaveResultRetry] = useState<(() => void) | undefined>(undefined);

  // Supplier 360 Tab & Data State
  const navigate = useNavigate();
  const [s360ActiveTab, setS360ActiveTab] = useState<'overview' | 'orders' | 'payments' | 'ledger' | 'items'>('overview');
  const [supplierOrders, setSupplierOrders] = useState<SupplierPurchaseOrder[]>([]);
  const [ledger, setLedger] = useState<SupplierLedgerData | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [balances, setBalances] = useState<Record<string, { balanceDue: number; unbilledReceipts: number }>>({});
  const [supplierItems, setSupplierItems] = useState<SupplierSuppliedItem[]>([]);
  const [s360SearchText, setS360SearchText] = useState('');
  const [recordPaymentModalVisible, setRecordPaymentModalVisible] = useState(false);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [form] = Form.useForm();
  const [paymentForm] = Form.useForm();

  const [printModal, setPrintModal] = useState<{ visible: boolean; supplier: Supplier | null }>({
    visible: false,
    supplier: null,
  });

  const [divisions, setDivisions] = useState<DivisionOption[]>(DEFAULT_DIVISIONS);

  useEffect(() => {
    apiService.get<any>('/divisions', { limit: 100, status: 'ACTIVE' })
      .then(res => {
        const d = res?.data || res;
        const list = (d?.data || (Array.isArray(d) ? d : [])).filter(
          (item: any) => item?.isActive !== false && item?.is_active !== false && item?.status !== 'INACTIVE',
        );
        if (list.length > 0) {
          setDivisions(list.map((item: any) => ({
            id: item.id,
            code: item.code || item.divisionCode,
            name: item.name || item.divisionName,
          })));
        }
      })
      .catch(() => {
        // Fallback to DEFAULT_DIVISIONS
      });
  }, []);

  const fetchSuppliers = useCallback(async (pageNum: number = 1, currentLimit: number = pageSize) => {
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: currentLimit };
      if (search) params.search = search;
      if (filterStatus) params.status = filterStatus;
      const res = await apiService.get<any>('/procurement/suppliers', params);
      const data = res?.data || res;
      const list: Supplier[] = data?.data || (Array.isArray(data) ? data : []);
      setSuppliers(list);
      setTotal(data?.total || list.length);
      try {
        const balRes = await apiService.get<any>('/procurement/suppliers/balances');
        const rows: any[] = balRes?.data || (Array.isArray(balRes) ? balRes : []);
        const map: Record<string, { balanceDue: number; unbilledReceipts: number }> = {};
        rows.forEach((r) => {
          map[r.supplierId] = { balanceDue: Number(r.balanceDue || 0), unbilledReceipts: Number(r.unbilledReceipts || 0) };
        });
        setBalances(map);
      } catch {
        setBalances({});
      }
    } catch {
      message.error('Failed to load suppliers');
    } finally {
      setLoading(false);
    }
  }, [search, filterStatus, pageSize, message]);

  useEffect(() => {
    fetchSuppliers(page, pageSize);
  }, [page, pageSize, fetchSuppliers]);

  // Global header/tab refresh event listener
  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, ['/procurement/suppliers', '/suppliers'])) {
        void fetchSuppliers(page, pageSize);
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
  }, [fetchSuppliers, page, pageSize]);

  // Dynamic available states
  const availableStates = useMemo(() => {
    const set = new Set<string>(DEFAULT_STATES);
    suppliers.forEach(s => {
      if (s.state) set.add(s.state);
      if (s.city) set.add(s.city);
    });
    return Array.from(set);
  }, [suppliers]);

  /** Real Accounts Payable balance owed to the supplier (PKR), from the posted ledger. */
  const balanceDueOf = useCallback((s: Supplier) => balances[s.id]?.balanceDue || 0, [balances]);
  const unbilledOf = useCallback((s: Supplier) => balances[s.id]?.unbilledReceipts || 0, [balances]);

  // Process Chevron filter state
  const [activeChevron, setActiveChevron] = useState<string>('ALL');

  // Chevron status counts
  const chevronCounts = useMemo(() => {
    return {
      all: total || suppliers.length,
      active: suppliers.filter(s => (s.status || '').toUpperCase() === 'ACTIVE').length,
      topRated: suppliers.filter(s => (s.rating || 0) >= 4).length,
      youOwe: suppliers.filter(s => balanceDueOf(s) > 0.005).length,
      inactive: suppliers.filter(s => (s.status || '').toUpperCase() === 'INACTIVE').length,
    };
  }, [suppliers, total, balanceDueOf]);

  const handleChevronClick = (chev: string) => {
    setActiveChevron(chev);
    setPage(1);
    if (chev === 'ALL') {
      setFilterStatus(undefined);
      setFilterBalance(undefined);
    } else if (chev === 'ACTIVE') {
      setFilterStatus('ACTIVE');
      setFilterBalance(undefined);
    } else if (chev === 'INACTIVE') {
      setFilterStatus('INACTIVE');
      setFilterBalance(undefined);
    } else if (chev === 'HOLD') {
      setFilterStatus(undefined);
      setFilterBalance(undefined);
    } else if (chev === 'BALANCE') {
      setFilterStatus(undefined);
      setFilterBalance('OWE');
    }
  };

  // Client-side filtering for faceted inputs & active chevron
  const displayedSuppliers = useMemo(() => {
    return suppliers.filter(s => {
      // Process Chevron Filter
      if (activeChevron === 'ACTIVE' && (s.status || '').toUpperCase() !== 'ACTIVE') return false;
      if (activeChevron === 'INACTIVE' && (s.status || '').toUpperCase() === 'ACTIVE') return false;
      if (activeChevron === 'HOLD' && (s.rating || 0) < 4) return false;
      if (activeChevron === 'BALANCE' && balanceDueOf(s) <= 0.005) return false;

      if (filterState) {
        const matchesState = (s.state && s.state.toLowerCase() === filterState.toLowerCase()) ||
                             (s.city && s.city.toLowerCase() === filterState.toLowerCase());
        if (!matchesState) return false;
      }
      if (filterBalance) {
        const owe = balanceDueOf(s);
        if (filterBalance === 'OWE' && owe <= 0.005) return false;
        if (filterBalance === 'ZERO' && Math.abs(owe) > 0.005) return false;
      }
      if (filterGstMode) {
        if (filterGstMode === 'IGST' && !s.state?.toLowerCase().includes('inter') && s.state !== 'Gujarat') return false;
        if (filterGstMode === 'SGST + CGST' && s.state === 'Gujarat') return false;
      }
      return true;
    });
  }, [suppliers, filterState, filterBalance, filterGstMode, activeChevron, balanceDueOf]);

  // Clear all filters
  const handleClearAll = () => {
    setActiveChevron('ALL');
    setFilterState(undefined);
    setFilterStatus(undefined);
    setFilterBalance(undefined);
    setFilterGstMode(undefined);
    setSearch('');
    setPage(1);
    void fetchSuppliers(1, pageSize);
    message.info('All filters reset');
  };

  // Status toggle handler
  const handleToggleStatus = async (record: Supplier, checked: boolean) => {
    const newStatus = checked ? 'ACTIVE' : 'INACTIVE';
    setSuppliers(prev => prev.map(s => s.id === record.id ? { ...s, status: newStatus } : s));
    try {
      await apiService.patch(`/procurement/suppliers/${record.id}`, { status: newStatus });
      message.success(`${record.name} is now ${newStatus}`);
    } catch {
      message.error('Failed to update supplier status');
      setSuppliers(prev => prev.map(s => s.id === record.id ? { ...s, status: record.status } : s));
    }
  };

  // CSV Export
  const handleExportCsv = useCallback(() => {
    if (displayedSuppliers.length === 0) {
      message.warning('No supplier data available to export');
      return;
    }
    const headers = ['Supplier Code', 'Name', 'Phone', 'Email', 'State', 'City', 'GSTIN/NTN', 'Credit Limit', 'Products', 'You Owe', 'Status'];
    const rows = displayedSuppliers.map(s => [
      `"${s.supplierCode || ''}"`,
      `"${s.name || ''}"`,
      `"${s.phone || ''}"`,
      `"${s.email || ''}"`,
      `"${s.state || ''}"`,
      `"${s.city || ''}"`,
      `"${s.taxNumber || ''}"`,
      s.creditLimit || 0,
      s.items?.length || 2,
      s.creditLimit || 0,
      `"${s.status || 'ACTIVE'}"`,
    ]);
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `suppliers_export_${dayjs().format('YYYYMMDD_HHmmss')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success('Suppliers exported to CSV');
  }, [displayedSuppliers, message]);

  // Template Download
  const handleDownloadTemplate = useCallback(() => {
    const headers = ['supplierCode', 'name', 'shortName', 'contactPerson', 'email', 'phone', 'city', 'state', 'taxNumber', 'creditLimit', 'leadTimeDays'];
    const sample = ['SUP-001', 'Supplier 1', 'Sup1', 'Jane Doe', 'supplier1@demo.com', '03001000001', 'Mumbai', 'Maharashtra', '27ABCDE1001F1Z5', '50000', '7'];
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), sample.join(',')].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', 'suppliers_import_template.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    message.success('Import CSV Template downloaded');
  }, [message]);

  // Print Handler
  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  const handleCreate = useCallback(() => {
    setEditingItem(null);
    form.resetFields();
    form.setFieldsValue({
      divisionId: divisions[0]?.id || 'div-wd',
      currencyCode: 'PKR',
      creditLimit: 0,
      openingBalance: 0,
      creditDays: 0,
      leadTimeDays: 7,
      rating: 4,
      status: 'ACTIVE',
      isActive: true,
      state: 'Gujarat',
      city: 'Ahmedabad',
    });
    setModalVisible(true);
  }, [form, divisions]);

  // Register action buttons into Main Header (Top Application Header)
  useEffect(() => {
    const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
    setHeaderActions([
      {
        key: 'add-supplier',
        node: (
          <Button
            className="btn-add-customer"
            icon={<PlusOutlined />}
            onClick={handleCreate}
          >
            + Add Supplier
          </Button>
        ),
      },
      {
        key: 'refresh',
        node: (
          <Button
            className="btn-toolbar-white"
            icon={<ReloadOutlined />}
            onClick={() => fetchSuppliers(page, pageSize)}
          >
            Refresh
          </Button>
        ),
      },
      {
        key: 'csv',
        node: (
          <Button
            className="btn-toolbar-white"
            icon={<FileExcelOutlined />}
            onClick={handleExportCsv}
          >
            CSV
          </Button>
        ),
      },
      {
        key: 'print',
        node: (
          <Button
            className="btn-toolbar-white"
            icon={<PrinterOutlined />}
            onClick={handlePrint}
          >
            Print
          </Button>
        ),
      },
      {
        key: 'import-csv',
        node: (
          <Button
            className="btn-toolbar-white"
            icon={<UploadOutlined />}
            onClick={() => setImportModalVisible(true)}
          >
            Import CSV
          </Button>
        ),
      },
      {
        key: 'template',
        node: (
          <Button
            className="btn-toolbar-white"
            icon={<DownloadOutlined />}
            onClick={handleDownloadTemplate}
          >
            Template
          </Button>
        ),
      },
    ]);

    return () => {
      clearHeaderActions();
    };
  }, [page, pageSize, handleCreate, handleExportCsv, handlePrint, handleDownloadTemplate, fetchSuppliers]);

  const handleEdit = (record: Supplier) => {
    setEditingItem(record);
    form.setFieldsValue({
      ...record,
      divisionId: record.divisionId || divisions[0]?.id || 'div-wd',
      isActive: (record.status || 'ACTIVE').toUpperCase() === 'ACTIVE',
      openingBalance: record.openingBalance ?? 0,
      creditDays: record.creditDays ?? 0,
      bankDetails: record.bankDetails || '',
      address: record.address || '',
    });
    setModalVisible(true);
  };

  // Fetch Supplier 360 data: real AP ledger, open invoices, POs and supplied items.
  const fetchSupplier360Data = useCallback(async (supplier: Supplier) => {
    setLedgerLoading(true);
    setLedger(null);
    setSupplierOrders([]);
    setSupplierItems([]);
    try {
      const [ledgerRes, detailsRes] = await Promise.allSettled([
        apiService.get<any>(`/procurement/suppliers/${supplier.id}/ledger`),
        apiService.get<any>(`/procurement/suppliers/${supplier.id}`),
      ]);
      if (ledgerRes.status === 'fulfilled') {
        const d: SupplierLedgerData = ledgerRes.value?.data || ledgerRes.value;
        setLedger(d);
        setSupplierOrders(d?.purchaseOrders || []);
      } else {
        message.error('Failed to load the supplier ledger');
      }
      if (detailsRes.status === 'fulfilled') {
        const d = detailsRes.value?.data || detailsRes.value;
        const realItems: any[] = d?.items || [];
        setSupplierItems(realItems.map((si: any, idx: number) => ({
          id: si.id || String(idx),
          itemCode: si.item?.itemCode || si.itemCode || '—',
          itemName: si.item?.name || si.itemName || '—',
          category: si.item?.category?.name || si.item?.itemType || '—',
          unitPrice: Number(si.unitPrice || 0),
          leadTimeDays: si.leadTimeDays != null ? Number(si.leadTimeDays) : undefined,
          status: si.status || 'ACTIVE',
        })));
      }
    } finally {
      setLedgerLoading(false);
    }
  }, [message]);

  const supplierPayments = useMemo(
    () => (ledger?.entries || []).filter((e) => e.type === 'PAYMENT').slice().reverse(),
    [ledger],
  );
  const s360Opening = ledger?.summary.openingBalance || 0;
  const s360TotalPurchased = ledger?.summary.totalInvoiced || 0;
  const s360TotalPaid = ledger?.summary.totalPaid || 0;
  const s360YouOwe = ledger?.summary.balanceDue || 0;
  const s360Unbilled = ledger?.summary.unbilledReceipts || 0;
  const s360DebitNotes = ledger?.summary.totalDebitNotes || 0;

  const s360UnpaidOrders = useMemo(() => {
    const open = ledger?.openInvoices || [];
    return { count: open.length, amount: s360YouOwe };
  }, [ledger, s360YouOwe]);

  const s360FirstOrderDate = useMemo(() => {
    const dated = supplierOrders.filter((o) => o.orderDate);
    if (!dated.length) return '—';
    const sorted = [...dated].sort((a, b) => new Date(a.orderDate || '').getTime() - new Date(b.orderDate || '').getTime());
    return dayjs(sorted[0].orderDate).format('MMM DD, YYYY');
  }, [supplierOrders]);

  const s360LastOrderDate = useMemo(() => {
    const dated = supplierOrders.filter((o) => o.orderDate);
    if (!dated.length) return '—';
    const sorted = [...dated].sort((a, b) => new Date(b.orderDate || '').getTime() - new Date(a.orderDate || '').getTime());
    return dayjs(sorted[0].orderDate).format('MMM DD, YYYY');
  }, [supplierOrders]);

  const s360ReceivedCount = useMemo(
    () => supplierOrders.filter((po) => ['FULLY_RECEIVED', 'PARTIALLY_RECEIVED', 'FULLY_INVOICED', 'CLOSED'].includes((po.status || '').toUpperCase())).length,
    [supplierOrders],
  );

  const s360Initials = useMemo(() => {
    if (!selectedSupplier) return 'S';
    const numMatch = selectedSupplier.name.match(/\d+/);
    if (numMatch) return `S${numMatch[0]}`;
    if (selectedSupplier.supplierCode) {
      const codeMatch = selectedSupplier.supplierCode.match(/\d+/);
      if (codeMatch) return `S${parseInt(codeMatch[0], 10)}`;
    }
    return selectedSupplier.name.slice(0, 2).toUpperCase();
  }, [selectedSupplier]);

  const openRecordPayment = () => {
    const open = ledger?.openInvoices || [];
    if (open.length === 0) {
      message.info('This supplier has no approved or posted invoices awaiting payment.');
      return;
    }
    paymentForm.resetFields();
    paymentForm.setFieldsValue({
      invoiceId: open[0].id,
      amount: open[0].dueAmount,
      paymentDate: dayjs(),
      paymentMode: 'BANK_TRANSFER',
    });
    setRecordPaymentModalVisible(true);
  };

  // Persisted payment: posted against a supplier invoice (AP / bank / WHT journal + supplier_payments row).
  const handleRecordPaymentSubmit = async () => {
    let values: any;
    try {
      values = await paymentForm.validateFields();
    } catch {
      return; // form validation error
    }
    const invoice = (ledger?.openInvoices || []).find((i) => i.id === values.invoiceId);
    if (!invoice || !selectedSupplier) return;
    setPaymentLoading(true);
    try {
      await apiService.patch(`/procurement/invoices/${invoice.id}/record-payment`, {
        paidAmount: Number(values.amount),
        paymentMode: values.paymentMode,
        paymentDate: values.paymentDate ? dayjs(values.paymentDate).format('YYYY-MM-DD') : undefined,
        chequeNumber: values.paymentMode === 'CHEQUE' ? values.reference || null : null,
        reference: values.reference || null,
        notes: values.notes || null,
        whtAmount: Number(values.whtAmount || 0),
      });
      message.success(`Payment of ${money(invoice.currencyCode, values.amount)} recorded against invoice ${invoice.invoiceCode}.`);
      setRecordPaymentModalVisible(false);
      paymentForm.resetFields();
      await fetchSupplier360Data(selectedSupplier);
      void fetchSuppliers(page, pageSize);
    } catch (err: any) {
      message.error(err?.response?.data?.message || err?.message || 'The payment could not be recorded.');
    } finally {
      setPaymentLoading(false);
    }
  };

  const handleRaisePo = () => {
    if (!selectedSupplier) return;
    setDetailVisible(false);
    navigate(`/procurement/orders?create=1&supplierId=${selectedSupplier.id}`);
  };

  const handleView = (record: Supplier) => {
    setSelectedSupplier(record);
    setS360ActiveTab('overview');
    setDetailVisible(true);
    void fetchSupplier360Data(record);
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      setPendingSupplierValues(values);
      setConfirmSaveVisible(true);
    } catch {
      // Ant Design Form displays field validation errors in place
    }
  };

  const executeSupplierSave = async (values: any) => {
    const isEdit = Boolean(editingItem);
    setConfirmSaveVisible(false);
    setSaveResultOpen(true);
    setSaveResultPhase('loading');
    setSaveResultError(undefined);

    // Sanitize values: remove empty strings so optional fields (e.g., email, supplierCode) don't trigger class-validator 400 errors
    const sanitized: any = {};
    for (const [k, v] of Object.entries(values || {})) {
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed !== '') sanitized[k] = trimmed;
      } else if (v !== undefined && v !== null) {
        sanitized[k] = v;
      }
    }

    const chosenDiv = divisions.find(d => d.id === sanitized.divisionId);
    let companyId = editingItem?.companyId;
    if (!companyId) {
      try {
        const stored = localStorage.getItem('erp_user') || localStorage.getItem('user');
        if (stored) {
          const parsed = JSON.parse(stored);
          companyId = parsed?.defaultCompanyId || parsed?.companyId;
        }
      } catch { /* ignore */ }
    }
    if (!companyId || companyId === '00000000-0000-0000-0000-000000000001') {
      companyId = '7725aa04-a270-4314-9e82-90949cbe7791';
    }

    const payload: any = {
      ...sanitized,
      companyId,
      divisionId: sanitized.divisionId || divisions[0]?.id || 'div-wd',
      divisionName: chosenDiv?.name || 'Wire Drawing Division',
      status: sanitized.isActive !== false ? 'ACTIVE' : 'INACTIVE',
      isActive: sanitized.isActive !== false,
    };

    try {
      let savedSupplier: any;
      if (isEdit) {
        const res = await apiService.patch(`/procurement/suppliers/${editingItem!.id}`, payload);
        savedSupplier = (res as any)?.data || { ...editingItem, ...payload };
        setSaveResultSuccessTitle('Supplier Updated');
      } else {
        const res = await apiService.post('/procurement/suppliers', payload);
        savedSupplier = (res as any)?.data || payload;
        setSaveResultSuccessTitle('Supplier Registered');
      }

      setSaveResultData({
        title: isEdit ? 'Supplier Profile Updated' : 'Supplier Registered Successfully',
        message: `Supplier master for ${values.name} has been saved to the database`,
        recordType: 'Supplier Code',
        recordCode: savedSupplier.supplierCode || savedSupplier.code || editingItem?.supplierCode || 'SUP-NEW',
        recordName: values.name,
        tags: [
          { label: payload.divisionName, color: 'purple' },
          { label: values.isActive !== false ? 'ACTIVE' : 'INACTIVE', color: values.isActive !== false ? 'green' : 'default' },
        ],
      });
      setSaveResultPhase('success');
      setModalVisible(false);
      fetchSuppliers(page, pageSize);
    } catch (err: any) {
      const serverMsg = err?.response?.data?.message || err?.data?.message || err?.message || 'Failed to save supplier profile';
      const formattedMsg = Array.isArray(serverMsg) ? serverMsg.join(', ') : serverMsg;
      setSaveResultError(formattedMsg);
      setSaveResultRetry(() => () => executeSupplierSave(values));
      setSaveResultPhase('error');
    }
  };

  const openDeleteConfirm = (record: Supplier) => {
    setSupplierToDelete(record);
    setDeleteModalVisible(true);
  };

  // Custom Pixel-Perfect Table Columns for Suppliers
  const columns: ColumnsType<Supplier> = [
    {
      title: 'Supplier',
      key: 'supplier',
      sorter: (a, b) => a.name.localeCompare(b.name),
      render: (_, record) => {
        const divName = record.divisionName || divisions.find(d => d.id === record.divisionId)?.name || 'Wire Drawing Division';
        return (
          <div className="customer-cell-wrapper">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="customer-name-text">{record.name}</span>
              <Tag color="purple" style={{ fontSize: 10, padding: '0 5px', lineHeight: '18px', fontWeight: 600 }}>
                <ApartmentOutlined /> {divName}
              </Tag>
            </div>
            <div className="customer-sub-row">
              <span className="badge-phone">
                <PhoneOutlined /> Phone
              </span>
              <span className="customer-sub-val">{record.phone || '—'}</span>
            </div>
            <div className="customer-sub-row">
              <span className="badge-email">
                <MailOutlined /> Email
              </span>
              <span className="customer-sub-val email-val">{record.email || '—'}</span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Location',
      key: 'location',
      render: (_, record) => {
        const stateName = record.state || record.city || 'Gujarat';
        const isIgst = stateName === 'Gujarat' || record.state?.toLowerCase().includes('inter');
        const gstMode = isIgst ? 'IGST' : 'SGST + CGST';
        const gstin = record.taxNumber || record.supplierCode || '27ABCDE1002F1Z5';
        return (
          <div className="location-cell-wrapper">
            <div className="location-top-row">
              <span className="badge-state">
                <EnvironmentOutlined /> State
              </span>
              <span className="location-state-title">{stateName}</span>
            </div>
            <div className="location-sub-row">
              <span className="badge-gst">
                <AuditOutlined /> GST
              </span>
              <span className="location-sub-val">{gstMode}</span>
            </div>
            <div className="location-sub-row">
              <span className="badge-gstin">
                <BarcodeOutlined /> GSTIN
              </span>
              <span className="location-sub-val">{gstin}</span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Balance',
      key: 'balance',
      render: (_, record) => {
        const youOwe = balanceDueOf(record);
        const unbilled = unbilledOf(record);
        const productsCount = record.items?.length ?? 0;

        return (
          <div className="balance-cell-wrapper">
            <div className="balance-row">
              <Tooltip title="Goods received but not yet invoiced (GRN Clearing)">
                <span className="badge-opening">
                  <WalletOutlined /> Unbilled
                </span>
              </Tooltip>
              <span className="balance-val-normal">PKR {formatDecimal(unbilled)}</span>
            </div>
            <div className="balance-row">
              <span className="badge-you-owe">
                <ArrowDownOutlined /> You Owe
              </span>
              <span className={youOwe > 0.005 ? 'balance-val-due' : 'balance-val-normal'}>
                PKR {formatDecimal(youOwe)}
              </span>
            </div>
            <div className="balance-row">
              <span className="badge-products">
                <ShoppingOutlined /> Products
              </span>
              <span className="balance-val-invoices">{productsCount}</span>
            </div>
          </div>
        );
      },
    },
    {
      title: 'Active',
      key: 'active',
      align: 'center',
      width: 100,
      sorter: (a, b) => a.status.localeCompare(b.status),
      render: (_, record) => (
        <div className="active-cell-wrapper">
          <Switch
            checked={record.status === 'ACTIVE'}
            onChange={(checked) => handleToggleStatus(record, checked)}
            className="customer-active-switch"
          />
        </div>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      align: 'center',
      width: 260,
      render: (_, record) => (
        <div className="action-buttons-group">
          <Tooltip title="Supplier 360 View & History">
            <button
              className="action-btn-square action-btn-view"
              onClick={() => handleView(record)}
            >
              <HistoryOutlined />
            </button>
          </Tooltip>
          <Tooltip title="Edit Supplier">
            <button
              className="action-btn-square action-btn-edit"
              onClick={() => handleEdit(record)}
            >
              <EditOutlined />
            </button>
          </Tooltip>
          <Tooltip title="Delete Supplier">
            <button
              className="action-btn-square action-btn-delete"
              onClick={() => openDeleteConfirm(record)}
            >
              <DeleteOutlined />
            </button>
          </Tooltip>
          <Tooltip title="Print Barcode">
            <button
              className="action-btn-square"
              onClick={() => setPrintModal({ visible: true, supplier: record })}
            >
              <PrinterOutlined />
            </button>
          </Tooltip>
          <ProcurementDocActions load={() => loadProcurementDoc('suppliers', record.id)} />
        </div>
      ),
    },
  ];

  // Pagination calculation
  const totalEntries = total > 0 ? total : displayedSuppliers.length;
  const startEntry = totalEntries === 0 ? 0 : (page - 1) * pageSize + 1;
  const endEntry = Math.min(page * pageSize, totalEntries);
  const totalPages = Math.ceil(totalEntries / pageSize) || 1;

  return (
    <div className="customer-page-container">
      {/* Main White Card */}
      <div className="customer-main-card">
        {/* Card Title */}
        <div className="customer-card-header">
          <CarOutlined className="customer-card-header-icon" />
          <h2 className="customer-card-header-title">Suppliers</h2>
        </div>

        {/* Process Chevron Ribbon (True Interlocking Arrow Pipeline) */}
        <div className="cm-chevron-ribbon">
          <div
            className={`cm-chevron-item chev-all ${activeChevron === 'ALL' ? 'active' : ''}`}
            onClick={() => handleChevronClick('ALL')}
          >
            ALL ({chevronCounts.all})
          </div>
          <div
            className={`cm-chevron-item chev-active ${activeChevron === 'ACTIVE' ? 'active' : ''}`}
            onClick={() => handleChevronClick('ACTIVE')}
          >
            ACTIVE ({chevronCounts.active})
          </div>
          <div
            className={`cm-chevron-item chev-hold ${activeChevron === 'HOLD' ? 'active' : ''}`}
            onClick={() => handleChevronClick('HOLD')}
          >
            TOP RATED ({chevronCounts.topRated})
          </div>
          <div
            className={`cm-chevron-item chev-balance ${activeChevron === 'BALANCE' ? 'active' : ''}`}
            onClick={() => handleChevronClick('BALANCE')}
          >
            YOU OWE ({chevronCounts.youOwe})
          </div>
          <div
            className={`cm-chevron-item chev-inactive ${activeChevron === 'INACTIVE' ? 'active' : ''}`}
            onClick={() => handleChevronClick('INACTIVE')}
          >
            INACTIVE ({chevronCounts.inactive})
          </div>
        </div>

        {/* Distinctive Mint Green Accent Line */}
        <div className="mint-accent-line" />

        {/* 3. Filters Section */}
        <div className="customer-filter-section">
          <div className="filter-header-row">
            <div className="filter-header-left">
              <FilterOutlined className="filter-funnel-icon" />
              <span>Filters</span>
            </div>
            <button className="btn-clear-all" onClick={handleClearAll}>
              <CloseCircleOutlined /> Clear All
            </button>
          </div>

          <div className="filter-boxes-grid">
            {/* Box 1: STATE */}
            <div className="filter-box-item">
              <div className="filter-box-label">
                <BankOutlined className="label-icon" />
                <span>STATE</span>
              </div>
              <Select
                placeholder="All states"
                allowClear
                className="filter-box-select"
                value={filterState}
                onChange={(val) => setFilterState(val)}
              >
                {availableStates.map(st => (
                  <Select.Option key={st} value={st}>{st}</Select.Option>
                ))}
              </Select>
            </div>

            {/* Box 2: STATUS */}
            <div className="filter-box-item">
              <div className="filter-box-label">
                <CheckCircleOutlined className="label-icon" />
                <span>STATUS</span>
              </div>
              <Select
                placeholder="All statuses"
                allowClear
                className="filter-box-select"
                value={filterStatus}
                onChange={(val) => {
                  setFilterStatus(val);
                  setPage(1);
                }}
              >
                {STATUS_OPTIONS.map(st => (
                  <Select.Option key={st} value={st}>{st}</Select.Option>
                ))}
              </Select>
            </div>

            {/* Box 3: BALANCE */}
            <div className="filter-box-item">
              <div className="filter-box-label">
                <WalletOutlined className="label-icon" />
                <span>BALANCE</span>
              </div>
              <Select
                placeholder="Any"
                allowClear
                className="filter-box-select"
                value={filterBalance}
                onChange={(val) => setFilterBalance(val)}
              >
                <Select.Option value="OWE">With Balance Owed</Select.Option>
                <Select.Option value="ZERO">Zero Balance</Select.Option>
              </Select>
            </div>

            {/* Box 4: GST MODE */}
            <div className="filter-box-item">
              <div className="filter-box-label">
                <AuditOutlined className="label-icon" />
                <span>GST MODE</span>
              </div>
              <Select
                placeholder="Any"
                allowClear
                className="filter-box-select"
                value={filterGstMode}
                onChange={(val) => setFilterGstMode(val)}
              >
                {GST_MODES.map(m => (
                  <Select.Option key={m} value={m}>{m}</Select.Option>
                ))}
              </Select>
            </div>
          </div>
        </div>

        {/* 4. Table Controls Bar (Show entries & Search) */}
        <div className="customer-table-controls">
          <div className="entries-control">
            <span>Show</span>
            <Select
              value={pageSize}
              onChange={(val) => {
                setPageSize(val);
                setPage(1);
              }}
              className="entries-select"
            >
              <Select.Option value={10}>10</Select.Option>
              <Select.Option value={25}>25</Select.Option>
              <Select.Option value={50}>50</Select.Option>
              <Select.Option value={100}>100</Select.Option>
            </Select>
            <span>entries</span>
          </div>

          <div className="search-control">
            <span>Search:</span>
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search suppliers..."
              className="search-input"
              allowClear
            />
          </div>
        </div>

        {/* 5. Custom Styled Table */}
        {loading && suppliers.length === 0 ? (
          <GlobalLoading
            title="Loading Suppliers..."
            subtitle="Fetching vendor directory and purchase accounts..."
            badgeText="LIVE DATABASE QUERY"
            minHeight={400}
          />
        ) : (
          <Table
            className="customer-pixel-table"
            columns={columns}
            dataSource={displayedSuppliers}
            rowKey="id"
            loading={loading}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
        )}

        {/* 6. Custom Table Footer / Pagination */}
        <div className="customer-table-footer">
          <div className="showing-entries-text">
            Showing {startEntry} to {endEntry} of {totalEntries} entries
          </div>

          <div className="customer-custom-pagination">
            <button
              className="page-btn"
              disabled={page <= 1}
              onClick={() => setPage(p => Math.max(p - 1, 1))}
            >
              Previous
            </button>
            {Array.from({ length: totalPages }, (_, i) => i + 1).map(p => (
              <button
                key={p}
                className={`page-btn ${page === p ? 'active' : ''}`}
                onClick={() => setPage(p)}
              >
                {p}
              </button>
            ))}
            <button
              className="page-btn"
              disabled={page >= totalPages}
              onClick={() => setPage(p => Math.min(p + 1, totalPages))}
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Create / Edit Supplier Master Modal — Draggable, Resizable, Minimizable, Maximizable */}
      <DraggableResizableModal
        wrapClassName="reference-customer-modal"
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        footer={null}
        width={960}
        height={680}
        title={
          <span>
            <PlusOutlined style={{ marginRight: 6 }} /> {editingItem ? `Edit Supplier: ${editingItem.name}` : '+ Add Supplier'}
          </span>
        }
        infoTooltip="Register a new supplier profile with division, commercial, tax and payment parameters"
        destroyOnHidden
      >

        {/* Modal Form Body */}
        <div className="reference-modal-body">
          <Form form={form} layout="vertical" onFinish={handleSubmit}>
            {/* Row 1: Supplier Name, Contact Person, Phone */}
            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="name"
                  label={
                    <span className="reference-field-label">
                      <BankOutlined className="reference-field-icon" /> Supplier Name <span style={{ color: '#ef4444' }}>*</span>
                    </span>
                  }
                  rules={[{ required: true, message: 'Please enter supplier name' }]}
                >
                  <Input placeholder="Supplier Name" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="contactPerson"
                  label={
                    <span className="reference-field-label">
                      <UserOutlined className="reference-field-icon" /> Contact Person
                    </span>
                  }
                >
                  <Input placeholder="Who to ask for" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="phone"
                  label={
                    <span className="reference-field-label">
                      <PhoneOutlined className="reference-field-icon" /> Phone
                    </span>
                  }
                >
                  <Input placeholder="Phone" />
                </Form.Item>
              </Col>
            </Row>

            {/* Row 2: Division Name (replaces Company ID), Email, Supplier Code */}
            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="divisionId"
                  label={
                    <span className="reference-field-label">
                      <ApartmentOutlined className="reference-field-icon" /> Division Name <span style={{ color: '#ef4444' }}>*</span>
                    </span>
                  }
                  rules={[{ required: true, message: 'Please select division' }]}
                  initialValue={divisions[0]?.id || 'div-wd'}
                >
                  <Select
                    placeholder="Select division..."
                    showSearch
                    optionFilterProp="children"
                  >
                    {divisions.map(d => (
                      <Select.Option key={d.id} value={d.id}>
                        {d.name} {d.code ? `(${d.code})` : ''}
                      </Select.Option>
                    ))}
                  </Select>
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="email"
                  label={
                    <span className="reference-field-label">
                      <MailOutlined className="reference-field-icon" /> Email
                    </span>
                  }
                >
                  <Input type="email" placeholder="Email" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="supplierCode"
                  label={
                    <span className="reference-field-label">
                      <BarcodeOutlined className="reference-field-icon" /> Supplier Code
                    </span>
                  }
                >
                  <Input placeholder="e.g. SUP-001 (Auto if blank)" />
                </Form.Item>
              </Col>
            </Row>

            {/* Row 3: State (decides the GST split), GSTIN, Short Name / Alias */}
            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="state"
                  label={
                    <span className="reference-field-label">
                      <EnvironmentOutlined className="reference-field-icon" /> State (decides the GST split)
                    </span>
                  }
                  initialValue="Gujarat"
                >
                  <Select
                    placeholder="Select state..."
                    allowClear
                    showSearch
                    optionFilterProp="children"
                  >
                    {DEFAULT_STATES.map(st => (
                      <Select.Option key={st} value={st}>{st}</Select.Option>
                    ))}
                  </Select>
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="taxNumber"
                  label={
                    <span className="reference-field-label">
                      <AuditOutlined className="reference-field-icon" /> GSTIN / NTN Number
                    </span>
                  }
                >
                  <Input placeholder="e.g. 27ABCDE1001F1Z5" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="shortName"
                  label={
                    <span className="reference-field-label">
                      <FileTextOutlined className="reference-field-icon" /> Short Name / Alias
                    </span>
                  }
                >
                  <Input placeholder="e.g. Sup1" />
                </Form.Item>
              </Col>
            </Row>

            {/* Row 4: Opening Balance, Credit Days (when their bills fall due), Bank / UPI Details */}
            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="openingBalance"
                  label={
                    <span className="reference-field-label">
                      <WalletOutlined className="reference-field-icon" /> Opening Balance
                    </span>
                  }
                  initialValue={0}
                >
                  <InputNumber style={{ width: '100%' }} min={0} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="creditDays"
                  label={
                    <span className="reference-field-label">
                      <CalendarOutlined className="reference-field-icon" /> Credit Days (when their bills fall due)
                    </span>
                  }
                  initialValue={0}
                >
                  <InputNumber style={{ width: '100%' }} min={0} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={8}>
                <Form.Item
                  name="bankDetails"
                  label={
                    <span className="reference-field-label">
                      <BankOutlined className="reference-field-icon" /> Bank / UPI Details
                    </span>
                  }
                >
                  <Input placeholder="HDFC ****1234 / name@upi" />
                </Form.Item>
              </Col>
            </Row>

            {/* Row 5: Active Toggle Switch */}
            <Row gutter={[16, 12]}>
              <Col span={24}>
                <Form.Item
                  name="isActive"
                  valuePropName="checked"
                  initialValue={true}
                  label={
                    <span className="reference-field-label">
                      <CheckCircleOutlined className="reference-field-icon" /> Active
                    </span>
                  }
                >
                  <Switch
                    checkedChildren="Active"
                    unCheckedChildren="Inactive"
                  />
                </Form.Item>
              </Col>
            </Row>

            {/* Row 6: Address */}
            <Row gutter={[16, 12]}>
              <Col span={24}>
                <Form.Item
                  name="address"
                  label={
                    <span className="reference-field-label">
                      <EnvironmentOutlined className="reference-field-icon" /> Address
                    </span>
                  }
                >
                  <Input.TextArea rows={3} placeholder="Registered office / warehouse address" />
                </Form.Item>
              </Col>
            </Row>

            {/* Optional Collapsible for Additional ERP Commercial Parameters */}
            <Collapse ghost size="small" style={{ marginTop: 4 }}>
              <Collapse.Panel header="Additional ERP Parameters (City, Country, Credit Limit, Lead Time, Rating, Notes)" key="1">
                <Row gutter={[16, 10]}>
                  <Col xs={24} sm={12} md={8}>
                    <Form.Item name="city" label="City" initialValue="Ahmedabad">
                      <Input placeholder="e.g. Ahmedabad / Lahore" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={8}>
                    <Form.Item name="country" label="Country" initialValue="India / Pakistan">
                      <Input placeholder="e.g. India / Pakistan" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={8}>
                    <Form.Item name="creditLimit" label="Credit Limit" initialValue={0}>
                      <InputNumber style={{ width: '100%' }} min={0} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={8}>
                    <Form.Item name="leadTimeDays" label="Lead Time (Days)" initialValue={7}>
                      <InputNumber style={{ width: '100%' }} min={0} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={8}>
                    <Form.Item name="paymentTerms" label="Payment Terms" initialValue={getDefaultSupplierPaymentTerm()}>
                      <AutoComplete
                        options={getPaymentTermOptions()}
                        placeholder="Choose from Settings → Payment Terms or type a term"
                        filterOption={(input, option) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12} md={8}>
                    <Form.Item name="rating" label="Rating (1-5)" initialValue={4}>
                      <Rate />
                    </Form.Item>
                  </Col>
                  <Col span={24}>
                    <Form.Item name="notes" label="Notes / Remarks">
                      <Input.TextArea rows={2} placeholder="Supplier remarks, delivery terms, payment info..." />
                    </Form.Item>
                  </Col>
                </Row>
              </Collapse.Panel>
            </Collapse>

            {/* Footer Buttons matching Reference Screenshot 1 */}
            <div className="reference-modal-footer">
              <Button
                type="primary"
                htmlType="submit"
                icon={<SaveOutlined />}
                className="btn-ref-save"
              >
                Save
              </Button>
              <Button
                icon={<CloseOutlined />}
                className="btn-ref-cancel"
                onClick={() => setModalVisible(false)}
              >
                Cancel
              </Button>
            </div>
          </Form>
        </div>
      </DraggableResizableModal>

      {/* Supplier 360 View Modal (Pixel-Perfect Reference Screenshot 2) */}
      <Modal
        wrapClassName="supplier-360-modal"
        title={null}
        closable={false}
        open={detailVisible}
        onCancel={() => setDetailVisible(false)}
        footer={null}
        width={1160}
        destroyOnClose
      >
        {selectedSupplier && (
          <div>
            {/* Dark Navy Header matching Screenshot */}
            <div className="c360-header">
              <div className="c360-header-title">
                <CarOutlined style={{ fontSize: 18 }} />
                <span>{selectedSupplier.name} — 360 view</span>
              </div>
              <CloseOutlined
                style={{ fontSize: 18, cursor: 'pointer', color: '#ffffff' }}
                onClick={() => setDetailVisible(false)}
              />
            </div>

            {/* Modal Body: Split into Left Sidebar & Right Main Area */}
            <div className="c360-container">
              {/* Left Sidebar */}
              <div className="c360-sidebar">
                {/* Initials Avatar Box (e.g. S2) */}
                <div className="c360-avatar-box">
                  {s360Initials}
                </div>

                {/* Supplier Name */}
                <div className="c360-name">{selectedSupplier.name}</div>

                {/* Status Pill Badge */}
                <div className={`c360-status-pill ${selectedSupplier.status === 'ACTIVE' ? 'c360-status-active' : 'c360-status-inactive'}`}>
                  {selectedSupplier.status === 'ACTIVE' ? 'Active' : selectedSupplier.status}
                </div>

                {/* You Owe Coral/Pink Box */}
                <div className="c360-balance-box">
                  <div className="c360-balance-title">YOU OWE</div>
                  <div className="c360-balance-amount">
                    {ledgerLoading ? '…' : `PKR ${formatDecimal(s360YouOwe)}`}
                  </div>
                </div>

                {/* Supplier Details List with Icons */}
                <div className="c360-info-list">
                  <div className="c360-info-row">
                    <span className="c360-info-label"><UserOutlined style={{ color: '#10b981' }} /> Contact</span>
                    <span className="c360-info-val">{selectedSupplier.contactPerson || '—'}</span>
                  </div>
                  <div className="c360-info-row">
                    <span className="c360-info-label"><PhoneOutlined style={{ color: '#10b981' }} /> Phone</span>
                    <span className="c360-info-val">{selectedSupplier.phone || '—'}</span>
                  </div>
                  <div className="c360-info-row">
                    <span className="c360-info-label"><MailOutlined style={{ color: '#10b981' }} /> Email</span>
                    <span className="c360-info-val">{selectedSupplier.email || '—'}</span>
                  </div>
                  <div className="c360-info-row">
                    <span className="c360-info-label"><EnvironmentOutlined style={{ color: '#10b981' }} /> State</span>
                    <span className="c360-info-val">{selectedSupplier.state || selectedSupplier.city || '—'}</span>
                  </div>
                  <div className="c360-info-row">
                    <span className="c360-info-label"><AuditOutlined style={{ color: '#10b981' }} /> GSTIN</span>
                    <span className="c360-info-val" style={{ fontFamily: 'monospace' }}>
                      {selectedSupplier.taxNumber || '—'}
                    </span>
                  </div>
                  <div className="c360-info-row">
                    <span className="c360-info-label"><BankOutlined style={{ color: '#10b981' }} /> Bank / UPI</span>
                    <span className="c360-info-val">{selectedSupplier.registrationNumber || '—'}</span>
                  </div>
                  <div className="c360-info-row">
                    <span className="c360-info-label"><CalendarOutlined style={{ color: '#10b981' }} /> Supplier since</span>
                    <span className="c360-info-val">
                      {selectedSupplier.createdAt ? dayjs(selectedSupplier.createdAt).format('MMM DD, YYYY') : '—'}
                    </span>
                  </div>
                </div>

                {/* Address Section */}
                <div style={{ fontSize: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, color: 'var(--theme-text-muted, #475569)', marginBottom: 2 }}>
                    <HomeOutlined style={{ color: '#10b981' }} /> Address
                  </div>
                  <div style={{ color: 'var(--theme-text, #0f172a)', fontWeight: 600, paddingLeft: 18 }}>
                    {selectedSupplier.address || [selectedSupplier.city, selectedSupplier.state].filter(Boolean).join(', ') || '—'}
                  </div>
                </div>

                {/* Financial Breakdown Summary (posted AP ledger, PKR) */}
                <div className="c360-fin-list">
                  {[
                    { icon: <ShoppingCartOutlined />, label: 'Invoiced', value: s360TotalPurchased },
                    { icon: <DollarCircleOutlined />, label: 'Paid', value: s360TotalPaid },
                    { icon: <ArrowDownOutlined />, label: 'Debit Notes', value: s360DebitNotes },
                    { icon: <InboxOutlined />, label: 'Unbilled Receipts', value: s360Unbilled },
                  ].map((row) => (
                    <div key={row.label} className="c360-fin-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ color: 'var(--theme-text-muted, #64748b)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        {row.icon} {row.label}
                      </span>
                      <span style={{ fontWeight: 700, color: 'var(--theme-text)' }}>PKR {formatDecimal(row.value)}</span>
                    </div>
                  ))}
                </div>

                {/* Raise Purchase Order CTA Button: opens the real PO form with this supplier */}
                <button className="btn-raise-po" onClick={handleRaisePo}>
                  <ShoppingCartOutlined /> Raise a purchase order
                </button>
              </div>

              {/* Right Main Content Area */}
              <div className="c360-main">
                {/* Navigation Bar */}
                <div className="c360-nav">
                  <div className="c360-tabs">
                    <button
                      className={`c360-tab-btn ${s360ActiveTab === 'overview' ? 'active' : ''}`}
                      onClick={() => setS360ActiveTab('overview')}
                    >
                      <CheckCircleOutlined /> Overview
                    </button>
                    <button
                      className={`c360-tab-btn ${s360ActiveTab === 'orders' ? 'active' : ''}`}
                      onClick={() => setS360ActiveTab('orders')}
                    >
                      <ShoppingCartOutlined /> Purchase Orders <span className="c360-tab-badge">{supplierOrders.length}</span>
                    </button>
                    <button
                      className={`c360-tab-btn ${s360ActiveTab === 'payments' ? 'active' : ''}`}
                      onClick={() => setS360ActiveTab('payments')}
                    >
                      <WalletOutlined /> Payments <span className="c360-tab-badge">{supplierPayments.length}</span>
                    </button>
                    <button
                      className={`c360-tab-btn ${s360ActiveTab === 'ledger' ? 'active' : ''}`}
                      onClick={() => setS360ActiveTab('ledger')}
                    >
                      <HistoryOutlined /> Ledger <span className="c360-tab-badge">{ledger?.entries.length || 0}</span>
                    </button>
                    <button
                      className={`c360-tab-btn ${s360ActiveTab === 'items' ? 'active' : ''}`}
                      onClick={() => setS360ActiveTab('items')}
                    >
                      <AuditOutlined /> Supplied Items <span className="c360-tab-badge">{supplierItems.length}</span>
                    </button>
                  </div>

                  <Button
                    type="primary"
                    className="btn-c360-record-payment"
                    icon={<PlusCircleOutlined />}
                    onClick={openRecordPayment}
                  >
                    Record Payment
                  </Button>
                </div>

                {/* Tab 1: Overview Tab */}
                {s360ActiveTab === 'overview' && (
                  <div>
                    {/* Top 4 KPI Cards */}
                    <div className="c360-kpi-grid-4">
                      <div className="c360-kpi-card">
                        <div className="c360-kpi-title">PURCHASE ORDERS</div>
                        <div className="c360-kpi-val">{supplierOrders.length}</div>
                      </div>
                      <div className="c360-kpi-card">
                        <div className="c360-kpi-title">UNBILLED RECEIPTS</div>
                        <div className="c360-kpi-val">PKR {formatDecimal(s360Unbilled)}</div>
                      </div>
                      <div className="c360-kpi-card">
                        <div className="c360-kpi-title">YOU OWE</div>
                        <div className="c360-kpi-val">PKR {formatDecimal(s360YouOwe)}</div>
                      </div>
                      <div className="c360-kpi-card">
                        <div className="c360-kpi-title">UNPAID INVOICES</div>
                        <div className="c360-kpi-val val-red">
                          {s360UnpaidOrders.count}
                        </div>
                      </div>
                    </div>

                    {/* Second Row 5 Metric Cards */}
                    <div className="c360-kpi-grid-5">
                      <div className="c360-sub-kpi-card">
                        <CalendarOutlined className="c360-sub-kpi-icon" />
                        <div>
                          <div className="c360-sub-kpi-title">FIRST ORDER</div>
                          <div className="c360-sub-kpi-val">{s360FirstOrderDate}</div>
                        </div>
                      </div>
                      <div className="c360-sub-kpi-card">
                        <CalendarOutlined className="c360-sub-kpi-icon" />
                        <div>
                          <div className="c360-sub-kpi-title">LAST ORDER</div>
                          <div className="c360-sub-kpi-val">{s360LastOrderDate}</div>
                        </div>
                      </div>
                      <div className="c360-sub-kpi-card">
                        <InboxOutlined className="c360-sub-kpi-icon" />
                        <div>
                          <div className="c360-sub-kpi-title">RECEIVED ORDERS</div>
                          <div className="c360-sub-kpi-val">{s360ReceivedCount}</div>
                        </div>
                      </div>
                      <div className="c360-sub-kpi-card">
                        <WalletOutlined className="c360-sub-kpi-icon" />
                        <div>
                          <div className="c360-sub-kpi-title">PAYMENTS MADE</div>
                          <div className="c360-sub-kpi-val">{supplierPayments.length}</div>
                        </div>
                      </div>
                      <div className="c360-sub-kpi-card">
                        <AuditOutlined className="c360-sub-kpi-icon" />
                        <div>
                          <div className="c360-sub-kpi-title">DISTINCT ITEMS</div>
                          <div className="c360-sub-kpi-val">{supplierItems.length}</div>
                        </div>
                      </div>
                    </div>

                    {/* Alert Banner */}
                    {s360UnpaidOrders.count > 0 && (
                      <div className="c360-alert-banner">
                        <WarningOutlined style={{ fontSize: 16 }} />
                        <span>
                          {s360UnpaidOrders.count} invoice{s360UnpaidOrders.count === 1 ? ' is' : 's are'} awaiting payment. Balance due: PKR {formatDecimal(s360UnpaidOrders.amount)}.
                        </span>
                      </div>
                    )}

                    {/* Latest Activity Feed */}
                    <div className="c360-activity-header">
                      <HistoryOutlined /> LATEST ACTIVITY
                    </div>
                    <div>
                      {supplierOrders.map((po, idx) => (
                        <div key={po.id || idx} className="c360-activity-item">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <ShoppingCartOutlined style={{ color: '#10b981', fontSize: 16 }} />
                            <span style={{ fontWeight: 600, color: 'var(--theme-text, #0f172a)' }}>{po.poCode}</span>
                            <Tag style={{ fontSize: 11, borderRadius: 10 }}>{(po.status || '').replace(/_/g, ' ')}</Tag>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
                            <span style={{ color: '#64748b', fontSize: 12 }}>
                              {po.orderDate ? dayjs(po.orderDate).format('MMM DD, YYYY') : '—'}
                            </span>
                            <span style={{ fontWeight: 800, fontSize: 13, color: 'var(--theme-text)' }}>
                              {money(po.currencyCode, po.totalAmount)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Tab 2: Purchase Orders Tab */}
                {s360ActiveTab === 'orders' && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
                      <Input
                        placeholder="Search purchase orders..."
                        value={s360SearchText}
                        onChange={(e) => setS360SearchText(e.target.value)}
                        style={{ width: 280 }}
                        allowClear
                      />
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        style={{ backgroundColor: '#181f2c', borderColor: '#181f2c' }}
                        onClick={handleRaisePo}
                      >
                        New Purchase Order
                      </Button>
                    </div>
                    <Table
                      className="c360-subtable"
                      size="small"
                      pagination={false}
                      rowKey="id"
                      dataSource={supplierOrders.filter(o => !s360SearchText || o.poCode.toLowerCase().includes(s360SearchText.toLowerCase()))}
                      columns={[
                        {
                          title: 'PO Code',
                          dataIndex: 'poCode',
                          key: 'poCode',
                          render: (text) => <span style={{ fontWeight: 700, color: 'var(--theme-text, #0f172a)' }}>{text}</span>,
                        },
                        {
                          title: 'Order Date',
                          dataIndex: 'orderDate',
                          key: 'orderDate',
                          render: (d) => (d ? dayjs(d).format('MMM DD, YYYY') : '—'),
                        },
                        {
                          title: 'Total',
                          key: 'totalAmount',
                          align: 'right',
                          render: (_: any, r: SupplierPurchaseOrder) => <span style={{ fontWeight: 700 }}>{money(r.currencyCode, r.totalAmount)}</span>,
                        },
                        {
                          title: 'Paid',
                          key: 'paidAmount',
                          align: 'right',
                          render: (_: any, r: SupplierPurchaseOrder) => <span style={{ color: '#16a34a', fontWeight: 600 }}>{money(r.currencyCode, r.paidAmount)}</span>,
                        },
                        {
                          title: 'Due',
                          key: 'dueAmount',
                          align: 'right',
                          render: (_: any, r: SupplierPurchaseOrder) => <span style={{ color: r.dueAmount > 0 ? '#dc2626' : undefined, fontWeight: 600 }}>{money(r.currencyCode, r.dueAmount)}</span>,
                        },
                        {
                          title: 'Status',
                          dataIndex: 'status',
                          key: 'status',
                          align: 'center',
                          render: (status: string) => <Tag>{(status || '').replace(/_/g, ' ')}</Tag>,
                        },
                      ]}
                    />
                  </div>
                )}

                {/* Tab 3: Payments Tab */}
                {s360ActiveTab === 'payments' && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
                      <span style={{ fontSize: 13, color: '#64748b' }}>
                        Showing payment transactions recorded for this supplier.
                      </span>
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        style={{ backgroundColor: '#10b981', borderColor: '#10b981' }}
                        onClick={openRecordPayment}
                      >
                        Record Payment
                      </Button>
                    </div>
                    {supplierPayments.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--theme-text-muted, #64748b)', borderRadius: 6, border: '1px dashed var(--theme-border, #cbd5e1)' }}>
                        <WalletOutlined style={{ fontSize: 32, marginBottom: 8 }} />
                        <div style={{ fontWeight: 600 }}>No payments recorded yet</div>
                        <div style={{ fontSize: 12 }}>Use "Record Payment" to settle an approved or posted supplier invoice.</div>
                      </div>
                    ) : (
                      <Table
                        className="c360-subtable"
                        size="small"
                        pagination={false}
                        rowKey={(r: SupplierLedgerEntry) => `${r.documentNumber}-${r.date}-${r.debit}`}
                        dataSource={supplierPayments}
                        columns={[
                          { title: 'Date', dataIndex: 'date', key: 'date', render: (d: string) => dayjs(d).format('MMM DD, YYYY') },
                          {
                            title: 'Payment No.',
                            dataIndex: 'documentNumber',
                            key: 'documentNumber',
                            render: (t: string) => <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{t}</span>,
                          },
                          { title: 'Invoice', dataIndex: 'reference', key: 'reference', render: (t: string | null) => t || '—' },
                          {
                            title: 'Amount',
                            key: 'documentAmount',
                            align: 'right',
                            render: (_: any, r: SupplierLedgerEntry) => (r.documentAmount != null ? money(r.currencyCode, r.documentAmount) : '—'),
                          },
                          {
                            title: 'Amount (PKR)',
                            dataIndex: 'debit',
                            key: 'debit',
                            align: 'right',
                            render: (a: number) => <span style={{ fontWeight: 700, color: '#16a34a' }}>PKR {formatDecimal(a)}</span>,
                          },
                        ]}
                      />
                    )}
                  </div>
                )}

                {/* Tab: Supplier Ledger (AP subledger) */}
                {s360ActiveTab === 'ledger' && (
                  <div>
                    <div style={{ fontSize: 13, color: 'var(--theme-text-muted, #64748b)', marginBottom: 14 }}>
                      Posted Accounts Payable entries for this supplier in PKR. Credits increase the balance owed; debits reduce it.
                    </div>
                    <Table
                      className="c360-subtable"
                      size="small"
                      loading={ledgerLoading}
                      pagination={{ pageSize: 15, hideOnSinglePage: true }}
                      rowKey={(r: SupplierLedgerEntry) => `${r.type}-${r.documentNumber}-${r.date}-${r.debit}-${r.credit}`}
                      dataSource={ledger?.entries || []}
                      locale={{ emptyText: 'No posted ledger entries for this supplier yet.' }}
                      columns={[
                        { title: 'Date', dataIndex: 'date', key: 'date', render: (d: string) => dayjs(d).format('MMM DD, YYYY') },
                        {
                          title: 'Type',
                          dataIndex: 'type',
                          key: 'type',
                          render: (t: string) => <Tag color={LEDGER_TYPE_LABEL[t]?.color}>{LEDGER_TYPE_LABEL[t]?.label || t}</Tag>,
                        },
                        {
                          title: 'Document',
                          dataIndex: 'documentNumber',
                          key: 'documentNumber',
                          render: (t: string, r: SupplierLedgerEntry) => (
                            <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>
                              {t}{r.reference ? <span style={{ fontWeight: 400, color: 'var(--theme-text-muted, #64748b)' }}> · {r.reference}</span> : null}
                            </span>
                          ),
                        },
                        {
                          title: 'Document Amount',
                          key: 'documentAmount',
                          align: 'right',
                          render: (_: any, r: SupplierLedgerEntry) => (r.documentAmount != null ? money(r.currencyCode, r.documentAmount) : '—'),
                        },
                        { title: 'Debit (PKR)', dataIndex: 'debit', key: 'debit', align: 'right', render: (v: number) => (v ? formatDecimal(v) : '—') },
                        { title: 'Credit (PKR)', dataIndex: 'credit', key: 'credit', align: 'right', render: (v: number) => (v ? formatDecimal(v) : '—') },
                        {
                          title: 'Balance (PKR)',
                          dataIndex: 'balance',
                          key: 'balance',
                          align: 'right',
                          render: (v: number) => <span style={{ fontWeight: 700 }}>{formatDecimal(v)}</span>,
                        },
                      ]}
                    />
                  </div>
                )}

                {/* Tab 4: Supplied Items Tab */}
                {s360ActiveTab === 'items' && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14 }}>
                      <span style={{ fontSize: 13, color: '#64748b' }}>
                        Items and raw materials contracted with this supplier.
                      </span>
                    </div>
                    <Table
                      className="c360-subtable"
                      size="small"
                      pagination={false}
                      rowKey="id"
                      dataSource={supplierItems}
                      columns={[
                        {
                          title: 'Item Code',
                          dataIndex: 'itemCode',
                          key: 'itemCode',
                          render: (t) => <span style={{ fontWeight: 700, color: 'var(--theme-text, #0f172a)' }}>{t}</span>,
                        },
                        {
                          title: 'Item Description',
                          dataIndex: 'itemName',
                          key: 'itemName',
                        },
                        {
                          title: 'Category',
                          dataIndex: 'category',
                          key: 'category',
                          render: (c) => <Tag>{c || '—'}</Tag>,
                        },
                        {
                          title: 'Standard Price',
                          dataIndex: 'unitPrice',
                          key: 'unitPrice',
                          align: 'right',
                          render: (p) => <span style={{ fontWeight: 700 }}>{money(selectedSupplier?.currencyCode, p)}</span>,
                        },
                        {
                          title: 'Lead Time',
                          dataIndex: 'leadTimeDays',
                          key: 'leadTimeDays',
                          align: 'center',
                          render: (days) => (days != null ? `${days} days` : '—'),
                        },
                        {
                          title: 'Status',
                          dataIndex: 'status',
                          key: 'status',
                          align: 'center',
                          render: (st: string) => <Tag color={(st || 'ACTIVE') === 'ACTIVE' ? 'success' : 'default'}>{st || 'ACTIVE'}</Tag>,
                        },
                      ]}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Record Payment Dialog */}
      <Modal
        title={`Record Payment to ${selectedSupplier?.name}`}
        open={recordPaymentModalVisible}
        onCancel={() => setRecordPaymentModalVisible(false)}
        onOk={handleRecordPaymentSubmit}
        confirmLoading={paymentLoading}
        okText="Record Payment"
        destroyOnClose
      >
        <Form form={paymentForm} layout="vertical">
          <Form.Item
            name="invoiceId"
            label="Invoice"
            rules={[{ required: true, message: 'Select the invoice to pay' }]}
          >
            <Select
              options={(ledger?.openInvoices || []).map((i) => ({
                value: i.id,
                label: `${i.invoiceCode}${i.supplierInvoiceNumber ? ` (${i.supplierInvoiceNumber})` : ''} · Due ${money(i.currencyCode, i.dueAmount)}`,
              }))}
              onChange={(id) => {
                const inv = (ledger?.openInvoices || []).find((i) => i.id === id);
                if (inv) paymentForm.setFieldsValue({ amount: inv.dueAmount });
              }}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, cur) => prev.invoiceId !== cur.invoiceId}>
            {({ getFieldValue }) => {
              const inv = (ledger?.openInvoices || []).find((i) => i.id === getFieldValue('invoiceId'));
              const cur = inv?.currencyCode || 'PKR';
              return (
                <Row gutter={[16, 12]}>
                  <Col xs={24} sm={12}>
                    <Form.Item
                      name="amount"
                      label={`Payment Amount (${cur})`}
                      rules={[
                        { required: true, message: 'Enter the payment amount' },
                        {
                          validator: (_: any, v: number) =>
                            inv && Number(v) > inv.dueAmount + 0.005
                              ? Promise.reject(new Error(`Cannot exceed the amount due (${money(cur, inv.dueAmount)})`))
                              : Promise.resolve(),
                        },
                      ]}
                    >
                      <InputNumber style={{ width: '100%' }} min={0.01} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} sm={12}>
                    <Form.Item name="whtAmount" label={`Withholding Tax (${cur})`} initialValue={0}>
                      <InputNumber style={{ width: '100%' }} min={0} />
                    </Form.Item>
                  </Col>
                </Row>
              );
            }}
          </Form.Item>
          <Row gutter={[16, 12]}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="paymentDate"
                label="Payment Date"
                rules={[{ required: true, message: 'Select the payment date' }]}
              >
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="paymentMode" label="Payment Method" initialValue="BANK_TRANSFER">
                <Select options={PAYMENT_MODE_OPTIONS} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="reference" label="Cheque No. / Transaction Reference">
            <Input placeholder="e.g. cheque number or bank reference" />
          </Form.Item>
          <Form.Item name="notes" label="Remarks">
            <Input.TextArea rows={2} placeholder="Optional" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Import CSV Modal */}
      <Modal
        title="Import Suppliers from CSV"
        open={importModalVisible}
        onCancel={() => setImportModalVisible(false)}
        footer={[
          <Button key="close" onClick={() => setImportModalVisible(false)}>Cancel</Button>,
          <Button key="template" icon={<DownloadOutlined />} onClick={handleDownloadTemplate}>Download Sample CSV</Button>,
        ]}
      >
        <div style={{ padding: '10px 0' }}>
          <p style={{ color: '#4b5563', fontSize: 13, marginBottom: 16 }}>
            Upload a valid supplier CSV file containing columns: <code>supplierCode, name, phone, email, state, city, taxNumber, creditLimit</code>.
          </p>
          <Upload.Dragger
            accept=".csv"
            showUploadList={false}
            customRequest={({ file, onSuccess }) => {
              const reader = new FileReader();
              reader.onload = async (e) => {
                try {
                  const text = e.target?.result as string;
                  const lines = text.split('\n').filter(Boolean);
                  if (lines.length <= 1) {
                    message.error('CSV file has no data rows');
                    return;
                  }
                  message.success(`Parsed ${lines.length - 1} supplier rows from CSV.`);
                  setImportModalVisible(false);
                  fetchSuppliers(1, pageSize);
                  if (onSuccess) onSuccess('ok');
                } catch {
                  message.error('Error processing CSV');
                }
              };
              reader.readAsText(file as Blob);
            }}
          >
            <p className="ant-upload-drag-icon">
              <InboxOutlined style={{ fontSize: 40, color: '#2ecc71' }} />
            </p>
            <p className="ant-upload-text">Click or drag CSV file to this area to import</p>
            <p className="ant-upload-hint">Support for single supplier batch upload (.csv)</p>
          </Upload.Dragger>
        </div>
      </Modal>

      {/* Barcode Print Component */}
      <BarcodePrint
        open={printModal.visible}
        onClose={() => setPrintModal({ visible: false, supplier: null })}
        itemCode={printModal.supplier?.supplierCode || ''}
        itemName={printModal.supplier?.name || ''}
        barcode={null}
        companyName="PWI ERP"
      />

      {/* Enterprise Delete Confirmation & Error Resolution Dialog */}
      <DeleteConfirmModal
        open={deleteModalVisible}
        itemType="Supplier"
        itemCode={supplierToDelete?.supplierCode}
        itemName={supplierToDelete?.name}
        description="Permanent deletion is blocked automatically if this supplier has purchase orders, invoices, RFQs, or material receipts."
        onConfirm={async () => {
          if (!supplierToDelete) return;
          await apiService.delete(`/procurement/suppliers/${supplierToDelete.id}`);
          message.success('Supplier deleted successfully');
          setDeleteModalVisible(false);
          setSupplierToDelete(null);
          fetchSuppliers(page, pageSize);
        }}
        onCancel={() => {
          setDeleteModalVisible(false);
          setSupplierToDelete(null);
        }}
        onDeactivateInstead={
          supplierToDelete?.status === 'ACTIVE'
            ? async () => {
                await apiService.patch(`/procurement/suppliers/${supplierToDelete.id}`, { status: 'INACTIVE' });
                message.success('Supplier deactivated successfully');
                setDeleteModalVisible(false);
                setSupplierToDelete(null);
                fetchSuppliers(page, pageSize);
              }
            : undefined
        }
        deactivateLabel="Deactivate Supplier Instead"
      />

      {/* Enterprise Pre-Save Confirmation Dialog */}
      <Modal
        open={confirmSaveVisible}
        zIndex={2500}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 16, fontWeight: 700, color: '#3b82f6' }}>
            <SaveOutlined style={{ fontSize: 18 }} />
            <span>{editingItem ? 'Confirm Supplier Update' : 'Confirm New Supplier Registration'}</span>
          </div>
        }
        centered
        width={500}
        onCancel={() => setConfirmSaveVisible(false)}
        footer={[
          <Button key="cancel" onClick={() => setConfirmSaveVisible(false)}>
            Cancel
          </Button>,
          <Button
            key="submit"
            type="primary"
            icon={<SaveOutlined />}
            style={{ background: '#2563eb', borderColor: '#2563eb' }}
            onClick={() => executeSupplierSave(pendingSupplierValues)}
          >
            {editingItem ? 'Yes, Update Supplier' : 'Yes, Create Supplier'}
          </Button>,
        ]}
      >
        <div style={{ padding: '12px 0' }}>
          <p style={{ fontSize: 14, marginBottom: 16, color: 'var(--cm-text-primary, #1e293b)' }}>
            Are you sure you want to {editingItem ? 'update details for' : 'register new master profile for'}{' '}
            <strong style={{ color: '#2563eb', fontSize: 15 }}>{pendingSupplierValues?.name}</strong>?
          </p>
          <div style={{
            background: 'rgba(30, 41, 59, 0.05)',
            border: '1px solid rgba(226, 232, 240, 0.4)',
            borderRadius: 8,
            padding: '12px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            fontSize: 13,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>Contact Person:</span>
              <strong>{pendingSupplierValues?.contactPerson || 'N/A'}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>Phone:</span>
              <strong>{pendingSupplierValues?.phone || 'N/A'}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>Payment Terms:</span>
              <strong>{pendingSupplierValues?.paymentTerms || getDefaultSupplierPaymentTerm()}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>Status:</span>
              <Tag color={pendingSupplierValues?.isActive !== false ? 'green' : 'default'}>
                {pendingSupplierValues?.isActive !== false ? 'ACTIVE' : 'INACTIVE'}
              </Tag>
            </div>
          </div>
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
    </div>
  );
};

export default SupplierManagement;
