import React from 'react';
import { Select, type SelectProps } from 'antd';
import { reasons } from './downtimeReasons';

const options = reasons.map(label => ({ label, value: label }));
type Props = Pick<SelectProps<string>, 'id' | 'value' | 'onChange' | 'placeholder' | 'size' | 'className' | 'style' | 'disabled'>;

export const DowntimeReasonSelect: React.FC<Props> = ({ style, ...props }) => (
  <Select<string>
    {...props}
    style={{ width: '100%', ...style }}
    popupMatchSelectWidth={false}
    popupClassName="production-select-popup"
    styles={{ popup: { root: { zIndex: 99999, minWidth: 290 } } }}
    virtual={false}
    options={options}
  />
);

export default DowntimeReasonSelect;
