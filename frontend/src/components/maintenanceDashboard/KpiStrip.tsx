import React from 'react';
import { Tooltip, theme } from 'antd';
import {
  AlertOutlined, CalendarOutlined, DashboardOutlined, FieldTimeOutlined, ToolOutlined, WalletOutlined,
} from '@ant-design/icons';
import { fmt, pkr, type Summary } from './model';

type Health = 'good' | 'watch' | 'risk' | 'none';
type Tile = {
  key: string; label: string; value: string; unit?: string; icon: React.ReactNode; accent: string;
  note: React.ReactNode; hint: string; health: Health;
};

const hours = (n: number | null) => (n == null ? '—' : fmt(n, n >= 100 ? 0 : 1));
const HEALTH_TEXT: Record<Health, string> = { good: 'Healthy', watch: 'Watch', risk: 'At Risk', none: 'No Data' };

/** Lower is better (MTTR) or higher is better (MTBF, %) against two thresholds. */
function grade(value: number | null, good: number, watch: number, lowerIsBetter = false): Health {
  if (value == null) return 'none';
  if (lowerIsBetter) return value <= good ? 'good' : value <= watch ? 'watch' : 'risk';
  return value >= good ? 'good' : value >= watch ? 'watch' : 'risk';
}

export function KpiStrip({ summary: s }: { summary: Summary }) {
  const { token: t } = theme.useToken();
  const healthColor: Record<Health, string> = { good: t.colorSuccess, watch: t.colorWarning, risk: t.colorError, none: t.colorTextQuaternary };
  const tiles: Tile[] = [
    {
      key: 'mttr', label: 'MTTR · Mean Time To Repair', value: hours(s.mttr), unit: s.mttr == null ? undefined : 'h',
      icon: <FieldTimeOutlined />, accent: t.colorPrimary, health: grade(s.mttr, 4, 8, true),
      hint: 'Average hours from breakdown report to repair, over completed and closed breakdown job cards. Healthy at 4 h or less; At Risk above 8 h.',
      note: s.repairs ? `${fmt(s.repairs, 0)} completed / closed repair${s.repairs === 1 ? '' : 's'}` : 'No completed breakdown repairs',
    },
    {
      key: 'mtbf', label: 'MTBF · Mean Time Between Failures', value: hours(s.mtbf), unit: s.mtbf == null ? undefined : 'h',
      icon: <DashboardOutlined />, accent: t.cyan6, health: grade(s.mtbf, 168, 72),
      hint: 'Machine running hours (calendar hours less breakdown downtime) per breakdown. Healthy at one week (168 h) or more; At Risk under 72 h.',
      note: s.breakdowns ? `${fmt(s.breakdowns, 0)} breakdown${s.breakdowns === 1 ? '' : 's'} · ${fmt(s.machineCount, 0)} machines` : 'No breakdowns in the period',
    },
    {
      key: 'availability', label: 'Fleet Availability', value: s.availability == null ? '—' : fmt(s.availability, 1),
      unit: s.availability == null ? undefined : '%', icon: <ToolOutlined />, accent: t.green6, health: grade(s.availability, 95, 85),
      hint: 'Calendar hours of active machines less breakdown downtime, as a share of calendar hours. Healthy at 95% or more; At Risk under 85%.',
      note: `${fmt(s.downtimeHours, 1)} h downtime of ${fmt(s.fleetHours, 0)} h`,
    },
    {
      key: 'open', label: 'Open / Active Job Cards', value: fmt(s.open.total, 0), icon: <AlertOutlined />, accent: t.orange6,
      health: s.open.critical ? (s.open.critical > 3 ? 'risk' : 'watch') : 'good',
      hint: 'Job cards not yet closed, right now. Watch when any are high or critical priority; At Risk above three.',
      note: <span>Reported {fmt(s.open.reported, 0)} · Started {fmt(s.open.started, 0)} · Pending Review {fmt(s.open.review, 0)}</span>,
    },
    {
      key: 'pm', label: 'PM Schedule Compliance', value: s.pm.compliance == null ? '—' : fmt(s.pm.compliance, 1),
      unit: s.pm.compliance == null ? undefined : '%', icon: <CalendarOutlined />, accent: t.purple6, health: grade(s.pm.compliance, 90, 70),
      hint: 'Preventive schedules due in the period that were completed on or before their date. Healthy at 90% or more; At Risk under 70%.',
      note: s.pm.due ? `On-Time ${fmt(s.pm.onTime, 0)} · Late ${fmt(s.pm.late, 0)} · Overdue ${fmt(s.pm.overdue, 0)}` : 'No PM schedules due in the period',
    },
    {
      key: 'cost', label: 'Maintenance Cost', value: pkr(s.cost.total), icon: <WalletOutlined />, accent: t.gold6, health: 'none',
      hint: 'Confirmed job card cost, or the spare-part cost where no cost was confirmed. All amounts in PKR.',
      note: `Spare parts ${pkr(s.cost.parts)} · ${fmt(s.cost.cards, 0)} costed card${s.cost.cards === 1 ? '' : 's'}`,
    },
  ];
  return (
    <section className="md-kpis" aria-label="Key maintenance figures">
      {tiles.map(tile => {
        const color = healthColor[tile.health];
        return (
          <Tooltip key={tile.key} title={tile.hint}>
            <article className="md-surface md-kpi" tabIndex={0} style={{ '--md-accent': tile.accent, '--md-health': color } as React.CSSProperties}>
              <div className="md-between" style={{ gap: t.marginXS, flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                <span className="md-glass" aria-hidden>{tile.icon}</span>
                {tile.key !== 'cost' && (
                  <span className="md-health"><i aria-hidden />{HEALTH_TEXT[tile.health]}</span>
                )}
              </div>
              <span className="md-label">{tile.label}</span>
              <div className="md-kpi-value" style={{ color: tile.health === 'risk' ? color : t.colorText }}>
                {tile.value}{tile.unit && <span className="md-kpi-unit">{tile.unit}</span>}
              </div>
              <small>{tile.note}</small>
            </article>
          </Tooltip>
        );
      })}
    </section>
  );
}
