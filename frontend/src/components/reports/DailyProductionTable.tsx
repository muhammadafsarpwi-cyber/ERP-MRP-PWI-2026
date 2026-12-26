import React, { useMemo } from 'react';
import { Button, Table, message, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined, PrinterOutlined } from '@ant-design/icons';
import type { RealProductionEntry } from '../../pages/reports/GeneralReports';
import { downloadReportWorkbook } from '../../pages/reports/reportWorkbook';
import { getCompanyName } from '../../utils/companyProfile';
import { formatDecimal as fmt, toNum } from '../../utils/numberFormat';
import { printHtmlContent } from '../../utils/printTemplates';

type Day = {
  date: string; count: number; target: number; actual: number; dateRows: RealProductionEntry[];
};
type Props = {
  days: Day[]; unit: string; scope: string; canPrint: boolean; canExport: boolean;
};

const title = 'Date-Wise Production';
const blank = (date: string) => ({
  date, count: 0, target: 0, actual: 0, processKg: 0, rejected: 0, rejectedKg: 0, missingWeight: false,
  otherUnits: new Map<string, number>(),
});
type Row = ReturnType<typeof blank>;

function summarize(days: Day[]) {
  const total = blank('Grand Total');
  const rows = days.map(day => {
    // Keep the existing daily targets, including the packing and machine rules.
    const row = blank(day.date);
    row.count = day.count;
    row.target = day.target;
    row.actual = day.actual;
    for (const entry of day.dateRows) {
      const qty = toNum(entry.partRejectionPcs);
      const kg = toNum(entry.partRejectionKg);
      const uom = entry.partRejectionUnit;
      row.processKg += toNum(entry.processScrapKg);
      if (uom === 'GRS' || uom === 'GROSS') row.rejected += qty * 144;
      else if (uom === 'PCS' || uom === 'PC') row.rejected += qty;
      else if (qty && uom && uom !== 'KG') {
        row.otherUnits.set(uom, (row.otherUnits.get(uom) ?? 0) + qty);
        total.otherUnits.set(uom, (total.otherUnits.get(uom) ?? 0) + qty);
      }
      row.rejectedKg += kg;
      if (qty > 0 && !kg) row.missingWeight = true;
    }
    total.count += row.count;
    total.target += row.target;
    total.actual += row.actual;
    total.processKg += row.processKg;
    total.rejected += row.rejected;
    total.rejectedKg += row.rejectedKg;
    total.missingWeight ||= row.missingWeight;
    return row;
  });
  return { rows, total };
}

const rate = (row: Row) => row.target > 0 ? 100 * row.actual / row.target : null;
const percent = (row: Row) => row.target > 0 ? fmt(rate(row)) + '%' : 'No target';
const rejectionQuantities = (row: Row) => [
  row.rejected || (!row.rejectedKg && !row.otherUnits.size) ? fmt(row.rejected) + ' PCS' : '',
  ...Array.from(row.otherUnits, ([unit, qty]) => fmt(qty) + ' ' + unit),
].filter(Boolean);
const rejectionWeight = (row: Row) =>
  row.rejectedKg ? fmt(row.rejectedKg) + ' KG' + (row.missingWeight ? ' (partial)' : '') : '';
const rejection = (row: Row) => [...rejectionQuantities(row), rejectionWeight(row)].filter(Boolean).join(' · ');
const cells = (row: Row) => [row.date, row.count.toLocaleString('en-US'), fmt(row.target), fmt(row.actual),
  fmt(row.processKg) + ' KG', rejection(row), percent(row)];

export default function DailyProductionTable({ days, unit, scope, canPrint, canExport }: Props) {
  const { token } = theme.useToken();
  const { rows, total } = useMemo(() => summarize(days), [days]);
  const headers = ['Production Date', 'Slips', 'Target (' + unit + ')', 'Actual (' + unit + ')',
    'Process Scrap (KG)', 'Part Rejection', 'Attainment'];

  const pill: React.CSSProperties = {
    display: 'inline-block', padding: '3px 9px', borderRadius: 20, whiteSpace: 'nowrap',
    fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: token.colorText,
    background: token.colorFillAlter, border: '1px solid ' + token.colorBorderSecondary,
  };
  const processScrap = (kg: number) => (
    <span style={{ whiteSpace: 'nowrap' }}>
      {fmt(kg)} <span style={{ ...pill, fontSize: token.fontSizeSM, padding: '1px 6px' }}>KG</span>
    </span>
  );
  const rejectionBadges = (row: Row) => (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      {rejectionQuantities(row).map(value => <span key={value} style={pill}>{value}</span>)}
      {row.rejectedKg > 0 && <span style={{ ...pill, color: token.colorWarningText,
        background: token.colorWarningBg, borderColor: token.colorWarningBorder }}>
        {rejectionWeight(row)}
      </span>}
    </span>
  );

  const badge = (row: Row) => {
    const value = rate(row);
    const [color, background] = value == null ? [token.colorTextSecondary, token.colorFillAlter]
      : value < 70 ? [token.colorErrorText, token.colorErrorBg]
      : value < 85 ? [token.colorWarningText, token.colorWarningBg]
      : [token.colorSuccessText, token.colorSuccessBg];
    return <span style={{ color, background, display: 'inline-block', textAlign: 'center',
      padding: '3px 10px', minWidth: 74, borderRadius: 20, fontWeight: 700 }}>{percent(row)}</span>;
  };

  const exportTable = async (kind: 'Print' | 'PDF' | 'Excel') => {
    try {
      const stamp = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }) + ' PKT';
      const file = 'Daily_production_' + stamp.slice(0, 10).replace(/\//g, '-');
      const caption = [getCompanyName(), title, scope, stamp];
      if (kind === 'Excel') {
        downloadReportWorkbook(file + '.xlsx', headers, [...rows, total].map(row => [
          row.date, row.count, row.target, row.actual, row.processKg, rejection(row), percent(row),
        ]));
      } else if (kind === 'Print') {
        const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const line = (values: string[], tag: 'th' | 'td') =>
          '<tr>' + values.map(v => `<${tag}>${escape(v)}</${tag}>`).join('') + '</tr>';
        printHtmlContent(title, `<style>@page{size:A4 landscape}.pwi-print-container{max-width:none}
          tr{break-inside:avoid}td,th{font-variant-numeric:tabular-nums}td:not(:first-child),th:not(:first-child){text-align:right}
          tbody tr:last-child{font-weight:bold}</style>
          <h2>${escape(title)}</h2><p>${escape([caption[0], scope, stamp].join(' · '))}</p>
          <table class="print-table"><thead>${line(headers, 'th')}</thead>
          <tbody>${[...rows, total].map(row => line(cells(row), 'td')).join('')}</tbody></table>`);
      } else {
        const { default: PDF } = await import('jspdf');
        const { default: autoTable } = await import('jspdf-autotable');
        const doc = new PDF({ orientation: 'landscape', format: 'a4' });
        doc.setFontSize(11);
        const lines = doc.splitTextToSize(caption.join('\n'), 265);
        doc.text(lines, 14, 12);
        const band = { fillColor: token.colorPrimary, textColor: token.colorTextLightSolid };
        autoTable(doc, { startY: 16 + lines.length * 5, head: [headers], body: rows.map(cells),
          foot: [cells(total)], showFoot: 'lastPage', theme: 'grid', rowPageBreak: 'avoid',
          styles: { fontSize: 9, cellPadding: 2, halign: 'right' }, columnStyles: { 0: { halign: 'left' } },
          headStyles: band, footStyles: { ...band, fontStyle: 'bold' } });
        doc.save(file + '.pdf');
      }
    } catch {
      message.error('Unable to prepare the daily production report. Please try again.');
    }
  };

  return (
    <section className="reports-table-card" style={{ minWidth: 0, fontVariantNumeric: 'tabular-nums' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: 'var(--report-section-gap, 12px)', flexWrap: 'wrap', marginBottom: 'var(--report-section-gap, 20px)' }}>
        <h3 style={{ margin: 0, fontSize: token.fontSizeLG, color: token.colorTextHeading }}>{title}</h3>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canPrint && <Button disabled={!rows.length} icon={<PrinterOutlined />}
            onClick={() => exportTable('Print')}>Print View</Button>}
          {canExport && <>
            <Button disabled={!rows.length} icon={<FilePdfOutlined />} aria-label="Export PDF"
              onClick={() => exportTable('PDF')}>PDF</Button>
            <Button disabled={!rows.length} icon={<FileExcelOutlined />} type="primary" aria-label="Export Excel"
              onClick={() => exportTable('Excel')}>Excel</Button>
          </>}
        </div>
      </div>
      <Table<Row> className="reports-data-table" size="small" pagination={false} rowKey="date"
        dataSource={rows} scroll={{ x: 'max-content' }}
        columns={[
          { title: headers[0], dataIndex: 'date' },
          { title: headers[1], dataIndex: 'count', align: 'right', render: v => fmt(v, 0) },
          { title: headers[2], dataIndex: 'target', align: 'right', render: v => fmt(v) },
          { title: headers[3], dataIndex: 'actual', align: 'right', render: v => <strong>{fmt(v)}</strong> },
          { title: headers[4], dataIndex: 'processKg', align: 'right', render: processScrap },
          { title: headers[5], key: 'rejection', align: 'right', render: (_, row) => rejectionBadges(row) },
          { title: headers[6], key: 'attainment', align: 'right', render: (_, row) => badge(row) },
        ]}
        summary={() => rows.length ? <Table.Summary.Row style={{ background: token.colorFillAlter }}>
          {[...cells(total).slice(0, 4), processScrap(total.processKg), rejectionBadges(total), badge(total)]
            .map((value, i) => <Table.Summary.Cell key={headers[i]} index={i} align={i ? 'right' : 'left'}>
              <strong>{value}</strong>
            </Table.Summary.Cell>)}
        </Table.Summary.Row> : null} />
    </section>
  );
}
