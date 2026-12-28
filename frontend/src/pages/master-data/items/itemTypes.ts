// Canonical item type order (business-driven, NOT alphabetical and NOT DB
// insertion order). Used by the item master navigation, filter dropdowns and
// forms so the item hierarchy is always presented identically everywhere.
export const ITEM_TYPES = [
  { value: 'RAW_MATERIAL', label: 'Raw Material' },
  { value: 'WORK_IN_PROGRESS', label: 'Work in Progress' },
  { value: 'SEMI_FINISHED', label: 'Semi-Finished' },
  { value: 'FINISHED_GOOD', label: 'Finished Good' },
  { value: 'PACKAGING_MATERIAL', label: 'Packaging Material' },
  { value: 'CONSUMABLE', label: 'Consumable' },
  { value: 'SPARE_PART', label: 'Spare Part' },
  { value: 'SERVICE', label: 'Service' },
  { value: 'ASSET', label: 'Asset' },
  { value: 'OTHER', label: 'Other' },
];

export const STATUS_OPTIONS = ['ACTIVE', 'INACTIVE', 'DISCONTINUED'];

export const ROUTE_TYPES = [
  { value: 'DIRECT_SPOKE', label: 'Direct Spoke' },
  { value: 'STANDARD_SPD', label: 'Standard SPD' },
  { value: 'NIPPLE', label: 'Nipple' },
  { value: 'CCD', label: 'CCD' },
  { value: 'CUSTOM', label: 'Custom' },
];

export const statusColorMap: Record<string, string> = {
  ACTIVE: 'green',
  INACTIVE: 'red',
  DISCONTINUED: 'orange',
};

export const TRACKING_SWITCHES = [
  { name: 'isPurchasable', label: 'Purchasable' },
  { name: 'isSellable', label: 'Sellable' },
  { name: 'isManufacturable', label: 'Manufacturable' },
  { name: 'isStockItem', label: 'Stock Item' },
  { name: 'trackInventory', label: 'Track Inventory' },
  { name: 'batchTracked', label: 'Batch Tracked' },
  { name: 'serialTracked', label: 'Serial Tracked' },
  { name: 'expiryTracked', label: 'Expiry Tracked' },
] as const;

export const routeColorMap: Record<string, string> = {
  DIRECT_SPOKE: 'green',
  STANDARD_SPD: 'blue',
  NIPPLE: 'purple',
  CCD: 'orange',
  CUSTOM: 'default',
  CONTROL_CABLE: 'cyan',
  SPOKE: 'geekblue',
};

export interface ProcessStep {
  sequence: number;
  name: string;
  departmentId?: string | null;
  departmentName?: string | null;
  divisionId?: string | null;
  divisionName?: string | null;
  sectionId?: string | null;
  sectionName?: string | null;
  outputItemId?: string | null;
}

export interface Item {
  id: string;
  companyId?: string;
  itemCode: string;
  sku?: string | null;
  name: string;
  shortName?: string | null;
  description?: string | null;
  notes?: string | null;
  itemType: string;
  materialRoleUsage?: string | null;
  categoryId?: string | null;
  categoryName?: string | null;
  category?: { id: string; categoryCode?: string; name: string } | null;
  company?: { id: string; companyCode?: string; legalName?: string | null; tradeName?: string | null } | null;
  barcode?: string | null;
  manufacturerPartNumber?: string | null;
  brand?: string | null;
  model?: string | null;
  baseUomId?: string | null;
  baseUomName?: string | null;
  baseUom?: { id: string; code?: string; name?: string } | null;
  purchaseUomId?: string | null;
  purchaseUom?: { id: string; code?: string; name?: string } | null;
  salesUomId?: string | null;
  salesUom?: { id: string; code?: string; name?: string } | null;
  divisionId?: string | null;
  sectionId?: string | null;
  departmentId?: string | null;
  divisionName?: string | null;
  sectionName?: string | null;
  departmentName?: string | null;
  division?: { id: string; divisionCode: string; name: string } | null;
  section?: { id: string; sectionCode: string; name: string } | null;
  department?: { id: string; departmentCode: string; name: string } | null;
  wireSizeMm?: number | null;
  diameterMm?: number | null;
  thicknessMm?: number | null;
  widthMm?: number | null;
  routeType?: string | null;
  routeTypeId?: string | null;
  routeTypeRef?: { id: string; routeCode: string; name: string } | null;
  process1?: string | null;
  process2?: string | null;
  process3?: string | null;
  process4?: string | null;
  process5?: string | null;
  process6?: string | null;
  processes?: ProcessStep[] | null;
  finalProduct?: string | null;
  packingNextStep?: string | null;
  packagingType?: string | null;
  packagingSize?: number | null;
  packagingUnit?: string | null;
  weightPerPiece?: number | null;
  piecesPerKg?: number | null;
  weightPerMeter?: number | null;
  origin?: 'LOCAL' | 'IMPORTED';
  importCategory?: 'PE_LINER' | 'TOOLING' | 'OTHER_IMPORTED' | null;
  priorityTier?: 'HIGH_CRITICAL' | 'MEDIUM_CONSUMABLE' | 'GENERAL_STORE';
  gramsPerMeter?: number | null;
  lengthPerPiece?: number | null;
  isStockItem?: boolean;
  trackInventory?: boolean;
  batchTracked?: boolean;
  serialTracked?: boolean;
  expiryTracked?: boolean;
  isPurchasable?: boolean;
  isSellable?: boolean;
  isManufacturable?: boolean;
  minimumStockLevel?: number | null;
  maximumStockLevel?: number | null;
  reorderLevel?: number | null;
  safetyStockLevel?: number | null;
  leadTimeDays?: number | null;
  costPrice?: number | null;
  sellingPrice?: number | null;
  status: string;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdByName?: string | null;
  updatedByName?: string | null;
  barcodes?: Array<{ id: string; barcodeType?: string; barcode?: string; status?: string }>;
  // TASK #33: Production Flow Mapping
  sourceItemId?: string | null;
  sourceItem?: { id: string; itemCode: string; name: string; wireSizeMm?: number | null; diameterMm?: number | null; lengthPerPiece?: number | null; departmentId?: string | null; itemType?: string; baseUomName?: string | null } | null;
  operationalSequenceMask?: string[] | null;
  productionInItemId?: string | null;
  productionInItemId2?: string | null;
  productionInItemId3?: string | null;
  productionInItem?: { id: string; itemCode: string; name: string; wireSizeMm?: number | null; diameterMm?: number | null; lengthPerPiece?: number | null; departmentId?: string | null; itemType?: string; baseUomName?: string | null } | null;
  productionInItem2?: { id: string; itemCode: string; name: string; wireSizeMm?: number | null; diameterMm?: number | null; lengthPerPiece?: number | null; departmentId?: string | null; itemType?: string; baseUomName?: string | null } | null;
  productionInItem3?: { id: string; itemCode: string; name: string; wireSizeMm?: number | null; diameterMm?: number | null; lengthPerPiece?: number | null; departmentId?: string | null; itemType?: string; baseUomName?: string | null } | null;
  productionOutItem?: { id: string; itemCode: string; name: string; wireSizeMm?: number | null; diameterMm?: number | null; lengthPerPiece?: number | null; departmentId?: string | null; itemType?: string; baseUomName?: string | null } | null;
}

export interface DivisionOption { id: string; divisionCode: string; name: string; }
export interface SectionOption { id: string; sectionCode: string; name: string; divisionId: string | null; }
export interface DepartmentOption { id: string; departmentCode: string; name: string; divisionId: string | null; sectionId: string | null; }
export interface UomOption { id: string; code: string; name: string; }
export interface SimpleOption { id: string; name: string; }
export interface CategoryOption { id: string; code?: string; name: string; children?: CategoryOption[]; }

export interface ConversionInfo {
  supportedConversions: Array<{ from: string; to: string; available: boolean }>;
}

export type ImportRowStatus = 'VALID' | 'DUPLICATE' | 'INVALID';

/**
 * 2-stage synchronization resolution decided during preview:
 *  - `UPDATE` — `item_code` already exists, so only the columns that carry data
 *    are patched (a blank cell = RETAIN STORED VALUE).
 *  - `INSERT` — `item_code` is unknown; the row is created only when the
 *    absolute required columns are fully provided.
 */
export type ImportRowAction = 'UPDATE' | 'INSERT';

export interface ImportRow {
  rowNumber: number;
  data: Record<string, string>;
  payload?: Record<string, unknown>;
  status: ImportRowStatus;
  action?: ImportRowAction;
  errors: string[];
}

export const REQUIRED_IMPORT_COLUMNS = ['itemCode', 'name', 'itemType', 'uomCode'] as const;

// Production Flow types (Previous → Current → Next)
export interface ProductionFlowItemSummary {
  id: string;
  itemCode: string;
  name: string;
  itemType: string;
  wireSizeMm?: number | null;
  diameterMm?: number | null;
  thicknessMm?: number | null;
  widthMm?: number | null;
  lengthPerPiece?: number | null;
  baseUomId?: string | null;
  baseUomName?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  divisionId?: string | null;
  divisionName?: string | null;
  sectionId?: string | null;
  sectionName?: string | null;
  sku?: string | null;
  barcode?: string | null;
}

export interface ProductionFlowFullItem extends ProductionFlowItemSummary {
  status: string;
  weightPerPiece?: number | null;
  weightPerMeter?: number | null;
  piecesPerKg?: number | null;
  routeType?: string | null;
  routeTypeId?: string | null;
  routeTypeName?: string | null;
  processes?: Array<{ sequence: number; name: string }>;
  finalProduct?: string | null;
  packingNextStep?: string | null;
}

export interface ProductionFlowRouteStage {
  stageOrder: number;
  stageName: string;
  itemId: string | null;
  itemCode: string | null;
  itemName: string | null;
  itemType: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  divisionId?: string | null;
  divisionName?: string | null;
  sectionId?: string | null;
  sectionName?: string | null;
  wireSizeMm?: number | null;
  diameterMm?: number | null;
  thicknessMm?: number | null;
  widthMm?: number | null;
  lengthPerPiece?: number | null;
  baseUomName?: string | null;
  operationCode?: string | null;
  operationName?: string | null;
  barcode?: string | null;
  sku?: string | null;
  isCurrent: boolean;
}

// TASK 14: fully dynamic production-flow stages
// (1 RAW stage + PROCESS/OUTPUT pair per real downstream item).
export interface ProductionFlowStage {
  sequence: number;
  itemNumber: number;
  kind: 'process' | 'output';
  stageKey: string;
  title: string;
  itemId: string | null;
  itemCode: string | null;
  itemName: string | null;
  itemType: string | null;
  wireSizeMm?: number | null;
  diameterMm?: number | null;
  thicknessMm?: number | null;
  widthMm?: number | null;
  lengthPerPiece?: number | null;
  baseUomName?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  divisionId?: string | null;
  divisionName?: string | null;
  sectionId?: string | null;
  sectionName?: string | null;
  operationCode?: string | null;
  operationName?: string | null;
  barcode?: string | null;
  sku?: string | null;
  isCurrent: boolean;
  configured: boolean;
}

export interface ProductionFlowResponse {
  previous: ProductionFlowItemSummary | null;
  current: ProductionFlowFullItem;
  currentOperation: string | null;
  next: {
    items: ProductionFlowItemSummary[];
    operationName: string | null;
  };
  fullRoute: ProductionFlowRouteStage[];
  stages: ProductionFlowStage[];
  cycleDetected?: boolean;
  warning?: string | null;
}

// TASK 14: data-only stage title for an operation — the operation name is used
// VERBATIM (uppercased) and the output-kind stage simply appends " OUTPUT".
// No keyword→canonical-stage mapping (no hardcoded FLATTENING / SPIRAL / PVC).
export const stageTitleForOperation = (
  name?: string | null,
  kind: 'process' | 'output' = 'process',
): string | null => {
  const trimmed = name == null ? '' : String(name).trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  return kind === 'output' ? `${upper} OUTPUT` : upper;
};

export const isEmptyValue = (v?: string | null): boolean =>
  v == null || String(v).trim() === '';

/**
 * Division code prefix mapping:
 * - Main Division E-51 -> MD-
 * - Control Cable Division -> CCD-
 * - Spoke Division -> SPI-
 * - NB Division -> NB-
 */
export const getDivisionPrefix = (divisionNameOrCode?: string | null): string => {
  if (!divisionNameOrCode) return '';
  const s = String(divisionNameOrCode).toLowerCase();
  if (s.includes('main division') || s.includes('e-51') || s.includes('div-pwi')) return 'MD-';
  if (s.includes('control cable') || s.includes('div-ccd') || s.includes('ccd')) return 'CCD-';
  if (s.includes('spoke') || s.includes('div-spd') || s.includes('spi')) return 'SPI-';
  if (s.includes('nb') || s.includes('div-nb')) return 'NB-';
  return '';
};

export const formatItemCodeWithDivisionPrefix = (code: string, prefix?: string): string => {
  let clean = (code || '').trim();
  clean = clean.replace(/^([A-Za-z0-9]+)\s*-\s*/, '$1-').toUpperCase();
  if (!prefix) return clean;
  if (clean.startsWith(prefix.toUpperCase())) return clean;
  if (/^[0-9]+$/.test(clean)) {
    return `${prefix}${clean}`;
  }
  return clean;
};

export const IMPORT_COLUMNS = [
  'itemCode', 'name', 'sku', 'shortName', 'itemType', 'materialRoleUsage', 'uomCode', 'categoryName',
  'divisionCodeOrName', 'sectionCodeOrName', 'departmentCodeOrName', 'wireSizeMm',
  'thicknessMm', 'widthMm', 'routeType', 'process1', 'process2', 'process3',
  'process4', 'process5', 'finalProduct', 'packingNextStep', 'weightPerPiece',
  'piecesPerKg', 'weightPerMeter', 'lengthPerPiece', 'barcode', 'remarks',
];

export const TEMPLATE_CSV =
  'itemCode,name,sku,shortName,itemType,materialRoleUsage,uomCode,categoryName,divisionCodeOrName,sectionCodeOrName,departmentCodeOrName,wireSizeMm,thicknessMm,widthMm,routeType,process1,process2,process3,process4,process5,finalProduct,packingNextStep,weightPerPiece,piecesPerKg,weightPerMeter,lengthPerPiece,barcode,remarks\n' +
  'WIRE-3MM-001,Wire Rod 3mm,,W3,RAW_MATERIAL,Process Component Materials,KG,,,Spoke,Wire Drawing,3,,,DIRECT_SPOKE,Drawing,Annealing,Packing,,,,,0.0555,18.02,,,,Sample remark\n' +
  'FLAT-040-260-001,0.40 x 2.60 mm Flat Wire [SAMPLE],,FLAT,SEMI_FINISHED,,KG,,,Flat Wire,,,0.40,2.60,CCD,Flattening,Spiral,PVC,,,,,0.1150,8.70,,,,Sample remark\n';


