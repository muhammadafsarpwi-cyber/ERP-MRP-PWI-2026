import React, { useMemo, useState } from 'react';
import { Button, Pagination, Select, Space, theme } from 'antd';
import { EmptyState, SectionCard, SkeletonRows } from '../../components/dashboard/dashboardShared';
import { PRIORITY_TIER_OPTIONS, PriorityTierBadge, toPriorityTier, type PriorityTier } from '../../components/shared/PriorityTier';
import type { InventorySummary } from '../../services/dashboardService';

type StoreRow = InventorySummary['lowStockItems'][number];
type WarehouseRow = Pick<StoreRow, 'itemId' | 'itemCode' | 'name' | 'onHand' | 'uom' | 'priorityTier'> & { warehouseId: string };
type CardInventory = InventorySummary & { warehouseItems?: WarehouseRow[] };

const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const rank = (row: StoreRow) => PRIORITY_TIER_OPTIONS.findIndex(option => option.value === toPriorityTier(row.priorityTier));
const coverage = (row: StoreRow) => row.minimumStockLevel > 0 ? row.onHand / row.minimumStockLevel : 0;
const pageSize = 7;

function StockList({ rows, warehouses, empty }: {
  rows: (StoreRow | WarehouseRow)[];
  warehouses: Map<string, string>;
  empty: string;
}) {
  const { token } = theme.useToken();
  const [page, setPage] = useState(1);
  if (!rows.length) return <EmptyState title={empty} />;
  const current = Math.min(page, Math.ceil(rows.length / pageSize));
  return (
    <>
      <ul className="dh-rows">
        {rows.slice((current - 1) * pageSize, current * pageSize).map(row => {
          const warehouse = 'warehouseId' in row ? warehouses.get(row.warehouseId) : undefined;
          const unit = row.uom || '';
          return (
            <li className="dh-row" key={['warehouseId' in row ? row.warehouseId : 'store', row.itemId, unit].join('/')}>
              <span className="dh-row__main">
                <strong title={row.name}>{row.name || row.itemCode}</strong>
                <span className="dh-muted">{row.itemCode}{warehouse && ' / ' + warehouse}</span>
                <PriorityTierBadge tier={row.priorityTier} style={{ alignSelf: 'flex-start' }} />
              </span>
              <span className="dh-row__side">
                <strong style={{ color: row.onHand <= 0 ? token.colorErrorText : token.colorText }}>
                  {quantity.format(row.onHand)} {unit}
                </strong>
                <span className="dh-muted">
                  {'minimumStockLevel' in row ? 'Minimum ' + quantity.format(row.minimumStockLevel) + ' ' + unit : 'On hand'}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <Pagination size="small" current={current} onChange={setPage} total={rows.length}
        pageSize={pageSize} showSizeChanger={false} hideOnSinglePage showLessItems />
    </>
  );
}

export default function InventoryCards({ inventory, loading, nav, divisionId, divisionCode }: {
  divisionId?: string;
  divisionCode?: string;
  inventory: CardInventory | null;
  loading: boolean;
  nav: (path: string) => void;
}) {
  const { token } = theme.useToken();
  const [tier, setTier] = useState<PriorityTier | 'all'>('all');
  const [selected, setSelected] = useState<string>();
  React.useEffect(() => setSelected(undefined), [divisionId]);
  const warehouses = useMemo(() => new Map(inventory?.warehouses.map(w =>
    [w.warehouseId, w.warehouseName || w.warehouseCode] as const)), [inventory]);
  const defaultWarehouseId = useMemo(() => {
    const preferred = divisionCode === 'DIV-002-CCD' ? 'CCD FG Dispatch Warehouse' : 'SPI FG Dispatch Warehouse';
    const dispatch = inventory?.warehouses.filter(w => /\bFG Dispatch Warehouse$/i.test(w.warehouseName.trim()));
    return dispatch?.find(w => w.warehouseName.trim().toLowerCase() === preferred.toLowerCase())?.warehouseId
      ?? dispatch?.[0]?.warehouseId ?? 'all';
  }, [inventory, divisionCode]);
  const warehouseId = selected && (selected === 'all' || warehouses.has(selected)) ? selected : defaultWarehouseId;
  const storeRows = useMemo(() => (inventory?.lowStockItems ?? [])
    .filter(row => tier === 'all' || toPriorityTier(row.priorityTier) === tier)
    .sort((a, b) => rank(a) - rank(b) || coverage(a) - coverage(b) || a.itemCode.localeCompare(b.itemCode)), [inventory, tier]);
  const stock = useMemo(() => (inventory?.warehouseItems ?? [])
    .filter(row => warehouseId === 'all' || row.warehouseId === warehouseId)
    .sort((a, b) => a.itemCode.localeCompare(b.itemCode) || a.warehouseId.localeCompare(b.warehouseId)), [inventory, warehouseId]);
  const pending = loading && !inventory;
  return (
    <div className="dh-pair">
      <SectionCard title="Main Store"
        extra={<Button type="link" size="small" onClick={() => nav('/inventory')}>View All</Button>}>
        <Space wrap size={token.marginXS} role="group" aria-label="Store priority">
          {[{ value: 'all' as const, label: 'Main Store' }, ...PRIORITY_TIER_OPTIONS].map(option => (
            <Button key={option.value} shape="round" size="small" aria-pressed={tier === option.value}
              type={tier === option.value ? 'primary' : 'default'} onClick={() => setTier(option.value)}>
              {option.label}
            </Button>
          ))}
        </Space>
        {pending ? <SkeletonRows rows={5} /> : <>
          <div className="dh-muted" style={{ marginTop: token.marginSM }}>
            {storeRows.length} {storeRows.length === 1 ? 'item' : 'items'} at or below minimum
          </div>
          <StockList key={tier} rows={storeRows} warehouses={warehouses} empty="No store items at or below minimum" />
        </>}
      </SectionCard>
      <SectionCard title="Other Warehouses Stock">
        <label htmlFor="dashboard-warehouse">Warehouse</label>
        <Select id="dashboard-warehouse" showSearch optionFilterProp="label" value={warehouseId}
          onChange={setSelected} style={{ width: '100%', marginTop: token.marginXXS }}
          options={[{ value: 'all', label: 'All Other Warehouses' }, ...Array.from(warehouses, ([value, label]) => ({ value, label }))]} />
        {pending ? <SkeletonRows rows={5} /> :
          <StockList key={warehouseId} rows={stock} warehouses={warehouses} empty="No nonzero balances for this selection" />}
      </SectionCard>
    </div>
  );
}
