import React, { useEffect, useMemo, useState } from 'react';
import { Alert, App, AutoComplete, Button, DatePicker, Empty, Input, Progress, Select, Space, Table, Tag, Tooltip } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined, CheckSquareOutlined, LinkOutlined, LockOutlined, PlusOutlined, SaveOutlined, ToolOutlined, UnorderedListOutlined, WarningOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import { JobCardCreate } from '../../pages/maintenance/JobCardCreate';
import { maintenanceCache } from '../../pages/maintenance/maintenanceCache';
import type { JobCardContext } from '../../pages/maintenance/jobCards.types';
import {
  checklistApi, errorMessage, FREQUENCIES, FREQUENCY_LABEL, machineLabel, SHIFTS, showDate, todayPKT,
  type ChecklistItem, type ChecklistLog, type ChecklistMachine, type Frequency, type ItemStatus,
} from './api';
import { Callout, InlineLoading, OverallTag, PillSwitch, StatusTicks } from './shared';
import { ALL_DEPARTMENTS, departmentOptionsFor, machinesIn } from './departments';

export type EntryPreset = { machineId: string; divisionId?: string | null; frequency: Frequency; inspectionDate: string; shift: string; nonce: number };
type Row = { id: string; sequenceNo: number; title: string; standard: string | null; critical: boolean; retired: boolean };
type Tick = { status?: ItemStatus; note: string };
const DATE_FORMAT = 'DD/MM/YYYY';

export function InspectionEntry({ machines, divisionId, onDivisionChange, divisionOptions, locked, canRecord, canCreateJobCard, preset, onSaved, onConfigure, departmentId, onDepartmentChange, departmentNames }: {
  machines: ChecklistMachine[];
  /** Department filter under Division; undefined means all departments. */
  departmentId?: string;
  onDepartmentChange: (id?: string) => void;
  departmentNames: Record<string, string>;
  divisionId?: string;
  onDivisionChange: (id?: string) => void;
  divisionOptions: Array<{ value: string; label: string }>;
  locked: boolean;
  canRecord: boolean;
  canCreateJobCard: boolean;
  preset?: EntryPreset;
  onSaved: () => void;
  /** Opens Machine Checklist Setup on this machine and frequency. */
  onConfigure: (machine: ChecklistMachine, frequency: Frequency) => void;
}) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [machineId, setMachineId] = useState<string>();
  const [frequency, setFrequency] = useState<Frequency>('DAILY');
  const [date, setDate] = useState(todayPKT());
  const [shift, setShift] = useState('GENERAL');
  const [inspector, setInspector] = useState('');
  const [remarks, setRemarks] = useState('');
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [existing, setExisting] = useState<ChecklistLog | null>(null);
  const [ticks, setTicks] = useState<Record<string, Tick>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [jobCardOpen, setJobCardOpen] = useState(false);
  const [technicians, setTechnicians] = useState<string[]>([]);

  useEffect(() => {
    maintenanceCache.getTechnicians()
      .then(list => setTechnicians([...new Set(list.map((x: any) => x?.technicianName || x?.name).filter(Boolean) as string[])].sort()))
      .catch(() => setTechnicians([]));
  }, []);

  // A history row's "Open in Entry" sets every selector at once.
  useEffect(() => {
    if (!preset) return;
    if (preset.divisionId && preset.divisionId !== divisionId) onDivisionChange(preset.divisionId);
    setMachineId(preset.machineId);
    setFrequency(preset.frequency);
    setDate(preset.inspectionDate);
    setShift(preset.shift);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset?.nonce]);

  const departmentOptions = useMemo(() => departmentOptionsFor(machines, divisionId, departmentNames), [machines, divisionId, departmentNames]);
  const divisionMachines = useMemo(() => machinesIn(machines, divisionId, departmentId, departmentNames), [machines, divisionId, departmentId, departmentNames]);
  const machine = machines.find(m => m.id === machineId);
  useEffect(() => { if (machineId && !divisionMachines.some(m => m.id === machineId)) setMachineId(undefined); }, [divisionMachines, machineId]);

  // Load the machine's checkpoints and any inspection already saved for this date, frequency and shift.
  useEffect(() => {
    if (!machineId) { setItems([]); setExisting(null); setTicks({}); setLoading(false); return; }
    let current = true;
    setLoading(true);
    Promise.all([checklistApi.checklist(machineId), checklistApi.lookup(machineId, date, frequency, shift).catch(() => null)])
      .then(([list, log]) => {
        if (!current) return;
        setItems((list?.items ?? []).filter(i => i.isActive && i.frequency === frequency));
        setExisting(log || null);
        const next: Record<string, Tick> = {};
        for (const it of log?.items ?? []) if (it.itemId) next[it.itemId] = { status: it.status, note: it.readingOrNote ?? '' };
        setTicks(next);
        setRemarks(log?.remarks ?? '');
        if (log?.inspectedByName) setInspector(log.inspectedByName);
      })
      .catch(e => { if (current) { setItems([]); setExisting(null); message.error(errorMessage(e, 'Unable to load this machine\'s checklist.')); } })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [machineId, frequency, date, shift, message]);

  const rows: Row[] = useMemo(() => {
    const active = items.map(i => ({ id: i.id, sequenceNo: i.sequenceNo, title: i.checkPointTitle, standard: i.inspectionMethodOrStandard, critical: i.isCritical, retired: false }));
    const ids = new Set(active.map(a => a.id));
    // Checkpoints in the saved inspection that were since removed from the checklist stay editable.
    const retired = (existing?.items ?? []).filter(i => i.itemId && !ids.has(i.itemId))
      .map(i => ({ id: i.itemId!, sequenceNo: i.sequenceNo, title: i.checkPointTitle, standard: i.inspectionMethodOrStandard, critical: i.isCritical, retired: true }));
    return [...active, ...retired].sort((a, b) => a.sequenceNo - b.sequenceNo);
  }, [items, existing]);

  const ticked = rows.filter(r => ticks[r.id]?.status).length;
  const counts = rows.reduce((a, r) => {
    const s = ticks[r.id]?.status;
    if (s === 'OK') a.ok += 1; else if (s === 'ATTENTION') a.attention += 1; else if (s === 'FAIL') a.fail += 1;
    return a;
  }, { ok: 0, attention: 0, fail: 0 });
  const allTicked = rows.length > 0 && ticked === rows.length;
  const dirty = useMemo(() => {
    if (!existing) return ticked > 0;
    return (existing.items ?? []).some(i => i.itemId && (ticks[i.itemId]?.status !== i.status || (ticks[i.itemId]?.note ?? '') !== (i.readingOrNote ?? '')))
      || (existing.remarks ?? '') !== remarks || existing.inspectedByName !== inspector.trim();
  }, [existing, ticks, ticked, remarks, inspector]);

  const setTick = (id: string, patch: Partial<Tick>) => setTicks(prev => ({ ...prev, [id]: { ...prev[id], note: prev[id]?.note ?? '', ...patch } }));
  const markAllOk = () => setTicks(prev => Object.fromEntries(rows.map(r => [r.id, { note: prev[r.id]?.note ?? '', status: prev[r.id]?.status ?? 'OK' }])));

  async function save() {
    if (!machineId || !allTicked || !inspector.trim()) return;
    setSaving(true);
    try {
      const saved = await checklistApi.submit(machineId, {
        inspectionDate: date, frequency, shift, inspectedByName: inspector.trim(), remarks: remarks.trim() || undefined,
        items: rows.map(r => ({ itemId: r.id, status: ticks[r.id]!.status, readingOrNote: ticks[r.id]?.note?.trim() || undefined })),
      }, existing?.id);
      setExisting(saved);
      message.success(saved.failCount ? 'Inspection saved. Failed checkpoints need a job card.' : 'Inspection saved.');
      onSaved();
    } catch (e) {
      message.error(errorMessage(e, 'Unable to save the inspection.'));
    } finally {
      setSaving(false);
    }
  }

  const jobCardContext: JobCardContext | null = machine ? {
    companyId: machine.companyId, companyName: '', divisionId: machine.divisionId ?? '', divisionName: machine.divisionName ?? '',
    sectionId: machine.sectionId ?? '', sectionName: '', departmentId: machine.departmentId ?? '', departmentName: '',
    machineId: machine.id, machineName: machine.name, machineCode: machine.machineCode,
  } : null;
  const failedTitles = rows.filter(r => ticks[r.id]?.status === 'FAIL').map(r => r.title);

  const columns: ColumnsType<Row> = [
    { title: '#', key: 'no', width: 56, align: 'center', render: (_, __, i) => <strong>{i + 1}</strong> },
    { title: 'Checkpoint', key: 'title', render: (_, r) => (
      <div style={{ minWidth: 180 }}>
        <strong>{r.title}</strong>
        <Space size={4} style={{ marginInlineStart: 6 }}>
          {r.critical && <Tag color="error" style={{ margin: 0 }}>Critical</Tag>}
          {r.retired && <Tag style={{ margin: 0 }}>Removed From Checklist</Tag>}
        </Space>
        {r.standard && <small>{r.standard}</small>}
      </div>
    ) },
    { title: 'Result', key: 'result', width: 340, render: (_, r) => (
      <StatusTicks name={r.title} value={ticks[r.id]?.status} disabled={!canRecord} onChange={s => setTick(r.id, { status: s })} />
    ) },
    { title: 'Reading / Note', key: 'note', width: 240, render: (_, r) => (
      <Input size="small" maxLength={500} placeholder={ticks[r.id]?.status && ticks[r.id]?.status !== 'OK' ? 'Describe the problem' : 'Optional'}
        disabled={!canRecord} value={ticks[r.id]?.note ?? ''} onChange={e => setTick(r.id, { note: e.target.value })} aria-label={`Reading or note for ${r.title}`} />
    ) },
  ];

  return (
    <div style={{ display: 'grid', gap: 24 }}>
      <section className="mc-surface mc-pad" aria-label="Inspection details">
        <div className="mc-fields">
          <label>
            <span className="mc-label">Division{locked && <> · <LockOutlined /> Single-Division Lock</>}</span>
            <Select aria-label="Division" value={divisionId} disabled={locked} options={divisionOptions} placeholder="All divisions"
              allowClear={!locked} onChange={v => onDivisionChange(v)} />
          </label>
          <label>
            <span className="mc-label">Department</span>
            <Select aria-label="Department" value={departmentId ?? ''} onChange={v => onDepartmentChange(v || undefined)}
              options={[{ value: '', label: ALL_DEPARTMENTS }, ...departmentOptions]} showSearch optionFilterProp="label"
              disabled={!departmentOptions.length} />
          </label>
          <label>
            <span className="mc-label">Machine</span>
            <Select aria-label="Machine" showSearch optionFilterProp="label" placeholder="Select a machine" value={machineId}
              onChange={setMachineId} notFoundContent={departmentId ? 'No machines in this department' : 'No machines in this division'}
              options={divisionMachines.map(m => {
                const n = m.checkpoints[frequency.toLowerCase() as 'daily' | 'weekly' | 'monthly'];
                return { value: m.id, label: `${machineLabel(m)}${n ? ` (${n})` : ' — no checkpoints'}` };
              })} />
          </label>
          <label>
            <span className="mc-label">Frequency</span>
            <PillSwitch label="Frequency" value={frequency} onChange={setFrequency}
              options={FREQUENCIES.map(f => ({ value: f, label: FREQUENCY_LABEL[f] }))} />
          </label>
          <label>
            <span className="mc-label">Date</span>
            <DatePicker aria-label="Inspection date" format={DATE_FORMAT} allowClear={false} value={dayjs(date)}
              disabledDate={d => d.format('YYYY-MM-DD') > todayPKT()} onChange={d => d && setDate(d.format('YYYY-MM-DD'))} />
          </label>
          <label>
            <span className="mc-label">Shift</span>
            <Select aria-label="Shift" value={shift} onChange={setShift} options={SHIFTS} />
          </label>
          <label>
            <span className="mc-label">Technician / External Mechanic Name</span>
            <AutoComplete aria-label="Technician or external mechanic name" value={inspector} onChange={v => setInspector(String(v ?? ''))}
              options={technicians.filter(n => n.toLowerCase().includes(inspector.toLowerCase())).slice(0, 20).map(n => ({ value: n }))}
              placeholder="Type any name" maxLength={120} disabled={!canRecord} />
          </label>
        </div>
      </section>

      <section className="mc-surface" aria-label="Checkpoints">
        <header className="mc-sheet-head">
          <span className="mc-no">{FREQUENCY_LABEL[frequency].toUpperCase()}</span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2>{machine ? machineLabel(machine) : 'Inspection Sheet'}</h2>
            <small>{machine ? `${machine.divisionName ?? ''} · ${showDate(date)} · ${SHIFTS.find(s => s.value === shift)?.label}` : 'Select a machine to load its checkpoints'}</small>
          </div>
          {existing && <Tag style={{ margin: 0 }}>Saved · editing</Tag>}
        </header>
        <div className="mc-pad" style={{ display: 'grid', gap: 16 }}>
          {!machineId ? <Empty description="Select a division and machine to start the inspection." /> : (
            <>
              {loading ? <InlineLoading text="Loading checkpoints…" /> : !rows.length ? (
                <Callout icon={<UnorderedListOutlined />}
                  title={`No checkpoints configured for ${machine ? machineLabel(machine) : 'this machine'} (${FREQUENCY_LABEL[frequency]}) yet`}
                  text={`Add the ${FREQUENCY_LABEL[frequency].toLowerCase()} inspection points for this machine in Machine Checklist Setup, or copy them from a similar machine. They appear here as soon as they are saved.`}
                  action={machine && (
                    <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => onConfigure(machine, frequency)}>Add Checkpoints in Setup</Button>
                  )} />
              ) : (
                <>
                  <div className="mc-between">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 220, flex: 1 }}>
                      <Progress percent={rows.length ? Math.round(ticked / rows.length * 100) : 0} showInfo={false} style={{ flex: 1, margin: 0, maxWidth: 260 }} />
                      <strong>{ticked} / {rows.length} ticked</strong>
                      <small style={{ display: 'inline' }}>OK {counts.ok} · Attention {counts.attention} · Fail {counts.fail}</small>
                    </div>
                    <Button icon={<CheckSquareOutlined />} disabled={!canRecord || !rows.length} onClick={markAllOk}>Mark Remaining OK</Button>
                  </div>
                  <Table<Row> className="mc-table" rowKey="id" size="middle" columns={columns} dataSource={rows}
                    pagination={false} scroll={{ x: 860 }}
                    rowClassName={r => (ticks[r.id]?.status === 'FAIL' ? 'is-fail' : ticks[r.id]?.status === 'ATTENTION' ? 'is-attention' : '')} />
                  <label style={{ display: 'grid', gap: 6 }}>
                    <span className="mc-label">Remarks</span>
                    <Input.TextArea rows={2} maxLength={2000} value={remarks} disabled={!canRecord} onChange={e => setRemarks(e.target.value)}
                      placeholder="Overall observations (optional)" />
                  </label>
                </>
              )}
              {existing && existing.failCount > 0 && (
                <Alert type="error" showIcon icon={<WarningOutlined />}
                  message={`${existing.failCount} checkpoint${existing.failCount === 1 ? '' : 's'} failed on ${showDate(existing.inspectionDate)}`}
                  description={failedTitles.length ? failedTitles.join(' · ') : undefined}
                  action={existing.jobCardId ? (
                    <Button icon={<LinkOutlined />} onClick={() => navigate(`/maintenance/job-cards?machineId=${existing.machineId}`)}>Job Card Linked</Button>
                  ) : canCreateJobCard ? (
                    <Button type="primary" danger icon={<ToolOutlined />} onClick={() => setJobCardOpen(true)}>Create Job Card</Button>
                  ) : undefined} />
              )}
              <div className="mc-between">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  {existing && <><OverallTag status={existing.overallStatus} /><small style={{ display: 'inline' }}>Saved by {existing.inspectedByName}</small></>}
                  {!canRecord && <small style={{ display: 'inline' }}>You can view inspections but not record them.</small>}
                </span>
                <Tooltip title={!allTicked ? 'Tick every checkpoint first' : !inspector.trim() ? 'Enter the technician or external mechanic name' : undefined}>
                  <Button type="primary" size="large" icon={existing ? <CheckCircleOutlined /> : <SaveOutlined />} loading={saving}
                    disabled={!canRecord || !allTicked || !inspector.trim() || (existing != null && !dirty)} onClick={save}
                    style={{ fontWeight: 700 }}>
                    {existing ? 'Update Inspection' : 'Save Inspection'}
                  </Button>
                </Tooltip>
              </div>
            </>
          )}
        </div>
      </section>

      {jobCardOpen && jobCardContext && (
        <JobCardCreate open={jobCardOpen} context={jobCardContext} onClose={() => setJobCardOpen(false)}
          onSuccess={async card => {
            setJobCardOpen(false);
            if (!card?.id || !existing || !machineId) return;
            try {
              await checklistApi.linkJobCard(machineId, existing.id, card.id);
              setExisting({ ...existing, jobCardId: card.id });
              onSaved();
            } catch (e) {
              message.warning(errorMessage(e, 'The job card was created, but it could not be linked to this inspection.'));
            }
          }} />
      )}
    </div>
  );
}
