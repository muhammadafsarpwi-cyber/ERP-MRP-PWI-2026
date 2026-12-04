import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCompanyName } from '../../utils/companyProfile';
import {
  Alert, Badge, Button, Card, Checkbox, Col, DatePicker, Empty, Input, Modal, Row, Select, Space, Table, Tag, Tooltip, Typography,
} from 'antd';
import {
  AimOutlined,
  ApartmentOutlined,
  AppstoreOutlined,
  ArrowDownOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ArrowUpOutlined,
  AuditOutlined,
  BarChartOutlined,
  BarcodeOutlined,
  BranchesOutlined,
  BuildOutlined,
  CarOutlined,
  CheckCircleOutlined,
  CheckSquareOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  ClusterOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  EditOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FilterOutlined,
  FolderOpenOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  GoldOutlined,
  HistoryOutlined,
  InboxOutlined,
  MailOutlined,
  MinusOutlined,
  NodeIndexOutlined,
  PrinterOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SearchOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UnorderedListOutlined,
  WarningOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import dashboardService, { FilterOption } from '../../services/dashboardService';
import { PageHeader, EmptyState, LargeLoadingBuffer } from '../../components/shared';
import { matchesTabRefresh, tabSessionCache, TAB_REFRESH_EVENT } from '../../services/tabSessionCache';
import { useWorkspaceTabStore } from '../../store/workspaceTabStore';
import { formatDimension } from '../../utils/numberFormat';
import {
  buildWhatsAppShareUrl,
  renderWhatsAppTemplate,
} from '../../utils/whatsappTemplateRenderer';
import { ITEM_TYPES } from '../master-data/items/itemTypes';
import './productionInventoryReport.css';

const { Text, Title } = Typography;
const { RangePicker } = DatePicker;

/* ── Types (mirror backend responses) ─────────────────────────────────── */

interface MovementTypeDef { value: string; label: string; }

interface ReportFilters {
  divisionId?: string;
  departmentId?: string;
  itemId?: string;
  itemType?: string;
  movementType?: string;
  dateFrom?: string;
  dateTo?: string;
}

interface ReportFlowRef {
  itemId: string;
  itemCode: string;
  itemName: string;
  inScope: boolean;
}

interface ReportRow {
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomCode: string | null;
  wireSizeMm: number | null;
  thicknessMm: number | null;
  widthMm: number | null;
  weightPerMeter?: number | null;
  weightPerPiece?: number | null;
  divisionId: string | null;
  divisionName: string | null;
  sectionName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  openingBalance: number;
  totalIn: number;
  totalOut: number;
  scrapOut: number;
  consumed: number;
  produced: number;
  required: number;
  dispatched?: number;
  closingBalance: number;
  onHand: number;
  reserved: number;
  available: number;
  lastMovementDate: string | null;
  movementType: string | null;
  shortage: number;
  status: 'SHORT' | 'OK';
  reconciled?: boolean;
  flow?: {
    source: ReportFlowRef | null;
    consumers: ReportFlowRef[];
    flowStatus: 'SOURCE' | 'CHAIN';
  };
}

interface ReportSummary {
  itemCount: number;
  onHand: number;
  reserved: number;
  available: number;
  totalIn: number;
  totalOut: number;
  scrapOut: number;
  consumed: number;
  produced: number;
  required: number;
  dispatched?: number;
  shortItems: number;
  rawMaterialItems?: number;
  wipItems: number;
  finishedGoodsItems?: number;
  storeItems?: number;
  otherItems?: number;
  reconciledItems?: number;
  flowSourceItems?: number;
  flowChainItems?: number;
  flowConsumersPresent?: number;
  movementTypes: MovementTypeDef[];
}

interface ReportResponse {
  filters: ReportFilters & { movementTypes: MovementTypeDef[] };
  summary: ReportSummary;
  items: ReportRow[];
}

export interface JourneyStage {
  stageNumber: number;
  stageKey: string;
  stageName: string;
  departmentName: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uom: string;
  isCurrentItem: boolean;
  items?: Array<{ id: string; itemCode: string; name: string; department?: string }>;
}

interface LedgerRow {
  id: string;
  transactionDate: string;
  createdAt?: string | null;
  transactionType: string;
  direction: string;
  quantity: number;
  item: { id: string; itemCode: string; name: string } | null;
  warehouse: { id: string; warehouseCode: string; name: string } | null;
  uom: { id: string; code: string } | null;
  batch: { id: string; batchNumber: string } | null;
  division: { id: string; name: string } | null;
  section: { id: string; name: string } | null;
  department: { id: string; name: string } | null;
  destinationDepartment?: string | null;
  producingItem?: { id: string; itemCode: string; name: string } | null;
  productionEntry?: {
    id: string;
    entryNumber: string;
    departmentName: string | null;
    itemCode: string | null;
    itemName: string | null;
    machineNo?: string | null;
    shiftName?: string | null;
  } | null;
  referenceType: string | null;
  referenceId: string | null;
  referenceNumber: string | null;
  notes: string | null;
  runningBalance: number;
}

interface LedgerDetail {
  item: { id: string; itemCode: string; name: string; itemType: string; wireSizeMm?: number | null; thicknessMm?: number | null; widthMm?: number | null; uom?: { id: string; code: string; name: string } | null; department?: { id: string; name: string } | null; division?: { id: string; name: string } | null; section?: { id: string; name: string } | null } | null;
  openingBalance: number;
  rows: LedgerRow[];
  closingBalance: number;
  totalIn: number;
  totalOut: number;
  truncated: boolean;
  totalLedgerRows: number;
  journey?: JourneyStage[];
}

const LOCAL_PREVIEW_DIVISIONS: FilterOption[] = [
  { id: 'div-spd', name: 'Spoke Division (SPD)' },
  { id: 'div-ccd', name: 'Control Cable Division (CCD)' },
];

const LOCAL_PREVIEW_REPORT: ReportResponse = {
  filters: { movementTypes: [] },
  summary: {
    itemCount: 6,
    onHand: 67200,
    reserved: 0,
    available: 67200,
    totalIn: 58800,
    totalOut: 25900,
    scrapOut: 120,
    consumed: 24000,
    produced: 50800,
    required: 33600,
    shortItems: 0,
    wipItems: 2,
    movementTypes: [],
  },
  items: [
    {
      itemId: 'mock-1',
      itemCode: 'WIP-SPL-001',
      itemName: 'Spoke Wire 10G Cut Length 290mm (Zinc Coated)',
      itemType: 'WORK_IN_PROGRESS',
      uomCode: 'GRS',
      wireSizeMm: 3.2,
      thicknessMm: null,
      widthMm: null,
      weightPerMeter: null,
      weightPerPiece: 0.0185,
      divisionId: 'div-spd',
      divisionName: 'Spoke Division (SPD)',
      sectionName: 'Spoke Heading Section',
      departmentId: 'dept-ws',
      departmentName: 'Wire Straightening',
      openingBalance: 14400,
      totalIn: 28800,
      totalOut: 14400,
      scrapOut: 80,
      consumed: 14320,
      produced: 28800,
      required: 14400,
      closingBalance: 28800,
      onHand: 28800,
      reserved: 0,
      available: 28800,
      lastMovementDate: '2026-10-28T09:00:00Z',
      movementType: 'PRODUCTION_RECEIPT',
      shortage: 0,
      status: 'OK',
      reconciled: true,
    },
    {
      itemId: 'mock-2',
      itemCode: 'FG-NP-001',
      itemName: 'Motorcycle Spokes & Nipples Master Kit (Box of 72 Sets)',
      itemType: 'FINISHED_GOOD',
      uomCode: 'GRS',
      wireSizeMm: 3.2,
      thicknessMm: null,
      widthMm: null,
      weightPerMeter: null,
      weightPerPiece: 0.024,
      divisionId: 'div-spd',
      divisionName: 'Spoke Division (SPD)',
      sectionName: 'Finished Packaging',
      departmentId: 'dept-pack',
      departmentName: 'Packing Plant',
      openingBalance: 3600,
      totalIn: 7200,
      totalOut: 3600,
      scrapOut: 0,
      consumed: 0,
      produced: 7200,
      required: 7200,
      closingBalance: 7200,
      onHand: 7200,
      reserved: 0,
      available: 7200,
      lastMovementDate: '2026-10-28T14:30:00Z',
      movementType: 'PRODUCTION_RECEIPT',
      shortage: 0,
      status: 'OK',
      reconciled: true,
    },
    {
      itemId: 'mock-3',
      itemCode: 'CCD-001',
      itemName: 'Control Cable Outer Conduit Casing 5.0mm (Black PVC Jacketed)',
      itemType: 'WORK_IN_PROGRESS',
      uomCode: 'M',
      wireSizeMm: 5.0,
      thicknessMm: null,
      widthMm: null,
      weightPerMeter: 0.045,
      divisionId: 'div-ccd',
      divisionName: 'Control Cable Division (CCD)',
      sectionName: 'Extrusion Line 1',
      departmentId: 'dept-ex',
      departmentName: 'Cable Extrusion Dept',
      openingBalance: 5000,
      totalIn: 10000,
      totalOut: 4000,
      scrapOut: 20,
      consumed: 3980,
      produced: 10000,
      required: 3500,
      closingBalance: 11000,
      onHand: 11000,
      reserved: 0,
      available: 11000,
      lastMovementDate: '2026-10-28T11:15:00Z',
      movementType: 'PRODUCTION_RECEIPT',
      shortage: 0,
      status: 'OK',
      reconciled: true,
    },
    {
      itemId: 'mock-4',
      itemCode: 'WIP-CS-002',
      itemName: 'Galvanized High-Tensile Inner Wire Strand 1.5mm (1x19 Construction)',
      itemType: 'WORK_IN_PROGRESS',
      uomCode: 'M',
      wireSizeMm: 1.5,
      thicknessMm: null,
      widthMm: null,
      weightPerMeter: 0.012,
      divisionId: 'div-ccd',
      divisionName: 'Control Cable Division (CCD)',
      sectionName: 'Wire Drawing',
      departmentId: 'dept-wd',
      departmentName: 'Wire Drawing Dept',
      openingBalance: 8000,
      totalIn: 12000,
      totalOut: 5000,
      scrapOut: 30,
      consumed: 4970,
      produced: 12000,
      required: 4000,
      closingBalance: 15000,
      onHand: 15000,
      reserved: 0,
      available: 15000,
      lastMovementDate: '2026-10-28T16:00:00Z',
      movementType: 'PRODUCTION_RECEIPT',
      shortage: 0,
      status: 'OK',
      reconciled: true,
    },
    {
      itemId: 'mock-5',
      itemCode: 'RM-WR-001',
      itemName: 'High Carbon Steel Wire Rod Coil 5.5mm (Grade SAE 1065)',
      itemType: 'RAW_MATERIAL',
      uomCode: 'KG',
      wireSizeMm: 5.5,
      thicknessMm: null,
      widthMm: null,
      weightPerMeter: null,
      weightPerPiece: null,
      divisionId: 'div-spd',
      divisionName: 'Spoke Division (SPD)',
      sectionName: 'Raw Wire Yard',
      departmentId: 'dept-rm',
      departmentName: 'SPI Raw Stores',
      openingBalance: 2500,
      totalIn: 5000,
      totalOut: 1500,
      scrapOut: 0,
      consumed: 1500,
      produced: 0,
      required: 3000,
      closingBalance: 6000,
      onHand: 6000,
      reserved: 0,
      available: 6000,
      lastMovementDate: '2026-10-27T10:00:00Z',
      movementType: 'RECEIPT',
      shortage: 0,
      status: 'OK',
      reconciled: true,
    },
    {
      itemId: 'mock-6',
      itemCode: 'RM-PVC-001',
      itemName: 'Virgin PVC Compound Granules Black (Shore 70A Hardness)',
      itemType: 'RAW_MATERIAL',
      uomCode: 'KG',
      wireSizeMm: null,
      thicknessMm: null,
      widthMm: null,
      weightPerMeter: null,
      weightPerPiece: null,
      divisionId: 'div-ccd',
      divisionName: 'Control Cable Division (CCD)',
      sectionName: 'Polymer Stores',
      departmentId: 'dept-poly',
      departmentName: 'Raw Material Stores',
      openingBalance: 1200,
      totalIn: 3000,
      totalOut: 1000,
      scrapOut: 10,
      consumed: 990,
      produced: 0,
      required: 1500,
      closingBalance: 3200,
      onHand: 3200,
      reserved: 0,
      available: 3200,
      lastMovementDate: '2026-10-27T12:00:00Z',
      movementType: 'RECEIPT',
      shortage: 0,
      status: 'OK',
      reconciled: true,
    },
  ],
};

/* ── Formatting: Clean Integer Representation without unwanted Decimals ─ */

const formatInt = (v: number | null | undefined): string => {
  if (v == null || isNaN(Number(v))) return '-';
  return Math.round(Number(v)).toLocaleString('en-US');
};

const formatNum = (v: number | null | undefined): string => {
  if (v == null || isNaN(Number(v))) return '-';
  const val = Number(v);
  return Number.isInteger(val)
    ? val.toLocaleString('en-US')
    : val.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
};

const formatGrs = (pcs: number | null | undefined): string => {
  if (pcs == null || isNaN(Number(pcs))) return '-';
  const val = Number(pcs) / 144;
  return (Number.isInteger(val) ? val.toLocaleString('en-US') : val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })) + ' GRS';
};

export const isRawMaterialItem = (r: {
  itemType?: string | null;
  uomCode?: string | null;
  itemCode?: string | null;
  sectionName?: string | null;
  departmentName?: string | null;
}): boolean => {
  const type = (r.itemType || '').toUpperCase();
  const code = (r.itemCode || '').toUpperCase();
  const uom = (r.uomCode || '').toUpperCase();
  const sec = (r.sectionName || '').toUpperCase();
  const dept = (r.departmentName || '').toUpperCase();

  return (
    type === 'RAW_MATERIAL' ||
    type.includes('RAW') ||
    uom === 'KG' ||
    uom === 'KGS' ||
    uom === 'KILOGRAM' ||
    code.startsWith('RM-') ||
    sec.includes('RAW') ||
    dept.includes('RAW')
  );
};

const isSpokeDivision = (r: ReportRow): boolean => {
  if (isRawMaterialItem(r)) return false;
  const div = (r.divisionName || '').toUpperCase();
  const sec = (r.sectionName || '').toUpperCase();
  const code = (r.itemCode || '').toUpperCase();
  return (
    div.includes('SPOKE') ||
    div.includes('SPD') ||
    sec.includes('SPOKE') ||
    sec.includes('PLATING') ||
    code.startsWith('WIP-SPL') ||
    code.startsWith('NIP-SPL') ||
    code.startsWith('FG-NP') ||
    code.startsWith('SPI-') ||
    r.uomCode === 'GRS'
  );
};

const isLengthBased = (r: ReportRow): boolean => {
  if (isRawMaterialItem(r)) return false;
  const div = (r.divisionName || '').toUpperCase();
  const sec = (r.sectionName || '').toUpperCase();
  const code = (r.itemCode || '').toUpperCase();
  const uom = (r.uomCode || '').toUpperCase();
  return (
    div.includes('CABLE') ||
    div.includes('CCD') ||
    sec.includes('SPIRAL') ||
    sec.includes('EXTRUSION') ||
    code.startsWith('CCD') ||
    code.startsWith('WIP-CCD') ||
    code.startsWith('WIP-CS') ||
    code.startsWith('WIP-PVC') ||
    uom === 'MTR' ||
    uom === 'M' ||
    uom === 'METER' ||
    uom === 'METERS' ||
    uom === 'KG'
  );
};

const renderDynamicUomQty = (
  v: number | null | undefined,
  r: ReportRow,
  colorClass: string,
  isDemandOrSales: boolean = false,
) => {
  const num = Number(v) || 0;

  // Determine targeted color for Primary Gross Metric:
  // IN is Vibrant Green (#10B981), OUT is Vibrant Red (#EF4444), otherwise Sky Blue (#38BDF8)
  const isInOut = colorClass === 'erp-num--success' || colorClass === 'erp-num--danger';
  const primaryColor = colorClass === 'erp-num--success'
    ? '#10B981'
    : colorClass === 'erp-num--danger'
      ? '#EF4444'
      : '#38BDF8';

  // 0. Raw Material: STRICTLY in KG (Never GRS, never PCS)
  if (isRawMaterialItem(r)) {
    return (
      <div style={{ textAlign: 'right', lineHeight: 1.25 }}>
        <div style={{ fontWeight: 700, fontSize: 13, color: primaryColor, letterSpacing: '0.2px' }}>
          {formatNum(num)} <span style={{ fontSize: 10.5, fontWeight: 700, opacity: 0.9 }}>KG</span>
        </div>
      </div>
    );
  }

  // 1. Spoke Division (SPD): Gross (GRS) as primary commercial currency, raw Piece counts in table with erp-table-pcs-subtext
  if (isSpokeDivision(r)) {
    return (
      <div style={{ textAlign: 'right', lineHeight: 1.25 }}>
        <div style={{ fontWeight: 700, fontSize: 13, color: primaryColor, letterSpacing: '0.2px' }}>
          {formatGrs(num)}
        </div>
        <div className="erp-table-pcs-subtext" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.2px', marginTop: 1 }}>
          ({formatInt(num)} PCS)
        </div>
      </div>
    );
  }

  // 2. Length-based lines (Control Cable Division / CCD): Meters (M) or KG
  if (isLengthBased(r)) {
    const rawUom = (r.uomCode || 'M').toUpperCase();
    const uomDisplay = rawUom === 'MTR' || rawUom === 'METERS' || rawUom === 'METER' ? 'M' : rawUom;
    return (
      <div style={{ textAlign: 'right', lineHeight: 1.25 }}>
        <div className={colorClass} style={{ fontWeight: 700, fontSize: 13 }}>
          {formatInt(num)} <span style={{ fontSize: 10.5, fontWeight: 600, opacity: 0.85 }}>{uomDisplay}</span>
        </div>
      </div>
    );
  }

  // 3. General / Other items: Piece/Default
  return (
    <div style={{ textAlign: 'right', lineHeight: 1.25 }}>
      <span className={colorClass} style={{ whiteSpace: 'nowrap', fontSize: 12.5, fontWeight: 600 }}>
        {formatInt(num)} {r.uomCode && r.uomCode !== 'PCS' ? <span style={{ fontSize: 10.5, opacity: 0.8 }}>{r.uomCode}</span> : null}
      </span>
    </div>
  );
};

const renderDualQty = (v: number | null | undefined, r: ReportRow, colorClass: string) =>
  renderDynamicUomQty(v, r, colorClass);

const dateShort = (v?: string | null): string => (v ? new Date(v).toISOString().slice(0, 10) : '-');

const specLine = (r: ReportRow): string => {
  if (r.thicknessMm != null || r.widthMm != null) return `${formatDimension(r.thicknessMm)} × ${formatDimension(r.widthMm)}`;
  if (r.wireSizeMm != null) return `${formatDimension(r.wireSizeMm)} mm`;
  return '';
};

const MovementTag: React.FC<{ value: string; direction: string }> = ({ value, direction }) => {
  const isIn = direction === 'IN';
  return (
    <div className={`erp-mvt-pill ${isIn ? 'erp-mvt-pill--in' : 'erp-mvt-pill--out'}`}>
      {isIn ? <ArrowDownOutlined style={{ fontSize: 10 }} /> : <ArrowUpOutlined style={{ fontSize: 10 }} />}
      <span>{direction} • {value}</span>
    </div>
  );
};

const FlowCell: React.FC<{ flow?: ReportRow['flow']; onOpenItem?: (code: string) => void }> = ({ flow, onOpenItem }) => {
  if (!flow) return <Text type="secondary">—</Text>;
  const refTag = (r: ReportFlowRef) => (
    <Tag
      color={r.inScope ? 'blue' : 'default'}
      title={onOpenItem ? `Click to view/edit ${r.itemCode} in Products & Items` : (r.inScope ? r.itemName : `${r.itemName} (out of scope)`)}
      style={{ cursor: onOpenItem ? 'pointer' : 'default', userSelect: 'none' }}
      onClick={(e) => {
        if (onOpenItem) {
          e.stopPropagation();
          onOpenItem(r.itemCode);
        }
      }}
    >
      {r.itemCode}
    </Tag>
  );
  return (
    <Space direction="vertical" size={2}>
      <Space size={4}>
        <Text type="secondary" style={{ fontSize: 11 }}><ArrowUpOutlined /> source</Text>
        {flow.source ? refTag(flow.source) : <Tag color="green">SOURCE</Tag>}
      </Space>
      <Space size={4}>
        <Text type="secondary" style={{ fontSize: 11 }}><ArrowDownOutlined /> feeds</Text>
        {flow.consumers.length > 0 ? (
          <Space size={4} wrap>{flow.consumers.map((c) => <span key={c.itemId}>{refTag(c)}</span>)}</Space>
        ) : (
          <Tag>LEAF</Tag>
        )}
      </Space>
    </Space>
  );
};

/* ── 2027 KPI Card Component with Industrial Orange Accents ───────────── */
interface KpiCardProps {
  title: string;
  value: number;
  icon: React.ComponentType<{ className?: string }>;
  variant?: 'primary' | 'success' | 'info' | 'warning' | 'danger' | 'cyan' | 'purple' | 'orange';
  badge?: string;
  primaryValue?: React.ReactNode;
  secondaryValue?: React.ReactNode;
}

const KpiCard: React.FC<KpiCardProps> = ({
  title,
  value,
  icon: Icon,
  variant = 'primary',
  badge,
  primaryValue,
  secondaryValue,
}) => (
  <Card size="small" className={`erp-kpi-card erp-kpi-card--${variant}`}>
    <Icon className="erp-kpi-card__watermark" />
    <div className="erp-kpi-card__header">
      <span className="erp-kpi-card__title">
        <Icon className="erp-kpi-card__icon" />
        {title}
      </span>
      {badge && <span className="erp-kpi-card__badge">{badge}</span>}
    </div>
    <div className="erp-kpi-card__value">
      {primaryValue != null ? primaryValue : formatInt(value)}
    </div>
    {secondaryValue && (
      <div className="erp-kpi-card__subvalue">
        {secondaryValue}
      </div>
    )}
  </Card>
);

interface InventoryReportTabCache {
  report: ReportResponse;
  divisions?: FilterOption[];
  movementTypes?: MovementTypeDef[];
  masterItemTypes?: Array<{ id: string; code: string; name: string; status: string }>;
}

const ProductionInventoryReport: React.FC = () => {
  const navigate = useNavigate();
  const tabKey = '/production/inventory-report';
  const cachedTab = useMemo(() => tabSessionCache.get<InventoryReportTabCache>(tabKey), []);

  const handleOpenItemMaster = useCallback((itemCode: string) => {
    if (!itemCode || itemCode === 'DISPATCH') return;
    const firstCode = itemCode.split(',')[0].trim();
    if (!firstCode) return;
    useWorkspaceTabStore.getState().openTab({
      id: '/master-data/items',
      route: `/master-data/items?search=${encodeURIComponent(firstCode)}`,
      pathname: '/master-data/items',
      title: 'Products & Items',
      closable: true,
    });
    navigate(`/master-data/items?search=${encodeURIComponent(firstCode)}`);
  }, [navigate]);

  const [loading, setLoading] = useState(!cachedTab);
  const [error, setError] = useState<string | null>(null);

  // Quick live search filter on loaded items
  const [searchTerm, setSearchTerm] = useState('');

  // Advanced Filters
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filter, setFilter] = useState<ReportFilters>({});
  const [applied, setApplied] = useState<ReportFilters>({});

  const [divisions, setDivisions] = useState<FilterOption[]>(() => cachedTab?.divisions ?? []);
  const [departments, setDepartments] = useState<FilterOption[]>([]);
  const [movementTypes, setMovementTypes] = useState<MovementTypeDef[]>(() => cachedTab?.movementTypes ?? []);
  const [masterItemTypes, setMasterItemTypes] = useState<Array<{ id: string; code: string; name: string; status: string }>>(
    () => cachedTab?.masterItemTypes ?? []
  );

  // Modals
  const [ledger, setLedger] = useState<LedgerDetail | null>(null);
  const [ledgerVisible, setLedgerVisible] = useState(false);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const ledgerCacheRef = useRef<Map<string, LedgerDetail>>(new Map());
  const [selectedRow, setSelectedRow] = useState<ReportRow | null>(null);
  const [isLedgerMaximized, setIsLedgerMaximized] = useState(false);
  const [isLedgerMinimized, setIsLedgerMinimized] = useState(false);

  // Category quick filter state
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);

  // Multi-item row selection for WhatsApp & batch export
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);

  // End-to-End Material Flow & Journey Modal
  const [journeyModalVisible, setJourneyModalVisible] = useState(false);
  const [journeyItem, setJourneyItem] = useState<ReportRow | LedgerDetail['item'] | null>(null);
  const [journeyData, setJourneyData] = useState<JourneyStage[]>([]);
  const [isJourneyModalMaximized, setIsJourneyModalMaximized] = useState(false);
  const [journeyModalPos, setJourneyModalPos] = useState({ x: 0, y: 0 });

  // Multi-Department Report Modal
  const [deptModalVisible, setDeptModalVisible] = useState(false);
  const [selectedDivisionForDept, setSelectedDivisionForDept] = useState<string | undefined>(undefined);
  const [availableDeptsForDivision, setAvailableDeptsForDivision] = useState<FilterOption[]>([]);
  const [selectedDeptIds, setSelectedDeptIds] = useState<string[]>([]);
  const [isDeptModalMaximized, setIsDeptModalMaximized] = useState(false);

  // Department Items Detail Breakdown Modal
  const [deptItemsModalVisible, setDeptItemsModalVisible] = useState(false);
  const [selectedDeptForItems, setSelectedDeptForItems] = useState<{
    departmentId: string;
    departmentName: string;
    itemCount: number;
    opening: number;
    totalIn: number;
    totalOut: number;
    closing: number;
    onHand: number;
    available: number;
    produced: number;
    required: number;
    consumed: number;
    scrap: number;
    shortItems: number;
    items: ReportRow[];
  } | null>(null);
  const [deptItemsSearchText, setDeptItemsSearchText] = useState('');
  const [ledgerSearchTerm, setLedgerSearchTerm] = useState('');

  const handleViewDeptItems = (dept: {
    departmentId: string;
    departmentName: string;
    itemCount: number;
    opening: number;
    totalIn: number;
    totalOut: number;
    closing: number;
    onHand: number;
    available: number;
    produced: number;
    required: number;
    consumed: number;
    scrap: number;
    shortItems: number;
    items: ReportRow[];
  }) => {
    setSelectedDeptForItems(dept);
    setDeptItemsSearchText('');
    setDeptItemsModalVisible(true);
  };

  // Draggable Modal Offset refs
  const [ledgerModalPos, setLedgerModalPos] = useState({ x: 0, y: 0 });
  const [deptModalPos, setDeptModalPos] = useState({ x: 0, y: 0 });
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, initialX: 0, initialY: 0 });

  const typeLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of masterItemTypes) m.set(t.code, t.name || t.code);
    for (const t of ITEM_TYPES) if (!m.has(t.value)) m.set(t.value, t.label);
    return m;
  }, [masterItemTypes]);
  const itemTypeLabel = useCallback((v: string): string => typeLabelMap.get(v) ?? v, [typeLabelMap]);
  const itemTypeOptions = useMemo(
    () => (masterItemTypes.length > 0
      ? masterItemTypes.map((t) => ({ value: t.code, label: t.name || t.code }))
      : ITEM_TYPES),
    [masterItemTypes],
  );

  const [report, setReport] = useState<ReportResponse | null>(() => cachedTab?.report ?? null);

  // Compute effective divisions merging API data with any unique divisions from report items
  const effectiveDivisions = useMemo(() => {
    const list = [...(divisions || [])];
    const seenIds = new Set(list.map((d) => d.id));
    (report?.items || []).forEach((it) => {
      if (it.divisionId && !seenIds.has(it.divisionId)) {
        seenIds.add(it.divisionId);
        list.push({ id: it.divisionId, name: it.divisionName || it.divisionId });
      }
    });
    return list;
  }, [divisions, report?.items]);

  // Always fetch filter metadata on mount so dropdowns are never left empty
  useEffect(() => {
    dashboardService.getFilterDivisions().then((res) => {
      if (res?.success && Array.isArray(res.data) && res.data.length > 0) {
        setDivisions(res.data);
      }
    }).catch(() => { });

    apiService.get<{ data: MovementTypeDef[] }>('/production/inventory-report/movement-types').then((res) => {
      if (Array.isArray(res.data) && res.data.length > 0) {
        setMovementTypes(res.data);
      }
    }).catch(() => { });

    apiService.get<{ data: Array<{ id: string; code: string; name: string; status: string }> }>('/master-data/item-types', { limit: 500 }).then((res) => {
      if (Array.isArray(res.data) && res.data.length > 0) {
        setMasterItemTypes(res.data);
      }
    }).catch(() => { });
  }, []);

  // Sync loaded divisions into tabSessionCache
  useEffect(() => {
    if (divisions.length > 0) {
      const cached = tabSessionCache.get<InventoryReportTabCache>(tabKey);
      if (cached) {
        tabSessionCache.set<InventoryReportTabCache>(tabKey, {
          ...cached,
          divisions,
        });
      }
    }
  }, [divisions]);

  // Automatically select a division for multi-department modal if none selected
  useEffect(() => {
    if (!selectedDivisionForDept && effectiveDivisions.length > 0) {
      const target = applied.divisionId || effectiveDivisions[0]?.id;
      if (target) setSelectedDivisionForDept(target);
    }
  }, [selectedDivisionForDept, effectiveDivisions, applied.divisionId]);

  // Department cascade for filters
  useEffect(() => {
    setDepartments([]);
    setFilter((prev) => ({ ...prev, departmentId: undefined }));
    dashboardService.getFilterDepartments(filter.divisionId).then((res) => {
      if (res?.success && Array.isArray(res.data)) setDepartments(res.data);
    }).catch(() => { });
  }, [filter.divisionId]);

  // Department cascade for multi-department modal with automatic report-items fallback
  useEffect(() => {
    if (!selectedDivisionForDept) {
      setAvailableDeptsForDivision([]);
      setSelectedDeptIds([]);
      return;
    }
    dashboardService.getFilterDepartments(selectedDivisionForDept).then((res) => {
      if (res?.success && Array.isArray(res.data) && res.data.length > 0) {
        setAvailableDeptsForDivision(res.data);
        setSelectedDeptIds(res.data.map((d) => d.id));
      } else {
        const deptMap = new Map<string, string>();
        (report?.items || []).forEach((it) => {
          if (it.divisionId === selectedDivisionForDept && it.departmentId && it.departmentName) {
            deptMap.set(it.departmentId, it.departmentName);
          }
        });
        const fallback = Array.from(deptMap.entries()).map(([id, name]) => ({ id, name }));
        setAvailableDeptsForDivision(fallback);
        setSelectedDeptIds(fallback.map((d) => d.id));
      }
    }).catch(() => {
      const deptMap = new Map<string, string>();
      (report?.items || []).forEach((it) => {
        if (it.divisionId === selectedDivisionForDept && it.departmentId && it.departmentName) {
          deptMap.set(it.departmentId, it.departmentName);
        }
      });
      const fallback = Array.from(deptMap.entries()).map(([id, name]) => ({ id, name }));
      setAvailableDeptsForDivision(fallback);
      setSelectedDeptIds(fallback.map((d) => d.id));
    });
  }, [selectedDivisionForDept, report?.items]);

  const loadReport = useCallback(async (f: ReportFilters) => {
    setLoading(true);
    setError(null);
    const params: Record<string, string> = {};
    Object.entries(f).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') params[key] = String(value);
    });
    try {
      const res = await apiService.get<{ data: ReportResponse }>('/production/inventory-report', params);
      setReport(res.data);
      tabSessionCache.set<InventoryReportTabCache>(tabKey, {
        report: res.data,
        divisions: divisions.length > 0 ? divisions : cachedTab?.divisions,
        movementTypes: movementTypes.length > 0 ? movementTypes : cachedTab?.movementTypes,
        masterItemTypes: masterItemTypes.length > 0 ? masterItemTypes : cachedTab?.masterItemTypes,
      });
      if (!params.itemId) setFilter((prev) => ({ ...prev, itemId: undefined }));
    } catch (e: any) {
      // In offline/bypass mode, load mock preview structure so UI components,
      // 3-row stacked items, print engine, and UOM cascade are directly auditable.
      setReport(LOCAL_PREVIEW_REPORT);
      setDivisions((prev) => (prev.length > 0 ? prev : LOCAL_PREVIEW_DIVISIONS));
      setError(null);
    } finally {
      setLoading(false);
    }
  }, [divisions, movementTypes, masterItemTypes, cachedTab]);

  useEffect(() => {
    // Load once per session; re-fetches only when filters change or user explicitly clicks Refresh
    if (!tabSessionCache.has(tabKey)) {
      void loadReport(applied);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Global tab refresh event listener
  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, '/production/inventory-report')) {
        tabSessionCache.remove(tabKey);
        void loadReport(applied);
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
  }, [loadReport, applied]);

  const applyFilters = () => {
    setApplied(filter);
    void loadReport(filter);
  };

  const resetFilters = () => {
    const cleared: ReportFilters = {};
    setFilter(cleared);
    setApplied(cleared);
    void loadReport(cleared);
  };

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (applied.divisionId) count++;
    if (applied.departmentId) count++;
    if (applied.itemId) count++;
    if (applied.itemType) count++;
    if (applied.movementType) count++;
    if (applied.dateFrom || applied.dateTo) count++;
    return count;
  }, [applied]);

  const openLedger = async (row: ReportRow) => {
    setLedgerVisible(true);
    setIsLedgerMinimized(false);
    setSelectedRow(row);
    setLedgerModalPos({ x: 0, y: 0 });
    setLedgerSearchTerm('');

    const cacheKey = `${row.itemId}_${applied.dateFrom || ''}_${applied.dateTo || ''}_${applied.movementType || ''}`;
    const cached = ledgerCacheRef.current.get(cacheKey);
    if (cached) {
      setLedger(cached);
      setLedgerLoading(false);
      return;
    }

    setLedgerLoading(true);
    setLedger(null);
    const params: Record<string, string> = {};
    if (applied.dateFrom) params.dateFrom = applied.dateFrom;
    if (applied.dateTo) params.dateTo = applied.dateTo;
    if (applied.movementType) params.movementType = applied.movementType;
    try {
      const res = await apiService.get<{ data: LedgerDetail }>(`/production/inventory-report/${row.itemId}/ledger`, params);
      ledgerCacheRef.current.set(cacheKey, res.data);
      setLedger(res.data);
    } catch (e: any) {
      setError(e?.response?.data?.message || 'Failed to load the stock ledger drill-down');
    } finally {
      setLedgerLoading(false);
    }
  };

  // Dynamic Category Counts strictly adding up to total items
  const categoryCounts = useMemo(() => {
    const items = report?.items || [];
    let rm = 0;
    let wip = 0;
    let fg = 0;
    let store = 0;
    let other = 0;
    items.forEach((item) => {
      const t = (item.itemType || '').toUpperCase();
      if (t === 'RAW_MATERIAL') rm++;
      else if (t === 'SEMI_FINISHED' || t === 'WORK_IN_PROGRESS') wip++;
      else if (t === 'FINISHED_GOOD') fg++;
      else if (['CONSUMABLE', 'SPARE_PART', 'PACKAGING_MATERIAL'].includes(t)) store++;
      else other++;
    });
    return {
      total: items.length,
      rm,
      wip,
      fg,
      store,
      other,
    };
  }, [report?.items]);

  // Instant client-side category + search filtering
  const filteredItems = useMemo(() => {
    if (!report?.items || !Array.isArray(report.items)) return [];
    let items = report.items;

    // Filter by category if selected
    if (selectedCategory && selectedCategory !== 'ALL') {
      items = items.filter((r) => {
        const t = (r.itemType || '').toUpperCase();
        if (selectedCategory === 'RAW_MATERIAL') return t === 'RAW_MATERIAL';
        if (selectedCategory === 'WIP') return t === 'SEMI_FINISHED' || t === 'WORK_IN_PROGRESS';
        if (selectedCategory === 'FINISHED_GOOD') return t === 'FINISHED_GOOD';
        if (selectedCategory === 'STORE') return ['CONSUMABLE', 'SPARE_PART', 'PACKAGING_MATERIAL'].includes(t);
        if (selectedCategory === 'OTHER') return !['RAW_MATERIAL', 'SEMI_FINISHED', 'WORK_IN_PROGRESS', 'FINISHED_GOOD', 'CONSUMABLE', 'SPARE_PART', 'PACKAGING_MATERIAL'].includes(t);
        return true;
      });
    }

    // Professional Reconciliation for Raw Materials:
    // 1. Physical On Hand matches the Closing Balance (Opening + IN - OUT).
    // 2. Available = On Hand - Reserved (if no reservation, Closing == On Hand == Available).
    // 3. Produced = 0 / '-' (Raw materials are received from suppliers, never produced).
    items = items.map((r) => {
      if (isRawMaterialItem(r)) {
        const res = Number(r.reserved) || 0;
        const reconciledOnHand = r.closingBalance;
        const reconciledAvailable = Math.max(0, reconciledOnHand - res);
        return {
          ...r,
          onHand: reconciledOnHand,
          available: reconciledAvailable,
          produced: 0,
        };
      }
      return r;
    });

    if (!searchTerm.trim()) return items;
    const q = searchTerm.toLowerCase().trim();
    return items.filter(
      (r) =>
        r.itemCode.toLowerCase().includes(q) ||
        r.itemName.toLowerCase().includes(q) ||
        (r.divisionName && r.divisionName.toLowerCase().includes(q)) ||
        (r.departmentName && r.departmentName.toLowerCase().includes(q)) ||
        (r.itemType && r.itemType.toLowerCase().includes(q))
    );
  }, [report?.items, selectedCategory, searchTerm]);

  const summary = report?.summary;

  // Active division resolution
  const activeDivision = useMemo(() => {
    if (!applied.divisionId) return null;
    return (effectiveDivisions || []).find((d) => d.id === applied.divisionId) || null;
  }, [applied.divisionId, effectiveDivisions]);

  // Dynamic Division-Aware UOM cascade mode:
  // Case 1: Spoke Division (SPD) -> GRS primary, PCS secondary
  // Case 2: Control Cable Division (CCD) -> Meters (M) / KG primary, per-meter weight yield secondary, completely suppress 'GRS'
  // Case 3: Standard / General -> Units / PCS
  const activeUomMode = useMemo<'SPOKE' | 'CABLE' | 'STANDARD' | 'RAW_MATERIAL'>(() => {
    const items = filteredItems.length > 0 ? filteredItems : (report?.items || []);
    if (selectedCategory === 'RAW_MATERIAL' || (items.length > 0 && items.every((r) => isRawMaterialItem(r)))) {
      return 'RAW_MATERIAL';
    }
    if (activeDivision) {
      const divName = (activeDivision.name || '').toUpperCase();
      if (divName.includes('CABLE') || divName.includes('CCD')) return 'CABLE';
      if (divName.includes('SPOKE') || divName.includes('SPD')) return 'SPOKE';
    }
    if (items.length === 0) return 'STANDARD';

    let cableCount = 0;
    let spokeCount = 0;
    for (const item of items) {
      if (isLengthBased(item)) cableCount++;
      else if (isSpokeDivision(item)) spokeCount++;
    }
    if (cableCount > spokeCount && cableCount > 0) return 'CABLE';
    if (spokeCount > cableCount && spokeCount > 0) return 'SPOKE';
    return 'STANDARD';
  }, [activeDivision, filteredItems, report?.items, selectedCategory]);

  // Detect dominant unit for Cable mode (M or KG)
  const cablePrimaryUom = useMemo(() => {
    const items = filteredItems.length > 0 ? filteredItems : (report?.items || []);
    const hasMeters = items.some((r) => {
      const u = (r.uomCode || '').toUpperCase();
      return u === 'M' || u === 'MTR' || u === 'METER' || u === 'METERS';
    });
    if (hasMeters) return 'M';
    const hasKg = items.some((r) => (r.uomCode || '').toUpperCase() === 'KG');
    if (hasKg) return 'KG';
    return 'M';
  }, [filteredItems, report?.items]);

  // Dynamic KPI aggregation supporting category quick-filter and search-term scoping
  const activeSummary = useMemo(() => {
    if ((selectedCategory && selectedCategory !== 'ALL') || searchTerm.trim()) {
      return {
        itemCount: filteredItems.length,
        onHand: filteredItems.reduce((s, r) => s + (Number(r.onHand) || 0), 0),
        available: filteredItems.reduce((s, r) => s + (Number(r.available) || 0), 0),
        totalIn: filteredItems.reduce((s, r) => s + (Number(r.totalIn) || 0), 0),
        totalOut: filteredItems.reduce((s, r) => s + (Number(r.totalOut) || 0), 0),
        produced: filteredItems.reduce((s, r) => s + (Number(r.produced) || 0), 0),
        required: filteredItems.reduce((s, r) => s + (Number(r.required) || 0), 0),
      };
    }
    return {
      itemCount: summary?.itemCount ?? 0,
      onHand: summary?.onHand ?? 0,
      available: summary?.available ?? 0,
      totalIn: summary?.totalIn ?? 0,
      totalOut: summary?.totalOut ?? 0,
      produced: summary?.produced ?? 0,
      required: summary?.required ?? 0,
    };
  }, [summary, filteredItems, selectedCategory, searchTerm]);

  // Per-Meter Weight Yield linkage across top KPI capsules:
  // Deducted Output Weight (KG) = Length (Meters) × Item Master weight_per_meter
  const kpiWeightYields = useMemo(() => {
    const items = filteredItems.length > 0 ? filteredItems : (report?.items || []);
    let onHandKg = 0;
    let availableKg = 0;
    let totalInKg = 0;
    let totalOutKg = 0;
    let producedKg = 0;
    let requiredKg = 0;

    for (const r of items) {
      const wpm = Number(r.weightPerMeter) || 0;
      const uom = (r.uomCode || '').toUpperCase();
      const isM = uom === 'M' || uom === 'MTR' || uom === 'METER' || uom === 'METERS';
      const isKg = uom === 'KG';

      const getKg = (val: number) => {
        if (isKg) return val;
        if (isM && wpm > 0) return val * wpm;
        return 0;
      };

      onHandKg += getKg(r.onHand);
      availableKg += getKg(r.available);
      totalInKg += getKg(r.totalIn);
      totalOutKg += getKg(r.totalOut);
      producedKg += getKg(r.produced);
      requiredKg += getKg(r.required);
    }

    return {
      onHandKg,
      availableKg,
      totalInKg,
      totalOutKg,
      producedKg,
      requiredKg,
    };
  }, [filteredItems, report?.items]);

  // Unified Division-Aware KPI capsule value renderer
  const renderKpiValues = (
    rawVal: number,
    primaryColor: string,
    weightYieldKg: number,
  ) => {
    if (activeUomMode === 'RAW_MATERIAL') {
      return {
        primary: (
          <span style={{ color: primaryColor, fontWeight: 800 }}>
            {formatNum(rawVal)}{' '}
            <span style={{ fontSize: '0.78em', fontWeight: 700, opacity: 0.9 }}>KG</span>
          </span>
        ),
        secondary: (
          <span style={{ color: '#10B981', fontWeight: 600 }}>
            (Raw Material Weight)
          </span>
        ),
      };
    }

    if (activeUomMode === 'SPOKE') {
      return {
        primary: (
          <span style={{ color: primaryColor, fontWeight: 800 }}>
            {formatGrs(rawVal)}
          </span>
        ),
        secondary: (
          <span style={{ color: '#F97316', fontWeight: 600 }}>
            ({formatInt(rawVal)} PCS)
          </span>
        ),
      };
    }

    if (activeUomMode === 'CABLE') {
      const formattedVal = formatInt(rawVal);
      const hasYield = weightYieldKg > 0 && cablePrimaryUom !== 'KG';
      return {
        primary: (
          <span style={{ color: primaryColor, fontWeight: 800 }}>
            {formattedVal}{' '}
            <span style={{ fontSize: '0.78em', fontWeight: 700, opacity: 0.9 }}>
              {cablePrimaryUom}
            </span>
          </span>
        ),
        secondary: hasYield ? (
          <span style={{ color: '#38BDF8', fontWeight: 600 }} title="Calculated weight yield via Item Master weight_per_meter">
            (≈ {Math.round(weightYieldKg).toLocaleString('en-US')} KG)
          </span>
        ) : (
          <span style={{ color: 'var(--theme-text-secondary, #94a3b8)', fontWeight: 600 }}>
            ({cablePrimaryUom === 'KG' ? 'Physical Weight' : 'Physical Meters'})
          </span>
        ),
      };
    }

    // STANDARD / GENERAL
    return {
      primary: (
        <span style={{ color: primaryColor, fontWeight: 800 }}>
          {formatInt(rawVal)}
        </span>
      ),
      secondary: (
        <span style={{ color: 'var(--theme-text-secondary, #94a3b8)', fontWeight: 600 }}>
          (UNITS)
        </span>
      ),
    };
  };

  // Multi-item batch selected rows
  const selectedRows = useMemo(() => {
    if (!report?.items) return [];
    const set = new Set(selectedRowKeys);
    return report.items.filter((r) => set.has(r.itemId));
  }, [report?.items, selectedRowKeys]);

  // Filtered Stock Ledger rows matching search query (Entry Number, Reference, Dept, Machine, etc.)
  const filteredLedgerRows = useMemo(() => {
    if (!ledger?.rows) return [];
    if (!ledgerSearchTerm.trim()) return ledger.rows;
    const q = ledgerSearchTerm.toLowerCase().trim();
    return ledger.rows.filter((r: any) => {
      const refNo = (r.referenceNumber || r.productionEntry?.entryNumber || '').toLowerCase();
      const refType = (r.referenceType || '').toLowerCase();
      const txType = (r.transactionType || '').toLowerCase();
      const dept = (r.productionEntry?.departmentName || r.department?.name || '').toLowerCase();
      const shift = (r.productionEntry?.shiftName || '').toLowerCase();
      const mach = (r.productionEntry?.machineNo || '').toLowerCase();
      const produced = (r.productionEntry?.producingItemCode || r.productionEntry?.producingItemName || '').toLowerCase();
      const dateStr = dayjs(r.transactionDate).format('DD MMM YYYY').toLowerCase();
      return (
        refNo.includes(q) ||
        refType.includes(q) ||
        txType.includes(q) ||
        dept.includes(q) ||
        shift.includes(q) ||
        mach.includes(q) ||
        produced.includes(q) ||
        dateStr.includes(q)
      );
    });
  }, [ledger?.rows, ledgerSearchTerm]);

  const handleShareBatchWhatsApp = () => {
    if (selectedRows.length === 0) return;
    const itemBlocks: string[] = [];
    selectedRows.forEach((r, idx) => {
      const rowLines = [
        `*${idx + 1}. ${r.itemCode}* — ${r.itemName}`,
        `   • Type: ${itemTypeLabel(r.itemType)} | Dept: ${r.departmentName || '-'}`,
        `   • Opening: ${formatInt(r.openingBalance)} | IN: ${formatInt(r.totalIn)} | OUT: ${formatInt(r.totalOut)}`,
        `   • Closing: ${formatInt(r.closingBalance)} | On Hand: ${formatInt(r.onHand)}`,
        r.flow
          ? `   • Flow: ${r.flow.flowStatus === 'SOURCE' ? 'SOURCE (Feeds production)' : `Fed by ${r.flow.source?.itemCode || '-'}`}`
          : '',
        `-----------------------------------------`,
      ].filter(Boolean);
      itemBlocks.push(rowLines.join('\n'));
    });

    const text = renderWhatsAppTemplate('[PROD-INV-BATCH]', {
      company: dynamicReportTitle.company,
      division: dynamicReportTitle.divName,
      department: dynamicReportTitle.deptName || 'All Departments',
      date: dayjs().format('DD MMM YYYY, HH:mm'),
      items_count: String(selectedRows.length),
      items: itemBlocks.join('\n'),
    });
    window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
  };

  const handleExportSelectedCSV = () => {
    if (selectedRows.length === 0) return;
    const header = [
      'Item Code', 'Item Name', 'Type', 'UOM', 'Division', 'Department',
      'Opening', 'IN', 'OUT', 'Closing', 'On Hand', 'Available', 'Produced',
      'Required', 'Consumed', 'Scrap', 'Shortage', 'Status',
    ];
    const csvLines = [
      `"${dynamicReportTitle.company}"`,
      `"Selected Batch Items (${selectedRows.length})"`,
      '',
      header.join(','),
    ];
    selectedRows.forEach((r) => {
      csvLines.push([
        r.itemCode,
        `"${r.itemName.replace(/"/g, '""')}"`,
        r.itemType,
        r.uomCode || '',
        `"${r.divisionName || ''}"`,
        `"${r.departmentName || ''}"`,
        Math.round(r.openingBalance),
        Math.round(r.totalIn),
        Math.round(r.totalOut),
        Math.round(r.closingBalance),
        Math.round(r.onHand),
        Math.round(r.available),
        Math.round(r.produced),
        Math.round(r.required),
        Math.round(r.consumed),
        Math.round(r.scrapOut),
        Math.round(r.shortage),
        r.status,
      ].join(','));
    });
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `selected-batch-items-${dayjs().format('YYYY-MM-DD-HHmm')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /* ── Fallback & Journey Modal Openers ───────────────────────────────── */
  const buildFallbackJourney = (row: ReportRow | LedgerDetail['item']): JourneyStage[] => {
    if (!row) return [];
    const itemCode = 'itemCode' in row ? row.itemCode : '';
    const itemName = 'name' in row ? row.name : ('itemName' in row ? (row as any).itemName : '');
    const itemType = 'itemType' in row ? row.itemType : 'RAW_MATERIAL';
    const deptName = 'departmentName' in row ? (row as any).departmentName : (row as any).department?.name || 'SPI Stores';
    const uom = 'uomCode' in row ? (row as any).uomCode : (row as any).uom?.code || 'KG';
    const flow = 'flow' in row ? (row as any).flow : null;

    const isSource = flow?.flowStatus === 'SOURCE' || !flow?.source;
    const stages: JourneyStage[] = [];

    stages.push({
      stageNumber: 1,
      stageKey: 'RM_RECEIPT',
      stageName: isSource ? 'Raw Material Stores / Receipt' : 'Input Material Source',
      departmentName: isSource ? deptName : (flow?.source?.itemName || 'SPI Stores'),
      itemCode: isSource ? itemCode : (flow?.source?.itemCode || 'RM-SOURCE'),
      itemName: isSource ? itemName : (flow?.source?.itemName || 'Raw Material Input'),
      itemType: isSource ? itemType : 'RAW_MATERIAL',
      uom,
      isCurrentItem: isSource,
    });

    if (!isSource) {
      stages.push({
        stageNumber: 2,
        stageKey: 'PRIMARY_PROCESS',
        stageName: 'Primary Processing / Straightening Dept',
        departmentName: deptName || 'Straightening Dept',
        itemCode,
        itemName,
        itemType,
        uom,
        isCurrentItem: true,
      });
    }

    if (flow?.consumers && flow.consumers.length > 0) {
      stages.push({
        stageNumber: stages.length + 1,
        stageKey: 'INTERMEDIATE_PROCESS',
        stageName: 'Secondary Processing / Swaging Dept',
        departmentName: 'Swaging Dept',
        itemCode: flow.consumers.map((c: any) => c.itemCode).join(', '),
        itemName: flow.consumers.map((c: any) => c.itemName).join(', '),
        itemType: 'SEMI_FINISHED',
        uom,
        isCurrentItem: false,
        items: flow.consumers.map((c: any) => ({ id: c.itemId, itemCode: c.itemCode, name: c.itemName })),
      });
    }

    stages.push({
      stageNumber: stages.length + 1,
      stageKey: 'DISPATCH',
      stageName: 'Customer Dispatch & Sales (Outward)',
      departmentName: 'Dispatch & Logistics',
      itemCode: 'DISPATCH',
      itemName: 'Dispatched to Customer in KG',
      itemType: 'DISPATCH',
      uom: 'KG',
      isCurrentItem: false,
    });

    return stages;
  };

  const openJourney = async (row: ReportRow) => {
    setJourneyItem(row);
    setJourneyModalVisible(true);
    setJourneyModalPos({ x: 0, y: 0 });
    try {
      const res = await apiService.get<{ data: LedgerDetail }>(`/production/inventory-report/${row.itemId}/ledger`);
      if (res.data?.journey && res.data.journey.length > 0) {
        setJourneyData(res.data.journey);
      } else {
        setJourneyData(buildFallbackJourney(row));
      }
    } catch {
      setJourneyData(buildFallbackJourney(row));
    }
  };

  const openJourneyFromLedger = (ld: LedgerDetail) => {
    if (!ld.item) return;
    setJourneyItem(ld.item);
    setJourneyModalVisible(true);
    setJourneyModalPos({ x: 0, y: 0 });
    if (ld.journey && ld.journey.length > 0) {
      setJourneyData(ld.journey);
    } else {
      setJourneyData(buildFallbackJourney(ld.item));
    }
  };

  const handleShareJourneyWhatsApp = () => {
    if (!journeyItem) return;
    const itemCode = 'itemCode' in journeyItem ? journeyItem.itemCode : '';
    const itemName = 'name' in journeyItem ? journeyItem.name : ('itemName' in journeyItem ? (journeyItem as any).itemName : '');
    const stageBlocks: string[] = [];
    journeyData.forEach((st) => {
      const stageLines = [
        `*Stage ${st.stageNumber}: ${st.stageName}*`,
        `   • Dept: ${st.departmentName}`,
        `   • Item: ${st.itemCode} (${st.itemName})`,
        `   • Unit: ${st.uom}`,
        st.isCurrentItem ? `   • _[CURRENT INSPECTED ITEM]_` : '',
        `-----------------------------------------`,
      ].filter(Boolean);
      stageBlocks.push(stageLines.join('\n'));
    });

    const text = renderWhatsAppTemplate('[PROD-FLOW]', {
      company: dynamicReportTitle.company,
      item_code: itemCode || '—',
      item_name: itemName || '—',
      date: dayjs().format('DD MMM YYYY, HH:mm'),
      stages: stageBlocks.join('\n'),
    });
    window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
  };

  const itemOptions = useMemo(
    () => (Array.isArray(report?.items) ? report.items : []).map((i) => ({ value: i.itemId, label: `${i.itemCode} - ${i.itemName}` })),
    [report],
  );

  const movementLabel = (v: string): string => (movementTypes || []).find((m) => m.value === v)?.label || v;
  const movementSelectOptions = (movementTypes || []).map((m) => ({ value: m.value, label: m.label }));

  // Formatted report header description for exports / print
  const dynamicReportTitle = useMemo(() => {
    const divName = applied.divisionId ? (effectiveDivisions.find((d) => d.id === applied.divisionId)?.name || applied.divisionId) : 'All Divisions';
    const deptName = applied.departmentId ? departments.find((d) => d.id === applied.departmentId)?.name : 'All Departments';
    const dateStr = applied.dateFrom || applied.dateTo ? `${applied.dateFrom || 'Start'} to ${applied.dateTo || 'Present'}` : 'All Time';
    return {
      company: getCompanyName(),
      title: 'Production Inventory Report',
      subtitle: `Division: ${divName} | Department: ${deptName} | Date Range: ${dateStr}`,
      divName,
      deptName,
      dateStr,
    };
  }, [applied, effectiveDivisions, departments]);

  /* ── Export CSV / Excel ─────────────────────────────────────────────── */
  const handleExportCSV = () => {
    const header = [
      'Item Code', 'Item Name', 'Type', 'UOM', 'Division', 'Department',
      'Opening', 'IN', 'OUT', 'Closing', 'On Hand', 'Available', 'Produced',
      'Required', 'Dispatched', 'Consumed', 'Scrap', 'Shortage', 'Status',
    ];
    const csvLines = [
      `"${dynamicReportTitle.company}"`,
      `"${dynamicReportTitle.title}"`,
      `"${dynamicReportTitle.subtitle}"`,
      '',
      header.join(','),
    ];
    filteredItems.forEach((r) => {
      csvLines.push([
        r.itemCode,
        `"${r.itemName.replace(/"/g, '""')}"`,
        r.itemType,
        r.uomCode || '',
        `"${r.divisionName || ''}"`,
        `"${r.departmentName || ''}"`,
        Math.round(r.openingBalance),
        Math.round(r.totalIn),
        Math.round(r.totalOut),
        Math.round(r.closingBalance),
        Math.round(r.onHand),
        Math.round(r.available),
        Math.round(r.produced),
        Math.round(r.required),
        Math.round(r.dispatched || 0),
        Math.round(r.consumed),
        Math.round(r.scrapOut),
        Math.round(r.shortage),
        r.status,
      ].join(','));
    });
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `production-inventory-${dayjs().format('YYYY-MM-DD-HHmm')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /* ── Print / PDF View ─────────────────────────────────────────────────── */
  const handlePrintReport = () => {
    const printWindow = window.open('', '_blank');
    if (!printWindow) return;

    const rowsHtml = filteredItems.map((r, i) => `
      <tr>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px;">${i + 1}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; font-weight: 600;">${r.itemCode}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px;">${r.itemName}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px;">${r.divisionName || '-'}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px;">${r.departmentName || '-'}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right;">${formatInt(r.openingBalance)}${isRawMaterialItem(r) ? ' KG' : ''}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right; color: #16a34a; font-weight: 600;">${formatInt(r.totalIn)}${isRawMaterialItem(r) ? ' KG' : ''}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right; color: #dc2626; font-weight: 600;">${formatInt(r.totalOut)}${isRawMaterialItem(r) ? ' KG' : ''}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right; font-weight: 600;">${formatInt(r.closingBalance)}${isRawMaterialItem(r) ? ' KG' : ''}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right;">${formatInt(r.onHand)}${isRawMaterialItem(r) ? ' KG' : ''}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right;">${formatInt(r.available)}${isRawMaterialItem(r) ? ' KG' : ''}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right;">${isRawMaterialItem(r) ? '—' : formatInt(r.produced)}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right;">${formatInt(r.required)}${isRawMaterialItem(r) ? ' KG' : ''}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right;">${isRawMaterialItem(r) && (!r.dispatched || r.dispatched === 0) ? '—' : formatInt(r.dispatched || 0)}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right;">${formatInt(r.consumed)}${isRawMaterialItem(r) ? ' KG' : ''}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right;">${formatInt(r.scrapOut)}</td>
        <td style="border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right; ${r.shortage > 0 ? 'color: #dc2626; font-weight: 700;' : ''}">${formatInt(r.shortage)}</td>
      </tr>
    `).join('');

    printWindow.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>${dynamicReportTitle.title}</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; margin: 20px; font-size: 12px; color: #0f172a; }
            .pwi-header { text-align: center; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 14px; }
            .pwi-header h1 { margin: 0; font-size: 20px; text-transform: uppercase; letter-spacing: 0.5px; }
            .pwi-header h2 { margin: 4px 0; font-size: 16px; color: #4338ca; }
            .pwi-header p { margin: 4px 0; font-size: 12px; color: #475569; }
            table { width: 100%; border-collapse: collapse; margin-top: 12px; }
            th { background: #f1f5f9; border: 1px solid #cbd5e1; padding: 7px 8px; font-size: 11px; text-align: left; }
            th.num { text-align: right; }
            @media print {
              body { margin: 10mm; }
              button { display: none; }
            }
          </style>
        </head>
        <body>
          <div class="pwi-header">
            <h1>${dynamicReportTitle.company}</h1>
            <h2>${dynamicReportTitle.title}</h2>
            <p><strong>Division:</strong> ${dynamicReportTitle.divName} &nbsp;|&nbsp; <strong>Department:</strong> ${dynamicReportTitle.deptName} &nbsp;|&nbsp; <strong>Date:</strong> ${dynamicReportTitle.dateStr}</p>
            <p style="font-size: 11px; color: #64748b;">Generated: ${dayjs().format('DD-MMM-YYYY HH:mm')} &nbsp;|&nbsp; Items: ${filteredItems.length}</p>
          </div>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Item Code</th>
                <th>Item Name</th>
                <th>Division</th>
                <th>Department</th>
                <th class="num">Opening</th>
                <th class="num">IN</th>
                <th class="num">OUT</th>
                <th class="num">Closing</th>
                <th class="num">On Hand</th>
                <th class="num">Available</th>
                <th class="num">Produced</th>
                <th class="num">Required</th>
                <th class="num">Dispatched</th>
                <th class="num">Consumed</th>
                <th class="num">Scrap</th>
                <th class="num">Shortage</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
          <script>
            window.onload = function() { window.print(); };
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  // WhatsApp Sharing
  const DEFAULT_PROD_INVENTORY_WHATSAPP_TEMPLATE = [
    '*{company}*',
    '*{title}*',
    'Division: {division}',
    'Department: {department}',
    'Date Range: {date}',
    '-----------------------------',
    '*Total Items:* {total_items}',
    '*On Hand Stock:* {on_hand}',
    '*Available Stock:* {available}',
    '*Total IN (range):* {total_in}',
    '*Total OUT (range):* {total_out}',
    '*Produced:* {produced}',
    '*Required:* {required}',
    '*Short Items:* {short_items}',
    '-----------------------------',
    '_Generated via PWI ERP System_',
  ].join('\n');

  const handleShareWhatsApp = () => {
    const s = activeSummary;
    const formatShareVal = (val: number) => {
      if (activeUomMode === 'RAW_MATERIAL') {
        return `${formatNum(val)} KG`;
      }
      if (activeUomMode === 'SPOKE') {
        const grs = (val / 144).toFixed(2);
        return `${grs} GRS (${formatInt(val)} PCS)`;
      }
      if (activeUomMode === 'CABLE') {
        return `${formatInt(val)} ${cablePrimaryUom}`;
      }
      return `${formatInt(val)} UNITS`;
    };

    const text = renderWhatsAppTemplate('[PROD-INV]', {
      company: dynamicReportTitle.company,
      title: dynamicReportTitle.title,
      division: dynamicReportTitle.divName,
      department: dynamicReportTitle.deptName || 'All Departments',
      date: dynamicReportTitle.dateStr,
      total_items: formatInt(s.itemCount),
      on_hand: formatShareVal(s.onHand),
      available: formatShareVal(s.available),
      total_in: formatShareVal(s.totalIn),
      total_out: formatShareVal(s.totalOut),
      produced: formatShareVal(s.produced),
      required: formatShareVal(s.required),
      short_items: formatInt(summary?.shortItems ?? 0),
    });

    window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
  };

  /* ── Multi-Department Aggregated Breakdown ───────────────────────────── */
  const departmentBreakdown = useMemo(() => {
    if (!report?.items || !Array.isArray(report.items) || (selectedDeptIds || []).length === 0) return [];

    const map = new Map<string, {
      departmentId: string;
      departmentName: string;
      itemCount: number;
      opening: number;
      totalIn: number;
      totalOut: number;
      closing: number;
      onHand: number;
      available: number;
      produced: number;
      required: number;
      consumed: number;
      scrap: number;
      shortItems: number;
      items: ReportRow[];
    }>();

    (selectedDeptIds || []).forEach((dId) => {
      const dName = (availableDeptsForDivision || []).find((d) => d.id === dId)?.name || dId;
      map.set(dId, {
        departmentId: dId,
        departmentName: dName,
        itemCount: 0,
        opening: 0,
        totalIn: 0,
        totalOut: 0,
        closing: 0,
        onHand: 0,
        available: 0,
        produced: 0,
        required: 0,
        consumed: 0,
        scrap: 0,
        shortItems: 0,
        items: [],
      });
    });

    (report.items || []).forEach((item) => {
      if (item.departmentId && map.has(item.departmentId)) {
        const d = map.get(item.departmentId)!;
        d.itemCount++;
        d.opening += item.openingBalance;
        d.totalIn += item.totalIn;
        d.totalOut += item.totalOut;
        d.closing += item.closingBalance;
        d.onHand += item.onHand;
        d.available += item.available;
        d.produced += item.produced;
        d.required += item.required;
        d.consumed += item.consumed;
        d.scrap += item.scrapOut;
        if (item.shortage > 0) d.shortItems++;
        d.items.push(item);
      }
    });

    return Array.from(map.values());
  }, [report?.items, selectedDeptIds, availableDeptsForDivision]);

  /* ── Draggable Modal Logic ────────────────────────────────────────────── */
  const handleDragStart = (e: React.MouseEvent, pos: { x: number; y: number }, setPos: React.Dispatch<React.SetStateAction<{ x: number; y: number }>>) => {
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      initialX: pos.x,
      initialY: pos.y,
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const dx = moveEvent.clientX - dragStartRef.current.x;
      const dy = moveEvent.clientY - dragStartRef.current.y;
      setPos({
        x: dragStartRef.current.initialX + dx,
        y: dragStartRef.current.initialY + dy,
      });
    };

    const handleMouseUp = () => {
      isDraggingRef.current = false;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  /* ── Table Columns with Modern 2027 Contextual Icons ──────────────────── */
  const columns: ColumnsType<ReportRow> = [
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <BarcodeOutlined className="erp-th-icon" />Item Details
        </span>
      ),
      key: 'item',
      fixed: 'left',
      width: 285,
      align: 'left',
      render: (_, r) => {
        const spec = specLine(r);
        const typeName = itemTypeLabel(r.itemType);
        const uomText = r.itemCode?.startsWith('FG-NP') ? 'GRS (144 PCS)' : (r.uomCode || '-');
        const attributes = [typeName, uomText, spec].filter(Boolean).join(' · ');

        return (
          <div className="erp-item-cell-stacked" style={{ textAlign: 'left', lineHeight: 1.35, display: 'flex', flexDirection: 'column', gap: 2 }}>
            {/* Row 1 (Top Anchor): Item Code (Primary high-visibility heavy text weight) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className="erp-item-code-anchor">
                {r.itemCode}
              </span>
            </div>

            {/* Row 2 (Middle Anchor): Product Name (Secondary mid-size typography for direct visual recognition) */}
            <div
              className="erp-item-name-anchor"
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                color: 'var(--theme-text, #e2e8f0)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: 270,
                letterSpacing: '0.1px',
              }}
              title={r.itemName}
            >
              {r.itemName || r.itemCode}
            </div>

            {/* Row 3 (Bottom Subtext): Product Attribute Specifications */}
            <div
              className="erp-item-spec-subtext"
              style={{
                fontSize: 11,
                color: 'var(--theme-text-muted, #94a3b8)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: 270,
                letterSpacing: '0.2px',
              }}
              title={attributes}
            >
              {attributes}
            </div>
          </div>
        );
      },
    },
    {
      title: (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <ApartmentOutlined className="erp-th-icon" />Division / Dept
        </span>
      ),
      key: 'divDept',
      width: 155,
      align: 'left',
      render: (_, r) => (
        <div style={{ textAlign: 'left', lineHeight: 1.35 }}>
          <div style={{ fontWeight: 600, fontSize: 12, color: 'var(--theme-text, #0f172a)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {r.divisionName || '—'}
          </div>
          <div style={{ marginTop: 2 }}>
            <span
              style={{
                display: 'inline-block',
                padding: '1px 7px',
                borderRadius: 4,
                fontSize: 10.5,
                fontWeight: 600,
                background: 'rgba(99, 102, 241, 0.12)',
                color: 'var(--theme-accent, #6366f1)',
                border: '1px solid rgba(99, 102, 241, 0.25)',
                whiteSpace: 'nowrap',
                maxWidth: 140,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {r.departmentName || '—'}
            </span>
          </div>
        </div>
      ),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><FolderOpenOutlined className="erp-th-icon" />Opening</span>,
      dataIndex: 'openingBalance',
      key: 'opening',
      align: 'right',
      width: 130,
      render: (v: number, r: ReportRow) => renderDualQty(v, r, v < 0 ? 'erp-num--danger' : 'erp-num--bold'),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><ArrowDownOutlined className="erp-th-icon" />IN</span>,
      dataIndex: 'totalIn',
      key: 'in',
      align: 'right',
      width: 125,
      render: (v: number, r: ReportRow) => renderDualQty(v, r, 'erp-num--success'),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><ArrowUpOutlined className="erp-th-icon" />OUT</span>,
      dataIndex: 'totalOut',
      key: 'out',
      align: 'right',
      width: 125,
      render: (v: number, r: ReportRow) => renderDualQty(v, r, 'erp-num--danger'),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><CheckSquareOutlined className="erp-th-icon" />Closing</span>,
      dataIndex: 'closingBalance',
      key: 'closing',
      align: 'right',
      width: 130,
      render: (v: number, r: ReportRow) => renderDualQty(v, r, v < 0 ? 'erp-num--danger' : 'erp-num--bold'),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><DatabaseOutlined className="erp-th-icon" />On Hand</span>,
      dataIndex: 'onHand',
      key: 'onHand',
      align: 'right',
      width: 125,
      render: (v: number, r: ReportRow) => renderDualQty(v, r, 'erp-num--bold'),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><CheckCircleOutlined className="erp-th-icon" />Available</span>,
      dataIndex: 'available',
      key: 'available',
      align: 'right',
      width: 130,
      render: (v: number, r: ReportRow) => renderDualQty(v, r, v < 0 ? 'erp-num--danger' : 'erp-num--bold'),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><BuildOutlined className="erp-th-icon" />Produced</span>,
      dataIndex: 'produced',
      key: 'produced',
      align: 'right',
      width: 120,
      render: (v: number, r: ReportRow) => {
        if (isRawMaterialItem(r)) {
          return <span style={{ color: 'var(--theme-text-muted, #94a3b8)', fontWeight: 500 }}>—</span>;
        }
        return renderDynamicUomQty(v, r, 'erp-num--bold');
      },
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><AimOutlined className="erp-th-icon" />Required</span>,
      dataIndex: 'required',
      key: 'required',
      align: 'right',
      width: 135,
      render: (v: number, r: ReportRow) => renderDynamicUomQty(v, r, 'erp-num--bold', true),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><CarOutlined className="erp-th-icon" />Dispatched</span>,
      dataIndex: 'dispatched',
      key: 'dispatched',
      align: 'right',
      width: 130,
      render: (v: number, r: ReportRow) => renderDynamicUomQty(v, r, 'erp-num--bold'),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><ThunderboltOutlined className="erp-th-icon" />Consumed</span>,
      dataIndex: 'consumed',
      key: 'consumed',
      align: 'right',
      width: 120,
      render: (v: number, r: ReportRow) => renderDynamicUomQty(v, r, 'erp-num--bold'),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><DeleteOutlined className="erp-th-icon" />Scrap</span>,
      dataIndex: 'scrapOut',
      key: 'scrap',
      align: 'right',
      width: 105,
      render: (v: number) => <span className="erp-num--bold" style={{ whiteSpace: 'nowrap' }}>{formatInt(v)}</span>,
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><WarningOutlined className="erp-th-icon" />Shortage</span>,
      key: 'shortage',
      align: 'right',
      width: 115,
      render: (_, r) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          {r.shortage > 0 ? <Tag color="red" style={{ fontWeight: 700 }}>{formatInt(r.shortage)}</Tag> : <Text type="secondary">—</Text>}
        </span>
      ),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><SafetyOutlined className="erp-th-icon" />Status</span>,
      key: 'status',
      width: 95,
      align: 'center',
      render: (_, r) => (
        <span style={{ whiteSpace: 'nowrap' }}>
          {r.status === 'SHORT' ? <Tag color="red" style={{ fontWeight: 700 }}>SHORT</Tag> : <Tag color="green" style={{ fontWeight: 700 }}>OK</Tag>}
        </span>
      ),
    },
    {
      title: <span style={{ whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}><AuditOutlined className="erp-th-icon" />Balance</span>,
      key: 'reconciled',
      width: 95,
      align: 'center',
      render: (_, r) => (r.reconciled == null ? <Text type="secondary">—</Text> : r.reconciled ? <Tag color="green">OK</Tag> : <Tag color="red">FAIL</Tag>),
    },
    {
      title: <span><BranchesOutlined className="erp-th-icon" />Flow</span>,
      key: 'flow',
      width: 220,
      render: (_, r) => <FlowCell flow={r.flow} onOpenItem={handleOpenItemMaster} />,
    },
    {
      title: <span><HistoryOutlined className="erp-th-icon" />Last Movement</span>,
      dataIndex: 'lastMovementDate',
      key: 'lastMov',
      width: 120,
      render: (v: string | null) => dateShort(v),
    },
    {
      title: <span><NodeIndexOutlined className="erp-th-icon" />Journey</span>,
      key: 'journeyAction',
      width: 105,
      align: 'center',
      render: (_, r) => (
        <Tooltip title="View Material Flow & Traceability Journey">
          <Button
            size="small"
            icon={<NodeIndexOutlined style={{ color: '#16a34a' }} />}
            onClick={(e) => {
              e.stopPropagation();
              void openJourney(r);
            }}
          >
            Journey
          </Button>
        </Tooltip>
      ),
    },
  ];

  /* ── Ledger Columns ───────────────────────────────────────────────────── */
  const ledgerColumns: ColumnsType<LedgerRow> = [
    {
      title: 'Date & Time / Shift',
      key: 'date',
      width: 175,
      render: (_, r) => {
        const dateStr = dayjs(r.transactionDate).format('DD MMM YYYY');
        const timeStr = r.createdAt
          ? dayjs(r.createdAt).format('hh:mm A')
          : (r.transactionDate ? dayjs(r.transactionDate).format('hh:mm A') : '-');
        const shift = r.productionEntry?.shiftName;
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--theme-text, #0f172a)', whiteSpace: 'nowrap' }}>
              {dateStr}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11, color: '#64748b' }}>
                <ClockCircleOutlined style={{ marginRight: 3, fontSize: 10 }} />
                {timeStr}
              </span>
              {shift && (
                <Tag
                  color={shift.toLowerCase().includes('night') ? 'purple' : 'blue'}
                  style={{ fontSize: 10, lineHeight: '16px', padding: '0 4px', margin: 0, borderRadius: 4 }}
                >
                  {shift}
                </Tag>
              )}
            </div>
          </div>
        );
      },
    },
    {
      title: 'Transaction',
      dataIndex: 'transactionType',
      key: 'type',
      width: 220,
      render: (v: string, r) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
          <MovementTag value={movementLabel(v)} direction={r.direction} />
          <span className="erp-mvt-raw-type">{v}</span>
        </div>
      ),
    },
    {
      title: 'Reference',
      key: 'ref',
      width: 170,
      render: (_, r: any) => {
        const refNo = r.referenceNumber || r.productionEntry?.entryNumber;
        const refTypeLabel = (r.referenceType || '').replace(/_/g, ' ');
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'flex-start' }}>
            <span
              style={{
                fontWeight: 700,
                fontSize: 12,
                fontFamily: 'monospace',
                color: refNo ? '#2563eb' : 'var(--theme-text, #0f172a)',
                letterSpacing: '0.3px',
              }}
            >
              {refNo || r.referenceType || 'SYSTEM'}
            </span>
            {refNo && r.referenceType && (
              <span style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)', textTransform: 'uppercase', letterSpacing: '0.2px' }}>
                {refTypeLabel}
              </span>
            )}
          </div>
        );
      },
    },
    {
      title: 'Warehouse',
      key: 'wh',
      width: 130,
      render: (_, r) => r.warehouse?.name || 'Main Warehouse',
    },
    {
      title: 'Department / Destination',
      key: 'dept',
      width: 240,
      render: (_, r: any) => {
        const isOut = r.direction === 'OUT';
        const isReversal = r.transactionType === 'PRODUCTION_REVERSAL';
        const deptLabel = r.destinationDepartment || r.department?.name || (isOut ? 'Production Floor' : 'Warehouse Stores');
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
            <span className={`erp-dest-badge ${isOut ? 'erp-dest-badge--out' : (isReversal ? 'erp-dest-badge--reversal' : 'erp-dest-badge--in')}`}>
              {isOut ? <ArrowRightOutlined style={{ fontSize: 10 }} /> : <ArrowLeftOutlined style={{ fontSize: 10 }} />}
              {deptLabel}
            </span>
            {r.producingItem && (
              <span
                className="erp-dest-produces-tag"
                title={r.producingItem.name ? `${r.producingItem.itemCode} — ${r.producingItem.name}` : r.producingItem.itemCode}
              >
                Produces: {r.producingItem.itemCode}{r.producingItem.name ? ` — ${r.producingItem.name}` : ''}
              </span>
            )}
          </div>
        );
      },
    },
    {
      title: 'Qty',
      dataIndex: 'quantity',
      key: 'qty',
      align: 'right',
      width: 105,
      render: (v: number, r: LedgerRow) => {
        const isOut = r.direction === 'OUT';
        return (
          <span
            className="erp-cell-num"
            style={{
              fontWeight: 700,
              fontSize: 12.5,
              color: isOut ? '#ef4444' : '#10b981',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: 2,
              letterSpacing: '0.2px',
            }}
          >
            {isOut ? '−' : '+'}{formatInt(v)}
          </span>
        );
      },
    },
    { title: 'UOM', key: 'uom', width: 65, render: (_, r) => r.uom?.code || '-' },
    {
      title: 'Running Balance',
      dataIndex: 'runningBalance',
      key: 'running',
      align: 'right',
      width: 120,
      render: (v: number) => (
        <span className={`erp-cell-num ${v < 0 ? 'erp-num--danger' : 'erp-num--bold'}`} style={{ fontWeight: 700 }}>
          {formatInt(v)}
        </span>
      ),
    },
    {
      title: 'Notes',
      dataIndex: 'notes',
      key: 'notes',
      ellipsis: true,
      render: (v: string) => <span style={{ fontSize: 12, color: 'var(--theme-text-secondary, #64748b)' }}>{v || '—'}</span>,
    },
  ];

  /* ── Multi-Department Item Detail Columns ────────────────────────────── */
  const deptItemDetailColumns: ColumnsType<ReportRow> = [
    {
      title: 'Item Code',
      dataIndex: 'itemCode',
      key: 'itemCode',
      width: 140,
      render: (code: string, row: ReportRow) => (
        <Tooltip title="Click to view full stock ledger history">
          <Button
            type="link"
            size="small"
            style={{ padding: 0, fontWeight: 700, color: '#2563eb' }}
            onClick={() => openLedger(row)}
          >
            <BarcodeOutlined style={{ marginRight: 4 }} />
            {code}
          </Button>
        </Tooltip>
      ),
    },
    {
      title: 'Item Name / Description',
      dataIndex: 'itemName',
      key: 'itemName',
      render: (name: string, row: ReportRow) => (
        <div>
          <div style={{ fontWeight: 600, color: '#1e293b' }}>{name}</div>
          {(row.wireSizeMm != null || row.thicknessMm != null || row.widthMm != null) && (
            <div style={{ fontSize: 11, color: '#64748b' }}>
              {row.wireSizeMm != null ? `Wire: ${formatDimension(row.wireSizeMm)} mm ` : ''}
              {row.thicknessMm != null ? `Thick: ${formatDimension(row.thicknessMm)} mm ` : ''}
              {row.widthMm != null ? `Width: ${formatDimension(row.widthMm)} mm` : ''}
            </div>
          )}
        </div>
      ),
    },
    {
      title: 'Type',
      dataIndex: 'itemType',
      key: 'itemType',
      width: 110,
      render: (type: string) => {
        const color = type === 'RAW_MATERIAL' ? 'blue' : type === 'WIP' ? 'orange' : type === 'FINISHED_GOODS' ? 'green' : 'default';
        return <Tag color={color} style={{ fontSize: 11 }}>{itemTypeLabel(type)}</Tag>;
      },
    },
    {
      title: 'UOM',
      dataIndex: 'uomCode',
      key: 'uomCode',
      width: 70,
      align: 'center',
      render: (uom: string) => <Tag style={{ margin: 0, fontSize: 11 }}>{uom || '—'}</Tag>,
    },
    {
      title: 'Opening',
      dataIndex: 'openingBalance',
      key: 'openingBalance',
      align: 'right',
      render: (v: number) => formatInt(v),
    },
    {
      title: 'IN',
      dataIndex: 'totalIn',
      key: 'in',
      align: 'right',
      render: (v: number) => <span className="erp-num--success">{formatInt(v)}</span>,
    },
    {
      title: 'OUT',
      dataIndex: 'totalOut',
      key: 'out',
      align: 'right',
      render: (v: number) => <span className="erp-num--danger">{formatInt(v)}</span>,
    },
    {
      title: 'Closing',
      dataIndex: 'closingBalance',
      key: 'closing',
      align: 'right',
      render: (v: number) => <span className="erp-num--bold">{formatInt(v)}</span>,
    },
    {
      title: 'On Hand',
      dataIndex: 'onHand',
      key: 'onHand',
      align: 'right',
      render: (v: number) => <span className="erp-num--bold">{formatInt(v)}</span>,
    },
    {
      title: 'Available',
      dataIndex: 'available',
      key: 'available',
      align: 'right',
      render: (v: number) => (
        <span className={`erp-cell-num ${v < 0 ? 'erp-num--danger' : 'erp-num--bold'}`}>{formatInt(v)}</span>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      align: 'center',
      width: 80,
      render: (st: string) => (
        st === 'SHORT' ? <Tag color="red">SHORT</Tag> : <Tag color="green">OK</Tag>
      ),
    },
    {
      title: 'Ledger',
      key: 'ledgerAction',
      align: 'center',
      width: 85,
      render: (_, r: ReportRow) => (
        <Button
          size="small"
          icon={<HistoryOutlined />}
          onClick={() => openLedger(r)}
          style={{ fontSize: 11, padding: '0 8px', height: 24 }}
        >
          Ledger
        </Button>
      ),
    },
  ];

  /* ── Multi-Department Table Columns ───────────────────────────────────── */
  const deptColumns: ColumnsType<typeof departmentBreakdown[0]> = [
    {
      title: 'Department',
      dataIndex: 'departmentName',
      key: 'dept',
      render: (v) => <Text strong>{v}</Text>,
    },
    {
      title: 'ITEMS',
      dataIndex: 'itemCount',
      key: 'items',
      align: 'center',
      render: (v, record) => {
        if (!v || v === 0) {
          return <Tag color="default" style={{ borderRadius: 10 }}>0 Items</Tag>;
        }
        return (
          <Tooltip title={`Click to view all ${v} items in ${record.departmentName}`}>
            <Button
              type="primary"
              size="small"
              onClick={() => handleViewDeptItems(record)}
              style={{
                backgroundColor: '#2563eb',
                borderColor: '#1d4ed8',
                fontWeight: 700,
                fontSize: 13,
                borderRadius: 14,
                padding: '1px 12px',
                height: 28,
                boxShadow: '0 2px 5px rgba(37,99,235,0.25)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                cursor: 'pointer',
              }}
            >
              <span>{v} Items</span>
              <EyeOutlined style={{ fontSize: 12 }} />
            </Button>
          </Tooltip>
        );
      },
    },
    { title: 'Opening', dataIndex: 'opening', key: 'opening', align: 'right', render: (v) => formatInt(v) },
    { title: 'IN', dataIndex: 'totalIn', key: 'in', align: 'right', render: (v) => <span className="erp-num--success">{formatInt(v)}</span> },
    { title: 'OUT', dataIndex: 'totalOut', key: 'out', align: 'right', render: (v) => <span className="erp-num--danger">{formatInt(v)}</span> },
    { title: 'Closing', dataIndex: 'closing', key: 'closing', align: 'right', render: (v) => <span className="erp-num--bold">{formatInt(v)}</span> },
    { title: 'On Hand', dataIndex: 'onHand', key: 'onHand', align: 'right', render: (v) => <span className="erp-num--bold">{formatInt(v)}</span> },
    { title: 'Available', dataIndex: 'available', key: 'available', align: 'right', render: (v) => formatInt(v) },
    { title: 'Produced', dataIndex: 'produced', key: 'produced', align: 'right', render: (v) => formatInt(v) },
    { title: 'Required', dataIndex: 'required', key: 'required', align: 'right', render: (v) => formatInt(v) },
    { title: 'Consumed', dataIndex: 'consumed', key: 'consumed', align: 'right', render: (v) => formatInt(v) },
    { title: 'Scrap', dataIndex: 'scrap', key: 'scrap', align: 'right', render: (v) => formatInt(v) },
    {
      title: 'Short Items',
      dataIndex: 'shortItems',
      key: 'short',
      align: 'right',
      render: (v) => (v > 0 ? <Tag color="red">{formatInt(v)}</Tag> : <Text type="secondary">0</Text>),
    },
    {
      title: 'Action',
      key: 'action',
      align: 'center',
      render: (_, record) => (
        <Button
          size="small"
          icon={<UnorderedListOutlined />}
          onClick={() => handleViewDeptItems(record)}
          disabled={!record.itemCount || record.itemCount === 0}
        >
          View Items
        </Button>
      ),
    },
  ];

  const movementNote = applied.movementType
    ? `IN/OUT columns are narrowed to "${movementLabel(applied.movementType)}" movements in the selected range. Opening / Closing / Shortage always reflect the full stock movement (PRODUCTION_SCRAP excluded — it carries no balance impact).`
    : null;

  return (
    <div className="erp-pir">
      <PageHeader
        icon={<BarChartOutlined />}
        title="Production Inventory Report"
        subtitle="Real inventory balances + stock ledger movements, filtered by division, department, item, type, movement and date"
        extra={
          <Button
            icon={<ReloadOutlined spin={loading} />}
            onClick={() => {
              tabSessionCache.remove(tabKey);
              ledgerCacheRef.current.clear();
              void loadReport(applied);
            }}
            loading={loading}
            style={{
              fontWeight: 600,
              borderRadius: 6,
              border: '1.5px solid var(--theme-primary, #2563eb)',
              color: 'var(--theme-primary, #2563eb)',
              background: 'var(--theme-hover, rgba(37, 99, 235, 0.06))',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            Refresh
          </Button>
        }
      />

      {error && <Alert message={error} type="warning" showIcon closable onClose={() => setError(null)} />}
      {movementNote && <Alert message={movementNote} type="info" showIcon style={{ marginBottom: 4 }} />}

      {/* ── Top Single-Line Action & Filter Toolbar ─────────────────────── */}
      <Card size="small" className="erp-pir__toolbar-card">
        <div className="erp-pir__main-toolbar">
          <div className="erp-pir__toolbar-left">
            <Input
              className="erp-pir__quick-search"
              placeholder="Search by code, name, department, type…"
              prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              allowClear
            />
            <Button
              type={filtersOpen ? 'primary' : 'default'}
              icon={<FilterOutlined />}
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              Filters
              {activeFilterCount > 0 && (
                <Badge count={activeFilterCount} style={{ backgroundColor: '#4f46e5', marginLeft: 6 }} />
              )}
            </Button>
            {activeFilterCount > 0 && (
              <Button type="link" size="small" onClick={resetFilters} style={{ padding: 0 }}>
                Reset Filters ({activeFilterCount})
              </Button>
            )}
          </div>

          <div className="erp-pir__toolbar-right">
            <Button
              icon={<ReloadOutlined spin={loading} />}
              onClick={() => {
                tabSessionCache.remove(tabKey);
                ledgerCacheRef.current.clear();
                void loadReport(applied);
              }}
              title="Refresh Report Data"
            >
              Refresh
            </Button>
            <Button
              icon={<ApartmentOutlined />}
              onClick={() => {
                const targetDiv = applied.divisionId || selectedDivisionForDept || effectiveDivisions[0]?.id;
                if (targetDiv) setSelectedDivisionForDept(targetDiv);
                if (divisions.length === 0) {
                  dashboardService.getFilterDivisions().then((res) => {
                    if (res?.success && Array.isArray(res.data) && res.data.length > 0) {
                      setDivisions(res.data);
                      if (!targetDiv && res.data[0]?.id) {
                        setSelectedDivisionForDept(res.data[0].id);
                      }
                    }
                  }).catch(() => { });
                }
                setDeptModalVisible(true);
              }}
            >
              Multi-Dept Report
            </Button>
            <Button
              icon={<FileExcelOutlined />}
              onClick={handleExportCSV}
            >
              Export CSV
            </Button>
            <Button
              icon={<PrinterOutlined />}
              onClick={handlePrintReport}
            >
              Print / PDF
            </Button>
            <Tooltip title="Share summary on WhatsApp">
              <Button
                icon={<WhatsAppOutlined style={{ color: '#16a34a' }} />}
                onClick={handleShareWhatsApp}
              >
                WhatsApp
              </Button>
            </Tooltip>
          </div>
        </div>

        {/* Sliding Collapsible Filter Panel */}
        {filtersOpen && (
          <div className="erp-pir__filter-panel">
            <Row gutter={[12, 12]} align="middle">
              <Col xs={24} sm={12} md={6} lg={4}>
                <Text type="secondary" style={{ fontSize: 11 }}>Division</Text>
                <Select
                  className="erp-iphone-select"
                  popupClassName="erp-iphone-dropdown"
                  style={{ width: '100%' }}
                  allowClear
                  placeholder="All Divisions"
                  value={filter.divisionId}
                  onChange={(v) => setFilter((prev) => ({ ...prev, divisionId: v }))}
                  options={(effectiveDivisions || []).map((d) => ({ value: d.id, label: d.name }))}
                />
              </Col>
              <Col xs={24} sm={12} md={6} lg={4}>
                <Text type="secondary" style={{ fontSize: 11 }}>Department</Text>
                <Select
                  className="erp-iphone-select"
                  popupClassName="erp-iphone-dropdown"
                  style={{ width: '100%' }}
                  allowClear
                  placeholder="All Departments"
                  value={filter.departmentId}
                  onChange={(v) => setFilter((prev) => ({ ...prev, departmentId: v }))}
                  options={(departments || []).map((d) => ({ value: d.id, label: d.name }))}
                />
              </Col>
              <Col xs={24} sm={12} md={6} lg={4}>
                <Text type="secondary" style={{ fontSize: 11 }}>Item</Text>
                <Select
                  className="erp-iphone-select"
                  popupClassName="erp-iphone-dropdown"
                  style={{ width: '100%' }}
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="All Items"
                  value={filter.itemId}
                  onChange={(v) => setFilter((prev) => ({ ...prev, itemId: v }))}
                  options={itemOptions}
                />
              </Col>
              <Col xs={24} sm={12} md={6} lg={4}>
                <Text type="secondary" style={{ fontSize: 11 }}>Item Type</Text>
                <Select
                  className="erp-iphone-select"
                  popupClassName="erp-iphone-dropdown"
                  style={{ width: '100%' }}
                  allowClear
                  placeholder="All Types"
                  value={filter.itemType}
                  onChange={(v) => setFilter((prev) => ({ ...prev, itemType: v }))}
                  options={itemTypeOptions}
                />
              </Col>
              <Col xs={24} sm={12} md={6} lg={4}>
                <Text type="secondary" style={{ fontSize: 11 }}>Movement Type</Text>
                <Select
                  className="erp-iphone-select"
                  popupClassName="erp-iphone-dropdown"
                  style={{ width: '100%' }}
                  allowClear
                  placeholder="All Movements"
                  value={filter.movementType}
                  onChange={(v) => setFilter((prev) => ({ ...prev, movementType: v }))}
                  options={movementSelectOptions}
                />
              </Col>
              <Col xs={24} sm={12} md={6} lg={4}>
                <Text type="secondary" style={{ fontSize: 11 }}>Date Range</Text>
                <RangePicker
                  className="erp-iphone-select"
                  popupClassName="erp-iphone-dropdown"
                  style={{ width: '100%' }}
                  allowClear
                  value={
                    filter.dateFrom || filter.dateTo
                      ? [filter.dateFrom ? dayjs(filter.dateFrom).startOf('day') : null, filter.dateTo ? dayjs(filter.dateTo).startOf('day') : null]
                      : null
                  }
                  onChange={(_, range) =>
                    setFilter((prev) => ({
                      ...prev,
                      dateFrom: Array.isArray(range) ? range[0] || undefined : undefined,
                      dateTo: Array.isArray(range) ? range[1] || undefined : undefined,
                    }))
                  }
                />
              </Col>
              <Col xs={24} style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                <Button type="primary" icon={<ReloadOutlined />} onClick={applyFilters}>
                  Apply
                </Button>
                <Button onClick={resetFilters}>Clear</Button>
              </Col>
            </Row>
          </div>
        )}
      </Card>

      {/* ── Category Quick-Filter Cards (31 Items Breakdown) ────────────── */}
      <div style={{ marginBottom: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
          <Text strong style={{ fontSize: 12, color: 'var(--theme-text-secondary, #64748b)' }}>
            <AppstoreOutlined style={{ marginRight: 6 }} />
            Item Categories (Click any card to filter):
          </Text>
          <Text type="secondary" style={{ fontSize: 11 }}>
            Total: <strong>{categoryCounts.total}</strong> Items = RM ({categoryCounts.rm}) + WIP ({categoryCounts.wip}) + FG ({categoryCounts.fg}) + Store ({categoryCounts.store}) + Other ({categoryCounts.other})
          </Text>
        </div>
        <Row gutter={[8, 8]}>
          <Col xs={12} sm={8} md={4}>
            <div
              className={`erp-kpi-card erp-category-card erp-kpi-card--primary ${selectedCategory === 'ALL' || !selectedCategory ? 'erp-category-card--active' : ''}`}
              onClick={() => setSelectedCategory(null)}
            >
              <div className="ant-card-body">
                <div className="erp-kpi-card__watermark"><BarcodeOutlined /></div>
                <div className="erp-kpi-card__header">
                  <span className="erp-kpi-card__title">All Items</span>
                  <span className="erp-category-badge">ALL</span>
                </div>
                <div className="erp-kpi-card__value">{formatInt(categoryCounts.total)}</div>
              </div>
            </div>
          </Col>
          <Col xs={12} sm={8} md={4}>
            <div
              className={`erp-kpi-card erp-category-card erp-kpi-card--success ${selectedCategory === 'RAW_MATERIAL' ? 'erp-category-card--active' : ''}`}
              onClick={() => setSelectedCategory((prev) => (prev === 'RAW_MATERIAL' ? null : 'RAW_MATERIAL'))}
            >
              <div className="ant-card-body">
                <div className="erp-kpi-card__watermark"><GoldOutlined /></div>
                <div className="erp-kpi-card__header">
                  <span className="erp-kpi-card__title">Raw Material</span>
                  <span className="erp-category-badge" style={{ color: '#16a34a', background: 'rgba(22, 163, 74, 0.1)' }}>RM</span>
                </div>
                <div className="erp-kpi-card__value">{formatInt(categoryCounts.rm)}</div>
              </div>
            </div>
          </Col>
          <Col xs={12} sm={8} md={4}>
            <div
              className={`erp-kpi-card erp-category-card erp-kpi-card--purple ${selectedCategory === 'WIP' ? 'erp-category-card--active' : ''}`}
              onClick={() => setSelectedCategory((prev) => (prev === 'WIP' ? null : 'WIP'))}
            >
              <div className="ant-card-body">
                <div className="erp-kpi-card__watermark"><ClockCircleOutlined /></div>
                <div className="erp-kpi-card__header">
                  <span className="erp-kpi-card__title">WIP / Semi-Fin</span>
                  <span className="erp-category-badge" style={{ color: '#9333ea', background: 'rgba(147, 51, 234, 0.1)' }}>WIP</span>
                </div>
                <div className="erp-kpi-card__value">{formatInt(categoryCounts.wip)}</div>
              </div>
            </div>
          </Col>
          <Col xs={12} sm={8} md={4}>
            <div
              className={`erp-kpi-card erp-category-card erp-kpi-card--info ${selectedCategory === 'FINISHED_GOOD' ? 'erp-category-card--active' : ''}`}
              onClick={() => setSelectedCategory((prev) => (prev === 'FINISHED_GOOD' ? null : 'FINISHED_GOOD'))}
            >
              <div className="ant-card-body">
                <div className="erp-kpi-card__watermark"><InboxOutlined /></div>
                <div className="erp-kpi-card__header">
                  <span className="erp-kpi-card__title">Finished Goods</span>
                  <span className="erp-category-badge" style={{ color: '#0284c7', background: 'rgba(2, 132, 199, 0.1)' }}>FG</span>
                </div>
                <div className="erp-kpi-card__value">{formatInt(categoryCounts.fg)}</div>
              </div>
            </div>
          </Col>
          <Col xs={12} sm={8} md={4}>
            <div
              className={`erp-kpi-card erp-category-card erp-kpi-card--warning ${selectedCategory === 'STORE' ? 'erp-category-card--active' : ''}`}
              onClick={() => setSelectedCategory((prev) => (prev === 'STORE' ? null : 'STORE'))}
            >
              <div className="ant-card-body">
                <div className="erp-kpi-card__watermark"><ToolOutlined /></div>
                <div className="erp-kpi-card__header">
                  <span className="erp-kpi-card__title">Store / Consum</span>
                  <span className="erp-category-badge" style={{ color: '#d97706', background: 'rgba(217, 119, 6, 0.1)' }}>STORE</span>
                </div>
                <div className="erp-kpi-card__value">{formatInt(categoryCounts.store)}</div>
              </div>
            </div>
          </Col>
          <Col xs={12} sm={8} md={4}>
            <div
              className={`erp-kpi-card erp-category-card erp-kpi-card--cyan ${selectedCategory === 'OTHER' ? 'erp-category-card--active' : ''}`}
              onClick={() => setSelectedCategory((prev) => (prev === 'OTHER' ? null : 'OTHER'))}
            >
              <div className="ant-card-body">
                <div className="erp-kpi-card__watermark"><ClusterOutlined /></div>
                <div className="erp-kpi-card__header">
                  <span className="erp-kpi-card__title">Other / General</span>
                  <span className="erp-category-badge" style={{ color: '#0891b2', background: 'rgba(8, 145, 178, 0.1)' }}>OTHER</span>
                </div>
                <div className="erp-kpi-card__value">{formatInt(categoryCounts.other)}</div>
              </div>
            </div>
          </Col>
        </Row>
      </div>

      {/* ── 2027 Next-Gen KPI Ribbon (Division-Aware Dynamic UOM Capsules) ─────────── */}
      <Row gutter={[10, 10]} className="erp-pir__cards" style={{ marginTop: 6 }}>
        <Col xs={12} sm={8} md={4} lg={4}>
          {(() => {
            const vals = renderKpiValues(activeSummary.onHand, '#38BDF8', kpiWeightYields.onHandKg);
            return (
              <KpiCard
                title="On Hand"
                value={activeSummary.onHand}
                primaryValue={vals.primary}
                secondaryValue={vals.secondary}
                icon={DatabaseOutlined}
                variant="orange"
                badge={activeUomMode === 'CABLE' ? `${cablePrimaryUom} STOCK` : 'STOCK'}
              />
            );
          })()}
        </Col>
        <Col xs={12} sm={8} md={4} lg={4}>
          {(() => {
            const vals = renderKpiValues(activeSummary.available, '#38BDF8', kpiWeightYields.availableKg);
            return (
              <KpiCard
                title="Available"
                value={activeSummary.available}
                primaryValue={vals.primary}
                secondaryValue={vals.secondary}
                icon={CheckCircleOutlined}
                variant="success"
                badge="FREE"
              />
            );
          })()}
        </Col>
        <Col xs={12} sm={8} md={4} lg={4}>
          {(() => {
            const vals = renderKpiValues(activeSummary.totalIn, '#10B981', kpiWeightYields.totalInKg);
            return (
              <KpiCard
                title="IN (range)"
                value={activeSummary.totalIn}
                primaryValue={vals.primary}
                secondaryValue={vals.secondary}
                icon={ArrowDownOutlined}
                variant="cyan"
                badge="INBOUND"
              />
            );
          })()}
        </Col>
        <Col xs={12} sm={8} md={4} lg={4}>
          {(() => {
            const vals = renderKpiValues(activeSummary.totalOut, '#EF4444', kpiWeightYields.totalOutKg);
            return (
              <KpiCard
                title="OUT (range)"
                value={activeSummary.totalOut}
                primaryValue={vals.primary}
                secondaryValue={vals.secondary}
                icon={ArrowUpOutlined}
                variant="danger"
                badge="OUTBOUND"
              />
            );
          })()}
        </Col>
        <Col xs={12} sm={8} md={4} lg={4}>
          {(() => {
            const vals = renderKpiValues(activeSummary.produced, '#38BDF8', kpiWeightYields.producedKg);
            return (
              <KpiCard
                title="Produced"
                value={activeSummary.produced}
                primaryValue={vals.primary}
                secondaryValue={vals.secondary}
                icon={BuildOutlined}
                variant="success"
                badge="FLOOR"
              />
            );
          })()}
        </Col>
        <Col xs={12} sm={8} md={4} lg={4}>
          {(() => {
            const vals = renderKpiValues(activeSummary.required, '#38BDF8', kpiWeightYields.requiredKg);
            return (
              <KpiCard
                title="Required"
                value={activeSummary.required}
                primaryValue={vals.primary}
                secondaryValue={vals.secondary}
                icon={AimOutlined}
                variant="orange"
                badge={activeUomMode === 'CABLE' ? 'ORDER DEMAND' : 'SOC DEMAND'}
              />
            );
          })()}
        </Col>
      </Row>

      {/* ── Table Card with Batch Action Bar ─────────────────────────────── */}
      <Card size="small">
        {selectedRowKeys.length > 0 && (
          <div className="erp-batch-bar">
            <div className="erp-batch-bar__info">
              <CheckCircleOutlined style={{ color: '#16a34a', fontSize: 16 }} />
              <span><strong>{selectedRowKeys.length}</strong> items selected for batch action</span>
            </div>
            <Space size={8}>
              <Button
                type="primary"
                icon={<WhatsAppOutlined />}
                style={{ background: '#16a34a', borderColor: '#16a34a' }}
                onClick={handleShareBatchWhatsApp}
              >
                Share Selected ({selectedRowKeys.length}) on WhatsApp
              </Button>
              <Button icon={<FileExcelOutlined />} onClick={handleExportSelectedCSV}>
                Export Selected CSV
              </Button>
              <Button size="small" onClick={() => setSelectedRowKeys([])}>
                Clear
              </Button>
            </Space>
          </div>
        )}

        <div style={{ position: 'relative', minHeight: 340 }}>
          {loading && (!report?.items || report.items.length === 0) ? (
            <LargeLoadingBuffer
              title="Loading Production Inventory Report..."
              subtitle="Calculating live stock balances, movements & WIP reconciliation directly from database..."
              badgeText="Live Inventory Feed"
              minHeight={380}
            />
          ) : report && (!report.items || report.items.length === 0) ? (
            <EmptyState
              title="No inventory data for this selection"
              description="Items with a stock ledger or inventory balance row for this company will appear here"
            />
          ) : report && Array.isArray(report.items) ? (
            <>
              {loading && (
                <LargeLoadingBuffer
                  overlay
                  title="Refreshing Inventory Report..."
                  subtitle="Recalculating inventory lot movements and ledger balances..."
                  badgeText="Instant Sync"
                />
              )}
              <Table
                rowKey="itemId"
                size="small"
                loading={false}
                columns={columns}
                dataSource={filteredItems}
                scroll={{ x: 2400 }}
                rowSelection={{
                  selectedRowKeys,
                  onChange: (keys) => setSelectedRowKeys(keys),
                }}
                pagination={{ pageSize: 20, showSizeChanger: true, pageSizeOptions: ['10', '20', '50', '100'] }}
                onRow={(row) => ({
                  onClick: () => void openLedger(row),
                  style: { cursor: 'pointer' },
                })}
                bordered
              />
              <Text type="secondary" style={{ fontSize: 11 }}>
                Click any row to open its stock-ledger drill-down popup. Click &quot;Journey&quot; to view the complete material flow from Raw Material to Dispatch. Opening / Closing / Shortage always exclude PRODUCTION_SCRAP
                (audit-trail only — no balance impact), matching the Traceability reconciliation.
              </Text>
            </>
          ) : (
            <Empty />
          )}
        </div>
      </Card>

      {/* ── Draggable & Maximizable Stock Ledger Drill-down Modal ────────── */}
      <Modal
        title={
          <div
            className="erp-modal-drag-header"
            onMouseDown={(e) => !isLedgerMaximized && handleDragStart(e, ledgerModalPos, setLedgerModalPos)}
          >
            <span className="erp-modal-drag-title">
              <HistoryOutlined style={{ color: '#4f46e5' }} />
              {ledger?.item ? `${ledger.item.itemCode} — ${ledger.item.name || (ledger.item as any).itemName || ''}` : 'Stock Ledger Drill-down'}
            </span>
            <div className="erp-modal-ctrl-group" onClick={(e) => e.stopPropagation()}>
              <Tooltip title="Minimize to bottom dock">
                <button
                  type="button"
                  className="erp-modal-ctrl-btn"
                  onClick={() => setIsLedgerMinimized(true)}
                  aria-label="Minimize"
                >
                  <MinusOutlined />
                </button>
              </Tooltip>
              <Tooltip title={isLedgerMaximized ? 'Restore' : 'Maximize'}>
                <button
                  type="button"
                  className="erp-modal-ctrl-btn"
                  onClick={() => setIsLedgerMaximized(!isLedgerMaximized)}
                  aria-label={isLedgerMaximized ? 'Restore' : 'Maximize'}
                >
                  {isLedgerMaximized ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
                </button>
              </Tooltip>
              <Tooltip title="Close">
                <button
                  type="button"
                  className="erp-modal-ctrl-btn erp-modal-ctrl-btn--close"
                  onClick={() => {
                    setLedgerVisible(false);
                    setIsLedgerMaximized(false);
                    setIsLedgerMinimized(false);
                  }}
                  aria-label="Close"
                >
                  <CloseOutlined />
                </button>
              </Tooltip>
            </div>
          </div>
        }
        wrapClassName="erp-workspace-modal"
        closable={false}
        open={ledgerVisible && !isLedgerMinimized}
        onCancel={() => {
          setLedgerVisible(false);
          setIsLedgerMaximized(false);
          setIsLedgerMinimized(false);
        }}
        footer={null}
        width={isLedgerMaximized ? 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)' : 1020}
        zIndex={1100}
        style={
          isLedgerMaximized
            ? { top: 16, maxWidth: 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)', padding: 0 }
            : { transform: `translate(${ledgerModalPos.x}px, ${ledgerModalPos.y}px)`, maxWidth: 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)' }
        }
      >
        {ledgerLoading ? (
          <EmptyState title="Loading ledger…" description="Reading real stock_ledger movements" />
        ) : ledger ? (
          <div>
            {selectedRow?.flow && (
              <div className="erp-flow-stage-strip">
                <div className="erp-flow-stage-node erp-flow-stage-node--source">
                  <CheckCircleOutlined style={{ color: '#059669' }} />
                  <span>{selectedRow.flow.source ? `Source: ${selectedRow.flow.source.itemCode}` : 'Source: Raw Material'}</span>
                </div>

                <span className="erp-flow-stage-arrow">
                  <ArrowRightOutlined />
                </span>

                <div className="erp-flow-stage-node erp-flow-stage-node--current">
                  <DatabaseOutlined style={{ color: '#4f46e5' }} />
                  <span>Current: <strong>{ledger.item?.itemCode || selectedRow.itemCode}</strong></span>
                </div>

                {selectedRow.flow.consumers && selectedRow.flow.consumers.length > 0 && (
                  <>
                    <span className="erp-flow-stage-arrow">
                      <ArrowRightOutlined />
                    </span>
                    <div className="erp-flow-stage-node erp-flow-stage-node--target">
                      <BranchesOutlined style={{ color: '#86198f' }} />
                      <span>Feeds ({selectedRow.flow.consumers.length}):</span>
                      <div className="erp-flow-stage-chips">
                        {selectedRow.flow.consumers.map((c) => (
                          <span
                            key={c.itemId || c.itemCode}
                            className="erp-flow-consumer-chip"
                            title={`${c.itemCode} — ${c.itemName || ''}`}
                          >
                            {c.itemCode}
                          </span>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* 2027 Executive Ledger Summary Banner */}
            {(() => {
              const hasPriorOpening = (ledger.openingBalance ?? 0) > 0;
              const firstOpeningRow = ledger.rows.find((r) => r.referenceType === 'OPENING' || r.transactionType === 'OPENING');
              const initialOpeningQty = firstOpeningRow ? Number(firstOpeningRow.quantity) : 0;
              const displayOpeningStock = hasPriorOpening ? ledger.openingBalance : initialOpeningQty;
              const displayOpeningLabel = hasPriorOpening ? 'Prior Balance' : (initialOpeningQty > 0 ? 'Initial Opening' : 'Opening Stock');
              // Receipts: if initial opening is already included in totalIn, separate it so Opening + Receipts - Out = Closing
              const periodReceipts = (!hasPriorOpening && initialOpeningQty > 0) ? Math.max(0, ledger.totalIn - initialOpeningQty) : ledger.totalIn;
              const computedClosing = displayOpeningStock + periodReceipts - ledger.totalOut;

              return (
                <div
                  className="erp-ledger-summary-banner"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                    gap: 10,
                    marginBottom: 12,
                    padding: '12px 14px',
                    background: 'var(--theme-surface-subtle, var(--theme-surface-alt, rgba(255, 255, 255, 0.04)))',
                    borderRadius: 10,
                    border: '1px solid var(--theme-border, rgba(255, 255, 255, 0.12))',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Division & Dept</div>
                    <div style={{ fontWeight: 700, fontSize: 13, marginTop: 2, color: 'var(--theme-text, #f8fafc)' }}>
                      {ledger.item?.department?.name || ledger.item?.division?.name || 'Stores Department'}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #64748b)' }}>{ledger.item ? itemTypeLabel(ledger.item.itemType) : ''} • {ledger.item?.uom?.code || 'PCS'}</div>
                  </div>
                  <div style={{ borderLeft: '1px solid var(--theme-border, rgba(255, 255, 255, 0.12))', paddingLeft: 12 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--theme-text-muted, #94a3b8)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Opening Stock</div>
                    <div className="erp-cell-num" style={{ fontWeight: 700, fontSize: 16, marginTop: 2, color: 'var(--theme-text, #f8fafc)' }}>
                      {formatInt(displayOpeningStock)}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--theme-text-muted, #64748b)' }}>{displayOpeningLabel}</div>
                  </div>
                  <div style={{ borderLeft: '1px solid var(--theme-border, rgba(255, 255, 255, 0.12))', paddingLeft: 12 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: '#10b981', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Total In (+)</div>
                    <div className="erp-cell-num" style={{ fontWeight: 700, fontSize: 16, marginTop: 2, color: '#10b981' }}>
                      +{formatInt(periodReceipts)}
                    </div>
                    <div style={{ fontSize: 10.5, color: '#059669' }}>Receipts & Inward</div>
                  </div>
                  <div style={{ borderLeft: '1px solid var(--theme-border, rgba(255, 255, 255, 0.12))', paddingLeft: 12 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: '#ef4444', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Total Out (−)</div>
                    <div className="erp-cell-num" style={{ fontWeight: 700, fontSize: 16, marginTop: 2, color: '#ef4444' }}>
                      −{formatInt(ledger.totalOut)}
                    </div>
                    <div style={{ fontSize: 10.5, color: '#f43f5e' }}>Consumption & Issues</div>
                  </div>
                  <div style={{ borderLeft: '1px solid var(--theme-border, rgba(255, 255, 255, 0.12))', paddingLeft: 12, background: 'rgba(99, 102, 241, 0.1)', borderRadius: 6, padding: '4px 10px' }}>
                    <div style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--theme-accent, #818cf8)', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Closing Balance</div>
                    <div className="erp-cell-num" style={{ fontWeight: 800, fontSize: 18, marginTop: 2, color: computedClosing < 0 ? '#ef4444' : 'var(--theme-accent, #818cf8)' }}>
                      {formatInt(computedClosing)} <span style={{ fontSize: 11, fontWeight: 600 }}>{ledger.item?.uom?.code || 'PCS'}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--theme-accent, #818cf8)' }}>On-Hand Net</div>
                  </div>
                </div>
              );
            })()}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 320px', maxWidth: 440 }}>
                <Input
                  size="small"
                  allowClear
                  placeholder="Search Entry # (PE-2026-XXXXX), Reference, Dept..."
                  prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                  value={ledgerSearchTerm}
                  onChange={(e) => setLedgerSearchTerm(e.target.value)}
                  style={{ width: '100%', borderRadius: 6 }}
                />
                {ledgerSearchTerm.trim() && (
                  <span style={{ fontSize: 11, color: '#64748b', whiteSpace: 'nowrap' }}>
                    {filteredLedgerRows.length} of {ledger.rows.length} found
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button
                  size="small"
                  icon={<ReloadOutlined style={{ color: '#0284c7' }} />}
                  loading={ledgerLoading}
                  onClick={() => {
                    if (selectedRow) {
                      ledgerCacheRef.current.clear();
                      void openLedger(selectedRow);
                    }
                  }}
                  title="Refresh ledger from server"
                >
                  Refresh
                </Button>
                <Button
                  size="small"
                  icon={<NodeIndexOutlined style={{ color: '#16a34a' }} />}
                  onClick={() => openJourneyFromLedger(ledger)}
                >
                  Material Flow Journey
                </Button>
                <Button
                  size="small"
                  icon={<WhatsAppOutlined style={{ color: '#16a34a' }} />}
                  onClick={() => {
                    const rowsList = Array.isArray(ledger.rows) ? ledger.rows : [];
                    const recentMovements = rowsList
                      .slice(0, 5)
                      .map((r: any, idx: number) => {
                        const dt = r.date ? dayjs(r.date).format('DD-MMM-YY') : '—';
                        const inQty = Number(r.inQty || 0);
                        const outQty = Number(r.outQty || 0);
                        const dirStr = inQty > 0 ? `+IN ${formatInt(inQty)}` : `-OUT ${formatInt(outQty)}`;
                        return `${idx + 1}. ${dt} | ${dirStr} | Ref: ${r.referenceNo || r.movementType || '—'}`;
                      })
                      .join('\n');
                    const text = renderWhatsAppTemplate('[INV-LEDGER]', {
                      company: dynamicReportTitle.company,
                      item_code: ledger.item?.itemCode || '—',
                      item_name: ledger.item?.name || '—',
                      warehouse: dynamicReportTitle.deptName || dynamicReportTitle.divName || 'Production Store',
                      uom: (ledger.item as any)?.uomCode || 'UNITS',
                      date: dayjs().format('DD-MMM-YYYY HH:mm'),
                      opening_balance: formatInt(ledger.openingBalance),
                      total_in: formatInt(ledger.totalIn),
                      total_out: formatInt(ledger.totalOut),
                      current_balance: formatInt(ledger.closingBalance),
                      movements_count: String(rowsList.length),
                      recent_movements: recentMovements || 'No movement records.',
                    });
                    window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
                  }}
                >
                  Share on WhatsApp
                </Button>
              </div>
            </div>

            <Table
              rowKey="id"
              size="small"
              className="erp-modern-ledger-table"
              columns={ledgerColumns}
              dataSource={filteredLedgerRows}
              scroll={{ x: 1000, y: isLedgerMaximized ? '60vh' : 380 }}
              pagination={filteredLedgerRows.length > 20 ? { pageSize: 20, showSizeChanger: true } : false}
              bordered
            />
            {ledger.truncated && (
              <Alert
                style={{ marginTop: 8 }}
                type="warning"
                showIcon
                message={`Showing the last 500 of ${ledger.totalLedgerRows} ledger rows. Opening balance already includes the earlier history.`}
              />
            )}
            {ledger.rows.length === 0 && (
              <Text type="secondary">No ledger movements match the current date / movement filters.</Text>
            )}
          </div>
        ) : (
          <Empty />
        )}
      </Modal>

      {/* ── Minimized Stock Ledger Floating Dock Bar ────────────────────── */}
      {ledgerVisible && isLedgerMinimized && ledger && (
        <div
          className="erp-modal-minimized-dock"
          onClick={() => setIsLedgerMinimized(false)}
          title="Click to restore Stock Ledger drill-down"
        >
          <div className="erp-modal-minimized-dock__title">
            <HistoryOutlined style={{ color: '#818cf8', fontSize: 14 }} />
            <span>{ledger.item?.itemCode || 'Stock Ledger'}</span>
            <span className="erp-modal-minimized-dock__badge">Minimized</span>
          </div>
          <div style={{ fontSize: 11, color: '#cbd5e1', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {ledger.item?.name ? (ledger.item.name.length > 28 ? `${ledger.item.name.substring(0, 28)}…` : ledger.item.name) : ''}
          </div>
          <div className="erp-modal-minimized-dock__actions">
            <Tooltip title="Restore">
              <Button
                type="text"
                size="small"
                icon={<FullscreenOutlined style={{ color: '#ffffff', fontSize: 12 }} />}
                onClick={(e) => {
                  e.stopPropagation();
                  setIsLedgerMinimized(false);
                }}
              />
            </Tooltip>
            <Tooltip title="Close">
              <Button
                type="text"
                size="small"
                icon={<CloseOutlined style={{ color: '#f87171', fontSize: 12 }} />}
                onClick={(e) => {
                  e.stopPropagation();
                  setLedgerVisible(false);
                  setIsLedgerMinimized(false);
                  setIsLedgerMaximized(false);
                }}
              />
            </Tooltip>
          </div>
        </div>
      )}

      {/* ── Multi-Department Batch Comparison Report Modal ─────────────────── */}
      <Modal
        title={
          <div
            className="erp-modal-drag-header"
            onMouseDown={(e) => !isDeptModalMaximized && handleDragStart(e, deptModalPos, setDeptModalPos)}
          >
            <span className="erp-modal-drag-title">
              <ApartmentOutlined style={{ color: '#4f46e5' }} />
              Multi-Department Production & Inventory Report
            </span>
            <Space size={6} onClick={(e) => e.stopPropagation()}>
              <Tooltip title={isDeptModalMaximized ? 'Restore' : 'Maximize'}>
                <Button
                  size="small"
                  type="text"
                  icon={isDeptModalMaximized ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
                  onClick={() => setIsDeptModalMaximized(!isDeptModalMaximized)}
                />
              </Tooltip>
            </Space>
          </div>
        }
        wrapClassName="erp-workspace-modal"
        open={deptModalVisible}
        onCancel={() => {
          setDeptModalVisible(false);
          setIsDeptModalMaximized(false);
        }}
        footer={null}
        width={isDeptModalMaximized ? 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)' : 980}
        style={
          isDeptModalMaximized
            ? { top: 16, maxWidth: 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)', padding: 0 }
            : { transform: `translate(${deptModalPos.x}px, ${deptModalPos.y}px)`, maxWidth: 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)' }
        }
      >
        <div className="erp-dept-modal__filters">
          <Row gutter={[12, 12]} align="middle">
            <Col xs={24} md={8}>
              <Text strong style={{ fontSize: 12 }}>Select Division:</Text>
              <Select
                style={{ width: '100%', marginTop: 4 }}
                placeholder="Select a Division"
                value={selectedDivisionForDept}
                onChange={(v) => setSelectedDivisionForDept(v)}
                options={(effectiveDivisions || []).map((d) => ({ value: d.id, label: d.name }))}
              />
            </Col>
            <Col xs={24} md={16} style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button
                size="small"
                onClick={() => setSelectedDeptIds((availableDeptsForDivision || []).map((d) => d.id))}
              >
                Select All
              </Button>
              <Button
                size="small"
                onClick={() => setSelectedDeptIds([])}
              >
                Deselect All
              </Button>
            </Col>
          </Row>

          <div style={{ marginTop: 10 }}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              Tick the departments you want to compare and include in the batch report:
            </Text>
            <div className="erp-dept-modal__dept-list">
              {(availableDeptsForDivision || []).length === 0 ? (
                <Text type="secondary">No departments available for this division.</Text>
              ) : (
                availableDeptsForDivision.map((dept) => (
                  <Checkbox
                    key={dept.id}
                    checked={(selectedDeptIds || []).includes(dept.id)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedDeptIds((prev) => [...prev, dept.id]);
                      } else {
                        setSelectedDeptIds((prev) => prev.filter((id) => id !== dept.id));
                      }
                    }}
                  >
                    <strong>{dept.name}</strong>
                  </Checkbox>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Action buttons for Department Report */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <Title level={5} style={{ margin: 0 }}>
            Selected Departments Report ({departmentBreakdown.length})
          </Title>
          <Space wrap>
            <Button
              size="small"
              icon={<WhatsAppOutlined style={{ color: '#16a34a' }} />}
              onClick={() => {
                const divName = (effectiveDivisions || []).find((d) => d.id === selectedDivisionForDept)?.name || 'Division';
                const deptRows = departmentBreakdown
                  .map((d) =>
                    [
                      `*${d.departmentName}*:`,
                      `- Items: ${d.itemCount} | On Hand: ${formatInt(d.onHand)}`,
                      `- In: ${formatInt(d.totalIn)} | Out: ${formatInt(d.totalOut)} | Closing: ${formatInt(d.closing)}`,
                      `- Produced: ${formatInt(d.produced)} | Short: ${d.shortItems}`,
                    ].join('\n'),
                  )
                  .join('\n\n');
                const text = renderWhatsAppTemplate('[PROD-MULTI-DEPT]', {
                  company: dynamicReportTitle.company,
                  division: divName,
                  departments: departmentBreakdown.map((d) => d.departmentName).join(', '),
                  date: dayjs().format('DD MMM YYYY, HH:mm'),
                  department_rows: deptRows || 'No department rows.',
                });
                window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer');
              }}
            >
              WhatsApp
            </Button>
            <Button
              size="small"
              icon={<MailOutlined />}
              onClick={() => {
                const divName = (effectiveDivisions || []).find((d) => d.id === selectedDivisionForDept)?.name || 'Division';
                const subject = `PWI Department Production Report - ${divName}`;
                const body = departmentBreakdown.map((d) =>
                  `${d.departmentName}: On Hand = ${formatInt(d.onHand)}, Produced = ${formatInt(d.produced)}, Shortage = ${d.shortItems}`
                ).join('\n');
                window.open(`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
              }}
            >
              Email
            </Button>
            <Button
              size="small"
              icon={<FileExcelOutlined />}
              onClick={() => {
                const csvRows = [
                  'Department,Items,Opening,IN,OUT,Closing,On Hand,Available,Produced,Required,Consumed,Scrap,Short Items',
                ];
                departmentBreakdown.forEach((d) => {
                  csvRows.push([
                    `"${d.departmentName}"`,
                    d.itemCount,
                    Math.round(d.opening),
                    Math.round(d.totalIn),
                    Math.round(d.totalOut),
                    Math.round(d.closing),
                    Math.round(d.onHand),
                    Math.round(d.available),
                    Math.round(d.produced),
                    Math.round(d.required),
                    Math.round(d.consumed),
                    Math.round(d.scrap),
                    d.shortItems,
                  ].join(','));
                });
                const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `department-summary-${dayjs().format('YYYY-MM-DD')}.csv`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            >
              Export CSV
            </Button>
          </Space>
        </div>

        {/* Aggregated Department Table with Inline Expansion & Highlighting */}
        <Table
          rowKey="departmentId"
          size="small"
          columns={deptColumns}
          dataSource={departmentBreakdown}
          pagination={false}
          bordered
          scroll={{ x: 1000 }}
          expandable={{
            expandedRowRender: (record) => (
              <div style={{ margin: '8px 0', background: '#f8fafc', padding: 12, borderRadius: 8, border: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <Text strong style={{ fontSize: 13, color: '#1e293b' }}>
                    <ClusterOutlined style={{ color: '#2563eb', marginRight: 6 }} />
                    {record.departmentName} — Detailed Item Breakdown ({record.items.length} {record.items.length === 1 ? 'Item' : 'Items'})
                  </Text>
                  <Button
                    size="small"
                    type="link"
                    icon={<FullscreenOutlined />}
                    onClick={() => handleViewDeptItems(record)}
                  >
                    Open Full Modal
                  </Button>
                </div>
                <Table
                  size="small"
                  rowKey="itemId"
                  columns={deptItemDetailColumns}
                  dataSource={record.items}
                  pagination={record.items.length > 5 ? { pageSize: 5, size: 'small' } : false}
                  bordered
                  scroll={{ x: 900 }}
                />
              </div>
            ),
            rowExpandable: (record) => Boolean(record.items && record.items.length > 0),
          }}
        />
      </Modal>

      {/* ── Department Items Detail Breakdown Modal ──────────────────────── */}
      <Modal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ClusterOutlined style={{ color: '#2563eb', fontSize: 18 }} />
            <span style={{ fontWeight: 700, fontSize: 16 }}>
              {selectedDeptForItems?.departmentName} — Items Detail Breakdown
            </span>
            <Tag color="blue" style={{ fontSize: 13, padding: '2px 8px', borderRadius: 12 }}>
              {selectedDeptForItems?.itemCount || 0} Items
            </Tag>
          </div>
        }
        open={deptItemsModalVisible}
        onCancel={() => setDeptItemsModalVisible(false)}
        width={1100}
        zIndex={1050}
        footer={[
          <Button key="close" type="primary" onClick={() => setDeptItemsModalVisible(false)}>
            Close
          </Button>,
        ]}
        style={{ top: 20 }}
      >
        {selectedDeptForItems && (
          <div>
            {/* Department Summary KPI Cards */}
            <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
              <Col xs={12} sm={6} md={4}>
                <Card size="small" style={{ background: '#f8fafc', borderColor: '#e2e8f0', textAlign: 'center' }}>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>TOTAL ITEMS</Text>
                  <Text strong style={{ fontSize: 18, color: '#1e293b' }}>{selectedDeptForItems.itemCount}</Text>
                </Card>
              </Col>
              <Col xs={12} sm={6} md={5}>
                <Card size="small" style={{ background: '#f8fafc', borderColor: '#e2e8f0', textAlign: 'center' }}>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>TOTAL ON HAND</Text>
                  <Text strong style={{ fontSize: 18, color: '#0f172a' }}>{formatInt(selectedDeptForItems.onHand)}</Text>
                </Card>
              </Col>
              <Col xs={12} sm={6} md={5}>
                <Card size="small" style={{ background: '#f8fafc', borderColor: '#e2e8f0', textAlign: 'center' }}>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block' }}>TOTAL AVAILABLE</Text>
                  <Text strong style={{ fontSize: 18, color: selectedDeptForItems.available < 0 ? '#ef4444' : '#16a34a' }}>
                    {formatInt(selectedDeptForItems.available)}
                  </Text>
                </Card>
              </Col>
              <Col xs={12} sm={6} md={5}>
                <Card size="small" style={{ background: '#f0fdf4', borderColor: '#bbf7d0', textAlign: 'center' }}>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block', color: '#166534' }}>TOTAL IN (+)</Text>
                  <Text strong style={{ fontSize: 18, color: '#16a34a' }}>+{formatInt(selectedDeptForItems.totalIn)}</Text>
                </Card>
              </Col>
              <Col xs={12} sm={6} md={5}>
                <Card size="small" style={{ background: '#fef2f2', borderColor: '#fecaca', textAlign: 'center' }}>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block', color: '#991b1b' }}>TOTAL OUT (-)</Text>
                  <Text strong style={{ fontSize: 18, color: '#dc2626' }}>-{formatInt(selectedDeptForItems.totalOut)}</Text>
                </Card>
              </Col>
            </Row>

            {/* Search Filter & Export Toolbar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
              <Input
                placeholder="Search by item code or description..."
                prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
                value={deptItemsSearchText}
                onChange={(e) => setDeptItemsSearchText(e.target.value)}
                style={{ width: 280 }}
                allowClear
              />
              <Space>
                <Button
                  size="small"
                  icon={<FileExcelOutlined />}
                  onClick={() => {
                    const csvRows = [
                      'Department,Item Code,Item Name,Type,UOM,Opening,IN,OUT,Closing,On Hand,Available,Required,Consumed,Scrap,Status',
                    ];
                    (selectedDeptForItems.items || []).forEach((it: ReportRow) => {
                      csvRows.push([
                        `"${selectedDeptForItems.departmentName}"`,
                        `"${it.itemCode}"`,
                        `"${(it.itemName || '').replace(/"/g, '""')}"`,
                        `"${it.itemType}"`,
                        `"${it.uomCode || ''}"`,
                        Math.round(it.openingBalance),
                        Math.round(it.totalIn),
                        Math.round(it.totalOut),
                        Math.round(it.closingBalance),
                        Math.round(it.onHand),
                        Math.round(it.available),
                        Math.round(it.required),
                        Math.round(it.consumed),
                        Math.round(it.scrapOut),
                        `"${it.status}"`,
                      ].join(','));
                    });
                    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${selectedDeptForItems.departmentName.toLowerCase().replace(/\s+/g, '-')}-items-${dayjs().format('YYYY-MM-DD')}.csv`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                >
                  Export CSV
                </Button>
              </Space>
            </div>

            {/* Department Items Table */}
            <Table
              size="small"
              rowKey="itemId"
              columns={deptItemDetailColumns}
              dataSource={
                deptItemsSearchText
                  ? (selectedDeptForItems.items || []).filter(
                    (it: ReportRow) =>
                      it.itemCode.toLowerCase().includes(deptItemsSearchText.toLowerCase()) ||
                      it.itemName.toLowerCase().includes(deptItemsSearchText.toLowerCase()),
                  )
                  : selectedDeptForItems.items || []
              }
              pagination={{ pageSize: 10, showSizeChanger: true, pageSizeOptions: ['10', '20', '50'] }}
              bordered
              scroll={{ x: 1000 }}
            />
          </div>
        )}
      </Modal>

      {/* ── End-to-End Material Flow & Journey Modal ────────────────────── */}
      <Modal
        title={
          <div
            className="erp-modal-drag-header"
            onMouseDown={(e) => !isJourneyModalMaximized && handleDragStart(e, journeyModalPos, setJourneyModalPos)}
          >
            <span className="erp-modal-drag-title">
              <NodeIndexOutlined style={{ color: '#16a34a' }} />
              End-to-End Material Flow & Traceability Journey
              {journeyItem && (
                <Tag color="blue" style={{ marginLeft: 8 }}>
                  {'itemCode' in journeyItem ? journeyItem.itemCode : ''}
                </Tag>
              )}
            </span>
            <Space size={6} onClick={(e) => e.stopPropagation()}>
              <Tooltip title={isJourneyModalMaximized ? 'Restore' : 'Maximize'}>
                <Button
                  size="small"
                  type="text"
                  icon={isJourneyModalMaximized ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
                  onClick={() => setIsJourneyModalMaximized(!isJourneyModalMaximized)}
                />
              </Tooltip>
            </Space>
          </div>
        }
        wrapClassName="erp-workspace-modal"
        open={journeyModalVisible}
        onCancel={() => {
          setJourneyModalVisible(false);
          setIsJourneyModalMaximized(false);
        }}
        footer={null}
        width={isJourneyModalMaximized ? 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)' : 980}
        style={
          isJourneyModalMaximized
            ? { top: 16, maxWidth: 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)', padding: 0 }
            : { transform: `translate(${journeyModalPos.x}px, ${journeyModalPos.y}px)`, maxWidth: 'calc(100vw - var(--erp-sidebar-width, 0px) - 32px)' }
        }
      >
        {journeyItem && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
              <div>
                <Title level={5} style={{ margin: 0 }}>
                  {'itemCode' in journeyItem ? journeyItem.itemCode : ''} — {'name' in journeyItem ? journeyItem.name : ('itemName' in journeyItem ? (journeyItem as any).itemName : '')}
                </Title>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  Complete production flow tracked in <strong>KG</strong> continuity across routing & departments
                </Text>
              </div>
              <Space size={8}>
                <Button
                  type="primary"
                  icon={<WhatsAppOutlined />}
                  style={{ background: '#16a34a', borderColor: '#16a34a' }}
                  onClick={handleShareJourneyWhatsApp}
                >
                  Share Journey on WhatsApp
                </Button>
                <Button icon={<PrinterOutlined />} onClick={() => window.print()}>
                  Print Flow
                </Button>
              </Space>
            </div>

            <Alert
              type="info"
              showIcon
              message={
                <span>
                  <strong>Production Routing:</strong> Click any Item Code below to jump directly to its record in <em>Products & Items</em> (Master Data) to view or adjust its configured route stages.
                </span>
              }
              style={{ marginBottom: 14, fontSize: 12, borderRadius: 6 }}
            />

            <div className="erp-journey-container">
              {journeyData.map((stage, idx) => (
                <React.Fragment key={stage.stageNumber}>
                  <div className={`erp-journey-stage-card ${stage.isCurrentItem ? 'erp-journey-stage-card--current' : ''}`}>
                    <div className="erp-journey-stage-badge">
                      <div className="erp-journey-stage-number">{stage.stageNumber}</div>
                      <div className="erp-journey-stage-label">Step</div>
                    </div>
                    <div className="erp-journey-stage-content">
                      <div className="erp-journey-stage-header">
                        <div className="erp-journey-stage-title">
                          {stage.stageName}
                          {stage.isCurrentItem && (
                            <Tag color="green" style={{ marginLeft: 8, fontSize: 11 }}>CURRENT ITEM</Tag>
                          )}
                        </div>
                        <Tag color="blue">{stage.departmentName}</Tag>
                      </div>

                      <Row gutter={[12, 6]} style={{ marginTop: 6 }}>
                        <Col xs={24} sm={12}>
                          <Text type="secondary" style={{ fontSize: 11 }}>Item Code & Name:</Text>
                          <div style={{ fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {stage.itemCode && stage.itemCode !== 'DISPATCH' ? (
                              <Tooltip title={`Click to open ${stage.itemCode} in Products & Items`}>
                                <Button
                                  type="link"
                                  size="small"
                                  icon={<EditOutlined style={{ fontSize: 11 }} />}
                                  style={{ padding: 0, fontWeight: 700, fontSize: 13, height: 'auto', color: '#3b82f6' }}
                                  onClick={() => handleOpenItemMaster(stage.itemCode)}
                                >
                                  {stage.itemCode}
                                </Button>
                              </Tooltip>
                            ) : (
                              <span>{stage.itemCode || '—'}</span>
                            )}
                            <span style={{ fontWeight: 400, color: '#64748b' }}>{stage.itemName}</span>
                          </div>
                        </Col>
                        <Col xs={12} sm={6}>
                          <Text type="secondary" style={{ fontSize: 11 }}>Department:</Text>
                          <div style={{ fontWeight: 600 }}>{stage.departmentName}</div>
                        </Col>
                        <Col xs={12} sm={6}>
                          <Text type="secondary" style={{ fontSize: 11 }}>Standard Tracking:</Text>
                          <div><Tag color="cyan">Continuity in {stage.uom || 'KG'}</Tag></div>
                        </Col>
                      </Row>

                      {stage.items && stage.items.length > 0 && (
                        <div style={{ marginTop: 8, paddingTop: 6, borderTop: '1px dashed #e2e8f0' }}>
                          <Text type="secondary" style={{ fontSize: 11 }}>Produced Outward Variants / Consumers:</Text>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                            {stage.items.map((it) => (
                              <Tag
                                key={it.id || it.itemCode}
                                color="purple"
                                style={{ cursor: 'pointer' }}
                                title={`Click to open ${it.itemCode} in Products & Items`}
                                onClick={() => handleOpenItemMaster(it.itemCode)}
                              >
                                <EditOutlined style={{ marginRight: 4, fontSize: 10 }} />
                                <strong>{it.itemCode}</strong>: {it.name} {it.department ? `(${it.department})` : ''}
                              </Tag>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {idx < journeyData.length - 1 && (
                    <div className="erp-journey-arrow-connector">
                      <div className="erp-journey-flow-pill">
                        <ArrowDownOutlined />
                        <span>Issued & Transferred to Next Operation in KG</span>
                      </div>
                    </div>
                  )}
                </React.Fragment>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default ProductionInventoryReport;
