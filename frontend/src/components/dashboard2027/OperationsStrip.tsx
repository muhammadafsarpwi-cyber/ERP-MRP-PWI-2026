import React from 'react';
import { Card, theme } from 'antd';
import type { ExecutiveKpis } from '../../services/dashboardService';
import { fmtQty } from '../dashboard/dashboardShared';

/** Dispatch, inventory, maintenance and purchasing at a glance. */
const OperationsStrip: React.FC<{ kpis: ExecutiveKpis }> = ({ kpis }) => {
  const { token } = theme.useToken();
  const { dispatch, lowStock, maintenance, purchaseOrders } = kpis;
  const stats = [
    { label: 'Dispatches', value: dispatch.shipments, detail: `To ${fmtQty(dispatch.customers)} customers` },
    { label: 'Low Stock Items', value: lowStock.items, detail: `${fmtQty(lowStock.outOfStock)} out of stock now` },
    { label: 'Open Job Cards', value: maintenance.open, detail: `${fmtQty(maintenance.closed)} closed in this period` },
    { label: 'Overdue Purchase Orders', value: purchaseOrders.overdue, detail: `Of ${fmtQty(purchaseOrders.open)} open now` },
  ];

  return (
    <div className="d27-ops">
      {stats.map((stat) => (
        <Card key={stat.label} size="small" style={{ borderRadius: token.borderRadiusLG * 2 }}>
          <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{stat.label}</div>
          <div style={{ color: token.colorTextHeading, fontSize: token.fontSizeHeading3, fontWeight: 700 }}>{fmtQty(stat.value)}</div>
          <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{stat.detail}</div>
        </Card>
      ))}
    </div>
  );
};

export default OperationsStrip;
