import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Row, Statistic, Tag, Tooltip, Typography } from 'antd';
import { ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import apiService from '../../services/api';
import { formatDecimal } from '../../utils/numberFormat';

interface ArReconciliation {
  customerLedgerBalance: number;
  openingBalancesInLedger: number;
  glAccountsReceivable1100: number;
  glCustomerAdvances2100: number;
  glNetReceivable: number;
  difference: number;
  isReconciled: boolean;
  formula: string;
  unpostedOpeningBalances?: Array<{ customerCode?: string; customerName?: string; difference: number }>;
}

/**
 * AR Reconciliation summary: Customer Ledger total must equal
 * GL Accounts Receivable (1100) minus Customer Advances (2100).
 */
export const ArReconciliationCard: React.FC<{ refreshKey?: unknown }> = ({ refreshKey }) => {
  const [data, setData] = useState<ArReconciliation | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiService.get<any>('/customer/customers/analytics/ar-reconciliation');
      setData((res?.data ?? res) as ArReconciliation);
    } catch (err: any) {
      if (err?.response?.status === 403) {
        setForbidden(true);
        return;
      }
      setError(err?.response?.data?.message || 'Unable to load the AR reconciliation.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (forbidden) return null;

  const money = (v: number) => `Rs ${formatDecimal(Number(v) || 0)}`;

  return (
    <Card
      size="small"
      style={{ marginBottom: 12 }}
      title={
        <span>
          <SafetyCertificateOutlined style={{ marginRight: 6 }} />
          AR Reconciliation
          {data && (
            <Tag color={data.isReconciled ? 'green' : 'red'} style={{ marginLeft: 8 }}>
              {data.isReconciled ? 'Reconciled' : 'Out of Balance'}
            </Tag>
          )}
        </span>
      }
      extra={
        <Tooltip title="Refresh reconciliation">
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()} />
        </Tooltip>
      }
    >
      {error && <Alert type="error" showIcon message={error} />}
      {data && (
        <>
          <Row gutter={[16, 8]}>
            <Col xs={12} md={5}>
              <Statistic title="Customer Ledger Balance" value={money(data.customerLedgerBalance)} valueStyle={{ fontSize: 16 }} />
            </Col>
            <Col xs={12} md={5}>
              <Statistic title="GL Accounts Receivable (1100)" value={money(data.glAccountsReceivable1100)} valueStyle={{ fontSize: 16 }} />
            </Col>
            <Col xs={12} md={5}>
              <Statistic title="GL Customer Advances (2100)" value={money(data.glCustomerAdvances2100)} valueStyle={{ fontSize: 16 }} />
            </Col>
            <Col xs={12} md={5}>
              <Statistic title="GL Net Receivable (1100 − 2100)" value={money(data.glNetReceivable)} valueStyle={{ fontSize: 16 }} />
            </Col>
            <Col xs={24} md={4}>
              <Statistic
                title="Difference"
                value={money(data.difference)}
                valueStyle={{ fontSize: 16, color: data.isReconciled ? '#16a34a' : '#dc2626' }}
              />
            </Col>
          </Row>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {data.formula || 'Customer Ledger = GL Accounts Receivable (1100) − Customer Advances (2100)'}
          </Typography.Text>
          {!data.isReconciled && (data.unpostedOpeningBalances?.length ?? 0) > 0 && (
            <Alert
              style={{ marginTop: 8 }}
              type="warning"
              showIcon
              message="Opening balances without a GL journal"
              description={data.unpostedOpeningBalances!
                .map((o) => `${o.customerCode || o.customerName || 'Customer'}: ${money(o.difference)}`)
                .join(' · ')}
            />
          )}
        </>
      )}
    </Card>
  );
};

export default ArReconciliationCard;
