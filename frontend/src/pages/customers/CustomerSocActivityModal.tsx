import { useEffect, useState } from 'react';
import { Alert, App, Button, Modal, Space, Table, Tag, Typography, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import type { SocActivityQuantity, SocActivityTotals } from './safetyStockBufferUtils';

export interface SocActivityTarget {
  orderId: string;
  itemId: string;
  socNumber: string;
  itemCode: string;
  itemName: string;
  customer: string;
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
type HistoryColumn = {
  title: string;
  dataIndex: 'date' | 'postedDate' | 'reference' | 'batch' | 'activity' | 'gatePass';
  width: number;
};

function historyCell(row: ActivityRow, key: HistoryColumn['dataIndex']): string {
  const value = row[key] || '—';
  return key === 'activity' && row.excluded ? value + ' (excluded)' : value;
}

const excludedNote = 'Rows marked (excluded) are shown for reference and do not count toward the total.';

export default function CustomerSocActivityModal({
  target, onClose,
}: {
  target: SocActivityTarget | null;
  onClose: () => void;
}) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [exporting, setExporting] = useState<'excel' | 'pdf'>();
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
  const title = isPacking ? 'Packed Quantity Details' : 'Dispatched Quantity Details';
  const historyColumns: HistoryColumn[] = isPacking ? [
    { title: 'Activity Date', dataIndex: 'date', width: 115 },
    { title: 'Posted Date (PKT)', dataIndex: 'postedDate', width: 155 },
    { title: 'PE #', dataIndex: 'reference', width: 160 },
    { title: 'Batch #', dataIndex: 'batch', width: 145 },
    { title: 'Activity Type', dataIndex: 'activity', width: 220 },
  ] : [
    { title: 'Date', dataIndex: 'date', width: 125 },
    { title: 'Gate Pass #', dataIndex: 'gatePass', width: 155 },
    { title: 'Delivery #', dataIndex: 'reference', width: 165 },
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
    ...historyColumns.map((column) => ({
      ...column,
      render: (_: unknown, row: ActivityRow) => {
        const value = historyCell(row, column.dataIndex);
        return column.dataIndex === 'activity' && row.excluded ? <Tag color="warning">{value}</Tag> : value;
      },
    })),
    ...quantityColumns.map(({ key, title }) => ({
      title, dataIndex: key, width: 95, align: 'right' as const, render: (qty: number) => number.format(qty),
    })),
  ];
  const total = detail && (isPacking ? detail.packed : detail.dispatched);
  const rows = (isPacking ? detail?.packingRows : detail?.dispatchRows) ?? [];

  const download = async (format: 'excel' | 'pdf') => {
    if (!target || !total || exporting) return;
    setExporting(format);
    try {
      const report = {
        title, customer: target.customer, socNumber: target.socNumber, itemCode: target.itemCode, itemName: target.itemName,
        headers: [...historyColumns.map((column) => column.title), ...quantityColumns.map((column) => column.title)],
        rows: rows.map((row) => [
          ...historyColumns.map((column) => historyCell(row, column.dataIndex)),
          ...quantityColumns.map(({ key }) => row[key]),
        ]),
        totals: quantityColumns.map(({ key }) => total[key]),
        note: rows.some((row) => row.excluded) ? excludedNote : undefined,
      };
      const { exportActivityExcel, exportActivityPdf } = await import('./customerSocActivityExport');
      if (format === 'excel') exportActivityExcel(report);
      else await exportActivityPdf(report);
    } catch {
      message.error('Could not download the activity report.');
    } finally {
      setExporting(undefined);
    }
  };

  // The Layer 3 draggable wrapper pins its stacking level at 1060.
  const zIndex = Math.max(1070, token.zIndexPopupBase + 70);
  return (
    <Modal open={Boolean(target)} onCancel={onClose} footer={null} width={isPacking ? 1100 : 820}
      zIndex={zIndex} maskClosable={false}
      title={(
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: token.marginXS }}>
          <span>{title}</span>
          <Space size={token.marginXS}>
            <Button size="small" icon={<FileExcelOutlined />} disabled={!total || Boolean(exporting)}
              loading={exporting === 'excel'} onClick={() => void download('excel')}>Excel</Button>
            <Button size="small" icon={<FilePdfOutlined />} disabled={!total || Boolean(exporting)}
              loading={exporting === 'pdf'} onClick={() => void download('pdf')}>PDF</Button>
          </Space>
        </div>
      )}>
      {target && (
        <Typography.Text type="secondary" style={{ display: 'block', marginBottom: token.marginSM }}>
          {target.customer} · {target.socNumber} · {target.itemCode}
        </Typography.Text>
      )}
      {current?.error ? (
        <Alert type="error" showIcon message="Could not load the SOC item activity. Close and reopen to retry." />
      ) : (
        <Table<ActivityRow> rowKey="id" columns={columns}
          dataSource={rows}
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
