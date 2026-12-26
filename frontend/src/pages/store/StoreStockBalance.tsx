import { useDivisionFilter } from '../../hooks/useDivisionFilter';
import { optionsForDivision } from '../inventory/divisionOptions';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, Table, Select, Tag, Spin, Row, Col, Statistic, Button, Space, Tooltip, Input } from 'antd';
import { DatabaseOutlined, WarningOutlined, HistoryOutlined, BookOutlined, ShopOutlined, TagsOutlined } from '@ant-design/icons';
import StoreFilterBar from './components/StoreFilterBar';
import type { ColumnsType } from 'antd/es/table';
import { useNavigate } from 'react-router-dom';
import apiService from '../../services/api';
import { isStoreItemType, isStoreScopedItem } from '../../utils/storeItemScope';
import { usePermission } from '../../hooks/usePermission';
import PageHeader from '../../components/shared/PageHeader';
import StoreExportButtons from './components/StoreExportButtons';

const formatQty = (n: number) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });

import OrgStoreCascadingFilter, { OrgStoreFilterValue, OrgStoreFilterMeta } from '../../components/shared/OrgStoreCascadingFilter';
import StockItemLedgerDrawer from './components/StockItemLedgerDrawer';
import StockLedgerReconciliationBadge from './components/StockLedgerReconciliationBadge';
import StoreMaterialLifecycleModal from './components/lifecycle/StoreMaterialLifecycleModal';

interface Store {
  id: string;
  storeCode: string;
  storeName: string;
  storeType?: string;
  warehouseId: string;
  divisionId?: string;
  sectionId?: string;
  departmentId?: string;
}

interface StockItem {
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType?: string;
  materialRoleUsage?: string;
  uomCode: string;
  onHand: number;
  reserved: number;
  available: number;
  minimumStock: number;
  reorderLevel: number;
  maximumStock: number;
  shortage: number;
}

const StoreStockBalance: React.FC = () => {
  const { can } = usePermission();
  const { divisions, ready } = useDivisionFilter();
  const requestId = React.useRef(0);
  const navigate = useNavigate();
  const [stores, setStores] = useState<Store[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string | undefined>();
  const [cascadeFilter, setCascadeFilter] = useState<OrgStoreFilterValue>({});
  const [filterMeta, setFilterMeta] = useState<OrgStoreFilterMeta>({});
  const [stockData, setStockData] = useState<StockItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [storesLoading, setStoresLoading] = useState(true);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [activeItem, setActiveItem] = useState<StockItem | null>(null);
  const [lifecycleItem, setLifecycleItem] = useState<StockItem | null>(null);

  const handleOpenLedger = (record: StockItem) => {
    setActiveItem(record);
    setDrawerVisible(true);
  };

  useEffect(() => {
    loadStores();
  }, []);

  const loadStores = async () => {
    try {
      const response = await apiService.get<any[]>('/store/stores');
      const items = Array.isArray(response) ? response : (response as any)?.data || [];
      setStores(items);
      // Auto-select CCD-RM-STORE by default if available and none selected
      if (!selectedStoreId && items.length > 0) {
        const ccdStore = items.find((s: Store) => s.storeCode === 'CCD-RM-STORE') || items[0];
        if (ccdStore) {
          setSelectedStoreId(ccdStore.id);
          setCascadeFilter({
            divisionId: ccdStore.divisionId || undefined,
            sectionId: ccdStore.sectionId || undefined,
            departmentId: ccdStore.departmentId || undefined,
            storeId: ccdStore.id,
            warehouseId: ccdStore.warehouseId || undefined,
          });
        }
      }
    } catch {
      console.error('Failed to load stores');
    } finally {
      setStoresLoading(false);
    }
  };

  const loadStock = useCallback(async (whId?: string, storeId?: string) => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      let targetWhId = whId;
      if (!targetWhId && storeId) {
        const store = stores.find(s => s.id === storeId);
        targetWhId = store?.warehouseId;
      }
      // Store Stock Balance lists Item Master Store Items only (is_store_item = true).
      const url = targetWhId
        ? `/inventory/balances?warehouseId=${targetWhId}&limit=5000&storeItemsOnly=true`
        : `/inventory/balances?limit=5000&storeItemsOnly=true`;
      const response = await apiService.get<any>(url);
      const rawItems: any[] = Array.isArray(response) ? response : (response?.data || []);

      const items: StockItem[] = rawItems
        .filter((b: any) => {
          if (cascadeFilter.divisionId && !targetWhId) {
            const whDivId =
              b.warehouse?.divisionId ||
              stores.find((s) => s.warehouseId === (b.warehouseId || b.warehouse_id))?.divisionId ||
              b.item?.divisionId;
            if (whDivId !== cascadeFilter.divisionId) return false;
          }
          // Store Items only, in every store: never Raw Material, Semi Finished, WIP or Finished Good.
          return isStoreScopedItem(b.item);
        })
        .map((b: any) => {
          const onHand = Number(b.onHand || 0);
          const reserved = Number(b.reserved || 0);
          const available = onHand - reserved;
          const minimumStock = Number(b.item?.minimumStockLevel || 0);
          const reorderLevel = Number(b.item?.reorderLevel || 0);
          const maximumStock = Number(b.item?.maximumStockLevel || 0);
          const itemType = b.item?.itemType || b.item?.item_type || '';
          const isRaw = itemType.toUpperCase().includes('RAW');
          return {
            itemId: b.itemId,
            itemCode: b.item?.itemCode || '',
            itemName: b.item?.name || '',
            itemType,
            materialRoleUsage: b.item?.materialRoleUsage || b.item?.material_role_usage || (isRaw ? 'Process Component Materials' : ''),
            uomCode: b.uom?.code || '',
            onHand,
            reserved,
            available,
            minimumStock,
            reorderLevel,
            maximumStock,
            shortage: Math.max(0, minimumStock - available),
          };
        });
      if (id === requestId.current) setStockData(items);
    } catch (err) {
      console.error('Failed to load stock data:', err);
      if (id === requestId.current) setStockData([]);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [stores, cascadeFilter.divisionId]);

  useEffect(() => {
    loadStock(cascadeFilter.warehouseId, selectedStoreId);
  }, [selectedStoreId, cascadeFilter.warehouseId, loadStock]);

  const handleCascadeChange = (val: OrgStoreFilterValue, meta: OrgStoreFilterMeta) => {
    setCascadeFilter(val);
    setFilterMeta(meta);
    setSelectedStoreId(val.storeId);
    loadStock(val.warehouseId, val.storeId);
  };

  const getStockStatus = (item: StockItem): { color: string; label: string } => {
    if (item.available <= 0) return { color: 'red', label: 'OUT OF STOCK' };
    if (item.shortage > 0) return { color: 'orange', label: 'LOW STOCK' };
    if (item.reorderLevel > 0 && item.available <= item.reorderLevel) return { color: 'orange', label: 'REORDER' };
    return { color: 'green', label: 'OK' };
  };

  const columns: ColumnsType<StockItem> = [
    {
      title: 'Item Code',
      dataIndex: 'itemCode',
      key: 'itemCode',
      width: 120,
      render: (code: string, record: StockItem) => (
        <Button
          type="link"
          size="small"
          style={{ padding: 0, fontWeight: 600 }}
          onClick={() => setLifecycleItem(record)}
        >
          {code}
        </Button>
      ),
    },
    { title: 'Item Name', dataIndex: 'itemName', key: 'itemName', width: 200 },
    {
      title: 'Material Role / Usage',
      dataIndex: 'materialRoleUsage',
      key: 'materialRoleUsage',
      width: 170,
      render: (v: string) => (v ? <Tag color="cyan" style={{ fontWeight: 600 }}>{v}</Tag> : <span style={{ color: '#999' }}>—</span>),
    },
    { title: 'UOM', dataIndex: 'uomCode', key: 'uomCode', width: 80 },
    {
      title: 'On Hand',
      dataIndex: 'onHand',
      key: 'onHand',
      width: 120,
      align: 'right',
      render: (v: number, record: StockItem) => (
        <Tooltip title="Click to view stock movement ledger (Where it came from & where it went)">
          <Button
            type="link"
            size="small"
            style={{ fontWeight: 700, fontSize: 13, padding: 0, height: 'auto', textDecoration: 'underline' }}
            onClick={() => handleOpenLedger(record)}
          >
            {v.toLocaleString()}
          </Button>
        </Tooltip>
      ),
    },
    { title: 'Reserved', dataIndex: 'reserved', key: 'reserved', width: 100, align: 'right' },
    {
      title: 'Available',
      dataIndex: 'available',
      key: 'available',
      width: 120,
      align: 'right',
      render: (v: number, record: StockItem) => (
        <Tooltip title="Click to view stock movement ledger (Where it came from & where it went)">
          <Button
            type="link"
            size="small"
            style={{ fontWeight: 700, fontSize: 13, color: '#389e0d', padding: 0, height: 'auto', textDecoration: 'underline' }}
            onClick={() => handleOpenLedger(record)}
          >
            {v.toLocaleString()}
          </Button>
        </Tooltip>
      ),
    },
    { title: 'Min', dataIndex: 'minimumStock', key: 'minimumStock', width: 80, align: 'right' },
    { title: 'Reorder', dataIndex: 'reorderLevel', key: 'reorderLevel', width: 80, align: 'right' },
    { title: 'Max', dataIndex: 'maximumStock', key: 'maximumStock', width: 80, align: 'right' },
    {
      title: 'Shortage',
      dataIndex: 'shortage',
      key: 'shortage',
      width: 100,
      align: 'right',
      render: (v: number) => v > 0 ? <span style={{ color: '#ff4d4f', fontWeight: 600 }}>{v}</span> : '-',
    },
    {
      title: 'Status',
      key: 'status',
      width: 120,
      render: (_: any, record: StockItem) => {
        const s = getStockStatus(record);
        return <Tag color={s.color}>{s.label}</Tag>;
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 170,
      render: (_: any, record: StockItem) => (
        <Space size={4}>
          <Button
            type="primary"
            size="small"
            ghost
            icon={<BookOutlined />}
            onClick={() => handleOpenLedger(record)}
          >
            Stock Ledger
          </Button>
          <Button
            type="link"
            size="small"
            icon={<HistoryOutlined />}
            onClick={() => setLifecycleItem(record)}
          >
            Lifecycle
          </Button>
        </Space>
      ),
    },
  ];

  const [itemTypeFilter, setItemTypeFilter] = useState<string>('ALL');
  const [searchText, setSearchText] = useState<string>('');

  const itemTypeOptions = useMemo(() => {
    const types = Array.from(new Set(stockData.map((s) => s.itemType).filter(Boolean) as string[]))
      .filter((t) => isStoreItemType(t))
      .sort();
    return [{ value: 'ALL', label: 'All Item Types' }, ...types.map((t) => ({ value: t, label: t.replace(/_/g, ' ') }))];
  }, [stockData]);

  const filteredStockData = useMemo(() => {
    return stockData.filter((s) => {
      if (itemTypeFilter !== 'ALL' && s.itemType !== itemTypeFilter) return false;
      if (searchText.trim()) {
        const q = searchText.trim().toLowerCase();
        return s.itemCode.toLowerCase().includes(q) || s.itemName.toLowerCase().includes(q);
      }
      return true;
    });
  }, [stockData, itemTypeFilter, searchText]);

  const selectedStore = stores.find((s) => s.id === selectedStoreId);
  const totalItems = filteredStockData.length;
  const lowStockItems = filteredStockData.filter(i => i.shortage > 0).length;
  const outOfStockItems = filteredStockData.filter(i => i.available <= 0).length;

  return (
    <div>
      <PageHeader
        icon={<DatabaseOutlined />}
        title="Store Stock Balance"
        extra={
          <Space size={4} wrap>
            <StockLedgerReconciliationBadge storeId={selectedStoreId} refreshKey={stockData.length} />
            <StoreExportButtons<StockItem>
              disabled={filteredStockData.length === 0}
              getSpec={() => ({
                title: 'Store Stock Balance',
                filters: [
                  `Store: ${selectedStore?.storeName || 'All Stores'}`,
                  ...(itemTypeFilter !== 'ALL' ? [`Type: ${itemTypeFilter.replace(/_/g, ' ')}`] : []),
                  ...(searchText.trim() ? [`Search: ${searchText.trim()}`] : []),
                ],
                rows: filteredStockData,
                columns: [
                  { header: 'Item Code', value: (r) => r.itemCode },
                  { header: 'Item Name', value: (r) => r.itemName },
                  { header: 'Type', value: (r) => (r.itemType || '').replace(/_/g, ' ') },
                  { header: 'UOM', value: (r) => r.uomCode },
                  { header: 'On Hand', value: (r) => formatQty(r.onHand), numeric: true },
                  { header: 'Available', value: (r) => formatQty(r.available), numeric: true },
                  { header: 'Reorder Level', value: (r) => formatQty(r.reorderLevel), numeric: true },
                  { header: 'Shortage', value: (r) => formatQty(r.shortage), numeric: true },
                ],
                summary: [`Items: ${totalItems}`, `Low stock: ${lowStockItems}`, `Out of stock: ${outOfStockItems}`],
                whatsappLine: (r) => `${r.itemCode} - ${r.itemName}: ${formatQty(r.available)} ${r.uomCode}${r.shortage > 0 ? ` (short ${formatQty(r.shortage)})` : ''}`,
              })}
            />
          </Space>
        }
      />
      <div style={{ padding: '0 24px' }}>
        <StoreFilterBar
          loading={loading || storesLoading}
          fields={[
            {
              key: 'divisionId',
              label: 'Division',
              icon: <DatabaseOutlined />,
              allLabel: 'All Divisions',
              options: divisions.map(d => ({ value: d.id, label: d.name })),
              value: cascadeFilter.divisionId,
              clears: ['storeId'],
              loading: !ready,
            },
            {
              key: 'storeId',
              label: 'Warehouse',
              icon: <ShopOutlined />,
              allLabel: 'All Stores',
              options: draft => optionsForDivision(stores, draft.divisionId).map((s) => ({
                value: s.id,
                label: `${s.storeCode} - ${s.storeName}`,
              })),
              value: selectedStoreId,
              loading: storesLoading,
            },
            {
              key: 'itemType',
              label: 'Item Type',
              icon: <TagsOutlined />,
              allLabel: 'All Item Types',
              options: itemTypeOptions
                .filter((o) => o.value !== 'ALL')
                .map((o) => ({ value: o.value, label: o.label })),
              value: itemTypeFilter === 'ALL' ? undefined : itemTypeFilter,
            },
          ]}
          search={{
            label: 'Search',
            placeholder: 'Search item code or name...',
            value: searchText,
          }}
          onApply={(values, text) => {
            const st = stores.find((s) => s.id === values.storeId);
            setSelectedStoreId(values.storeId);
            setCascadeFilter(
              st
                ? {
                    divisionId: values.divisionId,
                    sectionId: st.sectionId || undefined,
                    departmentId: st.departmentId || undefined,
                    storeId: st.id,
                    warehouseId: st.warehouseId || undefined,
                  }
                : { divisionId: values.divisionId },
            );
            setItemTypeFilter(values.itemType || 'ALL');
            setSearchText(text);
          }}
        />

        <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
          <Col xs={24} sm={8}>
            <Card><Statistic title="Total Items" value={totalItems} prefix={<DatabaseOutlined />} /></Card>
          </Col>
          <Col xs={24} sm={8}>
            <Card><Statistic title="Low Stock" value={lowStockItems} prefix={<WarningOutlined />} valueStyle={{ color: lowStockItems > 0 ? '#faad14' : undefined }} /></Card>
          </Col>
          <Col xs={24} sm={8}>
            <Card><Statistic title="Out of Stock" value={outOfStockItems} prefix={<WarningOutlined />} valueStyle={{ color: outOfStockItems > 0 ? '#ff4d4f' : undefined }} /></Card>
          </Col>
        </Row>

        <Card>
          <Table
            columns={columns}
            dataSource={filteredStockData}
            rowKey={(r, idx) => `${r.itemId}-${idx ?? 0}`}
            loading={loading}
            pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (t) => `${t} items` }}
            scroll={{ x: 'max-content' }}
            size="middle"
          />
        </Card>

        <StockItemLedgerDrawer
          visible={drawerVisible}
          onClose={() => setDrawerVisible(false)}
          itemId={activeItem?.itemId}
          itemCode={activeItem?.itemCode}
          itemName={activeItem?.itemName}
          storeId={selectedStoreId}
          storeName={selectedStore?.storeName}
          warehouseId={cascadeFilter.warehouseId || selectedStore?.warehouseId}
          currentOnHand={activeItem?.onHand}
          currentAvailable={activeItem?.available}
          uomCode={activeItem?.uomCode}
          onDataChanged={loadStock}
        />

        <StoreMaterialLifecycleModal
          open={Boolean(lifecycleItem)}
          itemId={lifecycleItem?.itemId}
          initialItemCode={lifecycleItem?.itemCode}
          initialItemName={lifecycleItem?.itemName}
          initialStoreId={selectedStoreId}
          onClose={() => setLifecycleItem(null)}
        />
      </div>
    </div>
  );
};

export default StoreStockBalance;
