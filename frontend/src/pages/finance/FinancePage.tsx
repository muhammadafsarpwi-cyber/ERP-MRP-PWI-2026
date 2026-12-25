import React, { useEffect, useState, useCallback } from 'react';
import {
  Card,
  Table,
  Button,
  Space,
  Row,
  Col,
  Tag,
  Typography,
  theme,
} from 'antd';
import {
  PlusOutlined,
  BankOutlined,
  BarChartOutlined,
  DatabaseOutlined,
  EditOutlined,
  ReloadOutlined,
  CalculatorOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import apiService, { describeRequestError } from '../../services/api';
import { PageHeader } from '../../components/shared';
import { formatPkr } from '../../utils/financeHelpers';
import { companyFromProfile, financeTimestamp } from '../../utils/financeDisplay';
import {
  DirectorOverviewStyles,
  ExpenseBreakdownCard,
  PerformanceCard,
  UpcomingDuesCard,
  WorkingCapitalCard,
  receivableTotals,
  type PerformanceOverview,
  type ReceivablesReport,
  type Source,
  type SupplierCommitments,
} from './DirectorOverviewCards';

const { Text } = Typography;

/** A failed request keeps its reason, so a card can say why instead of showing zero. */
function toSource<T>(result: PromiseSettledResult<T>): Source<T> {
  if (result.status === 'fulfilled') return { data: result.value };
  const forbidden = result.reason?.response?.status === 403;
  return { error: forbidden ? 'Your role does not have access to this report.' : describeRequestError(result.reason) };
}

const FinancePage: React.FC = () => {
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const [companyId] = useState(companyFromProfile);
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState('');
  const [accountsCount, setAccountsCount] = useState<number>();
  const [cash, setCash] = useState<Source<number>>({});
  const [commitments, setCommitments] = useState<Source<SupplierCommitments>>({});
  const [performance, setPerformance] = useState<Source<PerformanceOverview>>({});
  const [receivables, setReceivables] = useState<Source<ReceivablesReport>>({});
  const [pl, setPl] = useState<any>(null);
  const [bs, setBs] = useState<any>(null);
  const [recentJournals, setRecentJournals] = useState<any[]>([]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const q = companyId ? { companyId } : undefined;
      const [acctRes, cbRes, plRes, bsRes, arRes, jvRes, dueRes, perfRes] = await Promise.allSettled([
        apiService.get<{ data: any[] }>('/finance/accounts', q),
        apiService.get<any>('/finance/reports/cash-bank-book', q),
        apiService.get<any>('/finance/reports/pl', q),
        apiService.get<any>('/finance/reports/balance-sheet', q),
        apiService.get<any>('/finance/reports/ar', q),
        apiService.get<{ data: any[] }>('/finance/journals', { ...q, limit: 10 }),
        apiService.get<SupplierCommitments>('/finance/reports/supplier-commitments', q),
        apiService.get<PerformanceOverview>('/finance/reports/performance-overview', q),
      ]);
      // A failed read clears its figure, so an old value never sits under a new update time.
      setAccountsCount(acctRes.status === 'fulfilled' ? (acctRes.value.data || []).length : undefined);
      const cashBook = toSource(cbRes);
      setCash(cashBook.data ? { data: Number(cashBook.data.summary?.grandTotal) || 0 } : { error: cashBook.error });
      setCommitments(toSource(dueRes));
      setPerformance(toSource(perfRes));
      setReceivables(toSource(arRes));
      setPl(plRes.status === 'fulfilled' ? plRes.value : null);
      setBs(bsRes.status === 'fulfilled' ? bsRes.value : null);
      setRecentJournals(jvRes.status === 'fulfilled' ? jvRes.value.data || [] : []);
      setUpdatedAt(financeTimestamp());
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const ledgerFigures: Array<{ label: string; value: React.ReactNode; sub?: string; path?: string }> = [
    { label: 'Accounts Receivable', value: receivables.data ? receivableTotals(receivables.data).join(', ') : '—', path: '/finance/reports?tab=ar' },
    {
      label: 'Net Profit, All Posted',
      value: pl ? formatPkr(pl.netProfit) : '—',
      sub: pl ? `Revenue ${formatPkr(pl.revenue)}` : undefined,
      path: '/finance/reports?tab=pl',
    },
    { label: 'Balance Sheet Assets', value: bs ? formatPkr(bs.assets) : '—' },
    { label: 'Liabilities + Equity', value: bs ? formatPkr(bs.totalLiabilitiesAndEquity) : '—' },
    {
      label: 'Balance Sheet Check',
      value: bs ? <Tag color={bs.balanced ? 'success' : 'error'}>{bs.balanced ? 'Balanced' : 'Not balanced'}</Tag> : '—',
    },
    { label: 'Ledger Accounts', value: accountsCount ?? '—', path: '/finance/accounts' },
  ];

  return (
    <div style={{ padding: 24 }}>
      <DirectorOverviewStyles />
      <PageHeader
        title="Finance & Accounting Overview"
        subtitle="Real-time PKR Treasury, Receivables, Payables, GST, and Financial Statements for Pakistan Wire Industries"
        icon={<CalculatorOutlined />}
        extra={
          <Space wrap>
            <Button icon={<ReloadOutlined />} onClick={loadOverview} loading={loading}>
              Refresh
            </Button>
            <Button icon={<DatabaseOutlined />} onClick={() => navigate('/finance/accounts')}>
              Chart of Accounts
            </Button>
            <Button icon={<BankOutlined />} onClick={() => navigate('/finance/cash-bank')}>
              Cash & Bank Book
            </Button>
            <Button icon={<BarChartOutlined />} onClick={() => navigate('/finance/reports')}>
              Financial Reports
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/finance/journals')}>
              New Voucher
            </Button>
          </Space>
        }
      />

      <Row gutter={[24, 24]} style={{ marginBottom: 24 }}>
        <Col xs={24} xl={13}>
          <WorkingCapitalCard cash={cash} commitments={commitments} onRetry={loadOverview} onOpen={navigate} />
        </Col>
        <Col xs={24} xl={11}>
          <PerformanceCard performance={performance} onRetry={loadOverview} onOpen={navigate} />
        </Col>
        <Col xs={24} xl={10}>
          <ExpenseBreakdownCard performance={performance} onRetry={loadOverview} onOpen={navigate} />
        </Col>
        <Col xs={24} xl={14}>
          <UpcomingDuesCard commitments={commitments} receivables={receivables} onRetry={loadOverview} onOpen={navigate} />
        </Col>
      </Row>

      <Card
        title="Ledger Position"
        extra={updatedAt && <Text type="secondary">Updated {updatedAt}</Text>}
        style={{ marginBottom: 24 }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: token.marginLG,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {ledgerFigures.map((f) => (
            <div key={f.label}>
              <div className="fo-label">{f.label}</div>
              <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>{f.value}</div>
              {f.sub && <div className="fo-note">{f.sub}</div>}
              {f.path && (
                <Button type="link" size="small" style={{ paddingInline: 0 }} onClick={() => navigate(f.path!)}
                  aria-label={`Open ${f.label}`}>
                  Open
                </Button>
              )}
            </div>
          ))}
        </div>
      </Card>

      <Card
        title="Recent Posted Vouchers & Automated Journals"
        extra={
          <Button icon={<EditOutlined />} onClick={() => navigate('/finance/journals')}>
            Open Voucher Register
          </Button>
        }
      >
        <Table
          loading={loading}
          dataSource={recentJournals}
          rowKey="id"
          size="small"
          pagination={false}
          scroll={{ x: 820 }}
          columns={[
            {
              title: 'Voucher #',
              dataIndex: 'journalNumber',
              width: 170,
              render: (v, r) => (
                <Space size={4}>
                  <Tag color={r.voucherType === 'RV' ? 'green' : r.voucherType === 'PV' ? 'red' : 'blue'}>
                    {r.voucherType || 'JV'}
                  </Tag>
                  <Text code strong>{v}</Text>
                </Space>
              ),
            },
            {
              title: 'Date',
              dataIndex: 'entryDate',
              width: 115,
              render: (d) => (d ? dayjs(d).format('DD MMM YYYY') : '-'),
            },
            {
              title: 'Category',
              dataIndex: 'journalType',
              width: 145,
              render: (t) => <Tag>{String(t || 'GENERAL').replace(/_/g, ' ')}</Tag>,
            },
            { title: 'Description', dataIndex: 'description' },
            {
              title: 'Amount (PKR)',
              dataIndex: 'totalDebit',
              align: 'right',
              width: 145,
              render: (v) => <Text strong>{formatPkr(v)}</Text>,
            },
            {
              title: 'Status',
              dataIndex: 'status',
              width: 100,
              render: (s) => <Tag color={s === 'POSTED' ? 'success' : 'processing'}>{s}</Tag>,
            },
          ]}
        />
      </Card>
    </div>
  );
};

export default FinancePage;
