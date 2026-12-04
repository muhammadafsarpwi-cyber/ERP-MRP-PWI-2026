import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Input,
  Select,
  Button,
  Tag,
  Tooltip,
  message,
  Space,
  Spin,
  Alert,
  theme,
} from 'antd';
import {
  BankOutlined,
  MailOutlined,
  PhoneOutlined,
  FileProtectOutlined,
  EnvironmentOutlined,
  DollarOutlined,
  DollarCircleOutlined,
  GlobalOutlined,
  CalendarOutlined,
  UploadOutlined,
  CloudUploadOutlined,
  InfoCircleOutlined,
  DeleteOutlined,
  SaveOutlined,
  UndoOutlined,
  CrownOutlined,
  PictureOutlined,
  CheckCircleOutlined,
} from '@ant-design/icons';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import {
  DEFAULT_WELCOME_PORTAL_CONFIG,
  WelcomePortalConfig,
  normalizeWelcomePortalConfig,
} from '../../config/companyWelcomeConfig';
import { useCompanyWelcomeStore } from '../../store/companyWelcomeStore';
import WelcomeDivisionSettings from './WelcomeDivisionSettings';
import BrandedSaveModal, { type BrandedSavePhase, serverErrorMessage } from '../shared/BrandedSaveModal';
import {
  COMPANY_LOGO_ACCEPT,
  COMPANY_LOGO_MAX_BYTES,
  applyCompanyProfile,
  fetchCompanyProfile,
  getDefaultLogoUrl,
  type CompanyProfile,
} from '../../utils/companyProfile';
import './companySettings.css';

const { TextArea } = Input;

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

  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [settings, setSettings] = useState<CompanySettingsData>(EMPTY_SETTINGS);
  const [initialSettings, setInitialSettings] = useState<CompanySettingsData>(EMPTY_SETTINGS);
  const [savePhase, setSavePhase] = useState<BrandedSavePhase>('idle');
  const [saveError, setSaveError] = useState<string | undefined>();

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
    if (!canEdit && key !== 'welcomePortal') return;
    setSettings((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'currency') next.currencySymbol = symbolFor(value);
      return next;
    });
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (fileInputRef.current) fileInputRef.current.value = '';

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
        message.info('Logo ready. Click Save Changes to apply it to all documents.');
      };
      img.onerror = () => message.error('This image could not be read. Please choose another file.');
      img.src = result;
    };
    reader.readAsDataURL(file);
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


  return (
    <div
      className="company-settings-container"
      data-testid="company-settings"
      data-settings-section="company"
    >
      {loadError && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: token.margin }}
          message="Company profile could not be loaded"
          description={loadError}
          action={<Button size="small" onClick={() => void loadData()}>Retry</Button>}
        />
      )}
      {!loadError && !canEdit && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: token.margin }}
          message="Read-only"
          description="Only an Administrator can change the company name, logo, NTN or STRN."
        />
      )}
      <Spin spinning={loading} tip="Loading company profile…">
      {/* ── 3-Column Grid Layout Matching Reference Design ── */}
      <div className="company-settings-grid-layout">
        {/* ── Column 1: Business Identity ── */}
        <div className="company-settings-column-card">
          <div className="company-settings-card-header">
            <h3 className="company-settings-section-title">Business identity</h3>
          </div>

          <div className="company-settings-form-body">
            <div className="company-settings-input-group">
              <label className="company-settings-field-label">Company Name</label>
              <Input
                value={settings.companyName}
                onChange={(e) => handleChange('companyName', e.target.value)}
                placeholder="Company Name"
                disabled={!canEdit}
                className="company-settings-glowing-input"
              />
            </div>

            <div className="company-settings-input-group">
              <label className="company-settings-field-label">NTN (National Tax Number)</label>
              <Input
                value={settings.ntn}
                onChange={(e) => handleChange('ntn', e.target.value)}
                placeholder="e.g. 1234567-8"
                maxLength={30}
                disabled={!canEdit}
                className="company-settings-glowing-input"
                data-testid="company-ntn"
              />
            </div>

            <div className="company-settings-input-group">
              <label className="company-settings-field-label">STRN (Sales Tax Registration Number)</label>
              <Input
                value={settings.strn}
                onChange={(e) => handleChange('strn', e.target.value)}
                placeholder="e.g. 32-77-8761-234-56"
                maxLength={30}
                disabled={!canEdit}
                className="company-settings-glowing-input"
                data-testid="company-strn"
              />
            </div>

            <div className="company-settings-input-group">
              <label className="company-settings-field-label">Address</label>
              <Input
                value={settings.address}
                onChange={(e) => handleChange('address', e.target.value)}
                placeholder="Registered address"
                disabled={!canEdit}
                className="company-settings-glowing-input"
              />
            </div>

            <div className="company-settings-input-group">
              <label className="company-settings-field-label">Email</label>
              <Input
                type="email"
                value={settings.billingEmail}
                onChange={(e) => handleChange('billingEmail', e.target.value)}
                placeholder="Email"
                disabled={!canEdit}
                className="company-settings-glowing-input"
              />
            </div>

            <div className="company-settings-input-group">
              <label className="company-settings-field-label">Phone</label>
              <Input
                value={settings.phone}
                onChange={(e) => handleChange('phone', e.target.value)}
                placeholder="Phone"
                disabled={!canEdit}
                className="company-settings-glowing-input"
              />
            </div>
          </div>
        </div>

        {/* ── Column 2: Currency & Localization + Logo ── */}
        <div className="company-settings-column-card">
          <div className="company-settings-card-header">
            <h3 className="company-settings-section-title">Currency & Localization</h3>
          </div>

          <div className="company-settings-form-body">
            <div className="company-settings-input-group">
              <label className="company-settings-field-label">Currency</label>
              <Select
                value={settings.currency}
                onChange={(val) => handleChange('currency', val)}
                options={CURRENCY_OPTIONS}
                disabled={!canEdit}
                className="company-settings-dark-select"
                style={{ width: '100%' }}
              />
            </div>

            <div className="company-settings-input-group">
              <label className="company-settings-field-label">Time Zone</label>
              <Select
                value={settings.timezone}
                onChange={(val) => handleChange('timezone', val)}
                options={TIMEZONE_OPTIONS}
                disabled={!canEdit}
                className="company-settings-dark-select"
                style={{ width: '100%' }}
              />
            </div>

            <div className="company-settings-card-header" style={{ marginTop: 12 }}>
              <h3 className="company-settings-section-title">Logo & preview</h3>
              <label className="company-settings-field-label" style={{ marginTop: 4 }}>Logo Upload</label>
            </div>

            <div className="company-settings-logo-dropzone">
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleLogoUpload}
                accept={COMPANY_LOGO_ACCEPT}
                style={{ display: 'none' }}
              />

              <div className="company-settings-dropzone-left">
                <div className="company-settings-dropzone-label">
                  <span className="company-settings-plus-icon">+</span> Drag & drop zone
                </div>
                <Button
                  type="primary"
                  className="company-settings-upload-btn"
                  disabled={!canEdit}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Upload New Logo
                </Button>
              </div>

              <div className="company-settings-preview-card">
                <div className="company-settings-preview-thumb">
                  <img src={settings.logoUrl || getDefaultLogoUrl()} alt="Logo preview" />
                </div>
                <span className="company-settings-thumb-caption">
                  {settings.logoUrl ? 'Custom logo' : 'Default logo'}
                </span>
              </div>
            </div>

            {settings.logoUrl && canEdit && (
              <Button
                danger
                icon={<DeleteOutlined />}
                size="small"
                onClick={handleRemoveLogo}
                style={{ alignSelf: 'flex-start', marginTop: 8 }}
              >
                Remove Logo
              </Button>
            )}
          </div>
        </div>

        {/* ── Column 3: Live Invoice Header Preview ── */}
        <div className="company-settings-column-card company-settings-preview-column">
          <div className="company-settings-card-header">
            <h3 className="company-settings-section-title">Live Invoice Header Preview</h3>
            <p className="company-settings-section-desc">
              Live preview of your invoice header.
            </p>
          </div>

          <div className="company-settings-invoice-card-modern">
            <div className="company-settings-inv-head-row">
              <div>
                <div className="company-settings-inv-title">INVOICE</div>
                <div className="company-settings-inv-subtitle">Header</div>
              </div>
              <div className="company-settings-inv-logo-box">
                <img src={settings.logoUrl || getDefaultLogoUrl()} alt="Company logo" />
              </div>
            </div>

            <div className="company-settings-inv-divider" />

            <div className="company-settings-inv-body">
              <div className="company-settings-inv-company">
                {settings.companyName || 'Company name'}
              </div>
              <div className="company-settings-inv-meta-label">Company Name</div>
              <div className="company-settings-inv-address">
                {settings.address || 'Address not set'}
              </div>
              {settings.billingEmail && (
                <div className="company-settings-inv-contact">{settings.billingEmail}</div>
              )}
              {settings.phone && <div className="company-settings-inv-contact">Phone: {settings.phone}</div>}
              {(settings.ntn || settings.strn) && (
                <div className="company-settings-inv-contact" data-testid="company-tax-preview">
                  {[settings.ntn && `NTN: ${settings.ntn}`, settings.strn && `STRN: ${settings.strn}`].filter(Boolean).join('  |  ')}
                </div>
              )}

              <div className="company-settings-inv-footer-row">
                <span>Invoice Date</span>
                <span>Invoice Number</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      </Spin>

      {/* ── Centralized Welcome Screen & Division Lifecycles Configuration ── */}
      <WelcomeDivisionSettings
        value={settings.welcomePortal}
        onChange={(nextPortal) => handleChange('welcomePortal', nextPortal)}
      />

      {/* ── Footer Action Bar ── */}
      <div className="company-settings-action-bar">
        <Button
          icon={<UndoOutlined />}
          size="large"
          disabled={!hasChanges || saving}
          onClick={handleReset}
          className="company-settings-discard-btn"
        >
          Discard Changes
        </Button>
        <Button
          type="primary"
          icon={<SaveOutlined />}
          size="large"
          loading={saving}
          onClick={handleSave}
          disabled={!canEdit || loading || !!loadError || !hasChanges}
          className="company-settings-save-btn"
        >
          Save Changes
        </Button>
      </div>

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
