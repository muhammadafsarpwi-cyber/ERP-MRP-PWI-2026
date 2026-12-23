import type { MachineTarget } from '../entities/machine-target.entity';

/** The fields the rules below read; any Machine Target row satisfies it. */
export type TargetPeriod = Pick<MachineTarget, 'id' | 'itemId' | 'effectiveFrom' | 'effectiveTo'>;

/** Which part of the Machine Targets master supplied the target. */
export type TargetMatch = 'ITEM' | 'INPUT_ITEM' | 'GENERIC' | 'OTHER_ITEM';

/** 'YYYY-MM-DD' of a date column or parameter, so periods compare as text. */
export const isoDay = (value: string | Date): string =>
  (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10);

/** The row's own period closed before `date`. */
export const hasEnded = (t: TargetPeriod, date: string | Date): boolean =>
  !!t.effectiveTo && isoDay(t.effectiveTo) < isoDay(date);

const newestFirst = (a: TargetPeriod, b: TargetPeriod): number =>
  isoDay(b.effectiveFrom).localeCompare(isoDay(a.effectiveFrom)) || String(a.id).localeCompare(String(b.id));

/**
 * The targets that govern ONE machine + shift on a date, newest first, at most
 * one per item (the generic, item-less target counts as an item of its own).
 *
 * `rows` are the switched-on ACTIVE rows of that machine + shift. A row whose
 * `effectiveTo` has passed stays in force until something newer replaces it, so
 * a lapsed end date never leaves a running machine without a target:
 *  - a row inside its period beats an ended row of the same item;
 *  - an ended item target is replaced by a newer generic target in its period;
 *  - an ended generic target is replaced by any newer target in its period.
 */
export function targetsInForce<T extends TargetPeriod>(rows: T[], date: string | Date): T[] {
  const day = isoDay(date);
  const started = rows.filter((r) => isoDay(r.effectiveFrom) <= day).sort(newestFirst);
  const current = started.filter((r) => !hasEnded(r, day));
  const isNewer = (a: T, b: T) => isoDay(a.effectiveFrom) > isoDay(b.effectiveFrom);

  const byItem = new Map<string, T>();
  for (const r of current) {
    const key = r.itemId ?? '';
    if (!byItem.has(key)) byItem.set(key, r);
  }
  for (const r of started) {
    const key = r.itemId ?? '';
    if (byItem.has(key)) continue;
    const replaced = current.some((c) => isNewer(c, r) && (!r.itemId || !c.itemId));
    if (!replaced) byItem.set(key, r);
  }
  return [...byItem.values()].sort((a, b) =>
    Number(hasEnded(a, day)) - Number(hasEnded(b, day)) || newestFirst(a, b));
}

/**
 * The machine's shift target(s) while no item is chosen: `targetsInForce`
 * without ended targets that the machine has since moved on from, i.e. another
 * target started after they closed.
 */
export function shiftTargets<T extends TargetPeriod>(inForce: T[], date: string | Date): T[] {
  const current = inForce.filter((t) => !hasEnded(t, date));
  return inForce.filter((t) => !hasEnded(t, date)
    || !current.some((c) => isoDay(c.effectiveFrom) >= isoDay(t.effectiveTo as string)));
}

/**
 * The target for one produced item out of `targetsInForce`:
 * the item's own target, then the target set on the material it is made from
 * (flattening targets are often set on the wire), then the generic target, then
 * the newest target of the machine.
 */
export function pickTarget<T extends TargetPeriod>(
  inForce: T[],
  itemId?: string | null,
  inputItemIds: Array<string | null | undefined> = [],
): { target: T; matchedOn: TargetMatch } | null {
  if (itemId) {
    const own = inForce.find((t) => t.itemId === itemId);
    if (own) return { target: own, matchedOn: 'ITEM' };
    for (const inputId of inputItemIds) {
      const onInput = inputId ? inForce.find((t) => t.itemId === inputId) : undefined;
      if (onInput) return { target: onInput, matchedOn: 'INPUT_ITEM' };
    }
  }
  const generic = inForce.find((t) => !t.itemId);
  if (generic) return { target: generic, matchedOn: 'GENERIC' };
  return inForce[0] ? { target: inForce[0], matchedOn: 'OTHER_ITEM' } : null;
}
