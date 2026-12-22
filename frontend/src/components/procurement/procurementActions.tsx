import React, { useCallback, useMemo, useState } from 'react';
import { App, Button, Checkbox, Dropdown, Input, Modal, Tooltip, theme } from 'antd';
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
  buildProcurementWhatsAppText,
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

/** Every procurement confirmation / result dialog opens in the viewport center, above other dialogs. */
const CENTERED_DIALOG = { centered: true, zIndex: 2000 } as const;

/**
 * Centered error dialog for a failed procurement action, so the reason is
 * never lost in a toast that disappears.
 */
export function useProcurementErrorDialog() {
  const { modal } = App.useApp();
  return useCallback(
    (title: string, err: unknown, fallback: string) => {
      modal.error({
        ...CENTERED_DIALOG,
        zIndex: 2200,
        title,
        content: apiErrorMessage(err, fallback),
        okText: 'Close',
      });
    },
    [modal],
  );
}

/**
 * OK / Cancel confirmation for every procurement action. Resolves with the
 * optional reason when confirmed, or null when cancelled.
 *
 * When `onConfirm` is given it runs while the dialog stays open (the OK
 * button shows a spinner), and the promise resolves only after it finishes.
 */
export function useProcurementConfirm() {
  const { modal } = App.useApp();
  return useCallback(
    (opts: ConfirmOptions & { onConfirm?: (reason?: string) => Promise<unknown> }) =>
      new Promise<{ reason?: string } | null>((resolve) => {
        let reason = '';
        modal.confirm({
          ...CENTERED_DIALOG,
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
          onOk: async () => {
            const answer = { reason: reason.trim() || undefined };
            if (opts.onConfirm) {
              try {
                await opts.onConfirm(answer.reason);
              } finally {
                // The dialog closes either way; the caller reports the outcome.
                resolve(answer);
              }
              return;
            }
            resolve(answer);
          },
          onCancel: () => resolve(null),
        });
      }),
    [modal],
  );
}

/**
 * Run a status action (Approve, Post, Submit ...) behind an OK / Cancel
 * confirmation, with success / error feedback and a refresh afterwards.
 *
 * The request runs while the centered dialog is still open (OK shows a
 * spinner), so the user always sees that something is happening. A failure
 * opens a centered error dialog with the server's reason.
 */
export function useConfirmedAction() {
  const confirm = useProcurementConfirm();
  const showError = useProcurementErrorDialog();
  const { message } = App.useApp();
  return useCallback(
    async (opts: ConfirmOptions & { run: (reason?: string) => Promise<unknown>; success: string; onDone?: () => void }) => {
      let failure: unknown = null;
      let ran = false;
      const answer = await confirm({
        ...opts,
        onConfirm: async (reason) => {
          ran = true;
          try {
            await opts.run(reason);
          } catch (err) {
            failure = err ?? new Error(`${opts.okText} failed.`);
          }
        },
      });
      if (!answer || !ran) return false;
      if (failure) {
        showError(`${opts.okText} failed`, failure, `${opts.okText} failed. Please try again.`);
        return false;
      }
      message.success(opts.success);
      opts.onDone?.();
      return true;
    },
    [confirm, message, showError],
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
  /** Document actions listed above Cancel / Reopen / Delete in the same menu. Each has its own `onClick`. */
  leadingItems?: NonNullable<MenuProps['items']>;
}

/**
 * "More" menu with Cancel / Reopen / Delete. Regular users only see what the
 * status rules allow; Administrators see every action. Each action asks for
 * OK / Cancel confirmation (with a reason), and when the server reports linked
 * documents it offers an explicit forced reversal as a second confirmation.
 */
export const ProcurementAdminActions: React.FC<AdminActionsProps> = ({
  documentLabel, code, status, endpoint, cancelStatuses = [], deleteStatuses = [],
  reopenStatuses = [], noDelete, query = '', onDone, canCancel = true, canDelete = true, leadingItems = [],
}) => {
  const { isAdmin } = usePermission();
  const confirm = useProcurementConfirm();
  const { message } = App.useApp();
  const showError = useProcurementErrorDialog();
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
            showError('Forced action failed', err2, 'The forced action failed.');
          }
        }
      } else {
        showError(`${verb} failed`, err, `${verb} failed. Please try again.`);
      }
    } finally {
      setBusy(false);
    }
  };

  const statusItems: NonNullable<MenuProps['items']> = [
    ...(showCancel ? [{ key: 'cancel', icon: <StopOutlined />, label: isAdmin && !cancelStatuses.includes(st) ? 'Cancel (Administrator)' : 'Cancel', danger: true }] : []),
    ...(showReopen ? [{ key: 'reopen', icon: <RollbackOutlined />, label: 'Reopen (Administrator)' }] : []),
    ...(showDelete ? [{ key: 'delete', icon: <DeleteOutlined />, label: isAdmin && !deleteStatuses.includes(st) ? 'Delete (Administrator)' : 'Delete', danger: true }] : []),
  ];
  const items: NonNullable<MenuProps['items']> = [
    ...leadingItems,
    ...(leadingItems.length && statusItems.length ? [{ type: 'divider' as const, key: 'status-divider' }] : []),
    ...statusItems,
  ];
  if (!items.length) return null;
  return (
    <Dropdown
      trigger={['click']}
      menu={{ items, onClick: ({ key }) => { if (key === 'cancel' || key === 'reopen' || key === 'delete') void run(key); } }}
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
  const { token } = theme.useToken();
  const [busy, setBusy] = useState<string | null>(null);
  const [waPreviewDoc, setWaPreviewDoc] = useState<ProcurementDocument | null>(null);
  const [waIncludeRates, setWaIncludeRates] = useState<boolean>(false);

  const waPreviewText = useMemo(
    () => (waPreviewDoc ? buildProcurementWhatsAppText(waPreviewDoc, { includeRates: waIncludeRates }) : ''),
    [waPreviewDoc, waIncludeRates],
  );

  const go = async (kind: 'print' | 'pdf' | 'whatsapp') => {
    setBusy(kind);
    try {
      const doc = await load();
      if (kind === 'print') printProcurementDocument(doc);
      else if (kind === 'pdf') downloadProcurementPdf(doc);
      else {
        setWaIncludeRates(false);
        setWaPreviewDoc(doc);
      }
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
      <Modal
        centered
        open={Boolean(waPreviewDoc)}
        onCancel={() => setWaPreviewDoc(null)}
        width={560}
        title={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <WhatsAppOutlined style={{ color: token.colorSuccess, fontSize: 18 }} />
            <span style={{ fontWeight: 700, color: token.colorText }}>
              Share {waPreviewDoc?.docType || 'Document'} on WhatsApp
            </span>
          </div>
        }
        footer={[
          <Button key="cancel" onClick={() => setWaPreviewDoc(null)}>
            Cancel
          </Button>,
          <Button
            key="send"
            type="primary"
            icon={<WhatsAppOutlined />}
            onClick={() => {
              if (!waPreviewDoc) return;
              shareProcurementWhatsApp(waPreviewDoc, {
                includeRates: waIncludeRates,
                customText: waPreviewText,
              });
              setWaPreviewDoc(null);
            }}
            style={{
              backgroundColor: token.colorSuccess,
              borderColor: token.colorSuccess,
              color: token.colorTextLightSolid,
              fontWeight: 600,
            }}
          >
            Send to WhatsApp
          </Button>,
        ]}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          <Checkbox
            checked={waIncludeRates}
            onChange={(e) => setWaIncludeRates(e.target.checked)}
            style={{ fontWeight: 600 }}
          >
            Include Unit Rates &amp; Total Amount
          </Checkbox>
          <pre
            style={{
              margin: 0,
              padding: '12px 14px',
              borderRadius: 8,
              background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`,
              color: token.colorText,
              fontSize: 12.5,
              lineHeight: 1.5,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 340,
              overflowY: 'auto',
              fontFamily: 'inherit',
            }}
          >
            {waPreviewText}
          </pre>
        </div>
      </Modal>
    </>
  );
};
