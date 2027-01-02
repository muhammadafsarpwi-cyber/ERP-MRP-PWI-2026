import type { DivisionCode } from './salesMarketingData';

export interface MasterPack {
  itemCode?: string;
  packagingSize?: string | number | null;
  packagingUnit?: string | null;
  packagingType?: string | null;
}

/** Size in the selling unit, using only the item master. */
export function sellingPackSize(division: DivisionCode, item?: MasterPack | null): number | null {
  const size = Number(item?.packagingSize);
  if (!item || !Number.isFinite(size) || size <= 0) return null;
  const unit = item.packagingUnit?.trim();
  if (division === 'CCD') {
    if (unit && !/^coils?$/i.test(unit)) return null;
    return item.packagingType && !/^coil$/i.test(item.packagingType) ? null : size;
  }
  if (division !== 'SPI' || !/^(ctn|cartons?)$/i.test(unit ?? '')) return null;
  if (/^SPI-FG-SPK-01[123]$/i.test(item.itemCode ?? '')) return 1520 / 144;
  return size === 10 ? 1440 / 144 : null;
}

export function packCount(qty: number, size: number | null) {
  if (size == null || size <= 0 || !Number.isFinite(size)) return null;
  return qty / size;
}

// A partial pack count would understate a mixed order. Round only for display.
export function addPacks(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const equivalent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
export function qtyParts(qty: number, code: 'SPI' | 'CCD', packs: number | null) {
  const secondary: string[] = [];
  if (code === 'SPI') secondary.push(decimal.format(qty * 144) + ' PCS');
  if (packs != null) secondary.push(equivalent.format(packs) + (code === 'CCD' ? ' Coils' : ' CTN'));
  return { qty: decimal.format(qty), unit: code === 'CCD' ? 'M' : 'GRS', pack: secondary.join(' · ') };
}

export function formatQuantity(qty: number, code: DivisionCode, packs: number | null) {
  if (code === 'OTHER') return decimal.format(qty);
  const p = qtyParts(qty, code, packs);
  return [p.qty + ' ' + p.unit, p.pack].filter(Boolean).join(' / ');
}
