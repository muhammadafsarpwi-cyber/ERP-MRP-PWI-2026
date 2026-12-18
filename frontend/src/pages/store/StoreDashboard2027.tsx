import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App, AutoComplete, Button, Card, DatePicker, Select, Space, theme } from 'antd';
import { BarChartOutlined, FileExcelOutlined, FilePdfOutlined, PrinterOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { LoadingState } from '../../components/shared/LoadingState';
import PageHeader from '../../components/shared/PageHeader';
import StoreSpotlights from '../../components/storeDashboard/StoreSpotlights';
import StoreActivity from '../../components/storeDashboard/StoreActivity';
import { readProcurement, type ProcurementMap } from '../../components/storeDashboard/procurement';
import StoreWatchlist from '../../components/storeDashboard/StoreWatchlist';
import { loadSnapshot, storeLabel, storeMatches, type Filters, type Snapshot } from '../../components/storeDashboard/snapshot';
import { executiveReport } from '../../components/storeDashboard/executiveReport';
import { exportVouchers } from '../../utils/storeVoucherExport';
import { usePermission } from '../../hooks/usePermission';
import { pktDay } from './components/storeVoucherData';

function thisMonth(): Filters {
  const to = pktDay();
  return { division: '', store: '', from: to.slice(0, 8) + '01', to };
}

export default function StoreDashboard2027() {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const { allowedDivisions, divisionsUnrestricted, canInDivision, isAdmin, isLoaded, isError, refreshPermissions } = usePermission();
  const [draft, setDraft] = useState<Filters>(thisMonth);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [procurement, setProcurement] = useState<ProcurementMap>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const controller = useRef<AbortController>();
  useEffect(() => () => controller.current?.abort(), []);
  const can = useCallback((code: string, division?: string) => isAdmin || canInDivision(code, division),
    [isAdmin, canInDivision]);
  useEffect(() => {
    if (!snapshot) return;
    const request = new AbortController();
    setProcurement(undefined);
    readProcurement(snapshot, request.signal, can)
      .then(statuses => { if (!request.signal.aborted) setProcurement(statuses); })
      .catch(() => { if (!request.signal.aborted) setProcurement(new Map()); });
    return () => request.abort();
  }, [snapshot, can]);

  const divisions = [{ label: 'All Divisions', value: '' }, ...allowedDivisions
    .filter(d => ['DIV-001-SPI', 'DIV-002-CCD'].includes(d.divisionCode) && can('store.view', d.id))
    .map(d => ({ value: d.id, label: d.divisionCode + (d.divisionCode === 'DIV-001-SPI' ? ' Spoke Division' : ' Control Cable Division') }))];
  const stores = (snapshot?.stores || []).filter(s => storeMatches(s, { ...draft, store: '' }));
  const load = useCallback(async (filters: Filters, divisionLabel: string) => {
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError('');
    try {
      const next = await loadSnapshot(filters, divisionLabel, request.signal, {
        can, divisions: allowedDivisions.map(d => d.id), unrestricted: divisionsUnrestricted,
      });
      if (!request.signal.aborted) setSnapshot(next);
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error && err.message === 'No matching stores'
        ? 'No store matches these filters. Clear the store name or change the division.'
        : 'Unable to load the store dashboard. Please apply the filters again.');
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }, [allowedDivisions, can, divisionsUnrestricted]);

  useEffect(() => {
    if (!isLoaded || controller.current) return;
    // Defer until mount settles so Strict Mode cleanup can cancel the first scheduled load.
    const timer = window.setTimeout(() => void load(thisMonth(), 'All Divisions'), 0);
    return () => window.clearTimeout(timer);
  }, [isLoaded, load]);

  const apply = () => {
    const division = divisions.find(d => d.value === draft.division);
    if (division && !busy && isLoaded) void load(draft, division.label);
  };
  const download = (mode: 'excel' | 'pdf' | 'print') => {
    if (!snapshot) return;
    try { exportVouchers(executiveReport(snapshot), mode); }
    catch { message.error('Could not generate the store report. Please retry.'); }
  };
  const label: React.CSSProperties = { display: 'grid', gap: token.marginXS, color: token.colorTextSecondary,
    fontSize: token.fontSizeSM, fontWeight: 600, textTransform: 'uppercase', flex: '1 1 235px' };
  return <>
    <PageHeader icon={<BarChartOutlined />} title="Store 2027 Dashboard"
      extra={<Space wrap>
        <Button disabled={!snapshot || busy} icon={<FileExcelOutlined />} onClick={() => download('excel')}>Export Excel</Button>
        <Button disabled={!snapshot || busy} icon={<FilePdfOutlined />} onClick={() => download('pdf')}>Export PDF</Button>
        <Button disabled={!snapshot || busy} icon={<PrinterOutlined />} onClick={() => download('print')}>Print View</Button>
      </Space>} />
    <main style={{ marginInline: token.marginLG, paddingBottom: token.paddingLG, display: 'grid', gap: token.marginLG,
      gridTemplateColumns: 'minmax(0, 1fr)', fontVariantNumeric: 'tabular-nums' }}>
      <Card>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginLG, alignItems: 'end' }}>
          <div style={label}>Division
            <Select aria-label="Division" options={divisions} value={draft.division} disabled={busy}
              style={{ textTransform: 'none' }} onChange={division => setDraft({ ...draft, division, store: '' })} />
          </div>
          <div style={label}>Store / Warehouse
            <AutoComplete allowClear aria-label="Store or warehouse" value={draft.store} disabled={busy}
              options={stores.map(s => ({ value: storeLabel(s) }))} placeholder="All stores · Type a name or code"
              style={{ textTransform: 'none' }} filterOption={(query, option) => String(option?.value).toLowerCase().includes(query.toLowerCase())}
              onChange={store => setDraft({ ...draft, store: store || '' })} />
          </div>
          <div style={{ ...label, flexBasis: 286 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>Date Range
              <Button size="small" type="link" disabled={busy} style={{ padding: 0, height: 'auto' }}
                onClick={() => setDraft({ ...thisMonth(), division: draft.division, store: draft.store })}>This Month</Button>
            </div>
            <DatePicker.RangePicker allowClear={false} disabled={busy} format="DD MMM YYYY"
              value={[dayjs(draft.from), dayjs(draft.to)]} onChange={range => {
                if (range?.[0] && range[1]) setDraft({ ...draft, from: range[0].format('YYYY-MM-DD'), to: range[1].format('YYYY-MM-DD') });
              }} />
          </div>
          <Button type="primary" icon={<SearchOutlined />} loading={busy} disabled={!isLoaded} onClick={apply}>Apply Filters</Button>
        </div>
        {snapshot && <div style={{ color: token.colorTextSecondary, marginTop: token.marginMD, fontSize: token.fontSizeSM }}>
          Applied · {snapshot.scope} · {snapshot.timestamp}
        </div>}
      </Card>
      {error && <Alert showIcon type="error" message={error} description={snapshot ? 'The last applied figures are still displayed.' : undefined} />}
      {!isLoaded && isError ? <Alert type="error" showIcon message="Unable to load store permissions."
        action={<Button onClick={() => void refreshPermissions()}>Retry</Button>} />
        : busy ? <LoadingState size="large" minHeight="50vh" title="Loading Store Dashboard"
          subtitle="Retrieving warehouse stock and posted vouchers…" />
        : snapshot && <>
            <StoreSpotlights data={snapshot} />
            {!!snapshot.warnings.length && <Alert type="warning" showIcon message={snapshot.warnings.join(' ')} />}
            <StoreActivity data={snapshot} />
            <StoreWatchlist key={snapshot.timestamp + snapshot.scope} rows={snapshot.watch} procurement={procurement} canTrace={can('store.item.view')} />
            <span style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
              Stock is valued at current warehouse cost. Return estimates use issue cost or the matching warehouse unit cost.
              Activity totals cover the applied period.
            </span>
          </>}
    </main>
  </>;
}
