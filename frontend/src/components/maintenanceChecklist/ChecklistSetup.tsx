import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Checkbox, Empty, Form, Input, Popconfirm, Select, Space, Switch, Table, Tag, Tooltip, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ArrowDownOutlined, ArrowUpOutlined, CopyOutlined, DeleteOutlined, EditOutlined, LockOutlined, PlusOutlined, SearchOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { EngineeringSheetModal } from '../procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../procurement/SheetCloseGuard';
import {
  checklistApi, errorMessage, FREQUENCIES, FREQUENCY_LABEL, machineLabel,
  type ChecklistItem, type ChecklistMachine, type Frequency,
} from './api';
import { Callout, InlineLoading, PillSwitch, SheetTitle } from './shared';
import { ALL_DEPARTMENTS, departmentOptionsFor, machinesIn } from './departments';

type FrequencyFilter = Frequency | 'ALL';
const FREQUENCY_ORDER: Record<Frequency, number> = { DAILY: 0, WEEKLY: 1, MONTHLY: 2 };

export type SetupPreset = { machineId: string; frequency: Frequency; nonce: number };

export function ChecklistSetup({ machines, divisionId, onDivisionChange, divisionOptions, locked, canManage, onChanged, preset, departmentId, onDepartmentChange, departmentNames }: {
  machines: ChecklistMachine[];
  /** Department filter under Division; undefined means all departments. */
  departmentId?: string;
  onDepartmentChange: (id?: string) => void;
  departmentNames: Record<string, string>;
  divisionId?: string;
  onDivisionChange: (id?: string) => void;
  divisionOptions: Array<{ value: string; label: string }>;
  locked: boolean;
  canManage: boolean;
  onChanged: () => void;
  /** Opens a machine and frequency, e.g. from the inspection entry empty state. */
  preset?: SetupPreset;
}) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const [machineId, setMachineId] = useState<string>();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FrequencyFilter>('ALL');
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [editing, setEditing] = useState<ChecklistItem | 'new'>();
  const [copying, setCopying] = useState(false);

  const departmentOptions = useMemo(() => departmentOptionsFor(machines, divisionId, departmentNames), [machines, divisionId, departmentNames]);
  const scoped = useMemo(() => machinesIn(machines, divisionId, departmentId, departmentNames), [machines, divisionId, departmentId, departmentNames]);
  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scoped.filter(m => !q || `${m.machineCode} ${m.name}`.toLowerCase().includes(q));
  }, [scoped, search]);
  const machine = machines.find(m => m.id === machineId);
  // Leaving the division or department moves to its first machine (none when a whole division is shown).
  useEffect(() => {
    if (machineId && scoped.some(m => m.id === machineId)) return;
    setMachineId(departmentId ? scoped[0]?.id : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, departmentId]);

  // Only the latest request may update the list, so quick machine clicks never leave an older list or a stuck spinner.
  const request = useRef(0);
  const load = async (id = machineId) => {
    const mine = ++request.current;
    if (!id) { setItems([]); setLoading(false); return; }
    setLoading(true);
    try {
      const res = await checklistApi.checklist(id);
      if (mine === request.current) setItems(res?.items ?? []);
    } catch (e) {
      if (mine === request.current) {
        setItems([]);
        message.error(errorMessage(e, 'Unable to load the checklist.'));
      }
    } finally {
      if (mine === request.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!preset) return;
    setSearch('');
    setFilter(preset.frequency);
    setMachineId(preset.machineId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset?.nonce]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(machineId); }, [machineId]);

  const sorted = useMemo(() => [...items].sort((a, b) => (FREQUENCY_ORDER[a.frequency] - FREQUENCY_ORDER[b.frequency]) || a.sequenceNo - b.sequenceNo), [items]);
  const shown = sorted.filter(i => filter === 'ALL' || i.frequency === filter);
  const countOf = (f: Frequency) => items.filter(i => i.frequency === f).length;

  async function move(item: ChecklistItem, delta: -1 | 1) {
    if (!machineId) return;
    const group = sorted.filter(i => i.frequency === item.frequency);
    const from = group.findIndex(i => i.id === item.id);
    const to = from + delta;
    if (to < 0 || to >= group.length) return;
    const next = [...group];
    [next[from], next[to]] = [next[to], next[from]];
    setBusy(item.id);
    try {
      const res = await checklistApi.reorder(machineId, next.map(i => i.id));
      setItems(Array.isArray(res) ? res : items);
    } catch (e) {
      message.error(errorMessage(e, 'Unable to reorder the checkpoints.'));
    } finally {
      setBusy(undefined);
    }
  }

  async function toggleActive(item: ChecklistItem, isActive: boolean) {
    if (!machineId) return;
    setBusy(item.id);
    try {
      const saved = await checklistApi.updateItem(machineId, item.id, { isActive });
      setItems(prev => prev.map(i => (i.id === item.id ? { ...i, ...saved } : i)));
      onChanged();
    } catch (e) {
      message.error(errorMessage(e, 'Unable to update the checkpoint.'));
    } finally {
      setBusy(undefined);
    }
  }

  async function remove(item: ChecklistItem) {
    if (!machineId) return;
    setBusy(item.id);
    try {
      await checklistApi.removeItem(machineId, item.id);
      setItems(prev => prev.filter(i => i.id !== item.id));
      message.success('Checkpoint deleted. Past inspections keep its text.');
      onChanged();
    } catch (e) {
      message.error(errorMessage(e, 'Unable to delete the checkpoint.'));
    } finally {
      setBusy(undefined);
    }
  }

  const columns: ColumnsType<ChecklistItem> = [
    { title: 'Order', key: 'order', width: 110, render: (_, r) => {
      const group = sorted.filter(i => i.frequency === r.frequency);
      const idx = group.findIndex(i => i.id === r.id);
      return (
        <Space size={4}>
          <strong style={{ minWidth: 20, display: 'inline-block' }}>{idx + 1}</strong>
          <Tooltip title="Move up"><Button size="small" type="text" icon={<ArrowUpOutlined />} aria-label="Move up"
            disabled={!canManage || idx === 0 || Boolean(busy)} onClick={() => move(r, -1)} /></Tooltip>
          <Tooltip title="Move down"><Button size="small" type="text" icon={<ArrowDownOutlined />} aria-label="Move down"
            disabled={!canManage || idx === group.length - 1 || Boolean(busy)} onClick={() => move(r, 1)} /></Tooltip>
        </Space>
      );
    } },
    { title: 'Checkpoint', key: 'title', render: (_, r) => (
      <div style={{ minWidth: 200, opacity: r.isActive ? 1 : 0.55 }}>
        <strong>{r.checkPointTitle}</strong>
        {r.isCritical && <Tag color="error" style={{ marginInlineStart: 6 }}>Critical</Tag>}
        {r.inspectionMethodOrStandard && <small>{r.inspectionMethodOrStandard}</small>}
      </div>
    ) },
    { title: 'Frequency', dataIndex: 'frequency', width: 120, render: (v: Frequency) => <Tag style={{ margin: 0 }}>{FREQUENCY_LABEL[v]}</Tag> },
    { title: 'Active', dataIndex: 'isActive', width: 90, render: (v: boolean, r) => (
      <Switch size="small" checked={v} disabled={!canManage || busy === r.id} onChange={c => toggleActive(r, c)} aria-label={`Active: ${r.checkPointTitle}`} />
    ) },
    { title: 'Actions', key: 'actions', width: 110, align: 'right', render: (_, r) => (
      <Space size={4}>
        <Tooltip title="Edit"><Button size="small" icon={<EditOutlined />} aria-label="Edit" disabled={!canManage} onClick={() => setEditing(r)} /></Tooltip>
        <Popconfirm title="Delete this checkpoint?" description="Past inspections keep its text." okText="Delete" okButtonProps={{ danger: true }}
          onConfirm={() => remove(r)} disabled={!canManage}>
          <Tooltip title="Delete"><Button size="small" danger icon={<DeleteOutlined />} aria-label="Delete" disabled={!canManage} loading={busy === r.id} /></Tooltip>
        </Popconfirm>
      </Space>
    ) },
  ];

  return (
    <div className="mc-setup">
      <aside className="mc-surface mc-pad" aria-label="Machines" style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span className="mc-label">Division{locked && <> · <LockOutlined /> Single-Division Lock</>}</span>
          <Select aria-label="Division" value={divisionId} disabled={locked} allowClear={!locked} placeholder="All divisions"
            options={divisionOptions} onChange={v => onDivisionChange(v)} />
        </label>
        <label style={{ display: 'grid', gap: 6 }}>
          <span className="mc-label">Department</span>
          <Select aria-label="Department" value={departmentId ?? ''} onChange={v => onDepartmentChange(v || undefined)}
            options={[{ value: '', label: ALL_DEPARTMENTS }, ...departmentOptions]} showSearch optionFilterProp="label"
            disabled={!departmentOptions.length} />
        </label>
        <Input allowClear prefix={<SearchOutlined />} placeholder="Search machine code or name" value={search}
          onChange={e => setSearch(e.target.value)} aria-label="Search machines" />
        <div className="mc-machine-list" role="list">
          {!list.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No machines" /> : list.map(m => (
            <button key={m.id} type="button" role="listitem" className="mc-machine" aria-pressed={m.id === machineId} onClick={() => setMachineId(m.id)}>
              <span style={{ minWidth: 0 }}>
                <strong style={{ display: 'block' }}>{m.machineCode || m.name}</strong>
                <small style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.name}</small>
              </span>
              <Tooltip title={`Daily ${m.checkpoints.daily} · Weekly ${m.checkpoints.weekly} · Monthly ${m.checkpoints.monthly}`}>
                <span className="mc-count" style={{ color: m.checkpoints.total ? t.colorText : t.colorTextTertiary }}>{m.checkpoints.total}</span>
              </Tooltip>
            </button>
          ))}
        </div>
      </aside>

      <section className="mc-surface" aria-label="Checklist">
        <header className="mc-sheet-head">
          <UnorderedListOutlined />
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2>{machine ? `${machineLabel(machine)} Checklist` : 'Machine Checklist Setup'}</h2>
            <small>{machine ? `${machine.divisionName ?? ''} · ${items.length} checkpoint${items.length === 1 ? '' : 's'}` : 'Select a machine to add, reorder, edit or delete its checkpoints'}</small>
          </div>
        </header>
        <div className="mc-pad" style={{ display: 'grid', gap: 16 }}>
          {!machine ? <Empty description="Select a machine from the list." /> : <>
            <div className="mc-between">
              <PillSwitch label="Frequency filter" value={filter} onChange={setFilter} options={[
                { value: 'ALL', label: `All ${items.length}` },
                ...FREQUENCIES.map(f => ({ value: f as FrequencyFilter, label: `${FREQUENCY_LABEL[f]} ${countOf(f)}` })),
              ]} />
              <Space wrap>
                <Button icon={<CopyOutlined />} disabled={!canManage} onClick={() => setCopying(true)}>Copy Checklist From Another Machine</Button>
                <Button type="primary" icon={<PlusOutlined />} disabled={!canManage} onClick={() => setEditing('new')}>Add Checkpoint</Button>
              </Space>
            </div>
            {!canManage && <Alert type="info" showIcon message="You can view checklists. Editing needs the PM manage permission." />}
            {loading && !items.length ? <InlineLoading text="Loading checkpoints…" /> : !shown.length ? (
              <Callout icon={<UnorderedListOutlined />}
                title={`No ${filter === 'ALL' ? '' : `${FREQUENCY_LABEL[filter].toLowerCase()} `}checkpoints configured for ${machineLabel(machine)} yet`}
                text="Add the inspection points technicians tick for this machine, or copy them from a similar machine."
                action={canManage && (
                  <Space wrap style={{ justifyContent: 'center' }}>
                    <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>Add Checkpoint</Button>
                    <Button icon={<CopyOutlined />} onClick={() => setCopying(true)}>Copy Checklist From Another Machine</Button>
                  </Space>
                )} />
            ) : (
              <Table<ChecklistItem> className="mc-table" rowKey="id" size="middle" columns={columns} dataSource={shown}
                pagination={false} scroll={{ x: 760 }} />
            )}
          </>}
        </div>
      </section>

      {machine && editing && (
        <CheckpointSheet machine={machine} item={editing === 'new' ? undefined : editing} defaultFrequency={filter === 'ALL' ? 'DAILY' : filter}
          onClose={() => setEditing(undefined)}
          onSaved={() => { setEditing(undefined); void load(); onChanged(); }} />
      )}
      {machine && copying && (
        <CopySheet machine={machine} machines={machines} onClose={() => setCopying(false)}
          onCopied={() => { setCopying(false); void load(); onChanged(); }} />
      )}
    </div>
  );
}

/** Add / edit one checkpoint inside the 11px matte Engineering Sheet frame. */
function CheckpointSheet({ machine, item, defaultFrequency, onClose, onSaved }: {
  machine: ChecklistMachine; item?: ChecklistItem; defaultFrequency: Frequency; onClose: () => void; onSaved: () => void;
}) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const frequency: Frequency = Form.useWatch('frequency', form) ?? item?.frequency ?? defaultFrequency;

  async function submit() {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    setSaving(true);
    try {
      const body = {
        checkPointTitle: values.checkPointTitle.trim(),
        inspectionMethodOrStandard: values.inspectionMethodOrStandard?.trim() || (item ? null : undefined),
        frequency: values.frequency,
        isCritical: Boolean(values.isCritical),
        isActive: Boolean(values.isActive),
      } as Partial<ChecklistItem>;
      if (item) await checklistApi.updateItem(machine.id, item.id, body);
      else await checklistApi.createItem(machine.id, body);
      message.success(item ? 'Checkpoint updated.' : 'Checkpoint added.');
      onSaved();
    } catch (e) {
      message.error(errorMessage(e, 'Unable to save the checkpoint.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <EngineeringSheetModal open onCancel={onClose} width={620} height={560}
      minimizedTitle={item ? 'Edit Checkpoint' : 'Add Checkpoint'}
      title={<SheetTitle eyebrow={`Machine Checklist · ${machineLabel(machine)}`} title={item ? 'Edit Checkpoint' : 'Add Checkpoint'} icon={<UnorderedListOutlined />} />}
      footer={<Space><SheetCancelButton /><Button type="primary" loading={saving} onClick={submit} style={{ fontWeight: 700 }}>{item ? 'Save Changes' : 'Add Checkpoint'}</Button></Space>}>
      <Form form={form} layout="vertical" requiredMark={false} style={{ padding: '8px 12px' }}
        initialValues={{
          checkPointTitle: item?.checkPointTitle ?? '', inspectionMethodOrStandard: item?.inspectionMethodOrStandard ?? '',
          frequency: item?.frequency ?? defaultFrequency, isCritical: item?.isCritical ?? false, isActive: item?.isActive ?? true,
        }}>
        <Form.Item name="checkPointTitle" label="Checkpoint Title"
          rules={[{ required: true, whitespace: true, message: 'Enter what to inspect.' }, { max: 255 }]}>
          <Input placeholder="e.g. Swagging die lubrication level" maxLength={255} autoFocus />
        </Form.Item>
        <Form.Item name="inspectionMethodOrStandard" label="Inspection Method / Standard" rules={[{ max: 1000 }]}>
          <Input.TextArea rows={3} maxLength={1000} placeholder="e.g. Visual check: oil between MIN and MAX marks" />
        </Form.Item>
        <Form.Item name="frequency" label="Frequency">
          <PillSwitch label="Frequency" value={frequency} onChange={v => form.setFieldValue('frequency', v)}
            options={FREQUENCIES.map(f => ({ value: f, label: FREQUENCY_LABEL[f] }))} />
        </Form.Item>
        <Space size={32} wrap>
          <Form.Item name="isCritical" label="Critical Checkpoint" valuePropName="checked" tooltip="A failure here stops the machine until repaired.">
            <Switch />
          </Form.Item>
          <Form.Item name="isActive" label="Active" valuePropName="checked" tooltip="Inactive checkpoints are hidden from new inspections.">
            <Switch />
          </Form.Item>
        </Space>
        {item && item.frequency !== frequency && (
          <small style={{ color: t.colorWarning }}>Moving to {FREQUENCY_LABEL[frequency]} places this checkpoint at the end of that list.</small>
        )}
      </Form>
    </EngineeringSheetModal>
  );
}

/** Copies the active checkpoints of a similar machine. */
function CopySheet({ machine, machines, onClose, onCopied }: {
  machine: ChecklistMachine; machines: ChecklistMachine[]; onClose: () => void; onCopied: () => void;
}) {
  const { message } = App.useApp();
  const [sourceId, setSourceId] = useState<string>();
  const [frequencies, setFrequencies] = useState<Frequency[]>([...FREQUENCIES]);
  const [replace, setReplace] = useState(false);
  const [saving, setSaving] = useState(false);
  const sources = machines.filter(m => m.id !== machine.id && m.companyId === machine.companyId && m.checkpoints.total > 0)
    .sort((a, b) => Number(b.divisionId === machine.divisionId) - Number(a.divisionId === machine.divisionId));
  const source = sources.find(s => s.id === sourceId);
  const copyCount = source ? frequencies.reduce((n, f) => n + source.checkpoints[f.toLowerCase() as 'daily' | 'weekly' | 'monthly'], 0) : 0;

  async function copy() {
    if (!sourceId || !copyCount) return;
    setSaving(true);
    try {
      const res = await checklistApi.copyFrom(machine.id, sourceId, { replace, frequencies });
      message.success(`${res?.copied ?? copyCount} checkpoint${(res?.copied ?? copyCount) === 1 ? '' : 's'} copied.`);
      onCopied();
    } catch (e) {
      message.error(errorMessage(e, 'Unable to copy the checklist.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <EngineeringSheetModal open onCancel={onClose} width={620} height={520} minimizedTitle="Copy Checklist"
      title={<SheetTitle eyebrow={`Copy Into · ${machineLabel(machine)}`} title="Copy Checklist From Another Machine" icon={<CopyOutlined />} />}
      footer={<Space><SheetCancelButton /><Button type="primary" loading={saving} disabled={!copyCount} onClick={copy} style={{ fontWeight: 700 }}>
        Copy {copyCount || ''} Checkpoint{copyCount === 1 ? '' : 's'}</Button></Space>}>
      <div style={{ display: 'grid', gap: 20, padding: '8px 12px' }}>
        <label style={{ display: 'grid', gap: 6 }}>
          <span className="mc-label">Copy From</span>
          <Select showSearch optionFilterProp="label" placeholder="Select a machine with a checklist" value={sourceId} onChange={setSourceId}
            notFoundContent="No other machine has checkpoints yet" aria-label="Copy from machine"
            options={sources.map(m => ({ value: m.id, label: `${machineLabel(m)} · ${m.checkpoints.total} checkpoints${m.divisionId === machine.divisionId ? '' : ` · ${m.divisionName ?? ''}`}` }))} />
        </label>
        <div style={{ display: 'grid', gap: 6 }}>
          <span className="mc-label">Frequencies</span>
          <Checkbox.Group value={frequencies} onChange={v => setFrequencies(v as Frequency[])}
            options={FREQUENCIES.map(f => ({ value: f, label: `${FREQUENCY_LABEL[f]}${source ? ` (${source.checkpoints[f.toLowerCase() as 'daily' | 'weekly' | 'monthly']})` : ''}` }))} />
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Switch checked={replace} onChange={setReplace} aria-label="Replace existing checkpoints" />
          <span>Replace this machine's existing checkpoints for these frequencies (otherwise they are added at the end)</span>
        </label>
        {replace && <Alert type="warning" showIcon message="Existing checkpoints of the chosen frequencies will be deleted. Past inspections keep their text." />}
      </div>
    </EngineeringSheetModal>
  );
}
