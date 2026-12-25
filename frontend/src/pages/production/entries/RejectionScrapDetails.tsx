import React from 'react';
import { toNum } from '../../../utils/numberFormat';
import { entryRejectionKg, KG_UOMS, LENGTH_UOMS } from '../../../utils/productionWeight';
import { entryProcessScrapKg, entryProductName } from './analyticsModel';
import ExecutiveAnalytics from './ExecutiveAnalytics';
import { breakdown, dateLabel, day, departments, groups, machine, org, point, sum, type AnalyticsProps, type Entry, type Line, type Report } from './analyticsReport';

export type RejectionScrapDetailsProps = AnalyticsProps;

function rejection(row: Entry) {
  const text = row.remarks || '';
  const pvc = toNum(/(?:^|\|)\s*PVC Rejection \(KG\):\s*([\d.]+)/i.exec(text)?.[1]);
  const category = /(?:^|\|)\s*Rejection Remarks:\s*([^|]+)/i.exec(text)?.[1].trim();
  const reason = /(?:^|\|)\s*(?:Rejection Reason|Scrap Reasons|Fault Reasons):\s*([^|]+)/i.exec(text)?.[1].trim();
  const component = /(?:Part Rejection|Component Scrap):\s*([\d.,]+)\s*PCS(?:\s*\(([\d.,]+)\s*KG\))?/i.exec(text);
  const qty = component ? toNum(component[1].replace(/,/g, '')) : toNum(row.scrapQuantity);
  const code = (row.uom?.code || '').trim().toUpperCase();
  const unit = component ? 'PCS' : KG_UOMS.has(code) ? 'KG'
    : LENGTH_UOMS.has(code) ? 'M' : code === 'GROSS' ? 'GRS' : code || '—';
  // Saved PVC and process losses are already KG. Neither is a piece count.
  const recordedProcess = toNum(row.processScrapKg);
  const packing = /pack|plat/i.test(row.department?.name || '') && !text.startsWith('[CUT TO LENGTH]');
  const process = packing ? 0 : recordedProcess || (component ? 0 : entryProcessScrapKg(row));
  // Hand packing records the rejected components' own weight, not the finished item's.
  const recordedKg = component?.[2] ?? /(?:Packing Rejection|Plating Defect|Part Rejection):\s*([\d.,]+)\s*KG/i.exec(text)?.[1];
  const kg = unit === 'GRS' && qty > 0
    ? entryRejectionKg({ ...row, uom: { code: 'PCS' }, scrapQuantity: qty * 144,
      nestedItems: row.nestedItems?.map(line => ({ ...line, uomCode: 'PCS', scrapQuantity: toNum(line.scrapQuantity) * 144 })) })
    : entryRejectionKg(row);
  const rejected = recordedKg ? toNum(recordedKg.replace(/,/g, '')) : component ? 0 : kg ?? 0;
  const part = rejected + (packing ? recordedProcess : 0);
  const label = reason || category || (pvc ? 'PVC rejection' : process && !qty ? 'Process scrap'
    : text.split('|').find(v => v.trim() && !/[\[:]/.test(v))?.trim() || 'Reason not recorded');
  return { row, unit, qty, category, reason: label, part, pvc, process, known: part + pvc + process, missing: qty > 0 && !rejected };
}

function scrap(rows: Entry[]): Report {
  const records = rows.map(rejection).filter(r => r.qty > 0 || r.known > 0);
  const lines: Line[] = [];
  const totals = (list: typeof records, title: string, name: string) => {
    for (const group of groups(list, r => r.unit)) {
      lines.push({ total: true, cells: [title, name, '', '', group[0].unit, sum(group, r => r.qty),
        group.some(r => r.missing) ? '—' : sum(group, r => r.part), sum(group, r => r.pvc), sum(group, r => r.process), ''] });
    }
  };
  for (const group of departments(records, r => r.row)) {
    for (const r of group) {
      lines.push({ cells: [dateLabel(day(r.row)), org(r.row), machine(r.row), entryProductName(r.row), r.unit,
        r.qty, r.missing ? '—' : r.part, r.pvc, r.process,
        [r.category !== r.reason && r.category, r.reason].filter(Boolean).join(' · ')] });
    }
    totals(group, 'Subtotal', org(group[0].row));
  }
  totals(records, 'Grand Total', '');
  const missing = records.filter(r => r.missing).length;
  const categories = [point('Category rejection', sum(records, r => r.part)), point('PVC rejection', sum(records, r => r.pvc)),
    point('Process scrap', sum(records, r => r.process))];
  return {
    metrics: [point('Known losses (KG)', sum(records, r => r.known)), ...categories.map(p => point(p.name + ' (KG)', p.value))],
    trendTitle: 'Daily recorded losses', unit: 'KG',
    daily: new Map(breakdown(records, r => day(r.row), r => r.known).map(p => [p.name, p.value])),
    barsTitle: 'Losses by reason', bars: breakdown(records, r => r.reason, r => r.known),
    donutTitle: 'Loss categories', donut: categories.filter(p => p.value > 0),
    headers: ['Date', 'Division / Department', 'Machine · [Code]', 'Item', 'UOM', 'Category Rejection', 'Category Rejection (KG)',
      'PVC Rejection (KG)', 'Process Scrap (KG)', 'Rejection Reason'],
    numeric: [5, 6, 7, 8], lines,
    note: missing ? 'Missing unit weights on ' + missing + ' entries. Charts and KPIs include known weights only. Incomplete rejection weights show —.' : undefined,
  };
}

export default function RejectionScrapDetails(props: AnalyticsProps) {
  return <ExecutiveAnalytics {...props} title="Rejection & Scrap Details" build={scrap} />;
}
