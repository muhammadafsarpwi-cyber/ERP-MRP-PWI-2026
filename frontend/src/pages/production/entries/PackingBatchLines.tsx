import React from 'react';
import { Button, Grid, Space, theme } from 'antd';
import { formatNumber, toNum } from '../../../utils/numberFormat';
import { calcActualKg } from '../../../utils/productionWeight';

/** One packing batch line of a consolidated Spoke Packing entry (list API). */
export interface PackingBatchLine {
  lineNumber: number;
  entryId: string;
  entryNumber: string | null;
  batchNo: string | null;
  socNo: string | null;
  packingModeLabel: string;
  packingStyle: string | null;
  cartons: number | string;
  itemCode: string | null;
  itemName: string | null;
  uomCode: string | null;
  actualQuantity: number | string;
  weightPerPiece?: number | string | null;
  weightPerMeter?: number | string | null;
}

interface PackingBatchLinesProps {
  lines: PackingBatchLine[];
  /** One daily target of the shift, in the entry's unit. */
  target: number;
  compact?: boolean;
  onView: (entryId: string) => void;
  onEdit: (entryId: string) => void;
  onDelete: (entryId: string) => void;
}

const PCS_PER_CTN = 1440;

const kgOf = (l: PackingBatchLine): number | null =>
  calcActualKg(l.uomCode || '', toNum(l.actualQuantity), toNum(l.weightPerPiece) || null, toNum(l.weightPerMeter) || null);

/**
 * The batches behind ONE Spoke Packing entry. Each batch keeps its own record,
 * so it is opened, edited and deleted from its own line.
 */
const PackingBatchLines: React.FC<PackingBatchLinesProps> = ({ lines, target, compact, onView, onEdit, onDelete }) => {
  const { token } = theme.useToken();
  const bp = Grid.useBreakpoint();
  const uom = lines[0]?.uomCode || '';
  const inPcs = uom.toUpperCase() === 'PCS';
  const totalQty = lines.reduce((s, l) => s + toNum(l.actualQuantity), 0);
  const totalCtn = lines.reduce((s, l) => s + toNum(l.cartons), 0);
  const weights = lines.map(kgOf);
  const totalKg = weights.every((w) => w != null) ? weights.reduce<number>((s, w) => s + (w ?? 0), 0) : null;

  // A batch holding several items has several lines but one record to act on.
  const actions = (l: PackingBatchLine, i: number) =>
    i > 0 && lines[i - 1].entryId === l.entryId ? null : (
      <Space size={token.marginXXS}>
        <Button size="small" onClick={() => onView(l.entryId)} aria-label={`View ${l.entryNumber || 'batch'}`}>View</Button>
        <Button size="small" onClick={() => onEdit(l.entryId)} aria-label={`Edit ${l.entryNumber || 'batch'}`}>Edit</Button>
        <Button size="small" danger onClick={() => onDelete(l.entryId)} aria-label={`Delete ${l.entryNumber || 'batch'}`}>Delete</Button>
      </Space>
    );

  const muted: React.CSSProperties = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  const strong: React.CSSProperties = { color: token.colorText, fontWeight: 700 };
  const targetText = target > 0
    ? `${formatNumber(target, 0)} ${uom}${inPcs ? ` / ${formatNumber(target / PCS_PER_CTN, 2)} CTN` : ''} daily target`
    : null;

  if (compact || !bp.md) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', fontVariantNumeric: 'tabular-nums' }}>
        {lines.map((l, i) => (
          <div
            key={`${l.entryId}-${l.lineNumber}`}
            style={{ display: 'grid', gap: token.marginXXS, padding: `${token.paddingXS}px 0`, borderTop: `1px solid ${token.colorBorderSecondary}` }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: token.marginXS }}>
              <span style={strong}>{l.packingModeLabel}</span>
              <span style={strong}>{formatNumber(toNum(l.cartons), 2)} CTN</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: token.marginXS, color: token.colorText }}>
              <span>{l.itemName || l.itemCode || '—'}</span>
              <span style={{ whiteSpace: 'nowrap' }}>{formatNumber(toNum(l.actualQuantity), 0)} {l.uomCode}</span>
            </div>
            <div style={muted}>{[l.batchNo, l.entryNumber, l.socNo].filter(Boolean).join(', ')}</div>
            {actions(l, i)}
          </div>
        ))}
        {targetText && (
          <div style={{ ...muted, paddingTop: token.paddingXS, borderTop: `1px solid ${token.colorBorder}` }}>
            {formatNumber(totalQty, 0)} {uom} packed of {targetText}
          </div>
        )}
      </div>
    );
  }

  const cell: React.CSSProperties = { padding: `${token.paddingXS}px ${token.paddingSM}px`, textAlign: 'left', verticalAlign: 'top' };
  const right: React.CSSProperties = { ...cell, textAlign: 'right', whiteSpace: 'nowrap' };
  const head: React.CSSProperties = { ...muted, fontWeight: 600, textTransform: 'uppercase', whiteSpace: 'nowrap' };
  const total: React.CSSProperties = { borderTop: `1px solid ${token.colorBorder}`, ...strong };
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums', color: token.colorText }}>
      <thead>
        <tr>
          <th style={{ ...cell, ...head }}>Batch</th>
          <th style={{ ...cell, ...head }}>Item</th>
          <th style={{ ...cell, ...head }}>Packing mode</th>
          <th style={{ ...cell, ...head }}>Sales order</th>
          <th style={{ ...right, ...head }}>CTN</th>
          <th style={{ ...right, ...head }}>{uom || 'Quantity'}</th>
          <th style={{ ...right, ...head }}>Net KG</th>
          <th style={{ ...right, ...head }}>Actions</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l, i) => {
          const kg = weights[i];
          return (
            <tr key={`${l.entryId}-${l.lineNumber}`} style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}>
              <td style={cell}>
                <div style={{ fontWeight: 600 }}>{l.batchNo || l.entryNumber || '—'}</div>
                {l.batchNo && <div style={muted}>{l.entryNumber}</div>}
              </td>
              <td style={cell}>
                <div style={{ fontWeight: 600 }}>{l.itemName || l.itemCode || '—'}</div>
                <div style={muted}>{l.itemCode}</div>
              </td>
              <td style={cell}>
                <div style={{ fontWeight: 600 }}>{l.packingModeLabel}</div>
                {l.packingStyle && <div style={muted}>{l.packingStyle}</div>}
              </td>
              <td style={cell}>{l.socNo || '—'}</td>
              <td style={{ ...right, fontWeight: 700 }}>{formatNumber(toNum(l.cartons), 2)}</td>
              <td style={{ ...right, fontWeight: 700 }}>{formatNumber(toNum(l.actualQuantity), 0)}</td>
              <td style={right}>{kg == null ? '—' : formatNumber(kg, 2)}</td>
              <td style={right}>{actions(l, i)}</td>
            </tr>
          );
        })}
        <tr>
          <td style={{ ...cell, ...total }} colSpan={4}>
            Total packed{targetText && <span style={{ ...muted, fontWeight: 400 }}> against the {targetText}</span>}
          </td>
          <td style={{ ...right, ...total }}>{formatNumber(totalCtn, 2)}</td>
          <td style={{ ...right, ...total }}>{formatNumber(totalQty, 0)}</td>
          <td style={{ ...right, ...total }}>{totalKg == null ? '—' : formatNumber(totalKg, 2)}</td>
          <td style={{ ...right, ...total }} />
        </tr>
      </tbody>
    </table>
  );
};

export default PackingBatchLines;
