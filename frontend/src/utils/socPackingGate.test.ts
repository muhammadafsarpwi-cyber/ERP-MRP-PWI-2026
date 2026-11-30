import apiService from '../services/api';
import {
  findLinePackingShortfalls,
  isSuperAdminUser,
  lineRequestedGrs,
  loadSocPackingAvailability,
  SocPackingAvailability,
} from './socPackingGate';

jest.mock('../services/api', () => ({ __esModule: true, default: { get: jest.fn() } }));

const AVAIL: SocPackingAvailability = {
  'SOC-2026-05826': {
    'item-002': { packedGrs: 0, dispatchedGrs: 0, availableGrs: 0, gated: true },
    'SPI-FG-SPK-002': { packedGrs: 0, dispatchedGrs: 0, availableGrs: 0, gated: true },
    'item-001': { packedGrs: 50, dispatchedGrs: 0, availableGrs: 50, gated: true },
  },
  'SOC-2026-05870': {
    'item-ccd': { packedGrs: 0, dispatchedGrs: 0, availableGrs: 0, gated: false },
  },
};

describe('SOC packing checkpoint (Sales Delivery form)', () => {
  it('flags a line that asks for more than the packed balance and keeps the backend message wording', () => {
    const shortfalls = findLinePackingShortfalls(
      [
        { id: 'l1', itemId: 'item-002', itemCode: 'SPI-FG-SPK-002', uomCode: 'GRS', quantity: 50, salesOrderNumber: 'SOC-2026-05826' },
        { id: 'l2', itemId: 'item-001', itemCode: 'SPI-FG-SPK-001', uomCode: 'GRS', quantity: 50, salesOrderNumber: 'SOC-2026-05826' },
        { id: 'l3', itemId: 'item-ccd', itemCode: 'CCD-FGR-001', uomCode: 'M', quantity: 2500, salesOrderNumber: 'SOC-2026-05870' },
      ],
      AVAIL,
    );
    expect(shortfalls).toHaveLength(1);
    expect(shortfalls[0].lineIds).toEqual(['l1']);
    expect(shortfalls[0].message).toBe(
      'Insufficient packed stock for SOC SOC-2026-05826, item SPI-FG-SPK-002: Packed 0 GRS, Already Dispatched 0 GRS, Available 0 GRS (Requested 50 GRS).',
    );
  });

  it('adds lines of the same SOC and item, and converts cartons and pieces to GRS', () => {
    expect(lineRequestedGrs({ quantity: 5, uomCode: 'CTN', packagingSize: 10 })).toBe(50);
    expect(lineRequestedGrs({ quantity: 7200, uomCode: 'PCS' })).toBe(50);
    expect(lineRequestedGrs({ quantity: 10, uomCode: 'M' })).toBeNull();
    const shortfalls = findLinePackingShortfalls(
      [
        { id: 'a', itemId: 'item-001', itemCode: 'SPI-FG-SPK-001', uomCode: 'GRS', quantity: 30, description: 'x [SOC: SOC-2026-05826]' },
        { id: 'b', itemId: 'item-001', itemCode: 'SPI-FG-SPK-001', uomCode: 'CTN', packagingSize: 10, quantity: 3, salesOrderNumber: 'SOC-2026-05826' },
      ],
      AVAIL,
    );
    expect(shortfalls.map((s) => [s.requestedGrs, s.availableGrs, s.lineIds])).toEqual([[60, 50, ['a', 'b']]]);
  });

  it('treats only Super Administrators (not plain Administrators) as override users', () => {
    expect(isSuperAdminUser({ roles: [{ name: 'Super Administrator' }] })).toBe(true);
    expect(isSuperAdminUser({ userRoles: [{ role: { code: 'SUPER_ADMIN' } }] })).toBe(true);
    expect(isSuperAdminUser({ roles: [{ name: 'Administrator', code: 'ADMIN' }] })).toBe(false);
    expect(isSuperAdminUser({ userRoles: [{ status: 'INACTIVE', role: { code: 'SUPER_ADMIN' } }] })).toBe(false);
    expect(isSuperAdminUser(null)).toBe(false);
  });

  it('loads availability with socNos as a query parameter and never throws', async () => {
    (apiService.get as jest.Mock).mockResolvedValueOnce({ success: true, data: { enabled: true, bySoc: AVAIL } });
    expect(await loadSocPackingAvailability(['SOC-2026-05826', 'SOC-2026-05826'], 'dn-1')).toEqual({ enabled: true, bySoc: AVAIL });
    expect(apiService.get).toHaveBeenCalledWith('/sales/deliveries/soc-packing-availability', {
      socNos: 'SOC-2026-05826',
      excludeDeliveryId: 'dn-1',
    });
    (apiService.get as jest.Mock).mockRejectedValueOnce(new Error('500'));
    expect(await loadSocPackingAvailability(['SOC-2026-05826'])).toEqual({ enabled: false, bySoc: {} });
  });
});
