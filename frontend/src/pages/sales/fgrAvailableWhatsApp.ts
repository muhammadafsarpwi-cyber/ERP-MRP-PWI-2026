import dayjs from 'dayjs';
import { getCompanyName } from '../../utils/companyProfile';
import { formatNumber } from '../../utils/numberFormat';
import {
  normalizeFgrAvailableTemplate,
  renderWhatsAppTemplate,
  resolveWhatsAppTemplate,
  type FgrReportFormat,
  type FgrPackKind,
  type FgrQtyKind,
} from '../../utils/whatsappTemplateRenderer';
import { resolvePackConfig } from './orderCommandFilters.util';
import { fgrUnitOf, type FgrRow } from './fulfillmentView.util';

/**
 * Item-master conversions the FGR Available report needs. The FGR API sends them
 * with each row (`itemMaster`); its own weight comes from packing remarks
 * (0 for Control Cable) and its package count is rounded.
 */
export interface FgrItemMaster {
  id: string;
  weightPerPiece?: number | string | null;
  weightPerMeter?: number | string | null;
  finishedWeightPerMeter?: number | string | null;
  /** Metres per coil, if the API ever sends it apart from `packagingSize`. */
  metersPerCoil?: number | string | null;
  /**
   * Item Master Section 4B: "Meters per Coil / Unit" (Control Cable) or
   * "Gross / Sales Units per Carton" (Spoke). Both inputs save to this column.
   */
  packagingSize?: number | string | null;
  packagingUnit?: string | null;
}

const pos = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const isMeterUnit = (u: string) => ['M', 'MTR', 'MTRS', 'METER', 'METERS'].includes(u.toUpperCase());
const isGrossUnit = (u: string) => ['GRS', 'GR', 'GROSS'].includes(u.toUpperCase());

/** Ready weight (KG) of one FGR line from its item master, else the weight recorded at packing. */
export function fgrLineWeightKg(row: FgrRow, master?: FgrItemMaster | null): number {
  const qty = Number(row.readyQty) || 0;
  const unit = fgrUnitOf(row);
  let kg = 0;
  if (master) {
    if (isMeterUnit(unit)) kg = qty * (pos(master.finishedWeightPerMeter) || pos(master.weightPerMeter));
    else if (isGrossUnit(unit)) kg = qty * 144 * pos(master.weightPerPiece);
    else if (unit.toUpperCase() === 'KG') kg = qty;
    else kg = qty * pos(master.weightPerPiece);
  }
  return round2(kg > 0 ? kg : Number(row.readyWeightKg) || 0);
}

/**
 * Package count of one FGR line, kept exact to 2 decimals (no rounding to whole packs).
 * - Control Cable (M): metres ÷ the item's own metres per coil
 *   (60,750 M ÷ 250 M = 243 Coils); the packing record only when the item has none.
 *   Never shows CTN.
 * - Spoke and other units: the carton count recorded at packing; gross ÷ the
 *   item's gross per carton only when nothing was recorded.
 */
export function fgrLinePacks(row: FgrRow, master?: FgrItemMaster | null): { count: number; unit: string } {
  const unit = fgrUnitOf(row);
  const qty = Number(row.readyQty) || 0;
  const recorded = pos(row.readyCartons);
  const meter = isMeterUnit(unit);
  const size = meter ? pos(master?.metersPerCoil) || pos(master?.packagingSize) : pos(master?.packagingSize);
  const cfg = resolvePackConfig(unit, row.__divisionName, size || null, master?.packagingUnit);
  let label = cfg.packUnitLabel || (meter ? 'Coils' : 'CTN');
  if (meter && /^(CTN|CARTONS?)$/i.test(label)) label = 'Coils';
  const count = meter
    ? size > 0 ? qty / size : recorded
    : recorded > 0 ? recorded : size > 0 ? qty / size : 0;
  return { count: round2(count), unit: label };
}

/**
 * FGR rows with item-master math applied, for the table, summary, WhatsApp and
 * every export alike: package count and warehouse shortfall per `fgrLinePacks`
 * (Control Cable: metres ÷ metres per coil; Spoke: cartons recorded at packing)
 * and weight per `fgrLineWeightKg`. Applying it twice gives the same rows.
 */
export function applyFgrItemMasters<T extends FgrRow>(rows: T[], itemMasters?: Map<string, FgrItemMaster>): T[] {
  return rows.map((r) => {
    const master = r.itemMaster || itemMasters?.get(String(r.itemId)) || null;
    const packs = fgrLinePacks(r, master);
    const short = fgrLinePacks(
      { ...r, readyQty: Number(r.shortfallQty) || 0, readyCartons: Number(r.shortfallCartons) || 0 },
      master,
    );
    return {
      ...r,
      readyCartons: packs.count,
      shortfallCartons: short.count,
      readyWeightKg: fgrLineWeightKg(r, master),
    };
  });
}

/** Units listed side by side, never added across units ("31,700 GRS · 881,750 M"). */
const joinByUnit = (parts: Array<{ unit: string; qty: number }>, fallback: string): string => {
  const byUnit = new Map<string, number>();
  parts.forEach((p) => byUnit.set(p.unit, (byUnit.get(p.unit) || 0) + p.qty));
  const text = Array.from(byUnit.entries())
    .filter(([, n]) => round2(n) !== 0)
    .map(([u, n]) => `${formatNumber(n, 2)} ${u}`)
    .join(' · ');
  return text || fallback;
};

/**
 * Sales Intelligence -> FGR Available on WhatsApp (`FGR_AVAILABLE_REPORT` template),
 * division-aware: Control Cable reads "Total Meters" and Coils, Spoke keeps
 * "Total Gross" and CTN. Weights and package counts come from each item's master.
 */
export function buildFgrAvailableDispatchWhatsApp(params: {
  rows: FgrRow[];
  format?: FgrReportFormat;
  itemMasters?: Map<string, FgrItemMaster>;
  warehouse?: string;
  generatedBy?: string;
}): string {
  const format = params.format ?? 'detailed';
  const rows = params.rows.filter((r) => Math.round(Number(r.readyQty) || 0) > 0);
  const masterOf = (r: FgrRow) => r.itemMaster || params.itemMasters?.get(String(r.itemId)) || null;
  const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const lineOf = (r: FgrRow) => ({
    unit: fgrUnitOf(r),
    weightKg: fgrLineWeightKg(r, masterOf(r)),
    packs: fgrLinePacks(r, masterOf(r)),
  });

  const lines: string[] = [];
  const computed = rows.map((r) => ({ row: r, ...lineOf(r) }));
  if (format === 'detailed') {
    // customer -> (SOC + packing style) group -> items, first-seen order.
    const customers = new Map<string, { name: string; groups: Map<string, { header: string; items: FgrRow[] }> }>();
    rows.forEach((r) => {
      const custName = clean(r.customerName);
      const custKey = r.isSafetyStock ? '__safety__' : custName.toUpperCase();
      const cust = customers.get(custKey) || { name: custName, groups: new Map() };
      const soc = clean(r.socNo) || 'Unassigned (Safety Stock)';
      const style = clean(r.packingStyle) || 'Not recorded';
      const groupKey = `${soc.toUpperCase()}__${style.toUpperCase()}`;
      const group = cust.groups.get(groupKey) || { header: `• SOC #: ${soc} | Packing Style: ${style}`, items: [] };
      group.items.push(r);
      cust.groups.set(groupKey, group);
      customers.set(custKey, cust);
    });

    let cIdx = 0;
    customers.forEach((cust) => {
      cIdx += 1;
      if (lines.length > 0) lines.push('');
      lines.push(`*Customer ${cIdx}: ${cust.name}*`);
      cust.groups.forEach((group) => {
        lines.push(group.header);
        group.items.forEach((it, iIdx) => {
          const l = lineOf(it);
          const packs = l.packs.count > 0 ? `${formatNumber(l.packs.count, 2)} ${l.packs.unit} / ` : '';
          // "1. 5 MM PVC 2P Outer Casing" then "   ▪ 6 Coils / 3,000 M".
          // Weight is reported once, as Total Weight in the totals.
          lines.push(`${iIdx + 1}. ${clean(it.itemName) || clean(it.itemCode)}`);
          lines.push(`   ▪ ${packs}${formatNumber(it.readyQty, 2)} ${l.unit}`);
        });
      });
    });
  } else {
    type Line = typeof computed[number];
    const groupBy = (items: Line[], key: (line: Line) => string) => {
      const groups = new Map<string, Line[]>();
      for (const line of items) {
        const id = key(line);
        const group = groups.get(id);
        if (group) group.push(line);
        else groups.set(id, [line]);
      }
      return Array.from(groups.values());
    };
    const styleOf = (line: Line) => clean(line.row.packingStyle) || 'Not recorded';
    const amount = (items: Line[]) => groupBy(items, l => JSON.stringify([l.unit, l.packs.unit]))
      .map(group => {
        const packs = joinByUnit(group.map(l => ({ unit: l.packs.unit, qty: l.packs.count })), '');
        const qty = joinByUnit(group.map(l => ({ unit: l.unit, qty: Number(l.row.readyQty) })), '');
        return [packs, qty].filter(Boolean).join(' / ');
      }).join(' · ');
    const sections = format === 'style' ? groupBy(computed, l => styleOf(l).toUpperCase()) : [computed];
    sections.forEach(section => {
      if (format === 'style') lines.push(`*Packing Style: ${styleOf(section[0])}*`);
      const customers = groupBy(section, ({ row }) => row.isSafetyStock
        ? '__safety__' : row.customerId || clean(row.customerName).toUpperCase());
      customers.forEach((customer, index) => {
        const first = customer[0].row;
        const name = clean(first.customerName) || (first.isSafetyStock ? 'Safety Stock' : 'Unassigned');
        lines.push(`*Customer ${index + 1}: ${name}*`);
        const items = groupBy(customer, ({ row, unit, packs }) =>
          JSON.stringify([row.itemId || clean(row.itemCode) || clean(row.itemName), unit, packs.unit]));
        items.forEach((item, i) => {
          const { row } = item[0];
          lines.push(`${i + 1}. ${clean(row.itemName) || clean(row.itemCode)}`, `   ▪ ${amount(item)}`);
        });
        lines.push('');
      });
      if (format === 'style') lines.push(`*Style subtotal: ${amount(section)}*`, '');
    });
  }

  const qtyUnits = new Set(computed.map((c) => c.unit.toUpperCase()));
  const qtyKind: FgrQtyKind =
    qtyUnits.size > 0 && Array.from(qtyUnits).every(isMeterUnit)
      ? 'meters'
      : Array.from(qtyUnits).every(isGrossUnit)
        ? 'gross'
        : 'mixed';
  const packUnits = new Set(computed.filter((c) => c.packs.count > 0).map((c) => c.packs.unit));
  const packKind: FgrPackKind =
    packUnits.size === 0
      ? qtyKind === 'meters' ? 'coils' : 'cartons'
      : packUnits.size === 1 && packUnits.has('Coils')
        ? 'coils'
        : packUnits.size === 1 && packUnits.has('CTN')
          ? 'cartons'
          : 'mixed';

  const totalQty = joinByUnit(
    computed.map((c) => ({ unit: c.unit, qty: Number(c.row.readyQty) || 0 })),
    qtyKind === 'meters' ? '0 M' : '0 GRS',
  );
  const totalPacks = joinByUnit(
    computed.map((c) => ({ unit: c.packs.unit, qty: c.packs.count })),
    packKind === 'coils' ? '0 Coils' : '0 CTN',
  );
  const totalWeight = round2(computed.reduce((s, c) => s + c.weightKg, 0));

  const template = normalizeFgrAvailableTemplate(resolveWhatsAppTemplate('FGR_AVAILABLE_REPORT'), {
    format,
    qty: qtyKind,
    pack: packKind,
  });
  return renderWhatsAppTemplate(
    template,
    {
      company: getCompanyName(),
      // "FG Dispatch Warehouse · Control Cable Division": no "(DIV-002-CCD)" code, also in saved templates.
      warehouse: clean(String(params.warehouse || 'FG Dispatch Warehouse').replace(/\s*\((?:DIV-[^)]*)\)/gi, '')),
      date: dayjs().format('DD-MMM-YYYY'),
      time: dayjs().format('hh:mm A'),
      items: lines.join('\n').trim() || 'No ready finished goods stock.',
      total_gross: totalQty,
      total_quantity: totalQty,
      total_cartons: totalPacks,
      total_packages: totalPacks,
      total_weight: `${formatNumber(totalWeight, 2)} KG`,
      ...(params.generatedBy ? { generated_by: params.generatedBy } : {}),
    },
    false,
    { signature: true },
  );
}
