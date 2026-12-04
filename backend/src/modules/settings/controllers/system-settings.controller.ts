import { Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Put, Req, UseGuards } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SupabaseJwtGuard } from '../../auth/guards/supabase-jwt.guard';
import { OrgScopeGuard } from '../../auth/guards/org-scope.guard';
import { PermissionGuard, RequirePermission } from '../../auth/guards/permission.guard';
import { auditActorFromRequest } from '../../../common/utils/activity-log.util';
import { isAdministratorRequest } from '../../../common/utils/admin-override.util';
import { SystemSettingsService } from '../services/system-settings.service';
import { UpdateCompanyProfileDto, UpdateWhatsAppSettingsDto } from '../dto/settings.dto';

/**
 * Company-wide settings stored in PostgreSQL.
 *
 * Reads are open to every signed-in user, because WhatsApp messages and
 * printed documents are produced by all roles. Writes need the category's
 * `.update` permission AND an Administrator / Super Administrator role, and
 * every write is recorded in `activity_logs`.
 */
@ApiTags('settings')
@ApiBearerAuth()
@Controller('settings')
@UseGuards(SupabaseJwtGuard, OrgScopeGuard)
export class SystemSettingsController {
  constructor(
    private readonly service: SystemSettingsService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  private companyIdOf(req: any): string | null {
    return req?.erpUser?.defaultCompanyId || null;
  }

  private async assertAdministrator(req: any): Promise<void> {
    if (!(await isAdministratorRequest(req, this.dataSource.manager))) {
      throw new ForbiddenException('Only an Administrator or Super Administrator can change this setting.');
    }
  }

  @Get('whatsapp')
  @ApiOperation({ summary: 'Company-wide WhatsApp templates and default country code' })
  async getWhatsApp(@Req() req: any) {
    const data = await this.service.getWhatsAppSettings(this.companyIdOf(req));
    return { success: true, data };
  }

  @Put('whatsapp')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.whatsapp.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save company-wide WhatsApp templates (Administrator only, audited)' })
  async saveWhatsApp(@Body() dto: UpdateWhatsAppSettingsDto, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveWhatsAppSettings(dto, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data, message: 'WhatsApp settings saved for all users.' };
  }

  @Get('company-profile')
  @ApiOperation({ summary: 'Company name, address, phone, logo, NTN and STRN used on documents and exports' })
  async getCompanyProfile(@Req() req: any) {
    const data = await this.service.getCompanyProfile(this.companyIdOf(req));
    return { success: true, data };
  }

  @Put('company-profile')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.profile_branding.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save the company profile and logo (Administrator only, audited)' })
  async saveCompanyProfile(@Body() dto: UpdateCompanyProfileDto, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveCompanyProfile(dto, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data, message: 'Company profile saved.' };
  }
}
