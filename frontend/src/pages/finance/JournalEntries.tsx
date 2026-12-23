import { CurrencySummary, FinanceFilters, useFinanceDivision } from './FinanceFilters';
import { accountCurrency, accountLabel, currencyTotals, companyFromProfile } from '../../utils/financeDisplay';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Card,
  Table,
  Button,
  Form,
  Input,
  Select,
  DatePicker,
  App,
  Tag,
  Space,
  Row,
  Col,
  Statistic,
  Drawer,
  Descriptions,
  Typography,
  Switch,
  Popconfirm,
  theme,
} from 'antd';
import {
  PlusOutlined,
  CheckCircleOutlined,
  RollbackOutlined,
  DeleteOutlined,
  PrinterOutlined,
  EyeOutlined,
  SearchOutlined,
  DownloadOutlined,
  EditOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs, { Dayjs } from 'dayjs';
import apiService from '../../services/api';
import { PageHeader, TableColumnSelector, useColumnVisibility, type JournalLine } from '../../components/shared';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import {
  AmountField,
  ContraFields,
  FinanceSheetFrame,
  FinanceSheetTitle,
  NarrationField,
  PillSwitch,
  RequiredField,
  VoucherHeaderFields,
  voucherDivisionId,
} from '../../components/finance/FinanceSheet';
import { JournalLinesSheet, journalProblem } from '../../components/finance/JournalLinesSheet';
import { formatPkr, downloadCsvFile } from '../../utils/financeHelpers';
import { printFinanceVoucherDocument } from '../../utils/printTemplates';
import { usePermission } from '../../hooks/usePermission';

const { Text } = Typography;
const { RangePicker } = DatePicker;


type VoucherMode = 'PAYMENT' | 'RECEIPT' | 'CONTRA' | 'GENERAL';

const VOUCHER_NAME: Record<VoucherMode, string> = {
  PAYMENT: 'Payment Voucher',
  RECEIPT: 'Receipt Voucher',
  CONTRA: 'Contra Transfer',
  GENERAL: 'Journal Voucher',
};

const JournalEntries: React.FC = () => {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const access = usePermission();
  const { can } = access;
  const canCreate = can('finance.journal.create');
  const canPost = can('finance.journal.post');
  const canReverse = can('finance.journal.reverse');
  const canDelete = can('finance.journal.delete');
  const canExport = can('finance.journal.export');
  const canPrint = can('finance.journal.print');

  const [data, setData] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [companyId] = useState(companyFromProfile);
  const [accounts, setAccounts] = useState<any[]>([]);

  // Filters
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL_ACTIVE');
  const [voucherTypeFilter, setVoucherTypeFilter] = useState<string>('ALL');
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs] | null>(null);
  const division = useFinanceDivision('finance.journal.view', access);
  const divisionId = division.id;
  const [applied, setApplied] = useState({ search, statusFilter, voucherTypeFilter, dateRange });
  const applyFilters = () => {
    division.apply();
    setApplied({ search, statusFilter, voucherTypeFilter, dateRange });
    setPage(1);
  };

  // Create Voucher modal
  const [modalVisible, setModalVisible] = useState(false);
  const [voucherMode, setVoucherMode] = useState<VoucherMode>('PAYMENT');
  const [submitting, setSubmitting] = useState(false);
  const [lines, setLines] = useState<JournalLine[]>([
    { key: '1', debit: 0, credit: 0 },
    { key: '2', debit: 0, credit: 0 },
  ]);
  const [form] = Form.useForm();

  // Detail Drawer
  const [detailVoucher, setDetailVoucher] = useState<any>(null);


  useEffect(() => {
    if (!divisionId || !modalVisible || accounts.length) return;
    let current = true;
    apiService
      .get<{ data: any[] }>('/finance/accounts', { companyId: companyId || undefined, divisionId })
      .then(res => { if (current) setAccounts(res.data || []); })
      .catch(() => { if (current) message.error('Unable to load voucher accounts'); });
    return () => { current = false; };
  }, [companyId, divisionId, modalVisible, accounts.length, message]);

  const bankCashAccounts = useMemo(
    () =>
      accounts.filter(
        (a) => a.status === 'ACTIVE' && (a.isBankCash || ['1000', '1010', '1011', '1012', '1020'].includes(a.accountCode)),
      ),
    [accounts],
  );

  const nonBankAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'ACTIVE'),
    [accounts],
  );

  const latestRequest = React.useRef(0);
  const fetchData = useCallback(async () => {
    const request = ++latestRequest.current;
    if (!divisionId) return;
    const { search, statusFilter, voucherTypeFilter, dateRange } = applied;
    setLoading(true);
    try {
      const res = await apiService.get<{ data: any[]; total: number }>('/finance/journals', {
        companyId: companyId || undefined,
        page,
        limit: 25,
        search: search || undefined,
        status: statusFilter === 'ALL_ACTIVE' ? undefined : statusFilter,
        voucherType: voucherTypeFilter === 'ALL' ? undefined : voucherTypeFilter,
        divisionId,
        from: dateRange ? dateRange[0].format('YYYY-MM-DD') : undefined,
        to: dateRange ? dateRange[1].format('YYYY-MM-DD') : undefined,
      });
      if (request !== latestRequest.current) return;
      setData(res.data || []);
      setTotal(res.total || 0);
    } catch {
      if (request !== latestRequest.current) return;
      setData([]);
      setTotal(0);
      message.error('Failed to load vouchers & journals');
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [companyId, page, applied, divisionId, message]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const openNewVoucherModal = (mode: VoucherMode = 'PAYMENT') => {
    setVoucherMode(mode);
    form.resetFields();
    form.setFieldsValue({
      divisionId,
      entryDate: dayjs(),
      paymentMode: 'BANK_TRANSFER',
      // Save as draft by default; a second user with posting rights posts it.
      postImmediately: false,
    });
    setLines([
      { key: '1', debit: 0, credit: 0 },
      { key: '2', debit: 0, credit: 0 },
    ]);
    setModalVisible(true);
  };

  const changeVoucherMode = (mode: VoucherMode) => {
    // Contra transfers do not offer pay orders.
    if (mode === 'CONTRA' && form.getFieldValue('paymentMode') === 'PAY_ORDER') {
      form.setFieldValue('paymentMode', 'BANK_TRANSFER');
    }
    setVoucherMode(mode);
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      const problem = voucherMode === 'GENERAL' ? journalProblem(lines) : undefined;
      if (problem) {
        message.error(problem);
        return;
      }
      setSubmitting(true);

      if (voucherMode === 'CONTRA') {
        await apiService.post('/finance/vouchers/contra', {
          companyId: companyId || undefined,
          entryDate: values.entryDate.format('YYYY-MM-DD'),
          fromAccountId: values.fromAccountId,
          toAccountId: values.toAccountId,
          amount: Number(values.amount),
          divisionId: voucherDivisionId(values.divisionId),
          paymentMode: values.paymentMode || 'BANK_TRANSFER',
          chequeNumber: values.chequeNumber || null,
          description: values.description || undefined,
          postImmediately: values.postImmediately === true,
        });
      } else if (voucherMode === 'PAYMENT' || voucherMode === 'RECEIPT') {
        const amt = Number(values.amount || 0);
        if (amt <= 0) {
          message.error('Voucher amount must be greater than zero');
          setSubmitting(false);
          return;
        }
        const payloadLines =
          voucherMode === 'PAYMENT'
            ? [
              {
                accountId: values.counterAccountId,
                debit: amt,
                credit: 0,
                description: values.description || 'Expense / Party payment',
              },
              {
                accountId: values.cashBankAccountId,
                debit: 0,
                credit: amt,
                description: values.description || 'Cash / Bank disbursement',
              },
            ]
            : [
              {
                accountId: values.cashBankAccountId,
                debit: amt,
                credit: 0,
                description: values.description || 'Cash / Bank receipt',
              },
              {
                accountId: values.counterAccountId,
                debit: 0,
                credit: amt,
                description: values.description || 'Receipt credit',
              },
            ];

        await apiService.post('/finance/journals', {
          companyId: companyId || undefined,
          journalType: voucherMode,
          voucherType: voucherMode === 'PAYMENT' ? 'PV' : 'RV',
          entryDate: values.entryDate.format('YYYY-MM-DD'),
          divisionId: voucherDivisionId(values.divisionId),
          paymentMode: values.paymentMode || 'BANK_TRANSFER',
          chequeNumber: values.chequeNumber || null,
          chequeDate: values.chequeDate ? values.chequeDate.format('YYYY-MM-DD') : null,
          bankAccountId: values.cashBankAccountId || null,
          description: values.description || `${voucherMode === 'PAYMENT' ? 'Payment' : 'Receipt'} Voucher`,
          postImmediately: values.postImmediately === true,
          lines: payloadLines,
        });
      } else {
        const cleanLines = lines.map((l) => ({
          accountId: l.accountId,
          debit: Number(l.debit || 0),
          credit: Number(l.credit || 0),
          description: l.description,
        }));
        await apiService.post('/finance/journals', {
          companyId: companyId || undefined,
          journalType: 'GENERAL',
          voucherType: 'JV',
          entryDate: values.entryDate.format('YYYY-MM-DD'),
          divisionId: voucherDivisionId(values.divisionId),
          description: values.description || 'General Journal Voucher',
          postImmediately: values.postImmediately === true,
          lines: cleanLines,
        });
      }

      message.success(
        values.postImmediately === true
          ? 'Voucher saved and posted to General Ledger'
          : 'Voucher saved as Draft',
      );
      setModalVisible(false);
      form.resetFields();
      fetchData();
    } catch (e: any) {
      // Missing fields are marked on the form.
      if (e?.errorFields) return;
      message.error(e?.response?.data?.message || 'Failed to save voucher');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = async (id: string, action: 'post' | 'reverse') => {
    try {
      await apiService.post(`/finance/journals/${id}/${action}`, undefined);
      message.success(action === 'post' ? 'Voucher posted successfully' : 'Voucher reversed successfully');
      if (detailVoucher?.id === id) setDetailVoucher(null);
      fetchData();
    } catch (e: any) {
      message.error(e?.response?.data?.message || `Failed to ${action} voucher`);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiService.delete(`/finance/journals/${id}`);
      message.success('Draft voucher deleted');
      if (detailVoucher?.id === id) setDetailVoucher(null);
      fetchData();
    } catch (e: any) {
      message.error(e?.response?.data?.message || 'Cannot delete posted voucher');
    }
  };

  const pageLines = data.flatMap(v => v.lines || []);
  const postedLines = data.filter(v => v.status === 'POSTED').flatMap(v => v.lines || []);
  const handleExportCsv = () => {
    downloadCsvFile(
      'PWI_Finance_Vouchers',
      ['Voucher #', 'V-Type', 'Date', 'Accounting Type', 'Division', 'Party', 'Description', 'Debit (PKR)', 'Credit (PKR)', 'Status', 'Account currencies'],
      [...data.map((r) => [
        r.journalNumber,
        r.voucherType || 'JV',
        r.entryDate ? dayjs(r.entryDate).format('YYYY-MM-DD') : '',
        r.journalType,
        r.divisionName || '',
        r.partyName || '',
        r.description || '',
        Number(r.totalDebit || 0),
        Number(r.totalCredit || 0),
        r.status,
        currencyTotals(r.lines || [], ['debit', 'credit']).map(g => g.code).join(' / '),
      ]), ...currencyTotals(pageLines, ['debit', 'credit']).map(({ code, values }) =>
        ['Page total', '', '', '', '', '', 'Page totals by account currency', ...values, '', code])],
    );
  };

  const summaryStats = useMemo(() => {
    const postedCount = data.filter((r) => r.status === 'POSTED').length;
    const draftCount = data.filter((r) => r.status === 'DRAFT').length;
    return { postedCount, draftCount };
  }, [data]);

  const columns: ColumnsType<any> = [
    {
      title: 'Voucher #',
      dataIndex: 'journalNumber',
      key: 'journalNumber',
      render: (num: string, r) => (
        <Space size={6}>
          <Tag color={token.colorPrimary}>
            {r.voucherType || 'JV'}
          </Tag>
          <Button
            type="link"
            size="small"
            style={{ padding: 0, fontFamily: 'monospace', fontWeight: 700 }}
            onClick={() => setDetailVoucher(r)}
          >
            {num}
          </Button>
        </Space>
      ),
    },
    {
      title: 'Date',
      dataIndex: 'entryDate',
      key: 'entryDate',
      render: (d: string) => (d ? dayjs(d).format('DD MMM YYYY') : '-'),
    },
    {
      title: 'Source / Category',
      dataIndex: 'journalType',
      key: 'journalType',
      render: (t: string) => <Tag>{String(t || 'GENERAL').replace(/_/g, ' ')}</Tag>,
    },
    {
      title: 'Narration & Party',
      dataIndex: 'description',
      key: 'description',
      render: (desc: string, r) => (
        <div>
          <Text strong>{desc || '-'}</Text>
          {(r.divisionName || r.partyName) && (
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {[r.divisionName, r.partyName].filter(Boolean).join(' • ')}
              </Text>
            </div>
          )}
        </div>
      ),
    },
    {
      title: 'Debit (PKR)',
      dataIndex: 'totalDebit',
      key: 'totalDebit',
      align: 'right',
      render: (v) => <Text strong>{formatPkr(v)}</Text>,
    },
    {
      title: 'Credit (PKR)',
      dataIndex: 'totalCredit',
      key: 'totalCredit',
      align: 'right',
      render: (v) => <Text strong>{formatPkr(v)}</Text>,
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      render: (s: string) => (
        <Tag color={s === 'POSTED' ? 'success' : s === 'DRAFT' ? 'processing' : s === 'ARCHIVED' ? 'default' : 'error'}>
          {s}
        </Tag>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_, r) => (
        <Space size={4}>
          <Button type="text" size="small" icon={<EyeOutlined />} title="View Details" onClick={() => setDetailVoucher(r)} />
          {canPrint && (
            <Button type="text" size="small" icon={<PrinterOutlined />} title="Print Formal Voucher" onClick={() => printFinanceVoucherDocument(r, token)} />
          )}
          {canPost && r.status === 'DRAFT' && (
            <Button
              type="text"
              size="small"
              icon={<CheckCircleOutlined />}
              style={{ color: token.colorSuccess }}
              title="Post Voucher"
              onClick={() => handleAction(r.id, 'post')}
            />
          )}
          {canReverse && r.status === 'POSTED' && !(r as any).isReversed && !/^Reversal of /.test(String((r as any).description || '')) && (
            <Popconfirm
              title="Post a reversing voucher? The original voucher stays posted and the reversal offsets it."
              onConfirm={() => handleAction(r.id, 'reverse')}
              okText="Reverse"
            >
              <Button type="text" size="small" danger icon={<RollbackOutlined />} title="Reverse Voucher" />
            </Popconfirm>
          )}
          {canDelete && r.status === 'DRAFT' && (
            <Popconfirm title="Delete draft voucher?" onConfirm={() => handleDelete(r.id)} okText="Delete">
              <Button type="text" size="small" danger icon={<DeleteOutlined />} title="Delete Draft" />
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  const { visibleColumns, selectorProps } = useColumnVisibility('pwi_cols_finance_journals', columns);

  return (
    <div style={{ padding: '24px 24px 56px', fontVariantNumeric: 'tabular-nums' }}>
      <PageHeader
        title="Vouchers & Journal Entries"
        subtitle="Record Payment Vouchers (PV), Receipt Vouchers (RV), Contra Transfers (CV), and Journal Vouchers (JV)"
        icon={<EditOutlined />}
        extra={
          <Space wrap>
            <TableColumnSelector {...selectorProps} />
            {canExport && (
              <Button icon={<DownloadOutlined />} disabled={loading || !divisionId} onClick={handleExportCsv}>
                Export CSV
              </Button>
            )}
            {canCreate && divisionId && (
              <>
                <Button onClick={() => openNewVoucherModal('PAYMENT')}>+ Payment (PV)</Button>
                <Button onClick={() => openNewVoucherModal('RECEIPT')}>+ Receipt (RV)</Button>
                <Button onClick={() => openNewVoucherModal('CONTRA')}>+ Contra (CV)</Button>
                <Button type="primary" icon={<PlusOutlined />} onClick={() => openNewVoucherModal('GENERAL')}>
                  New Voucher
                </Button>
              </>
            )}
          </Space>
        }
      />

      <Row gutter={[24, 24]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={8}>
          <Card size="small">
            <Statistic title="Matching Vouchers" value={total} suffix={`(${summaryStats.postedCount} posted on page)`} />
          </Card>
        </Col>
        <Col xs={12} sm={8}>
          <Card size="small">
            <CurrencySummary rows={postedLines} fields={['debit']} labels={['Posted page volume']} />
          </Card>
        </Col>
        <Col xs={24} sm={8}>
          <Card size="small">
            <Statistic title="Unposted Drafts (Page)" value={summaryStats.draftCount} />
          </Card>
        </Col>
      </Row>

      <CurrencySummary rows={pageLines} labels={['Page debit', 'Page credit']} />
      <Card>
        <FinanceFilters>
        <Row gutter={[24, 24]} style={{ marginBottom: 16 }}>
          <Col xs={24} md={6}>
            <Input
              prefix={<SearchOutlined />}
              placeholder="Search voucher #, narration, cheque #..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
              allowClear
            />
          </Col>
          <Col xs={12} md={4}>
            <Select popupMatchSelectWidth={false}
              value={voucherTypeFilter}
              onChange={(v) => {
                setVoucherTypeFilter(v);
              }}
              style={{ width: '100%' }}
              options={[
                { label: 'All Voucher Types', value: 'ALL' },
                { label: 'PV — Payment Voucher', value: 'PV' },
                { label: 'RV — Receipt Voucher', value: 'RV' },
                { label: 'CV — Contra Voucher', value: 'CV' },
                { label: 'JV — Journal Voucher', value: 'JV' },
              ]}
            />
          </Col>
          <Col xs={12} md={4}>
            <Select popupMatchSelectWidth={false}
              value={statusFilter}
              onChange={(v) => {
                setStatusFilter(v);
              }}
              style={{ width: '100%' }}
              options={[
                { label: 'Active (Excl. Archived)', value: 'ALL_ACTIVE' },
                { label: 'POSTED Only', value: 'POSTED' },
                { label: 'DRAFT Only', value: 'DRAFT' },
                { label: 'REVERSED Only', value: 'REVERSED' },
                { label: 'Archived Test History', value: 'ARCHIVED' },
              ]}
            />
          </Col>
          <Col xs={12} md={4}>
            {division.picker}
          </Col>
          <Col xs={12} md={6}>
            <RangePicker format="DD/MM/YYYY"
              style={{ width: '100%' }}
              value={dateRange}
              onChange={(vals) => {
                setDateRange(vals ? [vals[0]!, vals[1]!] : null);
              }}
            />
          </Col>
          <Col><Button type="primary" onClick={applyFilters} disabled={!divisionId}>Apply Filters</Button></Col>
        </Row>
        </FinanceFilters>

        <Table
          columns={visibleColumns}
          dataSource={data}
          rowKey="id"
          loading={loading}
          size="small"
          pagination={{
            current: page,
            total,
            pageSize: 25,
            onChange: setPage,
          }}
          scroll={{ x: 'max-content' }}
        />
      </Card>

      <EngineeringSheetModal
        title={<FinanceSheetTitle document="Accounting voucher" name={VOUCHER_NAME[voucherMode]} />}
        minimizedTitle={VOUCHER_NAME[voucherMode]}
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={1120}
        height={800}
        destroyOnHidden
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="save" type="primary" loading={submitting} onClick={handleSubmit}>
            Save Voucher
          </Button>,
        ]}
      >
        <FinanceSheetFrame form={form}>
          <PillSwitch
            label="Voucher type"
            value={voucherMode}
            onChange={changeVoucherMode}
            options={[
              { key: 'PAYMENT', label: 'Payment (PV)' },
              { key: 'RECEIPT', label: 'Receipt (RV)' },
              { key: 'CONTRA', label: 'Contra (CV)' },
              { key: 'GENERAL', label: 'Journal (JV)' },
            ]}
          />
          <h3>Voucher details</h3>
          <div className="sheet-fields">
            <VoucherHeaderFields dateLabel="Voucher / Posting date" />

            {(voucherMode === 'PAYMENT' || voucherMode === 'RECEIPT') && (
              <>
                <RequiredField
                  name="cashBankAccountId"
                  label={voucherMode === 'PAYMENT' ? 'Paid from · Cash / Bank (Credit)' : 'Deposited to · Cash / Bank (Debit)'}
                  rules={[{ required: true, message: 'Select a cash or bank account' }]}
                >
                  <Select popupMatchSelectWidth={false}
                    showSearch
                    optionFilterProp="label"
                    placeholder="Select a cash or bank account"
                    options={bankCashAccounts.map((a) => ({
                      value: a.id,
                      label: accountLabel(a),
                    }))}
                  />
                </RequiredField>
                <RequiredField
                  name="counterAccountId"
                  label={voucherMode === 'PAYMENT' ? 'Expense / Party account (Debit)' : 'Income / Party account (Credit)'}
                  rules={[{ required: true, message: 'Select a ledger account' }]}
                >
                  <Select popupMatchSelectWidth={false}
                    showSearch
                    optionFilterProp="label"
                    placeholder="Select a ledger account"
                    options={nonBankAccounts.map((a) => ({
                      value: a.id,
                      label: accountLabel(a),
                    }))}
                  />
                </RequiredField>
                <AmountField label="Amount (PKR)" />
                <Form.Item name="paymentMode" label="Payment mode">
                  <Select popupMatchSelectWidth={false}
                    options={[
                      { label: 'Bank Transfer / IBFT', value: 'BANK_TRANSFER' },
                      { label: 'Cheque', value: 'CHEQUE' },
                      { label: 'Cash', value: 'CASH' },
                      { label: 'Pay Order / PO', value: 'PAY_ORDER' },
                    ]}
                  />
                </Form.Item>
                <Form.Item name="chequeNumber" label="Cheque / Reference number">
                  <Input placeholder="Optional cheque or reference number" />
                </Form.Item>
              </>
            )}

            {voucherMode === 'CONTRA' && <ContraFields accounts={bankCashAccounts} />}

            <Form.Item
              name="postImmediately"
              label="Post to general ledger"
              valuePropName="checked"
              tooltip={canPost ? undefined : 'Requires posting permission. The voucher is saved as a draft.'}
            >
              <Switch checkedChildren="Post now" unCheckedChildren="Save as draft" disabled={!canPost} />
            </Form.Item>
            <NarrationField placeholder="Describe the transaction for the audit trail" />
          </div>

          {voucherMode === 'GENERAL' && (
            <JournalLinesSheet accounts={nonBankAccounts} value={lines} onChange={setLines} />
          )}
        </FinanceSheetFrame>
      </EngineeringSheetModal>

      <Drawer
        title={
          detailVoucher ? (
            <Space>
              <Tag color={token.colorPrimary}>
                {detailVoucher.voucherType || 'JV'}
              </Tag>
              <span>Voucher {detailVoucher.journalNumber}</span>
              <Tag color={detailVoucher.status === 'POSTED' ? 'success' : 'processing'}>
                {detailVoucher.status}
              </Tag>
            </Space>
          ) : (
            'Voucher Details'
          )
        }
        open={Boolean(detailVoucher)}
        onClose={() => setDetailVoucher(null)}
        width={760}
        extra={
          detailVoucher && (
            <Space>
              {canPrint && (
                <Button icon={<PrinterOutlined />} type="primary" onClick={() => printFinanceVoucherDocument(detailVoucher, token)}>
                  Print Voucher
                </Button>
              )}
              {canPost && detailVoucher.status === 'DRAFT' && (
                <Button onClick={() => handleAction(detailVoucher.id, 'post')}>Post Now</Button>
              )}
            </Space>
          )
        }
      >
        {detailVoucher && (
          <>
            <CurrencySummary rows={detailVoucher.lines || []} />
            <Descriptions bordered size="small" column={2} style={{ marginBottom: 16 }}>
              <Descriptions.Item label="Voucher #">{detailVoucher.journalNumber}</Descriptions.Item>
              <Descriptions.Item label="Date">
                {detailVoucher.entryDate ? dayjs(detailVoucher.entryDate).format('DD MMM YYYY') : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="Accounting Type">
                {String(detailVoucher.journalType || '').replace(/_/g, ' ')}
              </Descriptions.Item>
              <Descriptions.Item label="Period">
                {detailVoucher.period?.periodName || detailVoucher.period?.periodCode || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="Division">
                {detailVoucher.divisionName || 'Head Office / Shared'}
              </Descriptions.Item>
              <Descriptions.Item label="Party / Counterparty">
                {detailVoucher.partyName || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="Narration" span={2}>
                {detailVoucher.description || '-'}
              </Descriptions.Item>
            </Descriptions>

            <Table
              dataSource={detailVoucher.lines || []}
              rowKey="id"
              pagination={false}
              size="small"
              scroll={{ x: 'max-content' }}
              columns={[
                { title: '#', dataIndex: 'lineNumber', width: 45 },
                {
                  title: 'Account',
                  key: 'acct',
                  render: (_: unknown, l: any) => (
                    <Space>
                      <Text code>{l.account?.accountCode}</Text>
                      <Text>{l.account?.accountName} · {accountCurrency(l)}</Text>
                    </Space>
                  ),
                },
                { title: 'Particulars', dataIndex: 'description' },
                {
                  title: 'Debit (PKR)',
                  dataIndex: 'debit',
                  align: 'right',
                  render: (v) => (Number(v) > 0 ? formatPkr(v) : '-'),
                },
                {
                  title: 'Credit (PKR)',
                  dataIndex: 'credit',
                  align: 'right',
                  render: (v) => (Number(v) > 0 ? formatPkr(v) : '-'),
                },
              ]}
              summary={() => (
                <Table.Summary.Row>
                  <Table.Summary.Cell index={0} colSpan={3} align="right">
                    <Text strong>TOTAL (PKR)</Text>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={3} align="right">
                    <Text strong>{formatPkr(detailVoucher.totalDebit)}</Text>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={4} align="right">
                    <Text strong>{formatPkr(detailVoucher.totalCredit)}</Text>
                  </Table.Summary.Cell>
                </Table.Summary.Row>
              )}
            />
          </>
        )}
      </Drawer>
    </div>
  );
};

export default JournalEntries;
