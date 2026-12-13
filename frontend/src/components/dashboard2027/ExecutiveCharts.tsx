import React from 'react';
import { Tag, theme } from 'antd';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ExecutiveKpis, ProductionSummary } from '../../services/dashboardService';
import { fmtCompact, fmtQty } from '../dashboard/dashboardShared';
import { BentoCard, DarkTooltip, useChartTones } from './primitives';
import { buildStageOutput, formatShare } from './dashboard2027Data';
import type { CustomerShare, JobCardDigest, MachineDowntime, StageOutput } from './dashboard2027Data';

/* ── Shared horizontal bars ───────────────────────────────────────────── */
interface RankBar { id: string; name: string; value: number; label: string; note?: string }

/** Ranked bars with every figure written out, so nothing depends on hover. */
const RankBars: React.FC<{ rows: RankBar[]; color: string }> = ({ rows, color }) => {
  const { token } = theme.useToken();
  const longest = Math.max(0, ...rows.map((r) => r.value));
  return (
    <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
      {rows.map((row, index) => (
        <li key={row.id}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
            <span
              title={row.name}
              style={{ flex: 1, minWidth: 0, color: token.colorText, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {`${index + 1}. ${row.name}`}
              {row.note && <span style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{` · ${row.note}`}</span>}
            </span>
            <span style={{ color: token.colorText, fontWeight: 600, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
              {row.label}
            </span>
          </div>
          <div aria-hidden="true" style={{ height: 10, marginTop: 4 }}>
            <div
              style={{
                width: `${longest > 0 ? (row.value / longest) * 100 : 0}%`,
                minWidth: 3,
                height: '100%',
                borderRadius: '0 4px 4px 0',
                background: color,
              }}
            />
          </div>
        </li>
      ))}
    </ol>
  );
};

/* ── A. Stage output ──────────────────────────────────────────────────── */
interface StageOutputCardProps {
  summary: ProductionSummary | null;
  divisionId?: string;
  kind?: ExecutiveKpis['divisionKind'];
  scopeKey: string;
  loading: boolean;
}

const achieved = (s: StageOutput): string => (s.target > 0 ? `${((s.actual / s.target) * 100).toFixed(1)}%` : 'No target');

export const StageOutputCard: React.FC<StageOutputCardProps> = ({ summary, divisionId, kind, scopeKey, loading }) => {
  const { token } = theme.useToken();
  const [actualTone, targetTone] = useChartTones();
  const { unit, stages, others } = buildStageOutput(summary, divisionId, kind);
  const tick = { fontSize: token.fontSizeSM, fill: token.colorTextSecondary };
  const series = [
    { key: 'target', label: 'Target', color: targetTone },
    { key: 'actual', label: 'Actual', color: actualTone },
  ] as const;
  let empty: string | false = false;
  if (!summary) empty = 'Production summary is unavailable';
  else if (stages.length + others.length === 0) empty = 'No production in this period';

  return (
    <BentoCard
      title="Stage Output: Target vs. Actual"
      subtitle={`In process order${stages.length ? `, in ${unit}` : ''}`}
      loading={loading}
      empty={empty}
      extra={(
        <div style={{ display: 'flex', gap: 12 }}>
          {series.map((s) => (
            <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: token.colorTextSecondary }}>
              <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
    >
      {others.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {others.map((s) => (
            <Tag key={s.id} style={{ margin: 0, whiteSpace: 'normal' }}>
              <strong>{`${s.label}: ${fmtQty(Math.round(s.actual))} ${s.unit}`}</strong>
              {s.target > 0 && ` of ${fmtQty(Math.round(s.target))} ${s.unit} target (${achieved(s)})`}
            </Tag>
          ))}
        </div>
      )}
      {stages.length > 0 && (
        <ResponsiveContainer key={scopeKey} width="100%" height={Math.max(150, stages.length * 48 + 30)}>
          <BarChart data={stages} layout="vertical" barGap={2} barCategoryGap="22%" margin={{ top: 0, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid horizontal={false} stroke={token.colorBorderSecondary} />
            <XAxis type="number" tick={tick} tickLine={false} axisLine={false} tickFormatter={(v: number) => fmtCompact(v)} />
            <YAxis type="category" dataKey="label" width={118} tick={tick} tickLine={false} axisLine={{ stroke: token.colorBorder }} />
            <Tooltip
              cursor={{ fill: token.colorFillTertiary }}
              content={({ active, payload }) => {
                const stage = payload?.[0]?.payload as StageOutput | undefined;
                if (!active || !stage) return null;
                return (
                  <DarkTooltip
                    title={stage.label}
                    rows={[
                      ...series.map((s) => ({ label: s.label, value: `${fmtQty(Math.round(stage[s.key]))} ${unit}`, color: s.color })),
                      ...(stage.pieces !== null
                        ? [{ label: 'Actual in pieces', value: `${fmtQty(Math.round(stage.pieces))} PCS` }]
                        : []),
                      { label: 'Achieved', value: achieved(stage) },
                    ]}
                  />
                );
              }}
            />
            {series.map((s) => (
              <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[0, 4, 4, 0]} maxBarSize={16} animationDuration={400} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      )}
    </BentoCard>
  );
};

/* ── B. Customers ─────────────────────────────────────────────────────── */
const CUSTOMER_BARS = 8;

export const CustomerBreakdownCard: React.FC<{ ranking: CustomerShare[] | null; unit: string; loading: boolean }> = ({
  ranking, unit, loading,
}) => {
  const { token } = theme.useToken();
  const [tone] = useChartTones();
  const comparable = (ranking ?? []).filter((c) => c.value > 0);
  const shown = comparable.slice(0, CUSTOMER_BARS);
  const rest = comparable.slice(CUSTOMER_BARS);
  const restShare = rest.reduce((s, c) => s + (c.share ?? 0), 0);
  let empty: string | false = false;
  if (!ranking) empty = 'Delivery figures are unavailable';
  else if (shown.length === 0) empty = 'No goods dispatched in this period';

  return (
    <BentoCard
      title="Customer Share of Dispatches"
      subtitle={`Quantity in ${unit} and share of the period total`}
      loading={loading}
      empty={empty}
    >
      <RankBars
        color={tone}
        rows={shown.map((c) => ({
          id: c.id,
          name: c.name,
          value: c.value,
          label: `${c.text}${c.share === null ? '' : ` · ${formatShare(c.share)}`}`,
        }))}
      />
      {rest.length > 0 && (
        <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
          {`Plus ${fmtQty(rest.length)} more ${rest.length === 1 ? 'customer' : 'customers'}${restShare > 0 ? ` with ${formatShare(restShare)}` : ''}`}
        </div>
      )}
    </BentoCard>
  );
};

/* ── C. Maintenance ───────────────────────────────────────────────────── */
interface MaintenanceCardProps {
  jobCards: JobCardDigest | null;
  machines: MachineDowntime[] | null;
  /** The machine figures cannot be limited to one shift. */
  shiftApplied: boolean;
  loading: boolean;
}

export const MaintenanceCard: React.FC<MaintenanceCardProps> = ({ jobCards, machines, shiftApplied, loading }) => {
  const { token } = theme.useToken();
  const [tone] = useChartTones();
  const states = jobCards ? [
    { label: 'Open', value: jobCards.open, color: token.colorError },
    { label: 'In Progress', value: jobCards.inProgress, color: token.colorWarning },
    { label: 'Closed', value: jobCards.closed, color: token.colorSuccess },
  ] : [];
  const total = states.reduce((s, x) => s + x.value, 0);
  const note = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };

  return (
    <BentoCard
      title="Job Cards & Machine Downtime"
      subtitle="Job cards reported in this period, by current status"
      loading={loading}
      empty={!jobCards && !machines && 'Maintenance figures are unavailable'}
    >
      {jobCards ? (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {states.map((s) => (
              <div key={s.label} style={{ padding: '8px 10px', borderRadius: token.borderRadiusLG, background: token.colorFillQuaternary }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, ...note }}>
                  <span aria-hidden="true" style={{ flex: 'none', width: 8, height: 8, borderRadius: '50%', background: s.color }} />
                  {s.label}
                </div>
                <div style={{ color: token.colorTextHeading, fontSize: token.fontSizeHeading4, fontWeight: 700 }}>{fmtQty(s.value)}</div>
              </div>
            ))}
          </div>
          {total > 0 ? (
            <div aria-hidden="true" style={{ display: 'flex', gap: 2, height: 8, marginTop: 10 }}>
              {states.filter((s) => s.value > 0).map((s) => (
                <span key={s.label} style={{ flex: s.value, borderRadius: 4, background: s.color }} />
              ))}
            </div>
          ) : <div style={{ ...note, marginTop: 8 }}>No job cards were reported in this period.</div>}
        </div>
      ) : <div style={note}>Job cards could not be loaded, or your role cannot view them.</div>}

      <div>
        <div style={{ color: token.colorText, fontWeight: 600 }}>Top 5 Machines by Downtime</div>
        <div style={{ ...note, marginBottom: 10 }}>
          {`Hours logged on production entries, for all reasons${shiftApplied ? ' and all shifts' : ''}`}
        </div>
        {!machines && <div style={note}>Machine figures are unavailable.</div>}
        {machines?.length === 0 && <div style={note}>No machine downtime was logged in this period.</div>}
        {machines && machines.length > 0 && (
          <RankBars
            color={tone}
            rows={machines.map((m) => ({
              id: m.id,
              name: m.code,
              note: [m.stage, m.jobCards ? `${m.jobCards} job ${m.jobCards === 1 ? 'card' : 'cards'}` : ''].filter(Boolean).join(' · '),
              value: m.hours,
              label: `${fmtQty(m.hours)} h`,
            }))}
          />
        )}
      </div>
    </BentoCard>
  );
};
