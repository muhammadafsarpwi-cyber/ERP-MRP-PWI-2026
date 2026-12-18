import type { QuickTool } from './quick-ask.queries';

export interface LookupPlan {
  tool: QuickTool;
  division?: string;
  item?: string;
  place?: string;
  customer?: string;
  pendingOnly?: boolean;
  from?: string;
  to?: string;
}

export function languageFor(question: string) {
  if (/\p{Script=Arabic}/u.test(question)) return 'ur';
  return /\b(ka|ki|ke|kitn[aiye]+|kya|hai[n]?|batao|dikhao|aaj|aj|mein|para|pada|maal|bataen)\b/i.test(question)
    ? 'roman' : 'en';
}

type Language = ReturnType<typeof languageFor>;

export function localText(lang: Language, en: string, roman: string, ur: string) {
  return lang === 'ur' ? ur : lang === 'roman' ? roman : en;
}

// Keep the item capture literal, including item codes and punctuation. Ambiguous
// requests go to the planner instead of silently dropping a warehouse filter.
export function localPlan(question: string, today: string): LookupPlan | undefined {
  const text = question.replace(/\s+/g, ' ').trim().replace(/[?.!؟۔]+$/, '');
  const stock = /\b(?:stock|inventory)\b|اسٹاک|سٹاک/i.test(text);
  // Preserve division words embedded in item codes, warehouse names and customer names.
  const divisionPattern = stock
    ? /\b(?:DIV-001-SPI|DIV-002-CCD|(?:SPI|CCD|spoke|control cable) division)\b/gi
    : /\b(?:DIV-001-SPI|DIV-002-CCD|SPI|CCD|spoke|control cable)(?: division)?\b/gi;
  const hints = text.match(divisionPattern) ?? [];
  if (hints.length > 1) return undefined;
  const hint = hints[0];
  const division = hint ? (/SPI|spoke/i.test(hint) ? 'DIV-001-SPI' : 'DIV-002-CCD') : undefined;
  const simple = text.replace(divisionPattern, '')
    .replace(/\s+/g, ' ').trim();

  if (stock) {
    const input = simple
      .replace(/^(?:please )?(?:check|show(?: me)?|what(?:'s| is)|how much|current|tell me)\s+/i, '')
      .replace(/^(?:the |current )+/i, '')
      .replace(/\s+(?:is available|is there)$/i, '')
      .replace(/\s+(?:by warehouse|per warehouse|warehouse[- ]wise|in (?:each|all) warehouses?)$/i, '')
      .replace(/^(?:warehouse[- ]wise|warehouse wise)\s+/i, '')
      .replace(/زنک انگوٹس?/g, 'Zinc Ingots');
    const parts = input.split(/\s+(?:at|in)\s+/i);
    const phrase = parts[0];
    const match = phrase.match(/^(?:stock|inventory)(?: level| balance)? (?:of |for )?(.+)$/i)
      ?? phrase.match(/^(.+?)(?: ka| ki| ke| کا| کی| کے)?(?: kitna| kitni| کتنا| کتنی)? (?:stock|inventory|اسٹاک|سٹاک)(?: level| balance)?(?: (?:para|pada|parha|available|baqi|hai|hain|kitna|kitni|batao|ہے|پڑا|کتنا|کتنی))*$/i);
    const item = match?.[1].trim();
    if (item && item.length <= 120 && parts.length <= 2 && !/\b(?:and|or|from|between|yesterday|last|today|stock)\b/i.test(item)) {
      return { tool: 'stock_level', division, item, place: parts[1] };
    }
  }

  const pending = simple.match(/^(?:which customers have |show |list )?(?:open|pending) (?:sales )?orders?(?: (?:for|of) (.+))?$/i);
  if (pending) {
    return { tool: 'sales_balance', division, pendingOnly: true, customer: pending[1] };
  }
  const issues = simple.match(/^(?:show |list )?(?:recent )?(?:store issues|sin)(?: (?:to|for) (.+))?$/i);
  if (issues) {
    return { tool: 'store_issues', division, place: issues[1] };
  }
  const monthly = simple.match(/^(?:show )?(?:monthly |this month['’]s )?chemical (?:usage|consumption)(?: (?:for|in) (.+))?$/i);
  if (monthly) return { tool: 'chemical_usage', division, place: monthly[1] };

  const dates = simple.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  const range = simple.replace(/\s+from \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}$/i, '');
  const production = range.match(/^(?:show )?(?:today['’]s |daily |aaj ki )?(?:(flattening|spiral|pvc|packing|plating|straightener|swagging|cutting & packing) )?(?:production|output)(?: output| summary)?(?: by stage| today)?$/i);
  if (production) return { tool: 'production', division, place: production[1], from: dates[0] || today, to: dates[1] || today };
  const sales = simple.match(/^(?:show |list )?(overdue invoices|dispatches|dispatched quantities|sales balance)(?: (?:for|of) (.+))?$/i);
  if (sales) return {
    tool: /^overdue/i.test(sales[1]) ? 'overdue_invoices' : /^sales/i.test(sales[1]) ? 'sales_balance' : 'dispatch',
    division, customer: sales[2],
  };
  return undefined;
}

type Row = Record<string, unknown>;
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function localAnswer(lang: Language, plan: LookupPlan, rows: Row[]): string {
  const t = (en: string, roman: string, ur: string) => localText(lang, en, roman, ur);
  if (!rows.length) {
    const filter = [plan.item, plan.place, plan.customer, plan.division].filter(Boolean).join(' · ');
    return [filter, t('No matching records in your divisions.', 'Aap ke divisions mein koi record nahi mila.',
      'آپ کے ڈویژنز میں کوئی متعلقہ ریکارڈ نہیں ملا۔')].filter(Boolean).join('\n');
  }

  return rows.map(r => {
    const qty = (value: unknown) => value == null ? '—' : number.format(Number(value)) + ' ' + (r.unit ?? r.currency ?? '');
    const item = [r.item, r.item_code].filter(Boolean).join(' · ');
    const location = [r.division, r.warehouse].filter(Boolean).join(' · ');
    switch (plan.tool) {
      case 'stock_level':
        return [item, location, t('On hand', 'Maujood stock', 'موجود اسٹاک') + ' ' + qty(r.on_hand)
          + ' · ' + t('Available', 'Dastiyab', 'دستیاب') + ' ' + qty(r.available)].join('\n');
      case 'production':
        return [location, r.stage, qty(r.output)].join(' · ');
      case 'sales_balance':
      case 'dispatch':
        return [r.customer, location, item, t('Dispatched', 'Bheja gaya', 'روانہ') + ' ' + qty(r.dispatched),
          r.pending == null ? null : t('Pending', 'Baqi', 'باقی') + ' ' + qty(r.pending)].filter(Boolean).join(' · ');
      case 'overdue_invoices':
        return [r.customer_name, location, r.invoice_no, r.due_date, qty(r.outstanding_balance)].join(' · ');
      case 'store_issues':
        return [r.issue_date, r.issue_number, location, r.store_name, r.department, item, qty(r.quantity)].filter(Boolean).join(' · ');
      case 'chemical_usage':
        return [r.month, location, r.department, item, r.consumed == null
          ? t('Issued', 'Jaari', 'جاری') + ' ' + qty(r.issued)
          : t('Consumed', 'Istemaal', 'استعمال') + ' ' + qty(r.consumed)].filter(Boolean).join(' · ');
    }
  }).join('\n\n');
}
