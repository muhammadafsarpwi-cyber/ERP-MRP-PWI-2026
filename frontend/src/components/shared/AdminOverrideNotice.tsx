import React from 'react';
import { Alert } from 'antd';

/**
 * Shared wording for the "Admin Override Mode" banner shown when an
 * Administrator edits a Sales document that is no longer a draft.
 *
 * The backend enforces the same rule (Administrator / Super Administrator
 * role only) and writes an ADMIN_OVERRIDE_EDIT row to `activity_logs` on save.
 */
export const AdminOverrideNotice: React.FC<{ status?: string | null; restriction?: React.ReactNode }> = ({
  status,
  restriction,
}) => {
  const label = String(status || '')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    <div style={{ lineHeight: 1.55 }}>
      <div>
        You are editing a document that is already <strong>{label || 'past draft'}</strong>. Saving recalculates
        totals, fulfillment balances (ordered and shipped quantities), and the customer ledger and stock ledger
        impacts this document has already posted.
      </div>
      {restriction ? <div style={{ marginTop: 4 }}>{restriction}</div> : null}
      <div style={{ marginTop: 4 }}>
        An <code>ADMIN_OVERRIDE_EDIT</code> entry is recorded in the activity log with your name and the changes.
      </div>
    </div>
  );
};

/** Amber banner wrapper; renders nothing for drafts. */
export const AdminOverrideBanner: React.FC<{
  show: boolean;
  status?: string | null;
  restriction?: React.ReactNode;
  style?: React.CSSProperties;
}> = ({ show, status, restriction, style }) => {
  if (!show) return null;
  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 14, ...style }}
      message="Admin Override Mode"
      description={<AdminOverrideNotice status={status} restriction={restriction} />}
    />
  );
};

export default AdminOverrideBanner;
