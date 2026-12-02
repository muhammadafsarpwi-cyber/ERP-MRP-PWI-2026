import React, { useCallback, useEffect, useState } from 'react';
import { Button, Modal, Table, Tag, Tooltip, Typography } from 'antd';
import { CheckCircleOutlined, ReloadOutlined, WarningOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../../services/api';

interface DriftRow {
  itemId: string;
  itemCode: string | null;
  itemName: string | null;
  warehouseId: string;
  warehouseName: string | null;
  ledgerQty: number;
  onHand: number;
  difference: number;
}

interface ReconciliationResult {
  checkedAt: string;
  pairs: number;
  inSync: number;
  driftCount: number;
  drifted: DriftRow[];
}

const fmt = (n: number) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 4 });

/**
 * Stock vs Ledger reconciliation check for Store Stock Balance: compares the
 * net of the Store Item Ledger with the stock balance for every item in the
 * selected store (or all stores in scope) and lists any difference.
 */
const StockLedgerReconciliationBadge: React.FC<{ storeId?: string; refreshKey?: unknown }> = ({ storeId, refreshKey }) => {
  const [result, setResult] = useState<ReconciliationResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const res = await apiService.get<any>('/store/stock-reconciliation', storeId ? { storeId } : {});
      setResult((res?.data && typeof res.data.pairs === 'number' ? res.data : res) as ReconciliationResult);
    } catch {
      setFailed(true);
      setResult(null);
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const columns: ColumnsType<DriftRow> = [
    {
      title: 'Item',
      key: 'item',
      render: (_, r) => (
        <div>
          <Typography.Text strong>{r.itemCode || r.itemId}</Typography.Text>
          {r.itemName && (
            <div>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{r.itemName}</Typography.Text>
            </div>
          )}
        </div>
      ),
    },
    { title: 'Warehouse', dataIndex: 'warehouseName', key: 'warehouseName', render: (v) => v || '-' },
    { title: 'Ledger Quantity', dataIndex: 'ledgerQty', key: 'ledgerQty', align: 'right', render: fmt },
    { title: 'Stock Balance', dataIndex: 'onHand', key: 'onHand', align: 'right', render: fmt },
    {
      title: 'Difference',
      dataIndex: 'difference',
      key: 'difference',
      align: 'right',
      render: (v: number) => <Typography.Text type="danger">{v > 0 ? `+${fmt(v)}` : fmt(v)}</Typography.Text>,
    },
  ];

  if (failed) {
    return (
      <Tooltip title="The reconciliation check could not be loaded.">
        <Tag icon={<WarningOutlined />} color="default" style={{ cursor: 'pointer' }} onClick={() => void load()}>
          Stock vs Ledger: Unavailable
        </Tag>
      </Tooltip>
    );
  }

  const inSync = result && result.driftCount === 0;
  return (
    <>
      <Tooltip
        title={
          result
            ? `${result.inSync} of ${result.pairs} item balances match the Store Item Ledger. Last checked ${new Date(result.checkedAt).toLocaleTimeString()}.`
            : 'Checking stock balance against the Store Item Ledger'
        }
      >
        <Tag
          icon={inSync ? <CheckCircleOutlined /> : <WarningOutlined />}
          color={!result ? 'processing' : inSync ? 'success' : 'error'}
          style={{ cursor: result && !inSync ? 'pointer' : 'default', marginInlineEnd: 0 }}
          onClick={() => result && !inSync && setOpen(true)}
        >
          {!result
            ? 'Stock vs Ledger: Checking...'
            : inSync
              ? 'Stock vs Ledger: In Sync'
              : `Stock vs Ledger: ${result.driftCount} ${result.driftCount === 1 ? 'Difference' : 'Differences'}`}
        </Tag>
      </Tooltip>
      <Button size="small" type="text" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()} aria-label="Re-run reconciliation" />
      <Modal
        open={open}
        title="Stock vs Ledger Reconciliation"
        onCancel={() => setOpen(false)}
        footer={<Button onClick={() => setOpen(false)}>Close</Button>}
        width={820}
      >
        <Typography.Paragraph type="secondary">
          These items show a stock balance that does not match the net of their Store Item Ledger movements.
          Ask an Administrator to review them before relying on the balance.
        </Typography.Paragraph>
        <Table<DriftRow>
          size="small"
          rowKey={(r) => `${r.itemId}-${r.warehouseId}`}
          columns={columns}
          dataSource={result?.drifted || []}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
        />
      </Modal>
    </>
  );
};

export default StockLedgerReconciliationBadge;
