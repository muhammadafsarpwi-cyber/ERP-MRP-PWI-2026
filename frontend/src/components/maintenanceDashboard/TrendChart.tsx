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

/** 05 — Is MTTR improving or rising month over month, next to MTBF, breakdowns and availability. */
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
  const data = rows.map(r => ({ ...r, mttr: r.mttr ?? undefined, mtbf: r.mtbf ?? undefined, availability: r.availability ?? undefined }));
  return (
    <ChartPanel number="05" title="Monthly MTTR & MTBF Performance Trend"
      subtitle="Is MTTR improving or rising month over month? Lower MTTR and higher MTBF are better."
      context={<span style={{ color: dirColor, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {dir && (steady ? <MinusOutlined /> : improving ? <ArrowDownOutlined /> : <ArrowUpOutlined />)}{context}
      </span>}>
      {!rows.length ? <Empty description="No months to show." /> : (
        <>
          <ResponsiveContainer width="100%" height={300}>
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
              <Bar yAxisId="n" dataKey="breakdowns" name="Breakdowns" fill={t.colorFillSecondary} stroke={t.colorBorder} radius={[6, 6, 0, 0]} maxBarSize={36} />
              <Line yAxisId="h" type="monotone" dataKey="mttr" name="MTTR (h)" stroke={t.colorError} strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
              <Line yAxisId="h" type="monotone" dataKey="mtbf" name="MTBF (h)" stroke={t.colorPrimary} strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
            </ComposedChart>
          </ResponsiveContainer>
          <div className="md-months" role="list" aria-label="Monthly availability">
            {rows.map((r, i) => {
              const prev = rows.slice(0, i).reverse().find(p => p.mttr != null);
              const delta = r.mttr != null && prev?.mttr ? (r.mttr - prev.mttr) / prev.mttr * 100 : null;
              return (
                <div key={r.key} role="listitem" className="md-month">
                  <span className="md-label">{r.month}</span>
                  <strong>{r.availability == null ? '—' : fmt(r.availability, 1) + '%'}</strong>
                  <small style={{ color: delta == null || Math.abs(delta) < 5 ? t.colorTextSecondary : delta < 0 ? t.colorSuccess : t.colorError }}>
                    MTTR {r.mttr == null ? '—' : fmt(r.mttr, 1) + ' h'}{delta != null && ` (${delta > 0 ? '+' : ''}${fmt(delta, 0)}%)`}
                  </small>
                </div>
              );
            })}
          </div>
        </>
      )}
    </ChartPanel>
  );
}
