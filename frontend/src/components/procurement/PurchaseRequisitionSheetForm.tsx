import React from 'react';
import { ConfigProvider, DatePicker, Form, Input, Segmented, Select, theme } from 'antd';
import type { FormInstance } from 'antd';
import { divisionWarehouses } from './EngineeringSheetForm';
import './EngineeringSheetForm.css';

const REQUEST_TYPES = [
  { value: 'STANDARD', label: 'Standard' }, { value: 'URGENT', label: 'Urgent' },
  { value: 'BLANKET', label: 'Blanket' }, { value: 'RECURRING', label: 'Recurring' },
];

export function PurchaseRequisitionSheetTitle({ form, editing }: { form: FormInstance; editing: boolean }) {
  const { token } = theme.useToken();
  const code = Form.useWatch('requisitionCode', form);
  return <div className="sheet-title" style={{ fontVariantNumeric: 'tabular-nums', lineHeight: 1.3 }}>
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.1em', color: token.colorTextSecondary }}>
      PURCHASE REQUISITION · {editing ? 'EDIT' : 'NEW'}
    </div>
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorText }}>{code || 'Purchase requisition'}</div>
  </div>;
}

interface PartyOption { value: string; label: string }

interface Props {
  form: FormInstance;
  divisions: { id: string; code?: string; name: string }[];
  warehouses: { id: string; warehouseCode: string; name: string; divisionId?: string | null }[];
  departments: { value: string; label: string }[];
  /** Reprice the lines. The currency is undefined until an import requisition has one. */
  onCurrency: (currency?: string) => void;
  lineCount: number;
  onDivisionChange: () => void;
  suppliers: PartyOption[];
  /** The value is the customer code, which is what the requisition saves. */
  customers: PartyOption[];
  /** Items that carry their own suggested supplier. */
  suppliedLineCount: number;
  /** Called when the suggested supplier is removed. */
  onSupplierClear: () => void;
  /** The requisition items. */
  children: React.ReactNode;
}

export function PurchaseRequisitionSheetForm({ form, divisions, warehouses, departments, onCurrency, lineCount, onDivisionChange, suppliers, customers, suppliedLineCount, onSupplierClear, children }: Props) {
  const { token } = theme.useToken();
  const divisionId = Form.useWatch('divisionId', form);
  const origin = Form.useWatch('purchaseType', form);
  const supplierId = Form.useWatch('preferredSupplierId', form);
  const label = (w: Props['warehouses'][number]) => [w.warehouseCode, w.name].filter(Boolean).join(' · ');

  const changeDivision = (next?: string) => {
    if (next && lineCount) onDivisionChange();
    form.setFieldValue('department', undefined);
    const stores = divisionWarehouses(warehouses, divisions, next);
    if (stores.some(w => w.id === form.getFieldValue('warehouseId'))) return;
    form.setFieldValue('warehouseId', stores.length === 1 ? stores[0].id : undefined);
  };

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
    <Form form={form} layout="vertical" className="engineering-sheet" style={variables}>
      <Form.Item name="companyId" hidden><Input /></Form.Item>
      <h3>Requisition details</h3>
      <div className="sheet-fields">
        <Form.Item name="divisionId" label="Division">
          <Select allowClear showSearch optionFilterProp="label" placeholder="Select a division" onChange={changeDivision}
            options={divisions.map(d => ({ value: d.id, label: [d.code, d.name].filter(Boolean).join(' · ') }))} />
        </Form.Item>
        <Form.Item name="requisitionCode" label="Requisition code"
          rules={[{ required: true, whitespace: true, message: 'Enter a requisition code.' }]}>
          <Input placeholder="e.g. PR-2026-0001" style={{ fontWeight: 700 }} />
        </Form.Item>
        <Form.Item name="title" label="Title / Subject"><Input placeholder="e.g. Monthly wire drawing lubricants" /></Form.Item>
        <Form.Item name="purchaseType" label="Origin" initialValue="LOCAL">
          <Segmented block options={[{ label: 'Local', value: 'LOCAL' }, { label: 'Import', value: 'IMPORT' }]}
            onChange={value => {
              // An import must state its currency; local is always PKR.
              const currency = value === 'IMPORT' ? undefined : 'PKR';
              form.setFieldValue('currencyCode', currency);
              onCurrency(currency);
            }} />
        </Form.Item>
        <Form.Item name="warehouseId" label="Target warehouse / Store">
          <Select allowClear showSearch optionFilterProp="label" placeholder="Select a warehouse"
            notFoundContent="No warehouses for this division"
            options={divisionWarehouses(warehouses, divisions, divisionId).map(w => ({ value: w.id, label: label(w) }))}
            labelRender={({ label: shown, value }) => {
              // A saved requisition can point to a warehouse outside its division.
              const saved = warehouses.find(w => w.id === value);
              return shown ?? (saved ? label(saved) : 'Saved warehouse');
            }} />
        </Form.Item>
        <Form.Item name="requestType" label="Request type"><Select options={REQUEST_TYPES} /></Form.Item>
        <Form.Item name="department" label="Department">
          <Select allowClear showSearch optionFilterProp="label" placeholder="Select a department" options={departments} />
        </Form.Item>
        <Form.Item name="requestedDeliveryDate" label="Delivery date">{date}</Form.Item>
        <Form.Item name="preferredSupplierId" label="Suggested Supplier"
          extra={supplierId ? 'Applies to every item in this requisition.'
            : suppliedLineCount ? `${suppliedLineCount} of ${lineCount} items keep their own suggested supplier. Choosing one here replaces them.`
              : 'Leave blank to collect quotations from several suppliers.'}>
          <Select allowClear showSearch optionFilterProp="label" placeholder="Open for quotation" options={suppliers}
            notFoundContent="No active suppliers found" onClear={onSupplierClear} />
        </Form.Item>
        <Form.Item name="customerCode" label="Linked Customer" extra="Only when the items are for one customer.">
          <Select allowClear showSearch optionFilterProp="label" placeholder="No customer" options={customers}
            notFoundContent="No active customers found" />
        </Form.Item>
      </div>

      {origin === 'IMPORT' && <>
        <h3>Import requirements</h3>
        <div className="sheet-fields">
          <Form.Item name="currencyCode" label="Currency" rules={[{ required: true, message: 'Select the currency.' }]}>
            <Select placeholder="Currency of the rates below" onChange={onCurrency}
              options={['USD', 'CNY', 'EUR', 'GBP', 'PKR'].map(value => ({ value, label: value }))} />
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
          <Form.Item name="portOfLoading" label="Port of loading / Origin country"><Input placeholder="e.g. Shanghai, China" /></Form.Item>
          <Form.Item name="portOfDischarge" label="Destination port"><Input placeholder="e.g. Karachi Port" /></Form.Item>
          <Form.Item name="expectedEtd" label="Departure from origin (ETD)">{date}</Form.Item>
          <Form.Item name="expectedEta" label="Arrival at port (ETA)">{date}</Form.Item>
          <Form.Item name="importRemarks" label="LC / Packing requirements">
            <Input placeholder="e.g. Palletized, certificate of origin" />
          </Form.Item>
        </div>
      </>}

      <h3>Requested items · {String(lineCount).padStart(2, '0')}</h3>
      {children}

      <Form.Item name="description" label="Purpose / Requirement"><Input.TextArea rows={2} placeholder="Why the items are needed" /></Form.Item>
      <Form.Item name="notes" label="Internal notes"><Input.TextArea rows={2} placeholder="Notes for procurement or management" /></Form.Item>
    </Form>
  </ConfigProvider>;
}
