import { BadRequestException } from '@nestjs/common';
import {
  SystemSettingsService,
  WHATSAPP_SETTING_KEY,
  diffTemplateKeys,
  normalizeWhatsAppSettings,
  toCompanyProfile,
} from './system-settings.service';

const COMPANY_ID = '7725aa04-a270-4314-9e82-90949cbe7791';
const ACTOR = { userId: '11111111-1111-4111-8111-111111111111', email: 'admin@pwi.test', ipAddress: '10.0.0.5', userAgent: 'jest' };

/** In-memory `system_settings` + `activity_logs` behind a fake DataSource. */
function buildHarness(initial?: { countryCode: string; templates: Record<string, string> }) {
  const rows: any[] = initial
    ? [{ id: 's1', companyId: COMPANY_ID, settingKey: WHATSAPP_SETTING_KEY, value: initial, updatedAt: new Date('2026-12-01T00:00:00Z'), updatedBy: null }]
    : [];
  const activity: any[][] = [];
  const repo = {
    findOne: jest.fn(async ({ where }: any) =>
      rows.find((r) => r.companyId === where.companyId && r.settingKey === where.settingKey) || null),
    create: jest.fn((v: any) => ({ ...v })),
    save: jest.fn(async (v: any) => {
      const existing = rows.find((r) => r === v || (r.companyId === v.companyId && r.settingKey === v.settingKey));
      if (existing) Object.assign(existing, v, { updatedAt: new Date() });
      else rows.push({ id: `s${rows.length + 1}`, ...v, updatedAt: new Date() });
      return v;
    }),
  };
  const manager: any = {
    query: jest.fn(async (sql: string, params: any[]) => {
      if (sql.startsWith('INSERT INTO activity_logs')) {
        activity.push(params);
        return [];
      }
      if (sql.includes('FROM companies')) return [{ id: COMPANY_ID }];
      return [];
    }),
    getRepository: jest.fn(() => repo),
  };
  const dataSource: any = {
    manager,
    getRepository: jest.fn(() => repo),
    transaction: jest.fn(async (fn: any) => fn(manager)),
  };
  const companyService: any = { findOne: jest.fn(), updateWithAudit: jest.fn() };
  const service = new SystemSettingsService(dataSource, companyService);
  return { service, rows, activity, companyService, manager };
}

describe('normalizeWhatsAppSettings', () => {
  it('accepts a valid document and strips a leading +', () => {
    expect(normalizeWhatsAppSettings({ countryCode: '+92', templates: { rmReceipt: 'Hi {supplier}' } })).toEqual({
      countryCode: '92',
      templates: { rmReceipt: 'Hi {supplier}' },
    });
  });

  it.each([
    [{ countryCode: 'abc', templates: {} }, /country code/],
    [{ countryCode: '92', templates: [] }, /Templates must be an object/],
    [{ countryCode: '92', templates: { 'bad key!': 'x' } }, /Invalid template key/],
    [{ countryCode: '92', templates: { rmReceipt: 5 } }, /must be text/],
    [{ countryCode: '92', templates: { rmReceipt: 'x'.repeat(8001) } }, /too long/],
  ])('rejects malformed input %#', (input, message) => {
    expect(() => normalizeWhatsAppSettings(input)).toThrow(BadRequestException);
    expect(() => normalizeWhatsAppSettings(input)).toThrow(message);
  });
});

describe('diffTemplateKeys', () => {
  it('lists added, removed and edited keys only', () => {
    expect(diffTemplateKeys({ a: '1', b: '2', c: '3' }, { a: '1', b: 'changed', d: 'new' })).toEqual(['b', 'c', 'd']);
  });
});

describe('SystemSettingsService — WhatsApp templates', () => {
  it('returns the company default (country code 92, no overrides) when nothing is saved yet', async () => {
    const { service } = buildHarness();
    const result = await service.getWhatsAppSettings(COMPANY_ID);
    expect(result).toMatchObject({ companyId: COMPANY_ID, countryCode: '92', templates: {}, updatedAt: null });
  });

  it('saves to system_settings so every user reads the same templates, and writes one audit row', async () => {
    const { service, rows, activity } = buildHarness();
    const saved = await service.saveWhatsAppSettings(
      { countryCode: '92', templates: { purchaseOrder: 'PO {po_number} for {supplier}' } },
      ACTOR,
      COMPANY_ID,
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ companyId: COMPANY_ID, settingKey: 'whatsapp', updatedBy: ACTOR.userId });
    expect(saved.templates).toEqual({ purchaseOrder: 'PO {po_number} for {supplier}' });

    // A second "browser" (fresh read through the service) sees the saved template.
    const otherUser = await service.getWhatsAppSettings(COMPANY_ID);
    expect(otherUser.templates.purchaseOrder).toBe('PO {po_number} for {supplier}');

    expect(activity).toHaveLength(1);
    const [actorId, email, action, targetType, targetId, targetName, details] = activity[0];
    expect(actorId).toBe(ACTOR.userId);
    expect(email).toBe(ACTOR.email);
    expect(action).toBe('settings.whatsapp.updated');
    expect(targetType).toBe('system_settings');
    expect(targetId).toBe(COMPANY_ID);
    expect(targetName).toBe('WhatsApp Messages');
    expect(details).toContain('1 template(s) changed: purchaseOrder');
  });

  it('updates the existing row in place and records the country-code change', async () => {
    const { service, rows, activity } = buildHarness({ countryCode: '92', templates: { rmReceipt: 'old' } });
    await service.saveWhatsAppSettings({ countryCode: '971', templates: { rmReceipt: 'new' } }, ACTOR, COMPANY_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0].value).toEqual({ countryCode: '971', templates: { rmReceipt: 'new' } });
    expect(activity[0][6]).toContain('country code 92 -> 971');
    expect(activity[0][6]).toContain('rmReceipt');
  });

  it('does not save anything when validation fails', async () => {
    const { service, rows, activity } = buildHarness();
    await expect(
      service.saveWhatsAppSettings({ countryCode: 'x', templates: {} } as any, ACTOR, COMPANY_ID),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(rows).toHaveLength(0);
    expect(activity).toHaveLength(0);
  });
});

describe('SystemSettingsService — company profile', () => {
  const company: any = {
    id: COMPANY_ID,
    companyCode: 'COMP-001',
    legalName: 'Pakistan Wire Industries (Pvt.) LTD',
    tradeName: 'PWI',
    addressLine1: 'Lahore',
    phone: '042-111',
    ntn: '1234567-8',
    strn: '32-77-8761-234-56',
    logoUrl: 'data:image/png;base64,AAAA',
    baseCurrency: 'PKR',
    fiscalYearStart: '07-01',
    timezone: 'Asia/Karachi',
    updatedAt: new Date('2026-12-04T00:00:00Z'),
  };

  it('maps the database row to the profile used by every export', () => {
    expect(toCompanyProfile(company)).toMatchObject({
      companyName: 'Pakistan Wire Industries (Pvt.) LTD',
      address: 'Lahore',
      ntn: '1234567-8',
      strn: '32-77-8761-234-56',
      logoUrl: 'data:image/png;base64,AAAA',
    });
  });

  it('persists through the audited company update and trims blank values to null', async () => {
    const { service, companyService } = buildHarness();
    companyService.updateWithAudit.mockResolvedValue(company);
    await service.saveCompanyProfile(
      { companyName: '  Pakistan Wire Industries (Pvt.) LTD ', ntn: ' 1234567-8 ', strn: '', phone: '042-111', logoUrl: null },
      ACTOR,
      COMPANY_ID,
    );
    expect(companyService.updateWithAudit).toHaveBeenCalledWith(
      COMPANY_ID,
      expect.objectContaining({
        legalName: 'Pakistan Wire Industries (Pvt.) LTD',
        ntn: '1234567-8',
        strn: null,
        logoUrl: null,
      }),
      ACTOR,
      'settings.company_profile.updated',
    );
  });

  it('propagates a server error instead of reporting success', async () => {
    const { service, companyService } = buildHarness();
    companyService.updateWithAudit.mockRejectedValue(new Error('database unavailable'));
    await expect(service.saveCompanyProfile({ companyName: 'X' }, ACTOR, COMPANY_ID)).rejects.toThrow('database unavailable');
  });
});
