import dayjs from 'dayjs';
import { formatNumber, toNum } from '../../../utils/numberFormat';
import {
  DEFAULT_COMPANY_NAME,
  DEFAULT_FGR_AVAILABLE_REPORT_TEMPLATE,
  DEFAULT_PACKING_CUSTOMER_DISPATCH_TEMPLATE,
  DEFAULT_PACKING_DAILY_REPORT_TEMPLATE,
  DEFAULT_PACKING_FGR_STOCK_TEMPLATE,
  DEFAULT_PACKING_NIPPLE_DEFICIT_TEMPLATE,
  renderWhatsAppTemplate,
  ensureWhatsAppSignature,
} from '../../../utils/whatsappTemplateRenderer';

export {
  DEFAULT_FGR_AVAILABLE_REPORT_TEMPLATE,
  DEFAULT_PACKING_CUSTOMER_DISPATCH_TEMPLATE,
  DEFAULT_PACKING_DAILY_REPORT_TEMPLATE,
  DEFAULT_PACKING_FGR_STOCK_TEMPLATE,
  DEFAULT_PACKING_NIPPLE_DEFICIT_TEMPLATE,
};

/** Operator name(s) recorded on a packing row, whatever shape it comes in. */
function operatorOf(row: any): string {
  const v = row?.operatorName ?? row?.operator ?? row?.rawEntry?.operatorName ?? row?.rawEntry?.operator_name ?? '';
  const name = String(v || '').trim();
  return name && name !== '—' && name !== 'System Opening' ? name : '';
}

/** Distinct operator names (first-seen order). */
export function collectPackingOperators(rows: any[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows || []) {
    const name = operatorOf(r);
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      out.push(name);
    }
  }
  return out;
}

/**
 * Every packing WhatsApp message names the operator(s) and who generated it,
 * directly above the system credit line (the credit line stays last). A
 * template from Settings that already prints them is left alone.
 */
export function withOperatorAndGeneratedBy(text: string, operators: string[], generatedBy?: string): string {
  return ensureWhatsAppSignature(text, {
    generatedBy,
    operatorName: operators.length ? operators.join(', ') : '—',
  });
}

/** Renders a packing template with {operator_name} / {generated_by} and the signature. */
function renderPacking(code: string, values: Record<string, string>, operators: string[], generatedBy?: string): string {
  const operatorName = operators.length ? operators.join(', ') : '—';
  return renderWhatsAppTemplate(code, { ...values, ...(generatedBy ? { generated_by: generatedBy } : {}) }, false, { operatorName, signature: true });
}

export function buildCustomerPackingDispatchWhatsApp(cust: any, generatedBy?: string): string {
  if (!cust) return '';
  const custWeight = cust.items.reduce((s: number, it: any) => s + (it.weightKg || 0), 0);
  const custPcs = cust.items.reduce((s: number, it: any) => s + (it.pcs || 0), 0);
  const custGross = cust.items.reduce((s: number, it: any) => s + (it.gross || 0), 0);
  const custCartons = cust.items.reduce((s: number, it: any) => s + (it.cartons || 0), 0);
  const custVal = cust.items.reduce((s: number, it: any) => s + (it.valuePkr || 0), 0);
  const dateStr = dayjs().format('DD-MMM-YYYY');

  const itemLines: string[] = [];
  cust.items.forEach((it: any, idx: number) => {
    itemLines.push(`\n*${idx + 1}. ${it.itemCode}* — ${it.itemName}`);
    if (it.packagingStyle) itemLines.push(`   • Style: ${it.packagingStyle}`);
    itemLines.push(`   • Pieces: *${formatNumber(it.pcs, 0)} PCS*`);
    itemLines.push(`   • Gross: *${formatNumber(it.gross, 0)} GRS*`);
    itemLines.push(`   • Cartons: *${formatNumber(it.cartons, 0)} CTN*`);
    itemLines.push(`   • Weight: *${formatNumber(it.weightKg, 2)} KG*`);
  });

  const operators = collectPackingOperators((cust.items || []).flatMap((it: any) => it.logs || []));
  return renderPacking('[PKG-CUST]', {
    company: DEFAULT_COMPANY_NAME,
    date: dateStr,
    customer: `${cust.customerName} (${cust.customerCode})`,
    soc_line: cust.socNo && cust.socNo !== '—' ? `*SOC #:* ${cust.socNo}\n` : '',
    division: 'Spoke Division (DIV-SPD)',
    items: itemLines.join('\n').trimStart(),
    total_pcs: `${formatNumber(custPcs, 0)} PCS`,
    total_gross: `${formatNumber(custGross, 0)} GRS`,
    total_cartons: `${formatNumber(custCartons, 0)} CTN`,
    total_weight: `${formatNumber(custWeight, 2)} KG`,
    total_valuation: `PKR ${formatNumber(custVal, 0)}`,
  }, operators, generatedBy);
}

export function buildTodayPackingWhatsApp(params: {
  historyLogs: any[];
  totalStockPcs: number;
  totalStockGross: number;
  totalStockCartons: number;
  totalStockKg: number;
  generatedBy?: string;
}): string {
  const { historyLogs, totalStockPcs, totalStockGross, totalStockCartons, totalStockKg, generatedBy } = params;
  const dateStr = dayjs().format('DD-MMM-YYYY');
  const timeStr = dayjs().format('hh:mm A');

  const batchLines: string[] = [];
  let batchCount = 0;
  historyLogs.forEach((entry: any, idx: number) => {
    const remarks = String(entry.remarks || '');
    const batchMatch = remarks.match(/Batch:\s*([^|]+)/i);
    const batchNo = batchMatch ? batchMatch[1].trim() : (entry.batchNumber || entry.entryNumber || `Batch ${idx + 1}`);
    const custMatch = remarks.match(/Customer:\s*([^|]+)/i);
    const custName = custMatch ? custMatch[1].trim() : (entry.customer?.name || '—');
    const socMatch = remarks.match(/SOC:\s*([^|]+)/i);
    const socNo = socMatch ? socMatch[1].trim() : (entry.socNo || '—');
    const styleMatch = remarks.match(/Style:\s*([^|]+)/i);
    const style = styleMatch ? styleMatch[1].trim() : 'OEM Packing';
    const ctnMatch = remarks.match(/Cartons:\s*([\d.]+)/i);
    const grossMatch = remarks.match(/Gross:\s*([\d.]+)/i) || remarks.match(/\(([\d.]+)\s*Gross/i);
    const pcs = toNum(entry.actualQuantity || entry.quantity || 0);
    const cartons = ctnMatch ? Number(ctnMatch[1]) : Math.round(pcs / 1440);
    const gross = grossMatch ? Number(grossMatch[1]) : Math.round(pcs / 144);
    const codeStr = String(entry.item?.itemCode || entry.itemCode || '');
    const wt = codeStr.includes('006') ? 1156.0 : 1007.3;

    const isShifted =
      remarks.includes('Allocated from Safety Stock') ||
      remarks.includes('SHIFTED FROM SAFETY STOCK') ||
      remarks.includes('Allocated from Safety');

    batchCount++;
    batchLines.push(
      `\n*Batch ${batchCount}: ${batchNo}*${isShifted ? ' _(Shifted from Safety Stock)_' : ''}`,
      `• Customer: *${custName}* (SOC: ${socNo})`,
      `• Item: *${codeStr}* — ${entry.item?.name || 'Finished Good'}`,
      `• Style: ${style}`,
      `• Operator: ${operatorOf(entry) || '—'}`,
      `• Output: *${formatNumber(pcs, 0)} PCS* | *${gross} GRS* | *${cartons} CTN*`,
      `• Net Batch Weight: *${formatNumber(wt, 1)} KG*`,
      `• Store (IN): *SPI FG Dispatch Warehouse (SPI-FGDW-001)*`,
      `• Status: ${isShifted ? 'ALLOCATED & SHIFTED FROM SAFETY STOCK' : 'PACKED & READY FOR DISPATCH'}`,
    );
  });

  return renderPacking('[PKG-DAILY]', {
    company: DEFAULT_COMPANY_NAME,
    date: dateStr,
    time: timeStr,
    division: 'Spoke Division (DIV-SPD)',
    shift: 'General Shift (8:30 AM - 5:30 PM)',
    batches: batchLines.join('\n').trimStart() || 'No batches logged yet.',
    total_pcs: `${formatNumber(totalStockPcs, 0)} PCS`,
    total_gross: `${formatNumber(totalStockGross, 0)} GRS`,
    total_cartons: `${formatNumber(totalStockCartons, 0)} CTN`,
    total_weight: `${formatNumber(totalStockKg, 1)} KG`,
    day_progress: '100 / 125 Cartons (80% Achieved)',
  }, collectPackingOperators(historyLogs), generatedBy);
}

export function buildFgrStockWhatsApp(params: {
  customerStockData: any[];
  totalStockPcs: number;
  totalStockGross: number;
  totalStockCartons: number;
  totalStockKg: number;
  totalStockValuation: number;
  generatedBy?: string;
}): string {
  const {
    customerStockData,
    totalStockPcs,
    totalStockGross,
    totalStockCartons,
    totalStockKg,
    totalStockValuation,
    generatedBy,
  } = params;
  const dateStr = dayjs().format('DD-MMM-YYYY');
  const timeStr = dayjs().format('hh:mm A');

  const itemLines: string[] = [];
  customerStockData.forEach((cust, cIdx) => {
    itemLines.push(`\n*Customer ${cIdx + 1}: ${cust.customerName}* (${cust.customerCode})`);
    if (cust.socNo && cust.socNo !== '—') itemLines.push(`   • SOC #: ${cust.socNo}`);
    cust.items.forEach((it: any, iIdx: number) => {
      itemLines.push(`   ${iIdx + 1}. *${it.itemCode}* — ${it.itemName}`);
      itemLines.push(`      • Pieces: *${formatNumber(it.pcs, 0)} PCS*`);
      itemLines.push(`      • Gross: *${formatNumber(it.gross, 0)} GRS*`);
      itemLines.push(`      • Cartons: *${formatNumber(it.cartons, 0)} CTN*`);
      itemLines.push(`      • Weight: *${formatNumber(it.weightKg, 1)} KG*`);
    });
  });

  const operators = collectPackingOperators(
    customerStockData.flatMap((c: any) => (c.items || []).flatMap((it: any) => it.logs || [])),
  );
  return renderPacking('[PKG-FGR]', {
    company: DEFAULT_COMPANY_NAME,
    warehouse: 'SPI FG Dispatch Warehouse (SPI-FGDW-001)',
    date: dateStr,
    time: timeStr,
    items: itemLines.join('\n').trimStart() || 'No active stock records.',
    total_pcs: `${formatNumber(totalStockPcs, 0)} PCS`,
    total_gross: `${formatNumber(totalStockGross, 0)} GRS`,
    total_cartons: `${formatNumber(totalStockCartons, 0)} CTN`,
    total_weight: `${formatNumber(totalStockKg, 1)} KG`,
    total_valuation: `PKR ${formatNumber(totalStockValuation, 0)}`,
  }, operators, generatedBy);
}

export function buildNippleDeficitWhatsApp(params: {
  groupedPendingNippleItems: any[];
  pendingNippleEntries: any[];
  generatedBy?: string;
}): string {
  const { groupedPendingNippleItems, pendingNippleEntries, generatedBy } = params;
  const dateStr = dayjs().format('DD-MMM-YYYY hh:mm A');
  const totalCartons = pendingNippleEntries.reduce((s, r) => s + (r.cartons || 0), 0);
  const totalGross = pendingNippleEntries.reduce((s, r) => s + (r.gross || 0), 0);
  const totalPcs = pendingNippleEntries.reduce((s, r) => s + (r.pcs || 0), 0);
  const totalWeight = pendingNippleEntries.reduce((s, r) => s + (r.weightKg || 0), 0);
  const totalNippleGross = groupedPendingNippleItems.reduce(
    (s, g) => s + (g.totalPendingNippleGross || 0),
    0,
  );

  const itemLines: string[] = [];
  groupedPendingNippleItems.forEach((item, idx) => {
    itemLines.push(`*${idx + 1}. [${item.fgItemCode}]* ${item.fgItemName}`);
    itemLines.push(`   • *Cartons:* ${formatNumber(item.totalCartons, 0)} Cartons`);
    itemLines.push(`   • *Quantity:* ${formatNumber(item.totalGross, 0)} GRS (${formatNumber(item.totalPcs, 0)} PCS)`);
    itemLines.push(`   • *Packed Weight:* ${formatNumber(item.totalWeightKg, 1)} KG (Spokes Only)`);
    itemLines.push(
      `   • *Missing Nipple:* ${item.pendingNippleCode || 'Nipple Req'} -> *${formatNumber(item.totalPendingNippleGross, 0)} GRS Required*`,
    );
    itemLines.push(`   • *Batches (${item.batchCount}):* ${(item.batches || []).map((b: any) => b.batchNo).join(', ')}`);
    itemLines.push(`   • *Customers/SOC:* ${(item.customers || []).join(', ') || 'Safety Stock'}\n`);
  });

  return renderPacking('[PKG-NIP]', {
    company: DEFAULT_COMPANY_NAME.toUpperCase(),
    date: dateStr,
    department: 'Packing Division (SPD)',
    distinct_items: String(groupedPendingNippleItems.length),
    waiting_batches: String(pendingNippleEntries.length),
    total_pending_cartons: formatNumber(totalCartons, 0),
    total_pending_gross: formatNumber(totalNippleGross || totalGross, 0),
    total_pending_pcs: formatNumber(totalPcs, 0),
    total_packed_weight: formatNumber(totalWeight, 1),
    items: itemLines.join('\n').trim(),
  }, collectPackingOperators(pendingNippleEntries), generatedBy);
}

/** One FGR Available line (Sales Intelligence), as `buildFgrAvailableWhatsApp` reads it. */
export interface FgrAvailableWhatsAppRow {
  customerName: string;
  socNo: string | null;
  isSafetyStock: boolean;
  itemId: string;
  itemCode: string;
  itemName: string;
  uom: string;
  packingStyle: string;
  readyCartons: number;
  readyQty: number;
  readyPcs: number;
  readyWeightKg?: number;
  readyValue?: number;
}

/**
 * Sales Intelligence -> FGR Available on WhatsApp, powered by the
 * `FGR_AVAILABLE_REPORT` (`[FGR-AVAIL]`) template in Settings -> WhatsApp Messages.
 * Each customer lists its SOC + packing style groups, then every item in the group
 * on three lines:
 *
 *   Customer 1: ALI SHAH AUTOS
 *   • SOC #: SOC-2026-05805 | Packing Style: MH Packing
 *   1. SPI-FG-SPK-004
 *   • 250*17 Inn / Out Spoke Straight__RM-250*17 Nipple
 *   • 61 CTN / 610 GRS __ Weight: 1,155.1 KG
 *
 * (customer header and item code in WhatsApp bold), followed by operational totals
 * (Total Gross, Total Cartons, Total Weight only).
 */
export function buildFgrAvailableWhatsApp(params: {
  rows: FgrAvailableWhatsAppRow[];
  warehouse?: string;
  generatedBy?: string;
}): string {
  const rows = params.rows.filter((r) => Math.round(Number(r.readyQty) || 0) > 0);
  const qty = (n: number, unit: string) => `${formatNumber(n, 0)} ${unit || 'GRS'}`;

  // Trim and collapse spaces: "*ALI SHAH AUTOS *" (trailing space) is not bold on WhatsApp.
  const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

  // customer -> (SOC + packing style) group -> items, first-seen order (rows arrive sorted).
  const customers = new Map<string, { name: string; groups: Map<string, { header: string; items: FgrAvailableWhatsAppRow[] }> }>();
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

  const lines: string[] = [];
  let cIdx = 0;
  customers.forEach((cust) => {
    cIdx += 1;
    if (lines.length > 0) lines.push('');
    lines.push(`*Customer ${cIdx}: ${cust.name}*`);
    cust.groups.forEach((group) => {
      lines.push(group.header);
      group.items.forEach((it, iIdx) => {
        const ctn = Number(it.readyCartons) || 0;
        const weight = Number(it.readyWeightKg) || 0;
        const amount = `${ctn > 0 ? `${formatNumber(ctn, 0)} CTN / ` : ''}${qty(it.readyQty, clean(it.uom) || 'GRS')}`;
        lines.push(`${iIdx + 1}. *${clean(it.itemCode)}*`);
        lines.push(`• ${clean(it.itemName)}`);
        lines.push(`• ${amount}${weight > 0 ? ` __ Weight: ${formatNumber(weight, 1)} KG` : ''}`);
      });
    });
  });

  // Quantities are added per unit and never mixed ("12,909 GRS · 500 M").
  const byUnit = new Map<string, number>();
  rows.forEach((r) => byUnit.set(r.uom || 'GRS', (byUnit.get(r.uom || 'GRS') || 0) + (Number(r.readyQty) || 0)));
  const totalQty = Array.from(byUnit.entries()).map(([u, n]) => qty(n, u)).join(' · ') || '0 GRS';
  const total = (f: (r: FgrAvailableWhatsAppRow) => number) => rows.reduce((s, r) => s + (Number(f(r)) || 0), 0);

  return renderWhatsAppTemplate(
    'FGR_AVAILABLE_REPORT',
    {
      company: DEFAULT_COMPANY_NAME,
      warehouse: params.warehouse || 'FG Dispatch Warehouse',
      date: dayjs().format('DD-MMM-YYYY'),
      time: dayjs().format('hh:mm A'),
      items: lines.join('\n').trimStart() || 'No ready finished goods stock.',
      total_gross: totalQty,
      total_cartons: `${formatNumber(total((r) => r.readyCartons), 0)} CTN`,
      total_weight: `${formatNumber(total((r) => r.readyWeightKg || 0), 1)} KG`,
      ...(params.generatedBy ? { generated_by: params.generatedBy } : {}),
    },
    false,
    { signature: true },
  );
}
