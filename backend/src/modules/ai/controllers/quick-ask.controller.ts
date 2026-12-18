import { Body, Controller, ForbiddenException, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { IsString, Length, Matches } from 'class-validator';
import { DivisionScopeGuard } from '../../auth/guards/division-scope.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { AiAccessService } from '../services/ai-access.service';
import { QuickAskService } from '../services/quick-ask.service';

class QuickAskDto {
  @IsString()
  @Length(1, 800)
  @Matches(/\S/)
  question: string;
}

@Controller('ai')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard, DivisionScopeGuard, PermissionGuard)
export class QuickAskController {
  constructor(private readonly access: AiAccessService, private readonly assistant: QuickAskService) {}

  @Post('quick-ask')
  @HttpCode(200)
  @RequirePermission('ai.query')
  async ask(@Body() dto: QuickAskDto, @Req() request: any) {
    const caller = await this.access.resolve(request);
    const ids = request.allowedDivisionIds;
    if (ids !== 'ALL' && (!Array.isArray(ids) || !ids.length)) {
      throw new ForbiddenException('No divisions are available for this lookup.');
    }
    return {
      success: true,
      data: await this.assistant.ask(dto.question.trim(), caller, ids === 'ALL' ? null : ids),
    };
  }
}
