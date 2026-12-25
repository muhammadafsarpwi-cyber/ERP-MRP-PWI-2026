import { inDivision } from '../../components/procurement/sheetDivision';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Table, Button, Space, Tag, Modal, Form, Input, Select, App, Card,
  InputNumber, Row, Col, theme,
} from 'antd';
import {
  PlusOutlined, SearchOutlined, CheckOutlined, ReloadOutlined,
  FileTextOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import { apiErrorMessage, ProcurementAdminActions, ProcurementDocActions, useConfirmedAction } from '../../components/procurement/procurementActions';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetTitle, alignStore } from '../../components/procurement/ProcurementSheet';
import { PurchaseInvoiceSheetForm } from '../../components/procurement/PurchaseInvoiceSheetForm';
import type { InvoiceLineRow } from '../../components/procurement/PurchaseInvoiceSheetForm';
import PageHeader from '../../components/shared/PageHeader';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import { formatDecimal } from '../../utils/numberFormat';
import { receiptCurrency } from '../../utils/goodsReceiptPrint';
import './procurementResponsive.css';
import { getDefaultPurchaseTaxRate } from '../../utils/businessSettings';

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
  { id: 'd1000000-0000-0000-0000-000000000001', code: 'DIV-001-SPI', name: 'Spoke Division' },
  { id: 'd1000000-0000-0000-0000-000000000002', code: 'DIV-002-CCD', name: 'Control Cable Division' },
  { id: '0653339b-94d0-4cc5-b880-e07908b2015f', code: 'DIV-003-NB', name: 'NB Division' },
  { id: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec', code: 'DIV-004-MDE51', name: 'Main Division E-51' },
  { id: 'd1000000-0000-0000-0000-000000000005', code: 'DIV-005-WRD', name: 'WRD Division' },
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
  const sheetDivision = Form.useWatch('divisionId', form);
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
  // Everything on the linked order or receipt, so a scan can bring back a removed line.
  const [sourceLines, setSourceLines] = useState<InvoiceLineRow[]>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string; warehouseType?: string; divisionId?: string | null }>>([]);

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
        const w = await apiService.get<any>('/warehouses', { limit: 100 });
        setWarehouses(Array.isArray(w) ? w : w?.data?.items || w?.items || w?.data || []);
      } catch { /* The stock check then covers all warehouses. */ }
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

  const handleSelectPo = async (poId?: string) => {
    if (!poId) return;
    try {
      const res = await apiService.get<any>(`/procurement/orders/${poId}`);
      const po = res?.data || res;
      if (!po || form.getFieldValue('poId') !== poId) return;
      const division = form.getFieldValue('divisionId');
      if (!inDivision(po, division, divisions, warehouses)) {
        form.setFieldValue('poId', undefined);
        message.warning('Select a reference from the current division.');
        return;
      }
      form.setFieldsValue({
        supplierId: po.supplierId,
        divisionId: po.divisionId || division,
        warehouseId: po.warehouseId || undefined,
        purchaseType: po.purchaseType || 'LOCAL',
        currencyCode: po.currencyCode || 'PKR',
        grnId: undefined,
      });
      if (!po.warehouseId) alignStore(form, warehouses, divisions, form.getFieldValue('divisionId'));
      if (Array.isArray(po.lines) && po.lines.length > 0) {
        const mapped: InvoiceLineRow[] = po.lines.map((l: any, idx: number) => {
          const qty = Number(l.receivedQty || l.quantity || 0);
          const price = Number(l.unitPrice || 0);
          const tax = Number(l.taxPercent ?? 18);
          return {
            key: `inv_po_${idx}_${Date.now()}`,
            poLineId: l.id,
            itemId: l.itemId,
            itemCode: l.item?.itemCode,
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
        setSourceLines(mapped);
        syncSubtotalFromLines(mapped);
        message.success(`Loaded ${mapped.length} line(s) from PO ${po.poCode}`);
      }
    } catch {
      message.error('Failed to load PO details');
    }
  };

  const handleSelectGrn = async (grnId?: string) => {
    if (!grnId) return;
    try {
      const res = await apiService.get<any>(`/procurement/receipts/${grnId}`);
      const grn = res?.data || res;
      if (!grn || form.getFieldValue('grnId') !== grnId) return;
      const division = form.getFieldValue('divisionId');
      if (!inDivision(grn, division, divisions, warehouses)) {
        form.setFieldValue('grnId', undefined);
        message.warning('Select a reference from the current division.');
        return;
      }
      form.setFieldsValue({
        poId: grn.poId,
        supplierId: grn.supplierId,
        divisionId: grn.divisionId || division,
        warehouseId: grn.warehouseId || undefined,
        purchaseType: grn.purchaseType || 'LOCAL',
        currencyCode: receiptCurrency(grn),
      });
      if (Array.isArray(grn.lines) && grn.lines.length > 0) {
        const mapped: InvoiceLineRow[] = grn.lines.map((l: any, idx: number) => {
          const qty = Number(l.quantityAccepted ?? l.quantityReceived ?? 0);
          const price = Number(l.unitPrice ?? l.poLine?.unitPrice ?? 0);
          const tax = Number(l.poLine?.taxPercent ?? 18);
          return {
            key: `inv_grn_${idx}_${Date.now()}`,
            grnLineId: l.id,
            poLineId: l.poLineId,
            itemId: l.itemId,
            itemCode: l.item?.itemCode,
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
        setSourceLines(mapped);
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

  const handleRestoreLines = (restored: InvoiceLineRow[]) => {
    const updated = [...invoiceLines, ...restored];
    setInvoiceLines(updated);
    syncSubtotalFromLines(updated);
  };

  const handleCreate = () => {
    form.resetFields();
    setInvoiceLines([]);
    setSourceLines([]);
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
        warehouseId: undefined, // Stock check only; an invoice has no warehouse.
        invoiceDate: values.invoiceDate?.format('YYYY-MM-DD'),
        dueDate: values.dueDate?.format('YYYY-MM-DD'),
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
      if (error?.errorFields) {
        message.warning('Complete the required fields before saving');
        return;
      }
      message.error(apiErrorMessage(error, 'Failed to create purchase invoice'));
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
      render: (code) => <span style={{ fontWeight: 700, fontFamily: 'monospace', color: token.colorPrimaryText, whiteSpace: 'nowrap' }}>{code}</span>,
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
            <span style={{ fontSize: 11, color: token.colorTextSecondary }}>var {formatDecimal(record.varianceAmount)}</span>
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
    <>
    <PageHeader
      icon={<FileTextOutlined />}
      title="Purchase Invoices"
      extra={
        <Space wrap>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate} style={{ fontWeight: 600 }}>Create Purchase Invoice</Button>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => fetchData(page)}>Refresh</Button>
        </Space>
      }
    />
    <Card>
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

      <EngineeringSheetModal
        title={<ProcurementSheetTitle form={form} document="Purchase Invoice" codeField="invoiceCode" />}
        minimizedTitle="Purchase Invoice"
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={1160}
        height={800}
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="submit" type="primary" loading={submitting} onClick={handleSubmit} style={{ fontWeight: 600 }}>
            Create Purchase Invoice
          </Button>,
        ]}
      >
        <PurchaseInvoiceSheetForm
          form={form}
          active={modalVisible}
          companyId={companyId}
          orders={purchaseOrders.filter(po => inDivision(po, sheetDivision, divisions, warehouses)).map((po) => ({
            value: po.id,
            label: [po.poCode, po.supplierName || po.supplier?.name, po.status].filter(Boolean).join(' · '),
          }))}
          onOrder={handleSelectPo}
          receipts={goodsReceipts.filter(grn => inDivision(grn, sheetDivision, divisions, warehouses) &&
            inDivision(purchaseOrders.find(po => po.id === grn.poId), sheetDivision, divisions, warehouses)).map((grn) => ({
            value: grn.id,
            label: [grn.receiptCode, grn.poCode, grn.supplierName || grn.supplier?.name].filter(Boolean).join(' · '),
          }))}
          onReceipt={handleSelectGrn}
          suppliers={suppliers.filter(s => inDivision(s, sheetDivision, divisions)).map((s) => ({ value: s.id, label: s.name }))}
          divisions={divisions}
          onDivision={next => {
            const supplier = suppliers.find(s => s.id === form.getFieldValue('supplierId'));
            if (!inDivision(supplier, next, divisions)) form.setFieldValue('supplierId', undefined);
            const order = purchaseOrders.find(po => po.id === form.getFieldValue('poId'));
            const receipt = goodsReceipts.find(grn => grn.id === form.getFieldValue('grnId'));
            if ((order || receipt) && inDivision(order, next, divisions, warehouses) &&
                inDivision(receipt, next, divisions, warehouses) && inDivision(supplier, next, divisions)) return;
            form.setFieldsValue({ poId: undefined, grnId: undefined });
            setInvoiceLines([]);
            setSourceLines([]);
            form.setFieldValue('subtotal', 0);
          }}
          stores={warehouses}
          lines={invoiceLines}
          sourceLines={sourceLines}
          onLine={handleLineChange}
          onRestore={handleRestoreLines}
          onRemove={handleRemoveLine}
        />
      </EngineeringSheetModal>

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
    </>
  );
};

export default PurchaseInvoiceManagement;
