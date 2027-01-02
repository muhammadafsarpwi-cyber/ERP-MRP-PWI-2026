import React, { useMemo } from 'react';
import { Button, Input, Select } from 'antd';
import { RightOutlined, SearchOutlined } from '@ant-design/icons';
import { EmptyState, SectionCard, SkeletonRows } from './dashboardShared';
import { amount, pairs, quantityParts, type Paired } from './productionUnits';
import { titleCase } from './dashboardHomeUi';
import { normalizeQty } from '../../utils/quantityUnits';
import type { ItemOverview as ItemOverviewType } from '../../services/dashboardService';

interface ItemOverviewProps {
  items: ItemOverviewType[];
  totalItems?: number;
  loading: boolean;
  search: string;
  onSearch: (value: string) => void;
  typeFilter?: string;
  onTypeFilterChange?: (value: string) => void;
  allItems?: ItemOverviewType[];
  onOpen: (item: ItemOverviewType) => void;
  nav: () => void;
}

const stockHealth = (item: ItemOverviewType): 'healthy' | 'low' | 'reserved' => {
  if (!item.stock) return 'healthy';
  const min = item.minimumStockLevel ?? 0;
  if (item.stock.onHand <= min) return 'low';
  if (item.stock.available <= 0) return 'reserved';
  return 'healthy';
};

const isFinishedGood = (item: ItemOverviewType): boolean => {
  const t = (item.itemType || '').toUpperCase();
  const c = (item.itemCode || '').toUpperCase();
  return t === 'FINISHED_GOOD' || c.startsWith('SPI-FG-') || c.startsWith('FG-');
};

type StockField = 'onHand' | 'reserved' | 'available';
function StockQty({ field, item, tone }: { field: StockField; item: ItemOverviewType; tone?: string }) {
  const raw = Number(item.stock?.[field]) || 0;
  const paired = pairs<Record<StockField, Paired>>(item.stock)?.[field];
  const code = item.uom || (isFinishedGood(item) ? 'PCS' : '');
  const normalized = normalizeQty(raw, code);
  const unit = !code ? '' : normalized.unit === 'GRS' && !/^(GRS|GROSS)$/i.test(code) ? 'PCS' : normalized.unit;
  const fallback = unit === 'PCS' ? normalized.quantity * 144 : code ? normalized.quantity : raw;
  const parts = quantityParts(amount(paired, unit, fallback), unit, paired);
  return <>
    <span className={tone}>{parts.value}</span> <small>{parts.unit}</small>
    {parts.note && <small className="dh-sub">{parts.note}</small>}
  </>;
}

const ItemOverview: React.FC<ItemOverviewProps> = ({
  items,
  totalItems,
  loading,
  search,
  onSearch,
  typeFilter = 'ALL',
  onTypeFilterChange,
  allItems,
  onOpen,
  nav,
}) => {
  const itemTypeOptions = useMemo(() => {
    const dynamicTypes = new Set<string>();
    const pool = allItems && allItems.length > 0 ? allItems : items;
    pool.forEach((item) => {
      if (item.itemType) dynamicTypes.add(item.itemType.trim());
    });

    const options = [{ value: 'ALL', label: 'All Item Types' }];
    Array.from(dynamicTypes).sort().forEach((t) => {
      const upper = t.toUpperCase();
      let label = t.replace(/_/g, ' ');
      if (upper === 'FINISHED_GOOD') label = 'Finished Goods (FG)';
      else if (upper === 'RAW_MATERIAL') label = 'Raw Material (RM)';
      else if (upper === 'SEMI_FINISHED') label = 'Semi-Finished (SFG)';
      else if (upper === 'WORK_IN_PROGRESS') label = 'Work In Progress (WIP)';
      else if (upper === 'PACKAGING_MATERIAL') label = 'Packaging Material';
      options.push({ value: t, label });
    });

    return options;
  }, [allItems, items]);

  if (loading && items.length === 0) {
    return (
      <SectionCard title="Item Overview">
        <SkeletonRows rows={8} />
      </SectionCard>
    );
  }

  const emptyTitle =
    search || (typeFilter && typeFilter !== 'ALL')
      ? 'No matching items'
      : 'No item data is available for this selection';

  return (
    <SectionCard
      className="dh-flush"
      title="Item Overview"
      subtitle={
        totalItems != null && totalItems !== items.length
          ? `${items.length} of ${totalItems} items`
          : `${items.length} items`
      }
      extra={
        <div className="dh-actions">
          <Select
            size="small"
            value={typeFilter}
            onChange={(val) => onTypeFilterChange && onTypeFilterChange(val)}
            style={{ width: 175 }}
            options={itemTypeOptions}
            aria-label="Filter items by type"
            popupMatchSelectWidth={false}
          />
          <Input
            placeholder="Search"
            prefix={<SearchOutlined aria-hidden="true" />}
            size="small"
            allowClear
            className="dh-search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            aria-label="Search items"
          />
          <Button size="small" type="link" className="dh-link" onClick={nav}>
            View All <RightOutlined />
          </Button>
        </div>
      }
    >
      {items.length > 0 ? (
        <div className="dh-table-wrap dh-table-wrap--scroll">
          <table className="dh-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Type / Warehouse</th>
                <th className="is-num">On Hand</th>
                <th className="is-num">Reserved</th>
                <th className="is-num">Available</th>
                <th className="is-num">Entries</th>
                <th>Route</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const health = stockHealth(item);
                const warehouse = item.warehouseName || item.stock?.warehouseName || item.warehouseCode || item.stock?.warehouseCode;

                return (
                  <tr
                    key={item.id}
                    className="is-clickable"
                    role="button"
                    tabIndex={0}
                    aria-label={`Open ${item.itemCode} ${item.name} details`}
                    onClick={() => onOpen(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpen(item);
                      }
                    }}
                  >
                    <td>
                      <span className="dh-strong">{item.itemCode}</span>
                      <small className="dh-sub">{item.name}</small>
                    </td>
                    <td>
                      {titleCase(item.itemType) || '—'}
                      <small className="dh-sub dh-clip" title={warehouse ?? undefined}>{warehouse ?? 'No warehouse'}</small>
                    </td>
                    <td className="is-num"><StockQty field="onHand" item={item} tone={health === 'low' ? 'erp-num--danger' : undefined} /></td>
                    <td className="is-num"><StockQty field="reserved" item={item} /></td>
                    <td className="is-num"><StockQty field="available" item={item} tone={health === 'reserved' ? 'erp-num--warning' : undefined} /></td>
                    <td className="is-num">{item.production?.entryCount ?? 0}</td>
                    <td>{item.isManufacturable ? 'Yes' : 'No'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          title={emptyTitle}
          desc={
            search || (typeFilter && typeFilter !== 'ALL')
              ? 'Try clearing or changing your filters'
              : 'Items will appear once master data is configured'
          }
        />
      )}
    </SectionCard>
  );
};

export default ItemOverview;
