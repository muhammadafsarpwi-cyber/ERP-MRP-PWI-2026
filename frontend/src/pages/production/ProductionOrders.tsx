import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Tag, Modal, Form, Input, Select, App, Row, Col,
  InputNumber, Drawer, Descriptions, Divider, Typography, Button, Table,
} from 'antd';
import { PlusOutlined, EyeOutlined, SendOutlined, CloseOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import { DivisionFilterSelect, useDivisionFilter } from '../../hooks/useDivisionFilter';
import { formatNumber } from '../../utils/numberFormat';
import { calcActualKg, perUnitWeightLabel } from '../../utils/productionWeight';
import { formatNameWithCode } from '../../utils/formatEntityLabel';
import { PageHeader, ERPTable, TableToolbar, TableActions, TabKeepAlive, GlobalLoading } from '../../components/shared';
import { matchesTabRefresh, tabSessionCache, TAB_REFRESH_EVENT } from '../../services/tabSessionCache';

interface ProductionOrder {
  id: string;
  orderNumber?: string;
  status: string;
  productId?: string;
  plannedQuantity?: number;
  completedQuantity?: number;
  producedQuantity?: number;
  scrappedQuantity?: number;
  scrapQuantity?: number;
  product?: { name?: string; weightPerPiece?: number | null; weightPerMeter?: number | null } | null;
  productName?: string;
  uom?: { id?: string; code?: string; symbol?: string; name?: string } | null;
  orderDate?: string;
}

interface RoutingOption {
  id: string;
  routingCode: string;
  name: string;
  productId: string;
  status: string;
}

interface UomOption {
  id: string;
  code: string;
  symbol?: string;
}

interface ItemOption {
  id: string;
  itemCode: string;
  name: string;
  baseUomId?: string;
  isManufacturable?: boolean;
}

interface BomOption {
  id: string;
  bomCode: string;
  name: string;
  productId: string;
  status: string;
}

const STATUS_OPTIONS = ['DRAFT', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];

const PRIORITY_OPTIONS = ['LOW', 'NORMAL', 'HIGH', 'URGENT', 'CRITICAL'];

const ORDERS_TAB_ID = '/production/orders';

interface ProductionOrdersTabCache {
  data: ProductionOrder[];
  total: number;
  page: number;
  search: string;
  filterStatus?: string;
  divisionParam?: string;
}

const statusColorMap: Record<string, string> = {
  DRAFT: 'default', RELEASED: 'blue', IN_PROGRESS: 'orange',
  COMPLETED: 'green', CANCELLED: 'red',
};

/**
 * Builds the POST /production/orders body from the create form values.
 * Deliberately emits only fields declared by CreateProductionOrderDto so the
 * global ValidationPipe (whitelist + forbidNonWhitelisted) accepts the payload.
 * companyId is intentionally omitted — it is derived server-side from the
 * authenticated user's org scope, never from the request body.
 */
export function buildCreateOrderPayload(values: {
  productId?: string;
  routingId?: string;
  bomId?: string;
  plannedQuantity?: number;
  uomId?: string;
  priority?: string;
  plannedStartDate?: string;
  plannedEndDate?: string;
  dueDate?: string;
}): Record<string, unknown> {
  return {
    productId: values.productId,
    routingId: values.routingId,
    ...(values.bomId ? { bomId: values.bomId } : {}),
    plannedQuantity: values.plannedQuantity,
    uomId: values.uomId,
    priority: values.priority ?? 'NORMAL',
    ...(values.plannedStartDate ? { plannedStartDate: values.plannedStartDate } : {}),
    ...(values.plannedEndDate ? { plannedEndDate: values.plannedEndDate } : {}),
    ...(values.dueDate ? { dueDate: values.dueDate } : {}),
  };
}

const ProductionOrders: React.FC = () => {
  const { message } = App.useApp();
  const cachedTab = useMemo(() => tabSessionCache.get<ProductionOrdersTabCache>(ORDERS_TAB_ID), []);

  const [data, setData] = useState<ProductionOrder[]>(() => cachedTab?.data ?? []);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState<number>(() => cachedTab?.total ?? 0);
  const [page, setPage] = useState<number>(() => cachedTab?.page ?? 1);
  const [search, setSearch] = useState<string>(() => cachedTab?.search ?? '');
  const [filterStatus, setFilterStatus] = useState<string | undefined>(() => cachedTab?.filterStatus ?? undefined);
  const [pageSize] = useState(20);
  // Division filter: one division's orders at a time (All Divisions optional).
  const divisionFilter = useDivisionFilter();
  const { divisionParam, ready: divisionReady } = divisionFilter;
  const [boms, setBoms] = useState<BomOption[]>([]);
  const [items, setItems] = useState<ItemOption[]>([]);
  const [routings, setRoutings] = useState<RoutingOption[]>([]);
  const [uoms, setUoms] = useState<UomOption[]>([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [form] = Form.useForm();
  const [detail, setDetail] = useState<ProductionOrder | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const [requirements, setRequirements] = useState<any[]>([]);

  const fetchData = useCallback(async (pageNum = 1) => {
    setLoading(true);
    try {
      const params: any = { page: pageNum, limit: pageSize };
      if (search) params.search = search;
      if (filterStatus) params.status = filterStatus;
      if (divisionParam) params.divisionId = divisionParam;
      const res = await apiService.get<{ data: ProductionOrder[]; total: number }>('/production/orders', params);
      setData(res.data);
      setTotal(res.total);
      // Persist to session cache so switching back restores filters + rows
      tabSessionCache.set<ProductionOrdersTabCache>(ORDERS_TAB_ID, {
        data: res.data,
        total: res.total,
        page: pageNum,
        search,
        filterStatus,
        divisionParam,
      });
    } catch {
      message.error('Failed to fetch production orders');
    } finally {
      setLoading(false);
    }
  }, [search, filterStatus, divisionParam, pageSize, message]);

  useEffect(() => {
    // Load once the default division is known, and again whenever it changes.
    // If the tab was already loaded in this session for the same division, DO
    // NOT re-fetch when returning to it — the cached rows are already seeded.
    if (!divisionReady) return;
    const cached = tabSessionCache.get<ProductionOrdersTabCache>(ORDERS_TAB_ID);
    if (cached && cached.divisionParam === divisionParam) return;
    setPage(1);
    void fetchData(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [divisionReady, divisionParam]);

  useEffect(() => {
    (async () => {
      const [b, it, rt, uo] = await Promise.all([
        apiService
          .get<{ data: BomOption[] }>('/bom', { limit: 200 })
          .then((r) => r.data || [])
          .catch(() => []),
        apiService
          .get<{ data: ItemOption[] }>('/master-data/items', { limit: 500 })
          .then((r) => r.data || [])
          .catch(() => []),
        apiService
          .get<{ data: RoutingOption[] }>('/production/routings')
          .then((r) => r.data || [])
          .catch(() => []),
        apiService
          .get<{ data: UomOption[] }>('/master-data/uom', { limit: 200 })
          .then((r) => r.data || [])
          .catch(() => []),
      ]);
      const onlyManufacturable = it.filter((i) => i.isManufacturable !== false);
      setBoms(b.filter((bm) => bm.status === 'ACTIVE'));
      setItems(onlyManufacturable);
      setRoutings(rt);
      setUoms(uo);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Global header/tab refresh event listener
  useEffect(() => {
    const handleGlobalRefresh = (e: Event) => {
      if (matchesTabRefresh(e, ORDERS_TAB_ID)) {
        tabSessionCache.remove(ORDERS_TAB_ID);
        void fetchData(page);
      }
    };
    window.addEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, handleGlobalRefresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchData, page]);

  const handleCreate = () => {
    form.resetFields();
    form.setFieldsValue({ plannedQuantity: 1, priority: 'NORMAL' });
    setModalVisible(true);
  };

  const routingsForProduct = (productId?: string) =>
    (productId ? routings.filter((r) => r.productId === productId) : []).sort((a, b) => {
      if (a.status === 'ACTIVE' && b.status !== 'ACTIVE') return -1;
      if (b.status === 'ACTIVE' && a.status !== 'ACTIVE') return 1;
      return a.routingCode.localeCompare(b.routingCode);
    });

  const bomsForProduct = (productId?: string) =>
    productId ? boms.filter((bm) => bm.productId === productId) : [];

  const handleProductChange = (productId?: string) => {
    const product = items.find((i) => i.id === productId);
    if (product?.baseUomId) {
      form.setFieldValue('uomId', product.baseUomId);
    }
    const productRoutings = routingsForProduct(productId);
    const active = productRoutings.find((r) => r.status === 'ACTIVE') || productRoutings[0];
    form.setFieldValue('routingId', active?.id);
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      const payload = buildCreateOrderPayload(values);
      await apiService.post('/production/orders', payload);
      message.success('Production order created');
      setModalVisible(false);
      fetchData(page);
    } catch (error) {
      const msg: any = (error as any)?.response?.data?.message;
      message.error(Array.isArray(msg) ? msg[0] : 'Failed to create production order');
    }
  };

  const handleAction = async (id: string, action: string) => {
    try {
      await apiService.post(`/production/orders/${id}/${action}`);
      message.success(`Production order ${action}d`);
      fetchData(page);
    } catch (error) {
      message.error(`Failed to ${action} production order`);
    }
  };

  const showDetail = async (record: ProductionOrder) => {
    setDetail(record);
    setDetailVisible(true);
    try {
      const req = await apiService.get(`/production/orders/${record.id}/requirements`);
      setRequirements((req as any).data || []);
    } catch {
      setRequirements([]);
    }
  };

  const columns: ColumnsType<ProductionOrder> = [
    {
      title: 'Order #',
      dataIndex: 'orderNumber',
      key: 'orderNumber',
      width: 140,
      render: (num) => <span style={{ fontWeight: 600, color: 'var(--theme-text)' }}>{num || '—'}</span>,
    },
    {
      title: 'Product',
      key: 'product',
      width: 200,
      ellipsis: true,
      render: (_, record) => <span>{record.product?.name || record.productName || '—'}</span>,
    },
    {
      title: 'UOM',
      key: 'uom',
      width: 70,
      render: (_, record) => <span>{record.uom?.code || '—'}</span>,
    },
    {
      title: 'Per Unit Weight',
      key: 'perUnitWeight',
      width: 115,
      render: (_, record) => (
        <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--theme-text-secondary)' }}>
          {perUnitWeightLabel(record.uom?.code || '', record.product?.weightPerPiece, record.product?.weightPerMeter) || '—'}
        </span>
      ),
    },
    {
      title: 'Planned Qty',
      dataIndex: 'plannedQuantity',
      key: 'planned',
      width: 110,
      align: 'right' as const,
      render: (v) => <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatNumber(v, 4)}</span>,
    },
    {
      title: 'Produced',
      key: 'produced',
      width: 100,
      align: 'right' as const,
      render: (_, record) => {
        const produced = record.completedQuantity ?? record.producedQuantity ?? 0;
        return <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--theme-success)' }}>{formatNumber(produced, 4)}</span>;
      },
    },
    {
      title: 'Actual KG',
      key: 'actualKg',
      width: 100,
      align: 'right' as const,
      render: (_, record) => {
        const produced = record.completedQuantity ?? record.producedQuantity ?? 0;
        const kg = calcActualKg(record.uom?.code || '', produced, record.product?.weightPerPiece, record.product?.weightPerMeter);
        return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{kg == null ? '—' : formatNumber(kg, 2)}</span>;
      },
    },
    {
      title: 'Scrap',
      key: 'scrap',
      width: 90,
      align: 'right' as const,
      render: (_, record) => {
        const scrap = record.scrappedQuantity ?? record.scrapQuantity ?? 0;
        return (
          <span style={{ fontVariantNumeric: 'tabular-nums', color: Number(scrap) > 0 ? 'var(--theme-danger)' : undefined }}>
            {formatNumber(scrap, 4)}
          </span>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 120,
      render: (s: string) => <Tag color={statusColorMap[s]}>{s}</Tag>,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 110,
      fixed: 'right',
      align: 'center' as const,
      render: (_, record) => (
        <TableActions
          actions={[
            {
              key: 'detail',
              label: 'View Order Details',
              icon: <EyeOutlined />,
              onClick: () => showDetail(record),
            },
            ...(record.status === 'DRAFT' ? [{
              key: 'release',
              label: 'Release Order',
              icon: <SendOutlined />,
              confirm: {
                title: `Release order ${record.orderNumber || ''}?`,
                onConfirm: () => handleAction(record.id, 'release'),
              },
            }] : []),
            ...(record.status !== 'CANCELLED' && record.status !== 'COMPLETED' ? [{
              key: 'cancel',
              label: 'Cancel Order',
              icon: <CloseOutlined />,
              danger: true,
              confirm: {
                title: `Cancel order ${record.orderNumber || ''}?`,
                onConfirm: () => handleAction(record.id, 'cancel'),
              },
            }] : []),
          ]}
        />
      ),
    },
  ];

  const selectedProductId = Form.useWatch('productId', form);

  return (
    <TabKeepAlive
      tabId={ORDERS_TAB_ID}
      load={async () => { await fetchData(page); }}
      serialize={() => ({ data, total, page, search, filterStatus })}
    >
      <div>
        <PageHeader
          icon={<PlusOutlined />}
          title="Production Orders"
          showBreadcrumbs
          subtitle="Plan and manage manufacturing orders"
          extra={
            <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
              Create Order
            </Button>
          }
        />

        <TableToolbar
          left={<DivisionFilterSelect filter={divisionFilter} />}
          searchPlaceholder="Search orders..."
          searchValue={search}
          onSearchChange={(v: string) => { setSearch(v); setPage(1); }}
          filters={[
            {
              key: 'status',
              placeholder: 'Status',
              value: filterStatus,
              options: STATUS_OPTIONS.map((s) => ({ value: s, label: s })),
              onChange: (v: any) => { setFilterStatus(v as string); setPage(1); },
              width: 150,
            },
          ]}
          onRefresh={() => fetchData(page)}
        />

        <div style={{ position: 'relative', minHeight: 340 }}>
          {loading && data.length === 0 ? (
            <GlobalLoading
              title="Loading Production Orders..."
              subtitle="Retrieving open and completed manufacturing orders directly from database..."
              badgeText="LIVE DATABASE QUERY"
              minHeight={360}
            />
          ) : (
            <>
              {loading && (
                <GlobalLoading
                  overlay
                  title="Refreshing Production Orders..."
                  subtitle="Updating order status and material requirements..."
                  badgeText="Instant Sync"
                />
              )}
              <ERPTable
                columns={columns}
                dataSource={data}
                rowKey="id"
                loading={false}
                scroll={{ x: 950 }}
                pagination={{
                  current: page,
                  total,
                  pageSize,
                  onChange: setPage,
                  showSizeChanger: false,
                  showTotal: (t, r) => `Showing ${r[0]}–${r[1]} of ${t} entries`,
                }}
              />
            </>
          )}
        </div>

      <Modal title="Create Production Order" open={modalVisible} onOk={handleSubmit} onCancel={() => setModalVisible(false)} width={760}>
        <Form form={form} layout="vertical" onValuesChange={(changed) => {
          if (changed.productId) handleProductChange(changed.productId);
        }}>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="productId" label="Product" rules={[{ required: true, message: 'Select the product to manufacture' }]}>
                <Select showSearch optionFilterProp="label"
                  popupMatchSelectWidth={false}
                  styles={{ popup: { root: { minWidth: 320 } } }}
                  options={items.map((i) => ({ value: i.id, label: formatNameWithCode(i.name, i.itemCode) }))}
                  placeholder="Select product" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="routingId" label="Routing" rules={[{ required: true, message: 'Select a routing for this product' }]}>
                <Select showSearch optionFilterProp="label"
                  popupMatchSelectWidth={false}
                  styles={{ popup: { root: { minWidth: 280 } } }}
                  options={routingsForProduct(selectedProductId).map((r) => ({
                    value: r.id,
                    label: `${formatNameWithCode(r.name, r.routingCode)}${r.status === 'ACTIVE' ? '' : ` (${r.status})`}`,
                  }))}
                  placeholder="Select routing" notFoundContent="No routing defined for this product" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="bomId" label="BOM (optional)">
                <Select showSearch optionFilterProp="label" allowClear
                  popupMatchSelectWidth={false}
                  styles={{ popup: { root: { minWidth: 280 } } }}
                  options={bomsForProduct(selectedProductId).map((bm) => ({
                    value: bm.id,
                    label: formatNameWithCode(bm.name, bm.bomCode),
                  }))}
                  placeholder="Select BOM" notFoundContent="No BOM defined for this product" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="plannedQuantity" label="Planned Quantity" rules={[{ required: true, message: 'Enter the planned quantity' }]}>
                <InputNumber style={{ width: '100%' }} min={0.0001} step={1} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="uomId" label="UOM" rules={[{ required: true, message: 'Select the production UOM' }]}
                extra="Automatically set to the product base UOM; change if needed.">
                <Select showSearch optionFilterProp="label"
                  options={uoms.map((u) => ({ value: u.id, label: `${u.code}${u.symbol && u.symbol !== u.code ? ` (${u.symbol})` : ''}` }))}
                  placeholder="Select UOM" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="priority" label="Priority">
                <Select options={PRIORITY_OPTIONS.map((p) => ({ value: p, label: p }))} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="plannedStartDate" label="Planned Start">
                <Input type="date" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="plannedEndDate" label="Planned End">
                <Input type="date" />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="dueDate" label="Due Date">
                <Input type="date" />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>

      <Drawer title={`Production Order ${detail?.orderNumber ?? ''}`} open={detailVisible} onClose={() => setDetailVisible(false)} width={560}>
        {detail && (
          <>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="Status"><Tag color={statusColorMap[detail.status]}>{detail.status}</Tag></Descriptions.Item>
              <Descriptions.Item label="Planned Quantity">{detail.plannedQuantity}</Descriptions.Item>
              <Descriptions.Item label="Produced Quantity">{detail.completedQuantity ?? detail.producedQuantity ?? 0}</Descriptions.Item>
              <Descriptions.Item label="Scrap Quantity">{detail.scrappedQuantity ?? detail.scrapQuantity ?? 0}</Descriptions.Item>
            </Descriptions>
            <Divider />
            <Typography.Text strong>Material Requirements</Typography.Text>
            <Table
              size="small" style={{ marginTop: 8 }}
              dataSource={requirements}
              rowKey={(r: any) => r.id ?? r.itemId}
              pagination={false}
              columns={[
                { title: 'Item', dataIndex: 'itemName', key: 'item' },
                { title: 'Required', dataIndex: 'requiredQuantity', key: 'req' },
                { title: 'Issued', dataIndex: 'issuedQuantity', key: 'issued' },
              ]}
            />
          </>
        )}
      </Drawer>
    </div>
  </TabKeepAlive>
  );
};

export default ProductionOrders;
