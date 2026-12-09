import { useEffect, useState } from 'react';
import { Alert, Modal, Table, Tag, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import type { SocActivityQuantity, SocActivityTotals } from './safetyStockBufferUtils';

export interface SocActivityTarget {
  orderId: string;
  itemId: string;
  socNumber: string;
  itemCode: string;
  kind: 'packed' | 'dispatched';
}

interface ActivityRow extends SocActivityQuantity {
  id: string;
  date: string;
  reference: string;
  postedDate?: string;
  batch?: string;
  activity?: string;
  excluded?: boolean;
  gatePass?: string;
}

interface ActivityDetail extends SocActivityTotals {
  packingRows: ActivityRow[];
  dispatchRows: ActivityRow[];
}

const number = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });
const displayDate = (value?: string) => value || '—';

export default function CustomerSocActivityModal({
  target, onClose,
}: {
  target: SocActivityTarget | null;
  onClose: () => void;
}) {
  const { token } = theme.useToken();
  const [result, setResult] = useState<{ target: SocActivityTarget; data?: ActivityDetail; error?: boolean }>();

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    setResult(undefined);
    const path = '/sales/analytics/customer-analytics/soc-activity/' + target.orderId + '/' + target.itemId;
    apiService.get<{ data: ActivityDetail }>(path, undefined, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResult({ target, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ target, error: true });
      });
    return () => controller.abort();
  }, [target]);

  const current = result?.target === target ? result : undefined;
  const detail = current?.data;
  const isPacking = target?.kind === 'packed';
  const historyColumns: ColumnsType<ActivityRow> = isPacking ? [
    { title: 'Activity Date', dataIndex: 'date', width: 115, render: displayDate },
    { title: 'Posted Date (PKT)', dataIndex: 'postedDate', width: 155, render: displayDate },
    { title: 'PE #', dataIndex: 'reference', width: 160, render: displayDate },
    { title: 'Batch #', dataIndex: 'batch', width: 145, render: displayDate },
    { title: 'Activity Type', dataIndex: 'activity', width: 200, render: (value: string, row) =>
      row.excluded ? <Tag color="warning">{value} (excluded)</Tag> : value },
  ] : [
    { title: 'Date', dataIndex: 'date', width: 125, render: displayDate },
    { title: 'Gate Pass #', dataIndex: 'gatePass', width: 155, render: displayDate },
    { title: 'Delivery #', dataIndex: 'reference', width: 165, render: displayDate },
  ];
  const quantityColumns: Array<{ key: keyof SocActivityQuantity; title: string }> = [
    { key: 'cartons' as const, title: 'CTN' },
    { key: 'pcs' as const, title: 'PCS' },
    { key: 'grs' as const, title: 'GRS' },
  ];
  if (detail && !['CTN', 'PCS', 'GRS'].includes(detail.uom)) {
    // The order unit is also shown when the item is sold by length, weight, or another unit.
    quantityColumns.push({ key: 'qty', title: detail.uom });
  }
  const columns: ColumnsType<ActivityRow> = [
    ...historyColumns,
    ...quantityColumns.map(({ key, title }) => ({
      title, dataIndex: key, width: 95, align: 'right' as const, render: (qty: number) => number.format(qty),
    })),
  ];
  const total = detail && (isPacking ? detail.packed : detail.dispatched);

  return (
    <Modal open={Boolean(target)} onCancel={onClose} footer={null} width={isPacking ? 1100 : 820}
      title={isPacking ? 'Packed Quantity Details' : 'Dispatched Quantity Details'}>
      {target && (
        <Typography.Text type="secondary" style={{ display: 'block', marginBottom: token.marginSM }}>
          {target.socNumber} · {target.itemCode}
        </Typography.Text>
      )}
      {current?.error ? (
        <Alert type="error" showIcon message="Could not load the SOC item activity. Close and reopen to retry." />
      ) : (
        <Table<ActivityRow> rowKey="id" columns={columns}
          dataSource={detail && (isPacking ? detail.packingRows : detail.dispatchRows) || []}
          loading={Boolean(target && !current)} size="small"
          locale={{ emptyText: isPacking ? 'No packing activity for this SOC item.' : 'No verified dispatch lines for this SOC item.' }}
          scroll={{ x: columns.reduce((width, column) => width + Number(column.width || 0), 0) }}
          pagination={{ pageSize: 15, hideOnSinglePage: true }}
          summary={() => total && (
            <Table.Summary.Row style={{ background: token.colorFillAlter }}>
              <Table.Summary.Cell index={0} colSpan={historyColumns.length}><strong>Total</strong></Table.Summary.Cell>
              {quantityColumns.map(({ key }, index) => (
                <Table.Summary.Cell key={key} index={historyColumns.length + index} align="right">
                  <strong>{number.format(total[key])}</strong>
                </Table.Summary.Cell>
              ))}
            </Table.Summary.Row>
          )}
        />
      )}
    </Modal>
  );
}
