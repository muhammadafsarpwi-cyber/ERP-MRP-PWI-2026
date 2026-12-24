import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { IsUUID } from '../../../common/uuid-loose.validator';

/** The department, date and shift one Fast Sheet covers. */
export class ProductionBatchContextQueryDto {
  @IsUUID('loose')
  departmentId!: string;

  @IsUUID('loose')
  shiftId!: string;

  @IsDateString({}, { message: 'entryDate must be a valid date (YYYY-MM-DD)' })
  entryDate!: string;
}

/** Items of one department to load material stock for, as a comma-separated list. */
export class ProductionBatchMaterialsQueryDto {
  @IsUUID('loose')
  departmentId!: string;

  @Transform(({ value }) => (Array.isArray(value) ? value : String(value ?? '').split(',')).map((v: unknown) => String(v).trim()).filter(Boolean))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('loose', { each: true })
  itemIds!: string[];
}

export class ProductionBatchDowntimeDto {
  @IsOptional()
  @IsUUID('loose')
  downtimeReasonId?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  downtimeReason!: string;

  @IsInt()
  @Min(1)
  @Max(1440)
  minutes!: number;
}

export class ProductionBatchRejectionDto {
  /** The machine's item that was rejected: its own material is drawn. Without it, the machine's first item. */
  @IsOptional()
  @IsUUID('loose')
  itemId?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  category!: string;

  /** In the entry's own unit. */
  @IsNumber({ maxDecimalPlaces: 4 })
  @IsPositive()
  quantity!: number;
}

export class ProductionBatchItemDto {
  @IsUUID('loose')
  itemId!: string;

  /** In the machine target's unit. */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  actualQuantity!: number;
}

export class ProductionBatchMachineDto {
  @IsUUID('loose')
  machineId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  operatorName!: string;

  /** How long this machine ran past its shift. A 0 stays 0, also on a 12-hour shift. Left out: the sheet's `overtimeHours` counts. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(12)
  overtimeHours?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4, { message: 'A maximum of 4 production items per machine is allowed' })
  @ValidateNested({ each: true })
  @Type(() => ProductionBatchItemDto)
  items!: ProductionBatchItemDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(16, { message: 'A maximum of 4 rejection categories per production item is allowed' })
  @ValidateNested({ each: true })
  @Type(() => ProductionBatchRejectionDto)
  rejections?: ProductionBatchRejectionDto[];

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  processScrapKg?: number;

  /** This machine's own downtime, on top of the department's common downtime. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ProductionBatchDowntimeDto)
  downtimes?: ProductionBatchDowntimeDto[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remarks?: string | null;
}

/** The people who worked one department's shift; an empty list clears the crew. */
export class SaveShiftCrewDto extends ProductionBatchContextQueryDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('loose', { each: true })
  crewOperatorIds!: string[];

  /** Overtime each person worked, not a total. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(12)
  overtimeHours!: number;
}

/** One department's shift: a shared header and one entry per running machine. */
export class CreateProductionBatchDto extends ProductionBatchContextQueryDto {
  /** Overtime of every machine that states none of its own, and of each crew member. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(12)
  overtimeHours?: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  supervisorName?: string | null;

  /** Crew present on the shift. Left out: the crew on record stays as it is. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('loose', { each: true })
  crewOperatorIds?: string[];

  /** Load shedding or another stop that hit every machine of the department. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ProductionBatchDowntimeDto)
  commonDowntime?: ProductionBatchDowntimeDto | null;

  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one machine' })
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => ProductionBatchMachineDto)
  machines!: ProductionBatchMachineDto[];
}
