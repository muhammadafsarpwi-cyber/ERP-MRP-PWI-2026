import React, { useCallback, useState } from 'react';
import { App, Button, Dropdown, Input, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import {
  DeleteOutlined,
  FilePdfOutlined,
  MoreOutlined,
  PrinterOutlined,
  RollbackOutlined,
  StopOutlined,
  WhatsAppOutlined,
} from '@ant-design/icons';
import apiService from '../../services/api';
import { usePermission } from '../../hooks/usePermission';
import {
  ProcurementDocument,
  downloadProcurementPdf,
  printProcurementDocument,
  shareProcurementWhatsApp,
} from '../../utils/procurementDocExport';

/** Backend message of a failed request (falls back to a readable default). */
export function apiErrorMessage(err: any, fallback: string): string {
  const raw = err?.response?.data?.message;
  if (Array.isArray(raw)) return raw.join('; ');
  if (raw) return String(raw);
  return err?.message && err.message !== 'Network Error' ? err.message : fallback;
}

export interface ConfirmOptions {
  title: string;
  content: React.ReactNode;
  okText: string;
  danger?: boolean;
  /** Ask for an optional reason (stored in the audit trail). */
  withReason?: boolean;
}

/**
 * OK / Cancel confirmation for every procurement action. Resolves with the
 * optional reason when confirmed, or null when cancelled.
 */
export function useProcurementConfirm() {
  const { modal } = App.useApp();
  return useCallback(
    (opts: ConfirmOptions) =>
      new Promise<{ reason?: string } | null>((resolve) => {
        let reason = '';
        modal.confirm({
          title: opts.title,
          okText: opts.okText,
          cancelText: 'Cancel',
          okButtonProps: { danger: opts.danger },
          content: (
            <div>
              <div style={{ marginBottom: opts.withReason ? 10 : 0 }}>{opts.content}</div>
              {opts.withReason && (
                <Input.TextArea
                  rows={2}
                  maxLength={500}
                  placeholder="Reason (recorded in the audit trail)"
                  onChange={(e) => {
                    reason = e.target.value;
                  }}
                />
              )}
            </div>
          ),
          onOk: () => resolve({ reason: reason.trim() || undefined }),
          onCancel: () => resolve(null),
        });
      }),
    [modal],
  );
}

/**
 * Run a status action (Approve, Post, Submit ...) behind an OK / Cancel
 * confirmation, with success / error feedback and a refresh afterwards.
 */
export function useConfirmedAction() {
  const confirm = useProcurementConfirm();
  const { message } = App.useApp();
  return useCallback(
    async (opts: ConfirmOptions & { run: (reason?: string) => Promise<unknown>; success: string; onDone?: () => void }) => {
      const answer = await confirm(opts);
      if (!answer) return false;
      try {
        await opts.run(answer.reason);
        message.success(opts.success);
        opts.onDone?.();
        return true;
      } catch (err) {
        message.error(apiErrorMessage(err, `${opts.okText} failed. Please try again.`));
        return false;
      }
    },
    [confirm, message],
  );
}

const FORCE_HINT = /forced (cancellation|delete)|Confirm a forced/i;

export interface AdminActionsProps {
  /** e.g. "Purchase order". */
  documentLabel: string;
  /** Full document number shown in the confirmation. */
  code: string;
  status: string;
  /** API base for this document, e.g. `/procurement/orders/${id}`. */
  endpoint: string;
  /** Statuses in which a regular user may cancel (Administrators: any non-cancelled status). */
  cancelStatuses?: string[];
  /** Statuses in which a regular user may delete (Administrators: any status). */
  deleteStatuses?: string[];
  /** Statuses an Administrator may reopen from. Empty = no reopen. */
  reopenStatuses?: string[];
  /** Hide the Delete action entirely (e.g. documents that are only cancelled). */
  noDelete?: boolean;
  /** Extra query string for the endpoint (e.g. `?companyId=`). */
  query?: string;
  onDone: () => void;
  canCancel?: boolean;
  canDelete?: boolean;
}

/**
 * "More" menu with Cancel / Reopen / Delete. Regular users only see what the
 * status rules allow; Administrators see every action. Each action asks for
 * OK / Cancel confirmation (with a reason), and when the server reports linked
 * documents it offers an explicit forced reversal as a second confirmation.
 */
export const ProcurementAdminActions: React.FC<AdminActionsProps> = ({
  documentLabel, code, status, endpoint, cancelStatuses = [], deleteStatuses = [],
  reopenStatuses = [], noDelete, query = '', onDone, canCancel = true, canDelete = true,
}) => {
  const { isAdmin } = usePermission();
  const confirm = useProcurementConfirm();
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const st = String(status || '').toUpperCase();

  const showCancel = canCancel && st !== 'CANCELLED' && (isAdmin || cancelStatuses.includes(st));
  const showReopen = isAdmin && reopenStatuses.includes(st);
  const showDelete = canDelete && !noDelete && (isAdmin || deleteStatuses.includes(st));

  const execute = async (kind: 'cancel' | 'reopen' | 'delete', reason?: string, force = false): Promise<void> => {
    if (kind === 'delete') {
      const sep = query ? '&' : '?';
      await apiService.delete(`${endpoint}${query}${force ? `${sep}force=true` : ''}`);
    } else {
      await apiService.patch(`${endpoint}/${kind}${query}`, { reason, force: force || undefined });
    }
  };

  const run = async (kind: 'cancel' | 'reopen' | 'delete') => {
    const verb = kind === 'cancel' ? 'Cancel' : kind === 'reopen' ? 'Reopen' : 'Delete';
    const answer = await confirm({
      title: `${verb} ${documentLabel.toLowerCase()} ${code}?`,
      content:
        kind === 'delete'
          ? 'This permanently removes the document. This action cannot be undone.'
          : kind === 'reopen'
            ? 'The document returns to an editable status so it can be corrected and processed again.'
            : 'The document will be cancelled. Any stock, purchase order and accounting effects it posted are reversed.',
      okText: kind === 'delete' ? 'Delete' : kind === 'reopen' ? 'Reopen' : 'Cancel Document',
      danger: kind !== 'reopen',
      withReason: true,
    });
    if (!answer) return;
    setBusy(true);
    try {
      await execute(kind, answer.reason);
      message.success(`${documentLabel} ${code} ${kind === 'cancel' ? 'cancelled' : kind === 'reopen' ? 'reopened' : 'deleted'}.`);
      onDone();
    } catch (err) {
      const msg = apiErrorMessage(err, `${verb} failed. Please try again.`);
      if (isAdmin && FORCE_HINT.test(msg)) {
        const forced = await confirm({
          title: `Force ${kind === 'delete' ? 'delete' : 'cancellation'} of ${code}?`,
          content: (
            <div>
              <p style={{ marginBottom: 6 }}>{msg}</p>
              <p style={{ margin: 0, fontWeight: 600 }}>
                Linked documents will be reversed or detached in one transaction, and the action is recorded in the audit trail.
              </p>
            </div>
          ),
          okText: `Force ${kind === 'delete' ? 'Delete' : 'Cancellation'}`,
          danger: true,
        });
        if (forced) {
          try {
            await execute(kind, answer.reason, true);
            message.success(`${documentLabel} ${code} ${kind === 'delete' ? 'deleted' : 'cancelled'}; linked documents reversed.`);
            onDone();
          } catch (err2) {
            message.error(apiErrorMessage(err2, 'The forced action failed.'));
          }
        }
      } else {
        message.error(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const items: MenuProps['items'] = [
    ...(showCancel ? [{ key: 'cancel', icon: <StopOutlined />, label: isAdmin && !cancelStatuses.includes(st) ? 'Cancel (Administrator)' : 'Cancel', danger: true }] : []),
    ...(showReopen ? [{ key: 'reopen', icon: <RollbackOutlined />, label: 'Reopen (Administrator)' }] : []),
    ...(showDelete ? [{ key: 'delete', icon: <DeleteOutlined />, label: isAdmin && !deleteStatuses.includes(st) ? 'Delete (Administrator)' : 'Delete', danger: true }] : []),
  ];
  if (!items.length) return null;
  return (
    <Dropdown
      trigger={['click']}
      menu={{ items, onClick: ({ key }) => void run(key as 'cancel' | 'reopen' | 'delete') }}
    >
      <Tooltip title="More actions">
        <Button size="small" icon={<MoreOutlined />} loading={busy} aria-label={`More actions for ${code}`} />
      </Tooltip>
    </Dropdown>
  );
};

/**
 * Print / PDF / WhatsApp for one document. `load` builds the complete
 * document (usually by fetching the detail endpoint, so lines are included).
 */
export const ProcurementDocActions: React.FC<{
  load: () => Promise<ProcurementDocument>;
  size?: 'small' | 'middle';
  /** Hide Print when the screen already has its own print layout. */
  hidePrint?: boolean;
  /** Hide WhatsApp when the screen already has its own WhatsApp template. */
  hideWhatsApp?: boolean;
}> = ({ load, size = 'small', hidePrint, hideWhatsApp }) => {
  const { message } = App.useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const go = async (kind: 'print' | 'pdf' | 'whatsapp') => {
    setBusy(kind);
    try {
      const doc = await load();
      if (kind === 'print') printProcurementDocument(doc);
      else if (kind === 'pdf') downloadProcurementPdf(doc);
      else shareProcurementWhatsApp(doc);
    } catch (err) {
      message.error(apiErrorMessage(err, 'The document could not be prepared.'));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {!hidePrint && (
        <Tooltip title="Print">
          <Button size={size} icon={<PrinterOutlined />} loading={busy === 'print'} onClick={() => go('print')} aria-label="Print" />
        </Tooltip>
      )}
      <Tooltip title="Download PDF">
        <Button size={size} icon={<FilePdfOutlined />} loading={busy === 'pdf'} onClick={() => go('pdf')} aria-label="Download PDF" />
      </Tooltip>
      {!hideWhatsApp && (
        <Tooltip title="Share on WhatsApp">
          <Button size={size} icon={<WhatsAppOutlined />} loading={busy === 'whatsapp'} onClick={() => go('whatsapp')} aria-label="Share on WhatsApp" />
        </Tooltip>
      )}
    </>
  );
};
