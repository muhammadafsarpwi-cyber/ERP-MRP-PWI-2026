import {
  IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUUID } from '../../../common/uuid-loose.validator';
import { HR_PAY_TYPES } from '../hr-payroll-rules';

/** Company attendance & overtime rules (PATCH /hr/payroll/settings). */
export class UpdateHrPayrollSettingsDto {
  @ApiPropertyOptional({ description: 'Check-in up to this many minutes after shift start is not late.' })
  @IsOptional() @IsInt() @Min(0) @Max(240) lateGraceMinutes?: number;

  @ApiPropertyOptional({ description: 'A present day with fewer worked minutes is a half day.' })
  @IsOptional() @IsInt() @Min(0) @Max(1440) halfDayMinutes?: number;

  @ApiPropertyOptional({ description: 'A present day with fewer worked minutes is absent.' })
  @IsOptional() @IsInt() @Min(0) @Max(1440) absentMinutes?: number;

  @ApiPropertyOptional({ description: 'Overtime pay multiplier (default 2.0).' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(5) overtimeMultiplier?: number;

  @ApiPropertyOptional({ description: 'Working days per month used for the salaried hourly rate.' })
  @IsOptional() @IsInt() @Min(1) @Max(31) monthlyWorkingDays?: number;

  @ApiPropertyOptional({ description: 'Standard daily hours when no shift is known.' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(24) standardDailyHours?: number;
}

export class CreateHrAllowanceTypeDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(30) @Matches(/^[A-Za-z0-9_-]+$/, { message: 'code may contain letters, digits, - and _ only' })
  code: string;

  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) name: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) defaultAmount?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isTaxable?: boolean;
}

export class UpdateHrAllowanceTypeDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) defaultAmount?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isTaxable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: string;
}

/** Employee compensation & statutory fields (PATCH /hr/employees/:id/compensation). */
export class UpdateHrEmployeeCompensationDto {
  @ApiPropertyOptional({ enum: HR_PAY_TYPES }) @IsOptional() @IsIn([...HR_PAY_TYPES]) payType?: string;

  @ApiPropertyOptional({ description: 'PKR: monthly salary, day wage or rate per piece.' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) baseRate?: number;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) bankName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) bankAccountNo?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() eobiEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) eobiNo?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() sessiEnabled?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) sessiNo?: string;
}

/** Assign (or change) one allowance on an employee. */
export class UpsertHrEmployeeAllowanceDto {
  @ApiProperty() @IsUUID() allowanceTypeId: string;
  @ApiProperty({ description: 'Monthly amount in PKR.' }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount: number;
  @ApiPropertyOptional() @IsOptional() @IsDateString() effectiveFrom?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(255) remarks?: string;
}
