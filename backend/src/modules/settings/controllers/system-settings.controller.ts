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
import { documentNumberingPreview } from '../services/business-settings';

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

  // ── Phase 2 ────────────────────────────────────────────────────────────
  // Bodies are typed `any` on purpose: the global ValidationPipe (whitelist)
  // would strip undeclared fields from a DTO class, and each setting is
  // validated in full by its own normaliser in business-settings.ts.

  @Get('document-numbering')
  @ApiOperation({ summary: 'Prefix, year and digit rules for document numbers' })
  async getDocumentNumbering(@Req() req: any) {
    const data = await this.service.getBusinessSetting('document_numbering', this.companyIdOf(req));
    return { success: true, data: { ...data, preview: documentNumberingPreview(data.value) } };
  }

  @Put('document-numbering')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.document_numbering.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save document numbering rules (Administrator only, audited)' })
  async saveDocumentNumbering(@Body() body: any, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveBusinessSetting('document_numbering', body, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data: { ...data, preview: documentNumberingPreview(data.value) }, message: 'Document numbering saved.' };
  }

  @Get('tax-currency')
  @ApiOperation({ summary: 'Default tax rates, tax rate list and currency exchange rates' })
  async getTaxCurrency(@Req() req: any) {
    return { success: true, data: await this.service.getBusinessSetting('tax_currency', this.companyIdOf(req)) };
  }

  @Put('tax-currency')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.tax.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save tax and currency settings (Administrator only, audited)' })
  async saveTaxCurrency(@Body() body: any, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveBusinessSetting('tax_currency', body, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data, message: 'Tax & currency settings saved.' };
  }

  @Get('payment-terms')
  @ApiOperation({ summary: 'Payment terms offered on customers, suppliers, orders and invoices' })
  async getPaymentTerms(@Req() req: any) {
    return { success: true, data: await this.service.getBusinessSetting('payment_terms', this.companyIdOf(req)) };
  }

  @Put('payment-terms')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.payment_terms.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save payment terms (Administrator only, audited)' })
  async savePaymentTerms(@Body() body: any, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveBusinessSetting('payment_terms', body, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data, message: 'Payment terms saved.' };
  }

  @Get('print-templates')
  @ApiOperation({ summary: 'Logo / tax-number visibility, document footers and quotation terms' })
  async getPrintTemplates(@Req() req: any) {
    return { success: true, data: await this.service.getBusinessSetting('print_templates', this.companyIdOf(req)) };
  }

  @Put('print-templates')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.print_templates.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save print template settings (Administrator only, audited)' })
  async savePrintTemplates(@Body() body: any, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveBusinessSetting('print_templates', body, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data, message: 'Print template settings saved.' };
  }

  // ── Phase 3 ────────────────────────────────────────────────────────────

  @Get('inventory-store')
  @ApiOperation({ summary: 'Inventory & store options (negative stock, low-stock buffer)' })
  async getInventoryStore(@Req() req: any) {
    return { success: true, data: await this.service.getBusinessSetting('inventory_store', this.companyIdOf(req)) };
  }

  @Put('inventory-store')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.inventory.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save inventory & store options (negative stock, low-stock buffer) (Administrator only, audited)' })
  async saveInventoryStore(@Body() body: any, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveBusinessSetting('inventory_store', body, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data, message: 'Inventory & store options saved.' };
  }

  @Get('edit-lock')
  @ApiOperation({ summary: 'Closed period and Administrator edit window for posted documents' })
  async getEditLock(@Req() req: any) {
    return { success: true, data: await this.service.getBusinessSetting('edit_lock', this.companyIdOf(req)) };
  }

  @Put('edit-lock')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.edit_lock.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save closed period and administrator edit window for posted documents (Administrator only, audited)' })
  async saveEditLock(@Body() body: any, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveBusinessSetting('edit_lock', body, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data, message: 'Edit lock rules saved.' };
  }

  @Get('security-session')
  @ApiOperation({ summary: 'Idle sign-out policy' })
  async getSecuritySession(@Req() req: any) {
    return { success: true, data: await this.service.getBusinessSetting('security_session', this.companyIdOf(req)) };
  }

  @Put('security-session')
  @UseGuards(PermissionGuard)
  @RequirePermission('settings.security.update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save idle sign-out policy (Administrator only, audited)' })
  async saveSecuritySession(@Body() body: any, @Req() req: any) {
    await this.assertAdministrator(req);
    const data = await this.service.saveBusinessSetting('security_session', body, auditActorFromRequest(req), this.companyIdOf(req));
    return { success: true, data, message: 'Security policy saved.' };
  }

  // ── Personal appearance (theme follows the user across browsers) ───────

  @Get('my-appearance')
  @ApiOperation({ summary: "The signed-in user's saved theme (light, dark, system, Crystal glass, palette)" })
  async getMyAppearance(@Req() req: any) {
    return { success: true, data: await this.service.getUserAppearance(req?.user?.id) };
  }

  @Put('my-appearance')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Save the signed-in user's theme to their profile" })
  async saveMyAppearance(@Body() body: any, @Req() req: any) {
    return { success: true, data: await this.service.saveUserAppearance(req?.user?.id, body) };
  }
}
