import { buildZipUint8Array } from '../../utils/openingStockSpreadsheet';
import { printHtmlContent } from '../../utils/printTemplates';
import { divisions, fmt, stamp, type ReliabilityRow, type Snapshot, type Summary } from './model';

export type Cell = string | number;
export type Sheet = { name: string; columns: string[]; rows: Cell[][]; totals: Cell[][] };
export type Mode = 'excel' | 'pdf' | 'print';
const TITLE = 'Maintenance 2027 Dashboard';
const FILE = 'Maintenance-2027';

const show = (v: Cell) => (typeof v === 'number' ? fmt(v) : v);
const escape = (v: Cell) => String(v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const round = (n: number | null) => (n == null ? '—' : Math.round(n * 100) / 100);
const sum = (rows: Cell[][], i: number) => rows.reduce((a, r) => a + (typeof r[i] === 'number' ? (r[i] as number) : 0), 0);

function sheets(s: Summary): Sheet[] {
  const kpis: Sheet = {
    name: 'Executive KPIs', columns: ['Measure', 'Value', 'Unit', 'Basis'],
    rows: [
      ['MTTR (Mean Time To Repair)', round(s.mttr), 'h', `${s.repairs} finished breakdown repairs`],
      ['MTBF (Mean Time Between Failures)', round(s.mtbf), 'h', `${s.breakdowns} breakdowns · ${s.machineCount} machines`],
      ['Fleet Availability', round(s.availability), '%', `${fmt(s.lostHours)} h lost of ${fmt(s.fleetHours)} planned h`],
      ['Open / Active Job Cards', s.open.total, 'Job cards', `Reported ${s.open.reported} · Started ${s.open.started} · Pending Review ${s.open.review}`],
      ['PM Schedule Compliance', round(s.pm.compliance), '%', `On-Time ${s.pm.onTime} · Late ${s.pm.late} · Overdue ${s.pm.overdue}`],
      ['Maintenance Cost', round(s.cost.total), 'PKR', `Spare parts PKR ${fmt(s.cost.parts)}`],
    ],
    totals: [],
  };
  const machineRows: Cell[][] = s.machines.map(m => [m.code || '—', m.name, m.count, round(m.hours)]);
  const categoryRows: Cell[][] = s.failures.map(r => [r.name, r.count, round(r.hours)]);
  const rootRows: Cell[][] = s.rootCauses.map(r => [r.name, r.count, round(r.hours)]);
  const workRows: Cell[][] = s.workload.map(w => [w.name, w.external ? 'External Mechanic' : 'Technician', w.assigned, w.completed, w.open, round(w.workHours)]);
  const partRows: Cell[][] = s.parts.map(p => [p.code || '—', p.name, p.unit, round(p.quantity), round(p.cost), p.cards]);
  return [
    kpis,
    { name: 'CM vs PM', columns: ['Maintenance Type', 'Job Cards', 'Work Hours'],
      rows: [['Breakdown / Corrective (CM)', s.mix.cm, round(s.mix.cmHours)], ['Preventive / Inspection (PM)', s.mix.pm, round(s.mix.pmHours)],
        ...(s.mix.other ? [['Other', s.mix.other, 0] as Cell[]] : [])],
      totals: [['Total', s.mix.cm + s.mix.pm + s.mix.other, round(s.mix.cmHours + s.mix.pmHours)]] },
    { name: 'Problem Machines', columns: ['Machine Code', 'Machine', 'Breakdowns', 'Downtime Hours'], rows: machineRows,
      totals: [['Total', '', sum(machineRows, 2), round(sum(machineRows, 3))]] },
    { name: 'Failure Categories', columns: ['Failure Category', 'Breakdowns', 'Downtime Hours'], rows: categoryRows,
      totals: [['Total', sum(categoryRows, 1), round(sum(categoryRows, 2))]] },
    { name: 'Root Causes', columns: ['Root Cause', 'Breakdowns', 'Downtime Hours'], rows: rootRows,
      totals: [['Total', sum(rootRows, 1), round(sum(rootRows, 2))]] },
    { name: 'Technician Workload', columns: ['Name', 'Type', 'Assigned', 'Completed', 'Open', 'Work Hours'], rows: workRows, totals: [] },
    { name: 'Open Job Cards', columns: ['Job Card', 'Machine', 'Priority', 'Status', 'Type', 'Age Hours'],
      rows: s.queue.map(q => [q.jobCardNo, q.machine, q.priority, q.status.replace(/_/g, ' '), q.type, round(q.ageHours)]), totals: [] },
    { name: 'PM Watchlist', columns: ['Machine', 'PM Plan', 'Scheduled Date', 'Status', 'Days'],
      rows: s.watchlist.map(w => [w.machine, w.plan, w.date, w.status, w.days]), totals: [] },
    { name: 'Monthly MTTR & MTBF', columns: ['Month', 'Breakdowns', 'Repairs', 'MTTR (h)', 'MTBF (h)', 'Downtime (h)', 'Planned Hours Lost', 'Availability %'],
      rows: s.trend.map(r => [r.month, r.breakdowns, r.repairs, round(r.mttr), round(r.mtbf), round(r.downtime), round(r.lost), round(r.availability)]),
      totals: [] },
    matrixSheet('Department Reliability', s.departments, true),
    matrixSheet('Machine Reliability', s.reliability, false),
    // Quantities stay per unit; only the PKR cost column is totalled.
    { name: 'Spare Parts', columns: ['Part Code', 'Part', 'Unit', 'Quantity', 'Cost PKR', 'Job Cards'], rows: partRows,
      totals: [['Total', '', '', '', round(sum(partRows, 4)), '']] },
  ];
}

function matrixSheet(name: string, rows: ReliabilityRow[], departments: boolean): Sheet {
  const body: Cell[][] = rows.map(r => [
    ...(departments ? [r.name, r.machines ?? 0] : [r.code || '—', r.name, r.department, r.plan?.replace('Plan: ', '') ?? '—']),
    r.breakdowns, round(r.downtime), round(r.hours), round(r.lost), round(r.mttr), round(r.mtbf), round(r.availability), round(r.partsCost),
  ]);
  const lead = departments ? 2 : 4;
  return {
    name,
    columns: [...(departments ? ['Department', 'Machines'] : ['Machine Code', 'Machine', 'Department', 'Shift Plan']),
      'Breakdowns', 'Total Downtime (h)', 'Planned Hours', 'Planned Hours Lost', 'MTTR (h)', 'MTBF (h)', 'Availability %', 'Spare Parts Cost (PKR)'],
    rows: body,
    totals: [['Total', ...Array(lead - 1).fill(''), sum(body, lead), round(sum(body, lead + 1)), round(sum(body, lead + 2)), round(sum(body, lead + 3)), '', '', '', round(sum(body, lead + 7))]],
  };
}

function excel(data: Sheet[], caption: string, file: string) {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const links = (values: string[]) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    values.map((path, i) => '<Relationship Id="r' + i + '" Target="' + path + '" Type="' + rel + '/' +
      (path.includes('workbook') ? 'officeDocument' : path.includes('styles') ? 'styles' : 'worksheet') + '"/>').join('') + '</Relationships>';
  const files = data.map((sheet, index) => {
    const widths = sheet.columns.map(c => c.length + 5);
    const row = (cells: Cell[], bold = false) => '<row>' + cells.map((v, i) => {
      if (cells.length > 1) widths[i] = Math.min(80, Math.max(widths[i] ?? 10, String(show(v)).length + 4));
      const start = '<c s="' + Number(bold) + '"';
      return typeof v === 'number' ? start + '><v>' + Number(v.toFixed(2)) + '</v></c>'
        : start + ' t="inlineStr"><is><t>' + escape(String(v).slice(0, 32767)) + '</t></is></c>';
    }).join('') + '</row>';
    const rows = [row([sheet.name], true), row([caption]), row(sheet.columns, true),
      ...sheet.rows.map(r => row(r)), ...sheet.totals.map(r => row(r, true))].join('');
    const cols = widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('');
    return { name: 'xl/worksheets/sheet' + index + '.xml', content: '<worksheet xmlns="' + main + '"><cols>' + cols +
      '</cols><sheetData>' + rows + '</sheetData></worksheet>' };
  });
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const zip = buildZipUint8Array([
    ...files,
    { name: '[Content_Types].xml', content: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="' + types + 'sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="' + types + 'styles+xml"/>' +
      files.map(f => '<Override PartName="/' + f.name + '" ContentType="' + types + 'worksheet+xml"/>').join('') + '</Types>' },
    { name: '_rels/.rels', content: links(['xl/workbook.xml']) },
    { name: 'xl/_rels/workbook.xml.rels', content: links([...files.map(f => f.name.slice(3)), 'styles.xml']) },
    { name: 'xl/workbook.xml', content: '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
      data.map((d, i) => '<sheet name="' + escape(d.name) + '" sheetId="' + (i + 1) + '" r:id="r' + i + '"/>').join('') + '</sheets></workbook>' },
    { name: 'xl/styles.xml', content: '<styleSheet xmlns="' + main + '"><fonts count="2"><font/><font><b/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>' +
      '<cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>' },
  ]);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: types + 'sheet' }));
  link.download = file + '.xlsx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export async function exportMaintenance(mode: Mode, snapshot: Snapshot, summary: Summary) {
  const f = snapshot.filters;
  const caption = [f.period + ' · ' + snapshot.from + ' to ' + snapshot.to, f.division === 'All' ? 'All Divisions' : divisions[f.division], stamp(new Date())].join(' · ');
  return exportSheets(mode, sheets(summary), caption, TITLE, FILE);
}

/** Excel, PDF or Print View of any set of sheets. */
export async function exportSheets(mode: Mode, data: Sheet[], caption: string, title: string, file: string) {
  if (mode === 'excel') return excel(data, caption, file);
  if (mode === 'print') {
    const tr = (cells: Cell[]) => '<tr>' + cells.map(v => '<td>' + escape(show(v)) + '</td>').join('') + '</tr>';
    return printHtmlContent(title, '<style>@page{size:A4 landscape}table{width:100%;border-collapse:collapse;font-size:10px;font-variant-numeric:tabular-nums}td{padding:4px;border:1px solid currentColor;overflow-wrap:anywhere}thead,.totals{font-weight:700}tr{break-inside:avoid}</style>' +
      escape(caption) + data.map(d => '<h2>' + escape(d.name) + '</h2><table><thead>' + tr(d.columns) + '</thead><tbody>' +
        d.rows.map(tr).join('') + '</tbody><tbody class="totals">' + d.totals.map(tr).join('') + '</tbody></table>').join(''));
  }
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt' });
  data.forEach((d, i) => {
    if (i) pdf.addPage();
    pdf.setFontSize(15).text(title + ' · ' + d.name, 24, 28);
    pdf.setFontSize(9).text(caption, 24, 46);
    autoTable(pdf, { head: [d.columns], body: d.rows.map(r => r.map(v => String(show(v)))), foot: d.totals.map(r => r.map(v => String(show(v)))),
      theme: 'plain', startY: 58, margin: 24, styles: { fontSize: 8, cellPadding: 4 },
      footStyles: { fontStyle: 'bold' }, showFoot: 'lastPage', rowPageBreak: 'avoid' });
  });
  pdf.save(file + '.pdf');
}
