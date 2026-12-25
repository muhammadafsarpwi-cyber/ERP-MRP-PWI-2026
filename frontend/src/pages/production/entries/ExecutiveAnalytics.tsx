import React, { useMemo, useState } from 'react';
import { Alert, App, Button, Col, Empty, Input, Row, Select, Space, Spin, Switch, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined, PrinterOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import AnalyticsCharts, { chartStyles } from './AnalyticsCharts';
import { useAnalysisRows } from './analyticsData';
import { exportAnalytics, type ExportMode } from './analyticsExport';
import { dateLabel, day, display, org, windowOf, type AnalyticsProps, type Entry, type Report } from './analyticsReport';

type LocalFilters = { department?: string; selectedDay?: string; search: string };
const emptyFilters: LocalFilters = { search: '' };

interface Props extends AnalyticsProps {
  title: string;
  build: (entries: Entry[]) => Report;
  overtime?: boolean;
  downtime?: boolean;
}

const exportsList = [
  ['excel', 'Export Excel', <FileExcelOutlined />],
  ['pdf', 'Export PDF', <FilePdfOutlined />],
  ['print', 'Print View', <PrinterOutlined />],
] as const;

export default function ExecutiveAnalytics(props: Props) {
  const filters = props.buildFilters();
  // A failed refresh must never leave another division's rows under these filters.
  return <AnalyticsSheet key={JSON.stringify(filters)} {...props} filters={filters} />;
}

function AnalyticsSheet({ active, title, build, overtime, downtime, filters }: Props & { filters: Record<string, unknown> }) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const [compare, setCompare] = useState(false);
  const [draft, setDraft] = useState(emptyFilters);
  const [{ department, selectedDay, search }, setApplied] = useState(emptyFilters);
  const clearFilters = () => {
    setDraft(emptyFilters);
    setApplied(emptyFilters);
  };
  const [exporting, setExporting] = useState<ExportMode>();
  const period = windowOf(filters);
  // Extend the tab's existing sample once. Changing the comparison never changes the query.
  const analysis = useAnalysisRows([], () => ({
    ...filters, ...(period.previous ? { dateFrom: period.previous } : {}),
    ...(overtime ? { chevronKey: 'WITH_OVERTIME', consolidatePacking: true } : {}),
  }), active);
  const source = overtime ? analysis.documentRows : analysis.rows;
  const partial = analysis.scopeTotal > analysis.documentRows.length;
  const { current, previous, options, dateOptions, dates } = useMemo(() => {
    const inRange = source.filter(r => (!period.from || day(r) >= period.from) && (!period.to || day(r) <= period.to));
    const options = [...new Set(inRange.map(org))].sort().map(name => ({ label: name, value: name }));
    const recorded = [...new Set(inRange.map(day))].sort();
    const dateOptions = recorded.map(value => ({ value, label: dateLabel(value) }));
    const query = search.toLowerCase();
    const match = (r: Entry): Entry[] => {
      if (department && org(r) !== department) return [];
      if (!query || [org(r), r.operatorName, r.machine?.name, r.machineNo, r.machine?.machineCode, r.item?.name,
        r.entryNumber, dateLabel(day(r)), ...(r.shiftCrew?.operators.map(o => o.name) ?? []),
        (!downtime || !r.downtimes?.length) && r.remarks, downtime && !r.downtimes?.length && r.downtimeReasonText,
      ].filter(Boolean).join(' ').toLowerCase().includes(query)) return [r];
      if (!downtime) return [];
      const downtimes = r.downtimes?.filter(d => [d.reason, d.remarks].join(' ').toLowerCase().includes(query));
      return downtimes?.length ? [{ ...r, downtimes }] : [];
    };
    const current = build(inRange.filter(r => !selectedDay || day(r) === selectedDay).flatMap(match));
    const priorDay = selectedDay && dayjs(selectedDay).subtract(period.days, 'day').format('YYYY-MM-DD');
    const earlier = source.filter(r => period.previous && period.from && day(r) >= period.previous && day(r) < period.from
      && (!priorDay || day(r) === priorDay)).flatMap(match);
    const previous = !partial && analysis.loaded && earlier.length ? build(earlier) : undefined;
    const dates = selectedDay ? [selectedDay] : period.from && period.days > 0 && period.days <= 3660
      ? Array.from({ length: period.days }, (_, i) => dayjs(period.from).add(i, 'day').format('YYYY-MM-DD'))
      : recorded;
    return { current, previous, options, dateOptions, dates };
  }, [source, period.from, period.to, period.previous, period.days, partial, analysis.loaded, build, department, search, downtime, selectedDay]);
  const prior = compare ? previous : undefined;
  const warning = overtime ? undefined : current.note;
  const range = dates.length === 1 ? dateLabel(dates[0]) : dates.length
    ? dateLabel(dates[0]) + ' – ' + dateLabel(dates[dates.length - 1]) : 'No dates';
  const comparisonLabel = selectedDay ? dayjs(selectedDay).subtract(period.days, 'day').format('DD/MM/YYYY')
    : period.previous && dateLabel(period.previous) + ' – ' + dayjs(period.from).subtract(1, 'day').format('DD/MM/YYYY');
  const scope = [range, department, search && 'Search: ' + search, partial && 'Partial sample'].filter(Boolean).join(' · ');
  const download = async (mode: ExportMode) => {
    setExporting(mode);
    try { await exportAnalytics(mode, title, current, scope); }
    catch { message.error('Could not export this report. Please try again.'); }
    finally { setExporting(undefined); }
  };
  return (
    <div className="ea-sheet">
      <style>{`
        .ea-sheet {display:grid;grid-template-columns:minmax(0,1fr);gap:${t.marginLG}px;color:${t.colorText};font-variant-numeric:tabular-nums}
        .ea-sheet .ea-panel,.ea-sheet .ea-grid {background:${t.colorBgContainer};border:1px solid ${t.colorBorderSecondary};border-radius:${t.borderRadiusLG}px}
        .ea-sheet .ea-panel {padding:${t.paddingLG}px;height:100%;min-width:0}
        .ea-sheet .ea-row {display:flex;align-items:baseline;justify-content:space-between;gap:6px 12px;flex-wrap:wrap}
        .ea-sheet .ea-toolbar {display:flex;flex-wrap:wrap;align-items:center;gap:12px ${t.marginLG}px}
        .ea-sheet .ea-filters {display:flex;flex:1 1 760px;align-items:center;flex-wrap:wrap;gap:12px;min-width:0}
        .ea-sheet .ea-filters :is(.ant-select,.ant-input-affix-wrapper,.ant-btn) {height:42px}
        .ea-sheet .ea-filters .ant-select-selector {height:100%;align-items:center}
        .ea-sheet .ea-row>span,.ea-sheet small {color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px;overflow-wrap:anywhere}
        .ea-sheet .ea-row i {display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:8px}
        .ea-sheet .ea-row b {font-size:${t.fontSizeSM}px;margin-left:auto}
        .ea-sheet .ea-kpi {font-size:${t.fontSizeHeading3}px;line-height:1.5;font-weight:700}
        .ea-sheet .ea-panel>small,.ea-sheet th {font-weight:600;text-transform:uppercase;letter-spacing:.04em}
        .ea-sheet .ea-grid {max-height:62vh;overflow:auto}
        .ea-sheet table {width:100%;min-width:1100px;border-spacing:0;font-size:${t.fontSize}px}
        .ea-sheet th,.ea-sheet td {text-align:left;padding:12px;border-bottom:1px solid ${t.colorBorderSecondary};overflow-wrap:anywhere;min-width:108px}
        .ea-sheet th {position:sticky;top:0;z-index:1;background:${t.colorBgElevated};color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px}
        .ea-sheet .ea-total td {font-weight:700;background:${t.colorFillAlter}}
        .ea-sheet .ea-number {text-align:right;font-variant-numeric:tabular-nums}
        .ea-sheet td.ea-number {white-space:nowrap}
        ${chartStyles(t)}
      `}</style>
      <div className="ea-row">
        <div><strong style={{ fontSize: t.fontSizeLG }}>{title}</strong><div><small>{range}</small></div></div>
        <Space wrap>
          <Button icon={<ReloadOutlined />} onClick={analysis.refresh} loading={analysis.loading}>Refresh</Button>
          {exportsList.map(([mode, label, icon]) => <Button key={mode} icon={icon} loading={exporting === mode}
            disabled={!current.lines.length || !!exporting || analysis.loading || !analysis.loaded || !!analysis.error}
            onClick={() => download(mode)}>{label}</Button>)}
        </Space>
      </div>
      <div className="ea-toolbar">
        <form className="ea-filters" aria-label={title + ' filters'} onSubmit={event => {
          event.preventDefault();
          setApplied({ ...draft, search: draft.search.trim() });
        }}>
          <Select allowClear showSearch optionFilterProp="label" placeholder="All departments" aria-label="Division and department"
            options={options} value={draft.department} onChange={department => setDraft({ ...draft, department })}
            style={{ flex: '2 1 220px', minWidth: 0 }} />
          <Select allowClear showSearch optionFilterProp="label" placeholder="All dates" aria-label="Date"
            options={dateOptions} value={draft.selectedDay} onChange={selectedDay => setDraft({ ...draft, selectedDay })}
            style={{ flex: '1 1 150px', minWidth: 0 }} />
          <Input allowClear placeholder="Search records" aria-label="Search records" value={draft.search}
            prefix={<SearchOutlined style={{ color: t.colorTextSecondary }} />}
            onChange={e => setDraft({ ...draft, search: e.target.value })} style={{ flex: '2 1 180px', minWidth: 0 }} />
          <Space>
            <Button type="primary" htmlType="submit">Apply Filters</Button>
            <Button htmlType="button" onClick={clearFilters}>Clear</Button>
          </Space>
        </form>
        <div>
          <Space><Switch checked={!!prior} disabled={!previous} onChange={setCompare} aria-label="Compare Previous Period" />
            Compare Previous Period</Space>
          <div><small>{prior ? 'Previous · ' + comparisonLabel
            : !period.previous ? 'Select a bounded date range to compare' : !previous && !analysis.loading ? 'Previous period unavailable' : ''}</small></div>
        </div>
      </div>
      {(analysis.error || partial || warning) && <Alert type="warning" showIcon message={[
        analysis.error && (analysis.loaded ? 'Refresh failed. Showing the last successful sample.' : 'Unable to load analytics. Select Refresh to retry.'),
        partial && 'Sample limit reached. Narrow the date range for complete totals.', warning].filter(Boolean).join(' ')} />}
      <Spin spinning={analysis.loading}>
        <Row gutter={[24, 24]}>
          {current.metrics.map((metric, index) => <Col key={metric.name} xs={24} sm={12} xl={6}>
            <section className="ea-panel">
              <small>{metric.name}</small>
              <div className="ea-kpi">{display(metric.value)}</div>
              {prior && <div style={{ color: t.colorTextSecondary }}>Previous {display(prior.metrics[index].value)}</div>}
            </section>
          </Col>)}
        </Row>
      </Spin>
      {current.lines.length || prior?.lines.length ? <AnalyticsCharts report={current} prior={prior} dates={dates} days={period.days} /> : null}
      {!current.lines.length ? <Empty description="No matching records for this period." /> : (
        <div className="ea-grid" role="region" tabIndex={0} aria-label={title + ' table'}>
          <table>
            <thead><tr>{current.headers.map((h, i) => <th scope="col" key={h} className={current.numeric.includes(i) ? 'ea-number' : ''}>{h}</th>)}</tr></thead>
            <tbody>{current.lines.map(({ cells, total }, index) => (
              <tr key={index} className={total ? 'ea-total' : ''}>
                {cells.map((v, i) => <td key={i} className={current.numeric.includes(i) ? 'ea-number' : ''}>{display(v)}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
