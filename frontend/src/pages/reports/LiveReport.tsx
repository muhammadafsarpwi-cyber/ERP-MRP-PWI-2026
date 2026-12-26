import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Card, Empty, Progress, Select, Spin, Table, Typography, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined, PrinterOutlined, ReloadOutlined } from '@ant-design/icons';
import { readReport, SourceData } from './reportData';
import { buildReport, customers, LiveId, reportNames } from './liveReportModel';
import { downloadReportWorkbook } from './reportWorkbook';

type Props = {
  id: LiveId; divisions: string[]; divisionLabel: string; from: string; to: string;
  search: string; canPrint: boolean; canExport: boolean;
};

const formatter = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 2 });
const display = (v: string | number | null) => v == null ? '—' : typeof v === 'number' ? formatter.format(v) : v;

export function LiveReport({ id, divisions, divisionLabel, from, to, search, canPrint, canExport }: Props) {
  const { token } = theme.useToken();
  const [data, setData] = useState<SourceData>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfFailed, setPdfFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    setData(undefined);
    readReport(id, divisions, { from, to }, controller.signal).then(next => {
      if (!controller.signal.aborted) setData(next);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [id, divisions, from, to, revision]);

  const options = useMemo(() => customers(data ?? {}), [data]);
  const customer = options.find(o => o.value === selection) ?? options[0];
  const report = useMemo(() => buildReport(id, data ?? {}, { from, to }, customer?.value ?? ''),
    [id, data, from, to, customer]);
  const query = search.trim().toLowerCase();
  const rows = useMemo(() => report.rows.filter(row => !query || row.some(v => display(v).toLowerCase().includes(query))), [report, query]);
  const chart = report.chart?.slice().sort((a,b) => b[1]-a[1]).slice(0,8) ?? [];
  const peak = Math.max(1, ...chart.map(x => Math.abs(x[1])));
  const title = reportNames[id];
  const period = id === 'inv_stock' || id === 'inv_valuation' ? 'Current snapshot'
    : ['rec_aging','pay_aging','party_balances'].includes(id) ? 'As of ' + (to || 'today')
    : (from || 'Beginning') + ' to ' + (to || 'latest');
  const subtitle = [divisionLabel, period, id === 'sales_customer' && customer?.label, 'Amounts in PKR'].filter(Boolean).join(' · ');
  const stamp = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Karachi' }) + ' PKT';
  const file = id + '_' + (to || 'current');
  const pdf = async () => {
    setPdfBusy(true);
    setPdfFailed(false);
    try {
      const [{ default: PDF }, { default: table }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
      const doc = new PDF({ orientation: 'landscape' });
      doc.setFontSize(16).text(title, 12, 14);
      doc.setFontSize(9).text(subtitle + ' · ' + stamp, 12, 21);
      doc.text(report.note, 12, 28, { maxWidth: 270 });
      table(doc, { startY: 40, head: [report.columns], body: rows.map(r => r.map(display)),
        styles: { fontSize: 8 }, headStyles: { fillColor: token.colorPrimary } });
      doc.save(file + '.pdf');
    } catch { setPdfFailed(true); } finally { setPdfBusy(false); }
  };

  const refresh = <Button icon={<ReloadOutlined />} onClick={() => setRevision(v => v + 1)}>Refresh</Button>;
  if (error) return <Alert type="error" showIcon message={'Unable to load ' + title}
    description="Check your access to the source records and try again." action={refresh} />;
  if (!data) return <Spin style={{ padding: token.paddingXL }} aria-label={'Loading ' + title} />;

  return (
    <section className="live-report" data-report={id} style={{ display: 'grid', minWidth: 0, gap: 'var(--report-section-gap, 20px)',
      gridTemplateColumns: 'minmax(0, 1fr)', fontVariantNumeric: 'tabular-nums' }}>
      <div className="live-report-header">
        <div>
          <Typography.Title level={4} style={{ margin: 0 }}>{title}</Typography.Title>
          <Typography.Text type="secondary">{subtitle}</Typography.Text>
        </div>
        <div className="no-print live-report-actions">
          {id === 'sales_customer' && <Select aria-label="Customer" placeholder="Select customer" showSearch
            optionFilterProp="label" options={options} value={customer?.value} onChange={setSelection}
            style={{ width: 260, maxWidth: '100%' }} />}
          {canPrint && <Button icon={<PrinterOutlined />} onClick={() => window.print()}>Print View</Button>}
          {canExport && <>
            <Button icon={<FilePdfOutlined />} loading={pdfBusy} onClick={pdf}>Export PDF</Button>
            <Button icon={<FileExcelOutlined />} onClick={() => downloadReportWorkbook(file + '.xlsx',report.columns,
              rows.map(row => row.map(v => v ?? '')))}>Export Excel</Button>
          </>}
          {refresh}
        </div>
      </div>
      {pdfFailed && <Alert type="error" message="PDF export failed. Please retry." />}
      <div className="reports-kpi-grid">
        {Object.entries(report.metrics).map(([label,value]) =>
          <div className="reports-kpi-card" key={label}>
            <div className="reports-kpi-label">{label}</div>
            <strong className="reports-kpi-value">{display(value)}</strong>
          </div>)}
      </div>
      {chart.length > 0 && <Card size="small" title={id === 'inv_valuation' ? 'Value by warehouse and category'
        : id === 'sales_overview' ? 'Billed by customer' : id === 'sales_category' ? 'Revenue by category' : 'Top items by revenue'}>
        {chart.map(([label,amount],i) => <div className="live-report-bar" key={i}>
          <span>{label}</span>
          <Progress percent={100*Math.abs(amount)/peak} showInfo={false}
            strokeColor={amount < 0 ? token.colorError : token.colorPrimary} />
          <strong>{display(amount)}</strong>
        </div>)}
      </Card>}
      <div className="reports-table-card">
        <div style={{ padding: token.padding }}>
          <Typography.Text type="secondary">{report.note} {query && 'Search filters the table and its exports only.'}</Typography.Text>
        </div>
        <Table className="reports-data-table" size="small" rowKey="index" pagination={false}
          locale={{ emptyText: <Empty description="No matching records" /> }}
          dataSource={rows.map((values,index) => ({ values,index }))}
          columns={report.columns.map((label,i) => ({
            title: label, key: label, align: rows.some(row => typeof row[i] === 'number') ? 'right' : 'left',
            render: (_,row) => display(row.values[i]),
          }))} />
      </div>
      <Typography.Text type="secondary">{rows.length} records · Generated {stamp}</Typography.Text>
    </section>
  );
}
