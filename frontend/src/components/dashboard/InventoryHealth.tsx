import React from 'react';
import { Button } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import { EmptyState, SectionCard, SkeletonRows } from './dashboardShared';
import { fmtFigure, fmtInt, pktShort } from './dashboardHomeUi';
import { PriorityTierBadge, PriorityTierFilter, PRIORITY_TIER_OPTIONS, toPriorityTier, type PriorityTier } from '../shared/PriorityTier';
import { joinQuantities } from '../../utils/quantityUnits';
import type { InventorySummary } from '../../services/dashboardService';

interface InventoryHealthProps {
  inventory: InventorySummary | null;
  loading: boolean;
  nav: (path: string) => void;
}

const LOW_STOCK_ROWS = 5;
const tierRank = (tier?: string | null): number => PRIORITY_TIER_OPTIONS.findIndex((o) => o.value === toPriorityTier(tier));

/** Items at or below minimum stock: most critical tier first, then the emptiest. */
const LowStockList: React.FC<{ items: InventorySummary['lowStockItems'] }> = ({ items }) => {
  const [tier, setTier] = React.useState<PriorityTier | undefined>();
  const [showAll, setShowAll] = React.useState(false);
  const cover = (i: InventorySummary['lowStockItems'][number]) => (i.minimumStockLevel > 0 ? i.onHand / i.minimumStockLevel : 1);
  const rows = items
    .filter((i) => !tier || toPriorityTier(i.priorityTier) === tier)
    .sort((a, b) => tierRank(a.priorityTier) - tierRank(b.priorityTier) || cover(a) - cover(b));
  const visible = showAll ? rows : rows.slice(0, LOW_STOCK_ROWS);

  return (
    <>
      <h3 className="dh-label dh-label--section">Low stock</h3>
      <PriorityTierFilter value={tier} onChange={setTier} />
      {rows.length === 0 ? (
        <p className="dh-muted">No low-stock items in this tier</p>
      ) : (
        <ul className="dh-rows dh-rows--scroll">
          {visible.map((i) => {
            const critical = toPriorityTier(i.priorityTier) === 'HIGH_CRITICAL';
            return (
              <li key={i.itemId} className={critical ? 'dh-row dh-row--critical' : 'dh-row'}>
                <span className="dh-row__main">
                  <strong title={i.name}>{i.name || i.itemCode}</strong>
                  <span className="dh-muted">{i.itemCode}</span>
                </span>
                <PriorityTierBadge tier={i.priorityTier} />
                <span className="dh-row__side">
                  <strong className={critical || i.onHand <= 0 ? 'dh-error' : undefined}>{fmtFigure(i.onHand)} {i.uom ?? ''}</strong>
                  <span className="dh-muted">of {fmtFigure(i.minimumStockLevel)} minimum</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > LOW_STOCK_ROWS && (
        <button type="button" className="dh-text-btn" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show all ${fmtInt(rows.length)}`}
        </button>
      )}
    </>
  );
};

/** On-hand stock per warehouse, each unit on its own, plus the latest movements. */
const InventoryHealth: React.FC<InventoryHealthProps> = ({ inventory, loading, nav }) => {
  const warehouses = inventory?.warehouses ?? [];
  const lowCount = inventory?.lowStockItems.length ?? 0;
  const criticalCount = inventory?.lowStockItems.filter((i) => toPriorityTier(i.priorityTier) === 'HIGH_CRITICAL').length ?? 0;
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
          {lowCount > 0 && (
            <>
              <p className="dh-notice dh-error">
                {fmtInt(lowCount)} {lowCount === 1 ? 'item' : 'items'} at or below minimum stock
                {criticalCount > 0 && ` · ${fmtInt(criticalCount)} High-Priority Critical`}
              </p>
              <LowStockList items={inventory?.lowStockItems ?? []} />
              <h3 className="dh-label dh-label--section">Warehouses</h3>
            </>
          )}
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
