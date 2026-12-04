import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { recordActivityLog } from '../../../common/utils/activity-log.util';
import { AdminAuditActor } from '../../../common/utils/admin-override.util';
import { Company } from '../../organization/entities';
import { CompanyService } from '../../organization/services/company.service';
import { SystemSetting } from '../entities/system-setting.entity';
import { UpdateCompanyProfileDto, UpdateWhatsAppSettingsDto } from '../dto/settings.dto';
import { BUSINESS_SETTINGS, BusinessSettingKey, diffSettingFields } from './business-settings';
import { ThemePreference, coerceThemePreference, normalizeThemePreference } from './theme-preference';

export const WHATSAPP_SETTING_KEY = 'whatsapp';

/** Limits that keep one settings document small and safe to send to every browser. */
export const WHATSAPP_LIMITS = {
  maxTemplates: 200,
  maxTemplateLength: 8000,
  keyPattern: /^[A-Za-z][A-Za-z0-9_]{0,63}$/,
  countryCodePattern: /^\d{1,4}$/,
} as const;

export interface WhatsAppSettingsPayload {
  countryCode: string;
  templates: Record<string, string>;
}

export interface WhatsAppSettingsResponse extends WhatsAppSettingsPayload {
  companyId: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface CompanyProfile {
  id: string;
  companyCode: string;
  companyName: string;
  tradeName: string | null;
  address: string | null;
  addressLine2: string | null;
  city: string | null;
  country: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  ntn: string | null;
  strn: string | null;
  taxRegistrationNumber: string | null;
  logoUrl: string | null;
  baseCurrency: string;
  fiscalYearStart: string;
  timezone: string;
  updatedAt: string | null;
}

/**
 * Validates and normalises a WhatsApp settings document. Throws a 400 with a
 * clear English message for anything malformed.
 */
export function normalizeWhatsAppSettings(input: UpdateWhatsAppSettingsDto | any): WhatsAppSettingsPayload {
  const countryCode = String(input?.countryCode ?? '').replace(/[^\d]/g, '');
  if (!WHATSAPP_LIMITS.countryCodePattern.test(countryCode)) {
    throw new BadRequestException('Default country code must be 1 to 4 digits (for example 92).');
  }
  const raw = input?.templates;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('Templates must be an object of template key to message text.');
  }
  const entries = Object.entries(raw);
  if (entries.length > WHATSAPP_LIMITS.maxTemplates) {
    throw new BadRequestException(`A maximum of ${WHATSAPP_LIMITS.maxTemplates} templates can be saved.`);
  }
  const templates: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!WHATSAPP_LIMITS.keyPattern.test(key)) {
      throw new BadRequestException(`Invalid template key "${key.slice(0, 64)}".`);
    }
    if (typeof value !== 'string') {
      throw new BadRequestException(`Template "${key}" must be text.`);
    }
    if (value.length > WHATSAPP_LIMITS.maxTemplateLength) {
      throw new BadRequestException(
        `Template "${key}" is too long (maximum ${WHATSAPP_LIMITS.maxTemplateLength} characters).`,
      );
    }
    templates[key] = value;
  }
  return { countryCode, templates };
}

/** Keys whose text differs between two template maps (added, removed or edited). */
export function diffTemplateKeys(before: Record<string, string>, after: Record<string, string>): string[] {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  return [...keys].filter((k) => (before?.[k] ?? '') !== (after?.[k] ?? '')).sort();
}

export function toCompanyProfile(c: Company): CompanyProfile {
  return {
    id: c.id,
    companyCode: c.companyCode,
    companyName: c.legalName || c.tradeName || '',
    tradeName: c.tradeName || null,
    address: c.addressLine1 || null,
    addressLine2: c.addressLine2 || null,
    city: c.city || null,
    country: c.country || null,
    phone: c.phone || null,
    email: c.email || null,
    website: c.website || null,
    ntn: c.ntn || null,
    strn: c.strn || null,
    taxRegistrationNumber: c.taxRegistrationNumber || null,
    logoUrl: c.logoUrl || null,
    baseCurrency: c.baseCurrency,
    fiscalYearStart: c.fiscalYearStart,
    timezone: c.timezone,
    updatedAt: c.updatedAt ? new Date(c.updatedAt).toISOString() : null,
  };
}

@Injectable()
export class SystemSettingsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly companyService: CompanyService,
  ) {}

  /**
   * The company a request works in: the user's default company when it is
   * still active, otherwise the first active company (single-company installs).
   */
  async resolveCompanyId(preferredCompanyId?: string | null, manager: EntityManager = this.dataSource.manager): Promise<string> {
    if (preferredCompanyId) {
      const rows = await manager.query(`SELECT id FROM companies WHERE id = $1 LIMIT 1`, [preferredCompanyId]);
      if (rows?.length) return rows[0].id;
    }
    const rows = await manager.query(
      `SELECT id FROM companies WHERE COALESCE(is_active, true) = true ORDER BY (status = 'ACTIVE') DESC, created_at ASC LIMIT 1`,
    );
    if (!rows?.length) throw new NotFoundException('No company is configured.');
    return rows[0].id;
  }

  // ── WhatsApp Messages ────────────────────────────────────────────────────

  async getWhatsAppSettings(preferredCompanyId?: string | null): Promise<WhatsAppSettingsResponse> {
    const companyId = await this.resolveCompanyId(preferredCompanyId);
    const row = await this.dataSource.getRepository(SystemSetting).findOne({
      where: { companyId, settingKey: WHATSAPP_SETTING_KEY },
    });
    const value = (row?.value || {}) as Partial<WhatsAppSettingsPayload>;
    return {
      companyId,
      countryCode: typeof value.countryCode === 'string' && value.countryCode ? value.countryCode : '92',
      templates: value.templates && typeof value.templates === 'object' ? (value.templates as Record<string, string>) : {},
      updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  async saveWhatsAppSettings(
    dto: UpdateWhatsAppSettingsDto,
    actor: AdminAuditActor | null,
    preferredCompanyId?: string | null,
  ): Promise<WhatsAppSettingsResponse> {
    const next = normalizeWhatsAppSettings(dto);
    await this.dataSource.transaction(async (manager) => {
      const companyId = await this.resolveCompanyId(preferredCompanyId, manager);
      const repo = manager.getRepository(SystemSetting);
      const existing = await repo.findOne({ where: { companyId, settingKey: WHATSAPP_SETTING_KEY } });
      const before = (existing?.value || {}) as Partial<WhatsAppSettingsPayload>;
      const changedKeys = diffTemplateKeys((before.templates as Record<string, string>) || {}, next.templates);
      const countryChanged = (before.countryCode || '92') !== next.countryCode;

      if (existing) {
        existing.value = next as unknown as Record<string, unknown>;
        existing.updatedBy = actor?.userId || null;
        await repo.save(existing);
      } else {
        await repo.save(
          repo.create({
            companyId,
            settingKey: WHATSAPP_SETTING_KEY,
            value: next as unknown as Record<string, unknown>,
            createdBy: actor?.userId || null,
            updatedBy: actor?.userId || null,
          }),
        );
      }

      const parts: string[] = [];
      if (countryChanged) parts.push(`country code ${before.countryCode || '92'} -> ${next.countryCode}`);
      parts.push(
        changedKeys.length
          ? `${changedKeys.length} template(s) changed: ${changedKeys.join(', ')}`
          : 'no template text changed',
      );
      await recordActivityLog(manager, {
        actor,
        action: 'settings.whatsapp.updated',
        targetType: 'system_settings',
        targetId: companyId,
        targetName: 'WhatsApp Messages',
        details: parts.join('; ').slice(0, 4000),
      });
    });
    return this.getWhatsAppSettings(preferredCompanyId);
  }

  // ── Phase 2: Document Numbering, Tax & Currency, Payment Terms, Print ────

  async getBusinessSetting<T = any>(
    key: BusinessSettingKey,
    preferredCompanyId?: string | null,
  ): Promise<{ companyId: string; value: T; updatedAt: string | null; updatedBy: string | null }> {
    const def = BUSINESS_SETTINGS[key];
    const companyId = await this.resolveCompanyId(preferredCompanyId);
    const row = await this.dataSource.getRepository(SystemSetting).findOne({ where: { companyId, settingKey: key } });
    return {
      companyId,
      value: def.coerce(row?.value ?? null) as T,
      updatedAt: row?.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  async saveBusinessSetting<T = any>(
    key: BusinessSettingKey,
    input: unknown,
    actor: AdminAuditActor | null,
    preferredCompanyId?: string | null,
  ) {
    const def = BUSINESS_SETTINGS[key];
    const next = def.normalize(input);
    await this.dataSource.transaction(async (manager) => {
      const companyId = await this.resolveCompanyId(preferredCompanyId, manager);
      const repo = manager.getRepository(SystemSetting);
      const existing = await repo.findOne({ where: { companyId, settingKey: key } });
      const before = def.coerce(existing?.value ?? null);
      const changed = diffSettingFields(before, next);
      if (existing) {
        existing.value = next as Record<string, unknown>;
        existing.updatedBy = actor?.userId || null;
        await repo.save(existing);
      } else {
        await repo.save(
          repo.create({
            companyId,
            settingKey: key,
            value: next as Record<string, unknown>,
            createdBy: actor?.userId || null,
            updatedBy: actor?.userId || null,
          }),
        );
      }
      await recordActivityLog(manager, {
        actor,
        action: `settings.${key}.updated`,
        targetType: 'system_settings',
        targetId: companyId,
        targetName: def.label,
        details: (changed.length ? `Changed: ${changed.join(', ')}` : 'Saved with no changes').slice(0, 4000),
      });
    });
    return this.getBusinessSetting<T>(key, preferredCompanyId);
  }

  // ── Personal appearance (erp_users.ui_preferences -> 'theme') ────────────

  async getUserAppearance(authUserId?: string | null): Promise<{ theme: ThemePreference | null; updatedAt: string | null }> {
    if (!authUserId) throw new BadRequestException('No signed-in user.');
    const rows = await this.dataSource.query(
      `SELECT ui_preferences -> 'theme' AS theme, ui_preferences ->> 'themeUpdatedAt' AS updated_at
         FROM erp_users WHERE auth_user_id = $1 LIMIT 1`,
      [authUserId],
    );
    const theme = rows?.[0]?.theme;
    return { theme: theme ? coerceThemePreference(theme) : null, updatedAt: rows?.[0]?.updated_at ?? null };
  }

  async saveUserAppearance(authUserId: string | null | undefined, input: unknown) {
    if (!authUserId) throw new BadRequestException('No signed-in user.');
    const theme = normalizeThemePreference(input);
    const updatedAt = new Date().toISOString();
    const rows = await this.dataSource.query(
      `UPDATE erp_users
          SET ui_preferences = COALESCE(ui_preferences, '{}'::jsonb)
                || jsonb_build_object('theme', $2::jsonb, 'themeUpdatedAt', $3::text)
        WHERE auth_user_id = $1
        RETURNING id`,
      [authUserId, JSON.stringify(theme), updatedAt],
    );
    const updated = Array.isArray(rows?.[0]) ? rows[0] : rows;
    if (!updated?.length) throw new NotFoundException('User profile not found.');
    return { theme, updatedAt };
  }

  // ── Company profile (name, address, phone, logo, NTN, STRN) ──────────────

  async getCompanyProfile(preferredCompanyId?: string | null): Promise<CompanyProfile> {
    const companyId = await this.resolveCompanyId(preferredCompanyId);
    const company = await this.companyService.findOne(companyId);
    return toCompanyProfile(company);
  }

  async saveCompanyProfile(
    dto: UpdateCompanyProfileDto,
    actor: AdminAuditActor | null,
    preferredCompanyId?: string | null,
  ): Promise<CompanyProfile> {
    const companyId = await this.resolveCompanyId(preferredCompanyId);
    const clean = (v: string | null | undefined) => (v === undefined ? undefined : v === null ? null : v.trim() || null);
    const saved = await this.companyService.updateWithAudit(
      companyId,
      {
        legalName: dto.companyName.trim(),
        tradeName: dto.companyName.trim(),
        email: clean(dto.billingEmail) as any,
        phone: clean(dto.phone) as any,
        addressLine1: clean(dto.address) as any,
        ntn: clean(dto.ntn) as any,
        strn: clean(dto.strn) as any,
        website: clean(dto.website) as any,
        baseCurrency: dto.currency,
        fiscalYearStart: dto.fiscalYearStart,
        timezone: dto.timezone,
        logoUrl: dto.logoUrl === undefined ? undefined : ((dto.logoUrl || null) as any),
      },
      actor,
      'settings.company_profile.updated',
    );
    return toCompanyProfile(saved);
  }
}
