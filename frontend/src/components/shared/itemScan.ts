import { useCallback, useLayoutEffect, useRef } from 'react';
import { parseBarcodeInput } from '../../utils/barcodeUrl';
import apiService from '../../services/api';

interface Identifier {
  id: string;
  itemCode: string;
  sku?: string | null;
  barcode?: string | null;
}

type Warn = (text: string) => void;

function wrongType(type: string) {
  const name = type.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  return 'Scanned code belongs to ' + (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name + ', not an Item.';
}

function itemCodeFromScan(raw: string, warn: Warn) {
  const scan = parseBarcodeInput(raw);
  if (!scan) {
    if (raw.trim()) warn('Scan a valid item QR code or enter an item code.');
    return;
  }
  if (scan.entityType && scan.entityType !== 'ITEM') {
    warn(wrongType(scan.entityType));
    return;
  }
  return scan.code;
}

function matchesItem(item: Identifier, code: string) {
  const key = code.toLowerCase();
  return [item.itemCode, item.sku, item.barcode, item.id].some(id => id != null && String(id).trim().toLowerCase() === key);
}

interface ScanOptions<T extends Identifier> {
  scope: string;
  companyId?: string;
  catalog: T[];
  catalogOnly?: boolean;
  warn: Warn;
  accept: (item: T) => void;
}

async function lookup<T extends Identifier>(code: string, options: ScanOptions<T>, signal: AbortSignal) {
  const { companyId, catalog, catalogOnly, warn } = options;
  const local = catalog.find(item => matchesItem(item, code));
  if (local) return local;
  const config = { signal, silent: true };
  const key = encodeURIComponent(code);
  // Registry labels may be alternate barcodes absent from the item master.
  try {
    const { data } = await apiService.get<{ data: { entityId: string; entityType: string } }>(
      '/barcode-management/lookup/' + key, undefined, config);
    if (signal.aborted) return;
    if (data?.entityType && data.entityType !== 'ITEM') {
      warn(wrongType(data.entityType));
      return;
    }
    if (data?.entityId) {
      const registered = catalog.find(item => item.id === data.entityId);
      if (registered || catalogOnly) return registered;
      const res = await apiService.get<{ data: T }>('/master-data/items/' + encodeURIComponent(data.entityId), undefined, config);
      if (res.data?.id === data.entityId) return res.data;
    }
  } catch (err: any) {
    if (signal.aborted) return;
    if (err?.response?.status === 403) {
      warn('You do not have permission to look up this barcode.');
      return;
    }
    if (err?.response?.status === 409) {
      warn('Multiple records match this code. Scan a unique item label.');
      return;
    }
  }
  if (companyId) {
    const routes = /^\d+$/.test(code) ? ['by-barcode', 'by-code', 'by-sku'] : ['by-code', 'by-sku', 'by-barcode'];
    for (const route of routes) {
      if (signal.aborted) return;
      try {
        const { data } = await apiService.get<{ data: T }>(
          '/master-data/items/' + route + '/' + encodeURIComponent(companyId) + '/' + key, undefined, config);
        if (data?.id) return catalogOnly ? catalog.find(item => item.id === data.id) : data;
      } catch { /* Try the next exact identifier. Never accept a partial search result. */ }
    }
  }
  return undefined;
}

// Process USB bursts in order and use the current form values after a remote lookup.
export function useItemScan<T extends Identifier>(options: ScanOptions<T>) {
  const latest = useRef(options);
  const queue = useRef(Promise.resolve());
  const request = useRef<AbortController>();
  useLayoutEffect(() => { latest.current = options; });
  useLayoutEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    queue.current = Promise.resolve();
    return () => controller.abort();
  }, [options.scope]);

  return useCallback((raw: string) => {
    const code = itemCodeFromScan(raw, latest.current.warn);
    const signal = request.current?.signal;
    if (!code || !signal) return;
    queue.current = queue.current.then(async () => {
      if (signal.aborted) return;
      let explained = false;
      const item = await lookup(code, { ...latest.current, warn: text => {
        explained = true;
        latest.current.warn(text);
      } }, signal);
      if (signal.aborted || explained) return;
      if (!item) {
        latest.current.warn('No matching item is available for "' + code + '" in this form.');
        return;
      }
      latest.current.accept(item);
      // Let the controlled editor receive the updated lines before the next scan.
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }).catch(() => {
      if (!signal.aborted) latest.current.warn('Unable to add the scanned item. Please try again.');
    });
  }, []);
}
