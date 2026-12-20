import { buildZipUint8Array } from '../../utils/openingStockSpreadsheet';

const escapeXml = (value: string) => value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Use the same columns and rows as the register's CSV. Keep codes as literal text. */
export function downloadReportWorkbook(filename: string, headers: string[], rows: (string | number)[][]) {
  const widths = headers.map(label => label.length + 4);
  const data = [headers, ...rows].map(row => '<row>' + row.map((value, i) => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      widths[i] = Math.max(widths[i], String(value.toFixed(2)).length + 3);
      return '<c><v>' + Number(value.toFixed(2)) + '</v></c>';
    }
    const text = String(value ?? '').replace(/^"([\s\S]*)"$/, '$1');
    widths[i] = Math.max(widths[i], text.length + 3);
    return '<c t="inlineStr"><is><t>' + escapeXml(text) + '</t></is></c>';
  }).join('') + '</row>').join('');
  const cols = widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) +
    '" width="' + Math.min(64, w) + '" customWidth="1"/>').join('');
  const ns = 'http://schemas.openxmlformats.org/';
  const main = ns + 'spreadsheetml/2006/main';
  const rel = ns + 'officeDocument/2006/relationships';
  const relationship = (type: string, target: string) =>
    '<Relationships xmlns="' + ns + 'package/2006/relationships"><Relationship Id="rId1" Type="' +
    rel + '/' + type + '" Target="' + target + '"/></Relationships>';
  const bytes = buildZipUint8Array([
    { name: '[Content_Types].xml', content: '<Types xmlns="' + ns + 'package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { name: '_rels/.rels', content: relationship('officeDocument', 'xl/workbook.xml') },
    { name: 'xl/workbook.xml', content: '<workbook xmlns="' + main + '" xmlns:r="' + rel +
      '"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', content: relationship('worksheet', 'worksheets/sheet1.xml') },
    { name: 'xl/worksheets/sheet1.xml', content: '<worksheet xmlns="' + main + '"><cols>' + cols +
      '</cols><sheetData>' + data + '</sheetData></worksheet>' },
  ]);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}
