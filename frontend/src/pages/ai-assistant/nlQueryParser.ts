import dayjs from 'dayjs';
import {
  QueryIntent,
  ReportingDimension,
  DateRangePeriod,
  ConversationContext,
  ReportingUnit,
} from './types';
import { asksForAllDepartments, DepartmentMatch, DivisionKey, matchDepartments } from './departmentMatcher';

// Dynamic current date reference
const CURRENT_DATE = dayjs();

/** Urdu month names (Urdu script) used for date detection. */
const URDU_MONTHS = ['جنوری', 'فروری', 'مارچ', 'اپریل', 'مئی', 'جون', 'جولائی', 'اگست', 'ستمبر', 'اکتوبر', 'نومبر', 'دسمبر'];

const EN_MONTHS = [
  'january', 'jan', 'february', 'feb', 'march', 'mar', 'april', 'apr', 'may',
  'june', 'jun', 'july', 'jul', 'august', 'aug', 'september', 'sept', 'sep',
  'october', 'oct', 'november', 'nov', 'december', 'dec',
];

/** Urdu & Roman-Urdu number words 1–31 (voice typing often writes "پانچ نومبر" or "panch november"). */
const URDU_DAY_WORDS: Record<string, number> = {
  ایک: 1, دو: 2, تین: 3, چار: 4, پانچ: 5, چھ: 6, چھے: 6, سات: 7, آٹھ: 8, اٹھ: 8, نو: 9, دس: 10,
  گیارہ: 11, بارہ: 12, تیرہ: 13, چودہ: 14, پندرہ: 15, سولہ: 16, سترہ: 17, اٹھارہ: 18, انیس: 19, بیس: 20,
  اکیس: 21, بائیس: 22, تئیس: 23, تیئس: 23, چوبیس: 24, پچیس: 25, چھبیس: 26, ستائیس: 27, اٹھائیس: 28, انتیس: 29, تیس: 30, اکتیس: 31,
  ek: 1, aik: 1, do: 2, teen: 3, char: 4, chaar: 4, panch: 5, paanch: 5, che: 6, chay: 6, chhe: 6,
  sat: 7, saat: 7, aath: 8, ath: 8, nau: 9, das: 10, gyarah: 11, barah: 12, terah: 13, chaudah: 14,
  pandrah: 15, solah: 16, satrah: 17, atharah: 18, unnees: 19, bees: 20, ikkees: 21, ikais: 21,
  baees: 22, taees: 23, chaubees: 24, pachees: 25, chabbees: 26, sattaees: 27, athaees: 28, untees: 29,
  tees: 30, iktees: 31,
};

/**
 * Normalises Urdu / Roman-Urdu voice & typed input so dates are machine-readable:
 *  • Urdu / Arabic-Indic digits (۰-۹, ٠-٩) → ASCII digits
 *  • an Urdu/Roman-Urdu number word directly before a month name, "تاریخ"/"tarikh",
 *    or "کی پروڈکشن"/"کی رپورٹ" → digits ("پانچ نومبر" → "5 نومبر").
 *  • a month name followed by an Urdu/Roman-Urdu number word ("نومبر پانچ") → "نومبر 5".
 *  Words elsewhere (e.g. "ٹاپ پانچ کسٹمر") remain untouched.
 */
export function normalizeUrduDateText(input: string): string {
  let s = input
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    // Convert Urdu "ضرب" between dimensions: "250 ضرب 17" -> "250X17"
    .replace(/(\d{2,3})\s*ضرب\s*(\d{2})/g, '$1X$2');
  const words = Object.keys(URDU_DAY_WORDS).sort((a, b) => b.length - a.length).join('|');
  const monthPat = [...URDU_MONTHS, ...EN_MONTHS].join('|');
  const anchors = [
    monthPat,
    'تاریخ',
    'tarikh',
    'tareekh',
    'نمبر',
    'امر',
    'number',
    'مشین',
    'machine',
    'سوگ',
    'swag',
    'کی\\s+(?:پروڈکشن|رپورٹ|مشین|ریجیکشن|انجیکشن|سکریپ)',
    'کا\\s+(?:ڈیٹا|ڈاؤن|ڈون|ڈاؤ)',
  ].join('|');
  const beforeRe = new RegExp(`(^|[\\s—–,-])(${words})(?=\\s+(?:تاریخ\\s+|tarikh\\s+|tareekh\\s+|نمبر\\s+|امر\\s+|number\\s+)?(?:${anchors}))`, 'gi');
  s = s.replace(beforeRe, (_m, pre: string, w: string) => `${pre}${URDU_DAY_WORDS[w.toLowerCase()] ?? w}`);

  const afterMonthRe = new RegExp(`(${monthPat})(\\s+(?:کی\\s+)?)(${words})(?=$|\\s|[،,.-])`, 'gi');
  s = s.replace(afterMonthRe, (_m, mName: string, sep: string, w: string) => `${mName}${sep}${URDU_DAY_WORDS[w.toLowerCase()] ?? w}`);
  return s;
}

/**
 * Extracts a specific Item Code or Item Size/Spec mentioned in a natural-language question,
 * e.g. "SPI-FG-SPK-003", "WIP-SPK-001", "250X17", "125-300*17", "300X18 S9", "CD-250*17".
 */
export function extractSpecificItem(query: string): string | undefined {
  const q = query.trim();

  // 1. Explicit SKU / Item Code (3+ digits or multi-segment so machine codes like SPK-01 aren't matched)
  const skuMatch = q.match(/\b((?:spi-fg|wip|rm|fg)-[a-z0-9-]+|(?:spk|spl|st|sw)-\d{3,}[a-z0-9-]*)\b/i);
  if (skuMatch) {
    return skuMatch[1].toUpperCase();
  }

  // 2. Dimension/size spec like "125-300X17", "250X17", "250*17", "300X18 S9", "CD-250*17", "S9-300*18"
  const sizeMatch = q.match(
    /\b((?:125-|cd-|cg-|s9-)?\d{2,3}\s*[x*×]\s*\d{2}(?:\s+s9)?(?:\s+(?:inn(?:er)?|out(?:er)?|butted|straight))*)\b/i,
  );
  if (sizeMatch) {
    return sizeMatch[1].trim().toUpperCase();
  }

  // 3. Wire diameter / decimal gauge size like "2.85", "2.85mm", "3.45 mm", "3.14", "1.20", "5.75"
  //    Avoid matching dotted dates (05.11.2026) or currency/change-from numbers
  const strippedCurrencyAndDates = q
    .replace(/\b\d{1,2}\.\d{1,2}\.\d{2,4}\b/g, ' ')
    .replace(/\b(?:rs\.?|pkr|usd|from|to)\s+\d+(?:\.\d+)?\b/gi, ' ');
  const wireSizeMatch = strippedCurrencyAndDates.match(/(?<![\d.])(\d{1,2}\.\d{1,3})\s*(?:mm)?(?![\d.])/i);
  if (wireSizeMatch) {
    return wireSizeMatch[1];
  }

  return undefined;
}

const NON_CUSTOMER_TARGETS = new Set([
  'customer', 'customers', 'client', 'clients', 'buyer', 'buyers', 'party', 'parties',
  'this customer', 'that customer', 'same customer', 'the customer', 'a customer',
  'this client', 'that client', 'same client', 'the client', 'a client',
  'this party', 'that party', 'same party', 'the party',
  'this buyer', 'that buyer', 'same buyer', 'the buyer',
  'all', 'all customers', 'all clients', 'all divisions', 'everyone', 'us', 'me', 'them',
  'spoke', 'spoke division', 'control cable', 'control cable division', 'main division',
  'nb division', 'wrd', 'wrd division', 'flattening', 'spiral', 'pvc', 'packing',
  'straightener', 'swagging', 'plating', 'warehouse', 'store', 'production', 'material',
  'materials', 'dispatch', 'dispatches', 'dispatched', 'order', 'orders', 'sales',
  'month', 'this month', 'last month', 'week', 'year', 'today', 'yesterday',
  'during', 'each item', 'item', 'items', 'quantity', 'quantities',
]);

const CUSTOMER_STOP_TOKENS = new Set([
  'this', 'that', 'these', 'those', 'the', 'a', 'an', 'same', 'our', 'my', 'their', 'your', 'its',
  'customer', 'customers', 'client', 'clients', 'buyer', 'buyers', 'party', 'parties',
  'during', 'in', 'on', 'at', 'to', 'for', 'of', 'from', 'by', 'with', 'about', 'into',
  'each', 'every', 'all', 'any', 'item', 'items', 'product', 'products', 'material', 'materials',
  'quantity', 'quantities', 'qty', 'month', 'week', 'year', 'day', 'days', 'today', 'yesterday',
  'current', 'last', 'previous', 'next', 'dispatched', 'delivered', 'shipped', 'ordered', 'sent',
  'sold', 'invoiced', 'billed', 'supplied', 'pending', 'balance', 'report', 'summary', 'details',
  'breakdown', 'determine', 'need', 'we', 'i', 'show', 'get', 'list', 'give', 'find', 'please',
  // Roman Urdu stop words
  'ka', 'ki', 'ke', 'ko', 'kitna', 'kitni', 'kitne', 'howa', 'hua', 'hui', 'hue',
  'bata', 'batao', 'batado', 'de', 'do', 'hai', 'hain', 'tha', 'the', 'is', 'iss',
  'ye', 'yeh', 'woh', 'bana', 'bani', 'bane', 'mahina', 'mahine', 'chahiye',
]);

const CUSTOMER_BRAND_STOP_WORDS = new Set([
  'customer', 'customers', 'client', 'clients', 'dispatch', 'dispatches', 'dispatched',
  'material', 'materials', 'order', 'orders', 'sales', 'month', 'this', 'last', 'report',
  'volume', 'pending', 'balance', 'summary', 'top', 'show', 'how', 'much', 'was', 'for',
  'the', 'all', 'autos', 'auto', 'motors', 'motor', 'pakistan', 'traders', 'trading',
  'corporation', 'corp', 'pvt', 'ltd', 'limited', 'company', 'enterprises', 'enterprise',
  'industries', 'industry', 'wire', 'spoke', 'cable', 'control', 'division', 'department',
  'store', 'engineering', 'works', 'group', 'parts', 'international', 'impex', 'exports',
  'imports', 'deliveries', 'delivery', 'delivered', 'shipped', 'invoice', 'invoices',
  'today', 'year', 'during', 'that', 'same', 'each', 'item', 'items', 'quantity', 'determine',
  'need', 'week', 'current', 'previous',
  // Roman Urdu filler words
  'ka', 'ki', 'ke', 'ko', 'kitna', 'kitni', 'kitne', 'howa', 'hua', 'hui', 'hue',
  'bata', 'batao', 'batado', 'de', 'do', 'hai', 'hain', 'tha', 'the', 'is', 'iss',
  'ye', 'yeh', 'woh', 'bana', 'bani', 'bane', 'mahina', 'mahine', 'chahiye',
]);

/** Optimal String Alignment (Damerau-Levenshtein) distance so adjacent transpositions like "crwon" <-> "crown" have distance 1. */
function damerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const d: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

function isFuzzyTokenMatch(queryWord: string, targetToken: string): boolean {
  if (queryWord === targetToken) return true;
  if (targetToken.length < 4 || queryWord.length < 4) return false;
  if (Math.abs(queryWord.length - targetToken.length) > 2) return false;
  const maxDist = targetToken.length >= 7 ? 2 : 1;
  const dist = damerauLevenshtein(queryWord, targetToken);
  if (dist > maxDist) return false;
  // Require same starting character for short 4-char words to prevent false positives
  if (targetToken.length === 4 && queryWord[0] !== targetToken[0]) return false;
  return true;
}

export interface CustomerLookupCandidate {
  id?: string;
  name?: string;
  companyName?: string;
  code?: string;
  customerCode?: string;
}

/** Normalize customer/query text for punctuation-insensitive matching (e.g. "(Pvt) Ltd.We" -> "pvt ltd we"). */
export function normalizeCustomerSearchText(input: string): string {
  return String(input || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Returns true if a captured phrase is purely pronouns/prepositions/time/ERP stop-words rather than a real customer name. */
export function isCustomerStopPhrase(candidate: string): boolean {
  const norm = normalizeCustomerSearchText(candidate);
  if (!norm || norm.length < 2) return true;
  if (NON_CUSTOMER_TARGETS.has(norm)) return true;
  if (/^(?:top\s+\d+|\d+|gross|pcs|kg|mtr|ctn|cartons?|coils?)$/i.test(norm)) return true;
  const tokens = norm.split(' ').filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((t) => CUSTOMER_STOP_TOKENS.has(t));
}

/**
 * Matches a natural-language query directly against the live Customer Master directory
 * (`customerCode`, `companyName`, `name`, and distinctive normalized brand tokens)
 * so punctuation like "Xinda Control Cable Pakistan (Pvt) Ltd.We need..." always resolves cleanly.
 */
export function matchCustomersInQuery<T extends CustomerLookupCandidate>(
  rawQuery: string,
  customers: T[],
): T[] {
  const normQuery = normalizeCustomerSearchText(rawQuery);
  if (!normQuery || !Array.isArray(customers) || customers.length === 0) return [];

  const queryWordSet = new Set(normQuery.split(' ').filter(Boolean));
  const paddedQuery = ` ${normQuery} `;

  const scored: Array<{ customer: T; score: number }> = [];

  for (const c of customers) {
    const code = String(c.code || c.customerCode || '').trim();
    const normCode = normalizeCustomerSearchText(code);
    const names = Array.from(
      new Set(
        [c.name, c.companyName]
          .map((n) => String(n || '').trim())
          .filter(Boolean),
      ),
    );

    let bestScore = 0;

    // Tier 1: Exact customer code match (e.g. CUS-XIN-001)
    if (normCode && normCode.length >= 4 && paddedQuery.includes(` ${normCode} `)) {
      bestScore = Math.max(bestScore, 1000 + normCode.length);
    }

    for (const nm of names) {
      const normName = normalizeCustomerSearchText(nm);
      if (!normName || normName.length < 2) continue;

      // Tier 2: Full normalized company/customer name appears inside normalized query
      if (paddedQuery.includes(` ${normName} `)) {
        bestScore = Math.max(bestScore, 500 + normName.length);
        continue;
      }

      // Tier 3: Distinctive brand tokens (excluding legal/generic suffixes like pvt, ltd, pakistan, cable, control)
      const allTokens = normName.split(' ').filter((t) => t.length >= 2);
      const distinctiveTokens = allTokens.filter(
        (t) => t.length >= 3 && !CUSTOMER_BRAND_STOP_WORDS.has(t),
      );
      if (distinctiveTokens.length === 0) continue;

      const matchedDistinctive = distinctiveTokens.filter((t) => queryWordSet.has(t));
      if (matchedDistinctive.length === distinctiveTokens.length) {
        bestScore = Math.max(bestScore, 200 + matchedDistinctive.join(' ').length);
      } else if (
        distinctiveTokens[0].length >= 4 &&
        queryWordSet.has(distinctiveTokens[0])
      ) {
        // Primary brand token (e.g. "xinda" from "Xinda Control Cable Pakistan (Pvt) Ltd",
        // or "crown" from "Crown Fit Pakistan")
        bestScore = Math.max(bestScore, 100 + distinctiveTokens[0].length);
      } else {
        // Tier 4: Fuzzy / Damerau-Levenshtein typo-tolerant matching (e.g. "Crwon Fit" -> "CROWN FIT PAKISTAN")
        const candidateQueryWords = Array.from(queryWordSet).filter(
          (w) => w.length >= 3 && !CUSTOMER_BRAND_STOP_WORDS.has(w) && !CUSTOMER_STOP_TOKENS.has(w),
        );
        if (candidateQueryWords.length > 0) {
          let fuzzyMatches = 0;
          let primaryMatched = false;
          distinctiveTokens.forEach((dt, idx) => {
            const matched = candidateQueryWords.some((qw) => isFuzzyTokenMatch(qw, dt));
            if (matched) {
              fuzzyMatches += 1;
              if (idx === 0) primaryMatched = true;
            }
          });
          if (primaryMatched && fuzzyMatches > 0) {
            const allMatchedBonus = fuzzyMatches === distinctiveTokens.length ? 40 : 0;
            bestScore = Math.max(bestScore, 60 + fuzzyMatches * 25 + allMatchedBonus);
          }
        }
      }
    }

    if (bestScore > 0) {
      scored.push({ customer: c, score: bestScore });
    }
  }

  if (scored.length === 0) return [];

  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  // If we have a strong exact/full-name/code match (score >= 500), prefer only those exact matches
  if (topScore >= 500) {
    return scored.filter((s) => s.score >= 500).map((s) => s.customer);
  }
  // If we matched all distinctive tokens (score >= 200), prefer those over partial/fuzzy matches
  if (topScore >= 200) {
    return scored.filter((s) => s.score >= 200).map((s) => s.customer);
  }
  // If we have an exact primary brand token match (score >= 100) or top fuzzy score, keep only top tier
  if (topScore >= 100) {
    return scored.filter((s) => s.score >= topScore - 10).map((s) => s.customer);
  }
  return scored.filter((s) => s.score >= topScore - 10).map((s) => s.customer);
}

/**
 * Extracts a specific Customer Name or Customer Code mentioned in a natural-language query,
 * e.g. "How much material was dispatched to Crown this month?" -> "Crown",
 *      "Show pending orders for Ali Shah Autos" -> "Ali Shah Autos",
 *      "CUS-CFP-001 dispatch summary" -> "CUS-CFP-001",
 *      "Xinda Control Cable Pakistan (Pvt) Ltd.We need to determine..." -> "Xinda Control Cable Pakistan (Pvt) Ltd".
 */
export function extractSpecificCustomer(
  rawQuery: string,
  knownCustomers?: CustomerLookupCandidate[],
): string | undefined {
  const cleaned = rawQuery.replace(/^[🎤\s]+/, '').trim();
  if (!cleaned) return undefined;

  // 0. Match against live Customer Master directory first when supplied
  if (knownCustomers && knownCustomers.length > 0) {
    const matched = matchCustomersInQuery(cleaned, knownCustomers);
    if (matched.length > 0) {
      return String(matched[0].name || matched[0].companyName || matched[0].code || matched[0].customerCode || '').trim() || undefined;
    }
  }

  // 1. Explicit customer code like CUS-CFP-001
  const codeMatch = cleaned.match(/\b(CUS-[A-Z0-9-]+)\b/i);
  if (codeMatch) {
    return codeMatch[1].toUpperCase();
  }

  // 2. Leading company/customer name at the start of the prompt (before ".", ":", "—", or clause verb),
  //    e.g. "Xinda Control Cable Pakistan (Pvt) Ltd.We need to determine..."
  const leadingCompanyMatch = cleaned.match(
    /^\s*([A-Za-z0-9][A-Za-z0-9\s&().,'-]{2,80}?(?:\(\s*Pvt\.?\s*\)\s*Ltd\.?|Pvt\.?\s*Ltd\.?|Limited|Ltd\.?|Autos?|Motors?|Industries|Traders|Enterprises?|Engineering|Corporation|Corp\.?|Impex|Works|Group))(?=\s*[.,;:—–\n]|\s+(?:we|i|please|show|need|want|how|what|dispatch|deliver|order|pending|sales)\b|$)/i,
  );
  if (leadingCompanyMatch && leadingCompanyMatch[1]) {
    const leadCandidate = leadingCompanyMatch[1].replace(/[.,;:]+$/g, '').trim();
    const startsWithVerb = /^(?:show|get|find|list|how|what|which|give|please|tell|need|we|i|check|display|compare|total|top|all|dispatch|dispatched|delivered|shipped|pending|sales)\b/i.test(
      leadCandidate,
    );
    if (!startsWithVerb && !isCustomerStopPhrase(leadCandidate)) {
      return leadCandidate;
    }
  }

  // 3. Natural-language dispatch / delivery / order phrases naming a customer (English & Roman Urdu)
  const patterns = [
    /\b(?:dispatched|delivered|shipped|sent|sold|invoiced|billed|supplied)\s+to\s+([A-Za-z0-9][A-Za-z0-9\s&().,'-]{1,60})/i,
    /\b(?:dispatch(?:es)?|deliver(?:y|ies)|pending\s+orders?|pending\s+balance|sales\s+orders?|orders?|invoices?)\s+(?:for|of|to)\s+(?:customer\s+)?([A-Za-z0-9][A-Za-z0-9\s&().,'-]{1,60})/i,
    /\b(?:customer|client|buyer|party)\s+(?:named\s+|called\s+)?([A-Za-z0-9][A-Za-z0-9\s&().,'-]{1,60})/i,
    /^\s*([A-Za-z0-9][A-Za-z0-9\s&().,'-]{1,50}?)\s+(?:ka|ki|ke|ko)\s+(?:dispatch(?:es|ed)?|deliver(?:y|ies|ed)?|orders?|sales|pending|balance|kitna|kitni|material)\b/i,
  ];

  const stripTrailingSuffix = (raw: string): string =>
    raw
      .replace(/[?!.,;:]+$/g, '')
      .replace(
        /\s+\b(?:during|this\s+month|last\s+month|previous\s+month|current\s+month|this\s+week|last\s+week|this\s+year|last\s+year|last\s+\d+\s+(?:days?|months?)|today|yesterday|in\s+(?:this|last|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)|on\s+\d.*|from\s+\d.*|so\s+far|right\s+now|please|report|summary|details|breakdown|status|balance|pending|orders?|dispatches?|volume|by\s+sales.*)\b.*$/i,
        '',
      )
      .replace(/^(?:the|our|my|this|that|same)\s+/i, '')
      .trim();

  for (const re of patterns) {
    const m = cleaned.match(re);
    if (!m || !m[1]) continue;
    const candidate = stripTrailingSuffix(m[1]);
    if (!candidate || candidate.length < 2) continue;
    if (isCustomerStopPhrase(candidate)) continue;
    return candidate;
  }

  return undefined;
}

function resolveRequestedUnit(query: string): ReportingUnit | undefined {
  const q = query.toLowerCase();
  if (/\b(gross|grosses|gross[\s-]?wise)\b/i.test(q) || q.includes('گراس')) return 'Gross';
  if (/\b(in\s+pcs|in\s+pieces?|pcs[\s-]?wise|piece[\s-]?wise)\b/i.test(q) || q.includes('پیس')) return 'PCS';
  if (/\b(in\s+kg|in\s+kilos?|in\s+kilograms?|kg[\s-]?wise)\b/i.test(q) || q.includes('کلو')) return 'KG';
  if (/\b(in\s+mtrs?|in\s+meters?|in\s+metres?|meter[\s-]?wise)\b/i.test(q) || q.includes('میٹر')) return 'MTR';
  if (/\b(in\s+bags?|bag[\s-]?wise)\b/i.test(q) || q.includes('بیگ')) return 'Bags';
  return undefined;
}

/**
 * Detects whether a Raw Material Receiving prompt asks for a Gate Pass-Wise / Receipt-Wise / Detailed breakdown
 * instead of an item-collapsed summary.
 */
export function isGatePassWiseReceivingQuery(rawQuery?: string): boolean {
  if (!rawQuery) return false;
  const q = rawQuery.toLowerCase().trim();
  if (
    /\b(gate[\s-]*pass(?:es)?(?:\s*wise|-wise)?|gatepass(?:es)?|gp[\s-]*wise|receipt[\s-]*wise|grn[\s-]*wise|challan[\s-]*wise)\b/i.test(
      q,
    )
  ) {
    return true;
  }
  if (
    /\b(detailed|detail|line[\s-]*wise|each\s+(?:receipt|grn|entry)|every\s+(?:receipt|grn|entry)|individual\s+(?:receipts?|grns?))\b/i.test(
      q,
    ) &&
    /\b(raw\s+material(?:s)?|rm|receiv(?:ed|ing)|grns?|receipts?)\b/i.test(q)
  ) {
    return true;
  }
  return false;
}

/** Normalize live DB division codes (e.g. DIV-002-CCD, DIV-001-SPI, DIV-004-MDE51) & names to canonical keys. */
export function canonicalizeDivisionCode(codeOrName?: string, id?: string): string {
  const s = (codeOrName || '').trim().toLowerCase();
  const idLow = (id || '').trim().toLowerCase();
  if (s === 'all' || idLow === 'all' || s.includes('all division')) return 'ALL';
  if (idLow.includes('0002') || s.includes('ccd') || s.includes('control cable')) return 'DIV-CCD';
  if (idLow.includes('0001') || s.includes('spd') || s.includes('spi') || s.includes('spoke')) return 'DIV-SPD';
  if (idLow.includes('83ecd746') || s.includes('pwi') || s.includes('mde51') || s.includes('main')) return 'DIV-PWI';
  if (idLow.includes('0653339b') || s === 'div-nb' || s.includes('-nb') || s.includes('nb division') || s.includes('baloch')) {
    return 'DIV-NB';
  }
  if (idLow.includes('0005') || s.includes('wrd') || s.includes('wire rope') || s.includes('wire rod')) return 'DIV-WRD';
  if (s.includes('ocd') || s.includes('outer casing')) return 'DIV-OCD';
  return (codeOrName || 'UNKNOWN').trim().toUpperCase();
}

const FOLLOW_UP_SUBJECT_RE =
  /\b(?:production|output|report|scrap|rejections?|downtime|overtime|target|machines?|operators?|items?|stock|today|yesterday|month)\b|پروڈکشن|رپورٹ|سکریپ|ریجیکشن|ٹارگٹ|ڈاؤن|مشین|آپریٹر|اپریٹر|آئٹم|اسٹاک|سٹاک|آج|کل|مہین/i;

/** Keep the page's own code (e.g. DIV-002-CCD) when it already is the required division. */
function lockDivision(canonical: string, currentCode?: string): string {
  return currentCode && canonicalizeDivisionCode(currentCode) === canonical ? currentCode : canonical;
}

export function parseNaturalLanguageQuery(
  rawQuery: string,
  currentDivisionCode: string,
  currentDepartmentCode: string,
  context?: ConversationContext,
): QueryIntent {
  const q = normalizeUrduDateText(rawQuery.toLowerCase().trim());

  // 1. Detect future write requests (safe confirmation requirement)
  const isWrite =
    q.startsWith('change ') ||
    q.startsWith('update ') ||
    q.startsWith('set ') ||
    q.startsWith('edit ') ||
    q.includes('change production') ||
    q.includes('update target');

  if (isWrite) {
    let action = 'Update Record';
    let entity = 'Production Entry';
    let target = '';
    let oldValue: string | number | undefined;
    let newValue: string | number | undefined;

    const changeQtyMatch = q.match(/change\s+(?:production\s+)?quantity\s+(?:for\s+([\w-]+)\s+)?from\s+(\d+(?:\.\d+)?)\s+to\s+(\d+(?:\.\d+)?)/i);
    if (changeQtyMatch) {
      target = changeQtyMatch[1] || 'Current Active Record';
      oldValue = changeQtyMatch[2];
      newValue = changeQtyMatch[3];
      action = 'Update Production Quantity';
    }

    const changeTargetMatch = q.match(/(?:change|update|set)\s+target\s+(?:for\s+([\w-]+)\s+)?to\s+(\d+(?:\.\d+)?)/i);
    if (changeTargetMatch) {
      target = changeTargetMatch[1] || 'Machine Target';
      newValue = changeTargetMatch[2];
      action = 'Update Machine Target';
    }

    return {
      dimension: 'machine',
      metrics: ['production', 'target'],
      period: { type: 'this_month', label: CURRENT_DATE.format('MMMM YYYY'), startDate: CURRENT_DATE.startOf('month').format('YYYY-MM-DD'), endDate: CURRENT_DATE.endOf('month').format('YYYY-MM-DD') },
      isWriteRequest: true,
      proposedChange: {
        action,
        entity,
        target,
        oldValue,
        newValue,
      },
    };
  }

  // 2. Check for Contextual Follow-Up Questions
  const detectedUnit = resolveRequestedUnit(q);
  const isUnitFollowUp =
    Boolean(detectedUnit) &&
    /^(?:now\s+)?(?:show\s+(?:it\s+)?)?(?:convert\s+(?:it\s+)?(?:to|into)\s+)?(?:in\s+)?(gross|grosses|pcs|pieces?|kg|kilos?|mtrs?|meters?|bags?)(?:-wise)?$/i.test(q);
  const deptOnlyCandidate = (/^(?:only|just|sirf|صرف)\s+([^\d.,،؟?]+)$/i.exec(q)?.[1] || '')
    .replace(/\s*(?:department|dept|ڈیپارٹمنٹ)\s*$/i, '')
    .trim();
  const isOnlyDeptFollowUp =
    Boolean(deptOnlyCandidate) &&
    Boolean(resolveDepartmentCode(deptOnlyCandidate, currentDivisionCode)) &&
    deptOnlyCandidate.split(/\s+/).length <= 3 &&
    // A request that names its own subject or period is a new question, not a department switch.
    !FOLLOW_UP_SUBJECT_RE.test(deptOnlyCandidate) &&
    !['customer', 'raw_material_receiving', 'raw_material_stock'].includes(context?.lastIntent?.dimension || '');
  const isSwitchDimensionFollowUp =
    /^(?:now\s+)?(?:show\s+it\s+)?(?:now\s+)?(machine|operator|item|shift|department)(?:-wise)?$/i.test(q) ||
    /^(?:switch\s+to\s+)(machine|operator|item|shift|department)(?:-wise)?$/i.test(q);
  const isRmBreakdownFollowUp =
    context?.lastIntent?.dimension === 'raw_material_receiving' &&
    /^(?:now\s+)?(?:show\s+(?:it\s+)?)?(gate[\s-]*pass(?:[\s-]*wise)?|receipt[\s-]*wise|grn[\s-]*wise|detailed|summary(?:\s+only)?)$/i.test(
      q,
    );
  const isCompareFollowUp =
    /^(?:compare\s+(?:it\s+)?with\s+)(august|september|october|last\s+month|previous\s+month)/i.test(q);

  if (
    context?.lastIntent &&
    (isUnitFollowUp || isOnlyDeptFollowUp || isSwitchDimensionFollowUp || isRmBreakdownFollowUp || isCompareFollowUp)
  ) {
    const inherited = { ...context.lastIntent };

    if (isRmBreakdownFollowUp) {
      inherited.receivingBreakdown = /\bsummary\b/i.test(q) ? 'summary' : 'gate_pass_wise';
      inherited.rawQuery = rawQuery;
      inherited.isFollowUp = true;
      return inherited;
    }

    if (isUnitFollowUp && detectedUnit) {
      inherited.requestedUnit = detectedUnit;
      inherited.isFollowUp = true;
      return inherited;
    }

    if (isOnlyDeptFollowUp) {
      const onlyMatch = matchDepartments(deptOnlyCandidate);
      if (onlyMatch?.division) inherited.divisionCode = lockDivision(CANONICAL_DIVISION[onlyMatch.division], inherited.divisionCode);
      inherited.departmentCode = resolveDepartmentCode(deptOnlyCandidate, inherited.divisionCode || currentDivisionCode) || deptOnlyCandidate;
      inherited.scopeFromQuestion = true;
      inherited.specificMachine = undefined; // it belonged to the previous department
      if (inherited.dimension === 'division_comparison') inherited.dimension = 'machine';
      inherited.isFollowUp = true;
      return inherited;
    }

    if (isSwitchDimensionFollowUp) {
      if (q.includes('machine')) inherited.dimension = 'machine';
      else if (q.includes('operator')) inherited.dimension = 'operator';
      else if (q.includes('item') || q.includes('product')) inherited.dimension = 'item';
      else if (q.includes('shift')) inherited.dimension = 'shift';
      else if (q.includes('department')) inherited.dimension = 'department';
      inherited.isFollowUp = true;
      return inherited;
    }

    if (isCompareFollowUp) {
      inherited.dimension = 'period_comparison';
      inherited.period = {
        type: 'comparison',
        label: `${CURRENT_DATE.format('MMMM YYYY')} vs ${CURRENT_DATE.subtract(1, 'month').format('MMMM YYYY')}`,
        startDate: CURRENT_DATE.startOf('month').format('YYYY-MM-DD'),
        endDate: CURRENT_DATE.endOf('month').format('YYYY-MM-DD'),
        compareStartDate: CURRENT_DATE.subtract(1, 'month').startOf('month').format('YYYY-MM-DD'),
        compareEndDate: CURRENT_DATE.subtract(1, 'month').endOf('month').format('YYYY-MM-DD'),
        compareLabel: CURRENT_DATE.subtract(1, 'month').format('MMMM YYYY'),
      };
      inherited.isFollowUp = true;
      return inherited;
    }
  }

  // 3. Resolve Division Scope
  let divisionCode = currentDivisionCode || context?.lastDivisionCode || 'DIV-CCD';
  let explicitDivision = false;
  if (q.includes('control cable') || q.includes('ccd') || q.includes('div-002-ccd') || q.includes('کیبل') || q.includes('کنٹرول')) {
    divisionCode = currentDivisionCode && canonicalizeDivisionCode(currentDivisionCode) === 'DIV-CCD' ? currentDivisionCode : 'DIV-CCD';
    explicitDivision = true;
  } else if (
    q.includes('spoke') ||
    q.includes('spd') ||
    q.includes('div-001-spd') ||
    q.includes('div-001-spi') ||
    q.includes('سپوک') ||
    q.includes('اسپوک') ||
    q.includes('سوک') ||
    q.includes('اس کوک') ||
    q.includes('کوک ڈویژن') ||
    q.includes('سپورٹ ڈویژن')
  ) {
    divisionCode = currentDivisionCode && canonicalizeDivisionCode(currentDivisionCode) === 'DIV-SPD' ? currentDivisionCode : 'DIV-SPD';
    explicitDivision = true;
  } else if (q.includes('main division') || q.includes('e-51') || q.includes('div-pwi') || q.includes('div-003-pwi') || q.includes('مین') || q.includes('وائر ڈرائنگ')) {
    divisionCode = currentDivisionCode && canonicalizeDivisionCode(currentDivisionCode) === 'DIV-PWI' ? currentDivisionCode : 'DIV-PWI';
    explicitDivision = true;
  } else if (q.includes('nb division') || q.includes('baloch') || q.includes('div-nb') || q.includes('div-004-nb') || q.includes('بلوچ')) {
    divisionCode = currentDivisionCode && canonicalizeDivisionCode(currentDivisionCode) === 'DIV-NB' ? currentDivisionCode : 'DIV-NB';
    explicitDivision = true;
  } else if (q.includes('wrd') || q.includes('wire rope') || q.includes('div-005-wrd')) {
    divisionCode = currentDivisionCode && canonicalizeDivisionCode(currentDivisionCode) === 'DIV-WRD' ? currentDivisionCode : 'DIV-WRD';
    explicitDivision = true;
  } else if (q.includes('all divisions') || q.includes('multi-division') || q.includes('all plants') || q.includes('تمام ڈویژن')) {
    divisionCode = 'ALL';
    explicitDivision = true;
  }

  // If swagging or spoke machines mentioned, lock into Spoke Division
  if (
    q.includes('swag') ||
    q.includes('سوگ') ||
    q.includes('سویجنگ') ||
    q.includes('سواجنگ') ||
    q.includes('straightener') ||
    q.includes('سٹریٹنر') ||
    q.includes('اسٹریٹنر') ||
    q.includes('سپورٹ ڈیپارٹمنٹ') ||
    q.includes('سپوک ڈیپارٹمنٹ')
  ) {
    divisionCode = 'DIV-SPD';
    explicitDivision = true;
  }

  // A named department belongs to one division (Spiral → Control Cable, Swagging → Spoke): lock both.
  const departmentMatch = matchDepartments(q);
  const namesNbDivision = explicitDivision && canonicalizeDivisionCode(divisionCode) === 'DIV-NB';
  if (departmentMatch?.division && !namesNbDivision) {
    divisionCode = lockDivision(CANONICAL_DIVISION[departmentMatch.division], currentDivisionCode);
    explicitDivision = true;
  } else if (departmentMatch?.crossDivision) {
    divisionCode = 'ALL'; // e.g. "Spiral and Swagging"
    explicitDivision = true;
  }

  // 4. Resolve Department Filter
  let departmentCode = 'ALL';
  const canonicalDiv = canonicalizeDivisionCode(divisionCode);
  const detectedDept = resolveDepartmentCode(q, canonicalDiv);
  const wantsAllDepartments = !detectedDept && asksForAllDepartments(q);
  if (detectedDept) {
    departmentCode = detectedDept;
  } else if (
    !wantsAllDepartments &&
    currentDepartmentCode &&
    (!explicitDivision || canonicalDiv === canonicalizeDivisionCode(currentDivisionCode))
  ) {
    departmentCode = currentDepartmentCode;
  }

  // 5. Detect Limit for Top Queries (e.g. "top 5", "top 10", "ٹاپ 5", "ٹاپ پانچ")
  let limit: number | undefined;
  const limitMatch = q.match(/(?:top|ٹاپ|best|پہلے|first|top-)\s*(\d+)/i) || q.match(/(\d+)\s*(?:top|ٹاپ)/i);
  if (limitMatch) {
    limit = parseInt(limitMatch[1], 10);
  } else if (q.includes('top five') || q.includes('ٹاپ پانچ') || q.includes('پانچ کسٹمر') || q.includes('پانچ ایٹم') || q.includes('پانچ اپریٹر')) {
    limit = 5;
  } else if (q.includes('top ten') || q.includes('ٹاپ دس')) {
    limit = 10;
  } else if (q.includes('top') || q.includes('ٹاپ') || q.includes('سب سے زیادہ') || q.includes('بہترین')) {
    limit = 5;
  }

  // 6. Detect Specific Machine (e.g. "5 number swag", "سوگ 5", "مشین 5", "پانچ امر مشین", "sw-05")
  let specificMachine: string | undefined;
  const numBeforeMatch = q.match(/(\d+)\s*(?:number|نمبر|امر)?\s*(?:swag|machine|سوگ|مشین)/i);
  const numAfterMatch = q.match(/(?:machine|swag|سوگ|مشین)\s*(?:number|نمبر|امر)?\s*#?\s*(\d+)/i);
  const directCodeMatch = q.match(/\b(sw|ft|fl|st|spk|sp|bl|pl)[-_ ]?(\d{1,2})\b/i);

  const inferMachinePrefix = (): string => {
    if (q.includes('swag') || q.includes('سوگ') || q.includes('سویجنگ') || q.includes('سواجنگ') || departmentCode === 'Swagging') return 'SW';
    if (q.includes('straight') || q.includes('سٹریٹنر') || departmentCode === 'Straightener') return 'ST';
    if (q.includes('plat') || q.includes('پلیٹنگ') || departmentCode === 'Spoke Plating') return 'BL';
    if (q.includes('ft') || q.includes('flattening') || departmentCode === 'Flattening') return 'FT';
    if (departmentCode === 'Spiral') return 'SP';
    if (departmentCode === 'Spoke') return 'SPK';
    return 'M';
  };

  if (numBeforeMatch) {
    const num = parseInt(numBeforeMatch[1], 10);
    const prefix = inferMachinePrefix();
    specificMachine = `${prefix}-${String(num).padStart(2, '0')}`;
  } else if (numAfterMatch) {
    const num = parseInt(numAfterMatch[1], 10);
    const prefix = inferMachinePrefix();
    specificMachine = `${prefix}-${String(num).padStart(2, '0')}`;
  } else if (directCodeMatch) {
    const prefix = directCodeMatch[1].toUpperCase();
    const num = parseInt(directCodeMatch[2], 10);
    specificMachine = `${prefix}-${String(num).padStart(2, '0')}`;
  }

  // 6b. Detect Specific Item (e.g. "250X17", "SPI-FG-SPK-003", "300X18 S9", or inherited "یہ والا آئٹم")
  let specificItem = extractSpecificItem(rawQuery) || extractSpecificItem(q);
  if (
    !specificItem &&
    context?.lastIntent?.specificItem &&
    (q.includes('یہ آئٹم') || q.includes('یہ ایٹم') || q.includes('یہ والا آئٹم') || q.includes('یہ والا ایٹم') || q.includes('this item') || q.includes('that item'))
  ) {
    specificItem = context.lastIntent.specificItem;
  }

  // 6c. Detect Specific Customer Name or Code (e.g. "Crown", "Crown Fit", "Ali Shah", "CUS-CFP-001")
  const specificCustomer = extractSpecificCustomer(rawQuery);

  // 7. Resolve Time Period
  const isCumulativeItemQuestion =
    Boolean(specificItem) &&
    (q.includes('بن چکا') || q.includes('اب تک') || q.includes('ٹوٹل کتنا') || q.includes('total produced') || q.includes('so far'));
  const period = resolveDatePeriod(q, Boolean(limit) || isCumulativeItemQuestion);
  const isSpecificSingleDate =
    period.type === 'specific_date' ||
    period.type === 'today' ||
    period.type === 'yesterday' ||
    (period.type === 'custom' && Boolean(period.startDate) && period.startDate === period.endDate);

  // When a specific date is requested without an explicit division in text or UI selector,
  // include all divisions/departments.
  if (isSpecificSingleDate && !explicitDivision && !currentDivisionCode) {
    divisionCode = 'ALL';
  }

  // 8. Resolve Reporting Dimension
  let dimension: ReportingDimension = isSpecificSingleDate ? 'daily_granular_ledger' : 'machine';

  const isRejectionOrScrapQuery =
    /\b(rejection|rejections|reject|rejected|scrap|scraps|wastage|defective|rework)\b/i.test(q) ||
    q.includes('ریجیکشن') ||
    q.includes('رجیکشن') ||
    q.includes('ریجیکٹ') ||
    q.includes('ریجکٹ') ||
    q.includes('انجیکشن') ||
    q.includes('سکریپ') ||
    q.includes('اسکریپ') ||
    q.includes('ضائع') ||
    q.includes('خراب مال') ||
    q.includes('کچرا');

  const isDowntimeQuery =
    /\b(downtime|down\s+time|stoppage|stoppages|idle\s+time)\b/i.test(q) ||
    q.includes('ڈاؤن ٹائم') ||
    q.includes('ڈاون ٹائم') ||
    q.includes('ڈون ٹائم') ||
    q.includes('ڈاؤ ٹائم') ||
    q.includes('ڈونٹ') ||
    q.includes('رکاوٹ') ||
    q.includes('مشین بند');

  const isOvertimeQuery =
    /\b(overtime|over\s+time|ot\s+hours|ot\s+report|ot\s+details|extra\s+hours)\b/i.test(q) ||
    q.includes('اوور ٹائم') ||
    q.includes('اوورٹائم');

  const isTargetOrAverageQuery =
    /\b(target|targets|average|averages|avg)\b/i.test(q) ||
    q.includes('ٹارگٹ') ||
    q.includes('اوسط') ||
    q.includes('target/average') ||
    q.includes('target & average');

  const isExplicitItemBreakdown =
    Boolean(specificItem) ||
    /\b(item-wise|item wise|product-wise|product wise|sku-wise|by item|by product|top\s+\d*\s*(?:items|products|skus))\b/i.test(q) ||
    q.includes('پانچ ایٹم') ||
    q.includes('ٹاپ ایٹم');

  const isMachineQuery =
    q.includes('machine') ||
    q.includes('مشین') ||
    q.includes('per machine') ||
    q.includes('machine-wise') ||
    q.includes('machine wise') ||
    q.includes('machine target') ||
    q.includes('machine average') ||
    (isTargetOrAverageQuery && !q.includes('operator') && !q.includes('اپریٹر') && !q.includes('department-wise') && !q.includes('department wise')) ||
    Boolean(specificMachine);

  const isLastEntryQuery =
    /\b(last\s+(?:production\s+)?entr(?:y|ies)|latest\s+(?:production\s+)?entr(?:y|ies)|recent\s+(?:production\s+)?entr(?:y|ies)|most\s+recent\s+(?:production\s+)?entr(?:y|ies)|last\s+activity|latest\s+activity|recent\s+activity|when\s+was\s+(?:the\s+)?last\s+(?:production\s+)?entr(?:y|ies)(?:\s+made)?|last\s+recorded\s+entr(?:y|ies)|when\s+(?:did|was)\s+(?:production|entries|we)\s+last)\b/i.test(
      q,
    ) ||
    q.includes('آخری انٹری') ||
    q.includes('آخری اینٹری');

  const mentionsRawMaterial = /\b(raw\s+material(?:s)?|rm)\b/i.test(q);
  const mentionsReceivingTerms =
    /\b(rm\s+receiv(?:ed|ing)|material\s+receiv(?:ed|ing)|receiv(?:ed|ing)|grn|grns|goods\s+receipt(?:s)?|gate\s+pass(?:es)?|rmr)\b/i.test(
      q,
    );
  const mentionsStockBalanceTerms =
    /\b(stock|balance|balances|inventory|on[\s-]?hand|available\s+(?:stock|balance|qty|quantity)|current\s+stock|in[\s-]?stock)\b/i.test(
      q,
    );

  const isRawMaterialStockQuery = mentionsRawMaterial && mentionsStockBalanceTerms && !mentionsReceivingTerms;
  const isRawMaterialReceivingQuery =
    (mentionsRawMaterial && mentionsReceivingTerms) ||
    mentionsReceivingTerms ||
    (mentionsRawMaterial && !mentionsStockBalanceTerms && !isRejectionOrScrapQuery);
  const isGatePassWiseReceiving = isRawMaterialReceivingQuery && isGatePassWiseReceivingQuery(rawQuery);
  const mentionsCurrentDivisionPhrase =
    /\b(this\s+division|selected\s+division|current\s+division)\b/i.test(q) || q.includes('اس ڈویژن');

  // When the user asks for a Gate Pass-Wise Raw Material Receiving report without naming a division,
  // include all divisions cleanly (honoring any division explicitly mentioned in the prompt).
  if (isGatePassWiseReceiving && !explicitDivision && !mentionsCurrentDivisionPhrase) {
    divisionCode = 'ALL';
  }

  const isCustomerOrSalesVolumeQuery =
    Boolean(specificCustomer) ||
    q.includes('customer') ||
    q.includes('customers') ||
    q.includes('sales volume') ||
    q.includes('sales order') ||
    q.includes('sales invoice') ||
    q.includes('pending order') ||
    q.includes('client sales') ||
    q.includes('top client') ||
    q.includes('top buyer') ||
    q.includes('کسٹمر') ||
    q.includes('گاہک') ||
    q.includes('خریدار') ||
    q.includes('کلائنٹ') ||
    q.includes('سیلز والیوم') ||
    q.includes('سیلز') ||
    q.includes('dispatch') ||
    q.includes('dispatches') ||
    q.includes('dispatched') ||
    q.includes('delivered to') ||
    q.includes('shipped to') ||
    q.includes('ڈسپیچ');

  let effectivePeriod = period;
  if (
    isLastEntryQuery &&
    effectivePeriod.type === 'this_month' &&
    !/\b(this\s+month|current\s+month)\b/i.test(q)
  ) {
    effectivePeriod = {
      type: 'all',
      label: 'All Time (Latest Activity)',
      startDate: undefined,
      endDate: undefined,
    };
  } else if (
    isRawMaterialStockQuery &&
    effectivePeriod.type === 'this_month' &&
    !/\b(this\s+month|current\s+month)\b/i.test(q)
  ) {
    effectivePeriod = {
      type: 'all',
      label: 'Current Stock Balance',
      startDate: undefined,
      endDate: undefined,
    };
  }

  let confidence: 'high' | 'fallback' = 'high';
  const isOpenEndedCustomAnalytics =
    /\b(supplier|suppliers|vendor|vendors|purchase\s+order|po\s+status|cost\s+per|unit\s+cost|tool\s+cost|compare\s+.*cost|profit|margin|expense|who\s+delivered|which\s+supplier|why\s+did)\b/i.test(
      q,
    );

  if (
    q.includes('job card') ||
    q.includes('jobcard') ||
    q.includes('جاب کارڈ') ||
    q.includes('breakdown') ||
    q.includes('بریک ڈاؤن') ||
    q.includes('خرابی') ||
    q.includes('مرمت') ||
    q.includes('preventive maintenance') ||
    (specificMachine && (q.includes('کارڈ') || q.includes('مرمت')))
  ) {
    dimension = 'maintenance';
  } else if (isOpenEndedCustomAnalytics) {
    dimension = 'machine';
    confidence = 'fallback';
  } else if (isRawMaterialStockQuery) {
    dimension = 'raw_material_stock';
  } else if (isRawMaterialReceivingQuery) {
    dimension = 'raw_material_receiving';
  } else if (isLastEntryQuery) {
    dimension = 'last_entry';
  } else if (isRejectionOrScrapQuery) {
    dimension = 'rejection';
  } else if (isDowntimeQuery) {
    dimension = 'downtime';
  } else if (isOvertimeQuery) {
    dimension = 'overtime';
  } else if (
    (q.includes('compare') && (q.includes('august') && q.includes('september'))) ||
    period.type === 'comparison'
  ) {
    dimension = 'period_comparison';
  } else if (isCustomerOrSalesVolumeQuery) {
    dimension = 'customer';
  } else if (specificItem) {
    dimension = 'item';
  } else if (isSpecificSingleDate && !q.includes('operator') && !q.includes('اپریٹر')) {
    // Granular Breakdown vs Grand Totals: any production/data query for a specific date
    // generates the detailed item-wise, machine-wise, and department-wise ledger for that exact date.
    dimension = 'daily_granular_ledger';
  } else if (
    (q.includes('operator') && q.includes('machine')) ||
    q.includes('operators worked on each machine') ||
    q.includes('which operators worked on each machine')
  ) {
    dimension = 'operator_machine';
  } else if (q.includes('operator') && q.includes('shift')) {
    dimension = 'operator_shift';
  } else if (q.includes('operator') && (q.includes('department') || q.includes('dept'))) {
    dimension = 'operator_department';
  } else if (q.includes('operator') && (q.includes('date') || q.includes('day'))) {
    dimension = 'operator_date';
  } else if (q.includes('operator') && q.includes('month')) {
    dimension = 'operator_month';
  } else if (isMachineQuery && isExplicitItemBreakdown) {
    dimension = 'machine_item';
  } else if (isMachineQuery) {
    // Machine Analytics Routing: any machine-wise or target/average query aggregates directly by Machine ID
    dimension = 'machine';
  } else if (
    q.includes('operator') ||
    q.includes('worker') ||
    q.includes('employee') ||
    q.includes('اپریٹر') ||
    q.includes('ملازم') ||
    q.includes('کاریگر') ||
    q.includes('بندہ')
  ) {
    dimension = 'operator';
  } else if (
    isExplicitItemBreakdown ||
    /\b(item|items|sku|skus|product|products|material|materials|part|parts)\b/i.test(q) ||
    q.includes('ایٹم') ||
    q.includes('آئٹم') ||
    q.includes('پروڈکٹ') ||
    q.includes('سامان') ||
    q.includes('مال')
  ) {
    dimension = 'item';
  } else if (q.includes('shift') || q.includes('shifts') || q.includes('شفٹ')) {
    dimension = 'shift';
  } else if (
    q.includes('daily') ||
    q.includes('by day') ||
    q.includes('day-wise') ||
    q.includes('روزانہ') ||
    q.includes('production by day')
  ) {
    dimension = 'date';
  } else if (q.includes('weekly') || q.includes('by week') || q.includes('week-wise') || q.includes('ہفتہ وار')) {
    dimension = 'week';
  } else if (q.includes('quarter') || q.includes('quarterly') || q.includes('q1') || q.includes('q2') || q.includes('q3') || q.includes('q4')) {
    dimension = 'quarter';
  } else if (q.includes('yearly') || q.includes('by year') || q.includes('annual') || q.includes('سالانہ')) {
    dimension = 'year';
  } else if (q.includes('monthly') || q.includes('trend') || q.includes('ماہانہ')) {
    dimension = 'month';
  } else if (q.includes('tooling') || q.includes('die') || q.includes('blade') || q.includes('motor change')) {
    dimension = 'tooling';
  } else if (q.includes('department') || q.includes('departments') || q.includes('dept') || q.includes('شعبہ')) {
    dimension = 'department';
  } else if (divisionCode === 'ALL' && (q.includes('division') || q.includes('uom') || q.includes('plant') || q.includes('ڈویژن'))) {
    dimension = 'division_comparison';
  } else {
    dimension = 'machine';
    confidence = 'fallback';
  }

  // 9. Resolve Metrics
  const metrics: QueryIntent['metrics'] = ['production'];
  if (q.includes('target') || q.includes('planned') || q.includes('ٹارگٹ')) metrics.push('target');
  if (q.includes('achievement') || q.includes('حصول')) metrics.push('achievement');
  if (q.includes('efficiency') || q.includes('performance') || q.includes('کارکردگی') || q.includes('average') || q.includes('avg') || q.includes('اوسط')) metrics.push('efficiency');
  if (isDowntimeQuery || q.includes('breakdown')) metrics.push('downtime');
  if (isRejectionOrScrapQuery) metrics.push('scrap');
  if (q.includes('running hours') || q.includes('operating hours') || q.includes('run time')) metrics.push('running_hours');
  if (q.includes('variance') || q.includes('difference')) metrics.push('variance');

  // 10. Resolve Sorting & Ranking
  let sortBy: QueryIntent['sortBy'] = 'natural';
  if (limit || q.includes('highest') || q.includes('top') || q.includes('best') || q.includes('maximum') || q.includes('سب سے زیادہ') || q.includes('بہترین')) {
    sortBy = 'highest';
  } else if (q.includes('lowest') || q.includes('worst') || q.includes('minimum') || q.includes('سب سے کم')) {
    sortBy = 'lowest';
  } else if (dimension === 'operator' || dimension === 'customer') {
    sortBy = 'alphabetical';
  } else if (dimension === 'date' || dimension === 'week' || dimension === 'month' || dimension === 'quarter' || dimension === 'year') {
    sortBy = 'chronological';
  } else {
    sortBy = 'natural';
  }

  return {
    dimension,
    metrics,
    period: effectivePeriod,
    divisionCode,
    departmentCode,
    scopeFromQuestion: Boolean(detectedDept || departmentMatch || wantsAllDepartments),
    specificMachine,
    specificItem,
    specificCustomer,
    rawQuery,
    receivingBreakdown: isRawMaterialReceivingQuery
      ? isGatePassWiseReceiving
        ? 'gate_pass_wise'
        : 'summary'
      : undefined,
    confidence,
    requestedUnit: detectedUnit,
    sortBy,
    limit,
  };
}

// ── Department Code Resolver ────────────────────────────────────────────────
const DEPARTMENT_CODE_BY_KEY: Record<string, string> = {
  spiral: 'Spiral',
  flattening: 'Flattening',
  pvc: 'PVC',
  cutting_packing: 'Cutting & Packing',
  nipple_packing: 'Nipple Packing',
  nipple_plating: 'Nipple Plating',
  straightener: 'Straightener',
  swagging: 'Swagging',
  spoke: 'Spoke',
};

const CANONICAL_DIVISION: Record<DivisionKey, string> = {
  CCD: 'DIV-CCD',
  SPI: 'DIV-SPD',
  WRD: 'DIV-WRD',
  OCD: 'DIV-OCD',
};

/** Joins the departments of a question that names more than one ("Spiral + PVC"). */
export const DEPARTMENT_JOINER = ' + ';

function departmentCodeFromMatch(match: DepartmentMatch, canonicalDiv: string): string | undefined {
  if (match.keys.length === 0) return undefined;
  return match.keys
    .map((key) => {
      if (key === 'packing') return canonicalDiv === 'DIV-SPD' ? 'Spoke Packing' : 'Packing';
      if (key === 'plating') return canonicalDiv === 'DIV-SPD' ? 'Spoke Plating' : 'Plating';
      return DEPARTMENT_CODE_BY_KEY[key];
    })
    .join(DEPARTMENT_JOINER);
}

function resolveDepartmentCode(query: string, divisionCode?: string): string | undefined {
  const canonicalDiv = canonicalizeDivisionCode(divisionCode);
  const q = query.toLowerCase();
  const match = matchDepartments(q);
  if (match && match.keys.length > 0) return departmentCodeFromMatch(match, canonicalDiv);
  if (/\bft\b/.test(q)) return 'Flattening';
  if (/\bsp\b/.test(q) || /\bsp-\d+\b/.test(q)) return 'Spiral';
  if (/\bst\b/.test(q)) return 'Straightener';
  if (/\bsw\b/.test(q)) return 'Swagging';
  if (q.includes('سپورٹ ڈیپارٹمنٹ') || /\bheading\b/.test(q) || /\bspk\b/.test(q)) return 'Spoke';
  if (q.includes('drawing') || q.includes('ڈراؤنگ')) return 'Drawing';
  if (q.includes('galvanizing') || q.includes('گلوینائزنگ')) return 'Galvanizing';
  if (q.includes('annealing') || q.includes('اینیلنگ')) return 'Annealing';
  return undefined;
}

// ── Date Period Resolver ────────────────────────────────────────────────────
function resolveDatePeriod(query: string, isTopQuery = false): DateRangePeriod {
  const q = normalizeUrduDateText(query.toLowerCase());
  const now = CURRENT_DATE;

  // Explicit period comparison
  if (
    (q.includes('compare') && q.includes('august') && q.includes('september')) ||
    (q.includes('august') && q.includes('september') && (q.includes('vs') || q.includes('versus') || q.includes('between')))
  ) {
    return {
      type: 'comparison',
      label: 'September 2026 vs August 2026',
      startDate: '2026-09-01',
      endDate: '2026-09-30',
      compareStartDate: '2026-08-01',
      compareEndDate: '2026-08-31',
      compareLabel: 'August 2026',
    };
  }

  // Explicit date range like "01-Sep-2026 to 15-Sep-2026"
  const rangeMatch = q.match(/(\d{1,2}[-/][A-Za-z0-9]+[-/]\d{2,4})\s*(?:to|through|-)\s*(\d{1,2}[-/][A-Za-z0-9]+[-/]\d{2,4})/);
  if (rangeMatch) {
    const s = dayjs(rangeMatch[1]);
    const e = dayjs(rangeMatch[2]);
    if (s.isValid() && e.isValid()) {
      return {
        type: 'custom',
        label: `${s.format('DD-MMM-YYYY')} to ${e.format('DD-MMM-YYYY')}`,
        startDate: s.format('YYYY-MM-DD'),
        endDate: e.format('YYYY-MM-DD'),
      };
    }
  }

  if (q.includes('today') || q.includes('آج')) {
    return {
      type: 'today',
      label: now.format('DD-MMM-YYYY'),
      startDate: now.format('YYYY-MM-DD'),
      endDate: now.format('YYYY-MM-DD'),
      dayOfMonth: now.date(),
    };
  }

  if (q.includes('yesterday') || q.includes('کل')) {
    const y = now.subtract(1, 'day');
    return {
      type: 'yesterday',
      label: y.format('DD-MMM-YYYY'),
      startDate: y.format('YYYY-MM-DD'),
      endDate: y.format('YYYY-MM-DD'),
      dayOfMonth: y.date(),
    };
  }

  // Explicit single ISO date (e.g. "2026-10-23") or DD-MM-YYYY / DD/MM/YYYY
  const isoSingleMatch = q.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/);
  if (isoSingleMatch) {
    const d = dayjs(`${isoSingleMatch[1]}-${String(isoSingleMatch[2]).padStart(2, '0')}-${String(isoSingleMatch[3]).padStart(2, '0')}`);
    if (d.isValid()) {
      return {
        type: 'specific_date',
        label: d.format('DD-MMM-YYYY'),
        startDate: d.format('YYYY-MM-DD'),
        endDate: d.format('YYYY-MM-DD'),
        dayOfMonth: d.date(),
      };
    }
  }

  const dmySingleMatch = q.match(/\b(0?[1-9]|[12]\d|3[01])[-/](0?[1-9]|1[0-2])[-/](20\d{2})\b/);
  if (dmySingleMatch) {
    const d = dayjs(`${dmySingleMatch[3]}-${String(dmySingleMatch[2]).padStart(2, '0')}-${String(dmySingleMatch[1]).padStart(2, '0')}`);
    if (d.isValid()) {
      return {
        type: 'specific_date',
        label: d.format('DD-MMM-YYYY'),
        startDate: d.format('YYYY-MM-DD'),
        endDate: d.format('YYYY-MM-DD'),
        dayOfMonth: d.date(),
      };
    }
  }

  // Day + Month or Month + Day (supports leading zeros "05 November 2026", "05-Nov-2026", Urdu "5 نومبر", "پانچ نومبر")
  const monthNamesMap: Record<string, number> = {
    jan: 0, january: 0, جنوری: 0,
    feb: 1, february: 1, فروری: 1,
    mar: 2, march: 2, مارچ: 2,
    apr: 3, april: 3, اپریل: 3,
    may: 4, مئی: 4,
    jun: 5, june: 5, جون: 5,
    jul: 6, july: 6, جولائی: 6,
    aug: 7, august: 7, اگست: 7,
    sep: 8, sept: 8, september: 8, ستمبر: 8,
    oct: 9, october: 9, اکتوبر: 9,
    nov: 10, november: 10, نومبر: 10,
    dec: 11, december: 11, دسمبر: 11,
  };

  // Note: Do not use trailing ASCII \b after Urdu script (\u0600-\u06FF are non-ASCII \W in JS regex)
  const dayMonthRegex = /(?:^|[^\dA-Za-z])(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[\s,/-]*(?:of\s+|tarikh\s+|tareekh\s+|تاریخ\s+|کی\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|جنوری|فروری|مارچ|اپریل|مئی|جون|جولائی|اگست|ستمبر|اکتوبر|نومبر|دسمبر)(?=[\s,/-]*(?:20\d{2})?(?:$|[^a-zA-Z\u0600-\u06FF]))(?:[\s,/-]*(20\d{2}))?/i;
  const monthDayRegex = /(?:^|[^a-zA-Z\u0600-\u06FF])(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|جنوری|فروری|مارچ|اپریل|مئی|جون|جولائی|اگست|ستمبر|اکتوبر|نومبر|دسمبر)[\s,/-]+(?:کی\s+)?(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?(?:\s*(?:tarikh|tareekh|تاریخ))?(?:[\s,/-]+(20\d{2}))?(?=$|[^\d])/i;

  const dmMatch = q.match(dayMonthRegex);
  const mdMatch = !dmMatch ? q.match(monthDayRegex) : null;
  if (dmMatch || mdMatch) {
    const dayNum = parseInt(dmMatch ? dmMatch[1] : mdMatch![2], 10);
    const mKey = (dmMatch ? dmMatch[2] : mdMatch![1]).toLowerCase();
    const yearNum = parseInt((dmMatch ? dmMatch[3] : mdMatch![3]) || String(now.year()), 10);
    const monthIdx = monthNamesMap[mKey];
    if (monthIdx !== undefined && dayNum >= 1 && dayNum <= 31) {
      const target = dayjs().year(yearNum).month(monthIdx).date(dayNum);
      if (target.isValid()) {
        return {
          type: 'specific_date',
          label: target.format('DD-MMM-YYYY'),
          startDate: target.format('YYYY-MM-DD'),
          endDate: target.format('YYYY-MM-DD'),
          dayOfMonth: dayNum,
        };
      }
    }
  }

  // Ordinal Day-of-Month (e.g. "23rd production report", "05th data", "5 tarikh", "5 تاریخ", "5 کی رپورٹ")
  const hasNonDateNumberContext = /\btop\s+\d+|ٹاپ\s*\d+|(?:machine|swag|مشین|سوگ|نمبر|number)\s*#?\s*\d+|\d+\s*(?:number|نمبر)/i.test(q);
  const ordinalDayMatch =
    q.match(/\b(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)\b/i) ||
    q.match(/(?:^|\s)(?:date|tarikh|tareekh|تاریخ)\s*(0?[1-9]|[12]\d|3[01])(?=$|[^\d])/i) ||
    q.match(/(?:^|[^\d-])(0?[1-9]|[12]\d|3[01])\s*(?:tarikh|tareekh|تاریخ)/i) ||
    (!hasNonDateNumberContext
      ? q.match(/\b(0?[1-9]|[12]\d|3[01])\s+(?:production\s+report|production\s+data|production|report|data)\b/i) ||
        q.match(/(?:^|\s)(0?[1-9]|[12]\d|3[01])\s*(?:کی|کا|کو)\s*(?:پروڈکشن|رپورٹ|ڈیٹا|مشین|کتنا|ریجیکشن|ڈاؤن)/i)
      : null);

  if (ordinalDayMatch) {
    const dayNum = parseInt(ordinalDayMatch[1], 10);
    if (dayNum >= 1 && dayNum <= 31) {
      // Resolve month: if a month was named anywhere in the query, use it; otherwise use current month
      let resolvedMonth = now.month();
      for (const [k, idx] of Object.entries(monthNamesMap)) {
        if (k.length >= 3 && q.includes(k)) {
          resolvedMonth = idx;
          break;
        }
      }
      const target = now.month(resolvedMonth).date(dayNum);
      return {
        type: 'specific_date',
        label: target.format('DD-MMM-YYYY'),
        startDate: target.format('YYYY-MM-DD'),
        endDate: target.format('YYYY-MM-DD'),
        dayOfMonth: dayNum,
      };
    }
  }

  if (q.includes('this week') || q.includes('current week') || q.includes('اس ہفتے')) {
    const s = now.startOf('week');
    const e = now.endOf('week');
    return {
      type: 'this_week',
      label: `${s.format('DD-MMM')} to ${e.format('DD-MMM-YYYY')}`,
      startDate: s.format('YYYY-MM-DD'),
      endDate: e.format('YYYY-MM-DD'),
    };
  }

  if (q.includes('last 30 days') || q.includes('past 30 days') || q.includes('30 دن')) {
    const s = now.subtract(29, 'day');
    return {
      type: 'last_30_days',
      label: 'Last 30 Days',
      startDate: s.format('YYYY-MM-DD'),
      endDate: now.format('YYYY-MM-DD'),
    };
  }

  if (
    q.includes('last 3 months') ||
    q.includes('past 3 months') ||
    q.includes('3 months') ||
    q.includes('3 mahine') ||
    q.includes('teen mahine') ||
    q.includes('تین مہینے') ||
    q.includes('3 ماہ')
  ) {
    const s = now.subtract(3, 'month').startOf('month');
    return {
      type: 'last_3_months',
      label: `Last 3 Months (${s.format('MMM')} - ${now.format('MMM YYYY')})`,
      startDate: s.format('YYYY-MM-DD'),
      endDate: now.format('YYYY-MM-DD'),
    };
  }

  if (
    q.includes('last 6 months') ||
    q.includes('past 6 months') ||
    q.includes('6 months') ||
    q.includes('6 mahine') ||
    q.includes('چھ مہینے') ||
    q.includes('6 ماہ')
  ) {
    const s = now.subtract(6, 'month').startOf('month');
    return {
      type: 'last_6_months',
      label: `Last 6 Months (${s.format('MMM')} - ${now.format('MMM YYYY')})`,
      startDate: s.format('YYYY-MM-DD'),
      endDate: now.format('YYYY-MM-DD'),
    };
  }

  if (q.includes('last 12 months') || q.includes('this year') || q.includes('yearly') || q.includes('اس سال') || q.includes('سالانہ')) {
    return {
      type: 'year',
      label: `Year ${now.format('YYYY')}`,
      startDate: now.startOf('year').format('YYYY-MM-DD'),
      endDate: now.endOf('year').format('YYYY-MM-DD'),
    };
  }

  if (
    q.includes('last month') ||
    q.includes('previous month') ||
    q.includes('pichle mahine') ||
    q.includes('pichla mahina') ||
    q.includes('پچھلے مہینے') ||
    q.includes('پچھلا مہینہ') ||
    q.includes('پچھلے ماہ') ||
    q.includes('گزشتہ ماہ') ||
    q.includes('پریویس منتھ') ||
    q.includes('پریویس منت') ||
    q.includes('لاسٹ منتھ') ||
    q.includes('لاسٹ منت')
  ) {
    const lm = now.subtract(1, 'month');
    return {
      type: 'specific_month',
      label: lm.format('MMMM YYYY'),
      startDate: lm.startOf('month').format('YYYY-MM-DD'),
      endDate: lm.endOf('month').format('YYYY-MM-DD'),
    };
  }

  // Named month without a day (e.g. "October", "نومبر", "September")
  const namedMonthMatch = q.match(
    /(?:^|[^a-zA-Z\u0600-\u06FF])(january|february|march|april|may|june|july|august|september|october|november|december|جنوری|فروری|مارچ|اپریل|مئی|جون|جولائی|اگست|ستمبر|اکتوبر|نومبر|دسمبر)(?=$|[^a-zA-Z\u0600-\u06FF])/i
  );
  if (namedMonthMatch) {
    const mKey = namedMonthMatch[1].toLowerCase();
    const mIdx = monthNamesMap[mKey];
    if (mIdx !== undefined) {
      const mDate = now.month(mIdx);
      return {
        type: 'specific_month',
        label: mDate.format('MMMM YYYY'),
        startDate: mDate.startOf('month').format('YYYY-MM-DD'),
        endDate: mDate.endOf('month').format('YYYY-MM-DD'),
      };
    }
  }

  // If asking for Top N without a specific month, check across all data
  if (
    isTopQuery &&
    !q.includes('month') &&
    !q.includes('مہینے') &&
    !q.includes('مہینہ') &&
    !q.includes('منتھ') &&
    !q.includes('mahine')
  ) {
    return {
      type: 'all',
      label: 'Cumulative / All Time',
      startDate: undefined,
      endDate: undefined,
    };
  }

  // Default: Current active month ("this month", "اس منتھ", "اس مہینے", or unspecified)
  return {
    type: 'this_month',
    label: now.format('MMMM YYYY'),
    startDate: now.startOf('month').format('YYYY-MM-DD'),
    endDate: now.endOf('month').format('YYYY-MM-DD'),
  };
}
