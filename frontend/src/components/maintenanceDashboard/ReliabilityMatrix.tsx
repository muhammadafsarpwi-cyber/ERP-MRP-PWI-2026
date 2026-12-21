import React, { useMemo, useState } from 'react';
import { Card, Empty, Input, Select, Table, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { SearchOutlined } from '@ant-design/icons';
import { fmt, naturalCompare, pkr, type ReliabilityRow } from './model';

type View = 'Machines' | 'Departments';
const num = (n: number | null, digits = 1) => (n == null ? '—' : fmt(n, digits));
const byNumber = (k: keyof ReliabilityRow) => (a: ReliabilityRow, b: ReliabilityRow) =>
  (Number(a[k] ?? -1)) - (Number(b[k] ?? -1));

/** Department-wise and machine-wise MTTR / MTBF / availability / spare-parts cost. Machine rows open the history modal. */
export function ReliabilityMatrix({ machines, departments, inspect }: {
  machines: ReliabilityRow[]; departments: ReliabilityRow[]; inspect: (machineId: string) => void;
}) {
  const { token: t } = theme.useToken();
  const [view, setView] = useState<View>('Machines');
  const [department, setDepartment] = useState<string>();
  const [search, setSearch] = useState('');
  const [onlyBreakdowns, setOnlyBreakdowns] = useState(false);

  const availabilityColor = (v: number | null) =>
    v == null ? t.colorTextSecondary : v >= 95 ? t.colorSuccess : v >= 85 ? t.colorWarning : t.colorError;

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const source = view === 'Machines' ? machines : departments;
    return source.filter(r =>
      (!department || r.department === department)
      && (!onlyBreakdowns || r.breakdowns > 0)
      && (!q || [r.code, r.name, r.department].some(v => v.toLowerCase().includes(q))));
  }, [view, machines, departments, department, search, onlyBreakdowns]);

  const metricColumns: ColumnsType<ReliabilityRow> = [
    { title: 'Breakdowns', dataIndex: 'breakdowns', align: 'right', width: 110, sorter: byNumber('breakdowns'),
      render: (v: number) => <strong style={{ color: v ? t.colorText : t.colorTextSecondary }}>{fmt(v, 0)}</strong> },
    { title: 'Total Downtime (h)', dataIndex: 'downtime', align: 'right', width: 140, sorter: byNumber('downtime'), render: (v: number) => num(v) },
    { title: 'MTTR (h)', dataIndex: 'mttr', align: 'right', width: 100, sorter: byNumber('mttr'), render: (v: number | null) => num(v) },
    { title: 'MTBF (h)', dataIndex: 'mtbf', align: 'right', width: 100, sorter: byNumber('mtbf'), render: (v: number | null) => num(v, 0) },
    { title: 'Availability %', dataIndex: 'availability', align: 'right', width: 130, sorter: byNumber('availability'),
      render: (v: number | null) => (
        <span className="md-avail">
          <span className="md-avail-bar" aria-hidden>
            <i style={{ width: `${Math.max(0, Math.min(100, v ?? 0))}%`, background: availabilityColor(v) }} />
          </span>
          <strong style={{ color: availabilityColor(v) }}>{v == null ? '—' : fmt(v, 1) + '%'}</strong>
        </span>
      ) },
    { title: 'Spare Parts Cost (PKR)', dataIndex: 'partsCost', align: 'right', width: 170, sorter: byNumber('partsCost'),
      render: (v: number) => pkr(v) },
  ];
  const columns: ColumnsType<ReliabilityRow> = view === 'Machines' ? [
    { title: 'Machine Code & Name', key: 'machine', fixed: 'left', width: 240, defaultSortOrder: 'ascend',
      sorter: (a, b) => naturalCompare(a.code || a.name, b.code || b.name),
      render: (_, r) => (
        <div style={{ minWidth: 0 }}>
          <strong>{r.code || '—'}</strong>
          <small className="md-clip">{r.name}</small>
        </div>
      ) },
    { title: 'Department', dataIndex: 'department', width: 170, ellipsis: true, sorter: (a, b) => naturalCompare(a.department, b.department) },
    ...metricColumns,
  ] : [
    { title: 'Department', dataIndex: 'name', fixed: 'left', width: 220, defaultSortOrder: 'ascend',
      sorter: (a, b) => naturalCompare(a.name, b.name), render: (v: string) => <strong>{v}</strong> },
    { title: 'Machines', dataIndex: 'machines', align: 'right', width: 100, sorter: byNumber('machines'), render: (v: number) => fmt(v ?? 0, 0) },
    ...metricColumns,
  ];

  const totals = rows.reduce((a, r) => ({ breakdowns: a.breakdowns + r.breakdowns, downtime: a.downtime + r.downtime, cost: a.cost + r.partsCost }),
    { breakdowns: 0, downtime: 0, cost: 0 });
  const departmentOptions = departments.map(d => ({ value: d.name, label: d.name }));

  return (
    <Card className="md-surface md-panel" styles={{ body: { padding: 0 } }}>
      <header className="md-banner">
        <span className="md-banner-no">06</span>
        <h2>Department-Wise & Machine-Wise Reliability Matrix</h2>
      </header>
      <div className="md-matrix-tools">
        <span className="md-switch" role="group" aria-label="Matrix view">
          {(['Machines', 'Departments'] as const).map(v => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{v}</button>
          ))}
        </span>
        <Select allowClear placeholder="All Departments" value={department} onChange={setDepartment}
          options={departmentOptions} style={{ minWidth: 200 }} aria-label="Department" />
        <Input allowClear prefix={<SearchOutlined />} placeholder="Search machine code or name" value={search}
          onChange={e => setSearch(e.target.value)} style={{ maxWidth: 280 }} aria-label="Search machines" />
        <span className="md-switch" role="group" aria-label="Breakdown filter">
          <button type="button" aria-pressed={onlyBreakdowns} onClick={() => setOnlyBreakdowns(v => !v)}>With Breakdowns Only</button>
        </span>
        <small style={{ marginInlineStart: 'auto' }}>
          {view === 'Machines' ? 'Select a machine to open its maintenance history' : 'Select a department to list its machines'}
        </small>
      </div>
      {!rows.length ? <Empty style={{ padding: 32 }} description="No machines match these filters." /> : (
        <Table<ReliabilityRow>
          className="md-matrix"
          rowKey="key"
          size="middle"
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1100 }}
          sticky
          pagination={rows.length > 15 ? { pageSize: 15, showSizeChanger: false, size: 'small' } : false}
          onRow={r => ({
            onClick: () => {
              if (view === 'Departments') { setDepartment(r.name); setView('Machines'); }
              else if (r.machineId) inspect(r.machineId);
            },
            onKeyDown: e => {
              if (e.key !== 'Enter') return;
              if (view === 'Departments') { setDepartment(r.name); setView('Machines'); }
              else if (r.machineId) inspect(r.machineId);
            },
            tabIndex: 0,
            style: { cursor: 'pointer' },
          })}
          summary={() => (
            <Table.Summary fixed="bottom">
              <Table.Summary.Row className="md-total">
                <Table.Summary.Cell index={0} colSpan={2}>Total · {fmt(rows.length, 0)} {view === 'Machines' ? 'machines' : 'departments'}</Table.Summary.Cell>
                <Table.Summary.Cell index={2} align="right">{fmt(totals.breakdowns, 0)}</Table.Summary.Cell>
                <Table.Summary.Cell index={3} align="right">{fmt(totals.downtime, 1)}</Table.Summary.Cell>
                <Table.Summary.Cell index={4} colSpan={3} />
                <Table.Summary.Cell index={7} align="right">{pkr(totals.cost)}</Table.Summary.Cell>
              </Table.Summary.Row>
            </Table.Summary>
          )}
        />
      )}
    </Card>
  );
}
