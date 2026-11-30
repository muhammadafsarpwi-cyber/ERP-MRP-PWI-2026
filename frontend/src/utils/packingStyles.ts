import apiService from '../services/api';

/**
 * Packing styles (MH Packing, OEM Packing, Plain White Poly Bag, ...) packed against
 * customer SOCs, from Daily Packing Entry (GET /production/entries/packing-soc-styles).
 * Sales Delivery shows them per line so dispatch staff load the right packing.
 */
export interface PackingStyleInfo {
  style: string;
  cartons: number;
  gross: number;
  pcs: number;
  batchNos: string[];
}

/** SOC number -> item id / item code -> styles (largest first). */
export type PackingStylesBySoc = Record<string, Record<string, PackingStyleInfo[]>>;

const BATCH = 150;

/** Loads packing styles for the given SOCs. Returns {} on any failure. */
export async function loadPackingStylesForSocs(socNos: string[]): Promise<PackingStylesBySoc> {
  const socs = Array.from(new Set((socNos || []).map((s) => String(s || '').trim()).filter(Boolean)));
  if (socs.length === 0) return {};
  try {
    const batches: string[][] = [];
    for (let i = 0; i < socs.length; i += BATCH) batches.push(socs.slice(i, i + BATCH));
    const results = await Promise.all(
      batches.map((batch) =>
        apiService.get<any>('/production/entries/packing-soc-styles', { socNos: batch.join(',') }),
      ),
    );
    const merged: PackingStylesBySoc = {};
    for (const res of results) {
      const payload = (res as any)?.data?.data ?? (res as any)?.data;
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) Object.assign(merged, payload);
    }
    return merged;
  } catch {
    return {};
  }
}

/** The SOC a delivery line belongs to: its own tag first, then the delivery's order. */
export function resolveDeliveryLineSoc(line: any, delivery?: any): string {
  const desc = String(line?.description || line?.itemName || '');
  const tag = desc.match(/\[SOC:\s*([^\]]+)\]/i)?.[1]?.trim();
  return String(
    line?.socNumber ||
      tag ||
      line?.salesOrderNumber ||
      delivery?.salesOrderNumber ||
      delivery?.salesOrder?.orderNumber ||
      delivery?.salesOrder?.order_number ||
      '',
  ).trim();
}

/** Styles packed for this line's SOC and item (matched by item id, then item code). */
export function lookupLinePackingStyles(
  map: PackingStylesBySoc | null | undefined,
  line: any,
  delivery?: any,
): PackingStyleInfo[] {
  if (!map) return [];
  const soc = resolveDeliveryLineSoc(line, delivery);
  const byItem = soc ? map[soc] : undefined;
  if (!byItem) return [];
  const itemId = String(line?.itemId || line?.item_id || line?.item?.id || '');
  const itemCode = String(line?.itemCode || line?.item?.itemCode || line?.item?.item_code || '');
  return (itemId && byItem[itemId]) || (itemCode && byItem[itemCode]) || [];
}

/** SOC numbers referenced by a delivery's lines. */
export function collectDeliverySocs(lines: any[], delivery?: any): string[] {
  return Array.from(new Set((lines || []).map((l) => resolveDeliveryLineSoc(l, delivery)).filter(Boolean)));
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });

/** One style as "MH Packing: 71 CTN (710 GRS)". */
export function formatPackingStyle(s: PackingStyleInfo): string {
  const parts: string[] = [];
  if (s.cartons > 0) parts.push(`${fmt(s.cartons)} CTN`);
  if (s.gross > 0) parts.push(`${fmt(s.gross)} GRS`);
  if (parts.length === 2) return `${s.style}: ${parts[0]} (${parts[1]})`;
  return parts.length ? `${s.style}: ${parts[0]}` : s.style;
}

/** All styles of a line on one row, e.g. for the printed delivery challan. */
export function formatPackingStylesText(styles: PackingStyleInfo[]): string {
  return (styles || []).map(formatPackingStyle).join('; ');
}

/** Copy of the delivery with `packingStyleText` on each line (for printing). */
export function withPackingStyleText<T extends { lines?: any[]; items?: any[] }>(delivery: T, map: PackingStylesBySoc): T {
  const decorate = (lines?: any[]) =>
    lines?.map((l) => {
      const text = formatPackingStylesText(lookupLinePackingStyles(map, l, delivery));
      return text ? { ...l, packingStyleText: text } : l;
    });
  return { ...delivery, lines: decorate(delivery.lines), items: decorate(delivery.items) };
}
