import React from 'react';
import { isHandPackingRow } from '../shiftLabel';
import ExecutiveAnalytics from './ExecutiveAnalytics';
import { aggregateOperatorOvertime, entryOvertimeHours, manpowerOvertime } from './overtimeHours';
import { breakdown, dateLabel, day, departments, groups, machine, org, point, sum, type AnalyticsProps, type Entry, type Line, type Report } from './analyticsReport';

export type OvertimeDetailsProps = AnalyticsProps;

const hasOT = (row: Entry): boolean => entryOvertimeHours(row) > 0 || (row.shiftCrew?.overtimeHours ?? 0) > 0
  || !!row.packingBatches?.some(hasOT);

// Always listed in this order, so each duration keeps its chart color. Exactly 2 hours counts as 1–2 hrs.
const durations: [string, number, number][] = [
  ['Up to 1 hr', 0, 1], ['1–2 hrs', 1, 2], ['2–4 hrs', 2, 4], ['Over 4 hrs', 4, Infinity],
];

function overtime(entries: Entry[]): Report {
  const rows = entries.filter(hasOT);
  const overall = manpowerOvertime(rows);
  const people = aggregateOperatorOvertime(rows).detailedBreakdown;
  const lines: Line[] = [];
  // Recompute each scope. The same operator can work several machines or departments.
  const measures = (scope: Entry[]) => {
    const ot = manpowerOvertime(scope);
    return [ot.manHours, ot.operators, ot.machineHours, ot.machines];
  };
  for (const group of departments(rows, row => row)) {
    for (const daily of groups(group, day)) {
      const operators = aggregateOperatorOvertime(daily).detailedBreakdown
        .map(person => person.operatorName + ' (' + person.totalOtHours + ' h)');
      const machines = daily.filter(r => (r.machine?.machineCode || r.machineNo?.trim())
        && entryOvertimeHours(r) > 0 && !isHandPackingRow(r));
      lines.push({ cells: [dateLabel(day(daily[0])), org(daily[0]), ...measures(daily),
        operators.join(', ') || '—', [...new Set(machines.map(machine))].join(', ') || '—',
        [...new Set(daily.map(r => r.shift?.name).filter(Boolean))].join(', ') || '—'] });
    }
    lines.push({ total: true, cells: ['Subtotal', org(group[0]), ...measures(group), '', '', ''] });
  }
  if (rows.length) lines.push({ total: true, cells: ['Grand Total', '', ...measures(rows), '', '', ''] });
  return {
    metrics: [point('Manpower OT (man-hours)', overall.manHours), point('Crew count', overall.operators),
      point('Machine extra run (h)', overall.machineHours), point('Machines', overall.machines)],
    trendTitle: 'Daily manpower overtime', unit: 'man-hours',
    daily: new Map(groups(rows, day).map(scope => [day(scope[0]), manpowerOvertime(scope).manHours])),
    barsTitle: 'Overtime by operator', bars: breakdown(people, p => p.operatorName, p => p.totalOtHours),
    donutTitle: 'Overtime by daily duration', donut: durations.map(([name, over, upTo]) =>
      point(name, sum(people.filter(p => p.totalOtHours > over && p.totalOtHours <= upTo), p => p.totalOtHours))),
    headers: ['Date', 'Division / Department', 'Manpower Overtime (Man-Hours)', 'Crew Count', 'Machine Extra Run Hours', 'Machine Count',
      'Operators (Hours)', 'Machines', 'Shifts'],
    numeric: [2, 3, 4, 5], lines,
    note: 'Crew counts include named operators. Totals deduplicate people and machines across departments.',
  };
}

export function OvertimeDetails(props: AnalyticsProps) {
  return <ExecutiveAnalytics {...props} title="Overtime (OT) Details" build={overtime} overtime />;
}

export default OvertimeDetails;
