import { nameCode } from '../../../components/sales/SheetGuide';
import { formatNumber } from '../../../utils/numberFormat';
import { checkProductionScrap, productionQtyToKg, productionUnit } from '../entries/ScrapEntryWarnings';

// ─── API shapes (GET/POST /production/batch-entries) ─────────────────────────

export interface SheetStore { id: string; code: string; name: string }
export interface MaterialInput {
  itemId: string; itemCode: string; name: string; uom: string; store: SheetStore | null; available: number; perUnit: number;
}
export interface ItemMaterials { itemId: string; inputs: MaterialInput[]; blockReason: string | null }
export interface SheetItem {
  id: string; itemCode: string; name: string; uom: string; weightPerPiece: number; weightPerMeter: number; piecesPerKg: number;
}
export interface MachineTarget { targetQuantity: number; standardHours: number; uom: string }
export interface SheetMachine {
  id: string;
  machineCode: string;
  name: string;
  underMaintenance: boolean;
  entries: Array<{ id: string; entryNumber: string | null; itemName: string; actualQuantity: number; uom: string }>;
  lastItemId: string | null;
  lastOperator: string | null;
  targets: Record<string, MachineTarget>;
}
export interface SheetContext {
  department: { id: string; name: string; divisionId: string; sectionId: string };
  shift: { id: string; code: string; name: string; plannedHours: number };
  entryDate: string;
  outputStore: SheetStore | null;
  items: SheetItem[];
  machines: SheetMachine[];
}

// ─── Sheet state ─────────────────────────────────────────────────────────────

export interface DowntimeLine { reason?: string; minutes: number | null }
/** An amount in the item's own unit, which is what gets posted. `kg` is set only while it was typed by weight. */
export interface Amount { quantity: number | null; kg?: number | null }
export interface RejectionLine extends Amount {
  category: string;
  /** Position of the rejected item in `lines`. Undefined while a machine with several items still has it open, and on old entries that never recorded it. */
  output?: number;
}
export interface OutputLine { itemId?: string; quantity: number | null }
export interface MachineRow {
  active: boolean;
  /** The first line is the machine's main item: its target counts. */
  lines: OutputLine[];
  /** Source and input material picked while it is still open which item they lead to. */
  source?: string;
  material?: string;
  operator: string;
  rejections: RejectionLine[];
  /** The operator said there was none, as opposed to not having answered yet. */
  noRejection: boolean;
  processScrapKg: number | null;
  /** Rejected PVC on Spiral. It travels in the remarks: the server takes no process scrap for that stage. */
  pvcRejectionKg: number | null;
  /** Why there was rejection, in the operator's words. It travels in the remarks: the server writes the rejection text itself, from the categories. */
  rejectionReason: string;
  downtimes: DowntimeLine[];
  remarks: string;
}
export type Rows = Record<string, MachineRow>;
/** Materials by item id. An item without an entry has not been asked for yet. */
export type Materials = Record<string, ItemMaterials | 'loading' | 'failed'>;
/** The last good answer per item, so names and stores stay readable while the stock is read again. */
export type Catalog = Record<string, ItemMaterials>;

export const MAX_ITEMS = 4;
export const MAX_REJECTIONS = 4;
export const MAX_DOWNTIMES = 10;
/** Below this share of the prorated target a machine needs its own downtime or reason. The server applies the same limit. */
export const REASON_BELOW_PCT = 70;
const LONG_SHIFT_HOURS = 12;
const LONG_SHIFT_DUTY_HOURS = 8;
/** The most the server takes as remarks of one machine. */
const MAX_REMARKS = 500;

// ─── Shift hours ─────────────────────────────────────────────────────────────

export const isLongShift = (plannedHours: number) => plannedHours >= LONG_SHIFT_HOURS;
/** A 12-hour shift is 8 duty hours plus 4 of overtime unless the supervisor changes it. */
export const defaultOvertime = (plannedHours: number) => (isLongShift(plannedHours) ? 4 : 0);
export const shiftMinutes = (plannedHours: number, overtimeHours: number) =>
  Math.round(((isLongShift(plannedHours) ? LONG_SHIFT_DUTY_HOURS : plannedHours) + overtimeHours) * 60);
/** Downtime cannot be longer than the shift worked, nor than the shift's planned hours. */
export const downtimeLimit = (plannedHours: number, overtimeHours: number) =>
  Math.min(shiftMinutes(plannedHours, overtimeHours), Math.round(plannedHours * 60));

// ─── One machine ─────────────────────────────────────────────────────────────

export const newRow = (machine: SheetMachine, items: SheetItem[]): MachineRow => {
  const itemId = machine.lastItemId ?? items.find((i) => machine.targets[i.id])?.id;
  return {
    active: !machine.entries.length && !machine.underMaintenance && Boolean(itemId),
    lines: [{ itemId, quantity: null }],
    operator: '', rejections: [], noRejection: false, processScrapKg: null, pvcRejectionKg: null, rejectionReason: '', downtimes: [], remarks: '',
  };
};

/** Something was typed that a reload would lose. */
export const isTouched = (row: MachineRow) =>
  row.lines.some((l) => l.quantity !== null) || Boolean(row.operator) || row.rejections.length > 0 || row.downtimes.length > 0
  || row.noRejection || row.pvcRejectionKg !== null || Boolean(row.rejectionReason) || Boolean(row.remarks);

const sum = <T,>(rows: T[], value: (row: T) => number | null | undefined) => rows.reduce((total, row) => total + (value(row) || 0), 0);

export const ownDowntime = (row: MachineRow) => sum(row.downtimes, (d) => d.minutes);
export const rejectedQuantity = (row: MachineRow) => sum(row.rejections, (r) => r.quantity);
/** Rejection of one item on the machine. */
export const rejectedOf = (row: MachineRow, output: number) => sum(row.rejections.filter((r) => (r.output ?? 0) === output), (r) => r.quantity);
export const outputQuantity = (row: MachineRow) => sum(row.lines, (l) => l.quantity);

/** The items of the output lines, in their order. */
export const lineItems = (row: MachineRow, items: SheetItem[]) => row.lines.map((l) => items.find((i) => i.id === l.itemId));

/** Takes an item off the machine, with the rejection entered for it. */
export const withoutLine = (row: MachineRow, index: number): Partial<MachineRow> => ({
  lines: row.lines.filter((_, i) => i !== index),
  rejections: row.rejections.filter((r) => r.output !== index).map((r) => ((r.output ?? 0) > index ? { ...r, output: r.output! - 1 } : r)),
});

// ─── Weight and metres ───────────────────────────────────────────────────────

/** KG per metre from Item Master, for an item counted in metres. 0 for any other item: it is typed in its own unit only. */
export const kgPerMetre = (uom?: string | null, weightPerMeter?: number | string | null) =>
  (productionUnit(uom) === 'M' ? Math.max(0, Number(weightPerMeter) || 0) : 0);

export interface ItemWeight { weightPerMeter?: number | null; weightPerPiece?: number | null; piecesPerKg?: number | null }

/** KG of one metre or one piece. 0 when Item Master has no weight, and for an item counted in KG: neither can be converted. */
export const kgPerUnit = (uom?: string | null, item?: ItemWeight | null) =>
  (productionUnit(uom) === 'KG' ? 0 : productionQtyToKg(1, uom ?? '', item) ?? 0);

/** Counted one by one, so never in fractions. */
export const isCounted = (uom?: string | null) => /^(PCS|PC|NOS|EA)$/i.test(uom ?? '');

/* Rounded as in the full entry form: pieces whole, metres to 2 decimals, weight to 4. */
export const quantityOf = (kg: number, perUnit: number, uom?: string | null) =>
  (isCounted(uom) ? Math.round(kg / perUnit) : Math.round((kg / perUnit) * 100) / 100);
export const kgOf = (quantity: number, perUnit: number) => Math.round(quantity * perUnit * 10000) / 10000;

/** Rejection that was weighed stays as typed when its item changes; its metres or pieces follow the new item. */
export function weigh(line: RejectionLine, uom?: string | null, item?: ItemWeight | null): RejectionLine {
  if (line.kg === undefined || line.kg === null) return line;
  const perUnit = kgPerUnit(uom, item);
  // An item without a weight cannot be typed in KG, so its rejection has to be entered again.
  return perUnit > 0 ? { ...line, quantity: quantityOf(line.kg, perUnit, uom) } : { ...line, quantity: null, kg: item ? null : line.kg };
}

export function weighAgain(row: MachineRow, items: SheetItem[]): MachineRow {
  const made = lineItems(row, items);
  return { ...row, rejections: row.rejections.map((r) => weigh(r, made[r.output ?? 0]?.uom, made[r.output ?? 0])) };
}

/** "= 90.44 KG" for metres or pieces. Nothing when Item Master has no weight, or the amount is in KG already. */
export function weightText(quantity: number | null, uom: string, item?: ItemWeight | null): string | null {
  const kg = quantity && productionUnit(uom) !== 'KG' ? productionQtyToKg(quantity, uom, item) : null;
  return kg === null ? null : `= ${formatNumber(kg)} KG`;
}

// ─── What the remarks carry ──────────────────────────────────────────────────

export const isSpiral = (departmentName?: string | null) => /spiral/i.test(departmentName ?? '');

type RemarkParts = Pick<MachineRow, 'remarks' | 'pvcRejectionKg' | 'rejectionReason'>;
const PVC_TAG = /(?:^|\|)\s*PVC Rejection \(KG\):\s*([\d.]+)\s*(?=\||$)/i;
/* Not "Rejection Remarks": the server keeps the categories under that name and drops anything else it finds there. */
const REASON_TAG = /(?:^|\|)\s*Rejection Reason:\s*([^|]*)/i;

const SPLIT_TAG = /(?:^|\|)\s*Rejection by Item:\s*([^|]*)/i;

/** Remarks as they are saved, each part on its own: "Coil change | PVC Rejection (KG): 1.25 | Rejection Reason: Strip twisted". */
export const joinRemarks = ({ remarks, pvcRejectionKg, rejectionReason }: RemarkParts, split = '') => [
  remarks.trim(),
  pvcRejectionKg ? `PVC Rejection (KG): ${pvcRejectionKg}` : '',
  rejectionReason.trim() && `Rejection Reason: ${rejectionReason.replace(/\|/g, '/').trim()}`,
  split && `Rejection by Item: ${split}`,
].filter(Boolean).join(' | ');

/** The parts again. Remarks without any of them come back unchanged. */
export function splitRemarks(saved: string): RemarkParts {
  const kg = Number(saved.match(PVC_TAG)?.[1]);
  const pvcRejectionKg = kg > 0 ? kg : null;
  const rejectionReason = saved.match(REASON_TAG)?.[1].trim() ?? '';
  if (!pvcRejectionKg && !rejectionReason && !SPLIT_TAG.test(saved)) return { remarks: saved, pvcRejectionKg, rejectionReason };
  const own = (pvcRejectionKg ? saved.replace(PVC_TAG, '') : saved).replace(REASON_TAG, '').replace(SPLIT_TAG, '');
  return { remarks: own.replace(/^\s*\|\s*/, '').trim(), pvcRejectionKg, rejectionReason };
}

// ─── Rejection of several items ──────────────────────────────────────────────

/*
 * The server records the rejection of a machine as a whole, on the item it gets
 * first, and draws that item's material for it. Which item each part belongs to
 * is kept in the remarks: "[WIP-CS-002] Head Crack (104.17 M), [WIP-CS-004] Bent Wire (3 M)".
 */

const tidyCategory = (category: string) => category.replace(/\|/g, '/').trim();

/** One line per category: the same one on two items is a single line for the server. */
export function rejectionTotals(rejections: RejectionLine[]): Array<{ category: string; quantity: number }> {
  const totals = new Map<string, { category: string; quantity: number }>();
  for (const r of rejections) {
    const category = tidyCategory(r.category);
    const known = totals.get(category.toLowerCase()) ?? { category, quantity: 0 };
    totals.set(category.toLowerCase(), { ...known, quantity: Number((known.quantity + (r.quantity ?? 0)).toFixed(4)) });
  }
  return [...totals.values()];
}

/** The rejection by item, for the remarks. Empty for a machine with one item. */
export const rejectionSplit = (row: MachineRow, codes: Array<string | undefined>, uom: string) => (
  row.lines.length < 2 || row.rejections.some((r) => r.output === undefined) ? ''
    : row.rejections.map((r) => `[${codes[r.output!] ?? ''}] ${tidyCategory(r.category)} (${Number((r.quantity ?? 0).toFixed(4))} ${uom})`).join(', '));

/** That part of saved remarks as lines again. Empty when there is none, or an item is no longer on the entry. */
export function readSplit(saved: string, codes: Array<string | undefined>): RejectionLine[] {
  const text = saved.match(SPLIT_TAG)?.[1].trim() ?? '';
  const lines = [...text.matchAll(/\[([^\]]+)\] (.+?) \(([\d.]+) [A-Za-z]+\)(?:, (?=\[)|$)/g)]
    .map(([, code, category, quantity]) => ({ category, quantity: Number(quantity), output: codes.indexOf(code) }));
  return lines.some((l) => l.output < 0) ? [] : lines;
}

/**
 * The output line that is posted first. When only another item was rejected it is that one, so its own material is drawn. The server
 * reads the machine's target from the first item too, so the order stays when the two targets differ.
 */
export function mainLine(machine: SheetMachine, row: MachineRow): number {
  const rejected = [...new Set(row.rejections.map((r) => r.output ?? 0))];
  if (rejected.length !== 1 || !row.lines[rejected[0]]) return 0;
  const [first, other] = [0, rejected[0]].map((i) => machine.targets[row.lines[i].itemId ?? '']);
  return first && other && first.targetQuantity === other.targetQuantity && first.standardHours === other.standardHours && first.uom === other.uom
    ? rejected[0] : 0;
}
export const postedLines = (row: MachineRow, main: number) => [row.lines[main], ...row.lines.filter((_, i) => i !== main)];

/** What is wrong with the rejection lines themselves. */
export function rejectionLineIssues(row: MachineRow): string[] {
  const issues: string[] = [];
  if (row.rejections.some((r) => !r.category.trim() || !(Number(r.quantity) > 0))) {
    issues.push('Complete each rejection line with a category and quantity, or remove it.');
  }
  if (row.lines.length > 1 && row.rejections.some((r) => r.output === undefined)) issues.push('Select the item of each rejection line.');
  const keys = row.rejections.filter((r) => r.category.trim()).map((r) => `${r.output ?? 0}|${tidyCategory(r.category).toLowerCase()}`);
  if (new Set(keys).size !== keys.length) issues.push('A rejection category is entered twice for the same item.');
  return issues;
}

/** Rejection stays within the output of its item, and all of it within that of the item the server records it on. */
export function rejectionLimitIssues(row: MachineRow, main: number, names: Array<string | undefined>): string[] {
  const issues = row.lines.flatMap(({ quantity }, i) => (quantity !== null && rejectedOf(row, i) > quantity
    ? [`Rejection of ${names[i] ?? 'the item'} cannot be more than its output.`] : []));
  const most = row.lines[main].quantity;
  if (!issues.length && most !== null && rejectedQuantity(row) > most) {
    issues.push(`Rejection of all items together cannot be more than the output of ${names[main] ?? 'the first item'}.`);
  }
  return issues;
}

export interface Hours { shift: number; limit: number; common: number }

/** Target for the hours the machine really ran, the way the posting engine prorates it. */
export function proratedTarget(machine: SheetMachine, row: MachineRow, hours: Hours): { quantity: number; uom: string } | null {
  const target = machine.targets[row.lines[0]?.itemId ?? ''];
  if (!target || !(target.standardHours > 0)) return null;
  const running = Math.max(0, hours.shift - hours.common - ownDowntime(row)) / 60;
  return { quantity: (target.targetQuantity * running) / target.standardHours, uom: target.uom };
}

export const achievement = (output: number, target: number) => (target > 0 ? (output / target) * 100 : null);

export type StockState = 'loading' | 'failed' | 'blocked' | 'none' | 'ok';

/** Can this item be produced from what is in the stores right now? */
export function stockState(itemId: string | undefined, materials: Materials): StockState {
  const found = itemId ? materials[itemId] : undefined;
  if (!found || found === 'loading') return 'loading';
  if (found === 'failed') return 'failed';
  if (found.blockReason || !found.inputs.length) return 'blocked';
  return found.inputs.some((i) => i.available <= 0) ? 'none' : 'ok';
}

/** Why a machine cannot be entered at all. Empty when it can. */
export function machineBlock(machine: SheetMachine, row: MachineRow, items: SheetItem[], materials: Materials): string | null {
  const itemId = row.lines[0]?.itemId;
  if (!itemId) {
    return row.material ? 'Select the item made from this material.'
      : row.source ? 'Select the input material.' : 'Select the item this machine ran.';
  }
  if (!machine.targets[itemId]) return 'No machine target covers this item. Add one in Machine Targets or pick another item.';
  const unit = items.find((i) => i.id === itemId)?.uom;
  const targetUnit = machine.targets[itemId].uom;
  if (unit && targetUnit && unit !== targetUnit) {
    return `The machine target is in ${targetUnit} but this item is counted in ${unit}. Correct it in Machine Targets or pick another item.`;
  }
  switch (stockState(itemId, materials)) {
    case 'loading': return 'Input stock is still being checked.';
    case 'failed': return 'Input stock could not be checked. Retry the stock check.';
    case 'blocked': return (materials[itemId] as ItemMaterials).blockReason ?? 'No input material is mapped to this item.';
    case 'none': return 'No input stock. Receive material, pick another item or set the machine to Idle.';
    default: return null;
  }
}

// ─── Input material and source store ─────────────────────────────────────────

/*
 * Posting draws the material that is mapped to the item, from the store of the
 * department that makes it. So a source and a material are chosen by moving to
 * the item made from them: what the card shows is always what will be posted.
 */

export interface Choice { value: string; name: string; code?: string; note?: string }

const distinct = (values: string[]) => [...new Set(values)].sort();
/** An item made from two strips needs both: together they are one choice. */
const materialKey = (found: ItemMaterials) => distinct(found.inputs.map((i) => i.itemId)).join('|');
const sourceKey = (found: ItemMaterials) => distinct(found.inputs.map((i) => i.store?.id ?? '')).join('|');

const toChoice = (value: string, parts: Array<{ name: string; code: string }>, note?: string): Choice => (parts.length === 1
  ? { value, ...parts[0], note } : { value, name: parts.map((p) => nameCode(p.name, p.code)).join(' + '), note });

const sourceChoice = (found: ItemMaterials): Choice => {
  const stores = new Map(found.inputs.map((i) => [i.store?.id ?? '', i.store ?? { name: 'No store linked', code: '' }]));
  return toChoice(sourceKey(found), [...stores.values()].map(({ name, code }) => ({ name, code })));
};
const materialChoice = (found: ItemMaterials): Choice => toChoice(
  materialKey(found), found.inputs.map((i) => ({ name: i.name, code: i.itemCode })),
  found.inputs.map((i) => `${formatNumber(i.available)} ${i.uom}`).join(' + '),
);

/** What a machine draws on now: from its item, else what was picked so far. */
export function pickedInputs(row: MachineRow, catalog: Catalog): { source?: Choice; material?: Choice } {
  const all = Object.values(catalog).filter((f) => f.inputs.length);
  const itemId = row.lines[0]?.itemId;
  const found = itemId ? all.find((f) => f.itemId === itemId) : all.find((f) => materialKey(f) === row.material);
  if (found) return { source: sourceChoice(found), material: materialChoice(found) };
  const source = itemId ? undefined : all.find((f) => sourceKey(f) === row.source);
  return { source: source && sourceChoice(source) };
}

/** Sources of the department's items, and the materials of one source (of every source when none is picked). */
export function inputChoices(items: SheetItem[], catalog: Catalog, source?: string): { sources: Choice[]; materials: Choice[] } {
  const found = items.map((i) => catalog[i.id]).filter((f) => f?.inputs.length);
  const unique = (choices: Choice[]) => [...new Map(choices.map((c) => [c.value, c])).values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    sources: unique(found.map(sourceChoice)),
    materials: unique(found.filter((f) => !source || sourceKey(f) === source).map(materialChoice)),
  };
}

const itemsMadeFrom = (items: SheetItem[], catalog: Catalog, material: string) =>
  items.filter((i) => catalog[i.id]?.inputs.length && materialKey(catalog[i.id]) === material);

/** The items a machine can still be set to: all of them, or while its item is open only those that fit what was picked. */
export function itemChoices(row: MachineRow, items: SheetItem[], catalog: Catalog): SheetItem[] {
  if (row.lines[0]?.itemId) return items;
  if (row.material) return itemsMadeFrom(items, catalog, row.material);
  return row.source ? items.filter((i) => catalog[i.id]?.inputs.length && sourceKey(catalog[i.id]) === row.source) : items;
}

const withItem = (row: MachineRow, itemId: string | undefined, picked: Pick<MachineRow, 'source' | 'material'> = {}): Partial<MachineRow> => ({
  source: picked.source, material: picked.material, lines: row.lines.map((line, i) => (i === 0 ? { ...line, itemId } : line)),
});

/** Moves a machine to another material. Its item follows when only one is made from it, else it has to be picked. */
export function pickMaterial(machine: SheetMachine, row: MachineRow, items: SheetItem[], catalog: Catalog, material: string): Partial<MachineRow> {
  const made = itemsMadeFrom(items, catalog, material);
  if (made.some((i) => i.id === row.lines[0].itemId)) return {};
  const covered = made.filter((i) => machine.targets[i.id]);
  const options = covered.length ? covered : made;
  return options.length === 1 ? withItem(row, options[0].id) : withItem(row, undefined, { material, source: made[0] && sourceKey(catalog[made[0].id]) });
}

/** Moves a machine to another source. The material has to be picked again unless that source has only one. */
export function pickSource(machine: SheetMachine, row: MachineRow, items: SheetItem[], catalog: Catalog, source: string): Partial<MachineRow> {
  if (pickedInputs(row, catalog).source?.value === source) return {};
  const { materials } = inputChoices(items, catalog, source);
  return materials.length === 1 ? pickMaterial(machine, row, items, catalog, materials[0].value) : withItem(row, undefined, { source });
}

/** "250*17 Outer Straight · [WIP-ST-011] from ST Straightener Department" */
export function inputText(found?: ItemMaterials): string {
  if (!found?.inputs.length) return '';
  const stores = [...new Set(found.inputs.map((i) => i.store?.name ?? 'no store'))];
  return `${found.inputs.map((i) => nameCode(i.name, i.itemCode)).join(' + ')} from ${stores.join(' + ')}`;
}

// ─── The whole sheet ─────────────────────────────────────────────────────────

interface Need { input: MaterialInput; quantity: number; machineIds: string[] }

/** Material the active machines need together, per material and store. */
export function materialNeeds(machines: SheetMachine[], rows: Rows, materials: Materials): Need[] {
  const needs = new Map<string, Need>();
  for (const machine of machines) {
    const { id } = machine;
    const row = rows[id];
    const main = mainLine(machine, row);
    row.lines.forEach((line, index) => {
      const found = line.itemId ? materials[line.itemId] : undefined;
      const quantity = (line.quantity ?? 0) + (index === main ? rejectedQuantity(row) : 0);
      if (!found || typeof found === 'string' || quantity <= 0) return;
      for (const input of found.inputs) {
        const key = `${input.itemId}|${input.store?.id ?? ''}`;
        const need = needs.get(key) ?? { input, quantity: 0, machineIds: [] };
        need.quantity += input.perUnit * quantity;
        if (!need.machineIds.includes(id)) need.machineIds.push(id);
        needs.set(key, need);
      }
    });
  }
  return [...needs.values()];
}

/** What still stops one machine from being saved, in the order the row is filled in. */
export function rowIssues(machine: SheetMachine, row: MachineRow, items: SheetItem[], materials: Materials, hours: Hours): string[] {
  const issues: string[] = [];
  const block = machineBlock(machine, row, items, materials);
  if (block) return [block];
  const used = row.lines.map((l) => l.itemId);
  if (used.some((id) => !id)) issues.push('Select the second item or remove its line.');
  if (new Set(used).size !== used.length) issues.push('The same item is entered twice.');
  if (new Set(used.filter(Boolean).map((id) => items.find((i) => i.id === id)?.uom)).size > 1) {
    issues.push('Items with different units cannot share one entry.');
  }
  for (const line of row.lines.slice(1)) {
    const state = line.itemId ? stockState(line.itemId, materials) : 'ok';
    if (state !== 'ok') {
      const name = items.find((i) => i.id === line.itemId)?.name ?? 'The added item';
      issues.push(state === 'loading' ? `Input stock of ${name} is still being checked.`
        : state === 'failed' ? `Input stock of ${name} could not be checked. Retry the stock check.`
          : state === 'none' ? `${name} has no input stock.` : `${name} has no input material mapped.`);
    }
  }
  if (!row.operator.trim()) issues.push('Enter the operator.');
  const down = ownDowntime(row) + hours.common;
  const idleAllShift = down >= hours.shift;
  if (!idleAllShift && row.lines.some((l) => l.quantity === null)) issues.push('Enter the output quantity. Use 0 if nothing was produced.');

  const made = lineItems(row, items);
  if (!idleAllShift && !row.rejections.length && !row.noRejection && !row.pvcRejectionKg) issues.push('Record the rejection or confirm there was none.');
  issues.push(...rejectionLineIssues(row), ...rejectionLimitIssues(row, mainLine(machine, row), made.map((i) => i?.name)));
  if (rejectionTotals(row.rejections).length > MAX_REJECTIONS) issues.push(`Use up to ${MAX_REJECTIONS} different rejection categories on one machine.`);

  if (row.processScrapKg) {
    const outputs = row.lines.map((l) => {
      const item = items.find((i) => i.id === l.itemId);
      return { produced: l.quantity ?? 0, rejected: 0, producedKg: productionQtyToKg(l.quantity ?? 0, item?.uom ?? '', item) };
    });
    const { error } = checkProductionScrap(outputs, row.processScrapKg, true);
    if (error) issues.push(error);
  }

  if (row.downtimes.some((d) => !d.reason || !(Number(d.minutes) > 0))) {
    issues.push('Complete each downtime line with a reason and minutes, or remove it.');
  }
  if (down > hours.limit) issues.push(`Downtime is ${formatNumber(down)} min, longer than the ${formatNumber(hours.limit)} min shift.`);
  else if (idleAllShift && outputQuantity(row) + rejectedQuantity(row) > 0) {
    issues.push('The machine is down for the whole shift but has output. Correct one of them.');
  }

  if (joinRemarks(row, rejectionSplit(row, made.map((i) => i?.itemCode), made[0]?.uom ?? '')).length > MAX_REMARKS) issues.push('The remarks are too long. Shorten them a little.');

  const target = proratedTarget(machine, row, hours);
  if (target && target.quantity > 0 && row.lines.every((l) => l.quantity !== null)) {
    const reached = achievement(outputQuantity(row), target.quantity)!;
    if (reached < REASON_BELOW_PCT && !row.remarks.trim() && !row.downtimes.length) {
      issues.push(`Output is ${formatNumber(reached, 1)}% of target. Record this machine's downtime or a reason.`);
    }
  }
  return issues;
}

/** Issues by machine id for every active machine, shared material included. Machines without issues are left out. */
export function sheetIssues(machines: SheetMachine[], rows: Rows, items: SheetItem[], materials: Materials, hours: Hours): Record<string, string[]> {
  const issues: Record<string, string[]> = {};
  for (const machine of machines) {
    const found = rowIssues(machine, rows[machine.id], items, materials, hours);
    if (found.length) issues[machine.id] = found;
  }
  for (const { input, quantity, machineIds } of materialNeeds(machines, rows, materials)) {
    if (quantity <= input.available + 0.0001) continue;
    const text = `${input.name || input.itemCode}: ${machineIds.length > 1 ? 'these machines together need' : 'needs'} `
      + `${formatNumber(quantity)} ${input.uom}, ${input.store?.name ?? 'the store'} has ${formatNumber(input.available)} ${input.uom}.`;
    for (const id of machineIds) issues[id] = [...(issues[id] ?? []), text];
  }
  return issues;
}

export interface UnitTotal { uom: string; target: number; output: number; rejection: number }

/** Department totals, one per unit. Different units are never added together. */
export function unitTotals(machines: SheetMachine[], rows: Rows, items: SheetItem[], hours: Hours): UnitTotal[] {
  const totals = new Map<string, UnitTotal>();
  for (const machine of machines) {
    const row = rows[machine.id];
    const target = proratedTarget(machine, row, hours);
    const uom = items.find((i) => i.id === row.lines[0].itemId)?.uom || target?.uom || '';
    const total = totals.get(uom) ?? { uom, target: 0, output: 0, rejection: 0 };
    total.target += target?.quantity ?? 0;
    total.output += outputQuantity(row);
    total.rejection += rejectedQuantity(row);
    totals.set(uom, total);
  }
  return [...totals.values()];
}

/** "31,700 PCS · 881.5 KG": one figure per unit, side by side. */
export const byUnit = (totals: UnitTotal[], pick: (total: UnitTotal) => number) =>
  totals.map((t) => `${formatNumber(pick(t))} ${t.uom}`).join(' · ') || '0';

/** Categories the rejection reports already use, the operator's own saved ones first. */
export function rejectionCategories(): string[] {
  const standard = [
    'Head Crack', 'Bent Wire', 'Overheated Wire', 'Dimensional Out', 'Surface Scratch / Mark', 'Gauge Variation',
    'Tensile / Brittleness Failure', 'Burr / Rough Edge', 'Plating Defect', 'Setup Scrap',
  ];
  try {
    // Written by the Daily Production Entry form.
    const saved = JSON.parse(localStorage.getItem('erp_rejection_reasons') ?? '[]');
    if (Array.isArray(saved)) return [...new Set([...saved.filter((s): s is string => typeof s === 'string'), ...standard])];
  } catch { /* fall back to the standard list */ }
  return standard;
}

export const minutesText = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
};
