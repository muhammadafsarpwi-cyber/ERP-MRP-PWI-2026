import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import apiService from '../../../services/api';
import { triggerTabRefresh } from '../../../services/tabSessionCache';
import { formatApiError } from '../../../utils/apiError';
import type { PackingSocChoice } from '../packing/HandPackingEntry';
import type { Hours } from './fastSheet.util';
import {
  SAFETY_STOCK, batchName, isSameBatch, itemText, lastBatchNumber, lastStation, packIssues, packPayload, packTotals, partOf, readyStock, setupIssue,
  usableStock, viewPacks, type BalanceRow, type BatchRow, type BomLine, type Pack, type PackDetail, type PackDetails, type PackItem, type PackRun, type PackStores, type PackingData,
  type SentBatch,
} from './packingSheet.util';

export const PACKING_SCREEN = '/production/packing?tab=packing-entry';
const ENTRIES_URL = '/production/entries';

/** Stock, orders and batch numbers must be the ones of this moment, never a copy the server kept. */
const live = <T,>(url: string, params?: Record<string, unknown>) => apiService.get<T>(url, params, { silent: true, forceRefresh: true });

/** The packing batches saved last, of any day. */
export const fetchNewestBatches = async (): Promise<BatchRow[]> => (await live<{ data?: BatchRow[] }>(ENTRIES_URL, {
  machineNo: 'HAND-PACK', limit: 50, sortBy: 'createdAt', sortDir: 'DESC', allDates: true,
})).data ?? [];

/** Spoke finished goods. Nipples are finished goods too, but they have their own department. */
export async function fetchPackingData(divisionId: string, stores: PackStores, uoms: Array<{ id: string; code: string }>): Promise<PackingData> {
  type Row = PackItem & { status?: string; isActive?: boolean; divisionId?: string | null };
  const [items, batches] = await Promise.all([
    live<{ data?: Row[] }>('/master-data/items', { itemType: 'FINISHED_GOOD', limit: 1000 }),
    // Only used to preset the station.
    fetchNewestBatches().catch(() => []),
  ]);
  return {
    stores,
    units: Object.fromEntries(uoms.map((u) => [u.id, u.code])),
    station: lastStation(batches),
    items: (items.data ?? [])
      .filter((i) => i.divisionId === divisionId && i.isActive !== false && (i.status ?? 'ACTIVE') === 'ACTIVE' && !/(^|-)NP-/i.test(i.itemCode))
      .map(({ id, itemCode, name, packagingSize }) => ({ id, itemCode, name, packagingSize: Number(packagingSize) || 0 }))
      .sort((a, b) => a.itemCode.localeCompare(b.itemCode)),
  };
}

async function fetchDetail(itemId: string, source: PackingData): Promise<PackDetail> {
  const [bom, orders, readyPieces] = await Promise.all([
    live<{ data?: { lines?: BomLine[] } | null }>(`/bom/product/${itemId}`),
    live<PackingSocChoice[]>(`${ENTRIES_URL}/packing-soc-options`, { itemId }),
    // For information only, so a failed read does not stop the packing. One row holds all batches of the store.
    live<{ data?: BalanceRow[] }>('/inventory/balances', { itemId, warehouseId: source.stores.finished.id, consolidate: true, limit: 1 })
      .then((res) => readyStock(res.data ?? [])).catch(() => null),
  ]);
  const lines = (bom.data?.lines ?? []).filter((l) => l.isActive !== false && Number(l.quantity) > 0);
  const parts = await Promise.all(lines.map(async (line) => {
    const part = partOf(line, source);
    const { data } = await live<{ data: number | string | { available?: number | string } }>(
      '/inventory/balances/available', { itemId: part.id, warehouseId: part.store.id },
    );
    const available = Number(typeof data === 'object' ? data?.available : data);
    if (!Number.isFinite(available)) throw new Error(`No stock figure for ${part.code}`);
    return { ...part, available: usableStock(available, part.unit) };
  }));
  return { hasBom: parts.length > 0, parts, readyPieces, orders: orders.filter((o) => o.customer?.trim() && o.remainingGross > 0) };
}

/** A batch that was sent without an answer. */
interface Unclear extends SentBatch { key: number; downtimeMinutes: number }

/** The packing batches of one shift: their setup, cartons and posting. Production Entry 2028 owns the steps and the header. */
export function usePackingSheet() {
  const [data, setData] = useState<PackingData | null>(null);
  const [details, setDetails] = useState<PackDetails>({});
  const [packs, setPacks] = useState<Pack[]>([]);
  const [postingKey, setPostingKey] = useState<number>();
  const [unclear, setUnclear] = useState<Unclear>();
  const lastKey = useRef(0);
  /** The newest request per item. Answers to older ones are dropped. */
  const asked = useRef<Record<string, number>>({});

  const newPack = (from: Partial<Pack>): Pack => {
    lastKey.current += 1;
    return { customer: SAFETY_STOCK, mode: 'FULL_SET', cartons: null, ...from, key: lastKey.current };
  };
  const patch = (key: number, change: Partial<Pack>) => setPacks((all) => all.map((p) => (p.key === key ? { ...p, ...change } : p)));

  /** Reads parts, stock and open orders. `quiet` leaves the old figures on screen until the new ones are here. */
  const loadDetails = useCallback(async (itemIds: string[], source: PackingData, quiet = false) => {
    if (!quiet) setDetails((all) => ({ ...all, ...Object.fromEntries(itemIds.map((id) => [id, 'loading' as const])) }));
    await Promise.all(itemIds.map(async (id) => {
      const turn = (asked.current[id] ?? 0) + 1;
      asked.current[id] = turn;
      const found = await fetchDetail(id, source).catch(() => 'failed' as const);
      if (asked.current[id] === turn) setDetails((all) => ({ ...all, [id]: found }));
    }));
  }, []);

  useEffect(() => {
    if (!data) return;
    const missing = new Set(packs.flatMap((p) => (p.itemId && !p.posted && !details[p.itemId] ? [p.itemId] : [])));
    if (missing.size) void loadDetails([...missing], data);
  }, [data, packs, details, loadDetails]);

  /** Fresh stock for the sheet. Batches already typed stay. Posted ones leave when the shift was picked anew. */
  const open = (loaded: PackingData, keepPosted: boolean) => {
    setData(loaded);
    setDetails({});
    setPacks((all) => {
      const kept = keepPosted ? all : all.filter((p) => !p.posted);
      return kept.length ? kept : [newPack({ station: loaded.station })];
    });
  };
  const reset = () => { setPacks([]); setUnclear(undefined); };

  /** The next batch comes from the same station. With `from` it is the same item and packing, for another order. */
  const add = (from?: Pack) => setPacks((all) => {
    const source = from ?? all[all.length - 1];
    const pack = newPack({
      station: source?.station ?? data?.station, style: source?.style, ...(from && { itemId: from.itemId, mode: from.mode }),
    });
    const at = from ? all.findIndex((p) => p.key === from.key) + 1 : all.length;
    return [...all.slice(0, at), pack, ...all.slice(at)];
  });
  const remove = (key: number) => setPacks((all) => all.filter((p) => p.key !== key));

  const views = useMemo(() => viewPacks(packs, data, details), [packs, data, details]);
  const openViews = useMemo(() => views.filter((v) => !v.pack.posted), [views]);
  const blocks = useMemo(() => Object.fromEntries(
    openViews.map((v) => [v.pack.key, setupIssue(v)] as const).filter(([, reason]) => reason),
  ) as Record<number, string>, [openViews]);
  const issues = useMemo(() => Object.fromEntries(
    openViews.map((v) => [v.pack.key, packIssues(v)] as const).filter(([, found]) => found.length),
  ) as Record<number, string[]>, [openViews]);
  const totals = useMemo(() => packTotals(views), [views]);

  const numberOf = (key: number) => packs.findIndex((p) => p.key === key) + 1;
  /** An open Daily Production Entry tab shows the new batches at once. */
  const refreshTabs = () => triggerTabRefresh(ENTRIES_URL);
  /** Stock and orders after a posting that did not finish. */
  const refreshDetails = async (list: Pack[]) => {
    const ids = [...new Set(list.flatMap((p) => p.itemId ?? []))];
    if (data) await loadDetails(ids, data, true);
  };

  /**
   * Posts the open batches one after the other, each in its own transaction and under the next batch number.
   * Stops at the first one that fails and returns what to tell the user, or null when all are posted.
   */
  const post = async (run: Omit<PackRun, 'hours'> & { hours: Hours }): Promise<string | null> => {
    if (!data) return null;
    const year = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }).slice(0, 4);
    let number: number;
    try {
      number = lastBatchNumber(await fetchNewestBatches(), year);
    } catch (err) {
      return `${formatApiError(err, 'The last batch number could not be read.')} Nothing was posted.`;
    }
    // The daily entry adds up the stops of its batches, so the common downtime goes on one of them only.
    let downtime = Math.max(0, run.hours.common - packs.reduce((sum, p) => sum + (p.posted?.downtimeMinutes ?? 0), 0));
    let done = 0;
    let failure: string | null = null;
    for (const view of openViews) {
      const { key } = view.pack;
      number += 1;
      const batchNo = batchName(year, number);
      const sent = packPayload(view, run, data.stores, batchNo, downtime);
      setPostingKey(key);
      try {
        const { data: saved } = await apiService.post<{ data: { id: string; entryNumber: string | null } }>(ENTRIES_URL, sent, { silent: true });
        patch(key, { posted: { id: saved.id, entryNumber: saved.entryNumber, batchNo, downtimeMinutes: downtime } });
        downtime = 0;
        done += 1;
      } catch (err) {
        const name = `Batch ${numberOf(key)} (${itemText(view.item)})`;
        const answer = (err as { response?: { status?: number } })?.response?.status;
        if (answer && answer < 502) {
          failure = `${name} was not posted. ${formatApiError(err, 'The server refused it.')}`;
        } else {
          // No answer, or a gateway that gave up waiting: the server may still finish the save.
          setUnclear({ key, batchNo, itemId: sent.itemId, pieces: sent.actualQuantity, downtimeMinutes: downtime });
          failure = `The server did not answer in time, so ${name} may already be posted. Wait a minute, then press Check Register.`;
        }
        break;
      }
    }
    if (done) refreshTabs();
    if (failure) {
      if (done) failure += `\n${done === 1 ? '1 batch was' : `${done} batches were`} posted and will not be sent again.`;
      await refreshDetails(openViews.slice(done).map((v) => v.pack));
    }
    setPostingKey(undefined);
    return failure;
  };

  /** After a missing answer: finds out from the register whether that batch was posted. Never sends it again by itself. */
  const check = async (): Promise<string | null> => {
    if (!unclear) return null;
    const { key, batchNo, downtimeMinutes } = unclear;
    try {
      const found = (await fetchNewestBatches()).find((row) => isSameBatch(row, unclear));
      await refreshDetails(openViews.filter((v) => !found || v.pack.key !== key).map((v) => v.pack));
      setUnclear(undefined);
      if (!found) return `Batch ${numberOf(key)} is not in the register, so it was not posted. Post it now.`;
      patch(key, { posted: { id: found.id, entryNumber: found.entryNumber, batchNo, downtimeMinutes } });
      refreshTabs();
      return null;
    } catch (err) {
      return formatApiError(err, 'The packing register could not be read. Try again.');
    }
  };

  return {
    data, views, openViews, blocks, issues, totals, postingKey, numberOf,
    unclear: unclear?.key,
    done: packs.length > 0 && !openViews.length,
    ready: openViews.length - Object.keys(issues).length,
    checking: openViews.some((v) => v.item && (!v.detail || v.detail === 'loading')),
    /** Asks again for the item whose stock could not be read. */
    retry: (itemId: string) => { if (data) void loadDetails([itemId], data); },
    open, reset, add, remove, patch, post, check,
  };
}

export type PackingSheet = ReturnType<typeof usePackingSheet>;
