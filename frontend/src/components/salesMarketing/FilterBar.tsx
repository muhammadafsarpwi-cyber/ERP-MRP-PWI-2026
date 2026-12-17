import React from 'react';
import { Button, DatePicker, Select, Space, theme } from 'antd';
import { FilterOutlined, FileExcelOutlined, FilePdfOutlined, PrinterOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { DATE_PRESET_OPTIONS, DIVISION_OPTIONS, type DashboardFilters } from './salesMarketingData';
import type { CustomerOption } from './useSalesMarketingData';

interface FilterBarProps {
  draft: DashboardFilters;
  onDraftChange: (next: DashboardFilters) => void;
  onApply: () => void;
  onReset: () => void;
  dirty: boolean;
  loading: boolean;
  customers: CustomerOption[];
  canExport: boolean;
  onExportExcel: () => void;
  onExportPdf: () => void;
  onPrint: () => void;
}

const FieldLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token } = theme.useToken();
  return (
    <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary, fontWeight: 600, marginBottom: 4, letterSpacing: 0.2 }}>
      {children}
    </div>
  );
};

const FilterBar: React.FC<FilterBarProps> = ({
  draft,
  onDraftChange,
  onApply,
  onReset,
  dirty,
  loading,
  customers,
  canExport,
  onExportExcel,
  onExportPdf,
  onPrint,
}) => {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'flex-end',
        justifyContent: 'space-between',
        gap: token.marginSM,
        padding: token.paddingMD,
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowTertiary,
      }}
    >
      <Space wrap size={token.marginSM} align="end">
        <div>
          <FieldLabel>Division</FieldLabel>
          <Select
            style={{ width: 280 }}
            value={draft.division}
            options={DIVISION_OPTIONS}
            onChange={(division) => onDraftChange({ ...draft, division })}
          />
        </div>
        <div>
          <FieldLabel>Date Range</FieldLabel>
          <Space.Compact>
            <Select
              style={{ width: 150 }}
              value={draft.preset}
              options={DATE_PRESET_OPTIONS}
              onChange={(preset) => onDraftChange({ ...draft, preset, customRange: preset === 'CUSTOM' ? draft.customRange : null })}
            />
            {draft.preset === 'CUSTOM' && (
              <DatePicker.RangePicker
                format="DD MMM YYYY"
                allowClear={false}
                value={draft.customRange ? [dayjs(draft.customRange[0]), dayjs(draft.customRange[1])] : null}
                onChange={(range) =>
                  onDraftChange({
                    ...draft,
                    customRange:
                      range && range[0] && range[1] ? [range[0].format('YYYY-MM-DD'), range[1].format('YYYY-MM-DD')] : null,
                  })
                }
              />
            )}
          </Space.Compact>
        </div>
        <div>
          <FieldLabel>Customer</FieldLabel>
          <Select
            style={{ width: 280 }}
            allowClear
            showSearch
            placeholder="All Customers"
            optionFilterProp="label"
            value={draft.customerId ?? undefined}
            options={customers}
            onChange={(customerId) => onDraftChange({ ...draft, customerId: customerId ?? null })}
          />
        </div>
        <Space>
          <Button
            type="primary"
            icon={<FilterOutlined />}
            loading={loading}
            disabled={draft.preset === 'CUSTOM' && !draft.customRange}
            onClick={onApply}
          >
            Apply Filters
          </Button>
          <Button icon={<ReloadOutlined />} onClick={onReset} disabled={loading}>
            Reset
          </Button>
          {dirty && (
            <span style={{ color: token.colorWarningText, fontSize: token.fontSizeSM }}>Filters changed — click Apply Filters</span>
          )}
        </Space>
      </Space>
      <Space wrap>
        <Button icon={<FileExcelOutlined />} disabled={!canExport} onClick={onExportExcel}>
          Export Excel
        </Button>
        <Button icon={<FilePdfOutlined />} disabled={!canExport} onClick={onExportPdf}>
          Export PDF
        </Button>
        <Button icon={<PrinterOutlined />} disabled={!canExport} onClick={onPrint}>
          Print View
        </Button>
      </Space>
    </div>
  );
};

export default FilterBar;
