import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Modal,
  Steps,
  Button,
  Space,
  Select,
  DatePicker,
  Input,
  Upload,
  Table,
  Tag,
  Alert,
  Progress,
  Descriptions,
  Segmented,
  InputNumber,
  Checkbox,
  Tooltip,
  Typography,
  Result,
  App,
  theme,
} from 'antd';
import {
  UploadOutlined,
  InboxOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  DownloadOutlined,
  HistoryOutlined,
  SendOutlined,
  TableOutlined,
  ArrowLeftOutlined,
  FileExcelOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import type { AxiosProgressEvent } from 'axios';
import dayjs, { Dayjs } from 'dayjs';
import apiService from '../../services/api';
import {
  buildErrorRowsCsv,
  parseOpeningStockFile,
  revalidateAllRows,
  validateOpeningStockGrid,
  type TemplateItemRecord,
  type TemplateUomRecord,
  type ValidatedOpeningStockRow,
} from '../../utils/openingStockSpreadsheet';

const { Text } = Typography;

const postingPhases = {
  validating: { label: 'Validating rows', completedPhases: 0 },
  writing: { label: 'Writing ledger & stock balances', completedPhases: 1 },
  finalizing: { label: 'Finalizing batch', completedPhases: 2 },
} as const;

type PostingPhase = keyof typeof postingPhases;

interface PostedBatch {
  batchId: string;
  referenceNumber: string;
  warehouseId: string;
  posted: number;
  totalQuantity: number;
  totalValue: number;
}

type PostingEvent =
  | { type: 'progress'; phase: PostingPhase }
  | { type: 'complete'; data: PostedBatch }
  | { type: 'error'; message: string | string[] };

function postingErrorMessage(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trimStart().startsWith('{')) {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (value && typeof value === 'object' && 'message' in value) value = value.message;
  const messages = Array.isArray(value) ? value : [value];
  return messages.filter((message): message is string => typeof message === 'string')
    .map((message) => message.trim())
    .filter((message) => message && !message.startsWith('<') &&
      !/^(?:internal server error|internal error|an unexpected error occurred|opening stock could not be posted)(?:\s*\(500\))?[.\s]*$/i.test(message))
    .join('\n') || undefined;
}

export interface OpeningStockImportWizardModalProps {
  open: boolean;
  onClose: () => void;
  divisions: Array<{ id: string; name: string }>;
  warehouses: Array<{ id: string; name: string; code?: string; warehouseCode?: string; warehouse_code?: string; divisionId?: string; division_id?: string }>;
  allItems: TemplateItemRecord[];
  uoms: TemplateUomRecord[];
  warehouseBalances: Map<string, number>;
  initialDivisionId?: string;
  initialWarehouseId?: string;
  initialDate?: Dayjs;
  initialReference?: string;
  onOpenTemplateModal: () => void;
  onCopyToLinesGrid: (
    rows: Array<{
      itemId: string;
      itemCode: string;
      itemName: string;
      uomId: string;
      quantity: number;
      unitCost: number;
      batchNumber?: string;
      serialNumber?: string;
      notes?: string;
    }>,
    divisionId?: string,
    warehouseId?: string,
  ) => void;
  onBatchPosted: (result: PostedBatch) => void;
  onViewHistory: () => void;
}

export const OpeningStockImportWizardModal: React.FC<OpeningStockImportWizardModalProps> = ({
  open,
  onClose,
  divisions,
  warehouses,
  allItems,
  uoms,
  warehouseBalances,
  initialDivisionId,
  initialWarehouseId,
  initialDate,
  initialReference,
  onOpenTemplateModal,
  onCopyToLinesGrid,
  onBatchPosted,
  onViewHistory,
}) => {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const wasOpen = useRef(false);

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [divisionId, setDivisionId] = useState<string | undefined>(initialDivisionId);
  const [warehouseId, setWarehouseId] = useState<string | undefined>(initialWarehouseId);
  const [postingDate, setPostingDate] = useState<Dayjs>(initialDate || dayjs());
  const [referenceNumber, setReferenceNumber] = useState<string>(initialReference || '');
  const [fileName, setFileName] = useState<string>('');
  const [parsing, setParsing] = useState(false);

  const [rows, setRows] = useState<ValidatedOpeningStockRow[]>([]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'READY' | 'SKIPPED' | 'ERROR'>('ALL');
  const [hideSkippedInAll, setHideSkippedInAll] = useState(false);

  // Step 3 execution & summary
  const [executing, setExecuting] = useState(false);
  const [phase, setPhase] = useState<PostingPhase | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [postResult, setPostResult] = useState<{
    status: 'success' | 'error' | 'unknown';
    referenceNumber: string;
    postedCount: number;
    totalQuantity: number;
    totalValue: number;
    skippedCount: number;
    failedCount: number;
    errorMessage?: string;
  } | null>(null);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setStep(0);
      setDivisionId(initialDivisionId);
      setWarehouseId(initialWarehouseId);
      setPostingDate(initialDate || dayjs());
      setReferenceNumber(initialReference || `OPN-${dayjs().format('YYYYMMDD')}-${Math.floor(100 + Math.random() * 900)}`);
      setFileName('');
      setRows([]);
      setStatusFilter('ALL');
      setHideSkippedInAll(false);
      setExecuting(false);
      setPostResult(null);
      setPhase(null);
      setElapsedMs(0);
    }
    wasOpen.current = open;
  }, [open, initialDivisionId, initialWarehouseId, initialDate, initialReference]);

  const scopedWarehouses = useMemo(() => {
    if (!divisionId) return warehouses;
    return warehouses.filter((w) => (w.divisionId || w.division_id) === divisionId);
  }, [warehouses, divisionId]);

  const divisionItems = useMemo(() => {
    if (!divisionId) return allItems;
    return allItems.filter((it) => !it.divisionId || it.divisionId === divisionId);
  }, [allItems, divisionId]);

  const selectedDivisionName = useMemo(
    () => divisions.find((d) => d.id === divisionId)?.name || 'All Divisions',
    [divisions, divisionId],
  );

  const validationContext = useMemo(
    () => ({
      selectedDivisionId: divisionId,
      selectedDivisionName,
      divisionItems,
      allItems,
      divisions,
      uoms,
      balances: warehouseBalances,
    }),
    [divisionId, selectedDivisionName, divisionItems, allItems, divisions, uoms, warehouseBalances],
  );

  // Re-run validation automatically if Division changes while on Step 2
  useEffect(() => {
    if (rows.length > 0 && step === 1) {
      setRows((prev) => revalidateAllRows(prev, validationContext));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [divisionId]);

  const handleFileSelected = async (file: File) => {
    if (!warehouseId) {
      message.warning('Please select a target Warehouse before uploading.');
      return false;
    }
    setParsing(true);
    try {
      const grid = await parseOpeningStockFile(file);
      const { rows: validated, headerError } = validateOpeningStockGrid(grid, validationContext);
      if (headerError) {
        message.error(headerError);
        return false;
      }
      if (validated.length === 0) {
        message.warning('No item rows were found below the header row.');
        return false;
      }
      setFileName(file.name);
      setRows(validated);
      const errCnt = validated.filter((r) => r.status === 'ERROR').length;
      const readyCnt = validated.filter((r) => r.status === 'READY').length;
      setStatusFilter(errCnt > 0 ? 'ERROR' : readyCnt > 0 ? 'READY' : 'ALL');
      setStep(1);
    } catch (err: any) {
      message.error(`Failed to read file: ${err?.message || 'Unknown error'}`);
    } finally {
      setParsing(false);
    }
    return false;
  };

  const counts = useMemo(() => {
    let ready = 0;
    let skipped = 0;
    let error = 0;
    let zeroRate = 0;
    let totalQty = 0;
    let totalVal = 0;
    for (const r of rows) {
      if (r.status === 'READY') {
        ready += 1;
        if (r.unitCost <= 0) zeroRate += 1;
        totalQty += r.quantity;
        totalVal += r.quantity * r.unitCost;
      } else if (r.status === 'SKIPPED') {
        skipped += 1;
      } else {
        error += 1;
      }
    }
    return { total: rows.length, ready, skipped, error, zeroRate, totalQty, totalVal };
  }, [rows]);

  const displayedRows = useMemo(() => {
    if (statusFilter === 'ALL') {
      return hideSkippedInAll ? rows.filter((r) => r.status !== 'SKIPPED') : rows;
    }
    return rows.filter((r) => r.status === statusFilter);
  }, [rows, statusFilter, hideSkippedInAll]);

  const updateRowField = useCallback(
    (key: string, patch: Partial<ValidatedOpeningStockRow>) => {
      setRows((prev) => {
        const next = prev.map((r) => (r.key === key ? { ...r, ...patch } : r));
        return revalidateAllRows(next, validationContext);
      });
    },
    [validationContext],
  );

  const handleDownloadErrors = () => {
    const csv = buildErrorRowsCsv(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `opening_stock_validation_errors_${dayjs().format('YYYYMMDD_HHmm')}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    message.success(`Downloaded ${counts.error} error row(s) CSV`);
  };

  const handleCopyReadyLinesToGrid = () => {
    const readyRows = rows.filter((r) => r.status === 'READY' && r.matchedItemId && r.matchedUomId);
    if (readyRows.length === 0) {
      message.warning('No valid rows ready to copy.');
      return;
    }
    onCopyToLinesGrid(
      readyRows.map((r) => ({
        itemId: r.matchedItemId!,
        itemCode: r.itemCode,
        itemName: r.itemName,
        uomId: r.matchedUomId!,
        quantity: r.quantity,
        unitCost: r.unitCost,
        batchNumber: r.batchNumber || undefined,
        serialNumber: r.serialNumber || undefined,
        notes: r.notes || undefined,
      })),
      divisionId,
      warehouseId,
    );
    message.success(`Loaded ${readyRows.length} validated items into Opening Stock Lines`);
    onClose();
  };

  const handlePostBatchAtomically = async () => {
    const readyRows = rows.filter((r) => r.status === 'READY' && r.matchedItemId && r.matchedUomId);
    if (readyRows.length === 0) {
      message.warning('No ready items (Qty > 0) to post.');
      return;
    }
    if (!warehouseId) {
      message.error('Please select a target Warehouse.');
      return;
    }
    const cleanRef = referenceNumber.trim() || `OPN-${dayjs().format('YYYYMMDD')}-${Math.floor(100 + Math.random() * 900)}`;

    setStep(2);
    setExecuting(true);
    setPostResult(null);
    setPhase(null);
    setElapsedMs(0);
    const started = performance.now();
    const updateElapsed = () => setElapsedMs(performance.now() - started);
    const ticker = window.setInterval(updateElapsed, 200);
    let consumed = 0;
    let result: PostedBatch | undefined;
    let latestPhase: PostingPhase | undefined;
    let failure: { status: 'error' | 'unknown'; message: string } | undefined;
    const readEvents = (text: string) => {
      let boundary = text.indexOf('\n', consumed);
      while (boundary !== -1) {
        const record = text.slice(consumed, boundary);
        consumed = boundary + 1;
        const event = JSON.parse(record) as PostingEvent;
        if (event.type === 'progress') {
          latestPhase = event.phase;
          updateElapsed();
          setPhase(event.phase);
        } else if (event.type === 'complete') {
          result = event.data;
        } else if (event.type === 'error') {
          const detail = postingErrorMessage(event.message);
          failure = {
            status: 'error',
            message: detail ?? (latestPhase === 'finalizing'
              ? 'The batch failed during finalization. Ask an administrator to review the opening stock journal and posting logs.'
              : 'The server rejected the opening stock batch. Review the validation preview or ask an administrator to check the posting logs.'),
          };
        }
        boundary = text.indexOf('\n', consumed);
      }
    };

    try {
      const payload = {
        warehouseId,
        referenceNumber: cleanRef,
        transactionDate: postingDate.toISOString(),
        source: 'IMPORT',
        lines: readyRows.map((r) => ({
          itemId: r.matchedItemId!,
          uomId: r.matchedUomId!,
          quantity: r.quantity,
          unitCost: r.unitCost || 0,
          batchNumber: r.batchNumber || undefined,
          serialNumber: r.serialNumber || undefined,
          notes: r.notes || undefined,
        })),
      };

      const response = await apiService.post<string>('/inventory/opening-stock/bulk/progress', payload, {
        responseType: 'text',
        silent: true,
        onDownloadProgress: ({ event }: AxiosProgressEvent) => {
          const request = event?.target as XMLHttpRequest | null;
          if (request?.getResponseHeader('Content-Type')?.includes('application/x-ndjson')) {
            try {
              readEvents(request.responseText);
            } catch {
              // A final completion event is still required to confirm the commit.
            }
          }
        },
      });
      readEvents(response);
    } catch (error) {
      const response = (error as { response?: { status: number; data?: unknown } }).response;
      // Request rejection before posting begins is conclusive. A lost stream can
      // also happen after commit, so it must never be presented as a rollback.
      if (response && [400, 401, 403, 404, 413, 422].includes(response.status)) {
        const hint = response.status === 401 || response.status === 403
          ? 'Your session or permissions did not allow this import. Sign in again or ask an administrator for access.'
          : response.status === 404 ? 'The import endpoint is unavailable. Ask an administrator to check the deployment.'
          : response.status === 413 ? 'The batch exceeds the upload size limit. Reduce the number of rows and try again.'
          : 'The server rejected the import request. Review the warehouse and rows in the validation preview.';
        failure = { status: 'error', message: postingErrorMessage(response.data) ?? hint };
      } else if (!failure) {
        const reason = response && response.status >= 500
          ? postingErrorMessage(response.data) ?? 'The server returned an error before confirming the import.'
          : 'The connection ended before the server confirmed the result.';
        failure = { status: 'unknown', message: `${reason} Check Batch History for ${cleanRef} before posting again.` };
      }
    } finally {
      window.clearInterval(ticker);
      updateElapsed();
      setExecuting(false);
    }

    if (result) {
      setPostResult({
        status: 'success',
        referenceNumber: result.referenceNumber,
        postedCount: result.posted,
        totalQuantity: result.totalQuantity,
        totalValue: result.totalValue,
        skippedCount: counts.skipped,
        failedCount: counts.error,
      });
      onBatchPosted(result);
    } else {
      setPostResult({
        status: failure?.status ?? 'unknown',
        referenceNumber: cleanRef,
        postedCount: 0,
        totalQuantity: 0,
        totalValue: 0,
        skippedCount: counts.skipped,
        failedCount: readyRows.length,
        errorMessage: failure?.message,
      });
    }
  };

  const previewColumns: ColumnsType<ValidatedOpeningStockRow> = [
    {
      title: 'Skip',
      key: 'skip',
      width: 55,
      align: 'center',
      render: (_, r) => (
        <Checkbox
          checked={!r.excludedByUser}
          onChange={(e) => updateRowField(r.key, { excludedByUser: !e.target.checked })}
        />
      ),
    },
    {
      title: 'Row #',
      dataIndex: 'rowNumber',
      width: 68,
      render: (n: number) => (
        <Text strong style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
          #{n}
        </Text>
      ),
    },
    {
      title: 'Item Code',
      dataIndex: 'itemCode',
      width: 145,
      ellipsis: true,
      render: (v: string, r) => (
        <Text
          strong
          style={{
            fontFamily: 'monospace',
            whiteSpace: 'nowrap',
            color: r.status === 'ERROR' ? token.colorError : token.colorPrimary,
          }}
        >
          {v || '—'}
        </Text>
      ),
    },
    {
      title: 'Item Name',
      dataIndex: 'itemName',
      width: 220,
      ellipsis: true,
      render: (v: string) => (
        <Tooltip title={v}>
          <span style={{ whiteSpace: 'nowrap' }}>{v || '—'}</span>
        </Tooltip>
      ),
    },
    {
      title: 'UOM',
      dataIndex: 'uomCode',
      width: 105,
      render: (v: string, r) => (
        <Select
          size="small"
          value={v || undefined}
          placeholder="UOM"
          style={{ width: '100%' }}
          onChange={(nextUom) => updateRowField(r.key, { uomCode: nextUom })}
          options={uoms.map((u) => ({ value: u.code || u.name || '', label: u.code || u.name || '' }))}
        />
      ),
    },
    {
      title: 'Opening Qty',
      dataIndex: 'quantity',
      width: 125,
      align: 'right',
      render: (_: number, r) => (
        <InputNumber
          size="small"
          controls={false}
          style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
          value={r.quantityCell === '' ? null : Number(r.quantityCell)}
          placeholder="0"
          onChange={(val) =>
            updateRowField(r.key, {
              quantityCell: val === null || val === undefined ? '' : String(val),
              excludedByUser: false,
            })
          }
        />
      ),
    },
    {
      title: 'Unit Cost (PKR)',
      dataIndex: 'unitCost',
      width: 125,
      align: 'right',
      render: (_: number, r) => (
        <InputNumber
          size="small"
          controls={false}
          min={0}
          style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
          value={r.unitCost || null}
          placeholder="0"
          onChange={(val) =>
            updateRowField(r.key, {
              unitCostCell: val === null || val === undefined ? '' : String(val),
            })
          }
        />
      ),
    },
    {
      title: 'Status',
      dataIndex: 'status',
      width: 110,
      align: 'center',
      render: (st: ValidatedOpeningStockRow['status']) => {
        if (st === 'READY') return <Tag style={successPill}>Ready</Tag>;
        if (st === 'SKIPPED') return <Tag style={contextPill}>Skipped</Tag>;
        return <Tag style={{ margin: 0, color: token.colorErrorText, background: token.colorErrorBg, borderColor: token.colorErrorBorder }}>Error</Tag>;
      },
    },
    {
      title: 'Validation Details / Notes',
      key: 'details',
      width: 270,
      ellipsis: true,
      render: (_, r) => {
        if (r.status === 'ERROR') {
          const msg = r.errors.join('; ');
          return (
            <Tooltip title={msg}>
              <Text type="danger" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                {msg}
              </Text>
            </Tooltip>
          );
        }
        if (r.status === 'SKIPPED') {
          return (
            <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
              {r.skipReason || 'Skipped'}
            </Text>
          );
        }
        return (
          <Input
            size="small"
            value={r.notes}
            placeholder="Optional notes"
            onChange={(e) => updateRowField(r.key, { notes: e.target.value })}
          />
        );
      },
    },
  ];

  const card = {
    background: token.colorBgContainer,
    border: `1px solid ${token.colorBorderSecondary}`,
    borderRadius: token.borderRadiusLG,
    boxShadow: token.boxShadowTertiary,
    padding: token.paddingMD,
  };
  const contextPill = {
    margin: 0,
    borderRadius: token.borderRadiusLG,
    color: token.colorTextSecondary,
    background: token.colorBgContainer,
    borderColor: token.colorBorderSecondary,
  };
  const warningPill = {
    ...contextPill,
    color: token.colorWarningText,
    background: token.colorWarningBg,
    borderColor: token.colorWarning,
  };
  const successPill = {
    ...contextPill,
    color: token.colorSuccessText,
    background: token.colorSuccessBg,
    borderColor: token.colorSuccess,
  };
  const activePhase = phase ? postingPhases[phase] : null;
  const completedPhases = activePhase?.completedPhases ?? 0;
  const processedItems = postResult?.status === 'success' ? postResult.postedCount : phase === 'finalizing' ? counts.ready : 0;
  const speed = elapsedMs > 0 ? Math.round(processedItems * 1000 / elapsedMs) : 0;
  const seconds = Math.floor(elapsedMs / 1000);
  const elapsed = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}s`;
  const telemetry = (
    <Space wrap>
      <Tag style={warningPill}>Speed: {speed.toLocaleString()} items/sec</Tag>
      <Tag style={{ ...contextPill, fontVariantNumeric: 'tabular-nums' }}>Elapsed: {elapsed}</Tag>
    </Space>
  );

  const warehouseName = warehouses.find((warehouse) => warehouse.id === warehouseId)?.name;

  return (
    <Modal
      open={open}
      onCancel={executing ? undefined : onClose}
      closable={!executing}
      maskClosable={!executing}
      centered
      width={1140}
      styles={{
        content: {
          border: `1.5px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG,
          boxShadow: token.boxShadowSecondary,
        },
      }}
      title={
        <div style={{ ...card, background: token.colorFillAlter, paddingInlineEnd: token.paddingXL }}>
          <Space align="start" size={token.marginMD}>
            <FileExcelOutlined style={{
              color: token.colorWarning,
              background: token.colorWarningBg,
              border: `1px solid ${token.colorWarningBorder}`,
              borderRadius: token.borderRadiusLG,
              fontSize: token.fontSizeXL,
              padding: token.paddingSM,
            }} />
            <Space direction="vertical" size={token.marginXXS}>
              <Text strong style={{ fontSize: token.fontSizeLG }}>Opening Stock Excel / CSV Import Wizard</Text>
              <Space wrap>
                <Tag style={contextPill}>Division: {selectedDivisionName}</Tag>
                <Tag style={contextPill}>Warehouse: {warehouseName || 'Select a warehouse'}</Tag>
              </Space>
            </Space>
          </Space>
        </div>
      }
      footer={null}
      destroyOnHidden
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: token.marginMD }}>
        <Steps
          current={step}
          size="small"
          items={[
            { title: '1. Upload & Scope' },
            { title: '2. Validation & Preview' },
            { title: '3. Post Batch & Summary' },
          ]}
        />

        {/* STEP 1: UPLOAD & SCOPE */}
        {step === 0 && (
          <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: token.marginMD }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))',
                gap: token.marginSM,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: token.borderRadius,
                padding: token.paddingSM,
              }}
            >
              <div>
                <Text type="secondary" style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>
                  DIVISION
                </Text>
                <Select
                  allowClear
                  placeholder="All Divisions"
                  value={divisionId}
                  onChange={(v) => {
                    setDivisionId(v);
                    setWarehouseId(undefined);
                  }}
                  style={{ width: '100%' }}
                  showSearch
                  optionFilterProp="label"
                  options={divisions.map((d) => ({ value: d.id, label: d.name }))}
                />
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>
                  WAREHOUSE <span style={{ color: token.colorError }}>*</span>
                </Text>
                <Select
                  placeholder="Select Warehouse"
                  value={warehouseId}
                  onChange={setWarehouseId}
                  style={{ width: '100%' }}
                  showSearch
                  optionFilterProp="label"
                  options={scopedWarehouses.map((w) => ({
                    value: w.id,
                    label: `${w.warehouseCode || w.code || w.warehouse_code || ''} — ${w.name}`.replace(/^ — /, ''),
                  }))}
                />
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>
                  BATCH REFERENCE #
                </Text>
                <Input
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="OPN-YYYYMMDD-xxx"
                  style={{ fontFamily: 'monospace', fontWeight: 600 }}
                />
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 11, fontWeight: 700, display: 'block', marginBottom: 4 }}>
                  POSTING DATE
                </Text>
                <DatePicker
                  value={postingDate}
                  onChange={(d) => setPostingDate(d || dayjs())}
                  style={{ width: '100%' }}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <Text type="secondary" style={{ fontSize: 12.5 }}>
                Need a pre-filled file with all items in <Text strong>{selectedDivisionName}</Text>?
              </Text>
              <Button icon={<DownloadOutlined />} onClick={onOpenTemplateModal}>
                Download Pre-Filled Excel (.xlsx) / CSV Template
              </Button>
            </div>

            <Upload.Dragger
              name="file"
              accept=".xlsx,.xls,.csv,.txt"
              maxCount={1}
              showUploadList={false}
              disabled={parsing}
              beforeUpload={handleFileSelected}
            >
              <p className="ant-upload-drag-icon">
                <InboxOutlined />
              </p>
              <p className="ant-upload-text">
                {parsing ? 'Parsing & validating spreadsheet...' : 'Click or drag an Excel (.xlsx / .xls) or CSV file here'}
              </p>
              <p className="ant-upload-hint">
                Rows with blank or 0 Opening Quantity are automatically skipped. Negative quantities, unknown codes, wrong division, or invalid UOMs are flagged in Step 2.
              </p>
            </Upload.Dragger>
          </div>
        )}

        {/* STEP 2: VALIDATION & PREVIEW */}
        {step === 1 && (
          <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: token.marginSM }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: token.marginSM }}>
              {[
                { label: 'Total Lines', value: counts.total, accent: token.colorPrimary, background: token.colorPrimaryBg },
                { label: 'Valid & Ready', value: counts.ready, accent: token.colorSuccess, background: token.colorSuccessBg },
                { label: 'Zero-Rate / Alerts', value: counts.zeroRate, accent: token.colorWarning, background: token.colorWarningBg },
                { label: 'Errors', value: counts.error, accent: token.colorError, background: token.colorErrorBg },
              ].map(({ label, value, accent, background }) => (
                <div key={label} style={{ ...card, background, padding: token.paddingSM, borderInlineStart: `3px solid ${accent}` }}>
                  <Text type="secondary">{label}</Text>
                  <Text strong style={{ display: 'block', fontSize: token.fontSizeXL, fontVariantNumeric: 'tabular-nums' }}>
                    {value.toLocaleString()}
                  </Text>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: token.marginXS }}>
              <Text type="secondary">File: {fileName}</Text>

              <Space wrap size={8}>
                {counts.error > 0 && (
                  <Button danger size="small" icon={<DownloadOutlined />} onClick={handleDownloadErrors}>
                    Download Error Rows CSV
                  </Button>
                )}
                <Button size="small" icon={<UploadOutlined />} onClick={() => setStep(0)}>
                  Change File
                </Button>
              </Space>
            </div>

            {counts.error > 0 && (
              <Alert
                type="warning"
                showIcon
                message={`${counts.error} row(s) have validation errors`}
                description="Correct the rows in the preview, skip them, or download the error rows as a CSV. Only ready rows will be posted."
              />
            )}
            {counts.zeroRate > 0 && (
              <Alert type="warning" showIcon message={`${counts.zeroRate} ready rows have a zero unit cost. Review the rates before posting.`} />
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <Segmented
                size="small"
                value={statusFilter}
                onChange={(v) => setStatusFilter(v as any)}
                options={[
                  { label: `All (${counts.total})`, value: 'ALL' },
                  { label: `Ready (${counts.ready})`, value: 'READY' },
                  { label: `Skipped (${counts.skipped})`, value: 'SKIPPED' },
                  { label: `Errors (${counts.error})`, value: 'ERROR' },
                ]}
              />

              {statusFilter === 'ALL' && (
                <Checkbox checked={hideSkippedInAll} onChange={(e) => setHideSkippedInAll(e.target.checked)}>
                  Hide Skipped (Zero/Empty) Rows
                </Checkbox>
              )}
            </div>

            <Table
              rowKey="key"
              size="small"
              className="erp-compact-table"
              columns={previewColumns}
              dataSource={displayedRows}
              scroll={{ x: 'max-content', y: 340 }}
              pagination={{ pageSize: 50, showSizeChanger: true, pageSizeOptions: ['20', '50', '100', '250'] }}
            />

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
                padding: '10px 14px',
                borderRadius: 8,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Text type="secondary" style={{ fontSize: 12.5 }}>
                Ready Summary: <Text strong>{counts.ready} items</Text> · Total Qty:{' '}
                <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>{counts.totalQty.toLocaleString()}</Text> ·
                Total Value:{' '}
                <Text strong style={{ color: token.colorPrimary, fontVariantNumeric: 'tabular-nums' }}>
                  PKR {counts.totalVal.toLocaleString()}
                </Text>
              </Text>
              <Space>
                <Button icon={<ArrowLeftOutlined />} onClick={() => setStep(0)}>
                  Back
                </Button>
                <Button
                  icon={<TableOutlined />}
                  disabled={counts.ready === 0}
                  onClick={handleCopyReadyLinesToGrid}
                >
                  Load into Entry Table
                </Button>
                <Button
                  type="primary"
                  icon={<SendOutlined />}
                  disabled={counts.ready === 0}
                  onClick={handlePostBatchAtomically}
                >
                  Post {counts.ready} Ready Items Now
                </Button>
              </Space>
            </div>
          </div>
        )}

        {/* STEP 3: LIVE BATCH EXECUTION & SUMMARY */}
        {step === 2 && (
          <div style={card}>
            {executing && (
              <Space direction="vertical" size={token.marginSM} style={{ width: '100%' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: token.marginXS }}>
                  <Text strong aria-live="polite" style={{ fontSize: token.fontSizeLG }}>
                    {activePhase?.label || 'Sending rows to the server'}
                  </Text>
                  {telemetry}
                </div>
                <Progress percent={Math.round(completedPhases / 3 * 100)} status="active" strokeColor={token.colorPrimary} />
                <Text type="secondary">{completedPhases} of 3 phases complete · {counts.ready.toLocaleString()} items in this batch</Text>
              </Space>
            )}

            {!executing && postResult?.status === 'success' && (
              <Result
                status="success"
                icon={<CheckCircleOutlined style={{ color: token.colorSuccess }} />}
                title="Opening Stock Batch Posted"
                subTitle={telemetry}
                extra={[
                  <Button
                    key="history"
                    icon={<HistoryOutlined />}
                    onClick={() => {
                      onClose();
                      onViewHistory();
                    }}
                  >
                    Open Batch History
                  </Button>,
                  <Button key="done" type="primary" onClick={onClose}>
                    Done
                  </Button>,
                ]}
              >
                <Progress percent={100} status="success" strokeColor={token.colorSuccess} />
                <Descriptions bordered size="small" column={2}>
                  <Descriptions.Item label="Batch Reference">
                    <Text strong style={{ fontFamily: 'monospace' }}>{postResult.referenceNumber}</Text>
                  </Descriptions.Item>
                  <Descriptions.Item label="Total Items">
                    <Tag style={successPill}>{postResult.postedCount.toLocaleString()}</Tag>
                  </Descriptions.Item>
                  <Descriptions.Item label="Total Quantity">
                    <Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {postResult.totalQuantity.toLocaleString()}
                    </Text>
                  </Descriptions.Item>
                  <Descriptions.Item label="Total Value (PKR)">
                    <Text strong style={{ color: token.colorPrimary, fontVariantNumeric: 'tabular-nums' }}>
                      PKR {postResult.totalValue.toLocaleString()}
                    </Text>
                  </Descriptions.Item>
                  <Descriptions.Item label="Skipped (Zero / Blank)">
                    {postResult.skippedCount}
                  </Descriptions.Item>
                  <Descriptions.Item label="Failed / Validation Excluded">
                    {postResult.failedCount}
                  </Descriptions.Item>
                </Descriptions>
              </Result>
            )}

            {!executing && postResult && postResult.status !== 'success' && (
              <Result
                status={postResult.status === 'error' ? 'error' : 'warning'}
                icon={postResult.status === 'error' ? <CloseCircleOutlined style={{ color: token.colorError }} /> : undefined}
                title={postResult.status === 'error' ? 'Opening Stock Import Failed' : 'Posting Status Unknown'}
                subTitle={
                  <span style={{ whiteSpace: 'pre-line' }}>
                    {postResult.errorMessage || `Check Batch History for ${postResult.referenceNumber} before posting again.`}
                  </span>
                }
                extra={[
                  postResult.status === 'error'
                    ? <Button key="back" type="primary" onClick={() => setStep(1)}>Back to Validation Preview</Button>
                    : <Button key="history" type="primary" onClick={() => { onClose(); onViewHistory(); }}>Open Batch History</Button>,
                  <Button key="close" onClick={onClose}>
                    Close
                  </Button>,
                ]}
              />
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

export default OpeningStockImportWizardModal;
