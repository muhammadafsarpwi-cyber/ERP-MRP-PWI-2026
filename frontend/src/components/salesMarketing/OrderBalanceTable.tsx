/* ─────────────────────────────────────────────────────────────────────────────
 * OrderBalanceTable — Customer & Sales Order (SOC) balance status: ordered,
 * dispatched and remaining quantity for each order placed in the period.
 * Search and status filtering happen locally on the already loaded summary.
 * ──────────────────────────────────────────────────────────────────────────── */

import { addPacks } from './salesPackaging';
import React, { useMemo, useState } from 'react';
import { Input, Progress, Segmented, Table, theme, type TableColumnsType } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { fgNote } from './fgReadiness';
import {
  divisionsOf,
  formatInt,
  formatPct,
  qtyParts,
  type DashboardSummary,
  type DivisionCode,
  type OrderBalanceRec,
} from './salesMarketingData';

type StatusFilter = 'all' | 'pending' | 'completed';

const DIVISION_LABEL: Record<DivisionCode, string> = { SPI: 'Spoke', CCD: 'Control Cable', OTHER: 'Other' };

const QtyCell: React.FC<{ qty: number; packs: number | null; division: DivisionCode; strong?: boolean; color?: string }> = ({ qty, packs, division, strong, color }) => {
  const { token } = theme.useToken();
  if (division === 'OTHER') return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatInt(qty)}</span>;
  const p = qtyParts(qty, division, packs);
  return (
    <div style={{ fontVariantNumeric: 'tabular-nums', textAlign: 'right', lineHeight: 1.25 }}>
      <div style={{ fontWeight: strong ? 700 : 600, color }}>
        {p.qty} {p.unit}
      </div>
      <div style={{ fontSize: 11, color: token.colorTextTertiary }}>{p.pack}</div>
    </div>
  );
};

const StatusPill: React.FC<{ completed: boolean }> = ({ completed }) => {
  const { token } = theme.useToken();
  return (
    <span
      style={{
        display: 'inline-block',
        padding: '1px 10px',
        borderRadius: 12,
        fontSize: token.fontSizeSM,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        color: completed ? token.colorSuccessText : token.colorWarningText,
        background: completed ? token.colorSuccessBg : token.colorWarningBg,
        border: `1px solid ${completed ? token.colorSuccessBorder : token.colorWarningBorder}`,
      }}
    >
      {completed ? 'Completed' : 'Balance Pending'}
    </span>
  );
};

const OrderBalanceTable: React.FC<{ summary: DashboardSummary }> = ({ summary }) => {
  const { token } = theme.useToken();
  const [status, setStatus] = useState<StatusFilter>('pending');
  const [search, setSearch] = useState('');

  const all = summary.orderBalances;
  const counts = useMemo(
    () => ({ all: all.length, pending: all.filter((o) => !o.completed).length, completed: all.filter((o) => o.completed).length }),
    [all],
  );

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((o) => {
      if (status === 'pending' && o.completed) return false;
      if (status === 'completed' && !o.completed) return false;
      if (!q) return true;
      return o.number.toLowerCase().includes(q) || o.customerName.toLowerCase().includes(q);
    });
  }, [all, status, search]);

  // Totals per division unit: GRS and M are shown side by side, never added.
  const totals = useMemo(() => {
    const codes = divisionsOf(summary.divisionKey);
    return codes
      .map((code) => {
        const list = rows.filter((r) => r.division === code);
        return {
          code,
          count: list.length,
          ordered: list.reduce((s, r) => s + r.orderedQty, 0),
          orderedPacks: list.reduce<number | null>((sum, row) => addPacks(sum, row.orderedPacks), 0),
          dispatched: list.reduce((s, r) => s + r.dispatchedQty, 0),
          dispatchedPacks: list.reduce<number | null>((sum, row) => addPacks(sum, row.dispatchedPacks), 0),
          balance: list.reduce((s, r) => s + r.balanceQty, 0),
          balancePacks: list.reduce<number | null>((sum, row) => addPacks(sum, row.balancePacks), 0),
        };
      })
      .filter((t) => t.count > 0 || codes.length === 1);
  }, [rows, summary.divisionKey]);

  const columns: TableColumnsType<OrderBalanceRec> = [
    {
      title: 'Sales Order (SOC)',
      dataIndex: 'number',
      key: 'number',
      width: 150,
      sorter: (a, b) => a.number.localeCompare(b.number),
      render: (v: string) => <span style={{ fontWeight: 600 }}>{v || '—'}</span>,
    },
    {
      title: 'Order Date',
      dataIndex: 'date',
      key: 'date',
      width: 116,
      sorter: (a, b) => a.date.localeCompare(b.date),
      render: (v: string) => (v ? dayjs(v).format('DD MMM YYYY') : '—'),
    },
    {
      title: 'Customer',
      dataIndex: 'customerName',
      key: 'customerName',
      ellipsis: true,
      sorter: (a, b) => a.customerName.localeCompare(b.customerName),
    },
    ...(summary.divisionKey === 'ALL'
      ? [
          {
            title: 'Division',
            dataIndex: 'division',
            key: 'division',
            width: 124,
            filters: [
              { text: 'Spoke', value: 'SPI' },
              { text: 'Control Cable', value: 'CCD' },
            ],
            onFilter: (value: React.Key | boolean, r: OrderBalanceRec) => r.division === value,
            render: (v: DivisionCode) => DIVISION_LABEL[v],
          },
        ]
      : []),
    {
      title: 'Ordered Qty',
      key: 'ordered',
      align: 'right',
      width: 140,
      sorter: (a, b) => a.orderedQty - b.orderedQty,
      render: (_, r) => <QtyCell qty={r.orderedQty} packs={r.orderedPacks} division={r.division} />,
    },
    {
      title: 'Dispatched Qty',
      key: 'dispatched',
      align: 'right',
      width: 140,
      sorter: (a, b) => a.dispatchedQty - b.dispatchedQty,
      render: (_, r) => <QtyCell qty={r.dispatchedQty} packs={r.dispatchedPacks} division={r.division} color={token.colorSuccessText} />,
    },
    {
      title: 'Remaining Balance Qty',
      key: 'balance',
      align: 'right',
      width: 160,
      sorter: (a, b) => a.balanceQty - b.balanceQty,
      render: (_, r) => (
        <QtyCell
          qty={r.balanceQty} packs={r.balancePacks}
          division={r.division}
          strong
          color={r.balanceQty > 0 ? token.colorWarningText : token.colorTextTertiary}
        />
      ),
    },
    {
      title: 'Ready FG Status',
      dataIndex: 'readiness',
      width: 145,
      render: (status: OrderBalanceRec['readiness']) => {
        const [color, background] = status === 'Ready in FG' ? [token.colorSuccessText, token.colorSuccessBg]
          : status === 'Partial FG' ? [token.gold8, token.gold1]
          : status === 'Short in FG' ? [token.colorErrorText, token.colorErrorBg]
          : [token.colorTextSecondary, token.colorFillTertiary];
        return <span style={{ display: 'inline-block', color, background, padding: '2px 10px',
          borderRadius: token.borderRadiusLG * 2, fontWeight: 600, fontSize: token.fontSizeSM }}>{status}</span>;
      },
    },
    {
      title: 'Fulfilled',
      key: 'fulfilled',
      width: 130,
      sorter: (a, b) => a.fulfilledPct - b.fulfilledPct,
      render: (_, r) => (
        <div style={{ minWidth: 96 }}>
          <div style={{ fontSize: 11, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatPct(r.fulfilledPct)}</div>
          <Progress
            percent={Number(r.fulfilledPct.toFixed(1))}
            showInfo={false}
            size="small"
            strokeColor={r.completed ? token.colorSuccess : token.colorPrimary}
            style={{ margin: 0 }}
          />
        </div>
      ),
    },
    {
      title: 'Status',
      key: 'status',
      width: 140,
      render: (_, r) => <StatusPill completed={r.completed} />,
    },
  ];

  const qtyCols = summary.divisionKey === 'ALL' ? 4 : 3;

  return (
    <div
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: token.paddingMD,
        boxShadow: token.boxShadowTertiary,
        display: 'flex',
        flexDirection: 'column',
        gap: token.marginSM,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>Customer & Sales Order (SOC) Balance Status</div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            Orders placed {summary.period.label} · {fgNote}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Input
            allowClear
            size="small"
            prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
            placeholder="Search customer or SOC"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 220 }}
          />
          <Segmented
            size="small"
            value={status}
            onChange={(v) => setStatus(v as StatusFilter)}
            options={[
              { label: `All (${counts.all})`, value: 'all' },
              { label: `Balance Pending (${counts.pending})`, value: 'pending' },
              { label: `Completed (${counts.completed})`, value: 'completed' },
            ]}
          />
        </div>
      </div>
      <Table<OrderBalanceRec>
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={rows}
        pagination={{ pageSize: 10, size: 'small', showSizeChanger: false, hideOnSinglePage: true }}
        scroll={{ x: 1350 }}
        locale={{ emptyText: status === 'pending' ? 'No orders with a remaining balance' : 'No orders match these filters' }}
        summary={() =>
          rows.length === 0 ? null : (
            <>
              {totals.map((t) => (
                <Table.Summary.Row key={t.code} style={{ background: token.colorFillQuaternary }}>
                  <Table.Summary.Cell index={0} colSpan={qtyCols}>
                    <strong>
                      Total {DIVISION_LABEL[t.code]} · {formatInt(t.count)} orders
                    </strong>
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={qtyCols} align="right">
                    <QtyCell qty={t.ordered} packs={t.orderedPacks} division={t.code} strong />
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={qtyCols + 1} align="right">
                    <QtyCell qty={t.dispatched} packs={t.dispatchedPacks} division={t.code} strong color={token.colorSuccessText} />
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={qtyCols + 2} align="right">
                    <QtyCell qty={t.balance} packs={t.balancePacks} division={t.code} strong color={token.colorWarningText} />
                  </Table.Summary.Cell>
                  <Table.Summary.Cell index={qtyCols + 3} colSpan={2}>
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {formatPct(t.ordered > 0 ? Math.min(100, ((t.ordered - t.balance) / t.ordered) * 100) : null)} fulfilled
                    </strong>
                  </Table.Summary.Cell>
                </Table.Summary.Row>
              ))}
            </>
          )
        }
      />
    </div>
  );
};

export default OrderBalanceTable;
