import React, { useMemo } from 'react';
import { theme } from 'antd';
import { usePermission } from '../../hooks/usePermission';
import './SheetGuide.css';

/** Picker label: name first, then the code. */
export const nameCode = (name?: string | null, code?: string | null) =>
  [name?.trim(), code?.trim() && `[${code.trim()}]`].filter(Boolean).join(' · ');

interface Division { id: string; divisionCode?: string; code?: string; name?: string; divisionName?: string }

/**
 * The divisions a form may offer. The signed-in user's own access decides, because loaded lists
 * can outlive a user switch. A user with one division gets it preset and fixed.
 */
export function useSheetDivisions(loaded: Division[]) {
  const { divisionsUnrestricted, allowedDivisions } = usePermission();
  return useMemo(() => {
    const divisions: Division[] = divisionsUnrestricted ? loaded : allowedDivisions;
    return {
      only: !divisionsUnrestricted && divisions.length === 1 ? divisions[0].id : undefined,
      options: divisions.map(d => ({
        value: d.id, label: nameCode(d.name || d.divisionName, d.divisionCode || d.code) || 'Division',
      })),
    };
  }, [divisionsUnrestricted, allowedDivisions, loaded]);
}

/**
 * Colors every .sheet-required field inside it: soft red while empty or invalid, soft green once filled.
 * The stylesheet reads the control itself, so preset and loaded values count without watching the form.
 */
export function SheetGuide({ className, children }: { className?: string; children: React.ReactNode }) {
  const { token } = theme.useToken();
  return <div className={['sheet-guide', className].filter(Boolean).join(' ')} style={{
    '--guide-empty-bg': token.colorErrorBg, '--guide-empty-border': token.colorErrorBorder,
    '--guide-filled-bg': token.colorSuccessBg, '--guide-filled-border': token.colorSuccessBorder,
  } as React.CSSProperties}>{children}</div>;
}
