import React, { useEffect, useState } from 'react';
import { App, DatePicker, Form, Input, Modal } from 'antd';
import dayjs from 'dayjs';
import { AdminOverrideBanner } from './AdminOverrideNotice';

export interface DocumentDetailsField {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'date';
  placeholder?: string;
  disabled?: boolean;
  maxLength?: number;
}

/**
 * Small edit dialog for the descriptive fields of a Sales document
 * (receipts, returns, dispatch packages). Shows the Admin Override banner
 * when the document is past draft; the backend enforces the same rule.
 */
export const DocumentDetailsEditModal: React.FC<{
  open: boolean;
  title: string;
  status?: string | null;
  isOverride: boolean;
  restriction?: React.ReactNode;
  fields: DocumentDetailsField[];
  initialValues: Record<string, any>;
  onCancel: () => void;
  onSubmit: (values: Record<string, any>) => Promise<void>;
}> = ({ open, title, status, isOverride, restriction, fields, initialValues, onCancel, onSubmit }) => {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const values: Record<string, any> = {};
    for (const f of fields) {
      const raw = initialValues?.[f.name];
      values[f.name] = f.type === 'date' ? (raw ? dayjs(raw) : null) : raw ?? '';
    }
    form.setFieldsValue(values);
  }, [open, fields, initialValues, form]);

  const handleOk = async () => {
    const values = await form.validateFields();
    const out: Record<string, any> = {};
    for (const f of fields) {
      if (f.disabled) continue;
      const v = values[f.name];
      out[f.name] = f.type === 'date' ? (v ? dayjs(v).format('YYYY-MM-DD') : null) : v ?? null;
    }
    setSaving(true);
    try {
      await onSubmit(out);
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Failed to save changes';
      message.error(Array.isArray(msg) ? msg.join(', ') : msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={isOverride ? `Admin Override Edit: ${title}` : `Edit ${title}`}
      okText="Save Changes"
      onOk={handleOk}
      onCancel={onCancel}
      confirmLoading={saving}
      destroyOnClose
      width={620}
    >
      <AdminOverrideBanner show={isOverride} status={status} restriction={restriction} />
      <Form form={form} layout="vertical">
        {fields.map((f) => (
          <Form.Item key={f.name} name={f.name} label={f.label}>
            {f.type === 'date' ? (
              <DatePicker style={{ width: '100%' }} format="DD-MMM-YYYY" disabled={f.disabled} />
            ) : f.type === 'textarea' ? (
              <Input.TextArea rows={3} placeholder={f.placeholder} disabled={f.disabled} maxLength={f.maxLength} />
            ) : (
              <Input placeholder={f.placeholder} disabled={f.disabled} maxLength={f.maxLength} />
            )}
          </Form.Item>
        ))}
      </Form>
    </Modal>
  );
};

export default DocumentDetailsEditModal;
