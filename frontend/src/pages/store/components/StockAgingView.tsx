import React from 'react';
import { Button, Card, Table, Tag, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { StorePillTrack } from '../../../components/storeDashboard/StoreWatchlist';
import { nameCode } from '../../../components/sales/SheetGuide';
import { formatSin } from '../../../utils/storeIssueExport';
import { buckets, day, idleBasis, pricedValue, quantityTotals, type AgingRow, type Bucket } from './stockReport';

type Props = {
  /** Every row the filters allow. The status pills narrow them. */
  rows: AgingRow[]; status: Bucket | 'ALL'; setStatus: (status: Bucket | 'ALL') => void;
  /** Whether the user may see stock values. Without them the groups compare item counts. */
  costs: boolean; loading: boolean; openLedger: (row: AgingRow) => void;
};

export const inBucket = (rows: AgingRow[], status: Bucket | 'ALL') => status === 'ALL' ? rows : rows.filter(r => r.bucket === status);

export default function StockAgingView({ rows, status, setStatus, costs, loading, openLedger }: Props) {
  const { token } = theme.useToken();
  const tones: Record<Bucket, string> = { ACTIVE: token.colorSuccess, SLOW: token.colorWarningBorder,
    STAGNANT: token.colorWarning, DEAD: token.colorError };
  const total = costs ? pricedValue(rows) : rows.length;
  const groups = buckets.map(b => {
    const list = inBucket(rows, b.key);
    return { ...b, count: list.length, size: costs ? pricedValue(list) : list.length,
      unpriced: costs ? list.filter(r => r.value == null).length : 0 };
  });
  const shown = inBucket(rows, status);
  const small: React.CSSProperties = { fontSize: token.fontSizeSM, color: token.colorTextSecondary };
  const columns: ColumnsType<AgingRow> = [
    { key: 'item', title: 'Item', width: 320, sorter: (a, b) => a.itemName.localeCompare(b.itemName), render: (_, r) =>
      <Button type="link" title="Open the bin card" onClick={() => openLedger(r)}
        style={{ padding: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'start', fontWeight: 600 }}>{nameCode(r.itemName, r.itemCode)}</Button> },
    { key: 'store', title: 'Store', dataIndex: 'location', width: 210 },
    { key: 'quantity', title: 'Current Stock', align: 'right', width: 170, render: (_, r) => <><strong>{formatSin(r.quantity)}</strong> {r.unit}</> },
    { key: 'moved', title: 'Last Movement (PKT)', width: 170, render: (_, r) => day(r.lastMovement),
      sorter: (a, b) => (a.lastMovement || '').localeCompare(b.lastMovement || '') },
    { key: 'since', title: 'Idle Since (PKT)', width: 200, render: (_, r) => <>{day(r.idleSince)}{r.idleSince && <div style={small}>{idleBasis(r)}</div>}</> },
    { key: 'days', title: 'Days Idle', align: 'right', width: 110, sorter: (a, b) => (a.daysIdle ?? -1) - (b.daysIdle ?? -1),
      render: (_, r) => <strong>{r.daysIdle == null ? '—' : formatSin(r.daysIdle)}</strong> },
    { key: 'status', title: 'Status', width: 130, render: (_, r) => r.bucket && <Tag style={{ borderRadius: 999, fontWeight: 600,
      color: token.colorText, background: token.colorFillAlter, borderColor: tones[r.bucket] }}>{buckets.find(b => b.key === r.bucket)?.label}</Tag> },
    { key: 'value', title: 'Stock Value (PKR)', hidden: !costs, align: 'right', width: 170, sorter: (a, b) => (a.value ?? -1) - (b.value ?? -1),
      render: (_, r) => r.value == null ? <span style={small}>No cost</span> : <strong>{formatSin(r.value)}</strong> },
  ];
  const visible = columns.filter(c => !c.hidden);
  const totals: Record<string, React.ReactNode> = { item: 'Total', quantity: quantityTotals(shown), value: formatSin(pricedValue(shown)) };
  return <>
    <Card loading={loading} styles={{ body: { padding: token.paddingLG } }}>
      <div aria-hidden style={{ display: 'flex', gap: 2, height: 12, borderRadius: token.borderRadius, overflow: 'hidden',
        background: token.colorFillSecondary, marginBottom: token.marginLG }}>
        {groups.map(g => g.size > 0 && <div key={g.key} style={{ flex: `${g.size} 0 0`, minWidth: 4, background: tones[g.key] }} />)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: token.marginLG }}>
        {groups.map(g => <div key={g.key}>
          <div style={{ display: 'flex', alignItems: 'center', gap: token.marginXS, textTransform: 'uppercase', fontWeight: 600, ...small }}>
            <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: tones[g.key] }} />{g.label} · {g.days}
          </div>
          <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700 }}>{costs ? 'PKR ' + formatSin(Math.round(g.size)) : formatSin(g.count) + ' items'}</div>
          <div style={{ color: token.colorTextSecondary }}>
            {[costs && formatSin(g.count) + ' items', total > 0 && `${(g.size / total * 100).toFixed(1)}% of ${costs ? 'value' : 'items'}`]
              .filter(Boolean).join(' · ')}
            {g.unpriced > 0 && ` · ${formatSin(g.unpriced)} without cost`}
          </div>
        </div>)}
      </div>
    </Card>
    <Card styles={{ body: { padding: token.paddingMD } }}>
      <div style={{ overflowX: 'auto', paddingBottom: token.paddingMD }}>
        <StorePillTrack label="Stock aging status">
          {[{ key: 'ALL' as const, label: 'All Stock', count: rows.length }, ...groups].map(g =>
            <button key={g.key} type="button" aria-pressed={status === g.key} onClick={() => setStatus(g.key)}>
              {g.label} · {formatSin(g.count)}</button>)}
        </StorePillTrack>
      </div>
      <Table<AgingRow> rowKey={r => r.itemId + r.locationId + r.unit} size="small" columns={visible} dataSource={shown} loading={loading}
        scroll={{ x: 1480 }} pagination={{ defaultPageSize: 20, showTotal: n => formatSin(n) + ' stock lines' }}
        summary={() => <Table.Summary.Row style={{ fontWeight: 700, background: token.colorFillAlter }}>
          {visible.map((column, index) => <Table.Summary.Cell key={column.key} index={index} align={column.align}>
            {totals[String(column.key)]}</Table.Summary.Cell>)}
        </Table.Summary.Row>} />
      <div style={small}>
        Days idle count from the last issue, production use or dispatch. Stock received after the item ran out counts from the day it arrived.
        Transfers and adjustments do not reset the count.
      </div>
    </Card>
  </>;
}
