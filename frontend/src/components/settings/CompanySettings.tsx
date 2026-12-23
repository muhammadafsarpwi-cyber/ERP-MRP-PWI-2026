import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Alert, Button, ConfigProvider, Input, Select, Spin, message, theme } from 'antd';
import { DeleteOutlined, SaveOutlined, UndoOutlined, UploadOutlined } from '@ant-design/icons';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import {
  DEFAULT_WELCOME_PORTAL_CONFIG,
  WelcomePortalConfig,
  normalizeWelcomePortalConfig,
} from '../../config/companyWelcomeConfig';
import { useCompanyWelcomeStore } from '../../store/companyWelcomeStore';
import WelcomeDivisionSettings from './WelcomeDivisionSettings';
import SettingsField from './SettingsField';
import BrandedSaveModal, { type BrandedSavePhase, serverErrorMessage } from '../shared/BrandedSaveModal';
import {
  COMPANY_LOGO_ACCEPT,
  COMPANY_LOGO_MAX_BYTES,
  applyCompanyProfile,
  fetchCompanyProfile,
  getCompanyAddressLine,
  getDefaultLogoUrl,
  useCompanyProfile,
  type CompanyProfile,
} from '../../utils/companyProfile';
import './companySettings.css';

const CURRENCY_OPTIONS = [
  { value: 'PKR', label: 'PKR — Pakistani Rupee', symbol: 'Rs' },
  { value: 'USD', label: 'USD — US Dollar', symbol: '$' },
  { value: 'EUR', label: 'EUR — Euro', symbol: '€' },
  { value: 'GBP', label: 'GBP — British Pound', symbol: '£' },
  { value: 'AED', label: 'AED — UAE Dirham', symbol: 'AED' },
  { value: 'SAR', label: 'SAR — Saudi Riyal', symbol: 'SAR' },
  { value: 'CNY', label: 'CNY — Chinese Yuan', symbol: '¥' },
  { value: 'INR', label: 'INR — Indian Rupee', symbol: '₹' },
];

const TIMEZONE_OPTIONS = [
  { value: 'Asia/Karachi', label: 'Asia/Karachi (PKT +05:00)' },
  { value: 'UTC', label: 'UTC (+00:00)' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai (GST +04:00)' },
  { value: 'Asia/Riyadh', label: 'Asia/Riyadh (AST +03:00)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'America/New_York', label: 'America/New York (EST/EDT)' },
];

export interface CompanySettingsData {
  id?: string;
  companyName: string;
  billingEmail: string;
  phone: string;
  ntn: string;
  strn: string;
  address: string;
  currency: string;
  currencySymbol: string;
  logoUrl: string | null;
  website: string;
  fiscalYearStart: string;
  timezone: string;
  welcomePortal: WelcomePortalConfig;
}

const EMPTY_SETTINGS: CompanySettingsData = {
  companyName: '',
  billingEmail: '',
  phone: '',
  ntn: '',
  strn: '',
  address: '',
  currency: 'PKR',
  currencySymbol: 'Rs',
  logoUrl: null,
  website: '',
  fiscalYearStart: '07-01',
  timezone: 'Asia/Karachi',
  welcomePortal: normalizeWelcomePortalConfig(DEFAULT_WELCOME_PORTAL_CONFIG),
};

const isFileDrag = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

const TAX_ID_RE = /^[A-Za-z0-9 -]*$/;
const symbolFor = (code: string) => CURRENCY_OPTIONS.find((c) => c.value === code)?.symbol || code;

/** Maps the server profile (PostgreSQL) to the editor model. The database is the only source. */
function fromProfile(p: CompanyProfile, welcomePortal: WelcomePortalConfig): CompanySettingsData {
  return {
    id: p.id || undefined,
    companyName: p.companyName || '',
    billingEmail: p.email || '',
    phone: p.phone || '',
    ntn: p.ntn || '',
    strn: p.strn || '',
    address: p.address || '',
    currency: p.baseCurrency || 'PKR',
    currencySymbol: symbolFor(p.baseCurrency || 'PKR'),
    logoUrl: p.logoUrl || null,
    website: p.website || '',
    fiscalYearStart: p.fiscalYearStart || '07-01',
    timezone: p.timezone || 'Asia/Karachi',
    welcomePortal: normalizeWelcomePortalConfig(welcomePortal),
  };
}

export const CompanySettings: React.FC = () => {
  const { can } = usePermission();
  const { token } = theme.useToken();
  const canEdit = can('settings.profile_branding.update');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const savedProfile = useCompanyProfile();

  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [settings, setSettings] = useState<CompanySettingsData>(EMPTY_SETTINGS);
  const [initialSettings, setInitialSettings] = useState<CompanySettingsData>(EMPTY_SETTINGS);
  const [savePhase, setSavePhase] = useState<BrandedSavePhase>('idle');
  const [saveError, setSaveError] = useState<string | undefined>();
  const [dragOver, setDragOver] = useState(false);
  const editable = canEdit && !loading && !loadError;

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const profile = await fetchCompanyProfile();
      const welcomePortal = useCompanyWelcomeStore.getState().config.welcomePortal;
      const mapped = fromProfile(profile, welcomePortal);
      setSettings(mapped);
      setInitialSettings(mapped);
    } catch (err) {
      setLoadError(serverErrorMessage(err, 'The company profile could not be loaded from the server.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const hasChanges = useMemo(() => {
    return JSON.stringify(settings) !== JSON.stringify(initialSettings);
  }, [settings, initialSettings]);

  const validationError = useMemo(() => {
    if (!settings.companyName.trim()) return 'Company name is required.';
    if (!TAX_ID_RE.test(settings.ntn)) return 'NTN may contain only letters, digits, spaces and hyphens.';
    if (!TAX_ID_RE.test(settings.strn)) return 'STRN may contain only letters, digits, spaces and hyphens.';
    if (settings.ntn.length > 30 || settings.strn.length > 30) return 'NTN and STRN must be 30 characters or fewer.';
    if (settings.phone.length > 20) return 'Phone number must be 20 characters or fewer.';
    if (settings.billingEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.billingEmail)) return 'Enter a valid e-mail address.';
    return null;
  }, [settings]);

  const handleChange = (key: keyof CompanySettingsData, value: any) => {
    if (!editable) return;
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'currency') next.currencySymbol = symbolFor(value);
      return next;
    });
  };

  const readLogoFile = (file?: File) => {
    if (!file || !editable) return;

    if (!COMPANY_LOGO_ACCEPT.split(',').includes(file.type)) {
      message.error('Please upload a PNG, JPEG, WebP or SVG image.');
      return;
    }
    if (file.size > COMPANY_LOGO_MAX_BYTES) {
      message.error(`The logo is ${(file.size / 1024).toFixed(0)} KB. Please upload an image under 500 KB.`);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const img = new Image();
      img.onload = () => {
        if (img.width < 64 || img.height < 64) {
          message.error('The logo is too small. Please upload an image at least 64 × 64 pixels.');
          return;
        }
        handleChange('logoUrl', result);
        message.info('Logo ready. Click Save changes to apply it to all documents.');
      };
      img.onerror = () => message.error('This image could not be read. Please choose another file.');
      img.src = result;
    };
    reader.readAsDataURL(file);
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    readLogoFile(file);
  };

  const handleLogoDrop = (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    setDragOver(false);
    readLogoFile(e.dataTransfer.files[0]);
  };

  // A file dropped beside the logo zone would otherwise open in the browser and lose unsaved edits.
  const blockFileDrop = (e: React.DragEvent) => {
    if (isFileDrag(e)) e.preventDefault();
  };

  const handleRemoveLogo = () => {
    handleChange('logoUrl', null);
    message.info('Logo removed. Documents will use the default logo after you save.');
  };

  const handleReset = () => {
    setSettings(initialSettings);
    message.info('Changes discarded.');
  };

  const handleSave = () => {
    if (validationError) {
      message.error(validationError);
      return;
    }
    setSaveError(undefined);
    setSavePhase('confirm');
  };

  const performSave = async () => {
    setSavePhase('saving');
    setSaving(true);
    try {
      const res = await apiService.put<{ success: boolean; data: CompanyProfile }>('/settings/company-profile', {
        companyName: settings.companyName.trim(),
        billingEmail: settings.billingEmail.trim() || null,
        phone: settings.phone.trim() || null,
        address: settings.address.trim() || null,
        ntn: settings.ntn.trim() || null,
        strn: settings.strn.trim() || null,
        website: settings.website.trim() || null,
        currency: settings.currency,
        fiscalYearStart: settings.fiscalYearStart,
        timezone: settings.timezone,
        logoUrl: settings.logoUrl,
      });
      const profile = applyCompanyProfile(res.data);

      // The pre-login Welcome screen cannot call the API, so it keeps a local copy.
      const normalizedSaved = fromProfile(profile, normalizeWelcomePortalConfig(settings.welcomePortal));
      useCompanyWelcomeStore.getState().saveConfig({ ...normalizedSaved, taxNumber: profile.ntn || '' });

      setSettings(normalizedSaved);
      setInitialSettings(normalizedSaved);
      setSavePhase('success');
    } catch (err) {
      setSaveError(serverErrorMessage(err, 'The company profile could not be saved.'));
      setSavePhase('error');
    } finally {
      setSaving(false);
    }
  };

  // 42px fields with 8px corners and an amber focus ring, as on the Engineering Sheets.
  const sheetTheme = {
    token: { controlHeight: 42, controlHeightSM: 32, borderRadius: 8 },
    components: {
      Input: { activeBorderColor: token.colorWarning, activeShadow: `0 0 0 3px ${token.colorWarningBg}` },
      Select: { activeBorderColor: token.colorWarning, activeOutlineColor: token.colorWarningBg },
    },
  };
  const colors = {
    '--cs-text': token.colorText,
    '--cs-muted': token.colorTextSecondary,
    '--cs-surface': token.colorBgContainer,
    '--cs-tint': token.colorFillAlter,
    '--cs-border': token.colorBorderSecondary,
    '--cs-line': token.colorBorder,
    '--cs-accent': token.colorPrimary,
    '--cs-accent-bg': token.colorPrimaryBg,
    '--cs-label-size': `${token.fontSizeSM}px`,
  } as React.CSSProperties;

  const logoSrc = settings.logoUrl || getDefaultLogoUrl();
  const contactLine = [
    getCompanyAddressLine({ ...savedProfile, address: settings.address }),
    settings.phone && `Tel: ${settings.phone}`,
  ].filter(Boolean).join(' | ');
  const taxLine = [settings.ntn && `NTN: ${settings.ntn}`, settings.strn && `STRN: ${settings.strn}`]
    .filter(Boolean).join('  |  ');

  return (
    <div
      className="company-settings-container"
      data-testid="company-settings"
      data-settings-section="company"
      style={colors}
      onDragOver={blockFileDrop}
      onDrop={blockFileDrop}
    >
      <ConfigProvider theme={sheetTheme}>
        {loadError && (
          <Alert
            type="error"
            showIcon
            message="Company profile could not be loaded"
            description={loadError}
            action={<Button size="small" onClick={() => void loadData()}>Retry</Button>}
          />
        )}
        {!loadError && !canEdit && (
          <Alert
            type="info"
            showIcon
            message="Read-only"
            description="Only an Administrator can change the company profile and the Welcome page."
          />
        )}

        <Spin spinning={loading} tip="Loading company profile…">
          <div className="company-settings-grid-layout">
            {/* ── Business identity ── */}
            <section className="company-settings-column">
              <h3 className="company-settings-section-title">Business identity</h3>
              <SettingsField label="Company name">
                {(id) => (
                  <Input
                    id={id}
                    value={settings.companyName}
                    onChange={(e) => handleChange('companyName', e.target.value)}
                    maxLength={255}
                    disabled={!editable}
                  />
                )}
              </SettingsField>
              <SettingsField label="NTN (National Tax Number)">
                {(id) => (
                  <Input
                    id={id}
                    value={settings.ntn}
                    onChange={(e) => handleChange('ntn', e.target.value)}
                    placeholder="e.g. 1234567-8"
                    maxLength={30}
                    disabled={!editable}
                    data-testid="company-ntn"
                  />
                )}
              </SettingsField>
              <SettingsField label="STRN (Sales Tax Registration Number)">
                {(id) => (
                  <Input
                    id={id}
                    value={settings.strn}
                    onChange={(e) => handleChange('strn', e.target.value)}
                    placeholder="e.g. 32-77-8761-234-56"
                    maxLength={30}
                    disabled={!editable}
                    data-testid="company-strn"
                  />
                )}
              </SettingsField>
              <SettingsField label="Address">
                {(id) => (
                  <Input
                    id={id}
                    value={settings.address}
                    onChange={(e) => handleChange('address', e.target.value)}
                    placeholder="Registered address"
                    maxLength={255}
                    disabled={!editable}
                  />
                )}
              </SettingsField>
              <SettingsField label="Email">
                {(id) => (
                  <Input
                    id={id}
                    type="email"
                    value={settings.billingEmail}
                    onChange={(e) => handleChange('billingEmail', e.target.value)}
                    maxLength={100}
                    disabled={!editable}
                  />
                )}
              </SettingsField>
              <SettingsField label="Phone">
                {(id) => (
                  <Input
                    id={id}
                    value={settings.phone}
                    onChange={(e) => handleChange('phone', e.target.value)}
                    maxLength={20}
                    disabled={!editable}
                  />
                )}
              </SettingsField>
            </section>

            {/* ── Currency, time zone and logo ── */}
            <section className="company-settings-column">
              <h3 className="company-settings-section-title">Currency & time zone</h3>
              <SettingsField label="Currency">
                {(id) => (
                  <Select
                    id={id}
                    value={settings.currency}
                    onChange={(val) => handleChange('currency', val)}
                    options={CURRENCY_OPTIONS}
                    disabled={!editable}
                  />
                )}
              </SettingsField>
              <SettingsField label="Time zone">
                {(id) => (
                  <Select
                    id={id}
                    value={settings.timezone}
                    onChange={(val) => handleChange('timezone', val)}
                    options={TIMEZONE_OPTIONS}
                    disabled={!editable}
                  />
                )}
              </SettingsField>

              <h3 className="company-settings-section-title company-settings-section-title--next">Logo & preview</h3>
              <div
                className={`company-settings-logo-dropzone${dragOver ? ' is-over' : ''}`}
                onDragOver={(e) => {
                  if (isFileDrag(e) && editable) setDragOver(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
                }}
                onDrop={handleLogoDrop}
              >
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleLogoUpload}
                  accept={COMPANY_LOGO_ACCEPT}
                  hidden
                />
                <div className="company-settings-preview-thumb">
                  <img src={logoSrc} alt={settings.logoUrl ? 'Custom logo' : 'Default logo'} />
                </div>
                <div className="company-settings-dropzone-text">
                  <strong>{settings.logoUrl ? 'Custom logo' : 'Default logo'}</strong>
                  <span>Drop an image here. PNG, JPEG, WebP or SVG, up to 500 KB.</span>
                  <div className="company-settings-dropzone-actions">
                    <Button
                      size="small"
                      icon={<UploadOutlined />}
                      disabled={!editable}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Upload logo
                    </Button>
                    {settings.logoUrl && editable && (
                      <Button size="small" type="text" icon={<DeleteOutlined />} onClick={handleRemoveLogo}>
                        Remove
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* ── Same lines, in the same order, as the printed sales tax invoice (SalesInvoiceManagement) ── */}
            <section className="company-settings-column company-settings-preview-column">
              <div>
                <h3 className="company-settings-section-title">Invoice header</h3>
                <p className="company-settings-section-desc">Live preview of your invoice header.</p>
              </div>
              <div className="company-settings-letterhead">
                <div className="company-settings-letterhead-row">
                  <img src={logoSrc} alt="Company logo" />
                  <div className="company-settings-letterhead-text">
                    <div className="company-settings-letterhead-name">{settings.companyName || 'Company name'}</div>
                    <div>Manufacturer of High Tensile Steel Wires, Galvanized Wires & Engineering Fasteners</div>
                    <div>{contactLine || 'Address not set'}</div>
                    {taxLine && (
                      <div className="company-settings-letterhead-tax" data-testid="company-tax-preview">{taxLine}</div>
                    )}
                  </div>
                </div>
                <div className="company-settings-letterhead-badge">
                  <strong>Sales tax invoice</strong>
                  <span>Original for buyer</span>
                </div>
              </div>
            </section>
          </div>
        </Spin>

        <WelcomeDivisionSettings
          value={settings.welcomePortal}
          onChange={(nextPortal) => handleChange('welcomePortal', nextPortal)}
          disabled={!editable}
        />

        <div className="company-settings-action-bar">
          <Button icon={<UndoOutlined />} disabled={!hasChanges || saving} onClick={handleReset}>
            Discard changes
          </Button>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            loading={saving}
            onClick={handleSave}
            disabled={!editable || !hasChanges}
          >
            Save changes
          </Button>
        </div>
      </ConfigProvider>

      <BrandedSaveModal
        phase={savePhase}
        confirmTitle="Save Company Profile?"
        confirmDescription="The company name, address, logo, NTN and STRN appear on every printed document, PDF, Excel export and WhatsApp message."
        summaryRows={[
          { label: 'Company name', value: settings.companyName || '—' },
          { label: 'NTN', value: settings.ntn || 'Not set' },
          { label: 'STRN', value: settings.strn || 'Not set' },
          { label: 'Logo', value: settings.logoUrl ? 'Custom logo' : 'Default logo' },
        ]}
        confirmText="Confirm & Save"
        savingText="Saving company profile…"
        successTitle="Company Profile Saved"
        successMessage="All documents and exports now use the updated profile."
        errorMessage={saveError}
        onConfirm={() => void performSave()}
        onClose={() => setSavePhase('idle')}
      />
    </div>
  );
};

export default CompanySettings;
