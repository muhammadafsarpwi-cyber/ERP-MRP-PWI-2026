import React, { useEffect, useRef } from 'react';
import { Alert, Button, Modal, Spin, Typography, theme } from 'antd';
import { CheckOutlined, ExclamationCircleOutlined } from '@ant-design/icons';
import { getCompanyLogoUrl, getCompanyName, useCompanyProfile } from '../../utils/companyProfile';

export type BrandedSavePhase = 'idle' | 'confirm' | 'saving' | 'success' | 'error';

export interface BrandedSaveSummaryRow {
  label: string;
  value: React.ReactNode;
}

export interface BrandedSaveModalProps {
  phase: BrandedSavePhase;
  /** Confirmation title, e.g. "Save WhatsApp Settings?" */
  confirmTitle: string;
  confirmDescription?: React.ReactNode;
  summaryRows?: BrandedSaveSummaryRow[];
  confirmText?: string;
  savingText?: string;
  successTitle?: string;
  successMessage?: string;
  errorMessage?: string;
  /** Milliseconds before the success pop-up closes itself (0 disables). */
  autoCloseMs?: number;
  onConfirm: () => void;
  /** Closes the modal (Go Back, OK, Esc, or auto-close). */
  onClose: () => void;
}

/**
 * Unified Settings save experience:
 *  1. centered confirmation before anything is written,
 *  2. saving spinner,
 *  3. branded success pop-up (company logo + green check) that closes itself,
 *  4. error state that shows the server's own message.
 */
const BrandedSaveModal: React.FC<BrandedSaveModalProps> = ({
  phase,
  confirmTitle,
  confirmDescription,
  summaryRows = [],
  confirmText = 'Confirm & Save',
  savingText = 'Saving…',
  successTitle = 'Saved Successfully',
  successMessage,
  errorMessage,
  autoCloseMs = 2200,
  onConfirm,
  onClose,
}) => {
  const { token } = theme.useToken();
  // Re-render when the logo / name changes (e.g. right after saving the company profile).
  useCompanyProfile();

  // Keep the latest onClose without restarting the auto-close timer on every render.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (phase !== 'success' || !autoCloseMs) return undefined;
    const timer = window.setTimeout(() => onCloseRef.current(), autoCloseMs);
    return () => window.clearTimeout(timer);
  }, [phase, autoCloseMs]);

  const open = phase !== 'idle';
  const closable = phase !== 'saving';

  let body: React.ReactNode = null;
  let footer: React.ReactNode = null;

  if (phase === 'confirm') {
    body = (
      <div style={{ textAlign: 'center' }}>
        <ExclamationCircleOutlined style={{ fontSize: 40, color: token.colorWarning }} />
        <Typography.Title level={4} style={{ marginTop: token.marginSM, marginBottom: token.marginXS }}>
          {confirmTitle}
        </Typography.Title>
        {confirmDescription && (
          <Typography.Paragraph type="secondary" style={{ marginBottom: token.margin }}>
            {confirmDescription}
          </Typography.Paragraph>
        )}
        {summaryRows.length > 0 && (
          <div
            style={{
              textAlign: 'left',
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusLG,
              padding: `${token.paddingSM}px ${token.padding}px`,
            }}
          >
            {summaryRows.map((row) => (
              <div
                key={row.label}
                style={{ display: 'flex', justifyContent: 'space-between', gap: token.margin, padding: `${token.paddingXXS}px 0` }}
              >
                <Typography.Text type="secondary">{row.label}</Typography.Text>
                <Typography.Text strong style={{ textAlign: 'right' }}>
                  {row.value}
                </Typography.Text>
              </div>
            ))}
          </div>
        )}
      </div>
    );
    footer = (
      <div style={{ display: 'flex', justifyContent: 'center', gap: token.marginSM }}>
        <Button onClick={onClose}>Go Back</Button>
        <Button type="primary" onClick={onConfirm} data-testid="branded-save-confirm">
          {confirmText}
        </Button>
      </div>
    );
  } else if (phase === 'saving') {
    body = (
      <div style={{ textAlign: 'center', padding: `${token.paddingLG}px 0` }}>
        <Spin size="large" />
        <Typography.Paragraph style={{ marginTop: token.margin, marginBottom: 0 }}>{savingText}</Typography.Paragraph>
      </div>
    );
  } else if (phase === 'success') {
    body = (
      <div style={{ textAlign: 'center', padding: `${token.paddingSM}px 0` }} data-testid="branded-save-success">
        <div style={{ position: 'relative', width: 96, height: 96, margin: '0 auto' }}>
          <img
            src={getCompanyLogoUrl()}
            alt={getCompanyName()}
            style={{ width: 96, height: 96, objectFit: 'contain' }}
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
            }}
          />
          <span
            aria-hidden="true"
            style={{
              position: 'absolute',
              right: -6,
              bottom: -6,
              width: 36,
              height: 36,
              borderRadius: '50%',
              background: token.colorSuccess,
              color: token.colorTextLightSolid,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: token.boxShadowSecondary,
              border: `3px solid ${token.colorBgElevated}`,
            }}
          >
            <CheckOutlined style={{ fontSize: 18 }} />
          </span>
        </div>
        <Typography.Title level={4} style={{ marginTop: token.margin, marginBottom: token.marginXXS, color: token.colorSuccess }}>
          {successTitle}
        </Typography.Title>
        {successMessage && (
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            {successMessage}
          </Typography.Paragraph>
        )}
      </div>
    );
    footer = (
      <div style={{ display: 'flex', justifyContent: 'center' }}>
        <Button type="primary" onClick={onClose}>
          OK
        </Button>
      </div>
    );
  } else if (phase === 'error') {
    body = (
      <div style={{ padding: `${token.paddingXS}px 0` }}>
        <Alert
          type="error"
          showIcon
          message="The settings were not saved"
          description={errorMessage || 'The server did not accept the change. Please try again.'}
        />
      </div>
    );
    footer = (
      <div style={{ display: 'flex', justifyContent: 'center', gap: token.marginSM }}>
        <Button onClick={onClose}>Close</Button>
        <Button type="primary" onClick={onConfirm}>
          Try Again
        </Button>
      </div>
    );
  }

  return (
    <Modal
      open={open}
      centered
      width={phase === 'confirm' ? 480 : 400}
      closable={closable}
      maskClosable={closable}
      keyboard={closable}
      onCancel={closable ? onClose : undefined}
      footer={footer}
      destroyOnClose
    >
      {body}
    </Modal>
  );
};

/** Turns an axios / API error into the server's own message. */
export function serverErrorMessage(err: any, fallback = 'The server could not save the change.'): string {
  const data = err?.response?.data;
  const msg = data?.message ?? data?.error ?? err?.message;
  if (Array.isArray(msg)) return msg.join(' ');
  return typeof msg === 'string' && msg.trim() ? msg : fallback;
}

export default BrandedSaveModal;
