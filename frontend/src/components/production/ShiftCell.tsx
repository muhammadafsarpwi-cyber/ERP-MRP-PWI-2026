import React from 'react';
import { theme } from 'antd';
import { ShiftBadge } from '../shared';
import { formatShiftLabel, shiftLabelParts, type ShiftLike } from '../../pages/production/shiftLabel';

/** Table cell: shift name, with its time window and overtime underneath. */
const ShiftCell: React.FC<{ shift?: ShiftLike | null; overtimeHours?: number; handPacking?: boolean }> = ({
  shift, overtimeHours, handPacking,
}) => {
  const { token } = theme.useToken();
  const parts = shiftLabelParts(shift, { overtimeHours, handPacking });
  if (!parts) return <span style={{ color: token.colorTextSecondary }}>—</span>;
  const label = formatShiftLabel(shift, { overtimeHours, handPacking });
  return (
    <div style={{ lineHeight: 1.25 }}>
      <ShiftBadge shift={{ name: parts.name }} tooltip={label} />
      {(parts.window || parts.overtime) && (
        <div style={{
          fontSize: token.fontSizeSM, color: token.colorTextSecondary, marginTop: token.marginXXS,
          whiteSpace: 'normal', fontVariantNumeric: 'tabular-nums',
        }}>
          {parts.window && <span style={{ whiteSpace: 'nowrap' }}>({parts.window})</span>}
          {parts.overtime && <span style={{ whiteSpace: 'nowrap' }}> {parts.overtime}</span>}
        </div>
      )}
    </div>
  );
};

export default ShiftCell;
