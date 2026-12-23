import { CurrencySummary, FinanceFilters, useFinanceDivision } from './FinanceFilters';
import { accountCurrency, accountLabel, currencyTotals, currencyPairs, companyFromProfile } from '../../utils/financeDisplay';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Card,
  Table,
  Row,
  Col,
  Statistic,
  Select,
  DatePicker,
  Button,
  Space,
  Tag,
  Typography,
  Form,
  App,
  theme,
} from 'antd';
import {
  BankOutlined,
  SwapOutlined,
  PrinterOutlined,
  DownloadOutlined,
  WalletOutlined,
  FileTextOutlined,
} from '@ant-design/icons';
import dayjs, { Dayjs } from 'dayjs';
import { useNavigate } from 'react-router-dom';
import apiService from '../../services/api';
import { PageHeader } from '../../components/shared';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import {
  ContraFields,
  FinanceSheetFrame,
  FinanceSheetTitle,
  NarrationField,
  VoucherHeaderFields,
  voucherDivisionId,
} from '../../components/finance/FinanceSheet';
import { formatPkr, downloadCsvFile, FISCAL_PRESETS, resolveFiscalPresetRange, FiscalPresetKey } from '../../utils/financeHelpers';
import { printFinancialStatementHtml } from '../../utils/printTemplates';
import { usePermission } from '../../hooks/usePermission';

const { Text } = Typography;
const { RangePicker } = DatePicker;

const CashBankBook: React.FC = () => {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const access = usePermission();
  const { can } = access;
  const canManageAccounts = can('finance.account.view');
  // A contra transfer posts immediately, so it needs both create and post rights.
  const canCreateContra = can('finance.journal.create') && can('finance.journal.post');
  const canExport = can('finance.report.cash_bank_book.export');
  const canPrint = can('finance.report.cash_bank_book.print');

  const [companyId] = useState(companyFromProfile);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<any>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<string | undefined>();
  const [preset, setPreset] = useState<FiscalPresetKey>('ALL');
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs] | null>(null);
  const division = useFinanceDivision('finance.report.cash_bank_book', access);
  const divisionId = division.id;
  const [applied, setApplied] = useState({ selectedAccountId, dateRange });
  const applyFilters = () => {
    division.apply();
    setApplied({ selectedAccountId, dateRange });
  };

  const [contraOpen, setContraOpen] = useState(false);
  const [submittingContra, setSubmittingContra] = useState(false);
  const [contraForm] = Form.useForm();


  const latestRequest = React.useRef(0);
  const fetchBook = useCallback(async () => {
    const request = ++latestRequest.current;
    if (!divisionId) return;
    const { selectedAccountId, dateRange } = applied;
    setLoading(true);
    try {
      const res = await apiService.get<any>('/finance/reports/cash-bank-book', {
        companyId: companyId || undefined,
        accountId: selectedAccountId || undefined,
        divisionId,
        from: dateRange ? dateRange[0].format('YYYY-MM-DD') : undefined,
        to: dateRange ? dateRange[1].format('YYYY-MM-DD') : undefined,
      });
      if (request !== latestRequest.current) return;
      setData(res);
    } catch {
      if (request !== latestRequest.current) return;
      setData(null);
      message.error('Failed to load Cash & Bank Book');
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [companyId, applied, divisionId, message]);

  useEffect(() => {
    fetchBook();
  }, [fetchBook]);

  const handlePresetChange = (val: FiscalPresetKey) => {
    setPreset(val);
    setDateRange(resolveFiscalPresetRange(val));
  };

  const handleContraSubmit = async () => {
    try {
      const values = await contraForm.validateFields();
      setSubmittingContra(true);
      await apiService.post('/finance/vouchers/contra', {
        companyId: companyId || undefined,
        entryDate: values.entryDate.format('YYYY-MM-DD'),
        fromAccountId: values.fromAccountId,
        toAccountId: values.toAccountId,
        amount: Number(values.amount),
        divisionId: voucherDivisionId(values.divisionId),
        paymentMode: values.paymentMode || 'BANK_TRANSFER',
        chequeNumber: values.chequeNumber || undefined,
        description: values.description || undefined,
        postImmediately: true,
      });
      message.success('Contra transfer voucher posted successfully');
      setContraOpen(false);
      contraForm.resetFields();
      fetchBook();
    } catch (err: any) {
      // Missing fields are marked on the form.
      if (err?.errorFields) return;
      message.error(err?.response?.data?.message || 'Failed to create contra transfer');
    } finally {
      setSubmittingContra(false);
    }
  };

  const accounts: any[] = data?.accounts || [];
  const transactions: any[] = data?.transactions || [];
  const selectedAccounts = accounts.filter(a => !applied.selectedAccountId || a.id === applied.selectedAccountId);
  const sum = data?.summary || { totalCash: 0, totalBank: 0, totalChequesInHand: 0, grandTotal: 0 };

  const handlePrint = () => {
    const { selectedAccountId, dateRange } = applied;
    const selAcct = accounts.find((a) => a.id === selectedAccountId);
    printFinancialStatementHtml({
      token,
      title: selAcct ? `Cash & Bank Book — ${selAcct.accountCode} ${selAcct.accountName}` : 'Cash & Bank Book (Consolidated)',
      periodLabel: dateRange
        ? `${dateRange[0].format('DD MMM YYYY')} to ${dateRange[1].format('DD MMM YYYY')}`
        : 'All Dates (Cumulative)',
      divisionLabel: division.divisions.find((d) => d.id === divisionId)?.name || 'All Divisions',
      summaryPairs: [
        ...currencyPairs(selectedAccounts, ['totalInflow', 'totalOutflow', 'closingBalance'], ['Receipts', 'Payments', 'Closing']),
        { label: 'Cash in Hand (1000)', value: formatPkr(sum.totalCash) },
        { label: 'Bank Balances', value: formatPkr(sum.totalBank) },
        { label: 'Total Inflows', value: formatPkr(data?.totalInflow || 0) },
        { label: 'Closing Balance', value: formatPkr(data?.closingBalance || 0) },
      ],
      headers: ['Date', 'Voucher #', 'Account', 'Particulars', 'Mode / Chq', 'Inflow (Dr)', 'Outflow (Cr)', 'Balance (PKR)'],
      rows: transactions.map((t) => [
        t.entryDate ? dayjs(t.entryDate).format('DD MMM YYYY') : '-',
        t.journalNumber || '-',
        `${accountLabel(t)} · ${accountCurrency(t)}`,
        t.description || '-',
        [t.paymentMode, t.chequeNumber ? `Chq #${t.chequeNumber}` : ''].filter(Boolean).join(' ') || '-',
        t.inflow > 0 ? formatPkr(t.inflow) : '-',
        t.outflow > 0 ? formatPkr(t.outflow) : '-',
        formatPkr(t.runningBalance),
      ]),
      rightAlignCols: [5, 6, 7],
    });
  };

  const handleExportCsv = () => {
    downloadCsvFile(
      'PWI_Cash_Bank_Book',
      ['Date', 'Voucher #', 'Voucher Type', 'Account Code', 'Account Title', 'Description', 'Mode', 'Cheque #', 'Inflow (PKR)', 'Outflow (PKR)', 'Running Balance (PKR)', 'Account currency'],
      [...transactions.map((t) => [
        t.entryDate ? dayjs(t.entryDate).format('YYYY-MM-DD') : '',
        t.journalNumber || '',
        t.voucherType || 'JV',
        t.accountCode || '',
        t.accountName || '',
        t.description || '',
        t.paymentMode || '',
        t.chequeNumber || '',
        t.inflow || 0,
        t.outflow || 0,
        t.runningBalance || 0,
        accountCurrency(t),
      ]), ...currencyTotals(selectedAccounts, ['totalInflow', 'totalOutflow', 'closingBalance']).map(({ code, values }) =>
        ['', '', '', '', '', 'Total', '', '', ...values, code])],
    );
  };

  return (
    <div style={{ padding: token.paddingLG, fontVariantNumeric: 'tabular-nums' }}>
      <PageHeader
        title="Cash & Bank Book"
        subtitle="Real-time Cash in Hand, corporate Bank balances, Uncleared Cheques, and Contra transfers in PKR"
        icon={<BankOutlined />}
        extra={
          <Space wrap>
            {canManageAccounts && (
              <Button icon={<BankOutlined />} onClick={() => navigate('/finance/accounts')}>
                Manage Bank Accounts
              </Button>
            )}
            {canCreateContra && divisionId && (
              <Button
                type="primary"
                icon={<SwapOutlined />}
                onClick={() => {
                  contraForm.resetFields();
                  contraForm.setFieldsValue({ divisionId, entryDate: dayjs(), paymentMode: 'BANK_TRANSFER' });
                  setContraOpen(true);
                }}
              >
                Contra Transfer (CV)
              </Button>
            )}
          </Space>
        }
      />

      <Row gutter={[24, 24]} style={{ marginBottom: 16 }}>
        <Col xs={24} sm={12} lg={6}>
          <Card size="small">
            <Statistic
              title="Cash in Hand (1000)"
              value={formatPkr(sum.totalCash)}
              prefix={<WalletOutlined />}
              valueStyle={{ color: token.colorSuccess }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card size="small">
            <Statistic
              title="Bank Accounts (PKR)"
              value={formatPkr(sum.totalBank)}
              prefix={<BankOutlined />}
              valueStyle={{ color: token.colorPrimary }}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card size="small">
            <Statistic
              title="Cheques in Hand (1020)"
              value={formatPkr(sum.totalChequesInHand)}
              prefix={<FileTextOutlined />}
            />
          </Card>
        </Col>
        <Col xs={24} sm={12} lg={6}>
          <Card size="small">
            <Statistic
              title="Total Liquid Treasury"
              value={formatPkr(sum.grandTotal)}
              valueStyle={{ color: token.colorPrimary, fontWeight: 700 }}
            />
          </Card>
        </Col>
      </Row>

      <CurrencySummary rows={selectedAccounts} fields={['totalInflow', 'totalOutflow', 'closingBalance']} labels={['Receipts', 'Payments', 'Closing']} />
      <Card title="Cash & Bank Account Balances" size="small" style={{ marginBottom: 16 }}>
        <Table
          dataSource={accounts}
          rowKey="id"
          pagination={false}
          size="small"
          scroll={{ x: 760 }}
          columns={[
            {
              title: 'Code',
              dataIndex: 'accountCode',
              width: 90,
              render: (c) => <Text code strong>{c}</Text>,
            },
            {
              title: 'Account / Bank Name',
              key: 'name',
              render: (_, a) => (
                <Space>
                  <Button
                    type="link"
                    style={{ padding: 0, fontWeight: selectedAccountId === a.id ? 700 : 500 }}
                    onClick={() => setSelectedAccountId(selectedAccountId === a.id ? undefined : a.id)}
                  >
                    {a.accountName}
                  </Button>
                  {a.bankName ? <Tag>{a.bankName}</Tag> : null}
                  {a.bankAccountNumber ? <Text type="secondary">A/C: {a.bankAccountNumber}</Text> : null}
                </Space>
              ),
            },
            { title: 'Opening', dataIndex: 'openingBalance', align: 'right', render: (v) => formatPkr(v) },
            { title: 'Total Receipts (Dr)', dataIndex: 'totalInflow', align: 'right', render: (v) => formatPkr(v) },
            { title: 'Total Payments (Cr)', dataIndex: 'totalOutflow', align: 'right', render: (v) => formatPkr(v) },
            {
              title: 'Closing Balance',
              dataIndex: 'closingBalance',
              align: 'right',
              render: (v) => <Text strong>{formatPkr(v)}</Text>,
            },
          ]}
        />
      </Card>

      <Card>
        <FinanceFilters>
        <Row gutter={[24, 24]} style={{ marginBottom: 16 }} align="middle">
          <Col xs={24} sm={12} lg={5}>
            <Select popupMatchSelectWidth={false}
              allowClear
              placeholder="All Cash & Bank Accounts"
              style={{ width: '100%' }}
              value={selectedAccountId}
              onChange={setSelectedAccountId}
              options={accounts.map((a) => ({
                value: a.id,
                label: accountLabel(a),
              }))}
            />
          </Col>
          <Col xs={24} sm={12} lg={5}>
            <Select popupMatchSelectWidth={false}
              value={preset}
              onChange={handlePresetChange}
              style={{ width: '100%' }}
              options={FISCAL_PRESETS}
            />
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <RangePicker format="DD/MM/YYYY"
              style={{ width: '100%' }}
              value={dateRange}
              onChange={(vals) => {
                setPreset(vals ? 'CUSTOM' : 'ALL');
                setDateRange(vals ? [vals[0]!, vals[1]!] : null);
              }}
            />
          </Col>
          <Col xs={24} sm={12} lg={4}>
            {division.picker}
          </Col>
          <Col xs={24} style={{ textAlign: 'right' }}>
            <Space>
              <Button type="primary" onClick={applyFilters} disabled={!divisionId} loading={loading}>Apply Filters</Button>
              {canExport && <Button icon={<DownloadOutlined />} disabled={loading || !divisionId} onClick={handleExportCsv} />}
              {canPrint && <Button icon={<PrinterOutlined />} disabled={loading || !divisionId} onClick={handlePrint} />}
            </Space>
          </Col>
        </Row>
        </FinanceFilters>

        <Table
          loading={loading}
          dataSource={transactions}
          rowKey="id"
          size="small"
          pagination={{ pageSize: 25 }}
          scroll={{ x: 900 }}
          columns={[
            {
              title: 'Date',
              dataIndex: 'entryDate',
              width: 110,
              render: (d) => (d ? dayjs(d).format('DD MMM YYYY') : '-'),
            },
            {
              title: 'Voucher #',
              dataIndex: 'journalNumber',
              width: 150,
              render: (v, r) => (
                <Space size={4}>
                  <Tag color={r.voucherType === 'RV' ? token.colorSuccess : r.voucherType === 'PV' ? token.colorError : token.colorPrimary}>
                    {r.voucherType || 'JV'}
                  </Tag>
                  <Text code>{v}</Text>
                </Space>
              ),
            },
            {
              title: 'Cash / Bank Account',
              key: 'acct',
              width: 210,
              render: (_, r) => `${r.accountCode} - ${r.accountName}`,
            },
            { title: 'Particulars', dataIndex: 'description' },
            {
              title: 'Inflow (Debit)',
              dataIndex: 'inflow',
              align: 'right',
              width: 130,
              render: (v) => (Number(v) > 0 ? <Text style={{ color: token.colorSuccess }} strong>{formatPkr(v)}</Text> : '-'),
            },
            {
              title: 'Outflow (Credit)',
              dataIndex: 'outflow',
              align: 'right',
              width: 130,
              render: (v) => (Number(v) > 0 ? <Text style={{ color: token.colorError }} strong>{formatPkr(v)}</Text> : '-'),
            },
            {
              title: 'Running Balance',
              dataIndex: 'runningBalance',
              align: 'right',
              width: 145,
              render: (v) => <Text strong>{formatPkr(v)}</Text>,
            },
          ]}
        />
      </Card>

      <EngineeringSheetModal
        title={<FinanceSheetTitle document="Accounting voucher" name="Contra Transfer" />}
        minimizedTitle="Contra Transfer"
        open={contraOpen}
        onCancel={() => setContraOpen(false)}
        width={960}
        height={680}
        destroyOnHidden
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="post" type="primary" loading={submittingContra} onClick={handleContraSubmit}>
            Post Contra Transfer
          </Button>,
        ]}
      >
        <FinanceSheetFrame form={contraForm}>
          <h3>Transfer details</h3>
          <div className="sheet-fields">
            <VoucherHeaderFields dateLabel="Voucher / Posting date" />
            <ContraFields accounts={accounts} />
            <NarrationField placeholder="e.g. Cash deposited from factory cash desk to primary current bank account" />
          </div>
        </FinanceSheetFrame>
      </EngineeringSheetModal>
    </div>
  );
};

export default CashBankBook;
