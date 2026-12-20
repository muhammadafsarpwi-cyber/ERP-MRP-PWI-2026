import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Table, Button, Space, Tag, Form, Input, Select, App, Card,
  InputNumber, Row, Col, DatePicker, theme, Segmented,
  Tooltip,
} from 'antd';
import {
  PlusOutlined, EditOutlined, CloseOutlined,
  ApartmentOutlined, ShopOutlined, GlobalOutlined,
  ShoppingCartOutlined, FileDoneOutlined, TrophyOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { ProcurementAdminActions, ProcurementDocActions, useConfirmedAction } from '../../components/procurement/procurementActions';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import { usePermission } from '../../hooks/usePermission';
import { formatDecimal } from '../../utils/numberFormat';
import { ERPLineItems, ERPLine, DraggableResizableModal } from '../../components/shared';
import { SourcingHeader, StatusTag, useSourcingSummary } from './SourcingRegister';
import QuotationComparisonModal, { useAwardOrder } from './QuotationComparisonModal';
import './procurementResponsive.css';

interface Quotation {
  id: string;
  quotationCode: string;
  updatedAt?: string;
  supplierId?: string;
  supplierName?: string;
  supplier?: { id: string; name: string };
  rfqId?: string;
  rfqCode?: string;
  rfq?: { id: string; rfqCode: string; title?: string };
  divisionId?: string;
  divisionName?: string;
  warehouseId?: string;
  warehouseName?: string;
  purchaseType?: string;
  quotationDate?: string;
  validUntil?: string;
  deliveryLeadTimeDays?: number;
  paymentTerms?: string;
  totalAmount: number;
  status: string;
  notes?: string;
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

const STATUS_OPTIONS = ['DRAFT', 'RECEIVED', 'EVALUATED', 'SELECTED', 'REJECTED', 'EXPIRED', 'CANCELLED'];

const QuotationManagement: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const confirmAction = useConfirmedAction();
  const { isAdmin } = usePermission();
  const [data, setData] = useState<Quotation[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [modalVisible, setModalVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [editingItem, setEditingItem] = useState<Quotation | null>(null);
  const [form] = Form.useForm();
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState('ALL');
  const request = useRef(0);
  const [pageSize] = useState(20);
  const [lineItems, setLineItems] = useState<ERPLine[]>([]);
  const [companyId, setCompanyId] = useState('');
  const [suppliers, setSuppliers] = useState<Array<{ id: string; name: string }>>([]);
  const [divisions, setDivisions] = useState<DivisionOption[]>(DEFAULT_DIVISIONS);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string; warehouseType?: string }>>([]);
  const [rfqs, setRfqs] = useState<Array<{ id: string; rfqCode: string; title?: string; status: string }>>([]);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [compareRfqId, setCompareRfqId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [manualIds, setManualIds] = useState<string[]>();

  const watchedDivisionId = Form.useWatch('divisionId', form);
  const watchedWarehouseId = Form.useWatch('warehouseId', form);
  const selectedWarehouse = warehouses.find((w) => w.id === watchedWarehouseId);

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
        const rRes = await apiService.get<any>('/procurement/rfqs', { limit: 200 });
        const rList = Array.isArray(rRes) ? rRes : rRes?.data || [];
        setRfqs(rList);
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
    })();
  }, []);

  const fetchData = useCallback(async (pageNum: number = 1) => {
    const current = ++request.current;
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: pageSize };
      if (search) params.search = search;
      if (activeTab !== 'ALL') params.status = activeTab;
      const response = await apiService.get<{ data: Quotation[]; total: number }>('/procurement/quotations', params);
      if (current !== request.current) return;
      setData(response.data || []);
      setTotal(response.total || 0);
    } catch {
      if (current === request.current) message.error('Failed to fetch quotations');
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [search, activeTab, pageSize, message]);

  const { summary, fetchCounts } = useSourcingSummary();

  useEffect(() => { fetchCounts(); }, [fetchCounts]);
  useEffect(() => { fetchData(page); }, [page, fetchData]);

  const generateQuotationCode = useCallback(() => {
    const currentYear = new Date().getFullYear();
    const nextSeq = (total || data.length || 0) + 1;
    return `QT-${currentYear}-${String(nextSeq).padStart(4, '0')}`;
  }, [total, data.length]);

  const handleRfqChange = async (rfqId: string | null) => {
    setLineItems([]);
    if (!rfqId) return;
    try {
      const res = await apiService.get<any>(`/procurement/rfqs/${rfqId}`);
      const rfq = res?.data || res;
      if (!rfq || form.getFieldValue('rfqId') !== rfqId) return;

      form.setFieldsValue({
        supplierId: rfq.supplierId,
        divisionId: rfq.divisionId,
        warehouseId: rfq.warehouseId,
        purchaseType: rfq.purchaseType || 'LOCAL',
        notes: `Quotation against RFQ: ${rfq.rfqCode}${rfq.title ? ` (${rfq.title})` : ''}`,
      });

      if (rfq.lines && Array.isArray(rfq.lines) && rfq.lines.length > 0) {
        const mappedLines: ERPLine[] = rfq.lines.map((l: any, i: number) => {
          const qty = Number(l.quantity || 0);
          return {
            id: `quote_line_${i}_${Date.now()}`,
            itemId: l.itemId,
            itemCode: l.item?.itemCode || l.itemCode || '',
            itemName: l.item?.name || l.notes || l.itemName || 'Raw Material',
            uomId: l.uomId,
            uomCode: l.uom?.code || l.uomCode || 'KG',
            quantity: qty,
            rate: 0,
            unitPrice: 0,
            discountPercent: 0,
            taxPercent: 18,
            lineTotal: 0,
            totalPrice: 0,
          };
        });
        setLineItems(mappedLines);
        message.success(`RFQ ${rfq.rfqCode} linked! ${mappedLines.length} item(s) loaded. Please enter supplier quoted rates.`);
      }
    } catch {
      message.error('Failed to load RFQ items');
    }
  };

  const handleCreate = () => {
    setEditingItem(null);
    form.resetFields();
    form.setFieldsValue({
      quotationCode: generateQuotationCode(),
      purchaseType: 'LOCAL',
      quotationDate: dayjs(),
      validUntil: dayjs().add(30, 'day'),
    });
    setLineItems([]);
    setModalVisible(true);
  };

  const handleEdit = async (record: Quotation) => {
    try {
      const res = await apiService.get<{ data: Quotation & { lines: Array<{
        id: string; itemId: string; uomId: string; quantity: number; unitPrice: number;
        item?: { itemCode: string; name: string }; uom?: { code: string };
        totalPrice: number; discountPercent: number; leadTimeDays?: number; notes?: string;
      }> } }>('/procurement/quotations/' + record.id);
      record = res.data;
      setLineItems(res.data.lines.map(l => ({
        ...l, itemCode: l.item?.itemCode || '', itemName: l.item?.name || '', uomCode: l.uom?.code || '',
        quantity: Number(l.quantity), rate: Number(l.unitPrice), unitPrice: Number(l.unitPrice),
        discountPercent: Number(l.discountPercent), taxPercent: 0, lineTotal: Number(l.totalPrice),
      })));
    } catch {
      message.error('Could not load the quotation lines.');
      return;
    }
    form.resetFields();
    setEditingItem(record);
    form.setFieldsValue({
      ...record,
      quotationDate: record.quotationDate ? dayjs(record.quotationDate) : undefined,
      validUntil: record.validUntil ? dayjs(record.validUntil) : undefined,
      purchaseType: record.purchaseType || 'LOCAL',
    });
    setModalVisible(true);
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      if (lineItems.length === 0) {
        message.warning('Add at least one line item');
        return;
      }
      setSubmitting(true);
      const payload = {
        ...values,
        companyId: companyId || values.companyId,
        quotationDate: values.quotationDate ? dayjs(values.quotationDate).format('YYYY-MM-DD') : undefined,
        validUntil: values.validUntil ? dayjs(values.validUntil).format('YYYY-MM-DD') : undefined,
        lines: lineItems.map((l, i) => ({
          lineNumber: i + 1,
          itemId: l.itemId,
          uomId: l.uomId,
          quantity: Number(l.quantity || 0),
          unitPrice: Number(l.rate),
          discountPercent: Number(l.discountPercent || 0),
          taxPercent: Number(l.taxPercent ?? 18),
          leadTimeDays: (l as ERPLine & { leadTimeDays?: number }).leadTimeDays,
          notes: (l as ERPLine & { notes?: string }).notes,
          lineTotal: Number(l.lineTotal || 0),
        })),
      };
      if (editingItem) {
        await apiService.patch(`/procurement/quotations/${editingItem.id}`, payload);
        message.success('Quotation updated');
      } else {
        await apiService.post('/procurement/quotations', payload);
        message.success(`Quotation ${values.quotationCode} created`);
      }
      setModalVisible(false);
      fetchData(page);
      fetchCounts();
    } catch (error: any) {
      const msg = error?.response?.data?.message;
      message.error(Array.isArray(msg) ? msg[0] : 'Failed to save quotation');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = (id: string, action: string, code?: string) =>
    confirmAction({
      title: `Reject quotation ${code || ''}?`,
      content: 'The quotation will be marked as rejected and excluded from the award.',
      okText: 'Reject Quotation',
      danger: true,
      run: () => apiService.patch(`/procurement/quotations/${id}/${action}`),
      success: `Quotation ${code || ''} rejected.`,
      onDone: () => {
        fetchData(page);
        fetchCounts();
      },
    });

  const { award, awardingId, allowed } = useAwardOrder(() => {
    fetchData(page);
    fetchCounts();
    setSelectedIds([]);
  });

  const columns: ColumnsType<Quotation> = [
    {
      title: 'Quotation Code',
      dataIndex: 'quotationCode',
      key: 'quotationCode',
      width: 140,
      render: (code) => <span style={{ fontWeight: 700, fontFamily: 'monospace', color: token.colorPrimaryText, whiteSpace: 'nowrap' }}>{code}</span>,
    },
    {
      title: 'Supplier',
      key: 'supplier',
      width: 200,
      render: (_, record: any) => {
        const name = record.supplier?.name || record.supplierName || suppliers.find(s => s.id === record.supplierId)?.name || '—';
        return <span style={{ fontWeight: 600 }}>{name}</span>;
      },
    },
    {
      title: 'RFQ',
      dataIndex: 'rfqCode',
      key: 'rfqCode',
      width: 130,
      render: (r, record: any) => <span style={{ fontFamily: 'monospace', color: token.colorTextSecondary }}>{r || record.rfq?.rfqCode || '—'}</span>,
    },
    {
      title: 'Quotation Date',
      dataIndex: 'quotationDate',
      key: 'quotationDate',
      width: 120,
      render: (d) => d ? dayjs(d).format('DD/MM/YYYY') : '—',
    },
    {
      title: 'Valid Until',
      dataIndex: 'validUntil',
      key: 'validUntil',
      width: 120,
      render: (d) => d ? dayjs(d).format('DD/MM/YYYY') : '—',
    },
    {
      title: 'Total Amount',
      dataIndex: 'totalAmount',
      key: 'totalAmount',
      width: 140, align: 'right',
      render: (amount: number) => (
        <span style={{ fontWeight: 700, color: token.colorSuccessText }}>
          PKR {formatDecimal(amount || 0)}
        </span>
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 130,
      render: (status: string) => <StatusTag status={status} />,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 420,
      render: (_, record) => (
        <Space size="small" wrap>
          <Tooltip title={['RECEIVED', 'EVALUATED'].includes(record.status) ? 'Edit' : 'Edit (Administrator)'}>
            <Button
              size="small"
              icon={<EditOutlined />}
              onClick={() => handleEdit(record)}
              disabled={!(['RECEIVED', 'EVALUATED'].includes(record.status) || (isAdmin && record.status !== 'CANCELLED'))}
              aria-label={`Edit ${record.quotationCode}`}
            />
          </Tooltip>

          {record.rfqId && (
            <Button
              size="small"
              icon={<TrophyOutlined />}
              onClick={() => {
                setCompareRfqId(record.rfqId || null);
                setCompareModalOpen(true);
              }}
              style={{ borderColor: token.colorPrimary, color: token.colorPrimary, fontWeight: 600 }}
            >
              Compare Quotes
            </Button>
          )}

          {['RECEIVED', 'EVALUATED', 'SELECTED'].includes(record.status) && allowed(record.status) && (
            <Button size="small" type="primary" icon={<ShoppingCartOutlined />} loading={awardingId === record.id}
              disabled={!!awardingId} onClick={() => award(record.id, record.quotationCode,
                [record.supplier?.name, record.rfq?.rfqCode].filter(Boolean).join(' / '), record.updatedAt)}>
              {record.status === 'SELECTED' ? 'Generate PO' : 'Award & Generate PO'}
            </Button>
          )}

          {['RECEIVED', 'EVALUATED'].includes(record.status) && (
            <Button size="small" danger icon={<CloseOutlined />} onClick={() => handleAction(record.id, 'reject', record.quotationCode)}>
              Reject
            </Button>
          )}
          <ProcurementDocActions load={() => loadProcurementDoc('quotations', record.id)} />
          <ProcurementAdminActions
            documentLabel="Quotation"
            code={record.quotationCode}
            status={record.status}
            endpoint={`/procurement/quotations/${record.id}`}
            cancelStatuses={['RECEIVED', 'EVALUATED']}
            deleteStatuses={['RECEIVED', 'REJECTED', 'CANCELLED']}
            reopenStatuses={['SELECTED', 'REJECTED', 'CANCELLED', 'EVALUATED']}
            onDone={() => {
              fetchData(page);
              fetchCounts();
            }}
          />
        </Space>
      ),
    },
  ];

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 20, fontVariantNumeric: 'tabular-nums' }}>
      <SourcingHeader rfq={false} summary={summary} statuses={STATUS_OPTIONS} active={activeTab}
        onStatus={value => { setPage(1); setActiveTab(value); }}
        onSearch={value => { setPage(1); setSearch(value); }}
        onRefresh={() => { fetchData(page); fetchCounts(); }} onCreate={handleCreate}>
        <Space wrap>
          {selectedIds.length ? <Button type="text" onClick={() => setSelectedIds([])}>Clear selection</Button>
            : <span style={{ color: token.colorTextSecondary }}>Select 2 to 4 quotes across RFQs</span>}
          <Button type="primary" icon={<TrophyOutlined />} disabled={selectedIds.length < 2}
            onClick={() => { setManualIds(selectedIds); setCompareRfqId(null); setCompareModalOpen(true); }}>
            Compare Selected Quotes ({selectedIds.length})
          </Button>
        </Space>
      </SourcingHeader>
      <Card styles={{ body: { padding: 0 } }}>
        <Table<Quotation> rowSelection={{
          preserveSelectedRowKeys: true, selectedRowKeys: selectedIds, hideSelectAll: true,
          onChange: keys => {
            if (keys.length <= 4) setSelectedIds(keys.map(String));
            else message.info('Choose up to four quotations.');
          },
          getCheckboxProps: row => ({ disabled: selectedIds.length >= 4 && !selectedIds.includes(row.id) }),
        }} columns={columns} dataSource={data} rowKey="id" loading={loading}
        scroll={{ x: 'max-content' }}
        pagination={{ current: page, total, pageSize, onChange: setPage, showSizeChanger: false }} />
      </Card>

      <DraggableResizableModal
        title={editingItem ? `Edit Quotation (${editingItem.quotationCode})` : 'Create Supplier Quotation'}
        subtitle="💰 Manage supplier quotes with positive stock replenishment view, division routing and full pricing evaluation"
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={1120}
        height={760}
        footer={[
          <Button key="cancel" onClick={() => setModalVisible(false)}>Cancel</Button>,
          <Button key="submit" type="primary" loading={submitting} onClick={handleSubmit} style={{ fontWeight: 600 }}>
            {editingItem ? 'Update Quotation' : 'Create & Save Quotation'}
          </Button>,
        ]}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="companyId" hidden><Input /></Form.Item>

          <Card size="small" style={{ marginBottom: 14, background: token.colorFillAlter, borderColor: token.colorBorderSecondary }}>
            {/* RFQ Reference Link Row */}
            <Row gutter={16} style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '1px dashed ' + token.colorBorderSecondary }}>
              <Col span={14}>
                <Form.Item
                  name="rfqId"
                  rules={[{ required: true, message: 'Select an RFQ.' }]}
                  label={
                    <span style={{ fontWeight: 700, color: token.colorPrimaryText }}>
                      <FileDoneOutlined style={{ marginRight: 6 }} />
                      Link RFQ Reference (Auto-fill Items & Quantities)
                    </span>
                  }
                  style={{ marginBottom: 0 }}
                >
                  <Select
                    showSearch
                    disabled={!!editingItem}
                    placeholder="Select RFQ (e.g. RFQ-2026-0004) to load supplier & items..."
                    optionFilterProp="label"
                    onChange={handleRfqChange}
                    options={rfqs.filter(r => editingItem || !['CANCELLED', 'CLOSED', 'AWARDED'].includes(r.status)).map((r) => ({
                      value: r.id,
                      label: `${r.rfqCode}${r.title ? ` — ${r.title}` : ''} [${r.status}]`,
                    }))}
                  />
                </Form.Item>
              </Col>
              <Col span={10}>
                <div style={{ marginTop: 28, fontSize: 12, color: token.colorTextSecondary, lineHeight: '1.4' }}>
                  ⚡ Selecting an RFQ auto-populates supplier, division, target store & all line items.
                </div>
              </Col>
            </Row>

            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="quotationCode" label={<span style={{ fontWeight: 600 }}>Quotation Code <Tag color={token.colorPrimary}>Auto QT</Tag></span>} rules={[{ required: true }]}>
                  <Input style={{ fontWeight: 700, fontFamily: 'monospace' }} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="supplierId" label={<span style={{ fontWeight: 600 }}>Supplier</span>} rules={[{ required: true }]}>
                  <Select disabled={!!editingItem} showSearch optionFilterProp="label" placeholder="Select supplier..." options={suppliers.map((s) => ({ value: s.id, label: s.name }))} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="quotationDate" label={<span style={{ fontWeight: 600 }}>Quotation Date</span>}>
                  <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="validUntil" label={<span style={{ fontWeight: 600 }}>Valid Until</span>}>
                  <DatePicker style={{ width: '100%' }} format="DD/MM/YYYY" />
                </Form.Item>
              </Col>
            </Row>

            <Row gutter={[16, 12]}>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="divisionId" label={<span style={{ fontWeight: 600 }}><ApartmentOutlined style={{ marginRight: 4, color: token.colorSuccessText }} />Division</span>}>
                  <Select placeholder="Select division..." allowClear options={divisions.map((d) => ({ value: d.id, label: `${d.code ? `[${d.code}] ` : ''}${d.name}` }))} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={6}>
                <Form.Item name="warehouseId" label={<span style={{ fontWeight: 600 }}><ShopOutlined style={{ marginRight: 4, color: token.colorPrimary }} />Target Warehouse / Store</span>}>
                  <Select placeholder="Select warehouse..." allowClear options={warehouses.map((w) => ({ value: w.id, label: `${w.warehouseCode} — ${w.name}` }))} />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={4}>
                <Form.Item name="deliveryLeadTimeDays" label={<span style={{ fontWeight: 600 }}>Lead Time (Days)</span>}>
                  <InputNumber min={0} precision={0} style={{ width: '100%' }} placeholder="e.g. 7" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={12} md={4}>
                <Form.Item name="paymentTerms" label={<span style={{ fontWeight: 600 }}>Payment Terms</span>}>
                  <Input maxLength={100} placeholder="e.g. Net 30 / Cash" />
                </Form.Item>
              </Col>
              <Col xs={24} sm={24} md={4}>
                <Form.Item name="purchaseType" label={<span style={{ fontWeight: 600 }}><GlobalOutlined style={{ marginRight: 4 }} />Origin</span>} initialValue="LOCAL">
                  <Segmented block options={[{ label: 'Local', value: 'LOCAL' }, { label: 'Import', value: 'IMPORT' }]} />
                </Form.Item>
              </Col>
            </Row>
          </Card>

          <ERPLineItems
            companyId={companyId}
            value={lineItems}
            onChange={setLineItems}
            context="purchase"
            isPurchasable={true}
            divisionId={watchedDivisionId}
            warehouseId={watchedWarehouseId}
            warehouseType={selectedWarehouse?.warehouseType}
            label="Quotation Items"
            showAvailability={true}
          />

          <Row gutter={16} style={{ marginTop: 12 }}>
            <Col span={24}>
              <Form.Item name="notes" label={<span style={{ fontWeight: 600 }}>Supplier Notes & Terms</span>}>
                <Input.TextArea rows={2} placeholder="Payment terms, delivery timeline, warranty, or validity notes..." />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </DraggableResizableModal>

      <QuotationComparisonModal
        rfqId={compareRfqId}
        open={compareModalOpen}
        quotationIds={manualIds}
        onClose={() => { setCompareModalOpen(false); setManualIds(undefined); }}
        onAwardSuccess={() => {
          setSelectedIds([]);
          fetchData(page);
          fetchCounts();
        }}
      />
    </div>
  );
};

export default QuotationManagement;
