import React, { useEffect, useMemo, useState } from 'react';
import { LeftOutlined, RightOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { SectionCard } from './dashboardShared';
import { pktToday } from './dashboardHomeUi';

interface MiniCalendarWidgetProps {
  selectedDate?: string | null; // 'YYYY-MM-DD'
  activeDates?: string[]; // dates with recorded production entries
  onSelectDate: (dateStr: string) => void;
  loading?: boolean;
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

export const MiniCalendarWidget: React.FC<MiniCalendarWidgetProps> = ({ selectedDate, activeDates = [], onSelectDate }) => {
  const today = pktToday();
  const [month, setMonth] = useState(() => dayjs(selectedDate && dayjs(selectedDate).isValid() ? selectedDate : today).startOf('month'));

  // Follow the selection to its month.
  useEffect(() => {
    if (selectedDate && dayjs(selectedDate).isValid()) setMonth(dayjs(selectedDate).startOf('month'));
  }, [selectedDate]);

  const days = useMemo(() => {
    const lead = (month.day() + 6) % 7; // Monday first
    const cells = Math.ceil((lead + month.daysInMonth()) / 7) * 7;
    const first = month.subtract(lead, 'day');
    return Array.from({ length: cells }, (_, i) => first.add(i, 'day'));
  }, [month]);
  const active = useMemo(() => new Set(activeDates), [activeDates]);

  return (
    <SectionCard
      title={month.format('MMMM YYYY')}
      extra={
        <span className="dh-actions">
          <button type="button" className="dh-icon-btn" aria-label="Previous month" onClick={() => setMonth((m) => m.subtract(1, 'month'))}>
            <LeftOutlined />
          </button>
          <button type="button" className="dh-icon-btn" aria-label="Next month" onClick={() => setMonth((m) => m.add(1, 'month'))}>
            <RightOutlined />
          </button>
        </span>
      }
    >
      <div className="dh-cal">
        {WEEKDAYS.map((d) => <span key={d} className="dh-cal__weekday" aria-hidden="true">{d}</span>)}
        {days.map((d) => {
          const date = d.format('YYYY-MM-DD');
          const className = [
            'dh-cal__day',
            !d.isSame(month, 'month') && 'is-outside',
            date === today && 'is-today',
            active.has(date) && 'has-entries',
          ].filter(Boolean).join(' ');
          return (
            <button
              key={date}
              type="button"
              className={className}
              aria-pressed={date === selectedDate}
              aria-label={`${d.format('D MMMM YYYY')}${active.has(date) ? ', production recorded' : ''}`}
              onClick={() => onSelectDate(date)}
            >
              {d.date()}
            </button>
          );
        })}
      </div>
      <div className="dh-cal__foot">
        <span className="dh-legend"><span><i className="dh-legend__dot" />Production recorded</span></span>
        <button type="button" className="dh-text-btn" onClick={() => onSelectDate(today)}>Today</button>
      </div>
    </SectionCard>
  );
};

export default MiniCalendarWidget;
