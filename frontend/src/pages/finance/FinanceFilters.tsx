import React, { useState } from 'react';
import { ConfigProvider, Select, theme } from 'antd';
import { resolveDefaultDivisionId, useAllowedDivisions } from '../../hooks/useAllowedDivisions';
import type { usePermission } from '../../hooks/usePermission';
import { currencyPairs, divisionLabel } from '../../utils/financeDisplay';

export function useFinanceDivision(permission: string, access: ReturnType<typeof usePermission>) {
  const lookup = useAllowedDivisions(access.allowedDivisions);
  const [draft, change] = useState<string>();
  const [applied, setApplied] = useState<string>();
  const divisions = lookup.divisions.filter(d => access.canInDivision(permission, d.id));
  const fallback = resolveDefaultDivisionId(divisions);
  const resolve = (id?: string) => divisions.find(d => d.id === id)?.id ?? fallback;
  const loading = lookup.loading || !access.isLoaded;
  const id = loading || access.isError ? undefined : resolve(applied);
  const picker = (
    <Select aria-label="Division" showSearch optionFilterProp="label" popupMatchSelectWidth={false}
      style={{ width: '100%' }} placeholder="No available division" loading={loading}
      value={resolve(draft)} disabled={loading || divisions.length <= 1}
      onChange={change} options={divisions.map(d => ({ value: d.id, label: divisionLabel(d) }))} />
  );
  return { id, picker, apply: () => setApplied(resolve(draft)), divisions };
}

export function FinanceFilters({ children }: React.PropsWithChildren) {
  return <ConfigProvider theme={{ token: { controlHeight: 42, borderRadius: 8 } }}>{children}</ConfigProvider>;
}

export function CurrencySummary({ rows, fields = ['debit', 'credit'], labels = ['Debit', 'Credit'] }: {
  rows: Parameters<typeof currencyPairs>[0]; fields?: string[]; labels?: string[];
}) {
  const { token } = theme.useToken();
  const totals = currencyPairs(rows, fields, labels);
  if (!totals.length) return <span style={{ color: token.colorTextSecondary }}>
    {labels.join(' / ')} · No entries
  </span>;
  return <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginLG, marginBlock: token.margin,
    fontVariantNumeric: 'tabular-nums' }}>
    {totals.map(({ label, value }) => <div key={label}>
      <div style={{ fontSize: token.fontSizeSM, fontWeight: 600, textTransform: 'uppercase',
        letterSpacing: '0.06em', color: token.colorTextSecondary }}>{label}</div>
      <strong style={{ color: token.colorText, fontWeight: 700 }}>{value}</strong>
    </div>)}
  </div>;
}
