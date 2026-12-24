import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, AutoComplete, ConfigProvider, DatePicker, Input, Modal, theme } from 'antd';
import {
  ArrowLeftOutlined, ArrowRightOutlined, CheckOutlined, ClockCircleOutlined, DeleteOutlined, InboxOutlined, LoadingOutlined, PlusOutlined, ReloadOutlined,
  SaveOutlined, ScissorOutlined, StopOutlined, ThunderboltOutlined, UnorderedListOutlined, UserOutlined, WarningOutlined,
} from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import apiService from '../../services/api';
import { triggerTabRefresh } from '../../services/tabSessionCache';
import PageHeader from '../../components/shared/PageHeader';
import { isSpokeScope } from '../../components/dashboard/productionUnits';
import { stageRank } from '../../components/maintenanceChecklist/departments';
import { nameCode, useSheetDivisions } from '../../components/sales/SheetGuide';
import usePermission from '../../hooks/usePermission';
import { useUserStore } from '../../store/userStore';
import { formatApiError } from '../../utils/apiError';
import { formatNumber } from '../../utils/numberFormat';
import { DowntimeReasonSelect } from './entries/DowntimeReasonSelect';
import { reasonFields } from './entries/downtimeReasons';
import { entrySheetTheme } from './entries/entrySheet';
import { useLookups, type ShiftLk } from './entries/lookups';
import { operatorCount, type ShiftCrew } from './entries/overtimeHours';
import { expectsProcessScrap } from './entries/ScrapEntryWarnings';
import { StockBadge } from '../store/components/StoreEntrySheet';
import {
  MAX_ITEMS, REASON_BELOW_PCT, achievement, byUnit, defaultOvertime, downtimeLimit, inUnit, inputChoices, inputText, isLongShift, isSpiral, isTouched,
  itemChoices, kgPerMetre, machineBlock, minutesText, newRow, outputQuantity, ownDowntime, pickMaterial, pickSource, pickedInputs, proratedTarget,
  rejectedQuantity, sheetIssues, shiftMinutes, stockState, unitTotals, weighAgain, withPvcRejection,
  type Catalog, type DowntimeLine, type Hours, type ItemMaterials, type MachineRow, type Materials, type OutputLine, type Rows,
  type SheetContext, type SheetMachine,
} from './fastSheet/fastSheet.util';
import { CutQuantityStep, CutSetupStep, CutSummaryStep, CutsPosted } from './fastSheet/CuttingSteps';
import { cutsText, isCutToLength } from './fastSheet/cuttingSheet.util';
import { fastSheetVars } from './fastSheet/fastSheetTheme';
import { DowntimePopover, RejectionPopover } from './fastSheet/MachinePopovers';
import { PackQuantityStep, PackSetupStep, PackSummaryStep, PacksPosted } from './fastSheet/PackingSteps';
import { findStores, isSpokePacking, packingShifts, packsText } from './fastSheet/packingSheet.util';
import {
  AmountInput, ChoiceSelect, FieldLabel, FxButton, ItemSelect, Pills, QuantityInput, UnitToggle, amountText, fillOf, moveInColumn, type Fill,
} from './fastSheet/SheetControls';
import { crewOf, crewSum, fetchCrew, saveCrew } from './fastSheet/shiftCrew.util';
import { CrewSelect, CrewTotal } from './fastSheet/ShiftCrewFields';
import { cutDrafts, machineDrafts, packDrafts, type DraftRun } from './fastSheet/shiftSummary.util';
import { useCuttingSheet } from './fastSheet/useCuttingSheet';
import { PACKING_SCREEN, fetchNewestBatches, fetchPackingData, usePackingSheet } from './fastSheet/usePackingSheet';
import { WhatsAppSummaryButton } from './fastSheet/WhatsAppSummary';
import { CUTTING_URL, fetchCuttingFormData } from './cutting/cutData';
import './fastSheet/fastSheet.css';

const API = '/production/batch-entries';
const STEPS = ['Shift', 'Machines', 'Output', 'Summary'];
const CUTTING_STEPS = ['Shift', 'Coil & Cut-Length Setup', 'Cut Quantities & Scrap', 'Summary & Post'];
const PACKING_STEPS = ['Shift', 'Item & Packing Style', 'Cartons & Weight', 'Summary & Post'];
/** Items the server reads the materials of in one request. */
const MATERIALS_PER_REQUEST = 50;
const LOAD_SHEDDING = 'Power Outage / Load Shedding';

const tidy = (name: string) => name.replace(/\s+/g, ' ').trim();
const todayInPakistan = () => dayjs(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }));

interface Header {
  divisionId?: string;
  departmentId?: string;
  shiftId?: string;
  date: Dayjs;
  /** Per person. Undefined until edited: the crew on record or the shift then decides. */
  overtimeHours?: number;
  /** Everyone present. Undefined until edited: the crew on record then counts. */
  crewIds?: string[];
  /** Undefined until edited: the signed-in user is the supervisor by default. */
  supervisor?: string;
  common: DowntimeLine;
}

interface PostedEntry { id: string; entryNumber: string | null; machineId: string; machineNo: string }

const Field: React.FC<{
  label: string; badge?: string; span?: 'half' | 'full' | 'stack'; fill?: Fill; note?: string; children: React.ReactNode;
}> = ({ label, badge, span, fill, note, children }) => (
  <div className="fx-field" data-span={span} data-fill={fill}>
    <FieldLabel badge={badge}>{label}</FieldLabel>
    {children}
    {note && <p className="fx-note">{note}</p>}
  </div>
);

/** "8:30 AM - 8:30 PM", from the shift's own start and end. */
const shiftTimes = ({ startTime, endTime }: ShiftLk) => (startTime && endTime
  ? [startTime, endTime].map((time) => dayjs(`2000-01-01T${time}`).format('h:mm A')).join(' - ') : undefined);

const timeInPakistan = () => new Date().toLocaleTimeString('en-US', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit' });

/** Running clock in PKT. The server stamps every entry with the time it is saved, so there is nothing to type. */
const EntryTime: React.FC = () => {
  const [time, setTime] = useState(timeInPakistan);
  useEffect(() => {
    const timer = window.setInterval(() => setTime(timeInPakistan()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  return <div className="fx-readout"><ClockCircleOutlined aria-hidden="true" /><strong>{time}</strong><span>PKT</span></div>;
};

/**
 * Production Entry 2028 (Crystal Fast Sheet): one department's shift on one
 * sheet, saved in one go. It runs beside Daily Production Entry; the server
 * posts every machine through the same code as a single entry.
 */
const FastBatchProductionEntry: React.FC = () => {
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const [modal, modalHolder] = Modal.useModal();
  const { can } = usePermission();
  const lookups = useLookups();
  const { loadEmployeesForDepartment } = lookups;
  const user = useUserStore((s) => s.user);
  const userName = user
    ? user.displayName || `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.username || user.email || ''
    : '';

  const [step, setStep] = useState(0);
  const [header, setHeader] = useState<Header>(() => ({ date: todayInPakistan(), common: { minutes: null } }));
  /**
   * Shifts of one department. `rows` is null when they could not be loaded. `borrowed`: Machine Targets has none for it,
   * so they are its division's. `usual`: the shift of the newest packing batches.
   */
  const [shifts, setShifts] = useState<{ departmentId: string; rows: ShiftLk[] | null; borrowed?: boolean; usual?: ShiftLk } | null>(null);
  const [shiftsAsked, setShiftsAsked] = useState(0);
  /** The crew saved for one shift: null when there is none, undefined when it could not be read. */
  const [record, setRecord] = useState<{ slot: string; crew?: ShiftCrew | null } | null>(null);
  const [context, setContext] = useState<SheetContext | null>(null);
  const [rows, setRows] = useState<Rows>({});
  const [materials, setMaterials] = useState<Materials>({});
  const [catalog, setCatalog] = useState<Catalog>({});
  const [attempted, setAttempted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState<PostedEntry[] | null>(null);
  /** Answers to requests of an earlier sheet are dropped. */
  const sheetRef = useRef(0);
  /** What the loaded sheet was opened with, to return to it. */
  const openedRef = useRef<Pick<Header, 'divisionId' | 'departmentId' | 'shiftId' | 'date' | 'overtimeHours' | 'crewIds'> | null>(null);
  /** The date and shift the cuts and the packing batches on the sheet were opened for. */
  const runRef = useRef<{ cutting?: string; packing?: string }>({});
  const savingRef = useRef(false);
  const topRef = useRef<HTMLDivElement>(null);

  /** Only while this workspace tab is the visible one: all tabs share the page scroll. */
  const toTop = useCallback(() => { if (topRef.current?.offsetParent) window.scrollTo({ top: 0 }); }, []);
  const patchHeader = (patch: Partial<Header>) => {
    setError(null);
    const otherShift = 'departmentId' in patch || 'shiftId' in patch || 'date' in patch;
    // A crew belongs to one shift: another one starts with its own.
    setHeader((h) => ({ ...h, ...(otherShift && { crewIds: undefined }), ...patch }));
    if (loading && otherShift) {
      // The machines on the way belong to the old selection: drop them.
      sheetRef.current += 1;
      setMaterials({});
      setLoading(false);
    }
  };
  const patchRow = useCallback((id: string, patch: Partial<MachineRow>) => {
    setRows((all) => ({ ...all, [id]: weighAgain({ ...all[id], ...patch }, context?.items ?? []) }));
  }, [context]);

  // ─── Step 1: what can be picked ────────────────────────────────────────────

  const divisions = useSheetDivisions(lookups.divisions);
  /** Departments without machines on the sheet: Control Cable cuts coils to length, Spoke packs cartons. */
  const lineKind = useCallback((d: { name: string; divisionId: string | null }) => {
    const spoke = isSpokeScope(d.divisionId ?? undefined, lookups.divisions.find((x) => x.id === d.divisionId)?.divisionCode);
    return !spoke && isCutToLength(d.name) ? 'cutting' : spoke && isSpokePacking(d.name) ? 'packing' : null;
  }, [lookups.divisions]);
  const departments = useMemo(() => {
    const withMachines = new Set(lookups.machines.map((m) => m.departmentId));
    return lookups.departments
      .filter((d) => withMachines.has(d.id) || lineKind(d))
      .sort((a, b) => stageRank(a.name) - stageRank(b.name) || a.name.localeCompare(b.name));
  }, [lookups.departments, lookups.machines, lineKind]);
  const divisionOptions = useMemo(() => {
    const names = divisions.options.map((o) => ({ value: o.value, label: o.label.split(' · [')[0] }));
    const producing = names.filter((o) => departments.some((d) => d.divisionId === o.value));
    return producing.length ? producing : names;
  }, [divisions.options, departments]);
  const divisionId = header.divisionId
    ?? divisions.only
    ?? divisionOptions.find((o) => isSpokeScope(o.value, lookups.divisions.find((d) => d.id === o.value)?.divisionCode))?.value
    ?? divisionOptions[0]?.value;
  const department = departments.find((d) => d.id === header.departmentId && d.divisionId === divisionId);
  const departmentOptions = departments.filter((d) => d.divisionId === divisionId).map((d) => ({ value: d.id, label: tidy(d.name) }));
  /** Steps 2 to 4 hold cuts or packing batches instead of machines. */
  const kind = department ? lineKind(department) : null;
  const isCutting = kind === 'cutting';
  const isPacking = kind === 'packing';
  // The department decides the shifts: none are offered before it is picked.
  const departmentShifts = department && shifts?.departmentId === department.id ? shifts : null;
  const shiftRows = departmentShifts?.rows ?? [];
  const shift = shiftRows.find((s) => s.id === header.shiftId);
  const supervisor = header.supervisor ?? userName;

  const departmentId = department?.id;
  useEffect(() => { if (departmentId) void loadEmployeesForDepartment(departmentId); }, [departmentId, loadEmployeesForDepartment]);
  useEffect(() => {
    if (!departmentId) return undefined;
    let current = true;
    const load = (scope?: { departmentId: string } | { divisionId: string }) =>
      apiService.get<{ data?: ShiftLk[] }>('/production/shifts', scope, { silent: true }).then((res) => res.data ?? []);
    if (isPacking) {
      Promise.all([load({ departmentId }), load(), fetchNewestBatches().catch(() => null)])
        .then(([own, all, batches]) => { if (current) setShifts({ departmentId, ...packingShifts(own, all, batches, departmentId) }); })
        .catch(() => { if (current) setShifts({ departmentId, rows: null }); });
      return () => { current = false; };
    }
    // For a department without Machine Targets the API answers with every shift of the company.
    // Only then are there more than its whole division runs, and the division's are the closest match.
    Promise.all([load({ departmentId }), divisionId ? load({ divisionId }).catch(() => null) : null])
      .then(([own, division]) => {
        if (!current) return;
        const borrowed = Boolean(division?.length && own.length > division.length);
        setShifts({ departmentId, rows: borrowed ? division : own, borrowed });
      })
      .catch(() => { if (current) setShifts({ departmentId, rows: null }); });
    return () => { current = false; };
  }, [departmentId, divisionId, isPacking, shiftsAsked]);

  const pickShift = (id: string) => patchHeader({ shiftId: id, overtimeHours: undefined });

  const plannedHours = Number(shift?.plannedHours) || 0;
  /** A 12-hour shift holds overtime. Only packing also records it without: its shift name says nothing about the overtime worked. */
  const leastOvertime = isLongShift(plannedHours) && !isPacking ? 1 : 0;

  const shiftId = shift?.id;
  const entryDate = header.date.format('YYYY-MM-DD');
  const slot = `${departmentId}|${shiftId}|${entryDate}`;
  useEffect(() => {
    if (!departmentId || !shiftId) return undefined;
    let current = true;
    const found = (crew?: ShiftCrew | null) => { if (current) setRecord({ slot: `${departmentId}|${shiftId}|${entryDate}`, crew }); };
    fetchCrew({ departmentId, shiftId, entryDate }).then(found, () => found());
    return () => { current = false; };
  }, [departmentId, shiftId, entryDate]);
  const onRecord = record?.slot === slot ? record : null;
  const savedCrew = onRecord?.crew?.operators;
  const crewIds = header.crewIds ?? savedCrew?.map((m) => m.id) ?? [];
  const overtimeHours = Math.max(leastOvertime, header.overtimeHours ?? onRecord?.crew?.overtimeHours ?? (isPacking ? 0 : defaultOvertime(plannedHours)));
  /** Sent only when it differs from the crew on record: someone else may have corrected that one in the meantime. */
  const crewEdited = crewIds.length !== (savedCrew?.length ?? 0) || crewIds.some((id) => !savedCrew?.some((m) => m.id === id))
    || (crewIds.length > 0 && overtimeHours !== onRecord?.crew?.overtimeHours);
  const crewToSave = crewEdited ? crewIds : undefined;
  const commonMinutes = header.common.minutes ?? 0;
  const hours: Hours = useMemo(() => ({
    shift: shiftMinutes(plannedHours, overtimeHours), limit: downtimeLimit(plannedHours, overtimeHours), common: commonMinutes,
  }), [plannedHours, overtimeHours, commonMinutes]);

  const cutting = useCuttingSheet(hours, overtimeHours);
  const packing = usePackingSheet();
  const lines = isCutting ? cutting : isPacking ? packing : null;
  const linesText = isCutting ? cutsText : packsText;
  const finished = Boolean(posted) || Boolean(lines?.done);

  const headerIssue = !department ? 'Select the department.'
    : !departmentShifts ? 'The shifts of this department are still loading.'
      : !shift ? (departmentShifts.rows ? 'Select the shift.' : 'The shifts could not be loaded. Press Retry.')
        : commonMinutes > 0 && !header.common.reason ? 'Select the reason for the common downtime.'
          : commonMinutes >= hours.limit ? 'Common downtime must be shorter than the shift.'
            : !supervisor.trim() ? 'Enter the supervisor.'
              : null;

  // ─── Machines and live stock ───────────────────────────────────────────────

  const loadContext = async (keepRows: boolean) => {
    if (!department || !shift) return;
    const sheet = ++sheetRef.current;
    setLoading(true);
    setError(null);
    try {
      const { data } = await apiService.get<{ data: SheetContext }>(`${API}/context`, {
        departmentId: department.id, shiftId: shift.id, entryDate: header.date.format('YYYY-MM-DD'),
      });
      if (sheet !== sheetRef.current) return;
      setRows((previous) => Object.fromEntries(data.machines.map((m) => [
        m.id, keepRows && previous[m.id] && !m.entries.length ? weighAgain(previous[m.id], data.items) : newRow(m, data.items),
      ])));
      setMaterials({});
      openedRef.current = { divisionId: data.department.divisionId, departmentId: department.id, shiftId: shift.id, date: header.date, overtimeHours: header.overtimeHours, crewIds: header.crewIds };
      setContext(data);
      setAttempted(false);
      setStep(1);
    } catch (err) {
      if (sheet !== sheetRef.current) return;
      setError(formatApiError(err, 'The machines could not be loaded. Try again.'));
      // Stock answers still on the way belong to the sheet before this attempt: ask again.
      setMaterials({});
      toTop();
    } finally {
      if (sheet === sheetRef.current) setLoading(false);
    }
  };

  /** What cuts or packing batches are made from: items, stores and live stock. */
  const loadLines = async () => {
    if (!divisionId || !kind) return;
    const sheet = ++sheetRef.current;
    setLoading(true);
    setError(null);
    try {
      // Posted lines stay on the sheet for as long as it is for the same shift: they already used some of its hours.
      const run = `${header.date.format('YYYY-MM-DD')}|${shift?.id}`;
      const same = run === runRef.current[kind];
      if (kind === 'cutting') {
        const data = await fetchCuttingFormData();
        if (sheet !== sheetRef.current) return;
        cutting.open(data, same);
      } else {
        const stores = findStores(lookups.warehouses, divisionId);
        if (typeof stores === 'string') { setError(stores); toTop(); return; }
        const data = await fetchPackingData(divisionId, stores, lookups.uoms);
        if (sheet !== sheetRef.current) return;
        packing.open(data, same);
      }
      runRef.current[kind] = run;
      setAttempted(false);
      setStep(1);
    } catch (err) {
      if (sheet !== sheetRef.current) return;
      setError(formatApiError(err, `The ${isCutting ? 'coils' : 'finished goods'} could not be loaded. Try again.`));
      toTop();
    } finally {
      if (sheet === sheetRef.current) setLoading(false);
    }
  };

  const machines = useMemo(() => context?.machines ?? [], [context]);
  const items = useMemo(() => context?.items ?? [], [context]);
  const active = useMemo(() => machines.filter((m) => !m.entries.length && rows[m.id]?.active), [machines, rows]);
  const contextDepartmentId = context?.department.id;

  const loadMaterials = useCallback(async (itemIds: string[]) => {
    if (!contextDepartmentId || !itemIds.length) return;
    const sheet = sheetRef.current;
    const mark = (state: 'loading' | 'failed') => setMaterials((all) => ({ ...all, ...Object.fromEntries(itemIds.map((id) => [id, state])) }));
    mark('loading');
    try {
      const { data } = await apiService.get<{ data: ItemMaterials[] }>(
        `${API}/materials`, { departmentId: contextDepartmentId, itemIds: itemIds.join(',') }, { silent: true },
      );
      if (sheet === sheetRef.current) {
        const found = itemIds.map((id) => [id, data.find((m) => m.itemId === id) ?? 'failed'] as const);
        setMaterials((all) => ({ ...all, ...Object.fromEntries(found) }));
        setCatalog((all) => ({ ...all, ...Object.fromEntries(data.map((m) => [m.itemId, m])) }));
      }
    } catch {
      if (sheet === sheetRef.current) mark('failed');
    }
  }, [contextDepartmentId]);

  // Stock is asked for once per item, when a machine that will be entered needs it.
  useEffect(() => {
    const needed = new Set(active.flatMap((m) => rows[m.id].lines.map((l) => l.itemId)).filter((id): id is string => Boolean(id)));
    void loadMaterials([...needed].filter((id) => !materials[id]));
  }, [active, rows, materials, loadMaterials]);

  /** The pickers offer every material of the department. Those are read when a picker is first opened. */
  const loadChoices = () => {
    const missing = items.map((i) => i.id).filter((id) => !materials[id] || materials[id] === 'failed');
    for (let i = 0; i < missing.length; i += MATERIALS_PER_REQUEST) void loadMaterials(missing.slice(i, i + MATERIALS_PER_REQUEST));
  };
  // Only offered in full: which item a material leads to depends on all of them.
  const choicesReady = items.every((i) => catalog[i.id]);
  const noChoices = items.some((i) => materials[i.id] === 'loading') ? 'Loading materials…'
    : choicesReady ? 'No input material is mapped to these items.' : 'Materials could not be loaded. Close the list and open it again.';

  const failedItems = Object.keys(materials).filter((id) => materials[id] === 'failed');
  const blocks = useMemo(() => Object.fromEntries(
    active.map((m) => [m.id, machineBlock(m, rows[m.id], items, materials)] as const).filter(([, reason]) => reason),
  ) as Record<string, string>, [active, rows, items, materials]);
  const checkingStock = active.some((m) => rows[m.id].lines[0].itemId && stockState(rows[m.id].lines[0].itemId, materials) === 'loading');
  const blockedIds = checkingStock ? [] : Object.keys(blocks);

  // ─── Output ────────────────────────────────────────────────────────────────

  const issues = useMemo(() => sheetIssues(active, rows, items, materials, hours), [active, rows, items, materials, hours]);
  const ready = active.filter((m) => !issues[m.id]).length;
  const totals = useMemo(() => unitTotals(active, rows, items, hours), [active, rows, items, hours]);
  const downtimeTotal = active.reduce((sum, m) => sum + ownDowntime(rows[m.id]) + hours.common, 0);
  const processScrap = expectsProcessScrap(context?.department.name);
  const pvc = isSpiral(context?.department.name);
  const operators = useMemo(() => {
    const names = [
      ...machines.map((m) => m.lastOperator?.trim() ?? ''),
      ...lookups.employeesForDepartment(contextDepartmentId).map((e) => lookups.employeeFullName(e)),
    ];
    return [...new Set(names.filter((n) => n.length > 2))].map((value) => ({ value }));
  }, [machines, lookups, contextDepartmentId]);

  const setLine = (id: string, index: number, patch: Partial<OutputLine>) => patchRow(id, {
    // The item decides the material and its store.
    ...(index === 0 && patch.itemId && { source: undefined, material: undefined }),
    lines: rows[id].lines.map((l, i) => (i === index ? { ...l, ...patch } : l)),
  });

  /** After another material or source was picked: the stock on the card is read again at once. */
  const applyPick = (id: string, patch: Partial<MachineRow>) => {
    if (!patch.lines) return;
    patchRow(id, patch);
    if (patch.lines[0].itemId) void loadMaterials([patch.lines[0].itemId]);
  };

  // ─── Moving between steps ──────────────────────────────────────────────────

  const linesOpen = lines?.openViews.length ?? 0;
  const linesBlocked = Object.keys(lines?.blocks ?? {}).length;
  /** Step 2 of cuts and packing batches is not finished. */
  const linesUnready = linesBlocked > 0 || (isCutting && !cutting.store);

  useEffect(toTop, [step, finished, toTop]);

  const goNext = async () => {
    if (step === 0) {
      setAttempted(true);
      if (headerIssue) return;
      if (lines) { await loadLines(); return; }
      const same = context && context.department.id === department?.id && context.shift.id === shift?.id
        && context.entryDate === header.date.format('YYYY-MM-DD');
      if (!same && Object.values(rows).some(isTouched)) {
        const confirmed = await modal.confirm({
          title: 'Start a new sheet?',
          content: 'The department, date or shift changed. The quantities already typed will be cleared.',
          okText: 'Start new sheet', cancelText: 'Keep the old sheet',
        });
        if (!confirmed) {
          if (openedRef.current) patchHeader(openedRef.current);
          setAttempted(false);
          return;
        }
      }
      await loadContext(Boolean(same));
      return;
    }
    setAttempted(true);
    if (lines) {
      if (step === 1 ? linesUnready : lines.ready < lines.openViews.length) {
        const open = isCutting ? cutting.openViews.find((v) => cutting.issues[v.cut.key])?.cut : packing.openViews.find((v) => packing.issues[v.pack.key])?.pack;
        if (open) document.getElementById(`fx-${isCutting ? 'cut' : 'pack'}-${open.key}`)?.scrollIntoView({ block: 'center' });
        return;
      }
      setAttempted(false);
      setStep(step + 1);
      return;
    }
    if (step === 1) {
      if (!active.length || Object.keys(blocks).length) return;
      setAttempted(false);
      setStep(2);
      return;
    }
    const firstOpen = active.find((m) => issues[m.id]);
    if (!active.length) { setStep(1); return; }
    if (firstOpen) {
      document.getElementById(`fx-row-${firstOpen.id}`)?.scrollIntoView({ block: 'center' });
      return;
    }
    setStep(3);
  };

  const save = async () => {
    if (!context || savingRef.current) return;
    if (!active.length || Object.keys(issues).length) { setAttempted(true); setStep(2); return; }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    const reasons = lookups.downtimeReasons;
    try {
      const { data } = await apiService.post<{ data: PostedEntry[] }>(API, {
        departmentId: context.department.id,
        shiftId: context.shift.id,
        entryDate: context.entryDate,
        overtimeHours,
        crewOperatorIds: crewToSave,
        supervisorName: supervisor.trim() || null,
        commonDowntime: commonMinutes > 0 ? { ...reasonFields(header.common.reason!, reasons), minutes: commonMinutes } : undefined,
        machines: active.map((m) => {
          const row = rows[m.id];
          return {
            machineId: m.id,
            operatorName: row.operator.trim(),
            items: row.lines.map((l) => ({ itemId: l.itemId, actualQuantity: l.quantity ?? 0 })),
            rejections: row.rejections.map((r) => ({ category: r.category.trim(), quantity: r.quantity })),
            processScrapKg: row.processScrapKg ?? undefined,
            downtimes: row.downtimes.map((d) => ({ ...reasonFields(d.reason!, reasons), minutes: d.minutes })),
            remarks: withPvcRejection(row.remarks, row.pvcRejectionKg) || undefined,
          };
        }),
      });
      setPosted(data);
      // An open Daily Production Entry tab shows the new entries at once.
      triggerTabRefresh('/production/entries');
      setContext(null);
      setRows({});
    } catch (err) {
      // No answer, or a gateway that gave up waiting: the server may still finish the save.
      const answer = (err as { response?: { status?: number } })?.response?.status;
      setError(answer && answer < 502
        ? formatApiError(err, 'The machines could not be saved. Nothing was posted.')
        : 'The server did not answer in time, so the machines may already be posted. '
          + 'Wait a minute, then go back to Shift and press Next: machines that were saved will show as entered.');
      toTop();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const postCuts = (shiftId: string) => {
    // The cutting endpoint has no fields of its own for these two, so its remarks carry them.
    const remarks = [
      `Supervisor: ${supervisor.trim()}`,
      commonMinutes > 0 && `Common downtime: ${commonMinutes} min (${header.common.reason})`,
    ].filter(Boolean).join(' | ').slice(0, 500);
    return cutting.post({ entryDate: header.date.format('YYYY-MM-DD'), shiftId, remarks });
  };

  const postPacks = async (shiftId: string) => {
    const division = lookups.divisions.find((d) => d.id === divisionId);
    const uomId = lookups.uoms.find((u) => u.code.toUpperCase() === 'PCS')?.id;
    if (!department || !division || !department.sectionId || !uomId) {
      return 'The section of Spoke Packing or the unit PCS is not set up. Check Departments and Units of Measure. Nothing was posted.';
    }
    return packing.post({
      division, departmentId: department.id, sectionId: department.sectionId, uomId,
      entryDate: header.date.format('YYYY-MM-DD'), shiftId, hours, overtimeHours,
      operatorName: userName || supervisor.trim(), supervisorName: supervisor.trim(),
      downtime: commonMinutes > 0 ? reasonFields(header.common.reason!, lookups.downtimeReasons) : undefined,
    });
  };

  /** Cuts and packing batches have endpoints of their own, so the crew is saved before the first of them. */
  const postLines = async (run: string) => {
    if (crewToSave && departmentId) {
      try {
        const crew = await saveCrew({ departmentId, shiftId: run, entryDate }, crewToSave, overtimeHours);
        setRecord({ slot, crew });
      } catch (err) {
        return `${formatApiError(err, 'The shift crew could not be saved.')} Nothing was posted.`;
      }
    }
    return isCutting ? postCuts(run) : postPacks(run);
  };

  /** Cuts and packing batches are posted one by one, so a failure leaves the ones before it posted. The rest stay on the sheet. */
  const saveLines = async () => {
    if (!shift || !lines || savingRef.current) return;
    if (!lines.unclear && lines.ready < lines.openViews.length) { setAttempted(true); setStep(2); return; }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const problem = await (lines.unclear ? lines.check() : postLines(shift.id));
      if (problem) { setError(problem); toTop(); }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const startAnother = () => {
    setPosted(null);
    // Cuts and batches still being typed survive the posting of another department.
    if (cutting.done) cutting.reset();
    if (packing.done) packing.reset();
    setError(null);
    setAttempted(false);
    setMaterials({});
    setHeader((h) => ({ ...h, shiftId: undefined, overtimeHours: undefined, crewIds: undefined, common: { minutes: null } }));
    setStep(0);
  };

  // ─── Views ─────────────────────────────────────────────────────────────────

  const headerExtra = useMemo(() => (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: token.marginXS, ...fastSheetVars(token) }}>
      {isCutting && (
        <FxButton size="small" tone="slate" icon={<ScissorOutlined />} title="Change, delete or export posted cuts" onClick={() => navigate(CUTTING_URL)}>
          Cutting Register
        </FxButton>
      )}
      {isPacking && can('manufacturing.packing.view') && (
        <FxButton size="small" tone="slate" icon={<InboxOutlined />} title="Change posted batches, add nipples or record part rejection" onClick={() => navigate(PACKING_SCREEN)}>
          Daily Packing Entry
        </FxButton>
      )}
      <FxButton size="small" tone="slate" icon={<UnorderedListOutlined />} onClick={() => navigate('/production/entries')}>
        Daily Production Entry
      </FxButton>
    </span>
  ), [navigate, token, isCutting, isPacking, can]);

  const unitOf = (itemId?: string) => items.find((i) => i.id === itemId)?.uom ?? '';
  const perMetreOf = (itemId?: string) => {
    const item = items.find((i) => i.id === itemId);
    return kgPerMetre(item?.uom, item?.weightPerMeter);
  };

  const shiftNote = !department || !departmentShifts?.rows ? undefined
    : header.shiftId && !shift ? `${tidy(department.name)} does not run the shift you picked before. Select one of these.`
      : departmentShifts.usual ? `Recent packing batches are on ${tidy(departmentShifts.usual.name)}. Batches of one day and shift make one daily entry.`
        : departmentShifts.borrowed ? `Machine Targets has no shift for ${tidy(department.name)} yet, so these are the shifts of its division.`
        : undefined;

  const crewNote = !shift ? undefined
    : !onRecord ? 'Reading the crew on record…'
      : onRecord.crew === undefined && !header.crewIds ? 'The crew on record could not be read. Pick a crew only to replace it.'
        : !crewIds.length ? 'Optional. Without a crew, overtime counts the operators on the machines.'
          : savedCrew && !header.crewIds ? 'Saved with this shift before.' : undefined;

  const shiftStep = (
    <section className="fx-glass fx-panel fx-form" aria-label="Shift">
      <div className="fx-top">
        <Field label="Division" fill={fillOf(divisionId)}>
          <Pills label="Division" options={divisionOptions} value={divisionId} disabled={Boolean(divisions.only)}
            onChange={(id) => patchHeader({ divisionId: id, departmentId: undefined })} />
        </Field>
        <Field label="Department" fill={fillOf(department)}>
          {departmentOptions.length
            ? <Pills label="Department" options={departmentOptions} value={department?.id}
                onChange={(id) => patchHeader({ divisionId, departmentId: id })} />
            : <p className="fx-note">{lookups.machines.length ? 'This division has no department with active machines.' : 'Loading departments…'}</p>}
        </Field>
      </div>
      <Field label="Shift" span="full" fill={fillOf(shift)} note={shiftNote}>
        {!department ? <p className="fx-note">Select a department first to load its active shifts</p>
          : !departmentShifts ? <p className="fx-note"><LoadingOutlined /> Loading shifts…</p>
            : !departmentShifts.rows ? (
              <div className="fx-tools" role="alert">
                <span className="fx-bad">The shifts could not be loaded.</span>
                <FxButton size="small" tone="error" icon={<ReloadOutlined />} onClick={() => { setShifts(null); setShiftsAsked((n) => n + 1); }}>Retry</FxButton>
              </div>
            ) : shiftRows.length ? (
              <Pills label="Shift" options={shiftRows.map((s) => ({ value: s.id, label: tidy(s.name), title: shiftTimes(s) }))}
                value={shift?.id} onChange={pickShift} />
            ) : <p className="fx-note">No active shifts are set up.</p>}
      </Field>
      <hr className="fx-rule" />
      <Field label="Date" fill="filled">
        <DatePicker aria-label="Date" format="DD/MM/YYYY" allowClear={false} inputReadOnly value={header.date}
          disabledDate={(d) => d.isAfter(todayInPakistan(), 'day')} onChange={(date) => { if (date) patchHeader({ date }); }} />
      </Field>
      <Field label="Time" fill="filled" note="Saved with each entry.">
        <EntryTime />
      </Field>
      <Field label="Common downtime (mins)" span="stack" fill={commonMinutes > 0 ? 'filled' : undefined}
        note={isCutting ? 'Optional. Taken off the hours of every station.' : isPacking ? 'Optional. Recorded once for the whole packing shift.' : 'Optional. Added to every active machine.'}>
        <QuantityInput aria-label="Common downtime in minutes" placeholder="For example 30" precision={0} value={header.common.minutes}
          onChange={(minutes) => patchHeader({ common: { minutes, reason: header.common.reason ?? (minutes ? LOAD_SHEDDING : undefined) } })} />
      </Field>
      <Field label="Downtime reason" span="stack" fill={commonMinutes > 0 ? fillOf(header.common.reason) : undefined}>
        <DowntimeReasonSelect lookups={lookups.downtimeReasons} placeholder="Reason" value={header.common.reason}
          onChange={(reason) => patchHeader({ common: { ...header.common, reason } })} />
      </Field>
      <Field label="Supervisor" span="half" fill={fillOf(supervisor.trim())}>
        <Input aria-label="Supervisor" placeholder="Name of the shift supervisor" maxLength={255} value={supervisor}
          onChange={(e) => patchHeader({ supervisor: e.target.value })} />
      </Field>
      <Field label="Present shift crew (operators)" span="half" fill={crewIds.length ? 'filled' : undefined} note={crewNote}
        badge={crewIds.length ? operatorCount(crewIds.length) : undefined}>
        <CrewSelect lookups={lookups} departmentId={departmentId} saved={savedCrew} value={crewIds} disabled={!shift || !onRecord}
          onChange={(ids) => patchHeader({ crewIds: ids })} />
      </Field>
      <Field label="OT hours / person">
        <QuantityInput aria-label="Overtime hours per person" min={leastOvertime} max={12} precision={2} disabled={!shift}
          value={overtimeHours} onChange={(value) => patchHeader({ overtimeHours: value ?? undefined })} />
      </Field>
      <Field label={isPacking ? 'Packing can run' : lines ? 'Stations can run' : 'Machines can run'} note={shift && isLongShift(plannedHours) ? '8 duty hours plus overtime.' : undefined}>
        <div className="fx-readout"><strong>{shift ? minutesText(hours.shift) : 'Select the shift'}</strong></div>
      </Field>
      <Field label="Total manpower OT" span="half" note={crewIds.length ? 'The crew counts once, however many machines it runs.' : undefined}>
        <CrewTotal count={crewIds.length} hours={overtimeHours} />
      </Field>
    </section>
  );

  const machineCard = (machine: SheetMachine) => {
    const row = rows[machine.id];
    const line = row.lines[0];
    const found = line.itemId ? materials[line.itemId] : undefined;
    const target = proratedTarget(machine, row, hours);
    const block = blocks[machine.id];
    const stock = stockState(line.itemId, materials);
    const picked = pickedInputs(row, catalog);
    const choices = inputChoices(items, catalog, picked.source?.value);
    // Nothing is missing yet while the first answer is on its way.
    const inputFill = (choice: unknown) => (!choice && line.itemId && stock === 'loading' ? undefined : fillOf(choice));
    const state = machine.entries.length ? 'locked' : !row.active ? 'idle' : !block ? 'ready' : line.itemId && stock === 'loading' ? 'checking' : 'blocked';
    return (
      <article key={machine.id} className="fx-machine" data-state={state} aria-label={machine.machineCode}>
        <div className="fx-machine-head">
          <div>
            <div className="fx-code">{machine.machineCode}</div>
            {tidy(machine.name) !== machine.machineCode && <div className="fx-note">{tidy(machine.name)}</div>}
          </div>
          {machine.entries.length
            ? <span className="fx-badge" data-tone="success"><CheckOutlined /> Entered</span>
            : <Pills size="small" label={`${machine.machineCode} status`} value={row.active ? 'on' : 'off'}
                options={[{ value: 'on', label: 'Active' }, { value: 'off', label: 'Idle (OFF)' }]}
                onChange={(value) => patchRow(machine.id, { active: value === 'on' })} />}
        </div>
        {machine.underMaintenance && (
          <div><span className="fx-badge" data-tone="warning"><WarningOutlined /> Under maintenance</span></div>
        )}
        {machine.entries.length ? (
          <dl>
            {machine.entries.map((e) => (
              <React.Fragment key={e.id}>
                <dt>{e.entryNumber ?? 'Saved entry'}</dt>
                <dd>{formatNumber(e.actualQuantity)} {e.uom}</dd>
              </React.Fragment>
            ))}
          </dl>
        ) : (
          <>
            <div className="fx-pick" data-fill={row.active ? fillOf(line.itemId) : undefined}>
              <span className="fx-label">Item made</span>
              <ItemSelect label={`${machine.machineCode} item`} value={line.itemId} disabled={!row.active}
                items={itemChoices(row, items, catalog)}
                onChange={(itemId) => setLine(machine.id, 0, { itemId })} />
            </div>
            {row.active && (
              <>
                <div className="fx-pick" data-fill={inputFill(picked.material)}>
                  <span className="fx-label">Input material</span>
                  <ChoiceSelect label={`${machine.machineCode} input material`} placeholder="Select input material"
                    value={picked.material?.value} current={picked.material} options={choicesReady ? choices.materials : []}
                    empty={noChoices} onOpen={loadChoices}
                    onChange={(value) => applyPick(machine.id, pickMaterial(machine, row, items, catalog, value))} />
                </div>
                <div className="fx-pick" data-fill={inputFill(picked.source)}>
                  <span className="fx-label">Source store / department</span>
                  <ChoiceSelect label={`${machine.machineCode} source store`} placeholder="Select source store"
                    value={picked.source?.value} current={picked.source} options={choicesReady ? choices.sources : []}
                    empty={noChoices} onOpen={loadChoices}
                    onChange={(value) => applyPick(machine.id, pickSource(machine, row, items, catalog, value))} />
                </div>
                {state === 'blocked' && <p className="fx-note fx-bad" role="status">{block}</p>}
                <div className="fx-machine-foot">
                  <span className="fx-target">Target: <strong>{target ? `${formatNumber(target.quantity)} ${target.uom}` : 'Not set'}</strong></span>
                  {stock === 'loading' && line.itemId && <span className="fx-note"><LoadingOutlined /> Checking stock…</span>}
                  {found && typeof found !== 'string' && found.inputs.map((input) => (
                    <span className="fx-stock" key={`${input.itemId}-${input.store?.id}`}>
                      {found.inputs.length > 1 && <span className="fx-note">[{input.itemCode}]</span>}
                      {input.available > 0
                        ? <StockBadge quantity={input.available} unit={input.uom} />
                        : <span className="fx-badge" data-tone="error"><StopOutlined /> No Input Stock</span>}
                    </span>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </article>
    );
  };

  const machinesStep = (
    <section aria-label="Machines" style={{ display: 'grid', gap: token.margin }}>
      <div className="fx-bar">
        <p className="fx-note">Check the item and input material on each machine and turn off the ones that did not run. Another material or source also changes the item.</p>
        {failedItems.length > 0 && (
          <FxButton size="small" tone="error" icon={<ReloadOutlined />} onClick={() => void loadMaterials(failedItems)}>Retry stock check</FxButton>
        )}
        {blockedIds.length > 0 && (
          <FxButton size="small" tone="warning" icon={<StopOutlined />}
            onClick={() => setRows((all) => ({ ...all, ...Object.fromEntries(blockedIds.map((id) => [id, { ...all[id], active: false }])) }))}>
            Set {blockedIds.length} blocked to Idle
          </FxButton>
        )}
        <FxButton size="small" tone="slate" icon={<ReloadOutlined />} busy={loading} onClick={() => void loadContext(true)}>Refresh stock</FxButton>
      </div>
      {machines.length
        ? <div className="fx-fleet">{machines.map(machineCard)}</div>
        : <p className="fx-note">No active machines are registered in {context?.department.name}. Add them in Machine Management.</p>}
    </section>
  );

  const outputRow = (machine: SheetMachine) => {
    const row = rows[machine.id];
    const found = issues[machine.id];
    const unit = unitOf(row.lines[0].itemId);
    const mainPerMetre = perMetreOf(row.lines[0].itemId);
    const target = proratedTarget(machine, row, hours);
    const filled = row.lines.every((l) => l.quantity !== null);
    const reached = filled && target ? achievement(outputQuantity(row), target.quantity) : null;
    // Problems show once the row looks finished, or after Next was pressed.
    const showIssues = found && (attempted || (filled && Boolean(row.operator.trim())));
    return (
      <article key={machine.id} id={`fx-row-${machine.id}`} className="fx-row" aria-label={machine.machineCode}
        data-ready={!found || undefined} data-issues={showIssues || undefined}>
        <div className="fx-cell">
          <div>
            <div className="fx-code">{machine.machineCode}</div>
            <div className="fx-note">{target ? `Target ${formatNumber(target.quantity)} ${target.uom}` : 'No target'}</div>
          </div>
        </div>
        <div className="fx-cell" data-cell="items">
          <span className="fx-label">Item and output</span>
          {row.lines.map((line, i) => {
            const perMetre = perMetreOf(line.itemId);
            // A line whose item is still open follows the machine's main item.
            const byWeight = row.outputUnit === 'KG' && (line.itemId ? perMetre : mainPerMetre) > 0;
            const converted = amountText(line, byWeight, perMetre);
            return (
            // eslint-disable-next-line react/no-array-index-key
            <React.Fragment key={i}>
              <div className="fx-line">
                <div className="fx-item" data-fill={fillOf(line.itemId)}>
                  <ItemSelect label={`${machine.machineCode} item ${i + 1}`} value={line.itemId}
                    items={i === 0 ? itemChoices(row, items, catalog) : items.filter((item) => item.uom === unit)}
                    onChange={(itemId) => setLine(machine.id, i, { itemId })} />
                </div>
                <span className="fx-output" data-fill={fillOf(line.quantity !== null)}>
                  <AmountInput label={`${machine.machineCode} output ${i + 1}`} placeholder="Output" unit={unit} perMetre={perMetre} byWeight={byWeight}
                    value={line} onChange={(amount) => setLine(machine.id, i, amount)} onKeyDown={moveInColumn} />
                </span>
                <span className="fx-note">{byWeight ? 'KG' : unit}</span>
                {i === 0
                  ? row.lines.length < MAX_ITEMS && (
                      <button type="button" className="fx-icon-btn" title="Add another item" aria-label={`Add another item on ${machine.machineCode}`}
                        onClick={() => patchRow(machine.id, { lines: [...row.lines, { quantity: null }] })}>
                        <PlusOutlined />
                      </button>
                    )
                  : (
                    <button type="button" className="fx-icon-btn" title="Remove item" aria-label={`Remove item ${i + 1} on ${machine.machineCode}`}
                      onClick={() => patchRow(machine.id, { lines: row.lines.filter((_, n) => n !== i) })}>
                      <DeleteOutlined />
                    </button>
                  )}
              </div>
              {perMetre > 0 && (
                <div className="fx-weigh">
                  <span className="fx-note">{converted && <strong className="fx-converted">{converted}</strong>} 1 M = {perMetre} KG</span>
                  {i === 0 && (
                    <UnitToggle label={`Unit of the output on ${machine.machineCode}`} value={row.outputUnit}
                      onChange={(outputUnit) => patchRow(machine.id, { outputUnit, lines: row.lines.map((l) => inUnit(l, outputUnit, perMetreOf(l.itemId))) })} />
                  )}
                </div>
              )}
              {line.itemId && catalog[line.itemId]?.inputs.length > 0 && <p className="fx-note fx-from">Input: {inputText(catalog[line.itemId])}</p>}
            </React.Fragment>
            );
          })}
        </div>
        <div className="fx-cell" data-cell="operator">
          <span className="fx-label">Operator</span>
          <div data-fill={fillOf(row.operator.trim())}>
            <AutoComplete aria-label={`${machine.machineCode} operator`} placeholder="Operator" value={row.operator || undefined} options={operators} maxLength={255}
              filterOption={(text, option) => String(option?.value).toLowerCase().includes(text.trim().toLowerCase())}
              onChange={(operator) => patchRow(machine.id, { operator: operator ?? '' })} />
          </div>
        </div>
        <div className="fx-cell">
          <span className="fx-label">Rejection</span>
          <RejectionPopover code={machine.machineCode} row={row} unit={unit} processScrap={processScrap} perMetre={mainPerMetre} pvc={pvc}
            mainItem={items.find((i) => i.id === row.lines[0].itemId)?.name ?? 'the first item'}
            onChange={(patch) => patchRow(machine.id, patch)} />
          {rejectedQuantity(row) > 0 && Boolean(row.pvcRejectionKg) && <span className="fx-note">PVC {formatNumber(row.pvcRejectionKg)} KG</span>}
        </div>
        <div className="fx-cell">
          <span className="fx-label">Downtime</span>
          <DowntimePopover code={machine.machineCode} row={row} hours={hours} commonReason={header.common.reason}
            reasons={lookups.downtimeReasons} onChange={(patch) => patchRow(machine.id, patch)} />
        </div>
        <div className="fx-cell" data-cell="reached">
          <span className="fx-reached">{reached === null ? '–' : `${formatNumber(reached, 1)}%`}</span>
          <div className="fx-meter" data-low={(reached !== null && reached < REASON_BELOW_PCT) || undefined}>
            <span style={{ width: `${Math.min(100, reached ?? 0)}%` }} />
          </div>
        </div>
        {showIssues && <ul className="fx-issues">{found.map((text) => <li key={text}>{text}</li>)}</ul>}
      </article>
    );
  };

  const withoutRejection = active.filter((m) => !rows[m.id].noRejection && !rows[m.id].rejections.length && !rows[m.id].pvcRejectionKg);
  const withoutOperator = active.filter((m) => !rows[m.id].operator.trim() && (m.lastOperator?.trim().length ?? 0) > 2);
  const patchMany = (list: SheetMachine[], patch: (m: SheetMachine) => Partial<MachineRow>) =>
    setRows((all) => ({ ...all, ...Object.fromEntries(list.map((m) => [m.id, { ...all[m.id], ...patch(m) }])) }));

  const outputStep = (
    <section aria-label="Output" style={{ display: 'grid', gap: token.margin }}>
      <div className="fx-bar">
        <p className="fx-note">Type the output and press Enter to move to the next machine.</p>
        {failedItems.length > 0 && (
          <FxButton size="small" tone="error" icon={<ReloadOutlined />} onClick={() => void loadMaterials(failedItems)}>Retry stock check</FxButton>
        )}
        <FxButton size="small" tone="slate" icon={<UserOutlined />} disabled={!withoutOperator.length}
          title="Fills empty operators with the last operator of this shift on each machine"
          onClick={() => patchMany(withoutOperator, (m) => ({ operator: m.lastOperator!.trim() }))}>
          Use last operators
        </FxButton>
        <FxButton size="small" tone="success" icon={<CheckOutlined />} disabled={!withoutRejection.length}
          onClick={() => patchMany(withoutRejection, () => ({ noRejection: true }))}>
          No rejection on the rest
        </FxButton>
      </div>
      <div className="fx-glass fx-panel fx-grid">
        <div className="fx-row-head" aria-hidden="true">
          {['Machine', 'Item and output', 'Operator', 'Rejection', 'Downtime', 'Achieved'].map((t) => <span key={t} className="fx-label">{t}</span>)}
        </div>
        <div className="fx-rows">{active.map(outputRow)}</div>
      </div>
    </section>
  );

  const reachedAll = totals.map((t) => achievement(t.output, t.target));
  const pvcTotal = active.reduce((sum, m) => sum + (rows[m.id].pvcRejectionKg ?? 0), 0);
  const summaryStep = (
    <>
      <section className="fx-glass fx-panel fx-totals" aria-label="Department totals">
        <div data-tone="primary"><span className="fx-label">Total target</span><span className="fx-figure">{byUnit(totals, (t) => t.target)}</span></div>
        <div data-tone="success"><span className="fx-label">Total output</span><span className="fx-figure">{byUnit(totals, (t) => t.output)}</span></div>
        <div data-tone={reachedAll.some((r) => r !== null && r < REASON_BELOW_PCT) ? 'warning' : 'success'}>
          <span className="fx-label">Achievement</span>
          <span className="fx-figure">
            {reachedAll.map((r, i) => (r === null ? '–' : `${formatNumber(r, 1)}%${totals.length > 1 ? ` ${totals[i].uom}` : ''}`)).join(' · ')}
          </span>
        </div>
        <div data-tone="error"><span className="fx-label">Total rejection</span><span className="fx-figure">{byUnit(totals, (t) => t.rejection)}</span>
          {pvcTotal > 0 && <span className="fx-note">PVC rejection {formatNumber(pvcTotal)} KG</span>}</div>
        <div data-tone="warning"><span className="fx-label">Total downtime</span><span className="fx-figure">{minutesText(downtimeTotal)}</span></div>
      </section>
      <section className="fx-glass fx-panel fx-review-panel" aria-label="Entries to post">
        <table className="fx-review">
          <thead>
            <tr>
              {['Machine', 'Item', 'Operator'].map((t) => <th key={t} className="fx-label" style={{ display: 'table-cell' }}>{t}</th>)}
              {['Output', 'Target', 'Achieved', 'Rejection', 'Downtime'].map((t) => (
                <th key={t} data-num className="fx-label" style={{ display: 'table-cell' }}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {active.map((m) => {
              const row = rows[m.id];
              const unit = unitOf(row.lines[0].itemId);
              const target = proratedTarget(m, row, hours);
              const reached = target ? achievement(outputQuantity(row), target.quantity) : null;
              return (
                <tr key={m.id}>
                  <td data-label="Machine"><strong>{m.machineCode}</strong></td>
                  <td data-label="Item">
                    {row.lines.map((l, i) => {
                      const item = items.find((x) => x.id === l.itemId);
                      return (
                        <div key={l.itemId ?? i}>
                          {nameCode(item?.name, item?.itemCode)}{row.lines.length > 1 && `: ${formatNumber(l.quantity)} ${unit}`}
                          {l.itemId && catalog[l.itemId]?.inputs.length > 0 && <div className="fx-note fx-from">Input: {inputText(catalog[l.itemId])}</div>}
                        </div>
                      );
                    })}
                  </td>
                  <td data-label="Operator">{row.operator}</td>
                  <td data-label="Output" data-num><strong>{formatNumber(outputQuantity(row))} {unit}</strong></td>
                  <td data-label="Target" data-num>{target ? `${formatNumber(target.quantity)} ${target.uom}` : '–'}</td>
                  <td data-label="Achieved" data-num>{reached === null ? '–' : `${formatNumber(reached, 1)}%`}</td>
                  <td data-label="Rejection" data-num>
                    {formatNumber(rejectedQuantity(row))} {unit}
                    {Boolean(row.pvcRejectionKg) && <div className="fx-note">PVC {formatNumber(row.pvcRejectionKg)} KG</div>}
                  </td>
                  <td data-label="Downtime" data-num>{minutesText(ownDowntime(row) + hours.common)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </>
  );

  /** What step 4 shows but the register does not hold yet. */
  const drafts = () => {
    if (!shift || !department) return [];
    const run: DraftRun = {
      date: header.date.format('YYYY-MM-DD'), division: lookups.divisions.find((d) => d.id === divisionId), department, shift, overtimeHours, hours,
      commonReason: header.common.reason,
      crew: header.crewIds || onRecord?.crew !== undefined ? crewOf(lookups, crewIds, overtimeHours, savedCrew) : undefined,
    };
    return isCutting ? cutDrafts(run, cutting.openViews)
      : isPacking ? packDrafts(run, packing.openViews, userName || supervisor.trim())
        : machineDrafts(run, active, rows, items);
  };
  const whatsApp = (
    <WhatsAppSummaryButton
      lookups={lookups} drafts={finished ? undefined : drafts} disabled={saving || Boolean(lines?.unclear)}
      scope={divisionId && department && shift ? { divisionId, departmentId: department.id, shiftId: shift.id, date: header.date.format('YYYY-MM-DD') } : null}
    />
  );

  const postedView = posted && (
    <section className="fx-glass fx-panel" aria-label="Posted" style={{ display: 'grid', gap: token.marginLG }}>
      <div className="fx-bar">
        <h2 className="fx-heading" role="status">
          <CheckOutlined className="fx-good" /> {posted.length} {posted.length === 1 ? 'machine' : 'machines'} posted
        </h2>
        {whatsApp}
      </div>
      <ul className="fx-posted">
        {posted.map((e) => <li key={e.id}><strong>{e.machineNo}</strong><span>{e.entryNumber}</span></li>)}
      </ul>
    </section>
  );

  const status = saving ? `Posting ${active.length} machines. Keep this page open, it can take a few minutes.`
    : step === 0 ? (attempted ? headerIssue : null)
      : step === 1 ? (checkingStock ? 'Checking input stock…'
        : !active.length ? 'Turn on at least one machine.'
          : blockedIds.length ? `${blockedIds.length} of ${active.length} active machines cannot be entered yet.`
            : `${active.length} of ${machines.length} machines active.`)
        : step === 2 ? `${ready} of ${active.length} machines complete.`
          : `${active.length} machines will be posted together, or none of them.`;
  const lineStatus = !lines ? null
    : saving ? (lines.postingKey ? `Posting ${isCutting ? 'cut' : 'batch'} ${lines.numberOf(lines.postingKey)} of ${lines.views.length}. Keep this page open.` : 'Reading the register…')
      : step === 1 ? (isCutting && !cutting.store ? 'Select the Finished Goods store.'
        : isPacking && packing.checking ? 'Checking stock and open orders…'
          : linesBlocked ? `${linesBlocked} of ${linesText(linesOpen)} not set up yet.` : `${linesText(linesOpen)} ready for quantities.`)
        : step === 2 ? `${lines.ready} of ${linesText(linesOpen)} complete.`
          : lines.unclear ? `One ${isCutting ? 'cut' : 'batch'} is not confirmed. Check the register before posting again.`
            : `${linesText(linesOpen)} will be posted one after the other.`;
  const statusBad = !saving && attempted && (step === 0 ? Boolean(headerIssue)
    : lines ? (step === 1 ? linesUnready : lines.ready < linesOpen)
      : step === 1 ? !active.length || blockedIds.length > 0 : ready < active.length);

  /** What each step holds: a hint until it is reached, then the sheet's own figures. */
  const stepInfo = lines ? [
    finished || step === 0 ? 'Department and time' : tidy(department!.name),
    finished || step < 2 ? 'Items and stock' : linesText(lines.views.length),
    finished || step < 2 ? (isCutting ? 'Pieces and metres' : 'Gross and pieces') : `${lines.ready} of ${linesOpen} complete`,
    finished ? `${lines.views.length} posted` : 'Check and post',
  ] : [
    posted || !context || step === 0 ? 'Department and time' : tidy(context.department.name),
    posted || step < 2 ? 'Items and stock' : `${active.length} active`,
    posted || step < 2 ? 'Quantities' : `${ready} of ${active.length} complete`,
    posted ? `${posted.length} posted` : 'Check and post',
  ];

  const strip = step === 0 ? null : lines ? {
    name: department!.name, date: header.date, shift: shift?.name ?? '', every: isCutting ? ' on every station' : '',
    store: isCutting ? `Coils leave and cut pieces enter ${cutting.store?.name ?? 'the store you select'}` : `Complete cartons enter ${packing.data?.stores.finished.name}`,
  } : context && {
    name: context.department.name, date: dayjs(context.entryDate), shift: context.shift.name, every: ' on every machine',
    store: `Output goes to ${context.outputStore?.name ?? 'no store: link one to this department'}`,
  };
  const machineView = !context ? null : step === 1 ? machinesStep : step === 2 ? outputStep : summaryStep;
  const cuttingView = finished ? <CutsPosted sheet={cutting} action={whatsApp} />
    : step === 1 ? <CutSetupStep sheet={cutting} loading={loading} onRefresh={() => void loadLines()} />
      : step === 2 ? <CutQuantityStep sheet={cutting} attempted={attempted} /> : <CutSummaryStep sheet={cutting} />;
  const packingView = finished ? <PacksPosted sheet={packing} action={whatsApp} />
    : step === 1 ? <PackSetupStep sheet={packing} loading={loading} onRefresh={() => void loadLines()} />
      : step === 2 ? <PackQuantityStep sheet={packing} attempted={attempted} /> : <PackSummaryStep sheet={packing} />;

  return (
    <ConfigProvider theme={entrySheetTheme(token)}>
      <PageHeader icon={<ThunderboltOutlined />} title="Production Entry 2028" extra={headerExtra}
        subtitle={isCutting ? 'Crystal Fast Sheet: Control Cable coils cut to length on one sheet'
          : isPacking ? 'Crystal Fast Sheet: Spoke Division cartons packed on one sheet'
          : 'Crystal Fast Sheet: one department and shift, every machine in one save'} />
      {modalHolder}
      <div className="fx-sheet" style={fastSheetVars(token)} ref={topRef}>
        <ol className="fx-wire" aria-label="Steps">
          {(isCutting ? CUTTING_STEPS : isPacking ? PACKING_STEPS : STEPS).map((label, i) => {
            const state = finished || i < step ? 'done' : i === step ? 'now' : 'next';
            return (
              <li key={label} data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
                <button type="button" disabled={finished || i >= step || saving || loading || Boolean(lines?.unclear)}
                  onClick={() => { setAttempted(false); setStep(i); }}>
                  <span className="fx-die">{state === 'done' ? <CheckOutlined /> : i + 1}</span>
                  <span className="fx-step">
                    <span className="fx-step-name">{label}</span>
                    <span className="fx-step-info">{stepInfo[i]}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>

        {error && (
          <Alert type="error" showIcon closable onClose={() => setError(null)}
            message={<span style={{ whiteSpace: 'pre-line' }}>{error}</span>} />
        )}

        {strip && (
          <div className="fx-glass fx-strip">
            <strong>{tidy(strip.name)}</strong>
            <span>{strip.date.format('DD/MM/YYYY')}</span>
            <span>{tidy(strip.shift)}</span>
            {hours.common > 0 && <span>{header.common.reason}: {formatNumber(hours.common)} min{strip.every}</span>}
            {crewIds.length > 0 && <span>{Object.values(crewSum(crewIds.length, overtimeHours)).join(' ')}</span>}
            <span className="fx-note">{strip.store}</span>
          </div>
        )}

        {posted ? postedView : step === 0 && !finished ? shiftStep : isCutting ? cuttingView : isPacking ? packingView : machineView}

        <div className="fx-glass fx-dock" role="toolbar" aria-label="Sheet actions">
          {finished ? (
            <>
              <p className="fx-dock-status">Stock and reports are updated.</p>
              <FxButton tone="slate" icon={<UnorderedListOutlined />} onClick={() => navigate('/production/entries')}>Daily Production Entry</FxButton>
              <FxButton main icon={<PlusOutlined />} onClick={startAnother}>Enter another shift</FxButton>
            </>
          ) : (
            <>
              <p className={`fx-dock-status${statusBad ? ' fx-bad' : ''}`} role="status">{lines && step > 0 ? lineStatus : status}</p>
              {step > 0 && (
                <FxButton tone="slate" icon={<ArrowLeftOutlined />} disabled={saving || loading || Boolean(lines?.unclear)}
                  onClick={() => { setAttempted(false); setStep(step - 1); }}>
                  Back
                </FxButton>
              )}
              {step === 3 && whatsApp}
              {step < 3
                ? <FxButton main icon={<ArrowRightOutlined />} busy={loading} disabled={step === 1 && !lines && checkingStock} onClick={() => void goNext()}>Next</FxButton>
                : lines ? (
                  <FxButton main tone={lines.unclear ? 'warning' : 'success'} icon={lines.unclear ? <ReloadOutlined /> : <SaveOutlined />}
                    busy={saving} onClick={() => void saveLines()}>
                    {lines.unclear ? 'Check Register' : isCutting ? 'Save & Post All Cuts' : 'Save & Post All Batches'}
                  </FxButton>
                ) : <FxButton main tone="success" icon={<SaveOutlined />} busy={saving} onClick={() => void save()}>Save &amp; Post All Machines</FxButton>}
            </>
          )}
        </div>
      </div>
    </ConfigProvider>
  );
};

export default FastBatchProductionEntry;
