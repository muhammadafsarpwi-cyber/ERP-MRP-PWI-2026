import React from 'react';
import { DatePicker, Form, Input, InputNumber, Select, Tag } from 'antd';
import type { FormInstance } from 'antd';
import dayjs from 'dayjs';
import { AdminOverrideBanner } from '../shared/AdminOverrideNotice';
import { ERPLineItems, ERPLine } from '../shared';
import { formatDecimal } from '../../utils/numberFormat';
import {
  DATE_FORMAT, SalesSheetFrame, SalesSheetLines, SalesStockHint, SheetDivision, SheetWarehouse,
  textDate, useStockWarehouse,
} from './SalesSheet';
import { SheetGuide, nameCode, useSheetDivisions } from './SheetGuide';

interface Customer { id: string; name?: string; companyName?: string; customerCode?: string; divisionId?: string | null }
interface Credit {
  creditHold?: boolean;
  exceedsCreditLimit?: boolean;
  creditLimit?: number;
  currentBalance?: number;
  paymentTerms?: string;
}

interface Props {
  form: FormInstance;
  companyId: string;
  editing: boolean;
  orderId?: string;
  status?: string;
  divisions: SheetDivision[];
  divisionId?: string;
  onDivision: (id?: string) => void;
  sections: { id: string; name: string; sectionCode?: string; divisionId?: string }[];
  warehouses: SheetWarehouse[];
  customers: Customer[];
  credit?: Credit | null;
  /** Credit hold and limit messages. */
  creditNotice: React.ReactNode;
  lines: ERPLine[];
  onLines: (lines: ERPLine[]) => void;
  /** Recalculate the total after the discount or freight changes. */
  onAdjustment: () => void;
}

export function SalesOrderSheetForm({ form, companyId, editing, orderId, status, divisions, divisionId, onDivision,
  sections, warehouses, customers, credit, creditNotice, lines, onLines, onAdjustment }: Props) {
  const { warehouseId, field: warehouse } = useStockWarehouse(warehouses, divisions, divisionId);
  const customerId = Form.useWatch('customerId', form);
  const currency = Form.useWatch('currency', form) || 'PKR';
  const customerName = (c?: Customer) => c && nameCode(c.companyName || c.name, c.customerCode);
  const division = useSheetDivisions(divisions);
  const limit = Number(credit?.creditLimit) || 0;
  const balance = Number(credit?.currentBalance) || 0;

  return <SalesSheetFrame form={form} currency={currency}><SheetGuide>
    <AdminOverrideBanner show={editing && String(status || 'Draft').toUpperCase() !== 'DRAFT'} status={status}
      style={{ marginBottom: 20 }}
      restriction="Items can be replaced, added or re-priced. An item that has already been dispatched cannot be removed, and its quantity cannot go below the dispatched quantity. Linked production orders stay attached to the line of the same item." />

    <h3>Order details</h3>
    <div className="sheet-fields">
      <Form.Item name="divisionId" label="Division" className="sheet-required" rules={[{ required: true, message: 'Select a division.' }]}>
        <Select allowClear showSearch optionFilterProp="label" placeholder="Select a division" onChange={onDivision}
          disabled={!!division.only && divisionId === division.only} popupMatchSelectWidth={false} options={division.options}
          labelRender={({ label, value }) => {
            const saved = divisions.find(d => d.id === value);
            return label ?? (nameCode(saved?.name, saved?.divisionCode) || 'Saved division');
          }} />
      </Form.Item>
      <Form.Item name="customerId" label="Customer" className="sheet-required" rules={[{ required: true, message: 'Select a customer.' }]}>
        <Select showSearch optionFilterProp="label" popupMatchSelectWidth={false} disabled={!divisionId && !editing}
          placeholder={divisionId ? 'Select a customer' : 'Select a division first'}
          notFoundContent={divisionId ? 'No customers for this division' : 'Select a division first'}
          options={customers.filter(c => !divisionId || !c.divisionId || c.divisionId === divisionId).map(c => ({ value: c.id, label: customerName(c) }))}
          labelRender={({ label, value }) => label ?? customerName(customers.find(c => c.id === value)) ?? 'Saved customer'} />
      </Form.Item>
      <Form.Item name="orderDate" label="Date" {...textDate} className="sheet-required" rules={[{ required: true, message: 'Select the order date.' }]}>
        <DatePicker format={DATE_FORMAT} placeholder={DATE_FORMAT} />
      </Form.Item>
      <Form.Item name="socNumber" label="SOC number" className="sheet-required" rules={[{ required: true, message: 'Enter the SOC number.' }]}>
        <Input addonBefore="SOC-" placeholder="e.g. 2026-05827" style={{ fontWeight: 700 }} disabled={editing} />
      </Form.Item>
      {warehouse}
      <Form.Item label="Credit / Payment terms" htmlFor="order-terms">
        <Input id="order-terms" readOnly placeholder="From the customer record"
          value={customerId && credit ? credit.paymentTerms || 'Cash / Immediate' : undefined} />
      </Form.Item>
      <Form.Item name="customerPo" label="Reference / Customer PO #">
        <Input maxLength={100} allowClear placeholder="e.g. PO-2026-0412" />
      </Form.Item>
      <Form.Item name="customerPoDate" label="Customer PO date" {...textDate}><DatePicker format={DATE_FORMAT} placeholder={DATE_FORMAT} /></Form.Item>
      <Form.Item name="sectionId" label="Section">
        <Select allowClear showSearch optionFilterProp="label" popupMatchSelectWidth={false} placeholder="All sections"
          options={sections.filter(s => !divisionId || s.divisionId === divisionId)
            .map(s => ({ value: s.id, label: nameCode(s.name, s.sectionCode) }))} />
      </Form.Item>
      <Form.Item name="currency" label="Currency">
        <Select options={[
          { value: 'PKR', label: 'PKR · Pakistani Rupee' }, { value: 'USD', label: 'USD · US Dollar' },
          { value: 'EUR', label: 'EUR · Euro' }, { value: 'GBP', label: 'GBP · British Pound' },
        ]} />
      </Form.Item>
      <Form.Item className="sheet-deadline" name="deliveryDate" label="Delivery date" {...textDate}>
        <DatePicker format={DATE_FORMAT} placeholder={DATE_FORMAT} presets={[7, 15, 30].map(days => ({
          label: `In ${days} days`, value: dayjs().add(days, 'day'),
        }))} />
      </Form.Item>
    </div>
    <div className="sheet-note">The warehouse only sets the stock figures below. It is not saved with the order.</div>

    {customerId && credit && <div className="sheet-tags">
      <Tag color={credit.creditHold ? 'error' : credit.exceedsCreditLimit ? 'warning' : 'default'}>
        Credit limit: {limit > 0 ? `Rs ${formatDecimal(limit)}` : 'Unlimited'}
      </Tag>
      <Tag color={balance > 0 ? 'warning' : 'success'}>Balance: Rs {formatDecimal(Math.abs(balance))}{balance > 0 ? ' DR' : ''}</Tag>
      {credit.creditHold && <Tag color="error">Credit hold</Tag>}
    </div>}
    {creditNotice}

    <h3>Order lines · {String(lines.length).padStart(2, '0')}</h3>
    <SalesSheetLines lines={lines}>
      <ERPLineItems key={divisionId} companyId={companyId} value={lines} onChange={onLines} context="sales" label="" currency={currency}
        divisionId={divisionId} defaultItemType="FINISHED_GOOD" customerId={customerId} orderId={orderId} showAvailability={false}
        renderSelectedItemLabel={(line, name) => line.itemName || name || line.itemCode || 'Select an item'}
        renderLineExtra={line => line.itemId
          ? <SalesStockHint key={line.itemId} line={line} customerId={customerId} orderId={orderId} warehouseId={warehouseId} />
          : null} />
    </SalesSheetLines>

    <h3>Adjustments & delivery</h3>
    <div className="sheet-fields">
      <Form.Item name="discountAmount" label={`Discount (${currency})`}>
        <InputNumber min={0} precision={2} onChange={onAdjustment} />
      </Form.Item>
      <Form.Item name="freightAmount" label={`Freight / Transport (${currency})`}>
        <InputNumber min={0} precision={2} onChange={onAdjustment} />
      </Form.Item>
      <Form.Item name="taxAmount" label={`Tax from lines (${currency})`}><InputNumber min={0} precision={2} disabled /></Form.Item>
      <Form.Item name="totalAmount" label={`Total (${currency})`} className="sheet-total">
        <InputNumber min={0} precision={2} disabled />
      </Form.Item>
      <Form.Item name="shipToAddress" label="Ship-to address">
        <Input.TextArea rows={2} placeholder="Factory or site destination" />
      </Form.Item>
      <Form.Item name="billToAddress" label="Bill-to address">
        <Input.TextArea rows={2} placeholder="Head office or billing address" />
      </Form.Item>
    </div>
    <Form.Item name="notes" label="Terms & special instructions">
      <Input.TextArea rows={2} placeholder="Production notes, payment terms or delivery instructions" />
    </Form.Item>
  </SheetGuide></SalesSheetFrame>;
}
