import React from 'react';
import { theme } from 'antd';
import { fmtQty } from '../dashboard/dashboardShared';
import { BentoCard } from './primitives';
import type { CustomerRow, PaymentState } from './dashboard2027Data';

const PAYMENT_LABEL: Record<PaymentState, string> = { paid: 'Paid', partial: 'Part paid', unpaid: 'Unpaid' };

const countText = (row: CustomerRow): string => {
  if (row.countLabel === 'order') return `${fmtQty(row.count)} ${row.count === 1 ? 'order' : 'orders'}`;
  return `${fmtQty(row.count)} ${row.count === 1 ? 'dispatch' : 'dispatches'}`;
};

interface TopCustomersCardProps {
  title: string;
  rows: CustomerRow[] | null;
  loading: boolean;
}

const TopCustomersCard: React.FC<TopCustomersCardProps> = ({ title, rows, loading }) => {
  const { token } = theme.useToken();
  const dotColor: Record<PaymentState, string> = {
    paid: token.colorSuccess,
    partial: token.colorWarning,
    unpaid: token.colorError,
  };
  const byAmount = rows?.some((r) => r.amount !== null) ?? true;
  let empty: string | false = false;
  if (!rows) empty = 'Customer sales are unavailable';
  else if (rows.length === 0) empty = 'No customer sales in this period';

  return (
    <BentoCard
      title={title}
      subtitle={byAmount ? 'Ranked by invoiced amount' : 'Ranked by dispatched quantity'}
      loading={loading}
      empty={empty}
    >
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {rows?.map((row, index) => (
          <li
            key={row.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              padding: '10px 0',
              borderTop: index === 0 ? undefined : `1px solid ${token.colorBorderSecondary}`,
            }}
          >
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
                {row.amount === null ? row.quantity : `PKR ${fmtQty(Math.round(row.amount))}`}
              </div>
              {row.amount !== null && (
                <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{row.quantity}</div>
              )}
            </div>
          </li>
        ))}
      </ol>
    </BentoCard>
  );
};

export default TopCustomersCard;
