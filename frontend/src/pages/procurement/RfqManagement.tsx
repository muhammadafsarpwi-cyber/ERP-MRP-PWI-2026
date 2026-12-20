import { inDivision } from '../../components/procurement/sheetDivision';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import './procurementResponsive.css';
import { SourcingHeader, StatusTag, useSourcingSummary } from './SourcingRegister';
import QuotationComparisonModal from './QuotationComparisonModal';
import {
  Table, Button, Space, Form, Input, Select, App, Card, theme,
  Tooltip,
} from 'antd';
import {
  PlusOutlined, EditOutlined, SendOutlined,
  TrophyOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import apiService from '../../services/api';
import { ProcurementAdminActions, ProcurementDocActions, useConfirmedAction } from '../../components/procurement/procurementActions';
import { loadProcurementDoc } from '../../utils/procurementDocBuilders';
import { usePermission } from '../../hooks/usePermission';
import { EngineeringSheetForm, EngineeringSheetModal, SheetTitle } from '../../components/procurement/EngineeringSheetForm';
import { ERPLine } from '../../components/shared';

interface Rfq {
  id: string;
  rfqCode: string;
  title?: string;
  supplierId?: string;
  supplier?: { id: string; name: string };
  supplierName?: string;
  rfqSuppliers?: Array<{
    id: string;
    supplierId: string;
    status: 'PENDING' | 'QUOTED' | 'DECLINED' | string;
    supplier?: { id: string; name: string };
  }>;
  issueDate?: string;
  dueDate?: string;
  notes?: string;
  divisionId?: string;
  divisionName?: string;
  warehouseId?: string;
  warehouseName?: string;
  purchaseType?: string;
  status: string;
  lines?: any[];
}

// The RFQ contract has only a bid deadline. Keep the optional delivery
// request human-readable in notes, separate from that deadline.
const deliveryLine = /^Requested delivery date: (\d{4}-\d{2}-\d{2})$/m;

function deliveryNotes(notes: string, date?: dayjs.Dayjs | null) {
  const label = date ? 'Requested delivery date: ' + date.format('YYYY-MM-DD') : '';
  if (deliveryLine.test(notes)) return notes.replace(deliveryLine, label);
  return [notes, label].filter(Boolean).join('\n');
}

interface DropdownOption { id: string; name: string; }
interface DivisionOption { id: string; code?: string; name: string; }
interface RequisitionOption { id: string; requisitionCode: string; title?: string; status: string; }

const DEFAULT_DIVISIONS: DivisionOption[] = [
  { id: 'd1000000-0000-0000-0000-000000000001', code: 'DIV-001-SPI', name: 'Spoke Division' },
  { id: 'd1000000-0000-0000-0000-000000000002', code: 'DIV-002-CCD', name: 'Control Cable Division' },
  { id: '0653339b-94d0-4cc5-b880-e07908b2015f', code: 'DIV-003-NB', name: 'NB Division' },
  { id: '83ecd746-1cc9-4849-bec4-d00bcc3ceeec', code: 'DIV-004-MDE51', name: 'Main Division E-51' },
];

const STATUS_OPTIONS = ['DRAFT', 'SENT', 'PARTIAL_RESPONSE', 'RESPONSE_RECEIVED', 'EVALUATED', 'AWARDED', 'CLOSED', 'CANCELLED'];

const RfqManagement: React.FC = () => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const confirmAction = useConfirmedAction();
  const { isAdmin } = usePermission();
  const [searchParams, setSearchParams] = useSearchParams();
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [compareRfqId, setCompareRfqId] = useState<string | null>(null);
  const [data, setData] = useState<Rfq[]>([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [modalVisible, setModalVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [editingItem, setEditingItem] = useState<Rfq | null>(null);
  const [form] = Form.useForm();
  const sheetDivision = Form.useWatch('divisionId', form);
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState('ALL');
  const request = useRef(0);
  const [pageSize] = useState(20);
  const [suppliers, setSuppliers] = useState<DropdownOption[]>([]);
  const [requisitions, setRequisitions] = useState<RequisitionOption[]>([]);
  const [divisions, setDivisions] = useState<DivisionOption[]>(DEFAULT_DIVISIONS);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string; warehouseType?: string }>>([]);
  const [lineItems, setLineItems] = useState<ERPLine[]>([]);
  const [companyId, setCompanyId] = useState('');

  // Quick Quotation Entry State
  const [quoteModalVisible, setQuoteModalVisible] = useState(false);
  const [quoteForm] = Form.useForm();
  const [quoteLineItems, setQuoteLineItems] = useState<ERPLine[]>([]);
  const [quoteSubmitting, setQuoteSubmitting] = useState(false);
  const [targetRfqForQuote, setTargetRfqForQuote] = useState<Rfq | null>(null);

  useEffect(() => {
    const erpUser = localStorage.getItem('erp_user');
    if (erpUser) {
      try { const p = JSON.parse(erpUser); if (p?.defaultCompanyId) setCompanyId(p.defaultCompanyId); } catch { /* ignore */ }
    }
  }, []);

  const fetchData = useCallback(async (pageNum: number = 1) => {
    const current = ++request.current;
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: pageSize };
      if (search) params.search = search;
      if (activeTab !== 'ALL') params.status = activeTab;
      const response = await apiService.get<{ data: Rfq[]; total: number }>('/procurement/rfqs', params);
      if (current !== request.current) return;
      setData(response.data || []);
      setTotal(response.total || 0);
    } catch {
      if (current === request.current) message.error('Failed to fetch RFQs');
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [search, activeTab, pageSize, message]);

  const { summary, fetchCounts } = useSourcingSummary();

  const fetchMasters = useCallback(async () => {
    try {
      const res = await apiService.get<{ data: DropdownOption[] }>('/procurement/suppliers', { limit: 200 });
      setSuppliers(res.data || []);
    } catch { /* ignore */ }
    try {
      const prRes = await apiService.get<any>('/procurement/requisitions', { limit: 200 });
      const prList = Array.isArray(prRes) ? prRes : prRes?.data || [];
      setRequisitions(prList);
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
  }, []);

  useEffect(() => { fetchMasters(); fetchCounts(); }, [fetchMasters, fetchCounts]);
  useEffect(() => { fetchData(page); }, [page, fetchData]);

  // Auto-open Create RFQ modal when navigated from Approved PR (?requisitionId=<id>)
  useEffect(() => {
    const reqId = searchParams.get('requisitionId');
    if (!reqId) return;
    setEditingItem(null);
    setLineItems([]);
    form.resetFields();
    form.setFieldsValue({
      rfqCode: generateRfqCode(),
      issueDate: dayjs(),
      dueDate: dayjs().add(7, 'day'),
      purchaseType: 'LOCAL',
      requisitionId: reqId,
    });
    setModalVisible(true);
    void handleRequisitionChange(reqId);
    searchParams.delete('requisitionId');
    setSearchParams(searchParams, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const generateRfqCode = useCallback(() => {
    const currentYear = new Date().getFullYear();
    const nextSeq = (total || data.length || 0) + 1;
    return `RFQ-${currentYear}-${String(nextSeq).padStart(4, '0')}`;
  }, [total, data.length]);

  const handleRequisitionChange = async (reqId: string | null) => {
    if (!reqId) return;
    try {
      const res = await apiService.get<any>(`/procurement/requisitions/${reqId}`);
      const pr = res?.data || res;
      if (!pr || form.getFieldValue('requisitionId') !== reqId) return;

      if (!inDivision(pr, form.getFieldValue('divisionId'), divisions, warehouses)) {
        form.setFieldValue('requisitionId', undefined);
        message.warning('Select a requisition from the current division.');
        return;
      }
      const rawNotes = pr.notes || '';
      const divMatch = rawNotes.match(/\[Division:\s*([^\]]+)\]/i);
      const storeMatch = rawNotes.match(/\[Store:\s*([^\]]+)\]/i);
      const originMatch = rawNotes.match(/\[Origin:\s*([^\]]+)\]/i);

      let matchedDivisionId = pr.divisionId;
      if (!matchedDivisionId && divMatch) {
        const found = divisions.find(d =>
          d.name?.toLowerCase().includes(divMatch[1].toLowerCase()) ||
          d.code?.toLowerCase().includes(divMatch[1].toLowerCase())
        );
        if (found) matchedDivisionId = found.id;
      }

      let matchedWarehouseId = pr.warehouseId;
      if (!matchedWarehouseId && storeMatch) {
        const found = warehouses.find(w =>
          w.name?.toLowerCase().includes(storeMatch[1].toLowerCase()) ||
          w.warehouseCode?.toLowerCase().includes(storeMatch[1].toLowerCase())
        );
        if (found) matchedWarehouseId = found.id;
      }
      if (!matchedWarehouseId && pr.lines?.[0]?.warehouseId) {
        matchedWarehouseId = pr.lines[0].warehouseId;
      }

      const invited: string[] = form.getFieldValue('supplierIds') || [];
      form.setFieldsValue({
        supplierIds: invited.filter(id => inDivision(suppliers.find(s => s.id === id), matchedDivisionId, divisions)),
        title: pr.title || `RFQ for ${pr.requisitionCode}`,
        description: pr.description || `Sourced from PR: ${pr.requisitionCode}`,
        purchaseType: pr.purchaseType || (originMatch ? originMatch[1] : 'LOCAL'),
        divisionId: matchedDivisionId || form.getFieldValue('divisionId'),
        warehouseId: matchedWarehouseId,
      });

      if (pr.lines && Array.isArray(pr.lines) && pr.lines.length > 0) {
        const mappedLines: ERPLine[] = pr.lines.map((l: any, i: number) => {
          const qty = Number(l.quantity || 0);
          const unitRate = Number(l.estimatedUnitPrice || l.unitPrice || 0);
          const totalVal = Number(l.estimatedTotalPrice || (qty * unitRate));
          return {
            id: `pr_line_${i}_${Date.now()}`,
            itemId: l.itemId,
            itemCode: l.item?.itemCode || l.itemCode || '',
            itemName: l.item?.name || l.itemName || l.justification || 'Raw Material',
            uomId: l.uomId,
            uomCode: l.uom?.code || l.uomCode || 'PCS',
            quantity: qty,
            rate: unitRate,
            unitPrice: unitRate,
            discountPercent: 0,
            taxPercent: 0,
            lineTotal: totalVal,
            totalPrice: totalVal,
          };
        });
        setLineItems(mappedLines);
        message.success(`Requisition ${pr.requisitionCode} loaded with ${mappedLines.length} item(s)!`);
      }
    } catch {
      message.error('Failed to load requisition items');
    }
  };

  const handleCreate = () => {
    setEditingItem(null);
    form.resetFields();
    form.setFieldsValue({
      rfqCode: generateRfqCode(),
      purchaseType: 'LOCAL',
      issueDate: dayjs(),
      dueDate: dayjs().add(14, 'day'),
    });
    setLineItems([]);
    setModalVisible(true);
  };

  const handleEdit = async (record: Rfq) => {
    try {
      const { data: detail } = await apiService.get<{ data: Rfq }>('/procurement/rfqs/' + record.id);
      record = detail;
      setLineItems((detail.lines || []).map(l => ({
        id: l.id, itemId: l.itemId, itemCode: l.item?.itemCode,
        itemName: l.item?.name || l.notes, uomId: l.uomId, uomCode: l.uom?.code,
        quantity: Number(l.quantity), rate: 0, discountPercent: 0, taxPercent: 0, lineTotal: 0,
      })));
    } catch {
      message.error('Could not load the RFQ items.');
      return;
    }
    form.resetFields();
    setEditingItem(record);
    const requested = record.notes?.match(deliveryLine)?.[1];
    const existingSupplierIds = record.rfqSuppliers && record.rfqSuppliers.length > 0
      ? record.rfqSuppliers.map((rs) => rs.supplierId)
      : record.supplierId ? [record.supplierId] : [];
    form.setFieldsValue({
      ...record,
      supplierIds: existingSupplierIds,
      requestedDelivery: requested ? dayjs(requested) : undefined,
      issueDate: record.issueDate ? dayjs(record.issueDate) : undefined,
      dueDate: record.dueDate ? dayjs(record.dueDate) : undefined,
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
      const selectedSupplierIds: string[] = Array.isArray(values.supplierIds)
        ? values.supplierIds
        : values.supplierId
          ? [values.supplierId]
          : [];
      const { requestedDelivery, ...fields } = values;
      const originalNotes = editingItem?.notes ?? '';
      const notes = deliveryNotes(originalNotes, requestedDelivery);
      const payload = {
        ...fields,
        ...(notes !== originalNotes ? { notes } : {}),
        supplierIds: selectedSupplierIds,
        supplierId: selectedSupplierIds[0] || values.supplierId,
        // Send null so a cleared division or warehouse is also cleared on the saved record.
        divisionId: values.divisionId ?? null,
        warehouseId: values.warehouseId ?? null,
        companyId: companyId || values.companyId,
        issueDate: values.issueDate ? dayjs(values.issueDate).format('YYYY-MM-DD') : undefined,
        dueDate: values.dueDate ? dayjs(values.dueDate).format('YYYY-MM-DD') : undefined,
        lines: lineItems.map((l, i) => ({
          lineNumber: i + 1,
          itemId: l.itemId,
          uomId: l.uomId,
          quantity: Number(l.quantity || 0),
          notes: editingItem?.lines?.find(old => old.id === l.id && old.itemId === l.itemId)?.notes ?? l.itemName ?? l.itemCode,
        })),
      };
      if (editingItem) {
        await apiService.patch(`/procurement/rfqs/${editingItem.id}`, payload);
        message.success('RFQ updated');
      } else {
        await apiService.post('/procurement/rfqs', payload);
        message.success(`RFQ ${values.rfqCode} created`);
      }
      setModalVisible(false);
      fetchData(page);
      fetchCounts();
    } catch (error: any) {
      const msg = error?.response?.data?.message;
      message.error(Array.isArray(msg) ? msg[0] : 'Failed to save RFQ');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = (id: string, action: string, code?: string) => {
    const send = action === 'send';
    return confirmAction({
      title: send ? `Send RFQ ${code || ''} to the selected suppliers?` : `Cancel RFQ ${code || ''}?`,
      content: send
        ? 'The RFQ moves to the Sent stage and suppliers can submit quotations.'
        : 'The RFQ will be cancelled and no further quotations can be recorded against it.',
      okText: send ? 'Send RFQ' : 'Cancel RFQ',
      danger: !send,
      run: () => apiService.patch(`/procurement/rfqs/${id}/${action}`),
      success: send ? `RFQ ${code || ''} sent to suppliers.` : `RFQ ${code || ''} cancelled.`,
      onDone: () => {
        fetchData(page);
        fetchCounts();
      },
    });
  };

  // Comparative Statement Modal Handler (enterprise item-by-item matrix)
  const handleOpenComparison = (rfq: Rfq) => {
    setCompareRfqId(rfq.id);
    setCompareModalOpen(true);
  };

  // Quick Quotation Entry modal for an RFQ (optionally pre-selecting an invited supplier)
  const handleOpenAddQuotation = async (rfq: Rfq, preferredSupplierId?: string) => {
    setTargetRfqForQuote(rfq);
    quoteForm.resetFields();
    try {
      const rfqRes = await apiService.get<any>(`/procurement/rfqs/${rfq.id}`);
      const fullRfq = rfqRes?.data || rfqRes || rfq;
      const nextSeq = Math.floor(1000 + Math.random() * 9000);
      const code = `QT-${new Date().getFullYear()}-${nextSeq}`;

      quoteForm.setFieldsValue({
        quotationCode: code,
        rfqId: fullRfq.id,
        supplierId: preferredSupplierId || fullRfq.supplierId,
        purchaseType: fullRfq.purchaseType || 'LOCAL',
        quotationDate: dayjs(),
        validUntil: dayjs().add(30, 'day'),
        divisionId: fullRfq.divisionId,
        warehouseId: fullRfq.warehouseId,
      });

      if (fullRfq.lines && Array.isArray(fullRfq.lines)) {
        const mapped: ERPLine[] = fullRfq.lines.map((l: any, i: number) => ({
          id: `q_line_${i}_${Date.now()}`,
          itemId: l.itemId,
          itemCode: l.item?.itemCode || l.itemCode || '',
          itemName: l.item?.name || l.notes || l.itemName || 'Raw Material',
          uomId: l.uomId,
          uomCode: l.uom?.code || l.uomCode || 'KG',
          quantity: Number(l.quantity || 1),
          rate: 0,
          unitPrice: 0,
          discountPercent: 0,
          taxPercent: 18,
          lineTotal: 0,
          totalPrice: 0,
        }));
        setQuoteLineItems(mapped);
      } else {
        setQuoteLineItems([]);
      }
      setQuoteModalVisible(true);
    } catch {
      message.error('Failed to load RFQ items for quotation');
    }
  };

  const handleSaveQuotation = async () => {
    try {
      const values = await quoteForm.validateFields();
      if (quoteLineItems.length === 0) {
        message.warning('Please include at least one quoted item');
        return;
      }
      setQuoteSubmitting(true);

      let grandTotal = 0;
      const formattedLines = quoteLineItems.map((l, idx) => {
        const qty = Number(l.quantity || 0);
        const rate = Number(l.rate || (l as any).unitPrice || 0);
        const disc = Number(l.discountPercent || 0);
        const tax = Number(l.taxPercent ?? 18);
        const lineBase = qty * rate * (1 - disc / 100);
        const lineWithTax = lineBase * (1 + tax / 100);
        grandTotal += lineWithTax;
        return {
          lineNumber: idx + 1,
          itemId: l.itemId,
          uomId: l.uomId,
          quantity: qty,
          unitPrice: rate,
          discountPercent: disc,
          taxPercent: tax,
          lineTotal: Math.round(lineWithTax * 100) / 100,
        };
      });

      const payload = {
        ...values,
        companyId: companyId || values.companyId,
        totalAmount: Math.round(grandTotal * 100) / 100,
        quotationDate: values.quotationDate ? dayjs(values.quotationDate).format('YYYY-MM-DD') : undefined,
        validUntil: values.validUntil ? dayjs(values.validUntil).format('YYYY-MM-DD') : undefined,
        lines: formattedLines,
      };
      await apiService.post('/procurement/quotations', payload);
      message.success(`Supplier quotation ${values.quotationCode} saved successfully!`);
      setQuoteModalVisible(false);
      fetchData(page);
      fetchCounts();
    } catch (error: any) {
      const msg = error?.response?.data?.message;
      message.error(Array.isArray(msg) ? msg[0] : 'Failed to save quotation');
    } finally {
      setQuoteSubmitting(false);
    }
  };

  const columns: ColumnsType<Rfq> = [
    {
      title: 'RFQ Code',
      dataIndex: 'rfqCode',
      key: 'rfqCode',
      width: 140,
      render: (code) => <span style={{ fontWeight: 700, fontFamily: 'monospace', color: token.colorPrimaryText, whiteSpace: 'nowrap' }}>{code}</span>,
    },
    {
      title: 'Title',
      dataIndex: 'title',
      key: 'title',
      width: 240,
      render: (t) => <span style={{ fontWeight: 600 }}>{t || '—'}</span>,
    },
    {
      title: 'Invited Suppliers',
      key: 'supplier',
      width: 280,
      render: (_, record: Rfq) => {
        const invited = record.rfqSuppliers || [];
        if (invited.length > 0) {
          return (
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              {invited.map((rs) => {
                const sName = rs.supplier?.name || suppliers.find(s => s.id === rs.supplierId)?.name || 'Supplier';
                return (
                  <div key={rs.id || rs.supplierId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600, fontSize: 12 }}>{sName}</span>
                    <Space size={4}>
                      <StatusTag status={rs.status} />
                      {!['AWARDED', 'CLOSED', 'CANCELLED', 'DRAFT'].includes(record.status) && rs.status !== 'QUOTED' && (
                        <Button
                          size="small"
                          type="link"
                          style={{ padding: 0, height: 'auto', fontSize: 11, fontWeight: 600 }}
                          onClick={() => handleOpenAddQuotation(record, rs.supplierId)}
                        >
                          + Quote
                        </Button>
                      )}
                    </Space>
                  </div>
                );
              })}
            </Space>
          );
        }
        const name = record.supplier?.name || record.supplierName || suppliers.find(s => s.id === record.supplierId)?.name || '—';
        return <span style={{ fontWeight: 600 }}>{name}</span>;
      },
    },
    {
      title: 'Issue Date',
      dataIndex: 'issueDate',
      key: 'issueDate',
      width: 110,
      render: (d) => d ? dayjs(d).format('DD/MM/YYYY') : '—',
    },
    {
      title: 'Due Date',
      dataIndex: 'dueDate',
      key: 'dueDate',
      width: 110,
      render: (d) => d ? dayjs(d).format('DD/MM/YYYY') : '—',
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
      width: 380,
      render: (_, record) => (
        <Space size="small" wrap>
          {record.status === 'DRAFT' && (
            <>
              <Button size="small" icon={<EditOutlined />} onClick={() => handleEdit(record)} />
              <Button size="small" type="primary" icon={<SendOutlined />} onClick={() => handleAction(record.id, 'send', record.rfqCode)}>
                Send
              </Button>
            </>
          )}

          {['SENT', 'PARTIAL_RESPONSE', 'RESPONSE_RECEIVED'].includes(record.status) && (
            <Button size="small" icon={<PlusOutlined />} onClick={() => handleOpenAddQuotation(record)}>Add Quotation</Button>
          )}
          <Button size="small" type="primary" icon={<TrophyOutlined />} onClick={() => handleOpenComparison(record)}>
            Compare Quotes
          </Button>

          {isAdmin && !['DRAFT', 'CANCELLED'].includes(record.status) && (
            <Tooltip title="Edit (Administrator)">
              <Button size="small" icon={<EditOutlined />} onClick={() => handleEdit(record)} aria-label={`Edit ${record.rfqCode}`} />
            </Tooltip>
          )}
          <ProcurementDocActions load={() => loadProcurementDoc('rfqs', record.id)} />
          <ProcurementAdminActions
            documentLabel="RFQ"
            code={record.rfqCode}
            status={record.status}
            endpoint={`/procurement/rfqs/${record.id}`}
            cancelStatuses={['DRAFT', 'SENT']}
            deleteStatuses={['DRAFT', 'CANCELLED']}
            reopenStatuses={['CANCELLED', 'AWARDED', 'CLOSED']}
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
      <SourcingHeader rfq={true} summary={summary} statuses={STATUS_OPTIONS} active={activeTab}
        onStatus={value => { setPage(1); setActiveTab(value); }}
        onSearch={value => { setPage(1); setSearch(value); }}
        onRefresh={() => { fetchData(page); fetchCounts(); }} onCreate={handleCreate} />
      <Card styles={{ body: { padding: 0 } }}>
        <Table columns={columns} dataSource={data} rowKey="id" loading={loading}
        scroll={{ x: 'max-content' }}
        pagination={{ current: page, total, pageSize, onChange: setPage, showSizeChanger: false }} />
      </Card>

      {/* 1. Create/Edit RFQ Modal */}
      <EngineeringSheetModal
        title={<SheetTitle form={form} rfq editing={!!editingItem} />}
        minimizedTitle="Request for Quotation"
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        width={1120}
        height={760}
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="submit" type="primary" loading={submitting} onClick={handleSubmit} style={{ fontWeight: 600 }}>
            {editingItem ? 'Update RFQ' : 'Create & Save RFQ'}
          </Button>,
        ]}
      >
        <EngineeringSheetForm form={form} rfq editing={!!editingItem} active={modalVisible} companyId={companyId}
          suppliers={suppliers} divisions={divisions} warehouses={warehouses} lines={lineItems} onChange={setLineItems}
          onDivisionChange={next => {
            const linked = requisitions.find(r => r.id === form.getFieldValue('requisitionId'));
            if (!inDivision(linked, next, divisions, warehouses)) form.setFieldValue('requisitionId', undefined);
          }}>
          <Form.Item name="requisitionId" label="Purchase requisition">
            <Select showSearch allowClear placeholder="Select an approved requisition" optionFilterProp="label"
              onChange={handleRequisitionChange} options={requisitions.filter(r => inDivision(r, sheetDivision, divisions, warehouses)).map(r => ({
                value: r.id, label: [r.requisitionCode, r.title, r.status].filter(Boolean).join(' / '),
              }))} />
          </Form.Item>
        </EngineeringSheetForm>
      </EngineeringSheetModal>

      {/* 2. Enterprise Side-by-Side Quotation Comparison Matrix */}
      <QuotationComparisonModal
        rfqId={compareRfqId}
        open={compareModalOpen}
        onClose={() => setCompareModalOpen(false)}
        onAwardSuccess={() => {
          fetchData(page);
          fetchCounts();
        }}
      />

      {/* 3. Quick Enter Supplier Quotation Modal */}
      <EngineeringSheetModal
        title={<SheetTitle form={quoteForm} />}
        minimizedTitle="Supplier Quotation"
        open={quoteModalVisible}
        onCancel={() => setQuoteModalVisible(false)}
        width={1120}
        height={760}
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="submit" type="primary" loading={quoteSubmitting} onClick={handleSaveQuotation} style={{ fontWeight: 600 }}>
            Save Supplier Quotation
          </Button>,
        ]}
      >
        <EngineeringSheetForm form={quoteForm} quick active={quoteModalVisible} companyId={companyId}
          suppliers={suppliers} divisions={divisions} warehouses={warehouses} lines={quoteLineItems} onChange={setQuoteLineItems}>
          <Form.Item name="rfqId" hidden><Input /></Form.Item>
          <Form.Item label="Request for quotation"><Input readOnly value={targetRfqForQuote?.rfqCode} /></Form.Item>
        </EngineeringSheetForm>
      </EngineeringSheetModal>
    </div>
  );
};

export default RfqManagement;
