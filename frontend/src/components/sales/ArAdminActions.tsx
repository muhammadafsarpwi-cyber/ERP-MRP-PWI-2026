import React, { useState } from 'react';
import { App, Button, Dropdown, Input, Tooltip, Typography } from 'antd';
import type { MenuProps } from 'antd';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';

/** Minimum reason length, matching the backend rule. */
export const MIN_AR_REASON_LENGTH = 5;

export interface ArAdminAction {
  key: string;
  /** Menu label, e.g. "Reverse Receipt". */
  label: string;
  icon?: React.ReactNode;
  /** Confirmation modal title. */
  title: string;
  /** What will happen, shown in the confirmation modal. */
  description: React.ReactNode;
  okText: string;
  danger?: boolean;
  method: 'patch' | 'delete';
  /** API path; for DELETE the reason is sent as a query parameter. */
  path: string;
  /** Offer a forced cascade when the server answers CASCADE_REVERSAL_REQUIRED. */
  supportsForce?: boolean;
  success: string;
}

function errorMessage(err: any, fallback: string): string {
  const raw = err?.response?.data?.message;
  if (Array.isArray(raw)) return raw.join('; ');
  if (raw && typeof raw === 'object' && raw.message) return String(raw.message);
  if (raw) return String(raw);
  return fallback;
}

function isCascadeConflict(err: any): boolean {
  const data = err?.response?.data;
  return (
    err?.response?.status === 409 &&
    (data?.code === 'CASCADE_REVERSAL_REQUIRED' || data?.message?.code === 'CASCADE_REVERSAL_REQUIRED' ||
      /forced cascade/i.test(String(data?.message ?? '')))
  );
}

/**
 * Administrator-only menu of AR reversal actions (Reverse / Cancel / Delete /
 * Reopen). Hidden for everyone else. Every action asks for OK / Cancel
 * confirmation with a mandatory reason that is stored in the audit trail.
 */
export const ArAdminActions: React.FC<{
  documentLabel: string;
  code: string;
  actions: ArAdminAction[];
  onDone: () => void;
}> = ({ documentLabel, code, actions, onDone }) => {
  const { isAdmin } = usePermission();
  const { modal, message } = App.useApp();
  const [busy, setBusy] = useState(false);

  if (!isAdmin || actions.length === 0) return null;

  const send = async (action: ArAdminAction, reason: string, force: boolean) => {
    if (action.method === 'delete') {
      const sep = action.path.includes('?') ? '&' : '?';
      const q = `reason=${encodeURIComponent(reason)}${force ? '&force=true' : ''}`;
      return apiService.delete(`${action.path}${sep}${q}`);
    }
    return apiService.patch(action.path, { reason, force: force || undefined });
  };

  const askReason = (action: ArAdminAction) =>
    new Promise<string | null>((resolve) => {
      let reason = '';
      modal.confirm({
        title: action.title,
        okText: action.okText,
        cancelText: 'Cancel',
        okButtonProps: { danger: action.danger },
        width: 520,
        content: (
          <div>
            <div style={{ marginBottom: 10 }}>{action.description}</div>
            <Typography.Text strong>Reason (required)</Typography.Text>
            <Input.TextArea
              rows={3}
              maxLength={500}
              style={{ marginTop: 4 }}
              placeholder={`Enter at least ${MIN_AR_REASON_LENGTH} characters. The reason is recorded in the audit trail.`}
              onChange={(e) => {
                reason = e.target.value;
              }}
            />
          </div>
        ),
        onOk: () => {
          if (reason.trim().length < MIN_AR_REASON_LENGTH) {
            message.error(`Please enter a reason of at least ${MIN_AR_REASON_LENGTH} characters.`);
            return Promise.reject(new Error('reason required'));
          }
          resolve(reason.trim());
          return undefined;
        },
        onCancel: () => resolve(null),
      });
    });

  const confirmForce = (action: ArAdminAction, detail: string) =>
    new Promise<boolean>((resolve) => {
      modal.confirm({
        title: `Confirm forced cascade reversal of ${code}?`,
        okText: 'Force Reversal',
        cancelText: 'Cancel',
        okButtonProps: { danger: true },
        width: 560,
        content: (
          <div>
            <p style={{ marginBottom: 6 }}>{detail}</p>
            <p style={{ margin: 0, fontWeight: 600 }}>
              Linked payments and credit notes are reversed in the same transaction. This action is recorded in the audit trail.
            </p>
          </div>
        ),
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });

  const run = async (action: ArAdminAction) => {
    const reason = await askReason(action);
    if (!reason) return;
    setBusy(true);
    try {
      await send(action, reason, false);
      message.success(action.success);
      onDone();
    } catch (err) {
      if (action.supportsForce && isCascadeConflict(err)) {
        const ok = await confirmForce(action, errorMessage(err, 'This document has linked payments or credit notes.'));
        if (ok) {
          try {
            await send(action, reason, true);
            message.success(`${action.success} Linked payments and credit notes were reversed.`);
            onDone();
          } catch (err2) {
            message.error(errorMessage(err2, 'The forced reversal failed.'));
          }
        }
      } else {
        message.error(errorMessage(err, `${action.label} failed. Please try again.`));
      }
    } finally {
      setBusy(false);
    }
  };

  const items: MenuProps['items'] = actions.map((a) => ({
    key: a.key,
    label: a.label,
    icon: a.icon,
    danger: a.danger,
    onClick: () => void run(a),
  }));

  return (
    <Dropdown menu={{ items }} trigger={['click']} disabled={busy}>
      <Tooltip title={`Administrator actions for ${documentLabel.toLowerCase()} ${code}`}>
        <Button size="small" loading={busy} icon={<SafetyCertificateOutlined />} />
      </Tooltip>
    </Dropdown>
  );
};

export default ArAdminActions;
