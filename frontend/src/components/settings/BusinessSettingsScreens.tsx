import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Input,
  InputNumber,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Typography,
  theme,
} from 'antd';
import { DeleteOutlined, PlusOutlined, ReloadOutlined, SaveOutlined, UndoOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { usePermission } from '../../hooks/usePermission';
import BrandedSaveModal, { type BrandedSavePhase, serverErrorMessage } from '../shared/BrandedSaveModal';
import {
  BUSINESS_SETTING_DEFAULTS,
  DOCUMENT_NUMBER_TYPES,
  PRINT_FOOTER_TYPES,
  exampleDocumentNumber,
  fetchBusinessSetting,
  saveBusinessSetting,
  type BusinessSettingKey,
  type BusinessSettingsMap,
  type CurrencyEntry,
  type DocumentNumberTypeKey,
  type PaymentTermEntry,
  type TaxRateEntry,
} from '../../utils/businessSettings';
import { useCompanyProfile } from '../../utils/companyProfile';

const { Title, Text, Paragraph } = Typography;

interface SectionProps<K extends BusinessSettingKey> {
  draft: BusinessSettingsMap[K];
  setDraft: (next: BusinessSettingsMap[K]) => void;
  readOnly: boolean;
}

interface FrameProps<K extends BusinessSettingKey> {
  settingKey: K;
  title: string;
  description: string;
  editPermission: string;
  confirmTitle: string;
  summary: (value: BusinessSettingsMap[K]) => Array<{ label: string; value: React.ReactNode }>;
  children: (props: SectionProps<K>) => React.ReactNode;
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

const Note: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token } = theme.useToken();
  return (
    <Paragraph type="secondary" style={{ marginTop: token.margin, marginBottom: 0 }}>
      {children}
    </Paragraph>
  );
};

/**
 * Shared frame for the database-backed Settings sections: loads from the
 * server (with Retry), read-only mode without the edit permission, Save only
 * when something changed, and the branded confirm → saving → success / error
 * flow that shows the server's own message.
 */
function BusinessSettingFrame<K extends BusinessSettingKey>({
  settingKey,
  title,
  description,
  editPermission,
  confirmTitle,
  summary,
  children,
}: FrameProps<K>) {
  const { token } = theme.useToken();
  const { can } = usePermission();
  const canEdit = can(editPermission);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState<BusinessSettingsMap[K] | null>(null);
  const [draft, setDraft] = useState<BusinessSettingsMap[K] | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [phase, setPhase] = useState<BrandedSavePhase>('idle');
  const [saveError, setSaveError] = useState<string | undefined>();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const env = await fetchBusinessSetting(settingKey);
      setSaved(clone(env.value));
      setDraft(clone(env.value));
      setUpdatedAt(env.updatedAt);
    } catch (err) {
      setLoadError(serverErrorMessage(err, 'The settings could not be loaded from the server.'));
    } finally {
      setLoading(false);
    }
  }, [settingKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = useMemo(() => JSON.stringify(saved) !== JSON.stringify(draft), [saved, draft]);

  const doSave = async () => {
    if (!draft) return;
    setPhase('saving');
    try {
      const env = await saveBusinessSetting(settingKey, draft);
      setSaved(clone(env.value));
      setDraft(clone(env.value));
      setUpdatedAt(env.updatedAt);
      setPhase('success');
    } catch (err) {
      setSaveError(serverErrorMessage(err));
      setPhase('error');
    }
  };

  const testId = `business-settings-${settingKey}`;

  if (loading) {
    return (
      <div data-testid={testId} style={{ padding: token.paddingXL, textAlign: 'center' }}>
        <Spin size="large" />
      </div>
    );
  }

  if (loadError || !draft) {
    return (
      <Alert
        data-testid={testId}
        type="error"
        showIcon
        message={`${title} could not be loaded`}
        description={loadError}
        action={
          <Button icon={<ReloadOutlined />} onClick={() => void load()}>
            Retry
          </Button>
        }
      />
    );
  }

  return (
    <div data-testid={testId} style={{ display: 'flex', flexDirection: 'column', gap: token.margin }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: token.margin, flexWrap: 'wrap' }}>
        <div>
          <Title level={4} style={{ margin: 0 }}>
            {title}
          </Title>
          <Text type="secondary">{description}</Text>
        </div>
        {canEdit && (
          <Space>
            <Button icon={<UndoOutlined />} disabled={!dirty} onClick={() => setDraft(clone(saved as BusinessSettingsMap[K]))}>
              Discard Changes
            </Button>
            <Button type="primary" icon={<SaveOutlined />} disabled={!dirty} onClick={() => setPhase('confirm')}>
              Save Changes
            </Button>
          </Space>
        )}
      </div>

      <Alert
        type={canEdit ? 'info' : 'warning'}
        showIcon
        message={
          canEdit
            ? `Saved in the database and used by every user.${updatedAt ? ` Last saved ${dayjs(updatedAt).format('DD MMM YYYY, hh:mm A')}.` : ' Built-in defaults are in use until the first save.'}`
            : 'You can view these settings. Only an Administrator can change them.'
        }
      />

      {children({ draft, setDraft: (next) => setDraft(next), readOnly: !canEdit })}

      <BrandedSaveModal
        phase={phase}
        confirmTitle={confirmTitle}
        confirmDescription="The change applies to every user as soon as it is saved, and is recorded in the activity log."
        summaryRows={summary(draft)}
        successMessage={`${title} saved for all users.`}
        errorMessage={saveError}
        onConfirm={() => void doSave()}
        onClose={() => setPhase('idle')}
      />
    </div>
  );
}

// ── Document Numbering ─────────────────────────────────────────────────────

export const DocumentNumberingSettings: React.FC = () => (
  <BusinessSettingFrame
    settingKey="document_numbering"
    title="Document Numbering"
    description="Prefix, year and number of digits used when new documents are created."
    editPermission="settings.document_numbering.update"
    confirmTitle="Save Document Numbering?"
    summary={(v) =>
      DOCUMENT_NUMBER_TYPES.map((t) => ({ label: t.label, value: exampleDocumentNumber(v.rules[t.key]) }))
    }
  >
    {({ draft, setDraft, readOnly }) => {
      const update = (key: DocumentNumberTypeKey, patch: Partial<(typeof draft.rules)[DocumentNumberTypeKey]>) =>
        setDraft({ rules: { ...draft.rules, [key]: { ...draft.rules[key], ...patch } } });
      return (
        <Card>
          <Table
            rowKey="key"
            pagination={false}
            size="middle"
            dataSource={DOCUMENT_NUMBER_TYPES}
            columns={[
              { title: 'Document', dataIndex: 'label', render: (v: string, r) => (<><Text strong>{v}</Text><br /><Text type="secondary">{r.module}</Text></>) },
              {
                title: 'Prefix',
                width: 150,
                render: (_: unknown, r) => (
                  <Input
                    value={draft.rules[r.key].prefix}
                    maxLength={10}
                    disabled={readOnly}
                    onChange={(e) => update(r.key, { prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                  />
                ),
              },
              {
                title: 'Include Year',
                width: 130,
                render: (_: unknown, r) => (
                  <Switch checked={draft.rules[r.key].includeYear} disabled={readOnly} onChange={(v) => update(r.key, { includeYear: v })} />
                ),
              },
              {
                title: 'Digits',
                width: 110,
                render: (_: unknown, r) => (
                  <InputNumber
                    min={3}
                    max={8}
                    precision={0}
                    value={draft.rules[r.key].padding}
                    disabled={readOnly}
                    onChange={(v) => update(r.key, { padding: Number(v) || 3 })}
                  />
                ),
              },
              {
                title: 'Next Number Format',
                render: (_: unknown, r) => <Tag color="processing">{exampleDocumentNumber(draft.rules[r.key])}</Tag>,
              },
            ]}
          />
          <Note>
            The running number continues from the highest existing number with the same prefix and year. Existing
            documents keep their numbers. Purchase orders always use PO-&lt;Division&gt;-YYYY-XXXX, so the prefix
            "PO" is reserved for them (except the historical production order format PO-000001).
          </Note>
        </Card>
      );
    }}
  </BusinessSettingFrame>
);

// ── Tax & Currency ─────────────────────────────────────────────────────────

export const TaxCurrencySettings: React.FC = () => {
  const profile = useCompanyProfile();
  return (
    <BusinessSettingFrame
      settingKey="tax_currency"
      title="Tax & Currency"
      description="Default tax rates for new sales and purchase documents, the tax rate list and exchange rates."
      editPermission="settings.tax.update"
      confirmTitle="Save Tax & Currency?"
      summary={(v) => [
        { label: 'Default sales tax', value: `${v.defaultSalesTaxRate}%` },
        { label: 'Default purchase tax', value: `${v.defaultPurchaseTaxRate}%` },
        { label: 'Tax rates', value: v.taxRates.length },
        { label: 'Currencies', value: v.currencies.length },
      ]}
    >
      {({ draft, setDraft, readOnly }) => {
        const setRate = (i: number, patch: Partial<TaxRateEntry>) =>
          setDraft({ ...draft, taxRates: draft.taxRates.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
        const setCurrency = (i: number, patch: Partial<CurrencyEntry>) =>
          setDraft({ ...draft, currencies: draft.currencies.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
        return (
          <>
            <Card title="Default Rates">
              <Space size="large" wrap>
                <div>
                  <Text type="secondary">Default sales tax (%)</Text>
                  <br />
                  <InputNumber min={0} max={100} step={0.5} value={draft.defaultSalesTaxRate} disabled={readOnly}
                    onChange={(v) => setDraft({ ...draft, defaultSalesTaxRate: Number(v) || 0 })} />
                </div>
                <div>
                  <Text type="secondary">Default purchase tax (%)</Text>
                  <br />
                  <InputNumber min={0} max={100} step={0.5} value={draft.defaultPurchaseTaxRate} disabled={readOnly}
                    onChange={(v) => setDraft({ ...draft, defaultPurchaseTaxRate: Number(v) || 0 })} />
                </div>
                <div>
                  <Text type="secondary">Base currency</Text>
                  <br />
                  <Tag>{profile.baseCurrency}</Tag>
                  <Text type="secondary"> (set in Profile &amp; Branding)</Text>
                </div>
              </Space>
            </Card>

            <Card
              title="Tax Rates"
              extra={!readOnly && (
                <Button icon={<PlusOutlined />} onClick={() => setDraft({ ...draft, taxRates: [...draft.taxRates, { code: '', name: '', rate: 0, appliesTo: 'both' }] })}>
                  Add Tax Rate
                </Button>
              )}
            >
              <Table
                rowKey={(_, i) => String(i)}
                pagination={false}
                size="small"
                dataSource={draft.taxRates}
                locale={{ emptyText: 'No tax rates defined.' }}
                columns={[
                  { title: 'Code', width: 140, render: (_: unknown, r, i) => <Input value={r.code} maxLength={20} disabled={readOnly} onChange={(e) => setRate(i, { code: e.target.value.toUpperCase() })} /> },
                  { title: 'Name', render: (_: unknown, r, i) => <Input value={r.name} maxLength={80} disabled={readOnly} onChange={(e) => setRate(i, { name: e.target.value })} /> },
                  { title: 'Rate (%)', width: 120, render: (_: unknown, r, i) => <InputNumber min={0} max={100} step={0.5} value={r.rate} disabled={readOnly} onChange={(v) => setRate(i, { rate: Number(v) || 0 })} /> },
                  {
                    title: 'Applies To',
                    width: 150,
                    render: (_: unknown, r, i) => (
                      <Select value={r.appliesTo} disabled={readOnly} style={{ width: '100%' }} onChange={(v) => setRate(i, { appliesTo: v })}
                        options={[{ value: 'both', label: 'Sales & Purchase' }, { value: 'sales', label: 'Sales' }, { value: 'purchase', label: 'Purchase' }]} />
                    ),
                  },
                  ...(readOnly ? [] : [{
                    title: '',
                    width: 56,
                    render: (_: unknown, __: TaxRateEntry, i: number) => (
                      <Button danger type="text" icon={<DeleteOutlined />} aria-label="Remove tax rate"
                        onClick={() => setDraft({ ...draft, taxRates: draft.taxRates.filter((_r, j) => j !== i) })} />
                    ),
                  }]),
                ]}
              />
            </Card>

            <Card
              title="Exchange Rates"
              extra={!readOnly && (
                <Button icon={<PlusOutlined />} onClick={() => setDraft({ ...draft, currencies: [...draft.currencies, { code: '', name: '', rateToBase: 1 }] })}>
                  Add Currency
                </Button>
              )}
            >
              <Table
                rowKey={(_, i) => String(i)}
                pagination={false}
                size="small"
                dataSource={draft.currencies}
                locale={{ emptyText: `Only ${profile.baseCurrency} is used. Add a currency to record its exchange rate.` }}
                columns={[
                  { title: 'Code', width: 120, render: (_: unknown, r, i) => <Input value={r.code} maxLength={3} placeholder="USD" disabled={readOnly} onChange={(e) => setCurrency(i, { code: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') })} /> },
                  { title: 'Name', render: (_: unknown, r, i) => <Input value={r.name} maxLength={60} placeholder="US Dollar" disabled={readOnly} onChange={(e) => setCurrency(i, { name: e.target.value })} /> },
                  {
                    title: `1 unit = ? ${profile.baseCurrency}`,
                    width: 180,
                    render: (_: unknown, r, i) => <InputNumber min={0.000001} step={0.01} value={r.rateToBase} disabled={readOnly} style={{ width: '100%' }} onChange={(v) => setCurrency(i, { rateToBase: Number(v) || 0 })} />,
                  },
                  ...(readOnly ? [] : [{
                    title: '',
                    width: 56,
                    render: (_: unknown, __: CurrencyEntry, i: number) => (
                      <Button danger type="text" icon={<DeleteOutlined />} aria-label="Remove currency"
                        onClick={() => setDraft({ ...draft, currencies: draft.currencies.filter((_c, j) => j !== i) })} />
                    ),
                  }]),
                ]}
              />
            </Card>
          </>
        );
      }}
    </BusinessSettingFrame>
  );
};

// ── Payment Terms ──────────────────────────────────────────────────────────

export const PaymentTermsSettings: React.FC = () => (
  <BusinessSettingFrame
    settingKey="payment_terms"
    title="Payment Terms"
    description="The payment terms offered on customers, suppliers, sales invoices and quotations."
    editPermission="settings.payment_terms.update"
    confirmTitle="Save Payment Terms?"
    summary={(v) => [
      { label: 'Payment terms', value: v.terms.length },
      { label: 'Default for customers', value: v.defaultCustomerTerm },
      { label: 'Default for suppliers', value: v.defaultSupplierTerm },
    ]}
  >
    {({ draft, setDraft, readOnly }) => {
      const setTerm = (i: number, patch: Partial<PaymentTermEntry>) => {
        const old = draft.terms[i].name;
        const terms = draft.terms.map((t, j) => (j === i ? { ...t, ...patch } : t));
        const rename = (v: string) => (patch.name !== undefined && v === old ? patch.name : v);
        setDraft({ ...draft, terms, defaultCustomerTerm: rename(draft.defaultCustomerTerm), defaultSupplierTerm: rename(draft.defaultSupplierTerm) });
      };
      const names = draft.terms.map((t) => t.name).filter(Boolean);
      return (
        <>
          <Card title="Defaults for New Records">
            <Space size="large" wrap>
              <div style={{ minWidth: 240 }}>
                <Text type="secondary">New customers</Text>
                <Select style={{ width: '100%' }} value={draft.defaultCustomerTerm} disabled={readOnly}
                  options={names.map((n) => ({ value: n, label: n }))} onChange={(v) => setDraft({ ...draft, defaultCustomerTerm: v })} />
              </div>
              <div style={{ minWidth: 240 }}>
                <Text type="secondary">New suppliers</Text>
                <Select style={{ width: '100%' }} value={draft.defaultSupplierTerm} disabled={readOnly}
                  options={names.map((n) => ({ value: n, label: n }))} onChange={(v) => setDraft({ ...draft, defaultSupplierTerm: v })} />
              </div>
            </Space>
          </Card>
          <Card
            title="Payment Terms"
            extra={!readOnly && (
              <Button icon={<PlusOutlined />} onClick={() => setDraft({ ...draft, terms: [...draft.terms, { name: '', days: 0, advancePercent: 0 }] })}>
                Add Payment Term
              </Button>
            )}
          >
            <Table
              rowKey={(_, i) => String(i)}
              pagination={false}
              size="small"
              dataSource={draft.terms}
              columns={[
                { title: 'Name', render: (_: unknown, r, i) => <Input value={r.name} maxLength={60} disabled={readOnly} onChange={(e) => setTerm(i, { name: e.target.value })} /> },
                { title: 'Credit Days', width: 140, render: (_: unknown, r, i) => <InputNumber min={0} max={365} precision={0} value={r.days} disabled={readOnly} onChange={(v) => setTerm(i, { days: Number(v) || 0 })} /> },
                { title: 'Advance (%)', width: 140, render: (_: unknown, r, i) => <InputNumber min={0} max={100} value={r.advancePercent} disabled={readOnly} onChange={(v) => setTerm(i, { advancePercent: Number(v) || 0 })} /> },
                ...(readOnly ? [] : [{
                  title: '',
                  width: 56,
                  render: (_: unknown, r: PaymentTermEntry, i: number) => (
                    <Button danger type="text" icon={<DeleteOutlined />} aria-label="Remove payment term"
                      disabled={draft.terms.length <= 1 || r.name === draft.defaultCustomerTerm || r.name === draft.defaultSupplierTerm}
                      onClick={() => setDraft({ ...draft, terms: draft.terms.filter((_t, j) => j !== i) })} />
                  ),
                }]),
              ]}
            />
            <Note>
              Existing customers, suppliers and documents keep the term they were saved with. A default term cannot
              be removed until another default is chosen.
            </Note>
          </Card>
        </>
      );
    }}
  </BusinessSettingFrame>
);

// ── Print & PDF Templates ──────────────────────────────────────────────────

export const PrintTemplateSettings: React.FC = () => (
  <BusinessSettingFrame
    settingKey="print_templates"
    title="Print & PDF Templates"
    description="What printed documents show: the company logo, NTN / STRN, footer notes and quotation terms."
    editPermission="settings.print_templates.update"
    confirmTitle="Save Print Templates?"
    summary={(v) => [
      { label: 'Show logo', value: v.showLogo ? 'Yes' : 'No' },
      { label: 'Show NTN / STRN', value: v.showTaxNumbers ? 'Yes' : 'No' },
      { label: 'Footers set', value: PRINT_FOOTER_TYPES.filter((f) => v.footers[f.key]).length },
    ]}
  >
    {({ draft, setDraft, readOnly }) => (
      <>
        <Card title="Document Header">
          <Space direction="vertical">
            <Space>
              <Switch checked={draft.showLogo} disabled={readOnly} onChange={(v) => setDraft({ ...draft, showLogo: v })} />
              <Text>Show the company logo on printed documents</Text>
            </Space>
            <Space>
              <Switch checked={draft.showTaxNumbers} disabled={readOnly} onChange={(v) => setDraft({ ...draft, showTaxNumbers: v })} />
              <Text>Show NTN and STRN under the company name</Text>
            </Space>
          </Space>
        </Card>
        <Card
          title="Footer Notes"
          extra={!readOnly && (
            <Button onClick={() => setDraft({ ...draft, footers: { ...BUSINESS_SETTING_DEFAULTS.print_templates.footers } })}>
              Restore Default Footers
            </Button>
          )}
        >
          <Space direction="vertical" style={{ width: '100%' }} size="middle">
            {PRINT_FOOTER_TYPES.map((f) => (
              <div key={f.key}>
                <Text strong>{f.label}</Text>
                <Input.TextArea
                  value={draft.footers[f.key]}
                  maxLength={500}
                  showCount
                  autoSize={{ minRows: 2, maxRows: 4 }}
                  placeholder="No footer note"
                  disabled={readOnly}
                  onChange={(e) => setDraft({ ...draft, footers: { ...draft.footers, [f.key]: e.target.value } })}
                />
              </div>
            ))}
          </Space>
        </Card>
        <Card title="Quotation Terms & Conditions">
          <Input.TextArea
            value={draft.quotationTerms}
            maxLength={2000}
            showCount
            autoSize={{ minRows: 4, maxRows: 10 }}
            placeholder="Printed under every sales quotation, e.g. validity, delivery and payment conditions."
            disabled={readOnly}
            onChange={(e) => setDraft({ ...draft, quotationTerms: e.target.value })}
          />
        </Card>
      </>
    )}
  </BusinessSettingFrame>
);

// ── Inventory & Store Options ──────────────────────────────────────────────

export const InventoryStoreSettings: React.FC = () => (
  <BusinessSettingFrame
    settingKey="inventory_store"
    title="Inventory & Store Options"
    description="Company-wide stock rules applied by the Store and Inventory modules."
    editPermission="settings.inventory.update"
    confirmTitle="Save Inventory & Store Options?"
    summary={(v) => [
      { label: 'Negative stock', value: v.allowNegativeStock ? 'Allowed' : 'Blocked' },
      { label: 'Low-stock buffer', value: `${v.lowStockBufferPercent}% above minimum` },
    ]}
  >
    {({ draft, setDraft, readOnly }) => (
      <>
        <Card title="Negative Stock">
          <Space align="start">
            <Switch checked={draft.allowNegativeStock} disabled={readOnly} onChange={(v) => setDraft({ ...draft, allowNegativeStock: v })} />
            <div>
              <Text strong>Allow stock to go below zero</Text>
              <Note>
                When off, an issue, dispatch or adjustment that would take an item below zero is refused. An inventory
                policy set for a specific item and warehouse still overrides this company default.
              </Note>
            </div>
          </Space>
        </Card>
        <Card title="Low-Stock Alerts">
          <Space direction="vertical">
            <Text>Flag an item as low stock when its balance is within this percentage above its minimum stock level:</Text>
            <InputNumber
              min={0}
              max={500}
              addonAfter="%"
              value={draft.lowStockBufferPercent}
              disabled={readOnly}
              onChange={(v) => setDraft({ ...draft, lowStockBufferPercent: Number(v) || 0 })}
            />
            <Note>
              0% flags items at or below their minimum stock (the previous behaviour). Used by the dashboard low-stock
              count and the Store replenishment queue.
            </Note>
          </Space>
        </Card>
      </>
    )}
  </BusinessSettingFrame>
);

// ── Edit Lock & Approval Rules ─────────────────────────────────────────────

export const EditLockSettings: React.FC = () => (
  <BusinessSettingFrame
    settingKey="edit_lock"
    title="Edit Lock & Approval Rules"
    description="Protect posted documents and closed accounting periods from later changes."
    editPermission="settings.edit_lock.update"
    confirmTitle="Save Edit Lock Rules?"
    summary={(v) => [
      { label: 'Closed period up to', value: v.periodLockDate ? dayjs(v.periodLockDate).format('DD MMM YYYY') : 'Not set' },
      { label: 'Administrator edit window', value: v.adminEditWindowDays ? `${v.adminEditWindowDays} days` : 'No limit' },
    ]}
  >
    {({ draft, setDraft, readOnly }) => (
      <>
        <Card title="Closed Period">
          <Space direction="vertical">
            <Text>Sales invoices and purchase orders dated on or before this day cannot be edited or cancelled by anyone:</Text>
            <Space>
              <Input
                type="date"
                style={{ width: 200 }}
                value={draft.periodLockDate || ''}
                max={dayjs().format('YYYY-MM-DD')}
                disabled={readOnly}
                onChange={(e) => setDraft({ ...draft, periodLockDate: e.target.value || null })}
              />
              {!readOnly && draft.periodLockDate && (
                <Button onClick={() => setDraft({ ...draft, periodLockDate: null })}>Clear</Button>
              )}
            </Space>
            <Note>Leave empty when no period is closed.</Note>
          </Space>
        </Card>
        <Card title="Administrator Edit Window">
          <Space direction="vertical">
            <Text>Administrators may change or cancel posted documents only within this many days of the document date:</Text>
            <InputNumber
              min={0}
              max={3650}
              precision={0}
              addonAfter="days"
              value={draft.adminEditWindowDays}
              disabled={readOnly}
              onChange={(v) => setDraft({ ...draft, adminEditWindowDays: Number(v) || 0 })}
            />
            <Note>0 means no limit. Draft and pending documents are not affected by the window.</Note>
          </Space>
        </Card>
      </>
    )}
  </BusinessSettingFrame>
);

// ── Security & Session Policy ──────────────────────────────────────────────

export const SecuritySessionSettings: React.FC = () => (
  <BusinessSettingFrame
    settingKey="security_session"
    title="Security & Session Policy"
    description="Sign users out automatically when a signed-in screen is left unattended."
    editPermission="settings.security.update"
    confirmTitle="Save Security Policy?"
    summary={(v) => [
      { label: 'Idle sign-out', value: v.idleTimeoutMinutes ? `${v.idleTimeoutMinutes} minutes` : 'Off' },
      { label: 'Warning before sign-out', value: `${v.warningSeconds} seconds` },
    ]}
  >
    {({ draft, setDraft, readOnly }) => (
      <Card title="Idle Sign-Out">
        <Space size="large" wrap align="start">
          <div>
            <Text type="secondary">Sign out after inactivity (minutes)</Text>
            <br />
            <InputNumber
              min={0}
              max={720}
              precision={0}
              value={draft.idleTimeoutMinutes}
              disabled={readOnly}
              onChange={(v) => setDraft({ ...draft, idleTimeoutMinutes: Number(v) || 0 })}
            />
          </div>
          <div>
            <Text type="secondary">Warning shown before sign-out (seconds)</Text>
            <br />
            <InputNumber
              min={15}
              max={300}
              precision={0}
              value={draft.warningSeconds}
              disabled={readOnly}
              onChange={(v) => setDraft({ ...draft, warningSeconds: Number(v) || 60 })}
            />
          </div>
        </Space>
        <Note>
          0 turns automatic sign-out off. Otherwise use at least 5 minutes. Users see a countdown and can stay signed
          in; any mouse, keyboard or touch activity resets the timer in every open tab.
        </Note>
      </Card>
    )}
  </BusinessSettingFrame>
);
