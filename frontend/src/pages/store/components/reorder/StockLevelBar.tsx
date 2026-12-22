import React from 'react';
import { theme } from 'antd';
import { formatQty, type ReorderRow } from './reorderData';

/**
 * Available stock against the reorder level and the target. The striped part
 * is the order being prepared, so it moves as the order quantity is edited.
 */
export default function StockLevelBar({ row, orderQuantity }: { row: ReorderRow; orderQuantity: number }) {
  const { token } = theme.useToken();
  const available = Math.max(0, row.available);
  const after = available + Math.max(0, orderQuantity);
  const scale = Math.max(row.targetStock, row.reorderLevel, after) || 1;
  const pct = (value: number) => `${Math.min(100, (value / scale) * 100)}%`;
  const level = row.available <= row.minimumStock ? token.colorError : token.colorWarning;
  const figure = (name: string, value: number, color: string, align: 'left' | 'center' | 'right') => (
    <span style={{ textAlign: align }}>
      <span style={{ color: token.colorTextSecondary }}>{name} </span>
      <strong style={{ color, fontWeight: 700 }}>{formatQty(value)}</strong>
    </span>
  );
  const marker = (value: number, color: string) => (
    <span style={{ position: 'absolute', top: -3, bottom: -3, left: `calc(${pct(value)} - 2px)`, width: 2, background: color }} />
  );

  return <div style={{ minWidth: 250 }}>
    <div
      role="img"
      aria-label={`Available ${formatQty(row.available)}, reorder level ${formatQty(row.reorderLevel)}, target ${formatQty(row.targetStock)}, `
        + `after this order ${formatQty(row.available + orderQuantity)} ${row.uomCode}`}
      style={{ position: 'relative', height: 8, margin: '4px 0 8px', background: token.colorFillSecondary, borderRadius: 2 }}
    >
      <span style={{ position: 'absolute', inset: 0, right: 'auto', width: pct(after), borderRadius: 2,
        background: `repeating-linear-gradient(135deg, ${token.colorPrimaryBorder} 0 4px, ${token.colorPrimaryBg} 4px 8px)`,
        transition: `width ${token.motionDurationMid}` }} />
      <span style={{ position: 'absolute', inset: 0, right: 'auto', width: pct(available), background: level, borderRadius: 2 }} />
      {marker(row.reorderLevel, token.colorTextSecondary)}
      {row.hasTarget && marker(row.targetStock, token.colorPrimary)}
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
      {figure('Available', row.available, row.available <= row.minimumStock ? token.colorErrorText : token.colorWarningText, 'left')}
      {figure('Reorder', row.reorderLevel, token.colorText, 'center')}
      {figure('Target', row.targetStock, token.colorText, 'right')}
    </div>
  </div>;
}
