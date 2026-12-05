import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Input, Button, Tag, DatePicker, theme } from 'antd';
import { AuditOutlined, CheckCircleOutlined, ClockCircleOutlined, RollbackOutlined, ToolOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import apiService from '../../services/api';
import { JobCard, JOB_CARD_BASE, errorText } from './jobCards.types';
import { confirmJobCardCost } from './jobCardCost';
import './maintTheme.css';

interface ReviewJobCardModalProps {
  open: boolean;
  card: JobCard | null;
  onClose: () => void;
  onSuccess: (action: 'verify' | 'reject', cardId: string) => void;
}

export const ReviewJobCardModal: React.FC<ReviewJobCardModalProps> = ({
  open,
  card,
  onClose,
  onSuccess,
}) => {
  const { token } = theme.useToken();
  const [remarks, setRemarks] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionDateTime, setActionDateTime] = useState<Dayjs | null>(() => dayjs());

  useEffect(() => {
    if (open) {
      setActionDateTime(dayjs());
    }
  }, [open, card?.id]);

  const minRef = useMemo(() => {
    if (!card) return null;
    const raw = card.startedAt || card.requestedAt || card.createdAt;
    if (!raw) return null;
    const d = dayjs(raw);
    return d.isValid() ? { date: d, label: card.startedAt ? 'Work Started Date & Time' : 'Reported Date & Time' } : null;
  }, [card]);

  const dateError = useMemo(() => {
    if (!actionDateTime) return 'Action Date & Time is required.';
    if (minRef && actionDateTime.isBefore(minRef.date, 'minute')) {
      return `Action Date & Time cannot be earlier than ${minRef.label} (${minRef.date.format('YYYY-MM-DD HH:mm')}).`;
    }
    return '';
  }, [actionDateTime, minRef]);

  if (!open || !card) return null;

  const m = card.machine;
  const machineName = m?.name || m?.machineName || 'Machine';
  const machineCode = m?.machineCode || m?.machineNumber || '—';

  const handleVerify = async () => {
    if (dateError) return;
    const cost = await confirmJobCardCost(card.id, card.jobCardNo, 'Approve and Close');
    if (!cost) return;
    setSubmitting(true);
    try {
      await apiService.post(`${JOB_CARD_BASE}/${card.id}/verify`, {
        ...cost,
        remarks: remarks.trim() || 'Verified and approved by supervisor.',
        actionAt: actionDateTime?.toISOString(),
      });
      onSuccess('verify', card.id);
      onClose();
      setRemarks('');
      setShowRejectForm(false);
    } catch (e) {
      Modal.error({ title: 'Request failed', content: errorText(e) });
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!rejectionReason.trim() || dateError) return;
    setSubmitting(true);
    try {
      await apiService.post(`${JOB_CARD_BASE}/${card.id}/reject`, {
        reason: rejectionReason.trim(),
        actionAt: actionDateTime?.toISOString(),
      });
      onSuccess('reject', card.id);
      onClose();
      setRejectionReason('');
      setShowRejectForm(false);
    } catch (e) {
      Modal.error({ title: 'Request failed', content: errorText(e) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={() => {
        onClose();
        setShowRejectForm(false);
      }}
      title={(
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <AuditOutlined style={{ color: '#7c3aed', fontSize: 20 }} />
          <span style={{ fontWeight: 700, fontSize: 16 }}>
            Supervisor Review &amp; Quality Verification
          </span>
        </div>
      )}
      footer={[
        <Button key="cancel" onClick={onClose}>
          Cancel
        </Button>,
        !showRejectForm ? (
          <Button
            key="reject-btn"
            danger
            icon={<RollbackOutlined />}
            onClick={() => setShowRejectForm(true)}
          >
            Return for Rework
          </Button>
        ) : null,
        !showRejectForm ? (
          <Button
            key="approve-btn"
            type="primary"
            icon={<CheckCircleOutlined />}
            loading={submitting}
            disabled={Boolean(dateError)}
            style={{ backgroundColor: '#7c3aed', borderColor: '#7c3aed', color: '#ffffff', fontWeight: 600 }}
            onClick={handleVerify}
          >
            Verify &amp; Approve Job
          </Button>
        ) : (
          <Button
            key="confirm-reject"
            danger
            type="primary"
            icon={<RollbackOutlined />}
            loading={submitting}
            disabled={!rejectionReason.trim() || Boolean(dateError)}
            onClick={handleReject}
          >
            Confirm Return to Technician
          </Button>
        ),
      ].filter(Boolean)}
      width={640}
    >
      <div style={{ padding: '8px 0' }}>
        <p style={{ color: 'var(--theme-text-muted)', fontSize: 13, marginBottom: 14 }}>
          Inspect the technician&apos;s repair findings and either <strong>verify &amp; approve</strong> the job card or <strong>return for rework</strong> if issues remain unresolved.
        </p>

        {/* Target Job Card Summary */}
        <div style={{ background: 'var(--theme-surface-alt)', border: '1px solid var(--theme-border)', borderRadius: 8, padding: 12, marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
            <span style={{ fontWeight: 700, color: 'var(--theme-text)' }}>
              <ToolOutlined style={{ marginRight: 6, color: 'var(--maint-info-fg)' }} />
              {card.jobCardNo || card.id}
            </span>
            <Tag color="purple" style={{ fontWeight: 600 }}>AWAITING VERIFICATION</Tag>
          </div>
          <div style={{ fontSize: 13, color: 'var(--theme-text-secondary)', marginBottom: 4 }}>
            <strong>Machine:</strong> {machineName} <Tag style={{ marginLeft: 4 }}>{machineCode}</Tag>
          </div>
          <div style={{ fontSize: 12, color: 'var(--theme-text-muted)' }}>
            <strong>Complaint:</strong> {card.complaint || '—'}
          </div>
        </div>

        {/* Technician Findings Review */}
        <div style={{ background: 'var(--theme-surface-alt)', border: '1px solid var(--theme-border)', borderRadius: 8, padding: 12, marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--theme-text)', marginBottom: 8 }}>
            Technician Diagnosis &amp; Work Done:
          </div>
          <div style={{ fontSize: 13, color: 'var(--theme-text-secondary)', marginBottom: 6 }}>
            <strong style={{ color: 'var(--maint-info-fg)' }}>Fault Findings:</strong> {card.diagnosis || '—'}
          </div>
          <div style={{ fontSize: 13, color: 'var(--theme-text-secondary)', marginBottom: 6 }}>
            <strong style={{ color: 'var(--maint-success-fg)' }}>Work Completed:</strong> {card.correctiveAction || '—'}
          </div>
          {card.preventiveAction && (
            <div style={{ fontSize: 12, color: 'var(--theme-text-muted)' }}>
              <strong>Preventive Advice:</strong> {card.preventiveAction}
            </div>
          )}
        </div>

        {/* Action Date & Time */}
        <div style={{ marginBottom: 14 }}>
          <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6, color: token.colorText }}>
            <ClockCircleOutlined style={{ marginRight: 6, color: token.colorPrimary }} />
            {showRejectForm ? 'Return Date & Time' : 'Approval / Closure Date & Time'}
            <span style={{ color: token.colorError }}> *</span>
          </label>
          <DatePicker
            showTime={{ format: 'HH:mm' }}
            format="YYYY-MM-DD HH:mm"
            allowClear={false}
            style={{ width: '100%' }}
            value={actionDateTime}
            onChange={(val) => setActionDateTime(val)}
            disabledDate={(current) => Boolean(minRef && current && current.isBefore(minRef.date.startOf('day')))}
            status={dateError ? 'error' : undefined}
          />
          {dateError && (
            <div style={{ color: token.colorError, fontSize: 12, marginTop: 4 }}>{dateError}</div>
          )}
        </div>

        {!showRejectForm ? (
          <div>
            <label style={{ display: 'block', fontWeight: 600, fontSize: 13, marginBottom: 6 }}>
              Supervisor Verification Remarks (Optional):
            </label>
            <Input.TextArea
              rows={3}
              placeholder="e.g. Inspected machine operation under load. Vibration within normal limits. Machine cleared for production."
              value={remarks}
              onChange={e => setRemarks(e.target.value)}
            />
          </div>
        ) : (
          <div style={{ background: 'var(--maint-danger-bg)', border: '1px solid var(--maint-danger-border)', borderRadius: 8, padding: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <strong style={{ color: 'var(--maint-danger-fg-strong)', fontSize: 13 }}>Reason for Returning to Technician:</strong>
              <Button size="small" type="text" onClick={() => setShowRejectForm(false)}>
                Back to Approval
              </Button>
            </div>
            <Input.TextArea
              rows={3}
              placeholder="Specify the defect or incomplete work that requires rework (e.g. Sound still abnormal, oil leak near bearing)..."
              value={rejectionReason}
              onChange={e => setRejectionReason(e.target.value)}
            />
            {!rejectionReason.trim() && (
              <div style={{ color: 'var(--maint-danger-fg)', fontSize: 12, marginTop: 4 }}>
                * Rejection reason is mandatory to return the card for rework.
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
