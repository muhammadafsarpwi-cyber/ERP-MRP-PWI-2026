import React, { useEffect, useMemo } from 'react';
import { Button, ConfigProvider, Form, Input, Select, theme } from 'antd';
import type { FormInstance } from 'antd';
import { EngineeringSheetModal } from '../procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../procurement/SheetCloseGuard';
import { FinanceSheetFrame, isFilled, requiredClass } from '../finance/FinanceSheet';
import { usePermission } from '../../hooks/usePermission';
import './HrSheet.css';
import { preferredDivision } from './hrScope';

/** Form value for employees whose department has no division. It is never sent to the API. */
const NO_DIVISION = 'NO_DIVISION';

/** Zero is a real answer for days, hours and minutes. */
export const hrFilled = (value: unknown) => (typeof value === 'number' ? Number.isFinite(value) : isFilled(value));

export const employeeLabel = (e: { firstName: string; lastName?: string | null; employeeCode?: string | null }) =>
  `${[e.firstName, e.lastName].filter(Boolean).join(' ')} · [${e.employeeCode || '—'}]`;

export function HrSheet({ document, name, editing, open, onClose, onSave, saveText, saving, disabled, danger, readOnly, width = 960, height = 720, children }: {
  document: string; name: string; editing?: boolean; open: boolean; onClose: () => void; children: React.ReactNode;
  onSave?: () => void; saveText?: string; saving?: boolean; disabled?: boolean; danger?: boolean; readOnly?: boolean;
  width?: number; height?: number;
}) {
  const { token } = theme.useToken();
  return <EngineeringSheetModal
    title={<div className="sheet-title" style={{ lineHeight: 1.3, fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', textTransform: 'uppercase', color: token.colorTextSecondary }}>
        HR & Payroll · {document}{editing === undefined ? '' : editing ? ' · Edit' : ' · New'}
      </div>
      <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>{name}</div>
    </div>}
    minimizedTitle={name} open={open} onCancel={onClose} width={width} height={height} destroyOnHidden
    footer={readOnly ? <Button onClick={onClose}>Close</Button> : [
      <SheetCancelButton key="cancel" />,
      <Button key="save" type="primary" danger={danger} loading={saving} disabled={disabled} onClick={onSave}>{saveText}</Button>,
    ]}
  >{children}</EngineeringSheetModal>;
}

export function HrFilterControls({ children }: { children: React.ReactNode }) {
  return <ConfigProvider theme={{ token: { controlHeight: 42, borderRadius: 8 } }}>
    {children}
  </ConfigProvider>;
}

export function HrSheetFrame({ form, disabled, children }: { form?: FormInstance<any>; disabled?: boolean; children: React.ReactNode }) {
  const [instance] = Form.useForm(form);
  return <FinanceSheetFrame form={instance}>
    <ConfigProvider componentDisabled={disabled}><div className="hr-sheet">{children}</div></ConfigProvider>
  </FinanceSheetFrame>;
}

/** Reddish while empty and green once filled. Pass needed={false} while the field is optional. */
export function HrField({ name, needed = true, className, ...props }: Omit<React.ComponentProps<typeof Form.Item>, 'name' | 'className'> & {
  name: string; needed?: boolean; className?: string;
}) {
  const value = Form.useWatch(name, Form.useFormInstance());
  return <Form.Item {...props} name={name}
    className={[needed && requiredClass(hrFilled(value)), className].filter(Boolean).join(' ')} />;
}

export function PkrTotals({ items }: { items: { label: string; value: React.ReactNode }[] }) {
  return <dl className="hr-totals">
    {items.map(item => <div key={item.label}><dt className="po-sheet-label">{item.label}</dt><dd>{item.value}</dd></div>)}
  </dl>;
}

type Division = { id: string; name: string };

/** The divisions this user may use. Their own access decides, so nothing is carried over from an earlier sign-in. */
export function useSheetDivisions<T extends Division>(all: T[]) {
  const { divisionsUnrestricted, allowedDivisions } = usePermission();
  const divisions = useMemo(
    () => divisionsUnrestricted ? all : all.filter(d => allowedDivisions.some(a => a.id === d.id)),
    [all, divisionsUnrestricted, allowedDivisions],
  );
  return { divisions, unrestricted: divisionsUnrestricted, only: !divisionsUnrestricted && divisions.length === 1 ? divisions[0].id : undefined };
}

/** Division select. `only` fixes the field to the user's single division. */
export function DivisionField({ divisions, only, extra = [], needed = true, onChange }: {
  divisions: Division[]; only?: string; extra?: { value: string; label: string }[]; needed?: boolean; onChange?: (id: string) => void;
}) {
  const form = Form.useFormInstance();
  const defaultId = only || (needed ? preferredDivision(divisions) : undefined);
  useEffect(() => {
    if (defaultId && !form.getFieldValue('divisionId')) form.setFieldValue('divisionId', defaultId);
  }, [form, defaultId]);
  return <HrField name="divisionId" label="Division" needed={needed} rules={needed ? [{ required: true, message: 'Select a division' }] : []}>
    <Select popupMatchSelectWidth={false} showSearch optionFilterProp="label" placeholder="Select a division" disabled={only ? true : undefined} onChange={onChange}
      options={[...divisions.map(d => ({ value: d.id, label: d.name })), ...extra]} />
  </HrField>;
}

interface PickerOptions {
  divisions: Division[];
  departments: { id: string; name: string; divisionId?: string | null }[];
  employees: { id: string; employeeCode: string; firstName: string; lastName: string | null; departmentId?: string | null }[];
}
const NONE: PickerOptions = { divisions: [], departments: [], employees: [] };

/**
 * Division, department, then employee. The first two only narrow the list and are not sent to the API.
 * An employee can also be picked straight away, which fills in both.
 */
export function EmployeeFields({ options, message = 'Select an employee', ariaLabel, onEmployeeChange }: {
  options: PickerOptions | null; message?: string; ariaLabel?: string; onEmployeeChange?: () => void;
}) {
  const form = Form.useFormInstance();
  const { divisions, departments, employees } = options ?? NONE;
  const divisionId: string | undefined = Form.useWatch('divisionId', form);
  const departmentId: string | undefined = Form.useWatch('departmentId', form);
  const employeeId: string | undefined = Form.useWatch('employeeId', form);
  const scope = useSheetDivisions(divisions);

  const divisionOf = useMemo(() => {
    const byDepartment = new Map(departments.map(d => [d.id, d.divisionId]));
    return (e: { departmentId?: string | null }) => byDepartment.get(e.departmentId ?? '') || NO_DIVISION;
  }, [departments]);
  const employee = employees.find(e => e.id === employeeId);

  useEffect(() => {
    if (employee) form.setFieldsValue({ divisionId: divisionOf(employee), departmentId: employee.departmentId ?? undefined });
  }, [form, employee, divisionOf]);

  // A chosen employee stays listed even when their division is outside this user's list.
  const current = employee && divisionOf(employee);
  const listed = divisions.filter(d => d.id === current || scope.divisions.includes(d));
  const inScope = (id: string) => scope.unrestricted || scope.divisions.some(d => d.id === id);
  const visible = employees.filter(e => e.id === employeeId || (inScope(divisionOf(e))
    && (!divisionId || divisionOf(e) === divisionId) && (!departmentId || e.departmentId === departmentId)));
  const unassigned = current === NO_DIVISION || (scope.unrestricted && employees.some(e => divisionOf(e) === NO_DIVISION));

  const clearEmployee = () => {
    if (!form.getFieldValue('employeeId')) return;
    form.setFieldValue('employeeId', undefined);
    onEmployeeChange?.();
  };

  return <>
    {/* An employee who has left is no longer in the list, so their division is unknown and must not block an edit. */}
    <DivisionField divisions={listed} only={scope.only} needed={!employeeId || !!employee} onChange={() => { form.setFieldValue('departmentId', undefined); clearEmployee(); }}
      extra={unassigned ? [{ value: NO_DIVISION, label: 'Employees without a division' }] : []} />
    <Form.Item name="departmentId" label="Department">
      <Select popupMatchSelectWidth={false} showSearch allowClear optionFilterProp="label" placeholder="All departments"
        onChange={(id?: string) => { if (id && employee?.departmentId !== id) clearEmployee(); }}
        options={departments.filter(d => d.id === departmentId || (inScope(d.divisionId || NO_DIVISION)
          && (!divisionId || (d.divisionId || NO_DIVISION) === divisionId))).map(d => ({ value: d.id, label: d.name }))} />
    </Form.Item>
    <HrField name="employeeId" label="Employee" rules={[{ required: true, message }]}>
      <Select popupMatchSelectWidth={false} showSearch optionFilterProp="label" placeholder="Select employee" aria-label={ariaLabel} onChange={onEmployeeChange}
        options={visible.map(e => ({ value: e.id, label: employeeLabel(e) }))} />
    </HrField>
  </>;
}

/** The same three fields when the employee cannot be changed. */
export function FixedEmployeeFields({ options, employeeId, label, division, department }: {
  options: PickerOptions | null; employeeId?: string | null; label: string; division?: string | null; department?: string | null;
}) {
  const { divisions, departments, employees } = options ?? NONE;
  const home = departments.find(d => d.id === employees.find(e => e.id === employeeId)?.departmentId);
  const show = (title: string, value?: string | null) => <Form.Item label={title} className={value ? 'fin-filled' : undefined}>
    <Input value={value || 'Not assigned'} disabled />
  </Form.Item>;
  return <>
    {show('Division', division || divisions.find(d => d.id === home?.divisionId)?.name)}
    {show('Department', department || home?.name)}
    {show('Employee', label)}
  </>;
}
