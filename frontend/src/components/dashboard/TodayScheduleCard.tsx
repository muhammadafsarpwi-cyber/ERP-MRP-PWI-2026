import React from 'react';
import { Button } from 'antd';
import { TruckOutlined, ArrowUpOutlined } from '@ant-design/icons';
import type { DashboardScheduleItem } from '../../services/dashboardService';
import { EmptyState, SectionCard, SkeletonRows } from './dashboardShared';

interface TodayScheduleCardProps {
  items: DashboardScheduleItem[];
  loading?: boolean;
  onViewAll?: () => void;
  onItemClick?: (item: DashboardScheduleItem) => void;
}

/** Open sales orders by delivery date, earliest first. */
export const TodayScheduleCard: React.FC<TodayScheduleCardProps> = ({ items, loading, onViewAll, onItemClick }) => (
  <SectionCard
    title="Dispatch Schedule"
    subtitle={`Division · All dates${items.length ? ` · ${items.length} open` : ''}`}
    extra={<Button type="link" size="small" className="dh-link" onClick={onViewAll}>View full queue <ArrowUpOutlined rotate={45} /></Button>}
  >
    {loading && items.length === 0 ? (
      <SkeletonRows rows={5} />
    ) : items.length === 0 ? (
      <EmptyState title="No dispatches scheduled" desc="Confirmed sales orders appear here by delivery date" />
    ) : (
      <ul className="dh-rows dh-rows--scroll">
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" className="dh-row" onClick={() => onItemClick?.(item)}>
              <TruckOutlined aria-hidden />
              <span className="dh-row__main">
                <strong title={item.title}>{item.title}</strong>
                <span className="dh-muted" title={item.subtitle}>{item.subtitle}</span>
              </span>
              <span className="dh-row__side">
                <span>{item.status}</span>
                <span className="dh-muted">{item.time}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    )}
  </SectionCard>
);

export default TodayScheduleCard;
