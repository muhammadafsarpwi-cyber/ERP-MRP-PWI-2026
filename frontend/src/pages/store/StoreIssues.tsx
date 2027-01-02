import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { create } from 'zustand';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import { SheetGuide, nameCode } from '../../components/sales/SheetGuide';
import { ALL_DIVISIONS, useStoreDivision } from './components/useStoreDivision';
import { useModalDock } from '../../components/shared/GlobalModalWindows';
import { StoreSheetTitle } from './components/StoreEntrySheet';
import '../../components/procurement/EngineeringSheetForm.css';
import {
  Card,
  Table,
  Button,
  Space,
  Modal,
  ConfigProvider,
  Form,
  Input,
  Select,
  Radio,
  Tag,
  App,
  Popconfirm,
  DatePicker,
  Row,
  Col,
  Typography,
  Alert,
  Tooltip,
  Popover,
  AutoComplete,
  Dropdown,
  theme,
} from 'antd';
import {
  PlusOutlined,
  CheckOutlined,
  ExportOutlined,
  RollbackOutlined,
  DeleteOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  ApartmentOutlined,
  ShopOutlined,
  InfoCircleOutlined,
  CalendarOutlined,
  FileTextOutlined,
  PrinterOutlined,
  FilePdfOutlined,
  EyeOutlined,
  EditOutlined,
  UserOutlined,
  CloseOutlined,
  FileExcelOutlined,
  DownloadOutlined,
  WhatsAppOutlined,
  LockOutlined,
  NumberOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { isValidUUID } from '../../utils/uuid';
import { usePermission } from '../../hooks/usePermission';
import { useUserStore } from '../../store/userStore';
import PageHeader from '../../components/shared/PageHeader';
import StoreFilterBar, { resolveStoreDateRange, type StoreDatePreset } from './components/StoreFilterBar';
import { ConfirmAndSuccessModal, type ConfirmAndSuccessPhase } from '../../components/shared';
import TableColumnSelector, { useColumnVisibility } from '../../components/shared/TableColumnSelector';
import StoreLineItemsEditor, { inOtherUnit, positionError, positionKey, splitPositions, stockUnit, StoreLineItem } from './components/StoreLineItemsEditor';
import StoreVoucherPrintModal, {
  StoreVoucherData,
  printStoreVoucherHtml,
  downloadStoreVoucherPdf,
} from './components/StoreVoucherPrintModal';
import StoreMaterialLifecycleModal from './components/lifecycle/StoreMaterialLifecycleModal';
import { storeIssuesCache } from './storeIssuesCache';
import { shareStoreIssueOnWhatsApp } from '../../utils/storeIssueWhatsApp';
import {
  returnQuantities,
  displayMeters, equivalentMeters, meterSuffix, issueGroups, issueGroup, issueItemSummary,
  type ReturnFields,
  buildStoreIssuesXlsxBlob,
  buildStoreIssuesCsv,
  consumptionHeaders,
  formatSin,
  sinTimestamp,
  summarizeIssues,
  type Consumption,
  triggerDownloadBlob,
  type StoreIssueExportRow,
} from '../../utils/storeIssueExport';
import { exportStoreIssuesPdf, printStoreIssues } from '../../utils/storeIssuesPdf';
import './storeResponsive.css';
import ArAdminActions, { MIN_AR_REASON_LENGTH } from '../../components/sales/ArAdminActions';
import { askQuantityOverride, isQuantityOverrideError } from './components/quantityOverride';

interface SinConversion {
  gramsPerMeter?: number | null;
  weightPerMeter?: number | null;
}

function consumptionGroup(line: {
  itemName?: string; categoryName?: string; itemTypeName?: string; itemType?: string;
}) {
  if ([line.itemName, line.categoryName].some(name =>
    /\b(?:pe[\s_-]*)?liners?\b/i.test(name?.replace(/_/g, ' ') ?? ''))) return 'PE Liner';
  return issueGroup(line.itemName, line.categoryName, line.itemTypeName || line.itemType);
}

interface PageInfo {
  totalPages?: number;
  total?: number;
}

async function allSinPages<T extends { id: string }>(path: string, params: Record<string, string>, refresh: boolean, silent = false) {
  const result = new Map<string, T>();
  const limit = path === '/store/material-issues' ? 100 : 500;
  let totalPages: number | undefined;
  let total: number | undefined;
  for (let page = 1; ; page++) {
    const response = await apiService.get<T[] | (PageInfo & { data: T[]; meta?: PageInfo; pagination?: PageInfo })>(path,
      { ...params, limit, page, ...(refresh ? { nocache: '1' } : {}) }, { useEtag: !refresh, silent });
    const batch = Array.isArray(response) ? response : response.data;
    if (!Array.isArray(batch)) throw new Error('Invalid Store Issue Note lookup response.');
    const before = result.size;
    for (const row of batch) result.set(row.id, row);
    if (!Array.isArray(response)) {
      const info = response.pagination ?? response.meta;
      totalPages = response.totalPages ?? info?.totalPages ?? totalPages;
      total = response.total ?? info?.total ?? total;
    }
    // Bare SIN arrays have no page count. The server fills every page but the last.
    const done = totalPages != null ? page >= totalPages : total != null ? result.size >= total : batch.length < limit;
    if (done) return Array.from(result.values());
    if (!batch.length && totalPages != null) continue;
    if (result.size === before) throw new Error('Repeated Store Issue Note lookup page.');
  }
}

const issueRoutes = {
  MAINTENANCE_TEAM: 'Maintenance Team',
  PRODUCTION_DIRECT: 'Production Direct',
} as const;
type IssueRoute = keyof typeof issueRoutes;
const routeLabel = (route?: IssueRoute | null) => route ? issueRoutes[route] : 'Not recorded';
const routeText = (route?: IssueRoute | null) => 'Issued Through: ' + routeLabel(route);

interface SinJob {
  id: string;
  jobCardNo: string;
  complaint: string;
  description?: string;
  machine?: MachineOption & { name?: string };
}

// Only the trailing marker belongs to this form. Keep the user's own remarks separate.
function readJob(remarks = '') {
  const match = /(?:^|\r?\n)\[Job Card #([^\]\r\n]+)\]\s*$/.exec(remarks);
  return { linkedJob: match?.[1], remarks: match ? remarks.slice(0, match.index) : remarks };
}

function attribution(route: IssueRoute | undefined, section: string, department: string, machine: string, job?: string) {
  const lines = [routeText(route)];
  if (route === 'MAINTENANCE_TEAM') {
    if (job) lines.push('Job Card #' + job);
    lines.push('Installed At: ' + [section, department].filter(Boolean).join(' / ') + ' — Machine: ' + machine);
  }
  return lines;
}

interface MaterialIssue {
  issuedThrough?: IssueRoute | null;
  lineCount?: number;
  id: string;
  issueNumber: string;
  issueDate: string;
  storeId: string;
  storeName?: string;
  requestNumber?: string;
  departmentId?: string;
  divisionId?: string;
  sectionId?: string;
  issuedToDepartmentId?: string;
  purpose?: string;
  referenceDocument?: string;
  remarks?: string;
  operatorName?: string;
  shiftInchargeName?: string;
  issuedByName?: string;
  status: string;
  postedAt?: string | null;
  createdAt?: string;
  lines?: any[];
}

async function loadSinRegister(refresh: boolean) {
  const issues = await allSinPages<MaterialIssue>('/store/material-issues', { allDates: 'true' }, refresh);
  // The list endpoint can return headers alone when line enrichment fails.
  const missing = issues.filter(issue => (issue.status === 'POSTED' || issue.status === 'DRAFT') &&
    (!Array.isArray(issue.lines) || issue.lines.length < Number(issue.lineCount ?? 1)));
  for (let start = 0; start < missing.length; start += 4) {
    await Promise.all(missing.slice(start, start + 4).map(async issue => {
      const response = await apiService.get<MaterialIssue | { data: MaterialIssue }>(`/store/material-issues/${issue.id}`);
      const detail = 'data' in response ? response.data : response;
      if (!Array.isArray(detail.lines) || detail.lines.length < Number(issue.lineCount ?? 1)) {
        throw new Error('Incomplete Store Issue Note.');
      }
      issue.lines = detail.lines;
    }));
  }
  return issues;
}

function ReturnBadges({ line, empty = null }: { line: ReturnFields; empty?: React.ReactNode }) {
  const { token } = theme.useToken();
  const { oldReturnedScrapQty: scrap, oldReturnedHoldingQty: holding } = returnQuantities(line);
  if (!scrap && !holding) return <>{empty}</>;
  return <span style={{ display: 'inline-flex', gap: token.marginXXS, flexWrap: 'wrap',
    fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
    {scrap > 0 && <Tag style={{ margin: 0, color: token.colorErrorText, background: token.colorErrorBg,
      borderColor: token.colorErrorBorder }}>{formatSin(scrap)} Scrap</Tag>}
    {holding > 0 && <Tag style={{ margin: 0, color: token.colorSuccessText, background: token.colorSuccessBg,
      borderColor: token.colorSuccessBorder }}>{formatSin(holding)} Holding</Tag>}
  </span>;
}

type IssuedLine = Omit<StoreLineItem, 'key'> & SinConversion & { id?: string; remainingStock?: number | null };

function PositionBadges({ label }: { label?: string | null }) {
  const { token } = theme.useToken();
  const positions = splitPositions(label);
  if (!positions.length) return null;
  return <span style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginXXS, marginTop: token.marginXXS }}>
    {positions.map(position => <span key={position} style={{
      paddingInline: token.paddingXS, borderRadius: 999, fontSize: token.fontSizeSM, fontWeight: 600,
      color: token.colorPrimaryText, border: '1px solid ' + token.colorPrimaryBorder,
      background: token.colorPrimaryBg, overflowWrap: 'anywhere', lineHeight: '20px',
    }}>{position}</span>)}
  </span>;
}

function IssuedItemsCell({ issue, storeName }: { issue: MaterialIssue; storeName?: string }) {
  const { token } = theme.useToken();
  const [open, setOpen] = useState(false);
  const [fresh, setFresh] = useState<IssuedLine[] | null>();
  const lines: IssuedLine[] = Array.isArray(issue.lines) ? issue.lines : [];

  useEffect(() => {
    if (!open) return;
    let active = true;
    // One detail request covers every line, including repeated items and batches.
    // remainingStock is already the warehouse's available balance after posting.
    apiService.get<MaterialIssue | { data: MaterialIssue }>(`/store/material-issues/${issue.id}`)
      .then(response => {
        const detail = 'data' in response ? response.data : response;
        if (active) setFresh(Array.isArray(detail?.lines) && detail.lines.length ? detail.lines : null);
      })
      .catch(() => { if (active) setFresh(null); });
    return () => { active = false; };
  }, [open, issue.id]);

  if (!lines.length) return <Typography.Text type="secondary">—</Typography.Text>;
  const qty = (value: unknown, line: IssuedLine) =>
    value == null || value === '' || !Number.isFinite(Number(value))
      ? 'Unavailable' : `${formatSin(Number(value))} ${line.uomCode || ''}${meterSuffix(Number(value), line.uomCode, line.weightPerMeter, line.gramsPerMeter)}`.trim();
  const pill: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', gap: token.marginXXS, borderRadius: 999,
    background: token.colorFillAlter, border: `1px solid ${token.colorBorderSecondary}`,
    paddingInline: token.paddingXS, lineHeight: '22px', whiteSpace: 'nowrap',
    fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorText,
  };
  const label: React.CSSProperties = {
    color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 600, textTransform: 'uppercase',
  };
  const grid: React.CSSProperties = {
    display: 'grid', gridTemplateColumns: 'minmax(160px, 1fr) 90px 116px 106px',
    gap: token.marginSM, alignItems: 'center', paddingBlock: token.paddingXS, minWidth: 520,
  };
  const details = fresh ?? lines;
  const content = open && (
    <div style={{ width: 'min(580px, calc(100vw - 56px))', fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: token.marginSM }}>
        <strong>{issue.issueNumber}</strong>
        <span style={{ color: token.colorTextSecondary }}>{storeName || issue.storeName}</span>
      </div>
      <div role="status" style={{ fontSize: token.fontSizeSM, color: fresh === null ? token.colorWarningText : token.colorTextSecondary }}>
        {fresh === undefined ? 'Refreshing available warehouse stock…'
          : fresh === null ? 'Refresh failed. Showing last known warehouse stock.' : 'Current available warehouse stock'}
      </div>
      <div tabIndex={0} style={{ overflow: 'auto', maxHeight: 'min(380px, 55vh)', marginTop: token.marginXS }}>
        <div style={{ ...grid, ...label, position: 'sticky', top: 0, background: token.colorBgElevated }}>
          <span>Item</span><span style={{ textAlign: 'right' }}>Issued</span>
          <span>Return status</span><span style={{ textAlign: 'right' }}>Available</span>
        </div>
        {details.map((line, index) => {
          return (
            <div key={line.id || index} style={{ ...grid, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
              <div style={{ overflowWrap: 'anywhere' }}>
                <div style={{ fontFamily: token.fontFamilyCode, fontSize: token.fontSizeSM, color: token.colorPrimaryText }}>
                  {line.itemCode || '—'}
                </div>
                <div style={{ fontWeight: 600 }}>{line.itemName || '—'}</div>
                <PositionBadges label={line.slotLabel} />
              </div>
              <strong style={{ textAlign: 'right' }}>{qty(line.quantity, line)}</strong>
              <ReturnBadges line={line} empty={<Typography.Text type="secondary">No return</Typography.Text>} />
              <strong style={{ textAlign: 'right' }}>{qty(line.remainingStock, line)}</strong>
            </div>
          );
        })}
      </div>
    </div>
  );
  const extra = lines.length - 2;
  return (
    <Popover trigger={['hover', 'focus']} mouseEnterDelay={0.18} placement="top" content={content}
      open={open} onOpenChange={next => { if (!next) setFresh(undefined); setOpen(next); }}>
      <div tabIndex={0} aria-label={`Issued items and warehouse stock for ${issue.issueNumber}`}
        onKeyDown={event => { if (event.key === 'Escape') { setOpen(false); setFresh(undefined); } }}
        style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: token.marginXS, width: '100%',
          paddingBlock: token.paddingXS, cursor: 'help', fontVariantNumeric: 'tabular-nums' }}>
        {lines.slice(0, 2).map((line, index) => {
          const amount = line.quantity == null ? NaN : Number(line.quantity);
          const unit = line.uomCode?.trim().toUpperCase();
          const meters = equivalentMeters(amount, unit, line.weightPerMeter, line.gramsPerMeter);
          const stock = line.remainingStock == null ? '' : meterSuffix(line.remainingStock, unit, line.weightPerMeter, line.gramsPerMeter);
          return (
            <span key={line.id || index} style={{ width: '100%' }}>
              <span style={{ ...pill, width: '100%', boxSizing: 'border-box', gap: token.marginXS }}>
                <span style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: 340 }}>
                  {line.itemName || line.itemCode || '—'}
                </span>
                <strong style={{ marginInlineStart: 'auto', whiteSpace: 'nowrap', flexShrink: 0 }}>
                  · {Number.isFinite(amount) ? `${formatSin(amount)} ${unit || ''}`.trim() : 'Unavailable'}
                </strong>
                {meters != null && (
                  <Tag style={{ marginInlineEnd: 0, flexShrink: 0, whiteSpace: 'nowrap', fontWeight: 700,
                    background: token.colorPrimaryBg, borderColor: token.colorPrimaryBorder, color: token.colorPrimaryText }}>
                    ≈ {formatSin(displayMeters(meters))} M
                  </Tag>
                )}
              </span>
              {stock && (
                <span style={{ display: 'block', color: token.colorTextSecondary, fontSize: token.fontSizeSM,
                  textAlign: 'right', fontWeight: 600 }}>
                  Remaining Store Stock · {formatSin(Number(line.remainingStock))} KG{stock}
                </span>
              )}
              <ReturnBadges line={line} />
              <PositionBadges label={line.slotLabel} />
            </span>
          );
        })}
        {extra > 0 && (
          <span style={{ ...pill, flexShrink: 0, color: token.colorPrimaryText, background: token.colorPrimaryBg,
            borderColor: token.colorPrimaryBorder }}>+{extra} more {extra === 1 ? 'item' : 'items'}</span>
        )}
      </div>
    </Popover>
  );
}

const sinTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: true,
});

function registerDateTime(issue: MaterialIssue) {
  // Keep the voucher's accounting date even if posting happened on another day.
  const date = issue.issueDate?.slice(0, 10) || '—';
  for (const timestamp of [issue.postedAt, issue.createdAt]) {
    if (!timestamp || !timestamp.includes(':')) continue;
    const instant = Date.parse(timestamp);
    if (Number.isFinite(instant)) return `${date} · ${sinTime.format(instant)} PKT`;
  }
  return date;
}

interface StoreOption {
  id: string;
  storeCode: string;
  storeName: string;
  warehouseId?: string;
  storeType?: string;
  divisionId?: string | null;
  departmentId?: string | null;
  sectionId?: string | null;
}

interface DivisionOption {
  id: string;
  divisionCode?: string;
  divisionName?: string;
  name?: string;
  code?: string;
}

interface SectionOption {
  id: string;
  sectionCode?: string;
  sectionName?: string;
  name?: string;
  code?: string;
  divisionId?: string;
}

interface DepartmentOption {
  id: string;
  departmentCode?: string;
  departmentName?: string;
  name?: string;
  code?: string;
  divisionId?: string;
  sectionId?: string;
}

interface MachineOption {
  id: string;
  machineCode: string;
  machineName: string;
  machineType?: string;
  departmentId?: string;
  sectionId?: string;
  divisionId?: string;
}

/** SIN voucher numbering: `SIN-YYYYMMDD-<BookNo>`, driven by the SIN Date and Book / Slip No. */
const SIN_NUMBER_PATTERN = /^SIN-(\d{8})-(.+)$/;

const sanitizeSinBookNo = (raw: unknown): string =>
  String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9/-]/g, '');

const buildSinNumber = (date: dayjs.Dayjs | null | undefined, bookNo: unknown): string => {
  const book = sanitizeSinBookNo(bookNo);
  const stamp = (date && dayjs.isDayjs(date) && date.isValid() ? date : dayjs()).format('YYYYMMDD');
  return book ? `SIN-${stamp}-${book}` : '';
};

const extractSinBookNo = (issueNumber: unknown): string | undefined => {
  const match = SIN_NUMBER_PATTERN.exec(String(issueNumber ?? '').trim());
  return match ? match[2] : undefined;
};

function SinPillGroup<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="sin-pill-track">
      {options.map(option => (
        <button
          key={option.key}
          type="button"
          aria-pressed={value === option.key}
          onClick={() => onChange(option.key)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

type SinDraft = {
  owner?: string;
  company?: string | null;
  fields: Record<string, unknown>;
  lineItems: StoreLineItem[];
  editingIssueId: string | null;
  editingIssueStatus: string | null;
  editingOriginalLineQtyMap: Record<string, number>;
  postedEditReason: string;
  sinNumberSynced: boolean;
  selectedSourceStoreId?: string;
  activeDivisionId?: string;
  destDivisionId?: string;
  destSectionId?: string;
  destDepartmentId?: string;
  machines: MachineOption[];
};

// The router unmounts the register. Keep only one in-memory draft for this login.
const useSinDock = create<{ draft: SinDraft | null; restoring: boolean }>(() => ({
  draft: null, restoring: false,
}));
const dockKey = 'store-issue-draft';
const clearSinDock = () => useSinDock.setState({ draft: null, restoring: false });

/** Keeps the minimized note in the shared window dock on every route. */
function SinDockEntry() {
  const navigate = useNavigate();
  const location = useLocation();
  const draft = useSinDock(state => state.draft);
  const book = String(draft?.fields.bookNo || '');
  useModalDock(Boolean(draft), `Store Issue Note${book && ` · Book ${book}`}`, () => {
    useSinDock.setState({ restoring: true });
    if (location.pathname !== '/store/material-issues') navigate('/store/material-issues');
  });
  return null;
}

const StoreIssues: React.FC = () => {
  const { token } = theme.useToken();
  const { message, modal, notification } = App.useApp();
  const { can, isAdmin } = usePermission();
  const currentUser = useUserStore((s) => s.user);
  const currentUserDisplayName = useMemo(() => {
    if (!currentUser) return 'Store Keeper';
    const full = `${currentUser.firstName || ''} ${currentUser.lastName || ''}`.trim();
    return full || (currentUser as any).displayName || currentUser.username || currentUser.email || 'Store Keeper';
  }, [currentUser]);
  const canCreate = can('store.issue.create');
  const canUpdate = can('store.issue.update');
  const canPost = can('store.issue.post');

  // Main data states
  const [group, setGroup] = useState<'All Items' | typeof issueGroups[number]>('All Items');
  const [data, setData] = useState<MaterialIssue[]>([]);
  const [fetching, setLoading] = useState(true);
  // The default division comes with the lookups, so rows wait for both.
  const [lookupsReady, setLookupsReady] = useState(false);
  const loading = fetching || !lookupsReady;
  const [activeTab, setActiveTab] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [destination, setDestination] = useState<string>();
  const [view, setView] = useState<'register' | 'consumption'>('register');
  const [filterStoreId, setFilterStoreId] = useState<string | undefined>(undefined);
  const [divisionChoice, setDivisionChoice] = useState<string>();
  const [datePreset, setDatePreset] = useState<StoreDatePreset>('ALL');
  const [customDateRange, setCustomDateRange] = useState<[dayjs.Dayjs, dayjs.Dayjs] | null>(null);

  // Dialog & Form states
  const [modalOpen, setModalOpen] = useState(false);
  const [editingIssueId, setEditingIssueId] = useState<string | null>(null);
  // Mandatory Administrator reason when saving changes to a POSTED note (audited).
  const [postedEditReason, setPostedEditReason] = useState('');
  const [editingIssueStatus, setEditingIssueStatus] = useState<string | null>(null);
  const [editingOriginalLineQtyMap, setEditingOriginalLineQtyMap] = useState<Record<string, number>>({});
  const [viewRecord, setViewRecord] = useState<MaterialIssue | null>(null);
  const [loadingView, setLoadingView] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();
  const watchedMachineSelection = Form.useWatch('machineSelection', form);
  const maintenance = Form.useWatch('issuedThrough', form) === 'MAINTENANCE_TEAM';
  const linkedJob = Form.useWatch('linkedJob', form);
  const [jobs, setJobs] = useState<SinJob[]>([]);
  const [jobState, setJobState] = useState<'loading' | 'ready' | 'unavailable'>('ready');
  const machineRequest = React.useRef(0);
  const watchedIssueDate = Form.useWatch('issueDate', form);
  const watchedBookNo = Form.useWatch('bookNo', form);
  /** False for legacy SIN numbers that do not follow `SIN-YYYYMMDD-<BookNo>`: those stay untouched on edit. */
  const [sinNumberSynced, setSinNumberSynced] = useState(true);
  const [lineItems, setLineItems] = useState<StoreLineItem[]>([]);
  const [lifecycleModalItem, setLifecycleModalItem] = useState<{ itemId: string; itemCode?: string; itemName?: string } | null>(null);
  const [operatorSuggestions, setOperatorSuggestions] = useState<string[]>([]);
  const [shiftInchargeSuggestions, setShiftInchargeSuggestions] = useState<string[]>([]);

  // Selected store and active division for scoping items
  const [selectedSourceStoreId, setSelectedSourceStoreId] = useState<string | undefined>(undefined);
  const [activeDivisionId, setActiveDivisionId] = useState<string | undefined>(undefined);

  // Lookups
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [storeMap, setStoreMap] = useState<Record<string, string>>({});
  const [divisions, setDivisions] = useState<DivisionOption[]>([]);
  const { only: onlyDivision, options: divisionOptions, start: startDivision, resolve } = useStoreDivision(divisions);
  const filterDivisionId = resolve(divisionChoice);
  const [divisionMap, setDivisionMap] = useState<Record<string, string>>({});
  const [sections, setSections] = useState<SectionOption[]>([]);
  const [sectionMap, setSectionMap] = useState<Record<string, string>>({});
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [deptMap, setDeptMap] = useState<Record<string, string>>({});

  // Dynamic Machines list for selected department
  const [machines, setMachines] = useState<MachineOption[]>([]);
  const [loadingMachines, setLoadingMachines] = useState(false);

  // Form Cascading Filter States
  const [destDivisionId, setDestDivisionId] = useState<string | undefined>(undefined);
  const [destSectionId, setDestSectionId] = useState<string | undefined>(undefined);
  const [destDepartmentId, setDestDepartmentId] = useState<string | undefined>(undefined);

  // Responsive state
  const [isMobile, setIsMobile] = useState<boolean>(() => typeof window !== 'undefined' && window.innerWidth <= 768);
  const { draft, restoring } = useSinDock();
  const minimized = Boolean(draft);

  const minimize = () => {
    useSinDock.setState({ draft: {
      owner: currentUser?.id, company: currentUser?.defaultCompanyId,
      fields: form.getFieldsValue(true), lineItems, editingIssueId, editingIssueStatus,
      editingOriginalLineQtyMap, postedEditReason, sinNumberSynced, selectedSourceStoreId,
      activeDivisionId, destDivisionId, destSectionId, destDepartmentId, machines,
    }, restoring: false });

    // Ant App keeps the dock entry mounted across routes. Drop the draft when the login or company changes.
    const unsubscribe = useUserStore.subscribe(({ user }) => {
      if (user?.id !== currentUser?.id || user?.defaultCompanyId !== currentUser?.defaultCompanyId) {
        setModalOpen(false);
        clearSinDock();
        notification.destroy(dockKey);
      }
    });
    notification.open({
      key: dockKey, placement: 'bottomRight', duration: 0, closable: false,
      message: <SinDockEntry />, onClose: unsubscribe, style: { display: 'none' },
    });
  };

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // 1. Initial Load of Master Data & Stores (with sticky cache)
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const lookups = await storeIssuesCache.getOrFetch(
          storeIssuesCache.keys.lookups(),
          async () => {
            const [sRes, divRes, secRes, deptRes] = await Promise.allSettled([
              apiService.get<any>('/store/stores', { status: 'ACTIVE' }, { useEtag: true }),
              apiService.get<any>('/divisions', { limit: 100, status: 'ACTIVE' }, { useEtag: true }),
              apiService.get<any>('/sections', { limit: 200, status: 'ACTIVE' }, { useEtag: true }),
              apiService.get<any>('/departments', { limit: 500, status: 'ACTIVE' }, { useEtag: true }),
            ]);
            const storesList: StoreOption[] =
              sRes.status === 'fulfilled'
                ? Array.isArray(sRes.value)
                  ? sRes.value
                  : sRes.value?.data || []
                : [];
            const divList: DivisionOption[] =
              divRes.status === 'fulfilled'
                ? Array.isArray(divRes.value)
                  ? divRes.value
                  : divRes.value?.data || []
                : [];
            const secList: SectionOption[] =
              secRes.status === 'fulfilled'
                ? Array.isArray(secRes.value)
                  ? secRes.value
                  : secRes.value?.data || []
                : [];
            const deptList: DepartmentOption[] =
              deptRes.status === 'fulfilled'
                ? Array.isArray(deptRes.value)
                  ? deptRes.value
                  : deptRes.value?.data || []
                : [];
            return { storesList, divList, secList, deptList };
          },
          storeIssuesCache.ttls.lookup,
        );

        if (!active) return;

        setStores(lookups.storesList);
        setStoreMap(
          Object.fromEntries(lookups.storesList.map((st) => [st.id, `${st.storeCode} — ${st.storeName}`])),
        );

        setDivisions(lookups.divList);
        const dMap: Record<string, string> = {};
        lookups.divList.forEach((d) => {
          dMap[d.id] = d.name || d.divisionName || d.code || d.divisionCode || 'Division';
        });
        setDivisionMap(dMap);

        setSections(lookups.secList);
        const secMap: Record<string, string> = {};
        lookups.secList.forEach((s) => {
          secMap[s.id] = s.name || s.sectionName || s.code || s.sectionCode || 'Section';
        });
        setSectionMap(secMap);

        setDepartments(lookups.deptList);
        const dpMap: Record<string, string> = {};
        lookups.deptList.forEach((d) => {
          dpMap[d.id] = d.name || d.departmentName || d.code || d.departmentCode || 'Dept';
        });
        setDeptMap(dpMap);
      } catch {
        console.warn('[StoreIssues] Failed to load organizational master data');
      } finally {
        if (active) setLookupsReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // 2. Fetch issues list (sticky client cache until mutation or explicit Refresh)
  const fetchData = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) storeIssuesCache.invalidateIssues();
    setLoading(true);
    try {
      const list = await storeIssuesCache.getOrFetch(storeIssuesCache.keys.issuesList('allDatesWithConversions'),
        () => loadSinRegister(forceRefresh), storeIssuesCache.ttls.issues);
      setData(list);
    } catch {
      message.error('Failed to load store issue notes');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    fetchData(false);
  }, [fetchData]);

  // 3. Dynamic machine loader when Destination Department changes (cached)
  const loadMachinesForDepartment = useCallback(async (deptId?: string, selected?: MachineOption) => {
    const request = ++machineRequest.current;
    if (!deptId || !isValidUUID(deptId)) {
      setLoadingMachines(false);
      setMachines([]);
      return;
    }
    setLoadingMachines(true);
    try {
      const list = await storeIssuesCache.getOrFetch(
        storeIssuesCache.keys.machines(deptId),
        async () => {
          const res = await apiService.get<any>(
            '/machines',
            {
              departmentId: deptId,
              limit: 100,
              status: 'ACTIVE',
            },
            { useEtag: true },
          );
          return Array.isArray(res) ? res : res?.data || [];
        },
        storeIssuesCache.ttls.lookup,
      );
      if (request === machineRequest.current) {
        setMachines(selected && !list.some((m: MachineOption) => m.id === selected.id) ? [selected, ...list] : list);
      }
    } catch {
      if (request === machineRequest.current) setMachines(selected ? [selected] : []);
    } finally {
      if (request === machineRequest.current) setLoadingMachines(false);
    }
  }, []);

  useEffect(() => {
    if (!draft || !restoring) return;
    if (draft.owner !== currentUser?.id || draft.company !== currentUser?.defaultCompanyId) return;
    // On this route the page still holds the note. Rehydrate only after a route change.
    if (!modalOpen) {
      form.setFieldsValue(draft.fields);
      setLineItems(draft.lineItems);
      setEditingIssueId(draft.editingIssueId);
      setEditingIssueStatus(draft.editingIssueStatus);
      setEditingOriginalLineQtyMap(draft.editingOriginalLineQtyMap);
      setPostedEditReason(draft.postedEditReason);
      setSinNumberSynced(draft.sinNumberSynced);
      setSelectedSourceStoreId(draft.selectedSourceStoreId);
      setActiveDivisionId(draft.activeDivisionId);
      setDestDivisionId(draft.destDivisionId);
      setDestSectionId(draft.destSectionId);
      setDestDepartmentId(draft.destDepartmentId);
      setMachines(draft.machines);
      if (draft.destDepartmentId && !draft.machines.length) void loadMachinesForDepartment(draft.destDepartmentId);
      setModalOpen(true);
    }
    clearSinDock();
    notification.destroy(dockKey);
  }, [draft, restoring, currentUser, modalOpen, form, loadMachinesForDepartment, notification]);

  // Cascaded operational sections based on destination division (excluding Store sections)
  const filteredSections = useMemo(() => {
    const storeSecIds = new Set(stores.map((st) => st.sectionId).filter(Boolean));
    return sections.filter((s) => {
      if (destDivisionId && s.divisionId !== destDivisionId) return false;
      const sName = String(s.name || s.sectionName || '').toLowerCase();
      if (storeSecIds.has(s.id) || sName.includes('store')) return false;
      return true;
    });
  }, [sections, destDivisionId, stores]);

  // Cascaded operational/production departments based on destination division & section (excluding Store & unrelated office departments)
  const divisionDepartments = useMemo(() => {
    const storeDeptIds = new Set(stores.map((st) => st.departmentId).filter(Boolean));
    return departments.filter((d) => {
      if (destDivisionId && d.divisionId !== destDivisionId) return false;
      const dName = String(d.name || d.departmentName || '').toLowerCase();
      if (
        storeDeptIds.has(d.id) ||
        dName.includes('store') ||
        dName.includes('raw material')
      ) {
        return false;
      }
      return true;
    });
  }, [departments, destDivisionId, stores]);
  const filteredDepartments = divisionDepartments.filter(d => !destSectionId || d.sectionId === destSectionId);
  const workshop = filteredSections.find(s => (s.sectionCode || s.code) === 'SEC-014');
  const companyId = currentUser?.defaultCompanyId;
  useEffect(() => {
    setJobs([]);
    if (!modalOpen || !maintenance || !destDivisionId || !companyId) return;
    let active = true;
    setJobState('loading');
    allSinPages<SinJob>('/master-data/maintenance/job-cards', {
      companyId, divisionId: destDivisionId, statuses: 'OPEN,IN_PROGRESS',
    }, false, true).then(rows => {
      if (!active) return;
      setJobs(rows);
      setJobState('ready');
    }).catch(() => {
      if (active) setJobState('unavailable');
    });
    return () => { active = false; };
  }, [modalOpen, maintenance, destDivisionId, companyId]);

  // The machine owns the installation location. The job's assigned team may be Maintenance.
  const jobTargets = jobs.flatMap(job => {
    const machine = job.machine;
    if (!machine?.id || !job.jobCardNo || (machine.divisionId && machine.divisionId !== destDivisionId)) return [];
    const department = divisionDepartments.find(d => d.id === machine.departmentId);
    const sectionId = department?.sectionId || machine.sectionId;
    if (!department || !sectionId || !filteredSections.some(s => s.id === sectionId)) return [];
    return [{ job, machine, department, sectionId }];
  });

  // Filtered stores strictly based on active division
  const filteredStores = useMemo(() => {
    if (!activeDivisionId) return stores;
    return stores.filter((s) => s.divisionId === activeDivisionId);
  }, [stores, activeDivisionId]);

  // Load operator & shift incharge suggestions for the selected department / machine (cached)
  useEffect(() => {
    if (!modalOpen) return;
    let cancelled = false;
    const machineKey = watchedMachineSelection && watchedMachineSelection !== 'OTHER_GENERAL' ? watchedMachineSelection : undefined;
    (async () => {
      try {
        const d = await storeIssuesCache.getOrFetch(
          storeIssuesCache.keys.personnel(destDepartmentId, machineKey),
          async () => {
            const res = await apiService.get<any>(
              '/store/issues/personnel-suggestions',
              {
                ...(destDepartmentId ? { departmentId: destDepartmentId } : {}),
                ...(machineKey ? { machineId: machineKey } : {}),
              },
              { useEtag: true },
            );
            return res?.data || res || {};
          },
          storeIssuesCache.ttls.lookup,
        );
        if (!cancelled) {
          setOperatorSuggestions(Array.isArray(d.operators) ? d.operators : []);
          setShiftInchargeSuggestions(Array.isArray(d.shiftIncharges) ? d.shiftIncharges : []);
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [modalOpen, destDepartmentId, watchedMachineSelection]);

  // Keep the locked SIN Number in step with SIN Date + Book / Slip No.
  useEffect(() => {
    if (!modalOpen || minimized || !sinNumberSynced) return;
    const next = buildSinNumber(watchedIssueDate, watchedBookNo);
    if (next !== form.getFieldValue('issueNumber')) {
      form.setFieldsValue({ issueNumber: next });
    }
  }, [modalOpen, minimized, sinNumberSynced, watchedIssueDate, watchedBookNo, form]);

  // Open Create Dialog
  const handleCreate = () => {
    if (minimized) {
      useSinDock.setState({ restoring: true });
      return;
    }
    setEditingIssueId(null);
    setEditingIssueStatus(null);
    setEditingOriginalLineQtyMap({});
    form.resetFields();
    // Book / Slip No. and Machine start blank and are required, so no default is ever saved by accident.
    setSinNumberSynced(true);
    // Start in the default division, with a store of that division like any division change.
    const startStore = startDivision ? stores.find((s) => s.divisionId === startDivision)?.id : undefined;
    form.setFieldsValue({
      divisionId: startDivision,
      storeId: startStore,
      bookNo: undefined,
      issueNumber: '',
      issueDate: dayjs(),
      machineSelection: undefined,
      issuedThrough: 'PRODUCTION_DIRECT',
      issuedByName: currentUserDisplayName,
    });
    setDestDivisionId(startDivision);
    setDestSectionId(undefined);
    setDestDepartmentId(undefined);
    setSelectedSourceStoreId(startStore);
    setActiveDivisionId(startDivision);
    setMachines([]);
    setLineItems([]);
    setModalOpen(true);
  };

  // Open Edit Dialog for DRAFT or POSTED issue
  const handleEditDraft = async (record: MaterialIssue) => {
    if (minimized) {
      useSinDock.setState({ restoring: true });
      return;
    }
    try {
      const detail = await apiService.get<any>(`/store/material-issues/${record.id}`);
      const d: MaterialIssue = detail?.data || detail || record;
      setEditingIssueId(record.id);
      const st = d.status || record.status || 'DRAFT';
      setEditingIssueStatus(st);
      const deptId = d.issuedToDepartmentId || d.departmentId || undefined;
      setActiveDivisionId(d.divisionId || undefined);
      setDestDivisionId(d.divisionId || undefined);
      setDestSectionId(d.sectionId || undefined);
      setDestDepartmentId(deptId);
      setSelectedSourceStoreId(d.storeId || undefined);

      let loadedMachines: MachineOption[] = [];
      if (deptId && isValidUUID(deptId)) {
        try {
          loadedMachines = await storeIssuesCache.getOrFetch(
            storeIssuesCache.keys.machines(deptId),
            async () => {
              const mRes = await apiService.get<any>(
                '/machines',
                {
                  departmentId: deptId,
                  limit: 100,
                  status: 'ACTIVE',
                },
                { useEtag: true },
              );
              return Array.isArray(mRes) ? mRes : mRes?.data || [];
            },
            storeIssuesCache.ttls.lookup,
          );
          setMachines(loadedMachines);
        } catch {
          setMachines([]);
        }
      } else {
        setMachines([]);
      }

      const rawLines = Array.isArray(d.lines) ? d.lines : [];
      const savedMachineId: string | undefined = rawLines.find(line => line.machineId)?.machineId;
      const reference = d.referenceDocument?.trim() || '';
      const legacyRef = /^Machine:\s*/i.test(reference) ? reference.replace(/^Machine:\s*/i, '') : '';
      const savedCode = legacyRef.split('—')[0].trim();
      // A saved UUID remains authoritative even if the machine has since become inactive.
      if (savedMachineId && !loadedMachines.some(m => m.id === savedMachineId)) {
        const saved = { id: savedMachineId, machineCode: legacyRef || savedMachineId, machineName: '', machineType: 'Saved machine' };
        setMachines([saved, ...loadedMachines]);
      }
      const matchedMachineId = savedMachineId || (legacyRef
        ? loadedMachines.find(m => m.machineCode?.trim().toLowerCase() === savedCode.toLowerCase())?.id
        : 'OTHER_GENERAL');

      const existingBookNo = extractSinBookNo(d.issueNumber);
      setSinNumberSynced(Boolean(existingBookNo));
      form.setFieldsValue({
        divisionId: d.divisionId || undefined,
        storeId: d.storeId,
        bookNo: existingBookNo,
        issueNumber: d.issueNumber,
        issueDate: d.issueDate ? dayjs(d.issueDate) : dayjs(),
        sectionId: d.sectionId || undefined,
        departmentId: deptId,
        machineSelection: matchedMachineId,
        issuedThrough: d.issuedThrough ?? record.issuedThrough ?? undefined,
        operatorName: d.operatorName || undefined,
        shiftInchargeName: d.shiftInchargeName || undefined,
        issuedByName: d.issuedByName || currentUserDisplayName,
        purpose: d.purpose || undefined,
        ...((d.issuedThrough ?? record.issuedThrough) === 'MAINTENANCE_TEAM'
          ? readJob(d.remarks || '') : { remarks: d.remarks, linkedJob: undefined }),
      });

      const origQtyMap: Record<string, number> = {};
      if (st === 'POSTED') {
        rawLines.forEach((l: any) => {
          if (l.itemId) {
            // Keyed by unit too, so KG and PCS of one item are never added together.
            const key = `${l.itemId}/${l.uomId || ''}`;
            origQtyMap[key] = (origQtyMap[key] || 0) + Number(l.quantity || 0);
          }
        });
      }
      setEditingOriginalLineQtyMap(origQtyMap);

      setLineItems(
        rawLines.map((l: any, idx: number) => ({
          key: l.id || `edit-${idx}-${Date.now()}`,
          itemId: l.itemId,
          itemCode: l.itemCode || '',
          itemName: l.itemName || '',
          itemType: l.itemType || '',
          uomId: l.uomId,
          uomCode: l.uomCode || '',
          quantity: Number(l.quantity || 1),
          conversionItemId: l.itemId,
          gramsPerMeter: l.gramsPerMeter,
          weightPerMeter: l.weightPerMeter,
          availableStock: l.remainingStock != null ? Number(l.remainingStock) : undefined,
          ...returnQuantities(l),
          remarks: l.remarks || undefined,
          slotLabel: l.slotLabel || undefined,
        })),
      );
      setModalOpen(true);
    } catch {
      message.error('Failed to load store issue note for editing');
    }
  };

  const unlinkJob = () => {
    const number = linkedJob;
    if (!number) return;
    const job = jobs.find(j => j.jobCardNo === number);
    if (job && form.getFieldValue('purpose') === (job.complaint || job.description)) {
      form.setFieldValue('purpose', '');
    }
    form.setFieldValue('linkedJob', undefined);
  };

  const selectJob = (number?: string) => {
    if (!number) return unlinkJob();
    const target = jobTargets.find(t => t.job.jobCardNo === number);
    if (!target) return;
    const { job, machine, department, sectionId } = target;
    const selected = { ...machine, machineName: machine.machineName || machine.name || '' };
    setDestSectionId(sectionId);
    setDestDepartmentId(department.id);
    form.setFieldsValue({
      sectionId, departmentId: department.id, machineSelection: machine.id,
      purpose: job.complaint || job.description || 'Maintenance for job card #' + number,
    });
    // Machines being repaired may be absent from the active-machine lookup.
    setMachines([selected]);
    void loadMachinesForDepartment(department.id, selected);
  };

  // When Primary Division changes
  const handleDivisionChange = (divId?: string) => {
    unlinkJob();
    machineRequest.current++;
    setLoadingMachines(false);
    setActiveDivisionId(divId);
    setDestDivisionId(divId);
    setDestSectionId(undefined);
    setDestDepartmentId(undefined);
    form.setFieldsValue({
      sectionId: undefined,
      departmentId: undefined,
      machineSelection: undefined,
    });
    setMachines([]);
    // The items belong to the previous division.
    if (lineItems.length > 0) {
      setLineItems([]);
      message.info('Items were cleared because the division changed');
    }

    // Align source store to the newly selected division
    const matchingStores = divId ? stores.filter((s) => s.divisionId === divId) : stores;
    if (selectedSourceStoreId && !matchingStores.some((s) => s.id === selectedSourceStoreId)) {
      if (matchingStores.length > 0) {
        setSelectedSourceStoreId(matchingStores[0].id);
        form.setFieldsValue({ storeId: matchingStores[0].id });
      } else {
        setSelectedSourceStoreId(undefined);
        form.setFieldsValue({ storeId: undefined });
      }
    } else if (!selectedSourceStoreId && matchingStores.length > 0) {
      setSelectedSourceStoreId(matchingStores[0].id);
      form.setFieldsValue({ storeId: matchingStores[0].id });
    }
  };

  const handleSectionChange = (secId?: string) => {
    unlinkJob();
    machineRequest.current++;
    setLoadingMachines(false);
    setDestSectionId(secId);
    setDestDepartmentId(undefined);
    form.setFieldsValue({ departmentId: undefined, machineSelection: undefined });
    setMachines([]);
  };

  const handleDepartmentChange = (deptId?: string) => {
    unlinkJob();
    setDestDepartmentId(deptId);
    const deptObj = departments.find((d) => d.id === deptId);
    if (deptObj?.sectionId && !destSectionId) {
      setDestSectionId(deptObj.sectionId);
      form.setFieldsValue({ sectionId: deptObj.sectionId, machineSelection: undefined });
    } else {
      form.setFieldsValue({ machineSelection: undefined });
    }
    if (deptId) {
      loadMachinesForDepartment(deptId);
    } else {
      setMachines([]);
    }
  };

  const handleSourceStoreChange = (storeId?: string) => {
    setSelectedSourceStoreId(storeId);
    // Stock belongs to the previous store. The store lookup below fills in the new figures.
    if (storeId !== selectedSourceStoreId) {
      setLineItems(lines => lines.map(line => line.itemId ? {
        ...line, availableStock: undefined, minimumStock: undefined, maximumStock: undefined, reorderLevel: undefined,
      } : line));
    }
    const storeObj = stores.find((s) => s.id === storeId);
    // If store has division and user hasn't set division yet, auto-set division
    if (storeObj?.divisionId && !activeDivisionId) {
      setActiveDivisionId(storeObj.divisionId);
      setDestDivisionId(storeObj.divisionId);
      form.setFieldsValue({ divisionId: storeObj.divisionId });
    }
  };

  // 3-Step Confirmation & Animated Success Modal state
  const [issueConfirmPhase, setIssueConfirmPhase] = useState<ConfirmAndSuccessPhase>('idle');
  const [pendingIssuePayload, setPendingIssuePayload] = useState<any>(null);
  const [issueFeedbackMeta, setIssueFeedbackMeta] = useState<{
    refNum: string;
    lineCount: number;
    storeName: string;
    errorMessage?: string;
    savedRecord?: MaterialIssue;
  }>({ refNum: '', lineCount: 0, storeName: '' });

  // Submit / Validate Material Issue -> Open Step 1 Confirmation
  const handleSave = async () => {
    try {
      const values = await form.validateFields();
      if (lineItems.length === 0) {
        message.warning('Please add at least one line item');
        return;
      }
      if (values.storeId && !isValidUUID(values.storeId)) {
        message.error('Please select a valid source store');
        return;
      }

      const hasRealMachine = Boolean(values.machineSelection && values.machineSelection !== 'OTHER_GENERAL');
      const occupied = new Set<string>();
      for (const line of lineItems) {
        if (!line.itemId || !isValidUUID(line.itemId)) {
          message.error(`Please select a valid item for line "${line.itemName || 'unknown'}"`);
          return;
        }
        if (!line.uomId || !isValidUUID(line.uomId)) {
          message.error(`Please select a valid UOM for line "${line.itemCode || line.itemName || 'item'}"`);
          return;
        }
        if (line.quantity === undefined || line.quantity === null || Number(line.quantity) <= 0) {
          message.error(`Enter an Issue Qty greater than zero for line "${line.itemCode || line.itemName || 'item'}"`);
          return;
        }
        const returned = returnQuantities(line);
        if (returned.oldItemReturnedQty > Number(line.quantity)) {
          message.error(`${line.itemCode || line.itemName} · Scrap and Holding together cannot exceed Issue Qty.`);
          return;
        }
        if (hasRealMachine) {
          if (splitPositions(line.slotLabel).length > 1 &&
              (!Number.isInteger(returned.oldReturnedScrapQty) || !Number.isInteger(returned.oldReturnedHoldingQty))) {
            message.error('Use whole Scrap and Holding quantities for individual machine positions.');
            return;
          }
          const error = positionError(line);
          if (error) {
            message.error(`${line.itemCode || line.itemName} · ${error}`);
            return;
          }
          for (const position of splitPositions(line.slotLabel)) {
            const key = line.itemId + '/' + positionKey(position);
            if (occupied.has(key)) {
              message.error(`${position} is already selected for ${line.itemCode || line.itemName}.`);
              return;
            }
            occupied.add(key);
          }
        }
      }

      // Combined Issue Qty per item across all lines must fit the available store stock.
      // When editing a posted note, the stock figure already excludes what this note issued.
      // Only lines in the stock unit are totalled. Posting converts and checks the others.
      if (lineItems.some(line => line.availableStock == null)) {
        message.warning('Stock for the selected store is not loaded yet. Try again in a moment, or reopen the note.');
        return;
      }
      const itemTotals = new Map<string, { code: string; uom: string; qty: number; lines: number; avail: number }>();
      for (const line of lineItems) {
        const id = line.itemId as string;
        // What this note already issued in another unit cannot be added back here.
        if (priorIssued.otherUnit.has(id)) continue;
        const entry = itemTotals.get(id) ?? {
          code: line.itemCode || line.itemName || 'item',
          uom: stockUnit(line),
          qty: 0,
          lines: 0,
          avail: Number(line.availableStock ?? 0) + (priorIssued.byItem[id] || 0),
        };
        if (!inOtherUnit(line)) {
          entry.qty += Number(line.quantity || 0);
          entry.lines += 1;
        }
        itemTotals.set(id, entry);
      }
      const fmt = formatSin;
      for (const t of itemTotals.values()) {
        const unit = t.uom ? ` ${t.uom}` : '';
        if (t.avail <= 0) {
          message.error(`Cannot issue item "${t.code}": it is out of stock (0 available in store).`);
          return;
        }
        if (t.qty > t.avail + 1e-9) {
          message.error(
            t.lines > 1
              ? `Cannot issue item "${t.code}": total Issue Qty across ${t.lines} lines (${fmt(t.qty)}${unit}) exceeds available store stock (${fmt(t.avail)}${unit}).`
              : `Cannot issue item "${t.code}": Issue Qty (${fmt(t.qty)}${unit}) exceeds available store stock (${fmt(t.avail)}${unit}).`,
          );
          return;
        }
      }

      // Resolve machine name for reference document
      let machineRef = 'General / Plant Allocation';
      if (values.machineSelection && values.machineSelection !== 'OTHER_GENERAL') {
        const found = machines.find((m) => m.id === values.machineSelection);
        if (found) {
          const mName = (found as any).machineName || (found as any).name || '';
          machineRef = mName ? `Machine: ${found.machineCode} — ${mName}` : `Machine: ${found.machineCode}`;
        }
      }

      const payload = {
        issueNumber: values.issueNumber,
        issueDate: values.issueDate ? values.issueDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
        storeId: values.storeId,
        divisionId: values.divisionId || activeDivisionId || undefined,
        sectionId: values.sectionId || undefined,
        departmentId: values.departmentId || undefined,
        issuedToDepartmentId: values.departmentId || undefined,
        issuedThrough: values.issuedThrough,
        purpose: values.purpose || (editingIssueId ? '' : undefined),
        referenceDocument: machineRef,
        remarks: values.issuedThrough === 'MAINTENANCE_TEAM' && values.linkedJob
          ? [values.remarks, '[Job Card #' + values.linkedJob + ']'].filter(Boolean).join('\n')
          : values.remarks || (editingIssueId ? '' : undefined),
        operatorName: values.operatorName ? String(values.operatorName).trim() : undefined,
        shiftInchargeName: values.shiftInchargeName ? String(values.shiftInchargeName).trim() : undefined,
        issuedByName: values.issuedByName ? String(values.issuedByName).trim() : currentUserDisplayName,
        lines: lineItems.map((l) => ({
          itemId: l.itemId,
          quantity: Number(l.quantity || 0),
          ...returnQuantities(l),
          uomId: l.uomId,
          // H2: relational machine + position for the tool-run lifecycle (no text parsing).
          machineId: hasRealMachine ? values.machineSelection : null,
          slotLabel: hasRealMachine ? splitPositions(l.slotLabel).join(', ') || null : null,
          remarks:
            l.remarks && l.partUsageSnapshot && !String(l.remarks).includes(l.partUsageSnapshot)
              ? `${l.remarks} | ${l.partUsageSnapshot}`
              : l.partUsageSnapshot || l.remarks || undefined,
        })),
      };

      const storeObj = stores.find((s) => s.id === values.storeId);
      setPendingIssuePayload(payload);
      setIssueFeedbackMeta({
        refNum: String(values.issueNumber || ''),
        lineCount: lineItems.length,
        storeName: storeObj?.storeName || 'Selected Store',
        savedRecord: undefined,
      });
      setIssueConfirmPhase('confirm');
    } catch {
      // form.validateFields handles field errors
    }
  };

  const executeIssueSave = async () => {
    if (!pendingIssuePayload) return;
    const isPostedEdit = Boolean(editingIssueId) && editingIssueStatus === 'POSTED';
    if (isPostedEdit && postedEditReason.trim().length < MIN_AR_REASON_LENGTH) {
      message.error(`Please enter a reason of at least ${MIN_AR_REASON_LENGTH} characters.`);
      return;
    }
    setIssueConfirmPhase('saving');
    setSubmitting(true);
    try {
      const res = editingIssueId
        ? await apiService.put<any>(
            `/store/material-issues/${editingIssueId}`,
            isPostedEdit ? { ...pendingIssuePayload, reason: postedEditReason.trim() } : pendingIssuePayload,
          )
        : await apiService.post<any>('/store/material-issues', pendingIssuePayload);
      const savedObj: MaterialIssue | undefined = res?.data || res;
      const savedRef = savedObj?.issueNumber || issueFeedbackMeta.refNum;
      storeIssuesCache.invalidateIssues();
      setIssueFeedbackMeta((prev) => ({
        ...prev,
        refNum: savedRef,
        savedRecord: savedObj?.id ? savedObj : undefined,
      }));
      setIssueConfirmPhase('success');
      setModalOpen(false);
      setEditingIssueId(null);
      setPendingIssuePayload(null);
      setPostedEditReason('');
      fetchData(true);
    } catch (err: any) {
      const msg: any =
        err?.response?.data?.message ||
        err?.message ||
        (editingIssueId ? 'Failed to update draft Store Issue Note' : 'Failed to create Store Issue Note');
      setIssueFeedbackMeta((prev) => ({
        ...prev,
        errorMessage: Array.isArray(msg) ? msg[0] : String(msg),
      }));
      setIssueConfirmPhase('error');
    } finally {
      setSubmitting(false);
    }
  };

  const [rowActionState, setRowActionState] = useState<{
    phase: ConfirmAndSuccessPhase;
    action: 'post' | 'cancel' | 'delete';
    record: MaterialIssue | null;
    errorMessage?: string;
  }>({ phase: 'idle', action: 'post', record: null });

  const openRowActionConfirm = (action: 'post' | 'cancel' | 'delete', record: MaterialIssue) => {
    setRowActionState({ phase: 'confirm', action, record });
  };

  const executeRowAction = async () => {
    const { action, record } = rowActionState;
    if (!record) return;
    setRowActionState((prev) => ({ ...prev, phase: 'saving', errorMessage: undefined }));
    try {
      if (action === 'post') {
        try {
          await apiService.post(`/store/material-issues/${record.id}/post`);
        } catch (postErr: any) {
          // M3: an Administrator may post beyond the Material Request quantity with a reason.
          const raw: any = postErr?.response?.data?.message;
          const text = Array.isArray(raw) ? raw.join(' ') : String(raw || '');
          if (!isAdmin || !isQuantityOverrideError(text)) throw postErr;
          const overrideReason = await askQuantityOverride(modal, `Store Issue Note ${record.issueNumber}`, text);
          if (!overrideReason) throw postErr;
          await apiService.post(`/store/material-issues/${record.id}/post`, { overrideReason });
        }
      } else if (action === 'cancel') {
        await apiService.post(`/store/material-issues/${record.id}/cancel`);
      } else if (action === 'delete') {
        await apiService.delete(`/store/material-issues/${record.id}`);
      }
      storeIssuesCache.invalidateIssues();
      setRowActionState((prev) => ({ ...prev, phase: 'success' }));
      fetchData(true);
    } catch (err: any) {
      const msg: any = err?.response?.data?.message || err?.message || `Failed to ${action} Store Issue Note`;
      setRowActionState((prev) => ({
        ...prev,
        phase: 'error',
        errorMessage: Array.isArray(msg) ? msg.join(', ') : String(msg),
      }));
    }
  };

  const [printVoucher, setPrintVoucher] = useState<StoreVoucherData | null>(null);

  const buildVoucherDataFromIssue = async (record: MaterialIssue): Promise<StoreVoucherData> => {
    const detail = await apiService.get<any>(`/store/material-issues/${record.id}`);
    const d = detail?.data || detail || record;
    const lines = Array.isArray(d.lines) ? d.lines : [];
    const refDoc = d.referenceDocument || record.referenceDocument || '';
    const machineName = refDoc.replace(/^Machine:\s*/i, '') || 'General / Plant Allocation';
    const route = d.issuedThrough ?? record.issuedThrough;
    const section = sectionMap[d.sectionId || record.sectionId || ''];
    const department = deptMap[d.issuedToDepartmentId || d.departmentId || record.issuedToDepartmentId || record.departmentId || ''];
    const notes = d.remarks ?? record.remarks ?? '';
    const job = route === 'MAINTENANCE_TEAM' ? readJob(notes) : { remarks: notes, linkedJob: undefined };
    return {
      type: 'MIV',
      documentNumber: d.issueNumber || record.issueNumber,
      date: (d.issueDate || record.issueDate) ? String(d.issueDate || record.issueDate).slice(0, 10) : undefined,
      status: d.status || record.status,
      divisionName: (d.divisionId || record.divisionId) ? divisionMap[d.divisionId || record.divisionId!] : undefined,
      storeName: record.storeName || ((d.storeId || record.storeId) ? storeMap[d.storeId || record.storeId] : undefined),
      sectionName: section,
      departmentName: department,
      machineName,
      operatorName: d.operatorName || record.operatorName || undefined,
      shiftInchargeName: d.shiftInchargeName || record.shiftInchargeName || undefined,
      issuedByName: d.issuedByName || record.issuedByName || currentUserDisplayName,
      purpose: d.purpose || record.purpose || undefined,
      // The shared voucher prints remarks in the preview, HTML and PDF.
      remarks: [...attribution(route, section, department, machineName, job.linkedJob), job.remarks].filter(Boolean).join('\u2028'),
      lines: lines.map((l: any, idx: number) => ({
        key: l.id || idx,
        lineNumber: idx + 1,
        itemCode: l.itemCode,
        itemName: l.itemName || l.itemId,
        uomCode: l.uomCode,
        weightPerMeter: l.weightPerMeter, gramsPerMeter: l.gramsPerMeter,
        quantity: Number(l.quantity || 0),
        ...returnQuantities(l),
        returnedQty: returnQuantities(l).oldItemReturnedQty,
        returnCondition: l.oldItemReturnCondition || null,
        lastIssuedInfo: l.lastIssuedSummary || undefined,
        remainingStock: l.remainingStock != null ? Number(l.remainingStock) : undefined,
        remainingStockUom: l.uomCode || undefined,
        remarks: l.remarks || undefined,
      })),
    };
  };

  const openPrintModal = async (record: MaterialIssue) => {
    try {
      const voucherData = await buildVoucherDataFromIssue(record);
      setPrintVoucher(voucherData);
    } catch {
      message.error('Failed to load issue details for printing');
    }
  };

  const handleDirectPrint = async (record: MaterialIssue) => {
    try {
      const voucherData = await buildVoucherDataFromIssue(record);
      printStoreVoucherHtml(voucherData);
    } catch {
      message.error('Failed to load issue details for printing');
    }
  };

  const handleDirectDownloadPdf = async (record: MaterialIssue) => {
    try {
      const voucherData = await buildVoucherDataFromIssue(record);
      downloadStoreVoucherPdf(voucherData);
      message.success(`Downloaded PDF for ${voucherData.documentNumber}`);
    } catch {
      message.error('Failed to generate PDF for this Store Issue Note');
    }
  };

  const handleViewDetails = async (record: MaterialIssue) => {
    setViewRecord(record);
    setLoadingView(true);
    try {
      const detail = await apiService.get<any>(`/store/material-issues/${record.id}`);
      const d = detail?.data || detail || record;
      setViewRecord(d);
    } catch {
      // Keep summary record in modal if detail fetch fails
    } finally {
      setLoadingView(false);
    }
  };

  // Unsaved items have no SIN detail yet. Use the Store lookup for all allocations.
  type StoreItemMetadata = SinConversion & {
    toolTrackingEligible?: boolean; baseUomId?: string; baseUom?: { code?: string }; uomCode?: string;
  };
  type StoreItemStock = Pick<StoreLineItem, 'availableStock' | 'minimumStock' | 'maximumStock' | 'reorderLevel'>;
  const draftStore = modalOpen ? selectedSourceStoreId : undefined;
  const trackingStore = watchedMachineSelection && watchedMachineSelection !== 'OTHER_GENERAL' ? draftStore : undefined;
  const [draftCatalog, setDraftCatalog] = useState<{
    store: string; items: Map<string, StoreItemMetadata>; stock?: Map<string, StoreItemStock>;
  }>();
  useEffect(() => {
    setDraftCatalog(undefined);
    if (!draftStore) return;
    const request = new AbortController();
    type Entry = { itemId: string; item?: StoreItemMetadata } & { [K in keyof StoreItemStock]?: number | string | null };
    const figure = (value?: number | string | null) => value == null ? undefined : Number(value);
    apiService.get<Entry[] | { data: Entry[] }>('/store/stores/' + draftStore + '/items', { limit: 1000 },
      { useEtag: true, signal: request.signal })
      .then(result => {
        const rows = Array.isArray(result) ? result : result.data;
        const items = new Map(rows.map(row => [row.itemId, row.item ?? {}]));
        const stock = new Map(rows.map((row): [string, StoreItemStock] => [row.itemId, {
          availableStock: figure(row.availableStock) ?? 0, minimumStock: figure(row.minimumStock),
          maximumStock: figure(row.maximumStock), reorderLevel: figure(row.reorderLevel),
        }]));
        if (!request.signal.aborted) setDraftCatalog({ store: draftStore, items, stock });
      })
      .catch(() => {
        if (!request.signal.aborted) setDraftCatalog({ store: draftStore, items: new Map() });
      });
    return () => request.abort();
  }, [draftStore]);

  // Fill the stock and stock unit of lines loaded from a saved note or kept through a store change.
  useEffect(() => {
    const stock = draftCatalog?.stock;
    if (!stock || draftCatalog.store !== draftStore) return;
    const incomplete = (line: StoreLineItem) => line.itemId && (line.availableStock == null || !line.stockUomId);
    setLineItems(lines => !lines.some(incomplete) ? lines : lines.map(line => {
      if (!line.itemId || !incomplete(line)) return line;
      const item = draftCatalog.items.get(line.itemId);
      return {
        ...line,
        ...(line.availableStock == null ? { availableStock: 0, ...stock.get(line.itemId) } : {}),
        stockUomId: line.stockUomId ?? item?.baseUomId,
        stockUomCode: line.stockUomCode ?? item?.baseUom?.code ?? item?.uomCode,
      };
    }));
  }, [draftCatalog, draftStore]);

  // A posted note's own quantities are already out of its store's stock, so an edit adds them back.
  // They do not apply to another store, and only the stock unit can be added.
  const originalStoreId = data.find(issue => issue.id === editingIssueId)?.storeId;
  const priorIssued = useMemo(() => {
    const byItem: Record<string, number> = {};
    const otherUnit = new Set<string>();
    if (editingIssueStatus !== 'POSTED' || (originalStoreId && originalStoreId !== selectedSourceStoreId)) return { byItem, otherUnit };
    for (const [key, quantity] of Object.entries(editingOriginalLineQtyMap)) {
      const [itemId, uomId] = key.split('/');
      const line = lineItems.find(l => l.itemId === itemId);
      const unit = line?.stockUomId ?? line?.uomId;
      if (!unit || !uomId || unit === uomId) byItem[itemId] = (byItem[itemId] ?? 0) + quantity;
      else otherUnit.add(itemId);
    }
    return { byItem, otherUnit };
  }, [editingIssueStatus, originalStoreId, selectedSourceStoreId, editingOriginalLineQtyMap, lineItems]);

  const draftItem = (line: StoreLineItem & SinConversion & { conversionItemId?: string }): StoreItemMetadata => {
    const item = draftCatalog?.store === draftStore ? draftCatalog?.items.get(line.itemId || '') : undefined;
    const original = line.conversionItemId === line.itemId ? line : undefined;
    return {
      gramsPerMeter: item?.gramsPerMeter ?? original?.gramsPerMeter,
      weightPerMeter: item?.weightPerMeter ?? original?.weightPerMeter,
      toolTrackingEligible: item?.toolTrackingEligible,
    };
  };

  const handleShareRowWhatsApp = async (record: MaterialIssue) => {
    try {
      const existingLines = Array.isArray(record.lines) ? record.lines : [];
      const needsFetch =
        existingLines.length === 0 ||
        existingLines.some((l: any) => l.remainingStock === undefined || l.lastIssuedSummary === undefined
          || (l.uomCode?.trim().toUpperCase() === 'KG'
            && (l.gramsPerMeter === undefined || l.weightPerMeter === undefined))
          || l.toolTrackingEligible === undefined || l.slotLabel === undefined);

      let source: any = record;
      if (needsFetch) {
        const detail = await apiService.get<any>(`/store/material-issues/${record.id}`);
        source = detail?.data || detail || record;
      }

      const lines = Array.isArray(source.lines) ? source.lines : [];
      const deptId = source.issuedToDepartmentId || source.departmentId || record.issuedToDepartmentId || record.departmentId;
      const divId = source.divisionId || record.divisionId;
      const secId = source.sectionId || record.sectionId;
      const refDoc = source.referenceDocument || record.referenceDocument || '';
      const machineLabel = refDoc.replace(/^Machine:\s*/i, '') || 'General / Plant Allocation';
      const route = source.issuedThrough ?? record.issuedThrough;
      const notes = source.remarks ?? record.remarks ?? '';
      const job = route === 'MAINTENANCE_TEAM' ? readJob(notes) : { remarks: notes, linkedJob: undefined };

      shareStoreIssueOnWhatsApp({
        sinNumber: source.issueNumber || record.issueNumber,
        date: source.issueDate || record.issueDate,
        divisionName: divId ? divisionMap[divId] : undefined,
        sectionName: [secId && sectionMap[secId], deptId && deptMap[deptId]].filter(Boolean).join(' · '),
        machineName: [machineLabel, ...attribution(route, sectionMap[secId], deptMap[deptId], machineLabel, job.linkedJob)].join('\n'),
        operatorName: source.operatorName || record.operatorName,
        shiftInchargeName: source.shiftInchargeName || record.shiftInchargeName,
        issuedByName: source.issuedByName || record.issuedByName || currentUserDisplayName,
        purpose: source.purpose || record.purpose,
        remarks: job.remarks,
        lines: lines.map((l: any) => ({
          itemCode: l.itemCode,
          itemName: l.itemName || l.itemId,
          weightPerMeter: l.weightPerMeter, gramsPerMeter: l.gramsPerMeter,
          quantity: Number(l.quantity || 0),
          uomCode: l.uomCode,
          ...returnQuantities(l),
          lastIssuedSummary: l.lastIssuedSummary,
          slotLabel: l.slotLabel,
          toolTrackingEligible: l.toolTrackingEligible === true,
          remainingStock: l.remainingStock != null ? Number(l.remainingStock) : undefined,
          remainingStockUom: l.uomCode,
          remarks: l.remarks,
        })),
      });
      message.success('WhatsApp Store Issue message opened and copied to clipboard');
    } catch {
      message.error('Failed to prepare WhatsApp message for this Store Issue Note');
    }
  };

  const handleShareFormWhatsApp = () => {
    const values = form.getFieldsValue();
    if (lineItems.length === 0) {
      message.warning('Please add at least one line item before sharing via WhatsApp');
      return;
    }
    let machineLabel = 'General / Plant Allocation';
    if (values.machineSelection && values.machineSelection !== 'OTHER_GENERAL') {
      const found = machines.find((m) => m.id === values.machineSelection);
      if (found) {
        const mName = (found as any).machineName || (found as any).name || '';
        machineLabel = mName ? `${found.machineCode} — ${mName}` : found.machineCode;
      }
    }
    const divId = values.divisionId || activeDivisionId;
    const secId = values.sectionId || destSectionId;
    const deptId = values.departmentId || destDepartmentId;

    // Match the editor's running balance. Posted quantities are already deducted from stock.
    const balances = new Map<string, number>();
    const remainingFor = (line: StoreLineItem) => {
      if (!line.itemId || line.availableStock == null) return undefined;
      // A balance cannot be worked out here once the item is issued in another unit.
      if (priorIssued.otherUnit.has(line.itemId)
        || lineItems.some(l => l.itemId === line.itemId && inOtherUnit(l))) return undefined;
      const prior = priorIssued.byItem[line.itemId] ?? 0;
      const available = balances.get(line.itemId) ?? (Number(line.availableStock) + prior);
      const remaining = Math.max(0, available - Number(line.quantity || 0));
      balances.set(line.itemId, remaining);
      return remaining;
    };

    shareStoreIssueOnWhatsApp({
      sinNumber: values.issueNumber || 'DRAFT',
      date: values.issueDate ? values.issueDate.format('YYYY-MM-DD') : dayjs().format('YYYY-MM-DD'),
      divisionName: divId ? divisionMap[divId] : undefined,
      sectionName: [secId && sectionMap[secId], deptId && deptMap[deptId]].filter(Boolean).join(' · '),
      machineName: [machineLabel, ...attribution(values.issuedThrough, sectionMap[secId], deptMap[deptId], machineLabel, values.linkedJob)].join('\n'),
      operatorName: values.operatorName ? String(values.operatorName).trim() : undefined,
      shiftInchargeName: values.shiftInchargeName ? String(values.shiftInchargeName).trim() : undefined,
      issuedByName: values.issuedByName ? String(values.issuedByName).trim() : currentUserDisplayName,
      purpose: values.purpose,
      remarks: values.remarks,
      lines: lineItems.map((l) => {
        const metadata = draftItem(l);
        return {
          itemCode: l.itemCode,
          itemName: l.itemName,
          gramsPerMeter: metadata.gramsPerMeter,
          weightPerMeter: metadata.weightPerMeter,
          quantity: Number(l.quantity || 0),
          uomCode: l.uomCode,
          ...returnQuantities(l),
          toolTrackingEligible: Boolean(trackingStore && metadata.toolTrackingEligible
            && machines.some(m => m.id === values.machineSelection)),
          lastIssuedSummary: l.partUsageSnapshot,
          slotLabel: trackingStore ? l.slotLabel : undefined,
          remainingStock: remainingFor(l),
          remainingStockUom: stockUnit(l),
          remarks: l.remarks,
        };
      }),
    });
    message.success('WhatsApp Store Issue message opened and copied to clipboard');
  };

  // Delete Issue
  const handleDelete = async (id: string) => {
    try {
      await apiService.delete(`/store/material-issues/${id}`);
      storeIssuesCache.invalidateIssues();
      message.success('Store Issue Note deleted successfully');
      fetchData(true);
    } catch (err: any) {
      const msg: any = err?.response?.data?.message;
      message.error(Array.isArray(msg) ? msg[0] : 'Failed to delete Store Issue Note');
    }
  };

  // Filtered list based on status and search query
  const storeObjMap = useMemo(() => {
    const map: Record<string, StoreOption> = {};
    stores.forEach((st) => {
      map[st.id] = st;
    });
    return map;
  }, [stores]);

  const destinations = useMemo(() => [
    ...departments.map(d => ({ value: 'dept:' + d.id, label: deptMap[d.id] + ' · Department', division: d.divisionId })),
    ...sections.map(s => ({ value: 'section:' + s.id, label: sectionMap[s.id] + ' · Section', division: s.divisionId })),
  ].sort((a, b) => a.label.localeCompare(b.label)), [departments, sections, deptMap, sectionMap]);
  const sectionByDept = useMemo(() => new Map(departments.map(d => [d.id, d.sectionId])), [departments]);
  const matching = useMemo(() => {
    const activeRange = resolveStoreDateRange(datePreset, customDateRange);
    return data.filter((item) => {
      const dept = item.issuedToDepartmentId || item.departmentId || '';
      const section = item.sectionId || sectionByDept.get(dept);
      if (destination && destination !== 'dept:' + dept && destination !== 'section:' + section) return false;
      if (filterStoreId && item.storeId !== filterStoreId) return false;
      if (filterDivisionId) {
        const stDivId = storeObjMap[item.storeId]?.divisionId;
        const itemDivId = item.divisionId || stDivId;
        if (itemDivId !== filterDivisionId) return false;
      }
      if (activeRange && item.issueDate) {
        const d = dayjs(item.issueDate);
        if (d.isValid() && (d.isBefore(activeRange[0], 'day') || d.isAfter(activeRange[1], 'day'))) {
          return false;
        }
      }
      if (!searchQuery) return true;
      const q = searchQuery.toLowerCase();
      const matchNum = item.issueNumber?.toLowerCase().includes(q);
      const matchPurpose = item.purpose?.toLowerCase().includes(q);
      const matchRef = item.referenceDocument?.toLowerCase().includes(q);
      const matchStore = storeMap[item.storeId]?.toLowerCase().includes(q);
      const matchRemarks = item.remarks?.toLowerCase().includes(q);
      const matchOperator = item.operatorName?.toLowerCase().includes(q);
      const matchIncharge = item.shiftInchargeName?.toLowerCase().includes(q);
      const matchIssuedBy = item.issuedByName?.toLowerCase().includes(q);
      const matchLines = (item.lines || []).some(
        (ln: any) =>
          String(ln.itemCode || '').toLowerCase().includes(q) ||
          String(ln.itemName || '').toLowerCase().includes(q),
      );
      return (
        matchNum ||
        matchPurpose ||
        matchRef ||
        matchStore ||
        matchRemarks ||
        matchOperator ||
        matchIncharge ||
        matchIssuedBy ||
        matchLines
      );
    });
  }, [data, destination, sectionByDept, filterStoreId, filterDivisionId, datePreset, customDateRange, searchQuery, storeMap, storeObjMap]);

  const filteredData = useMemo(() => {
    const status = view === 'consumption' ? 'POSTED' : activeTab;
    return status === 'ALL' ? matching : matching.filter(r => r.status === status);
  }, [matching, activeTab, view]);
  const draftCount = matching.filter((d) => d.status === 'DRAFT').length;
  const postedCount = matching.filter((d) => d.status === 'POSTED').length;
  const cancelledCount = matching.filter((d) => d.status === 'CANCELLED').length;

  const badgeStyle = (status?: string): React.CSSProperties => {
    const [color, background, borderColor] =
      status === 'POSTED' || status === 'HOLDING'
        ? [token.colorSuccessText, token.colorSuccessBg, token.colorSuccessBorder]
        : status === 'CANCELLED' || status === 'SCRAP'
          ? [token.colorErrorText, token.colorErrorBg, token.colorErrorBorder]
          : [token.colorTextSecondary, token.colorFillAlter, token.colorBorder];
    return {
      color, background, borderColor, borderRadius: 999, margin: 0, paddingInline: token.paddingXS,
      fontSize: token.fontSizeSM, lineHeight: '20px', fontWeight: 600, whiteSpace: 'nowrap',
    };
  };

  const rolePill = (role: 'Store Incharge' | 'Operator' | 'Shift Incharge', name?: string) => {
    const [background, border] = role === 'Store Incharge'
      ? [token.colorPrimaryBg, token.colorPrimaryBorder]
      : role === 'Operator'
        ? [token.colorInfoBg, token.colorInfoBorder]
        : [token.colorFillAlter, token.colorBorder];
    return (
      <div style={{
        background, border: `1px solid ${border}`, borderRadius: token.borderRadiusLG,
        padding: `2px ${token.paddingXS}px`, width: 'fit-content', maxWidth: '100%',
        whiteSpace: 'nowrap', lineHeight: token.lineHeight,
      }}>
        <span style={{ display: role === 'Store Incharge' ? 'inline' : 'block', color: token.colorTextSecondary,
          textTransform: 'uppercase', fontSize: token.fontSizeSM, fontWeight: 600 }}>
          {role}:{' '}
        </span>
        <strong style={{ color: token.colorText, fontWeight: 700, whiteSpace: 'nowrap' }}>{name?.trim() || '—'}</strong>
      </div>
    );
  };

  const registerRows = useMemo((): StoreIssueExportRow[] => {
    return filteredData.map((r) => {
      const deptId = r.issuedToDepartmentId || r.departmentId;
      const sectionId = r.sectionId || sectionByDept.get(deptId || '');
      const lines = (r.lines ?? []).map(ln => ({
        ...ln, group: consumptionGroup(ln),
      }));
      const itemSummary = issueItemSummary(lines);
      return {
        id: r.id, departmentId: deptId, stockLocationId: storeObjMap[r.storeId]?.warehouseId || r.storeId,
        issueNumber: r.issueNumber,
        issueDate: r.issueDate ? dayjs(r.issueDate).format('YYYY-MM-DD') : '',
        status: r.status,
        divisionName: r.divisionId ? divisionMap[r.divisionId] || '' : '',
        storeName: r.storeName || (r.storeId ? storeMap[r.storeId] || '' : ''),
        sectionName: sectionId ? sectionMap[sectionId] || '' : '',
        departmentName: deptId ? deptMap[deptId] || '' : '',
        machineAllocation: (r.referenceDocument || 'General Allocation').replace(/^Machine:\s*/i, ''),
        operatorName: r.operatorName || '',
        shiftInchargeName: r.shiftInchargeName || '',
        storeInchargeName: r.issuedByName || '',
        purpose: r.purpose || '',
        remarks: r.remarks || '',
        lineCount: lines.length,
        itemSummary,
        lines: lines.map((ln: any, idx: number) => ({
          itemId: ln.itemId, uomId: ln.uomId, group: ln.group, weightPerMeter: ln.weightPerMeter, gramsPerMeter: ln.gramsPerMeter,
          lineNumber: ln.lineNumber ?? idx + 1,
          itemCode: ln.itemCode,
          itemName: ln.itemName,
          quantity: Number(ln.quantity || 0),
          remainingStock: ln.remainingStock == null ? undefined : Number(ln.remainingStock),
          uomCode: ln.uomCode,
          ...returnQuantities(ln),
          unitCost: ln.unitCost != null ? Number(ln.unitCost) : null,
          totalCost: ln.totalCost != null ? Number(ln.totalCost) : null,
          remarks: ln.remarks,
        })),
      };
    });
  }, [filteredData, storeObjMap, sectionByDept, divisionMap, storeMap, sectionMap, deptMap]);

  const stats = useMemo(() => summarizeIssues(registerRows), [registerRows]);
  const linerDrafts = useMemo(() => view === 'consumption' ? matching.filter(issue =>
    issue.status === 'DRAFT' && issue.lines?.some(line => consumptionGroup(line) === 'PE Liner')
  ).length : 0, [view, matching]);

  const groupOptions = useMemo(() => {
    // Match the item and UOM identity used by summarizeIssues, across all posted pages.
    const keys = new Map(issueGroups.map(label => [label, new Set<string>()] as const));
    for (const row of registerRows) {
      if (row.status !== 'POSTED') continue;
      for (const line of row.lines ?? []) {
        if (!line.group || line.group === 'Other') continue;
        keys.get(line.group)?.add(JSON.stringify([line.itemId || line.itemCode || line.itemName,
          line.uomId || line.uomCode?.trim().toUpperCase() || 'Unknown']));
      }
    }
    return (['All Items', ...issueGroups] as const).map(key => ({
      key, label: `${key} (${formatSin(key === 'All Items' ? stats.items.length : keys.get(key)!.size)})`,
    }));
  }, [registerRows, stats.items.length]);

  const rows = useMemo(() => {
    if (view === 'register') return registerRows;
    return registerRows.flatMap(row => {
      if (row.status !== 'POSTED') return [];
      const lines = (row.lines ?? []).filter(line => group === 'All Items' || line.group === group);
      return lines.length ? [{ ...row, lines, lineCount: lines.length, itemSummary: issueItemSummary(lines) }] : [];
    });
  }, [registerRows, view, group]);
  const consumption = useMemo(() => view === 'consumption' && group !== 'All Items'
    ? summarizeIssues(rows) : stats, [view, group, rows, stats]);
  const range = resolveStoreDateRange(datePreset, customDateRange);
  const reportOptions = {
    consumption: view === 'consumption',
    filterSummary: [
      range ? range.map(d => d.format('DD MMM YYYY')).join(' to ') : 'All dates',
      view === 'consumption' ? 'Posted · ' + group : activeTab === 'ALL' ? 'All statuses' : activeTab,
      filterDivisionId && divisionMap[filterDivisionId],
      destinations.find(d => d.value === destination)?.label,
      filterStoreId && storeMap[filterStoreId],
      searchQuery && 'Search: ' + searchQuery,
    ].filter(Boolean).join(' · '),
  };
  const handleExportExcel = (format: 'xlsx' | 'csv') => {
    if (rows.length === 0) {
      message.warning('No Store Issue Notes match the current filter to export');
      return;
    }
    const stamp = sinTimestamp().replace(/[^a-z0-9]+/gi, '_');
    if (format === 'csv') {
      // Totals sit under their own columns: Lines, Items Summary, Scrap and Holding. Units stay separate.
      const totals = summarizeIssues(rows);
      const footer = [
        ['Total (posted only)', ...Array<string>(10).fill(''), totals.lines, 'Issued: ' + totals.issued, totals.scrap, totals.holding, '', ''],
        [`Generated ${sinTimestamp()} · ${reportOptions.filterSummary}`],
      ].map(cells => cells.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','));
      const csv = [buildStoreIssuesCsv(rows), ...footer].join('\r\n');
      triggerDownloadBlob(
        new Blob([csv], { type: 'text/csv;charset=utf-8;' }),
        `Store_Issue_Notes_${stamp}.csv`,
      );
      message.success(`Exported ${rows.length} Store Issue Notes to CSV`);
      return;
    }
    const blob = buildStoreIssuesXlsxBlob(rows, reportOptions.filterSummary);
    triggerDownloadBlob(blob, `Store_Issue_Notes_${stamp}.xlsx`);
    message.success(`Exported ${rows.length} Store Issue Notes to Excel (.xlsx)`);
  };

  const outputReport = (pdf: boolean) => {
    if (!rows.length || (reportOptions.consumption && !consumption.items.length)) {
      message.warning('No records match the selected view and filters.');
      return;
    }
    try {
      if (pdf) exportStoreIssuesPdf(rows, reportOptions);
      else printStoreIssues(rows, reportOptions);
    } catch {
      message.error('Could not generate the report.');
    }
  };

  const consumptionColumns: ColumnsType<Consumption> = ([
    'code', 'name', 'unit', 'issued', 'meters', 'holding', 'scrap', 'cost', 'vouchers', 'remainingStock', 'stockMeters',
  ] as const).map((field, i) => ({
    title: consumptionHeaders[i], key: field, dataIndex: field,
    width: [145, 270, 80, 150, 145, 155, 145, 160, 130, 160, 180][i],
    ellipsis: field === 'name' || field === 'code',
    align: i >= 3 ? 'right' : 'left',
    sorter: (a, b) => i >= 3 ? Number(a[field]) - Number(b[field]) : String(a[field]).localeCompare(String(b[field])),
    render: (value: string | number | null) => (
      <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: field === 'cost' ? 700 : field === 'name' ? 600 : 400 }}>
        {typeof value === 'number' ? formatSin(field === 'meters' || field === 'stockMeters' ? displayMeters(value) : value) : value ?? '—'}
      </span>
    ),
  }));
  const columns: ColumnsType<MaterialIssue> = [
    {
      title: 'SIN #',
      dataIndex: 'issueNumber',
      key: 'issueNumber',
      width: 266,
      fixed: isMobile ? false : 'left',
      className: 'pwi-sin-tabular',
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (v: string, r) => (
        <div style={{ display: 'grid', gap: token.marginXXS, width: 242 }}>
          {rolePill('Store Incharge', r.issuedByName)}
          <Typography.Text strong style={{ color: token.colorPrimary, display: 'block', whiteSpace: 'nowrap' }}>
            {v}
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM, whiteSpace: 'nowrap' }}>
            {registerDateTime(r)}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: 'Source Store',
      dataIndex: 'storeId',
      key: 'storeId',
      width: 180,
      className: 'pwi-sin-nowrap-cell',
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (id: string, r) => {
        const st = storeObjMap[id];
        const fallbackLabel = storeMap[id] || r.storeName || id || '—';
        const parts = String(fallbackLabel).split(/\s*[—–]\s*/);
        const storeCode = st?.storeCode || (parts.length > 1 ? parts[0].trim() : fallbackLabel);
        const storeName = st?.storeName || (parts.length > 1 ? parts.slice(1).join(' — ').trim() : '');
        const combinedLower = `${storeCode} ${storeName}`.toLowerCase();
        const isGeneral =
          st?.storeType === 'GENERAL' ||
          combinedLower.includes('general') ||
          combinedLower.includes('gs');

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, lineHeight: 1.3 }}>
            <span style={{ fontWeight: 700, fontSize: 13, color: token.colorText }}>
              {storeCode}
            </span>
            {storeName && (
              <span style={{ fontSize: 12, fontWeight: 500, color: token.colorTextSecondary }}>
                {storeName}
              </span>
            )}
            {isGeneral && (
              <Tag style={{ ...badgeStyle(), width: 'fit-content' }}>
                General Store
              </Tag>
            )}
          </div>
        );
      },
    },
    {
      title: 'Issued Item(s)',
      key: 'issuedItems',
      width: 510,
      minWidth: 440,
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      onCell: () => ({ style: { paddingBlock: 0 } }),
      render: (_: unknown, issue: MaterialIssue) => (
        <IssuedItemsCell key={issue.id} issue={issue} storeName={storeObjMap[issue.storeId]?.storeName} />
      ),
    },
    {
      title: 'Target Department & Machine',
      key: 'destination',
      width: 245,
      className: 'pwi-sin-nowrap-cell',
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (_: any, r: MaterialIssue) => {
        const deptId = r.issuedToDepartmentId || r.departmentId;
        const deptName = deptId ? deptMap[deptId] || 'Department' : 'Factory Dept';
        const secName = r.sectionId ? sectionMap[r.sectionId] : undefined;
        const machineRef = r.referenceDocument || 'General Allocation';
        const isSpecificMachine = machineRef.toLowerCase().includes('machine:');

        return (
          <Space direction="vertical" size={3}>
            <Space size={4}>
              <ApartmentOutlined style={{ color: token.colorPrimary }} />
              <Typography.Text strong style={{ fontSize: '12.5px', whiteSpace: 'nowrap' }}>
                {secName ? `${secName} · ${deptName}` : deptName}
              </Typography.Text>
            </Space>
            <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              {routeText(r.issuedThrough)}
            </Typography.Text>
            {isSpecificMachine ? (
              <Tag icon={<SettingOutlined />} style={badgeStyle()}>
                {machineRef.replace(/^Machine:\s*/i, '')}
              </Tag>
            ) : (
              <Tag style={{ fontSize: '11px', margin: 0, whiteSpace: 'nowrap' }}>
                {machineRef}
              </Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: 'Personnel',
      key: 'personnel',
      width: 220,
      minWidth: 195,
      render: (_: unknown, r: MaterialIssue) => (
        <div style={{ display: 'grid', gap: token.marginXXS, minWidth: 195, width: 'max-content' }}>
          {rolePill('Operator', r.operatorName)}
          {rolePill('Shift Incharge', r.shiftInchargeName)}
        </div>
      ),
    },
    {
      title: 'Purpose / Remarks',
      dataIndex: 'purpose',
      key: 'purpose',
      width: 240,
      minWidth: 220,
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (v: string, r) => (
        <Tooltip title={r.remarks ? `${v || 'No purpose'} | Remarks: ${r.remarks}` : v}>
          <span style={{ display: 'block', maxWidth: 224, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
            {v || r.remarks || '—'}
          </span>
        </Tooltip>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 105,
      className: 'pwi-sin-nowrap-cell',
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (status: string) => <Tag style={badgeStyle(status)}>{status}</Tag>,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 245,
      fixed: isMobile ? false : 'right',
      className: 'pwi-sin-nowrap-cell',
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (_: any, record: MaterialIssue) => (
        <Space size={4} wrap={false}>
          <Tooltip title="View Details">
            <Button
              size="small"
              icon={<EyeOutlined />}
              aria-label="View Details"
              onClick={() => handleViewDetails(record)}
            />
          </Tooltip>
          {canUpdate && (record.status === 'DRAFT' || (record.status === 'POSTED' && isAdmin)) && (
            <Tooltip title={record.status === 'POSTED' ? 'Edit Posted SIN (Administrator)' : 'Edit SIN'}>
              <Button
                size="small"
                icon={<EditOutlined />}
                aria-label="Edit SIN"
                onClick={() => handleEditDraft(record)}
                style={{ borderColor: token.colorWarningBorder, color: token.colorWarningText }}
              />
            </Tooltip>
          )}
          <Tooltip title="Print SIN Slip">
            <Button
              size="small"
              icon={<PrinterOutlined />}
              aria-label="Print SIN Slip"
              onClick={() => handleDirectPrint(record)}
            />
          </Tooltip>
          <Tooltip title="Download PDF">
            <Button
              size="small"
              icon={<FilePdfOutlined />}
              aria-label="Download PDF"
              onClick={() => handleDirectDownloadPdf(record)}
            />
          </Tooltip>
          <Tooltip title="Share via WhatsApp">
            <Button
              size="small"
              icon={<WhatsAppOutlined />}
              aria-label="Share via WhatsApp"
              disabled={loading}
              onClick={() => handleShareRowWhatsApp(record)}
              style={{ color: token.colorSuccessText, borderColor: token.colorSuccessBorder }}
            />
          </Tooltip>
          {record.status === 'DRAFT' && canPost && (
            <Tooltip title="Post to Stock">
              <Button
                type="primary"
                size="small"
                icon={<CheckOutlined />}
                aria-label="Post to Stock"
                onClick={() => openRowActionConfirm('post', record)}
              />
            </Tooltip>
          )}
          {record.status === 'DRAFT' && (
            <Tooltip title="Cancel Draft">
              <Button
                size="small"
                icon={<RollbackOutlined />}
                aria-label="Cancel Draft"
                onClick={() => openRowActionConfirm('cancel', record)}
              />
            </Tooltip>
          )}
          {(record.status === 'DRAFT' || record.status === 'CANCELLED') && (
            <Tooltip title="Delete SIN">
              <Button
                danger
                size="small"
                icon={<DeleteOutlined />}
                aria-label="Delete SIN"
                onClick={() => openRowActionConfirm('delete', record)}
              />
            </Tooltip>
          )}
          <ArAdminActions
            documentLabel="Store Issue Note"
            code={record.issueNumber}
            onDone={() => {
              storeIssuesCache.invalidateIssues();
              fetchData(true);
            }}
            actions={[
              ...(record.status === 'POSTED'
                ? [
                    {
                      key: 'cancel',
                      label: 'Cancel & Reverse SIN',
                      icon: <RollbackOutlined />,
                      title: `Cancel posted Store Issue Note ${record.issueNumber}?`,
                      description:
                        'The issued stock is returned to the store, the GL consumption journal is reversed and any machine tool run started by this note is voided, all in one transaction.',
                      okText: 'Cancel & Reverse',
                      danger: true,
                      method: 'patch' as const,
                      path: `/store/material-issues/${record.id}/admin-cancel`,
                      success: `Store Issue Note ${record.issueNumber} cancelled and reversed.`,
                    },
                  ]
                : []),
              ...(record.status === 'CANCELLED'
                ? [
                    {
                      key: 'reopen',
                      label: 'Reopen as Draft',
                      icon: <EditOutlined />,
                      title: `Reopen Store Issue Note ${record.issueNumber}?`,
                      description: 'The note returns to DRAFT so it can be corrected and posted again.',
                      okText: 'Reopen',
                      method: 'patch' as const,
                      path: `/store/material-issues/${record.id}/admin-reopen`,
                      success: `Store Issue Note ${record.issueNumber} reopened as draft.`,
                    },
                  ]
                : []),
              ...(record.status === 'POSTED'
                ? [
                    {
                      key: 'delete',
                      label: 'Delete SIN',
                      icon: <DeleteOutlined />,
                      title: `Delete posted Store Issue Note ${record.issueNumber}?`,
                      description:
                        'The stock and GL journal are reversed first, then the note is moved to the Recycle Bin.',
                      okText: 'Delete',
                      danger: true,
                      method: 'delete' as const,
                      path: `/store/material-issues/${record.id}/admin`,
                      success: `Store Issue Note ${record.issueNumber} reversed and deleted.`,
                    },
                  ]
                : []),
            ]}
          />
        </Space>
      ),
    },
  ];

  const { visibleColumns, selectorProps } = useColumnVisibility(
    'pwi_cols_store_issues',
    columns,
    { lockedKeys: ['issueNumber', 'actions'] },
  );

  const statusOptions = [
    { key: 'ALL', label: `All Issues (${matching.length})` },
    { key: 'DRAFT', label: `Draft (${draftCount})` },
    { key: 'POSTED', label: `Posted (${postedCount})` },
    { key: 'CANCELLED', label: `Cancelled (${cancelledCount})` },
  ];

  const renderVoucherDetails = (issue: MaterialIssue) => {
    const departmentId = issue.issuedToDepartmentId || issue.departmentId || '';
    const sectionId = issue.sectionId || sectionByDept.get(departmentId) || '';
    const divisionId = issue.divisionId || storeObjMap[issue.storeId]?.divisionId || '';
    type VoucherLine = IssuedLine & { lineNumber?: number; lastIssuedSummary?: string };
    const lines: VoucherLine[] = Array.isArray(issue.lines) ? issue.lines : [];
    const labelStyle: React.CSSProperties = {
      fontSize: token.fontSizeSM, color: token.colorTextSecondary, fontWeight: 600,
      letterSpacing: '0.04em', textTransform: 'uppercase',
    };
    const field = (label: string, value?: React.ReactNode, full = false) => (
      <div style={{ minWidth: 0, gridColumn: full ? '1 / -1' : undefined }}>
        <dt style={labelStyle}>{label}</dt>
        <dd style={{ margin: 0, marginTop: token.marginXXS, color: token.colorText, fontWeight: 700,
          whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {value || <Typography.Text type="secondary">—</Typography.Text>}
        </dd>
      </div>
    );
    const card = (icon: React.ReactNode, title: string, fields: React.ReactNode) => (
      <section style={{
        padding: token.paddingLG, background: token.colorBgContainer, minWidth: 0,
        border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG,
      }}>
        <Space size={token.marginXS} style={{ fontWeight: 700, fontSize: token.fontSizeLG }}>
          <span style={{ color: token.colorPrimary }}>{icon}</span>{title}
        </Space>
        <dl style={{
          display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, max(192px, 45%)), 1fr))',
          gap: token.marginLG, margin: 0, marginTop: token.marginLG,
        }}>{fields}</dl>
      </section>
    );

    // A warehouse balance is a snapshot and can repeat across several lines.
    // Total only movements, keeping each unit separate even on draft vouchers.
    const totals = new Map<string, { unit: string; issued: number; meters: number | null; oldReturnedScrapQty: number; oldReturnedHoldingQty: number }>();
    lines.forEach((line, index) => {
      const unit = line.uomCode?.trim().toUpperCase();
      const key = unit || line.uomId || `line-${index}`;
      const total = totals.get(key) || { unit: unit || '—', issued: 0, meters: null, oldReturnedScrapQty: 0, oldReturnedHoldingQty: 0 };
      total.issued += Number(line.quantity || 0);
      const meters = equivalentMeters(Number(line.quantity), unit, line.weightPerMeter, line.gramsPerMeter);
      if (meters != null) total.meters = (total.meters ?? 0) + meters;
      const split = returnQuantities(line);
      total.oldReturnedScrapQty += split.oldReturnedScrapQty;
      total.oldReturnedHoldingQty += split.oldReturnedHoldingQty;
      totals.set(key, total);
    });
    const header = (title: string) => <span style={{ ...labelStyle, whiteSpace: 'nowrap' }}>{title}</span>;
    return (
      <div style={{ padding: token.paddingLG, display: 'grid', gap: token.marginLG, gridTemplateColumns: 'minmax(0, 1fr)',
        overflowY: 'auto', background: token.colorBgLayout }}>
        <div style={{ display: 'grid', gap: token.marginLG,
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 460px), 1fr))' }}>
          {card(<FileTextOutlined />, 'Voucher & Destination', <>
            {field('SIN #', <span style={{ color: token.colorPrimaryText }}>{issue.issueNumber}</span>)}
            {field('Issue Date & Time (PKT)', <span style={{ whiteSpace: 'nowrap', fontSize: token.fontSizeSM }}>
              {registerDateTime(issue)}
            </span>)}
            {field('Division', divisionMap[divisionId])}
            {field('Source Store', issue.storeName || storeMap[issue.storeId])}
            {field('Destination Section', sectionMap[sectionId])}
            {field('Target Department', deptMap[departmentId])}
            {field('Issued Through', routeLabel(issue.issuedThrough))}
            {field('Machine / Allocation', (issue.referenceDocument || 'General / Plant Allocation').replace(/^Machine:\s*/i, ''), true)}
          </>)}
          {card(<UserOutlined />, 'Personnel & Purpose', <>
            {field('Store Incharge', issue.issuedByName, true)}
            {field('Operator Name', issue.operatorName)}
            {field('Shift Incharge', issue.shiftInchargeName)}
            {field('Purpose', issue.purpose, true)}
            {field('Remarks', issue.remarks, true)}
          </>)}
        </div>
        <section style={{ background: token.colorBgContainer, border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: `${token.paddingMD}px ${token.paddingLG}px` }}>
            <strong style={{ fontSize: token.fontSizeLG }}>Issued Items</strong>
            <span style={labelStyle}>{lines.length} {lines.length === 1 ? 'line' : 'lines'}</span>
          </div>
          <Table<VoucherLine>
            size="small"
            loading={loadingView}
            pagination={false}
            rowKey={(line, index) => String(line.id || line.lineNumber || index)}
            dataSource={lines}
            tableLayout="fixed"
            scroll={{ x: 940 }}
            columns={[
              { title: header('#'), width: 42, align: 'center', key: 'line', render: (_, line, i) => line.lineNumber ?? i + 1 },
              { title: header('Item Code'), dataIndex: 'itemCode', width: 128,
                render: code => <strong style={{ fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' }}>{code || '—'}</strong> },
              { title: header('Item Description'), dataIndex: 'itemName',
                render: (name, line) => <span style={{ overflowWrap: 'anywhere', fontWeight: 600 }}>
                  {name || '—'} {line.lastIssuedSummary && (
                    <Tooltip title={`Last issued: ${line.lastIssuedSummary}`}>
                      <InfoCircleOutlined tabIndex={0} aria-label="Last issued information" style={{ color: token.colorTextSecondary }} />
                    </Tooltip>
                  )}
                  <PositionBadges label={line.slotLabel} />
                </span> },
              { title: header('UOM'), dataIndex: 'uomCode', width: 68, align: 'center' },
              { title: header('Issued Qty'), dataIndex: 'quantity', width: 180, align: 'right',
                render: (value, line) => <strong>{formatSin(Number(value || 0))} {line.uomCode}{meterSuffix(Number(value), line.uomCode, line.weightPerMeter, line.gramsPerMeter)}</strong> },
              { title: header('Old Returned'), dataIndex: 'oldItemReturnedQty', width: 152, align: 'right',
                render: (_, line) => <ReturnBadges line={line} empty="—" /> },
              { title: header('Remaining Store Stock'), dataIndex: 'remainingStock', width: 212, align: 'right',
                render: (value, line) => value == null ? '—' : <strong>{formatSin(Number(value))} {line.uomCode}{meterSuffix(Number(value), line.uomCode, line.weightPerMeter, line.gramsPerMeter)}</strong> },
            ]}
            summary={() => (
              <Table.Summary>
                {Array.from(totals, ([key, total]) => (
                  <Table.Summary.Row key={key} style={{ background: token.colorFillAlter, fontWeight: 700 }}>
                    <Table.Summary.Cell index={0} colSpan={3}>Total</Table.Summary.Cell>
                    <Table.Summary.Cell index={3} align="center">{total.unit}</Table.Summary.Cell>
                    <Table.Summary.Cell index={4} align="right">{formatSin(total.issued)}{total.meters != null && ` (${formatSin(displayMeters(total.meters))} M)`}</Table.Summary.Cell>
                    <Table.Summary.Cell index={5} align="right"><ReturnBadges line={total} empty="—" /></Table.Summary.Cell>
                    <Table.Summary.Cell index={6} align="right">—</Table.Summary.Cell>
                  </Table.Summary.Row>
                ))}
              </Table.Summary>
            )}
          />
        </section>
      </div>
    );
  };

  const activeDivisionName = activeDivisionId ? divisionMap[activeDivisionId] : undefined;

  return (
    <div className="pwi-sin-page">
      <style>{`
        .pwi-sin-page .sin-register-toolbar {
          display: flex;
          align-items: center;
          gap: ${token.marginSM}px;
          overflow-x: auto;
          padding-block: ${token.paddingXXS}px;
          margin-bottom: ${token.marginSM}px;
        }
        .pwi-sin-page .sin-register-toolbar > * {
          flex: none;
        }
        .pwi-sin-page .sin-pill-track {
          display: inline-flex;
          white-space: nowrap;
          gap: ${token.marginXXS}px;
          padding: ${token.paddingXXS}px;
          border: 1px solid ${token.colorBorder};
          background: ${token.colorFillAlter};
          border-radius: 22px;
        }
        .pwi-sin-page .sin-pill-track > button {
          padding: 6px ${token.paddingXS}px;
          min-height: 34px;
          border: 1px solid ${token.colorBorder};
          border-radius: 999px;
          background: ${token.colorBgContainer};
          color: ${token.colorText};
          font: inherit;
          font-size: ${token.fontSizeSM}px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
          cursor: pointer;
          transition: background ${token.motionDurationFast}, border-color ${token.motionDurationFast}, box-shadow ${token.motionDurationFast};
        }
        .pwi-sin-page .sin-pill-track > button[aria-pressed="true"] {
          background: ${token.colorPrimary};
          border-color: ${token.colorPrimary};
          color: ${token.colorTextLightSolid};
          font-weight: 700;
          box-shadow: ${token.boxShadowSecondary};
        }
        .pwi-sin-page .sin-pill-track > button[aria-pressed="false"]:hover {
          background: ${token.colorPrimaryBg};
          border-color: ${token.colorPrimaryHover};
          color: ${token.colorPrimaryText};
        }
        .pwi-sin-page .sin-pill-track > button:focus-visible {
          outline: 2px solid ${token.colorPrimary};
          outline-offset: 2px;
        }
        /* StoreFilterBar sets these colors inline. Limit the overrides to this register. */
        .pwi-sin-page section[aria-label="Filters"] .ant-btn[aria-expanded],
        .pwi-sin-page section[aria-label="Filters"] .ant-tag {
          color: ${token.colorText} !important;
          background: ${token.colorBgContainer} !important;
          border-color: ${token.colorBorder} !important;
          border-radius: 999px !important;
        }
        .pwi-sin-page section[aria-label="Filters"] .ant-btn[aria-expanded]:hover {
          color: ${token.colorPrimaryText} !important;
          border-color: ${token.colorPrimaryHover} !important;
          background: ${token.colorPrimaryBg} !important;
        }
        .pwi-sin-page section[aria-label="Filters"] .ant-btn-primary {
          color: ${token.colorTextLightSolid} !important;
          background: ${token.colorPrimary} !important;
          border-color: ${token.colorPrimary} !important;
        }
        .pwi-sin-page section[aria-label="Filters"] .ant-btn-primary:hover {
          background: ${token.colorPrimaryHover} !important;
          border-color: ${token.colorPrimaryHover} !important;
        }
      `}</style>
      <PageHeader
        icon={<ExportOutlined />}
        title="Store Issue Notes (SIN)"
        subtitle="Issue spare parts, tools, and consumables to factory departments and machines"
        extra={
          <Space wrap size={8}>
            {canCreate && (
              <Button type="primary" size="middle" icon={<PlusOutlined />} onClick={handleCreate}>
                Create Store Issue Note
              </Button>
            )}
            <Button icon={<ReloadOutlined />} onClick={() => fetchData(true)} loading={loading}>
              Refresh
            </Button>
            <Dropdown
              menu={{
                items: [
                  {
                    key: 'xlsx',
                    label: 'Export Excel (.xlsx)',
                    icon: <FileExcelOutlined />,
                    onClick: () => handleExportExcel('xlsx'),
                  },
                  {
                    key: 'csv',
                    label: 'Export CSV (.csv)',
                    icon: <FileTextOutlined />,
                    onClick: () => handleExportExcel('csv'),
                  },
                ],
              }}
            >
              <Button icon={<DownloadOutlined />}>
                Export Excel
              </Button>
            </Dropdown>
            <Button icon={<PrinterOutlined />} onClick={() => outputReport(false)}>
              Print View
            </Button>
            <Button icon={<FilePdfOutlined />} onClick={() => outputReport(true)}>
              Export PDF
            </Button>
          </Space>
        }
      />

      <div style={{ padding: '0 24px 24px' }}>
        <Row gutter={[24, 24]} style={{ marginBottom: token.marginLG }}>
          {[
            {
              label: 'Total Issued Value (PKR)', icon: <ExportOutlined />, background: token.colorPrimaryBg,
              value: stats.lines && stats.lines === stats.unpriced ? 'Unavailable' : formatSin(stats.cost),
              detail: `${formatSin(stats.lines)} posted lines`,
            },
            {
              label: 'SIN Vouchers', icon: <FileTextOutlined />,
              value: `${formatSin(postedCount)} Posted`,
              detail: `${formatSin(draftCount)} Draft Pending`,
            },
            {
              label: 'Old Parts Returned', icon: <RollbackOutlined />,
              value: <>{stats.holding} <span style={{ fontSize: token.fontSize, fontWeight: 600 }}>Holding (Reusable)</span></>, detail: `Scrap: ${stats.scrap}`,
            },
            {
              label: 'Top Consuming Dept', icon: <ApartmentOutlined />,
              value: stats.top?.name || '—',
              detail: stats.top ? `PKR ${formatSin(stats.top.cost)} · ${formatSin(stats.top.lines)} posted lines` : 'No posted lines',
            },
          ].map(({ label, icon, background, value, detail }) => (
            <Col xs={24} sm={12} xl={6} key={label}>
              <article style={{
                height: '100%', boxSizing: 'border-box', padding: token.paddingLG,
                display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
                background: background ?? token.colorBgElevated, border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: token.borderRadiusLG, boxShadow: token.boxShadowTertiary,
                color: token.colorText, fontVariantNumeric: 'tabular-nums',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: token.marginXS,
                  width: '100%', color: token.colorTextSecondary,
                  fontSize: token.fontSizeSM, fontWeight: 600, letterSpacing: 0.6, textTransform: 'uppercase' }}>
                  {label}
                  <span style={{ color: token.colorPrimary, fontSize: token.fontSizeLG }}>{icon}</span>
                </div>
                <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, lineHeight: token.lineHeightHeading3,
                  color: token.colorText, marginBlock: token.marginSM, overflowWrap: 'anywhere' }}>{value}</div>
                <span style={{ marginTop: 'auto', padding: '3px 10px', borderRadius: 999,
                  fontSize: token.fontSizeSM, fontWeight: 600, background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`, color: token.colorTextSecondary }}>{detail}</span>
              </article>
            </Col>
          ))}
        </Row>
        {stats.unpriced > 0 && <Alert type="warning" showIcon style={{ marginBottom: token.marginLG }}
          message={`${stats.unpriced} posted lines have no recorded cost. PKR totals exclude those lines.`} />}
        <StoreFilterBar
          loading={loading}
          dateRange={{
            preset: datePreset,
            custom: customDateRange,
            allowAll: true,
            onChange: (preset, custom) => {
              setDatePreset(preset);
              setCustomDateRange(custom);
            },
          }}
          fields={[
            {
              key: 'divisionId',
              label: 'Division',
              icon: <ApartmentOutlined />,
              allLabel: 'All Divisions',
              options: divisionOptions,
              value: filterDivisionId,
              required: !!onlyDivision,
              disabled: !!onlyDivision,
              clears: ['destination', 'storeId'],
            },
            {
              key: 'destination',
              label: 'Department / Section',
              icon: <ApartmentOutlined />,
              allLabel: 'All Departments and Sections',
              options: d => destinations.filter(o => !d.divisionId || o.division === d.divisionId),
              value: destination,
            },
            {
              key: 'storeId',
              label: 'Source Store',
              icon: <ShopOutlined />,
              allLabel: 'All Source Stores',
              options: d => stores.filter(s => !d.divisionId || s.divisionId === d.divisionId)
                .map(s => ({ value: s.id, label: storeMap[s.id] })),
              value: filterStoreId,
            },
            ...(view === 'register' ? [{
              key: 'status',
              label: 'Status',
              icon: <CheckOutlined />,
              allLabel: 'All Statuses',
              options: [
                { value: 'DRAFT', label: 'Draft' },
                { value: 'POSTED', label: 'Posted' },
                { value: 'CANCELLED', label: 'Cancelled' },
              ],
              value: activeTab === 'ALL' ? undefined : activeTab,
            }] : []),
          ]}
          search={{
            label: 'Search',
            placeholder: 'SIN #, item code, item name, machine, operator...',
            value: searchQuery,
          }}
          onApply={(values, text) => {
            // Clearing the filter shows all divisions. Before the default has loaded there is nothing to clear.
            setDivisionChoice(values.divisionId ?? (filterDivisionId ? ALL_DIVISIONS : divisionChoice));
            setDestination(values.destination);
            setFilterStoreId(values.storeId);
            if (view === 'register') setActiveTab(values.status || 'ALL');
            setSearchQuery(text);
          }}
        />

        <Card styles={{ body: { padding: token.paddingLG } }} style={{ fontVariantNumeric: 'tabular-nums' }}>
          <div className="sin-register-toolbar">
            {view === 'register' ? (
              <SinPillGroup label="Voucher status" value={activeTab} onChange={setActiveTab} options={statusOptions} />
            ) : (
              <span style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
                Posted vouchers only · Totals cover all filtered pages
              </span>
            )}
            <div style={{ display: 'flex', alignItems: 'center', marginInlineStart: 'auto', gap: token.marginSM }}>
              <SinPillGroup label="Store issue view" value={view} onChange={setView} options={[
                { label: 'Voucher Register', key: 'register' },
                { label: 'Item & Chemical Consumption', key: 'consumption' },
              ]} />
              {view === 'register' && <TableColumnSelector {...selectorProps} />}
            </div>
          </div>
          {view === 'consumption' ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: token.marginLG, minWidth: 0, fontVariantNumeric: 'tabular-nums' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: token.marginLG }}>
                <SinPillGroup label="Consumption group" value={group} onChange={setGroup}
                  options={groupOptions} />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginXS }}>
                  {issueGroups.map(label => (
                    <span key={label} style={{ borderRadius: 999, padding: `${token.paddingXXS}px ${token.paddingSM}px`,
                      background: token.colorPrimaryBg, border: `1px solid ${token.colorPrimaryBorder}`,
                      color: token.colorPrimaryText, fontSize: token.fontSizeSM }}>
                      {label} <strong>PKR {formatSin(stats.groups[label])}</strong>
                      {label === 'PE Liner' && stats.groups[label] === 0 && linerDrafts > 0 && (
                        <span style={{ color: token.colorTextSecondary }}> · {formatSin(linerDrafts)} {linerDrafts === 1 ? 'Draft' : 'Drafts'}</span>
                      )}
                      {label === 'PE Liner' && stats.linerMeters != null && <strong> · {formatSin(displayMeters(stats.linerMeters))} M</strong>}
                    </span>
                  ))}
                </div>
              </div>
              <Table<Consumption> tableLayout="fixed" style={{ minWidth: 0 }} size="small" rowKey="key" columns={consumptionColumns} dataSource={consumption.items}
                loading={loading} scroll={{ x: 1720 }} pagination={{ pageSize: 12, showTotal: t => `${t} items` }}
                locale={{ emptyText: 'No posted items match these filters.' }}
                summary={() => (
                  <Table.Summary.Row style={{ fontWeight: 700, background: token.colorFillQuaternary }}>
                    <Table.Summary.Cell index={0} colSpan={3}>Posted totals</Table.Summary.Cell>
                    {[consumption.issued, consumption.meters == null ? '—' : formatSin(displayMeters(consumption.meters)) + ' M',
                      consumption.holding, consumption.scrap, formatSin(consumption.cost), formatSin(consumption.posted), '', ''].map((v, i) => (
                      <Table.Summary.Cell key={i} index={i + 3} align="right">{v}</Table.Summary.Cell>
                    ))}
                  </Table.Summary.Row>
                )}
              />
            </div>
          ) : (
          <Table
            className="pwi-sin-compact-table"
            tableLayout="auto"
            columns={visibleColumns}
            dataSource={filteredData}
            rowKey="id"
            loading={loading}
            pagination={{ pageSize: 12, showTotal: (t) => `Total ${t} issues` }}
            scroll={{ x: 'max-content' }}
            size="small"
          />
          )}
        </Card>
  
    </div>

      {/* Minimizing stores the note, so it survives a change of page. */}
      <EngineeringSheetModal
        title={<StoreSheetTitle form={form} field="issueNumber" name="Store Issue Note" editing={Boolean(editingIssueId)} />}
        extra={editingIssueId && !isMobile ? (
          <Tag style={badgeStyle(editingIssueStatus || 'DRAFT')}>
            {editingIssueStatus === 'POSTED' ? 'EDITING POSTED SIN' : 'EDITING DRAFT'}
          </Tag>
        ) : undefined}
        open={modalOpen && !minimized}
        onMinimize={minimize}
        onCancel={() => {
          setModalOpen(false);
          setEditingIssueId(null);
        }}
        width={1160}
        height={800}
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', textAlign: 'start' }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Issued By: <strong style={{ color: token.colorText }}>{currentUserDisplayName}</strong> · Line Items:{' '}
              <strong style={{ color: token.colorPrimaryText }}>{lineItems.length}</strong>
            </Typography.Text>
            <Space className="sin-actions" size={10} wrap>
              <Button
                icon={<WhatsAppOutlined />}
                onClick={handleShareFormWhatsApp}
                loading={Boolean(draftStore && draftCatalog?.store !== draftStore)}
                disabled={lineItems.length === 0}
                style={{ color: token.colorSuccessText, borderColor: token.colorSuccessBorder, fontWeight: 600 }}
              >
                WhatsApp
              </Button>
              <SheetCancelButton />
              <Button
                type="primary"
                loading={submitting}
                onClick={handleSave}
                icon={editingIssueId ? <EditOutlined /> : <CheckOutlined />}
                style={{
                  fontWeight: 700,
                  paddingInline: 20,
                }}
              >
                {editingIssueId
                  ? editingIssueStatus === 'POSTED'
                    ? 'Save & Reconcile Stock'
                    : 'Save Draft Changes'
                  : 'Create Store Issue Note'}
              </Button>
            </Space>
          </div>
        }
      >
              <Form form={form} layout="vertical" className="engineering-sheet" style={{
                '--sheet-muted': token.colorTextSecondary,
                '--sheet-text': token.colorText,
                '--sheet-border': token.colorBorderSecondary,
                '--sheet-focus': token.colorWarning,
                '--sheet-warm': token.colorWarningBg,
              } as React.CSSProperties}><SheetGuide className="sin-sheet">
                <style>{`
                  @container (max-width: 895px) {
                    .sin-columns > .ant-col { flex: 0 0 100%; max-width: 100%; }
                  }
                  @media (max-width: 767px) {
                    .sin-sheet .sin-header-fields > .ant-form-item { grid-column: 1 / -1; }
                    .sin-sheet .ant-btn,
                    .sin-sheet .ant-picker,
                    .sin-sheet .ant-input-affix-wrapper,
                    .sin-sheet .ant-input:not(.ant-input-affix-wrapper > .ant-input),
                    .sin-sheet .ant-select,
                    .sin-sheet .ant-select .ant-select-selector,
                    .sin-sheet .ant-input-number,
                    .sin-sheet .ant-input-number-input { min-height: 40px; }
                    .sin-sheet .ant-btn { min-width: 40px; }
                    .sin-actions {
                      display: grid;
                      grid-template-columns: repeat(2, minmax(0, 1fr));
                      width: 100%;
                    }
                    .sin-actions .ant-space-item:last-child { grid-column: 1 / -1; }
                    .sin-actions .ant-btn {
                      width: 100%;
                      padding-inline: ${token.paddingXS}px;
                      height: auto;
                      white-space: normal;
                    }
                  }
                  .sin-header-card {
                    container-type: inline-size;
                    height: 100%;
                    padding: ${token.paddingSM}px;
                    background: ${token.colorFillAlter};
                    border: 1px solid ${token.colorBorderSecondary};
                    border-radius: ${token.borderRadiusLG}px;
                  }
                  .sin-header-card h3 {
                    margin: 0 0 ${token.marginXS}px;
                    color: ${token.colorTextSecondary};
                    font-size: ${token.fontSizeSM}px;
                    font-weight: 600;
                    letter-spacing: 0.05em;
                    text-transform: uppercase;
                  }
                  .sin-header-card h3 .anticon {
                    margin-inline-end: ${token.marginXS}px;
                    color: ${token.colorPrimary};
                  }
                  .sin-sheet .sin-header-fields {
                    margin-bottom: 0;
                    grid-template-columns: repeat(6, minmax(0, 1fr));
                    gap: 20px;
                  }
                  .sin-header-fields > .ant-form-item {
                    grid-column: span 3;
                    min-width: 0;
                    margin: 0;
                  }
                  .sin-header-fields > .sin-wide { grid-column: 1 / -1; }
                  .sin-header-fields > .sin-person { grid-column: span 2; }
                  @container (max-width: 399px) {
                    .sin-header-fields > .ant-form-item { grid-column: 1 / -1; }
                  }
                  .sin-header-fields .ant-form-item-label > label {
                    height: auto;
                    white-space: normal;
                    text-align: start;
                  }
                  .sin-header-fields :is(input, textarea, .ant-select-selection-item) {
                    font-variant-numeric: tabular-nums;
                  }
                  .sin-sheet .sin-header-fields .ant-form-item .ant-input-affix-wrapper > input.ant-input {
                    min-height: 0;
                    border-radius: 0;
                    box-shadow: none !important;
                  }
                  .sin-header-fields textarea.ant-input { min-height: 42px !important; }
                  .sin-header-fields .ant-form-item:focus-within :is(.ant-input-affix-wrapper, textarea.ant-input) {
                    border-color: var(--sheet-focus) !important;
                    box-shadow: 0 0 0 3px var(--sheet-warm) !important;
                  }
                `}</style>
                <ConfigProvider theme={{ token: { controlHeight: 42, borderRadius: 8 } }}>
                <Row className="sin-columns" gutter={[token.marginLG, token.marginLG]} style={{ marginBottom: token.marginLG }}>
                  <Col xs={24} lg={12}>
                    <section className="sin-header-card">
                      <h3><ShopOutlined />Voucher &amp; Store</h3>
                      <div className="sheet-fields sin-header-fields">
                        <Form.Item
                          name="divisionId"
                          className="sin-wide sheet-required"
                          label="Division"
                          rules={[{ required: true, message: 'Please select division' }]}
                        >
                          <Select
                            showSearch
                            allowClear
                            optionFilterProp="label"
                            placeholder="Select a division"
                            popupMatchSelectWidth={false}
                            disabled={!!onlyDivision && activeDivisionId === onlyDivision}
                            onChange={handleDivisionChange}
                            options={divisionOptions}
                            labelRender={({ label, value }) => label ?? divisionMap[String(value)] ?? 'Saved division'}
                          />
                        </Form.Item>

                        <Form.Item
                          name="storeId"
                          className="sin-wide sheet-required"
                          label="Source Store"
                          rules={[{ required: true, message: 'Select source store' }]}
                        >
                          <Select
                            showSearch
                            optionFilterProp="label"
                            popupMatchSelectWidth={false}
                            placeholder={activeDivisionId ? 'Select a store' : 'Select a division first'}
                            onChange={handleSourceStoreChange}
                            disabled={!activeDivisionId && stores.length > 0}
                            options={filteredStores.map((s) => ({
                              value: s.id,
                              label: nameCode(s.storeName, s.storeCode),
                            }))}
                          />
                        </Form.Item>

                        <Form.Item
                          name="issueDate"
                          className="sheet-required"
                          label="SIN Date"
                          rules={[{ required: true, message: 'Date is required' }]}
                        >
                          <DatePicker
                            prefix={<CalendarOutlined style={{ color: token.colorTextTertiary }} />}
                            style={{ width: '100%' }}
                            format="DD/MM/YYYY"
                            placeholder="DD/MM/YYYY"
                            allowClear={false}
                          />
                        </Form.Item>

                        <Form.Item
                          name="bookNo"
                          className={sinNumberSynced ? 'sheet-required' : undefined}
                          label="Book / Slip No."
                          tooltip={
                            sinNumberSynced
                              ? 'Enter the number from the physical book or slip.'
                              : 'This SIN uses a legacy number format, so its number is kept as is.'
                          }
                          normalize={(v) => sanitizeSinBookNo(v)}
                          rules={sinNumberSynced ? [{ required: true, message: 'Book / Slip No. is required' }] : []}
                        >
                          <Input
                            prefix={<NumberOutlined style={{ color: token.colorTextTertiary }} />}
                            placeholder="Enter book / slip no."
                            maxLength={20}
                            disabled={!sinNumberSynced}
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                          />
                        </Form.Item>

                        <Form.Item
                          name="issueNumber"
                          className="sin-wide"
                          label={
                            <Space size={8}>
                              <span>SIN Number</span>
                              <Tooltip title="Locked. Generated as SIN-YYYYMMDD-<Book No.> from SIN Date and Book / Slip No.">
                                <Tag
                                  bordered={false}
                                  icon={<LockOutlined />}
                                  style={{
                                    marginInlineEnd: 0,
                                    fontSize: token.fontSizeSM,
                                    color: token.colorTextSecondary,
                                    background: token.colorFillSecondary,
                                  }}
                                >
                                  Read-only
                                </Tag>
                              </Tooltip>
                            </Space>
                          }
                          rules={[{ required: true, message: 'SIN Number is generated from SIN Date and Book / Slip No.' }]}
                        >
                          <Input
                            readOnly
                            tabIndex={-1}
                            prefix={<FileTextOutlined style={{ color: token.colorTextTertiary }} />}
                            suffix={<LockOutlined style={{ color: token.colorTextQuaternary }} />}
                            placeholder="SIN-YYYYMMDD-0000"
                            style={{
                              background: token.colorBgContainerDisabled,
                              color: token.colorText,
                              fontWeight: 700,
                              fontVariantNumeric: 'tabular-nums',
                              cursor: 'default',
                            }}
                          />
                        </Form.Item>
                      </div>
                    </section>
                  </Col>
                  <Col xs={24} lg={12}>
                    <section className="sin-header-card">
                      <h3><ApartmentOutlined />Destination &amp; Personnel</h3>
                      <div className="sheet-fields sin-header-fields">
                        <Form.Item
                          name="issuedThrough"
                          className="sin-wide"
                          label={<strong>Issued Through (Who Drew From Store)</strong>}
                          rules={[{ required: !editingIssueId, message: "Select who drew the items from the store" }]}
                        >
                          <Radio.Group optionType="button" buttonStyle="solid"
                            style={{ display: 'flex', flexWrap: 'wrap' }}
                            options={Object.entries(issueRoutes).map(([value, label]) => ({ value, label }))}
                            onChange={event => {
                              if (event.target.value !== 'MAINTENANCE_TEAM') unlinkJob();
                              else if (workshop && destSectionId === workshop.id) handleSectionChange();
                            }}
                          />
                        </Form.Item>

                        {maintenance && (
                          <Form.Item name="linkedJob" className="sin-wide" label="Linked Job Card (Optional)"
                            extra={jobState === 'unavailable' ? 'Job cards are unavailable. Select the installation location manually.'
                              : linkedJob ? 'The job card number will be saved in Remarks. Changing the location removes the link.'
                              : 'Select a job card to fill in the installation location and purpose.'}>
                            <Select showSearch allowClear optionFilterProp="label"
                              loading={jobState === 'loading'} disabled={!destDivisionId || !companyId}
                              placeholder="Search open or in-progress job cards"
                              notFoundContent="No matching job cards for this division"
                              onChange={selectJob}
                              options={jobTargets.map(({ job, machine, department }) => ({
                                value: job.jobCardNo,
                                label: [job.jobCardNo, machine.machineCode, deptMap[department.id], job.complaint].filter(Boolean).join(' · '),
                              }))} />
                          </Form.Item>
                        )}

                        {maintenance && (
                          <Alert showIcon type="info" style={{ gridColumn: '1 / -1' }}
                            message={workshop && destSectionId === workshop.id
                              ? 'For workshop tools, choose Facility Maintenance and General / Plant Allocation.'
                              : 'Choose the production department and machine where the part will be installed. Use Maintenance only for workshop tools.'} />
                        )}

                        <Form.Item
                          name="sectionId"
                          label="Destination Section"
                        >
                          <Select
                            showSearch
                            allowClear
                            optionFilterProp="label"
                            popupMatchSelectWidth={false}
                            placeholder="Select a section"
                            onChange={handleSectionChange}
                            disabled={!activeDivisionId && filteredSections.length === 0}
                            options={filteredSections.map((s) => ({
                              value: s.id,
                              label: nameCode(s.name || s.sectionName, s.code || s.sectionCode),
                            }))}
                          />
                        </Form.Item>

                        <Form.Item
                          name="departmentId"
                          className="sheet-required"
                          label={maintenance ? <strong style={{ color: token.colorPrimaryText }}>Target Department (Where Part Will Be Installed)</strong> : 'Target Department'}
                          tooltip="Where the part is installed or consumed"
                          rules={[{ required: true, message: 'Please select the target department' }]}
                        >
                          <Select
                            showSearch
                            optionFilterProp="label"
                            popupMatchSelectWidth={false}
                            placeholder="Select a department"
                            onChange={handleDepartmentChange}
                            disabled={!activeDivisionId && filteredDepartments.length === 0}
                            options={filteredDepartments.map((d) => ({
                              value: d.id,
                              label: nameCode(d.name || d.departmentName, d.code || d.departmentCode),
                            }))}
                          />
                        </Form.Item>

                        <Form.Item
                          name="machineSelection"
                          className="sin-wide sheet-required"
                          label={
                            <Space size={6}>
                              <SettingOutlined style={{ color: token.colorPrimary }} />
                              {maintenance ? <strong style={{ color: token.colorPrimaryText }}>Target Machine</strong> : <span>Machine / Equipment Selection</span>}
                            </Space>
                          }
                          tooltip="Pick the factory machine receiving the items, or General / Plant Allocation for non-machine issues."
                          rules={[{ required: true, message: 'Please select a machine or General' }]}
                        >
                          <Select
                            showSearch
                            loading={loadingMachines}
                            popupMatchSelectWidth={false}
                            placeholder={maintenance ? 'Select a target machine, e.g. SPK-05' : 'Select a machine or general allocation'}
                            onChange={unlinkJob}
                            optionFilterProp="label"
                            options={[
                              {
                                value: 'OTHER_GENERAL',
                                label: 'General / Plant Allocation (No Specific Machine)',
                              },
                              ...machines.map((m) => {
                                const mName = (m as any).machineName || (m as any).name || '';
                                return {
                                  value: m.id,
                                  label: `${nameCode(mName, m.machineCode)} · ${m.machineType || 'Machine'}`,
                                };
                              }),
                            ]}
                          />
                        </Form.Item>

                        <Form.Item
                          name="operatorName"
                          className="sin-person"
                          label="Operator Name"
                        >
                          <AutoComplete
                            allowClear
                            placeholder="Enter name"
                            options={operatorSuggestions.map((name) => ({ value: name, label: name }))}
                            filterOption={(inputValue, option) =>
                              String(option?.value || '')
                                .toLowerCase()
                                .includes(inputValue.toLowerCase())
                            }
                          />
                        </Form.Item>

                        <Form.Item
                          name="shiftInchargeName"
                          className="sin-person"
                          label="Shift Incharge"
                        >
                          <AutoComplete
                            allowClear
                            placeholder="Enter name"
                            options={shiftInchargeSuggestions.map((name) => ({ value: name, label: name }))}
                            filterOption={(inputValue, option) =>
                              String(option?.value || '')
                                .toLowerCase()
                                .includes(inputValue.toLowerCase())
                            }
                          />
                        </Form.Item>

                        <Form.Item
                          name="issuedByName"
                          className="sin-person"
                          label="Issued By"
                        >
                          <Input
                            prefix={<UserOutlined style={{ color: token.colorTextTertiary }} />}
                            placeholder="Enter name"
                          />
                        </Form.Item>

                        <Form.Item
                          name="purpose"
                          label="Purpose"
                        >
                          <Input placeholder="Reason for issue" />
                        </Form.Item>

                        <Form.Item name="remarks" label="Remarks">
                          <Input.TextArea placeholder="Optional" autoSize={{ minRows: 1, maxRows: 4 }} />
                        </Form.Item>
                      </div>
                    </section>
                  </Col>
                </Row>

                {/* SECTION 4: ISSUED ITEMS STRICTLY FILTERED BY DIVISION */}
                <StoreLineItemsEditor
                  mode="issue"
                  value={lineItems}
                  onChange={setLineItems}
                  storeId={selectedSourceStoreId}
                  divisionId={activeDivisionId}
                  divisionName={activeDivisionName}
                  excludeFinishedGoods={true}
                  label="Issued Store Items"
                  machineId={watchedMachineSelection}
                  issueDate={watchedIssueDate ? watchedIssueDate.format('YYYY-MM-DD') : undefined}
                  excludeIssueId={editingIssueId || undefined}
                  onInspectLifecycle={setLifecycleModalItem}
                  quickEntry
                  priorIssuedQtyByItem={priorIssued.byItem}
                />
                </ConfigProvider>
              </SheetGuide></Form>
      </EngineeringSheetModal>


      <StoreMaterialLifecycleModal
        open={Boolean(lifecycleModalItem)}
        itemId={lifecycleModalItem?.itemId}
        initialItemCode={lifecycleModalItem?.itemCode}
        initialItemName={lifecycleModalItem?.itemName}
        initialStoreId={selectedSourceStoreId}
        initialTab="Issues"
        onClose={() => setLifecycleModalItem(null)}
      />

      <StoreVoucherPrintModal
        open={!!printVoucher}
        onClose={() => setPrintVoucher(null)}
        voucher={printVoucher}
      />

      {/* View Store Issue Note */}
      <Modal
        open={!!viewRecord}
        onCancel={() => setViewRecord(null)}
        wrapClassName="erp-draggable-modal-wrap"
        closable={false}
        footer={null}
        centered
        width={1060}
        style={{ maxWidth: '96vw' }}
        styles={{
          content: { padding: 0, overflow: 'hidden', borderRadius: token.borderRadiusLG, background: token.colorBgContainer },
          body: { padding: 0, maxHeight: '90dvh', display: 'flex', flexDirection: 'column', fontVariantNumeric: 'tabular-nums' },
        }}
      >
        {viewRecord && <>
          <header style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
            gap: token.marginMD, padding: `${token.paddingMD}px ${token.paddingLG}px`,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}>
            <Space wrap size={token.marginSM}>
              <strong style={{ fontSize: token.fontSizeLG }}>Store Issue Note</strong>
              <Tag style={badgeStyle(viewRecord.status)}>{viewRecord.status}</Tag>
            </Space>
            <Space wrap size={token.marginXS}>
              <Button loading={loading} icon={<WhatsAppOutlined />} onClick={() => handleShareRowWhatsApp(viewRecord)}>WhatsApp</Button>
              <Button icon={<FilePdfOutlined />} onClick={() => handleDirectDownloadPdf(viewRecord)}>PDF</Button>
              <Button type="primary" icon={<PrinterOutlined />} onClick={() => handleDirectPrint(viewRecord)}>Print</Button>
              {canUpdate && viewRecord.status !== 'CANCELLED' && (
                <Button icon={<EditOutlined />} onClick={() => {
                  setViewRecord(null);
                  handleEditDraft(viewRecord);
                }}>Edit</Button>
              )}
              <Button type="text" icon={<CloseOutlined />} onClick={() => setViewRecord(null)}>Close</Button>
            </Space>
          </header>
          {renderVoucherDetails(viewRecord)}
        </>}
      </Modal>

      <ConfirmAndSuccessModal
        open={issueConfirmPhase !== 'idle'}
        phase={issueConfirmPhase}
        confirmTitle={
          editingIssueId
            ? editingIssueStatus === 'POSTED'
              ? 'Confirm Posted SIN Update'
              : 'Confirm Draft Update'
            : 'Confirm Store Issue Note (SIN)'
        }
        confirmDescription={
          editingIssueId
            ? editingIssueStatus === 'POSTED'
              ? 'Saving changes to a Posted Store Issue Note will atomically reverse previous stock deductions and GL journal, then re-post the updated quantities.'
              : 'Please verify the updated header details and line items before saving draft changes.'
            : 'Please verify the store, personnel, and line items before creating this Store Issue Note.'
        }
        confirmText={
          editingIssueId
            ? editingIssueStatus === 'POSTED'
              ? 'Confirm & Reconcile SIN'
              : 'Confirm & Update Draft'
            : 'Confirm & Create SIN'
        }
        savingText="Saving..."
        savingSubtext={editingIssueId ? 'Updating draft Store Issue Note' : 'Creating Store Issue Note (SIN)'}
        referenceNumber={issueFeedbackMeta.refNum}
        successMessage={`Store Issue Note saved (${issueFeedbackMeta.lineCount} ${issueFeedbackMeta.lineCount === 1 ? 'item' : 'items'}).`}
        errorMessage={issueFeedbackMeta.errorMessage}
        confirmAlert={
          editingIssueId && editingIssueStatus === 'POSTED' ? (
            <div>
              <Typography.Text strong>Reason for editing a posted note (required)</Typography.Text>
              <Input.TextArea
                rows={3}
                maxLength={500}
                style={{ marginTop: 4 }}
                value={postedEditReason}
                placeholder={`Enter at least ${MIN_AR_REASON_LENGTH} characters. The reason is recorded in the audit trail.`}
                onChange={(e) => setPostedEditReason(e.target.value)}
              />
            </div>
          ) : undefined
        }
        summaryRows={[
          { label: 'SIN #', value: issueFeedbackMeta.refNum || 'Auto' },
          { label: 'Source Store', value: issueFeedbackMeta.storeName },
          { label: 'Line Items', value: issueFeedbackMeta.lineCount, highlight: true },
        ]}
        extraSuccessAction={
          issueFeedbackMeta.savedRecord
            ? {
                label: 'Print / View SIN',
                onClick: () => {
                  const rec = issueFeedbackMeta.savedRecord!;
                  setIssueConfirmPhase('idle');
                  openPrintModal(rec);
                },
              }
            : undefined
        }
        onConfirm={executeIssueSave}
        onCancel={() => setIssueConfirmPhase('idle')}
        onOk={() => setIssueConfirmPhase('idle')}
      />
      <ConfirmAndSuccessModal
        open={rowActionState.phase !== 'idle'}
        phase={rowActionState.phase}
        confirmTitle={
          rowActionState.action === 'post'
            ? 'Confirm Post Store Issue Note'
            : rowActionState.action === 'cancel'
            ? 'Confirm Cancel Store Issue Note'
            : 'Confirm Delete Store Issue Note'
        }
        confirmDescription={
          rowActionState.action === 'post'
            ? 'Posting will finalize this Store Issue Note and deduct inventory stock immediately.'
            : rowActionState.action === 'cancel'
            ? 'Are you sure you want to cancel this draft Store Issue Note?'
            : 'This will permanently delete the selected Store Issue Note record.'
        }
        confirmText={
          rowActionState.action === 'post'
            ? 'Confirm & Post'
            : rowActionState.action === 'cancel'
            ? 'Confirm Cancel'
            : 'Confirm Delete'
        }
        savingText={rowActionState.action === 'post' ? 'Posting...' : 'Processing...'}
        savingSubtext={rowActionState.action === 'post' ? 'Deducting store stock & recording ledger' : 'Updating Store Issue Note'}
        referenceNumber={rowActionState.record?.issueNumber}
        successMessage={
          rowActionState.action === 'post'
            ? 'Store Issue Note posted and stock deducted successfully.'
            : rowActionState.action === 'cancel'
            ? 'Store Issue Note cancelled successfully.'
            : 'Store Issue Note deleted successfully.'
        }
        errorMessage={rowActionState.errorMessage}
        summaryRows={
          rowActionState.record
            ? [
                { label: 'SIN #', value: rowActionState.record.issueNumber },
                { label: 'Store', value: rowActionState.record.storeName || storeMap[rowActionState.record.storeId] || '—' },
                { label: 'Status', value: rowActionState.record.status, highlight: true },
              ]
            : []
        }
        onConfirm={executeRowAction}
        onCancel={() => setRowActionState((prev) => ({ ...prev, phase: 'idle' }))}
        onOk={() => setRowActionState((prev) => ({ ...prev, phase: 'idle' }))}
      />
    </div>
  );
};

export default StoreIssues;
