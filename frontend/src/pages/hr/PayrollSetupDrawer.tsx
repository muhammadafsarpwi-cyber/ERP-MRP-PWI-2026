import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App as AntApp, Button, Drawer, Form, Input, InputNumber, Popconfirm, Space, Switch, Table, Tabs, Tag, Typography, theme,
} from 'antd';
import { PlusOutlined, SaveOutlined } from '@ant-design/icons';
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
    <Form.Item name={name} label={label} extra={help} rules={[{ required: true }]}>
      <InputNumber min={0} max={max} precision={0} addonAfter="min" style={{ width: '100%' }} disabled={!canEdit} />
    </Form.Item>
  );

  return (
    <Drawer title="Payroll Setup" open={open} onClose={onClose} width={640} loading={loading}>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: token.margin }} />}
      {!canEdit && (
        <Alert type="info" showIcon message="Read-only: editing needs the Edit HR Payroll permission." style={{ marginBottom: token.margin }} />
      )}
      <Tabs
        items={[
          {
            key: 'rules',
            label: 'Attendance & Overtime Rules',
            children: (
              <Form form={rulesForm} layout="vertical">
                {rules && !rules.saved && (
                  <Alert type="warning" showIcon style={{ marginBottom: token.margin }} message="Company defaults are in use until you save these rules." />
                )}
                {minutesField('lateGraceMinutes', 'Late Grace Period', 'Check-in up to this many minutes after shift start is not marked late.', 240)}
                {minutesField('halfDayMinutes', 'Half-Day Threshold', 'A present day with fewer worked minutes counts as a half day.', 1440)}
                {minutesField('absentMinutes', 'Absent Threshold', 'A present day with fewer worked minutes counts as absent.', 1440)}
                <Space size={token.margin} style={{ display: 'flex' }} align="start">
                  <Form.Item name="overtimeMultiplier" label="Overtime Multiplier" extra="Overtime pay = hours × hourly rate × multiplier." style={{ flex: 1 }} rules={[{ required: true }]}>
                    <InputNumber min={1} max={5} step={0.25} precision={2} addonAfter="×" style={{ width: '100%' }} disabled={!canEdit} />
                  </Form.Item>
                  <Form.Item name="monthlyWorkingDays" label="Working Days per Month" extra="Hourly rate basis for salaried staff." style={{ flex: 1 }} rules={[{ required: true }]}>
                    <InputNumber min={1} max={31} precision={0} style={{ width: '100%' }} disabled={!canEdit} />
                  </Form.Item>
                  <Form.Item name="standardDailyHours" label="Standard Daily Hours" extra="Used when no shift is set." style={{ flex: 1 }} rules={[{ required: true }]}>
                    <InputNumber min={1} max={24} step={0.5} precision={2} style={{ width: '100%' }} disabled={!canEdit} />
                  </Form.Item>
                </Space>
                <Typography.Paragraph type="secondary">All amounts are in PKR.</Typography.Paragraph>
                {canEdit && (
                  <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={saveRules}>Save Rules</Button>
                )}
              </Form>
            ),
          },
          {
            key: 'allowances',
            label: 'Allowance Types',
            children: (
              <>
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
                  <Form form={allowanceForm} layout="inline" style={{ marginTop: token.margin, rowGap: token.marginXS }}>
                    <Form.Item name="code" rules={[{ required: true, message: 'Code' }, { pattern: /^[A-Za-z0-9_-]+$/, message: 'Letters, digits, - or _' }]}>
                      <Input placeholder="Code" style={{ width: 110 }} maxLength={30} />
                    </Form.Item>
                    <Form.Item name="name" rules={[{ required: true, message: 'Name' }]}>
                      <Input placeholder="Name" style={{ width: 150 }} maxLength={100} />
                    </Form.Item>
                    <Form.Item name="defaultAmount">
                      <InputNumber placeholder="Default PKR" min={0} precision={2} style={{ width: 130 }} />
                    </Form.Item>
                    <Form.Item name="isTaxable" valuePropName="checked" label="Taxable">
                      <Switch size="small" />
                    </Form.Item>
                    <Button icon={<PlusOutlined />} onClick={addAllowance} loading={saving}>Add</Button>
                  </Form>
                )}
              </>
            ),
          },
        ]}
      />
    </Drawer>
  );
};

export default PayrollSetupDrawer;
