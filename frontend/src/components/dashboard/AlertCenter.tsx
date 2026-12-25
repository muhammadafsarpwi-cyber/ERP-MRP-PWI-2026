import React from 'react';
import { ExclamationCircleOutlined, InfoCircleOutlined, ClockCircleOutlined, ToolOutlined, ArrowUpOutlined } from '@ant-design/icons';
import { Button, Modal } from 'antd';
import { useNavigate } from 'react-router-dom';
import { EmptyState, SectionCard, SkeletonRows } from './dashboardShared';
import { useDashboardVars } from './dashboardHomeUi';
import type { AlertItem } from '../../services/dashboardService';

interface AlertCenterProps {
  alerts: AlertItem[];
  loading: boolean;
}

const ICON: Record<AlertItem['severity'], React.ReactNode> = {
  error: <ExclamationCircleOutlined className="dh-error" aria-label="Critical" />,
  warning: <ClockCircleOutlined className="dh-warning" aria-label="Warning" />,
  info: <InfoCircleOutlined className="dh-muted" aria-label="Information" />,
};

/** "1 Machine(s) Not Active" → "1 machine not active" */
const plainTitle = (title: string): string => {
  const one = /^1\b/.test(title);
  return title.replace(/\(s\)/g, one ? '' : 's').toLowerCase().replace(/^(\D)/, (c) => c.toUpperCase());
};

const AlertCenter: React.FC<AlertCenterProps> = ({ alerts, loading }) => {
  const [allOpen, setAllOpen] = React.useState(false);
  const vars = useDashboardVars();
  const navigate = useNavigate();
  const critical = alerts.filter((a) => a.severity === 'error').length;
  const warning = alerts.filter((a) => a.severity === 'warning').length;
  const subtitle = [critical > 0 && `${critical} critical`, warning > 0 && `${warning} warning`].filter(Boolean).join(' · ');

  const list = (items: AlertItem[]) => (
    <ul className="dh-rows">
      {items.map((alert, i) => {
        const body = (
          <>
            {alert.link === '/maintenance' && alert.severity === 'info' ? <ToolOutlined /> : ICON[alert.severity] ?? ICON.info}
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
              ? <button type="button" className="dh-row" onClick={() => { setAllOpen(false); navigate(link); }}>{body}</button>
              : <div className="dh-row">{body}</div>}
          </li>
        );
      })}
    </ul>
  );

  return (
    <SectionCard className={critical ? 'dh-alerts dh-alerts--critical' : 'dh-alerts'} title="Alert Center" subtitle={['Current · Operational exceptions', subtitle].filter(Boolean).join(' · ')}
      extra={<Button type="link" size="small" onClick={() => setAllOpen(true)}>View all <ArrowUpOutlined rotate={45} /></Button>}>
      <Modal title="Alert Center" open={allOpen} footer={null} onCancel={() => setAllOpen(false)}>
        <div className="dh-alerts" style={vars}>{alerts.length ? list(alerts) : <EmptyState title="No open alerts" />}</div>
      </Modal>
      {loading && alerts.length === 0 ? (
        <SkeletonRows rows={5} />
      ) : alerts.length === 0 ? (
        <EmptyState title="No open alerts" />
      ) : (
        list(alerts.slice(0, 10))
      )}
    </SectionCard>
  );
};

export default AlertCenter;
