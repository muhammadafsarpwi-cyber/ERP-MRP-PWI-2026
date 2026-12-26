import React, { useId } from 'react';
import { Tooltip as Hint } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined } from '@ant-design/icons';
import {
  Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { formatDecimal } from '../../utils/numberFormat';

/** Colours arrive as the `--report-*` theme variables set on the Reports page. */
const whole = (value: number) => formatDecimal(value, 0);
const compact = (value: number) => Math.abs(value) < 10000 ? formatDecimal(value)
  : value.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 });

export type KpiTrend = { pct: number; day: string };

/** Latest production day against the average of every day in the period. */
export function latestDayTrend(days: { label: string; value: number }[]): KpiTrend | undefined {
  if (days.length < 2) return undefined;
  const average = days.reduce((sum, day) => sum + day.value, 0) / days.length;
  if (!average) return undefined;
  const last = days[days.length - 1];
  return { pct: (last.value / average - 1) * 100, day: last.label };
}

export function KpiTile({ label, value, unit, note, trend, lowerIsBetter }: {
  label: string; value: string; unit?: string; note: string; trend?: KpiTrend; lowerIsBetter?: boolean;
}) {
  const flat = !trend || Math.abs(trend.pct) < 0.5;
  const tone = flat ? 'flat' : (trend.pct < 0) === !!lowerIsBetter ? 'good' : 'bad';
  return (
    <div className="reports-exec-kpi-card">
      <span className="reports-exec-kpi-label">{label}</span>
      <span className="report-tile-figure">
        <strong>{value}</strong>
        {unit && <span>{unit}</span>}
      </span>
      <span className="report-tile-note">{note}</span>
      {trend && (
        <span className={'report-tile-trend ' + tone}>
          {!flat && (trend.pct > 0 ? <ArrowUpOutlined aria-label="Up" /> : <ArrowDownOutlined aria-label="Down" />)}
          <strong>{flat ? 'Level' : formatDecimal(Math.abs(trend.pct), 1) + '%'}</strong>
          <span>{trend.day} vs daily average</span>
        </span>
      )}
    </div>
  );
}

export type RankedBar = {
  key: string;
  label: string;
  note?: string;
  value: string;
  badge?: string;
  /** Bar length; null means there is nothing to measure against, so no bar is drawn. */
  size: number | null;
  color?: string;
  rank?: number;
  hint?: string;
  onClick?: () => void;
  actionLabel?: string;
};

/** Text sits above its bar, so long names and figures never share a line with the mark. */
export function RankedBars({ rows, target, empty }: {
  rows: RankedBar[]; target?: number; empty: string;
}) {
  if (!rows.length) return <div className="report-empty">{empty}</div>;
  const scale = Math.max(target ?? 0, ...rows.map(row => row.size ?? 0)) || 1;
  return (
    <div className="report-bars">
      {rows.map(row => {
        const body = <>
          {row.rank != null && <span className={'report-rank rank-' + row.rank}>{row.rank}</span>}
          <span className="report-bar-body">
            <span className="report-bar-text">
              <span className="report-bar-name">
                <strong>{row.label}</strong>
                {row.note && <span>{row.note}</span>}
              </span>
              <span className="report-bar-value">
                {row.value}
                {row.badge && <span className="report-share">{row.badge}</span>}
              </span>
            </span>
            <span className="report-bar-track">
              {!!row.size && <span className="report-bar-fill"
                style={{ width: (row.size / scale) * 100 + '%', background: row.color }} />}
              {target != null && <span className="report-bar-target" style={{ left: (target / scale) * 100 + '%' }} />}
            </span>
          </span>
        </>;
        return (
          <Hint key={row.key} title={row.hint}>
            {row.onClick
              ? <button type="button" className="report-bar-row" aria-haspopup="dialog" onClick={row.onClick}
                  aria-label={[row.actionLabel, row.value, row.badge].filter(Boolean).join(', ')}>{body}</button>
              : <div className="report-bar-row">{body}</div>}
          </Hint>
        );
      })}
      {target != null && (
        <div className="report-bar-key"><span className="report-bar-key-mark" />Target ({target}%)</div>
      )}
    </div>
  );
}

export type TrendDay = { date: string; label: string; actual: number; target: number };

export function ProductionTrendChart({ days, unit }: { days: TrendDay[]; unit: string }) {
  const gradient = 'trend' + useId().replace(/:/g, '');
  if (!days.length) return <div className="report-empty">No production recorded for this selection.</div>;

  const mean = (pick: (day: TrendDay) => number) => days.reduce((sum, day) => sum + pick(day), 0) / days.length;
  const average = mean(day => day.actual);
  const target = mean(day => day.target);
  const best = days.reduce((top, day) => day.actual > top.actual ? day : top);

  return <>
    <div className="report-trend-facts">
      <div><span className="report-line-key actual" /><span>Actual output, best day {best.label}</span><strong>{whole(best.actual)}</strong></div>
      <div><span className="report-line-key average" /><span>Daily average</span><strong>{whole(average)}</strong></div>
      <div><span className="report-line-key target" /><span>Target benchmark</span><strong>{target ? whole(target) : 'No target'}</strong></div>
    </div>
    <div className="report-trend-plot">
      <div>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={days} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--report-colorPrimary)" stopOpacity={0.28} />
                <stop offset="100%" stopColor="var(--report-colorPrimary)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--report-colorBorderSecondary)" />
            <XAxis dataKey="date" tickFormatter={date => days.find(day => day.date === date)?.label ?? date}
              tickLine={false} axisLine={{ stroke: 'var(--report-colorBorder)' }} minTickGap={24} tickMargin={8}
              tick={{ fontSize: 11, fill: 'var(--report-colorTextSecondary)' }} />
            <YAxis tickFormatter={compact} width={56} tickLine={false} axisLine={false} domain={[0, 'auto']}
              tick={{ fontSize: 11, fill: 'var(--report-colorTextSecondary)' }} />
            <Tooltip cursor={{ stroke: 'var(--report-colorTextSecondary)', strokeWidth: 1 }}
              content={({ active, payload }) => {
                const day = payload?.[0]?.payload as TrendDay | undefined;
                if (!active || !day) return null;
                return (
                  <div className="report-chart-tip">
                    <strong>{day.label === day.date ? day.label : `${day.label} (${day.date})`}</strong>
                    <span>Actual output</span><b>{whole(day.actual)} {unit}</b>
                    <span>Target</span><b>{day.target ? whole(day.target) + ' ' + unit : 'No target'}</b>
                    {day.target > 0 && <><span>Attainment</span><b>{formatDecimal(day.actual / day.target * 100, 1)}%</b></>}
                    <span>Daily average</span><b>{whole(average)} {unit}</b>
                  </div>
                );
              }} />
            {target > 0 && <ReferenceLine y={target} ifOverflow="extendDomain" stroke="var(--report-colorTextSecondary)"
              strokeWidth={1.5} strokeDasharray="6 4" />}
            <ReferenceLine y={average} stroke="var(--report-colorPrimary)" strokeWidth={1.5} strokeDasharray="2 3" />
            <Area type="monotone" dataKey="actual" name="Actual output" stroke="var(--report-colorPrimary)" strokeWidth={2}
              fill={`url(#${gradient})`} dot={days.length === 1} isAnimationActive={false}
              activeDot={{ r: 5, fill: 'var(--report-colorPrimary)', stroke: 'var(--report-colorBgContainer)', strokeWidth: 2 }} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  </>;
}

export type Stage = { name: string; actual: number; gross: number; color: string };

export function StageDistribution({ stages, unit }: { stages: Stage[]; unit: string }) {
  const total = stages.reduce((sum, stage) => sum + stage.actual, 0);
  if (!total) return <div className="report-empty">No stage output recorded for this selection.</div>;

  const radius = 72;
  const ring = 2 * Math.PI * radius;
  const share = (stage: Stage) => formatDecimal(stage.actual / total * 100, 1) + '%';
  let start = 0;
  return (
    <div className="report-stages">
      <svg viewBox="0 0 180 180" role="img"
        aria-label={'Output share by stage: ' + stages.map(stage => stage.name + ' ' + share(stage)).join(', ')}>
        {stages.filter(stage => stage.actual > 0).map(stage => {
          const length = stage.actual / total * ring;
          const offset = -start;
          start += length;
          return (
            <Hint key={stage.name} title={`${stage.name}: ${whole(stage.actual)} ${unit} (${share(stage)})`}>
              <circle cx="90" cy="90" r={radius} fill="none" stroke={stage.color} strokeWidth="20"
                strokeDasharray={`${length === ring ? ring : Math.max(0.5, length - 2)} ${ring}`}
                strokeDashoffset={offset} transform="rotate(-90 90 90)" />
            </Hint>
          );
        })}
        <text x="90" y="80" className="report-stage-caption">All stages</text>
        <text x="90" y="101" className="report-stage-total">{compact(total)}</text>
        <text x="90" y="117" className="report-stage-caption">{unit}</text>
      </svg>
      <div className="report-stage-list">
        {stages.map(stage => (
          <div key={stage.name}>
            <span className="report-swatch" style={{ background: stage.color }} />
            <span>{stage.name}</span>
            <span className="report-stage-qty">{whole(stage.gross)} GRS</span>
            <strong>{share(stage)}</strong>
          </div>
        ))}
        <p>Each stage records its own output, so a piece is counted once per stage.</p>
      </div>
    </div>
  );
}
