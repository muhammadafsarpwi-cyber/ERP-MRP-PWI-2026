import React, { useMemo, useState } from 'react';
import { Empty, Progress, Segmented, Tooltip, theme } from 'antd';
import {
  divisionsOf,
  formatPct,
  formatPkr,
  qtyParts,
  type CustomerRank,
  type DashboardSummary,
  type PaymentStatus,
} from './salesMarketingData';

/** Rank by dispatched Spoke GRS, dispatched Control Cable M, or invoiced PKR. */
export type CustomerRankMode = 'SPI' | 'CCD' | 'invoiced';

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
  const statusColor = usePaymentStatusColor();
  const codes = divisionsOf(summary.divisionKey);
  const defaultMode: CustomerRankMode =
    codes.find((code) => summary.customers.some((c) => c.dispatchedQty[code] > 0)) || codes[0];
  const [picked, setPicked] = useState<CustomerRankMode | null>(null);
  const mode: CustomerRankMode = picked && (picked === 'invoiced' || codes.includes(picked)) ? picked : defaultMode;

  const options = [
    ...codes.map((code) => ({
      value: code,
      label: codes.length > 1 ? (code === 'SPI' ? 'Spoke GRS' : 'Control Cable M') : `Dispatched ${code === 'SPI' ? 'GRS' : 'M'}`,
    })),
    { value: 'invoiced' as const, label: 'Invoiced PKR' },
  ];

  const ranked = useMemo(() => {
    const valueOf = (c: CustomerRank) => (mode === 'invoiced' ? c.invoicedValue : c.dispatchedQty[mode]);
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
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>Top Customers</div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            {mode === 'invoiced' ? 'Ranked by invoiced value' : 'Ranked by verified dispatched quantity'}
          </div>
        </div>
        <Segmented size="small" value={mode} onChange={(v) => setPicked(v as CustomerRankMode)} options={options} />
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
          {ranked.map((c, idx) => {
            const parts = mode === 'invoiced' ? null : qtyParts(c.value, mode, c.dispatchedQty.packs[mode]);
            return (
              <div key={c.customerId}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, fontSize: token.fontSizeSM }}>
                    <span style={{ color: token.colorTextTertiary, fontWeight: 700, width: 22, flex: 'none' }}>#{idx + 1}</span>
                    <Tooltip title={c.paymentStatus}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: statusColor(c.paymentStatus), flex: 'none' }} />
                    </Tooltip>
                    <span style={{ fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={c.name}>
                      {c.name}
                    </span>
                  </span>
                  <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', fontWeight: 700, fontSize: token.fontSize }}>
                    {parts ? `${parts.qty} ${parts.unit}` : formatPkr(c.value, true)}
                    <span
                      style={{
                        marginLeft: 6,
                        padding: '0 6px',
                        borderRadius: 10,
                        fontSize: 11,
                        color: token.colorPrimaryText,
                        background: token.colorPrimaryBg,
                      }}
                    >
                      {formatPct(c.share, 1)}
                    </span>
                  </span>
                </div>
                <Progress
                  percent={Number(c.share.toFixed(2))}
                  showInfo={false}
                  size="small"
                  strokeColor={mode === 'invoiced' ? token.colorSuccess : token.colorPrimary}
                  style={{ margin: 0 }}
                />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 11,
                    color: token.colorTextTertiary,
                    marginLeft: 28,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <span>{parts ? parts.pack : c.paymentStatus}</span>
                  <span>{formatPkr(c.dispatchedValue, true)} dispatched</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default TopCustomersCard;
