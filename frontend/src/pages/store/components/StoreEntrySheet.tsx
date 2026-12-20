import React, { useEffect, useState } from 'react';
import { App, Button, Form, Input, theme } from 'antd';
import type { FormInstance } from 'antd';
import { BarcodeOutlined, CameraOutlined } from '@ant-design/icons';
import BarcodeScanner from '../../../components/shared/BarcodeScanner';
import { useItemScan } from '../../../components/shared/itemScan';
import apiService from '../../../services/api';

export function StoreSheetTitle({ form, field, name, editing }: {
  form: FormInstance; field: string; name: string; editing?: boolean;
}) {
  const { token } = theme.useToken();
  const number = Form.useWatch(field, form);
  return <div className="sheet-title" style={{ lineHeight: 1.3, fontVariantNumeric: 'tabular-nums' }}>
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', color: token.colorTextSecondary }}>
      STORE DEPARTMENT · {name.toUpperCase()} · {editing ? 'EDIT' : 'NEW'}
    </div>
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>
      {number || (editing ? 'Edit ' : 'Create ') + name}
    </div>
  </div>;
}

export function StockBadge({ quantity, unit }: { quantity: number; unit?: string }) {
  const { token } = theme.useToken();
  const available = quantity > 0;
  return <span style={{
    display: 'inline-block', fontSize: token.fontSizeSM, fontWeight: 600, fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap', padding: '3px 9px', borderRadius: 16,
    color: available ? token.colorSuccessText : token.colorErrorText,
    background: available ? token.colorSuccessBg : token.colorErrorBg,
    border: '1px solid ' + (available ? token.colorSuccessBorder : token.colorErrorBorder),
  }}>
    {quantity.toLocaleString('en-PK', { maximumFractionDigits: 2 })} {unit} · {available ? 'In stock' : 'Out of stock'}
  </span>;
}

/** Show the existing physical balance, never deduct incoming quantities. */
export function ReceiptStock({ itemId, warehouseId }: { itemId: string; warehouseId?: string }) {
  type Balance = { onHand?: number | string; available?: number | string; uom?: { code?: string } };
  const [stock, setStock] = useState<Balance | null>();
  useEffect(() => {
    if (!warehouseId || !itemId) return;
    const controller = new AbortController();
    const { signal } = controller;
    setStock(undefined);
    apiService.get<{ data: Balance[] }>('/inventory/balances',
      { itemId, warehouseId, consolidate: true, limit: 1 }, { signal, silent: true },
    ).then(({ data }) => {
      if (!signal.aborted) setStock(Array.isArray(data) ? data[0] ?? { onHand: 0 } : null);
    }).catch(() => { if (!signal.aborted) setStock(null); });
    return () => controller.abort();
  }, [itemId, warehouseId]);
  if (!itemId) return null;
  if (!warehouseId) return <>Select a warehouse</>;
  if (stock === undefined) return <>Checking stock…</>;
  const quantity = stock?.onHand ?? stock?.available;
  if (quantity == null || !Number.isFinite(Number(quantity))) return <>Stock unavailable</>;
  return <StockBadge quantity={Number(quantity)} unit={stock?.uom?.code} />;
}

export function OpeningScanner({ items, scope, disabled, onItem }: {
  items: { id: string; itemCode: string }[]; scope: string; disabled: boolean; onItem: (id: string) => void;
}) {
  const { message } = App.useApp();
  const [camera, setCamera] = useState(false);
  const [input, setInput] = useState('');
  const scan = useItemScan({
    scope, catalog: items, catalogOnly: true, warn: text => message.warning(text),
    accept: item => { if (!disabled) onItem(item.id); },
  });
  return <div style={{ display: 'flex', gap: 12, marginBottom: 20 }}>
    <Input prefix={<BarcodeOutlined />} aria-label="Scan item" disabled={disabled}
      placeholder="Scan an item QR code, barcode or SKU" value={input} onChange={e => setInput(e.target.value)}
      onPressEnter={e => { e.preventDefault(); scan(input); setInput(''); }} />
    <Button icon={<CameraOutlined />} disabled={disabled} onClick={() => setCamera(true)}>Camera</Button>
    <BarcodeScanner open={camera && !disabled} onClose={() => setCamera(false)}
      onScan={scan} title="Scan item barcode or QR code" />
  </div>;
}
