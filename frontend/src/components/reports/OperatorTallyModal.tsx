import React, { useMemo } from 'react';
import { Button, Modal, Table, message, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined, PrinterOutlined } from '@ant-design/icons';
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import dayjs from 'dayjs';
import type { RealProductionEntry } from '../../pages/reports/GeneralReports';
import { downloadReportWorkbook } from '../../pages/reports/reportWorkbook';
import { reportText } from '../../pages/reports/reportValues';
import { getCompanyName } from '../../utils/companyProfile';
import { formatDecimal as fmt, toNum } from '../../utils/numberFormat';
import { printHtmlContent } from '../../utils/printTemplates';

type Props = {
  operator: string;
  entries: RealProductionEntry[];
  scope: string;
  canPrint: boolean;
  canExport: boolean;
  onClose: () => void;
};

const headers = ['Date', 'Shift', 'Department & Machine', 'Item', 'Target (PCS / GRS)',
  'Actual Output (PCS / GRS)', 'Attainment %', 'Scrap / Rejection', 'Run / Down Hrs'];
const emptyTotals = () => ({ target: 0, actual: 0, scrap: 0, rejection: 0, run: 0, down: 0 });
type Totals = ReturnType<typeof emptyTotals>;
const attainment = (t: Totals) => t.target > 0 ? 100 * t.actual / t.target : null;
const percent = (t: Totals) => t.target > 0 ? fmt(attainment(t)) + '%' : '—';
const output = (v: number) => fmt(v) + ' PCS\n' + fmt(v / 144) + ' GRS';
const metrics = (t: Totals) => [output(t.target), output(t.actual), percent(t),
  fmt(t.scrap) + ' KG\n' + fmt(t.rejection) + ' PCS', fmt(t.run) + ' / ' + fmt(t.down)];

function buildTally(entries: RealProductionEntry[], operator: string) {
  const totals = emptyTotals();
  const dates = new Map<string, { date: string; target: number; actual: number }>();
  const rows = entries.filter(r => reportText(r.operatorName) === operator)
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.shiftName.localeCompare(b.shiftName))
    .map(r => {
      const values = {
        target: toNum(r.targetQuantity), actual: toNum(r.actualQuantity),
        scrap: toNum(r.processScrapKg), rejection: toNum(r.partRejectionPcs),
        run: toNum(r.runningHours), down: toNum(r.downtimeHours),
      };
      for (const key of Object.keys(values) as (keyof Totals)[]) totals[key] += values[key];
      const day = dates.get(r.entryDate) ?? { date: r.entryDate, target: 0, actual: 0 };
      day.target += values.target;
      day.actual += values.actual;
      dates.set(r.entryDate, day);
      const cells = [r.entryDate ? dayjs(r.entryDate).format('DD/MM/YYYY') : 'Undated', r.shiftName,
        r.departmentName + '\n' + r.machineNo, r.itemName + '\n' + r.itemCode, ...metrics(values)];
      return { id: r.id, cells, values };
    });
  return { rows, totals, daily: Array.from(dates.values()), footer: ['Grand Total', '', '', '', ...metrics(totals)] };
}

export default function OperatorTallyModal({ operator, scope, entries, onClose, canPrint, canExport }: Props) {
  const { token } = theme.useToken();
  const { rows, totals, daily, footer } = useMemo(() => buildTally(entries, operator), [entries, operator]);
  const color = (rate: number | null) => rate == null ? token.colorTextSecondary
    : rate < 70 ? token.colorErrorText : rate < 85 ? token.colorWarningText : token.colorSuccessText;
  const title = operator + ' · Operator Performance & Tally';
  const exportSheet = async (kind: 'Print' | 'PDF' | 'Excel') => {
    try {
      const stamp = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }) + ' PKT';
      const file = 'Operator_' + operator.replace(/[^\w-]+/g, '_') + '_' + stamp.slice(0, 10).replace(/\//g, '-');
      const caption = [getCompanyName(), title, scope, stamp];
      const body = rows.map(row => row.cells);
      if (kind === 'Excel') {
        const numbers = (t: Totals) => [t.target, t.target / 144, t.actual, t.actual / 144,
          attainment(t) ?? '—', t.scrap, t.rejection, t.run, t.down];
        downloadReportWorkbook(file + '.xlsx', ['Operator', ...headers.slice(0, 4), 'Target PCS', 'Target GRS',
          'Actual PCS', 'Actual GRS', 'Attainment %', 'Scrap KG', 'Rejection PCS', 'Run Hrs', 'Down Hrs'],
          [...rows.map(row => [operator, ...row.cells.slice(0, 4).map(v => v.replace('\n', ' · ')), ...numbers(row.values)]),
            ['Grand Total', '', '', '', '', ...numbers(totals)], [scope], [stamp]]);
      } else if (kind === 'Print') {
        const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const line = (cells: string[], tag: 'th' | 'td') =>
          '<tr>' + cells.map(v => `<${tag}>${escape(v)}</${tag}>`).join('') + '</tr>';
        printHtmlContent(escape(title), `<style>@page{size:A4 landscape}
          .pwi-print-container{max-width:none}td{white-space:pre-line;font-variant-numeric:tabular-nums}
          th,td{overflow-wrap:anywhere}td:nth-child(n+5){text-align:right}
          tbody tr:last-child{font-weight:bold}tr{break-inside:avoid}</style>
          <h2>${escape(title)}</h2><p>${escape([caption[0], scope, stamp].join(' · '))}</p>
          <table class="print-table"><thead>${line(headers, 'th')}</thead>
          <tbody>${body.map(row => line(row, 'td')).join('')}${line(footer, 'td')}</tbody></table>`);
      } else {
        const { default: PDF } = await import('jspdf');
        const { default: autoTable } = await import('jspdf-autotable');
        const doc = new PDF({ orientation: 'landscape', format: 'a4' });
        doc.setFontSize(11);
        const lines = doc.splitTextToSize(caption.join('\n'), 270);
        doc.text(lines, 12, 12);
        autoTable(doc, { startY: 16 + lines.length * 5, head: [headers], body, foot: [footer],
          showFoot: 'lastPage', theme: 'grid', rowPageBreak: 'avoid', styles: { fontSize: 8, cellPadding: 2 },
          headStyles: { fillColor: token.colorPrimary, textColor: token.colorTextLightSolid },
          footStyles: { fontStyle: 'bold', fillColor: token.colorPrimary, textColor: token.colorTextLightSolid } });
        doc.save(file + '.pdf');
      }
    } catch {
      message.error('Unable to prepare the operator tally. Please try again.');
    }
  };

  const panel: React.CSSProperties = {
    padding: token.padding, background: token.colorBgContainer, borderRadius: token.borderRadiusLG,
    border: '1px solid ' + token.colorBorderSecondary, boxShadow: token.boxShadowTertiary, minWidth: 0,
  };
  const wrap: React.CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 };
  const cards = [
    { label: 'Total Target', value: fmt(totals.target) + ' PCS', note: fmt(totals.target / 144) + ' GRS' },
    { label: 'Actual Output', value: fmt(totals.actual) + ' PCS', note: fmt(totals.actual / 144) + ' GRS', ink: token.colorPrimaryText },
    { label: 'Overall Attainment', value: percent(totals), ink: color(attainment(totals)),
      note: totals.target > 0 ? 'Actual output / target' : 'No target recorded' },
    { label: 'Total Run Hours', value: fmt(totals.run) + ' h',
      note: fmt(totals.scrap) + ' KG scrap · ' + fmt(totals.rejection) + ' PCS rejected' },
  ];
  return (
    <Modal open onCancel={onClose} footer={null} width={1380} style={{ top: 24, maxWidth: '96vw' }}
      styles={{ body: { maxHeight: '75vh', overflowY: 'auto', padding: 4 } }}
      title={<div style={{ ...wrap, justifyContent: 'space-between', paddingRight: 36 }}>
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>{title}</div>
          <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 400 }}>{scope}</div>
        </div>
        <div style={wrap}>
          {canPrint && <Button icon={<PrinterOutlined />} onClick={() => exportSheet('Print')}>Print</Button>}
          {canExport && <>
            <Button icon={<FilePdfOutlined />} onClick={() => exportSheet('PDF')}>PDF</Button>
            <Button type="primary" icon={<FileExcelOutlined />} onClick={() => exportSheet('Excel')}>Excel</Button>
          </>}
        </div>
      </div>}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 20, fontVariantNumeric: 'tabular-nums' }}>
        <div style={{ display: 'grid', gap: 20, gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))' }}>
          {cards.map(card => <div key={card.label} style={panel}>
            <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 600,
              textTransform: 'uppercase', letterSpacing: '.08em' }}>{card.label}</div>
            <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, marginBlock: 6,
              color: card.ink ?? token.colorTextHeading }}>{card.value}</div>
            <div style={{ color: token.colorTextSecondary }}>{card.note}</div>
          </div>)}
        </div>
        <section style={panel}>
          <strong>Daily Target vs. Actual Output (PCS)</strong>
          <ResponsiveContainer width="100%" height={230}>
            <LineChart data={daily} margin={{ top: 18, left: 8, right: 28 }}>
              <CartesianGrid vertical={false} stroke={token.colorBorderSecondary} />
              <XAxis dataKey="date" minTickGap={24} stroke={token.colorTextSecondary}
                tickFormatter={date => date ? dayjs(date).format('DD MMM YY') : 'Undated'} />
              <YAxis width={88} stroke={token.colorTextSecondary} tickFormatter={v => fmt(v)} />
              <Tooltip contentStyle={{ background: token.colorBgElevated, borderColor: token.colorBorder }}
                formatter={value => fmt(value) + ' PCS'} />
              <Legend />
              <Line dataKey="target" name="Target" stroke={token.colorTextSecondary} strokeWidth={2}
                strokeDasharray="6 4" dot={daily.length < 32} isAnimationActive={false} />
              <Line dataKey="actual" name="Actual" stroke={token.colorPrimary} strokeWidth={3}
                dot={daily.length < 32} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </section>
        <section style={panel}>
          <div style={{ ...wrap, justifyContent: 'space-between', marginBottom: 12 }}>
            <strong>Date-Wise Tally</strong>
            <span style={{ color: token.colorTextSecondary }}>{rows.length} production slips</span>
          </div>
          <Table size="small" rowKey="id" pagination={false} dataSource={rows} scroll={{ x: 1130, y: 380 }}
            columns={headers.map((header, i) => ({
              title: header, key: header, align: i >= 4 ? 'right' as const : 'left' as const,
              width: [105, 110, 155, 180, 130, 140, 112, 110, 115][i],
              render: (_, row) => <span style={{ whiteSpace: 'pre-line', fontWeight: i === 5 || i === 6 ? 700 : 400,
                color: i === 6 ? color(attainment(row.values)) : token.colorText }}>{row.cells[i]}</span>,
            }))}
            summary={() => <Table.Summary fixed="bottom"><Table.Summary.Row>
              {footer.map((cell, i) => <Table.Summary.Cell key={i} index={i} align={i >= 4 ? 'right' : 'left'}>
                <strong style={{ whiteSpace: 'pre-line', color: i === 6 ? color(attainment(totals)) : token.colorTextHeading }}>
                  {cell}
                </strong>
              </Table.Summary.Cell>)}
            </Table.Summary.Row></Table.Summary>} />
        </section>
      </div>
    </Modal>
  );
}
