import React, { useState } from 'react';
import { Segmented, theme } from 'antd';
import { fmtQty } from '../dashboard/dashboardShared';
import { BentoCard } from './primitives';
import { formatShare } from './dashboard2027Data';
import type { CustomerRow, PaymentState } from './dashboard2027Data';

const PAYMENT_LABEL: Record<PaymentState, string> = { paid: 'Paid', partial: 'Part paid', unpaid: 'Unpaid' };

const countText = (row: CustomerRow): string => {
  if (row.countLabel === 'order') return `${fmtQty(row.count)} ${row.count === 1 ? 'order' : 'orders'}`;
  return `${fmtQty(row.count)} ${row.count === 1 ? 'delivery' : 'deliveries'}`;
};

type View = 'By Dispatched' | 'By Invoiced (PKR)';

interface TopCustomersCardProps {
  title: string;
  dispatched: CustomerRow[] | null;
  invoiced: CustomerRow[] | null;
  dispatchUnit: string;
  /** Quantity on dispatched notes whose stock-out is not posted yet. */
  unposted?: string;
  loading: boolean;
}

const TopCustomersCard: React.FC<TopCustomersCardProps> = ({
  title, dispatched, invoiced, dispatchUnit, unposted, loading,
}) => {
  const { token } = theme.useToken();
  const [view, setView] = useState<View>('By Dispatched');
  const byDispatch = view === 'By Dispatched';
  const rows = byDispatch ? dispatched : invoiced;
  const dotColor: Record<PaymentState, string> = {
    paid: token.colorSuccess,
    partial: token.colorWarning,
    unpaid: token.colorError,
  };
  let empty: string | false = false;
  if (!rows) empty = byDispatch ? 'Delivery notes are unavailable' : 'Invoices are unavailable';
  else if (rows.length === 0) empty = byDispatch ? 'No goods dispatched in this period' : 'No invoices in this period';

  const pendingNote = byDispatch && unposted ? `${unposted} awaiting stock posting` : '';
  if (empty && rows && pendingNote) empty = `${empty}. ${pendingNote}.`;

  return (
    <BentoCard
      title={title}
      subtitle={byDispatch
        ? `Posted delivery notes, ranked by ${dispatchUnit}${pendingNote ? ` · ${pendingNote}` : ''}`
        : 'Ranked by invoiced PKR'}
      loading={loading}
      empty={empty}
      extra={(
        <Segmented<View>
          size="small"
          aria-label="Rank customers by"
          options={['By Dispatched', 'By Invoiced (PKR)']}
          value={view}
          onChange={setView}
        />
      )}
    >
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {rows?.map((row, index) => (
          <li
            key={row.id}
            style={{
              padding: '10px 0',
              borderTop: index === 0 ? undefined : `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span style={{ width: 16, color: token.colorTextSecondary, fontWeight: 600 }}>{index + 1}</span>
              <span
                aria-hidden="true"
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  flexShrink: 0,
                  background: row.payment ? dotColor[row.payment] : token.colorPrimary,
                }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  title={row.name}
                  style={{ color: token.colorText, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {row.name}
                </div>
                <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
                  {countText(row)}{row.payment ? ` · ${PAYMENT_LABEL[row.payment]}` : ''}
                </div>
              </div>
              <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                <div style={{ color: token.colorText, fontWeight: 600 }}>
                  {row.primary}
                  {row.share !== null && (
                    <span style={{ color: token.colorTextSecondary }}>{` · ${formatShare(row.share)}`}</span>
                  )}
                </div>
                {row.secondary && (
                  <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{row.secondary}</div>
                )}
              </div>
            </div>
            {row.share !== null && (
              <div
                aria-hidden="true"
                style={{ height: 4, marginTop: 8, marginLeft: 28, borderRadius: 2, background: token.colorFillSecondary }}
              >
                <div style={{ width: `${Math.min(100, row.share * 100)}%`, height: '100%', borderRadius: 2, background: token.colorPrimary }} />
              </div>
            )}
          </li>
        ))}
      </ol>
    </BentoCard>
  );
};

export default TopCustomersCard;
