import React from 'react';
import { theme } from 'antd';
import { formatNumber } from '../../../utils/numberFormat';

export interface CutFigure { label: string; value: number | undefined; unit: string; tone?: 'warning' | 'error'; note?: string }

/** A quiet row of labelled figures. Each keeps its own unit, so nothing is added across units. */
export function CutFigures({ items, live }: { items: CutFigure[]; live?: boolean }) {
  const { token } = theme.useToken();
  return <dl className="cut-figures" aria-live={live ? 'polite' : undefined}>
    {items.map(({ label, value, unit, tone, note }) => <div key={label}>
      <dt style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 600 }}>{label}</dt>
      <dd style={{
        fontSize: token.fontSizeHeading3, fontWeight: 700,
        color: tone === 'error' ? token.colorErrorText : tone === 'warning' ? token.colorWarningText : token.colorText,
      }}>
        {value === undefined ? '—' : formatNumber(value)}
        <span style={{ marginLeft: 6, fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary }}>{unit}</span>
      </dd>
      {note && <dd style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{note}</dd>}
    </div>)}
  </dl>;
}
