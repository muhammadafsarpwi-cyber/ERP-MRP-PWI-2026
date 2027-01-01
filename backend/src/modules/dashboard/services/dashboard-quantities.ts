/** Keep unrounded physical quantities until the response boundary. */
export interface Packaging {
  itemCode?: string | null;
  itemType?: string | null;
  packagingType?: string | null;
  packagingUnit?: string | null;
  packagingSize?: number | string | null;
}

const standardSpoke = /^(SPI-FG-SPK-|FG-NP-)/;
const specialSpoke = /^SPI-FG-SPK-01[1-3]$/;
const cable = /^CCD-FGR-/;
const lengths = [200, 250, 500];
const upper = (s?: string | null) => s?.trim().toUpperCase() ?? '';

export function packOf(item?: Packaging | null) {
  const code = upper(item?.itemCode);
  const size = Number(item?.packagingSize);
  const unit = upper(item?.packagingUnit);
  const type = upper(item?.packagingType);
  const finished = upper(item?.itemType) === 'FINISHED_GOOD';
  const coil = finished && cable.test(code) && type === 'COIL' && unit === 'COIL' && lengths.includes(size);
  const carton = finished && standardSpoke.test(code) && ['BOX', 'CARTON', 'CTN'].includes(type)
    && ['CTN', 'CARTON', 'CARTONS'].includes(unit);
  const pieces = specialSpoke.test(code) ? (size === 10.556 ? 1520 : null) : (size === 10 ? 1440 : null);
  return { coilLength: coil ? size : null, piecesPerCarton: carton ? pieces : null };
}

export function canonical(code?: string | null) {
  const c = upper(code);
  if (['PCS', 'PC', 'EA', 'NOS', 'NO', 'UNIT', 'PIECE', 'PIECES'].includes(c)) return { unit: 'PCS', factor: 1 };
  if (['GRS', 'GROSS'].includes(c)) return { unit: 'PCS', factor: 144 };
  if (['DOZ', 'DZ'].includes(c)) return { unit: 'PCS', factor: 12 };
  if (['PAIR', 'PRS'].includes(c)) return { unit: 'PCS', factor: 2 };
  if (['MTR', 'MTRS', 'M', 'METER', 'METRE', 'METERS', 'METRES'].includes(c)) return { unit: 'MTR', factor: 1 };
  if (c === 'KM') return { unit: 'MTR', factor: 1000 };
  if (['COIL', 'COILS'].includes(c)) return { unit: 'COIL', factor: 1 };
  if (['CTN', 'CARTON', 'CARTONS'].includes(c)) return { unit: 'CTN', factor: 1 };
  if (['KG', 'KGS', 'KGM', 'KILOGRAM', 'KILOGRAMS'].includes(c)) return { unit: 'KG', factor: 1 };
  return { unit: c, factor: 1 };
}

export function physical(value: unknown, code?: string | null, item?: Packaging | null) {
  const { unit, factor } = canonical(code);
  const quantity = Number(value ?? 0) * factor;
  const { coilLength, piecesPerCarton } = packOf(item);
  if (unit === 'CTN' && piecesPerCarton) return { unit: 'PCS', quantity: quantity * piecesPerCarton };
  if (unit === 'COIL' && coilLength) return { unit: 'MTR', quantity: quantity * coilLength };
  return { unit, quantity };
}

export const roundQty = (n: number, precision = 2) =>
  Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 10 ** precision) / 10 ** precision;

export class Quantities {
  private pcs = 0;
  private meters = 0;
  private kg = 0;
  private cartons = 0;
  private coils = 0;
  private readonly metersByCoilLength = new Map<number, number>();
  private readonly pcsByCartonSize = new Map<number, number>();
  private missingCarton = false;
  private missingCoil = false;
  private hasCarton = false;
  private hasCoil = false;

  add(value: unknown, code?: string | null, item?: Packaging | null) {
    const { unit, quantity } = physical(value, code, item);
    const { coilLength, piecesPerCarton } = packOf(item);
    if (unit === 'PCS') {
      this.pcs += quantity;
      if (piecesPerCarton) {
        this.hasCarton = true;
        this.cartons += quantity / piecesPerCarton;
        this.pcsByCartonSize.set(piecesPerCarton, (this.pcsByCartonSize.get(piecesPerCarton) ?? 0) + quantity);
      } else if (quantity) this.missingCarton = true;
    } else if (unit === 'MTR') {
      this.meters += quantity;
      if (coilLength) {
        this.hasCoil = true;
        this.coils += quantity / coilLength;
        this.metersByCoilLength.set(coilLength, (this.metersByCoilLength.get(coilLength) ?? 0) + quantity);
      } else if (quantity) this.missingCoil = true;
    } else if (unit === 'KG') this.kg += quantity;
    return this;
  }

  result() {
    const coilLengthAvailable = this.hasCoil && !this.missingCoil;
    return {
      // Preserve the verified subsets even when a mixed WIP/FG total cannot be converted.
      byCoilLength: Array.from(this.metersByCoilLength, ([length, meters]) => ({
        length, meters: roundQty(meters, 4), equivalentCoils: roundQty(meters / length, 8),
      })).sort((a, b) => a.length - b.length),
      byCartonSize: Array.from(this.pcsByCartonSize, ([size, pcs]) => ({
        size, pcs: roundQty(pcs, 4), cartons: roundQty(pcs / size, 6),
      })).sort((a, b) => a.size - b.size),
      pcs: roundQty(this.pcs, 4), grs: roundQty(this.pcs / 144),
      cartons: this.hasCarton && !this.missingCarton ? roundQty(this.cartons, 6) : null,
      meters: roundQty(this.meters, 4), kg: roundQty(this.kg, 4),
      equivalentCoils: coilLengthAvailable ? roundQty(this.coils, 8) : null, coilLengthAvailable,
    };
  }
}

export type Paired = ReturnType<Quantities['result']>;
export const paired = (value: unknown, code?: string | null, item?: Packaging | null) =>
  new Quantities().add(value, code, item).result();

export function describeQuantity(value: unknown, code: string, item: Packaging) {
  const format = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 6 });
  const q = paired(value, code, item);
  const { unit } = canonical(code);
  const base = format(Number(value)) + ' ' + (code || 'unit unknown');
  if (unit === 'MTR' && q.equivalentCoils != null) return base + ' (' + format(q.equivalentCoils) + ' equivalent coils)';
  if (unit === 'PCS' && ['GRS', 'GROSS'].includes(upper(code))) return base + ' (' + format(q.pcs) + ' PCS)';
  if (unit === 'PCS' || (unit === 'CTN' && q.cartons != null)) return base + ' (' + format(q.grs) + ' GRS)';
  return base;
}

/** Aliases are internal SQL identifiers, never request parameters. */
export function packColumns(alias: string) {
  return `${alias}.item_code AS "itemCode", ${alias}.item_type AS "itemType",
    ${alias}.packaging_type AS "packagingType", ${alias}.packaging_unit AS "packagingUnit",
    ${alias}.packaging_size AS "packagingSize"`;
}

export class StockQuantities {
  private onHand = new Quantities();
  private reserved = new Quantities();
  private available = new Quantities();

  add(stock: { onHand: unknown; reserved: unknown; available: unknown }, code: string, item: Packaging) {
    this.onHand.add(stock.onHand, code, item);
    this.reserved.add(stock.reserved, code, item);
    this.available.add(stock.available, code, item);
  }

  result() {
    return { onHand: this.onHand.result(), reserved: this.reserved.result(), available: this.available.result() };
  }
}
