import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ProductionPerformance from './ProductionPerformance';
import { trendDepartments, trendPoints } from './TargetActualChart';
import { productionWeeks } from './productionWeeks';

const day = (date: string, actual: number, target: number) => ({
  date, actualQuantity: actual, targetQuantity: target, entryCount: 2,
  scrapQuantity: 0, runningHours: 0, downtimeHours: 0, achievementPercentage: 0,
  byUom: { PCS: { actual, target }, M: { actual: 7, target: 10 }, KG: { actual: 0.5, target: 1 } },
  byDepartment: [
    { departmentId: 'a', name: 'Straightener', unit: 'PCS' as const, actual: actual / 2, target: target / 2, entries: 1 },
    { departmentId: 'b', name: 'Spoke', unit: 'PCS' as const, actual: actual / 2, target: target / 2, entries: 1 },
  ],
});

const trend = [day('2026-12-26', 144, 144), day('2026-12-27', 144, 432),
  day('2026-12-28', 288, 576), day('2027-01-03', 144, 144), day('2027-01-05', 0, 144)];
const from = '2026-12-24';
const to = '2027-01-06';

it('clips the first and last weeks, including a cross-year Monday–Sunday week', () => {
  const points = trendPoints(trend, 'PCS', trendDepartments(trend, 'PCS'));
  const weeks = productionWeeks(points, from, to);
  expect(weeks.map(w => [w.date, w.endDate, w.actual, w.target])).toEqual([
    [from, '2026-12-27', 288, 576],
    ['2026-12-28', '2027-01-03', 432, 720],
    ['2027-01-04', to, 0, 144],
  ]);
  expect(weeks.flatMap(w => w.days)).toEqual(points);
  expect(weeks[0].segments.map(s => [s.id, s.actual, s.target])).toEqual([['a', 144, 288], ['b', 144, 288]]);
  expect(points[0].segments[0].actual).toBe(72);
});

it.each(['PCS', 'M', 'KG'] as const)('reconciles weekly %s totals with daily totals without adding equivalents', unit => {
  const points = trendPoints(trend, unit, trendDepartments(trend, unit));
  const weeks = productionWeeks(points, from, to);
  for (const field of ['actual', 'target'] as const) {
    expect(weeks.reduce((s, w) => s + w[field], 0)).toBeCloseTo(trend.reduce((s, d) => s + d.byUom[unit][field], 0));
    for (const w of weeks) expect(w[field]).toBeCloseTo(w.days.reduce((s, d) => s + d[field], 0));
  }
});

it('respects hidden departments, single-day bounds, empty weeks and zero targets', () => {
  const points = trendPoints(trend, 'PCS', [{ id: 'a', name: 'Straightener' }]);
  expect(productionWeeks(points, '2026-12-28', '2026-12-28')).toMatchObject([{ actual: 144, target: 288 }]);
  const weeks = productionWeeks(trendPoints([day('2026-12-28', 10, 0)], 'PCS'), '2026-12-21', '2026-12-28');
  expect(weeks).toMatchObject([{ days: [], actual: 0, target: 0 }, { actual: 10, target: 0 }]);
});

function showWeekly(dateFrom = from, dateTo = to) {
  const { container } = render(<ProductionPerformance trend={trend} dateFrom={dateFrom} dateTo={dateTo}
    data={null} loading={false} nav={jest.fn()} reportScope={{ division: 'Test', period: 'Test' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Weekly' }));
  return container;
}

it('uses the ratio of sums, drills into one week, then Daily restores the applied period', () => {
  const container = showWeekly();
  const bars = () => container.querySelectorAll('.dh-chart__bar').length;
  const week = screen.getByRole('button', { name: /24 Dec – 27 Dec 2026, actual 288 PCS, target 576 PCS, achievement 50%/ });
  expect(screen.getByRole('button', { name: /achievement 0%/ })).toBeInTheDocument();
  fireEvent.click(week);
  expect(bars()).toBe(2);
  fireEvent.click(screen.getByRole('button', { name: 'Daily' }));
  expect(bars()).toBe(4);
  expect(screen.queryByText('All weeks')).not.toBeInTheDocument();
});

it('limits the monthly API response to the applied single date', () => {
  const container = showWeekly('2026-12-28', '2026-12-28');
  expect(screen.getByRole('button', { name: /28 Dec 2026, actual 288 PCS, target 576 PCS/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Daily' }));
  expect(container.querySelectorAll('.dh-chart__bar')).toHaveLength(1);
});

it('keeps a year of weekly hit areas within the measured chart width', () => {
  const width = jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(430);
  try {
    const container = showWeekly('2026-01-01', '2026-12-31');
    const svg = container.querySelector('.dh-chart svg')!;
    expect(svg).toHaveAttribute('width', '430');
    const areas = svg.querySelectorAll('rect[role="button"]');
    expect(areas).toHaveLength(53);
    areas.forEach(r => expect(Number(r.getAttribute('x')) + Number(r.getAttribute('width'))).toBeLessThanOrEqual(430));
  } finally { width.mockRestore(); }
});
