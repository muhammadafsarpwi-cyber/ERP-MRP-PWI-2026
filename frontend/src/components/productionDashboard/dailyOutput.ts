import type { Division, Line } from './model';

export function chartUnits(division: Division) {
  return division === 'DIV-001-SPI' ? ['PCS', 'GRS', 'KG'] : ['M', 'KG'];
}

type Day = { date: string; actual: number; target: number; day: number; night: number };

export function dailyOutput(lines: Line[], division: Division, stage: string, unit: string) {
  const dates = new Map<string, Day>();
  let partial = false;
  let estimated = false;
  let missingTarget = false;
  let selected = 0;
  for (const line of lines) {
    if (line.division !== division || (stage && line.stage !== stage)) continue;
    selected++;
    const flattening = division === 'DIV-002-CCD' && /flatten/i.test(line.stage);
    if (flattening && (line.unit !== 'KG' || unit !== 'KG')) continue;
    let { actual, target } = line;
    if (unit !== line.unit) {
      if (unit === 'KG') {
        if (line.convertedKg == null) { partial = true; continue; }
        if (line.partialWeight) partial = true;
        if (target > 0) {
          // A multi-item plan has one header target. Estimate its weight from that day's entry mix.
          if (line.kgRate != null) target *= line.kgRate;
          else if (actual > 0 && !line.partialWeight) {
            target *= line.convertedKg / actual;
            estimated = true;
          } else {
            target = 0;
            missingTarget = true;
          }
        }
        actual = line.convertedKg;
      } else if (line.unit === 'GRS' && unit === 'PCS') {
        actual *= 144;
        target *= 144;
      } else if (line.unit === 'PCS' && unit === 'GRS') {
        actual /= 144;
        target /= 144;
      } else continue;
    }
    const point = dates.get(line.date) ?? { date: line.date, actual: 0, target: 0, day: 0, night: 0 };
    point.actual += actual;
    point.target += target;
    if (line.shift === 'Day') point.day += actual;
    if (line.shift === 'Night') point.night += actual;
    dates.set(line.date, point);
  }
  const series = Array.from(dates.values()).sort((a, b) => a.date.localeCompare(b.date));
  const average = series.length ? series.reduce((sum, d) => sum + d.actual, 0) / series.length : null;
  return { series, average, partial, estimated, missingTarget, selected };
}
