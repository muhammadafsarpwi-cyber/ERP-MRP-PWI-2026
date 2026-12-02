import React from 'react';
import { Input, Modal, Typography } from 'antd';

/** Minimum length of a reason (matches the backend). */
export const MIN_REASON_LENGTH = 5;

export interface AskReasonOptions {
  title: string;
  /** Explanation shown above the reason box. */
  description?: React.ReactNode;
  /** Optional warning line (e.g. the server message). */
  warning?: React.ReactNode;
  okText?: string;
  danger?: boolean;
  placeholder?: string;
}

/**
 * OK / Cancel modal that asks for a mandatory reason (at least 5 characters).
 * Resolves with the trimmed reason, or null when the user cancels.
 */
export function askReason(options: AskReasonOptions): Promise<string | null> {
  let reason = '';
  return new Promise((resolve) => {
    Modal.confirm({
      title: options.title,
      width: 560,
      okText: options.okText || 'Confirm',
      cancelText: 'Cancel',
      okButtonProps: { danger: options.danger !== false },
      content: (
        <div>
          {options.warning && (
            <Typography.Paragraph type="warning" style={{ marginBottom: 8 }}>
              {options.warning}
            </Typography.Paragraph>
          )}
          {options.description && (
            <Typography.Paragraph style={{ marginBottom: 8 }}>{options.description}</Typography.Paragraph>
          )}
          <Input.TextArea
            rows={3}
            maxLength={500}
            placeholder={options.placeholder || `Reason (at least ${MIN_REASON_LENGTH} characters)`}
            onChange={(e) => {
              reason = e.target.value;
            }}
          />
        </div>
      ),
      onOk: () => {
        if (reason.trim().length < MIN_REASON_LENGTH) {
          Modal.error({ title: 'Reason required', content: `Enter a reason of at least ${MIN_REASON_LENGTH} characters.` });
          return Promise.reject(new Error('Reason too short'));
        }
        resolve(reason.trim());
        return Promise.resolve();
      },
      onCancel: () => resolve(null),
    });
  });
}
