import { IsString, IsOptional, IsBoolean, IsNumber, IsArray, ValidateNested, Min, MaxLength, IsDateString, IsIn, ValidateIf, IsInt, ArrayMinSize, ArrayMaxSize, Length } from 'class-validator';
import { Type } from 'class-transformer';
import { IsUUID } from '../../../common/uuid-loose.validator';

export class CreateStoreDto {
  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  companyId?: string;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  sectionId?: string;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  warehouseId?: string;

  @IsString()
  storeCode!: string;

  @IsString()
  storeName!: string;

  @IsOptional()
  @IsString()
  storeType?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  contactPerson?: string;

  @IsOptional()
  @IsString()
  contactNumber?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateStoreDto {
  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  companyId?: string;

  @IsOptional()
  @IsString()
  storeCode?: string;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  sectionId?: string;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @ValidateIf((_, v) => v != null && v !== '')
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  storeName?: string;

  @IsOptional()
  @IsString()
  storeType?: string;

  @IsOptional()
  @IsString()
  address?: string;

  @IsOptional()
  @IsString()
  contactPerson?: string;

  @IsOptional()
  @IsString()
  contactNumber?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsString()
  status?: string;
}

export class CreateMaterialRequestLineDto {
  @IsUUID()
  itemId!: string;

  @IsNumber()
  @Min(0)
  requestedQuantity!: number;

  @IsUUID()
  uomId!: string;

  @IsOptional()
  @IsUUID()
  batchId?: string;

  @IsOptional()
  @IsString()
  requiredDate?: string;

  @IsOptional()
  @IsNumber()
  availableStock?: number;

  @IsOptional()
  @IsNumber()
  minimumStock?: number;

  @IsOptional()
  @IsNumber()
  maximumStock?: number;

  @IsOptional()
  @IsNumber()
  currentShortage?: number;

  @IsOptional()
  @IsString()
  remarks?: string;
}

export class CreateMaterialRequestDto {
  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  sectionId?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsString()
  requestNumber!: string;

  @IsDateString()
  requestDate!: string;

  @IsOptional()
  @IsDateString()
  requiredDate?: string;

  @IsUUID()
  storeId!: string;

  @IsOptional()
  @IsUUID()
  requestingEmployeeId?: string;

  @IsOptional()
  @IsUUID()
  productionOrderId?: string;

  @IsOptional()
  @IsUUID()
  jobCardId?: string;

  @IsOptional()
  @IsString()
  purpose?: string;

  @IsOptional()
  @IsString()
  referenceDocument?: string;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  remarks?: string;

  @IsOptional()
  @IsString()
  priority?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialRequestLineDto)
  lines!: CreateMaterialRequestLineDto[];
}

export class UpdateMaterialRequestDto {
  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  sectionId?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @IsDateString()
  requiredDate?: string;

  @IsOptional()
  @IsUUID()
  storeId?: string;

  @IsOptional()
  @IsString()
  purpose?: string;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  remarks?: string;

  @IsOptional()
  @IsString()
  priority?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialRequestLineDto)
  lines?: CreateMaterialRequestLineDto[];
}

export class CreateMaterialIssueLineDto {
  @IsUUID()
  itemId!: string;

  @IsNumber()
  @Min(0)
  quantity!: number;

  @IsUUID()
  uomId!: string;

  @IsOptional()
  @IsUUID()
  batchId?: string;

  @IsOptional()
  @IsString()
  serialNumber?: string;

  @IsOptional()
  @IsBoolean()
  requiresOldItemReturn?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  oldItemReturnedQty?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  oldReturnedQty?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  oldReturnedScrapQty?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  oldReturnedHoldingQty?: number;

  /** SCRAP (default) or HOLDING (reusable, stocked back into the source store). */
  @IsOptional()
  @IsIn(['SCRAP', 'HOLDING'])
  oldItemReturnCondition?: 'SCRAP' | 'HOLDING';

  @IsOptional()
  @IsString()
  bin?: string;

  @IsOptional()
  @IsString()
  rack?: string;

  @IsOptional()
  @IsString()
  remarks?: string;

  /** H2: machine the item is mounted on (machine tool-run lifecycle). */
  @IsOptional()
  @IsUUID()
  machineId?: string | null;

  /** H2: machine position / slot, e.g. "Belt Slot 1" or "Bearing #2". */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  slotLabel?: string | null;
}

export class CreateMaterialIssueDto {
  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  sectionId?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsString()
  issueNumber!: string;

  @IsDateString()
  issueDate!: string;

  @IsUUID()
  storeId!: string;

  @IsOptional()
  @IsUUID()
  requestId?: string;

  @IsOptional()
  @IsUUID()
  issuedToDepartmentId?: string;

  @IsOptional()
  @IsIn(['MAINTENANCE_TEAM', 'PRODUCTION_DIRECT'])
  issuedThrough?: 'MAINTENANCE_TEAM' | 'PRODUCTION_DIRECT';

  @IsOptional()
  @IsUUID()
  issuedToEmployeeId?: string;

  @IsOptional()
  @IsString()
  purpose?: string;

  @IsOptional()
  @IsString()
  referenceDocument?: string;

  @IsOptional()
  @IsString()
  remarks?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  operatorName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  shiftInchargeName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  issuedByName?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialIssueLineDto)
  lines!: CreateMaterialIssueLineDto[];
}

export class CreateMaterialReturnLineDto {
  @IsUUID()
  itemId!: string;

  @IsNumber()
  @Min(0)
  quantity!: number;

  @IsUUID()
  uomId!: string;

  @IsOptional()
  @IsUUID()
  batchId?: string;

  @IsOptional()
  @IsString()
  serialNumber?: string;

  @IsOptional()
  @IsBoolean()
  requiresOldItemReturn?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  oldItemReturnedQty?: number;

  @IsOptional()
  @IsString()
  conditionCode?: string;

  @IsOptional()
  @IsString()
  remarks?: string;
}

export class CreateStoreItemDto {
  @IsUUID()
  itemId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  bin?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  rack?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  shelf?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  locationDetail?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minimumStock?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderPoint?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderLevel?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  maximumStock?: number;

  @IsOptional()
  @IsBoolean()
  batchTracked?: boolean;

  @IsOptional()
  @IsBoolean()
  serialTracked?: boolean;
}

export class UpdateStoreItemDto {
  @IsOptional()
  @IsString()
  @MaxLength(50)
  bin?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  rack?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  shelf?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  locationDetail?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minimumStock?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderPoint?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderLevel?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  maximumStock?: number;

  @IsOptional()
  @IsBoolean()
  batchTracked?: boolean;

  @IsOptional()
  @IsBoolean()
  serialTracked?: boolean;

  @IsOptional()
  @IsString()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: string;
}

export class ApproveRejectDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string;
}

export class ConvertToPrLineQuantityDto {
  @IsUUID()
  lineId!: string;

  @IsNumber()
  @Min(0)
  quantity!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  estimatedUnitPrice?: number;
}

export class ConvertToPrDto {
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ConvertToPrLineQuantityDto)
  lineQuantities?: ConvertToPrLineQuantityDto[];
}

export class UpdateEtaDto {
  @IsOptional()
  @IsDateString()
  expectedDeliveryDate?: string;

  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @IsOptional()
  @IsDateString()
  supplierConfirmedDate?: string;
}

export class AdjustReplenishmentDto {
  @IsNumber()
  @Min(0)
  quantity!: number;

  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class DeferReplenishmentDto {
  @IsOptional()
  @IsDateString()
  until?: string;

  @IsString()
  @MaxLength(500)
  reason!: string;
}

export class CancelReplenishmentDto {
  @IsString()
  @MaxLength(500)
  reason!: string;
}

/** Mandatory reason for an Administrator override of a posted Store document. */
export class StoreAdminActionDto {
  @IsString()
  @MaxLength(500)
  reason!: string;
}

/** Optional Administrator override reason when posting beyond a quantity limit (M2 / M3). */
export class StorePostOverrideDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  overrideReason?: string;
}

export class AdminEditMaterialRequestDto extends UpdateMaterialRequestDto {
  /** Administrator override reason (the request's own `reason` field is a business field). */
  @IsString()
  @MaxLength(500)
  adminReason!: string;
}

export class AdminEditToolRunDto {
  @IsString()
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  slotLabel?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  issuedDate?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  runNumber?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string | null;
}

export class UpdateMaterialIssuelinesDto {
  /** Required (and Administrator-only) when the note is already POSTED. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsDateString()
  issueDate?: string;

  @IsOptional()
  @IsUUID()
  storeId?: string;

  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  sectionId?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @IsUUID()
  issuedToDepartmentId?: string;

  @IsOptional()
  @IsIn(['MAINTENANCE_TEAM', 'PRODUCTION_DIRECT'])
  issuedThrough?: 'MAINTENANCE_TEAM' | 'PRODUCTION_DIRECT';

  @IsOptional()
  @IsString()
  purpose?: string;

  @IsOptional()
  @IsString()
  referenceDocument?: string;

  @IsOptional()
  @IsString()
  remarks?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  operatorName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  shiftInchargeName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  issuedByName?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialIssueLineDto)
  lines!: CreateMaterialIssueLineDto[];
}

export class UpdateMaterialReturnLinesDto {
  /** Required (and Administrator-only) when the return is already POSTED. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialReturnLineDto)
  lines!: CreateMaterialReturnLineDto[];
}

export class CreateMaterialReturnDto {
  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  sectionId?: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsString()
  returnNumber!: string;

  @IsDateString()
  returnDate!: string;

  @IsUUID()
  storeId!: string;

  @IsOptional()
  @IsUUID()
  issueId?: string;

  @IsOptional()
  @IsUUID()
  fromDepartmentId?: string;

  @IsOptional()
  @IsUUID()
  returnedByEmployeeId?: string;

  @IsOptional()
  @IsString()
  conditionCode?: string;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsString()
  remarks?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  operatorName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  shiftInchargeName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  issuedByName?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateMaterialReturnLineDto)
  lines!: CreateMaterialReturnLineDto[];
}

export class CreateScrapDisposalDto {
  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  storeId?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsUUID()
  itemId?: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @IsString()
  @MaxLength(50)
  disposalCode!: string;

  @IsDateString()
  disposalDate!: string;

  @IsString()
  @MaxLength(200)
  buyerName!: string;

  @IsNumber()
  @Min(0.0001)
  quantity!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  auctionRate?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  totalValue?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  gatePassRef?: string;

  @IsOptional()
  @IsString()
  remarks?: string;
}

export class CreateGatePassLineDto {
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @IsString()
  @MaxLength(255)
  itemDescription!: string;

  @IsOptional()
  @IsUUID()
  uomId?: string;

  @IsNumber()
  @Min(0.0001)
  quantity!: number;

  @IsOptional()
  @IsString()
  remarks?: string;
}

export class CreateGatePassDto {
  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  storeId?: string;

  @IsString()
  @MaxLength(50)
  gatePassNumber!: string;

  @IsIn(['RGP', 'NRGP'])
  passType!: string;

  @IsString()
  @MaxLength(200)
  partyName!: string;

  @IsOptional()
  @IsString()
  partyAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  vehicleNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  driverName?: string;

  @IsDateString()
  issueDate!: string;

  @IsOptional()
  @IsDateString()
  expectedReturnDate?: string;

  @IsOptional()
  @IsString()
  purpose?: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  authorizedBy?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateGatePassLineDto)
  lines!: CreateGatePassLineDto[];
}

export class ReceiveGatePassReturnLineDto {
  @IsUUID()
  lineId!: string;

  @IsNumber()
  @Min(0.0001)
  returnedQty!: number;
}

export class ReceiveGatePassReturnDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReceiveGatePassReturnLineDto)
  lines!: ReceiveGatePassReturnLineDto[];

  @IsOptional()
  @IsString()
  remarks?: string;
}

export class CreateTransferNoteLineDto {
  @IsUUID()
  itemId!: string;

  @IsUUID()
  uomId!: string;

  @IsNumber()
  @Min(0.0001)
  quantity!: number;

  @IsOptional()
  @IsString()
  remarks?: string;
}

/** The STN number and both divisions are set by the server. */
export class CreateTransferNoteDto {
  @IsUUID()
  fromStoreId!: string;

  @IsUUID()
  toStoreId!: string;

  @IsDateString()
  transferDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  purpose?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateTransferNoteLineDto)
  lines!: CreateTransferNoteLineDto[];
}

export class TransferStockQueryDto {
  @IsUUID()
  fromStoreId!: string;

  @IsOptional()
  @IsUUID()
  toStoreId?: string;

  /** Comma-separated item ids. Without it, the items the source store can send are searched. */
  @IsOptional()
  @IsString()
  itemIds?: string;

  @IsOptional()
  @IsString()
  search?: string;
}

/** `locationId` is a warehouse: the one behind a store, or a department or dispatch warehouse. */
export class StockAgingQueryDto {
  @IsOptional()
  @IsUUID()
  divisionId?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class StockLedgerQueryDto extends StockAgingQueryDto {
  @IsUUID()
  itemId!: string;

  @IsDateString()
  @Length(10, 10)
  dateFrom!: string;

  @IsDateString()
  @Length(10, 10)
  dateTo!: string;
}
