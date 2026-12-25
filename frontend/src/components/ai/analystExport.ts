import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { AnalystCell, AnalystReply, AnalystTable } from '../../services/aiAssistantService';
import { getCompanyName } from '../../utils/companyProfile';
import { buildZipUint8Array } from '../../utils/openingStockSpreadsheet';
import { printHtmlContent } from '../../utils/printTemplates';
import { colLetters, nowPkt } from '../../utils/purchaseOrderListExport';
import { triggerDownloadBlob } from '../../utils/storeIssueExport';
import { cellText, isNumeric } from './analystReply.util';

export type AnalystExportMode = 'excel' | 'pdf' | 'print';

const plain = (markdown: string) => markdown.replace(/\*\*/g, '').replace(/`/g, '').replace(/^#{1,6}\s+/gm, '').trim();
const about = (reply: AnalystReply) => [reply.scope && `Scope: ${reply.scope}`, reply.period && `Period: ${reply.period}`, `Data as of: ${reply.asOf}`].filter(Boolean).join('   |   ');
/** Shown when the table holds only the first of the matching rows. */
const cut = (t: AnalystTable) => (t.matched && t.matched > t.rows.length ? `First ${t.rows.length} of ${t.matched} rows` : '');
const heading = (t: AnalystTable) => [t.title, cut(t)].filter(Boolean).join(' - ');

const xml = (value: unknown) => String(value ?? '')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPES = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

type SheetRow = { cells: AnalystCell[]; bold?: boolean; /** Spans the sheet, so it does not widen the first column. */ wide?: boolean };

function sheetXml(rows: SheetRow[]): string {
  const columns = Math.max(2, ...rows.map((r) => r.cells.length));
  const widths = Array.from({ length: columns }, () => 10);
  const merges: string[] = [];
  const body = rows.map((r, i) => {
    const n = i + 1;
    if (r.wide) merges.push(`<mergeCell ref="A${n}:${colLetters(columns - 1)}${n}"/>`);
    const cells = r.cells.map((v, c) => {
      const ref = `${colLetters(c)}${n}`;
      if (!r.wide) widths[c] = Math.min(60, Math.max(widths[c], String(v ?? '').length + 3));
      if (v === null || v === '') return '';
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}" s="${r.bold ? 3 : 2}"><v>${Math.round(v * 100) / 100}</v></c>`;
      // Inline strings keep user text out of Excel formulas.
      return `<c r="${ref}" s="${r.bold ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    }).join('');
    const lines = r.wide ? String(r.cells[0] ?? '').split('\n').length : 1;
    return `<row r="${n}"${lines > 1 ? ` ht="${Math.min(400, lines * 15)}" customHeight="1"` : ''}>${cells}</row>`;
  }).join('');
  return `<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
    <cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
    <sheetData>${body}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : ''}
    <pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

function workbook(reply: AnalystReply, stamp: string): Blob {
  const top: SheetRow[] = [{ cells: [getCompanyName()], bold: true, wide: true }];
  const used = new Set<string>();
  const sheetName = (title: string) => {
    const base = title.replace(/[\\/?*:[\]']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28) || 'Table';
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 26)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  };
  const sheets = [
    { name: sheetName('Summary'), rows: [
      ...top, { cells: [reply.title], bold: true, wide: true }, { cells: [about(reply)], wide: true }, { cells: [`Exported: ${stamp}`], wide: true }, { cells: [''] },
      { cells: [plain(reply.answer)], wide: true }, { cells: [''] },
      ...reply.kpis.map((k) => ({ cells: [k.label, k.value, k.hint ?? ''] })),
      ...reply.notes.map((n) => ({ cells: [`Note: ${n}`], wide: true })),
    ] as SheetRow[] },
    ...reply.tables.map((t) => ({ name: sheetName(t.title), rows: [
      ...top, { cells: [heading(t)], bold: true, wide: true }, { cells: [about(reply)], wide: true },
      { cells: t.columns.map((c) => (c.kind === 'percent' && !c.label.includes('%') ? `${c.label} %` : c.label)), bold: true },
      ...t.rows.map((r) => ({ cells: t.columns.map((c) => r[c.key] ?? '') })),
      ...(t.totals ?? []).map((r) => ({ cells: t.columns.map((c) => r[c.key] ?? ''), bold: true })),
    ] as SheetRow[] })),
  ];
  const bytes = buildZipUint8Array([
    { name: '[Content_Types].xml', content: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPES}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPES}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${TYPES}.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', content: `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `<Relationships xmlns="${PKG}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', content: `<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4">${[0, 1, 2, 3].map((i) => `<xf numFmtId="${i >= 2 ? 4 : 0}" fontId="${i % 2}" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, content: sheetXml(s.rows) })),
  ]);
  return new Blob([bytes as BlobPart], { type: `${TYPES}.sheet` });
}

/** The built-in PDF fonts only hold Latin letters. */
const latin = (text: string) => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[·•]/g, '-').replace(/…/g, '...').replace(/[^\n\x20-\x7E\u00A0-\u00FF]/g, '').replace(/ {2,}/g, ' ').trim();

function pdf(reply: AnalystReply, stamp: string): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const [left, right, bottom] = [10, 287, 196];
  let y = 12;
  const write = (text: string, size: number, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal').setFontSize(size);
    for (const line of doc.splitTextToSize(latin(text), right - left) as string[]) {
      if (y > bottom) { doc.addPage(); y = 14; }
      doc.text(line, left, y);
      y += size * 0.46;
    }
  };
  write(getCompanyName(), 13, true);
  write(reply.title, 11, true);
  write(`${about(reply)}   |   Exported: ${stamp}`, 8);
  y += 2;
  const answer = plain(reply.answer);
  write(/[\u0600-\u06FF]/.test(answer) ? 'The written answer is in Urdu. Use Print View to include it.' : answer, 9);
  if (reply.kpis.length) {
    autoTable(doc, { startY: y + 1, margin: { left, right: 10 }, theme: 'plain', styles: { fontSize: 9, cellPadding: 1.4 }, bodyStyles: { fontStyle: 'bold', fontSize: 11 }, head: [reply.kpis.map((k) => latin(k.label))], body: [reply.kpis.map((k) => latin(k.value))] });
    y = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;
  }
  for (const t of reply.tables) {
    if (y > bottom - 24) { doc.addPage(); y = 14; }
    y += 2;
    write(heading(t), 10, true);
    autoTable(doc, {
      startY: y, margin: { left, right: 10, bottom: 14 }, theme: 'striped', showFoot: 'lastPage', rowPageBreak: 'avoid',
      head: [t.columns.map((c) => latin(c.label))],
      body: t.rows.map((r) => t.columns.map((c) => latin(cellText(r[c.key], c)))),
      foot: t.totals?.length ? t.totals.map((r) => t.columns.map((c) => (r[c.key] == null ? '' : latin(cellText(r[c.key], c))))) : undefined,
      styles: { fontSize: 8, cellPadding: 1.6, overflow: 'linebreak' },
      headStyles: { fontStyle: 'bold' }, footStyles: { fontStyle: 'bold' },
      columnStyles: Object.fromEntries(t.columns.flatMap((c, i) => (isNumeric(c) ? [[i, { halign: 'right' as const }]] : []))),
      didParseCell: (d) => { if (d.section !== 'body' && isNumeric(t.columns[d.column.index])) d.cell.styles.halign = 'right'; },
    });
    y = (doc as jsPDF & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 5;
  }
  reply.notes.forEach((n) => write(`Note: ${n}`, 8));
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) doc.setPage(i).setFont('helvetica', 'normal').setFontSize(8).text(`Page ${i} of ${pages}`, right, 204, { align: 'right' });
  return doc;
}

function print(reply: AnalystReply, stamp: string): void {
  const table = (t: AnalystTable) => {
    const tr = (r: Record<string, AnalystCell>, total = false) => `<tr${total ? ' class="total"' : ''}>${t.columns.map((c) => `<td${isNumeric(c) ? ' class="n"' : ''}>${total && r[c.key] == null ? '' : xml(cellText(r[c.key], c))}</td>`).join('')}</tr>`;
    return `<h3>${xml(heading(t))}</h3><table class="analyst"><thead><tr>${t.columns.map((c) => `<th${isNumeric(c) ? ' class="n"' : ''}>${xml(c.label)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => tr(r)).join('')}${(t.totals ?? []).map((r) => tr(r, true)).join('')}</tbody></table>`;
  };
  printHtmlContent(xml(reply.title), `<style>
    @page { size: A4 landscape; margin: 10mm; }
    .pwi-print-container { max-width: none; font-variant-numeric: tabular-nums; }
    .analyst { width: 100%; border-collapse: collapse; font-size: 10px; }
    .analyst th, .analyst td { padding: 4px 6px; border-bottom: 1px solid currentColor; text-align: left; }
    .analyst .n { text-align: right; }
    .analyst .total, .analyst th { font-weight: 700; }
    .analyst tr { break-inside: avoid; }
    .analyst-kpis { display: flex; gap: 32px; margin: 12px 0; }
    .analyst-kpis b { display: block; font-size: 15px; }
    </style><h2>${xml(getCompanyName())}</h2><h3>${xml(reply.title)}</h3><p>${xml(about(reply))}   |   Printed: ${stamp}</p>
    <p dir="auto" style="white-space:pre-line">${xml(plain(reply.answer))}</p>
    ${reply.kpis.length ? `<div class="analyst-kpis">${reply.kpis.map((k) => `<div>${xml(k.label)}<b>${xml(k.value)}</b>${xml(k.hint ?? '')}</div>`).join('')}</div>` : ''}
    ${reply.tables.map(table).join('')}${reply.notes.map((n) => `<p>Note: ${xml(n)}</p>`).join('')}`);
}

/** Excel, PDF or print of one answer with every table under it. Returns the file name, or nothing for print. */
export function exportAnalystReply(reply: AnalystReply, mode: AnalystExportMode): string | undefined {
  const { label, stamp } = nowPkt();
  if (mode === 'print') { print(reply, label); return undefined; }
  const name = `PWI-${reply.title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'Answer'}-${stamp}`;
  if (mode === 'excel') { triggerDownloadBlob(workbook(reply, label), `${name}.xlsx`); return `${name}.xlsx`; }
  pdf(reply, label).save(`${name}.pdf`);
  return `${name}.pdf`;
}

const SHARED_ROWS = 15;

/** The answer as a WhatsApp message: bold is one star, and long tables stop after 15 rows. */
export function analystShareText(reply: AnalystReply): string {
  const tables = reply.tables.map((t) => {
    const total = Math.max(t.matched ?? 0, t.rows.length);
    const line = (r: Record<string, AnalystCell>) => t.columns.map((c, i) => (r[c.key] == null || r[c.key] === '' ? '' : i === 0 || c.key === 'unit' || c.key === 'currency' ? cellText(r[c.key], c) : `${c.label} ${cellText(r[c.key], c)}`)).filter(Boolean).join(', ');
    return [`*${t.title}*`, ...t.rows.slice(0, SHARED_ROWS).map((r, i) => `${i + 1}. ${line(r)}`), ...(total > SHARED_ROWS ? [`...and ${total - Math.min(SHARED_ROWS, t.rows.length)} more`] : []), ...(t.totals ?? []).map((r) => `*${line(r)}*`)].join('\n');
  });
  return [
    `*${getCompanyName()}*\n*${reply.title}*`, [reply.scope, reply.period].filter(Boolean).join('\n'),
    reply.answer.replace(/\*\*/g, '*').replace(/`/g, ''), reply.kpis.map((k) => `${k.label}: *${k.value}*`).join('\n'),
    ...tables, reply.notes.map((n) => `Note: ${n}`).join('\n'), `Data as of ${reply.asOf}`,
  ].filter(Boolean).join('\n\n');
}
