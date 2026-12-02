import React, { useEffect, useMemo, useState, useRef } from 'react';
import { Button, DatePicker, Grid, Input, Tag, theme } from 'antd';
import { CalendarOutlined, ClearOutlined, FilterOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import CardSelectDropdown from '../../../components/dashboard/CardSelectDropdown';

/**
 * Store Department filter bar, matching the Command Center layout:
 *   top row    - "Filters / Close Filters (N)" pill, removable chips, "Clear all"; DATE RANGE on the right
 *   panel      - card-style filter boxes (icon, uppercase label, bold value) and a Search box
 *   bottom row - "Clear Filters" (left) and "Apply Filters" (right)
 *
 * Field values passed in are the APPLIED values. The bar keeps its own drafts
 * and hands them back through `onApply`; chips always show the applied state.
 */

export interface StoreFilterOption {
  value: string;
  label: string;
  subtext?: string;
}

export type StoreFilterValues = Record<string, string | undefined>;

export interface StoreFilterField {
  key: string;
  /** Micro-label on the card, e.g. "Warehouse". */
  label: string;
  icon: React.ReactNode;
  /** Value shown when nothing is selected, e.g. "All Warehouses". */
  allLabel: string;
  /** Options, or a function of the current drafts (for cascading filters). */
  options: StoreFilterOption[] | ((draft: StoreFilterValues) => StoreFilterOption[]);
  /** Applied value. */
  value?: string;
  /** Keys reset when this field changes (e.g. Division clears Section). */
  clears?: string[];
  /** The field always has a value (no "All" choice and no removable chip). */
  required?: boolean;
  loading?: boolean;
  disabled?: boolean;
}

export type StoreDatePreset = 'ALL' | 'THIS_MONTH' | 'THIS_WEEK' | 'TODAY' | 'LAST_MONTH' | 'CUSTOM';

export const STORE_DATE_PRESETS: Array<{ value: StoreDatePreset; label: string }> = [
  { value: 'THIS_MONTH', label: 'This Month' },
  { value: 'THIS_WEEK', label: 'This Week' },
  { value: 'TODAY', label: 'Today' },
  { value: 'LAST_MONTH', label: 'Last Month' },
  { value: 'CUSTOM', label: 'Custom' },
];

/** Start and end of a preset (or the custom range), inclusive; null for "All Dates". */
export function resolveStoreDateRange(preset: StoreDatePreset, custom?: [Dayjs, Dayjs] | null): [Dayjs, Dayjs] | null {
  const now = dayjs();
  switch (preset) {
    case 'ALL':
      return null;
    case 'TODAY':
      return [now.startOf('day'), now.endOf('day')];
    case 'THIS_WEEK':
      return [now.startOf('week'), now.endOf('day')];
    case 'LAST_MONTH': {
      const last = now.subtract(1, 'month');
      return [last.startOf('month'), last.endOf('month')];
    }
    case 'CUSTOM':
      if (custom?.[0] && custom?.[1]) return [custom[0].startOf('day'), custom[1].endOf('day')];
      return [now.startOf('month'), now.endOf('day')];
    case 'THIS_MONTH':
    default:
      return [now.startOf('month'), now.endOf('day')];
  }
}

export interface StoreFilterBarProps {
  fields: StoreFilterField[];
  /** Search box inside the panel; `value` is the applied search text. */
  search?: { label?: string; placeholder: string; value: string };
  onApply: (values: StoreFilterValues, search: string) => void;
  /** DATE RANGE preset on the right of the top row (applied immediately). */
  dateRange?: {
    preset: StoreDatePreset;
    custom?: [Dayjs, Dayjs] | null;
    onChange: (preset: StoreDatePreset, custom: [Dayjs, Dayjs] | null) => void;
    /** Offer "All Dates" (e.g. for cumulative histories). */
    allowAll?: boolean;
  };
  /** Anything else for the top-right corner (e.g. a count). */
  extraRight?: React.ReactNode;
  defaultOpen?: boolean;
  loading?: boolean;
  /** Called whenever the draft selection changes (e.g. to load cascaded options). */
  onDraftChange?: (draft: StoreFilterValues) => void;
}

const optionsOf = (f: StoreFilterField, draft: StoreFilterValues): StoreFilterOption[] =>
  typeof f.options === 'function' ? f.options(draft) : f.options;

const appliedOf = (fields: StoreFilterField[]): StoreFilterValues =>
  fields.reduce<StoreFilterValues>((acc, f) => {
    acc[f.key] = f.value;
    return acc;
  }, {});

const StoreFilterBar: React.FC<StoreFilterBarProps> = ({
  fields,
  search,
  onApply,
  dateRange,
  extraRight,
  defaultOpen = false,
  loading,
  onDraftChange,
}) => {
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const [open, setOpen] = useState(defaultOpen);
  const applied = useMemo(() => appliedOf(fields), [fields]);
  const appliedKey = JSON.stringify(applied);
  const appliedSearch = search?.value ?? '';
  const [draft, setDraft] = useState<StoreFilterValues>(applied);
  const [draftSearch, setDraftSearch] = useState(appliedSearch);

  // Drafts follow the applied state whenever it changes outside the bar.
  useEffect(() => {
    setDraft(JSON.parse(appliedKey));
  }, [appliedKey]);
  useEffect(() => {
    setDraftSearch(appliedSearch);
  }, [appliedSearch]);
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  useEffect(() => {
    onDraftChangeRef.current?.(draft);
  }, [draft]);

  const chips = useMemo(() => {
    const list: Array<{ key: string; label: string; value: string }> = [];
    for (const f of fields) {
      if (f.required || !f.value) continue;
      const opt = optionsOf(f, applied).find((o) => o.value === f.value);
      list.push({ key: f.key, label: f.label, value: opt?.label || f.value });
    }
    if (search && appliedSearch.trim()) list.push({ key: '__search', label: 'Search', value: appliedSearch.trim() });
    return list;
  }, [fields, applied, search, appliedSearch]);

  const hasDraftChanges = JSON.stringify(draft) !== appliedKey || draftSearch !== appliedSearch;
  const removableKeys = fields.filter((f) => !f.required).map((f) => f.key);
  const cleared = (): StoreFilterValues => {
    const next: StoreFilterValues = { ...applied };
    removableKeys.forEach((k) => {
      next[k] = undefined;
    });
    return next;
  };

  const removeChip = (key: string) => {
    if (key === '__search') {
      onApply(applied, '');
      return;
    }
    const next: StoreFilterValues = { ...applied, [key]: undefined };
    (fields.find((f) => f.key === key)?.clears || []).forEach((k) => {
      next[k] = undefined;
    });
    onApply(next, appliedSearch);
  };

  const clearAll = () => {
    setDraft(cleared());
    setDraftSearch('');
    onApply(cleared(), '');
  };

  const apply = () => onApply(draft, draftSearch.trim());

  const setField = (f: StoreFilterField, value?: string) => {
    setDraft((prev) => {
      const next: StoreFilterValues = { ...prev, [f.key]: value };
      (f.clears || []).forEach((k) => {
        next[k] = undefined;
      });
      return next;
    });
  };

  const emerald = token.colorSuccess;
  const columns = screens.xl ? 4 : screens.lg ? 3 : screens.md ? 2 : 1;

  return (
    <section
      aria-label="Filters"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 12,
        padding: '10px 12px',
        marginBottom: 16,
      }}
    >
      {/* Top row */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          paddingBottom: open ? 10 : 0,
          borderBottom: open ? `1px solid ${token.colorBorderSecondary}` : 'none',
          marginBottom: open ? 12 : 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Button
            icon={<FilterOutlined />}
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            style={{
              fontWeight: 600,
              borderRadius: 999,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              borderColor: emerald,
              background: open ? emerald : 'transparent',
              color: open ? token.colorTextLightSolid : emerald,
            }}
          >
            <span>
              {open ? 'Close Filters' : 'Filters'}
              {chips.length > 0 ? ` (${chips.length})` : ''}
            </span>
          </Button>

          {chips.map((chip) => (
            <Tag
              key={chip.key}
              closable
              onClose={(e) => {
                e.preventDefault();
                removeChip(chip.key);
              }}
              style={{
                borderRadius: 12,
                padding: '2px 8px',
                fontSize: 12,
                marginInlineEnd: 0,
                background: token.colorSuccessBg,
                borderColor: token.colorSuccessBorder,
                color: token.colorSuccessText,
              }}
            >
              <strong>{chip.label}:</strong> {chip.value}
            </Tag>
          ))}
          {chips.length > 0 && (
            <Button type="link" size="small" onClick={clearAll} style={{ fontSize: 12, padding: '0 4px', color: token.colorError }}>
              Clear all
            </Button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {extraRight}
          {dateRange && (
            <>
              <div style={{ minWidth: 200 }}>
                <CardSelectDropdown
                  label="Date Range"
                  title="Select Date Range"
                  allLabel={dateRange.allowAll ? 'All Dates' : 'This Month'}
                  hideAllOption={!dateRange.allowAll}
                  icon={<CalendarOutlined />}
                  options={STORE_DATE_PRESETS.map((p) => ({ id: p.value, name: p.label }))}
                  activeId={dateRange.preset === 'ALL' ? undefined : dateRange.preset}
                  onSelect={(v) => {
                    const preset = (v as StoreDatePreset) || (dateRange.allowAll ? 'ALL' : 'THIS_MONTH');
                    dateRange.onChange(preset, preset === 'CUSTOM' ? dateRange.custom ?? null : null);
                  }}
                  badgeBg={token.colorInfoBg}
                  badgeColor={token.colorInfo}
                />
              </div>
              {dateRange.preset === 'CUSTOM' && (
                <DatePicker.RangePicker
                  aria-label="Select custom date range"
                  style={{ width: 240 }}
                  format="DD-MMM-YYYY"
                  allowClear={false}
                  value={dateRange.custom ?? undefined}
                  onChange={(dates) => {
                    if (dates?.[0] && dates?.[1]) dateRange.onChange('CUSTOM', [dates[0], dates[1]]);
                  }}
                />
              )}
            </>
          )}
          {!open && hasDraftChanges && (
            <Button type="primary" icon={<SearchOutlined />} onClick={apply} style={{ fontWeight: 600, borderRadius: 8 }}>
              Apply Pending Filters
            </Button>
          )}
        </div>
      </div>

      {open && (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gap: 10,
              alignItems: 'stretch',
            }}
          >
            {fields.map((f) => {
              const opts = optionsOf(f, draft);
              return (
                <CardSelectDropdown
                  key={f.key}
                  label={f.label}
                  title={`Select ${f.label}`}
                  allLabel={f.allLabel}
                  hideAllOption={f.required}
                  icon={f.icon}
                  options={opts.map((o) => ({ id: o.value, name: o.label, subtext: o.subtext }))}
                  activeId={draft[f.key]}
                  onSelect={(v) => setField(f, v || undefined)}
                  loading={f.loading || loading}
                  disabled={f.disabled}
                  badgeBg={token.colorSuccessBg}
                  badgeColor={token.colorSuccessText}
                />
              );
            })}

            {search && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: 10,
                  padding: '6px 10px',
                }}
              >
                <div
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: token.colorTextSecondary,
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    marginBottom: 2,
                  }}
                >
                  {search.label || 'Search'}
                </div>
                <Input
                  size="small"
                  allowClear
                  variant="borderless"
                  prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
                  placeholder={search.placeholder}
                  value={draftSearch}
                  onChange={(e) => setDraftSearch(e.target.value)}
                  onPressEnter={apply}
                  style={{ padding: 0, fontSize: 12.5, fontWeight: 600 }}
                />
              </div>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              paddingTop: 10,
              marginTop: 10,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Button icon={<ClearOutlined />} onClick={clearAll} style={{ borderRadius: 8 }}>
              Clear Filters
            </Button>
            <Button
              type="primary"
              icon={<SearchOutlined />}
              onClick={apply}
              style={{
                fontWeight: 600,
                borderRadius: 8,
                minWidth: 130,
                background: emerald,
                borderColor: emerald,
                color: token.colorTextLightSolid,
              }}
            >
              {hasDraftChanges ? 'Apply Filters *' : 'Apply Filters'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
};

export default StoreFilterBar;
