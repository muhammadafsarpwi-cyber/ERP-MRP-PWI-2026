import React, { useState } from 'react';
import { App, Button, DatePicker, Form, Input, InputNumber, Segmented, Select } from 'antd';
import type { FormInstance } from 'antd';
import { BarcodeOutlined, CameraOutlined, DeleteOutlined } from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import BarcodeScanner from '../shared/BarcodeScanner';
import { useItemScan } from '../shared/itemScan';
import { formatDecimal } from '../../utils/numberFormat';
import { StockHint } from './EngineeringSheetForm';
import { DivisionStoreFields, ProcurementSheetFrame } from './ProcurementSheet';
import type { SheetDivision, SheetOption, SheetStore } from './ProcurementSheet';

export interface InvoiceLineRow {
  key: string;
  poLineId?: string;
  grnLineId?: string;
  itemId: string;
  itemCode?: string;
  itemName: string;
  uomId: string;
  uomCode: string;
  invoicedQty: number;
  unitPrice: number;
  taxPercent: number;
  lineTotal: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** The same rounding and tax rule the server applies: the invoice tax rate counts only when no line carries tax. */
function invoiceTotals(lines: InvoiceLineRow[], taxPercent: number, discount: number) {
  let subtotal = 0;
  let lineTax = 0;
  for (const line of lines) {
    const net = round2(line.invoicedQty * line.unitPrice);
    subtotal += net;
    lineTax += round2(net * line.taxPercent / 100);
  }
  const tax = lineTax > 0 ? lineTax : subtotal * taxPercent / 100;
  return { subtotal, tax, discount, grand: subtotal + tax - discount };
}

interface Props {
  form: FormInstance;
  active: boolean;
  companyId: string;
  orders: SheetOption[];
  onOrder: (id?: string) => void;
  receipts: SheetOption[];
  onReceipt: (id?: string) => void;
  suppliers: SheetOption[];
  divisions: SheetDivision[];
  onDivision: (id: string) => void;
  stores: SheetStore[];
  lines: InvoiceLineRow[];
  /** Every line of the linked order or receipt, including those removed from the invoice. */
  sourceLines: InvoiceLineRow[];
  onLine: (key: string, field: 'invoicedQty' | 'unitPrice' | 'taxPercent', value: number) => void;
  onRestore: (lines: InvoiceLineRow[]) => void;
  onRemove: (key: string) => void;
}

export function PurchaseInvoiceSheetForm(props: Props) {
  const { form, active, lines, sourceLines } = props;
  const { message } = App.useApp();
  const [scan, setScan] = useState('');
  const [camera, setCamera] = useState(false);
  const currency: string = Form.useWatch('currencyCode', form) || 'PKR';
  const warehouseId = Form.useWatch('warehouseId', form);
  const date: Dayjs | undefined = Form.useWatch('invoiceDate', form);
  const totals = invoiceTotals(lines, Number(Form.useWatch('taxPercent', form)) || 0,
    Number(Form.useWatch('discountAmount', form)) || 0);
  const money = currency === 'PKR' ? 'Rs' : currency;
  const dateText = date ? 'Invoiced ' + date.format('DD MMM YYYY') : 'Invoice date not specified';

  // An invoice can only bill items of its purchase order, so a scan finds a line or brings back a removed one.
  const scanItem = useItemScan({
    scope: [props.companyId, active, sourceLines[0]?.key].join(':'), companyId: props.companyId, catalogOnly: true,
    catalog: sourceLines.map(line => ({ id: line.itemId, itemCode: line.itemCode || '', name: line.itemName })),
    warn: text => message.warning(text),
    accept: item => {
      const removed = sourceLines.filter(s => s.itemId === item.id && !lines.some(l => l.key === s.key));
      if (removed.length) {
        props.onRestore(removed);
        message.success('Added ' + item.name);
        return;
      }
      const index = lines.findIndex(line => line.itemId === item.id);
      message.info(`${item.name} is already on line ${String(index + 1).padStart(2, '0')}`);
    },
  });
  const onScan = (raw: string) => {
    if (sourceLines.length) scanItem(raw);
    else if (raw.trim()) message.warning('Select a purchase order or goods receipt before scanning items.');
  };

  return <ProcurementSheetFrame form={form} currency={currency}>
    <h3>Invoice details</h3>
    <div className="sheet-fields">
      <DivisionStoreFields form={form} onDivision={props.onDivision} divisions={props.divisions} stores={props.stores}
        storeNote="Used for the stock check only. An invoice does not move stock." />
      <Form.Item name="invoiceCode" label="Invoice code"
        rules={[{ required: true, whitespace: true, message: 'Enter an invoice code.' }]}>
        <Input placeholder="e.g. INV-SPD-20261225-0001" style={{ fontWeight: 700 }} />
      </Form.Item>
      <Form.Item name="supplierInvoiceNumber" label="Supplier bill number"
        rules={[{ required: true, whitespace: true, message: 'Enter the supplier bill number.' }]}>
        <Input placeholder="Number printed on the supplier bill" />
      </Form.Item>
      <Form.Item name="poId" label="Purchase order" rules={[{ required: true, message: 'Select a purchase order.' }]}>
        <Select showSearch allowClear optionFilterProp="label" placeholder="Select a PO to load its items"
          options={props.orders} onChange={props.onOrder}
          labelRender={({ label }) => label ?? 'Order from the goods receipt'} />
      </Form.Item>
      <Form.Item name="grnId" label="Goods receipt (GRN)">
        <Select showSearch allowClear optionFilterProp="label" placeholder="Select the GRN being billed"
          options={props.receipts} onChange={props.onReceipt} />
      </Form.Item>
      <Form.Item name="supplierId" label="Supplier" rules={[{ required: true, message: 'Select a supplier.' }]}>
        <Select showSearch optionFilterProp="label" placeholder="Select a supplier" options={props.suppliers}
          labelRender={({ label }) => label ?? 'Supplier from the linked document'} />
      </Form.Item>
      <Form.Item name="purchaseType" label="Origin" initialValue="LOCAL">
        <Segmented block options={[{ label: 'Local', value: 'LOCAL' }, { label: 'Import', value: 'IMPORT' }]} />
      </Form.Item>
      <Form.Item name="invoiceDate" label="Invoice date"><DatePicker format="DD/MM/YYYY" /></Form.Item>
      <Form.Item name="currencyCode" label="Currency" rules={[{ required: true, message: 'Select the currency.' }]}>
        <Select options={['PKR', 'USD', 'CNY', 'EUR', 'GBP'].map(value => ({ value, label: value }))} />
      </Form.Item>
      <Form.Item name="subtotal" label={'Subtotal (' + currency + ')'} rules={[{ required: true, message: 'Enter the subtotal.' }]}>
        <InputNumber min={0} readOnly={lines.length > 0} />
      </Form.Item>
      <Form.Item name="taxPercent" label="GST % when lines have none"><InputNumber min={0} max={100} /></Form.Item>
      <Form.Item name="discountAmount" label={'Discount (' + currency + ')'}><InputNumber min={0} /></Form.Item>
      <Form.Item className="sheet-deadline" name="dueDate" label="Payment due date"><DatePicker format="DD/MM/YYYY" /></Form.Item>
    </div>

    <h3>Invoice lines · {String(lines.length).padStart(2, '0')}</h3>
    <div className="po-sheet-scan">
      <Input value={scan} prefix={<BarcodeOutlined />} aria-label="Scan a QR code or enter an item code"
        placeholder="Scan a QR code or enter an item code, then press Enter" onChange={event => setScan(event.target.value)}
        onPressEnter={event => {
          event.preventDefault();
          onScan(event.currentTarget.value);
          setScan('');
        }} />
      <Button icon={<CameraOutlined />} onClick={() => setCamera(true)}>Camera</Button>
    </div>
    <BarcodeScanner open={camera && active} onClose={() => setCamera(false)} onScan={onScan} title="Scan item barcode or QR code" />

    {lines.length === 0 && <div className="po-sheet-empty" style={{ marginBottom: 20 }}>
      Select a purchase order or goods receipt to load its items.
    </div>}
    <ol className="po-sheet-lines">
      {lines.map((line, index) => {
        const number = String(index + 1).padStart(2, '0');
        return <li key={line.key} className="po-sheet-line">
          <span className="po-sheet-number">{number}</span>
          <div className="po-sheet-item">
            <span className="po-sheet-label">Item</span>
            <strong style={{ display: 'block', paddingTop: 10, overflowWrap: 'anywhere' }}>{line.itemName}</strong>
          </div>
          <div>
            <span className="po-sheet-label">Quantity</span>
            <InputNumber min={0} value={line.invoicedQty} addonAfter={line.uomCode} aria-label={'Quantity, line ' + number}
              onChange={value => props.onLine(line.key, 'invoicedQty', Number(value || 0))} />
          </div>
          <div>
            <span className="po-sheet-label">Rate ({currency})</span>
            <InputNumber min={0} value={line.unitPrice} aria-label={'Rate, line ' + number}
              onChange={value => props.onLine(line.key, 'unitPrice', Number(value || 0))} />
          </div>
          <div className="po-sheet-amount">
            <span className="po-sheet-label">Amount ({currency})</span>
            <strong>{formatDecimal(line.lineTotal)}</strong>
          </div>
          <Button className="po-sheet-remove" type="text" danger icon={<DeleteOutlined />}
            aria-label={'Remove line ' + number} onClick={() => props.onRemove(line.key)} />
          <div className="po-sheet-tax">
            <span className="po-sheet-label">GST %</span>
            <InputNumber min={0} max={100} value={line.taxPercent} aria-label={'GST, line ' + number}
              onChange={value => props.onLine(line.key, 'taxPercent', Number(value || 0))} />
          </div>
          {active && <StockHint key={line.itemId + ':' + warehouseId} warehouse={warehouseId} date={dateText} verb="invoiced"
            line={{ itemId: line.itemId, itemCode: line.itemCode, uomCode: line.uomCode, quantity: line.invoicedQty }} />}
        </li>;
      })}
    </ol>

    <div className="po-sheet-summary" style={{ justifyContent: 'flex-end' }}>
      <dl className="po-sheet-totals">
        <dt>Subtotal</dt><dd>{money} {formatDecimal(totals.subtotal)}</dd>
        <dt>GST</dt><dd>{money} {formatDecimal(totals.tax)}</dd>
        <dt>Discount</dt><dd>- {money} {formatDecimal(totals.discount)}</dd>
        <dt className="po-sheet-grand">Grand total</dt><dd className="po-sheet-grand">{money} {formatDecimal(totals.grand)}</dd>
      </dl>
    </div>

    <Form.Item name="notes" label="Notes"><Input.TextArea rows={2} placeholder="Remarks for accounts or the approver" /></Form.Item>
  </ProcurementSheetFrame>;
}
