import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Form, Table, Tag, Typography, Upload, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { DownloadOutlined, FileExcelOutlined } from '@ant-design/icons';
import { EngineeringSheetModal } from '../../../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetFrame } from '../../../../components/procurement/ProcurementSheet';
import { SheetCancelButton } from '../../../../components/procurement/SheetCloseGuard';
import PillSwitch from '../reorder/PillSwitch';
import { errorText, formatQty } from '../reorder/reorderData';
import { LEAD_TIME_LABEL, suggestedOrderQty } from './stockLevelModel';
import { previewStockLevels, saveStockLevels, type StockLevelPreview, type StockLevelPreviewRow } from './stockLevelExcel';

const { Text } = Typography;

type Status = StockLevelPreviewRow['status'];

const RESULT: Record<Status, { label: string; color: string }> = {
  READY: { label: 'Ready', color: 'success' },
  INVALID: { label: 'Needs attention', color: 'error' },
  UNCHANGED: { label: 'No change', color: 'default' },
};

const attentionReason = (row: StockLevelPreviewRow) =>
  row.errors.filter(reason => reason.trim()).join(' ') || 'Validation failed. Check the submitted values.';

function csvCell(value: string | number) {
  const text = String(value);
  // Keep negative quantities numeric, but prevent spreadsheet formulas in uploaded text.
  const safe = typeof value === 'string' && /^\s*[=+@-]/.test(text) ? "'" + text : text;
  return '"' + safe.replace(/"/g, '""') + '"';
}

function exportAttentionRows(preview: StockLevelPreview) {
  const rows = preview.rows.filter(row => row.status === 'INVALID');
  if (!rows.length) return;
  const header = ['Item Code', 'Item Name', 'Division', 'UOM', 'Minimum Stock', 'Reorder Level',
    'Maximum Stock', LEAD_TIME_LABEL, 'Preferred Supplier Code', 'Attention Reason'];
  const lines = [header.map(csvCell).join(',')];
  for (const row of rows) {
    const { input, next } = row;
    // Preserve blanks that mean "keep saved value" and unreadable text that needs correction.
    const submitted = (value: number | undefined, shown: string | number) =>
      value ?? (typeof shown === 'string' ? shown : '');
    lines.push([
      row.itemCode, row.itemName, row.divisionName, row.uomCode,
      submitted(input.minStock, next.minStock), submitted(input.reorderLevel, next.reorderLevel),
      submitted(input.targetStock, next.targetStock), submitted(input.leadTimeDays, next.leadTimeDays),
      input.preferredSupplierCode ?? '', attentionReason(row),
    ].map(csvCell).join(','));
  }
  const blob = new Blob(['\uFEFF', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = preview.fileName.replace(/\.xlsx$/i, '') + '-attention.csv';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

const show = (value: number | string | null | undefined) =>
  (typeof value === 'number' ? formatQty(value) : value || '—');

type Value = number | string | null | undefined;

/** Old and New side by side under one heading. The new value is bold when it differs. */
const compare = (
  title: string, key: string, width: number, align: 'left' | 'right',
  read: (row: StockLevelPreviewRow) => { from: Value; to: Value },
): ColumnsType<StockLevelPreviewRow>[number] => {
  const figure: React.CSSProperties = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };
  return {
    title, key, align: 'center',
    children: [
      { title: 'Old', key: `${key}-old`, width, align, render: (_, r) => <Text type="secondary" style={figure}>{show(read(r).from)}</Text> },
      {
        title: 'New', key: `${key}-new`, width, align,
        render: (_, r) => {
          const { from, to } = read(r);
          return <Text strong={show(from) !== show(to)} style={figure}>{show(to)}</Text>;
        },
      },
    ],
  };
};

/** Import Stock Levels Excel: choose the file, review every row, then save the valid ones together. */
export default function StockLevelImportSheet({ open, storeId, storeName, availableByCode, onClose, onSaved }: {
  open: boolean;
  /** Set when Store Items shows one store: the levels are then that store's own. */
  storeId?: string;
  storeName?: string;
  /** Available stock of the items in view, by upper-case item code. Order Qty is worked out from it. */
  availableByCode: Map<string, number>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [preview, setPreview] = useState<StockLevelPreview | null>(null);
  const [view, setView] = useState<Status>('READY');
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Only the latest file counts, and none after the sheet closes. */
  const attempt = useRef(0);

  useEffect(() => {
    if (open) return;
    attempt.current += 1;
    setPreview(null);
    setError(undefined);
    setChecking(false);
  }, [open]);

  const counts = useMemo(() => {
    const total: Record<Status, number> = { READY: 0, INVALID: 0, UNCHANGED: 0 };
    preview?.rows.forEach((r) => { total[r.status] += 1; });
    return total;
  }, [preview]);

  const check = async (file: File) => {
    const current = ++attempt.current;
    setChecking(true);
    setError(undefined);
    setPreview(null);
    try {
      const result = await previewStockLevels(file, storeId);
      if (current !== attempt.current) return;
      setPreview(result);
      const has = (status: Status) => result.rows.some((r) => r.status === status);
      setView(has('INVALID') ? 'INVALID' : has('READY') ? 'READY' : 'UNCHANGED');
    } catch (e) {
      if (current === attempt.current) setError(errorText(e, 'The file could not be checked.'));
    } finally {
      if (current === attempt.current) setChecking(false);
    }
  };

  const save = async () => {
    if (!preview) return;
    // The sheet can be closed, and opened again with another file, before the server answers.
    const current = attempt.current;
    setSaving(true);
    setError(undefined);
    try {
      const updated = await saveStockLevels(preview);
      message.success(`${updated.toLocaleString('en-US')} ${updated === 1 ? 'item' : 'items'} updated.`);
      onSaved();
      if (current === attempt.current) onClose();
    } catch (e) {
      const reason = errorText(e, 'The stock levels could not be saved.');
      if (current === attempt.current) setError(reason);
      else message.error(reason);
    } finally {
      setSaving(false);
    }
  };

  const orderQty = (r: StockLevelPreviewRow) => {
    const available = availableByCode.get(r.itemCode.trim().toUpperCase());
    const quantity = (levels: StockLevelPreviewRow['current'] | StockLevelPreviewRow['next']) =>
      (available === undefined || !levels || typeof levels.reorderLevel !== 'number' || typeof levels.targetStock !== 'number'
        ? null : suggestedOrderQty(available, { reorderLevel: levels.reorderLevel, maximumStock: levels.targetStock }));
    return { from: quantity(r.current), to: r.errors.length ? null : quantity(r.next) };
  };

  const columns: ColumnsType<StockLevelPreviewRow> = [
    {
      title: 'Item', key: 'item', width: 260, fixed: 'left',
      render: (_, r) => <div>
        <Text strong>{r.itemCode || 'No Item Code'}</Text>
        <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
          {[r.itemName, r.divisionName].filter(Boolean).join(', ')}
        </div>
      </div>,
    },
    ...(view === 'INVALID' ? [{
      title: 'Attention Reason', key: 'attentionReason', width: 300,
      render: (_: unknown, row: StockLevelPreviewRow) => (
        <div style={{ color: token.colorErrorText, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {attentionReason(row)}
        </div>
      ),
    }] : []),
    { title: 'UOM', dataIndex: 'uomCode', width: 70, render: show },
    compare('Minimum Stock', 'minStock', 90, 'right', (r) => ({ from: r.current?.minStock, to: r.next.minStock })),
    compare('Reorder Level', 'reorderLevel', 90, 'right', (r) => ({ from: r.current?.reorderLevel, to: r.next.reorderLevel })),
    compare('Maximum Stock', 'targetStock', 90, 'right', (r) => ({ from: r.current?.targetStock, to: r.next.targetStock })),
    compare('Order Qty', 'orderQty', 90, 'right', orderQty),
    compare(LEAD_TIME_LABEL, 'leadTimeDays', 80, 'right', (r) => ({ from: r.current?.leadTimeDays, to: r.next.leadTimeDays })),
    compare('Preferred Supplier Code', 'supplier', 110, 'left', (r) => ({ from: r.current?.supplierCode, to: r.next.supplierCode })),
    {
      title: 'Result', key: 'result', width: 150,
      render: (_, r) => <Tag color={RESULT[r.status].color} style={{ margin: 0 }}>{RESULT[r.status].label}</Tag>,
    },
  ];

  const notes = preview ? [
    preview.fileName,
    ...(preview.blankRows ? [`${preview.blankRows.toLocaleString('en-US')} rows without a level, lead time or supplier code were skipped.`] : []),
    ...(preview.absentColumns.length ? [`The file has no ${preview.absentColumns.join(' or ')} column, so those saved values are kept.`] : []),
    ...(counts.INVALID ? ['After correcting the CSV in Excel, save it as .xlsx before importing it again.'] : []),
    ...(counts.INVALID && counts.READY ? ['Rows that need attention will not be saved.'] : []),
  ] : [];

  return <EngineeringSheetModal
    title={<div className="sheet-title" style={{ lineHeight: 1.3 }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', color: token.colorTextSecondary }}>
        STORE DEPARTMENT · STORE ITEMS · IMPORT
      </div>
      <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>
        Import Stock Levels Excel
      </div>
    </div>}
    minimizedTitle="Import Stock Levels" open={open} onCancel={onClose} width={1240} height={760} destroyOnHidden
    footer={[
      <SheetCancelButton key="cancel" />,
      <Button key="save" type="primary" loading={saving} disabled={checking || !counts.READY} onClick={() => void save()}>
        {counts.READY ? `Update ${counts.READY.toLocaleString('en-US')} ${counts.READY === 1 ? 'Item' : 'Items'}` : 'Update Items'}
      </Button>,
    ]}
  >
    <ProcurementSheetFrame form={form}>
      <h3>Excel file</h3>
      <p className="sheet-note">
        {storeName ? `Levels are saved for ${storeName} and the Item Master.` : 'Levels are saved for every store that holds the item.'}
        {' '}A blank cell keeps the saved value. Levels must run from Minimum Stock up to
        Reorder Level and Maximum Stock. Set all three to 0 to turn them off.
        Lead time and supplier belong to the item in every store. Stock balances do not change.
      </p>
      <Upload.Dragger accept=".xlsx" showUploadList={false} disabled={checking || saving}
        beforeUpload={(file) => { void check(file); return Upload.LIST_IGNORE; }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: token.marginSM, padding: token.paddingXS }}>
          <FileExcelOutlined style={{ fontSize: token.fontSizeHeading3, color: token.colorPrimary }} />
          <Text strong>{checking ? 'Checking the file' : preview ? 'Choose another file' : 'Drop the .xlsx file here, or click to choose it'}</Text>
        </div>
      </Upload.Dragger>

      {error && <Alert type="error" showIcon message={error} style={{ marginTop: token.marginLG }} />}

      {preview && <div style={{ marginTop: token.marginLG }}>
        <h3>Preview</h3>
        <p className="sheet-note">{notes.join(' ')}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
          gap: token.marginSM, marginBottom: token.margin }}>
          <PillSwitch<Status> label="Preview rows" value={view} onChange={setView}
            options={(['READY', 'INVALID', 'UNCHANGED'] as Status[]).map((status) => ({
              value: status, label: `${RESULT[status].label}: ${counts[status].toLocaleString('en-US')}`,
            }))} />
          {counts.INVALID > 0 && (
            <Button icon={<DownloadOutlined />} onClick={() => exportAttentionRows(preview)}>
              Export Attention Rows (CSV)
            </Button>
          )}
        </div>
        <Table key={view} size="small" rowKey="key" columns={columns} dataSource={preview.rows.filter((r) => r.status === view)}
          scroll={{ x: view === 'INVALID' ? 1880 : 1580 }} bordered pagination={{ defaultPageSize: 20, showSizeChanger: true, showTotal: (total) => `${total.toLocaleString('en-US')} rows` }}
          locale={{ emptyText: preview.rows.length ? 'No rows in this group.' : 'No row has a level, lead time or supplier code filled in.' }} />
      </div>}
    </ProcurementSheetFrame>
  </EngineeringSheetModal>;
}
