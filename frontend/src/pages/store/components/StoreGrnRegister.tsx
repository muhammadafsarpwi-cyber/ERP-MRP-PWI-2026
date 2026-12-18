import React from 'react';
import { Button, Card, Col, Row, Space, Tag, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { ArrowRightOutlined } from '@ant-design/icons';
import { formatSin } from '../../../utils/storeIssueExport';
import type { VoucherReport } from '../../../utils/storeVoucherExport';
import { amount, pktDay, quantities, valueOf, type Voucher } from './storeVoucherData';
import { pretty, VoucherItems } from './StoreVoucherDetails';

export const unposted = (row: Voucher) => !['POSTED', 'CANCELLED', 'REJECTED'].includes(row.status);

function mostFrequent(names: string[]) {
  const counts = new Map<string, number>();
  for (const name of names) if (name !== '—') counts.set(name, (counts.get(name) || 0) + 1);
  return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0];
}

export function GrnSpotlights({ rows, busy }: { rows: Voucher[]; busy: boolean }) {
  const { token } = theme.useToken();
  const posted = rows.filter(r => r.status === 'POSTED');
  const month = pktDay().slice(0, 7);
  const current = posted.filter(r => r.date.startsWith(month));
  const top = mostFrequent(posted.map(r => r.party));
  const destination = mostFrequent(posted.filter(r => !top || r.party === top[0]).map(r => r.store));
  const total = (list: Voucher[]) => !list.length ? '0' : list.some(r => r.missing) ? 'Unavailable'
    : amount(valueOf(list.flatMap(r => r.lines)));
  const count = posted.some(r => r.missing) ? 'Line count unavailable'
    : formatSin(posted.reduce((n, r) => n + r.lines.length, 0)) + ' received lines';
  const cards = [
    ['Total Received Value (PKR)', total(posted), count + ' · Posted'],
    ['GRN Vouchers', formatSin(posted.length) + ' Posted', formatSin(rows.filter(unposted).length) + ' Draft / Unposted'],
    ['This Month Receipts', 'PKR ' + total(current), formatSin(current.length) + ' posted receipts · ' + month],
    ['Top Supplier / Store', top?.[0] || '—', top || destination
      ? (destination?.[0] || 'Store unavailable') + (top ? ' · ' + formatSin(top[1]) + ' supplier receipts' : '')
      : 'No ranked receipts'],
  ];
  return <Row gutter={[24, 24]}>
    {cards.map(([label, value, caption], i) => {
      const background = [token.colorPrimary, token.colorBgSpotlight][i] || token.colorBgContainer;
      const muted = i < 2 ? token.colorTextLightSolid : token.colorTextSecondary;
      return <Col key={label} xs={24} sm={12} xl={6}>
        <Card style={{ height: '100%', background, borderColor: i < 2 ? background : token.colorBorderSecondary,
          fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
          <div style={{ fontSize: token.fontSizeSM, color: muted, fontWeight: 600, textTransform: 'uppercase' }}>{label}</div>
          <div style={{ color: i < 2 ? token.colorTextLightSolid : token.colorText, fontWeight: 700,
            fontSize: i === 3 || value.length > 15 ? token.fontSizeHeading4 : token.fontSizeHeading3,
            marginBlock: token.marginXS }}>{busy ? '…' : value}</div>
          <span style={{ color: muted }}>{busy ? 'Loading receipts…' : caption}</span>
        </Card>
      </Col>;
    })}
  </Row>;
}

export function grnColumns(view: (id: string) => void): ColumnsType<Voucher> {
  return [
    { key: 'number', title: 'Receipt Code', width: 165, align: 'left', render: (_, r) =>
      <Button type="link" style={{ padding: 0, fontWeight: 700 }} onClick={() => view(r.id)}>{r.grn?.code}</Button> },
    { key: 'reference', title: 'PR & PO Reference', width: 192, align: 'left', render: (_, { grn }) =>
      <Space direction="vertical" size={2} align="start">
        {grn?.pr && <Tag>PR · {grn.pr}</Tag>}
        {grn?.po && <Tag>{grn.pr && <ArrowRightOutlined />} PO · {grn.po}</Tag>}
        {!grn?.pr && !grn?.po && '—'}
      </Space> },
    { key: 'party', title: 'Supplier & Store', width: 190, align: 'left', render: (_, r) =>
      <div style={{ maxWidth: 210, whiteSpace: 'normal' }}><strong>{r.party}</strong><div>{r.store}</div></div> },
    { key: 'items', title: 'Received Item(s)', width: 480, align: 'left', render: (_, r) => <VoucherItems row={r} /> },
    { key: 'stamp', title: 'Date & Time (PKT)', align: 'left', render: (_, r) =>
      <div>{r.date}<div>{r.stamp.split(' · ')[1]}</div></div> },
    { key: 'grn', title: 'GRN Number', align: 'left', render: (_, r) => <strong>{r.grn?.number}</strong> },
  ];
}

export function grnReport(list: Voucher[], filters: string): VoucherReport {
  const lines = list.flatMap(r => r.lines);
  return {
    title: 'Store Goods Receipts · Voucher Register', filters,
    headers: ['Receipt Code', 'GRN Number', 'PR / PO', 'Supplier / Store', 'Date & Time (PKT)', 'Status',
      'Item Code / Description', 'Received', 'Accepted', 'UOM', 'Unit Rate', 'Currency', 'Value (PKR)'],
    body: list.flatMap(r => (r.lines.length ? r.lines : [null]).map(l => [
      r.grn?.code || '—', r.grn?.number || '—', [r.grn?.pr || '—', r.grn?.po || '—'].join('\n'),
      r.party + '\n' + r.store, r.stamp, pretty(r.status), l ? l.code + '\n' + l.name : '—',
      l?.qty ?? '—', l?.accepted ?? '—', l?.unit || '—', l?.unitRate ?? '—', r.grn?.currency || '—', l?.value ?? 'Unavailable',
    ])),
    totals: ['Total', list.length + ' vouchers', '', '', '', '', '', quantities(lines), '', '', '', '', valueOf(lines) ?? 'Unavailable'],
  };
}
