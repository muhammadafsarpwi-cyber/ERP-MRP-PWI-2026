import React from 'react';
import { Tooltip, theme } from 'antd';
import { ClockCircleOutlined } from '@ant-design/icons';
import { isRequestedPart, partQuantity } from './jobCardCost';
import { partUnitText } from './jobCardFrame';
import { STOCK_STATUS_OPTIONS } from './jobCardPartSources';

/** A requested part that has not fully reached the job card yet. */
export interface AwaitedPart {
  id: string;
  name: string;
  code: string;
  requested: number;
  /** Requested quantity not issued yet. */
  outstanding: number;
  unit: string;
  availability: string;
  notes: string;
  requestedAt: string | null;
}

const FINAL_STATUSES = ['CLOSED', 'APPROVED', 'CANCELLED'];
const text = (value: unknown) => String(value ?? '').trim();
const nameOf = (part: any) => text(part?.item?.name || part?.partName);
const timeOf = (part: any) => new Date(part?.createdAt || 0).getTime() || 0;
const quantityText = (n: number) => n.toLocaleString('en-PK', { maximumFractionDigits: 4 });
const pktDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true,
});

const samePart = (request: any, line: any) =>
  request.itemId ? request.itemId === line.itemId : nameOf(request).toLowerCase() === nameOf(line).toLowerCase();

/**
 * Parts a job card still waits for. Issuing a part adds its own line and leaves the request in
 * place, so quantities of the same part added after the request are taken off it.
 */
export function awaitedPartsOf(parts: any, status?: string | null): AwaitedPart[] {
  if (!Array.isArray(parts) || FINAL_STATUSES.includes(text(status).toUpperCase())) return [];
  const live = parts.filter((p) => p && !p.reversedAt && !p.deletedAt);
  const received = live
    .filter((p) => !isRequestedPart(p))
    .map((line) => ({ line, left: Math.max(0, partQuantity(line) - (Number(line.returnedQuantity) || 0)) }));
  return live
    .filter(isRequestedPart)
    .sort((a, b) => timeOf(a) - timeOf(b))
    .map((request) => {
      const requested = partQuantity(request);
      let outstanding = requested;
      for (const r of received) {
        if (!samePart(request, r.line) || timeOf(r.line) < timeOf(request)) continue;
        const taken = Math.min(outstanding, r.left);
        r.left -= taken;
        outstanding -= taken;
      }
      return {
        id: String(request.id),
        name: nameOf(request) || 'Part',
        code: text(request.item?.itemCode || request.partCode),
        requested,
        outstanding: Number(outstanding.toFixed(4)),
        unit: partUnitText(request),
        availability: STOCK_STATUS_OPTIONS.find((o) => o.value === request.stockStatus)?.label || '',
        notes: text(request.remarks),
        requestedAt: request.createdAt || null,
      };
    })
    .filter((p) => p.outstanding > 0);
}

const partLine = (p: AwaitedPart) => `${p.name} × ${quantityText(p.outstanding)} ${p.unit}`;

/** Names the awaited part beside a job card's status; the tooltip lists them all. Nothing when none is awaited. */
export const AwaitedPartsBadge: React.FC<{ parts: any; status?: string | null }> = ({ parts, status }) => {
  const { token } = theme.useToken();
  const awaited = awaitedPartsOf(parts, status);
  if (!awaited.length) return null;
  return (
    <Tooltip title={<><strong>Awaited Parts</strong>{awaited.map((p) => <div key={p.id}>{partLine(p)}</div>)}</>}>
      <span
        role="note"
        aria-label={`Awaited parts: ${awaited.map(partLine).join(', ')}`}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: token.marginXXS, maxWidth: '100%', minWidth: 0,
          padding: `1px ${token.paddingXS}px`, borderRadius: 999, background: token.colorWarningBg,
          border: `1px solid ${token.colorWarningBorder}`, color: token.colorText,
          fontSize: token.fontSizeSM, fontWeight: 600, lineHeight: 1.5, fontVariantNumeric: 'tabular-nums',
        }}
      >
        <ClockCircleOutlined aria-hidden style={{ color: token.colorWarning, flexShrink: 0 }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{partLine(awaited[0])}</span>
        {awaited.length > 1 && <span style={{ flexShrink: 0 }}>+{awaited.length - 1}</span>}
      </span>
    </Tooltip>
  );
};

/** Every awaited part with its quantity, availability and notes. Nothing when none is awaited. */
export const AwaitedPartsPanel: React.FC<{ parts: any; status?: string | null; style?: React.CSSProperties }> = ({ parts, status, style }) => {
  const { token } = theme.useToken();
  const awaited = awaitedPartsOf(parts, status);
  if (!awaited.length) return null;
  const muted: React.CSSProperties = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  return (
    <section
      aria-label="Awaited Parts"
      style={{
        padding: `${token.paddingSM}px ${token.padding}px`, background: token.colorWarningBg, color: token.colorText,
        border: `1px solid ${token.colorWarningBorder}`, borderRadius: token.borderRadiusLG, marginBottom: token.margin, ...style,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: token.marginXS, fontWeight: 700 }}>
        <ClockCircleOutlined aria-hidden style={{ color: token.colorWarning }} />
        Awaited Parts ({awaited.length})
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {awaited.map((p, index) => (
          <li
            key={p.id}
            style={{
              display: 'flex', justifyContent: 'space-between', gap: token.margin, padding: `${token.paddingXS}px 0`,
              borderTop: index ? `1px solid ${token.colorWarningBorder}` : undefined,
            }}
          >
            <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <span style={{ fontWeight: 600 }}>{p.name}</span>
              {p.code && <span style={muted}> ({p.code})</span>}
              {p.notes && <div>{p.notes}</div>}
              <div style={muted}>
                {[p.availability, p.requestedAt && `Requested ${pktDate.format(new Date(p.requestedAt))} PKT`].filter(Boolean).join(', ')}
              </div>
            </div>
            <div style={{ textAlign: 'end', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
              <strong style={{ fontWeight: 700 }}>{quantityText(p.outstanding)} {p.unit}</strong>
              {p.outstanding < p.requested && <div style={muted}>of {quantityText(p.requested)} requested</div>}
            </div>
          </li>
        ))}
      </ul>
      <div style={muted}>
        A part leaves this list once it is issued to this job card. If it is no longer needed, remove the request from the job card's parts.
      </div>
    </section>
  );
};
