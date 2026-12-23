import { computeMaintenanceKpis, jobCardDowntimeMinutes } from './maintenance-kpi.util';
import { parsePktDateTime, recordDowntime } from './job-card-downtime.util';
import {
  componentLifeAlarm,
  convertProductionToLifeUnit,
  normalizeLifeUnit,
  usedInLifeUnit,
} from '../../machine-tooling/services/component-life-alarm.util';

const t = (h: number) => new Date(Date.UTC(2026, 0, 1, h)).toISOString();

describe('Maintenance Phase 2 - KPIs read CLOSED, downtime from Reported At', () => {
  it('measures downtime from reported to closed, legacy APPROVED counted as closed', () => {
    expect(jobCardDowntimeMinutes({ machineId: 'm', maintenanceType: 'BREAKDOWN', currentStatus: 'CLOSED', requestedAt: t(0), closedAt: t(5) })).toBe(300);
    expect(jobCardDowntimeMinutes({ machineId: 'm', maintenanceType: 'BREAKDOWN', currentStatus: 'APPROVED', requestedAt: t(0), approvedAt: t(2) })).toBe(120);
    expect(jobCardDowntimeMinutes({ machineId: 'm', maintenanceType: 'BREAKDOWN', currentStatus: 'IN_PROGRESS', requestedAt: t(0), completedAt: t(2) })).toBeNull();
  });

  it('measures to the entered closing time, not to the approval the next day', () => {
    const card = { machineId: 'm', maintenanceType: 'BREAKDOWN', currentStatus: 'CLOSED', requestedAt: t(0) };
    expect(jobCardDowntimeMinutes({ ...card, closedAt: t(2), approvedAt: t(30) })).toBe(120);
    // Closed before closed_at followed the entered time: closed_at holds the approval time.
    expect(jobCardDowntimeMinutes({ ...card, closedAt: t(30), approvedAt: t(30), downtimeEnd: t(2) })).toBe(120);
  });

  it('records downtime and reads a time without an offset as Pakistan time', () => {
    const card: any = { requestedAt: t(0) };
    recordDowntime(card, new Date(t(2)));
    expect(card).toMatchObject({ downtimeStart: new Date(t(0)), downtimeEnd: new Date(t(2)), downtimeMinutes: 120 });
    expect(parsePktDateTime('2026-12-22T20:00').toISOString()).toBe('2026-12-22T15:00:00.000Z');
    expect(parsePktDateTime('2026-12-22T15:00:00.000Z').toISOString()).toBe('2026-12-22T15:00:00.000Z');
  });

  it('computes MTTR, MTBF and Availability from closed failures', () => {
    const k = computeMaintenanceKpis([
      { machineId: 'm', maintenanceType: 'BREAKDOWN', currentStatus: 'CLOSED', requestedAt: t(0), closedAt: t(2) },
      { machineId: 'm', maintenanceType: 'BREAKDOWN', currentStatus: 'CLOSED', requestedAt: t(10), closedAt: t(12) },
      { machineId: 'm', maintenanceType: 'PREVENTIVE', currentStatus: 'OPEN', requestedAt: t(13) },
      { machineId: 'm', maintenanceType: 'BREAKDOWN', currentStatus: 'CANCELLED', requestedAt: t(14) },
    ]);
    expect(k.mttrMinutes).toBe(120);
    expect(k.mtbfMinutes).toBe(480);
    expect(k.availabilityPercent).toBe(80);
    expect(k.closedJobs).toBe(2);
    expect(k.openJobs).toBe(1);
  });
});

describe('Maintenance Phase 2 - component life alarms (PCS / MTR / KG)', () => {
  it('maps UOM codes to life units', () => {
    expect(normalizeLifeUnit('KG')).toBe('KG');
    expect(normalizeLifeUnit('Mtr')).toBe('MTR');
    expect(normalizeLifeUnit('PCS')).toBe('PCS');
    expect(normalizeLifeUnit(null)).toBe('PCS');
  });

  it('raises WARNING at 85 % and CRITICAL at 100 %', () => {
    expect(componentLifeAlarm(840, 1000).level).toBe('OK');
    expect(componentLifeAlarm(850, 1000)).toMatchObject({ level: 'WARNING', label: 'Due Soon' });
    expect(componentLifeAlarm(1000, 1000)).toMatchObject({ level: 'CRITICAL', label: 'Life Reached - Replace Component', remaining: 0 });
    expect(componentLifeAlarm(10, null).level).toBe('NOT_SET');
  });

  it('converts production into KG and MTR', () => {
    expect(convertProductionToLifeUnit({ quantity: 100, entryUomCode: 'PCS', weightPerPiece: 0.5 }, 'KG')).toBe(50);
    expect(convertProductionToLifeUnit({ quantity: 100, entryUomCode: 'PCS', lengthPerPiece: 2 }, 'MTR')).toBe(200);
    expect(convertProductionToLifeUnit({ quantity: 30, entryUomCode: 'KG', weightPerMeter: 0.3 }, 'MTR')).toBe(100);
    expect(convertProductionToLifeUnit({ quantity: 100, entryUomCode: 'PCS' }, 'KG')).toBeNull();
  });

  it('scales earlier mounting sessions into the life unit', () => {
    expect(usedInLifeUnit({ unit: 'PCS', usedPieces: 500, sinceInstallPieces: 100, sinceInstallInUnit: null })).toBe(500);
    expect(usedInLifeUnit({ unit: 'KG', usedPieces: 500, sinceInstallPieces: 100, sinceInstallInUnit: 50 })).toBe(250);
  });
});
