import React, { useEffect, useState } from 'react';
import { Alert, Spin, Table, Tag } from 'antd';
import apiService from '../../../services/api';
import { formatDecimal } from '../../../utils/numberFormat';
import { formatPoDate, sumByUnit } from './purchaseOrderRegister';

const unitOf = (line: any): string => line.uom?.code || line.uomCode || '';
const withUnit = (value: number, unit: string) => [formatDecimal(value), unit].filter(Boolean).join(' ');

const receiptStatus = (status?: string): string =>
  String(status || '—').toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Ordered against received quantity per item, and the goods receipts behind it. */
export const PoFulfillmentLedger: React.FC<{ poId: string; poCode: string }> = ({ poId, poCode }) => {
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [lines, setLines] = useState<any[]>([]);
  const [receipts, setReceipts] = useState<any[]>([]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    Promise.all([
      apiService.get<any>(`/procurement/orders/${poId}`),
      apiService.get<any>('/procurement/receipts', { poId, limit: 100 }),
    ]).then(async ([order, received]) => {
      const list: any[] = Array.isArray(received) ? received : received?.data || [];
      // The receipt list has no lines, so the quantities come from each receipt.
      const detailed = await Promise.all(list.map(async (gr) => {
        const res = await apiService.get<any>(`/procurement/receipts/${gr.id}`);
        return { ...gr, ...(res?.data || res) };
      }));
      if (!active) return;
      setLines((order?.data || order)?.lines || []);
      setReceipts(detailed);
    }).catch(() => {
      if (active) setFailed(true);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [poId]);

  if (loading) return <div className="po-ledger"><Spin size="small" /> Loading receiving history</div>;
  if (failed) return <Alert type="error" showIcon message={`Receiving history of ${poCode} could not be loaded.`} />;

  const unitByItem = new Map(lines.map((line) => [line.itemId || line.item?.id, unitOf(line)]));
  return (
    <div className="po-ledger">
      <h4>Items ordered and received</h4>
      <Table
        size="small"
        rowKey={(line: any) => line.id}
        dataSource={lines}
        pagination={false}
        locale={{ emptyText: 'No items on this order' }}
        columns={[
          { title: 'Item Code', width: 170, render: (_, l: any) => <strong>{l.item?.itemCode || l.itemCode || '—'}</strong> },
          { title: 'Item', render: (_, l: any) => l.item?.name || l.itemName || '—' },
          { title: 'Ordered', align: 'right', width: 150, render: (_, l: any) => withUnit(Number(l.quantity) || 0, unitOf(l)) },
          { title: 'Received', align: 'right', width: 150, render: (_, l: any) => withUnit(Number(l.receivedQuantity) || 0, unitOf(l)) },
          {
            title: 'Remaining', align: 'right', width: 150,
            render: (_, l: any) => <strong>{withUnit(Math.max(0, (Number(l.quantity) || 0) - (Number(l.receivedQuantity) || 0)), unitOf(l))}</strong>,
          },
        ]}
      />
      {receipts.length > 0 && <>
        <h4>Goods receipts · {receipts.length}</h4>
        <Table
          size="small"
          rowKey={(gr: any) => gr.id}
          dataSource={receipts}
          pagination={false}
          columns={[
            { title: 'Receipt', width: 170, render: (_, gr: any) => <strong>{gr.receiptCode}</strong> },
            { title: 'GRN Number', width: 150, render: (_, gr: any) => gr.grnNumber || '—' },
            { title: 'Date', width: 130, render: (_, gr: any) => formatPoDate(gr.receiptDate) },
            { title: 'Warehouse', render: (_, gr: any) => gr.warehouse?.name || gr.warehouseName || '—' },
            { title: 'Status', width: 130, render: (_, gr: any) => <Tag>{receiptStatus(gr.status)}</Tag> },
            {
              title: 'Received', align: 'right', width: 200,
              render: (_, gr: any) => <strong>{
                sumByUnit(
                  (gr.lines || gr.items || []) as any[],
                  (l) => unitOf(l) || unitByItem.get(l.itemId || l.item?.id) || '',
                  (l) => Number(l.quantityReceived ?? l.receivedQuantity ?? l.quantity) || 0,
                ).map((q) => withUnit(q.quantity, q.unit)).join(' · ') || '—'
              }</strong>,
            },
          ]}
        />
      </>}
    </div>
  );
};

export default PoFulfillmentLedger;
