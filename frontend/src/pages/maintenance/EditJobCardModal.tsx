import React, { useEffect, useState } from 'react';
import { App as AntApp, Form, Input, Select, Button, Row, Col, Space, Tag, theme } from 'antd';
import { JobCardField, JobCardSheetBody } from './jobCardFrame';
import { EngineeringSheetModal } from '../../components/procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../../components/procurement/SheetCloseGuard';
import { EditOutlined, BuildOutlined } from '@ant-design/icons';
import apiService from '../../services/api';
import { JobCard, JOB_CARD_BASE, JOB_CARD_PRIORITIES, MAINTENANCE_TYPES, label, errorText } from './jobCards.types';

interface EditJobCardModalProps {
  open: boolean;
  card: JobCard | null;
  onClose: () => void;
  onSuccess: (updatedCardId: string) => void;
}

export const EditJobCardModal: React.FC<EditJobCardModalProps> = ({
  open,
  card,
  onClose,
  onSuccess,
}) => {
  const [form] = Form.useForm();
  const { token } = theme.useToken();
  const { message } = AntApp.useApp();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open && card) {
      form.setFieldsValue({
        bookNumber: card.bookNumber || '',
        complaint: card.complaint,
        priority: card.priority,
        maintenanceType: card.maintenanceType,
        description: card.description,
      });
    }
  }, [open, card, form]);

  if (!open || !card) return null;

  const machineName = card.machine?.name || card.machine?.machineName || card.machineName || 'Machine Asset';
  const machineCode = card.machine?.machineCode || card.machineCode || '—';

  const handleSubmit = async () => {
    try {
      const values = await form.validateFields();
      setSubmitting(true);
      await apiService.patch(`${JOB_CARD_BASE}/${card.id}`, values);
      onSuccess(card.id);
      onClose();
    } catch (e: any) {
      // Field validation errors are shown on the form itself.
      if (e?.errorFields) return;
      message.error(errorText(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <EngineeringSheetModal
      open={open}
      onCancel={onClose}
      width={640}
      height={600}
      minimizedTitle={`Edit ${card.jobCardNo || 'Job Card'}`}
      title={(
        <div style={{ lineHeight: 1.3 }}>
          <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: token.colorTextSecondary }}>
            Maintenance Job Card · Edit
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: token.fontSizeLG, fontWeight: 700, color: token.colorText, fontVariantNumeric: 'tabular-nums' }}>
            <EditOutlined style={{ color: token.colorPrimary }} />
            {card.jobCardNo || card.id}
          </div>
        </div>
      )}
      footer={(
        <Space>
          <SheetCancelButton />
          <Button type="primary" loading={submitting} onClick={handleSubmit} style={{ fontWeight: 700 }}>
            Save Changes
          </Button>
        </Space>
      )}
    >
      <div
        style={{
          padding: '8px 12px',
          borderRadius: 8,
          background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`,
          marginBottom: 14,
          marginTop: 8,
          fontSize: 12,
          color: token.colorTextSecondary,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 6,
        }}
      >
        <span>
          <BuildOutlined style={{ marginRight: 6, color: token.colorPrimary }} />
          <strong style={{ color: token.colorText }}>{machineName}</strong>
        </span>
        <Tag style={{ margin: 0, fontWeight: 600, color: token.colorPrimaryText, background: token.colorPrimaryBg, borderColor: token.colorPrimaryBorder }}>
          {machineCode}
        </Tag>
      </div>

      <JobCardSheetBody>
        <Form className="jc-form-grid" form={form} layout="vertical">
          <Form.Item
            name="bookNumber"
            label="Book Number (Optional)"
          >
            <Input maxLength={50} allowClear placeholder="e.g. BK-1042 or register page #" />
          </Form.Item>

          <JobCardField
            name="complaint"
            label="Complaint / Problem Reported"
            rules={[{ required: true, message: 'Please enter complaint' }]}
          >
            <Input placeholder="Enter complaint details..." />
          </JobCardField>

          <Row gutter={[20, 4]}>
            <Col xs={24} sm={12}>
              <JobCardField name="priority" label="Priority" rules={[{ required: true }]}>
                <Select
                  options={JOB_CARD_PRIORITIES.map(p => ({
                    value: p,
                    label: label(p),
                  }))}
                />
              </JobCardField>
            </Col>
            <Col xs={24} sm={12}>
              <JobCardField name="maintenanceType" label="Maintenance Type" rules={[{ required: true }]}>
                <Select
                  options={MAINTENANCE_TYPES.map(t => ({
                    value: t,
                    label: label(t),
                  }))}
                />
              </JobCardField>
            </Col>
          </Row>

          <Form.Item name="description" label="Detailed Description / Notes" style={{ marginBottom: 4 }}>
            <Input.TextArea rows={3} placeholder="Additional technical notes or symptoms..." />
          </Form.Item>
        </Form>
      </JobCardSheetBody>
    </EngineeringSheetModal>
  );
};
