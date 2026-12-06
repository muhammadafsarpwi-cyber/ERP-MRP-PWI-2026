import { getCompanyName } from '../../utils/companyProfile';
import { buildZipUint8Array } from '../../utils/openingStockSpreadsheet';
import { triggerDownloadBlob } from '../../utils/storeIssueExport';
import { renderWhatsAppTemplate } from '../../utils/whatsappTemplateRenderer';

export const importCategories = {
  PE_LINER: 'PE Liner', TOOLING: 'Imported Tooling', OTHER_IMPORTED: 'Other Imported Materials',
} as const;

export type ImportCategory = keyof typeof importCategories;

export interface ImportDemandRow {
  itemId: string;
  itemCode: string;
  name: string;
  division: string | null;
  divisionId: string | null;
  category: ImportCategory;
  baseUom: string;
  asOf: string;
  leadDate: string;
  leadMonths: number;
  safetyMonths: number;
  gramsPerMeter: number | null;
  manualForecast: number | null;
  available: number;
  availableMeters: number | null;
  totalIncoming: number;
  incomingMeters: number | null;
  datedIncoming: number;
  incoming: Array<{ poCode: string; eta: string | null; quantity: number | null; meters: number | null; orderedUnit: string; pendingOrdered: number }>;
  monthly: number | null;
  monthlyMeters: number | null;
  source: 'Manual' | 'Production' | 'Store Issues' | null;
  monthsCover: number | null;
  daysCover: number | null;
  target: number | null;
  projectedBalance: number | null;
  reorder: number | null;
  reorderMeters: number | null;
  alert: 'Order Today' | 'Healthy' | 'Forecast Required' | 'Review UOM';
}

const numberFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 4 });
export function formatDemandNumber(value: number | null, digits = 4): string {
  return value === null ? '—' : digits === 4 ? numberFormat.format(value) : value.toLocaleString('en', { maximumFractionDigits: digits });
}

export function buildImportDemandWhatsApp(rows: ImportDemandRow[], scope: string): string {
  const prioritized = [...rows].sort((a, b) => Number(b.alert === 'Order Today') - Number(a.alert === 'Order Today'));
  const lines = prioritized.slice(0, 15).map((row) => {
    const qty = (base: number | null, meters: number | null) => `${formatDemandNumber(base)} ${row.baseUom}${meters === null || row.baseUom === 'M' ? '' : ` / ${formatDemandNumber(meters, 2)} M`}`;
    return `*${row.itemCode} — ${row.name}*\nAvailable ${qty(row.available, row.availableMeters)} · Incoming ${qty(row.totalIncoming, row.incomingMeters)}\n${row.alert}${row.reorder === null ? '' : ` · Reorder ${qty(row.reorder, row.reorderMeters)}`}`;
  });
  return renderWhatsAppTemplate('*{company}*\n*PE Liner & Import Demand*\n{scope}\nAs of {date}\n\n{lines}{more}', {
    company: getCompanyName(), scope, date: rows[0]?.asOf ?? '', lines: lines.join('\n\n'),
    more: rows.length > lines.length ? `\n\n${rows.length - lines.length} more items in the Excel report.` : '',
  });
}

function xml(value: string): string {
  return value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function worksheet(rows: Array<Array<string | number | null>>, columns: number): string {
  const body = rows.map((row, i) => `<row r="${i + 1}">${row.map((value, j) => {
    if (value === null) return '';
    const ref = `${String.fromCharCode(65 + j)}${i + 1}`;
    return typeof value === 'number'
      ? `<c r="${ref}" s="2"><v>${value}</v></c>`
      : `<c r="${ref}" t="inlineStr" s="${i < 4 ? 1 : 0}"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
  }).join('')}</row>`).join('');
  return `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="21" customWidth="1"/><col min="2" max="2" width="43" customWidth="1"/><col min="3" max="${columns}" width="21" customWidth="1"/></cols><sheetData>${body}</sheetData><autoFilter ref="A4:${String.fromCharCode(64 + columns)}${rows.length}"/></worksheet>`;
}

export function downloadImportDemandExcel(rows: ImportDemandRow[], scope: string): void {
  const reportDate = rows[0]?.asOf ?? '';
  const header = [[getCompanyName()], ['PE Liner & Import Demand'], [`${scope} | As of ${reportDate}`]];
  const plan = [
    ...header,
    ['Item Code', 'Item', 'Division', 'Category', 'Base UOM', 'Grams per Meter', 'Available', 'Available Meters', 'Incoming', 'Incoming Meters', 'Incoming by Lead Date', 'Monthly Forecast', 'Monthly Meters', 'Forecast Source', 'Months Cover', 'Days Cover', 'Lead Date', 'Stock Target', 'Projected Balance', 'Reorder', 'Reorder Meters', 'Alert'],
    ...rows.map((r) => [r.itemCode, r.name, r.division, importCategories[r.category], r.baseUom, r.gramsPerMeter, r.available, r.availableMeters, r.totalIncoming, r.incomingMeters, r.datedIncoming, r.monthly, r.monthlyMeters, r.source, r.monthsCover, r.daysCover, r.leadDate, r.target, r.projectedBalance, r.reorder, r.reorderMeters, r.alert]),
  ];
  const receipts = [
    ...header,
    ['Item Code', 'Purchase Order', 'ETA', 'Pending', 'Ordered UOM', 'Pending in Base UOM', 'Base UOM', 'Pending Meters'],
    ...rows.flatMap((r) => r.incoming.map((p) => [r.itemCode, p.poCode, p.eta, p.pendingOrdered, p.orderedUnit, p.quantity, r.baseUom, p.meters])),
  ];
  const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const zip = buildZipUint8Array([
    { name: '[Content_Types].xml', content: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: '_rels/.rels', content: `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: `<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><sheets><sheet name="Demand and Balance" sheetId="1" r:id="rId1"/><sheet name="Incoming Orders" sheetId="2" r:id="rId2"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${office}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${office}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', content: `<styleSheet xmlns="${spreadsheet}"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.######"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>` },
    { name: 'xl/worksheets/sheet1.xml', content: worksheet(plan, 22) },
    { name: 'xl/worksheets/sheet2.xml', content: worksheet(receipts, 8) },
  ]);
  triggerDownloadBlob(new Blob([Uint8Array.from(zip).buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Import-Demand-${reportDate}.xlsx`);
}
