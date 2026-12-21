import React from 'react';
import { Empty, theme } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, MinusOutlined } from '@ant-design/icons';
import {
  Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis,
} from 'recharts';
import { ChartPanel } from './ChartPanel';
import { fmt, type TrendRow } from './model';

/** Latest month with an MTTR against the month before it that also had one. */
function mttrDirection(rows: TrendRow[]) {
  const withMttr = rows.filter(r => r.mttr != null && r.mttr > 0);
  if (withMttr.length < 2) return null;
  const [prev, last] = withMttr.slice(-2);
  const change = (last.mttr! - prev.mttr!) / prev.mttr! * 100;
  return { change, last, prev };
}

/** Is MTTR improving or rising month over month, next to the number of breakdowns. */
export function TrendChart({ rows }: { rows: TrendRow[] }) {
  const { token: t } = theme.useToken();
  const axis = { fontSize: t.fontSizeSM, fill: t.colorTextSecondary };
  const dir = mttrDirection(rows);
  const steady = dir && Math.abs(dir.change) < 5;
  const improving = dir && dir.change < 0;
  const dirColor = !dir || steady ? t.colorTextSecondary : improving ? t.colorSuccess : t.colorError;
  const context = !dir ? 'Needs two months with repairs'
    : steady ? `MTTR steady (${fmt(dir.change, 1)}%) vs ${dir.prev.month}`
      : `MTTR ${improving ? 'improving' : 'rising'} ${fmt(Math.abs(dir.change), 1)}% vs ${dir.prev.month}`;
  const data = rows.map(r => ({ ...r, mttr: r.mttr ?? undefined, availability: r.availability ?? undefined }));
  return (
    <ChartPanel title="Monthly MTTR & Breakdown Trend"
      subtitle="Average repair time and breakdowns each month. A falling MTTR line is improvement."
      context={<span style={{ color: dirColor, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {dir && (steady ? <MinusOutlined /> : improving ? <ArrowDownOutlined /> : <ArrowUpOutlined />)}{context}
      </span>}>
      {!rows.length ? <Empty description="No months to show." /> : (
        <>
          <ResponsiveContainer width="100%" height={340}>
            <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke={t.colorBorderSecondary} />
              <XAxis dataKey="month" tick={axis} />
              <YAxis yAxisId="h" tick={axis} unit=" h" width={64} />
              <YAxis yAxisId="n" orientation="right" tick={axis} allowDecimals={false} width={36} />
              <ChartTooltip
                contentStyle={{ background: t.colorBgElevated, border: `1px solid ${t.colorBorderSecondary}`, borderRadius: t.borderRadius,
                  boxShadow: t.boxShadowSecondary, color: t.colorText, fontVariantNumeric: 'tabular-nums' }}
                labelStyle={{ color: t.colorText, fontWeight: 600 }} cursor={{ fill: t.colorFillAlter }}
                formatter={(v: any, name: any, item: any) => {
                  if (name === 'Breakdowns') return [fmt(Number(v), 0), name];
                  const extra = name === 'MTTR (h)' && item?.payload?.availability != null
                    ? ` · Availability ${fmt(item.payload.availability, 1)}%` : '';
                  return [fmt(Number(v), 1) + ' h' + extra, name];
                }} />
              <Legend wrapperStyle={{ fontSize: t.fontSizeSM, color: t.colorTextSecondary }} />
              <Bar yAxisId="n" dataKey="breakdowns" name="Breakdowns" fill={t.colorPrimary} fillOpacity={0.32} radius={[6, 6, 0, 0]} maxBarSize={36} />
              <Line yAxisId="h" type="monotone" dataKey="mttr" name="MTTR (h)" stroke={t.colorError} strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
            </ComposedChart>
          </ResponsiveContainer>
        </>
      )}
    </ChartPanel>
  );
}
