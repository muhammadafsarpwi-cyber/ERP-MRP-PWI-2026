import { useMemo } from 'react';
import { useSheetDivisions } from '../../../components/sales/SheetGuide';
import { findDefaultOrderCommandDivision } from '../../sales/orderCommandFilters.util';

export const ALL_DIVISIONS = 'ALL';

type Division = Parameters<typeof useSheetDivisions>[0][number];

/**
 * Division rules for the Store registers and entry sheets. A user with one division is locked to it.
 * Everyone else starts in the Spoke Division when they have access to it.
 */
export function useStoreDivision(loaded: Division[]) {
  const { only, options } = useSheetDivisions(loaded);
  const start = useMemo(() => only
    ?? findDefaultOrderCommandDivision(loaded.filter(d => options.some(o => o.value === d.id)))?.id,
  [only, options, loaded]);
  /** The division to filter by. No choice yet means the default, and undefined means all divisions. */
  const resolve = (choice?: string) => only ?? (choice === ALL_DIVISIONS ? undefined : choice ?? start);
  return { only, options, start, resolve };
}
