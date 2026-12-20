import React, { useEffect, useState } from 'react';
import { Alert, Button, DatePicker, Form, Input, InputNumber, Select } from 'antd';
import type { InputNumberProps } from 'antd';
import { BarcodeOutlined, CameraOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import apiService from '../../services/api';
import BarcodeScanner from '../shared/BarcodeScanner';
import { AdminOverrideBanner } from '../shared/AdminOverrideNotice';
import { formatDecimal } from '../../utils/numberFormat';
import {
  DATE_FORMAT, SalesSheetFrame, SalesStockHint, SheetDivision,
  divisionOptions, unitTotals, useSheetWarehouses, useStockWarehouse,
} from './SalesSheet';

export interface FinishedGood {
  id: string;
  itemCode: string;
  name: string;
  itemType?: string;
  divisionId?: string | null;
  sku?: string | null;
  barcode?: string | null;
  sellingPrice?: number | string | null;
  baseUomId?: string;
  baseUom?: { id?: string; code?: string };
  salesUomId?: string;
  salesUom?: { id?: string; code?: string };
}

export interface InvoiceSheetLine {
  id: string;
  itemId?: string | null;
  itemCode?: string;
  productName: string;
  uomId?: string | null;
  uomCode?: string | null;
  socNumber?: string | null;
  quantity: number;
  price: number;
  discount: number;
  gstRate: number;
  lineTotal: number;
  /** Loaded from a saved invoice: the item is fixed. */
  locked?: boolean;
}

/** Finished goods of a division. A search asks the server, because the first page can miss items. */
export function useFinishedGoods(companyId: string, divisionId: string | undefined, active: boolean) {
  const [items, setItems] = useState<FinishedGood[]>([]);
  const [search, setSearch] = useState('');
  useEffect(() => { setItems([]); }, [companyId, divisionId]);
  useEffect(() => {
    if (!active || !companyId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      apiService.get<{ data: FinishedGood[] }>('/master-data/items',
        { companyId, itemType: 'FINISHED_GOOD', divisionId, search: search || undefined, limit: 200 },
        { signal: controller.signal })
        .then(res => { if (!controller.signal.aborted) setItems(res.data || []); })
        .catch(() => { /* Keep the items already listed. */ });
    }, search ? 300 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, companyId, divisionId, search]);
  return { items: items.filter(item => !divisionId || !item.divisionId || item.divisionId === divisionId), setSearch };
}

export type InvoiceLineField = 'quantity' | 'price' | 'discount' | 'gstRate';

interface Props {
  editing: boolean;
  /** The invoice is past draft: items and quantities are fixed. */
  override: boolean;
  status?: string;
  customers: { id: string; name: string; customerCode?: string; divisionId?: string | null }[];
  customerId?: string;
  /** Name of a saved customer that is not in the customer list. */
  customerName?: string;
  onCustomer: (id: string) => void;
  divisions: SheetDivision[];
  divisionId?: string;
  divisionName?: string | null;
  onDivision: (id: string) => void;
  documentType: string;
  onDocumentType: (type: string) => void;
  date: Dayjs | null;
  onDate: (date: Dayjs | null) => void;
  dueDate: Dayjs | null;
  onDueDate: (date: Dayjs | null) => void;
  terms: string;
  termOptions: { value: string; label: string }[];
  onTerms: (terms: string) => void;
  reference: string;
  onReference: (reference: string) => void;
  notes: string;
  onNotes: (notes: string) => void;
  outstanding: number;
  lines: InvoiceSheetLine[];
  items: FinishedGood[];
  onItemSearch: (text: string) => void;
  onItem: (lineId: string, item: FinishedGood) => void;
  onField: (lineId: string, field: InvoiceLineField, value: number) => void;
  onAddLine: () => void;
  onRemoveLine: (id: string) => void;
  onScan: (raw: string) => void;
  discount: number;
  onDiscount: (amount: number) => void;
  shipping: number;
  onShipping: (amount: number) => void;
  totals: { subtotal: number; discount: number; tax: number; grand: number };
}

const DOCUMENT_NOTES: Record<string, string> = {
  quotation: 'A quotation moves no stock and makes no ledger entry until it is raised as an invoice.',
  proforma: 'A proforma shows estimated charges before shipment and creates no receivable.',
};

export function SalesInvoiceSheetForm(props: Props) {
  const { editing, override, lines, items, divisions, divisionId, totals } = props;
  const [scan, setScan] = useState('');
  const [camera, setCamera] = useState(false);
  const { warehouseId, field: warehouse } = useStockWarehouse(useSheetWarehouses(), divisions, divisionId);
  const quantities = unitTotals(lines.map(l => ({ itemId: l.itemId || l.id, uomCode: l.uomCode || undefined, quantity: l.quantity })));

  return <SalesSheetFrame>
    <AdminOverrideBanner show={override} status={props.status} style={{ marginBottom: 20 }}
      restriction="Items and quantities are fixed because they must match the delivered goods; prices, discounts, GST and dates can be changed. The total cannot go below the amount already paid. When the total changes, the customer ledger entry is restated and a GL adjustment journal is posted." />

    <h3>Invoice details</h3>
    <div className="sheet-fields">
      <Form.Item label="Division" required={!editing} htmlFor="invoice-division">
        <Select id="invoice-division" showSearch optionFilterProp="label" disabled={editing}
          placeholder={editing ? 'Not recorded' : 'Select a division'} value={divisionId} onChange={props.onDivision}
          options={divisionOptions(divisions)} labelRender={({ label }) => label ?? props.divisionName ?? 'Saved division'} />
      </Form.Item>
      <Form.Item label="Customer" required htmlFor="invoice-customer">
        <Select id="invoice-customer" showSearch optionFilterProp="label" placeholder="Select a customer" disabled={override}
          value={props.customerId} onChange={props.onCustomer}
          options={props.customers.filter(c => !divisionId || !c.divisionId || c.divisionId === divisionId).map(c => ({ value: c.id, label: [c.customerCode, c.name].filter(Boolean).join(' · ') }))}
          labelRender={({ label }) => label ?? props.customerName ?? 'Saved customer'} />
      </Form.Item>
      {warehouse}
      <Form.Item label="Document type" required={!editing} htmlFor="invoice-type">
        <Select id="invoice-type" value={props.documentType} onChange={props.onDocumentType} disabled={editing} options={[
          { value: 'invoice', label: 'Invoice' }, { value: 'proforma', label: 'Proforma' }, { value: 'quotation', label: 'Quotation' },
        ]} />
      </Form.Item>
      <Form.Item label="Date" required htmlFor="invoice-date">
        <DatePicker id="invoice-date" format={DATE_FORMAT} allowClear={false} value={props.date} onChange={props.onDate} />
      </Form.Item>
      <Form.Item label="Credit / Payment terms" htmlFor="invoice-terms">
        <Select id="invoice-terms" value={props.terms} onChange={props.onTerms} options={props.termOptions} />
      </Form.Item>
      <Form.Item label="Reference / Customer PO #" htmlFor="invoice-reference" className="sheet-wide">
        <Input id="invoice-reference" maxLength={100} placeholder="e.g. SOC-2026-05827 or PO-8891" value={props.reference}
          onChange={event => props.onReference(event.target.value)} />
      </Form.Item>
      <Form.Item label="Due date" className="sheet-deadline" htmlFor="invoice-due">
        <DatePicker id="invoice-due" format={DATE_FORMAT} value={props.dueDate} onChange={props.onDueDate} />
      </Form.Item>
    </div>
    <div className="sheet-note">
      {DOCUMENT_NOTES[props.documentType] || 'Posting an invoice adds a receivable to the customer ledger. Stock moves with the delivery note.'}
      {' '}The warehouse only sets the stock figures below and is not saved.
    </div>
    {props.outstanding > 0 && <Alert type="warning" showIcon style={{ marginBottom: 24 }}
      message={<>This customer has <strong>Rs {formatDecimal(props.outstanding)}</strong> outstanding on the invoices listed on this page.</>} />}

    <h3>Invoice lines · {String(lines.length).padStart(2, '0')}</h3>
    {!override && <>
      <div className="po-sheet-scan">
        <Input value={scan} prefix={<BarcodeOutlined />} aria-label="Scan a QR code or enter an item code"
          placeholder="Scan a QR code or enter an item code, then press Enter" onChange={event => setScan(event.target.value)}
          onPressEnter={event => {
            event.preventDefault();
            props.onScan(event.currentTarget.value);
            setScan('');
          }} />
        <Button icon={<CameraOutlined />} onClick={() => setCamera(true)}>Camera</Button>
      </div>
      <BarcodeScanner open={camera} onClose={() => setCamera(false)} onScan={props.onScan} title="Scan item barcode or QR code" />
    </>}

    {lines.length === 0 && <div className="po-sheet-empty" style={{ marginBottom: 20 }}>Scan an item or add a line to start.</div>}
    <ol className="po-sheet-lines">
      {lines.map((line, index) => {
        const number = String(index + 1).padStart(2, '0');
        const input = (field: InvoiceLineField, label: string, extra?: InputNumberProps<number>) =>
          <InputNumber<number> min={0} value={line[field]} aria-label={`${label}, line ${number}`} {...extra}
            onChange={value => props.onField(line.id, field, Number(value) || 0)} />;
        return <li key={line.id} className="po-sheet-line">
          <span className="po-sheet-number">{number}</span>
          <div className="po-sheet-item">
            <span className="po-sheet-label">Item</span>
            {line.locked ? <>
              <strong style={{ display: 'block', paddingTop: 10, overflowWrap: 'anywhere' }}>{line.productName}</strong>
              <div className="po-sheet-hint">{[line.itemCode, line.socNumber].filter(Boolean).join(' · ')}</div>
            </> : <Select showSearch filterOption={false} onSearch={props.onItemSearch} placeholder="Select an item"
              aria-label={'Item, line ' + number} popupMatchSelectWidth={false} styles={{ popup: { root: { minWidth: 340 } } }}
              notFoundContent="No matching finished goods" value={line.itemId || undefined}
              labelRender={() => line.productName || line.itemCode}
              onOpenChange={open => { if (!open) props.onItemSearch(''); }}
              onChange={id => {
                const item = items.find(i => i.id === id);
                if (item) props.onItem(line.id, item);
              }}
              options={items.map(i => ({ value: i.id, label: `${i.name} · ${i.itemCode}` }))} />}
          </div>
          <div>
            <span className="po-sheet-label">Quantity</span>
            {input('quantity', 'Quantity', { disabled: override, addonAfter: line.uomCode || undefined })}
          </div>
          <div>
            <span className="po-sheet-label">Rate (PKR)</span>
            {input('price', 'Rate', { precision: 2 })}
          </div>
          <div className="po-sheet-amount">
            <span className="po-sheet-label">Amount (PKR)</span>
            <strong>{formatDecimal(line.lineTotal)}</strong>
            <div className="po-sheet-hint">Includes GST</div>
          </div>
          <Button className="po-sheet-remove" type="text" danger icon={<DeleteOutlined />} disabled={override}
            aria-label={'Remove line ' + number} onClick={() => props.onRemoveLine(line.id)} />
          <div className="po-sheet-discount">
            <span className="po-sheet-label">Discount (PKR)</span>
            {input('discount', 'Discount', { precision: 2 })}
          </div>
          <div className="po-sheet-tax">
            <span className="po-sheet-label">GST</span>
            <Select value={line.gstRate} aria-label={'GST, line ' + number} onChange={value => props.onField(line.id, 'gstRate', value)}
              options={Array.from(new Set([18, 0, line.gstRate])).map(rate => ({ value: rate, label: rate ? `${rate}%` : '0% (Exempt)' }))} />
          </div>
          {line.itemId && !line.locked && <SalesStockHint key={line.itemId} warehouseId={warehouseId} customerId={props.customerId}
            line={{ itemId: line.itemId, itemCode: line.itemCode, uomCode: line.uomCode || undefined, quantity: line.quantity }} />}
        </li>;
      })}
    </ol>

    <div className="po-sheet-summary">
      <div className="po-sheet-actions">
        <Button icon={<PlusOutlined />} disabled={override} onClick={props.onAddLine}>Add Line</Button>
      </div>
      <dl className="po-sheet-totals">
        {quantities.length > 0 && <><dt>Quantity</dt><dd>{quantities.join(' · ')}</dd></>}
        <dt>Subtotal</dt><dd>Rs {formatDecimal(totals.subtotal)}</dd>
        {totals.discount > 0 && <><dt>Discount</dt><dd>- Rs {formatDecimal(totals.discount)}</dd></>}
        <dt>Sales tax (GST)</dt><dd>Rs {formatDecimal(totals.tax)}</dd>
        {props.shipping > 0 && <><dt>Freight</dt><dd>Rs {formatDecimal(props.shipping)}</dd></>}
        <dt className="po-sheet-grand">Grand total</dt>
        <dd className="po-sheet-grand">Rs {formatDecimal(totals.grand)}</dd>
      </dl>
    </div>

    <h3>Adjustments & notes</h3>
    <div className="sheet-fields">
      <Form.Item label="Overall discount (PKR)" htmlFor="invoice-discount">
        <InputNumber id="invoice-discount" min={0} precision={2} value={props.discount}
          onChange={value => props.onDiscount(Number(value) || 0)} />
      </Form.Item>
      {!editing && <Form.Item label="Freight / Shipping (PKR)" htmlFor="invoice-shipping">
        <InputNumber id="invoice-shipping" min={0} precision={2} value={props.shipping}
          onChange={value => props.onShipping(Number(value) || 0)} />
      </Form.Item>}
    </div>
    <Form.Item label="Billing address / Instructions" htmlFor="invoice-notes">
      <Input.TextArea id="invoice-notes" rows={2} placeholder="Billing address, gate pass or transport details" value={props.notes}
        onChange={event => props.onNotes(event.target.value)} />
    </Form.Item>
  </SalesSheetFrame>;
}
