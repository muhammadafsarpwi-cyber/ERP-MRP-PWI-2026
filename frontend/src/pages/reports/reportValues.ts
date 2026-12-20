/** API text can also arrive as JSON, including numbers, lists and note objects. */
export function reportText(value: unknown): string {
  if (Array.isArray(value)) return value.map(reportText).filter(Boolean).join(' · ');
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    const label = row.text ?? row.note ?? row.remarks ?? row.name ?? row.label;
    if (label != null) return reportText(label);
    return Object.entries(row).map(([key, part]) => key + ' — ' + reportText(part)).join(' · ');
  }
  return String(value ?? '').trim();
}

export function reportRows(value: unknown): Record<string, any>[] {
  return Array.isArray(value)
    ? value.filter(row => row != null && typeof row === 'object' && !Array.isArray(row))
    : [];
}

export function reportOptions(value: unknown) {
  return reportRows(value).map(row => ({
    ...row, id: reportText(row.id), name: reportText(row.name), divisionCode: reportText(row.divisionCode ?? row.division_code ?? row.code),
  })).filter(row => row.id && row.name);
}

/** Normalize text before passing rows into the shared production analytics helpers. */
export function productionRow(row: Record<string, any>) {
  const result: Record<string, any> = { ...row };
  for (const key of ['remarks', 'notes', 'downtimeReason', 'downtime_reason', 'departmentName',
    'machineNo', 'machineName', 'operatorName', 'supervisorName', 'itemName', 'itemCode', 'uomCode']) {
    if (row[key] != null) result[key] = reportText(row[key]);
  }
  for (const key of ['item', 'department', 'machine', 'division', 'uom', 'shift']) {
    const ref = row[key];
    if (!ref || typeof ref !== 'object') continue;
    result[key] = { ...ref, name: reportText(ref.name), code: reportText(ref.code) };
  }
  for (const key of ['downtimes', 'lines', 'scraps']) {
    if (row[key] != null) result[key] = reportRows(row[key]);
  }
  return result;
}
