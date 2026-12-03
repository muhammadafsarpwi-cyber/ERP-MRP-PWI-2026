import { IsString, IsNotEmpty, IsOptional, IsNumber, IsArray, Min, IsDateString, MaxLength, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsUuid } from '../../../common/validators';

export class CreatePmPlanDto {
  @ApiProperty({ description: 'Company ID' })
  @IsUuid()
  @IsNotEmpty()
  companyId: string;

  @ApiProperty({ description: 'Plan code' })
  @IsString()
  @IsNotEmpty()
  planCode: string;

  @ApiProperty({ description: 'Plan name' })
  @IsString()
  @IsNotEmpty()
  planName: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ description: 'Machine ID' })
  @IsUuid()
  @IsNotEmpty()
  machineId: string;

  @ApiProperty({ description: 'Frequency type: DAILY, WEEKLY, MONTHLY, QUARTERLY, ANNUAL, HOURS' })
  @IsString()
  @IsNotEmpty()
  frequencyType: string;

  @ApiProperty({ description: 'Frequency value (e.g. 30 for every 30 days)' })
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  frequencyValue: number;

  @ApiPropertyOptional({ description: 'Checklist as JSON array' })
  @IsOptional()
  checklist?: any;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  assignedTeamId?: string;

  @ApiPropertyOptional({ description: 'Schedule start date for PM generation' })
  @IsOptional()
  @IsDateString()
  startDate?: string;
}

export class UpdatePmPlanDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  planName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  frequencyType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  frequencyValue?: number;

  @ApiPropertyOptional()
  @IsOptional()
  checklist?: any;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUuid()
  assignedTeamId?: string;

  @ApiPropertyOptional({ description: 'Schedule start date for PM generation' })
  @IsOptional()
  @IsDateString()
  startDate?: string;
}

export class GenerateScheduleDto {
  @ApiProperty({ description: 'Number of months to generate schedules ahead' })
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  monthsAhead: number;
}

/** Administrator / manager action on a PM schedule or plan that must carry a reason (audited). */
export class PmReasonDto {
  @ApiPropertyOptional({ description: 'Reason for the action (at least 5 characters)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** Administrator edit of a PM schedule (reschedule) with a mandatory reason. */
export class AdminUpdatePmScheduleDto extends PmReasonDto {
  @ApiProperty({ description: 'New scheduled date (YYYY-MM-DD)' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'scheduledDate must be YYYY-MM-DD' })
  scheduledDate: string;
}

/** Raise a Preventive Maintenance job card (from a PM schedule or a component life alarm). */
export class RaisePmJobCardDto {
  @ApiPropertyOptional({ description: 'Administrator override reason when the machine already has an active job card' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminReason?: string;
}
