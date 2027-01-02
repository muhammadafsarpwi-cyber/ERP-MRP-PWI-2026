import React, { useMemo, useState } from 'react';
import { Button, Input, Pagination, Select, Space, Tag, theme } from 'antd';
import { EmptyState, SectionCard, SkeletonRows } from '../../components/dashboard/dashboardShared';
import { useDashboardRowStyles } from '../../components/dashboard/SalesOrdersCard';
import { PRIORITY_TIER_OPTIONS, PriorityTierBadge, toPriorityTier, type PriorityTier } from '../../components/shared/PriorityTier';
import type { InventorySummary, ItemOverview } from '../../services/dashboardService';
import { dual, type Paired } from '../../components/dashboard/productionUnits';
import { allPages } from '../store/components/storeVoucherData';
import { isStoreScopedItem } from '../../utils/storeItemScope';
import usePermission from '../../hooks/usePermission';

type StockRow = {
  itemId: string; itemCode: string; name: string; onHand: number; uom?: string | null;
  warehouseId?: string; itemType?: string; priorityTier?: PriorityTier;
  minimumStockLevel?: number | null; reorderLevel?: number | null; openPoQty?: number | null;
  belowMinimum?: boolean; nearExhaustion?: boolean; raiseNewPo?: boolean;
  paired?: Partial<Record<'onHand' | 'minimumStockLevel' | 'reorderLevel' | 'openPoQty', Paired | null>>;
};
type CardInventory = Omit<InventorySummary, 'lowStockItems'> & {
  lowStockItems: StockRow[]; warehouseItems?: StockRow[];
};
type Balance = {
  id: string; warehouseId: string; warehouse?: { name: string; isActive?: boolean; divisionId?: string };
  itemId: string; item?: StockRow & { isActive?: boolean; status?: string; baseUomId?: string };
  uomId: string; uom?: { code: string }; onHand: number; status: string;
};
const pageSize = 10;
const rank = (row: StockRow) => PRIORITY_TIER_OPTIONS.findIndex(option => option.value === toPriorityTier(row.priorityTier));
const threshold = (row: StockRow) => Math.max(0, Number(row.minimumStockLevel) || 0, Number(row.reorderLevel) || 0);
const coverage = (row: StockRow) => threshold(row) ? row.onHand / threshold(row) : Infinity;
const healthLabels = ['Healthy', 'Low', 'Critical', 'Out of Stock', 'No threshold'] as const;
function health(row: StockRow) {
  if (row.onHand <= 0) return 3;
  if (!threshold(row)) return 4;
  if (coverage(row) <= 0.5) return 2;
  return coverage(row) <= 1 ? 1 : 0;
}

function stockText(row: StockRow, field: 'onHand' | 'minimumStockLevel' | 'reorderLevel' | 'openPoQty') {
  const q = row.paired?.[field] ?? undefined;
  const unit = row.uom?.trim().toUpperCase() ?? '';
  if (q?.cartons != null && unit === 'CTN') return dual(q.pcs, 'PCS', q);
  if (q?.equivalentCoils != null && unit === 'COIL') return dual(q.meters, 'M', q);
  return dual(Number(row[field]), unit, q);
}

// The dashboard endpoint supplies attention rows and nonzero warehouse balances.
// Supplement those rows with active balances without replacing the dashboard's
// item-specific packaging or open purchase order calculations.
export function useStockHealth(inventory: CardInventory | null, items: ItemOverview[], divisionId?: string) {
  const { isAdmin, isLoaded, canInDivision } = usePermission();
  const allowed = isAdmin || canInDivision('inventory.view', divisionId);
  const [snapshot, setSnapshot] = useState<{ source: CardInventory; divisionId?: string; rows: Balance[] }>();
  React.useEffect(() => {
    if (!inventory || !isLoaded || !allowed) return;
    const controller = new AbortController();
    void allPages<Balance>('/inventory/balances', { divisionId }, controller.signal)
      .then(rows => {
        if (!controller.signal.aborted) setSnapshot({ source: inventory, divisionId, rows });
      }).catch(() => { /* The scoped dashboard rows remain available. */ });
    return () => controller.abort();
  }, [inventory, divisionId, isLoaded, allowed]);

  return useMemo(() => {
    const catalog = new Map(items.map(i => [i.id, i]));
    const balances = snapshot && snapshot.source === inventory && snapshot.divisionId === divisionId && allowed
      ? snapshot.rows : undefined;
    const warehouseIds = new Set(inventory?.warehouses.map(w => w.warehouseId));
    const store = new Map<string, StockRow>();
    const other = new Map<string, StockRow>();
    const key = (r: StockRow) => [r.warehouseId, r.itemId, r.uom?.toUpperCase()].join('/');
    for (const b of balances ?? []) {
      const { item, warehouse } = b;
      if (!item?.itemCode || !warehouse?.name || warehouse.isActive === false || (b.status && b.status !== 'ACTIVE') ||
          !Number.isFinite(Number(b.onHand)) ||
          item.isActive === false || (item.status && item.status !== 'ACTIVE') || !b.uom?.code) continue;
      if (divisionId && warehouse.divisionId !== divisionId && !warehouseIds.has(b.warehouseId)) continue;
      const main = /^(SPI|CCD)\s+Main\s+Warehouse$/i.test(warehouse.name.trim());
      if (main ? !isStoreScopedItem(item) : !warehouseIds.has(b.warehouseId)) continue;
      const row: StockRow = {
        itemId: b.itemId, itemCode: item.itemCode, name: item.name, itemType: item.itemType,
        priorityTier: item.priorityTier, warehouseId: main ? undefined : b.warehouseId, uom: b.uom.code, onHand: 0,
        minimumStockLevel: item.baseUomId === b.uomId ? item.minimumStockLevel : null,
        reorderLevel: item.baseUomId === b.uomId ? item.reorderLevel : null,
      };
      const map = main ? store : other;
      const id = key(row);
      const total = map.get(id) ?? row;
      total.onHand = Math.round((total.onHand + Number(b.onHand)) * 10000) / 10000;
      map.set(id, total);
    }
    const extendedStore = store.size > 0;
    const extendedWarehouses = other.size > 0;
    for (const r of inventory?.warehouseItems ?? []) other.set(key(r), { ...other.get(key(r)), ...r });
    for (const r of inventory?.lowStockItems ?? []) store.set(key(r), r);
    const enrich = (row: StockRow) => {
      const item = catalog.get(row.itemId);
      if (!item) return row;
      const sameUnit = item.uom && item.uom.toUpperCase() === row.uom?.toUpperCase();
      return {
        ...row, itemType: item.itemType,
        minimumStockLevel: row.minimumStockLevel ?? (sameUnit ? item.minimumStockLevel : null),
        reorderLevel: row.reorderLevel ?? (sameUnit ? item.reorderLevel : null),
      };
    };
    return { store: Array.from(store.values(), enrich), other: Array.from(other.values(), enrich), extendedStore, extendedWarehouses };
  }, [snapshot, inventory, items, divisionId, allowed]);
}

function HealthOverview({ rows, warehouses }: { rows: StockRow[]; warehouses?: Map<string, string> }) {
  const { token } = theme.useToken();
  const colors = [token.colorSuccess, token.colorWarning, token.colorError, token.purple6, token.colorTextQuaternary];
  const counts = healthLabels.map(() => 0);
  rows.forEach(row => counts[health(row)]++);
  let angle = 0;
  const slices = counts.map((n, i) => {
    const from = angle;
    angle += n / rows.length * 360;
    return colors[i] + ' ' + from + 'deg ' + angle + 'deg';
  });
  const lowest = rows.filter(row => threshold(row) > 0).sort((a, b) => coverage(a) - coverage(b)).slice(0, 3);
  return <>
    <div style={{ display: 'grid', gap: token.marginLG, alignItems: 'center',
      gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', marginBlock: token.marginMD }}>
      <div style={{ display: 'flex', gap: token.marginMD, alignItems: 'center' }}>
        <div aria-hidden style={{ flexShrink: 0, padding: 12, borderRadius: '50%', background: 'conic-gradient(' + slices.join(',') + ')' }}>
          <div style={{ width: 80, height: 80, borderRadius: '50%', display: 'grid', placeContent: 'center',
            textAlign: 'center', background: token.colorBgContainer }}>
            <strong style={{ fontSize: token.fontSizeHeading4 }}>{rows.length}</strong>
            <small>Balances</small>
          </div>
        </div>
        <div style={{ flex: 1 }} aria-label="Inventory health">
          {healthLabels.map((label, i) => i !== 4 || counts[i] ? (
            <div key={label} style={{ display: 'flex', alignItems: 'center', gap: token.marginXS, marginBlock: token.marginXXS }}>
              <span style={{ width: 9, height: 9, borderRadius: '50%', background: colors[i] }} />
              <span style={{ flex: 1 }}>{label}</span><strong>{counts[i]}</strong>
            </div>
          ) : null)}
        </div>
      </div>
      <div>
        <strong>Lowest stock coverage</strong>
        {!lowest.length && <div className="dh-muted">No matching minimum or reorder levels</div>}
        {lowest.map(row => {
          const field = Number(row.reorderLevel) > Number(row.minimumStockLevel ?? 0) ? 'reorderLevel' : 'minimumStockLevel';
          const ratio = Math.max(0, coverage(row));
          return <div key={[row.warehouseId, row.itemId, row.uom].join('/')} style={{ marginTop: token.marginXS }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: token.marginXS }}>
              <strong>{row.itemCode}</strong><span>{(100 * ratio).toLocaleString('en-US', { maximumFractionDigits: 1 })}%</span>
            </div>
            {warehouses && warehouses.size > 1 && <small>{warehouses.get(row.warehouseId ?? '')}</small>}
            <div style={{ position: 'relative', marginBlock: 5, height: 7, borderRadius: 4, background: token.colorFillSecondary }}>
              <div style={{ width: Math.min(100, ratio * 80) + '%', height: '100%', borderRadius: 4, background: colors[health(row)] }} />
              <span style={{ position: 'absolute', left: '80%', top: -3, height: 13, width: 2, background: token.colorText }} />
            </div>
            <small>{stockText(row, 'onHand')} on hand · {stockText(row, field)} {field === 'minimumStockLevel' ? 'minimum' : 'reorder level'}</small>
          </div>;
        })}
      </div>
    </div>
    <div className="dh-muted" style={{ fontSize: token.fontSizeSM }}>
      Coverage uses the higher of minimum and reorder levels. Critical at 50% or less, low up to 100%.
    </div>
  </>;
}

function warehouseBadge(row: StockRow) {
  const code = row.itemCode.trim().toUpperCase();
  if (/^(CCD-FGR-|SPI-FG-)/.test(code)) return 'Finished Good';
  if (/^(WIP-|FLAT-STRIP-)/.test(code)) return 'WIP';
  const type = (row.itemType || '').trim().toUpperCase();
  if (['FINISHED_GOOD', 'FINISHED_GOODS', 'FG'].includes(type)) return 'Finished Good';
  if (['WIP', 'WORK_IN_PROGRESS', 'WORK_IN_PROCESS', 'SEMI_FINISHED', 'SFG'].includes(type)) return 'WIP';
  return null;
}

type HealthData = ReturnType<typeof useStockHealth>;
function StockList({ rows, warehouses, empty, extended }: {
  rows: StockRow[]; warehouses?: Map<string, string>; empty: string; extended: boolean;
}) {
  const { token } = theme.useToken();
  const rowStyles = useDashboardRowStyles();
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  if (!rows.length) return <EmptyState title={extended ? empty : warehouses
    ? 'No nonzero balances for this selection' : 'No store items need attention'} />;
  const term = query.trim().toLowerCase();
  const matches = rows.filter(row => [row.itemCode, row.name, warehouses?.get(row.warehouseId ?? '')]
    .some(value => value?.toLowerCase().includes(term)));
  const current = Math.min(page, Math.max(1, Math.ceil(matches.length / pageSize)));
  return (
    <>
      {!extended && <div className="dh-muted">{warehouses ? 'Nonzero balances only' : 'Items requiring attention only'}</div>}
      <HealthOverview rows={rows} warehouses={warehouses} />
      <Space wrap style={{ marginBlock: token.marginSM }}>
        <Button size="small" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Hide Items' : 'Show Items'} ({rows.length})
        </Button>
        <Input size="small" allowClear aria-label="Search stock items" placeholder="Search item code or name"
          value={query} onChange={e => { setQuery(e.target.value); setPage(1); setExpanded(true); }} />
      </Space>
      {expanded && <>
      {!matches.length && <EmptyState title="No matching items" />}
      <style>{`.dh-inventory-rows > .dh-row:hover { background: ${rowStyles.hover}; }`}</style>
      <ul className="dh-rows dh-inventory-rows" style={warehouses ? undefined : {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, max(30rem, 45%)), 1fr))',
        columnGap: token.marginLG,
      }}>
        {matches.slice((current - 1) * pageSize, current * pageSize).map(row => {
          const warehouse = row.warehouseId ? warehouses?.get(row.warehouseId) : undefined;
          const unit = row.uom || '';
          const badge = row.warehouseId ? warehouseBadge(row) : null;
          return (
            <li className="dh-row" key={[row.warehouseId ?? 'store', row.itemId, unit].join('/')}
              style={warehouses ? undefined : { borderTop: `1px solid ${token.colorSplit}`, paddingBlock: token.paddingSM }}>
              <span className="dh-row__main">
                {row.name && <strong style={rowStyles.name} title={row.name}>{row.name}</strong>}
                <span style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: token.marginXXS }}>
                  <span style={rowStyles.code}>{row.itemCode}</span>
                  {warehouse && <span style={{ ...rowStyles.pill, whiteSpace: 'normal' }}>{warehouse}</span>}
                </span>
                {badge ? (
                  <Tag style={{
                    alignSelf: 'flex-start', borderRadius: token.borderRadiusLG, fontWeight: token.fontWeightStrong,
                    color: badge === 'WIP' ? token.colorInfoText : token.colorSuccessText,
                    background: badge === 'WIP' ? token.colorInfoBg : token.colorSuccessBg,
                    borderColor: badge === 'WIP' ? token.colorInfoBorder : token.colorSuccessBorder,
                  }}>{badge}</Tag>
                ) : (
                  <PriorityTierBadge tier={row.priorityTier} style={{ alignSelf: 'flex-start', maxWidth: '100%', whiteSpace: 'normal' }} />
                )}
                {(row.belowMinimum || row.raiseNewPo) && (
                  <Space wrap size={token.marginXXS} style={{ marginTop: token.marginXXS }}>
                    {row.belowMinimum && <Tag style={{ color: token.colorErrorText, background: token.colorErrorBg,
                      borderColor: token.colorErrorBorder, whiteSpace: 'normal' }}>At or below minimum</Tag>}
                    {row.raiseNewPo && <Tag style={{ color: token.colorInfoText, background: token.colorInfoBg,
                      borderColor: token.colorInfoBorder, whiteSpace: 'normal' }}>Raise New PO</Tag>}
                  </Space>
                )}
              </span>
              <span className="dh-row__side" style={{ whiteSpace: 'normal' }}>
                <strong style={{ color: row.onHand <= 0 ? token.colorErrorText : token.colorText }}>
                  {stockText(row, 'onHand')}
                </strong>
                <span className="dh-muted">{healthLabels[health(row)]}</span>
                {row.minimumStockLevel != null && <span>Minimum {stockText(row, 'minimumStockLevel')}</span>}
                {row.reorderLevel != null && <span>Reorder level {stockText(row, 'reorderLevel')}</span>}
                {row.openPoQty !== undefined && <strong>{row.openPoQty === null ? 'Open PO · Check units' : 'Open PO · ' + stockText(row, 'openPoQty')}</strong>}
                {row.nearExhaustion && <span style={{ color: token.colorWarningText }}>10% or less remaining</span>}
              </span>
            </li>
          );
        })}
      </ul>
      <Pagination size="small" current={current} onChange={setPage} total={matches.length}
        pageSize={pageSize} showSizeChanger={false} hideOnSinglePage showLessItems />
      </>}
    </>
  );
}

type InventoryCardProps = {
  inventory: CardInventory | null;
  healthData: HealthData;
  loading: boolean;
};

export function MainStoreCard({ inventory, healthData, loading, nav }: InventoryCardProps & {
  nav: (path: string) => void;
}) {
  const { token } = theme.useToken();
  const [tier, setTier] = useState<PriorityTier | 'all'>('all');
  const storeRows = useMemo(() => healthData.store
    .filter(row => tier === 'all' || toPriorityTier(row.priorityTier) === tier)
    .sort((a, b) => Number(!!b.raiseNewPo || !!b.belowMinimum) - Number(!!a.raiseNewPo || !!a.belowMinimum) || rank(a) - rank(b) || coverage(a) - coverage(b) || a.itemCode.localeCompare(b.itemCode)), [healthData, tier]);
  const pending = loading && !inventory;
  return (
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
        <StockList key={tier} rows={storeRows} extended={healthData.extendedStore} empty="No store items for this selection" />
      </>}
    </SectionCard>
  );
}

export function OtherWarehousesCard({ inventory, healthData, loading, divisionId, divisionCode }: InventoryCardProps & {
  divisionId?: string;
  divisionCode?: string;
}) {
  const { token } = theme.useToken();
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
  const stock = useMemo(() => healthData.other
    .filter(row => warehouseId === 'all' || row.warehouseId === warehouseId)
    .sort((a, b) => a.itemCode.localeCompare(b.itemCode) || String(a.warehouseId).localeCompare(String(b.warehouseId))), [healthData, warehouseId]);
  const pending = loading && !inventory;
  return (
    <SectionCard title="Other Warehouses Stock">
      <label htmlFor="dashboard-warehouse">Warehouse</label>
      <Select id="dashboard-warehouse" showSearch optionFilterProp="label" value={warehouseId}
        onChange={setSelected} style={{ width: '100%', marginTop: token.marginXXS }}
        options={[{ value: 'all', label: 'All Other Warehouses' }, ...Array.from(warehouses, ([value, label]) => ({ value, label }))]} />
      {pending ? <SkeletonRows rows={5} /> :
        <StockList key={warehouseId} rows={stock} warehouses={warehouses} extended={healthData.extendedWarehouses} empty="No balances for this selection" />}
    </SectionCard>
  );
}
