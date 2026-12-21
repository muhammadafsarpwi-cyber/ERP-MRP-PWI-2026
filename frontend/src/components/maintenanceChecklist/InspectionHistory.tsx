import React, { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, DatePicker, Descriptions, Drawer, Empty, Select, Space, Table, Tag, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AlertOutlined, CheckCircleOutlined, EditOutlined, FileExcelOutlined, FilePdfOutlined, FilterOutlined, LockOutlined,
  PrinterOutlined, SafetyCertificateOutlined, ScheduleOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { exportSheets, type Cell, type Mode, type Sheet } from '../maintenanceDashboard/report';
import {
  checklistApi, errorMessage, FREQUENCIES, FREQUENCY_LABEL, ITEM_LABEL, machineLabel, OVERALL_LABEL, shiftLabel, showDate,
  stampPKT, todayPKT, type ChecklistLog, type ChecklistMachine, type ChecklistSummary, type Frequency, type LogFilters, type OverallStatus,
} from './api';
import { InlineLoading, ItemGlyph, Kpi, OverallTag } from './shared';

const DATE_FORMAT = 'DD/MM/YYYY';
const PAGE_SIZE = 25;
const EXPORT_PAGE = 500;
const EXPORT_CAP = 5000;
const fmt = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d });

export function InspectionHistory({ machines, divisionId, onDivisionChange, divisionOptions, locked, refreshKey, onOpenInEntry }: {
  machines: ChecklistMachine[];
  divisionId?: string;
  onDivisionChange: (id?: string) => void;
  divisionOptions: Array<{ value: string; label: string }>;
  locked: boolean;
  refreshKey: number;
  onOpenInEntry: (log: ChecklistLog) => void;
}) {
  const { token: t } = theme.useToken();
  const { message } = App.useApp();
  const monthStart = dayjs(todayPKT()).startOf('month').format('YYYY-MM-DD');
  const [draft, setDraft] = useState<LogFilters>({ divisionId, dateFrom: monthStart, dateTo: todayPKT() });
  const [applied, setApplied] = useState<LogFilters>(draft);
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<ChecklistLog[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<ChecklistSummary>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [exporting, setExporting] = useState<Mode>();
  const [detail, setDetail] = useState<ChecklistLog>();
  const [detailLoading, setDetailLoading] = useState(false);

  // Every filter, the division included, applies only with Apply Filters.
  const filters = applied;
  const filterKey = JSON.stringify(filters);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setFailed(false);
    Promise.all([checklistApi.logs(filters, page, PAGE_SIZE), checklistApi.summary(filters)])
      .then(([list, kpis]) => {
        if (!current) return;
        setRows(list?.data ?? []);
        setTotal(list?.total ?? 0);
        setSummary(kpis);
      })
      .catch(() => { if (current) { setFailed(true); setSummary(undefined); } })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, page, refreshKey]);

  const machineOptions = machines.filter(m => !draft.divisionId || m.divisionId === draft.divisionId)
    .map(m => ({ value: m.id, label: machineLabel(m) }));
  const invalidRange = Boolean(draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo);

  const openDetail = useCallback(async (log: ChecklistLog) => {
    setDetail(log);
    setDetailLoading(true);
    try {
      setDetail(await checklistApi.log(log.machineId, log.id));
    } catch (e) {
      message.error(errorMessage(e, 'Unable to load the inspection.'));
    } finally {
      setDetailLoading(false);
    }
  }, [message]);

  const caption = () => {
    const division = divisionOptions.find(d => d.value === applied.divisionId)?.label ?? 'All Divisions';
    return `${division} · ${showDate(applied.dateFrom)} to ${showDate(applied.dateTo)} · ${stampPKT()}`;
  };

  async function exportHistory(mode: Mode) {
    setExporting(mode);
    try {
      const all: ChecklistLog[] = [];
      for (let p = 1; all.length < EXPORT_CAP; p++) {
        const res = await checklistApi.logs(filters, p, EXPORT_PAGE);
        all.push(...(res?.data ?? []));
        if ((res?.data ?? []).length < EXPORT_PAGE) break;
      }
      const body: Cell[][] = all.map(l => [showDate(l.inspectionDate), l.machine?.machineCode || '—', l.machine?.name || '—', l.machine?.division?.name || '—',
        FREQUENCY_LABEL[l.frequency], shiftLabel(l.shift), l.inspectedByName, OVERALL_LABEL[l.overallStatus], l.okCount, l.attentionCount, l.failCount,
        l.jobCardId ? 'Linked' : '—', l.remarks || '—']);
      const sum = (i: number) => body.reduce((a, r) => a + (typeof r[i] === 'number' ? (r[i] as number) : 0), 0);
      const sheets: Sheet[] = [];
      if (summary) {
        sheets.push({ name: 'Compliance Summary', columns: ['Measure', 'Value'], totals: [], rows: [
          ['Machines Checked Today', `${summary.machinesCheckedToday} of ${summary.machinesWithDailyChecklist}`],
          ['Daily Compliance %', summary.compliance == null ? '—' : Math.round(summary.compliance * 100) / 100],
          ['Daily Checks Done / Expected', `${summary.dailyDone} / ${summary.dailyExpected}`],
          ['Inspections', summary.runs], ['Pass', summary.passRuns], ['Attention', summary.attentionRuns], ['Fail', summary.failRuns],
          ['Attention Points', summary.attentionPoints], ['Failed Points', summary.failedPoints],
        ] });
      }
      sheets.push({
        name: 'Inspection History',
        columns: ['Date', 'Machine Code', 'Machine', 'Division', 'Frequency', 'Shift', 'Inspected By', 'Result', 'OK', 'Attention', 'Fail', 'Job Card', 'Remarks'],
        rows: body,
        totals: [['Total', `${fmt(body.length)} inspections`, '', '', '', '', '', '', sum(8), sum(9), sum(10), '', '']],
      });
      await exportSheets(mode, sheets, caption(), 'Machine Inspection History', 'Machine-Inspection-History');
      if (all.length >= EXPORT_CAP) message.warning(`Only the first ${fmt(EXPORT_CAP)} inspections were exported. Narrow the filters for the rest.`);
    } catch {
      message.error('Unable to prepare the export. Please try again.');
    } finally {
      setExporting(undefined);
    }
  }

  async function printInspection(log: ChecklistLog) {
    const items = log.items ?? [];
    await exportSheets('print', [{
      name: `${machineLabel(log.machine)} · ${showDate(log.inspectionDate)} · ${FREQUENCY_LABEL[log.frequency]} · ${shiftLabel(log.shift)}`,
      columns: ['#', 'Checkpoint', 'Method / Standard', 'Critical', 'Result', 'Reading / Note'],
      rows: items.map((i, n) => [n + 1, i.checkPointTitle, i.inspectionMethodOrStandard || '—', i.isCritical ? 'Yes' : 'No', ITEM_LABEL[i.status], i.readingOrNote || '—']),
      totals: [['Total', `OK ${log.okCount} · Attention ${log.attentionCount} · Fail ${log.failCount}`, '', '', OVERALL_LABEL[log.overallStatus], log.remarks || '']],
    }], `Inspected by ${log.inspectedByName} · ${stampPKT()}`, 'Machine Inspection', 'Machine-Inspection');
  }

  const columns: ColumnsType<ChecklistLog> = [
    { title: 'Date', dataIndex: 'inspectionDate', width: 110, render: v => <strong>{showDate(v)}</strong> },
    { title: 'Machine', key: 'machine', width: 220, render: (_, r) => (
      <div style={{ minWidth: 0 }}><strong>{r.machine?.machineCode || '—'}</strong><small>{r.machine?.name}</small></div>
    ) },
    { title: 'Division', key: 'division', width: 170, ellipsis: true, render: (_, r) => r.machine?.division?.name || '—' },
    { title: 'Frequency', dataIndex: 'frequency', width: 110, render: (v: Frequency) => FREQUENCY_LABEL[v] },
    { title: 'Shift', dataIndex: 'shift', width: 100, render: v => shiftLabel(v) },
    { title: 'Inspected By', dataIndex: 'inspectedByName', width: 170, ellipsis: true },
    { title: 'Result', dataIndex: 'overallStatus', width: 110, render: (v: OverallStatus) => <OverallTag status={v} /> },
    { title: 'OK / Attention / Fail', key: 'counts', width: 170, align: 'right', render: (_, r) => (
      <span><span style={{ color: t.colorSuccess, fontWeight: 600 }}>{r.okCount}</span> · <span style={{ color: r.attentionCount ? t.colorWarning : undefined, fontWeight: 600 }}>{r.attentionCount}</span> · <span style={{ color: r.failCount ? t.colorError : undefined, fontWeight: 600 }}>{r.failCount}</span></span>
    ) },
    { title: 'Job Card', dataIndex: 'jobCardId', width: 100, render: (v: string | null, r) => v ? <Tag color="processing" style={{ margin: 0 }}>Linked</Tag> : r.failCount ? <Tag color="error" style={{ margin: 0 }}>Needed</Tag> : '—' },
  ];

  const s = summary;
  // KPI notes while figures load or after a failed load; never a permanent "Loading".
  const pending = loading ? 'Updating…' : 'Unavailable — use Apply Filters to retry';
  return (
    <div style={{ display: 'grid', gap: 24 }}>
      <section className="mc-surface mc-pad" aria-label="History filters" style={{ display: 'grid', gap: 16 }}>
        <div className="mc-fields">
          <label>
            <span className="mc-label">Division{locked && <> · <LockOutlined /> Single-Division Lock</>}</span>
            <Select aria-label="Division" value={draft.divisionId} disabled={locked} allowClear={!locked} placeholder="All divisions"
              options={divisionOptions} onChange={v => setDraft(d => ({ ...d, divisionId: v, machineId: undefined }))} />
          </label>
          <label>
            <span className="mc-label">Machine</span>
            <Select aria-label="Machine" allowClear showSearch optionFilterProp="label" placeholder="All machines" value={draft.machineId}
              options={machineOptions} onChange={v => setDraft(d => ({ ...d, machineId: v }))} />
          </label>
          <label>
            <span className="mc-label">From</span>
            <DatePicker aria-label="From" format={DATE_FORMAT} value={draft.dateFrom ? dayjs(draft.dateFrom) : null} status={invalidRange ? 'error' : undefined}
              onChange={d => setDraft(f => ({ ...f, dateFrom: d ? d.format('YYYY-MM-DD') : undefined }))} />
          </label>
          <label>
            <span className="mc-label">To</span>
            <DatePicker aria-label="To" format={DATE_FORMAT} value={draft.dateTo ? dayjs(draft.dateTo) : null} status={invalidRange ? 'error' : undefined}
              disabledDate={d => d.format('YYYY-MM-DD') > todayPKT()}
              onChange={d => setDraft(f => ({ ...f, dateTo: d ? d.format('YYYY-MM-DD') : undefined }))} />
          </label>
          <label>
            <span className="mc-label">Frequency</span>
            <Select aria-label="Frequency" allowClear placeholder="All frequencies" value={draft.frequency}
              options={FREQUENCIES.map(f => ({ value: f, label: FREQUENCY_LABEL[f] }))} onChange={v => setDraft(d => ({ ...d, frequency: v }))} />
          </label>
          <label>
            <span className="mc-label">Result</span>
            <Select aria-label="Result" allowClear placeholder="All results" value={draft.overallStatus}
              options={(['PASS', 'ATTENTION', 'FAIL'] as OverallStatus[]).map(v => ({ value: v, label: OVERALL_LABEL[v] }))}
              onChange={v => setDraft(d => ({ ...d, overallStatus: v }))} />
          </label>
          <Button type="primary" icon={<FilterOutlined />} disabled={invalidRange} loading={loading}
            onClick={() => { setPage(1); setApplied({ ...draft }); if (draft.divisionId !== divisionId) onDivisionChange(draft.divisionId); }}>Apply Filters</Button>
        </div>
        <div className="mc-between">
          <small>{showDate(applied.dateFrom)} – {showDate(applied.dateTo)}{invalidRange && ' · From must be on or before To'}</small>
          <Space wrap>
            <Button icon={<FileExcelOutlined />} disabled={loading || failed || Boolean(exporting)} loading={exporting === 'excel'} onClick={() => exportHistory('excel')}>Export Excel</Button>
            <Button icon={<FilePdfOutlined />} disabled={loading || failed || Boolean(exporting)} loading={exporting === 'pdf'} onClick={() => exportHistory('pdf')}>Export PDF</Button>
            <Button icon={<PrinterOutlined />} disabled={loading || failed || Boolean(exporting)} loading={exporting === 'print'} onClick={() => exportHistory('print')}>Print View</Button>
          </Space>
        </div>
      </section>

      <section className="mc-kpis" aria-label="Compliance figures">
        <Kpi icon={<CheckCircleOutlined />} label="Machines Checked Today" tone={t.colorPrimary}
          value={s ? fmt(s.machinesCheckedToday) : '—'}
          note={s ? `of ${fmt(s.machinesWithDailyChecklist)} machines with a daily checklist` : pending} />
        <Kpi icon={<SafetyCertificateOutlined />} label="Compliance %"
          tone={s?.compliance == null ? t.colorTextQuaternary : s.compliance >= 90 ? t.colorSuccess : s.compliance >= 70 ? t.colorWarning : t.colorError}
          value={s?.compliance == null ? '—' : `${fmt(s.compliance, 1)}%`}
          note={s ? `${fmt(s.dailyDone)} of ${fmt(s.dailyExpected)} daily checks done in the period` : pending} />
        <Kpi icon={<AlertOutlined />} label="Flagged / Failed Points" tone={s?.failedPoints ? t.colorError : s?.attentionPoints ? t.colorWarning : t.colorSuccess}
          value={s ? `${fmt(s.attentionPoints)} / ${fmt(s.failedPoints)}` : '—'}
          note="Attention / Fail checkpoints in the period" />
        <Kpi icon={<ScheduleOutlined />} label="Inspections" tone={t.cyan6}
          value={s ? fmt(s.runs) : '—'}
          note={s ? `Pass ${fmt(s.passRuns)} · Attention ${fmt(s.attentionRuns)} · Fail ${fmt(s.failRuns)}` : pending} />
      </section>

      <section className="mc-surface" aria-label="Inspection history">
        <header className="mc-sheet-head">
          <ScheduleOutlined />
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2>Inspection History & Compliance</h2>
            <small>{loading ? 'Updating…' : `${fmt(total)} inspection${total === 1 ? '' : 's'} · select a row for its checkpoints`}</small>
          </div>
        </header>
        <div className="mc-pad">
          {failed ? <Alert type="error" showIcon message="Unable to load inspection history. Use Apply Filters to retry." />
            : loading && !rows.length ? <InlineLoading text="Loading inspections…" /> : (
            // Refreshing keeps the rows visible and dimmed instead of a spinner centered on the wide scroll area.
            <Table<ChecklistLog> className="mc-table" rowKey="id" size="middle" columns={columns} dataSource={rows}
              style={{ opacity: loading ? 0.55 : 1, transition: 'opacity 0.2s' }} aria-busy={loading}
              scroll={{ x: 1260 }} locale={{ emptyText: <Empty description="No inspections for these filters." /> }}
              rowClassName={r => (r.overallStatus === 'FAIL' ? 'is-fail' : '')}
              onRow={r => ({ onClick: () => openDetail(r), onKeyDown: e => { if (e.key === 'Enter') void openDetail(r); }, tabIndex: 0, style: { cursor: 'pointer' } })}
              pagination={{ current: page, pageSize: PAGE_SIZE, total, showSizeChanger: false, onChange: setPage, size: 'small',
                showTotal: n => `${fmt(n)} inspections` }} />
          )}
        </div>
      </section>

      <Drawer open={Boolean(detail)} onClose={() => setDetail(undefined)} width={640} destroyOnHidden
        title={detail ? `${machineLabel(detail.machine)} · ${showDate(detail.inspectionDate)}` : 'Inspection'}
        extra={detail && (
          <Space>
            <Button icon={<EditOutlined />} onClick={() => { onOpenInEntry(detail); setDetail(undefined); }}>Open in Entry</Button>
            <Button icon={<PrinterOutlined />} disabled={detailLoading || !detail.items} onClick={() => printInspection(detail)}>Print View</Button>
          </Space>
        )}>
        {detail && (
          <div style={{ display: 'grid', gap: 20, fontVariantNumeric: 'tabular-nums' }}>
            <Descriptions size="small" column={2} bordered items={[
              { key: 'r', label: 'Result', children: <OverallTag status={detail.overallStatus} /> },
              { key: 'f', label: 'Frequency', children: `${FREQUENCY_LABEL[detail.frequency]} · ${shiftLabel(detail.shift)}` },
              { key: 'b', label: 'Inspected By', children: detail.inspectedByName },
              { key: 'c', label: 'OK / Attention / Fail', children: `${detail.okCount} / ${detail.attentionCount} / ${detail.failCount}` },
              { key: 'j', label: 'Job Card', children: detail.jobCardId ? 'Linked' : detail.failCount ? 'Not raised yet' : '—' },
              { key: 's', label: 'Saved', children: detail.updatedAt ? stampPKT(new Date(detail.updatedAt)) : '—' },
              ...(detail.remarks ? [{ key: 'm', label: 'Remarks', span: 2, children: detail.remarks }] : []),
            ]} />
            <Table rowKey="id" size="small" loading={detailLoading} pagination={false} dataSource={detail.items ?? []}
              columns={[
                { title: '#', key: 'n', width: 44, render: (_: unknown, __: unknown, i: number) => i + 1 },
                { title: 'Checkpoint', key: 'title', render: (_: unknown, i: any) => (
                  <div><strong>{i.checkPointTitle}</strong>{i.isCritical && <Tag color="error" style={{ marginInlineStart: 6 }}>Critical</Tag>}
                    {i.inspectionMethodOrStandard && <small>{i.inspectionMethodOrStandard}</small>}</div>
                ) },
                { title: 'Result', dataIndex: 'status', width: 70, align: 'center', render: (v: any) => <ItemGlyph status={v} /> },
                { title: 'Reading / Note', dataIndex: 'readingOrNote', width: 180, render: (v: string | null) => v || '—' },
              ]} />
          </div>
        )}
      </Drawer>
    </div>
  );
}
