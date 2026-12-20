import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Skeleton, Space, Tag, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined, LogoutOutlined, PrinterOutlined } from '@ant-design/icons';
import { useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { API_BASE_URL } from '../../services/api';
import { formatNumber } from '../../utils/numberFormat';

export const partySessionKey = 'pwi_party_session';
type Line = { date: string; reference: string; kind: string; currency: string; debit: string; credit: string;
  balance: string; billed: string; paid: string };
type Invoice = { date: string; reference: string; currency: string; amount: string; status: string; highlighted: boolean };
type Statement = { name: string; code: string; type: 'CUSTOMER' | 'SUPPLIER'; lines: Line[]; invoices: Invoice[] };
type Sheet = { title: string; headers: string[]; rows: string[][]; totals?: string[]; highlight?: number };
const money = (n?: string) => formatNumber(n || 0, 2);
const titleCase = (s: string) => s?.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) || '—';
const displayDate = (s: string) => s ? new Date(s).toLocaleDateString('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi',
}) : '—';

function exportExcel(heading: string[], sheets: Sheet[]) {
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const row = (cells: string[], bold = false) => '<Row>' + cells.map(cell =>
    '<Cell' + (bold ? ' ss:StyleID="bold"' : '') + '><Data ss:Type="String">' + escape(cell) + '</Data></Cell>').join('') + '</Row>';
  const xml = '<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?>' +
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
    '<Styles><Style ss:ID="bold"><Font ss:Bold="1"/></Style></Styles>' +
    sheets.map((s, i) => '<Worksheet ss:Name="Statement ' + (i + 1) + '"><Table>' +
      s.headers.map((h, j) => '<Column ss:Width="' + Math.min(320, 16 + 7 * s.rows.reduce((n, r) => Math.max(n, r[j].length), h.length)) + '"/>').join('') +
      [...heading, s.title].map(text => row([text], true)).join('') + row(s.headers, true) +
      s.rows.map(r => row(r)).join('') + (s.totals ? row(s.totals, true) : '') + '</Table></Worksheet>').join('') + '</Workbook>';
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([xml], { type: 'application/vnd.ms-excel' }));
  link.download = 'Statement.xml';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function exportPdf(heading: string[], sheets: Sheet[]) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ orientation: 'landscape' });
  sheets.forEach((sheet, i) => {
    if (i) doc.addPage();
    const title = doc.setFontSize(14).splitTextToSize(heading.join('\n') + '\n' + sheet.title, 265);
    doc.text(title, 14, 16);
    autoTable(doc, { startY: 19 + title.length * 6, theme: 'plain', head: [sheet.headers], body: sheet.rows,
      foot: sheet.totals ? [sheet.totals] : undefined, showFoot: 'lastPage',
      styles: { fontSize: 10, cellPadding: 2 }, headStyles: { fontStyle: 'bold', lineWidth: 0.1 },
      footStyles: { fontStyle: 'bold' }, didParseCell: cell => {
        if (cell.column.index >= 3) cell.cell.styles.halign = 'right';
        if (cell.section === 'body' && cell.row.index === sheet.highlight) cell.cell.styles.fontStyle = 'bold';
      } });
  });
  doc.save('Statement.pdf');
}

export default function PartyLedgerPortal() {
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const { search } = useLocation();
  const session = sessionStorage.getItem(partySessionKey);
  const [view, setView] = useState<{ search: string; data?: Statement; error?: string; stamp?: string }>();
  const login = '/login?' + new URLSearchParams({ redirect: '/portal/ledger' + search });
  const signOut = () => {
    sessionStorage.removeItem(partySessionKey);
    setView(undefined);
    void axios.post(API_BASE_URL + '/portal/logout', {}, {
      headers: { Authorization: 'Bearer ' + session }, timeout: 5000,
    }).catch(() => undefined);
    navigate('/login?redirect=/portal/ledger', { replace: true });
  };

  useEffect(() => {
    if (!session) { navigate(login, { replace: true }); return; }
    const expires = Number(sessionStorage.getItem(partySessionKey + '_until'));
    const expire = () => {
      if (sessionStorage.getItem(partySessionKey) === session) sessionStorage.removeItem(partySessionKey);
      setView(undefined);
      navigate(login, { replace: true });
    };
    if (!expires || expires <= Date.now()) { expire(); return; }
    const timer = window.setTimeout(expire, expires - Date.now());
    const controller = new AbortController();
    axios.get<Statement>(API_BASE_URL + '/portal/my-ledger' + search, {
      signal: controller.signal, headers: { Authorization: 'Bearer ' + session }, timeout: 30000,
    }).then(({ data }) => {
      if (!controller.signal.aborted) setView({ search, data,
        stamp: new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }) + ' PKT' });
    }).catch(err => {
      if (controller.signal.aborted) return;
      if (err.response?.status === 401) {
        expire();
      } else setView({ search, error: err.response?.status === 403
        ? 'This record is unavailable for your account.' : 'Unable to load your statement. Please try again.' });
    });
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [login, navigate, search, session]);

  const current = session && view?.search === search ? view : undefined;
  const data = current?.data;
  const exit = <Button icon={<LogoutOutlined />} onClick={signOut}>Sign Out</Button>;
  if (!data) return <Card style={{ margin: 24 }}>{current?.error
    ? <Space direction="vertical"><Alert type="warning" showIcon message={current.error} />
        <Space>{search && <Button onClick={() => navigate('/portal/ledger', { replace: true })}>My Statement</Button>}
          <Button onClick={() => window.location.reload()}>Retry</Button>{exit}</Space></Space>
    : <Skeleton active />}</Card>;

  const customer = data.type === 'CUSTOMER';
  const dates = [...data.lines, ...data.invoices].map(r => r.date).filter(Boolean).sort();
  const period = dates.length ? displayDate(dates[0]) + ' – ' + displayDate(dates[dates.length - 1]) : 'All activity';
  const heading = ['Statement of Account | ' + data.name + ' (' + data.code + ')', period + '   |   ' + current?.stamp];
  const currencies = Array.from(new Set(data.lines.map(l => l.currency)));
  const last: Line[] = [];
  const selected = data.invoices.find(i => i.highlighted);
  const sheets: Sheet[] = currencies.map(currency => {
    const lines = data.lines.filter(l => l.currency === currency);
    const closing = lines[lines.length - 1];
    last.push(closing);
    return { title: 'Account activity · ' + currency,
      headers: ['Date', 'Reference / Invoice #', 'Particulars', 'Debit', 'Credit', 'Running Balance'],
      rows: lines.map(l => [displayDate(l.date), l.reference || '—', titleCase(l.kind), money(l.debit), money(l.credit), money(l.balance)]),
      totals: ['Closing balance', '', '', '', '', money(closing.balance)],
      highlight: lines.findIndex(l => !!selected && l.reference === selected.reference && l.kind === 'SALES_INVOICE') };
  });
  sheets.push({ title: 'Invoices', headers: ['Date', 'Invoice #', 'Status', 'Currency', 'Amount'],
    rows: data.invoices.map(i => [displayDate(i.date), i.reference || '—', titleCase(i.status), i.currency || '—', money(i.amount)]),
    highlight: data.invoices.findIndex(i => i.highlighted) });
  const metrics = [
    { key: 'billed', label: customer ? 'Total Invoiced' : 'Total Billed' },
    { key: 'paid', label: customer ? 'Total Received' : 'Total Paid' },
    { key: 'balance', label: 'Net Closing Balance' },
  ] as const;

  return <main className="party-ledger">
    <style>{`
      .party-ledger { background:${token.colorBgLayout}; color:${token.colorText}; min-height:100vh; padding:clamp(12px,3vw,44px); font-variant-numeric:tabular-nums }
      .party-ledger article { display:grid; gap:24px; grid-template-columns:minmax(0,1fr); max-width:1180px; margin:auto }
      .party-ledger header,.party-ledger .metrics { display:flex; align-items:center; flex-wrap:wrap; gap:20px; justify-content:space-between }
      .party-ledger .metrics { align-items:stretch }
      .party-ledger .ant-card { border-radius:18px; box-shadow:${token.boxShadowTertiary}; border-color:${token.colorBorderSecondary} }
      .party-ledger h1 { font-size:clamp(24px,3vw,34px); letter-spacing:-.03em; margin:4px 0; overflow-wrap:anywhere }
      .party-ledger small { font-weight:600; font-size:${token.fontSizeSM}px; text-transform:uppercase; letter-spacing:.09em; color:${token.colorTextSecondary} }
      .party-ledger table { width:100%; border-collapse:collapse; font-size:14px }
      .party-ledger th,.party-ledger td { text-align:left; padding:14px 16px; border-bottom:1px solid ${token.colorBorderSecondary} }
      .party-ledger tr>*:nth-child(n+4) { text-align:right; white-space:nowrap }
      .party-ledger th { color:${token.colorTextSecondary}; background:${token.colorFillAlter}; font-size:12px }
      .party-ledger .selected { background:${token.colorPrimaryBg}; color:${token.colorPrimaryText}; font-weight:700 }
      @media print {
        @page { size:landscape; margin:10mm }
        html,body,#root,.party-ledger,.party-ledger .scroll { height:auto!important; overflow:visible!important; padding:0!important }
        .party-ledger .actions { display:none }
        .party-ledger article { display:block }
        .party-ledger .ant-card { box-shadow:none; margin:10px 0 }
        .party-ledger tr { break-inside:avoid }
        .party-ledger tfoot { display:table-row-group }
      }
    `}</style>
    <article>
      <header>
        <div>
          <small>Pakistan Wire Industries · Statement of Account</small>
          <h1>{data.name}</h1>
          <Tag color={token.colorPrimary}>{titleCase(data.type)} · {data.code}</Tag> {period}
        </div>
        <Space wrap className="actions">
          <Button icon={<PrinterOutlined />} onClick={() => window.print()}>Print Statement</Button>
          <Button icon={<FileExcelOutlined />} onClick={() => exportExcel(heading, sheets)}>Export Excel</Button>
          <Button type="primary" icon={<FilePdfOutlined />} onClick={() => exportPdf(heading, sheets)}>Export PDF</Button>{exit}
        </Space>
      </header>
      {selected && <Alert type="info" showIcon message={<strong>Scanned invoice · {selected.reference}</strong>}
        description={[displayDate(selected.date), titleCase(selected.status), selected.currency + ' ' + money(selected.amount)].join(' · ')} />}
      <div className="metrics">
        {metrics.map(({ key, label }) => {
          const accent = key === 'balance';
          return <Card key={key} style={{ flex: '1 1 250px', background: accent ? token.colorPrimary : token.colorBgContainer,
            color: accent ? token.colorTextLightSolid : token.colorText }}>
            <small style={accent ? { color: token.colorTextLightSolid } : undefined}>{label}</small>
            {last.length ? last.map(l => <div key={l.currency} style={{ fontSize: 26, marginTop: 8, fontWeight: 700 }}>
              <span style={{ fontSize: 14 }}>{l.currency}</span> {money(l[key])}</div>) : <div>—</div>}
          </Card>;
        })}
      </div>
      <div style={{ color: token.colorTextSecondary }}>Posted activity · {customer ? 'Debit less credit' : 'Credit less debit'} · Generated {current?.stamp}</div>
      {!last.length && <Empty description="No posted ledger activity." />}
      {sheets.map(s => <Card key={s.title} title={s.title} extra={<Tag>{s.rows.length} records</Tag>} styles={{ body: { padding: 0 } }}>
        {s.rows.length ? <div className="scroll" style={{ overflowX: 'auto' }}>
          <table aria-label={s.title}>
            <thead><tr>{s.headers.map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{s.rows.map((r, i) => <tr key={i} className={s.highlight === i ? 'selected' : undefined}>
              {r.map((v, j) => <td key={j}>{v}</td>)}</tr>)}</tbody>
            {s.totals && <tfoot><tr>{s.totals.map((v, i) => <th key={i}>{v}</th>)}</tr></tfoot>}
          </table>
        </div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No invoices available." />}
      </Card>)}
    </article>
  </main>;
}
