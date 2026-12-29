import React, { useMemo, useState } from 'react';
import { Button, Pagination, Select, Space, Tag, theme } from 'antd';
import { EmptyState, SectionCard, SkeletonRows } from '../../components/dashboard/dashboardShared';
import { useDashboardRowStyles } from '../../components/dashboard/SalesOrdersCard';
import { PRIORITY_TIER_OPTIONS, PriorityTierBadge, toPriorityTier, type PriorityTier } from '../../components/shared/PriorityTier';
import type { InventorySummary } from '../../services/dashboardService';
import apiService from '../../services/api';

type StoreRow = Omit<InventorySummary['lowStockItems'][number], 'minimumStockLevel'> & {
  minimumStockLevel: number | null;
  reorderLevel?: number | null;
  openPoQty?: number | null;
  belowMinimum?: boolean;
  nearExhaustion?: boolean;
  raiseNewPo?: boolean;
};
type WarehouseRow = Pick<StoreRow, 'itemId' | 'itemCode' | 'name' | 'onHand' | 'uom' | 'priorityTier'> & {
  warehouseId: string;
  itemType?: string;
};
type CardInventory = Omit<InventorySummary, 'lowStockItems'> & { lowStockItems: StoreRow[]; warehouseItems?: WarehouseRow[] };

const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const rank = (row: StoreRow) => PRIORITY_TIER_OPTIONS.findIndex(option => option.value === toPriorityTier(row.priorityTier));
const coverage = (row: StoreRow) => row.minimumStockLevel && row.minimumStockLevel > 0 ? row.onHand / row.minimumStockLevel : 0;
const pageSize = 10;

type PackingMetadata = {
  id: string;
  itemType?: string;
  packagingSize?: number | string | null;
  packagingUnit?: string | null;
  coilLength?: number | string | null;
  standardCoilLength?: number | string | null;
  packSize?: number | string | null;
};

function warehouseBadge(row: WarehouseRow, metadata?: PackingMetadata) {
  const code = row.itemCode.trim().toUpperCase();
  if (/^(CCD-FGR-|SPI-FG-)/.test(code)) return 'Finished Good';
  if (/^(WIP-|FLAT-STRIP-)/.test(code)) return 'WIP';
  const type = (row.itemType || metadata?.itemType || '').trim().toUpperCase();
  if (['FINISHED_GOOD', 'FINISHED_GOODS', 'FG'].includes(type)) return 'Finished Good';
  if (['WIP', 'WORK_IN_PROGRESS', 'WORK_IN_PROCESS', 'SEMI_FINISHED', 'SFG'].includes(type)) return 'WIP';
  return null;
}

function isCableStock(row: WarehouseRow, warehouse?: string) {
  return /^(M|MTR|METRES?|METERS?)$/i.test(row.uom?.trim() ?? '') &&
    (/^CCD-FGR-/i.test(row.itemCode) || /^CCD FG Dispatch Warehouse$/i.test(warehouse?.trim() ?? ''));
}

function CableStock({ metres, packing }: { metres: number; packing?: PackingMetadata }) {
  const { token } = theme.useToken();
  // The item master stores metres per coil in packagingSize for metre-based items.
  const coilLength = [packing?.coilLength, packing?.standardCoilLength, packing?.packSize, packing?.packagingSize]
    .map(Number).find(size => Number.isFinite(size) && size > 0);
  return (
    <span className="dh-row__side" style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
      <strong style={{ color: token.colorPrimary }}>{quantity.format(metres)} M</strong>
      {coilLength != null && <>
        <strong style={{ color: token.colorSuccess }}>{quantity.format(metres / coilLength)} COILS</strong>
        <span style={{ color: token.colorSuccess, fontSize: token.fontSizeSM }}>@ {quantity.format(coilLength)} M</span>
      </>}
    </span>
  );
}

function spokePiecesPerCarton(row: WarehouseRow, warehouse?: string, packing?: PackingMetadata) {
  const unit = row.uom?.trim().toUpperCase();
  const spoke = /^SPI-FG-SPK-/i.test(row.itemCode);
  const dispatch = /^SPI FG Dispatch Warehouse$/i.test(warehouse?.trim() ?? '');
  if (!(spoke || (dispatch && unit === 'PCS')) || !unit || !['PCS', 'GRS', 'CTN'].includes(unit)) return null;

  // The item master stores carton sizes in gross (10.556 GRS represents exactly 1,520 pieces).
  const size = Number(packing?.packagingSize);
  if (Number.isFinite(size) && size > 0) {
    const pieces = Math.round(size * (/^(PCS|PIECES)$/i.test(packing?.packagingUnit ?? '') ? 1 : 144));
    if (pieces > 0) return pieces;
  }
  return /(?:^|[^A-Z0-9])(?:CS|CD)(?=[^A-Z]|$)/i.test(row.itemCode + ' ' + row.name) ? 1520 : 1440;
}

function SpokeStock({ onHand, unit, pack }: { onHand: number; unit: string; pack: number }) {
  const { token } = theme.useToken();
  const pcs = onHand * (unit === 'GRS' ? 144 : unit === 'CTN' ? pack : 1);
  const gross = Math.round((pcs / 144) * 100) / 100;
  const cartons = Math.round((pcs / pack) * 100) / 100;
  return (
    <span className="dh-row__side" style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
      <strong style={{ color: token.colorPrimary }}>{quantity.format(pcs)} PCS</strong>
      <strong style={{ color: token.colorWarning }}>{quantity.format(gross)} GRS</strong>
      <strong style={{ color: token.colorSuccess }} title={quantity.format(pack) + ' PCS per carton'}>
        {quantity.format(cartons)} CTN
      </strong>
    </span>
  );
}

function StockList({ rows, warehouses, empty, packing }: {
  rows: (StoreRow | WarehouseRow)[];
  warehouses?: Map<string, string>;
  empty: string;
  packing?: Map<string, PackingMetadata>;
}) {
  const { token } = theme.useToken();
  const rowStyles = useDashboardRowStyles();
  const [page, setPage] = useState(1);
  if (!rows.length) return <EmptyState title={empty} />;
  const current = Math.min(page, Math.ceil(rows.length / pageSize));
  return (
    <>
      <style>{`.dh-inventory-rows > .dh-row:hover { background: ${rowStyles.hover}; }`}</style>
      <ul className="dh-rows dh-inventory-rows" style={warehouses ? undefined : {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, max(30rem, 45%)), 1fr))',
        columnGap: token.marginLG,
      }}>
        {rows.slice((current - 1) * pageSize, current * pageSize).map(row => {
          const warehouse = 'warehouseId' in row ? warehouses?.get(row.warehouseId) : undefined;
          const unit = row.uom || '';
          const metadata = packing?.get(row.itemId);
          const badge = 'warehouseId' in row ? warehouseBadge(row, metadata) : null;
          const cable = 'warehouseId' in row && isCableStock(row, warehouse);
          const pack = 'warehouseId' in row && spokePiecesPerCarton(row, warehouse, metadata);
          return (
            <li className="dh-row" key={['warehouseId' in row ? row.warehouseId : 'store', row.itemId, unit].join('/')}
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
                {'minimumStockLevel' in row && (
                  <Space wrap size={token.marginXXS} style={{ marginTop: token.marginXXS }}>
                    {row.belowMinimum && <Tag style={{ color: token.colorErrorText, background: token.colorErrorBg,
                      borderColor: token.colorErrorBorder, whiteSpace: 'normal' }}>Below Min · Push Delivery</Tag>}
                    {row.raiseNewPo && <Tag style={{ color: token.colorInfoText, background: token.colorInfoBg,
                      borderColor: token.colorInfoBorder, whiteSpace: 'normal' }}>Raise New PO</Tag>}
                  </Space>
                )}
              </span>
              {cable ? <CableStock metres={row.onHand} packing={metadata} /> :
              pack ? <SpokeStock onHand={row.onHand} unit={unit.trim().toUpperCase()} pack={pack} /> :
              <span className="dh-row__side" style={{ fontVariantNumeric: 'tabular-nums' }}>
                <strong style={{ color: row.onHand <= 0 || ('belowMinimum' in row && row.belowMinimum) ? token.colorErrorText : token.colorText }}>
                  {quantity.format(row.onHand)}{'minimumStockLevel' in row && row.minimumStockLevel != null
                    ? ' / ' + quantity.format(row.minimumStockLevel) : ''} {unit}
                </strong>
                <span className="dh-muted">
                  {'minimumStockLevel' in row && row.minimumStockLevel != null ? 'On hand / Minimum' : 'On hand'}
                </span>
                {'minimumStockLevel' in row && <>
                  <strong>{row.openPoQty == null ? 'Open PO: Check units' : 'Open PO: ' + quantity.format(row.openPoQty) + ' ' + unit}</strong>
                  {row.nearExhaustion && <span style={{ color: token.colorWarningText }}>10% or less remaining</span>}
                  {row.reorderLevel != null && <span className="dh-muted">Reorder level: {quantity.format(row.reorderLevel)} {unit}</span>}
                </>}
              </span>}
            </li>
          );
        })}
      </ul>
      <Pagination size="small" current={current} onChange={setPage} total={rows.length}
        pageSize={pageSize} showSizeChanger={false} hideOnSinglePage showLessItems />
    </>
  );
}

type InventoryCardProps = {
  inventory: CardInventory | null;
  loading: boolean;
};

export function MainStoreCard({ inventory, loading, nav }: InventoryCardProps & {
  nav: (path: string) => void;
}) {
  const { token } = theme.useToken();
  const [tier, setTier] = useState<PriorityTier | 'all'>('all');
  const storeRows = useMemo(() => (inventory?.lowStockItems ?? [])
    .filter(row => tier === 'all' || toPriorityTier(row.priorityTier) === tier)
    .sort((a, b) => rank(a) - rank(b) || coverage(a) - coverage(b) || a.itemCode.localeCompare(b.itemCode)), [inventory, tier]);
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
        <div className="dh-muted" style={{ marginTop: token.marginSM }}>
          {storeRows.length} {storeRows.length === 1 ? 'item needs' : 'items need'} attention
        </div>
        <StockList key={tier} rows={storeRows} empty="No store items need attention" />
      </>}
    </SectionCard>
  );
}

export function OtherWarehousesCard({ inventory, loading, divisionId, divisionCode }: InventoryCardProps & {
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
  const [packing, setPacking] = useState(new Map<string, PackingMetadata>());
  const needsMetadata = Boolean(inventory?.warehouseItems?.length);
  React.useEffect(() => {
    if (!needsMetadata) return;
    let cancelled = false;
    apiService.get<{ data: PackingMetadata[] }>('/master-data/items/lookup',
      { itemTypes: 'FINISHED_GOOD,WIP,SEMI_FINISHED', divisionId }, { silent: true })
      .then(({ data }) => {
        if (!cancelled && Array.isArray(data)) setPacking(new Map(data.map(item => [item.id, item])));
      })
      .catch(() => { /* Keep metres only for cables and standard packing for spokes. */ });
    return () => { cancelled = true; };
  }, [divisionId, needsMetadata]);
  const stock = useMemo(() => (inventory?.warehouseItems ?? [])
    .filter(row => warehouseId === 'all' || row.warehouseId === warehouseId)
    .sort((a, b) => a.itemCode.localeCompare(b.itemCode) || a.warehouseId.localeCompare(b.warehouseId)), [inventory, warehouseId]);
  const pending = loading && !inventory;
  return (
    <SectionCard title="Other Warehouses Stock">
      <label htmlFor="dashboard-warehouse">Warehouse</label>
      <Select id="dashboard-warehouse" showSearch optionFilterProp="label" value={warehouseId}
        onChange={setSelected} style={{ width: '100%', marginTop: token.marginXXS }}
        options={[{ value: 'all', label: 'All Other Warehouses' }, ...Array.from(warehouses, ([value, label]) => ({ value, label }))]} />
      {pending ? <SkeletonRows rows={5} /> :
        <StockList key={warehouseId} rows={stock} warehouses={warehouses} packing={packing} empty="No nonzero balances for this selection" />}
    </SectionCard>
  );
}
