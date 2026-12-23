import {
  BadRequestException, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Request, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SessionsOverviewQueryDto } from '../dto/session-audit.dto';
import { AdminRoleGuard } from '../guards/admin-role.guard';
import { SupabaseJwtGuard } from '../guards/supabase-jwt.guard';
import { SessionAuditService, SessionsOverview } from '../services/session-audit.service';

@ApiTags('auth')
@ApiBearerAuth()
@Controller('auth/admin')
@UseGuards(SupabaseJwtGuard, AdminRoleGuard)
export class SessionAuditController {
  constructor(private readonly sessionAudit: SessionAuditService) {}

  @Get('sessions-overview')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Open sessions (online and idle), daily counts and login / logout history (administrators only)' })
  @ApiResponse({ status: 403, description: 'Not an Administrator or Super Administrator' })
  async overview(
    @Request() req: any,
    @Query() query: SessionsOverviewQueryDto,
  ): Promise<{ success: boolean; data: SessionsOverview }> {
    return { success: true, data: await this.sessionAudit.overview(query, req.authSessionId ?? null) };
  }

  @Post('sessions/:id/force-sign-out')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'End an active session so its token stops working (administrators only)' })
  @ApiResponse({ status: 403, description: 'Not an Administrator or Super Administrator' })
  @ApiResponse({ status: 409, description: 'The session has already ended' })
  async forceSignOut(@Request() req: any, @Param('id', ParseUUIDPipe) id: string) {
    if (id.toLowerCase() === req.authSessionId) {
      throw new BadRequestException('This is your own session. Use Sign Out in your profile menu instead.');
    }
    await this.sessionAudit.forceSignOut(id, req.adminUser);
    return { success: true, message: 'Session signed out' };
  }
}
