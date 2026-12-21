import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePermission } from '../../hooks/usePermission';
import {
  Button,
  Input,
  Tag,
  Spin,
  Table,
  message,
  Tooltip,
  Select,
  Badge,
  Popover,
  DatePicker,
  Modal,
  theme,
} from 'antd';
import type { InputRef } from 'antd';
import {
  RobotOutlined,
  SendOutlined,
  DeleteOutlined,
  LikeOutlined,
  DislikeOutlined,
  CopyOutlined,
  CheckOutlined,
  FilterOutlined,
  ApartmentOutlined,
  SafetyCertificateOutlined,
  AudioOutlined,
  AudioMutedOutlined,
  SettingOutlined,
  PlusOutlined,
  HistoryOutlined,
  SearchOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  ThunderboltOutlined,
  MessageOutlined,
  CloseOutlined,
  ClockCircleOutlined,
  CalendarOutlined,
  FilePdfOutlined,
  FileExcelOutlined,
  WhatsAppOutlined,
  ApiOutlined,
} from '@ant-design/icons';
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as ReTooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { apiService } from '../../services/api';
import {
  aiAssistantService,
  extractAiErrorMessage,
  isAiBackendUnavailable,
  AiAnswer,
  AiEmptyStateSuggestion,
  AiQuestionScope,
} from '../../services/aiAssistantService';
import { useVoiceRecorder, blobToBase64 } from '../../hooks/useVoiceRecorder';
import { useLiveSpeech, isLiveSpeechSupported, joinSpeech, LiveSpeechLanguage } from './useLiveSpeech';
import { conciseReportText, wantsDetailedAnswer } from './answerMode';
import AiAnswerCard, { chartPalette, GROSS_CONVERTIBLE_COL_REGEX, renderRichText } from './AiAnswerCard';
import { AI_TONE, aiToneVars, resolveTone, withAlpha } from './aiTone';
import { useThemeStore } from '../../theme/themeStore';
import dayjs from 'dayjs';
import weekOfYear from 'dayjs/plugin/weekOfYear';
import {
  DivisionMeta,
  DepartmentMeta,
  KpiCardData,
  ReportChartData,
  AiColumn,
  ConversationContext,
  NormalizedReportResult,
  QueryIntent,
  ReportingUnit,
} from './types';
import { parseNaturalLanguageQuery, canonicalizeDivisionCode, DEPARTMENT_JOINER } from './nlQueryParser';
import { departmentKey } from './departmentMatcher';
import { generateReportData, formatQty, isStoreOrWarehouseDepartment } from './reportGenerator';
import {
  detectExportCommand,
  buildAiReportWhatsAppText,
  exportAiReportToPdf,
  exportAiReportToExcel,
  shareAiReportOnWhatsApp,
} from './aiReportExporter';
import { useWhatsAppSettingsVersion } from '../../utils/whatsappTemplateRenderer';

// AI Assistant ERP reporting module
dayjs.extend(weekOfYear);

interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  divisionScope?: string;
  departmentScope?: string;
  periodLabel?: string;
  reportTitle?: string;
  rawIntent?: QueryIntent;
  kpiCards?: KpiCardData[];
  chartData?: ReportChartData;
  tableData?: {
    columns: AiColumn[];
    rows: any[];
  };
  /** Real backend Text-to-SQL answer — rendered dynamically by AiAnswerCard. */
  backendAnswer?: AiAnswer;
  /** Produced by the offline browser report engine (AI backend unreachable), built from the live ERP API. */
  legacyEngine?: boolean;
  /** Answered directly in 1-3 lines; the table, chart and exports sit behind Show Full Details. */
  concise?: boolean;
  /** The user opened the full details of a concise answer. */
  expanded?: boolean;
  /** Short form of an offline report (`text` keeps the full summary). */
  conciseText?: string;
  /** What was asked, so Show Full Details can request a breakdown of a single-figure answer. */
  askRequest?: { question: string; scope: AiQuestionScope };
  auditTrail?: {
    dataSource: string;
    filters: string[];
    period: string;
    timestamp: string;
    recordsExamined: number;
  };
  proposedAction?: {
    actionType: string;
    description: string;
    target: string;
    oldValue: any;
    newValue: any;
  };
  /** Pre-formatted WhatsApp message text (when requested via chat or button). */
  whatsappText?: string;
  /** Reference to a previous report message ID for export follow-up cards. */
  sourceReportMsgId?: string;
  liked?: boolean;
  disliked?: boolean;
}


export const DIVISION_DEPARTMENTS: Record<string, DepartmentMeta[]> = {
  'DIV-CCD': [
    { code: 'Flattening', name: 'Flattening Department', shortName: 'Flattening (FT)' },
    { code: 'Spiral', name: 'Spiral Department', shortName: 'Spiral (SP/SR)' },
    { code: 'PVC', name: 'PVC Coating Department', shortName: 'PVC (PV)' },
    { code: 'Packing', name: 'Packing Department', shortName: 'Packing (CPK)' },
    { code: 'Cutting & Packing', name: 'Cutting & Packing', shortName: 'Cutting & Packing' },
  ],
  'DIV-SPD': [
    { code: 'Spoke', name: 'Spoke Heading & Threading', shortName: 'Spoke (SPK)' },
    { code: 'Straightener', name: 'Wire Straightening', shortName: 'Straightener (ST)' },
    { code: 'Swagging', name: 'Swagging Department', shortName: 'Swagging (SW)' },
    { code: 'Spoke Plating', name: 'Electroplating Department', shortName: 'Plating (BL/SPL)' },
    { code: 'Spoke Packing', name: 'Packing & Boxing', shortName: 'Packing (PKS)' },
    { code: 'Nipple Packing', name: 'Nipple Packing', shortName: 'Nipple Packing' },
  ],
  'DIV-PWI': [
    { code: 'Drawing', name: 'Wire Drawing Line', shortName: 'Drawing' },
    { code: 'Galvanizing', name: 'Hot Dip Galvanizing Line', shortName: 'Galvanizing' },
    { code: 'Annealing', name: 'Annealing Furnace', shortName: 'Annealing' },
    { code: 'Packing', name: 'Finished Coils Packaging', shortName: 'Packing' },
  ],
  'DIV-NB': [
    { code: 'Heading', name: 'Cold Heading Department', shortName: 'Heading' },
    { code: 'Threading', name: 'Roll Threading Department', shortName: 'Threading' },
    { code: 'Plating', name: 'Surface Finishing & Plating', shortName: 'Plating' },
    { code: 'Packing', name: 'Automated Bagging & Packing', shortName: 'Packing' },
  ],
  'DIV-WRD': [],
};

const DEFAULT_DIVISIONS: DivisionMeta[] = [
  {
    id: 'ALL',
    code: 'ALL',
    name: 'All Divisions',
    uom: 'Multi-UOM (PCS, KG, MTR, Bags)',
    color: AI_TONE.primary,
  },
  {
    id: 'd1000000-0000-0000-0000-000000000002',
    code: 'DIV-CCD',
    name: 'Control Cable Division',
    uom: 'MTR / KG',
    color: AI_TONE.success,
  },
  {
    id: 'd1000000-0000-0000-0000-000000000001',
    code: 'DIV-SPD',
    name: 'Spoke Division',
    uom: 'PCS',
    color: AI_TONE.cyan,
  },
  {
    id: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec',
    code: 'DIV-PWI',
    name: 'Main Division E-51',
    uom: 'KG / Coils',
    color: AI_TONE.purple,
  },
  {
    id: '0653339b-94d0-4cc5-b880-e07908b2015f',
    code: 'DIV-NB',
    name: 'NB Division',
    uom: 'Bags / PCS',
    color: AI_TONE.warning,
  },
];

interface ChatSession {
  id: string;
  title: string;
  timestamp: string;
  messages: ChatMessage[];
  divisionCode: string;
  departmentCode: string;
}

const AiAssistantPage: React.FC = () => {
  const navigate = useNavigate();
  const { can, canAny } = usePermission();
  const canAiSettings = can('ai.settings.view');
  const canAiExport = can('ai.assistant.export');
  const canAiPrint = can('ai.assistant.print');
  const canAiVoice = can('ai.voice');
  const isDark = useThemeStore((state) => state.draft.mode === 'dark');
  const { token } = theme.useToken();
  const CHART_COLORS = useMemo(() => chartPalette(token), [token]);
  useWhatsAppSettingsVersion();

  const [divisionsList, setDivisionsList] = useState<DivisionMeta[]>(DEFAULT_DIVISIONS);
  const [selectedDivisionCode, setSelectedDivisionCode] = useState<string>('DIV-CCD');
  const [selectedDepartment, setSelectedDepartment] = useState<string>('ALL');
  const [liveDepartmentsByDivision, setLiveDepartmentsByDivision] = useState<Record<string, DepartmentMeta[]>>({});
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [uomOverride, setUomOverride] = useState<string>('AUTO');

  // Sidebar & Multi-Session Chat History
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    try {
      const saved = localStorage.getItem('pwi_ai_chat_sessions');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [currentSessionId, setCurrentSessionId] = useState<string>(() => {
    try {
      const active = localStorage.getItem('pwi_ai_active_session_id');
      if (active) return active;
    } catch {}
    return `session-${Date.now()}`;
  });
  // Responsive layout: mobile (< 768px) turns the left sidebar into a slide-over drawer.
  const [isMobile, setIsMobile] = useState<boolean>(() => typeof window !== 'undefined' && window.innerWidth < 768);
  const isMobileRef = useRef<boolean>(isMobile);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => !(typeof window !== 'undefined' && window.innerWidth < 768),
  );
  useEffect(() => {
    const onResize = () => {
      const mobile = window.innerWidth < 768;
      if (mobile !== isMobileRef.current) {
        isMobileRef.current = mobile;
        setIsMobile(mobile);
        setSidebarOpen(!mobile);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [historySearch, setHistorySearch] = useState<string>('');
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);

  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    try {
      const saved = sessionStorage.getItem('pwi_erp_ai_chat');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [inputText, setInputText] = useState('');
  const [loading, setLoading] = useState(false);
  /** Which pipeline is in flight — shapes the loading placeholder text. */
  const [loadingKind, setLoadingKind] = useState<'text' | 'voice'>('text');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Voice input. The browser's live speech engine types into the input box while
  // the user speaks. Browsers without it (Firefox) record and use POST /ai/transcribe.
  const {
    isListening: isLiveListening,
    isReady: isLiveReady,
    elapsedSeconds: liveSeconds,
    start: startLive,
    stop: stopLive,
    cancel: cancelLive,
  } = useLiveSpeech();
  /** Text already in the input box when dictation started; speech is added after it. */
  const voiceBaseRef = useRef('');
  const {
    isRecording,
    elapsedSeconds: recordedSeconds,
    reachedLimit,
    error: recorderError,
    start: startRecording,
    stop: stopRecording,
    cancel: cancelRecording,
  } = useVoiceRecorder();
  const isListening = isRecording || isLiveListening;
  const elapsedSeconds = isLiveListening ? liveSeconds : recordedSeconds;
  const [transcribing, setTranscribing] = useState(false);
  const chatInputRef = useRef<InputRef>(null);
  const formatClock = (secs: number) =>
    `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;

  // Browser speech-recognition language (Urdu default; persisted per browser).
  const [voiceLang, setVoiceLang] = useState<LiveSpeechLanguage>(() => {
    try {
      return localStorage.getItem('pwi-ai-voice-lang') === 'en-US' ? 'en-US' : 'ur-PK';
    } catch {
      return 'ur-PK';
    }
  });
  const chooseVoiceLang = (next: LiveSpeechLanguage) => {
    setVoiceLang(next);
    try { localStorage.setItem('pwi-ai-voice-lang', next); } catch {}
  };

  // Keep the newest dictated words in view (Urdu text scrolls the other way).
  useEffect(() => {
    const field = chatInputRef.current?.input;
    if (!isLiveListening || !field) return;
    const rtl = getComputedStyle(field).direction === 'rtl';
    field.scrollLeft = rtl ? -field.scrollWidth : field.scrollWidth;
  }, [inputText, isLiveListening]);

  // Is the Text-to-SQL backend (BYOK Gemini / LLM) configured & active?
  const serverLlmAvailableRef = useRef<boolean | null>(null);
  const [activeLlmLabel, setActiveLlmLabel] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    aiAssistantService
      .health()
      .then((h: any) => {
        if (alive) {
          const dbReady = Boolean(h?.database?.ready ?? h?.database?.ok);
          const llmReady = Boolean(h?.providers?.textToSql ?? (dbReady && h?.providers?.gemini));
          serverLlmAvailableRef.current = llmReady;
          if (llmReady && h?.providers?.activeProvider?.model) {
            setActiveLlmLabel(`${h.providers.activeProvider.label || 'Gemini'} · ${h.providers.activeProvider.model}`);
          } else {
            setActiveLlmLabel(null);
          }
        }
      })
      .catch(() => {
        if (alive) {
          serverLlmAvailableRef.current = false;
          setActiveLlmLabel(null);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  // Surface microphone problems (permission denied, no device, insecure page).
  useEffect(() => {
    if (recorderError) message.error(recorderError, 6);
  }, [recorderError]);

  // Last question, so empty-state suggestions can re-ask with context.
  const lastQuestionRef = useRef<string>('');

  // Maintain conversation context for natural follow-up questions
  const conversationContextRef = useRef<ConversationContext>({
    lastDivisionCode: 'DIV-CCD',
    lastDepartmentCode: 'ALL',
    lastPeriod: { type: 'this_month', label: 'September 2026', startDate: '2026-09-01', endDate: '2026-09-30' },
    lastDimension: 'machine',
  });

  // Surface recorder failures (microphone permission denied, unsupported browser…)
  useEffect(() => {
    if (recorderError) message.warning(recorderError);
  }, [recorderError]);

  // Fetch real active divisions from API
  useEffect(() => {
    let isMounted = true;
    (async () => {
      try {
        const res: any = await apiService.get('/divisions', { limit: 50, status: 'ACTIVE' });
        const list = res?.data || (Array.isArray(res) ? res : []);
        if (isMounted && list.length > 0) {
          const activeList = list.filter((d: any) => d.status === 'ACTIVE' || !d.status);
          const merged: DivisionMeta[] = [
            DEFAULT_DIVISIONS[0],
            ...activeList.map((d: any) => {
              const code = d.divisionCode || d.code || 'DIV';
              const canon = canonicalizeDivisionCode(code, d.id);
              const existing = DEFAULT_DIVISIONS.find(
                (x) => x.code === code || x.id === d.id || canonicalizeDivisionCode(x.code, x.id) === canon,
              );
              return {
                id: d.id,
                code: code,
                name: d.name || 'Division',
                uom: existing?.uom || 'Units',
                color: existing?.color || AI_TONE.primary,
              };
            }),
          ];
          setDivisionsList(merged);
          // Sync selectedDivisionCode to exact API code if current value was canonical fallback (e.g. DIV-CCD -> DIV-002-CCD)
          setSelectedDivisionCode((prev) => {
            if (prev === 'ALL' || merged.some((m) => m.code === prev)) return prev;
            const canonPrev = canonicalizeDivisionCode(prev);
            const matched = merged.find((m) => canonicalizeDivisionCode(m.code, m.id) === canonPrev);
            return matched ? matched.code : prev;
          });
        }
      } catch {}
    })();
    return () => { isMounted = false; };
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem('pwi_erp_ai_chat', JSON.stringify(messages));
    } catch {}

    // Sync active session into sessions list
    if (messages.length > 0) {
      setSessions((prev) => {
        const firstUserMsg = messages.find((m) => m.sender === 'user');
        const sessionTitle = firstUserMsg
          ? (firstUserMsg.text.replace(/^[🎤\s]+/, '').slice(0, 32) + (firstUserMsg.text.length > 32 ? '…' : ''))
          : 'Analytics Query';

        const existingIdx = prev.findIndex((s) => s.id === currentSessionId);
        const updatedSession: ChatSession = {
          id: currentSessionId,
          title: existingIdx >= 0 ? prev[existingIdx].title : sessionTitle,
          timestamp: dayjs().format('MMM D, hh:mm A'),
          messages,
          divisionCode: selectedDivisionCode,
          departmentCode: selectedDepartment,
        };

        let updated: ChatSession[];
        if (existingIdx >= 0) {
          updated = [...prev];
          updated[existingIdx] = updatedSession;
        } else {
          updated = [updatedSession, ...prev].slice(0, 40);
        }
        try {
          localStorage.setItem('pwi_ai_chat_sessions', JSON.stringify(updated));
        } catch {}
        return updated;
      });
    }
  }, [messages, loading, currentSessionId, selectedDivisionCode, selectedDepartment]);

  // Follow new messages only; opening the details of an older answer must not move the page.
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, loading, currentSessionId]);

  const baseDivisionMeta = useMemo(() => {
    const canonSel = canonicalizeDivisionCode(selectedDivisionCode);
    return (
      divisionsList.find(
        (d) =>
          d.code === selectedDivisionCode ||
          d.id === selectedDivisionCode ||
          canonicalizeDivisionCode(d.code, d.id) === canonSel,
      ) || DEFAULT_DIVISIONS[1]
    );
  }, [divisionsList, selectedDivisionCode]);

  const activeDivisionMeta = useMemo<DivisionMeta>(() => {
    if (uomOverride === 'AUTO') return baseDivisionMeta;
    return { ...baseDivisionMeta, uom: uomOverride };
  }, [baseDivisionMeta, uomOverride]);

  // Fetch active production departments strictly scoped to the selected division
  useEffect(() => {
    if (!baseDivisionMeta || baseDivisionMeta.code === 'ALL' || !baseDivisionMeta.id || baseDivisionMeta.id === 'ALL') {
      return;
    }
    const targetDivId = baseDivisionMeta.id;
    let isMounted = true;
    (async () => {
      try {
        const res: any = await apiService.get('/departments', {
          divisionId: targetDivId,
          status: 'ACTIVE',
          departmentType: 'PRODUCTION',
          limit: 100,
        });
        const list = res?.data || res?.items || (Array.isArray(res) ? res : []);
        if (!isMounted) return;
        const scoped = (list as any[])
          .filter((d) => {
            const matchesDirect = d.divisionId && String(d.divisionId).toLowerCase() === targetDivId.toLowerCase();
            const matchesParent = d.division?.id && String(d.division.id).toLowerCase() === targetDivId.toLowerCase();
            const matchesScope =
              Array.isArray(d.divisionScopes) &&
              d.divisionScopes.some((s: any) => String(s?.divisionId || s?.division?.id || '').toLowerCase() === targetDivId.toLowerCase());
            return Boolean(matchesDirect || matchesParent || matchesScope);
          })
          .filter(
            (d) =>
              !isStoreOrWarehouseDepartment(
                d.name,
                d.departmentCode,
                d.departmentType === 'PRODUCTION' ? undefined : d.departmentType,
              ),
          )
          .map((d): DepartmentMeta => {
            const name = String(d.name || d.departmentCode || 'Department').trim();
            return {
              id: d.id,
              code: name,
              name,
              shortName: d.departmentCode ? `${name} (${d.departmentCode})` : name,
              divisionId: d.divisionId || targetDivId,
            };
          });
        setLiveDepartmentsByDivision((prev) => ({
          ...prev,
          [targetDivId]: scoped,
        }));
      } catch {}
    })();
    return () => { isMounted = false; };
  }, [baseDivisionMeta]);

  const activeDepartments = useMemo(() => {
    if (selectedDivisionCode === 'ALL' || baseDivisionMeta.code === 'ALL') return [];
    const live = liveDepartmentsByDivision[baseDivisionMeta.id];
    if (Array.isArray(live) && live.length > 0) {
      return live;
    }
    const canonKey = canonicalizeDivisionCode(selectedDivisionCode, baseDivisionMeta.id);
    return DIVISION_DEPARTMENTS[canonKey] || [];
  }, [selectedDivisionCode, baseDivisionMeta, liveDepartmentsByDivision]);

  // Guard: ensure selectedDepartment never holds a stale value from another division
  useEffect(() => {
    if (selectedDivisionCode === 'ALL') {
      if (selectedDepartment !== 'ALL') setSelectedDepartment('ALL');
      return;
    }
    if (selectedDepartment !== 'ALL' && activeDepartments.length > 0) {
      const stillValid = activeDepartments.some(
        (d) =>
          d.code === selectedDepartment ||
          d.name === selectedDepartment ||
          (d.id && d.id === selectedDepartment),
      );
      if (!stillValid) {
        setSelectedDepartment('ALL');
      }
    }
  }, [selectedDivisionCode, activeDepartments, selectedDepartment]);

  // Factory Command Quick Prompts — one per department, answered from live
  // division-scoped data (curated ai_v_* views on the backend).
  const currentSuggestions = useMemo(() => {
    const scope = activeDivisionMeta.code === 'ALL' ? 'all divisions' : activeDivisionMeta.name;
    return [
      {
        label: 'Production: Department-wise Output',
        subtitle: `Produced quantity by department and item for ${scope}, this month`,
        query: 'Show department-wise and item-wise production this month',
      },
      {
        label: 'Store: Stock on Hand and Low Stock',
        subtitle: 'Current stock by item and warehouse, lowest first',
        query: 'Show store items with current stock, lowest stock first',
      },
      {
        label: 'Maintenance: Belt and Tool Life',
        subtitle: 'Tool runs, belt life used and open job cards',
        query: 'Show tool and belt life usage with open maintenance job cards',
      },
      {
        label: 'Sales and AR: Aging and Credit Holds',
        subtitle: 'Overdue customers and accounts on credit hold',
        query: 'Show customer aging buckets and customers on credit hold',
      },
      {
        label: 'Procurement: Open POs and Requisitions',
        subtitle: 'Pending purchase orders and approved requisitions',
        query: 'Show open purchase orders and pending purchase requisitions',
      },
    ];
  }, [activeDivisionMeta]);

  const handleNewChat = () => {
    const newId = `session-${Date.now()}`;
    setCurrentSessionId(newId);
    setMessages([]);
    setInputText('');
    try {
      localStorage.setItem('pwi_ai_active_session_id', newId);
      sessionStorage.removeItem('pwi_erp_ai_chat');
    } catch {}
    if (isMobile) setSidebarOpen(false);
    message.success('Started a new chat session');
  };

  const handleSelectSession = (session: ChatSession) => {
    setCurrentSessionId(session.id);
    setMessages(session.messages || []);
    if (isMobile) setSidebarOpen(false);
    const nextDiv = session.divisionCode || 'DIV-CCD';
    const nextDept =
      session.divisionCode && canonicalizeDivisionCode(session.divisionCode) === canonicalizeDivisionCode(nextDiv)
        ? session.departmentCode || 'ALL'
        : 'ALL';
    setSelectedDivisionCode(nextDiv);
    setSelectedDepartment(nextDept);
    try {
      localStorage.setItem('pwi_ai_active_session_id', session.id);
    } catch {}
  };

  const handleDeleteSession = (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSessions((prev) => {
      const updated = prev.filter((s) => s.id !== sessionId);
      try {
        localStorage.setItem('pwi_ai_chat_sessions', JSON.stringify(updated));
      } catch {}
      return updated;
    });
    if (currentSessionId === sessionId) {
      handleNewChat();
    }
  };

  const handleClearChat = () => {
    setMessages([]);
    setSessions((prev) => {
      const updated = prev.filter((s) => s.id !== currentSessionId);
      try {
        localStorage.setItem('pwi_ai_chat_sessions', JSON.stringify(updated));
      } catch {}
      return updated;
    });
    try { sessionStorage.removeItem('pwi_erp_ai_chat'); } catch {}
    setSettingsOpen(false);
    message.info('Chat history cleared');
  };

  const filteredSessions = useMemo(() => {
    if (!historySearch.trim()) return sessions;
    const q = historySearch.toLowerCase();
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.messages.some((m) => m.text.toLowerCase().includes(q)),
    );
  }, [sessions, historySearch]);

  const quickActionChips = useMemo(() => [
    { label: 'Production Today', icon: '', query: 'Show department-wise production for today' },
    { label: 'Machine-wise Output', icon: '', query: `Show ${activeDivisionMeta.name} machine-wise production this month` },
    { label: 'Low Stock', icon: '', query: 'Show store items below reorder level' },
    { label: 'Store Issues', icon: '', query: 'Show store issues this month by department' },
    { label: 'Belt Life', icon: '', query: 'Show tool and belt life usage by machine' },
    { label: 'Job Cards', icon: '', query: 'Show open maintenance job cards' },
    { label: 'Customer Aging', icon: '', query: 'Show customer aging buckets' },
    { label: 'Credit Holds', icon: '', query: 'Show customers on credit hold' },
    { label: 'Open POs', icon: '', query: 'Show open purchase orders' },
    { label: 'Requisitions', icon: '', query: 'Show pending purchase requisitions' },
  ], [activeDivisionMeta]);

  const handleUnitChange = async (newUnit: ReportingUnit) => {
    setUomOverride(newUnit);
    const label =
      newUnit === 'AUTO'
        ? `Auto (${baseDivisionMeta.uom})`
        : newUnit === 'Gross'
        ? 'Gross (1 Gross = 144 PCS)'
        : newUnit;
    message.success(`Reporting unit set to: ${label}`);

    // Dynamically re-render all summary KPI cards, detailed tables, and graphical charts in the active chat
    // Live backend answers convert units inside AiAnswerCard (uomOverride), so
    // only report-engine answers are regenerated here — never live SQL cards.
    const hasAssistantReports = messages.some(
      (m) =>
        m.sender === 'assistant' &&
        !m.backendAnswer &&
        (m.rawIntent || m.tableData || m.kpiCards || m.chartData),
    );

    if (hasAssistantReports) {
      try {
        const updatedMessages = await Promise.all(
          messages.map(async (m) => {
            if (m.sender !== 'assistant' || m.backendAnswer) return m;
            if (!(m.rawIntent || m.tableData || m.kpiCards || m.chartData)) return m;
            const baseIntent =
              m.rawIntent ||
              conversationContextRef.current.lastIntent ||
              parseNaturalLanguageQuery(
                lastQuestionRef.current || `Show ${baseDivisionMeta.name} machine-wise production report`,
                m.divisionScope || selectedDivisionCode,
                m.departmentScope || selectedDepartment,
              );
            const updatedIntent: QueryIntent = {
              ...baseIntent,
              requestedUnit: newUnit === 'AUTO' ? undefined : newUnit,
            };
            const report = await generateReportData(
              updatedIntent,
              divisionsList,
              isDark,
              newUnit,
              [],
              can('manufacturing.machine.view'),
            );
            return {
              ...m,
              rawIntent: updatedIntent,
              text: report.summaryText,
              conciseText: m.concise
                ? conciseReportText(report, updatedIntent, updatedIntent.rawQuery || '') || report.title
                : undefined,
              reportTitle: report.title,
              kpiCards: report.kpiCards,
              chartData: report.chartData,
              tableData: report.tableData,
              auditTrail: report.auditTrail,
            };
          }),
        );
        setMessages(updatedMessages);
      } catch {}
    }
  };

  const renderSettingsPopoverContent = () => {
    const unitOptions: Array<{ value: ReportingUnit; label: string; sub?: string }> = [
      { value: 'AUTO', label: `Auto (${baseDivisionMeta.uom.split(' ')[0]})` },
      { value: 'PCS', label: 'PCS' },
      { value: 'Gross', label: 'Gross', sub: '144 PCS' },
      { value: 'KG', label: 'KG' },
      { value: 'MTR', label: 'MTR' },
      { value: 'Bags', label: 'Bags' },
    ];

    return (
      <div
        style={{
          width: 356,
          maxWidth: 'calc(100vw - 36px)',
          maxHeight: 'min(390px, calc(100vh - 155px))',
          overflowY: 'auto',
          padding: '2px 2px',
        }}
      >
        {/* Compact Header */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 10,
            paddingBottom: 6,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <span
            style={{
              fontWeight: 700,
              fontSize: 12.5,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              color: token.colorText,
            }}
          >
            <SettingOutlined style={{ color: token.colorPrimary }} /> Filters, Units & Quick Controls
          </span>
          <Button
            type="text"
            size="small"
            icon={<DeleteOutlined />}
            danger
            onClick={handleClearChat}
            style={{ fontSize: 11, fontWeight: 600, height: 24, padding: '0 6px' }}
          >
            Clear Chat
          </Button>
        </div>

        {/* 1. Dynamic Unit Toggle Expansion (Responsive 3-Column Grid with Gross = 144 PCS) */}
        <div style={{ marginBottom: 12 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 6,
            }}
          >
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                color: token.colorInfoText,
                textTransform: 'uppercase',
                letterSpacing: '0.4px',
              }}
            >
              Reporting Unit Toggle (PCS / UOM)
            </span>
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                padding: '1px 6px',
                borderRadius: 8,
                background: token.colorSuccessBg,
                color: token.colorSuccessText,
                border: `1px solid ${token.colorSuccessBorder}`,
              }}
            >
              1 Gross = 144 PCS
            </span>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 6,
            }}
          >
            {unitOptions.map((u) => {
              const isSelected = uomOverride === u.value;
              return (
                <button
                  key={u.value}
                  onClick={() => handleUnitChange(u.value)}
                  style={{
                    padding: '5px 8px',
                    borderRadius: 10,
                    fontSize: 11,
                    fontWeight: isSelected ? 700 : 500,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    border: isSelected
                      ? `1.5px solid ${token.colorSuccess}`
                      : `1px solid ${token.colorBorder}`,
                    background: isSelected
                      ? token.colorSuccessBg
                      : token.colorFillAlter,
                    color: isSelected
                      ? token.colorSuccessText
                      : token.colorTextSecondary,
                    transition: 'all 0.15s ease',
                  }}
                >
                  <span>{u.label}</span>
                  {u.sub && (
                    <span
                      style={{
                        fontSize: 9.5,
                        opacity: 0.85,
                        fontWeight: 600,
                      }}
                    >
                      ({u.sub})
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Section Tabs (Responsive Grid) */}
        {selectedDivisionCode !== 'ALL' && activeDepartments.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                color: token.colorInfoText,
                textTransform: 'uppercase',
                letterSpacing: '0.4px',
                marginBottom: 6,
              }}
            >
              Departments ({activeDivisionMeta.name})
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 5,
              }}
            >
              {[{ code: 'ALL', name: 'All Departments', shortName: 'All Depts' }, ...activeDepartments].map((dept) => {
                const isSelected = selectedDepartment === dept.code;
                return (
                  <button
                    key={dept.code}
                    onClick={() => {
                      handleDepartmentSwitch(dept.code);
                      setSettingsOpen(false);
                    }}
                    style={{
                      padding: '4px 8px',
                      borderRadius: 10,
                      fontSize: 11,
                      fontWeight: isSelected ? 700 : 500,
                      cursor: 'pointer',
                      textAlign: 'center',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      border: isSelected
                        ? `1.5px solid ${token.colorInfo}`
                        : `1px solid ${token.colorBorder}`,
                      background: isSelected
                        ? token.colorInfoBg
                        : token.colorFillAlter,
                      color: isSelected
                        ? token.colorInfoText
                        : token.colorTextSecondary,
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {dept.shortName || dept.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 3. Quick Division Select (Responsive Grid) */}
        <div style={{ marginBottom: 8 }}>
          <div
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              color: token.colorTextSecondary,
              textTransform: 'uppercase',
              letterSpacing: '0.4px',
              marginBottom: 6,
            }}
          >
            Quick Division Select
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 5,
            }}
          >
            {divisionsList.map((div) => {
              const isSelected = selectedDivisionCode === div.code;
              return (
                <button
                  key={div.code}
                  onClick={() => {
                    handleDivisionSwitch(div.code);
                    setSettingsOpen(false);
                  }}
                  style={{
                    padding: '4px 8px',
                    borderRadius: 10,
                    fontSize: 11,
                    fontWeight: isSelected ? 700 : 500,
                    cursor: 'pointer',
                    textAlign: 'center',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    border: isSelected
                      ? `1.5px solid ${token.colorPrimary}`
                      : `1px solid ${token.colorBorder}`,
                    background: isSelected
                      ? token.colorPrimaryBg
                      : token.colorFillAlter,
                    color: isSelected
                      ? token.colorPrimaryText
                      : token.colorTextSecondary,
                    transition: 'all 0.15s ease',
                  }}
                >
                  {div.name.replace(' Division', '')}
                </button>
              );
            })}
          </div>
        </div>

        {/* 4. BYOK Multi-Provider AI Settings Link */}
        <div style={{ marginTop: 10, marginBottom: 8 }}>
          <Button
            type="primary"
            ghost
            icon={<ApiOutlined />}
            block
            size="small"
            onClick={() => {
              setSettingsOpen(false);
              navigate('/settings/ai-provider');
            }}
            style={{ fontSize: 11, fontWeight: 600, height: 28 }}
          >
            Manage AI Provider Keys (BYOK)
          </Button>
        </div>

        <div
          style={{
            fontSize: 10.5,
            color: token.colorTextTertiary,
            paddingTop: 6,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            justifyContent: 'space-between',
          }}
        >
          <span>Engine: Supabase Live</span>
          <span>
            Active UOM:{' '}
            <strong style={{ color: token.colorText }}>
              {activeDivisionMeta.uom === 'Gross' ? 'Gross (144 PCS)' : activeDivisionMeta.uom}
            </strong>
          </span>
        </div>
      </div>
    );
  };

  // WhatsApp Preview & Share Modal state
  const [whatsappModalMsg, setWhatsappModalMsg] = useState<ChatMessage | null>(null);
  const [whatsappDraftText, setWhatsappDraftText] = useState<string>('');

  const resolveSourceReportMessage = (msg: ChatMessage): ChatMessage => {
    if (msg.sourceReportMsgId) {
      const found = messages.find((m) => m.id === msg.sourceReportMsgId);
      if (found) return found;
    }
    return msg;
  };

  const findLatestReportMessage = (): ChatMessage | undefined => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (
        m.sender === 'assistant' &&
        (m.tableData?.rows?.length || m.kpiCards?.length || m.backendAnswer?.rows?.length || m.reportTitle) &&
        !m.sourceReportMsgId
      ) {
        return m;
      }
    }
    return undefined;
  };

  const handleExportPdf = (msg: ChatMessage) => {
    const target = resolveSourceReportMessage(msg);
    try {
      const filename = exportAiReportToPdf(target);
      message.success(`PDF downloaded: ${filename}`);
    } catch {
      message.error('Failed to generate PDF report');
    }
  };

  const handleExportExcel = (msg: ChatMessage) => {
    const target = resolveSourceReportMessage(msg);
    try {
      const filename = exportAiReportToExcel(target);
      message.success(`Excel file downloaded: ${filename}`);
    } catch {
      message.error('Failed to generate Excel report');
    }
  };

  const handleOpenWhatsAppModal = (msg: ChatMessage) => {
    const target = resolveSourceReportMessage(msg);
    const waText = buildAiReportWhatsAppText(target);
    setWhatsappDraftText(waText);
    setWhatsappModalMsg(target);
    try {
      navigator.clipboard.writeText(waText);
      message.success('Report formatted and copied for WhatsApp');
    } catch {}
  };

  const handleCopy = (msg: ChatMessage) => {
    const target = resolveSourceReportMessage(msg);
    const copyContent = buildAiReportWhatsAppText(target);
    navigator.clipboard.writeText(copyContent);
    setCopiedId(msg.id);
    message.success('Report copied to clipboard');
    setTimeout(() => setCopiedId(null), 2000);
  };

  // ══════════════════════════════════════════════════════════════════════════
  // QUERY PIPELINE — backend Text-to-SQL first, legacy engine as fallback
  // ══════════════════════════════════════════════════════════════════════════

  /** Map a backend AiAnswer into a chat bubble message (clean professional English only). */
  const buildAssistantMessage = (answer: AiAnswer, divisionCode: string): ChatMessage => {
    const dimension = answer.chart && answer.chart.dimension !== 'none' ? answer.chart.dimension : null;
    const dimensionLabel = dimension
      ? `${dimension.charAt(0).toUpperCase()}${dimension.slice(1)}-wise`
      : '';
    return {
      id: `b-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      sender: 'assistant',
      text: answer.explanation?.en || 'Query completed successfully.',
      timestamp: dayjs().format('hh:mm A'),
      divisionScope: divisionCode,
      reportTitle:
        answer.status === 'clarification'
          ? 'Clarification Needed'
          : answer.mode === 'voice'
          ? `Voice Answer${dimensionLabel ? ` — ${dimensionLabel}` : ''}`
          : `${dimensionLabel || 'AI Query'} Report`,
      backendAnswer: answer,
      concise: answer.status === 'success' && answer.responseMode === 'concise',
    };
  };

  const [detailsLoadingId, setDetailsLoadingId] = useState<string | null>(null);

  /**
   * Open or close the full result behind a concise answer. The rows already came
   * with the answer; only a single-figure answer needs a new, detailed query.
   */
  const handleToggleDetails = async (msg: ChatMessage) => {
    const update = (changes: Partial<ChatMessage>) =>
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, ...changes } : m)));

    if (msg.expanded) {
      update({ expanded: false });
      return;
    }
    const answer = msg.backendAnswer;
    if (!answer || answer.rowCount > 1 || !msg.askRequest) {
      update({ expanded: true });
      return;
    }
    setDetailsLoadingId(msg.id);
    try {
      const detailed = await aiAssistantService.askQuestion(msg.askRequest.question, {
        ...msg.askRequest.scope,
        detailLevel: 'detailed',
      });
      update({
        expanded: true,
        askRequest: undefined,
        // The direct answer stays on top; only the records below it change.
        ...(detailed.status === 'success'
          ? { backendAnswer: { ...detailed, explanation: answer.explanation } }
          : {}),
      });
    } catch (err) {
      message.error(`Full details could not be loaded: ${extractAiErrorMessage(err)}`, 6);
    } finally {
      setDetailsLoadingId(null);
    }
  };

  const handleSend = async (customText?: string, overrideCode?: string, overrideDept?: string) => {
    if (loading) return;

    // On mobile, close the slide-over drawer so the report gets the full screen.
    if (isMobile) setSidebarOpen(false);

    // Send while speaking: finish listening and leave the final text in the
    // input box for review — a voice question is never sent unseen.
    if (isListening && !customText) {
      await finishVoice();
      return;
    }
    if (transcribing && !customText) return;

    const effectiveCode = overrideCode || selectedDivisionCode;
    const effectiveDept = overrideDept !== undefined ? overrideDept : selectedDepartment;
    const canonEffective = canonicalizeDivisionCode(effectiveCode);
    const divMeta =
      divisionsList.find(
        (d) =>
          d.code === effectiveCode ||
          d.id === effectiveCode ||
          canonicalizeDivisionCode(d.code, d.id) === canonEffective,
      ) || DEFAULT_DIVISIONS[1];
    const divDepartments =
      effectiveCode === 'ALL' || divMeta.code === 'ALL'
        ? []
        : (liveDepartmentsByDivision[divMeta.id]?.length
            ? liveDepartmentsByDivision[divMeta.id]
            : DIVISION_DEPARTMENTS[canonicalizeDivisionCode(divMeta.code, divMeta.id)] || []);
    const deptMeta = divDepartments.find((d) => d.code === effectiveDept || d.name === effectiveDept || d.id === effectiveDept);
    const deptLabel = effectiveDept !== 'ALL' ? (deptMeta?.name || effectiveDept) : '';
    const dateSuffix = selectedDate ? ` — ${dayjs(selectedDate).format('DD MMMM YYYY')}` : '';

    const rawTyped = (customText || inputText).trim();
    const query =
      rawTyped ||
      (effectiveCode === 'ALL'
        ? `Show division-wise production comparison for all divisions${dateSuffix}`
        : `Show ${divMeta.name}${deptLabel ? ` ${deptLabel}` : ''} machine-wise production report${dateSuffix}`);

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: query,
      timestamp: dayjs().format('hh:mm A'),
      divisionScope: effectiveCode,
    };

    const latestReport = findLatestReportMessage();
    const exportCmd = detectExportCommand(query);

    setMessages((prev) => [...prev, userMsg]);
    if (!customText) setInputText('');
    lastQuestionRef.current = query;
    setLoadingKind('text');
    setLoading(true);

    try {
      // 0. Check if user asked to convert/export the report above into PDF, Excel, or WhatsApp
      if (exportCmd.format && exportCmd.isStandaloneFollowUp && latestReport) {
        if (exportCmd.format === 'pdf') {
          const filename = exportAiReportToPdf(latestReport);
          const botMsg: ChatMessage = {
            id: `b-${Date.now()}`,
            sender: 'assistant',
            reportTitle: `PDF Export Ready — ${latestReport.reportTitle || 'AI Report'}`,
            divisionScope: latestReport.divisionScope,
            departmentScope: latestReport.departmentScope,
            periodLabel: latestReport.periodLabel,
            sourceReportMsgId: latestReport.id,
            text:
              `Your report has been exported and downloaded in **PDF** format:\n` +
              `**File:** ${filename}\n\n` +
              `You can also share or download it again using the **WhatsApp**, **PDF**, or **Excel** buttons below.`,
            timestamp: dayjs().format('hh:mm A'),
          };
          setMessages((prev) => [...prev, botMsg]);
          return;
        }

        if (exportCmd.format === 'excel') {
          const filename = exportAiReportToExcel(latestReport);
          const botMsg: ChatMessage = {
            id: `b-${Date.now()}`,
            sender: 'assistant',
            reportTitle: `Excel Export Ready — ${latestReport.reportTitle || 'AI Report'}`,
            divisionScope: latestReport.divisionScope,
            departmentScope: latestReport.departmentScope,
            periodLabel: latestReport.periodLabel,
            sourceReportMsgId: latestReport.id,
            text:
              `Your report has been exported and downloaded in **Microsoft Excel (.xls)** format:\n` +
              `**File:** ${filename}\n\n` +
              `You can also share or download it in **PDF** or **WhatsApp** format using the buttons below.`,
            timestamp: dayjs().format('hh:mm A'),
          };
          setMessages((prev) => [...prev, botMsg]);
          return;
        }

        if (exportCmd.format === 'whatsapp') {
          const waText = buildAiReportWhatsAppText(latestReport);
          try {
            navigator.clipboard.writeText(waText);
            message.success('WhatsApp report copied to clipboard');
          } catch {}
          const botMsg: ChatMessage = {
            id: `b-${Date.now()}`,
            sender: 'assistant',
            reportTitle: `WhatsApp Formatted Report — ${latestReport.periodLabel || ''}`,
            divisionScope: latestReport.divisionScope,
            departmentScope: latestReport.departmentScope,
            periodLabel: latestReport.periodLabel,
            sourceReportMsgId: latestReport.id,
            whatsappText: waText,
            text:
              `Your report has been formatted for **WhatsApp** and automatically **copied to your clipboard**! Click **Send on WhatsApp** or **Copy Text** below:`,
            timestamp: dayjs().format('hh:mm A'),
          };
          setMessages((prev) => [...prev, botMsg]);
          return;
        }
      }

      // 1. Local intent parse — write-guard + follow-up context (instant, offline)
      const intent = parseNaturalLanguageQuery(
        query,
        effectiveCode,
        effectiveDept,
        conversationContextRef.current,
      );

      // If the user picked a date in the bottom DatePicker and did not specify an explicit month/date in text, apply it
      const hasExplicitMonthPhrase =
        /\b(this month|current month|whole month|full month|monthly)\b/i.test(rawTyped) ||
        rawTyped.includes('اس منتھ') ||
        rawTyped.includes('اس مہینے') ||
        rawTyped.includes('اس ماہ') ||
        rawTyped.includes('پورے مہینے');
      if (selectedDate && intent.period.type === 'this_month' && !hasExplicitMonthPhrase) {
        const d = dayjs(selectedDate);
        if (d.isValid()) {
          intent.period = {
            type: 'specific_date',
            label: d.format('DD-MMM-YYYY'),
            startDate: d.format('YYYY-MM-DD'),
            endDate: d.format('YYYY-MM-DD'),
            dayOfMonth: d.date(),
          };
          if (intent.dimension === 'machine') {
            intent.dimension = 'daily_granular_ledger';
          }
        }
      }

      // Handle safe write confirmation if user requested a data modification
      if (intent.isWriteRequest && intent.proposedChange) {
        const botMsg: ChatMessage = {
          id: `b-${Date.now()}`,
          sender: 'assistant',
          text: `**Action Request Detected:** "${intent.proposedChange.action}"\n\n` +
            `The AI Assistant is protected by **Executive Audit Guard**. Direct natural-language mutation requires explicit confirmation to prevent unauthorized database updates.`,
          timestamp: dayjs().format('hh:mm A'),
          divisionScope: effectiveCode,
          proposedAction: {
            actionType: intent.proposedChange.action,
            description: `Request to modify ${intent.proposedChange.entity}`,
            target: intent.proposedChange.target,
            oldValue: intent.proposedChange.oldValue ?? 'Current Value',
            newValue: intent.proposedChange.newValue ?? 'New Value',
          },
        };
        setMessages((prev) => [...prev, botMsg]);
        return;
      }

      // Scope of this question. A department named in it ("صرف اسپائرل") locks both the
      // division and the department here and in the page filters.
      const intentCanon = canonicalizeDivisionCode(intent.divisionCode || effectiveCode);
      const intentDivision =
        intentCanon === 'ALL'
          ? { id: 'ALL', code: 'ALL' }
          : divisionsList.find(
              (d) =>
                d.code === intent.divisionCode ||
                d.id === intent.divisionCode ||
                canonicalizeDivisionCode(d.code, d.id) === intentCanon,
            );
      const intentDepartments =
        !intentDivision || intentDivision.code === 'ALL'
          ? []
          : liveDepartmentsByDivision[intentDivision.id]?.length
            ? liveDepartmentsByDivision[intentDivision.id]
            : DIVISION_DEPARTMENTS[intentCanon] || [];
      const intentDept = intent.departmentCode || 'ALL';
      const intentDeptKey = departmentKey(intentDept);
      const intentDeptMeta =
        intentDept === 'ALL' || intentDept.includes(DEPARTMENT_JOINER)
          ? undefined
          : intentDepartments.find((d) => d.code === intentDept || d.name === intentDept || d.id === intentDept) ||
            intentDepartments.find((d) => intentDeptKey !== null && departmentKey(d.name) === intentDeptKey);
      if (intent.scopeFromQuestion && intentDivision) {
        setSelectedDivisionCode(intentDivision.code);
        setSelectedDepartment(intentDeptMeta?.code ?? 'ALL');
      }

      // Sync unit toggle if the user explicitly requested a unit via text/voice (e.g., "in Gross")
      const effectiveUnit: string =
        intent.requestedUnit && intent.requestedUnit !== 'AUTO'
          ? intent.requestedUnit
          : uomOverride;
      if (intent.requestedUnit && intent.requestedUnit !== uomOverride) {
        setUomOverride(intent.requestedUnit);
      }

      // Update conversation context for next follow-up turns (both pipelines)
      conversationContextRef.current = {
        lastIntent: intent,
        lastDivisionCode: intent.divisionCode || effectiveCode,
        lastDepartmentCode: intent.departmentCode || effectiveDept,
        lastPeriod: intent.period,
        lastDimension: intent.dimension,
      };

      // 2. LIVE BACKEND TEXT-TO-SQL — the only source of truth. Every answer is
      // returned exactly as the database produced it (no client-side swapping or
      // post-filtering). The browser report engine below runs ONLY when the AI
      // backend is unreachable; it builds its report from the live ERP API.
      // A division this ERP does not have (e.g. Outer Casing) is answered by the
      // report engine, which says so instead of reporting on another division.
      if (serverLlmAvailableRef.current !== false && (intentDivision || !intent.scopeFromQuestion)) {
        const resolvedIntentDiv = intentDivision || divMeta;
        try {
          const scope: AiQuestionScope = {
            divisionId: resolvedIntentDiv.id === 'ALL' ? 'ALL' : resolvedIntentDiv.id,
            departmentId: intentDeptMeta?.id,
            departmentName: intentDept !== 'ALL' ? (intentDeptMeta?.name || intentDept) : undefined,
            dateFrom: intent.period.startDate,
            dateTo: intent.period.endDate,
            periodLabel: intent.period.label,
            language: voiceLang === 'ur-PK' ? 'ur' : 'en',
          };
          const answer = await aiAssistantService.askQuestion(query, scope);
          setMessages((prev) => [
            ...prev,
            {
              ...buildAssistantMessage(answer, resolvedIntentDiv.code),
              rawIntent: intent,
              askRequest: { question: query, scope },
            },
          ]);
          return;
        } catch (aiErr) {
          if (!isAiBackendUnavailable(aiErr)) {
            setMessages((prev) => [
              ...prev,
              {
                id: `err-${Date.now()}`,
                sender: 'assistant',
                text: extractAiErrorMessage(aiErr),
                timestamp: dayjs().format('hh:mm A'),
              },
            ]);
            return;
          }
          // Backend unreachable: fall through to the live-API report engine.
        }
      }

      // 3. GRANULAR LEDGER & DIMENSIONAL REPORT GENERATOR (Supports Gross = PCS / 144)
      const report: NormalizedReportResult = await generateReportData(
        intent,
        divisionsList,
        isDark,
        effectiveUnit,
        intentDepartments,
        can('manufacturing.machine.view'),
      );

      const shortAnswer = wantsDetailedAnswer(query) ? '' : conciseReportText(report, intent, query);

      const botMsg: ChatMessage = {
        id: `b-${Date.now()}`,
        sender: 'assistant',
        concise: Boolean(shortAnswer),
        conciseText: shortAnswer || undefined,
        text: report.summaryText,
        timestamp: dayjs().format('hh:mm A'),
        divisionScope: report.divisionScope,
        departmentScope: report.departmentScope,
        periodLabel: report.periodLabel,
        reportTitle: report.title,
        rawIntent: intent,
        kpiCards: report.kpiCards,
        chartData: report.chartData,
        tableData: report.tableData,
        auditTrail: report.auditTrail,
        proposedAction: report.proposedAction,
        legacyEngine: true,
      };

      // If user asked for a report AND specified PDF / Excel / WhatsApp in the same sentence
      if (exportCmd.format === 'pdf') {
        try {
          const filename = exportAiReportToPdf(botMsg);
          message.success(`PDF downloaded: ${filename}`);
        } catch {}
      } else if (exportCmd.format === 'excel') {
        try {
          const filename = exportAiReportToExcel(botMsg);
          message.success(`Excel file downloaded: ${filename}`);
        } catch {}
      } else if (exportCmd.format === 'whatsapp') {
        const waText = buildAiReportWhatsAppText(botMsg);
        botMsg.whatsappText = waText;
        try {
          navigator.clipboard.writeText(waText);
          message.success('WhatsApp report copied to clipboard');
        } catch {}
      }

      setMessages((prev) => [...prev, botMsg]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text: 'Live ERP data could not be loaded, so no figures are shown. Check that the ERP server is running, then ask again.',
          timestamp: dayjs().format('hh:mm A'),
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  // ══════════════════════════════════════════════════════════════════════════
  // VOICE INPUT — live browser speech → input box (recording is the fallback)
  // ══════════════════════════════════════════════════════════════════════════

  /** Stop the recording, transcribe it and append the text to the input box. */
  const finishRecording = async () => {
    const captured = await stopRecording();
    if (!captured) {
      message.warning('No audio was captured. Please try again.');
      return;
    }
    if (captured.durationSeconds < 0.6) {
      message.warning('The recording was too short. Hold the recording a little longer while you speak.');
      return;
    }
    setTranscribing(true);
    try {
      const audioBase64 = await blobToBase64(captured.blob);
      const result = await aiAssistantService.transcribe(
        audioBase64,
        captured.mimeType,
        voiceLang === 'ur-PK' ? 'ur' : 'en',
      );
      const text = (result.text || '').trim();
      if (!text) {
        message.warning('No speech was recognised. Please speak closer to the microphone and try again.');
        return;
      }
      setInputText((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
      message.success('Transcript added. Review it, then press Send.');
      setTimeout(() => chatInputRef.current?.focus({ cursor: 'end' }), 0);
    } catch (err) {
      const unavailable = (err as { response?: { status?: number } })?.response?.status === 503;
      message.error(
        unavailable
          ? 'This browser cannot type live speech. Open the ERP in Chrome or Edge to use the microphone.'
          : `The recording could not be converted to text: ${extractAiErrorMessage(err)}`,
        6,
      );
    } finally {
      setTranscribing(false);
    }
  };

  /** Stop listening and keep the text in the input box; never sends it. */
  const finishVoice = async () => {
    if (!isLiveListening) {
      await finishRecording();
      return;
    }
    const spoken = await stopLive();
    if (!spoken) {
      message.warning('No speech was heard. Check that the right microphone is selected, then try again.');
      return;
    }
    setInputText(joinSpeech(voiceBaseRef.current, spoken));
    setTimeout(() => chatInputRef.current?.focus({ cursor: 'end' }), 0);
  };

  /** Mic button: start speaking, or stop. */
  const handleMicToggle = async () => {
    if (loading || transcribing) return;
    if (isListening) {
      await finishVoice();
      return;
    }
    if (!isLiveSpeechSupported()) {
      await startRecording();
      return;
    }
    voiceBaseRef.current = inputText;
    startLive(
      voiceLang,
      (spoken) => setInputText(joinSpeech(voiceBaseRef.current, spoken)),
      (problem) => message.error(problem, 6),
    );
  };

  const handleCancelVoice = () => {
    if (isLiveListening) {
      cancelLive();
      setInputText(voiceBaseRef.current);
      return;
    }
    cancelRecording();
  };

  // Safety limit reached (or the microphone was disconnected): keep what was said.
  useEffect(() => {
    if (reachedLimit && isRecording && !transcribing) {
      message.info('Maximum recording length reached. Transcribing what you said.');
      void finishRecording();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reachedLimit]);

  // ── Empty-state suggestion click → re-ask with the recommended scope ──────
  const handleEmptySuggest = (suggestion: AiEmptyStateSuggestion) => {
    if (suggestion.type === 'tip' || !suggestion.label) {
      message.info(suggestion.labelUr || suggestion.label || 'Tip noted');
      return;
    }
    if ((suggestion.type === 'division' || suggestion.type === 'department') && suggestion.value) {
      const div = divisionsList.find((d) => d.id === suggestion.value || d.code === suggestion.value);
      if (div) {
        setSelectedDivisionCode(div.code);
        setSelectedDepartment('ALL');
        handleSend(`Show me production data for ${div.name}`, div.code, 'ALL');
        return;
      }
    }
    if (suggestion.type === 'filter' && suggestion.value) {
      handleSend(suggestion.value);
      return;
    }
    const base = lastQuestionRef.current;
    handleSend(base ? `${base} — try ${suggestion.label}` : suggestion.label);
  };


  const handleDivisionSwitch = (code: string) => {
    setSelectedDivisionCode(code);
    setSelectedDepartment('ALL');
    const meta = divisionsList.find((d) => d.code === code) || DEFAULT_DIVISIONS[1];
    message.info(`Division selected: ${meta.name}. Type your question or click Send (→) to run.`);

    conversationContextRef.current.lastDivisionCode = code;
    conversationContextRef.current.lastDepartmentCode = 'ALL';
  };

  const handleDepartmentSwitch = (deptCode: string) => {
    setSelectedDepartment(deptCode);
    const deptMeta = activeDepartments.find((d) => d.code === deptCode);
    const deptLabel = deptMeta?.name || deptCode;
    message.info(`Department selected: ${deptLabel}. Type your question or click Send (→) to run.`);

    conversationContextRef.current.lastDepartmentCode = deptCode;
  };

  // ── Render Chart with Theme Adaptive Styles ────────────────────────────────
  const renderChart = (chartData: ReportChartData) => {
    const { type, data, dataKeys, xKey, title } = chartData;

    const gridStroke = token.colorBorderSecondary;
    const axisColor = token.colorTextSecondary;
    const tooltipBg = token.colorBgContainer;
    const tooltipBorder = token.colorBorder;

    if (type === 'pie') {
      return (
        <div style={{ marginTop: 14 }}>
          {title && (
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8, color: token.colorText }}>
              {title}
            </div>
          )}
          <ResponsiveContainer width="100%" height={260}>
            <PieChart>
              <Pie
                data={data}
                cx="50%"
                cy="50%"
                outerRadius={95}
                dataKey="value"
                nameKey="name"
                label={({ name, percent }: any) => `${name} (${(percent * 100).toFixed(0)}%)`}
                labelLine={false}
              >
                {data.map((entry: any, index: number) => (
                  <Cell key={`cell-${index}`} fill={resolveTone(entry.fill, token, CHART_COLORS[index % CHART_COLORS.length])} />
                ))}
              </Pie>
              <ReTooltip
                contentStyle={{ background: tooltipBg, borderColor: tooltipBorder, borderRadius: 8, color: token.colorText }}
                formatter={(val: any) => formatQty(val)}
              />
              <Legend wrapperStyle={{ color: axisColor }} />
            </PieChart>
          </ResponsiveContainer>
        </div>
      );
    }

    if (type === 'line') {
      return (
        <div style={{ marginTop: 14 }}>
          {title && (
            <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8, color: token.colorText }}>
              {title}
            </div>
          )}
          <ResponsiveContainer width="100%" height={250}>
            <LineChart data={data} margin={{ top: 8, right: 20, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
              <XAxis dataKey={xKey} stroke={axisColor} tick={{ fontSize: 11, fill: axisColor }} />
              <YAxis stroke={axisColor} tick={{ fontSize: 11, fill: axisColor }} tickFormatter={(v) => formatQty(v)} />
              <ReTooltip
                contentStyle={{ background: tooltipBg, borderColor: tooltipBorder, borderRadius: 8, color: token.colorText }}
                formatter={(val: any) => formatQty(val)}
              />
              <Legend wrapperStyle={{ color: axisColor }} />
              {dataKeys.map((dk) => (
                <Line key={dk.key} type="monotone" dataKey={dk.key} name={dk.name} stroke={resolveTone(dk.color, token)} strokeWidth={2.5} dot={{ r: 4 }} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      );
    }

    return (
      <div style={{ marginTop: 14 }}>
        {title && (
          <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 8, color: token.colorText }}>
            {title}
          </div>
        )}
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={data} margin={{ top: 8, right: 20, left: 0, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} />
            <XAxis dataKey={xKey} stroke={axisColor} tick={{ fontSize: 11, fill: axisColor }} />
            <YAxis stroke={axisColor} tick={{ fontSize: 11, fill: axisColor }} tickFormatter={(v) => formatQty(v)} />
            <ReTooltip
              contentStyle={{ background: tooltipBg, borderColor: tooltipBorder, borderRadius: 8, color: token.colorText }}
              formatter={(val: any) => formatQty(val)}
            />
            <Legend wrapperStyle={{ color: axisColor }} />
            {dataKeys.map((dk) => (
              <Bar key={dk.key} dataKey={dk.key} name={dk.name} fill={resolveTone(dk.color, token)} radius={[4, 4, 0, 0]} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
    );
  };

  return (
    <div
      style={{
        ...aiToneVars(token),
        display: 'flex',
        flexDirection: 'column',
        height: isMobile ? 'calc(100dvh - 70px)' : 'calc(100vh - 70px)',
        background: token.colorBgLayout,
        color: token.colorText,
        overflow: 'hidden',
      }}
    >
      {/* ── Top Header (Slim & Modern) ─────────────────────────────────── */}
      <div
        style={{
          background: `linear-gradient(90deg, ${token.colorPrimary} 0%, ${token.colorPrimaryActive} 100%)`,
          color: token.colorTextLightSolid,
          padding: isMobile ? '6px 10px' : '8px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          boxShadow: token.boxShadowTertiary,
          zIndex: 10,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          minHeight: 50,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Tooltip
            title={
              isMobile
                ? 'History & Quick Prompts'
                : sidebarOpen
                ? 'Hide History & Prompts'
                : 'Show History & Prompts'
            }
          >
            <Button
              type="text"
              aria-label="History & Quick Prompts"
              icon={isMobile ? <HistoryOutlined /> : sidebarOpen ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />}
              onClick={() => setSidebarOpen((prev) => !prev)}
              style={{
                color: token.colorTextLightSolid,
                background: withAlpha(token.colorTextLightSolid, 0.15),
                border: `1px solid ${withAlpha(token.colorTextLightSolid, 0.25)}`,
                borderRadius: 6,
                fontSize: 14,
              }}
            />
          </Tooltip>

          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: withAlpha(token.colorTextLightSolid, 0.2),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 17,
            }}
          >
            <RobotOutlined style={{ color: token.colorTextLightSolid }} />
          </div>

          <div>
            <div style={{ fontWeight: 800, fontSize: 15, letterSpacing: '0.2px', lineHeight: 1.2 }}>
              PWI AI Assistant & Analytics
            </div>
            <div style={{ fontSize: 10, color: withAlpha(token.colorTextLightSolid, 0.85), display: isMobile ? 'none' : 'flex', alignItems: 'center', gap: 6 }}>
              <span>Live Manufacturing Intelligence</span>
              <span>•</span>
              <Badge status="processing" color={token.colorSuccess} text={<span style={{ color: withAlpha(token.colorTextLightSolid, 0.85), fontSize: 10 }}>Supabase Live</span>} />
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {canAiSettings && (
            <Button
              size="small"
              icon={<ApiOutlined />}
              onClick={() => navigate('/settings/ai-provider')}
              style={{
                background: withAlpha(token.colorTextLightSolid, 0.15),
                color: token.colorTextLightSolid,
                borderColor: withAlpha(token.colorTextLightSolid, 0.35),
                fontWeight: 600,
                fontSize: 12,
                borderRadius: 6,
                backdropFilter: 'blur(4px)',
              }}
            >
              {!isMobile && 'AI Providers (BYOK)'}
            </Button>
          )}
          <Button
            type="primary"
            size="small"
            icon={<PlusOutlined />}
            onClick={handleNewChat}
            style={{
              background: token.colorTextLightSolid,
              color: token.colorPrimary,
              borderColor: token.colorTextLightSolid,
              fontWeight: 700,
              fontSize: 12,
              borderRadius: 6,
              boxShadow: token.boxShadowTertiary,
            }}
          >
            {!isMobile && 'New Chat'}
          </Button>
        </div>
      </div>

      {/* ── Main Body: Left Sidebar + Central Chat Area ───────────────── */}
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden', position: 'relative', minHeight: 0 }}>
        {/* Mobile backdrop: tap outside the slide-over drawer to close it */}
        {isMobile && sidebarOpen && (
          <div
            onClick={() => setSidebarOpen(false)}
            style={{
              position: 'absolute',
              inset: 0,
              background: token.colorBgMask,
              zIndex: 20,
            }}
          />
        )}
        {/* ── Left Sidebar (Chat History & Quick Prompts) ─────────────── */}
        <div
          style={{
            ...(isMobile
              ? {
                  position: 'absolute' as const,
                  top: 0,
                  bottom: 0,
                  left: 0,
                  width: 'min(320px, 86vw)',
                  minWidth: 0,
                  transform: sidebarOpen ? 'translateX(0)' : 'translateX(-102%)',
                  transition: 'transform 0.22s ease, visibility 0.22s',
                  boxShadow: sidebarOpen ? token.boxShadowSecondary : 'none',
                }
              : {
                  width: sidebarOpen ? 260 : 0,
                  minWidth: sidebarOpen ? 260 : 0,
                  transition: 'width 0.22s cubic-bezier(0.4, 0, 0.2, 1)',
                }),
            background: token.colorBgContainer,
            borderRight: `1px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            visibility: sidebarOpen ? 'visible' : 'hidden',
            zIndex: isMobile ? 30 : 5,
          }}
        >
          {/* Sidebar Top: New Chat & Search */}
          <div style={{ padding: '12px 12px 8px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
            <Button
              type="dashed"
              block
              icon={<PlusOutlined />}
              onClick={handleNewChat}
              style={{
                marginBottom: 10,
                borderColor: token.colorPrimary,
                color: AI_TONE.primary,
                fontWeight: 600,
                fontSize: 12,
                borderRadius: 8,
              }}
            >
              Start New Chat
            </Button>
            <Input
              size="small"
              placeholder="Search chat history..."
              prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              allowClear
              style={{ borderRadius: 6, fontSize: 11 }}
            />
          </div>

          {/* Sidebar Middle: Chat Sessions List */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '8px 10px' }}>
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: token.colorTextTertiary,
                textTransform: 'uppercase',
                letterSpacing: '0.6px',
                marginBottom: 6,
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <HistoryOutlined /> Past Sessions ({filteredSessions.length})
            </div>

            {filteredSessions.length === 0 ? (
              <div style={{ padding: '16px 8px', textAlign: 'center', fontSize: 11, color: token.colorTextTertiary }}>
                {historySearch ? 'No matching sessions found' : 'No previous chat sessions yet'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {filteredSessions.map((s) => {
                  const isActive = s.id === currentSessionId;
                  return (
                    <div
                      key={s.id}
                      onClick={() => handleSelectSession(s)}
                      style={{
                        padding: '7px 10px',
                        borderRadius: 8,
                        cursor: 'pointer',
                        background: isActive
                          ? (token.colorPrimaryBg)
                          : 'transparent',
                        border: isActive
                          ? `1px solid ${token.colorPrimary}`
                          : '1px solid transparent',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        transition: 'all 0.15s ease',
                      }}
                      onMouseEnter={(e) => {
                        if (!isActive) e.currentTarget.style.background = token.colorFillAlter;
                      }}
                      onMouseLeave={(e) => {
                        if (!isActive) e.currentTarget.style.background = 'transparent';
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
                        <MessageOutlined style={{ color: isActive ? token.colorPrimary : (token.colorTextTertiary), fontSize: 12 }} />
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: isActive ? 700 : 500,
                              color: isActive
                                ? (token.colorPrimaryText)
                                : (token.colorText),
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {s.title}
                          </div>
                          <div style={{ fontSize: 10, color: token.colorTextTertiary }}>
                            {s.timestamp}
                          </div>
                        </div>
                      </div>

                      <Tooltip title="Delete session">
                        <Button
                          type="text"
                          size="small"
                          icon={<DeleteOutlined style={{ fontSize: 11 }} />}
                          onClick={(e) => handleDeleteSession(s.id, e)}
                          style={{
                            color: token.colorTextTertiary,
                            padding: 0,
                            width: 20,
                            height: 20,
                            minWidth: 20,
                          }}
                        />
                      </Tooltip>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Sidebar Bottom: Quick Action Prompts */}
          <div
            style={{
              padding: '10px 10px',
              borderTop: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgLayout,
            }}
          >
            <div
              style={{
                fontSize: 10,
                fontWeight: 700,
                color: token.colorTextSecondary,
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
                marginBottom: 6,
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              <ThunderboltOutlined style={{ color: token.colorWarning }} /> Quick Analytics
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 180, overflowY: 'auto' }}>
              {quickActionChips.map((chip) => (
                <button
                  key={chip.label}
                  onClick={() => handleSend(chip.query)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '5px 8px',
                    borderRadius: 6,
                    fontSize: 11,
                    textAlign: 'left',
                    cursor: 'pointer',
                    background: token.colorBgContainer,
                    color: token.colorText,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    transition: 'all 0.15s ease',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.borderColor = token.colorPrimary;
                    e.currentTarget.style.color = token.colorPrimary;
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.borderColor = token.colorBorderSecondary;
                    e.currentTarget.style.color = token.colorText;
                  }}
                >
                  {chip.icon && <span style={{ fontSize: 12 }}>{chip.icon}</span>}
                  <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {chip.label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* ── Main Workspace: Messages & Bottom Dock ──────────────────── */}
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', minWidth: 0, width: '100%' }}>

      {/* ── Chat Messages Body ───────────────────────────────────────────── */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: isMobile ? '10px 8px' : '16px 20px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          minWidth: 0,
        }}
      >
        <div style={{ width: '100%', maxWidth: '100%', minWidth: 0 }}>
          {/* Welcome Screen */}
          {messages.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '30px 10px 10px', animation: 'fadeIn 0.3s ease' }}>
              <div
                style={{
                  width: 76,
                  height: 76,
                  borderRadius: 22,
                  background: `linear-gradient(135deg, ${token.colorPrimary} 0%, ${token.colorPrimaryActive} 100%)`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: token.colorTextLightSolid,
                  fontSize: 38,
                  margin: '0 auto 16px',
                  boxShadow: token.boxShadowSecondary,
                }}
              >
                <RobotOutlined />
              </div>

              <h2 style={{ fontSize: 24, fontWeight: 800, color: token.colorText, marginBottom: 6 }}>
                PWI AI Assistant & Analytics
              </h2>
              <p
                style={{
                  fontSize: 14,
                  color: token.colorTextSecondary,
                  maxWidth: 680,
                  margin: '0 auto 8px',
                  lineHeight: 1.6,
                }}
              >
                Active Plant Scope: <strong>{activeDivisionMeta.name}</strong> ({activeDivisionMeta.uom})
                <br />
                Natural Language ERP Reporting: Query operators, machines, departments, items, customer dispatches, downtime, and time-series trends.
              </p>

              {/* Active Division Banner */}
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 14px',
                  borderRadius: 20,
                  background: token.colorPrimaryBg,
                  border: `1px solid ${token.colorPrimaryBorder}`,
                  color: token.colorPrimaryText,
                  fontSize: 12,
                  fontWeight: 600,
                  margin: '10px auto 24px',
                }}
              >
                <Badge status="processing" color={token.colorPrimary} />
                Active Scope: {activeDivisionMeta.name} • Unit: {activeDivisionMeta.uom}
              </div>

              {/* Context-sensitive suggestions grid */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
                  gap: 10,
                  maxWidth: 880,
                  margin: '0 auto',
                }}
              >
                {currentSuggestions.map((item, idx) => (
                  <button
                    key={idx}
                    onClick={() => handleSend(item.query)}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: token.colorBgContainer,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      color: token.colorText,
                      fontSize: 13,
                      cursor: 'pointer',
                      textAlign: 'left',
                      transition: 'all 0.18s ease',
                      boxShadow: token.boxShadowTertiary,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.background = token.colorPrimaryBg;
                      e.currentTarget.style.borderColor = token.colorPrimary;
                      e.currentTarget.style.transform = 'translateY(-1px)';
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = token.colorBgContainer;
                      e.currentTarget.style.borderColor = token.colorBorderSecondary;
                      e.currentTarget.style.transform = 'translateY(0)';
                    }}
                  >
                    <div style={{ fontWeight: 700, color: token.colorPrimaryText }}>
                      {item.label}
                    </div>
                    <div style={{ fontSize: 11, color: token.colorTextSecondary }}>
                      {item.subtitle}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Message Thread */
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: msg.sender === 'user' ? 'flex-end' : 'flex-start',
                    width: '100%',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      gap: 10,
                      maxWidth: msg.sender === 'user' ? (isMobile ? '92%' : '80%') : '100%',
                      alignItems: 'flex-start',
                      flexDirection: msg.sender === 'user' ? 'row-reverse' : 'row',
                      width: msg.sender === 'assistant' ? '100%' : undefined,
                    }}
                  >
                    {msg.sender === 'assistant' && !isMobile && (
                      <div
                        style={{
                          width: 36,
                          height: 36,
                          borderRadius: '50%',
                          background: `linear-gradient(135deg, ${token.colorPrimary} 0%, ${token.colorPrimaryActive} 100%)`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: token.colorTextLightSolid,
                          fontSize: 18,
                          flexShrink: 0,
                          marginTop: 2,
                          boxShadow: token.boxShadowTertiary,
                        }}
                      >
                        <RobotOutlined />
                      </div>
                    )}

                    <div
                      style={{
                        background: msg.sender === 'user'
                          ? token.colorPrimary
                          : (token.colorBgContainer),
                        color: msg.sender === 'user'
                          ? token.colorTextLightSolid
                          : (token.colorText),
                        padding: isMobile ? '10px 10px' : '14px 18px',
                        borderRadius: msg.sender === 'user' ? '18px 18px 4px 18px' : '18px 18px 18px 4px',
                        fontSize: 14,
                        lineHeight: 1.6,
                        boxShadow: token.boxShadowSecondary,
                        border: msg.sender === 'user'
                          ? 'none'
                          : (`1px solid ${token.colorBorderSecondary}`),
                        wordBreak: 'break-word',
                        flex: msg.sender === 'assistant' ? 1 : undefined,
                        minWidth: 0,
                      }}
                    >
                      {/* Report Title Banner */}
                      {msg.reportTitle && !(msg.concise && !msg.expanded) && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 8,
                            paddingBottom: 10,
                            marginBottom: 12,
                            borderBottom: `1px solid ${token.colorBorderSecondary}`,
                          }}
                        >
                          <div style={{ fontWeight: 800, fontSize: 15, color: token.colorPrimaryText }}>
                            {msg.reportTitle}
                          </div>
                          {msg.legacyEngine && (
                            <Tooltip title="The AI engine is offline, so the standard report engine built this answer from live ERP records.">
                              <Tag color="processing" style={{ margin: 0 }}>
                                Live ERP data, standard report (AI engine offline)
                              </Tag>
                            </Tooltip>
                          )}
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                            {msg.divisionScope && (
                              <Tag color="blue" style={{ margin: 0 }}>{msg.divisionScope}</Tag>
                            )}
                            {msg.departmentScope && msg.departmentScope !== 'ALL' && (
                              <Tag color="cyan" style={{ margin: 0 }}>{msg.departmentScope}</Tag>
                            )}
                            {msg.periodLabel && (
                              <Tag color="purple" style={{ margin: 0 }}>{msg.periodLabel}</Tag>
                            )}
                            {/* Executive Export Action Suite: WhatsApp, PDF, Excel, Copy */}
                            <Tooltip title="Format & share on WhatsApp">
                              <Button
                                size="small"
                                icon={<WhatsAppOutlined />}
                                onClick={() => handleOpenWhatsAppModal(msg)}
                                style={{
                                  background: token.colorSuccess,
                                  borderColor: token.colorSuccess,
                                  color: token.colorTextLightSolid,
                                  fontWeight: 700,
                                  fontSize: 11.5,
                                  borderRadius: 6,
                                }}
                              >
                                WhatsApp
                              </Button>
                            </Tooltip>
                            {(canAiExport || canAiPrint) && (
                              <Tooltip title="Download PDF Report">
                                <Button
                                  size="small"
                                  icon={<FilePdfOutlined />}
                                  onClick={() => handleExportPdf(msg)}
                                  style={{
                                    background: token.colorError,
                                    borderColor: token.colorError,
                                    color: token.colorTextLightSolid,
                                    fontWeight: 700,
                                    fontSize: 11.5,
                                    borderRadius: 6,
                                  }}
                                >
                                  PDF
                                </Button>
                              </Tooltip>
                            )}
                            {canAiExport && (
                              <Tooltip title="Download Excel (.xls) Report">
                                <Button
                                  size="small"
                                  icon={<FileExcelOutlined />}
                                  onClick={() => handleExportExcel(msg)}
                                  style={{
                                    background: token.colorSuccessActive,
                                    borderColor: token.colorSuccessActive,
                                    color: token.colorTextLightSolid,
                                    fontWeight: 700,
                                    fontSize: 11.5,
                                    borderRadius: 6,
                                  }}
                                >
                                  Excel
                                </Button>
                              </Tooltip>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Text Summary (renders **bold** and `code` cleanly without raw asterisks) */}
                      <div
                        dir={msg.sender === 'user' ? 'auto' : undefined}
                        style={{
                          color: msg.sender === 'user' ? token.colorTextLightSolid : (token.colorText),
                          ...(msg.concise && !msg.expanded
                            ? { fontSize: token.fontSizeLG, fontVariantNumeric: 'tabular-nums' }
                            : {}),
                        }}
                      >
                        {msg.sender === 'assistant'
                          ? renderRichText((msg.concise && !msg.expanded && msg.conciseText) || msg.text)
                          : msg.text}
                      </div>

                      {/* Inline WhatsApp Formatted Report Box (when requested via chat/voice) */}
                      {msg.whatsappText && (
                        <div
                          style={{
                            marginTop: 12,
                            padding: 14,
                            borderRadius: 10,
                            border: `1.5px solid ${token.colorSuccess}`,
                            background: token.colorSuccessBg,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: 8,
                              marginBottom: 10,
                              paddingBottom: 8,
                              borderBottom: `1px solid ${token.colorSuccessBorder}`,
                            }}
                          >
                            <span style={{ fontWeight: 800, color: token.colorSuccess, fontSize: 13 }}>
                              <WhatsAppOutlined /> Ready-to-Share WhatsApp Report
                            </span>
                            <div style={{ display: 'flex', gap: 8 }}>
                              <Button
                                size="small"
                                icon={<CopyOutlined />}
                                onClick={() => {
                                  const liveWa = buildAiReportWhatsAppText(msg);
                                  navigator.clipboard.writeText(liveWa);
                                  message.success('WhatsApp message copied to clipboard');
                                }}
                                style={{ fontWeight: 600 }}
                              >
                                Copy Text
                              </Button>
                              <Button
                                size="small"
                                type="primary"
                                icon={<WhatsAppOutlined />}
                                onClick={() => shareAiReportOnWhatsApp(buildAiReportWhatsAppText(msg))}
                                style={{ background: token.colorSuccess, borderColor: token.colorSuccess, fontWeight: 700 }}
                              >
                                Send on WhatsApp
                              </Button>
                            </div>
                          </div>
                          <pre
                            style={{
                              margin: 0,
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                              fontFamily: 'inherit',
                              fontSize: 12.5,
                              lineHeight: 1.55,
                              maxHeight: 380,
                              overflowY: 'auto',
                              color: 'var(--theme-text)',
                            }}
                          >
                            {buildAiReportWhatsAppText(msg)}
                          </pre>
                        </div>
                      )}

                      {/* Backend AI answer: dynamic chart / clean striped table /
                          bilingual empty state — driven by the validated
                          `chart` payload contract from the NestJS orchestrator. */}
                      {msg.backendAnswer && (
                        <AiAnswerCard
                          answer={msg.backendAnswer}
                          isDark={isDark}
                          uomOverride={uomOverride}
                          concise={Boolean(msg.concise && !msg.expanded)}
                          onSuggest={handleEmptySuggest}
                        />
                      )}

                      {msg.concise && (
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                          <Button
                            size="small"
                            aria-expanded={Boolean(msg.expanded)}
                            loading={detailsLoadingId === msg.id}
                            disabled={detailsLoadingId !== null && detailsLoadingId !== msg.id}
                            onClick={() => void handleToggleDetails(msg)}
                            style={{ fontWeight: 600, color: token.colorPrimaryText, borderColor: token.colorPrimaryBorder }}
                          >
                            {msg.expanded ? 'Hide Full Details' : 'Show Full Details'}
                          </Button>
                          {!msg.expanded && uomOverride === 'Gross' &&
                            msg.rawIntent?.requestedUnit !== 'Gross' &&
                            !/\/\s*144\b/.test(msg.backendAnswer?.sql ?? '') &&
                            msg.backendAnswer?.columns.some((c) => GROSS_CONVERTIBLE_COL_REGEX.test(c)) && (
                            <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
                              Figure as recorded. Full details show Gross.
                            </span>
                          )}
                          {!msg.expanded && msg.legacyEngine && (
                            <Tag color="processing" style={{ margin: 0 }}>Live ERP data, standard report</Tag>
                          )}
                        </div>
                      )}

                      {/* Safe Action Card (Write Operations) */}
                      {msg.proposedAction && (
                        <div
                          style={{
                            margin: '14px 0',
                            padding: 14,
                            borderRadius: 10,
                            background: token.colorWarningBg,
                            border: `1.5px solid ${token.colorWarning}`,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: token.colorWarningText, fontSize: 14 }}>
                            <SafetyCertificateOutlined />
                            <span>Executive Authorization Guard — Safe Confirmation Required</span>
                          </div>
                          <div style={{ fontSize: 12.5, color: token.colorText, margin: '8px 0' }}>
                            {msg.proposedAction.description}. The AI Assistant requires explicit confirmation before executing modifications to protect ERP audit integrity:
                          </div>
                          <div style={{ fontSize: 12, padding: '8px 10px', background: token.colorWarningBg, borderRadius: 6, fontFamily: 'monospace' }}>
                            <div><strong>Operation:</strong> {msg.proposedAction.actionType}</div>
                            <div><strong>Target Entity:</strong> {msg.proposedAction.target}</div>
                            {msg.proposedAction.oldValue !== undefined && <div><strong>Current Recorded Value:</strong> {msg.proposedAction.oldValue}</div>}
                            <div><strong>Requested New Value:</strong> {msg.proposedAction.newValue}</div>
                          </div>
                          <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
                            <Button
                              size="small"
                              type="primary"
                              style={{ background: token.colorWarning, borderColor: token.colorWarning }}
                              onClick={() => message.success('Action logged and submitted for managerial approval.')}
                            >
                              Authorize & Queue
                            </Button>
                            <Button size="small" onClick={() => message.info('Action cancelled.')}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      )}

                      {/* Primary Focus: Audited Granular Detailed Ledger Table */}
                      {msg.tableData && !(msg.concise && !msg.expanded) && (
                        <div
                          style={{
                            marginTop: 14,
                            borderRadius: 8,
                            overflowX: 'auto',
                            overflowY: 'hidden',
                            WebkitOverflowScrolling: 'touch',
                            maxWidth: '100%',
                            border: '1px solid var(--theme-border)',
                            background: 'var(--theme-surface)',
                          }}
                        >
                          <Table
                            size="small"
                            pagination={false}
                            dataSource={msg.tableData.rows}
                            rowKey={(r, i) => r.id || r.machine || r.operator || r.code || String(i)}
                            columns={msg.tableData.columns}
                            scroll={{ x: 'max-content' }}
                            onRow={(record: any) => {
                              if (record?.isSectionHeader) {
                                return {
                                  style: {
                                    background: token.colorPrimaryBg,
                                    borderTop: `2px solid ${token.colorPrimary}`,
                                    borderBottom: `1px solid ${token.colorPrimaryBorder}`,
                                    fontWeight: 700,
                                  },
                                };
                              }
                              if (record?.isGrandTotal) {
                                return {
                                  style: {
                                    background: token.colorSuccessBg,
                                    borderTop: `2px solid ${token.colorSuccess}`,
                                    borderBottom: `2px solid ${token.colorSuccess}`,
                                    fontWeight: 700,
                                  },
                                };
                              }
                              if (record?.isSubtotal) {
                                return {
                                  style: {
                                    background: token.colorPrimaryBg,
                                    borderTop: `1.5px solid ${token.colorPrimary}`,
                                    borderBottom: `1px solid ${token.colorPrimaryBorder}`,
                                    fontWeight: 600,
                                  },
                                };
                              }
                              return {};
                            }}
                          />
                        </div>
                      )}

                      {/* Chart */}
                      {msg.chartData && !(msg.concise && !msg.expanded) && renderChart(msg.chartData)}

                      {/* Bottom-Anchored Executive Summary KPI Cards (Quick Reference at End of Document) */}
                      {msg.kpiCards && msg.kpiCards.length > 0 && !(msg.concise && !msg.expanded) && (
                        <div style={{ marginTop: 18 }}>
                          <div
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              textTransform: 'uppercase',
                              letterSpacing: '0.05em',
                              color: token.colorTextSecondary,
                              marginBottom: 8,
                            }}
                          >
                            Executive Summary KPI Reference
                          </div>
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                              gap: 10,
                              marginBottom: 14,
                            }}
                          >
                            {msg.kpiCards.map((kpi, idx) => (
                              <div
                                key={idx}
                                style={{
                                  background: token.colorFillAlter,
                                  border: `1px solid ${token.colorBorderSecondary}`,
                                  borderRadius: 10,
                                  padding: '10px 12px',
                                  borderLeft: `3px solid ${kpi.color || token.colorPrimary}`,
                                }}
                              >
                                <div style={{ fontSize: 11, color: token.colorTextSecondary, fontWeight: 600 }}>
                                  {kpi.title}
                                </div>
                                <div style={{ fontSize: 17, fontWeight: 800, color: kpi.color || (token.colorText), marginTop: 2 }}>
                                  {kpi.value} <span style={{ fontSize: 11, fontWeight: 500, color: token.colorTextSecondary }}>{kpi.unit || ''}</span>
                                </div>
                                {kpi.subtitle && (
                                  <div style={{ fontSize: 10.5, color: token.colorTextTertiary, marginTop: 2 }}>
                                    {kpi.subtitle}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Audit Trail & Data Source Transparency Box */}
                      {msg.auditTrail && !(msg.concise && !msg.expanded) && (
                        <div
                          style={{
                            marginTop: 10,
                            padding: '8px 12px',
                            borderRadius: 6,
                            background: token.colorFillQuaternary,
                            border: `1px dashed ${token.colorBorder}`,
                            fontSize: 11,
                            color: token.colorTextSecondary,
                            display: 'flex',
                            flexWrap: 'wrap',
                            justifyContent: 'space-between',
                            gap: 8,
                          }}
                        >
                          <div>
                            <span style={{ fontWeight: 600 }}>Data Source:</span> {msg.auditTrail.dataSource} • <span style={{ fontWeight: 600 }}>Filters:</span> {msg.auditTrail.filters.join(', ')}
                          </div>
                          <div>
                            <span style={{ fontWeight: 600 }}>Records Audited:</span> {msg.auditTrail.recordsExamined} • <span>{msg.auditTrail.timestamp}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Timestamp + export & copy actions */}
                  <div
                    style={{
                      fontSize: 11,
                      color: token.colorTextSecondary,
                      marginTop: 5,
                      marginLeft: msg.sender === 'assistant' ? 46 : 0,
                      marginRight: msg.sender === 'user' ? 8 : 0,
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <span>{msg.timestamp}</span>
                    {msg.sender === 'assistant' && (
                      <>
                        <Tooltip title="Format & share on WhatsApp">
                          <Button
                            type="text"
                            size="small"
                            icon={<WhatsAppOutlined style={{ color: token.colorSuccess }} />}
                            onClick={() => handleOpenWhatsAppModal(msg)}
                            style={{ fontSize: 11.5, padding: '0 6px', height: 'auto', color: token.colorSuccess, fontWeight: 600 }}
                          >
                            WhatsApp
                          </Button>
                        </Tooltip>
                        {(canAiExport || canAiPrint) && (
                          <Tooltip title="Download PDF Report">
                            <Button
                              type="text"
                              size="small"
                              icon={<FilePdfOutlined style={{ color: token.colorError }} />}
                              onClick={() => handleExportPdf(msg)}
                              style={{ fontSize: 11.5, padding: '0 6px', height: 'auto', color: token.colorError, fontWeight: 600 }}
                            >
                              PDF
                            </Button>
                          </Tooltip>
                        )}
                        {canAiExport && (
                          <Tooltip title="Download Excel (.xls) Report">
                            <Button
                              type="text"
                              size="small"
                              icon={<FileExcelOutlined style={{ color: token.colorSuccess }} />}
                              onClick={() => handleExportExcel(msg)}
                              style={{ fontSize: 11.5, padding: '0 6px', height: 'auto', color: token.colorSuccess, fontWeight: 600 }}
                            >
                              Excel
                            </Button>
                          </Tooltip>
                        )}
                        <Tooltip title="Copy Report">
                          <Button
                            type="text"
                            size="small"
                            icon={copiedId === msg.id ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
                            onClick={() => handleCopy(msg)}
                            style={{ fontSize: 11.5, padding: '0 6px', height: 'auto', color: token.colorTextSecondary }}
                          >
                            Copy
                          </Button>
                        </Tooltip>
                      </>
                    )}
                  </div>
                </div>
              ))}

              {loading && (
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginLeft: 4 }}>
                  <div
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: '50%',
                      background: `linear-gradient(135deg, ${token.colorPrimary} 0%, ${token.colorPrimaryActive} 100%)`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: token.colorTextLightSolid,
                      fontSize: 18,
                    }}
                  >
                    <RobotOutlined />
                  </div>
                  <div
                    style={{
                      background: token.colorBgContainer,
                      padding: '12px 18px',
                      borderRadius: '16px 16px 16px 4px',
                      border: `1px solid ${token.colorBorderSecondary}`,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      color: token.colorTextSecondary,
                      fontSize: 13,
                    }}
                  >
                    <Spin size="small" />
                    <span>
                      {loadingKind === 'voice'
                        ? `Querying live ERP data for ${activeDivisionMeta.name}…`
                        : `Analyzing live ERP production, operator and machine metrics for ${activeDivisionMeta.name}...`}
                    </span>
                  </div>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* ── Bottom Input Dock: Division & Dept Selectors + Ask Anything Input + Sticky Settings Gear + Voice Mic ── */}
      <div
        style={{
          background: token.colorBgContainer,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
          padding: isMobile ? '8px 8px calc(8px + env(safe-area-inset-bottom, 0px))' : '10px 20px',
          boxShadow: token.boxShadowTertiary,
          zIndex: 10,
        }}
      >
        <div style={{ width: '100%', maxWidth: '100%' }}>
          {(isListening || transcribing) && (
            <div
              role="status"
              aria-live="polite"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
                marginBottom: 6,
                padding: '6px 12px',
                borderRadius: token.borderRadiusLG,
                background: isListening ? token.colorErrorBg : token.colorPrimaryBg,
                border: `1px solid ${isListening ? token.colorErrorBorder : token.colorPrimaryBorder}`,
                color: token.colorText,
                fontSize: 12.5,
              }}
            >
              {isListening ? (
                <>
                  <span
                    className="ai-rec-dot"
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: '50%',
                      background: token.colorError,
                      flexShrink: 0,
                    }}
                  />
                  <strong style={{ color: token.colorErrorText }}>{isLiveListening ? 'Listening' : 'Recording'}</strong>
                  <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>{formatClock(elapsedSeconds)}</span>
                  {!isMobile && (
                    <span style={{ color: token.colorTextSecondary }}>
                      {isLiveListening && !isLiveReady
                        ? 'Allow the microphone if the browser asks.'
                        : `Speak in ${voiceLang === 'ur-PK' ? 'Urdu' : 'English'}. Pauses are fine.`}
                    </span>
                  )}
                  <span style={{ flex: 1 }} />
                  <Button size="small" onClick={handleCancelVoice}>
                    Cancel
                  </Button>
                  <Button size="small" type="primary" danger onClick={() => void finishVoice()}>
                    Stop
                  </Button>
                </>
              ) : (
                <>
                  <Spin size="small" />
                  <span>Transcribing your recording…</span>
                </>
              )}
            </div>
          )}
          {/* Unified Zero-Scroll Bottom Dock: Division Dropdown + Dept/Section Dropdown + Chat Input + Sticky Settings Gear + Mic + Send */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: isMobile ? 6 : 8,
              flexWrap: 'wrap',
              background: token.colorFillAlter,
              border: isListening
                ? `1.5px solid ${token.colorError}`
                : `1.5px solid ${token.colorPrimaryBorder}`,
              borderRadius: isMobile ? 18 : 28,
              padding: isMobile ? '8px' : '6px 8px 6px 12px',
              transition: 'all 0.2s ease',
              boxShadow: isListening
                ? `0 0 14px ${withAlpha(token.colorError, 0.45)}`
                : token.boxShadowTertiary,
            }}
          >
            {/* Bottom-Anchored Division Selector (inline next to chat input) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                order: 1,
                ...(isMobile ? { flex: '1 1 calc(50% - 4px)', minWidth: 0 } : { flexShrink: 0 }),
              }}
            >
              <ApartmentOutlined style={{ color: token.colorPrimary, fontSize: 13 }} />
              <Select
                size="small"
                value={selectedDivisionCode}
                onChange={handleDivisionSwitch}
                style={{ width: isMobile ? '100%' : 155, minWidth: 0, flex: isMobile ? 1 : undefined, fontSize: 12 }}
                popupMatchSelectWidth={200}
                options={divisionsList.map((div) => ({
                  value: div.code,
                  label: div.name,
                }))}
              />
            </div>

            {/* Bottom-Anchored Dept / Section Selector (inline next to chat input) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                order: 2,
                ...(isMobile ? { flex: '1 1 calc(50% - 4px)', minWidth: 0 } : { flexShrink: 0 }),
              }}
            >
              <FilterOutlined style={{ color: token.colorInfo, fontSize: 12 }} />
              <Select
                size="small"
                value={selectedDepartment}
                onChange={handleDepartmentSwitch}
                style={{ width: isMobile ? '100%' : 155, minWidth: 0, flex: isMobile ? 1 : undefined, fontSize: 12 }}
                popupMatchSelectWidth={220}
                disabled={selectedDivisionCode === 'ALL'}
                options={[
                  { value: 'ALL', label: 'All Departments' },
                  ...activeDepartments.map((dept) => ({
                    value: dept.code,
                    label: dept.name,
                  })),
                ]}
              />
            </div>

            {/* Bottom-Anchored Specific Date Picker (select date, then click Send to run) */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                order: 3,
                ...(isMobile
                  ? { flex: '1 1 100%', minWidth: 0 }
                  : {
                      flexShrink: 0,
                      paddingRight: 6,
                      borderRight: `1px solid ${token.colorBorder}`,
                    }),
              }}
            >
              <Tooltip title="Select Date (then type your question or click Send →)">
                <DatePicker
                  size="small"
                  format="DD-MMM-YYYY"
                  placeholder="Select Date"
                  allowClear
                  value={selectedDate ? dayjs(selectedDate) : null}
                  onChange={(d) => {
                    const iso = d ? d.format('YYYY-MM-DD') : null;
                    setSelectedDate(iso);
                    if (d) {
                      message.info(`Date selected: ${d.format('DD-MMM-YYYY')}. Type your question or click Send (→) to run.`);
                    }
                  }}
                  style={{ width: isMobile ? '100%' : 128, fontSize: 12 }}
                />
              </Tooltip>
            </div>

            {/* Ask Anything Chat Input Field */}
            <Input
              variant="borderless"
              placeholder={
                isListening
                  ? isLiveListening
                    ? 'Listening. Your words appear here as you speak.'
                    : `Recording ${formatClock(elapsedSeconds)} — speak freely, then click Stop`
                  : transcribing
                  ? 'Transcribing your recording…'
                  : isMobile
                  ? `Ask about ${activeDivisionMeta.name}...`
                  : `Ask anything about ${activeDivisionMeta.name} (items, rejection, downtime, machines, operators)...`
              }
              ref={chatInputRef}
              value={inputText}
              dir="auto"
              readOnly={isLiveListening}
              onChange={(e) => setInputText(e.target.value)}
              onPressEnter={(e) => {
                if (!e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              style={{
                flex: isMobile ? '1 1 100%' : '1 1 0',
                minWidth: isMobile ? 0 : 200,
                order: 4,
                fontSize: 13.5,
                color: token.colorText,
              }}
              disabled={loading}
            />

            {/* Sticky Settings Gear Icon (Packs PCS/Gross/Unit toggles, Section pills, & Clear Chat inside the bottom dock) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0, order: 5, marginInlineStart: 'auto' }}>
            <Popover
              content={renderSettingsPopoverContent()}
              trigger="click"
              placement="topRight"
              arrow={false}
              overlayStyle={{ paddingBottom: 8 }}
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
            >
              <Tooltip title="Settings: Unit Toggles (PCS / Gross = 144 PCS), Sections & Clear Chat">
                <Button
                  type="text"
                  shape="circle"
                  icon={
                    <SettingOutlined
                      style={{
                        color: settingsOpen
                          ? token.colorPrimary
                          : uomOverride === 'Gross'
                          ? token.colorSuccess
                          : token.colorTextSecondary,
                        fontSize: 16,
                      }}
                    />
                  }
                  style={{
                    background: settingsOpen
                      ? token.colorPrimaryBg
                      : uomOverride === 'Gross'
                      ? token.colorSuccessBg
                      : token.colorBorderSecondary,
                    width: 36,
                    height: 36,
                    flexShrink: 0,
                    transition: 'all 0.2s ease',
                  }}
                />
              </Tooltip>
            </Popover>

            {/* Voice input: spoken language (EN / Urdu) + microphone */}
            {canAiVoice && (
              <>
                <div
                  className="ai-voice-lang"
                  role="group"
                  aria-label="Voice language"
                  style={{
                    '--ai-lang-track': token.colorFillAlter,
                    '--ai-lang-border': token.colorBorder,
                    '--ai-lang-surface': token.colorBgContainer,
                    '--ai-lang-text': token.colorText,
                    '--ai-lang-active': token.colorPrimary,
                    '--ai-lang-active-text': token.colorTextLightSolid,
                    '--ai-lang-shadow': token.boxShadowSecondary,
                    '--ai-lang-hover': token.colorPrimaryBg,
                    '--ai-lang-hover-border': token.colorPrimaryHover,
                    '--ai-lang-hover-text': token.colorPrimaryText,
                  } as React.CSSProperties}
                >
                  {([['en-US', 'EN', 'Speak in English'], ['ur-PK', 'اردو', 'Speak in Urdu']] as const).map(
                    ([code, label, hint]) => (
                      <button
                        key={code}
                        type="button"
                        lang={code}
                        title={hint}
                        aria-label={hint}
                        aria-pressed={voiceLang === code}
                        disabled={loading || isListening || transcribing}
                        onClick={() => chooseVoiceLang(code)}
                      >
                        {label}
                      </button>
                    ),
                  )}
                </div>

                <Tooltip title={isListening ? `Stop listening (${formatClock(elapsedSeconds)})` : 'Speak your question'}>
                  <Button
                    type="text"
                    shape="circle"
                    aria-label={isListening ? 'Stop listening' : 'Speak your question'}
                    icon={
                      isListening ? (
                        <AudioMutedOutlined style={{ color: token.colorTextLightSolid, fontSize: 16 }} />
                      ) : (
                        <AudioOutlined style={{ color: token.colorPrimaryText, fontSize: 16 }} />
                      )
                    }
                    onClick={handleMicToggle}
                    loading={transcribing}
                    disabled={loading || transcribing}
                    style={{
                      background: isListening ? token.colorError : token.colorBorderSecondary,
                      width: 36,
                      height: 36,
                      flexShrink: 0,
                      transition: 'all 0.2s ease',
                      cursor: 'pointer',
                    }}
                  />
                </Tooltip>
              </>
            )}

            {/* Send Button — Click to submit typed question OR run report for selected Division/Dept/Date */}
            <Tooltip title="Send query or run report for selected filters">
              <Button
                type="primary"
                shape="circle"
                icon={<SendOutlined />}
                onClick={() => handleSend()}
                loading={loading}
                disabled={loading}
                style={{
                  background: token.colorPrimary,
                  borderColor: token.colorPrimary,
                  width: 36,
                  height: 36,
                  flexShrink: 0,
                  transition: 'all 0.2s ease',
                }}
              />
            </Tooltip>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 4,
              marginTop: 5,
              padding: '0 8px',
              fontSize: 11,
              color: token.colorTextSecondary,
            }}
          >
            <div>
              <span>Active Scope: <strong>{activeDivisionMeta.name}</strong> • Department: <strong>{selectedDepartment === 'ALL' ? 'All Departments' : selectedDepartment}</strong> • Unit: <strong>{activeDivisionMeta.uom}</strong>{!isMobile && (activeLlmLabel ? ` • ${activeLlmLabel}` : ' • Supabase PostgreSQL Live')}</span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <Tooltip title="Helpful">
                <Button type="text" size="small" icon={<LikeOutlined />} style={{ color: token.colorTextSecondary, fontSize: 12 }} />
              </Tooltip>
              <Tooltip title="Not helpful">
                <Button type="text" size="small" icon={<DislikeOutlined />} style={{ color: token.colorTextSecondary, fontSize: 12 }} />
              </Tooltip>
            </div>
          </div>
        </div>
      </div>
    </div>

    {/* Executive WhatsApp Report Preview & Share Modal */}
    <Modal
      open={Boolean(whatsappModalMsg)}
      onCancel={() => setWhatsappModalMsg(null)}
      width={680}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <WhatsAppOutlined style={{ color: token.colorSuccess, fontSize: 18 }} />
          <span>WhatsApp Report Preview &amp; Share</span>
        </div>
      }
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            {(canAiExport || canAiPrint) && (
              <Button
                icon={<FilePdfOutlined />}
                onClick={() => whatsappModalMsg && handleExportPdf(whatsappModalMsg)}
              >
                Download PDF
              </Button>
            )}
            {canAiExport && (
              <Button
                icon={<FileExcelOutlined />}
                onClick={() => whatsappModalMsg && handleExportExcel(whatsappModalMsg)}
              >
                Download Excel
              </Button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              icon={<CopyOutlined />}
              onClick={() => {
                navigator.clipboard.writeText(whatsappDraftText);
                message.success('WhatsApp report copied to clipboard');
              }}
            >
              Copy for WhatsApp
            </Button>
            <Button
              type="primary"
              icon={<WhatsAppOutlined />}
              style={{ background: token.colorSuccess, borderColor: token.colorSuccess, fontWeight: 700 }}
              onClick={() => shareAiReportOnWhatsApp(whatsappDraftText)}
            >
              Open WhatsApp &amp; Send
            </Button>
          </div>
        </div>
      }
    >
      <div style={{ marginBottom: 8, fontSize: 12.5, color: token.colorTextSecondary }}>
        This report is formatted for WhatsApp and has been automatically copied to your clipboard. You can edit the text below if needed, or click <strong>Open WhatsApp &amp; Send</strong> to share directly:
      </div>
      <Input.TextArea
        value={whatsappDraftText}
        onChange={(e) => setWhatsappDraftText(e.target.value)}
        autoSize={{ minRows: 14, maxRows: 22 }}
        style={{
          fontFamily: 'monospace',
          fontSize: 12.5,
          lineHeight: 1.55,
          borderRadius: 8,
        }}
      />
    </Modal>
  </div>
</div>
  );
};

export default AiAssistantPage;
