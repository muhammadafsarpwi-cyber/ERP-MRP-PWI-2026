import React, { useEffect, useRef, useState, useCallback } from 'react';
import { App as AntApp, Button, Card, Descriptions, Empty, Form, Input, InputNumber, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import { PlusOutlined, DeleteOutlined, ShoppingCartOutlined } from '@ant-design/icons';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import { askReason } from '../../utils/askReason';
import { isMaintenanceMaterialItem } from '../../utils/storeItemScope';
import { errorText } from './jobCards.types';
import { formatPkr, LiveLineTotal, partCostColumns, partLineTotal, PartSourceSwitch, PartUnitCostInput, storeUnitCost, TotalPartsCostBar } from './jobCardCost';

type SparePart = Record<string, any>;
type StockInfo = { balances: any[]; totalOnHand: number; totalReserved: number; totalAvailable: number };

const BASE = '/master-data/maintenance/job-cards';
const LOCKED_STATUSES = ['CLOSED', 'CANCELLED', 'APPROVED'];

const rows = (res: any): any[] => (Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : Array.isArray(res?.items) ? res.items : []);

export const SparePartsPanel: React.FC<{
  jobCardId: string;
  companyId: string;
  /** Job card status; CLOSED / CANCELLED cards can only be changed by an Administrator. */
  status?: string;
  isEditable: boolean;
  onUpdate: () => void;
}> = ({ jobCardId, companyId, status, isEditable, onUpdate }) => {
  const { message } = AntApp.useApp();
  const { can, isAdmin } = usePermission();
  const [parts, setParts] = useState<SparePart[]>([]);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [form] = Form.useForm();
  const [submitting, setSubmitting] = useState(false);
  const [stockInfo, setStockInfo] = useState<StockInfo | null>(null);
  const stockRequest = useRef(0);
  const [mode, setMode] = useState<'ISSUE' | 'CUSTOM' | 'LINK'>('ISSUE');
  const [stores, setStores] = useState<any[]>([]);
  const [linkableLines, setLinkableLines] = useState<any[]>([]);
  const [storeItems, setStoreItems] = useState<any[]>([]);

  const itemId = Form.useWatch('itemId', form);
  const storeId = Form.useWatch('storeId', form);
  const quantity = Form.useWatch('quantity', form);
  const enteredCost = Form.useWatch('unitCost', form);
  const store = stores.find((st: any) => st.id === storeId);
  const balance = stockInfo?.balances.find((b: any) => b.warehouseId === store?.warehouseId && (Number(b.averageCost) || Number(b.unitCost)) > 0);
  const storeCost = mode === 'ISSUE' && itemId
    ? storeUnitCost(storeItems.find((i: any) => i.id === itemId), Number(balance?.averageCost) || Number(balance?.unitCost))
    : 0;
  const unitCost = storeCost || Number(enteredCost || 0);

  const locked = LOCKED_STATUSES.includes(String(status || '').toUpperCase());
  const canChange = isEditable && can('maintenance.job_card.update') && (!locked || isAdmin);

  const loadParts = useCallback(async () => {
    setLoading(true);
    try {
      const result = await apiService.get<any>(`${BASE}/${jobCardId}/parts`);
      setParts(rows(result));
    } catch {
      setParts([]);
    } finally {
      setLoading(false);
    }
  }, [jobCardId]);

  const loadSources = useCallback(async () => {
    try {
      const res: any = await apiService.get<any>(`${BASE}/${jobCardId}/part-sources`);
      const d = res?.data && !Array.isArray(res.data) ? res.data : res;
      setStores(Array.isArray(d?.stores) ? d.stores : []);
      setLinkableLines(Array.isArray(d?.linkableIssueLines) ? d.linkableIssueLines : []);
    } catch {
      setStores([]);
      setLinkableLines([]);
    }
  }, [jobCardId]);

  useEffect(() => { loadParts(); }, [loadParts]);

  const openAdd = async () => {
    form.resetFields();
    setStockInfo(null);
    setMode('ISSUE');
    setAddOpen(true);
    await loadSources();
    if (!storeItems.length) {
      try {
        const res = await apiService.get<any>('/master-data/items', { limit: 1000, status: 'ACTIVE' });
        setStoreItems(rows(res).filter((i: any) => isMaintenanceMaterialItem(i)));
      } catch {
        setStoreItems([]);
      }
    }
  };

  const checkStock = async (itemId: string) => {
    const request = ++stockRequest.current;
    if (!itemId || !companyId) { setStockInfo(null); return; }
    try {
      const result = await apiService.get<any>(`${BASE}/stock-check`, { companyId, itemId });
      if (request === stockRequest.current) setStockInfo(result);
    } catch {
      if (request === stockRequest.current) setStockInfo(null);
    }
  };

  /** Administrator override reason for a locked card; undefined = aborted. */
  const overrideReason = async (actionLabel: string): Promise<string | null | undefined> => {
    if (!locked) return null;
    if (!isAdmin) {
      message.error(`This job card is ${String(status).replace(/_/g, ' ')} and locked. Only an Administrator can change it.`);
      return undefined;
    }
    const reason = await askReason({
      title: `${actionLabel} on a locked job card?`,
      warning: `This job card is ${String(status).replace(/_/g, ' ')}.`,
      description: 'As an Administrator you can make this change. The override and your reason are recorded in the activity log.',
      okText: 'Confirm Override',
    });
    return reason ?? undefined;
  };

  const addPart = async (values: any) => {
    const adminReason = await overrideReason(mode === 'LINK' ? 'Link a Store Issue Note' : 'Add a part');
    if (adminReason === undefined) return;
    setSubmitting(true);
    try {
      let body: Record<string, any>;
      if (mode === 'LINK') {
        const line = linkableLines.find((l: any) => l.lineId === values.storeIssueLineId);
        if (!line) throw new Error('Select a Store Issue Note line to link.');
        body = {
          storeIssueLineId: line.lineId,
          itemId: line.itemId,
          partName: line.itemName,
          partCode: line.itemCode || undefined,
          quantity: Number(line.quantity),
          remarks: values.remarks || `Linked to ${line.issueNumber}`,
        };
      } else if (mode === 'CUSTOM') {
        body = {
          isCustom: true,
          partName: values.partName.trim(),
          partCode: values.partCode?.trim() || undefined,
          quantity: values.quantity,
          uom: values.uom || 'Pcs',
          unitCost,
          remarks: values.remarks || undefined,
        };
      } else {
        const item = storeItems.find((i: any) => i.id === values.itemId);
        body = {
          storeId: values.storeId,
          itemId: values.itemId,
          partName: item?.name || item?.itemName,
          partCode: item?.itemCode || undefined,
          quantity: values.quantity,
          unitCost: Number(unitCost.toFixed(4)),
          stockStatus: 'IN_STOCK',
          remarks: values.remarks || undefined,
        };
      }
      const res: any = await apiService.post(`${BASE}/${jobCardId}/parts`, { ...body, ...(adminReason ? { adminReason } : {}) });
      const cost = formatPkr(partLineTotal(res?.data ?? res));
      message.success(
        mode === 'LINK' ? `Store Issue Note linked at ${cost}. No additional stock was deducted.`
          : mode === 'CUSTOM' ? `Custom part added at ${cost}.` : `Spare part issued from Store at ${cost}.`,
      );
      setAddOpen(false);
      form.resetFields();
      setStockInfo(null);
      loadParts();
      onUpdate();
    } catch (e) {
      message.error(errorText(e));
    } finally {
      setSubmitting(false);
    }
  };

  const removePart = async (part: SparePart) => {
    if (locked && !isAdmin) {
      message.error(`This job card is ${String(status).replace(/_/g, ' ')} and locked. Only an Administrator can change it.`);
      return;
    }
    const src = String(part.issueSource || '').toUpperCase();
    const effect =
      src === 'LINKED_SIN'
        ? 'The part is unlinked from the Store Issue Note. The Store Issue Note itself is not changed.'
        : src === 'SIN' || part.storeIssueId
        ? 'Its Store Issue Note is cancelled and the stock and GL entry are reversed.'
        : 'Any stock issued for this part is returned to the store.';
    const reason = await askReason({
      title: `Remove "${part.partName || part.item?.name || 'this part'}"?`,
      warning: locked ? 'This job card is locked. This is an Administrator override.' : undefined,
      description: `${effect} The reason is recorded in the activity log.`,
      okText: 'Remove Part',
    });
    if (!reason) return;
    try {
      await apiService.delete(`${BASE}/${jobCardId}/parts/${part.id}?reason=${encodeURIComponent(reason)}`);
      message.success('Spare part removed');
      loadParts();
      onUpdate();
    } catch (e) {
      message.error(errorText(e));
    }
  };

  const columns = [
    {
      title: 'Item',
      render: (_: any, r: SparePart) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{r.item?.name || r.partName || '—'}</Typography.Text>
          {(r.item?.itemCode || r.partCode) && <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.item?.itemCode || r.partCode}</Typography.Text>}
        </Space>
      ),
    },
    { title: 'Quantity', dataIndex: 'quantity', render: (v: number) => <Tag>{Number(v)}</Tag> },
    {
      title: 'UOM',
      render: (_: any, r: SparePart) => r.uom?.code || r.uomCode || '—',
    },
    ...partCostColumns,
    {
      title: 'Source',
      render: (_: any, r: SparePart) => {
        const src = String(r.issueSource || '').toUpperCase();
        if (src === 'SIN') return <Tag color="blue">{r.issueNumber || 'Store Issue Note'}</Tag>;
        if (src === 'LINKED_SIN') return <Tag color="purple">{r.issueNumber ? `Linked ${r.issueNumber}` : 'Linked SIN'}</Tag>;
        if (src === 'CUSTOM') return <Tag color="cyan">Custom Part</Tag>;
        if (src === 'REQUESTED') return <Tag color="orange">Requested</Tag>;
        return <Tag>{r.issuedFromWarehouse?.name || 'Legacy'}</Tag>;
      },
    },
    {
      title: 'Issued At',
      dataIndex: 'issuedAt',
      render: (v: string) => v ? new Date(v).toLocaleString() : '—',
    },
    {
      title: 'Remarks',
      dataIndex: 'remarks',
      ellipsis: true,
    },
    ...(canChange
      ? [{
          title: '',
          key: 'actions',
          width: 50,
          render: (_: any, r: SparePart) => (
            <Button type="text" danger icon={<DeleteOutlined />} size="small" onClick={() => removePart(r)} />
          ),
        }]
      : []),
  ];

  const quantityAndCost = (quantityLabel: string) => (
    <>
      <Space size={16} align="start" wrap>
        <Form.Item name="quantity" label={quantityLabel} rules={[{ required: true, message: 'Quantity is required' }]} style={{ width: 180 }}>
          <InputNumber min={0.0001} step={1} style={{ width: '100%' }} />
        </Form.Item>
        <Form.Item
          name="unitCost"
          label="Unit Cost (PKR)"
          required
          style={{ width: 180 }}
          rules={[{ validator: () => (unitCost > 0 ? Promise.resolve() : Promise.reject(new Error('Enter the unit cost'))) }]}
        >
          <PartUnitCostInput storeCost={storeCost} />
        </Form.Item>
      </Space>
      <LiveLineTotal quantity={quantity} unitCost={unitCost} />
    </>
  );

  return (
    <Card
      title={<Space><ShoppingCartOutlined /> Spare Parts{locked && <Tag color="default">Locked</Tag>}</Space>}
      extra={
        canChange ? (
          <Button type="primary" size="small" icon={<PlusOutlined />} onClick={openAdd}>
            Add Part
          </Button>
        ) : undefined
      }
    >
      <Table
        rowKey="id"
        columns={columns}
        dataSource={parts}
        loading={loading}
        pagination={false}
        size="small"
        locale={{ emptyText: <Empty description="No spare parts recorded" /> }}
        scroll={{ x: 900 }}
      />
      <TotalPartsCostBar parts={parts} />

      <Modal
        title="Add Part"
        open={addOpen}
        confirmLoading={submitting}
        okText={mode === 'LINK' ? 'Link SIN' : mode === 'CUSTOM' ? 'Add Custom Part' : 'Issue from Store'}
        onCancel={() => { setAddOpen(false); setStockInfo(null); }}
        onOk={() => form.submit()}
        width={640}
      >
        <PartSourceSwitch
          options={[
            { key: 'ISSUE', label: 'Issue from Store' },
            { key: 'CUSTOM', label: 'Custom / Fabricated Part' },
            { key: 'LINK', label: `Link Existing SIN (${linkableLines.length})` },
          ]}
          value={mode}
          onChange={(key) => { setMode(key); form.resetFields(); setStockInfo(null); }}
        />
        <Form form={form} layout="vertical" onFinish={addPart}>
          {mode === 'ISSUE' ? (
            <>
              <Form.Item name="storeId" label="Store" rules={[{ required: true, message: 'Select the Store the part is issued from' }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder={stores.length ? 'Select store' : 'No active store with a warehouse'}
                  options={stores.map((st: any) => ({
                    value: st.id,
                    label: `${st.code ? `[${st.code}] ` : ''}${st.name || 'Store'}${st.warehouseName ? ` (${st.warehouseName})` : ''}`,
                  }))}
                />
              </Form.Item>
              <Form.Item name="itemId" label="Store Item / Material" rules={[{ required: true, message: 'Select a Store Item or material' }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="Search Store Items and materials"
                  onChange={(v: string) => { form.setFieldValue('unitCost', undefined); setStockInfo(null); void checkStock(v); }}
                  options={storeItems.map((i: any) => ({
                    value: i.id,
                    label: `${i.itemCode ? `[${i.itemCode}] ` : ''}${i.name || i.itemName}`,
                  }))}
                />
              </Form.Item>

              {stockInfo && (
                <Descriptions size="small" bordered column={3} style={{ marginBottom: 16 }}>
                  <Descriptions.Item label="On Hand">{stockInfo.totalOnHand}</Descriptions.Item>
                  <Descriptions.Item label="Reserved">{stockInfo.totalReserved}</Descriptions.Item>
                  <Descriptions.Item label="Available">
                    <Typography.Text type={stockInfo.totalAvailable > 0 ? 'success' : 'danger'}>
                      {stockInfo.totalAvailable}
                    </Typography.Text>
                  </Descriptions.Item>
                </Descriptions>
              )}

              {quantityAndCost('Quantity (base UOM)')}
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8 }}>
                A Store Issue Note is posted at valuation cost (Dr Repairs &amp; Maintenance, Cr Inventory).
              </Typography.Paragraph>
            </>
          ) : mode === 'CUSTOM' ? (
            <>
              <Form.Item name="partName" label="Part Name" rules={[{ required: true, whitespace: true, message: 'Enter the part name' }]}>
                <Input maxLength={255} placeholder="e.g. Lathe-made drive pin" />
              </Form.Item>
              <Space size={16} align="start" wrap>
                <Form.Item name="partCode" label="Part Code"><Input maxLength={100} placeholder="Optional" /></Form.Item>
                <Form.Item name="uom" label="Unit" initialValue="Pcs" style={{ width: 110 }}>
                  <Select options={['Pcs', 'Set', 'Mtr', 'Kg', 'Ltr', 'Roll'].map((uom) => ({ value: uom, label: uom }))} />
                </Form.Item>
              </Space>
              {quantityAndCost('Quantity')}
              <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8 }}>
                The cost is added to the job card only. No stock or ledger entry is posted.
              </Typography.Paragraph>
            </>
          ) : (
            <Form.Item name="storeIssueLineId" label="Store Issue Note Line" rules={[{ required: true, message: 'Select a Store Issue Note line' }]}>
              <Select
                showSearch
                optionFilterProp="label"
                placeholder={linkableLines.length ? 'Posted SIN lines issued to this machine' : 'No unlinked Store Issue Note lines for this machine'}
                options={linkableLines.map((l: any) => ({
                  value: l.lineId,
                  label: `${l.issueNumber} • ${l.itemCode ? `[${l.itemCode}] ` : ''}${l.itemName} • Qty ${Number(l.quantity)} ${l.uomCode || ''} • ${formatPkr(l.totalCost)}`,
                }))}
              />
            </Form.Item>
          )}

          <Form.Item name="remarks" label="Remarks">
            <Input.TextArea rows={2} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
};

export default SparePartsPanel;
