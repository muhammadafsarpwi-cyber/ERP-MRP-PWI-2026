import { optionsForDivision } from '../inventory/divisionOptions';
import { inDivision } from '../../components/procurement/sheetDivision';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetFrame } from '../../components/procurement/ProcurementSheet';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import { useDivisionFilter, ALL_DIVISIONS } from '../../hooks/useDivisionFilter';
import { StoreSheetTitle } from './components/StoreEntrySheet';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Button, Space, Form, Input, Select, App, DatePicker,
} from 'antd';
import { LoadingState } from '../../components/shared/LoadingState';
import { PlusOutlined, CheckOutlined, DeleteOutlined, PrinterOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import ArAdminActions from '../../components/sales/ArAdminActions';
import StoreVoucherRegister from './components/StoreVoucherRegister';
import { allPages } from './components/storeVoucherData';
import { ConfirmAndSuccessModal, type ConfirmAndSuccessPhase } from '../../components/shared';
import StoreLineItemsEditor, { StoreLineItem } from './components/StoreLineItemsEditor';
import StoreVoucherPrintModal, { StoreVoucherData } from './components/StoreVoucherPrintModal';

interface GoodsReceipt {
  id: string;
  receiptCode: string;
  divisionId?: string;
  poCode?: string;
  supplierName?: string;
  receiptDate?: string;
  grnNumber?: string;
  status: string;
}

const MaterialReceiptManagement: React.FC<{ onBack?: () => void }> = ({ onBack }) => {
  const { message, modal } = App.useApp();
  const { can, allowedDivisions, divisionsUnrestricted } = usePermission();
  const canCreate = can('store.receive.create');
  const canPost = can('store.receive.post');
  const canInspect = can('store.receive.create');
  const canDelete = can('store.receive.delete');
  const [printVoucher, setPrintVoucher] = useState<StoreVoucherData | null>(null);

  const openPrintModal = async (record: GoodsReceipt) => {
    try {
      const res = await apiService.get<any>(`/store/receipts/${record.id}`);
      const d = res?.data || res || record;
      const lines = Array.isArray(d.lines) ? d.lines : (Array.isArray(d.items) ? d.items : []);
      setPrintVoucher({
        type: 'GRN',
        documentNumber: record.grnNumber || record.receiptCode,
        date: record.receiptDate ? String(record.receiptDate).slice(0, 10) : undefined,
        status: record.status,
        partyName: record.supplierName || d.supplierName,
        purpose: record.poCode ? `Against PO: ${record.poCode}` : undefined,
        remarks: d.notes || undefined,
        lines: lines.map((l: any, idx: number) => ({
          key: l.id || idx,
          lineNumber: idx + 1,
          itemCode: l.itemCode || l.item?.itemCode || l.item?.code,
          itemName: l.itemName || l.item?.name || l.description || 'Item',
          uomCode: l.uomCode || l.uom?.code,
          quantity: Number(l.quantityReceived ?? l.receivedQty ?? l.acceptedQty ?? l.quantity ?? 0),
          remarks: l.remarks || undefined,
        })),
      });
    } catch {
      message.error('Failed to load receipt details for printing');
    }
  };

  const [data, setData] = useState<GoodsReceipt[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [form] = Form.useForm();
  const { divisions, divisionOptions, ready } = useDivisionFilter();
  const [entryDivision, setEntryDivision] = useState<string>();
  const warehouseId = Form.useWatch('warehouseId', form);
  const scope = divisions.map(d => ({ ...d, code: d.divisionCode }));
  const [lineItems, setLineItems] = useState<StoreLineItem[]>([]);
  const [companyId, setCompanyId] = useState('');
  const [suppliers, setSuppliers] = useState<Array<{ id: string; name: string }>>([]);
  const [warehouses, setWarehouses] = useState<Array<{ id: string; warehouseCode: string; name: string }>>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<Array<{ id: string; poCode: string; supplierName?: string }>>([]);
  const [poLinesLoading, setPoLinesLoading] = useState(false);

  useEffect(() => {
    const erpUser = localStorage.getItem('erp_user');
    if (erpUser) {
      try { const p = JSON.parse(erpUser); if (p?.defaultCompanyId) setCompanyId(p.defaultCompanyId); } catch { /* ignore */ }
    }
    if (!modalVisible || !canCreate) return;
    (async () => {
      try {
        const s = await apiService.get<{ data: Array<{ id: string; name: string }> }>('/procurement/suppliers', { limit: 200 });
        setSuppliers(s.data || []);
      } catch { /* ignore */ }
      try {
        const w = await apiService.get<{ data: Array<{ id: string; warehouseCode: string; name: string }> }>('/warehouses', { limit: 100 });
        setWarehouses(w.data || []);
      } catch { /* ignore */ }
      try {
        const o = await apiService.get<{ data: Array<{ id: string; poCode: string; supplier?: { name: string } }> }>('/procurement/orders', { limit: 200 });
        setPurchaseOrders((o.data || []).map((po) => ({
          ...po,
          supplierName: po.supplier?.name,
        })));
      } catch { /* ignore */ }
    })();
  }, [modalVisible, canCreate]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      setData(await allPages<GoodsReceipt>('/store/receipts', {}));
    } catch {
      message.error('Failed to fetch goods receipts');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { void fetchData(); }, [fetchData]);
  const allowed = React.useMemo(() => {
    const ids = new Set(allowedDivisions.map(d => d.id));
    return divisionsUnrestricted ? data : data.filter(r => r.divisionId && ids.has(r.divisionId));
  }, [data, allowedDivisions, divisionsUnrestricted]);

  const handleCreate = () => {
    setEntryDivision(undefined);
    form.resetFields();
    form.setFieldsValue({
      companyId,
      receiptDate: dayjs(),
    });
    setLineItems([]);
    setModalVisible(true);
  };

  const handlePoChange = async (poId?: string) => {
    setLineItems([]);
    if (!poId) return;
    setPoLinesLoading(true);
    try {
      const po = await apiService.get<any>(`/procurement/orders/${poId}`);
      if (form.getFieldValue('poId') !== poId) return;
      const lines: any[] = po?.lines || [];
      if (lines.length === 0) {
        message.warning('Selected PO has no lines');
        return;
      }
      const poLines = lines.map((l, i) => ({
        key: `po-${l.id}-${i}`,
        poLineId: l.id,
        itemId: l.itemId,
        itemCode: l.item?.itemCode,
        itemName: l.item?.name,
        uomId: l.uomId,
        uomCode: l.uom?.code,
        quantity: Number(l.quantity ?? 1),
        unitPrice: Number(l.unitPrice ?? 0),
        remarks: undefined,
      }));
      setLineItems(poLines);
      const poDetail = purchaseOrders.find((o) => o.id === poId);
      if (poDetail?.supplierName) {
        const supplier = suppliers.find((s) => s.name === poDetail.supplierName);
        if (supplier) form.setFieldsValue({ supplierId: supplier.id });
      }
    } catch {
      message.error('Failed to load PO lines');
    } finally {
      setPoLinesLoading(false);
    }
  };

  const [receiptConfirmPhase, setReceiptConfirmPhase] = useState<ConfirmAndSuccessPhase>('idle');
  const [pendingReceiptPayload, setPendingReceiptPayload] = useState<any>(null);
  const [receiptFeedbackMeta, setReceiptFeedbackMeta] = useState<{
    refNum: string;
    lineCount: number;
    grnNumber?: string;
    errorMessage?: string;
  }>({ refNum: '', lineCount: 0 });

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      if (lineItems.length === 0) {
        message.warning('Add at least one line item');
        return;
      }
      const payload = {
        ...values,
        receiptDate: values.receiptDate ? values.receiptDate.format('YYYY-MM-DD') : undefined,
        lines: lineItems.map((l) => ({
          poLineId: l.poLineId,
          itemId: l.itemId,
          uomId: l.uomId,
          quantityOrdered: l.quantity,
          quantityReceived: l.quantity,
          quantityAccepted: l.quantity,
          quantityRejected: 0,
          unitPrice: l.unitPrice ?? 0,
          conditionNotes: l.itemCode || l.itemName || undefined,
        })),
      };
      setPendingReceiptPayload(payload);
      setReceiptFeedbackMeta({
        refNum: String(values.grnNumber || 'Auto-Generated'),
        lineCount: lineItems.length,
        grnNumber: values.grnNumber,
      });
      setReceiptConfirmPhase('confirm');
    } catch {
      // form.validateFields handles field errors
    }
  };

  const executeReceiptSave = async () => {
    if (!pendingReceiptPayload) return;
    setReceiptConfirmPhase('saving');
    try {
      const res = await apiService.post<any>('/store/receipts', pendingReceiptPayload);
      const savedRef = res?.receiptCode || res?.data?.receiptCode || receiptFeedbackMeta.grnNumber || receiptFeedbackMeta.refNum;
      setReceiptFeedbackMeta((prev) => ({ ...prev, refNum: savedRef }));
      setReceiptConfirmPhase('success');
      setModalVisible(false);
      setPendingReceiptPayload(null);
      fetchData();
    } catch (err: any) {
      const msg: any = err?.response?.data?.message || err?.message || 'Failed to create material receipt';
      setReceiptFeedbackMeta((prev) => ({
        ...prev,
        errorMessage: Array.isArray(msg) ? msg[0] : String(msg),
      }));
      setReceiptConfirmPhase('error');
    }
  };

  const [rowActionState, setRowActionState] = useState<{
    phase: ConfirmAndSuccessPhase;
    action: 'accept' | 'post' | 'reject' | 'inspect' | 'delete';
    record: GoodsReceipt | null;
    errorMessage?: string;
  }>({ phase: 'idle', action: 'post', record: null });

  const openRowAction = (action: 'accept' | 'post' | 'reject' | 'inspect' | 'delete', record: GoodsReceipt) => {
    setRowActionState({ phase: 'confirm', action, record });
  };

  const executeRowAction = async () => {
    const { action, record } = rowActionState;
    if (!record) return;
    setRowActionState((prev) => ({ ...prev, phase: 'saving', errorMessage: undefined }));
    try {
      if (action === 'delete') {
        await apiService.delete(`/store/receipts/${record.id}`);
      } else {
        await apiService.patch(`/store/receipts/${record.id}/${action}`);
      }
      setRowActionState((prev) => ({ ...prev, phase: 'success' }));
      fetchData();
    } catch (err: any) {
      const msg: any = err?.response?.data?.message || err?.message || `Failed to ${action} receipt`;
      setRowActionState((prev) => ({
        ...prev,
        phase: 'error',
        errorMessage: Array.isArray(msg) ? msg.join(', ') : String(msg),
      }));
    }
  };

  const actions = (record: GoodsReceipt) => (
        <Space wrap size={6}>
          <Button size="small" icon={<PrinterOutlined />} onClick={() => openPrintModal(record)}>Print Slip</Button>
          {record.status === 'RECEIVED' && canInspect && <Button size="small" type="primary" onClick={() => openRowAction('inspect', record)}>Inspect</Button>}
          {record.status === 'INSPECTION' && canInspect && <Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => openRowAction('accept', record)}>Accept</Button>}
          {record.status === 'INSPECTION' && canInspect && <Button size="small" danger onClick={() => openRowAction('reject', record)}>Reject</Button>}
          {record.status === 'ACCEPTED' && canPost && <Button size="small" type="primary" onClick={() => openRowAction('post', record)}>Post to Stock</Button>}
          {record.status !== 'POSTED' && record.status !== 'CANCELLED' && canDelete && (
            <Button size="small" danger icon={<DeleteOutlined />} onClick={() => openRowAction('delete', record)}>Delete</Button>
          )}
          <ArAdminActions
            documentLabel="Material Receipt"
            code={record.receiptCode}
            onDone={() => fetchData()}
            actions={[
              ...(record.status === 'POSTED'
                ? [{
                    key: 'cancel',
                    label: 'Cancel & Reverse Receipt',
                    icon: <DeleteOutlined />,
                    title: `Cancel posted receipt ${record.receiptCode}?`,
                    description: 'The received stock, purchase order receipt and GRN accrual journal are reversed in one transaction.',
                    okText: 'Cancel & Reverse',
                    danger: true,
                    method: 'patch' as const,
                    path: `/store/receipts/${record.id}/cancel`,
                    success: `Receipt ${record.receiptCode} cancelled and reversed.`,
                  }, {
                    key: 'delete',
                    label: 'Delete Receipt',
                    icon: <DeleteOutlined />,
                    title: `Delete posted receipt ${record.receiptCode}?`,
                    description: 'The stock and GRN accrual are reversed first, then the receipt is deleted.',
                    okText: 'Delete',
                    danger: true,
                    method: 'delete' as const,
                    path: `/store/receipts/${record.id}`,
                    success: `Receipt ${record.receiptCode} reversed and deleted.`,
                  }]
                : []),
              ...(record.status === 'CANCELLED' || record.status === 'REJECTED'
                ? [{
                    key: 'reopen',
                    label: 'Reopen as Draft',
                    icon: <CheckOutlined />,
                    title: `Reopen receipt ${record.receiptCode}?`,
                    description: 'The receipt returns to DRAFT so it can be corrected and posted again.',
                    okText: 'Reopen',
                    method: 'patch' as const,
                    path: `/store/receipts/${record.id}/reopen`,
                    success: `Receipt ${record.receiptCode} reopened as draft.`,
                  }]
                : []),
            ]}
          />
        </Space>
  );

  return (
    <div>
      <StoreVoucherRegister kind="receipt" endpoint="/store/receipts" headers={allowed}
        loading={loading} refresh={fetchData} actions={actions}
        create={<Space wrap>
          {canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>Create Goods Receipt</Button>}
          {onBack && <Button onClick={onBack}>Back to Returns</Button>}
        </Space>} />

      <EngineeringSheetModal
        title={<StoreSheetTitle form={form} field="receiptCode" name="Goods Receipt" />}
        minimizedTitle="Goods Receipt" open={modalVisible}
        onCancel={() => setModalVisible(false)} width={1120} height={800} destroyOnHidden
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="save" type="primary" onClick={handleSubmit}>Create Goods Receipt</Button>,
        ]}
      >
        <ProcurementSheetFrame form={form}>
          <Form.Item name="companyId" hidden><Input /></Form.Item>
          <h3>Goods Receipt details</h3>
          <div className="sheet-fields">
            <Form.Item label="Division" required>
              <Select showSearch optionFilterProp="label" placeholder="Select a division" loading={!ready}
                value={entryDivision} options={divisionOptions.filter(d => d.value !== ALL_DIVISIONS)}
                onChange={id => {
                  setEntryDivision(id);
                  form.setFieldsValue({ warehouseId: undefined, poId: undefined, supplierId: undefined });
                  setLineItems([]);
                }} />
            </Form.Item>
            <Form.Item name="warehouseId" label="Warehouse" rules={[{ required: true }]}>
              <Select disabled={!entryDivision} options={optionsForDivision(warehouses, entryDivision).map((w) => ({ value: w.id, label: `${w.warehouseCode} — ${w.name}` }))} />
            </Form.Item>
            <Form.Item name="poId" label="Purchase Order (GRN reference)" rules={[{ required: true }]}>
              <Select
                showSearch
                optionFilterProp="label"
                placeholder="Select PO to load its lines"
                onChange={handlePoChange}
                disabled={!entryDivision} options={purchaseOrders.filter(o => inDivision(o, entryDivision, scope, warehouses)).map((o) => ({
                  value: o.id,
                  label: `${o.poCode}${o.supplierName ? ` — ${o.supplierName}` : ''}`,
                }))}
              />
            </Form.Item>
            <Form.Item name="supplierId" label="Supplier" rules={[{ required: true }]}>
              <Select showSearch optionFilterProp="label"
                disabled={!entryDivision} options={suppliers.filter(s => inDivision(s, entryDivision, scope)).map((s) => ({ value: s.id, label: s.name }))} />
            </Form.Item>
            <Form.Item name="receiptCode" label="Receipt Code" rules={[{ required: true }]}>
              <Input />
            </Form.Item>
            <Form.Item name="receiptDate" label="Receipt Date" rules={[{ required: true }]}>
              <DatePicker format="DD/MM/YYYY" style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item name="grnNumber" label="GRN Number">
              <Input />
            </Form.Item>
            <Form.Item name="notes" label="Notes">
          <Input.TextArea style={{ minHeight: 42 }} autoSize={{ minRows: 1, maxRows: 4 }} />
        </Form.Item>
          </div>
          {poLinesLoading ? <LoadingState size="small" title="Loading PO lines..." /> : (
            <StoreLineItemsEditor mode="receipt" divisionName={divisions.find(d => d.id === entryDivision)?.name} key={entryDivision} divisionId={entryDivision} warehouseId={warehouseId}
              disabled={!entryDivision} value={lineItems} onChange={setLineItems} label="Receipt Items" />
          )}
        </ProcurementSheetFrame>
      </EngineeringSheetModal>


      <StoreVoucherPrintModal
        open={!!printVoucher}
        onClose={() => setPrintVoucher(null)}
        voucher={printVoucher}
      />

      <ConfirmAndSuccessModal
        open={receiptConfirmPhase !== 'idle'}
        phase={receiptConfirmPhase}
        confirmTitle="Confirm Material Receipt"
        confirmDescription="Please review the receipt items before saving."
        confirmText="Confirm & Save"
        savingText="Saving..."
        savingSubtext="Recording material receipt"
        referenceNumber={receiptFeedbackMeta.refNum}
        successMessage={`Material receipt created (${receiptFeedbackMeta.lineCount} ${receiptFeedbackMeta.lineCount === 1 ? 'item' : 'items'}).`}
        errorMessage={receiptFeedbackMeta.errorMessage}
        summaryRows={[
          { label: 'GRN / Ref #', value: receiptFeedbackMeta.grnNumber || 'Auto' },
          { label: 'Line Items', value: receiptFeedbackMeta.lineCount, highlight: true },
        ]}
        onConfirm={executeReceiptSave}
        onCancel={() => setReceiptConfirmPhase('idle')}
        onOk={() => setReceiptConfirmPhase('idle')}
      />

      <ConfirmAndSuccessModal
        open={rowActionState.phase !== 'idle'}
        phase={rowActionState.phase}
        confirmTitle={
          rowActionState.action === 'post'
            ? 'Confirm Post Material Receipt'
            : rowActionState.action === 'accept'
            ? 'Confirm Accept Material Receipt'
            : rowActionState.action === 'reject'
            ? 'Confirm Reject Material Receipt'
            : rowActionState.action === 'inspect'
            ? 'Confirm Start Inspection'
            : 'Confirm Delete Material Receipt'
        }
        confirmDescription={
          rowActionState.action === 'post'
            ? 'Posting will add accepted quantities into store inventory stock.'
            : rowActionState.action === 'accept'
            ? 'Accepting approves the received quantities for stock posting.'
            : rowActionState.action === 'reject'
            ? 'Rejecting cancels the received quantities.'
            : rowActionState.action === 'inspect'
            ? 'Mark this receipt as inspected?'
            : 'This will permanently delete the selected material receipt record.'
        }
        confirmText={
          rowActionState.action === 'post'
            ? 'Confirm & Post'
            : rowActionState.action === 'delete'
            ? 'Confirm Delete'
            : `Confirm ${rowActionState.action[0].toUpperCase()}${rowActionState.action.slice(1)}`
        }
        savingText="Processing..."
        savingSubtext="Updating material receipt & stock"
        referenceNumber={rowActionState.record?.receiptCode}
        successMessage={
          rowActionState.action === 'delete'
            ? 'Material receipt deleted successfully.'
            : `Material receipt ${rowActionState.action}ed successfully.`
        }
        errorMessage={rowActionState.errorMessage}
        summaryRows={
          rowActionState.record
            ? [
                { label: 'Receipt Code', value: rowActionState.record.receiptCode },
                { label: 'Supplier', value: rowActionState.record.supplierName || '—' },
                { label: 'Current Status', value: rowActionState.record.status, highlight: true },
              ]
            : []
        }
        onConfirm={executeRowAction}
        onCancel={() => setRowActionState((prev) => ({ ...prev, phase: 'idle' }))}
        onOk={() => setRowActionState((prev) => ({ ...prev, phase: 'idle' }))}
      />
    </div>
  );
};

export default MaterialReceiptManagement;
