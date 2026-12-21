import React, { useMemo } from 'react';
import { Alert, App, Button, Drawer, Space, Table, theme } from 'antd';
import { FileExcelOutlined, PrinterOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { fmt, stamp, type StopDetail, type TimeRecord } from './model';
import type { MachineCardData } from './machineData';
import { hours, idleDays, loggedDowntime, loggedRunning, type Calendar } from './shiftCalendar';
import { exportSheets } from './report';

type Props = {
  machine: MachineCardData; calendar: Calendar; shift: string;
  loading: boolean; unavailable: boolean; close: () => void;
};
const headers = ['Date', 'Shift', 'Status', 'Remarks', 'Actual Qty', 'Downtime / Idle', 'Entry', 'Item',
  'Operator', 'Running', 'Overtime', 'Scrap', 'Timestamp PKT'];
const text = (value: unknown) => String(value ?? '').trim();
const noRemarks = 'No remarks entered';

function shiftRemarks(time: TimeRecord) {
  const reason = (s: StopDetail) => text(s.reason) || text(s.downtimeReasonText) ||
    text(typeof s.downtimeReason === 'string' ? s.downtimeReason : s.downtimeReason?.name);
  const notes = text(time.remarks).split(/\s*\|\s*/).filter(Boolean);
  const details = (time.downtimes ?? []).flatMap(stop => {
    const label = reason(stop) || reason(time);
    const note = text(stop.remarks);
    return [label, note !== label ? note : ''].filter(Boolean).join(' — ').split(/\s*\|\s*/);
  }).filter(Boolean);
  if (!details.length && reason(time)) details.push(reason(time));
  // Saved main remarks can already include the Step 6 text.
  return [...new Set([...notes.filter(note => !details.some(d => d.split(' — ').includes(note))), ...details])]
    .join(' | ') || noRemarks;
}

function logRows(calendar: Calendar, unavailable: boolean) {
  return calendar.days.flatMap(day => {
    const date = dayjs(day.date).format('ddd, DD MMM YYYY');
    if (day.entries.length) return day.entries.map(({ time, lines }) => {
      const first = lines[0];
      const down = loggedDowntime(time, first);
      const run = loggedRunning(time, first);
      const fallback = Number(time.source.actualQuantity) === 0 ? '0 ' + calendar.unit : 'Output unavailable';
      const overlap = down && day.jobs.length
        ? 'Logged during ' + day.jobs.map(job => job.number).join(', ') + ' · ' + hours(down) : '';
      return [date, time.shift, 'ENTERED', [shiftRemarks(time), overlap].filter(Boolean).join('\n'),
        lines.map(l => fmt(l.actual) + ' ' + l.unit).join(' · ') || fallback,
        down == null ? 'Not logged' : hours(down), first?.entryNumber || time.source.entryNumber || '—',
        lines.map(l => l.item).join(' · ') || time.source.item?.name || '—', time.operator,
        run == null ? 'Not logged' : hours(run), hours(time.overtime),
        lines.map(l => fmt(l.scrap) + ' ' + l.unit).join(' · ') || '—',
        first?.timestamp || stamp(new Date(time.source.createdAt || ''))];
    });
    const held = day.jobs.length > 0;
    const status = held ? 'ON JOB CARD (' + day.jobs.map(j => j.number).join(', ') + ')'
      : unavailable ? 'NO ENTRY · UNVERIFIED' : 'NO ENTRY · NO REMARKS';
    const note = held ? day.jobs.map(j => (day.jobs.length > 1 ? j.number + ' · ' : '') + (j.note || noRemarks)).join('\n')
      : unavailable ? 'Maintenance records unavailable' : '';
    return [[date, '—', status, note, '0 ' + calendar.unit, held ? '8 h maintenance' : unavailable ? '8 h unverified' : '8 h unlogged',
      '—', '—', '—', '—', '—', '—', '—']];
  });
}

export function MachineShiftLogs({ machine, calendar, shift, loading, unavailable, close }: Props) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const rows = useMemo(() => logRows(calendar, unavailable || loading), [calendar, unavailable, loading]);
  const { logged, held, missing, total, incomplete } = calendar;
  const stats = [
    ['Working Days Logged', fmt(logged), t.colorSuccessText, t.colorSuccessBg],
    ['Logged Downtime', hours(calendar.downtime) + (incomplete ? ' (partial)' : ''), t.colorText, t.colorFillAlter],
    ['Included on Job Card Days', unavailable ? 'Unavailable' : hours(calendar.loggedOnJobs), t.colorPrimaryText, t.colorPrimaryBg],
    ['Unlogged Job Card Idle', unavailable ? 'Unavailable' : idleDays(held), t.colorWarningText, t.colorWarningBg],
    [unavailable ? 'Unverified Days' : 'Unlogged Missing Days', idleDays(missing), t.colorErrorText, t.colorErrorBg],
    ['Total Downtime + Idle', hours(total) + (incomplete || unavailable ? ' (partial)' : ''), t.colorPrimaryText, t.colorPrimaryBg],
  ];
  const caption = [machine.code, calendar.from + ' to ' + calendar.end, shift === 'All' ? 'All Shifts' : shift + ' Shift'].join(' · ');
  const download = async (mode: 'print' | 'excel') => {
    try {
      await exportSheets(mode, [
        { name: 'Shift Summary', columns: stats.map(s => s[0]), rows: [], totals: [stats.map(s => s[1])] },
        { name: 'Machine Shift Logs', columns: headers, rows, totals: [] },
      ], caption + ' · ' + stamp(new Date()));
    } catch {
      message.error('Unable to export the shift logs. Please try again.');
    }
  };
  return <Drawer open onClose={close} width="min(1280px, 98vw)"
    title={<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
      <div>{machine.code} · Shift Logs</div>
      <Space wrap>
        <Button icon={<PrinterOutlined />} disabled={loading || !rows.length} onClick={() => download('print')}>Print</Button>
        <Button type="primary" icon={<FileExcelOutlined />} disabled={loading || !rows.length} onClick={() => download('excel')}>Export Excel</Button>
      </Space>
    </div>}>
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 20, fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ color: t.colorTextSecondary }}>{calendar.from > calendar.end ? 'No elapsed dates in this period.' : caption}</div>
      {unavailable && <Alert type="warning" showIcon message="Job cards are unavailable. Working days without entries are unverified." />}
      {!loading && <div style={{ display: 'grid', gap: 20, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 175px), 1fr))' }}>
        {stats.map(([label, value, color, background]) => <div key={label} style={{ color, background, padding: '12px 16px', borderRadius: 18 }}>
          <div style={{ fontSize: t.fontSizeSM, fontWeight: 600 }}>{label}</div>
          <strong style={{ fontSize: t.fontSizeLG }}>{value}</strong>
        </div>)}
      </div>}
      <div style={{ color: t.colorTextSecondary }}>
        Downtime on job card days is already included in logged downtime. Each working day without an entry adds eight idle hours.
        Sundays count only when this machine produces output.
      </div>
      <Table size="small" loading={loading} dataSource={loading ? [] : rows.map((cells, key) => ({ cells, key }))} pagination={false}
        scroll={{ x: 1780, y: 'max(240px, calc(100vh - 340px))' }}
        columns={headers.map((title, index) => ({
          title: index === 2 ? 'Status & Remarks' : title, key: title, dataIndex: ['cells', index],
          width: [145, 90, 300, 0, 118, 138, 142, 195, 156, 98, 96, 98, 170][index],
          render: (value: string, { cells: row }: { cells: string[] }) => {
            if (index !== 2) return value;
            const entered = value === 'ENTERED';
            const job = value.startsWith('ON JOB CARD');
            return <div>
              <span style={{ display: 'inline-block', borderRadius: 12, padding: '3px 9px', fontWeight: 700,
                fontSize: t.fontSizeSM, color: entered ? t.colorSuccessText : job ? t.colorWarningText : t.colorErrorText,
                background: entered ? t.colorSuccessBg : job ? t.colorWarningBg : t.colorErrorBg }}>{value}</span>
              {row[3] && <div style={{ marginTop: 4, whiteSpace: 'pre-line', overflowWrap: 'anywhere',
                color: row[3] === noRemarks ? t.colorTextSecondary : t.colorText }}>{row[3]}</div>}
            </div>;
          },
        })).filter(c => c.key !== 'Remarks')} />
    </div>
  </Drawer>;
}
