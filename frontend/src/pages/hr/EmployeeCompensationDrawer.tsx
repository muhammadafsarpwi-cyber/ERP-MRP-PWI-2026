import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App as AntApp, Button, Form, Input, InputNumber, Popconfirm, Select, Skeleton,
  Switch, Table, Typography, theme,
} from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { HrField, HrSheet, HrSheetFrame, PkrTotals } from '../../components/hr/HrSheet';
import { describeRequestError } from '../../services/api';
import {
  PAY_TYPE_LABELS, fetchAllowanceTypes, fetchCompensation, formatPkr, removeEmployeeAllowance, saveCompensation,
  saveEmployeeAllowance,
} from './hrPayrollApi';
import type { AllowanceType, EmployeeCompensation, PayType } from './hrPayrollApi';

interface EmployeeCompensationDrawerProps {
  employeeId: string | null;
  employeeLabel?: string;
  onClose: () => void;
  /** hr.payroll.update — without it the drawer is read-only. */
  canEdit: boolean;
}

const BASE_RATE_LABEL: Record<PayType, string> = {
  MONTHLY: 'Monthly Salary (PKR)',
  DAILY: 'Daily Wage (PKR)',
  PIECE_RATE: 'Rate per Piece (PKR)',
};

/** Pay type, base rate, bank, EOBI / SESSI and allowances for one employee (payroll users only). */
const EmployeeCompensationDrawer: React.FC<EmployeeCompensationDrawerProps> = ({ employeeId, employeeLabel, onClose, canEdit }) => {
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [allowanceForm] = Form.useForm();
  const [comp, setComp] = useState<EmployeeCompensation | null>(null);
  const [types, setTypes] = useState<AllowanceType[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const payType = (Form.useWatch('payType', form) as PayType | undefined) ?? 'MONTHLY';
  const eobiEnabled = Form.useWatch('eobiEnabled', form) as boolean | undefined;
  const sessiEnabled = Form.useWatch('sessiEnabled', form) as boolean | undefined;

  const apply = useCallback((c: EmployeeCompensation) => {
    setComp(c);
    form.setFieldsValue({
      payType: c.payType,
      baseRate: c.baseRate ?? undefined,
      bankName: c.bankName ?? '',
      bankAccountNo: c.bankAccountNo ?? '',
      eobiEnabled: c.eobiEnabled,
      eobiNo: c.eobiNo ?? '',
      sessiEnabled: c.sessiEnabled,
      sessiNo: c.sessiNo ?? '',
    });
  }, [form]);

  useEffect(() => {
    if (!employeeId) return;
    setLoading(true);
    setError(null);
    setComp(null);
    form.resetFields();
    allowanceForm.resetFields();
    Promise.all([fetchCompensation(employeeId), fetchAllowanceTypes()])
      .then(([c, t]) => { apply(c); setTypes(t.filter((x) => x.status === 'ACTIVE')); })
      .catch((err) => setError(describeRequestError(err)))
      .finally(() => setLoading(false));
  }, [employeeId, apply, form, allowanceForm]);

  const save = async () => {
    if (!employeeId) return;
    const v = await form.validateFields();
    setSaving(true);
    try {
      apply(await saveCompensation(employeeId, { ...v, baseRate: v.baseRate != null ? Number(v.baseRate) : null }));
      message.success('Compensation saved');
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setSaving(false);
    }
  };

  const addAllowance = async () => {
    if (!employeeId) return;
    const v = await allowanceForm.validateFields();
    setSaving(true);
    try {
      apply(await saveEmployeeAllowance(employeeId, v.allowanceTypeId, Number(v.amount)));
      allowanceForm.resetFields();
      message.success('Allowance saved');
    } catch (err) {
      message.error(describeRequestError(err));
    } finally {
      setSaving(false);
    }
  };

  const removeAllowance = async (allowanceId: string) => {
    if (!employeeId) return;
    try {
      apply(await removeEmployeeAllowance(employeeId, allowanceId));
      message.success('Allowance removed');
    } catch (err) {
      message.error(describeRequestError(err));
    }
  };

  return (
    <HrSheet
      document="Compensation"
      name={comp ? `${comp.name} · [${comp.employeeCode}]` : employeeLabel || 'Employee Compensation'}
      open={Boolean(employeeId)}
      onClose={onClose}
      onSave={save}
      saveText="Save Compensation"
      saving={saving}
      disabled={!comp || loading}
      readOnly={!canEdit}
      height={800}
    >
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: token.margin }} />}
      {loading && <Skeleton active />}
      {comp && !loading && (
        <>
          <HrSheetFrame form={form} disabled={!canEdit}>
            <PkrTotals
              items={[
                { label: 'Hourly rate', value: formatPkr(comp.hourlyRate) },
                { label: 'Overtime', value: `${comp.overtimeMultiplier.toFixed(2)} ×` },
                { label: 'Allowances', value: formatPkr(comp.totalAllowances) },
                { label: 'Monthly gross', value: formatPkr(comp.monthlyGross) },
              ]}
            />
            <h3>Pay and bank details</h3>
            <div className="sheet-fields">
              <HrField name="payType" label="Pay Type" rules={[{ required: true }]}>
                <Select options={(Object.keys(PAY_TYPE_LABELS) as PayType[]).map((k) => ({ value: k, label: PAY_TYPE_LABELS[k] }))} />
              </HrField>
              <Form.Item name="baseRate" label={BASE_RATE_LABEL[payType]}>
                <InputNumber min={0} precision={2} placeholder="0.00" />
              </Form.Item>
              <Form.Item name="bankName" label="Bank Name">
                <Input maxLength={150} />
              </Form.Item>
              <Form.Item name="bankAccountNo" label="Bank Account / IBAN">
                <Input maxLength={60} />
              </Form.Item>
              <Form.Item name="eobiEnabled" label="EOBI" valuePropName="checked">
                <Switch />
              </Form.Item>
              <HrField name="eobiNo" label="EOBI Number" needed={Boolean(eobiEnabled)} rules={[{ required: Boolean(eobiEnabled), message: 'Required when EOBI is on' }]}>
                <Input maxLength={40} />
              </HrField>
              <Form.Item name="sessiEnabled" label="SESSI" valuePropName="checked">
                <Switch />
              </Form.Item>
              <HrField name="sessiNo" label="SESSI Number" needed={Boolean(sessiEnabled)} rules={[{ required: Boolean(sessiEnabled), message: 'Required when SESSI is on' }]}>
                <Input maxLength={40} />
              </HrField>
            </div>
          </HrSheetFrame>
          <HrSheetFrame form={allowanceForm}>
            <h3>Allowances</h3>
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={comp?.allowances ?? []}
              locale={{ emptyText: 'No allowances assigned' }}
              columns={[
                { title: 'Allowance', dataIndex: 'name' },
                { title: 'Monthly Amount', dataIndex: 'amount', align: 'right', render: (v: number) => formatPkr(v) },
                ...(canEdit ? [{
                  title: '',
                  key: 'remove',
                  width: 48,
                  render: (_: unknown, row: { id: string }) => (
                    <Popconfirm title="Remove this allowance?" onConfirm={() => removeAllowance(row.id)}>
                      <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  ),
                }] : []),
              ]}
              summary={() => (
                <Table.Summary.Row>
                  <Table.Summary.Cell index={0}><Typography.Text strong>Total</Typography.Text></Table.Summary.Cell>
                  <Table.Summary.Cell index={1} align="right"><Typography.Text strong>{formatPkr(comp?.totalAllowances ?? 0)}</Typography.Text></Table.Summary.Cell>
                  {canEdit && <Table.Summary.Cell index={2} />}
                </Table.Summary.Row>
              )}
            />
            {canEdit && (
              <>
                <div className="sheet-fields" style={{ marginTop: token.marginLG }}>
                  <HrField name="allowanceTypeId" label="Allowance" rules={[{ required: true, message: 'Select an allowance' }]}>
                    <Select
                      placeholder="Select an allowance"
                      options={types.map((t) => ({ value: t.id, label: t.name }))}
                      onChange={(id) => {
                        const t = types.find((x) => x.id === id);
                        if (t && t.defaultAmount > 0) allowanceForm.setFieldsValue({ amount: t.defaultAmount });
                      }}
                    />
                  </HrField>
                  <HrField name="amount" label="Monthly Amount (PKR)" rules={[{ required: true, message: 'Enter the amount' }]}>
                    <InputNumber placeholder="0.00" min={0} precision={2} />
                  </HrField>
                </div>
                <Button icon={<PlusOutlined />} onClick={addAllowance} loading={saving}>Add or Update Allowance</Button>
              </>
            )}
          </HrSheetFrame>
        </>
      )}
    </HrSheet>
  );
};

export default EmployeeCompensationDrawer;
