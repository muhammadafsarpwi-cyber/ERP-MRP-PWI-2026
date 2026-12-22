import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as AntApp,
  Button,
  Col,
  DatePicker,
  Descriptions,
  Empty,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Segmented,
  Select,
  Space,
  Spin,
  Steps,
  Table,
  Tabs,
  Tag,
  Timeline,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import { LoadingState } from '../../components/shared/LoadingState';
import {
  AuditOutlined,
  BuildOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  CopyOutlined,
  DeleteOutlined,
  UndoOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FileTextOutlined,
  FilterOutlined,
  HistoryOutlined,
  LockOutlined,
  MinusOutlined,
  PaperClipOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  RollbackOutlined,
  StopOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UserOutlined,
  WarningOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import apiService from '../../services/api';
import { StatusBadge } from '../../components/shared';
import { buildJobCardWhatsAppMessage, openWhatsAppShare, JobCardShareData } from '../../utils/jobCardShare';
import {
  JOB_CARD_BASE,
  NEXT_ACTION_LABEL,
  STATUS_DESCRIPTION,
  JobCard,
  OrgOption,
  JobCardPartRequest,
  JobCardCompletePayload,
  errorText,
  label,
  rowsOf,
} from './jobCards.types';
import './maintTheme.css';
import { maintenanceCache } from './maintenanceCache';
import { usePermission } from '../../hooks/usePermission';
import { askReason } from '../../utils/askReason';
import { formatHoursMinutes, ShiftPlanHint } from './machineShiftPlan';
import { useModalDock } from '../../components/shared/GlobalModalWindows';
import { confirmJobCardCost } from './jobCardCost';
import { isMaintenanceMaterialItem } from '../../utils/storeItemScope';
import './jobCardCreate.css';
import {
  ACTION_TIME_FUTURE_TOLERANCE_MINUTES,
  JOB_CARD_DATE_TIME_FORMAT,
  JobCardTimeReference,
  completionClass,
  MAXIMIZED_SHEET_HEIGHT,
  SheetFieldLabel,
  filledClass,
  MaximizeGlyph,
  cleanTechnicianName,
  fieldText,
  partUnitText,
  unitText,
  isExternalTechnicianRow,
  jobCardTechnicianName,
  splitTechnicianSelection,
  useCloseFormGuard,
  useJobCardFrameVars,
} from './jobCardFrame';
import {
  STOCK_STATUS_OPTIONS,
  itemLabel,
  loadAllPartItems,
  scopeItems,
  scopeStores,
  sinLineLabel,
  storeLabel,
  toStoreStock,
  widePopup,
  type StoreStock,
} from './jobCardPartSources';

const formatDuration = (minutes: number): string => (minutes < 1 ? '< 1m' : formatHoursMinutes(minutes));
const uName = (u: any) => (u && (u.displayName || u.fullName || u.firstName || u.email || u.userName)) || '—';
const companyName = (c: any) => (c && (c.legalName || c.tradeName || c.companyCode || c.name)) || 'Company unavailable';
const techLabel = (r: any) => jobCardTechnicianName(r);
const fmtDt = (iso?: string) => (iso ? dayjs(iso).format('DD/MM/YYYY, hh:mm a') : '—');

export type WorkflowModalMode = 'start' | 'close' | 'parts' | 'review' | 'rework' | 'view';


interface JobCardWorkflowModalProps {
  open: boolean;
  mode: WorkflowModalMode;
  card: JobCard | null;
  technicians?: any[];
  rootCategories?: OrgOption[];
  failureCategories?: OrgOption[];
  allOpenCards?: JobCard[];
  onClose: () => void;
  onSuccess: (action: string, cardId: string) => void;
}

// Quick shop-floor presets for Start remarks
const START_QUICK_CHIPS = [
  '⚡ Power isolated & Lockout-Tagout done',
  '🔍 Initial visual fault diagnosis started',
  '🔧 Mechanical dismantle in progress',
  '🧰 Tools & safety PPE verified ready',
  '⚠️ Awaiting machine cool-down before work',
];

// Quick shop-floor presets for Close diagnosis
const CLOSE_DIAGNOSIS_CHIPS = [
  '💥 Burned contactor/relay replaced',
  '⚙️ Bearing seized - new bearing fitted & greased',
  '📏 Drive belt aligned & tension calibrated',
  '💧 Hydraulic seal replaced & oil refilled',
  '🔌 Wiring short-circuit traced & insulated',
  '🔄 Proximity switch realigned & tested',
];

// Quick shop-floor presets for Close corrective actions
const CLOSE_CORRECTIVE_CHIPS = [
  'Replaced damaged component with new OEM spare from store.',
  'Dismantled, cleaned carbon residue, reassembled and calibrated.',
  'Lubricated bearings, adjusted chain tension, and test ran under load.',
  'Tightened loose electrical terminals and verified phase voltages.',
];

// Quick shop-floor presets for Waiting for Parts reasons
const PARTS_REASON_CHIPS = [
  '📦 Out of stock in main maintenance store',
  '🚚 Purchase order placed - awaiting supplier shipment',
  '🛠️ Non-standard size - custom lathe fabrication required',
  '🚨 Critical OEM electronic module ordered on emergency basis',
];

export const JobCardWorkflowModal: React.FC<JobCardWorkflowModalProps> = ({
  open,
  mode,
  card: propCard,
  technicians = [],
  rootCategories = [],
  failureCategories = [],
  allOpenCards = [],
  onClose,
  onSuccess,
}) => {
  const { message } = AntApp.useApp();
  const { token } = theme.useToken();

  // Active mode state (can switch dynamically between view and action)
  const [currentMode, setCurrentMode] = useState<WorkflowModalMode>(mode);
  const [viewLayout, _setViewLayout] = useState<'detail' | 'split'>('detail');
  const frameVars = useJobCardFrameVars();
  // Action forms ask before closing; the read-only view closes at once.
  const { requestClose, guard: closeFormGuard } = useCloseFormGuard(open, onClose, currentMode !== 'view');

  // Active card state (can be switched if mode === 'start' and card wasn't locked)
  const [selectedCardId, setSelectedCardId] = useState<string>(propCard?.id || '');
  const [activeCard, setActiveCard] = useState<JobCard | null>(propCard || null);
  const [loadingCardDetails, setLoadingCardDetails] = useState(false);

  // Machine stats / history / related details state
  const [machineStats, setMachineStats] = useState<any | null>(null);
  const [cardParts, setCardParts] = useState<JobCardPartRequest[]>([]);
  const [cardHistory, setCardHistory] = useState<any[]>([]);
  const [cardTechnicians, setCardTechnicians] = useState<any[]>([]);
  const [cardLogs, setCardLogs] = useState<any[]>([]);
  const [cardAttachments, setCardAttachments] = useState<any[]>([]);

  // Active machine & specs derived from activeCard
  const machine = activeCard?.machine || {};
  const machineName = machine.name || machine.machineName || 'Target Asset';
  const machineCode = machine.machineCode || machine.machineNumber || machine.code || '—';
  const divisionName = activeCard?.division?.name || machine.division?.name || '—';
  const sectionName = activeCard?.section?.name || machine.section?.name || '—';
  const departmentName = activeCard?.assignedDepartment?.name || machine.department?.name || '—';
  const jobCardNo = activeCard?.jobCardNo || activeCard?.id?.substring(0, 8) || 'DRAFT';
  const currentStatus = activeCard?.currentStatus || 'OPEN';
  const { isAdmin, can } = usePermission();
  // CLOSED / CANCELLED (and legacy APPROVED) job cards are locked; only an Administrator may change them.
  const cardLocked = ['CLOSED', 'CANCELLED', 'APPROVED'].includes(String(currentStatus).toUpperCase());
  // Open job cards may have a part removed and its issued stock reversed; locked cards need an Administrator override.
  const partsOpen = ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS'].includes(String(currentStatus).toUpperCase());
  const canReverseParts = (can('maintenance.job_card.update') || can('maintenance.job_card.delete')) && (partsOpen || (cardLocked && isAdmin));
  const priority = (activeCard?.priority || 'MEDIUM').toUpperCase();
  const maintenanceType = activeCard?.maintenanceType || 'BREAKDOWN';
  const complaint = activeCard?.complaint || activeCard?.description || 'No complaint details recorded.';

  // Sync currentMode when mode prop or open changes
  useEffect(() => {
    setCurrentMode(mode);
    if (open) {
      setMobileTab('form');
    }
  }, [mode, open]);

  // Window Controls State
  const [isMaximized, setIsMaximized] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [showPreviewPane, setShowPreviewPane] = useState(true);
  const [mobileTab, setMobileTab] = useState<'form' | 'preview'>('form');
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth <= 768);

  useEffect(() => {
    const handleWindowResize = () => {
      setIsMobile(typeof window !== 'undefined' && window.innerWidth <= 768);
    };
    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, []);

  const [modalPos, setModalPos] = useState({ x: 0, y: 0 });
  const [customSize, setCustomSize] = useState<{ width: number; height: number } | null>(null);
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, initialX: 0, initialY: 0 });
  const isResizingRef = useRef(false);
  const resizeStartRef = useRef({ x: 0, y: 0, startW: 0, startH: 0 });
  const modalContainerRef = useRef<HTMLDivElement | null>(null);

  // Live ticker updating every 5 seconds for real-time live elapsed metrics
  const [nowTick, setNowTick] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);


  // Submitting state
  const [submitting, setSubmitting] = useState(false);

  // ── Mode-Specific Form Fields ──────────────────────────────────────────
  // START MODE:
  const [selectedTechIds, setSelectedTechIds] = useState<string[]>([]);
  const [customTechDraft, setCustomTechDraft] = useState('');
  // Technicians already on the card stay registered even when they are no longer in the active list.
  const [cardMasterTechs, setCardMasterTechs] = useState<{ id: string; technicianName: string }[]>([]);
  const knownTechnicians = useMemo(() => {
    const ids = new Set(technicians.map((t: any) => String(t.id)));
    return [...technicians, ...cardMasterTechs.filter((t) => !ids.has(t.id))];
  }, [technicians, cardMasterTechs]);
  const technicianIdSet = useMemo(() => new Set(knownTechnicians.map((t: any) => String(t.id))), [knownTechnicians]);
  const technicianOptions = useMemo(
    () =>
      technicians.map((t: any) => {
        const empCode = t.employeeId ? ` (${t.employeeId})` : '';
        const skill = t.skill ? ` — ${t.skill}` : '';
        const dept = t.department ? ` [${t.department}]` : '';
        return { value: String(t.id), label: `${t.technicianName || t.name}${empCode}${skill}${dept}` };
      }),
    [technicians],
  );
  const technicianShortName = useCallback(
    (id: string) => {
      const t = knownTechnicians.find((x: any) => String(x.id) === id);
      return t?.technicianName || t?.name || id;
    },
    [knownTechnicians],
  );
  /** Keeps registered IDs and cleaned, de-duplicated typed names; a typed registered name selects that technician. */
  const setTechnicianSelection = useCallback(
    (vals: string[]) => {
      const { technicianIds, customTechnicianNames } = splitTechnicianSelection(vals, knownTechnicians);
      setSelectedTechIds([...technicianIds, ...customTechnicianNames]);
    },
    [knownTechnicians],
  );
  const addCustomTechnician = () => {
    const name = cleanTechnicianName(customTechDraft);
    if (!name) return;
    setTechnicianSelection([...selectedTechIds, name]);
    setCustomTechDraft('');
  };
  const [startingNotes, setStartingNotes] = useState('');

  // CLOSE MODE:
  const [closeDiagnosis, setCloseDiagnosis] = useState('');
  const [closeCorrectiveAction, setCloseCorrectiveAction] = useState('');
  const [closePreventiveAction, setClosePreventiveAction] = useState('');
  const [closeRootCauseId, setCloseRootCauseId] = useState('');
  const [closeFailureId, setCloseFailureId] = useState('');
  const [closeRemarks, setCloseRemarks] = useState('');

  // PARTS MODE:
  const [partName, setPartName] = useState('');
  const [partCode, setPartCode] = useState('');
  const [partQty, setPartQty] = useState<number>(1);
  const [partUom, setPartUom] = useState('Pcs');
  const [partsReason, setPartsReason] = useState('');

  // REVIEW MODE:
  const [reviewAction, setReviewAction] = useState<'verify' | 'reject'>('verify');
  const [reviewRemarks, setReviewRemarks] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');

  // Editable lifecycle Action Date & Time (defaults to current dayjs(), supports back-dating)
  const [actionDateTime, setActionDateTime] = useState<Dayjs | null>(() => dayjs());
  const actionTimeEditedRef = useRef(false);
  useEffect(() => {
    actionTimeEditedRef.current = false;
  }, [open, currentMode, selectedCardId]);

  const minAllowedDateInfo = useMemo(() => {
    if (!activeCard) return null;
    if (currentMode === 'start') {
      const raw = activeCard.requestedAt || activeCard.createdAt;
      if (!raw) return null;
      const d = dayjs(raw);
      return d.isValid() ? { date: d, label: 'Reported Date & Time' } : null;
    }
    if (currentMode === 'close' || currentMode === 'rework' || currentMode === 'review') {
      const raw = activeCard.startedAt || activeCard.requestedAt || activeCard.createdAt;
      if (!raw) return null;
      const d = dayjs(raw);
      return d.isValid()
        ? { date: d, label: activeCard.startedAt ? 'Work Started Date & Time' : 'Reported Date & Time' }
        : null;
    }
    return null;
  }, [activeCard, currentMode]);

  // Default to now, or to the previous step when that was logged slightly ahead of the clock.
  const minAllowedMs = minAllowedDateInfo?.date.valueOf();
  useEffect(() => {
    if (!open || actionTimeEditedRef.current) return;
    const now = dayjs();
    setActionDateTime(minAllowedMs !== undefined && minAllowedMs > now.valueOf() ? dayjs(minAllowedMs) : now);
  }, [open, currentMode, selectedCardId, minAllowedMs]);

  const actionDateTimeError = useMemo(() => {
    if (!['start', 'close', 'rework', 'review'].includes(currentMode)) return '';
    if (!actionDateTime || !actionDateTime.isValid()) return 'Date & Time is required.';
    if (actionDateTime.isAfter(dayjs().add(ACTION_TIME_FUTURE_TOLERANCE_MINUTES, 'minute'), 'minute')) {
      return `Date & Time cannot be more than ${ACTION_TIME_FUTURE_TOLERANCE_MINUTES} minutes ahead of the current time.`;
    }
    if (minAllowedDateInfo && actionDateTime.isBefore(minAllowedDateInfo.date, 'minute')) {
      const fieldLabel =
        currentMode === 'start'
          ? 'Work Started Date & Time'
          : currentMode === 'review'
          ? reviewAction === 'reject'
            ? 'Return Date & Time'
            : 'Approval / Closure Date & Time'
          : 'Completion Date & Time';
      return `${fieldLabel} cannot be earlier than ${minAllowedDateInfo.label} (${minAllowedDateInfo.date.format(JOB_CARD_DATE_TIME_FORMAT)}).`;
    }
    return '';
  }, [actionDateTime, currentMode, minAllowedDateInfo, reviewAction]);

  const renderActionDateTimeField = (fieldLabel: string) => (
    <div style={{ marginBottom: 14 }}>
      <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6, color: token.colorText }}>
        <ClockCircleOutlined style={{ marginRight: 6, color: token.colorPrimary }} />
        {fieldLabel} <span style={{ color: token.colorError }}>*</span>
      </label>
      <DatePicker
        className={completionClass(!actionDateTimeError)}
        showTime={{ format: 'HH:mm' }}
        format={JOB_CARD_DATE_TIME_FORMAT}
        allowClear={false}
        needConfirm={false}
        style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
        value={actionDateTime}
        onChange={(val) => {
          actionTimeEditedRef.current = true;
          setActionDateTime(val);
        }}
        disabledDate={(current) =>
          Boolean(
            current &&
              ((minAllowedDateInfo && current.isBefore(minAllowedDateInfo.date.startOf('day'))) ||
                current.isAfter(dayjs().add(ACTION_TIME_FUTURE_TOLERANCE_MINUTES, 'minute').endOf('day'))),
          )
        }
        status={actionDateTimeError ? 'error' : undefined}
      />
      {actionDateTimeError ? (
        <div style={{ color: token.colorError, fontSize: 12, marginTop: 4 }}>{actionDateTimeError}</div>
      ) : minAllowedDateInfo ? (
        <div style={{ color: token.colorTextSecondary, fontSize: 11, marginTop: 4 }}>
          Defaults to the current time; past dates are allowed. Must be on or after {minAllowedDateInfo.label} ({minAllowedDateInfo.date.format(JOB_CARD_DATE_TIME_FORMAT)}).
        </div>
      ) : null}
    </div>
  );

  // Consumed Spare Parts Entry State (Close & View Mode)
  const [itemsList, setItemsList] = useState<any[]>([]);
  const [itemListState, setItemListState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const noItemText = itemListState === 'loading' ? 'Loading all store items…'
    : itemListState === 'failed' ? 'The full item list could not be loaded. Close and reopen this job card to retry.'
      : 'No matching store item for this division';
  const [showAddPartInline, setShowAddPartInline] = useState(false);
  const [addingPart, setAddingPart] = useState(false);
  const [newPartItemId, setNewPartItemId] = useState('');
  const [newPartName, setNewPartName] = useState('');
  const [newPartCode, setNewPartCode] = useState('');
  const [newPartQty, setNewPartQty] = useState<number>(1);
  const [newPartUom, setNewPartUom] = useState('Pcs');
  const [newPartUnitCost, setNewPartUnitCost] = useState<number | undefined>(undefined);
  const [newPartRemarks, setNewPartRemarks] = useState('');

  // Spare Parts Hierarchy & Type Filtering State
  const [partItemType, setPartItemType] = useState<string>('SPARE_PART');
  const [partDivisionId, setPartDivisionId] = useState<string>('');
  const [partSectionId, setPartSectionId] = useState<string>('');
  const [partDepartmentId, setPartDepartmentId] = useState<string>('');
  const [divisionsList, setDivisionsList] = useState<any[]>([]);
  const [sectionsList, setSectionsList] = useState<any[]>([]);
  const [departmentsList, setDepartmentsList] = useState<any[]>([]);
  const [loadingItemStock, setLoadingItemStock] = useState(false);
  const [selectedItemStock, setSelectedItemStock] = useState<{
    onHand: number;
    available: number;
    warehouses: { name: string; onHand: number; available: number }[];
  } | null>(null);
  const [partStockMap, setPartStockMap] = useState<Record<string, { onHand: number; available: number }>>({});

  // WhatsApp Share State
  const [whatsappModalOpen, setWhatsappModalOpen] = useState(false);
  const [whatsappPhone, setWhatsappPhone] = useState('');
  const [whatsappText, setWhatsappText] = useState('');

  // Rework Mode State
  const [reworkNotes, setReworkNotes] = useState('');

  // Embedded Parts / Items Request Grid state
  const [gridItemId, setGridItemId] = useState<string>('');
  const [gridCustomPartName, setGridCustomPartName] = useState<string>('');
  const [gridQty, setGridQty] = useState<number>(1);
  const [gridUnitCost, setGridUnitCost] = useState<number | undefined>(undefined);
  const [gridStockStatus, setGridStockStatus] = useState<'IN_STOCK' | 'OUT_OF_STOCK' | 'PENDING_PROCUREMENT'>('IN_STOCK');
  const [gridRemarks, setGridRemarks] = useState<string>('');
  const [gridAdding, setGridAdding] = useState<boolean>(false);
  // Spare parts are issued from a Store (Store Issue Note) or linked to an existing SIN line.
  const [partStores, setPartStores] = useState<any[]>([]);
  const [linkableIssueLines, setLinkableIssueLines] = useState<any[]>([]);
  const [partStoreId, setPartStoreId] = useState<string>('');
  const [gridLinkLineId, setGridLinkLineId] = useState<string>('');

  // Dual Independent Vertical Blue Slider Refs & State (for Form Pane & Right Preview Pane)
  const formPaneRef = useRef<HTMLDivElement | null>(null);
  const sliderTrackRef = useRef<HTMLDivElement | null>(null);
  const [scrollProgress, setScrollProgress] = useState(0);

  const previewPaneRef = useRef<HTMLDivElement | null>(null);
  const previewSliderTrackRef = useRef<HTMLDivElement | null>(null);
  const [previewScrollProgress, setPreviewScrollProgress] = useState(0);

  // 360° Inspection Detail Pane Vertical Slider Ref & State
  const detailPaneRef = useRef<HTMLDivElement | null>(null);
  const detailSliderTrackRef = useRef<HTMLDivElement | null>(null);
  const [detailScrollProgress, setDetailScrollProgress] = useState(0);

  const handleDetailScroll = useCallback(() => {
    const el = detailPaneRef.current;
    if (!el) return;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    setDetailScrollProgress(Math.min(1, Math.max(0, el.scrollTop / maxScroll)));
  }, []);

  const handleDetailSliderThumbMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = detailPaneRef.current;
    const track = detailSliderTrackRef.current;
    if (!el || !track) return;
    const startY = e.clientY;
    const startScrollTop = el.scrollTop;
    const trackRect = track.getBoundingClientRect();
    const usableTrackPx = Math.max(1, trackRect.height * (1 - 0.26));
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaY = moveEvent.clientY - startY;
      const scrollDelta = (deltaY / usableTrackPx) * maxScroll;
      el.scrollTop = Math.min(maxScroll, Math.max(0, startScrollTop + scrollDelta));
    };
    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  const handleDetailSliderTrackMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = detailPaneRef.current;
    const track = detailSliderTrackRef.current;
    if (!el || !track) return;
    const rect = track.getBoundingClientRect();
    const clickY = e.clientY - rect.top;
    const thumbHalf = (rect.height * 0.26) / 2;
    const usableTrackPx = Math.max(1, rect.height * (1 - 0.26));
    const ratio = Math.min(1, Math.max(0, (clickY - thumbHalf) / usableTrackPx));
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    el.scrollTo({ top: ratio * maxScroll, behavior: 'smooth' });
  }, []);

  const handleFormScroll = useCallback(() => {
    const el = formPaneRef.current;
    if (!el) return;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    setScrollProgress(Math.min(1, Math.max(0, el.scrollTop / maxScroll)));
  }, []);

  const handlePreviewScroll = useCallback(() => {
    const el = previewPaneRef.current;
    if (!el) return;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    setPreviewScrollProgress(Math.min(1, Math.max(0, el.scrollTop / maxScroll)));
  }, []);

  const handleSliderThumbMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = formPaneRef.current;
    const track = sliderTrackRef.current;
    if (!el || !track) return;
    const startY = e.clientY;
    const startScrollTop = el.scrollTop;
    const trackRect = track.getBoundingClientRect();
    const usableTrackPx = Math.max(1, trackRect.height * (1 - 0.26));
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaY = moveEvent.clientY - startY;
      const scrollDelta = (deltaY / usableTrackPx) * maxScroll;
      el.scrollTop = Math.min(maxScroll, Math.max(0, startScrollTop + scrollDelta));
    };
    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  const handleSliderTrackMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = formPaneRef.current;
    const track = sliderTrackRef.current;
    if (!el || !track) return;
    const rect = track.getBoundingClientRect();
    const clickY = e.clientY - rect.top;
    const thumbHalf = (rect.height * 0.26) / 2;
    const usableTrackPx = Math.max(1, rect.height * (1 - 0.26));
    const ratio = Math.min(1, Math.max(0, (clickY - thumbHalf) / usableTrackPx));
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    el.scrollTo({ top: ratio * maxScroll, behavior: 'smooth' });
  }, []);

  const handlePreviewSliderThumbMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = previewPaneRef.current;
    const track = previewSliderTrackRef.current;
    if (!el || !track) return;
    const startY = e.clientY;
    const startScrollTop = el.scrollTop;
    const trackRect = track.getBoundingClientRect();
    const usableTrackPx = Math.max(1, trackRect.height * (1 - 0.26));
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaY = moveEvent.clientY - startY;
      const scrollDelta = (deltaY / usableTrackPx) * maxScroll;
      el.scrollTop = Math.min(maxScroll, Math.max(0, startScrollTop + scrollDelta));
    };
    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }, []);

  const handlePreviewSliderTrackMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = previewPaneRef.current;
    const track = previewSliderTrackRef.current;
    if (!el || !track) return;
    const rect = track.getBoundingClientRect();
    const clickY = e.clientY - rect.top;
    const thumbHalf = (rect.height * 0.26) / 2;
    const usableTrackPx = Math.max(1, rect.height * (1 - 0.26));
    const ratio = Math.min(1, Math.max(0, (clickY - thumbHalf) / usableTrackPx));
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    el.scrollTo({ top: ratio * maxScroll, behavior: 'smooth' });
  }, []);

  const totalPartsCost = useMemo(() => {
    return (cardParts || []).reduce((sum: number, p: any) => {
      const explicitTotal = Number(p?.totalCost);
      if (!Number.isNaN(explicitTotal) && explicitTotal > 0) return sum + explicitTotal;
      const qty = Number(p?.quantity ?? p?.quantityConsumed ?? p?.quantityIssued ?? p?.quantityRequested ?? 1);
      const unit = Number(p?.unitCost ?? p?.item?.standardCost ?? p?.item?.costPrice ?? 0);
      return sum + (Number.isNaN(qty * unit) ? 0 : qty * unit);
    }, 0);
  }, [cardParts]);

  // Master Items & Org Options fetching for Spare Parts (via Singleton Cache for 0ms loading)
  useEffect(() => {
    if (!open) return;
    // The cached list (newest items) shows at once; the complete list replaces it when it arrives.
    let current = true;
    let complete = false;
    setItemListState('loading');
    maintenanceCache.getMasterItems()
      .then((items) => { if (current && !complete) setItemsList(items || []); })
      .catch(() => { /* the complete list follows */ });
    loadAllPartItems()
      .then((items) => { if (current) { complete = true; setItemsList(items); setItemListState('ready'); } })
      .catch(() => { if (current) setItemListState('failed'); });
    maintenanceCache.getDivisions().then((divs) => setDivisionsList(divs || [])).catch(() => {});
    maintenanceCache.getSections().then((secs) => setSectionsList(secs || [])).catch(() => {});
    maintenanceCache.getDepartments().then((depts) => setDepartmentsList(depts || [])).catch(() => {});
    return () => { current = false; };
  }, [open]);

  // Store Items, plus raw material and fabricated (semi-finished) material, can be issued to a job card.
  const storeItemsList = useMemo(() => (itemsList || []).filter((i: any) => isMaintenanceMaterialItem(i)), [itemsList]);

  const loadPartSources = useCallback(async () => {
    if (!selectedCardId) {
      setPartStores([]);
      setLinkableIssueLines([]);
      return;
    }
    try {
      const res: any = await apiService.get<any>(`${JOB_CARD_BASE}/${selectedCardId}/part-sources`);
      const d = res?.data && !Array.isArray(res.data) ? res.data : res;
      const stores = Array.isArray(d?.stores) ? d.stores : [];
      setPartStores(stores);
      setLinkableIssueLines(Array.isArray(d?.linkableIssueLines) ? d.linkableIssueLines : []);
      setPartStoreId((prev) => (prev && stores.some((st: any) => st.id === prev) ? prev : stores.length === 1 ? stores[0].id : ''));
    } catch {
      setPartStores([]);
      setLinkableIssueLines([]);
    }
  }, [selectedCardId]);

  useEffect(() => {
    if (open) loadPartSources();
  }, [open, loadPartSources]);

  // Warehouse → division, so stores can be limited to the job card's division.
  const [warehouseDivision, setWarehouseDivision] = useState<Record<string, string | null>>({});
  useEffect(() => {
    if (!open) return;
    let current = true;
    apiService.get<any>('/warehouses', { limit: 500 })
      .then((res: any) => {
        const list: any[] = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
        if (current) setWarehouseDivision(Object.fromEntries(list.map((w) => [w.id, w.divisionId ?? w.division?.id ?? null])));
      })
      .catch(() => { /* fall back to store code prefixes */ });
    return () => { current = false; };
  }, [open]);

  // Parts may only come from the job card's own division and its General / Maintenance / Main stores.
  const cardDivisionId: string | undefined =
    activeCard?.divisionId || activeCard?.division?.id || activeCard?.machine?.divisionId || undefined;
  const scopedStores = useMemo(
    () => scopeStores(partStores, cardDivisionId, warehouseDivision, divisionsList),
    [partStores, cardDivisionId, warehouseDivision, divisionsList],
  );
  const noStoreText = partStores.length
    ? 'No general or maintenance store for this division'
    : 'No active store with a warehouse';
  useEffect(() => {
    setPartStoreId((prev) => {
      if (prev && scopedStores.some((st) => st.id === prev)) return prev;
      return scopedStores.length === 1 ? scopedStores[0].id : '';
    });
  }, [scopedStores]);

  // Live stock in the selected store, or in all of the division's stores while none is selected.
  const [storeStock, setStoreStock] = useState<StoreStock | null>(null);
  const stockWarehouseIds = [...new Set(
    (partStoreId ? scopedStores.filter((st) => st.id === partStoreId) : scopedStores).map((st) => st.warehouseId).filter(Boolean),
  )].join(',');
  useEffect(() => {
    setStoreStock(null);
    if (!open || !stockWarehouseIds) return;
    let current = true;
    Promise.all(stockWarehouseIds.split(',').map((warehouseId) =>
      apiService.get<any>('/inventory/balances', { warehouseId, consolidate: true, limit: 5000 })))
      .then((results: any[]) => {
        const rows = results.flatMap((res) => res?.data || res?.items || (Array.isArray(res) ? res : []));
        if (current) setStoreStock(toStoreStock(rows));
      })
      .catch(() => { if (current) setStoreStock(null); });
    return () => { current = false; };
  }, [open, stockWarehouseIds]);

  // Synchronize hierarchy filters whenever activeCard changes
  useEffect(() => {
    if (activeCard) {
      const dId = activeCard.divisionId || activeCard.division?.id || activeCard.machine?.divisionId || '';
      const sId = activeCard.sectionId || activeCard.section?.id || activeCard.machine?.sectionId || '';
      const deptId = activeCard.assignedDepartmentId || activeCard.assignedDepartment?.id || activeCard.machine?.departmentId || '';
      if (dId) setPartDivisionId(dId);
      if (sId) setPartSectionId(sId);
      if (deptId) setPartDepartmentId(deptId);
    }
  }, [activeCard]);

  // Smart filter pipeline for spare items
  const filteredItems = useMemo(() => {
    return storeItemsList.filter((item) => {
      // 1. Item Type Filter
      if (partItemType === 'SPARE_PART') {
        const type = (item.itemType || '').toUpperCase();
        const isSpare = [
          'SPARE_PART', 'MECH_SPARE', 'BEARING', 'BELT', 'SEAL',
          'CHAIN', 'MECH_FITTINGS', 'ELECTRICAL', 'EQUIPMENT', 'TOOLS'
        ].includes(type) ||
        type.includes('SPARE') ||
        type.includes('BEARING') ||
        type.includes('BELT') ||
        type.includes('SEAL') ||
        type.includes('FIT') ||
        type.includes('ELEC');
        if (!isSpare) return false;
      } else if (partItemType === 'CONSUMABLE') {
        const type = (item.itemType || '').toUpperCase();
        const isCons = [
          'CONSUMABLE', 'SANITARY_FITTING', 'SANITARY_FITTINGS'
        ].includes(type) || type.includes('CONSUM') || type.includes('OIL') || type.includes('LUB');
        if (!isCons) return false;
      } else if (partItemType === 'EQUIPMENT') {
        const type = (item.itemType || '').toUpperCase();
        if (type !== 'EQUIPMENT' && type !== 'TOOLS') return false;
      } else if (partItemType === 'RAW_MATERIAL') {
        const type = (item.itemType || '').toUpperCase();
        if (type !== 'RAW_MATERIAL') return false;
      }

      // 2. Division Filter (matches selected division OR universal spare without division)
      if (partDivisionId && item.divisionId && item.divisionId !== partDivisionId) {
        return false;
      }

      // 3. Section Filter (matches selected section OR universal spare without section)
      if (partSectionId && item.sectionId && item.sectionId !== partSectionId) {
        return false;
      }

      // 4. Department Filter (matches selected dept OR universal spare without dept)
      if (partDepartmentId && item.departmentId && item.departmentId !== partDepartmentId) {
        return false;
      }

      return true;
    });
  }, [storeItemsList, partItemType, partDivisionId, partSectionId, partDepartmentId]);

  // Items offered for the selected store: the division's Store Items plus anything stocked in that store.
  const gridItems = useMemo(() => scopeItems(storeItemsList, cardDivisionId, storeStock), [storeItemsList, cardDivisionId, storeStock]);
  const inlineItems = useMemo(
    () => scopeItems(filteredItems, partDivisionId || cardDivisionId, storeStock),
    [filteredItems, partDivisionId, cardDivisionId, storeStock],
  );

  // Handle selecting an item: auto-fills OEM code, UOM, cost, and checks live store stock
  const handleItemSelect = useCallback(async (val?: string) => {
    setNewPartItemId(val || '');
    if (!val) {
      setSelectedItemStock(null);
      return;
    }
    const found = itemsList.find((i) => i.id === val);
    if (found) {
      setNewPartName(found.name || found.itemName || '');
      setNewPartCode(found.itemCode || found.code || found.partNumber || found.manufacturerPartNumber || '');
      if (unitText(found.baseUom) || unitText(found.uom)) {
        setNewPartUom(unitText(found.baseUom) || unitText(found.uom));
      }
      const cost = found.costPrice || found.unitCost || storeStock?.[val]?.unitCost;
      if (cost) {
        setNewPartUnitCost(cost);
      }
    }

    setLoadingItemStock(true);
    try {
      const res = await apiService.get<any>('/inventory/balances', { itemId: val, limit: 100 });
      const balances = res?.data || res?.items || (Array.isArray(res) ? res : []);
      let totalOnHand = 0;
      let totalAvailable = 0;
      const whList: { name: string; onHand: number; available: number }[] = [];

      balances.forEach((b: any) => {
        const oh = Number(b.onHand || b.quantityOnHand || 0);
        const av = Number(b.available || b.availableQuantity || oh);
        totalOnHand += oh;
        totalAvailable += av;
        const wName = b.warehouse?.name || b.warehouseName || 'Main Store';
        whList.push({ name: wName, onHand: oh, available: av });
      });

      const stockData = {
        onHand: totalOnHand,
        available: totalAvailable,
        warehouses: whList,
      };
      setSelectedItemStock(stockData);
      setPartStockMap((prev) => ({
        ...prev,
        [val]: { onHand: totalOnHand, available: totalAvailable },
      }));
    } catch (err) {
      console.warn('Could not fetch store inventory stock:', err);
      setSelectedItemStock(null);
    } finally {
      setLoadingItemStock(false);
    }
  }, [itemsList, storeStock]);


  // ── 4-Component Timing Calculation ──────────────────────────────────────
  const timingMetrics = useMemo(() => {
    const reqTime = activeCard?.requestedAt ? new Date(activeCard.requestedAt).getTime() : null;
    const pickedMs = actionDateTime && actionDateTime.isValid() ? actionDateTime.valueOf() : null;
    const startTime = activeCard?.startedAt
      ? new Date(activeCard.startedAt).getTime()
      : currentMode === 'start' && pickedMs
      ? pickedMs
      : null;
    const compTime = (currentMode === 'close' || currentMode === 'rework') && pickedMs
      ? pickedMs
      : (activeCard?.completedAt || activeCard?.closedAt)
      ? new Date(activeCard?.completedAt || activeCard?.closedAt).getTime()
      : null;
    const now = Date.now();

    // 1. Response / Waiting Time (Open -> Start or Now)
    let waitMinutes = 0;
    if (reqTime) {
      if (startTime) {
        waitMinutes = Math.max(0, Math.round((startTime - reqTime) / 60000));
      } else {
        waitMinutes = Math.max(0, Math.round((now - reqTime) / 60000));
      }
    }

    // 2. Gross Repair Duration (Start -> Complete or Now)
    let grossRepairMinutes = 0;
    if (startTime) {
      if (compTime) {
        grossRepairMinutes = Math.max(0, Math.round((compTime - startTime) / 60000));
      } else {
        grossRepairMinutes = Math.max(0, Math.round((now - startTime) / 60000));
      }
    }

    // 3. Parts Waiting Time (Duration spent in WAITING_FOR_PARTS / ON_HOLD + Out-of-stock procurement hold)
    let partsHoldMinutes = 0;
    if (Array.isArray(cardHistory) && cardHistory.length > 0) {
      const sortedHist = [...cardHistory].sort(
        (a, b) => new Date(a.changedAt).getTime() - new Date(b.changedAt).getTime()
      );
      let holdStart: number | null = null;
      for (const h of sortedHist) {
        const t = new Date(h.changedAt).getTime();
        if (h.toStatus === 'WAITING_FOR_PARTS' || h.toStatus === 'ON_HOLD') {
          if (!holdStart) holdStart = t;
        } else if (holdStart) {
          partsHoldMinutes += Math.max(0, Math.round((t - holdStart) / 60000));
          holdStart = null;
        }
      }
      if (
        holdStart &&
        (activeCard?.currentStatus === 'WAITING_FOR_PARTS' || activeCard?.currentStatus === 'ON_HOLD')
      ) {
        partsHoldMinutes += Math.max(0, Math.round((now - holdStart) / 60000));
      }
    }

    // Automatically increment parts delay counter for Out of Stock or Pending Procurement parts
    const procurementDelayMinutes = (cardParts || []).reduce((acc: number, p: any) => {
      const isOut = p.stockStatus === 'OUT_OF_STOCK' || p.stockStatus === 'PENDING_PROCUREMENT' || p.isProcurementHold;
      if (isOut) {
        return acc + (Number(p.delayMinutes) > 0 ? Number(p.delayMinutes) : 60);
      }
      return acc;
    }, 0);

    const totalPartsHoldMinutes = partsHoldMinutes + procurementDelayMinutes;

    // 4. Net Active Repair Time (Gross Repair - Parts Delay)
    const netRepairMinutes = Math.max(0, grossRepairMinutes - totalPartsHoldMinutes);

    // 5. Total Machine Downtime (wait + grossRepair)
    const totalDowntimeMinutes = waitMinutes + grossRepairMinutes;

    // 6. Open-to-Close Ticket Lifecycle (requestedAt -> closedAt/now)
    let openToCloseMinutes = totalDowntimeMinutes;
    if (reqTime) {
      const endLifecycle = (activeCard?.closedAt || activeCard?.approvedAt)
        ? new Date(activeCard.closedAt || activeCard.approvedAt).getTime()
        : (activeCard?.completedAt ? new Date(activeCard.completedAt).getTime() : now);
      openToCloseMinutes = Math.max(0, Math.round((endLifecycle - reqTime) / 60000));
    }

    return {
      waitMinutes,
      grossRepairMinutes,
      partsHoldMinutes: totalPartsHoldMinutes,
      procurementDelayMinutes,
      netRepairMinutes,
      totalDowntimeMinutes,
      openToCloseMinutes,
    };
  }, [activeCard, cardHistory, cardParts, actionDateTime, currentMode]);

  // Overall Ticket Procurement Hold Flag
  const hasProcurementHold = useMemo(() => {
    return (
      (cardParts || []).some(
        (p: any) =>
          p.stockStatus === 'OUT_OF_STOCK' ||
          p.stockStatus === 'PENDING_PROCUREMENT' ||
          p.isProcurementHold
      ) || currentStatus === 'WAITING_FOR_PARTS'
    );
  }, [cardParts, currentStatus]);

  /** Asks an Administrator for an override reason when the job card is locked. Returns undefined to abort. */
  const lockedCardReason = async (actionLabel: string): Promise<string | null | undefined> => {
    if (!cardLocked) return null;
    if (!isAdmin) {
      message.error(`Job Card #${jobCardNo} is ${String(currentStatus).replace(/_/g, ' ')} and locked. Only an Administrator can change it.`);
      return undefined;
    }
    const reason = await askReason({
      title: `${actionLabel} on a locked job card?`,
      warning: `Job Card #${jobCardNo} is ${String(currentStatus).replace(/_/g, ' ')}.`,
      description: 'As an Administrator you can make this change. The override and your reason are recorded in the activity log.',
      okText: 'Confirm Override',
    });
    return reason ?? undefined;
  };

  const reloadCardParts = async () => {
    if (!selectedCardId) return;
    const updatedParts = await apiService.get<any>(`${JOB_CARD_BASE}/${selectedCardId}/parts`).catch(() => null);
    if (updatedParts) setCardParts(rowsOf(updatedParts) || []);
    await loadPartSources();
  };

  /** Posts a spare part to the job card (issues a SIN, links a SIN line, or records a request line). */
  const postJobCardPart = async (body: Record<string, any>, actionLabel = 'Add a spare part'): Promise<boolean> => {
    if (!selectedCardId) {
      message.error('Save the job card before adding spare parts.');
      return false;
    }
    const adminReason = await lockedCardReason(actionLabel);
    if (adminReason === undefined) return false;
    await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/parts`, { ...body, ...(adminReason ? { adminReason } : {}) });
    await reloadCardParts();
    return true;
  };

  const handleLinkIssueLine = async () => {
    const line = linkableIssueLines.find((l: any) => l.lineId === gridLinkLineId);
    if (!line) {
      message.warning('Select a Store Issue Note line to link.');
      return;
    }
    setGridAdding(true);
    try {
      const ok = await postJobCardPart({
        storeIssueLineId: line.lineId,
        itemId: line.itemId,
        partName: line.itemName,
        partCode: line.itemCode || undefined,
        quantity: Number(line.quantity),
        uom: line.uomCode || undefined,
        remarks: gridRemarks.trim() || `Linked to ${line.issueNumber}`,
      }, 'Link a Store Issue Note');
      if (ok) {
        message.success(`${line.issueNumber} (${line.itemName}) linked to Job Card #${jobCardNo}. No additional stock was deducted.`);
        setGridLinkLineId('');
      }
    } catch (err) {
      message.error(errorText(err));
    } finally {
      setGridAdding(false);
    }
  };

  const handleAddConsumedPart = () => {
    if (!selectedCardId) return;
    const selectedItem = storeItemsList.find((i) => i.id === newPartItemId);
    const resolvedName = selectedItem?.name || selectedItem?.itemName || '';
    if (!partStoreId) {
      message.error('Select the Store the spare part is issued from.');
      return;
    }
    if (!selectedItem) {
      message.error('Select a Store Item or material. Only Store Items, raw material and fabricated material can be issued to a job card.');
      return;
    }
    if (newPartQty <= 0) {
      message.error('Quantity must be greater than zero.');
      return;
    }

    Modal.confirm({
      title: 'Issue Spare Part from Store?',
      content: `Issue "${resolvedName}" (Qty: ${newPartQty} ${newPartUom || 'Pcs'}) from the selected Store to Job Card #${jobCardNo}? A Store Issue Note is posted and stock is deducted at valuation cost.`,
      okText: 'Yes, Issue Part',
      okButtonProps: { style: { backgroundColor: '#2563eb', borderColor: '#2563eb', color: '#ffffff', fontWeight: 600 } },
      cancelText: 'Cancel',
      onOk: async () => {
        setAddingPart(true);
        try {
          const resolvedCode = selectedItem?.itemCode || selectedItem?.code || newPartCode.trim() || undefined;
          const payload: any = {
            itemId: newPartItemId,
            storeId: partStoreId,
            partName: resolvedName,
            partCode: resolvedCode,
            quantity: newPartQty,
            uom: newPartUom || unitText(selectedItem?.uom) || 'Pcs',
            stockStatus: 'IN_STOCK',
            remarks: newPartRemarks.trim() || 'Consumed during maintenance repair',
          };

          const ok = await postJobCardPart(payload);
          if (!ok) return;
          message.success(`Spare part "${resolvedName}" issued from Store to Job Card #${jobCardNo}.`);

          // Reset form
          setNewPartItemId('');
          setNewPartName('');
          setNewPartCode('');
          setNewPartQty(1);
          setNewPartUnitCost(undefined);
          setNewPartRemarks('');
          setSelectedItemStock(null);
          setShowAddPartInline(false);
        } catch (err) {
          message.error(errorText(err));
        } finally {
          setAddingPart(false);
        }
      },
    });
  };

  const handleRemovePart = (partId?: string) => {
    if (!selectedCardId || !partId) return;
    const part: any = cardParts.find(p => p.id === partId);
    const pName = part?.partName || 'this spare part';
    if (String(partId).startsWith('temp-')) {
      setCardParts((prev) => prev.filter((p) => p.id !== partId));
      return;
    }
    if (cardLocked && !isAdmin) {
      message.error(`Job Card #${jobCardNo} is ${String(currentStatus).replace(/_/g, ' ')} and locked. Only an Administrator can change it.`);
      return;
    }
    const source = String(part?.issueSource || '').toUpperCase();
    const effect =
      source === 'LINKED_SIN'
        ? 'The part is unlinked from the Store Issue Note. The Store Issue Note itself is not changed.'
        : source === 'SIN' || part?.storeIssueId
        ? 'Its Store Issue Note is cancelled and the stock and GL entry are reversed.'
        : 'Any stock issued for this part is returned to the store.';
    askReason({
      title: `Remove "${pName}" from Job Card #${jobCardNo}?`,
      warning: cardLocked ? `Job Card #${jobCardNo} is ${String(currentStatus).replace(/_/g, ' ')}. This is an Administrator override.` : undefined,
      description: `${effect} The reason is recorded in the activity log.`,
      okText: 'Remove Part',
    }).then(async (reason) => {
      if (!reason) return;
      try {
        await apiService.delete(`${JOB_CARD_BASE}/${selectedCardId}/parts/${partId}?reason=${encodeURIComponent(reason)}`);
        message.success(`"${pName}" removed from Job Card #${jobCardNo}.`);
        await reloadCardParts();
      } catch (err) {
        message.error(errorText(err));
      }
    });
  };

  // Fast Selection & Stock Check for Embedded Parts Grid
  const handleSelectGridItem = (itemId: string) => {
    setGridItemId(itemId || '');
    const item = storeItemsList.find((i) => i.id === itemId);
    if (item) {
      setGridCustomPartName(item.name || item.itemName || '');
      const defaultCost = Number(item.standardCost ?? item.costPrice ?? item.unitCost ?? item.purchasePrice ?? storeStock?.[itemId]?.unitCost ?? 0);
      if (defaultCost > 0) {
        setGridUnitCost(defaultCost);
      }
      const stock = storeStock?.[itemId] || partStockMap[itemId] || {
        onHand: Number(item.onHand ?? item.currentStock ?? 0),
        available: Number(item.available ?? item.onHand ?? item.currentStock ?? 0),
      };
      const avail = Number(stock.available);
      if (avail <= 0) {
        setGridStockStatus('OUT_OF_STOCK');
      } else {
        setGridStockStatus('IN_STOCK');
      }
    }
  };

  // Embedded Parts / Items Request Grid Handlers
  const handleAddPartFromGrid = async () => {
    const selectedItem = storeItemsList.find((i) => i.id === gridItemId);
    if (!selectedItem) {
      message.warning('Select a Store Item or material. Only Store Items, raw material and fabricated material can be added to a job card.');
      return;
    }
    if (!gridQty || gridQty <= 0) {
      message.warning('Quantity must be greater than zero.');
      return;
    }
    const isRequest = gridStockStatus === 'OUT_OF_STOCK' || gridStockStatus === 'PENDING_PROCUREMENT';
    if (!isRequest && !partStoreId) {
      message.warning('Select the Store the spare part is issued from.');
      return;
    }

    const pName = (selectedItem.name || selectedItem.itemName || 'Selected Part').trim();
    const pCode = selectedItem.itemCode || selectedItem.code || '';
    const pUom = selectedItem.uom?.code || selectedItem.baseUom?.code || (typeof selectedItem.uom === 'string' ? selectedItem.uom : '') || 'Pcs';

    setGridAdding(true);
    try {
      const ok = await postJobCardPart({
        itemId: selectedItem.id,
        storeId: isRequest ? undefined : partStoreId,
        partName: pName,
        partCode: pCode || undefined,
        quantity: Number(gridQty),
        uom: pUom,
        stockStatus: gridStockStatus,
        remarks: gridRemarks.trim() || (isRequest ? 'Awaiting procurement' : 'Fitted during maintenance repair'),
      });
      if (!ok) return;
      if (isRequest) {
        message.warning(`"${pName}" recorded as ${gridStockStatus.replace(/_/g, ' ').toLowerCase()}. No stock was issued; the job card is on procurement hold.`);
      } else {
        message.success(`"${pName}" (Qty: ${gridQty} ${pUom}) issued from Store to Job Card #${jobCardNo} at valuation cost.`);
      }
      setGridItemId('');
      setGridCustomPartName('');
      setGridQty(1);
      setGridUnitCost(undefined);
      setGridStockStatus('IN_STOCK');
      setGridRemarks('');
    } catch (err) {
      message.error(errorText(err));
    } finally {
      setGridAdding(false);
    }
  };

  // Embedded Parts / Items Request Grid Renderer
  const renderPartsRequestGrid = () => {
    const outOfStockCount = (cardParts || []).filter(
      (p: any) => p.stockStatus === 'OUT_OF_STOCK' || p.stockStatus === 'PENDING_PROCUREMENT' || p.isProcurementHold
    ).length;

    return (
      <div
        className="erp-parts-request-grid"
        style={{
          background: 'var(--theme-surface-alt, #0f172a)',
          border: '1px solid var(--theme-border, #1e293b)',
          borderRadius: 10,
          padding: '12px 14px',
          marginBottom: 16,
        }}
      >
        {/* Header with Counter, Cost Rollup & Status Summary */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 24,
                height: 24,
                borderRadius: 6,
                background: 'rgba(56, 189, 248, 0.15)',
                color: 'var(--maint-info-fg)',
                fontSize: 13,
              }}
            >
              <BuildOutlined />
            </span>
            <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--theme-text, #ffffff)' }}>
              Spare Parts Fitted &amp; Repair Cost Grid ({cardParts.length})
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Tag color="green" style={{ margin: 0, fontWeight: 800, fontSize: 12, padding: '2px 10px', borderRadius: 8 }}>
              Total Parts Cost: Rs. {totalPartsCost.toLocaleString('en-PK')}
            </Tag>
            {outOfStockCount > 0 ? (
              <span
                className="erp-pill-badge erp-pill-badge--warning"
                style={{ fontSize: 11, padding: '2px 8px' }}
              >
                <ClockCircleOutlined style={{ fontSize: 10 }} />
                {outOfStockCount} Item(s) Delaying Ticket
              </span>
            ) : (
              <span
                className="erp-pill-badge erp-pill-badge--success"
                style={{ fontSize: 11, padding: '2px 8px' }}
              >
                All Requested Parts In Stock
              </span>
            )}
          </div>
        </div>

        {/* Embedded High-Density Row Input Bar (Master Item OR Custom Part Name + Qty + Unit Cost Rs.) */}
        <div
          style={{
            background: 'var(--theme-surface-alt)',
            border: '1px solid var(--theme-border)',
            borderRadius: 8,
            padding: '10px 12px',
            marginBottom: 12,
          }}
        >
          {/* One full-width entry row: fields grow to fill the card and Add stays on the right edge. */}
          <style>{'.jc-qty-center .ant-input-number-input{text-align:center}'}</style>
          <div className="jc-parts-entry" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: token.marginSM }}>
            <div style={{ flex: '1 1 240px', minWidth: 0 }}>
              <SheetFieldLabel required>Issue From Store</SheetFieldLabel>
              <Select
                showSearch
                className={completionClass(partStoreId)}
                placeholder={scopedStores.length ? 'Select store...' : noStoreText}
                style={{ width: '100%' }}
                value={partStoreId || undefined}
                onChange={(v) => setPartStoreId(v || '')}
                optionFilterProp="label"
                {...widePopup(320)}
                options={scopedStores.map((st) => ({ value: st.id, label: storeLabel(st) }))}
              />
            </div>

            <div style={{ flex: '2 1 320px', minWidth: 0 }}>
              <SheetFieldLabel required>Store Item / Material</SheetFieldLabel>
              <Select
                showSearch
                allowClear
                className={completionClass(gridItemId)}
                placeholder="Search Store Items and materials..."
                style={{ width: '100%' }}
                value={gridItemId || undefined}
                onChange={handleSelectGridItem}
                filterOption={(input, option) =>
                  String(option?.label || '').toLowerCase().includes(input.toLowerCase())
                }
                {...widePopup(420)}
                loading={itemListState === 'loading'}
                notFoundContent={noItemText}
                options={gridItems.map((i: any) => ({ value: i.id, label: itemLabel(i, storeStock) }))}
              />
            </div>

            <div style={{ flex: '0 0 104px' }}>
              <SheetFieldLabel>Qty</SheetFieldLabel>
              <InputNumber
                className="jc-qty-center"
                min={0.1}
                step={1}
                value={gridQty}
                onChange={(v) => setGridQty(v ? Number(v) : 1)}
                aria-label="Quantity"
                style={{
                  width: '100%',
                  borderRadius: 8,
                  background: gridQty > 0 ? token.colorSuccessBg : token.colorErrorBg,
                  borderColor: gridQty > 0 ? token.colorSuccessBorder : token.colorErrorBorder,
                }}
              />
            </div>

            <div style={{ flex: '1 1 210px', minWidth: 210 }}>
              <SheetFieldLabel>Stock Status</SheetFieldLabel>
              <Select
                className="jc-complete"
                style={{ width: '100%' }}
                value={gridStockStatus}
                onChange={(v) => setGridStockStatus(v)}
                {...widePopup(220)}
                options={STOCK_STATUS_OPTIONS}
              />
            </div>

            <Button
              type="primary"
              icon={<PlusOutlined />}
              loading={gridAdding}
              onClick={handleAddPartFromGrid}
              style={{ flex: '0 0 auto', marginInlineStart: 'auto', height: 42, minWidth: 104, borderRadius: 8, fontWeight: 700 }}
            >
              Add
            </Button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: token.marginSM, marginTop: token.marginSM }}>
            <div style={{ flex: '1 1 360px', minWidth: 0 }}>
              <SheetFieldLabel>Or Link an Existing Store Issue Note for this Machine ({linkableIssueLines.length} available)</SheetFieldLabel>
              <Select
                showSearch
                allowClear
                className={filledClass(gridLinkLineId)}
                style={{ width: '100%' }}
                placeholder={linkableIssueLines.length ? 'Select a posted SIN line issued to this machine...' : 'No unlinked Store Issue Note lines for this machine'}
                disabled={!linkableIssueLines.length}
                value={gridLinkLineId || undefined}
                onChange={(v) => setGridLinkLineId(v || '')}
                optionFilterProp="label"
                {...widePopup(480)}
                options={linkableIssueLines.map((l: any) => ({ value: l.lineId, label: sinLineLabel(l) }))}
              />
            </div>
            <Button
              loading={gridAdding}
              disabled={!gridLinkLineId}
              onClick={handleLinkIssueLine}
              style={{ flex: '0 0 auto', marginInlineStart: 'auto', height: 42, minWidth: 104, borderRadius: 8, fontWeight: 600 }}
            >
              Link SIN
            </Button>
          </div>
          <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', marginTop: 6 }}>
            Issued parts post a Store Issue Note at valuation cost (Dr Repairs &amp; Maintenance, Cr Inventory). Linking an existing Store Issue Note does not deduct stock again.
          </div>
        </div>

        {/* High-Density Row List Table of Requested / Fitted Parts */}
        <Table
          size="small"
          pagination={false}
          rowKey={(r: any) => r.id || r.itemId || Math.random().toString()}
          dataSource={cardParts}
          locale={{
            emptyText: (
              <div style={{ padding: '12px 0', color: 'var(--theme-text-muted, #94a3b8)', textAlign: 'center' }}>
                No spare parts recorded yet. Select a Store and a Store Item or material above and click <strong>Add</strong>, or link an existing Store Issue Note.
              </div>
            ),
          }}
          columns={[
            {
              title: 'Item / Part Name',
              key: 'partName',
              render: (_: any, r: any) => {
                const name = r.partName || r.name || r.item?.name || r.item?.itemName || '—';
                const code = r.partCode || r.code || r.item?.itemCode || r.item?.code || '';
                return (
                  <div>
                    <div style={{ fontWeight: 600, color: 'var(--theme-text, #ffffff)', fontSize: 12.5 }}>
                      {name}
                    </div>
                    {code && (
                      <div style={{ fontFamily: 'JetBrains Mono, monospace', fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)' }}>
                        {code}
                      </div>
                    )}
                  </div>
                );
              },
            },
            {
              title: 'Qty & UOM',
              key: 'qty',
              width: 90,
              render: (_: any, r: any) => (
                <span style={{ fontWeight: 600, fontSize: 12 }}>
                  {r.quantity ?? r.quantityConsumed ?? r.quantityRequested ?? 1} {partUnitText(r)}
                </span>
              ),
            },
            {
              title: 'Unit Cost (Rs.)',
              key: 'unitCost',
              width: 110,
              render: (_: any, r: any) => {
                const u = Number(r.unitCost ?? r.item?.standardCost ?? 0);
                return <span style={{ fontSize: 12 }}>Rs. {u.toLocaleString('en-PK')}</span>;
              },
            },
            {
              title: 'Total Cost (Rs.)',
              key: 'totalCost',
              width: 120,
              render: (_: any, r: any) => {
                const q = Number(r.quantity ?? r.quantityConsumed ?? r.quantityRequested ?? 1);
                const u = Number(r.unitCost ?? r.item?.standardCost ?? 0);
                const tot = Number(r.totalCost) > 0 ? Number(r.totalCost) : q * u;
                return (
                  <strong style={{ color: '#10b981', fontSize: 12 }}>
                    Rs. {tot.toLocaleString('en-PK')}
                  </strong>
                );
              },
            },
            {
              title: 'Stock Status',
              key: 'stockStatus',
              width: 150,
              render: (_: any, r: any) => {
                const isOut = r.stockStatus === 'OUT_OF_STOCK';
                const isProc = r.stockStatus === 'PENDING_PROCUREMENT';
                if (isOut) {
                  return (
                    <span className="erp-pill-badge erp-pill-badge--danger" style={{ fontSize: 10 }}>
                      Out of Stock (+Hold)
                    </span>
                  );
                }
                if (isProc) {
                  return (
                    <span className="erp-pill-badge erp-pill-badge--warning" style={{ fontSize: 10 }}>
                      Procurement Hold
                    </span>
                  );
                }
                const src = String(r.issueSource || '').toUpperCase();
                return (
                  <span className="erp-pill-badge erp-pill-badge--success" style={{ fontSize: 10 }}>
                    {src === 'LINKED_SIN' ? 'Linked SIN' : src === 'SIN' ? 'Issued (SIN)' : 'In Stock (Store)'}{r.issueNumber ? ` ${r.issueNumber}` : ''}
                  </span>
                );
              },
            },
            {
              title: 'Action',
              key: 'action',
              width: 150,
              render: (_: any, r: any) => (canReverseParts || String(r.id).startsWith('temp-')) ? (
                <Button
                  size="small"
                  danger
                  icon={<UndoOutlined style={{ fontSize: 12 }} />}
                  onClick={() => handleRemovePart(r.id)}
                  aria-label={`Remove or reverse ${fieldText(r.partName) || fieldText(r.item) || 'part'}`}
                >
                  {String(r.id).startsWith('temp-') ? 'Remove' : 'Remove / Reverse'}
                </Button>
              ) : null,
            },
          ]}
        />
      </div>
    );
  };

  // Reusable Smart Add Consumed Part Form with Item Type & Hierarchy Filters + Live Store Inventory Stock
  const renderAddPartInlineForm = () => (
    <div
      style={{
        background: 'var(--theme-surface-alt, #0f172a)',
        border: '1px solid var(--theme-border, #2a385f)',
        borderRadius: 10,
        padding: '14px',
        marginBottom: 14,
      }}
    >
      <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 10, color: 'var(--theme-text, #ffffff)' }}>
        Log New Consumed / Replaced Part:
      </div>

      {/* ── Hierarchy & Item Type Smart Filters Strip ── */}
      <div
        style={{
          background: 'var(--theme-surface-alt)',
          border: '1px solid var(--theme-border)',
          borderRadius: 8,
          padding: '10px 12px',
          marginBottom: 12,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--maint-info-fg)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <FilterOutlined /> Smart Part Filters &amp; Target Hierarchy
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <Button
              size="small"
              type="link"
              style={{ padding: 0, fontSize: 11, color: 'var(--theme-text-muted)' }}
              onClick={() => {
                setPartDivisionId('');
                setPartSectionId('');
                setPartDepartmentId('');
              }}
            >
              Clear Hierarchy Filters
            </Button>
            <span style={{ color: 'var(--theme-border)' }}>|</span>
            <Button
              size="small"
              type="link"
              style={{ padding: 0, fontSize: 11, color: 'var(--maint-info-fg)' }}
              onClick={() => {
                const dId = activeCard?.divisionId || activeCard?.division?.id || machine?.divisionId || '';
                const sId = activeCard?.sectionId || activeCard?.section?.id || machine?.sectionId || '';
                const deptId = activeCard?.assignedDepartmentId || activeCard?.assignedDepartment?.id || machine?.departmentId || '';
                setPartDivisionId(dId);
                setPartSectionId(sId);
                setPartDepartmentId(deptId);
              }}
            >
              Reset to Job Hierarchy
            </Button>
          </div>
        </div>

        <Row gutter={[8, 8]}>
          {/* 1. Item Type Dropdown */}
          <Col xs={24} sm={6}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--theme-text-secondary)', marginBottom: 2 }}>
              Item Type:
            </label>
            <Select
              size="small"
              style={{ width: '100%' }}
              value={partItemType}
              onChange={(v) => setPartItemType(v)}
              options={[
                { value: 'SPARE_PART', label: '⚙️ Spare Parts & Mechanical' },
                { value: 'CONSUMABLE', label: '🛢️ Consumables & Lubricants' },
                { value: 'EQUIPMENT', label: '🧰 Tools & Equipment' },
                { value: 'RAW_MATERIAL', label: '🧵 Raw Material' },
                { value: 'ALL', label: '📦 All Item Types' },
              ]}
            />
          </Col>

          {/* 2. Division Filter */}
          <Col xs={24} sm={6}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--theme-text-secondary)', marginBottom: 2 }}>
              Division Filter:
            </label>
            <Select
              size="small"
              allowClear
              placeholder="All Divisions"
              style={{ width: '100%' }}
              value={partDivisionId || undefined}
              onChange={(v) => setPartDivisionId(v || '')}
              options={[
                { value: '', label: 'All Divisions' },
                ...(divisionsList.length > 0
                  ? divisionsList.map((d: any) => ({ value: d.id, label: d.name }))
                  : activeCard?.division?.id
                  ? [{ value: activeCard.division.id, label: activeCard.division.name }]
                  : []),
              ]}
            />
          </Col>

          {/* 3. Section Filter */}
          <Col xs={24} sm={6}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--theme-text-secondary)', marginBottom: 2 }}>
              Section Filter:
            </label>
            <Select
              size="small"
              allowClear
              placeholder="All Sections"
              style={{ width: '100%' }}
              value={partSectionId || undefined}
              onChange={(v) => setPartSectionId(v || '')}
              options={[
                { value: '', label: 'All Sections' },
                ...(sectionsList.length > 0
                  ? sectionsList.map((s: any) => ({ value: s.id, label: s.name }))
                  : activeCard?.section?.id
                  ? [{ value: activeCard.section.id, label: activeCard.section.name }]
                  : []),
              ]}
            />
          </Col>

          {/* 4. Department Filter */}
          <Col xs={24} sm={6}>
            <label style={{ display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--theme-text-secondary)', marginBottom: 2 }}>
              Department Filter:
            </label>
            <Select
              size="small"
              allowClear
              placeholder="All Departments"
              style={{ width: '100%' }}
              value={partDepartmentId || undefined}
              onChange={(v) => setPartDepartmentId(v || '')}
              options={[
                { value: '', label: 'All Departments' },
                ...(departmentsList.length > 0
                  ? departmentsList.map((d: any) => ({ value: d.id, label: d.name }))
                  : activeCard?.assignedDepartment?.id
                  ? [{ value: activeCard.assignedDepartment.id, label: activeCard.assignedDepartment.name }]
                  : []),
              ]}
            />
          </Col>
        </Row>
      </div>

      <Row gutter={[10, 10]}>
        <Col xs={24} sm={14}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Select Spare Part ({inlineItems.length} matching) <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
          </label>
          <Select
            showSearch
            allowClear
            style={{ width: '100%' }}
            placeholder="Pick item from inventory or search..."
            value={newPartItemId || undefined}
            onChange={(val) => handleItemSelect(val)}
            optionFilterProp="label"
            {...widePopup(420)}
            notFoundContent={noItemText}
            options={inlineItems.map((item) => ({ value: item.id, label: itemLabel(item, storeStock) }))}
          />
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, margin: '8px 0 4px' }}>
            Issue From Store <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
          </label>
          <Select
            showSearch
            style={{ width: '100%' }}
            placeholder={scopedStores.length ? 'Select store...' : noStoreText}
            value={partStoreId || undefined}
            onChange={(v) => setPartStoreId(v || '')}
            optionFilterProp="label"
            {...widePopup(320)}
            options={scopedStores.map((st) => ({ value: st.id, label: storeLabel(st) }))}
          />

          {/* Live Store Inventory Stock Display */}
          {loadingItemStock && (
            <div style={{ marginTop: 6, fontSize: 11, color: 'var(--maint-info-fg)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Spin size="small" /> <span>Checking live store inventory...</span>
            </div>
          )}
          {!loadingItemStock && selectedItemStock && (
            <div
              style={{
                marginTop: 8,
                padding: '8px 12px',
                borderRadius: 8,
                background: selectedItemStock.onHand > 0 ? 'rgba(16, 185, 129, 0.08)' : 'rgba(239, 68, 68, 0.08)',
                border: `1px solid ${selectedItemStock.onHand > 0 ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)'}`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {selectedItemStock.onHand > 0 ? (
                    <CheckCircleOutlined style={{ color: 'var(--maint-success-fg)', fontSize: 15 }} />
                  ) : (
                    <WarningOutlined style={{ color: 'var(--maint-danger-fg)', fontSize: 15 }} />
                  )}
                  <span style={{ fontWeight: 700, color: selectedItemStock.onHand > 0 ? 'var(--maint-success-fg)' : 'var(--maint-danger-fg)', fontSize: 12 }}>
                    Store Inventory: {selectedItemStock.available} {newPartUom} Available (On Hand: {selectedItemStock.onHand} {newPartUom})
                  </span>
                </div>
                <Tag color={selectedItemStock.onHand > 0 ? 'success' : 'error'} style={{ fontWeight: 700, margin: 0 }}>
                  {selectedItemStock.onHand > 0 ? 'IN STORE STOCK' : 'OUT OF STOCK'}
                </Tag>
              </div>
              {selectedItemStock.warehouses.length > 0 && (
                <div style={{ fontSize: 11, color: 'var(--theme-text-secondary)', marginTop: 4 }}>
                  Store Locations: {selectedItemStock.warehouses.map((w) => `${w.name}: ${w.available} ${newPartUom}`).join(' • ')}
                </div>
              )}
            </div>
          )}
        </Col>

        <Col xs={24} sm={10}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Part / OEM Code:
          </label>
          <Input
            placeholder="e.g. BRG-6205 (Auto-filled on selection)"
            value={newPartCode}
            onChange={(e) => setNewPartCode(e.target.value)}
          />
        </Col>

        <Col xs={12} sm={4}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Quantity <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
          </label>
          <InputNumber
            min={0.01}
            style={{ width: '100%' }}
            value={newPartQty}
            onChange={(v) => setNewPartQty(v || 1)}
          />
        </Col>

        <Col xs={12} sm={4}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            UOM:
          </label>
          <Select
            style={{ width: '100%' }}
            value={newPartUom}
            onChange={(v) => setNewPartUom(v)}
            options={[
              { value: 'Pcs', label: 'Pcs' },
              { value: 'Set', label: 'Set' },
              { value: 'Mtr', label: 'Mtr' },
              { value: 'Kg', label: 'Kg' },
              { value: 'Ltr', label: 'Ltr' },
              { value: 'Roll', label: 'Roll' },
            ]}
          />
        </Col>

        <Col xs={24} sm={6}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Unit Cost (Rs.):
          </label>
          <InputNumber
            min={0}
            step={100}
            style={{ width: '100%' }}
            placeholder="e.g. 2500"
            value={newPartUnitCost}
            onChange={(v) => setNewPartUnitCost(v !== null && v !== undefined ? Number(v) : undefined)}
          />
        </Col>

        <Col xs={24} sm={10}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            Remarks / Application Note:
          </label>
          <Input
            placeholder="e.g. Replaced worn motor drive bearing"
            value={newPartRemarks}
            onChange={(e) => setNewPartRemarks(e.target.value)}
          />
        </Col>
      </Row>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 12 }}>
        <Tag color="green" style={{ margin: 0, fontWeight: 700 }}>
          Line Total: Rs. {((Number(newPartUnitCost || 0) * Number(newPartQty || 1)) || 0).toLocaleString('en-PK')}
        </Tag>
        <Space size={8}>
          <Button size="small" onClick={() => setShowAddPartInline(false)}>
            Cancel
          </Button>
          <Button
            size="small"
            type="primary"
            loading={addingPart}
            icon={<PlusOutlined />}
            style={{ backgroundColor: '#10b981', borderColor: '#10b981', color: '#ffffff', fontWeight: 600 }}
            onClick={handleAddConsumedPart}
          >
            Save Part to Job Card
          </Button>
        </Space>
      </div>
    </div>
  );

  // Synchronize when propCard or open changes
  useEffect(() => {
    if (!open) {
      setIsMinimized(false);
      setConfirmModalOpen(false);
      return;
    }
    const targetCard = propCard || (allOpenCards.length > 0 ? allOpenCards[0] : null);
    setActiveCard(targetCard);
    setSelectedCardId(targetCard?.id || '');
    setConfirmModalOpen(false);

    // Pre-populate technician IDs if card already has assignments
    if (targetCard && Array.isArray(targetCard.technicians) && targetCard.technicians.length > 0) {
      const existingIds = targetCard.technicians
        .map((t: any) =>
          isExternalTechnicianRow(t) ? cleanTechnicianName(t.remarks || '') : t.technicianId || t.technician?.id,
        )
        .filter(Boolean);
      setSelectedTechIds(Array.from(new Set(existingIds)));
      setCardMasterTechs(
        targetCard.technicians
          .filter((t: any) => !isExternalTechnicianRow(t) && (t.technicianId || t.technician?.id))
          .map((t: any) => ({ id: String(t.technicianId || t.technician?.id), technicianName: jobCardTechnicianName(t) })),
      );
    } else {
      setSelectedTechIds([]);
      setCardMasterTechs([]);
    }

    // Reset or pre-populate inputs for rework mode
    setStartingNotes('');
    setCloseDiagnosis(targetCard?.diagnosis || '');
    setCloseCorrectiveAction(targetCard?.correctiveAction || '');
    setClosePreventiveAction(targetCard?.preventiveAction || '');
    setCloseRootCauseId(targetCard?.rootCauseCategoryId || '');
    setCloseFailureId(targetCard?.failureCategoryId || '');
    setCloseRemarks(targetCard?.remarks || '');
    setReworkNotes('');
    setPartName('');
    setPartCode('');
    setPartQty(1);
    setPartUom('Pcs');
    setPartsReason('');
    setReviewAction('verify');
    setReviewRemarks('');
    setRejectionReason('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, propCard?.id]);

  // Fallback if modal opened without a locked propCard and allOpenCards loaded asynchronously
  useEffect(() => {
    if (open && !propCard && !selectedCardId && allOpenCards.length > 0) {
      const first = allOpenCards[0];
      setActiveCard(first);
      setSelectedCardId(first.id);
    }
  }, [open, propCard, selectedCardId, allOpenCards]);

  // Fetch full card detail, machine history, parts, technicians, logs, and attachments
  useEffect(() => {
    if (!open || !selectedCardId) return;

    setLoadingCardDetails(true);
    Promise.all([
      apiService.get<any>(`${JOB_CARD_BASE}/${selectedCardId}`).catch(() => null),
      apiService.get<any>(`${JOB_CARD_BASE}/${selectedCardId}/parts`).catch(() => []),
      apiService.get<any>(`${JOB_CARD_BASE}/${selectedCardId}/history`).catch(() => []),
      apiService.get<any>(`${JOB_CARD_BASE}/${selectedCardId}/technicians`).catch(() => []),
      apiService.get<any>(`${JOB_CARD_BASE}/${selectedCardId}/work-logs`).catch(() => []),
      apiService.get<any>(`${JOB_CARD_BASE}/${selectedCardId}/attachments`).catch(() => []),
    ])
      .then(([jobRes, partsRes, histRes, techRes, logsRes, attachRes]) => {
        if (jobRes) {
          const c = jobRes?.data || jobRes;
          setActiveCard(c);
          if (c.diagnosis) setCloseDiagnosis((prev) => prev || c.diagnosis);
          if (c.correctiveAction) setCloseCorrectiveAction((prev) => prev || c.correctiveAction);
          if (c.preventiveAction) setClosePreventiveAction((prev) => prev || c.preventiveAction);
          if (c.rootCauseCategoryId) setCloseRootCauseId((prev) => prev || c.rootCauseCategoryId);
          if (c.failureCategoryId) setCloseFailureId((prev) => prev || c.failureCategoryId);
          // If card has a machineId, fetch machine maintenance stats & history
          const machineId = c.machineId || c.machine?.id;
          if (machineId) {
            apiService
              .get<any>(`/master-data/maintenance/job-cards/machine/${machineId}/stats`)
              .then((stats) => setMachineStats(stats))
              .catch(() => setMachineStats(null));
          }
        }
        setCardParts(rowsOf(partsRes) || []);
        setCardHistory(rowsOf(histRes) || []);
        setCardTechnicians(rowsOf(techRes) || []);
        setCardLogs(rowsOf(logsRes) || []);
        setCardAttachments(rowsOf(attachRes) || []);
      })
      .catch((err) => {
        console.error('Error fetching job card details:', err);
      })
      .finally(() => {
        setLoadingCardDetails(false);
      });
  }, [open, selectedCardId]);


  // Window drag handlers
  const handleDragStart = useCallback((e: React.MouseEvent) => {
    if (isMaximized) return;
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      initialX: modalPos.x,
      initialY: modalPos.y,
    };

    const handleMouseMove = (ev: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const dx = ev.clientX - dragStartRef.current.x;
      const dy = ev.clientY - dragStartRef.current.y;
      setModalPos({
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
  }, [isMaximized, modalPos]);

  // Window corner resize handler (drag to make bigger or smaller)
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    if (isMaximized) return;
    e.preventDefault();
    e.stopPropagation();
    isResizingRef.current = true;

    const el = modalContainerRef.current;
    const currentW = el ? el.offsetWidth : 960;
    const currentH = el ? el.offsetHeight : 680;

    resizeStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      startW: currentW,
      startH: currentH,
    };

    const handleMouseMove = (ev: MouseEvent) => {
      if (!isResizingRef.current) return;
      const dx = ev.clientX - resizeStartRef.current.x;
      const dy = ev.clientY - resizeStartRef.current.y;
      const minW = Math.min(500, window.innerWidth - 30);
      const maxW = window.innerWidth - 30;
      const minH = 380;
      const maxH = window.innerHeight - 30;
      setCustomSize({
        width: Math.max(minW, Math.min(maxW, resizeStartRef.current.startW + dx)),
        height: Math.max(minH, Math.min(maxH, resizeStartRef.current.startH + dy)),
      });
    };

    const handleMouseUp = () => {
      isResizingRef.current = false;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  }, [isMaximized]);

  // Live duration ticker calculation
  const liveWorkingDuration = useMemo(() => {
    if (!activeCard?.startedAt) return '0m';
    const start = new Date(activeCard.startedAt).getTime();
    const diffMins = Math.max(0, Math.round((nowTick - start) / 60000));
    return formatDuration(diffMins);
  }, [activeCard?.startedAt, nowTick]);

  // Enhanced 7-Stage Lifecycle Stepper with dynamic bold styling & colors
  const sevenSteps = useMemo(() => {
    const openDate = activeCard?.requestedAt || activeCard?.createdAt;
    const asgDate = activeCard?.assignedAt || cardTechnicians[0]?.assignedAt;
    const startDate = activeCard?.startedAt;
    const compDate = activeCard?.completedAt;
    const verDate = activeCard?.verifiedAt;
    const closeDate = activeCard?.closedAt || activeCard?.approvedAt;

    let diffAsgText: string | null = null;
    if (openDate && asgDate) {
      const diffMins = Math.max(0, Math.round((new Date(asgDate).getTime() - new Date(openDate).getTime()) / 60000));
      diffAsgText = `${formatDuration(diffMins)} wait`;
    }

    const cur = currentStatus;
    let s0: 'finish' | 'process' | 'wait' = 'finish';
    let s1: 'finish' | 'process' | 'wait' = 'wait';
    let s2: 'finish' | 'process' | 'wait' = 'wait';
    let s3: 'finish' | 'process' | 'wait' = 'wait';
    let s4: 'finish' | 'process' | 'wait' | 'error' = 'wait';
    let s5: 'finish' | 'process' | 'wait' = 'wait';
    let s6: 'finish' | 'process' | 'wait' = 'wait';

    if (cur === 'OPEN') {
      s0 = 'process';
    } else if (cur === 'ASSIGNED') {
      s0 = 'finish';
      s1 = 'process';
    } else if (['IN_PROGRESS', 'WAITING_FOR_PARTS', 'ON_HOLD'].includes(cur)) {
      s0 = 'finish';
      s1 = 'finish';
      s2 = 'process';
    } else if (cur === 'PENDING_VERIFICATION') {
      s0 = 'finish';
      s1 = 'finish';
      s2 = 'finish';
      s3 = 'finish';
      s4 = 'process';
    } else if (cur === 'VERIFIED') {
      s0 = 'finish';
      s1 = 'finish';
      s2 = 'finish';
      s3 = 'finish';
      s4 = 'finish';
      s5 = 'process';
    } else if (['CLOSED', 'COMPLETED'].includes(cur)) {
      s0 = 'finish';
      s1 = 'finish';
      s2 = 'finish';
      s3 = 'finish';
      s4 = 'finish';
      s5 = 'finish';
      s6 = 'finish';
    } else if (cur === 'REJECTED') {
      s0 = 'finish';
      s1 = 'finish';
      s2 = 'finish';
      s3 = 'finish';
      s4 = 'error';
    }

    const isCurOpen = cur === 'OPEN';
    const isCurAsg = cur === 'ASSIGNED';
    const isCurProgress = ['IN_PROGRESS', 'WAITING_FOR_PARTS', 'ON_HOLD'].includes(cur);
    const isCurReview = cur === 'PENDING_VERIFICATION';
    const isCurRejected = cur === 'REJECTED';
    const isCurVerified = cur === 'VERIFIED';
    const isCurClosed = ['CLOSED', 'COMPLETED'].includes(cur);

    return [
      {
        title: (
          <span style={{ fontWeight: isCurOpen ? 800 : 600, color: isCurOpen ? 'var(--maint-info-fg)' : undefined, fontSize: 12 }}>
            1. Open
          </span>
        ),
        description: (
          <div style={{ fontSize: 11, color: isCurOpen ? 'var(--maint-info-fg)' : 'var(--theme-text-secondary)', marginTop: 2 }}>
            <div style={{ fontWeight: isCurOpen ? 700 : 400 }}>{openDate ? dayjs(openDate).format('DD/MM/YYYY') : '—'}</div>
            {openDate && (
              <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>
                {dayjs(openDate).format('hh:mm a')}
              </div>
            )}
          </div>
        ),
        status: s0,
      },
      {
        title: (
          <span style={{ fontWeight: isCurAsg ? 800 : 600, color: isCurAsg ? 'var(--maint-info-fg)' : undefined, fontSize: 12 }}>
            2. Assigned
          </span>
        ),
        description: (
          <div style={{ fontSize: 11, color: isCurAsg ? 'var(--maint-info-fg)' : 'var(--theme-text-secondary)', marginTop: 2 }}>
            {diffAsgText ? (
              <Tag color="cyan" style={{ fontSize: 10, margin: '2px 0', padding: '0 6px', lineHeight: '18px', fontWeight: 700 }}>
                {diffAsgText}
              </Tag>
            ) : (
              <div style={{ fontWeight: isCurAsg ? 700 : 400 }}>{asgDate ? dayjs(asgDate).format('DD/MM/YYYY') : (cardTechnicians.length ? `${cardTechnicians.length} tech assigned` : 'Unassigned')}</div>
            )}
            {asgDate && (
              <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>
                {dayjs(asgDate).format('hh:mm a')}
              </div>
            )}
          </div>
        ),
        status: s1,
      },
      {
        title: (
          <span style={{ fontWeight: isCurProgress ? 800 : 600, color: isCurProgress ? (cur === 'IN_PROGRESS' ? 'var(--maint-danger-fg)' : 'var(--maint-warning-fg)') : undefined, fontSize: 12 }}>
            3. In Progress
          </span>
        ),
        description: (
          <div style={{ fontSize: 11, color: isCurProgress ? 'var(--maint-danger-fg)' : 'var(--theme-text-secondary)', fontWeight: isCurProgress ? 700 : 400, marginTop: 2 }}>
            {cur === 'IN_PROGRESS' ? (
              <div>
                <span className="erp-jc-live-dot" style={{ marginRight: 5 }} />
                <span style={{ color: 'var(--maint-danger-fg)', fontWeight: 800 }}>LIVE: {liveWorkingDuration}</span>
              </div>
            ) : cur === 'WAITING_FOR_PARTS' ? (
              <Tag color="orange" style={{ margin: 0, fontWeight: 700 }}>Waiting for Parts</Tag>
            ) : (
              <div>{startDate ? dayjs(startDate).format('DD/MM/YYYY') : 'Pending'}</div>
            )}
            {startDate && (
              <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>
                {dayjs(startDate).format('hh:mm a')}
              </div>
            )}
          </div>
        ),
        status: s2,
      },
      {
        title: (
          <span style={{ fontWeight: compDate && !isCurClosed ? 800 : 600, color: compDate ? 'var(--maint-success-fg)' : undefined, fontSize: 12 }}>
            4. Work Completed
          </span>
        ),
        description: (
          <div style={{ fontSize: 11, color: 'var(--theme-text-secondary)', marginTop: 2 }}>
            {compDate ? (
              <>
                <Tag color="green" style={{ fontSize: 10, margin: '2px 0', padding: '0 6px', lineHeight: '18px', fontWeight: 700 }}>
                  {formatDuration(timingMetrics.netRepairMinutes)} net
                </Tag>
                <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>
                  {dayjs(compDate).format('DD/MM, hh:mm a')}
                </div>
              </>
            ) : (
              <div>{isCurProgress ? 'In Work' : 'Pending'}</div>
            )}
          </div>
        ),
        status: s3,
      },
      {
        title: (
          <span
            style={{
              fontWeight: isCurReview || isCurRejected ? 800 : 600,
              color: isCurRejected ? 'var(--maint-danger-fg)' : (isCurReview ? '#7c3aed' : undefined),
              fontSize: 12,
            }}
          >
            {isCurRejected ? '5. Rejected' : '5. Verification'}
          </span>
        ),
        description: (
          <div style={{ fontSize: 11, marginTop: 2 }}>
            {isCurRejected ? (
              <Tag color="error" style={{ fontWeight: 800, margin: 0 }}>Returned for Rework</Tag>
            ) : isCurReview ? (
              <Tag color="purple" style={{ fontWeight: 700, margin: 0 }}>Awaiting Sign-off</Tag>
            ) : (
              <div style={{ color: 'var(--theme-text-secondary)' }}>
                {['VERIFIED', 'CLOSED', 'COMPLETED'].includes(cur) ? 'Checked' : 'Queued'}
              </div>
            )}
          </div>
        ),
        status: s4,
      },
      {
        title: (
          <span style={{ fontWeight: isCurVerified ? 800 : 600, color: isCurVerified ? 'var(--maint-success-fg)' : undefined, fontSize: 12 }}>
            6. Verified
          </span>
        ),
        description: (
          <div style={{ fontSize: 11, color: 'var(--theme-text-secondary)', marginTop: 2 }}>
            {verDate ? (
              <>
                <Tag color="geekblue" style={{ fontSize: 10, margin: '2px 0', padding: '0 6px', lineHeight: '18px', fontWeight: 700 }}>
                  Verified
                </Tag>
                <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>
                  {dayjs(verDate).format('DD/MM, hh:mm a')}
                </div>
              </>
            ) : (
              <div>Pending</div>
            )}
          </div>
        ),
        status: s5,
      },
      {
        title: (
          <span style={{ fontWeight: isCurClosed ? 800 : 600, color: isCurClosed ? 'var(--maint-success-fg)' : undefined, fontSize: 12 }}>
            7. Closed
          </span>
        ),
        description: (
          <div style={{ fontSize: 11, color: 'var(--theme-text-secondary)', marginTop: 2 }}>
            {closeDate ? (
              <>
                <Tag color="success" style={{ fontSize: 10, margin: '2px 0', padding: '0 6px', lineHeight: '18px', fontWeight: 700 }}>
                  Closed &amp; Archived
                </Tag>
                <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>
                  {dayjs(closeDate).format('DD/MM, hh:mm a')}
                </div>
              </>
            ) : (
              <div>Open</div>
            )}
          </div>
        ),
        status: s6,
      },
    ];
  }, [activeCard, cardTechnicians, currentStatus, timingMetrics, liveWorkingDuration]);

  const activeStepIndex = useMemo(() => {
    const cur = currentStatus;
    if (cur === 'OPEN') return 0;
    if (cur === 'ASSIGNED') return 1;
    if (['IN_PROGRESS', 'WAITING_FOR_PARTS', 'ON_HOLD'].includes(cur)) return 2;
    if (cur === 'PENDING_VERIFICATION' || cur === 'REJECTED') return 4;
    if (cur === 'VERIFIED') return 5;
    if (['CLOSED', 'COMPLETED'].includes(cur)) return 6;
    return 0;
  }, [currentStatus]);

  // Open WhatsApp Share Dialog with pre-composed message
  const handleOpenWhatsApp = useCallback(() => {
    if (!activeCard) return;
    const shareData: JobCardShareData = {
      jobCardNo,
      currentStatus,
      priority: activeCard.priority || (machine.criticality === 'CRITICAL' ? 'HIGH' : 'MEDIUM'),
      complaint: activeCard.complaint || complaint,
      reportedByName: uName(activeCard.requestedByUser || activeCard.reportedBy),
      requestedAt: activeCard.requestedAt || activeCard.createdAt,
      startedAt: activeCard.startedAt,
      completedAt: activeCard.completedAt,
      closedAt: activeCard.closedAt,
      machine: {
        name: machineName,
        code: machineCode,
        criticality: machine.criticality,
        location: machine.location || 'Factory Floor',
      },
      division: { name: divisionName },
      section: { name: sectionName },
      department: { name: departmentName },
      team: { name: activeCard.team?.name },
      technicians: cardTechnicians.map((t) => ({ name: techLabel(t) })),
      diagnosis: activeCard.diagnosis || closeDiagnosis,
      correctiveAction: activeCard.correctiveAction || closeCorrectiveAction,
      preventiveAction: activeCard.preventiveAction || closePreventiveAction,
      timings: timingMetrics,
      parts: cardParts.map((p: any) => ({
        partName: p.partName || p.name || p.item?.name || p.item?.itemName || 'Part',
        partCode: p.partCode || p.code || p.item?.itemCode || p.item?.code || '',
        quantity: p.quantity,
        uom: partUnitText(p),
      })),
    };

    const text = buildJobCardWhatsAppMessage(shareData);
    setWhatsappText(text);
    setWhatsappModalOpen(true);
  }, [
    activeCard,
    jobCardNo,
    currentStatus,
    machineName,
    machineCode,
    machine.criticality,
    machine.location,
    divisionName,
    sectionName,
    departmentName,
    cardTechnicians,
    cardParts,
    timingMetrics,
    closeDiagnosis,
    closeCorrectiveAction,
    closePreventiveAction,
    complaint,
  ]);

  // Mode header definitions
  const modeConfig = {
    start: {
      title: 'Start Maintenance Job Card',
      sub: 'Assign technicians, safety checks & initial shop-floor notes',
      icon: <PlayCircleOutlined />,
      iconClass: 'erp-jc-header-icon',
      btnText: 'Start Job Now',
      btnColor: '#2563eb',
    },
    close: {
      title: 'Close Maintenance Job Card',
      sub: 'Record diagnosis, corrective action taken & complete ticket',
      icon: <CheckCircleOutlined />,
      iconClass: 'erp-jc-header-icon erp-jc-header-icon--success',
      btnText: isMobile ? 'Complete & Close' : 'Complete & Close Job',
      btnColor: '#059669',
    },
    parts: {
      title: 'Waiting for Parts / Hold',
      sub: 'Pause active work and record missing spare part requirement',
      icon: <StopOutlined />,
      iconClass: 'erp-jc-header-icon erp-jc-header-icon--warning',
      btnText: isMobile ? 'Put on Hold' : 'Put on Hold (Waiting for Parts)',
      btnColor: '#d97706',
    },
    review: {
      title: 'Supervisor Review & Verification',
      sub: 'Inspect technician diagnosis & approve or return for rework',
      icon: <AuditOutlined />,
      iconClass: 'erp-jc-header-icon erp-jc-header-icon--purple',
      btnText: reviewAction === 'verify' ? (isMobile ? 'Approve Job' : 'Approve & Verify Job') : (isMobile ? 'Return Job' : 'Return to Technician'),
      btnColor: reviewAction === 'verify' ? '#059669' : '#dc2626',
    },
    rework: {
      title: 'Rework & Resubmit Job Card',
      sub: `Ticket #${jobCardNo} — Address supervisor rejection notes, update repair actions & resubmit`,
      icon: <RollbackOutlined />,
      iconClass: 'erp-jc-header-icon erp-jc-header-icon--red',
      btnText: isMobile ? 'Resubmit Job' : 'Confirm & Resubmit for Review',
      btnColor: '#ef4444',
    },
    view: {
      title: 'Job Card 360° Comprehensive Inspection',
      sub: `Ticket #${jobCardNo} — Full audit trail, machine profile & lifecycle tracking`,
      icon: <ToolOutlined />,
      iconClass: 'erp-jc-header-icon',
      btnText: 'Close View',
      btnColor: '#3b82f6',
    },
  }[currentMode];

  // ── Form Validation ──────────────────────────────────────────────────────
  const isFormValid = useMemo(() => {
    if (!selectedCardId) return false;
    if (actionDateTimeError) return false;
    if (currentMode === 'start') {
      return selectedTechIds.length > 0 && startingNotes.trim().length > 0;
    }
    if (currentMode === 'close' || currentMode === 'rework') {
      return closeDiagnosis.trim().length > 0 && closeCorrectiveAction.trim().length > 0;
    }
    if (currentMode === 'parts') {
      return partName.trim().length > 0 && partQty > 0 && partsReason.trim().length > 0;
    }
    if (currentMode === 'review') {
      if (reviewAction === 'reject') {
        return rejectionReason.trim().length > 0;
      }
      return true;
    }
    return true;
  }, [
    currentMode,
    selectedCardId,
    actionDateTimeError,
    selectedTechIds,
    startingNotes,
    closeDiagnosis,
    closeCorrectiveAction,
    partName,
    partQty,
    partsReason,
    reviewAction,
    rejectionReason,
  ]);

  // ── Form Submission with 2027 Confirmation Dialogs ──────────────────────
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);

  const executeSubmission = async () => {
    if (!selectedCardId) return;
    setConfirmModalOpen(false);
    setSubmitting(true);
    console.log('[executeSubmission] Submitting mode:', currentMode, 'cardId:', selectedCardId);
    try {
      if (currentMode === 'start') {
        const { technicianIds, customTechnicianNames } = splitTechnicianSelection(selectedTechIds, knownTechnicians);
        await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/start`, {
          technicianIds,
          customTechnicianNames,
          remarks: startingNotes.trim(),
          startedAt: actionDateTime?.toISOString(),
        });
        message.success(`Job Card ${jobCardNo} started successfully!`);
        onSuccess('start', selectedCardId);
        onClose();
      } else if (currentMode === 'close') {
        const compiledParts: JobCardPartRequest[] = cardParts.map((p) => ({
          id: p.id && !String(p.id).startsWith('temp-') ? p.id : undefined,
          itemId: p.itemId || undefined,
          partName: p.partName || (p as any).name || 'Spare Part',
          partCode: p.partCode || (p as any).code || undefined,
          quantity: Number(p.quantity ?? (p as any).quantityConsumed ?? (p as any).quantityRequested ?? 1),
          uom: partUnitText(p),
          unitCost: p.unitCost !== undefined && p.unitCost !== null ? Number(p.unitCost) : undefined,
          totalCost:
            p.totalCost !== undefined && p.totalCost !== null
              ? Number(p.totalCost)
              : p.unitCost
              ? Number(p.unitCost) * Number(p.quantity || 1)
              : undefined,
          stockStatus: p.stockStatus || 'IN_STOCK',
          isProcurementHold: !!p.isProcurementHold,
          delayMinutes: p.delayMinutes || 0,
          remarks: p.remarks || undefined,
        }));

        const closePayload: JobCardCompletePayload = {
          diagnosis: closeDiagnosis.trim(),
          correctiveAction: closeCorrectiveAction.trim(),
          preventiveAction: closePreventiveAction.trim() || undefined,
          rootCauseCategoryId: closeRootCauseId || undefined,
          failureCategoryId: closeFailureId || undefined,
          remarks: closeRemarks.trim() || undefined,
          parts: compiledParts,
          completedAt: actionDateTime?.toISOString(),
        };

        const cost = await confirmJobCardCost(selectedCardId, jobCardNo, 'Close Job');
        if (!cost) return;
        await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/complete`, { ...closePayload, ...cost });
        message.success(`Job Card ${jobCardNo} completed! Transitioned to Pending Verification.`);
        onSuccess('close', selectedCardId);
        onClose();
      } else if (currentMode === 'rework') {
        const compiledParts: JobCardPartRequest[] = cardParts.map((p) => ({
          id: p.id && !String(p.id).startsWith('temp-') ? p.id : undefined,
          itemId: p.itemId || undefined,
          partName: p.partName || (p as any).name || 'Spare Part',
          partCode: p.partCode || (p as any).code || undefined,
          quantity: Number(p.quantity ?? (p as any).quantityConsumed ?? (p as any).quantityRequested ?? 1),
          uom: partUnitText(p),
          unitCost: p.unitCost !== undefined && p.unitCost !== null ? Number(p.unitCost) : undefined,
          totalCost:
            p.totalCost !== undefined && p.totalCost !== null
              ? Number(p.totalCost)
              : p.unitCost
              ? Number(p.unitCost) * Number(p.quantity || 1)
              : undefined,
          stockStatus: p.stockStatus || 'IN_STOCK',
          isProcurementHold: !!p.isProcurementHold,
          delayMinutes: p.delayMinutes || 0,
          remarks: p.remarks || undefined,
        }));

        const reworkCost = await confirmJobCardCost(selectedCardId, jobCardNo, 'Resubmit');
        if (!reworkCost) return;
        await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/submit-for-verification`, {
          ...reworkCost,
          diagnosis: closeDiagnosis.trim(),
          correctiveAction: closeCorrectiveAction.trim(),
          preventiveAction: closePreventiveAction.trim() || undefined,
          rootCauseCategoryId: closeRootCauseId || undefined,
          failureCategoryId: closeFailureId || undefined,
          remarks: reworkNotes.trim() || 'Rework completed by technician and resubmitted for verification.',
          parts: compiledParts,
          completedAt: actionDateTime?.toISOString(),
        });
        message.success(`Job Card ${jobCardNo} reworked & resubmitted for supervisor verification!`);
        onSuccess('rework', selectedCardId);
        onClose();
      } else if (currentMode === 'parts') {
        const formattedRemarks = `Waiting for Spare Part: ${partName.trim()}${partCode.trim() ? ` [${partCode.trim()}]` : ''} - Qty: ${partQty} ${partUom}. Reason: ${partsReason.trim()}`;
        await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/waiting-for-parts`, {
          remarks: formattedRemarks,
        });
        try {
          await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/parts`, {
            partName: partName.trim(),
            partCode: partCode.trim() || undefined,
            quantity: partQty,
            uom: partUom,
            remarks: `Awaiting spare part - ${partsReason.trim()}`,
          });
        } catch {
          // non-blocking
        }
        message.warning(`Job Card ${jobCardNo} status set to WAITING FOR PARTS.`);
        onSuccess('parts', selectedCardId);
        onClose();
      } else if (currentMode === 'review') {
        if (reviewAction === 'verify') {
          const reviewCost = await confirmJobCardCost(selectedCardId, jobCardNo, 'Approve and Close');
          if (!reviewCost) return;
          await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/verify`, {
            ...reviewCost,
            remarks: reviewRemarks.trim() || 'Verified and approved by supervisor.',
            actionAt: actionDateTime?.toISOString(),
          });
          message.success(`Job Card ${jobCardNo} verified and approved!`);
          onSuccess('verify', selectedCardId);
          onClose();
        } else {
          await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/reject`, {
            reason: rejectionReason.trim(),
            actionAt: actionDateTime?.toISOString(),
          });
          message.info(`Job Card ${jobCardNo} returned to technician for rework.`);
          onSuccess('reject', selectedCardId);
          onClose();
        }
      } else if (currentMode === 'view') {
        onClose();
      }
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDialogConfig = useMemo(() => {
    let confirmTitle = 'Confirm Action';
    let confirmPrompt = `Are you sure you want to proceed with Job Card #${jobCardNo}?`;
    let okText = 'Yes, Proceed';
    let okColor = '#2563eb';

    if (currentMode === 'start') {
      confirmTitle = `Start Job Card #${jobCardNo}?`;
      confirmPrompt = `Are you sure you want to start Job Card #${jobCardNo}? Technicians will be assigned and the ticket will transition to IN PROGRESS.`;
      okText = 'Yes, Start Job';
      okColor = '#2563eb';
    } else if (currentMode === 'close') {
      confirmTitle = `Complete & Close Job Card #${jobCardNo}?`;
      confirmPrompt = `Are you sure you want to record repair completion? The job card will be submitted to the supervisor for verification.`;
      okText = 'Yes, Complete Job';
      okColor = '#059669';
    } else if (currentMode === 'rework') {
      confirmTitle = `Resubmit Job Card #${jobCardNo} for Review?`;
      confirmPrompt = `Are you sure you want to resubmit Job Card #${jobCardNo} with updated rework notes and corrective actions?`;
      okText = 'Yes, Resubmit for Review';
      okColor = '#ef4444';
    } else if (currentMode === 'parts') {
      confirmTitle = `Put Job Card #${jobCardNo} on Hold?`;
      confirmPrompt = `Are you sure you want to pause active repair and mark this job as WAITING FOR PARTS for "${partName}"?`;
      okText = 'Yes, Put on Hold';
      okColor = '#d97706';
    } else if (currentMode === 'review') {
      if (reviewAction === 'verify') {
        confirmTitle = `Approve & Verify Job Card #${jobCardNo}?`;
        confirmPrompt = `Are you sure you want to verify and close this job card? The machine downtime will be recorded as resolved.`;
        okText = 'Yes, Approve & Verify';
        okColor = '#059669';
      } else {
        confirmTitle = `Return Job Card #${jobCardNo} for Rework?`;
        confirmPrompt = `Are you sure you want to return Job Card #${jobCardNo} to the technician? Reason: "${rejectionReason.trim()}".`;
        okText = 'Yes, Return for Rework';
        okColor = '#dc2626';
      }
    }

    return { confirmTitle, confirmPrompt, okText, okColor };
  }, [currentMode, jobCardNo, partName, reviewAction, rejectionReason]);

  const handleSubmit = () => {
    if (!selectedCardId) return;
    if (currentMode === 'view') {
      onClose();
      return;
    }
    setConfirmModalOpen(true);
  };

  // Minimize docks the window in the shared bottom-right dock, like the Engineering Sheet windows.
  useModalDock(open && isMinimized, `Job Card #${jobCardNo} · ${modeConfig.title}`, () => setIsMinimized(false), () => {
    setIsMinimized(false);
    requestClose();
  });

  if (!open) return null;

  return (
    <>
      {/* Main Draggable & Resizable Window Modal */}
      {closeFormGuard}
      <Modal
        wrapClassName={`erp-draggable-modal-wrap erp-jc-modal-wrap jc-sheet erp-jc-bezel ${isMobile ? 'erp-jc-mobile-view erp-jc-bezel--fixed' : 'erp-jc-bezel--flow'} ${isMaximized ? 'erp-jc-modal-maximized' : ''}`}
        rootClassName={isMobile ? 'erp-jc-mobile-root' : undefined}
        className={isMaximized && !isMobile ? 'erp-jc-modal-maximized' : customSize && !isMobile ? 'erp-jc-modal-custom-size' : undefined}
        open={open && !isMinimized}
        closable={false}
        onCancel={requestClose}
        maskClosable={false}
        footer={null}
        zIndex={1250}
        width={isMobile ? '100vw' : isMaximized ? 'calc(100vw - 24px)' : (customSize ? `${customSize.width}px` : '100%')}
        styles={
          isMobile
            ? {
                wrapper: frameVars,
                content: {
                  height: '100dvh',
                  maxHeight: '100dvh',
                  display: 'flex',
                  flexDirection: 'column',
                  padding: 0,
                  borderRadius: 0,
                  overflow: 'hidden',
                },
                body: {
                  flex: '1 1 0%',
                  height: '100dvh',
                  minHeight: '100dvh',
                  maxHeight: '100dvh',
                  display: 'flex',
                  flexDirection: 'column',
                  padding: 0,
                  overflow: 'hidden',
                },
              }
            : { wrapper: frameVars }
        }
        style={
          isMobile
            ? {
                position: 'fixed',
                inset: 0,
                margin: 0,
                padding: 0,
                width: '100vw',
                maxWidth: '100vw',
                height: '100dvh',
                maxHeight: '100dvh',
              }
            : isMaximized
            ? { top: 12, padding: 0, marginInline: 'auto', maxWidth: 'calc(100vw - 24px)' }
            : {
                top: 14,
                transform: `translate(${modalPos.x}px, ${modalPos.y}px)`,
                maxWidth: customSize ? `${customSize.width}px` : '100%',
                width: customSize ? `${customSize.width}px` : undefined,
              }
        }
      >
        <div
          ref={modalContainerRef}
          className="erp-jc-modal-root-container"
          style={{
            display: 'flex',
            flexDirection: 'column',
            height: isMobile ? '100dvh' : isMaximized ? MAXIMIZED_SHEET_HEIGHT : (customSize ? `${customSize.height}px` : 'calc(86vh)'),
            maxHeight: isMobile ? '100dvh' : isMaximized ? MAXIMIZED_SHEET_HEIGHT : (customSize ? `${customSize.height}px` : '820px'),
            minHeight: isMobile ? '100dvh' : undefined,
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          {/* Draggable Header Bar */}
          <div className="erp-jc-modal-header" onMouseDown={isMobile ? undefined : handleDragStart}>
            <div className="erp-jc-header-title-group">
              <div className={modeConfig.iconClass}>{modeConfig.icon}</div>
              <div className="erp-jc-header-title-text">
                <h4>{modeConfig.title}</h4>
                <span>{modeConfig.sub}</span>
              </div>
            </div>

            {/* Window Controls */}
            <div className="erp-jc-header-ctrl-group" onMouseDown={(e) => e.stopPropagation()}>
              {/* WhatsApp Share Quick Button in Header */}
              <Tooltip title={isMobile ? '' : 'Share Job Card summary on WhatsApp'}>
                <button
                  type="button"
                  className="erp-jc-header-ctrl-btn"
                  onClick={handleOpenWhatsApp}
                  style={{
                    padding: isMobile ? '0 9px' : '0 12px',
                    gap: 5,
                    background: '#25D366',
                    color: '#ffffff',
                    border: '1px solid #1ebd59',
                    fontWeight: 700,
                  }}
                >
                  <WhatsAppOutlined style={{ fontSize: 14 }} />
                  <span style={{ fontSize: 11, fontWeight: 700 }}>{isMobile ? 'Share' : 'WhatsApp Share'}</span>
                </button>
              </Tooltip>

              {!isMobile && !(currentMode === 'view' && viewLayout === 'detail') && (
                <Tooltip title={showPreviewPane ? 'Hide Live Detail Sheet' : 'Show Live Detail Sheet'}>
                  <button
                    type="button"
                    className="erp-jc-header-ctrl-btn"
                    onClick={() => setShowPreviewPane((v) => !v)}
                    style={{
                      padding: '0 10px',
                      gap: 6,
                      background: showPreviewPane ? 'rgba(37, 99, 235, 0.35)' : 'rgba(255, 255, 255, 0.1)',
                    }}
                  >
                    {showPreviewPane ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    <span style={{ fontSize: 11, fontWeight: 600 }}>
                      {showPreviewPane ? 'Hide Detail Sheet' : 'Show Detail Sheet'}
                    </span>
                  </button>
                </Tooltip>
              )}

              <Tooltip title={isMobile ? '' : 'Minimize'}>
                <button
                  type="button"
                  className="erp-jc-header-ctrl-btn"
                  onClick={() => setIsMinimized(true)}
                  aria-label="Minimize"
                >
                  <MinusOutlined />
                </button>
              </Tooltip>

              {!isMobile && (
                <Tooltip title={isMaximized ? 'Restore' : 'Maximize'}>
                  <button
                    type="button"
                    className="erp-jc-header-ctrl-btn"
                    onClick={() => setIsMaximized((v) => !v)}
                    aria-label={isMaximized ? 'Restore' : 'Maximize'}
                  >
                    <MaximizeGlyph maximized={isMaximized} />
                  </button>
                </Tooltip>
              )}

              <Tooltip title={isMobile ? '' : 'Close'}>
                <button
                  type="button"
                  className="erp-jc-header-ctrl-btn erp-jc-header-ctrl-btn--close"
                  onClick={requestClose}
                  aria-label="Close"
                >
                  <CloseOutlined />
                </button>
              </Tooltip>
            </div>
          </div>

          {/* Mobile Tab Switcher (Shown in Action Modes; Hidden in Full 360° View Mode) */}
          {!(currentMode === 'view' && viewLayout === 'detail') && (
            <div
              className="erp-jc-mobile-tabs"
              style={{
                padding: '6px 12px',
                background: 'var(--theme-surface-alt, #0f172a)',
                borderBottom: '1px solid var(--theme-border, #1e293b)',
                display: isMobile ? 'block' : 'none',
                flexShrink: 0,
              }}
            >
              <Segmented
                block
                value={mobileTab}
                onChange={(val) => setMobileTab(val as 'form' | 'preview')}
                options={[
                  { label: '📝 Action Form', value: 'form' },
                  { label: '📋 Live Detail Sheet', value: 'preview' },
                ]}
              />
            </div>
          )}

          {/* Body Container (Two-Pane or Full Detail View) */}
          <div
            className="erp-jc-body-container"
            style={{
              flex: isMobile ? '1 1 0%' : '1 1 auto',
              minHeight: 0,
              height: isMobile
                ? 'auto'
                : isMaximized
                ? `calc(${MAXIMIZED_SHEET_HEIGHT} - 120px)`
                : (customSize ? `calc(${customSize.height}px - 120px)` : 'calc(86vh - 120px)'),
              maxHeight: isMobile
                ? 'none'
                : isMaximized
                ? `calc(${MAXIMIZED_SHEET_HEIGHT} - 120px)`
                : (customSize ? `calc(${customSize.height}px - 120px)` : 'calc(86vh - 120px)'),
              display: 'flex',
              flexDirection: isMobile ? 'column' : 'row',
              overflow: 'hidden',
            }}
          >
            {currentMode === 'view' && viewLayout === 'detail' ? (
              <>
                <div
                  ref={detailPaneRef}
                  onScroll={handleDetailScroll}
                  className="erp-jc-detail-pane"
                >
                {loadingCardDetails && !activeCard ? (
                  <LoadingState title="Loading job card inspection details..." minHeight={280} />
                ) : (
                  <>
                    {/* ── 1. Modern 2027 Executive Hero Banner ── */}
                    <div className="erp-jc-view-hero">
                      <div className="erp-jc-view-hero-top">
                        <div className="erp-jc-view-hero-code">
                          <ToolOutlined style={{ color: 'var(--maint-info-fg)' }} />
                          <span>Job Card #{jobCardNo}</span>
                          {activeCard?.bookNumber && (
                            <Tag color="blue" style={{ fontWeight: 600, margin: 0 }}>
                              Book #: {activeCard.bookNumber}
                            </Tag>
                          )}
                          <StatusBadge status={currentStatus} />
                          {hasProcurementHold && (
                            <span
                              className="erp-pill-badge"
                              style={{
                                backgroundColor: 'rgba(245, 158, 11, 0.12)',
                                border: '1px solid rgba(245, 158, 11, 0.35)',
                                color: '#fbbf24',
                                fontWeight: 700,
                                fontSize: 11,
                                letterSpacing: '0.04em',
                                padding: '2px 9px',
                                borderRadius: 9999,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                              }}
                            >
                              <StopOutlined style={{ fontSize: 10, color: '#f59e0b' }} />
                              PROCUREMENT HOLD
                            </span>
                          )}
                          <StatusBadge status={priority} />
                          <Tag
                            color={
                              maintenanceType === 'BREAKDOWN'
                                ? 'red'
                                : maintenanceType === 'PREVENTIVE'
                                ? 'green'
                                : 'blue'
                            }
                            style={{ fontWeight: 700, margin: 0 }}
                          >
                            {label(maintenanceType)}
                          </Tag>
                        </div>

                        {/* Top Action Shortcut (if actionable) */}
                        <div>
                          {['OPEN', 'ASSIGNED'].includes(currentStatus) && (
                            <Button
                              type="primary"
                              icon={<PlayCircleOutlined />}
                              style={{ backgroundColor: '#2563eb', borderColor: '#2563eb', color: '#ffffff', fontWeight: 700, height: 36 }}
                              onClick={() => setCurrentMode('start')}
                            >
                              Start Job Now &rarr;
                            </Button>
                          )}
                          {currentStatus === 'IN_PROGRESS' && (
                            <Button
                              type="primary"
                              icon={<CheckCircleOutlined />}
                              style={{ backgroundColor: '#059669', borderColor: '#059669', color: '#ffffff', fontWeight: 700, height: 36 }}
                              onClick={() => setCurrentMode('close')}
                            >
                              Close &amp; Complete Job &rarr;
                            </Button>
                          )}
                          {['WAITING_FOR_PARTS', 'ON_HOLD'].includes(currentStatus) && (
                            <Button
                              type="primary"
                              icon={<PlayCircleOutlined />}
                              style={{ backgroundColor: '#d97706', borderColor: '#d97706', color: '#ffffff', fontWeight: 700, height: 36 }}
                              onClick={async () => {
                                try {
                                  await apiService.post(`${JOB_CARD_BASE}/${selectedCardId}/resume`);
                                  message.success('Job resumed!');
                                  onSuccess('resume', selectedCardId);
                                  onClose();
                                } catch (err) {
                                  message.error(errorText(err));
                                }
                              }}
                            >
                              Resume Active Work
                            </Button>
                          )}
                          {currentStatus === 'PENDING_VERIFICATION' && (
                            <Button
                              type="primary"
                              icon={<AuditOutlined />}
                              style={{ backgroundColor: '#7c3aed', borderColor: '#7c3aed', color: '#ffffff', fontWeight: 700, height: 36 }}
                              onClick={() => setCurrentMode('review')}
                            >
                              Verify &amp; Approve Job &rarr;
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* Hierarchy Breadcrumb Strip */}
                      <div className="erp-jc-view-hero-meta">
                        <span><strong>Company:</strong> {companyName(activeCard?.company)}</span>
                        <span>&bull;</span>
                        <span><strong>Division:</strong> {activeCard?.division?.name || machine.division?.name || '—'}</span>
                        <span>&bull;</span>
                        <span><strong>Section:</strong> {activeCard?.section?.name || machine.section?.name || '—'}</span>
                        <span>&bull;</span>
                        <span><strong>Dept:</strong> {machine.department?.name || activeCard?.assignedDepartment?.name || '—'}</span>
                        <span>&bull;</span>
                        <span><strong>Team:</strong> {activeCard?.team?.name || '—'}</span>
                      </div>
                    </div>

                    {/* ── 2. Linear Workflow Stepper (Streamlined in Glass Card) ── */}
                    <div className="erp-jc-view-card">
                      <div className="erp-jc-view-card-header">
                        <Space>
                          <HistoryOutlined style={{ color: 'var(--maint-info-fg)' }} />
                          <span>Workflow Lifecycle Progress</span>
                        </Space>
                        <Tag color="geekblue" style={{ margin: 0, fontWeight: 700 }}>
                          {NEXT_ACTION_LABEL[currentStatus] || 'No pending action'}
                        </Tag>
                      </div>
                      <div className="erp-jc-stepper-scroll">
                        <Steps
                          size="small"
                          current={activeStepIndex}
                          items={sevenSteps}
                        />
                        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--theme-text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                          <span>
                            Current Stage: <strong style={{ color: 'var(--theme-text)' }}>{label(currentStatus)}</strong> — {STATUS_DESCRIPTION[currentStatus]}
                          </span>
                          {currentStatus === 'IN_PROGRESS' && (
                            <span style={{ color: 'var(--maint-danger-fg)', fontWeight: 800, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <span className="erp-jc-live-dot" /> Live Active Repair Duration: {liveWorkingDuration}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* ── 3. Fluid Key-Value Inspection Sheet (Side-by-Side) ── */}
                    <Row gutter={[16, 16]}>
                      {/* Left Column: Target Asset & Technical Fault Dossier */}
                      <Col xs={24} lg={12}>
                        <div className="erp-jc-view-card">
                          <div className="erp-jc-view-card-header">
                            <Space>
                              <ToolOutlined style={{ color: '#06b6d4' }} />
                              <span>Target Asset &amp; Hierarchy Specifications</span>
                            </Space>
                            <Tag color={machine.criticality === 'CRITICAL' ? 'red' : 'blue'} style={{ margin: 0, fontWeight: 700 }}>
                              {label(machine.criticality || 'MEDIUM')}
                            </Tag>
                          </div>

                          <div className="erp-jc-view-kv-list">
                            {/* 1. Division */}
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Division:</span>
                              <span className="erp-jc-view-kv-val">{divisionName}</span>
                            </div>
                            {/* 2. Department */}
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Department:</span>
                              <span className="erp-jc-view-kv-val">{departmentName}</span>
                            </div>
                            {/* 3. Machine Asset */}
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Machine Asset:</span>
                              <span className="erp-jc-view-kv-val">
                                <strong style={{ color: 'var(--maint-info-fg)' }}>{machineName}</strong>
                                <Tag style={{ marginLeft: 6 }}>{machineCode}</Tag>
                              </span>
                            </div>
                            {/* 4. Location */}
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Location:</span>
                              <span className="erp-jc-view-kv-val">
                                {machine.location || 'Factory Floor'} &bull; {sectionName}
                              </span>
                            </div>
                            {/* 5. Maintenance Team */}
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Maintenance Team:</span>
                              <span className="erp-jc-view-kv-val">
                                {activeCard?.team?.name ? `${activeCard.team.name}${activeCard.team.code ? ` (${activeCard.team.code})` : ''}` : '—'}
                              </span>
                            </div>
                            {/* 6. Asset Criticality */}
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Asset Criticality:</span>
                              <span className="erp-jc-view-kv-val">
                                <Tag color={machine.criticality === 'CRITICAL' ? 'red' : 'blue'}>
                                  {label(machine.criticality || 'MEDIUM')}
                                </Tag>
                              </span>
                            </div>
                          </div>

                          {/* Complaint Callout Box */}
                          <div style={{ marginTop: 4 }}>
                            <div className="erp-jc-view-complaint-box">
                              <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--maint-danger-fg)', marginBottom: 4 }}>
                                Reported Fault &amp; Initial Complaint
                              </div>
                              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text)', marginBottom: 6 }}>
                                "{activeCard?.complaint || complaint}"
                              </div>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: 12, color: 'var(--theme-text-muted)' }}>
                                <span>Reported by: <strong style={{ color: 'var(--theme-text)' }}>{uName(activeCard?.requestedByUser)}</strong></span>
                                <span>&bull;</span>
                                <span>Category: <strong style={{ color: 'var(--theme-text)' }}>{activeCard?.complaintCategory?.name || '—'}</strong></span>
                                <span>&bull;</span>
                                <span>Root Cause: <strong style={{ color: 'var(--theme-text)' }}>{activeCard?.rootCauseCategory?.name || '—'}</strong></span>
                                <span>&bull;</span>
                                <span>Failure: <strong style={{ color: 'var(--theme-text)' }}>{activeCard?.failureCategory?.name || '—'}</strong></span>
                              </div>
                              {activeCard?.description && (
                                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--theme-text-secondary)' }}>
                                  {activeCard.description}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Technical Diagnostics (If available) */}
                          {(activeCard?.diagnosis || activeCard?.correctiveAction || activeCard?.preventiveAction) && (
                            <div style={{ marginTop: 4 }}>
                              <div className="erp-jc-view-solution-box">
                                {activeCard?.diagnosis && (
                                  <div style={{ marginBottom: 6 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#059669', textTransform: 'uppercase' }}>Diagnosis / Root Cause:</div>
                                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--theme-text)' }}>{activeCard.diagnosis}</div>
                                  </div>
                                )}
                                {activeCard?.correctiveAction && (
                                  <div style={{ marginBottom: 6 }}>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#059669', textTransform: 'uppercase' }}>Corrective Action Taken:</div>
                                    <div style={{ fontSize: 13, color: 'var(--theme-text)' }}>{activeCard.correctiveAction}</div>
                                  </div>
                                )}
                                {activeCard?.preventiveAction && (
                                  <div>
                                    <div style={{ fontSize: 11, fontWeight: 700, color: '#059669', textTransform: 'uppercase' }}>Preventive Recommendation:</div>
                                    <div style={{ fontSize: 12, color: 'var(--theme-text-secondary)' }}>{activeCard.preventiveAction}</div>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </Col>

                      {/* Right Column: Milestones & Actor Trail & Timings */}
                      <Col xs={24} lg={12}>
                        <div className="erp-jc-view-card">
                          <div className="erp-jc-view-card-header">
                            <Space>
                              <ClockCircleOutlined style={{ color: 'var(--maint-success-fg)' }} />
                              <span>Lifecycle Milestones &amp; Responsibilities Trail</span>
                            </Space>
                          </div>

                          <div className="erp-jc-view-kv-list">
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Requested (Logged):</span>
                              <span className="erp-jc-view-kv-val">
                                {fmtDt(activeCard?.requestedAt)}
                                <Tag color="default" style={{ marginLeft: 6 }}>by {uName(activeCard?.requestedByUser)}</Tag>
                              </span>
                            </div>
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Assigned Technicians:</span>
                              <span className="erp-jc-view-kv-val">
                                {cardTechnicians.length ? (
                                  cardTechnicians.map((t: any) => (
                                    <Tag key={t.id} color="blue" style={{ margin: '0 0 0 4px' }}>
                                      {techLabel(t)}
                                    </Tag>
                                  ))
                                ) : (
                                  <span style={{ color: 'var(--theme-text-muted)' }}>Unassigned</span>
                                )}
                              </span>
                            </div>
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Started Work:</span>
                              <span className="erp-jc-view-kv-val">
                                {fmtDt(activeCard?.startedAt)}
                                {activeCard?.startedByUser && (
                                  <Tag color="cyan" style={{ marginLeft: 6 }}>by {uName(activeCard.startedByUser)}</Tag>
                                )}
                              </span>
                            </div>
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Completed Work:</span>
                              <span className="erp-jc-view-kv-val">
                                {fmtDt(activeCard?.completedAt)}
                                {activeCard?.completedByUser && (
                                  <Tag color="green" style={{ marginLeft: 6 }}>by {uName(activeCard.completedByUser)}</Tag>
                                )}
                              </span>
                            </div>
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Verified By:</span>
                              <span className="erp-jc-view-kv-val">
                                {fmtDt(activeCard?.verifiedAt)}
                                {activeCard?.verifiedByUser && (
                                  <Tag color="purple" style={{ marginLeft: 6 }}>by {uName(activeCard.verifiedByUser)}</Tag>
                                )}
                              </span>
                            </div>
                            <div className="erp-jc-view-kv-row">
                              <span className="erp-jc-view-kv-label">Approved / Closed:</span>
                              <span className="erp-jc-view-kv-val">
                                {fmtDt(activeCard?.closedAt || activeCard?.approvedAt)}
                                {(activeCard?.closedByUser || activeCard?.approvedByUser) && (
                                  <Tag color="geekblue" style={{ marginLeft: 6 }}>by {uName(activeCard.closedByUser || activeCard.approvedByUser)}</Tag>
                                )}
                              </span>
                            </div>
                          </div>

                          {/* 6-Component Timing Breakdown Grid */}
                          <div style={{ marginTop: 8 }}>
                            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: 'var(--theme-text-muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <ClockCircleOutlined style={{ color: 'var(--maint-info-fg)' }} /> Lifecycle Timing Breakdown (6 Key Metrics)
                              <ShiftPlanHint machineId={activeCard?.machineId} style={{ marginInlineStart: 'auto' }} />
                            </div>
                            <div className="erp-jc-timing-grid" style={{ marginBottom: 0 }}>
                              <div className="erp-jc-timing-box erp-jc-timing-box--wait">
                                <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-info-fg)' }}>
                                  <ClockCircleOutlined />
                                  <span>1. Response Wait</span>
                                </div>
                                <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-info-fg)' }}>
                                  {formatDuration(timingMetrics.waitMinutes)}
                                </div>
                                <div className="erp-jc-timing-box-sub">Open &rarr; Start</div>
                              </div>
                              <div className="erp-jc-timing-box erp-jc-timing-box--gross">
                                <div className="erp-jc-timing-box-header" style={{ color: '#d97706' }}>
                                  <ToolOutlined />
                                  <span>2. Gross Repair</span>
                                </div>
                                <div className="erp-jc-timing-box-val" style={{ color: '#d97706' }}>
                                  {formatDuration(timingMetrics.grossRepairMinutes)}
                                </div>
                                <div className="erp-jc-timing-box-sub">Start &rarr; Close</div>
                              </div>
                              <div className="erp-jc-timing-box erp-jc-timing-box--hold">
                                <div className="erp-jc-timing-box-header" style={{ color: timingMetrics.partsHoldMinutes > 0 ? '#ef4444' : '#64748b' }}>
                                  <StopOutlined />
                                  <span>3. Parts Delay</span>
                                </div>
                                <div className="erp-jc-timing-box-val" style={{ color: timingMetrics.partsHoldMinutes > 0 ? '#ef4444' : '#64748b' }}>
                                  {formatDuration(timingMetrics.partsHoldMinutes)}
                                </div>
                                <div className="erp-jc-timing-box-sub">Procurement Hold</div>
                              </div>
                              <div className="erp-jc-timing-box erp-jc-timing-box--highlight">
                                <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-success-fg)' }}>
                                  <CheckCircleOutlined />
                                  <span>4. Net Labor</span>
                                </div>
                                <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-success-fg)' }}>
                                  {formatDuration(timingMetrics.netRepairMinutes)}
                                </div>
                                <div className="erp-jc-timing-box-sub">Gross &minus; Parts Hold</div>
                              </div>
                              <div className="erp-jc-timing-box erp-jc-timing-box--downtime">
                                <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-danger-fg)' }}>
                                  <WarningOutlined />
                                  <span>5. Total Downtime</span>
                                </div>
                                <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-danger-fg)' }}>
                                  {formatDuration(timingMetrics.totalDowntimeMinutes)}
                                </div>
                                <div className="erp-jc-timing-box-sub">Equipment Downtime</div>
                              </div>
                              <div className="erp-jc-timing-box erp-jc-timing-box--lifecycle">
                                <div className="erp-jc-timing-box-header" style={{ color: '#8b5cf6' }}>
                                  <HistoryOutlined />
                                  <span>6. Open &rarr; Close</span>
                                </div>
                                <div className="erp-jc-timing-box-val" style={{ color: '#8b5cf6' }}>
                                  {formatDuration(timingMetrics.openToCloseMinutes)}
                                </div>
                                <div className="erp-jc-timing-box-sub">Ticket Lifecycle</div>
                              </div>
                            </div>
                          </div>
                        </div>
                      </Col>
                    </Row>

                    {/* ── 4. Comprehensive 6-Tab History & Operations Dock ── */}
                    <div className="erp-jc-view-card">
                      <div className="erp-jc-view-card-header">
                        <Space>
                          <BuildOutlined style={{ color: '#8b5cf6' }} />
                          <span>Comprehensive Technical Logs &amp; Operations Audit Trail (6 Modules)</span>
                        </Space>
                      </div>

                      <Tabs
                            defaultActiveKey="timeline"
                            items={[
                              {
                                key: 'timeline',
                                label: (
                                  <Space>
                                    <HistoryOutlined />
                                    <span>Activity Timeline</span>
                                  </Space>
                                ),
                                children: (() => {
                                  const hist = (cardHistory || []).slice().sort((a: any, b: any) => new Date(a.changedAt).getTime() - new Date(b.changedAt).getTime());
                                  if (!hist.length) return <Empty description="No status history recorded yet" />;
                                  return (
                                    <div style={{ padding: '12px 6px' }}>
                                      <Timeline
                                        items={hist.map((h: any, i: number) => {
                                          const ts = h.changedAt ? new Date(h.changedAt).getTime() : null;
                                          const nextTs = i < hist.length - 1 ? (hist[i + 1].changedAt ? new Date(hist[i + 1].changedAt).getTime() : null) : null;
                                          const isLast = i === hist.length - 1;
                                          const terminal = ['APPROVED', 'CLOSED', 'REJECTED', 'CANCELLED'].includes(h.toStatus);
                                          const isActive = isLast && !terminal;
                                          const startTs = ts;
                                          const endTs = isActive ? Date.now() : nextTs;
                                          let dur = '';
                                          if (startTs !== null && endTs !== null && endTs >= startTs) {
                                            const mins = Math.round((endTs - startTs) / 60000);
                                            dur = formatDuration(mins);
                                          }
                                          return {
                                            color: h.toStatus === 'REJECTED' || h.toStatus === 'CANCELLED' ? 'red' : h.toStatus === 'APPROVED' ? 'green' : 'blue',
                                            children: (
                                              <div style={{ marginBottom: 12 }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 }}>
                                                  <Typography.Text strong style={{ color: 'var(--theme-text, #ffffff)' }}>
                                                    {label(h.fromStatus)} &rarr; {label(h.toStatus)}
                                                  </Typography.Text>
                                                  {isActive ? (
                                                    <Tag color="green" style={{ marginInlineEnd: 0 }}>Active (now)</Tag>
                                                  ) : dur ? (
                                                    <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>Duration: {dur}</Tag>
                                                  ) : null}
                                                </div>
                                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 4, fontSize: 12 }}>
                                                  <span>
                                                    <Typography.Text type="secondary">Start:</Typography.Text>{' '}
                                                    {h.changedAt ? dayjs(h.changedAt).format('DD/MM/YYYY, hh:mm:ss a') : '—'}
                                                  </span>
                                                  <span>
                                                    <Typography.Text type="secondary">End:</Typography.Text>{' '}
                                                    {isActive ? (
                                                      <Typography.Text strong style={{ color: 'var(--theme-text, #ffffff)' }}>Active (now)</Typography.Text>
                                                    ) : nextTs ? (
                                                      dayjs(nextTs).format('DD/MM/YYYY, hh:mm:ss a')
                                                    ) : terminal ? (
                                                      dayjs(h.changedAt).format('DD/MM/YYYY, hh:mm:ss a')
                                                    ) : '—'}
                                                  </span>
                                                  <span>
                                                    <Typography.Text type="secondary">Duration:</Typography.Text>{' '}
                                                    <Typography.Text strong style={{ color: 'var(--theme-text, #ffffff)' }}>{dur || '—'}</Typography.Text>
                                                  </span>
                                                </div>
                                                {h.remarks && (
                                                  <div style={{ marginTop: 4 }}>
                                                    <Typography.Text type="secondary" italic>Notes: {h.remarks}</Typography.Text>
                                                  </div>
                                                )}
                                                <div style={{ marginTop: 2 }}>
                                                  <Typography.Text type="secondary">by {uName(h.changedByUser || h.actor)}</Typography.Text>
                                                </div>
                                              </div>
                                            ),
                                          };
                                        })}
                                      />
                                    </div>
                                  );
                                })(),
                              },
                              {
                                key: 'parts',
                                label: (
                                  <Space>
                                    <BuildOutlined />
                                    <span>Parts &amp; Consumables ({cardParts.length})</span>
                                  </Space>
                                ),
                                children: (
                                  <div>
                                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                                      <Button
                                        size="small"
                                        type="link"
                                        style={{ fontSize: 11, color: 'var(--maint-info-fg)' }}
                                        onClick={() => setShowAddPartInline(!showAddPartInline)}
                                      >
                                        {showAddPartInline ? 'Hide Advanced Hierarchy Filters' : '🔍 Advanced Hierarchy Filters'}
                                      </Button>
                                    </div>
                                    {showAddPartInline && renderAddPartInlineForm()}
                                    {renderPartsRequestGrid()}
                                  </div>
                                ),
                              },
                              {
                                key: 'logs',
                                label: (
                                  <Space>
                                    <FileTextOutlined />
                                    <span>Work Logs ({cardLogs.length})</span>
                                  </Space>
                                ),
                                children: (
                                  <Table
                                    size="small"
                                    rowKey="id"
                                    pagination={false}
                                    dataSource={cardLogs}
                                    locale={{ emptyText: <Empty description="No work logs recorded" /> }}
                                    columns={[
                                      { title: 'Work Done', dataIndex: 'workDescription', key: 'work' },
                                      { title: 'Remarks', dataIndex: 'remarks', key: 'remarks', render: (v) => v || '—' },
                                      {
                                        title: 'Created At',
                                        dataIndex: 'createdAt',
                                        key: 'createdAt',
                                        width: 170,
                                        render: (v: string) => (v ? dayjs(v).format('DD/MM/YYYY, hh:mm a') : '—'),
                                      },
                                    ]}
                                  />
                                ),
                              },
                              {
                                key: 'attachments',
                                label: (
                                  <Space>
                                    <PaperClipOutlined />
                                    <span>Attachments ({cardAttachments.length})</span>
                                  </Space>
                                ),
                                children: (
                                  <Table
                                    size="small"
                                    rowKey="id"
                                    pagination={false}
                                    dataSource={cardAttachments}
                                    locale={{ emptyText: <Empty description="No attachments found" /> }}
                                    columns={[
                                      { title: 'File Name', dataIndex: 'fileName', key: 'file' },
                                      { title: 'Description', dataIndex: 'description', key: 'desc', render: (v) => v || '—' },
                                      {
                                        title: 'Uploaded At',
                                        dataIndex: 'createdAt',
                                        key: 'uploaded',
                                        width: 170,
                                        render: (v: string) => (v ? dayjs(v).format('DD/MM/YYYY, hh:mm a') : '—'),
                                      },
                                    ]}
                                  />
                                ),
                              },
                              {
                                key: 'technicians',
                                label: (
                                  <Space>
                                    <TeamOutlined />
                                    <span>Technicians ({cardTechnicians.length})</span>
                                  </Space>
                                ),
                                children: (
                                  <Table
                                    size="small"
                                    rowKey="id"
                                    pagination={false}
                                    dataSource={cardTechnicians}
                                    locale={{ emptyText: <Empty description="No technicians assigned yet" /> }}
                                    columns={[
                                      { title: 'Technician', render: (_: any, r: any) => techLabel(r) },
                                      {
                                        title: 'ERP User',
                                        render: (_: any, r: any) =>
                                          isExternalTechnicianRow(r) ? (
                                            <Tag color="gold">External Mechanic</Tag>
                                          ) : r.technicianUserId ? (
                                            <Tag color="green">Linked ({uName(r.technicianUser)})</Tag>
                                          ) : (
                                            <Tag color="default">Not Linked</Tag>
                                          ),
                                      },
                                      { title: 'Skill', render: (_: any, r: any) => r.technician?.skill || '—' },
                                      { title: 'Shift', render: (_: any, r: any) => r.technician?.shift || '—' },
                                      {
                                        title: 'Status',
                                        render: (_: any, r: any) =>
                                          r.technician?.status ? (
                                            <Tag color={r.technician.status === 'ACTIVE' ? 'green' : 'default'}>
                                              {r.technician.status}
                                            </Tag>
                                          ) : (
                                            '—'
                                          ),
                                      },
                                      {
                                        title: 'Role',
                                        dataIndex: 'role',
                                        render: (v: string) => (v ? <Tag color={v === 'PRIMARY' ? 'blue' : 'default'}>{v}</Tag> : '—'),
                                      },
                                      {
                                        title: 'Assigned At',
                                        dataIndex: 'assignedAt',
                                        render: (v: string) => (v ? dayjs(v).format('DD/MM/YYYY, hh:mm a') : '—'),
                                      },
                                      { title: 'Remarks', dataIndex: 'remarks', render: (v, r: any) => (isExternalTechnicianRow(r) ? 'External mechanic' : v || '—') },
                                    ]}
                                  />
                                ),
                              },
                              {
                                key: 'machine',
                                label: (
                                  <Space>
                                    <ToolOutlined />
                                    <span>Machine Profile &amp; Stats</span>
                                  </Space>
                                ),
                                children: (
                                  <div>
                                    <Descriptions size="small" column={{ xs: 1, sm: 2, lg: 3 }} style={{ marginBottom: 14 }}>
                                      <Descriptions.Item label="Machine Asset"><strong>{machineName}</strong></Descriptions.Item>
                                      <Descriptions.Item label="Machine Code"><code>{machineCode}</code></Descriptions.Item>
                                      <Descriptions.Item label="Criticality">
                                        <Tag color={machine.criticality === 'CRITICAL' ? 'red' : 'blue'}>
                                          {label(machine.criticality || 'MEDIUM')}
                                        </Tag>
                                      </Descriptions.Item>
                                      <Descriptions.Item label="Division">{divisionName}</Descriptions.Item>
                                      <Descriptions.Item label="Section">{sectionName}</Descriptions.Item>
                                      <Descriptions.Item label="Department">{departmentName}</Descriptions.Item>
                                      <Descriptions.Item label="Model">{machine.model || 'Standard Production Model'}</Descriptions.Item>
                                      <Descriptions.Item label="Serial No">{machine.serialNumber || '—'}</Descriptions.Item>
                                      <Descriptions.Item label="Location">{machine.location || 'Factory Floor'}</Descriptions.Item>
                                    </Descriptions>

                                    {machineStats && (
                                      <div
                                        style={{
                                          display: 'grid',
                                          gridTemplateColumns: 'repeat(4, 1fr)',
                                          gap: 8,
                                          marginBottom: 12,
                                        }}
                                      >
                                        <div style={{ background: 'var(--theme-surface-alt, #18223c)', padding: '8px 10px', borderRadius: 6, textAlign: 'center' }}>
                                          <div style={{ fontSize: 11, color: 'var(--theme-text-muted)' }}>Total Jobs</div>
                                          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--maint-info-fg)' }}>{machineStats.total || 0}</div>
                                        </div>
                                        <div style={{ background: 'var(--theme-surface-alt, #18223c)', padding: '8px 10px', borderRadius: 6, textAlign: 'center' }}>
                                          <div style={{ fontSize: 11, color: 'var(--theme-text-muted)' }}>Downtime</div>
                                          <div style={{ fontSize: 18, fontWeight: 700, color: '#f59e0b' }}>{machineStats.totalDowntimeMinutes || 0}m</div>
                                        </div>
                                        <div style={{ background: 'var(--theme-surface-alt, #18223c)', padding: '8px 10px', borderRadius: 6, textAlign: 'center' }}>
                                          <div style={{ fontSize: 11, color: 'var(--theme-text-muted)' }}>MTBF</div>
                                          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--maint-success-fg)' }}>{machineStats.mtbfHours || 0}h</div>
                                        </div>
                                        <div style={{ background: 'var(--theme-surface-alt, #18223c)', padding: '8px 10px', borderRadius: 6, textAlign: 'center' }}>
                                          <div style={{ fontSize: 11, color: 'var(--theme-text-muted)' }}>Breakdowns</div>
                                          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--maint-danger-fg)' }}>{machineStats.byType?.breakdown || 0}</div>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                ),
                              },
                            ]}
                          />
                        </div>
                      </>
                )}
                </div>

                {/* ── Dedicated Interactive Vertical Slider Rail for 360° Inspection Pane ── */}
                <div className="erp-jc-custom-slider-rail erp-jc-detail-slider-rail" style={{ height: '100%' }}>
                  <button
                    type="button"
                    className="erp-jc-slider-arrow-btn"
                    onClick={() => detailPaneRef.current?.scrollBy({ top: -200, behavior: 'smooth' })}
                    title="Slide Inspection Up"
                    aria-label="Slide Inspection Up"
                  >
                    ▲
                  </button>
                  <div
                    ref={detailSliderTrackRef}
                    className="erp-jc-slider-track"
                    onMouseDown={handleDetailSliderTrackMouseDown}
                    title="Click or drag blue slider to move 360 inspection view up and down"
                  >
                    <div
                      className="erp-jc-slider-thumb"
                      onMouseDown={handleDetailSliderThumbMouseDown}
                      style={{
                        height: '26%',
                        top: `${detailScrollProgress * 74}%`,
                      }}
                    >
                      <span className="erp-jc-slider-grip-line" />
                      <span className="erp-jc-slider-grip-line" />
                      <span className="erp-jc-slider-grip-line" />
                    </div>
                  </div>
                  <button
                    type="button"
                    className="erp-jc-slider-arrow-btn"
                    onClick={() => detailPaneRef.current?.scrollBy({ top: 200, behavior: 'smooth' })}
                    title="Slide Inspection Down"
                    aria-label="Slide Inspection Down"
                  >
                    ▼
                  </button>
                </div>
              </>
            ) : (
              <>
                {/* Left Form Pane */}
                {(!isMobile || mobileTab === 'form') && (
                  <div
                    ref={formPaneRef}
                    onScroll={handleFormScroll}
                    className={`erp-jc-form-pane ${isMobile && mobileTab !== 'form' ? 'erp-jc-mobile-hidden' : ''}`}
                    style={{
                      display: isMobile && mobileTab !== 'form' ? 'none' : 'block',
                      flex: isMobile ? '1 1 0%' : (showPreviewPane ? '1 1 58%' : '1 1 100%'),
                      height: isMobile ? '100%' : undefined,
                    }}
                  >

              {loadingCardDetails && !activeCard ? (
                <LoadingState title="Loading job card and asset history..." minHeight={240} />
              ) : (
                <>
                  {/* Section 1: Ticket Selection / Lock */}
                  <div className="erp-jc-form-section">
                    <div className="erp-jc-section-header">
                      <span className="erp-jc-section-badge">1</span>
                      <h5 className="erp-jc-section-title">Selected Job Card & Machine Asset</h5>
                    </div>

                    {/* If open cards dropdown is available and mode is start without fixed card */}
                    {currentMode === 'start' && !propCard && allOpenCards.length > 0 ? (
                      <div style={{ marginBottom: 12 }}>
                        <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                          Select Open Job Card <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                        </label>
                        <Select
                          showSearch
                          style={{ width: '100%' }}
                          className={completionClass(selectedCardId)}
                          placeholder="Search open tickets..."
                          value={selectedCardId || undefined}
                          onChange={(val) => {
                            setSelectedCardId(val);
                            const found = allOpenCards.find((c) => c.id === val);
                            if (found) setActiveCard(found);
                          }}
                          optionFilterProp="label"
                          options={allOpenCards.map((c) => {
                            const m = c.machine || {};
                            return {
                              value: c.id,
                              label: `${c.jobCardNo || c.id} — ${m.name || m.machineName || 'Asset'} (${m.machineCode || m.code || '—'}) — ${c.complaint || 'No complaint'}`,
                            };
                          })}
                        />
                      </div>
                    ) : (
                      <div
                        className="erp-jc-locked-ticket-box"
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                          padding: '10px 14px',
                          background: 'var(--theme-surface-alt, #18223c)',
                          borderRadius: 10,
                          border: '1px solid var(--theme-border, #2a385f)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                          <Space wrap size={6}>
                            <span style={{ fontWeight: 800, fontSize: 14, fontFamily: 'monospace', color: 'var(--theme-text, #ffffff)' }}>
                              {jobCardNo}
                            </span>
                            <StatusBadge status={currentStatus} />
                            <Tag
                              color={
                                priority === 'CRITICAL'
                                  ? '#dc2626'
                                  : priority === 'HIGH'
                                  ? '#f97316'
                                  : priority === 'MEDIUM'
                                  ? '#2563eb'
                                  : '#64748b'
                              }
                              style={{ margin: 0, fontWeight: 700, fontSize: 11 }}
                            >
                              {priority}
                            </Tag>
                          </Space>
                          <Tag icon={<LockOutlined />} color="default" style={{ margin: 0 }}>
                            LOCKED
                          </Tag>
                        </div>

                        <div className="erp-jc-locked-ticket-meta" style={{ fontSize: 12, fontWeight: 600, color: 'var(--theme-text-secondary, #64748b)' }}>
                          <BuildOutlined style={{ marginRight: 5, color: 'var(--maint-info-fg)' }} />
                          <strong style={{ color: 'var(--theme-text, #0f172a)' }}>{machineName}</strong> &bull; Code: <code>{machineCode}</code>
                          {divisionName && divisionName !== '—' ? ` • ${divisionName}` : ''}
                        </div>

                        {complaint && (
                          <div
                            className="erp-jc-locked-ticket-fault"
                            style={{
                              padding: '6px 10px',
                              borderRadius: 6,
                              background: 'rgba(239, 68, 68, 0.08)',
                              borderLeft: '3px solid #ef4444',
                              fontSize: 12,
                              color: 'var(--theme-text, #0f172a)',
                              lineHeight: 1.4,
                            }}
                          >
                            <strong style={{ color: '#ef4444' }}>Fault: </strong>
                            {complaint}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* ── MODE: START ── */}
                  {currentMode === 'start' && (
                    <>
                      {/* Ticket Waiting Time Strip */}
                      <div className="erp-jc-timing-strip">
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <ClockCircleOutlined style={{ fontSize: 18, color: timingMetrics.waitMinutes > 120 ? '#ef4444' : '#0284c7' }} />
                            <div>
                              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--theme-text, #ffffff)' }}>
                                Time Elapsed Since Opened: <span style={{ color: timingMetrics.waitMinutes > 120 ? '#f87171' : 'var(--maint-info-fg)', fontSize: 14 }}>{formatDuration(timingMetrics.waitMinutes)}</span>
                              </div>
                              <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)' }}>
                                Ticket Logged: {activeCard?.requestedAt ? dayjs(activeCard.requestedAt).format('DD MMM YYYY, hh:mm A') : '—'}
                              </div>
                              <ShiftPlanHint machineId={activeCard?.machineId} />
                            </div>
                          </div>
                          {timingMetrics.waitMinutes >= 120 ? (
                            <Tag color="error" style={{ margin: 0, fontWeight: 600 }}>
                              Delayed Response (&gt;2h)
                            </Tag>
                          ) : (
                            <Tag color="blue" style={{ margin: 0, fontWeight: 600 }}>
                              Ready to Start
                            </Tag>
                          )}
                        </div>
                      </div>

                      {/* Section 2: Technician Assignment */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header">
                          <span className="erp-jc-section-badge">2</span>
                          <h5 className="erp-jc-section-title">Work Start Time &amp; Technicians</h5>
                          <span style={{ marginLeft: 'auto', fontSize: 12, color: token.colorPrimary, fontWeight: 600 }}>
                            {selectedTechIds.length ? `${selectedTechIds.length} technician(s) selected` : 'Select at least one'}
                          </span>
                        </div>

                        <div className="jc-field-pair">
                          {renderActionDateTimeField('Work Started Date & Time')}
                          <div>

                            <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                              Select Technicians <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                            </label>
                            <Select
                              mode="tags"
                              showSearch
                              allowClear
                              style={{ width: '100%' }}
                              placeholder="Tick technician(s) or type an external mechanic name and press Enter"
                              className={completionClass(selectedTechIds)}
                              value={selectedTechIds}
                              onChange={(vals: string[]) => setTechnicianSelection(vals)}
                              tokenSeparators={[',']}
                              optionFilterProp="label"
                              maxTagCount="responsive"
                              classNames={{ popup: { root: 'erp-jc-select-dropdown' } }}
                              options={technicianOptions}
                              tagRender={(props) => {
                                const isCustom = !technicianIdSet.has(String(props.value));
                                return (
                                  <Tag
                                    closable={props.closable}
                                    onClose={props.onClose}
                                    onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                    color={isCustom ? 'gold' : 'blue'}
                                    icon={<UserOutlined />}
                                    style={{ marginInlineEnd: 4 }}
                                  >
                                    {isCustom ? `${props.value} · External` : technicianShortName(String(props.value))}
                                  </Tag>
                                );
                              }}
                              popupRender={(menu) => (
                                <>
                                  {menu}
                                  <div
                                    style={{
                                      display: 'flex',
                                      gap: 8,
                                      padding: '8px 8px 4px',
                                      marginTop: 4,
                                      borderTop: `1px solid ${token.colorBorderSecondary}`,
                                    }}
                                    onMouseDown={(e) => e.stopPropagation()}
                                  >
                                    <Input
                                      size="small"
                                      value={customTechDraft}
                                      maxLength={100}
                                      placeholder="Technician / external mechanic name"
                                      aria-label="Technician or external mechanic name"
                                      onChange={(e) => setCustomTechDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        e.stopPropagation();
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          addCustomTechnician();
                                        }
                                      }}
                                    />
                                    <Button
                                      size="small"
                                      type="primary"
                                      icon={<PlusOutlined />}
                                      disabled={!cleanTechnicianName(customTechDraft)}
                                      onClick={addCustomTechnician}
                                    >
                                      Add Technician / External Mechanic
                                    </Button>
                                  </div>
                                </>
                              )}
                            />
                            <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, marginTop: 4 }}>
                              Not in the list? Type the name and press Enter, or use Add Technician / External Mechanic at the bottom of the list.
                            </div>
                            {!selectedTechIds.length && (
                              <div style={{ color: 'var(--maint-danger-fg)', fontSize: 12, marginTop: 4 }}>
                                * Select or add at least one technician to start the job card.
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Section 3: Starting Remarks */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header">
                          <span className="erp-jc-section-badge">3</span>
                          <h5 className="erp-jc-section-title">Starting Remarks & Safety Observation</h5>
                        </div>

                        {/* Quick Chips */}
                        <div className="erp-jc-quick-chips-wrapper">
                          <div className="erp-jc-quick-chips-title">
                            <ThunderboltOutlined style={{ color: '#f59e0b' }} />
                            Quick Remarks Shortcuts:
                          </div>
                          <div className="erp-jc-chips-scroll">
                            {START_QUICK_CHIPS.map((chip, idx) => (
                              <div
                                key={idx}
                                className="erp-jc-quick-chip"
                                onClick={() =>
                                  setStartingNotes((prev) => (prev ? `${prev}\n${chip}` : chip))
                                }
                              >
                                {chip}
                              </div>
                            ))}
                          </div>
                        </div>

                        <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                          Starting Remarks / Notes <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                        </label>
                        <Input.TextArea
                          rows={3}
                          placeholder="Enter initial repair observations, safety checks, or technical notes..."
                          className={completionClass(startingNotes)}
                          value={startingNotes}
                          onChange={(e) => setStartingNotes(e.target.value)}
                        />
                        {!startingNotes.trim() && (
                          <div style={{ color: 'var(--maint-danger-fg)', fontSize: 12, marginTop: 4 }}>
                            * Starting remarks are required before starting the job card.
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {/* ── MODE: CLOSE ── */}
                  {currentMode === 'close' && (
                    <>
                      {/* 4-Component Timing Breakdown Strip */}
                      <ShiftPlanHint machineId={activeCard?.machineId} style={{ marginBottom: 8 }} />
                      <div className="erp-jc-timing-grid">
                        <div className="erp-jc-timing-box erp-jc-timing-box--wait">
                          <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-info-fg)' }}>
                            <ClockCircleOutlined />
                            <span>1. Response Wait</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-info-fg)' }}>{formatDuration(timingMetrics.waitMinutes)}</div>
                          <div className="erp-jc-timing-box-sub">Open &rarr; Start</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--gross">
                          <div className="erp-jc-timing-box-header" style={{ color: '#d97706' }}>
                            <ToolOutlined />
                            <span>2. Gross Repair</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: '#d97706' }}>{formatDuration(timingMetrics.grossRepairMinutes)}</div>
                          <div className="erp-jc-timing-box-sub">Total Clock Time</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--hold">
                          <div className="erp-jc-timing-box-header" style={{ color: timingMetrics.partsHoldMinutes > 0 ? '#ef4444' : '#64748b' }}>
                            <StopOutlined />
                            <span>3. Parts Delay</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: timingMetrics.partsHoldMinutes > 0 ? '#ef4444' : undefined }}>
                            {formatDuration(timingMetrics.partsHoldMinutes)}
                          </div>
                          <div className="erp-jc-timing-box-sub">Procurement Hold</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--highlight">
                          <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-success-fg)' }}>
                            <ThunderboltOutlined />
                            <span>4. Net Labor Time</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-success-fg)' }}>
                            {formatDuration(timingMetrics.netRepairMinutes)}
                          </div>
                          <div className="erp-jc-timing-box-sub">Gross &minus; Parts Hold</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--downtime">
                          <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-danger-fg)' }}>
                            <WarningOutlined />
                            <span>5. Total Downtime</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-danger-fg)' }}>
                            {formatDuration(timingMetrics.totalDowntimeMinutes)}
                          </div>
                          <div className="erp-jc-timing-box-sub">Equipment Downtime</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--lifecycle">
                          <div className="erp-jc-timing-box-header" style={{ color: '#8b5cf6' }}>
                            <HistoryOutlined />
                            <span>6. Open &rarr; Close</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: '#8b5cf6' }}>
                            {formatDuration(timingMetrics.openToCloseMinutes)}
                          </div>
                          <div className="erp-jc-timing-box-sub">Ticket Lifecycle</div>
                        </div>
                      </div>

                      {/* Section 2: Diagnosis & Corrective Action */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header">
                          <span className="erp-jc-section-badge">2</span>
                          <h5 className="erp-jc-section-title">Completion Time, Diagnosis &amp; Corrective Action</h5>
                        </div>

                        <JobCardTimeReference
                          openedAt={activeCard?.requestedAt || activeCard?.createdAt}
                          startedAt={activeCard?.startedAt}
                        />
                        {renderActionDateTimeField('Completion / Close Date & Time')}

                        <div className="jc-field-pair">
                          <div>
                            {/* Diagnosis Quick Chips */}
                            <div className="erp-jc-quick-chips-wrapper">
                              <div className="erp-jc-quick-chips-title">
                                <ThunderboltOutlined style={{ color: '#f59e0b' }} />
                                1-Tap Diagnosis Shortcuts:
                              </div>
                              <div className="erp-jc-chips-scroll">
                                {CLOSE_DIAGNOSIS_CHIPS.map((chip, idx) => (
                                  <div
                                    key={idx}
                                    className="erp-jc-quick-chip"
                                    onClick={() =>
                                      setCloseDiagnosis((prev) => (prev ? `${prev}; ${chip}` : chip))
                                    }
                                  >
                                    {chip}
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div style={{ marginBottom: 14 }}>
                              <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                                Diagnosis / Fault Identified <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                              </label>
                              <Input.TextArea
                                rows={3}
                                placeholder="Detail what was diagnosed, broken parts, electrical failure..."
                                className={completionClass(closeDiagnosis)}
                                value={closeDiagnosis}
                                onChange={(e) => setCloseDiagnosis(e.target.value)}
                              />
                            </div>

                          </div>
                          <div>
                            {/* Corrective Action Quick Chips */}
                            <div className="erp-jc-quick-chips-wrapper">
                              <div className="erp-jc-quick-chips-title">
                                <ThunderboltOutlined style={{ color: 'var(--maint-success-fg)' }} />
                                1-Tap Corrective Action Shortcuts:
                              </div>
                              <div className="erp-jc-chips-scroll">
                                {CLOSE_CORRECTIVE_CHIPS.map((chip, idx) => (
                                  <div
                                    key={idx}
                                    className="erp-jc-quick-chip"
                                    onClick={() =>
                                      setCloseCorrectiveAction((prev) => (prev ? `${prev}\n${chip}` : chip))
                                    }
                                  >
                                    {chip}
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div style={{ marginBottom: 14 }}>
                              <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                                Work Done / Resolution <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                              </label>
                              <Input.TextArea
                                rows={3}
                                placeholder="Detail repair steps taken, parts replaced, adjustments made..."
                                className={completionClass(closeCorrectiveAction)}
                                value={closeCorrectiveAction}
                                onChange={(e) => setCloseCorrectiveAction(e.target.value)}
                              />
                            </div>
                          </div>
                        </div>

                        <div>
                          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                            Preventive Action Recommendation:
                          </label>
                          <Input.TextArea
                            rows={2}
                            placeholder="Recommended PM checks, greasing intervals, operator vigilance..."
                            className={filledClass(closePreventiveAction)}
                            value={closePreventiveAction}
                            onChange={(e) => setClosePreventiveAction(e.target.value)}
                          />
                        </div>
                      </div>

                      {/* Section 3: Embedded Parts / Items Request Grid */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header" style={{ justifyContent: 'space-between' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span className="erp-jc-section-badge">3</span>
                            <h5 className="erp-jc-section-title">
                              Parts &amp; Items Request Grid ({cardParts.length})
                            </h5>
                          </div>
                          <Button
                            size="small"
                            type="link"
                            style={{ fontSize: 11, color: 'var(--maint-info-fg)' }}
                            onClick={() => setShowAddPartInline(!showAddPartInline)}
                          >
                            {showAddPartInline ? 'Hide Advanced Hierarchy Filters' : '🔍 Advanced Hierarchy Filters'}
                          </Button>
                        </div>

                        {showAddPartInline && renderAddPartInlineForm()}
                        {renderPartsRequestGrid()}
                      </div>

                      {/* Section 4: Categories & Completion Remarks */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header">
                          <span className="erp-jc-section-badge">4</span>
                          <h5 className="erp-jc-section-title">Classification &amp; Remarks</h5>
                        </div>

                        <Row gutter={[12, 10]} style={{ marginBottom: 14 }}>
                          <Col xs={24} sm={12}>
                            <label style={{ display: 'block', fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
                              Root Cause Category:
                            </label>
                            <Select
                              allowClear
                              style={{ width: '100%' }}
                              className={filledClass(closeRootCauseId)}
                              placeholder="Select root cause category..."
                              value={closeRootCauseId || undefined}
                              onChange={(val) => setCloseRootCauseId(val)}
                              options={rootCategories.map((c) => ({
                                value: c.id,
                                label: c.name || c.code,
                              }))}
                            />
                          </Col>
                          <Col xs={24} sm={12}>
                            <label style={{ display: 'block', fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
                              Failure Mode Category:
                            </label>
                            <Select
                              allowClear
                              style={{ width: '100%' }}
                              className={filledClass(closeFailureId)}
                              placeholder="Select failure category..."
                              value={closeFailureId || undefined}
                              onChange={(val) => setCloseFailureId(val)}
                              options={failureCategories.map((c) => ({
                                value: c.id,
                                label: c.name || c.code,
                              }))}
                            />
                          </Col>
                        </Row>

                        <div>
                          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                            Completion Notes:
                          </label>
                          <Input.TextArea
                            rows={2}
                            placeholder="Final handover notes or technician sign-off comments..."
                            className={filledClass(closeRemarks)}
                            value={closeRemarks}
                            onChange={(e) => setCloseRemarks(e.target.value)}
                          />
                        </div>
                      </div>
                    </>
                  )}

                  {/* ── MODE: REWORK (RETURNED FOR REWORK) ── */}
                  {currentMode === 'rework' && (
                    <>
                      {/* Supervisor Rejection Reason Banner */}
                      {(() => {
                        const rej = (cardHistory || []).slice().reverse().find((h: any) => h.toStatus === 'REJECTED');
                        const supervisorRemarks = rej?.remarks || activeCard?.remarks || 'Supervisor requested further corrective action or re-inspection.';
                        return (
                          <div
                            style={{
                              background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.15) 0%, rgba(185, 28, 28, 0.08) 100%)',
                              border: '1px solid #ef4444',
                              borderRadius: 10,
                              padding: '14px 16px',
                              marginBottom: 16,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--maint-danger-fg)', fontWeight: 700, fontSize: 14 }}>
                                <RollbackOutlined style={{ fontSize: 16 }} />
                                <span>Supervisor Return &amp; Rework Instructions:</span>
                              </div>
                              <Tag color="error" style={{ fontWeight: 700, margin: 0 }}>NEEDS REWORK</Tag>
                            </div>
                            <div
                              style={{
                                marginTop: 10,
                                fontSize: 13,
                                color: 'var(--theme-text, #ffffff)',
                                lineHeight: 1.5,
                                background: 'var(--maint-danger-bg)',
                                padding: '10px 14px',
                                borderRadius: 6,
                                borderLeft: '3px solid var(--maint-danger-fg)',
                              }}
                            >
                              <strong>Reason for Return:</strong> {supervisorRemarks}
                            </div>
                            <div style={{ marginTop: 8, fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)', display: 'flex', gap: 16 }}>
                              <span>Returned At: {rej?.changedAt ? dayjs(rej.changedAt).format('DD MMM YYYY, hh:mm A') : '—'}</span>
                              <span>Supervisor: {uName(rej?.changedByUser || rej?.actor)}</span>
                            </div>
                          </div>
                        );
                      })()}

                      {/* 6-Component Timing Breakdown Strip */}
                      <ShiftPlanHint machineId={activeCard?.machineId} style={{ marginBottom: 8 }} />
                      <div className="erp-jc-timing-grid">
                        <div className="erp-jc-timing-box erp-jc-timing-box--wait">
                          <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-info-fg)' }}>
                            <ClockCircleOutlined />
                            <span>1. Response Wait</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-info-fg)' }}>{formatDuration(timingMetrics.waitMinutes)}</div>
                          <div className="erp-jc-timing-box-sub">Open &rarr; Start</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--gross">
                          <div className="erp-jc-timing-box-header" style={{ color: '#d97706' }}>
                            <ToolOutlined />
                            <span>2. Gross Repair</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: '#d97706' }}>{formatDuration(timingMetrics.grossRepairMinutes)}</div>
                          <div className="erp-jc-timing-box-sub">Total Clock Time</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--hold">
                          <div className="erp-jc-timing-box-header" style={{ color: timingMetrics.partsHoldMinutes > 0 ? '#ef4444' : '#64748b' }}>
                            <StopOutlined />
                            <span>3. Parts Delay</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: timingMetrics.partsHoldMinutes > 0 ? '#ef4444' : undefined }}>
                            {formatDuration(timingMetrics.partsHoldMinutes)}
                          </div>
                          <div className="erp-jc-timing-box-sub">Procurement Hold</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--highlight">
                          <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-success-fg)' }}>
                            <ThunderboltOutlined />
                            <span>4. Net Labor Time</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-success-fg)' }}>
                            {formatDuration(timingMetrics.netRepairMinutes)}
                          </div>
                          <div className="erp-jc-timing-box-sub">Gross &minus; Parts Hold</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--downtime">
                          <div className="erp-jc-timing-box-header" style={{ color: 'var(--maint-danger-fg)' }}>
                            <WarningOutlined />
                            <span>5. Total Downtime</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: 'var(--maint-danger-fg)' }}>
                            {formatDuration(timingMetrics.totalDowntimeMinutes)}
                          </div>
                          <div className="erp-jc-timing-box-sub">Equipment Downtime</div>
                        </div>

                        <div className="erp-jc-timing-box erp-jc-timing-box--lifecycle">
                          <div className="erp-jc-timing-box-header" style={{ color: '#8b5cf6' }}>
                            <HistoryOutlined />
                            <span>6. Open &rarr; Close</span>
                          </div>
                          <div className="erp-jc-timing-box-val" style={{ color: '#8b5cf6' }}>
                            {formatDuration(timingMetrics.openToCloseMinutes)}
                          </div>
                          <div className="erp-jc-timing-box-sub">Ticket Lifecycle</div>
                        </div>
                      </div>

                      {/* Section 2: Revised Diagnosis & Corrective Actions */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header">
                          <span className="erp-jc-section-badge">2</span>
                          <h5 className="erp-jc-section-title">Rework Completion Time, Diagnosis &amp; Corrective Actions</h5>
                        </div>

                        <JobCardTimeReference
                          openedAt={activeCard?.requestedAt || activeCard?.createdAt}
                          startedAt={activeCard?.startedAt}
                        />
                        {renderActionDateTimeField('Rework Completion Date & Time')}

                        <div className="jc-field-pair">
                          <div>
                            {/* Diagnosis Quick Chips */}
                            <div className="erp-jc-quick-chips-wrapper">
                              <div className="erp-jc-quick-chips-title">
                                <ThunderboltOutlined style={{ color: '#f59e0b' }} />
                                1-Tap Diagnosis Shortcuts:
                              </div>
                              <div className="erp-jc-chips-scroll">
                                {CLOSE_DIAGNOSIS_CHIPS.map((chip, idx) => (
                                  <div
                                    key={idx}
                                    className="erp-jc-quick-chip"
                                    onClick={() =>
                                      setCloseDiagnosis((prev) => (prev ? `${prev}; ${chip}` : chip))
                                    }
                                  >
                                    {chip}
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div style={{ marginBottom: 14 }}>
                              <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                                Revised Diagnosis / Root Cause <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                              </label>
                              <Input.TextArea
                                rows={3}
                                placeholder="Update or add further diagnosis based on supervisor instructions..."
                                className={completionClass(closeDiagnosis)}
                                value={closeDiagnosis}
                                onChange={(e) => setCloseDiagnosis(e.target.value)}
                              />
                            </div>

                          </div>
                          <div>
                            {/* Corrective Action Quick Chips */}
                            <div className="erp-jc-quick-chips-wrapper">
                              <div className="erp-jc-quick-chips-title">
                                <ThunderboltOutlined style={{ color: 'var(--maint-success-fg)' }} />
                                1-Tap Corrective Action Shortcuts:
                              </div>
                              <div className="erp-jc-chips-scroll">
                                {CLOSE_CORRECTIVE_CHIPS.map((chip, idx) => (
                                  <div
                                    key={idx}
                                    className="erp-jc-quick-chip"
                                    onClick={() =>
                                      setCloseCorrectiveAction((prev) => (prev ? `${prev}\n${chip}` : chip))
                                    }
                                  >
                                    {chip}
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div style={{ marginBottom: 14 }}>
                              <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                                Additional / Corrective Actions Performed <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                              </label>
                              <Input.TextArea
                                rows={3}
                                placeholder="Detail rework actions, adjustments, re-calibration, or testing performed..."
                                className={completionClass(closeCorrectiveAction)}
                                value={closeCorrectiveAction}
                                onChange={(e) => setCloseCorrectiveAction(e.target.value)}
                              />
                            </div>
                          </div>
                        </div>

                        <div style={{ marginBottom: 14 }}>
                          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                            Preventive Action Recommendation:
                          </label>
                          <Input.TextArea
                            rows={2}
                            placeholder="Recommendations to avoid recurrence..."
                            className={filledClass(closePreventiveAction)}
                            value={closePreventiveAction}
                            onChange={(e) => setClosePreventiveAction(e.target.value)}
                          />
                        </div>

                        <div>
                          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                            Technician Rework Notes / Explanations for Supervisor:
                          </label>
                          <Input.TextArea
                            rows={2}
                            placeholder="Explain what was modified or corrected during this rework..."
                            value={reworkNotes}
                            onChange={(e) => setReworkNotes(e.target.value)}
                          />
                        </div>
                      </div>

                      {/* Section 3: Replaced Spare Parts & Consumables */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header" style={{ justifyContent: 'space-between' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span className="erp-jc-section-badge">3</span>
                            <h5 className="erp-jc-section-title">
                              Spare Parts &amp; Materials ({cardParts.length})
                            </h5>
                          </div>
                          <Button
                            size="small"
                            type={showAddPartInline ? 'default' : 'primary'}
                            icon={<PlusOutlined />}
                            style={showAddPartInline ? undefined : { backgroundColor: '#2563eb', borderColor: '#2563eb', color: '#ffffff', fontWeight: 600 }}
                            onClick={() => setShowAddPartInline(!showAddPartInline)}
                          >
                            {showAddPartInline ? 'Cancel Add' : '+ Add Consumed Spare Part'}
                          </Button>
                        </div>

                        {/* Inline Form to Add Consumed Part */}
                        {showAddPartInline && renderAddPartInlineForm()}

                        {/* Parts Table */}
                        <Table
                          size="small"
                          pagination={false}
                          rowKey="id"
                          dataSource={cardParts}
                          locale={{
                            emptyText: (
                              <div style={{ padding: '12px 0', color: 'var(--theme-text-muted, #94a3b8)' }}>
                                No spare parts logged on this job card yet.
                              </div>
                            ),
                          }}
                          columns={[
                            {
                              title: 'Part Description',
                              key: 'name',
                              render: (_: any, r: any) => (
                                <div>
                                  <div style={{ fontWeight: 600, color: 'var(--theme-text, #ffffff)' }}>
                                    {r.partName || r.item?.name || r.item?.itemName || '—'}
                                  </div>
                                  {(r.partCode || r.item?.itemCode) && (
                                    <div style={{ fontSize: 11, color: 'var(--theme-text-muted, #94a3b8)' }}>
                                      Code: {r.partCode || r.item?.itemCode}
                                    </div>
                                  )}
                                </div>
                              ),
                            },
                            {
                              title: 'Quantity',
                              key: 'qty',
                              width: 110,
                              render: (_: any, r: any) => (
                                <Tag color="blue" style={{ fontWeight: 600 }}>
                                  {r.quantity} {partUnitText(r)}
                                </Tag>
                              ),
                            },
                            {
                              title: 'Remarks',
                              dataIndex: 'remarks',
                              key: 'remarks',
                              render: (val) => val || '—',
                            },
                            {
                              title: '',
                              key: 'del',
                              width: 40,
                              render: (_: any, r: any) => (
                                <Button
                                  type="text"
                                  danger
                                  size="small"
                                  icon={<DeleteOutlined />}
                                  onClick={() => handleRemovePart(r.id)}
                                  title="Delete part from job card"
                                />
                              ),
                            },
                          ]}
                        />
                      </div>

                      {/* Section 4: Classification */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header">
                          <span className="erp-jc-section-badge">4</span>
                          <h5 className="erp-jc-section-title">Classification</h5>
                        </div>

                        <Row gutter={[12, 10]}>
                          <Col xs={24} sm={12}>
                            <label style={{ display: 'block', fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
                              Root Cause Category:
                            </label>
                            <Select
                              allowClear
                              style={{ width: '100%' }}
                              className={filledClass(closeRootCauseId)}
                              placeholder="Select root cause category..."
                              value={closeRootCauseId || undefined}
                              onChange={(val) => setCloseRootCauseId(val)}
                              options={rootCategories.map((c) => ({
                                value: c.id,
                                label: c.name || c.code,
                              }))}
                            />
                          </Col>
                          <Col xs={24} sm={12}>
                            <label style={{ display: 'block', fontWeight: 600, fontSize: 12, marginBottom: 4 }}>
                              Failure Mode Category:
                            </label>
                            <Select
                              allowClear
                              style={{ width: '100%' }}
                              className={filledClass(closeFailureId)}
                              placeholder="Select failure category..."
                              value={closeFailureId || undefined}
                              onChange={(val) => setCloseFailureId(val)}
                              options={failureCategories.map((c) => ({
                                value: c.id,
                                label: c.name || c.code,
                              }))}
                            />
                          </Col>
                        </Row>
                      </div>
                    </>
                  )}

                  {/* ── MODE: PARTS (WAITING FOR PARTS) ── */}
                  {currentMode === 'parts' && (
                    <div className="erp-jc-form-section">
                      <div className="erp-jc-section-header">
                        <span className="erp-jc-section-badge">2</span>
                        <h5 className="erp-jc-section-title">Spare Part Requirement & Hold Reason</h5>
                      </div>

                      <Row gutter={[12, 10]} style={{ marginBottom: 14 }}>
                        <Col xs={24} sm={16}>
                          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                            Missing Spare Part Name <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                          </label>
                          <Input
                            placeholder="e.g. SKF 6205-2RS Deep Groove Ball Bearing"
                            value={partName}
                            onChange={(e) => setPartName(e.target.value)}
                          />
                        </Col>
                        <Col xs={24} sm={8}>
                          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                            Part Code / OEM Ref:
                          </label>
                          <Input
                            placeholder="e.g. BRG-6205-SKF"
                            value={partCode}
                            onChange={(e) => setPartCode(e.target.value)}
                          />
                        </Col>
                      </Row>

                      <Row gutter={12} style={{ marginBottom: 14 }}>
                        <Col span={12}>
                          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                            Quantity Required <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                          </label>
                          <InputNumber
                            min={1}
                            style={{ width: '100%' }}
                            value={partQty}
                            onChange={(v) => setPartQty(v || 1)}
                          />
                        </Col>
                        <Col span={12}>
                          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                            Unit of Measure (UOM):
                          </label>
                          <Select
                            style={{ width: '100%' }}
                            value={partUom}
                            onChange={(v) => setPartUom(v)}
                            options={[
                              { value: 'Pcs', label: 'Pcs (Pieces)' },
                              { value: 'Mtr', label: 'Mtr (Meters)' },
                              { value: 'Kg', label: 'Kg (Kilograms)' },
                              { value: 'Set', label: 'Set' },
                              { value: 'Ltr', label: 'Ltr (Liters)' },
                              { value: 'Roll', label: 'Roll' },
                            ]}
                          />
                        </Col>
                      </Row>

                      {/* Quick Chips for Parts Hold */}
                      <div className="erp-jc-quick-chips-wrapper">
                        <div className="erp-jc-quick-chips-title">
                          <ThunderboltOutlined style={{ color: '#f59e0b' }} />
                          Quick Hold Reason Shortcuts:
                        </div>
                        <div className="erp-jc-chips-scroll">
                          {PARTS_REASON_CHIPS.map((chip, idx) => (
                            <div
                              key={idx}
                              className="erp-jc-quick-chip"
                              onClick={() => setPartsReason(chip)}
                            >
                              {chip}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                          Reason for Hold / Store Procurement Notes <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                        </label>
                        <Input.TextArea
                          rows={3}
                          placeholder="Explain why parts are unavailable and expected arrival timeline..."
                          className={completionClass(partsReason)}
                          value={partsReason}
                          onChange={(e) => setPartsReason(e.target.value)}
                        />
                      </div>
                    </div>
                  )}

                  {/* ── MODE: REVIEW (SUPERVISOR APPROVE / RETURN) ── */}
                  {currentMode === 'review' && (
                    <>
                      {/* Section 2: Review Findings */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header">
                          <span className="erp-jc-section-badge">2</span>
                          <h5 className="erp-jc-section-title">Technician Findings & Solution Summary</h5>
                        </div>

                        <div style={{ marginBottom: 12 }}>
                          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--theme-text-muted)' }}>
                            DIAGNOSIS REPORTED BY TECHNICIAN:
                          </span>
                          <div
                            style={{
                              padding: '8px 12px',
                              background: 'var(--theme-surface-alt, #18223c)',
                              borderRadius: 6,
                              fontSize: 13,
                              color: 'var(--theme-text, #ffffff)',
                              marginTop: 4,
                            }}
                          >
                            {activeCard?.diagnosis || 'No diagnosis recorded by technician.'}
                          </div>
                        </div>

                        <div style={{ marginBottom: 12 }}>
                          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--theme-text-muted)' }}>
                            CORRECTIVE ACTION REPORTED:
                          </span>
                          <div
                            style={{
                              padding: '8px 12px',
                              background: 'var(--theme-surface-alt, #18223c)',
                              borderRadius: 6,
                              fontSize: 13,
                              color: 'var(--theme-text, #ffffff)',
                              marginTop: 4,
                            }}
                          >
                            {activeCard?.correctiveAction || 'No corrective action recorded.'}
                          </div>
                        </div>

                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--theme-text-muted)' }}>
                              CONSUMED SPARE PARTS &amp; REPAIR COST SUMMARY:
                            </span>
                            <Tag color="green" style={{ margin: 0, fontWeight: 800 }}>
                              Total Parts Cost: Rs. {totalPartsCost.toLocaleString('en-PK')}
                            </Tag>
                          </div>
                          <div
                            style={{
                              padding: '8px 12px',
                              background: 'var(--theme-surface-alt)',
                              border: '1px solid var(--theme-border)',
                              borderRadius: 8,
                            }}
                          >
                            {cardParts.length > 0 ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                                {cardParts.map((p: any, idx: number) => {
                                  const q = Number(p.quantity ?? p.quantityConsumed ?? p.quantityRequested ?? 1);
                                  const u = Number(p.unitCost ?? p.item?.standardCost ?? 0);
                                  const tot = Number(p.totalCost) > 0 ? Number(p.totalCost) : q * u;
                                  return (
                                    <div
                                      key={p.id || idx}
                                      style={{
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        fontSize: 12,
                                        padding: '4px 0',
                                        borderBottom: idx < cardParts.length - 1 ? '1px dashed var(--theme-border)' : 'none',
                                      }}
                                    >
                                      <span>
                                        <strong>{p.partName || p.item?.name || p.item?.itemName || 'Spare Part'}</strong>
                                        {p.partCode ? ` (${p.partCode})` : ''}
                                      </span>
                                      <Space size={8}>
                                        <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                                          {q} {partUnitText(p)}
                                        </Tag>
                                        <strong style={{ color: '#10b981' }}>Rs. {tot.toLocaleString('en-PK')}</strong>
                                      </Space>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <span style={{ fontSize: 12, color: 'var(--theme-text-muted)' }}>
                                No spare parts recorded on this Job Card (Rs. 0).
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Section 3: Supervisor Decision */}
                      <div className="erp-jc-form-section">
                        <div className="erp-jc-section-header">
                          <span className="erp-jc-section-badge">3</span>
                          <h5 className="erp-jc-section-title">Supervisor Decision</h5>
                        </div>

                        {renderActionDateTimeField(
                          reviewAction === 'reject' ? 'Return Date & Time' : 'Approval / Closure Date & Time',
                        )}

                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(2, minmax(0, 260px))',
                            gap: 10,
                            marginBottom: 16,
                          }}
                        >
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => setReviewAction('verify')}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') setReviewAction('verify');
                            }}
                            style={{
                              padding: '10px 12px',
                              borderRadius: 10,
                              border: reviewAction === 'verify' ? '2px solid #10b981' : '1.5px solid var(--theme-border)',
                              background: reviewAction === 'verify' ? 'rgba(16, 185, 129, 0.14)' : 'var(--theme-surface-alt)',
                              color: reviewAction === 'verify' ? '#10b981' : 'var(--theme-text)',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 8,
                              fontWeight: 700,
                              fontSize: 13,
                              textAlign: 'center',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <CheckCircleOutlined style={{ fontSize: 16, color: '#10b981' }} />
                            <span>Verify &amp; Approve</span>
                          </div>

                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => setReviewAction('reject')}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') setReviewAction('reject');
                            }}
                            style={{
                              padding: '10px 12px',
                              borderRadius: 10,
                              border: reviewAction === 'reject' ? '2px solid #ef4444' : '1.5px solid var(--theme-border)',
                              background: reviewAction === 'reject' ? 'rgba(239, 68, 68, 0.14)' : 'var(--theme-surface-alt)',
                              color: reviewAction === 'reject' ? '#ef4444' : 'var(--theme-text)',
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 8,
                              fontWeight: 700,
                              fontSize: 13,
                              textAlign: 'center',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <RollbackOutlined style={{ fontSize: 16, color: '#ef4444' }} />
                            <span>{isMobile ? 'Return for Rework' : 'Return to Technician for Rework'}</span>
                          </div>
                        </div>

                        {reviewAction === 'verify' ? (
                          <div>
                            <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                              Verification & Quality Inspection Remarks:
                            </label>
                            <Input.TextArea
                              rows={3}
                              placeholder="Safety checks verified, trial run passed without vibration..."
                              value={reviewRemarks}
                              onChange={(e) => setReviewRemarks(e.target.value)}
                            />
                          </div>
                        ) : (
                          <div>
                            <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
                              Reason for Return / Rework Instructions <span style={{ color: 'var(--maint-danger-fg)' }}>*</span>:
                            </label>
                            <Input.TextArea
                              rows={3}
                              placeholder="Detail why the job is not acceptable, remaining vibration, oil leaks..."
                              className={completionClass(rejectionReason)}
                              value={rejectionReason}
                              onChange={(e) => setRejectionReason(e.target.value)}
                            />
                            {!rejectionReason.trim() && (
                              <div style={{ color: 'var(--maint-danger-fg)', fontSize: 12, marginTop: 4 }}>
                                * Return reason is mandatory when rejecting a job card.
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {/* ── MODE: VIEW (6 COMPREHENSIVE TABS) ── */}
                  {currentMode === 'view' && (
                    <div className="erp-jc-form-section" style={{ padding: '8px 16px' }}>
                      <Tabs
                        defaultActiveKey="timeline"
                        items={[
                          {
                            key: 'timeline',
                            label: (
                              <Space>
                                <HistoryOutlined />
                                <span>Activity Timeline</span>
                              </Space>
                            ),
                            children: (() => {
                              const hist = (cardHistory || []).slice().sort((a: any, b: any) => new Date(a.changedAt).getTime() - new Date(b.changedAt).getTime());
                              if (!hist.length) return <Empty description="No status history recorded yet" />;
                              return (
                                <div style={{ padding: '10px 4px' }}>
                                  <Timeline
                                    items={hist.map((h: any, i: number) => {
                                      const ts = h.changedAt ? new Date(h.changedAt).getTime() : null;
                                      const nextTs = i < hist.length - 1 ? (hist[i + 1].changedAt ? new Date(hist[i + 1].changedAt).getTime() : null) : null;
                                      const isLast = i === hist.length - 1;
                                      const terminal = ['APPROVED', 'CLOSED', 'REJECTED', 'CANCELLED'].includes(h.toStatus);
                                      const isActive = isLast && !terminal;
                                      const startTs = ts;
                                      const endTs = isActive ? Date.now() : nextTs;
                                      let dur = '';
                                      if (startTs !== null && endTs !== null && endTs >= startTs) {
                                        const mins = Math.round((endTs - startTs) / 60000);
                                        dur = formatDuration(mins);
                                      }
                                      return {
                                        color: h.toStatus === 'REJECTED' || h.toStatus === 'CANCELLED' ? 'red' : h.toStatus === 'APPROVED' ? 'green' : 'blue',
                                        children: (
                                          <div style={{ marginBottom: 10 }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 }}>
                                              <Typography.Text strong style={{ color: 'var(--theme-text, #ffffff)' }}>
                                                {label(h.fromStatus)} &rarr; {label(h.toStatus)}
                                              </Typography.Text>
                                              {isActive ? (
                                                <Tag color="green" style={{ marginInlineEnd: 0 }}>Active</Tag>
                                              ) : dur ? (
                                                <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>{dur}</Tag>
                                              ) : null}
                                            </div>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4, fontSize: 11 }}>
                                              <span><Typography.Text type="secondary">Start:</Typography.Text> {h.changedAt ? dayjs(h.changedAt).format('DD/MM, HH:mm') : '—'}</span>
                                              <span><Typography.Text type="secondary">Duration:</Typography.Text> {dur || '—'}</span>
                                            </div>
                                            {h.remarks && <div style={{ marginTop: 2, fontSize: 12 }}><Typography.Text type="secondary" italic>Notes: {h.remarks}</Typography.Text></div>}
                                            <div style={{ marginTop: 2, fontSize: 11 }}><Typography.Text type="secondary">by {uName(h.changedByUser || h.actor)}</Typography.Text></div>
                                          </div>
                                        ),
                                      };
                                    })}
                                  />
                                </div>
                              );
                            })(),
                          },
                          {
                            key: 'parts',
                            label: (
                              <Space>
                                <BuildOutlined />
                                <span>Parts ({cardParts.length})</span>
                              </Space>
                            ),
                            children: (
                              <div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                                  <Typography.Text strong style={{ color: 'var(--theme-text, #ffffff)' }}>Consumed Parts</Typography.Text>
                                  <Button
                                    size="small"
                                    type={showAddPartInline ? 'default' : 'primary'}
                                    icon={<PlusOutlined />}
                                    style={showAddPartInline ? undefined : { backgroundColor: '#2563eb', borderColor: '#2563eb', color: '#ffffff' }}
                                    onClick={() => setShowAddPartInline(!showAddPartInline)}
                                  >
                                    {showAddPartInline ? 'Cancel Add' : '+ Add Consumed Part'}
                                  </Button>
                                </div>
                                {showAddPartInline && (
                                  <div style={{ background: 'var(--theme-surface-alt, #0f172a)', border: '1px solid var(--theme-border, #2a385f)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
                                    <Row gutter={[8, 8]}>
                                      <Col xs={24} sm={16}>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>Item / Part Name *:</label>
                                        <Select
                                          showSearch
                                          allowClear
                                          size="small"
                                          style={{ width: '100%' }}
                                          placeholder="Search item..."
                                          value={newPartItemId || undefined}
                                          onChange={(val) => {
                                            setNewPartItemId(val || '');
                                            const f = storeItemsList.find((i) => i.id === val);
                                            if (f) {
                                              setNewPartName(f.name || f.itemName || '');
                                              setNewPartCode(f.itemCode || f.code || '');
                                              if (unitText(f.uom)) setNewPartUom(unitText(f.uom));
                                            }
                                          }}
                                          optionFilterProp="label"
                                          {...widePopup(420)}
                                          notFoundContent={noItemText}
                                          options={gridItems.map((i) => ({ value: i.id, label: itemLabel(i, storeStock) }))}
                                        />
                                      </Col>
                                      <Col xs={24}>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>Issue From Store *:</label>
                                        <Select
                                          size="small"
                                          style={{ width: '100%' }}
                                          placeholder={scopedStores.length ? 'Select store...' : noStoreText}
                                          value={partStoreId || undefined}
                                          onChange={(v) => setPartStoreId(v || '')}
                                          optionFilterProp="label"
                                          {...widePopup(320)}
                                          options={scopedStores.map((st) => ({ value: st.id, label: storeLabel(st) }))}
                                        />
                                      </Col>
                                      <Col xs={12} sm={4}>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>Qty:</label>
                                        <InputNumber size="small" min={0.1} style={{ width: '100%' }} value={newPartQty} onChange={(v) => setNewPartQty(v || 1)} />
                                      </Col>
                                      <Col xs={12} sm={4}>
                                        <label style={{ display: 'block', fontSize: 11, fontWeight: 600, marginBottom: 2 }}>UOM:</label>
                                        <Select size="small" style={{ width: '100%' }} value={newPartUom} onChange={(v) => setNewPartUom(v)} options={[{ value: 'Pcs', label: 'Pcs' }, { value: 'Mtr', label: 'Mtr' }, { value: 'Kg', label: 'Kg' }, { value: 'Set', label: 'Set' }, { value: 'Ltr', label: 'Ltr' }]} />
                                      </Col>
                                      <Col xs={24}>
                                        <Input size="small" placeholder="Remarks..." value={newPartRemarks} onChange={(e) => setNewPartRemarks(e.target.value)} />
                                      </Col>
                                    </Row>
                                    <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                                      <Button size="small" onClick={() => setShowAddPartInline(false)}>Cancel</Button>
                                      <Button size="small" type="primary" loading={addingPart} style={{ backgroundColor: '#2563eb', color: '#ffffff' }} onClick={handleAddConsumedPart}>Save</Button>
                                    </div>
                                  </div>
                                )}
                                <Table
                                  size="small"
                                  rowKey="id"
                                  pagination={false}
                                  dataSource={cardParts}
                                  locale={{ emptyText: 'No spare parts logged.' }}
                                  columns={[
                                    { title: 'Part', dataIndex: 'partName', render: (v, r) => <div><strong>{v}</strong>{r.partCode && <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>{r.partCode}</div>}</div> },
                                    { title: 'Qty', key: 'q', width: 90, render: (_, r) => <Tag color="blue">{r.quantity} {partUnitText(r)}</Tag> },
                                    { title: 'Remarks', dataIndex: 'remarks', render: (v) => v || '—' },
                                    { title: '', key: 'd', width: 40, render: (_, r) => <Button type="text" danger size="small" icon={<DeleteOutlined />} onClick={() => handleRemovePart(r.id)} /> },
                                  ]}
                                />
                              </div>
                            ),
                          },
                          {
                            key: 'logs',
                            label: (
                              <Space>
                                <FileTextOutlined />
                                <span>Work Logs ({cardLogs.length})</span>
                              </Space>
                            ),
                            children: (
                              <Table
                                size="small"
                                rowKey="id"
                                pagination={false}
                                dataSource={cardLogs}
                                locale={{ emptyText: 'No work logs recorded' }}
                                columns={[
                                  { title: 'Work Done', dataIndex: 'workDescription' },
                                  { title: 'Remarks', dataIndex: 'remarks', render: (v) => v || '—' },
                                  { title: 'Date', dataIndex: 'createdAt', width: 140, render: (v) => (v ? dayjs(v).format('DD/MM, HH:mm') : '—') },
                                ]}
                              />
                            ),
                          },
                          {
                            key: 'attachments',
                            label: (
                              <Space>
                                <PaperClipOutlined />
                                <span>Attachments ({cardAttachments.length})</span>
                              </Space>
                            ),
                            children: (
                              <Table
                                size="small"
                                rowKey="id"
                                pagination={false}
                                dataSource={cardAttachments}
                                locale={{ emptyText: 'No attachments' }}
                                columns={[
                                  { title: 'File', dataIndex: 'fileName' },
                                  { title: 'Description', dataIndex: 'description', render: (v) => v || '—' },
                                  { title: 'Uploaded', dataIndex: 'createdAt', width: 140, render: (v) => (v ? dayjs(v).format('DD/MM, HH:mm') : '—') },
                                ]}
                              />
                            ),
                          },
                          {
                            key: 'technicians',
                            label: (
                              <Space>
                                <TeamOutlined />
                                <span>Technicians ({cardTechnicians.length})</span>
                              </Space>
                            ),
                            children: (
                              <Table
                                size="small"
                                rowKey="id"
                                pagination={false}
                                dataSource={cardTechnicians}
                                locale={{ emptyText: 'No technicians assigned' }}
                                columns={[
                                  { title: 'Technician', render: (_, r) => techLabel(r) },
                                  { title: 'Role', dataIndex: 'role', render: (v) => v ? <Tag color={v === 'PRIMARY' ? 'blue' : 'default'}>{v}</Tag> : '—' },
                                  { title: 'Skill', render: (_, r) => r.technician?.skill || '—' },
                                  { title: 'Shift', render: (_, r) => r.technician?.shift || '—' },
                                  { title: 'Remarks', dataIndex: 'remarks', render: (v, r: any) => (isExternalTechnicianRow(r) ? 'External mechanic' : v || '—') },
                                ]}
                              />
                            ),
                          },
                          {
                            key: 'overview',
                            label: (
                              <Space>
                                <ToolOutlined />
                                <span>Machine Specs & Stats</span>
                              </Space>
                            ),
                            children: (
                              <div>
                                <Descriptions size="small" column={{ xs: 1, sm: 2 }} style={{ marginBottom: 14 }}>
                                  <Descriptions.Item label="Machine Asset"><strong>{machineName}</strong></Descriptions.Item>
                                  <Descriptions.Item label="Machine Code"><code>{machineCode}</code></Descriptions.Item>
                                  <Descriptions.Item label="Division">{divisionName}</Descriptions.Item>
                                  <Descriptions.Item label="Section">{sectionName}</Descriptions.Item>
                                  <Descriptions.Item label="Department">{departmentName}</Descriptions.Item>
                                  <Descriptions.Item label="Criticality">
                                    <Tag color={machine.criticality === 'CRITICAL' ? 'red' : 'blue'}>{label(machine.criticality || 'MEDIUM')}</Tag>
                                  </Descriptions.Item>
                                </Descriptions>
                                {machineStats && (
                                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
                                    <div style={{ background: 'var(--theme-surface-alt, #18223c)', padding: '6px 8px', borderRadius: 6, textAlign: 'center' }}>
                                      <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>Jobs</div>
                                      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--maint-info-fg)' }}>{machineStats.total || 0}</div>
                                    </div>
                                    <div style={{ background: 'var(--theme-surface-alt, #18223c)', padding: '6px 8px', borderRadius: 6, textAlign: 'center' }}>
                                      <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>Downtime</div>
                                      <div style={{ fontSize: 16, fontWeight: 700, color: '#f59e0b' }}>{machineStats.totalDowntimeMinutes || 0}m</div>
                                    </div>
                                    <div style={{ background: 'var(--theme-surface-alt, #18223c)', padding: '6px 8px', borderRadius: 6, textAlign: 'center' }}>
                                      <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>MTBF</div>
                                      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--maint-success-fg)' }}>{machineStats.mtbfHours || 0}h</div>
                                    </div>
                                    <div style={{ background: 'var(--theme-surface-alt, #18223c)', padding: '6px 8px', borderRadius: 6, textAlign: 'center' }}>
                                      <div style={{ fontSize: 10, color: 'var(--theme-text-muted)' }}>Breakdowns</div>
                                      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--maint-danger-fg)' }}>{machineStats.byType?.breakdown || 0}</div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            ),
                          },
                        ]}
                      />
                    </div>
                  )}

                </>
              )}
                  </div>
                )}

            {/* ── Dedicated Interactive Vertical Slider Rail (Between Left Form Pane & Right Preview Pane) ── */}
            {!isMobile && (
              <div className="erp-jc-custom-slider-rail" style={{ height: '100%' }}>
                <button
                  type="button"
                  className="erp-jc-slider-arrow-btn"
                  onClick={() => formPaneRef.current?.scrollBy({ top: -200, behavior: 'smooth' })}
                  title="Slide Form Up"
                  aria-label="Slide Form Up"
                >
                  ▲
                </button>
                <div
                  ref={sliderTrackRef}
                  className="erp-jc-slider-track"
                  onMouseDown={handleSliderTrackMouseDown}
                  title="Click or drag blue slider to move form up and down"
                >
                  <div
                    className="erp-jc-slider-thumb"
                    onMouseDown={handleSliderThumbMouseDown}
                    style={{
                      height: '26%',
                      top: `${scrollProgress * 74}%`,
                    }}
                  >
                    <span className="erp-jc-slider-grip-line" />
                    <span className="erp-jc-slider-grip-line" />
                    <span className="erp-jc-slider-grip-line" />
                  </div>
                </div>
                <button
                  type="button"
                  className="erp-jc-slider-arrow-btn"
                  onClick={() => formPaneRef.current?.scrollBy({ top: 200, behavior: 'smooth' })}
                  title="Slide Form Down"
                  aria-label="Slide Form Down"
                >
                  ▼
                </button>
              </div>
            )}

            {/* Right Live Detail Sheet */}
            {(!isMobile ? showPreviewPane : mobileTab === 'preview') && (
              <div
                ref={previewPaneRef}
                onScroll={handlePreviewScroll}
                className={`erp-jc-preview-pane ${isMobile && mobileTab !== 'preview' ? 'erp-jc-mobile-hidden' : ''}`}
                style={{
                  display: isMobile && mobileTab !== 'preview' ? 'none' : 'block',
                  flex: isMobile ? '1 1 0%' : undefined,
                  height: isMobile ? '100%' : undefined,
                }}
              >
                <div className="erp-jc-live-ticket">
                  {/* Ticket Header */}
                  <div className="erp-jc-ticket-header">
                    <div className="erp-jc-ticket-code">
                      <span>#{jobCardNo}</span>
                      <Tooltip title={isMobile ? '' : 'Copy ticket number'}>
                        <Button
                          type="text"
                          size="small"
                          tabIndex={-1}
                          icon={<CopyOutlined />}
                          style={{ color: 'var(--maint-info-fg)' }}
                          onClick={() => {
                            navigator.clipboard?.writeText(jobCardNo);
                            message.info('Job card number copied to clipboard');
                          }}
                        />
                      </Tooltip>
                    </div>
                    <StatusBadge status={currentStatus} />
                  </div>

                  {/* Ticket Body */}
                  <div className="erp-jc-ticket-body">
                    {/* Priority & Maintenance Classification */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Tag
                        color={
                          maintenanceType === 'BREAKDOWN'
                            ? 'volcano'
                            : maintenanceType === 'PREVENTIVE'
                            ? 'green'
                            : 'blue'
                        }
                        style={{ fontWeight: 700 }}
                      >
                        {maintenanceType}
                      </Tag>

                      <Tag
                        color={
                          priority === 'CRITICAL'
                            ? '#dc2626'
                            : priority === 'HIGH'
                            ? '#f97316'
                            : priority === 'MEDIUM'
                            ? '#2563eb'
                            : '#64748b'
                        }
                        style={{ fontWeight: 700 }}
                      >
                        {priority} PRIORITY
                      </Tag>
                    </div>

                    {/* Target Machine Asset */}
                    {activeCard?.bookNumber && (
                      <div className="erp-jc-ticket-row">
                        <div className="erp-jc-ticket-label">BOOK NUMBER</div>
                        <div className="erp-jc-ticket-val" style={{ fontSize: 13 }}>
                          Book #: {activeCard.bookNumber}
                        </div>
                      </div>
                    )}
                    <div className="erp-jc-ticket-row">
                      <div className="erp-jc-ticket-label">EQUIPMENT / TARGET ASSET</div>
                      <div className="erp-jc-ticket-val" style={{ fontSize: 14 }}>
                        {machineName} <Tag style={{ marginLeft: 6 }}>{machineCode}</Tag>
                      </div>
                    </div>

                    {/* Location & Organization Hierarchy */}
                    <div className="erp-jc-ticket-row">
                      <div className="erp-jc-ticket-label">LOCATION & HIERARCHY</div>
                      <div className="erp-jc-ticket-val" style={{ fontSize: 12 }}>
                        {divisionName} &bull; {sectionName} &bull; {departmentName}
                      </div>
                    </div>

                    {/* Reported Fault / Complaint */}
                    <div className="erp-jc-ticket-row">
                      <div className="erp-jc-ticket-label">REPORTED FAULT / COMPLAINT</div>
                      <div className="erp-jc-ticket-complaint-box">
                        "{complaint}"
                      </div>
                    </div>

                    {/* Live Timing Breakdown */}
                    <div className="erp-jc-ticket-row">
                      <div className="erp-jc-ticket-label">LIFECYCLE TIMINGS BREAKDOWN</div>
                      <ShiftPlanHint machineId={activeCard?.machineId} style={{ marginBottom: 6 }} />
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <div style={{ background: 'var(--theme-surface-alt, #0f172a)', padding: '6px 8px', borderRadius: 6, border: '1px solid var(--theme-border, #1e293b)' }}>
                          <div style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)' }}>1. Response Wait</div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--maint-info-fg)' }}>{formatDuration(timingMetrics.waitMinutes)}</div>
                        </div>
                        <div style={{ background: 'var(--theme-surface-alt, #0f172a)', padding: '6px 8px', borderRadius: 6, border: '1px solid var(--theme-border, #1e293b)' }}>
                          <div style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)' }}>2. Gross Repair</div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: '#f59e0b' }}>{formatDuration(timingMetrics.grossRepairMinutes)}</div>
                        </div>
                        <div style={{ background: 'var(--theme-surface-alt, #0f172a)', padding: '6px 8px', borderRadius: 6, border: '1px solid var(--theme-border, #1e293b)' }}>
                          <div style={{ fontSize: 10, color: 'var(--theme-text-muted, #94a3b8)' }}>3. Parts Delay</div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: timingMetrics.partsHoldMinutes > 0 ? '#f87171' : 'var(--theme-text-muted, #94a3b8)' }}>
                            {formatDuration(timingMetrics.partsHoldMinutes)}
                          </div>
                        </div>
                        <div style={{ background: 'rgba(16, 185, 129, 0.12)', padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(16, 185, 129, 0.3)' }}>
                          <div style={{ fontSize: 10, color: 'var(--maint-success-fg)' }}>4. Net Labor</div>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--maint-success-fg)' }}>{formatDuration(timingMetrics.netRepairMinutes)}</div>
                        </div>
                      </div>
                    </div>

                    {/* Consumed Parts & Total Cost in Live Sheet */}
                    <div className="erp-jc-ticket-row">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <div className="erp-jc-ticket-label" style={{ marginBottom: 0 }}>
                          CONSUMED SPARE PARTS ({cardParts.length})
                        </div>
                        <Tag color="green" style={{ margin: 0, fontWeight: 800, fontSize: 11 }}>
                          Total: Rs. {totalPartsCost.toLocaleString('en-PK')}
                        </Tag>
                      </div>
                      {cardParts.length > 0 ? (
                        <Space wrap size={4}>
                          {cardParts.map((p: any, idx: number) => {
                            const q = Number(p.quantity ?? p.quantityConsumed ?? p.quantityRequested ?? 1);
                            const u = Number(p.unitCost ?? p.item?.standardCost ?? 0);
                            const tot = Number(p.totalCost) > 0 ? Number(p.totalCost) : q * u;
                            return (
                              <Tag key={p.id || idx} color="cyan" style={{ margin: 0, fontSize: 11 }}>
                                {fieldText(p.partName) || fieldText(p.item) || 'Part'} &times; {q} {partUnitText(p, '')}
                                {tot > 0 ? ` (Rs. ${tot.toLocaleString('en-PK')})` : ''}
                              </Tag>
                            );
                          })}
                        </Space>
                      ) : (
                        <div style={{ fontSize: 11, color: 'var(--theme-text-muted)' }}>
                          No spare parts recorded yet (Rs. 0)
                        </div>
                      )}
                    </div>

                    {/* Live Updates from Left Pane */}
                    {currentMode === 'start' && selectedTechIds.length > 0 && (
                      <div className="erp-jc-ticket-row">
                        <div className="erp-jc-ticket-label">ASSIGNED TECHNICIANS ({selectedTechIds.length})</div>
                        <Space wrap size={4}>
                          {selectedTechIds.map((tid) => {
                            const isCustom = !technicianIdSet.has(tid);
                            return (
                              <Tag key={tid} color={isCustom ? 'gold' : 'blue'} icon={<UserOutlined />}>
                                {isCustom ? `${tid} · External` : technicianShortName(tid)}
                              </Tag>
                            );
                          })}
                        </Space>
                      </div>
                    )}

                    {currentMode === 'close' && closeDiagnosis && (
                      <div className="erp-jc-ticket-row">
                        <div className="erp-jc-ticket-label">LIVE DIAGNOSIS SUMMARY</div>
                        <div
                          style={{
                            fontSize: 12,
                            background: 'rgba(16, 185, 129, 0.12)',
                            padding: '6px 10px',
                            borderRadius: 6,
                            border: '1px solid rgba(16, 185, 129, 0.3)',
                            color: 'var(--maint-success-fg)',
                            fontWeight: 600,
                          }}
                        >
                          {closeDiagnosis}
                        </div>
                      </div>
                    )}

                    {currentMode === 'parts' && partName && (
                      <div className="erp-jc-ticket-row">
                        <div className="erp-jc-ticket-label">REQUESTED SPARE PART</div>
                        <div
                          style={{
                            fontSize: 12,
                            background: 'rgba(245, 158, 11, 0.12)',
                            padding: '6px 10px',
                            borderRadius: 6,
                            border: '1px solid rgba(245, 158, 11, 0.3)',
                            color: '#fbbf24',
                            fontWeight: 600,
                          }}
                        >
                          {partName} &bull; Qty: {partQty} {partUom}
                        </div>
                      </div>
                    )}

                    {/* Reporter & Captured Timestamp */}
                    <div className="erp-jc-ticket-meta-grid">
                      <div>
                        <div className="erp-jc-ticket-label">REPORTED BY</div>
                        <div className="erp-jc-ticket-val" style={{ fontSize: 12 }}>
                          <UserOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />
                          {activeCard?.reportedBy?.name || activeCard?.reportedBy?.username || 'Maintenance Desk'}
                        </div>
                      </div>
                      <div>
                        <div className="erp-jc-ticket-label">DATE & TIME</div>
                        <div className="erp-jc-ticket-val" style={{ fontSize: 12 }}>
                          <ClockCircleOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />
                          {activeCard?.createdAt ? dayjs(activeCard.createdAt).format('DD MMM, HH:mm') : dayjs().format('DD MMM, HH:mm')}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ── Dedicated Interactive Vertical Slider Rail for Right Preview Pane (Far Right Edge) ── */}
            {!isMobile && showPreviewPane && (
              <div className="erp-jc-custom-slider-rail erp-jc-preview-slider-rail" style={{ height: '100%' }}>
                <button
                  type="button"
                  className="erp-jc-slider-arrow-btn"
                  onClick={() => previewPaneRef.current?.scrollBy({ top: -180, behavior: 'smooth' })}
                  title="Slide Preview Up"
                  aria-label="Slide Preview Up"
                >
                  ▲
                </button>
                <div
                  ref={previewSliderTrackRef}
                  className="erp-jc-slider-track"
                  onMouseDown={handlePreviewSliderTrackMouseDown}
                  title="Click or drag blue slider to move ticket sheet up and down"
                >
                  <div
                    className="erp-jc-slider-thumb"
                    onMouseDown={handlePreviewSliderThumbMouseDown}
                    style={{
                      height: '26%',
                      top: `${previewScrollProgress * 74}%`,
                    }}
                  >
                    <span className="erp-jc-slider-grip-line" />
                    <span className="erp-jc-slider-grip-line" />
                    <span className="erp-jc-slider-grip-line" />
                  </div>
                </div>
                <button
                  type="button"
                  className="erp-jc-slider-arrow-btn"
                  onClick={() => previewPaneRef.current?.scrollBy({ top: 180, behavior: 'smooth' })}
                  title="Slide Preview Down"
                  aria-label="Slide Preview Down"
                >
                  ▼
                </button>
              </div>
            )}
              </>
            )}
          </div>

          {/* Modal Footer */}
          <div
            className="erp-jc-footer"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              width: '100%',
            }}
          >
            {currentMode !== 'view' && (
              <Button
                onClick={requestClose}
                disabled={submitting}
                style={{
                  flex: isMobile ? '0 0 auto' : undefined,
                  height: isMobile ? 40 : 38,
                  padding: isMobile ? '0 14px' : undefined,
                }}
              >
                {isMobile ? 'Cancel' : 'Cancel & Close'}
              </Button>
            )}

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flex: isMobile ? '1 1 auto' : undefined,
                marginLeft: currentMode === 'view' ? 'auto' : undefined,
                width: isMobile && currentMode === 'view' ? '100%' : undefined,
              }}
            >
              {/* WhatsApp Share Button in Footer */}
              <Button
                icon={<WhatsAppOutlined style={{ color: '#25D366' }} />}
                style={{
                  borderColor: '#25D366',
                  color: '#25D366',
                  fontWeight: 600,
                  height: isMobile ? 40 : 38,
                  padding: isMobile ? '0 12px' : '0 18px',
                  flex: isMobile ? '0 0 auto' : undefined,
                }}
                onClick={handleOpenWhatsApp}
              >
                {isMobile ? 'WhatsApp' : 'WhatsApp Share'}
              </Button>

              {currentMode === 'view' ? (
                <Button
                  type="primary"
                  style={{
                    backgroundColor: '#2563eb',
                    borderColor: '#2563eb',
                    color: '#ffffff',
                    fontWeight: 700,
                    height: isMobile ? 40 : 38,
                    padding: '0 24px',
                    flex: isMobile ? '1 1 auto' : undefined,
                  }}
                  onClick={onClose}
                >
                  Close View
                </Button>
              ) : (
                <Button
                  type="primary"
                  data-testid="jc-workflow-submit-btn"
                  loading={submitting}
                  disabled={!isFormValid}
                  style={{
                    backgroundColor: isFormValid ? modeConfig.btnColor : undefined,
                    borderColor: isFormValid ? modeConfig.btnColor : undefined,
                    fontWeight: 700,
                    height: isMobile ? 40 : 38,
                    padding: isMobile ? '0 14px' : '0 22px',
                    flex: isMobile ? '1 1 auto' : undefined,
                  }}
                  onClick={handleSubmit}
                >
                  {modeConfig.btnText}
                </Button>
              )}
            </div>
          </div>

          {/* Mouse Drag Corner Resize Grip (Bottom-Right) */}
          {!isMobile && !isMaximized && (
            <div
              className="erp-jc-resize-handle"
              onMouseDown={handleResizeStart}
              title="Drag to resize window"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                <path d="M10 2L2 10M10 6L6 10M10 10L9.5 10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </div>
          )}
        </div>
      </Modal>

      {/* ── Workflow Action Confirmation Modal ── */}
      <Modal
        open={confirmModalOpen}
        destroyOnClose
        onCancel={() => !submitting && setConfirmModalOpen(false)}
        footer={null}
        width={480}
        centered
        zIndex={1500}
        title={
          <span style={{ fontWeight: 700, fontSize: 16 }}>
            {confirmDialogConfig.confirmTitle}
          </span>
        }
      >
        <div style={{ marginTop: 8, fontSize: 13, color: 'var(--theme-text-secondary)' }}>
          <p style={{ margin: '0 0 12px 0', lineHeight: 1.5 }}>
            {confirmDialogConfig.confirmPrompt}
          </p>
          <div
            style={{
              padding: '10px 14px',
              background: 'var(--theme-hover)',
              borderRadius: 8,
              border: '1px solid var(--theme-border)',
              fontSize: 12,
              marginBottom: 18,
            }}
          >
            <strong>Machine:</strong> {machineName} ({machineCode}) &bull;{' '}
            <strong>Current Status:</strong> {currentStatus}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <Button
              disabled={submitting}
              onClick={() => setConfirmModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="primary"
              data-testid="jc-workflow-confirm-ok"
              loading={submitting}
              style={{
                backgroundColor: confirmDialogConfig.okColor,
                borderColor: confirmDialogConfig.okColor,
                color: '#ffffff',
                fontWeight: 700,
              }}
              onClick={executeSubmission}
            >
              {confirmDialogConfig.okText}
            </Button>
          </div>
        </div>
      </Modal>

      {/* ── WhatsApp Share Modal ── */}
      <Modal
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 22, color: '#25D366' }}><WhatsAppOutlined /></span>
            <span style={{ fontWeight: 700, fontSize: 16 }}>Share Job Card #{jobCardNo} on WhatsApp</span>
          </div>
        }
        open={whatsappModalOpen}
        onCancel={() => setWhatsappModalOpen(false)}
        footer={null}
        width={580}
        zIndex={1350}
      >
        <div style={{ padding: '6px 0' }}>
          <div style={{ fontSize: 13, color: 'var(--theme-text-secondary)', marginBottom: 12 }}>
            Share complete technical dossier, machine details, lifecycle timings, and technician assignments directly to your WhatsApp maintenance groups or individual contacts.
          </div>

          <div style={{ marginBottom: 14 }}>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}>
              Direct Recipient Phone (Optional — leave empty to select group or contact inside WhatsApp):
            </label>
            <Input
              prefix={<WhatsAppOutlined style={{ color: '#25D366' }} />}
              placeholder="e.g. 03001234567 or +923001234567"
              value={whatsappPhone}
              onChange={(e) => setWhatsappPhone(e.target.value)}
              allowClear
            />
          </div>

          <div style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5 }}>
              <label style={{ fontSize: 12, fontWeight: 600 }}>
                WhatsApp Message Preview (Editable):
              </label>
              <Button
                size="small"
                type="link"
                icon={<CopyOutlined />}
                style={{ padding: 0, fontWeight: 600, color: 'var(--maint-info-fg)' }}
                onClick={() => {
                  navigator.clipboard.writeText(whatsappText);
                  message.success('WhatsApp text copied to clipboard!');
                }}
              >
                Copy Text
              </Button>
            </div>
            <Input.TextArea
              rows={11}
              value={whatsappText}
              onChange={(e) => setWhatsappText(e.target.value)}
              style={{
                fontFamily: 'monospace',
                fontSize: 12,
                background: 'var(--theme-surface-alt, #0f172a)',
                color: 'var(--theme-text, #f1f5f9)',
                borderRadius: 8,
                lineHeight: 1.4,
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <Button onClick={() => setWhatsappModalOpen(false)}>
              Cancel
            </Button>
            <Button
              icon={<CopyOutlined />}
              onClick={() => {
                navigator.clipboard.writeText(whatsappText);
                message.success('Message copied to clipboard!');
              }}
            >
              Copy Text
            </Button>
            <Button
              type="primary"
              icon={<WhatsAppOutlined />}
              style={{ backgroundColor: '#25D366', borderColor: '#25D366', color: '#ffffff', fontWeight: 700 }}
              onClick={() => {
                openWhatsAppShare(whatsappText, whatsappPhone);
                setWhatsappModalOpen(false);
              }}
            >
              {whatsappPhone.trim() ? 'Send to Phone Number' : 'Open in WhatsApp (Web/App)'}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
};
