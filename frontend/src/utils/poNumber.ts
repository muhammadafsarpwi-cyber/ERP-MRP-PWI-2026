/**
 * Division prefix for purchase order numbers (PO-<DIV>-YYYYMMDD-NNNN).
 * Mirrors backend `po-number.util.ts`; the server's suggestion wins when available.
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
  return initials.slice(0, 6);
}
