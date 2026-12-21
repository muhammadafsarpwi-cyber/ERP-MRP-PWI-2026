import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsUUID } from '../../../common/uuid-loose.validator';
import {
  CHECKLIST_FREQUENCIES, CHECKLIST_ITEM_STATUSES, CHECKLIST_OVERALL_STATUSES,
  type ChecklistFrequency, type ChecklistItemStatus, type ChecklistOverallStatus,
} from '../entities/machine-checklist.entity';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

export class CreateChecklistItemDto {
  @ApiProperty({ description: 'What to inspect, e.g. "Swagging die lubrication"' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  checkPointTitle: string;

  @ApiPropertyOptional({ description: 'How to inspect it or the acceptable standard' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  inspectionMethodOrStandard?: string;

  @ApiProperty({ enum: CHECKLIST_FREQUENCIES })
  @Transform(upper)
  @IsIn(CHECKLIST_FREQUENCIES)
  frequency: ChecklistFrequency;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isCritical?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ description: 'Position in the list; appended at the end when omitted' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  sequenceNo?: number;
}

export class UpdateChecklistItemDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  checkPointTitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  inspectionMethodOrStandard?: string | null;

  @ApiPropertyOptional({ enum: CHECKLIST_FREQUENCIES })
  @IsOptional()
  @Transform(upper)
  @IsIn(CHECKLIST_FREQUENCIES)
  frequency?: ChecklistFrequency;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isCritical?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ReorderChecklistItemsDto {
  @ApiProperty({ type: [String], description: 'Item IDs in their new order' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  itemIds: string[];
}

export class CopyChecklistDto {
  @ApiPropertyOptional({ description: 'Remove this machine\'s existing checkpoints (of the copied frequencies) first' })
  @IsOptional()
  @IsBoolean()
  replace?: boolean;

  @ApiPropertyOptional({ enum: CHECKLIST_FREQUENCIES, isArray: true })
  @IsOptional()
  @IsArray()
  @IsIn(CHECKLIST_FREQUENCIES, { each: true })
  frequencies?: ChecklistFrequency[];
}

export class ChecklistLogItemDto {
  @ApiProperty()
  @IsUUID('4')
  itemId: string;

  @ApiProperty({ enum: CHECKLIST_ITEM_STATUSES })
  @Transform(upper)
  @IsIn(CHECKLIST_ITEM_STATUSES)
  status: ChecklistItemStatus;

  @ApiPropertyOptional({ description: 'Reading, measurement or note' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  readingOrNote?: string;
}

export class SubmitChecklistLogDto {
  @ApiPropertyOptional({ description: 'PKT calendar date, YYYY-MM-DD; today when omitted' })
  @IsOptional()
  @Matches(DATE_RE, { message: 'inspectionDate must be YYYY-MM-DD' })
  inspectionDate?: string;

  @ApiProperty({ enum: CHECKLIST_FREQUENCIES })
  @Transform(upper)
  @IsIn(CHECKLIST_FREQUENCIES)
  frequency: ChecklistFrequency;

  @ApiPropertyOptional({ description: 'Shift, e.g. A, B, C or GENERAL' })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @MaxLength(20)
  shift?: string;

  @ApiProperty({ description: 'Technician or external mechanic who inspected the machine' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  inspectedByName: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  remarks?: string;

  @ApiProperty({ type: [ChecklistLogItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ChecklistLogItemDto)
  items: ChecklistLogItemDto[];
}

export class LinkChecklistJobCardDto {
  @ApiProperty()
  @IsUUID('4')
  jobCardId: string;
}

export class ChecklistMachineQueryDto {
  @IsOptional() @IsUUID('4') companyId?: string;
  @IsOptional() @IsUUID('4') divisionId?: string;
}

export class ChecklistLogLookupDto {
  @Matches(DATE_RE, { message: 'inspectionDate must be YYYY-MM-DD' })
  inspectionDate: string;

  @Transform(upper)
  @IsIn(CHECKLIST_FREQUENCIES)
  frequency: ChecklistFrequency;

  @IsOptional()
  @Transform(upper)
  @IsString()
  @MaxLength(20)
  shift?: string;
}

export class ChecklistLogQueryDto {
  @IsOptional() @IsUUID('4') companyId?: string;
  @IsOptional() @IsUUID('4') divisionId?: string;
  @IsOptional() @IsUUID('4') machineId?: string;
  @IsOptional() @Matches(DATE_RE) dateFrom?: string;
  @IsOptional() @Matches(DATE_RE) dateTo?: string;
  @IsOptional() @Transform(upper) @IsIn(CHECKLIST_FREQUENCIES) frequency?: ChecklistFrequency;
  @IsOptional() @Transform(upper) @IsIn(CHECKLIST_OVERALL_STATUSES) overallStatus?: ChecklistOverallStatus;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) limit?: number;
}
