import React from 'react';
import { Button, Table, Tooltip, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { RightOutlined } from '@ant-design/icons';
import { EmptyState, SectionCard, SkeletonRows, toShortDate } from './dashboardShared';
import type { PurchaseOrderSummary } from '../../services/dashboardService';

type PoRow = PurchaseOrderSummary['recentOrders'][number];

interface PurchaseOrdersCardProps {
  data: PurchaseOrderSummary | null;
  loading: boolean;
  onViewAll: () => void;
}

/** Readable status text: `PARTIALLY_RECEIVED` → `Partially Received`. */
const statusLabel = (status: string): string =>
  String(status || '')
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

/**
 * Main Dashboard → Purchase Orders: open POs for the selected Division with
 * supplier, PO date, expected delivery date and an Overdue badge once the
 * expected delivery date has passed.
 */
const PurchaseOrdersCard: React.FC<PurchaseOrdersCardProps> = ({ data, loading, onViewAll }) => {
  const { token } = theme.useToken();
  const rows = data?.recentOrders ?? [];
  const overdueCount = rows.filter((r) => r.isOverdue).length;
  const subtitle = `${rows.length} open${overdueCount > 0 ? ` · ${overdueCount} overdue` : ''}`;

  if (loading && rows.length === 0) {
    return (
      <SectionCard title="Purchase Orders">
        <SkeletonRows rows={5} />
      </SectionCard>
    );
  }

  const columns: ColumnsType<PoRow> = [
    {
      title: 'PO #',
      dataIndex: 'poCode',
      key: 'poCode',
      width: 176,
      render: (code: string, r) => (
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.25 }}>
          <Typography.Text strong style={{ fontSize: token.fontSizeSM }}>{code || '—'}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>{statusLabel(r.status)}</Typography.Text>
        </div>
      ),
    },
    {
      title: 'Supplier Name',
      dataIndex: 'supplierName',
      key: 'supplierName',
      ellipsis: { showTitle: false },
      render: (name: string) => (
        <Tooltip title={name || undefined}>
          <span style={{ fontSize: token.fontSizeSM }}>{name || '—'}</span>
        </Tooltip>
      ),
    },
    {
      title: 'PO Date',
      dataIndex: 'orderDate',
      key: 'orderDate',
      width: 112,
      render: (d: string | null) => <span style={{ fontSize: token.fontSizeSM }}>{d ? toShortDate(d) : '—'}</span>,
    },
    {
      title: 'Expected Delivery',
      dataIndex: 'expectedDeliveryDate',
      key: 'expectedDeliveryDate',
      width: 184,
      render: (d: string | null, r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: token.marginXXS, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: token.fontSizeSM,
              color: r.isOverdue ? token.colorErrorText : undefined,
              fontWeight: r.isOverdue ? 600 : undefined,
            }}
          >
            {d ? toShortDate(d) : 'Not set'}
          </span>
          {r.isOverdue && (
            <span style={{ fontSize: token.fontSizeSM, color: token.colorErrorText }}>Overdue</span>
          )}
        </div>
      ),
    },
  ];

  return (
    <SectionCard
      className="dh-flush"
      title="Purchase Orders"
      subtitle={subtitle}
      extra={
        <Button size="small" type="link" className="dh-link" onClick={onViewAll}>
          View All <RightOutlined />
        </Button>
      }
    >
      {rows.length > 0 ? (
        <Table<PoRow>
          size="small"
          rowKey="id"
          columns={columns}
          dataSource={rows}
          pagination={false}
          scroll={{ x: 640, y: 320 }}
        />
      ) : (
        <EmptyState
          title="No open purchase orders"
          desc="Open purchase orders for the selected division will appear here"
        />
      )}
    </SectionCard>
  );
};

export default PurchaseOrdersCard;
