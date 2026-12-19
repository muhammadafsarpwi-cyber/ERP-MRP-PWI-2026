import { buildZipUint8Array } from './openingStockSpreadsheet';

export const issueGroups = ['PE Liner', 'Chemicals', 'Tooling & Spares'] as const;
export type IssueGroup = typeof issueGroups[number] | 'Other';

export function issueGroup(name?: string, category?: string, type?: string): IssueGroup {
  const text = [category, type, name].join(' ').replace(/[_-]+/g, ' ');
  if (/\bPE\s*LINER/i.test(text)) return 'PE Liner';
  if (/\b(chemicals?|acids?|brighteners?|hcl|borax|electro\s*cleaner)\b/i.test(text)) return 'Chemicals';
  if (/\b(tooling|spares?|bearings?|dies?|punch(?:es)?)\b/i.test(text)) return 'Tooling & Spares';
  return 'Other';
}

export function equivalentMeters(quantity: number, unit?: string, weight?: number | null, grams?: number | null) {
  if (unit?.trim().toUpperCase() !== 'KG') return null;
  const gpm = Number(grams);
  const kgpm = Number(weight);
  const meters = Number.isFinite(gpm) && gpm > 0 ? (quantity * 1000) / gpm
    : Number.isFinite(kgpm) && kgpm > 0 ? quantity / kgpm : null;
  return Number.isFinite(meters) ? meters : null;
}

// Round only for display. Consumption totals accumulate unrounded lengths.
export const displayMeters = (meters: number) => Math.abs(meters) < 1 ? meters : Math.round(meters);

export function meterSuffix(quantity: number, unit?: string, weight?: number | null, grams?: number | null) {
  const meters = equivalentMeters(quantity, unit, weight, grams);
  return meters == null ? '' : ` (${formatSin(displayMeters(meters))} M)`;
}

export function issueItemSummary(lines: StoreIssueExportLine[]) {
  return lines.map(l => {
    const qty = Number(l.quantity ?? 0);
    const stock = l.remainingStock == null ? '' : meterSuffix(l.remainingStock, l.uomCode, l.weightPerMeter, l.gramsPerMeter);
    const available = stock ? ` · Stock: ${formatSin(Number(l.remainingStock))} KG${stock}` : '';
    return `${l.itemCode || ''} ${l.itemName || ''} (${formatSin(qty)} ${l.uomCode || ''}${meterSuffix(qty, l.uomCode, l.weightPerMeter, l.gramsPerMeter)})${available}`.trim();
  }).join(' | ');
}

export interface StoreIssueExportLine {
  gramsPerMeter?: number | null;
  weightPerMeter?: number | null;
  remainingStock?: number;
  group?: IssueGroup;
  itemId?: string;
  uomId?: string;
  lineNumber?: number;
  itemCode?: string;
  itemName?: string;
  quantity?: number;
  uomCode?: string;
  oldReturnedScrapQty?: number | null;
  oldReturnedHoldingQty?: number | null;
  oldReturnedQty?: number | null;
  oldItemReturnedQty?: number;
  /** SCRAP (damaged) or HOLDING (reusable, stocked back into the store). */
  oldItemReturnCondition?: 'SCRAP' | 'HOLDING' | string | null;
  unitCost?: number | null;
  totalCost?: number | null;
  remarks?: string | null;
}

export type ReturnFields = Pick<StoreIssueExportLine, 'oldReturnedScrapQty' | 'oldReturnedHoldingQty' |
  'oldReturnedQty' | 'oldItemReturnedQty' | 'oldItemReturnCondition'>;

// Explicit zeros clear a legacy return. Never add the legacy total to split fields.
export function returnQuantities(line: ReturnFields) {
  const split = line.oldReturnedScrapQty != null || line.oldReturnedHoldingQty != null;
  const legacy = Number(line.oldItemReturnedQty ?? line.oldReturnedQty ?? 0);
  const reusable = line.oldItemReturnCondition === 'HOLDING';
  const scrap = split ? Number(line.oldReturnedScrapQty ?? 0) : reusable ? 0 : legacy;
  const holding = split ? Number(line.oldReturnedHoldingQty ?? 0) : reusable ? legacy : 0;
  const condition: 'SCRAP' | 'HOLDING' | undefined = holding && !scrap ? 'HOLDING' : scrap && !holding ? 'SCRAP' : undefined;
  return {
    oldReturnedScrapQty: scrap, oldReturnedHoldingQty: holding,
    oldItemReturnedQty: Number((scrap + holding).toFixed(4)), oldItemReturnCondition: condition,
  };
}

/**
 * Old returned quantity of a SIN split by condition. Lines without a condition
 * (and a header total without lines) count as Scrap, which is how they posted.
 */
export function splitOldReturned(r: Pick<StoreIssueExportRow, 'lines' | 'totalOldReturnedQty'>): {
  scrap: number;
  holding: number;
} {
  const lines = r.lines || [];
  if (lines.length === 0) return { scrap: Number(r.totalOldReturnedQty || 0), holding: 0 };
  let scrap = 0;
  let holding = 0;
  for (const l of lines) {
    const quantities = returnQuantities(l);
    scrap += quantities.oldReturnedScrapQty;
    holding += quantities.oldReturnedHoldingQty;
  }
  return { scrap: Number(scrap.toFixed(4)), holding: Number(holding.toFixed(4)) };
}

/** "2 Scrap · 1 Holding (Reusable)", or "—" when no old part was returned. */
export function formatOldReturnedSplit(
  r: Pick<StoreIssueExportRow, 'lines' | 'totalOldReturnedQty'>,
  fmt: (n: number) => string = (n) => Number(n.toFixed(2)).toLocaleString('en-US'),
): string {
  const { scrap, holding } = splitOldReturned(r);
  const parts = [scrap > 0 ? `${fmt(scrap)} Scrap` : '', holding > 0 ? `${fmt(holding)} Holding (Reusable)` : ''].filter(Boolean);
  return parts.join(' · ') || '—';
}

/**
 * Purpose and remarks joined with " | " without repeating a phrase: segments
 * that are equal to, or contained in, another segment are dropped
 * ("New Setting" + "New Setting Part Change" -> "New Setting Part Change").
 */
export function joinPurposeRemarks(...parts: Array<string | null | undefined>): string {
  const segs = parts
    .flatMap((p) => String(p ?? '').split(/\s*\|\s*/))
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const norm = segs.map((s) => s.toLowerCase());
  const kept = segs.filter((_, i) =>
    !norm.some((other, j) => j !== i && other.includes(norm[i]) && (other.length > norm[i].length || j < i)),
  );
  return kept.join(' | ');
}

export interface StoreIssueExportRow {
  stockLocationId?: string;
  id?: string;
  departmentId?: string;
  issueNumber: string;
  issueDate: string;
  status: string;
  divisionName?: string;
  storeName?: string;
  sectionName?: string;
  departmentName?: string;
  machineAllocation?: string;
  operatorName?: string;
  shiftInchargeName?: string;
  storeInchargeName?: string;
  totalOldReturnedQty?: number;
  purpose?: string;
  remarks?: string;
  lineCount?: number;
  itemSummary?: string;
  lines?: StoreIssueExportLine[];
}

function escXml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetters(colIdxZeroBased: number): string {
  let n = colIdxZeroBased + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export const formatSin = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });
export const sinTimestamp = (now = new Date()) => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(now) + ' PKT';

export const issueCost = (line: StoreIssueExportLine) => {
  const amount = line.totalCost ?? (line.unitCost == null ? null : line.unitCost * Number(line.quantity ?? 0));
  return amount != null && Number.isFinite(amount) ? amount : null;
};

export interface Consumption {
  key: string;
  code: string;
  name: string;
  unit: string;
  issued: number;
  meters: number | null;
  remainingStock: number | null;
  stockMeters: number | null;
  holding: number;
  scrap: number;
  cost: number;
  vouchers: number;
}

export const consumptionHeaders = ['Item Code', 'Item Name', 'UOM', 'Total Issued Qty', 'Equivalent (M)', 'Holding Returned',
  'Scrap Returned', 'Total Cost (PKR)', 'Vouchers Count', 'Remaining Stock', 'Stock Equivalent (M)'];

export function summarizeIssues(rows: StoreIssueExportRow[]) {
  const items = new Map<string, Consumption>();
  const seenBalances = new Set<string>();
  const groups: Record<IssueGroup, number> = { 'PE Liner': 0, Chemicals: 0, 'Tooling & Spares': 0, Other: 0 };
  let meters: number | null = null;
  let linerMeters: number | null = null;
  const departments = new Map<string, { name: string; cost: number; lines: number }>();
  const units = new Map<string, { issued: number; holding: number; scrap: number }>();
  let cost = 0, lines = 0, unpriced = 0, posted = 0;
  for (const row of rows) {
    if (row.status !== 'POSTED') continue;
    posted++;
    const name = row.departmentName || row.sectionName || 'Unassigned';
    const deptKey = row.departmentId || name;
    const dept = departments.get(deptKey) ?? { name, cost: 0, lines: 0 };
    const seen = new Set<string>();
    for (const line of row.lines ?? []) {
      const unit = line.uomCode?.trim().toUpperCase() || 'Unknown';
      const key = JSON.stringify([line.itemId || line.itemCode || line.itemName, line.uomId || unit]);
      const item = items.get(key) ?? {
        key, code: line.itemCode || '—', name: line.itemName || 'Unnamed item', unit,
        issued: 0, meters: null, remainingStock: null, stockMeters: null, holding: 0, scrap: 0, cost: 0, vouchers: 0,
      };
      const total = units.get(unit) ?? { issued: 0, holding: 0, scrap: 0 };
      const issued = Number(line.quantity) || 0;
      const returned = returnQuantities(line);
      const value = issueCost(line);
      if (value === null) unpriced++;
      const group = line.group ?? issueGroup(line.itemName);
      groups[group] += value ?? 0;
      const length = equivalentMeters(issued, unit, line.weightPerMeter, line.gramsPerMeter);
      if (length != null) {
        item.meters = (item.meters ?? 0) + length;
        meters = (meters ?? 0) + length;
        if (group === 'PE Liner') linerMeters = (linerMeters ?? 0) + length;
      }
      // Each voucher repeats the current warehouse balance, not a stock movement.
      const balanceKey = JSON.stringify([key, row.stockLocationId || row.storeName]);
      if (line.remainingStock != null && !seenBalances.has(balanceKey)) {
        seenBalances.add(balanceKey);
        const balance = Number(line.remainingStock);
        item.remainingStock = (item.remainingStock ?? 0) + balance;
        const stockLength = equivalentMeters(balance, unit, line.weightPerMeter, line.gramsPerMeter);
        if (stockLength != null) item.stockMeters = (item.stockMeters ?? 0) + stockLength;
      }
      item.issued += issued;
      item.scrap += returned.oldReturnedScrapQty;
      item.holding += returned.oldReturnedHoldingQty;
      total.issued += issued;
      total.scrap += returned.oldReturnedScrapQty;
      total.holding += returned.oldReturnedHoldingQty;
      item.cost += value ?? 0;
      dept.cost += value ?? 0;
      dept.lines++;
      cost += value ?? 0;
      lines++;
      if (!seen.has(key)) item.vouchers++;
      seen.add(key);
      items.set(key, item);
      units.set(unit, total);
    }
    if (dept.lines) departments.set(deptKey, dept);
  }
  const quantities = (field: 'issued' | 'holding' | 'scrap') => Array.from(units)
    .filter(([, values]) => values[field] !== 0)
    .map(([unit, values]) => `${formatSin(values[field])} ${unit}`).join(' · ') || '0';
  const top = Array.from(departments.values()).sort((a, b) => b.cost - a.cost || b.lines - a.lines)[0];
  return { items: Array.from(items.values()).sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name)),
    groups, meters, linerMeters, departments: Array.from(departments.values()),
    posted, cost, lines, unpriced, top, issued: quantities('issued'), holding: quantities('holding'), scrap: quantities('scrap') };
}

type Cell = string | number | null | undefined;
export function consumptionCells(item: Consumption) {
  return [item.code, item.name, item.unit, item.issued, item.meters == null ? '—' : displayMeters(item.meters),
    item.holding, item.scrap, item.cost, item.vouchers, item.remainingStock ?? '—',
    item.stockMeters == null ? '—' : displayMeters(item.stockMeters)];
}

function cleanText(value: Cell) {
  return String(value ?? '').replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .slice(0, 32767).replace(/[\uD800-\uDBFF]$/, '');
}

const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';

function worksheet(headers: string[], body: Cell[][], totals: Cell[], note: string) {
  const widths = headers.map(h => h.length + 5);
  const rowXml = (cells: Cell[], index: number, bold: boolean) => {
    const content = cells.map((value, col) => {
      const ref = colIndexToLetters(col) + index;
      const text = cleanText(value);
      if (cells.length > 1) widths[col] = Math.min(80, Math.max(widths[col], text.length + 3));
      if (typeof value === 'number' && Number.isFinite(value)) {
        return `<c r="${ref}" s="${bold ? 3 : 2}" t="n"><v>${Number(value.toFixed(2))}</v></c>`;
      }
      const safe = escXml(text.replace(/_x[0-9a-f]{4}_/gi, match => '_x005F_' + match.slice(1)));
      return `<c r="${ref}" s="${bold ? 1 : 0}" t="inlineStr"><is><t xml:space="preserve">${safe}</t></is></c>`;
    }).join('');
    return `<row r="${index}">${content}</row>`;
  };
  const last = body.length + 1;
  const end = colIndexToLetters(headers.length - 1);
  const data = [rowXml(headers, 1, true), ...body.map((cells, i) => rowXml(cells, i + 2, false)),
    rowXml(totals, last + 1, true), rowXml([note], last + 2, false)].join('');
  const columns = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  return `<worksheet xmlns="${main}"><dimension ref="A1:${end}${last + 2}"/>
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols>${columns}</cols><sheetData>${data}</sheetData>
    ${body.length ? `<autoFilter ref="A1:${end}${last}"/>` : ''}
    <pageSetup paperSize="9" orientation="landscape"/></worksheet>`;
}

export function buildStoreIssuesXlsxBlob(rows: StoreIssueExportRow[], filters = 'All store issues'): Blob {
  const t = summarizeIssues(rows);
  const note = `${sinTimestamp()} · ${filters} · Posted totals only · ${t.unpriced} lines without cost`;
  const summary = rows.map(r => [
    r.issueNumber, r.issueDate, r.status, r.divisionName, r.storeName, r.sectionName, r.departmentName,
    r.machineAllocation, r.operatorName, r.shiftInchargeName, r.storeInchargeName, r.lines?.length ?? 0,
    r.itemSummary, r.purpose, r.remarks, r.lines?.reduce((sum, line) => sum + (issueCost(line) ?? 0), 0),
    returnedByUnit(r, 'holding'), returnedByUnit(r, 'scrap'),
  ]);
  const excelMeters = (qty: number, line: StoreIssueExportLine) => {
    const length = equivalentMeters(qty, line.uomCode, line.weightPerMeter, line.gramsPerMeter);
    return length == null ? null : displayMeters(length);
  };
  const lines = rows.flatMap(r => (r.lines ?? []).map((l, i) => [
    r.issueNumber, r.issueDate, r.status, l.lineNumber ?? i + 1, l.itemCode, l.itemName, l.quantity, l.uomCode,
    excelMeters(l.quantity ?? 0, l), returnQuantities(l).oldReturnedScrapQty, returnQuantities(l).oldReturnedHoldingQty, l.unitCost, issueCost(l), r.storeName, r.departmentName,
    r.machineAllocation, r.operatorName, r.shiftInchargeName, l.remarks, l.remainingStock,
    l.remainingStock == null ? null : excelMeters(l.remainingStock, l),
  ]));
  const sheets = [
    { name: 'Summary', xml: worksheet(['SIN Number', 'Issue Date', 'Status', 'Division', 'Source Store', 'Section',
      'Department', 'Machine / Allocation', 'Operator', 'Shift Incharge', 'Store Incharge', 'Lines', 'Items Summary',
      'Purpose', 'Remarks', 'Total Cost (PKR)', 'Holding Returned', 'Scrap Returned'], summary,
      [`Posted totals (${t.posted})`, ...Array(10).fill(''), t.lines, '', '', '', t.cost, t.holding, t.scrap], note) },
    { name: 'Line Items', xml: worksheet(['SIN Number', 'Issue Date', 'Status', 'Line', 'Item Code', 'Item Name',
      'Issued Qty', 'UOM', 'Equivalent (M)', 'Scrap Qty', 'Holding Qty', 'Unit Cost (PKR)', 'Total Cost (PKR)', 'Source Store',
      'Department', 'Machine / Allocation', 'Operator', 'Shift Incharge', 'Line Remarks', 'Remaining Stock', 'Stock Equivalent (M)'], lines,
      ['Posted totals', '', '', t.lines, '', '', t.issued, '', t.meters == null ? null : displayMeters(t.meters), t.scrap, t.holding, '', t.cost], note) },
    { name: 'Item Consumption', xml: worksheet(consumptionHeaders, t.items.map(consumptionCells),
      ['Posted totals', '', '', t.issued, t.meters == null ? null : displayMeters(t.meters), t.holding, t.scrap, t.cost, t.posted], note) },
    { name: 'Group Costs', xml: worksheet(['Item Group', 'Total Cost (PKR)'],
      Object.entries(t.groups), ['Posted totals', t.cost], note) },
    { name: 'Department Costs', xml: worksheet(['Department / Section', 'Posted Lines', 'Total Cost (PKR)'],
      t.departments.map(d => [d.name, d.lines, d.cost]), ['Posted totals', t.lines, t.cost], note) },
  ];
  const styles = `<styleSheet xmlns="${main}">
    <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
    <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
    <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="4">${[0, 1, 2, 3].map(i => `<xf numFmtId="${i >= 2 ? 4 : 0}" fontId="${i % 2}" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>`).join('')}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const names = sheets.map(({ name }, i) => escXml(cleanText(name).replace(/[\\/?*:[\]]/g, '').slice(0, 31).replace(/^'+|'+$/g, '') || `Sheet ${i + 1}`));
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const bytes = buildZipUint8Array([
    { name: '[Content_Types].xml', content: `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${types}.styles+xml"/>
      ${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${types}.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', content: `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', content: `<workbook xmlns="${main}" xmlns:r="${rel}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${names.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: `<Relationships xmlns="${pkg}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rIdStyles" Type="${rel}/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', content: styles },
    ...sheets.map((sheet, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, content: sheet.xml })),
  ]);
  return new Blob([bytes as BlobPart], { type: types + '.sheet' });
}
function returnedByUnit(row: StoreIssueExportRow, field: 'holding' | 'scrap') {
  const amounts = new Map<string, number>();
  for (const line of row.lines ?? []) {
    const returned = returnQuantities(line);
    const amount = field === 'holding' ? returned.oldReturnedHoldingQty : returned.oldReturnedScrapQty;
    if (!amount) continue;
    const unit = line.uomCode || '';
    amounts.set(unit, (amounts.get(unit) ?? 0) + amount);
  }
  if (!amounts.size) return 0;
  return Array.from(amounts, ([unit, n]) => `${formatSin(n)} ${unit}`.trim()).join(' · ');
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildStoreIssuesCsv(rows: StoreIssueExportRow[]): string {
  const headers = [
    'SIN Number',
    'Issue Date',
    'Status',
    'Division',
    'Source Store',
    'Destination Section',
    'Destination Department',
    'Machine / Allocation',
    'Operator',
    'Shift Incharge',
    'Store Incharge',
    'Lines',
    'Items Summary',
    'Old Returned Scrap Qty',
    'Old Returned Holding (Reusable) Qty',
    'Purpose / Part Use',
    'Remarks',
  ];
  const lines = [
    headers.map(csvCell).join(','),
    ...rows.map((r) => {

      return [
        r.issueNumber,
        r.issueDate,
        r.status,
        r.divisionName || '',
        r.storeName || '',
        r.sectionName || '',
        r.departmentName || '',
        r.machineAllocation || '',
        r.operatorName || '',
        r.shiftInchargeName || '',
        r.storeInchargeName || '',
        r.lineCount ?? r.lines?.length ?? 0,
        r.itemSummary || '',
        returnedByUnit(r, 'scrap'),
        returnedByUnit(r, 'holding'),
        r.purpose || '',
        r.remarks || '',
      ]
        .map(csvCell)
        .join(',');
    }),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

export function triggerDownloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
