import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, AutoComplete, ConfigProvider, Dropdown, Input, Modal, theme } from 'antd';
import {
  CheckOutlined, CloseOutlined, EditOutlined, FormOutlined, LoadingOutlined, PrinterOutlined, ProfileOutlined, ReloadOutlined, SaveOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { nameCode } from '../../../components/sales/SheetGuide';
import usePermission from '../../../hooks/usePermission';
import apiService from '../../../services/api';
import { triggerTabRefresh } from '../../../services/tabSessionCache';
import { formatApiError } from '../../../utils/apiError';
import { formatNumber, toNum } from '../../../utils/numberFormat';
import {
  exportSalesAnalyticsExcel, exportSalesAnalyticsPdf, formatPktDateTime, printSalesAnalyticsReport, type SalesAnalyticsReport,
} from '../../sales/salesAnalyticsExport';
import { CUTTING_URL, fetchAllCuts, showDate, showRef, type CuttingEntry } from '../cutting/cutData';
import { ACHIEVEMENT_THRESHOLD } from '../entries/dailyProductionReport';
import { entrySheetTheme } from '../entries/entrySheet';
import { useLookups } from '../entries/lookups';
import { entryOvertimeHours, operatorCount } from '../entries/overtimeHours';
import { withPackingHours } from '../entries/packingHours';
import { inUnit, isSpiral, kgPerMetre, minutesText, type MachineRow } from './fastSheet.util';
import { fastSheetVars } from './fastSheetTheme';
import { DowntimePopover, RejectionPopover } from './MachinePopovers';
import {
  cartonsLock, changesOf, crewChanged, crewDraftOf, cutChanged, cutDraftIssues, cutDraftOf, cutFigures, cutUpdate, draftIssues, draftOf, entryReport,
  hoursOf, isPosted, kindOf, machineOf, materialsOf, outputLines, overtimeLabel, packedBatch, piecesFor, processScrapExpected, reportLineOf, runningOf,
  savedDowntimes, savedRejections, savedRemarks, shiftOf, unitOf, updatePayload,
  type CrewDraft, type CutDraft, type EntryDraft, type PostedConsumption, type SavedEntry,
} from './savedEntry.util';
import { AmountInput, FieldLabel, FxButton, QuantityInput, UnitToggle, amountText, fillOf, type Fill } from './SheetControls';
import { crewSum, saveCrew } from './shiftCrew.util';
import { CrewSelect, CrewTotal } from './ShiftCrewFields';
import { PACKING_SCREEN } from './usePackingSheet';
import { WhatsAppSummaryButton } from './WhatsAppSummary';
import './fastSheet.css';
import './cuttingSheet.css';
import './packingSheet.css';
import './savedEntry.css';

interface Props {
  entryId: string;
  mode: 'view' | 'edit';
  zIndex: number;
  onClose: () => void;
  /** View only. */
  onEdit?: (entryId: string) => void;
  /** Leaves this sheet for the full record (view) or the full entry form (edit). */
  onFull: () => void;
  onSaved?: () => void;
}
interface Loaded { entry: SavedEntry; posted: PostedConsumption | null; cuts: CuttingEntry[] }

const Fact: React.FC<{ label: string; badge?: string; fill?: Fill; span?: 'half' | 'full'; children: React.ReactNode }> = ({ label, badge, fill, span, children }) => (
  <div className="fx-field" data-fill={fill} data-span={span}>
    <FieldLabel badge={badge}>{label}</FieldLabel>
    {typeof children === 'string' ? <strong>{children}</strong> : children}
  </div>
);

const hoursText = (hours: unknown) => `${formatNumber(toNum(hours as number))} h`;

const EXPORTS: Array<{ key: string; label: string; run: (report: SalesAnalyticsReport) => boolean }> = [
  { key: 'print', label: 'Print View', run: printSalesAnalyticsReport },
  { key: 'excel', label: 'Export Excel', run: exportSalesAnalyticsExcel },
  { key: 'pdf', label: 'Export PDF', run: exportSalesAnalyticsPdf },
];

/**
 * One saved production entry on the sheet of Production Entry 2028: to read, or to correct the figures of the shift.
 * Saving goes through the existing update, so stock follows the same rules as in the full entry form.
 */
export const SavedEntrySheet: React.FC<Props> = ({ entryId, mode, zIndex, onClose, onEdit, onFull, onSaved }) => {
  const { token } = theme.useToken();
  const { message, modal } = App.useApp();
  const navigate = useNavigate();
  const { can } = usePermission();
  const lookups = useLookups();
  const { loadEmployeesForDepartment } = lookups;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<EntryDraft | null>(null);
  const [cutDrafts, setCutDrafts] = useState<Record<string, CutDraft>>({});
  const [crewDraft, setCrewDraft] = useState<CrewDraft>({ ids: [], overtimeHours: 0 });
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [asked, setAsked] = useState(0);
  /** The crew or some cuts were saved before the rest was refused: the register has to be read again on the way out. */
  const partlySaved = useRef(false);

  useEffect(() => {
    let current = true;
    const load = async () => {
      const [{ data }, posted] = await Promise.all([
        apiService.get<{ data: SavedEntry }>(`/production/entries/${entryId}`, undefined, { silent: true }),
        apiService.get<{ data: PostedConsumption }>(`/production/entries/${entryId}/posted-consumption`, undefined, { silent: true })
          .then((res) => res.data).catch(() => null),
      ]);
      const entry = withPackingHours(data);
      const cuts = kindOf(entry) === 'cutting' ? await readCuts(entry) : [];
      if (!current) return;
      setLoaded({ entry, posted, cuts });
      setDraft(draftOf(entry));
      setCrewDraft(crewDraftOf(entry));
      setCutDrafts(Object.fromEntries(cuts.map((c) => [c.id, cutDraftOf(c)])));
    };
    setError(null);
    load().catch((err) => { if (current) setError(formatApiError(err, 'The entry could not be loaded. Try again.')); });
    return () => { current = false; };
  }, [entryId, asked]);

  const departmentId = loaded?.entry.departmentId;
  const editing = mode === 'edit';
  useEffect(() => { if (editing && departmentId) void loadEmployeesForDepartment(departmentId); }, [editing, departmentId, loadEmployeesForDepartment]);
  const operators = useMemo(() => [...new Set(lookups.employeesForDepartment(departmentId).map((e) => lookups.employeeFullName(e)))]
    .filter((name) => name.length > 2).map((value) => ({ value })), [lookups, departmentId]);

  const kind = loaded ? kindOf(loaded.entry) : 'machine';
  const changedCuts = loaded?.cuts.filter((c) => cutChanged(c, cutDrafts[c.id])) ?? [];
  const entryChanged = Boolean(editing && loaded && draft && (kind === 'cutting' ? changedCuts.length : changesOf(loaded.entry, draft).any));
  const otherCrew = Boolean(editing && loaded && crewChanged(loaded.entry, crewDraft));
  const changed = entryChanged || otherCrew;
  const issues = !entryChanged || !loaded || !draft ? []
    : kind === 'cutting' ? changedCuts.flatMap((c) => cutDraftIssues(c, cutDrafts[c.id]).map((text) => `${c.entryNumber}: ${text}`))
      : draftIssues(loaded.entry, draft, Boolean(loaded.posted));

  /** Nothing typed is lost without asking. */
  const leave = async (go: () => void) => {
    if (saving) return;
    if (changed && !await modal.confirm({
      title: 'Discard your changes?', content: 'The changes on this entry are not saved yet.', okText: 'Discard changes', cancelText: 'Keep editing', centered: true,
    })) return;
    go();
  };

  const close = () => (partlySaved.current && onSaved ? onSaved() : onClose());

  const save = async () => {
    if (!loaded || !draft || !changed || savingRef.current) return;
    setAttempted(true);
    if (issues.length) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    let savedCuts = 0;
    let crewSaved = false;
    try {
      const { departmentId: department, shiftId, entryDate } = loaded.entry;
      if (otherCrew) {
        const shiftCrew = await saveCrew({ departmentId: department, shiftId, entryDate }, crewDraft.ids, crewDraft.overtimeHours);
        crewSaved = true;
        setLoaded((now) => now && { ...now, entry: { ...now.entry, shiftCrew } });
      }
      if (kind === 'cutting') {
        for (const cut of changedCuts) {
          await apiService.put(`${CUTTING_URL}/${cut.id}`, cutUpdate(cut, cutDrafts[cut.id]));
          savedCuts += 1;
        }
      } else if (entryChanged) {
        await apiService.put(`/production/entries/${entryId}`, updatePayload(loaded.entry, draft, loaded.posted, lookups.downtimeReasons));
      }
      message.success(`Changes to ${loaded.entry.entryNumber} saved.`);
      onSaved?.();
    } catch (err) {
      const answer = (err as { response?: { status?: number } })?.response?.status;
      const reason = answer && answer < 502 ? formatApiError(err, 'The changes could not be saved. Nothing was changed.')
        : 'The server did not answer in time, so the changes may still be saved. Close this sheet and open the entry again before you save once more.';
      setError([
        crewSaved && 'The shift crew is saved.',
        savedCuts ? `${savedCuts} of ${changedCuts.length} changed cuts are saved. The next one is not: ${reason}` : crewSaved ? `The entry itself is not: ${reason}` : reason,
      ].filter(Boolean).join(' '));
      // What is saved is the new starting point; the rest keeps what was typed.
      if (savedCuts || crewSaved) partlySaved.current = true;
      if (savedCuts) await readCuts(loaded.entry).then((cuts) => setLoaded((now) => now && { ...now, cuts })).catch(() => undefined);
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (savedCuts) triggerTabRefresh(CUTTING_URL);
    }
  };

  const materials = useMemo(() => (loaded ? materialsOf(
    loaded.entry, loaded.posted, lookups.warehouses, (id) => lookups.items.find((i) => i.id === id)?.baseUom?.code,
  ) : []), [loaded, lookups.warehouses, lookups.items]);

  const sheet = () => {
    const { entry, posted, cuts } = loaded!;
    const values = draft!;
    const { row } = values;
    const patchRow = (patch: Partial<MachineRow>) => setDraft({ ...values, row: { ...row, ...patch } });
    const correcting = editing && kind !== 'cutting';
    const unit = unitOf(entry);
    const lines = outputLines(entry);
    const line = reportLineOf(entry);
    const batch = kind === 'packing' ? packedBatch(entry) : null;
    const lock = batch && editing ? cartonsLock(entry, posted) : null;
    const rejections = savedRejections(entry);
    const downtimes = savedDowntimes(entry);
    const rejected = toNum(entry.scrapQuantity);
    const stopped = downtimes.reduce((sum, d) => sum + d.minutes, 0);
    const scrapKg = toNum(entry.processScrapKg);
    const reached = line.achievement;
    const listed = lines.reduce((sum, l) => sum + toNum(l.actualQuantity), 0);
    const { remarks, pvcRejectionKg } = savedRemarks(entry);
    const pvcKg = (correcting ? row.pvcRejectionKg : pvcRejectionKg) ?? 0;
    const perMetre = lines.map((l) => (batch ? 0 : kgPerMetre(l.uom?.code ?? unit, l.item?.weightPerMeter)));
    const byWeight = (i: number) => row.outputUnit === 'KG' && perMetre[i] > 0;
    const running = runningOf(entry, values);
    const crew = entry.shiftCrew;

    return (
      <>
        <section className="fx-glass fx-panel fx-stack" aria-label="Shift">
          <div className="fx-saved-head">
            <h2 className="fx-heading">{editing ? 'Edit' : 'Production entry'} {entry.entryNumber}</h2>
            {isPosted(entry) ? <span className="fx-badge" data-tone="success"><CheckOutlined /> Posted to stock</span>
              : <span className="fx-badge" data-tone="warning">Not posted to stock</span>}
            {closeButton}
          </div>
          <div className="fx-facts">
            <Fact label="Division">{entry.division?.name ?? 'Not recorded'}</Fact>
            <Fact label="Department">{entry.department?.name ?? 'Not recorded'}</Fact>
            <Fact label="Shift">{shiftOf(entry)}</Fact>
            <Fact label="Date">{showDate(entry.entryDate)}</Fact>
            <Fact label="Supervisor">{entry.supervisorName || 'Not recorded'}</Fact>
            <Fact label="Saved">{formatPktDateTime(new Date(entry.createdAt))}</Fact>
            {!editing && (crew ? (
              <>
                <Fact label="OT hours / person">{hoursText(crew.overtimeHours)}</Fact>
                <Fact label="Total manpower OT">{Object.values(crewSum(crew.count, crew.overtimeHours)).join(' ')}</Fact>
                <Fact label="Present shift crew (operators)" span="full" badge={operatorCount(crew.count)}>
                  {crew.operators.map((m) => nameCode(m.name, m.code ?? undefined)).join(', ')}
                </Fact>
              </>
            ) : <Fact label="Present shift crew (operators)">{crew === null ? 'Not recorded' : 'Could not be read'}</Fact>)}
          </div>
          {editing && (crew === undefined ? <p className="fx-note">The shift crew could not be read. Open the entry again to change it.</p> : (
            <div className="fx-form">
              <Fact label="Present shift crew (operators)" span="half" fill={crewDraft.ids.length ? 'filled' : undefined}
                badge={crewDraft.ids.length ? operatorCount(crewDraft.ids.length) : undefined}>
                <CrewSelect lookups={lookups} departmentId={entry.departmentId} saved={crew?.operators} value={crewDraft.ids} disabled={saving}
                  onChange={(ids) => setCrewDraft({ ...crewDraft, ids })} />
                <p className="fx-note">The crew belongs to the whole shift, so a change here counts for all its entries.</p>
              </Fact>
              <Fact label="OT hours / person">
                <QuantityInput aria-label="Overtime hours per person" precision={2} max={12} disabled={saving || !crewDraft.ids.length}
                  value={crewDraft.overtimeHours} onChange={(hours) => setCrewDraft({ ...crewDraft, overtimeHours: hours ?? 0 })} />
              </Fact>
              <Fact label="Total manpower OT"><CrewTotal count={crewDraft.ids.length} hours={crewDraft.overtimeHours} /></Fact>
            </div>
          ))}
        </section>

        <section className="fx-glass fx-panel fx-stack" aria-label="Output">
          <div>
            <h3 className="fx-code">{batch ? `Batch ${batch.batchNo}` : [machineOf(entry), entry.machine?.name].filter(Boolean).join(' ')}</h3>
            <p className="fx-note">{nameCode(entry.item?.name, entry.item?.itemCode)}</p>
          </div>
          <div className="fx-reach">
            <div className="fx-figures">
              <div><span className="fx-label">{batch ? 'Shift target' : 'Target'}</span>
                <span className="fx-figure">{line.target > 0 ? `${formatNumber(line.target)} ${unit}` : 'No target'}</span></div>
              <div data-tone={reached === null ? 'primary' : reached >= ACHIEVEMENT_THRESHOLD || batch ? 'success' : 'warning'}><span className="fx-label">Actual output</span>
                <span className="fx-figure">{formatNumber(entry.actualQuantity)} {unit}</span></div>
              <div data-tone={reached === null ? 'primary' : reached >= ACHIEVEMENT_THRESHOLD || batch ? 'success' : 'warning'}><span className="fx-label">{batch ? 'Share of shift target' : 'Achievement'}</span>
                <span className="fx-figure">{reached === null ? '–' : `${formatNumber(reached, 1)}%`}</span></div>
            </div>
            {reached !== null && (
              // The wire is drawn towards the target. Past 100% the mark moves back and shows by how much it was passed.
              <div className="fx-drawn" data-low={(!batch && reached < ACHIEVEMENT_THRESHOLD) || undefined} aria-hidden="true">
                <span style={{ width: `${Math.min(100, reached)}%` }} />
                {reached > 100 && <i style={{ left: `${10000 / reached}%` }} />}
              </div>
            )}
            {editing && <p className="fx-note">These figures are the saved ones. They are worked out again when you save.</p>}
          </div>

          {correcting && (
            <div className="fx-form">
              {batch ? (
                <Fact label="Cartons" fill={lock ? undefined : fillOf(values.cartons)}>
                  {lock ? <div className="fx-readout"><strong>{formatNumber(batch.cartons)} CTN</strong></div> : (
                    <QuantityInput aria-label="Cartons" precision={2} value={values.cartons} onChange={(cartons) => setDraft({ ...values, cartons })} />
                  )}
                  <p className="fx-note">{lock ?? `${formatNumber(piecesFor(entry, values.cartons ?? 0) / 144)} GRS, ${formatNumber(piecesFor(entry, values.cartons ?? 0))} PCS`}</p>
                </Fact>
              ) : row.lines.map((l, i) => (
                <Fact key={lines[i].id ?? l.itemId} label={`Output (${byWeight(i) ? 'KG' : lines[i].uom?.code ?? unit})`} fill={fillOf(l.quantity !== null)}>
                  <AmountInput label={`Output of ${lines[i].item?.name ?? 'item'}`} unit={lines[i].uom?.code ?? unit} perMetre={perMetre[i]} byWeight={byWeight(i)}
                    value={l} onChange={(amount) => patchRow({ lines: row.lines.map((x, n) => (n === i ? { ...x, ...amount } : x)) })} />
                  {perMetre[i] > 0 && (
                    <div className="fx-weigh">
                      <strong className="fx-converted">{amountText(l, byWeight(i), perMetre[i])}</strong>
                      {i === 0 && (
                        <UnitToggle label="Unit of the output" value={row.outputUnit}
                          onChange={(outputUnit) => patchRow({ outputUnit, lines: row.lines.map((x, n) => inUnit(x, outputUnit, perMetre[n])) })} />
                      )}
                    </div>
                  )}
                  {lines.length > 1 && <p className="fx-note">{nameCode(lines[i].item?.name, lines[i].item?.itemCode)}</p>}
                </Fact>
              ))}
              <Fact label={batch ? 'Packed by' : 'Operator'} fill={fillOf(row.operator.trim())}>
                <AutoComplete aria-label="Operator" value={row.operator} options={operators} maxLength={255}
                  filterOption={(text, option) => String(option?.value).toLowerCase().includes(text.trim().toLowerCase())}
                  onChange={(operator) => patchRow({ operator: operator ?? '' })} />
              </Fact>
              <Fact label="Running hours" fill={batch ? undefined : fillOf(running !== null)}>
                {batch ? <div className="fx-readout"><strong>{hoursText(running)}</strong></div> : (
                  <QuantityInput aria-label="Running hours" precision={2} max={24} value={running} onChange={(hours) => setDraft({ ...values, running: hours })} />
                )}
              </Fact>
              <Fact label={overtimeLabel(kind)} fill={batch ? undefined : 'filled'}>
                {batch ? <div className="fx-readout"><strong>{hoursText(values.overtime)}</strong></div> : (
                  <QuantityInput aria-label={overtimeLabel(kind)} precision={2} max={16} value={values.overtime} onChange={(hours) => setDraft({ ...values, overtime: hours ?? 0 })} />
                )}
              </Fact>
            </div>
          )}
          {!editing && (
            <div className="fx-facts">
              <Fact label={batch ? 'Packed by' : 'Operator'}>{entry.operatorName || 'Not recorded'}</Fact>
              <Fact label="Running hours">{hoursText(entry.runningHours)}</Fact>
              <Fact label={overtimeLabel(kind)}>{hoursText(entryOvertimeHours(entry))}</Fact>
              <Fact label="Output store">{entry.warehouse?.name ?? 'Not recorded'}</Fact>
            </div>
          )}

          {!editing && lines.length > 1 && (
            <div>
              <span className="fx-label">Items made</span>
              <ul className="fx-list">
                {lines.map((l) => (
                  <li key={l.id ?? l.itemId}><span>{nameCode(l.item?.name, l.item?.itemCode)}</span><strong>{formatNumber(l.actualQuantity)} {l.uom?.code ?? unit}</strong></li>
                ))}
              </ul>
            </div>
          )}
          {lines.length > 1 && Math.abs(listed - toNum(entry.actualQuantity)) > 0.01 && (
            <p className="fx-note fx-warn">
              The items add up to {formatNumber(listed)} {unit}, but the entry was saved with {formatNumber(entry.actualQuantity)} {unit}.{' '}
              {editing ? 'Saving a new quantity or rejection corrects the total.' : 'Reports use the saved figure.'}
            </p>
          )}

          <div>
            <span className="fx-label">Input material and store</span>
            <ul className="fx-list">
              {materials.map((m) => (
                <li key={m.key}>
                  <span>{nameCode(m.name, m.code)}<span className="fx-note"> from {m.store}</span></span>
                  <strong>{m.quantity === null ? 'Not posted' : `${formatNumber(m.quantity)} ${m.unit}`}</strong>
                </li>
              ))}
            </ul>
            {!materials.length && <p className="fx-note">{posted ? 'No material was taken from stock for this entry.' : 'The material could not be read. Open the entry again to see it.'}</p>}
          </div>
        </section>

        {batch && (
          <section className="fx-glass fx-panel fx-stack" aria-label="Packing">
            <h3 className="fx-heading">Packing</h3>
            <div className="fx-facts">
              <Fact label="Customer">{batch.customer || 'Not recorded'}</Fact>
              {batch.soc && <Fact label="SOC">{batch.soc}</Fact>}
              <Fact label="Packing">{`${batch.mode}, ${batch.style}`}</Fact>
              <Fact label="Cartons">{`${formatNumber(batch.cartons)} CTN`}</Fact>
              <Fact label="Quantity">{`${formatNumber(batch.gross)} GRS`}</Fact>
              {batch.weight && <Fact label="Net weight">{batch.weight}</Fact>}
            </div>
          </section>
        )}

        {kind === 'cutting' && (
          <section className="fx-glass fx-panel fx-stack" aria-label="Cuts">
            <h3 className="fx-heading">{cuts.length} {cuts.length === 1 ? 'cut' : 'cuts'}</h3>
            {cuts.map((cut) => {
              const values = cutDrafts[cut.id];
              const patch = (next: Partial<CutDraft>) => setCutDrafts((all) => ({ ...all, [cut.id]: { ...all[cut.id], ...next } }));
              const { netMetres, weightKg, scrapMetres = 0 } = cutFigures(cut, values);
              return (
                <div className="fx-cut fx-stack" key={cut.id}>
                  <p className="fx-note"><strong className="fx-sum">{cut.entryNumber}</strong>: {showRef(cut.inputItem)} cut to {formatNumber(cut.cutLengthMm)} mm as {showRef(cut.outputItem)}</p>
                  {editing ? (
                    <div className="fx-form">
                      <Fact label="Output (PCS)" fill={fillOf(values.outputPcs)}><QuantityInput aria-label={`Output of ${cut.entryNumber}`} precision={0} value={values.outputPcs} onChange={(outputPcs) => patch({ outputPcs })} /></Fact>
                      <Fact label="Coil length used (M)" fill={fillOf(values.inputMetres)}><QuantityInput aria-label={`Coil length used for ${cut.entryNumber}`} value={values.inputMetres} onChange={(inputMetres) => patch({ inputMetres })} /></Fact>
                      <Fact label="Running hours" fill={fillOf(values.runningHours)}><QuantityInput aria-label={`Running hours of ${cut.entryNumber}`} max={24} value={values.runningHours} onChange={(runningHours) => patch({ runningHours })} /></Fact>
                      <Fact label="Overtime hours" fill="filled"><QuantityInput aria-label={`Overtime hours of ${cut.entryNumber}`} max={24} value={values.overtimeHours} onChange={(overtimeHours) => patch({ overtimeHours })} /></Fact>
                      <Fact label="Operator" fill={fillOf(values.operatorName.trim())}>
                        <AutoComplete aria-label={`Operator of ${cut.entryNumber}`} value={values.operatorName} options={operators} maxLength={255} onChange={(operatorName) => patch({ operatorName: operatorName ?? '' })} />
                      </Fact>
                      <Fact label="Remarks" span="full"><Input.TextArea aria-label={`Remarks of ${cut.entryNumber}`} rows={2} maxLength={500} value={values.remarks} onChange={(e) => patch({ remarks: e.target.value })} /></Fact>
                    </div>
                  ) : (
                    <div className="fx-facts">
                      <Fact label="Output">{`${formatNumber(cut.outputPcs)} PCS`}</Fact>
                      <Fact label="Coil length used">{`${formatNumber(cut.inputMetres)} M`}</Fact>
                      <Fact label="Operator">{cut.operatorName}</Fact>
                      {cut.remarks && <Fact label="Remarks">{cut.remarks}</Fact>}
                    </div>
                  )}
                  <p className={`fx-note${scrapMetres < 0 ? ' fx-bad' : ''}`}>
                    Net {formatNumber(netMetres)} M ({formatNumber(weightKg)} KG), cutting loss {formatNumber(scrapMetres)} M
                  </p>
                </div>
              );
            })}
          </section>
        )}

        {kind !== 'cutting' && (
          <section className="fx-glass fx-panel fx-stack" aria-label="Losses and remarks">
            <div className="fx-losses">
              <div>
                <div className="fx-bar">
                  <h3 className="fx-heading">Rejection</h3>
                  {correcting && !batch
                    ? <RejectionPopover code={machineOf(entry)} row={row} unit={unit} mainItem={lines[0].item?.name ?? 'the first item'}
                        processScrap={scrapKg > 0 || processScrapExpected(entry)}
                        perMetre={perMetre[0]} pvc={isSpiral(entry.department?.name)} onChange={patchRow} />
                    : <strong>{formatNumber(rejected)} {unit}</strong>}
                </div>
                <ul className="fx-list">
                  {(correcting ? row.rejections : rejections).map((r, i) => (
                    // eslint-disable-next-line react/no-array-index-key
                    <li key={i}><span>{r.category || 'Reason not recorded'}</span><strong>{formatNumber(r.quantity ?? 0)} {unit}</strong></li>
                  ))}
                  {((correcting ? row.processScrapKg : scrapKg) ?? 0) > 0 && (
                    <li><span>Process scrap</span><strong>{formatNumber(correcting ? row.processScrapKg : scrapKg)} KG</strong></li>
                  )}
                  {pvcKg > 0 && <li><span>PVC rejection</span><strong>{formatNumber(pvcKg)} KG</strong></li>}
                </ul>
                {!(correcting ? row.rejections : rejections).length && !pvcKg && <p className="fx-note">No rejection recorded.</p>}
                {batch?.faults && rejected > 0 && <p className="fx-note">Reasons: {batch.faults}</p>}
                {batch && editing && rejected > 0 && <p className="fx-note">Rejected parts are changed in Daily Packing Entry.</p>}
              </div>
              <div>
                <div className="fx-bar">
                  <h3 className="fx-heading">Downtime</h3>
                  {correcting
                    ? <DowntimePopover code={batch ? `batch ${batch.batchNo}` : machineOf(entry)} row={row} hours={hoursOf(entry, values)} reasons={lookups.downtimeReasons}
                        withRemarks={false} onChange={patchRow} />
                    : <strong>{minutesText(stopped)}</strong>}
                </div>
                <ul className="fx-list">
                  {(correcting ? row.downtimes : downtimes).map((d, i) => (
                    // eslint-disable-next-line react/no-array-index-key
                    <li key={i}><span>{d.reason || 'Reason not recorded'}</span><strong>{minutesText(d.minutes ?? 0)}</strong></li>
                  ))}
                </ul>
                {!(correcting ? row.downtimes : downtimes).length && <p className="fx-note">No downtime recorded.</p>}
              </div>
            </div>
            {!batch && (correcting ? (
              <Fact label="Remarks" fill={row.remarks.trim() ? 'filled' : undefined}>
                <Input.TextArea aria-label="Remarks" rows={2} maxLength={500} value={row.remarks} onChange={(e) => patchRow({ remarks: e.target.value })} />
              </Fact>
            ) : remarks && <Fact label="Remarks"><p className="fx-remarks">{remarks}</p></Fact>)}
          </section>
        )}
      </>
    );
  };

  const closeButton = (
    <button type="button" className="fx-icon-btn fx-saved-close" aria-label="Close" disabled={saving} onClick={() => void leave(close)}><CloseOutlined /></button>
  );
  const entry = loaded?.entry;
  const mayEdit = Boolean(onEdit && entry
    && (can('manufacturing.production.entries.update') || (kind === 'packing' && can('manufacturing.packing.update'))));
  const exportEntry = (key: string) => {
    const report = entryReport(entry!, materials, loaded!.cuts);
    if (!EXPORTS.find((e) => e.key === key)?.run(report)) message.warning('The file could not be opened. Allow pop-ups for this site and try again.');
  };
  const goTo = (path: string) => void leave(() => { close(); navigate(path); });

  return (
    <Modal
      open centered footer={null} width="96vw" zIndex={zIndex} closable={false} maskClosable={!editing} keyboard onCancel={() => void leave(close)}
      wrapClassName="erp-draggable-modal-wrap fx-saved-wrap" className="fx-saved-dialog" aria-label={editing ? 'Edit production entry' : 'Production entry'}
      styles={{
        wrapper: { '--fx-saved-layer': zIndex } as React.CSSProperties,
        content: { padding: 0, overflow: 'hidden', borderRadius: 20 },
        body: { background: token.colorBgLayout },
      }}
    >
      <ConfigProvider theme={entrySheetTheme(token)}>
        <div className="fx-sheet fx-saved" style={fastSheetVars(token)}>
          {error && <Alert type="error" showIcon message={<span style={{ whiteSpace: 'pre-line' }}>{error}</span>} />}
          {loaded && draft ? sheet() : (
            <section className="fx-glass fx-panel fx-saved-head">
              <p className="fx-note" role="status">{error ? 'The entry is not loaded.' : <><LoadingOutlined /> Loading the entry…</>}</p>
              {closeButton}
            </section>
          )}
          {attempted && issues.length > 0 && <ul className="fx-glass fx-panel fx-issues" role="alert">{issues.map((text) => <li key={text}>{text}</li>)}</ul>}

          <div className="fx-glass fx-dock" role="toolbar" aria-label="Entry actions">
            <p className={`fx-dock-status${attempted && issues.length ? ' fx-bad' : ''}`} role="status">
              {!entry ? null
                : !editing ? `Last changed ${formatPktDateTime(new Date(entry.updatedAt))}`
                  : saving ? (entryChanged ? 'Saving. Stock is being adjusted.' : 'Saving the shift crew.')
                    : attempted && issues.length ? `${issues.length} ${issues.length === 1 ? 'point needs' : 'points need'} your attention.`
                      : changed ? 'You have unsaved changes.' : 'No changes yet.'}
            </p>
            {!entry && error && <FxButton icon={<ReloadOutlined />} onClick={() => setAsked(asked + 1)}>Try again</FxButton>}
            {entry && !editing && (
              <>
                <FxButton tone="slate" icon={<ProfileOutlined />} onClick={onFull}>Full record</FxButton>
                <Dropdown trigger={['click']} menu={{ items: EXPORTS.map(({ key, label }) => ({ key, label })), onClick: ({ key }) => exportEntry(key) }}>
                  <FxButton tone="slate" icon={<PrinterOutlined />} aria-haspopup="menu">Print / Export</FxButton>
                </Dropdown>
                <WhatsAppSummaryButton lookups={lookups}
                  scope={{ divisionId: entry.divisionId, departmentId: entry.departmentId, shiftId: entry.shiftId, date: entry.entryDate }} />
                {mayEdit && <FxButton main icon={<EditOutlined />} onClick={() => onEdit!(entry.id)}>Edit</FxButton>}
              </>
            )}
            {editing && (
              <>
                <FxButton tone="slate" disabled={saving} onClick={() => void leave(close)}>Cancel</FxButton>
                {entry && (kind === 'cutting' ? <FxButton tone="slate" icon={<FormOutlined />} disabled={saving} onClick={() => goTo(CUTTING_URL)}>Cutting Register</FxButton>
                  : kind === 'packing' ? <FxButton tone="slate" icon={<FormOutlined />} disabled={saving} onClick={() => goTo(PACKING_SCREEN)}>Daily Packing Entry</FxButton>
                    : <FxButton tone="slate" icon={<FormOutlined />} disabled={saving} title="Change the item, machine, date, shift or stores" onClick={() => void leave(onFull)}>Full entry form</FxButton>)}
                {entry && <FxButton main tone="success" icon={<SaveOutlined />} busy={saving} disabled={!changed} onClick={() => void save()}>Save changes</FxButton>}
              </>
            )}
          </div>
        </div>
      </ConfigProvider>
    </Modal>
  );
};

/** The cuts behind a Control Cable daily entry. They are the record; the entry only sums them up. */
async function readCuts(entry: SavedEntry) {
  const cuts = await fetchAllCuts({ dateFrom: entry.entryDate, dateTo: entry.entryDate, shiftId: entry.shiftId });
  return cuts.filter((c) => c.dailyEntryNumber === entry.entryNumber);
}
