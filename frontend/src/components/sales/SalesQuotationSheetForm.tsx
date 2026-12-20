import React, { useState } from 'react';
import { DatePicker, Form, Input, InputNumber, Select, Tag } from 'antd';
import type { FormInstance } from 'antd';
import { AdminOverrideBanner } from '../shared/AdminOverrideNotice';
import { ERPLineItems, ERPLine } from '../shared';
import {
  DATE_FORMAT, SalesSheetFrame, SalesSheetLines, SalesStockHint, SheetDivision,
  divisionOptions, textDate, useSheetWarehouses, useStockWarehouse,
} from './SalesSheet';

interface Customer {
  divisionId?: string | null;
  id: string;
  name: string;
  companyName?: string;
  customerCode?: string;
  contactPerson?: string;
  phone?: string;
  paymentTerms?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
}

interface Props {
  form: FormInstance;
  companyId: string;
  editing: boolean;
  status?: string;
  customers: Customer[];
  customer?: Customer | null;
  onCustomer: (id: string) => void;
  divisions: SheetDivision[];
  initialDivisionId?: string;
  lines: ERPLine[];
  onLines: (lines: ERPLine[]) => void;
  /** Recalculate the total after the discount or tax changes. */
  onAdjustment: () => void;
}

export function SalesQuotationSheetForm({ form, companyId, editing, status, customers, customer, onCustomer,
  divisions, initialDivisionId, lines, onLines, onAdjustment }: Props) {
  const [divisionId, setDivisionId] = useState(initialDivisionId);
  const { warehouseId, field: warehouse } = useStockWarehouse(useSheetWarehouses(), divisions, divisionId);
  const customerId = Form.useWatch('customerId', form);
  const currency = Form.useWatch('currency', form) || 'PKR';
  const address = [customer?.addressLine1, customer?.addressLine2, customer?.city].filter(Boolean).join(', ');

  return <SalesSheetFrame form={form} currency={currency}>
    <AdminOverrideBanner show={editing && String(status || 'Draft').toUpperCase() !== 'DRAFT'} status={status}
      style={{ marginBottom: 20 }}
      restriction="A quotation does not move stock or post to the customer ledger. A sales order already converted from it is not changed; edit that order separately if needed." />

    <h3>Quotation details</h3>
    <div className="sheet-fields">
      <Form.Item label="Division" htmlFor="quotation-division">
        <Select id="quotation-division" allowClear showSearch optionFilterProp="label" placeholder="All divisions"
          value={divisionId} onChange={next => {
            const assigned = customers.find(c => c.id === customerId)?.divisionId;
            if (next && assigned && assigned !== next) {
              form.setFieldValue('customerId', undefined);
              onCustomer('');
            }
            if (next && lines.length) onLines([]);
            setDivisionId(next);
          }} options={divisionOptions(divisions)} />
      </Form.Item>
      <Form.Item name="customerId" label="Customer" rules={[{ required: true, message: 'Select a customer.' }]}>
        <Select showSearch optionFilterProp="label" placeholder="Select a customer" onChange={onCustomer}
          labelRender={({ label }) => label ?? 'Saved customer'}
          options={customers.filter(c => !divisionId || !c.divisionId || c.divisionId === divisionId).map(c => ({
            value: c.id, label: [c.customerCode, c.companyName || c.name, c.phone].filter(Boolean).join(' · '),
          }))} />
      </Form.Item>
      {warehouse}
      <Form.Item name="currency" label="Currency">
        <Select options={[
          { value: 'PKR', label: 'PKR · Pakistani Rupee' }, { value: 'USD', label: 'USD · US Dollar' },
          { value: 'EUR', label: 'EUR · Euro' }, { value: 'GBP', label: 'GBP · British Pound' },
        ]} />
      </Form.Item>
      <Form.Item name="quotationDate" label="Date" {...textDate} rules={[{ required: true, message: 'Select the quotation date.' }]}>
        <DatePicker format={DATE_FORMAT} />
      </Form.Item>
      <Form.Item label="Credit / Payment terms" htmlFor="quotation-terms">
        <Input id="quotation-terms" readOnly value={customer?.paymentTerms} placeholder="From the customer record" />
      </Form.Item>
      <Form.Item className="sheet-deadline" name="validUntil" label="Valid until" {...textDate}
        rules={[{ required: true, message: 'Select the last valid date.' }]}>
        <DatePicker format={DATE_FORMAT} />
      </Form.Item>
    </div>
    <div className="sheet-note">
      Division and warehouse filter customers, items and stock figures. They are not saved with the quotation.
    </div>
    {customer && (customer.contactPerson || address) && <div className="sheet-tags">
      {customer.contactPerson && <Tag>Contact: {customer.contactPerson}</Tag>}
      {address && <Tag style={{ whiteSpace: 'normal' }}>{address}</Tag>}
    </div>}

    <h3>Quoted items · {String(lines.length).padStart(2, '0')}</h3>
    <SalesSheetLines lines={lines}>
      <ERPLineItems key={divisionId} companyId={companyId} value={lines} onChange={onLines} context="sales" label="" currency={currency}
        divisionId={divisionId} showAvailability={false}
        renderSelectedItemLabel={(line, name) => line.itemName || name || line.itemCode || 'Select an item'}
        renderLineExtra={line => line.itemId
          ? <SalesStockHint key={line.itemId} line={line} customerId={customerId} warehouseId={warehouseId} /> : null} />
    </SalesSheetLines>

    <h3>Adjustments & terms</h3>
    <div className="sheet-fields">
      <Form.Item name="discountAmount" label={`Discount (${currency})`}>
        <InputNumber min={0} precision={2} onChange={onAdjustment} />
      </Form.Item>
      <Form.Item name="taxAmount" label={editing ? `Tax from lines (${currency})` : `Additional tax (${currency})`}
        extra={editing ? undefined : 'Added on top of the tax already in each line.'}>
        <InputNumber min={0} precision={2} disabled={editing} onChange={onAdjustment} />
      </Form.Item>
      <Form.Item name="totalAmount" label={`Total (${currency})`} className="sheet-wide sheet-total">
        <InputNumber min={0} precision={2} disabled />
      </Form.Item>
    </div>
    <Form.Item name="notes" label="Commercial terms & notes">
      <Input.TextArea rows={2} placeholder="Delivery schedule, validity, warranty or other terms" />
    </Form.Item>
  </SalesSheetFrame>;
}
