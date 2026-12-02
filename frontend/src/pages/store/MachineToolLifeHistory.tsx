import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App,
  Button,
  Card,
  Col,
  DatePicker,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SearchOutlined,
  StopOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import StoreFilterBar, { resolveStoreDateRange, type StoreDatePreset } from './components/StoreFilterBar';
import ArAdminActions, { MIN_AR_REASON_LENGTH } from '../../components/sales/ArAdminActions';
import { usePermission } from '../../hooks/usePermission';
import type { ColumnsType } from 'antd/es/table';
import dayjs, { type Dayjs } from 'dayjs';
import apiService from '../../services/api';
import PageHeader from '../../components/shared/PageHeader';

interface ToolRunRow {
  id: string;
  machineId: string;
  machineCode: string | null;
  machineName: string | null;
  itemId: string | null;
  itemCode: string | null;
  itemName: string | null;
  slotLabel: string | null;
  runNumber: number | null;
  issuedDate: string;
  closedDate: string | null;
  status: 'ACTIVE' | 'STANDBY' | 'CLOSED';
  totalProduction: number;
  productionUom: string | null;
  storeIssueId: string | null;
  storeIssueNumber: string | null;
  closeReason: string | null;
}

interface HistoryResponse {
  data: ToolRunRow[];
  summary: { runs: number; active: number; closed: number; machines: number };
}

const STATUS_COLORS: Record<ToolRunRow['status'], string> = { ACTIVE: 'green', STANDBY: 'gold', CLOSED: 'default' };
const STATUS_LABELS: Record<ToolRunRow['status'], string> = { ACTIVE: 'Active', STANDBY: 'Standby', CLOSED: 'Closed' };

const fmtQty = (n: number) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
const fmtDate = (v?: string | null) => (v ? dayjs(v).format('DD-MMM-YYYY') : '-');

/**
 * Machine Tooling & Belt Life History: every belt, die, bobbin and bearing run
 * per machine + item + position (Run #1, #2, #3...), with the production the
 * machine made while it was fitted. Active runs show the live cumulative total.
 */
const MachineToolLifeHistory: React.FC = () => {
  const [rows, setRows] = useState<ToolRunRow[]>([]);
  const [summary, setSummary] = useState<HistoryResponse['summary']>({ runs: 0, active: 0, closed: 0, machines: 0 });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState<string | undefined>();
  const [machineId, setMachineId] = useState<string | undefined>();
  const [search, setSearch] = useState('');
  const [datePreset, setDatePreset] = useState<StoreDatePreset>('ALL');
  const [customRange, setCustomRange] = useState<[Dayjs, Dayjs] | null>(null);
  const range = useMemo(() => resolveStoreDateRange(datePreset, customRange), [datePreset, customRange]);
  // Every machine seen so far, so the Machine filter keeps its options after filtering.
  const seenMachines = useRef(new Map<string, string>());
  const { isAdmin } = usePermission();
  const { message } = App.useApp();
  const [editRun, setEditRun] = useState<ToolRunRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [editForm] = Form.useForm();

  const openEdit = (r: ToolRunRow) => {
    setEditRun(r);
    editForm.setFieldsValue({
      slotLabel: r.slotLabel || '',
      issuedDate: r.issuedDate ? dayjs(r.issuedDate) : null,
      runNumber: r.runNumber ?? null,
      remarks: '',
      reason: '',
    });
  };

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const params: Record<string, string> = {};
      if (status) params.status = status;
      if (machineId) params.machineId = machineId;
      if (search) params.search = search;
      if (range?.[0]) params.from = range[0].format('YYYY-MM-DD');
      if (range?.[1]) params.to = range[1].format('YYYY-MM-DD');
      const res = await apiService.get<any>('/store/tool-life-history', params);
      const body: HistoryResponse = res?.data && Array.isArray(res.data.data) ? res.data : res;
      setRows(Array.isArray(body?.data) ? body.data : []);
      setSummary(body?.summary || { runs: 0, active: 0, closed: 0, machines: 0 });
    } catch {
      setFailed(true);
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [status, machineId, search, range]);

  useEffect(() => {
    void load();
  }, [load]);

  const machineOptions = useMemo(() => {
    const seen = seenMachines.current;
    rows.forEach((r) => {
      if (!seen.has(r.machineId)) {
        seen.set(r.machineId, [r.machineCode, r.machineName].filter(Boolean).join(' - ') || r.machineId);
      }
    });
    return Array.from(seen, ([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [rows]);

  const columns: ColumnsType<ToolRunRow> = [
    {
      title: 'Machine',
      key: 'machine',
      width: 170,
      render: (_, r) => (
        <div>
          <Typography.Text strong>{r.machineCode || '-'}</Typography.Text>
          {r.machineName && (
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.machineName}</Typography.Text>
            </div>
          )}
        </div>
      ),
      sorter: (a, b) => String(a.machineCode).localeCompare(String(b.machineCode)),
    },
    {
      title: 'Item',
      key: 'item',
      width: 240,
      render: (_, r) => (
        <div>
          <Typography.Text strong>{r.itemCode || '-'}</Typography.Text>
          {r.itemName && (
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.itemName}</Typography.Text>
            </div>
          )}
        </div>
      ),
      sorter: (a, b) => String(a.itemCode).localeCompare(String(b.itemCode)),
    },
    {
      title: 'Position / Slot',
      dataIndex: 'slotLabel',
      key: 'slotLabel',
      width: 140,
      render: (v: string | null) => v || <Typography.Text type="secondary">Whole machine</Typography.Text>,
    },
    {
      title: 'Run #',
      dataIndex: 'runNumber',
      key: 'runNumber',
      width: 80,
      align: 'center',
      render: (v: number | null) => (v ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>Run #{v}</Tag> : '-'),
      sorter: (a, b) => Number(a.runNumber || 0) - Number(b.runNumber || 0),
    },
    {
      title: 'Issued Date',
      dataIndex: 'issuedDate',
      key: 'issuedDate',
      width: 120,
      render: fmtDate,
      sorter: (a, b) => String(a.issuedDate).localeCompare(String(b.issuedDate)),
    },
    {
      title: 'Closed Date',
      dataIndex: 'closedDate',
      key: 'closedDate',
      width: 120,
      render: (v: string | null, r) =>
        v ? (
          <Tooltip title={r.closeReason || undefined}>
            <span>{fmtDate(v)}</span>
          </Tooltip>
        ) : (
          '-'
        ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (v: ToolRunRow['status']) => <Tag color={STATUS_COLORS[v]}>{STATUS_LABELS[v] || v}</Tag>,
    },
    {
      title: 'Total Production Output',
      key: 'totalProduction',
      width: 190,
      align: 'right',
      render: (_, r) => (
        <Tooltip title={r.status === 'CLOSED' ? 'Final lifetime production of this run' : 'Live cumulative production while fitted'}>
          <Typography.Text strong>
            {fmtQty(r.totalProduction)} {r.productionUom || ''}
          </Typography.Text>
        </Tooltip>
      ),
      sorter: (a, b) => a.totalProduction - b.totalProduction,
    },
    {
      title: 'Store Issue Note',
      dataIndex: 'storeIssueNumber',
      key: 'storeIssueNumber',
      width: 170,
      render: (v: string | null) => v || '-',
    },
    ...(isAdmin
      ? [
          {
            title: 'Admin',
            key: 'admin',
            width: 110,
            fixed: 'right' as const,
            render: (_: unknown, r: ToolRunRow) => {
              const label = `${r.itemCode || 'Tool'} ${r.runNumber ? `Run #${r.runNumber}` : ''}`.trim();
              const machine = r.machineCode || 'this machine';
              return (
                <Space size={4}>
                  <Tooltip title="Edit run (Administrator)">
                    <Button size="small" icon={<EditOutlined />} aria-label="Edit run" onClick={() => openEdit(r)} />
                  </Tooltip>
                  <ArAdminActions
                    documentLabel="Machine Tooling Run"
                    code={label}
                    onDone={() => void load()}
                    actions={[
                      r.status === 'CLOSED'
                        ? {
                            key: 'reopen',
                            label: 'Reopen Run',
                            icon: <RollbackOutlined />,
                            title: `Reopen ${label} on ${machine}?`,
                            description:
                              'The run becomes active again and its live production accumulation resumes. No other run may be active on the same position.',
                            okText: 'Reopen',
                            method: 'patch' as const,
                            path: `/store/tool-runs/${r.id}/admin-reopen`,
                            success: `${label} reopened.`,
                          }
                        : {
                            key: 'close',
                            label: 'Close Run',
                            icon: <StopOutlined />,
                            title: `Close ${label} on ${machine}?`,
                            description: 'The run is closed now and its final total production is fixed.',
                            okText: 'Close Run',
                            danger: true,
                            method: 'patch' as const,
                            path: `/store/tool-runs/${r.id}/admin-close`,
                            success: `${label} closed.`,
                          },
                      {
                        key: 'void',
                        label: 'Delete Run',
                        icon: <DeleteOutlined />,
                        title: `Delete ${label} on ${machine}?`,
                        description:
                          'The run is removed from the history. If it was the active run, the run it replaced on the same position is reopened.',
                        okText: 'Delete',
                        danger: true,
                        method: 'delete' as const,
                        path: `/store/tool-runs/${r.id}/admin`,
                        success: `${label} deleted.`,
                      },
                    ]}
                  />
                </Space>
              );
            },
          },
        ]
      : []),
  ];

  const saveEdit = async () => {
    if (!editRun) return;
    const values = await editForm.validateFields();
    setSaving(true);
    try {
      await apiService.put(`/store/tool-runs/${editRun.id}/admin-edit`, {
        reason: String(values.reason || '').trim(),
        slotLabel: String(values.slotLabel || '').trim() || null,
        issuedDate: values.issuedDate ? (values.issuedDate as Dayjs).format('YYYY-MM-DD') : null,
        runNumber: values.runNumber ?? null,
        ...(String(values.remarks || '').trim() ? { remarks: String(values.remarks).trim() } : {}),
      });
      message.success('Tooling run updated.');
      setEditRun(null);
      void load();
    } catch (err: any) {
      const raw = err?.response?.data?.message;
      message.error(Array.isArray(raw) ? raw.join('; ') : raw || 'Failed to update the tooling run.');
    } finally {
      setSaving(false);
    }
  };

  const editTitle = editRun
    ? `Edit ${editRun.itemCode || 'Tooling'} Run${editRun.runNumber ? ` #${editRun.runNumber}` : ''} - ${editRun.machineCode || ''}`
    : '';

  return (
    <div>
      <PageHeader
        icon={<ToolOutlined />}
        title="Machine Tooling & Belt Life History"
        subtitle="Run #1, #2, #3 per machine, item and position, with the production made during each run"
        extra={
          <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
            Refresh
          </Button>
        }
      />

      <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
        <Col xs={12} md={6}>
          <Card size="small"><Statistic title="Runs" value={summary.runs} /></Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small"><Statistic title="Active" value={summary.active} valueStyle={{ color: '#16a34a' }} /></Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small"><Statistic title="Closed" value={summary.closed} /></Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small"><Statistic title="Machines" value={summary.machines} /></Card>
        </Col>
      </Row>

      <StoreFilterBar
        loading={loading}
        fields={[
          {
            key: 'machineId',
            label: 'Machine',
            icon: <ToolOutlined />,
            allLabel: 'All Machines',
            options: machineOptions,
            value: machineId,
          },
          {
            key: 'status',
            label: 'Status',
            icon: <CheckCircleOutlined />,
            allLabel: 'All Statuses',
            options: [
              { value: 'ACTIVE', label: 'Active' },
              { value: 'CLOSED', label: 'Closed' },
            ],
            value: status,
          },
        ]}
        search={{ label: 'Search', placeholder: 'Machine, item, slot or SIN', value: search }}
        onApply={(values, text) => {
          setMachineId(values.machineId);
          setStatus(values.status);
          setSearch(text);
        }}
        dateRange={{
          preset: datePreset,
          custom: customRange,
          allowAll: true,
          onChange: (preset, custom) => {
            setDatePreset(preset);
            setCustomRange(custom);
          },
        }}
      />

      <Card size="small">
        {failed && (
          <Typography.Paragraph type="danger">The life history could not be loaded. Please try again.</Typography.Paragraph>
        )}
        <Table<ToolRunRow>
          size="small"
          rowKey="id"
          loading={loading}
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1300 }}
          pagination={{ pageSize: 50, showSizeChanger: true, showTotal: (t) => `${t} runs` }}
        />
      </Card>
      <Modal
        title={editTitle}
        open={Boolean(editRun)}
        onOk={() => void saveEdit()}
        onCancel={() => setEditRun(null)}
        okText="Save"
        cancelText="Cancel"
        confirmLoading={saving}
        destroyOnHidden
      >
        <Form form={editForm} layout="vertical">
          <Form.Item name="slotLabel" label="Machine Position / Slot">
            <Input maxLength={60} placeholder="Whole machine" />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="issuedDate" label="Issued Date" rules={[{ required: true, message: 'Issued Date is required' }]}>
                <DatePicker style={{ width: '100%' }} format="DD-MMM-YYYY" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="runNumber" label="Run #" rules={[{ required: true, message: 'Run # is required' }]}>
                <InputNumber min={1} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="remarks" label="Remarks">
            <Input.TextArea rows={2} maxLength={1000} />
          </Form.Item>
          <Form.Item
            name="reason"
            label="Reason"
            rules={[
              { required: true, message: 'A reason is required' },
              { min: MIN_AR_REASON_LENGTH, message: `Enter at least ${MIN_AR_REASON_LENGTH} characters` },
            ]}
          >
            <Input.TextArea rows={2} maxLength={500} placeholder="Why is this run being corrected?" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default MachineToolLifeHistory;
