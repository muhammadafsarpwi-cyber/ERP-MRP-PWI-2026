/**
 * Division prefix used in procurement document numbers (see document-number.util).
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

/** User-entered document number without stray spaces. */
export function normalizePoNumber(value?: string | null): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

/** Minimal query surface shared by EntityManager / QueryRunner / DataSource. */
export interface PoNumberQueryable {
  query(sql: string, params?: unknown[]): Promise<any>;
}

/**
 * Division of a new document: the explicit division, otherwise the division of the
 * target warehouse. Returns null when neither is known.
 */
export async function resolvePoDivisionId(
  db: PoNumberQueryable,
  input: { divisionId?: string | null; warehouseId?: string | null },
): Promise<string | null> {
  const explicit = String(input.divisionId || '').trim();
  if (explicit) return explicit;
  const wh = String(input.warehouseId || '').trim();
  if (!wh) return null;
  try {
    const rows = await db.query('SELECT division_id FROM warehouses WHERE id = $1 LIMIT 1', [wh]);
    return rows?.[0]?.division_id ? String(rows[0].division_id) : null;
  } catch {
    return null;
  }
}
