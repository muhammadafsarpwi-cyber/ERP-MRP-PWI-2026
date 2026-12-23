import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { IsUUID } from '../../../common/uuid-loose.validator';

export const AUTH_EVENT_TYPES = ['LOGIN', 'LOGOUT', 'SESSION_EXPIRED', 'FORCE_LOGOUT'] as const;
export type AuthEventType = (typeof AUTH_EVENT_TYPES)[number];

/** ONLINE: used within the last 15 minutes. IDLE: not used for longer, but still signed in. */
export const OPEN_SESSION_STATUSES = ['ONLINE', 'IDLE'] as const;
export type OpenSessionStatus = (typeof OPEN_SESSION_STATUSES)[number];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class LogoutDto {
  @ApiPropertyOptional({ description: 'Identifies the session when the access token has already expired' })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  refreshToken?: string;

  @ApiPropertyOptional({ enum: ['LOGOUT', 'IDLE_TIMEOUT'] })
  @IsOptional()
  @IsIn(['LOGOUT', 'IDLE_TIMEOUT'])
  reason?: 'LOGOUT' | 'IDLE_TIMEOUT';
}

export class SessionsOverviewQueryDto {
  @ApiPropertyOptional({ description: 'ERP user ID' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ enum: AUTH_EVENT_TYPES })
  @IsOptional()
  @IsIn(AUTH_EVENT_TYPES)
  eventType?: AuthEventType;

  @ApiPropertyOptional({ description: 'First day (YYYY-MM-DD, Pakistan time)' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be a date like 2026-12-31' })
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'Last day, included (YYYY-MM-DD, Pakistan time)' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be a date like 2026-12-31' })
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page?: number;

  @ApiPropertyOptional({ default: 25, description: 'Up to 5000, for exports' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  limit?: number;

  @ApiPropertyOptional({ description: 'Open sessions of this ERP user only' })
  @IsOptional()
  @IsUUID()
  sessionUserId?: string;

  @ApiPropertyOptional({ enum: OPEN_SESSION_STATUSES })
  @IsOptional()
  @IsIn(OPEN_SESSION_STATUSES)
  sessionStatus?: OpenSessionStatus;

  @ApiPropertyOptional({ default: 1, description: 'Page of open sessions' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  sessionPage?: number;

  @ApiPropertyOptional({ default: 25, description: 'Open sessions per page; up to 1000, for exports' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  sessionLimit?: number;
}
