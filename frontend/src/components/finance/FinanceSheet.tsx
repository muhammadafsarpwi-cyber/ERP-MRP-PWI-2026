import React, { useEffect } from 'react';
import { Form, Input, InputNumber, DatePicker, Select, theme } from 'antd';
import type { FormInstance } from 'antd';
import { ProcurementSheetFrame } from '../procurement/ProcurementSheet';
import { useAllowedDivisions } from '../../hooks/useAllowedDivisions';
import { usePermission } from '../../hooks/usePermission';
import { formatPkr } from '../../utils/financeHelpers';
import './FinanceSheet.css';

/** Form value for "no division". The API stores these vouchers with a null division. */
const HEAD_OFFICE = 'HEAD_OFFICE';

/** The division to send to the API: null for Head Office / Shared. */
export const voucherDivisionId = (value?: string): string | null =>
  value && value !== HEAD_OFFICE ? value : null;

export function isFilled(value: unknown): boolean {
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'string') return !!value.trim();
  const date = value as { isValid?: () => boolean } | null | undefined;
  return typeof date?.isValid === 'function' ? date.isValid() : Boolean(value);
}

export const requiredClass = (filled: boolean) => (filled ? 'fin-filled' : 'fin-empty');

export function FinanceSheetTitle({ document, name, editing }: { document: string; name: string; editing?: boolean }) {
  const { token } = theme.useToken();
  return <div className="sheet-title" style={{ lineHeight: 1.3, fontVariantNumeric: 'tabular-nums' }}>
    <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', textTransform: 'uppercase', color: token.colorTextSecondary }}>
      Finance · {document} · {editing ? 'Edit' : 'New'}
    </div>
    <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>{name}</div>
  </div>;
}

export function FinanceSheetFrame({ form, children }: { form: FormInstance; children: React.ReactNode }) {
  const { token } = theme.useToken();
  const variables = {
    '--fin-empty-bg': token.colorErrorBg, '--fin-empty-border': token.colorErrorBorder, '--fin-empty-text': token.colorErrorText,
    '--fin-filled-bg': token.colorSuccessBg, '--fin-filled-border': token.colorSuccessBorder, '--fin-filled-text': token.colorSuccessText,
    '--fin-border': token.colorBorder, '--fin-pill-shadow': token.boxShadowSecondary,
    '--fin-hover-bg': token.colorPrimaryBg, '--fin-hover-border': token.colorPrimaryHover, '--fin-hover-text': token.colorPrimaryText,
  } as React.CSSProperties;
  return <ProcurementSheetFrame form={form}>
    <div className="fin-sheet" style={variables}>{children}</div>
  </ProcurementSheetFrame>;
}

/** A required field that is reddish while empty and green once filled. It reads the form, so preset values count. */
export function RequiredField({ name, className, rules, ...props }: Omit<React.ComponentProps<typeof Form.Item>, 'name' | 'className'> & {
  name: string; className?: string;
}) {
  const value = Form.useWatch(name, Form.useFormInstance());
  return <Form.Item {...props} name={name} rules={rules ?? [{ required: true }]}
    className={[requiredClass(isFilled(value)), className].filter(Boolean).join(' ')} />;
}

/**
 * Division, then date. A user with one division gets it fixed. Head Office is offered only to
 * unrestricted users because the API refuses vouchers without a division from everyone else.
 */
export function VoucherHeaderFields({ dateLabel }: { dateLabel: string }) {
  const form = Form.useFormInstance();
  const all = useAllowedDivisions();
  const { divisionsUnrestricted, allowedDivisions } = usePermission();
  // The shared list outlives a sign-out and can be refused, so a restricted user's own access decides.
  const divisions = divisionsUnrestricted ? all.divisions : allowedDivisions;
  const only = !divisionsUnrestricted && divisions.length === 1 ? divisions[0].id : undefined;
  useEffect(() => { if (only) form.setFieldValue('divisionId', only); }, [form, only]);

  return <>
    <RequiredField name="divisionId" label="Division" rules={[{ required: true, message: 'Select a division' }]}>
      <Select showSearch optionFilterProp="label" placeholder="Select a division" loading={divisionsUnrestricted && all.loading} disabled={!!only}
        options={[
          ...divisions.map(d => ({ value: d.id, label: d.name })),
          ...(divisionsUnrestricted ? [{ value: HEAD_OFFICE, label: 'Head Office / Shared' }] : []),
        ]} />
    </RequiredField>
    <RequiredField name="entryDate" label={dateLabel} rules={[{ required: true, message: 'Select a date' }]}>
      <DatePicker format="DD/MM/YYYY" placeholder="DD/MM/YYYY" />
    </RequiredField>
  </>;
}

export function AmountField({ label }: { label: string }) {
  return <RequiredField name="amount" label={label} rules={[{ required: true, message: 'Enter an amount' }]}>
    <InputNumber min={1} precision={2} placeholder="0.00" />
  </RequiredField>;
}

export function NarrationField({ placeholder }: { placeholder: string }) {
  return <RequiredField name="description" label="Narration" className="fin-wide"
    rules={[{ required: true, whitespace: true, message: 'Enter a narration' }]}>
    <Input.TextArea rows={2} maxLength={500} placeholder={placeholder} />
  </RequiredField>;
}

export interface CashBankAccount { id: string; accountCode: string; accountName: string }

export function ContraFields({ accounts, balanceOf }: {
  accounts: CashBankAccount[]; balanceOf: (account: any) => unknown;
}) {
  return <>
    <RequiredField name="fromAccountId" label="From account (Credit)" rules={[{ required: true, message: 'Select the source account' }]}>
      <Select showSearch optionFilterProp="label" placeholder="Select source cash or bank account"
        options={accounts.map(a => ({ value: a.id, label: `${a.accountCode} - ${a.accountName} (${formatPkr(balanceOf(a) || 0)})` }))} />
    </RequiredField>
    <RequiredField name="toAccountId" label="To account (Debit)" rules={[{ required: true, message: 'Select the destination account' }]}>
      <Select showSearch optionFilterProp="label" placeholder="Select destination cash or bank account"
        options={accounts.map(a => ({ value: a.id, label: `${a.accountCode} - ${a.accountName}` }))} />
    </RequiredField>
    <AmountField label="Transfer amount (PKR)" />
    <Form.Item name="paymentMode" label="Transfer mode">
      <Select options={[
        { label: 'Bank Transfer / IBFT', value: 'BANK_TRANSFER' },
        { label: 'Cash Deposit / Withdrawal', value: 'CASH' },
        { label: 'Cheque Deposit', value: 'CHEQUE' },
      ]} />
    </Form.Item>
    <Form.Item name="chequeNumber" label="Cheque / Slip reference">
      <Input maxLength={60} placeholder="Optional slip or cheque number" />
    </Form.Item>
  </>;
}

export function PillSwitch<T extends string>({ label, options, value, onChange }: {
  label: string; options: { key: T; label: string }[]; value: T; onChange: (key: T) => void;
}) {
  return <div role="group" aria-label={label} className="fin-pills">
    {options.map(option => <button key={option.key} type="button" aria-pressed={value === option.key}
      onClick={() => onChange(option.key)}>{option.label}</button>)}
  </div>;
}
