import { ReceiptStock } from '../../pages/store/components/StoreEntrySheet';
import { ERPLineItems } from '../shared';
import React from 'react';
import { DatePicker, Form, Input, Segmented, Select } from 'antd';
import type { FormInstance } from 'antd';
import type { Dayjs } from 'dayjs';
import type { ERPLine } from '../shared';
import { DivisionStoreFields, ProcurementSheetFrame, ProcurementSheetItems } from './ProcurementSheet';
import type { SheetDivision, SheetOption, SheetStore } from './ProcurementSheet';

interface Props {
  storeMode?: boolean;
  form: FormInstance;
  active: boolean;
  companyId: string;
  currency: string;
  references: { label: React.ReactNode; options: SheetOption[] }[];
  onReferencesOpen: () => void;
  onReference: (key?: string) => void;
  suppliers: SheetOption[];
  divisions: SheetDivision[];
  onDivision?: (id: string) => void;
  stores: SheetStore[];
  /** Posted receipts keep their division. Only an Administrator can move them to another store. */
  posted: boolean;
  canMoveStore: boolean;
  savedDivision?: string;
  savedStore?: string;
  lines: ERPLine[];
  onLines: (lines: ERPLine[]) => void;
  itemLabel: (line: ERPLine, lookupName?: string) => React.ReactNode;
}

export function GoodsReceiptSheetForm(props: Props) {
  const { form, divisions, stores, lines } = props;
  const division = Form.useWatch('divisionId', form);
  const warehouse = Form.useWatch('warehouseId', form);
  const date: Dayjs | undefined = Form.useWatch('receiptDate', form);
  const locationFields = <DivisionStoreFields form={form} onDivision={props.onDivision} divisions={divisions} stores={stores} divisionRequired storeRequired
        divisionLocked={props.posted} storeLocked={props.posted && !props.canMoveStore}
        storeNote={!props.posted ? undefined : props.canMoveStore
          ? 'Changing the warehouse moves the posted stock when you save.'
          : 'Only an Administrator can change the warehouse of a posted receipt.'}
        savedDivision={props.savedDivision} savedStore={props.savedStore} />;
  return <ProcurementSheetFrame form={form} currency={props.currency}>
    <Form.Item name="poId" hidden><Input /></Form.Item>
    <h3>Receipt details</h3>
    <div className="sheet-fields">
      {props.onDivision && locationFields}
      <Form.Item name="receiptCode" label="Receipt code"
        rules={[{ required: true, whitespace: true, message: 'Enter a receipt code.' }]}>
        <Input placeholder="e.g. GRN-SPD-20261225-0024" style={{ fontWeight: 700 }} />
      </Form.Item>
      <Form.Item name="referenceKey" label="Purchase order / Requisition">
        <Select showSearch allowClear placeholder="Select a PO or PR to load its items" options={props.references}
          onDropdownVisibleChange={open => { if (open) props.onReferencesOpen(); }}
          filterOption={(input, option) => String(option?.label || '').toLowerCase().includes(input.toLowerCase())}
          onChange={props.onReference} />
      </Form.Item>
      <Form.Item name="supplierId" label="Supplier" rules={[{ required: true, message: 'Select a supplier.' }]}>
        <Select showSearch optionFilterProp="label" placeholder="Select a supplier" options={props.suppliers}
          labelRender={({ label }) => label ?? 'Supplier from the linked document'} />
      </Form.Item>
      <Form.Item name="purchaseType" label="Origin" initialValue="LOCAL">
        <Segmented block options={[{ label: 'Local', value: 'LOCAL' }, { label: 'Import', value: 'IMPORT' }]} />
      </Form.Item>
      {!props.onDivision && locationFields}
      <Form.Item name="grnNumber" label="GRN number"><Input placeholder="e.g. GRN-001" /></Form.Item>
      <Form.Item name="deliveryNoteNumber" label="Delivery note / Challan number"
        rules={[{ max: 100, message: 'Use at most 100 characters.' }]}>
        <Input placeholder="Supplier challan number" />
      </Form.Item>
      <Form.Item className="sheet-deadline" name="receiptDate" label="Receipt date"><DatePicker format="DD/MM/YYYY" /></Form.Item>
    </div>

    <h3>Received items · {String(lines.length).padStart(2, '0')}</h3>
    {props.storeMode ? <div className="sheet-lines">
      <ERPLineItems key={division} companyId={props.companyId} value={lines} onChange={props.onLines}
        context="purchase" isPurchasable showWarehouse={false} showAvailability={false} label=""
        currency={props.currency} divisionId={division} warehouseId={warehouse} disabled={!division}
        warehouseType={stores.find(w => w.id === warehouse)?.warehouseType}
        renderSelectedItemLabel={props.itemLabel}
        renderLineExtra={line => props.active && line.itemId ? <div className="sheet-stock">
          <span>{line.itemCode} · {line.quantity} {line.uomCode} arriving</span>
          <ReceiptStock itemId={line.itemId} warehouseId={warehouse} />
        </div> : null} />
    </div> : <ProcurementSheetItems form={form} active={props.active} companyId={props.companyId} currency={props.currency} stores={stores}
      resetOnDivision={!!props.onDivision} lines={lines} onChange={props.onLines} itemLabel={props.itemLabel} stockVerb="arriving"
      hint={date ? 'Receiving ' + date.format('DD MMM YYYY') : 'Receipt date not specified'} />}

    <Form.Item name="notes" label="Inspection & receiving notes">
      <Input.TextArea rows={2} placeholder="Inspection observations, vehicle number or gate pass reference" />
    </Form.Item>
  </ProcurementSheetFrame>;
}
