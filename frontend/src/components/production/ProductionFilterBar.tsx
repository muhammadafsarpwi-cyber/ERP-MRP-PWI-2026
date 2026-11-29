import React, { useEffect, useMemo, useState } from 'react';
import { Button, Tag, Grid, DatePicker, Badge } from 'antd';
import {
  CalendarOutlined, SearchOutlined, FilterOutlined, ClearOutlined,
  ShopOutlined, ApartmentOutlined, BuildOutlined, ClockCircleOutlined, ToolOutlined,
  InboxOutlined, CheckCircleOutlined, AppstoreOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import CardSelectDropdown from '../dashboard/CardSelectDropdown';
import { DATE_RANGE_PRESET_OPTIONS, DateRangePreset, dateRangePresetToFilters } from '../dashboard/dashboardShared';
import {
  getCurrentFiscalYearInfo,
  getFiscalQuarterInfo,
  getPreviousFiscalQuarterInfo,
  getPreviousFiscalYearInfo,
} from '../../utils/fiscalYear';

/**
 * ProductionFilterBar
 * -------------------
 * The Main Dashboard filter bar (components/dashboard/DashboardFilters.tsx)
 * adapted for Production screens: same collapsible `erp-filter-bar`, active
 * filter count, removable chips, "Clear all", date presets and card-style
 * dropdowns — plus the Production-only fields (Warehouse, Machine No, Status)
 * and an Item filter.
 *
 * Draft vs applied (same as the dashboard): dropdowns edit a draft; nothing is
 * queried until "Apply Filters". Date presets, chip removal and "Clear" apply
 * immediately.
 */

export type ProductionDatePreset = DateRangePreset | 'last7Days' | 'allDates';
export type ProductionFilterField =
  | 'division' | 'section' | 'department' | 'warehouse' | 'shift' | 'machine' | 'status' | 'item';

export interface ProductionFilterValues {
  datePreset: ProductionDatePreset;
  /** `[YYYY-MM-DD, YYYY-MM-DD]` when datePreset === 'custom'. */
  customRange?: [string, string];
  divisionId?: string;
  sectionId?: string;
  departmentId?: string;
  warehouseId?: string;
  shiftId?: string;
  /** Machine number (matched by the backend as a partial, case-insensitive match). */
  machineNo?: string;
  status?: string;
  itemId?: string;
}

export interface PfDivision { id: string; name: string; divisionCode?: string | null }
export interface PfSection { id: string; name: string; divisionId?: string | null }
export interface PfDepartment { id: string; name: string; divisionId?: string | null; sectionId?: string | null }
export interface PfWarehouse { id: string; name: string; warehouseCode?: string | null }
export interface PfShift { id: string; name: string; startTime?: string | null; endTime?: string | null }
export interface PfMachine { id: string; machineCode: string; name?: string | null; departmentId?: string | null }
export interface PfItem {
  id: string; name: string; itemCode?: string | null; itemType?: string | null;
  divisionId?: string | null; departmentId?: string | null;
}
export interface PfStatus { id: string; name: string }

export interface ProductionFilterOptions {
  divisions?: PfDivision[];
  sections?: PfSection[];
  departments?: PfDepartment[];
  warehouses?: PfWarehouse[];
  shifts?: PfShift[];
  machines?: PfMachine[];
  items?: PfItem[];
  statuses?: PfStatus[];
}

export const ALL_PRODUCTION_FILTER_FIELDS: ProductionFilterField[] = [
  'division', 'section', 'department', 'warehouse', 'shift', 'machine', 'status', 'item',
];

/** Date presets offered on Production screens (dashboard presets + Last 7 Days + All Dates). */
export const PRODUCTION_DATE_PRESET_OPTIONS: Array<{ value: ProductionDatePreset; label: string }> = [
  { value: 'last7Days', label: 'Last 7 Days' },
  ...DATE_RANGE_PRESET_OPTIONS.filter((o) => o.value !== 'custom'),
  { value: 'allDates', label: 'All Dates' },
  { value: 'custom', label: 'Custom' },
];

const isoLocalDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Resolve a Production date preset to the `dateFrom` / `dateTo` sent to the API. */
export function productionPresetToRange(
  preset: ProductionDatePreset,
  customRange?: [string, string],
): { dateFrom?: string; dateTo?: string } {
  if (preset === 'allDates') return {};
  if (preset === 'last7Days') {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6);
    return { dateFrom: isoLocalDate(from), dateTo: isoLocalDate(today) };
  }
  const r = dateRangePresetToFilters(preset, undefined, customRange);
  return { dateFrom: r.dateFrom, dateTo: r.dateTo };
}

/** Items that can appear as production output (raw materials are never produced). */
export function isProducibleItem(item: PfItem): boolean {
  const type = (item.itemType || '').toUpperCase().trim();
  const code = (item.itemCode || '').toUpperCase().trim();
  return !(type === 'RAW_MATERIAL' || type === 'RM' || code.startsWith('RM-'));
}

const CHIP_KEYS: Array<keyof ProductionFilterValues> = [
  'divisionId', 'sectionId', 'departmentId', 'warehouseId', 'shiftId', 'machineNo', 'status', 'itemId',
];

export function buildProductionFilterChips(
  v: ProductionFilterValues,
  o: ProductionFilterOptions,
): Array<{ key: keyof ProductionFilterValues; label: string; value: string }> {
  const chips: Array<{ key: keyof ProductionFilterValues; label: string; value: string }> = [];
  const find = <T extends { id: string }>(list: T[] | undefined, id?: string) => (id ? list?.find((x) => x.id === id) : undefined);
  if (v.divisionId) {
    const d = find(o.divisions, v.divisionId);
    chips.push({ key: 'divisionId', label: 'Division', value: d ? `${d.divisionCode ?? ''} ${d.name}`.trim() : v.divisionId });
  }
  if (v.sectionId) chips.push({ key: 'sectionId', label: 'Section', value: find(o.sections, v.sectionId)?.name ?? v.sectionId });
  if (v.departmentId) chips.push({ key: 'departmentId', label: 'Dept', value: find(o.departments, v.departmentId)?.name ?? v.departmentId });
  if (v.warehouseId) {
    const w = find(o.warehouses, v.warehouseId);
    chips.push({ key: 'warehouseId', label: 'Warehouse', value: w ? w.name : v.warehouseId });
  }
  if (v.shiftId) chips.push({ key: 'shiftId', label: 'Shift', value: find(o.shifts, v.shiftId)?.name ?? v.shiftId });
  if (v.machineNo) chips.push({ key: 'machineNo', label: 'Machine', value: v.machineNo });
  if (v.status) chips.push({ key: 'status', label: 'Status', value: find(o.statuses, v.status)?.name ?? v.status });
  if (v.itemId) {
    const it = find(o.items, v.itemId);
    chips.push({ key: 'itemId', label: 'Item', value: it ? `${it.itemCode ?? ''} ${it.name}`.trim() : v.itemId });
  }
  return chips;
}

/** Remove one filter; removing a parent also clears the children that depended on it. */
export function removeProductionFilter(v: ProductionFilterValues, key: keyof ProductionFilterValues): ProductionFilterValues {
  const next: ProductionFilterValues = { ...v, [key]: undefined };
  if (key === 'divisionId') { next.sectionId = undefined; next.departmentId = undefined; }
  if (key === 'sectionId') next.departmentId = undefined;
  return next;
}

const sameFilters = (a: ProductionFilterValues, b: ProductionFilterValues) =>
  CHIP_KEYS.every((k) => (a[k] ?? undefined) === (b[k] ?? undefined));

export interface ProductionFilterBarProps {
  /** Applied filters (what the table currently shows). */
  value: ProductionFilterValues;
  /** Called with the full filter set to apply (Apply, date preset, chip removal). */
  onApply: (next: ProductionFilterValues) => void;
  /** Called by "Clear all" / "Clear Filters". */
  onReset: () => void;
  options: ProductionFilterOptions;
  fields?: ProductionFilterField[];
  loading?: boolean;
  optionsLoading?: boolean;
  ariaLabel?: string;
  dateSubtitle?: string;
  /** The page's default date preset; a different preset counts as "something to clear". */
  defaultDatePreset?: ProductionDatePreset;
  /**
   * Standard Division rule (see hooks/useAllowedDivisions): a division is
   * always selected — no "All Divisions" option, and the Division chip cannot
   * be removed (Clear returns to the default division).
   */
  divisionRequired?: boolean;
  /** Only one division is allowed: the Division filter is fixed to it. */
  divisionLocked?: boolean;
  /** The page's default division; another division counts as "something to clear". */
  defaultDivisionId?: string;
}

const ProductionFilterBar: React.FC<ProductionFilterBarProps> = ({
  value,
  onApply,
  onReset,
  options,
  fields = ALL_PRODUCTION_FILTER_FIELDS,
  loading,
  optionsLoading,
  ariaLabel = 'Production filters',
  dateSubtitle = 'Filter records by entry date (Pakistani FY Jul–Jun)',
  defaultDatePreset = 'last7Days',
  divisionRequired = false,
  divisionLocked = false,
  defaultDivisionId,
}) => {
  const screens = Grid.useBreakpoint();
  const [isOpen, setIsOpen] = useState(false);
  const [draft, setDraft] = useState<ProductionFilterValues>(value);
  /** "Custom" picked but no range chosen yet: show the picker without querying. */
  const [customPending, setCustomPending] = useState(false);
  const showCustomPicker = value.datePreset === 'custom' || customPending;

  // Re-sync the draft whenever the applied filters change from outside
  // (chip removed, cleared, restored from cache).
  useEffect(() => { setDraft(value); }, [value]);

  const has = (f: ProductionFilterField) => fields.includes(f);
  const chips = buildProductionFilterChips(value, options);
  const activeCount = chips.length;
  const hasDraftChanges = !sameFilters(draft, value);
  // With a required division, the division itself is not "something to clear"
  // unless it differs from the page's default.
  const clearableKeys = divisionRequired ? CHIP_KEYS.filter((k) => k !== 'divisionId') : CHIP_KEYS;
  const hasAnyFilter =
    clearableKeys.some((k) => !!value[k] || !!draft[k]) ||
    value.datePreset !== defaultDatePreset ||
    (divisionRequired && !!defaultDivisionId && value.divisionId !== defaultDivisionId);

  const setField = (key: keyof ProductionFilterValues, v?: string) => {
    setDraft((prev) => {
      const next: ProductionFilterValues = { ...prev, [key]: v };
      if (key === 'divisionId') { next.sectionId = undefined; next.departmentId = undefined; }
      if (key === 'sectionId') next.departmentId = undefined;
      return next;
    });
  };

  // Cascading options follow the draft: Division → Section → Department; Items follow Division/Department.
  const sectionOptions = useMemo(
    () => (options.sections || []).filter((s) => !draft.divisionId || s.divisionId === draft.divisionId),
    [options.sections, draft.divisionId],
  );
  const departmentOptions = useMemo(
    () => (options.departments || []).filter((d) =>
      (!draft.divisionId || d.divisionId === draft.divisionId) && (!draft.sectionId || d.sectionId === draft.sectionId)),
    [options.departments, draft.divisionId, draft.sectionId],
  );
  const machineOptions = useMemo(() => {
    const seen = new Set<string>();
    return (options.machines || [])
      .filter((m) => !draft.departmentId || !m.departmentId || m.departmentId === draft.departmentId)
      .filter((m) => (m.machineCode && !seen.has(m.machineCode) ? (seen.add(m.machineCode), true) : false));
  }, [options.machines, draft.departmentId]);
  const itemOptions = useMemo(
    () => (options.items || [])
      .filter(isProducibleItem)
      .filter((i) => !draft.divisionId || !i.divisionId || i.divisionId === draft.divisionId)
      .filter((i) => !draft.departmentId || !i.departmentId || i.departmentId === draft.departmentId),
    [options.items, draft.divisionId, draft.departmentId],
  );

  const applyDraft = () => {
    onApply({ ...draft, datePreset: value.datePreset, customRange: value.customRange });
    setIsOpen(false);
  };

  const columns = screens.lg ? 'repeat(4, 1fr)' : screens.md ? 'repeat(3, 1fr)' : '1fr';

  return (
    <section
      className="erp-filter-bar"
      aria-label={ariaLabel}
      data-testid="production-filter-bar"
      style={{
        background: 'var(--theme-surface, #ffffff)',
        border: '1px solid var(--theme-border, #e2e8f0)',
        borderRadius: 'var(--ui-radius-lg)',
        padding: '12px 16px',
        marginBottom: 14,
        boxShadow: '0 1px 3px 0 rgba(0, 0, 0, 0.04)',
      }}
    >
      {/* ── Top row: Filters toggle + chips (left) | date range (right) ── */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          paddingBottom: isOpen ? 10 : 0,
          borderBottom: isOpen ? '1px solid var(--theme-border, #e2e8f0)' : 'none',
          marginBottom: isOpen ? 12 : 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Button
            type={isOpen ? 'primary' : 'default'}
            icon={<FilterOutlined />}
            onClick={() => setIsOpen((prev) => !prev)}
            data-testid="toggle-filters-btn"
            style={{ fontWeight: 600, borderRadius: 8, display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <span>{isOpen ? 'Close Filters' : 'Filters'}</span>
            {activeCount > 0 && (
              <Badge
                count={activeCount}
                style={{
                  backgroundColor: isOpen ? '#ffffff' : 'var(--theme-primary, #3b82f6)',
                  color: isOpen ? 'var(--theme-primary, #3b82f6)' : '#ffffff',
                  fontWeight: 700,
                }}
              />
            )}
          </Button>

          {chips.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {chips.map((chip) => (
                <Tag
                  key={chip.key}
                  closable={!(divisionRequired && chip.key === 'divisionId')}
                  data-testid={`filter-chip-${chip.key}`}
                  onClose={(e) => {
                    e.preventDefault();
                    onApply(removeProductionFilter(value, chip.key));
                  }}
                  style={{
                    borderRadius: 12,
                    padding: '2px 8px',
                    fontSize: 12,
                    background: 'var(--theme-accent-soft, #eff6ff)',
                    borderColor: 'var(--theme-accent, #bfdbfe)',
                    color: 'var(--theme-accent-dark, #1d4ed8)',
                  }}
                >
                  <strong>{chip.label}:</strong> {chip.value}
                </Tag>
              ))}
              <Button
                type="link"
                size="small"
                onClick={onReset}
                style={{ fontSize: 12, padding: '0 4px', color: 'var(--theme-danger, #ef4444)' }}
              >
                Clear all
              </Button>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 190 }}>
            <CardSelectDropdown
              label="Date Range"
              title="Select Date Range"
              subtitle={dateSubtitle}
              hideAllOption
              icon={<CalendarOutlined />}
              options={PRODUCTION_DATE_PRESET_OPTIONS.map((o) => {
                let subtext: string | undefined;
                if (o.value === 'thisQuarter') subtext = getFiscalQuarterInfo().fullLabel;
                else if (o.value === 'lastQuarter') subtext = getPreviousFiscalQuarterInfo().fullLabel;
                else if (o.value === 'thisYear') subtext = getCurrentFiscalYearInfo().fullLabel;
                else if (o.value === 'lastYear') subtext = getPreviousFiscalYearInfo().fullLabel;
                else if (o.value === 'allDates') subtext = 'No date limit';
                return { id: o.value, name: o.label, subtext };
              })}
              activeId={customPending ? 'custom' : value.datePreset}
              onSelect={(v) => {
                if (!v) return;
                const preset = v as ProductionDatePreset;
                if (preset === 'custom') {
                  // Only reveal the range picker; the query runs once a range is picked.
                  if (value.datePreset !== 'custom') setCustomPending(true);
                  return;
                }
                setCustomPending(false);
                onApply({ ...value, datePreset: preset, customRange: undefined });
              }}
              loading={loading}
              badgeBg="#f0f9ff"
              badgeColor="#0284c7"
            />
          </div>

          {showCustomPicker && (
            <DatePicker.RangePicker
              aria-label="Select custom date range"
              style={{ width: 230 }}
              value={value.customRange ? [dayjs(value.customRange[0]), dayjs(value.customRange[1])] : undefined}
              onChange={(dates) => {
                if (dates && dates[0] && dates[1]) {
                  setCustomPending(false);
                  onApply({
                    ...value,
                    datePreset: 'custom',
                    customRange: [dates[0].format('YYYY-MM-DD'), dates[1].format('YYYY-MM-DD')],
                  });
                }
              }}
              allowClear={false}
            />
          )}

          {!isOpen && hasDraftChanges && (
            <Button
              type="primary"
              icon={<SearchOutlined />}
              loading={loading}
              onClick={applyDraft}
              style={{ fontWeight: 600, borderRadius: 8 }}
            >
              Apply Pending Filters
            </Button>
          )}
        </div>
      </div>

      {/* ── Filter cards + actions (visible when "Filters" is open) ── */}
      {isOpen && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: columns, gap: 10, alignItems: 'stretch' }}>
            {has('division') && (
              <CardSelectDropdown
                label="Division"
                title="Switch Division"
                subtitle={divisionRequired ? 'One division at a time — every list and total follows it' : 'Every list and total follows it'}
                allLabel="All Divisions"
                allSubtitle="All divisions you have access to"
                hideAllOption={divisionRequired}
                placeholder={divisionRequired ? 'Select division' : undefined}
                icon={<ShopOutlined />}
                options={(options.divisions || []).map((d) => ({
                  id: d.id, name: d.name, code: d.divisionCode ?? undefined, subtext: 'Production Division',
                }))}
                activeId={draft.divisionId}
                onSelect={(v) => {
                  if (divisionRequired && !v) return; // never "All Divisions"
                  setField('divisionId', v);
                }}
                disabled={divisionLocked}
                disabledReason="Your account is assigned to this division only"
                loading={optionsLoading}
                badgeBg="#fef9c3"
                badgeColor="#854d0e"
              />
            )}

            {has('section') && (
              <CardSelectDropdown
                label="Section"
                title="Switch Section"
                subtitle="Filter by workshop section"
                allLabel="All Sections"
                allSubtitle="View all workshop sections"
                icon={<ApartmentOutlined />}
                options={sectionOptions.map((s) => ({ id: s.id, name: s.name, subtext: 'Workshop Section' }))}
                activeId={draft.sectionId}
                onSelect={(v) => setField('sectionId', v)}
                loading={optionsLoading}
                disabled={!draft.divisionId && sectionOptions.length === 0}
                disabledReason="Please select a Division first"
                badgeBg="#e0f2fe"
                badgeColor="#0369a1"
              />
            )}

            {has('department') && (
              <CardSelectDropdown
                label="Department"
                title="Switch Department"
                subtitle="Filter by shop floor department"
                allLabel="All Departments"
                allSubtitle="View all floor departments"
                icon={<BuildOutlined />}
                options={departmentOptions.map((d) => ({ id: d.id, name: d.name, subtext: 'Floor Department' }))}
                activeId={draft.departmentId}
                onSelect={(v) => setField('departmentId', v)}
                loading={optionsLoading}
                disabled={!draft.divisionId && !draft.sectionId && departmentOptions.length === 0}
                disabledReason="Please select Division or Section first"
                badgeBg="#f3e8ff"
                badgeColor="#7e22ce"
              />
            )}

            {has('warehouse') && (
              <CardSelectDropdown
                label="Warehouse"
                title="Select Warehouse"
                subtitle="Filter by source or receiving store"
                allLabel="All Warehouses"
                allSubtitle="Every store and department warehouse"
                icon={<InboxOutlined />}
                options={(options.warehouses || []).map((w) => ({
                  id: w.id, name: w.name, code: w.warehouseCode ?? undefined, subtext: 'Warehouse',
                }))}
                activeId={draft.warehouseId}
                onSelect={(v) => setField('warehouseId', v)}
                loading={optionsLoading}
                badgeBg="#fef2f2"
                badgeColor="#b91c1c"
              />
            )}

            {has('shift') && (
              <CardSelectDropdown
                label="Shift"
                title="Select Shift"
                subtitle="Filter by operating shift"
                allLabel="All Shifts"
                allSubtitle="All scheduled work shifts"
                icon={<ClockCircleOutlined />}
                options={(options.shifts || []).map((s) => ({
                  id: s.id,
                  name: s.name,
                  code: s.name.slice(0, 3).toUpperCase(),
                  subtext: s.startTime && s.endTime ? `${s.startTime} - ${s.endTime}` : 'Working Shift',
                }))}
                activeId={draft.shiftId}
                onSelect={(v) => setField('shiftId', v)}
                loading={optionsLoading}
                badgeBg="#ecfdf5"
                badgeColor="#047857"
              />
            )}

            {has('machine') && (
              <CardSelectDropdown
                label="Machine No"
                title="Select Machine"
                subtitle="Filter by machine number"
                allLabel="All Machines"
                allSubtitle="All floor machines & equipment"
                icon={<ToolOutlined />}
                options={machineOptions.map((m) => ({
                  id: m.machineCode, name: m.name || m.machineCode, code: m.machineCode, subtext: 'Machine',
                }))}
                activeId={draft.machineNo}
                onSelect={(v) => setField('machineNo', v)}
                loading={optionsLoading}
                badgeBg="#ffedd5"
                badgeColor="#c2410c"
              />
            )}

            {has('status') && (
              <CardSelectDropdown
                label="Status"
                title="Select Status"
                subtitle="Filter by record status"
                allLabel="All Statuses"
                allSubtitle="Every status"
                icon={<CheckCircleOutlined />}
                options={(options.statuses || []).map((s) => ({ id: s.id, name: s.name }))}
                activeId={draft.status}
                onSelect={(v) => setField('status', v)}
                badgeBg="#f1f5f9"
                badgeColor="#334155"
              />
            )}

            {has('item') && (
              <CardSelectDropdown
                label="Item"
                title="Select Item"
                subtitle="Show records for one produced item"
                allLabel="All Items"
                allSubtitle="Every produced item"
                icon={<AppstoreOutlined />}
                options={itemOptions.map((i) => ({
                  id: i.id, name: i.name, code: i.itemCode ?? undefined, subtext: i.itemType || 'Item',
                }))}
                activeId={draft.itemId}
                onSelect={(v) => setField('itemId', v)}
                loading={optionsLoading}
                badgeBg="#eef2ff"
                badgeColor="#4338ca"
              />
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
              borderTop: '1px solid var(--theme-border, #e2e8f0)',
            }}
          >
            <Button
              icon={<ClearOutlined />}
              onClick={onReset}
              disabled={!hasAnyFilter}
              danger={hasAnyFilter}
              style={{ borderRadius: 8 }}
            >
              Clear Filters
            </Button>
            <Button
              type="primary"
              icon={<SearchOutlined />}
              loading={loading}
              onClick={applyDraft}
              style={{ fontWeight: 600, borderRadius: 8, minWidth: 120 }}
            >
              {hasDraftChanges ? 'Apply Filters *' : 'Apply Filters'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
};

export default ProductionFilterBar;
