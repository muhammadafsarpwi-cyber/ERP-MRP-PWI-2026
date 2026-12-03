import React, { useCallback, useEffect, useState } from 'react';
import { Alert, App as AntApp, Button, Card, DatePicker, Descriptions, Dropdown, Form, Input, InputNumber, Modal, Popconfirm, Select, Space, Table, Tag, Typography, theme } from 'antd';
import { ReloadOutlined, CalendarOutlined, ThunderboltOutlined, CheckCircleOutlined, StopOutlined, ToolOutlined, MoreOutlined, WarningOutlined, ClearOutlined, SearchOutlined, FlagOutlined } from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { askReason } from '../../utils/askReason';
import apiService from '../../services/api';
import { EmptyState, LoadingState } from '../../components/shared';
import FilterToolbarLead from '../../components/shared/FilterToolbarLead';
import CardSelectDropdown from '../../components/dashboard/CardSelectDropdown';
import { usePermission } from '../../hooks/usePermission';
import { useHeaderActions } from '../../components/layout/headerActionsStore';
import { panelCard, shadowSm } from './maintTheme';
import { errorText, label } from './jobCards.types';
import './maintTheme.css';

const PM_BASE = '/master-data/maintenance/pm';
type PmSchedule = Record<string, any>;
type PmPlan = Record<string, any>;

const rowsOf = (r: any): any[] => r?.data?.data || r?.data || r || [];

const statusColor = (status: string) => {
  switch (status) {
    case 'SCHEDULED': return 'blue';
    case 'DUE': return 'orange';
    case 'OVERDUE': return 'red';
    case 'COMPLETED': return 'green';
    case 'SKIPPED': return 'default';
    case 'CANCELLED': return 'red';
    default: return 'default';
  }
};

export const PmSchedules: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const { can, isAdmin } = usePermission();
  const [alarms, setAlarms] = useState<any[]>([]);
  const [editTarget, setEditTarget] = useState<PmSchedule | null>(null);
  const [editDate, setEditDate] = useState<Dayjs | null>(null);
  const [editReason, setEditReason] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [schedules, setSchedules] = useState<PmSchedule[]>([]);
  const [plans, setPlans] = useState<PmPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [generateOpen, setGenerateOpen] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');
  const [generating, setGenerating] = useState(false);
  const [filterPlanId, setFilterPlanId] = useState<string | undefined>(undefined);
  const [filterStatus, setFilterStatus] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);

  const loadSchedules = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await apiService.get<any[]>(PM_BASE + '/schedules');
      setSchedules(rowsOf(result));
    } catch (e) { setError(errorText(e)); }
    finally { setLoading(false); }
  }, []);

  const loadPlans = useCallback(async () => {
    try {
      const result = await apiService.get<any[]>(PM_BASE + '/plans');
      setPlans(rowsOf(result));
    } catch { /* ignore */ }
  }, []);

  const loadAlarms = useCallback(async () => {
    try {
      const result = await apiService.get<any[]>(PM_BASE + '/component-life-alarms');
      setAlarms(rowsOf(result));
    } catch { setAlarms([]); }
  }, []);

  useEffect(() => { loadSchedules(); loadPlans(); loadAlarms(); }, [loadSchedules, loadPlans, loadAlarms]);

  /** POST that retries once with an Administrator override reason when the machine already has an active job card. */
  const postWithOverride = async (url: string, successText: (res: any) => string) => {
    try {
      const res: any = await apiService.post<any>(url, {});
      message.success(successText(res));
      return true;
    } catch (e: any) {
      const data = e?.response?.data || {};
      const msg = Array.isArray(data.message) ? data.message.join(', ') : String(data.message || '');
      if (data.code === 'ACTIVE_JOB_CARD_EXISTS' && isAdmin) {
        const reason = await askReason({
          title: 'Open a second active job card?',
          warning: msg,
          description: 'As an Administrator you can still raise this job card. Your reason is recorded in the activity log.',
          okText: 'Raise with Override',
        });
        if (!reason) return false;
        try {
          const res: any = await apiService.post<any>(url, { adminReason: reason });
          message.success(successText(res));
          return true;
        } catch (e2) { message.error(errorText(e2)); return false; }
      }
      message.error(msg || errorText(e));
      return false;
    }
  };

  const raiseScheduleJobCard = async (r: PmSchedule) => {
    const ok = await postWithOverride(`${PM_BASE}/schedules/${r.id}/raise-job-card`, (res) => `Job card ${res?.jobCardNo || res?.data?.jobCardNo || ''} raised. Closing it completes this schedule and moves the next due date forward.`);
    if (ok) loadSchedules();
  };

  const raiseComponentPm = async (a: any) => {
    const ok = await postWithOverride(`${PM_BASE}/component-life/${a.id}/raise-job-card`, (res) => `Preventive maintenance job card ${res?.jobCardNo || res?.data?.jobCardNo || ''} raised.`);
    if (ok) loadAlarms();
  };

  const cancelSchedule = async (r: PmSchedule) => {
    const reason = await askReason({
      title: 'Cancel this PM schedule?',
      warning: `${r.pmPlan?.planCode || 'PM plan'} due ${r.scheduledDate}`,
      description: 'The schedule stays on record as Cancelled. Your reason is recorded in the activity log.',
      okText: 'Cancel Schedule',
      danger: true,
    });
    if (!reason) return;
    try {
      await apiService.post(`${PM_BASE}/schedules/${r.id}/cancel`, { reason });
      message.success('PM schedule cancelled');
      loadSchedules();
    } catch (e) { message.error(errorText(e)); }
  };

  const reopenSchedule = async (r: PmSchedule) => {
    const reason = await askReason({
      title: 'Reopen this PM schedule?',
      warning: `${r.pmPlan?.planCode || 'PM plan'} due ${r.scheduledDate} is ${label(r.status)}.`,
      description: 'The schedule returns to Scheduled. Your reason is recorded in the activity log.',
      okText: 'Reopen',
    });
    if (!reason) return;
    try {
      await apiService.post(`${PM_BASE}/schedules/${r.id}/reopen`, { reason });
      message.success('PM schedule reopened');
      loadSchedules();
    } catch (e) { message.error(errorText(e)); }
  };

  const deleteSchedule = async (r: PmSchedule) => {
    const reason = await askReason({
      title: 'Delete this PM schedule?',
      warning: `${r.pmPlan?.planCode || 'PM plan'} due ${r.scheduledDate} moves to the Recycle Bin.`,
      description: r.generatedJobCardId || r.status === 'COMPLETED'
        ? 'This schedule is maintenance history. Only an Administrator can delete it. Your reason is recorded in the activity log.'
        : 'Your reason is recorded in the activity log.',
      okText: 'Delete',
      danger: true,
    });
    if (!reason) return;
    try {
      await apiService.delete(`${PM_BASE}/schedules/${r.id}?reason=${encodeURIComponent(reason)}`);
      message.success('PM schedule moved to the Recycle Bin');
      loadSchedules();
    } catch (e) { message.error(errorText(e)); }
  };

  const openEdit = (r: PmSchedule) => {
    setEditTarget(r);
    setEditDate(r.scheduledDate ? dayjs(r.scheduledDate) : null);
    setEditReason('');
  };

  const saveEdit = async () => {
    if (!editTarget || !editDate) return;
    if (editReason.trim().length < 5) { message.error('Enter a reason of at least 5 characters.'); return; }
    setEditSaving(true);
    try {
      await apiService.put(`${PM_BASE}/schedules/${editTarget.id}`, { scheduledDate: editDate.format('YYYY-MM-DD'), reason: editReason.trim() });
      message.success('PM schedule rescheduled');
      setEditTarget(null);
      loadSchedules();
    } catch (e) { message.error(errorText(e)); }
    finally { setEditSaving(false); }
  };

  const generateSchedules = async (values: { monthsAhead: number }) => {
    if (!selectedPlanId) { message.error('Select a PM plan first'); return; }
    setGenerating(true);
    try {
      await apiService.post(`${PM_BASE}/plans/${selectedPlanId}/generate-schedules`, { monthsAhead: values.monthsAhead });
      message.success('PM schedules generated successfully');
      setGenerateOpen(false);
      loadSchedules();
    } catch (e) { message.error(errorText(e)); }
    finally { setGenerating(false); }
  };

  const filtered = schedules.filter(s => {
    if (filterPlanId && s.pmPlanId !== filterPlanId) return false;
    if (filterStatus && s.status !== filterStatus) return false;
    const q = search.trim().toLowerCase();
    if (q) {
      const hay = [
        s.pmPlan?.planCode, s.pmPlan?.planName, s.machine?.machineCode, s.machine?.name,
        s.status, label(s.status || ''), s.generatedJobCard?.jobCardNo,
      ].filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => {
    const aDone = a.status === 'COMPLETED' || a.status === 'SKIPPED' || a.status === 'CANCELLED';
    const bDone = b.status === 'COMPLETED' || b.status === 'SKIPPED' || b.status === 'CANCELLED';
    if (aDone !== bDone) return aDone ? 1 : -1;
    return new Date(a.scheduledDate).getTime() - new Date(b.scheduledDate).getTime();
  });

  const hasActiveFilter = !!(filterPlanId || filterStatus);
  const filterChips = [
    ...(filterPlanId ? [{
      key: 'plan',
      label: 'Plan',
      value: (() => { const p = plans.find(x => x.id === filterPlanId); return p ? p.planCode : filterPlanId; })(),
    }] : []),
    ...(filterStatus ? [{ key: 'status', label: 'Status', value: label(filterStatus) }] : []),
  ];
  const removeFilterChip = (key: string) => {
    if (key === 'plan') setFilterPlanId(undefined);
    if (key === 'status') setFilterStatus(undefined);
  };
  const clearAllFilters = () => { setFilterPlanId(undefined); setFilterStatus(undefined); setSearch(''); };
  const openGenerate = () => { setSelectedPlanId(''); setGenerateOpen(true); };

  const completeSchedule = async (scheduleId: string) => {
    try {
      await apiService.post(`${PM_BASE}/schedules/${scheduleId}/complete`);
      message.success('Schedule marked as completed');
      loadSchedules();
    } catch (e) { message.error(errorText(e)); }
  };

  const skipSchedule = async (scheduleId: string) => {
    try {
      await apiService.post(`${PM_BASE}/schedules/${scheduleId}/skip`);
      message.success('Schedule skipped');
      loadSchedules();
    } catch (e) { message.error(errorText(e)); }
  };

  const canManage = can('maintenance.pm.manage');

  const { setHeaderActions, clearHeaderActions } = useHeaderActions.getState();
  useEffect(() => {
    setHeaderActions([
      ...(canManage
        ? [{
            key: 'generate',
            node: (
              <Button type="primary" icon={<ThunderboltOutlined />} onClick={openGenerate}>
                Generate Schedules
              </Button>
            ),
          }]
        : []),
      { key: 'refresh', node: (<Button icon={<ReloadOutlined />} onClick={loadSchedules} loading={loading}>Refresh</Button>) },
    ]);
    return () => clearHeaderActions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setHeaderActions, clearHeaderActions, canManage, loading, loadSchedules]);

  const columns = [
    {
      title: 'Plan',
      render: (_: any, r: PmSchedule) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{r.pmPlan?.planCode || r.pmPlanId}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.pmPlan?.planName || ''}</Typography.Text>
        </Space>
      ),
    },
    {
      title: 'Machine',
      render: (_: any, r: PmSchedule) => r.machine ? `${r.machine.machineCode || ''} ${r.machine.name || ''}`.trim() || '—' : '—',
    },
    { title: 'Scheduled Date', dataIndex: 'scheduledDate', render: (v: string) => v ? new Date(v).toLocaleDateString() : '—' },
    {
      title: 'Status',
      dataIndex: 'status',
      render: (v: string) => <Tag color={statusColor(v)}>{label(v)}</Tag>,
    },
    {
      title: 'Job Card',
      render: (_: any, r: PmSchedule) => r.generatedJobCard
        ? (
          <Space direction="vertical" size={0}>
            <a href={`/maintenance/job-cards/${r.generatedJobCardId}`}>{r.generatedJobCard.jobCardNo || 'View'}</a>
            {r.generatedJobCard.currentStatus && <Typography.Text type="secondary" style={{ fontSize: 11 }}>{label(r.generatedJobCard.currentStatus)}</Typography.Text>}
          </Space>
        )
        : '—',
    },
    {
      title: 'Completed At',
      dataIndex: 'completedAt',
      render: (v: string) => v ? new Date(v).toLocaleString() : '—',
    },
    ...(canManage ? [{
      title: 'Actions',
      render: (_: any, r: PmSchedule) => {
        const done = r.status === 'COMPLETED' || r.status === 'SKIPPED' || r.status === 'CANCELLED';
        const cardOpen = !!r.generatedJobCard && !['CLOSED', 'APPROVED', 'CANCELLED', 'REJECTED'].includes(r.generatedJobCard.currentStatus);
        const menu = [
          ...(!done ? [{ key: 'cancel', label: 'Cancel Schedule', onClick: () => cancelSchedule(r) }] : []),
          ...(isAdmin ? [
            { key: 'edit', label: 'Edit Date (Administrator)', onClick: () => openEdit(r) },
            ...(done ? [{ key: 'reopen', label: 'Reopen (Administrator)', onClick: () => reopenSchedule(r) }] : []),
          ] : []),
          { key: 'delete', label: 'Delete', danger: true, onClick: () => deleteSchedule(r) },
        ];
        return (
          <Space wrap size={4}>
            {done ? <Tag color={statusColor(r.status)}>{label(r.status)}</Tag> : (
              <>
                {!cardOpen && (
                  <Button size="small" icon={<ToolOutlined />} onClick={() => raiseScheduleJobCard(r)}>Raise Job Card</Button>
                )}
                <Popconfirm title="Mark this schedule as completed?" description="The plan's next due date moves forward from today." onConfirm={() => completeSchedule(r.id)} okText="Complete" cancelText="Cancel">
                  <Button size="small" type="primary" icon={<CheckCircleOutlined />}>Complete</Button>
                </Popconfirm>
                <Popconfirm title="Skip this schedule?" onConfirm={() => skipSchedule(r.id)} okText="Skip" cancelText="Cancel">
                  <Button size="small" danger icon={<StopOutlined />}>Skip</Button>
                </Popconfirm>
              </>
            )}
            <Dropdown menu={{ items: menu }} trigger={['click']}>
              <Button size="small" icon={<MoreOutlined />} aria-label="More actions" />
            </Dropdown>
          </Space>
        );
      },
    }] : []),
  ];

  const alarmColumns = [
    {
      title: 'Machine',
      render: (_: any, a: any) => a.machine?.machineCode || '—',
    },
    {
      title: 'Component',
      render: (_: any, a: any) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{a.component?.componentName || a.component?.componentCode || '—'}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>{a.component?.componentCode || ''}{a.installedToolCode ? ` · ${a.installedToolCode}` : ''}</Typography.Text>
        </Space>
      ),
    },
    {
      title: 'Life Used',
      render: (_: any, a: any) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{a.lifeProgressPct ?? 0}%</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {Number(a.usedByInstalled || 0).toLocaleString()} / {Number(a.component?.expectedLifeQuantity || 0).toLocaleString()} {a.lifeUnit || 'PCS'}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: 'Alarm',
      render: (_: any, a: any) => a.alarmLevel === 'CRITICAL'
        ? <Tag color="error">Life Reached - Replace Component</Tag>
        : <Tag color="warning">Due Soon</Tag>,
    },
    {
      title: 'PM Job Card',
      render: (_: any, a: any) => {
        const open = a.pmJobCardId && !['CLOSED', 'APPROVED', 'CANCELLED', 'REJECTED'].includes(a.pmJobCardStatus);
        if (a.pmJobCardNo) return <Space direction="vertical" size={0}><span>{a.pmJobCardNo}</span><Typography.Text type="secondary" style={{ fontSize: 11 }}>{label(a.pmJobCardStatus || '')}</Typography.Text></Space>;
        if (!canManage || open) return '—';
        return <Button size="small" type="primary" icon={<ToolOutlined />} onClick={() => raiseComponentPm(a)}>Raise PM Job Card</Button>;
      },
    },
  ];

  return (
    <div className="maint-table-scroll" style={{ width: '100%' }}>
      <Card style={{ ...panelCard, marginBottom: 12, boxShadow: shadowSm }}>
        {/* Search first, then Filters / Close Filters (N) toggle, active chips and Clear all */}
        <FilterToolbarLead
          search={{ value: search, onChange: setSearch, placeholder: 'Search plans, machines, status...', width: 320 }}
          toggle={{ open: showFilters, onToggle: () => setShowFilters(v => !v), count: filterChips.length }}
          chips={filterChips}
          onRemoveChip={removeFilterChip}
          onClearAll={clearAllFilters}
          showClearAll={hasActiveFilter || !!search}
        />
        {showFilters && (
          <div
            style={{
              marginTop: 12,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
              paddingTop: 12,
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 10,
                alignItems: 'stretch',
              }}
            >
              <CardSelectDropdown
                label="PM Plan"
                title="Select PM Plan"
                allLabel="All PM Plans"
                icon={<CalendarOutlined />}
                options={plans.map(p => ({ id: p.id, name: `${p.planCode} - ${p.planName}` }))}
                activeId={filterPlanId}
                onSelect={v => setFilterPlanId(v || undefined)}
                badgeBg={token.colorInfoBg}
                badgeColor={token.colorInfoText}
              />
              <CardSelectDropdown
                label="Status"
                title="Select Status"
                allLabel="All Statuses"
                icon={<FlagOutlined />}
                options={['SCHEDULED', 'DUE', 'OVERDUE', 'COMPLETED', 'SKIPPED', 'CANCELLED'].map(s => ({ id: s, name: label(s) }))}
                activeId={filterStatus}
                onSelect={v => setFilterStatus(v || undefined)}
                badgeBg={token.colorSuccessBg}
                badgeColor={token.colorSuccessText}
              />
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                paddingTop: 10,
                marginTop: 10,
                borderTop: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Button
                icon={<ClearOutlined />}
                onClick={clearAllFilters}
                disabled={!hasActiveFilter && !search}
                style={{ borderRadius: 8 }}
              >
                Clear Filters
              </Button>
              <Button
                type="primary"
                icon={<SearchOutlined />}
                onClick={() => setShowFilters(false)}
                style={{
                  fontWeight: 600,
                  borderRadius: 8,
                  minWidth: 130,
                  background: token.colorSuccess,
                  borderColor: token.colorSuccess,
                  color: token.colorTextLightSolid,
                }}
              >
                Apply Filters
              </Button>
            </div>
          </div>
        )}
      </Card>

      {alarms.length > 0 && (
        <Card
          style={{ ...panelCard, marginBottom: 12, boxShadow: shadowSm }}
          styles={{ body: { padding: 0 } }}
          title={<Space><WarningOutlined style={{ color: 'var(--theme-danger, #dc2626)' }} />Component Life Alarms ({alarms.length})</Space>}
          extra={<Typography.Text type="secondary" style={{ fontSize: 12 }}>Due Soon from 85%, Life Reached at 100%</Typography.Text>}
        >
          <Table rowKey="id" size="small" columns={alarmColumns} dataSource={alarms} pagination={alarms.length > 10 ? { pageSize: 10, size: 'small' } : false} scroll={{ x: 760 }} />
        </Card>
      )}

      {error && <Alert type="error" showIcon message="Unable to load schedules" description={error} style={{ marginBottom: 16, borderRadius: 6 }} />}
      {loading ? <LoadingState /> : filtered.length === 0 ? (
        <Card style={{ ...panelCard }}><EmptyState title="No PM schedules" description="Generate schedules from a PM plan." /></Card>
      ) : (
        <Card style={{ ...panelCard, boxShadow: shadowSm }} styles={{ body: { padding: 0 } }}>
          <Table rowKey="id" columns={columns} dataSource={filtered} pagination={{ pageSize: 50, showSizeChanger: true }} scroll={{ x: 900 }} />
        </Card>
      )}

      <Modal
        title="Edit PM Schedule Date"
        open={!!editTarget}
        width="min(440px, calc(100vw - 24px))"
        okText="Save"
        cancelText="Cancel"
        confirmLoading={editSaving}
        okButtonProps={{ disabled: !editDate || editReason.trim().length < 5 }}
        onOk={saveEdit}
        onCancel={() => setEditTarget(null)}
        destroyOnHidden
      >
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} message="Administrator action" description="The new date and your reason are recorded in the activity log." />
        <Form layout="vertical">
          <Form.Item label="Scheduled Date" required>
            <DatePicker value={editDate} onChange={(d) => setEditDate(d)} style={{ width: '100%' }} format="DD MMM YYYY" />
          </Form.Item>
          <Form.Item label="Reason" required help="At least 5 characters">
            <Input.TextArea rows={3} value={editReason} onChange={(e) => setEditReason(e.target.value)} maxLength={500} placeholder="Why is this schedule being moved?" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={<Space><CalendarOutlined />Generate PM Schedules</Space>}
        open={generateOpen}
        destroyOnHidden
        confirmLoading={generating}
        onCancel={() => setGenerateOpen(false)}
        onOk={() => {
          const form = document.querySelector('#generate-schedule-form') as HTMLFormElement;
          if (form) form.requestSubmit();
        }}
      >
        <Form id="generate-schedule-form" layout="vertical" onFinish={generateSchedules}>
          <Form.Item label="PM Plan" required>
            <Select
              showSearch
              optionFilterProp="label"
              placeholder="Select a PM plan"
              value={selectedPlanId || undefined}
              onChange={(v) => setSelectedPlanId(v)}
              options={plans.map(p => ({ value: p.id, label: `${p.planCode} - ${p.planName}` }))}
            />
          </Form.Item>
          <Form.Item name="monthsAhead" label="Months Ahead" initialValue={3} rules={[{ required: true, message: 'Enter number of months' }]}>
            <InputNumber min={1} max={24} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
        {selectedPlanId && (() => {
          const plan = plans.find(p => p.id === selectedPlanId);
          return plan ? (
            <Descriptions column={2} size="small" bordered style={{ marginTop: 16 }}>
              <Descriptions.Item label="Machine">{plan.machine?.name || plan.machineId}</Descriptions.Item>
              <Descriptions.Item label="Frequency">{plan.frequencyValue}x {label(plan.frequencyType)}</Descriptions.Item>
              <Descriptions.Item label="Start Date">{plan.startDate || 'Not set'}</Descriptions.Item>
              <Descriptions.Item label="Team">{plan.assignedTeam?.name || '—'}</Descriptions.Item>
            </Descriptions>
          ) : null;
        })()}
      </Modal>
    </div>
  );
};

export default PmSchedules;
