import dayjs from 'dayjs';
import { buildZipUint8Array } from '../../../utils/openingStockSpreadsheet';
import { printHtmlContent, getLogoUrl } from '../../../utils/printTemplates';
import { triggerDownloadBlob } from '../../../utils/storeIssueExport';
import { getCompanyName } from '../../../utils/companyProfile';
import {
  CostingDivision,
  CostingRates,
  CostingRow,
  CostingSummary,
  DIVISION_UNITS,
  OVERHEAD_FIELDS,
  OverheadValues,
  fmtMoney,
  fmtPct,
  fmtQty,
} from './productCostingCalc';

export interface CostingExportOptions {
  division: CostingDivision;
  divisionLabel: string;
  periodLabel: string;
  from: string;
  to: string;
  rows: CostingRow[];
  summary: CostingSummary;
  overheads: OverheadValues;
  rates: CostingRates;
}

type Cell = { v: string | number; s?: number };

const escXml = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const escHtml = escXml;

const colLetters = (idx: number): string => {
  let s = '';
  let i = idx + 1;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
};

const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 10000) / 10000;

function tableModel(opts: CostingExportOptions) {
  const u = DIVISION_UNITS[opts.division];
  const p = u.primaryFactor;
  const headers = [
    'Item Code',
    'Product',
    `Output (${u.outputLabel})`,
    `Steel Wire / ${u.primaryLabel}`,
    ...(opts.division === 'CCD' ? [`PE Liner / ${u.primaryLabel}`, `PVC Compound / ${u.primaryLabel}`] : [`Nipple / ${u.primaryLabel}`]),
    `Packing / ${u.primaryLabel}`,
    `Wastage / ${u.primaryLabel}`,
    `Direct Material / ${u.primaryLabel}`,
    `Factory Overheads / ${u.primaryLabel}`,
    `Total Actual Cost / ${u.primaryLabel}`,
    `Total Cost / ${u.secondaryLabel}`,
    `Selling Price / ${u.primaryLabel}`,
    `Net Profit / ${u.primaryLabel}`,
    'Margin %',
  ];
  const body = opts.rows.map((r) => [
    r.product.itemCode,
    r.product.itemName,
    r2(r.outputDisplay),
    r4(r.steelCost * p),
    ...(opts.division === 'CCD' ? [r4(r.linerCost * p), r4(r.compoundCost * p)] : [r4(r.nippleCost * p)]),
    r4(r.packingCost * p),
    r4(r.wastageCost * p),
    r4(r.materialCost * p),
    r4(r.overheadCost * p),
    r4(r.totalCost * p),
    r2(r.totalCost * u.secondaryFactor),
    r4(r.sellingPrice * p),
    r4(r.profit * p),
    r.marginPct == null ? '—' : `${r.marginPct.toFixed(2)}%`,
  ]);
  return { headers, body, u };
}

export function downloadCostingSheetXlsx(opts: CostingExportOptions): void {
  const { headers, body, u } = tableModel(opts);
  const rows: Cell[][] = [];
  rows.push([{ v: `${getCompanyName().toUpperCase()} — PRODUCT COSTING & MARGIN SHEET`, s: 1 }]);
  rows.push([{ v: `${opts.divisionLabel} | ${opts.periodLabel} (${opts.from} to ${opts.to})`, s: 2 }]);
  rows.push([{ v: `Generated: ${dayjs().format('DD-MMM-YYYY hh:mm A')}`, s: 2 }]);
  rows.push([]);
  rows.push([{ v: 'Summary', s: 6 }]);
  rows.push([{ v: `Total Production Output (${u.outputLabel})`, s: 5 }, { v: r2(opts.summary.totalOutputDisplay), s: 4 }]);
  rows.push([{ v: `Avg Direct Material Cost / ${u.primaryLabel}`, s: 5 }, { v: r4(opts.summary.avgMaterialPerBase * u.primaryFactor), s: 4 }]);
  rows.push([{ v: `Overhead Absorption / ${u.primaryLabel}`, s: 5 }, { v: r4(opts.summary.overheadPerBase * u.primaryFactor), s: 4 }]);
  rows.push([{ v: 'Avg Net Margin %', s: 5 }, { v: fmtPct(opts.summary.avgMarginPct), s: 5 }]);
  rows.push([]);
  rows.push([{ v: 'Factory Overheads (Period Total, PKR)', s: 6 }]);
  OVERHEAD_FIELDS.forEach((f) => rows.push([{ v: f.label, s: 5 }, { v: r2(Number(opts.overheads[f.key]) || 0), s: 4 }]));
  rows.push([{ v: 'Total Factory Overheads', s: 6 }, { v: r2(opts.summary.totalOverheads), s: 4 }]);
  rows.push([]);
  rows.push([{ v: 'Material Rates (PKR / KG)', s: 6 }]);
  rows.push([{ v: 'Steel Wire', s: 5 }, { v: r2(opts.rates.steelWire), s: 4 }]);
  if (opts.division === 'CCD') {
    rows.push([{ v: 'PVC Compound', s: 5 }, { v: r2(opts.rates.pvcCompound), s: 4 }]);
    rows.push([{ v: 'PE Liner', s: 5 }, { v: r2(opts.rates.peLiner), s: 4 }]);
  }
  rows.push([]);
  rows.push(headers.map((h) => ({ v: h, s: 3 })));
  body.forEach((line) => rows.push(line.map((v) => ({ v, s: typeof v === 'number' ? 4 : 5 }))));

  const sheetRows = rows
    .map((cells, ri) => {
      const rn = ri + 1;
      const xml = cells
        .map((c, ci) => {
          const ref = `${colLetters(ci)}${rn}`;
          if (typeof c.v === 'number') return `<c r="${ref}" s="${c.s ?? 4}"><v>${Number.isFinite(c.v) ? c.v : 0}</v></c>`;
          return `<c r="${ref}" t="inlineStr" s="${c.s ?? 5}"><is><t>${escXml(c.v)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rn}">${xml}</row>`;
    })
    .join('');
  const widths = [16, 36, ...headers.slice(2).map(() => 18)];
  const colsXml = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${colsXml}</cols><sheetData>${sheetRows}</sheetData></worksheet>`;
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00##"/></numFmts>
  <fonts count="5">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><sz val="9"/><color rgb="FF475569"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFC2410C"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyNumberFormat="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>
  </cellXfs>
</styleSheet>`;
  const zip = buildZipUint8Array([
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Costing Sheet" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);
  const blob = new Blob([zip as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  triggerDownloadBlob(blob, `Product-Costing-Sheet-${opts.division}-${opts.from}-to-${opts.to}.xlsx`);
}

export function printCostingSheet(opts: CostingExportOptions): void {
  const { headers, body, u } = tableModel(opts);
  const fmtCell = (v: string | number, idx: number) => {
    if (typeof v !== 'number') return escHtml(v);
    return idx === 2 ? fmtQty(v) : v.toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  };
  const kpi = (label: string, value: string) =>
    `<div style="flex:1;border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px"><div style="font-size:9px;color:#475569;text-transform:uppercase">${escHtml(label)}</div><div style="font-size:14px;font-weight:700">${escHtml(value)}</div></div>`;
  const overheadRows = OVERHEAD_FIELDS.map(
    (f) => `<tr><td>${escHtml(f.label)}</td><td style="text-align:right">${fmtMoney(Number(opts.overheads[f.key]) || 0)}</td></tr>`,
  ).join('');
  const html = `
    <style>@page { size: A4 landscape; } .print-table th, .print-table td { font-size: 9px; }</style>
    <div class="company-header">
      <div class="company-logo-info">
        <img class="company-logo" data-company-logo="1" src="${getLogoUrl()}" alt="Logo" onerror="this.style.display='none'" />
        <div>
          <div class="company-name">${escHtml(getCompanyName())}</div>
          <div class="company-sub">${escHtml(opts.divisionLabel)} | ${escHtml(opts.periodLabel)} (${opts.from} to ${opts.to})</div>
        </div>
      </div>
      <div class="doc-badge-box">
        <div class="doc-badge">PRODUCT COSTING SHEET</div>
        <div class="doc-badge-sub">PRODUCTS: ${opts.rows.length}</div>
      </div>
    </div>
    <div style="display:flex;gap:8px;margin:10px 0">
      ${kpi(`Total Output (${u.outputLabel})`, fmtQty(opts.summary.totalOutputDisplay, u.outputFactor > 1 ? 2 : 0))}
      ${kpi(`Avg Direct Material / ${u.primaryLabel}`, fmtMoney(opts.summary.avgMaterialPerBase * u.primaryFactor, 4))}
      ${kpi(`Overhead Absorption / ${u.primaryLabel}`, fmtMoney(opts.summary.overheadPerBase * u.primaryFactor, 4))}
      ${kpi('Avg Net Margin %', fmtPct(opts.summary.avgMarginPct))}
    </div>
    <table class="print-table">
      <thead><tr>${headers.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>
      <tbody>${body
        .map((line) => `<tr>${line.map((v, i) => `<td style="${typeof v === 'number' || i === line.length - 1 ? 'text-align:right' : ''}">${fmtCell(v, i)}</td>`).join('')}</tr>`)
        .join('')}</tbody>
    </table>
    <div style="display:flex;gap:16px;margin-top:12px">
      <table class="print-table" style="flex:1">
        <thead><tr><th>Factory Overheads (Period)</th><th style="text-align:right">Amount</th></tr></thead>
        <tbody>${overheadRows}<tr><td><b>Total</b></td><td style="text-align:right"><b>${fmtMoney(opts.summary.totalOverheads)}</b></td></tr></tbody>
      </table>
      <table class="print-table" style="flex:1">
        <thead><tr><th>Material Rate</th><th style="text-align:right">PKR / KG</th></tr></thead>
        <tbody>
          <tr><td>Steel Wire</td><td style="text-align:right">${fmtMoney(opts.rates.steelWire)}</td></tr>
          ${opts.division === 'CCD' ? `<tr><td>PVC Compound</td><td style="text-align:right">${fmtMoney(opts.rates.pvcCompound)}</td></tr><tr><td>PE Liner</td><td style="text-align:right">${fmtMoney(opts.rates.peLiner)}</td></tr>` : ''}
        </tbody>
      </table>
    </div>
    <div class="footer-note">Printed from PWI ERP System on ${new Date().toLocaleString()}</div>
  `;
  printHtmlContent(`Product Costing Sheet - ${opts.divisionLabel}`, html);
}
