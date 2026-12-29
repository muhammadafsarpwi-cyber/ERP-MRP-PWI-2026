import React, { useRef, useState } from 'react';
import { Button, Tag, Grid, DatePicker, Typography, theme } from 'antd';
import {
  CalendarOutlined, FilterOutlined, ClearOutlined,
  BankOutlined, ApartmentOutlined, BuildOutlined, ClockCircleOutlined, ToolOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import type { DashboardFilters as SystemFilters, FilterOption, MachinePerformanceItem } from '../../services/dashboardService';
import { DATE_RANGE_PRESET_OPTIONS, DateRangePreset, DEFAULT_DATE_RANGE_PRESET, dateRangePresetToFilters } from './dashboardShared';
import { dashboardPeriod } from './dashboardHomeUi';
import {
  getCurrentFiscalYearInfo,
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

  const inlineDivision = screens.lg && !hasDraftChanges && chips.length === 1 && chips[0].key === 'divisionId';
  const expanded = screens.lg || isOpen;

  return (
    <section className="dh-filters" aria-label="Dashboard filters">
      <div className="dh-filters__fields">
        <CardSelectDropdown compact={!!screens.lg}
          label="Date Range"
          title="Select Date Range"
          subtitle="Calendar quarters · Fiscal years run July to June"
          allLabel="This Month"
          hideAllOption
          icon={<CalendarOutlined />}
          options={DATE_RANGE_PRESET_OPTIONS.filter((o) => o.value !== 'lastEntry').map((o) => {
            let subtext: string | undefined =
              o.value === DEFAULT_DATE_RANGE_PRESET ? 'Default view' : undefined;
            if (o.value === 'thisQuarter' || o.value === 'lastQuarter') {
              const { dateFrom, dateTo } = dateRangePresetToFilters(o.value);
              subtext = dashboardPeriod(dateFrom, dateTo);
            } else if (o.value === 'thisYear') subtext = getCurrentFiscalYearInfo().fullLabel;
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
        {!screens.lg && (
          <Button icon={<FilterOutlined />} onClick={() => setIsOpen(!isOpen)} aria-expanded={isOpen}>
            {isOpen ? 'Close Filters' : 'Filters'}
          </Button>
        )}
        {expanded && (
          <>
            {/* 1. Division */}
            <CardSelectDropdown compact={!!screens.lg}
              clearSelection={inlineDivision ? () => onRemove('divisionId') : undefined}
              label="Division"
              title="Switch Division"
              subtitle="Filter figures for a division"
              allLabel="All Divisions"
              allSubtitle="Each unit shown on its own"
              icon={<BankOutlined />}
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
            <CardSelectDropdown compact={!!screens.lg}
              label="Section"
              title="Switch Section"
              subtitle="Filter by workshop section"
              allLabel="All Sections"
              allSubtitle="View all workshop sections"
              icon={!screens.lg && <ApartmentOutlined />}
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
            <CardSelectDropdown compact={!!screens.lg}
              label="Department"
              title="Switch Department"
              subtitle="Filter by shop floor department"
              allLabel="All Departments"
              allSubtitle="View all floor departments"
              icon={!screens.lg && <BuildOutlined />}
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
            <CardSelectDropdown compact={!!screens.lg}
              label="Shift"
              title="Select Shift"
              subtitle="Filter by operating shift"
              allLabel="All Shifts"
              allSubtitle="All scheduled work shifts"
              icon={!screens.lg && <ClockCircleOutlined />}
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
            <CardSelectDropdown compact={!!screens.lg}
              label="Machine"
              title="Select Machine"
              subtitle="Filter by production equipment"
              allLabel="All Machines"
              allSubtitle="All machines on the floor"
              icon={!screens.lg && <ToolOutlined />}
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
          </>
        )}
        {(expanded || hasDraftChanges) && (
          <Button
            type="primary"
            icon={<FilterOutlined />}
            loading={loading}
            onClick={() => { onApply(); setIsOpen(false); }}
          >
            Apply Filters
          </Button>
        )}
        {expanded && (
          <Button type="text" title="Clear Filters" aria-label="Clear Filters" icon={<ClearOutlined />} disabled={!hasAnyFilter} onClick={onReset} />
        )}
      </div>
      <div className="dh-filters__applied">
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
        {!inlineDivision && chips.length > 0 && (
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
        {hasDraftChanges && <Typography.Text type="secondary" role="status">Changes not applied yet</Typography.Text>}
      </div>
    </section>
  );
};

export default DashboardFilters;
