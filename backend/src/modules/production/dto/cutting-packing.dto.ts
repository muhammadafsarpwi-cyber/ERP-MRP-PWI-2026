import { Transform, Type } from 'class-transformer';
import {
  IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min,
} from 'class-validator';
import { IsUUID } from '../../../common/uuid-loose.validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const blankToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Create and full update share one shape. Metres, KG and scrap are always calculated by the server. */
export class SaveCuttingPackingDto {
  @Matches(DATE, { message: 'Enter a valid date.' })
  entryDate: string;

  @IsUUID('loose', { message: 'Select a shift.' })
  shiftId: string;

  @Transform(trim) @IsString() @IsNotEmpty({ message: 'Enter the cutting station.' }) @MaxLength(50)
  stationNo: string;

  @Transform(trim) @IsString() @IsNotEmpty({ message: 'Enter at least one operator.' }) @MaxLength(255)
  operatorName: string;

  @IsUUID('loose', { message: 'Select the Finished Goods store.' })
  warehouseId: string;

  @IsUUID('loose', { message: 'Select the input coil.' })
  inputItemId: string;

  /** Coil length used, scrap included. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 4 }) @Min(0.01) @Max(10_000_000)
  inputMetres: number;

  @IsUUID('loose', { message: 'Select the cut-length item.' })
  outputItemId: string;

  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(1) @Max(1_000_000)
  cutLengthMm: number;

  @Type(() => Number) @IsInt({ message: 'Output pieces must be a whole number.' }) @Min(1) @Max(100_000_000)
  outputPcs: number;

  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 6 }) @Min(0.000001) @Max(1000)
  weightPerMetre: number;

  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(24)
  runningHours: number;

  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(24)
  overtimeHours?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100_000_000)
  targetPcs?: number;

  @IsOptional() @Transform(trim) @IsString() @MaxLength(500)
  remarks?: string;

  /** The customer order the cut is made for: all three or none. An edit without them keeps the ones the cut has. */
  @IsOptional() @Transform(blankToUndefined) @IsUUID('loose', { message: 'Select the customer.' })
  customerId?: string;

  @IsOptional() @Transform(blankToUndefined) @IsUUID('loose', { message: 'Select the sales order.' })
  salesOrderId?: string;

  @IsOptional() @Transform(blankToUndefined) @IsUUID('loose', { message: 'Select the item of the sales order.' })
  salesOrderItemId?: string;
}

export class CuttingPackingQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000)
  limit?: number;

  @IsOptional() @Transform(blankToUndefined) @Matches(DATE)
  dateFrom?: string;

  @IsOptional() @Transform(blankToUndefined) @Matches(DATE)
  dateTo?: string;

  @IsOptional() @Transform(blankToUndefined) @IsUUID('loose')
  shiftId?: string;

  @IsOptional() @Transform(blankToUndefined) @IsUUID('loose')
  inputItemId?: string;

  @IsOptional() @Transform(blankToUndefined) @IsUUID('loose')
  outputItemId?: string;

  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  search?: string;
}
