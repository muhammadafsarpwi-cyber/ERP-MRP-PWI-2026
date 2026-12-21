import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  App as AntApp,
  Badge,
  Button,
  Col,
  DatePicker,
  Descriptions,
  Form,
  Input,
  Modal,
  Progress,
  Row,
  Segmented,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import { getFiscalQuarterInfoFromParts } from '../../utils/fiscalYear';
import { useWorkspaceTabStore } from '../../store/workspaceTabStore';
import {
  ApartmentOutlined,
  BarcodeOutlined,
  BranchesOutlined,
  BuildOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseCircleOutlined,
  CloseOutlined,
  ClusterOutlined,
  CopyOutlined,
  DownOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  FileTextOutlined,
  FormOutlined,
  MinusOutlined,
  ReloadOutlined,
  ScanOutlined,
  ThunderboltOutlined,
  ToolOutlined,
  UpOutlined,
  UserOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import { askReason } from '../../utils/askReason';
import BarcodeScanner from '../../components/shared/BarcodeScanner';
import {
  JOB_CARD_BASE,
  JOB_CARD_PRIORITIES,
  MAINTENANCE_TYPES,
  JobCard,
  OrgOption,
  JobCardContext,
  normalizeOptionalUuid,
  rowsOf,
  uuidRowsOf,
  optionLabel,
  categoryLabel,
  errorText,
  label,
} from './jobCards.types';
import './jobCardCreate.css';
import './maintTheme.css';
import { MaximizeGlyph, jobCardTechnicianName, useCloseFormGuard, useJobCardFrameVars } from './jobCardFrame';

const { Text } = Typography;

const priorities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

const machineLabel = (m: OrgOption) =>
  `${m.machineCode || m.machineId || '—'} — ${m.machineName || m.name || m.machineId || 'Unnamed machine'}`;

const MACHINE_CODE_MISMATCH = 'Machine code does not match the selected machine.';

/**
 * Robustly extracts a valid companyId string from context or user store.
 * Strictly returns string or undefined, preventing objects or circular references
 * from entering Form state.
 */
export const resolveCompanyId = (ctx?: JobCardContext | null, u?: any): string | undefined => {
  if (typeof ctx?.companyId === 'string' && ctx.companyId.trim()) return ctx.companyId.trim();
  if (typeof u?.defaultCompanyId === 'string' && u.defaultCompanyId.trim()) return u.defaultCompanyId.trim();
  if (typeof u?.companyId === 'string' && u.companyId.trim()) return u.companyId.trim();
  if (typeof u?.defaultCompany?.id === 'string' && u.defaultCompany.id.trim()) return u.defaultCompany.id.trim();
  if (typeof u?.company?.id === 'string' && u.company.id.trim()) return u.company.id.trim();
  return undefined;
};

/**
 * Validates a typed / scanned value against a machine record's authoritative
 * identifiers (mirrors the backend `GET /machines/by-code/:code` resolver):
 *  - machineCode  — human code printed on the asset (e.g. FT-01)
 *  - machineId    — system-generated id (e.g. MCH001)
 *  - qrPayload    — stored QR value (qr_code column, e.g. /production/machines/<uuid>)
 *  - id           — primary UUID (embedded in printed QR URLs)
 * Exact match is case-insensitive and tolerates a `machine:` prefix; printed
 * QR labels encode an absolute URL around the payload, so long tokens also
 * match by containment. Short tokens never match by containment to avoid
 * false positives.
 */
export const machineCodeMatches = (
  raw: string,
  machine: Record<string, any> | null | undefined,
): boolean => {
  if (!machine) return false;
  const norm = (v: any) => String(v ?? '').trim().toLowerCase().replace(/^machine:/, '');
  const code = norm(raw);
  if (!code) return false;
  const tokens = [machine.machineCode, machine.machineId, machine.qrPayload, machine.id]
    .map(norm)
    .filter(Boolean);
  if (tokens.includes(code)) return true;
  return tokens.some((t) => t.length >= 8 && code.includes(t));
};

// Common shop-floor 1-tap quick complaint presets for rapid mobile/tablet entry
const QUICK_COMPLAINTS = [
  { label: '⚡ Power Trip / No Supply', text: 'Machine power tripped during operation, not turning ON.' },
  { label: '🔊 Heavy Vibration / Noise', text: 'Abnormal loud noise and heavy vibration detected during running.' },
  { label: '🌡️ Motor Overheating', text: 'Drive motor running unusually hot with burning smell.' },
  { label: '⚙️ Drive Belt Broken', text: 'Drive belt slipped off / broken during production run.' },
  { label: '🛑 Bearing Jammed / Rollers Stuck', text: 'Bearing jammed, rollers/shaft not rotating smoothly.' },
  { label: '💧 Hydraulic Oil Leakage', text: 'Hydraulic oil leakage detected near cylinder, pressure dropping.' },
  { label: '📏 Wire Feeding Jam', text: 'Wire feeding mechanism stuck, wire bunching up at guide rollers.' },
  { label: '🔧 Sensor / Limit Switch Fault', text: 'Proximity sensor / limit switch not sensing, cycle stopped.' },
];

export interface JobCardCreateProps {
  open?: boolean;
  onClose?: () => void;
  onSuccess?: (card?: JobCard) => void;
  context?: JobCardContext | null;
}

export const JobCardCreate: React.FC<JobCardCreateProps> = ({
  open: controlledOpen,
  onClose: controlledOnClose,
  onSuccess: controlledOnSuccess,
  context: propContext,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { message } = AntApp.useApp();
  const context = propContext !== undefined
    ? propContext
    : (location.state as { context?: JobCardContext } | null)?.context;
  const { user, can, isAdmin } = usePermission();

  const [form] = Form.useForm();
  const [categoryForm] = Form.useForm();
  const [loading, setLoading] = useState(false);

  // Window State: Draggable, Resizable, Maximizable, Minimizable, Toggle Detail Sheet
  const DEFAULT_DESKTOP_WIDTH = 1140;
  const DEFAULT_DESKTOP_HEIGHT = 580;
  const [customSize, setCustomSize] = useState<{ width: number; height: number } | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [showPreviewPane, setShowPreviewPane] = useState(true);
  const [modalPos, setModalPos] = useState({ x: 0, y: 0 });
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, initialX: 0, initialY: 0 });
  const isResizingRef = useRef(false);
  const resizeStartRef = useRef({ x: 0, y: 0, startW: 0, startH: 0 });
  const modalContainerRef = useRef<HTMLDivElement>(null);
  const formPaneRef = useRef<HTMLDivElement>(null);
  const sliderTrackRef = useRef<HTMLDivElement>(null);
  const [scrollProgress, setScrollProgress] = useState(0);

  const previewPaneRef = useRef<HTMLDivElement>(null);
  const previewSliderTrackRef = useRef<HTMLDivElement>(null);
  const [previewScrollProgress, setPreviewScrollProgress] = useState(0);

  const handleFormScroll = useCallback(() => {
    const el = formPaneRef.current;
    if (!el) return;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const ratio = Math.min(1, Math.max(0, el.scrollTop / maxScroll));
    setScrollProgress(ratio);
  }, []);

  const handlePreviewScroll = useCallback(() => {
    const el = previewPaneRef.current;
    if (!el) return;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const ratio = Math.min(1, Math.max(0, el.scrollTop / maxScroll));
    setPreviewScrollProgress(ratio);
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

  const toggleMaximize = useCallback(() => {
    setIsMaximized((prev) => {
      if (!prev) {
        setModalPos({ x: 0, y: 0 });
      }
      return !prev;
    });
  }, []);

  const activeTabId = useWorkspaceTabStore((s) => s.activeTabId);
  const isRouteActive =
    !activeTabId ||
    activeTabId === '/maintenance/job-cards/new' ||
    location.pathname === '/maintenance/job-cards/new';

  const handleClose = useCallback(() => {
    setIsMinimized(false);
    if (controlledOnClose) {
      controlledOnClose();
      return;
    }
    try {
      useWorkspaceTabStore.getState().closeTab('/maintenance/job-cards/new');
    } catch {
      // ignore
    }
    navigate('/maintenance/job-cards', { replace: true });
  }, [controlledOnClose, navigate]);

  const isModalOpen = controlledOpen !== undefined ? controlledOpen : (!isMinimized && isRouteActive);
  const frameVars = useJobCardFrameVars();
  // User-initiated closes ask first; a saved job card closes through handleClose directly.
  const { requestClose, guard: closeFormGuard } = useCloseFormGuard(
    controlledOpen !== undefined ? controlledOpen : isRouteActive,
    handleClose,
  );

  useEffect(() => {
    if (location.pathname === '/maintenance/job-cards/new') {
      setIsMinimized(false);
    }
  }, [location.pathname]);

  // Mobile View Tab: 'form' | 'preview'
  const [mobileActiveTab, setMobileActiveTab] = useState<'form' | 'preview'>('form');
  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth <= 768);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(typeof window !== 'undefined' && window.innerWidth <= 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Machine Lookup State
  const [lookupCode, setLookupCode] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [selectedMachine, setSelectedMachine] = useState<JobCard | null>(null);
  // Machine verification result (drives the machine banner's verified/error state)
  const [machineVerified, setMachineVerified] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  // Machine & Organization Data
  const [machines, setMachines] = useState<OrgOption[]>([]);
  const [machinesLoading, setMachinesLoading] = useState(false);
  const [machinesError, setMachinesError] = useState('');

  const [categories, setCategories] = useState<OrgOption[]>([]);
  const [rootCategories, setRootCategories] = useState<OrgOption[]>([]);
  const [failureCategories, setFailureCategories] = useState<OrgOption[]>([]);
  const [, setCategoryError] = useState('');
  const [, setRelatedCategoryError] = useState('');

  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [categorySaving, setCategorySaving] = useState(false);

  // Save Confirmation & Success Modal States
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [pendingPayload, setPendingPayload] = useState<any | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [successModalOpen, setSuccessModalOpen] = useState(false);
  const [createdTicket, setCreatedTicket] = useState<JobCard | null>(null);

  // Selected Machine Job Card History States (for Live View Sheet & Full History Popup)
  const [machineHistoryCards, setMachineHistoryCards] = useState<JobCard[]>([]);
  const [machineHistoryLoading, setMachineHistoryLoading] = useState(false);
  const [historyMonthFilter, setHistoryMonthFilter] = useState<string | null>(null);
  const [historyRepeatFilter, setHistoryRepeatFilter] = useState<string | null>(null);
  const [selectedHistoryCard, setSelectedHistoryCard] = useState<JobCard | null>(null);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);

  const [org, setOrg] = useState<{ divisions: OrgOption[]; sections: OrgOption[]; departments: OrgOption[] }>({
    divisions: [],
    sections: [],
    departments: [],
  });
  const [divisionsLoading, setDivisionsLoading] = useState(false);
  const [divisionsError, setDivisionsError] = useState('');
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [sectionsError, setSectionsError] = useState('');
  const [departmentsLoading, setDepartmentsLoading] = useState(false);
  const [departmentsError, setDepartmentsError] = useState('');

  // Watched Form Fields for Real-Time Live Preview Sheet
  const companyId = Form.useWatch('companyId', form);
  const divisionId = Form.useWatch('divisionId', form);
  const sectionId = Form.useWatch('sectionId', form);
  const departmentId = Form.useWatch('assignedDepartmentId', form);
  const watchedPriority = Form.useWatch('priority', form) || 'MEDIUM';
  const watchedMaintenanceType = Form.useWatch('maintenanceType', form) || 'BREAKDOWN';
  const watchedComplaint = Form.useWatch('complaint', form) || '';
  const watchedMachineId = Form.useWatch('machineId', form);
  const watchedMachineBarcode = Form.useWatch('machineBarcode', form);
  const watchedComplaintCat = Form.useWatch('complaintCategoryId', form);
  const watchedRootCauseCat = Form.useWatch('rootCauseCategoryId', form);
  const watchedFailureCat = Form.useWatch('failureCategoryId', form);
  const watchedDescription = Form.useWatch('description', form) || '';

  // Initial user default company setup - fires on mount and whenever user/context becomes available
  useEffect(() => {
    const defaultCid = resolveCompanyId(context, user);
    if (defaultCid && !form.getFieldValue('companyId')) {
      form.setFieldValue('companyId', defaultCid);
    }
  }, [user, context, form]);

  // Resolve companyId from context, user defaults, or form value (guaranteed string or undefined)
  const resolvedCompanyId = useMemo(() => {
    return resolveCompanyId(context, user) || (typeof companyId === 'string' ? companyId : undefined);
  }, [context, user, companyId]);

  // Fetch past Job Cards for the currently selected machine so the Right View Sheet
  // displays complete Machine History, Last Job Card date/number, Monthly counts, and Repeated Faults
  const activeMachineIdForHistory = watchedMachineId || selectedMachine?.id || context?.machineId;
  useEffect(() => {
    setHistoryMonthFilter(null);
    setHistoryRepeatFilter(null);
    if (!activeMachineIdForHistory) {
      setMachineHistoryCards([]);
      setMachineHistoryLoading(false);
      return;
    }
    let cancelled = false;
    setMachineHistoryLoading(true);
    const params: Record<string, any> = {
      machineId: activeMachineIdForHistory,
      page: 1,
      limit: 200,
    };
    if (resolvedCompanyId) params.companyId = resolvedCompanyId;

    apiService
      .get<any>(JOB_CARD_BASE, params)
      .then((res) => {
        if (cancelled) return;
        const rawList = rowsOf(res) as JobCard[];
        const targetCode = String(selectedMachine?.machineCode || context?.machineCode || '').trim().toLowerCase();
        const filtered = (Array.isArray(rawList) ? rawList : []).filter((c) => {
          if (!c) return false;
          const cMachineId = c.machineId || c.machine?.id;
          if (cMachineId && String(cMachineId) === String(activeMachineIdForHistory)) return true;
          const cCode = String(c.machineCode || c.machine?.machineCode || '').trim().toLowerCase();
          if (targetCode && cCode && cCode === targetCode) return true;
          return !cMachineId;
        });
        filtered.sort((a, b) => {
          const tA = new Date(a.requestedAt || a.createdAt || 0).getTime();
          const tB = new Date(b.requestedAt || b.createdAt || 0).getTime();
          return tB - tA;
        });
        setMachineHistoryCards(filtered);
      })
      .catch(() => {
        if (!cancelled) setMachineHistoryCards([]);
      })
      .finally(() => {
        if (!cancelled) setMachineHistoryLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeMachineIdForHistory, resolvedCompanyId, selectedMachine?.machineCode, context?.machineCode]);

  const getCardPartsCost = useCallback((card: any): number => {
    if (!card) return 0;
    if (typeof card.totalPartsCost === 'number' && !Number.isNaN(card.totalPartsCost)) {
      return card.totalPartsCost;
    }
    const partsList = Array.isArray(card.parts) ? card.parts : [];
    return partsList.reduce((sum: number, p: any) => {
      const explicitTotal = Number(p?.totalCost);
      if (!Number.isNaN(explicitTotal) && explicitTotal > 0) return sum + explicitTotal;
      const qty = Number(p?.quantityConsumed ?? p?.quantityIssued ?? p?.quantityRequested ?? p?.qty ?? 0);
      const unit = Number(p?.unitCost ?? p?.item?.standardCost ?? p?.item?.purchasePrice ?? 0);
      return sum + (Number.isNaN(qty * unit) ? 0 : qty * unit);
    }, 0);
  }, []);

  const machineHistoryStats = useMemo(() => {
    const totalCount = machineHistoryCards.length;
    const lastCard = machineHistoryCards[0] || null;
    let lastCardDaysAgo = '';
    if (lastCard) {
      const dt = dayjs(lastCard.requestedAt || lastCard.createdAt);
      if (dt.isValid()) {
        const diffDays = Math.max(0, dayjs().startOf('day').diff(dt.startOf('day'), 'day'));
        lastCardDaysAgo =
          diffDays === 0 ? 'Today' : diffDays === 1 ? 'Yesterday' : `${diffDays} days ago`;
      }
    }

    const now = dayjs();
    const currentMonthKey = now.format('YYYY-MM');
    const curFq = getFiscalQuarterInfoFromParts(now.year(), now.month() + 1);
    const currentQuarterKey = `${curFq.fyStartYear}-Q${curFq.quarter}`;

    let lifetimeSpend = 0;
    let thisMonthSpend = 0;
    let thisQuarterSpend = 0;
    const cardCostMap = new Map<string, number>();

    // Monthly breakdown (e.g. Nov 2026: 2, Oct 2026: 4, Sep 2026: 5) + Cost Rollup
    const monthMap = new Map<string, { monthKey: string; label: string; count: number; totalCost: number }>();
    // Pakistani Fiscal Quarterly breakdown (e.g. Q2 FY 2026–27, Q1 FY 2026–27) + Cost Rollup
    const quarterMap = new Map<string, { quarterKey: string; label: string; count: number; totalCost: number }>();

    for (const card of machineHistoryCards) {
      const cardCost = getCardPartsCost(card);
      if (card.id) {
        cardCostMap.set(String(card.id), cardCost);
      }
      lifetimeSpend += cardCost;

      const d = dayjs(card.requestedAt || card.createdAt);
      if (!d.isValid()) continue;
      const monthKey = d.format('YYYY-MM');
      const shortMon = d.format('MMM');
      const yr = d.format('YYYY');
      const fq = getFiscalQuarterInfoFromParts(d.year(), d.month() + 1);
      const quarterKey = `${fq.fyStartYear}-Q${fq.quarter}`;
      const quarterLabel = fq.quarterLabel;

      if (monthKey === currentMonthKey) {
        thisMonthSpend += cardCost;
      }
      if (quarterKey === currentQuarterKey) {
        thisQuarterSpend += cardCost;
      }

      const existingMonth = monthMap.get(monthKey);
      if (existingMonth) {
        existingMonth.count += 1;
        existingMonth.totalCost += cardCost;
      } else {
        monthMap.set(monthKey, {
          monthKey,
          label: `${shortMon} ${yr}`,
          count: 1,
          totalCost: cardCost,
        });
      }

      const existingQuarter = quarterMap.get(quarterKey);
      if (existingQuarter) {
        existingQuarter.count += 1;
        existingQuarter.totalCost += cardCost;
      } else {
        quarterMap.set(quarterKey, {
          quarterKey,
          label: quarterLabel,
          count: 1,
          totalCost: cardCost,
        });
      }
    }
    const monthlyBreakdown = Array.from(monthMap.values()).sort((a, b) => b.monthKey.localeCompare(a.monthKey));
    const quarterlyBreakdown = Array.from(quarterMap.values()).sort((a, b) => b.quarterKey.localeCompare(a.quarterKey));

    // Repeated / Recurring Fault detection (same complaint / category occurring >= 2 times)
    const issueMap = new Map<
      string,
      { key: string; title: string; count: number; cards: JobCard[]; cardNumbers: string[]; latestDate: string }
    >();
    for (const card of machineHistoryCards) {
      const catName =
        card.complaintCategory?.name ||
        card.failureCategory?.name ||
        card.rootCauseCategory?.name ||
        '';
      const rawComplaint = String(card.complaint || '').trim();
      const primaryClause = rawComplaint.split(/[-—:;/,(\n]/)[0].trim();
      const normText = (catName || primaryClause || rawComplaint)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!normText) continue;
      // Group by category name or first 3 significant words of the primary clause so recurring faults cluster cleanly
      const issueKey = catName
        ? `cat:${catName.toLowerCase().trim()}`
        : `txt:${normText.split(' ').slice(0, 3).join(' ')}`;
      const displayTitle = catName
        ? `${catName}${primaryClause ? ` — ${primaryClause}` : ''}`
        : primaryClause || rawComplaint;
      const jcNo = card.jobCardNo || card.jobCardNumber || card.code || '#JC';
      const existing = issueMap.get(issueKey);
      if (existing) {
        existing.count += 1;
        existing.cards.push(card);
        if (!existing.cardNumbers.includes(jcNo)) existing.cardNumbers.push(jcNo);
      } else {
        issueMap.set(issueKey, {
          key: issueKey,
          title: displayTitle.length > 68 ? `${displayTitle.slice(0, 68)}...` : displayTitle,
          count: 1,
          cards: [card],
          cardNumbers: [jcNo],
          latestDate: card.requestedAt || card.createdAt || '',
        });
      }
    }

    const repeatedIssues = Array.from(issueMap.values())
      .filter((item) => item.count >= 2)
      .sort((a, b) => b.count - a.count);

    const repeatedCardIds = new Set<string>();
    const cardRepeatCountMap = new Map<string, number>();
    for (const rep of repeatedIssues) {
      for (const c of rep.cards) {
        if (c.id) {
          repeatedCardIds.add(String(c.id));
          cardRepeatCountMap.set(String(c.id), rep.count);
        }
      }
    }

    // Filtered list (with repeated issues prioritized or filtered when selected)
    let filteredCards = machineHistoryCards.slice();
    if (historyMonthFilter) {
      filteredCards = filteredCards.filter((c) => {
        const d = dayjs(c.requestedAt || c.createdAt);
        return d.isValid() && d.format('YYYY-MM') === historyMonthFilter;
      });
    }
    if (historyRepeatFilter) {
      const targetRep = repeatedIssues.find((r) => r.key === historyRepeatFilter);
      if (targetRep) {
        const ids = new Set(targetRep.cards.map((c) => String(c.id)));
        filteredCards = filteredCards.filter((c) => ids.has(String(c.id)));
      }
    }

    return {
      totalCount,
      lastCard,
      lastCardDaysAgo,
      lifetimeSpend,
      thisMonthSpend,
      thisQuarterSpend,
      cardCostMap,
      monthlyBreakdown,
      quarterlyBreakdown,
      repeatedIssues,
      repeatedCardIds,
      cardRepeatCountMap,
      filteredCards,
    };
  }, [machineHistoryCards, historyMonthFilter, historyRepeatFilter, getCardPartsCost]);

  // Load Divisions - unconditional mount fetch of the authoritative Division
  // master (Organization module) filtered to ACTIVE rows, narrowed to the
  // resolved company whenever one is known so company isolation is preserved.
  // Deliberately un-guarded: runs immediately, no companyId gate, so a missing
  // default company can never leave the dropdown permanently blank.
  useEffect(() => {
    let cancelled = false;
    setDivisionsLoading(true);
    setDivisionsError('');

    apiService
      .get<any>('/divisions', {
        status: 'ACTIVE',
        ...(resolvedCompanyId ? { companyId: resolvedCompanyId } : {}),
        limit: 500,
      })
      .then((r) => {
        if (cancelled) return;
        const cleanDivisions = (rowsOf(r) as any[])?.map(div => ({ id: String(div.id), name: div.name, divisionCode: div.divisionCode || div.division_code })) || [];
        setOrg((v) => ({ ...v, divisions: cleanDivisions }));
        setDivisionsError('');
      })
      .catch((e) => {
        if (!cancelled) {
          setOrg((v) => ({ ...v, divisions: [] }));
          setDivisionsError(errorText(e));
        }
      })
      .finally(() => {
        setDivisionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [context, form, resolvedCompanyId]);

  // Load Sections - Cascading fetch triggered when divisionId changes
  useEffect(() => {
    const divId = form.getFieldValue('divisionId');
    if (!divId) {
      setOrg((v) => ({ ...v, sections: [] }));
      setSectionsError('');
      return;
    }

    let cancelled = false;
    setSectionsLoading(true);
    setSectionsError('');

    apiService
      .get<any>('/sections', { status: 'ACTIVE', ...(resolvedCompanyId ? { companyId: resolvedCompanyId } : {}), divisionId: divId, limit: 100 })
      .then((r) => {
        if (cancelled) return;
        const secList = (uuidRowsOf(r) as any[]).map(s => ({ id: s.id, name: s.name, sectionCode: s.sectionCode ?? s.section_code }));
        setOrg((v) => ({ ...v, sections: secList }));
        setSectionsError('');

        // Auto-clear dependent fields
        form.resetFields(['assignedDepartmentId']);

        // Auto-select first section if none selected and not in context mode, only if single result
        if (!context && secList.length === 1 && !form.getFieldValue('sectionId')) {
          form.setFieldValue('sectionId', secList[0].id);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setOrg((v) => ({ ...v, sections: [] }));
          setSectionsError(errorText(e));
        }
      })
      .finally(() => {
        setSectionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedCompanyId, divisionId, context, form]);

  // Load Departments - Cascading fetch triggered when sectionId changes
  useEffect(() => {
    const secId = form.getFieldValue('sectionId');
    if (!secId) {
      setOrg((v) => ({ ...v, departments: [] }));
      setDepartmentsError('');
      return;
    }

    let cancelled = false;
    setDepartmentsLoading(true);
    setDepartmentsError('');

    apiService
      .get<any>('/departments', { status: 'ACTIVE', departmentType: 'PRODUCTION', ...(resolvedCompanyId ? { companyId: resolvedCompanyId } : {}), divisionId: form.getFieldValue('divisionId'), sectionId: secId, limit: 100 })
      .then((r) => {
        if (cancelled) return;
        const deptList = (uuidRowsOf(r) as any[]).map(d => ({ id: d.id, name: d.name, departmentCode: d.departmentCode ?? d.department_code }));
        setOrg((v) => ({ ...v, departments: deptList }));
        setDepartmentsError('');
      })
      .catch((e) => {
        if (!cancelled) {
          setOrg((v) => ({ ...v, departments: [] }));
          setDepartmentsError(errorText(e));
        }
      })
      .finally(() => {
        setDepartmentsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedCompanyId, divisionId, sectionId]);

  // Load Machines - filtered by the selected organization hierarchy
  // Division -> Section -> Department -> Machine (Department is optional).
  // Gated on the resolved company (context / user default / form) rather than
  // the raw form field so machines can never be permanently unreachable.
  useEffect(() => {
    let cancelled = false;
    setMachinesLoading(true);
    const params: Record<string, any> = { limit: 1000, sortBy: 'machineCode' };
    if (resolvedCompanyId) params.companyId = resolvedCompanyId;
    if (divisionId) params.divisionId = divisionId;
    if (sectionId) params.sectionId = sectionId;
    if (departmentId) params.departmentId = departmentId;

    apiService
      .get<any>('/machines', params)
      .then((r) => {
        if (!cancelled) {
          setMachines(
            (uuidRowsOf(r) as any[]).map((m) => ({
              id: m.id,
              name: m.name,
              machineCode: m.machineCode ?? m.machine_code,
              machineId: m.machineId,
              machineName: m.machineName,
              machineNumber: m.machineNumber,
              machineType: m.machineType,
              location: m.location,
              qrPayload: m.qrPayload,
              companyId: m.companyId,
              divisionId: m.divisionId,
              sectionId: m.sectionId,
              departmentId: m.departmentId,
              status: m.status,
            }))
          );
          setMachinesError('');
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setMachines([]);
          setMachinesError(errorText(e));
        }
      })
      .finally(() => {
        setMachinesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [resolvedCompanyId, divisionId, sectionId, departmentId]);

  // Load Categories
  const loadCategories = useCallback(async () => {
    if (!companyId) {
      setCategories([]);
      setCategoryError('');
      return;
    }
    setCategoryError('');
    try {
      const response = await apiService.get<any>('/master-data/maintenance/categories/complaint', { companyId });
      setCategories(uuidRowsOf(response));
    } catch (error) {
      setCategories([]);
      setCategoryError(errorText(error));
    }
  }, [companyId]);

  useEffect(() => {
    loadCategories();
  }, [loadCategories]);

  // Load Related Categories (Failure & Root Cause)
  const loadRelatedCategories = useCallback(async () => {
    if (!companyId) {
      setFailureCategories([]);
      setRootCategories([]);
      setRelatedCategoryError('');
      return;
    }
    setRelatedCategoryError('');
    Promise.all([
      apiService.get<any>('/master-data/maintenance/categories/failure', { companyId }),
      apiService.get<any>('/master-data/maintenance/categories/root-cause', { companyId }),
    ])
      .then(([failure, root]) => {
        setFailureCategories(uuidRowsOf(failure));
        setRootCategories(uuidRowsOf(root));
      })
      .catch((error) => {
        setFailureCategories([]);
        setRootCategories([]);
        setRelatedCategoryError(errorText(error));
      });
  }, [companyId]);

  useEffect(() => {
    loadRelatedCategories();
  }, [loadRelatedCategories]);

  // Save new category
  const saveCategory = async (values: any) => {
    if (!companyId) return;
    setCategorySaving(true);
    try {
      const created = await apiService.post<any>('/master-data/maintenance/categories/complaint', {
        ...values,
        companyId,
      });
      const category = created?.data || created;
      await loadCategories();
      if (category?.id) form.setFieldValue('complaintCategoryId', category.id);
      setCategoryModalOpen(false);
      categoryForm.resetFields();
      message.success('Complaint category added successfully');
    } catch (error) {
      message.error(errorText(error));
    } finally {
      setCategorySaving(false);
    }
  };

  // Any machine change must invalidate the previous verification result and
  // clear the previously scanned code so it cannot stay "verified" by proxy.
  const resetMachineVerification = () => {
    setMachineVerified(false);
    setVerifyError(null);
    setLookupCode('');
  };

  const clearMachine = () => {
    setSelectedMachine(null);
    resetMachineVerification();
    form.setFieldsValue({ machineId: undefined, machineNumber: undefined, machineBarcode: undefined });
  };

  const handleMachineChange = (value: string) => {
    const machine = machines.find((m) => m.id === value) || null;
    resetMachineVerification();
    setSelectedMachine(machine);
    if (machine) {
      form.setFieldsValue({
        machineId: machine.id,
        machineBarcode: (machine as any).qrPayload || machine.machineCode || '',
      });
      // Auto populate division, section, department if available on machine
      if (machine.divisionId) {
        form.setFieldValue('divisionId', machine.divisionId);
      }
      if (machine.sectionId) {
        form.setFieldValue('sectionId', machine.sectionId);
      } else if (!form.getFieldValue('sectionId') && org.sections.length > 0) {
        form.setFieldValue('sectionId', org.sections[0].id);
      }
      if (machine.departmentId) {
        form.setFieldValue('assignedDepartmentId', machine.departmentId);
      }
    } else {
      form.setFieldsValue({ machineId: undefined, machineBarcode: undefined });
    }
  };

  // Machine QR / Barcode verification — the SINGLE entry point shared by the
  // "Verify Code" button, the input's Enter key and the camera scanner.
  // With a machine already selected the entered/scanned value is validated
  // against that record's authoritative identifiers (machineCode / machineId /
  // stored qrPayload / UUID); only when no machine is selected does it fall
  // back to server-side resolution via GET /machines/by-code/:code.
  const verifyMachineCode = async (codeOverride?: string) => {
    const code = (codeOverride ?? lookupCode).trim();
    if (!code) {
      if (selectedMachine) {
        setMachineVerified(true);
        setVerifyError(null);
        message.success(
          `Machine Verified: ${selectedMachine.machineName || selectedMachine.name || selectedMachine.machineCode || selectedMachine.id}`,
        );
        return;
      }
      message.warning('Please scan or enter a machine code first.');
      return;
    }

    if (selectedMachine) {
      if (machineCodeMatches(code, selectedMachine)) {
        setMachineVerified(true);
        setVerifyError(null);
        message.success(
          `Machine Verified: ${selectedMachine.machineName || selectedMachine.name || selectedMachine.machineCode || selectedMachine.id}`,
        );
      } else {
        setMachineVerified(false);
        setVerifyError(MACHINE_CODE_MISMATCH);
        message.error(MACHINE_CODE_MISMATCH);
      }
      return;
    }

    // Check locally loaded machines first
    const localMatch = machines.find((m) => machineCodeMatches(code, m));
    if (localMatch) {
      setSelectedMachine(localMatch);
      setMachineVerified(true);
      setVerifyError(null);
      form.setFieldValue('machineId', localMatch.id);
      form.setFieldValue('machineBarcode', (localMatch as any).qrPayload || localMatch.machineCode || '');
      form.setFieldValue('machineNumber', localMatch.id);
      if (localMatch.divisionId) form.setFieldValue('divisionId', localMatch.divisionId);
      if (localMatch.sectionId) form.setFieldValue('sectionId', localMatch.sectionId);
      if (localMatch.departmentId) form.setFieldValue('assignedDepartmentId', localMatch.departmentId);
      message.success(`Machine Verified: ${localMatch.machineName || localMatch.name || localMatch.machineCode || localMatch.id}`);
      return;
    }

    // No machine selected yet — resolve the code server-side and select it.
    setLookupLoading(true);
    try {
      const machine = await apiService.get<JobCard>(`/machines/by-code/${encodeURIComponent(code)}`);
      if (companyId && machine.companyId && machine.companyId !== companyId) {
        throw new Error('Machine is outside the selected company');
      }
      setSelectedMachine(machine);
      // The entered code resolved this exact record → it is verified.
      setMachineVerified(true);
      setVerifyError(null);
      form.setFieldValue('machineId', machine.id);
      form.setFieldValue('machineBarcode', machine.qrPayload || machine.machineCode || '');
      form.setFieldValue('machineNumber', machine.id);
      if (machine.divisionId) form.setFieldValue('divisionId', machine.divisionId);
      if (machine.sectionId) form.setFieldValue('sectionId', machine.sectionId);
      if (machine.departmentId) form.setFieldValue('assignedDepartmentId', machine.departmentId);
      message.success(`Machine Verified: ${machine.machineName || machine.name || machine.machineCode || machine.id}`);
    } catch (e) {
      setSelectedMachine(null);
      setMachineVerified(false);
      setVerifyError(null);
      message.error(errorText(e));
    } finally {
      setLookupLoading(false);
    }
  };

  // Quick complaint chip applicator
  const handleApplyQuickComplaint = (text: string) => {
    const current = form.getFieldValue('complaint') || '';
    if (!current.trim()) {
      form.setFieldValue('complaint', text);
    } else {
      form.setFieldValue('complaint', `${current.trim()}\n${text}`);
    }
  };

  // Draggable logic
  const handleDragStart = (e: React.MouseEvent) => {
    if (isMaximized) return;
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      initialX: modalPos.x,
      initialY: modalPos.y,
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const dx = moveEvent.clientX - dragStartRef.current.x;
      const dy = moveEvent.clientY - dragStartRef.current.y;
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
  };

  // Window corner & edge resize handler (drag to make bigger or smaller from any side)
  const handleResizeStart = useCallback((e: React.MouseEvent, mode: 'both' | 'width' | 'height' = 'both') => {
    if (isMaximized) return;
    e.preventDefault();
    e.stopPropagation();
    isResizingRef.current = true;

    const el = modalContainerRef.current;
    const currentW = el ? el.offsetWidth : (customSize?.width || DEFAULT_DESKTOP_WIDTH);
    const currentH = el ? el.offsetHeight : (customSize?.height || DEFAULT_DESKTOP_HEIGHT);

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
      const minW = Math.min(520, window.innerWidth - 30);
      const maxW = window.innerWidth - 30;
      const minH = 320;
      const maxH = window.innerHeight - 30;

      setCustomSize((prev) => ({
        width: mode === 'height' ? (prev?.width || currentW) : Math.max(minW, Math.min(maxW, resizeStartRef.current.startW + dx)),
        height: mode === 'width' ? (prev?.height || currentH) : Math.max(minH, Math.min(maxH, resizeStartRef.current.startH + dy)),
      }));
    };

    const handleMouseUp = () => {
      isResizingRef.current = false;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  }, [isMaximized, customSize, DEFAULT_DESKTOP_WIDTH, DEFAULT_DESKTOP_HEIGHT]);

  // Submit Job Card - Validates and opens in-modal confirmation popup
  const submit = (values: JobCard) => {
    try {
      const targetCompanyId = normalizeOptionalUuid(values.companyId || user?.defaultCompanyId || (user as any)?.companyId);
      if (!targetCompanyId) {
        message.error('Company selection is invalid. Please select a company again.');
        return;
      }
      const targetDivisionId = normalizeOptionalUuid(values.divisionId);
      if (!targetDivisionId) {
        message.error('Division selection is required.');
        return;
      }
      const targetSectionId = normalizeOptionalUuid(values.sectionId);
      if (!targetSectionId) {
        message.error('Section selection is required.');
        return;
      }
      const targetMachineId = normalizeOptionalUuid(values.machineId);
      if (!targetMachineId) {
        message.error('Machine selection is required.');
        return;
      }

      const assignedDepartmentId = normalizeOptionalUuid(values.assignedDepartmentId);
      const complaintCategoryId = normalizeOptionalUuid(values.complaintCategoryId);
      const rootCauseCategoryId = normalizeOptionalUuid(values.rootCauseCategoryId);
      const failureCategoryId = normalizeOptionalUuid(values.failureCategoryId);

      const maintenanceType = MAINTENANCE_TYPES.includes(values.maintenanceType) ? values.maintenanceType : 'BREAKDOWN';
      const priority = JOB_CARD_PRIORITIES.includes(values.priority) ? values.priority : 'MEDIUM';

      const payload: Record<string, any> = {
        companyId: targetCompanyId,
        divisionId: targetDivisionId,
        sectionId: targetSectionId,
        machineId: targetMachineId,
        complaint: values.complaint,
        priority,
        maintenanceType,
      };
      if (assignedDepartmentId) payload.assignedDepartmentId = assignedDepartmentId;
      if (complaintCategoryId) payload.complaintCategoryId = complaintCategoryId;
      if (rootCauseCategoryId) payload.rootCauseCategoryId = rootCauseCategoryId;
      if (failureCategoryId) payload.failureCategoryId = failureCategoryId;
      if (values.description) payload.description = values.description;
      if (values.bookNumber && String(values.bookNumber).trim()) {
        payload.bookNumber = String(values.bookNumber).trim();
      }
      if (values.reportedAt) {
        const dt = dayjs(values.reportedAt);
        if (dt.isValid()) payload.reportedAt = dt.toISOString();
      }

      setPendingPayload(payload);
      setSubmitError(null);
      setConfirmModalOpen(true);
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const handleConfirmSave = async () => {
    if (!pendingPayload) return;
    setLoading(true);
    setSubmitError(null);
    const ACTIVE_CARD_MARKER = 'An Administrator can open another job card with an override reason.';
    try {
      let created: JobCard;
      try {
        created = await apiService.post<JobCard>(JOB_CARD_BASE, pendingPayload);
      } catch (first: any) {
        // One active job card per machine: guide to the existing card, or an Administrator override.
        const data = first?.response?.data || {};
        if (first?.response?.status !== 409 || data.code !== 'ACTIVE_JOB_CARD_EXISTS') throw first;
        const text = String(data.message || '').replace(ACTIVE_CARD_MARKER, '').trim();
        const existingId: string | undefined = data.existingJobCardId;
        if (!isAdmin) {
          setConfirmModalOpen(false);
          Modal.confirm({
            title: 'This machine already has an active job card',
            content: `${text} Only an Administrator can open a second job card for this machine.`,
            okText: existingId ? 'Open Existing Job Card' : 'OK',
            cancelText: 'Close',
            onOk: () => { if (existingId) navigate(`/maintenance/job-cards/${existingId}`); },
          });
          setSubmitError(text);
          return;
        }
        const reason = await askReason({
          title: 'Open a second active job card for this machine?',
          warning: text,
          description: 'As an Administrator you can open another job card for this machine. The override and your reason are recorded in the activity log.',
          okText: 'Create with Override',
        });
        if (!reason) return;
        created = await apiService.post<JobCard>(JOB_CARD_BASE, { ...pendingPayload, adminReason: reason });
      }
      setCreatedTicket(created);
      setConfirmModalOpen(false);
      setSuccessModalOpen(true);
      if (controlledOnSuccess) {
        controlledOnSuccess(created);
      }
      message.success('Job card created successfully');
    } catch (e) {
      setSubmitError(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  const initialValues = useMemo(() => {
    const defaultCid = resolveCompanyId(context, user);
    return context
      ? {
          priority: 'MEDIUM',
          maintenanceType: 'BREAKDOWN',
          reportedAt: dayjs(),
          companyId: defaultCid,
          divisionId: context.divisionId ? String(context.divisionId) : undefined,
          sectionId: context.sectionId ? String(context.sectionId) : undefined,
          assignedDepartmentId: context.departmentId ? String(context.departmentId) : undefined,
          machineId: context.machineId ? String(context.machineId) : undefined,
        }
      : {
          priority: 'MEDIUM',
          maintenanceType: 'BREAKDOWN',
          reportedAt: dayjs(),
          companyId: defaultCid,
        };
  }, [context, user]);

  // Live Sheet Calculations
  const resolvedDivisionName = useMemo(() => {
    if (context?.divisionName) return context.divisionName;
    return org.divisions.find((d) => d.id === divisionId)?.name || 'Division';
  }, [context, org.divisions, divisionId]);

  const resolvedSectionName = useMemo(() => {
    if (context?.sectionName) return context.sectionName;
    return org.sections.find((s) => s.id === sectionId)?.name || 'Section';
  }, [context, org.sections, sectionId]);

  const resolvedDepartmentName = useMemo(() => {
    if (context?.departmentName) return context.departmentName;
    return org.departments.find((d) => d.id === departmentId)?.name || 'Department';
  }, [context, org.departments, departmentId]);

  const resolvedComplaintCatName = useMemo(() => {
    return categories.find((c) => c.id === watchedComplaintCat)?.name || null;
  }, [categories, watchedComplaintCat]);

  const resolvedRootCatName = useMemo(() => {
    return rootCategories.find((c) => c.id === watchedRootCauseCat)?.name || null;
  }, [rootCategories, watchedRootCauseCat]);

  const resolvedFailureCatName = useMemo(() => {
    return failureCategories.find((c) => c.id === watchedFailureCat)?.name || null;
  }, [failureCategories, watchedFailureCat]);

  // Form completion checklist
  const completionStats = useMemo(() => {
    let score = 0;
    const total = 4;
    if (divisionId && sectionId) score++;
    if (watchedMachineId) score++;
    if (watchedComplaint && watchedComplaint.trim().length > 3) score++;
    if (watchedPriority && watchedMaintenanceType) score++;
    return {
      score,
      total,
      percent: Math.round((score / total) * 100),
      isReady: score === total,
    };
  }, [divisionId, sectionId, watchedMachineId, watchedComplaint, watchedPriority, watchedMaintenanceType]);

  return (
    <div className="erp-jc-page-wrapper">
      {/* Minimized Docked Pill */}
      {isMinimized && (
        <div
          className="erp-jc-docked-pill"
          style={{ zIndex: 1300 }}
          onClick={() => setIsMinimized(false)}
          title="Click to restore Open Job Card form"
        >
          <Badge status="processing" color="#3b82f6" />
          <ToolOutlined style={{ color: '#60a5fa', fontSize: 18 }} />
          <div style={{ marginRight: 6 }}>
            <div className="erp-jc-docked-pill-title">Open Job Card (In Progress)</div>
            <div className="erp-jc-docked-pill-sub">
              {selectedMachine ? `Asset: ${selectedMachine.machineName || selectedMachine.machineCode}` : 'Drafting new ticket...'}
            </div>
          </div>
          <Button size="small" type="primary" shape="round" style={{ fontWeight: 600 }} onClick={() => setIsMinimized(false)}>
            Restore
          </Button>
          <Button
            size="small"
            type="text"
            icon={<CloseOutlined style={{ color: '#ffffff', fontSize: 12 }} />}
            onClick={(e) => {
              e.stopPropagation();
              requestClose();
            }}
            title="Close and discard"
            style={{ padding: '0 4px', height: 24, minWidth: 24 }}
          />
        </div>
      )}

      {/* Main Draggable & Resizable Popup Modal */}
      {closeFormGuard}
      <Modal
        wrapClassName={`erp-jc-modal-wrap ${isMobile ? 'erp-jc-mobile-view' : 'erp-jc-bezel erp-jc-bezel--fixed'} ${isMaximized ? 'erp-jc-modal-maximized' : ''} ${customSize ? 'erp-jc-modal-custom-size' : ''}`}
        rootClassName={isMobile ? 'erp-jc-mobile-root' : undefined}
        className={isMaximized ? 'erp-jc-modal-maximized' : undefined}
        open={isModalOpen && !isMinimized}
        closable={false}
        footer={null}
        zIndex={1250}
        width={isMobile ? '100vw' : isMaximized ? '96vw' : (customSize?.width || DEFAULT_DESKTOP_WIDTH)}
        styles={{
          wrapper: isMobile ? undefined : frameVars,
          content: {
            height: isMobile ? '100dvh' : isMaximized ? 'min(90vh, calc(100vh - 40px))' : `min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh)`,
            maxHeight: isMobile ? '100dvh' : isMaximized ? 'min(90vh, calc(100vh - 40px))' : '82vh',
            display: 'flex',
            flexDirection: 'column',
            padding: 0,
            borderRadius: isMobile ? 0 : 16,
            overflow: 'hidden',
          },
          body: {
            flex: '0 0 auto',
            height: isMobile ? '100dvh' : isMaximized ? 'min(90vh, calc(100vh - 40px))' : `min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh)`,
            minHeight: isMobile ? '100dvh' : isMaximized ? 'min(90vh, calc(100vh - 40px))' : `min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh)`,
            maxHeight: isMobile ? '100dvh' : isMaximized ? 'min(90vh, calc(100vh - 40px))' : '82vh',
            display: 'flex',
            flexDirection: 'column',
            padding: 0,
            overflow: 'hidden',
          },
        }}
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
            ? {
                top: 20,
                margin: '0 auto',
                padding: 0,
                width: '96vw',
                maxWidth: '96vw',
                height: 'min(90vh, calc(100vh - 40px))',
                position: 'relative',
              }
            : {
                top: 28,
                height: `min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh)`,
                maxHeight: '82vh',
                margin: '0 auto',
                transform: `translate(${modalPos.x}px, ${modalPos.y}px)`,
                maxWidth: 'calc(100vw - 48px)',
                width: customSize?.width || DEFAULT_DESKTOP_WIDTH,
              }
        }
      >
        <div
          ref={modalContainerRef}
          className="erp-jc-modal-root-container"
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: '0 0 auto',
            height: isMobile ? '100dvh' : isMaximized ? 'min(90vh, calc(100vh - 40px))' : `min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh)`,
            maxHeight: isMobile ? '100dvh' : isMaximized ? 'min(90vh, calc(100vh - 40px))' : '82vh',
            minHeight: isMobile ? '100dvh' : isMaximized ? 'min(90vh, calc(100vh - 40px))' : `min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh)`,
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          {/* Header with mouse drag & window controls */}
          <div
            className="erp-jc-modal-header"
            style={{ flexShrink: 0 }}
            onMouseDown={isMobile ? undefined : handleDragStart}
          >
            <div className="erp-jc-header-title-group">
              <div className="erp-jc-header-icon">
                <ToolOutlined />
              </div>
              <div className="erp-jc-header-title-text">
                <h4>Open Maintenance Job Card</h4>
                <span>Fast asset fault logging & real-time ticket preview</span>
              </div>
            </div>

            <div className="erp-jc-header-ctrl-group" onMouseDown={(e) => e.stopPropagation()}>
              {!isMobile && (
                <Tooltip title={showPreviewPane ? 'Hide Live Ticket Sheet' : 'Show Live Ticket Sheet'}>
                  <button
                    type="button"
                    className="erp-jc-header-ctrl-btn"
                    onClick={() => setShowPreviewPane((v) => !v)}
                    aria-label={showPreviewPane ? 'Hide Detail Sheet' : 'Show Detail Sheet'}
                    style={{
                      width: 'auto',
                      padding: '0 10px',
                      fontSize: 12,
                      fontWeight: 600,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      background: showPreviewPane ? 'rgba(37, 99, 235, 0.35)' : 'rgba(255, 255, 255, 0.1)',
                      borderColor: showPreviewPane ? '#3b82f6' : 'rgba(255, 255, 255, 0.2)',
                    }}
                  >
                    {showPreviewPane ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    <span>{showPreviewPane ? 'Hide Detail Sheet' : 'Show Detail Sheet'}</span>
                  </button>
                </Tooltip>
              )}

              {!isMobile && !isMaximized && (
                <Tooltip title={customSize?.height && customSize.height > 600 ? 'Switch to Compact Height (540px)' : 'Expand Window Height (780px)'}>
                  <button
                    type="button"
                    className="erp-jc-header-ctrl-btn"
                    onClick={() => {
                      if (customSize?.height && customSize.height > 600) {
                        setCustomSize({ width: customSize?.width || DEFAULT_DESKTOP_WIDTH, height: 540 });
                      } else {
                        setCustomSize({ width: customSize?.width || DEFAULT_DESKTOP_WIDTH, height: 780 });
                      }
                    }}
                    aria-label="Toggle Window Height"
                    style={{ fontSize: 11, fontWeight: 700, padding: '0 10px', width: 'auto' }}
                  >
                    {customSize?.height && customSize.height > 600 ? '↕ Compact' : '↕ Expand'}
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
                    onClick={toggleMaximize}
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

          {/* Mobile Tab Switcher */}
          <div
            className="erp-jc-mobile-tab-bar"
            style={{
              flexShrink: 0,
              display: isMobile ? 'block' : 'none',
              padding: '6px 12px',
              background: 'var(--theme-surface-alt, #0f172a)',
              borderBottom: '1px solid var(--theme-border, #1e293b)',
            }}
          >
            <Segmented
              block
              value={mobileActiveTab}
              onChange={(val) => setMobileActiveTab(val as 'form' | 'preview')}
              options={[
                {
                  label: `Form Input (${completionStats.score}/${completionStats.total})`,
                  value: 'form',
                  icon: <FormOutlined />,
                },
                {
                  label: 'Live Ticket & History',
                  value: 'preview',
                  icon: <EyeOutlined />,
                },
              ]}
            />
          </div>

          {/* Modal Body Container: Left Form + Right Live Ticket Sheet */}
          <div
            className="erp-jc-body-container"
            style={{
              display: 'flex',
              flexDirection: isMobile ? 'column' : 'row',
              flex: isMobile ? '1 1 0%' : '0 0 auto',
              height: isMobile
                ? 'auto'
                : isMaximized
                ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
              maxHeight: isMobile
                ? 'none'
                : isMaximized
                ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
              minHeight: isMobile
                ? 0
                : isMaximized
                ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
              overflow: 'hidden',
            }}
          >
            {/* ── Left Form Pane ────────────────────────────────────────── */}
            {(!isMobile || mobileActiveTab === 'form') && (
              <div
                ref={formPaneRef}
                onScroll={handleFormScroll}
                className="erp-jc-form-pane"
                style={{
                  flex: isMobile ? '1 1 0%' : (showPreviewPane ? '1 1 58%' : '1 1 100%'),
                  height: isMobile
                    ? '100%'
                    : isMaximized
                    ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                    : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
                  maxHeight: isMobile
                    ? '100%'
                    : isMaximized
                    ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                    : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
                  minHeight: 0,
                  overflowY: 'scroll',
                  overflowX: 'hidden',
                  WebkitOverflowScrolling: 'touch',
                  width: isMobile ? '100%' : undefined,
                  display: isMobile && mobileActiveTab !== 'form' ? 'none' : 'block',
                  boxSizing: 'border-box',
                }}
              >
              <Form
                form={form}
                layout="vertical"
                onFinish={submit}
                initialValues={initialValues}
                requiredMark="optional"
              >
                {/* 1. Organization & Asset Hierarchy */}
                <div className="erp-jc-form-section">
                  <div className="erp-jc-section-header">
                    <span className="erp-jc-section-badge">1</span>
                    <h5 className="erp-jc-section-title">Equipment &amp; Asset Location</h5>
                  </div>

                  {context ? (
                    <>
                      <Descriptions bordered size="small" column={{ xs: 1, md: 3 }} style={{ marginBottom: 12 }}>
                        <Descriptions.Item label="Division">{context.divisionName}</Descriptions.Item>
                        <Descriptions.Item label="Section">{context.sectionName}</Descriptions.Item>
                        <Descriptions.Item label="Department">{context.departmentName}</Descriptions.Item>
                        <Descriptions.Item label="Machine">
                          {context.machineName} {context.machineCode ? `(${context.machineCode})` : ''}
                        </Descriptions.Item>
                      </Descriptions>
                      <Row gutter={12}>
                        <Col xs={24} sm={12}>
                          <Form.Item
                            name="reportedAt"
                            label={<span><ClockCircleOutlined style={{ marginRight: 4 }} />Breakdown / Reported Date &amp; Time</span>}
                            rules={[{ required: true, message: 'Breakdown / Reported Date & Time is required' }]}
                            style={{ marginBottom: 12 }}
                          >
                            <DatePicker
                              showTime={{ format: 'HH:mm' }}
                              format="YYYY-MM-DD HH:mm"
                              allowClear={false}
                              style={{ width: '100%' }}
                              placeholder="Select breakdown / reported date & time"
                            />
                          </Form.Item>
                        </Col>
                        <Col xs={24} sm={12}>
                          <Form.Item
                            name="bookNumber"
                            label={<span><FileTextOutlined style={{ marginRight: 4 }} />Book Number</span>}
                            style={{ marginBottom: 12 }}
                          >
                            <Input
                              maxLength={50}
                              allowClear
                              placeholder="e.g. BK-1042 or register page #"
                            />
                          </Form.Item>
                        </Col>
                      </Row>
                    </>
                  ) : (
                    <>
                      <Row gutter={12}>
                        <Col xs={24} md={8}>
                           <Form.Item
                             name="divisionId"
                             label={<span><ApartmentOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />Division</span>}
                             rules={[{ required: true, message: 'Division is required' }]}
                           >
                             <Select
                               showSearch
                               optionFilterProp="label"
                               placeholder={divisionsLoading ? 'Loading divisions...' : 'Select Division'}
                               loading={divisionsLoading}
                                classNames={{ popup: { root: 'erp-jc-select-dropdown' } }}
                               options={org.divisions?.map(div => ({ value: div.id, label: div.name || div.division_code || div.divisionCode }))}
                               notFoundContent={
                                 divisionsLoading
                                    ? 'Loading divisions...'
                                    : divisionsError
                                      ? `Unable to load divisions. Please try again. (${divisionsError})`
                                      : 'No divisions available for your company.'
                               }
                               onChange={(val) => {
                                 form.setFieldValue('divisionId', val);
                                  form.resetFields(['sectionId', 'assignedDepartmentId']);
                                 clearMachine();
                               }}
                             />
                          </Form.Item>
                        </Col>
                        <Col xs={24} md={8}>
                           <Form.Item
                             name="sectionId"
                             label={<span><BranchesOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />Section</span>}
                             rules={[{ required: true, message: 'Section is required' }]}
                           >
                             <Select
                               showSearch
                               disabled={!divisionId}
                               placeholder={sectionsLoading ? 'Loading sections...' : 'Select Section'}
                               loading={sectionsLoading}
                                classNames={{ popup: { root: 'erp-jc-select-dropdown' } }}
                               options={org.sections.map((v) => ({ value: v.id, label: optionLabel(v) }))}
                               notFoundContent={
                                 !divisionId
                                    ? 'Select a division first'
                                    : sectionsLoading
                                      ? 'Loading sections...'
                                      : sectionsError
                                        ? `Unable to load sections. Please try again. (${sectionsError})`
                                        : 'No sections available for this division.'
                               }
                               onChange={(val) => {
                                 form.setFieldValue('sectionId', val);
                                 form.resetFields(['assignedDepartmentId']);
                                 clearMachine();
                               }}
                             />
                          </Form.Item>
                        </Col>
                        <Col xs={24} md={8}>
                           <Form.Item
                             name="assignedDepartmentId"
                             label={<span><ClusterOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />Department</span>}
                           >
                             <Select
                               showSearch
                               allowClear
                               disabled={!sectionId}
                               placeholder={departmentsLoading ? 'Loading departments...' : 'Select Department'}
                               loading={departmentsLoading}
                                classNames={{ popup: { root: 'erp-jc-select-dropdown' } }}
                               options={org.departments.map((v) => ({ value: v.id, label: optionLabel(v) }))}
                               notFoundContent={
                                 !sectionId
                                    ? 'Select a section first'
                                    : departmentsLoading
                                      ? 'Loading departments...'
                                      : departmentsError
                                        ? `Unable to load departments. Please try again. (${departmentsError})`
                                        : 'No departments available for this section.'
                               }
                               onChange={() => clearMachine()}
                             />
                          </Form.Item>
                        </Col>
                      </Row>

                      {/* Breakdown / Reported Date & Time + Optional Book Number */}
                      <Row gutter={12}>
                        <Col xs={24} sm={12}>
                          <Form.Item
                            name="reportedAt"
                            label={<span><ClockCircleOutlined style={{ marginRight: 4 }} />Breakdown / Reported Date &amp; Time</span>}
                            rules={[{ required: true, message: 'Breakdown / Reported Date & Time is required' }]}
                            style={{ marginBottom: 12 }}
                          >
                            <DatePicker
                              showTime={{ format: 'HH:mm' }}
                              format="YYYY-MM-DD HH:mm"
                              allowClear={false}
                              style={{ width: '100%' }}
                              placeholder="Select breakdown / reported date & time"
                            />
                          </Form.Item>
                        </Col>
                        <Col xs={24} sm={12}>
                          <Form.Item
                            name="bookNumber"
                            label={<span><FileTextOutlined style={{ marginRight: 4 }} />Book Number</span>}
                            style={{ marginBottom: 12 }}
                          >
                            <Input
                              maxLength={50}
                              allowClear
                              placeholder="e.g. BK-1042 or register page #"
                            />
                          </Form.Item>
                        </Col>
                      </Row>

                      {/* Machine Select (Full Width — Auto Barcode moved to Right View Sheet) */}
                      <Row gutter={12}>
                        <Col xs={24} md={24}>
                          <Form.Item
                            name="machineNumber"
                            label={<span><BuildOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />Select Machine</span>}
                            rules={[{ required: true, message: 'Machine selection is required' }]}
                          >
                            <Select
                              showSearch
                              allowClear
                              placeholder="Search machine by name or code..."
                              optionFilterProp="label"
                              classNames={{ popup: { root: 'erp-jc-select-dropdown' } }}
                              filterOption={(input, option) =>
                                ((option?.label as string) || '').toLowerCase().includes(input.toLowerCase())
                              }
                              loading={machinesLoading}
                              disabled={machinesLoading}
                              options={machines.map((m) => ({
                                value: m.id,
                                label: machineLabel(m),
                                title: machineLabel(m),
                              }))}
                              notFoundContent={
                                machinesLoading
                                  ? 'Loading machines...'
                                  : machinesError
                                    ? `Unable to load machines. Please try again. (${machinesError})`
                                    : 'No machines available for the selected organization'
                              }
                              onChange={handleMachineChange}
                            />
                          </Form.Item>
                        </Col>
                      </Row>
                      <Form.Item name="machineBarcode" hidden>
                        <Input readOnly placeholder="Auto-populated" />
                      </Form.Item>
                    </>
                  )}

                  {/* Optional QR Scan or Quick Code Input — clearly labeled as optional alternative lookup */}
                  <div
                    style={{
                      background: 'var(--theme-surface-alt)',
                      border: '1px dashed var(--theme-border)',
                      borderRadius: 10,
                      padding: '8px 12px',
                      marginBottom: 12,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 6,
                        marginBottom: 6,
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--theme-text-secondary)' }}>
                        <ScanOutlined style={{ marginRight: 5, color: 'var(--maint-info-fg)' }} />
                        Scan Machine Barcode / QR Code (Optional Quick Lookup)
                      </span>
                      <Tag color={selectedMachine ? 'success' : 'default'} style={{ margin: 0, fontSize: 11 }}>
                        {selectedMachine
                          ? '✓ Machine Selected Above — No Scan Required'
                          : 'Optional: Use only if not selecting from list above'}
                      </Tag>
                    </div>
                    <Row gutter={10} align="middle">
                      <Col xs={24} sm={16}>
                        <Input
                          size="small"
                          placeholder="Scan QR or enter machine code and press Enter..."
                          value={lookupCode}
                          onChange={(e) => setLookupCode(e.target.value)}
                          onPressEnter={() => verifyMachineCode()}
                          suffix={
                            <ScanOutlined
                              title="Open camera scanner"
                              aria-label="Open camera scanner"
                              style={{ color: 'var(--maint-info-fg)', cursor: 'pointer' }}
                              onClick={() => setScannerOpen(true)}
                            />
                          }
                        />
                      </Col>
                      <Col xs={24} sm={8}>
                        <Button
                          size="small"
                          type="default"
                          icon={<ScanOutlined />}
                          loading={lookupLoading}
                          onClick={() => verifyMachineCode()}
                          block
                        >
                          Verify Code
                        </Button>
                      </Col>
                    </Row>
                  </div>

                  {/* Machine Live Alert Banner — also the verification result/status area */}
                  {selectedMachine && (
                    <div
                      className={
                        verifyError
                          ? 'erp-jc-machine-banner erp-jc-machine-banner--error'
                          : machineVerified
                            ? 'erp-jc-machine-banner erp-jc-machine-banner--verified'
                            : 'erp-jc-machine-banner'
                      }
                    >
                      <Space>
                        {verifyError ? (
                          <CloseCircleOutlined style={{ color: 'var(--maint-danger-fg)', fontSize: 18 }} />
                        ) : (
                          <CheckCircleOutlined style={{ color: 'var(--maint-success-fg)', fontSize: 18 }} />
                        )}
                        <div>
                          {machineVerified && (
                            <div className="erp-jc-machine-banner-verified-label">&#10003; Machine Verified</div>
                          )}
                          <div className="erp-jc-machine-banner-title">
                            {selectedMachine.machineName || selectedMachine.name || selectedMachine.machineCode}
                          </div>
                          <div className="erp-jc-machine-banner-sub">
                            Code: {selectedMachine.machineCode || '—'} &bull; Type: {selectedMachine.machineType || '—'} &bull; Location: {selectedMachine.location || '—'}
                          </div>
                          {verifyError && (
                            <div className="erp-jc-machine-banner-error-msg">{verifyError}</div>
                          )}
                        </div>
                      </Space>
                      <Button size="small" type="text" danger onClick={clearMachine}>
                        Change
                      </Button>
                    </div>
                  )}

                  <Form.Item name="companyId" hidden><Input /></Form.Item>
                  <Form.Item name="machineId" hidden rules={[{ required: true, message: 'Machine is required' }]}><Input /></Form.Item>
                </div>

                {/* 2. Issue Details & Quick Complaint Chips */}
                <div className="erp-jc-form-section">
                  <div className="erp-jc-section-header">
                    <span className="erp-jc-section-badge">2</span>
                    <h5 className="erp-jc-section-title">Fault &amp; Complaint Description</h5>
                  </div>

                  {/* 1-Tap Quick Complaint Chips (Mobile Friendly) */}
                  <div className="erp-jc-quick-chips-wrapper">
                    <div className="erp-jc-quick-chips-title">
                      <ThunderboltOutlined style={{ color: '#f59e0b' }} />
                      Quick 1-Tap Complaint Templates (Click to fill):
                    </div>
                    <div className="erp-jc-chips-scroll">
                      {QUICK_COMPLAINTS.map((item, idx) => (
                        <span
                          key={idx}
                          className="erp-jc-quick-chip"
                          onClick={() => handleApplyQuickComplaint(item.text)}
                          title="Click to automatically fill this complaint"
                        >
                          {item.label}
                        </span>
                      ))}
                    </div>
                  </div>

                  <Form.Item
                    name="complaint"
                    label={<span><WarningOutlined style={{ marginRight: 4, color: '#ef4444' }} />Complaint / Issue Summary</span>}
                    rules={[{ required: true, message: 'Complaint summary is required' }]}
                    style={{ marginBottom: 12 }}
                  >
                    <Input.TextArea
                      rows={3}
                      placeholder="Describe the problem, machine symptoms, or breakdown details..."
                    />
                  </Form.Item>

                  {/* Interactive Priority Selector (Cards) */}
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--theme-text-secondary, #94a3b8)', marginBottom: 4 }}>
                      Urgency / Priority Level:
                    </div>
                    <div className="erp-jc-priority-grid">
                      {priorities.map((p) => (
                        <div
                          key={p}
                          className={`erp-jc-priority-pill ${
                            watchedPriority === p ? `erp-jc-priority-pill--active-${p}` : ''
                          }`}
                          onClick={() => form.setFieldValue('priority', p)}
                        >
                          <div style={{ fontSize: 13 }}>{label(p)}</div>
                        </div>
                      ))}
                    </div>
                    <Form.Item name="priority" hidden>
                      <Input />
                    </Form.Item>
                  </div>

                  {/* Maintenance Type & Complaint Category */}
                  <Row gutter={12}>
                    <Col xs={24} sm={12}>
                      <Form.Item
                        name="maintenanceType"
                        label="Maintenance Type"
                        rules={[{ required: true }]}
                      >
                        <Select
                          classNames={{ popup: { root: 'erp-jc-select-dropdown' } }}
                          options={MAINTENANCE_TYPES.map((v) => ({
                            value: v,
                            label: label(v),
                          }))}
                        />
                      </Form.Item>
                    </Col>
                    <Col xs={24} sm={12}>
                      <Form.Item
                        name="complaintCategoryId"
                        label="Complaint Category"
                      >
                        <Select
                          allowClear
                          showSearch
                          optionFilterProp="label"
                          options={categories.map((c) => ({ value: c.id, label: categoryLabel(c) }))}
                          classNames={{ popup: { root: 'erp-jc-select-dropdown' } }}
                          placeholder="Select complaint category"
                          notFoundContent="No categories available"
                        />
                      </Form.Item>
                    </Col>
                  </Row>
                </div>

                {/* 3. Additional Technical Notes & Observations (Optional) */}
                <div className="erp-jc-form-section">
                  <div className="erp-jc-section-header">
                    <span className="erp-jc-section-badge">3</span>
                    <h5 className="erp-jc-section-title">Additional Technical Notes &amp; Observations (Optional)</h5>
                  </div>

                  <Form.Item
                    name="description"
                    label={<span><FileTextOutlined style={{ marginRight: 4 }} />Operator / Supervisor Notes (Optional)</span>}
                    style={{ marginBottom: 4 }}
                  >
                    <Input.TextArea
                      rows={2}
                      placeholder="Any supplementary technical observations, safety precautions, or symptoms..."
                    />
                  </Form.Item>

                  {can('maintenance.category.manage') && (
                    <div style={{ marginTop: 8 }}>
                      <Button
                        type="link"
                        size="small"
                        onClick={() => setCategoryModalOpen(true)}
                        style={{ padding: 0 }}
                      >
                        + Create New Complaint Category
                      </Button>
                    </div>
                  )}
                </div>
                <div style={{ height: isMobile ? 20 : 180 }} aria-hidden="true" />
              </Form>

              {/* Floating Quick Mouse Slide Controller */}
              {!isMobile && (
                <div
                  style={{
                    position: 'sticky',
                    bottom: 4,
                    display: 'flex',
                    justifyContent: 'flex-end',
                    pointerEvents: 'none',
                    zIndex: 25,
                    marginTop: -38,
                  }}
                >
                  <div
                    style={{
                      pointerEvents: 'auto',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      background: 'rgba(15, 23, 42, 0.92)',
                      border: '1.5px solid #3b82f6',
                      borderRadius: 20,
                      padding: '3px 10px',
                      boxShadow: '0 4px 16px rgba(0, 0, 0, 0.6)',
                      backdropFilter: 'blur(8px)',
                    }}
                  >
                    <Button
                      size="small"
                      type="primary"
                      shape="circle"
                      icon={<DownOutlined style={{ fontSize: 11 }} />}
                      onClick={() => formPaneRef.current?.scrollBy({ top: 240, behavior: 'smooth' })}
                      title="Click to slide down with mouse"
                      style={{ width: 24, height: 24, minWidth: 24, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    />
                    <Button
                      size="small"
                      type="default"
                      shape="circle"
                      icon={<UpOutlined style={{ fontSize: 11 }} />}
                      onClick={() => formPaneRef.current?.scrollBy({ top: -240, behavior: 'smooth' })}
                      title="Click to slide up with mouse"
                      style={{ width: 24, height: 24, minWidth: 24, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                    />
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#60a5fa', userSelect: 'none', paddingRight: 2 }}>
                      Mouse Slide
                    </span>
                  </div>
                </div>
              )}
            </div>
            )}

            {/* ── Dedicated Interactive Vertical Slider Rail (Between Left & Right Panes) ── */}
            {!isMobile && (
              <div
                className="erp-jc-custom-slider-rail"
                style={{
                  height: isMaximized
                    ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                    : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
                  maxHeight: isMaximized
                    ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                    : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
                }}
              >
                <button
                  type="button"
                  className="erp-jc-slider-arrow-btn"
                  onClick={() => formPaneRef.current?.scrollBy({ top: -200, behavior: 'smooth' })}
                  title="Slide Up"
                  aria-label="Slide Up"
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
                  title="Slide Down"
                  aria-label="Slide Down"
                >
                  ▼
                </button>
              </div>
            )}

            {/* ── Right Live Sheet Preview Pane (Collapsible via Toggle Button) ── */}
            {(!isMobile ? showPreviewPane : mobileActiveTab === 'preview') && (
              <div
                ref={previewPaneRef}
                onScroll={handlePreviewScroll}
                className="erp-jc-preview-pane"
                style={{
                  flex: isMobile ? '1 1 0%' : undefined,
                  height: isMobile
                    ? '100%'
                    : isMaximized
                    ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                    : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
                  minHeight: 0,
                  maxHeight: isMobile
                    ? '100%'
                    : isMaximized
                    ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                    : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
                  overflowY: 'scroll',
                  overflowX: 'hidden',
                  WebkitOverflowScrolling: 'touch',
                  width: isMobile ? '100%' : undefined,
                  maxWidth: isMobile ? '100%' : 445,
                  display: isMobile && mobileActiveTab !== 'preview' ? 'none' : 'block',
                  boxSizing: 'border-box',
                }}
              >
              {/* Readiness Progress Meter */}
              <div className="erp-jc-completion-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text, #ffffff)' }}>Form Completion</span>
                  <Tag color={completionStats.isReady ? 'green' : 'orange'} style={{ borderRadius: 10, margin: 0, fontWeight: 600 }}>
                    {completionStats.isReady ? 'Ready to Submit' : `${completionStats.score}/${completionStats.total} Complete`}
                  </Tag>
                </div>
                <Progress
                  percent={completionStats.percent}
                  size="small"
                  strokeColor={completionStats.isReady ? '#10b981' : '#2563eb'}
                  showInfo={false}
                />
              </div>

              {/* Live Job Card Ticket Card */}
              <div className="erp-jc-live-ticket">
                {/* Ticket Header */}
                <div className="erp-jc-ticket-header">
                  <div>
                    <div className="erp-jc-ticket-code">
                      <BarcodeOutlined />
                      #JC-DRAFT
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', marginTop: 2 }}>
                      Status: <Tag color="blue" style={{ fontSize: 10, margin: 0, padding: '0 4px', height: 18, lineHeight: '16px' }}>OPEN</Tag>
                    </div>
                  </div>

                  {/* Priority Tag */}
                  <Tag
                    color={
                      watchedPriority === 'CRITICAL'
                        ? 'red'
                        : watchedPriority === 'HIGH'
                        ? 'orange'
                        : watchedPriority === 'LOW'
                        ? 'default'
                        : 'blue'
                    }
                    style={{
                      fontWeight: 700,
                      fontSize: 12,
                      padding: '2px 8px',
                      borderRadius: 12,
                      margin: 0,
                    }}
                  >
                    {watchedPriority}
                  </Tag>
                </div>

                {/* Ticket Body */}
                <div className="erp-jc-ticket-body">
                  {/* Maintenance Type */}
                  <div className="erp-jc-ticket-row">
                    <span className="erp-jc-ticket-label">Maintenance Classification</span>
                    <div>
                      <Tag color="purple" style={{ fontWeight: 600 }}>
                        {label(watchedMaintenanceType)}
                      </Tag>
                    </div>
                  </div>

                  {/* Asset Details */}
                  <div className="erp-jc-ticket-row">
                    <span className="erp-jc-ticket-label">Equipment / Target Asset</span>
                    <div className="erp-jc-ticket-val">
                      {selectedMachine ? (
                        <span>
                          <BuildOutlined style={{ color: 'var(--maint-info-fg)', marginRight: 6 }} />
                          {selectedMachine.machineName || selectedMachine.name || selectedMachine.machineCode}
                          {selectedMachine.machineCode && (
                            <Tag color="cyan" style={{ marginLeft: 6, fontSize: 11 }}>
                              {selectedMachine.machineCode}
                            </Tag>
                          )}
                        </span>
                      ) : (
                        <Text type="secondary" style={{ fontStyle: 'italic', fontWeight: 400 }}>
                          No machine selected yet
                        </Text>
                      )}
                    </div>
                    {(watchedMachineBarcode || selectedMachine?.qrPayload || selectedMachine?.machineCode) && (
                      <div
                        style={{
                          marginTop: 6,
                          padding: '6px 10px',
                          borderRadius: 8,
                          background: 'var(--theme-surface-alt)',
                          border: '1px solid var(--theme-border)',
                          fontSize: 11,
                          color: 'var(--theme-text-secondary)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          wordBreak: 'break-all',
                        }}
                      >
                        <span>
                          <BarcodeOutlined style={{ color: 'var(--maint-info-fg)', marginRight: 5 }} />
                          <strong>Machine Barcode (Auto):</strong>{' '}
                          <code>{watchedMachineBarcode || selectedMachine?.qrPayload || selectedMachine?.machineCode}</code>
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Location Hierarchy */}
                  <div className="erp-jc-ticket-row">
                    <span className="erp-jc-ticket-label">Location &amp; Hierarchy</span>
                    <div style={{ fontSize: 12, color: 'var(--theme-text, #cbd5e1)' }}>
                      <strong>{resolvedDivisionName}</strong> ➔ {resolvedSectionName}
                      {resolvedDepartmentName && resolvedDepartmentName !== 'Department' ? ` ➔ ${resolvedDepartmentName}` : ''}
                    </div>
                  </div>

                  {/* Complaint Quotation Box */}
                  <div className="erp-jc-ticket-row">
                    <span className="erp-jc-ticket-label">Reported Fault / Complaint</span>
                    <div
                      className={`erp-jc-ticket-complaint-box ${
                        !watchedComplaint.trim() ? 'erp-jc-ticket-complaint-box--empty' : ''
                      }`}
                    >
                      {watchedComplaint.trim() || 'Waiting for complaint summary to be typed or selected...'}
                    </div>
                  </div>

                  {/* Category Tags */}
                  {(resolvedComplaintCatName || resolvedRootCatName || resolvedFailureCatName) && (
                    <div className="erp-jc-ticket-row">
                      <span className="erp-jc-ticket-label">Classification Tags</span>
                      <Space wrap size={[4, 4]}>
                        {resolvedComplaintCatName && <Tag color="blue">{resolvedComplaintCatName}</Tag>}
                        {resolvedRootCatName && <Tag color="geekblue">Root: {resolvedRootCatName}</Tag>}
                        {resolvedFailureCatName && <Tag color="volcano">Fail: {resolvedFailureCatName}</Tag>}
                      </Space>
                    </div>
                  )}

                  {/* Description / Extra Notes */}
                  {watchedDescription.trim() && (
                    <div className="erp-jc-ticket-row">
                      <span className="erp-jc-ticket-label">Additional Technical Notes</span>
                      <div className="erp-jc-ticket-notes">
                        {watchedDescription}
                      </div>
                    </div>
                  )}

                  {/* Meta Grid */}
                  <div className="erp-jc-ticket-meta-grid">
                    <div>
                      <span className="erp-jc-ticket-label">Reported By</span>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--theme-text)', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <UserOutlined style={{ color: 'var(--maint-info-fg)' }} />
                        {user?.displayName || user?.email || 'Logged User'}
                      </div>
                    </div>
                    <div>
                      <span className="erp-jc-ticket-label">Date &amp; Time</span>
                      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--theme-text)', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <ClockCircleOutlined style={{ color: '#16a34a' }} />
                        {dayjs().format('DD MMM, hh:mm A')}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* ── Machine Maintenance History & Intelligence Panel (In Right View Sheet) ── */}
              <div
                className="erp-jc-machine-history-panel"
                style={{
                  marginTop: 14,
                  borderRadius: 14,
                  background: 'var(--theme-surface)',
                  border: '1.5px solid var(--theme-border)',
                  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.06)',
                  overflow: 'hidden',
                }}
              >
                {/* History Header */}
                <div
                  style={{
                    padding: '11px 14px',
                    background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
                    color: '#ffffff',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ClockCircleOutlined style={{ color: '#38bdf8', fontSize: 15 }} />
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.02em', color: '#ffffff' }}>
                        MACHINE JOB CARD HISTORY
                      </div>
                      <div style={{ fontSize: 10, color: '#94a3b8' }}>
                        {selectedMachine
                          ? `${selectedMachine.machineCode || ''} — ${selectedMachine.machineName || selectedMachine.name || ''}`
                          : 'Select a machine to view past job cards & recurring faults'}
                      </div>
                    </div>
                  </div>
                  {activeMachineIdForHistory && (
                    <Space size={6}>
                      <Tag color="cyan" style={{ margin: 0, fontWeight: 700, borderRadius: 10 }}>
                        Total: {machineHistoryStats.totalCount} Job Cards
                      </Tag>
                      {machineHistoryStats.totalCount > 0 && (
                        <Button
                          size="small"
                          type="primary"
                          icon={<EyeOutlined />}
                          style={{ fontSize: 11, height: 24, padding: '0 8px', borderRadius: 8 }}
                          onClick={() => {
                            setSelectedHistoryCard(machineHistoryStats.lastCard);
                            setHistoryModalOpen(true);
                          }}
                        >
                          Full History
                        </Button>
                      )}
                    </Space>
                  )}
                </div>

                {/* History Body */}
                <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {!activeMachineIdForHistory ? (
                    <div
                      style={{
                        padding: '16px 12px',
                        textAlign: 'center',
                        borderRadius: 10,
                        background: 'var(--theme-surface-alt)',
                        border: '1px dashed var(--theme-border)',
                        color: 'var(--theme-text-muted)',
                        fontSize: 12,
                      }}
                    >
                      <BuildOutlined style={{ fontSize: 22, color: 'var(--maint-info-fg)', marginBottom: 6, display: 'block' }} />
                      <div style={{ fontWeight: 600 }}>No Machine Selected Yet</div>
                      <div style={{ fontSize: 11, marginTop: 4 }}>
                        Select a machine on the left to inspect its past Job Cards, monthly counts, and repeated issues.
                      </div>
                    </div>
                  ) : machineHistoryLoading ? (
                    <div style={{ padding: '18px 12px', textAlign: 'center', color: 'var(--theme-text-secondary)', fontSize: 12 }}>
                      Loading machine job card history...
                    </div>
                  ) : machineHistoryStats.totalCount === 0 ? (
                    <div
                      style={{
                        padding: '14px 12px',
                        textAlign: 'center',
                        borderRadius: 10,
                        background: 'var(--theme-surface-alt)',
                        border: '1px dashed var(--theme-border)',
                        color: 'var(--theme-text-secondary)',
                        fontSize: 12,
                      }}
                    >
                      <CheckCircleOutlined style={{ fontSize: 20, color: '#10b981', marginBottom: 4, display: 'block' }} />
                      <strong>No previous Job Cards found for this machine.</strong>
                      <div style={{ fontSize: 11, color: 'var(--theme-text-muted)', marginTop: 2 }}>
                        This will be the first Job Card logged for this machine.
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* 0. Machine Maintenance Cost & Spend Rollup (Monthly / Quarterly / Total) */}
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            padding: '8px 10px',
                            borderRadius: 9,
                            background: 'var(--theme-surface-alt)',
                            border: '1px solid var(--theme-border)',
                          }}
                        >
                          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase' }}>
                            This Month Spend
                          </div>
                          <div style={{ fontSize: 13, fontWeight: 800, color: '#38bdf8', marginTop: 2 }}>
                            Rs. {machineHistoryStats.thisMonthSpend.toLocaleString('en-PK')}
                          </div>
                        </div>
                        <div
                          style={{
                            padding: '8px 10px',
                            borderRadius: 9,
                            background: 'var(--theme-surface-alt)',
                            border: '1px solid var(--theme-border)',
                          }}
                        >
                          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase' }}>
                            This Quarter (3M)
                          </div>
                          <div style={{ fontSize: 13, fontWeight: 800, color: '#f59e0b', marginTop: 2 }}>
                            Rs. {machineHistoryStats.thisQuarterSpend.toLocaleString('en-PK')}
                          </div>
                        </div>
                        <div
                          style={{
                            padding: '8px 10px',
                            borderRadius: 9,
                            background: 'var(--theme-surface-alt)',
                            border: '1px solid var(--theme-border)',
                          }}
                        >
                          <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase' }}>
                            Total Machine Spend
                          </div>
                          <div style={{ fontSize: 13, fontWeight: 800, color: '#10b981', marginTop: 2 }}>
                            Rs. {machineHistoryStats.lifetimeSpend.toLocaleString('en-PK')}
                          </div>
                        </div>
                      </div>

                      {/* 1. Last Job Card Summary Box */}
                      {machineHistoryStats.lastCard && (
                        <div
                          onClick={() => {
                            setSelectedHistoryCard(machineHistoryStats.lastCard);
                            setHistoryModalOpen(true);
                          }}
                          style={{
                            padding: '10px 12px',
                            borderRadius: 10,
                            background: 'var(--theme-surface-alt)',
                            border: '1px solid rgba(59, 130, 246, 0.35)',
                            borderLeft: '4px solid #3b82f6',
                            cursor: 'pointer',
                            transition: 'all 0.15s ease',
                          }}
                          title="Click to view full details of the last Job Card"
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 4 }}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: '#3b82f6', textTransform: 'uppercase' }}>
                              ⏱️ Last Job Card:
                            </span>
                            <Space size={4}>
                              <Tag color="green" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                                Rs. {getCardPartsCost(machineHistoryStats.lastCard).toLocaleString('en-PK')}
                              </Tag>
                              <Tag color="geekblue" style={{ margin: 0, fontSize: 10, fontWeight: 600 }}>
                                {machineHistoryStats.lastCardDaysAgo}
                              </Tag>
                            </Space>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 5 }}>
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: 13, color: 'var(--theme-text)' }}>
                              {machineHistoryStats.lastCard.jobCardNo ||
                                machineHistoryStats.lastCard.jobCardNumber ||
                                machineHistoryStats.lastCard.code ||
                                '#JC'}
                            </span>
                            <Space size={4}>
                              <Tag color="blue" style={{ margin: 0, fontSize: 10 }}>
                                {machineHistoryStats.lastCard.currentStatus || machineHistoryStats.lastCard.status || 'OPEN'}
                              </Tag>
                              <span style={{ fontSize: 11, color: 'var(--theme-text-secondary)', fontWeight: 600 }}>
                                {dayjs(machineHistoryStats.lastCard.requestedAt || machineHistoryStats.lastCard.createdAt).format(
                                  'DD-MMM-YYYY',
                                )}
                              </span>
                            </Space>
                          </div>
                          <div
                            style={{
                              fontSize: 12,
                              color: 'var(--theme-text-secondary)',
                              marginTop: 4,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            <strong>Fault:</strong> {machineHistoryStats.lastCard.complaint || '—'}
                          </div>
                        </div>
                      )}

                      {/* 2. Monthly & Quarterly Breakdown Pills */}
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: 'var(--theme-text-muted)',
                            textTransform: 'uppercase',
                            marginBottom: 6,
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                          }}
                        >
                          <span>📅 Monthly &amp; Quarterly Job Card Breakdown</span>
                          {(historyMonthFilter || historyRepeatFilter) && (
                            <Button
                              type="link"
                              size="small"
                              style={{ padding: 0, height: 'auto', fontSize: 11 }}
                              onClick={() => {
                                setHistoryMonthFilter(null);
                                setHistoryRepeatFilter(null);
                              }}
                            >
                              Show All ({machineHistoryStats.totalCount})
                            </Button>
                          )}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {machineHistoryStats.monthlyBreakdown.map((m) => {
                            const isSelected = historyMonthFilter === m.monthKey;
                            return (
                              <div
                                key={m.monthKey}
                                onClick={() => setHistoryMonthFilter(isSelected ? null : m.monthKey)}
                                style={{
                                  padding: '5px 10px',
                                  borderRadius: 8,
                                  background: isSelected ? 'rgba(37, 99, 235, 0.16)' : 'var(--theme-surface-alt)',
                                  border: isSelected ? '1.5px solid #3b82f6' : '1px solid var(--theme-border)',
                                  cursor: 'pointer',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  fontSize: 11,
                                  fontWeight: 600,
                                  color: 'var(--theme-text)',
                                }}
                                title={`Click to filter job cards for ${m.label}`}
                              >
                                <span>{m.label}</span>
                                <Tag color={isSelected ? 'blue' : 'cyan'} style={{ margin: 0, fontWeight: 700, fontSize: 11 }}>
                                  {m.count} {m.count === 1 ? 'Job Card' : 'Job Cards'}
                                </Tag>
                                {m.totalCost > 0 && (
                                  <Tag color="green" style={{ margin: 0, fontWeight: 700, fontSize: 10 }}>
                                    Rs. {m.totalCost.toLocaleString('en-PK')}
                                  </Tag>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* 3. Repeated / Recurring Faults Alert at Top */}
                      {machineHistoryStats.repeatedIssues.length > 0 && (
                        <div
                          style={{
                            padding: '10px 12px',
                            borderRadius: 10,
                            background: 'rgba(239, 68, 68, 0.08)',
                            border: '1.5px solid rgba(239, 68, 68, 0.35)',
                            borderLeft: '4px solid #ef4444',
                          }}
                        >
                          <div
                            style={{
                              fontSize: 11,
                              fontWeight: 800,
                              color: '#ef4444',
                              textTransform: 'uppercase',
                              marginBottom: 6,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 5,
                            }}
                          >
                            <WarningOutlined />
                            <span>REPEATED FAULTS ON THIS MACHINE</span>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {machineHistoryStats.repeatedIssues.map((rep) => {
                              const isSelected = historyRepeatFilter === rep.key;
                              return (
                                <div
                                  key={rep.key}
                                  onClick={() => {
                                    setHistoryRepeatFilter(isSelected ? null : rep.key);
                                    setSelectedHistoryCard(rep.cards[0]);
                                    setHistoryModalOpen(true);
                                  }}
                                  style={{
                                    padding: '6px 9px',
                                    borderRadius: 7,
                                    background: 'var(--theme-surface)',
                                    border: isSelected ? '1.5px solid #ef4444' : '1px solid var(--theme-border)',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 3,
                                  }}
                                  title="Click to inspect all job cards for this repeated issue"
                                >
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text)' }}>
                                      {rep.title}
                                    </span>
                                    <Tag color="red" style={{ margin: 0, fontWeight: 800, fontSize: 10 }}>
                                      {rep.count}x Repeated
                                    </Tag>
                                  </div>
                                  <div style={{ fontSize: 10, color: 'var(--theme-text-muted)', fontFamily: 'monospace' }}>
                                    Tickets: {rep.cardNumbers.join(', ')}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* 4. Complete Clickable List of Previous Job Cards */}
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: 'var(--theme-text-muted)',
                            textTransform: 'uppercase',
                            marginBottom: 6,
                          }}
                        >
                          📋 Previous Job Cards List — Click any card for full history ({machineHistoryStats.filteredCards.length})
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {machineHistoryStats.filteredCards.map((card, idx) => {
                            const jcNo = card.jobCardNo || card.jobCardNumber || card.code || `#JC-${idx + 1}`;
                            const isRepeated = card.id && machineHistoryStats.repeatedCardIds.has(String(card.id));
                            const repeatCount = card.id ? machineHistoryStats.cardRepeatCountMap.get(String(card.id)) : 0;
                            const statusStr = card.currentStatus || card.status || 'OPEN';
                            const cardCost = getCardPartsCost(card);
                            return (
                              <div
                                key={card.id || idx}
                                onClick={() => {
                                  setSelectedHistoryCard(card);
                                  setHistoryModalOpen(true);
                                }}
                                style={{
                                  padding: '9px 11px',
                                  borderRadius: 9,
                                  background: 'var(--theme-surface-alt)',
                                  border: isRepeated
                                    ? '1px solid rgba(239, 68, 68, 0.45)'
                                    : '1px solid var(--theme-border)',
                                  cursor: 'pointer',
                                  transition: 'all 0.15s ease',
                                }}
                                title="Click to open complete Job Card history popup"
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <Space size={5}>
                                    <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: 12, color: 'var(--maint-info-fg)' }}>
                                      {jcNo}
                                    </span>
                                    {isRepeated && (
                                      <Tag color="volcano" style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                                        ↻ Repeated ({repeatCount}x)
                                      </Tag>
                                    )}
                                    <Tag color={cardCost > 0 ? 'green' : 'default'} style={{ margin: 0, fontSize: 10, fontWeight: 700 }}>
                                      Rs. {cardCost.toLocaleString('en-PK')}
                                    </Tag>
                                  </Space>
                                  <Space size={4}>
                                    <Tag
                                      color={
                                        statusStr === 'CLOSED' || statusStr === 'COMPLETED' || statusStr === 'APPROVED'
                                          ? 'green'
                                          : statusStr === 'IN_PROGRESS'
                                          ? 'geekblue'
                                          : statusStr === 'REJECTED'
                                          ? 'red'
                                          : 'blue'
                                      }
                                      style={{ margin: 0, fontSize: 10 }}
                                    >
                                      {statusStr}
                                    </Tag>
                                    <span style={{ fontSize: 11, color: 'var(--theme-text-muted)', fontWeight: 600 }}>
                                      {dayjs(card.requestedAt || card.createdAt).format('DD-MMM-YYYY')}
                                    </span>
                                  </Space>
                                </div>
                                <div
                                  style={{
                                    fontSize: 12,
                                    color: 'var(--theme-text)',
                                    marginTop: 4,
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    gap: 8,
                                  }}
                                >
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {card.complaint || 'No complaint summary'}
                                  </span>
                                  <span style={{ fontSize: 11, color: '#3b82f6', fontWeight: 700, flexShrink: 0 }}>
                                    View ↗
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
              <div style={{ height: isMobile ? 20 : 150 }} aria-hidden="true" />
            </div>
          )}

            {/* ── Dedicated Interactive Vertical Slider Rail for Right Preview Pane (Far Right Edge) ── */}
            {!isMobile && showPreviewPane && (
              <div
                className="erp-jc-custom-slider-rail erp-jc-preview-slider-rail"
                style={{
                  height: isMaximized
                    ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                    : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
                  maxHeight: isMaximized
                    ? 'calc(min(90vh, calc(100vh - 40px)) - 136px)'
                    : `calc(min(${customSize?.height || DEFAULT_DESKTOP_HEIGHT}px, 82vh) - 136px)`,
                }}
              >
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
        </div>

          {/* Modal Bottom Footer Actions */}
          <div
            className="erp-jc-footer"
            style={{
              flexShrink: 0,
              boxSizing: 'border-box',
              marginTop: 0,
              position: 'relative',
              width: '100%',
              zIndex: 1000,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flex: isMobile ? '0 0 auto' : undefined,
              }}
            >
              <Button onClick={requestClose}>
                {isMobile ? 'Cancel' : 'Cancel & Return'}
              </Button>
              <Button
                icon={<ReloadOutlined />}
                onClick={() => {
                  form.resetFields();
                  setSelectedMachine(null);
                  setLookupCode('');
                }}
              >
                {isMobile ? 'Reset' : 'Reset Form'}
              </Button>
              {!isMobile && (
                <Button
                  icon={showPreviewPane ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                  onClick={() => setShowPreviewPane((v) => !v)}
                >
                  {showPreviewPane ? 'Hide Detail Sheet' : 'Show Detail Sheet'}
                </Button>
              )}
            </div>

            <Button
              type="primary"
              size="large"
              icon={<CheckCircleOutlined />}
              loading={loading}
              disabled={!completionStats.isReady}
              onClick={() => form.submit()}
              style={{
                flex: isMobile ? '1 1 auto' : undefined,
                minWidth: isMobile ? 0 : 170,
                fontWeight: 700,
                borderRadius: 10,
                backgroundColor: completionStats.isReady ? '#2563eb' : undefined,
                boxShadow: completionStats.isReady ? '0 4px 12px rgba(37, 99, 235, 0.35)' : undefined,
              }}
            >
              Submit Job Card
            </Button>
          </div>

          {!isMobile && !isMaximized && (
            <>
              {/* Right edge resize handle */}
              <div
                className="erp-jc-resize-edge-r"
                onMouseDown={(e) => handleResizeStart(e, 'width')}
                title="Drag to resize width"
              />
              {/* Bottom edge resize handle */}
              <div
                className="erp-jc-resize-edge-b"
                onMouseDown={(e) => handleResizeStart(e, 'height')}
                title="Drag to resize height"
              />
              {/* Bottom-right corner resize handle */}
              <div
                className="erp-jc-resize-handle"
                onMouseDown={(e) => handleResizeStart(e, 'both')}
                title="Drag to resize window"
              >
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M10 2L2 10M10 6L6 10M10 10L10 10.01" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
                </svg>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* Add Complaint Category Modal */}
      <Modal
        title="Add Complaint Category"
        wrapClassName="erp-jc-dialog-wrap"
        open={categoryModalOpen}
        zIndex={1500}
        confirmLoading={categorySaving}
        onCancel={() => {
          setCategoryModalOpen(false);
          categoryForm.resetFields();
        }}
        onOk={() => categoryForm.submit()}
        width={isMobile ? 'calc(100vw - 24px)' : 520}
        style={isMobile ? { top: 20, margin: '0 auto', maxWidth: 'calc(100vw - 24px)' } : undefined}
      >
        <Form form={categoryForm} layout="vertical" onFinish={saveCategory}>
          <Form.Item
            name="name"
            label="Category name"
            rules={[{ required: true, message: 'Category name is required' }]}
          >
            <Input placeholder="e.g. Electrical Fault, Mechanical Wear" />
          </Form.Item>
          <Form.Item name="code" label="Category code">
            <Input placeholder="e.g. CAT-ELEC, CAT-MECH" />
          </Form.Item>
          <Form.Item name="description" label="Description">
            <Input.TextArea rows={3} placeholder="Describe this complaint category..." />
          </Form.Item>
        </Form>
      </Modal>

      {/* ── Submission Confirmation Popup Modal ── */}
      <Modal
        wrapClassName="erp-jc-dialog-wrap"
        open={confirmModalOpen}
        zIndex={1500}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ToolOutlined style={{ color: 'var(--maint-info-fg)', fontSize: 18 }} />
            <span style={{ fontWeight: 700, fontSize: 16 }}>Confirm Job Card Submission</span>
          </div>
        }
        onCancel={() => {
          if (!loading) {
            setConfirmModalOpen(false);
            setSubmitError(null);
          }
        }}
        footer={[
          <Button key="back" onClick={() => setConfirmModalOpen(false)} disabled={loading}>
            Cancel & Review
          </Button>,
          <Button
            key="submit"
            type="primary"
            loading={loading}
            icon={<CheckCircleOutlined />}
            style={{ backgroundColor: '#2563eb', borderColor: '#2563eb', color: '#ffffff', fontWeight: 700 }}
            onClick={handleConfirmSave}
          >
            Yes, Confirm & Submit
          </Button>,
        ]}
        width={isMobile ? 'calc(100vw - 24px)' : 540}
        style={isMobile ? { top: 20, margin: '0 auto', maxWidth: 'calc(100vw - 24px)' } : undefined}
      >
        <div style={{ padding: '8px 0' }}>
          <p style={{ color: 'var(--theme-text-secondary, #94a3b8)', marginBottom: 14, fontSize: 13 }}>
            Please review the ticket summary below. Once confirmed, this job card will be officially logged and queued for maintenance.
          </p>

          <div
            style={{
              background: 'var(--theme-surface-alt, #0f172a)',
              border: '1px solid var(--theme-border, #1e293b)',
              borderRadius: 10,
              padding: '12px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              marginBottom: 14,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #64748b)', fontWeight: 600 }}>TARGET MACHINE</span>
              <Tag color="cyan" style={{ margin: 0, fontWeight: 600 }}>
                {selectedMachine?.machineCode || '—'}
              </Tag>
            </div>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--theme-text, #ffffff)' }}>
              {selectedMachine?.machineName || selectedMachine?.name || selectedMachine?.machineCode || 'Asset'}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #64748b)', fontWeight: 600 }}>CLASSIFICATION</span>
              <Space size={4}>
                <Tag color="purple">{label(pendingPayload?.maintenanceType)}</Tag>
                <Tag color={pendingPayload?.priority === 'CRITICAL' ? 'red' : 'blue'}>{pendingPayload?.priority}</Tag>
              </Space>
            </div>

            <div style={{ marginTop: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #64748b)', fontWeight: 600 }}>REPORTED COMPLAINT</span>
              <div
                style={{
                  background: 'var(--maint-danger-bg)',
                  borderLeft: '3px solid var(--maint-danger-fg)',
                  padding: '8px 12px',
                  borderRadius: 4,
                  fontSize: 12,
                  color: 'var(--maint-danger-fg)',
                  fontStyle: 'italic',
                  marginTop: 4,
                }}
              >
                "{pendingPayload?.complaint}"
              </div>
            </div>
          </div>

          {/* Any error displayed inside popup as requested */}
          {submitError && (
            <Alert
              type="error"
              showIcon
              message="Failed to create Job Card"
              description={submitError}
              style={{ marginTop: 12, borderRadius: 8 }}
            />
          )}
        </div>
      </Modal>

      {/* ── Success Dialog Modal ── */}
      <Modal
        wrapClassName="erp-jc-dialog-wrap"
        open={successModalOpen}
        zIndex={1500}
        closable={true}
        onCancel={() => {
          setSuccessModalOpen(false);
          handleClose();
        }}
        footer={null}
        width={isMobile ? 'calc(100vw - 24px)' : 480}
        style={isMobile ? { top: 20, margin: '0 auto', maxWidth: 'calc(100vw - 24px)' } : undefined}
      >
        <div style={{ textAlign: 'center', padding: '20px 14px' }}>
          <div
            style={{
              width: 58,
              height: 58,
              borderRadius: '50%',
              background: 'rgba(16, 185, 129, 0.15)',
              border: '2px solid #10b981',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 14px',
              color: 'var(--maint-success-fg)',
              fontSize: 28,
            }}
          >
            <CheckCircleOutlined />
          </div>

          <h3 style={{ fontSize: 18, fontWeight: 700, margin: '0 0 6px 0', color: 'var(--theme-text, #ffffff)' }}>
            Job Card Created Successfully!
          </h3>

          <p style={{ color: 'var(--theme-text-muted, #94a3b8)', marginBottom: 18, fontSize: 13 }}>
            Ticket has been assigned to the maintenance queue and is ready for repair work.
          </p>

          <div
            style={{
              background: 'var(--theme-surface-alt, #0f172a)',
              border: '1px solid var(--theme-border, #1e293b)',
              borderRadius: 10,
              padding: '12px 16px',
              marginBottom: 20,
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--theme-text-muted, #64748b)', fontWeight: 600 }}>TICKET NUMBER:</span>
              <Space size={4}>
                <span style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--maint-info-fg)', fontSize: 14 }}>
                  #{createdTicket?.jobCardNo || createdTicket?.id}
                </span>
                <Tooltip title="Copy ticket code">
                  <Button
                    type="text"
                    size="small"
                    icon={<CopyOutlined style={{ color: 'var(--maint-info-fg)' }} />}
                    onClick={() => {
                      navigator.clipboard?.writeText(createdTicket?.jobCardNo || createdTicket?.id || '');
                      message.info('Ticket code copied to clipboard!');
                    }}
                  />
                </Tooltip>
              </Space>
            </div>
            <div style={{ fontSize: 13, color: 'var(--theme-text, #ffffff)', fontWeight: 600 }}>
              Asset: {selectedMachine?.machineName || selectedMachine?.name} ({selectedMachine?.machineCode})
            </div>
          </div>

          <Space size={12} wrap style={{ justifyContent: 'center' }}>
            <Button
              onClick={() => {
                setSuccessModalOpen(false);
                form.resetFields();
                setSelectedMachine(null);
                setLookupCode('');
              }}
            >
              + Open Another Job Card
            </Button>
            <Button
              type="primary"
              style={{ backgroundColor: '#10b981', borderColor: '#10b981', color: '#ffffff', fontWeight: 700 }}
              onClick={() => {
                setSuccessModalOpen(false);
                handleClose();
              }}
            >
              Done / OK
            </Button>
          </Space>
        </div>
      </Modal>

      {/* ── Machine Job Card Complete History & Detail Popup Modal (2028 Executive Bento Design) ── */}
      <Modal
        wrapClassName="erp-jc-dialog-wrap"
        open={historyModalOpen}
        zIndex={1550}
        onCancel={() => setHistoryModalOpen(false)}
        footer={[
          <Button
            key="close"
            type="primary"
            style={{ fontWeight: 700, borderRadius: 8, padding: '0 20px', height: 36 }}
            onClick={() => setHistoryModalOpen(false)}
          >
            Close History Popup
          </Button>,
        ]}
        title={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingRight: 28, flexWrap: 'wrap', gap: 8 }}>
            <Space size={8}>
              <ClockCircleOutlined style={{ color: 'var(--maint-info-fg)', fontSize: 18 }} />
              <span style={{ fontWeight: 800, fontSize: 15 }}>
                Machine Complete Job Card History —{' '}
                {selectedMachine?.machineCode || selectedHistoryCard?.machine?.machineCode || ''}{' '}
                {selectedMachine?.machineName || selectedMachine?.name || selectedHistoryCard?.machine?.name || ''}
              </span>
            </Space>
            <Tag color="cyan" style={{ margin: 0, fontWeight: 700, borderRadius: 12, padding: '2px 10px' }}>
              Total: {machineHistoryStats.totalCount} Job Cards
            </Tag>
          </div>
        }
        width={isMobile ? 'calc(100vw - 20px)' : 840}
        style={isMobile ? { top: 16, margin: '0 auto' } : { top: 28 }}
      >
        {selectedHistoryCard ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '74vh', overflowY: 'auto', paddingRight: 4 }}>
            {/* 1. Selected Job Card Executive Hero Card */}
            <div
              style={{
                padding: '14px 16px',
                borderRadius: 14,
                background: 'var(--theme-surface-alt)',
                border: '1.5px solid var(--theme-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              {/* Top Meta Strip */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                  paddingBottom: 10,
                  borderBottom: '1px solid var(--theme-border)',
                }}
              >
                <Space size={8} wrap>
                  <span
                    style={{
                      fontFamily: 'monospace',
                      fontSize: 15,
                      fontWeight: 800,
                      color: '#38bdf8',
                      background: '#0f172a',
                      padding: '3px 10px',
                      borderRadius: 7,
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                    }}
                  >
                    {selectedHistoryCard.jobCardNo || selectedHistoryCard.jobCardNumber || selectedHistoryCard.code || '#JC'}
                  </span>
                  <Tag color="blue" style={{ fontWeight: 700, margin: 0, borderRadius: 6 }}>
                    {selectedHistoryCard.currentStatus || selectedHistoryCard.status || 'OPEN'}
                  </Tag>
                  <Tag
                    color={
                      selectedHistoryCard.priority === 'CRITICAL'
                        ? 'red'
                        : selectedHistoryCard.priority === 'HIGH'
                        ? 'orange'
                        : 'geekblue'
                    }
                    style={{ fontWeight: 700, margin: 0, borderRadius: 6 }}
                  >
                    {selectedHistoryCard.priority || 'MEDIUM'}
                  </Tag>
                  <Tag color="purple" style={{ fontWeight: 600, margin: 0, borderRadius: 6 }}>
                    {label(selectedHistoryCard.maintenanceType || 'BREAKDOWN')}
                  </Tag>
                  <Tag color="green" style={{ fontWeight: 800, margin: 0, borderRadius: 6, fontSize: 12 }}>
                    Job Card Cost: Rs. {getCardPartsCost(selectedHistoryCard).toLocaleString('en-PK')}
                  </Tag>
                </Space>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--theme-text-secondary)' }}>
                  <ClockCircleOutlined style={{ marginRight: 5, color: 'var(--maint-info-fg)' }} />
                  Opened: {dayjs(selectedHistoryCard.requestedAt || selectedHistoryCard.createdAt).format('DD-MMM-YYYY hh:mm A')}
                </span>
              </div>

              {/* Reported Fault / Complaint Banner */}
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: 'rgba(239, 68, 68, 0.08)',
                  border: '1px solid rgba(239, 68, 68, 0.25)',
                  borderLeft: '4px solid #ef4444',
                  color: 'var(--theme-text)',
                }}
              >
                <div style={{ fontSize: 10, fontWeight: 800, color: '#ef4444', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 3 }}>
                  Reported Fault / Complaint
                </div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{selectedHistoryCard.complaint || '—'}</div>
              </div>

              {/* 2028 Executive Bento Spec Grid (Clean 3-Column Stacked Cards — Zero Table Wrapping) */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, minmax(0, 1fr))',
                  gap: 10,
                }}
              >
                {/* Card 1: Machine Code & Name */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--theme-surface)',
                    border: '1px solid var(--theme-border)',
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 }}>
                    <BuildOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />
                    Target Machine
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {selectedMachine?.machineCode || selectedHistoryCard.machine?.machineCode || '—'} —{' '}
                    {selectedMachine?.machineName || selectedMachine?.name || selectedHistoryCard.machine?.name || '—'}
                  </div>
                </div>

                {/* Card 2: Work Started At */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--theme-surface)',
                    border: '1px solid var(--theme-border)',
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 }}>
                    <ClockCircleOutlined style={{ marginRight: 4, color: '#3b82f6' }} />
                    Work Started At
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text)' }}>
                    {selectedHistoryCard.startedAt
                      ? dayjs(selectedHistoryCard.startedAt).format('DD-MMM-YYYY hh:mm A')
                      : 'Pending Start'}
                  </div>
                </div>

                {/* Card 3: Completed / Closed At */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--theme-surface)',
                    border: '1px solid var(--theme-border)',
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 }}>
                    <CheckCircleOutlined style={{ marginRight: 4, color: '#10b981' }} />
                    Completed / Closed At
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text)' }}>
                    {selectedHistoryCard.completedAt || selectedHistoryCard.closedAt
                      ? dayjs(selectedHistoryCard.completedAt || selectedHistoryCard.closedAt).format('DD-MMM-YYYY hh:mm A')
                      : 'Active / Open'}
                  </div>
                </div>

                {/* Card 4: Assigned Technicians */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--theme-surface)',
                    border: '1px solid var(--theme-border)',
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 }}>
                    <UserOutlined style={{ marginRight: 4, color: 'var(--maint-info-fg)' }} />
                    Assigned Technicians
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {Array.isArray(selectedHistoryCard.technicians) && selectedHistoryCard.technicians.length > 0
                      ? selectedHistoryCard.technicians
                          .map((t: any) => jobCardTechnicianName(t))
                          .join(', ')
                      : 'Unassigned'}
                  </div>
                </div>

                {/* Card 5: Complaint & Failure Category */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--theme-surface)',
                    border: '1px solid var(--theme-border)',
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 }}>
                    <ToolOutlined style={{ marginRight: 4, color: '#f59e0b' }} />
                    Fault Classification
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {selectedHistoryCard.complaintCategory?.name ||
                      selectedHistoryCard.failureCategory?.name ||
                      label(selectedHistoryCard.maintenanceType || 'BREAKDOWN')}
                  </div>
                </div>

                {/* Card 6: Root Cause / Diagnosis */}
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--theme-surface)',
                    border: '1px solid var(--theme-border)',
                  }}
                >
                  <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 4 }}>
                    <FileTextOutlined style={{ marginRight: 4, color: '#8b5cf6' }} />
                    Root Cause / Diagnosis
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--theme-text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {selectedHistoryCard.rootCauseCategory?.name ||
                      selectedHistoryCard.diagnosis ||
                      selectedHistoryCard.correctiveAction ||
                      'Pending Diagnosis'}
                  </div>
                </div>
              </div>

              {/* Spare Parts Consumed & Cost Breakdown for This Job Card */}
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'var(--theme-surface)',
                  border: '1px solid var(--theme-border)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    🔩 Spare Parts Fitted &amp; Repair Cost Breakdown
                  </span>
                  <Tag color="green" style={{ margin: 0, fontWeight: 800 }}>
                    Total Ticket Cost: Rs. {getCardPartsCost(selectedHistoryCard).toLocaleString('en-PK')}
                  </Tag>
                </div>
                {Array.isArray(selectedHistoryCard.parts) && selectedHistoryCard.parts.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {selectedHistoryCard.parts.map((pt: any, pIdx: number) => {
                      const pName = pt.partName || pt.item?.itemName || pt.item?.name || 'Spare Part';
                      const pCode = pt.partCode || pt.item?.itemCode || pt.item?.code || '';
                      const pQty = Number(pt.quantityConsumed ?? pt.quantityIssued ?? pt.quantityRequested ?? pt.qty ?? 1);
                      const pUom = pt.uomCode || pt.uom?.uomCode || pt.uom?.name || 'Pcs';
                      const pUnit = Number(pt.unitCost || 0);
                      const pTotal = Number(pt.totalCost || pQty * pUnit);
                      return (
                        <div
                          key={pt.id || pIdx}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '6px 10px',
                            borderRadius: 7,
                            background: 'var(--theme-surface-alt)',
                            border: '1px solid var(--theme-border)',
                            fontSize: 12,
                          }}
                        >
                          <div>
                            <strong style={{ color: 'var(--theme-text)' }}>{pName}</strong>
                            {pCode && (
                              <span style={{ marginLeft: 6, fontSize: 11, color: 'var(--theme-text-muted)', fontFamily: 'monospace' }}>
                                ({pCode})
                              </span>
                            )}
                          </div>
                          <Space size={10}>
                            <Tag color="blue" style={{ margin: 0, fontSize: 11 }}>
                              Qty: {pQty} {pUom}
                            </Tag>
                            <span style={{ fontSize: 11, color: 'var(--theme-text-secondary)' }}>
                              @ Rs. {pUnit.toLocaleString('en-PK')}
                            </span>
                            <strong style={{ color: '#10b981', fontSize: 12 }}>
                              Rs. {pTotal.toLocaleString('en-PK')}
                            </strong>
                          </Space>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--theme-text-muted)', fontStyle: 'italic' }}>
                    No spare parts recorded on this Job Card yet (Rs. 0).
                  </div>
                )}
              </div>

              {(selectedHistoryCard.correctiveAction || selectedHistoryCard.description || selectedHistoryCard.remarks) && (
                <div
                  style={{
                    padding: '9px 12px',
                    borderRadius: 9,
                    background: 'var(--theme-surface)',
                    border: '1px solid var(--theme-border)',
                    fontSize: 12,
                    color: 'var(--theme-text-secondary)',
                  }}
                >
                  <strong style={{ color: 'var(--theme-text)' }}>Resolution / Technical Notes: </strong>
                  {selectedHistoryCard.correctiveAction || selectedHistoryCard.description || selectedHistoryCard.remarks}
                </div>
              )}
            </div>

            {/* 2. Monthly & Quarterly Machine Spend Summary Strip inside Popup */}
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 12,
                background: 'var(--theme-surface-alt)',
                border: '1px solid var(--theme-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  💰 Machine Maintenance Cost &amp; Frequency Summary (Monthly &amp; Quarterly)
                </span>
                <Space size={8} wrap>
                  <Tag color="cyan" style={{ margin: 0, fontWeight: 700 }}>
                    This Month: Rs. {machineHistoryStats.thisMonthSpend.toLocaleString('en-PK')}
                  </Tag>
                  <Tag color="gold" style={{ margin: 0, fontWeight: 700 }}>
                    This Quarter (3M): Rs. {machineHistoryStats.thisQuarterSpend.toLocaleString('en-PK')}
                  </Tag>
                  <Tag color="green" style={{ margin: 0, fontWeight: 800 }}>
                    Total Machine Spend: Rs. {machineHistoryStats.lifetimeSpend.toLocaleString('en-PK')}
                  </Tag>
                </Space>
              </div>
              <Space wrap size={[8, 8]}>
                {machineHistoryStats.quarterlyBreakdown.map((q) => (
                  <Tag key={q.quarterKey} color="purple" style={{ fontSize: 12, padding: '4px 12px', borderRadius: 8, margin: 0, fontWeight: 600 }}>
                    <strong>{q.label}:</strong> {q.count} {q.count === 1 ? 'Job Card' : 'Job Cards'} &bull; Rs. {q.totalCost.toLocaleString('en-PK')}
                  </Tag>
                ))}
                {machineHistoryStats.monthlyBreakdown.map((m) => (
                  <Tag key={m.monthKey} color="blue" style={{ fontSize: 12, padding: '4px 12px', borderRadius: 8, margin: 0, fontWeight: 600 }}>
                    <strong>{m.label}:</strong> {m.count} {m.count === 1 ? 'Job Card' : 'Job Cards'} &bull; Rs. {m.totalCost.toLocaleString('en-PK')}
                  </Tag>
                ))}
              </Space>
            </div>

            {/* 3. All Job Cards of This Machine Switcher List */}
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--theme-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>
                📋 All Job Cards for This Machine — Click any row to view its details ({machineHistoryStats.totalCount})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                {machineHistoryCards.map((c, idx) => {
                  const isCurrent = c.id === selectedHistoryCard.id;
                  const jcNo = c.jobCardNo || c.jobCardNumber || c.code || `#JC-${idx + 1}`;
                  const isRep = c.id && machineHistoryStats.repeatedCardIds.has(String(c.id));
                  const rowCost = getCardPartsCost(c);
                  return (
                    <div
                      key={c.id || idx}
                      onClick={() => setSelectedHistoryCard(c)}
                      style={{
                        padding: '9px 12px',
                        borderRadius: 9,
                        background: isCurrent ? 'rgba(37, 99, 235, 0.14)' : 'var(--theme-surface-alt)',
                        border: isCurrent ? '1.5px solid #3b82f6' : '1px solid var(--theme-border)',
                        cursor: 'pointer',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: 12, color: 'var(--maint-info-fg)', flexShrink: 0 }}>
                          {jcNo}
                        </span>
                        {isRep && (
                          <Tag color="volcano" style={{ margin: 0, fontSize: 10, flexShrink: 0, fontWeight: 700 }}>
                            Repeated
                          </Tag>
                        )}
                        <Tag color={rowCost > 0 ? 'green' : 'default'} style={{ margin: 0, fontSize: 10, flexShrink: 0, fontWeight: 700 }}>
                          Rs. {rowCost.toLocaleString('en-PK')}
                        </Tag>
                        <span
                          style={{
                            fontSize: 12,
                            color: 'var(--theme-text)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {c.complaint || '—'}
                        </span>
                      </div>
                      <Space size={6} style={{ flexShrink: 0 }}>
                        <Tag color="default" style={{ margin: 0, fontSize: 10 }}>
                          {c.currentStatus || c.status || 'OPEN'}
                        </Tag>
                        <span style={{ fontSize: 11, color: 'var(--theme-text-muted)', fontWeight: 600 }}>
                          {dayjs(c.requestedAt || c.createdAt).format('DD-MMM-YYYY')}
                        </span>
                      </Space>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Machine QR / Barcode camera scanner — reuses the shared html5-qrcode
          scanner component; the scanned value lands in the verification input
          and is verified through the same verifyMachineCode() entry point. */}
      <BarcodeScanner
        open={scannerOpen}
        zIndex={1500}
        onClose={() => setScannerOpen(false)}
        onScan={(code) => {
          setLookupCode(code);
          verifyMachineCode(code);
        }}
        title="Machine QR / Barcode Scanner"
      />
    </div>
  );
};

export default JobCardCreate;
