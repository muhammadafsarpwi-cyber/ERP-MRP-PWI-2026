import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Form, Modal, theme } from 'antd';
import dayjs from 'dayjs';
import './jobCardSheet.css';

/** Role of a job card technician row that holds a typed name (external mechanic) instead of a master link. */
export const EXTERNAL_TECHNICIAN_ROLE = 'EXTERNAL';

/** Display format for manually entered job card action times. */
export const JOB_CARD_DATE_TIME_FORMAT = 'DD/MM/YYYY HH:mm';

/** How far ahead of the current time an action time may be (keep in step with the backend job card service). */
export const ACTION_TIME_FUTURE_TOLERANCE_MINUTES = 60;

const userName = (u: any) => {
  if (!u) return '';
  const full = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
  return u.displayName || u.fullName || full || u.username || u.email || '';
};

/** Name of an assigned technician row: master name, typed external name, or linked ERP user. */
export function jobCardTechnicianName(row: any): string {
  if (!row) return 'Technician';
  if (row.role === EXTERNAL_TECHNICIAN_ROLE) return String(row.remarks || '').trim() || 'External Mechanic';
  return row.technician?.technicianName || row.technicianName || userName(row.technicianUser) || 'Technician';
}

export const isExternalTechnicianRow = (row: any) => row?.role === EXTERNAL_TECHNICIAN_ROLE;

/** Typed technician names are trimmed, single-spaced and capped at 100 characters. */
export const cleanTechnicianName = (raw: string) => String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);

/** Text of a unit of measure that may arrive as a code string or as a Uom record ({ code, symbol, name, ... }). */
export const unitText = (uom: unknown): string => {
  if (uom == null) return '';
  if (typeof uom === 'object') {
    const u = uom as { symbol?: unknown; code?: unknown; name?: unknown };
    return String(u.symbol || u.code || u.name || '');
  }
  return String(uom);
};

/** A job card part's unit, from whichever field carries it. */
export const partUnitText = (part: any, fallback = 'Pcs'): string =>
  unitText(part?.uomCode) || unitText(part?.uom) || unitText(part?.item?.uom) || unitText(part?.item?.baseUom) || fallback;

/** Safe text for any field that may be a string or a record with a name. */
export const fieldText = (value: unknown): string => {
  if (value == null) return '';
  if (typeof value === 'object') {
    const v = value as { name?: unknown; itemName?: unknown; code?: unknown; itemCode?: unknown };
    return String(v.name || v.itemName || v.code || v.itemCode || '');
  }
  return String(value);
};

/**
 * Splits a technician selection into registered master IDs and typed names.
 * A typed name that matches a registered technician (case-insensitive) is treated as that technician.
 */
export function splitTechnicianSelection(values: string[], technicians: any[]) {
  const byId = new Set(technicians.map((t) => t.id));
  const byName = new Map<string, string>();
  for (const t of technicians) {
    const n = cleanTechnicianName(t.technicianName || t.name || '').toLowerCase();
    if (n && !byName.has(n)) byName.set(n, t.id);
  }
  const technicianIds: string[] = [];
  const customTechnicianNames: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    if (byId.has(raw)) {
      if (!seen.has(raw)) { seen.add(raw); technicianIds.push(raw); }
      continue;
    }
    const name = cleanTechnicianName(raw);
    if (!name) continue;
    const matchId = byName.get(name.toLowerCase());
    if (matchId) {
      if (!seen.has(matchId)) { seen.add(matchId); technicianIds.push(matchId); }
      continue;
    }
    const key = `name:${name.toLowerCase()}`;
    if (!seen.has(key)) { seen.add(key); customTechnicianNames.push(name); }
  }
  return { technicianIds, customTechnicianNames };
}

/** Maximized window: 12px workspace margin on every side, less the 11px bezel and 1px border top and bottom. */
export const MAXIMIZED_SHEET_HEIGHT = 'calc(100vh - 48px)';

/** Engineering Sheet micro-label: 11px uppercase, tracked, muted; required fields get a danger asterisk. */
export function SheetFieldLabel({ children, required }: { children: React.ReactNode; required?: boolean }) {
  const { token } = theme.useToken();
  return (
    <div style={{
      fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', textTransform: 'uppercase',
      color: token.colorTextSecondary, marginBottom: 6, lineHeight: 1.3,
    }}>
      {children}{required && <span style={{ color: token.colorError, marginInlineStart: 4 }} aria-hidden>*</span>}
    </div>
  );
}

/** Read-only opened / started timestamps shown above a completion time picker. */
export function JobCardTimeReference({ openedAt, startedAt }: { openedAt?: string | null; startedAt?: string | null }) {
  const { token } = theme.useToken();
  const show = (iso: string | null | undefined, empty: string) => {
    const d = iso ? dayjs(iso) : null;
    return d?.isValid() ? d.format(JOB_CARD_DATE_TIME_FORMAT) : empty;
  };
  const badges = [
    { label: 'Opened Date & Time', value: show(openedAt, 'Not recorded') },
    { label: 'Started Date & Time', value: show(startedAt, 'Not started') },
  ];
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
      {badges.map((b) => (
        <div key={b.label} style={{
          flex: '1 1 200px', padding: '10px 14px', background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG,
        }}>
          <SheetFieldLabel>{b.label}</SheetFieldLabel>
          <div style={{ fontSize: 15, fontWeight: 700, color: token.colorText, fontVariantNumeric: 'tabular-nums' }}>
            {b.value}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Optional field: green once filled, never red when empty. */
export const filledClass = (value: unknown): string | undefined =>
  completionClass(value) === 'jc-complete' ? 'jc-complete' : undefined;

/** CSS variables for the 11px matte frame bezel, taken from the active theme. */
export function useJobCardFrameVars(): React.CSSProperties {
  const { token } = theme.useToken();
  return useMemo(() => ({
    '--jc-frame-fill': token.colorFillSecondary,
    '--jc-frame-border': token.colorBorder,
    '--jc-frame-surface': token.colorBgContainer,
    '--jc-frame-shadow': token.boxShadow,
    '--jc-inner-shadow': token.boxShadowSecondary,
    '--jc-text': token.colorText,
    '--jc-muted': token.colorTextSecondary,
    '--jc-primary': token.colorPrimary,
    '--jc-solid': token.colorTextLightSolid,
    '--jc-empty': token.colorErrorBg,
    '--jc-empty-border': token.colorErrorBorder,
    '--jc-filled': token.colorSuccessBg,
    '--jc-filled-border': token.colorSuccessBorder,
    '--jc-focus': token.colorWarning,
    '--jc-focus-ring': token.colorWarningBg,
  } as React.CSSProperties), [token]);
}

export function completionClass(value: unknown): string {
  const filled = Array.isArray(value) ? value.some(item => String(item ?? '').trim())
    : typeof value === 'string' ? !!value.trim() : Boolean(value);
  return filled ? 'jc-complete' : 'jc-incomplete';
}

/** Watch the form store so prefilled values, resets and dependent selectors stay in sync. */
export function JobCardField({ name, ...props }: React.ComponentProps<typeof Form.Item> & { name: string }) {
  const form = Form.useFormInstance();
  const value = Form.useWatch(name, form);
  const valid = typeof value?.isValid === 'function' ? value.isValid() : value;
  return <Form.Item {...props} name={name} className={completionClass(valid)} />;
}

export function JobCardSheetBody({ children }: React.PropsWithChildren) {
  return <div className="jc-sheet" style={useJobCardFrameVars()}>{children}</div>;
}

/**
 * Asks before a job card form closes. `requestClose` shows the question when `enabled`,
 * otherwise it closes at once. Render `guard` next to the form window.
 */
export function useCloseFormGuard(open: boolean, onDiscard: () => void, enabled = true) {
  const { token } = theme.useToken();
  const [asking, setAsking] = useState(false);
  // A save that closes the form while the question is open also clears it.
  useEffect(() => { if (!open) setAsking(false); }, [open]);

  const requestClose = useCallback(() => {
    if (enabled) setAsking(true);
    else onDiscard();
  }, [enabled, onDiscard]);

  const keepEditing = () => setAsking(false);
  const guard = (
    <Modal
      title="Close Form"
      open={open && asking}
      onCancel={keepEditing}
      centered
      width={420}
      wrapClassName="erp-draggable-modal-wrap jc-close-guard"
      zIndex={2600}
      footer={[
        <Button key="keep" autoFocus onClick={keepEditing}>Keep Editing</Button>,
        <Button key="discard" type="primary" danger onClick={() => { setAsking(false); onDiscard(); }}>
          Discard &amp; Close
        </Button>,
      ]}
    >
      <span style={{ color: token.colorTextSecondary }}>
        Are you sure you want to close this form? Any unsaved entries will be lost.
      </span>
    </Modal>
  );
  return { requestClose, guard };
}

/** The ⤢ / ⤡ glyph used by the shared sheet frame's maximize control. */
export const MaximizeGlyph: React.FC<{ maximized: boolean }> = ({ maximized }) => (
  <span aria-hidden style={{ fontSize: 16, lineHeight: 1 }}>{maximized ? '\u2921' : '\u2922'}</span>
);
