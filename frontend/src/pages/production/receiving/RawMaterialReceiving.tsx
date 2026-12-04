import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Badge, Button, Card, Checkbox, Col, DatePicker, Divider, Dropdown, Form, Input, InputNumber,
  Modal, Popconfirm, Popover, Progress, Row, Segmented, Select, Space, Spin, Table, Tag, Tooltip, Typography, message, App as AntApp, theme,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  AppstoreOutlined, BarsOutlined, CameraOutlined, CheckCircleOutlined, CheckOutlined, ClearOutlined, CloseOutlined, CopyOutlined, DatabaseOutlined, DeleteOutlined,
  DownOutlined, EditOutlined, EyeOutlined, EyeInvisibleOutlined, ArrowRightOutlined, FileExcelOutlined, FilePdfOutlined, FilterOutlined,
  HistoryOutlined, InboxOutlined, PaperClipOutlined, PictureOutlined, PlusOutlined, PrinterOutlined, ReloadOutlined,
  SaveOutlined, SendOutlined, SwapOutlined, TableOutlined, WarningOutlined, WhatsAppOutlined,
  RollbackOutlined, SafetyCertificateOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService, { resolveFileUrl } from '../../../services/api';
import { compressImageFile } from '../../../utils/imageCompressor';
import { formatNumber } from '../../../utils/numberFormat';
import { formatApiError } from '../../../utils/apiError';
import {
  getCurrentFiscalYearInfo,
  getFiscalQuarterInfo,
  getPreviousFiscalQuarterInfo,
  getPreviousFiscalYearInfo,
} from '../../../utils/fiscalYear';
import { buildReceiptWhatsAppMessage, normalizeWaPhone, waLink, waDirectShareUrl } from '../../../utils/receiptShare';
import type { ShareReceiptInfo } from '../../../utils/receiptShare';
import { useWhatsAppSettingsVersion } from '../../../utils/whatsappSettingsStore';
import { formatNameWithCode } from '../../../utils/formatEntityLabel';
import { DraggableResizableModal, SaveResultDialog, PageHeader, FilterBar, ItemStockLedgerModal, TabKeepAlive, GlobalLoading } from '../../../components/shared';
import type { SaveResultData, SaveResultPhase } from '../../../components/shared/SaveResultDialog';
import { useRawReceiptDraftStore } from '../../../store/rawReceiptDraftStore';
import type { ReceiptDraft, OrgBundle } from '../../../store/rawReceiptDraftStore';
import { matchesTabRefresh, tabSessionCache, TAB_REFRESH_EVENT } from '../../../services/tabSessionCache';
import { useThemeStore } from '../../../theme/themeStore';
import { usePermission } from '../../../hooks/usePermission';
import {
  exportReceivingPdf,
  exportItemWiseReceivingPdf,
  exportReceivingCsv,
  exportItemWiseReceivingCsv,
  generateReceivingWhatsAppMessage,
  generateItemWiseReceivingWhatsAppMessage,
  generateItemBalanceOnlyWhatsAppMessage,
  ReceivingExportItem,
  ItemWiseReceivingExportItem,
  ReceivingExportMeta,
} from './rawMaterialReceivingPdf';
import './rawMaterialForms.css';
import { isRawMaterialName } from '../../../utils/rawMaterialName';

const { Text, Title } = Typography;

const SECTION_SELECT_LIST_HEIGHT = 200;
const PHOTO_FILE_MAX = 5 * 1024 * 1024;

const RM_RECEIVING_TAB_ID = '/production/raw-material-receiving';

type RmrPeriodPreset =
  | 'allTime'
  | 'thisMonth'
  | 'lastMonth'
  | 'thisQuarter'
  | 'lastQuarter'
  | 'thisYear'
  | 'lastYear'
  | 'custom';

const RMR_PERIOD_OPTIONS: { value: RmrPeriodPreset; label: string }[] = [
  { value: 'allTime', label: 'All Time' },
  { value: 'thisMonth', label: 'This Month' },
  { value: 'lastMonth', label: 'Last Month' },
  { value: 'thisQuarter', label: 'This Quarter' },
  { value: 'lastQuarter', label: 'Last Quarter' },
  { value: 'thisYear', label: 'This Year (FY Jul–Jun)' },
  { value: 'lastYear', label: 'Last Year' },
  { value: 'custom', label: 'Custom Range' },
];

function resolvePeriodPresetDates(preset: RmrPeriodPreset): { dateFrom?: string; dateTo?: string } {
  const now = new Date();
  switch (preset) {
    case 'allTime':
      return { dateFrom: undefined, dateTo: undefined };
    case 'thisMonth':
      return {
        dateFrom: dayjs().startOf('month').format('YYYY-MM-DD'),
        dateTo: dayjs().endOf('month').format('YYYY-MM-DD'),
      };
    case 'lastMonth':
      return {
        dateFrom: dayjs().subtract(1, 'month').startOf('month').format('YYYY-MM-DD'),
        dateTo: dayjs().subtract(1, 'month').endOf('month').format('YYYY-MM-DD'),
      };
    case 'thisQuarter': {
      const q = getFiscalQuarterInfo(now);
      return { dateFrom: q.startDate, dateTo: q.endDate };
    }
    case 'lastQuarter': {
      const pq = getPreviousFiscalQuarterInfo(now);
      return { dateFrom: pq.startDate, dateTo: pq.endDate };
    }
    case 'thisYear': {
      const fy = getCurrentFiscalYearInfo(now);
      return { dateFrom: fy.startDate, dateTo: fy.endDate };
    }
    case 'lastYear': {
      const pfy = getPreviousFiscalYearInfo(now);
      return { dateFrom: pfy.startDate, dateTo: pfy.endDate };
    }
    case 'custom':
    default:
      return {};
  }
}

function detectPeriodPreset(dateFrom?: string, dateTo?: string): RmrPeriodPreset {
  if (!dateFrom && !dateTo) return 'allTime';
  const candidates: RmrPeriodPreset[] = [
    'thisMonth',
    'lastMonth',
    'thisQuarter',
    'lastQuarter',
    'thisYear',
    'lastYear',
  ];
  for (const preset of candidates) {
    const resolved = resolvePeriodPresetDates(preset);
    if (resolved.dateFrom === dateFrom && resolved.dateTo === dateTo) {
      return preset;
    }
  }
  return 'custom';
}

interface AuditSummaryPayload {
  kpiSummary: {
    receiptsCount: number;
    linesCount: number;
    uniquePoCount: number;
    totalGatePassKg: number;
    totalReceivedKg: number;
    totalDifferenceKg: number;
    totalReturnedKg: number;
    returnsCount: number;
    totalOpeningKg: number;
    totalUsedInProdKg: number;
    totalClosingBalanceKg: number;
  };
  items: ItemWiseReceivingExportItem[];
}

interface RawMaterialReceivingTabCache {
  list: ReceiptHeader[];
  total: number;
  page: number;
  filters: { status?: string; warehouseId?: string; gatePassNo?: string; dateFrom?: string; dateTo?: string; divisionId?: string };
  auditSummary?: AuditSummaryPayload | null;
}
const ATTACH_FILE_MAX = 10 * 1024 * 1024;
const PHOTO_MIME_ALLOW = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_EXT_RE = /\.(jpe?g|png|webp)$/i;
const ATTACH_EXT_ALLOW = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv'];
const ATTACH_MIME_PREFIX = ['application/', 'text/plain', 'text/csv', 'application/csv'];

interface OrgOption { id: string; name: string; divisionCode?: string; sectionCode?: string; departmentCode?: string; divisionId?: string; sectionId?: string; }
interface WarehouseOption { id: string; name: string; warehouseCode?: string; status?: string; warehouseType?: string; divisionId?: string | null; }
interface ItemOption {
  id: string;
  name: string;
  itemCode?: string;
  baseUomId?: string;
  divisionId?: string | null;
  sectionId?: string | null;
  departmentId?: string | null;
  itemType?: string;
}
interface UomOption { id: string; code?: string; name?: string; symbol?: string; status: string; }
interface ProductionOrderOption { id: string; order_number?: string; po_code?: string; status?: string; warehouse_id?: string | null; }

interface PoFulfillmentItem {
  poLineId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  uomId: string;
  uomCode: string;
  orderedQty: number;
  receivedQty: number;
  remainingQty: number;
  percent: number;
  isClosed: boolean;
  overReceived: number;
  receiptCount: number;
}

interface PoFulfillmentData {
  po: {
    id: string;
    po_code: string;
    order_date: string;
    status: string;
    warehouse_id: string;
    warehouse_name?: string;
    warehouse_code?: string;
    supplier_name?: string;
  };
  items: PoFulfillmentItem[];
}

interface FormRefData {
  warehouses: WarehouseOption[];
  items: ItemOption[];
  uoms: UomOption[];
  divisions: OrgOption[];
  productionOrders: ProductionOrderOption[];
  sections: OrgOption[];
  departments: OrgOption[];
}

interface ReceiptLine {
  id?: string;
  lineNumber: number;
  itemId?: string;
  item?: { id: string; name: string; itemCode: string } | null;
  uomId?: string;
  uom?: { id: string; code: string; name?: string; symbol?: string } | null;
  gatePassQuantity: number;
  receivedQuantity: number;
  difference: number;
  remarks?: string | null;
}

interface ReceiptHeader {
  id: string;
  receiptCode: string;
  gatePassNo?: string | null;
  sourceNo?: string | null;
  heatNumber?: string | null;
  receiptDate: string;
  status: string;
  reference?: string | null;
  remarks?: string | null;
  division?: OrgOption | null;
  section?: OrgOption | null;
  department?: OrgOption | null;
  warehouse?: WarehouseOption | null;
  productionOrderId?: string | null;
  purchaseOrderId?: string | null;
  poCode?: string | null;
  lineCount?: number;
  gatePassTotal?: number;
  receivedTotal?: number;
  differenceTotal?: number;
  lines?: ReceiptLine[];
  documents?: ReceiptDocument[];
  ledgerEntries?: Array<{ id: string; transactionType: string; direction: string; quantity: number; transactionDate: string; referenceNumber?: string | null }>;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdByName?: string | null;
  updatedByName?: string | null;
}

interface ReceiptDocument {
  id: string;
  kind: 'PHOTO' | 'ATTACHMENT';
  fileName: string;
  fileUrl: string;
  mimeType?: string | null;
  fileSize?: number | null;
  uploadedAt?: string | null;
}

interface ReceiptInventoryBalance {
  exists: boolean;
  previousOnHand?: number | null;
  onHand: number | null;
  reserved: number | null;
  available: number | null;
  uom?: { id: string; code: string; name?: string; symbol?: string } | null;
  lastUpdatedAt?: string | null;
}

interface ReceiptInventoryRow {
  lineNumber: number;
  item?: { id: string; itemCode: string; name: string } | null;
  uom?: { id: string; code: string; name?: string; symbol?: string } | null;
  receivedQuantity: number;
  gatePassQuantity: number;
  balance: ReceiptInventoryBalance;
}

interface ReceiptInventoryData {
  receiptCode: string;
  receiptDate: string | null;
  status: string;
  warehouse?: { id: string; name: string; warehouseCode?: string; warehouseType?: string } | null;
  items: ReceiptInventoryRow[];
}

/** A photo/attachment held in memory until the receipt header save completes (upload-after-save). */
interface PendingUpload {
  key: string;
  kind: 'PHOTO' | 'ATTACHMENT';
  name: string;
  size: number;
  mime: string;
  file: File;
}

interface LineRow {
  key: string;
  itemId?: string;
  uomId?: string;
  gatePassQuantity?: number;
  receivedQuantity?: number;
}

/** RMR-01-C-C: one item's real inventory balance as returned by /inventory/balances/preview. */
interface BalancePreviewItem {
  itemId: string;
  itemCode: string | null;
  itemName: string | null;
  uomCode: string | null;
  exists: boolean;
  onHand: number | null;
  reserved: number | null;
  available: number | null;
  lastUpdatedAt: string | null;
}

const emptyLine = (): LineRow => ({
  key: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
  gatePassQuantity: undefined,
  receivedQuantity: undefined,
});

const uid = (): string => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

const formatBytes = (b: number): string => {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
};

const WAREHOUSE_COLOR_PALETTES_DARK = [
  { text: '#38bdf8', bg: 'rgba(56, 189, 248, 0.16)', border: 'rgba(56, 189, 248, 0.45)' }, // Cyan (CCD)
  { text: '#c084fc', bg: 'rgba(192, 132, 252, 0.16)', border: 'rgba(192, 132, 252, 0.45)' }, // Purple / Violet (SPI)
  { text: '#fbbf24', bg: 'rgba(251, 191, 36, 0.16)', border: 'rgba(251, 191, 36, 0.45)' }, // Amber / Gold (Main)
  { text: '#34d399', bg: 'rgba(52, 211, 153, 0.16)', border: 'rgba(52, 211, 153, 0.45)' }, // Emerald (FT)
  { text: '#fb7185', bg: 'rgba(251, 113, 133, 0.16)', border: 'rgba(251, 113, 133, 0.45)' }, // Rose (SP)
  { text: '#60a5fa', bg: 'rgba(96, 165, 250, 0.16)', border: 'rgba(96, 165, 250, 0.45)' }, // Sky (ST)
  { text: '#fb923c', bg: 'rgba(251, 146, 60, 0.16)', border: 'rgba(251, 146, 60, 0.45)' }, // Orange (SW)
  { text: '#e879f9', bg: 'rgba(232, 121, 249, 0.16)', border: 'rgba(232, 121, 249, 0.45)' }, // Fuchsia (PVC)
  { text: '#a3e635', bg: 'rgba(163, 230, 53, 0.16)', border: 'rgba(163, 230, 53, 0.45)' }, // Lime (Nipple/Packing)
  { text: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.16)', border: 'rgba(45, 212, 191, 0.45)' }, // Teal (SPL)
];

const WAREHOUSE_COLOR_PALETTES_LIGHT = [
  { text: '#0e7490', bg: '#ecfeff', border: '#a5f3fc' }, // Cyan (CCD)
  { text: '#7e22ce', bg: '#f5f3ff', border: '#ddd6fe' }, // Purple / Violet (SPI)
  { text: '#b45309', bg: '#fffbeb', border: '#fde68a' }, // Amber / Gold (Main)
  { text: '#047857', bg: '#ecfdf5', border: '#a7f3d0' }, // Emerald (FT)
  { text: '#be123c', bg: '#fff1f2', border: '#fecdd3' }, // Rose (SP)
  { text: '#0369a1', bg: '#f0f9ff', border: '#bae6fd' }, // Sky (ST)
  { text: '#c2410c', bg: '#fff7ed', border: '#fed7aa' }, // Orange (SW)
  { text: '#a21caf', bg: '#fdf4ff', border: '#f5d0fe' }, // Fuchsia (PVC)
  { text: '#4d7c0f', bg: '#f7fee7', border: '#d9f99d' }, // Lime (Nipple/Packing)
  { text: '#0f766e', bg: '#f0fdfa', border: '#99f6e4' }, // Teal (SPL)
];

const getWarehouseBadgeStyle = (name?: string, id?: string, isDark: boolean = false) => {
  const palettes = isDark ? WAREHOUSE_COLOR_PALETTES_DARK : WAREHOUSE_COLOR_PALETTES_LIGHT;
  if (!name && !id) return palettes[0];
  const upper = (name || '').toUpperCase();
  if (upper.includes('CCD')) return palettes[0]; // Cyan
  if (upper.includes('SPI') || upper.includes('SPOKE')) return palettes[1]; // Purple
  if (upper.includes('MAIN')) return palettes[2]; // Amber
  if (upper.includes('FT')) return palettes[3]; // Emerald
  if (upper.includes('SP ') || upper.includes('PLATING') || upper.includes('PRODUCTION')) return palettes[4]; // Rose
  if (upper.includes('ST ') || upper.includes('STRAIGHT')) return palettes[5]; // Sky
  if (upper.includes('SW ') || upper.includes('SWAG')) return palettes[6]; // Orange
  if (upper.includes('PVC')) return palettes[7]; // Fuchsia
  if (upper.includes('NIPPLE') || upper.includes('PACKING')) return palettes[8]; // Lime

  const str = id || name || '';
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) & 0xffffffff;
  }
  const idx = Math.abs(hash) % palettes.length;
  return palettes[idx];
};

const ALL_RECEIPT_COLUMNS: { key: string; label: string }[] = [
  { key: 'gatePassNo', label: 'Gate Pass No' },
  { key: 'poNumber', label: 'PO Number' },
  { key: 'heatNumber', label: 'Heat Number' },
  { key: 'orgHierarchy', label: 'Division / Section / Department' },
  { key: 'warehouse', label: 'Warehouse' },
  { key: 'lineCount', label: 'Lines' },
  { key: 'gatePassTotal', label: 'Gate Pass Qty' },
  { key: 'receivedTotal', label: 'Received Qty' },
  { key: 'differenceTotal', label: 'Difference' },
  { key: 'status', label: 'Status' },
  { key: 'receiptDate', label: 'Date' },
  { key: 'receiptCode', label: 'Receipt Code' },
  { key: 'createdByNameDate', label: 'Created By' },
  { key: 'updatedByNameDate', label: 'Updated By' },
  { key: 'actions', label: 'Actions' },
];

const DEFAULT_VISIBLE_COLUMNS = ALL_RECEIPT_COLUMNS.map((c) => c.key);

/**
 * Diagonal Expand / Collapse Icon (two diagonal arrows: ↖ ↘)
 * Matches the user-requested diagonal expansion icon.
 */
const DiagonalExpandIcon: React.FC<{ expanded?: boolean; size?: number; color?: string }> = ({
  expanded,
  size = 13,
  color = 'currentColor',
}) => {
  if (expanded) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ display: 'block', transition: 'transform 0.2s ease' }}
      >
        <polyline points="4 14 10 14 10 20" />
        <line x1="10" y1="14" x2="3" y2="21" />
        <polyline points="20 10 14 10 14 4" />
        <line x1="14" y1="10" x2="21" y2="3" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ display: 'block', transition: 'transform 0.2s ease' }}
    >
      <polyline points="10 4 4 4 4 10" />
      <line x1="4" y1="4" x2="11" y2="11" />
      <polyline points="14 20 20 20 20 14" />
      <line x1="20" y1="20" x2="13" y2="13" />
    </svg>
  );
};

const RawMaterialReceiving: React.FC = () => {
  const { message } = AntApp.useApp();
  const { token } = theme.useToken();
  const { can } = usePermission();
  const canCreate = can('manufacturing.material_receiving.create');
  const canUpdate = can('manufacturing.material_receiving.update');
  const canDelete = can('manufacturing.material_receiving.delete');
  const canExport = can('manufacturing.material_receiving.export');
  const canPrint = can('manufacturing.material_receiving.print');
  const isDark = useThemeStore((state) => state.draft.mode === 'dark');
  const [form] = Form.useForm();
  const cachedTab = useMemo(() => tabSessionCache.get<RawMaterialReceivingTabCache>(RM_RECEIVING_TAB_ID), []);

  const [refData, setRefData] = useState<FormRefData | null>(null);
  const [refState, setRefState] = useState<'loading' | 'error' | 'ready'>('loading');
  const [sections, setSections] = useState<OrgOption[]>([]);
  const [departments, setDepartments] = useState<OrgOption[]>([]);
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [departmentsLoading, setDepartmentsLoading] = useState(false);

  const [rows, setRows] = useState<LineRow[]>([emptyLine()]);
  const rowsRef = useRef<LineRow[]>(rows);
  rowsRef.current = rows;

  const [list, setList] = useState<ReceiptHeader[]>(() => cachedTab?.list ?? []);
  const [total, setTotal] = useState<number>(() => cachedTab?.total ?? 0);
  const [page, setPage] = useState<number>(() => cachedTab?.page ?? 1);
  const [pageSize, setPageSize] = useState<number>(100);
  const [listLoading, setListLoading] = useState(false);
  const [listState, setListState] = useState<'loading' | 'error' | 'ready'>(() => cachedTab ? 'ready' : 'loading');

  const [filters, setFilters] = useState<{ status?: string; warehouseId?: string; gatePassNo?: string; dateFrom?: string; dateTo?: string; divisionId?: string }>(() => cachedTab?.filters ?? {});
  const [periodPreset, setPeriodPreset] = useState<RmrPeriodPreset>(() =>
    detectPeriodPreset(cachedTab?.filters?.dateFrom, cachedTab?.filters?.dateTo),
  );
  const [auditSummary, setAuditSummary] = useState<AuditSummaryPayload | null>(() => cachedTab?.auditSummary ?? null);

  // Raw Material Returns Integration (for Inward vs Outward vs Net Available Stock)
  const [returnsSummary, setReturnsSummary] = useState<{
    totalReturnedKg: number;
    returnsCount: number;
    returnsList: any[];
  }>({
    totalReturnedKg: 0,
    returnsCount: 0,
    returnsList: [],
  });
  const [returnsLoading, setReturnsLoading] = useState(false);
  const [returnsModalOpen, setReturnsModalOpen] = useState(false);

  // Customizable Column Visibility state with persistence
  const [visibleColumns, setVisibleColumns] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('pwi_rmr_visible_columns');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const set = new Set(parsed);
          set.add('gatePassNo');
          set.add('poNumber');
          set.add('heatNumber');
          return Array.from(set);
        }
      }
    } catch { /* ignore */ }
    return DEFAULT_VISIBLE_COLUMNS;
  });

  const handleColumnToggle = useCallback((key: string, checked: boolean) => {
    setVisibleColumns((prev) => {
      const next = checked ? [...prev, key] : prev.filter((k) => k !== key);
      if (next.length === 0) return prev;
      try {
        localStorage.setItem('pwi_rmr_visible_columns', JSON.stringify(next));
      } catch { /* ignore */ }
      return next;
    });
  }, []);

  const handleSelectAllColumns = useCallback(() => {
    const all = ALL_RECEIPT_COLUMNS.map((c) => c.key);
    setVisibleColumns(all);
    try {
      localStorage.setItem('pwi_rmr_visible_columns', JSON.stringify(all));
    } catch { /* ignore */ }
  }, []);

  const handleResetColumns = useCallback(() => {
    setVisibleColumns(DEFAULT_VISIBLE_COLUMNS);
    try {
      localStorage.removeItem('pwi_rmr_visible_columns');
    } catch { /* ignore */ }
  }, []);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [detail, setDetail] = useState<ReceiptHeader | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);

  // RMR-01-C: read-only inventory view for the open receipt detail.
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [inventoryData, setInventoryData] = useState<ReceiptInventoryData | null>(null);
  const [inventoryError, setInventoryError] = useState<string | null>(null);

  // RMR-01-C-C: live inventory balance preview inside the receiving form
  // (READ-ONLY — the GET below never posts ledger or mutates balances).
  const [invPreview, setInvPreview] = useState<Record<string, BalancePreviewItem>>({});
  const [invPreviewLoading, setInvPreviewLoading] = useState<Record<string, boolean>>({});
  const [invPreviewError, setInvPreviewError] = useState<Record<string, string>>({});
  const [invPreviewRetryTick, setInvPreviewRetryTick] = useState(0);
  const invPreviewReqRef = useRef(0);
  // For EDIT: the already-posted received quantity per item of the loaded
  // receipt. The preview subtracts it so editing never double-counts stock
  // (mirrors the backend reverse-then-reapply delta convention).
  const [priorPosted, setPriorPosted] = useState<Array<{ itemId: string; receivedQuantity: number }>>([]);

  // Photos/attachments added but not yet uploaded (upload-after-save).
  const [pendingFiles, setPendingFiles] = useState<PendingUpload[]>([]);
  const pendingFilesRef = useRef<PendingUpload[]>(pendingFiles);
  pendingFilesRef.current = pendingFiles;

  // Documents already persisted on the backend (edit mode).
  const [existingDocs, setExistingDocs] = useState<ReceiptDocument[]>([]);

  // Hidden file inputs for photo capture / attachment picker.
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<Record<string, string>>({});

  // SaveResultDialog states
  const [saveDialogVisible, setSaveDialogVisible] = useState(false);
  const [saveDialogPhase, setSaveDialogPhase] = useState<SaveResultPhase>('loading');
  const [saveDialogResult, setSaveDialogResult] = useState<SaveResultData | null>(null);
  const [saveDialogError, setSaveDialogError] = useState<string | undefined>(undefined);
  const [saveDialogSuccessTitle, setSaveDialogSuccessTitle] = useState<string>('Receipt Confirmed Successfully');
  const [saveDialogLoadingTitle, setSaveDialogLoadingTitle] = useState<string>('Posting Raw Material Receipt...');
  const [saveDialogLoadingHint, setSaveDialogLoadingHint] = useState<string>('Validating division scopes and posting real-time inventory ledger movements...');
  const [saveDialogRetry, setSaveDialogRetry] = useState<(() => void) | undefined>(undefined);

  // Toggle state to hide/show the Live Verification Panel on the right
  const [showLivePreview, setShowLivePreview] = useState<boolean>(true);

  // Item Stock Movement History (Ledger) drill-down modal state
  const [ledgerModalOpen, setLedgerModalOpen] = useState(false);
  const [ledgerItem, setLedgerItem] = useState<{ id: string; itemCode: string; name: string } | null>(null);
  const [ledgerWarehouse, setLedgerWarehouse] = useState<{ id?: string; name?: string } | null>(null);

  const handleOpenLedger = (itemId: string, itemCode?: string, name?: string, warehouseId?: string, warehouseName?: string) => {
    setLedgerItem({ id: itemId, itemCode: itemCode || '', name: name || '' });
    setLedgerWarehouse(warehouseId ? { id: warehouseId, name: warehouseName } : null);
    setLedgerModalOpen(true);
  };

  // Queued restore: the draft is only applied once the reference data is present.
  const [queuedRestore, setQueuedRestore] = useState<ReceiptDraft | null>(null);

  // Subscribes to restore requests from the persistent minimized dock.
  const pendingRestoreValue = useRawReceiptDraftStore((s) => s.pendingRestore);

  // Form watchers for real-time live verification preview
  const watchDivision = Form.useWatch('divisionId', form);
  const watchSection = Form.useWatch('sectionId', form);
  const watchDepartment = Form.useWatch('departmentId', form);
  const watchWarehouse = Form.useWatch('warehouseId', form);
  const watchReceiptDate = Form.useWatch('receiptDate', form);
  const watchGatePassNo = Form.useWatch('gatePassNo', form);
  const watchSourceNo = Form.useWatch('sourceNo', form);
  const watchHeatNumber = Form.useWatch('heatNumber', form);
  const watchPoId = Form.useWatch('productionOrderId', form);

  // PO Fulfillment stats state for monthly blanket order tracking & remaining balance
  const [poFulfillment, setPoFulfillment] = useState<PoFulfillmentData | null>(null);
  const [poLoading, setPoLoading] = useState<boolean>(false);

  useEffect(() => {
    if (!watchPoId) {
      setPoFulfillment(null);
      return;
    }
    let cancelled = false;
    setPoLoading(true);
    apiService
      .get<any>(`/inventory/receipts/po-fulfillment/${watchPoId}`)
      .then((res: any) => {
        const payload = res?.data || res;
        if (!cancelled && payload?.po && payload?.items) {
          setPoFulfillment(payload);
        }
      })
      .catch((err) => {
        console.warn('Failed to load PO fulfillment progress:', err);
        if (!cancelled) setPoFulfillment(null);
      })
      .finally(() => {
        if (!cancelled) setPoLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [watchPoId]);

  // Real-time map of receiving quantity by item in the current open receipt modal
  const currentReceivingByItem = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rows) {
      if (r.itemId) {
        const qty = Number(r.receivedQuantity || 0);
        map.set(r.itemId, (map.get(r.itemId) || 0) + qty);
      }
    }
    return map;
  }, [rows]);

  // Quick prefill of remaining items from this PO into the receiving lines table
  const handlePrefillPoItems = useCallback(() => {
    if (!poFulfillment?.items || poFulfillment.items.length === 0) return;
    const openItems = poFulfillment.items.filter((it) => it.remainingQty > 0);
    if (openItems.length === 0) {
      message.info('All items in this Purchase Order are already fulfilled!');
      return;
    }
    const newRows: LineRow[] = openItems.map((it) => ({
      key: uid(),
      itemId: it.itemId,
      uomId: it.uomId,
      gatePassQuantity: it.remainingQty,
      receivedQuantity: it.remainingQty,
      remarks: `PO Delivery: ${poFulfillment.po.po_code}`,
    }));
    setRows(newRows);
    message.success(`Prefilled ${openItems.length} open PO items with remaining quantities`);
  }, [poFulfillment, message]);

  // Filter raw materials strictly by selected Division (plus shared items without division)
  const filteredItems = useMemo(() => {
    if (!refData?.items) return [];
    const rawMaterials = refData.items.filter((i) => !i.itemType || i.itemType === 'RAW_MATERIAL');
    if (!watchDivision) return rawMaterials;
    return rawMaterials.filter((i) => !i.divisionId || i.divisionId === watchDivision);
  }, [refData?.items, watchDivision]);

  // Helper: Identify raw material warehouses (RM-001-CCD, RM-002-SPI, etc.)
  const isRawMaterialWarehouse = useCallback((w: WarehouseOption) => {
    const n = (w.name || '').toLowerCase();
    const c = (w.warehouseCode || '').toLowerCase();
    return n.includes('raw material') || isRawMaterialName(n) || isRawMaterialName(c);
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  // Draft persistence — the live form/rows are mirrored into the global store
  // so navigation never destroys them and the minimized bar can restore them.
  // ─────────────────────────────────────────────────────────────────────────
  const commitDraft = useCallback((editing: string | null) => {
    useRawReceiptDraftStore.getState().updateDraft({
      editingId: editing,
      values: form.getFieldsValue(),
      rows: rowsRef.current,
      pendingFiles: pendingFilesRef.current,
    });
  }, [form]);

  // ─────────────────────────────────────────────────────────────────────────
  // Lookup options (single source of truth = form-data bundle, cached in the
  // application session). Division → Section → Department resolves client-side
  // with ZERO extra API calls, so cascades are instant.
  // ─────────────────────────────────────────────────────────────────────────
  const divisionOptions = useMemo(
    () => (refData?.divisions || []).map((d) => ({ value: d.id, label: formatNameWithCode(d.name, d.divisionCode) })),
    [refData?.divisions],
  );

  // Raw Material Receiving only operates on Raw Material warehouses
  const rawMaterialWarehouses = useMemo(() => {
    const all = refData?.warehouses || [];
    const rms = all.filter(isRawMaterialWarehouse);
    return rms.length > 0 ? rms : all;
  }, [refData?.warehouses, isRawMaterialWarehouse]);

  // Main list top FilterBar options: lists all Raw Material warehouses
  const warehouseOptions = useMemo(
    () => rawMaterialWarehouses.map((w) => ({ value: w.id, label: formatNameWithCode(w.name, w.warehouseCode) })),
    [rawMaterialWarehouses],
  );

  // Modal Receiving Warehouse dropdown:
  // Strictly filtered by selected Division!
  // When CCD is selected, shows ONLY CCD Raw Material Warehouse (RM-001-CCD)
  // When SPD is selected, shows ONLY SPI Raw Material Warehouse (RM-002-SPI)
  // No other division warehouses or production department stores ever show in the dropdown.
  const modalWarehouseOptions = useMemo(() => {
    if (!refData?.warehouses) return [];
    let list = refData.warehouses;
    if (watchDivision) {
      list = list.filter((w) => w.divisionId === watchDivision);
    }
    const rmList = list.filter(isRawMaterialWarehouse);
    const finalWarehouses = rmList.length > 0 ? rmList : list;
    return finalWarehouses.map((w) => ({ value: w.id, label: formatNameWithCode(w.name, w.warehouseCode) }));
  }, [refData?.warehouses, watchDivision, isRawMaterialWarehouse]);

  const availableSections = sections.length > 0 ? sections : (refData?.sections || []);
  const sectionOptions = useMemo(
    () => availableSections
      .filter((s) => !watchDivision || !s.divisionId || s.divisionId === watchDivision)
      .map((s) => ({ value: s.id, label: formatNameWithCode(s.name, s.sectionCode) })),
    [availableSections, watchDivision],
  );

  const availableDepartments = departments.length > 0 ? departments : (refData?.departments || []);
  const departmentOptions = useMemo(
    () => (watchSection ? availableDepartments
      .filter((d) => d.sectionId === watchSection && (!watchDivision || !d.divisionId || d.divisionId === watchDivision))
      .map((d) => ({ value: d.id, label: formatNameWithCode(d.name, d.departmentCode) }))
      : []),
    [availableDepartments, watchDivision, watchSection],
  );

  const itemOptions = useMemo(
    () => filteredItems.map((i) => ({ value: i.id, label: formatNameWithCode(i.name, i.itemCode) })),
    [filteredItems],
  );

  const uomOptions = useMemo(
    () => (refData?.uoms || []).map((u) => ({ value: u.id, label: u.code || u.symbol || u.name || u.id })),
    [refData?.uoms],
  );

  const poOptions = useMemo(() => {
    const all = (refData?.productionOrders || []) as ProductionOrderOption[];
    if (all.length === 0) return [];

    const isClosedOrFullyReceived = (status?: string) => {
      if (!status) return false;
      const s = status.toUpperCase();
      return s === 'FULLY_RECEIVED' || s === 'CLOSED' || s === 'CANCELLED';
    };

    // Filter out fully received or closed POs so active receiving only offers open POs
    const activePOs = all.filter((o) => !isClosedOrFullyReceived(o.status));

    const formatOption = (o: ProductionOrderOption) => {
      const code = o.po_code || o.order_number || o.id;
      const statusText = o.status ? ` (${o.status.replace(/_/g, ' ')})` : '';
      return { value: o.id, label: `${code}${statusText}` };
    };

    if (watchWarehouse) {
      // 1. POs specifically assigned to this receiving store/warehouse ONLY
      const storeMatched = activePOs.filter((o) => o.warehouse_id === watchWarehouse);
      // Keep selected PO if user is viewing or editing an existing receipt
      if (watchPoId && !storeMatched.some((o) => o.id === watchPoId)) {
        const currentPo = all.find((o) => o.id === watchPoId);
        if (currentPo) storeMatched.unshift(currentPo);
      }
      return storeMatched.map(formatOption);
    }

    // Default: show all available active POs
    return activePOs.map(formatOption);
  }, [refData?.productionOrders, watchWarehouse, watchPoId]);

  const productionOrderOptions = poOptions;

  // ─────────────────────────────────────────────────────────────────────────
  // Reference data loading with request-id guard (ignores stale responses) and
  // session cache reuse — repeated page visits never re-request the same data.
  // ─────────────────────────────────────────────────────────────────────────
  const refReqRef = useRef(0);
  // Single-flight guard: concurrent mounts (e.g. React StrictMode in dev) share
  // one in-flight form-data request so the lookup is never issued twice.
  const refLoadPromiseRef = useRef<Promise<FormRefData> | null>(null);
  const loadRef = useCallback(async () => {
    const cached = useRawReceiptDraftStore.getState().getRefCache();
    if (cached) {
      setRefData(cached.data as unknown as FormRefData);
      setRefState('ready');
      return;
    }
    const reqId = ++refReqRef.current;
    setRefState('loading');
    if (!refLoadPromiseRef.current) {
      refLoadPromiseRef.current = (async () => {
        const res = await apiService.get<{ data: FormRefData }>('/inventory/receipts/gate-pass/form-data');
        useRawReceiptDraftStore.getState().setRefCache(res.data as unknown as OrgBundle);
        return res.data;
      })();
    }
    try {
      const data = await refLoadPromiseRef.current;
      if (reqId !== refReqRef.current) return;
      setRefData(data);
      setRefState('ready');
    } catch {
      if (reqId !== refReqRef.current) return;
      setRefState('error');
    } finally {
      refLoadPromiseRef.current = null;
    }
  }, []);

  const loadReturnsSummary = useCallback(async (f: typeof filters = filters) => {
    setReturnsLoading(true);
    try {
      const retParams: any = { page: 1, limit: 1000 };
      if (f.divisionId) retParams.divisionId = f.divisionId;
      if (f.warehouseId) retParams.warehouseId = f.warehouseId;
      if (f.dateFrom) retParams.dateFrom = f.dateFrom;
      if (f.dateTo) retParams.dateTo = f.dateTo;

      const res = await apiService.get<{ data: any[]; total: number }>('/inventory/receipts/returns', retParams);
      const rows = res.data || [];
      const totalReturned = rows.reduce((acc: number, r: any) => acc + Number(r.quantityTotal || 0), 0);
      setReturnsSummary({
        totalReturnedKg: totalReturned,
        returnsCount: res.total || rows.length,
        returnsList: rows,
      });
    } catch {
      setReturnsSummary({
        totalReturnedKg: 0,
        returnsCount: 0,
        returnsList: [],
      });
    } finally {
      setReturnsLoading(false);
    }
  }, []);

  const loadList = useCallback(async (p: number = page, f: typeof filters = filters, ps: number = pageSize) => {
    setListLoading(true);
    void loadReturnsSummary(f);
    try {
      const [listSettled, auditSettled] = await Promise.allSettled([
        apiService.get<{ data: ReceiptHeader[]; total: number }>('/inventory/receipts/gate-pass', {
          page: p,
          limit: ps || pageSize,
          ...f,
        }),
        apiService.get<{ data?: AuditSummaryPayload } & Partial<AuditSummaryPayload>>(
          '/inventory/receipts/gate-pass/audit-summary',
          { ...f },
        ),
      ]);

      if (listSettled.status !== 'fulfilled') {
        throw listSettled.reason;
      }

      const res = listSettled.value;
      const loadedList = res.data || [];
      setList(loadedList);
      setTotal(res.total || 0);
      setListState('ready');

      let parsedAudit: AuditSummaryPayload | null = null;
      if (auditSettled.status === 'fulfilled') {
        const raw = auditSettled.value?.data ?? auditSettled.value;
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.kpiSummary && Array.isArray(raw.items)) {
          parsedAudit = raw as AuditSummaryPayload;
        }
      }
      setAuditSummary(parsedAudit);

      // Persist to session cache so switching back restores rows, filters & reconciled audit summary
      tabSessionCache.set<RawMaterialReceivingTabCache>(RM_RECEIVING_TAB_ID, {
        list: loadedList,
        total: res.total || 0,
        page: p,
        filters: f,
        auditSummary: parsedAudit,
      });
    } catch {
      setList([]);
      setTotal(0);
      setAuditSummary(null);
      setListState('error');
    } finally {
      setListLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, filters, loadReturnsSummary]);

  // Dynamic on-demand loading of lines when a row is expanded
  const [expandedLinesMap, setExpandedLinesMap] = useState<Record<string, ReceiptLine[]>>({});
  const [expandedLoadingMap, setExpandedLoadingMap] = useState<Record<string, boolean>>({});

  const handleExpandRow = useCallback(async (expanded: boolean, record: ReceiptHeader) => {
    if (!expanded) return;
    if (record.lines && record.lines.length > 0) return;
    if (expandedLinesMap[record.id] && expandedLinesMap[record.id].length > 0) return;

    setExpandedLoadingMap((prev) => ({ ...prev, [record.id]: true }));
    try {
      const res = await apiService.get<{ data: ReceiptHeader }>(`/inventory/receipts/gate-pass/${record.id}`);
      const fetchedLines = res?.data?.lines || [];
      setExpandedLinesMap((prev) => ({ ...prev, [record.id]: fetchedLines }));
      setList((prevList) =>
        prevList.map((item) => (item.id === record.id ? { ...item, lines: fetchedLines } : item)),
      );
    } catch (err) {
      console.error('Failed to load expanded receipt lines:', err);
    } finally {
      setExpandedLoadingMap((prev) => ({ ...prev, [record.id]: false }));
    }
  }, [expandedLinesMap]);

  useEffect(() => { void loadRef(); }, [loadRef]);
  useEffect(() => {
    // If the tab was already loaded in this session, verify that rows have lines
    const cached = tabSessionCache.get<RawMaterialReceivingTabCache>(RM_RECEIVING_TAB_ID);
    const hasLinesInCache = cached?.list && cached.list.length > 0 && cached.list.some((r) => r.lines && r.lines.length > 0);
    if (!tabSessionCache.has(RM_RECEIVING_TAB_ID) || !hasLinesInCache || cached?.auditSummary === undefined) {
      tabSessionCache.remove(RM_RECEIVING_TAB_ID);
      void loadList(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadList]);

  // Global header/tab refresh event listener
  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, RM_RECEIVING_TAB_ID)) {
        tabSessionCache.remove(RM_RECEIVING_TAB_ID);
        void loadList(1);
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadList]);

  const loadSections = useCallback(async (divisionId: string) => {
    const bundled = (refData?.sections || []).filter((s) => !s.divisionId || s.divisionId === divisionId);
    if (bundled.length > 0) {
      setSections(bundled);
      return bundled;
    }
    setSectionsLoading(true);
    try {
      const res = await apiService.get<{ data: OrgOption[] }>('/inventory/receipts/organization/sections', { divisionId });
      const list = res.data || [];
      setSections(list);
      return list;
    } catch {
      setSections([]);
      return [];
    } finally {
      setSectionsLoading(false);
    }
  }, [refData?.sections]);

  const loadDepartments = useCallback(async (divisionId: string, sectionId: string) => {
    const bundled = (refData?.departments || []).filter(
      (d) => d.sectionId === sectionId && (!d.divisionId || d.divisionId === divisionId),
    );
    if (bundled.length > 0) {
      setDepartments(bundled);
      return bundled;
    }
    setDepartmentsLoading(true);
    try {
      const res = await apiService.get<{ data: OrgOption[] }>('/inventory/receipts/organization/departments', { divisionId, sectionId });
      const list = res.data || [];
      setDepartments(list);
      return list;
    } catch {
      setDepartments([]);
      return [];
    } finally {
      setDepartmentsLoading(false);
    }
  }, [refData?.departments]);

  useEffect(() => {
    if (watchDivision) {
      void loadSections(watchDivision);
    } else {
      setSections([]);
    }
  }, [watchDivision, loadSections]);

  useEffect(() => {
    if (watchDivision && watchSection) {
      void loadDepartments(watchDivision, watchSection);
    } else {
      setDepartments([]);
    }
  }, [watchDivision, watchSection, loadDepartments]);

  // Division → Section → Department cascade validation + single-option auto
  // selection. Runs on every relevant change (user pick, draft restore, late
  // reference data) and is purely derived from real master data — no hardcoding.
  useEffect(() => {
    if (!watchDivision) return;

    const availableSecs = sections.length > 0 ? sections : (refData?.sections || []);
    const secOptions = availableSecs.filter((s) => !s.divisionId || s.divisionId === watchDivision);
    const curSec = form.getFieldValue('sectionId');
    let nextSec = curSec && secOptions.some((s) => s.id === curSec) ? curSec : undefined;
    if (secOptions.length === 1) nextSec = secOptions[0].id;
    if (nextSec !== curSec) form.setFieldValue('sectionId', nextSec);

    const secId = watchSection !== undefined && secOptions.some((s) => s.id === watchSection) ? watchSection : nextSec;
    if (!secId) {
      if (form.getFieldValue('departmentId') !== undefined) form.setFieldValue('departmentId', undefined);
      commitDraft(editingId);
      return;
    }

    const availableDepts = departments.length > 0 ? departments : (refData?.departments || []);
    const deptOptions = availableDepts.filter(
      (d) => d.sectionId === secId && (!d.divisionId || d.divisionId === watchDivision),
    );
    const curDept = form.getFieldValue('departmentId');
    let nextDept = curDept && deptOptions.some((d) => d.id === curDept) ? curDept : undefined;
    if (deptOptions.length === 1) nextDept = deptOptions[0].id;
    if (nextDept !== curDept) form.setFieldValue('departmentId', nextDept);

    commitDraft(editingId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchDivision, watchSection, refData, sections, departments]);

  // Auto-select division-matched Raw Material Warehouse when division changes or modal opens
  useEffect(() => {
    if (refState !== 'ready' || !modalOpen || !refData?.warehouses) return;
    const curWh = form.getFieldValue('warehouseId');

    if (watchDivision) {
      const divWhs = refData.warehouses.filter((w) => w.divisionId === watchDivision);
      const rmWhs = divWhs.filter(isRawMaterialWarehouse);
      const targetWhs = rmWhs.length > 0 ? rmWhs : divWhs;
      // If no warehouse is selected or current warehouse does NOT belong to this division's candidates, auto-select
      if (targetWhs.length > 0 && (!curWh || !targetWhs.some((w) => w.id === curWh))) {
        form.setFieldValue('warehouseId', targetWhs[0].id);
        commitDraft(editingId);
      }
    } else if (refData.warehouses.length === 1 && !curWh) {
      form.setFieldValue('warehouseId', refData.warehouses[0].id);
      commitDraft(editingId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refState, modalOpen, watchDivision, refData?.warehouses, isRawMaterialWarehouse]);

  // When division changes, auto-clear rows with items that do not belong to the selected division
  useEffect(() => {
    if (watchDivision && refData?.items) {
      const next = rowsRef.current.map((r) => {
        if (!r.itemId) return r;
        const item = refData.items.find((i) => i.id === r.itemId);
        if (item?.divisionId && item.divisionId !== watchDivision) {
          return { ...r, itemId: undefined, uomId: undefined };
        }
        return r;
      });
      rowsRef.current = next;
      setRows(next);
      commitDraft(editingId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchDivision, refData?.items]);

  const totals = useMemo(() => {
    let gatePassTotal = 0; let receivedTotal = 0;
    for (const r of rows) {
      gatePassTotal += Number(r.gatePassQuantity || 0);
      receivedTotal += Number(r.receivedQuantity || 0);
    }
    return { gatePassTotal, receivedTotal, differenceTotal: gatePassTotal - receivedTotal };
  }, [rows]);

  // ─────────────────────────────────────────────────────────────────────────
  // RMR-01-C-C: live inventory balance preview (READ-ONLY — never posts).
  // One request per (warehouse × selected item set) — bulk, no N+1. Re-fetched
  // ONLY when an item or the receiving warehouse changes (or on Retry after a
  // failure). Typing Received Qty never triggers a network call.
  // ─────────────────────────────────────────────────────────────────────────
  const invPreviewSignature = useMemo(() => {
    const itemIds = [...new Set(rows.map((r) => r.itemId).filter((v): v is string => !!v))].sort();
    return `${watchWarehouse ?? ''}|${itemIds.join(',')}`;
  }, [rows, watchWarehouse]);

  useEffect(() => {
    const [warehouseId, idsStr] = invPreviewSignature.split('|');
    const itemIds = idsStr ? idsStr.split(',').filter(Boolean) : [];
    if (!warehouseId || itemIds.length === 0) {
      setInvPreview({});
      setInvPreviewLoading({});
      setInvPreviewError({});
      return;
    }
    const reqId = ++invPreviewReqRef.current;
    setInvPreviewLoading((prev) => {
      const next = { ...prev };
      itemIds.forEach((id) => { next[id] = true; });
      return next;
    });
    apiService
      .get<{ data: { companyId: string; warehouseId: string; items: BalancePreviewItem[] } }>(
        '/inventory/balances/preview',
        { warehouseId, itemIds: itemIds.join(',') },
      )
      .then((res) => {
        if (reqId !== invPreviewReqRef.current) return;
        const map: Record<string, BalancePreviewItem> = {};
        (res.data?.items || []).forEach((it) => { if (it?.itemId) map[it.itemId] = it; });
        setInvPreview(map);
        setInvPreviewError((prev) => {
          const next = { ...prev };
          itemIds.forEach((id) => { delete next[id]; });
          return next;
        });
      })
      .catch(async () => {
        if (reqId !== invPreviewReqRef.current) return;
        // Resilient cloud fallback: query standard /inventory/balances for this warehouse
        try {
          const fallbackRes = await apiService.get<any>('/inventory/balances', {
            warehouseId,
            limit: 200,
          });
          if (reqId !== invPreviewReqRef.current) return;
          const balancesList: any[] = Array.isArray(fallbackRes?.data)
            ? fallbackRes.data
            : Array.isArray(fallbackRes?.balances)
            ? fallbackRes.balances
            : [];
          const byItem = new Map<string, any>();
          balancesList.forEach((b) => {
            if (b?.itemId) byItem.set(b.itemId, b);
          });
          const map: Record<string, BalancePreviewItem> = {};
          itemIds.forEach((id) => {
            const b = byItem.get(id);
            const refItem = refData?.items?.find((i) => i.id === id);
            const refUom = refData?.uoms?.find((u) => u.id === refItem?.baseUomId || u.id === (refItem as any)?.uomId);
            const fallbackUom = refUom?.code || refUom?.symbol || 'KG';

            if (b) {
              map[id] = {
                itemId: id,
                itemCode: b.item?.itemCode || b.item?.code || refItem?.itemCode || null,
                itemName: b.item?.name || refItem?.name || null,
                uomCode: b.uom?.code || b.item?.uom?.code || fallbackUom,
                exists: true,
                onHand: Number(b.onHand ?? 0),
                reserved: Number(b.reserved ?? 0),
                available: Number(b.available ?? 0),
                lastUpdatedAt: b.updatedAt || null,
              };
            } else {
              map[id] = {
                itemId: id,
                itemCode: refItem?.itemCode || null,
                itemName: refItem?.name || null,
                uomCode: fallbackUom,
                exists: false,
                onHand: 0,
                reserved: 0,
                available: 0,
                lastUpdatedAt: null,
              };
            }
          });
          setInvPreview(map);
          setInvPreviewError((prev) => {
            const next = { ...prev };
            itemIds.forEach((id) => { delete next[id]; });
            return next;
          });
        } catch {
          if (reqId !== invPreviewReqRef.current) return;
          setInvPreviewError((prev) => {
            const next = { ...prev };
            itemIds.forEach((id) => { next[id] = 'Unable to load current inventory.'; });
            return next;
          });
        }
      })
      .finally(() => {
        if (reqId !== invPreviewReqRef.current) return;
        setInvPreviewLoading((prev) => {
          const next = { ...prev };
          itemIds.forEach((id) => { delete next[id]; });
          return next;
        });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invPreviewSignature, invPreviewRetryTick]);

  const invUomByItem: Record<string, string> = useMemo(() => {
    const byId: Record<string, string> = {};
    (refData?.uoms || []).forEach((u) => { if (u.id) byId[u.id] = u.code || u.symbol || u.name || ''; });
    return byId;
  }, [refData?.uoms]);

  const invCurrentOnHand = (itemId?: string): number | null => {
    if (!itemId) return null;
    const it = invPreview[itemId];
    if (!it) return null;
    if (!it.exists) return 0; // no balance record ⇒ real zero (shown with a hint, never a fabricated error)
    return Number(it.onHand);
  };

  const invPriorForItem = (itemId?: string): number => {
    if (!itemId) return 0;
    return priorPosted.filter((p) => p.itemId === itemId).reduce((s, p) => s + Number(p.receivedQuantity || 0), 0);
  };

  const invUomCodeForRow = (r: LineRow): string => {
    if (r.uomId && invUomByItem[r.uomId]) return invUomByItem[r.uomId];
    return r.itemId ? (invPreview[r.itemId]?.uomCode ?? '') : '';
  };

  const invAfterReceipt = (r: LineRow): number | null => {
    if (!r.itemId) return null;
    const cur = invCurrentOnHand(r.itemId);
    const received = Number(r.receivedQuantity);
    if (cur === null || !Number.isFinite(received) || received < 0) return null;
    return cur + received - invPriorForItem(r.itemId);
  };

  const invUomCodeForItem = (itemId: string): string => {
    const row = rows.find((r) => r.itemId === itemId);
    if (row?.uomId && invUomByItem[row.uomId]) return invUomByItem[row.uomId];
    return invPreview[itemId]?.uomCode ?? '';
  };

  const retryInvPreview = useCallback(() => setInvPreviewRetryTick((t) => t + 1), []);

  const invSummaryGroups = useMemo(() => {
    type G = {
      itemId: string; itemCode: string; itemName: string; uomCode: string;
      current: number | null; received: number; prior: number; after: number | null;
      missing: boolean; loading: boolean; error: string | null;
    };
    const groups: G[] = [];
    const byId = new Map<string, G>();
    const upsert = (itemId: string): G => {
      let g = byId.get(itemId);
      if (!g) {
        const item = refData?.items.find((i) => i.id === itemId);
        const existing = invPreview[itemId];
        g = {
          itemId,
          itemCode: item?.itemCode || existing?.itemCode || '',
          itemName: item?.name || existing?.itemName || '',
          uomCode: invUomCodeForItem(itemId),
          current: invCurrentOnHand(itemId),
          received: 0,
          prior: invPriorForItem(itemId),
          after: null,
          missing: !!existing && !existing.exists,
          loading: !!invPreviewLoading[itemId],
          error: invPreviewError[itemId] ?? null,
        };
        byId.set(itemId, g);
        groups.push(g);
      }
      return g;
    };
    rows.filter((r) => r.itemId).forEach((r) => {
      if (!r.itemId) return;
      const g = upsert(r.itemId);
      g.received += Number(r.receivedQuantity || 0);
      g.uomCode = invUomCodeForItem(r.itemId) || g.uomCode;
    });
    // Keep previously-posted items in the summary so the edit delta stays
    // truthful even if the user removes an item from the line grid.
    priorPosted.forEach((p) => { if (p.itemId) { upsert(p.itemId); } });
    groups.forEach((g) => {
      g.current = invCurrentOnHand(g.itemId);
      g.prior = invPriorForItem(g.itemId);
      g.after = g.current === null ? null : g.current + g.received - g.prior;
    });
    return groups;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, refData?.items, invPreview, invPreviewLoading, invPreviewError, priorPosted, invUomCodeForItem]);

  // ─────────────────────────────────────────────────────────────────────────
  // Restore / open helpers
  // ─────────────────────────────────────────────────────────────────────────
  const applyDraftToForm = useCallback((draft: ReceiptDraft) => {
    const v = draft.values || {};
    form.setFieldsValue({
      divisionId: v.divisionId,
      sectionId: v.sectionId,
      departmentId: v.departmentId,
      warehouseId: v.warehouseId,
      receiptDate: v.receiptDate ? dayjs(v.receiptDate as any) : dayjs(),
      gatePassNo: v.gatePassNo,
      sourceNo: v.sourceNo,
      heatNumber: v.heatNumber,
      productionOrderId: v.productionOrderId,
      remarks: v.remarks,
    });
    if (typeof v.divisionId === 'string' && v.divisionId) void loadSections(v.divisionId);
    if (typeof v.divisionId === 'string' && v.divisionId && typeof v.sectionId === 'string' && v.sectionId) {
      void loadDepartments(v.divisionId, v.sectionId);
    }
    const restoredRows = draft.rows && draft.rows.length ? draft.rows : [emptyLine()];
    rowsRef.current = restoredRows;
    setRows(restoredRows);
    const restoredFiles = (draft.pendingFiles || []).filter((p) => p && p.file);
    pendingFilesRef.current = restoredFiles.map((p) => ({ key: p.key, kind: p.kind, name: p.name, size: p.size, mime: p.mime, file: p.file }));
    setPendingFiles(pendingFilesRef.current);
    setEditingId(draft.editingId ?? null);
    setModalOpen(true);
  }, [form]);

  // Restore request from the persistent dock (either on mount or while mounted).
  useEffect(() => {
    const st = useRawReceiptDraftStore.getState();
    if (st.pendingRestore) {
      st.clearPendingRestore();
      if (st.draft) {
        if (refState === 'loading') setQueuedRestore(st.draft);
        else applyDraftToForm(st.draft);
      } else {
        openCreate();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRestoreValue]);

  // When returning to the page with a session that was open (not minimized),
  // restore it automatically so no entered data is lost.
  useEffect(() => {
    const st = useRawReceiptDraftStore.getState();
    if (st.draft && !st.minimized && !st.pendingRestore && !modalOpen) {
      if (refState === 'loading') setQueuedRestore(st.draft);
      else applyDraftToForm(st.draft);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply a queued restore once reference data is available.
  useEffect(() => {
    if (queuedRestore && refState !== 'loading') {
      applyDraftToForm(queuedRestore);
      setQueuedRestore(null);
    }
  }, [queuedRestore, refState, applyDraftToForm]);

  const openCreate = useCallback(() => {
    setEditingId(null);
    form.resetFields();
    form.setFieldValue('receiptDate', dayjs());
    const next = [emptyLine()];
    rowsRef.current = next;
    setRows(next);
    setSections([]);
    setDepartments([]);
    pendingFilesRef.current = [];
    setPendingFiles([]);
    setExistingDocs([]);
    setPriorPosted([]);
    setModalOpen(true);
    useRawReceiptDraftStore.getState().updateDraft({
      editingId: null,
      values: form.getFieldsValue(),
      rows: next,
      pendingFiles: [],
    });
  }, [form]);

  const openEdit = useCallback(async (rec: ReceiptHeader) => {
    setEditingId(rec.id);
    try {
      const res = await apiService.get<{ data: ReceiptHeader }>(`/inventory/receipts/gate-pass/${rec.id}`);
      const d = res.data;
      const matchedPo = (refData?.productionOrders || []).find((p: any) =>
        p.id === d.purchaseOrderId ||
        p.id === d.productionOrderId ||
        (d.reference && (p.po_code === d.reference || p.order_number === d.reference)) ||
        ((d as any).poCode && (p.po_code === (d as any).poCode || p.order_number === (d as any).poCode))
      );
      const selectedPoId = matchedPo ? matchedPo.id : (d.purchaseOrderId || d.productionOrderId || undefined);
      const selectedPoRef = d.reference || (matchedPo ? (matchedPo.po_code || matchedPo.order_number) : undefined);

      form.setFieldsValue({
        divisionId: d.division?.id,
        sectionId: d.section?.id,
        departmentId: d.department?.id,
        warehouseId: d.warehouse?.id,
        receiptDate: d.receiptDate ? dayjs(d.receiptDate) : dayjs(),
        gatePassNo: d.gatePassNo || undefined,
        sourceNo: d.sourceNo || undefined,
        heatNumber: d.heatNumber || undefined,
        productionOrderId: selectedPoId,
        reference: selectedPoRef,
        remarks: d.remarks || undefined,
      });
      if (d.division?.id) void loadSections(d.division.id);
      if (d.division?.id && d.section?.id) void loadDepartments(d.division.id, d.section.id);
      const editRows = (d.lines || []).map((l) => ({
        key: l.id || `${Date.now()}-${l.lineNumber}`,
        itemId: l.item?.id,
        uomId: l.uom?.id,
        gatePassQuantity: l.gatePassQuantity !== undefined && l.gatePassQuantity !== null ? Number(l.gatePassQuantity) : undefined,
        receivedQuantity: l.receivedQuantity !== undefined && l.receivedQuantity !== null ? Number(l.receivedQuantity) : undefined,
      }));
      rowsRef.current = editRows.length ? editRows : [emptyLine()];
      setRows(rowsRef.current);
      setExistingDocs(d.documents || []);
      setPriorPosted(
        (d.lines || [])
          .filter((l) => l.item?.id && Number(l.receivedQuantity || 0) > 0)
          .map((l) => ({ itemId: l.item!.id, receivedQuantity: Number(l.receivedQuantity || 0) })),
      );
      pendingFilesRef.current = [];
      setPendingFiles([]);
      setModalOpen(true);
      commitDraft(rec.id);
    } catch (err: unknown) {
      message.error(formatApiError(err, 'Failed to load the receipt for editing.'));
    }
  }, [form, commitDraft, message]);

  const closeModalWithoutSave = useCallback(() => {
    if (submitting) return;
    useRawReceiptDraftStore.getState().closeDraft();
    pendingFilesRef.current = [];
    setPendingFiles([]);
    setExistingDocs([]);
    setPriorPosted([]);
    setModalOpen(false);
    setEditingId(null);
  }, [submitting]);

  const minimizeModal = useCallback(() => {
    commitDraft(editingId);
    useRawReceiptDraftStore.getState().setMinimized(true);
    setModalOpen(false);
  }, [commitDraft, editingId]);

  const handleDivisionChange = useCallback(async (value: string | undefined) => {
    form.setFieldValue('divisionId', value);
    form.setFieldValue('sectionId', undefined);
    form.setFieldValue('departmentId', undefined);
    setDepartments([]);

    // Auto-select division-matched raw material warehouse:
    // When CCD is selected -> CCD Raw Material Warehouse (RM-001-CCD)
    // When SPD is selected -> SPI Raw Material Warehouse (RM-002-SPI)
    if (value && refData?.warehouses) {
      const divWhs = refData.warehouses.filter((w) => w.divisionId === value);
      const rmWhs = divWhs.filter(isRawMaterialWarehouse);
      const targetWh = rmWhs.length > 0 ? rmWhs[0] : (divWhs.length === 1 ? divWhs[0] : undefined);
      if (targetWh) {
        form.setFieldValue('warehouseId', targetWh.id);
      }
    }

    if (value) {
      const secList = await loadSections(value);
      if (secList.length === 1) {
        const singleSecId = secList[0].id;
        form.setFieldValue('sectionId', singleSecId);
        const deptList = await loadDepartments(value, singleSecId);
        if (deptList.length === 1) {
          form.setFieldValue('departmentId', deptList[0].id);
        }
      }
    } else {
      setSections([]);
    }
    commitDraft(editingId);
  }, [form, commitDraft, editingId, loadSections, loadDepartments, refData?.warehouses, isRawMaterialWarehouse]);

  const handleSectionChange = useCallback(async (value: string | undefined) => {
    form.setFieldValue('sectionId', value);
    form.setFieldValue('departmentId', undefined);
    if (value) {
      const curDiv = form.getFieldValue('divisionId');
      if (curDiv) {
        const deptList = await loadDepartments(curDiv, value);
        if (deptList.length === 1) {
          form.setFieldValue('departmentId', deptList[0].id);
        }
      }
    } else {
      setDepartments([]);
    }
    commitDraft(editingId);
  }, [form, commitDraft, editingId, loadDepartments]);

  const onItemSelect = useCallback((rowKey: string, itemId: string | undefined) => {
    const item = refData?.items.find((i) => i.id === itemId);
    const next = rowsRef.current.map((r) => (r.key === rowKey ? { ...r, itemId, uomId: item?.baseUomId || r.uomId } : r));
    rowsRef.current = next;
    setRows(next);
    commitDraft(editingId);
  }, [refData?.items, commitDraft, editingId]);

  const setRow = useCallback((rowKey: string, patch: Partial<LineRow>) => {
    const next = rowsRef.current.map((r) => (r.key === rowKey ? { ...r, ...patch } : r));
    rowsRef.current = next;
    setRows(next);
    commitDraft(editingId);
  }, [commitDraft, editingId]);

  const addLine = useCallback(() => {
    const next = [...rowsRef.current, emptyLine()];
    rowsRef.current = next;
    setRows(next);
    commitDraft(editingId);
  }, [commitDraft, editingId]);

  const removeLine = useCallback((key: string) => {
    const next = rowsRef.current.filter((o) => o.key !== key);
    rowsRef.current = next.length ? next : [emptyLine()];
    setRows(rowsRef.current);
    commitDraft(editingId);
  }, [commitDraft, editingId]);

  // Object-URL previews, revoked when a file is removed or on unmount.
  const photoPreview = useCallback((p: PendingUpload): string | undefined => {
    if (p.kind !== 'PHOTO') return undefined;
    if (previewRef.current[p.key]) return previewRef.current[p.key];
    try {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(p.file);
        previewRef.current[p.key] = url;
        return url;
      }
    } catch { /* ignore */ }
    return undefined;
  }, []);

  // Revoke object URLs for removed files, and on unmount.
  useEffect(() => {
    const keep = new Set(pendingFilesRef.current.map((f) => f.key));
    const map = previewRef.current;
    for (const k of Object.keys(map)) {
      if (!keep.has(k)) {
        try { URL.revokeObjectURL(map[k]); } catch { /* ignore */ }
        delete map[k];
      }
    }
  }, [pendingFiles]);

  useEffect(() => () => {
    Object.values(previewRef.current).forEach((u) => {
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
    });
    previewRef.current = {};
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
  // Photos & attachments — added to the pending list the moment the user
  // selects them, uploaded ONLY after the receipt header save succeeds (upload
  // after-save). Cancel/failure therefore never leaves orphan bytes on disk.
  // ─────────────────────────────────────────────────────────────────────────
  const addPendingFiles = useCallback(async (files: File[], kind: 'PHOTO' | 'ATTACHMENT') => {
    const rejected: string[] = [];
    const accepted: PendingUpload[] = [];
    for (const rawFile of files) {
      // Auto compress photos to ensure smartphone camera photos (often 10MB+) are converted to fast <1MB JPEGs
      const f = kind === 'PHOTO' ? await compressImageFile(rawFile) : rawFile;
      const name = f.name || 'file';
      const ext = name.split('.').pop()?.toLowerCase() || '';
      if (kind === 'PHOTO') {
        if (!PHOTO_MIME_ALLOW.includes(f.type) && !f.type.startsWith('image/')) {
          rejected.push(`${name} (photos must be an image)`);
          continue;
        }
        if (f.size > PHOTO_FILE_MAX) {
          rejected.push(`${name} (over 5 MB)`);
          continue;
        }
      } else {
        if (!ATTACH_EXT_ALLOW.includes(ext) || !ATTACH_MIME_PREFIX.some((p) => f.type.startsWith(p))) {
          rejected.push(`${name} (type not allowed)`);
          continue;
        }
        if (f.size > ATTACH_FILE_MAX) {
          rejected.push(`${name} (over 10 MB)`);
          continue;
        }
      }
      accepted.push({ key: uid(), kind, name, size: f.size, mime: f.type, file: f });
    }
    if (accepted.length) {
      const next = [...pendingFilesRef.current, ...accepted];
      pendingFilesRef.current = next;
      setPendingFiles(next);
      commitDraft(editingId);
    }
    if (rejected.length) {
      message.warning(`Skipped ${rejected.length} file(s): ${rejected.join('; ')}`);
    }
  }, [commitDraft, editingId, message]);

  const removePendingFile = useCallback((key: string) => {
    const next = pendingFilesRef.current.filter((f) => f.key !== key);
    pendingFilesRef.current = next;
    setPendingFiles(next);
    commitDraft(editingId);
  }, [commitDraft, editingId]);

  const handlePhotoSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) addPendingFiles(files, 'PHOTO');
  }, [addPendingFiles]);

  const handleAttachSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) addPendingFiles(files, 'ATTACHMENT');
  }, [addPendingFiles]);

  const handleRemoveExistingDoc = useCallback(async (doc: ReceiptDocument) => {
    if (!editingId) return;
    try {
      await apiService.delete<{ success: boolean }>(`/inventory/receipts/gate-pass/${editingId}/documents/${doc.id}`);
      setExistingDocs((prev) => prev.filter((d) => d.id !== doc.id));
      message.success('Document removed.');
    } catch (err: any) {
      message.error(formatApiError(err, 'Failed to remove the document.'));
    }
  }, [editingId, message]);

  // ─────────────────────────────────────────────────────────────────────────
  // WhatsApp sharing — the message is built client-side from the REAL receipt
  // data. When a WhatsApp provider setting is configured + enabled the backend
  // enqueues a delivery; otherwise the button falls back to wa.me with the
  // message pre-filled (explicitly "Open WhatsApp", never a fake "sent").
  // ─────────────────────────────────────────────────────────────────────────
  const settingsVersion = useWhatsAppSettingsVersion();
  const [waOpen, setWaOpen] = useState(false);
  const [waPhone, setWaPhone] = useState('');
  const [waMessage, setWaMessage] = useState('');
  const [waSending, setWaSending] = useState(false);
  const [waReceiptId, setWaReceiptId] = useState<string | null>(null);
  const [waShareInfo, setWaShareInfo] = useState<ShareReceiptInfo | null>(null);
  const [waOutcome, setWaOutcome] = useState<{ type: 'queued' | 'unconfigured' | 'copied' | 'error'; text: string } | null>(null);
  const [waCopied, setWaCopied] = useState(false);

  const waHref = useMemo(() => {
    const digits = normalizeWaPhone(waPhone);
    return digits ? waLink(digits, waMessage) : '';
  }, [waPhone, waMessage]);

  const buildShareInfoFromValues = useCallback((receiptCode: string, values: any): ShareReceiptInfo => ({
    receiptCode,
    gatePassNo: values.gatePassNo || undefined,
    // The PO picker stores the order id in `productionOrderId`; resolve its code
    // (purchase order or production order), else the saved reference.
    poCode: (() => {
      const po = (refData?.productionOrders || []).find((p: any) => p.id === values.productionOrderId);
      return po?.po_code || po?.order_number || values.reference || undefined;
    })(),
    sourceNo: values.sourceNo || undefined,
    heatNumber: values.heatNumber || undefined,
    receiptDate: values.receiptDate ? values.receiptDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
    divisionName: refData?.divisions.find((d) => d.id === values.divisionId)?.name,
    divisionCode: refData?.divisions.find((d) => d.id === values.divisionId)?.divisionCode,
    sectionName: refData?.sections.find((s) => s.id === values.sectionId)?.name,
    sectionCode: refData?.sections.find((s) => s.id === values.sectionId)?.sectionCode,
    departmentName: refData?.departments.find((d) => d.id === values.departmentId)?.name,
    departmentCode: refData?.departments.find((d) => d.id === values.departmentId)?.departmentCode,
    warehouseName: refData?.warehouses.find((w) => w.id === values.warehouseId)?.name,
    warehouseCode: refData?.warehouses.find((w) => w.id === values.warehouseId)?.warehouseCode,
    lines: rows.filter((r) => r.itemId).map((r) => {
      const item = refData?.items.find((i) => i.id === r.itemId);
      const uom = refData?.uoms.find((u) => u.id === r.uomId);
      return {
        itemCode: item?.itemCode,
        itemName: item?.name,
        uomCode: uom?.code || uom?.symbol,
        gatePassQuantity: Number(r.gatePassQuantity || 0),
        receivedQuantity: Number(r.receivedQuantity || 0),
        difference: Number(r.gatePassQuantity || 0) - Number(r.receivedQuantity || 0),
      };
    }),
    gatePassTotal: totals.gatePassTotal,
    receivedTotal: totals.receivedTotal,
    differenceTotal: totals.differenceTotal,
  }), [refData, rows, totals]);

  const buildShareInfoFromDetail = useCallback((d: ReceiptHeader): ShareReceiptInfo => ({
    receiptCode: d.receiptCode,
    gatePassNo: d.gatePassNo || undefined,
    poCode:
      (d as any).poCode ||
      (d as any).purchaseOrder?.poCode ||
      d.reference ||
      (refData?.productionOrders || []).find((p: any) => p.id === (d.purchaseOrderId || d.productionOrderId))?.po_code ||
      undefined,
    sourceNo: d.sourceNo || undefined,
    heatNumber: d.heatNumber || undefined,
    receiptDate: d.receiptDate,
    divisionName: d.division?.name,
    divisionCode: d.division?.divisionCode,
    sectionName: d.section?.name,
    sectionCode: d.section?.sectionCode,
    departmentName: d.department?.name,
    departmentCode: d.department?.departmentCode,
    warehouseName: d.warehouse?.name,
    warehouseCode: d.warehouse?.warehouseCode,
    lines: (d.lines || []).map((l) => ({
      itemCode: l.item?.itemCode,
      itemName: l.item?.name,
      uomCode: l.uom?.code || l.uom?.symbol,
      gatePassQuantity: Number(l.gatePassQuantity || 0),
      receivedQuantity: Number(l.receivedQuantity || 0),
      difference: Number(l.difference || 0),
    })),
    gatePassTotal: Number(d.gatePassTotal || 0),
    receivedTotal: Number(d.receivedTotal || 0),
    differenceTotal: Number(d.differenceTotal || 0),
  }), [refData]);

  const openWaShare = useCallback((info: ShareReceiptInfo, receiptId?: string | null) => {
    setWaShareInfo(info);
    setWaReceiptId(receiptId || editingId);
    setWaPhone('');
    setWaMessage(buildReceiptWhatsAppMessage(info));
    setWaOutcome(null);
    setWaOpen(true);
  }, [editingId]);

  useEffect(() => {
    if (waOpen && waShareInfo) {
      setWaMessage(buildReceiptWhatsAppMessage(waShareInfo));
    }
  }, [settingsVersion, waOpen, waShareInfo]);

  // Action-column WhatsApp: the list row carries no item lines, so the REAL
  // detail is fetched (same endpoint as View) before the share dialog opens —
  // the message always reflects the saved item breakdown, never a stub.
  const handleRowWaShare = useCallback(async (rec: ReceiptHeader) => {
    setSaveDialogLoadingTitle('Loading Receipt Data...');
    setSaveDialogLoadingHint('Fetching items & gate pass details for WhatsApp share...');
    setSaveDialogPhase('loading');
    setSaveDialogError(undefined);
    setSaveDialogResult(null);
    setSaveDialogVisible(true);
    try {
      const res = await apiService.get<{ data: ReceiptHeader }>(`/inventory/receipts/gate-pass/${rec.id}`);
      setSaveDialogVisible(false);
      openWaShare(buildShareInfoFromDetail(res.data), rec.id);
    } catch (err: any) {
      setSaveDialogPhase('error');
      setSaveDialogError(formatApiError(err, 'Failed to load the receipt for sharing.'));
      setSaveDialogRetry(() => () => handleRowWaShare(rec));
    }
  }, [openWaShare, buildShareInfoFromDetail]);

  const copyToClipboard = async (text: string): Promise<boolean> => {
    if (!text) return false;
    let copied = false;

    // 1. Modern clipboard API
    if (navigator?.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {}
    }

    // 2. Synchronous off-screen element fallback (works on LAN IP without HTTPS)
    if (!copied) {
      try {
        const el = document.createElement('textarea');
        el.value = text;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.left = '-9999px';
        el.style.top = '0';
        document.body.appendChild(el);
        el.select();
        el.setSelectionRange(0, text.length);
        copied = document.execCommand('copy');
        document.body.removeChild(el);
      } catch {}
    }

    return copied;
  };

  const handleWaCopy = useCallback(async () => {
    if (!waMessage) return;
    const ok = await copyToClipboard(waMessage);

    // Auto-select text inside the textarea for immediate user visual confirmation
    try {
      const target = document.querySelector('textarea[data-testid="wa-message"]') as HTMLTextAreaElement;
      if (target) {
        target.focus();
        target.select();
      }
    } catch {}

    setWaCopied(true);
    setWaOutcome({ type: 'copied', text: 'Message copied to clipboard! You can paste (Ctrl+V) directly into WhatsApp.' });

    // Show a professional centered dialog popup as requested
    Modal.success({
      title: 'WhatsApp Message Copied!',
      content: (
        <div style={{ marginTop: 8 }}>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--theme-text, #334155)' }}>
            The complete formatted receipt summary has been copied to your clipboard.
          </p>
          <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--theme-text-secondary, #64748b)' }}>
            You can now switch to WhatsApp and paste (<b>Ctrl + V</b>) directly into any chat or group.
          </p>
        </div>
      ),
      okText: 'Done',
      centered: true,
      zIndex: 2200,
    });

    setTimeout(() => {
      setWaCopied(false);
    }, 2500);
  }, [waMessage]);

  const handleWaSend = useCallback(async () => {
    const phone = normalizeWaPhone(waPhone);
    if (!phone) {
      setWaOutcome({ type: 'error', text: 'Enter a valid phone number including the country code, e.g. 923001234567.' });
      return;
    }
    if (!waMessage.trim()) {
      setWaOutcome({ type: 'error', text: 'Write a message to share.' });
      return;
    }
    if (!waReceiptId) {
      setWaOutcome({ type: 'error', text: 'The receipt must be saved before sharing.' });
      return;
    }
    setWaSending(true);
    try {
      const res = await apiService.post<{ success?: boolean; data?: { enqueued: boolean; deliveryId?: string; reason?: string } }>(
        `/inventory/receipts/gate-pass/${waReceiptId}/whatsapp-share`,
        { phone, message: waMessage.trim() },
      );
      const data = (res && res.data) as { enqueued?: boolean; deliveryId?: string; reason?: string } | undefined;
      if (data && data.enqueued) {
        setWaOutcome({ type: 'queued', text: `Message queued for WhatsApp delivery in the background (delivery ID ${data.deliveryId || '-'}).` });
      } else {
        const link = waLink(phone, waMessage.trim());
        if (link) {
          try { window.open(link, '_blank', 'noopener,noreferrer'); } catch { /* pop-up blocked */ }
        }
        setWaOutcome({ type: 'unconfigured', text: 'WhatsApp provider is not configured — opened WhatsApp with the message pre-filled so it can be sent manually.' });
      }
    } catch (err: any) {
      setWaOutcome({ type: 'error', text: formatApiError(err, 'Failed to share the receipt.') });
    } finally {
      setWaSending(false);
    }
  }, [waPhone, waMessage, waReceiptId]);

  // After the header save succeeds: upload each pending file to THAT receipt.
  // A partial failure is surfaced honestly with an upload-only retry — the
  // receipt itself is never duplicated and previously-saved files are skipped.
  const finishSaveFlow = useCallback(async (receiptId: string, resultCode: string, values: any, opts?: { alreadyProcessed?: boolean }): Promise<boolean> => {
    const alreadyProcessed = opts?.alreadyProcessed === true;
    const todo = pendingFilesRef.current;
    pendingFilesRef.current = [];
    setPendingFiles([]);
    const failed: string[] = [];
    const remaining: PendingUpload[] = [];
    for (const p of todo) {
      try {
        const fd = new FormData();
        fd.append('file', p.file, p.name);
        fd.append('kind', p.kind);
        await apiService.upload(`/inventory/receipts/gate-pass/${receiptId}/documents`, fd);
      } catch {
        failed.push(p.name);
        remaining.push(p);
      }
    }
    if (remaining.length) {
      pendingFilesRef.current = remaining;
      setPendingFiles(remaining);
      setSaveDialogError(
        `Receipt ${resultCode} was saved, but ${failed.length} of ${todo.length} file upload(s) failed (${failed.join(', ')}). ` +
        'Use Retry to upload only the remaining file(s) — the receipt was not duplicated.',
      );
      setSaveDialogRetry(() => () => { setSaveDialogPhase('loading'); setSaveDialogError(undefined); void finishSaveFlow(receiptId, resultCode, values, { alreadyProcessed }); });
      setSaveDialogSuccessTitle(editingId ? 'Receipt Updated, Some Files Pending' : 'Receipt Confirmed, Some Files Pending');
      setSaveDialogPhase('error');
      return false;
    }

    if (alreadyProcessed) {
      setSaveDialogResult({
        title: 'No Duplicate Posting Created',
        recordType: 'Original Receipt Code',
        recordCode: resultCode,
        recordName: values.gatePassNo ? `Gate Pass #${values.gatePassNo}` : undefined,
        message: `Gate Pass #${values.gatePassNo} was already processed in inventory. No duplicate posting was created — receipt ${resultCode} remains the original record.`,
      });
      setSaveDialogSuccessTitle(editingId ? 'Receipt Updated Successfully' : 'Gate Pass Already Processed');
    } else {
      const shareInfo = buildShareInfoFromValues(resultCode, values);
      const waText = buildReceiptWhatsAppMessage(shareInfo);
      setSaveDialogResult({
        title: editingId ? 'Receipt Updated' : 'Receipt Confirmed',
        recordType: 'Receipt Code',
        recordCode: resultCode,
        recordName: values.gatePassNo ? `Gate Pass #${values.gatePassNo}` : undefined,
        message: `${rows.filter((r) => r.itemId).length} raw material line(s) processed. Received Qty: ${formatNumber(totals.receivedTotal, 2)}`,
        extra: (
          <Space wrap>
            <Button
              type="primary"
              style={{ background: '#25D366', borderColor: '#25D366', fontWeight: 600 }}
              icon={<WhatsAppOutlined />}
              onClick={() => window.open(waDirectShareUrl(waText), '_blank', 'noopener,noreferrer')}
            >
              Direct WhatsApp
            </Button>
            <Button type="default" icon={<WhatsAppOutlined style={{ color: '#25D366' }} />} onClick={() => openWaShare(shareInfo, receiptId)}>
              WhatsApp Details
            </Button>
          </Space>
        ),
      });
      setSaveDialogSuccessTitle(editingId ? 'Receipt Updated Successfully' : 'Receipt Confirmed Successfully');
    }
    setSaveDialogPhase('success');

    useRawReceiptDraftStore.getState().closeDraft();
    setExistingDocs([]);
    setModalOpen(false);
    setEditingId(null);
    form.resetFields();
    const fresh = [emptyLine()];
    rowsRef.current = fresh;
    setRows(fresh);
    setPage(1);
    void loadList(1);
    return true;
  }, [editingId, form, rows, totals, loadList, openWaShare, buildShareInfoFromValues]);

  const onFinish = async (values: any) => {
    if (!values.gatePassNo || !String(values.gatePassNo).trim()) {
      message.error('Gate Pass No is required. Please enter Gate Pass No before saving.');
      return;
    }
    if (!values.heatNumber || !String(values.heatNumber).trim()) {
      message.error('Heat Number is required. Please enter Heat Number before saving.');
      return;
    }
    if (!rows.length) { message.error('Add at least one raw material line.'); return; }
    const invalid = rows.find((r) => !r.itemId || !r.uomId);
    if (invalid) { message.error('Every line needs an item and a UOM.'); return; }
    const hasReceived = rows.some((r) => Number(r.receivedQuantity || 0) > 0);
    if (!hasReceived) { message.error('At least one line must have a received quantity greater than zero.'); return; }
    const duplicates = rows.filter((r) => rows.filter((o) => o.itemId === r.itemId && o.itemId).length > 1);
    if (duplicates.length) { message.error('An item can only appear once per receipt.'); return; }
    for (const p of pendingFilesRef.current) {
      const ext = p.name.split('.').pop()?.toLowerCase() || '';
      if (p.kind === 'PHOTO' && (!PHOTO_MIME_ALLOW.includes(p.mime) || !PHOTO_EXT_RE.test(p.name) || p.size > PHOTO_FILE_MAX)) {
        message.error(`"${p.name}" is not a valid photo (JPEG/PNG/WebP up to 5 MB). Remove it before saving.`);
        return;
      }
      if (p.kind === 'ATTACHMENT' && (!ATTACH_EXT_ALLOW.includes(ext) || p.size > ATTACH_FILE_MAX)) {
        message.error(`"${p.name}" is not a valid attachment (max 10 MB). Remove it before saving.`);
        return;
      }
    }

    setSubmitting(true);
    setSaveDialogLoadingTitle(editingId ? 'Updating Raw Material Receipt...' : 'Posting Raw Material Receipt...');
    setSaveDialogLoadingHint(editingId ? 'Recalculating inventory ledger movements and uploading documents...' : 'Validating division scopes and posting real-time inventory ledger movements...');
    setSaveDialogVisible(true);
    setSaveDialogPhase('loading');
    setSaveDialogSuccessTitle(editingId ? 'Receipt Updated Successfully' : 'Receipt Confirmed Successfully');
    setSaveDialogError(undefined);

    const selectedPoOption = (refData?.productionOrders || []).find((p: any) => p.id === values.productionOrderId);
    const poCodeString = selectedPoOption?.po_code || selectedPoOption?.order_number || '';
    const isPurchaseOrder = !!(
      (poCodeString && (poCodeString.toUpperCase().startsWith('PO') || poCodeString.toUpperCase().includes('PO'))) ||
      selectedPoOption?.warehouse_id ||
      values.productionOrderId
    );

    const payload: any = {
      divisionId: values.divisionId,
      sectionId: values.sectionId,
      departmentId: values.departmentId,
      warehouseId: values.warehouseId,
      receiptDate: values.receiptDate ? values.receiptDate.format('YYYY-MM-DD') : undefined,
      gatePassNo: values.gatePassNo || undefined,
      sourceNo: values.sourceNo || undefined,
      heatNumber: values.heatNumber || undefined,
      remarks: values.remarks || undefined,
      items: rows.map((r) => ({
        itemId: r.itemId,
        uomId: r.uomId,
        gatePassQuantity: Number(r.gatePassQuantity || 0),
        receivedQuantity: Number(r.receivedQuantity || 0),
      })),
    };

    if (values.productionOrderId) {
      payload.reference = poCodeString || values.reference || undefined;
      if (isPurchaseOrder) {
        payload.purchaseOrderId = values.productionOrderId;
        payload.productionOrderId = null; // Explicit null prevents foreign key violation on production_orders
      } else {
        payload.productionOrderId = values.productionOrderId;
        payload.purchaseOrderId = null;
      }
    } else {
      payload.productionOrderId = null;
      payload.purchaseOrderId = null;
      payload.reference = null;
    }

    try {
      let resultReceiptCode = editingId ? (list.find((x) => x.id === editingId)?.receiptCode || editingId) : '';
      let resultId = editingId || '';
      let alreadyProcessed = false;
      if (editingId) {
        await apiService.patch<{ success: boolean }>(`/inventory/receipts/gate-pass/${editingId}`, payload);
      } else {
        const res = await apiService.post<{ success: boolean; data?: any; alreadyProcessed?: boolean }>('/inventory/receipts/gate-pass', payload);
        resultId = res.data?.id || resultId;
        resultReceiptCode = res.data?.receiptCode || 'Confirmed';
        alreadyProcessed = res.data?.alreadyProcessed === true || res.alreadyProcessed === true;
        if (alreadyProcessed) {
          message.info('Gate Pass already processed in inventory. No duplicate posting was created.');
        }
      }
      await finishSaveFlow(resultId, resultReceiptCode, values, { alreadyProcessed });
    } catch (err: any) {
      const errMsg = formatApiError(err, 'Failed to save the receipt.');
      setSaveDialogError(errMsg);
      setSaveDialogRetry(() => () => onFinish(values));
      setSaveDialogPhase('error');
    } finally {
      setSubmitting(false);
    }
  };

  const openDetail = async (rec: ReceiptHeader) => {
    setDetailOpen(true);
    setDetailLoading(true);
    try {
      const res = await apiService.get<{ data: ReceiptHeader }>(`/inventory/receipts/gate-pass/${rec.id}`);
      setDetail(res.data);
    } catch (err: any) {
      message.error(formatApiError(err, 'Failed to load the receipt detail.'));
    } finally {
      setDetailLoading(false);
    }
  };

  const openInventory = async (rec: ReceiptHeader) => {
    setInventoryOpen(true);
    setInventoryLoading(true);
    setInventoryError(null);
    setInventoryData(null);
    try {
      const res = await apiService.get<{ data: ReceiptInventoryData }>(`/inventory/receipts/gate-pass/${rec.id}/inventory`);
      setInventoryData(res.data);
    } catch (err: any) {
      // Cloud fallback: if remote backend doesn't have /inventory sub-route deployed yet,
      // dynamically fetch the receipt detail and current warehouse balances to display the exact status!
      try {
        const detailRes = await apiService.get<{ data: ReceiptHeader }>(`/inventory/receipts/gate-pass/${rec.id}`);
        const detailRec = detailRes.data || rec;
        const warehouseId = detailRec.warehouse?.id;
        const balancesMap: Record<string, any> = {};
        if (warehouseId) {
          const balRes = await apiService.get<any>('/inventory/balances', { warehouseId, limit: 200 });
          const list = Array.isArray(balRes?.data) ? balRes.data : Array.isArray(balRes?.balances) ? balRes.balances : [];
          list.forEach((b: any) => { if (b?.itemId) balancesMap[b.itemId] = b; });
        }
        const rawLines = detailRec.lines || (detailRec as any).items || [];
        const fallbackItems = rawLines.map((it: any) => {
          const itemId = it.item?.id || it.itemId || '';
          const b = balancesMap[itemId];
          const onHand = b ? Number(b.onHand) : 0;
          const received = Number(it.receivedQuantity || 0);
          const previousOnHand = detailRec.status === 'CONFIRMED' ? Math.max(0, onHand - received) : onHand;
          return {
            id: it.id || itemId,
            itemId,
            itemCode: it.item?.itemCode || it.itemCode || '',
            itemName: it.item?.name || it.itemName || '',
            uomCode: it.uom?.code || it.uomCode || 'KG',
            receivedQuantity: received,
            gatePassQuantity: Number(it.gatePassQuantity || 0),
            balance: {
              exists: !!b,
              previousOnHand,
              onHand,
              reserved: b ? Number(b.reserved) : 0,
              available: b ? Number(b.available) : 0,
              lastUpdatedAt: b?.updatedAt || null,
            },
          };
        });
        setInventoryData({
          receiptCode: detailRec.receiptCode,
          receiptDate: detailRec.receiptDate,
          status: detailRec.status,
          warehouse: detailRec.warehouse ? { id: detailRec.warehouse.id, name: detailRec.warehouse.name, warehouseCode: detailRec.warehouse.warehouseCode } : undefined,
          items: fallbackItems,
        });
        setInventoryError(null);
      } catch {
        setInventoryError(formatApiError(err, 'Failed to load inventory status.'));
      }
    } finally {
      setInventoryLoading(false);
    }
  };

  const handleDelete = async (rec: ReceiptHeader) => {
    try {
      await apiService.delete<{ success: boolean }>(`/inventory/receipts/gate-pass/${rec.id}`);
      message.success('Receipt deleted and inventory balance reversed.');
      void loadList(page);
    } catch (err: any) {
      message.error(formatApiError(err, 'Failed to delete the receipt.'));
    }
  };

  const applyFilter = (patch: Partial<typeof filters>) => {
    const next = { ...filters, ...patch };
    Object.keys(next).forEach((k) => {
      const v = (next as any)[k];
      if (v === undefined || v === null || v === '') {
        delete (next as any)[k];
      }
    });
    setFilters(next);
    setPeriodPreset(detectPeriodPreset(next.dateFrom, next.dateTo));
    setPage(1);
    void loadList(1, next);
  };

  const handlePeriodChange = (preset: RmrPeriodPreset) => {
    setPeriodPreset(preset);
    if (preset === 'custom') {
      return;
    }
    const { dateFrom, dateTo } = resolvePeriodPresetDates(preset);
    const next: typeof filters = { ...filters };
    if (dateFrom) next.dateFrom = dateFrom;
    else delete next.dateFrom;
    if (dateTo) next.dateTo = dateTo;
    else delete next.dateTo;
    setFilters(next);
    setPage(1);
    void loadList(1, next);
  };

  // ─────────────────────────────────────────────────────────────────────────
  // View Mode: 'gatePass' (Receipt Audit) vs 'itemWise' (Material Totals)
  // ─────────────────────────────────────────────────────────────────────────
  const [viewMode, setViewMode] = useState<'unified' | 'gatePass' | 'itemWise'>('unified');

  // ─────────────────────────────────────────────────────────────────────────
  // Executive KPI Aggregation across current filtered receiving records
  // ─────────────────────────────────────────────────────────────────────────
  const summaryKpi = useMemo(() => {
    if (auditSummary?.kpiSummary) {
      const k = auditSummary.kpiSummary;
      const totalOpeningKg = Number(k.totalOpeningKg || 0);
      const totalReceivedKg = Number(k.totalReceivedKg || 0);
      const totalGatePassKg = Number(k.totalGatePassKg || 0);
      const totalDifferenceKg = Number(k.totalDifferenceKg ?? (totalReceivedKg - totalGatePassKg));
      const totalReturnedKg = Number(k.totalReturnedKg || 0);
      const netAvailableKg = Math.max(0, totalOpeningKg + totalReceivedKg - totalReturnedKg);
      return {
        totalOpeningKg,
        totalReceivedKg,
        totalGatePassKg,
        totalDifferenceKg,
        totalReturnedKg,
        returnsCount: Number(k.returnsCount || 0),
        netAvailableKg,
        totalUsedInProdKg: Number(k.totalUsedInProdKg || 0),
        totalClosingBalanceKg: Number(k.totalClosingBalanceKg || 0),
        totalLines: Number(k.linesCount || 0),
        receiptsCount: Number(k.receiptsCount || 0),
        uniquePoCount: Number(k.uniquePoCount || 0),
      };
    }

    let totalReceivedKg = 0;
    let totalGatePassKg = 0;
    let totalLines = 0;
    const uniquePos = new Set<string>();

    for (const item of list) {
      totalReceivedKg += Number(item.receivedTotal || 0);
      totalGatePassKg += Number(item.gatePassTotal || 0);
      totalLines += Number(item.lineCount || 1);
      if (item.poCode) uniquePos.add(item.poCode.trim());
      else if (item.reference) uniquePos.add(item.reference.trim());
    }

    // True variance: Received - Gate Pass (Negative = Shortage, Positive = Excess)
    const totalDifferenceKg = totalReceivedKg - totalGatePassKg;
    const totalReturnedKg = Number(returnsSummary.totalReturnedKg || 0);
    const netAvailableKg = Math.max(0, totalReceivedKg - totalReturnedKg);

    return {
      totalOpeningKg: 0,
      totalReceivedKg,
      totalGatePassKg,
      totalDifferenceKg,
      totalReturnedKg,
      returnsCount: returnsSummary.returnsCount,
      netAvailableKg,
      totalUsedInProdKg: 0,
      totalClosingBalanceKg: netAvailableKg,
      totalLines,
      receiptsCount: list.length,
      uniquePoCount: uniquePos.size,
    };
  }, [auditSummary, list, returnsSummary]);

  // ─────────────────────────────────────────────────────────────────────────
  // Item-Wise Aggregation (Server reconciled Opening + GP Received + Balance)
  // ─────────────────────────────────────────────────────────────────────────
  const itemWiseList: ItemWiseReceivingExportItem[] = useMemo(() => {
    if (auditSummary?.items) {
      return auditSummary.items.map((it) => ({
        itemId: it.itemId,
        itemCode: it.itemCode || 'RAW-MAT',
        itemName: it.itemName || 'Raw Material',
        uomCode: it.uomCode || 'KG',
        openingStock: Number(it.openingStock || 0),
        gatePassTotal: Number(it.gatePassTotal || 0),
        receivedTotal: Number(it.receivedTotal || 0),
        returnedTotal: Number(it.returnedTotal || 0),
        netBalanceTotal: Number(it.netBalanceTotal ?? (Number(it.openingStock || 0) + Number(it.receivedTotal || 0) - Number(it.returnedTotal || 0))),
        usedInProduction: Number(it.usedInProduction || 0),
        stockAdjustmentTotal: Number(it.stockAdjustmentTotal || 0),
        currentStoreBalance: Number(it.currentStoreBalance ?? 0),
        differenceTotal: Number(it.differenceTotal ?? (Number(it.receivedTotal || 0) - Number(it.gatePassTotal || 0))),
        receiptCount: Number(it.receiptCount || 0),
        gatePassNumbers: Array.isArray(it.gatePassNumbers) ? it.gatePassNumbers : [],
        poNumbers: Array.isArray(it.poNumbers) ? it.poNumbers : [],
      }));
    }

    const map = new Map<string, {
      itemId: string;
      itemCode: string;
      itemName: string;
      uomCode: string;
      gatePassTotal: number;
      receivedTotal: number;
      differenceTotal: number;
      receiptCount: number;
      gatePassSet: Set<string>;
      poSet: Set<string>;
    }>();

    for (const receipt of list) {
      const gpNo = (receipt.gatePassNo || receipt.receiptCode || '').trim();
      const po = (receipt.poCode || receipt.reference || '').trim();
      const lines = receipt.lines || [];

      for (const line of lines) {
        const itId = line.item?.id || (line as any).itemId || 'unknown';
        const itCode = line.item?.itemCode || 'RAW-MAT';
        const itName = line.item?.name || 'Raw Material';
        const uom = line.uom?.code || line.uom?.name || 'KG';
        const gpQty = Number(line.gatePassQuantity || 0);
        const recvQty = Number(line.receivedQuantity || 0);
        const diff = recvQty - gpQty;

        let entry = map.get(itId);
        if (!entry) {
          entry = {
            itemId: itId,
            itemCode: itCode,
            itemName: itName,
            uomCode: uom,
            gatePassTotal: 0,
            receivedTotal: 0,
            differenceTotal: 0,
            receiptCount: 0,
            gatePassSet: new Set<string>(),
            poSet: new Set<string>(),
          };
          map.set(itId, entry);
        }

        entry.gatePassTotal += gpQty;
        entry.receivedTotal += recvQty;
        entry.differenceTotal += diff;
        entry.receiptCount += 1;
        if (gpNo) entry.gatePassSet.add(gpNo);
        if (po) entry.poSet.add(po);
      }
    }

    const returnedByItemMap = new Map<string, number>();
    for (const ret of (returnsSummary.returnsList || [])) {
      for (const line of (ret.lines || [])) {
        const lineItId = line.item?.id || line.itemId || '';
        const lineItCode = (line.item?.itemCode || '').trim().toUpperCase();
        const lineQty = Number(line.quantity || 0);
        if (lineItId) {
          returnedByItemMap.set(lineItId, (returnedByItemMap.get(lineItId) || 0) + lineQty);
        }
        if (lineItCode) {
          returnedByItemMap.set(lineItCode, (returnedByItemMap.get(lineItCode) || 0) + lineQty);
        }
      }
    }

    const mappedTotalReturns = Array.from(returnedByItemMap.values()).reduce((a, b) => a + b, 0);
    const unallocatedReturns = Math.max(0, (returnsSummary.totalReturnedKg || 0) - mappedTotalReturns);

    return Array.from(map.values())
      .map((v, idx) => {
        let retQty = returnedByItemMap.get(v.itemId) || (v.itemCode ? returnedByItemMap.get(v.itemCode.trim().toUpperCase()) : 0) || 0;
        if (unallocatedReturns > 0 && map.size === 1) {
          retQty += unallocatedReturns;
        } else if (unallocatedReturns > 0 && idx === 0 && mappedTotalReturns === 0) {
          retQty += unallocatedReturns;
        }
        const netBal = Math.max(0, v.receivedTotal - retQty);

        return {
          itemId: v.itemId,
          itemCode: v.itemCode,
          itemName: v.itemName,
          uomCode: v.uomCode,
          openingStock: 0,
          gatePassTotal: v.gatePassTotal,
          receivedTotal: v.receivedTotal,
          differenceTotal: v.receivedTotal - v.gatePassTotal,
          returnedTotal: retQty,
          netBalanceTotal: netBal,
          usedInProduction: 0,
          stockAdjustmentTotal: 0,
          currentStoreBalance: netBal,
          receiptCount: v.receiptCount,
          gatePassNumbers: Array.from(v.gatePassSet),
          poNumbers: Array.from(v.poSet),
        };
      })
      .sort((a, b) => b.receivedTotal - a.receivedTotal);
  }, [auditSummary, list, returnsSummary]);

  const hasStockAdjustments = useMemo(
    () => itemWiseList.some((r) => Math.abs(Number(r.stockAdjustmentTotal || 0)) > 0.005),
    [itemWiseList],
  );

  const itemWiseTotals = useMemo(() => {
    return itemWiseList.reduce(
      (acc, r) => ({
        openingStock: acc.openingStock + Number(r.openingStock || 0),
        gatePassTotal: acc.gatePassTotal + Number(r.gatePassTotal || 0),
        receivedTotal: acc.receivedTotal + Number(r.receivedTotal || 0),
        returnedTotal: acc.returnedTotal + Number(r.returnedTotal || 0),
        netBalanceTotal: acc.netBalanceTotal + Number(r.netBalanceTotal || 0),
        usedInProduction: acc.usedInProduction + Number(r.usedInProduction || 0),
        stockAdjustmentTotal: acc.stockAdjustmentTotal + Number(r.stockAdjustmentTotal || 0),
        currentStoreBalance: acc.currentStoreBalance + Number(r.currentStoreBalance || 0),
        differenceTotal: acc.differenceTotal + Number(r.differenceTotal || 0),
        receiptCount: acc.receiptCount + Number(r.receiptCount || 0),
      }),
      {
        openingStock: 0,
        gatePassTotal: 0,
        receivedTotal: 0,
        returnedTotal: 0,
        netBalanceTotal: 0,
        usedInProduction: 0,
        stockAdjustmentTotal: 0,
        currentStoreBalance: 0,
        differenceTotal: 0,
        receiptCount: 0,
      },
    );
  }, [itemWiseList]);

  const selectedDivisionName = useMemo(() => {
    if (!filters.divisionId) return 'All Divisions';
    const found = refData?.divisions?.find((d) => d.id === filters.divisionId);
    return found ? (found.divisionCode ? `${found.divisionCode} - ${found.name}` : found.name) : 'Selected Division';
  }, [filters.divisionId, refData?.divisions]);

  const exportMeta: ReceivingExportMeta = useMemo(() => ({
    divisionName: selectedDivisionName,
    warehouseName: filters.warehouseId ? refData?.warehouses?.find((w) => w.id === filters.warehouseId)?.name : undefined,
    dateRangeStr: filters.dateFrom && filters.dateTo ? `${filters.dateFrom} to ${filters.dateTo}` : undefined,
    totalOpeningKg: summaryKpi.totalOpeningKg,
    totalReceivedKg: summaryKpi.totalReceivedKg,
    totalReturnedKg: summaryKpi.totalReturnedKg,
    netAvailableKg: summaryKpi.netAvailableKg,
    returnsCount: summaryKpi.returnsCount,
    totalGatePassKg: summaryKpi.totalGatePassKg,
    totalDifferenceKg: summaryKpi.totalDifferenceKg,
    receiptsCount: summaryKpi.receiptsCount || total || list.length,
    uniquePoCount: summaryKpi.uniquePoCount,
    linesCount: summaryKpi.totalLines,
    distinctItemsCount: itemWiseList.length,
    itemWiseList,
  }), [selectedDivisionName, filters.warehouseId, refData?.warehouses, filters.dateFrom, filters.dateTo, summaryKpi, total, list.length, itemWiseList]);

  const exportRows: ReceivingExportItem[] = useMemo(() => {
    return list.map((r) => ({
      id: r.id,
      receiptCode: r.receiptCode,
      gatePassNo: r.gatePassNo,
      sourceNo: r.sourceNo,
      heatNumber: r.heatNumber,
      receiptDate: r.receiptDate,
      status: r.status,
      divisionName: r.division?.name || selectedDivisionName,
      sectionName: r.section?.name,
      departmentName: r.department?.name,
      warehouseName: r.warehouse?.name,
      poCode: r.poCode,
      lineCount: r.lineCount,
      gatePassTotal: Number(r.gatePassTotal || 0),
      receivedTotal: Number(r.receivedTotal || 0),
      differenceTotal: Number(r.receivedTotal || 0) - Number(r.gatePassTotal || 0),
    }));
  }, [list, selectedDivisionName]);

  const handleExportPdfGatePass = useCallback(() => {
    if (list.length === 0) {
      message.warning('No receiving records available to export.');
      return;
    }
    exportReceivingPdf(exportRows, exportMeta, 'pdf');
    message.success('Gate Pass PDF report generated.');
  }, [list.length, exportRows, exportMeta]);

  const handleExportPdfItemWise = useCallback(() => {
    if (itemWiseList.length === 0) {
      message.warning('No item-wise records available to export.');
      return;
    }
    exportItemWiseReceivingPdf(itemWiseList, exportMeta, 'pdf');
    message.success('Item-Wise PDF report generated.');
  }, [itemWiseList, exportMeta]);

  const handleExportCsvGatePass = useCallback(() => {
    if (list.length === 0) {
      message.warning('No receiving records available to export.');
      return;
    }
    exportReceivingCsv(exportRows, exportMeta);
    message.success('Gate Pass CSV exported.');
  }, [list.length, exportRows, exportMeta]);

  const handleExportCsvItemWise = useCallback(() => {
    if (itemWiseList.length === 0) {
      message.warning('No item-wise records available to export.');
      return;
    }
    exportItemWiseReceivingCsv(itemWiseList, exportMeta);
    message.success('Item-Wise CSV exported.');
  }, [itemWiseList, exportMeta]);

  const handleSmartPrint = useCallback(() => {
    if (viewMode === 'itemWise') {
      if (itemWiseList.length === 0) {
        message.warning('No items available to print.');
        return;
      }
      exportItemWiseReceivingPdf(itemWiseList, exportMeta, 'print');
    } else {
      if (list.length === 0) {
        message.warning('No receipts available to print.');
        return;
      }
      exportReceivingPdf(exportRows, exportMeta, 'print');
    }
  }, [viewMode, itemWiseList, list.length, exportRows, exportMeta]);

  // WhatsApp Share Dialog State (Supports Gate Pass, Item-Wise, and Item & Balance)
  const [whatsAppModalOpen, setWhatsAppModalOpen] = useState(false);
  const [whatsAppTab, setWhatsAppTab] = useState<'gatePass' | 'itemWise' | 'itemBalance'>('gatePass');
  const [whatsAppPhone, setWhatsAppPhone] = useState('');
  const [summaryWaCopied, setSummaryWaCopied] = useState(false);

  const whatsAppSummaryText = useMemo(() => {
    if (whatsAppTab === 'itemBalance') {
      return generateItemBalanceOnlyWhatsAppMessage(exportMeta, itemWiseList);
    }
    if (whatsAppTab === 'itemWise') {
      return generateItemWiseReceivingWhatsAppMessage(exportMeta, itemWiseList);
    }
    return generateReceivingWhatsAppMessage(exportMeta, exportRows);
  }, [whatsAppTab, exportMeta, itemWiseList, exportRows, whatsAppModalOpen, settingsVersion]);

  const handleCopyWhatsAppMessage = useCallback(() => {
    if (!whatsAppSummaryText) return;
    copyToClipboard(whatsAppSummaryText);
    setSummaryWaCopied(true);
    setTimeout(() => setSummaryWaCopied(false), 2500);
  }, [whatsAppSummaryText]);

  const handleSendWhatsApp = useCallback(() => {
    const normalized = normalizeWaPhone(whatsAppPhone);
    const textEncoded = encodeURIComponent(whatsAppSummaryText.trim());
    const url = normalized
      ? waLink(normalized, whatsAppSummaryText)
      : `https://api.whatsapp.com/send?text=${textEncoded}`;
    window.open(url, '_blank');
  }, [whatsAppPhone, whatsAppSummaryText]);

  // PO Fulfillment & History Modal State
  const [poModalVisible, setPoModalVisible] = useState(false);
  const [poModalPoId, setPoModalPoId] = useState<string | null>(null);
  const [poModalData, setPoModalData] = useState<PoFulfillmentData | null>(null);
  const [poModalLoading, setPoModalLoading] = useState(false);

  const openPoModal = useCallback(async (poId?: string) => {
    setPoModalVisible(true);
    const targetId = poId || (refData?.productionOrders?.[0]?.id ?? null);
    setPoModalPoId(targetId);
    if (!targetId) {
      setPoModalData(null);
      return;
    }
    setPoModalLoading(true);
    try {
      const res = await apiService.get<any>(`/inventory/receipts/po-fulfillment/${targetId}`);
      setPoModalData(res?.data || res);
    } catch {
      message.error('Failed to load PO fulfillment details');
      setPoModalData(null);
    } finally {
      setPoModalLoading(false);
    }
  }, [refData?.productionOrders]);

  const handleSelectPoInModal = useCallback(async (poId: string) => {
    setPoModalPoId(poId);
    setPoModalLoading(true);
    try {
      const res = await apiService.get<any>(`/inventory/receipts/po-fulfillment/${poId}`);
      setPoModalData(res?.data || res);
    } catch {
      message.error('Failed to load PO fulfillment details');
      setPoModalData(null);
    } finally {
      setPoModalLoading(false);
    }
  }, []);

  const columns: ColumnsType<ReceiptHeader> = [
    {
      title: 'Gate Pass No',
      dataIndex: 'gatePassNo',
      key: 'gatePassNo',
      width: 130,
      render: (v?: string) => {
        if (!v || v === '-') return <span style={{ color: token.colorTextTertiary }}>—</span>;
        const val = String(v).trim();
        const formatted = val.toUpperCase().startsWith('GP-') || val.toUpperCase().startsWith('GPN-')
          ? val
          : `GP-${val}`;
        return (
          <span
            style={{
              fontFamily: 'monospace, var(--theme-font-mono, sans-serif)',
              fontWeight: 700,
              fontSize: 12,
              color: isDark ? '#38bdf8' : '#0369a1',
              background: isDark ? 'rgba(56, 189, 248, 0.12)' : '#e0f2fe',
              padding: '2px 8px',
              borderRadius: 4,
              border: isDark ? '1px solid rgba(56, 189, 248, 0.28)' : '1px solid #bae6fd',
              whiteSpace: 'nowrap',
            }}
          >
            {formatted}
          </span>
        );
      },
    },
    {
      title: 'PO Number',
      key: 'poNumber',
      width: 145,
      render: (_, r) => {
        const po = (r as any).poCode || r.reference || (r.purchaseOrderId ? 'PO Linked' : null);
        if (!po || po === '-') return <span style={{ color: token.colorTextTertiary }}>—</span>;
        const targetPoId = r.purchaseOrderId || r.productionOrderId;
        return (
          <Tooltip title="Click to view PO Order vs Received Fulfillment History">
            <span
              onClick={(e) => {
                e.stopPropagation();
                if (targetPoId) {
                  openPoModal(targetPoId);
                } else {
                  openPoModal();
                }
              }}
              style={{
                fontFamily: 'monospace, var(--theme-font-mono, sans-serif)',
                fontWeight: 700,
                fontSize: 12,
                color: isDark ? '#38bdf8' : '#0369a1',
                background: isDark ? 'rgba(56, 189, 248, 0.14)' : '#e0f2fe',
                padding: '2px 8px',
                borderRadius: 4,
                border: isDark ? '1px solid rgba(56, 189, 248, 0.35)' : '1px solid #bae6fd',
                whiteSpace: 'nowrap',
                display: 'inline-block',
                cursor: 'pointer',
              }}
            >
              {po} &rarr;
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: 'Heat Number',
      dataIndex: 'heatNumber',
      key: 'heatNumber',
      width: 130,
      render: (v?: string) => {
        if (!v || v === '-') return <span style={{ color: token.colorTextTertiary }}>—</span>;
        return (
          <span
            style={{
              fontFamily: 'monospace, var(--theme-font-mono, sans-serif)',
              fontWeight: 700,
              fontSize: 12,
              color: isDark ? '#fbbf24' : '#b45309',
              background: isDark ? 'rgba(245, 158, 11, 0.14)' : '#fef3c7',
              padding: '2px 8px',
              borderRadius: 4,
              border: isDark ? '1px solid rgba(245, 158, 11, 0.35)' : '1px solid #fde68a',
              whiteSpace: 'nowrap',
              display: 'inline-block',
            }}
          >
            {v}
          </span>
        );
      },
    },
    {
      title: 'Date',
      dataIndex: 'receiptDate',
      key: 'receiptDate',
      width: 125,
      render: (v: string) => (
        <span style={{ whiteSpace: 'nowrap', fontWeight: 700, fontSize: 12.5, color: token.colorText }}>
          {v ? dayjs(v).format('DD-MMM-YYYY') : '—'}
        </span>
      ),
    },
    {
      title: 'Receipt Code',
      dataIndex: 'receiptCode',
      key: 'receiptCode',
      width: 130,
      render: (v: string) => (
        <Text strong style={{ color: token.colorText, fontFamily: 'monospace', fontSize: 12.5 }}>
          {v}
        </Text>
      ),
    },
    {
      title: 'Division / Dept',
      key: 'orgHierarchy',
      width: 240,
      render: (_, r) => {
        const divLabel = r.division ? `${r.division.divisionCode ? `${r.division.divisionCode} ` : ''}${r.division.name}`.trim() : '—';
        const secondaryParts = [r.section?.name, r.department?.name].filter(Boolean);
        const fullHierarchy = [divLabel, ...secondaryParts].join(' · ');
        return (
          <Tooltip title={fullHierarchy}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', maxWidth: 225, overflow: 'hidden' }}>
              <span style={{ color: isDark ? '#38bdf8' : '#0369a1', fontWeight: 700, fontSize: 12 }}>
                {divLabel}
              </span>
              {r.department?.name && (
                <span style={{ color: token.colorTextSecondary, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  · {r.department.name}
                </span>
              )}
            </div>
          </Tooltip>
        );
      },
    },
    {
      title: 'Warehouse',
      key: 'warehouse',
      width: 195,
      render: (_, r) => {
        const name = r.warehouse?.name;
        if (!name) return <span style={{ color: token.colorTextTertiary }}>—</span>;
        const colorStyle = getWarehouseBadgeStyle(name, r.warehouse?.id, isDark);
        return (
          <span
            style={{
              display: 'inline-block',
              maxWidth: 185,
              padding: '3px 9px',
              borderRadius: 5,
              fontSize: 12,
              fontWeight: 700,
              color: colorStyle.text,
              background: colorStyle.bg,
              border: `1px solid ${colorStyle.border}`,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              letterSpacing: '0.2px',
              boxShadow: isDark ? '0 1px 3px rgba(0,0,0,0.3)' : '0 1px 2px rgba(0,0,0,0.06)',
            }}
            title={name}
          >
            {name}
          </span>
        );
      },
    },
    {
      title: 'Lines',
      dataIndex: 'lineCount',
      key: 'lineCount',
      width: 70,
      align: 'center' as const,
      render: (v?: number) => (
        <span
          style={{
            fontWeight: 700,
            fontSize: 12,
            color: isDark ? '#38bdf8' : '#0369a1',
            background: isDark ? 'rgba(56, 189, 248, 0.1)' : '#e0f2fe',
            padding: '1px 8px',
            borderRadius: 10,
            border: isDark ? '1px solid rgba(56, 189, 248, 0.25)' : '1px solid #bae6fd',
          }}
        >
          {v ?? 0}
        </span>
      ),
    },
    {
      title: 'Gate Pass Qty',
      dataIndex: 'gatePassTotal',
      key: 'gatePassTotal',
      width: 120,
      align: 'right' as const,
      render: (v?: number) => (
        <span style={{ fontWeight: 600, color: token.colorText }}>
          {formatNumber(v, 2)}
        </span>
      ),
    },
    {
      title: 'Received Qty',
      dataIndex: 'receivedTotal',
      key: 'receivedTotal',
      width: 120,
      align: 'right' as const,
      render: (v?: number) => (
        <span style={{ fontWeight: 700, color: isDark ? '#34d399' : '#059669' }}>
          {formatNumber(v, 2)}
        </span>
      ),
    },
    {
      title: 'Difference',
      key: 'differenceTotal',
      width: 110,
      align: 'right' as const,
      render: (_, r) => {
        const gp = Number(r.gatePassTotal || 0);
        const rc = Number(r.receivedTotal || 0);
        const diff = rc - gp; // True variance: Received - Gate Pass
        if (diff === 0) {
          return <span style={{ fontWeight: 600, color: token.colorTextSecondary }}>0.00</span>;
        }
        if (diff < 0) {
          return (
            <span style={{ fontWeight: 700, color: '#dc2626' }}>
              {formatNumber(diff, 2)}
            </span>
          );
        }
        return (
          <span style={{ fontWeight: 700, color: '#16a34a' }}>
            +{formatNumber(diff, 2)}
          </span>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (v: string) => {
        const isReceived = v === 'CONFIRMED' || v === 'RECEIVED';
        const label = isReceived ? 'RECEIVED' : v;
        const color = isReceived ? 'green' : v === 'DRAFT' ? 'gold' : 'red';
        return (
          <Tag
            color={color}
            style={{
              fontWeight: 700,
              fontSize: 11,
              padding: '2px 8px',
              borderRadius: 4,
              border: isReceived ? '1px solid rgba(34, 197, 94, 0.4)' : undefined,
              whiteSpace: 'nowrap',
            }}
          >
            {label}
          </Tag>
        );
      },
    },
    {
      title: 'Created By',
      key: 'createdByNameDate',
      width: 170,
      render: (_, r) => {
        const actor = r.createdByName || (r.createdBy ? 'Admin' : '-');
        const shortDt = r.createdAt ? dayjs(r.createdAt).format('DD-MMM') : '';
        const fullDt = r.createdAt ? dayjs(r.createdAt).format('DD-MMM-YYYY HH:mm') : '-';
        return (
          <Tooltip title={`${actor} (${fullDt})`}>
            <span style={{ whiteSpace: 'nowrap', fontSize: 12, color: token.colorText }}>
              <span style={{ fontWeight: 600 }}>{actor}</span>
              {shortDt && <span style={{ color: token.colorTextSecondary }}> · {shortDt}</span>}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: 'Updated By',
      key: 'updatedByNameDate',
      width: 170,
      render: (_, r) => {
        const actor = r.updatedByName || (r.updatedBy ? 'Admin' : '-');
        const shortDt = r.updatedAt ? dayjs(r.updatedAt).format('DD-MMM') : '';
        const fullDt = r.updatedAt ? dayjs(r.updatedAt).format('DD-MMM-YYYY HH:mm') : '-';
        return (
          <Tooltip title={`${actor} (${fullDt})`}>
            <span style={{ whiteSpace: 'nowrap', fontSize: 12, color: token.colorText }}>
              <span style={{ fontWeight: 600 }}>{actor}</span>
              {shortDt && <span style={{ color: token.colorTextSecondary }}> · {shortDt}</span>}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: 'Actions', key: 'actions', width: 160,
      render: (_, r) => (
        <Space size={6} className="erp-table-actions">
          <Tooltip title="View">
            <Button type="text" size="small" className="erp-action-btn act-view" icon={<EyeOutlined />} onClick={() => openDetail(r)} />
          </Tooltip>
          {canUpdate && (
            <Tooltip title="Edit">
              <Button type="text" size="small" className="erp-action-btn act-edit" icon={<EditOutlined />} onClick={() => openEdit(r)} />
            </Tooltip>
          )}
          <Tooltip title="Share on WhatsApp">
            <Button type="text" size="small" className="erp-action-btn act-whatsapp" icon={<WhatsAppOutlined />} data-testid="rm-action-wa" onClick={() => handleRowWaShare(r)} />
          </Tooltip>
          {canDelete && (
            <Popconfirm
              title="Delete this receipt?"
              description="Posted stock for this receipt will be reversed. This cannot be undone."
              onConfirm={() => handleDelete(r)}
              okText="Delete"
              okButtonProps={{ danger: true }}
              cancelText="Cancel"
            >
              <Tooltip title="Delete">
                <Button type="text" size="small" danger className="erp-action-btn act-delete" icon={<DeleteOutlined />} />
              </Tooltip>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  // Dynamic column visibility filtering + responsive scroll.x
  const displayedColumns = useMemo(
    () => columns.filter((col) => (col.key ? visibleColumns.includes(String(col.key)) : true)),
    [columns, visibleColumns],
  );

  const scrollX = useMemo(() => {
    return displayedColumns.reduce((sum, col) => sum + (Number(col.width) || 120), 60);
  }, [displayedColumns]);

  const columnSelectorButton = useMemo(() => (
    <Popover
      trigger="click"
      placement="bottomLeft"
      content={
        <div style={{ width: 270, padding: '4px 2px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 8,
              paddingBottom: 8,
              borderBottom: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Space size={6}>
              <AppstoreOutlined style={{ color: isDark ? '#38bdf8' : token.colorPrimary }} />
              <Text strong style={{ fontSize: 13, color: token.colorText }}>Visible Columns</Text>
            </Space>
            <Tag color={visibleColumns.length === ALL_RECEIPT_COLUMNS.length ? 'default' : 'cyan'} style={{ margin: 0, fontSize: 11, fontWeight: 700 }}>
              {visibleColumns.length} / {ALL_RECEIPT_COLUMNS.length}
            </Tag>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <Button size="small" type="link" style={{ padding: 0, fontSize: 12, height: 'auto', fontWeight: 600 }} onClick={handleSelectAllColumns}>
              Select All
            </Button>
            <Button size="small" type="link" style={{ padding: 0, fontSize: 12, height: 'auto', color: token.colorTextSecondary }} onClick={handleResetColumns}>
              Reset to Default
            </Button>
          </div>

          <div style={{ maxHeight: 310, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 4 }}>
            {ALL_RECEIPT_COLUMNS.map((col) => {
              const isChecked = visibleColumns.includes(col.key);
              return (
                <Checkbox
                  key={col.key}
                  checked={isChecked}
                  onChange={(e) => handleColumnToggle(col.key, e.target.checked)}
                  style={{
                    margin: 0,
                    padding: '4px 8px',
                    borderRadius: 4,
                    background: isChecked ? (isDark ? 'rgba(56, 189, 248, 0.07)' : 'rgba(14, 165, 233, 0.08)') : 'transparent',
                    border: isChecked ? (isDark ? '1px solid rgba(56, 189, 248, 0.2)' : '1px solid rgba(14, 165, 233, 0.3)') : '1px solid transparent',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontSize: 12.5, fontWeight: isChecked ? 600 : 400, color: isChecked ? token.colorText : token.colorTextSecondary }}>
                    {col.label}
                  </span>
                </Checkbox>
              );
            })}
          </div>
        </div>
      }
    >
      <Button
        icon={<AppstoreOutlined />}
        style={{
          fontWeight: 600,
          borderRadius: 6,
          display: 'inline-flex',
          alignItems: 'center',
          borderColor: visibleColumns.length < ALL_RECEIPT_COLUMNS.length ? (isDark ? '#38bdf8' : token.colorPrimary) : undefined,
          color: visibleColumns.length < ALL_RECEIPT_COLUMNS.length ? (isDark ? '#38bdf8' : token.colorPrimary) : undefined,
          background: visibleColumns.length < ALL_RECEIPT_COLUMNS.length ? (isDark ? 'rgba(56, 189, 248, 0.1)' : 'rgba(14, 165, 233, 0.1)') : undefined,
        }}
      >
        <span>Columns</span>
        {visibleColumns.length < ALL_RECEIPT_COLUMNS.length && (
          <Badge
            count={`${visibleColumns.length}/${ALL_RECEIPT_COLUMNS.length}`}
            style={{
              marginLeft: 6,
              backgroundColor: isDark ? 'rgba(56, 189, 248, 0.25)' : '#e0f2fe',
              color: isDark ? '#38bdf8' : '#0369a1',
              border: isDark ? '1px solid rgba(56, 189, 248, 0.4)' : '1px solid #7dd3fc',
              fontSize: 10,
              fontWeight: 700,
            }}
          />
        )}
      </Button>
    </Popover>
  ), [visibleColumns, handleColumnToggle, handleSelectAllColumns, handleResetColumns]);

  const handleOpenItemLedger = useCallback((item: { id: string; itemCode: string; name: string }) => {
    setLedgerItem(item);
    const whObj = filters.warehouseId
      ? (refData?.warehouses.find((w) => w.id === filters.warehouseId) || {
          id: filters.warehouseId,
          name: warehouseOptions.find((o) => o.value === filters.warehouseId)?.label || 'Raw Material Warehouse',
        })
      : null;
    setLedgerWarehouse(whObj);
    setLedgerModalOpen(true);
  }, [filters.warehouseId, refData?.warehouses, warehouseOptions]);

  // ─────────────────────────────────────────────────────────────────────────
  // Item-Wise Breakdown Table Columns
  // ─────────────────────────────────────────────────────────────────────────
  const isHistoricalCutoff = Boolean(filters.dateTo && filters.dateTo < dayjs().format('YYYY-MM-DD'));

  const itemWiseColumns: ColumnsType<ItemWiseReceivingExportItem> = useMemo(() => {
    const baseCols: ColumnsType<ItemWiseReceivingExportItem> = [
      {
        title: '#',
        key: 'idx',
        width: 44,
        align: 'center',
        render: (_, __, i) => <span style={{ color: token.colorTextTertiary, fontSize: 11 }}>{i + 1}</span>,
      },
      {
        title: 'Item Code / Raw Material',
        key: 'itemAndName',
        width: 280,
        render: (_, r) => (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap', maxWidth: 270 }}>
            <Tooltip title="Click to view Item Stock Ledger Drill-down">
              <span
                onClick={() => handleOpenItemLedger({ id: r.itemId, itemCode: r.itemCode, name: r.itemName })}
                style={{
                  fontFamily: 'monospace, var(--theme-font-mono, sans-serif)',
                  fontWeight: 700,
                  fontSize: 12,
                  color: isDark ? '#38bdf8' : '#0284c7',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                  flexShrink: 0,
                }}
              >
                {r.itemCode}
              </span>
            </Tooltip>
            <Tooltip title={r.itemName}>
              <span
                style={{
                  fontWeight: 600,
                  color: token.colorText,
                  fontSize: 12,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {r.itemName}
              </span>
            </Tooltip>
          </div>
        ),
      },
      {
        title: 'UoM',
        dataIndex: 'uomCode',
        key: 'uomCode',
        width: 64,
        align: 'center',
        render: (u) => <Tag style={{ margin: 0 }}>{u || 'KG'}</Tag>,
      },
      {
        title: (
          <Tooltip title="Stock carried forward before the selected period">
            <span>Opening Stock (KG)</span>
          </Tooltip>
        ),
        dataIndex: 'openingStock',
        key: 'openingStock',
        width: 135,
        align: 'right',
        render: (v) => (
          <span style={{ fontFamily: 'monospace', fontWeight: 700, color: token.colorTextSecondary }}>
            {formatNumber(Number(v || 0), 2)}
          </span>
        ),
      },
      {
        title: 'GP Declared (KG)',
        dataIndex: 'gatePassTotal',
        key: 'gatePassTotal',
        width: 130,
        align: 'right',
        render: (v) => (
          <span style={{ fontFamily: 'monospace', fontWeight: 600, color: token.colorTextSecondary }}>
            {formatNumber(v, 2)}
          </span>
        ),
      },
      {
        title: 'GP Received (KG)',
        dataIndex: 'receivedTotal',
        key: 'receivedTotal',
        width: 135,
        align: 'right',
        render: (v) => (
          <span style={{ fontFamily: 'monospace', fontWeight: 800, color: isDark ? '#38bdf8' : '#0284c7', fontSize: 13 }}>
            {formatNumber(v, 2)}
          </span>
        ),
      },
      {
        title: 'Returned (KG)',
        dataIndex: 'returnedTotal',
        key: 'returnedTotal',
        width: 115,
        align: 'right',
        render: (v) => {
          const qty = Number(v || 0);
          return qty > 0 ? (
            <Tag color="warning" style={{ margin: 0, fontFamily: 'monospace', fontWeight: 700, fontSize: 11.5 }}>
              -{formatNumber(qty, 2)}
            </Tag>
          ) : (
            <span style={{ color: token.colorTextTertiary, fontFamily: 'monospace', fontSize: 11.5 }}>0.00</span>
          );
        },
      },
      {
        title: 'Net In-Hand (KG)',
        dataIndex: 'netBalanceTotal',
        key: 'netBalanceTotal',
        width: 135,
        align: 'right',
        render: (v, r) => {
          const open = Number(r.openingStock || 0);
          const ret = Number(r.returnedTotal || 0);
          const net = v !== undefined ? Number(v) : Math.max(0, open + Number(r.receivedTotal || 0) - ret);
          return (
            <span
              style={{
                fontFamily: 'monospace, var(--theme-font-mono, sans-serif)',
                fontWeight: 800,
                fontSize: 13,
                color: isDark ? '#38bdf8' : '#0284c7',
              }}
            >
              {formatNumber(net, 2)}
            </span>
          );
        },
      },
      {
        title: 'Used in Prod (KG)',
        dataIndex: 'usedInProduction',
        key: 'usedInProduction',
        width: 135,
        align: 'right',
        render: (v) => {
          const qty = Number(v || 0);
          return qty > 0 ? (
            <Tag color="orange" style={{ margin: 0, fontFamily: 'monospace', fontWeight: 700, fontSize: 11.5 }}>
              -{formatNumber(qty, 2)}
            </Tag>
          ) : (
            <span style={{ color: token.colorTextTertiary, fontFamily: 'monospace', fontSize: 11.5 }}>0.00</span>
          );
        },
      },
    ];

    if (hasStockAdjustments) {
      baseCols.push({
        title: (
          <Tooltip title="Physical Stock Adjustments / Transfers during the period">
            <span>Stock Adj (KG)</span>
          </Tooltip>
        ),
        dataIndex: 'stockAdjustmentTotal',
        key: 'stockAdjustmentTotal',
        width: 120,
        align: 'right',
        render: (v) => {
          const adj = Number(v || 0);
          if (Math.abs(adj) < 0.005) {
            return <span style={{ color: token.colorTextTertiary, fontFamily: 'monospace', fontSize: 11.5 }}>0.00</span>;
          }
          return (
            <Tag color={adj > 0 ? 'purple' : 'magenta'} style={{ margin: 0, fontFamily: 'monospace', fontWeight: 700, fontSize: 11.5 }}>
              {adj > 0 ? `+${formatNumber(adj, 2)}` : formatNumber(adj, 2)}
            </Tag>
          );
        },
      });
    }

    baseCols.push(
      {
        title: isHistoricalCutoff ? 'Closing Balance (KG)' : 'Current Balance (KG)',
        dataIndex: 'currentStoreBalance',
        key: 'currentStoreBalance',
        width: 150,
        align: 'right',
        render: (v, r) => {
          const open = Number(r.openingStock || 0);
          const ret = Number(r.returnedTotal || 0);
          const adj = Number(r.stockAdjustmentTotal || 0);
          const net = r.netBalanceTotal !== undefined ? Number(r.netBalanceTotal) : Math.max(0, open + Number(r.receivedTotal || 0) - ret);
          const used = Number(r.usedInProduction || 0);
          const bal = v !== undefined ? Number(v) : Math.max(0, net - used + adj);
          return (
            <span
              style={{
                fontFamily: 'monospace, var(--theme-font-mono, sans-serif)',
                fontWeight: 800,
                fontSize: 13,
                color: isDark ? '#4ade80' : '#16a34a',
              }}
            >
              {formatNumber(bal, 2)}
            </span>
          );
        },
      },
      {
        title: 'Discrepancy (KG)',
        dataIndex: 'differenceTotal',
        key: 'differenceTotal',
        width: 145,
        align: 'right',
        render: (v) => {
          const diff = Number(v || 0);
          if (diff === 0) return <Tag color="success" style={{ margin: 0 }}>0.00 (Match)</Tag>;
          if (diff > 0) return <Tag color="warning" style={{ margin: 0 }}>+{formatNumber(diff, 2)} (Excess)</Tag>;
          return <Tag color="error" style={{ margin: 0 }}>{formatNumber(diff, 2)} (Shortage)</Tag>;
        },
      },
      {
        title: 'Deliveries',
        dataIndex: 'receiptCount',
        key: 'receiptCount',
        width: 85,
        align: 'center',
        render: (c) => (
          <Badge
            count={c}
            overflowCount={999}
            style={{
              backgroundColor: isDark ? 'rgba(56, 189, 248, 0.15)' : '#e0f2fe',
              color: isDark ? '#38bdf8' : '#0369a1',
              border: isDark ? '1px solid rgba(56, 189, 248, 0.3)' : '1px solid #bae6fd',
            }}
          />
        ),
      },
      {
        title: 'Action',
        key: 'act',
        width: 65,
        align: 'center',
        render: (_, r) => (
          <Tooltip title="View Stock Ledger History">
            <Button
              type="text"
              size="small"
              icon={<HistoryOutlined />}
              onClick={() => handleOpenItemLedger({ id: r.itemId, itemCode: r.itemCode, name: r.itemName })}
            />
          </Tooltip>
        ),
      },
    );

    return baseCols;
  }, [token, isDark, hasStockAdjustments, isHistoricalCutoff, handleOpenItemLedger]);

  const pdfMenuItems: MenuProps['items'] = useMemo(() => [
    {
      key: 'gp-pdf',
      icon: <FilePdfOutlined style={{ color: '#ef4444' }} />,
      label: 'Gate Pass Audit PDF',
      onClick: handleExportPdfGatePass,
    },
    {
      key: 'item-pdf',
      icon: <AppstoreOutlined style={{ color: '#0284c7' }} />,
      label: 'Item-Wise Material Breakdown PDF',
      onClick: handleExportPdfItemWise,
    },
  ], [handleExportPdfGatePass, handleExportPdfItemWise]);

  const excelMenuItems: MenuProps['items'] = useMemo(() => [
    {
      key: 'gp-excel',
      icon: <FileExcelOutlined style={{ color: '#10b981' }} />,
      label: 'Gate Pass Records (CSV)',
      onClick: handleExportCsvGatePass,
    },
    {
      key: 'item-excel',
      icon: <TableOutlined style={{ color: '#059669' }} />,
      label: 'Item-Wise Material Breakdown (CSV)',
      onClick: handleExportCsvItemWise,
    },
  ], [handleExportCsvGatePass, handleExportCsvItemWise]);

  const lineColumns: ColumnsType<LineRow> = [
    {
      title: 'Raw Material', key: 'itemId', width: 280,
      render: (_, r) => (
        <Select showSearch optionFilterProp="label" placeholder="Select raw material" value={r.itemId}
          onChange={(v) => onItemSelect(r.key, v)} style={{ width: '100%' }}
          popupMatchSelectWidth={false}
          styles={{ popup: { root: { minWidth: 320 } } }}
          options={itemOptions} virtual listHeight={SECTION_SELECT_LIST_HEIGHT}
          notFoundContent={refState === 'loading' ? <Text type="secondary">Loading items…</Text> : 'No raw materials in this division'}
          disabled={refState === 'error'} />
      ),
    },
    {
      title: 'UOM', key: 'uomId', width: 100,
      render: (_, r) => (
        <Select showSearch optionFilterProp="label" placeholder="UOM" value={r.uomId} onChange={(v) => setRow(r.key, { uomId: v })} style={{ width: '100%' }}
          options={uomOptions} virtual listHeight={SECTION_SELECT_LIST_HEIGHT} />
      ),
    },
    {
      title: <span>Gate Pass Qty</span>, key: 'gatePassQuantity', width: 140,
      render: (_, r) => (
        <InputNumber
          min={0}
          precision={2}
          value={r.gatePassQuantity}
          onChange={(v) => setRow(r.key, { gatePassQuantity: v !== null && v !== undefined ? Number(v) : undefined })}
          style={{ width: '100%' }}
          placeholder="0.00"
        />
      ),
    },
    {
      title: <span>Received Qty <Text type="danger">*</Text></span>, key: 'receivedQuantity', width: 140,
      render: (_, r) => (
        <InputNumber
          min={0}
          precision={2}
          value={r.receivedQuantity}
          onChange={(v) => setRow(r.key, { receivedQuantity: v !== null && v !== undefined ? Number(v) : undefined })}
          style={{ width: '100%' }}
          placeholder="0.00"
        />
      ),
    },
    {
      title: <span>Current Inventory / After</span>, key: 'inventory', width: 200,
      render: (_, r) => {
        if (!r.itemId) {
          return <span className="rmr-inv-row-empty">—</span>;
        }
        const loading = !!invPreviewLoading[r.itemId];
        const error = invPreviewError[r.itemId];
        const cur = invCurrentOnHand(r.itemId);
        const after = invAfterReceipt(r);
        const uom = invUomCodeForRow(r);
        if (loading) {
          return (
            <div className="rmr-inv-row" data-testid={`rm-preview-${r.itemId}-loading`}>
              <GlobalLoading spinnerOnly size="small" /> <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>Loading…</Text>
            </div>
          );
        }
        if (error) {
          return (
            <div className="rmr-inv-row rmr-inv-row-error" data-testid={`rm-preview-${r.itemId}`}>
              <Text type="danger" data-testid="rm-preview-error" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{error}</Text>
              <Button type="link" size="small" icon={<ReloadOutlined />} style={{ padding: 0, height: 'auto', fontSize: 11 }} onClick={retryInvPreview} data-testid={`rm-preview-retry-${r.itemId}`}>Retry</Button>
            </div>
          );
        }
        const missing = !!invPreview[r.itemId] && !invPreview[r.itemId].exists;
        return (
          <div className="rmr-inv-row" data-testid={`rm-preview-${r.itemId}`}>
            <div className="rmr-inv-row-line">
              <span className="rmr-inv-row-label">Current</span>
              <span className="rmr-inv-row-value">{formatNumber(cur, 2)} {uom}</span>
            </div>
            {missing && !error && <div className="rmr-inv-row-note" data-testid="rm-preview-missing">No existing balance record</div>}
            {after !== null && (
              <div className="rmr-inv-row-line">
                <span className="rmr-inv-row-label">After Receipt</span>
                <span className="rmr-inv-row-value" style={{ color: 'var(--theme-success, #52c41a)' }}>{formatNumber(after, 2)} {uom}</span>
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: 'Difference', key: 'difference', width: 110, align: 'right' as const,
      render: (_, r) => {
        const diff = Number(r.gatePassQuantity || 0) - Number(r.receivedQuantity || 0);
        return (
          <span style={{ fontWeight: 600, color: diff === 0 ? undefined : 'var(--theme-warning, #d48806)' }}>
            {formatNumber(diff, 2)}
          </span>
        );
      },
    },
    {
      title: '', key: 'actions', width: 50,
      render: (_, r) => (
        <Tooltip title="Remove line">
          <Button type="text" size="small" icon={<DeleteOutlined />} disabled={rows.length === 1} onClick={() => removeLine(r.key)} />
        </Tooltip>
      ),
    },
  ];

  // Register the page title/subtitle + header actions into the shared ERP header.
  const headerExtra = useMemo(() => (
    <Space wrap size={8}>
      {canCreate && (
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>New Receipt (Gate Pass)</Button>
      )}
      <Button icon={<ReloadOutlined />} onClick={() => loadList(page)}>Refresh</Button>
    </Space>
  ), [canCreate, openCreate, loadList, page]);

  const isEditing = editingId !== null;

  return (
    <TabKeepAlive
      tabId={RM_RECEIVING_TAB_ID}
      load={async () => { await loadRef(); await loadList(1); }}
      serialize={() => ({ list, total, page, filters, auditSummary })}
    >
      <div className="erp-dashboard">
      <PageHeader
        icon={<InboxOutlined />}
        title="Raw Material Receiving"
        subtitle="Multi-item Gate Pass receiving. Inventory increases by Received quantity only."
        extra={headerExtra}
      />

      {/* ═══════════════════════════════════════════════════════════════════════
          2027 EXECUTIVE RAW MATERIAL RECEIVING COMMAND CENTER
          ═══════════════════════════════════════════════════════════════════════ */}
      <Card
        className="erp-section-card"
        style={{
          marginBottom: 16,
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorderSecondary}`,
          boxShadow: isDark ? '0 4px 20px rgba(0,0,0,0.35)' : '0 2px 12px rgba(0,0,0,0.04)',
        }}
      >
        {/* ROW 1: Sleek Control Bar (Division, Date Presets, Warehouse, Status, Search & Reset) */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingBottom: 14,
            marginBottom: 14,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {/* Left: Division & Date Filter Group */}
          <Space wrap size={10} align="center">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                Division:
              </span>
              <Select
                style={{ minWidth: 210 }}
                placeholder="All Divisions (Corporate)"
                allowClear
                value={filters.divisionId}
                onChange={(val) => applyFilter({ divisionId: val })}
                options={divisionOptions}
                showSearch
                optionFilterProp="label"
              />
            </div>

            <Divider type="vertical" style={{ height: 20 }} />

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                Period:
              </span>
              <Select
                aria-label="Period Filter"
                style={{ width: 175 }}
                value={periodPreset}
                onChange={(val) => handlePeriodChange(val as RmrPeriodPreset)}
                options={RMR_PERIOD_OPTIONS}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: token.colorTextSecondary, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                Date:
              </span>
              <DatePicker.RangePicker
                style={{ width: 225 }}
                value={filters.dateFrom && filters.dateTo ? [dayjs(filters.dateFrom), dayjs(filters.dateTo)] : undefined}
                onChange={(v) => applyFilter({
                  dateFrom: v?.[0] ? v[0].format('YYYY-MM-DD') : undefined,
                  dateTo: v?.[1] ? v[1].format('YYYY-MM-DD') : undefined,
                })}
              />
            </div>
          </Space>

          {/* Right: Search, Warehouse, Status & Reset Action */}
          <Space wrap size={10} align="center">
            <Input.Search
              placeholder="Search Gate Pass, PO, DC, Heat..."
              allowClear
              value={filters.gatePassNo}
              onChange={(e) => applyFilter({ gatePassNo: e.target.value || undefined })}
              style={{ width: 190 }}
            />

            <Select
              placeholder="Store / Warehouse"
              allowClear
              showSearch
              optionFilterProp="label"
              style={{ width: 170 }}
              value={filters.warehouseId}
              onChange={(v) => applyFilter({ warehouseId: v })}
              options={warehouseOptions}
            />

            <Select
              placeholder="Status"
              allowClear
              style={{ width: 120 }}
              value={filters.status}
              onChange={(v) => applyFilter({ status: v })}
              options={[
                { value: 'CONFIRMED', label: 'Confirmed' },
                { value: 'DRAFT', label: 'Draft' },
                { value: 'CANCELLED', label: 'Cancelled' },
              ]}
            />

            {/* Reset All Button */}
            {(filters.divisionId || filters.warehouseId || filters.status || filters.gatePassNo || filters.dateFrom || filters.dateTo || periodPreset !== 'allTime') && (
              <Button
                size="small"
                danger
                icon={<ClearOutlined />}
                onClick={() => {
                  setPeriodPreset('allTime');
                  setFilters({});
                  setPage(1);
                  void loadList(1, {});
                }}
              >
                Clear
              </Button>
            )}

            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={listLoading}
              onClick={() => loadList(page)}
            />
          </Space>
        </div>

        {/* ROW 2: 6 Executive 2027 KPI Stat Cards */}
        <Row gutter={[10, 10]}>
          {/* Card 1: GP Received (Gate Pass Inward) */}
          <Col xs={12} sm={8} md={8} lg={4} xl={4} xxl={4}>
            <div
              style={{
                borderRadius: 8,
                padding: '12px 14px',
                background: isDark ? 'rgba(14, 165, 233, 0.08)' : '#f0f9ff',
                border: isDark ? '1px solid rgba(14, 165, 233, 0.25)' : '1px solid #bae6fd',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                height: '100%',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: isDark ? '#38bdf8' : '#0369a1', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  GP Received
                </span>
                <InboxOutlined style={{ color: isDark ? '#38bdf8' : '#0284c7', fontSize: 16 }} />
              </div>
              <div style={{ fontSize: 20, fontWeight: 800, color: token.colorText, fontFamily: 'monospace, var(--theme-font-mono, sans-serif)' }}>
                {formatNumber(summaryKpi.totalReceivedKg, 2)} <span style={{ fontSize: 11, fontWeight: 600, color: token.colorTextSecondary }}>KG</span>
              </div>
              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11, color: token.colorTextSecondary }}>Total GP Received</span>
                <Tag color="cyan" style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }}>
                  {summaryKpi.totalGatePassKg > 0 ? `${((summaryKpi.totalReceivedKg / summaryKpi.totalGatePassKg) * 100).toFixed(1)}%` : '100%'}
                </Tag>
              </div>
            </div>
          </Col>

          {/* Card 2: Material Returned (Outward Chalan) */}
          <Col xs={12} sm={8} md={8} lg={4} xl={4} xxl={4}>
            <div
              onClick={() => returnsSummary.returnsCount > 0 && setReturnsModalOpen(true)}
              style={{
                borderRadius: 8,
                padding: '12px 14px',
                background: isDark ? 'rgba(245, 158, 11, 0.08)' : '#fffbeb',
                border: isDark ? '1px solid rgba(245, 158, 11, 0.25)' : '1px solid #fde68a',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                height: '100%',
                cursor: returnsSummary.returnsCount > 0 ? 'pointer' : 'default',
                transition: 'all 0.2s ease',
              }}
              title={returnsSummary.returnsCount > 0 ? 'Click to inspect return chalans' : 'No returns recorded in this filter scope'}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: isDark ? '#fbbf24' : '#b45309', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  Material Returned
                </span>
                <RollbackOutlined style={{ color: isDark ? '#fbbf24' : '#d97706', fontSize: 16 }} />
              </div>
              <div style={{ fontSize: 20, fontWeight: 800, color: summaryKpi.totalReturnedKg > 0 ? (isDark ? '#fbbf24' : '#d97706') : token.colorText, fontFamily: 'monospace, var(--theme-font-mono, sans-serif)' }}>
                {summaryKpi.totalReturnedKg > 0 ? `-${formatNumber(summaryKpi.totalReturnedKg, 2)}` : '0.00'}{' '}
                <span style={{ fontSize: 11, fontWeight: 600, color: token.colorTextSecondary }}>KG</span>
              </div>
              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11, color: token.colorTextSecondary }}>
                  {summaryKpi.returnsCount > 0 ? `${summaryKpi.returnsCount} Return(s)` : 'Zero Returns'}
                </span>
                <Tag color={summaryKpi.totalReturnedKg > 0 ? 'warning' : 'default'} style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }}>
                  {summaryKpi.totalReturnedKg > 0 ? 'Deducted' : 'Clean'}
                </Tag>
              </div>
            </div>
          </Col>

          {/* Card 3: Net Available Balance (Opening + GP Received - Returned) */}
          <Col xs={12} sm={8} md={8} lg={4} xl={4} xxl={4}>
            <div
              style={{
                borderRadius: 8,
                padding: '12px 14px',
                background: isDark ? 'rgba(34, 197, 94, 0.08)' : '#f0fdf4',
                border: isDark ? '1px solid rgba(34, 197, 94, 0.3)' : '1px solid #bbf7d0',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                height: '100%',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: isDark ? '#4ade80' : '#15803d', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  Net In-Hand Balance
                </span>
                <SafetyCertificateOutlined style={{ color: isDark ? '#4ade80' : '#16a34a', fontSize: 16 }} />
              </div>
              <div style={{ fontSize: 20, fontWeight: 800, color: isDark ? '#4ade80' : '#16a34a', fontFamily: 'monospace, var(--theme-font-mono, sans-serif)' }}>
                {formatNumber(summaryKpi.netAvailableKg, 2)}{' '}
                <span style={{ fontSize: 11, fontWeight: 600, color: token.colorTextSecondary }}>KG</span>
              </div>
              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11, color: token.colorTextSecondary }}>
                  {summaryKpi.totalOpeningKg > 0 ? 'Open + GP Recv − Ret' : 'GP Recv − Return'}
                </span>
                <Tag color="success" style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }}>
                  Net Usable
                </Tag>
              </div>
            </div>
          </Col>

          {/* Card 4: Gate Pass Declared */}
          <Col xs={12} sm={8} md={8} lg={4} xl={4} xxl={4}>
            <div
              style={{
                borderRadius: 8,
                padding: '12px 14px',
                background: isDark ? 'rgba(100, 116, 139, 0.1)' : '#f8fafc',
                border: isDark ? '1px solid rgba(100, 116, 139, 0.25)' : '1px solid #e2e8f0',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                height: '100%',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: token.colorTextSecondary, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  GP Declared
                </span>
                <DatabaseOutlined style={{ color: token.colorTextSecondary, fontSize: 16 }} />
              </div>
              <div style={{ fontSize: 20, fontWeight: 800, color: token.colorText, fontFamily: 'monospace, var(--theme-font-mono, sans-serif)' }}>
                {formatNumber(summaryKpi.totalGatePassKg, 2)} <span style={{ fontSize: 11, fontWeight: 600, color: token.colorTextSecondary }}>KG</span>
              </div>
              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11, color: token.colorTextSecondary }}>Supplier Declared</span>
                <span style={{ fontSize: 11, fontWeight: 600, color: token.colorTextTertiary }}>
                  {summaryKpi.receiptsCount || total || list.length} GPs
                </span>
              </div>
            </div>
          </Col>

          {/* Card 5: Weight Discrepancy */}
          <Col xs={12} sm={8} md={8} lg={4} xl={4} xxl={4}>
            <div
              style={{
                borderRadius: 8,
                padding: '12px 14px',
                background: summaryKpi.totalDifferenceKg === 0
                  ? (isDark ? 'rgba(22, 163, 74, 0.08)' : '#f0fdf4')
                  : summaryKpi.totalDifferenceKg > 0
                  ? (isDark ? 'rgba(217, 119, 6, 0.08)' : '#fffbeb')
                  : (isDark ? 'rgba(220, 38, 38, 0.08)' : '#fef2f2'),
                border: summaryKpi.totalDifferenceKg === 0
                  ? (isDark ? '1px solid rgba(22, 163, 74, 0.3)' : '1px solid #bbf7d0')
                  : summaryKpi.totalDifferenceKg > 0
                  ? (isDark ? '1px solid rgba(217, 119, 6, 0.3)' : '1px solid #fde68a')
                  : (isDark ? '1px solid rgba(220, 38, 38, 0.3)' : '1px solid #fecaca'),
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                height: '100%',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: 0.5,
                    color: summaryKpi.totalDifferenceKg === 0 ? '#16a34a' : summaryKpi.totalDifferenceKg > 0 ? '#d97706' : '#dc2626',
                  }}
                >
                  Discrepancy
                </span>
                <WarningOutlined
                  style={{
                    color: summaryKpi.totalDifferenceKg === 0 ? '#16a34a' : summaryKpi.totalDifferenceKg > 0 ? '#d97706' : '#dc2626',
                    fontSize: 16,
                  }}
                />
              </div>
              <div
                style={{
                  fontSize: 20,
                  fontWeight: 800,
                  fontFamily: 'monospace, var(--theme-font-mono, sans-serif)',
                  color: summaryKpi.totalDifferenceKg === 0 ? '#16a34a' : summaryKpi.totalDifferenceKg > 0 ? '#d97706' : '#dc2626',
                }}
              >
                {summaryKpi.totalDifferenceKg >= 0 ? '+' : ''}{formatNumber(summaryKpi.totalDifferenceKg, 2)}{' '}
                <span style={{ fontSize: 11, fontWeight: 600 }}>KG</span>
              </div>
              <div style={{ marginTop: 4 }}>
                {summaryKpi.totalDifferenceKg === 0 ? (
                  <Tag color="success" style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }}>Exact Match (0.00)</Tag>
                ) : summaryKpi.totalDifferenceKg > 0 ? (
                  <Tag color="warning" style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }}>Supplier Excess</Tag>
                ) : (
                  <Tag color="error" style={{ fontSize: 10, margin: 0, padding: '0 4px', lineHeight: '18px' }}>Weight Shortage</Tag>
                )}
              </div>
            </div>
          </Col>

          {/* Card 6: Receipts & POs */}
          <Col xs={12} sm={8} md={8} lg={4} xl={4} xxl={4}>
            <div
              onClick={() => openPoModal()}
              style={{
                borderRadius: 8,
                padding: '12px 14px',
                background: isDark ? 'rgba(139, 92, 246, 0.08)' : '#f5f3ff',
                border: isDark ? '1px solid rgba(139, 92, 246, 0.25)' : '1px solid #ddd6fe',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                height: '100%',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontSize: 11, fontWeight: 700, color: isDark ? '#a78bfa' : '#6d28d9', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  Receipts &amp; POs
                </span>
                <HistoryOutlined style={{ color: isDark ? '#a78bfa' : '#7c3aed', fontSize: 16 }} />
              </div>
              <div style={{ fontSize: 20, fontWeight: 800, color: token.colorText, fontFamily: 'monospace, var(--theme-font-mono, sans-serif)' }}>
                {summaryKpi.receiptsCount || total || list.length} <span style={{ fontSize: 11, fontWeight: 600, color: token.colorTextSecondary }}>GPs</span>
              </div>
              <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 11, color: token.colorTextSecondary }}>{itemWiseList.length} Materials</span>
                <span style={{ fontSize: 11, fontWeight: 600, color: token.colorPrimary }}>{summaryKpi.uniquePoCount} PO(s) &rarr;</span>
              </div>
            </div>
          </Col>
        </Row>
      </Card>

      {/* ═══════════════════════════════════════════════════════════════════════
          TABLE VIEW CONTAINER WITH INTEGRATED VIEW SWITCHER & ACTIONS
          ═══════════════════════════════════════════════════════════════════════ */}
      <Card
        className="erp-section-card"
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, width: '100%' }}>
            {/* View Mode Segmented Switcher */}
            <Space size={12} align="center">
              <Segmented
                value={viewMode}
                onChange={(val) => setViewMode(val as 'unified' | 'gatePass' | 'itemWise')}
                options={[
                  {
                    value: 'unified',
                    label: (
                      <Space size={6}>
                        <BarsOutlined />
                        <span>Unified View (GPs &amp; Item Audit)</span>
                      </Space>
                    ),
                  },
                  {
                    value: 'gatePass',
                    label: (
                      <Space size={6}>
                        <InboxOutlined />
                        <span>Gate Pass Records ({total || list.length})</span>
                      </Space>
                    ),
                  },
                  {
                    value: 'itemWise',
                    label: (
                      <Space size={6}>
                        <AppstoreOutlined />
                        <span>Item-Wise Totals ({itemWiseList.length})</span>
                      </Space>
                    ),
                  },
                ]}
              />
            </Space>

            {/* Smart Action Buttons (Export PDF, Excel, Print, WhatsApp, Columns) */}
            <Space wrap size={8} align="center">
              {/* PDF Dropdown */}
              {canExport && (
                <Dropdown menu={{ items: pdfMenuItems }} placement="bottomRight">
                  <Button icon={<FilePdfOutlined style={{ color: '#ef4444' }} />}>
                    Export PDF <DownOutlined style={{ fontSize: 10 }} />
                  </Button>
                </Dropdown>
              )}

              {/* Excel Dropdown */}
              {canExport && (
                <Dropdown menu={{ items: excelMenuItems }} placement="bottomRight">
                  <Button icon={<FileExcelOutlined style={{ color: '#10b981' }} />}>
                    Export Excel <DownOutlined style={{ fontSize: 10 }} />
                  </Button>
                </Dropdown>
              )}

              {/* Print */}
              {canPrint && (
                <Tooltip title={`Print ${viewMode === 'itemWise' ? 'Item-Wise Breakdown' : 'Gate Pass Table'}`}>
                  <Button icon={<PrinterOutlined />} onClick={handleSmartPrint}>
                    Print
                  </Button>
                </Tooltip>
              )}

              {/* WhatsApp */}
              <Button
                icon={<WhatsAppOutlined style={{ color: '#25d366' }} />}
                onClick={() => {
                  if (viewMode === 'itemWise') {
                    setWhatsAppTab('itemBalance');
                  } else {
                    setWhatsAppTab('gatePass');
                  }
                  setWhatsAppModalOpen(true);
                }}
              >
                WhatsApp
              </Button>

              {viewMode === 'gatePass' && columnSelectorButton}
            </Space>
          </div>
        }
      >
        {listState === 'error' ? (
          <Alert
            type="error"
            showIcon
            message="Receipts could not be loaded"
            description={
              <Space direction="vertical" size={8} style={{ marginTop: 4 }}>
                <span>Receipts could not be loaded. Please ensure your user has an assigned company and required manufacturing permissions, or try refreshing.</span>
                <Button size="small" type="primary" ghost icon={<ReloadOutlined />} onClick={() => loadList(page)}>
                  Retry Loading
                </Button>
              </Space>
            }
          />
        ) : (
          <>
            {viewMode !== 'itemWise' && (
              <Table
            className="rmr-compact-table"
            size="small"
            columns={displayedColumns}
            dataSource={list}
            rowKey="id"
            loading={listLoading}
            scroll={{ x: scrollX }}
            locale={{ emptyText: listLoading ? 'Loading receipts...' : 'No receipts found.' }}
            pagination={{
              current: page,
              total,
              pageSize,
              showSizeChanger: true,
              pageSizeOptions: ['25', '50', '100', '200', '500'],
              showTotal: (totalCount, range) => `Showing ${range[0]}–${range[1]} of ${totalCount} records`,
              onChange: (p, ps) => {
                setPage(p);
                if (ps && ps !== pageSize) {
                  setPageSize(ps);
                  void loadList(1, filters, ps);
                } else {
                  void loadList(p, filters, pageSize);
                }
              },
            }}
            expandable={{
              expandIcon: ({ expanded, onExpand, record }) => {
                const count = record.lineCount || record.lines?.length || 0;
                if (count <= 0) return <span style={{ display: 'inline-block', width: 22 }} />;
                return (
                  <button
                    type="button"
                    onClick={(e) => {
                      onExpand(record, e);
                      if (!expanded) {
                        void handleExpandRow(true, record);
                      }
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 24,
                      height: 24,
                      borderRadius: 4,
                      border: isDark ? '1px solid rgba(56, 189, 248, 0.45)' : '1px solid #7dd3fc',
                      background: expanded
                        ? (isDark ? 'rgba(56, 189, 248, 0.22)' : '#e0f2fe')
                        : (isDark ? 'rgba(56, 189, 248, 0.08)' : '#f0f9ff'),
                      color: isDark ? '#38bdf8' : '#0369a1',
                      cursor: 'pointer',
                      padding: 0,
                      transition: 'all 0.15s ease',
                    }}
                    title={expanded ? 'Collapse items' : `Expand ${count} item(s)`}
                  >
                    <DiagonalExpandIcon expanded={expanded} size={13} color={isDark ? '#38bdf8' : '#0369a1'} />
                  </button>
                );
              },
              onExpand: (expanded, record) => {
                void handleExpandRow(expanded, record);
              },
              expandedRowRender: (record) => {
                const loading = !!expandedLoadingMap[record.id];
                const lines = (record.lines && record.lines.length > 0)
                  ? record.lines
                  : (expandedLinesMap[record.id] || []);

                if (loading && lines.length === 0) {
                  return (
                    <div
                      style={{
                        margin: '6px 0 6px 32px',
                        padding: '16px 20px',
                        background: isDark ? 'rgba(15, 23, 42, 0.85)' : token.colorFillAlter,
                        borderRadius: 8,
                        border: isDark ? '1px solid rgba(56, 189, 248, 0.3)' : `1px solid ${token.colorBorderSecondary}`,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 12,
                        color: isDark ? '#38bdf8' : token.colorPrimary,
                      }}
                    >
                      <GlobalLoading spinnerOnly size="small" />
                      <span style={{ fontSize: 13, fontWeight: 600 }}>Loading Gate Pass items...</span>
                    </div>
                  );
                }

                return (
                  <div
                    style={{
                      margin: '6px 0 6px 32px',
                      padding: '12px 16px',
                      background: isDark ? 'rgba(15, 23, 42, 0.75)' : token.colorFillAlter,
                      borderRadius: 8,
                      border: isDark ? '1px solid rgba(56, 189, 248, 0.22)' : `1px solid ${token.colorBorderSecondary}`,
                      boxShadow: isDark ? '0 4px 14px rgba(0, 0, 0, 0.25)' : '0 2px 8px rgba(0, 0, 0, 0.05)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                      <Space size={8}>
                        <Text strong style={{ color: isDark ? '#38bdf8' : token.colorPrimary, fontSize: 13, letterSpacing: '0.3px' }}>
                          Gate Pass Line Items ({lines.length || record.lineCount || 0})
                        </Text>
                        <Tag color="blue" style={{ fontSize: 11, fontWeight: 600 }}>{record.receiptCode}</Tag>
                      </Space>
                      {record.gatePassNo && (
                        <span style={{ fontSize: 12, color: token.colorTextSecondary }}>
                          Gate Pass:{' '}
                          <span style={{ color: isDark ? '#38bdf8' : '#0369a1', fontWeight: 700, fontFamily: 'monospace' }}>
                            {String(record.gatePassNo).toUpperCase().startsWith('GP-') ? record.gatePassNo : `GP-${record.gatePassNo}`}
                          </span>
                        </span>
                      )}
                    </div>
                    {lines.length === 0 ? (
                      <div style={{ color: token.colorTextSecondary, padding: '10px 0', fontSize: 12, display: 'flex', alignItems: 'center', gap: 12 }}>
                        <span>Line details not yet loaded.</span>
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          icon={<ReloadOutlined />}
                          onClick={() => void handleExpandRow(true, record)}
                        >
                          Load Items Now
                        </Button>
                      </div>
                    ) : (
                      <Table<ReceiptLine>
                        rowKey={(l, idx) => l.id || String(idx)}
                        dataSource={lines}
                        pagination={false}
                        size="small"
                        bordered
                        columns={[
                          {
                            title: '#',
                            key: 'lineNumber',
                            width: 50,
                            align: 'center',
                            render: (_, l, idx) => <span style={{ color: token.colorTextSecondary, fontWeight: 600 }}>{l.lineNumber ?? idx + 1}</span>,
                          },
                          {
                            title: 'Item Code',
                            key: 'itemCode',
                            width: 150,
                            render: (_, l) => (
                              <span style={{ fontFamily: 'monospace', fontWeight: 700, color: isDark ? '#38bdf8' : '#0369a1' }}>
                                {l.item?.itemCode || '—'}
                              </span>
                            ),
                          },
                          {
                            title: 'Raw Material Item',
                            key: 'itemName',
                            render: (_, l) => (
                              <span style={{ fontWeight: 600, color: token.colorText }}>
                                {l.item?.name || '—'}
                              </span>
                            ),
                          },
                          {
                            title: 'UOM',
                            key: 'uom',
                            width: 80,
                            align: 'center',
                            render: (_, l) => (
                              <Tag color="cyan" style={{ fontWeight: 600, fontSize: 11 }}>
                                {l.uom?.code || l.uom?.symbol || l.uom?.name || 'KG'}
                              </Tag>
                            ),
                          },
                          {
                            title: 'Gate Pass Qty',
                            key: 'gatePassQuantity',
                            width: 130,
                            align: 'right',
                            render: (_, l) => (
                              <span style={{ fontWeight: 600, color: token.colorText }}>
                                {formatNumber(l.gatePassQuantity, 2)}
                              </span>
                            ),
                          },
                          {
                            title: 'Received Qty',
                            key: 'receivedQuantity',
                            width: 130,
                            align: 'right',
                            render: (_, l) => (
                              <span style={{ fontWeight: 700, color: isDark ? '#34d399' : '#059669' }}>
                                {formatNumber(l.receivedQuantity, 2)}
                              </span>
                            ),
                          },
                          {
                            title: 'Difference',
                            key: 'difference',
                            width: 120,
                            align: 'right',
                            render: (_, l) => {
                              const diff = Number(l.difference ?? (Number(l.gatePassQuantity || 0) - Number(l.receivedQuantity || 0)));
                              return (
                                <span style={{ fontWeight: 700, color: diff === 0 ? token.colorTextSecondary : (isDark ? '#fbbf24' : '#d97706') }}>
                                  {formatNumber(diff, 2)}
                                </span>
                              );
                            },
                          },
                          {
                            title: 'Remarks',
                            key: 'remarks',
                            ellipsis: true,
                            render: (_, l) => <span style={{ color: '#94a3b8', fontSize: 12 }}>{l.remarks || '—'}</span>,
                          },
                        ]}
                      />
                    )}
                  </div>
                );
              },
              rowExpandable: (record) => (record.lineCount || record.lines?.length || 0) > 0,
            }}
          />
            )}

            {/* Item-Wise Breakdown Table (rendered directly below in unified mode, or alone in itemWise mode) */}
            {(viewMode === 'unified' || viewMode === 'itemWise') && (
              <div
                style={{
                  marginTop: viewMode === 'unified' ? 24 : 0,
                  paddingTop: viewMode === 'unified' ? 18 : 0,
                  borderTop: viewMode === 'unified' ? (isDark ? '1px solid rgba(255,255,255,0.08)' : '1px solid #e2e8f0') : undefined,
                }}
              >
                {viewMode === 'unified' && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 12,
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <Space size={8} align="center">
                      <AppstoreOutlined style={{ color: token.colorPrimary, fontSize: 16 }} />
                      <span style={{ fontSize: 14, fontWeight: 700, color: token.colorText }}>
                        Item-Wise Raw Material Audit Breakdown — Opening Stock, GP Received vs Returned ({itemWiseList.length} Materials)
                      </span>
                    </Space>
                    <Space size={10} wrap>
                      {summaryKpi.totalOpeningKg > 0 && (
                        <Tag color="default" style={{ fontSize: 11, padding: '2px 8px', margin: 0 }}>
                          Opening Stock: <strong>{formatNumber(summaryKpi.totalOpeningKg, 2)} KG</strong>
                        </Tag>
                      )}
                      <Tag color="processing" style={{ fontSize: 11, padding: '2px 8px', margin: 0 }}>
                        GP Received: <strong>{formatNumber(summaryKpi.totalReceivedKg, 2)} KG</strong>
                      </Tag>
                      <Tag color={summaryKpi.totalReturnedKg > 0 ? 'warning' : 'default'} style={{ fontSize: 11, padding: '2px 8px', margin: 0 }}>
                        Material Returned: <strong>{summaryKpi.totalReturnedKg > 0 ? `-${formatNumber(summaryKpi.totalReturnedKg, 2)} KG` : '0.00 KG'}</strong>
                      </Tag>
                      <Tag color="success" style={{ fontSize: 11, padding: '2px 8px', margin: 0 }}>
                        Net In-Hand: <strong>{formatNumber(summaryKpi.netAvailableKg, 2)} KG</strong>
                      </Tag>
                    </Space>
                  </div>
                )}
                <Table
                  className="rmr-compact-table"
                  columns={itemWiseColumns}
                  dataSource={itemWiseList}
                  rowKey="itemId"
                  scroll={{ x: 'max-content' }}
                  pagination={{
                    defaultPageSize: 50,
                    pageSizeOptions: ['25', '50', '100', '200'],
                    showSizeChanger: true,
                    showTotal: (t) => `Total ${t} raw materials`,
                  }}
                  size="small"
                  summary={() => {
                    if (itemWiseList.length === 0) return null;
                    const diffTotal = itemWiseTotals.differenceTotal;
                    return (
                      <Table.Summary fixed="bottom">
                        <Table.Summary.Row>
                          <Table.Summary.Cell index={0} align="center" />
                          <Table.Summary.Cell index={1}>
                            <span style={{ fontWeight: 800, fontSize: 12, color: token.colorText }}>
                              TOTAL ({itemWiseList.length} Materials)
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={2} align="center">
                            <span style={{ color: token.colorTextSecondary, fontSize: 11 }}>KG</span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={3} align="right">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: token.colorText }}>
                              {formatNumber(itemWiseTotals.openingStock, 2)}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={4} align="right">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: token.colorText }}>
                              {formatNumber(itemWiseTotals.gatePassTotal, 2)}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={5} align="right">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: isDark ? '#38bdf8' : '#0284c7' }}>
                              {formatNumber(itemWiseTotals.receivedTotal, 2)}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={6} align="right">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: itemWiseTotals.returnedTotal > 0 ? '#d97706' : token.colorTextSecondary }}>
                              {itemWiseTotals.returnedTotal > 0 ? `-${formatNumber(itemWiseTotals.returnedTotal, 2)}` : '0.00'}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={7} align="right">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: isDark ? '#38bdf8' : '#0284c7' }}>
                              {formatNumber(itemWiseTotals.netBalanceTotal, 2)}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={8} align="right">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: '#ea580c' }}>
                              {itemWiseTotals.usedInProduction > 0 ? `-${formatNumber(itemWiseTotals.usedInProduction, 2)}` : '0.00'}
                            </span>
                          </Table.Summary.Cell>
                          {hasStockAdjustments && (
                            <Table.Summary.Cell index={9} align="right">
                              <span style={{ fontFamily: 'monospace', fontWeight: 800, color: token.colorText }}>
                                {itemWiseTotals.stockAdjustmentTotal > 0 ? `+${formatNumber(itemWiseTotals.stockAdjustmentTotal, 2)}` : formatNumber(itemWiseTotals.stockAdjustmentTotal, 2)}
                              </span>
                            </Table.Summary.Cell>
                          )}
                          <Table.Summary.Cell index={hasStockAdjustments ? 10 : 9} align="right">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: isDark ? '#4ade80' : '#16a34a' }}>
                              {formatNumber(itemWiseTotals.currentStoreBalance, 2)}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={hasStockAdjustments ? 11 : 10} align="right">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: diffTotal === 0 ? '#16a34a' : diffTotal > 0 ? '#d97706' : '#dc2626' }}>
                              {diffTotal > 0 ? `+${formatNumber(diffTotal, 2)}` : formatNumber(diffTotal, 2)}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={hasStockAdjustments ? 12 : 11} align="center">
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: token.colorPrimary }}>
                              {itemWiseTotals.receiptCount}
                            </span>
                          </Table.Summary.Cell>
                          <Table.Summary.Cell index={hasStockAdjustments ? 13 : 12} align="center" />
                        </Table.Summary.Row>
                      </Table.Summary>
                    );
                  }}
                />
              </div>
            )}
          </>
        )}
      </Card>

      {/* Enterprise Draggable, Resizable Modal — centered, mask not closable */}
      <DraggableResizableModal
        title={<Space><InboxOutlined /> {isEditing ? 'Edit Receipt' : 'New Receipt (Gate Pass)'}</Space>}
        subtitle="Real-time multi-item Gate Pass entry with live calculation and division-matched inventory"
        open={modalOpen}
        onCancel={closeModalWithoutSave}
        onMinimize={minimizeModal}
        width={typeof window !== 'undefined' && window.innerWidth <= 768 ? '100vw' : 1240}
        height={typeof window !== 'undefined' && window.innerWidth <= 768 ? '100dvh' : 780}
        minWidth={typeof window !== 'undefined' && window.innerWidth <= 768 ? 0 : 680}
        minHeight={typeof window !== 'undefined' && window.innerWidth <= 768 ? 0 : 540}
        footer={null}
        destroyOnHidden
        maskClosable={false}
        keyboard={false}
        wrapClassName="raw-material-modal-wrap"
        extra={
          <Tooltip title={showLivePreview ? 'Hide Live Verification (Preview)' : 'Show Live Verification (Preview)'}>
            <Button
              type={showLivePreview ? 'default' : 'dashed'}
              size="small"
              icon={showLivePreview ? <EyeOutlined /> : <EyeInvisibleOutlined />}
              onClick={() => setShowLivePreview((prev) => !prev)}
              data-testid="toggle-live-preview-btn"
              style={{
                borderRadius: 6,
                fontSize: 12,
                fontWeight: 600,
                borderColor: showLivePreview ? 'var(--theme-primary, #4f46e5)' : undefined,
                color: showLivePreview ? 'var(--theme-primary, #4f46e5)' : undefined,
                background: showLivePreview ? 'rgba(79, 70, 229, 0.08)' : undefined,
              }}
            >
              {showLivePreview ? 'Live Preview' : 'Preview Off'}
            </Button>
          </Tooltip>
        }
      >
        <div className="raw-material-modal-split-container">
          {/* Left Column: Form Controls (Dedicated independent scrollbar) */}
          <div className={`raw-material-modal-form-col ${!showLivePreview ? 'raw-material-modal-form-col--full' : ''}`}>
            <Form form={form} layout="vertical" onFinish={onFinish} onValuesChange={() => commitDraft(editingId)}>
              {/* SECTION 1: Organization & Warehouse */}
              <div className="rm-form-section-card">
                <div className="rm-form-section-header">
                  <span className="rm-form-section-number">01</span>
                  <div className="rm-form-section-title-wrap">
                    <div className="rm-form-section-title">Organization & Destination Warehouse</div>
                    <div className="rm-form-section-subtitle">Select facility hierarchy and gate pass receipt reference</div>
                  </div>
                </div>
                <div className="rm-form-section-body">
                  <Row gutter={12}>
                    <Col xs={24} md={8}>
                      <Form.Item name="divisionId" label={<span>Division <Text type="danger">*</Text></span>} rules={[{ required: true, message: 'Select Division' }]}>
                        <Select showSearch optionFilterProp="label" placeholder="Select Division"
                          onChange={handleDivisionChange}
                          popupMatchSelectWidth={false}
                          styles={{ popup: { root: { minWidth: 280 } } }}
                          loading={refState === 'loading'} status={refState === 'error' ? 'error' : undefined}
                          options={divisionOptions} virtual listHeight={SECTION_SELECT_LIST_HEIGHT}
                          notFoundContent={refState === 'loading' ? <Text type="secondary">Loading…</Text> : 'No divisions'} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item name="sectionId" label={<span>Section <Text type="danger">*</Text></span>} rules={[{ required: true, message: 'Select Section' }]}>
                        <Select showSearch optionFilterProp="label" placeholder={watchDivision ? 'Select Section' : 'Select Division first'} disabled={!watchDivision}
                          onChange={handleSectionChange}
                          popupMatchSelectWidth={false}
                          styles={{ popup: { root: { minWidth: 280 } } }}
                          loading={refState === 'loading' || sectionsLoading} status={refState === 'error' ? 'error' : undefined}
                          options={sectionOptions} virtual listHeight={SECTION_SELECT_LIST_HEIGHT}
                          notFoundContent={refState === 'loading' || sectionsLoading ? <Text type="secondary">Loading…</Text> : 'No sections'} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item name="departmentId" label={<span>Department <Text type="danger">*</Text></span>} rules={[{ required: true, message: 'Select Department' }]}>
                        <Select showSearch optionFilterProp="label" placeholder={watchSection ? 'Select Department' : 'Select Section first'} disabled={!watchSection}
                          popupMatchSelectWidth={false}
                          styles={{ popup: { root: { minWidth: 280 } } }}
                          loading={refState === 'loading' || departmentsLoading} status={refState === 'error' ? 'error' : undefined}
                          options={departmentOptions} virtual listHeight={SECTION_SELECT_LIST_HEIGHT}
                          notFoundContent={refState === 'loading' || departmentsLoading ? <Text type="secondary">Loading…</Text> : 'No departments in this section'} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item name="warehouseId" label={<span>Receiving Warehouse <Text type="danger">*</Text></span>} rules={[{ required: true, message: 'Select warehouse' }]}>
                        <Select showSearch optionFilterProp="label" placeholder={watchDivision ? 'Select warehouse' : 'Select Division first'}
                          popupMatchSelectWidth={false}
                          styles={{ popup: { root: { minWidth: 280 } } }}
                          status={refState === 'error' ? 'error' : undefined}
                          options={modalWarehouseOptions} virtual listHeight={SECTION_SELECT_LIST_HEIGHT} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item name="receiptDate" label={<>Receipt Date</>}>
                        <DatePicker style={{ width: '100%' }} placeholder="Defaults to today" />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item
                        name="gatePassNo"
                        label={<span>Gate Pass No <Text type="danger">*</Text></span>}
                        rules={[
                          { required: true, message: 'Gate Pass No is required' },
                          { whitespace: true, message: 'Gate Pass No cannot be empty' },
                        ]}
                      >
                        <Input placeholder="e.g. GP-10250" maxLength={50} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item name="sourceNo" label="Source / DC No">
                        <Input placeholder="Optional" maxLength={50} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item name="productionOrderId" label="PO Number">
                        <Select allowClear showSearch optionFilterProp="label"
                          placeholder={watchWarehouse ? 'Select PO Number' : 'Select PO (Optional)'}
                          popupMatchSelectWidth={false}
                          styles={{ popup: { root: { minWidth: 260 } } }}
                          options={poOptions} virtual listHeight={160}
                          notFoundContent={<Text type="secondary">No PO found for this store</Text>} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item
                        name="heatNumber"
                        label={<span>Heat Number <Text type="danger">*</Text></span>}
                        rules={[
                          { required: true, message: 'Heat Number is required' },
                          { whitespace: true, message: 'Heat Number cannot be empty' },
                        ]}
                      >
                        <Input placeholder="e.g. HT-1002" maxLength={50} />
                      </Form.Item>
                    </Col>
                  </Row>
                </div>
              </div>

              {/* SECTION 2: Gate Pass Items */}
              <div className="rm-form-section-card">
                <div className="rm-form-section-header" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'nowrap', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span className="rm-form-section-number">02</span>
                    <div className="rm-form-section-title-wrap" style={{ minWidth: 0 }}>
                      <div className="rm-form-section-title" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 14 }}>
                        Gate Pass Materials &amp; Quantities
                      </div>
                    </div>
                  </div>
                  <Button size="small" type="primary" ghost icon={<PlusOutlined />} onClick={addLine} style={{ flexShrink: 0 }}>
                    Add Material
                  </Button>
                </div>
                <div className="rm-form-section-body">
                  {refState === 'error' ? (
                    <Alert type="error" showIcon message="Reference data could not be loaded. Please refresh the page." />
                  ) : (
                    <Table columns={lineColumns} dataSource={rows} rowKey="key" pagination={false} size="small" scroll={{ x: 1120 }}
                      locale={{ emptyText: 'No lines added yet.' }} />
                  )}
                  <div
                    style={{
                      marginTop: 12,
                      padding: '8px 14px',
                      background: 'var(--theme-surface-alt, rgba(0,0,0,0.02))',
                      border: '1px solid var(--theme-border, rgba(15,23,42,0.08))',
                      borderRadius: 6,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'flex-end',
                      flexWrap: 'wrap',
                      gap: '8px 18px',
                    }}
                  >
                    <span style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Text type="secondary">Gate Pass Total:</Text>
                      <Text strong style={{ fontSize: 13 }}>{formatNumber(totals.gatePassTotal, 2)}</Text>
                    </span>
                    <span style={{ color: 'var(--theme-border)', userSelect: 'none' }}>|</span>
                    <span style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Text type="secondary">Received Total:</Text>
                      <Text strong style={{ fontSize: 13, color: 'var(--theme-success, #52c41a)' }}>{formatNumber(totals.receivedTotal, 2)}</Text>
                    </span>
                    <span style={{ color: 'var(--theme-border)', userSelect: 'none' }}>|</span>
                    <span style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Text type="secondary">Difference:</Text>{' '}
                      <Text
                        strong
                        style={{
                          fontSize: 13,
                          fontWeight: totals.differenceTotal !== 0 ? 700 : undefined,
                          color: totals.differenceTotal < 0 ? '#dc2626' : totals.differenceTotal > 0 ? 'var(--theme-warning, #d48806)' : undefined,
                        }}
                      >
                        {formatNumber(totals.differenceTotal, 2)}
                      </Text>
                    </span>
                  </div>
                </div>
              </div>

              {/* ── RMR-01-C-C: dedicated bottom summary — inventory impact preview (read-only) ── */}
              <Card
                size="small"
                title={<Space><DatabaseOutlined /> INVENTORY IMPACT PREVIEW</Space>}
                className="erp-section-card-inner"
                style={{ marginBottom: 12 }}
                data-testid="rm-inv-preview-summary"
              >
                {invSummaryGroups.length === 0 ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    Select raw materials and a receiving warehouse to preview the real inventory impact.
                  </Text>
                ) : (
                  <div className="rmr-inv-summary">
                    {invSummaryGroups.map((g) => {
                      const uom = g.uomCode || '';
                      return (
                        <div key={g.itemId} className="rmr-inv-summary-item" data-testid={`rm-inv-summary-${g.itemId}`}>
                          <div className="rmr-inv-summary-head">
                            <span className="rmr-inv-summary-title">{g.itemCode || '—'}</span>
                            {g.itemName && <Text type="secondary" style={{ fontSize: 11 }}>{g.itemName}</Text>}
                          </div>
                          {g.error ? (
                            <div className="rmr-inv-summary-status" data-testid="rm-inv-summary-error">
                              <Text type="danger" style={{ fontSize: 12 }}>{g.error}</Text>
                              <Button type="link" size="small" icon={<ReloadOutlined />} style={{ padding: 0, fontSize: 12 }} onClick={retryInvPreview} data-testid="rm-inv-summary-retry">Retry</Button>
                            </div>
                          ) : g.loading ? (
                            <div className="rmr-inv-summary-status" data-testid="rm-inv-summary-loading">
                              <GlobalLoading spinnerOnly size="small" /> <Text type="secondary" style={{ fontSize: 12 }}>Loading current inventory…</Text>
                            </div>
                          ) : (
                            <div className="rmr-inv-summary-grid">
                              <div className="rmr-inv-summary-cell">
                                <span className="rmr-inv-summary-label">Current Inventory</span>
                                <span className="rmr-inv-summary-value">{formatNumber(g.current ?? 0, 2)} {uom}</span>
                              </div>
                              <div className="rmr-inv-summary-op">+</div>
                              <div className="rmr-inv-summary-cell">
                                <span className="rmr-inv-summary-label">This Receipt</span>
                                <span className="rmr-inv-summary-value">{formatNumber(g.received, 2)} {uom}</span>
                              </div>
                              <div className="rmr-inv-summary-op">=</div>
                              <div className="rmr-inv-summary-cell">
                                <span className="rmr-inv-summary-label">Balance After Receipt</span>
                                <span className="rmr-inv-summary-value rmr-inv-summary-after">{g.after !== null ? formatNumber(g.after, 2) : '—'} {uom}</span>
                              </div>
                            </div>
                          )}
                          {g.missing && !g.error && !g.loading && (
                            <div className="rmr-inv-row-note" data-testid="rm-inv-summary-missing">No existing balance record — current treated as 0</div>
                          )}
                          {g.prior > 0 && !g.error && !g.loading && (
                            <div className="rmr-inv-summary-prior" data-testid="rm-inv-summary-prior">
                              Prior posted {formatNumber(g.prior, 2)} {uom} from the existing receipt is deducted here so editing never double-counts stock.
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                <div className="rmr-inv-summary-foot">
                  UOMs are kept separate — different units are never summed. This preview is read-only and never posts inventory.
                </div>
              </Card>

              {/* SECTION 3: Documents & Photos */}
              <div className="rm-form-section-card">
                <div className="rm-form-section-header">
                  <span className="rm-form-section-number">03</span>
                  <div className="rm-form-section-title-wrap">
                    <div className="rm-form-section-title">
                      Evidence, Photos &amp; Documents {pendingFiles.length > 0 ? <Tag color="blue">{pendingFiles.length} pending</Tag> : null}
                    </div>
                    <div className="rm-form-section-subtitle">Attach delivery notes, gate passes, or physical receipt photos</div>
                  </div>
                </div>
                <div className="rm-form-section-body">
                  <div className="rmr-upload-group">
                    <Space wrap>
                      <Button icon={<CameraOutlined />} onClick={() => cameraInputRef.current?.click()} data-testid="rm-camera-btn">Take Photo</Button>
                      <Button icon={<PictureOutlined />} onClick={() => photoInputRef.current?.click()} data-testid="rm-photo-btn">Add Photo</Button>
                      <Button icon={<PaperClipOutlined />} onClick={() => attachInputRef.current?.click()} data-testid="rm-attach-btn">Add Attachment</Button>
                    </Space>
                    <span className="rmr-upload-hint">
                      Photos: Camera or JPEG/PNG/WebP. Large smartphone photos are automatically compressed for high-speed upload.
                      Attachments: PDF, Office, txt, csv (≤ 10 MB).
                    </span>
                    <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handlePhotoSelect} data-testid="rm-camera-input" />
                    <input ref={photoInputRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={handlePhotoSelect} data-testid="rm-photo-input" />
                    <input ref={attachInputRef} type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv" multiple style={{ display: 'none' }} onChange={handleAttachSelect} data-testid="rm-attach-input" />
                  </div>

                  {isEditing && existingDocs.length > 0 && (
                    <div className="rmr-existing-docs">
                      <div className="rmr-doc-block-label">Current documents on file</div>
                      <div className="rmr-pending-list">
                        {existingDocs.map((doc) => {
                          const resolvedUrl = resolveFileUrl(doc.fileUrl);
                          return doc.kind === 'PHOTO' ? (
                            <div key={doc.id} className="rmr-pending-photo">
                              <img
                                src={resolvedUrl}
                                alt={doc.fileName}
                                className="rmr-preview-thumb"
                                onError={(e) => {
                                  const target = e.currentTarget;
                                  target.onerror = null;
                                  target.src = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="84" height="64" viewBox="0 0 84 64" fill="%23f1f5f9"><rect width="84" height="64" rx="8" fill="%23f1f5f9"/><path d="M30 38l6-7 4 5 7-9 9 11H30z" fill="%2394a3b8"/><circle cx="36" cy="24" r="3" fill="%2394a3b8"/><text x="42" y="54" font-size="8" fill="%2364748b" text-anchor="middle" font-family="sans-serif">Preview n/a</text></svg>';
                                }}
                              />
                              <div className="rmr-pending-meta">
                                <a href={resolvedUrl} target="_blank" rel="noopener noreferrer" className="rmr-pending-link" title={doc.fileName}>{doc.fileName}</a>
                              </div>
                              <Popconfirm title="Remove this document?" onConfirm={() => handleRemoveExistingDoc(doc)} okText="Remove" okButtonProps={{ danger: true }}>
                                <Button size="small" danger icon={<DeleteOutlined />} data-testid={`rm-remove-existing-${doc.id}`} aria-label={`Remove ${doc.fileName}`} />
                              </Popconfirm>
                            </div>
                          ) : (
                            <div key={doc.id} className="rmr-pending-attach">
                              <PaperClipOutlined />
                              <a href={resolvedUrl} target="_blank" rel="noopener noreferrer" className="rmr-pending-link" title={doc.fileName}>{doc.fileName}</a>
                              <span className="rmr-pending-size">{doc.fileSize ? formatBytes(doc.fileSize) : ''}</span>
                              <Popconfirm title="Remove this document?" onConfirm={() => handleRemoveExistingDoc(doc)} okText="Remove" okButtonProps={{ danger: true }}>
                                <Button size="small" danger icon={<DeleteOutlined />} data-testid={`rm-remove-existing-${doc.id}`} aria-label={`Remove ${doc.fileName}`} />
                              </Popconfirm>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {pendingFiles.length === 0 ? (
                    <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>
                      {isEditing ? 'No new documents pending — add photos of the received stock or supporting gate-pass files above.' : 'No documents pending.'}
                    </Text>
                  ) : (
                    <div className="rmr-pending-list">
                      {pendingFiles.map((p) => (
                        p.kind === 'PHOTO' ? (
                          <div key={p.key} className="rmr-pending-photo">
                            <img src={photoPreview(p)} alt={p.name} className="rmr-preview-thumb" />
                            <div className="rmr-pending-meta">
                              <span className="rmr-pending-name" title={p.name}>{p.name}</span>
                              <span className="rmr-pending-size">{formatBytes(p.size)}</span>
                            </div>
                            <Tooltip title="Remove">
                              <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removePendingFile(p.key)} aria-label={`Remove ${p.name}`} />
                            </Tooltip>
                          </div>
                        ) : (
                          <div key={p.key} className="rmr-pending-attach">
                            <PaperClipOutlined />
                            <span className="rmr-pending-name" title={p.name}>{p.name}</span>
                            <span className="rmr-pending-size">{formatBytes(p.size)}</span>
                            <Tooltip title="Remove">
                              <Button size="small" danger icon={<DeleteOutlined />} onClick={() => removePendingFile(p.key)} aria-label={`Remove ${p.name}`} />
                            </Tooltip>
                          </div>
                        )
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* SECTION 4: Remarks */}
              <div className="rm-form-section-card">
                <div className="rm-form-section-header">
                  <span className="rm-form-section-number">04</span>
                  <div className="rm-form-section-title-wrap">
                    <div className="rm-form-section-title">Operational Remarks</div>
                    <div className="rm-form-section-subtitle">Optional operational remarks or receiving notes</div>
                  </div>
                </div>
                <div className="rm-form-section-body">
                  <Form.Item name="remarks" noStyle>
                    <Input.TextArea rows={2} maxLength={1000} placeholder="Optional operational remarks or receiving notes..." />
                  </Form.Item>
                </div>
              </div>

              <div
                className="rm-form-actions-footer-sticky"
                style={{
                  marginTop: 'auto',
                  position: 'sticky',
                  bottom: 0,
                  zIndex: 30,
                  padding: '12px 16px',
                  background: 'var(--theme-surface, #ffffff)',
                  borderTop: '1px solid var(--theme-border, rgba(15, 23, 42, 0.1))',
                  boxShadow: '0 -4px 14px rgba(0, 0, 0, 0.08)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                {/* Row 1: Confirm and Cancel side-by-side on the SAME line */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%' }}>
                  <Button
                    type="primary"
                    icon={<SaveOutlined />}
                    htmlType="submit"
                    loading={submitting}
                    style={{
                      flex: 1,
                      height: 38,
                      fontWeight: 700,
                      fontSize: 13,
                      background: 'var(--theme-primary)',
                      borderColor: 'var(--theme-primary)',
                      color: 'var(--theme-on-primary, #ffffff)',
                    }}
                  >
                    {isEditing ? 'Save Changes' : 'Confirm Receipt'}
                  </Button>
                  <Button
                    onClick={closeModalWithoutSave}
                    disabled={submitting}
                    style={{
                      minWidth: 100,
                      height: 38,
                      fontWeight: 600,
                      background: 'var(--theme-surface-alt)',
                      borderColor: 'var(--theme-border)',
                      color: 'var(--theme-text)',
                    }}
                  >
                    Cancel
                  </Button>
                </div>

                {/* Row 2: WhatsApp Preview & Share directly below */}
                <Button
                  type="default"
                  style={{
                    width: '100%',
                    height: 36,
                    borderColor: '#25D366',
                    color: '#15803d',
                    fontWeight: 600,
                    background: 'rgba(37, 211, 102, 0.06)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                  }}
                  icon={<WhatsAppOutlined style={{ color: '#25D366', fontSize: 16 }} />}
                  onClick={() => {
                    const rawValues = form.getFieldsValue();
                    const shareInfo = buildShareInfoFromValues(isEditing ? (list.find((x) => x.id === editingId)?.receiptCode || 'DRAFT') : 'NEW-DRAFT', rawValues);
                    openWaShare(shareInfo, editingId);
                  }}
                >
                  WhatsApp Preview &amp; Share
                </Button>
              </div>
            </Form>
          </div>

          {/* Right Column: Live Verification Card (Pinned & Always Visible, Toggleable via Eye Icon) */}
          {showLivePreview && (
            <div className="raw-material-modal-preview-col">
              <div className="raw-material-live-preview-card">
                <div className="rm-preview-header-badge">
                  <span className="rm-minimized-window-pulse" style={{ width: 6, height: 6 }} />
                  LIVE VERIFICATION (2027)
                </div>
                <div className="rm-preview-doc-title">
                  {isEditing ? 'Updating Receipt' : 'New Raw Material Receipt'}
                </div>
                <div className="rm-preview-doc-subtitle">
                  Receipt Code: <Text strong style={{ color: 'var(--theme-primary, #4f46e5)' }}>{isEditing ? (list.find((x) => x.id === editingId)?.receiptCode || 'Editing') : 'Auto-Assigned on Confirm'}</Text>
                </div>

                <div className="rm-preview-meta-grid">
                  <div className="rm-preview-meta-row">
                    <span className="rm-preview-meta-label">Division</span>
                    <span className="rm-preview-meta-value" title={refData?.divisions.find((d) => d.id === watchDivision)?.name}>
                      {refData?.divisions.find((d) => d.id === watchDivision)?.name || <Text type="secondary">Not Selected</Text>}
                    </span>
                  </div>
                  <div className="rm-preview-meta-row">
                    <span className="rm-preview-meta-label">Section</span>
                    <span className="rm-preview-meta-value" title={(refData?.sections || []).find((s) => s.id === watchSection)?.name}>
                      {(refData?.sections || []).find((s) => s.id === watchSection)?.name || <Text type="secondary">Not Selected</Text>}
                    </span>
                  </div>
                  <div className="rm-preview-meta-row">
                    <span className="rm-preview-meta-label">Department</span>
                    <span className="rm-preview-meta-value" title={(refData?.departments || []).find((dp) => dp.id === watchDepartment)?.name}>
                      {(refData?.departments || []).find((dp) => dp.id === watchDepartment)?.name || <Text type="secondary">Not Selected</Text>}
                    </span>
                  </div>
                  <div className="rm-preview-meta-row">
                    <span className="rm-preview-meta-label">Warehouse</span>
                    <span className="rm-preview-meta-value" title={refData?.warehouses.find((w) => w.id === watchWarehouse)?.name}>
                      {refData?.warehouses.find((w) => w.id === watchWarehouse)?.name || <Text type="secondary">Not Selected</Text>}
                    </span>
                  </div>
                  <div className="rm-preview-meta-row">
                    <span className="rm-preview-meta-label">Gate Pass No</span>
                    <span className="rm-preview-meta-value">{watchGatePassNo || <Text type="secondary">-</Text>}</span>
                  </div>
                  <div className="rm-preview-meta-row">
                    <span className="rm-preview-meta-label">Receipt Date</span>
                    <span className="rm-preview-meta-value">{watchReceiptDate ? watchReceiptDate.format('DD-MMM-YYYY') : dayjs().format('DD-MMM-YYYY')}</span>
                  </div>
                  {watchSourceNo && (
                    <div className="rm-preview-meta-row">
                      <span className="rm-preview-meta-label">Source / DC No</span>
                      <span className="rm-preview-meta-value">{watchSourceNo}</span>
                    </div>
                  )}
                  {watchHeatNumber && (
                    <div className="rm-preview-meta-row">
                      <span className="rm-preview-meta-label">Heat Number</span>
                      <span className="rm-preview-meta-value" style={{ fontWeight: 700, color: '#f59e0b' }}>{watchHeatNumber}</span>
                    </div>
                  )}
                  {watchPoId && (
                    <div className="rm-preview-meta-row">
                      <span className="rm-preview-meta-label">PO Number</span>
                      <span className="rm-preview-meta-value" style={{ color: '#38bdf8' }}>
                        {poOptions.find((p) => p.value === watchPoId)?.label || watchPoId}
                      </span>
                    </div>
                  )}
                </div>

                {/* 📦 PO Blanket Order Progress & Balance Panel (Monthly Requirement) */}
                {watchPoId && (
                  <div
                    className="rm-po-fulfillment-panel"
                    style={{
                      marginBottom: 12,
                      padding: '12px',
                      borderRadius: 10,
                      background: isDark
                        ? 'linear-gradient(145deg, rgba(15, 23, 42, 0.85) 0%, rgba(30, 41, 59, 0.7) 100%)'
                        : token.colorFillAlter,
                      border: isDark ? '1px solid rgba(56, 189, 248, 0.35)' : `1px solid ${token.colorBorderSecondary}`,
                      boxShadow: isDark ? '0 4px 16px rgba(0, 0, 0, 0.3)' : '0 2px 8px rgba(0, 0, 0, 0.05)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: isDark ? '#38bdf8' : token.colorPrimary }}>
                          📦 PO Blanket Progress & Balance
                        </span>
                        {poLoading && <Spin size="small" />}
                      </div>
                      {poFulfillment?.items && poFulfillment.items.some((it) => it.remainingQty > 0) && (
                        <Button
                          size="small"
                          type="primary"
                          ghost
                          style={{
                            fontSize: 11,
                            height: 24,
                            padding: '0 8px',
                            borderColor: isDark ? '#38bdf8' : token.colorPrimary,
                            color: isDark ? '#38bdf8' : token.colorPrimary,
                            fontWeight: 600,
                          }}
                          onClick={handlePrefillPoItems}
                        >
                          + Prefill Open Items
                        </Button>
                      )}
                    </div>

                    <div style={{ fontSize: 11, color: token.colorTextSecondary, marginBottom: 10, lineHeight: 1.3 }}>
                      Monthly Blanket PO requirement tracking (since 01-Oct-2026). Staggered deliveries automatically update remaining balance in real time.
                    </div>

                    {poFulfillment ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {poFulfillment.items.map((it) => {
                          const currentRecv = currentReceivingByItem.get(it.itemId) || 0;
                          const totalRecvWithCurrent = it.receivedQty + currentRecv;
                          const liveBalance = it.orderedQty - totalRecvWithCurrent;
                          const isFullyMet = liveBalance <= 0;
                          const isOver = liveBalance < 0;
                          const livePercent = it.orderedQty > 0
                            ? Math.min(100, Math.round((totalRecvWithCurrent / it.orderedQty) * 100))
                            : 100;

                          return (
                            <div
                              key={it.poLineId}
                              style={{
                                padding: '8px 10px',
                                borderRadius: 6,
                                background: isOver
                                  ? (isDark ? 'rgba(239, 68, 68, 0.12)' : '#fef2f2')
                                  : isFullyMet
                                  ? (isDark ? 'rgba(16, 185, 129, 0.1)' : '#f0fdf4')
                                  : (isDark ? 'rgba(30, 41, 59, 0.8)' : token.colorBgContainer),
                                border: `1px solid ${
                                  isOver
                                    ? '#ef4444'
                                    : isFullyMet
                                    ? '#10b981'
                                    : isDark
                                    ? 'rgba(148, 163, 184, 0.25)'
                                    : token.colorBorderSecondary
                                }`,
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                <span style={{ fontWeight: 700, fontSize: 12, color: token.colorText }}>
                                  {it.itemCode}
                                  <span style={{ fontWeight: 400, color: token.colorTextSecondary, marginLeft: 6, fontSize: 11 }}>
                                    {it.itemName}
                                  </span>
                                </span>
                                {isOver ? (
                                  <Tag color="error" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                                    EXCEEDED (+{formatNumber(Math.abs(liveBalance), 2)} {it.uomCode})
                                  </Tag>
                                ) : isFullyMet ? (
                                  <Tag color="success" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                                    CLOSED (100% RECEIVED)
                                  </Tag>
                                ) : (
                                  <Tag color="processing" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                                    OPEN ({formatNumber(liveBalance, 2)} {it.uomCode} LEFT)
                                  </Tag>
                                )}
                              </div>

                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4, fontSize: 10, marginBottom: 4 }}>
                                <div>
                                  <span style={{ color: token.colorTextSecondary }}>Ordered: </span>
                                  <span style={{ color: token.colorText, fontWeight: 600 }}>{formatNumber(it.orderedQty, 2)}</span>
                                </div>
                                <div>
                                  <span style={{ color: token.colorTextSecondary }}>Past Recv: </span>
                                  <span style={{ color: isDark ? '#38bdf8' : '#0284c7', fontWeight: 600 }}>{formatNumber(it.receivedQty, 2)}</span>
                                </div>
                                <div>
                                  <span style={{ color: token.colorTextSecondary }}>Current GP: </span>
                                  <span style={{ color: currentRecv > 0 ? (isDark ? '#f59e0b' : '#b45309') : token.colorTextSecondary, fontWeight: 700 }}>
                                    {currentRecv > 0 ? `+${formatNumber(currentRecv, 2)}` : '0.00'}
                                  </span>
                                </div>
                                <div>
                                  <span style={{ color: token.colorTextSecondary }}>Balance: </span>
                                  <span style={{
                                    fontWeight: 800,
                                    color: liveBalance < 0 ? '#ef4444' : liveBalance === 0 ? '#10b981' : (isDark ? '#fbbf24' : '#b45309'),
                                  }}>
                                    {formatNumber(liveBalance, 2)} {it.uomCode}
                                  </span>
                                </div>
                              </div>

                              <Progress
                                percent={livePercent}
                                size="small"
                                status={isOver ? 'exception' : isFullyMet ? 'success' : 'active'}
                                strokeColor={isOver ? '#ef4444' : isFullyMet ? '#10b981' : '#38bdf8'}
                                style={{ margin: 0 }}
                              />
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div style={{ textAlign: 'center', padding: '12px 0', color: '#94a3b8', fontSize: 11 }}>
                        {poLoading ? 'Loading PO fulfillment details...' : 'Select a Purchase Order to track fulfillment balance.'}
                      </div>
                    )}
                  </div>
                )}

                {/* 4 KPI Summary Cards in 1 sleek compact horizontal line */}
                <div className="rm-preview-kpi-grid">
                  <div className="rm-preview-kpi-card">
                    <div className="rm-preview-kpi-val">{rows.filter((r) => r.itemId).length}</div>
                    <div className="rm-preview-kpi-label">Lines</div>
                  </div>
                  <div className="rm-preview-kpi-card">
                    <div className="rm-preview-kpi-val" style={{ color: '#0284c7' }}>{formatNumber(totals.gatePassTotal, 2)}</div>
                    <div className="rm-preview-kpi-label">GP Total</div>
                  </div>
                  <div className="rm-preview-kpi-card" style={{ borderColor: 'rgba(34, 197, 94, 0.4)' }}>
                    <div className="rm-preview-kpi-val" style={{ color: '#16a34a' }}>{formatNumber(totals.receivedTotal, 2)}</div>
                    <div className="rm-preview-kpi-label">Recv Total</div>
                  </div>
                  <div
                    className={`rm-preview-kpi-card ${
                      totals.differenceTotal < 0
                        ? 'rm-preview-kpi-card--negative'
                        : totals.differenceTotal > 0
                        ? 'rm-preview-kpi-card--short'
                        : 'rm-preview-kpi-card--match'
                    }`}
                    style={{
                      borderColor: totals.differenceTotal < 0 ? '#ef4444' : totals.differenceTotal > 0 ? '#f59e0b' : 'rgba(34, 197, 94, 0.4)',
                      background: totals.differenceTotal < 0 ? 'rgba(239, 68, 68, 0.08)' : totals.differenceTotal > 0 ? 'rgba(245, 158, 11, 0.08)' : undefined,
                    }}
                  >
                    <div
                      className="rm-preview-kpi-val"
                      style={{
                        color: totals.differenceTotal < 0 ? '#dc2626' : totals.differenceTotal > 0 ? '#d97706' : '#16a34a',
                        fontWeight: 800,
                      }}
                    >
                      {formatNumber(totals.differenceTotal, 2)}
                    </div>
                    <div className="rm-preview-kpi-label">
                      Net Diff{' '}
                      {totals.differenceTotal === 0 ? (
                        <Tag color="success" style={{ margin: 0, fontSize: 9, lineHeight: '14px', padding: '0 3px', fontWeight: 700 }}>MATCH</Tag>
                      ) : totals.differenceTotal > 0 ? (
                        <Tag color="warning" style={{ margin: 0, fontSize: 9, lineHeight: '14px', padding: '0 3px', fontWeight: 700 }}>SHORT</Tag>
                      ) : (
                        <Tag color="error" style={{ margin: 0, fontSize: 9, lineHeight: '14px', padding: '0 3px', fontWeight: 800, background: '#dc2626', color: '#fff', borderColor: '#dc2626' }}>
                          SURPLUS
                        </Tag>
                      )}
                    </div>
                  </div>
                </div>

                <div style={{ fontWeight: 600, fontSize: 12, color: '#475569', marginBottom: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Material Lines Verification</span>
                  <span style={{ fontSize: 11, color: '#64748b' }}>{filteredItems.length} items in division</span>
                </div>

                {/* 2027 Professional Material Line Cards */}
                <div className="rm-preview-lines-container">
                  {rows.filter((r) => r.itemId).length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '24px 0', color: '#94a3b8', fontSize: 12 }}>
                      Select raw materials on the left to verify lines in real-time.
                    </div>
                  ) : (
                    rows.filter((r) => r.itemId).map((r, idx) => {
                      const item = refData?.items.find((i) => i.id === r.itemId);
                      const uom = refData?.uoms.find((u) => u.id === r.uomId);
                      const diff = Number(r.gatePassQuantity || 0) - Number(r.receivedQuantity || 0);
                      const isExcess = diff < 0;
                      const isShort = diff > 0;
                      const isMatched = diff === 0;

                      const loading = !!invPreviewLoading[(r.itemId as string) || ''];
                      const err = invPreviewError[(r.itemId as string) || ''];
                      const cur = invCurrentOnHand(r.itemId);
                      const after = invAfterReceipt(r);
                      const uomLabel = uom?.code || uom?.symbol || '';

                      return (
                        <div
                          key={r.key || idx}
                          className={`rm-preview-line-card ${isExcess ? 'rm-preview-line-card--excess' : isShort ? 'rm-preview-line-card--short' : ''}`}
                        >
                          <div className="rm-preview-line-top">
                            <div className="rm-preview-line-title-wrap">
                              <span className="rm-preview-line-idx">#{String(idx + 1).padStart(2, '0')}</span>
                              <span className="rm-preview-line-code">{item?.itemCode || 'RM'}</span>
                              <span className="rm-preview-line-name" title={item?.name}>{item?.name || 'Unknown Item'}</span>
                            </div>
                            <div className="rm-preview-line-badge-wrap">
                              {isMatched && (
                                <Tag color="success" style={{ margin: 0, fontSize: 11, fontWeight: 600 }}>Matched</Tag>
                              )}
                              {isShort && (
                                <Tag color="warning" style={{ margin: 0, fontSize: 11, fontWeight: 600 }}>Short: -{formatNumber(diff, 2)}</Tag>
                              )}
                              {isExcess && (
                                <Tag color="error" style={{ margin: 0, fontSize: 11, fontWeight: 700, background: '#ef4444', color: '#ffffff', borderColor: '#dc2626' }}>
                                  Excess: +{formatNumber(Math.abs(diff), 2)}
                                </Tag>
                              )}
                            </div>
                          </div>

                          <div className="rm-preview-line-metrics">
                            <div className="rm-preview-metric-pill">
                              <span className="rm-preview-metric-label">GP:</span>
                              <span className="rm-preview-metric-val">{formatNumber(r.gatePassQuantity, 2)}</span>
                            </div>
                            <div className="rm-preview-metric-pill">
                              <span className="rm-preview-metric-label">Recv:</span>
                              <span className="rm-preview-metric-val" style={{ color: '#16a34a', fontWeight: 700 }}>
                                {formatNumber(r.receivedQuantity, 2)} {uomLabel}
                              </span>
                            </div>
                            <div className="rm-preview-metric-pill rm-preview-metric-pill--proj">
                              <span className="rm-preview-metric-label">Inv:</span>
                              {loading ? (
                                <span className="rm-preview-metric-val" style={{ color: '#64748b' }}>loading…</span>
                              ) : err ? (
                                <span className="rm-preview-metric-val" style={{ color: '#dc2626' }}>error</span>
                              ) : cur !== null ? (
                                <span className="rm-preview-metric-val">
                                  {formatNumber(cur, 2)} <ArrowRightOutlined style={{ fontSize: 10, color: '#10b981', margin: '0 2px' }} /> {after !== null ? formatNumber(after, 2) : '—'} {uomLabel}
                                </span>
                              ) : (
                                <span className="rm-preview-metric-val">—</span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </DraggableResizableModal>

      {/* Save / Feedback Dialog */}
      <SaveResultDialog
        open={saveDialogVisible}
        phase={saveDialogPhase}
        result={saveDialogResult}
        errorMessage={saveDialogError}
        successTitle={saveDialogSuccessTitle}
        loadingTitle={saveDialogLoadingTitle}
        loadingHint={saveDialogLoadingHint}
        onRetry={saveDialogRetry}
        onClose={() => setSaveDialogVisible(false)}
      />

      {/* WhatsApp share dialog — an honest dual-mode: configured provider enqueues a
          delivery; otherwise it hands off to wa.me with the message pre-filled. */}
      <Modal
        title={
          <Space>
            <span style={{ display: 'inline-flex', padding: '4px 6px', borderRadius: 6, background: '#25D366', color: '#fff' }}>
              <WhatsAppOutlined />
            </span>
            <span style={{ fontWeight: 700, fontSize: 14 }}>Share Receipt on WhatsApp</span>
          </Space>
        }
        open={waOpen}
        onCancel={() => setWaOpen(false)}
        footer={null}
        width={560}
        destroyOnHidden
      >
        {waShareInfo ? (
          <Space direction="vertical" style={{ width: '100%' }} size={12}>
            <Alert
              type="info"
              showIcon
              message={<span style={{ fontWeight: 600 }}>Receipt #{waShareInfo.receiptCode} {waShareInfo.gatePassNo ? `· Gate Pass #${waShareInfo.gatePassNo}` : ''}</span>}
              description="Message is pre-formatted with Item Name first, codes in brackets, Gate Pass and Received quantities, and total variances."
            />
            <div>
              <Text strong>Optional Phone Number (with Country Code)</Text> <Text type="secondary" style={{ fontSize: 12 }}>&nbsp;e.g. 92 300 1234567</Text>
              <Input
                prefix={<WhatsAppOutlined style={{ color: '#25D366' }} />}
                value={waPhone}
                onChange={(e) => setWaPhone(e.target.value)}
                placeholder="923001234567 (leave blank to choose contact inside WhatsApp)"
                maxLength={20}
                data-testid="wa-phone"
                style={{ marginTop: 4 }}
              />
            </div>
            <div>
              <Text strong>Formatted WhatsApp Message</Text>
              <Input.TextArea
                value={waMessage}
                onChange={(e) => setWaMessage(e.target.value)}
                rows={9}
                data-testid="wa-message"
                style={{ marginTop: 4, fontFamily: 'monospace', fontSize: 12 }}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                <Text type="secondary" style={{ fontSize: 11 }}>Pre-formatted with Name (Code) and Gate Pass lines — edit freely.</Text>
                <Button type="link" size="small" onClick={() => waShareInfo && setWaMessage(buildReceiptWhatsAppMessage(waShareInfo))}>Reset message</Button>
              </div>
            </div>
            {waOutcome ? (
              <Alert
                type={waOutcome.type === 'error' ? 'error' : 'success'}
                showIcon
                message={waOutcome.text}
                style={{ fontSize: 13 }}
              />
            ) : null}
            <Space wrap style={{ marginTop: 6 }}>
              <Button
                type="primary"
                style={{ background: '#25D366', borderColor: '#25D366', fontWeight: 600 }}
                icon={<WhatsAppOutlined />}
                onClick={() => window.open(waDirectShareUrl(waMessage), '_blank', 'noopener,noreferrer')}
                data-testid="wa-direct-share-btn"
              >
                Share to WhatsApp (Pick Any Contact / Group)
              </Button>
              {waHref && (
                <Button icon={<SendOutlined />} href={waHref} target="_blank" rel="noopener noreferrer" data-testid="wa-open">
                  Send to Entered Phone
                </Button>
              )}
              <Button
                icon={waCopied ? <CheckOutlined /> : <CopyOutlined />}
                type={waCopied ? 'primary' : 'default'}
                style={
                  waCopied
                    ? { background: '#52c41a', borderColor: '#52c41a', color: '#fff', fontWeight: 600 }
                    : { fontWeight: 500 }
                }
                onClick={handleWaCopy}
                data-testid="wa-copy"
              >
                {waCopied ? 'Copied to Clipboard!' : 'Copy Message'}
              </Button>
            </Space>
          </Space>
        ) : null}
      </Modal>

      <Modal
        title={null}
        open={detailOpen}
        onCancel={() => setDetailOpen(false)}
        footer={null}
        maskClosable={false}
        centered
        width={1180}
        destroyOnHidden
        className="rmr-detail-modal"
        closeIcon={<CloseOutlined />}
      >
        <div className="rmr-detail-body" data-testid="rmr-detail-body">
          {detailLoading ? (
            <Alert type="info" showIcon message="Loading receipt detail..." />
          ) : detail ? (
            <>
              {/* Compact header: identity chips + actions, no wasted vertical space */}
              <div className="rmr-detail-head">
                <div className="rmr-detail-head-copy">
                  <div className="rmr-detail-title">
                    <span className="rmr-detail-title-icon"><InboxOutlined /></span>
                    Raw Material Receipt Detail
                  </div>
                  <div className="rmr-detail-codes">
                    <span className="rmr-detail-code-chip">
                      <span className="rmr-detail-code-label">Receipt Code</span>
                      <strong data-testid="rm-detail-code">{detail.receiptCode}</strong>
                    </span>
                    {detail.gatePassNo ? (
                      <span className="rmr-detail-code-chip">
                        <span className="rmr-detail-code-label">Gate Pass</span>
                        <strong>{detail.gatePassNo}</strong>
                      </span>
                    ) : null}
                    {(detail.reference || (detail as any).poCode) ? (
                      <span className="rmr-detail-code-chip" style={{ borderColor: 'rgba(56, 189, 248, 0.4)' }}>
                        <span className="rmr-detail-code-label" style={{ color: '#38bdf8' }}>PO Number</span>
                        <strong style={{ color: '#38bdf8' }}>{(detail as any).poCode || detail.reference}</strong>
                      </span>
                    ) : null}
                    {detail.sourceNo ? (
                      <span className="rmr-detail-code-chip">
                        <span className="rmr-detail-code-label">Source / DC No</span>
                        <strong>{detail.sourceNo}</strong>
                      </span>
                    ) : null}
                    {detail.heatNumber ? (
                      <span className="rmr-detail-code-chip" style={{ borderColor: 'rgba(245, 158, 11, 0.4)' }}>
                        <span className="rmr-detail-code-label" style={{ color: '#f59e0b' }}>Heat Number</span>
                        <strong style={{ color: '#f59e0b' }}>{detail.heatNumber}</strong>
                      </span>
                    ) : null}
                    <Tag color={detail.status === 'CONFIRMED' ? 'green' : detail.status === 'DRAFT' ? 'gold' : 'red'}>{detail.status}</Tag>
                  </div>
                </div>
                <Space className="rmr-detail-actions" wrap>
                  <Button icon={<EditOutlined />} data-testid="rm-detail-edit"
                    onClick={() => { setDetailOpen(false); void openEdit(detail); }}>
                    Edit
                  </Button>
                  <Button icon={<DatabaseOutlined />} data-testid="rm-detail-inventory"
                    onClick={() => void openInventory(detail)}>
                    View Inventory
                  </Button>
                  <Button type="primary" ghost icon={<WhatsAppOutlined />} data-testid="rm-detail-wa"
                    onClick={() => openWaShare(buildShareInfoFromDetail(detail), detail.id)}>
                    Share on WhatsApp
                  </Button>
                </Space>
              </div>

              {/* Responsive info grid — each field fits on one line where the value permits */}
              <div className="rmr-detail-grid">
                <div className="rmr-detail-field">
                  <span className="rmr-detail-field-label">Receipt Date</span>
                  <span className="rmr-detail-field-value">{detail.receiptDate ? dayjs(detail.receiptDate).format('DD-MMM-YYYY') : '-'}</span>
                </div>
                <div className="rmr-detail-field">
                  <span className="rmr-detail-field-label">Division</span>
                  <span className="rmr-detail-field-value">{detail.division?.name || '-'}</span>
                </div>
                <div className="rmr-detail-field">
                  <span className="rmr-detail-field-label">Section</span>
                  <span className="rmr-detail-field-value">{detail.section?.name || '-'}</span>
                </div>
                <div className="rmr-detail-field">
                  <span className="rmr-detail-field-label">Department</span>
                  <span className="rmr-detail-field-value">{detail.department?.name || '-'}</span>
                </div>
                <div className="rmr-detail-field">
                  <span className="rmr-detail-field-label">Warehouse</span>
                  <span className="rmr-detail-field-value">{detail.warehouse?.name || '-'}</span>
                </div>
                {(detail.reference || (detail as any).poCode) ? (
                  <div className="rmr-detail-field">
                    <span className="rmr-detail-field-label">PO Number</span>
                    <span className="rmr-detail-field-value" style={{ fontWeight: 700, color: '#38bdf8' }}>{(detail as any).poCode || detail.reference}</span>
                  </div>
                ) : null}
                {detail.heatNumber ? (
                  <div className="rmr-detail-field">
                    <span className="rmr-detail-field-label">Heat Number</span>
                    <span className="rmr-detail-field-value" style={{ fontWeight: 700, color: '#f59e0b' }}>{detail.heatNumber}</span>
                  </div>
                ) : null}
              </div>

              {detail.remarks ? (
                <div className="rmr-detail-remarks">
                  <span className="rmr-detail-field-label">Remarks</span>
                  <div className="rmr-detail-remarks-text">{detail.remarks}</div>
                </div>
              ) : null}

              <Divider orientation="left" plain className="rmr-detail-divider">Items</Divider>
              <Table
                rowKey={(l) => l.id || `${l.lineNumber}-${l.item?.id}`}
                size="small" pagination={false} scroll={{ x: 720 }}
                className="rmr-detail-items-table"
                dataSource={detail.lines || []}
                columns={[
                  { title: '#', dataIndex: 'lineNumber', key: 'lineNumber', width: 44 },
                  {
                    title: 'Item', key: 'item', ellipsis: true,
                    render: (_, l) => (l.item ? (
                      <div
                        onClick={() => handleOpenLedger(l.item!.id, l.item!.itemCode, l.item!.name, detail?.warehouse?.id, detail?.warehouse?.name)}
                        style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                        title="Click to view complete stock movement history (Ledger)"
                      >
                        <span style={{ color: 'var(--theme-accent, #2563eb)', textDecoration: 'underline', fontWeight: 600 }}>
                          {l.item.itemCode}
                        </span>
                        <HistoryOutlined style={{ color: 'var(--theme-accent, #2563eb)', fontSize: 12 }} />
                        <span style={{ color: 'var(--theme-text, inherit)' }}>— {l.item.name}</span>
                      </div>
                    ) : '-'),
                  },
                  { title: 'UOM', key: 'uom', width: 72, render: (_, l) => l.uom?.code || '-' },
                  { title: 'Gate Pass Qty', dataIndex: 'gatePassQuantity', key: 'g', width: 120, align: 'right' as const, render: (v: unknown) => formatNumber(v, 2) },
                  { title: 'Received Qty', dataIndex: 'receivedQuantity', key: 'r', width: 120, align: 'right' as const, render: (v: unknown) => formatNumber(v, 2) },
                  { title: 'Difference', dataIndex: 'difference', key: 'd', width: 120, align: 'right' as const, render: (v: unknown) => (<span style={{ color: Number(v || 0) !== 0 ? 'var(--theme-warning, #d48806)' : undefined }}>{formatNumber(v, 2)}</span>) },
                ]}
              />
              <div className="rmr-detail-totals">
                <div className="rmr-detail-total-card">
                  <span className="rmr-detail-field-label">Gate Pass Total</span>
                  <span className="rmr-detail-total-value">{formatNumber(detail.gatePassTotal, 2)}</span>
                </div>
                <div className="rmr-detail-total-card rmr-detail-total-card--received">
                  <span className="rmr-detail-field-label">Received Total</span>
                  <span className="rmr-detail-total-value" style={{ color: 'var(--theme-success, #52c41a)' }}>{formatNumber(detail.receivedTotal, 2)}</span>
                </div>
                <div className="rmr-detail-total-card rmr-detail-total-card--diff">
                  <span className="rmr-detail-field-label">Difference</span>
                  <span className="rmr-detail-total-value" style={{ color: Number(detail.differenceTotal) !== 0 ? 'var(--theme-warning, #d48806)' : undefined }}>{formatNumber(detail.differenceTotal, 2)}</span>
                </div>
              </div>

              <Divider orientation="left" plain className="rmr-detail-divider">Documents &amp; Photos</Divider>
              {(detail.documents || []).length > 0 ? (
                <div className="rmr-detail-docs">
                  <div className="rmr-pending-list">
                    {detail.documents!.map((doc) => {
                      const resolvedUrl = resolveFileUrl(doc.fileUrl);
                      return doc.kind === 'PHOTO' ? (
                        <div key={doc.id} className="rmr-pending-photo" data-testid="rm-detail-photo">
                          <img
                            src={resolvedUrl}
                            alt={doc.fileName}
                            className="rmr-preview-thumb-lg"
                            onClick={() => window.open(resolvedUrl, '_blank', 'noopener,noreferrer')}
                            onError={(e) => {
                              const target = e.currentTarget;
                              target.onerror = null;
                              target.src = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="120" height="92" viewBox="0 0 120 92" fill="%23f1f5f9"><rect width="120" height="92" rx="8" fill="%23f1f5f9"/><path d="M40 55l9-11 6 7 11-14 14 18H40z" fill="%2394a3b8"/><circle cx="49" cy="33" r="4" fill="%2394a3b8"/><text x="60" y="78" font-size="10" fill="%2364748b" text-anchor="middle" font-family="sans-serif">Preview unavailable</text></svg>';
                            }}
                          />
                          <div className="rmr-pending-meta">
                            <a href={resolvedUrl} target="_blank" rel="noopener noreferrer" className="rmr-pending-link" title={doc.fileName}>{doc.fileName}</a>
                            <span className="rmr-pending-size">{doc.fileSize ? formatBytes(doc.fileSize) : ''}</span>
                          </div>
                        </div>
                      ) : (
                        <div key={doc.id} className="rmr-pending-attach" data-testid="rm-detail-attachment">
                          <PaperClipOutlined />
                          <a href={resolvedUrl} target="_blank" rel="noopener noreferrer" className="rmr-pending-link" title={doc.fileName}>{doc.fileName}</a>
                          <span className="rmr-pending-size">{doc.fileSize ? formatBytes(doc.fileSize) : ''}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>No photos or attachments.</Text>
              )}

              {(detail.ledgerEntries || []).length > 0 ? (
                <>
                  <Divider orientation="left" plain className="rmr-detail-divider">Stock Ledger Postings</Divider>
                  <Table
                    rowKey="id" size="small" pagination={false}
                    className="rmr-detail-items-table"
                    dataSource={detail.ledgerEntries || []}
                    columns={[
                      { title: 'Date', dataIndex: 'transactionDate', key: 'd', render: (v: string) => (v ? dayjs(v).format('DD-MMM-YYYY') : '-') },
                      { title: 'Type', dataIndex: 'transactionType', key: 't', render: (v: string) => <Tag color="blue">{v}</Tag> },
                      { title: 'Direction', dataIndex: 'direction', key: 'dir', render: (v: string) => <span style={{ color: v === 'IN' ? 'var(--theme-success, #52c41a)' : 'var(--theme-danger, #ff4d4f)', fontWeight: 600 }}>{v}</span> },
                      { title: 'Quantity', dataIndex: 'quantity', key: 'q', align: 'right' as const, render: (v: unknown) => formatNumber(v, 2) },
                    ]}
                  />
                </>
              ) : (
                <div style={{ marginTop: 8 }}>
                  <Alert type="warning" showIcon icon={<WarningOutlined />} message="No stock was posted — all lines have zero received quantity." />
                </div>
              )}
            </>
          ) : null}
        </div>
      </Modal>

      {/* RMR-01-C: Inventory Status popup (read-only) */}
      <Modal
        title={null}
        open={inventoryOpen}
        onCancel={() => setInventoryOpen(false)}
        footer={null}
        maskClosable={false}
        centered
        width={1120}
        destroyOnHidden
        className="rmr-inventory-modal"
        closeIcon={<CloseOutlined />}
      >
        <div className="rmr-detail-body" data-testid="rm-inventory-body">
          <div className="rmr-inventory-head">
            <div className="rmr-detail-title"><span className="rmr-detail-title-icon"><DatabaseOutlined /></span>Inventory Status</div>
            {inventoryData ? (
              <div className="rmr-detail-codes">
                <span className="rmr-detail-code-chip">
                  <span className="rmr-detail-code-label">Receipt</span>
                  <strong data-testid="rm-inventory-receipt">{inventoryData.receiptCode}</strong>
                </span>
                {inventoryData.warehouse ? (
                  <span className="rmr-detail-code-chip">
                    <span className="rmr-detail-code-label">Warehouse</span>
                    <strong>{inventoryData.warehouse.name}</strong>
                  </span>
                ) : null}
                {inventoryData.receiptDate ? (
                  <span className="rmr-detail-code-chip">
                    <span className="rmr-detail-code-label">Receipt Date</span>
                    <strong>{dayjs(inventoryData.receiptDate).format('DD-MMM-YYYY')}</strong>
                  </span>
                ) : null}
                <Tag color="green">{inventoryData.status}</Tag>
              </div>
            ) : null}
          </div>

          <div className="rmr-inventory-caption" style={{ marginBottom: 8 }}>
            Inventory movement and live balance verification for items received in <strong>{inventoryData?.receiptCode ?? ''}</strong>
          </div>

          {/* STOCK FLOW AUDIT BANNER */}
          <div style={{
            background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.07) 0%, rgba(59, 130, 246, 0.05) 100%)',
            border: '1px solid rgba(16, 185, 129, 0.28)',
            borderRadius: 8,
            padding: '8px 14px',
            marginBottom: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}>
            <div style={{ fontSize: 12, color: 'var(--theme-text, #1e293b)' }}>
              <strong>Stock Ledger Flow:</strong> Stock Before Receipt ➔ Received (+) ➔ Balance After Receipt (= Current On Hand)
            </div>
            <Tag color="cyan" style={{ margin: 0, fontWeight: 700 }}>
              Warehouse: {inventoryData?.warehouse?.name || 'All'}
            </Tag>
          </div>

          {inventoryLoading ? (
            <Alert type="info" showIcon message="Loading inventory status..." data-testid="rm-inventory-loading" />
          ) : inventoryError ? (
            <Alert
              type="error" showIcon message={inventoryError} data-testid="rm-inventory-error"
              action={<Button size="small" danger type="primary" data-testid="rm-inventory-retry" onClick={() => detail && void openInventory(detail)}>Retry</Button>}
            />
          ) : inventoryData && inventoryData.items.length === 0 ? (
            <Alert type="info" showIcon message="This receipt has no item lines." data-testid="rm-inventory-empty" />
          ) : inventoryData ? (
            <Table
              rowKey={(r) => `${r.lineNumber}-${r.item?.id ?? 'x'}`}
              size="small"
              pagination={false}
              scroll={{ x: 1180 }}
              className="rmr-detail-items-table"
              dataSource={inventoryData.items}
              columns={[
                { title: '#', dataIndex: 'lineNumber', key: 'lineNumber', width: 44 },
                { title: 'Item', key: 'item', width: 230, render: (_: unknown, r: ReceiptInventoryRow) => {
                    const it = r.item;
                    return (
                      <div className="rmr-inventory-item">
                        {it ? (
                          <div
                            onClick={() => handleOpenLedger(
                              it.id,
                              it.itemCode,
                              it.name,
                              inventoryData?.warehouse?.id,
                              inventoryData?.warehouse?.name,
                            )}
                            style={{ cursor: 'pointer' }}
                            title="Click to view complete stock movement history (Ledger)"
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span className="rmr-inventory-item-code" style={{ color: 'var(--theme-accent, #2563eb)', textDecoration: 'underline', fontWeight: 700 }}>
                                {it.itemCode}
                              </span>
                              <HistoryOutlined style={{ color: 'var(--theme-accent, #2563eb)', fontSize: 13 }} />
                            </div>
                            <span className="rmr-inventory-item-name">{it.name}</span>
                          </div>
                        ) : <Text type="secondary">—</Text>}
                      </div>
                    );
                  },
                },
                { title: 'UOM', key: 'uom', width: 70, render: (_: unknown, r: ReceiptInventoryRow) => r.uom?.code || '-' },
                {
                  title: 'Stock Before Receipt',
                  key: 'prevStock',
                  align: 'right' as const,
                  width: 155,
                  render: (_: unknown, r: ReceiptInventoryRow) => {
                    if (!r.balance || !r.balance.exists) return <Text type="secondary">—</Text>;
                    const prev = r.balance.previousOnHand != null
                      ? r.balance.previousOnHand
                      : Math.max(0, Number(r.balance.onHand || 0) - Number(r.receivedQuantity || 0));
                    return (
                      <span style={{ fontFamily: 'JetBrains Mono, Consolas, monospace', color: 'var(--theme-text-secondary, #64748b)', fontWeight: 600 }}>
                        {formatNumber(prev, 2)}
                      </span>
                    );
                  },
                },
                {
                  title: 'Received in This Receipt',
                  key: 'receivedQty',
                  align: 'right' as const,
                  width: 165,
                  render: (_: unknown, r: ReceiptInventoryRow) => (
                    <span className="rmr-inventory-received" style={{ color: 'var(--theme-success, #059669)', fontWeight: 700, fontFamily: 'JetBrains Mono, Consolas, monospace' }}>
                      +{formatNumber(r.receivedQuantity, 2)}
                    </span>
                  ),
                },
                {
                  title: 'Current On Hand',
                  key: 'onHand',
                  align: 'right' as const,
                  width: 150,
                  render: (_: unknown, r: ReceiptInventoryRow) => {
                    if (!r.balance) return <Text type="secondary">—</Text>;
                    if (!r.balance.exists) return <Tag color="default" data-testid="rm-inventory-missing">No balance record found.</Tag>;
                    return (
                      <strong style={{ color: '#059669', fontSize: 13, fontFamily: 'JetBrains Mono, Consolas, monospace' }}>
                        ={formatNumber(r.balance.onHand, 2)}
                      </strong>
                    );
                  },
                },
                {
                  title: 'Reserved',
                  key: 'reserved',
                  align: 'right' as const,
                  width: 100,
                  render: (_: unknown, r: ReceiptInventoryRow) => {
                    if (!r.balance?.exists) return <Text type="secondary">—</Text>;
                    return formatNumber(r.balance.reserved, 2);
                  },
                },
                {
                  title: 'Available',
                  key: 'available',
                  align: 'right' as const,
                  width: 120,
                  render: (_: unknown, r: ReceiptInventoryRow) => {
                    if (!r.balance?.exists) return <Text type="secondary">—</Text>;
                    return <strong style={{ color: '#2563eb' }}>{formatNumber(r.balance.available, 2)}</strong>;
                  },
                },
                { title: 'Last Updated', key: 'lastUpdated', width: 110, render: (_: unknown, r: ReceiptInventoryRow) => r.balance?.lastUpdatedAt ? dayjs(r.balance.lastUpdatedAt).format('DD-MMM-YYYY') : '-' },
              ]}
            />
          ) : null}
        </div>
      </Modal>

      {/* Item Stock Movement History / Ledger Drill-down Modal */}
      <ItemStockLedgerModal
        open={ledgerModalOpen}
        itemId={ledgerItem?.id || null}
        itemCode={ledgerItem?.itemCode}
        itemName={ledgerItem?.name}
        warehouseId={ledgerWarehouse?.id}
        warehouseName={ledgerWarehouse?.name}
        onClose={() => setLedgerModalOpen(false)}
      />

      {/* ─────────────────────────────────────────────────────────────────────
          WHATSAPP EXECUTIVE RECEIVING SUMMARY MODAL
          ───────────────────────────────────────────────────────────────────── */}
      <Modal
        title={
          <Space>
            <WhatsAppOutlined style={{ color: '#25d366', fontSize: 18 }} />
            <span>Share Receiving Summary via WhatsApp</span>
          </Space>
        }
        open={whatsAppModalOpen}
        onCancel={() => setWhatsAppModalOpen(false)}
        footer={[
          <Button key="close" onClick={() => setWhatsAppModalOpen(false)}>
            Close
          </Button>,
          <Button
            key="copy"
            icon={summaryWaCopied ? <CheckOutlined /> : <CopyOutlined />}
            type={summaryWaCopied ? 'primary' : 'default'}
            style={
              summaryWaCopied
                ? { background: '#52c41a', borderColor: '#52c41a', color: '#fff', fontWeight: 600 }
                : undefined
            }
            onClick={handleCopyWhatsAppMessage}
          >
            {summaryWaCopied ? 'Copied to Clipboard!' : 'Copy Summary'}
          </Button>,
          <Button
            key="send"
            type="primary"
            icon={<WhatsAppOutlined />}
            style={{ backgroundColor: '#25d366', borderColor: '#25d366' }}
            onClick={handleSendWhatsApp}
          >
            Open WhatsApp
          </Button>,
        ]}
        width={600}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Segmented
            block
            value={whatsAppTab}
            onChange={(v) => setWhatsAppTab(v as 'gatePass' | 'itemWise' | 'itemBalance')}
            options={[
              { value: 'gatePass', label: 'Gate Pass Overview' },
              { value: 'itemWise', label: 'Item Breakdown' },
              { value: 'itemBalance', label: 'Item & Balance Only' },
            ]}
          />
          {summaryWaCopied && (
            <Alert
              type="success"
              showIcon
              message="Executive summary copied to clipboard! You can paste (Ctrl+V) directly into WhatsApp."
              style={{ fontSize: 13 }}
            />
          )}
          <div>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
              Recipient Phone Number (Optional with country code, e.g. 923001234567):
            </Text>
            <Input
              placeholder="e.g. 03001234567 or 923001234567"
              value={whatsAppPhone}
              onChange={(e) => setWhatsAppPhone(e.target.value)}
              allowClear
            />
          </div>
          <div>
            <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
              Executive Summary Preview:
            </Text>
            <Input.TextArea
              rows={12}
              value={whatsAppSummaryText}
              readOnly
              style={{
                fontFamily: 'monospace, var(--theme-font-mono, sans-serif)',
                fontSize: 12,
                background: isDark ? 'rgba(0,0,0,0.2)' : '#f8fafc',
              }}
            />
          </div>
        </div>
      </Modal>

      {/* ─────────────────────────────────────────────────────────────────────
          PURCHASE ORDER FULFILLMENT & MATERIAL HISTORY MODAL
          ───────────────────────────────────────────────────────────────────── */}
      <Modal
        title={
          <Space>
            <HistoryOutlined style={{ color: '#0d9488', fontSize: 18 }} />
            <span>Purchase Order Fulfillment & Material History</span>
          </Space>
        }
        open={poModalVisible}
        onCancel={() => setPoModalVisible(false)}
        footer={[
          <Button key="close" type="primary" onClick={() => setPoModalVisible(false)}>
            Close
          </Button>,
        ]}
        width={850}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Space align="center">
              <Text strong style={{ fontSize: 13 }}>Select Purchase Order:</Text>
              <Select
                style={{ minWidth: 260 }}
                placeholder="Select Purchase Order"
                value={poModalPoId}
                onChange={handleSelectPoInModal}
                options={refData?.productionOrders?.map((p) => ({
                  value: p.id,
                  label: `${p.po_code || p.order_number || 'PO'} ${p.status ? `(${p.status})` : ''}`,
                }))}
                showSearch
                optionFilterProp="label"
              />
            </Space>
            {poModalData?.po && (
              <Tag color="cyan" style={{ fontSize: 12, padding: '2px 8px' }}>
                Order Date: {poModalData.po.order_date ? dayjs(poModalData.po.order_date).format('DD-MMM-YYYY') : '-'}
              </Tag>
            )}
          </div>

          {poModalLoading ? (
            <div style={{ textAlign: 'center', padding: '40px 0' }}>
              <Spin tip="Loading Purchase Order fulfillment details..." />
            </div>
          ) : poModalData ? (
            <div>
              {/* Header Info Banner */}
              <div
                style={{
                  background: isDark ? 'rgba(13, 148, 136, 0.1)' : '#f0fdfa',
                  border: isDark ? '1px solid rgba(13, 148, 136, 0.3)' : '1px solid #ccfbf1',
                  borderRadius: 6,
                  padding: '10px 14px',
                  marginBottom: 14,
                }}
              >
                <Row gutter={[12, 8]}>
                  <Col xs={12} sm={6}>
                    <Text type="secondary" style={{ fontSize: 11 }}>PO NUMBER</Text>
                    <div style={{ fontWeight: 700, fontSize: 14, color: '#0d9488' }}>
                      {poModalData.po.po_code}
                    </div>
                  </Col>
                  <Col xs={12} sm={6}>
                    <Text type="secondary" style={{ fontSize: 11 }}>SUPPLIER</Text>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {poModalData.po.supplier_name || 'Standard Supplier'}
                    </div>
                  </Col>
                  <Col xs={12} sm={6}>
                    <Text type="secondary" style={{ fontSize: 11 }}>STORE / WAREHOUSE</Text>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {poModalData.po.warehouse_name || 'Raw Material Store'}
                    </div>
                  </Col>
                  <Col xs={12} sm={6}>
                    <Text type="secondary" style={{ fontSize: 11 }}>PO STATUS</Text>
                    <div>
                      <Tag color={poModalData.po.status === 'CONFIRMED' ? 'success' : 'processing'}>
                        {poModalData.po.status || 'ACTIVE'}
                      </Tag>
                    </div>
                  </Col>
                </Row>
              </div>

              {/* Items Ordered vs Received Table */}
              <Table
                size="small"
                pagination={false}
                rowKey="poLineId"
                dataSource={poModalData.items || []}
                columns={[
                  {
                    title: 'Item Code',
                    dataIndex: 'itemCode',
                    key: 'itemCode',
                    width: 120,
                    render: (c) => <span style={{ fontWeight: 700, fontFamily: 'monospace' }}>{c}</span>,
                  },
                  {
                    title: 'Material Description',
                    dataIndex: 'itemName',
                    key: 'itemName',
                  },
                  {
                    title: 'Ordered Qty',
                    dataIndex: 'orderedQty',
                    key: 'orderedQty',
                    align: 'right' as const,
                    width: 110,
                    render: (v, r) => (
                      <span style={{ fontWeight: 600 }}>
                        {formatNumber(v, 2)} {r.uomCode}
                      </span>
                    ),
                  },
                  {
                    title: 'Received',
                    dataIndex: 'receivedQty',
                    key: 'receivedQty',
                    align: 'right' as const,
                    width: 110,
                    render: (v, r) => (
                      <span style={{ fontWeight: 700, color: '#16a34a' }}>
                        {formatNumber(v, 2)} {r.uomCode}
                      </span>
                    ),
                  },
                  {
                    title: 'Balance Left',
                    dataIndex: 'remainingQty',
                    key: 'remainingQty',
                    align: 'right' as const,
                    width: 110,
                    render: (v, r) => {
                      const bal = Number(v);
                      return (
                        <span style={{ fontWeight: 700, color: bal <= 0 ? '#16a34a' : '#d97706' }}>
                          {bal <= 0 ? '0.00' : formatNumber(bal, 2)} {r.uomCode}
                        </span>
                      );
                    },
                  },
                  {
                    title: 'Fulfillment %',
                    key: 'percent',
                    width: 130,
                    render: (_, r) => (
                      <Progress
                        percent={r.percent}
                        size="small"
                        status={r.remainingQty <= 0 ? 'success' : 'active'}
                      />
                    ),
                  },
                ]}
              />
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: '30px 0', color: token.colorTextSecondary }}>
              No Purchase Order selected or no items found for this order.
            </div>
          )}
        </div>
      </Modal>

      {/* ─────────────────────────────────────────────────────────────────────
          RAW MATERIAL RETURNS AUDIT MODAL
          ───────────────────────────────────────────────────────────────────── */}
      <Modal
        title={
          <Space>
            <RollbackOutlined style={{ color: '#d97706', fontSize: 18 }} />
            <span style={{ fontWeight: 700 }}>
              Raw Material Returns History ({returnsSummary.returnsCount} Records)
            </span>
          </Space>
        }
        open={returnsModalOpen}
        onCancel={() => setReturnsModalOpen(false)}
        footer={[
          <Button key="close" type="primary" onClick={() => setReturnsModalOpen(false)}>
            Close
          </Button>,
        ]}
        width={900}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Alert
            type="info"
            showIcon
            message="Material returns are deducted from gross received material to compute the net in-hand inventory balance."
          />
          <Table
            dataSource={returnsSummary.returnsList}
            rowKey="id"
            size="small"
            pagination={{ pageSize: 8, showSizeChanger: false }}
            columns={[
              {
                title: 'Return Code',
                dataIndex: 'returnCode',
                key: 'returnCode',
                render: (v) => <Tag color="orange" style={{ fontWeight: 600 }}>{v}</Tag>,
              },
              {
                title: 'Return Date',
                dataIndex: 'returnDate',
                key: 'returnDate',
                render: (d) => (d ? dayjs(d).format('DD-MMM-YYYY') : '—'),
              },
              {
                title: 'Warehouse',
                dataIndex: 'warehouse',
                key: 'warehouse',
                render: (w) => w?.name || '—',
              },
              {
                title: 'Ref Gate Pass',
                dataIndex: 'referenceReceipt',
                key: 'referenceReceipt',
                render: (r, row: any) => r?.receiptCode || row.sourceNo || '—',
              },
              {
                title: 'Returned Qty (KG)',
                dataIndex: 'quantityTotal',
                key: 'quantityTotal',
                align: 'right' as const,
                render: (q) => (
                  <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#d97706' }}>
                    {formatNumber(q || 0, 2)} KG
                  </span>
                ),
              },
              {
                title: 'Reason',
                dataIndex: 'reason',
                key: 'reason',
                render: (r) => r || '—',
              },
            ]}
          />
        </div>
      </Modal>

    </div>
  </TabKeepAlive>
  );
};

export default RawMaterialReceiving;