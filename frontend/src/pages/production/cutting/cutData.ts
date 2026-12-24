import dayjs from 'dayjs';
import apiService from '../../../services/api';
import type { ReportColumn, SalesAnalyticsReport } from '../../sales/salesAnalyticsExport';
import { nameCode } from '../../../components/sales/SheetGuide';

export const CUTTING_URL = '/production/cutting-packing';

export interface NamedRef { id: string; name: string; code: string }

export interface CuttingEntry {
  id: string;
  entryNumber: string;
  entryDate: string;
  shiftId: string;
  shift: NamedRef | null;
  stationNo: string;
  operatorName: string;
  warehouseId: string;
  warehouse: NamedRef | null;
  inputItemId: string;
  inputItem: NamedRef | null;
  inputMetres: number;
  outputItemId: string;
  outputItem: NamedRef | null;
  cutLengthMm: number;
  outputPcs: number;
  targetPcs: number;
  netMetres: number;
  weightPerMetre: number;
  netWeightKg: number;
  scrapMetres: number;
  scrapWeightKg: number;
  runningHours: number;
  overtimeHours: number;
  remarks: string | null;
  /** The customer order the cut was made for. Null on cuts made without one. */
  customerId: string | null;
  salesOrderId: string | null;
  salesOrderItemId: string | null;
  dailyEntryNumber: string | null;
}

export interface CuttingTotals {
  entries: number;
  inputMetres: number;
  outputPcs: number;
  netMetres: number;
  netWeightKg: number;
  scrapMetres: number;
}

export interface StockItem extends NamedRef {
  weightPerPiece: number | null;
  finishedWeightPerMetre: number | null;
  weightPerMetre: number | null;
  /** On-hand quantity per store id. */
  stock: Record<string, number>;
}

/** One line of an open Control Cable sales order (SOC). */
export interface OrderLine {
  customerId: string;
  customerName: string;
  customerCode: string;
  orderId: string;
  orderNumber: string;
  /** YYYY-MM-DD */
  deliveryDate: string | null;
  orderItemId: string;
  itemId: string;
  name: string;
  code: string;
  /** COIL: the order asks for a finished coil, cut to any length. PIECE: it asks for one cut-length item. */
  kind: 'COIL' | 'PIECE';
  /** Unit of the order line and of every quantity below. */
  unit: 'M' | 'PCS';
  ordered: number;
  dispatched: number;
  cut: number;
  remaining: number;
}

export interface CuttingFormData {
  division: NamedRef;
  department: NamedRef;
  warehouses: NamedRef[];
  coils: StockItem[];
  cutItems: StockItem[];
  shifts: Array<NamedRef & { plannedHours: number }>;
  operators: Array<{ name: string; code: string }>;
  stations: string[];
  orderLines: OrderLine[];
  /** Today in Pakistan, YYYY-MM-DD. */
  today: string;
}

export interface CuttingFilters {
  dateFrom: string;
  dateTo: string;
  shiftId?: string;
  inputItemId?: string;
  outputItemId?: string;
  search?: string;
}

interface ListResponse { data: CuttingEntry[]; total: number; summary: CuttingTotals }

export const fetchCuts = (filters: CuttingFilters, page: number, limit: number, signal?: AbortSignal) =>
  apiService.get<ListResponse>(CUTTING_URL, { ...filters, page, limit }, { signal });

export const fetchCuttingFormData = async (signal?: AbortSignal) =>
  (await apiService.get<{ data: CuttingFormData }>(`${CUTTING_URL}/form-data`, undefined, { signal })).data;

const EXPORT_PAGE = 1000;

/** Every entry behind the applied filters, not only the page on screen. */
export async function fetchAllCuts(filters: CuttingFilters): Promise<CuttingEntry[]> {
  const rows: CuttingEntry[] = [];
  for (let page = 1; ; page += 1) {
    const { data, total } = await fetchCuts(filters, page, EXPORT_PAGE);
    rows.push(...data);
    if (!data.length || rows.length >= total) return rows;
  }
}

const positive = (v: unknown) => (Number(v) > 0 ? Number(v) : 0);
const round = (v: number, dp: number) => Math.round((v + Number.EPSILON) * 10 ** dp) / 10 ** dp;

/** Whole pieces a coil length gives at one cut length. */
export const piecesFrom = (metres?: number | null, cutLengthMm?: number | null): number | undefined => {
  if (!positive(metres) || !positive(cutLengthMm)) return undefined;
  return Math.floor((positive(metres) * 1000) / positive(cutLengthMm) + 1e-6) || undefined;
};

/** The figures the server stores. It calculates them again on save (see calculateCut in the API). */
export function calculateCut(v: { inputMetres?: number | null; outputPcs?: number | null; cutLengthMm?: number | null; weightPerMetre?: number | null }) {
  const pieces = positive(v.outputPcs);
  const netMetres = pieces && positive(v.cutLengthMm) ? round((pieces * positive(v.cutLengthMm)) / 1000, 4) : undefined;
  return {
    pieces: pieces || undefined,
    netMetres,
    weightKg: netMetres !== undefined && positive(v.weightPerMetre) ? round(netMetres * positive(v.weightPerMetre), 4) : undefined,
    scrapMetres: netMetres !== undefined && positive(v.inputMetres) ? round(positive(v.inputMetres) - netMetres, 4) : undefined,
  };
}

/** KG per metre from Item Master: the cut piece first, then the finished coil. */
export function defaultWeightPerMetre(coil?: StockItem, piece?: StockItem, cutLengthMm?: number | null): number | undefined {
  const fromPiece = positive(piece?.weightPerPiece) && positive(cutLengthMm)
    ? positive(piece?.weightPerPiece) / (positive(cutLengthMm) / 1000) : 0;
  const weight = fromPiece || positive(piece?.finishedWeightPerMetre) || positive(piece?.weightPerMetre)
    || positive(coil?.finishedWeightPerMetre) || positive(coil?.weightPerMetre);
  return weight ? round(weight, 6) : undefined;
}

/** Cut length written in an item name or code, such as "Brake Cable 675 mm". */
export const cutLengthFromItem = (item?: NamedRef): number | undefined => {
  const mm = Number(`${item?.name ?? ''} ${item?.code ?? ''}`.match(/(\d{2,5}(?:\.\d+)?)\s*mm\b/i)?.[1]);
  return mm >= 50 ? mm : undefined;
};

export const showDate = (day: string) => dayjs(day).format('DD/MM/YYYY');
export const showRef = (ref?: NamedRef | null) => nameCode(ref?.name, ref?.code) || '—';

const COLUMNS: ReportColumn[] = [
  { title: 'Date' },
  { title: 'Entry No' },
  { title: 'Shift' },
  { title: 'Operator' },
  { title: 'Input Coil' },
  { title: 'Input Roll (M)', format: 'qty', total: 'sum' },
  { title: 'Cut-Length Item' },
  { title: 'Cut Size (mm)', format: 'qty' },
  { title: 'Output (PCS)', format: 'int', total: 'sum' },
  { title: 'Equivalent (M)', format: 'qty', total: 'sum' },
  { title: 'Weight (KG)', format: 'qty', total: 'sum' },
  { title: 'Scrap (M)', format: 'qty', total: 'sum' },
];

export function cuttingReport(rows: CuttingEntry[], filters: CuttingFilters, filterNotes: string[]): SalesAnalyticsReport {
  return {
    reportGroup: 'Production',
    tabTitle: 'CCD Cutting and Packing Register',
    division: 'Control Cable Division (DIV-CCD)',
    period: `${showDate(filters.dateFrom)} to ${showDate(filters.dateTo)}`,
    summary: filterNotes.length ? [`Filters: ${filterNotes.join(' | ')}`] : undefined,
    sections: [{
      columns: COLUMNS,
      rows: rows.map((r) => [
        showDate(r.entryDate), r.entryNumber, r.shift?.name ?? '', r.operatorName, showRef(r.inputItem), r.inputMetres,
        showRef(r.outputItem), r.cutLengthMm, r.outputPcs, r.netMetres, r.netWeightKg, r.scrapMetres,
      ]),
    }],
  };
}
