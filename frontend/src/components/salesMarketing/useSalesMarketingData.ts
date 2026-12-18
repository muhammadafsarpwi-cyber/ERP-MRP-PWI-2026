/* ─────────────────────────────────────────────────────────────────────────────
 * useSalesMarketingData — loads the dashboard from READ-ONLY list endpoints
 * including sales lists and the warehouse stock summary
 * (plus /divisions, /sales/orders/meta/customers and /hr/holidays lookups).
 * It never calls the /sales/analytics/* endpoints.
 * Data is fetched only when `apply(filters)` is called (Apply Filters button).
 * ──────────────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import type { StockSnapshot } from './fgReadiness';
import {
  buildSummary,
  divisionsOf,
  divisionCodeOf,
  normaliseDeliveries,
  normaliseInvoices,
  normaliseOrders,
  resolvePeriod,
  type DashboardFilters,
  type DashboardSummary,
  type DivisionKey,
  type HolidayLike,
} from './salesMarketingData';

export interface CustomerOption {
  value: string;
  label: string;
}

const listOf = (res: any): any[] => {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.data)) return res.data.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.items)) return res.items;
  return [];
};

async function fetchStock(division: DivisionKey, ids: Partial<Record<DivisionKey, string>>): Promise<StockSnapshot> {
  const snapshot: StockSnapshot = { units: new Map(), balances: {} };
  const config = { silent: true, forceRefresh: true };
  const units = apiService.get<any>('/master-data/uom', { limit: 1000 }, { ...config }).catch(() => null);
  await Promise.all(divisionsOf(division).map(async code => {
    const divisionId = ids[code];
    if (!divisionId) return;
    try {
      const warehouses = await apiService.get<any>('/warehouses', {
        divisionId, warehouseType: 'FINISHED_GOODS', status: 'ACTIVE', limit: 500,
      }, { ...config });
      const active = listOf(warehouses).filter(w => w.divisionId === divisionId &&
        w.warehouseType === 'FINISHED_GOODS' && w.status === 'ACTIVE' && w.isActive !== false);
      if (!active.length || Number(warehouses.total) > listOf(warehouses).length) return;
      const balances = new Map<string, number>();
      await Promise.all(active.map(async warehouse => {
        // The ledger summary is read-only. The general balances list can repair rows on read.
        const warehouseId = warehouse.id;
        const [report, reserved] = await Promise.all([
          apiService.get<any>('/inventory/reports/stock-summary', { warehouseId }, { ...config }),
          apiService.get<any>('/inventory/reservations', { warehouseId, status: 'ACTIVE', limit: 1000 }, { ...config }),
        ]);
        if (!Array.isArray(report?.data) || !Array.isArray(reserved?.data) || reserved.total > reserved.data.length) {
          throw new Error('Incomplete stock summary');
        }
        for (const row of report.data) {
          if (row.balance == null || !Number.isFinite(Number(row.balance))) throw new Error('Invalid stock balance');
          balances.set(row.itemId, (balances.get(row.itemId) ?? 0) + Number(row.balance));
        }
        for (const row of reserved.data) {
          if (row.quantity == null || !Number.isFinite(Number(row.quantity))) throw new Error('Invalid reservation');
          balances.set(row.itemId, (balances.get(row.itemId) ?? 0) - Number(row.quantity));
        }
      }));
      snapshot.balances[code] = balances;
    } catch {
      // Never treat a partial warehouse response or missing permission as zero stock.
    }
  }));
  for (const unit of listOf(await units)) snapshot.units.set(unit.id, unit.code);
  return snapshot;
}

/**
 * Page through a list endpoint (newest first) until the rows are older than
 * `oldest` or the list ends.
 */
export async function fetchPaged(
  path: string,
  params: Record<string, string | number>,
  pageSize: number,
  dateField: string,
  oldest: string,
): Promise<any[]> {
  const out: any[] = [];
  for (let page = 1; ; page += 1) {
    const res: any = await apiService.get<any>(path, { ...params, page, limit: pageSize }, { silent: true });
    const rows = listOf(res);
    if (page > 1 && rows[0]?.id && rows[0].id === out[out.length - pageSize]?.id) {
      throw new Error('The sales list returned a repeated page. Please refresh the dashboard.');
    }
    out.push(...rows);
    const total = Number(res?.total);
    if (rows.length < pageSize || (Number.isFinite(total) && out.length >= total)) break;
    const last = rows[rows.length - 1];
    const lastDate = String(last?.[dateField] || last?.createdAt || '').slice(0, 10);
    if (dateField && lastDate && lastDate < oldest) break;
  }
  return out;
}

export function useSalesMarketingData() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [holidayList, setHolidayList] = useState<HolidayLike[]>([]);
  const divisionIds = useRef<Partial<Record<DivisionKey, string>>>({});
  const holidays = useRef<HolidayLike[]>([]);
  const lookupsReady = useRef<Promise<void> | null>(null);
  const requestSeq = useRef(0);

  const loadLookups = useCallback(() => {
    if (!lookupsReady.current) {
      lookupsReady.current = (async () => {
        const [divRes, custRes, holRes] = await Promise.all([
          apiService.get<any>('/divisions', undefined, { silent: true }).catch(() => null),
          apiService.get<any>('/sales/orders/meta/customers', undefined, { silent: true }).catch(() => null),
          apiService.get<any>('/hr/holidays', undefined, { silent: true }).catch(() => null),
        ]);
        listOf(divRes).forEach((d: any) => {
          const code = divisionCodeOf(d);
          if ((code === 'SPI' || code === 'CCD') && !divisionIds.current[code]) divisionIds.current[code] = String(d.id);
        });
        setCustomers(
          listOf(custRes)
            .filter((c: any) => c?.id)
            .map((c: any) => ({
              value: String(c.id),
              label: `${c.customerCode ? `${c.customerCode} · ` : ''}${c.companyName || c.name || 'Customer'}`,
            }))
            .sort((a, b) => a.label.localeCompare(b.label)),
        );
        holidays.current = listOf(holRes);
        setHolidayList(holidays.current);
      })();
    }
    return lookupsReady.current;
  }, []);

  useEffect(() => {
    void loadLookups();
  }, [loadLookups]);

  /** Query parameters (divisionId / customerId) for the given filters. */
  const scopeFor = useCallback(
    async (filters: DashboardFilters): Promise<Record<string, string>> => {
      await loadLookups();
      const scope: Record<string, string> = {};
      if (filters.customerId) scope.customerId = filters.customerId;
      if (filters.division !== 'ALL') {
        const id = divisionIds.current[filters.division];
        if (!id) throw new Error('The selected division was not found for your company.');
        scope.divisionId = id;
      }
      return scope;
    },
    [loadLookups],
  );

  const apply = useCallback(
    async (filters: DashboardFilters) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      try {
        await loadLookups();
        const period = resolvePeriod(filters);
        const scope: Record<string, string> = {};
        if (filters.customerId) scope.customerId = filters.customerId;
        if (filters.division !== 'ALL') {
          const id = divisionIds.current[filters.division];
          if (!id) throw new Error('The selected division was not found for your company.');
          scope.divisionId = id;
        }
        // Invoices from a wider window so overdue balances and the "Invoiced" stage stay right.
        const invoiceOldest = dayjs(period.prevStart).subtract(180, 'day').format('YYYY-MM-DD');
        const [orderRows, deliveryRows, invoiceRows, stock] = await Promise.all([
          fetchPaged(
            '/sales/orders',
            { ...scope, dateFrom: period.prevStart, dateTo: period.end, sortField: 'orderDate', sortOrder: 'DESC' },
            500,
            '',
            period.prevStart,
          ),
          fetchPaged('/sales/deliveries', { ...scope, sortField: 'deliveryDate', sortOrder: 'DESC' }, 300, 'deliveryDate', period.prevStart),
          fetchPaged('/sales/invoices', { ...scope, sortField: 'invoiceDate', sortOrder: 'DESC' }, 300, 'invoiceDate', invoiceOldest),
          fetchStock(filters.division, divisionIds.current),
        ]);
        if (seq !== requestSeq.current) return;
        const next = buildSummary(
          period,
          filters.division,
          normaliseOrders(orderRows),
          normaliseDeliveries(deliveryRows).filter(d => !filters.customerId || d.customerId === filters.customerId),
          normaliseInvoices(invoiceRows),
          holidays.current,
          undefined,
          stock,
        );
        setSummary(next);
      } catch (err: any) {
        if (seq !== requestSeq.current) return;
        setError(err?.message || 'Could not load the dashboard.');
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [loadLookups],
  );

  /** Division id of Spoke / Control Cable for this company (after lookups load). */
  const divisionIdFor = useCallback((code: 'SPI' | 'CCD') => divisionIds.current[code], []);

  return { summary, loading, error, customers, apply, scopeFor, holidays: holidayList, divisionIdFor };
}
