import { buildFgrAvailableWhatsApp, type FgrAvailableWhatsAppRow } from './packingWhatsApp';

const row = (over: Partial<FgrAvailableWhatsAppRow>): FgrAvailableWhatsAppRow => ({
  customerName: 'CROWN FIT PAKISTAN',
  socNo: 'SOC-2026-05831',
  isSafetyStock: false,
  itemId: 'spk002',
  itemCode: 'SPI-FG-SPK-002',
  itemName: '250X17 Inn / Out Spoke Butted__CD-250X17 Nipple',
  uom: 'GRS',
  packingStyle: 'Customer Branded Printed Bag',
  readyCartons: 123,
  readyQty: 1230,
  readyPcs: 177120,
  readyWeightKg: 2100.5,
  readyValue: 1168500,
  ...over,
});

describe('buildFgrAvailableWhatsApp (Sales Intelligence: FGR Available)', () => {
  it('lists customer, SOC, item and each packing style, then the executive totals', () => {
    const text = buildFgrAvailableWhatsApp({
      warehouse: 'FG Dispatch Warehouse · Spoke Division (DIV-001-SPI)',
      rows: [
        row({ customerName: 'CROWN FIT PAKISTAN ' }),
        row({ packingStyle: 'Plain White Poly Bag (Without Sticker)', readyCartons: 22, readyQty: 220, readyPcs: 31680, readyWeightKg: 380, readyValue: 209000 }),
        row({
          customerName: 'Safety Stock / Unassigned',
          socNo: null,
          isSafetyStock: true,
          itemId: 'spk004',
          itemCode: 'SPI-FG-SPK-004',
          itemName: '250*17 Spoke',
          packingStyle: 'Plain White Poly Bag (Without Sticker)',
          readyCartons: 67,
          readyQty: 670,
          readyPcs: 96480,
          readyWeightKg: 1200,
          readyValue: 0,
        }),
        row({ readyQty: 0, readyCartons: 0, packingStyle: 'CS Packing' }),
      ],
    });
    expect(text).toContain('FGR FINISHED GOODS WAREHOUSE STOCK REPORT');
    expect(text).toContain('FG Dispatch Warehouse · Spoke Division (DIV-001-SPI)');
    expect(text).toContain('*Customer 1: CROWN FIT PAKISTAN*');
    expect(text).toContain('• SOC #: SOC-2026-05831');
    expect(text).toContain('1. *SPI-FG-SPK-002*');
    expect(text).toContain('• Packing Style: Customer Branded Printed Bag — *123 CTN / 1,230 GRS*');
    expect(text).toContain('• Packing Style: Plain White Poly Bag (Without Sticker) — *22 CTN / 220 GRS*');
    expect(text).toContain('• Cartons: *145 CTN*');
    expect(text).toContain('• Gross: *1,450 GRS*');
    expect(text).toContain('*Customer 2: Safety Stock / Unassigned*');
    expect(text).toContain('• SOC #: Not tagged');
    expect(text).not.toContain('CS Packing');
    expect(text).toContain('2,120 GRS');
    expect(text).toContain('212 CTN');
    expect(text).toContain('PKR 1,377,500');
  });
});
