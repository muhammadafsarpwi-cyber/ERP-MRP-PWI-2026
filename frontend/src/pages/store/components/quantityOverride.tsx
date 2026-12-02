import React from 'react';
import { Input, Typography } from 'antd';
import type { ModalStaticFunctions } from 'antd/es/modal/confirm';

/** Minimum length of an Administrator override reason (matches the backend). */
export const MIN_OVERRIDE_REASON = 5;

/** Marker the backend adds when an Administrator may post beyond a quantity limit (M2 / M3). */
const OVERRIDE_MARKER = 'An Administrator can post it with an override reason.';

export const isQuantityOverrideError = (message: string): boolean => message.includes(OVERRIDE_MARKER);

/**
 * Asks an Administrator to confirm posting beyond a quantity limit and to give
 * a reason. Resolves with the reason, or null when the Administrator cancels.
 */
export function askQuantityOverride(
  modal: Omit<ModalStaticFunctions, 'warn'>,
  documentLabel: string,
  serverMessage: string,
): Promise<string | null> {
  const detail = serverMessage.replace(OVERRIDE_MARKER, '').trim();
  let reason = '';
  return new Promise((resolve) => {
    modal.confirm({
      title: `Post ${documentLabel} beyond the quantity limit?`,
      width: 560,
      okText: 'Post with Override',
      cancelText: 'Cancel',
      okButtonProps: { danger: true },
      content: (
        <div>
          <Typography.Paragraph type="warning" style={{ marginBottom: 8 }}>
            {detail}
          </Typography.Paragraph>
          <Typography.Paragraph style={{ marginBottom: 8 }}>
            As an Administrator you can post it anyway. The override and your reason are recorded in the audit trail.
          </Typography.Paragraph>
          <Input.TextArea
            rows={3}
            maxLength={500}
            placeholder={`Reason (at least ${MIN_OVERRIDE_REASON} characters)`}
            onChange={(e) => {
              reason = e.target.value;
            }}
          />
        </div>
      ),
      onOk: () => {
        if (reason.trim().length < MIN_OVERRIDE_REASON) {
          return Promise.reject(new Error(`Enter a reason of at least ${MIN_OVERRIDE_REASON} characters.`));
        }
        resolve(reason.trim());
        return Promise.resolve();
      },
      onCancel: () => resolve(null),
    });
  });
}
