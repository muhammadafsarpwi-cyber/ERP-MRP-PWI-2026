import { useState } from 'react';
import type { usePermission } from '../../hooks/usePermission';

type Access = ReturnType<typeof usePermission>;
export type HrDivision = { id: string; name: string; code?: string | null; divisionCode?: string | null };
export const MASKED_PAY = 'PKR ••••••';

export function shiftLabelWithCode(shift: { name?: string | null; code?: string | null }) {
  return [shift.name || 'Shift', shift.code && '[' + shift.code + ']'].filter(Boolean).join(' · ');
}

export function payrollAccess(access: Access, action: 'view' | 'create' | 'update' | 'approve' | 'export', divisionId?: string | null) {
  if (!access.isLoaded || access.isError || !access.user?.divisions) return false;
  const permission = 'hr.payroll.' + action;
  return divisionId
    ? access.canInDivision(permission, divisionId)
    : access.can(permission) && access.divisionsUnrestricted && !access.permissionDivisionScopes[permission];
}

export function preferredDivision(divisions: HrDivision[]) {
  if (divisions.length === 1) return divisions[0].id;
  return (divisions.find(d => (d.divisionCode || d.code)?.toUpperCase() === 'DIV-001-SPI')
    ?? divisions.find(d => /^spoke( division)?$/i.test(d.name.trim())))?.id;
}

/** Undefined follows the default. Null means an explicit All Divisions selection. */
export function useDivisionFilter(access: Access, permission: string, options: HrDivision[] | undefined) {
  const [draft, setDraft] = useState<string | null>();
  const [applied, setApplied] = useState<string | null>();
  const scoped = !access.divisionsUnrestricted || Boolean(access.permissionDivisionScopes[permission]);
  const source = options?.length ? options : access.allowedDivisions;
  const divisions = source.filter(d => access.canInDivision(permission, d.id));
  const locked = divisions.length === 1;
  const defaultId = preferredDivision(divisions);
  const resolve = (id?: string | null) => {
    if (id === null && !locked && !scoped) return undefined;
    return divisions.find(d => d.id === id)?.id ?? defaultId ?? (scoped ? divisions[0]?.id : undefined);
  };
  const denied = access.isError || (access.isLoaded && (!access.can(permission)
    || (options !== undefined && scoped && !divisions.length)));
  const ready = access.isLoaded && !denied && options !== undefined;
  return {
    divisions, locked, ready, denied, defaultId, value: resolve(draft), applied: resolve(applied),
    allowClear: !locked && !scoped,
    change: (id?: string) => setDraft(id ?? null),
    apply: () => setApplied(draft),
    reset: () => setDraft(undefined),
  };
}

const pakistanClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hour12: true,
});

export function pktTimestamp(value: string | Date | null | undefined) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return pakistanClock.format(date).replace(',', '').toUpperCase() + ' PKT';
}
