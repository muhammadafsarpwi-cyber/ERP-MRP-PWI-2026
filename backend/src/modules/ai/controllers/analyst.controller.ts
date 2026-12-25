import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { AnalystService } from '../analyst/analyst.service';
import { DIVISION_NAMES } from '../analyst/analyst-format';
import { AiAccessService } from '../services/ai-access.service';
import { departmentKey, matchDepartments } from '../utils/department-match.util';

const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

class ChatMessageDto {
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @IsString()
  @MaxLength(8000)
  content: string;
}

class AnalystChatDto {
  /** The whole conversation, oldest first. The last message is the question. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => ChatMessageDto)
  messages: ChatMessageDto[];

  /** Filters picked on the page; a question that names its own scope overrides them. */
  @IsOptional()
  @IsIn(Object.keys(DIVISION_NAMES))
  division?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  department?: string;

  @IsOptional()
  @Matches(DATE)
  from?: string;

  @IsOptional()
  @Matches(DATE)
  to?: string;

  /** Index of the message from which the division and department filters replace the place carried over from before it. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(39)
  placeFrom?: number;

  /** The same for the dates. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(39)
  datesFrom?: number;
}

@Controller('ai/analyst')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard)
export class AnalystController {
  constructor(private readonly access: AiAccessService, private readonly analyst: AnalystService) {}

  @Post('chat')
  @HttpCode(200)
  @RequirePermission('ai.query')
  async chat(@Body() dto: AnalystChatDto, @Req() request: any) {
    const last = dto.messages[dto.messages.length - 1];
    if (last.role !== 'user' || !last.content.trim()) throw new BadRequestException('Type a question first.');
    const messages = dto.messages.map((m) => ({ role: m.role, content: m.content.trim() }));
    if (messages.some((m) => !m.content)) throw new BadRequestException('A message in this conversation is empty.');
    if ([dto.from, dto.to].some((d) => d && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) || (dto.from && dto.to && dto.from > dto.to)) {
      throw new BadRequestException('Choose a valid date range.');
    }
    const caller = await this.access.resolve(request);
    const divisions = request.allowedDivisionIds ?? 'ALL';
    if (Array.isArray(divisions) && !divisions.length) throw new ForbiddenException('Your account has no division to read. Ask an administrator to assign one.');
    const picked = dto.department?.trim();
    const known = picked ? matchDepartments(`${picked} department`)?.keys : undefined;
    // A department without a key of its own is found by its name.
    const departments = !picked ? undefined : known?.length ? known : [departmentKey(picked) ?? picked.toLowerCase()];
    const data = await this.analyst.chat(messages, { division: dto.division, departments, from: dto.from, to: dto.to, placeFrom: dto.placeFrom, datesFrom: dto.datesFrom },
      { erpUserId: caller.erpUserId, companyId: caller.companyId, canViewFinancials: caller.canViewFinancials, divisions, orgScopes: request.orgScopes },
      { email: caller.email, ip: request.ip, userAgent: request.headers?.['user-agent'] });
    return { success: true, data };
  }
}
