import React, { useEffect, useState } from 'react';
import { AutoComplete, Button, Collapse, ConfigProvider, Form, Input, InputNumber, Rate, Select, Switch, theme } from 'antd';
import type { FormInstance } from 'antd';
import { EditOutlined, UndoOutlined } from '@ant-design/icons';
import apiService from '../../services/api';
import { getPaymentTermOptions } from '../../utils/businessSettings';
import './EngineeringSheetForm.css';

interface DivisionOption { id: string; code?: string; name: string }

export const SUPPLIER_FORM_ID = 'supplier-sheet';

const PROVINCES = ['Punjab', 'Sindh', 'Khyber Pakhtunkhwa', 'Balochistan', 'Islamabad',
  'Gilgit-Baltistan', 'Azad Jammu & Kashmir'];

const DIVISION_PREFIXES: [RegExp, string][] = [
  [/\bSPI\b|spoke/i, 'SPD'],
  [/\bCCD\b|control cable/i, 'CCD'],
  [/\bWRD\b|wire rod/i, 'WRD'],
  [/\bOCD\b|outer casing/i, 'OCD'],
];

const divisionSuffix = (division: DivisionOption) => division.code?.match(/^DIV-\d+-([A-Z0-9]+)$/i)?.[1].toUpperCase();

function supplierDivisionPrefix(division?: DivisionOption): string {
  if (!division) return '';
  const label = [division.code, division.name].filter(Boolean).join(' ');
  return DIVISION_PREFIXES.find(([pattern]) => pattern.test(label))?.[1] || divisionSuffix(division) || 'SUP';
}

/** Division implied by a saved code. Accepts older SPI- codes. General SUP- codes name no division. */
export function divisionIdFromSupplierCode(code: string | undefined, divisions: DivisionOption[]): string | undefined {
  const prefix = code?.toUpperCase().split('-')[0];
  if (!prefix || prefix === 'SUP') return undefined;
  return divisions.find(d => supplierDivisionPrefix(d) === prefix || divisionSuffix(d) === prefix)?.id;
}

/** "SYED MUHAMMAD SALEEM" + Spoke Division -> "SPD-SMS". Empty until both parts are known. */
export function supplierCodeStem(name?: string, division?: DivisionOption): string {
  const prefix = supplierDivisionPrefix(division);
  const all = (name || '').toUpperCase().replace(/[^A-Z0-9\s&-]/g, '').split(/[\s&-]+/).filter(Boolean);
  // Legal suffixes do not identify the supplier.
  const words = all.filter(word => !['PVT', 'PRIVATE', 'LTD', 'LIMITED', 'CO', 'AND', 'THE'].includes(word));
  const source = words.length ? words : all;
  const initials = source.length === 1 ? source[0].slice(0, 3) : source.slice(0, 3).map(word => word[0]).join('');
  return prefix && initials ? prefix + '-' + initials : '';
}

/** Next free number for the stem. Includes inactive suppliers, whose codes stay reserved. */
export async function nextSupplierCode(stem: string, signal?: AbortSignal): Promise<string> {
  const { data } = await apiService.get<{ data: { supplierCode?: string }[] }>('/procurement/suppliers',
    { search: stem + '-', limit: 200, sortField: 'supplierCode', sortOrder: 'DESC' }, { signal, silent: true });
  const used = (data || []).map(({ supplierCode = '' }) => supplierCode.toUpperCase())
    .filter(code => code.startsWith(stem + '-') && /^\d+$/.test(code.slice(stem.length + 1)))
    .map(code => Number(code.slice(stem.length + 1)));
  return stem + '-' + String(Math.max(0, ...used) + 1).padStart(4, '0');
}

export function SupplierSheetTitle({ form, editing }: { form: FormInstance; editing: boolean }) {
  const { token } = theme.useToken();
  const name = Form.useWatch('name', form);
  return <div className="sheet-title" style={{ fontVariantNumeric: 'tabular-nums', lineHeight: 1.3 }}>
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.1em', color: token.colorTextSecondary }}>
      SUPPLIER MASTER · {editing ? 'EDIT' : 'NEW'}
    </div>
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorText }}>{name || 'Supplier'}</div>
  </div>;
}

interface Props {
  form: FormInstance;
  divisions: DivisionOption[];
  /** Saved code of the supplier being edited. Undefined for a new supplier. */
  savedCode?: string;
  editing: boolean;
  codeUnlocked: boolean;
  onCodeUnlockedChange: (unlocked: boolean) => void;
  onSubmit: () => void;
}

export function SupplierSheetForm({ form, divisions, savedCode, editing, codeUnlocked, onCodeUnlockedChange, onSubmit }: Props) {
  const { token } = theme.useToken();
  const name = Form.useWatch('name', form);
  const divisionId = Form.useWatch('divisionId', form);
  const stem = supplierCodeStem(name, divisions.find(d => d.id === divisionId));
  const automatic = !editing && !codeUnlocked;
  const [lookup, setLookup] = useState<'idle' | 'loading' | 'failed'>('idle');

  // The stem changes far less often than the name, so most keystrokes send no request.
  useEffect(() => {
    if (!automatic) return;
    form.setFieldValue('supplierCode', undefined);
    if (!stem) { setLookup('idle'); return; }
    setLookup('loading');
    const controller = new AbortController();
    const timer = setTimeout(() => {
      nextSupplierCode(stem, controller.signal).then(code => {
        if (controller.signal.aborted) return;
        form.setFieldValue('supplierCode', code);
        setLookup('idle');
      }).catch(() => { if (!controller.signal.aborted) setLookup('failed'); });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [automatic, stem, form]);

  const toggleCode = () => {
    if (codeUnlocked && editing) form.setFieldValue('supplierCode', savedCode);
    onCodeUnlockedChange(!codeUnlocked);
  };
  const variables = {
    '--sheet-border': token.colorBorderSecondary, '--sheet-muted': token.colorTextSecondary,
    '--sheet-text': token.colorText, '--sheet-paper': token.colorBgContainer,
    '--sheet-focus': token.colorWarning, '--sheet-gold': token.colorWarningBorder,
    '--sheet-warm': token.colorWarningBg, '--sheet-accent': token.colorPrimary,
    '--sheet-solid': token.colorTextLightSolid, '--sheet-tint': token.colorFillAlter,
  } as React.CSSProperties;
  const wide = { gridColumn: '1 / -1' };
  // The sheet stylesheet covers single-line inputs. Multi-line inputs take the same warm focus here.
  const warmFocus = { activeBorderColor: token.colorWarning, activeShadow: '0 0 0 3px ' + token.colorWarningBg };

  return <ConfigProvider theme={{ token: { controlHeight: 42, borderRadius: 8 }, components: { Input: warmFocus } }}>
    <Form form={form} id={SUPPLIER_FORM_ID} name={SUPPLIER_FORM_ID} layout="vertical" className="engineering-sheet"
      style={variables} onFinish={onSubmit}>
      <div className="sheet-section">
        <h3>Supplier identity</h3>
        <Form.Item name="isActive" label="Status" valuePropName="checked">
          <Switch checkedChildren="Active" unCheckedChildren="Inactive" />
        </Form.Item>
      </div>
      <div className="sheet-fields">
        <Form.Item name="name" label="Supplier name" style={wide}
          rules={[{ required: true, whitespace: true, message: 'Enter the supplier name.' }]}>
          <Input maxLength={255} placeholder="e.g. Syed Muhammad Saleem" style={{ fontWeight: 600 }} />
        </Form.Item>
        <Form.Item name="divisionId" label="Division" rules={[{ required: !editing, message: 'Select a division.' }]}>
          <Select showSearch optionFilterProp="label" placeholder="Select a division" options={divisions.map(d => ({
            value: d.id, label: [d.code, d.name].filter(Boolean).join(' · '),
          }))} />
        </Form.Item>
        <Form.Item label="Supplier code" htmlFor={SUPPLIER_FORM_ID + '_supplierCode'}
          extra={automatic && lookup === 'failed' ? 'Could not check existing codes. The code will be checked again when you save.' : undefined}>
          <div style={{ display: 'flex', gap: 8 }}>
            <Form.Item name="supplierCode" noStyle
              rules={codeUnlocked ? [{ required: true, whitespace: true, message: 'Enter a supplier code.' }] : undefined}>
              <Input readOnly={!codeUnlocked} maxLength={50} style={{ flex: 1, minWidth: 0, fontWeight: 700,
                background: codeUnlocked ? undefined : token.colorFillAlter }}
                placeholder={automatic && lookup === 'loading' ? 'Generating code' : 'Enter a name and division'} />
            </Form.Item>
            <Button type="text" icon={codeUnlocked ? <UndoOutlined /> : <EditOutlined />} onClick={toggleCode}
              style={{ color: token.colorTextSecondary }}>
              {!codeUnlocked ? 'Edit Code' : editing ? 'Keep Saved Code' : 'Use Auto Code'}
            </Button>
          </div>
        </Form.Item>
        <Form.Item name="contactPerson" label="Contact person"><Input maxLength={255} placeholder="Who to ask for" /></Form.Item>
        <Form.Item name="shortName" label="Short name / Alias"><Input maxLength={100} placeholder="e.g. Saleem Traders" /></Form.Item>
        <Form.Item name="phone" label="Phone"><Input maxLength={50} placeholder="e.g. 0300 1234567" /></Form.Item>
        <Form.Item name="email" label="Email" rules={[{ type: 'email', message: 'Enter a valid email address.' }]}>
          <Input placeholder="e.g. accounts@supplier.com" />
        </Form.Item>
      </div>

      <h3>Tax &amp; location</h3>
      <div className="sheet-fields">
        <Form.Item name="state" label="Province / Region">
          <Select allowClear showSearch placeholder="Select a province or region"
            options={PROVINCES.map(value => ({ value, label: value }))} />
        </Form.Item>
        <Form.Item name="taxNumber" label="NTN / STRN number"><Input maxLength={100} placeholder="e.g. 1234567-8" /></Form.Item>
        <Form.Item name="address" label="Address" style={wide}>
          <Input.TextArea rows={2} maxLength={255} placeholder="Registered office or warehouse address" />
        </Form.Item>
      </div>

      <h3>Payment</h3>
      <div className="sheet-fields">
        <Form.Item name="openingBalance" label="Opening balance (PKR)"><InputNumber min={0} precision={2} /></Form.Item>
        <Form.Item name="creditDays" label="Credit days"><InputNumber min={0} precision={0} /></Form.Item>
        <Form.Item name="bankDetails" label="Bank details / IBAN" style={wide}>
          <Input placeholder="Bank name and IBAN" />
        </Form.Item>
      </div>

      <Collapse ghost size="small" items={[{
        key: 'more',
        label: 'More details: city, credit limit, lead time, payment terms, rating and notes',
        children: <div className="sheet-fields" style={{ margin: 0 }}>
          <Form.Item name="city" label="City"><Input maxLength={100} placeholder="e.g. Lahore" /></Form.Item>
          <Form.Item name="country" label="Country"><Input maxLength={100} placeholder="e.g. Pakistan" /></Form.Item>
          <Form.Item name="creditLimit" label="Credit limit (PKR)"><InputNumber min={0} precision={2} /></Form.Item>
          <Form.Item name="leadTimeDays" label="Lead time (days)"><InputNumber min={0} precision={0} /></Form.Item>
          <Form.Item name="paymentTerms" label="Payment terms">
            <AutoComplete options={getPaymentTermOptions()} placeholder="Choose or type a term"
              filterOption={(input, option) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())} />
          </Form.Item>
          <Form.Item name="rating" label="Rating"><Rate /></Form.Item>
          <Form.Item name="notes" label="Notes / Remarks" style={wide}>
            <Input.TextArea rows={2} placeholder="Delivery terms, payment information or other remarks" />
          </Form.Item>
        </div>,
      }]} />
    </Form>
  </ConfigProvider>;
}
