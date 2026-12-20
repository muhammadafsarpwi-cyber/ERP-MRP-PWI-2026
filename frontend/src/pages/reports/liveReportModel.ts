import type { Period, RecordRow, SourceData } from './reportData';
import { reportRows, reportText as text } from './reportValues';

export const reportNames = {
  sales_overview: 'Sales Overview', sales_product: 'Product Sales', sales_customer: 'Customer Statement',
  sales_bill_profit: 'Bill-wise Profit', sales_party_pl: 'Party-wise P&L', sales_category: 'By Category',
  rec_aging: 'Customer Receivables & Aging', pay_aging: 'Supplier Payables', party_balances: 'Party Balance Summary',
  inv_stock: 'Stock Summary', inv_valuation: 'Stock Valuation', inv_movement: 'Stock Movement',
  fin_cash: 'Cash & Bank Summary', fin_vouchers: 'Expense & Voucher Register',
};
export type LiveId = keyof typeof reportNames;
type Cell = string | number | null;
export type LiveReport = {
  columns: string[]; rows: Cell[][]; note: string;
  metrics: Record<string, Cell>; chart?: [string, number][];
};

const n = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
const optional = (value: unknown) => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const sum = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((s, r) => s + pick(r), 0);
const date = (value: unknown) => {
  const raw = text(value);
  if (!raw || /^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' });
};
const itemCode = (r: RecordRow) => text(r.itemCode || r.item?.itemCode || r.itemId);
const itemName = (r: RecordRow) => text(r.item?.name || r.itemName || r.description);
const unit = (r: RecordRow) => {
  const code = text(r.uom?.code || r.uomCode || r.item?.baseUom?.code).toUpperCase();
  if (['PC','PIECE','PIECES'].includes(code)) return 'PCS';
  return code === 'GROSS' ? 'GRS' : code;
};
const store = (r: RecordRow) => text(r.warehouse?.name || r.warehouseName || r.warehouse?.warehouseCode || r.warehouseId);
const party = (r: RecordRow) => text(r.customer?.companyName || r.customerName || r.customer?.name || r.customerId);
// Receipts reference the master customer, while invoices can reference a sales customer.
const partyId = (r: RecordRow) => {
  const code = text(r.customerCode || r.customer?.customerCode || r.customer?.customer_code);
  return code ? 'code:' + code.toUpperCase() : text(r.customerId || r.customer?.id || party(r));
};
const issued = (r: RecordRow) => !['CANCELLED','CANCELED','VOID','DRAFT','REVERSED','ARCHIVED','REJECTED'].includes(text(r.status).toUpperCase());
const collected = (r: RecordRow) => text(r.status).toUpperCase() === 'POSTED' && text(r.clearanceStatus).toUpperCase() !== 'BOUNCED';
const pkr = (r: RecordRow) => !r.currency || text(r.currency).toUpperCase() === 'PKR';

function groups<T>(rows: T[], key: (row: T) => string) {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (!result.has(k)) result.set(k, []);
    result.get(k)!.push(row);
  }
  return Array.from(result.values());
}

export function customers(data: SourceData) {
  const map = new Map<string, string>();
  for (const r of [...(data.invoices ?? []).filter(issued), ...(data.receipts ?? []).filter(collected)]) {
    const code = text(r.customerCode || r.customer?.customerCode);
    if (partyId(r) && !map.has(partyId(r))) map.set(partyId(r), [party(r), code].filter(Boolean).join(' · '));
  }
  return Array.from(map, ([value, label]) => ({ value, label })).sort((a,b) => a.label.localeCompare(b.label));
}

function unitCost(row: RecordRow) {
  const cost = optional(row.unitCost ?? row.averageCost);
  if (cost != null) return cost;
  if (row.uomId && row.item?.baseUomId && row.uomId !== row.item.baseUomId) return null;
  return optional(row.item?.costPrice);
}

function saleLines(invoice: RecordRow) {
  const lines = reportRows(Array.isArray(invoice.lines) && invoice.lines.length ? invoice.lines : invoice.items);
  return lines.map(line => {
    const qty = n(line.quantity);
    const cost = unitCost(line);
    const revenue = line.lineTotal != null ? n(line.lineTotal) - n(line.taxAmount)
      : qty * n(line.unitPrice) - n(line.discountAmount);
    return { line, qty, revenue, cost: optional(line.totalCost) ?? (cost == null ? null : qty * cost) };
  });
}

export function buildReport(id: LiveId, data: SourceData, period: Period, customer: string): LiveReport {
  const { from, to } = period;
  const within = (d: string) => (!from || d >= from) && (!to || d <= to);
  const invoices = (data.invoices ?? []).filter(r => issued(r) && pkr(r) && within(date(r.invoiceDate)));
  const receipts = (data.receipts ?? []).filter(r => collected(r) && pkr(r) && within(date(r.receiptDate)));
  const categories = new Map(data.categories?.map(c => [text(c.id), text(c.name)]));
  const category = (r: RecordRow) => text(r.item?.category?.name || r.item?.categoryName || r.categoryName
    || categories.get(text(r.item?.categoryId)) || r.item?.categoryId || 'Uncategorized');

  if (id === 'sales_overview') {
    const billed = sum(invoices, r => n(r.totalAmount));
    return {
      columns: ['Invoice date', 'Invoice number', 'Customer', 'Billed', 'Allocated', 'Outstanding', 'Status'],
      rows: invoices.map(r => [date(r.invoiceDate), text(r.invoiceNo), party(r), n(r.totalAmount), n(r.paidAmount),
        optional(r.balance) ?? n(r.totalAmount) - n(r.paidAmount), text(r.status)]),
      metrics: { Invoices: invoices.length, 'Billed revenue': billed, Collections: sum(receipts, r => n(r.amount)),
        Customers: new Set(invoices.map(partyId)).size },
      chart: groups(invoices, partyId).map(g => [party(g[0]), sum(g, r => n(r.totalAmount))]),
      note: 'Billed by customer, including tax. Collections use posted receipts in the period and exclude bounced payments.',
    };
  }
  if (id === 'sales_customer') {
    const events = [
      ...(data.invoices ?? []).filter(issued).map(r => ({ r, day: date(r.invoiceDate), ref: text(r.invoiceNo), type: 'Invoice', debit: n(r.totalAmount), credit: 0 })),
      ...(data.receipts ?? []).filter(collected).map(r => ({ r, day: date(r.receiptDate), ref: text(r.receiptNumber), type: 'Receipt', debit: 0, credit: n(r.amount) })),
    ].filter(e => partyId(e.r) === customer && pkr(e.r) && (!to || e.day <= to))
      .sort((a,b) => a.day.localeCompare(b.day) || a.ref.localeCompare(b.ref));
    const opening = sum(events.filter(e => from && e.day < from), e => e.debit - e.credit);
    const current = events.filter(e => within(e.day));
    let balance = opening;
    const rows = current.map(e => {
      balance += e.debit - e.credit;
      return [e.day, e.ref, e.type, e.debit, e.credit, balance];
    });
    return { columns: ['Date', 'Reference', 'Document', 'Debit', 'Credit', 'Running balance'], rows,
      metrics: { Opening: opening, Debits: sum(current,e => e.debit), Credits: sum(current,e => e.credit), Closing: balance },
      note: 'Opening balance includes earlier invoices and posted receipts. Bounced receipts are excluded.' };
  }
  if (id === 'sales_product' || id === 'sales_category') {
    const byItem = id === 'sales_product';
    const lines = invoices.flatMap(saleLines);
    const totals = groups(lines, x => byItem ? JSON.stringify([itemCode(x.line), unit(x.line)]) : category(x.line))
      .map(g => ({ line: g[0].line, qty: sum(g,x => x.qty), net: sum(g,x => x.revenue),
        products: new Set(g.map(x => itemCode(x.line))).size, count: g.length })).sort((a,b) => b.net-a.net);
    return {
      columns: byItem ? ['Item code', 'Item name', 'Sold qty', 'UOM', 'Average rate', 'Net revenue']
        : ['Category', 'Products', 'Invoice lines', 'Net revenue'],
      rows: totals.map(x => byItem ? [itemCode(x.line), itemName(x.line), x.qty, unit(x.line), x.qty ? x.net / x.qty : null, x.net]
        : [category(x.line), x.products, x.count, x.net]),
      metrics: { [byItem ? 'Item and unit pairs' : 'Categories']: totals.length, 'Invoice lines': lines.length, 'Net revenue': sum(lines,x => x.revenue) },
      chart: totals.map(x => [byItem ? itemName(x.line) + ' · ' + unit(x.line) : category(x.line), x.net]),
      note: 'Net line revenue excludes sales tax. Quantities remain in the invoiced unit.',
    };
  }
  if (id === 'sales_bill_profit' || id === 'sales_party_pl') {
    const byParty = id === 'sales_party_pl';
    const bills = invoices.map(r => {
      const lines = saleLines(r);
      const cost = optional(r.totalCost) ?? (lines.length && lines.every(l => l.cost != null) ? sum(lines,l => l.cost!) : null);
      return { r, cost, net: n(r.totalAmount) - n(r.taxAmount) };
    });
    const directExpenses = new Map<string, number>();
    const partyKeys = new Map(invoices.map(r => [text(r.customerId || r.customer?.id), partyId(r)]));
    for (const j of data.journals ?? []) {
      if (j.status !== 'POSTED' || !within(date(j.entryDate))) continue;
      for (const l of reportRows(j.lines)) {
        if (text(l.partyType || j.partyType).toUpperCase() !== 'CUSTOMER' || !pkr(l.account ?? {})) continue;
        if (l.account?.accountType !== 'EXPENSE' || text(l.account?.accountCode) === '5000') continue;
        const partyReference = text(l.partyId || j.partyId);
        const key = partyKeys.get(partyReference) || partyReference;
        if (key) directExpenses.set(key, (directExpenses.get(key) ?? 0) + n(l.debit) - n(l.credit));
      }
    }
    const totals = groups(bills, b => byParty ? partyId(b.r) : text(b.r.id || b.r.invoiceNo)).map(g => {
      const r = g[0].r;
      const revenue = sum(g,b => b.net);
      const cost = g.every(b => b.cost != null) ? sum(g,b => b.cost!) : null;
      const expense = !byParty ? 0 : data.journals == null ? null : directExpenses.get(partyId(r)) ?? 0;
      const profit = cost == null || expense == null ? null : revenue - cost - expense;
      return { r, revenue, cost, expense, profit, count: g.length };
    }).sort((a,b) => (b.profit ?? -Infinity) - (a.profit ?? -Infinity));
    return { columns: byParty ? ['Customer','Invoices','Revenue','Cost','Direct expenses','Net profit','Margin %']
      : ['Invoice number','Customer','Revenue','Cost','Gross profit','Margin %'],
      rows: totals.map(t => [...(byParty ? [party(t.r),t.count] : [text(t.r.invoiceNo),party(t.r)]), t.revenue,t.cost,
        ...(byParty ? [t.expense] : []), t.profit,t.revenue && t.profit != null ? 100*t.profit/t.revenue : null]),
      metrics: { Invoices: bills.length, Revenue: sum(bills,b => b.net), 'Missing costs': bills.filter(b => b.cost == null).length },
      note: 'Estimated using recorded costs or current item cost in the same unit. Missing costs are left blank.' +
        (byParty ? ' Net profit deducts customer-linked expenses only. ' + (data.journals ? '' : 'Expense records unavailable.') : '') };
  }

  if (id === 'rec_aging' || id === 'pay_aging' || id === 'party_balances') {
    const groupsByParty = [
      ...groups(data.ar ?? [],r => text(r.customerId || r.customerCode || r.customerName)),
      ...groups(data.ap ?? [],r => text(r.supplierId || r.supplierCode || r.supplierName)),
    ];
    const balances = groupsByParty.map(g => {
      const r = g[0];
      const customer = !!(r.customerId || r.customerName);
      const balance = sum(g, x => customer ? n(x.netReceivable ?? x.outstanding) : n(x.totalLiability));
      return { customer, balance, row: [text(r.customerName || r.supplierName), text(r.customerCode || r.supplierCode),
        ...(id === 'party_balances' ? [customer ? 'Receivable' : 'Payable'] :
          [sum(g,x => n(customer ? x.unallocatedAdvance : x.unbilledGrnAmount))]),
        sum(g,x => n(x.current)), sum(g,x => n(x.days1to30)), sum(g,x => n(x.days31to60)),
        sum(g,x => n(x.days61to90)+n(x.days90plus)), balance] };
    });
    const ar = sum(balances.filter(b => b.customer), b => b.balance);
    const ap = sum(balances.filter(b => !b.customer), b => b.balance);
    return { columns: [id === 'rec_aging' ? 'Customer' : id === 'pay_aging' ? 'Supplier' : 'Party','Code',
        id === 'party_balances' ? 'Balance type' : id === 'rec_aging' ? 'Advances' : 'Unbilled GRN',
        'Current','1–30d','31–60d','60+d','Balance'],
      rows: balances.sort((a,b) => b.balance-a.balance).map(b => b.row),
      metrics: id === 'party_balances' ? { Receivables: ar, Payables: ap, 'Net position': ar-ap }
        : { Parties: balances.length, Balance: ar+ap, 'Overdue': sum(groupsByParty,g => sum(g,r => n(r.days1to30)+n(r.days31to60)+n(r.days61to90)+n(r.days90plus))) },
      note: 'Aging as of ' + (to || 'today') + '. The last bucket starts after day 60. Receivables are net of advances. Payables include unbilled receipts.' };
  }

  if (id === 'inv_stock' || id === 'inv_valuation') {
    const stock = (data.stock ?? []).map(r => {
      const qty = n(r.available);
      const min = optional(r.item?.minimumStockLevel ?? r.item?.reorderLevel);
      const cost = unitCost(r);
      return { r, qty, min, cost, value: cost == null ? null : cost*qty,
        status: qty <= 0 ? 'Out of stock' : min == null ? 'No minimum' : qty < min ? 'Low stock' : 'In stock' };
    });
    if (id === 'inv_stock') return {
      columns: ['Warehouse','Item code','Item name','Available stock','UOM','Min level','Status'],
      rows: stock.map(x => [store(x.r),itemCode(x.r),itemName(x.r),x.qty,unit(x.r),x.min,x.status]),
      metrics: { Warehouses: new Set(stock.map(x => store(x.r))).size, Items: new Set(stock.map(x => itemCode(x.r))).size,
        'Low stock': stock.filter(x => x.status === 'Low stock').length, 'Out of stock': stock.filter(x => x.qty <= 0).length },
      note: 'Current available balances after reservations. This snapshot is independent of the date period.' };
    const sorted = stock.sort((a,b) => store(a.r).localeCompare(store(b.r)) || category(a.r).localeCompare(category(b.r)));
    return { columns: ['Warehouse','Category','Item','Available qty','UOM','Unit cost','Stock value'],
      rows: sorted.map(x => [store(x.r),category(x.r),itemName(x.r),x.qty,unit(x.r),x.cost,x.value]),
      chart: groups(stock,x => JSON.stringify([store(x.r), category(x.r)])).map(g => [
        store(g[0].r) + ' · ' + category(g[0].r),sum(g,x => x.value ?? 0)]),
      metrics: { 'Valued lines': stock.filter(x => x.cost != null).length, 'Missing costs': stock.filter(x => x.cost == null).length,
        'Known stock value': sum(stock,x => x.value ?? 0) },
      note: 'Current available quantity × unit cost. Missing costs are excluded from valuation.' };
  }

  if (id === 'inv_movement') {
    const movements = (data.movements ?? []).filter(r => within(date(r.transactionDate)))
      .sort((a,b) => text(a.transactionDate).localeCompare(text(b.transactionDate)));
    return { columns: ['Date','Warehouse','Source','Reference','Item code','Item name','Inward','Outward','UOM'],
      rows: movements.map(r => [date(r.transactionDate),store(r),text(r.transactionType || r.referenceType).replace(/_/g,' '),
        text(r.referenceNumber || r.referenceId),itemCode(r),itemName(r),r.direction === 'IN' ? n(r.quantity) : null,
        r.direction === 'OUT' ? n(r.quantity) : null, unit(r)]),
      metrics: { Movements: movements.length, 'Inward entries': movements.filter(r => r.direction === 'IN').length,
        'Outward entries': movements.filter(r => r.direction === 'OUT').length },
      note: 'Stock ledger in transaction order. Quantities are shown in their recorded units.' };
  }

  const lines = (data.journals ?? []).flatMap(j => reportRows(j.lines).map(l => ({
    j, l, account: l.account, day: date(j.entryDate), debit: n(l.debit), credit: n(l.credit),
  }))).filter(x => pkr(x.account ?? {}) && x.j.status === 'POSTED' && (!to || x.day <= to));
  if (id === 'fin_cash') {
    const cash = lines.filter(x => x.account?.isBankCash || ['1000','1010','1011','1012','1020'].includes(x.account?.accountCode));
    const totals = groups(cash,x => text(x.l.accountId || x.account?.accountCode)).map(g => {
      const current = g.filter(x => within(x.day));
      const opening = sum(g.filter(x => from && x.day < from),x => x.debit-x.credit);
      const inflow = sum(current,x => x.debit), outflow = sum(current,x => x.credit);
      return { account: g[0].account, opening, inflow, outflow, closing: opening+inflow-outflow };
    });
    return { columns: ['Account code','Cash or bank account','Opening','Inflow','Outflow','Closing'],
      rows: totals.map(t => [text(t.account.accountCode),text(t.account.accountName),t.opening,t.inflow,t.outflow,t.closing]),
      metrics: { Opening: sum(totals,t => t.opening), Inflow: sum(totals,t => t.inflow), Outflow: sum(totals,t => t.outflow), Closing: sum(totals,t => t.closing) },
      note: 'Cash and bank accounts with posted activity through the selected end date.' };
  }
  const current = lines.filter(x => within(x.day)).sort((a,b) => a.day.localeCompare(b.day));
  const expense = (x: typeof current[number]) => x.account?.accountType === 'EXPENSE' ? x.debit-x.credit : 0;
  return { columns: ['Entry date','Voucher','Type','Account','Description','Debit','Credit','Expense'],
    rows: current.map(x => [x.day,text(x.j.journalNumber),text(x.j.voucherType || x.j.journalType).replace(/_/g,' '),
      text(x.account?.accountName),text(x.l.description || x.j.description),x.debit,x.credit,expense(x)]),
    metrics: { Vouchers: new Set(current.map(x => x.j.id)).size, Debits: sum(current,x => x.debit),
      Credits: sum(current,x => x.credit), 'Net expenses': sum(current,expense) },
    note: 'Posted journal lines. Net expenses include only expense accounts.' };
}
