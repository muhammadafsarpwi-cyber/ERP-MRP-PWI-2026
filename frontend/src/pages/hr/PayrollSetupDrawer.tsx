import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App as AntApp, Button, Form, Input, InputNumber, Popconfirm, Skeleton, Switch, Table, Tag, theme,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { HrField, HrSheet, HrSheetFrame } from '../../components/hr/HrSheet';
import { describeRequestError } from '../../services/api';
import {
  createAllowanceType, fetchAllowanceTypes, fetchPayrollRules, formatPkr, savePayrollRules, updateAllowanceType,
} from './hrPayrollApi';
import type { AllowanceType, PayrollRules } from './hrPayrollApi';

interface PayrollSetupDrawerProps {
  open: boolean;
  onClose: () => void;
  /** hr.payroll.update — without it the drawer is read-only. */
  canEdit: boolean;
}

/**
 * Company payroll setup: attendance & overtime rules and the allowance master.
 * Shown only to holders of hr.payroll.view; edits need hr.payroll.update.
 */
const PayrollSetupDrawer: React.FC<PayrollSetupDrawerProps> = ({ open, onClose, canEdit }) => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const [rulesForm] = Form.useForm<PayrollRules>();
  const [allowanceForm] = Form.useForm();
  const [rules, setRules] = useState<PayrollRules | null>(null);
  const [allowances, setAllowances] = useState<AllowanceType[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, a] = await Promise.all([fetchPayrollRules(), fetchAllowanceTypes()]);
      setRules(r);
      rulesForm.setFieldsValue(r);
      setAllowances(a);
    } catch (err) {
      setError(describeRequestError(err));
    } finally {
      setLoading(false);
    }
  }, [rulesForm]);

  useEffect(() => { if (open) void load(); }, [open, load]);

  const saveRules = async () => {
    const v = await rulesForm.validateFields();
    setSaving(true);
    try {
      const saved = await savePayrollRules(v);
      setRules(saved);
      rulesForm.setFieldsValue(saved);
      message.success('Attendance and overtime rules saved');
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setSaving(false);
    }
  };

  const addAllowance = async () => {
    const v = await allowanceForm.validateFields();
    setSaving(true);
    try {
      await createAllowanceType({
        code: String(v.code).trim().toUpperCase(),
        name: String(v.name).trim(),
        defaultAmount: v.defaultAmount != null ? Number(v.defaultAmount) : 0,
        isTaxable: Boolean(v.isTaxable),
      });
      allowanceForm.resetFields();
      message.success('Allowance type added');
      setAllowances(await fetchAllowanceTypes());
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setSaving(false);
    }
  };

  const toggleAllowance = async (row: AllowanceType) => {
    try {
      await updateAllowanceType(row.id, { status: row.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' });
      setAllowances(await fetchAllowanceTypes());
    } catch (err) {
      message.error(describeRequestError(err));
    }
  };

  const minutesField = (name: keyof PayrollRules, label: string, help: string, max: number) => (
    <HrField name={name} label={label} extra={help} rules={[{ required: true }]}>
      <InputNumber min={0} max={max} precision={0} addonAfter="min" />
    </HrField>
  );

  return (
    <HrSheet
      document="Company Rules"
      name="Payroll Setup"
      open={open}
      onClose={onClose}
      onSave={saveRules}
      saveText="Save Rules"
      saving={saving}
      disabled={!rules || loading}
      readOnly={!canEdit}
      height={760}
    >
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: token.margin }} />}
      {!canEdit && (
        <Alert type="info" showIcon message="Read-only: editing needs the Edit HR Payroll permission." style={{ marginBottom: token.margin }} />
      )}
      {loading ? <Skeleton active /> : (
        <>
          <HrSheetFrame form={rulesForm} disabled={!canEdit}>
            {rules && !rules.saved && (
              <Alert type="warning" showIcon style={{ marginBottom: token.margin }} message="Company defaults are in use until you save these rules." />
            )}
            <h3>Attendance and overtime rules</h3>
            <div className="sheet-fields">
              {minutesField('lateGraceMinutes', 'Late Grace Period', 'Check-in up to this many minutes after shift start is not marked late.', 240)}
              {minutesField('halfDayMinutes', 'Half-Day Threshold', 'A present day with fewer worked minutes counts as a half day.', 1440)}
              {minutesField('absentMinutes', 'Absent Threshold', 'A present day with fewer worked minutes counts as absent.', 1440)}
              <HrField name="overtimeMultiplier" label="Overtime Multiplier" extra="Overtime pay = hours × hourly rate × multiplier." rules={[{ required: true }]}>
                <InputNumber min={1} max={5} step={0.25} precision={2} addonAfter="×" />
              </HrField>
              <HrField name="monthlyWorkingDays" label="Working Days per Month" extra="Hourly rate basis for salaried staff." rules={[{ required: true }]}>
                <InputNumber min={1} max={31} precision={0} />
              </HrField>
              <HrField name="standardDailyHours" label="Standard Daily Hours" extra="Used when no shift is set." rules={[{ required: true }]}>
                <InputNumber min={1} max={24} step={0.5} precision={2} />
              </HrField>
            </div>
            <div className="sheet-note" style={{ marginTop: 0 }}>All amounts are in PKR.</div>
          </HrSheetFrame>
          <HrSheetFrame form={allowanceForm}>
            <h3>Allowance types</h3>
            <Table<AllowanceType>
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={allowances}
              columns={[
                { title: 'Code', dataIndex: 'code', width: 120 },
                { title: 'Name', dataIndex: 'name' },
                { title: 'Default Amount', dataIndex: 'defaultAmount', align: 'right', render: (v: number) => formatPkr(v) },
                { title: 'Taxable', dataIndex: 'isTaxable', width: 80, render: (v: boolean) => (v ? 'Yes' : 'No') },
                {
                  title: 'Status',
                  dataIndex: 'status',
                  width: 120,
                  render: (v: string, row) => (canEdit ? (
                    <Popconfirm
                      title={v === 'ACTIVE' ? 'Deactivate this allowance type?' : 'Activate this allowance type?'}
                      onConfirm={() => toggleAllowance(row)}
                    >
                      <Tag color={v === 'ACTIVE' ? 'green' : 'default'} style={{ cursor: 'pointer' }}>{v === 'ACTIVE' ? 'Active' : 'Inactive'}</Tag>
                    </Popconfirm>
                  ) : <Tag color={v === 'ACTIVE' ? 'green' : 'default'}>{v === 'ACTIVE' ? 'Active' : 'Inactive'}</Tag>),
                },
              ]}
            />
            {canEdit && (
              <>
                <div className="sheet-fields" style={{ marginTop: token.marginLG }}>
                  <HrField name="code" label="Code" rules={[{ required: true, message: 'Enter a code' }, { pattern: /^[A-Za-z0-9_-]+$/, message: 'Letters, digits, - or _' }]}>
                    <Input maxLength={30} placeholder="e.g. HOUSE" />
                  </HrField>
                  <HrField name="name" label="Name" rules={[{ required: true, message: 'Enter a name' }]}>
                    <Input maxLength={100} placeholder="e.g. House Rent" />
                  </HrField>
                  <Form.Item name="defaultAmount" label="Default Amount (PKR)">
                    <InputNumber placeholder="0.00" min={0} precision={2} />
                  </Form.Item>
                  <Form.Item name="isTaxable" valuePropName="checked" label="Taxable">
                    <Switch />
                  </Form.Item>
                </div>
                <Button icon={<PlusOutlined />} onClick={addAllowance} loading={saving}>Add Allowance Type</Button>
              </>
            )}
          </HrSheetFrame>
        </>
      )}
    </HrSheet>
  );
};

export default PayrollSetupDrawer;
