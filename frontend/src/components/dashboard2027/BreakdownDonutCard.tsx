import React, { useState } from 'react';
import { Segmented, theme } from 'antd';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import type { DashboardTopCustomersResponse, ProductionSummary } from '../../services/dashboardService';
import { fmtCompact, fmtQty } from '../dashboard/dashboardShared';
import { BentoCard, DarkTooltip } from './primitives';
import StageDowntimeModal from './StageDowntimeModal';
import { manufacturingDepartments } from './dashboard2027Data';
import type { Dashboard2027Filters, PeriodRange } from './dashboard2027Data';

type View = 'Department' | 'Status';
interface Slice { name: string; value: number; lead: boolean; stageId?: string }

interface BreakdownDonutCardProps {
  summary: ProductionSummary | null;
  orderLoad: DashboardTopCustomersResponse['summary'] | null;
  orderUnit: string;
  /** Applied filters: only the departments of their division are plotted. */
  filters: Dashboard2027Filters | null;
  range: PeriodRange | null;
  periodLabel: string;
  /** Identifies the applied filters, so the chart never carries over a hover from earlier data. */
  scopeKey: string;
  loading: boolean;
}

/**
 * Two-tone donut: the largest part in the theme accent, the rest neutral.
 * Departments follow the process order, and opening one shows its downtime.
 * Departments are compared by production entries because their quantities are
 * recorded in different units and cannot be added together.
 */
const BreakdownDonutCard: React.FC<BreakdownDonutCardProps> = ({
  summary, orderLoad, orderUnit, filters, range, periodLabel, scopeKey, loading,
}) => {
  const { token } = theme.useToken();
  const [view, setView] = useState<View>('Department');
  const [openStage, setOpenStage] = useState<{ id: string; name: string } | null>(null);

  const departments = manufacturingDepartments(summary, filters?.divisionId);
  const mostEntries = Math.max(0, ...departments.map((d) => d.entryCount));

  const slices: Slice[] = view === 'Department'
    ? departments.map((d) => ({
      name: d.departmentName, value: d.entryCount, lead: d.entryCount === mostEntries, stageId: d.departmentId,
    }))
    : [
      { name: 'Dispatched', value: orderLoad?.totalSoldGross ?? 0, lead: true },
      { name: 'Pending', value: orderLoad?.remainingBalanceGross ?? 0, lead: false },
    ].filter((s) => s.value > 0);

  const total = slices.reduce((s, x) => s + x.value, 0);
  const unit = view === 'Department' ? 'entries' : orderUnit;
  const colorOf = (slice: Slice) => (slice.lead ? token.colorPrimary : token.colorTextTertiary);
  const share = (value: number) => `${((value / total) * 100).toFixed(1)}%`;
  const open = (slice?: Slice) => {
    if (slice?.stageId) setOpenStage({ id: slice.stageId, name: slice.name });
  };
  const missing = view === 'Department' ? !summary : !orderLoad;
  // Recharts keeps its hovered segment when only the data changes: remount instead.
  const chartKey = [scopeKey, view, ...slices.map((s) => `${s.name}:${s.value}`)].join('|');
  let empty: string | false = false;
  if (missing) empty = 'This breakdown is unavailable';
  else if (total === 0) empty = view === 'Department' ? 'No production entries in this period' : 'No orders in this period';

  return (
    <BentoCard
      title={view === 'Department' ? 'Department Breakdown' : 'Order Status Breakdown'}
      subtitle={view === 'Department' ? 'Entries in process order. Select a stage for its downtime.' : 'Open and new orders in this period'}
      loading={loading}
      empty={empty}
      extra={(
        <Segmented<View>
          size="small"
          aria-label="Breakdown by"
          options={['Department', 'Status']}
          value={view}
          onChange={setView}
        />
      )}
    >
      <div className="d27-breakdown">
        <div style={{ position: 'relative', width: 180, height: 180 }}>
          <div
            style={{
              position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
              alignItems: 'center', justifyContent: 'center', pointerEvents: 'none',
            }}
          >
            <span style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>
              {total < 10000 ? fmtQty(Math.round(total)) : fmtCompact(total)}
            </span>
            <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{unit}</span>
          </div>
          <ResponsiveContainer key={chartKey} width="100%" height="100%">
            <PieChart>
              <Pie
                data={slices}
                dataKey="value"
                nameKey="name"
                onClick={(_, index) => open(slices[index])}
                style={{ cursor: view === 'Department' ? 'pointer' : undefined }}
                innerRadius={56}
                outerRadius={88}
                startAngle={90}
                endAngle={-270}
                stroke={token.colorBgContainer}
                strokeWidth={slices.length > 1 ? 2 : 0}
              >
                {slices.map((slice) => <Cell key={slice.name} fill={colorOf(slice)} />)}
              </Pie>
              <Tooltip
                wrapperStyle={{ zIndex: 2 }}
                content={({ active, payload }) => {
                  // Show current figures only, whatever segment the chart reports.
                  const hovered = payload?.[0]?.name;
                  const slice = slices.find((s) => s.name === hovered);
                  if (!active || !slice) return null;
                  return (
                    <DarkTooltip
                      title={slice.name}
                      rows={[
                        { label: unit, value: fmtQty(slice.value), color: colorOf(slice) },
                        { label: 'Share', value: share(slice.value) },
                      ]}
                    />
                  );
                }}
              />
            </PieChart>
          </ResponsiveContainer>
        </div>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, width: '100%', maxHeight: 220, overflowY: 'auto' }}>
          {slices.map((slice, index) => {
            const row = (
              <>
                <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, flexShrink: 0, background: colorOf(slice) }} />
                <span style={{ flex: 1, minWidth: 0, color: token.colorText }}>
                  {slice.stageId ? `${index + 1}. ${slice.name}` : slice.name}
                </span>
                <span style={{ color: token.colorText, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{fmtQty(slice.value)}</span>
                <span style={{ width: 48, textAlign: 'right', color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
                  {share(slice.value)}
                </span>
              </>
            );
            return (
              <li key={slice.stageId ?? slice.name}>
                {slice.stageId ? (
                  <button
                    type="button"
                    className="d27-stage"
                    aria-label={`Show downtime for ${slice.name}`}
                    onClick={() => open(slice)}
                    style={{ '--d27-stage-hover': token.colorFillTertiary, '--d27-stage-focus': token.colorPrimary } as React.CSSProperties}
                  >
                    {row}
                  </button>
                ) : <div className="d27-stage">{row}</div>}
              </li>
            );
          })}
        </ul>
      </div>
      <StageDowntimeModal
        stage={openStage}
        filters={filters}
        range={range}
        periodLabel={periodLabel}
        onClose={() => setOpenStage(null)}
      />
    </BentoCard>
  );
};

export default BreakdownDonutCard;
