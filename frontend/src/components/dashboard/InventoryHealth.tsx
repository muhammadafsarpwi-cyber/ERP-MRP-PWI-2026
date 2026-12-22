import React from 'react';
import { Button } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { EmptyState, SectionCard, SkeletonRows } from './dashboardShared';
import { fmtFigure, fmtInt, pktShort } from './dashboardHomeUi';
import { joinQuantities } from '../../utils/quantityUnits';
import type { InventorySummary } from '../../services/dashboardService';

interface InventoryHealthProps {
  inventory: InventorySummary | null;
  loading: boolean;
  nav: (path: string) => void;
}

/** On-hand stock per warehouse, each unit on its own, plus the latest movements. */
const InventoryHealth: React.FC<InventoryHealthProps> = ({ inventory, loading, nav }) => {
  const warehouses = inventory?.warehouses ?? [];
  const lowCount = inventory?.lowStockItems.length ?? 0;
  const movements = inventory?.recentTransactions.slice(0, 5) ?? [];

  return (
    <SectionCard
      title="Inventory"
      subtitle={inventory ? `${warehouses.length} ${warehouses.length === 1 ? 'warehouse' : 'warehouses'}` : undefined}
      extra={<Button size="small" type="link" className="dh-link" onClick={() => nav('/inventory')}>View All <RightOutlined /></Button>}
    >
      {loading && !inventory ? (
        <SkeletonRows rows={6} />
      ) : warehouses.length === 0 && movements.length === 0 ? (
        <EmptyState title="No warehouse stock for this selection" />
      ) : (
        <>
          {lowCount > 0 && <p className="dh-notice dh-error">{fmtInt(lowCount)} {lowCount === 1 ? 'item' : 'items'} at or below minimum stock</p>}
          <ul className="dh-rows">
            {warehouses.map((wh) => (
              <li key={wh.warehouseId} className="dh-row">
                <span className="dh-row__main">
                  <strong title={wh.warehouseName}>{wh.warehouseName || wh.warehouseCode}</strong>
                  <span className="dh-muted">{wh.warehouseCode} · {fmtInt(wh.totalItems)} items</span>
                </span>
                {wh.onHandByUnit && (
                  <span className="dh-row__side" title="On hand">
                    {wh.onHandByUnit.length > 0 ? joinQuantities(wh.onHandByUnit) : 'No stock'}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {movements.length > 0 && (
            <>
              <h3 className="dh-label dh-label--section">Latest movements</h3>
              <ul className="dh-rows">
                {movements.map((tx) => (
                  <li key={tx.id} className="dh-row">
                    <span className="dh-row__main">
                      <strong title={tx.itemName}>{tx.itemCode}</strong>
                      <span className="dh-muted">{pktShort(tx.createdAt)}</span>
                    </span>
                    <span className="dh-row__side">{tx.direction === 'IN' ? '+' : '−'}{fmtFigure(tx.quantity)} {tx.uom ?? ''}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </SectionCard>
  );
};

export default InventoryHealth;
