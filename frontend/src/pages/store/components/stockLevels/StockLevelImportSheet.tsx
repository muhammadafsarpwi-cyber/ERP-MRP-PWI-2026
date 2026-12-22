import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Form, Table, Tag, Typography, Upload, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { FileExcelOutlined } from '@ant-design/icons';
import { EngineeringSheetModal } from '../../../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetFrame } from '../../../../components/procurement/ProcurementSheet';
import { SheetCancelButton } from '../../../../components/procurement/SheetCloseGuard';
import PillSwitch from '../reorder/PillSwitch';
import { errorText, formatQty } from '../reorder/reorderData';
import { previewStockLevels, saveStockLevels, type StockLevelPreview, type StockLevelPreviewRow } from './stockLevelExcel';

const { Text } = Typography;

type Status = StockLevelPreviewRow['status'];

const RESULT: Record<Status, { label: string; color: string }> = {
  READY: { label: 'Ready', color: 'success' },
  INVALID: { label: 'Needs attention', color: 'error' },
  UNCHANGED: { label: 'No change', color: 'default' },
};

const show = (value: number | string | null | undefined) =>
  (typeof value === 'number' ? formatQty(value) : value || '—');

/** The new value, with the saved one beside it when they differ. */
function Change({ from, to }: { from?: number | string | null; to: number | string }) {
  const changed = from !== undefined && show(from) !== show(to);
  return <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
    {changed && <Text type="secondary" style={{ marginInlineEnd: 6 }}>{show(from)} →</Text>}
    <Text strong={changed}>{show(to)}</Text>
  </span>;
}

/** Import Stock Levels Excel: choose the file, review every row, then save the valid ones together. */
export default function StockLevelImportSheet({ open, storeId, storeName, onClose, onSaved }: {
  open: boolean;
  /** Set when Store Items shows one store: the levels are then that store's own. */
  storeId?: string;
  storeName?: string;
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

  const columns: ColumnsType<StockLevelPreviewRow> = [
    {
      title: 'Item', key: 'item', width: 280,
      render: (_, r) => <div>
        <Text strong>{r.itemCode || 'No Item Code'}</Text>
        <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{r.itemName}</div>
      </div>,
    },
    { title: 'Division', dataIndex: 'divisionName', width: 140, render: show },
    { title: 'UOM', dataIndex: 'uomCode', width: 80, render: show },
    {
      title: 'Reorder Level', key: 'reorderLevel', width: 160, align: 'right',
      render: (_, r) => <Change from={r.current?.reorderLevel} to={r.next.reorderLevel} />,
    },
    {
      title: 'Target / Max Stock', key: 'targetStock', width: 170, align: 'right',
      render: (_, r) => <Change from={r.current?.targetStock} to={r.next.targetStock} />,
    },
    {
      title: 'Preferred Supplier Code', key: 'supplier', width: 190,
      render: (_, r) => <Change from={r.current ? r.current.supplierCode : undefined} to={r.next.supplierCode} />,
    },
    {
      title: 'Result', key: 'result', width: 260,
      render: (_, r) => (r.errors.length
        ? <Text type="danger">{r.errors.join(' ')}</Text>
        : <Tag color={RESULT[r.status].color} style={{ margin: 0 }}>{RESULT[r.status].label}</Tag>),
    },
  ];

  const notes = preview ? [
    preview.fileName,
    ...(preview.blankRows ? [`${preview.blankRows.toLocaleString('en-US')} rows without a level or supplier code were skipped.`] : []),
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
        {' '}A blank cell keeps the saved value, and 0 turns a level off. Stock balances do not change.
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
        <div style={{ marginBottom: token.margin }}>
          <PillSwitch<Status> label="Preview rows" value={view} onChange={setView}
            options={(['READY', 'INVALID', 'UNCHANGED'] as Status[]).map((status) => ({
              value: status, label: `${RESULT[status].label}: ${counts[status].toLocaleString('en-US')}`,
            }))} />
        </div>
        <Table key={view} size="small" rowKey="key" columns={columns} dataSource={preview.rows.filter((r) => r.status === view)}
          scroll={{ x: 1280 }} pagination={{ defaultPageSize: 20, showSizeChanger: true, showTotal: (total) => `${total.toLocaleString('en-US')} rows` }}
          locale={{ emptyText: preview.rows.length ? 'No rows in this group.' : 'No row has a level or supplier code filled in.' }} />
      </div>}
    </ProcurementSheetFrame>
  </EngineeringSheetModal>;
}
