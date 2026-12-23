import { formatPkr } from './financeHelpers';

export function accountLabel(a: { accountName: string; accountCode: string }) {
  return `${a.accountName} · [${a.accountCode}]`;
}

export function divisionLabel(d: { name: string; divisionCode?: string | null; code?: string | null }) {
  const code = d.divisionCode || d.code;
  return code ? `${d.name} · [${code}]` : d.name;
}

export function companyFromProfile(): string {
  try {
    return JSON.parse(localStorage.getItem('erp_user') || '{}').defaultCompanyId || '';
  } catch {
    return '';
  }
}

type MoneyRow = { currency?: string; account?: { currency?: string } };
export function accountCurrency(row: MoneyRow) {
  const code = (row.account?.currency || row.currency || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : 'Unknown';
}

// Journal amounts are base PKR. Account currency is a grouping key, never an FX rate.
export function currencyTotals(rows: MoneyRow[], fields: string[]) {
  const groups = new Map<string, number[]>();
  for (const row of rows) {
    const code = accountCurrency(row);
    const amounts = groups.get(code) ?? fields.map(() => 0);
    fields.forEach((field, i) => {
      amounts[i] += Math.round(Number((row as Record<string, unknown>)[field] || 0) * 100);
    });
    groups.set(code, amounts);
  }
  return Array.from(groups, ([code, amounts]) => ({ code, values: amounts.map(v => v / 100) }));
}

export function currencyPairs(rows: MoneyRow[], fields: string[], labels: string[]) {
  return currencyTotals(rows, fields).map(({ code, values }) => ({
    label: code + ' accounts (base PKR)',
    value: values.map((v, i) => labels[i] + ' ' + formatPkr(v)).join(' · '),
  }));
}

export function financeTimestamp(date = new Date()) {
  return date.toLocaleString('en-GB', {
    timeZone: 'Asia/Karachi', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  }).replace(',', '').toUpperCase() + ' PKT';
}
