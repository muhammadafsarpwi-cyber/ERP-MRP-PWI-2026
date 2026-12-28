import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsBoolean,
  IsNumber,
  IsInt,
  MaxLength,
  Matches,
  IsIn,
  Min,
  IsArray,
  Max,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ItemImportCategory, ItemOrigin, ItemPriorityTier, RouteType } from '../entities/item.entity';
import { IsUUID } from '../../../common/uuid-loose.validator';

export const ROUTE_TYPES = Object.values(RouteType) as string[];

/**
 * TASK 15: a single production route row = PROCESS/DEPARTMENT + OUTPUT ITEM.
 * `outputItemId` references the real Item Master record (the material/output
 * associated with the operation) — never a free-text item name.
 */
export interface RouteProcessRow {
  sequence?: number;
  name?: string;
  departmentId?: string | null;
  departmentName?: string | null;
  divisionId?: string | null;
  divisionName?: string | null;
  sectionId?: string | null;
  sectionName?: string | null;
  outputItemId?: string | null;
}

class ItemImportSettingsDto {
  @ApiPropertyOptional({ enum: ItemOrigin })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(Object.values(ItemOrigin))
  origin?: ItemOrigin;

  @ApiPropertyOptional({ enum: ItemImportCategory, nullable: true })
  @IsOptional()
  @IsIn(Object.values(ItemImportCategory))
  importCategory?: ItemImportCategory | null;

  @ApiPropertyOptional({ enum: ItemPriorityTier, description: 'Store priority tier' })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(Object.values(ItemPriorityTier))
  priorityTier?: ItemPriorityTier;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.000001)
  @Max(999_999_999)
  gramsPerMeter?: number | null;
}

export class CreateItemDto extends ItemImportSettingsDto {
  @ApiProperty({ description: 'Company ID' })
  @IsUUID('loose')
  @IsNotEmpty()
  companyId: string;

  @ApiProperty({ description: 'Unique item code (uppercase alphanumeric)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Item code must contain only uppercase letters, numbers, hyphens and underscores',
  })
  itemCode: string;

  @ApiPropertyOptional({ description: 'SKU (Stock Keeping Unit)' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  sku?: string;

  @ApiProperty({ description: 'Item name' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @ApiPropertyOptional({ description: 'Short name for the item' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  shortName?: string;

  @ApiPropertyOptional({ description: 'Item description' })
  @IsString()
  @IsOptional()
  description?: string;

  /** Remarks (PROMPT-09): reuses the existing `notes` column. */
  @ApiPropertyOptional({ description: 'Remarks' })
  @IsString()
  @IsOptional()
  notes?: string;

  @ApiProperty({ description: 'Item type code (from the item types master)' })
  @IsString()
  @IsNotEmpty()
  itemType: string;

  @ApiPropertyOptional({ description: 'Item type master UUID (authoritative source of truth)' })
  @IsUUID('loose')
  @IsOptional()
  itemTypeId?: string;

  @ApiPropertyOptional({ description: 'Material Role / Usage' })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  materialRoleUsage?: string;

  @ApiPropertyOptional({ description: 'Barcode' })
  @IsString()
  @IsOptional()
  barcode?: string;

  @ApiPropertyOptional({ description: 'Manufacturer part number' })
  @IsString()
  @IsOptional()
  manufacturerPartNumber?: string;

  @ApiPropertyOptional({ description: 'Brand name' })
  @IsString()
  @IsOptional()
  brand?: string;

  @ApiPropertyOptional({ description: 'Model number' })
  @IsString()
  @IsOptional()
  model?: string;

  @ApiPropertyOptional({ description: 'Category ID' })
  @IsUUID('loose')
  @IsOptional()
  categoryId?: string;

  @ApiProperty({ description: 'Base UOM ID' })
  @IsUUID('loose')
  @IsNotEmpty()
  baseUomId: string;

  @ApiPropertyOptional({ description: 'Purchase UOM ID' })
  @IsUUID('loose')
  @IsOptional()
  purchaseUomId?: string;

  @ApiPropertyOptional({ description: 'Sales UOM ID' })
  @IsUUID('loose')
  @IsOptional()
  salesUomId?: string;

  @ApiPropertyOptional({ description: 'Enable inventory tracking' })
  @IsBoolean()
  @IsOptional()
  trackInventory?: boolean;

  @ApiPropertyOptional({ description: 'Enable batch tracking' })
  @IsBoolean()
  @IsOptional()
  batchTracked?: boolean;

  @ApiPropertyOptional({ description: 'Enable serial number tracking' })
  @IsBoolean()
  @IsOptional()
  serialTracked?: boolean;

  @ApiPropertyOptional({ description: 'Enable expiry tracking' })
  @IsBoolean()
  @IsOptional()
  expiryTracked?: boolean;

  @ApiPropertyOptional({ description: 'Item is purchasable' })
  @IsBoolean()
  @IsOptional()
  isPurchasable?: boolean;

  @ApiPropertyOptional({ description: 'Item is sellable' })
  @IsBoolean()
  @IsOptional()
  isSellable?: boolean;

  @ApiPropertyOptional({ description: 'Item is manufacturable' })
  @IsBoolean()
  @IsOptional()
  isManufacturable?: boolean;

  @ApiPropertyOptional({ description: 'Item is a stock item' })
  @IsBoolean()
  @IsOptional()
  isStockItem?: boolean;

  @ApiPropertyOptional({ description: 'Include item in General Store' })
  @IsBoolean()
  @IsOptional()
  isStoreItem?: boolean;

  @ApiPropertyOptional({ description: 'Default storage location (Rack / Bin / Shelf)' })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  storageLocation?: string;

  @ApiPropertyOptional({ description: 'Minimum stock level' })
  @IsNumber()
  @IsOptional()
  minimumStockLevel?: number;

  @ApiPropertyOptional({ description: 'Maximum stock level' })
  @IsNumber()
  @IsOptional()
  maximumStockLevel?: number;

  @ApiPropertyOptional({ description: 'Reorder level' })
  @IsNumber()
  @IsOptional()
  reorderLevel?: number;

  @ApiPropertyOptional({ description: 'Safety stock level' })
  @IsNumber()
  @IsOptional()
  safetyStockLevel?: number;

  @ApiPropertyOptional({ description: 'Lead time in days' })
  @IsInt()
  @IsOptional()
  leadTimeDays?: number;

  @ApiPropertyOptional({ description: 'Division ID (Division -> Section -> Department -> Item)' })
  @IsUUID('loose')
  @IsOptional()
  divisionId?: string;

  @ApiPropertyOptional({ description: 'Section ID within the division' })
  @IsUUID('loose')
  @IsOptional()
  sectionId?: string;

  @ApiPropertyOptional({ description: 'Department ID within the section' })
  @IsUUID('loose')
  @IsOptional()
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Raw wire size in mm (the item\'s own specification)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  wireSizeMm?: number;

  @ApiPropertyOptional({ description: 'Diameter in mm (authoritative specification for Spoke/PVC/etc.)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  diameterMm?: number;

  @ApiPropertyOptional({ description: 'Diameter alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  diameter?: number;

  @ApiPropertyOptional({ description: 'Diameter capitalized alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  Diameter?: number;

  @ApiPropertyOptional({ description: 'Diameter snake_case alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  diameter_mm?: number;

  @ApiPropertyOptional({ description: 'Thickness in mm (the item\'s own specification, e.g. flattened wire)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  thicknessMm?: number;

  @ApiPropertyOptional({ description: 'Width in mm (the item\'s own specification, e.g. flattened wire)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  widthMm?: number;

  @ApiPropertyOptional({ description: 'Routing rule for this item (legacy code)', enum: RouteType })
  @IsIn(ROUTE_TYPES)
  @IsOptional()
  routeType?: string;

  @ApiPropertyOptional({ description: 'Route type master UUID (preferred over legacy routeType code)' })
  @IsUUID('loose')
  @IsOptional()
  routeTypeId?: string;

  @ApiPropertyOptional({ description: 'Process step 1' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process1?: string;

  @ApiPropertyOptional({ description: 'Process step 1 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_1?: string;

  @ApiPropertyOptional({ description: 'Process step 1 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 1'?: string;

  @ApiPropertyOptional({ description: 'Process step 1 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 1'?: string;

  @ApiPropertyOptional({ description: 'Process step 2' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process2?: string;

  @ApiPropertyOptional({ description: 'Process step 2 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_2?: string;

  @ApiPropertyOptional({ description: 'Process step 2 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 2'?: string;

  @ApiPropertyOptional({ description: 'Process step 2 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 2'?: string;

  @ApiPropertyOptional({ description: 'Process step 3' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process3?: string;

  @ApiPropertyOptional({ description: 'Process step 3 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_3?: string;

  @ApiPropertyOptional({ description: 'Process step 3 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 3'?: string;

  @ApiPropertyOptional({ description: 'Process step 3 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 3'?: string;

  @ApiPropertyOptional({ description: 'Process step 4' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process4?: string;

  @ApiPropertyOptional({ description: 'Process step 4 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_4?: string;

  @ApiPropertyOptional({ description: 'Process step 4 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 4'?: string;

  @ApiPropertyOptional({ description: 'Process step 4 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 4'?: string;

  @ApiPropertyOptional({ description: 'Process step 5' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process5?: string;

  @ApiPropertyOptional({ description: 'Process step 5 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_5?: string;

  @ApiPropertyOptional({ description: 'Process step 5 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 5'?: string;

  @ApiPropertyOptional({ description: 'Process step 5 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 5'?: string;

  @ApiPropertyOptional({ description: 'Process step 6' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process6?: string;

  @ApiPropertyOptional({ description: 'Process step 6 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_6?: string;

  @ApiPropertyOptional({ description: 'Process step 6 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 6'?: string;

  @ApiPropertyOptional({ description: 'Process step 6 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 6'?: string;

  @ApiPropertyOptional({ description: 'Repeatable ordered list of production processes. TASK 15: each row = PROCESS/DEPARTMENT + OUTPUT ITEM (outputItemId references the real Item Master record).' })
  @IsArray()
  @IsOptional()
  processes?: RouteProcessRow[];

  @ApiPropertyOptional({ description: 'Final produced product' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  finalProduct?: string;

  @ApiPropertyOptional({ description: 'Packing / next step after the final process' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  packingNextStep?: string;

  @ApiPropertyOptional({ description: 'Packaging type (COIL, BOX, CARTON, PACK, GROSS, etc.)' })
  @IsString()
  @IsOptional()
  @MaxLength(50)
  packagingType?: string;

  @ApiPropertyOptional({ description: 'Packaging size / conversion ratio (e.g. 500 meters per coil, 10 gross per box)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  packagingSize?: number;

  @ApiPropertyOptional({ description: 'Packaging unit label (e.g. Coil, Box, Carton, Gross)' })
  @IsString()
  @IsOptional()
  @MaxLength(50)
  packagingUnit?: string;

  @ApiPropertyOptional({ description: 'Weight per piece in KG' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  weightPerPiece?: number;

  @ApiPropertyOptional({ description: 'Pieces per KG (manually maintained; never auto-overwritten)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  piecesPerKg?: number;

  @ApiPropertyOptional({ description: 'Spiral / core weight per meter in kg/m (used for RM deduction)' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @IsOptional()
  weightPerMeter?: number;

  @ApiPropertyOptional({ description: 'Finished weight per meter in kg/m (total weight after coating, used for Gate Passes & FG stock)' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @IsOptional()
  finishedWeightPerMeter?: number;

  @ApiPropertyOptional({ description: 'Length per piece in m' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  lengthPerPiece?: number;

  @ApiPropertyOptional({ description: 'Length alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  length?: number;

  @ApiPropertyOptional({ description: 'Length capitalized alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  Length?: number;

  @ApiPropertyOptional({ description: 'Length snake_case alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  length_per_piece?: number;

  // ── Unified Routing & Source Material (Multi-Level BOM Cascade) ───────────
  @ApiPropertyOptional({ description: 'Immediate upstream raw material code (Tier 2 WIP link)' })
  @IsUUID('loose')
  @IsOptional()
  sourceItemId?: string;

  @ApiPropertyOptional({ description: 'Immediate upstream raw material code alias' })
  @IsUUID('loose')
  @IsOptional()
  source_item_id?: string;

  @ApiPropertyOptional({ description: 'Operational sequence mask station flags' })
  @IsArray()
  @IsOptional()
  operationalSequenceMask?: string[];

  @ApiPropertyOptional({ description: 'Operational sequence mask station flags alias' })
  @IsArray()
  @IsOptional()
  operational_sequence_mask?: string[];

  @ApiPropertyOptional({ description: 'Embedded Bill of Materials (BOM) recipe component lines' })
  @IsArray()
  @IsOptional()
  bomLines?: Array<{
    itemId: string;
    quantity: number;
    uomId?: string;
    remarks?: string;
  }>;

  // ── TASK #33: Production Flow Mapping ──────────────────────────────────────
  @ApiPropertyOptional({ description: 'Production IN Item ID — the primary raw material/component consumed to produce this item' })
  @IsUUID('loose')
  @IsOptional()
  productionInItemId?: string;

  @ApiPropertyOptional({ description: 'Production IN Item 2 ID — optional secondary component (2 Items IN -> 1 Item OUT)' })
  @IsUUID('loose')
  @IsOptional()
  productionInItemId2?: string;

  @ApiPropertyOptional({ description: 'Production IN Item 3 ID — optional tertiary component (3 Items IN -> 1 Item OUT carton packing)' })
  @IsUUID('loose')
  @IsOptional()
  productionInItemId3?: string;

  @ApiPropertyOptional({ description: 'Production OUT Item ID — backward-compat column, server-owned: automatically equals the current Item ID when productionInItemId is set (NULL for root raw materials). Ignored when supplied.' })
  @IsUUID('loose')
  @IsOptional()
  productionOutItemId?: string;
  // ── END TASK #33 ─────────────────────────────────────────────────────────

  // ── Pricing (Item Master source of truth: items.cost_price / items.selling_price) ──
  @ApiPropertyOptional({ description: 'Standard cost price' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  costPrice?: number;

  @ApiPropertyOptional({ description: 'Default selling price' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  sellingPrice?: number;
}

export class UpdateItemDto extends ItemImportSettingsDto {
  @ApiPropertyOptional({ description: 'Company ID' })
  @IsUUID('loose')
  @IsOptional()
  companyId?: string;

  @ApiPropertyOptional({ description: 'Unique item code (uppercase alphanumeric)' })
  @IsString()
  @IsOptional()
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Item code must contain only uppercase letters, numbers, hyphens and underscores',
  })
  itemCode?: string;

  @ApiPropertyOptional({ description: 'SKU (Stock Keeping Unit)' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  sku?: string;

  @ApiPropertyOptional({ description: 'Item name' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ description: 'Short name for the item' })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  shortName?: string;

  @ApiPropertyOptional({ description: 'Item description' })
  @IsString()
  @IsOptional()
  description?: string;

  /** Remarks (PROMPT-09): reuses the existing `notes` column. */
  @ApiPropertyOptional({ description: 'Remarks' })
  @IsString()
  @IsOptional()
  notes?: string;

  @ApiPropertyOptional({ description: 'Item type code (from the item types master)' })
  @IsString()
  @IsOptional()
  itemType?: string;

  @ApiPropertyOptional({ description: 'Item type master UUID (authoritative source of truth)' })
  @IsUUID('loose')
  @IsOptional()
  itemTypeId?: string;

  @ApiPropertyOptional({ description: 'Material Role / Usage' })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  materialRoleUsage?: string;

  @ApiPropertyOptional({ description: 'Barcode' })
  @IsString()
  @IsOptional()
  barcode?: string;

  @ApiPropertyOptional({ description: 'Manufacturer part number' })
  @IsString()
  @IsOptional()
  manufacturerPartNumber?: string;

  @ApiPropertyOptional({ description: 'Brand name' })
  @IsString()
  @IsOptional()
  brand?: string;

  @ApiPropertyOptional({ description: 'Model number' })
  @IsString()
  @IsOptional()
  model?: string;

  @ApiPropertyOptional({ description: 'Category ID' })
  @IsUUID('loose')
  @IsOptional()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Base UOM ID' })
  @IsUUID('loose')
  @IsOptional()
  baseUomId?: string;

  @ApiPropertyOptional({ description: 'Purchase UOM ID' })
  @IsUUID('loose')
  @IsOptional()
  purchaseUomId?: string;

  @ApiPropertyOptional({ description: 'Sales UOM ID' })
  @IsUUID('loose')
  @IsOptional()
  salesUomId?: string;

  @ApiPropertyOptional({ description: 'Enable inventory tracking' })
  @IsBoolean()
  @IsOptional()
  trackInventory?: boolean;

  @ApiPropertyOptional({ description: 'Enable batch tracking' })
  @IsBoolean()
  @IsOptional()
  batchTracked?: boolean;

  @ApiPropertyOptional({ description: 'Enable serial number tracking' })
  @IsBoolean()
  @IsOptional()
  serialTracked?: boolean;

  @ApiPropertyOptional({ description: 'Enable expiry tracking' })
  @IsBoolean()
  @IsOptional()
  expiryTracked?: boolean;

  @ApiPropertyOptional({ description: 'Item is purchasable' })
  @IsBoolean()
  @IsOptional()
  isPurchasable?: boolean;

  @ApiPropertyOptional({ description: 'Item is sellable' })
  @IsBoolean()
  @IsOptional()
  isSellable?: boolean;

  @ApiPropertyOptional({ description: 'Item is manufacturable' })
  @IsBoolean()
  @IsOptional()
  isManufacturable?: boolean;

  @ApiPropertyOptional({ description: 'Item is a stock item' })
  @IsBoolean()
  @IsOptional()
  isStockItem?: boolean;

  @ApiPropertyOptional({ description: 'Include item in General Store' })
  @IsBoolean()
  @IsOptional()
  isStoreItem?: boolean;

  @ApiPropertyOptional({ description: 'Default storage location (Rack / Bin / Shelf)' })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  storageLocation?: string;

  @ApiPropertyOptional({ description: 'Minimum stock level' })
  @IsNumber()
  @IsOptional()
  minimumStockLevel?: number;

  @ApiPropertyOptional({ description: 'Maximum stock level' })
  @IsNumber()
  @IsOptional()
  maximumStockLevel?: number;

  @ApiPropertyOptional({ description: 'Reorder level' })
  @IsNumber()
  @IsOptional()
  reorderLevel?: number;

  @ApiPropertyOptional({ description: 'Safety stock level' })
  @IsNumber()
  @IsOptional()
  safetyStockLevel?: number;

  @ApiPropertyOptional({ description: 'Lead time in days' })
  @IsInt()
  @IsOptional()
  leadTimeDays?: number;

  @ApiPropertyOptional({ description: 'Division ID (Division -> Section -> Department -> Item)' })
  @IsUUID('loose')
  @IsOptional()
  divisionId?: string;

  @ApiPropertyOptional({ description: 'Section ID within the division' })
  @IsUUID('loose')
  @IsOptional()
  sectionId?: string;

  @ApiPropertyOptional({ description: 'Department ID within the section' })
  @IsUUID('loose')
  @IsOptional()
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Raw wire size in mm (the item\'s own specification)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  wireSizeMm?: number;

  @ApiPropertyOptional({ description: 'Diameter in mm (authoritative specification for Spoke/PVC/etc.)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  diameterMm?: number;

  @ApiPropertyOptional({ description: 'Diameter alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  diameter?: number;

  @ApiPropertyOptional({ description: 'Diameter capitalized alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  Diameter?: number;

  @ApiPropertyOptional({ description: 'Diameter snake_case alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  diameter_mm?: number;

  @ApiPropertyOptional({ description: 'Thickness in mm (the item\'s own specification, e.g. flattened wire)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  thicknessMm?: number;

  @ApiPropertyOptional({ description: 'Width in mm (the item\'s own specification, e.g. flattened wire)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  widthMm?: number;

  @ApiPropertyOptional({ description: 'Routing rule for this item (legacy code)', enum: RouteType })
  @IsIn(ROUTE_TYPES)
  @IsOptional()
  routeType?: string;

  @ApiPropertyOptional({ description: 'Route type master UUID (preferred over legacy routeType code)' })
  @IsUUID('loose')
  @IsOptional()
  routeTypeId?: string;

  @ApiPropertyOptional({ description: 'Process step 1' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process1?: string;

  @ApiPropertyOptional({ description: 'Process step 1 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_1?: string;

  @ApiPropertyOptional({ description: 'Process step 1 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 1'?: string;

  @ApiPropertyOptional({ description: 'Process step 1 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 1'?: string;

  @ApiPropertyOptional({ description: 'Process step 2' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process2?: string;

  @ApiPropertyOptional({ description: 'Process step 2 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_2?: string;

  @ApiPropertyOptional({ description: 'Process step 2 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 2'?: string;

  @ApiPropertyOptional({ description: 'Process step 2 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 2'?: string;

  @ApiPropertyOptional({ description: 'Process step 3' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process3?: string;

  @ApiPropertyOptional({ description: 'Process step 3 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_3?: string;

  @ApiPropertyOptional({ description: 'Process step 3 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 3'?: string;

  @ApiPropertyOptional({ description: 'Process step 3 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 3'?: string;

  @ApiPropertyOptional({ description: 'Process step 4' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process4?: string;

  @ApiPropertyOptional({ description: 'Process step 4 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_4?: string;

  @ApiPropertyOptional({ description: 'Process step 4 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 4'?: string;

  @ApiPropertyOptional({ description: 'Process step 4 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 4'?: string;

  @ApiPropertyOptional({ description: 'Process step 5' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process5?: string;

  @ApiPropertyOptional({ description: 'Process step 5 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_5?: string;

  @ApiPropertyOptional({ description: 'Process step 5 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 5'?: string;

  @ApiPropertyOptional({ description: 'Process step 5 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 5'?: string;

  @ApiPropertyOptional({ description: 'Process step 6' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process6?: string;

  @ApiPropertyOptional({ description: 'Process step 6 (alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  process_6?: string;

  @ApiPropertyOptional({ description: 'Process step 6 (header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'process 6'?: string;

  @ApiPropertyOptional({ description: 'Process step 6 (capitalized header alias)' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  'Process 6'?: string;

  @ApiPropertyOptional({ description: 'Repeatable ordered list of production processes. TASK 15: each row = PROCESS/DEPARTMENT + OUTPUT ITEM (outputItemId references the real Item Master record).' })
  @IsArray()
  @IsOptional()
  processes?: RouteProcessRow[];

  @ApiPropertyOptional({ description: 'Final produced product' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  finalProduct?: string;

  @ApiPropertyOptional({ description: 'Packing / next step after the final process' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  packingNextStep?: string;

  @ApiPropertyOptional({ description: 'Packaging type (COIL, BOX, CARTON, PACK, GROSS, etc.)' })
  @IsString()
  @IsOptional()
  @MaxLength(50)
  packagingType?: string;

  @ApiPropertyOptional({ description: 'Packaging size / conversion ratio (e.g. 500 meters per coil, 10 gross per box)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  packagingSize?: number;

  @ApiPropertyOptional({ description: 'Packaging unit label (e.g. Coil, Box, Carton, Gross)' })
  @IsString()
  @IsOptional()
  @MaxLength(50)
  packagingUnit?: string;

  @ApiPropertyOptional({ description: 'Weight per piece in KG' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  weightPerPiece?: number;

  @ApiPropertyOptional({ description: 'Pieces per KG (manually maintained; never auto-overwritten)' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  piecesPerKg?: number;

  @ApiPropertyOptional({ description: 'Spiral / core weight per meter in kg/m (used for RM deduction)' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @IsOptional()
  weightPerMeter?: number;

  @ApiPropertyOptional({ description: 'Finished weight per meter in kg/m (total weight after coating, used for Gate Passes & FG stock)' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @IsOptional()
  finishedWeightPerMeter?: number;

  @ApiPropertyOptional({ description: 'Length per piece in m' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  lengthPerPiece?: number;

  @ApiPropertyOptional({ description: 'Length alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  length?: number;

  @ApiPropertyOptional({ description: 'Length capitalized alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  Length?: number;

  @ApiPropertyOptional({ description: 'Length snake_case alias' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  length_per_piece?: number;

  // ── Unified Routing & Source Material (Multi-Level BOM Cascade) ───────────
  @ApiPropertyOptional({ description: 'Immediate upstream raw material code (Tier 2 WIP link)' })
  @IsUUID('loose')
  @IsOptional()
  sourceItemId?: string;

  @ApiPropertyOptional({ description: 'Immediate upstream raw material code alias' })
  @IsUUID('loose')
  @IsOptional()
  source_item_id?: string;

  @ApiPropertyOptional({ description: 'Operational sequence mask station flags' })
  @IsArray()
  @IsOptional()
  operationalSequenceMask?: string[];

  @ApiPropertyOptional({ description: 'Operational sequence mask station flags alias' })
  @IsArray()
  @IsOptional()
  operational_sequence_mask?: string[];

  @ApiPropertyOptional({ description: 'Embedded Bill of Materials (BOM) recipe component lines' })
  @IsArray()
  @IsOptional()
  bomLines?: Array<{
    itemId: string;
    quantity: number;
    uomId?: string;
    remarks?: string;
  }>;

  // ── TASK #33: Production Flow Mapping ──────────────────────────────────────
  @ApiPropertyOptional({ description: 'Production IN Item ID — the primary raw material/component consumed to produce this item' })
  @IsUUID('loose')
  @IsOptional()
  productionInItemId?: string;

  @ApiPropertyOptional({ description: 'Production IN Item 2 ID — optional secondary component (2 Items IN -> 1 Item OUT)' })
  @IsUUID('loose')
  @IsOptional()
  productionInItemId2?: string;

  @ApiPropertyOptional({ description: 'Production IN Item 3 ID — optional tertiary component (3 Items IN -> 1 Item OUT carton packing)' })
  @IsUUID('loose')
  @IsOptional()
  productionInItemId3?: string;

  @ApiPropertyOptional({ description: 'Production OUT Item ID — the output item produced by this item\'s production stage (usually self)' })
  @IsUUID('loose')
  @IsOptional()
  productionOutItemId?: string;
  // ── END TASK #33 ─────────────────────────────────────────────────────────

  // ── Pricing (Item Master source of truth: items.cost_price / items.selling_price) ──
  @ApiPropertyOptional({ description: 'Standard cost price' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  costPrice?: number;

  @ApiPropertyOptional({ description: 'Default selling price' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  sellingPrice?: number;
}

export class BulkCreateItemsDto {
  @ApiProperty({ description: 'Array of items to import' })
  @IsArray()
  @IsNotEmpty()
  items: CreateItemDto[];
}


export class ItemFilterDto {
  @ApiPropertyOptional({ description: 'Page number', default: 1 })
  @IsNumber()
  @IsOptional()
  @Type(() => Number)
  page?: number = 1;

  @ApiPropertyOptional({ description: 'Items per page', default: 20 })
  @IsNumber()
  @IsOptional()
  @Type(() => Number)
  limit?: number = 20;

  @ApiPropertyOptional({ description: 'Search term' })
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by status' })
  @IsString()
  @IsOptional()
  status?: string;

  @ApiPropertyOptional({ description: 'Filter by item type' })
  @IsString()
  @IsOptional()
  itemType?: string;

  @ApiPropertyOptional({ description: 'Filter by multiple item types (comma-separated or array)' })
  @IsOptional()
  itemTypes?: string | string[];

  @ApiPropertyOptional({ description: 'Filter by item type master UUID' })
  @IsUUID('loose')
  @IsOptional()
  itemTypeId?: string;

  @ApiPropertyOptional({ enum: ItemPriorityTier, description: 'Filter by store priority tier' })
  @IsIn(Object.values(ItemPriorityTier))
  @IsOptional()
  priorityTier?: string;

  @ApiPropertyOptional({ description: 'Filter by Material Role / Usage' })
  @IsString()
  @IsOptional()
  materialRoleUsage?: string;

  @ApiPropertyOptional({ description: 'Filter by category ID' })
  @IsUUID('loose')
  @IsOptional()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Filter by company ID' })
  @IsUUID('loose')
  @IsOptional()
  companyId?: string;

  @ApiPropertyOptional({ description: 'Filter by division ID' })
  @IsUUID('loose')
  @IsOptional()
  divisionId?: string;

  /**
   * Internal division scoping: if set, limits query to items belonging to these division UUIDs.
   * Undefined means unrestricted.
   */
  @IsOptional()
  @IsArray()
  allowedDivisionIds?: string[];

  @ApiPropertyOptional({ description: 'Filter by section ID' })
  @IsUUID('loose')
  @IsOptional()
  sectionId?: string;

  @ApiPropertyOptional({ description: 'Filter by department ID' })
  @IsUUID('loose')
  @IsOptional()
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Filter by route type code' })
  @IsString()
  @IsOptional()
  routeType?: string;

  @ApiPropertyOptional({ description: 'Filter by route type master UUID' })
  @IsUUID('loose')
  @IsOptional()
  routeTypeId?: string;

  @ApiPropertyOptional({ description: 'Filter by exact wire size (mm)' })
  @IsNumber()
  @IsOptional()
  @Type(() => Number)
  wireSizeMm?: number;

  @ApiPropertyOptional({ description: 'Filter by exact thickness (mm)' })
  @IsNumber()
  @IsOptional()
  @Type(() => Number)
  thicknessMm?: number;

  @ApiPropertyOptional({ description: 'Filter by exact width (mm)' })
  @IsNumber()
  @IsOptional()
  @Type(() => Number)
  widthMm?: number;

  @ApiPropertyOptional({ description: 'Filter by active flag (true = ACTIVE status only, false = non-ACTIVE)' })
  @IsBoolean()
  @IsOptional()
  @Type(() => Boolean)
  active?: boolean;

  @ApiPropertyOptional({ description: 'Filter purchasable items' })
  @IsBoolean()
  @IsOptional()
  isPurchasable?: boolean;

  @ApiPropertyOptional({ description: 'Filter sellable items' })
  @IsBoolean()
  @IsOptional()
  isSellable?: boolean;

  @ApiPropertyOptional({ description: 'Filter manufacturable items' })
  @IsBoolean()
  @IsOptional()
  isManufacturable?: boolean;

  @ApiPropertyOptional({ description: 'Filter stock items' })
  @IsBoolean()
  @IsOptional()
  isStockItem?: boolean;

  @ApiPropertyOptional({ description: 'Filter Store Department items (is_store_item)' })
  @IsBoolean()
  @IsOptional()
  isStoreItem?: boolean;

  @ApiPropertyOptional({ description: 'Filter items with inventory tracking' })
  @IsBoolean()
  @IsOptional()
  trackInventory?: boolean;

  @ApiPropertyOptional({ description: 'Sort field' })
  @IsString()
  @IsOptional()
  sortField?: string;

  @ApiPropertyOptional({ description: 'Sort order (ASC or DESC)' })
  @IsString()
  @IsOptional()
  @IsIn(['ASC', 'DESC'])
  sortOrder?: string;

  @ApiPropertyOptional({ description: "Projection view: 'directory' (lean list) or 'full'" })
  @IsString()
  @IsOptional()
  @IsIn(['directory', 'full'])
  view?: 'directory' | 'full';
}

export class ConvertUomDto {
  @ApiProperty({ description: 'Quantity to convert' })
  @IsNumber()
  @Min(0)
  quantity: number;

  @ApiPropertyOptional({ description: 'Source UOM ID' })
  @IsUUID('loose')
  @IsOptional()
  fromUomId?: string;

  @ApiPropertyOptional({ description: "Source UOM code, e.g. 'KG'" })
  @IsString()
  @IsOptional()
  fromUomCode?: string;

  @ApiPropertyOptional({ description: 'Target UOM ID' })
  @IsUUID('loose')
  @IsOptional()
  toUomId?: string;

  @ApiPropertyOptional({ description: "Target UOM code, e.g. 'PCS'" })
  @IsString()
  @IsOptional()
  toUomCode?: string;
}
