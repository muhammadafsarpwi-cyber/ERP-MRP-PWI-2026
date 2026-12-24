import { useMemo, useRef, useState } from 'react';
import apiService from '../../../services/api';
import { triggerTabRefresh } from '../../../services/tabSessionCache';
import { formatApiError } from '../../../utils/apiError';
import { CUTTING_URL, fetchAllCuts, fetchCuttingFormData, type CuttingFormData } from '../cutting/cutData';
import {
  cutIssues, cutPayload, cutTotals, isSameCut, refText, setupIssue, viewCuts, type Cut, type CutRun,
} from './cuttingSheet.util';
import type { Hours } from './fastSheet.util';

/** A cut that was sent without an answer, and the register entries that were there before. */
interface Unclear { key: number; sent: ReturnType<typeof cutPayload>; known: Set<string> }

/** The cuts of one shift: their setup, quantities and posting. Production Entry 2028 owns the steps and the header. */
export function useCuttingSheet(hours: Hours, overtimeHours: number) {
  const [data, setData] = useState<CuttingFormData | null>(null);
  const [storeId, setStoreId] = useState<string>();
  const [cuts, setCuts] = useState<Cut[]>([]);
  const [postingKey, setPostingKey] = useState<number>();
  const [unclear, setUnclear] = useState<Unclear>();
  const lastKey = useRef(0);

  const newCut = (stationNo: string, from?: Partial<Cut>): Cut => {
    lastKey.current += 1;
    return {
      stationNo, cutLengthMm: null, weightPerMetre: null, outputPcs: null, scrapMetres: null, operator: '', ...from, key: lastKey.current,
    };
  };
  const patch = (key: number, change: Partial<Cut>) => setCuts((all) => all.map((c) => (c.key === key ? { ...c, ...change } : c)));

  /** Fresh stock for the sheet. Cuts already typed stay. Posted ones leave when the shift was picked anew. */
  const open = (loaded: CuttingFormData, keepPosted: boolean) => {
    setData(loaded);
    setStoreId((current) => (loaded.warehouses.find((w) => w.id === current)
      ?? loaded.warehouses.find((w) => loaded.coils.some((c) => c.stock[w.id] > 0))
      ?? loaded.warehouses[0])?.id);
    setCuts((all) => {
      const kept = keepPosted ? all : all.filter((c) => !c.posted);
      return kept.length ? kept : [newCut(loaded.stations[0] ?? '')];
    });
  };
  const reset = () => { setCuts([]); setUnclear(undefined); };

  /** The next cut is for the same customer order as the one before. With `from` it is another length of the same coil. */
  const add = (from?: Cut) => setCuts((all) => {
    const source = from ?? all[all.length - 1];
    const line = from && data?.orderLines.find((l) => l.orderItemId === from.orderItemId);
    const cut = newCut(source?.stationNo ?? data?.stations[0] ?? '', {
      customerId: source?.customerId,
      orderId: source?.orderId,
      // An ordered coil is cut to any length. An ordered piece is one length, so another length is another order item.
      ...(from && { coilId: from.coilId, operator: from.operator, orderItemId: line?.kind === 'COIL' ? from.orderItemId : undefined }),
    });
    const at = from ? all.findIndex((c) => c.key === from.key) + 1 : all.length;
    return [...all.slice(0, at), cut, ...all.slice(at)];
  });
  const remove = (key: number) => setCuts((all) => all.filter((c) => c.key !== key));

  const views = useMemo(() => viewCuts(cuts, data, storeId, hours, overtimeHours), [cuts, data, storeId, hours, overtimeHours]);
  const openViews = useMemo(() => views.filter((v) => !v.cut.posted), [views]);
  const blocks = useMemo(() => Object.fromEntries(
    openViews.map((v) => [v.cut.key, setupIssue(v)] as const).filter(([, reason]) => reason),
  ) as Record<number, string>, [openViews]);
  const issues = useMemo(() => Object.fromEntries(
    openViews.map((v) => [v.cut.key, cutIssues(v, views, hours)] as const).filter(([, found]) => found.length),
  ) as Record<number, string[]>, [openViews, views, hours]);
  const totals = useMemo(() => cutTotals(views), [views]);

  const numberOf = (key: number) => cuts.findIndex((c) => c.key === key) + 1;
  const registerOf = ({ entryDate, shiftId }: Pick<CutRun, 'entryDate' | 'shiftId'>) => fetchAllCuts({ dateFrom: entryDate, dateTo: entryDate, shiftId });
  /** Open tabs of the register and Daily Production Entry show the new entries at once. */
  const refreshTabs = () => { triggerTabRefresh(CUTTING_URL); triggerTabRefresh('/production/entries'); };

  /**
   * Posts the open cuts one after the other through the cutting endpoint, each in its own transaction.
   * Stops at the first one that fails and returns what to tell the user, or null when all are posted.
   */
  const post = async (run: Omit<CutRun, 'warehouseId'>): Promise<string | null> => {
    if (!storeId) return 'Select the Finished Goods store.';
    let known: Set<string>;
    try {
      known = new Set((await registerOf(run)).map((e) => e.id));
    } catch (err) {
      return `${formatApiError(err, 'The cutting register could not be read.')} Nothing was posted.`;
    }
    let done = 0;
    let failure: string | null = null;
    for (const view of openViews) {
      const { key } = view.cut;
      const sent = cutPayload(view, { ...run, warehouseId: storeId });
      setPostingKey(key);
      try {
        const { data: posted } = await apiService.post<{ data: { id: string; entryNumber: string } }>(CUTTING_URL, sent, { silent: true });
        // The hours are kept as posted, so the cuts still open do not share them again.
        patch(key, { posted, runningHours: view.hours });
        done += 1;
      } catch (err) {
        const name = `Cut ${numberOf(key)} (${refText(view.piece)})`;
        const answer = (err as { response?: { status?: number } })?.response?.status;
        if (answer && answer < 502) {
          failure = `${name} was not posted. ${formatApiError(err, 'The server refused it.')}`;
        } else {
          // No answer, or a gateway that gave up waiting: the server may still finish the save.
          setUnclear({ key, sent, known });
          failure = `The server did not answer in time, so ${name} may already be posted. Wait a minute, then press Check Register.`;
        }
        break;
      }
    }
    setPostingKey(undefined);
    if (done) refreshTabs();
    if (failure) {
      if (done) failure += `\n${done === 1 ? '1 cut was' : `${done} cuts were`} posted and will not be sent again.`;
      // The stock shown must match what the store holds now.
      await fetchCuttingFormData().then(setData).catch(() => undefined);
    }
    return failure;
  };

  /** After a missing answer: finds out from the register whether that cut was posted. Never sends it again by itself. */
  const check = async (): Promise<string | null> => {
    if (!unclear) return null;
    const { key, sent, known } = unclear;
    const mine = new Set(cuts.map((c) => c.posted?.id));
    try {
      const found = (await registerOf(sent)).find((e) => !known.has(e.id) && !mine.has(e.id) && isSameCut(e, sent));
      setData(await fetchCuttingFormData());
      setUnclear(undefined);
      if (!found) return `Cut ${numberOf(key)} is not in the register, so it was not posted. Post it now.`;
      patch(key, { posted: { id: found.id, entryNumber: found.entryNumber }, runningHours: sent.runningHours });
      refreshTabs();
      return null;
    } catch (err) {
      return formatApiError(err, 'The cutting register could not be read. Try again.');
    }
  };

  return {
    data, storeId, setStoreId, cuts, views, openViews, blocks, issues, totals, postingKey, numberOf,
    unclear: unclear?.key,
    done: cuts.length > 0 && !openViews.length,
    ready: openViews.length - Object.keys(issues).length,
    store: data?.warehouses.find((w) => w.id === storeId),
    open, reset, add, remove, patch, post, check,
  };
}

export type CuttingSheet = ReturnType<typeof useCuttingSheet>;
