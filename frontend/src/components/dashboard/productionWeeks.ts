import dayjs from 'dayjs';
import type { TrendPoint, TrendSegment } from './TargetActualChart';

export interface ProductionWeek extends TrendPoint {
  endDate: string;
  days: TrendPoint[];
}

/** Monday first, like MiniCalendarWidget. Daily points already represent one
 * physical unit and the visible departments. Never add the split to its total. */
export function productionWeeks(points: TrendPoint[], from?: string, to?: string): ProductionWeek[] {
  if (!points.length) return [];
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const start = from || sorted[0].date;
  const end = to || sorted[sorted.length - 1].date;
  const weeks: ProductionWeek[] = [];
  let index = 0;
  while (index < sorted.length && sorted[index].date < start) index++;
  for (let first = dayjs(start); first.isValid() && first.format('YYYY-MM-DD') <= end;) {
    const sunday = first.add((7 - first.day()) % 7, 'day');
    const endDate = sunday.format('YYYY-MM-DD') < end ? sunday.format('YYYY-MM-DD') : end;
    const week: ProductionWeek = {
      date: first.format('YYYY-MM-DD'), endDate, days: [], actual: 0, target: 0, entries: 0, segments: [],
    };
    const segments = new Map<string, TrendSegment>();
    while (index < sorted.length && sorted[index].date <= endDate) {
      const day = sorted[index++];
      week.days.push(day);
      week.actual += day.actual;
      week.target += day.target;
      week.entries += day.entries;
      for (const segment of day.segments) {
        const total = segments.get(segment.id);
        if (total) {
          total.actual += segment.actual;
          total.target += segment.target;
        } else segments.set(segment.id, { ...segment });
      }
    }
    week.segments = Array.from(segments.values());
    weeks.push(week);
    first = sunday.add(1, 'day');
  }
  return weeks;
}

export function weekLabel(start: string, end: string): string {
  if (start === end) return dayjs(start).format('D MMM YYYY');
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return dayjs(start).format(sameYear ? 'D MMM' : 'D MMM YYYY') + ' – ' + dayjs(end).format('D MMM YYYY');
}
