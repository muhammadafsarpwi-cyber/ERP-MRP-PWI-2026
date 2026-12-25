import React from 'react';
import { toNum } from '../../../utils/numberFormat';
import { normalizeReason } from './analyticsModel';
import ExecutiveAnalytics from './ExecutiveAnalytics';
import { breakdown, dateLabel, day, departments, dept, machine, org, point, sum, type AnalyticsProps, type Entry, type Report } from './analyticsReport';

export type DowntimeAnalyticsProps = AnalyticsProps;

const duration = (minutes: number) => Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';

function stops(row: Entry) {
  const segments = (row.downtimes ?? []).filter(line => line.minutes > 0).map(line => ({
    row, reason: normalizeReason(line.reason), minutes: Math.round(line.minutes), remarks: line.remarks || '',
  }));
  if (segments.length) return segments;
  const minutes = Math.round(toNum(row.downtimeHours) * 60);
  return minutes ? [{ row, reason: normalizeReason(row.downtimeReasonText), minutes, remarks: row.remarks || '' }] : [];
}

function downtime(rows: Entry[]): Report {
  const logs = rows.flatMap(stops);
  const total = (items: typeof logs) => sum(items, item => item.minutes);
  const minutes = total(logs);
  const share = (n: number) => minutes ? n / minutes * 100 : 0;
  const byDept = departments(logs, l => l.row);
  const lines = byDept.flatMap(items => {
    const subtotal = total(items);
    return [
      ...items.map(l => ({ cells: [
        dateLabel(day(l.row)), org(l.row), machine(l.row), l.reason, duration(l.minutes), share(l.minutes),
        l.row.operatorName || '—', l.remarks || '—',
      ] })),
      { total: true, cells: ['Subtotal', org(items[0].row), '', '', duration(subtotal), share(subtotal), '', ''] },
    ];
  });
  if (logs.length) lines.push({ total: true, cells: ['Grand Total', '', '', '', duration(minutes), 100, '', ''] });
  return {
    metrics: [point('Downtime (h)', minutes / 60), point('Stoppages', logs.length),
      point('Machines', new Set(logs.map(l => l.row.machineId || machine(l.row))).size),
      point('Average stop (min)', minutes / (logs.length || 1))],
    trendTitle: 'Daily downtime', unit: 'h',
    daily: new Map(breakdown(logs, l => day(l.row), l => l.minutes / 60).map(p => [p.name, p.value])),
    barsTitle: 'Downtime by reason', bars: breakdown(logs, l => l.reason, l => l.minutes / 60),
    donutTitle: 'Department share', donut: breakdown(logs, l => dept(l.row), l => l.minutes / 60),
    headers: ['Date', 'Division / Department', 'Machine · [Code]', 'Downtime Reason', 'Duration (Hrs / Mins)', '% of Total Downtime', 'Operator', 'Remarks'],
    numeric: [4, 5], lines,
  };
}

export default function DowntimeAnalytics(props: AnalyticsProps) {
  return <ExecutiveAnalytics {...props} title="Downtime Analytics" build={downtime} downtime />;
}
