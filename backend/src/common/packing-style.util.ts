/**
 * Packing style names as Daily Packing Entry records them ("Style: …"), with
 * known duplicate spellings merged into one name so screens and reports never
 * split the same packing across two rows.
 *
 * "Customer Branded Printed Bag (Poly Bag)" (written by the Safety Stock
 * allocation dialog) is the same packing as "Customer Branded Printed Bag".
 */
const STYLE_ALIASES: Array<[RegExp, string]> = [
  [/^customer\s+branded\s+printed\s+bag\s*\(\s*poly\s*bag\s*\)$/i, 'Customer Branded Printed Bag'],
  [/^customer\s+branded\s+printed\s+bag$/i, 'Customer Branded Printed Bag'],
];

export function normalizePackingStyle(style: unknown): string {
  const raw = String(style ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  for (const [pattern, name] of STYLE_ALIASES) {
    if (pattern.test(raw)) return name;
  }
  return raw;
}
