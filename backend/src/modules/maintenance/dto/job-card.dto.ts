import { IsString, IsNotEmpty, IsOptional, IsEnum, IsNumber, IsArray, IsBoolean, IsIn, ArrayMaxSize, MaxLength, Max, Min, IsDateString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsUuid } from '../../../common/validators';
import { MaintenancePriority, MaintenanceType } from '../enums';
import { IsUUID } from '../../../common/uuid-loose.validator';

export class CreateJobCardDto {
  @ApiPropertyOptional({ description: 'Administrator override reason to open a second active job card on the same machine' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminReason?: string;

  @ApiProperty({ description: 'Company ID' })
  @IsUuid()
  @IsNotEmpty()
  companyId: string;

  @ApiProperty({ description: 'Division ID' })
  @IsUuid()
  @IsNotEmpty()
  divisionId: string;

  @ApiProperty({ description: 'Section ID' })
  @IsUuid()
  @IsNotEmpty()
  sectionId: string;

  @ApiProperty({ description: 'Machine ID' })
  @IsUuid()
  @IsNotEmpty()
  machineId: string;

  @ApiProperty({ description: 'Complaint description' })
  @IsString()
  @IsNotEmpty()
  complaint: string;

  @ApiPropertyOptional({ description: 'Optional physical register / book number reference' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  bookNumber?: string;

  @ApiPropertyOptional({ enum: MaintenancePriority, default: MaintenancePriority.MEDIUM })
  @IsOptional()
  @IsEnum(MaintenancePriority)
  priority?: MaintenancePriority;

  @ApiPropertyOptional({ enum: MaintenanceType, default: MaintenanceType.BREAKDOWN })
  @IsOptional()
  @IsEnum(MaintenanceType)
  maintenanceType?: MaintenanceType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  complaintCategoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  assignedDepartmentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  failureCategoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  rootCauseCategoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  requestedBy?: string;

  @ApiPropertyOptional({ description: 'Actual breakdown / reported date & time (ISO-8601); defaults to current server time' })
  @IsOptional()
  @IsDateString()
  reportedAt?: string;

  @ApiPropertyOptional({ description: 'Alias for reportedAt (ISO-8601)' })
  @IsOptional()
  @IsDateString()
  requestedAt?: string;
}

export class UpdateJobCardDto {
  @ApiPropertyOptional({ description: 'Administrator override reason (required on a closed or cancelled job card)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminReason?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  machineId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  divisionId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  sectionId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  complaint?: string;

  @ApiPropertyOptional({ description: 'Optional physical register / book number reference' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  bookNumber?: string;

  @ApiPropertyOptional({ enum: MaintenancePriority })
  @IsOptional()
  @IsEnum(MaintenancePriority)
  priority?: MaintenancePriority;

  @ApiPropertyOptional({ enum: MaintenanceType })
  @IsOptional()
  @IsEnum(MaintenanceType)
  maintenanceType?: MaintenanceType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  complaintCategoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  assignedDepartmentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  diagnosis?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  rootCauseCategoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  failureCategoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  correctiveAction?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  preventiveAction?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remarks?: string;
}

export class AssignJobCardDto {
  @ApiPropertyOptional({ description: 'Technician master IDs (maintenance_technicians)', type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  technicianIds?: string[];

  @ApiPropertyOptional({ description: 'Names of technicians or external mechanics not in the technician master', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  customTechnicianNames?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  teamCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remarks?: string;

  @ApiPropertyOptional({ description: 'Actual work started date & time (ISO-8601); defaults to current server time' })
  @IsOptional()
  @IsDateString()
  startedAt?: string;
}

export class StartJobCardDto {
  @ApiPropertyOptional({ description: 'Technician master IDs (maintenance_technicians) to assign at start', type: [String] })
  @IsOptional()
  @IsUUID('4', { each: true })
  @IsArray()
  technicianIds?: string[];

  @ApiPropertyOptional({ description: 'Names of technicians or external mechanics not in the technician master', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  customTechnicianNames?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  teamCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remarks?: string;

  @ApiPropertyOptional({ description: 'Actual work started date & time (ISO-8601); defaults to current server time' })
  @IsOptional()
  @IsDateString()
  startedAt?: string;
}

/** Hold a job card for a part that is not available: the part request and the hold are saved together. */
export class WaitingForPartsDto {
  @ApiPropertyOptional({ description: 'Requested Store Item; leave empty for a part that is not in the Item Master' })
  @IsOptional()
  @IsUuid()
  itemId?: string;

  @ApiPropertyOptional({ description: 'Requested part name (required without itemId)' })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'The part name can have up to 255 characters.' })
  partName?: string;

  @ApiPropertyOptional({ description: 'Requested part / OEM code' })
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'The part code can have up to 100 characters.' })
  partCode?: string;

  @ApiProperty({ description: 'Quantity needed' })
  @Type(() => Number)
  @Max(9999999, { message: 'The quantity needed is too large.' })
  @Min(0.0001, { message: 'The quantity needed must be greater than zero.' })
  @IsNumber({ maxDecimalPlaces: 4 }, { message: 'Enter the quantity needed, with up to 4 decimals.' })
  quantity: number;

  @ApiPropertyOptional({ description: 'Unit of a part without itemId; a Store Item uses its own base unit' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  uom?: string;

  @ApiPropertyOptional({ enum: ['OUT_OF_STOCK', 'PENDING_PROCUREMENT'] })
  @IsOptional()
  @IsIn(['OUT_OF_STOCK', 'PENDING_PROCUREMENT'], { message: 'Select whether the part is out of stock or to be procured.' })
  stockStatus?: string;

  @ApiProperty({ description: 'Reason for the hold / procurement notes' })
  @MaxLength(1000, { message: 'The notes can have up to 1,000 characters.' })
  @IsNotEmpty({ message: 'Enter the reason for the hold or the procurement notes.' })
  @IsString({ message: 'Enter the reason for the hold or the procurement notes.' })
  remarks: string;
}

export class AddJobCardPartDto {
  @ApiPropertyOptional({ description: 'Custom / fabricated part that is not a Store Item: partName, quantity and unitCost are recorded, no stock moves' })
  @IsOptional()
  @IsBoolean()
  isCustom?: boolean;

  @ApiPropertyOptional({ description: 'Item ID (not used for a custom part)' })
  @IsOptional()
  @IsUuid()
  itemId?: string;

  @ApiPropertyOptional({ description: 'Part / item name (auto-filled from item or entered manually)' })
  @IsOptional()
  @IsString()
  partName?: string;

  @ApiPropertyOptional({ description: 'Part / OEM code' })
  @IsOptional()
  @IsString()
  partCode?: string;

  @ApiProperty({ description: 'Quantity consumed' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  quantity: number;

  @ApiPropertyOptional({ description: 'UOM ID (optional if uom code string is provided)' })
  @IsOptional()
  @IsUuid()
  uomId?: string;

  @ApiPropertyOptional({ description: 'UOM display code (e.g. Pcs, Set, Kg, Mtr)' })
  @IsOptional()
  @IsString()
  uom?: string;

  @ApiPropertyOptional({ description: 'Entered unit cost in PKR: required for a custom part, otherwise used only when Store holds no cost for the item' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  unitCost?: number;

  @ApiPropertyOptional({ description: 'Total cost in PKR' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  totalCost?: number;

  @ApiPropertyOptional({ description: 'Stock status (IN_STOCK, OUT_OF_STOCK, PENDING_PROCUREMENT)' })
  @IsOptional()
  @IsString()
  stockStatus?: string;

  @ApiPropertyOptional({ description: 'Deprecated: use storeId. Raw warehouse ids are no longer accepted for issuing stock.' })
  @IsOptional()
  @IsUuid()
  issuedFrom?: string;

  @ApiPropertyOptional({ description: 'Store the spare part is issued from (a Store Issue Note is posted)' })
  @IsOptional()
  @IsUuid()
  storeId?: string;

  @ApiPropertyOptional({ description: 'Existing posted Store Issue Note line issued to this machine, to link instead of issuing again' })
  @IsOptional()
  @IsUuid()
  storeIssueLineId?: string;

  @ApiPropertyOptional({ description: 'Administrator override reason (required on a closed or cancelled job card)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminReason?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remarks?: string;
}

/** Pre-close cost confirmation sent with Close Job / Review / Close actions. */
export class JobCardCostConfirmationDto {
  @ApiPropertyOptional({ description: 'The user reviewed the spare parts and material cost of the job card' })
  @IsOptional()
  costConfirmed?: boolean;

  @ApiPropertyOptional({ description: 'Total parts / material cost (Rs) shown to the user when confirming; must match the current total' })
  @IsOptional()
  confirmedTotalCost?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remarks?: string;

  @ApiPropertyOptional({ description: 'Work Completed / Closed Date & Time (ISO-8601) the downtime is measured to; defaults to the completion time already on the job card' })
  @IsOptional()
  @IsDateString()
  closedAt?: string;

  @ApiPropertyOptional({ description: 'Approval date & time (ISO-8601); defaults to current server time. On a direct close it is the closing time' })
  @IsOptional()
  @IsDateString()
  actionAt?: string;

  @ApiPropertyOptional({ description: 'Actual completion date & time (ISO-8601); defaults to current server time' })
  @IsOptional()
  @IsDateString()
  completedAt?: string;
}

export class JobCardReasonDto {
  @ApiPropertyOptional({ description: 'Reason for the action (at least 5 characters)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AddWorkLogDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  technicianUserId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  startedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  endedAt?: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  workDescription: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  remarks?: string;

  @ApiPropertyOptional({ description: 'Administrator override reason (required on a closed or cancelled job card)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminReason?: string;
}

export class RejectJobCardDto {
  @ApiProperty({ description: 'Rejection reason' })
  @IsString()
  @IsNotEmpty()
  reason: string;

  @ApiPropertyOptional({ description: 'Actual return / rejection date & time (ISO-8601); defaults to current server time' })
  @IsOptional()
  @IsDateString()
  actionAt?: string;
}

export class JobCardQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  companyId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  machineId?: string;

  @ApiPropertyOptional({ description: 'Filter through the linked machine hierarchy' })
  @IsOptional()
  @IsUuid()
  divisionId?: string;

  @ApiPropertyOptional({ description: 'Filter through the linked machine hierarchy' })
  @IsOptional()
  @IsUuid()
  sectionId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  assignedDepartmentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  currentStatus?: string;

  @ApiPropertyOptional({
    description: 'Comma-separated current status values (OR). Takes precedence over currentStatus.',
  })
  @IsOptional()
  @IsString()
  statuses?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  priority?: string;

  @ApiPropertyOptional({ enum: MaintenanceType })
  @IsOptional()
  @IsEnum(MaintenanceType)
  maintenanceType?: MaintenanceType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  technicianUserId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  dateFrom?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  dateTo?: string;
}
