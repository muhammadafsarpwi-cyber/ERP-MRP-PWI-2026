import { canonicalizeDivisionCode } from './nlQueryParser';
import { NormalizedReportResult, QueryIntent } from './types';

/**
 * Concise answers for the offline report engine.
 *
 * Live answers get their mode from the backend (utils/answer-mode.util.ts).
 * These wording rules mirror it, so both engines treat a question the same way.
 */

const BRIEF_RE =
  /\b(in short|short answer|briefly|in brief|one[\s-]line|(?:no|without|not in) details?)\b|مختصر|بغیر تفصیل/i;

const DETAIL_RE =
  /\b(details?|detailed|breakdowns?|break\s+down|lists?|reports?|ledger|tabular|charts?|graphs?)\b|\b(long\s+(answer|version|form)|in\s+long)\b|\b(show|give|display)\s+(me\s+)?all\b|\b\w+[\s-]wise\b|\b(item|machine|department|division|shift|day|date|customer|operator)wise\b|\bby\s+(item|product|machine|department|division|shift|day|date|month|customer|supplier|operator|warehouse|stage)s?\b|\btafs(ee|i)l|تفصیل|لسٹ|فہرست|رپورٹ|بریک\s*ڈاؤن|وائز(?!ر)|چارٹ|گراف/i;

const TOP_N_RE =
  /(?:top|best|highest|lowest|biggest|largest|first|last|latest|recent|ٹاپ|آخری|پہلے)[\s-]*(\d+|[۰-۹]+|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|دو|تین|چار|پانچ|دس|پندرہ|بیس)(?![\d۰-۹])(?!\s*(?:days?|weeks?|months?|quarters?|years?|hours?|minutes?|دن|ہفت|مہین|ماہ|سال|گھنٹ))/i;

export function wantsDetailedAnswer(question: string): boolean {
  if (BRIEF_RE.test(question)) return false;
  if (DETAIL_RE.test(question)) return true;
  const topN = TOP_N_RE.exec(question);
  return Boolean(topN && !/^(0*1|۱)$/.test(topN[1]));
}

const PLURAL_RE =
  /\b(customers|clients|items|products|machines|operators|suppliers|employees|workers)\b|کسٹمرز|گاہکوں|آئٹمز|مشینیں|آپریٹرز/i;

const SCOPE_FACT_RE = /^\**(?:Division Scope|Department Scope|Unit of Measure|Active Operational Machines|Registered Machines)/i;

/**
 * The direct answer (at most 3 lines) taken from a finished offline report.
 * Returns '' when the report has no short form; the full report is shown then.
 */
export function conciseReportText(report: NormalizedReportResult, intent: QueryIntent, question: string): string {
  const lines = report.summaryText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  // The first line already names the division, department and period; the short answer needs the figures.
  const facts = lines
    .filter((line) => line.startsWith('•'))
    .map((line) => line.replace(/^•\s*/, ''))
    .filter((line) => !SCOPE_FACT_RE.test(line));
  if (facts.length === 0) return '';

  if (intent.dimension === 'customer' && !intent.specificCustomer && report.tableData?.rows?.length) {
    if (!intent.limit) return ''; // a customer listing has no single answer
    const division = canonicalizeDivisionCode(report.divisionScope);
    return report.tableData.rows
      .slice(0, PLURAL_RE.test(question) ? 3 : 1)
      .map((row: any) => {
        // Across divisions the offline engine mixes GRS and M, so no single figure is correct.
        if (division !== 'DIV-SPD' && division !== 'DIV-CCD') {
          return `${row.rank} **${row.customer}** (select a division for the dispatched quantity)`;
        }
        const unit = division === 'DIV-CCD' ? 'M' : 'GRS';
        const quantity = Number(row.dispatchedGross).toLocaleString('en-US', { maximumFractionDigits: 2 });
        return `${row.rank} **${row.customer}**: **${quantity} ${unit}** dispatched (${report.periodLabel})`;
      })
      .join('\n');
  }

  // Rankings list the winner first; other reports open with a title and its totals.
  if (intent.limit) return facts.slice(0, PLURAL_RE.test(question) ? 3 : 1).join('\n');
  return [lines[0].startsWith('•') ? '' : lines[0], ...facts.slice(0, 2)].filter(Boolean).join('\n');
}
