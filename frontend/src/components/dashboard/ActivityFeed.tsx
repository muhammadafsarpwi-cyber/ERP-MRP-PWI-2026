import React from 'react';
import { EmptyState, SectionCard, SkeletonRows } from './dashboardShared';
import { pktShort, titleCase } from './dashboardHomeUi';
import type { ActivityItem } from '../../services/dashboardService';

interface ActivityFeedProps {
  activity: ActivityItem[];
  loading: boolean;
}

const ActivityFeed: React.FC<ActivityFeedProps> = ({ activity, loading }) => (
  <SectionCard title="Recent Activity">
    {loading && activity.length === 0 ? (
      <SkeletonRows rows={6} />
    ) : activity.length === 0 ? (
      <EmptyState title="No recent activity" desc="Changes made by users appear here" />
    ) : (
      <ul className="dh-rows dh-rows--scroll">
        {activity.slice(0, 10).map((a) => (
          <li key={a.id} className="dh-row dh-row--stack">
            <strong>{titleCase(a.action)}</strong>
            <span>{titleCase(a.targetType)}{a.targetName ? `: ${a.targetName}` : ''}</span>
            <span className="dh-muted">{a.actorEmail} · <time dateTime={a.createdAt}>{pktShort(a.createdAt)}</time></span>
          </li>
        ))}
      </ul>
    )}
  </SectionCard>
);

export default ActivityFeed;
