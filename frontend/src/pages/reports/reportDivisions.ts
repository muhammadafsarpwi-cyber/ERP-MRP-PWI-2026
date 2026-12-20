import type { usePermission } from '../../hooks/usePermission';
import { reportOptions, reportRows, reportText } from './reportValues';

type Access = ReturnType<typeof usePermission>;

function ids(value: unknown) {
  return new Set((Array.isArray(value) ? value : []).map(item =>
    reportText(typeof item === 'object' ? item?.id ?? item?.divisionId : item)
  ).filter(Boolean));
}

export function activeDivisions(data: unknown) {
  const active = reportRows(data).filter(d => d.isActive !== false && d.is_active !== false &&
    (!d.status || reportText(d.status).toUpperCase() === 'ACTIVE'));
  return reportOptions(active).filter(d => d.id !== 'all');
}

/** Never widen an explicit organization scope or a Reports permission restriction. */
export function reportDivisions(active: ReturnType<typeof activeDivisions>, access: Access) {
  const { user, divisionsUnrestricted, allowedDivisions, permissionDivisionScopes, isAdmin } = access;
  const roleScope = permissionDivisionScopes['workspace.reports.view'];
  const roleIds = roleScope == null ? null : ids(roleScope);
  const assigned = reportText(user?.divisionId ?? user?.division_id);
  let permitted: Set<string> | null = null;
  if (!divisionsUnrestricted) {
    permitted = ids(allowedDivisions);
  } else if (!isAdmin) {
    const legacy = user?.allowedDivisions ?? user?.allowedDivisionIds;
    if (legacy != null) permitted = ids(legacy);
    else if (assigned) permitted = new Set([assigned]);
  }

  const options = active.filter(d => (!permitted || permitted.has(d.id)) && (!roleIds || roleIds.has(d.id)));
  const primary = options.find(d => d.divisionCode.toUpperCase() === 'DIV-001-SPI')
    ?? options.find(d => /\bspoke division\b/i.test(d.name)) ?? options[0];
  return { options, primary, restricted: !!permitted || !!roleIds };
}

export function rowDivision(row: Record<string, any>) {
  return reportText(row.divisionId ?? row.division_id ?? row.division?.id);
}
