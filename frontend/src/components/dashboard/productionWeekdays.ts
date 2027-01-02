import dayjs from 'dayjs';
import { combineProduction } from './productionUnits';
import type { TrendPoint, TrendSegment } from './TargetActualChart';

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Input is the applied Daily series for one physical unit and the visible
 * departments. Its totals already include the segments and any GRS conversion. */
export function productionWeekdays(points: TrendPoint[]) {
  const buckets = weekdays.map(() => new Map<string, TrendPoint>());
  for (const point of points) {
    const date = dayjs(point.date);
    if (!date.isValid() || (!point.entries && !point.actual && !point.target)) continue;
    // Daily has one row per date, regardless of shifts and department count.
    buckets[(date.day() + 6) % 7].set(point.date, point);
  }
  return buckets.map((dates, i) => {
    const days = Array.from(dates.values());
    const segments = new Map<string, TrendSegment>();
    let actual = 0, target = 0, entries = 0;
    for (const day of days) {
      actual += day.actual;
      target += day.target;
      entries += day.entries;
      for (const segment of day.segments) {
        const total = segments.get(segment.id);
        if (total) {
          total.paired = combineProduction([total.paired, segment.paired]);
          total.actual += segment.actual;
          total.target += segment.target;
        } else segments.set(segment.id, { ...segment });
      }
    }
    return {
      paired: combineProduction(days.map(day => day.paired)),
      date: weekdays[i], days, actual, target, entries, segments: Array.from(segments.values()),
      dateCount: dates.size, dailyAverage: dates.size ? actual / dates.size : null,
    };
  });
}
