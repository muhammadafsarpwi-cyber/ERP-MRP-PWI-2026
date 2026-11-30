import apiService from '../services/api';

/**
 * SOC Packing Checkpoint (Sales Delivery). Mirrors the backend gate in
 * sales-delivery-packing-gate.ts: a SOC line may dispatch only
 *   Available = Packed for SOC (Daily Packing Entry) - Already Dispatched for SOC.
 * Only packing-governed items (`gated`) are checked.
 */

export const SOC_PACKING_SHORTFALL = 'SOC_PACKING_SHORTFALL';
export const MIN_PACKING_OVERRIDE_REASON = 10;

export interface SocPackingPosition {
  packedGrs: number;
  dispatchedGrs: number;
  availableGrs: number;
  gated: boolean;
}

/** SOC -> item id / item code -> position. */
export type SocPackingAvailability = Record<string, Record<string, SocPackingPosition>>;

export interface PackingGateLineLike {
  id?: string;
  itemId?: string;
  itemCode?: string;
  uomCode?: string;
  packagingSize?: number;
  quantity?: number;
  salesOrderNumber?: string;
  socNumber?: string;
  description?: string;
}

export interface LinePackingShortfall {
  socNo: string;
  itemCode: string;
  lineIds: string[];
  packedGrs: number;
  dispatchedGrs: number;
  availableGrs: number;
  requestedGrs: number;
  message: string;
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const fmt = (n: number) => round2(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

export async function loadSocPackingAvailability(
  socNos: string[],
  excludeDeliveryId?: string,
): Promise<{ enabled: boolean; bySoc: SocPackingAvailability }> {
  const socs = Array.from(new Set(socNos.map((s) => String(s || '').trim()).filter(Boolean)));
  if (socs.length === 0) return { enabled: true, bySoc: {} };
  try {
    const res: any = await apiService.get('/sales/deliveries/soc-packing-availability', {
      socNos: socs.join(','),
      ...(excludeDeliveryId ? { excludeDeliveryId } : {}),
    });
    const data = res?.data ?? res;
    return { enabled: data?.enabled !== false, bySoc: data?.bySoc || {} };
  } catch {
    // The backend gate still applies on save / confirm.
    return { enabled: false, bySoc: {} };
  }
}

/** SOC of a delivery line: its SOC field, else its "[SOC: ...]" tag. */
export function lineSocNo(line: PackingGateLineLike): string {
  const direct = String(line.salesOrderNumber || line.socNumber || '').trim();
  if (direct) return direct;
  const m = String(line.description || '').match(/\[SOC:\s*([^\]]+)\]/i);
  return m ? m[1].trim() : '';
}

/** Line quantity in GRS (GRS as is, PCS / 144, CTN x gross per carton); null for other units. */
export function lineRequestedGrs(line: PackingGateLineLike): number | null {
  const qty = Number(line.quantity) || 0;
  const unit = String(line.uomCode || 'GRS').trim().toUpperCase();
  if (unit === 'GRS' || unit === 'GROSS') return qty;
  if (unit === 'PCS' || unit === 'PC' || unit === 'EA') return qty / 144;
  if (unit === 'CTN' || unit === 'CARTON') return qty * (Number(line.packagingSize) > 0 ? Number(line.packagingSize) : 10);
  return null;
}

export function linePackingPosition(
  availability: SocPackingAvailability | null | undefined,
  line: PackingGateLineLike,
): SocPackingPosition | null {
  const soc = lineSocNo(line);
  if (!availability || !soc) return null;
  const forSoc = availability[soc];
  if (!forSoc) return null;
  return (line.itemId && forSoc[line.itemId]) || (line.itemCode && forSoc[line.itemCode]) || null;
}

/** Shortfalls across the form's lines; several lines of the same SOC and item are added together. */
export function findLinePackingShortfalls(
  lines: PackingGateLineLike[],
  availability: SocPackingAvailability | null | undefined,
): LinePackingShortfall[] {
  const groups = new Map<string, { pos: SocPackingPosition; socNo: string; itemCode: string; lineIds: string[]; requested: number }>();
  lines.forEach((l) => {
    const pos = linePackingPosition(availability, l);
    const grs = lineRequestedGrs(l);
    if (!pos || !pos.gated || grs === null) return;
    const socNo = lineSocNo(l);
    const key = `${socNo.toUpperCase()}__${l.itemId || l.itemCode}`;
    const g = groups.get(key) || { pos, socNo, itemCode: String(l.itemCode || ''), lineIds: [], requested: 0 };
    g.requested += grs;
    if (l.id) g.lineIds.push(l.id);
    groups.set(key, g);
  });
  const out: LinePackingShortfall[] = [];
  groups.forEach((g) => {
    if (round2(g.requested) <= round2(g.pos.availableGrs) + 0.01) return;
    out.push({
      socNo: g.socNo,
      itemCode: g.itemCode,
      lineIds: g.lineIds,
      packedGrs: round2(g.pos.packedGrs),
      dispatchedGrs: round2(g.pos.dispatchedGrs),
      availableGrs: round2(g.pos.availableGrs),
      requestedGrs: round2(g.requested),
      message:
        `Insufficient packed stock for SOC ${g.socNo}, item ${g.itemCode}: ` +
        `Packed ${fmt(g.pos.packedGrs)} GRS, Already Dispatched ${fmt(g.pos.dispatchedGrs)} GRS, ` +
        `Available ${fmt(g.pos.availableGrs)} GRS (Requested ${fmt(g.requested)} GRS).`,
    });
  });
  return out;
}

/** Super Administrator only (a plain Administrator is not enough); mirrors the backend check. */
export function isSuperAdminUser(user: any): boolean {
  if (!user) return false;
  const names: string[] = [];
  const collect = (r: any) => {
    if (!r) return;
    if (typeof r === 'string') names.push(r);
    else if (Array.isArray(r)) r.forEach(collect);
    else if (typeof r === 'object') {
      if (r.isActive === false || (r.status && String(r.status).toUpperCase() !== 'ACTIVE')) return;
      for (const src of [r, r.role]) {
        if (!src) continue;
        ['name', 'code', 'roleCode', 'role_code'].forEach((k) => src[k] && names.push(String(src[k])));
      }
    }
  };
  collect(user.role);
  collect(user.roles);
  collect(user.userRoles);
  const NAMES = new Set(['super administrator', 'super admin', 'superadmin']);
  const CODES = new Set(['SUPER_ADMIN', 'SUPERADMIN']);
  return names.some((n) => NAMES.has(n.trim().toLowerCase()) || CODES.has(n.trim().toUpperCase()));
}
