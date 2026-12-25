import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ProductionPerformance from './ProductionPerformance';
import { trendDepartments, trendPoints } from './TargetActualChart';
import { productionWeekdays } from './productionWeekdays';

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


it('groups Monday through Sunday, counting recorded zeros but leaving missing weekdays empty', () => {
  const daily = trendPoints(trend, 'PCS', trendDepartments(trend, 'PCS'));
  const days = productionWeekdays(daily);
  expect(days.map(d => d.date)).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
  expect(days[6]).toMatchObject({ actual: 288, target: 576, dateCount: 2, dailyAverage: 144, entries: 4 });
  expect(days[6].segments.map(s => [s.id, s.actual, s.target])).toEqual([['a', 144, 288], ['b', 144, 288]]);
  expect(days[1]).toMatchObject({ actual: 0, target: 144, dateCount: 1, dailyAverage: 0 });
  expect(days[2]).toMatchObject({ dateCount: 0, dailyAverage: null, days: [] });
  expect(daily[1].segments[0].actual).toBe(72);
});

it.each(['PCS', 'M', 'KG'] as const)('reconciles %s with Daily without adding department totals twice', unit => {
  const points = trendPoints(trend, unit, trendDepartments(trend, unit));
  const days = productionWeekdays(points);
  for (const field of ['actual', 'target'] as const) {
    expect(days.reduce((s, d) => s + d[field], 0)).toBeCloseTo(trend.reduce((s, d) => s + d.byUom[unit][field], 0));
    for (const d of days) expect(d[field]).toBeCloseTo(d.days.reduce((s, p) => s + p[field], 0));
  }
});

it('counts only recorded dates of the visible departments, not other units or shifts', () => {
  const mixed = [day('2026-12-07', 288, 576), day('2026-12-14', 0, 0),
    { ...day('2026-12-21', 0, 0), byDepartment: [] }];
  const points = trendPoints(mixed, 'PCS', [{ id: 'a', name: 'Straightener' }]);
  expect(productionWeekdays(points)[0]).toMatchObject({ actual: 144, target: 288, dateCount: 2, dailyAverage: 72 });
});

function showWeekday(dateFrom = from, dateTo = to) {
  const { container } = render(<ProductionPerformance trend={trend} dateFrom={dateFrom} dateTo={dateTo}
    data={null} loading={false} nav={jest.fn()} reportScope={{ division: 'Test', period: 'Test' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Weekday' }));
  return container;
}

it('renders seven slots, weighted achievement, recorded-day average and full Daily view', () => {
  const container = showWeekday();
  const bars = () => container.querySelectorAll('.dh-chart__bar').length;
  expect(bars()).toBe(7);
  expect(screen.queryByRole('button', { name: 'Weekly' })).toBeNull();
  const sunday = screen.getByRole('button', { name: /Sunday, 2 recorded dates, actual 288 PCS, target 576 PCS, achievement 50%/ });
  fireEvent.mouseEnter(sunday);
  expect(container.querySelector('.dh-chart__tip')).toHaveTextContent(/Average per recorded day\s*144 PCS/);
  fireEvent.mouseEnter(screen.getByRole('button', { name: /Wednesday, no recorded dates/ }));
  expect(container.querySelector('.dh-chart__tip')).toHaveTextContent('No recorded dates');
  fireEvent.click(sunday);
  expect(bars()).toBe(2);
  fireEvent.click(screen.getByRole('button', { name: 'Daily' }));
  expect(bars()).toBe(4);
  expect(screen.queryByText('All weekdays')).not.toBeInTheDocument();
});

it('keeps seven slots for a single day and excludes records outside the applied period', () => {
  const container = showWeekday('2026-12-28', '2026-12-28');
  expect(screen.getByRole('button', { name: /Monday, 1 recorded date.*actual 288 PCS, target 576 PCS/ })).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /no recorded dates/ })).toHaveLength(6);
  fireEvent.click(screen.getByRole('button', { name: 'Daily' }));
  expect(container.querySelectorAll('.dh-chart__bar')).toHaveLength(1);
});

it('fits all seven columns in the measured chart width', () => {
  const width = jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(430);
  try {
    const svg = showWeekday().querySelector('.dh-chart svg')!;
    expect(svg).toHaveAttribute('width', '430');
    const areas = svg.querySelectorAll('rect[role="button"]');
    expect(areas).toHaveLength(7);
    areas.forEach(r => expect(Number(r.getAttribute('x')) + Number(r.getAttribute('width'))).toBeLessThanOrEqual(430));
  } finally { width.mockRestore(); }
});
