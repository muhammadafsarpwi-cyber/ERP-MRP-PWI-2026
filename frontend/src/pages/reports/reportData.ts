import apiService from '../../services/api';
import { reportRows, reportText } from './reportValues';
import { rowDivision } from './reportDivisions';

export type RecordRow = Record<string, any>;
export type Period = { from: string; to: string };
export type SourceData = {
  invoices?: RecordRow[]; receipts?: RecordRow[]; categories?: RecordRow[];
  ar?: RecordRow[]; ap?: RecordRow[]; journals?: RecordRow[];
  stock?: RecordRow[]; movements?: RecordRow[];
};

export async function readPages(path: string, params: RecordRow, signal?: AbortSignal) {
  const rows: RecordRow[] = [];
  const seenPages = new Set<string>();
  let received = 0;
  for (let page = 1; ; page++) {
    if (signal?.aborted) throw new Error('Report cancelled');
    const res = await apiService.get<any>(path, { limit: 500, ...params, page }, { signal });
    const raw = res?.data?.data ?? res?.data ?? res;
    if (!Array.isArray(raw) || res?.success === false) throw new Error('Invalid report response');
    const batch = reportRows(raw);
    const id = reportText(batch[0]?.id);
    if (id && seenPages.has(id)) throw new Error('Repeated report page');
    if (id) seenPages.add(id);
    rows.push(...batch);
    const total = Number(res?.total ?? res?.data?.total ?? res?.pagination?.total);
    received += raw.length;
    if (!Number.isFinite(total) || received >= total) break;
    if (!raw.length) throw new Error('Incomplete report');
  }
  return rows;
}

export async function readReport(id: string, divisions: string[], period: Period, signal: AbortSignal): Promise<SourceData> {
  const { from, to } = period;
  const task = async (divisionId: string): Promise<SourceData> => {
    const scope = divisionId ? { divisionId } : {};
    const list = (path: string, params: RecordRow = {}) => readPages(path, { ...scope, ...params }, signal);
    const matches = (value: unknown) => !divisionId || reportText(value) === divisionId;
    if (id.startsWith('sales_')) {
      const [invoices, receipts] = await Promise.all([
        list('/sales/invoices'),
        id === 'sales_customer' || id === 'sales_overview' ? list('/sales/receipts', { toDate: to || undefined }) : [],
      ]);
      const journals = id === 'sales_party_pl'
        ? await list('/finance/journals', { status: 'POSTED', from: from || undefined, to: to || undefined })
          .then(rows => rows.map(j => ({ ...j, lines: reportRows(j.lines).filter(l => matches(rowDivision(l) || rowDivision(j))) })))
          .catch(() => undefined)
        : undefined;
      return {
        journals,
        invoices: invoices.filter(r => matches(r.salesOrder?.divisionId ?? rowDivision(r))),
        receipts: receipts.filter(r => matches(rowDivision(r))),
      };
    }
    if (id === 'inv_movement') {
      const movements = await list('/inventory/reports/ledger', { dateFrom: from || undefined, dateTo: to || undefined });
      return { movements: movements.filter(r => matches(rowDivision(r) || r.item?.divisionId || r.warehouse?.divisionId)) };
    }
    if (id.startsWith('inv_')) {
      const stock = await list('/inventory/balances', { consolidate: true });
      return { stock: stock.filter(r => matches(r.warehouse?.divisionId ?? rowDivision(r))) };
    }
    if (id.startsWith('fin_')) {
      // The cash-book route can provision accounts. Read posted journal lines directly instead.
      const journals = await list('/finance/journals', {
        status: 'POSTED', from: id === 'fin_vouchers' && from ? from : undefined, to: to || undefined,
      });
      return { journals: journals.map(j => ({
        ...j, lines: reportRows(j.lines).filter(l => matches(rowDivision(l) || rowDivision(j))),
      })).filter(j => j.lines.length) };
    }
    // Finance aging returns monetary totals, not pagination counts.
    const aging = async (type: 'ar' | 'ap') => {
      const res = await apiService.get<any>('/finance/reports/' + type, { ...scope, asOf: to || undefined }, { signal });
      const data = res?.data?.data ?? res?.data;
      if (!Array.isArray(data) || res?.success === false) throw new Error('Invalid aging response');
      return reportRows(data).filter(r => !rowDivision(r) || matches(rowDivision(r)));
    };
    const [ar, ap] = await Promise.all([id !== 'pay_aging' ? aging('ar') : [], id !== 'rec_aging' ? aging('ap') : []]);
    return { ar, ap };
  };
  const result: SourceData = {};
  let incompleteExpenses = false;
  for (const division of divisions) {
    const part = await task(division);
    if (id === 'sales_party_pl' && !part.journals) incompleteExpenses = true;
    for (const key of Object.keys(part) as (keyof SourceData)[]) {
      if (part[key]) result[key] = [...(result[key] ?? []), ...part[key]!];
    }
  }
  if (id === 'sales_category' || id === 'inv_valuation') {
    // Keep category IDs visible if master-data permissions are narrower.
    result.categories = await readPages('/master-data/categories', {}, signal).catch(() => []);
  }
  if (incompleteExpenses) delete result.journals;
  return result;
}
