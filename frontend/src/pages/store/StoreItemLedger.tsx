import React, { useState, useEffect, useCallback, useMemo } from 'react';
import dayjs from 'dayjs';
import { Card, Table, Tag, Empty } from 'antd';
import { DatabaseOutlined, ShopOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import { isStoreScopedItem } from '../../utils/storeItemScope';
import { usePermission } from '../../hooks/usePermission';
import PageHeader from '../../components/shared/PageHeader';
import StoreExportButtons from './components/StoreExportButtons';
import StoreFilterBar, { resolveStoreDateRange, type StoreDatePreset } from './components/StoreFilterBar';
import type { Dayjs } from 'dayjs';

interface Store {
  id: string;
  storeCode: string;
  storeName: string;
  warehouseId: string;
}

interface LedgerEntry {
  id: string;
  createdAt: string;
  transactionType: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  materialRoleUsage?: string;
  quantity: number;
  uomCode: string;
  direction: string;
  referenceType: string;
  referenceNumber: string;
  notes: string;
}

const TXN_COLORS: Record<string, string> = {
  OPENING: 'blue',
  TRANSFER_IN: 'green',
  TRANSFER_OUT: 'orange',
  ADJUSTMENT_IN: 'green',
  ADJUSTMENT_OUT: 'red',
  GOODS_RECEIPT: 'green',
  RECEIPT: 'green',
  RETURN_OUT: 'orange',
  MATERIAL_ISSUE: 'red',
  MATERIAL_RETURN: 'green',
  PRODUCTION_ISSUE: 'red',
  PRODUCTION_RECEIPT: 'green',
};

const StoreItemLedger: React.FC = () => {
  const { can } = usePermission();
  const [stores, setStores] = useState<Store[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string | undefined>();
  const [ledgerData, setLedgerData] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [storesLoading, setStoresLoading] = useState(true);
  const [datePreset, setDatePreset] = useState<StoreDatePreset>('THIS_MONTH');
  const [customRange, setCustomRange] = useState<[Dayjs, Dayjs] | null>(null);
  const dateRange = useMemo(() => resolveStoreDateRange(datePreset, customRange), [datePreset, customRange]);

  useEffect(() => {
    loadStores();
  }, []);

  const loadStores = async () => {
    try {
      const response = await apiService.get<Store[]>('/store/stores');
      setStores(response);
    } catch {
      console.error('Failed to load stores');
    } finally {
      setStoresLoading(false);
    }
  };

  const loadLedger = useCallback(async (storeId: string) => {
    setLoading(true);
    try {
      const store = stores.find(s => s.id === storeId);
      if (!store?.warehouseId) {
        setLedgerData([]);
        return;
      }
      // Store Item Ledger: Store Items only, filtered by the movement's document date.
      const params: Record<string, string | number> = {
        warehouseId: store.warehouseId,
        storeItemsOnly: 'true',
        limit: 5000,
      };
      if (dateRange && dateRange[0] && dateRange[1]) {
        params.dateFrom = dateRange[0].startOf('day').toISOString();
        params.dateTo = dateRange[1].endOf('day').toISOString();
      }
      const response = await apiService.get<any>('/inventory/reports/ledger', params);
      const rows: any[] = (Array.isArray(response) ? response : response?.data || []).filter((e: any) =>
        isStoreScopedItem(e.item),
      );
      const entries: LedgerEntry[] = rows.map((e: any) => {
        const isRaw = (e.item?.itemType || e.item?.item_type || '').toUpperCase().includes('RAW');
        return {
          id: e.id,
          // H3: the ledger date is the document's own date (Issue / Return / Receipt date).
          createdAt: e.transactionDate || e.transaction_date || e.createdAt || e.created_at,
          transactionType: e.transactionType || e.transaction_type,
          itemId: e.itemId || e.item_id,
          itemCode: e.item?.itemCode || e.item?.item_code || '',
          itemName: e.item?.name || '',
          materialRoleUsage: e.item?.materialRoleUsage || e.item?.material_role_usage || (isRaw ? 'Process Component Materials' : ''),
          quantity: Number(e.quantity || 0),
          uomCode: e.uom?.code || '',
          direction: e.direction,
          referenceType: e.referenceType || e.reference_type || '',
          referenceNumber: e.referenceNumber || e.reference_number || '',
          notes: e.notes || '',
        };
      });
      setLedgerData(entries);
    } catch {
      console.error('Failed to load ledger');
      setLedgerData([]);
    } finally {
      setLoading(false);
    }
  }, [stores, dateRange]);

  useEffect(() => {
    if (selectedStoreId) {
      loadLedger(selectedStoreId);
    }
  }, [selectedStoreId, loadLedger]);

  const columns: ColumnsType<LedgerEntry> = [
    {
      title: 'Document Date',
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 160,
      render: (v: string) => v ? new Date(v).toLocaleDateString() : '-',
      sorter: (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      defaultSortOrder: 'descend',
    },
    {
      title: 'Transaction Type',
      dataIndex: 'transactionType',
      key: 'transactionType',
      width: 160,
      render: (v: string) => <Tag color={TXN_COLORS[v] || 'default'}>{v}</Tag>,
    },
    { title: 'Item Code', dataIndex: 'itemCode', key: 'itemCode', width: 120 },
    { title: 'Item Name', dataIndex: 'itemName', key: 'itemName', width: 200 },
    {
      title: 'Material Role / Usage',
      dataIndex: 'materialRoleUsage',
      key: 'materialRoleUsage',
      width: 170,
      render: (v: string) => (v ? <Tag color="cyan" style={{ fontWeight: 600 }}>{v}</Tag> : <span style={{ color: '#999' }}>—</span>),
    },
    { title: 'Qty', dataIndex: 'quantity', key: 'quantity', width: 100, align: 'right' },
    { title: 'UOM', dataIndex: 'uomCode', key: 'uomCode', width: 80 },
    {
      title: 'Direction',
      dataIndex: 'direction',
      key: 'direction',
      width: 80,
      render: (v: string) => <Tag color={v === 'IN' ? 'green' : 'red'}>{v}</Tag>,
    },
    { title: 'Ref Type', dataIndex: 'referenceType', key: 'referenceType', width: 120 },
    { title: 'Ref Number', dataIndex: 'referenceNumber', key: 'referenceNumber', width: 140 },
    { title: 'Notes', dataIndex: 'notes', key: 'notes', width: 200, ellipsis: true },
  ];

  return (
    <div>
      <PageHeader
        icon={<DatabaseOutlined />}
        title="Store Item Ledger"
        extra={
          <StoreExportButtons<LedgerEntry>
            disabled={ledgerData.length === 0}
            getSpec={() => {
              const store = stores.find((s) => s.id === selectedStoreId);
              const fmt = (d: any) => (d ? dayjs(d).format('DD-MMM-YYYY') : '');
              return {
                title: 'Store Item Ledger',
                filters: [
                  `Store: ${store?.storeName || '-'}`,
                  ...(dateRange?.[0] && dateRange?.[1] ? [`Period: ${fmt(dateRange[0])} to ${fmt(dateRange[1])}`] : []),
                ],
                rows: ledgerData,
                columns: [
                  { header: 'Document Date', value: (r) => fmt(r.createdAt) },
                  { header: 'Item Code', value: (r) => r.itemCode },
                  { header: 'Item Name', value: (r) => r.itemName },
                  { header: 'Transaction', value: (r) => String(r.transactionType || '').replace(/_/g, ' ') },
                  { header: 'Direction', value: (r) => r.direction },
                  {
                    header: 'Quantity',
                    value: (r) => Number(r.quantity || 0).toLocaleString(undefined, { maximumFractionDigits: 2 }),
                    numeric: true,
                  },
                  { header: 'UOM', value: (r) => r.uomCode },
                  { header: 'Reference', value: (r) => r.referenceNumber },
                ],
                summary: [
                  `Movements: ${ledgerData.length}`,
                  `In: ${ledgerData.filter((r) => r.direction === 'IN').length}`,
                  `Out: ${ledgerData.filter((r) => r.direction === 'OUT').length}`,
                ],
                whatsappLine: (r) =>
                  `${fmt(r.createdAt)} | ${r.itemCode} | ${r.direction === 'IN' ? '+' : '-'}${Number(r.quantity || 0)} ${r.uomCode || ''} | ${r.referenceNumber || '-'}`,
              };
            }}
          />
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
              allLabel: 'Select Store',
              options: stores.map((st) => ({ value: st.id, label: `${st.storeCode} - ${st.storeName}` })),
              value: selectedStoreId,
              loading: storesLoading,
            },
          ]}
          onApply={(values) => setSelectedStoreId(values.storeId)}
          dateRange={{
            preset: datePreset,
            custom: customRange,
            onChange: (preset, custom) => {
              setDatePreset(preset);
              setCustomRange(custom);
            },
          }}
        />

        <Card>
          {!selectedStoreId ? (
            <Empty description="Select a store to view ledger" />
          ) : (
            <Table
              columns={columns}
              dataSource={ledgerData}
              rowKey="id"
              loading={loading}
              pagination={{ pageSize: 20, showSizeChanger: true, showTotal: (t) => `${t} entries` }}
              scroll={{ x: 'max-content' }}
              size="middle"
            />
          )}
        </Card>
      </div>
    </div>
  );
};

export default StoreItemLedger;
