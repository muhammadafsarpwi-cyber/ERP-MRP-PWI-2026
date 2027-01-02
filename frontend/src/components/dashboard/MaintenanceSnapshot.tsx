import React, { useEffect, useState } from 'react';
import { theme } from 'antd';
import apiService from '../../services/api';
import usePermission from '../../hooks/usePermission';
import type { ExecutiveKpis, ProductionSummary } from '../../services/dashboardService';
import { SectionCard, SkeletonRows } from './dashboardShared';
import { fmtFigure, fmtInt } from './dashboardHomeUi';
import { isStoreDepartment } from './productionUnits';

type Props = {
  divisionId?: string;
  production: ProductionSummary | null;
  maintenance?: ExecutiveKpis['maintenance'];
  loading: boolean;
};
type Queue = Record<string, number>;
type ChartCounts = { pmOverdue?: number | null; pmScheduled?: number | null; overdueJobs?: number | null };

export default function MaintenanceSnapshot({ divisionId, production, maintenance, loading }: Props) {
  const { token } = theme.useToken();
  const { user, canInDivision, isAdmin, isLoaded } = usePermission();
  const companyId = user?.defaultCompanyId;
  const jobsAllowed = isAdmin || canInDivision('maintenance.job_card.view', divisionId);
  const [queue, setQueue] = useState<Queue>();
  const [chart, setChart] = useState<ChartCounts>();
  useEffect(() => {
    setQueue(undefined);
    setChart(undefined);
    if (!isLoaded || loading || !companyId) return;
    const controller = new AbortController();
    const options = { signal: controller.signal, silent: true };
    const params = { companyId, divisionId };
    if (jobsAllowed) {
      void apiService.get<Queue>('/master-data/maintenance/job-cards/dashboard', params, options)
        .then(data => {
          if (!controller.signal.aborted && Number.isFinite(data?.total)) setQueue(data);
        }).catch(() => { /* Keep the executive summary if the queue is unavailable. */ });
      void apiService.get<ChartCounts>('/master-data/maintenance/job-cards/chart-data', params, options)
        .then(result => { if (!controller.signal.aborted) setChart(result); })
        .catch(() => { /* A missing count is not a zero. */ });
    }
    return () => controller.abort();
  }, [companyId, divisionId, isLoaded, jobsAllowed, loading]);

  // Job cards have no due date. Keep overdue preventive schedules separate.
  const overdue = chart?.overdueJobs ?? chart?.pmOverdue;
  const overdueBase = chart?.overdueJobs != null ? queue?.total : chart?.pmScheduled;
  const count = (...keys: string[]) => keys.reduce((sum, key) => sum + Number(queue?.[key] ?? 0), 0);
  const jobs = queue ? [
    { label: 'Open', value: count('open', 'assigned'), color: token.colorInfo },
    { label: 'In Progress', value: count('inProgress', 'onHold', 'waitingForParts'), color: token.colorWarning },
    { label: 'Review / Rework', value: count('pendingVerification', 'rejected'), color: token.colorPrimary },
    { label: 'Completed', value: count('completed', 'verified', 'closed', 'approved'), color: token.colorSuccess },
  ] : [];
  const departments = (production?.departments ?? [])
    .filter(d => !isStoreDepartment(d.departmentName) && d.downtimeHours > 0)
    .sort((a, b) => b.downtimeHours - a.downtimeHours).slice(0, 4);

  function bars(rows: { label: string; value: number; color: string }[], suffix = '') {
    const maximum = Math.max(1, ...rows.map(r => r.value));
    return rows.map(({ label, value, color }) => (
      <div key={label} style={{ marginTop: token.marginXS }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: token.marginXS }}>
          <span>{label}</span><strong>{fmtFigure(value, 2)}{suffix}</strong>
        </div>
        <div style={{ background: token.colorFillSecondary, borderRadius: 6, height: 6 }}>
          <div style={{ width: 100 * value / maximum + '%', background: color, borderRadius: 6, height: '100%' }} />
        </div>
      </div>
    ));
  }

  return <SectionCard title="Maintenance & Downtime Snapshot">
    {loading && !production ? <SkeletonRows rows={4} /> :
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: token.marginLG }}>
        <div>
          <strong>Job cards · All dates</strong>
          {queue ? bars(jobs) : <div className="dh-muted">{maintenance
            ? fmtInt(maintenance.open) + ' open across all dates · ' + fmtInt(maintenance.closed) + ' closed in selected period'
            : 'Job status breakdown unavailable'}</div>}
          <div style={{ marginTop: token.marginSM, color: overdue ? token.colorErrorText : token.colorTextSecondary }}>
            <strong>Overdue</strong> · {chart?.overdueJobs != null ? fmtInt(chart.overdueJobs) + ' job cards'
              : overdue == null ? 'Preventive schedule count unavailable' : fmtInt(overdue) + ' preventive schedules'}
            {overdue != null && overdueBase != null && overdueBase > 0 && (
              <div style={{ height: 6, marginTop: token.marginXXS, background: token.colorFillSecondary, borderRadius: 6 }}
                role="img" aria-label={fmtInt(overdue) + ' overdue out of ' + fmtInt(overdueBase)}>
                <div style={{ height: '100%', borderRadius: 6, background: token.colorError,
                  width: Math.min(100, 100 * overdue / overdueBase) + '%' }} />
              </div>
            )}
          </div>
        </div>
        <div>
          <strong>Top downtime departments · Selected period</strong>
          {departments.length ? bars(departments.map(d => ({
            label: d.departmentName, value: d.downtimeHours, color: token.colorError,
          })), 'h') : <div className="dh-muted">{production ? 'No recorded downtime' : 'Downtime unavailable'}</div>}
        </div>
      </div>}
  </SectionCard>;
}
