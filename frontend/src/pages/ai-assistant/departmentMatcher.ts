/**
 * Finds the factory department(s) named in an English, Roman-Urdu or Urdu question,
 * including the way speech-to-text usually splits or misspells them
 * ("اس پارل" / "اسپیرل" / "spairal" = Spiral).
 *
 * The backend keeps an identical copy in
 * `backend/src/modules/ai/utils/department-match.util.ts`, and the browser copy is
 * `frontend/src/pages/ai-assistant/departmentMatcher.ts`. Change both together.
 */

export type DivisionKey = 'CCD' | 'SPI' | 'WRD' | 'OCD';

export interface DepartmentMatch {
  /** Canonical department keys (see `departmentKey`); empty when only a division was named. */
  keys: string[];
  /** The one division the named departments belong to, when it is unambiguous. */
  division?: DivisionKey;
  /** Departments of different divisions were named together ("Spiral and Swagging"). */
  crossDivision?: boolean;
}

interface DepartmentPattern {
  key: string;
  division?: DivisionKey;
  /** Patterns on lower-cased text. */
  latin: string;
  /** Urdu spellings; spaces between letters are tolerated automatically. */
  urdu: string[];
}

const PATTERNS: DepartmentPattern[] = [
  {
    key: 'spiral',
    division: 'CCD',
    latin: '(?:(?:is|as|us)\\s?)?sp[aeiy]{1,3}r[aeiou]{0,2}l|is\\s?pa+r[ae]?l',
    urdu: ['اسپائرل', 'سپائرل', 'اسپارل', 'سپارل', 'اسپیرل', 'سپیرل', 'اسپائیرل', 'سپائیرل', 'اسپرل', 'سپرل'],
  },
  {
    key: 'flattening',
    division: 'CCD',
    latin: 'fl[ae]t+[ei]?n*ing',
    urdu: ['فلیٹننگ', 'فلیٹنگ', 'فلیٹینگ', 'فلیٹنینگ', 'فلاٹننگ', 'فلٹننگ'],
  },
  { key: 'pvc', division: 'CCD', latin: 'p[\\s.]?v[\\s.]?c(?:\\s+coating)?|coating', urdu: ['پی وی سی'] },
  {
    key: 'cutting_packing',
    division: 'CCD',
    latin: 'cutting(?:\\s*(?:&|and|n|aur)\\s*pack(?:ing|aging))?',
    urdu: ['کٹنگ اور پیکنگ', 'کٹنگ اینڈ پیکنگ', 'کٹنگ پیکنگ', 'کٹنگ'],
  },
  { key: 'nipple_packing', division: 'SPI', latin: 'nipple\\s+pack(?:ing|aging)', urdu: ['نپل پیکنگ', 'نیپل پیکنگ'] },
  { key: 'nipple_plating', division: 'SPI', latin: 'nipple\\s+plat+ing', urdu: ['نپل پلیٹنگ', 'نیپل پلیٹنگ'] },
  { key: 'packing', division: 'SPI', latin: 'spoke\\s+pack(?:ing|aging)', urdu: ['اسپوک پیکنگ', 'سپوک پیکنگ'] },
  { key: 'packing', latin: 'pack(?:ing|aging)', urdu: ['پیکنگ', 'پیکینگ', 'پیکجنگ', 'پیکیجنگ'] },
  {
    key: 'plating',
    division: 'SPI',
    latin: '(?:spoke\\s+)?(?:electro\\s?)?plat+ing',
    urdu: ['اسپوک پلیٹنگ', 'سپوک پلیٹنگ', 'الیکٹرو پلیٹنگ', 'پلیٹنگ', 'پلیٹینگ', 'پلاٹنگ'],
  },
  {
    key: 'straightener',
    division: 'SPI',
    latin: 'str[aei]{1,2}(?:gh)?t+(?:en|n)?(?:er|ing)',
    urdu: ['اسٹریٹنر', 'سٹریٹنر', 'اسٹریٹینر', 'سٹریٹینر', 'اسٹیٹنر', 'سٹیٹنر', 'اسٹریٹننگ', 'سٹریٹننگ'],
  },
  {
    key: 'swagging',
    division: 'SPI',
    latin: 'sw[ae]{1,2}g+(?:ing|in)?',
    urdu: ['سویگنگ', 'سویجنگ', 'سواجنگ', 'سواگنگ', 'سوگنگ', 'سویگ', 'سوگ'],
  },
  {
    key: 'spoke',
    division: 'SPI',
    latin: 'spoke\\s+heading(?:\\s*(?:&|and)\\s*threading)?|spoke?',
    urdu: ['اسپوک ہیڈنگ', 'سپوک ہیڈنگ', 'اسپوک', 'سپوک', 'اسکوک'],
  },
];

const PRODUCTION_AREA =
  '(?:department|dept|division|section|production|output|machine|report|ڈیپارٹمنٹ|ڈپارٹمنٹ|ڈویژن|شعبہ|پروڈکشن|مشین|رپورٹ)';
/** Wire rod and outer casing are also item names, so they count only as "wire rod department / production". */
const DIVISION_ONLY: Array<{ division: DivisionKey; name: string }> = [
  { division: 'WRD', name: '(?:wire\\s?rods?|وا[یی]ر\\s*(?:را|رو)ڈ)' },
  { division: 'OCD', name: '(?:out+er\\s?casing|اوٹر\\s*کیسی?نگ)' },
];

const DEPARTMENT_WORD = /\b(?:department|dept|section)\b|ڈیپارٹمنٹ|ڈپارٹمنٹ|شعبہ/;
/** Item, stock and sales questions: "PVC stock" or "packing material supplier" name goods, not a department. */
const GOODS_CONTEXT =
  /\b(?:stock|inventory|grns?|receiv\w*|gate\s?pass\w*|raw\s+materials?|suppliers?|vendors?|purchase\w*|customers?|dispatch\w*|invoices?|sales)\b|اسٹاک|سٹاک|سپلایر|کسٹمر|گاہک|ڈسپیچ|سیلز|خرید/;
const DEPARTMENT_WISE = /\b(?:by|per|each|every|which)\s+(?:department|dept|section)s?\b|(?:ہر|کس|کون\s*سے)\s+(?:ڈیپارٹمنٹ|ڈپارٹمنٹ|شعب)|\b(?:department|dept|section)s?[\s-]*wise\b|\ball\s+(?:the\s+)?(?:departments|sections)\b|(?:ڈیپارٹمنٹ|ڈپارٹمنٹ)\s*وا[یی]ز|(?:تمام|سب)\s+(?:ڈیپارٹمنٹ|ڈپارٹمنٹ|شعب)/;
const PRODUCTION_CONTEXT =
  /\b(?:department|dept|section|production|output|target|efficiency|downtime|machines?|scrap|rejections?|operators?|overtime|report)\b|ڈیپارٹمنٹ|ڈپارٹمنٹ|شعبہ|پروڈکشن|ٹارگٹ|مشین|سکریپ|ریجیکشن|رپورٹ|ڈاون/;
const ONLY_BEFORE = /(?:^|\s)(?:only|just|sirf|صرف)(?:\s+(?:the|this|is|اس|اسی))?\s*$/;
const NEGATED_BEFORE = /\b(?:not|except|without|excluding)\s*$/;
const NEGATED_AFTER = /^\s*(?:(?:department|dept|ڈیپارٹمنٹ)\s*)?(?:(?:ki|ka|ke|کی|کا|کے)\s*)?(?:nah[iey]+n?\b|نہیں|علاوہ|ilawa\b)/;
const JOINER = /^\s*(?:,|،|&|and|aur|or|اور|یا)\s*$/;

/** Lower-case and fold Arabic/Urdu letter variants, diacritics and zero-width characters. */
export function normalizeDepartmentText(input: string): string {
  return (input || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640\u200B-\u200F\u2060\uFEFF]/g, '')
    .replace(/[\u064A\u0649\u0626]/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/[\u0622\u0623\u0625]/g, '\u0627')
    .replace(/\u0624/g, '\u0648')
    .replace(/[\u0647\u0629\u06C2\u06C3]/g, '\u06C1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Urdu/Arabic letters only, so "،" and "۔" count as word boundaries. */
const URDU_LETTER = '\\u0620-\\u065F\\u066E-\\u06D3\\u06D5\\u06FA-\\u06FF';

const COMPILED = PATTERNS.map((p) => {
  const urdu = p.urdu
    .map((word) => Array.from(normalizeDepartmentText(word).replace(/ /g, '')).join('\\s*'))
    .join('|');
  return {
    key: p.key,
    division: p.division,
    regex: `(?<![a-z0-9])(?:${p.latin})(?![a-z])|(?<![${URDU_LETTER}])(?:${urdu})(?![${URDU_LETTER}])`,
  };
});

/** True for "all departments" / "تمام ڈیپارٹمنٹ": the user wants to leave a single-department view. */
export function asksForAllDepartments(question: string): boolean {
  return /\ball\s+(?:the\s+)?(?:departments|sections)\b|(?:تمام|سب)\s+(?:ڈیپارٹمنٹ|ڈپارٹمنٹ|شعب)/.test(
    normalizeDepartmentText(question),
  );
}

export function matchDepartments(question: string): DepartmentMatch | null {
  const text = normalizeDepartmentText(question);
  if (!text) return null;
  if (GOODS_CONTEXT.test(text) && !DEPARTMENT_WORD.test(text)) return null;

  interface Hit { key: string; division?: DivisionKey; start: number; end: number }
  const all: Hit[] = [];
  COMPILED.forEach((p) => {
    const re = new RegExp(p.regex, 'g');
    for (let m = re.exec(text); m; m = re.exec(text)) {
      all.push({ key: p.key, division: p.division, start: m.index, end: m.index + m[0].length });
    }
  });

  // "Spoke Packing" is one department, not Spoke plus Packing: the longest overlapping name wins.
  let hits: Hit[] = [];
  all
    .sort((a, b) => b.end - b.start - (a.end - a.start))
    .forEach((h) => {
      if (!hits.some((k) => h.start < k.end && k.start < h.end)) hits.push(h);
    });
  hits.sort((a, b) => a.start - b.start);

  // The word "Spoke" also names the division and the product.
  hits = hits.filter((h) => {
    if (h.key !== 'spoke' || /heading|ہیڈنگ/.test(text.slice(h.start, h.end))) return true;
    const after = text.slice(h.end);
    if (/^\s*(?:division|div\b|ڈویژن|ڈویزن|\d)/.test(after)) return false;
    if (DEPARTMENT_WISE.test(text) || /\d{2,3}\s*[x*×]\s*\d{2}/.test(text)) return false;
    const joined = hits.some(
      (o) =>
        o !== h &&
        (JOINER.test(text.slice(h.end, Math.max(h.end, o.start))) || JOINER.test(text.slice(o.end, Math.max(o.end, h.start)))),
    );
    const others = hits.some((o) => o.key !== 'spoke');
    return others ? joined : PRODUCTION_CONTEXT.test(after) || PRODUCTION_CONTEXT.test(text);
  });

  // "Spiral, not Flattening": leave out what the user ruled out.
  const wanted = hits.filter(
    (h) => !NEGATED_BEFORE.test(text.slice(0, h.start)) && !NEGATED_AFTER.test(text.slice(h.end)),
  );
  if (wanted.length > 0) hits = wanted;

  // "only Spiral, not Flattening": the department right after "only" is the answer.
  const only = hits.filter((h) => ONLY_BEFORE.test(text.slice(0, h.start)));
  if (only.length > 0 && hits.length > 1) {
    const last = only[only.length - 1];
    const chain = [last];
    hits.filter((h) => h.start > last.start).forEach((h) => {
      if (JOINER.test(text.slice(chain[chain.length - 1].end, h.start))) chain.push(h);
    });
    hits = chain;
  }

  if (hits.length > 0) {
    // NB Division has its own plating line.
    if (/\bnb\b|baloch|بلوچ/.test(text)) {
      hits = hits.map((h) => (h.key === 'plating' ? { ...h, division: undefined } : h));
    }
    const divisions = Array.from(new Set(hits.map((h) => h.division).filter(Boolean))) as DivisionKey[];
    return {
      keys: Array.from(new Set(hits.map((h) => h.key))),
      division: divisions.length === 1 ? divisions[0] : undefined,
      crossDivision: divisions.length > 1,
    };
  }

  const area = DIVISION_ONLY.find((d) =>
    new RegExp(`${d.name}\\s*(?:(?:ki|ka|ke|کی|کا|کے)\\s*)?${PRODUCTION_AREA}`).test(text),
  );
  return area ? { keys: [], division: area.division } : null;
}

/** Canonical key of a department NAME as stored in the ERP ("Spiral Department", "PVC Coating", "Spoke Packing"). */
export function departmentKey(name?: string): string | null {
  const s = normalizeDepartmentText(name || '');
  if (!s || /store|warehouse/.test(s)) return null;
  const packs = /pack|boxing/.test(s);
  if (/nipple/.test(s)) return packs ? 'nipple_packing' : /plat/.test(s) ? 'nipple_plating' : 'nipple';
  if (/cutting/.test(s)) return 'cutting_packing';
  if (packs) return 'packing';
  if (/plating/.test(s)) return 'plating';
  if (/straight/.test(s)) return 'straightener';
  if (/swag/.test(s)) return 'swagging';
  if (/spiral/.test(s)) return 'spiral';
  if (/flatten/.test(s)) return 'flattening';
  if (/pvc|coating/.test(s)) return 'pvc';
  if (/^spoke$|spoke department|heading/.test(s)) return 'spoke';
  return null;
}
