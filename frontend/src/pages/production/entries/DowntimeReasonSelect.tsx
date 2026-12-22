import React, { useState } from 'react';
import { Button, Input, Select, Space, message, theme, type SelectProps } from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import usePermission from '../../../hooks/usePermission';
import apiService from '../../../services/api';
import { addCachedDowntimeReason } from '../../../services/lookupsCache';
import { builtInReason, reasons } from './downtimeReasons';

type Lookup = { id: string; name: string; code?: string };
type Props = Pick<SelectProps<string>, 'id' | 'value' | 'onChange' | 'placeholder' | 'size' | 'className' | 'style' | 'disabled'> & {
  lookups?: Lookup[];
};

export const DowntimeReasonSelect: React.FC<Props> = ({ style, lookups = [], ...props }) => {
  const { token } = theme.useToken();
  const { isAdmin } = usePermission();
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const labels = new Set<string>(reasons);
  for (const { name } of lookups) {
    if (name.trim() && !builtInReason(name)) labels.add(name.trim());
  }
  const options = Array.from(labels, label => ({ label, value: label }));

  const addReason = async () => {
    const name = draft.trim();
    if (!isAdmin || props.disabled || saving || !name) return;
    const existing = builtInReason(name) ?? options.find(o => o.label.toLowerCase() === name.toLowerCase())?.label;
    setSaving(true);
    try {
      let label = existing;
      if (!label) {
        const { data } = await apiService.post<{ data: Lookup }>('/production/downtime-reasons', { name });
        if (!data?.id || !data.name?.trim()) throw new Error('Missing downtime reason');
        addCachedDowntimeReason(data);
        label = data.name.trim();
      }
      props.onChange?.(label, { label, value: label });
      setDraft('');
      setOpen(false);
    } catch {
      message.error('Could not save the downtime reason. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Select<string>
      {...props}
      style={{ width: '100%', ...style }}
      popupMatchSelectWidth={false}
      popupClassName="production-select-popup"
      styles={{ popup: { root: { zIndex: 99999, minWidth: 290 } } }}
      virtual={false}
      options={options}
      open={open}
      onOpenChange={setOpen}
      popupRender={isAdmin ? menu => (
        <>
          {menu}
          <Space.Compact
            style={{ width: '100%', padding: token.paddingXS, borderTop: token.lineWidth + 'px solid ' + token.colorBorderSecondary }}
            onKeyDown={event => {
              if (event.key !== 'Escape') event.stopPropagation();
            }}
          >
            <Input
              style={{ height: token.controlHeight }}
              aria-label="New downtime reason"
              placeholder="New downtime reason"
              maxLength={255}
              value={draft}
              disabled={saving}
              onChange={event => setDraft(event.target.value)}
              onPressEnter={event => {
                event.preventDefault();
                void addReason();
              }}
            />
            <Button icon={<PlusOutlined />} loading={saving} disabled={!draft.trim()} onClick={addReason}>
              Add
            </Button>
          </Space.Compact>
        </>
      ) : undefined}
    />
  );
};

export default DowntimeReasonSelect;
