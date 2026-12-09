import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, App as AntApp, Button, Descriptions, Divider, Drawer, Form, Input, InputNumber, Popconfirm, Select, Space,
  Switch, Table, Typography, theme,
} from 'antd';
import { DeleteOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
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
    form.resetFields();
    Promise.all([fetchCompensation(employeeId), fetchAllowanceTypes()])
      .then(([c, t]) => { apply(c); setTypes(t.filter((x) => x.status === 'ACTIVE')); })
      .catch((err) => setError(describeRequestError(err)))
      .finally(() => setLoading(false));
  }, [employeeId, apply, form]);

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
    <Drawer
      title={`Compensation — ${comp?.name ?? employeeLabel ?? ''}`}
      open={Boolean(employeeId)}
      onClose={onClose}
      width={620}
      loading={loading}
      extra={canEdit && <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={save}>Save</Button>}
    >
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: token.margin }} />}
      {comp && (
        <Descriptions size="small" column={3} bordered style={{ marginBottom: token.marginLG }}>
          <Descriptions.Item label="Hourly Rate">{formatPkr(comp.hourlyRate)}</Descriptions.Item>
          <Descriptions.Item label="Overtime">{`${comp.overtimeMultiplier.toFixed(2)} ×`}</Descriptions.Item>
          <Descriptions.Item label="Monthly Gross">{formatPkr(comp.monthlyGross)}</Descriptions.Item>
        </Descriptions>
      )}

      <Form form={form} layout="vertical" disabled={!canEdit}>
        <Space size={token.margin} style={{ display: 'flex' }} align="start">
          <Form.Item name="payType" label="Pay Type" style={{ flex: 1 }} rules={[{ required: true }]}>
            <Select options={(Object.keys(PAY_TYPE_LABELS) as PayType[]).map((k) => ({ value: k, label: PAY_TYPE_LABELS[k] }))} />
          </Form.Item>
          <Form.Item name="baseRate" label={BASE_RATE_LABEL[payType]} style={{ flex: 1 }}>
            <InputNumber min={0} precision={2} style={{ width: '100%' }} />
          </Form.Item>
        </Space>
        <Space size={token.margin} style={{ display: 'flex' }} align="start">
          <Form.Item name="bankName" label="Bank Name" style={{ flex: 1 }}>
            <Input maxLength={150} />
          </Form.Item>
          <Form.Item name="bankAccountNo" label="Bank Account / IBAN" style={{ flex: 1 }}>
            <Input maxLength={60} />
          </Form.Item>
        </Space>
        <Space size={token.margin} style={{ display: 'flex' }} align="start">
          <Form.Item name="eobiEnabled" label="EOBI" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="eobiNo" label="EOBI Number" style={{ flex: 1 }} rules={[{ required: Boolean(eobiEnabled), message: 'Required when EOBI is on' }]}>
            <Input maxLength={40} />
          </Form.Item>
          <Form.Item name="sessiEnabled" label="SESSI" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="sessiNo" label="SESSI Number" style={{ flex: 1 }} rules={[{ required: Boolean(sessiEnabled), message: 'Required when SESSI is on' }]}>
            <Input maxLength={40} />
          </Form.Item>
        </Space>
      </Form>

      <Divider orientation="left" plain>Allowances</Divider>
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
        <Form form={allowanceForm} layout="inline" style={{ marginTop: token.margin, rowGap: token.marginXS }}>
          <Form.Item name="allowanceTypeId" rules={[{ required: true, message: 'Select an allowance' }]}>
            <Select
              placeholder="Allowance"
              style={{ width: 200 }}
              options={types.map((t) => ({ value: t.id, label: t.name }))}
              onChange={(id) => {
                const t = types.find((x) => x.id === id);
                if (t && t.defaultAmount > 0) allowanceForm.setFieldsValue({ amount: t.defaultAmount });
              }}
            />
          </Form.Item>
          <Form.Item name="amount" rules={[{ required: true, message: 'Amount' }]}>
            <InputNumber placeholder="PKR / month" min={0} precision={2} style={{ width: 150 }} />
          </Form.Item>
          <Button icon={<PlusOutlined />} onClick={addAllowance} loading={saving}>Add or Update</Button>
        </Form>
      )}
    </Drawer>
  );
};

export default EmployeeCompensationDrawer;
