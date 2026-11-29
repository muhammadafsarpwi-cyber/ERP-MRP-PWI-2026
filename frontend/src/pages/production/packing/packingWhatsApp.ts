import dayjs from 'dayjs';
import { formatNumber, toNum } from '../../../utils/numberFormat';
import {
  DEFAULT_COMPANY_NAME,
  DEFAULT_PACKING_CUSTOMER_DISPATCH_TEMPLATE,
  DEFAULT_PACKING_DAILY_REPORT_TEMPLATE,
  DEFAULT_PACKING_FGR_STOCK_TEMPLATE,
  DEFAULT_PACKING_NIPPLE_DEFICIT_TEMPLATE,
  renderWhatsAppTemplate,
  ensureWhatsAppSignature,
} from '../../../utils/whatsappTemplateRenderer';

export {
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
