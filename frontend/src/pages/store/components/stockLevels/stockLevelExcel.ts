import apiService from '../../../../services/api';
import { buildZipUint8Array, parseOpeningStockFile } from '../../../../utils/openingStockSpreadsheet';
import { triggerDownloadBlob } from '../../../../utils/storeIssueExport';
import { hasOrderLevels, LEAD_TIME_LABEL, MAX_LEAD_TIME_DAYS, suggestedOrderQty } from './stockLevelModel';

// ==================== STATUS ====================

export type StockLevelStatus = 'ALL' | 'MISSING' | 'CONFIGURED';

export const STOCK_LEVEL_STATUS_LABELS: Record<StockLevelStatus, string> = {
  ALL: 'All Items',
  MISSING: 'Missing Reorder / Maximum',
  CONFIGURED: 'Configured',
};

interface Levels { reorderLevel: number; maximumStock: number; status: string }

/** Missing counts active items only. An inactive item without levels needs no attention. */
export function matchesStockLevelStatus(item: Levels, status: StockLevelStatus): boolean {
  if (status === 'ALL') return true;
  const configured = hasOrderLevels(item);
  return status === 'CONFIGURED' ? configured : !configured && item.status === 'ACTIVE';
}

// ==================== EXPORT ====================

export interface StockLevelExportRow {
  itemCode: string;
  itemName: string;
  division: string;
  uom: string;
  availableStock: number;
  minimumStock: number;
  reorderLevel: number;
  maximumStock: number;
  leadTimeDays: number;
  supplierCode: string;
}

const HEADERS = ['Item Code', 'Item Name', 'Division', 'UOM', 'Available Stock', 'Minimum Stock', 'Reorder Level',
  'Maximum Stock', 'Order Qty', LEAD_TIME_LABEL, 'Preferred Supplier Code'];

const escapeXml = (value: string) => value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Cell styles, in the order of `cellXfs` below. */
const STYLE = { text: 0, header: 1, number: 2, numberInput: 3, textInput: 4, wholeInput: 5 };

const fileStamp = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}).format(new Date()).replace(' ', '-').replace(':', '') + '-PKT';

/**
 * Template for the import below: one header row, then one row per item. Only the
 * three levels, the lead time and the supplier code can be edited in Excel. A value
 * that is not set is left blank. Order Qty is a formula, so it follows the levels as they are typed.
 */
export function buildStockLevelsXlsx(rows: StockLevelExportRow[]): Uint8Array {
  const ns = 'http://schemas.openxmlformats.org/';
  const main = `${ns}spreadsheetml/2006/main`;
  const rel = `${ns}officeDocument/2006/relationships`;
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

  const text = (value: string, style: number) =>
    (value ? `<c s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>` : `<c s="${style}"/>`);
  // Levels keep their full value; the cell format shows 2 decimals. A rounded value would import as a change.
  const number = (value: number, style: number) => `<c s="${style}"><v>${value}</v></c>`;
  const level = (value: number, style = STYLE.numberInput) => (value > 0 ? number(value, style) : `<c s="${style}"/>`);

  // The rule of suggestedOrderQty: E is Available Stock, G the Reorder Level and H the Maximum Stock.
  const orderQty = (r: StockLevelExportRow, row: number) =>
    `<c s="${STYLE.number}"><f>IF(AND(G${row}&gt;0,H${row}&gt;0,E${row}&lt;=G${row}),MAX(0,H${row}-E${row}),0)</f>`
    + `<v>${suggestedOrderQty(r.availableStock, r)}</v></c>`;

  const last = rows.length + 1;
  const body = rows.map((r, i) => `<row>${[
    text(r.itemCode, STYLE.text), text(r.itemName, STYLE.text), text(r.division, STYLE.text), text(r.uom, STYLE.text),
    number(r.availableStock, STYLE.number), level(r.minimumStock), level(r.reorderLevel), level(r.maximumStock),
    orderQty(r, i + 2), level(r.leadTimeDays, STYLE.wholeInput), text(r.supplierCode, STYLE.textInput),
  ].join('')}</row>`).join('');

  const contents = rows.map((r) => [r.itemCode, r.itemName, r.division, r.uom]);
  const widths = HEADERS.map((header, i) =>
    Math.min(60, contents.reduce((width, row) => Math.max(width, row[i]?.length ?? 0), header.length) + 4));

  const rule = (column: string, minimum: string, message: string) =>
    `<dataValidation type="decimal" operator="greaterThanOrEqual" allowBlank="1" showErrorMessage="1" errorTitle="${HEADERS[column.charCodeAt(0) - 65]}" `
    + `error="${message}" sqref="${column}2:${column}${last}"><formula1>${minimum}</formula1></dataValidation>`;

  const relation = (id: string, kind: string, target: string) => `<Relationship Id="${id}" Type="${rel}/${kind}" Target="${target}"/>`;
  const relations = (inner: string) => `<Relationships xmlns="${ns}package/2006/relationships">${inner}</Relationships>`;
  const xf = (format: number, font: number, fill: number, unlocked: boolean) =>
    `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"`
    + `${unlocked ? ' applyProtection="1"><protection locked="0"/></xf>' : '/>'}`;
  const fill = (index: number) => `<fill><patternFill patternType="solid"><fgColor indexed="${index}"/><bgColor indexed="64"/></patternFill></fill>`;

  return buildZipUint8Array([
    { name: '[Content_Types].xml', content: `<Types xmlns="${ns}package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + `<Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>`
      + `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/></Types>` },
    { name: '_rels/.rels', content: relations(relation('rId1', 'officeDocument', 'xl/workbook.xml')) },
    { name: 'xl/workbook.xml', content: `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Stock Levels" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: relations(relation('rId1', 'worksheet', 'worksheets/sheet1.xml') + relation('rId2', 'styles', 'styles.xml')) },
    // Format 49 is text, so Excel keeps codes such as 00123 as typed. Fill 22 is grey, 26 is light yellow.
    { name: 'xl/styles.xml', content: `<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>`
      + `<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill(22)}${fill(26)}</fills>`
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="6">${xf(49, 0, 0, false)}${xf(49, 1, 2, false)}${xf(4, 0, 0, false)}${xf(4, 0, 3, true)}${xf(49, 0, 3, true)}${xf(3, 0, 3, true)}</cellXfs></styleSheet>` },
    { name: 'xl/worksheets/sheet1.xml', content: `<worksheet xmlns="${main}">`
      + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      + `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
      + `<sheetData><row>${HEADERS.map((h) => text(h, STYLE.header)).join('')}</row>${body}</sheetData>`
      + '<sheetProtection sheet="1" formatCells="0" formatColumns="0" formatRows="0" autoFilter="0"/>'
      + `<autoFilter ref="A1:K${last}"/>`
      + `<dataValidations count="4">${rule('F', '0', 'Enter a number of 0 or more.')}${rule('G', 'F2', 'Enter a number that is not below the Minimum Stock.')}`
      + `${rule('H', 'G2', 'Enter a number that is not below the Reorder Level.')}`
      + `<dataValidation type="whole" operator="between" allowBlank="1" showErrorMessage="1" errorTitle="${LEAD_TIME_LABEL}" `
      + `error="Enter a whole number from 0 to ${MAX_LEAD_TIME_DAYS}." sqref="J2:J${last}"><formula1>0</formula1><formula2>${MAX_LEAD_TIME_DAYS}</formula2></dataValidation></dataValidations>`
      + '</worksheet>' },
  ]);
}

export function downloadStockLevelsXlsx(rows: StockLevelExportRow[], status: StockLevelStatus): void {
  const scope = { ALL: '', MISSING: '-Missing', CONFIGURED: '-Configured' }[status];
  triggerDownloadBlob(
    new Blob([buildStockLevelsXlsx(rows) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `Stock-Levels${scope}-${fileStamp()}.xlsx`,
  );
}

// ==================== IMPORT ====================

export interface StockLevelInput {
  itemCode: string;
  minStock?: number;
  reorderLevel?: number;
  targetStock?: number;
  leadTimeDays?: number;
  preferredSupplierCode?: string;
}

/** targetStock is the Maximum Stock. */
export interface StockLevelValues { minStock: number; reorderLevel: number; targetStock: number; leadTimeDays: number; supplierCode: string | null }

export interface StockLevelPreviewRow {
  key: string;
  itemCode: string;
  itemName: string;
  divisionName: string;
  uomCode: string;
  status: 'READY' | 'UNCHANGED' | 'INVALID';
  errors: string[];
  /** Saved values. null when the item was not found or the row could not be read. */
  current: StockLevelValues | null;
  /** Values as they would be saved, or as typed when the row could not be read. */
  next: {
    minStock: number | string; reorderLevel: number | string; targetStock: number | string; leadTimeDays: number | string; supplierCode: string;
  };
  input: StockLevelInput;
}

export interface StockLevelPreview {
  fileName: string;
  /** The store the rows were checked against. Saving uses the same one. */
  storeId?: string;
  rows: StockLevelPreviewRow[];
  /** Rows without a level, lead time or supplier code. */
  blankRows: number;
  /** Columns that a file from an earlier version does not have. Their saved values are kept. */
  absentColumns: string[];
}

interface ServerRow {
  itemCode: string;
  itemName: string | null;
  uomCode: string | null;
  divisionName: string | null;
  status: StockLevelPreviewRow['status'];
  errors: string[];
  current: StockLevelValues | null;
  next: StockLevelValues | null;
}

interface ServerResult { saved: boolean; ready: number; unchanged: number; invalid: number; rows: ServerRow[] }

const ENDPOINT = '/inventory/items/bulk-stock-levels';
const MAX_ROWS = 10000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const normalize = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '');

const COLUMN_NAMES = {
  itemCode: ['itemcode'],
  itemName: ['itemname'],
  division: ['division'],
  uom: ['uom'],
  minStock: ['minimumstock', 'minstock'],
  reorderLevel: ['reorderlevel'],
  targetStock: ['maximumstock', 'maxstock', 'targetmaxstock', 'targetstock'],
  leadTimeDays: ['leadtimedays', 'leadtime'],
  supplierCode: ['preferredsuppliercode', 'suppliercode'],
};

function readNumber(text: string, label: string, errors: string[]): number | undefined {
  if (!text) return undefined;
  const plain = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replace(/,/g, '') : text;
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(plain) || !Number.isFinite(Number(plain))) {
    errors.push(`${label} "${text}" is not a number.`);
    return undefined;
  }
  return Math.round(Number(plain) * 10000) / 10000;
}

/** Reads the sheet. Rows with an unreadable number or a repeated code are marked INVALID here; the server checks the rest. */
export function readStockLevelRows(grid: string[][]): Pick<StockLevelPreview, 'rows' | 'blankRows' | 'absentColumns'> {
  const find = (cells: string[], names: string[]) => cells.findIndex((c) => names.includes(normalize(c)));
  const headerIndex = grid.slice(0, 10).findIndex((cells) => find(cells, COLUMN_NAMES.itemCode) >= 0);
  if (headerIndex < 0) throw new Error('The file has no Item Code column. Use the file from Export Stock Levels Excel.');
  const header = grid[headerIndex];
  const column = Object.fromEntries(
    Object.entries(COLUMN_NAMES).map(([key, names]) => [key, find(header, names)]),
  ) as Record<keyof typeof COLUMN_NAMES, number>;
  const absent = [
    ...(column.reorderLevel < 0 ? ['Reorder Level'] : []), ...(column.targetStock < 0 ? ['Maximum Stock'] : []),
  ];
  if (absent.length) throw new Error(`The file has no ${absent.join(' or ')} column. Use the file from Export Stock Levels Excel.`);

  let blankRows = 0;
  const rows: StockLevelPreviewRow[] = [];
  grid.slice(headerIndex + 1).forEach((cells, index) => {
    const cell = (key: keyof typeof COLUMN_NAMES) => (column[key] < 0 ? '' : (cells[column[key]] ?? '').trim());
    const itemCode = cell('itemCode');
    const [minimum, reorder, target, leadTime, supplierCode] = [
      cell('minStock'), cell('reorderLevel'), cell('targetStock'), cell('leadTimeDays'), cell('supplierCode'),
    ];
    if (!minimum && !reorder && !target && !leadTime && !supplierCode) {
      blankRows += 1;
      return;
    }
    const errors: string[] = itemCode ? [] : ['Item Code is missing.'];
    const input: StockLevelInput = {
      itemCode,
      minStock: readNumber(minimum, 'Minimum Stock', errors),
      reorderLevel: readNumber(reorder, 'Reorder Level', errors),
      targetStock: readNumber(target, 'Maximum Stock', errors),
      leadTimeDays: readNumber(leadTime, LEAD_TIME_LABEL, errors),
      preferredSupplierCode: supplierCode || undefined,
    };
    rows.push({
      key: String(index), itemCode, itemName: cell('itemName'), divisionName: cell('division'), uomCode: cell('uom'),
      status: errors.length ? 'INVALID' : 'READY', errors, current: null,
      next: {
        minStock: input.minStock ?? minimum, reorderLevel: input.reorderLevel ?? reorder, targetStock: input.targetStock ?? target,
        leadTimeDays: input.leadTimeDays ?? leadTime, supplierCode,
      },
      input,
    });
  });

  const uses = new Map<string, number>();
  rows.forEach((r) => uses.set(r.itemCode.toUpperCase(), (uses.get(r.itemCode.toUpperCase()) ?? 0) + 1));
  rows.filter((r) => r.itemCode && uses.get(r.itemCode.toUpperCase())! > 1).forEach((r) => {
    r.status = 'INVALID';
    r.errors.push('Item Code appears more than once in the file.');
  });
  const absentColumns = [...(column.minStock < 0 ? ['Minimum Stock'] : []), ...(column.leadTimeDays < 0 ? [LEAD_TIME_LABEL] : [])];
  return { rows, blankRows, absentColumns };
}

const post = async (rows: StockLevelInput[], storeId: string | undefined, validateOnly: boolean) =>
  (await apiService.post<{ data: ServerResult }>(ENDPOINT, { rows, storeId, validateOnly })).data;

/** Reads the file and has the server check every row. Nothing is saved. */
export async function previewStockLevels(file: File, storeId?: string): Promise<StockLevelPreview> {
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Choose an Excel file that ends in .xlsx.');
  if (file.size > MAX_FILE_BYTES) throw new Error('The file is larger than 10 MB. Export fewer items and try again.');
  let grid: string[][];
  try {
    grid = await parseOpeningStockFile(file);
  } catch {
    throw new Error('The file could not be read. Save it again in Excel as .xlsx, without a password.');
  }
  const { rows, blankRows, absentColumns } = readStockLevelRows(grid);
  if (rows.length > MAX_ROWS) throw new Error(`The file has more than ${MAX_ROWS.toLocaleString('en-US')} filled rows. Split it into smaller files.`);

  const readable = rows.filter((r) => r.status === 'READY');
  const checked = readable.length ? (await post(readable.map((r) => r.input), storeId, true)).rows : [];
  if (checked.length !== readable.length) throw new Error('The server did not check every row. Try the file again.');
  const results = new Map(readable.map((r, i) => [r.key, checked[i]]));

  return {
    fileName: file.name, storeId, blankRows, absentColumns,
    rows: rows.map((row) => {
      const result = results.get(row.key);
      if (!result) return row;
      return {
        ...row,
        itemCode: result.itemCode || row.itemCode,
        itemName: result.itemName ?? row.itemName,
        divisionName: result.divisionName ?? row.divisionName,
        uomCode: result.uomCode ?? row.uomCode,
        status: result.status, errors: result.errors, current: result.current,
        next: result.next ? { ...result.next, supplierCode: (result.status === 'INVALID' && row.next.supplierCode) || result.next.supplierCode || '' } : row.next,
      };
    }),
  };
}

/** Saves the rows that passed the check, all together or not at all. Returns how many items changed. */
export async function saveStockLevels(preview: StockLevelPreview): Promise<number> {
  const ready = preview.rows.filter((r) => r.status === 'READY').map((r) => r.input);
  return (await post(ready, preview.storeId, false)).ready;
}
