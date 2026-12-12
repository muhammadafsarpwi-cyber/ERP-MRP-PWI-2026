import React from 'react';
import { Button, Card, DatePicker, Select, Typography, theme } from 'antd';
import { FilterOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import type { FilterOption } from '../../services/dashboardService';
import { DATE_RANGE_PRESET_OPTIONS } from '../dashboard/dashboardShared';
import type { Dashboard2027Filters } from './dashboard2027Data';

interface FilterStripProps {
  draft: Dashboard2027Filters;
  divisions: FilterOption[];
  sections: FilterOption[];
  shifts: FilterOption[];
  pending: boolean;
  loading: boolean;
  /** Updates the draft only. Nothing is fetched until `onApply`. */
  onChange: (next: Dashboard2027Filters) => void;
  onApply: () => void;
}

export const divisionLabel = (d: FilterOption): string => [d.divisionCode, d.name].filter(Boolean).join(' ');

const FilterStrip: React.FC<FilterStripProps> = ({
  draft, divisions, sections, shifts, pending, loading, onChange, onApply,
}) => {
  const { token } = theme.useToken();
  const incomplete = draft.preset === 'custom' && !draft.customRange;

  const field = (label: string, control: React.ReactNode) => (
    <div>
      <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, marginBottom: 4 }}>{label}</div>
      {control}
    </div>
  );
  const select = (
    label: string, allLabel: string, options: Array<{ value: string; label: string }>,
    value: string | undefined, onSelect: (value?: string) => void,
  ) => field(label, (
    <Select
      aria-label={label}
      allowClear
      showSearch
      optionFilterProp="label"
      placeholder={allLabel}
      style={{ width: '100%' }}
      options={options}
      value={value}
      onChange={(v?: string) => onSelect(v)}
    />
  ));

  let note = '';
  if (incomplete) note = 'Select a start and end date to continue.';
  else if (pending) note = 'Changes not applied yet.';
  const scopeNote = draft.sectionId || draft.shiftId ? 'Section and Shift apply to production figures only.' : '';

  return (
    <Card size="small" style={{ borderRadius: token.borderRadiusLG * 2 }} styles={{ body: { padding: 16 } }}>
      <div className="d27-filters">
        {select('Division', 'All Divisions', divisions.map((d) => ({ value: d.id, label: divisionLabel(d) })), draft.divisionId,
          (divisionId) => onChange({ ...draft, divisionId, sectionId: undefined }))}
        {field('Date Range', (
          <Select
            aria-label="Date Range"
            style={{ width: '100%' }}
            options={DATE_RANGE_PRESET_OPTIONS}
            value={draft.preset}
            onChange={(preset) => onChange({ ...draft, preset })}
          />
        ))}
        {draft.preset === 'custom' && field('Custom Dates', (
          <DatePicker.RangePicker
            style={{ width: '100%' }}
            value={draft.customRange ? [dayjs(draft.customRange[0]), dayjs(draft.customRange[1])] : null}
            disabledDate={(d) => d.isAfter(dayjs(), 'day')}
            onChange={(dates) => onChange({
              ...draft,
              customRange: dates?.[0] && dates[1]
                ? [dates[0].format('YYYY-MM-DD'), dates[1].format('YYYY-MM-DD')]
                : undefined,
            })}
          />
        ))}
        {select('Section', 'All Sections', sections.map((s) => ({ value: s.id, label: s.name })), draft.sectionId,
          (sectionId) => onChange({ ...draft, sectionId }))}
        {select('Shift', 'All Shifts', shifts.map((s) => ({ value: s.id, label: s.name })), draft.shiftId,
          (shiftId) => onChange({ ...draft, shiftId }))}
        <Button type="primary" icon={<FilterOutlined />} loading={loading} disabled={incomplete} onClick={onApply}>
          Apply Filters
        </Button>
      </div>
      {(note || scopeNote) && (
        <Typography.Text type="secondary" style={{ display: 'block', marginTop: 10, fontSize: token.fontSizeSM }}>
          {[note, scopeNote].filter(Boolean).join(' ')}
        </Typography.Text>
      )}
    </Card>
  );
};

export default FilterStrip;
