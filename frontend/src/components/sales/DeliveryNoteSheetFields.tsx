import React from 'react';
import { DatePicker, Form, Input, Select, Tag, theme } from 'antd';
import type { FormInstance } from 'antd';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { formatDecimal } from '../../utils/numberFormat';
import { DATE_FORMAT, textDate } from './SalesSheet';
import { nameCode, useSheetDivisions } from './SheetGuide';

interface Props {
  form: FormInstance;
  divisions: { id: string; divisionCode: string; name: string }[];
  divisionId?: string;
  onDivision: (id?: string) => void;
  customers: { id: string; name?: string; companyName?: string; customerCode?: string }[];
  onCustomer: (id: string) => void;
  credit?: {
    creditHold?: boolean; exceedsCreditLimit?: boolean; creditLimit: number; currentBalance: number; paymentTerms?: string;
  } | null;
  warehouses: { id: string; warehouseCode: string; name: string }[];
  customerPos: string[];
  onCustomerPo: (po: string) => void;
  orders: { id: string; orderNumber: string; customerPo?: string; items?: unknown[] }[];
  onOrders: (ids: string[]) => void;
  linked?: { orderNumber: string; customerPo?: string; pendingCount: number } | null;
}

/** Header of the Delivery Note sheet: who, when, which orders and how it travels. */
export function DeliveryNoteSheetFields({ form, divisions, divisionId, onDivision, customers, onCustomer, credit,
  warehouses, customerPos, onCustomerPo, orders, onOrders, linked }: Props) {
  const { token } = theme.useToken();
  const division = useSheetDivisions(divisions);
  const dispatched = Form.useWatch('deliveryDate', form);
  const expected = Form.useWatch('expectedDate', form);
  const days = dispatched && expected ? dayjs(expected).diff(dayjs(dispatched), 'day') : undefined;
  const count = `${Math.abs(days ?? 0)} ${Math.abs(days ?? 0) === 1 ? 'day' : 'days'}`;

  return <>
    <h3>Delivery details</h3>
    <div className="sheet-fields">
      <Form.Item name="divisionId" label="Division" className="sheet-required" rules={[{ required: true, message: 'Select a division.' }]}>
        <Select showSearch optionFilterProp="label" placeholder="Select a division" popupMatchSelectWidth={false}
          disabled={!!division.only && divisionId === division.only} onChange={onDivision} options={division.options}
          labelRender={({ label, value }) => {
            const saved = divisions.find(d => d.id === value);
            return label ?? (nameCode(saved?.name, saved?.divisionCode) || 'Saved division');
          }} />
      </Form.Item>
      <Form.Item name="customerId" label="Customer" className="sheet-required" rules={[{ required: true, message: 'Select a customer.' }]}>
        <Select showSearch optionFilterProp="label" popupMatchSelectWidth={false}
          placeholder={divisionId ? 'Select a customer' : 'Select a division first'} onChange={onCustomer}
          options={customers.map(c => ({ value: c.id, label: nameCode(c.companyName || c.name, c.customerCode) }))}
          labelRender={({ label }) => label ?? 'Saved customer'} />
      </Form.Item>
      <Form.Item name="deliveryDate" label="Delivery date" {...textDate} className="sheet-required"
        rules={[{ required: true, message: 'Select the delivery date.' }]}>
        <DatePicker format={DATE_FORMAT} placeholder={DATE_FORMAT} />
      </Form.Item>
      <Form.Item name="expectedDate" label="Expected date" {...textDate}>
        <DatePicker format={DATE_FORMAT} placeholder={DATE_FORMAT} />
      </Form.Item>
    </div>

    {(credit || days !== undefined) && <div className="sheet-tags">
      {days !== undefined && <Tag color={days > 0 ? 'processing' : days === 0 ? 'success' : 'warning'}>
        {days > 0 ? `${count} before the expected date` : days === 0 ? 'On the expected date' : `${count} after the expected date`}
      </Tag>}
      {credit && <>
        <Tag color={credit.creditHold ? 'error' : credit.exceedsCreditLimit ? 'warning' : 'default'}>
          Credit limit: {credit.creditLimit > 0 ? `Rs ${formatDecimal(credit.creditLimit)}` : 'Unlimited'}
        </Tag>
        <Tag color={credit.currentBalance > 0 ? 'warning' : 'success'}>
          Balance: Rs {formatDecimal(Math.abs(credit.currentBalance || 0))}{credit.currentBalance > 0 ? ' DR' : ''}
        </Tag>
        <Tag>{credit.paymentTerms || 'Cash / Immediate'}</Tag>
        {credit.creditHold && <Tag color="error">Credit hold</Tag>}
      </>}
    </div>}

    <h3>Orders & transport</h3>
    <div className="sheet-fields">
      <Form.Item name="warehouseId" label="Warehouse">
        <Select allowClear showSearch optionFilterProp="label" popupMatchSelectWidth={false}
          placeholder={divisionId ? 'Select a warehouse' : 'Select a division first'}
          options={warehouses.map(w => ({ value: w.id, label: nameCode(w.name, w.warehouseCode) }))}
          labelRender={({ label }) => label ?? 'Saved warehouse'} />
      </Form.Item>
      <Form.Item name="customerPo" label="Customer PO #">
        <Select allowClear showSearch placeholder={customerPos.length ? 'Select a customer PO' : 'Select a customer first'}
          onChange={onCustomerPo} options={customerPos.map(po => ({ value: po, label: po }))}
          notFoundContent={customerPos.length ? undefined : 'No active POs for this customer'} />
      </Form.Item>
      <Form.Item name="salesOrderIds" label="Sales orders (SOC)" className="sheet-wide">
        <Select mode="multiple" allowClear showSearch optionFilterProp="label" popupMatchSelectWidth={false}
          placeholder={orders.length ? 'Select one or more sales orders' : 'Select a customer first'} onChange={onOrders}
          options={orders.map(o => ({
            value: o.id,
            label: [o.orderNumber, o.customerPo && `PO ${o.customerPo}`, `${o.items?.length || 0} items`].filter(Boolean).join(' · '),
          }))}
          notFoundContent={orders.length ? undefined : 'No pending sales orders for this customer'} />
      </Form.Item>
      <Form.Item name="gatePassNumber" label="Gate pass # (book serial)"
        tooltip="Filled with the next serial in the gate pass book. You can enter another serial.">
        <Input prefix={<SafetyCertificateOutlined style={{ color: token.colorPrimary }} />} placeholder="e.g. GP-1046"
          style={{ fontWeight: 700 }} />
      </Form.Item>
      <Form.Item name="carrier" label="Carrier / Transport">
        <Input placeholder="e.g. TCS, Pakistan Railway or PWI Fleet" />
      </Form.Item>
      <Form.Item name="trackingNumber" label="Tracking / Bilty #">
        <Input placeholder="e.g. BL-4412" />
      </Form.Item>
    </div>
    {linked && <div className="sheet-tags">
      <Tag color="processing">
        Linked: {linked.orderNumber}{linked.customerPo ? ` · PO ${linked.customerPo}` : ''} · {linked.pendingCount} balance {linked.pendingCount === 1 ? 'item' : 'items'} loaded
      </Tag>
    </div>}
  </>;
}
