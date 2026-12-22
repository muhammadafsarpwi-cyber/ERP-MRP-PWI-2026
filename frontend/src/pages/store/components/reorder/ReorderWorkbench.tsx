import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Card, Empty, InputNumber, Space, Table, Tag, Tooltip, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  ApartmentOutlined, FileAddOutlined, FileExcelOutlined, FilePdfOutlined, PrinterOutlined, ReloadOutlined, ShopOutlined,
  StockOutlined, TeamOutlined, UserOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { useNavigate } from 'react-router-dom';
import PageHeader from '../../../../components/shared/PageHeader';
import { usePermission } from '../../../../hooks/usePermission';
import apiService from '../../../../services/api';
import StoreFilterBar, { type StoreFilterValues } from '../StoreFilterBar';
import PartyBadges from './PartyBadges';
import PillSwitch from './PillSwitch';
import ReorderRequisitionSheet, { type ReorderSelection } from './ReorderRequisitionSheet';
import StockLevelBar from './StockLevelBar';
import {
  describeOpenOrder, errorText, fetchParties, fetchWorkbench, formatQty, formatTotals, partyLabel, totalsByUnit, UNLINKED,
  type Parties, type ReorderRow,
} from './reorderData';
import { downloadReorderExcel, downloadReorderPdf, printReorder } from './reorderExport';

type View = 'TO_ORDER' | 'ON_ORDER' | 'ALL';
interface StoreOption { id: string; storeCode: string; storeName: string; divisionId?: string | null; status?: string }
interface DivisionOption { id: string; name: string }

const inView = (row: ReorderRow, view: View) => view === 'ALL'
  || (view === 'ON_ORDER' ? row.openOrders.length > 0 : row.openOrders.length === 0 && !row.hold);

export default function ReorderWorkbench({ viewSwitch }: { viewSwitch?: React.ReactNode }) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const { can } = usePermission();
  const canCreate = can('procurement.requisition.create');

  const [rows, setRows] = useState<ReorderRow[]>([]);
  const [itemsWithoutLevel, setItemsWithoutLevel] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [filters, setFilters] = useState<StoreFilterValues>({});
  const [search, setSearch] = useState('');
  const [view, setView] = useState<View>('TO_ORDER');
  const [selectedKeys, setSelectedKeys] = useState<React.Key[]>([]);
  /** Edited order quantities. A row that is not here uses its suggested quantity. */
  const [edited, setEdited] = useState<Record<string, number | null>>({});
  const [selection, setSelection] = useState<ReorderSelection[] | null>(null);

  const [stores, setStores] = useState<StoreOption[]>([]);
  const [divisions, setDivisions] = useState<DivisionOption[]>([]);
  const [parties, setParties] = useState<Parties>({ suppliers: [], customers: [] });
  const [partiesReady, setPartiesReady] = useState(false);

  useEffect(() => {
    apiService.get<StoreOption[]>('/store/stores')
      .then((res) => setStores((Array.isArray(res) ? res : []).filter((s) => !s.status || s.status === 'ACTIVE')))
      .catch(() => setStores([]));
    apiService.get<{ data: DivisionOption[] }>('/divisions', { limit: 100, status: 'ACTIVE' })
      .then((res) => setDivisions(res?.data || []))
      .catch(() => setDivisions([]));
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
  const orderTotals = (list: ReorderRow[]) =>
    formatTotals(totalsByUnit(list.map((r) => ({ quantity: quantityOf(r), uomCode: r.uomCode }))));

  const filterText = () => {
    const party = (list: Parties['suppliers'], id: string, none: string) =>
      (id === UNLINKED ? none : list.find((p) => p.id === id)?.name || id);
    return [
      filters.divisionId && `Division: ${divisions.find((d) => d.id === filters.divisionId)?.name || filters.divisionId}`,
      filters.storeId && `Store: ${stores.find((s) => s.id === filters.storeId)?.storeName || filters.storeId}`,
      filters.supplierId && `Supplier: ${party(parties.suppliers, filters.supplierId, 'No preferred supplier')}`,
      filters.customerId && `Customer: ${party(parties.customers, filters.customerId, 'No linked customer')}`,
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
      title: 'Stock Level', key: 'level', width: 310,
      sorter: (a, b) => a.available / (a.targetStock || 1) - b.available / (b.targetStock || 1),
      render: (_, row) => <>
        <StockLevelBar row={row} orderQuantity={quantityOf(row)} />
        {row.reserved > 0 && (
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
            {formatQty(row.onHand)} on hand, {formatQty(row.reserved)} reserved
          </div>
        )}
        {row.hasTarget && row.targetStock < row.reorderLevel && (
          <div style={{ fontSize: token.fontSizeSM, color: token.colorWarningText }}>
            Target is below the reorder level. Correct it in Store Items.
          </div>
        )}
      </>,
    },
    {
      title: 'Suggested Order', key: 'suggested', width: 140, align: 'right',
      render: (_, row) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatQty(row.suggestedQuantity)} {row.uomCode}</span>,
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
                options: divisions.map((d) => ({ value: d.id, label: d.name })), value: filters.divisionId,
              },
              {
                key: 'storeId', label: 'Store', icon: <ShopOutlined />, allLabel: 'All Stores',
                options: (draft) => stores.filter((s) => !draft.divisionId || !s.divisionId || s.divisionId === draft.divisionId)
                  .map((s) => ({ value: s.id, label: `${s.storeName} · [${s.storeCode}]` })),
                value: filters.storeId,
              },
              {
                key: 'supplierId', label: 'Preferred Supplier', icon: <TeamOutlined />, allLabel: 'All Suppliers',
                options: [{ value: UNLINKED, label: 'No preferred supplier' },
                  ...parties.suppliers.map((p) => ({ value: p.id, label: partyLabel(p) }))],
                value: filters.supplierId,
              },
              {
                key: 'customerId', label: 'Linked Customer', icon: <UserOutlined />, allLabel: 'All Customers',
                options: [{ value: UNLINKED, label: 'No linked customer' },
                  ...parties.customers.map((p) => ({ value: p.id, label: partyLabel(p) }))],
                value: filters.customerId,
              },
            ]}
            search={{ label: 'Search', placeholder: 'Item, code, supplier or document', value: search }}
            onApply={(values, text) => {
              setSearch(text);
              // Search works on the loaded rows. Only a changed filter asks the server again.
              if (JSON.stringify(values) !== JSON.stringify(filters)) setFilters(values);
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
                    ? <><strong style={{ color: token.colorText }}>{selected.length} selected</strong> · {orderTotals(selected)}</>
                    : 'Select items to order'}
                </span>
                <Button type="primary" icon={<FileAddOutlined />} disabled={!selected.length || loading || !partiesReady}
                  onClick={() => setSelection(selected.map((row) => ({ row, quantity: quantityOf(row) })))}>
                  Generate Purchase Requisition (PR)
                </Button>
              </Space>}
            </div>
            <Table<ReorderRow>
              rowKey="key" columns={columns} dataSource={visible} loading={loading} size="middle" scroll={{ x: 1340 }}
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

      <ReorderRequisitionSheet
        selection={selection}
        suppliers={parties.suppliers}
        onClose={() => setSelection(null)}
        onCreated={() => {
          // Quantities typed for the other rows stay.
          const ordered = new Set(selection?.map((s) => s.row.key));
          setEdited((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !ordered.has(key))));
          setSelectedKeys([]);
          setSelection(null);
          void load();
        }}
      />
    </div>
  );
}
