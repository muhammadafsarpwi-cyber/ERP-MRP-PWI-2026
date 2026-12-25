import React from 'react';
import { DatePicker, Form, Input, Segmented, Select } from 'antd';
import type { FormInstance } from 'antd';
import type { Dayjs } from 'dayjs';
import type { ERPLine } from '../shared';
import { DivisionStoreFields, ProcurementSheetFrame, ProcurementSheetItems } from './ProcurementSheet';
import type { SheetDivision, SheetOption, SheetStore } from './ProcurementSheet';

interface Props {
  form: FormInstance;
  active: boolean;
  companyId: string;
  currency: string;
  orders: SheetOption[];
  onOrder: (id?: string) => void;
  receipts: SheetOption[];
  onReceipt: (id?: string) => void;
  suppliers: SheetOption[];
  divisions: SheetDivision[];
  onDivision: (id: string) => void;
  stores: SheetStore[];
  lines: ERPLine[];
  onLines: (lines: ERPLine[]) => void;
}

export function PurchaseReturnSheetForm(props: Props) {
  const { form, lines } = props;
  const date: Dayjs | undefined = Form.useWatch('returnDate', form);
  return <ProcurementSheetFrame form={form} currency={props.currency}>
    <h3>Return details</h3>
    <div className="sheet-fields">
      <DivisionStoreFields form={form} onDivision={props.onDivision} divisions={props.divisions} stores={props.stores} storeRequired />
      <Form.Item name="returnCode" label="Return code"
        rules={[{ required: true, whitespace: true, message: 'Enter a return code.' }]}>
        <Input placeholder="e.g. PRET-SPD-20261225-0001" style={{ fontWeight: 700 }} />
      </Form.Item>
      <Form.Item name="supplierId" label="Supplier" rules={[{ required: true, message: 'Select a supplier.' }]}>
        <Select showSearch optionFilterProp="label" placeholder="Select a supplier" options={props.suppliers}
          labelRender={({ label }) => label ?? 'Supplier from the linked document'} />
      </Form.Item>
      <Form.Item name="poId" label="Purchase order" rules={[{ required: true, message: 'Select the purchase order being returned.' }]}>
        <Select showSearch allowClear optionFilterProp="label" placeholder="Select a PO to load its received items"
          options={props.orders} onChange={props.onOrder}
          labelRender={({ label }) => label ?? 'Order from the goods receipt'} />
      </Form.Item>
      <Form.Item name="grnId" label="Goods receipt (GRN)">
        <Select showSearch allowClear optionFilterProp="label" placeholder="Select a GRN to load its accepted items"
          options={props.receipts} onChange={props.onReceipt} />
      </Form.Item>
      <Form.Item name="reason" label="Return reason"><Input placeholder="e.g. Quality defect or wrong specification" /></Form.Item>
      <Form.Item name="purchaseType" label="Origin" initialValue="LOCAL">
        <Segmented block options={[{ label: 'Local', value: 'LOCAL' }, { label: 'Import', value: 'IMPORT' }]} />
      </Form.Item>
      <Form.Item className="sheet-deadline" name="returnDate" label="Return date"><DatePicker format="DD/MM/YYYY" /></Form.Item>
    </div>

    <h3>Returned items · {String(lines.length).padStart(2, '0')}</h3>
    <ProcurementSheetItems form={form} active={props.active} companyId={props.companyId} currency={props.currency} stores={props.stores}
      lines={lines} onChange={props.onLines}
      hint={date ? 'Returning ' + date.format('DD MMM YYYY') : 'Return date not specified'} />

    <Form.Item name="notes" label="Return notes">
      <Input.TextArea rows={2} placeholder="Gate pass reference, return authorization or carrier details" />
    </Form.Item>
  </ProcurementSheetFrame>;
}
