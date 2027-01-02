import React, { useMemo, useState } from 'react';
import { Card, Progress, Segmented, Table, theme, type TableColumnsType } from 'antd';
import { coverage, itemLabel, rankItems, volume, type Ranking, type SellingItem } from './fgReadiness';
import type { DashboardSummary } from './salesMarketingData';

interface Props {
  summary: DashboardSummary;
  ranking: Ranking;
  onRank: (ranking: Ranking) => void;
}

export default function TopSellingItems({ summary, ranking, onRank }: Props) {
  const { token } = theme.useToken();
  const [selected, setSelected] = useState<'SPI' | 'CCD'>('SPI');
  const division = summary.divisionKey === 'ALL' ? selected : summary.divisionKey;
  const rows = useMemo(() => rankItems(summary.sellingItems, division, ranking), [summary, division, ranking]);
  const quantity = (title: string, field: 'ordered' | 'dispatched' | 'pending' | 'stock'): TableColumnsType<SellingItem>[number] => ({
    title, key: field, align: 'right', width: 155,
    render: (_, item) => {
      const [qty, packs] = volume(item, item[field]).split(' / ');
      return <>
        <div style={{ fontWeight: 700 }}>{qty}</div>
        <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{packs}</div>
      </>;
    },
  });
  const columns: TableColumnsType<SellingItem> = [
    {
      title: 'Item / Size', key: 'item', width: 260,
      render: (_, item, index) => (
        <div style={{ display: 'flex', gap: token.marginSM }}>
          <span style={{ color: token.colorTextSecondary }}>{index + 1}</span>
          <div>
            <div style={{ fontWeight: 600 }}>{item.name}</div>
            <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{itemLabel(item)}</div>
          </div>
        </div>
      ),
    },
    quantity('Ordered', 'ordered'), quantity('Dispatched', 'dispatched'),
    quantity('Pending Balance', 'pending'), quantity('Live Ready FG', 'stock'),
    {
      title: 'FG Coverage', key: 'coverage', width: 160,
      render: (_, item) => {
        const pct = coverage(item);
        if (pct === null) return <span style={{ color: token.colorTextSecondary }}>{item.pending ? 'Unavailable' : 'No balance'}</span>;
        const color = pct === 100 ? token.colorSuccess : pct > 0 ? token.gold6 : token.colorError;
        return <>
          <div style={{ fontWeight: 600 }}>{pct}%</div>
          <Progress percent={pct} size="small" showInfo={false} strokeColor={color} trailColor={pct ? token.colorFillSecondary : token.colorErrorBg} />
        </>;
      },
    },
  ];

  return (
    <Card styles={{ body: { padding: token.paddingLG } }}>
      <div style={{ display: 'flex', gap: token.marginLG, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', marginBottom: token.marginLG }}>
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>Top Selling Items &amp; FG Readiness</div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
            Top 8 per division · {summary.period.label} · Current stock against pending orders from this period
          </div>
        </div>
        {summary.divisionKey === 'ALL' && (
          <Segmented options={[{ label: 'Spoke', value: 'SPI' }, { label: 'Control Cable', value: 'CCD' }]}
            value={selected} onChange={setSelected} />
        )}
        <Segmented options={[{ label: 'By Dispatched Qty', value: 'dispatched' }, { label: 'By Ordered Qty', value: 'ordered' }]}
          value={ranking} onChange={onRank} />
      </div>
      <Table<SellingItem> size="small" rowKey="id" dataSource={rows} columns={columns}
        style={{ fontVariantNumeric: 'tabular-nums' }} scroll={{ x: 1040 }} pagination={false}
        locale={{ emptyText: 'No matching items for this period' }} />
    </Card>
  );
}
