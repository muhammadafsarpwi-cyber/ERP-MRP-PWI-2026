import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Card, DatePicker, Input, Select, Table, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  FileExcelOutlined, FilePdfOutlined, FilterOutlined, PlusOutlined, PrinterOutlined, ScissorOutlined, SearchOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { ERPTable, PageHeader, TableActions } from '../../../components/shared';
import { nameCode } from '../../../components/sales/SheetGuide';
import { usePermission } from '../../../hooks/usePermission';
import apiService from '../../../services/api';
import { matchesTabRefresh, tabSessionCache, TAB_REFRESH_EVENT, triggerTabRefresh } from '../../../services/tabSessionCache';
import { formatApiError } from '../../../utils/apiError';
import { formatNumber } from '../../../utils/numberFormat';
import { exportSalesAnalyticsExcel, exportSalesAnalyticsPdf, printSalesAnalyticsReport } from '../../sales/salesAnalyticsExport';
import { CutFigures } from './CutFigures';
import CuttingPackingSheet from './CuttingPackingSheet';
import {
  cuttingReport, CUTTING_URL, fetchAllCuts, fetchCuts, fetchCuttingFormData, showDate, showRef,
  type CuttingEntry, type CuttingFilters, type CuttingFormData, type CuttingTotals, type NamedRef,
} from './cutData';
import './cutting.css';

const TAB_ID = '/production/cutting-packing';
const ENTRY_PERMISSION = 'manufacturing.production.entries';
const EXPORTS = { excel: exportSalesAnalyticsExcel, pdf: exportSalesAnalyticsPdf, print: printSalesAnalyticsReport };
type ExportKind = keyof typeof EXPORTS;

/** Today in Pakistan, whatever the computer's time zone. */
const todayPkt = () => dayjs(new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Karachi' }));
const day = (d: dayjs.Dayjs) => d.format('YYYY-MM-DD');
const periods = () => {
  const today = todayPkt();
  return [
    { label: 'Today', dateFrom: day(today), dateTo: day(today) },
    { label: 'Last 7 days', dateFrom: day(today.subtract(6, 'day')), dateTo: day(today) },
    { label: 'This month', dateFrom: day(today.startOf('month')), dateTo: day(today) },
    { label: 'Last month', dateFrom: day(today.subtract(1, 'month').startOf('month')), dateTo: day(today.subtract(1, 'month').endOf('month')) },
  ];
};
const defaultFilters = (): CuttingFilters => {
  const { dateFrom, dateTo } = periods()[2];
  return { dateFrom, dateTo };
};
const options = (list?: NamedRef[]) => list?.map((x) => ({ value: x.id, label: nameCode(x.name, x.code) }));

const CuttingPacking: React.FC = () => {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const { can } = usePermission();
  const [applied, setApplied] = useState<CuttingFilters>(() => tabSessionCache.get<CuttingFilters>(TAB_ID) ?? defaultFilters());
  const [draft, setDraft] = useState<CuttingFilters>(applied);
  const [page, setPage] = useState({ current: 1, pageSize: 20 });
  const [rows, setRows] = useState<CuttingEntry[]>([]);
  const [totals, setTotals] = useState<CuttingTotals>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lookups, setLookups] = useState<CuttingFormData>();
  const [version, setVersion] = useState(0);
  const [exporting, setExporting] = useState<ExportKind>();
  const [sheet, setSheet] = useState<{ entry?: CuttingEntry }>();

  const reload = useCallback(() => setVersion((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    fetchCuts(applied, page.current, page.pageSize, controller.signal)
      .then((result) => {
        setRows(result.data);
        setTotals(result.summary);
        setError('');
        // Deleting the last row of the last page leaves it empty.
        if (!result.data.length && result.total && page.current > 1) setPage((p) => ({ ...p, current: 1 }));
      })
      .catch((err) => { if (!controller.signal.aborted) setError(formatApiError(err, 'The register could not be loaded.')); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [applied, page, version]);

  // Names for the filter lists. The register works without them.
  useEffect(() => {
    const controller = new AbortController();
    fetchCuttingFormData(controller.signal).then(setLookups).catch(() => undefined);
    return () => controller.abort();
  }, [version]);

  useEffect(() => {
    const onRefresh = (e: Event) => { if (matchesTabRefresh(e, TAB_ID)) reload(); };
    window.addEventListener(TAB_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(TAB_REFRESH_EVENT, onRefresh);
  }, [reload]);

  const apply = (next: CuttingFilters) => {
    const clean = { ...next, search: next.search?.trim() || undefined };
    setDraft(clean);
    setApplied(clean);
    setPage((p) => ({ ...p, current: 1 }));
    tabSessionCache.set(TAB_ID, clean);
  };
  const edit = (change: Partial<CuttingFilters>) => setDraft((d) => ({ ...d, ...change }));
  const pending = JSON.stringify({ ...draft, search: draft.search?.trim() || undefined }) !== JSON.stringify(applied);

  /** Cuts change the daily entries too, so an open Daily Production tab reloads. */
  const changed = () => {
    reload();
    triggerTabRefresh('/production/entries');
  };

  const runExport = useCallback(async (kind: ExportKind) => {
    setExporting(kind);
    try {
      const all = await fetchAllCuts(applied);
      const name = (list: NamedRef[] | undefined, id?: string) => list?.find((x) => x.id === id)?.name;
      const notes = [
        applied.shiftId && `Shift: ${name(lookups?.shifts, applied.shiftId) ?? 'Selected'}`,
        applied.inputItemId && `Input coil: ${name(lookups?.coils, applied.inputItemId) ?? 'Selected'}`,
        applied.outputItemId && `Cut-length item: ${name(lookups?.cutItems, applied.outputItemId) ?? 'Selected'}`,
        applied.search && `Search: ${applied.search}`,
      ].filter((n): n is string => !!n);
      if (!EXPORTS[kind](cuttingReport(all, applied, notes))) message.info('There are no entries to export for these filters.');
    } catch (err) {
      message.error(formatApiError(err, 'The report could not be prepared.'));
    } finally {
      setExporting(undefined);
    }
  }, [applied, lookups, message]);

  const canCreate = can(`${ENTRY_PERMISSION}.create`);
  const canUpdate = can(`${ENTRY_PERMISSION}.update`);
  const canDelete = can(`${ENTRY_PERMISSION}.delete`);
  const canExport = can(`${ENTRY_PERMISSION}.export`);
  const canPrint = can(`${ENTRY_PERMISSION}.print`);

  const actions = useMemo(() => <>
    {canExport && <Button icon={<FileExcelOutlined />} loading={exporting === 'excel'} disabled={!!exporting} onClick={() => runExport('excel')}>Export Excel</Button>}
    {canExport && <Button icon={<FilePdfOutlined />} loading={exporting === 'pdf'} disabled={!!exporting} onClick={() => runExport('pdf')}>Export PDF</Button>}
    {canPrint && <Button icon={<PrinterOutlined />} loading={exporting === 'print'} disabled={!!exporting} onClick={() => runExport('print')}>Print View</Button>}
    {canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={() => setSheet({})}>New cutting entry</Button>}
  </>, [canCreate, canExport, canPrint, exporting, runExport]);

  const number = (title: string, key: 'inputMetres' | 'cutLengthMm' | 'outputPcs' | 'netMetres' | 'netWeightKg' | 'scrapMetres', width: number) => ({
    title, dataIndex: key, key, width, align: 'right' as const,
    render: (value: number) => <span style={{
      fontVariantNumeric: 'tabular-nums', fontWeight: key === 'outputPcs' ? 700 : 400,
      color: key === 'scrapMetres' && value > 0 ? token.colorWarningText : undefined,
    }}>{formatNumber(value)}</span>,
  });
  const twoLines = (main: React.ReactNode, sub: React.ReactNode) => <div style={{ lineHeight: 1.4 }}>
    <div style={{ fontWeight: 600 }}>{main}</div>
    <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{sub}</div>
  </div>;

  const columns: ColumnsType<CuttingEntry> = [
    { title: 'Date', dataIndex: 'entryDate', key: 'entryDate', width: 130, render: (value: string, r) => twoLines(showDate(value), r.entryNumber) },
    { title: 'Shift', key: 'shift', width: 170, render: (_, r) => twoLines(r.shift?.name ?? '—', `${r.stationNo} · ${r.operatorName}`) },
    { title: 'Input Coil', key: 'inputItem', width: 210, render: (_, r) => showRef(r.inputItem) },
    number('Input Roll (M)', 'inputMetres', 130),
    {
      title: 'Cut-Length Item', key: 'outputItem', width: 230,
      render: (_, r) => (r.dailyEntryNumber ? twoLines(showRef(r.outputItem), `Daily entry ${r.dailyEntryNumber}`) : showRef(r.outputItem)),
    },
    number('Cut Size (mm)', 'cutLengthMm', 120),
    number('Output (PCS)', 'outputPcs', 125),
    number('Equivalent (M)', 'netMetres', 130),
    number('Weight (KG)', 'netWeightKg', 115),
    number('Scrap (M)', 'scrapMetres', 105),
  ];
  if (canUpdate || canDelete) {
    columns.push({
      title: 'Actions', key: 'actions', width: 100, fixed: 'right',
      render: (_, r) => <TableActions
        onEdit={canUpdate ? () => setSheet({ entry: r }) : undefined}
        onDelete={canDelete ? async () => { await apiService.delete(`${CUTTING_URL}/${r.id}`); } : undefined}
        onDeleteSuccess={changed}
        deleteItemType="Cutting Entry"
        deleteItemCode={r.entryNumber}
        deleteItemName={r.outputItem?.name}
        deleteRecordType="Entry No"
        deleteConfirmTitle={`Delete ${r.entryNumber}?`}
        deleteConfirmDescription={`${formatNumber(r.inputMetres)} M returns to the coil and ${formatNumber(r.outputPcs)} PCS leave the store. The Daily Production Entry is updated too.`}
      />,
    });
  }

  const totalCell = (index: number, value?: number) => <Table.Summary.Cell index={index} align="right">
    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{value === undefined ? '' : formatNumber(value)}</strong>
  </Table.Summary.Cell>;

  const variables = {
    '--cut-border': token.colorBorder, '--cut-track': token.colorFillAlter, '--cut-paper': token.colorBgContainer,
    '--cut-text': token.colorText, '--cut-net': token.colorPrimary, '--cut-solid': token.colorTextLightSolid,
    '--cut-shadow': token.boxShadowSecondary, '--cut-hover-bg': token.colorPrimaryBg,
    '--cut-hover-border': token.colorPrimaryHover, '--cut-hover-text': token.colorPrimaryText,
  } as React.CSSProperties;
  const filterSelect = (label: string, key: 'shiftId' | 'inputItemId' | 'outputItemId', list?: NamedRef[]) => <Select
    allowClear showSearch optionFilterProp="label" aria-label={label} placeholder={label}
    value={draft[key]} options={options(list)} onChange={(value?: string) => edit({ [key]: value })} />;

  return <div className="cut-page" style={variables}>
    <PageHeader icon={<ScissorOutlined />} title="CCD Cutting & Packing"
      subtitle="Control Cable coils cut to length, in and out of the same Finished Goods store" extra={actions} />

    <Card>
      <CutFigures items={[
        { label: 'Input Roll', value: totals?.inputMetres, unit: 'M' },
        { label: 'Output', value: totals?.outputPcs, unit: 'PCS' },
        { label: 'Equivalent', value: totals?.netMetres, unit: 'M' },
        { label: 'Weight', value: totals?.netWeightKg, unit: 'KG' },
        {
          label: 'Scrap', value: totals?.scrapMetres, unit: 'M', tone: totals?.scrapMetres ? 'warning' : undefined,
          note: totals?.inputMetres ? `${formatNumber((totals.scrapMetres / totals.inputMetres) * 100)}% of input roll` : undefined,
        },
      ]} />
    </Card>

    <Card>
      <div className="cut-filters">
        <div role="group" aria-label="Period" className="cut-pills">
          {periods().map(({ label, ...range }) => <button key={label} type="button"
            aria-pressed={draft.dateFrom === range.dateFrom && draft.dateTo === range.dateTo} onClick={() => edit(range)}>{label}</button>)}
        </div>
        <DatePicker.RangePicker format="DD/MM/YYYY" allowClear={false} aria-label="Date range"
          value={[dayjs(draft.dateFrom), dayjs(draft.dateTo)]}
          onChange={(range) => { if (range?.[0] && range[1]) edit({ dateFrom: day(range[0]), dateTo: day(range[1]) }); }} />
        {filterSelect('Shift', 'shiftId', lookups?.shifts)}
        {filterSelect('Input coil', 'inputItemId', lookups?.coils)}
        {filterSelect('Cut-length item', 'outputItemId', lookups?.cutItems)}
        <Input allowClear prefix={<SearchOutlined />} maxLength={100} aria-label="Search" placeholder="Entry no, operator or item"
          value={draft.search} onChange={(e) => edit({ search: e.target.value })} onPressEnter={() => apply(draft)} />
        <Button type="primary" icon={<FilterOutlined />} disabled={!pending} onClick={() => apply(draft)}>Apply Filters</Button>
        <Button onClick={() => apply(defaultFilters())}>Reset</Button>
      </div>
    </Card>

    {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={reload}>Try again</Button>} />}

    <ERPTable<CuttingEntry>
      rowKey="id"
      columns={columns}
      dataSource={rows}
      loading={loading}
      emptyTitle="No cutting entries"
      emptyDescription="Nothing was cut in this period. Change the filters or add a new cutting entry."
      pagination={{
        ...page, total: totals?.entries ?? 0,
        onChange: (current, pageSize) => setPage((p) => ({ current: pageSize === p.pageSize ? current : 1, pageSize })),
      }}
      summary={() => (rows.length && totals ? <Table.Summary.Row style={{ background: token.colorFillAlter }}>
        <Table.Summary.Cell index={0} colSpan={3}><strong>Total ({formatNumber(totals.entries)} {totals.entries === 1 ? 'entry' : 'entries'})</strong></Table.Summary.Cell>
        {totalCell(3, totals.inputMetres)}
        <Table.Summary.Cell index={4} colSpan={2} />
        {totalCell(6, totals.outputPcs)}
        {totalCell(7, totals.netMetres)}
        {totalCell(8, totals.netWeightKg)}
        {totalCell(9, totals.scrapMetres)}
        {(canUpdate || canDelete) && <Table.Summary.Cell index={10} />}
      </Table.Summary.Row> : null)}
    />

    {sheet && <CuttingPackingSheet key={sheet.entry?.id ?? 'new'} entry={sheet.entry} onClose={() => setSheet(undefined)}
      onSaved={() => { setSheet(undefined); changed(); }} />}
  </div>;
};

export default CuttingPacking;
