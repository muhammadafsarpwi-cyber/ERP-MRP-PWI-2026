import apiService from '../services/api';
import {
  collectDeliverySocs,
  formatPackingStyle,
  formatPackingStylesText,
  loadPackingStylesForSocs,
  lookupLinePackingStyles,
  resolveDeliveryLineSoc,
  withPackingStyleText,
  PackingStylesBySoc,
} from './packingStyles';

jest.mock('../services/api', () => ({ __esModule: true, default: { get: jest.fn() } }));

const MAP: PackingStylesBySoc = {
  'SOC-2026-05805': {
    'SPI-FG-SPK-004': [
      { style: 'MH Packing', cartons: 171, gross: 1710, pcs: 246240, batchNos: ['PKG-2026-0912', 'PKG-2026-0945', 'PKG-2026-0998'] },
      { style: 'Plain White Poly Bag (Without Sticker)', cartons: 83, gross: 830, pcs: 119520, batchNos: ['PKG-2026-0809'] },
    ],
  },
};

describe('packingStyles (Sales Delivery packing style per line)', () => {
  afterEach(() => jest.clearAllMocks());

  it('resolves the line SOC from its own [SOC: ...] tag before the delivery order', () => {
    const delivery = { salesOrderNumber: 'SOC-2026-05815' };
    expect(resolveDeliveryLineSoc({ description: 'Spoke (25 Carton) [SOC: SOC-2026-05805]' }, delivery)).toBe('SOC-2026-05805');
    expect(resolveDeliveryLineSoc({ description: 'Spoke' }, delivery)).toBe('SOC-2026-05815');
    expect(resolveDeliveryLineSoc({ socNumber: 'SOC-2026-05832' }, delivery)).toBe('SOC-2026-05832');
    expect(collectDeliverySocs([{ socNumber: 'A' }, { socNumber: 'A' }, { description: 'x [SOC: B]' }])).toEqual(['A', 'B']);
  });

  it('looks up styles by item id or item code and formats them for screen and print', () => {
    const line = { itemCode: 'SPI-FG-SPK-004', description: 'x [SOC: SOC-2026-05805]' };
    const styles = lookupLinePackingStyles(MAP, line);
    expect(styles).toHaveLength(2);
    expect(formatPackingStyle(styles[0])).toBe('MH Packing: 171 CTN (1,710 GRS)');
    expect(formatPackingStylesText(styles)).toBe(
      'MH Packing: 171 CTN (1,710 GRS); Plain White Poly Bag (Without Sticker): 83 CTN (830 GRS)',
    );
    expect(lookupLinePackingStyles(MAP, { itemCode: 'SPI-FG-SPK-006', socNumber: 'SOC-2026-05805' })).toEqual([]);
    expect(lookupLinePackingStyles(null, line)).toEqual([]);
  });

  it('adds packingStyleText to printable lines without touching lines that have none', () => {
    const out = withPackingStyleText(
      { lines: [{ itemCode: 'SPI-FG-SPK-004', socNumber: 'SOC-2026-05805' }, { itemCode: 'X', socNumber: 'SOC-1' }] },
      MAP,
    );
    expect((out.lines as any[])[0].packingStyleText).toContain('MH Packing');
    expect((out.lines as any[])[1].packingStyleText).toBeUndefined();
  });

  it('calls the endpoint with socNos as a query parameter and returns {} on failure', async () => {
    (apiService.get as jest.Mock).mockResolvedValueOnce({ success: true, data: MAP });
    expect(await loadPackingStylesForSocs(['SOC-2026-05805', 'SOC-2026-05805', ''])).toEqual(MAP);
    expect(apiService.get).toHaveBeenCalledWith('/production/entries/packing-soc-styles', { socNos: 'SOC-2026-05805' });

    (apiService.get as jest.Mock).mockRejectedValueOnce(new Error('403'));
    expect(await loadPackingStylesForSocs(['SOC-2026-05805'])).toEqual({});
    expect(await loadPackingStylesForSocs([])).toEqual({});
  });
});
