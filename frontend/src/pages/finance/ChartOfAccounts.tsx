import { CurrencySummary, FinanceFilters, useFinanceDivision } from './FinanceFilters';
import { accountLabel, currencyTotals, companyFromProfile } from '../../utils/financeDisplay';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Card,
  Table,
  Button,
  Form,
  Input,
  Select,
  App,
  Row,
  Col,
  Tag,
  Space,
  Switch,
  Statistic,
  Typography,
  Popconfirm,
  theme,
} from 'antd';
import {
  PlusOutlined,
  SearchOutlined,
  DeleteOutlined,
  EditOutlined,
  BookOutlined,
  DownloadOutlined,
  BankOutlined,
  SafetyCertificateOutlined,
  DatabaseOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import { PageHeader } from '../../components/shared';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import { FinanceSheetFrame, FinanceSheetTitle, RequiredField } from '../../components/finance/FinanceSheet';
import { formatPkr, downloadCsvFile } from '../../utils/financeHelpers';
import AccountLedgerModal from './AccountLedgerModal';
import { usePermission } from '../../hooks/usePermission';

const { Text } = Typography;

interface Account {
  id: string;
  accountCode: string;
  accountName: string;
  accountType: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  normalBalance: 'DEBIT' | 'CREDIT';
  parentAccountId?: string | null;
  parentAccount?: { id: string; accountCode: string; accountName: string } | null;
  currency: string;
  isBankCash: boolean;
  isAr: boolean;
  isAp: boolean;
  bankName?: string | null;
  bankAccountNumber?: string | null;
  notes?: string | null;
  status: string;
  totalDebit?: number;
  totalCredit?: number;
  balance?: number;
}


const ChartOfAccounts: React.FC = () => {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const access = usePermission();
  const { can } = access;
  const canCreate = can('finance.account.create');
  const canUpdate = can('finance.account.update');
  const canDelete = can('finance.account.delete');
  const canExport = can('finance.account.export');
  const [data, setData] = useState<Account[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [companyId] = useState(companyFromProfile);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const division = useFinanceDivision('finance.account.view', access);
  const divisionId = division.id;
  const [applied, setApplied] = useState({ search, typeFilter });
  const applyFilters = () => {
    division.apply();
    setApplied({ search, typeFilter });
  };
  const [modalVisible, setModalVisible] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [ledgerModalAccount, setLedgerModalAccount] = useState<Account | null>(null);
  const [form] = Form.useForm();


  const latestRequest = React.useRef(0);
  const fetchData = useCallback(async () => {
    const request = ++latestRequest.current;
    if (!divisionId) return;
    const search = applied.search;
    setLoading(true);
    try {
      const res = await apiService.get<{ data: Account[] }>('/finance/accounts', {
        companyId: companyId || undefined,
        divisionId,
        search: search || undefined,
      });
      if (request !== latestRequest.current) return;
      setData(res.data || []);
    } catch {
      if (request !== latestRequest.current) return;
      setData([]);
      message.error('Failed to fetch Chart of Accounts');
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [companyId, applied.search, divisionId, message]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const filteredData = useMemo(() => {
    const { typeFilter } = applied;
    if (typeFilter === 'ALL') return data;
    if (typeFilter === 'BANK_CASH') {
      return data.filter(
        (a) => a.isBankCash || ['1000', '1010', '1011', '1012', '1020'].includes(a.accountCode),
      );
    }
    return data.filter((a) => a.accountType === typeFilter);
  }, [data, applied]);

  const summary = useMemo(() => {
    const bankCashCount = data.filter(a => a.isBankCash).length;
    return { bankCashCount };
  }, [data]);

  const openCreateModal = () => {
    setEditingAccount(null);
    form.resetFields();
    form.setFieldsValue({
      accountType: 'ASSET',
      normalBalance: 'DEBIT',
      currency: 'PKR',
      isBankCash: false,
      isAr: false,
      isAp: false,
      status: 'ACTIVE',
    });
    setModalVisible(true);
  };

  const openEditModal = (record: Account) => {
    setEditingAccount(record);
    form.resetFields();
    form.setFieldsValue({
      accountCode: record.accountCode,
      accountName: record.accountName,
      accountType: record.accountType,
      normalBalance: record.normalBalance,
      parentAccountId: record.parentAccountId || undefined,
      currency: record.currency || 'PKR',
      isBankCash: Boolean(record.isBankCash),
      isAr: Boolean(record.isAr),
      isAp: Boolean(record.isAp),
      bankName: record.bankName || '',
      bankAccountNumber: record.bankAccountNumber || '',
      notes: record.notes || '',
      status: record.status || 'ACTIVE',
    });
    setModalVisible(true);
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      setSaving(true);
      if (editingAccount) {
        await apiService.patch(`/finance/accounts/${editingAccount.id}`, values);
        message.success('Ledger account updated successfully');
      } else {
        await apiService.post('/finance/accounts', { ...values, companyId: companyId || undefined });
        message.success('Ledger account created successfully');
      }
      setModalVisible(false);
      form.resetFields();
      fetchData();
    } catch (err: any) {
      // Missing fields are marked on the form.
      if (err?.errorFields) return;
      message.error(err?.response?.data?.message || 'Failed to save account');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiService.delete(`/finance/accounts/${id}`);
      message.success('Account deleted');
      fetchData();
    } catch (err: any) {
      message.error(err?.response?.data?.message || 'Cannot delete account with journal entries or child accounts');
    }
  };

  const handleSeedStandard = async () => {
    setSeeding(true);
    try {
      const res = await apiService.post<{ data?: { seededCount?: number } }>(
        '/finance/accounts/seed-standard',
        undefined,
      );
      const count = res?.data?.seededCount ?? 0;
      message.success(
        count > 0
          ? `Added ${count} missing corporate COA account(s) in PKR`
          : 'All standard Pakistani corporate COA accounts are already configured',
      );
      fetchData();
    } catch {
      message.error('Failed to verify corporate COA');
    } finally {
      setSeeding(false);
    }
  };

  const handleExportCsv = () => {
    downloadCsvFile(
      'PWI_Chart_of_Accounts',
      ['Code', 'Account Title', 'Type', 'Normal Balance', 'Parent', 'Bank/Control', 'Bank Details', 'Currency', 'Debit (PKR)', 'Credit (PKR)', 'Closing Balance (PKR)', 'Status'],
      [...filteredData.map((a) => [
        a.accountCode,
        a.accountName,
        a.accountType,
        a.normalBalance,
        a.parentAccount ? `${a.parentAccount.accountCode} ${a.parentAccount.accountName}` : '',
        a.isBankCash ? 'Bank/Cash' : a.isAr ? 'AR Control' : a.isAp ? 'AP Control' : '',
        [a.bankName, a.bankAccountNumber].filter(Boolean).join(' - '),
        a.currency || 'PKR',
        Number(a.totalDebit || 0),
        Number(a.totalCredit || 0),
        Number(a.balance || 0),
        a.status,
      ]), ...currencyTotals(filteredData, ['totalDebit', 'totalCredit', 'balance']).map(({ code, values }) =>
        ['', 'Total', '', '', '', '', '', code, ...values, ''])],
    );
  };

  const columns: ColumnsType<Account> = [
    {
      title: 'Code',
      dataIndex: 'accountCode',
      key: 'accountCode',
      render: (code, r) => (
        <Space size={4}>
          {r.parentAccountId ? <Text type="secondary">{'\u2514'}</Text> : null}
          <Text code strong>
            {code}
          </Text>
        </Space>
      ),
    },
    {
      title: 'Account Title',
      dataIndex: 'accountName',
      key: 'accountName',
      render: (name, r) => (
        <div>
          <Text strong={!r.parentAccountId}>{name}</Text>
          {r.bankName || r.bankAccountNumber ? (
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {[r.bankName, r.bankAccountNumber].filter(Boolean).join(' | A/C: ')}
              </Text>
            </div>
          ) : null}
        </div>
      ),
    },
    {
      title: 'Class',
      dataIndex: 'accountType',
      key: 'accountType',
      render: (t: string) => <Tag color={token.colorPrimary}>{t}</Tag>,
    },
    {
      title: 'Normal',
      dataIndex: 'normalBalance',
      key: 'normalBalance',
      render: (n: string) => <Tag>{n}</Tag>,
    },
    {
      title: 'Classification',
      key: 'flags',
      render: (_, r) => (
        <Space size={4} wrap>
          {r.isBankCash && (
            <Tag icon={<BankOutlined />} color={token.colorPrimary}>
              Bank / Cash
            </Tag>
          )}
          {r.isAr && <Tag color={token.colorInfo}>AR Control</Tag>}
          {r.isAp && <Tag color={token.colorWarning}>AP Control</Tag>}
          {!r.isBankCash && !r.isAr && !r.isAp && r.parentAccount && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              Sub of {r.parentAccount.accountCode}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: 'Currency',
      dataIndex: 'currency',
      key: 'currency',
      align: 'center',
      render: (c) => <Tag>{c || 'PKR'}</Tag>,
    },
    {
      title: 'Live Balance (PKR)',
      dataIndex: 'balance',
      key: 'balance',
      align: 'right',
      render: (val: number, r) => {
        const bal = Number(val || 0);
        const color =
          Math.abs(bal) < 0.01
            ? token.colorTextTertiary
            : r.accountType === 'REVENUE' || r.accountType === 'ASSET'
              ? token.colorPrimary
              : token.colorText;
        return (
          <Button
            type="link"
            size="small"
            onClick={() => setLedgerModalAccount(r)}
            style={{ fontWeight: 700, padding: 0, color }}
          >
            {formatPkr(bal)}
          </Button>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 90,
      render: (s: string) => <Tag color={s === 'ACTIVE' ? 'success' : 'default'}>{s}</Tag>,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 145,
      render: (_, record) => (
        <Space size={4}>
          <Button
            type="text"
            size="small"
            icon={<BookOutlined />}
            title="View Account Ledger"
            onClick={() => setLedgerModalAccount(record)}
          />
          {canUpdate && (
            <Button
              type="text"
              size="small"
              icon={<EditOutlined />}
              title="Edit Account"
              onClick={() => openEditModal(record)}
            />
          )}
          {canDelete && (
            <Popconfirm
              title="Delete this account?"
              description="Only accounts with zero journal entries and no sub-accounts can be deleted."
              onConfirm={() => handleDelete(record.id)}
              okText="Delete"
            >
              <Button type="text" danger size="small" icon={<DeleteOutlined />} title="Delete Account" />
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  const isBankCashWatched = Form.useWatch('isBankCash', form);

  return (
    <div style={{ padding: '24px 24px 56px', fontVariantNumeric: 'tabular-nums' }}>
      <PageHeader
        title="Chart of Accounts"
        subtitle="Corporate General Ledger structure, configurable bank sub-accounts, and live PKR balances"
        icon={<DatabaseOutlined />}
        extra={
          <Space wrap>
            {(canCreate || canUpdate) && (
              <Button icon={<SafetyCertificateOutlined />} loading={seeding} onClick={handleSeedStandard}>
                Verify Corporate COA
              </Button>
            )}
            {canExport && (
              <Button icon={<DownloadOutlined />} disabled={loading || !divisionId} onClick={handleExportCsv}>
                Export CSV
              </Button>
            )}
            {canCreate && (
              <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
                Add Ledger / Bank Account
              </Button>
            )}
          </Space>
        }
      />

      <Row gutter={[24, 24]} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={6}>
          <Card size="small">
            <Statistic title="Total Ledger Accounts" value={data.length} suffix={`(${summary.bankCashCount} Cash/Bank)`} />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small">
            <CurrencySummary rows={data.filter(a => a.accountType === 'ASSET')} fields={['balance']} labels={['Total Assets']} />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small">
            <CurrencySummary rows={data.filter(a => a.accountType === 'LIABILITY')} fields={['balance']} labels={['Total Liabilities']} />
          </Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small">
            <CurrencySummary rows={data.filter(a => a.accountType === 'REVENUE')} fields={['balance']} labels={['Posted Sales / Revenue']} />
          </Card>
        </Col>
      </Row>

      <Card>
        <CurrencySummary rows={filteredData} fields={['totalDebit', 'totalCredit', 'balance']} labels={['Debit', 'Credit', 'Balance']} />
        <FinanceFilters>
        <Row gutter={[24, 24]} style={{ marginBottom: token.marginLG }} align="middle">
          <Col xs={24} md={8}>{division.picker}</Col>
          <Col><Button type="primary" onClick={applyFilters} disabled={!divisionId}>Apply Filters</Button></Col>
          <Col xs={24} md={10}>
            <Input
              prefix={<SearchOutlined />}
              placeholder="Search by account code or name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              allowClear
            />
          </Col>
          <Col xs={24} md={14}>
            <Space wrap>
              {[
                { key: 'ALL', label: `All (${data.length})` },
                { key: 'BANK_CASH', label: 'Bank & Cash' },
                { key: 'ASSET', label: 'Assets' },
                { key: 'LIABILITY', label: 'Liabilities' },
                { key: 'EQUITY', label: 'Equity' },
                { key: 'REVENUE', label: 'Revenue' },
                { key: 'EXPENSE', label: 'Expenses' },
              ].map((btn) => (
                <Button
                  key={btn.key}
                  type={typeFilter === btn.key ? 'primary' : 'default'}
                  onClick={() => setTypeFilter(btn.key)}
                >
                  {btn.label}
                </Button>
              ))}
            </Space>
          </Col>
        </Row>
        </FinanceFilters>

        <Table
          columns={columns}
          dataSource={filteredData}
          rowKey="id"
          loading={loading}
          size="small"
          pagination={{ pageSize: 50, showSizeChanger: true }}
          scroll={{ x: 'max-content' }}
        />
      </Card>

      <EngineeringSheetModal
        title={
          <FinanceSheetTitle
            document="Ledger account"
            name={editingAccount ? `${editingAccount.accountCode} · ${editingAccount.accountName}` : 'Ledger / Bank Account'}
            editing={Boolean(editingAccount)}
          />
        }
        minimizedTitle={editingAccount ? `Account ${editingAccount.accountCode}` : 'New Ledger Account'}
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={960}
        height={760}
        destroyOnHidden
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="save" type="primary" loading={saving} onClick={handleSubmit}>
            {editingAccount ? 'Save Changes' : 'Create Account'}
          </Button>,
        ]}
      >
        <FinanceSheetFrame form={form}>
          <h3>Account details</h3>
          <div className="sheet-fields">
            <RequiredField name="accountCode" label="Account code" rules={[{ required: true, whitespace: true, message: 'Enter an account code' }]}>
              <Input maxLength={50} placeholder="e.g. 1013" />
            </RequiredField>
            <RequiredField name="accountName" label="Account title" rules={[{ required: true, whitespace: true, message: 'Enter an account title' }]}>
              <Input maxLength={255} placeholder="e.g. Meezan Bank - Main Collection (PKR)" />
            </RequiredField>
            <RequiredField name="accountType" label="Account class">
              <Select popupMatchSelectWidth={false}
                onChange={(type: string) =>
                  form.setFieldValue('normalBalance', type === 'ASSET' || type === 'EXPENSE' ? 'DEBIT' : 'CREDIT')
                }
                options={['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'].map((v) => ({
                  label: v,
                  value: v,
                }))}
              />
            </RequiredField>
            <RequiredField name="normalBalance" label="Normal balance">
              <Select popupMatchSelectWidth={false}
                options={[
                  { label: 'DEBIT', value: 'DEBIT' },
                  { label: 'CREDIT', value: 'CREDIT' },
                ]}
              />
            </RequiredField>
            <RequiredField name="currency" label="Currency">
              <Select popupMatchSelectWidth={false}
                options={[
                  { label: 'PKR (Pakistani Rupee)', value: 'PKR' },
                  { label: 'USD', value: 'USD' },
                  { label: 'CNY', value: 'CNY' },
                ]}
              />
            </RequiredField>
            <Form.Item name="status" label="Status">
              <Select popupMatchSelectWidth={false}
                options={[
                  { label: 'ACTIVE', value: 'ACTIVE' },
                  { label: 'INACTIVE', value: 'INACTIVE' },
                ]}
              />
            </Form.Item>
            <Form.Item name="parentAccountId" label="Parent header account" className="fin-wide">
              <Select popupMatchSelectWidth={false}
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="Optional, e.g. 1010 Bank Accounts"
                options={data
                  .filter((a) => !editingAccount || a.id !== editingAccount.id)
                  .map((a) => ({
                    value: a.id,
                    label: accountLabel(a),
                  }))}
              />
            </Form.Item>
          </div>

          <h3>Classification</h3>
          <div className="sheet-fields">
            <div className="fin-wide fin-check-row">
              <Form.Item name="isBankCash" label="Bank / Cash account" valuePropName="checked">
                <Switch />
              </Form.Item>
              <Form.Item name="isAr" label="AR control account" valuePropName="checked">
                <Switch />
              </Form.Item>
              <Form.Item name="isAp" label="AP control account" valuePropName="checked">
                <Switch />
              </Form.Item>
            </div>
            {isBankCashWatched && (
              <>
                <Form.Item name="bankName" label="Bank name & branch">
                  <Input maxLength={120} placeholder="e.g. Meezan Bank, SITE II Karachi" />
                </Form.Item>
                <Form.Item name="bankAccountNumber" label="Account number / IBAN">
                  <Input maxLength={80} placeholder="e.g. PK45MEZN0002..." />
                </Form.Item>
              </>
            )}
            <Form.Item name="notes" label="Notes / Purpose" className="fin-wide">
              <Input.TextArea rows={2} maxLength={1000} placeholder="Optional accounting description or posting rules" />
            </Form.Item>
          </div>
        </FinanceSheetFrame>
      </EngineeringSheetModal>

      <AccountLedgerModal
        divisionId={divisionId}
        open={Boolean(ledgerModalAccount)}
        onClose={() => setLedgerModalAccount(null)}
        companyId={companyId}
        accountId={ledgerModalAccount?.id || null}
        accountLabel={
          ledgerModalAccount
            ? `${ledgerModalAccount.accountCode} — ${ledgerModalAccount.accountName}`
            : undefined
        }
      />
    </div>
  );
};

export default ChartOfAccounts;
