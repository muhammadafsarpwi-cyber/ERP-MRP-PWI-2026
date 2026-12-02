import { ComponentType } from '../entities/machine-component.entity';

/**
 * M9: machine component type from the Item Master, not from name keywords.
 *
 * Order:
 *   1. the item type (BELT, BOBBIN, BEARING, DIE, TOOLS ...);
 *   2. the item category name / code, matched as whole words (singular or plural);
 *   3. otherwise Spare / Consumable.
 */
const SPECIFIC: Record<string, ComponentType> = {
  BELT: ComponentType.BELT,
  BOBBIN: ComponentType.BOBBIN,
  BEARING: ComponentType.BEARING,
  DIE: ComponentType.DIE,
};

const TOOLING_WORDS = new Set(['TOOL', 'TOOLS', 'TOOLING', 'MOULD', 'MOLD', 'FIXTURE']);
const SPARE_TYPES = new Set([
  'SPARE_PART',
  'MECH_SPARE',
  'CONSUMABLE',
  'CHAIN',
  'SEAL',
  'ELECTRICAL',
  'MECH_FITTINGS',
  'EQUIPMENT',
]);

const norm = (v?: string | null) => String(v || '').trim().toUpperCase().replace(/[-\s]+/g, '_');

/** Whole words of a category name / code, singularised (BELTS -> BELT, DIES -> DIE). */
const words = (v?: string | null): string[] =>
  String(v || '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('S') ? w.slice(0, -1) : w));

export function classifyComponentType(
  itemType?: string | null,
  categoryName?: string | null,
  categoryCode?: string | null,
): ComponentType {
  const t = norm(itemType);
  const singular = t.length > 3 && t.endsWith('S') ? t.slice(0, -1) : t;
  if (SPECIFIC[t]) return SPECIFIC[t];
  if (SPECIFIC[singular]) return SPECIFIC[singular];

  const catWords = [...words(categoryName), ...words(categoryCode)];
  for (const w of catWords) {
    if (SPECIFIC[w]) return SPECIFIC[w];
  }
  if (TOOLING_WORDS.has(t) || TOOLING_WORDS.has(singular)) return ComponentType.TOOLING;
  if (SPARE_TYPES.has(t)) return ComponentType.SPARE_CONSUMABLE;
  if (catWords.some((w) => TOOLING_WORDS.has(w))) return ComponentType.TOOLING;
  return ComponentType.SPARE_CONSUMABLE;
}
