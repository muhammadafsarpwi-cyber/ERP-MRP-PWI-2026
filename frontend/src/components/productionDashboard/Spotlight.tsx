import React, { useEffect, useState } from 'react';
import { Card, Progress, Space, theme } from 'antd';
import { AimOutlined, ArrowRightOutlined, CalendarOutlined, ControlOutlined, PlusOutlined, ToolOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { MachineBreakdown } from './MachineBreakdown';
import { divisions, fmt, pct, ratio, type Snapshot, type Summary } from './model';

function Count({ value }: { value: number }) {
  const [n, set] = useState(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { set(value); return; }
    const start = performance.now();
    let frame: number;
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / 720));
      const current = value * (1 - (1 - t) ** 3);
      set(Number.isInteger(value) ? Math.round(current) : current);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <>{fmt(n)}</>;
}

export function Spotlight({ summary, average, unit, scope }: {
  summary: Summary; average: number | null; unit: string; scope: string;
}) {
  const { token: t } = theme.useToken();
  const { achievement, rejection, machines } = summary;
  const metric = (title: string, icon: React.ReactNode, value: React.ReactNode, note: string) => (
    <Card className="pd-surface">
      <div className="pd-between">
        <span className="pd-label">{title}</span>
        <span style={{ color: t.colorPrimary, fontSize: t.fontSizeLG }}>{icon}</span>
      </div>
      <div style={{ fontWeight: 700, fontSize: t.fontSizeHeading3, marginBlock: t.marginXS }}>{value}</div>
      <small>{note}</small>
    </Card>
  );
  const percent = (v: number | null) => v == null ? '—' : <><Count value={v} />%</>;
  return (
    <div className="pd-overview">
      <section className="pd-hero" style={{ background: t.colorPrimary, color: t.colorTextLightSolid }}>
        <svg aria-hidden viewBox="0 0 260 180" style={{ position: 'absolute', right: 0, top: 0, width: '56%', opacity: 0.15 }}>
          {Array.from({ length: 14 }, (_, i) => (
            <ellipse key={i} cx={140 + i * 8} cy={45 + i * 2} rx="50" ry="92" transform="rotate(36 180 80)"
              stroke={t.colorTextLightSolid} strokeWidth="1.5" fill="none" />
          ))}
        </svg>
        <div style={{ position: 'relative' }}>
          <div className="pd-label" style={{ color: 'inherit' }}>Total production output</div>
          {summary.hero.map(b => {
            const spoke = b.division === 'DIV-001-SPI';
            const weight = b.known ? fmt(b.kg) + ' KG' + (b.missing ? ' (partial)' : '') : 'Weight unavailable';
            return (
              <div key={b.division} style={{ marginTop: t.marginLG }}>
                <div style={{ fontWeight: 600 }}>{divisions[b.division]}</div>
                <div style={{ fontSize: 'clamp(26px, 2.5vw, 40px)', lineHeight: 1.25, fontWeight: 700 }}>
                  <Count value={b.actual} /> <span style={{ fontSize: t.fontSizeLG }}>{spoke ? 'PCS' : 'M'}</span>
                </div>
                <div style={{ marginTop: t.marginXXS }}>
                  {spoke && <>{(b.actual / 144).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GRS · </>}
                  {weight}
                </div>
                {!spoke && (
                  <span style={{ display: 'inline-block', marginTop: t.marginSM, paddingBlock: t.paddingXXS,
                    paddingInline: t.paddingSM, borderRadius: 24, background: t.colorBgContainer,
                    color: t.colorPrimaryText, fontSize: t.fontSizeSM, fontWeight: 600 }}>
                    Flattening Dept: {fmt(b.flattening)} KG
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <Space wrap>
          <Link to="/production/entries?openWizard=1" className="pd-link"><PlusOutlined /> New Production Entry</Link>
          <Link to="/production/entries" className="pd-link">Production Register <ArrowRightOutlined /></Link>
        </Space>
      </section>
      <div className="pd-metrics">
        {metric('Overall Target Achievement', <AimOutlined />, percent(achievement),
          achievement == null ? 'No targets recorded' : 'Mean of targeted division and unit rates')}
        {metric('Active Machines Running', <ToolOutlined />, <Count value={machines} />, 'Distinct machines with output in this period')}
        {metric('Average Daily Output', <CalendarOutlined />,
          average == null ? '—' : <><Count value={average} /> {unit}</>, scope)}
        {metric('Scrap / Rejection Rate', <ControlOutlined />, percent(rejection), 'Mean reject share of good and rejected output')}
      </div>
    </div>
  );
}

export function TargetRings({ summary, snapshot }: { summary: Summary; snapshot: Snapshot }) {
  const { token: t } = theme.useToken();
  const { stages } = summary;
  const [key, setKey] = useState(stages[0]?.key);
  const active = stages.find(b => b.key === key) ?? stages[0];
  if (!active) return null;
  return (
    <section className="pd-targets">
      <h2 style={{ marginBottom: t.marginLG }}>Department Targets</h2>
      <div className="pd-rings">
        {stages.map(b => {
          const completion = ratio(b.actual, b.target);
          const gap = Math.max(0, b.target - b.actual);
          return (
            <Card className="pd-surface pd-target" key={b.key} data-active={active.key === b.key}>
              <button type="button" aria-pressed={active.key === b.key} aria-controls="pd-machine-breakdown"
                aria-label={['Show machines for', b.stage, divisions[b.division], b.unit, pct(completion)].join(' ')}
                onClick={() => setKey(b.key)} />
              <div className="pd-label">{divisions[b.division]} · {b.unit || 'No entries'}</div>
              <h2 style={{ marginTop: t.marginXXS }}>{b.stage}</h2>
              <div style={{ textAlign: 'center', marginBlock: t.marginLG }}>
                <Progress type="circle" size={185} strokeWidth={15} percent={Math.min(100, completion ?? 0)}
                  strokeColor={t.colorPrimary} trailColor={t.colorFillSecondary}
                  format={() => <strong style={{ fontSize: pct(completion).length > 7 ? t.fontSizeHeading4 : t.fontSizeHeading3,
                    fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: t.colorText }}>{pct(completion)}</strong>} />
              </div>
              {['Target Qty', 'Actual Produced Qty', 'Remaining Gap'].map((label, i) => (
                <div className="pd-between" key={label} style={{ paddingBlock: t.paddingXXS }}>
                  <span style={{ color: t.colorTextSecondary }}>{label}</span>
                  <strong>{!b.days.size || (i !== 1 && !b.target) ? '—' : fmt([b.target, b.actual, gap][i]) + ' ' + b.unit}</strong>
                </div>
              ))}
            </Card>
          );
        })}
      </div>
      <MachineBreakdown key={active.key} stage={active} snapshot={snapshot} slots={summary.slots} />
    </section>
  );
}
