import React, { useEffect, useMemo, useState } from 'react';
import { Select } from 'antd';
import apiService from '../services/api';
import { usePermission } from './usePermission';
import { findDefaultOrderCommandDivision } from '../pages/sales/orderCommandFilters.util';
import { divisionLabel, sellingUnitOf } from '../utils/divisionUnits';

export interface FilterDivision {
  id: string;
  divisionCode: string;
  name: string;
}

export const ALL_DIVISIONS = 'ALL';

export interface UseDivisionFilterOptions {
  /** Only list divisions that sell finished goods (Spoke, Control Cable, WRD). */
  salesOnly?: boolean;
  /** Start on "All Divisions" instead of the default division. */
  defaultAll?: boolean;
}

const extractRows = (res: any): any[] => {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.data?.data)) return res.data.data;
  if (Array.isArray(res?.data?.items)) return res.data.items;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.items)) return res.items;
  return [];
};

/**
 * Division filter state for list pages, following the Sales Analytics pattern:
 * options come from `GET /divisions`, narrowed to the caller's
 * `allowedDivisions` unless `divisionsUnrestricted`. "All Divisions" is offered
 * only when more than one division is available.
 *
 * `divisionParam` is the value to send as `?divisionId=` (undefined for All
 * Divisions or while the list is loading).
 */
export function useDivisionFilter(options: UseDivisionFilterOptions = {}) {
  const { salesOnly = false, defaultAll = false } = options;
  const { allowedDivisions, divisionsUnrestricted } = usePermission();
  const [divisions, setDivisions] = useState<FilterDivision[]>([]);
  const [divisionId, setDivisionId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let list: FilterDivision[] = [];
      try {
        const res: any = await apiService.get<any>('/divisions', { limit: 500 });
        list = extractRows(res)
          .filter((d: any) => d && d.isActive !== false && (!d.status || String(d.status).toUpperCase() === 'ACTIVE'))
          .map((d: any) => ({
            id: String(d.id || '').trim(),
            divisionCode: String(d.divisionCode || d.code || '').trim(),
            name: String(d.name || '').trim(),
          }))
          .filter((d) => d.id && d.name);
      } catch (err) {
        console.error('Failed to load divisions:', err);
      }
      if (list.length === 0) {
        list = allowedDivisions.map((d) => ({ id: d.id, divisionCode: d.divisionCode, name: d.name }));
      }
      if (!divisionsUnrestricted) {
        const allowed = new Set(allowedDivisions.map((d) => d.id));
        list = list.filter((d) => allowed.has(d.id));
      }
      if (salesOnly) list = list.filter((d) => sellingUnitOf(d) !== null);
      if (cancelled) return;
      setDivisions(list);
      setDivisionId((prev) => {
        if (prev && ((prev === ALL_DIVISIONS && list.length > 1) || list.some((d) => d.id === prev))) return prev;
        if (defaultAll && list.length > 1) return ALL_DIVISIONS;
        return findDefaultOrderCommandDivision(list)?.id || list[0]?.id || ALL_DIVISIONS;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [allowedDivisions, divisionsUnrestricted, salesOnly, defaultAll]);

  const activeDivision = useMemo(
    () => (divisionId && divisionId !== ALL_DIVISIONS ? divisions.find((d) => d.id === divisionId) : undefined),
    [divisionId, divisions],
  );

  const divisionOptions = useMemo(
    () => [
      ...divisions.map((d) => ({ value: d.id, label: divisionLabel(d) })),
      ...(divisions.length > 1 ? [{ value: ALL_DIVISIONS, label: 'All Divisions' }] : []),
    ],
    [divisions],
  );

  const divisionParam = divisionId && divisionId !== ALL_DIVISIONS ? divisionId : undefined;

  return {
    divisions,
    divisionId,
    setDivisionId,
    divisionParam,
    activeDivision,
    isAllDivisions: divisionId === ALL_DIVISIONS,
    /** True once the default division has been chosen (gate the first list request on it). */
    ready: divisionId !== null,
    divisionOptions,
  };
}

export type DivisionFilterState = ReturnType<typeof useDivisionFilter>;

/** Header Division select bound to a `useDivisionFilter` state. */
export const DivisionFilterSelect: React.FC<{
  filter: DivisionFilterState;
  width?: number;
  onChange?: (value: string) => void;
}> = ({ filter, width = 220, onChange }) => (
  <Select
    aria-label="Division"
    value={filter.divisionId ?? undefined}
    onChange={(val: string) => {
      filter.setDivisionId(val);
      onChange?.(val);
    }}
    loading={!filter.ready}
    placeholder="Division"
    style={{ width }}
    popupMatchSelectWidth={false}
    options={filter.divisionOptions}
  />
);
