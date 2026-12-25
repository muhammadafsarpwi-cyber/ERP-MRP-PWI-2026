import React, { useEffect, useState } from 'react';
import { Button } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useHeaderActions } from '../layout/headerActionsStore';
import { pktClock } from './dashboardHomeUi';

export type SystemStatus = 'operational' | 'degraded' | 'loading';

interface DashboardHeaderProps {
  status: SystemStatus;
  refreshing: boolean;
  /** Applied division and period, e.g. "Spoke Division · This Month". */
  scopeLabel: string;
  onRefresh: () => void;
}

const STATUS_TEXT: Record<SystemStatus, string> = {
  operational: 'Data loaded',
  degraded: 'Partial data',
  loading: 'Loading data',
};

const DashboardHeader: React.FC<DashboardHeaderProps> = ({ status, refreshing, scopeLabel, onRefresh }) => {
  const [now, setNow] = useState(() => new Date());

  // Dock the existing launcher in the sticky workspace header for this tab only.
  useEffect(() => {
    const tab = '/dashboard';
    const header = useHeaderActions.getState();
    header.claimActionsSlot(tab);
    header.setHeaderActions([{ key: 'dashboard-assistant', node: <span data-dashboard-assistant /> }], tab);
    return () => {
      header.clearHeaderActions(tab);
      header.releaseActionsSlot(tab);
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30 * 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <header className="dh-header">
      <div>
        <h1>Production and Dispatch</h1>
        <p>{scopeLabel}</p>
      </div>
      <div className="dh-header__meta">
        <span className={`dh-header__status dh-header__status--${status}`} role="status">{STATUS_TEXT[status]}</span>
        <time dateTime={now.toISOString()}>{pktClock(now)}</time>
        <Button icon={<ReloadOutlined />} loading={refreshing} onClick={onRefresh} aria-label="Refresh all dashboard data">
          Refresh
        </Button>
      </div>
    </header>
  );
};

export default DashboardHeader;
