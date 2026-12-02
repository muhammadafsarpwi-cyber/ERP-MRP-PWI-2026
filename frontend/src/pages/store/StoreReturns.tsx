import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, Table, Button, Tag, Tabs, App, Popconfirm, Modal, Form, Input, Select, DatePicker, Row, Col, Space } from 'antd';
import { PlusOutlined, CheckOutlined, RollbackOutlined, ShopOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { isValidUUID } from '../../utils/uuid';
import { usePermission } from '../../hooks/usePermission';
import { askQuantityOverride, isQuantityOverrideError } from './components/quantityOverride';
import ArAdminActions from '../../components/sales/ArAdminActions';
import PageHeader from '../../components/shared/PageHeader';
import StoreExportButtons from './components/StoreExportButtons';
import StoreFilterBar, { resolveStoreDateRange, type StoreDatePreset } from './components/StoreFilterBar';
import type { Dayjs } from 'dayjs';
import { ConfirmAndSuccessModal, type ConfirmAndSuccessPhase } from '../../components/shared';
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
  const canPost = can('store.return.post');

  const [data, setData] = useState<MaterialReturn[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState('ALL');
  const [filterStoreId, setFilterStoreId] = useState<string | undefined>();
  const [filterCondition, setFilterCondition] = useState<string | undefined>();
  const [searchText, setSearchText] = useState('');
  const [datePreset, setDatePreset] = useState<StoreDatePreset>('ALL');
  const [customRange, setCustomRange] = useState<[Dayjs, Dayjs] | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [form] = Form.useForm();
  const [lineItems, setLineItems] = useState<StoreLineItem[]>([]);
  const [stores, setStores] = useState<StoreOption[]>([]);
  const [storeMap, setStoreMap] = useState<Record<string, string>>({});
  const [departments, setDepartments] = useState<Array<{ id: string; name: string; departmentCode?: string; divisionId?: string | null }>>([]);
  const [selectedReturnStoreId, setSelectedReturnStoreId] = useState<string | undefined>(undefined);

  useEffect(() => {
    (async () => {
      try {
        const s = await apiService.get<StoreOption[]>('/store/stores');
        const arr: StoreOption[] = Array.isArray(s) ? s : [];
        setStores(arr);
        setStoreMap(Object.fromEntries(arr.map((st) => [st.id, `${st.storeCode} — ${st.storeName}`])));
      } catch { /* ignore */ }
      try {
        const d = await apiService.get<{ data: Array<{ id: string; name: string }> }>('/departments', { limit: 500 });
        setDepartments(d.data || []);
      } catch {
        console.warn('[StoreReturns] Failed to load departments');
      }
    })();
  }, []);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiService.get<MaterialReturn[]>('/store/material-returns');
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

  // Store, condition, search and date filters; the status tabs narrow this further.
  const baseData = useMemo(() => {
    const range = resolveStoreDateRange(datePreset, customRange);
    const q = searchText.trim().toLowerCase();
    return data.filter((d) => {
      if (filterStoreId && d.storeId !== filterStoreId) return false;
      if (filterCondition && String(d.conditionCode || '').toUpperCase() !== filterCondition) return false;
      if (range && d.returnDate) {
        const day = dayjs(d.returnDate);
        if (day.isBefore(range[0], 'day') || day.isAfter(range[1], 'day')) return false;
      }
      if (q) {
        const hay = [d.returnNumber, d.issueNumber, d.reason, storeMap[d.storeId], d.storeName].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, filterStoreId, filterCondition, searchText, datePreset, customRange, storeMap]);

  const filteredData = activeTab === 'ALL' ? baseData : baseData.filter((d) => d.status === activeTab);

  const handleCreate = () => {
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
      if (selectedStore?.divisionId && d.divisionId !== selectedStore.divisionId) return false;
      const dName = String(d.name || '').toLowerCase();
      if (storeDeptIds.has(d.id) || dName.includes('store') || dName.includes('raw material')) {
        return false;
      }
      return true;
    });
  }, [departments, stores, selectedReturnStoreId]);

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

  const columns: ColumnsType<MaterialReturn> = [
    { title: 'Return #', dataIndex: 'returnNumber', key: 'returnNumber', width: 140 },
    { title: 'Date', dataIndex: 'returnDate', key: 'returnDate', width: 110 },
    { title: 'Store', dataIndex: 'storeName', key: 'storeName', width: 160, render: (v, r) => storeMap[r.storeId] || v || '—' },
    { title: 'Issue #', dataIndex: 'issueNumber', key: 'issueNumber', width: 140 },
    { title: 'Condition', dataIndex: 'conditionCode', key: 'conditionCode', width: 100, render: (v: string) => <Tag>{v}</Tag> },
    { title: 'Reason', dataIndex: 'reason', key: 'reason', width: 200, ellipsis: true },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (v: string) => {
        const colors: Record<string, string> = { DRAFT: 'default', POSTED: 'success' };
        return <Tag color={colors[v] || 'default'}>{v}</Tag>;
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 170,
      render: (_: any, record: MaterialReturn) => (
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
      ),
    },
  ];

  const tabItems = [
    { key: 'ALL', label: `All (${baseData.length})` },
    { key: 'DRAFT', label: `Draft (${baseData.filter(d => d.status === 'DRAFT').length})` },
    { key: 'POSTED', label: `Posted (${baseData.filter(d => d.status === 'POSTED').length})` },
    { key: 'CANCELLED', label: `Cancelled (${baseData.filter(d => d.status === 'CANCELLED').length})` },
  ];

  return (
    <div>
      <PageHeader
        icon={<RollbackOutlined />}
        title="Material Returns"
        subtitle="Return unused or damaged material back into store stock"
        extra={
          <Space size={6} wrap>
            <StoreExportButtons<MaterialReturn>
              disabled={filteredData.length === 0}
              getSpec={() => ({
                title: 'Material Returns',
                filters: [
                  `Status: ${activeTab === 'ALL' ? 'All' : activeTab}`,
                  ...(filterStoreId ? [`Store: ${storeMap[filterStoreId] || '-'}`] : []),
                  ...(filterCondition ? [`Condition: ${filterCondition}`] : []),
                ],
                rows: filteredData,
                columns: [
                  { header: 'Return #', value: (r) => r.returnNumber },
                  { header: 'Date', value: (r) => r.returnDate },
                  { header: 'Store', value: (r) => storeMap[r.storeId] || r.storeName },
                  { header: 'Issue #', value: (r) => r.issueNumber },
                  { header: 'Condition', value: (r) => r.conditionCode },
                  { header: 'Reason', value: (r) => r.reason },
                  { header: 'Status', value: (r) => r.status },
                ],
                summary: [
                  `Returns: ${filteredData.length}`,
                  `Posted: ${filteredData.filter((r) => r.status === 'POSTED').length}`,
                  `Scrap / damaged: ${filteredData.filter((r) => !['GOOD', 'REUSABLE'].includes(String(r.conditionCode || '').toUpperCase())).length}`,
                ],
                whatsappLine: (r) => `${r.returnNumber} | ${r.returnDate} | ${r.issueNumber || '-'} | ${r.conditionCode} | ${r.status}`,
              })}
            />
            {canCreate ? (
              <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
                New Return
              </Button>
            ) : null}
          </Space>
        }
      />
      <div style={{ padding: '0 24px' }}>
        <StoreFilterBar
          loading={loading}
          fields={[
            {
              key: 'storeId',
              label: 'Store',
              icon: <ShopOutlined />,
              allLabel: 'All Stores',
              options: stores.map((st) => ({ value: st.id, label: `${st.storeCode} - ${st.storeName}` })),
              value: filterStoreId,
            },
            {
              key: 'condition',
              label: 'Condition',
              icon: <SafetyCertificateOutlined />,
              allLabel: 'All Conditions',
              options: [
                { value: 'GOOD', label: 'Good' },
                { value: 'DAMAGED', label: 'Damaged' },
                { value: 'DEFECTIVE', label: 'Defective' },
                { value: 'EXPIRED', label: 'Expired' },
              ],
              value: filterCondition,
            },
          ]}
          search={{ label: 'Search', placeholder: 'Return, issue note, store or reason', value: searchText }}
          onApply={(values, text) => {
            setFilterStoreId(values.storeId);
            setFilterCondition(values.condition);
            setSearchText(text);
          }}
          dateRange={{
            preset: datePreset,
            custom: customRange,
            allowAll: true,
            onChange: (preset, custom) => {
              setDatePreset(preset);
              setCustomRange(custom);
            },
          }}
        />
        <Card>
          <Tabs activeKey={activeTab} onChange={setActiveTab} items={tabItems} />
          <Table
            columns={columns}
            dataSource={filteredData}
            rowKey="id"
            loading={loading}
            pagination={{ pageSize: 15 }}
            scroll={{ x: 'max-content' }}
            size="middle"
          />
        </Card>
      </div>

      <Modal
        title="Create Material Return"
        open={modalOpen}
        onOk={handleSave}
        onCancel={() => setModalOpen(false)}
        width={900}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="returnNumber" label="Return Number" rules={[{ required: true }]}>
                <Input placeholder="MRT-2026-0001" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="returnDate" label="Return Date" rules={[{ required: true }]}>
                <DatePicker style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="storeId" label="Store" rules={[{ required: true }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="Select store"
                  onChange={handleStoreChange}
                  options={stores.map((s) => ({ value: s.id, label: `${s.storeCode} — ${s.storeName}` }))}
                />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="conditionCode" label="Condition">
                <Select
                  options={['GOOD', 'DAMAGED', 'DEFECTIVE', 'EXPIRED'].map((c) => ({ value: c, label: c }))}
                />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="departmentId" label="From Department">
                <Select
                  showSearch
                  optionFilterProp="label"
                  allowClear
                  placeholder="Select production department"
                  options={filteredReturnDepartments.map((d) => ({
                    value: d.id,
                    label: `${d.departmentCode ? `${d.departmentCode} — ` : ''}${d.name}`,
                  }))}
                />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="reason" label="Reason">
                <Input placeholder="Reason for return" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="remarks" label="Remarks">
            <Input.TextArea rows={2} />
          </Form.Item>
          <StoreLineItemsEditor mode="return" value={lineItems} onChange={setLineItems} label="Returned Items" />
        </Form>
      </Modal>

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