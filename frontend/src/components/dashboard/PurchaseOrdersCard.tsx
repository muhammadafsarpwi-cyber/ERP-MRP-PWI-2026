import React from 'react';
import { Button, Table, Tag, Tooltip, Typography, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ExclamationCircleFilled, RightOutlined, ShoppingCartOutlined } from '@ant-design/icons';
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
      <SectionCard icon={<ShoppingCartOutlined />} title="Purchase Orders" subtitle="Loading">
        <SkeletonRows rows={5} />
      </SectionCard>
    );
  }

  const columns: ColumnsType<PoRow> = [
    {
      title: 'PO #',
      dataIndex: 'poCode',
      key: 'poCode',
      width: 130,
      render: (code: string, r) => (
        <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.25 }}>
          <Typography.Text strong style={{ fontSize: token.fontSizeSM }}>{code || '—'}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM - 1 }}>{statusLabel(r.status)}</Typography.Text>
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
      width: 82,
      render: (d: string | null) => <span style={{ fontSize: token.fontSizeSM }}>{d ? toShortDate(d) : '—'}</span>,
    },
    {
      title: 'Expected Delivery',
      dataIndex: 'expectedDeliveryDate',
      key: 'expectedDeliveryDate',
      width: 132,
      render: (d: string | null, r) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: token.marginXXS, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: token.fontSizeSM,
              color: r.isOverdue ? token.colorError : undefined,
              fontWeight: r.isOverdue ? 600 : undefined,
            }}
          >
            {d ? toShortDate(d) : 'Not set'}
          </span>
          {r.isOverdue && (
            <Tag color="error" icon={<ExclamationCircleFilled />} style={{ marginInlineEnd: 0, fontWeight: 600 }}>
              Overdue
            </Tag>
          )}
        </div>
      ),
    },
  ];

  return (
    <SectionCard
      icon={<ShoppingCartOutlined />}
      title="Purchase Orders"
      subtitle={subtitle}
      extra={
        <Button size="small" type="link" className="erp-link-btn" onClick={onViewAll}>
          View <RightOutlined />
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
          scroll={{ y: 320 }}
          onRow={(r) => ({
            style: r.isOverdue ? { background: token.colorErrorBg } : undefined,
          })}
        />
      ) : (
        <EmptyState
          icon={<ShoppingCartOutlined />}
          title="No open purchase orders"
          desc="Open purchase orders for the selected division will appear here"
        />
      )}
    </SectionCard>
  );
};

export default PurchaseOrdersCard;
