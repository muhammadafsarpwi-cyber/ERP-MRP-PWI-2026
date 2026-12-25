import { asksForAllDepartments, DivisionKey, matchDepartments, normalizeDepartmentText } from '../utils/department-match.util';
import { matchPeriods, Period } from './analyst-dates';
import type { GroupBy, Slots, ToolName } from './analyst.types';

/**
 * The local engine's reading of a question. No key and no network: the words
 * pick the tools, and what is left over is looked up as a customer, supplier,
 * item or warehouse by the caller.
 */
export interface Reading {
  kind: 'data' | 'greeting' | 'thanks' | 'help' | 'write';
  tools: ToolName[];
  /** The tools were only guessed from a general word such as "machine". */
  weak: boolean;
  slots: Slots;
  /** Two periods in one question ("this month vs last month"). */
  compare?: Period[];
  /** Words nothing else explains. */
  leftover: string[];
  /** Dates that do not exist and day limits that no tool applies. The answer says they were not used. */
  ignored: string[];
  /** "its", "that", "what about": the question leans on the one before. */
  refers: boolean;
  /** The user asked to drop the earlier scope ("all departments", "overall"). */
  widens: boolean;
}

/** What each tool can narrow by. Anything else is dropped, so an answer never claims a filter it did not use. */
export const TOOL_SLOTS: Record<ToolName, Array<keyof Slots>> = {
  production_summary: ['from', 'to', 'division', 'departments', 'machine', 'item', 'groupBy', 'metric', 'sort', 'limit'],
  downtime_reasons: ['from', 'to', 'division', 'departments', 'machine', 'groupBy', 'sort', 'limit'],
  overtime_manhours: ['from', 'to', 'division', 'departments', 'machine', 'limit'],
  stock_levels: ['division', 'item', 'warehouse', 'metric', 'sort', 'limit'],
  low_stock: ['division', 'item', 'limit'],
  dead_stock: ['division', 'item', 'warehouse', 'limit'],
  import_reorder: ['division', 'item'],
  stock_movements: ['from', 'to', 'division', 'item', 'warehouse', 'limit'],
  store_issues: ['from', 'to', 'division', 'departments', 'item', 'limit'],
  sales_orders: ['from', 'to', 'division', 'customer', 'item', 'document', 'metric', 'status', 'limit'],
  top_customers: ['from', 'to', 'division', 'customer', 'item', 'sort', 'limit'],
  dispatches: ['from', 'to', 'division', 'customer', 'item', 'document', 'groupBy', 'metric', 'limit'],
  dispatch_readiness: ['division', 'customer', 'item', 'document', 'status', 'limit'],
  customer_balances: ['division', 'customer', 'status', 'limit'],
  purchase_orders: ['from', 'to', 'division', 'supplier', 'item', 'document', 'status', 'limit'],
  requisitions_rfqs: ['division', 'document', 'status', 'limit'],
  suppliers: ['division', 'supplier', 'limit'],
  payables: ['division', 'supplier'],
  job_cards: ['from', 'to', 'division', 'departments', 'machine', 'document', 'metric', 'status', 'limit'],
  hr_summary: ['from', 'to', 'division', 'departments'],
  finance_summary: ['from', 'to', 'division'],
  business_overview: ['from', 'to', 'division'],
};

/** Narrows a set of slots to what one tool uses. */
export function slotsFor(tool: ToolName, slots: Slots): Slots {
  const out: Record<string, unknown> = {};
  for (const key of TOOL_SLOTS[tool]) if (slots[key] !== undefined) out[key] = slots[key];
  if (out.from && out.to && slots.periodLabel) out.periodLabel = slots.periodLabel;
  if (!out.from || !out.to) { delete out.from; delete out.to; }
  return out as Slots;
}

const PRODUCTION_FAMILY: ToolName[] = ['production_summary', 'downtime_reasons', 'overtime_manhours'];
export const sameFamily = (a: ToolName, b: ToolName): boolean => a === b || (PRODUCTION_FAMILY.includes(a) && PRODUCTION_FAMILY.includes(b));

/** Specific phrases first: a rule takes its words out of the text, so "dead stock" is not also read as "stock". */
const STRONG: Array<[ToolName, RegExp, Partial<Slots>?]> = [
  ['business_overview', /\b(?:business|company|factory|plant|executive|overall|daily|morning)\s+(?:overview|summary|status|report|brief(?:ing)?|update|performance|health|snapshot)\b|\b(?:overview|dashboard|snapshot)\b|\bhow\s+(?:is|are|was|were)\s+(?:the\s+|our\s+)?(?:business|factory|plant|company|things|everything|we)\b(?:\s+doing)?|\bwhat(?:'?s| is)\s+(?:happening|going on)\b|\bneeds?\s+(?:my\s+)?attention\b/],
  ['job_cards', /\b(?:down\s?time|break\s?down|maintenance|repairs?)\s+(?:costs?|expenses?|spend(?:ing)?)\b|\bcosts?\s+of\s+(?:down\s?time|break\s?downs?|maintenance|repairs?)\b|\bspen[dt]\s+on\s+(?:maintenance|repairs?)\b/, { metric: 'cost' }],
  ['downtime_reasons', /\bdown[\s-]?times?\b|\bstoppages?\b|\breasons?\s+for\s+(?:loss|stopping)\b|\bmachines?\s+(?:stopped|stopping)\b|ڈا[ؤو]ن\s*ٹا[ئی]م/],
  ['job_cards', /\bjob\s?cards?\b|\bbreak\s?downs?\b|\bmaintenance\b|\brepairs?\b|\bkharabi?\b|\bmachines?\s+(?:is|are|under)\s+(?:down|broken|repair)\b|مرمت|خراب/],
  ['overtime_manhours', /\bover[\s-]?times?\b|\bman[\s-]?hours?\b|\bot\b|ا?[وُ]+ور\s*ٹا[ئی]م/],
  ['payables', /\b(?:accounts?\s+)?payables?\b|\b(?:we|pwi)\s+owe\b|\bowed?\s+to\s+(?:our\s+)?(?:suppliers?|vendors?)\b|\b(?:suppliers?|vendors?)\s+(?:balances?|dues?|payments?|bills?|outstanding)\b|\bunbilled\b|\b(?:unpaid|outstanding)\s+(?:suppliers?|vendors?|bills?)(?:\s+(?:bills?|balances?))?\b/],
  ['customer_balances', /\breceivables?\b|\bcustomers?\s+(?:balances?|dues?|owes?|payments?|outstanding|ledger|aging|ageing)\b|\bowes?\s+(?:us|pwi)\b|\b(?:outstanding|unpaid|overdue)\s+(?:customers?\s+)?(?:balances?|payments?|dues?|receivables?|amounts?)\b|\binvoices?\b|\b(?:customer\s+)?advances?\b|\bbaqaya\b|\budhaa?r\b|\bcollections?\b|\bhow\s+much\s+(?:does|do)\b.*\bowe\b|بقایا|انوا[ئی]س/],
  ['dispatch_readiness', /\bdispatch(?:es)?\s+readiness\b|\breadiness\b|\bready\s+(?:to|for)\s+(?:be\s+)?(?:dispatch(?:ed)?|ship(?:ped|ment)?|deliver(?:y|ed)?|send|go)\b|\bcan\s+(?:be\s+|we\s+|i\s+|go\s+)*(?:dispatch(?:ed)?|ship(?:ped)?|sent|send|deliver(?:ed)?|out)\b|\bdispatchable\b/],
  ['top_customers', /\b(?:top|best|biggest|largest|highest|leading|major|main|key|lowest|smallest|worst|bottom)\s+(?:\w+\s+)?(?:customers?|buyers?|clients?|parties)\b|\bcustomers?\s+(?:ranking|rank)\b|\b(?:customer|party)[\s-]?wise\s+(?:sales?|dispatch\w*)\b|\bsales?\s+by\s+(?:customer|party)\b|\bwho\s+(?:buys|bought|purchased)\b|\bcustomers?\s+(?:bought|buy|purchased)\b/],
  ['dead_stock', /\b(?:stocks?|inventory|items?|materials?)\s+(?:older|idle|unused)\b|\b(?:dead|idle|slow[\s-]?moving|non[\s-]?moving|obsolete|stagnant|unused|old)\s+(?:and\s+\w+\s+)?(?:stocks?|items?|inventory|materials?)\b|\b(?:stock|inventory)\s+(?:aging|ageing)\b|\b(?:aging|ageing)\b|\b(?:not|never)\s+(?:used|moved)\b/],
  ['low_stock', /\blow(?:er)?\s+(?:on\s+)?(?:stocks?|inventory|items?)\b|\b(?:below|under|at)\s+(?:the\s+|their\s+)?(?:re-?order|min(?:imum)?|safety)\s*(?:levels?|stock)?\b|\brunning\s+(?:out|low|short)\b|\bout\s+of\s+stock\b|\bstock[\s-]?outs?\b|\bshort(?:ages?|\s+items?)\b|\b(?:minimum|min)\s+(?:stock|level)\b|\bnegative\s+stocks?\b|\bneeds?\s+to\s+(?:be\s+)?(?:re-?order(?:ed)?|buy|bought|purchased?)\b|\bre-?orders?(?:\s+levels?|\s+needs?)?\b|\bkam\s+stock\b/],
  ['stock_movements', /\b(?:stock|material|inventory|recent)?\s*movements?\b|\bstock\s+(?:ledger|history|transactions?|card)\b/],
  ['store_issues', /\bstore\s+issues?\b|\bmaterial\s+issues?\b|\bissued\b(?:\s+(?:from|to)\s+stores?)?|\bsins?\b|\bchemicals?(?:\s+(?:usage|use|used|consumption|issues?|consumed))?\b|\b(?:material\s+)?consum(?:ed|ption)\b|کیمیکل/],
  ['requisitions_rfqs', /\bpurchase\s+requisitions?\b|\brequisitions?\b|\bprs?\b|\brfqs?\b|\bquotations?\b|\brequests?\s+for\s+quotations?\b/],
  ['purchase_orders', /\bpurchase\s+orders?\b|\bpos?\b|\bpurchas(?:es?|ing)\b|\bprocurement\b|\b(?:supplier|vendor)\s+(?:orders?|deliver(?:y|ies))\b|\bimport\s+orders?\b|\binbound\b/],
  ['purchase_orders', /\b(?:we|you|pwi)\s+(?:have\s+)?(?:buy|bought|purchase)\b|\bbought\s+from\b/, { status: 'all' }],
  ['sales_orders', /\bsales?\s+orders?\b|\bcustomers?\s+orders?\b|\bsocs?\b|\border\s+(?:book|backlog)\b|\bbacklog\b/],
  ['dispatches', /\bdispatch\w*\b|\bdeliver(?:y|ies|ed)\b|\bshipp?(?:ed|ments?|ing)\b|\bgate\s?pass(?:es)?\b|\bsold\b|\bsales?\b|ڈسپیچ|سیلز/],
  ['suppliers', /\b(?:suppliers?|vendors?)\b|سپلا[ئی]ر/],
  ['hr_summary', /\bemployees?\b|\bstaff(?:ing)?\b|\bhead\s?counts?\b|\battendance\b|\babsent(?:ees?|eeism)?\b|\bpresent\b(?!\s+(?:\w+\s+)?(?:stocks?|inventory|status|position|situation|balances?|levels?|quantit(?:y|ies)|rates?|values?|orders?|production|output|month|week|year)\b)|\bleaves?\b|\bsalar(?:y|ies)\b|\bpayroll\b|\bworkers?\b|\bhr\b|\bhow\s+many\s+(?:people|persons|men)\b|\bmulazim\w*\b|\bhazri\b|\bmanpower\b|حاضری|ملازم/],
  ['finance_summary', /\b(?:gross\s+|net\s+)?(?:profits?|loss(?:es)?)(?:\s+(?:and|&|or)\s+loss)?(?:\s+statement)?\b|\bp\s?&\s?l\b|\brevenues?\b|\bincome\b|\bexpenses?\b|\bfinanc(?:e|es|ial|ials)\b|\bcash(?:\s+(?:position|flow|balance|and\s+bank))?\b|\bbank\s+balances?\b|\bmargins?\b|منافع/],
  ['production_summary', /\bproduc(?:tion|ed?|ing|es)\b|\boutputs?\b|\bmanufactur\w+\b|\bachiev\w+\b|\befficien\w+\b|\breject(?:ion|ions|ed|s)?\b|\bscraps?\b|\bwast(?:e|age)\b|\bdefects?\b|\brunning\s+hours?\b|\btargets?\b|\bpaidawaa?r\b|پروڈکشن|پیداوار|ریجیکشن|سکریپ|ٹارگٹ/],
  ['stock_levels', /\bstocks?\b|\binventor(?:y|ies)\b|\bon[\s-]hand\b|\bin\s+(?:the\s+)?(?:store|warehouse|godown)s?\b|\b(?:raw\s+materials?|finished\s+goods?)\b|[اس]+ٹاک/],
];

/** Used only when nothing specific was asked and there is no earlier question to build on. */
const WEAK: Array<[ToolName, RegExp]> = [
  ['sales_orders', /\borders?\b/], ['top_customers', /\bcustomers?\b|\bbuyers?\b/], ['stock_levels', /\bavailable\b|\bwarehouses?\b|\bgodowns?\b|\bitems?\b|\bmaterials?\b|\b(?:have|left)\b/],
  ['production_summary', /\bmachines?\b|\bshifts?\b|\boperators?\b|\bdepartments?\b|\bmade\b|\bmake\b|\bmanufacture\b|\bperform\w*\b|\brunning\b|مشین/],
];

const GROUP_WORDS: Array<[GroupBy, string]> = [
  ['department', 'departments?|depts?|sections?|stages?'], ['machine', 'machines?|m/c'], ['date', 'days?|dates?|daily'], ['month', 'months?|monthly'], ['item', 'items?|products?|sizes?|materials?'],
  ['shift', 'shifts?'], ['operator', 'operators?|workers?|persons?'], ['customer', 'customers?|part(?:y|ies)'], ['supplier', 'suppliers?|vendors?'], ['reason', 'reasons?|causes?'], ['warehouse', 'warehouses?|stores?'],
];
const HIGH = /\b(?:highest|top|best|most|maximum|max|largest|biggest|greatest|zyada|ziyada)\b|زیادہ/;
const LOW = /\b(?:lowest|least|worst|minimum|min|smallest|slowest|bottom|poorest|weakest|kam)\b|سب سے کم/;

const DIVISIONS: Array<[string, RegExp]> = [
  ['DIV-002-CCD', /(?<![\w-])(?:control\s+cables?|ccd|div-?(?:002-?)?ccd|cable\s+(?:division|side))(?![\w-])|کنٹرول\s*کیبل/], ['DIV-001-SPI', /(?<![\w-])(?:spoke\s+(?:division|div|side|industry)|spi|div-?(?:001-?)?spi)(?![\w-])|سپوک\s*ڈویژن/],
  ['DIV-003-NB', /(?<![\w-])nb(?:\s+(?:division|div))?(?![\w-])/], ['DIV-004-MDE51', /(?<![\w-])(?:mde-?51|e-?51(?:\s+division)?|main\s+division)(?![\w-])/], ['DIV-005-WRD', /(?<![\w-])(?:wrd|wire\s+rod\s+(?:division|div))(?![\w-])/],
];
const DIVISION_OF: Partial<Record<DivisionKey, string>> = { CCD: 'DIV-002-CCD', SPI: 'DIV-001-SPI', WRD: 'DIV-005-WRD' };

const DOCUMENTS: Array<[RegExp, ToolName]> = [
  [/^(?:soc|so)\b/, 'sales_orders'], [/^po\b/, 'purchase_orders'], [/^(?:pr|rfq)\b/, 'requisitions_rfqs'], [/^(?:dn|dc|gp|do|sd)\b/, 'dispatches'], [/^jc\b/, 'job_cards'],
];
const DOCUMENT = /(?<![\w-])((?:soc|so|po|pr|rfq|dn|dc|gp|do|sd|jc)-(?:[a-z]{2,4}-)?\d[\w-]*)|(?<![\w-])(soc|po|pr|rfq|jc|dn|gp)\s*(?:no\.?|number|#)?\s*(\d{3,})(?![\w-])/;

/** `limit` words, connectors and Roman Urdu particles that carry no filter. */
const STOP = new Set(normalizeDepartmentText('a an the is are was were be been do does did done has have had having of in on at to for from by with and or not no any all me my we us our you your i it its their them they this that these those there here '
  + 'what whats which who whom whose when where why how much many show list give tell get find check see display need want please kindly can could would will shall should may might must just only also so if then than as '
  + 'report reports summary details detail data info information status position figure figures number numbers total totals grand sum count quantity qty amount value value wise per each every now current currently live latest recent recently '
  + 'present older than about same again still yet already up down out over under across between during within around new pending open overdue late delayed closed completed complete remaining balance balances today day days week weeks month months year date dates time hours hour '
  + 'highest top best most maximum max largest biggest greatest lowest least worst minimum min smallest slowest bottom good bad well better high low more less compare compared versus vs against comparison between trend analysis analyze analyse '
  + 'department departments dept section sections stage stages machine machines shift shifts operator operators item items product products material materials customer customers supplier suppliers vendor vendors warehouse warehouses store stores godown division divisions company order orders reason reasons cause causes main '
  + 'made make manufacture manufactured perform performance performing running run work worked working level levels due expected arriving arrival arrive coming come received receive receipt stopped lost loss '
  + 'pakistan wire industries pwi erp ai assistant analyst ok okay yes hi hello hey salam sir bhai ji first second third left available use used usage '
  + 'pkr usd cny kg kgs grs gross pcs pieces meters metres meter '
  + 'one ones something anything thanks thank great perfect nice shukriya update updates money carton cartons ctn coil coils goods owe owes there\'s let lets us rows row more '
  + 'ka ki ke ko se mein main par pe hai hain tha thi the hua hui kya kitna kitni kitne kon kaun konsa konsi batao bataen bataein dikhao dikhaen dikhaein do karo aur ya sab ab tak kab kahan kaise raha rahi rahe gaya gayi liye wala wali wale abhi '
  + 'کی کا کے کو سے میں پر ہے ہیں تھا تھی کیا کتنا کتنی کتنے کون بتاؤ بتائیں دکھاؤ دکھائیں دو مجھے ہمیں ہمارا ہماری اور یا سب کل ہوا ہوئی رہا رہی').split(' '));

/** Item and machine codes, set aside first so that "SPI-FG-SPK-010" is not read as a division. */
const CODE = /(?<![\w-])(?!(?:div|mde|e|top|last|first)-)[a-z][a-z0-9]*(?:-[a-z0-9]+)*-?\d[a-z0-9]*(?:-[a-z0-9]+)*(?![\w-])/g;

const REFERS = /\b(?:its|it|that|those|these|them|they|their|same|there|this one|that one|iska|iski|uska|uski|inka|unka)\b|\b(?:what|how)\s+about\b|\band\s+(?:what|for|the|its)\b|^(?:and|also|now|then|but|only|aur)\b|اس\s*(?:کی|کا|کے)|ان\s*(?:کی|کا|کے)/;
const WRITE = /^(?:(?:please|kindly|can you|could you|would you|will you|i want you to|i want to|i need to|help me|let's|go and|now)\s+)*(?:create|add|delete|remove|update|change|edit|modify|approve|reject|cancel|post|insert|drop|truncate|raise|close|reverse|void|adjust|transfer|receive|assign|set|reset|submit|book|record|enter|import|upload)\b(?!\s+(?:me|us)\b)(?=.*\b(?:p\.?o\.?s?|prs?|rfqs?|socs?|orders?|requisitions?|quotations?|invoices?|entr(?:y|ies)|stock|job\s?cards?|customers?|suppliers?|items?|gate\s?pass(?:es)?|grns?|quantit(?:y|ies)|prices?|rates?|salar(?:y|ies)|users?|deliver(?:y|ies)|targets?|levels?|records?|tables?|rows?|vouchers?|journals?|employees?|passwords?|permissions?|roles?)\b)/;
/** "Import orders overdue" and "reject quantity by item" name a figure; a command names what it acts on ("reject PO-12", "receive the order"). */
const FIGURE = /^(?:import|reject|record|receive|transfer)\s+(?!(?:an?|the|this|that|these|those|my|our|new|all|\d+|(?:po|pr|rfq|soc|so|grn|dn|jc)[\s-]*\d\S*)\b)(?!stock\b.*\bto\b)/;
const PRESENTING = /^(?:\w+\s+){0,3}(?:create|add|make|set)\s+(?:me\s+)?(?:a|an|the)?\s*(?:\w+\s+){0,2}(?:report|summary|list|chart|overview|comparison|table of)\b/;

export function readQuestion(question: string, today: string): Reading {
  const original = normalizeDepartmentText(question).slice(0, 800);
  const empty: Reading = { kind: 'data', tools: [], weak: false, slots: {}, leftover: [], ignored: [], refers: false, widens: false };
  if (WRITE.test(original) && !PRESENTING.test(original) && !FIGURE.test(original)) return { ...empty, kind: 'write' };

  const slots: Slots = {};
  const doc = DOCUMENT.exec(original);
  const documentTool = doc ? DOCUMENTS.find(([re]) => re.test(doc[1] ?? doc[2]))?.[1] : undefined;
  if (doc) slots.document = (doc[1] ?? doc[3]).toUpperCase();
  let text = doc ? original.replace(doc[0], ' ') : original;

  const codes = (text.match(CODE) ?? []).filter((c) => c.includes('-'));
  for (const code of codes) text = text.replace(code, ' ');

  const dates = matchPeriods(text, today);
  text = dates.rest;
  const compare = dates.periods.length > 1 ? dates.periods.slice(0, 3) : undefined;
  if (dates.periods.length) {
    slots.from = dates.periods[0].from;
    slots.to = dates.periods[0].to;
    slots.periodLabel = dates.periods[0].label;
  }

  const limit = /\b(?:top|first|last|best|worst|bottom|highest|lowest)\s+(\d{1,2})\b|\b(\d{1,2})\s+(?:top|highest|lowest|best|worst|biggest)\b/.exec(text);
  if (limit) {
    slots.limit = Math.min(50, Math.max(1, Number(limit[1] ?? limit[2])));
    text = text.replace(limit[1] ?? limit[2], ' ');
  }
  const ignored = [...dates.unread];
  text = text.replace(/\b(over|more than|older than|above|for)?\s*(\d{1,3})\s*(?:days?|months?)\b/g, (words, limit?: string, n?: string) => {
    // Idle stock is counted dead after 90 days, so that limit is the one in use.
    if (limit && !(n === '90' && /\b(?:dead|idle|old|older|stocks?|aging|ageing)\b/.test(original))) ignored.push(words.trim());
    return ' ';
  });
  // "minimum level" and "dead stock" use these words without ranking anything.
  if (LOW.test(text.replace(/\bmin(?:imum)?\s+(?:stock|level)\w*/g, ' ').replace(/\bkam\s+stock\b/g, ' '))) slots.sort = 'lowest';
  else if (HIGH.test(text)) slots.sort = 'highest';

  for (const [key, w] of GROUP_WORDS) {
    if (new RegExp(`\\b(?:by|per|each|every|which|what|whose)\\s+(?:the\\s+)?(?:${w})\\b|\\b(?:${w})[\\s-]?wise\\b|\\b(?:highest|lowest|top|best|worst|most|least)\\s+(?:\\w+\\s+){0,2}(?:${w})\\b`).test(text)) {
      slots.groupBy = key;
      break;
    }
  }
  if (!slots.groupBy && /\bdaily\b|\bday\s?wise\b|\btrend\b/.test(text)) slots.groupBy = 'date';
  if (!slots.groupBy && /\bmonthly\b/.test(text)) slots.groupBy = 'month';
  if (!slots.groupBy && /\bwho\b/.test(text) && slots.sort) slots.groupBy = 'operator';

  if (/\breject\w*|\bscraps?\b|\bwast(?:e|age)\b|\bdefects?\b|ریجیکشن|سکریپ/.test(text)) slots.metric = 'rejection';
  else if (/\bachiev\w*|\befficien\w*|\btargets?\b|ٹارگٹ/.test(text)) slots.metric = 'achievement';
  else if (/\brunning\s+hours?\b/.test(text)) slots.metric = 'hours';
  else if (/\b(?:value|worth|amounts?|rupees|rs|pkr|usd|cny|price)\b/.test(text)) slots.metric = 'value';

  if (/\bover\s?due\b|\blate\b|\bdelayed\b|\bpast\s+(?:the\s+)?(?:due|delivery)\b|\bbehind\b/.test(text)) slots.status = 'overdue';
  else if (/\b(?:open|pending|incomplete|remaining|outstanding|waiting|undelivered)\b/.test(text)) slots.status = 'open';
  else if (/\b(?:closed|completed|finished\s+orders)\b/.test(text)) slots.status = 'closed';
  else if (/\ball\s+(?:the\s+|our\s+)?(?:\w+\s+)?(?:orders|pos|socs|requisitions|prs|rfqs|job\s?cards)\b/.test(text)) slots.status = 'all';

  // The division is read before the department matcher, which takes "spoke" for a department.
  for (const [code, re] of DIVISIONS) {
    if (!re.test(text)) continue;
    slots.division = code;
    text = text.replace(re, ' ');
    break;
  }
  const match = matchDepartments(text);
  if (match?.keys.length) {
    slots.departments = match.keys;
    if (!match.crossDivision && match.division && !slots.division) slots.division = DIVISION_OF[match.division];
  } else if (match?.division && !slots.division) slots.division = DIVISION_OF[match.division];

  const liner = /\b(?:pe\s+)?liners?\b|\bnipples?\b|لا[ئی]نر|نپل/.exec(text);
  const tools: ToolName[] = [];
  const planning = liner && !slots.departments?.some((d) => d.startsWith('nipple'))
    && !/\b(?:produc\w+|output|plating|dispatch\w*|sold|sales?|customers?|warehouses?|movements?|reject\w*|issued|deliver\w+)\b/.test(text);
  if (planning) {
    tools.push('import_reorder');
    slots.item = /nipple|نپل/.test(liner![0]) ? 'Nipple' : 'PE Liner';
    if (/liner/.test(text) && /nipple/.test(text)) delete slots.item;
    text = text.replace(/\b(?:pe\s+)?liners?\b|\bnipples?\b|لا[ئی]نر|نپل/g, ' ').replace(/\b(?:re-?)?orders?\b|\bstocks?\b|\blead[\s-]?time\b|\bneeds?\b|\bimports?\b|\beta\b|\bcover\b|\bplanning\b|\bbuy\b|\blow\b/g, ' ');
  } else if (/\bimport\s+(?:planning|demand|re-?order|needs?|status)\b|\blead[\s-]?times?\b/.test(text)) {
    tools.push('import_reorder');
    text = text.replace(/\bimport\s+(?:planning|demand|re-?order|needs?|status)\b|\blead[\s-]?times?\b/g, ' ');
  }
  const place = new Map<ToolName, number>();
  for (const [name, re, extra] of STRONG) {
    const hit = re.exec(text);
    if (!hit) continue;
    text = text.replace(new RegExp(re.source, 'g'), ' ');
    if (extra) Object.assign(slots, extra);
    if (/^raw\s|^finished\s/.test(hit[0])) slots.item = /^raw/.test(hit[0]) ? 'raw material' : 'finished goods';
    if (/chemical|کیمیکل/.test(hit[0])) slots.item = 'chemical';
    if (!tools.includes(name)) tools.push(name);
    place.set(name, original.indexOf(hit[0].trim()));
  }
  // Answered in the order asked.
  tools.sort((a, b) => (place.get(a) ?? -1) - (place.get(b) ?? -1));
  // "Top customers by dispatched value" ranks customers; it does not also ask for the delivery list.
  const covers: Array<[ToolName, ToolName[]]> = [
    ['business_overview', ['production_summary', 'dispatches', 'finance_summary']], ['top_customers', ['dispatches', 'sales_orders']], ['dispatch_readiness', ['sales_orders', 'dispatches', 'stock_levels']],
    ['purchase_orders', ['suppliers']], ['payables', ['suppliers']], ['overtime_manhours', ['hr_summary']], ['store_issues', ['stock_levels']], ['stock_movements', ['stock_levels']], ['low_stock', ['stock_levels']], ['dead_stock', ['stock_levels']],
    ['sales_orders', ['dispatches']], ['import_reorder', ['purchase_orders', 'low_stock', 'stock_levels', 'suppliers']], ['customer_balances', ['dispatches', 'finance_summary']], ['job_cards', ['downtime_reasons']],
  ];
  // Two topics joined by "and" are two questions; otherwise the more specific one wins.
  const joined = /\b(?:and|aur|plus|as well as)\b|&|,|اور/.test(original);
  const kept = tools.filter((t) => !covers.some(([main, minor]) => tools.includes(main) && minor.includes(t)
    && !(joined && [['sales_orders', 'dispatches'], ['job_cards', 'downtime_reasons']].some(([a, b]) => main === a && t === b))));
  if (slots.item === 'raw material' || slots.item === 'finished goods') if (!kept.some((t) => t === 'stock_levels')) delete slots.item;

  let chosen = kept;
  let weak = false;
  if (!chosen.length && documentTool) chosen = [documentTool];
  if (!chosen.length && slots.departments) { chosen = ['production_summary']; weak = true; }
  if (!chosen.length) {
    const hit = WEAK.find(([, re]) => re.test(text));
    if (hit) { chosen = [hit[0]]; weak = true; }
  }
  // Orders are listed by the day they were placed, so "due this week" must not filter on that day.
  if (/\bdue\b|\bexpected\b|\barriv\w+\b/.test(original) && !/\bover\s?due\b/.test(original) && chosen.some((t) => t === 'sales_orders' || t === 'purchase_orders') && slots.from) {
    delete slots.from;
    delete slots.to;
    delete slots.periodLabel;
    slots.status ??= 'open';
  }

  const named = departmentWords(text, slots.departments);
  const leftover = [...codes, ...named.replace(/[^\p{L}\p{N}./*×"-]+/gu, ' ').split(/\s+/).map((w) => w.replace(/^[./-]+|[./-]+$/g, ''))
    .filter((w) => w && !STOP.has(w) && !STOP.has(w.replace(/'?s$/, '')) && (w.length > 1 || /\d/.test(w)))];

  const greeting = /^(?:hi+|hello|hey|salam|salaam|aoa|as+alam\w*(?:\s+\w*alai?kum)?|good\s+(?:morning|afternoon|evening)|السلام|سلام)/.test(original);
  if (!chosen.length && !leftover.length && !slots.from && !slots.sort && !slots.groupBy && !slots.division) {
    if (/\b(?:thanks?|thank\s+you|shukriya|great|perfect|nice)\b|شکریہ/.test(original)) return { ...empty, kind: 'thanks' };
    if (greeting) return { ...empty, kind: 'greeting' };
    if (/\bhelp\b|\bwhat\s+can\s+you\b|\bwho\s+are\s+you\b|\bkya\s+kar\b|\bhow\s+do\s+(?:you|i)\b|\bcan\s+i\s+ask\b/.test(original)) return { ...empty, kind: 'help' };
  }
  return {
    ignored, kind: 'data', tools: chosen.slice(0, 3), weak, slots, compare, leftover,
    refers: REFERS.test(original), widens: asksForAllDepartments(original) || /\b(?:overall|whole|entire|all\s+(?:divisions|machines|items|customers|suppliers))\b/.test(original),
  };
}

/** Takes the department names out of the text once they are understood. */
function departmentWords(text: string, keys?: string[]): string {
  if (!keys?.length) return text;
  return text.split(/\s+/).filter((word) => {
    const m = matchDepartments(`${word} department`);
    return !m?.keys.length && !/^(?:packing|plating|heading|threading|coating|cutting)$/.test(word);
  }).join(' ');
}

export interface PlanState { tools: ToolName[]; slots: Slots; compare?: Period[] }

const SCOPE: Array<keyof Slots> = ['division', 'departments', 'machine', 'item', 'customer', 'supplier', 'warehouse'];
const PERIOD: Array<keyof Slots> = ['from', 'to', 'periodLabel'];

/** Joins a question to the one before it, or leaves it alone when it stands by itself. */
export function continuePlan(previous: PlanState | null, now: Reading): PlanState {
  const own = SCOPE.some((k) => now.slots[k] !== undefined) || Boolean(now.slots.document);
  const alone: PlanState = { tools: now.tools, slots: now.slots, compare: now.compare };
  if (!previous || now.widens) return now.tools.length || !previous ? alone : { ...alone, tools: previous.tools, slots: { ...pick(previous.slots, [...PERIOD, 'metric']), ...now.slots } };

  const prior = previous.tools[0];
  const keepTool = !now.tools.length || (now.weak && canAnswer(prior, now));
  const tools = keepTool ? previous.tools : now.tools;
  const related = now.tools.length > 0 && sameFamily(prior, now.tools[0]) && prior !== 'business_overview' && !own && !now.slots.from && PRODUCTION_FAMILY.includes(prior);
  if (!keepTool && !now.refers && !related) return alone;

  const inherited: Slots = pick(previous.slots, [...PERIOD, ...SCOPE, 'document', 'status', ...(keepTool ? ['metric', 'groupBy'] as Array<keyof Slots> : [])]);
  // A new department, machine or division replaces the earlier place as a whole.
  if (now.slots.departments || now.slots.machine || now.slots.division) for (const k of ['departments', 'machine', 'division'] as const) if (!(k === 'departments' && now.slots.machine && !now.slots.departments)) delete inherited[k];
  if (now.slots.from) for (const k of PERIOD) delete inherited[k];
  if (now.slots.document || now.slots.customer || now.slots.item || now.slots.supplier) delete inherited.document;
  // "Which was lowest?" after a day-by-day list asks about machines; after a machine list it stays with machines.
  if (now.slots.sort && !now.slots.groupBy && ['date', 'month', 'department'].includes(inherited.groupBy ?? '')) delete inherited.groupBy;
  if (now.slots.groupBy === 'machine') delete inherited.machine;
  if (now.slots.groupBy === 'department') { delete inherited.departments; delete inherited.machine; }
  if (now.slots.metric) delete inherited.groupBy;
  return { tools, slots: { ...inherited, ...now.slots }, compare: now.compare };
}

function pick(slots: Slots, keys: Array<keyof Slots>): Slots {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (slots[k] !== undefined) out[k] = slots[k];
  return out as Slots;
}

/** "Which machine was lowest?" stays with the downtime answer above it, but "which customers?" does not. */
function canAnswer(tool: ToolName, now: Reading): boolean {
  const uses = TOOL_SLOTS[tool];
  if (now.slots.departments && !uses.includes('departments')) return false;
  if (now.tools[0] === tool) return true;
  return PRODUCTION_FAMILY.includes(now.tools[0]) ? uses.includes('departments') || uses.includes('machine')
    : now.tools[0] === 'stock_levels' ? uses.includes('item') && !now.refers
      : now.tools[0] === 'top_customers' || now.tools[0] === 'sales_orders' ? ['sales_orders', 'dispatches', 'dispatch_readiness', 'customer_balances'].includes(tool) : false;
}
