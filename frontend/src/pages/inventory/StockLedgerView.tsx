import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Input,
  Select,
  DatePicker,
  Button,
  Tag,
  Modal,
  Descriptions,
  Tooltip,
  Row,
  Col,
  Space,
  Typography,
  App,
  theme,
} from 'antd';
import { optionsForDivision } from './divisionOptions';
import {
  DownloadOutlined,
  UploadOutlined,
  FilePdfOutlined,
  PrinterOutlined,
  ReloadOutlined,
  EyeOutlined,
  SearchOutlined,
  FilterOutlined,
  ClearOutlined,
  DownOutlined,
  DatabaseOutlined,
  CalendarOutlined,
  AppstoreOutlined,
  HomeOutlined,
  TagOutlined,
  SwapOutlined,
  CalculatorOutlined,
  DeploymentUnitOutlined,
  FileTextOutlined,
  CommentOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import apiService from '../../services/api';
import { DivisionFilterSelect, useDivisionFilter } from '../../hooks/useDivisionFilter';
import PageHeader from '../../components/shared/PageHeader';
import { formatNumber } from '../../utils/numberFormat';
import {
  ERPTable, DirectionTag, TableActions, ItemBadge,
  PriorityTierBadge, PriorityTierFilter, priorityTierLabel, type PriorityTier,
} from '../../components/shared';

const { Text } = Typography;
dayjs.extend(utc);
const inPakistan = (date?: string) => dayjs(date).utcOffset(300);
const { RangePicker } = DatePicker;

const TRANSACTION_TYPES = [
  { value: 'PRODUCTION_RECEIPT', label: 'Production Receipt' },
  { value: 'PRODUCTION_CONSUMPTION', label: 'Production Consumption' },
  { value: 'PRODUCTION_SCRAP', label: 'Production Scrap' },
  { value: 'TRANSFER_IN', label: 'Transfer In' },
  { value: 'TRANSFER_OUT', label: 'Transfer Out' },
  { value: 'ADJUSTMENT_IN', label: 'Adjustment In' },
  { value: 'ADJUSTMENT_OUT', label: 'Adjustment Out' },
  { value: 'RECEIPT', label: 'Receipt' },
  { value: 'ISSUE', label: 'Issue' },
  { value: 'OPENING', label: 'Opening' },
];

const DIRECTION_OPTIONS = [
  { value: 'IN', label: 'IN' },
  { value: 'OUT', label: 'OUT' },
];

const txTypeColorMap: Record<string, string> = {
  RECEIPT: 'green',
  PRODUCTION_RECEIPT: 'green',
  ISSUE: 'red',
  PRODUCTION_CONSUMPTION: 'orange',
  PRODUCTION_SCRAP: 'volcano',
  TRANSFER_OUT: 'blue',
  TRANSFER_IN: 'cyan',
  ADJUSTMENT_IN: 'purple',
  ADJUSTMENT_OUT: 'gold',
  OPENING: 'default',
};

function formatTxType(type: string): string {
  if (!type) return '—';
  return type
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

interface LedgerEntry {
  id: string;
  transactionDate: string;
  item?: { id: string; name: string; itemCode: string; description?: string; priorityTier?: PriorityTier };
  warehouse?: { id: string; name: string; warehouseCode?: string };
  location?: { id: string; name: string };
  transactionType: string;
  direction: string;
  quantity: number | string;
  balanceAfter?: number | string | null;
  uom?: { id: string; code: string; name: string };
  referenceType: string;
  referenceId?: string;
  referenceNumber?: string;
  batchNumber?: string;
  serialNumber?: string;
  notes?: string;
  createdBy?: { id: string; firstName: string; lastName: string };
}

interface WarehouseOption {
  id: string;
  name: string;
}

const STORE_TRANSACTIONS = [
  ...TRANSACTION_TYPES,
  ...['MATERIAL_ISSUE', 'RETURN_OUT', 'HOLDING_RETURN', 'PRODUCTION_REVERSAL', 'SALES_RETURN']
    .map(value => ({ value, label: formatTxType(value) })),
];

interface AppliedFilters {
  search: string;
  warehouseId?: string;
  transactionType?: string;
  direction?: string;
  priorityTier?: PriorityTier;
  dateRange: [any, any] | null;
}

const StockLedgerView: React.FC<{ storeLedger?: boolean }> = ({ storeLedger = false }) => {
  const { token } = theme.useToken();
  const title = storeLedger ? 'Store Stock Ledger' : 'Stock Ledger';
  const fileName = storeLedger ? 'store-stock-ledger' : 'stock-ledger';
  const endpoint = storeLedger ? '/inventory/reports/store-ledger' : '/inventory/reports/ledger';
  const requestId = React.useRef(0);
  const { message } = App.useApp();

  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Draft filters. The ledger is queried only with `applied`, set by Apply Filters.
  const [search, setSearch] = useState('');
  const [filterWarehouse, setFilterWarehouse] = useState<string | undefined>(undefined);
  const [filterTxType, setFilterTxType] = useState<string | undefined>(undefined);
  const [filterDirection, setFilterDirection] = useState<string | undefined>(undefined);
  // Default initial ledger load to weekly (Last 7 Days); pick dates/month or Clear Filters to widen
  const [dateRange, setDateRange] = useState<[any, any] | null>(() => [
    inPakistan().subtract(6, 'day'),
    inPakistan(),
  ]);
  const [filterTier, setFilterTier] = useState<PriorityTier | undefined>(undefined);
  const [applied, setApplied] = useState<AppliedFilters>({ search: '', dateRange });

  // UI state
  const [filtersCollapsed, setFiltersCollapsed] = useState(false);
  const [importModalVisible, setImportModalVisible] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [selectedEntry, setSelectedEntry] = useState<LedgerEntry | null>(null);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (applied.search) count++;
    if (applied.warehouseId) count++;
    if (applied.transactionType) count++;
    if (applied.direction) count++;
    if (applied.priorityTier) count++;
    if (applied.dateRange && (applied.dateRange[0] || applied.dateRange[1])) count++;
    return count;
  }, [applied]);

  const fetchWarehouses = async () => {
    try {
      const res = await apiService.get<{ data: WarehouseOption[] }>(storeLedger ? `${endpoint}/warehouses` : '/warehouses', { limit: 500 });
      setWarehouses(Array.isArray(res?.data) ? res.data : []);
    } catch {
      // ignore
    }
  };

  // Division filter: one division's ledger at a time (All Divisions optional).
  const divisionFilter = useDivisionFilter();
  const { divisionParam, ready: divisionReady } = divisionFilter;

  const availableWarehouses = divisionReady ? optionsForDivision(warehouses, divisionParam) : [];

  const fetchEntries = useCallback(async (pageNum: number = 1, curPageSize: number = pageSize) => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: curPageSize };
      if (applied.search) params.search = applied.search;
      if (applied.warehouseId) params.warehouseId = applied.warehouseId;
      if (divisionParam) params.divisionId = divisionParam;
      if (applied.transactionType) params.transactionType = applied.transactionType;
      if (applied.direction) params.direction = applied.direction;
      if (applied.priorityTier) params.priorityTier = applied.priorityTier;
      const range = applied.dateRange;
      if (range && range[0]) params.dateFrom = `${range[0].format('YYYY-MM-DD')}T00:00:00+05:00`;
      if (range && range[1]) params.dateTo = `${range[1].format('YYYY-MM-DD')}T23:59:59.999+05:00`;
      const response = await apiService.get<{ data: LedgerEntry[]; total: number }>(endpoint, params);
      if (id !== requestId.current) return;
      setEntries(response.data || []);
      setTotal(response.total || 0);
    } catch {
      if (id !== requestId.current) return;
      setEntries([]);
      setTotal(0);
      message.error('Could not load the stock ledger. Please try again.');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [applied, divisionParam, pageSize, endpoint, message]);

  useEffect(() => {
    fetchWarehouses();
  }, []);

  useEffect(() => {
    if (!divisionReady) return;
    fetchEntries(page, pageSize);
  }, [page, pageSize, fetchEntries, divisionReady]);

  // A new `applied` object always triggers one fetch, even when nothing changed.
  const handleApplyFilters = () => {
    setApplied({
      search: search.trim(),
      warehouseId: filterWarehouse,
      transactionType: filterTxType,
      direction: filterDirection,
      priorityTier: filterTier,
      dateRange,
    });
    setPage(1);
  };

  const handleResetFilters = () => {
    setSearch('');
    setFilterWarehouse(undefined);
    setFilterTxType(undefined);
    setFilterDirection(undefined);
    setFilterTier(undefined);
    setDateRange(null);
    setApplied({ search: '', dateRange: null });
    setPage(1);
  };

  const handleRefresh = () => {
    void fetchEntries(page, pageSize);
  };

  // CSV Export
  const handleExport = () => {
    if (!entries.length) {
      message.warning('No stock ledger transactions to export');
      return;
    }
    const headers = [
      'Date & Time (PKT)',
      'Item Code',
      'Item Name',
      'Priority Tier',
      'Warehouse',
      'Location',
      'Transaction Type',
      'Direction',
      'Quantity',
      'Balance',
      'UOM',
      'Reference Number',
      'Reference Type',
      'Batch Number',
      'Notes',
    ];
    const rows = entries.map((e) => [
      e.transactionDate ? inPakistan(e.transactionDate).format('YYYY-MM-DD HH:mm:ss') : '',
      `"${(e.item?.itemCode || '').replace(/"/g, '""')}"`,
      `"${(e.item?.name || '').replace(/"/g, '""')}"`,
      `"${e.item ? priorityTierLabel(e.item.priorityTier) : ''}"`,
      `"${(e.warehouse?.name || '').replace(/"/g, '""')}"`,
      `"${(e.location?.name || '').replace(/"/g, '""')}"`,
      `"${formatTxType(e.transactionType).replace(/"/g, '""')}"`,
      `"${e.direction || ''}"`,
      Number(e.quantity).toFixed(2),
      e.balanceAfter != null ? Number(e.balanceAfter).toFixed(2) : '',
      `"${e.uom?.code || ''}"`,
      `"${(e.referenceNumber || '').replace(/"/g, '""')}"`,
      `"${formatTxType(e.referenceType || '').replace(/"/g, '""')}"`,
      `"${(e.batchNumber || '').replace(/"/g, '""')}"`,
      `"${(e.notes || '').replace(/"/g, '""')}"`,
    ]);
    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${fileName}-${inPakistan().format('YYYY-MM-DD')}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    message.success('Exported stock ledger entries to CSV');
  };

  // PDF Export
  const exportPdf = async () => {
    if (!entries.length) {
      message.warning('No ledger entries to export to PDF');
      return;
    }
    setPdfLoading(true);
    try {
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      doc.setFontSize(14);
      doc.setTextColor(33);
      doc.text(`${title} Report`, 40, 36);
      doc.setFontSize(9);
      doc.setTextColor(120);
      const dateStr = inPakistan().format('DD MMM YYYY, HH:mm [PKT]');
      doc.text(`Generated: ${dateStr} · Entries on this page: ${entries.length}`, 40, 50);

      const head = [
        ['Date & Time', 'Item Code', 'Item Name', 'Priority Tier', 'Warehouse', 'Location', 'Type', 'Dir', 'Quantity', 'Balance', 'UOM', 'Reference']
      ];

      const body = entries.map((e) => [
        e.transactionDate ? inPakistan(e.transactionDate).format('YYYY-MM-DD HH:mm') : '—',
        e.item?.itemCode || '—',
        e.item?.name || '—',
        e.item ? priorityTierLabel(e.item.priorityTier) : '—',
        e.warehouse?.name || '—',
        e.location?.name || '—',
        formatTxType(e.transactionType),
        e.direction || '—',
        formatNumber(e.quantity, 2),
        e.balanceAfter != null ? formatNumber(e.balanceAfter, 2) : '—',
        e.uom?.code || '—',
        e.referenceNumber || (e.referenceType ? formatTxType(e.referenceType) : '—'),
      ]);

      autoTable(doc, {
        head,
        body,
        startY: 60,
        styles: { fontSize: 8, cellPadding: 4 },
        headStyles: { fillColor: token.colorPrimary, textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: token.colorPrimaryBg },
      });

      const pageCount = (doc as any).internal.getNumberOfPages();
      for (let i = 1; i <= pageCount; i += 1) {
        doc.setPage(i);
        doc.setFontSize(8);
        doc.setTextColor(140);
        doc.text(
          `Page ${i} of ${pageCount}`,
          doc.internal.pageSize.getWidth() - 40,
          doc.internal.pageSize.getHeight() - 15,
          { align: 'right' }
        );
      }
      doc.save(`${fileName}-${inPakistan().format('YYYY-MM-DD')}.pdf`);
      message.success(`Exported ${entries.length} ledger entries to PDF`);
    } catch (err: any) {
      message.error(err?.message || 'PDF export failed');
    } finally {
      setPdfLoading(false);
    }
  };

  // Clean Print Layout
  const handlePrint = () => {
    if (!entries.length) {
      message.warning('No ledger entries to print');
      return;
    }
    const rowHtml = entries.map((e) => {
      const dateFormatted = e.transactionDate ? inPakistan(e.transactionDate).format('YYYY-MM-DD HH:mm') : '—';
      const itemName = e.item?.name || e.item?.itemCode || '—';
      const itemCode = e.item?.itemCode || '—';
      const whName = e.warehouse?.name || '—';
      const typeStr = formatTxType(e.transactionType);
      const isDirIn = String(e.direction).toUpperCase() === 'IN';
      const dirColor = isDirIn ? token.colorSuccess : token.colorError;
      const refStr = e.referenceNumber || e.referenceType || '—';

      return `<tr>
        <td>${dateFormatted}</td>
        <td><strong>${itemCode.replace(/[<>&]/g, '')}</strong><br/><span style="color:${token.colorTextSecondary};font-size:10.5px;">${itemName.replace(/[<>&]/g, '')}</span></td>
        <td>${e.item ? priorityTierLabel(e.item.priorityTier) : '—'}</td>
        <td>${whName.replace(/[<>&]/g, '')}</td>
        <td>${typeStr}</td>
        <td style="color:${dirColor}; font-weight:600;">${isDirIn ? '↑ IN' : '↓ OUT'}</td>
        <td style="text-align:right; font-family:monospace; font-weight:600;">${formatNumber(e.quantity, 2)}</td>
        <td>${e.uom?.code || ''}</td>
        <td>${refStr.replace(/[<>&]/g, '')}</td>
      </tr>`;
    }).join('');

    const html = `<!doctype html>
    <html>
    <head>
      <title>${title} Report</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 20px; color: ${token.colorText}; }
        h1 { font-size: 18px; margin: 0 0 4px 0; }
        p { font-size: 11px; color: ${token.colorTextSecondary}; margin: 0 0 14px 0; }
        table { border-collapse: collapse; width: 100%; font-size: 11px; }
        th, td { border: 1px solid ${token.colorBorder}; padding: 5px 8px; text-align: left; }
        th { background: ${token.colorFillSecondary}; font-weight: 600; color: ${token.colorText}; }
        tbody tr:nth-child(even) { background: ${token.colorFillAlter}; }
        @media print {
          @page { size: landscape; margin: 10mm; }
          body { margin: 0; }
        }
      </style>
    </head>
    <body>
      <h1>${title} Report</h1>
      <p>Generated on ${inPakistan().format('DD MMM YYYY, HH:mm [PKT]')} · ${entries.length} record(s)</p>
      <table>
        <thead>
          <tr>
            <th>Date & Time</th>
            <th>Item</th>
            <th>Priority Tier</th>
            <th>Warehouse</th>
            <th>Transaction Type</th>
            <th>Direction</th>
            <th style="text-align:right;">Quantity</th>
            <th>UOM</th>
            <th>Reference</th>
          </tr>
        </thead>
        <tbody>
          ${rowHtml}
        </tbody>
      </table>
      <script>
        window.onload = function() {
          window.print();
        };
      </script>
    </body>
    </html>`;

    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const w = window.open(url, '_blank');
    if (!w) message.warning('Popup blocked — please allow popups for printing.');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  const columns: ColumnsType<LedgerEntry> = [
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <CalendarOutlined style={{ color: token.colorPrimary }} />
          <span>Date & Time</span>
        </span>
      ),
      dataIndex: 'transactionDate',
      key: 'transactionDate',
      width: 125,
      render: (v: string) => {
        if (!v) return <span style={{ color: token.colorTextSecondary }}>—</span>;
        const d = inPakistan(v);
        return (
          <div style={{ whiteSpace: 'nowrap', lineHeight: 1.3 }}>
            <div style={{ fontWeight: 500, fontSize: 12 }}>{d.format('DD MMM YYYY')}</div>
            <div style={{ fontSize: 10.5, color: token.colorTextSecondary }}>
              {d.format('HH:mm:ss')}
            </div>
          </div>
        );
      },
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <AppstoreOutlined style={{ color: token.colorPrimary }} />
          <span>Item / Product</span>
        </span>
      ),
      key: 'item',
      width: 195,
      render: (_, r) => {
        if (!r.item) return <span style={{ color: token.colorTextSecondary }}>—</span>;
        const itemName = r.item.name || r.item.itemCode;
        const itemCode = r.item.itemCode;
        const hasDiffCode = itemCode && itemName && itemCode !== itemName;
        return (
          <div style={{ maxWidth: 190, lineHeight: 1.25 }}>
            <ItemBadge item={r.item} fallback="—" />
            {hasDiffCode && (
              <div
                style={{
                  fontSize: 10.5,
                  color: token.colorTextSecondary,
                  marginLeft: 14,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={itemCode}
              >
                {itemCode}
              </div>
            )}
            <PriorityTierBadge tier={r.item.priorityTier} style={{ marginTop: token.marginXXS }} />
          </div>
        );
      },
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <HomeOutlined style={{ color: token.colorPrimary }} />
          <span>Warehouse</span>
        </span>
      ),
      key: 'warehouse',
      width: 135,
      render: (_, r) => {
        if (!r.warehouse) return <span style={{ color: token.colorTextSecondary }}>—</span>;
        return (
          <div style={{ lineHeight: 1.3 }}>
            <div style={{ fontWeight: 500, fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.warehouse.name}>
              {r.warehouse.name}
            </div>
            {r.location?.name && (
              <div style={{ fontSize: 10.5, color: token.colorTextSecondary, whiteSpace: 'nowrap' }}>
                Loc: {r.location.name}
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <TagOutlined style={{ color: token.colorPrimary }} />
          <span>Transaction</span>
        </span>
      ),
      key: 'transaction',
      width: 165,
      render: (_, r) => {
        const color = txTypeColorMap[r.transactionType] || 'default';
        return (
          <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
            <Tag color={color} className="erp-table-tag" style={{ margin: 0, fontSize: 11, lineHeight: '18px' }}>
              {formatTxType(r.transactionType)}
            </Tag>
            <DirectionTag direction={r.direction} />
          </div>
        );
      },
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <CalculatorOutlined style={{ color: token.colorPrimary }} />
          <span>Quantity</span>
        </span>
      ),
      dataIndex: 'quantity',
      key: 'quantity',
      width: 100,
      align: 'right',
      render: (v: unknown, r) => {
        const isOut = r.direction === 'OUT';
        const num = formatNumber(v, 2);
        return (
          <span
            style={{
              fontWeight: 600,
              fontFamily: "'SF Mono', 'Cascadia Code', monospace",
              fontSize: 12.5,
              color: isOut ? token.colorError : token.colorSuccess,
              whiteSpace: 'nowrap',
            }}
          >
            {isOut ? `-${num}` : `+${num}`}
          </span>
        );
      },
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <DatabaseOutlined style={{ color: token.colorPrimary }} />
          <span>Balance</span>
        </span>
      ),
      key: 'balance',
      width: 110,
      align: 'right',
      render: (_, r) => {
        if (r.balanceAfter === undefined || r.balanceAfter === null) {
          return <span style={{ color: token.colorTextSecondary }}>—</span>;
        }
        const bal = Number(r.balanceAfter);
        const isNeg = bal < 0;
        return (
          <span
            style={{
              fontWeight: 700,
              fontFamily: "'SF Mono', 'Cascadia Code', monospace",
              fontSize: 12.5,
              color: isNeg ? token.colorError : token.colorText,
              whiteSpace: 'nowrap',
            }}
          >
            {formatNumber(bal, 2)}
          </span>
        );
      },
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <DeploymentUnitOutlined style={{ color: token.colorPrimary }} />
          <span>UOM</span>
        </span>
      ),
      dataIndex: ['uom', 'code'],
      key: 'uomCode',
      width: 65,
      align: 'center',
      render: (v: string) => (
        <Tag style={{ margin: 0, fontSize: 10.5, padding: '0 5px', borderRadius: 4 }}>
          {v || '—'}
        </Tag>
      ),
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <FileTextOutlined style={{ color: token.colorPrimary }} />
          <span>Reference</span>
        </span>
      ),
      key: 'reference',
      width: 150,
      ellipsis: true,
      render: (_, r) => {
        const refNum = r.referenceNumber;
        const refType = r.referenceType ? formatTxType(r.referenceType) : '';
        const displayRef = refNum || (refType || '—');

        return (
          <div style={{ lineHeight: 1.3 }}>
            <Tooltip title={refNum || refType || r.referenceId || '—'}>
              <div
                style={{
                  fontWeight: refNum ? 600 : 500,
                  fontFamily: refNum ? "'SF Mono', 'Cascadia Code', monospace" : 'inherit',
                  fontSize: refNum ? 12 : 11.5,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  color: refNum ? token.colorText : token.colorTextSecondary,
                }}
              >
                {displayRef}
              </div>
            </Tooltip>
            {refNum && refType && (
              <div style={{ fontSize: 10.5, color: token.colorTextSecondary, whiteSpace: 'nowrap' }}>
                {refType}
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <CommentOutlined style={{ color: token.colorPrimary }} />
          <span>Notes</span>
        </span>
      ),
      dataIndex: 'notes',
      key: 'notes',
      width: 130,
      ellipsis: true,
      responsive: ['lg'],
      render: (v: string) => (
        <Tooltip title={v || undefined}>
          <span style={{ color: v ? token.colorText : token.colorTextSecondary, fontSize: 11.5 }}>
            {v || '—'}
          </span>
        </Tooltip>
      ),
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <SettingOutlined style={{ color: token.colorPrimary }} />
          <span>Actions</span>
        </span>
      ),
      key: 'actions',
      width: 65,
      fixed: 'right',
      align: 'center',
      render: (_, r) => (
        <TableActions>
          <Tooltip title="View Transaction Details">
            <Button
              type="text"
              size="small"
              icon={<EyeOutlined />}
              onClick={() => setSelectedEntry(r)}
            />
          </Tooltip>
        </TableActions>
      ),
    },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: token.marginLG, fontVariantNumeric: 'tabular-nums' }}>
      {/* ── Single Main Page Header Meta with Actions ───────────────── */}
      <PageHeader
        icon={<DatabaseOutlined />}
        title={title}
        subtitle={storeLedger ? 'Store items, consumables, spares and raw materials in general and raw material warehouses.' : 'Real-time material transactions, audit trail, and stock movements.'}
        extra={
          <>
            <Tag color="blue" style={{ borderRadius: 10, margin: 0, fontWeight: 500 }}>
              {total || 0} records
            </Tag>

            <Tooltip title="Export this page to CSV">
              <Button
                icon={<DownloadOutlined />}
                onClick={handleExport}
                disabled={loading || !entries.length}
              >
                CSV
              </Button>
            </Tooltip>

            {!storeLedger && <Tooltip title="Batch import restricted for audit compliance">
              <Button
                icon={<UploadOutlined />}
                onClick={() => setImportModalVisible(true)}
              >
                Import
              </Button>
            </Tooltip>}

            <Tooltip title="Export this page to PDF">
              <Button
                icon={<FilePdfOutlined />}
                onClick={exportPdf}
                loading={pdfLoading}
                disabled={loading || !entries.length}
              >
                PDF
              </Button>
            </Tooltip>

            <Tooltip title="Print this page">
              <Button
                icon={<PrinterOutlined />}
                onClick={handlePrint}
                disabled={loading || !entries.length}
              >
                Print
              </Button>
            </Tooltip>

            <Tooltip title="Refresh ledger entries">
              <Button
                icon={<ReloadOutlined />}
                onClick={handleRefresh}
                loading={loading}
              >
                Refresh
              </Button>
            </Tooltip>
          </>
        }
      />

      {/* ── Collapsible Filters Section ─────────────────────────────────── */}
      <div className={`erp-collapsible-filters ${!filtersCollapsed ? 'erp-collapsible-filters--expanded' : ''}`}>
        <div className="erp-collapsible-filters__header">
          <div
            className="erp-collapsible-filters__toggle"
            onClick={() => setFiltersCollapsed((prev) => !prev)}
            role="button"
            aria-expanded={!filtersCollapsed}
            tabIndex={0}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                setFiltersCollapsed(prev => !prev);
              }
            }}
          >
            <FilterOutlined style={{ color: token.colorPrimary }} />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="erp-collapsible-filters__badge">
                {activeFilterCount} active
              </span>
            )}
            <DownOutlined
              style={{
                fontSize: 10,
                marginLeft: 4,
                transition: 'transform 0.2s',
                transform: filtersCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
              }}
            />
          </div>

          <Space size={8}>
            <DivisionFilterSelect filter={divisionFilter} onChange={() => {
              setFilterWarehouse(undefined);
              setApplied((prev) => (prev.warehouseId ? { ...prev, warehouseId: undefined } : prev));
              setEntries([]);
              setTotal(0);
              setPage(1);
            }} />
            {activeFilterCount > 0 && (
              <Button
                type="text"
                size="small"
                icon={<ClearOutlined />}
                onClick={handleResetFilters}
                style={{ fontSize: 12, color: token.colorTextSecondary }}
              >
                Clear Filters
              </Button>
            )}
          </Space>
        </div>

        {!filtersCollapsed && (
          <div className="erp-collapsible-filters__body">
            <div style={{ marginBottom: token.marginSM }}>
              <PriorityTierFilter value={filterTier} onChange={setFilterTier} />
            </div>
            <Row gutter={[10, 10]} align="middle">
              <Col xs={24} sm={12} md={6} lg={5}>
                <Text type="secondary" style={{ display: 'block', fontSize: 11, marginBottom: 2 }}>
                  Search
                </Text>
                <Input
                  placeholder="Search item, code, reference…"
                  prefix={<SearchOutlined style={{ color: token.colorTextSecondary }} />}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onPressEnter={handleApplyFilters}
                  allowClear
                />
              </Col>

              <Col xs={12} sm={6} md={4} lg={4}>
                <Text type="secondary" style={{ display: 'block', fontSize: 11, marginBottom: 2 }}>
                  Warehouse
                </Text>
                <Select
                  placeholder="All Warehouses"
                  value={filterWarehouse}
                  onChange={setFilterWarehouse}
                  style={{ width: '100%' }}
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  options={availableWarehouses.map((w) => ({ value: w.id, label: w.name }))}
                />
              </Col>

              <Col xs={12} sm={6} md={4} lg={4}>
                <Text type="secondary" style={{ display: 'block', fontSize: 11, marginBottom: 2 }}>
                  Transaction Type
                </Text>
                <Select
                  placeholder="All Types"
                  value={filterTxType}
                  onChange={setFilterTxType}
                  style={{ width: '100%' }}
                  allowClear
                  options={storeLedger ? STORE_TRANSACTIONS : TRANSACTION_TYPES}
                />
              </Col>

              <Col xs={12} sm={6} md={3} lg={3}>
                <Text type="secondary" style={{ display: 'block', fontSize: 11, marginBottom: 2 }}>
                  Direction
                </Text>
                <Select
                  placeholder="All Directions"
                  value={filterDirection}
                  onChange={setFilterDirection}
                  style={{ width: '100%' }}
                  allowClear
                  options={DIRECTION_OPTIONS}
                />
              </Col>

              <Col xs={24} sm={12} md={7} lg={5}>
                <Text type="secondary" style={{ display: 'block', fontSize: 11, marginBottom: 2 }}>
                  Date Range
                </Text>
                <RangePicker
                  style={{ width: '100%' }}
                  value={dateRange}
                  onChange={(dates) => setDateRange(dates as [any, any])}
                />
              </Col>

              <Col xs={24} sm={12} md={6} lg={3}>
                <Text type="secondary" style={{ display: 'block', fontSize: 11, marginBottom: 2, visibility: 'hidden' }}>
                  Actions
                </Text>
                <Space size={6}>
                  <Button type="primary" icon={<SearchOutlined />} onClick={handleApplyFilters}>
                    Apply Filters
                  </Button>
                  <Tooltip title="Reset filters">
                    <Button icon={<ReloadOutlined />} onClick={handleResetFilters} />
                  </Tooltip>
                </Space>
              </Col>
            </Row>
          </div>
        )}
      </div>

      {/* ── Unified Enterprise Table (Clean subtle container, no heavy side borders) ── */}
      <ERPTable<LedgerEntry>
        columns={columns}
        dataSource={entries}
        rowKey="id"
        loading={loading}
        scroll={{ x: 1080 }}
        dense
        containerClassName="erp-table-striped"
        emptyTitle="No stock ledger transactions found"
        emptyDescription="No material movements match your current search or filter criteria."
        pagination={{
          current: page,
          total,
          pageSize,
          showSizeChanger: true,
          pageSizeOptions: ['10', '20', '50', '100'],
          showTotal: (t, range) => (
            <span className="erp-table-pagination-total">
              Showing {range[0]}–{range[1]} of {t} entries
            </span>
          ),
          onChange: (p, ps) => {
            setPage(p);
            setPageSize(ps);
          },
        }}
      />

      {/* ── Transaction Details Modal ── */}
      <Modal
        title="Transaction Details"
        open={!!selectedEntry}
        onCancel={() => setSelectedEntry(null)}
        footer={[
          <Button key="close" type="primary" onClick={() => setSelectedEntry(null)}>
            Close
          </Button>,
        ]}
        width={600}
      >
        {selectedEntry && (
          <Descriptions column={2} size="small" bordered style={{ marginTop: 12 }}>
            <Descriptions.Item label="Date & Time" span={2}>
              {selectedEntry.transactionDate ? inPakistan(selectedEntry.transactionDate).format('DD MMM YYYY, HH:mm:ss [PKT]') : '—'}
            </Descriptions.Item>
            <Descriptions.Item label="Item Code">
              <span style={{ fontWeight: 600 }}>{selectedEntry.item?.itemCode || '—'}</span>
            </Descriptions.Item>
            <Descriptions.Item label="Item Name">
              {selectedEntry.item?.name || '—'}
            </Descriptions.Item>
            <Descriptions.Item label="Priority Tier" span={2}>
              {selectedEntry.item ? <PriorityTierBadge tier={selectedEntry.item.priorityTier} /> : '—'}
            </Descriptions.Item>
            <Descriptions.Item label="Transaction Type">
              <Tag color={txTypeColorMap[selectedEntry.transactionType] || 'default'}>
                {formatTxType(selectedEntry.transactionType)}
              </Tag>
            </Descriptions.Item>
            <Descriptions.Item label="Direction">
              <DirectionTag direction={selectedEntry.direction} />
            </Descriptions.Item>
            <Descriptions.Item label="Quantity">
              <span style={{ fontWeight: 600 }}>
                {formatNumber(selectedEntry.quantity, 2)} {selectedEntry.uom?.code || ''}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="Balance After">
              <span style={{ fontWeight: 700, color: token.colorPrimary }}>
                {selectedEntry.balanceAfter != null
                  ? `${formatNumber(selectedEntry.balanceAfter, 2)} ${selectedEntry.uom?.code || ''}`
                  : '—'}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="Warehouse">
              {selectedEntry.warehouse?.name || '—'}
            </Descriptions.Item>
            <Descriptions.Item label="Reference Type">
              {formatTxType(selectedEntry.referenceType)}
            </Descriptions.Item>
            <Descriptions.Item label="Reference ID / No.">
              {selectedEntry.referenceNumber || selectedEntry.referenceId || '—'}
            </Descriptions.Item>
            {selectedEntry.batchNumber && (
              <Descriptions.Item label="Batch Number" span={2}>
                {selectedEntry.batchNumber}
              </Descriptions.Item>
            )}
            <Descriptions.Item label="Notes" span={2}>
              {selectedEntry.notes || '—'}
            </Descriptions.Item>
          </Descriptions>
        )}
      </Modal>

      {/* ── Import Compliance Policy Modal ── */}
      <Modal
        title="Inventory Ledger Import Policy"
        open={importModalVisible}
        onCancel={() => setImportModalVisible(false)}
        footer={[
          <Button key="close" type="primary" onClick={() => setImportModalVisible(false)}>
            Understood
          </Button>,
        ]}
        width={500}
      >
        <div style={{ padding: '8px 0', lineHeight: 1.6 }}>
          <p style={{ margin: '0 0 10px 0' }}>
            Direct bulk file import into the Stock Ledger is strictly <strong>restricted</strong> to guarantee accounting traceability and immutable material audit compliance.
          </p>
          <p style={{ margin: 0, color: token.colorTextSecondary, fontSize: 13 }}>
            Stock ledger entries are automatically posted by authorized system transactions, including Goods Receiving, Production Consumption/Receipts, and Approved Stock Adjustments. Please use the appropriate inventory workflow to register movements.
          </p>
        </div>
      </Modal>
    </div>
  );
};

export default StockLedgerView;
