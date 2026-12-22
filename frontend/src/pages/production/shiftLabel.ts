/**
 * One shift label for Daily Production Entry and the Packing Production Register,
 * e.g. "General Shift (8:30 AM - 5:30 PM) +2h OT" or "Shift A (7:00 AM - 3:00 PM)".
 */
export interface ShiftLike {
  id?: string | null;
  name?: string | null;
  shiftCode?: string | null;
  startTime?: string | null;
  endTime?: string | null;
}

const GENERAL_WINDOW = '8:30 AM - 5:30 PM';

/** "20:30:00" → "8:30 PM"; empty when there is no valid time. */
function clock(value?: string | null): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(value ?? '').trim());
  if (!m) return '';
  const hour = Number(m[1]);
  return `${hour % 12 || 12}:${m[2]} ${hour % 24 >= 12 ? 'PM' : 'AM'}`;
}

/** Hand packing batches are day work, whichever General code they were saved under. */
export function isHandPackingRow(row?: { machineNo?: string | null; packingBatches?: unknown[] } | null): boolean {
  return !!row?.packingBatches || /^HAND[-_ ]?PACK/i.test(String(row?.machineNo ?? ''));
}

export function shiftLabelParts(
  shift: ShiftLike | string | null | undefined,
  opts: { overtimeHours?: number; handPacking?: boolean } = {},
): { name: string; window: string; overtime: string } | null {
  const s: ShiftLike = typeof shift === 'string' ? { name: shift } : shift ?? {};
  const raw = String(s.name || s.shiftCode || '').trim();
  if (!raw) return null;

  const ot = Number(opts.overtimeHours) || 0;
  const overtime = ot > 0 ? `+${Math.round(ot * 100) / 100}h OT` : '';
  const start = clock(s.startTime);
  const end = clock(s.endTime);
  const configured = start && end ? `${start} - ${end}` : '';

  const text = `${raw} ${s.shiftCode ?? ''}`;
  if (/general/i.test(text)) {
    // The master marks night codes as "(N)", "(N+OT)" or "(Night)".
    const night = !opts.handPacking && /\(\s*N|night/i.test(text);
    return night
      ? { name: 'Night Shift', window: configured, overtime }
      : { name: 'General Shift', window: GENERAL_WINDOW, overtime };
  }
  // "Shift A (Morning)" → "Shift A": the time window replaces the note.
  const name = configured ? raw.replace(/\s*\([^)]*\)/g, '').trim() || raw : raw;
  return { name, window: configured, overtime };
}

export function formatShiftLabel(
  shift: ShiftLike | string | null | undefined,
  opts: { overtimeHours?: number; handPacking?: boolean; fallback?: string } = {},
): string {
  const parts = shiftLabelParts(shift, opts);
  if (!parts) return opts.fallback ?? '—';
  return [parts.name, parts.window && `(${parts.window})`, parts.overtime].filter(Boolean).join(' ');
}

/**
 * Fills in shift times from the shift master: the entry list API sends a shift
 * without them. Batches inside a consolidated packing entry are filled too.
 */
export function withShiftTimes<T extends object>(rows: T[], shifts: ShiftLike[]): T[] {
  if (shifts.length === 0) return rows;
  const byId = new Map(shifts.map((s) => [s.id, s]));
  return rows.map((row) => {
    const { shift, packingBatches } = row as { shift?: ShiftLike | null; packingBatches?: object[] };
    const master = shift?.id ? byId.get(shift.id) : undefined;
    if (!shift || !master) return row;
    return {
      ...row,
      shift: { ...shift, startTime: shift.startTime ?? master.startTime, endTime: shift.endTime ?? master.endTime },
      ...(packingBatches && { packingBatches: withShiftTimes(packingBatches, shifts) }),
    };
  });
}

/** Packing Register label: finds the time window of a saved shift name in the shift master. */
export function formatPackingShiftLabel(
  shiftName: string | null | undefined,
  shifts: ShiftLike[] = [],
  overtimeHours = 0,
): string {
  const name = String(shiftName ?? '').trim();
  const master = shifts.find((s) => String(s.name ?? '').trim() === name || s.shiftCode === name);
  return formatShiftLabel(master ?? (name || 'General Shift'), { overtimeHours, handPacking: true });
}
