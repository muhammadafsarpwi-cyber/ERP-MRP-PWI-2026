import React, { useRef, useState } from 'react';
import { Button, Tag, Grid, DatePicker, Badge, Typography, theme } from 'antd';
import {
  CalendarOutlined, SearchOutlined, FilterOutlined, ClearOutlined,
  ShopOutlined, ApartmentOutlined, BuildOutlined, ClockCircleOutlined, ToolOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import type { DashboardFilters as SystemFilters, FilterOption, MachinePerformanceItem } from '../../services/dashboardService';
import { DATE_RANGE_PRESET_OPTIONS, DateRangePreset, DEFAULT_DATE_RANGE_PRESET } from './dashboardShared';
import {
  getCurrentFiscalYearInfo,
  getFiscalQuarterInfo,
  getPreviousFiscalQuarterInfo,
  getPreviousFiscalYearInfo,
} from '../../utils/fiscalYear';
import CardSelectDropdown from './CardSelectDropdown';

const { useBreakpoint } = Grid;

interface DashboardFiltersProps {
  divisions: FilterOption[];
  sections: FilterOption[];
  departments: FilterOption[];
  shifts: FilterOption[];
  machines: MachinePerformanceItem[];
  filters: SystemFilters;
  appliedFilters: SystemFilters;
  optionsLoading: boolean;
  loading?: boolean;
  /** Draft date-range preset shown in the selector; not live until applied. */
  dateRangePreset: DateRangePreset;
  /** Most recent recorded entry date (e.g. "2026-10-17") if known */
  lastEntryDate?: string | null;
  /** Draft custom date range [dateFrom, dateTo] */
  customRange?: [string, string];
  /** Date range currently driving the dashboard, used to detect unapplied changes. */
  appliedDateRangePreset?: DateRangePreset;
  appliedCustomRange?: [string, string];
  /** Updates the draft only. Nothing is fetched until `onApply`. */
  onChange: (key: string, value?: string) => void;
  /** Updates the draft only. Nothing is fetched until `onApply`. */
  onDateRangeChange: (preset: DateRangePreset, customRange?: [string, string]) => void;
  onApply: () => void;
  /** Resets draft and applied filters, date range included. */
  onReset: () => void;
  onRemove: (key: string) => void;
}

const buildChips = (
  filters: SystemFilters,
  divisions: FilterOption[],
  sections: FilterOption[],
  departments: FilterOption[],
  shifts: FilterOption[],
  machines: MachinePerformanceItem[],
  seenNames: Map<string, string>,
): Array<{ key: string; label: string; value: string }> => {
  const chips: Array<{ key: string; label: string; value: string }> = [];
  if (filters.divisionId) {
    const d = divisions.find((x) => x.id === filters.divisionId);
    chips.push({ key: 'divisionId', label: 'Division', value: d ? `${d.divisionCode ?? ''} ${d.name}`.trim() : filters.divisionId });
  }
  if (filters.sectionId) {
    const s = sections.find((x) => x.id === filters.sectionId);
    chips.push({ key: 'sectionId', label: 'Section', value: s?.name ?? seenNames.get(filters.sectionId) ?? filters.sectionId });
  }
  if (filters.departmentId) {
    const dp = departments.find((x) => x.id === filters.departmentId);
    chips.push({ key: 'departmentId', label: 'Dept', value: dp?.name ?? seenNames.get(filters.departmentId) ?? filters.departmentId });
  }
  if (filters.shiftId) {
    const s = shifts.find((x) => x.id === filters.shiftId);
    chips.push({ key: 'shiftId', label: 'Shift', value: s?.name ?? filters.shiftId });
  }
  if (filters.machineId) {
    const m = machines.find((x) => x.machineCode === filters.machineId);
    chips.push({ key: 'machineId', label: 'Machine', value: m ? `${m.machineCode} — ${m.machineName}` : filters.machineId });
  }
  return chips;
};

const DashboardFilters: React.FC<DashboardFiltersProps> = ({
  divisions,
  sections,
  departments,
  shifts,
  machines,
  filters,
  appliedFilters,
  optionsLoading,
  loading,
  dateRangePreset,
  lastEntryDate,
  customRange,
  appliedDateRangePreset,
  appliedCustomRange,
  onChange,
  onDateRangeChange,
  onApply,
  onReset,
  onRemove,
}) => {
  const { token } = theme.useToken();
  const screens = useBreakpoint();
  const [isOpen, setIsOpen] = useState(false);
  // The section/department options follow the DRAFT division, so an applied pill
  // can outlive its option. Remember names already seen to avoid showing raw ids.
  const seenNames = useRef(new Map<string, string>()).current;
  [...sections, ...departments].forEach((o) => seenNames.set(o.id, o.name));
  const chips = buildChips(appliedFilters, divisions, sections, departments, shifts, machines, seenNames);

  const hasDateDraft =
    appliedDateRangePreset !== undefined &&
    (dateRangePreset !== appliedDateRangePreset ||
      (dateRangePreset === 'custom' &&
        (customRange?.[0] !== appliedCustomRange?.[0] || customRange?.[1] !== appliedCustomRange?.[1])));

  const hasDraftChanges =
    filters.divisionId !== appliedFilters.divisionId ||
    filters.sectionId !== appliedFilters.sectionId ||
    filters.departmentId !== appliedFilters.departmentId ||
    filters.shiftId !== appliedFilters.shiftId ||
    filters.machineId !== appliedFilters.machineId ||
    hasDateDraft;

  const hasAnyFilter = !!(
    filters.divisionId || filters.sectionId || filters.departmentId ||
    filters.shiftId || filters.machineId ||
    appliedFilters.divisionId || appliedFilters.sectionId || appliedFilters.departmentId ||
    appliedFilters.shiftId || appliedFilters.machineId ||
    dateRangePreset !== DEFAULT_DATE_RANGE_PRESET ||
    (appliedDateRangePreset ?? DEFAULT_DATE_RANGE_PRESET) !== DEFAULT_DATE_RANGE_PRESET
  );

  const activeCount = chips.length;

  return (
    <section
      className="erp-filter-bar"
      aria-label="Dashboard filters"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        padding: `${token.paddingSM}px ${token.padding}px`,
      }}
    >
      {/* ── Top Header Row: Filter Toggle & Chips on Left | Date Range on Right ── */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
          paddingBottom: isOpen ? 12 : 0,
          borderBottom: isOpen ? `1px solid ${token.colorBorderSecondary}` : 'none',
          marginBottom: isOpen ? 12 : 0,
        }}
      >
        {/* Left: Filter Toggle Button, Active Chips */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <Button
            type={isOpen ? 'primary' : 'default'}
            icon={<FilterOutlined />}
            onClick={() => setIsOpen((prev) => !prev)}
            style={{
              fontWeight: 600,
              borderRadius: token.borderRadius,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span>{isOpen ? 'Close Filters' : 'Filters'}</span>
            {activeCount > 0 && (
              <Badge
                count={activeCount}
                style={{
                  backgroundColor: isOpen ? token.colorBgContainer : token.colorPrimary,
                  color: isOpen ? token.colorText : token.colorTextLightSolid,
                  fontWeight: 700,
                }}
              />
            )}
          </Button>

          {chips.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {chips.map((chip) => (
                <Tag
                  key={chip.key}
                  closable
                  onClose={(e) => {
                    e.preventDefault();
                    onRemove(chip.key);
                  }}
                  style={{
                    borderRadius: token.borderRadiusSM,
                    margin: 0,
                    padding: '2px 8px',
                    fontSize: token.fontSizeSM,
                    background: token.colorFillAlter,
                    borderColor: token.colorBorderSecondary,
                    color: token.colorText,
                  }}
                >
                  {chip.label}: <strong>{chip.value}</strong>
                </Tag>
              ))}
              <Button
                type="link"
                size="small"
                onClick={onReset}
                style={{ fontSize: 12, padding: '0 4px', color: token.colorTextSecondary }}
              >
                Clear all
              </Button>
            </div>
          )}
        </div>

        {/* Right: Date Range Card Dropdown, Custom Picker */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {/* Date range selector with CardSelectDropdown */}
          <div style={{ minWidth: 190 }}>
            <CardSelectDropdown
              label="Date Range"
              title="Select Date Range"
              subtitle="Fiscal year runs July to June"
              allLabel="This Month"
              hideAllOption
              icon={<CalendarOutlined />}
              options={DATE_RANGE_PRESET_OPTIONS.filter((o) => o.value !== 'lastEntry').map((o) => {
                let subtext: string | undefined =
                  o.value === DEFAULT_DATE_RANGE_PRESET ? 'Default view' : undefined;
                if (o.value === 'thisQuarter') subtext = getFiscalQuarterInfo().fullLabel;
                else if (o.value === 'lastQuarter') subtext = getPreviousFiscalQuarterInfo().fullLabel;
                else if (o.value === 'thisYear') subtext = getCurrentFiscalYearInfo().fullLabel;
                else if (o.value === 'lastYear') subtext = getPreviousFiscalYearInfo().fullLabel;
                return {
                  id: o.value,
                  name: o.label,
                  subtext,
                };
              })}
              activeId={dateRangePreset === 'lastEntry' ? DEFAULT_DATE_RANGE_PRESET : dateRangePreset}
              onSelect={(v) => {
                if (v) onDateRangeChange(v as DateRangePreset);
              }}
              loading={loading}
              badgeBg={token.colorFillAlter}
              badgeColor={token.colorTextSecondary}
            />
          </div>

          {/* Custom Date Range Picker when "Custom Range..." is active */}
          {dateRangePreset === 'custom' && (
            <DatePicker.RangePicker
              aria-label="Select custom date range"
              style={{ width: 230 }}
              value={customRange && customRange[0] && customRange[1] ? [dayjs(customRange[0]), dayjs(customRange[1])] : undefined}
              onChange={(dates) => {
                if (dates && dates[0] && dates[1]) {
                  const range: [string, string] = [
                    dates[0].format('YYYY-MM-DD'),
                    dates[1].format('YYYY-MM-DD'),
                  ];
                  onDateRangeChange('custom', range);
                }
              }}
              allowClear={false}
            />
          )}
          {/* When closed but draft changes exist, quick apply */}
          {!isOpen && hasDraftChanges && (
            <Button
              type="primary"
              size="middle"
              icon={<SearchOutlined />}
              loading={loading}
              onClick={onApply}
              style={{ fontWeight: 600, borderRadius: token.borderRadius }}
            >
              Apply Filters
            </Button>
          )}
        </div>
      </div>

      {/* ── Main 5 Filters Row & Actions (Visible when Filters button is clicked) ── */}
      {isOpen && (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: screens.lg
                ? 'repeat(5, 1fr)'
                : screens.md
                ? 'repeat(3, 1fr)'
                : '1fr',
              gap: 12,
              alignItems: 'stretch',
            }}
          >
            {/* 1. Division */}
            <CardSelectDropdown
              label="Division"
              title="Switch Division"
              subtitle="Applies to every figure on this page"
              allLabel="All Divisions"
              allSubtitle="Each unit shown on its own"
              icon={<ShopOutlined />}
              options={divisions.map((d) => ({
                id: d.id,
                name: d.name,
                code: d.divisionCode,
                subtext: 'Production Division',
              }))}
              activeId={filters.divisionId}
              onSelect={(v) => onChange('divisionId', v)}
              loading={optionsLoading}
              badgeBg={token.colorFillAlter}
              badgeColor={token.colorTextSecondary}
            />

            {/* 2. Section */}
            <CardSelectDropdown
              label="Section"
              title="Switch Section"
              subtitle="Filter by workshop section"
              allLabel="All Sections"
              allSubtitle="View all workshop sections"
              icon={<ApartmentOutlined />}
              options={sections.map((s) => ({
                id: s.id,
                name: s.name,
                subtext: 'Workshop Section',
              }))}
              activeId={filters.sectionId}
              onSelect={(v) => onChange('sectionId', v)}
              loading={optionsLoading}
              disabled={!filters.divisionId && sections.length === 0}
              disabledReason="Please select a Division first"
              badgeBg={token.colorFillAlter}
              badgeColor={token.colorTextSecondary}
            />

            {/* 3. Department */}
            <CardSelectDropdown
              label="Department"
              title="Switch Department"
              subtitle="Filter by shop floor department"
              allLabel="All Departments"
              allSubtitle="View all floor departments"
              icon={<BuildOutlined />}
              options={departments.map((d) => ({
                id: d.id,
                name: d.name,
                subtext: 'Floor Department',
              }))}
              activeId={filters.departmentId}
              onSelect={(v) => onChange('departmentId', v)}
              loading={optionsLoading}
              disabled={!filters.divisionId && !filters.sectionId && departments.length === 0}
              disabledReason="Please select Division or Section first"
              badgeBg={token.colorFillAlter}
              badgeColor={token.colorTextSecondary}
            />

            {/* 4. Shift */}
            <CardSelectDropdown
              label="Shift"
              title="Select Shift"
              subtitle="Filter by operating shift"
              allLabel="All Shifts"
              allSubtitle="All scheduled work shifts"
              icon={<ClockCircleOutlined />}
              options={shifts.map((s) => ({
                id: s.id,
                name: s.name,
                code: s.name.slice(0, 3).toUpperCase(),
                subtext: s.startTime && s.endTime ? `${s.startTime} - ${s.endTime}` : 'Working Shift',
              }))}
              activeId={filters.shiftId}
              onSelect={(v) => onChange('shiftId', v)}
              loading={optionsLoading}
              badgeBg={token.colorFillAlter}
              badgeColor={token.colorTextSecondary}
            />

            {/* 5. Machine */}
            <CardSelectDropdown
              label="Machine"
              title="Select Machine"
              subtitle="Filter by production equipment"
              allLabel="All Machines"
              allSubtitle="All machines on the floor"
              icon={<ToolOutlined />}
              options={machines.map((m) => ({
                id: m.machineCode,
                name: m.machineName,
                code: m.machineCode,
                subtext: `Avg Ach ${Math.round(m.avgAchievement || 0)}% · ${m.status || 'Active'}`,
              }))}
              activeId={filters.machineId}
              onSelect={(v) => onChange('machineId', v)}
              loading={optionsLoading}
              badgeBg={token.colorFillAlter}
              badgeColor={token.colorTextSecondary}
            />
          </div>

          {/* ── Action Footer: Clear Filters on Left | Apply Filters on Right (No Close Buttons) ── */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              paddingTop: 12,
              marginTop: 12,
              borderTop: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Button
              icon={<ClearOutlined />}
              onClick={onReset}
              disabled={!hasAnyFilter}
              style={{ borderRadius: token.borderRadius }}
            >
              Clear Filters
            </Button>

            {hasDraftChanges && (
              <Typography.Text type="secondary" style={{ marginLeft: 'auto', fontSize: token.fontSizeSM }}>
                Changes not applied yet
              </Typography.Text>
            )}

            <Button
              type="primary"
              icon={<SearchOutlined />}
              loading={loading}
              onClick={() => {
                onApply();
                setIsOpen(false);
              }}
              style={{
                fontWeight: 600,
                borderRadius: token.borderRadius,
                minWidth: 120,
              }}
            >
              Apply Filters
            </Button>
          </div>
        </>
      )}
    </section>
  );
};

export default DashboardFilters;