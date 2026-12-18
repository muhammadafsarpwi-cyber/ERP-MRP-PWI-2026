import React, { useMemo, useState } from 'react';
import { Button, Card, Input, Progress, Space, Table, theme } from 'antd';
import { ArrowRightOutlined, SearchOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import type { ProcurementMap } from './procurement';
import { isLow, money, type WatchRow } from './snapshot';

export function StorePillTrack({ label, children }: { label: string; children: React.ReactNode }) {
  const { token } = theme.useToken();
  return <div role="group" aria-label={label} className="pwi-store-pill-track">
    <style>{`
    .pwi-store-pill-track {
      display: inline-flex;
      flex-shrink: 0;
      white-space: nowrap;
      gap: ${token.marginXXS}px;
      padding: ${token.paddingXXS}px;
      border: 1px solid ${token.colorBorder};
      background: ${token.colorFillAlter};
      border-radius: 22px;
    }
    .pwi-store-pill-track > button {
      padding: 6px ${token.paddingXS}px;
      min-height: 34px;
      border: 1px solid ${token.colorBorder};
      border-radius: 999px;
      background: ${token.colorBgContainer};
      color: ${token.colorText};
      font: inherit;
      font-size: ${token.fontSizeSM}px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      cursor: pointer;
      transition: background ${token.motionDurationFast}, border-color ${token.motionDurationFast}, box-shadow ${token.motionDurationFast};
    }
    .pwi-store-pill-track > button[aria-pressed="true"] {
      background: ${token.colorPrimary};
      border-color: ${token.colorPrimary};
      color: ${token.colorTextLightSolid};
      font-weight: 700;
      box-shadow: ${token.boxShadowSecondary};
    }
    .pwi-store-pill-track > button[aria-pressed="false"]:hover {
      background: ${token.colorPrimaryBg};
      border-color: ${token.colorPrimaryHover};
      color: ${token.colorPrimaryText};
    }
    .pwi-store-pill-track > button:focus-visible {
      outline: 2px solid ${token.colorPrimary};
      outline-offset: 2px;
    }
    `}</style>
    {children}
  </div>;
}

const categories = {
  out: { label: 'Out of Stock', matches: (r: WatchRow) => r.available <= 0 },
  low: { label: 'Low Stock', matches: (r: WatchRow) => r.available > 0 && isLow(r) },
  holding: { label: 'Holding Reusable', matches: (r: WatchRow) => r.holding > 0 && r.available > 0 },
};
type Category = keyof typeof categories;
const keys = Object.keys(categories) as Category[];

type Filter = Category | 'all' | 'required';

export default function StoreWatchlist({ rows, canTrace, procurement }: {
  rows: WatchRow[]; canTrace: boolean; procurement?: ProcurementMap;
}) {
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? rows.filter(row => [row.code, row.name, row.warehouse].join(' ').toLowerCase().includes(term)) : rows;
  }, [rows, query]);
  const groups = useMemo(() => ({
    all: matches,
    out: matches.filter(categories.out.matches),
    low: matches.filter(categories.low.matches),
    holding: matches.filter(categories.holding.matches),
    required: matches.filter(row => procurement?.get(row.key)?.kind === 'required'),
  }), [matches, procurement]);
  const tones = {
    out: { background: token.colorErrorBg, color: token.colorErrorText, borderColor: token.colorErrorBorder },
    low: { background: token.colorWarningBg, color: token.colorWarningText, borderColor: token.colorWarningBorder },
    holding: { background: token.colorSuccessBg, color: token.colorSuccessText, borderColor: token.colorSuccessBorder },
  };
  const stockColor = (row: WatchRow) => categories.out.matches(row) ? token.colorErrorText
    : categories.low.matches(row) ? token.colorWarningText : token.colorSuccessText;
  const health = (row: WatchRow) => {
    if (!(row.threshold > 0)) return <span style={{ color: token.colorTextSecondary }}>No target set</span>;
    const percent = Math.max(0, row.available / row.threshold * 100);
    const color = stockColor(row);
    return <div style={{ display: 'grid', gap: token.marginXXS }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: token.marginXS, color,
        fontWeight: 700, fontSize: token.fontSizeSM }}>
        <span>{row.available < row.threshold ? money(row.available - row.threshold) + ' ' + row.unit + ' short' : 'Target met'}</span>
        <span>{money(percent)}%</span>
      </div>
      <Progress size="small" percent={Math.min(100, percent)} showInfo={false} strokeColor={color}
        trailColor={token.colorFillSecondary} style={{ margin: 0 }} />
    </div>;
  };
  const procurementCell = (row: WatchRow) => {
    if (!procurement) return <span style={{ color: token.colorTextSecondary }}>Checking procurement…</span>;
    const status = procurement.get(row.key);
    if (status?.kind === 'ok' || (!status && !isLow(row))) {
      return <span style={{ color: token.colorTextSecondary }}>Stock OK</span>;
    }
    if (status?.kind === 'required') {
      return <Button shape="round" type="primary" danger size="small"
        aria-label={'PR Required for ' + row.name + ' at ' + row.warehouse}
        style={{ fontWeight: 700, boxShadow: token.boxShadowTertiary }}
        onClick={() => navigate('/procurement/requisitions')}>PR Required</Button>;
    }
    if (status?.kind === 'po' || status?.kind === 'pr') {
      const tone = status.kind === 'po' ? tones.holding
        : { background: token.colorInfoBg, color: token.colorInfoText, borderColor: token.colorInfoBorder };
      return <Space direction="vertical" size={token.marginXXS}>
        {status.labels.map(label => <span key={label} style={{ display: 'inline-block', ...tone,
          borderStyle: 'solid', borderWidth: 1, borderRadius: 16, padding: '3px 10px',
          fontSize: token.fontSizeSM, fontWeight: 700, overflowWrap: 'anywhere' }}>{label}</span>)}
      </Space>;
    }
    return <span style={{ color: token.colorTextSecondary }}>
      {row.available >= row.threshold ? 'No target set' : 'Procurement unavailable'}
    </span>;
  };
  const tabs: Filter[] = ['all', ...keys, 'required'];
  return <Card style={{ borderColor: token.colorBorderSecondary, boxShadow: token.boxShadowTertiary,
    fontVariantNumeric: 'tabular-nums' }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'center',
      gap: token.marginLG, marginBottom: token.marginLG }}>
      <strong style={{ fontSize: token.fontSizeLG, color: token.colorText }}>Stock Alerts &amp; Reusable Holding Watchlist</strong>
      <Input prefix={<SearchOutlined />} placeholder="Search items or warehouses" aria-label="Search items or warehouses"
        value={query} allowClear onChange={e => setQuery(e.target.value)} style={{ width: 260, maxWidth: '100%' }} />
    </div>
    <div style={{ overflowX: 'auto', marginBottom: token.marginLG }}>
      <StorePillTrack label="Filter stock alerts">
        {tabs.map(key => (
          <button key={key} type="button" disabled={key === 'required' && !procurement} aria-pressed={mode === key} onClick={() => setMode(key)}>
            {key !== 'all' && key !== 'required' && <span aria-hidden style={{ display: 'inline-block', width: 8, height: 8,
              borderRadius: '50%', marginInlineEnd: token.marginXS, background: tones[key].color,
              boxShadow: mode === key ? `0 0 0 1px ${token.colorTextLightSolid}` : undefined }} />}
            {key === 'all' ? 'All Alerts' : key === 'required' ? 'PR Required' : categories[key].label}{' '}
            ({key === 'required' && !procurement ? '…' : money(groups[key].length)})
          </button>
        ))}
      </StorePillTrack>
    </div>
    <Table<WatchRow> dataSource={groups[mode]} rowKey="key" size="small" scroll={{ x: 1540 }}
      pagination={{ pageSize: 10, showSizeChanger: false }}
      columns={[
        { title: 'Item', width: 225, render: (_, row) => <div>
          <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{row.code}</div>
          <strong>{row.name}</strong>
        </div> },
        { title: 'Warehouse', dataIndex: 'warehouse', width: 160 },
        { title: 'UOM', dataIndex: 'unit', width: 62 },
        { title: 'On Hand', align: 'right', dataIndex: 'onHand', render: money },
        { title: 'Available', align: 'right', dataIndex: 'available', render: (_, row) =>
          <strong style={{ color: stockColor(row), fontWeight: 700 }}>{money(row.available)}</strong> },
        { title: 'Reorder / Min.', align: 'right', dataIndex: 'threshold', render: money },
        { title: 'PROCUREMENT STATUS (PR / PO)', width: 280, align: 'left', render: (_, row) => procurementCell(row) },
        { title: 'Shortfall / Health', width: 200, render: (_, row) => health(row) },
        { title: 'Reusable Returns', align: 'right', render: (_, row) => row.holding > 0 ? <>
          <strong>{money(row.holding)}</strong><div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{row.latest}</div>
        </> : '—' },
        { title: 'Status', width: 172, render: (_, row) => <Space direction="vertical" size={token.marginXXS}>
          {keys.filter(key => categories[key].matches(row)).map(key =>
            <span key={key} style={{ display: 'inline-flex', ...tones[key], borderStyle: 'solid', borderWidth: 1,
              borderRadius: 999, padding: '2px 10px', fontWeight: 700, fontSize: token.fontSizeSM, whiteSpace: 'nowrap' }}>
              {key === 'holding' ? 'Holding (Reusable)' : categories[key].label}
            </span>)}
        </Space> },
        { title: 'Item History', hidden: !canTrace, render: (_, row) =>
          <Button size="small" type="link" icon={<ArrowRightOutlined />}
            onClick={() => navigate('/store/material-trace/' + encodeURIComponent(row.itemId) + '?storeId=' + encodeURIComponent(row.storeId))}>
            View
          </Button> },
      ]} />
    <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
      {procurement && rows.some(r => r.available < r.threshold && (!procurement.has(r.key) || procurement.get(r.key)?.kind === 'unknown')) &&
        <div style={{ color: token.colorWarningText }}>Procurement data is incomplete. PR Required includes only confirmed shortages without open documents.</div>}
      All Alerts counts each row once. Low stock can also include reusable returns.
      Reusable returns show quantities received during the period. Check current availability before reissuing.
    </div>
  </Card>;
}
