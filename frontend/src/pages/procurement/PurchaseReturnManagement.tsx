import { inDivision } from '../../components/procurement/sheetDivision';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Table, Button, Space, Tag, Form, Input, Select, App, Card,
  Row, Col, theme,
} from 'antd';
import {
  PlusOutlined, SearchOutlined, CheckOutlined, SendOutlined,
  ReloadOutlined, RollbackOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { apiErrorMessage, ProcurementAdminActions, ProcurementDocActions, useConfirmedAction } from '../../components/procurement/procurementActions';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetTitle, alignStore } from '../../components/procurement/ProcurementSheet';
import { PurchaseReturnSheetForm } from '../../components/procurement/PurchaseReturnSheetForm';
import PageHeader from '../../components/shared/PageHeader';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import { receiptCurrency } from '../../utils/goodsReceiptPrint';
import type { ERPLine } from '../../components/shared';
import './procurementResponsive.css';

interface PurchaseReturn {
  id: string;
  returnCode: string;
  poCode?: string;
  supplierId?: string;
  supplierName?: string;
  divisionId?: string;
  divisionName?: string;
  warehouseId?: string;
  warehouseName?: string;
  purchaseType?: string;
  returnDate?: string;
  status: string;
  reason?: string;
  notes?: string;
}

interface DivisionOption { id: string; code?: string; name: string; }

const DEFAULT_DIVISIONS: DivisionOption[] = [
  { id: 'd1000000-0000-0000-0000-000000000001', code: 'DIV-001-SPI', name: 'Spoke Division' },
  { id: 'd1000000-0000-0000-0000-000000000002', code: 'DIV-002-CCD', name: 'Control Cable Division' },
  { id: '0653339b-94d0-4cc5-b880-e07908b2015f', code: 'DIV-003-NB', name: 'NB Division' },
  { id: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec', code: 'DIV-004-MDE51', name: 'Main Division E-51' },
  { id: 'd1000000-0000-0000-0000-000000000005', code: 'DIV-005-WRD', name: 'WRD Division' },
];

const STATUS_OPTIONS = ['DRAFT', 'APPROVED', 'SHIPPED', 'RECEIVED_BY_SUPPLIER', 'COMPLETED', 'CANCELLED'];

const statusColorMap: Record<string, string> = {
  DRAFT: 'default', APPROVED: 'green', SHIPPED: 'blue',
  RECEIVED_BY_SUPPLIER: 'cyan', COMPLETED: 'purple', CANCELLED: 'red',
};

const PurchaseReturnManagement: React.FC = () => {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const confirmAction = useConfirmedAction();
  const [data, setData] = useState<PurchaseReturn[]>([]);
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
  const [lineItems, setLineItems] = useState<ERPLine[]>([]);
  const [companyId, setCompanyId] = useState('');
  const [suppliers, setSuppliers] = useState<Array<{ id: string; name: string }>>([]);
  const [divisions, setDivisions] = useState<DivisionOption[]>(DEFAULT_DIVISIONS);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string; warehouseType?: string; divisionId?: string | null }>>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<any[]>([]);
  const [goodsReceipts, setGoodsReceipts] = useState<any[]>([]);

  // Return rates are in the currency of the linked order or receipt.
  const [sheetCurrency, setSheetCurrency] = useState('PKR');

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
        let items: any[] = [];
        try {
          const w = await apiService.get<any>('/warehouses', { limit: 100 });
          items = Array.isArray(w) ? w : w?.data?.items || w?.items || w?.data || [];
        } catch {
          const w2 = await apiService.get<any>('/organization/warehouses', { limit: 100 });
          items = Array.isArray(w2) ? w2 : w2?.data?.items || w2?.items || w2?.data || [];
        }
        setWarehouses(items);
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
      const response = await apiService.get<{ data: PurchaseReturn[]; total: number }>('/procurement/returns', params);
      setData(response.data || []);
      setTotal(response.total || 0);
    } catch {
      message.error('Failed to fetch purchase returns');
    } finally {
      setLoading(false);
    }
  }, [search, filterStatus, pageSize, message]);

  useEffect(() => { fetchData(page); }, [page, fetchData]);

  const generateReturnCode = useCallback(() => {
    const currentYear = new Date().getFullYear();
    const nextSeq = (total || data.length || 0) + 1;
    return `PRT-${currentYear}-${String(nextSeq).padStart(4, '0')}`;
  }, [total, data.length]);

  const handleCreate = () => {
    form.resetFields();
    form.setFieldsValue({
      returnCode: generateReturnCode(),
      purchaseType: 'LOCAL',
      returnDate: dayjs(),
    });
    setLineItems([]);
    setSheetCurrency('PKR');
    setModalVisible(true);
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
        warehouseId: po.warehouseId,
        divisionId: po.divisionId || division,
        purchaseType: po.purchaseType || 'LOCAL',
        grnId: undefined,
      });
      setSheetCurrency(po.currencyCode || 'PKR');
      if (!po.warehouseId) alignStore(form, warehouses, divisions, form.getFieldValue('divisionId'));
      if (Array.isArray(po.lines) && po.lines.length > 0) {
        // Returnable quantity = quantity still received on the PO line (net of earlier returns).
        const returnable = po.lines.filter((l: any) => Number(l.receivedQuantity || 0) > 0);
        if (returnable.length === 0) {
          message.warning(`Nothing has been received on PO ${po.poCode} yet, so there is nothing to return.`);
          setLineItems([]);
          return;
        }
        const mapped: any[] = returnable.map((l: any, idx: number) => ({
          id: `ret_po_${idx}_${Date.now()}`,
          poLineId: l.id,
          itemId: l.itemId,
          itemCode: l.item?.itemCode || l.itemCode || '',
          itemName: l.item?.name || l.notes || 'Item',
          uomId: l.uomId,
          uomCode: l.uom?.code || l.uomCode || '',
          quantity: Number(l.receivedQuantity || 0),
          rate: Number(l.unitPrice || 0),
          unitPrice: Number(l.unitPrice || 0),
          discountPercent: 0,
          taxPercent: Number(l.taxPercent || 0),
          lineTotal: Number(l.receivedQuantity || 0) * Number(l.unitPrice || 0),
        }));
        setLineItems(mapped);
        message.success(`Loaded ${mapped.length} item(s) from PO ${po.poCode}`);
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
        warehouseId: grn.warehouseId,
        divisionId: grn.divisionId || division,
        purchaseType: grn.purchaseType || 'LOCAL',
      });
      setSheetCurrency(receiptCurrency(grn));
      if (Array.isArray(grn.lines) && grn.lines.length > 0) {
        const mapped: any[] = grn.lines.map((l: any, idx: number) => {
          // Default to the quantity accepted into stock on this GRN, capped by what is still
          // received on the PO line (earlier returns already reduced it).
          const accepted = Number(l.quantityAccepted ?? l.quantityReceived ?? 0);
          const stillReceived = l.poLine && l.poLine.receivedQuantity != null ? Number(l.poLine.receivedQuantity) : accepted;
          const qty = Math.max(0, Math.min(accepted, stillReceived));
          const rate = Number(l.unitPrice ?? l.poLine?.unitPrice ?? 0);
          return {
            id: `ret_grn_${idx}_${Date.now()}`,
            grnLineId: l.id,
            poLineId: l.poLineId,
            itemId: l.itemId,
            itemCode: l.item?.itemCode || l.itemCode || '',
            itemName: l.item?.name || l.notes || 'Item',
            uomId: l.uomId,
            uomCode: l.uom?.code || l.uomCode || '',
            quantity: qty,
            rate,
            unitPrice: rate,
            discountPercent: 0,
            taxPercent: 0,
            lineTotal: qty * rate,
          };
        });
        setLineItems(mapped);
        message.success(`Loaded ${mapped.length} item(s) from GRN ${grn.receiptCode}`);
      }
    } catch {
      message.error('Failed to load GRN details');
    }
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      if (lineItems.length === 0) {
        message.warning('Add at least one line item to return');
        return;
      }
      setSubmitting(true);
      const payload = {
        ...values,
        companyId: companyId || values.companyId,
        returnDate: values.returnDate ? dayjs(values.returnDate).format('YYYY-MM-DD') : undefined,
        lines: lineItems.map((l: any) => ({
          itemId: l.itemId,
          uomId: l.uomId,
          poLineId: l.poLineId,
          grnLineId: l.grnLineId,
          quantity: Number(l.quantity || 0),
          unitPrice: Number(l.rate || l.unitPrice || 0),
          reason: l.itemName || l.itemCode,
        })),
      };
      await apiService.post('/procurement/returns', payload);
      message.success(`Purchase Return ${values.returnCode} created`);
      setModalVisible(false);
      fetchData(page);
    } catch (error: any) {
      if (error?.errorFields) {
        message.warning('Complete the required fields before saving');
        return;
      }
      message.error(apiErrorMessage(error, 'Failed to create purchase return'));
    } finally {
      setSubmitting(false);
    }
  };

  const RETURN_ACTIONS: Record<string, { label: string; past: string; content: string; danger?: boolean }> = {
    approve: { label: 'Approve', past: 'approved', content: 'The return will be approved for shipment to the supplier.' },
    ship: { label: 'Mark as Shipped', past: 'marked as shipped', content: 'Confirm that the goods have been dispatched to the supplier.' },
    complete: {
      label: 'Complete & Post Debit Note',
      past: 'completed and the debit note posted',
      content: 'Stock leaves the warehouse and a debit note is posted to the supplier account. Only an Administrator can reverse this afterwards.',
      danger: true,
    },
  };

  const handleAction = (id: string, action: string, code?: string) => {
    const a = RETURN_ACTIONS[action];
    return confirmAction({
      title: `${a.label} for purchase return ${code || ''}?`,
      content: a.content,
      okText: a.label,
      danger: a.danger,
      run: () => apiService.patch(`/procurement/returns/${id}/${action}`),
      success: `Purchase return ${code || ''} ${a.past}.`,
      onDone: () => fetchData(page),
    });
  };

  const columns: ColumnsType<PurchaseReturn> = [
    {
      title: 'Return Code',
      dataIndex: 'returnCode',
      key: 'returnCode',
      width: 140,
      render: (code) => <span style={{ fontWeight: 700, fontFamily: 'monospace', color: token.colorErrorText, whiteSpace: 'nowrap' }}>{code}</span>,
    },
    { title: 'PO', dataIndex: 'poCode', key: 'poCode', width: 130 },
    { title: 'Supplier', dataIndex: 'supplierName', key: 'supplierName', width: 180 },
    {
      title: 'Return Date',
      dataIndex: 'returnDate',
      key: 'returnDate',
      width: 120,
      render: (d) => d ? dayjs(d).format('DD/MM/YYYY') : '—',
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 150,
      render: (status: string) => <Tag color={statusColorMap[status] || 'default'} style={{ fontWeight: 700 }}>{status}</Tag>,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 320,
      render: (_, record) => (
        <Space size="small" wrap>
          {record.status === 'DRAFT' && <Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => handleAction(record.id, 'approve', record.returnCode)}>Approve</Button>}
          {record.status === 'APPROVED' && <Button size="small" type="primary" icon={<SendOutlined />} onClick={() => handleAction(record.id, 'ship', record.returnCode)}>Ship</Button>}
          {(record.status === 'SHIPPED' || record.status === 'RECEIVED_BY_SUPPLIER') && (
            <Button size="small" type="primary" style={{ background: token.colorSuccess, borderColor: token.colorSuccess }} icon={<CheckOutlined />} onClick={() => handleAction(record.id, 'complete', record.returnCode)}>
              Complete & Post Debit
            </Button>
          )}
          <ProcurementDocActions load={() => loadProcurementDoc('returns', record.id)} />
          <ProcurementAdminActions
            documentLabel="Purchase return"
            code={record.returnCode}
            status={record.status}
            endpoint={`/procurement/returns/${record.id}`}
            cancelStatuses={['DRAFT', 'APPROVED', 'SHIPPED']}
            deleteStatuses={['DRAFT', 'CANCELLED']}
            reopenStatuses={['CANCELLED']}
            onDone={() => fetchData(page)}
          />
        </Space>
      ),
    },
  ];

  return (
    <>
    <PageHeader
      icon={<RollbackOutlined />}
      title="Purchase Returns"
      extra={
        <Space wrap>
          <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate} style={{ fontWeight: 600 }}>Create Purchase Return</Button>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => fetchData(page)}>Refresh</Button>
        </Space>
      }
    />
    <Card>
      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        <Col xs={24} sm={12} md={8}>
          <Input placeholder="Search returns, PO..." prefix={<SearchOutlined />} value={search} onChange={(e) => setSearch(e.target.value)} onPressEnter={() => fetchData(1)} allowClear />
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
        title={<ProcurementSheetTitle form={form} document="Purchase Return" codeField="returnCode" />}
        minimizedTitle="Purchase Return"
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={1160}
        height={800}
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="submit" type="primary" loading={submitting} onClick={handleSubmit} style={{ fontWeight: 600 }}>
            Create Purchase Return
          </Button>,
        ]}
      >
        <PurchaseReturnSheetForm
          form={form}
          active={modalVisible}
          companyId={companyId}
          currency={sheetCurrency}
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
            setLineItems([]);
            setSheetCurrency('PKR');
          }}
          stores={warehouses}
          lines={lineItems}
          onLines={setLineItems}
        />
      </EngineeringSheetModal>
    </Card>
    </>
  );
};

export default PurchaseReturnManagement;
