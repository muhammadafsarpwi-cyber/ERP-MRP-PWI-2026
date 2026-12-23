import React from 'react';
import { Alert, Card, Empty, Table, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { nameCode } from '../../../components/sales/SheetGuide';
import { formatSin, sinTimestamp } from '../../../utils/storeIssueExport';
import { formatDay } from './stockTransfer';
import { movementLabel, type Movement, type StockLedger, type UnitLedger } from './stockReport';

type Line = Movement | { id: 'opening'; date: string; balance: number };
const isMovement = (line: Line): line is Movement => 'transactionType' in line;

/** Opening + In − Out = Closing, read left to right like the head of a bin card. */
function Balance({ ledger }: { ledger: UnitLedger }) {
  const { token } = theme.useToken();
  const figures: [string, string, number][] = [['', 'Opening Balance', ledger.opening], ['+', 'In', ledger.totalIn],
    ['−', 'Out', ledger.totalOut], ['=', 'Closing Balance', ledger.closing]];
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginLG, marginBottom: token.marginLG }}>
    {figures.map(([sign, label, value]) => <div key={label} style={{ display: 'flex', gap: token.marginLG, alignItems: 'flex-end' }}>
      {sign && <span aria-hidden style={{ fontSize: token.fontSizeHeading4, color: token.colorTextTertiary }}>{sign}</span>}
      <div>
        <div style={{ textTransform: 'uppercase', fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary }}>{label}</div>
        <span style={{ fontSize: token.fontSizeHeading3, fontWeight: 700,
          color: value < 0 ? token.colorErrorText : sign === '=' ? token.colorPrimaryText : token.colorText }}>{formatSin(value)}</span>
        <span style={{ marginInlineStart: token.marginXXS, color: token.colorTextSecondary }}>{ledger.unit}</span>
      </div>
    </div>)}
  </div>;
}

function UnitCard({ ledger, report, showStore }: { ledger: UnitLedger; report: StockLedger; showStore: boolean }) {
  const { token } = theme.useToken();
  const { unit, closing, onHand, movements } = ledger;
  const lines: Line[] = [{ id: 'opening', date: report.dateFrom, balance: ledger.opening }, ...movements];
  const columns: ColumnsType<Line> = [
    { key: 'date', title: 'Date (PKT)', width: 130, render: (_, r) =>
      <span title={isMovement(r) ? 'Entered ' + sinTimestamp(new Date(r.enteredAt)) : undefined}>{formatDay(r.date)}</span> },
    { key: 'movement', title: 'Movement', width: 210, render: (_, r) => isMovement(r) ? movementLabel(r) : <strong>Opening Balance</strong> },
    { key: 'document', title: 'Document No.', width: 200, render: (_, r) => isMovement(r) && (r.referenceNumber || '—') },
    ...(showStore ? [{ key: 'store', title: 'Store', width: 210, render: (_: unknown, r: Line) => isMovement(r) && r.location }] : []),
    { key: 'notes', title: 'Details', ellipsis: true, render: (_, r) => isMovement(r)
      && <span title={r.notes || undefined} style={{ color: token.colorTextSecondary }}>{r.notes}</span> },
    { key: 'in', title: 'In (+)', align: 'right', width: 130, render: (_, r) => isMovement(r) && r.quantity > 0 && formatSin(r.quantity) },
    { key: 'out', title: 'Out (−)', align: 'right', width: 130, render: (_, r) => isMovement(r) && r.quantity < 0 && formatSin(-r.quantity) },
    { key: 'balance', title: `Running Balance (${unit})`, align: 'right', width: 200, render: (_, r) =>
      <strong style={{ color: r.balance < 0 ? token.colorErrorText : undefined }}>{formatSin(r.balance)}</strong> },
  ];
  const totals: Record<string, React.ReactNode> = { date: formatDay(report.dateTo), movement: 'Closing Balance',
    in: formatSin(ledger.totalIn), out: formatSin(ledger.totalOut), balance: formatSin(closing) };
  return <Card styles={{ body: { padding: token.paddingLG } }}>
    <Balance ledger={ledger} />
    {report.reachesToday && Math.abs(closing - onHand) > 0.01 && <Alert type="warning" showIcon style={{ marginBottom: token.marginLG }}
      message={`The movements close at ${formatSin(closing)} ${unit}, but the recorded stock is ${formatSin(onHand)} ${unit}. Count this item to confirm which is right.`} />}
    <Table<Line> rowKey="id" size="small" columns={columns} dataSource={lines} scroll={{ x: 1210 }}
      pagination={{ defaultPageSize: 50, hideOnSinglePage: true, showTotal: () => `${formatSin(movements.length)} movements` }}
      summary={() => <Table.Summary.Row style={{ fontWeight: 700, background: token.colorFillAlter }}>
        {columns.map((column, index) => <Table.Summary.Cell key={column.key} index={index} align={column.align}>
          {totals[String(column.key)]}</Table.Summary.Cell>)}
      </Table.Summary.Row>} />
  </Card>;
}

export default function StockLedgerView({ report, loading, showStore }: { report?: StockLedger; loading: boolean; showStore: boolean }) {
  const { token } = theme.useToken();
  if (!report) return <Card loading={loading}>
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Choose an item, then Apply Filters to open its bin card" />
  </Card>;
  return <>
    <div style={{ fontSize: token.fontSizeHeading4, fontWeight: 600 }}>{nameCode(report.item.name, report.item.code)}</div>
    {report.units.map(ledger => <UnitCard key={ledger.unit} ledger={ledger} report={report} showStore={showStore} />)}
    {!!report.units.length && <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
      Scrap records do not change usable stock, so they are not listed.
    </div>}
    {!report.units.length && <Card><Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
      description="This item has no stock or movements here up to the end date" /></Card>}
  </>;
}
