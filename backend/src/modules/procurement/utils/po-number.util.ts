/**
 * Division-prefixed purchase order numbers: PO-<DIV>-YYYY-XXXX.
 *
 * Known divisions use a fixed, recognizable prefix. Any other division uses
 * the letter part of its division code (e.g. DIV-003-NB -> NB), or the
 * initials of its name when the code has no letters.
 */
const KNOWN_DIVISION_PREFIXES: Array<{ match: RegExp; prefix: string }> = [
  { match: /control\s*cable/i, prefix: 'CCD' },
  { match: /spoke/i, prefix: 'SPD' },
  { match: /outer\s*casing/i, prefix: 'OCD' },
  { match: /wire\s*rod\s*drawing|\bwrd\b/i, prefix: 'WRD' },
];

const clean = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function divisionPoPrefix(name?: string | null, code?: string | null): string {
  const n = String(name || '').trim();
  for (const k of KNOWN_DIVISION_PREFIXES) {
    if (k.match.test(n)) return k.prefix;
  }
  // Letter-bearing segments of the code, ignoring the generic "DIV" segment.
  const segments = String(code || '')
    .split(/[^A-Za-z0-9]+/)
    .map(clean)
    .filter((s) => s && s !== 'DIV' && /[A-Z]/.test(s));
  if (segments.length) return segments[segments.length - 1].slice(0, 6);

  const initials = n
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w && !/^(and|of|the)$/i.test(w))
    .map((w) => w[0].toUpperCase())
    .join('');
  return initials ? initials.slice(0, 6) : '';
}

/** "PO-SPD-2026-" (or "PO-2026-" when there is no division). */
export function poNumberStem(divisionPrefix: string, year: number): string {
  return divisionPrefix ? `PO-${divisionPrefix}-${year}-` : `PO-${year}-`;
}

/** Next number after the highest existing sequence that uses this stem. */
export function nextPoNumber(stem: string, existingCodes: string[]): string {
  let max = 0;
  for (const code of existingCodes) {
    if (!code || !code.toUpperCase().startsWith(stem.toUpperCase())) continue;
    const tail = code.slice(stem.length);
    if (/^\d+$/.test(tail)) max = Math.max(max, Number(tail));
  }
  return `${stem}${String(max + 1).padStart(4, '0')}`;
}

/** Trimmed, upper-case-insensitive comparable form of a user-entered PO number. */
export function normalizePoNumber(value?: string | null): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}
