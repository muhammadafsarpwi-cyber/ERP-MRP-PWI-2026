import { formatNumber } from '../../../utils/numberFormat';
import {
  computeFgBatchWeightKg, getItemPackagingFactors, lookupComponentWeightPerPieceKg, type PackingSocChoice,
} from '../packing/HandPackingEntry';
import { PCS_PER_GROSS, computeLockedPackingTarget } from '../packing/packingTargetConfig';
import { nameCode } from '../../../components/sales/SheetGuide';
import type { Choice, Hours } from './fastSheet.util';
import {
  rejectIssues, rejectPayload, rejectRemarks, rejectSummary, rejectTotals, rejectedKg, rejectedPieces, type Reject, type RejectPart,
} from './packReject.util';

/*
 * Spoke Packing on the sheet. Carton sizes, weights, shift target, stores and
 * remarks are those of Daily Packing Entry: Sales dispatch, the packing register
 * and the daily report read the remarks of every batch, whichever screen wrote it.
 */

/** The API consolidates the batches of a department with this name into one daily entry. */
export const isSpokePacking = (departmentName: string) => /spoke.*pack/i.test(departmentName);

export type PackingMode = 'FULL_SET' | 'INNER_ONLY' | 'OUTER_ONLY' | 'WITHOUT_NIPPLE';
export const MODES: Array<{ value: PackingMode; label: string; title: string; packed: string }> = [
  { value: 'FULL_SET', label: 'Full Set', title: 'Inner and outer spokes with nipples', packed: 'Inner, Outer & Nipple Complete' },
  { value: 'INNER_ONLY', label: 'Only Inner Packing', title: 'Inner spokes only, with nipples', packed: 'Only Inner Spoke' },
  { value: 'OUTER_ONLY', label: 'Only Outer Packing', title: 'Outer spokes only, with nipples', packed: 'Only Outer Spoke' },
  {
    value: 'WITHOUT_NIPPLE', label: 'Without Nipple', title: 'Spokes now, nipples added later in Daily Packing Entry',
    packed: 'Inner & Outer (Without Nipple)',
  },
];
export const modeLabel = (mode: PackingMode) => MODES.find((m) => m.value === mode)?.label ?? mode;

/** Every batch is recorded at this station, the default of Daily Packing Entry. The sheet does not ask for it. */
const STATION = 'Spoke Boxing & Nipple Station A';

const PLAIN_BAG = 'Plain White Poly Bag (Without Sticker)';
const STYLES = [
  'CS Packing', 'MH Packing', 'OEM Packing', 'White Poly Bag with Brand Sticker', PLAIN_BAG,
  'Transparent Poly Bag with Barcode', 'Customer Branded Printed Bag', 'Brown Export Master Carton',
];
/** An old name of OEM Packing that some browsers still have saved. */
const RENAMED_STYLE = 'Crown / Orion Packing';

/** The standard styles, then the ones this user added in Daily Packing Entry. */
export function packingStyles(): Choice[] {
  let saved: string[] = [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('pwi_custom_bag_styles') ?? '[]');
    if (Array.isArray(parsed)) saved = parsed.map((s) => String(s?.value ?? s ?? '').trim()).filter((s) => s && s !== RENAMED_STYLE);
  } catch { /* nothing usable is saved */ }
  const known = new Set(STYLES.map((s) => s.toLowerCase()));
  const own = [...new Set(saved)].filter((s) => !known.has(s.toLowerCase()));
  return [...STYLES, ...own].map((value) => ({ value, name: value }));
}

/** Cartons packed for stock, without a customer order. */
export const SAFETY_STOCK = 'SAFETY STOCK';
const SAFETY_SOC = 'SAFETY_STOCK';

// ─── What the sheet is loaded with ───────────────────────────────────────────

export interface PackItem { id: string; itemCode: string; name: string; packagingSize: number }
export interface PackStore { id: string; name: string }
export interface PackStores { spokes: PackStore; nipples: PackStore; finished: PackStore }
/** One saved packing batch, as the entries list returns it. */
export interface BatchRow {
  id: string; entryNumber: string | null; departmentId: string; shiftId: string; itemId: string; actualQuantity: number | string; remarks: string | null;
}
export interface PackingData {
  items: PackItem[];
  stores: PackStores;
  /** Codes of the units of measure by id. */
  units: Record<string, string>;
}

export type PartKind = 'INNER' | 'OUTER' | 'NIPPLE' | 'OTHER';
export const PART_NAMES: Record<PartKind, string> = { INNER: 'Inner spokes', OUTER: 'Outer spokes', NIPPLE: 'Nipples', OTHER: 'Other part' };
/** A component of the active BOM. Quantities are in its base unit, the one its stock is kept in. */
export interface PackPart {
  id: string;
  code: string;
  name: string;
  kind: PartKind;
  unit: string;
  perCarton: number;
  piecesPerUnit: number;
  pieceWeightKg: number;
  store: PackStore;
  available: number;
}
export interface PackDetail {
  hasBom: boolean;
  parts: PackPart[];
  orders: PackingSocChoice[];
  /** Pieces of the finished good that are packed and not dispatched yet. Null when they could not be read. */
  readyPieces: number | null;
}
/** Parts, live stock and open orders by finished good. One without an entry has not been asked for yet. */
export type PackDetails = Record<string, PackDetail | 'loading' | 'failed'>;

interface StoreRow { id: string; name: string; warehouseType?: string; divisionId?: string | null }

/** The stores Daily Packing Entry posts to. The name is the way back should one ever be replaced. */
export function findStores(rows: StoreRow[], divisionId: string): PackStores | string {
  const find = (id: string, name: RegExp) => rows.find((w) => w.id === id)
    ?? rows.find((w) => (!w.divisionId || w.divisionId === divisionId) && name.test(w.name));
  const spokes = find('a70e0a7e-2ffa-47e4-83a9-c894d9dff41b', /plating/i);
  const nipples = find('cf5c9db8-5e84-41d5-a4b4-988b8dfd122d', /nipple/i);
  const finished = find('2f6aabde-69c1-4068-a0ea-b0fe1b8fb0b5', /FG.*dispatch/i);
  if (spokes && nipples && finished) return { spokes, nipples, finished };
  const missing = [!spokes && 'Spoke Plating', !nipples && 'Nipple Packing', !finished && 'FG Dispatch'].filter(Boolean).join(', ');
  return `These Spoke Division stores could not be found: ${missing}. Check them in Warehouses.`;
}

const PIECES_PER_UNIT: Record<string, number> = { PCS: 1, PC: 1, EA: 1, NOS: 1, GRS: 144, GROSS: 144, CTN: 1440, CARTON: 1440 };

/** Stock of a part that can be packed. A piece is whole: old reversals left fractions of one in the ledger. */
export const usableStock = (quantity: number, unit: string) => (PIECES_PER_UNIT[unit] === 1 ? Math.floor(quantity + 1e-6) : quantity);

/** One line of GET /inventory/balances. */
export interface BalanceRow { onHand?: number | string; uom?: { code?: string } | null }
/** Everything on hand, also what is reserved for an order: it has not left the store yet. */
export const readyStock = (rows: BalanceRow[]) =>
  Math.max(0, rows.reduce((sum, row) => sum + Number(row.onHand ?? 0) * (PIECES_PER_UNIT[(row.uom?.code ?? 'PCS').toUpperCase()] ?? 1), 0));

export interface BomLine {
  itemId: string;
  quantity: number | string;
  isActive?: boolean;
  uom?: { code?: string } | null;
  item?: { itemCode?: string; name?: string; weightPerPiece?: number | string | null; baseUomId?: string | null } | null;
}

/** The API tells the parts apart by the same words. */
export function partKind(code: string, name: string): PartKind {
  const has = (inCode: string, inName: string) => code.toLowerCase().includes(inCode) || name.toLowerCase().includes(inName);
  return has('np', 'nipple') ? 'NIPPLE' : has('inn', 'inner') ? 'INNER' : has('out', 'outer') ? 'OUTER' : 'OTHER';
}

/** Cartons, bags and labels are packed with, not rejected as a part. */
export const isPackaging = (code: string, name: string) =>
  partKind(code, name) === 'OTHER' && /carton|poly|\bbags?\b|\bbox(es)?\b|label|sticker|\btapes?\b|wrap/i.test(`${code} ${name}`);

/** A line of a packing BOM is for one carton. It can be in another unit than the stock of its part, which only the unit list tells. */
export function partOf(line: BomLine, { stores, units }: Pick<PackingData, 'stores' | 'units'>): Omit<PackPart, 'available'> {
  const code = line.item?.itemCode ?? '';
  const name = line.item?.name ?? '';
  const lineUnit = (line.uom?.code ?? 'PCS').toUpperCase();
  const unit = (units[line.item?.baseUomId ?? ''] ?? lineUnit).toUpperCase();
  const kind = partKind(code, name);
  const from = PIECES_PER_UNIT[lineUnit];
  const to = PIECES_PER_UNIT[unit];
  return {
    id: line.itemId, code, name, kind, unit,
    perCarton: Number(line.quantity) * (from && to ? from / to : 1),
    piecesPerUnit: to ?? 1,
    pieceWeightKg: Number(line.item?.weightPerPiece) || lookupComponentWeightPerPieceKg(code, name),
    store: kind === 'NIPPLE' ? stores.nipples : stores.spokes,
  };
}

// ─── Shifts and batch numbers ────────────────────────────────────────────────

/**
 * Batches of one day and shift are read as one daily entry. Packing is recorded on shifts that
 * Machine Targets does not list for it, so the ones in use are offered next to its own.
 */
export function packingShifts<T extends { id: string }>(own: T[], all: T[], batches: BatchRow[] | null, departmentId: string) {
  const recent = (batches ?? []).filter((b) => b.departmentId === departmentId).map((b) => b.shiftId);
  const offered = new Set([...recent, ...own.map((s) => s.id)]);
  const rows = recent.length ? all.filter((s) => offered.has(s.id)) : all;
  return { rows, usual: rows.find((s) => s.id === recent[0]) };
}

const tagOf = (row: BatchRow, name: string) => row.remarks?.match(new RegExp(`\\b${name}:\\s*([^|\\]\\r\\n]+)`, 'i'))?.[1].trim();

/** The highest number used this year. Batches split later, such as PKG-2026-0001-A, keep their number. */
export const lastBatchNumber = (rows: BatchRow[], year: string) => rows.reduce((highest, row) => {
  const found = tagOf(row, 'Batch')?.match(/^PKG-(\d{4})-(\d+)/);
  return found?.[1] === year ? Math.max(highest, Number(found[2])) : highest;
}, 0);
export const batchName = (year: string, number: number) => `PKG-${year}-${String(number).padStart(4, '0')}`;

/** What was sent for a batch, to find it again in the register. */
export interface SentBatch { batchNo: string; itemId: string; pieces: number }
export const isSameBatch = (row: BatchRow, sent: SentBatch) =>
  tagOf(row, 'Batch') === sent.batchNo && row.itemId === sent.itemId && Number(row.actualQuantity) === sent.pieces;

// ─── One batch ───────────────────────────────────────────────────────────────

/** One item packed one way. The API posts each of these as its own packing batch. */
export interface Pack {
  key: number;
  itemId?: string;
  /** Name of the customer, or SAFETY_STOCK. */
  customer: string;
  /** Number of the sales order (SOC). */
  soc?: string;
  mode: PackingMode;
  style?: string;
  cartons: number | null;
  /** Rejected parts. They leave the stock on top of what the cartons take. */
  rejects: Reject[];
  posted?: { id: string; entryNumber: string | null; batchNo: string; downtimeMinutes: number };
}

export interface PartUse extends PackPart {
  /** 0 when the packing mode leaves the part out, 2 when it takes the place of the other spoke. */
  share: number;
  /** What this batch takes, and what the other open batches of the sheet take of the same part. */
  needed: number;
  other: number;
  /** Rejected by this batch, in the same unit. */
  rejected: number;
  /** Cartons its stock is good for after the other open batches. Undefined when the mode leaves the part out. */
  cartons?: number;
}

export interface PackView {
  pack: Pack;
  item?: PackItem;
  detail?: PackDetail | 'loading' | 'failed';
  piecesPerCarton: number;
  pieces: number;
  gross: number;
  weightKg: number;
  rejectedPcs: number;
  rejectedKg: number;
  parts: PartUse[];
  /** The part that runs out first. */
  tightest?: PartUse;
  /** Cartons the stock is good for after the other batches of the sheet. */
  stockCartons: number;
  order?: PackingSocChoice;
  /** GRS and cartons the order still needs after the other batches of the sheet. */
  orderGross: number;
  orderCartons: number;
}

const round = (value: number, dp: number) => Number(value.toFixed(dp));
export const packsText = (count: number) => `${formatNumber(count)} ${count === 1 ? 'batch' : 'batches'}`;
export const itemText = (item?: PackItem) => nameCode(item?.name, item?.itemCode);
/** The packing of a batch in words: its mode, then its style. Empty until the style is selected. */
export const packingText = ({ mode, style }: Pack) => (
  style ? `${MODES.find((m) => m.value === mode)!.packed} — ${style === PLAIN_BAG ? 'White Poly Bag Packing' : style}` : '');
export const customerText = (customer: string) => (customer === SAFETY_STOCK ? 'Safety Stock' : customer);
const customerOf = (order: PackingSocChoice) => order.customer.trim();

const SHARES: Partial<Record<PackingMode, Partial<Record<PartKind, number>>>> = {
  INNER_ONLY: { INNER: 2, OUTER: 0 },
  OUTER_ONLY: { INNER: 0, OUTER: 2 },
  WITHOUT_NIPPLE: { NIPPLE: 0 },
};
const shareOf = (part: PackPart, mode: PackingMode) => SHARES[mode]?.[part.kind] ?? 1;
const roomFor = (part: PartUse) => (part.available - part.other - part.rejected) / (part.perCarton * part.share);
const cartonsFor = (part: PartUse) => (part.share && part.perCarton > 0 ? Math.max(0, Math.floor(roomFor(part) + 1e-6)) : undefined);

/** The parts a batch can reject: those its packing mode takes from stock. */
export const rejectParts = (parts: PartUse[]): RejectPart[] => parts.filter((p) => p.share && !isPackaging(p.code, p.name)).map((p) => ({
  id: p.id, code: p.code, name: p.name, label: PART_NAMES[p.kind], pieceWeightKg: p.pieceWeightKg, warehouseId: p.store.id,
  maxPieces: p.unit !== 'KG' ? p.needed * p.piecesPerUnit : p.pieceWeightKg ? p.needed / p.pieceWeightKg : undefined,
}));

/** Every batch with its figures. Posted ones keep theirs, but their parts have already left the stock. */
export function viewPacks(packs: Pack[], data: PackingData | null, details: PackDetails): PackView[] {
  const drafts = packs.map((pack) => {
    const item = data?.items.find((i) => i.id === pack.itemId);
    const detail = item && details[item.id];
    const found = typeof detail === 'object' ? detail : undefined;
    const cartons = pack.cartons ?? 0;
    const piecesPerCarton = item ? getItemPackagingFactors(item.itemCode, item.name, item.packagingSize).pcsPerCarton : 0;
    const pieces = Math.round(cartons * piecesPerCarton);
    const rejects = rejectTotals(pack.rejects);
    const parts = (found?.parts ?? []).map((part) => {
      const share = shareOf(part, pack.mode);
      const lost = share ? rejects.find((r) => r.part === part.code)?.pieces ?? 0 : 0;
      return {
        ...part, share, needed: round(part.perCarton * share * cartons, 4), other: 0,
        rejected: round(part.unit === 'KG' ? lost * part.pieceWeightKg : lost / part.piecesPerUnit, 4),
      };
    });
    const partsKg = round(parts.reduce((sum, p) => sum + Math.round(p.needed * p.piecesPerUnit) * p.pieceWeightKg, 0), 1);
    return {
      pack, item, detail, piecesPerCarton, pieces, parts,
      rejectedPcs: rejectedPieces(pack.rejects), rejectedKg: rejectedKg(pack.rejects, rejectParts(parts)),
      gross: round(pieces / PCS_PER_GROSS, 2),
      weightKg: partsKg || (item && cartons ? computeFgBatchWeightKg(item.itemCode, item.name, cartons, pack.mode === 'WITHOUT_NIPPLE') : 0),
      order: found?.orders.find((o) => o.orderNumber === pack.soc && customerOf(o) === pack.customer),
    };
  });
  return drafts.map((view) => {
    const others = drafts.filter((v) => v.pack.key !== view.pack.key && !v.pack.posted);
    const parts = view.parts.map((part) => {
      const other = round(others.flatMap((v) => v.parts).reduce((sum, p) => (p.id === part.id && p.store.id === part.store.id ? sum + p.needed + p.rejected : sum), 0), 4);
      return { ...part, other, cartons: cartonsFor({ ...part, other }) };
    });
    const [tightest] = parts.filter((p) => p.share && p.perCarton > 0).sort((a, b) => roomFor(a) - roomFor(b));
    const packed = others.reduce((sum, v) => (v.item?.id === view.item?.id && v.pack.soc === view.pack.soc ? sum + v.pieces : sum), 0);
    const orderPieces = Math.max(0, (view.order?.remainingGross ?? 0) * PCS_PER_GROSS - packed);
    return {
      ...view, parts, tightest,
      stockCartons: tightest?.cartons ?? 0,
      orderGross: round(orderPieces / PCS_PER_GROSS, 2),
      // The API allows for the same rounding.
      orderCartons: view.piecesPerCarton ? Math.floor((orderPieces + 1e-5 * PCS_PER_GROSS) / view.piecesPerCarton) : 0,
    };
  });
}

/** Safety Stock first, then every customer with an open order for the item. */
export function customerChoices({ detail }: PackView): Choice[] {
  const orders = typeof detail === 'object' ? detail.orders : [];
  const names = [...new Set(orders.map(customerOf))].sort((a, b) => a.localeCompare(b));
  return [
    { value: SAFETY_STOCK, name: customerText(SAFETY_STOCK), note: 'No customer order' },
    ...names.map((name) => {
      const open = orders.filter((o) => customerOf(o) === name).length;
      return { value: name, name, note: `${open} open ${open === 1 ? 'SOC' : 'SOCs'}` };
    }),
  ];
}
export const orderChoices = ({ detail, pack }: PackView): Choice[] => (typeof detail === 'object' ? detail.orders : [])
  .filter((o) => customerOf(o) === pack.customer)
  .map((o) => ({ value: o.orderNumber, name: o.orderNumber, note: `${formatNumber(o.remainingGross)} GRS remaining` }));

/** Another customer has other orders. When there is only one, it is taken. */
export function pickCustomer(view: PackView, customer: string): Partial<Pack> {
  const orders = orderChoices({ ...view, pack: { ...view.pack, customer } });
  return { customer, soc: orders.length === 1 ? orders[0].value : undefined };
}

const MODE_NEEDS: Partial<Record<PackingMode, PartKind>> = { INNER_ONLY: 'INNER', OUTER_ONLY: 'OUTER', WITHOUT_NIPPLE: 'NIPPLE' };

/** Step 2: what a batch still needs before its cartons can be typed. */
export function setupIssue({ pack, item, detail, parts, tightest, stockCartons, order, orderCartons }: PackView): string | null {
  if (!item) return 'Select the finished good.';
  if (!detail || detail === 'loading') return 'Stock and open orders are still being checked.';
  if (detail === 'failed') return 'Stock and open orders could not be checked. Try again.';
  if (!detail.hasBom || !tightest) return 'This item has no active BOM, so it cannot be packed. Add one in Bill of Materials, then refresh the stock.';
  const need = MODE_NEEDS[pack.mode];
  if (need && !parts.some((p) => p.kind === need)) return `The BOM of this item has no ${need.toLowerCase()} part, so it cannot be packed as ${modeLabel(pack.mode)}.`;
  if (pack.customer !== SAFETY_STOCK) {
    if (!pack.soc) return 'Select the SOC, or set the customer to Safety Stock.';
    if (!order) return `${pack.soc} needs no more of this item. Select another SOC.`;
    if (orderCartons < 1) return `${pack.soc} needs no full carton more of this item. Select another SOC.`;
  }
  if (!pack.style) return 'Select the packing style.';
  if (stockCartons < 1) {
    return `${tightest.store.name} has too little ${nameCode(tightest.name, tightest.code)} for one more carton.${
      tightest.kind === 'NIPPLE' ? ' Receive nipples or pack Without Nipple.' : ''}`;
  }
  return null;
}

/** Step 3: what still stops a batch from being posted. */
export function packIssues(view: PackView): string[] {
  const setup = setupIssue(view);
  if (setup) return [setup];
  const { pack, order, orderCartons, orderGross } = view;
  if (!pack.cartons) return ['Enter the cartons.'];
  const rejection = rejectIssues(pack.rejects, rejectParts(view.parts), view.pieces);
  const issues = view.parts.filter((p) => p.needed > 0 && round(p.available - p.other - p.needed - p.rejected, 4) < 0).map((p) => (
    `${nameCode(p.name, p.code)}: ${p.other > 0 ? 'these batches together need' : 'this batch needs'} ${formatNumber(p.needed + p.rejected + p.other)} ${p.unit}${p.rejected > 0 ? ' with the rejection' : ''}, `
    + `${p.store.name} has ${formatNumber(p.available)} ${p.unit}.${p.kind === 'NIPPLE' ? ' Receive nipples or pack Without Nipple.' : ''}`
  ));
  if (order && pack.cartons > orderCartons) {
    issues.push(`${order.orderNumber} needs only ${formatNumber(orderCartons)} CTN (${formatNumber(orderGross)} GRS) more of this item.`);
  }
  return [...issues, ...rejection];
}

/** Each unit has its own total: cartons, gross, pieces and KG are never added together. */
export function packTotals(views: PackView[]) {
  const pieces = views.reduce((sum, v) => sum + v.pieces, 0);
  return {
    pieces,
    gross: round(pieces / PCS_PER_GROSS, 2),
    cartons: views.reduce((sum, v) => sum + (v.pack.cartons ?? 0), 0),
    weightKg: round(views.reduce((sum, v) => sum + v.weightKg, 0), 1),
    rejectedPcs: views.reduce((sum, v) => sum + v.rejectedPcs, 0),
    rejectedKg: round(views.reduce((sum, v) => sum + v.rejectedKg, 0), 3),
  };
}

// ─── Posting ─────────────────────────────────────────────────────────────────

export interface PackRun {
  division: { id: string; name: string; divisionCode: string };
  departmentId: string;
  sectionId: string;
  /** PCS: the unit packing batches are stored in. */
  uomId: string;
  entryDate: string;
  shiftId: string;
  hours: Hours;
  overtimeHours: number;
  operatorName: string;
  supervisorName: string;
  /** Reason of the common downtime. */
  downtime?: { downtimeReasonId: string | null; downtimeReason: string };
}

/** Body of POST /production/entries for one batch. Consumption is worked out by the API from the BOM and the cartons in the remarks. */
export function packPayload(view: PackView, run: PackRun, stores: PackStores, batchNo: string, downtimeMinutes: number) {
  const { pack, item, parts, pieces, gross, weightKg, rejectedPcs } = view;
  const rejectable = rejectParts(parts);
  const { mode } = pack;
  const soc = pack.customer === SAFETY_STOCK ? SAFETY_SOC : pack.soc!;
  const nipple = parts.find((p) => p.kind === 'NIPPLE');
  const nipplePieces = nipple ? Math.round(nipple.perCarton * nipple.piecesPerUnit * pack.cartons!) : 0;
  const nippleGross = round(nipplePieces / PCS_PER_GROSS, 2);
  const line = {
    itemId: item!.id,
    uomId: run.uomId,
    targetQuantity: computeLockedPackingTarget(run.overtimeHours).totalPcs,
    actualQuantity: pieces,
    scrapQuantity: rejectedPcs,
    runningHours: round((run.hours.shift - downtimeMinutes) / 60, 2),
    packingMode: mode,
  };
  const single = mode === 'OUTER_ONLY' ? ' | ONLY_OUTER' : mode === 'INNER_ONLY' ? ' | ONLY_INNER' : '';
  // The API reads "Without Nipple" anywhere in the remarks as nipples still missing. It drops this part once they are
  // added, so the packing in words stands inside it. A part of its own would stay behind.
  const pending = nipple && mode === 'WITHOUT_NIPPLE'
    ? ` | Status: WITHOUT_NIPPLE | Without Nipple: ${nipple.code} (${nippleGross} GRS), packed as ${packingText(pack)} | Pending Nipple: ${nipple.code} (${nippleGross} GRS / ${nipplePieces} PCS)` : '';
  return {
    ...line,
    divisionId: run.division.id,
    sectionId: run.sectionId,
    departmentId: run.departmentId,
    entryDate: run.entryDate,
    productionDate: run.entryDate,
    shiftId: run.shiftId,
    machineId: null,
    machineNo: `HAND-PACK-${batchNo}`,
    operatorName: run.operatorName,
    supervisorName: run.supervisorName,
    overtimeHours: run.overtimeHours,
    downtimeHours: round(downtimeMinutes / 60, 2),
    ...(downtimeMinutes > 0 && run.downtime && {
      ...run.downtime, downtimes: [{ ...run.downtime, downtimeHours: round(downtimeMinutes / 60, 2) }],
    }),
    postToInventory: true,
    warehouseId: stores.finished.id,
    rawMaterialWarehouseId: stores.spokes.id,
    componentWarehouses: parts.filter((p) => p.share).map((p) => ({ itemId: p.id, warehouseId: p.store.id })),
    componentRejections: rejectPayload(pack.rejects, rejectable),
    remarks: `[HAND PACKING] Batch: ${batchNo} | Division: ${run.division.name} | DivCode: ${run.division.divisionCode} | SOC: ${soc} | Customer: ${pack.customer}`
      + ` | Style: ${pack.style} | Line: ${STATION} | OT: ${run.overtimeHours}h | Cartons: ${pack.cartons} (${gross} Gross / ${pieces} PCS)`
      + ` | Weight: ${weightKg} KG | SpokePackingMode: ${mode}${pending ? '' : ` | Packing: ${packingText(pack)}`}${nipple ? ` | NippleCode: ${nipple.code}` : ''}`
      + `${rejectRemarks(pack.rejects, rejectable)}${pending}${single}`,
    items: [{
      ...line, lineNumber: 1,
      remarks: `${pack.cartons} Cartons (${gross} Gross) — Customer: ${pack.customer} (SOC: ${soc}) | OT: ${run.overtimeHours}h${rejectSummary(pack.rejects, rejectable)}${single}`,
    }],
  };
}
