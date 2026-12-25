import React from 'react';
import { CloseCircleOutlined, InfoCircleOutlined, WarningOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { EmptyState, SectionCard, SkeletonRows } from './dashboardShared';
import type { AlertItem } from '../../services/dashboardService';

interface AlertCenterProps {
  alerts: AlertItem[];
  loading: boolean;
}

const ICON: Record<AlertItem['severity'], React.ReactNode> = {
  error: <CloseCircleOutlined className="dh-error" aria-label="Critical" />,
  warning: <WarningOutlined className="dh-warning" aria-label="Warning" />,
  info: <InfoCircleOutlined className="dh-muted" aria-label="Information" />,
};

/** "1 Machine(s) Not Active" → "1 machine not active" */
const plainTitle = (title: string): string => {
  const one = /^1\b/.test(title);
  return title.replace(/\(s\)/g, one ? '' : 's').toLowerCase().replace(/^(\D)/, (c) => c.toUpperCase());
};

const AlertCenter: React.FC<AlertCenterProps> = ({ alerts, loading }) => {
  const navigate = useNavigate();
  const critical = alerts.filter((a) => a.severity === 'error').length;
  const warning = alerts.filter((a) => a.severity === 'warning').length;
  const subtitle = [critical > 0 && `${critical} critical`, warning > 0 && `${warning} warning`].filter(Boolean).join(' · ');

  return (
    <SectionCard className={critical ? 'dh-alerts dh-alerts--critical' : 'dh-alerts'} title="Alert Center" subtitle={subtitle || undefined}>
      {loading && alerts.length === 0 ? (
        <SkeletonRows rows={5} />
      ) : alerts.length === 0 ? (
        <EmptyState title="No open alerts" />
      ) : (
        <ul className="dh-rows">
          {alerts.slice(0, 10).map((alert, i) => {
            const body = (
              <>
                {ICON[alert.severity] ?? ICON.info}
                <span className="dh-row__main">
                  <strong title={plainTitle(alert.title)}>{plainTitle(alert.title)}</strong>
                  {alert.description && <span className="dh-muted" title={alert.description}>{alert.description}</span>}
                </span>
                <span className={`dh-severity dh-severity--${alert.severity}`}>
                  {alert.severity === 'error' ? 'Critical' : alert.severity === 'warning' ? 'Review' : 'Info'}
                </span>
              </>
            );
            const link = alert.link;
            return (
              <li key={`${alert.title}-${i}`}>
                {link
                  ? <button type="button" className="dh-row" onClick={() => navigate(link)}>{body}</button>
                  : <div className="dh-row">{body}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
};

export default AlertCenter;
