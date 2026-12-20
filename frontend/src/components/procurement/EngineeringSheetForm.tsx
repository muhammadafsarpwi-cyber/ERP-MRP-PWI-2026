import { inDivision } from './sheetDivision';
import React, { useEffect, useRef, useState } from 'react';
import { ConfigProvider, DatePicker, Form, Input, InputNumber, Segmented, Select, theme } from 'antd';
import type { FormInstance } from 'antd';
import type { Dayjs } from 'dayjs';
import apiService from '../../services/api';
import { DraggableResizableModal, ERPLineItems, ERPLine } from '../shared';
import { SheetCloseGuard } from './SheetCloseGuard';
import './EngineeringSheetForm.css';

export function EngineeringSheetModal({ onCancel, ...props }: Omit<React.ComponentProps<typeof DraggableResizableModal>, 'onCancel'> & {
  onCancel: () => void;
}) {
  const { token } = theme.useToken();
  return <SheetCloseGuard open={Boolean(props.open)} onClose={onCancel}>{requestClose => <DraggableResizableModal
    {...props}
    onCancel={requestClose}
    wrapClassName="engineering-sheet-window"
    closable={false}
    closeIcon={null}
    allowMinimize
    allowMaximize
    styles={{ wrapper: {
      '--sheet-frame-fill': token.colorFillSecondary,
      '--sheet-frame-border': token.colorBorder,
      '--sheet-frame-surface': token.colorBgContainer,
      '--sheet-frame-shadow': token.boxShadow,
      '--sheet-inner-shadow': token.boxShadowSecondary,
    } as React.CSSProperties }}
  />}</SheetCloseGuard>;
}

type DocumentProps = { form: FormInstance; rfq?: boolean; editing?: boolean };

export function SheetTitle({ form, rfq, editing }: DocumentProps) {
  const { token } = theme.useToken();
  const code = Form.useWatch(rfq ? 'rfqCode' : 'quotationCode', form);
  return <div className="sheet-title" style={{ fontVariantNumeric: 'tabular-nums', lineHeight: 1.3 }}>
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.1em', color: token.colorTextSecondary }}>
      {rfq ? 'REQUEST FOR QUOTATION' : 'PROCUREMENT QUOTATION'} · {editing ? 'EDIT' : 'NEW'}
    </div>
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorText }}>
      {code || (rfq ? 'RFQ' : 'Supplier quotation')}
    </div>
  </div>;
}

interface SheetProps extends DocumentProps {
  active: boolean;
  companyId: string;
  suppliers: { id: string; name: string }[];
  onDivisionChange?: (id: string) => void;
  selectedSupplier?: { id: string; name: string };
  divisions: { id: string; code?: string; name: string }[];
  warehouses: { id: string; warehouseCode: string; name: string; warehouseType?: string; divisionId?: string | null }[];
  lines: ERPLine[];
  onChange: (items: ERPLine[]) => void;
  children: React.ReactNode;
  quick?: boolean;
}

type Stock = { physicalStock: number; uomCode: string };
interface Balance { onHand: number | string; status: string; uom?: { code: string } }
const format = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });

// Include every active batch in the selected warehouse. Never add unlike units.
async function readStock(itemId: string, warehouseId: string | undefined, signal: AbortSignal): Promise<Stock | null> {
  let page = 1;
  let count = 0;
  let physicalStock = 0;
  let uomCode = '';
  while (!signal.aborted) {
    const { data, total } = await apiService.get<{ data: Balance[]; total: number }>('/inventory/balances',
      { itemId, warehouseId, page, limit: 100 }, { signal });
    if (!data.length) return null;
    for (const row of data) {
      if (row.status !== 'ACTIVE') continue;
      const unit = row.uom?.code?.trim().toUpperCase();
      if (!unit || (uomCode && uomCode !== unit) || row.onHand == null) return null;
      uomCode = unit;
      physicalStock += Number(row.onHand);
    }
    count += data.length;
    if (count >= total) break;
    page++;
  }
  return uomCode ? { physicalStock: Number(physicalStock.toFixed(6)), uomCode } : null;
}

/** Pass a verb for goods that are not taken from stock. The quantity is then not compared with what is on hand. */
export function StockHint({ line, warehouse, date, verb }: {
  line: Pick<ERPLine, 'itemId' | 'itemCode' | 'uomCode' | 'quantity'>; warehouse?: string; date: string; verb?: string;
}) {
  const { token } = theme.useToken();
  const [stock, setStock] = useState<Stock | null>();
  useEffect(() => {
    if (!line.itemId) return;
    const controller = new AbortController();
    const { signal } = controller;
    readStock(line.itemId, warehouse, signal).then(result => {
      if (!signal.aborted) setStock(result);
    }).catch(() => { if (!signal.aborted) setStock(null); });
    return () => controller.abort();
  }, [line.itemId, warehouse]);

  const qty = Number(stock?.physicalStock);
  const known = stock?.physicalStock != null && Number.isFinite(qty);
  const unit = stock?.uomCode?.trim();
  const matches = known && !!unit && unit.toUpperCase() === line.uomCode?.trim().toUpperCase();
  const low = qty < line.quantity;
  const status = verb || !matches || line.quantity <= 0 ? null : low ? 'LOW STOCK' : 'IN STOCK';
  return <div className="sheet-stock">
    <span>
      <strong style={{ color: token.colorText }}>{line.itemCode}</strong>
      {' · '}{format.format(line.quantity)} {line.uomCode} {verb || 'needed'} · {known
        ? format.format(qty) + (unit ? ' ' + unit : '') + (warehouse ? ' in stock' : ' in stock across warehouses')
        : stock === undefined ? 'Checking stock…' : 'Stock unavailable'}
      {known && !matches && !verb && ' · Check units'}
    </span>
    <span>{date}</span>
    {status && <strong className="sheet-pill" style={{
      color: low ? token.colorWarningText : token.colorSuccessText,
      background: low ? token.colorWarningBg : token.colorSuccessBg,
      borderColor: low ? token.colorWarningBorder : token.colorSuccessBorder,
    }}>{status}</strong>}
  </div>;
}

function QuotationSupplier({ form, suppliers, editing, selectedSupplier, divisions }: Pick<SheetProps,
  'form' | 'suppliers' | 'editing' | 'selectedSupplier' | 'divisions'>) {
  const { token } = theme.useToken();
  const selectedId = Form.useWatch('supplierId', form);
  const divisionId = Form.useWatch('divisionId', form);
  const [extra, setExtra] = useState<SheetProps['suppliers'][number]>();
  const options = suppliers.filter(s => s.id && s.name?.trim()).map(s => ({ value: s.id, label: s.name.trim() }));
  if (selectedSupplier?.name?.trim() && inDivision(selectedSupplier, divisionId, divisions) && !options.some(s => s.value === selectedSupplier.id)) {
    options.unshift({ value: selectedSupplier.id, label: selectedSupplier.name.trim() });
  }
  const missingId = selectedId && !options.some(s => s.value === selectedId) ? selectedId : undefined;

  // An existing bid or an invited supplier can fall outside the first catalog page.
  useEffect(() => {
    if (!missingId) return;
    const controller = new AbortController();
    apiService.get<{ data: { id: string; name: string } }>('/procurement/suppliers/' + encodeURIComponent(missingId),
      undefined, { signal: controller.signal, silent: true }).then(({ data }) => {
      if (!controller.signal.aborted && data?.id === missingId && data.name?.trim()) setExtra(data);
    }).catch(() => { /* An unresolved ID cannot pass validation. */ });
    return () => controller.abort();
  }, [missingId]);
  if (extra && extra.id === missingId && inDivision(extra, divisionId, divisions)) options.unshift({ value: extra.id, label: extra.name });

  return <Form.Item name="supplierId" label="Supplier" validateFirst
    rules={[
      { required: true, message: 'Select a supplier.' },
      { validator: (_, id) => options.some(option => option.value === id)
        ? Promise.resolve() : Promise.reject(new Error('The supplier could not be verified. Reload the quotation.')) },
    ]}>
    <Select disabled={editing} showSearch optionFilterProp="label" placeholder="Select the bidding supplier"
      options={options} style={{ fontWeight: 600 }}
      labelRender={({ label }) => <span style={{ color: token.colorText }}>{label || 'Supplier unavailable'}</span>} />
  </Form.Item>;
}

// The warehouse's own division decides. Its code prefix (DIV-001-SPI -> SPI-) is used only when no division is recorded.
export function divisionWarehouses<W extends SheetProps['warehouses'][number]>(
  warehouses: W[], divisions: SheetProps['divisions'], divisionId?: string,
): W[] {
  if (!divisionId) return warehouses;
  const prefix = divisions.find(d => d.id === divisionId)?.code?.match(/^DIV-\d+-(.+)$/i)?.[1].toUpperCase();
  return warehouses.filter(w => w.divisionId ? w.divisionId === divisionId
    : !!prefix && !!w.warehouseCode?.toUpperCase().startsWith(prefix + '-'));
}

export function EngineeringSheetForm({ form, active, companyId, rfq, quick, editing, suppliers, divisions,
  warehouses, lines, onChange, children, selectedSupplier, onDivisionChange }: SheetProps) {
  const { token } = theme.useToken();
  const divisionId = Form.useWatch('divisionId', form);
  const warehouseId = Form.useWatch('warehouseId', form);
  const bidders = suppliers.filter(s => inDivision(s, divisionId, divisions));
  const changeDivision = (next?: string) => {
    if (!next) return;
    const allowed = (id: string) => inDivision(suppliers.find(s => s.id === id), next, divisions);
    if (rfq) {
      const invited: string[] = form.getFieldValue('supplierIds') || [];
      form.setFieldValue('supplierIds', invited.filter(allowed));
    } else if (!allowed(form.getFieldValue('supplierId'))) {
      form.setFieldValue('supplierId', undefined);
    }
    onDivisionChange?.(next);
    if (lines.length) onChange([]);
  };
  const stores = divisionWarehouses(warehouses, divisions, divisionId);
  const onlyStore = stores.length === 1 ? stores[0].id : undefined;
  const mismatched = !!divisionId && !!warehouseId && warehouses.length > 0 && !stores.some(w => w.id === warehouseId);
  const syncedDivision = useRef<string>();

  // Covers manual changes and values filled from an RFQ or requisition.
  useEffect(() => {
    if (!warehouses.length) return;
    const changed = syncedDivision.current !== divisionId;
    syncedDivision.current = divisionId;
    if (mismatched) form.setFieldValue('warehouseId', onlyStore);
    // Fill an empty store only when the division changes, so a cleared field stays cleared.
    else if (changed && divisionId && !warehouseId && onlyStore && !editing) form.setFieldValue('warehouseId', onlyStore);
  }, [form, warehouses.length, divisionId, warehouseId, mismatched, onlyStore, editing]);

  const date: Dayjs | undefined = Form.useWatch(rfq ? 'requestedDelivery' : 'quotationDate', form);
  const lead = Form.useWatch('deliveryLeadTimeDays', form);
  const quantities = new Map<string, number>();
  for (const line of lines) {
    const unit = line.uomCode?.trim().toUpperCase();
    if (line.itemId && unit) quantities.set(unit, (quantities.get(unit) || 0) + Number(line.quantity));
  }
  const mixed = quantities.size > 1;
  const origin = <Form.Item name="purchaseType" label="Origin" initialValue="LOCAL">
    <Segmented block options={[{ label: 'Local', value: 'LOCAL' }, { label: 'Import', value: 'IMPORT' }]} />
  </Form.Item>;
  const variables = {
    '--sheet-border': token.colorBorderSecondary, '--sheet-muted': token.colorTextSecondary,
    '--sheet-text': token.colorText, '--sheet-paper': token.colorBgContainer,
    '--sheet-focus': token.colorWarning, '--sheet-gold': token.colorWarningBorder,
    '--sheet-warm': token.colorWarningBg, '--sheet-accent': token.colorPrimary,
    '--sheet-solid': token.colorTextLightSolid, '--sheet-tint': token.colorFillAlter,
  } as React.CSSProperties;
  return <ConfigProvider theme={{ token: { controlHeight: 42, borderRadius: 8 } }}>
    <Form form={form} layout="vertical" className="engineering-sheet" style={variables}>
      <Form.Item name="companyId" hidden><Input /></Form.Item>
      <div className="sheet-section">
        <h3>{rfq ? 'Requisition details' : 'Supplier & quotation terms'}</h3>
      </div>
      <div className="sheet-fields">
        <Form.Item name="divisionId" label="Division">
          <Select placeholder="Select a division" disabled={!rfq && (editing || quick) && !!divisionId} onChange={changeDivision} allowClear options={divisions.map(d => ({
            value: d.id, label: [d.code, d.name].filter(Boolean).join(' · '),
          }))} />
        </Form.Item>
        {rfq && <Form.Item name="supplierIds" label="Invited suppliers"
          rules={[{ required: true, type: 'array', min: 1, message: 'Select at least one supplier.' }]}>
          <Select mode="multiple" showSearch allowClear maxTagCount="responsive" optionFilterProp="label"
            placeholder="Select suppliers" options={bidders.map(s => ({ value: s.id, label: s.name }))} />
        </Form.Item>}
        {!rfq && <QuotationSupplier form={form} divisions={divisions} suppliers={bidders} editing={editing} selectedSupplier={selectedSupplier} />}
        {children}
        {rfq && origin}
        <Form.Item name={rfq ? 'rfqCode' : 'quotationCode'} label={rfq ? 'RFQ number' : 'Quotation number'}
          rules={[{ required: true, whitespace: true, message: 'Enter a document number.' }]}>
          <Input style={{ fontWeight: 700 }} />
        </Form.Item>
        {rfq && <Form.Item name="title" label="Title / Subject"><Input placeholder="Describe the request" /></Form.Item>}
        <Form.Item name={rfq ? 'issueDate' : 'quotationDate'} label={rfq ? 'Issue date' : 'Quotation date'}>
          <DatePicker format="DD/MM/YYYY" />
        </Form.Item>
        {rfq && <Form.Item name="dueDate" label="RFQ due date">
          <DatePicker format="DD/MM/YYYY" />
        </Form.Item>}
        <Form.Item name="warehouseId" label="Target warehouse / Store">
          <Select placeholder="Select a warehouse" allowClear
            notFoundContent="No warehouses for this division" options={stores.map(w => ({
            value: w.id, label: [w.warehouseCode, w.name].filter(Boolean).join(' · '),
          }))} />
        </Form.Item>
        {!rfq && <>
          {origin}
          <Form.Item name="paymentTerms" label="Payment terms"><Input maxLength={100} placeholder="e.g. Net 30" /></Form.Item>
          <Form.Item name="deliveryLeadTimeDays" label="Delivery lead time (days)">
            <InputNumber min={0} precision={0} placeholder="Enter days" />
          </Form.Item>
        </>}
        <Form.Item className="sheet-deadline" name={rfq ? 'requestedDelivery' : 'validUntil'}
          label={rfq ? 'Requested delivery date' : 'Quotation validity · Valid until'}>
          <DatePicker format="DD/MM/YYYY" />
        </Form.Item>
      </div>
      <h3>{rfq ? 'Requested items' : 'Quoted items'} · {String(lines.length).padStart(2, '0')}</h3>
      {rfq && <div className="sheet-note">Rates are estimates for this session and are not saved with the RFQ.</div>}
      <div className={'sheet-lines' + (rfq ? ' sheet-rfq' : '') + (mixed ? ' sheet-mixed' : '')}>
        <ERPLineItems key={divisionId} companyId={companyId} value={lines} onChange={onChange} context="purchase" isPurchasable
          warehouseId={warehouseId} divisionId={divisionId} warehouseType={warehouses.find(w => w.id === warehouseId)?.warehouseType}
          label="" showTax={!rfq} showDiscount={!rfq} showAvailability={false}
          renderSelectedItemLabel={(line, name) => line.itemName || name || line.itemCode || 'Select an item'}
          renderLineExtra={line => {
            if (!line.itemId || !active) return null;
            const days = (line as ERPLine & { leadTimeDays?: number }).leadTimeDays || lead;
            const delivery = rfq ? (date ? 'Delivery requested ' + date.format('DD MMM YYYY') : 'Delivery not specified')
              : date && days != null ? 'Est. delivery ' + date.add(days, 'day').format('DD MMM YYYY') : 'Delivery not specified';
            const warehouse = line.warehouseId || warehouseId;
            return <StockHint key={line.itemId + ':' + warehouse} line={line} warehouse={warehouse} date={delivery} />;
          }}
        />
        {mixed && <div className="sheet-quantities">
          {Array.from(quantities, ([unit, amount]) => <strong key={unit}>{format.format(amount)} {unit}</strong>)}
        </div>}
      </div>
      {!quick && <Form.Item name={rfq ? 'description' : 'notes'} label={rfq ? 'Description / RFQ scope' : 'Supplier notes & terms'}>
        <Input.TextArea rows={2} placeholder={rfq ? 'Technical specifications or bidding requirements' : 'Delivery, warranty or other terms'} />
      </Form.Item>}
    </Form>
  </ConfigProvider>;
}
