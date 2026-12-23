import React from 'react';
import { ConfigProvider, Form, Input, Select, theme } from 'antd';
import type { FormInstance } from 'antd';
import { ERPLineItems } from '../shared';
import type { ERPLine } from '../shared';
import { SalesSheetTitle, unitTotals } from '../sales/SalesSheet';
import { StockHint, divisionWarehouses } from './EngineeringSheetForm';
import './EngineeringSheetForm.css';

export interface SheetDivision { id: string; code?: string; name: string }
export interface SheetStore { id: string; warehouseCode: string; name: string; warehouseType?: string; divisionId?: string | null }
export interface SheetOption { value: string; label: string }

const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');

export function ProcurementSheetTitle({ form, document, codeField, editing = false }: {
  form: FormInstance; document: string; codeField: string; editing?: boolean;
}) {
  const code = Form.useWatch(codeField, form);
  return <SalesSheetTitle document={document} code={code} editing={editing} />;
}

export function ProcurementSheetFrame({ form, currency = 'PKR', children }: {
  form: FormInstance; currency?: string; children: React.ReactNode;
}) {
  const { token } = theme.useToken();
  const variables = {
    '--sheet-border': token.colorBorderSecondary, '--sheet-muted': token.colorTextSecondary,
    '--sheet-text': token.colorText, '--sheet-paper': token.colorBgContainer,
    '--sheet-focus': token.colorWarning, '--sheet-gold': token.colorWarningBorder,
    '--sheet-warm': token.colorWarningBg, '--sheet-accent': token.colorPrimary,
    '--sheet-solid': token.colorTextLightSolid, '--sheet-tint': token.colorFillAlter,
    '--sheet-rate-label': JSON.stringify(`Rate (${currency})`),
    '--sheet-amount-label': JSON.stringify(`Amount (${currency})`),
  } as React.CSSProperties;
  const focus = { activeBorderColor: token.colorWarning, activeShadow: '0 0 0 3px ' + token.colorWarningBg };
  return <ConfigProvider theme={{
    token: { controlHeight: 42, borderRadius: 8 }, components: { Input: focus, InputNumber: focus },
  }}>
    <Form form={form} layout="vertical" className="engineering-sheet" style={variables}>
      <Form.Item name="companyId" hidden><Input /></Form.Item>
      {children}
    </Form>
  </ConfigProvider>;
}

/** Keep the chosen store when it belongs to the division. Otherwise pick the division's only store, or clear the field. */
export function alignStore(form: FormInstance, stores: SheetStore[], divisions: SheetDivision[], divisionId?: string) {
  const allowed = divisionWarehouses(stores, divisions, divisionId);
  if (allowed.some(w => w.id === form.getFieldValue('warehouseId'))) return;
  form.setFieldValue('warehouseId', allowed.length === 1 ? allowed[0].id : undefined);
}

export function DivisionStoreFields({ form, onDivision, divisions, stores, divisionRequired, storeRequired, storeLocked, divisionLocked = storeLocked, storeNote, savedDivision, savedStore }: {
  form: FormInstance; divisions: SheetDivision[]; stores: SheetStore[];
  onDivision?: (id: string) => void;
  divisionRequired?: boolean; storeRequired?: boolean; storeNote?: string;
  /** The stock is already in this store, so a division change leaves it alone. */
  storeLocked?: boolean;
  /** Follows storeLocked unless the store may change within its division. */
  divisionLocked?: boolean;
  /** Names for a saved record whose division or store is not in the loaded lists. */
  savedDivision?: string; savedStore?: string;
}) {
  const divisionId = Form.useWatch('divisionId', form);
  const storeLabel = (w: SheetStore) => joined(w.warehouseCode, w.name);
  return <>
    <Form.Item name="divisionId" label="Division" rules={[{ required: divisionRequired, message: 'Select a division.' }]}>
      <Select disabled={divisionLocked && !!onDivision} allowClear={!divisionRequired} showSearch optionFilterProp="label" placeholder="Select a division"
        onChange={next => {
          if (!storeLocked) alignStore(form, stores, divisions, next);
          if (next) onDivision?.(next);
        }}
        options={divisions.map(d => ({ value: d.id, label: joined(d.code, d.name) }))}
        labelRender={({ label }) => label ?? savedDivision ?? 'Saved division'} />
    </Form.Item>
    <Form.Item name="warehouseId" label="Target warehouse / Store" extra={storeNote}
      rules={[{ required: storeRequired, message: 'Select a warehouse.' }]}>
      <Select disabled={storeLocked} allowClear={!storeRequired} showSearch optionFilterProp="label" placeholder="Select a warehouse"
        notFoundContent={divisionId ? 'No warehouses for this division' : 'Select a division first'}
        options={divisionWarehouses(stores, divisions, divisionId).map(w => ({ value: w.id, label: storeLabel(w) }))}
        labelRender={({ label, value }) => {
          // A linked document can point to a store outside its division.
          const linked = stores.find(w => w.id === value);
          return label ?? (linked ? storeLabel(linked) : savedStore ?? 'Saved warehouse');
        }} />
    </Form.Item>
  </>;
}

/** The shared item editor laid out as numbered sheet rows, with live stock under each item. */
export function ProcurementSheetItems({ form, active, companyId, currency = 'PKR', stores, lines, onChange, hint, stockVerb, itemLabel, resetOnDivision = true }: {
  form: FormInstance; active: boolean; companyId: string; currency?: string; stores: SheetStore[];
  lines: ERPLine[]; onChange: (lines: ERPLine[]) => void; hint: string;
  /** For goods coming in, which are not compared with the stock on hand. */
  resetOnDivision?: boolean;
  stockVerb?: string;
  itemLabel?: (line: ERPLine, lookupName?: string) => React.ReactNode;
}) {
  const divisionId = Form.useWatch('divisionId', form);
  const warehouseId = Form.useWatch('warehouseId', form);
  const units = unitTotals(lines);
  const mixed = units.length > 1;
  return <div className={'sheet-lines' + (mixed ? ' sheet-mixed' : '')}>
    <ERPLineItems key={resetOnDivision ? divisionId : undefined} companyId={companyId} value={lines} onChange={onChange} context="purchase" isPurchasable
      showWarehouse={false} showAvailability={false} label="" currency={currency} divisionId={divisionId} warehouseId={warehouseId}
      warehouseType={stores.find(w => w.id === warehouseId)?.warehouseType}
      renderSelectedItemLabel={itemLabel ?? ((line, name) => line.itemName || name || line.itemCode || 'Select an item')}
      renderLineExtra={line => line.itemId && active
        ? <StockHint key={line.itemId + ':' + warehouseId} line={line} warehouse={warehouseId} date={hint} verb={stockVerb} />
        : null} />
    {mixed && <div className="sheet-quantities">{units.map(text => <strong key={text}>{text}</strong>)}</div>}
  </div>;
}
