import dayjs from 'dayjs';
import { nameCode } from '../../../components/sales/SheetGuide';
import { formatNumber } from '../../../utils/numberFormat';
import {
  calculateCut, cutLengthFromItem, defaultWeightPerMetre,
  type CuttingEntry, type CuttingFormData, type NamedRef, type OrderLine, type StockItem,
} from '../cutting/cutData';
import type { Choice, Hours } from './fastSheet.util';

/** Control Cable Cutting & Packing: the only department whose shift is entered as coils cut to length. The API matches the same name. */
export const isCutToLength = (departmentName: string) => /^\s*cutting.*pack/i.test(departmentName);

/** One coil cut to one length. The API posts and numbers each of these as its own entry. */
export interface Cut {
  key: number;
  stationNo: string;
  /** The customer order the cut is made for. */
  customerId?: string;
  orderId?: string;
  orderItemId?: string;
  coilId?: string;
  pieceId?: string;
  cutLengthMm: number | null;
  /** Typed only when Item Master has no weight for these items. */
  weightPerMetre: number | null;
  outputPcs: number | null;
  /** Optional. Empty means none. */
  scrapMetres: number | null;
  operator: string;
  /** Undefined until typed: the station's time is then shared evenly. Null while the field is empty. */
  runningHours?: number | null;
  posted?: { id: string; entryNumber: string };
}

const round = (value: number, dp: number) => Number(value.toFixed(dp));
const floor2 = (value: number) => Math.floor(value * 100 + 1e-6) / 100;
/** As the API stores it. */
const stationKey = (stationNo: string) => stationNo.replace(/\s+/g, ' ').trim().toUpperCase();

export const cutsText = (count: number) => `${formatNumber(count)} ${count === 1 ? 'cut' : 'cuts'}`;
export const refText = (ref?: Pick<NamedRef, 'name' | 'code'>) => nameCode(ref?.name, ref?.code);
/** KG/M is often below 0.01, so two decimals would hide it. */
export const weightText = (weight: number) => weight.toLocaleString('en-US', { maximumFractionDigits: 6 });
const byId = <T extends NamedRef>(list: T[] | undefined, id?: string) => list?.find((x) => x.id === id);

/** Coils with stock first, each with its live metres. */
export const stockChoices = (list: StockItem[], storeId: string | undefined, unit: string): Choice[] => {
  const stock = (item: StockItem) => (storeId && item.stock[storeId]) || 0;
  return [...list]
    .sort((a, b) => Number(stock(b) > 0) - Number(stock(a) > 0) || a.name.localeCompare(b.name))
    .map((item) => ({ value: item.id, name: item.name, code: item.code, note: `${formatNumber(stock(item))} ${unit}` }));
};

/** The cut size follows the item when its name carries one, and never stays behind from the previous item. */
export function pickPiece(cut: Cut, data: CuttingFormData, pieceId: string): Partial<Cut> {
  const previous = cutLengthFromItem(byId(data.cutItems, cut.pieceId));
  const named = cutLengthFromItem(byId(data.cutItems, pieceId));
  return { pieceId, cutLengthMm: named ?? (cut.cutLengthMm === previous ? null : cut.cutLengthMm) };
}

/** What the three order pickers of a cut offer. An order line that needs nothing more is left out, unless the cut is already on it. */
export function orderChoices(cut: Cut, data: CuttingFormData): Record<'customers' | 'orders' | 'items', Choice[]> {
  const lines = data.orderLines.filter((l) => l.remaining > 0 || l.orderItemId === cut.orderItemId);
  const first = (list: OrderLine[], id: 'customerId' | 'orderId') => [...new Map(list.map((l) => [l[id], l])).values()];
  const ofCustomer = lines.filter((l) => l.customerId === cut.customerId);
  return {
    customers: first(lines, 'customerId').map((l) => {
      const open = first(lines.filter((x) => x.customerId === l.customerId), 'orderId').length;
      return { value: l.customerId, name: l.customerName, code: l.customerCode, note: `${open} open ${open === 1 ? 'SOC' : 'SOCs'}` };
    }),
    orders: first(ofCustomer, 'orderId').map((l) => ({
      value: l.orderId, name: l.orderNumber, note: l.deliveryDate ? `Due ${dayjs(l.deliveryDate).format('DD/MM/YYYY')}` : undefined,
    })),
    items: ofCustomer.filter((l) => l.orderId === cut.orderId)
      .map((l) => ({ value: l.orderItemId, name: l.name, code: l.code, note: `${formatNumber(l.remaining)} ${l.unit} remaining` })),
  };
}

const NO_ITEM: Partial<Cut> = { orderItemId: undefined, coilId: undefined, pieceId: undefined, cutLengthMm: null, weightPerMetre: null };

/** The ordered item is the coil or the cut piece itself, so picking it fills that field. */
export function pickOrderItem(cut: Cut, data: CuttingFormData, orderItemId: string): Partial<Cut> {
  const line = data.orderLines.find((l) => l.orderItemId === orderItemId);
  if (!line) return {};
  if ((line.kind === 'COIL' ? cut.coilId : cut.pieceId) === line.itemId) return { orderItemId };
  if (line.kind === 'COIL') return { ...NO_ITEM, orderItemId, coilId: line.itemId };
  // A coil without a piece was brought along by "Same coil".
  const coilId = cut.pieceId ? undefined : cut.coilId;
  return { ...NO_ITEM, orderItemId, coilId, ...pickPiece({ ...cut, ...NO_ITEM }, data, line.itemId) };
}

/** A new customer or order clears what was picked under it. When only one choice is left, it is taken. */
export function pickOrder(cut: Cut, data: CuttingFormData, orderId: string): Partial<Cut> {
  const next = { ...NO_ITEM, orderId };
  const { items } = orderChoices({ ...cut, ...next }, data);
  return items.length === 1 ? { ...next, ...pickOrderItem({ ...cut, ...next }, data, items[0].value) } : next;
}
export function pickCustomer(cut: Cut, data: CuttingFormData, customerId: string): Partial<Cut> {
  const next = { ...NO_ITEM, customerId, orderId: undefined };
  const { orders } = orderChoices({ ...cut, ...next }, data);
  return orders.length === 1 ? { ...next, ...pickOrder({ ...cut, ...next }, data, orders[0].value) } : next;
}

export interface CutView {
  cut: Cut;
  order?: OrderLine;
  /** What this cut makes of the order line, in the unit of that line. */
  orderQuantity: number;
  /** The same for the other cuts of this sheet. */
  otherOrdered: number;
  /** What the order still needs after every cut of this sheet. Negative when they make too much. */
  orderLeft: number;
  coil?: StockItem;
  piece?: StockItem;
  /** Metres of the coil in the store now. */
  available: number;
  /** Set when Item Master knows it; else it has to be typed. */
  masterWeight?: number;
  weightPerMetre?: number;
  netMetres: number;
  scrapMetres: number;
  /** Net and scrap together: what leaves the coil. */
  coilMetres: number;
  weightKg: number;
  /** Metres of the coil the other cuts of this sheet take. */
  otherMetres: number;
  /** What stays of the coil after every cut of this sheet. Negative when it is too short. */
  left: number;
  hours: number;
  overtimeHours: number;
  /** Size written in the item name when it differs from the one typed. */
  namedSize?: number;
}

/** Hours a station can run: the shift with its overtime, less the common downtime. */
export const stationLimit = (hours: Hours) => floor2(Math.max(0, hours.shift - hours.common) / 60);

/** Every cut with its figures. Posted cuts keep theirs, but their metres have already left the stock. */
export function viewCuts(cuts: Cut[], data: CuttingFormData | null, storeId: string | undefined, hours: Hours, overtimeHours: number): CutView[] {
  const limit = stationLimit(hours);
  const shared = (cut: Cut) => {
    const same = cuts.filter((c) => stationKey(c.stationNo) === stationKey(cut.stationNo));
    const open = same.filter((c) => c.runningHours === undefined).length;
    const typed = same.reduce((sum, c) => sum + (c.runningHours ?? 0), 0);
    return floor2(Math.max(0, limit - typed) / open);
  };
  const views = cuts.map((cut) => {
    const coil = byId(data?.coils, cut.coilId);
    const piece = byId(data?.cutItems, cut.pieceId);
    const masterWeight = defaultWeightPerMetre(coil, piece, cut.cutLengthMm);
    const weightPerMetre = masterWeight ?? (cut.weightPerMetre || undefined);
    const { netMetres = 0, weightKg = 0 } = calculateCut({ outputPcs: cut.outputPcs, cutLengthMm: cut.cutLengthMm, weightPerMetre });
    const scrapMetres = cut.scrapMetres ?? 0;
    const running = cut.runningHours === undefined ? shared(cut) : cut.runningHours ?? 0;
    const named = cutLengthFromItem(piece);
    const order = data?.orderLines.find((l) => l.orderItemId === cut.orderItemId);
    return {
      cut, order, orderQuantity: order?.unit === 'PCS' ? cut.outputPcs ?? 0 : netMetres,
      coil, piece, masterWeight, weightPerMetre, netMetres, scrapMetres, weightKg,
      available: (storeId && coil?.stock[storeId]) || 0,
      coilMetres: round(netMetres + scrapMetres, 4),
      hours: running,
      // Overtime is part of the running hours, so each cut carries its share of it.
      overtimeHours: hours.shift ? Math.min(running, floor2((overtimeHours * running * 60) / hours.shift)) : 0,
      namedSize: named && cut.cutLengthMm && named !== cut.cutLengthMm ? named : undefined,
    };
  });
  return views.map((view) => {
    const others = views.filter((v) => v.cut.key !== view.cut.key && !v.cut.posted);
    const otherMetres = others.reduce((sum, v) => (v.cut.coilId === view.cut.coilId ? sum + v.coilMetres : sum), 0);
    const otherOrdered = others.reduce((sum, v) => (v.cut.orderItemId === view.cut.orderItemId ? sum + v.orderQuantity : sum), 0);
    return {
      ...view, otherMetres, otherOrdered,
      left: round(view.available - otherMetres - (view.cut.posted ? 0 : view.coilMetres), 4),
      orderLeft: round((view.order?.remaining ?? 0) - otherOrdered - (view.cut.posted ? 0 : view.orderQuantity), 4),
    };
  });
}

/** Step 2: what a cut still needs before its quantities can be typed. */
export function setupIssue({ cut, order, coil, piece, available, weightPerMetre }: CutView): string | null {
  if (!cut.customerId) return 'Select the customer.';
  if (!cut.orderId) return 'Select the sales order (SOC).';
  if (!cut.orderItemId) return 'Select the order item.';
  if (!order) return 'This order item is no longer open. Select another one.';
  if (order.remaining <= 0) return `${order.orderNumber} needs no more of this item. Select another one.`;
  if (!coil) return 'Select the input coil.';
  if (available <= 0) return 'This coil has no stock in the store. Select another coil or receive it first.';
  if (!piece) return 'Select the cut-length item.';
  if (!cut.cutLengthMm) return 'Enter the cut size.';
  if (!weightPerMetre) return 'Enter the weight per metre: Item Master has none for these items.';
  if (!stationKey(cut.stationNo)) return 'Select the cutting station.';
  return null;
}

/** Step 3: what still stops a cut from being posted, in the order the row is filled in. */
export function cutIssues(view: CutView, views: CutView[], hours: Hours): string[] {
  const setup = setupIssue(view);
  if (setup) return [setup];
  const { cut, coil, order } = view;
  const issues: string[] = [];
  if (!cut.outputPcs) issues.push('Enter the output pieces.');
  if (!cut.operator.trim()) issues.push('Enter the operator.');
  const station = stationKey(cut.stationNo);
  const running = round(views.reduce((sum, v) => (stationKey(v.cut.stationNo) === station ? sum + v.hours : sum), 0), 2);
  const limit = stationLimit(hours);
  if (running > limit) issues.push(`${station} is entered for ${formatNumber(running)} hours, but it can run ${formatNumber(limit)} hours in this shift.`);
  else if (!view.hours) {
    issues.push(cut.runningHours === undefined ? `The other cuts already use all the hours of ${station}. Lower them first.` : 'Enter the running hours.');
  }
  if (view.left < 0) {
    issues.push(`${refText(coil)}: ${view.otherMetres > 0 ? 'these cuts together need' : 'this cut needs'} `
      + `${formatNumber(view.coilMetres + view.otherMetres)} M, the store has ${formatNumber(view.available)} M.`);
  }
  if (order && view.orderLeft < 0) {
    issues.push(`${order.orderNumber} still needs ${formatNumber(order.remaining)} ${order.unit} of ${refText(order)}, `
      + `${view.otherOrdered > 0 ? 'these cuts together make' : 'this cut makes'} ${formatNumber(view.orderQuantity + view.otherOrdered)} ${order.unit}.`);
  }
  return issues;
}

/** Each unit has its own total. Pieces, metres and KG are never added together. */
export const cutTotals = (views: CutView[]) => views.reduce((total, v) => ({
  pieces: total.pieces + (v.cut.outputPcs ?? 0),
  metres: round(total.metres + v.netMetres, 4),
  weightKg: round(total.weightKg + v.weightKg, 4),
  scrap: round(total.scrap + v.scrapMetres, 4),
}), { pieces: 0, metres: 0, weightKg: 0, scrap: 0 });

export interface CutRun { entryDate: string; shiftId: string; warehouseId: string; remarks?: string }

/** Body of POST /production/cutting-packing. The server works out metres, KG and scrap again from it. */
export const cutPayload = (view: CutView, run: CutRun) => ({
  ...run,
  stationNo: stationKey(view.cut.stationNo),
  operatorName: view.cut.operator.trim(),
  customerId: view.cut.customerId!,
  salesOrderId: view.cut.orderId!,
  salesOrderItemId: view.cut.orderItemId!,
  inputItemId: view.cut.coilId!,
  inputMetres: view.coilMetres,
  outputItemId: view.cut.pieceId!,
  cutLengthMm: view.cut.cutLengthMm!,
  outputPcs: view.cut.outputPcs!,
  weightPerMetre: view.weightPerMetre!,
  runningHours: view.hours,
  overtimeHours: view.overtimeHours,
});

/** Is this register entry the one that was sent? Only asked for entries that appeared after the posting started. */
export const isSameCut = (entry: CuttingEntry, sent: ReturnType<typeof cutPayload>) =>
  (['stationNo', 'warehouseId', 'salesOrderItemId', 'inputItemId', 'outputItemId', 'cutLengthMm', 'outputPcs', 'inputMetres', 'runningHours'] as const)
    .every((field) => entry[field] === sent[field]);
