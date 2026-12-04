import {
  COMPANY_PROFILE_CACHE_KEY,
  FALLBACK_COMPANY_NAME,
  applyCompanyProfile,
  getCompanyAddressTaxLine,
  getCompanyLogoUrl,
  getCompanyName,
  getCompanyNameHtml,
  getCompanyTaxLine,
} from './companyProfile';
import { WHATSAPP_TEMPLATE_REGISTRY } from './whatsappTemplateRenderer';
import { customTemplatesOnly } from './whatsappSettingsSync';

jest.mock('../services/api');

describe('companyProfile (Settings → Profile & Branding used by every export)', () => {
  afterEach(() => {
    localStorage.clear();
    applyCompanyProfile(null);
  });

  it('falls back to the default name and /logo.png when no profile is saved', () => {
    applyCompanyProfile(null);
    expect(getCompanyName()).toBe(FALLBACK_COMPANY_NAME);
    expect(getCompanyLogoUrl()).toMatch(/\/logo\.png$/);
    expect(getCompanyTaxLine()).toBe('');
  });

  it('uses the live saved name, logo, NTN and STRN', () => {
    applyCompanyProfile({
      companyName: 'Pakistan Wire Industries (Pvt.) LTD',
      address: 'Lahore',
      ntn: '1234567-8',
      strn: '32-77-8761-234-56',
      logoUrl: 'data:image/png;base64,AAAA',
    });
    expect(getCompanyLogoUrl()).toBe('data:image/png;base64,AAAA');
    expect(getCompanyTaxLine()).toBe('NTN: 1234567-8  |  STRN: 32-77-8761-234-56');
    expect(getCompanyAddressTaxLine()).toBe('Lahore · NTN: 1234567-8 | STRN: 32-77-8761-234-56');
    expect(JSON.parse(localStorage.getItem(COMPANY_PROFILE_CACHE_KEY) || '{}').ntn).toBe('1234567-8');
  });

  it('escapes the company name for HTML print templates', () => {
    applyCompanyProfile({ companyName: 'A & B <Wire>' });
    expect(getCompanyNameHtml()).toBe('A &amp; B &lt;Wire&gt;');
  });
});

describe('customTemplatesOnly (what is sent to PUT /settings/whatsapp)', () => {
  it('drops blank templates and templates identical to the built-in default', () => {
    const def = WHATSAPP_TEMPLATE_REGISTRY[0];
    expect(
      customTemplatesOnly({
        [def.key]: def.defaultTemplate,
        purchaseOrder: 'Custom PO {po_number}',
        rmReceipt: '   ',
      }),
    ).toEqual({ purchaseOrder: 'Custom PO {po_number}' });
  });
});
