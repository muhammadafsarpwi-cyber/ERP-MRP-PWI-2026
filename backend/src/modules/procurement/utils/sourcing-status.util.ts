/**
 * The original status checks predate RFQ awards and quotation cancellation, so
 * PostgreSQL rejected 'AWARDED' and 'CANCELLED' and every award failed. Each
 * statement only widens its check, and does nothing once the check is current.
 */
const widenStatusCheck = (table: string, added: string, statuses: string[]) => `
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = '${table}'::regclass AND conname = '${table}_status_check'
        AND pg_get_constraintdef(oid) NOT LIKE '%''${added}''%'
    ) THEN
      ALTER TABLE ${table}
        DROP CONSTRAINT ${table}_status_check,
        ADD CONSTRAINT ${table}_status_check CHECK (status IN (${statuses.map((s) => `'${s}'`).join(', ')}));
    END IF;
  END $$
`;

export const SOURCING_STATUS_CHECK_SQL = [
  widenStatusCheck('request_for_quotations', 'AWARDED',
    ['DRAFT', 'SENT', 'PARTIAL_RESPONSE', 'RESPONSE_RECEIVED', 'EVALUATED', 'AWARDED', 'CLOSED', 'CANCELLED']),
  widenStatusCheck('quotations', 'CANCELLED',
    ['DRAFT', 'RECEIVED', 'EVALUATED', 'SELECTED', 'REJECTED', 'EXPIRED', 'CANCELLED']),
];
