import React, { useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Empty, Space, Table, Tag, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  FileExcelOutlined, FilePdfOutlined, PrinterOutlined, ToolOutlined, UnorderedListOutlined,
} from '@ant-design/icons';
import { DraggableResizableModal } from '../shared';
import { LoadingState } from '../shared/LoadingState';
import { label } from '../../pages/maintenance/jobCards.types';
import { jobCardTechnicianName } from '../../pages/maintenance/jobCardFrame';
import {
  cardCost, downtimeIn, fmt, isCorrective, loadMachineHistory, machineCode, machineDepartment, machineName, pkr,
  repairMinutes, showDate, stamp, type MachineHistory,
} from './model';
import { exportSheets, round, type Mode, type Sheet } from './report';

const STATUS_COLOR: Record<string, string> = {
  OPEN: 'blue', ASSIGNED: 'blue', IN_PROGRESS: 'orange', ON_HOLD: 'gold', WAITING_FOR_PARTS: 'gold', REJECTED: 'volcano',
  PENDING_VERIFICATION: 'purple', COMPLETED: 'green', VERIFIED: 'green', CLOSED: 'green', APPROVED: 'green',
};

export type MachineRef = { id: string; machine?: any };

function causeOf(c: any, rootNames: Map<string, string>, failureNames: Map<string, string>) {
  return (c.rootCauseCategoryId && rootNames.get(c.rootCauseCategoryId)) || c.rootCauseCategory?.name
    || (c.failureCategoryId && failureNames.get(c.failureCategoryId)) || '—';
}

/** Complete maintenance history of one machine: job cards, root causes, technicians, spare parts. */
export function MachineHistoryModal({ target, rootNames, failureNames, onClose, openJobCards }: {
  target?: MachineRef; rootNames: Map<string, string>; failureNames: Map<string, string>;
  onClose: () => void; openJobCards: (machineId: string) => void;
}) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const [history, setHistory] = useState<MachineHistory>();
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState<Mode>();
  const machineId = target?.id;

  useEffect(() => {
    if (!machineId) return;
    const controller = new AbortController();
    setHistory(undefined);
    setFailed(false);
    loadMachineHistory(machineId, rootNames, failureNames, controller.signal)
      .then(h => { if (!controller.signal.aborted) setHistory(h); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [machineId, rootNames, failureNames]);

  const machine = target?.machine ?? history?.cards[0]?.machine;
  const code = machineCode(machine);
  const name = machineName(machine);
  const title = code ? `${code} · ${name}` : name;
  const rows = useMemo(() => { const now = Date.now(); return (history?.cards ?? []).map(c => ({
    key: c.id,
    jobCardNo: c.jobCardNo || '—',
    reported: c.requestedAt,
    type: label(c.maintenanceType),
    status: String(c.currentStatus || ''),
    complaint: c.complaint || c.description || '—',
    cause: causeOf(c, rootNames, failureNames),
    technicians: (Array.isArray(c.technicians) ? c.technicians : []).map(jobCardTechnicianName).join(', ') || '—',
    downtime: isCorrective(c) ? downtimeIn(c, 0, now) / 60 : null,
    repair: repairMinutes(c),
    cost: cardCost(c).total,
  })); }, [history, rootNames, failureNames]);

  const sheets = (h: MachineHistory): Sheet[] => [
    { name: 'Job Cards', columns: ['Job Card', 'Reported', 'Type', 'Status', 'Complaint', 'Root Cause', 'Technicians', 'Downtime (h)', 'Repair (h)', 'Cost (PKR)'],
      rows: rows.map(r => [r.jobCardNo, showDate(r.reported), r.type, label(r.status), r.complaint, r.cause, r.technicians,
        round(r.downtime), round(r.repair == null ? null : r.repair / 60), round(r.cost)]),
      totals: [['Total', '', '', '', '', '', '', round(h.downtime), '', round(h.cost)]] },
    { name: 'Root Causes', columns: ['Root Cause', 'Breakdowns', 'Downtime (h)'],
      rows: h.rootCauses.map(r => [r.name, r.count, round(r.hours)]), totals: [] },
    { name: 'Technicians', columns: ['Technician', 'Type', 'Job Cards'],
      rows: h.technicians.map(r => [r.name, r.external ? 'External Mechanic' : 'Technician', r.cards]), totals: [] },
    // Quantities stay per unit; only the PKR cost column is totalled.
    { name: 'Spare Parts', columns: ['Part Code', 'Part', 'Unit', 'Quantity', 'Cost (PKR)', 'Job Cards'],
      rows: h.parts.map(p => [p.code || '—', p.name, p.unit, round(p.quantity), round(p.cost), p.cards]),
      totals: [['Total', '', '', '', round(h.partsCost), '']] },
  ];

  async function download(mode: Mode) {
    if (!history) return;
    setExporting(mode);
    try {
      await exportSheets(mode, sheets(history), `${title} · ${machineDepartment(machine)} · All records · ${stamp(new Date())}`,
        'Machine Maintenance History · ' + title, 'Machine-History-' + (code || 'Machine').replace(/[^\w-]+/g, '-'));
    } catch { message.error('Unable to prepare the machine history. Please try again.'); }
    finally { setExporting(undefined); }
  }

  const columns: ColumnsType<typeof rows[number]> = [
    { title: 'Job Card', dataIndex: 'jobCardNo', width: 140, fixed: 'left', render: v => <strong>{v}</strong> },
    { title: 'Reported', dataIndex: 'reported', width: 110, render: v => showDate(v),
      sorter: (a, b) => String(a.reported || '').localeCompare(String(b.reported || '')) },
    { title: 'Type', dataIndex: 'type', width: 120 },
    { title: 'Status', dataIndex: 'status', width: 150,
      render: (v: string) => <Tag color={STATUS_COLOR[v] ?? 'default'} style={{ margin: 0 }}>{label(v)}</Tag> },
    { title: 'Complaint', dataIndex: 'complaint', width: 220, ellipsis: true },
    { title: 'Root Cause', dataIndex: 'cause', width: 160, ellipsis: true },
    { title: 'Technicians', dataIndex: 'technicians', width: 200, ellipsis: true },
    { title: 'Downtime (h)', dataIndex: 'downtime', width: 120, align: 'right', render: v => (v == null ? '—' : fmt(v, 1)) },
    { title: 'Repair (h)', dataIndex: 'repair', width: 110, align: 'right', render: v => (v == null ? '—' : fmt(v / 60, 1)) },
    { title: 'Cost (PKR)', dataIndex: 'cost', width: 130, align: 'right', render: v => pkr(v) },
  ];

  const stats = history ? [
    { label: 'Job Cards', value: fmt(history.cards.length, 0) },
    { label: 'Breakdowns', value: fmt(history.breakdowns, 0) },
    { label: 'Total Downtime', value: fmt(history.downtime, 1) + ' h' },
    { label: 'MTTR', value: history.mttr == null ? '—' : fmt(history.mttr, 1) + ' h' },
    { label: 'Maintenance Cost', value: pkr(history.cost) },
  ] : [];

  return (
    <DraggableResizableModal
      open={Boolean(target)}
      onCancel={onClose}
      width={1180}
      height={760}
      minimizedTitle={'History · ' + (code || name)}
      title={(
        <div style={{ lineHeight: 1.3, minWidth: 0 }}>
          <div className="md-label" style={{ fontSize: t.fontSizeSM, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.colorTextSecondary }}>
            Machine Maintenance History · {machineDepartment(machine)}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: t.fontSizeLG, fontWeight: 700, color: t.colorText }}>
            <ToolOutlined style={{ color: t.colorPrimary }} />{title}
          </div>
        </div>
      )}
      footer={(
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', width: '100%' }}>
          <Button icon={<UnorderedListOutlined />} disabled={!machineId} onClick={() => machineId && openJobCards(machineId)}>
            Open in Job Cards
          </Button>
          <Space wrap>
            <Button icon={<PrinterOutlined />} disabled={!history || Boolean(exporting)} loading={exporting === 'print'} onClick={() => download('print')}>Print View</Button>
            <Button icon={<FilePdfOutlined />} disabled={!history || Boolean(exporting)} loading={exporting === 'pdf'} onClick={() => download('pdf')}>Export PDF</Button>
            <Button icon={<FileExcelOutlined />} disabled={!history || Boolean(exporting)} loading={exporting === 'excel'} onClick={() => download('excel')}>Export Excel</Button>
            <Button type="primary" onClick={onClose}>Close</Button>
          </Space>
        </div>
      )}
    >
      <div style={{ display: 'grid', gap: 20, fontVariantNumeric: 'tabular-nums', color: t.colorText }}>
        {failed ? <Alert type="error" showIcon message="Unable to load this machine's job cards. Close and try again." />
          : !history ? <LoadingState title="Loading machine history" subtitle="Fetching every job card for this machine…" />
          : !history.cards.length ? <Empty description="No job cards recorded for this machine." /> : <>
            {history.truncated && <Alert type="warning" showIcon message="Only the most recent job cards were loaded for this machine." />}
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
              {stats.map(s => (
                <div key={s.label} style={{ padding: '12px 14px', borderRadius: 12, background: t.colorFillAlter, border: `1px solid ${t.colorBorderSecondary}` }}>
                  <div style={{ fontSize: t.fontSizeSM, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: t.colorTextSecondary }}>{s.label}</div>
                  <div style={{ fontSize: 22, fontWeight: 700 }}>{s.value}</div>
                </div>
              ))}
            </div>
            <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
              <Facet title="Root Causes" empty="No breakdown causes recorded.">
                {history.rootCauses.slice(0, 6).map(r => (
                  <li key={r.name}><span>{r.name}</span><strong>{fmt(r.count, 0)} · {fmt(r.hours, 1)} h</strong></li>
                ))}
              </Facet>
              <Facet title="Technicians" empty="No technicians recorded.">
                {history.technicians.slice(0, 6).map(r => (
                  <li key={r.name}>
                    <span>{r.name}{r.external && <Tag color="gold" style={{ marginInlineStart: 6 }}>External</Tag>}</span>
                    <strong>{fmt(r.cards, 0)} job card{r.cards === 1 ? '' : 's'}</strong>
                  </li>
                ))}
              </Facet>
              <Facet title="Spare Parts Used" empty="No spare parts recorded.">
                {history.parts.slice(0, 6).map(p => (
                  <li key={p.key}><span>{p.name}</span><strong>{fmt(p.quantity)} {p.unit} · {pkr(p.cost)}</strong></li>
                ))}
              </Facet>
            </div>
            <Table rowKey="key" size="small" columns={columns} dataSource={rows} scroll={{ x: 1460 }}
              pagination={rows.length > 10 ? { pageSize: 10, showSizeChanger: false, size: 'small' } : false} />
          </>}
      </div>
    </DraggableResizableModal>
  );
}

function Facet({ title, empty, children }: React.PropsWithChildren<{ title: string; empty: string }>) {
  const { token: t } = theme.useToken();
  const items = React.Children.toArray(children);
  return (
    <section style={{ border: `1px solid ${t.colorBorderSecondary}`, borderRadius: 12, padding: '12px 14px', background: t.colorBgContainer }}>
      <div style={{ fontSize: t.fontSizeSM, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: t.colorTextSecondary, marginBottom: 6 }}>{title}</div>
      {!items.length ? <span style={{ color: t.colorTextSecondary, fontSize: t.fontSizeSM }}>{empty}</span> : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6, fontSize: t.fontSizeSM }}>
          {items.map((child, i) => (
            <li key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, borderBottom: i < items.length - 1 ? `1px solid ${t.colorBorderSecondary}` : 0, paddingBottom: 6 }}>
              {(child as React.ReactElement<{ children: React.ReactNode }>).props.children}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
