import React, { useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, Col, DatePicker, Input, Row, Select, Space, Table, Tag, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { Dayjs } from 'dayjs';
import { EyeOutlined, FileExcelOutlined, FilePdfOutlined, InboxOutlined, PrinterOutlined, ReloadOutlined, RollbackOutlined, WhatsAppOutlined } from '@ant-design/icons';
import { StorePillTrack } from '../../../components/storeDashboard/StoreWatchlist';
import PageHeader from '../../../components/shared/PageHeader';
import TableColumnSelector, { useColumnVisibility } from '../../../components/shared/TableColumnSelector';
import { usePermission } from '../../../hooks/usePermission';
import { formatSin } from '../../../utils/storeIssueExport';
import { shareStoreReportWhatsApp } from '../../../utils/storeReportExport';
import { exportVouchers, type VoucherReport } from '../../../utils/storeVoucherExport';
import { pretty, VoucherDetails, VoucherItems } from './StoreVoucherDetails';
import { amount, loadVouchers, pktDay, quantities, summarize, usable, valueOf,
  type Header, type Kind, type StoreRef, type Voucher } from './storeVoucherData';

import { ALL_DIVISIONS, useStoreDivision } from './useStoreDivision';
import { grnColumns, grnReport, GrnSpotlights, unposted } from './StoreGrnRegister';

type Summary = ReturnType<typeof summarize>[number];
const noStores: StoreRef[] = [];
const noDepartments: { id: string; name: string }[] = [];
const noDivisions: { id: string; name: string }[] = [];
type Filters = { store?: string; party?: string; division?: string; condition?: string; dates?: [Dayjs, Dayjs]; search?: string };
type Props<T extends Header> = {
  kind: Kind; endpoint: string; headers: T[]; loading: boolean; refresh: () => void;
  stores?: StoreRef[]; departments?: { id: string; name: string }[];
  /** Material Returns filter by these. Receipts filter by the division names on their own rows. */
  divisions?: { id: string; divisionCode?: string; name: string }[];
  create: React.ReactNode; actions: (record: T) => React.ReactNode;
};

function ReturnMetrics({ rows }: { rows: Voucher[] }) {
  const { token } = theme.useToken();
  const posted = rows.filter(r => r.status === 'POSTED');
  const drafts = rows.filter(r => r.status === 'DRAFT').length;
  const lines = posted.flatMap(r => r.lines);
  const parties = new Map<string, Voucher[]>();
  for (const r of posted) {
    const key = r.party;
    if (key !== '—') parties.set(key, [...(parties.get(key) || []), r]);
  }
  const top = [...parties].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
  const total = (list: Voucher[]) => !list.length ? '0' : list.some(r => r.missing) ? 'Unavailable'
    : amount(valueOf(list.flatMap(r => r.lines)));
  const metrics = [
    ['Total Returned Value (PKR)', total(posted), 'Posted · Usable stock value'],
    ['Return Vouchers', formatSin(posted.length) + ' Posted', formatSin(drafts) + ' Draft'],
    ['Condition Breakdown', formatSin(lines.filter(l => usable(l.condition)).length) + ' Reusable / Good',
        formatSin(lines.filter(l => l.condition && !usable(l.condition)).length) + ' Scrap / Damaged · Posted lines'],
    ['Top Returning Dept', top?.[0] || '—',
      top ? formatSin(top[1].length) + ' posted vouchers' : 'No posted vouchers'],
  ];
  return <Row gutter={[24, 24]}>
    {metrics.map(([label, value, detail], i) => <Col key={label} xs={24} sm={12} xl={6}>
      <Card styles={{ body: { padding: token.paddingLG } }} style={{ height: '100%', borderColor: token.colorBorderSecondary }}>
        <div style={{ textTransform: 'uppercase', fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary }}>{label}</div>
        <div title={value} style={{ fontWeight: 700, fontSize: token.fontSizeHeading3, marginBlock: token.marginXS,
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: i ? token.colorText : token.colorPrimaryText }}>{value}</div>
        <span style={{ color: token.colorTextSecondary }}>{detail}</span>
      </Card>
    </Col>)}
  </Row>;
}

const shown = (value: string | number) => typeof value === 'number' ? formatSin(value) : value;

export function ReportButtons({ report, disabled }: { report: VoucherReport; disabled: boolean }) {
  const { message } = App.useApp();
  function run(mode: 'excel' | 'pdf' | 'print') {
    try { exportVouchers(report, mode); }
    catch { message.error('Could not generate the report. Please retry.'); }
  }
  return <Space wrap>
    <Button icon={<FileExcelOutlined />} disabled={disabled} onClick={() => run('excel')}>Export Excel</Button>
    <Button icon={<FilePdfOutlined />} disabled={disabled} onClick={() => run('pdf')}>Export PDF</Button>
    <Button icon={<PrinterOutlined />} disabled={disabled} onClick={() => run('print')}>Print View</Button>
    <Button icon={<WhatsAppOutlined />} title="Share on WhatsApp" aria-label="Share on WhatsApp" disabled={disabled}
      onClick={() => shareStoreReportWhatsApp({ title: report.title, filters: [report.filters], rows: report.body,
        columns: [], whatsappLine: cells => cells.map(shown).join(' · '),
        // Each total carries its column name, and unlike units stay side by side.
        summary: report.totals.flatMap((v, i) => !i || v === '' ? [] : [
          String(v).endsWith(' vouchers') ? 'Total: ' + v : 'Total ' + report.headers[i] + ': ' + shown(v)]) })} />
  </Space>;
}

export default function StoreVoucherRegister<T extends Header>({ kind, endpoint, headers, loading, refresh,
  stores = noStores, departments = noDepartments, divisions = noDivisions, create, actions }: Props<T>) {
  const { token } = theme.useToken();
  const { can, isLoaded } = usePermission();
  const costs = can('inventory.reports.view');
  const catalog = can('store.item.view');
  const master = can('item.view');
  const uoms = can('uom.view');
  const receipt = kind === 'receipt';
  const title = receipt ? 'Store Goods Receipts' : 'Material Returns';
  const numberLabel = receipt ? 'GRN #' : 'Return #';
  const partyLabel = receipt ? 'Supplier' : 'Returning Department';
  const quantityLabel = receipt ? 'Received Qty' : 'Returned Qty';
  const [data, setData] = useState<Voucher[]>([]);
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState('ALL');
  const [summary, setSummary] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<Filters>({});
  const [filters, setFilters] = useState<Filters>({});
  const { only, options: divisionOptions, resolve } = useStoreDivision(divisions);
  const divisionId = receipt ? undefined : resolve(filters.division);
  useEffect(() => {
    if (!isLoaded || loading) return;
    const request = new AbortController();
    setReading(true);
    setFailed(false);
    setData([]);
    loadVouchers(headers, endpoint, kind, request.signal, stores, departments, { costs, catalog, master, uoms })
      .then(rows => { if (!request.signal.aborted) setData(rows); })
      .catch(() => { if (!request.signal.aborted) setFailed(true); })
      .finally(() => { if (!request.signal.aborted) setReading(false); });
    return () => request.abort();
  }, [headers, endpoint, kind, stores, departments, costs, catalog, master, uoms, loading, isLoaded]);
  const busy = reading || loading || !isLoaded;
  const records = useMemo(() => new Map(headers.map(h => [h.id, h])), [headers]);
  const base = useMemo(() => {
    const [from, to] = filters.dates?.map(day => day.format('YYYY-MM-DD')) || [];
    const search = filters.search?.trim().toLowerCase();
    return data.filter(r => (!filters.store || r.store === filters.store)
      && (!filters.party || r.party === filters.party) && (receipt ? !filters.division || r.division === filters.division : !divisionId || r.divisionId === divisionId)
      && (!filters.condition || r.lines.some(l => l.condition === filters.condition))
      && (!from || (r.date >= from && r.date <= to))
      && (!search || [r.number, r.grn?.code, r.grn?.delivery, r.reference, r.party, r.store, r.notes, r.reason, ...r.lines.flatMap(l => [l.code, l.name])]
        .join(' ').toLowerCase().includes(search)));
  }, [data, filters, receipt, divisionId]);
  const byStatus = (s: string) => s === 'ALL' ? base : base.filter(r =>
    receipt && s === 'DRAFT' ? unposted(r) : r.status === s);
  const rows = byStatus(status);
  const items = useMemo(() => summarize(rows), [rows]);
  const selectedRow = data.find(r => r.id === selected);
  const missing = failed || data.some(r => r.missing);
  const filterText = [receipt && status === 'DRAFT' ? 'Draft / Unposted' : pretty(status) + ' status', filters.store && 'Store: ' + filters.store,
    filters.party && partyLabel + ': ' + filters.party, receipt ? filters.division && 'Division: ' + filters.division
      : 'Division: ' + (divisionOptions.find(o => o.value === divisionId)?.label ?? 'All Divisions'),
    filters.condition && 'Vouchers containing: ' + pretty(filters.condition),
    filters.search && 'Search: ' + filters.search,
    filters.dates?.map(day => day.format('YYYY-MM-DD')).join(' to ') || 'All dates'].filter(Boolean).join(' · ');
  const basis = receipt ? 'Received quantities · Accepted value before tax in PKR' : 'Usable stock value in PKR · Scrap and damaged items carry no usable value';
  const reportFor = (list: Voucher[], grouped: boolean, caption: string): VoucherReport => {
    const lines = list.flatMap(r => r.lines);
    const value = valueOf(lines) ?? 'Unavailable';
    const filters = [caption, basis, lines.some(l => l.value == null) && 'Unpriced lines prevent a complete value total'].filter(Boolean).join(' · ');
    if (receipt && !grouped) return grnReport(list, filters);
    return grouped ? {
      title: title + ' · Item-Wise Summary', filters,
      headers: ['Item Code', 'Item Description', 'UOM', quantityLabel, 'Value (PKR)', 'Vouchers'],
      body: items.map(i => [i.code, i.name, i.unit, i.qty, i.value ?? 'Unavailable', i.count]),
      totals: ['Total', '', '', quantities(lines), value, list.length],
    } : {
      title: title + ' · Voucher Register', filters,
      headers: [numberLabel, 'Date & Time (PKT)', 'Status', partyLabel, 'Store', 'Reference', 'Item Code', 'Item Description', quantityLabel, 'UOM', 'Condition', 'Value (PKR)'],
      body: list.flatMap(r => (r.lines.length ? r.lines : [null]).map(l => [
        r.number, r.stamp, pretty(r.status), r.party, r.store, r.reference, l?.code || '—', l?.name || '—',
        l?.qty ?? '—', l?.unit || '—', pretty(l?.condition || ''), l?.value ?? 'Unavailable',
      ])),
      totals: ['Total', list.length + ' vouchers', '', '', '', '', '', '', quantities(lines), '', '', value],
    };
  };
  const report = reportFor(rows, summary, filterText);
  const identity: ColumnsType<Voucher> = receipt ? grnColumns(setSelected) : [
    { key: 'number', title: numberLabel, width: 214, render: (_, r) => <div>
      <Button type="link" style={{ padding: 0, fontWeight: 700, height: 'auto' }} onClick={() => setSelected(r.id)}>{r.number}</Button>
      <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary, whiteSpace: 'nowrap' }}>{r.stamp}</div>
    </div> },
    { key: 'party', title: partyLabel, dataIndex: 'party', width: 200 },
    { key: 'store', title: 'Store', dataIndex: 'store', width: 170 },
    { key: 'reference', title: 'Issue Note', dataIndex: 'reference', render: v => v || '—', width: 166 },
    { key: 'items', title: 'Returned Items', width: 480, render: (_, r) => <VoucherItems row={r} /> },
    { key: 'condition', title: 'Condition', render: (_: unknown, r: Voucher) =>
      [...new Set(r.lines.map(l => pretty(l.condition)))].join(' · ') || '—' },
      { key: 'reason', title: 'Reason', dataIndex: 'reason', width: 160 },
  ];
  const columns: ColumnsType<Voucher> = [
    ...identity,
    { key: 'value', title: 'Value (PKR)', align: 'right', render: (_, r) => <strong>{amount(valueOf(r.lines))}</strong> },
    { key: 'status', title: 'Status', align: receipt ? 'left' : undefined, render: (_, r) => <Tag style={{ borderRadius: 999, fontWeight: 600,
      color: r.status === 'POSTED' ? token.colorPrimaryText : token.colorTextSecondary,
      background: r.status === 'POSTED' ? token.colorPrimaryBg : token.colorFillAlter }}>{pretty(r.status)}</Tag> },
    { key: 'actions', title: 'Actions', fixed: 'right', render: (_, r) => {
      const original = records.get(r.id);
      return <Space><Button icon={<EyeOutlined />} aria-label={'View ' + r.number} onClick={() => setSelected(r.id)} />
        {original && actions(original)}</Space>;
    } },
  ];
  const summaryColumns: ColumnsType<Summary> = [
    { title: 'Item Code', dataIndex: 'code' }, { title: 'Item Description', dataIndex: 'name' },
    { title: 'UOM', dataIndex: 'unit' }, { title: quantityLabel, dataIndex: 'qty', align: 'right', render: formatSin },
    { title: 'Value (PKR)', dataIndex: 'value', align: 'right', render: amount },
    { title: 'Vouchers', dataIndex: 'count', align: 'right', render: formatSin },
  ];
  const register = useColumnVisibility(receipt ? 'store.receipt.register.2027' : 'store.return.register', columns, { lockedKeys: ['number'] });
  const aggregate = useColumnVisibility('store.' + kind + '.summary', summaryColumns, { lockedKeys: ['code'] });
  const statusOptions = [...new Set(['ALL', 'DRAFT', 'POSTED', 'CANCELLED', ...(receipt ? [] : data.map(r => r.status))])];
  const options = (values: string[]) => [...new Set(values)].filter(v => v && v !== '—').sort().map(value => ({ value, label: value }));
  const draftDivision = receipt ? draft.division : resolve(draft.division);
  const scopedVouchers = data.filter(r => !draftDivision || (receipt ? r.division : r.divisionId) === draftDivision);
  const select = (key: 'store' | 'party' | 'division' | 'condition', placeholder: string, values: string[]) => (
    <Select allowClear showSearch optionFilterProp="label" placeholder={placeholder} aria-label={placeholder}
      style={{ width: 174 }} options={options(values)} value={draft[key]} onChange={value => setDraft(key === 'division'
        ? { ...draft, division: value, store: undefined, party: undefined }
        : { ...draft, [key]: value })} />
  );
  return <>
    <PageHeader icon={receipt ? <InboxOutlined /> : <RollbackOutlined />} title={title}
      extra={<Space wrap>{create}<Button icon={<ReloadOutlined />} loading={busy} onClick={refresh}>Refresh</Button>
        <ReportButtons report={report} disabled={busy || missing || !report.body.length} /></Space>} />
    <div style={{ paddingInline: token.paddingLG, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)',
      gap: token.marginLG, fontVariantNumeric: 'tabular-nums' }}>
      {receipt && <GrnSpotlights rows={base} busy={busy} />}
      <Space wrap>
        {!receipt && <Select showSearch optionFilterProp="label" aria-label="Division" style={{ width: 214 }}
          popupMatchSelectWidth={false} disabled={!!only} value={resolve(draft.division) ?? ALL_DIVISIONS}
          options={only ? divisionOptions : [{ value: ALL_DIVISIONS, label: 'All Divisions' }, ...divisionOptions]}
          onChange={division => setDraft({ ...draft, division, store: undefined, party: undefined })} />}
        {select('store', 'Store', scopedVouchers.map(r => r.store))}
        {select('party', partyLabel, scopedVouchers.map(r => r.party))}
        {receipt ? select('division', 'Division', data.map(r => r.division))
          : select('condition', 'Condition', data.flatMap(r => r.lines.map(l => l.condition)))}
        <DatePicker.RangePicker value={draft.dates || null} placeholder={['Start date', 'End date']}
          onChange={v => setDraft({ ...draft, dates: v?.[0] && v[1] ? [v[0], v[1]] : undefined })} />
        <Input allowClear placeholder="Search vouchers or items" style={{ width: 204 }} value={draft.search || ''}
          onChange={event => setDraft({ ...draft, search: event.target.value })} onPressEnter={() => setFilters(draft)} />
        <Button type="primary" onClick={() => setFilters(draft)}>Apply Filters</Button>
        <Button onClick={() => { const cleared = receipt ? {} : { division: ALL_DIVISIONS };
          setDraft(cleared); setFilters(cleared); setStatus('ALL'); }}>Clear</Button>
      </Space>
      {!receipt && <ReturnMetrics rows={base} />}
      {missing ? <Alert type="warning" showIcon message="Some voucher details could not be loaded. Totals are incomplete. Refresh to retry." />
        : rows.some(r => r.lines.some(l => l.value == null)) && <Alert type="info" showIcon
          message="Some lines have no recorded price or accessible cost. Incomplete value totals are marked unavailable." />}
      <Card styles={{ body: { padding: token.paddingMD } }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: token.marginLG, overflowX: 'auto', paddingBottom: token.paddingMD }}>
          <StorePillTrack label="Voucher status">
            {statusOptions.map(s => <button key={s} type="button"
              title={receipt && s === 'DRAFT' ? 'Draft and unposted receipts' : undefined}
              aria-pressed={status === s} onClick={() => setStatus(s)}>
              {pretty(s)} · {formatSin(byStatus(s).length)}
            </button>)}
          </StorePillTrack>
          <Space style={{ marginLeft: 'auto' }}>
            <StorePillTrack label="Voucher view">
              <button type="button" aria-pressed={!summary} onClick={() => setSummary(false)}>Voucher Register</button>
              <button type="button" aria-pressed={summary} onClick={() => setSummary(true)}>Item-Wise Summary</button>
            </StorePillTrack>
            <TableColumnSelector {...(summary ? aggregate : register).selectorProps} />
          </Space>
        </div>
        {summary ? <Table<Summary> columns={aggregate.visibleColumns} dataSource={items} loading={busy}
          pagination={{ pageSize: 15 }} size="small" scroll={{ x: 760 }}
          summary={() => <Table.Summary.Row style={{ fontWeight: 700, background: token.colorFillAlter }}>
            {aggregate.visibleColumns.map((col, index) => {
              const field = 'dataIndex' in col ? String(col.dataIndex) : '';
              const totals: Record<string, React.ReactNode> = { code: 'Total', qty: quantities(rows.flatMap(r => r.lines)),
                value: amount(valueOf(rows.flatMap(r => r.lines))), count: formatSin(rows.length) };
              return <Table.Summary.Cell index={index} key={field} align={col.align}>{totals[field]}</Table.Summary.Cell>;
            })}
          </Table.Summary.Row>} />
          : <Table<Voucher> rowKey="id" columns={register.visibleColumns} dataSource={rows} size="small" loading={busy}
            pagination={{ pageSize: 12, showTotal: n => formatSin(n) + ' vouchers' }} scroll={{ x: 'max-content' }} />}
      </Card>
    </div>
    {selectedRow && <VoucherDetails row={selectedRow} receipt={receipt} close={() => setSelected(undefined)}
      actions={<ReportButtons report={reportFor([selectedRow], false, numberLabel + ' ' + selectedRow.number)}
        disabled={selectedRow.missing} />} />}
  </>;
}
