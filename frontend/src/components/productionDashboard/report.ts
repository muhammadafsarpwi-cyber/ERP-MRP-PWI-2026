import { buildZipUint8Array } from '../../utils/openingStockSpreadsheet';
import { printHtmlContent } from '../../utils/printTemplates';
import { divisions, fmt, pct, ratio, stamp, type Snapshot, type Summary, type View } from './model';

import type { Analysis } from './downtime';

type Cell = string | number;
type Sheet = { name: string; columns: string[]; rows: Cell[][]; totals: Cell[][] };
export type Mode = 'excel' | 'pdf' | 'print';
const show = (v: Cell) => typeof v === 'number' ? fmt(v) : v;
const escape = (v: Cell) => String(v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function sheets(snapshot: Snapshot, s: Summary, view: View): Sheet[] {
  const totals = s.units.map(b => [divisions[b.division], 'Total', b.unit, b.actual, b.target || '—',
    b.target ? Math.max(0, b.target - b.actual) : '—', pct(ratio(b.actual, b.target)), b.scrap]);
  const stages: Sheet = {
    name: 'Department Targets',
    columns: ['Division', 'Stage / Dept', 'Unit', 'Actual Qty', 'Target Qty', 'Remaining Gap', 'Achievement %', 'Scrap'],
    rows: s.stages.map(b => [divisions[b.division], b.stage, b.unit || '—', b.days.size ? b.actual : '—', b.target || '—',
      b.target ? Math.max(0, b.target - b.actual) : '—', pct(ratio(b.actual, b.target)), b.days.size ? b.scrap : '—']),
    totals,
  };
  if (view === 'Department Targets') return [stages];
  const register: Sheet = {
    name: 'Machine Output',
    columns: ['Division', 'Production Date', 'Machine Code', 'Stage / Dept', 'Item', 'Shift', 'Unit', 'Actual Qty',
      'Target Qty', 'Achievement %', 'Operator', 'Timestamp PKT'],
    rows: snapshot.lines.map(l => [divisions[l.division], l.date, l.machine, l.stage, l.item, l.shift, l.unit, l.actual,
      l.target || '—', pct(ratio(l.actual, l.target)), l.operator, l.timestamp]),
    totals: s.units.map(b => [divisions[b.division], 'Total', '', '', '', '', b.unit, b.actual, b.target || '—',
      pct(ratio(b.actual, b.target)), '', '']),
  };
  if (view === 'Machine Output') return [register];
  return [{
    name: 'Overview', columns: ['Division', 'Unit', 'Actual Qty', 'Active Days', 'Average Daily Output', 'Achievement %', 'Rejection Rate %'],
    rows: [], totals: s.units.map(b => [divisions[b.division], b.unit, b.actual, b.days.size, b.actual / b.days.size,
      pct(ratio(b.actual, b.target)), pct(ratio(b.scrap, b.actual + b.scrap))]),
  }, stages, register];
}

function excel(data: Sheet[], caption: string) {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const links = (values: string[]) => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    values.map((path, i) => '<Relationship Id="r' + i + '" Target="' + path + '" Type="' + rel + '/' +
      (path.includes('workbook') ? 'officeDocument' : path.includes('styles') ? 'styles' : 'worksheet') + '"/>').join('') + '</Relationships>';
  const files = data.map((sheet, index) => {
    const widths = sheet.columns.map(c => c.length + 5);
    const row = (cells: Cell[], bold = false) => '<row>' + cells.map((v, i) => {
      if (cells.length > 1) widths[i] = Math.min(80, Math.max(widths[i], show(v).length + 4));
      const start = '<c s="' + Number(bold) + '"';
      return typeof v === 'number' ? start + '><v>' + Number(v.toFixed(2)) + '</v></c>'
        : start + ' t="inlineStr"><is><t>' + escape(v.slice(0, 32767)) + '</t></is></c>';
    }).join('') + '</row>';
    const rows = [row([sheet.name], true), row([caption]), row(sheet.columns, true),
      ...sheet.rows.map(r => row(r)), ...sheet.totals.map(r => row(r, true))].join('');
    const cols = widths.map((w, i) => '<col min="' + (i+1) + '" max="' + (i+1) + '" width="' + w + '" customWidth="1"/>').join('');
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
      data.map((d,i) => '<sheet name="' + d.name + '" sheetId="' + (i+1) + '" r:id="r' + i + '"/>').join('') + '</sheets></workbook>' },
    { name: 'xl/styles.xml', content: '<styleSheet xmlns="' + main + '"><fonts count="2"><font/><font><b/></font></fonts>' +
      '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
      '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>' +
      '<cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>' },
  ]);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: types + 'sheet' }));
  link.download = 'Production-2027.xlsx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function downtimeSheets(d: Analysis): Sheet[] {
  const totals = d.filteredHours;
  const reasons: Sheet = {
    name: 'Downtime by Reason',
    columns: ['Reason', 'Hours', 'Minutes', 'Share'],
    rows: d.filteredReasons.map(r => [r.name, r.hours, r.hours * 60, pct(ratio(r.hours, totals))]),
    totals: [['Total', totals, totals * 60, '100%']],
  };
  const log: Sheet = d.events ? {
    name: 'Downtime Events',
    columns: ['Division', 'Date', 'Shift', 'Machine', 'Stage', 'Reason', 'Remarks', 'Hours', 'Minutes', 'Operator'],
    rows: d.rows.map(r => [divisions[r.division], r.date, r.shift, r.machine, r.stage, r.category, r.note,
      r.hours, r.hours * 60, r.operator]),
    totals: [['Total', '', '', '', '', '', '', totals, totals * 60, '']],
  } : {
    name: 'Downtime by Machine',
    columns: ['Division', 'Machine', 'Stage', 'Downtime by Reason', 'Events', 'Hours', 'Minutes'],
    rows: d.machines.map(m => [divisions[m.division], m.machine, m.stages,
      m.reasons.map(r => r.name + ' (' + fmt(r.hours) + ' h)').join(' · '), m.count, m.hours, m.hours * 60]),
    totals: [['Total', '', '', '', d.rows.length, totals, totals * 60]],
  };
  return [reasons, log];
}

export async function exportReport(mode: Mode, snap: Snapshot, summary: Summary, view: View, downtime?: Analysis) {
  const data = downtime ? downtimeSheets(downtime) : sheets(snap, summary, view);
  const f = snap.filters;
  const caption = [f.from + ' to ' + f.to, f.division === 'All' ? 'All Divisions' : divisions[f.division],
    f.shift === 'All' ? 'All Shifts' : f.shift, stamp(new Date())].join(' · ');
  return exportSheets(mode, data, caption);
}

export async function exportSheets(mode: Mode, data: Sheet[], caption: string) {
  if (mode === 'excel') return excel(data, caption);
  if (mode === 'print') {
    const tr = (cells: Cell[]) => '<tr>' + cells.map(v => '<td>' + escape(show(v)) + '</td>').join('') + '</tr>';
    return printHtmlContent('Production 2027 Dashboard', '<style>@page{size:A4 landscape}table{width:100%;border-collapse:collapse;font-size:10px;font-variant-numeric:tabular-nums}td{padding:4px;border:1px solid currentColor;overflow-wrap:anywhere}thead,.totals{font-weight:700}tr{break-inside:avoid}</style>' +
      escape(caption) + data.map(d => '<h2>' + d.name + '</h2><table><thead>' + tr(d.columns) + '</thead><tbody>' +
        d.rows.map(tr).join('') + '</tbody><tbody class="totals">' + d.totals.map(tr).join('') + '</tbody></table>').join(''));
  }
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt' });
  data.forEach((d,i) => {
    if (i) pdf.addPage();
    pdf.setFontSize(15).text('Production 2027 Dashboard · ' + d.name, 24, 28);
    pdf.setFontSize(9).text(caption, 24, 46);
    autoTable(pdf, { head: [d.columns], body: d.rows.map(r => r.map(show)), foot: d.totals.map(r => r.map(show)),
      theme: 'plain', startY: 58, margin: 24, styles: { fontSize: 8, cellPadding: 4 },
      footStyles: { fontStyle: 'bold' }, showFoot: 'lastPage', rowPageBreak: 'avoid' });
  });
  pdf.save('Production-2027.pdf');
}
