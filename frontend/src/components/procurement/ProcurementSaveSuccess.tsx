import React, { useEffect } from 'react';
import { Modal, Tag, theme } from 'antd';
import { getLogoUrl } from '../../utils/printTemplates';

/** How long the success pop-up stays on screen before closing itself. */
export const SAVE_SUCCESS_AUTO_CLOSE_MS = 2200;

export interface SaveSuccessDetail {
  label: string;
  value: React.ReactNode;
}

export interface ProcurementSaveSuccessProps {
  open: boolean;
  /** e.g. "Purchase Requisition Saved Successfully". */
  title: string;
  /** e.g. "PR #" or "PO #". */
  referenceLabel: string;
  referenceNumber: string;
  details?: SaveSuccessDetail[];
  onClose: () => void;
  autoCloseMs?: number;
}

const CHECK_CSS = `
@keyframes pwi-save-ok-circle { from { stroke-dashoffset: 166; } to { stroke-dashoffset: 0; } }
@keyframes pwi-save-ok-check { from { stroke-dashoffset: 48; } to { stroke-dashoffset: 0; } }
@keyframes pwi-save-ok-pop { 0% { transform: scale(.6); opacity: 0; } 70% { transform: scale(1.06); opacity: 1; } 100% { transform: scale(1); } }
@keyframes pwi-save-ok-bar { from { transform: scaleX(1); } to { transform: scaleX(0); } }
`;

/**
 * Centered branded success pop-up (company logo + green checkmark) that
 * closes itself after a short delay; no OK click is needed.
 */
const ProcurementSaveSuccess: React.FC<ProcurementSaveSuccessProps> = ({
  open, title, referenceLabel, referenceNumber, details = [], onClose,
  autoCloseMs = SAVE_SUCCESS_AUTO_CLOSE_MS,
}) => {
  const { token } = theme.useToken();

  useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(onClose, autoCloseMs);
    return () => window.clearTimeout(timer);
  }, [open, autoCloseMs, onClose]);

  return (
    <Modal
      centered
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={420}
      zIndex={2100}
      destroyOnClose
      styles={{ body: { padding: 0 } }}
    >
      <style>{CHECK_CSS}</style>
      <div
        role="status"
        aria-live="polite"
        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 12, padding: '12px 8px 4px' }}
      >
        <img
          src={getLogoUrl()}
          alt="Company logo"
          style={{ height: 48, width: 'auto', objectFit: 'contain' }}
          onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
        />
        <svg
          width="72"
          height="72"
          viewBox="0 0 52 52"
          aria-hidden="true"
          style={{ animation: 'pwi-save-ok-pop .45s ease-out both' }}
        >
          <circle
            cx="26" cy="26" r="25" fill={token.colorSuccessBg} stroke={token.colorSuccess} strokeWidth="2"
            strokeDasharray="166" style={{ animation: 'pwi-save-ok-circle .6s ease-out forwards' }}
          />
          <path
            d="M14 27 l8 8 l16 -17" fill="none" stroke={token.colorSuccess} strokeWidth="4"
            strokeLinecap="round" strokeLinejoin="round" strokeDasharray="48" strokeDashoffset="48"
            style={{ animation: 'pwi-save-ok-check .35s .45s ease-out forwards' }}
          />
        </svg>
        <div style={{ fontSize: 17, fontWeight: 800, color: token.colorText }}>{title}</div>
        <Tag
          color="success"
          style={{ fontSize: 14, fontWeight: 800, fontFamily: 'monospace', padding: '4px 14px', borderRadius: 6, margin: 0 }}
        >
          {referenceLabel}: {referenceNumber}
        </Tag>
        {details.length > 0 && (
          <div
            style={{
              width: '100%', textAlign: 'left', padding: '10px 14px', borderRadius: token.borderRadiusLG,
              background: token.colorFillAlter, border: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: token.colorText,
            }}
          >
            {details.map((d) => (
              <div key={d.label}>
                <span style={{ color: token.colorTextSecondary }}>{d.label}: </span>
                <strong>{d.value}</strong>
              </div>
            ))}
          </div>
        )}
        <div style={{ width: '100%', height: 3, borderRadius: 2, background: token.colorFillSecondary, overflow: 'hidden' }}>
          <div
            key={referenceNumber}
            style={{
              height: '100%', background: token.colorSuccess, transformOrigin: 'left',
              animation: `pwi-save-ok-bar ${autoCloseMs}ms linear forwards`,
            }}
          />
        </div>
      </div>
    </Modal>
  );
};

export default ProcurementSaveSuccess;
