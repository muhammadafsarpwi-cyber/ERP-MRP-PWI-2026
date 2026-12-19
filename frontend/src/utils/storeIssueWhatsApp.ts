import dayjs from 'dayjs';
import {
  WHATSAPP_CREDIT_LINE_RE,
  buildWhatsAppShareUrl,
  getCompanyName,
  renderWhatsAppTemplate,
  resolveWhatsAppTemplate,
} from './whatsappTemplateRenderer';
import { equivalentMeters, joinPurposeRemarks, returnQuantities } from './storeIssueExport';

export interface StoreIssueWhatsAppLineInput {
  itemCode?: string;
  itemName?: string;
  quantity: number;
  weightPerMeter?: number;
  uomCode?: string;
  oldReturnedScrapQty?: number | null;
  oldReturnedHoldingQty?: number | null;
  oldReturnedQty?: number | null;
  oldItemReturnedQty?: number;
  /** SCRAP (damaged) or HOLDING (reusable, stocked back into the store); unset reads as SCRAP. */
  oldItemReturnCondition?: 'SCRAP' | 'HOLDING' | string | null;
  lastIssuedSummary?: string;
  slotLabel?: string | null;
  /** Master-data whitelist plus a confirmed machine allocation. Missing means excluded. */
  toolTrackingEligible?: boolean;
  remainingStock?: number;
  remainingStockUom?: string;
  remarks?: string;
}

export interface StoreIssueWhatsAppInput {
  companyName?: string;
  sinNumber?: string;
  date?: string;
  divisionName?: string;
  sectionName?: string;
  machineName?: string;
  operatorName?: string;
  shiftInchargeName?: string;
  issuedByName?: string;
  purpose?: string;
  remarks?: string;
  lines: StoreIssueWhatsAppLineInput[];
}

function fmtNum(val: number | undefined | null): string {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num)
    ? num.toLocaleString('en-US')
    : Number(num.toFixed(2)).toLocaleString('en-US');
}

/**
 * Formats the part-on-machine history summary into up to 3 crisp, mobile-friendly lines:
 *   Last Issued: 16-Oct-2026 (SIN-20261016-65057 · 1 SET)
 *   Production Since Last Issue: 6,286.92 GRS (905,317 PCS)
 *   Total Issues on Machine: 1
 */
export function formatLastIssuedSummaryForWhatsApp(rawSummary?: string): string {
  const clean = String(rawSummary || '').trim();
  if (!clean) return 'First time issuing this part to this machine';
  if (/^First time issuing/i.test(clean)) return clean;

  // Split inline "Last Issued: ... · Production Since Last Issue: ... · Total Issues: ..." cleanly
  const normalized = clean
    .replace(/\s*[·|]\s*Production Since Last Issue:/i, '\nProduction Since Last Issue:')
    .replace(/\s*[·|]\s*Machine Production Since Then:/i, '\nProduction Since Last Issue:')
    .replace(/\s*[·|]\s*Total Issues(?:\s+on Machine)?:/i, '\nTotal Issues on Machine:');

  return normalized
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

/** "Old Returned (Holding): 1 SET" or "Old Returned (Scrap): 1 SET"; '' when nothing was returned. */
export function formatOldReturnedForWhatsApp(l: StoreIssueWhatsAppLineInput): string {
  const { oldReturnedScrapQty: scrap, oldReturnedHoldingQty: holding } = returnQuantities(l);
  const amount = (n: number) => `${fmtNum(n)} ${l.uomCode || ''}`.trimEnd();
  if (scrap && holding) return `Old Returned: ${amount(scrap)} Scrap · ${amount(holding)} Holding`;
  if (!scrap && !holding) return '';
  return `Old Returned (${holding ? 'Holding' : 'Scrap'}): ${amount(holding || scrap)}`;
}

/**
 * Saved SIN templates from before return conditions may say "Old Scrap Returned"
 * or use {old_scrap_returned}. Both now map to the condition-aware {old_returned}.
 */
export function normalizeLegacySinTemplate(template: string): string {
  return template
    .replace(/[*_]*Old\s+Scrap\s+Returned[*_]*\s*:?\s*[*_]*\s*\{old_scrap_returned\}/gi, '{old_returned}')
    .replace(/\{old_scrap_returned\}/gi, '{old_returned}')
    .replace(/Old\s+Scrap\s+Returned/gi, 'Old Returned');
}

/** Compact meter display for the register and sharing. Keep sub-meter quantities visible. */
export function formatSinMeters(quantity: number, unit?: string, weight?: number): string {
  const meters = equivalentMeters(quantity, unit, weight);
  if (meters == null) return '';
  return `${fmtNum(Math.abs(meters) < 1 ? meters : Math.round(meters))} M`;
}

function meterSuffix(quantity: number, unit?: string, weight?: number): string {
  const label = formatSinMeters(quantity, unit, weight);
  return label ? ` (${label})` : '';
}

export function buildStoreIssueWhatsAppReplacements(
  input: StoreIssueWhatsAppInput,
): Record<string, string> {
  const formattedDate = input.date ? dayjs(input.date).format('DD-MMM-YYYY') : dayjs().format('DD-MMM-YYYY');
  const receiverParts = [
    input.operatorName ? `Operator: ${input.operatorName}` : '',
    input.shiftInchargeName ? `Shift Incharge: ${input.shiftInchargeName}` : '',
  ].filter(Boolean);

  const lines = Array.isArray(input.lines) ? input.lines : [];

  const itemsText =
    lines.length > 0
      ? lines
          .map((l, idx) => {
            const label = [l.itemCode, l.itemName].filter(Boolean).join(' — ') || 'Store Item';
            const unit = l.uomCode?.trim().toUpperCase() || 'PCS';
            const ret = formatOldReturnedForWhatsApp(l);
            const retPart = ret ? ` | ${ret}` : '';
            const positions = (l.slotLabel || '').split(',').map(p => p.trim()).filter(Boolean);
            const badges = positions.length ? '\n   Position' + (positions.length > 1 ? 's' : '') + ': '
              + positions.map(p => '[' + p + ']').join(' ') : '';
            return `${idx + 1}. *${label}*\n   Qty Issued: ${fmtNum(l.quantity)} ${unit}${meterSuffix(l.quantity, unit, l.weightPerMeter)}${retPart}${badges}`;
          })
          .join('\n')
      : 'No items listed';

  const lastIssuedText =
    lines
      .map((l, idx) => {
        if (l.toolTrackingEligible !== true || !(l.quantity > 0)) return '';
        const formatted = formatLastIssuedSummaryForWhatsApp(l.lastIssuedSummary);
        if (lines.length > 1) {
          return `${idx + 1}. *${l.itemCode || l.itemName || 'Item'}*\n${formatted}`;
        }
        return formatted;
      })
      .filter(Boolean)
      .join('\n\n');

  const remainingStockText =
    lines.length > 0
      ? lines
          .map((l, idx) => {
            const codeLabel = [l.itemCode, l.itemName].filter(Boolean).join(' — ') || 'Item';
            const uom = l.remainingStockUom || l.uomCode || 'PCS';
            const rem = l.remainingStock !== undefined && l.remainingStock !== null ? fmtNum(l.remainingStock) : '—';
            const prefix = lines.length > 1 ? `${idx + 1}. ` : '';
            return `${prefix}${codeLabel}: ${rem} ${uom}${l.remainingStock == null ? '' : meterSuffix(l.remainingStock, uom, l.weightPerMeter)}`;
          })
          .join('\n')
      : '—';

  // Purpose and remarks without repeating a phrase ("New Setting" + "New Setting Part Change").
  const remarksCombined = joinPurposeRemarks(input.purpose, input.remarks);

  const oldReturnedLines = lines
    .map((l, idx) => {
      const ret = formatOldReturnedForWhatsApp(l);
      if (!ret) return '';
      return lines.length > 1 ? `${idx + 1}. ${l.itemCode || l.itemName || 'Item'} — ${ret}` : ret;
    })
    .filter(Boolean);

  return {
    company: input.companyName || getCompanyName(),
    sin_number: input.sinNumber || 'DRAFT',
    date: formattedDate,
    division: input.divisionName || '—',
    section: input.sectionName || '—',
    machine: input.machineName || 'General Allocation',
    receiver: receiverParts.join(' | ') || '—',
    issued_by: input.issuedByName || 'Store Incharge',
    items: itemsText,
    last_issued_summary: lastIssuedText,
    remaining_stock: remainingStockText,
    remarks: remarksCombined || '—',
    old_returned: oldReturnedLines.join('\n') || '—',
  };
}

export function buildStoreIssueWhatsAppMessage(input: StoreIssueWhatsAppInput): string {
  // Saved template (or the default), upgraded from legacy "Old Scrap Returned" wording first.
  const replacements = buildStoreIssueWhatsAppReplacements(input);
  let template = normalizeLegacySinTemplate(resolveWhatsAppTemplate('[SIN-ISSUE]'));
  if (!replacements.last_issued_summary) {
    // Remove the optional heading and its divider before rendering saved templates.
    template = template.replace(/\r\n?/g, '\n')
      .replace(/^(?:[ \t]*[━─—=-]{3,}[ \t]*\n)?[^\n{]*last issued\s*(?:&|and)\s*production output[^\n{]*\s*\{last_issued_summary\}[ \t]*\n?/gim, '')
      .replace(/^[ \t]*\{last_issued_summary\}[ \t]*\n?/gm, '');
  }
  return renderWhatsAppTemplate(template, replacements, false, {
    signature: WHATSAPP_CREDIT_LINE_RE.test(template),
  });
}

export function shareStoreIssueOnWhatsApp(
  input: StoreIssueWhatsAppInput,
  phone?: string,
): string {
  const text = buildStoreIssueWhatsAppMessage(input);
  if (!text) return '';
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
  } catch {
    // Ignore clipboard errors
  }
  if (typeof window !== 'undefined') {
    window.open(buildWhatsAppShareUrl(text, phone), '_blank', 'noopener,noreferrer');
  }
  return text;
}
