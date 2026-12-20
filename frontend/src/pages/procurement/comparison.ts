export interface Item {
  itemId: string;
  itemCode: string;
  itemName: string;
  uomId: string;
  uom: string;
  quantity: number;
}

export interface Bid {
  updatedAt: string;
  id: string;
  code: string;
  supplier: string;
  status: string;
  rfqStatus?: string;
  rfqCode?: string;
  poCode?: string;
  validUntil?: string;
  terms?: string;
  delivery?: string;
  days: number | null;
  discount: number;
  tax: number;
  amount: number;
  lines: (Item & { rate: number; discount: number; days: number | null })[];
}

export interface Statement {
  rfq: { code: string; title: string; lines: Item[] } | null;
  quotes: Bid[];
}

type Cell = { quantity: number; gross: number; total: number; rate: number; days: number | null; best: boolean };
export type MatrixRow = Omit<Item, 'quantity'> & {
  key: string; required?: number; cells: Record<string, Cell>;
};

export const fmt = (n: number) => n.toLocaleString('en-PK', { maximumFractionDigits: 2 });
export const lead = (days: number | null) => days == null ? 'Not specified' : days + (days === 1 ? ' day' : ' days');
const round = (n: number) => Math.round(n * 100) / 100;
const quantity = (n: number) => Number(n.toFixed(8));

export function compare({ rfq, quotes }: Statement) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
  const matrix = new Map<string, MatrixRow>();
  function rowFor(item: Item) {
    const key = item.itemId + ':' + item.uomId;
    if (!matrix.has(key)) matrix.set(key, { ...item, key, cells: {} });
    return matrix.get(key)!;
  }
  for (const line of rfq?.lines || []) {
    const row = rowFor(line);
    row.required = quantity((row.required || 0) + line.quantity);
  }
  const packages = quotes.map(bid => {
    let subtotal = 0;
    for (const line of bid.lines) {
      const cells = rowFor(line).cells;
      const cell = cells[bid.id] ||= { quantity: 0, gross: 0, total: 0, rate: 0, days: null, best: false };
      const gross = line.quantity * line.rate;
      const net = round(gross * (1 - line.discount / 100));
      cell.quantity = quantity(cell.quantity + line.quantity);
      cell.gross += gross;
      cell.rate = cell.quantity ? cell.gross / cell.quantity : line.rate;
      cell.total += net;
      if (line.days != null) cell.days = Math.max(cell.days ?? 0, line.days);
      subtotal += net;
    }
    // Mirror draft PO rounding at the line, header discount and tax boundaries.
    const discounted = subtotal - round(subtotal * (bid.discount / 100));
    const total = round(discounted + round(discounted * (bid.tax / 100)));
    const expired = !!bid.validUntil && bid.validUntil < today;
    const eligible = !expired && ['SELECTED', 'RECEIVED', 'EVALUATED'].includes(bid.status)
      && !['CANCELLED', 'CLOSED'].includes(bid.rfqStatus || '')
      && (bid.rfqStatus !== 'AWARDED' || bid.status === 'SELECTED')
      && bid.lines.length > 0 && bid.lines.every(l => l.quantity > 0 && l.rate >= 0);
    return { bid, total, eligible, expired };
  });
  const rows = Array.from(matrix.values()).sort((a,b) => a.itemCode?.localeCompare(b.itemCode, 'en', { numeric: true }));
  for (const row of rows) {
    const offered = packages.filter(p => p.eligible).map(p => row.cells[p.bid.id]).filter(Boolean);
    const quantities = new Set((offered.length ? offered : Object.values(row.cells)).map(c => c.quantity));
    if (row.required == null && quantities.size === 1) row.required = Array.from(quantities)[0];
    const lowest = Math.min(...offered.map(c => c.rate));
    for (const cell of offered) cell.best = Math.abs(cell.rate - lowest) < 1e-8;
  }
  const columns = packages.map(p => ({
    ...p, quoted: round(p.bid.amount), complete: rows.length > 0 && rows.every(r => r.required != null && r.cells[p.bid.id]?.quantity === r.required),
  }));
  const totals = columns.filter(c => c.complete && c.eligible).map(c => round(c.bid.amount));
  const lowest = Math.min(...totals);
  const savings = totals.length > 1 ? round(Math.max(...totals) - lowest) : null;
  return {
    title: rfq ? [rfq.code, rfq.title].filter(Boolean).join(' · ') : 'Selected quotations',
    rows, columns, lowest, savings,
    summary: savings === null ? 'Savings require two eligible bids covering the same items and quantities.'
      : 'Quoted package savings · PKR ' + fmt(savings) + ' across ' + totals.length + ' comparable bids',
  };
}

export type Comparison = ReturnType<typeof compare>;
