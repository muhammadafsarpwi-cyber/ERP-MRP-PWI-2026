import React, { useEffect, useState } from 'react';
import { Alert, Card, Descriptions, Empty, Skeleton, Table, Tag, theme } from 'antd';
import { Link } from 'react-router-dom';
import { apiService } from '../../services/api';
import { formatNumber } from '../../utils/numberFormat';
import { BarcodeEntityType, type BarcodeLookup } from './types';

type Qty = number | string;
type Unit = { code?: string };
type Stock = { warehouseId: string; warehouse?: { name: string }; uom?: Unit; onHand: Qty; available: Qty };
type Movement = Stock & { id: string; transactionDate: string; transactionType: string; direction: string; quantity: Qty; referenceNumber?: string };
type Item = { baseUom?: Unit; gramsPerMeter?: Qty; weightPerMeter?: Qty; minimumStockLevel?: Qty; category?: { name?: string }; status?: string };
const fmt = (value?: Qty | null, unit = '') =>
  value == null || !Number.isFinite(Number(value)) ? '—' : [formatNumber(value, 2), unit].filter(Boolean).join(' ');
const date = (value?: string) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleDateString('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const label = (value?: string) => value?.replace(/_/g, ' ') || '—';
const table = { size: 'small', pagination: false, scroll: { x: 'max-content' } } as const;

// Each optional permission can fail independently. Never carry data between scans.
function useRead<T>(url: string) {
  const [result, setResult] = useState<{ url: string; data?: T; failed?: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    apiService.get<{ data?: T }>(url, {}, { silent: true, signal: controller.signal })
      .then(response => {
        if (!controller.signal.aborted) setResult({ url, data: 'data' in response ? response.data : response as T });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ url, failed: true });
      });
    return () => controller.abort();
  }, [url]);
  return result?.url === url ? result : undefined;
}

function ReadPanel<T>({ title, result, children }: {
  title: string; result?: { data?: T; failed?: boolean }; children: (data: T) => React.ReactNode;
}) {
  return <Card className="scan-panel" title={title}>
    {!result ? <Skeleton active paragraph={{ rows: 2 }} /> : result.failed || result.data == null
      ? <Alert type="warning" showIcon message="These details are unavailable for this record or account." />
      : Array.isArray(result.data) && !result.data.length
        ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No records found." /> : children(result.data)}
  </Card>;
}

export function ItemProfile({ id, item }: { id: string; item?: Item }) {
  const { token } = theme.useToken();
  const base = '/master-data/items/' + encodeURIComponent(id);
  const balances = useRead<Stock[]>(base + '/inventory');
  const moves = useRead<Movement[]>(base + '/stock-ledger?limit=8');
  const unit = item?.baseUom?.code;
  const grams = Number(item?.gramsPerMeter);
  const weight = Number(item?.weightPerMeter);
  const quantity = (value: Qty, uom = unit) => {
    const meters = grams > 0 ? Number(value) * 1000 / grams : weight > 0 ? Number(value) / weight : null;
    return <span style={{ whiteSpace: 'nowrap' }}>{fmt(value, uom)}
      {value != null && uom?.toUpperCase() === 'KG' && meters != null &&
        <b style={{ color: token.colorPrimaryText }}> · ≈ {formatNumber(meters, 0)} M</b>}</span>;
  };
  const grouped = new Map<string, Stock>();
  for (const row of balances?.data ?? []) {
    const key = row.warehouseId + '|' + (row.uom?.code || unit);
    const prior = grouped.get(key);
    grouped.set(key, { ...row, onHand: Number(prior?.onHand ?? 0) + Number(row.onHand),
      available: Number(prior?.available ?? 0) + Number(row.available) });
  }
  const stores = Array.from(grouped.values());
  const minimum = Number(item?.minimumStockLevel);
  const comparable = unit && balances?.data && stores.every(s => !s.uom?.code || s.uom.code === unit);
  const available = comparable ? stores.reduce((n, row) => n + Number(row.available), 0) : null;
  const low = available != null && minimum > 0 && available <= minimum;
  return <>
    <div className="scan-facts">
      <span>Base unit <b>{unit || '—'}</b></span>
      {item?.category?.name && <span>Category <b>{item.category.name}</b></span>}
      {available != null && <span>Available <b>{quantity(available)}</b></span>}
      {minimum > 0 && <Tag color={low ? token.colorError : token.colorPrimary}>
        {low ? 'Low stock · ' : ''}Minimum {fmt(minimum, unit)}
      </Tag>}
    </div>
    <ReadPanel title="Stock by Store" result={balances}>{() =>
      <Table {...table} dataSource={stores} rowKey={s => s.warehouseId + (s.uom?.code || '')} columns={[
        { title: 'Store / Warehouse', render: (_, s) => s.warehouse?.name || 'Unassigned' },
        { title: 'On Hand', align: 'right', render: (_, s) => quantity(s.onHand, s.uom?.code) },
        { title: 'Available', align: 'right', render: (_, s) => quantity(s.available, s.uom?.code) },
      ]} />}</ReadPanel>
    <ReadPanel title="Recent Store Movements" result={moves}>{rows =>
      <Table {...table} rowKey="id" dataSource={rows} columns={[
        { title: 'Date', render: (_, m) => date(m.transactionDate) },
        { title: 'Store', render: (_, m) => m.warehouse?.name || '—' },
        { title: 'Movement', render: (_, m) => label(m.transactionType) },
        { title: 'Reference', dataIndex: 'referenceNumber' },
        { title: 'Direction', dataIndex: 'direction' },
        { title: 'Quantity', align: 'right', render: (_, m) => quantity(m.quantity, m.uom?.code) },
      ]} />}</ReadPanel>
  </>;
}

type Tool = { id: string; component?: { componentName?: string; expectedLifeQuantity?: Qty };
  installedToolCode: string; newToolDescription?: string; usedByInstalled?: Qty; lifeUnit?: string;
  lifeConversionMissing?: boolean; lifeProgressPct?: Qty; installDate?: string };
type Job = { id: string; jobCardNo: string; currentStatus: string; complaint: string; requestedAt: string;
  machine?: { name?: string; machineCode?: string }; priority?: string; downtimeMinutes?: Qty };
type Run = { id: string; entryDate: string; downtimeHours?: Qty; downtimeReasonText?: string;
  downtimes?: { reason?: string; minutes: number }[] };
const jobsPath = '/master-data/maintenance/job-cards';

export function MachineProfile({ id }: { id: string }) {
  const query = '?machineId=' + encodeURIComponent(id);
  const tools = useRead<Tool[]>('/machine-tooling/active-tools' + query + '&limit=100');
  const jobs = useRead<Job[]>(jobsPath + query + '&limit=100&statuses=OPEN,ASSIGNED,IN_PROGRESS,ON_HOLD,WAITING_FOR_PARTS');
  const runs = useRead<Run[]>('/production/entries' + query + '&limit=10&allDates=true&sortBy=entryDate&sortDir=DESC');
  return <>
    <ReadPanel title="Live Tools & Bearings" result={tools}>{rows =>
      <Table {...table} rowKey="id" dataSource={rows} columns={[
        { title: 'Position / Component', render: (_, t) => <b>{t.component?.componentName || t.newToolDescription || '—'}</b> },
        { title: 'Installed Tool', dataIndex: 'installedToolCode' },
        { title: 'Installed', render: (_, t) => date(t.installDate) },
        { title: 'Current Life Output', render: (_, t) => t.lifeConversionMissing ? 'Conversion unavailable' : fmt(t.usedByInstalled, t.lifeUnit) },
        { title: 'Expected Life', render: (_, t) => fmt(t.component?.expectedLifeQuantity, t.lifeUnit) },
        { title: 'Life Used', render: (_, t) => t.lifeConversionMissing ? '—' : fmt(t.lifeProgressPct, '%') },
      ]} />}</ReadPanel>
    <div className="scan-pair">
      <ReadPanel title="Recent Downtime" result={runs}>{rows => {
        const stopped = rows.filter(r => Number(r.downtimeHours) > 0);
        return <><strong>{fmt(stopped.reduce((n, r) => n + Number(r.downtimeHours), 0), 'h')} · Latest {rows.length} entries</strong>
          {stopped.map(r => <div className="scan-line" key={r.id}>
            <span>{date(r.entryDate)} · {r.downtimes?.map(d => d.reason).filter(Boolean).join(', ') || r.downtimeReasonText || 'Other'}</span>
            <b>{fmt(r.downtimeHours, 'h')}</b></div>)}</>;
      }}</ReadPanel>
      <ReadPanel title="Active Maintenance Job Cards" result={jobs}>{rows => rows.map(j =>
        <div key={j.id} className="scan-line"><div><Link to={'/maintenance/job-cards/' + j.id}>{j.jobCardNo}</Link>
          <div>{j.complaint}</div></div><b>{label(j.currentStatus)}</b></div>)}</ReadPanel>
    </div>
  </>;
}


type DocumentData = Partial<Job> & {
  name?: string; legalName?: string; customerCode?: string; status?: string; phone?: string;
  contactPerson?: string; email?: string; city?: string; currencyCode?: string; creditLimit?: Qty;
  paymentTerms?: string; entryNumber?: string; entryDate?: string; inventoryReferenceId?: string;
  item?: { name?: string; itemCode?: string }; actualQuantity?: Qty; targetQuantity?: Qty;
  scrapQuantity?: Qty; uom?: Unit; machineNo?: string; operatorName?: string;
  shift?: { name?: string }; department?: { name?: string };
};

export function DocumentProfile({ record }: { record: BarcodeLookup }) {
  const job = record.entityType === BarcodeEntityType.JOB_CARD;
  const customer = record.entityType === BarcodeEntityType.CUSTOMER;
  const path = job ? jobsPath : customer ? '/customer/customers' : '/production/entries';
  const result = useRead<DocumentData>(path + '/' + encodeURIComponent(record.entityId));
  return <ReadPanel title={job ? 'Maintenance Job Card' : customer ? 'Customer Profile' : 'Production Entry'} result={result}>
    {d => {
      const fields = job ? [
        ['Job card', d.jobCardNo], ['Status', label(d.currentStatus)], ['Priority', d.priority],
        ['Requested', date(d.requestedAt)], ['Machine', [d.machine?.machineCode, d.machine?.name].filter(Boolean).join(' · ')],
        ['Downtime', fmt(d.downtimeMinutes, 'min')], ['Complaint', d.complaint],
      ] : customer ? [
        ['Customer', d.legalName || d.name], ['Code', d.customerCode], ['Status', label(d.status)],
        ['Contact', d.contactPerson], ['Phone', d.phone], ['Email', d.email], ['City', d.city],
        ['Credit limit', fmt(d.creditLimit, d.currencyCode)], ['Payment terms', d.paymentTerms],
      ] : [
        ['Entry', d.entryNumber], ['Date', date(d.entryDate)], ['Status', label(d.status || (d.inventoryReferenceId ? 'Posted' : 'Draft'))],
        ['Item', [d.item?.itemCode, d.item?.name].filter(Boolean).join(' · ')], ['Machine', d.machineNo],
        ['Department', d.department?.name], ['Shift', d.shift?.name], ['Operator', d.operatorName],
        ['Target', fmt(d.targetQuantity, d.uom?.code)], ['Actual', fmt(d.actualQuantity, d.uom?.code)],
        ['Scrap', fmt(d.scrapQuantity, d.uom?.code)],
      ];
      return <Descriptions column={{ xs: 1, sm: 2, xl: 3 }} items={fields.map(([name, value]) =>
        ({ key: name, label: name, children: <strong>{value || '—'}</strong> }))} />;
    }}
  </ReadPanel>;
}

type Invoice = {
  invoiceNo: string; totalAmount?: Qty; paidAmount?: Qty; outstandingAmount?: Qty; currencyCode?: string;
  items?: { id: string; product?: string; description?: string; itemCode?: string;
    quantity?: Qty; uom?: string; amount?: Qty }[];
};

export function InvoiceAmounts({ invoice }: { invoice: Invoice }) {
  return <>
    <div className="scan-facts">
      <span>Total <b>{fmt(invoice.totalAmount, invoice.currencyCode)}</b></span>
      <span>Outstanding <b>{fmt(invoice.outstandingAmount, invoice.currencyCode)}</b></span>
      <span>Paid <b>{fmt(invoice.paidAmount, invoice.currencyCode)}</b></span>
    </div>
    {!!invoice.items?.length && <Table {...table} rowKey="id" dataSource={invoice.items} columns={[
      { title: 'Item', render: (_, line) => line.product || line.description || line.itemCode || '—' },
      { title: 'Quantity', align: 'right', render: (_, line) => fmt(line.quantity, line.uom) },
      { title: 'Amount', align: 'right', render: (_, line) => fmt(line.amount, invoice.currencyCode) },
    ]} />}
  </>;
}
