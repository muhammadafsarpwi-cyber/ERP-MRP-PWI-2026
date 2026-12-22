import React from 'react';
import { theme } from 'antd';
import type { StockLevels } from '../stockLevels/stockLevelModel';
import { formatQty } from './reorderData';

/**
 * Available stock against the Minimum Stock, Reorder Level and Maximum Stock. The
 * striped part is the order, so it moves as the order quantity or a level is edited.
 */
export default function StockLevelBar({ available, levels, uomCode, orderQuantity }: {
  available: number; levels: StockLevels; uomCode?: string; orderQuantity: number;
}) {
  const { token } = theme.useToken();
  const { minimumStock, reorderLevel, maximumStock } = levels;
  const inStock = Math.max(0, available);
  const after = Math.max(0, available + Math.max(0, orderQuantity));
  const scale = Math.max(maximumStock, reorderLevel, minimumStock, after) || 1;
  const pct = (value: number) => `${Math.min(100, (Math.max(0, value) / scale) * 100)}%`;
  const [fill, text] = available <= minimumStock || available <= 0 ? [token.colorError, token.colorErrorText]
    : available <= reorderLevel ? [token.colorWarning, token.colorWarningText]
      : [token.colorSuccess, token.colorSuccessText];
  const figures = [
    { name: 'Available', value: available, color: text },
    { name: 'Minimum', value: minimumStock, mark: token.colorError },
    { name: 'Reorder', value: reorderLevel, mark: token.colorWarning },
    { name: 'Maximum', value: maximumStock, mark: token.colorPrimary },
  ];

  return <div style={{ minWidth: 300 }}>
    <div
      role="img"
      aria-label={`Available ${formatQty(available)}, minimum stock ${formatQty(minimumStock)}, reorder level ${formatQty(reorderLevel)}, `
        + `maximum stock ${formatQty(maximumStock)}, after this order ${formatQty(available + orderQuantity)} ${uomCode || ''}`}
      style={{ position: 'relative', height: 8, margin: '4px 0 8px', background: token.colorFillSecondary, borderRadius: 2 }}
    >
      <span style={{ position: 'absolute', inset: 0, right: 'auto', width: pct(after), borderRadius: 2,
        background: `repeating-linear-gradient(135deg, ${token.colorPrimaryBorder} 0 4px, ${token.colorPrimaryBg} 4px 8px)`,
        transition: `width ${token.motionDurationMid}` }} />
      <span style={{ position: 'absolute', inset: 0, right: 'auto', width: pct(inStock), background: fill, borderRadius: 2 }} />
      {figures.map((f) => f.mark && f.value > 0 && (
        <span key={f.name} style={{ position: 'absolute', top: -3, bottom: -3, left: `calc(${pct(f.value)} - 2px)`, width: 3, background: f.mark,
          outline: `1px solid ${token.colorBgContainer}` }} />
      ))}
    </div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
      {figures.map((f) => (
        <span key={f.name}>
          <span style={{ display: 'block', color: token.colorTextSecondary }}>
            {f.mark && <span aria-hidden style={{ display: 'inline-block', width: 3, height: 10, marginInlineEnd: 5, background: f.mark }} />}
            {f.name}
          </span>
          <strong style={{ color: f.color || token.colorText, fontWeight: 700 }}>{formatQty(f.value)}</strong>
        </span>
      ))}
    </div>
  </div>;
}
