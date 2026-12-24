import React, { useMemo, useState } from 'react';
import { App, Button, Empty, Space, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined, PrinterOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import {
  buildDepartmentReport, displayCell, headers, visibilityOptions,
  type ReportLine, type ReportResponse, type Visibility,
} from './departmentReportModel';
import { exportDepartmentReport, type ExportMode } from './departmentReportExport';

function MetricRow({ line }: { line: ReportLine }) {
  return (
    <tr className={line.kind}>
      {line.cells.map((value, index) => index === 0
        ? <th key={index} scope="row">{value}</th>
        : <td key={index} title={(index === 4 || index === 9) && value == null ? 'Weight unavailable' : undefined}>{displayCell(value)}</td>)}
    </tr>
  );
}

export default function DepartmentReport({ report, busy, shift }: {
  report: ReportResponse; busy: boolean; shift?: string;
}) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const [visibility, setVisibility] = useState<Visibility>('Production Activity');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState<ExportMode>();
  const model = useMemo(() => buildDepartmentReport(report, visibility), [report, visibility]);
  const { departments, grand } = model;
  const { dateFrom, dateTo, machineNo, shiftId } = report.filters ?? {};
  const date = (v: string) => dayjs(v).format('DD/MM/YYYY');
  const period = dateFrom && dateTo ? (dateFrom === dateTo ? date(dateFrom) : date(dateFrom) + ' – ' + date(dateTo))
    : dateFrom ? 'From ' + date(dateFrom) : dateTo ? 'Through ' + date(dateTo) : 'All dates';
  const scope = [period, shiftId ? shift || 'Selected shift' : 'All shifts', machineNo && 'Machine ' + machineNo, visibility].filter(Boolean).join(' · ');
  const runExport = async (mode: ExportMode) => {
    setExporting(mode);
    try {
      await exportDepartmentReport(mode, model, scope);
    } catch {
      message.error('Could not export the department report. Please try again.');
    } finally {
      setExporting(undefined);
    }
  };
  const actions = [
    { mode: 'excel', label: 'Export Excel', icon: <FileExcelOutlined /> },
    { mode: 'pdf', label: 'Export PDF', icon: <FilePdfOutlined /> },
    { mode: 'print', label: 'Print View', icon: <PrinterOutlined /> },
  ] as const;
  const toggle = (id: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  return (
    <section className="dept-report" aria-label="Department production report" aria-busy={busy}>
      <style>{`
        .dept-report {display:grid;grid-template-columns:minmax(0,1fr);gap:${t.marginLG}px;color:${t.colorText};font-variant-numeric:tabular-nums}
        .dept-report .toolbar {display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:${t.marginLG}px}
        .dept-report .modes {display:flex;gap:4px;flex-wrap:wrap;border-radius:24px;padding:4px;background:${t.colorFillAlter};border:1px solid ${t.colorBorder}}
        .dept-report .modes button,.dept-report .arrow {border:1px solid ${t.colorBorder};border-radius:24px;background:${t.colorBgContainer};
          color:${t.colorText};padding:6px 14px;font:inherit;font-weight:600;cursor:pointer}
        .dept-report .modes button[aria-pressed=true]{background:${t.colorPrimary};border-color:${t.colorPrimary};color:${t.colorTextLightSolid};
          font-weight:700;box-shadow:${t.boxShadowSecondary}}
        .dept-report .modes button[aria-pressed=false]:hover,.dept-report .group:hover .arrow{
          background:${t.colorPrimaryBg};border-color:${t.colorPrimaryHover};color:${t.colorPrimaryText}}
        .dept-report button:focus-visible {outline:2px solid ${t.colorPrimary};outline-offset:2px}
        .dept-report .summary {display:grid;gap:${t.marginLG}px;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));
          padding:${t.paddingLG}px;background:${t.colorBgContainer};border:1px solid ${t.colorBorderSecondary};border-radius:${t.borderRadiusLG}px}
        .dept-report .summary strong{display:block;font-size:${t.fontSizeLG}px;overflow-wrap:anywhere}
        .dept-report .summary small,.dept-report thead th {color:${t.colorTextSecondary};text-transform:uppercase;
          font-size:${t.fontSizeSM}px;letter-spacing:.04em;font-weight:600}
        .dept-report .grid {overflow:auto;max-height:68vh;border:1px solid ${t.colorBorderSecondary};border-radius:${t.borderRadiusLG}px}
        .dept-report table {border-collapse:separate;border-spacing:0;width:100%;min-width:1080px;font-variant-numeric:tabular-nums}
        .dept-report th,.dept-report td {text-align:right;padding:12px;white-space:nowrap;font-weight:400;
          background:${t.colorBgContainer};border-bottom:1px solid ${t.colorBorderSecondary}}
        .dept-report th:first-child {text-align:left;position:sticky;left:0;z-index:1;white-space:normal;overflow-wrap:anywhere;width:26%;max-width:36vw}
        .dept-report thead th {position:sticky;top:0;z-index:2;background:${t.colorBgElevated}}
        .dept-report thead th:first-child {z-index:3}
        .dept-report .item td:nth-child(4),.dept-report .item td:nth-child(6) {font-weight:700}
        .dept-report .heading th {padding:0;background:${t.colorBgElevated};position:static}
        .dept-report .group {display:flex;align-items:center;flex-wrap:wrap;gap:10px;border:0;background:none;color:${t.colorText};
          padding:14px 12px;font:inherit;text-align:left;cursor:pointer;position:sticky;left:0;max-width:80vw}
        .dept-report .group:focus-visible {outline-offset:-3px}
        .dept-report .arrow {padding:2px 9px;color:${t.colorPrimaryText}}
        .dept-report .group small {font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary}}
        .dept-report :is(.subtotal,.grand)>* {font-weight:700;background:${t.colorBgElevated};border-top:1px solid ${t.colorBorder}}
        .dept-report .grand>* {color:${t.colorPrimaryText};background:${t.colorPrimaryBg}}
      `}</style>
      <div className="toolbar">
        <div>
          <strong style={{ fontSize: t.fontSizeLG }}>Department-Wise Production Report</strong>
          <div style={{ color: t.colorTextSecondary }}>{scope}</div>
        </div>
        <Space wrap>
          {actions.map(({ mode, label, icon }) => <Button key={mode} icon={icon} loading={exporting === mode}
            disabled={busy || !model.rows || !!exporting} onClick={() => runExport(mode)}>{label}</Button>)}
        </Space>
      </div>
      <div className="toolbar">
        <div className="modes" role="group" aria-label="Item visibility">
          {visibilityOptions.map(option => <button type="button" key={option} aria-pressed={visibility === option}
            onClick={() => setVisibility(option)}>{option}</button>)}
        </div>
        <Space wrap>
          <Button disabled={!departments.some(d => collapsed.has(d.id))} onClick={() => setCollapsed(new Set())}>Expand All</Button>
          <Button disabled={!departments.some(d => !collapsed.has(d.id))} onClick={() => setCollapsed(new Set(departments.map(d => d.id)))}>Collapse All</Button>
        </Space>
      </div>
      {!model.rows ? <Empty description={visibility === 'Production Activity'
        ? 'No recorded production activity. Select All Configured Items to see the item list.'
        : 'No items match this view.'} /> : (
        <>
          <div className="summary">
            {[
              { label: 'Actual output', column: 3, suffix: '' },
              { label: 'Achievement', column: 5, suffix: '%' },
              { label: 'Actual weight', column: 4, suffix: ' KG' },
              { label: 'Scrap', column: 9, suffix: ' KG' },
            ].map(({ label, column, suffix }) => (
              <div key={label}>
                <small>{label}</small>
                {grand.map(({ cells }) => {
                  const value = cells[column];
                  return <strong key={String(cells[1])}>
                    {column !== 3 && grand.length > 1 && <small>{cells[1]} · </small>}
                    {displayCell(value)}{value != null && (suffix || ' ' + cells[1])}
                  </strong>;
                })}
              </div>
            ))}
          </div>
          {model.missing > 0 && <div role="status" style={{ color: t.colorTextSecondary }}>
            Missing unit weights on {model.missing} {model.missing === 1 ? 'line' : 'lines'}. Affected weights and totals show —.
          </div>}
          <div className="grid" tabIndex={0} role="region" aria-label="Department details and totals">
            <table aria-label="Production by department and unit">
              <thead><tr>{headers.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
              {departments.map(dept => (
                <tbody key={dept.id}>
                  <tr className="heading"><th scope="rowgroup" colSpan={headers.length}>
                    <button type="button" className="group" aria-expanded={!collapsed.has(dept.id)} onClick={() => toggle(dept.id)}>
                      <span className="arrow" aria-hidden>↖↘</span>
                      <strong>{dept.name}</strong><small>{dept.context} · {dept.lines.length} {dept.lines.length === 1 ? 'line' : 'lines'}</small>
                    </button>
                  </th></tr>
                  {!collapsed.has(dept.id) && dept.lines.map((line, i) => <MetricRow key={i} line={line} />)}
                  {dept.subtotals.map(line => <MetricRow key={String(line.cells[1])} line={line} />)}
                </tbody>
              ))}
              <tfoot>{grand.map(line => <MetricRow key={String(line.cells[1])} line={line} />)}</tfoot>
            </table>
          </div>
          <span style={{ color: t.colorTextSecondary, fontSize: t.fontSizeSM }}>
            Exports include all {model.rows} matching {model.rows === 1 ? 'line' : 'lines'}, including collapsed departments.
          </span>
        </>
      )}
    </section>
  );
}
