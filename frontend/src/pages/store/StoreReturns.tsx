import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetFrame } from '../../components/procurement/ProcurementSheet';
import { SheetGuide, nameCode } from '../../components/sales/SheetGuide';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import { useDivisionFilter } from '../../hooks/useDivisionFilter';
import { StoreSheetTitle } from './components/StoreEntrySheet';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Button, App, Form, Input, Select, DatePicker, Space } from 'antd';
import { PlusOutlined, CheckOutlined, RollbackOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { isValidUUID } from '../../utils/uuid';
import { usePermission } from '../../hooks/usePermission';
import { askQuantityOverride, isQuantityOverrideError } from './components/quantityOverride';
import ArAdminActions from '../../components/sales/ArAdminActions';
import StoreVoucherRegister from './components/StoreVoucherRegister';
import MaterialReceiptManagement from './MaterialReceiptManagement';
import { allPages } from './components/storeVoucherData';
import { ConfirmAndSuccessModal, type ConfirmAndSuccessPhase } from '../../components/shared';
import { useStoreDivision } from './components/useStoreDivision';
import StoreLineItemsEditor, { StoreLineItem } from './components/StoreLineItemsEditor';

interface MaterialReturn {
  id: string;
  returnNumber: string;
  returnDate: string;
  storeId: string;
  storeName?: string;
  issueNumber: string;
  conditionCode: string;
  reason: string;
  status: string;
  createdAt: string;
}

interface StoreOption {
  id: string;
  storeCode: string;
  storeName: string;
  companyId?: string;
  divisionId?: string | null;
  departmentId?: string | null;
  sectionId?: string | null;
}

const StoreReturns: React.FC = () => {
  const { message, modal } = App.useApp();
  const { can, isAdmin } = usePermission();
  const canCreate = can('store.return.create');
  const canViewReceipts = can('store.receive.view');
  const [showReceipts, setShowReceipts] = useState(false);
  const canPost = can('store.return.post');

  const [data, setData] = useState<MaterialReturn[]>([]);
  const [loading, setLoading] = useState(false);
  const [lookupsReady, setLookupsReady] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm();
  const { divisions, ready } = useDivisionFilter();
  const { only: onlyDivision, options: divisionOptions, start: startDivision } = useStoreDivision(divisions);
  const [entryDivision, setEntryDivision] = useState<string>();

  const [lineItems, setLineItems] = useState<StoreLineItem[]>([]);
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [storeMap, setStoreMap] = useState<Record<string, string>>({});
  const [departments, setDepartments] = useState<Array<{ id: string; name: string; departmentCode?: string; divisionId?: string | null }>>([]);
  const [selectedReturnStoreId, setSelectedReturnStoreId] = useState<string | undefined>(undefined);

  useEffect(() => {
    const loadStores = async () => {
      try {
        const s = await apiService.get<StoreOption[]>('/store/stores');
        const arr: StoreOption[] = Array.isArray(s) ? s : [];
        setStores(arr);
        setStoreMap(Object.fromEntries(arr.map((st) => [st.id, `${st.storeCode} — ${st.storeName}`])));
      } catch { /* ignore */ }
    };
    const loadDepartments = async () => {
      try {
        const d = await apiService.get<{ data: Array<{ id: string; name: string }> }>('/departments', { limit: 500 });
        setDepartments(d.data || []);
      } catch {
        console.warn('[StoreReturns] Failed to load departments');
      }
    };
    // The register restarts its own loading when these change, so it waits for both.
    void Promise.all([loadStores(), loadDepartments()]).finally(() => setLookupsReady(true));
  }, []);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const response = await allPages<MaterialReturn>('/store/material-returns', { allDates: true, includeLines: true });
      setData(response);
    } catch {
      message.error('Failed to load material returns');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleCreate = () => {
    setEntryDivision(startDivision);
    form.resetFields();
    form.setFieldsValue({ returnDate: dayjs(), conditionCode: 'GOOD' });
    setSelectedReturnStoreId(undefined);
    setLineItems([]);
    setModalOpen(true);
  };

  const handleStoreChange = (storeId?: string) => {
    setSelectedReturnStoreId(storeId);
    form.setFieldsValue({ departmentId: undefined });
  };

  const filteredReturnDepartments = React.useMemo(() => {
    const selectedStore = stores.find((s) => s.id === selectedReturnStoreId);
    const storeDeptIds = new Set(stores.map((st) => st.departmentId).filter(Boolean));
    return departments.filter((d) => {
      if ((selectedStore?.divisionId || entryDivision) && d.divisionId !== (selectedStore?.divisionId || entryDivision)) return false;
      const dName = String(d.name || '').toLowerCase();
      if (storeDeptIds.has(d.id) || dName.includes('store') || dName.includes('raw material')) {
        return false;
      }
      return true;
    });
  }, [departments, stores, selectedReturnStoreId, entryDivision]);

  const [returnConfirmPhase, setReturnConfirmPhase] = useState<ConfirmAndSuccessPhase>('idle');
  const [pendingReturnPayload, setPendingReturnPayload] = useState<any>(null);
  const [returnFeedbackMeta, setReturnFeedbackMeta] = useState<{
    refNum: string;
    lineCount: number;
    storeName: string;
    errorMessage?: string;
  }>({ refNum: '', lineCount: 0, storeName: '' });

  const handleSave = async () => {
    try {
      const values = await form.validateFields();
      if (lineItems.length === 0) {
        message.warning('Add at least one line item');
        return;
      }
      if (values.storeId && !isValidUUID(values.storeId)) {
        message.error('Invalid store selection. Please re-select the store.');
        return;
      }
      if (values.departmentId && !isValidUUID(values.departmentId)) {
        message.error('Invalid department selection. Please re-select from the dropdown.');
        return;
      }
      for (const line of lineItems) {
        if (!isValidUUID(line.itemId)) {
          message.error(`Invalid item in line "${line.itemName || 'unknown'}"`);
          return;
        }
        if (!isValidUUID(line.uomId)) {
          message.error(`Invalid UOM in line "${line.itemName || 'unknown'}"`);
          return;
        }
      }
      const payload = {
        returnNumber: values.returnNumber,
        returnDate: values.returnDate ? values.returnDate.format('YYYY-MM-DD') : undefined,
        storeId: values.storeId,
        divisionId: entryDivision || stores.find((s) => s.id === values.storeId)?.divisionId || undefined,
        departmentId: values.departmentId || undefined,
        conditionCode: values.conditionCode,
        reason: values.reason,
        remarks: values.remarks,
        lines: lineItems.map((l) => ({
          itemId: l.itemId,
          quantity: Number(l.quantity || 0),
          uomId: l.uomId,
          conditionCode: l.conditionCode,
          remarks: l.remarks,
        })),
      };
      const storeObj = stores.find((s) => s.id === values.storeId);
      setPendingReturnPayload(payload);
      setReturnFeedbackMeta({
        refNum: String(values.returnNumber || ''),
        lineCount: lineItems.length,
        storeName: storeObj?.storeName || 'Selected Store',
      });
      setReturnConfirmPhase('confirm');
    } catch {
      // form.validateFields handles field errors
    }
  };

  const executeReturnSave = async () => {
    if (!pendingReturnPayload) return;
    setReturnConfirmPhase('saving');
    try {
      const res = await apiService.post<any>('/store/material-returns', pendingReturnPayload);
      const savedRef = res?.returnNumber || res?.data?.returnNumber || returnFeedbackMeta.refNum;
      setReturnFeedbackMeta((prev) => ({ ...prev, refNum: savedRef }));
      setReturnConfirmPhase('success');
      setModalOpen(false);
      setPendingReturnPayload(null);
      fetchData();
    } catch (err: any) {
      const msg: any = err?.response?.data?.message || err?.message || 'Failed to create material return';
      setReturnFeedbackMeta((prev) => ({
        ...prev,
        errorMessage: Array.isArray(msg) ? msg[0] : String(msg),
      }));
      setReturnConfirmPhase('error');
    }
  };

  const [postReturnState, setPostReturnState] = useState<{
    phase: ConfirmAndSuccessPhase;
    record: MaterialReturn | null;
    errorMessage?: string;
  }>({ phase: 'idle', record: null });

  const executePostReturn = async () => {
    const rec = postReturnState.record;
    if (!rec) return;
    setPostReturnState((prev) => ({ ...prev, phase: 'saving', errorMessage: undefined }));
    try {
      try {
        await apiService.post(`/store/material-returns/${rec.id}/post`);
      } catch (postErr: any) {
        // M2: an Administrator may return more than the returnable quantity with a reason.
        const raw: any = postErr?.response?.data?.message;
        const text = Array.isArray(raw) ? raw.join(' ') : String(raw || '');
        if (!isAdmin || !isQuantityOverrideError(text)) throw postErr;
        const overrideReason = await askQuantityOverride(modal, `Material Return ${rec.returnNumber}`, text);
        if (!overrideReason) throw postErr;
        await apiService.post(`/store/material-returns/${rec.id}/post`, { overrideReason });
      }
      setPostReturnState((prev) => ({ ...prev, phase: 'success' }));
      fetchData();
    } catch (err: any) {
      const msg: any = err?.response?.data?.message || err?.message || 'Failed to post material return';
      setPostReturnState((prev) => ({
        ...prev,
        phase: 'error',
        errorMessage: Array.isArray(msg) ? msg.join(', ') : String(msg),
      }));
    }
  };

  const actions = (record: MaterialReturn) => (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {record.status === 'DRAFT' && canPost && (
            <Button
              type="primary"
              size="small"
              icon={<CheckOutlined />}
              onClick={() => setPostReturnState({ phase: 'confirm', record })}
            >
              Post
            </Button>
          )}
          <ArAdminActions
            documentLabel="Material Return"
            code={record.returnNumber}
            onDone={() => fetchData()}
            actions={[
              ...(record.status !== 'CANCELLED'
                ? [{
                    key: 'cancel',
                    label: record.status === 'POSTED' ? 'Cancel & Reverse Return' : 'Cancel Return',
                    icon: <RollbackOutlined />,
                    title: `Cancel Material Return ${record.returnNumber}?`,
                    description: record.status === 'POSTED'
                      ? 'The returned stock is taken back out of the store and the GL journal is reversed in one transaction.'
                      : 'The draft return is cancelled.',
                    okText: 'Cancel Return',
                    danger: true,
                    method: 'patch' as const,
                    path: `/store/material-returns/${record.id}/admin-cancel`,
                    success: `Material Return ${record.returnNumber} cancelled.`,
                  }]
                : [{
                    key: 'reopen',
                    label: 'Reopen as Draft',
                    icon: <RollbackOutlined />,
                    title: `Reopen Material Return ${record.returnNumber}?`,
                    description: 'The return goes back to DRAFT so it can be corrected and posted again.',
                    okText: 'Reopen',
                    method: 'patch' as const,
                    path: `/store/material-returns/${record.id}/admin-reopen`,
                    success: `Material Return ${record.returnNumber} reopened as draft.`,
                  }]),
              {
                key: 'delete',
                label: 'Delete Return',
                icon: <RollbackOutlined />,
                title: `Delete Material Return ${record.returnNumber}?`,
                description: record.status === 'POSTED'
                  ? 'The stock and GL journal are reversed first, then the return is moved to the Recycle Bin.'
                  : 'The return is moved to the Recycle Bin.',
                okText: 'Delete',
                danger: true,
                method: 'delete' as const,
                path: `/store/material-returns/${record.id}/admin`,
                success: `Material Return ${record.returnNumber} deleted.`,
              },
            ]}
          />
        </div>
  );

  if (showReceipts && canViewReceipts) {
    return <MaterialReceiptManagement onBack={() => setShowReceipts(false)} />;
  }
  return (
    <div>
      <StoreVoucherRegister kind="return" endpoint="/store/material-returns" headers={data}
        stores={stores} departments={departments} divisions={divisions} loading={loading || !lookupsReady || !ready} refresh={fetchData} actions={actions}
        create={<Space wrap>
          {canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>Create Material Return</Button>}
          {canViewReceipts && <Button onClick={() => setShowReceipts(true)}>Goods Receipts</Button>}
        </Space>} />

      <EngineeringSheetModal
        title={<StoreSheetTitle form={form} field="returnNumber" name="Material Return" />}
        minimizedTitle="Material Return" open={modalOpen}
        onCancel={() => setModalOpen(false)} width={1120} height={800} destroyOnHidden
        footer={[
          <SheetCancelButton key="cancel" />,
          <Button key="save" type="primary" onClick={handleSave}>Create Material Return</Button>,
        ]}
      >
        <ProcurementSheetFrame form={form}><SheetGuide>
          <h3>Return details</h3>
          <div className="sheet-fields">
            <Form.Item label="Division" required className="sheet-required">
              <Select showSearch optionFilterProp="label" placeholder="Select a division" loading={!ready} aria-label="Division"
                popupMatchSelectWidth={false} disabled={!!onlyDivision && entryDivision === onlyDivision}
                value={entryDivision} options={divisionOptions}
                onChange={id => {
                  setEntryDivision(id);
                  form.setFieldValue('storeId', undefined);
                  handleStoreChange(undefined);
                  setLineItems([]);
                }} />
            </Form.Item>
            <Form.Item name="storeId" label="Store" className="sheet-required" rules={[{ required: true, message: 'Select a store.' }]}>
              <Select
                popupMatchSelectWidth={false}
                showSearch
                optionFilterProp="label"
                placeholder={entryDivision ? 'Select a store' : 'Select a division first'}
                onChange={handleStoreChange}
                disabled={!entryDivision} options={stores.filter(s => !s.divisionId || s.divisionId === entryDivision).map((s) => ({ value: s.id, label: nameCode(s.storeName, s.storeCode) }))}
              />
            </Form.Item>
            <Form.Item name="returnDate" label="Return date" className="sheet-required" rules={[{ required: true, message: 'Select the return date.' }]}>
              <DatePicker format="DD/MM/YYYY" placeholder="DD/MM/YYYY" />
            </Form.Item>
            <Form.Item name="returnNumber" label="Return number" className="sheet-required" rules={[{ required: true, whitespace: true, message: 'Enter the return number.' }]}>
              <Input placeholder="e.g. MRT-2026-0001" />
            </Form.Item>
            <Form.Item name="conditionCode" label="Condition">
              <Select
                options={['GOOD', 'DAMAGED', 'DEFECTIVE', 'EXPIRED'].map((c) => ({ value: c, label: c[0] + c.slice(1).toLowerCase() }))}
              />
            </Form.Item>
            <Form.Item name="departmentId" label="From department">
              <Select
                popupMatchSelectWidth={false}
                showSearch
                optionFilterProp="label"
                allowClear
                placeholder="Select production department"
                options={filteredReturnDepartments.map((d) => ({
                  value: d.id,
                  label: nameCode(d.name, d.departmentCode),
                }))}
              />
            </Form.Item>
            <Form.Item name="reason" label="Reason / Purpose">
              <Input placeholder="Reason for return" />
            </Form.Item>
            <Form.Item name="remarks" label="Remarks">
              <Input.TextArea style={{ minHeight: 42 }} placeholder="Optional" autoSize={{ minRows: 1, maxRows: 4 }} />
            </Form.Item>
          </div>
          <StoreLineItemsEditor mode="return" key={selectedReturnStoreId || entryDivision}
            divisionName={divisions.find(d => d.id === entryDivision)?.name} storeId={selectedReturnStoreId} divisionId={entryDivision} disabled={!selectedReturnStoreId}
            value={lineItems} onChange={setLineItems} label="Returned Items" />
        </SheetGuide></ProcurementSheetFrame>
      </EngineeringSheetModal>

      <ConfirmAndSuccessModal
        open={returnConfirmPhase !== 'idle'}
        phase={returnConfirmPhase}
        confirmTitle="Confirm Material Return"
        confirmDescription="Please verify the return store and line items before saving."
        confirmText="Confirm & Save"
        savingText="Saving..."
        savingSubtext="Recording material return"
        referenceNumber={returnFeedbackMeta.refNum}
        successMessage={`Material return created (${returnFeedbackMeta.lineCount} ${returnFeedbackMeta.lineCount === 1 ? 'item' : 'items'}).`}
        errorMessage={returnFeedbackMeta.errorMessage}
        summaryRows={[
          { label: 'Return #', value: returnFeedbackMeta.refNum || 'Auto' },
          { label: 'Store', value: returnFeedbackMeta.storeName },
          { label: 'Line Items', value: returnFeedbackMeta.lineCount, highlight: true },
        ]}
        onConfirm={executeReturnSave}
        onCancel={() => setReturnConfirmPhase('idle')}
        onOk={() => setReturnConfirmPhase('idle')}
      />

      <ConfirmAndSuccessModal
        open={postReturnState.phase !== 'idle'}
        phase={postReturnState.phase}
        confirmTitle="Confirm Post Material Return"
        confirmDescription="Posting will add the returned quantities back into store inventory stock."
        confirmText="Confirm & Post"
        savingText="Posting..."
        savingSubtext="Updating store stock & ledger"
        referenceNumber={postReturnState.record?.returnNumber}
        successMessage="Material return posted and stock updated successfully."
        errorMessage={postReturnState.errorMessage}
        summaryRows={
          postReturnState.record
            ? [
                { label: 'Return #', value: postReturnState.record.returnNumber },
                { label: 'Store', value: storeMap[postReturnState.record.storeId] || postReturnState.record.storeName || '—' },
                { label: 'Condition', value: postReturnState.record.conditionCode || '—', highlight: true },
              ]
            : []
        }
        onConfirm={executePostReturn}
        onCancel={() => setPostReturnState((prev) => ({ ...prev, phase: 'idle' }))}
        onOk={() => setPostReturnState((prev) => ({ ...prev, phase: 'idle' }))}
      />
    </div>
  );
};

export default StoreReturns;
