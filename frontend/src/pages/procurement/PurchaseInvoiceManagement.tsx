import React, { useState, useEffect, useCallback } from 'react';
import {
  Table, Button, Space, Tag, Modal, Form, Input, Select, App, Card,
  InputNumber, Row, Col, Segmented, theme,
} from 'antd';
import {
  PlusOutlined, SearchOutlined, CheckOutlined, ReloadOutlined,
  ApartmentOutlined, GlobalOutlined, FileTextOutlined, DeleteOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import { ProcurementAdminActions, ProcurementDocActions, useConfirmedAction } from '../../components/procurement/procurementActions';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import { formatDecimal } from '../../utils/numberFormat';
import { DraggableResizableModal } from '../../components/shared';
import './procurementResponsive.css';
import { getDefaultPurchaseTaxRate } from '../../utils/businessSettings';

interface InvoiceLineRow {
  key: string;
  poLineId?: string;
  grnLineId?: string;
  itemId: string;
  itemName: string;
  uomId: string;
  uomCode: string;
  invoicedQty: number;
  unitPrice: number;
  taxPercent: number;
  lineTotal: number;
}

interface PurchaseInvoice {
  id: string;
  invoiceCode: string;
  supplierInvoiceNumber: string;
  poCode?: string;
  supplierName?: string;
  supplierId?: string;
  divisionId?: string;
  divisionName?: string;
  purchaseType?: string;
  invoiceDate?: string;
  totalAmount: number;
  paidAmount?: number;
  paymentStatus: string;
  matchingStatus: string;
  varianceAmount?: number | null;
  status: string;
  poTotalAmount?: number;
  poReceivedAmount?: number;
  poInvoicedAmount?: number;
  remainingAmount?: number;
}

interface DivisionOption { id: string; code?: string; name: string; }

const DEFAULT_DIVISIONS: DivisionOption[] = [
  { id: 'div-wd', code: 'WD', name: 'Wire Drawing Division' },
  { id: 'div-galv', code: 'GALV', name: 'Galvanizing Division' },
  { id: 'div-spk', code: 'SPK', name: 'Spoke Plant Division' },
  { id: 'div-ccd', code: 'CCD', name: 'Control Cable Division' },
  { id: 'div-nail', code: 'NAIL', name: 'Nail & Fastener Division' },
  { id: 'div-corp', code: 'CORP', name: 'Corporate & Master Store' },
];

const STATUS_OPTIONS = ['DRAFT', 'APPROVED', 'POSTED', 'CANCELLED'];

const statusColorMap: Record<string, string> = {
  DRAFT: 'default', APPROVED: 'green', POSTED: 'purple', CANCELLED: 'red',
};

const paymentStatusColorMap: Record<string, string> = {
  UNPAID: 'red', PARTIAL: 'orange', PAID: 'green', OVERPAID: 'blue',
};

const matchingStatusColorMap: Record<string, string> = {
  PENDING: 'default',
  MATCHED: 'green',
  PARTIALLY_MATCHED: 'blue',
  OVER_INVOICED: 'red',
  OVER_RECEIVED: 'orange',
  UNRECEIVED: 'gold',
  VARIANCE: 'orange',
  EXCEPTION: 'red',
};

const PurchaseInvoiceManagement: React.FC = () => {
  const { message } = App.useApp();
  const confirmAction = useConfirmedAction();
  const { token } = theme.useToken();
  const [data, setData] = useState<PurchaseInvoice[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [modalVisible, setModalVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<string | undefined>(undefined);
  const [pageSize] = useState(20);
  const [paymentVisible, setPaymentVisible] = useState(false);
  const [paymentInvoice, setPaymentInvoice] = useState<PurchaseInvoice | null>(null);
  const [paymentForm] = Form.useForm();
  const [companyId, setCompanyId] = useState('');
  const [suppliers, setSuppliers] = useState<Array<{ id: string; name: string }>>([]);
  const [divisions, setDivisions] = useState<DivisionOption[]>(DEFAULT_DIVISIONS);
  const [purchaseOrders, setPurchaseOrders] = useState<any[]>([]);
  const [goodsReceipts, setGoodsReceipts] = useState<any[]>([]);
  const [bankCashAccounts, setBankCashAccounts] = useState<Array<{ id: string; accountCode: string; accountName: string; balance?: number }>>([]);
  const [invoiceLines, setInvoiceLines] = useState<InvoiceLineRow[]>([]);

  useEffect(() => {
    const erpUser = localStorage.getItem('erp_user');
    if (erpUser) {
      try { const p = JSON.parse(erpUser); if (p?.defaultCompanyId) setCompanyId(p.defaultCompanyId); } catch { /* ignore */ }
    }
    (async () => {
      try {
        const s = await apiService.get<{ data: Array<{ id: string; name: string }> }>('/procurement/suppliers', { limit: 200 });
        setSuppliers(s.data || []);
      } catch { /* ignore */ }
      try {
        const b = await apiService.get<{ data: Array<{ id: string; accountCode: string; accountName: string; balance?: number }> }>('/finance/accounts/bank-cash');
        setBankCashAccounts(b.data || []);
      } catch { /* ignore */ }
      try {
        const d = await apiService.get<any>('/divisions', { limit: 50, status: 'ACTIVE' });
        const divItems = Array.isArray(d) ? d : d?.data?.items || d?.data || [];
        if (divItems.length > 0) {
          setDivisions(divItems.map((x: any) => ({ id: x.id, code: x.divisionCode, name: x.name })));
        }
      } catch { /* keep defaults */ }
      try {
        const poRes = await apiService.get<any>('/procurement/orders', { limit: 100 });
        setPurchaseOrders(poRes?.data || (Array.isArray(poRes) ? poRes : []));
      } catch { /* ignore */ }
      try {
        const grnRes = await apiService.get<any>('/procurement/receipts', { limit: 100 });
        setGoodsReceipts(grnRes?.data || (Array.isArray(grnRes) ? grnRes : []));
      } catch { /* ignore */ }
    })();
  }, []);

  const fetchData = useCallback(async (pageNum: number = 1) => {
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: pageSize };
      if (search) params.search = search;
      if (filterStatus) params.status = filterStatus;
      const response = await apiService.get<{ data: PurchaseInvoice[]; total: number }>('/procurement/invoices', params);
      setData(response.data || []);
      setTotal(response.total || 0);
    } catch {
      message.error('Failed to fetch purchase invoices');
    } finally {
      setLoading(false);
    }
  }, [search, filterStatus, pageSize, message]);

  useEffect(() => { fetchData(page); }, [page, fetchData]);

  const generateInvoiceCode = useCallback(() => {
    const currentYear = new Date().getFullYear();
    const nextSeq = (total || data.length || 0) + 1;
    return `PINV-${currentYear}-${String(nextSeq).padStart(4, '0')}`;
  }, [total, data.length]);

  const syncSubtotalFromLines = (lines: InvoiceLineRow[]) => {
    const sum = lines.reduce((acc, r) => acc + Number(r.invoicedQty || 0) * Number(r.unitPrice || 0), 0);
    form.setFieldsValue({ subtotal: Number(sum.toFixed(2)) });
  };

  const handleSelectPo = async (poId: string | null) => {
    if (!poId) return;
    try {
      const res = await apiService.get<any>(`/procurement/orders/${poId}`);
      const po = res?.data || res;
      if (!po) return;
      form.setFieldsValue({
        supplierId: po.supplierId,
        divisionId: po.divisionId,
        purchaseType: po.purchaseType || 'LOCAL',
        currencyCode: po.currencyCode || 'PKR',
        grnId: undefined,
      });
      if (Array.isArray(po.lines) && po.lines.length > 0) {
        const mapped: InvoiceLineRow[] = po.lines.map((l: any, idx: number) => {
          const qty = Number(l.receivedQty || l.quantity || 0);
          const price = Number(l.unitPrice || 0);
          const tax = Number(l.taxPercent ?? 18);
          return {
            key: `inv_po_${idx}_${Date.now()}`,
            poLineId: l.id,
            itemId: l.itemId,
            itemName: l.item?.name || l.notes || l.item?.itemCode || 'Item',
            uomId: l.uomId,
            uomCode: l.uom?.code || 'KG',
            invoicedQty: qty,
            unitPrice: price,
            taxPercent: tax,
            lineTotal: Number((qty * price).toFixed(2)),
          };
        });
        setInvoiceLines(mapped);
        syncSubtotalFromLines(mapped);
        message.success(`Loaded ${mapped.length} line(s) from PO ${po.poCode}`);
      }
    } catch {
      message.error('Failed to load PO details');
    }
  };

  const handleSelectGrn = async (grnId: string | null) => {
    if (!grnId) return;
    try {
      const res = await apiService.get<any>(`/procurement/receipts/${grnId}`);
      const grn = res?.data || res;
      if (!grn) return;
      form.setFieldsValue({
        poId: grn.poId,
        supplierId: grn.supplierId,
        divisionId: grn.divisionId,
        purchaseType: grn.purchaseType || 'LOCAL',
      });
      if (Array.isArray(grn.lines) && grn.lines.length > 0) {
        const mapped: InvoiceLineRow[] = grn.lines.map((l: any, idx: number) => {
          const qty = Number(l.acceptedQty ?? l.receivedQty ?? l.quantity ?? 0);
          const price = Number(l.unitPrice ?? l.poLine?.unitPrice ?? 0);
          const tax = Number(l.poLine?.taxPercent ?? 18);
          return {
            key: `inv_grn_${idx}_${Date.now()}`,
            grnLineId: l.id,
            poLineId: l.poLineId,
            itemId: l.itemId,
            itemName: l.item?.name || l.notes || l.item?.itemCode || 'Item',
            uomId: l.uomId,
            uomCode: l.uom?.code || 'KG',
            invoicedQty: qty,
            unitPrice: price,
            taxPercent: tax,
            lineTotal: Number((qty * price).toFixed(2)),
          };
        });
        setInvoiceLines(mapped);
        syncSubtotalFromLines(mapped);
        message.success(`Loaded ${mapped.length} line(s) from GRN ${grn.receiptCode}`);
      }
    } catch {
      message.error('Failed to load GRN details');
    }
  };

  const handleLineChange = (key: string, field: 'invoicedQty' | 'unitPrice' | 'taxPercent', value: number) => {
    const updated = invoiceLines.map((row) => {
      if (row.key !== key) return row;
      const next = { ...row, [field]: Number(value || 0) };
      next.lineTotal = Number((next.invoicedQty * next.unitPrice).toFixed(2));
      return next;
    });
    setInvoiceLines(updated);
    syncSubtotalFromLines(updated);
  };

  const handleRemoveLine = (key: string) => {
    const updated = invoiceLines.filter((r) => r.key !== key);
    setInvoiceLines(updated);
    syncSubtotalFromLines(updated);
  };

  const handleCreate = () => {
    form.resetFields();
    setInvoiceLines([]);
    form.setFieldsValue({
      invoiceCode: generateInvoiceCode(),
      companyId,
      currencyCode: 'PKR',
      purchaseType: 'LOCAL',
      taxPercent: getDefaultPurchaseTaxRate(),
      discountAmount: 0,
      subtotal: 0,
    });
    setModalVisible(true);
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      setSubmitting(true);
      await apiService.post('/procurement/invoices', {
        ...values,
        companyId: companyId || values.companyId,
        lines: invoiceLines.length > 0
          ? invoiceLines.map((l) => ({
              poLineId: l.poLineId,
              grnLineId: l.grnLineId,
              itemId: l.itemId,
              uomId: l.uomId,
              invoicedQty: Number(l.invoicedQty || 0),
              quantity: Number(l.invoicedQty || 0),
              unitPrice: Number(l.unitPrice || 0),
              taxPercent: Number(l.taxPercent || 0),
              lineTotal: Number(l.lineTotal || 0),
            }))
          : undefined,
      });
      message.success(`Purchase Invoice ${values.invoiceCode} created`);
      setModalVisible(false);
      fetchData(page);
    } catch (error: any) {
      const msg = error?.response?.data?.message;
      message.error(Array.isArray(msg) ? msg[0] : 'Failed to create purchase invoice');
    } finally {
      setSubmitting(false);
    }
  };

  const INVOICE_ACTIONS: Record<string, { label: string; past: string; content: string; danger?: boolean }> = {
    approve: { label: 'Approve', past: 'approved', content: 'The invoice will be approved for posting and payment.' },
    post: {
      label: 'Post to Accounts',
      past: 'posted to Accounts Payable',
      content: 'The invoice is three-way matched and posted: GRN Clearing, input tax and Accounts Payable are updated. Only an Administrator can reverse it afterwards.',
      danger: true,
    },
  };

  const handleAction = (id: string, action: string, code?: string) => {
    const a = INVOICE_ACTIONS[action];
    return confirmAction({
      title: `${a.label}: purchase invoice ${code || ''}?`,
      content: a.content,
      okText: a.label,
      danger: a.danger,
      run: () => apiService.patch(`/procurement/invoices/${id}/${action}`),
      success: `Purchase invoice ${code || ''} ${a.past}.`,
      onDone: () => fetchData(page),
    });
  };

  const handlePayment = (invoice: PurchaseInvoice) => {
    const balance = Math.max(0, Number(invoice.totalAmount) - Number(invoice.paidAmount || 0));
    const defaultBank = bankCashAccounts.find((a) => a.accountCode === '1011') || bankCashAccounts[0];
    setPaymentInvoice(invoice);
    paymentForm.setFieldsValue({
      paidAmount: balance,
      paymentMode: 'BANK_TRANSFER',
      bankAccountId: defaultBank?.id,
      whtAmount: 0,
      chequeNumber: '',
    });
    setPaymentVisible(true);
  };

  const handlePaymentSubmit = async () => {
    if (!paymentInvoice) return;
    try {
      const values = await paymentForm.validateFields();
      await apiService.patch(`/procurement/invoices/${paymentInvoice.id}/record-payment`, {
        paidAmount: values.paidAmount,
        paymentMode: values.paymentMode,
        bankAccountId: values.bankAccountId || null,
        whtAmount: Number(values.whtAmount || 0),
        chequeNumber: values.chequeNumber?.trim() || null,
      });
      message.success('Supplier payment & GL voucher recorded successfully');
      setPaymentVisible(false);
      fetchData(page);
    } catch {
      message.error('Failed to record payment');
    }
  };

  const columns: ColumnsType<PurchaseInvoice> = [
    {
      title: 'Invoice Code',
      dataIndex: 'invoiceCode',
      key: 'invoiceCode',
      width: 140,
      render: (code) => <span style={{ fontWeight: 700, fontFamily: 'monospace', color: '#38bdf8', whiteSpace: 'nowrap' }}>{code}</span>,
    },
    { title: 'Supplier Inv #', dataIndex: 'supplierInvoiceNumber', key: 'supplierInvoiceNumber', width: 140 },
    { title: 'PO', dataIndex: 'poCode', key: 'poCode', width: 120 },
    { title: 'Supplier', dataIndex: 'supplierName', key: 'supplierName', width: 160 },
    { title: 'Date', dataIndex: 'invoiceDate', key: 'invoiceDate', width: 110 },
    { title: 'Total', dataIndex: 'totalAmount', key: 'totalAmount', width: 120, render: (v: unknown) => formatDecimal(v) },
    {
      title: 'PO Total', dataIndex: 'poTotalAmount', key: 'poTotalAmount', width: 110,
      render: (v: unknown) => formatDecimal(v),
    },
    {
      title: 'PO Recv', dataIndex: 'poReceivedAmount', key: 'poReceivedAmount', width: 110, align: 'right',
      render: (v: unknown) => formatDecimal(v),
    },
    {
      title: 'PO Invd', dataIndex: 'poInvoicedAmount', key: 'poInvoicedAmount', width: 110, align: 'right',
      render: (v: unknown) => formatDecimal(v),
    },
    {
      title: 'Remaining', dataIndex: 'remainingAmount', key: 'remainingAmount', width: 110, align: 'right',
      render: (v: unknown) => formatDecimal(v),
    },
    {
      title: 'Payment', dataIndex: 'paymentStatus', key: 'paymentStatus', width: 100,
      render: (s: string) => <Tag color={paymentStatusColorMap[s] || 'default'}>{s}</Tag>,
    },
    {
      title: 'Matching', dataIndex: 'matchingStatus', key: 'matchingStatus', width: 130,
      render: (s: string, record) => (
        <Space size={0} direction="vertical">
          <Tag color={matchingStatusColorMap[s] || 'default'}>{s}</Tag>
          {record.varianceAmount != null && Number(record.varianceAmount) !== 0 && (
            <span style={{ fontSize: 11, color: '#888' }}>var {formatDecimal(record.varianceAmount)}</span>
          )}
        </Space>
      ),
    },
    {
      title: 'Actions', key: 'actions', width: 320,
      render: (_, record) => (
        <Space size="small" wrap>
          {record.status === 'DRAFT' && <Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => handleAction(record.id, 'approve', record.invoiceCode)}>Approve</Button>}
          {record.status === 'APPROVED' && <Button size="small" type="primary" onClick={() => handleAction(record.id, 'post', record.invoiceCode)}>Post</Button>}
          {['APPROVED', 'POSTED'].includes(record.status) && record.paymentStatus !== 'PAID' && (
            <Button size="small" onClick={() => handlePayment(record)}>Pay</Button>
          )}
          <ProcurementDocActions load={() => loadProcurementDoc('invoices', record.id)} />
          <ProcurementAdminActions
            documentLabel="Purchase invoice"
            code={record.invoiceCode}
            status={record.status}
            endpoint={`/procurement/invoices/${record.id}`}
            cancelStatuses={['DRAFT', 'APPROVED']}
            deleteStatuses={['DRAFT', 'CANCELLED']}
            reopenStatuses={['CANCELLED', 'APPROVED']}
            onDone={() => fetchData(page)}
          />
        </Space>
      ),
    },
  ];

  return (
    <Card
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <FileTextOutlined style={{ fontSize: 20, color: '#38bdf8' }} />
          <span>Purchase Invoices</span>
        </div>
      }
      extra={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => fetchData(page)}>Refresh</Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate} style={{ fontWeight: 600 }}>Create Invoice</Button>
        </Space>
      }
    >
      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={24} sm={12} md={8}>
          <Input placeholder="Search invoices, PO, supplier..." prefix={<SearchOutlined />} value={search} onChange={(e) => setSearch(e.target.value)} onPressEnter={() => fetchData(1)} allowClear />
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Select placeholder="Filter by status" allowClear style={{ width: '100%' }} value={filterStatus} onChange={setFilterStatus}>
            {STATUS_OPTIONS.map(s => <Select.Option key={s} value={s}>{s}</Select.Option>)}
          </Select>
        </Col>
        <Col xs={24} sm={24} md={4}>
          <Button type="primary" onClick={() => fetchData(1)} block>Search</Button>
        </Col>
      </Row>

      <Table columns={columns} dataSource={data} rowKey="id" loading={loading}
        scroll={{ x: 'max-content' }}
        pagination={{ current: page, total, pageSize, onChange: setPage, showSizeChanger: false }} />

      <DraggableResizableModal
        title="Create Purchase Invoice"
        subtitle="🧾 Enter vendor bill details with 3-way matching, PO/GRN link & itemized invoice lines"
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={1100}
        height={720}
        footer={[
          <Button key="cancel" onClick={() => setModalVisible(false)}>Cancel</Button>,
          <Button key="submit" type="primary" loading={submitting} onClick={handleSubmit} style={{ fontWeight: 600 }}>
            Create & Save Invoice
          </Button>,
        ]}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="companyId" hidden><Input /></Form.Item>

          <Card size="small" style={{ marginBottom: 14, borderColor: token.colorBorderSecondary }}>
            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="invoiceCode" label={<span style={{ fontWeight: 600 }}>Invoice Code <Tag color="blue">Auto PINV</Tag></span>} rules={[{ required: true }]}>
                  <Input style={{ fontWeight: 700, fontFamily: 'monospace' }} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="supplierInvoiceNumber" label={<span style={{ fontWeight: 600 }}>Supplier Bill #</span>} rules={[{ required: true }]}>
                  <Input placeholder="Vendor physical invoice #" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="poId" label={<span style={{ fontWeight: 600 }}>Purchase Order (Auto-fill)</span>} rules={[{ required: true, message: 'Select a Purchase Order' }]}>
                  <Select
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    placeholder="Select PO..."
                    onChange={handleSelectPo}
                    options={purchaseOrders.map((po) => ({
                      value: po.id,
                      label: `${po.poCode} — ${po.supplierName || po.supplier?.name || ''} [${po.status}]`,
                    }))}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="grnId" label={<span style={{ fontWeight: 600 }}>Goods Receipt (GRN — 3-Way Match)</span>}>
                  <Select
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    placeholder="Select GRN (recommended)..."
                    onChange={handleSelectGrn}
                    options={goodsReceipts.map((grn) => ({
                      value: grn.id,
                      label: `${grn.receiptCode}${grn.poCode ? ` (${grn.poCode})` : ''} — ${grn.supplierName || grn.supplier?.name || ''}`,
                    }))}
                  />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="supplierId" label={<span style={{ fontWeight: 600 }}>Supplier</span>} rules={[{ required: true }]}>
                  <Select showSearch optionFilterProp="label" placeholder="Select supplier..." options={suppliers.map((s) => ({ value: s.id, label: s.name }))} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="divisionId" label={<span style={{ fontWeight: 600 }}><ApartmentOutlined style={{ marginRight: 4, color: '#10b981' }} />Division</span>}>
                  <Select placeholder="Select division..." allowClear options={divisions.map((d) => ({ value: d.id, label: `${d.code ? `[${d.code}] ` : ''}${d.name}` }))} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={4}>
                <Form.Item name="currencyCode" label={<span style={{ fontWeight: 600 }}>Currency</span>} initialValue="PKR">
                  <Input />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={4}>
                <Form.Item name="subtotal" label={<span style={{ fontWeight: 600 }}>Subtotal</span>} rules={[{ required: true }]}>
                  <InputNumber style={{ width: '100%' }} min={0} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={24} md={4}>
                <Form.Item name="purchaseType" label={<span style={{ fontWeight: 600 }}><GlobalOutlined style={{ marginRight: 4 }} />Origin</span>} initialValue="LOCAL">
                  <Segmented block options={[{ label: 'Local', value: 'LOCAL' }, { label: 'Import', value: 'IMPORT' }]} />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="taxPercent" label={<span style={{ fontWeight: 600 }}>Tax %</span>} initialValue={getDefaultPurchaseTaxRate()}>
                  <InputNumber style={{ width: '100%' }} min={0} max={100} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="discountAmount" label={<span style={{ fontWeight: 600 }}>Discount Amount</span>} initialValue={0}>
                  <InputNumber style={{ width: '100%' }} min={0} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={24} md={12}>
                <Form.Item name="notes" label={<span style={{ fontWeight: 600 }}>Notes / Remarks</span>}>
                  <Input placeholder="Additional invoice notes..." />
                </Form.Item>
              </Col>
            </Row>
          </Card>

          <Card
            size="small"
            title={<span style={{ fontWeight: 600 }}>Itemized Invoice Lines (3-Way PO / GRN Match)</span>}
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <Table
              size="small"
              rowKey="key"
              dataSource={invoiceLines}
              pagination={false}
              scroll={{ x: 'max-content' }}
              locale={{ emptyText: 'Select a Purchase Order or GRN above to auto-populate invoice line items' }}
              columns={[
                { title: 'Item', dataIndex: 'itemName', key: 'itemName', width: 220 },
                { title: 'UOM', dataIndex: 'uomCode', key: 'uomCode', width: 70 },
                {
                  title: 'Invoiced Qty',
                  key: 'invoicedQty',
                  width: 120,
                  render: (_, row) => (
                    <InputNumber
                      min={0}
                      value={row.invoicedQty}
                      onChange={(val) => handleLineChange(row.key, 'invoicedQty', Number(val || 0))}
                      style={{ width: '100%' }}
                    />
                  ),
                },
                {
                  title: 'Unit Price',
                  key: 'unitPrice',
                  width: 130,
                  render: (_, row) => (
                    <InputNumber
                      min={0}
                      value={row.unitPrice}
                      onChange={(val) => handleLineChange(row.key, 'unitPrice', Number(val || 0))}
                      style={{ width: '100%' }}
                    />
                  ),
                },
                {
                  title: 'GST %',
                  key: 'taxPercent',
                  width: 90,
                  render: (_, row) => (
                    <InputNumber
                      min={0}
                      max={100}
                      value={row.taxPercent}
                      onChange={(val) => handleLineChange(row.key, 'taxPercent', Number(val || 0))}
                      style={{ width: '100%' }}
                    />
                  ),
                },
                {
                  title: 'Line Total',
                  dataIndex: 'lineTotal',
                  key: 'lineTotal',
                  width: 120,
                  align: 'right',
                  render: (val) => <span style={{ fontWeight: 700 }}>{formatDecimal(val || 0)}</span>,
                },
                {
                  title: '',
                  key: 'remove',
                  width: 50,
                  render: (_, row) => (
                    <Button type="text" danger icon={<DeleteOutlined />} onClick={() => handleRemoveLine(row.key)} />
                  ),
                },
              ]}
            />
          </Card>
        </Form>
      </DraggableResizableModal>

      <Modal title="Record Supplier Payment" open={paymentVisible}
        onOk={handlePaymentSubmit} onCancel={() => setPaymentVisible(false)} width={560} okText="Post Payment Voucher">
        {paymentInvoice && (
          <Form form={paymentForm} layout="vertical">
            <p style={{ marginBottom: 12 }}>
              Invoice <b>{paymentInvoice.invoiceCode}</b> — Total Rs {formatDecimal(paymentInvoice.totalAmount)},
              Paid Rs {formatDecimal(paymentInvoice.paidAmount ?? 0)}, Remaining{' '}
              <b>Rs {formatDecimal(Math.max(0, Number(paymentInvoice.totalAmount) - Number(paymentInvoice.paidAmount || 0)))}</b>
            </p>
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item name="paidAmount" label="Gross Settlement Amount (PKR)" rules={[{ required: true }]}>
                  <InputNumber style={{ width: '100%' }} min={1} precision={2} prefix="Rs " />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="whtAmount" label="Withholding Tax (WHT Deducted)">
                  <InputNumber style={{ width: '100%' }} min={0} precision={2} prefix="Rs " />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={12}>
              <Col span={12}>
                <Form.Item name="paymentMode" label="Payment Mode" rules={[{ required: true }]}>
                  <Select
                    options={[
                      { label: 'Bank Transfer / IBFT', value: 'BANK_TRANSFER' },
                      { label: 'Cheque', value: 'CHEQUE' },
                      { label: 'Cash', value: 'CASH' },
                      { label: 'Pay Order', value: 'PAY_ORDER' },
                    ]}
                  />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item name="bankAccountId" label="Paid From (Cash / Bank Account)">
                  <Select
                    allowClear
                    placeholder="Select Cash or Bank Account"
                    options={bankCashAccounts.map((a) => ({
                      value: a.id,
                      label: `${a.accountCode} - ${a.accountName}`,
                    }))}
                  />
                </Form.Item>
              </Col>
            </Row>
            <Form.Item name="chequeNumber" label="Cheque / Transfer Reference # (Optional)">
              <Input placeholder="Optional cheque number or IBFT reference" />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </Card>
  );
};

export default PurchaseInvoiceManagement;
