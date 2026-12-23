import React, { useMemo, useState } from 'react';
import { Alert, Button, DatePicker, Select, Space, theme } from 'antd';
import { DatabaseOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import PageHeader from '../../components/shared/PageHeader';
import { StorePillTrack } from '../../components/storeDashboard/StoreWatchlist';
import { nameCode } from '../../components/sales/SheetGuide';
import { useDivisionFilter } from '../../hooks/useDivisionFilter';
import { usePermission } from '../../hooks/usePermission';
import StockAgingView, { inBucket } from './components/StockAgingView';
import StockLedgerView from './components/StockLedgerView';
import { ReportButtons } from './components/StoreVoucherRegister';
import { agingReport, buckets, ledgerReport, useStockReport,
  type AgingRow, type Bucket, type StockItem, type StockLedger, type StockLocation } from './components/stockReport';
import { todayPkt } from './components/stockTransfer';
import { ALL_DIVISIONS, useStoreDivision } from './components/useStoreDivision';

type Filters = { division?: string; location?: string; item?: string; dates: [Dayjs, Dayjs] };
const noFilters = (): Filters => ({ dates: [dayjs(todayPkt()).startOf('month'), dayjs(todayPkt())] });
const noOptions = { locations: [] as StockLocation[], items: [] as StockItem[] };
const emptyReport = { title: '', filters: '', headers: [], body: [], totals: [] };

/** Stock ledger (bin card) of one item, and the aging of idle stock. */
export default function StoreItemLedger() {
  const { token } = theme.useToken();
  const { can } = usePermission();
  const canAge = can('store.reports.view');
  const { divisions, ready } = useDivisionFilter();
  const { only, options: divisionOptions, resolve } = useStoreDivision(divisions);
  const [view, setView] = useState<'ledger' | 'aging'>('ledger');
  const [status, setStatus] = useState<Bucket | 'ALL'>('ALL');
  const [draft, setDraft] = useState(noFilters);
  const [filters, setFilters] = useState(draft);
  const [version, setVersion] = useState(0);
  const aging = view === 'aging' && canAge;

  const options = useStockReport<typeof noOptions>('options', {}, version);
  const { locations, items } = options.latest ?? noOptions;
  const scope = { divisionId: resolve(filters.division), locationId: filters.location };
  const ledger = useStockReport<StockLedger>('ledger', !aging && ready && filters.item ? { ...scope, itemId: filters.item,
    dateFrom: filters.dates[0].format('YYYY-MM-DD'), dateTo: filters.dates[1].format('YYYY-MM-DD') } : null, version);
  const stock = useStockReport<{ asOf: string; costs: boolean; rows: AgingRow[] }>('aging', aging && ready ? scope : null, version);
  const active = aging ? stock : ledger;

  const division = resolve(draft.division);
  /** Stores of a division, and the items that ever moved in them. */
  const placesIn = (divisionId?: string, locationId?: string) => locations.filter(l =>
    (!divisionId || l.divisionId === divisionId) && (!locationId || l.id === locationId));
  const places = placesIn(division);
  const itemOptions = useMemo(() => {
    const ids = new Set(locations.filter(l => (!division || l.divisionId === division) && (!draft.location || l.id === draft.location)).map(l => l.id));
    return items.filter(i => i.locationIds.some(id => ids.has(id))).map(i => ({ value: i.id, label: nameCode(i.name, i.code) }));
  }, [items, locations, division, draft.location]);
  /** Drops a chosen store or item that the new division or store does not have. */
  const change = (next: Filters) => {
    const divisionId = resolve(next.division);
    const location = placesIn(divisionId).some(l => l.id === next.location) ? next.location : undefined;
    const ids = placesIn(divisionId, location).map(l => l.id);
    const item = items.find(i => i.id === next.item)?.locationIds.some(id => ids.includes(id)) ? next.item : undefined;
    setDraft({ ...next, location, item });
  };

  const rows = useMemo(() => (stock.data?.rows ?? []).filter(r => !filters.item || r.itemId === filters.item), [stock.data, filters.item]);
  const itemName = items.find(i => i.id === filters.item);
  const scopeText = [divisionOptions.find(o => o.value === scope.divisionId)?.label ?? 'All Divisions',
    locations.find(l => l.id === filters.location)?.name ?? 'All Stores'].join(' · ');
  const report = useMemo(() => aging
    ? stock.data && agingReport(inBucket(rows, status), [scopeText, itemName && nameCode(itemName.name, itemName.code),
      buckets.find(b => b.key === status)?.label ?? 'All stock'].filter(Boolean).join(' · '), stock.data.asOf, stock.data.costs)
    : ledger.data && ledgerReport(ledger.data, scopeText),
  [aging, stock.data, ledger.data, rows, status, scopeText, itemName]);

  const openLedger = (row: AgingRow) => {
    const start = noFilters().dates;
    const since = dayjs(row.idleSince || start[0]);
    const next: Filters = { ...filters, location: row.locationId, item: row.itemId, dates: [since.isBefore(start[0]) ? since : start[0], start[1]] };
    setDraft(next);
    setFilters(next);
    setView('ledger');
  };
  const group = (label: string, list: StockLocation[]) => ({ label, options: list.map(l => ({ value: l.id, label: l.name })) });

  return <>
    <PageHeader icon={<DatabaseOutlined />} title="Store Stock Ledger & Aging" extra={<Space wrap>
      <Button icon={<ReloadOutlined />} loading={active.loading || options.loading} onClick={() => setVersion(v => v + 1)}>Refresh</Button>
      <ReportButtons report={report ?? emptyReport} disabled={!report?.body.length} />
    </Space>} />
    <div style={{ paddingInline: token.paddingLG, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)',
      gap: token.marginLG, fontVariantNumeric: 'tabular-nums' }}>
      {canAge && <div style={{ overflowX: 'auto' }}>
        <StorePillTrack label="Report">
          <button type="button" aria-pressed={!aging} onClick={() => setView('ledger')}>Stock Ledger (Bin Card)</button>
          <button type="button" aria-pressed={aging} onClick={() => setView('aging')}>Slow-Moving & Dead Stock</button>
        </StorePillTrack>
      </div>}
      <Space wrap>
        <Select showSearch optionFilterProp="label" aria-label="Division" style={{ width: 214 }} popupMatchSelectWidth={false}
          disabled={!!only} loading={!ready} value={ready ? division ?? ALL_DIVISIONS : undefined} placeholder="Division"
          options={only ? divisionOptions : [{ value: ALL_DIVISIONS, label: 'All Divisions' }, ...divisionOptions]}
          onChange={value => change({ ...draft, division: value })} />
        <Select allowClear showSearch optionFilterProp="label" aria-label="Store" placeholder="All Stores" style={{ width: 240 }}
          popupMatchSelectWidth={false} loading={options.loading} value={draft.location}
          options={[group('Stores', places.filter(l => l.isStore)), group('Departments and warehouses', places.filter(l => !l.isStore))]
            .filter(g => g.options.length)}
          onChange={location => change({ ...draft, location })} />
        <Select allowClear showSearch optionFilterProp="label" aria-label="Item" placeholder={aging ? 'All Items' : 'Select an item'}
          style={{ width: 320 }} popupMatchSelectWidth={440} loading={options.loading} value={draft.item} options={itemOptions}
          onChange={item => setDraft({ ...draft, item })} />
        {!aging && <DatePicker.RangePicker allowClear={false} format="DD MMM YYYY" value={draft.dates}
          onChange={v => v?.[0] && v[1] && setDraft({ ...draft, dates: [v[0], v[1]] })} />}
        <Button type="primary" disabled={!ready || (!aging && !draft.item)} onClick={() => setFilters(draft)}>Apply Filters</Button>
        <Button onClick={() => { setDraft(noFilters()); setFilters(noFilters()); setStatus('ALL'); }}>Clear</Button>
      </Space>
      {(options.failed || active.failed) && <Alert type="error" showIcon
        message={options.failed ? 'Stores and items could not be loaded. Refresh to retry.' : 'The report could not be loaded. Refresh to retry.'} />}
      {!active.failed && (aging ? <StockAgingView rows={rows} status={status} setStatus={setStatus} costs={!!stock.data?.costs}
        loading={stock.loading || !ready} openLedger={openLedger} />
        : <StockLedgerView report={ledger.data} loading={ledger.loading} showStore={!filters.location} />)}
    </div>
  </>;
}
