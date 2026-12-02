import { buildFgrAvailableWhatsApp, type FgrAvailableWhatsAppRow } from './packingWhatsApp';

const row = (over: Partial<FgrAvailableWhatsAppRow>): FgrAvailableWhatsAppRow => ({
  customerName: 'ALI SHAH AUTOS ',
  socNo: 'SOC-2026-05805',
  isSafetyStock: false,
  itemId: 'spk004',
  itemCode: 'SPI-FG-SPK-004',
  itemName: '250*17 Inn / Out Spoke Straight__RM-250*17 Nipple',
  uom: 'GRS',
  packingStyle: 'MH Packing',
  readyCartons: 61,
  readyQty: 610,
  readyPcs: 87840,
  readyWeightKg: 1155.1,
  readyValue: 579500,
  ...over,
});

describe('buildFgrAvailableWhatsApp (Sales Intelligence: FGR Available)', () => {
  const text = buildFgrAvailableWhatsApp({
    warehouse: 'FG Dispatch Warehouse · Spoke Division (DIV-001-SPI)',
    rows: [
      row({}),
      row({
        socNo: 'SOC-2026-05832',
        itemId: 'spk006',
        itemCode: 'SPI-FG-SPK-006',
        itemName: '300X17 S9 Inn / Out Spoke Straight__125-S9 Nipple',
        readyCartons: 88,
        readyQty: 880,
        readyPcs: 126720,
        readyWeightKg: 2030.4,
        readyValue: 0,
      }),
      row({
        socNo: 'SOC-2026-05832',
        itemId: 'spk006',
        itemCode: 'SPI-FG-SPK-006',
        itemName: '300X17 S9 Inn / Out Spoke Straight__125-S9 Nipple',
        packingStyle: 'Plain White Poly Bag (Without Sticker)',
        readyCartons: 64,
        readyQty: 640,
        readyPcs: 92160,
        readyWeightKg: 1477,
        readyValue: 0,
      }),
      row({
        customerName: 'Safety Stock / Unassigned',
        socNo: null,
        isSafetyStock: true,
        itemId: 'spk009',
        itemCode: 'SPI-FG-SPK-009',
        itemName: '125-300X18 Inn / Out Spoke Butted__125 - 300X17 Nipple',
        packingStyle: 'Not recorded',
        readyCartons: 48,
        readyQty: 480,
        readyPcs: 69120,
        readyWeightKg: 0,
        readyValue: 0,
      }),
      row({ readyQty: 0, readyCartons: 0, packingStyle: 'CS Packing' }),
    ],
  });

  it('renders each item in the exact five-line block under its SOC and packing style', () => {
    expect(text).toContain(
      [
        '*Customer 1: ALI SHAH AUTOS*',
        '• SOC #: SOC-2026-05805 | Packing Style: MH Packing',
        '1. *SPI-FG-SPK-004*',
        '• 250*17 Inn / Out Spoke Straight__RM-250*17 Nipple',
        '• 61 CTN / 610 GRS __ Weight: 1,155.1 KG',
      ].join('\n'),
    );
  });

  it('starts a new SOC + packing style group for each style of the same item', () => {
    expect(text).toContain(
      [
        '• SOC #: SOC-2026-05832 | Packing Style: MH Packing',
        '1. *SPI-FG-SPK-006*',
        '• 300X17 S9 Inn / Out Spoke Straight__125-S9 Nipple',
        '• 88 CTN / 880 GRS __ Weight: 2,030.4 KG',
        '• SOC #: SOC-2026-05832 | Packing Style: Plain White Poly Bag (Without Sticker)',
        '1. *SPI-FG-SPK-006*',
        '• 300X17 S9 Inn / Out Spoke Straight__125-S9 Nipple',
        '• 64 CTN / 640 GRS __ Weight: 1,477 KG',
      ].join('\n'),
    );
  });

  it('uses Unassigned (Safety Stock) without a SOC and omits a zero weight', () => {
    expect(text).toContain(
      [
        '*Customer 2: Safety Stock / Unassigned*',
        '• SOC #: Unassigned (Safety Stock) | Packing Style: Not recorded',
        '1. *SPI-FG-SPK-009*',
        '• 125-300X18 Inn / Out Spoke Butted__125 - 300X17 Nipple',
        '• 48 CTN / 480 GRS',
      ].join('\n'),
    );
    expect(text).not.toContain('480 GRS __ Weight');
  });

  it('has no separate Pieces, Gross or Cartons lines, hides zero rows and shows only Gross, Cartons and Weight totals', () => {
    expect(text).not.toMatch(/• (Pieces|Gross|Cartons):/);
    expect(text).not.toContain('CS Packing');
    expect(text).not.toContain('AUTOS *');
    expect(text).toContain('FGR AVAILABLE — READY FOR DISPATCH REPORT');
    expect(text).toContain('FG Dispatch Warehouse · Spoke Division (DIV-001-SPI)');
    expect(text).toContain('*Total Gross:* 2,610 GRS');
    expect(text).toContain('*Total Cartons:* 261 CTN');
    expect(text).toContain('*Total Weight:* 4,662.5 KG');
    expect(text).not.toContain('375,840 PCS');
    expect(text).not.toContain('Total Available Pieces');
    expect(text).not.toContain('PKR 579,500');
    expect(text).not.toContain('Valuation');
  });
});
