import { addDays } from './analyst-format';

export interface Period { from: string; to: string; label?: string }
export interface PeriodMatch { periods: Period[]; rest: string; /** Written like a date, but not one the ERP can look up. */ unread: string[] }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** A number inside `PO-2026-4607` or `2.5` is not a date. */
const L = '(?<![\\w./-])';
const R = '(?![\\w/-]|\\.\\d)';
const DAY_TOKEN = `(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+20\\d{2})?|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+20\\d{2})?|\\d{1,2}/\\d{1,2}|today|yesterday)`;

const pad = (n: number) => String(n).padStart(2, '0');
const monthOf = (word: string) => MONTHS.indexOf(word.slice(0, 3)) + 1;
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const iso = (y: number, m: number, d: number): string | null =>
  m >= 1 && m <= 12 && d >= 1 && d <= lastDay(y, m) && y >= 2000 && y <= 2100 ? `${y}-${pad(m)}-${pad(d)}` : null;
const monthStart = (day: string, shift = 0): string => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + shift, 1)).toISOString().slice(0, 10);
};
const wholeMonth = (start: string): Period => ({ from: start, to: addDays(monthStart(start, 1), -1) });
const weekStart = (day: string): string => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** One written day. Without a year it is the most recent such day, because every report looks back. */
function dayOf(raw: string, today: string): string | null {
  const s = raw.trim();
  if (s === 'today') return today;
  if (s === 'yesterday') return addDays(today, -1);
  const recent = (m: number, d: number, year?: string) => {
    if (year) return iso(Number(year.length === 2 ? `20${year}` : year), m, d);
    const current = iso(Number(today.slice(0, 4)), m, d);
    return current && current > today ? iso(Number(today.slice(0, 4)) - 1, m, d) : current;
  };
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  // Pakistan writes the day first.
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/);
  if (m) return recent(+m[2], +m[1], m[3]);
  m = s.match(new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(20\\d{2}))?$`));
  if (m) return recent(monthOf(m[2]), +m[1], m[3]);
  m = s.match(new RegExp(`^${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?$`));
  return m ? recent(monthOf(m[1]), +m[2], m[3]) : null;
}

type Rule = [RegExp, (m: RegExpExecArray, today: string) => Period | null];
const day = (from: string, label?: string): Period => ({ from, to: from, label });
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const count = (s: string) => NUMBER_WORDS[s] ?? Number(s);
const COUNT = `(\\d{1,3}|${Object.keys(NUMBER_WORDS).join('|')})`;
const LAST = '(?:last|past|previous|pichh?l[aey]|پچھل[اےی])';
const THIS = '(?:this|current|is|اس)';

const RULES: Rule[] = [
  [new RegExp(`\\bbetween\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s+and\\s+(\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+20\\d{2})?)${R}`), (m, t) => {
    const to = dayOf(m[2], t);
    const from = to && iso(+to.slice(0, 4), +to.slice(5, 7), +m[1]);
    return from && to && from <= to ? { from, to } : null;
  }],
  // Ranges first, so their ends are not read as two separate days.
  [new RegExp(`${L}(?:from\\s+|between\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|to|till|se)\\s*(\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+20\\d{2})?)${R}`), (m, t) => {
    const to = dayOf(m[2], t);
    const from = to && iso(+to.slice(0, 4), +to.slice(5, 7), +m[1]);
    return from && to ? { from, to } : null;
  }],
  [new RegExp(`${L}(?:from\\s+|between\\s+)?(${DAY_TOKEN})\\s*(?:-|–|to|till|until|upto|and|se)\\s*(${DAY_TOKEN})${R}`), (m, t) => {
    // Each day token brings two month groups of its own, so the second token is group 4.
    const [a, b] = [dayOf(m[1], t), dayOf(m[4], t)];
    if (!a || !b) return null;
    // "25 Dec to 5 Jan" read separately can put the start after the end.
    return a <= b ? { from: a, to: b } : { from: `${Number(a.slice(0, 4)) - 1}${a.slice(4)}`, to: b };
  }],
  [new RegExp(`\\bsince\\s+(${DAY_TOKEN})${R}`), (m, t) => { const from = dayOf(m[1], t); return from && from <= t ? { from, to: t } : null; }],
  [/\b(?:the\s+)?day before yesterday\b|\bparson\b|پرسوں/, (_, t) => day(addDays(t, -2), 'Day before yesterday')],
  [/\byesterday(?:'?s)?\b|\blast (?:night|day)\b|\bkal\b|(?<![\u0620-\u06ff])کل(?!\s+(?:پیداوار|پروڈکشن|اسٹاک|سٹاک|مقدار|رقم|ارڈر|تعداد))(?![\u0620-\u06ff])/, (_, t) => day(addDays(t, -1), 'Yesterday')],
  [/\btoday(?:'?s)?\b|\baaj\b|(?<![\u0620-\u06ff])(?:آج|اج)(?![\u0620-\u06ff])/, (_, t) => day(t, 'Today')],
  [new RegExp(`\\b${COUNT}\\s+days?\\s+ago\\b`), (m, t) => day(addDays(t, -count(m[1])))],
  [/\ball[\s-]+time\b/, (_, t) => ({ from: '1900-01-01', to: t, label: 'All time' })],
  // Count the current calendar month through today, plus the preceding full months.
  [new RegExp(`${L}(?:${LAST}\\s+)?${COUNT}\\s+(?:months?|mahine)${R}`), (m, t) => {
    const n = count(m[1]);
    return n < 1 ? null : { from: monthStart(t, 1 - n), to: t, label: `Last ${n} ${n === 1 ? 'month' : 'months'}` };
  }],
  [new RegExp(`${LAST}\\s+${COUNT}\\s+(days?|din|دن|weeks?|hafte)`), (m, t) => {
    const n = count(m[1]);
    if (n < 1) return null;
    const days = /^(?:w|h)/.test(m[2]) ? n * 7 : n;
    return { from: addDays(t, 1 - days), to: t, label: `Last ${n} ${/^(?:w|h)/.test(m[2]) ? 'weeks' : 'days'}` };
  }],
  [new RegExp(`${THIS}\\s+(?:week|haft[ae]|ہفت[ےہ])|\\bweek to date\\b|\\bwtd\\b`), (_, t) => ({ from: weekStart(t), to: t, label: 'This week' })],
  [new RegExp(`${LAST}\\s+(?:week|haft[ae]|ہفت[ےہ])`), (_, t) => ({ from: addDays(weekStart(t), -7), to: addDays(weekStart(t), -1), label: 'Last week' })],
  [new RegExp(`${THIS}\\s+(?:month|mahin[ae]|مہین[ےہ])|\\bmonth to date\\b|\\bmtd\\b`), (_, t) => ({ from: monthStart(t), to: t, label: 'This month to date' })],
  [new RegExp(`${LAST}\\s+(?:month|mahin[ae]|مہین[ےہ])`), (_, t) => ({ ...wholeMonth(monthStart(t, -1)), label: 'Last month' })],
  [/\bthis quarter\b/, (_, t) => ({ from: quarterStart(t), to: t, label: 'This quarter' })],
  [/\b(?:last|previous) quarter\b/, (_, t) => ({ from: monthStart(quarterStart(t), -3), to: addDays(quarterStart(t), -1), label: 'Last quarter' })],
  [/\b(?:this|current) year\b|\byear to date\b|\bytd\b/, (_, t) => ({ from: `${t.slice(0, 4)}-01-01`, to: t, label: 'This year to date' })],
  [/\b(?:last|previous) year\b/, (_, t) => { const y = Number(t.slice(0, 4)) - 1; return { from: `${y}-01-01`, to: `${y}-12-31`, label: 'Last year' }; }],
  [new RegExp(`${L}(?:on\\s+|for\\s+|dated?\\s+)?(\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[/.-]\\d{1,2}[/.-](?:20)?\\d{2}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+20\\d{2})?|${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+20\\d{2})?)${R}`), (m, t) => { const d = dayOf(m[1], t); return d ? day(d) : null; }],
  // "12/11" alone may be a size, so a day without a year needs a word before it.
  [new RegExp(`\\b(?:on|for|dated?|of)\\s+(\\d{1,2}/\\d{1,2})${R}`), (m, t) => { const d = dayOf(m[1], t); return d ? day(d) : null; }],
  [new RegExp(`(?<![\\w-])${MONTH}[\\s,]+(20\\d{2})${R}`), (m, t) => { const p = wholeMonth(`${m[2]}-${pad(monthOf(m[1]))}-01`); return p.from > t ? null : { from: p.from, to: p.to > t ? t : p.to }; }],
  // "may" is also a verb, so it needs "in", "of" or "for".
  [new RegExp(`(?:\\b(?:in|of|for|during)\\s+${MONTH}|(?<![\\w-])(?!may\\b)${MONTH})(?:'s)?(?![\\w-])`), (m, t) => {
    const month = pad(monthOf(m[1] ?? m[2]));
    const year = `${t.slice(0, 4)}-${month}` > t.slice(0, 7) ? Number(t.slice(0, 4)) - 1 : t.slice(0, 4);
    const p = wholeMonth(`${year}-${month}-01`);
    return { from: p.from, to: p.to > t ? t : p.to };
  }],
  [new RegExp(`\\b(?:in|of|for|year)\\s+(20\\d{2})${R}`), (m, t) => (m[1] > t.slice(0, 4) ? null : { from: `${m[1]}-01-01`, to: m[1] === t.slice(0, 4) ? t : `${m[1]}-12-31` })],
  [new RegExp(`\\b(?:on|last|this|of)?\\s*(${WEEKDAYS.join('|')})(?:'s)?\\b`), (m, t) => {
    const back = (new Date(`${t}T00:00:00Z`).getUTCDay() - WEEKDAYS.indexOf(m[1]) + 7) % 7;
    return day(addDays(t, -(back === 0 && /last/.test(m[0]) ? 7 : back)));
  }],
];

function quarterStart(t: string): string {
  return `${t.slice(0, 5)}${pad(Math.floor((Number(t.slice(5, 7)) - 1) / 3) * 3 + 1)}-01`;
}

/** Every period named in a lower-cased question, in the order written, and the text without them. */
export function matchPeriods(text: string, today: string): PeriodMatch {
  let rest = text;
  const unread: string[] = [];
  const found: Array<Period & { at: number }> = [];
  for (const [re, read] of RULES) {
    for (let m = re.exec(rest); m && found.length < 3; m = re.exec(rest)) {
      const period = read(m, today);
      if (period) found.push({ ...period, at: m.index });
      else unread.push(m[0].trim());
      // Blanked to the same length, so later matches keep their place in the sentence.
      rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
    }
  }
  return { periods: found.sort((a, b) => a.at - b.at).map(({ at: _at, ...p }) => p), rest, unread };
}
