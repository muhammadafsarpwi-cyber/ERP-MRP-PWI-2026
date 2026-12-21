/**
 * Concise vs detailed answers.
 *
 * Default is concise: the exact question answered in 1–3 lines. A full table or
 * breakdown is the default only when the user asks for one.
 *
 * The LLM never sees result rows, so it cannot state a figure. It writes a
 * sentence with {column} placeholders and this file fills them from the rows
 * PostgreSQL returned. A template that could misstate the data (partial totals,
 * mixed units, one row presented as the whole) is dropped, and the leading rows
 * are listed instead.
 */

export type AiResponseMode = 'concise' | 'detailed';

export const MAX_CONCISE_LINES = 3;

const BRIEF_RE =
  /\b(in short|short answer|briefly|in brief|one[\s-]line|(?:no|without|not in) details?)\b|مختصر|بغیر تفصیل/i;

const DETAIL_RE = new RegExp(
  [
    String.raw`\b(details?|detailed|breakdowns?|break\s+down|lists?|reports?|ledger|tabular|charts?|graphs?)\b`,
    // "long answer", "in long" — never "how long was the downtime".
    String.raw`\b(long\s+(answer|version|form)|in\s+long)\b`,
    String.raw`\b(show|give|display)\s+(me\s+)?all\b`,
    String.raw`\b\w+[\s-]wise\b|\b(item|machine|department|division|shift|day|date|customer|operator)wise\b`,
    String.raw`\bby\s+(item|product|machine|department|division|shift|day|date|month|customer|supplier|operator|warehouse|stage)s?\b`,
    String.raw`\btafs(ee|i)l`,
    // «وائز» but not «سپروائزر» (supervisor).
    'تفصیل|لسٹ|فہرست|رپورٹ|بریک\\s*ڈاؤن|وائز(?!ر)|چارٹ|گراف',
  ].join('|'),
  'i',
);

const NUMBER_WORD =
  'two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|دو|تین|چار|پانچ|دس|پندرہ|بیس';

/** "top 10", "best five", "last 20 entries" — but not "last 7 days". */
const TOP_N_RE = new RegExp(
  String.raw`(?:top|best|highest|lowest|biggest|largest|first|last|latest|recent|ٹاپ|آخری|پہلے)[\s-]*` +
    String.raw`(\d+|[۰-۹]+|${NUMBER_WORD})(?![\d۰-۹])` +
    String.raw`(?!\s*(?:days?|weeks?|months?|quarters?|years?|hours?|minutes?|دن|ہفت|مہین|ماہ|سال|گھنٹ))`,
  'i',
);

/** Did the user explicitly ask for more than the direct answer? */
export function resolveResponseMode(question: string, requested?: AiResponseMode): AiResponseMode {
  if (requested) return requested;
  if (BRIEF_RE.test(question)) return 'concise';
  if (DETAIL_RE.test(question)) return 'detailed';
  const topN = TOP_N_RE.exec(question);
  return topN && !/^(0*1|۱)$/.test(topN[1]) ? 'detailed' : 'concise';
}

/**
 * The first row is the answer: "who is the top …", "produced the most", "last entry".
 * Periods and thresholds ("last month", "first shift", "at least 50") are not rankings.
 */
const RANKING_RE = new RegExp(
  [
    String.raw`\b(top|best|biggest|largest|leading|highest|lowest|smallest|worst|maximum|minimum|latest|newest|oldest|sab\s+se)\b`,
    String.raw`(?<!\bat\s)\b(most|least)\b`,
    String.raw`\b(last|first)\b(?!\s+(\d+\s+)?(days?|weeks?|months?|quarters?|years?|hours?|shifts?|nights?|half|(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b)`,
    'ٹاپ|بہترین|سب سے|آخری(?!\\s+(دن|ہفت|مہین|ماہ|سال))',
  ].join('|'),
  'i',
);

/** "top customers" without a number: name the leading few, not only #1. */
const PLURAL_RANKING_RE =
  /\b(top|best|biggest|largest|leading|highest|lowest|worst)\s+(\w+\s+){0,3}(customers|clients|items|products|machines|operators|suppliers|vendors|employees|workers|departments|spokes|cables)\b|(ٹاپ|بہترین)\s+(\S+\s+){0,2}(کسٹمرز|گاہکوں|آئٹمز|مشینیں|آپریٹرز)/i;

const UNIT_COLUMN_RE = /^(uom|uom_code|unit|unit_code|unit_of_measure|currency|currency_code)$/i;
const IDENTIFIER_COLUMN_RE = /(^|[_\s])(id|code|no|number|year|phone|sku|name)$|#$/i;
/** Averages, rates and percentages cannot be summed across rows. */
const NON_ADDITIVE_RE = /avg|average|rate|ratio|pct|percent|efficiency|price|achievement|_per_|days_overdue/i;
const QUANTITY_RE = /qty|quantity|production|output|stock|hand|dispatch|receiv|pending|volume|issued|consum|amount|total|value|balance/i;
const NON_QUANTITY_RE = /count|orders|deliveries|pct|percent|hours|days/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = Record<string, unknown>;

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', dateStyle: 'medium' });

const isBlank = (value: unknown): boolean => value === null || value === undefined || value === '';

/** PostgreSQL numeric / bigint values arrive as strings. */
function asNumber(column: string, value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && !IDENTIFIER_COLUMN_RE.test(column) ? value : null;
  if (typeof value !== 'string' || IDENTIFIER_COLUMN_RE.test(column)) return null;
  return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value) ? Number(value) : null;
}

function formatValue(column: string, value: unknown): string {
  const n = asNumber(column, value);
  if (n !== null) return number.format(n);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : date.format(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'object') return '';
  return String(value).trim();
}

/** Emphasis for the English line; skipped when the value itself contains an asterisk. */
const bold = (text: string, on: boolean): string => (on && !text.includes('*') ? `**${text}**` : text);

const distinctDivisions = (rows: Row[]): number => new Set(rows.map((row) => row.division_id ?? '')).size;

const PLACEHOLDER_RE = /\{\s*([^{}]+?)\s*\}/g;

interface FillContext {
  columns: string[];
  unitColumn?: string;
  /** The result was cut by a LIMIT, so counts and sums would be wrong. */
  partial: boolean;
  ranked: boolean;
  emphasise: boolean;
}

function fillTemplate(template: string, rows: Row[], ctx: FillContext): string | null {
  let valid = true;
  let used = 0;
  const reject = (): string => {
    valid = false;
    return '';
  };
  const text = template.replace(PLACEHOLDER_RE, (_match, rawKey: string) => {
    used += 1;
    const sum = /^sum\s*:\s*(.+)$/i.exec(rawKey);
    const wanted = (sum ? sum[1] : rawKey).toLowerCase();
    const column = ctx.columns.find((c) => c.toLowerCase() === wanted);

    if (!sum && !column && wanted === 'count') {
      return ctx.partial ? reject() : bold(number.format(rows.length), ctx.emphasise);
    }
    if (!column) return reject();

    if (sum) {
      if (rows.length > 1 && (ctx.partial || NON_ADDITIVE_RE.test(column))) return reject();
      // Divisions measure in different units (GRS vs M): without a unit column they cannot be added.
      if (!ctx.unitColumn && distinctDivisions(rows) > 1) return reject();
      let total = 0;
      for (const row of rows) {
        if (isBlank(row[column])) continue;
        const n = asNumber(column, row[column]);
        if (n === null) return reject();
        total += n;
      }
      return bold(number.format(total), ctx.emphasise);
    }

    const first = formatValue(column, rows[0][column] ?? '');
    if (!first) return reject();
    // One row must not be presented as the answer for many.
    if (!ctx.ranked && rows.some((row) => formatValue(column, row[column] ?? '') !== first)) return reject();
    return column === ctx.unitColumn ? first : bold(first, ctx.emphasise);
  });
  const clean = text.replace(/\s+/g, ' ').trim();
  return valid && used > 0 && clean ? clean : null;
}

/** One line per unit, so GRS, M, KG or two currencies are never merged. */
function answerFromTemplate(template: string | undefined, rows: Row[], ctx: FillContext): string | null {
  const source = (template ?? '').trim();
  if (!source || source.length > 400) return null;

  const { unitColumn } = ctx;
  const groups = new Map<string, Row[]>();
  if (unitColumn) {
    for (const row of rows) {
      const unit = String(row[unitColumn] ?? '');
      const group = groups.get(unit);
      if (group) group.push(row);
      else groups.set(unit, [row]);
    }
  }
  if (!unitColumn || groups.size <= 1) return fillTemplate(source, rows, ctx);

  const keys = Array.from(source.matchAll(PLACEHOLDER_RE), (m) => m[1].toLowerCase());
  if (keys.length > 0 && keys.every((key) => key === 'count')) return fillTemplate(source, rows, ctx);
  if (!keys.includes(unitColumn.toLowerCase()) || groups.size > MAX_CONCISE_LINES) return null;

  const lines: string[] = [];
  for (const group of groups.values()) {
    const line = fillTemplate(source, group, ctx);
    if (!line) return null;
    lines.push(line);
  }
  return lines.join('\n');
}

const humanise = (column: string): string => {
  const words = column.replace(/_/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The leading rows as short lines — used when no trustworthy template exists. */
function leadingRows(
  rows: Row[],
  columns: string[],
  unitColumn?: string,
  divisions: ReadonlyArray<{ id: string; name: string }> = [],
): string {
  const labelDivision = distinctDivisions(rows) > 1;
  const visible = columns.filter((c) => c !== unitColumn && c.toLowerCase() !== 'division_id');
  return rows
    .slice(0, MAX_CONCISE_LINES)
    .map((row) => {
      const filled = visible.filter((c) => !isBlank(row[c]) && !UUID_RE.test(String(row[c])) && formatValue(c, row[c]));
      const labels = filled.filter((c) => asNumber(c, row[c]) === null);
      const measures = filled.filter((c) => asNumber(c, row[c]) !== null);
      // Quantities first: "31,700 GRS" matters more than a document count.
      measures.sort((a, b) => Number(NON_QUANTITY_RE.test(a)) - Number(NON_QUANTITY_RE.test(b)));
      const unit = unitColumn ? String(row[unitColumn] ?? '').trim() : '';
      const division = labelDivision ? divisions.find((d) => d.id === row.division_id)?.name : undefined;
      const parts = [
        ...(division ? [bold(division, true)] : []),
        ...labels.slice(0, measures.length ? 1 : 3).map((c) => bold(formatValue(c, row[c]), true)),
        ...measures.slice(0, 2).map((c) => {
          const suffix = unit && QUANTITY_RE.test(c) && !NON_QUANTITY_RE.test(c) ? ` ${unit}` : '';
          return `${humanise(c)}: ${bold(`${formatValue(c, row[c])}${suffix}`, true)}`;
        }),
      ];
      return parts.join(', ');
    })
    .filter(Boolean)
    .join('\n');
}

export interface ConciseAnswerInput {
  question: string;
  sql: string;
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  /** Names for `division_id`, used when the leading rows span divisions. */
  divisions?: ReadonlyArray<{ id: string; name: string }>;
  templateEn?: string;
  templateUr?: string;
}

/** 1–3 lines that answer the question from the returned rows. Empty when nothing can be stated. */
export function buildConciseAnswer(input: ConciseAnswerInput): { en: string; ur: string } {
  const { question, sql, columns, rows, truncated } = input;
  if (rows.length === 0) return { en: '', ur: '' };

  const limits = Array.from(sql.matchAll(/\bLIMIT\s+(\d+)/gi), (m) => Number(m[1]));
  const outerLimit = limits.length ? limits[limits.length - 1] : Infinity;
  const ctx: FillContext = {
    columns,
    unitColumn: columns.find((c) => UNIT_COLUMN_RE.test(c)),
    partial: truncated || rows.length >= outerLimit,
    ranked: RANKING_RE.test(question),
    emphasise: true,
  };

  const listLeaders = rows.length > 1 && PLURAL_RANKING_RE.test(question);
  const en = listLeaders ? null : answerFromTemplate(input.templateEn, rows, ctx);
  const ur = listLeaders ? null : answerFromTemplate(input.templateUr, rows, { ...ctx, emphasise: false });
  return { en: en ?? leadingRows(rows, columns, ctx.unitColumn, input.divisions), ur: ur ?? '' };
}
