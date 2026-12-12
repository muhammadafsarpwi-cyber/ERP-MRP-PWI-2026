import React from 'react';
import { theme } from 'antd';
import { paletteSwatch, PaletteDef, ThemeMode } from './palettes';

/** The palette's three colours as dots, shown beside its name. */
export const PaletteDots: React.FC<{ palette: PaletteDef; mode: ThemeMode; size?: number }> = ({
  palette, mode, size = 14,
}) => {
  const { token } = theme.useToken();
  return (
    <span aria-hidden="true" style={{ display: 'inline-flex', gap: 3, flexShrink: 0 }}>
      {paletteSwatch(palette, mode).map((color, index) => (
        <span
          key={index}
          style={{ width: size, height: size, borderRadius: '50%', background: color, border: `1px solid ${token.colorTextTertiary}` }}
        />
      ))}
    </span>
  );
};

export default PaletteDots;
