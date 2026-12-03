import React from 'react';
import { Badge, Button, Input, Tag, theme } from 'antd';
import { FilterOutlined, SearchOutlined } from '@ant-design/icons';

export interface FilterToolbarChip {
  key: string;
  label: string;
  value: React.ReactNode;
}

export interface FilterToolbarLeadProps {
  /** Search box, always the first control so users can search without opening the filters. */
  search?: {
    value: string;
    onChange: (value: string) => void;
    onPressEnter?: () => void;
    placeholder: string;
    width?: number | string;
    ariaLabel?: string;
  };
  /** Filters / Close Filters (N) toggle. Omit when the screen has no filter panel. */
  toggle?: {
    open: boolean;
    onToggle: () => void;
    count?: number;
    testId?: string;
  };
  chips?: FilterToolbarChip[];
  onRemoveChip?: (key: string) => void;
  /** "Clear all" link, shown when there is anything to clear. */
  onClearAll?: () => void;
  showClearAll?: boolean;
  /** Extra controls placed after the chips (e.g. a count). */
  children?: React.ReactNode;
}

/**
 * Standard left side of a filter toolbar, shared by Store and Maintenance:
 *
 *   [Search ...........] [Filters (N)] [chip ×] [chip ×] Clear all
 *
 * Colours come from Ant Design theme tokens only, so Light, Dark, Crystal and
 * System themes all render correctly. On narrow screens the search box takes
 * the full row and the rest wraps below it.
 */
const FilterToolbarLead: React.FC<FilterToolbarLeadProps> = ({
  search,
  toggle,
  chips = [],
  onRemoveChip,
  onClearAll,
  showClearAll,
  children,
}) => {
  const { token } = theme.useToken();
  const count = toggle?.count ?? chips.length;
  const canClear = showClearAll ?? chips.length > 0;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: '1 1 auto', minWidth: 0 }}>
      {search && (
        <Input
          allowClear
          aria-label={search.ariaLabel || 'Search'}
          prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
          placeholder={search.placeholder}
          value={search.value}
          onChange={(e) => search.onChange(e.target.value)}
          onPressEnter={search.onPressEnter}
          style={{
            flex: '1 1 220px',
            width: search.width ?? 280,
            maxWidth: search.width ?? 340,
            minWidth: 0,
            borderRadius: token.borderRadius,
          }}
        />
      )}

      {toggle && (
        <Button
          type={toggle.open ? 'primary' : 'default'}
          icon={<FilterOutlined />}
          onClick={toggle.onToggle}
          aria-expanded={toggle.open}
          data-testid={toggle.testId}
          style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <span>{toggle.open ? 'Close Filters' : 'Filters'}</span>
          {count > 0 && (
            <Badge
              count={count}
              style={{
                backgroundColor: toggle.open ? token.colorBgContainer : token.colorPrimary,
                color: toggle.open ? token.colorPrimary : token.colorTextLightSolid,
                fontWeight: 700,
                boxShadow: 'none',
              }}
            />
          )}
        </Button>
      )}

      {chips.map((chip) => (
        <Tag
          key={chip.key}
          closable={!!onRemoveChip}
          onClose={(e) => {
            e.preventDefault();
            onRemoveChip?.(chip.key);
          }}
          style={{
            borderRadius: token.borderRadiusLG,
            padding: '2px 8px',
            fontSize: 12,
            marginInlineEnd: 0,
            background: token.colorPrimaryBg,
            borderColor: token.colorPrimaryBorder,
            color: token.colorPrimaryText,
          }}
        >
          <strong>{chip.label}:</strong> {chip.value}
        </Tag>
      ))}

      {onClearAll && canClear && (
        <Button type="link" size="small" danger onClick={onClearAll} style={{ fontSize: 12, padding: '0 4px', fontWeight: 600 }}>
          Clear all
        </Button>
      )}

      {children}
    </div>
  );
};

export default FilterToolbarLead;
