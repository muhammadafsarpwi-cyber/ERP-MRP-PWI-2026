import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  App,
  Button,
  DatePicker,
  Empty,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Tooltip,
  theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AppstoreOutlined,
  DollarOutlined,
  ExpandAltOutlined,
  InboxOutlined,
  ShrinkOutlined,
  TableOutlined,
  UserOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { formatDecimal } from '../../utils/numberFormat';
import { buildWhatsAppShareUrl } from '../../utils/whatsappTemplateRenderer';
import { TableColumnSelector, useColumnVisibility } from '../../components/shared/TableColumnSelector';
import { findDefaultOrderCommandDivision } from './orderCommandFilters.util';
import { ExecutiveKpiCard, usePrintMode, diagonalExpandIcon, SA_TABLE_EXPANDABLE } from './salesAnalyticsUi';
import { sectionFromRecords, type ReportSection } from './salesAnalyticsExport';
import {
  buildCustomerItemDispatchMatrix,
  buildMatrixExportRows,
  buildMatrixWhatsAppText,
  CustomerWiseGroupRow,
  DispatchMatrixPeriodPreset,
  DispatchMatrixViewMode,
  getMatrixPeriodPresetOptions,
  ItemWiseGroupRow,
  MatrixCell,
  MatrixDivisionOption,
  resolveMatrixDateRange,
} from './customerItemDispatchMatrix.util';

const { RangePicker } = DatePicker;

/** Handlers the page header calls for the Dispatch Matrix tab. */
export interface DispatchMatrixHeaderActions {
  exportExcel: () => void;
  /** The current matrix view as export sections (Excel / PDF / Print View), plus its period. */
  getReport: () => { sections: ReportSection[]; period: string; division: string; view: string };
  shareWhatsApp: () => void;
  refresh: () => void;
}

/** Dispatch views plus the billing (invoiced / paid / outstanding) view. */
type MatrixView = DispatchMatrixViewMode | 'billing';

export interface CustomerItemDispatchMatrixProps {
  initialDivisionId?: string;
  /** Controlled division (the page's master Division selector). */
  divisionId?: string;
  onDivisionChange?: (divisionId: string) => void;
  /** Divisions the user may pick (defaults to every division from the API). */
  allowedDivisions?: MatrixDivisionOption[];
  /** Filled with this tab's Export / WhatsApp / Refresh handlers for the page header. */
  actionsRef?: React.MutableRefObject<DispatchMatrixHeaderActions | null>;
  /** Reports loading state so the header Refresh button can spin. */
  onLoadingChange?: (loading: boolean) => void;
  /**
   * Columns for the Billing view (customer × item invoiced / paid / outstanding).
   * When provided, a third "Billing" view is added to the view toggle.
   */
  billingColumns?: ColumnsType<any>;
}

const FALLBACK_DIVISIONS: MatrixDivisionOption[] = [
  { id: 'd1000000-0000-0000-0000-000000000001', divisionCode: 'DIV-001-SPI', name: 'Spoke Division' },
  { id: 'd2000000-0000-0000-0000-000000000002', divisionCode: 'DIV-002-CCD', name: 'Control Cable Division' },
  { id: 'd5000000-0000-0000-0000-000000000005', divisionCode: 'DIV-005-WRD', name: 'WRD Division' },
];

const extractList = (res: PromiseSettledResult<any>): any[] => {
  if (res.status !== 'fulfilled' || !res.value) return [];
  const v = res.value;
  if (Array.isArray(v)) return v;
  if (Array.isArray(v?.data?.data)) return v.data.data;
  if (Array.isArray(v?.data?.items)) return v.data.items;
  if (Array.isArray(v?.data)) return v.data;
  if (Array.isArray(v?.items)) return v.items;
  return [];
};

/**
 * Load every record of a paginated list endpoint. The server caps page size
 * (sales orders: 500, deliveries: 300), so one request can silently miss
 * older records; keep requesting pages until a short page comes back.
 */
const fetchAllPages = async (path: string, pageSize: number, maxPages = 100): Promise<any[]> => {
  const all: any[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await apiService.get(`${path}${sep}page=${page}&limit=${pageSize}`);
    const rows = extractList({ status: 'fulfilled', value: res } as PromiseFulfilledResult<any>);
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
};

const singleLineCellStyle: React.CSSProperties = {
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
};

export const CustomerItemDispatchMatrix: React.FC<CustomerItemDispatchMatrixProps> = ({
  initialDivisionId,
  divisionId: controlledDivisionId,
  onDivisionChange,
  allowedDivisions,
  actionsRef,
  onLoadingChange,
  billingColumns,
}) => {
  const { token } = theme.useToken();
  const printMode = usePrintMode();
  const { message } = App.useApp();
  const navigate = useNavigate();

  // Raw datasets loaded once for zero-lag in-memory filtering
  const [loading, setLoading] = useState<boolean>(false);
  const [rawOrders, setRawOrders] = useState<any[]>([]);
  const [rawDeliveries, setRawDeliveries] = useState<any[]>([]);
  const [divisions, setDivisions] = useState<MatrixDivisionOption[]>(FALLBACK_DIVISIONS);

  // Interactive filter state
  const [internalDivisionId, setDivisionId] = useState<string>(initialDivisionId || FALLBACK_DIVISIONS[0].id);
  const divisionId = controlledDivisionId || internalDivisionId;
  const [periodPreset, setPeriodPreset] = useState<DispatchMatrixPeriodPreset>('thisMonth');
  const [customRange, setCustomRange] = useState<[string, string] | null>(() => {
    const r = resolveMatrixDateRange('thisMonth');
    return r.dateFrom && r.dateTo ? [r.dateFrom, r.dateTo] : null;
  });
  const [customerId, setCustomerId] = useState<string>('ALL');
  const [itemId, setItemId] = useState<string>('ALL');
  const [viewMode, setViewMode] = useState<MatrixView>('customer_wise');
  const [billingRows, setBillingRows] = useState<any[]>([]);
  const [billingLoading, setBillingLoading] = useState<boolean>(false);
  const [expandedKeys, setExpandedKeys] = useState<React.Key[]>([]);

  const periodOptions = useMemo(() => getMatrixPeriodPresetOptions(), []);

  const loadRawData = useCallback(async (showToast = false) => {
    setLoading(true);
    try {
      const [ordersRes, deliveriesRes, divsRes] = await Promise.allSettled([
        fetchAllPages('/sales/orders?status=all', 500),
        fetchAllPages('/sales/deliveries?status=all', 300),
        apiService.get('/divisions'),
      ]);

      const ordersList = extractList(ordersRes);
      const deliveriesList = extractList(deliveriesRes);
      const rawDivs = extractList(divsRes);

      const normalizedDivs: MatrixDivisionOption[] = rawDivs
        .map((d: any) => ({
          id: String(d.id || '').trim(),
          divisionCode: String(d.divisionCode || d.code || '').trim(),
          name: String(d.name || '').trim(),
        }))
        .filter((d) => d.id && d.name);

      if (normalizedDivs.length > 0) {
        setDivisions(normalizedDivs);
        setDivisionId((prev) => {
          if (initialDivisionId) {
            if (initialDivisionId === 'ALL') return 'ALL';
            const matchInit = normalizedDivs.find((d) => d.id === initialDivisionId);
            if (matchInit) return matchInit.id;
          }
          if (prev === 'ALL' || normalizedDivs.some((d) => d.id === prev)) return prev;
          const defaultSpoke = findDefaultOrderCommandDivision(normalizedDivs);
          return defaultSpoke?.id || normalizedDivs[0].id;
        });
      }

      setRawOrders(ordersList);
      setRawDeliveries(deliveriesList);
      if (showToast) {
        message.success('Dispatch Matrix refreshed');
      }
    } catch {
      message.error('Failed to load Dispatch Matrix data');
    } finally {
      setLoading(false);
    }
  }, [initialDivisionId, message]);

  useEffect(() => {
    void loadRawData(false);
  }, [loadRawData]);

  // Billing view: invoiced / paid / outstanding per customer × item for the selected period
  const loadBillingData = useCallback(async () => {
    setBillingLoading(true);
    try {
      const params: Record<string, string> =
        customRange && customRange[0] && customRange[1]
          ? { period: 'custom', dateFrom: customRange[0], dateTo: customRange[1] }
          : { period: 'all' };
      if (divisionId && divisionId !== 'ALL') params.divisionId = divisionId;
      const res = await apiService.get<any>('/sales/analytics/customer-item-matrix', params);
      setBillingRows(res?.success && Array.isArray(res.data) ? res.data : []);
    } catch (err: any) {
      const msg = err?.response?.data?.message;
      message.error(Array.isArray(msg) ? String(msg[0]) : 'Failed to load billing matrix');
    } finally {
      setBillingLoading(false);
    }
  }, [customRange, divisionId, message]);

  useEffect(() => {
    if (viewMode === 'billing' && billingColumns) {
      void loadBillingData();
    }
  }, [viewMode, billingColumns, loadBillingData]);

  const filteredBillingRows = useMemo(
    () =>
      billingRows.filter(
        (r) =>
          (customerId === 'ALL' || r.customerId === customerId || r.masterCustomerId === customerId) &&
          (itemId === 'ALL' || r.itemCode === itemId),
      ),
    [billingRows, customerId, itemId],
  );

  const isLoading = loading || billingLoading;
  useEffect(() => {
    onLoadingChange?.(isLoading);
  }, [isLoading, onLoadingChange]);

  // Synchronize date picker when period preset changes
  const handlePresetChange = (nextPreset: DispatchMatrixPeriodPreset) => {
    setPeriodPreset(nextPreset);
    if (nextPreset === 'allTime') {
      setCustomRange(null);
    } else if (nextPreset !== 'custom') {
      const r = resolveMatrixDateRange(nextPreset);
      setCustomRange(r.dateFrom && r.dateTo ? [r.dateFrom, r.dateTo] : null);
    }
  };

  const handleRangePickerChange = (dates: any) => {
    if (dates && dates[0] && dates[1]) {
      setPeriodPreset('custom');
      setCustomRange([dates[0].format('YYYY-MM-DD'), dates[1].format('YYYY-MM-DD')]);
    } else {
      setPeriodPreset('allTime');
      setCustomRange(null);
    }
  };

  // Zero-lag in-memory matrix computation
  const matrix = useMemo(
    () =>
      buildCustomerItemDispatchMatrix({
        orders: rawOrders,
        deliveries: rawDeliveries,
        divisions,
        divisionId,
        preset: periodPreset,
        customRange,
        customerId,
        itemId,
      }),
    [rawOrders, rawDeliveries, divisions, divisionId, periodPreset, customRange, customerId, itemId],
  );

  const selectedDivisionLabel = useMemo(() => {
    if (divisionId === 'ALL') return 'All Divisions';
    const d = divisions.find((x) => x.id === divisionId);
    return d ? `${d.name} (${d.divisionCode})` : 'Selected Division';
  }, [divisionId, divisions]);

  // Reset customer/item filter when switching division
  const handleDivisionChange = (nextDivId: string) => {
    if (onDivisionChange) onDivisionChange(nextDivId);
    else setDivisionId(nextDivId);
    setCustomerId('ALL');
    setItemId('ALL');
    setExpandedKeys([]);
  };

  const handleExpandAll = () => {
    if (viewMode === 'billing') return;
    if (viewMode === 'customer_wise') {
      setExpandedKeys(matrix.customerGroups.map((g) => g.key));
    } else {
      setExpandedKeys(matrix.itemGroups.map((g) => g.key));
    }
  };

  const handleCollapseAll = () => setExpandedKeys([]);

  // Export rows of the current view (CSV, and the page's Excel / PDF / Print View)
  const buildExportRecords = (): Array<Record<string, string | number>> =>
      viewMode === 'billing'
        ? filteredBillingRows.map((r) => ({
            'Customer Code': r.customerCode ?? '',
            Customer: r.customerName ?? '',
            'Item Code': r.itemCode ?? '',
            Item: r.itemName ?? '',
            UOM: r.uom ?? '',
            Ordered: Number(r.ordered || 0),
            Produced: Number(r.produced || 0),
            Delivered: Number(r.delivered || 0),
            Returned: Number(r.returned || 0),
            'Net Sold': Number(r.netSold ?? (Number(r.delivered || 0) - Number(r.returned || 0))),
            'Invoiced (PKR)': Number(r.invoiced || 0),
            'Paid (PKR)': Number(r.paid || 0),
            'Outstanding (PKR)': Number(r.outstanding || 0),
          }))
        : buildMatrixExportRows(matrix, viewMode);

  const viewTitle =
    viewMode === 'billing' ? 'Billing View' : viewMode === 'customer_wise' ? 'Customer-Wise (Items)' : 'Item-Wise (Customers)';

  const getReport = () => {
    const records = buildExportRecords();
    return {
      sections: [
        sectionFromRecords(records, {
          title: `Dispatch Matrix · ${viewTitle}`,
          unitKey: 'UOM',
          noTotalKeys: ['Share %'],
        }),
      ],
      period: matrix.periodLabel,
      division: selectedDivisionLabel,
      view: viewTitle,
    };
  };

  const handleExportExcel = () => {
    const rows = buildExportRecords();
    if (rows.length === 0) {
      message.warning('No matrix rows available to export for the selected filters');
      return;
    }
    const headers = Object.keys(rows[0]);
    const escapeCsv = (val: string | number) => {
      const s = String(val ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csvLines = [
      headers.map(escapeCsv).join(','),
      ...rows.map((r) => headers.map((h) => escapeCsv(r[h])).join(',')),
    ];
    const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const filename = `${viewMode === 'billing' ? 'Customer_Item_Billing' : 'Customer_Item_Dispatch_Matrix'}_${dayjs().format('YYYYMMDD')}.csv`;
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    message.success(`Exported ${rows.length} row(s) to ${filename}`);
  };

  // WhatsApp Share
  const handleShareWhatsApp = () => {
    const shareMode: DispatchMatrixViewMode = viewMode === 'item_wise' ? 'item_wise' : 'customer_wise';
    const text = buildMatrixWhatsAppText(matrix, shareMode, selectedDivisionLabel);
    const url = buildWhatsAppShareUrl(text);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleRefresh = () => {
    void loadRawData(true);
    if (viewMode === 'billing' && billingColumns) void loadBillingData();
  };

  // Expose this tab's actions to the single page header (latest closures every render)
  if (actionsRef) {
    actionsRef.current = {
      exportExcel: handleExportExcel,
      getReport,
      shareWhatsApp: handleShareWhatsApp,
      refresh: handleRefresh,
    };
  }
  useEffect(
    () => () => {
      if (actionsRef) actionsRef.current = null;
    },
    [actionsRef],
  );

  // Parent Columns: Customer-Wise -> Items
  const customerGroupBaseColumns = useMemo<ColumnsType<CustomerWiseGroupRow>>(
    () => [
      {
        title: 'Customer',
        key: 'customerName',
        dataIndex: 'customerName',
        ellipsis: true,
        render: (name: string, r) => (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
            <Tag color="blue" style={{ margin: 0, fontFamily: 'monospace', fontWeight: 700, fontSize: 11 }}>
              {r.customerCode}
            </Tag>
            <strong style={{ color: token.colorText }}>{name}</strong>
          </div>
        ),
      },
      {
        title: 'Items',
        key: 'itemCount',
        dataIndex: 'itemCount',
        align: 'center',
        width: 85,
        render: (v: number) => (
          <Tag color="purple" style={{ margin: 0, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
            {v}
          </Tag>
        ),
      },
      {
        title: 'Ordered Qty',
        key: 'orderedQty',
        dataIndex: 'orderedQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 600, color: token.colorText }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Dispatched (Period)',
        key: 'dispatchedInPeriodQty',
        dataIndex: 'dispatchedInPeriodQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 800, color: v > 0 ? '#10b981' : token.colorTextTertiary }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Pack Count',
        key: 'packCountInPeriod',
        dataIndex: 'packCountInPeriod',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, color: token.colorTextSecondary }}>
            {r.packUnitLabel && v > 0 ? `${formatDecimal(v, 0)} ${r.packUnitLabel}` : '—'}
          </span>
        ),
      },
      {
        title: 'Dispatched Value (PKR)',
        key: 'dispatchedValuePkr',
        dataIndex: 'dispatchedValuePkr',
        align: 'right',
        render: (v: number) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 700, color: '#0284c7' }}>
            PKR {formatDecimal(v, 0)}
          </span>
        ),
      },
      {
        title: 'Cumulative Dispatched',
        key: 'cumulativeDispatchedQty',
        dataIndex: 'cumulativeDispatchedQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, color: token.colorTextSecondary }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Pending Balance',
        key: 'pendingBalanceQty',
        dataIndex: 'pendingBalanceQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 700, color: v > 0 ? '#ea580c' : '#10b981' }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
    ],
    [token.colorText, token.colorTextSecondary, token.colorTextTertiary],
  );

  // Parent Columns: Item-Wise -> Customers
  const itemGroupBaseColumns = useMemo<ColumnsType<ItemWiseGroupRow>>(
    () => [
      {
        title: 'Item Code & Name',
        key: 'itemCode',
        dataIndex: 'itemCode',
        ellipsis: true,
        render: (code: string, r) => (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
            <Tag color="orange" style={{ margin: 0, fontFamily: 'monospace', fontWeight: 700, fontSize: 11 }}>
              {code}
            </Tag>
            <strong style={{ color: token.colorText }}>{r.itemName}</strong>
          </div>
        ),
      },
      {
        title: 'Customers',
        key: 'customerCount',
        dataIndex: 'customerCount',
        align: 'center',
        width: 95,
        render: (v: number) => (
          <Tag color="cyan" style={{ margin: 0, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
            {v}
          </Tag>
        ),
      },
      {
        title: 'Ordered Qty',
        key: 'orderedQty',
        dataIndex: 'orderedQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 600, color: token.colorText }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Dispatched (Period)',
        key: 'dispatchedInPeriodQty',
        dataIndex: 'dispatchedInPeriodQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 800, color: v > 0 ? '#10b981' : token.colorTextTertiary }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Pack Count',
        key: 'packCountInPeriod',
        dataIndex: 'packCountInPeriod',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, color: token.colorTextSecondary }}>
            {r.packUnitLabel && v > 0 ? `${formatDecimal(v, 0)} ${r.packUnitLabel}` : '—'}
          </span>
        ),
      },
      {
        title: 'Dispatched Value (PKR)',
        key: 'dispatchedValuePkr',
        dataIndex: 'dispatchedValuePkr',
        align: 'right',
        render: (v: number) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 700, color: '#0284c7' }}>
            PKR {formatDecimal(v, 0)}
          </span>
        ),
      },
      {
        title: 'Cumulative Dispatched',
        key: 'cumulativeDispatchedQty',
        dataIndex: 'cumulativeDispatchedQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, color: token.colorTextSecondary }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Pending Balance',
        key: 'pendingBalanceQty',
        dataIndex: 'pendingBalanceQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 700, color: v > 0 ? '#ea580c' : '#10b981' }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
    ],
    [token.colorText, token.colorTextSecondary, token.colorTextTertiary],
  );

  const custColCtrl = useColumnVisibility('sales_dispatch_matrix_cust_cols_v1', customerGroupBaseColumns, {
    lockedKeys: ['customerName'],
  });
  const itemColCtrl = useColumnVisibility('sales_dispatch_matrix_item_cols_v1', itemGroupBaseColumns, {
    lockedKeys: ['itemCode'],
  });

  const renderSocBadges = useCallback(
    (socNumbers?: string[]) => {
      if (!socNumbers || socNumbers.length === 0) {
        return <span style={{ color: token.colorTextTertiary }}>—</span>;
      }
      return (
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {socNumbers.map((soc) => (
            <Tooltip key={soc} title={`Open ${soc} in Order Command`}>
              <Tag
                color="geekblue"
                style={{
                  margin: 0,
                  fontFamily: 'monospace',
                  fontSize: 10.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  navigate(`/sales/order-command?search=${encodeURIComponent(soc)}`);
                }}
              >
                {soc}
              </Tag>
            </Tooltip>
          ))}
        </div>
      );
    },
    [navigate, token.colorTextTertiary],
  );

  // Child columns when expanding a Customer row -> Items
  const childItemColumns: ColumnsType<MatrixCell> = useMemo(
    () => [
      {
        title: 'Item Code & Name',
        key: 'itemCode',
        render: (_, r) => (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
            <Tag color="orange" style={{ margin: 0, fontFamily: 'monospace', fontSize: 10.5, fontWeight: 700 }}>
              {r.itemCode}
            </Tag>
            <span style={{ fontWeight: 600, color: token.colorText }}>{r.itemName}</span>
          </div>
        ),
      },
      {
        title: 'SOC #',
        key: 'socNumbers',
        dataIndex: 'socNumbers',
        render: (socs: string[]) => renderSocBadges(socs),
      },
      {
        title: 'Ordered Qty',
        dataIndex: 'orderedQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={singleLineCellStyle}>{formatDecimal(v, 0)} {r.uomCode}</span>
        ),
      },
      {
        title: 'Dispatched (Period)',
        dataIndex: 'dispatchedInPeriodQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 700, color: v > 0 ? '#10b981' : token.colorTextTertiary }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Pack Count',
        dataIndex: 'packCountInPeriod',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, color: token.colorTextSecondary }}>
            {r.packUnitLabel && v > 0 ? `${formatDecimal(v, 0)} ${r.packUnitLabel}` : '—'}
          </span>
        ),
      },
      {
        title: 'Dispatched Value (PKR)',
        dataIndex: 'dispatchedValuePkr',
        align: 'right',
        render: (v: number) => (
          <span style={{ ...singleLineCellStyle, color: '#0284c7', fontWeight: 600 }}>
            PKR {formatDecimal(v, 0)}
          </span>
        ),
      },
      {
        title: 'Cumulative Dispatched',
        dataIndex: 'cumulativeDispatchedQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, color: token.colorTextSecondary }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Pending Balance',
        dataIndex: 'pendingBalanceQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 700, color: v > 0 ? '#ea580c' : '#10b981' }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
    ],
    [renderSocBadges, token.colorText, token.colorTextSecondary, token.colorTextTertiary],
  );

  // Child columns when expanding an Item row -> Customers (with Share %)
  const childCustomerColumns: ColumnsType<MatrixCell> = useMemo(
    () => [
      {
        title: 'Customer',
        key: 'customerName',
        render: (_, r) => (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
            <Tag color="blue" style={{ margin: 0, fontFamily: 'monospace', fontSize: 10.5, fontWeight: 700 }}>
              {r.customerCode}
            </Tag>
            <span style={{ fontWeight: 600, color: token.colorText }}>{r.customerName}</span>
          </div>
        ),
      },
      {
        title: 'SOC #',
        key: 'socNumbers',
        dataIndex: 'socNumbers',
        render: (socs: string[]) => renderSocBadges(socs),
      },
      {
        title: 'Dispatched (Period)',
        dataIndex: 'dispatchedInPeriodQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 700, color: v > 0 ? '#10b981' : token.colorTextTertiary }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
      {
        title: 'Share %',
        dataIndex: 'sharePct',
        align: 'right',
        width: 140,
        render: (v: number = 0) => (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: 110 }}>
            <Progress percent={Math.min(100, v)} size="small" showInfo={false} strokeColor={token.colorPrimary} />
            <span style={{ ...singleLineCellStyle, fontSize: 11.5, fontWeight: 700, minWidth: 38, textAlign: 'right' }}>
              {v.toFixed(1)}%
            </span>
          </div>
        ),
      },
      {
        title: 'Pack Count',
        dataIndex: 'packCountInPeriod',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, color: token.colorTextSecondary }}>
            {r.packUnitLabel && v > 0 ? `${formatDecimal(v, 0)} ${r.packUnitLabel}` : '—'}
          </span>
        ),
      },
      {
        title: 'Dispatched Value (PKR)',
        dataIndex: 'dispatchedValuePkr',
        align: 'right',
        render: (v: number) => (
          <span style={{ ...singleLineCellStyle, color: '#0284c7', fontWeight: 600 }}>
            PKR {formatDecimal(v, 0)}
          </span>
        ),
      },
      {
        title: 'Ordered Qty',
        dataIndex: 'orderedQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={singleLineCellStyle}>{formatDecimal(v, 0)} {r.uomCode}</span>
        ),
      },
      {
        title: 'Pending Balance',
        dataIndex: 'pendingBalanceQty',
        align: 'right',
        render: (v: number, r) => (
          <span style={{ ...singleLineCellStyle, fontWeight: 700, color: v > 0 ? '#ea580c' : '#10b981' }}>
            {formatDecimal(v, 0)} {r.uomCode}
          </span>
        ),
      },
    ],
    [renderSocBadges, token.colorPrimary, token.colorText, token.colorTextSecondary, token.colorTextTertiary],
  );

  const kpiCards = [
    {
      label: 'Active Customers',
      value: formatDecimal(matrix.kpis.activeCustomers, 0),
      sub: selectedDivisionLabel,
      accent: '#6366F1',
      icon: <UserOutlined />,
    },
    {
      label: 'Items Dispatched',
      value: formatDecimal(matrix.kpis.itemsDispatched, 0),
      sub: matrix.periodLabel,
      accent: '#0891B2',
      icon: <AppstoreOutlined />,
    },
    {
      label: 'Dispatched Qty',
      value: formatDecimal(matrix.kpis.periodDispatchedQty, 0),
      suffix: matrix.kpis.primaryUom,
      sub:
        matrix.kpis.primaryPackUnit && matrix.kpis.periodPackCount > 0
          ? `${formatDecimal(matrix.kpis.periodPackCount, 0)} ${matrix.kpis.primaryPackUnit}`
          : 'Committed deliveries',
      accent: '#059669',
      icon: <InboxOutlined />,
    },
    {
      label: 'Dispatched Value',
      value: formatDecimal(matrix.kpis.periodDispatchedValuePkr, 0),
      prefix: 'PKR',
      sub: 'Dispatched revenue in period',
      accent: '#2563EB',
      icon: <DollarOutlined />,
    },
    {
      label: 'Pending Qty',
      value: formatDecimal(matrix.kpis.remainingPendingQty, 0),
      suffix: matrix.kpis.primaryUom,
      sub: 'Open sales order balance',
      accent: '#EA580C',
      icon: <TableOutlined />,
    },
  ];

  const viewOptions = [
    {
      value: 'customer_wise',
      label: (
        <span>
          <UserOutlined style={{ marginRight: 6 }} />
          Customer-Wise → Items
        </span>
      ),
    },
    {
      value: 'item_wise',
      label: (
        <span>
          <AppstoreOutlined style={{ marginRight: 6 }} />
          Item-Wise → Customers
        </span>
      ),
    },
    ...(billingColumns
      ? [
          {
            value: 'billing',
            label: (
              <Tooltip title="Invoiced, paid and outstanding amounts per customer and item">
                <span>
                  <DollarOutlined style={{ marginRight: 6 }} />
                  Billing
                </span>
              </Tooltip>
            ),
          },
        ]
      : []),
  ];

  const toolbarTitle =
    viewMode === 'customer_wise'
      ? { title: 'Customers', count: matrix.customerGroups.length }
      : viewMode === 'item_wise'
        ? { title: 'Items', count: matrix.itemGroups.length }
        : { title: 'Customer × Item Billing', count: filteredBillingRows.length };

  return (
    <div>
      {/* Filters + view toggle: one aligned row */}
      <div className="sa-filter-strip">
        <div className="sa-filter sa-filter--wide">
          <span className="sa-filter-label">Division</span>
          <Select
            aria-label="Matrix Division Filter"
            value={divisionId}
            onChange={handleDivisionChange}
            style={{ width: '100%' }}
            options={(() => {
              const list = allowedDivisions && allowedDivisions.length > 0 ? allowedDivisions : divisions;
              return [
                ...list.map((d) => ({
                  value: d.id,
                  label: d.divisionCode ? `${d.name} (${d.divisionCode})` : d.name,
                })),
                ...(list.length > 1 ? [{ value: 'ALL', label: 'All Divisions' }] : []),
              ];
            })()}
          />
        </div>
        <div className="sa-filter">
          <span className="sa-filter-label">Period</span>
          <Select
            aria-label="Matrix Period Filter"
            value={periodPreset}
            onChange={handlePresetChange}
            style={{ width: '100%' }}
            options={periodOptions.map((o) => ({
              value: o.value,
              label: o.label,
            }))}
          />
        </div>
        <div className="sa-filter sa-filter--wide">
          <span className="sa-filter-label">Date Range</span>
          <RangePicker
            aria-label="Matrix Date Range"
            style={{ width: '100%' }}
            value={
              customRange && customRange[0] && customRange[1]
                ? [dayjs(customRange[0]), dayjs(customRange[1])]
                : null
            }
            onChange={handleRangePickerChange}
            allowClear
          />
        </div>
        <div className="sa-filter">
          <span className="sa-filter-label">Customer</span>
          <Select
            aria-label="Matrix Customer Filter"
            showSearch
            optionFilterProp="label"
            value={customerId}
            onChange={setCustomerId}
            style={{ width: '100%' }}
            popupMatchSelectWidth={false}
            options={[
              { value: 'ALL', label: `All Customers (${matrix.availableCustomers.length})` },
              ...matrix.availableCustomers.map((c) => ({
                value: c.id,
                label: `${c.name} (${c.code})`,
              })),
            ]}
          />
        </div>
        <div className="sa-filter">
          <span className="sa-filter-label">Item</span>
          <Select
            aria-label="Matrix Item Filter"
            showSearch
            optionFilterProp="label"
            value={itemId}
            onChange={setItemId}
            style={{ width: '100%' }}
            popupMatchSelectWidth={false}
            options={[
              { value: 'ALL', label: `All Items (${matrix.availableItems.length})` },
              ...matrix.availableItems.map((i) => ({
                value: i.code,
                label: `${i.code} — ${i.name}`,
              })),
            ]}
          />
        </div>
        <Segmented
          className="sa-view-toggle"
          value={viewMode}
          onChange={(val) => {
            setViewMode(val as MatrixView);
            setExpandedKeys([]);
          }}
          options={viewOptions}
        />
      </div>

      {/* Executive KPI cards */}
      <div className="sa-kpi-grid">
        {kpiCards.map((card) => (
          <ExecutiveKpiCard
            key={card.label}
            label={card.label}
            value={card.value}
            prefix={card.prefix}
            suffix={card.suffix}
            sub={card.sub}
            accent={card.accent}
            icon={card.icon}
          />
        ))}
      </div>

      {/* Table toolbar */}
      <div className="sa-toolbar">
        <span className="sa-toolbar-title">
          {toolbarTitle.title}
          <small>
            {formatDecimal(toolbarTitle.count, 0)} {toolbarTitle.count === 1 ? 'row' : 'rows'} · {matrix.periodLabel}
          </small>
        </span>
        {viewMode !== 'billing' && (
          <Space size={8} wrap>
            <Tooltip title="Expand all groups">
              <Button size="small" icon={<ExpandAltOutlined />} onClick={handleExpandAll}>
                Expand All
              </Button>
            </Tooltip>
            <Tooltip title="Collapse all groups">
              <Button size="small" icon={<ShrinkOutlined />} onClick={handleCollapseAll}>
                Collapse All
              </Button>
            </Tooltip>
            <TableColumnSelector
              {...(viewMode === 'customer_wise' ? custColCtrl.selectorProps : itemColCtrl.selectorProps)}
              size="small"
            />
          </Space>
        )}
      </div>

      <Spin spinning={isLoading}>
        {viewMode === 'billing' && billingColumns ? (
          <Table<any>
            expandable={SA_TABLE_EXPANDABLE}
            size="small"
            rowKey={(r) => `${r.customerId}_${r.itemId}`}
            dataSource={filteredBillingRows}
            columns={billingColumns}
            scroll={{ x: 'max-content' }}
            pagination={printMode ? false : { pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50', '100'] }}
            locale={{
              emptyText: <Empty description="No billing records match the selected period, customer and item." />,
            }}
          />
        ) : viewMode === 'customer_wise' ? (
          <Table<CustomerWiseGroupRow>
            size="small"
            rowKey="key"
            dataSource={matrix.customerGroups}
            columns={custColCtrl.visibleColumns}
            scroll={{ x: 'max-content' }}
            pagination={printMode ? false : { pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50', '100'] }}
            locale={{
              emptyText: (
                <Empty description="No customer dispatch or order records match the selected period and division." />
              ),
            }}
            expandable={{
              expandedRowKeys: expandedKeys,
              onExpandedRowsChange: (keys) => setExpandedKeys(Array.from(keys)),
              expandIcon: diagonalExpandIcon,
              rowExpandable: (record) => record.items.length > 0,
              expandedRowRender: (record) => (
                <div
                  style={{
                    padding: '6px 10px',
                    backgroundColor: token.colorFillAlter,
                    borderRadius: 8,
                  }}
                >
                  <Table<MatrixCell>
                    expandable={SA_TABLE_EXPANDABLE}
                    size="small"
                    rowKey="key"
                    dataSource={record.items}
                    columns={childItemColumns}
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                  />
                </div>
              ),
            }}
          />
        ) : (
          <Table<ItemWiseGroupRow>
            size="small"
            rowKey="key"
            dataSource={matrix.itemGroups}
            columns={itemColCtrl.visibleColumns}
            scroll={{ x: 'max-content' }}
            pagination={printMode ? false : { pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50', '100'] }}
            locale={{
              emptyText: (
                <Empty description="No item dispatch or order records match the selected period and division." />
              ),
            }}
            expandable={{
              expandedRowKeys: expandedKeys,
              onExpandedRowsChange: (keys) => setExpandedKeys(Array.from(keys)),
              expandIcon: diagonalExpandIcon,
              rowExpandable: (record) => record.customers.length > 0,
              expandedRowRender: (record) => (
                <div
                  style={{
                    padding: '6px 10px',
                    backgroundColor: token.colorFillAlter,
                    borderRadius: 8,
                  }}
                >
                  <Table<MatrixCell>
                    expandable={SA_TABLE_EXPANDABLE}
                    size="small"
                    rowKey="key"
                    dataSource={record.customers}
                    columns={childCustomerColumns}
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                  />
                </div>
              ),
            }}
          />
        )}
      </Spin>
    </div>
  );
};

export default CustomerItemDispatchMatrix;
