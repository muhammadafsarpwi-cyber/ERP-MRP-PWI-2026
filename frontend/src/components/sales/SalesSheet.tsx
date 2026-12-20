import React, { useEffect, useState } from 'react';
import { ConfigProvider, Form, Select, theme } from 'antd';
import type { FormInstance } from 'antd';
import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';
import apiService from '../../services/api';
import type { ERPLine } from '../shared';
import { divisionWarehouses } from '../procurement/EngineeringSheetForm';
import '../procurement/EngineeringSheetForm.css';
import './SalesSheet.css';

export interface SheetDivision { id: string; divisionCode: string; name: string }
export interface SheetWarehouse { id: string; warehouseCode: string; name: string; divisionId?: string | null }

const format = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });
const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ');

export const DATE_FORMAT = 'DD/MM/YYYY';
export const divisionOptions = (divisions: SheetDivision[]) =>
  divisions.map(d => ({ value: d.id, label: joined(d.divisionCode, d.name) }));

/** Lets a DatePicker edit a form value that is stored as YYYY-MM-DD text. */
export const textDate = {
  getValueProps: (value?: string) => ({ value: value ? dayjs(value) : undefined }),
  normalize: (value?: Dayjs | null) => value ? value.format('YYYY-MM-DD') : '',
};

export function SalesSheetTitle({ document, code, editing }: { document: string; code?: string; editing: boolean }) {
  const { token } = theme.useToken();
  return <div className="sheet-title" style={{ fontVariantNumeric: 'tabular-nums', lineHeight: 1.3 }}>
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.1em', color: token.colorTextSecondary }}>
      {document.toUpperCase()} · {editing ? 'EDIT' : 'NEW'}
    </div>
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorText }}>{code || document}</div>
  </div>;
}

export function SalesSheetFrame({ form, currency = 'PKR', children }: {
  form?: FormInstance; currency?: string; children: React.ReactNode;
}) {
  const { token } = theme.useToken();
  const variables = {
    '--sheet-border': token.colorBorderSecondary, '--sheet-muted': token.colorTextSecondary,
    '--sheet-text': token.colorText, '--sheet-paper': token.colorBgContainer,
    '--sheet-focus': token.colorWarning, '--sheet-gold': token.colorWarningBorder,
    '--sheet-warm': token.colorWarningBg, '--sheet-accent': token.colorPrimary,
    '--sheet-solid': token.colorTextLightSolid, '--sheet-tint': token.colorFillAlter,
    '--sales-rate-label': JSON.stringify(`Rate (${currency})`),
    '--sales-amount-label': JSON.stringify(`Amount (${currency})`),
  } as React.CSSProperties;
  const focus = { activeBorderColor: token.colorWarning, activeShadow: '0 0 0 3px ' + token.colorWarningBg };
  return <ConfigProvider theme={{
    token: { controlHeight: 42, borderRadius: 8 }, components: { Input: focus, InputNumber: focus },
  }}>
    <Form form={form} layout="vertical" className="engineering-sheet sales-sheet" style={variables}>{children}</Form>
  </ConfigProvider>;
}

export function useSheetWarehouses() {
  const [warehouses, setWarehouses] = useState<SheetWarehouse[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    apiService.get<{ data: SheetWarehouse[] }>('/warehouses', { limit: 100 }, { signal: controller.signal })
      .then(res => { if (!controller.signal.aborted) setWarehouses(res.data || []); })
      .catch(() => { /* The select then offers no warehouse; stock still shows company totals. */ });
    return () => controller.abort();
  }, []);
  return warehouses;
}

/** The stock-check warehouse. It always belongs to the division, and a division's only warehouse is picked for the user. */
export function useStockWarehouse(warehouses: SheetWarehouse[], divisions: SheetDivision[], divisionId?: string) {
  // Null means the user cleared the field.
  const [chosen, setChosen] = useState<string | null>();
  const stores = divisionWarehouses(warehouses, divisions.map(d => ({ id: d.id, code: d.divisionCode, name: d.name })), divisionId);
  const only = divisionId && stores.length === 1 ? stores[0].id : undefined;
  const warehouseId = chosen === null ? undefined : stores.some(w => w.id === chosen) ? chosen : only;
  const field = <Form.Item label="Warehouse (stock check)" htmlFor="sales-sheet-warehouse">
    <Select id="sales-sheet-warehouse" allowClear showSearch optionFilterProp="label" placeholder="All warehouses"
      notFoundContent="No warehouses for this division" value={warehouseId} onChange={value => setChosen(value ?? null)}
      options={stores.map(w => ({ value: w.id, label: joined(w.warehouseCode, w.name) }))} />
  </Form.Item>;
  return { warehouseId, field };
}

/** Quantities per unit. Unlike units are never added together. */
export function unitTotals(lines: Pick<ERPLine, 'itemId' | 'uomCode' | 'quantity'>[]) {
  const totals = new Map<string, number>();
  for (const line of lines) {
    const unit = line.uomCode?.trim().toUpperCase();
    if (line.itemId && unit) totals.set(unit, (totals.get(unit) || 0) + Number(line.quantity || 0));
  }
  return Array.from(totals, ([unit, quantity]) => `${format.format(quantity)} ${unit}`);
}

interface Availability {
  uomCode: string;
  physicalStock: number;
  committedStock: number;
  availableStock: number;
  shortageQty: number;
  productionRequirementQty?: number;
  status: string;
}
interface Balance { onHand: number | string | null; status: string; uom?: { code?: string } }

/** On-hand stock of one warehouse in the selling unit, or null when it cannot be stated in that unit. */
async function warehouseStock(itemId: string, warehouseId: string, unit: string, signal: AbortSignal) {
  let total = 0;
  let count = 0;
  for (let page = 1; !signal.aborted; page++) {
    const res = await apiService.get<{ data: Balance[]; total: number }>('/inventory/balances',
      { itemId, warehouseId, page, limit: 100 }, { signal, silent: true });
    for (const row of res.data) {
      if (row.status !== 'ACTIVE') continue;
      const stored = row.uom?.code?.trim().toUpperCase();
      const onHand = Number(row.onHand ?? NaN);
      if (!Number.isFinite(onHand)) return null;
      if (stored === unit) total += onHand;
      else if (stored === 'PCS' && unit === 'GRS') total += onHand / 144;
      else return null;
    }
    count += res.data.length;
    if (!res.data.length || count >= res.total) break;
  }
  return total;
}

/** Live finished-goods stock for one sales line, in the unit it is sold in. */
export function SalesStockHint({ line, customerId, orderId, warehouseId }: {
  line: Pick<ERPLine, 'itemId' | 'itemCode' | 'uomCode' | 'quantity'>;
  customerId?: string; orderId?: string; warehouseId?: string;
}) {
  const { token } = theme.useToken();
  const { itemId } = line;
  const quantity = Number(line.quantity) || 0;
  const [stock, setStock] = useState<Availability | null>();
  const [store, setStore] = useState<{ key: string; quantity: number | null }>();

  useEffect(() => {
    if (!itemId) return;
    const controller = new AbortController();
    // Wait for a pause in typing before asking again.
    const timer = window.setTimeout(() => {
      apiService.get<{ data: Availability }>('/sales/finished-goods/item-availability/' + itemId,
        { orderQuantity: quantity, customerId, orderId }, { signal: controller.signal, silent: true })
        .then(res => { if (!controller.signal.aborted) setStock(res.data || null); })
        .catch(() => { if (!controller.signal.aborted) setStock(null); });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [itemId, quantity, customerId, orderId]);

  const unit = stock?.uomCode?.trim().toUpperCase();
  const storeKey = [itemId, warehouseId, unit].join(':');
  useEffect(() => {
    if (!itemId || !warehouseId || !unit) return;
    const controller = new AbortController();
    const done = (value: number | null) => {
      if (!controller.signal.aborted) setStore({ key: storeKey, quantity: value });
    };
    warehouseStock(itemId, warehouseId, unit, controller.signal).then(done).catch(() => done(null));
    return () => controller.abort();
  }, [itemId, warehouseId, unit, storeKey]);

  const sameUnit = !!unit && unit === line.uomCode?.trim().toUpperCase();
  const amount = (value: number) => `${format.format(Number(value) || 0)} ${unit || ''}`;
  const required = Number(stock?.productionRequirementQty) || 0;
  const pill = !stock || !sameUnit || quantity <= 0 ? null
    : stock.shortageQty > 0 ? { text: 'SHORT ' + amount(stock.shortageQty), tone: 'Error' as const }
      : stock.status === 'BELOW_SAFETY_STOCK' ? { text: 'BELOW SAFETY STOCK', tone: 'Warning' as const }
        : { text: 'IN STOCK', tone: 'Success' as const };

  return <div className="sheet-stock">
    <span>
      <strong style={{ color: token.colorText }}>{line.itemCode}</strong>{' · '}
      {stock ? <>
        {amount(stock.physicalStock)} in stock · {amount(stock.committedStock)} committed · {amount(stock.availableStock)} available
        {!sameUnit && ' · Check units'}
      </> : stock === undefined ? 'Checking stock…' : 'Stock unavailable'}
    </span>
    {warehouseId && stock && <span>
      {store?.key !== storeKey ? 'Checking warehouse…'
        : store.quantity === null ? 'Warehouse stock unavailable' : amount(store.quantity) + ' in this warehouse'}
    </span>}
    {sameUnit && required > 0 && <span>{amount(required)} to produce</span>}
    {pill && <strong className="sheet-pill" style={{
      color: token[`color${pill.tone}Text`], background: token[`color${pill.tone}Bg`], borderColor: token[`color${pill.tone}Border`],
    }}>{pill.text}</strong>}
  </div>;
}

/** The shared line editor for quotations and orders, laid out as numbered sheet rows. */
export function SalesSheetLines({ lines, children }: { lines: ERPLine[]; children: React.ReactNode }) {
  const totals = unitTotals(lines);
  const mixed = totals.length > 1;
  return <div className={'sheet-lines' + (mixed ? ' sheet-mixed' : '')}>
    {children}
    {mixed && <div className="sheet-quantities"><strong>{totals.join(' · ')}</strong></div>}
  </div>;
}
