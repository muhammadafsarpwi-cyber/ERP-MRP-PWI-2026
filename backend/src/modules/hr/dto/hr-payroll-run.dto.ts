import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUUID } from '../../../common/uuid-loose.validator';

export const PAYROLL_RUN_STATUSES = ['DRAFT', 'APPROVED', 'POSTED'] as const;

/** Create a monthly payroll run. Omit divisionId for employees without a division. */
export class CreatePayrollRunDto {
  @ApiProperty() @IsInt() @Min(2000) @Max(2100) year: number;
  @ApiProperty() @IsInt() @Min(1) @Max(12) month: number;
  @ApiPropertyOptional({ description: 'Division to pay. Omit for employees with no division.' })
  @IsOptional() @IsUUID() divisionId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) remarks?: string;
}

/** Editable inputs of a DRAFT payroll line (PKR, 2 decimals). */
export class UpdatePayrollLineDto {
  @ApiPropertyOptional({ description: 'Paid days (monthly / daily pay).' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(31) paidDays?: number;

  @ApiPropertyOptional({ description: 'Units produced (piece-rate pay).' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) units?: number;

  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) otherEarnings?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) otherDeductions?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) remarks?: string;
}

export class GetPayrollRunsDto {
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => (value === '' || value == null ? undefined : Number(value))) @IsInt() @Min(2000) @Max(2100) year?: number;
  @ApiPropertyOptional({ enum: PAYROLL_RUN_STATUSES }) @IsOptional() @IsIn([...PAYROLL_RUN_STATUSES]) status?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() divisionId?: string;
}

export class GetPayrollCostingSummaryDto {
  @ApiPropertyOptional({ description: 'First period, YYYY-MM.' }) @IsOptional() @Matches(/^\d{4}-\d{2}$/) from?: string;
  @ApiPropertyOptional({ description: 'Last period, YYYY-MM.' }) @IsOptional() @Matches(/^\d{4}-\d{2}$/) to?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() divisionId?: string;
  @ApiPropertyOptional({ description: 'Include approved (not yet posted) runs.' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean() includeApproved?: boolean;
}
