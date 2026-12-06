export type CostingDivision = 'CCD' | 'SPOKE';

export interface CostingRecipe {
  steelGrams: number;
  linerGrams: number;
  compoundGrams: number;
  nippleCostPerPack: number;
  packingPerPack: number;
  wastagePct: number;
}

export interface CostingRateInfo {
  rate: number;
  source: 'STOCK_LEDGER' | 'PURCHASE_ORDER' | 'ITEM_MASTER' | 'SAVED' | 'NONE';
  itemCodes: string[];
}

export interface CostingProduct {
  itemId: string;
  itemCode: string;
  itemName: string;
  sizeMm: number | null;
  linerApplicable?: boolean;
  producedQty: number;
  entryCount: number;
  recipe: CostingRecipe;
  recipeDefaults: CostingRecipe;
  sellingPrice: number;
  sellingPriceSource: string;
}

export const OVERHEAD_FIELDS = [
  { key: 'electricity', label: 'Electricity Bill (K-Electric / WAPDA)' },
  { key: 'generator_fuel', label: 'Generator Fuel / Diesel' },
  { key: 'salaries', label: 'Salaries (Monthly Staff & Operators)' },
  { key: 'overtime', label: 'Overtime (Production & Floor OT)' },
  { key: 'allowances_benefits', label: 'Allowances & Benefits' },
  { key: 'water_gas', label: 'Water & Gas Bills' },
  { key: 'maintenance_tooling', label: 'Machine Maintenance, Dies & Tooling' },
  { key: 'rent_admin_other', label: 'Factory Rent, Admin & Other Overheads' },
] as const;
export type OverheadKey = (typeof OVERHEAD_FIELDS)[number]['key'];
export type OverheadValues = Record<OverheadKey, number>;

export interface CostingSheetData {
  division: CostingDivision;
  divisionLabel: string;
  divisionCode: string;
  baseUnit: 'M' | 'PCS';
  packFactor: number;
  period: { from: string; to: string };
  totalProducedQty: number;
  rates: Record<string, CostingRateInfo>;
  products: CostingProduct[];
  overheads: OverheadValues;
  overheadsSaved: boolean;
  overheadsUpdatedAt: string | null;
  overheadNotes: string | null;
  profileUpdatedAt: string | null;
}

export interface CostingRates {
  steelWire: number;
  pvcCompound: number;
  peLiner: number;
}

/** Unit presentation per division. Costs are computed per base unit (M or piece). */
export interface DivisionUnits {
  /** Main pricing unit: Meter (CCD) or Gross (Spoke). */
  primaryLabel: string;
  primaryFactor: number;
  /** Secondary unit: 100M Coil (CCD) or Piece (Spoke). */
  secondaryLabel: string;
  secondaryFactor: number;
  /** Pack unit used for packing / nipple costs: 100M Coil or Gross. */
  packLabel: string;
  packFactor: number;
  outputLabel: string;
  outputFactor: number;
  gramsLabel: string;
}

export const DIVISION_UNITS: Record<CostingDivision, DivisionUnits> = {
  CCD: {
    primaryLabel: 'M',
    primaryFactor: 1,
    secondaryLabel: '100M Coil',
    secondaryFactor: 100,
    packLabel: '100M Coil',
    packFactor: 100,
    outputLabel: 'M',
    outputFactor: 1,
    gramsLabel: 'Grams / Meter',
  },
  SPOKE: {
    primaryLabel: 'Gross',
    primaryFactor: 144,
    secondaryLabel: 'Piece',
    secondaryFactor: 1,
    packLabel: 'Gross',
    packFactor: 144,
    outputLabel: 'GRS',
    outputFactor: 144,
    gramsLabel: 'Grams / Piece',
  },
};

export interface CostingRow {
  product: CostingProduct;
  outputDisplay: number;
  /** All values below are per base unit (M or piece). */
  steelCost: number;
  linerCost: number;
  compoundCost: number;
  nippleCost: number;
  packingCost: number;
  wastageCost: number;
  materialCost: number;
  overheadCost: number;
  totalCost: number;
  sellingPrice: number;
  profit: number;
  marginPct: number | null;
}

const n = (v: unknown): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

export const totalOverheads = (o: OverheadValues): number =>
  OVERHEAD_FIELDS.reduce((s, f) => s + n(o[f.key]), 0);

export function computeRow(
  division: CostingDivision,
  product: CostingProduct,
  recipe: CostingRecipe,
  rates: CostingRates,
  overheadPerBase: number,
  sellingPricePerPrimary: number,
): CostingRow {
  const u = DIVISION_UNITS[division];
  const steelCost = (n(recipe.steelGrams) / 1000) * n(rates.steelWire);
  const linerCost = division === 'CCD' ? (n(recipe.linerGrams) / 1000) * n(rates.peLiner) : 0;
  const compoundCost = division === 'CCD' ? (n(recipe.compoundGrams) / 1000) * n(rates.pvcCompound) : 0;
  const nippleCost = division === 'SPOKE' ? n(recipe.nippleCostPerPack) / u.packFactor : 0;
  const packingCost = n(recipe.packingPerPack) / u.packFactor;
  const wastageCost = ((steelCost + linerCost + compoundCost + nippleCost) * n(recipe.wastagePct)) / 100;
  const materialCost = steelCost + linerCost + compoundCost + nippleCost + packingCost + wastageCost;
  const totalCost = materialCost + overheadPerBase;
  const sellingPrice = n(sellingPricePerPrimary) / u.primaryFactor;
  const profit = sellingPrice - totalCost;
  return {
    product,
    outputDisplay: n(product.producedQty) / u.outputFactor,
    steelCost,
    linerCost,
    compoundCost,
    nippleCost,
    packingCost,
    wastageCost,
    materialCost,
    overheadCost: overheadPerBase,
    totalCost,
    sellingPrice,
    profit,
    marginPct: sellingPrice > 0 ? (profit / sellingPrice) * 100 : null,
  };
}

export interface CostingSummary {
  totalOutputDisplay: number;
  totalOverheads: number;
  overheadPerBase: number;
  avgMaterialPerBase: number;
  avgMarginPct: number | null;
  totalRevenue: number;
  totalCost: number;
  totalProfit: number;
}

/** Output-weighted averages; falls back to simple averages when nothing was produced. */
export function summarize(rows: CostingRow[], overheads: OverheadValues, totalProducedBase: number, division: CostingDivision): CostingSummary {
  const u = DIVISION_UNITS[division];
  const oh = totalOverheads(overheads);
  const weightOf = (r: CostingRow) => (totalProducedBase > 0 ? n(r.product.producedQty) : 1);
  const weight = rows.reduce((s, r) => s + weightOf(r), 0);
  const avgMaterial = weight > 0 ? rows.reduce((s, r) => s + r.materialCost * weightOf(r), 0) / weight : 0;
  const priced = rows.filter((r) => r.sellingPrice > 0);
  const revenue = priced.reduce((s, r) => s + r.sellingPrice * weightOf(r), 0);
  const profit = priced.reduce((s, r) => s + r.profit * weightOf(r), 0);
  const totalRevenue = rows.reduce((s, r) => s + r.sellingPrice * n(r.product.producedQty), 0);
  const totalCost = rows.reduce((s, r) => s + r.totalCost * n(r.product.producedQty), 0);
  return {
    totalOutputDisplay: totalProducedBase / u.outputFactor,
    totalOverheads: oh,
    overheadPerBase: totalProducedBase > 0 ? oh / totalProducedBase : 0,
    avgMaterialPerBase: avgMaterial,
    avgMarginPct: revenue > 0 ? (profit / revenue) * 100 : null,
    totalRevenue,
    totalCost,
    totalProfit: totalRevenue - totalCost,
  };
}

export const fmtMoney = (v: number): string =>
  `Rs. ${fmtQty(v, 2)}`;

export const fmtQty = (v: number, minimumFractionDigits: 0 | 2 = 0): string =>
  n(v).toLocaleString('en-PK', { minimumFractionDigits, maximumFractionDigits: 2 });

export const fmtPct = (v: number | null): string => (v == null ? '—' : `${v.toFixed(2)}%`);
