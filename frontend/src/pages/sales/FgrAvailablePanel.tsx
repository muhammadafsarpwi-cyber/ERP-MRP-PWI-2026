import React, { useMemo, useState } from 'react';
import { Card, Input, Table, Tag, Tooltip, Empty, theme } from 'antd';
import { InboxOutlined, SearchOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import { formatDecimal } from '../../utils/numberFormat';
import { SectionCaption, formatQtyParts, packUnitWord, SA_TABLE_EXPANDABLE } from './salesAnalyticsUi';
import { filterFgrRows, fgrPackUnitOf, fgrUnitOf, summarizeFgr, type FgrRow } from './fulfillmentView.util';

interface FgrAvailablePanelProps {
  rows: FgrRow[];
  loading: boolean;
  printMode?: boolean;
  showDivision?: boolean;
  /** Filter text, owned by the page so the WhatsApp report shares the same rows. */
  search?: string;
  onSearchChange?: (value: string) => void;
}

const fmt0 = (n: number) => formatDecimal(Number(n) || 0, 0);
/** Coils / cartons: exact to 2 decimals (121.5 Coils is never shown as 122). */
const fmtPack = (n: number) => formatDecimal(Number(n) || 0, 2);
const fmtParts = (parts: Parameters<typeof formatQtyParts>[0]) => formatQtyParts(parts, (n) => formatDecimal(n, 0));

/**
 * FGR Available: live ready finished goods in the FG warehouse by customer,
 * item and packing style. Rows with zero ready stock are never shown.
 */
const FgrAvailablePanel: React.FC<FgrAvailablePanelProps> = ({
  rows,
  loading,
  printMode,
  showDivision,
  search: controlledSearch,
  onSearchChange,
}) => {
  const [localSearch, setLocalSearch] = useState('');
  const search = controlledSearch ?? localSearch;
  const setSearch = onSearchChange ?? setLocalSearch;
  const visible = useMemo(() => filterFgrRows(rows, search), [rows, search]);
  const summary = useMemo(() => summarizeFgr(visible), [visible]);
  // Item-master weight per line (see applyFgrItemMasters), summed in KG.
  const totalWeightKg = useMemo(
    () => Math.round(visible.reduce((s, r) => s + (Number(r.readyWeightKg) || 0), 0) * 100) / 100,
    [visible],
  );
  const { token } = theme.useToken();
  /** Package units on screen: Coils (Control Cable), CTN (Spoke), or both in All Divisions. */
  const packUnits = useMemo(() => {
    const units = Array.from(new Set((visible.length > 0 ? visible : rows).map(fgrPackUnitOf)));
    return units.length > 0 ? units : ['CTN'];
  }, [visible, rows]);

  const columns: ColumnsType<FgrRow> = [
    {
      title: 'Customer',
      dataIndex: 'customerName',
      key: 'customerName',
      width: 220,
      render: (name: string, r) =>
        r.isSafetyStock ? (
          <Tag color="gold" style={{ fontWeight: 700, margin: 0 }}>
            {name}
          </Tag>
        ) : (
          <span style={{ fontWeight: 700 }}>{name}</span>
        ),
    },
    ...(showDivision
      ? [
          {
            title: 'Division',
            dataIndex: '__divisionName',
            key: '__divisionName',
            width: 150,
            render: (d: string) => d || '—',
          },
        ]
      : []),
    {
      title: 'SOC #',
      dataIndex: 'socNo',
      key: 'socNo',
      width: 150,
      render: (soc: string | null) =>
        soc ? (
          <Tag color="purple" style={{ fontWeight: 600, margin: 0 }}>
            {soc}
          </Tag>
        ) : (
          <span style={{ color: 'var(--inv-text-muted, #94a3b8)' }}>Not tagged</span>
        ),
    },
    {
      title: 'Item',
      key: 'item',
      width: 300,
      render: (_: unknown, r) => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Tag color="geekblue" style={{ fontWeight: 700, margin: 0, width: 'fit-content' }}>
            {r.itemCode || '—'}
          </Tag>
          <span style={{ fontSize: 12 }}>{r.itemName || '—'}</span>
        </div>
      ),
    },
    {
      title: 'Packing Style',
      dataIndex: 'packingStyle',
      key: 'packingStyle',
      width: 230,
      render: (style: string, r) => (
        <Tooltip title={r.batchNos.length ? `Batches: ${r.batchNos.join(', ')}` : 'No packing batch recorded'}>
          <Tag color={style === 'Not recorded' ? 'default' : 'orange'} style={{ fontWeight: 600, margin: 0 }}>
            {style}
          </Tag>
        </Tooltip>
      ),
    },
    {
      title: `Ready ${packUnits.join(' / ')}`,
      dataIndex: 'readyCartons',
      key: 'readyCartons',
      align: 'right',
      width: 110,
      sorter: (a, b) => a.readyCartons - b.readyCartons,
      render: (n: number, r) => {
        const short = Number(r.shortfallCartons) || 0;
        const pack = fgrPackUnitOf(r);
        return (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 2 }}>
            <span style={{ fontWeight: 700 }}>{n > 0 ? `${fmtPack(n)} ${pack}` : '—'}</span>
            {short > 0 && (
              <Tooltip
                title={`Daily Packing Entry shows ${fmtPack(n + short)} ${pack} packed and not dispatched, but the warehouse balance holds ${fmtPack(short)} ${pack} (${fmt0(Number(r.shortfallQty) || 0)} ${fgrUnitOf(r)}) less. Usually another order's delivery took these ${packUnitWord(pack).toLowerCase()}.`}
              >
                <Tag color="orange" style={{ margin: 0, fontSize: 10.5, fontWeight: 700 }}>
                  {fmtPack(short)} {pack} short in warehouse
                </Tag>
              </Tooltip>
            )}
          </div>
        );
      },
    },
    {
      title: 'Ready Qty',
      dataIndex: 'readyQty',
      key: 'readyQty',
      align: 'right',
      width: 140,
      sorter: (a, b) => a.readyQty - b.readyQty,
      render: (n: number, r) => (
        <span style={{ fontWeight: 800, color: '#0d9488' }}>
          {fmt0(n)} {fgrUnitOf(r)}
        </span>
      ),
    },
    {
      title: 'Packed Since',
      dataIndex: 'oldestPackedAt',
      key: 'oldestPackedAt',
      width: 120,
      render: (d: string | null) => (d ? dayjs(d).format('DD MMM YYYY') : '—'),
    },
  ];

  return (
    <div>
      <SectionCaption>Live Ready Finished Goods (FGR) by Customer, Item and Packing Style</SectionCaption>
      <Card size="small" style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 240 }}>
            <InboxOutlined style={{ fontSize: 26, color: '#0d9488' }} />
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.5, color: token.colorTextSecondary }}>
                TOTAL READY FGR STOCK
              </div>
              <div style={{ fontSize: 22, fontWeight: 800, color: '#0d9488', lineHeight: 1.2 }}>{fmtParts(summary.total)}</div>
              <div style={{ fontSize: 11, color: 'var(--inv-text-muted, #94a3b8)' }}>
                {formatQtyParts(summary.packages.length > 0 ? summary.packages : [{ unit: packUnits[0], qty: 0 }], fmtPack)} · Total Weight:{' '}
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatDecimal(totalWeightKg, 2)} KG</span> · {visible.length} lines · {summary.customers} customers / stock groups
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, flex: 1 }}>
            {summary.byStyle.map((s) => (
              <Tag
                key={s.style}
                color={s.style === 'Not recorded' ? 'default' : 'orange'}
                style={{ margin: 0, padding: '3px 8px', fontSize: 12 }}
              >
                <strong>{s.style}:</strong> {fmtParts(s.total)}
                {s.cartons > 0 ? ` (${formatQtyParts(s.packages, fmtPack)})` : ''}
              </Tag>
            ))}
          </div>
        </div>
        <div style={{ fontSize: 11, color: 'var(--inv-text-muted, #94a3b8)', marginTop: 8 }}>
          Live warehouse FG balance, split by Daily Packing Entry batches. Dispatches are taken from the oldest batches
          first. Stock without a packing batch is shown as Safety Stock / Unassigned. Batches waiting for nipples are not
          included.
        </div>
      </Card>

      <Card
        size="small"
        title={
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="Filter by Customer, Item, or Packing Style..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ maxWidth: 420 }}
            aria-label="Filter FGR Available"
          />
        }
      >
        <Table<FgrRow>
          expandable={SA_TABLE_EXPANDABLE}
          dataSource={visible}
          columns={columns}
          rowKey={(r) => `${r.__divisionId || ''}_${r.socNo || 'SAFETY'}_${r.itemId}_${r.packingStyle}`}
          loading={loading}
          size="small"
          scroll={{ x: 'max-content' }}
          pagination={printMode ? false : { pageSize: 50, showSizeChanger: true }}
          locale={{ emptyText: <Empty description="No ready finished goods stock" /> }}
        />
      </Card>
    </div>
  );
};

export default FgrAvailablePanel;
