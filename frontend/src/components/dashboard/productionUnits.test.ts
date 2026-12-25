import type { ProductionSummary } from '../../services/dashboardService';
import { lossMetrics, productionRows, type ProductionDepartment } from './productionUnits';

function row(name: string, unit: string, actual: number, rejected: number, weight: number | null,
  rejectedKg: number | null): ProductionDepartment {
  return {
    departmentId: name, departmentName: name, recordedUom: unit, reportingUom: 'GRS',
    targetQuantity: actual, actualQuantity: actual, scrapQuantity: rejected,
    outputKg: weight, productRejectionKg: rejectedKg, productRejectionPieces: unit === 'PCS' ? rejected : 0,
    entryCount: 1, achievementPercentage: 100, runningHours: 1, downtimeHours: 0,
  };
}

function report(outputKg: number | null, ...departments: ProductionDepartment[]): ProductionSummary {
  return {
    departments, dateRange: { dateFrom: null, dateTo: null }, totalEntries: departments.length,
    summary: {
      outputKg, totalActual: 0, totalTarget: 0, totalScrap: 0, processCuttingScrap: 2, legacyScrapKg: 4,
      totalRunningHours: 0, totalDowntimeHours: 0, achievementPercentage: 0, efficiencyPercentage: 0,
    },
  };
}

it('uses native rejection denominators and excludes stores and unclassified kilograms', () => {
  const data = report(31.44,
    { ...row('Spoke Packing', 'PCS', 144, 1, 1.44, 0.01), legacyScrapKg: 4 },
    row('Packing', 'M', 500, 2.5, 10, 0.05),
    row('Flattening', 'KG', 20, 1, 20, 1),
    row('SPI Stores', 'KG', 900, 10, 900, 10));
  expect(lossMetrics(data)).toEqual({
    outputKg: 31.44,
    losses: [
      { unit: 'PCS', actual: 144, rejected: 1, rejectedKg: 0.01 },
      { unit: 'M', actual: 500, rejected: 2.5, rejectedKg: 0.05 },
      { unit: 'KG', actual: 20, rejected: 1, rejectedKg: 1 },
    ],
  });
});

it('retains PCS and known cutting scrap when a weight is unavailable', () => {
  const data = report(null,
    row('Spoke', 'PCS', 100, 3, 1, 0.03),
    { ...row('Cutting & Packing', 'PCS', 20, 1, null, null), processCuttingScrap: 2 });
  expect(lossMetrics(data)).toEqual({
    outputKg: null, losses: [{ unit: 'PCS', actual: 120, rejected: 4, rejectedKg: null }],
  });
  expect(productionRows(data).find(r => r.id === 'Cutting & Packing')).toMatchObject({
    rejected: 1, rejectedKg: null, cuttingKg: 2,
  });
});
