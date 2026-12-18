import React, { useMemo, useState } from 'react';
import { Button, Card, Input, Segmented, Space, Table, Tag, theme } from 'antd';
import { ArrowRightOutlined, SearchOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { isLow, money, type WatchRow } from './snapshot';

export default function StoreWatchlist({ rows, canTrace }: { rows: WatchRow[]; canTrace: boolean }) {
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const [mode, setMode] = useState('All');
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => rows.filter(row =>
    (mode === 'All' || (mode === 'Holding Reusable' ? row.holding > 0 && row.available > 0 : isLow(row)))
    && [row.code, row.name, row.warehouse].join(' ').toLowerCase().includes(query.trim().toLowerCase())), [rows, query, mode]);
  return <Card>
    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'center',
      gap: token.marginLG, marginBottom: token.marginLG }}>
      <strong style={{ fontSize: token.fontSizeLG }}>Critical Stock & Holding Returns · {money(filtered.length)}</strong>
      <Space wrap>
        <div style={{ maxWidth: 'calc(100vw - 96px)', overflowX: 'auto' }}>
          <Segmented options={['All', 'Low / Out of Stock', 'Holding Reusable']} value={mode} onChange={setMode} />
        </div>
        <Input prefix={<SearchOutlined />} placeholder="Search items or warehouses" value={query} allowClear
          onChange={e => setQuery(e.target.value)} style={{ width: 250 }} />
      </Space>
    </div>
    <Table<WatchRow> dataSource={filtered} rowKey="key" size="small" scroll={{ x: 1050 }}
      pagination={{ pageSize: 10, showSizeChanger: false }}
      columns={[
        { title: 'Item', width: 225, render: (_, row) => <div>
          <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{row.code}</div>
          <strong>{row.name}</strong>
        </div> },
        { title: 'Warehouse', dataIndex: 'warehouse', width: 160 },
        { title: 'UOM', dataIndex: 'unit', width: 62 },
        { title: 'On Hand', align: 'right', dataIndex: 'onHand', render: money },
        { title: 'Available', align: 'right', dataIndex: 'available', render: value => <strong>{money(value)}</strong> },
        { title: 'Reorder / Min.', align: 'right', dataIndex: 'threshold', render: money },
        { title: 'Reusable Returns', align: 'right', render: (_, row) => row.holding > 0 ? <>
          <strong>{money(row.holding)}</strong><div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{row.latest}</div>
        </> : '—' },
        { title: 'Status', width: 156, render: (_, row) => <Space direction="vertical" size={token.marginXXS}>
          {isLow(row) && <Tag style={{ color: token.colorText, background: token.colorFillSecondary, fontWeight: 600 }}>
            {row.available <= 0 ? 'Out of stock' : 'Low stock'}
          </Tag>}
          {row.holding > 0 && row.available > 0 && <Tag style={{ color: token.colorPrimaryText, background: token.colorPrimaryBg,
            borderColor: token.colorPrimaryBorder, fontWeight: 600 }}>Holding Reusable</Tag>}
        </Space> },
        { title: 'Item History', hidden: !canTrace, render: (_, row) =>
          <Button size="small" type="link" icon={<ArrowRightOutlined />}
            onClick={() => navigate('/store/material-trace/' + encodeURIComponent(row.itemId) + '?storeId=' + encodeURIComponent(row.storeId))}>
            View
          </Button> },
      ]} />
    <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
      Reusable returns show quantities received during the period. Check current availability before reissuing.
    </div>
  </Card>;
}
