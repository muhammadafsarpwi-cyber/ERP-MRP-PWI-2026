import React, { useState } from 'react';
import { Alert, Button, ConfigProvider, DatePicker, Form, Input, InputNumber, Segmented, Select, Spin, theme } from 'antd';
import type { FormInstance } from 'antd';
import { BarcodeOutlined, CameraOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import BarcodeScanner from '../shared/BarcodeScanner';
import { formatDecimal } from '../../utils/numberFormat';
import { StockHint } from './EngineeringSheetForm';
import './EngineeringSheetForm.css';

export interface PoSheetLine {
  id: string;
  itemId?: string;
  itemCode?: string;
  itemName?: string;
  uomId?: string;
  uomCode?: string;
  uomName?: string;
  quantity: number;
  /** Last known rate of the item, always in PKR. */
  previousRate?: number;
  unitPrice: number;
  gstPercent: number;
  lineTotal: number;
}

interface Option { value: string; label: React.ReactNode }
type Origin = 'LOCAL' | 'IMPORT';

export function PurchaseOrderSheetTitle({ form, editing }: { form: FormInstance; editing: boolean }) {
  const { token } = theme.useToken();
  const code = Form.useWatch('poCode', form);
  return <div className="sheet-title" style={{ fontVariantNumeric: 'tabular-nums', lineHeight: 1.3 }}>
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.1em', color: token.colorTextSecondary }}>
      PURCHASE ORDER · {editing ? 'EDIT' : 'NEW'}
    </div>
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorText }}>{code || 'Purchase order'}</div>
  </div>;
}

interface Props {
  form: FormInstance;
  active: boolean;
  editing: boolean;
  /** The order is past draft, so this edit is an audited override. */
  override: boolean;
  onValuesChange: (changed: Record<string, unknown>) => void;
  numberLoading: boolean;
  onNumberInput: (value: string) => void;
  divisions: { id: string; code?: string; name: string }[];
  defaultDivisionId: string;
  quotationId?: string;
  suppliers: Option[];
  /** Only the warehouses of the selected division. */
  warehouses: Option[];
  /** Name of a saved warehouse that is outside the selected division. */
  warehouseName: (id: string) => string | undefined;
  quotations: Option[];
  onQuotation: (id: string | null) => void;
  requisitions: Option[];
  requisitionId?: string;
  onRequisition: (id: string | null) => void;
  origin: Origin;
  onOrigin: (origin: Origin) => void;
  onCurrency: (currency: string) => void;
  importStages: Option[];
  onDiscount: (percent: number) => void;
  taxRate: number;
  onTaxRate: (percent: number) => void;
  lines: PoSheetLine[];
  products: (Option & { name?: string })[];
  minQuantity: number;
  onLine: (id: string, field: keyof PoSheetLine, value: unknown) => void;
  onAddLine: () => void;
  onRemoveLine: (id: string) => void;
  onFillLowStock: () => void;
  onScan: (raw: string) => void;
  /** Undefined until an import order has a currency. */
  currency?: string;
  rateHint: (line: PoSheetLine) => React.ReactNode;
  totals: { subtotal: number; tax: number; discount: number; grand: number };
}

function RateChange({ line }: { line: PoSheetLine }) {
  const { token } = theme.useToken();
  const previous = Number(line.previousRate) || 0;
  if (!previous) return null;
  const change = Number(line.unitPrice || 0) - previous;
  return <div className="po-sheet-hint">
    Last Rs {formatDecimal(previous)}
    {change !== 0 && <strong style={{ color: change > 0 ? token.colorErrorText : token.colorSuccessText }}>
      {' '}{change > 0 ? '▲' : '▼'} {formatDecimal(Math.abs(change))}
    </strong>}
  </div>;
}

export function PurchaseOrderSheetForm(props: Props) {
  const { form, active, editing, origin, lines, currency, totals, taxRate } = props;
  const { token } = theme.useToken();
  const [scan, setScan] = useState('');
  const [camera, setCamera] = useState(false);
  const warehouseId = Form.useWatch('warehouseId', form);
  const formCurrency = Form.useWatch('currencyCode', form);
  const delivery: Dayjs | undefined = Form.useWatch('expectedDeliveryDate', form);
  const deliveryText = delivery ? 'Expected ' + delivery.format('DD MMM YYYY') : 'Delivery not specified';
  const money = currency === 'PKR' ? 'Rs' : currency || '';
  const unit = currency ? ' (' + currency + ')' : '';

  const variables = {
    '--sheet-border': token.colorBorderSecondary, '--sheet-muted': token.colorTextSecondary,
    '--sheet-text': token.colorText, '--sheet-paper': token.colorBgContainer,
    '--sheet-focus': token.colorWarning, '--sheet-gold': token.colorWarningBorder,
    '--sheet-warm': token.colorWarningBg, '--sheet-accent': token.colorPrimary,
    '--sheet-solid': token.colorTextLightSolid, '--sheet-tint': token.colorFillAlter,
  } as React.CSSProperties;
  const focus = { activeBorderColor: token.colorWarning, activeShadow: '0 0 0 3px ' + token.colorWarningBg };
  const date = <DatePicker format="DD/MM/YYYY" />;

  return <ConfigProvider theme={{
    token: { controlHeight: 42, borderRadius: 8 }, components: { Input: focus, InputNumber: focus },
  }}>
    <Form form={form} layout="vertical" className="engineering-sheet" style={variables} onValuesChange={props.onValuesChange}>
      {props.override && <Alert type="warning" showIcon style={{ marginBottom: 20 }} message="Admin override"
        description="This order is already confirmed. Saving recalculates its totals and receiving balances and is recorded in the audit log. Quantities cannot go below what has been received." />}

      <h3>Order details</h3>
      <div className="sheet-fields">
        <Form.Item name="divisionId" label="Division" initialValue={props.defaultDivisionId}
          rules={[{ required: true, message: 'Select a division.' }]}>
          <Select showSearch optionFilterProp="label" placeholder="Select a division" options={props.divisions.map(d => ({
            value: d.id, label: [d.code, d.name].filter(Boolean).join(' · '),
          }))} />
        </Form.Item>
        <Form.Item name="supplierId" label="Supplier" rules={[{ required: true, message: 'Select a supplier.' }]}>
          <Select showSearch optionFilterProp="label" placeholder="Select a supplier" options={props.suppliers} />
        </Form.Item>
        {!editing && <>
          <Form.Item label="Fill from quotation">
            <Select allowClear showSearch optionFilterProp="label" placeholder="Select a quotation"
              value={props.quotationId} onChange={value => props.onQuotation(value ?? null)} options={props.quotations} />
          </Form.Item>
          <Form.Item label="Fill from requisition">
            <Select allowClear showSearch optionFilterProp="label" placeholder="Select a requisition of this division"
              value={props.requisitionId} onChange={value => props.onRequisition(value ?? null)} options={props.requisitions} />
          </Form.Item>
        </>}
        <Form.Item name="poCode" label="PO number" rules={[{ max: 50, message: 'Use at most 50 characters.' }]}
          normalize={(value: unknown) => typeof value === 'string' ? value.toUpperCase() : value}>
          <Input maxLength={50} placeholder="Numbered automatically when blank" style={{ fontWeight: 700 }}
            suffix={props.numberLoading ? <Spin size="small" /> : <span />}
            onChange={event => props.onNumberInput(event.target.value)} />
        </Form.Item>
        <Form.Item name="orderDate" label="Date" rules={[{ required: true, message: 'Select the order date.' }]}>{date}</Form.Item>
        <Form.Item name="expectedDeliveryDate" label="Expected delivery">{date}</Form.Item>
        <Form.Item name="supplierBillNo" label="Supplier bill no">
          <Input maxLength={100} placeholder="Invoice number from the supplier" />
        </Form.Item>
        <Form.Item name="discountPercent" label="Discount %">
          <InputNumber min={0} max={100} onChange={value => props.onDiscount(Number(value) || 0)} />
        </Form.Item>
        <Form.Item name="paymentDue" label="Payment due">{date}</Form.Item>
        <Form.Item name="warehouseId" label="Target warehouse / Store">
          <Select allowClear showSearch optionFilterProp="label" placeholder="Select a warehouse"
            notFoundContent="No warehouses for this division" options={props.warehouses}
            labelRender={({ label, value }) => label ?? props.warehouseName(String(value)) ?? 'Saved warehouse'} />
        </Form.Item>
        <Form.Item name="purchaseOrigin" label="Purchase origin" initialValue="LOCAL">
          <Segmented block onChange={value => props.onOrigin(value as Origin)}
            options={[{ label: 'Local Purchase', value: 'LOCAL' }, { label: 'Import Purchase', value: 'IMPORT' }]} />
        </Form.Item>
      </div>

      {origin === 'IMPORT' && <>
        <h3>Import shipment</h3>
        <div className="sheet-fields">
          <Form.Item name="currencyCode" label="Currency" rules={[{ required: true, message: 'Select the currency.' }]}>
            <Select placeholder="Currency of the rates below" onChange={props.onCurrency}
              options={['USD', 'CNY', 'EUR', 'GBP', 'PKR'].map(value => ({ value, label: value }))} />
          </Form.Item>
          <Form.Item name="exchangeRate"
            label={formCurrency && formCurrency !== 'PKR' ? `Exchange rate (1 ${formCurrency} = PKR)` : 'Exchange rate'}
            rules={formCurrency === 'PKR' ? [] : [{ required: true, message: 'Enter the exchange rate to PKR.' }]}>
            <InputNumber min={0.000001} step={0.01} placeholder="e.g. 39.25" disabled={!formCurrency || formCurrency === 'PKR'} />
          </Form.Item>
          <Form.Item name="importCargoType" label="Cargo mode" rules={[{ required: true, message: 'Select the cargo mode.' }]}>
            <Select placeholder="Select a cargo mode" options={[
              { value: 'LCL', label: 'LCL (Consolidated)' }, { value: 'FCL_20', label: 'FCL (20ft Container)' },
              { value: 'FCL_40', label: 'FCL (40ft Container)' }, { value: 'AIR', label: 'Air Freight' },
              { value: 'COURIER', label: 'Courier / DHL' },
            ]} />
          </Form.Item>
          <Form.Item name="incoterm" label="Incoterm">
            <Select allowClear placeholder="Select an incoterm"
              options={['FOB', 'CIF', 'CFR', 'EXW', 'DDP', 'DAP'].map(value => ({ value, label: value }))} />
          </Form.Item>
          <Form.Item name="importStage" label="Current stage" initialValue="ORDER_PLACED"><Select options={props.importStages} /></Form.Item>
          <Form.Item name="lcTtNumber" label="LC / TT reference"><Input maxLength={100} /></Form.Item>
          <Form.Item name="portOfLoading" label="Port of loading"><Input maxLength={150} placeholder="e.g. Shanghai" /></Form.Item>
          <Form.Item name="portOfDischarge" label="Destination port"><Input maxLength={150} placeholder="e.g. Karachi Port" /></Form.Item>
          <Form.Item name="productionReadyDate" label="Production ready">{date}</Form.Item>
          <Form.Item name="etdDate" label="Departure from origin (ETD)">{date}</Form.Item>
          <Form.Item name="etaDate" label="Arrival at port (ETA)">{date}</Form.Item>
          <Form.Item name="shippingLine" label="Shipping line / Forwarder"><Input maxLength={150} placeholder="e.g. COSCO" /></Form.Item>
          <Form.Item name="vesselName" label="Vessel / Flight"><Input maxLength={150} /></Form.Item>
          <Form.Item name="blAwbNumber" label="B/L or AWB number"><Input maxLength={100} /></Form.Item>
        </div>
      </>}

      <h3>Order lines · {String(lines.length).padStart(2, '0')}</h3>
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
      <BarcodeScanner open={camera && active} onClose={() => setCamera(false)} onScan={props.onScan}
        title="Scan item barcode or QR code" />

      <ol className="po-sheet-lines">
        {lines.map((line, index) => {
          const number = String(index + 1).padStart(2, '0');
          return <li key={line.id} className="po-sheet-line">
            <span className="po-sheet-number">{number}</span>
            <div className="po-sheet-item">
              <span className="po-sheet-label">Item</span>
              <Select showSearch optionFilterProp="searchText" optionLabelProp="name" placeholder="Select an item"
                aria-label={'Item, line ' + number} popupMatchSelectWidth={false} styles={{ popup: { root: { minWidth: 340 } } }}
                value={line.itemId} onChange={value => props.onLine(line.id, 'itemId', value)} options={props.products} />
            </div>
            <div>
              <span className="po-sheet-label">Quantity</span>
              <InputNumber min={props.minQuantity} value={line.quantity} addonAfter={line.uomCode}
                aria-label={'Quantity, line ' + number} onChange={value => props.onLine(line.id, 'quantity', value)} />
            </div>
            <div>
              <span className="po-sheet-label">Rate{unit}</span>
              <InputNumber min={0} value={line.unitPrice} aria-label={'Rate, line ' + number}
                onChange={value => props.onLine(line.id, 'unitPrice', value)} />
              {currency === 'PKR' ? <RateChange line={line} /> : props.rateHint(line)}
            </div>
            <div className="po-sheet-amount">
              <span className="po-sheet-label">Amount{unit}</span>
              <strong>{formatDecimal(line.lineTotal)}</strong>
              <div className="po-sheet-hint">+ {formatDecimal(line.lineTotal * taxRate / 100)} GST</div>
            </div>
            <Button className="po-sheet-remove" type="text" danger icon={<DeleteOutlined />}
              aria-label={'Remove line ' + number} onClick={() => props.onRemoveLine(line.id)} />
            {line.itemId && active && <StockHint key={line.itemId + ':' + warehouseId} warehouse={warehouseId} date={deliveryText}
              line={{ itemId: line.itemId, itemCode: line.itemCode, uomCode: line.uomCode, quantity: Number(line.quantity) || 0 }} />}
          </li>;
        })}
      </ol>

      <div className="po-sheet-summary">
        <div className="po-sheet-actions">
          <Button icon={<PlusOutlined />} onClick={props.onAddLine}>Add Line</Button>
          <Button onClick={props.onFillLowStock}>Fill Low Stock</Button>
        </div>
        <dl className="po-sheet-totals">
          <dt>Subtotal</dt><dd>{money} {formatDecimal(totals.subtotal)}</dd>
          <dt>
            <label htmlFor="po-sheet-tax">GST %</label>
            <InputNumber id="po-sheet-tax" size="small" min={0} max={100} value={taxRate}
              onChange={value => props.onTaxRate(Number(value) || 0)} />
          </dt>
          <dd>{money} {formatDecimal(totals.tax)}</dd>
          {totals.discount > 0 && <><dt>Discount</dt><dd>- {money} {formatDecimal(totals.discount)}</dd></>}
          <dt className="po-sheet-grand">Grand total</dt>
          <dd className="po-sheet-grand">{money} {formatDecimal(totals.grand)}</dd>
        </dl>
      </div>

      <Form.Item name="notes" label="Notes"><Input.TextArea rows={2} placeholder="Delivery instructions or order terms" /></Form.Item>
    </Form>
  </ConfigProvider>;
}
