import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import apiService from '../../../services/api';
import type { StoreFilterOption, StoreFilterValues } from './StoreFilterBar';

export interface StoreOrgStore {
  id: string;
  storeCode: string;
  storeName: string;
  storeType?: string;
  warehouseId?: string;
  divisionId?: string | null;
  sectionId?: string | null;
  departmentId?: string | null;
}

const listOf = (raw: any): any[] => (Array.isArray(raw) ? raw : raw?.data?.items || raw?.data || raw?.items || []);

const toOption = (r: any, codeKeys: string[]): StoreFilterOption => {
  const code = codeKeys.map((k) => r?.[k]).find(Boolean);
  return { value: r.id, label: r.name || code || r.id, subtext: code || undefined };
};

/**
 * Division -> Section -> Department -> Store options for the Store filter bar.
 * Sections and departments load for the division / section picked in the draft
 * (see `StoreFilterBar.onDraftChange`) and stay cached, so applied chips keep their labels.
 * Keys used: divisionId, sectionId, departmentId, storeId.
 */
export function useStoreOrgOptions() {
  const [divisions, setDivisions] = useState<StoreFilterOption[]>([]);
  const [stores, setStores] = useState<StoreOrgStore[]>([]);
  const [loading, setLoading] = useState(true);
  const [sectionsByDivision, setSectionsByDivision] = useState<Record<string, StoreFilterOption[]>>({});
  const [departmentsByKey, setDepartmentsByKey] = useState<Record<string, StoreFilterOption[]>>({});
  const requested = useRef(new Set<string>());

  useEffect(() => {
    let alive = true;
    (async () => {
      const [divRes, storeRes] = await Promise.allSettled([
        apiService.get<any>('/dashboard/divisions'),
        apiService.get<any>('/store/stores'),
      ]);
      if (!alive) return;
      if (divRes.status === 'fulfilled') setDivisions(listOf(divRes.value).map((d) => toOption(d, ['divisionCode', 'division_code'])));
      if (storeRes.status === 'fulfilled') setStores(listOf(storeRes.value));
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  /** Load the sections / departments the draft needs (call from onDraftChange). */
  const ensure = useCallback((draft: StoreFilterValues) => {
    const div = draft.divisionId;
    const sec = draft.sectionId;
    if (div && !requested.current.has(`s:${div}`)) {
      requested.current.add(`s:${div}`);
      apiService
        .get<any>('/dashboard/sections', { divisionId: div })
        .then((res) =>
          setSectionsByDivision((prev) => ({
            ...prev,
            [div]: listOf(res).map((s) => toOption(s, ['sectionCode', 'section_code'])),
          })),
        )
        .catch(() => requested.current.delete(`s:${div}`));
    }
    const deptKey = `${div || ''}|${sec || ''}`;
    if ((div || sec) && !requested.current.has(`d:${deptKey}`)) {
      requested.current.add(`d:${deptKey}`);
      const params: Record<string, string> = {};
      if (div) params.divisionId = div;
      if (sec) params.sectionId = sec;
      apiService
        .get<any>('/dashboard/departments', params)
        .then((res) =>
          setDepartmentsByKey((prev) => ({
            ...prev,
            [deptKey]: listOf(res).map((d) => toOption(d, ['departmentCode', 'department_code'])),
          })),
        )
        .catch(() => requested.current.delete(`d:${deptKey}`));
    }
  }, []);

  const sectionOptions = useCallback(
    (draft: StoreFilterValues) => (draft.divisionId ? sectionsByDivision[draft.divisionId] || [] : []),
    [sectionsByDivision],
  );

  const departmentOptions = useCallback(
    (draft: StoreFilterValues) =>
      draft.divisionId || draft.sectionId ? departmentsByKey[`${draft.divisionId || ''}|${draft.sectionId || ''}`] || [] : [],
    [departmentsByKey],
  );

  const storesFor = useCallback(
    (draft: StoreFilterValues) =>
      stores.filter(
        (s) =>
          (!draft.divisionId || s.divisionId === draft.divisionId) &&
          (!draft.sectionId || !s.sectionId || s.sectionId === draft.sectionId) &&
          (!draft.departmentId || !s.departmentId || s.departmentId === draft.departmentId),
      ),
    [stores],
  );

  const storeOptions = useCallback(
    (draft: StoreFilterValues) => storesFor(draft).map((s) => ({ value: s.id, label: `${s.storeCode} - ${s.storeName}` })),
    [storesFor],
  );

  const storeById = useMemo(() => new Map(stores.map((s) => [s.id, s])), [stores]);

  return { loading, divisions, stores, storeById, ensure, sectionOptions, departmentOptions, storeOptions, storesFor };
}

export default useStoreOrgOptions;
