import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Card, Dropdown, Empty, InputNumber, Space, Table, Tag, Tooltip, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ApartmentOutlined, DownOutlined, FileAddOutlined, FileExcelOutlined, FilePdfOutlined, PrinterOutlined, ReloadOutlined, ShopOutlined,
  StockOutlined, TeamOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../../../../components/shared/PageHeader';
import { usePermission } from '../../../../hooks/usePermission';
import apiService from '../../../../services/api';
import { tabSessionCache } from '../../../../services/tabSessionCache';
import { useUserStore } from '../../../../store/userStore';
import type { StoreRequisitionDraft } from '../../../procurement/PurchaseRequisitionManagement';
import StoreFilterBar, { type StoreFilterValues } from '../StoreFilterBar';
import type { LowStockViewProps } from '../../LowStockQueue';
import PartyBadges from './PartyBadges';
import PillSwitch from './PillSwitch';
import StockLevelBar from './StockLevelBar';
import {
  describeOpenOrder, errorText, fetchParties, fetchWorkbench, formatQty, formatTotals, partyLabel, totalsByUnit, UNLINKED,
  type Parties, type ReorderRow,
} from './reorderData';
import { formatLeadTime, LEAD_TIME_LABEL, requiredByDate } from '../stockLevels/stockLevelModel';
import { downloadReorderExcel, downloadReorderPdf, printReorder } from './reorderExport';

type View = 'TO_ORDER' | 'ON_ORDER' | 'ALL';
interface StoreOption { id: string; storeCode: string; storeName: string; divisionId?: string | null; status?: string }

/** Selections and typed quantities of the other stores, kept while a requisition form is open. */
interface PendingOrder { scopeKey: string; keys: React.Key[]; edited: Record<string, number | null> }
const PENDING_KEY = '/store/low-stock';

const inView = (row: ReorderRow, view: View) => view === 'ALL'
  || (view === 'ON_ORDER' ? row.openOrders.length > 0 : row.openOrders.length === 0 && !row.hold);

export default function ReorderWorkbench({ viewSwitch, divisions, initialDivisionId, locked, scopeKey }: LowStockViewProps) {
  const { token } = theme.useToken();
  const { message, modal } = App.useApp();
  const navigate = useNavigate();
  const { can } = usePermission();
  const canCreate = can('procurement.requisition.create') && can('procurement.requisition.view');

  const [rows, setRows] = useState<ReorderRow[]>([]);
  const [itemsWithoutLevel, setItemsWithoutLevel] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [filters, setFilters] = useState<StoreFilterValues>({ divisionId: initialDivisionId });
  const [search, setSearch] = useState('');
  const [view, setView] = useState<View>('TO_ORDER');
  const [pending] = useState(() => {
    const saved = tabSessionCache.get<PendingOrder>(PENDING_KEY);
    return saved?.scopeKey === scopeKey ? saved : undefined;
  });
  useEffect(() => { tabSessionCache.remove(PENDING_KEY); }, []);
  const [selectedKeys, setSelectedKeys] = useState<React.Key[]>(pending?.keys ?? []);
  /** Edited order quantities. A row that is not here uses its suggested quantity. */
  const [edited, setEdited] = useState<Record<string, number | null>>(pending?.edited ?? {});

  const [stores, setStores] = useState<StoreOption[]>([]);
  const [parties, setParties] = useState<Parties>({ suppliers: [], customers: [] });
  const [partiesReady, setPartiesReady] = useState(false);

  useEffect(() => {
    apiService.get<StoreOption[]>('/store/stores')
      .then((res) => setStores((Array.isArray(res) ? res : []).filter((s) => !s.status || s.status === 'ACTIVE')))
      .catch(() => setStores([]));
    fetchParties().then(setParties)
      .catch(() => message.warning('Supplier and customer names could not be loaded. Items will open for quotation.'))
      .finally(() => setPartiesReady(true));
  }, [message]);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    try {
      const data = await fetchWorkbench(filters);
      if (request !== latest.current) return;
      setRows(data.rows);
      setItemsWithoutLevel(data.itemsWithoutLevel);
      setLoadError('');
    } catch (error) {
      if (request !== latest.current) return;
      setRows([]);
      setLoadError(errorText(error, 'Low-stock items could not be loaded.'));
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [filters]);
  useEffect(() => { void load(); }, [load]);

  const quantityOf = useCallback(
    (row: ReorderRow) => Number((row.key in edited ? edited[row.key] : row.suggestedQuantity) || 0), [edited],
  );

  const found = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((r) => {
      const text = [r.itemName, r.itemCode, r.storeName, r.preferredSupplier?.name, r.linkedCustomer?.name,
        ...r.openOrders.map((o) => o.code)].join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [rows, search]);
  const visible = useMemo(() => found.filter((r) => inView(r, view)), [found, view]);
  const toOrder = useMemo(() => found.filter((r) => inView(r, 'TO_ORDER')), [found]);
  const selected = useMemo(
    () => rows.filter((r) => selectedKeys.includes(r.key) && quantityOf(r) > 0), [rows, selectedKeys, quantityOf],
  );
  /** A requisition covers one store, so items of several stores open one form each. */
  const selectedStores = useMemo(() => {
    const groups = new Map<string, ReorderRow[]>();
    for (const row of selected) groups.set(row.storeId, [...(groups.get(row.storeId) || []), row]);
    return Array.from(groups.values());
  }, [selected]);

  /** Opens the Create Purchase Requisition form filled with one store's rows. */
  const openRequisition = async (list: ReorderRow[]) => {
    const [store] = list;
    const ordered = list.filter((r) => r.openOrders.length > 0);
    if (ordered.length && !await modal.confirm({
      title: ordered.length === 1 ? '1 item is already on order' : `${ordered.length} items are already on order`,
      content: <ul style={{ margin: 0, paddingInlineStart: 20, maxHeight: 280, overflowY: 'auto' }}>
        {ordered.map((r) => <li key={r.key}>{r.itemName}: {r.openOrders.map(describeOpenOrder).join(', ')}</li>)}
      </ul>,
      okText: 'Order More',
      cancelText: 'Go Back',
    })) return;

    // A customer shared by every item goes on the requisition itself, where it can still be changed.
    const mixedCustomers = new Set(list.map((r) => r.linkedCustomer?.id)).size > 1;
    const draft: StoreRequisitionDraft = {
      companyId: useUserStore.getState().user?.defaultCompanyId || '',
      title: `Store Reorder - ${store.storeName}`,
      description: `Stock at or below the reorder level in ${store.storeName}.`,
      department: store.departmentName || undefined,
      // Without any lead time the form keeps its own default date.
      requiredDate: requiredByDate(list),
      division: store.divisionId
        ? { id: store.divisionId, code: store.divisionCode || '', name: store.divisionName || 'Division' } : undefined,
      warehouse: store.warehouseId ? {
        id: store.warehouseId, warehouseCode: store.warehouseCode || '', name: store.warehouseName || store.storeName,
        divisionId: store.divisionId || undefined,
      } : undefined,
      lines: list.map((row) => ({
        itemId: row.itemId, itemCode: row.itemCode, itemName: row.itemName, uomId: row.uomId, uomCode: row.uomCode,
        quantity: quantityOf(row),
        // An inactive supplier cannot be suggested, so that item stays open for quotation.
        supplier: parties.suppliers.find((s) => s.id === row.preferredSupplier?.id),
        customer: row.linkedCustomer || undefined,
        notes: [
          `Available ${formatQty(row.available)} ${row.uomCode}, minimum stock ${formatQty(row.minimumStock)}, `
            + `reorder level ${formatQty(row.reorderLevel)}, maximum stock ${formatQty(row.maximumStock)}.`,
          row.leadTimeDays > 0 && `Lead time ${formatLeadTime(row.leadTimeDays).toLowerCase()}.`,
          mixedCustomers && row.linkedCustomer && `For customer ${partyLabel(row.linkedCustomer)}.`,
        ].filter(Boolean).join(' '),
      })),
    };
    const moved = new Set<React.Key>(list.map((r) => r.key));
    tabSessionCache.set(PENDING_KEY, {
      scopeKey,
      keys: selectedKeys.filter((key) => !moved.has(key)),
      edited: Object.fromEntries(Object.entries(edited).filter(([key]) => !moved.has(key))),
    });
    navigate('/procurement/requisitions', { state: { storeRequisitionDraft: draft } });
  };
  /** The date the requisition form will suggest, for one store's rows. */
  const requiredText = (list: ReorderRow[]) => {
    const date = requiredByDate(list);
    return date ? `, required by ${dayjs(date).format('DD/MM/YYYY')}` : '';
  };
  const orderTotals = (list: ReorderRow[]) =>
    formatTotals(totalsByUnit(list.map((r) => ({ quantity: quantityOf(r), uomCode: r.uomCode }))));

  const filterText = () => {
    const party = (list: Parties['suppliers'], id: string, none: string) =>
      (id === UNLINKED ? none : list.find((p) => p.id === id)?.name || id);
    return [
      filters.divisionId && `Division: ${divisions.find((d) => d.id === filters.divisionId)?.name || filters.divisionId}`,
      filters.storeId && `Store: ${stores.find((s) => s.id === filters.storeId)?.storeName || filters.storeId}`,
      filters.supplierId && `Supplier: ${party(parties.suppliers, filters.supplierId, 'No preferred supplier')}`,
      search && `Search: ${search}`,
      `View: ${{ TO_ORDER: 'To Order', ON_ORDER: 'On Order', ALL: 'All Low Stock' }[view]}`,
    ].filter(Boolean).join(' | ');
  };
  const runExport = (action: (report: Parameters<typeof printReorder>[0]) => void) => {
    try {
      action({ rows: visible, quantityOf, filters: filterText() });
    } catch {
      message.error('The report could not be created.');
    }
  };

  const columns: ColumnsType<ReorderRow> = [
    {
      title: 'Item', key: 'item', width: 300, sorter: (a, b) => a.itemName.localeCompare(b.itemName),
      render: (_, row) => <div>
        <div style={{ fontWeight: 600, color: token.colorText }}>{row.itemName}</div>
        <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{row.itemCode} · {row.storeName}</div>
        {row.otherUnitStock && (
          <Tooltip title={`This stock is recorded in a different unit, so it is not counted in the available ${row.uomCode}. Check it before ordering.`}>
            <Tag color="warning" style={{ marginTop: 4 }}>Also {row.otherUnitStock} in stock</Tag>
          </Tooltip>
        )}
      </div>,
    },
    {
      title: 'Stock Levels', key: 'level', width: 360,
      sorter: (a, b) => a.available / (a.maximumStock || 1) - b.available / (b.maximumStock || 1),
      render: (_, row) => <>
        <StockLevelBar available={row.available} levels={row} uomCode={row.uomCode} orderQuantity={quantityOf(row)} />
        {row.reserved > 0 && (
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
            {formatQty(row.onHand)} on hand, {formatQty(row.reserved)} reserved
          </div>
        )}
        {row.maximumStock < row.reorderLevel && (
          <div style={{ fontSize: token.fontSizeSM, color: token.colorWarningText }}>
            {row.maximumStock > 0 ? 'Maximum Stock is below the Reorder Level. Correct it in Store Items.'
              : 'Set a Maximum Stock in Store Items to get an order quantity.'}
          </div>
        )}
      </>,
    },
    {
      title: 'Suggested Order Qty', key: 'suggested', width: 150, align: 'right',
      render: (_, row) => (
        <Tooltip title={row.suggestedQuantity > 0 && `Maximum Stock ${formatQty(row.maximumStock)} less available ${formatQty(row.available)}`}>
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatQty(row.suggestedQuantity)} {row.uomCode}</span>
        </Tooltip>
      ),
    },
    {
      title: 'Order Qty', key: 'quantity', width: 160,
      render: (_, row) => (
        <InputNumber min={0} controls={false} addonAfter={row.uomCode} aria-label={`Order quantity for ${row.itemName}`}
          value={row.key in edited ? edited[row.key] : row.suggestedQuantity}
          style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
          onChange={(value) => setEdited((current) => ({ ...current, [row.key]: value }))} />
      ),
    },
    {
      title: LEAD_TIME_LABEL, key: 'leadTime', width: 125, align: 'right', sorter: (a, b) => a.leadTimeDays - b.leadTimeDays,
      render: (_, row) => <span style={{ fontVariantNumeric: 'tabular-nums', color: row.leadTimeDays > 0 ? token.colorText : token.colorTextSecondary }}>
        {formatLeadTime(row.leadTimeDays)}
      </span>,
    },
    {
      title: 'Supplier & Customer', key: 'parties', width: 230,
      render: (_, row) => <PartyBadges supplier={row.preferredSupplier} customer={row.linkedCustomer} emptyText="Open for quotation" />,
    },
    {
      title: 'Already Ordered', key: 'orders', width: 200,
      render: (_, row) => (
        <Space size={[4, 4]} wrap>
          {row.openOrders.map((o) => (
            <Tooltip key={o.type + o.code} title={describeOpenOrder(o)}>
              <Tag color="processing" style={{ margin: 0 }}>{o.code}</Tag>
            </Tooltip>
          ))}
          {row.hold && (
            <Tooltip title={row.hold.reason || 'Set in the Replenishment Queue'}>
              <Tag style={{ margin: 0 }}>
                {row.hold.type === 'CANCELLED' ? 'Replenishment cancelled'
                  : row.hold.until ? `Deferred to ${dayjs(row.hold.until).format('DD/MM/YYYY')}` : 'Deferred'}
              </Tag>
            </Tooltip>
          )}
          {!row.openOrders.length && !row.hold && <span style={{ color: token.colorTextSecondary }}>—</span>}
        </Space>
      ),
    },
  ];

  const figures = [
    { label: 'Items to order', value: String(toOrder.length) },
    { label: 'Out of stock', value: String(found.filter((r) => r.available <= 0).length), alert: true },
    { label: 'Already on order', value: String(found.filter((r) => r.openOrders.length > 0).length) },
    { label: 'Quantity to order', value: orderTotals(toOrder), wide: true },
  ];

  return (
    <div style={{ paddingBottom: 24 }}>
      <PageHeader
        icon={<StockOutlined />}
        title="Low Stock / Reorder"
        extra={<Space wrap size={8}>
          <Button icon={<FileExcelOutlined />} disabled={!visible.length} onClick={() => runExport(downloadReorderExcel)}>Export Excel</Button>
          <Button icon={<FilePdfOutlined />} disabled={!visible.length} onClick={() => runExport(downloadReorderPdf)}>Export PDF</Button>
          <Button icon={<PrinterOutlined />} disabled={!visible.length} onClick={() => runExport(printReorder)}>Print View</Button>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>Refresh</Button>
        </Space>}
      />
      <div style={{ padding: '0 24px', display: 'flex', flexDirection: 'column', gap: token.marginLG }}>
        {viewSwitch}

        <div style={{
          display: 'flex', flexWrap: 'wrap', gap: '16px 40px', padding: '18px 24px', borderRadius: token.borderRadiusLG,
          background: token.colorBgContainer, border: `1px solid ${token.colorBorderSecondary}`,
        }}>
          {figures.map((f) => (
            <div key={f.label} style={{ flex: f.wide ? '2 1 260px' : '1 1 120px', minWidth: 0 }}>
              <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {f.label}
              </div>
              <div style={{
                fontSize: f.wide ? token.fontSizeLG : token.fontSizeHeading3, fontWeight: 700, lineHeight: 1.5, fontVariantNumeric: 'tabular-nums',
                color: f.alert && f.value !== '0' ? token.colorErrorText : token.colorText,
              }}>{f.value}</div>
            </div>
          ))}
        </div>

        <div>
          <StoreFilterBar
            loading={loading}
            fields={[
              {
                key: 'divisionId', label: 'Division', icon: <ApartmentOutlined />, allLabel: 'All Divisions', clears: ['storeId'],
                required: locked, disabled: locked,
                options: divisions.map((d) => ({ value: d.id, label: d.name })), value: filters.divisionId,
              },
              {
                key: 'storeId', label: 'Store', icon: <ShopOutlined />, allLabel: 'All Stores',
                options: (draft) => stores.filter((s) => !s.divisionId || (draft.divisionId
                  ? s.divisionId === draft.divisionId : divisions.some(d => d.id === s.divisionId)))
                  .map((s) => ({ value: s.id, label: `${s.storeName} · [${s.storeCode}]` })),
                value: filters.storeId,
              },
              {
                key: 'supplierId', label: 'Preferred Supplier', icon: <TeamOutlined />, allLabel: 'All Suppliers',
                options: [{ value: UNLINKED, label: 'No preferred supplier' },
                  ...parties.suppliers.map((p) => ({ value: p.id, label: partyLabel(p) }))],
                value: filters.supplierId,
              },
            ]}
            search={{ label: 'Search', placeholder: 'Item, code, supplier or document', value: search }}
            onApply={(values, text) => {
              setSearch(text);
              // Search works on the loaded rows. Only a changed filter asks the server again.
              const next = locked ? { ...values, divisionId: initialDivisionId } : values;
              if (JSON.stringify(next) !== JSON.stringify(filters)) setFilters(next);
            }}
          />

          {loadError && (
            <Alert type="error" showIcon style={{ marginBottom: token.margin }} message={loadError}
              action={<Button size="small" onClick={() => void load()}>Try again</Button>} />
          )}

          <Card styles={{ body: { padding: 20 } }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: token.margin }}>
              <PillSwitch<View> label="Low stock view" value={view} onChange={setView} options={[
                { value: 'TO_ORDER', label: `To Order (${toOrder.length})` },
                { value: 'ON_ORDER', label: `On Order (${found.filter((r) => inView(r, 'ON_ORDER')).length})` },
                { value: 'ALL', label: `All Low Stock (${found.length})` },
              ]} />
              {canCreate && <Space wrap size={12}>
                <span aria-live="polite" style={{ color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {selected.length
                    ? <><strong style={{ color: token.colorText }}>{selected.length} selected</strong> · {orderTotals(selected)}
                      {selectedStores.length === 1 && requiredText(selected)}</>
                    : 'Select items to order'}
                </span>
                <Dropdown trigger={['click']} disabled={selectedStores.length < 2 || loading || !partiesReady} menu={{ items: [{
                  key: 'stores', type: 'group', label: 'Each store needs its own requisition',
                  children: selectedStores.map((list) => ({
                    key: list[0].storeId, icon: <ShopOutlined />,
                    label: `${list[0].storeName} (${list.length} ${list.length === 1 ? 'item' : 'items'}${requiredText(list)})`,
                    onClick: () => void openRequisition(list),
                  })),
                }] }}>
                  <Button type="primary" icon={<FileAddOutlined />} disabled={!selected.length || loading || !partiesReady}
                    onClick={selectedStores.length === 1 ? () => void openRequisition(selectedStores[0]) : undefined}>
                    Generate Purchase Requisition (PR){selectedStores.length > 1 && <DownOutlined />}
                  </Button>
                </Dropdown>
              </Space>}
            </div>
            <Table<ReorderRow>
              rowKey="key" columns={columns} dataSource={visible} loading={loading} size="middle" scroll={{ x: 1525 }}
              rowSelection={canCreate ? {
                selectedRowKeys: selected.map((r) => r.key),
                // Keep rows selected in another view or page.
                preserveSelectedRowKeys: true,
                onChange: setSelectedKeys,
                getCheckboxProps: (row) => ({ disabled: quantityOf(row) <= 0, 'aria-label': `Select ${row.itemName}` }),
              } : undefined}
              pagination={{ defaultPageSize: 50, showSizeChanger: true, pageSizeOptions: [20, 50, 100], showTotal: (n) => `${n} items` }}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={
                loadError ? 'Nothing to show until the list loads.'
                  : rows.length ? 'No items in this view match your search.'
                    : 'Every item with a reorder level has enough stock.'} /> }}
            />
            {itemsWithoutLevel > 0 && !loadError && (
              <div style={{ marginTop: token.margin, color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
                {formatQty(itemsWithoutLevel)} store items have no reorder level, so they never appear here.
                <Button type="link" size="small" onClick={() => navigate('/store/items')}>Set levels in Store Items</Button>
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
