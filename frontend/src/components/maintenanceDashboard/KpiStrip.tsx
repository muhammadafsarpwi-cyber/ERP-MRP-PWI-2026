import React from 'react';
import { Tooltip, theme } from 'antd';
import {
  AlertOutlined, CalendarOutlined, DashboardOutlined, FieldTimeOutlined, ToolOutlined, WalletOutlined,
} from '@ant-design/icons';
import { fmt, pkr, type Summary } from './model';

type Tile = {
  key: string; label: string; value: string; unit?: string; icon: React.ReactNode;
  note: React.ReactNode; hint: string; tone?: 'good' | 'warn' | 'bad';
};

const hours = (n: number | null) => (n == null ? '—' : fmt(n, n >= 100 ? 0 : 1));

export function KpiStrip({ summary: s }: { summary: Summary }) {
  const { token: t } = theme.useToken();
  const toneColor = { good: t.colorSuccess, warn: t.colorWarning, bad: t.colorError };
  const availabilityTone = s.availability == null ? undefined : s.availability >= 95 ? 'good' : s.availability >= 85 ? 'warn' : 'bad';
  const pmTone = s.pm.compliance == null ? undefined : s.pm.compliance >= 90 ? 'good' : s.pm.compliance >= 70 ? 'warn' : 'bad';
  const tiles: Tile[] = [
    {
      key: 'mttr', label: 'MTTR · Mean Time To Repair', value: hours(s.mttr), unit: s.mttr == null ? undefined : 'h',
      icon: <FieldTimeOutlined />, hint: 'Average time from breakdown report to repair, for finished breakdowns in the period.',
      note: s.repairs ? `${fmt(s.repairs, 0)} finished repair${s.repairs === 1 ? '' : 's'}` : 'No finished breakdown repairs',
    },
    {
      key: 'mtbf', label: 'MTBF · Mean Time Between Failures', value: hours(s.mtbf), unit: s.mtbf == null ? undefined : 'h',
      icon: <DashboardOutlined />, hint: 'Fleet running hours (calendar hours less breakdown downtime) divided by the number of breakdowns.',
      note: s.breakdowns ? `${fmt(s.breakdowns, 0)} breakdown${s.breakdowns === 1 ? '' : 's'} · ${fmt(s.machineCount, 0)} machines` : 'No breakdowns in the period',
    },
    {
      key: 'availability', label: 'Fleet Availability', value: s.availability == null ? '—' : fmt(s.availability, 1),
      unit: s.availability == null ? undefined : '%', icon: <ToolOutlined />, tone: availabilityTone,
      hint: 'Calendar hours of active machines less breakdown downtime, as a share of calendar hours.',
      note: `${fmt(s.downtimeHours, 1)} h downtime of ${fmt(s.fleetHours, 0)} h`,
    },
    {
      key: 'open', label: 'Open / Active Job Cards', value: fmt(s.open.total, 0), icon: <AlertOutlined />,
      tone: s.open.critical ? 'warn' : undefined, hint: 'Job cards not yet closed, right now.',
      note: <span>Reported {fmt(s.open.reported, 0)} · Started {fmt(s.open.started, 0)} · Pending Review {fmt(s.open.review, 0)}</span>,
    },
    {
      key: 'pm', label: 'PM Schedule Compliance', value: s.pm.compliance == null ? '—' : fmt(s.pm.compliance, 1),
      unit: s.pm.compliance == null ? undefined : '%', icon: <CalendarOutlined />, tone: pmTone,
      hint: 'Preventive schedules due in the period that were completed on or before their date.',
      note: s.pm.due ? `On-Time ${fmt(s.pm.onTime, 0)} · Late ${fmt(s.pm.late, 0)} · Overdue ${fmt(s.pm.overdue, 0)}` : 'No PM schedules due in the period',
    },
    {
      key: 'cost', label: 'Maintenance Cost', value: pkr(s.cost.total), icon: <WalletOutlined />,
      hint: 'Confirmed job card cost, or the spare-part cost where no cost was confirmed.',
      note: `Spare parts ${pkr(s.cost.parts)} · ${fmt(s.cost.cards, 0)} costed card${s.cost.cards === 1 ? '' : 's'}`,
    },
  ];
  return (
    <section className="md-kpis" aria-label="Key maintenance figures">
      {tiles.map(tile => (
        <Tooltip key={tile.key} title={tile.hint}>
          <article className="md-surface md-kpi" tabIndex={0}>
            <div className="md-between" style={{ gap: t.marginXS }}>
              <span className="md-label">{tile.label}</span>
              <span className="md-kpi-icon" aria-hidden>{tile.icon}</span>
            </div>
            <div className="md-kpi-value" style={{ color: tile.tone ? toneColor[tile.tone] : t.colorText }}>
              {tile.value}{tile.unit && <span className="md-kpi-unit">{tile.unit}</span>}
            </div>
            <small>{tile.note}</small>
          </article>
        </Tooltip>
      ))}
    </section>
  );
}
