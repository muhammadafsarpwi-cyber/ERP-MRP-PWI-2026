import React, { useMemo, useState } from 'react';
import { Empty, Progress, Segmented, Tooltip, theme } from 'antd';
import { formatPct, formatPkr, formatTickerQty, type DashboardSummary, type PaymentStatus } from './salesMarketingData';

export type CustomerRankMode = 'dispatched' | 'invoiced';

export const usePaymentStatusColor = () => {
  const { token } = theme.useToken();
  return (status: PaymentStatus): string =>
    status === 'Paid'
      ? token.colorSuccess
      : status === 'Part Paid'
      ? token.colorWarning
      : status === 'Unpaid'
      ? token.colorError
      : token.colorTextQuaternary;
};

const TopCustomersCard: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const [mode, setMode] = useState<CustomerRankMode>('dispatched');
  const statusColor = usePaymentStatusColor();

  const ranked = useMemo(() => {
    const valueOf = (c: (typeof summary.customers)[number]) => (mode === 'dispatched' ? c.dispatchedValue : c.invoicedValue);
    const total = summary.customers.reduce((s, c) => s + valueOf(c), 0);
    return summary.customers
      .filter((c) => valueOf(c) > 0)
      .sort((a, b) => valueOf(b) - valueOf(a))
      .slice(0, 10)
      .map((c) => ({ ...c, value: valueOf(c), share: total > 0 ? (valueOf(c) / total) * 100 : 0 }));
  }, [summary, mode]);

  return (
    <div
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: token.paddingMD,
        boxShadow: token.boxShadowTertiary,
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        gap: token.marginSM,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>Top Customers</div>
        <Segmented
          size="small"
          value={mode}
          onChange={(v) => setMode(v as CustomerRankMode)}
          options={[
            { label: 'By Dispatched', value: 'dispatched' },
            { label: 'By Invoiced', value: 'invoiced' },
          ]}
        />
      </div>
      <div style={{ display: 'flex', gap: token.marginSM, fontSize: 11, color: token.colorTextSecondary }}>
        {(['Paid', 'Part Paid', 'Unpaid'] as PaymentStatus[]).map((s) => (
          <span key={s}>
            <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: statusColor(s), marginRight: 4 }} />
            {s}
          </span>
        ))}
      </div>
      {ranked.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No customer activity in this period" />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {ranked.map((c, idx) => (
            <div key={c.customerId}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: token.fontSizeSM }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span style={{ color: token.colorTextTertiary, fontWeight: 700, width: 22 }}>#{idx + 1}</span>
                  <Tooltip title={c.paymentStatus}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: statusColor(c.paymentStatus), flex: 'none' }} />
                  </Tooltip>
                  <span style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={c.name}>
                    {c.name}
                  </span>
                </span>
                <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                  <strong>{formatPct(c.share, 2)}</strong> · {formatPkr(c.value, true)}
                </span>
              </div>
              <Progress
                percent={Number(c.share.toFixed(2))}
                showInfo={false}
                size="small"
                strokeColor={mode === 'dispatched' ? token.colorPrimary : token.colorSuccess}
                style={{ margin: 0 }}
              />
              {mode === 'dispatched' && (
                <div style={{ fontSize: 11, color: token.colorTextTertiary, marginLeft: 28 }}>
                  {formatTickerQty(c.dispatchedQty, summary.divisionKey)}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default TopCustomersCard;
