import { Workspace, quantities } from './ProfileWorkspace';
import React, { useEffect, useState } from 'react';
import { Alert, Card, Descriptions, Empty, Skeleton, Table, Tag, theme } from 'antd';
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
export function useRead<T>(url?: string) {
  const [result, setResult] = useState<{ url: string; data?: T; total?: number; failed?: boolean }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    apiService.get<{ data?: T; total?: number }>(url, {}, { silent: true, signal: controller.signal })
      .then(response => {
        if (!controller.signal.aborted) setResult({ url, total: response.total, data: 'data' in response ? response.data : response as T });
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
  const [page, setPage] = useState(1);
  const moves = useRead<Movement[]>(base + '/stock-ledger?limit=25&offset=' + (page - 1) * 25);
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
  const onHand = comparable ? stores.reduce((n, row) => n + Number(row.onHand), 0) : null;
  return <Workspace metrics={[
    ['Total Stock on Hand', onHand !== null ? quantity(onHand) : balances?.data && quantities(stores.map(s => ({ value: s.onHand, unit: s.uom?.code }))), item?.category?.name],
    ['Active Stores', balances?.data && new Set(stores.map(row => row.warehouseId)).size, 'Warehouses with active balances'],
    ['Stock Health', available == null ? undefined : minimum > 0 ? low ? 'Reorder' : 'Healthy' : 'No minimum', minimum > 0 && 'Minimum ' + fmt(minimum, unit)],
    ['Recent Store Transactions', moves?.total == null ? moves?.data?.length : Math.min(25, moves.total),
      moves?.total == null ? 'Latest 25 records' : 'Latest ' + Math.min(25, moves.total) + ' of ' + fmt(moves.total)],
  ]} tabs={[{ key: 'stock', label: 'Warehouse-Wise Stock', children: <>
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
    </> }, { key: 'moves', label: 'Store Movements', children:
    <ReadPanel title="Recent Store Movements" result={moves}>{rows =>
      <Table {...table} rowKey="id" dataSource={rows}
        pagination={{ current: page, pageSize: 25, total: moves?.total, showSizeChanger: false, onChange: setPage }}
        columns={[
        { title: 'Date', render: (_, m) => date(m.transactionDate) },
        { title: 'Store', render: (_, m) => m.warehouse?.name || '—' },
        { title: 'Movement', render: (_, m) => label(m.transactionType) },
        { title: 'Reference', dataIndex: 'referenceNumber' },
        { title: 'Direction', dataIndex: 'direction' },
        { title: 'Quantity', align: 'right', render: (_, m) => quantity(m.quantity, m.uom?.code) },
      ]} />}</ReadPanel>
    }]} />;
}

export type Tool = { id: string; component?: { componentName?: string; expectedLifeQuantity?: Qty };
  installedToolCode: string; newToolDescription?: string; usedByInstalled?: Qty; lifeUnit?: string;
  lifeConversionMissing?: boolean; lifeProgressPct?: Qty; installDate?: string };
type Job = { id: string; jobCardNo: string; currentStatus: string; complaint: string; requestedAt: string;
  machine?: { name?: string; machineCode?: string }; priority?: string; downtimeMinutes?: Qty };
const jobsPath = '/master-data/maintenance/job-cards';

export function LiveTools({ tools }: { tools?: { data?: Tool[]; failed?: boolean } }) {
  return (
    <ReadPanel title="Live Tools & Bearings" result={tools}>{rows =>
      <Table {...table} rowKey="id" dataSource={rows} columns={[
        { title: 'Position / Component', render: (_, t) => <b>{t.component?.componentName || t.newToolDescription || '—'}</b> },
        { title: 'Installed Tool', dataIndex: 'installedToolCode' },
        { title: 'Installed', render: (_, t) => date(t.installDate) },
        { title: 'Current Life Output', render: (_, t) => t.lifeConversionMissing ? 'Conversion unavailable' : fmt(t.usedByInstalled, t.lifeUnit) },
        { title: 'Expected Life', render: (_, t) => fmt(t.component?.expectedLifeQuantity, t.lifeUnit) },
        { title: 'Life Used', render: (_, t) => t.lifeConversionMissing ? '—' : fmt(t.lifeProgressPct, '%') },
      ]} />}</ReadPanel>
  );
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
  const d = result?.data;
  const details = (<ReadPanel title={job ? 'Maintenance Job Card' : customer ? 'Customer Profile' : 'Production Entry'} result={result}>
    {d => {
      const fields = job ? [
        ['Job card', d.jobCardNo], ['Status', label(d.currentStatus)], ['Priority', d.priority],
        ['Requested', date(d.requestedAt)],
        ['Downtime', fmt(d.downtimeMinutes, 'min')],
      ] : customer ? [
        ['Customer', d.legalName || d.name], ['Code', d.customerCode], ['Status', label(d.status)],
        ['Contact', d.contactPerson], ['Phone', d.phone], ['Email', d.email], ['City', d.city],
        ['Credit limit', fmt(d.creditLimit, d.currencyCode)], ['Payment terms', d.paymentTerms],
      ] : [
        ['Entry', d.entryNumber], ['Date', date(d.entryDate)], ['Status', label(d.status || (d.inventoryReferenceId ? 'Posted' : 'Draft'))],
        ['Item', [d.item?.itemCode, d.item?.name].filter(Boolean).join(' · ')],
        ['Target', fmt(d.targetQuantity, d.uom?.code)], ['Actual', fmt(d.actualQuantity, d.uom?.code)],
        ['Scrap', fmt(d.scrapQuantity, d.uom?.code)],
      ];
      return <Descriptions column={{ xs: 1, sm: 2, xl: 3 }} items={fields.map(([name, value]) =>
        ({ key: name, label: name, children: <strong>{value || '—'}</strong> }))} />;
    }}
  </ReadPanel>);
  if (customer) return <PartyProfile id={record.entityId} customer details={details} />;
  return <Workspace metrics={job ? [
    ['Job Card', d?.jobCardNo], ['Status', label(d?.currentStatus)], ['Priority', d?.priority], ['Downtime', fmt(d?.downtimeMinutes, 'min')],
  ] : [
    ['Actual Output', fmt(d?.actualQuantity, d?.uom?.code)], ['Target', fmt(d?.targetQuantity, d?.uom?.code)],
    ['Scrap', fmt(d?.scrapQuantity, d?.uom?.code)], ['Status', d && (d.status || (d.inventoryReferenceId ? 'Posted' : 'Draft'))],
  ]} tabs={[{ key:'record', label:job ? 'Job Card' : 'Production Entry', children: details },
    { key: 'context', label: job ? 'Machine & Fault' : 'Shift & Operator',
      children: <Descriptions column={1} items={(job
        ? [['Machine', [d?.machine?.machineCode, d?.machine?.name].filter(Boolean).join(' / ')], ['Complaint', d?.complaint], ['Requested', date(d?.requestedAt)]]
        : [['Machine', d?.machineNo], ['Department', d?.department?.name], ['Shift', d?.shift?.name], ['Operator', d?.operatorName]])
        .map(([name, value]) => ({ key: name, label: name, children: value || '-' }))} /> }]} />;
}

type Invoice = {
  invoiceNo: string; totalAmount?: Qty; paidAmount?: Qty; outstandingAmount?: Qty; currencyCode?: string;
  items?: { id: string; product?: string; description?: string; itemCode?: string;
    quantity?: Qty; uom?: string; amount?: Qty }[];
};

export function InvoiceAmounts({ invoice, details }: { invoice: Invoice & { status?: string }; details: React.ReactNode }) {
  return <Workspace metrics={[
    ['Invoice Total', fmt(invoice.totalAmount, invoice.currencyCode)], ['Paid', fmt(invoice.paidAmount, invoice.currencyCode)],
    ['Outstanding', fmt(invoice.outstandingAmount, invoice.currencyCode)], ['Status', label(invoice.status)],
  ]} tabs={[{ key: 'invoice', label:'Invoice Details', children: details }, { key:'items', label:'Invoice Items', children: <>
    {!invoice.items?.length ? <Empty description="No invoice items available." /> : <Table {...table} rowKey="id" dataSource={invoice.items} columns={[
      { title: 'Item', render: (_, line) => line.product || line.description || line.itemCode || '—' },
      { title: 'Quantity', align: 'right', render: (_, line) => fmt(line.quantity, line.uom) },
      { title: 'Amount', align: 'right', render: (_, line) => fmt(line.amount, invoice.currencyCode) },
    ]} />}
  </> }]} />;
}

type Entry = { id?: string; transactionDate?: string; date?: string; documentNumber: string; documentType?: string;
  type?: string; debit: Qty; credit: Qty; balance?: Qty; runningBalance?: Qty; currency?: string };
type Ledger = { entries: Entry[]; customer?: {currencyCode?: string}; baseCurrency?: string; closingBalance?: Qty;
  summary?: { balanceDue?: Qty; totalInvoiced?: Qty; totalPaid?: Qty } };

export function PartyProfile({ id, customer = false, details }: { id: string; customer?: boolean; details: React.ReactNode }) {
  const result = useRead<Ledger>(customer ? '/customer/customers/' + id + '/statement' : '/procurement/suppliers/' + id + '/ledger');
  const data = result?.data;
  const rows = data?.entries || [];
  const unit = data?.customer?.currencyCode || data?.baseCurrency;
  const mixed = customer && new Set(rows.map(r => r.currency || unit)).size > 1;
  const invoices = rows.filter(r => ['SALES_INVOICE', 'INVOICE'].includes(r.documentType || r.type || ''));
  const total = (value?: Qty) => mixed ? 'Multiple currencies' : fmt(value, unit);
  const amounts = customer && data ? {
    totalInvoiced: invoices.reduce((n, r) => n + Number(r.debit) - Number(r.credit), 0),
    totalPaid: rows.filter(r => ['CUSTOMER_PAYMENT','ADVANCE_RECEIPT'].includes(r.documentType || ''))
      .reduce((n, r) => n + Number(r.credit) - Number(r.debit), 0),
    balanceDue: data.closingBalance,
  } : data?.summary;
  return <Workspace metrics={[
    ['Total Invoiced', total(amounts?.totalInvoiced)], [customer ? 'Received' : 'Paid', total(amounts?.totalPaid)],
    ['Closing Balance', total(amounts?.balanceDue)], ['Invoice Entries', data && invoices.length],
  ]} tabs={[{ key:'ledger', label:'Invoices & Ledger', children:
    <ReadPanel title="Account Activity" result={result}>{() =>
      <Table<Entry> {...table} pagination={{ pageSize: 15 }} dataSource={rows.map((r,i) => ({ ...r, id:r.id || String(i) }))} rowKey="id"
        columns={[
          { title:'Date', render: (_, r) => date(r.transactionDate || r.date) },
          { title:'Reference', dataIndex:'documentNumber' },
          { title:'Type', render: (_, r) => label(r.documentType || r.type) },
          { title:'Debit', align:'right', render: (_, r) => fmt(r.debit, r.currency || unit) },
          { title:'Credit', align:'right', render: (_, r) => fmt(r.credit, r.currency || unit) },
          { title:'Balance', align:'right', render: (_, r) => mixed ? '—' : fmt(r.runningBalance ?? r.balance, unit) },
        ]} />}</ReadPanel> }, {key:'details',label:customer ? 'Customer Details' : 'Supplier Details',children:details}]} />;
}

export function EmployeeProfile({ id }: { id:string }) {
  const result = useRead<{ employeeCode:string; department?:{name:string}; designation?:{name:string};
    status:string; joinDate:string; phone?:string; email?:string }>('/hr/employees/' + id);
  const d = result?.data;
  return <Workspace metrics={[
    ['Employee Code',d?.employeeCode], ['Status',label(d?.status)], ['Department',d?.department?.name], ['Joined',date(d?.joinDate)],
  ]} tabs={[{key:'role',label:'Employment',children:<ReadPanel title="Assignment" result={result}>{row =>
    <Descriptions items={[{key:'role',label:'Designation',children:row.designation?.name || '—'},
      {key:'department',label:'Department',children:row.department?.name || '—'}]} />}</ReadPanel>},
    {key:'contact',label:'Contact Details',children:<Descriptions items={[{key:'phone',label:'Phone',children:d?.phone || '—'},
      {key:'email',label:'Email',children:d?.email || '—'}]} />}]} />;
}

export function WarehouseProfile({ id }: { id: string }) {
  const result = useRead<{ name: string; warehouseCode: string; warehouseType: string; status: string;
    address?: string; city?: string; country?: string }>('/warehouses/' + id);
  const d = result?.data;
  return <Workspace metrics={[
    ['Warehouse Code', d?.warehouseCode], ['Type', label(d?.warehouseType)], ['Status', label(d?.status)], ['City', d?.city],
  ]} tabs={[
    { key: 'warehouse', label: 'Warehouse Details', children: <ReadPanel title="Warehouse" result={result}>
      {row => <Descriptions items={[{key:'name',label:'Name',children:row.name},
        {key:'code',label:'Code',children:row.warehouseCode}]} />}</ReadPanel> },
    { key: 'location', label: 'Location', children: <Descriptions items={[
      {key:'address',label:'Address',children:d?.address || '—'}, {key:'city',label:'City',children:d?.city || '—'},
      {key:'country',label:'Country',children:d?.country || '—'}]} /> },
  ]} />;
}
