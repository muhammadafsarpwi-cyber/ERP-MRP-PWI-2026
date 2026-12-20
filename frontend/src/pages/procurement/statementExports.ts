import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Comparison, fmt, lead } from './comparison';

const stamp = () => new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }) + ' PKT';
const title = 'PWI  /  Director Comparative Statement';
const file = 'Director-comparative-statement';

function sheet({ rows, columns, lowest }: Comparison) {
  const headers = ['Item / Required quantity', ...columns.map(({ bid, expired }) =>
    [bid.supplier, bid.code, bid.rfqCode, expired ? 'Expired' : bid.status, bid.poCode].filter(Boolean).join(' / '))];
  const body = rows.map(row => [
    [row.itemCode, row.itemName, (row.required == null ? 'Varies' : fmt(row.required)) + ' ' + row.uom].join('\n'),
    ...columns.map(({ bid }) => {
      const c = row.cells[bid.id];
      return c ? (c.best ? 'L1 Best Rate | ' : '') + fmt(c.rate) + ' x ' + fmt(c.quantity)
        + '\nNet ' + fmt(c.total) + ' | ' + lead(c.days) : 'Not quoted';
    }),
  ]);
  body.push(
    ['Payment / Delivery', ...columns.map(({ bid }) => [bid.terms || 'Not specified', bid.delivery].filter(Boolean).join('\n'))],
    ['Valid until', ...columns.map(({ bid }) => bid.validUntil || 'Not specified')],
    ['Discount / Tax', ...columns.map(({ bid }) => fmt(bid.discount) + '% / ' + fmt(bid.tax) + '%')],
    ['Quoted amount (PKR)', ...columns.map(({ bid }) => fmt(bid.amount))],
    ['Package coverage', ...columns.map(c => !c.eligible ? 'Excluded' : !c.complete ? 'Unmatched'
      : c.quoted === lowest ? 'Lowest complete bid' : 'Complete')],
  );
  return { headers, body };
}

export function directorPdf(data: Comparison, print = false) {
  const doc = new jsPDF({ orientation: 'landscape' });
  const time = stamp();
  for (let i = 0; i < data.columns.length; i += 4) {
    if (i) doc.addPage();
    const columns = data.columns.slice(i, i + 4);
    const { headers, body } = sheet({ ...data, columns });
    doc.setFontSize(15).text(title, 14, 15);
    doc.setFontSize(9).text(time, 283, 15, { align: 'right' });
    const intro = doc.splitTextToSize(data.title + '  /  ' + data.summary, 267);
    doc.text(intro, 14, 23);
    autoTable(doc, {
      startY: 28 + intro.length * 4, head: [headers], body, theme: 'plain',
      foot: [['Draft PO total (PKR)', ...columns.map(c => fmt(c.total))]], showFoot: 'lastPage',
      styles: { fontSize: 9, cellPadding: 3, lineWidth: 0.1, cellWidth: 269 / headers.length },
      headStyles: { fontStyle: 'bold' }, footStyles: { fontStyle: 'bold' },
      rowPageBreak: 'avoid',
      didParseCell: ({ cell }) => { if (cell.text[0]?.startsWith('L1 Best Rate')) cell.styles.fontStyle = 'bold'; },
    });
  }
  if (!print) return doc.save(file + '.pdf');
  doc.autoPrint();
  const url = URL.createObjectURL(doc.output('blob'));
  const preview = window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 120000);
  if (!preview) throw new Error('Allow pop-ups to print the director sheet.');
  preview.opener = null;
}

// SpreadsheetML keeps supplier-provided text literal and totals numeric.
export function directorExcel(data: Comparison) {
  const { headers, body } = sheet(data);
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '&#10;');
  const row = (values: (string | number)[], bold = false) => '<Row ss:AutoFitHeight="1">' + values.map(value =>
    '<Cell ss:StyleID="' + (bold ? 'Bold' : 'Text') + '"><Data ss:Type="' + (typeof value === 'number' ? 'Number' : 'String')
    + '">' + escape(String(value)) + '</Data></Cell>').join('') + '</Row>';
  const widths = headers.map((h,i) => Math.min(340, Math.max(170, ...[h, ...body.map(r => r[i])]
    .flatMap(text => text.split('\n').map(s => s.length * 6 + 16)))));
  const xml = '<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>'
    + '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">'
    + '<Styles><Style ss:ID="Text"><Alignment ss:Vertical="Center" ss:WrapText="1"/></Style>'
    + '<Style ss:ID="Bold" ss:Parent="Text"><Font ss:Bold="1"/></Style></Styles>'
    + '<Worksheet ss:Name="Comparison"><Table>' + widths.map(w => '<Column ss:Width="' + w + '"/>').join('')
    + row([title, stamp()], true) + row([data.title, data.summary]) + row(headers, true) + body.map(r => row(r, r[0] === 'Quoted amount (PKR)')).join('')
    + row(['Draft PO total (PKR)', ...data.columns.map(c => c.total)], true) + '</Table></Worksheet></Workbook>';
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([xml], { type: 'application/vnd.ms-excel' }));
  link.download = file + '.xml';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function shareStatement(data: Comparison) {
  const lines = [title, data.title, stamp(), data.summary, 'Quoted totals (PKR)',
    ...data.columns.map(c => c.bid.supplier + ' / ' + c.bid.code + ': ' + fmt(c.quoted)
      + (!c.eligible ? ' (excluded)' : !c.complete ? ' (unmatched)' : c.quoted === data.lowest ? ' (lowest)' : '')),
    ...data.rows.map(r => r.itemCode + ' L1: ' + (data.columns.filter(c => r.cells[c.bid.id]?.best)
      .map(c => c.bid.code + ' @ ' + fmt(r.cells[c.bid.id].rate) + '/' + r.uom).join(', ') || 'None')),
  ];
  const summary = lines.slice(0, 5 + data.columns.length).join('\n');
  const text = encodeURIComponent(lines.join('\n')).length > 6000
    ? summary + '\nSee the director sheet for the item breakdown.' : lines.join('\n');
  window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener,noreferrer');
}
