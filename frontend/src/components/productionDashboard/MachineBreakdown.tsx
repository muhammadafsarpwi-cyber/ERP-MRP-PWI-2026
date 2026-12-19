import React, { useMemo } from 'react';
import { Card, Empty, Space, theme } from 'antd';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { divisions, fmt, pct, ratio, type Bucket, type Line, type Snapshot } from './model';

interface Props {
  stage: Bucket;
  snapshot: Snapshot;
  slots: Line[];
}

function machineData({ stage, snapshot, slots }: Props) {
  const matches = (r: { division: string; stage: string }) =>
    r.division === stage.division && r.stage.trim().toLowerCase() === stage.stage.trim().toLowerCase();
  const machines = new Map<string, { code: string; actual: number; target: number; shared: boolean }>();
  const byCode = new Map<string, string>();
  for (const machine of snapshot.roster.filter(matches)) {
    const code = machine.code || machine.id;
    machines.set(machine.id, { code, actual: 0, target: 0, shared: false });
    byCode.set(code.toUpperCase(), machine.id);
  }

  // The consolidated slot carries the authoritative target, but its first batch
  // cannot identify every machine that contributed to a shared department plan.
  const plans = new Map(slots.filter(s => matches(s) && s.unit === stage.unit)
    .map(s => [s.slot, { target: s.target, contributors: new Set<string>() }]));
  for (const row of snapshot.lines) {
    const plan = plans.get(row.slot);
    if (!plan || !matches(row)) continue;
    const grossToPieces = row.unit === 'GRS' && stage.unit === 'PCS';
    if (row.unit !== stage.unit && !grossToPieces) continue;
    const id = byCode.get(row.machine.toUpperCase()) || row.machineKey || 'department';
    const machine = machines.get(id) ?? {
      code: id === 'department' ? 'Department' : row.machine, actual: 0, target: 0, shared: false,
    };
    machine.actual += row.actual * (grossToPieces ? 144 : 1);
    machines.set(id, machine);
    plan.contributors.add(id);
  }
  let sharedTarget = 0;
  for (const { target, contributors } of plans.values()) {
    if (!target) continue;
    if (contributors.size > 1) sharedTarget += target;
    for (const id of contributors) {
      const machine = machines.get(id)!;
      if (contributors.size > 1) machine.shared = true;
      else machine.target += target;
    }
  }
  const rows = Array.from(machines.values())
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))
    .map(m => ({
      code: m.code, actual: m.actual, target: m.target || null,
      completion: m.shared ? 'Shared' : pct(ratio(m.actual, m.target)),
    }));
  return { rows, sharedTarget };
}

export function MachineBreakdown({ stage, snapshot, slots }: Props) {
  const { token: t } = theme.useToken();
  const { rows, sharedTarget } = useMemo(() => machineData({ stage, snapshot, slots }), [stage, snapshot, slots]);
  const colors = [t.colorPrimary, t.colorPrimaryBorderHover];
  const unit = stage.unit ? ' ' + stage.unit : '';
  return (
    <Card id="pd-machine-breakdown" className="pd-surface" style={{ marginTop: t.marginLG }}>
      <div className="pd-between">
        <div aria-live="polite">
          <div className="pd-label">{divisions[stage.division]} · {stage.stage}{unit && ' ·' + unit}</div>
          <h2 style={{ marginTop: t.marginXXS }}>Machine Performance Breakdown</h2>
        </div>
        <Space size={t.marginLG} wrap>
          {['Actual Produced Qty', 'Target Qty'].map((label, i) => (
            <span key={label}><span style={{ color: colors[i] }}>●</span> {label}</span>
          ))}
        </Space>
      </div>
      {sharedTarget > 0 && (
        <div style={{ marginTop: t.margin, color: t.colorTextSecondary }}>
          Shared target · <strong>{fmt(sharedTarget)}{unit}</strong> across machines. Individual completion is unavailable for shared shifts.
        </div>
      )}
      {!rows.length ? <Empty description="No machines recorded for this department." /> : <>
        <div style={{ overflowX: 'auto', marginBlock: t.margin }} tabIndex={0}
          role="region" aria-label={stage.stage + ' machine output and completion'}>
          <div style={{ minWidth: 86 + rows.length * 126 }}>
            <ResponsiveContainer width="100%" height={330}>
              <BarChart data={rows} barCategoryGap="12%" barGap={4} margin={{ top: 16, right: 12, left: 0, bottom: 4 }}>
                <CartesianGrid vertical={false} stroke={t.colorBorderSecondary} />
                <XAxis dataKey="code" interval={0} height={56} tickLine={false} axisLine={false}
                  tick={({ x, y, index, payload }) => (
                    <g transform={'translate(' + x + ',' + y + ')'} textAnchor="middle" fontWeight={600}>
                      <text y={13} fill={t.colorText} fontSize={t.fontSizeSM}>{payload.value}</text>
                      <text y={34} fill={t.colorPrimaryText} fontSize={t.fontSize}>{rows[index]?.completion}</text>
                    </g>
                  )} />
                <YAxis width={76} tickFormatter={fmt} axisLine={false} tickLine={false}
                  tick={{ fill: t.colorTextSecondary, fontSize: t.fontSizeSM }} />
                <Tooltip cursor={{ fill: t.colorFillAlter }} filterNull={false}
                  contentStyle={{ background: t.colorBgElevated, borderColor: t.colorBorder, borderRadius: t.borderRadiusLG }}
                  itemStyle={{ color: t.colorText }}
                  formatter={v => v == null ? 'Unavailable' : fmt(Number(v)) + unit} />
                <Bar dataKey="actual" name="Actual Produced Qty" fill={colors[0]} maxBarSize={56} radius={[7, 7, 0, 0]} isAnimationActive={false} />
                <Bar dataKey="target" name="Target Qty" fill={colors[1]} maxBarSize={56} radius={[7, 7, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <small>Completion appears below each machine code. A dash indicates no recorded target.</small>
      </>}
    </Card>
  );
}
