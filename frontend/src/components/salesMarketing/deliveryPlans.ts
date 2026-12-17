/* ─────────────────────────────────────────────────────────────────────────────
 * Customer multi-drop delivery plans: API client, packing / weight maths and
 * the WhatsApp schedule text. Backend: /sales/delivery-plans.
 * ──────────────────────────────────────────────────────────────────────────── */

import dayjs from 'dayjs';
import apiService from '../../services/api';
import { resolvePackConfig } from '../../pages/sales/orderCommandFilters.util';
import { buildWhatsAppShareUrl } from '../../utils/whatsappTemplateRenderer';

export type PlanDivision = 'SPI' | 'CCD';

export interface PlanItem {
  id?: string;
  itemId: string | null;
  itemName: string;
  quantity: number;
  uom: 'GRS' | 'M';
  packSize: number | null;
  packCount: number | null;
  packCountManual: boolean;
  weightKg: number | null;
  weightManual: boolean;
}

export interface PlanDrop {
  id?: string;
  dropNo?: number;
  deliveryDate: string;
  notes?: string | null;
  items: PlanItem[];
}

export interface DeliveryPlan {
  id: string;
  customerId: string;
  customerName: string;
  customerCode: string | null;
  divisionId: string | null;
  divisionCode: PlanDivision;
  title: string;
  planMonth: string;
  salesOrderId: string | null;
  salesOrderNumber: string | null;
  notes: string | null;
  status: string;
  drops: PlanDrop[];
}

export interface SavePlanPayload {
  customerId: string;
  divisionCode: PlanDivision;
  divisionId?: string | null;
  title: string;
  planMonth: string;
  salesOrderId?: string | null;
  notes?: string | null;
  drops: { deliveryDate: string; notes?: string | null; items: Omit<PlanItem, 'id'>[] }[];
}

export interface PlanItemOption {
  id: string;
  itemCode: string;
  name: string;
  divisionId: string | null;
  isSellable: boolean;
  uom: string | null;
  packagingSize: number | null;
  packagingUnit: string | null;
  weightPerPiece: number | null;
  weightPerMeter: number | null;
}

// ===================== API =====================

const listOf = (res: any): any[] => (Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : []);

export const deliveryPlanApi = {
  list: async (params: { from: string; to: string; customerId?: string; divisionId?: string }): Promise<DeliveryPlan[]> =>
    listOf(await apiService.get<any>('/sales/delivery-plans', params, { silent: true })),
  items: async (divisionId?: string): Promise<PlanItemOption[]> =>
    listOf(await apiService.get<any>('/sales/delivery-plans/meta/items', divisionId ? { divisionId } : undefined, { silent: true })),
  create: async (payload: SavePlanPayload): Promise<DeliveryPlan> =>
    (await apiService.post<any>('/sales/delivery-plans', payload))?.data,
  update: async (id: string, payload: SavePlanPayload): Promise<DeliveryPlan> =>
    (await apiService.patch<any>(`/sales/delivery-plans/${id}`, payload))?.data,
  remove: async (id: string): Promise<void> => {
    await apiService.delete<any>(`/sales/delivery-plans/${id}`);
  },
};

// ===================== UNITS, PACKING, WEIGHT =====================

export const unitOfPlan = (division: PlanDivision): 'GRS' | 'M' => (division === 'CCD' ? 'M' : 'GRS');

/** "Cartons" for Spoke, "Coils" for Control Cable (never cartons for cable). */
export const packWordOf = (division: PlanDivision): 'Cartons' | 'Coils' => (division === 'CCD' ? 'Coils' : 'Cartons');

/** GRS per carton / M per coil: the item's packaging size, else the shared default (10 GRS, 250 M). */
export const packSizeFor = (division: PlanDivision, item?: PlanItemOption | null): number => {
  const size = Number(item?.packagingSize);
  if (size > 0) return size;
  return resolvePackConfig(unitOfPlan(division), division).defaultPackSize || (division === 'CCD' ? 250 : 10);
};

/** KG per selling unit: 144 pieces × piece weight for a gross, weight per metre for cable. */
export const kgPerUnitFor = (division: PlanDivision, item?: PlanItemOption | null): number | null => {
  if (!item) return null;
  if (division === 'CCD') {
    const w = Number(item.weightPerMeter);
    return w > 0 ? w : null;
  }
  const w = Number(item.weightPerPiece);
  return w > 0 ? w * 144 : null;
};

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export const autoPackCount = (qty: number, packSize: number | null): number | null =>
  packSize && packSize > 0 ? round2((Number(qty) || 0) / packSize) : null;

export const autoWeight = (qty: number, kgPerUnit: number | null): number | null =>
  kgPerUnit && kgPerUnit > 0 ? round2((Number(qty) || 0) * kgPerUnit) : null;

export const dropTotals = (drop: PlanDrop) => ({
  qty: drop.items.reduce((s, i) => s + (Number(i.quantity) || 0), 0),
  packs: drop.items.reduce((s, i) => s + (Number(i.packCount) || 0), 0),
  weight: drop.items.reduce((s, i) => s + (Number(i.weightKg) || 0), 0),
});

export const ordinal = (n: number): string => {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10 as 1 | 2 | 3] || 'th'}`;
};

const fmt = (n: number) => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

// ===================== WHATSAPP TEXT =====================

/**
 * WhatsApp schedule, e.g.
 *
 *   *ABC TRADERS*
 *   Delivery Schedule: October 2026
 *
 *   1. 1st Delivery 05-Oct-2026
 *   SP-12 Spoke: 500 Gross, 50 Cartons
 *   Total Cartons: 50
 *   Total weight: 1,250 KG
 */
export function buildDeliveryPlanWhatsApp(plan: Pick<DeliveryPlan, 'customerName' | 'divisionCode' | 'title' | 'planMonth' | 'salesOrderNumber' | 'drops'>): string {
  const division = plan.divisionCode;
  const unitWord = division === 'CCD' ? 'M' : 'Gross';
  const packWord = packWordOf(division);
  const lines: string[] = [];
  lines.push(`*${plan.customerName.toUpperCase()}*`);
  lines.push(plan.title?.trim() || `Delivery Schedule: ${dayjs(plan.planMonth).format('MMMM YYYY')}`);
  if (plan.salesOrderNumber) lines.push(`Sales Order: ${plan.salesOrderNumber}`);
  const drops = [...plan.drops].sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate));
  let grandQty = 0;
  let grandPacks = 0;
  let grandWeight = 0;
  drops.forEach((drop, idx) => {
    lines.push('');
    lines.push(`${idx + 1}. ${ordinal(idx + 1)} Delivery ${dayjs(drop.deliveryDate).format('DD-MMM-YYYY')}`);
    drop.items.forEach((it) => {
      const packs = it.packCount !== null && it.packCount !== undefined ? `, ${fmt(it.packCount)} ${packWord}` : '';
      lines.push(`${it.itemName}: ${fmt(it.quantity)} ${unitWord}${packs}`);
    });
    const t = dropTotals(drop);
    grandQty += t.qty;
    grandPacks += t.packs;
    grandWeight += t.weight;
    lines.push(`Total ${packWord}: ${fmt(t.packs)}`);
    lines.push(`Total weight: ${fmt(t.weight)} KG`);
  });
  if (drops.length > 1) {
    lines.push('');
    lines.push(`*Grand Total: ${fmt(grandQty)} ${unitWord}, ${fmt(grandPacks)} ${packWord}, ${fmt(grandWeight)} KG*`);
  }
  return lines.join('\n');
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

export const whatsAppUrl = (text: string) => buildWhatsAppShareUrl(text);
