import React, { useState, useEffect, useCallback } from 'react';
import {
  Modal,
  Table,
  Button,
  Input,
  Select,
  Space,
  Tag,
  Typography,
  InputNumber,
  App,
  Tooltip,
  theme,
} from 'antd';
import {
  SearchOutlined,
  ReloadOutlined,
  EditOutlined,
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  ExclamationCircleOutlined,
  RollbackOutlined,
  RedoOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { DraggableResizableModal } from '../../components/shared';
import { usePermission } from '../../hooks/usePermission';

const { Text } = Typography;

const administratorRoles = new Set([
  'administrator', 'super administrator', 'system administrator', 'super admin', 'superadmin',
  'admin', 'super_admin', 'system_admin',
]);

function hasAdministratorRole(role: unknown): boolean {
  if (typeof role === 'string') return administratorRoles.has(role.trim().toLowerCase());
  if (Array.isArray(role)) return role.some(hasAdministratorRole);
  if (!role || typeof role !== 'object') return false;
  const { name, code, roleCode, role_code, isActive, status, role: linkedRole } = role as Record<string, unknown>;
  if (isActive === false || (status && String(status).toUpperCase() !== 'ACTIVE')) return false;
  return [name, code, roleCode, role_code, linkedRole].some(hasAdministratorRole);
}

export interface OpeningStockHistoryLine {
  ledgerId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  uomId: string;
  uomCode: string;
  quantity: number;
  unitCost?: number;
  totalCost?: number;
  batchNumber: string | null;
  serialNumber: string | null;
  notes: string | null;
  createdAt: string | null;
}

export interface OpeningStockHistoryBatch {
  key: string;
  batchId?: string | null;
  referenceNumber: string;
  transactionDate: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  divisionId?: string | null;
  divisionName: string;
  status?: 'POSTED' | 'REVERSED' | string;
  source?: string;
  createdByName: string;
  createdAt?: string | null;
  reversedAt?: string | null;
  reversedByName?: string | null;
  restoredAt?: string | null;
  restoredByName?: string | null;
  lineCount: number;
  totalQuantity: number;
  totalValue?: number;
  lines: OpeningStockHistoryLine[];
}

export interface OpeningStockHistoryModalProps {
  open: boolean;
  onClose: () => void;
  warehouses: Array<{ id: string; name: string; code?: string; warehouseCode?: string; warehouse_code?: string; divisionId?: string; division_id?: string }>;
  divisions?: Array<{ id: string; name: string }>;
  onHistoryChanged?: () => void;
}

export const OpeningStockHistoryModal: React.FC<OpeningStockHistoryModalProps> = ({
  open,
  onClose,
  warehouses,
  divisions = [],
  onHistoryChanged,
}) => {
  const { token } = theme.useToken();
  const { message, modal } = App.useApp();
  const { can, isAdmin, user } = usePermission();
  // Posted opening stock has moved stock and GL: only an Administrator may change it, with a reason.
  const canReverseRestore = isAdmin && can('inventory.opening_stock.reverse');
  const canUpdateLine = isAdmin && can('inventory.opening_stock.update');
  // The API grants administrators this permission even when it is absent from the profile's grants.
  const canDelete = [user?.role, user?.roles, user?.userRoles].some(hasAdministratorRole);
  const [actionReason, setActionReason] = useState('');

  const [batches, setBatches] = useState<OpeningStockHistoryBatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [divisionFilter, setDivisionFilter] = useState<string | undefined>(undefined);
  const [warehouseFilter, setWarehouseFilter] = useState<string | undefined>(undefined);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'POSTED' | 'REVERSED'>('ALL');
  const [expandedKeys, setExpandedKeys] = useState<React.Key[]>([]);

  // Inline line edit state (only active on POSTED batches)
  const [editingLedgerId, setEditingLedgerId] = useState<string | null>(null);
  const [editQty, setEditQty] = useState<number>(0);
  const [editUnitCost, setEditUnitCost] = useState<number>(0);
  const [editNotes, setEditNotes] = useState<string>('');
  const [savingLine, setSavingLine] = useState(false);

  const [actionTarget, setActionTarget] = useState<{
    kind: 'reverse' | 'restore' | 'delete';
    referenceNumber: string;
    warehouseId: string;
    warehouseName: string;
    batchId?: string | null;
    isReversed?: boolean;
    lineCount: number;
    totalQuantity: number;
  } | null>(null);
  const [acting, setActing] = useState(false);

  const fetchHistory = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = {};
      if (warehouseFilter) params.warehouseId = warehouseFilter;
      if (divisionFilter) params.divisionId = divisionFilter;
      if (statusFilter !== 'ALL') params.status = statusFilter;
      if (searchText.trim()) params.search = searchText.trim();
      const res = await apiService.get<any>('/inventory/opening-stock/history', params);
      const list: OpeningStockHistoryBatch[] = Array.isArray(res) ? res : res?.data || [];
      setBatches(list);
      if (list.length === 1) {
        setExpandedKeys([list[0].key]);
      }
    } catch {
      message.error('Failed to load opening stock batch history');
      setBatches([]);
    } finally {
      setLoading(false);
    }
  }, [warehouseFilter, divisionFilter, statusFilter, searchText, message]);

  useEffect(() => {
    if (open) {
      fetchHistory();
    }
  }, [open, fetchHistory]);

  const askLineEditReason = () =>
    new Promise<string | null>((resolve) => {
      let reason = '';
      modal.confirm({
        title: 'Confirm change to posted opening stock',
        okText: 'Save Change',
        cancelText: 'Cancel',
        width: 500,
        content: (
          <div>
            <div style={{ marginBottom: 10 }}>
              Stock balance and the opening GL journal are adjusted by the difference in one transaction.
            </div>
            <Text strong>Reason (required)</Text>
            <Input.TextArea
              rows={3}
              maxLength={500}
              style={{ marginTop: 4 }}
              placeholder="Enter at least 5 characters. The reason is recorded in the audit trail."
              onChange={(e) => {
                reason = e.target.value;
              }}
            />
          </div>
        ),
        onOk: () => {
          if (reason.trim().length < 5) {
            message.error('Please enter a reason of at least 5 characters.');
            return Promise.reject(new Error('reason required'));
          }
          resolve(reason.trim());
          return undefined;
        },
        onCancel: () => resolve(null),
      });
    });

  const handleSaveLineEdit = async (ledgerId: string) => {
    const reason = await askLineEditReason();
    if (!reason) return;
    setSavingLine(true);
    try {
      await apiService.put(`/inventory/opening-stock/lines/${ledgerId}`, {
        quantity: editQty,
        unitCost: editUnitCost,
        notes: editNotes,
        reason,
      });
      message.success('Opening stock line updated and stock balance synced');
      setEditingLedgerId(null);
      await fetchHistory();
      onHistoryChanged?.();
    } catch (err: any) {
      message.error(err?.response?.data?.message || err?.message || 'Failed to update line');
    } finally {
      setSavingLine(false);
    }
  };

  const handleConfirmBatchAction = async () => {
    if (!actionTarget) return;
    if (actionReason.trim().length < 5) {
      message.error('Please enter a reason of at least 5 characters.');
      return;
    }
    setActing(true);
    try {
      const encodedRef = encodeURIComponent(actionTarget.referenceNumber);
      if (actionTarget.kind === 'reverse') {
        await apiService.post(`/inventory/opening-stock/batches/${encodedRef}/reverse`, {
          warehouseId: actionTarget.warehouseId,
          reason: actionReason.trim(),
        });
        message.success(`Batch ${actionTarget.referenceNumber} safely reversed and stock deducted`);
      } else if (actionTarget.kind === 'restore') {
        await apiService.post(`/inventory/opening-stock/batches/${encodedRef}/restore`, {
          warehouseId: actionTarget.warehouseId,
          reason: actionReason.trim(),
        });
        message.success(`Batch ${actionTarget.referenceNumber} restored and re-posted to stock`);
      } else {
        const params = new URLSearchParams({
          warehouseId: actionTarget.warehouseId,
          reason: actionReason.trim(),
        });
        if (actionTarget.batchId) params.set('batchId', actionTarget.batchId);
        await apiService.delete(`/inventory/opening-stock/batches/${encodedRef}?${params}`);
        message.success(`Batch ${actionTarget.referenceNumber} deleted`);
      }
      setActionTarget(null);
      setActionReason('');
      await fetchHistory();
      onHistoryChanged?.();
    } catch (err: any) {
      const msg = err?.response?.data?.message || err?.message || 'Batch operation failed';
      message.error(Array.isArray(msg) ? msg.join('; ') : String(msg));
    } finally {
      setActing(false);
    }
  };

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const buildLineColumns = (batchStatus: string): ColumnsType<OpeningStockHistoryLine> => {
    const isReversed = String(batchStatus || 'POSTED').toUpperCase() === 'REVERSED';
    return [
      {
        title: '#',
        key: 'idx',
        width: 45,
        align: 'center',
        render: (_: any, __: any, i: number) => (
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>{i + 1}</Text>
        ),
      },
      {
        title: 'Item Code',
        dataIndex: 'itemCode',
        key: 'itemCode',
        width: 140,
        render: (v: string) => (
          <Text strong style={{ color: token.colorPrimary, fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
            {v || '—'}
          </Text>
        ),
      },
      {
        title: 'Item Name',
        dataIndex: 'itemName',
        key: 'itemName',
        width: 240,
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
        key: 'uomCode',
        width: 75,
        align: 'center',
        render: (v: string) => <Tag style={{ margin: 0 }}>{v || '—'}</Tag>,
      },
      {
        title: 'Quantity',
        dataIndex: 'quantity',
        key: 'quantity',
        width: 120,
        align: 'right',
        render: (v: number, r) => {
          if (editingLedgerId === r.ledgerId) {
            return (
              <InputNumber
                size="small"
                min={0}
                controls={false}
                value={editQty}
                onChange={(val) => setEditQty(Number(val ?? 0))}
                style={{ width: 95, fontVariantNumeric: 'tabular-nums' }}
              />
            );
          }
          return (
            <Text strong style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              {Number(v || 0).toLocaleString()}
            </Text>
          );
        },
      },
      {
        title: 'Unit Cost (PKR)',
        dataIndex: 'unitCost',
        key: 'unitCost',
        width: 135,
        align: 'right',
        render: (v: number | undefined, r) => {
          if (editingLedgerId === r.ledgerId) {
            return (
              <InputNumber
                size="small"
                min={0}
                controls={false}
                value={editUnitCost}
                onChange={(val) => setEditUnitCost(Number(val ?? 0))}
                style={{ width: 105, fontVariantNumeric: 'tabular-nums' }}
              />
            );
          }
          const cost = Number(v || 0);
          return cost > 0 ? (
            <Text strong style={{ color: token.colorPrimary, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              Rs. {cost.toLocaleString()}
            </Text>
          ) : (
            <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums' }}>Rs. 0</Text>
          );
        },
      },
      {
        title: 'Total Value (PKR)',
        key: 'totalCost',
        width: 140,
        align: 'right',
        render: (_: any, r) => {
          const val =
            editingLedgerId === r.ledgerId
              ? Number(editQty || 0) * Number(editUnitCost || 0)
              : Number(r.quantity || 0) * Number(r.unitCost || 0);
          return val > 0 ? (
            <Text strong style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              Rs. {val.toLocaleString()}
            </Text>
          ) : (
            <Text type="secondary">—</Text>
          );
        },
      },
      {
        title: 'Batch #',
        dataIndex: 'batchNumber',
        key: 'batchNumber',
        width: 115,
        ellipsis: true,
        render: (v: string | null) => <span style={{ whiteSpace: 'nowrap' }}>{v || '—'}</span>,
      },
      {
        title: 'Notes',
        dataIndex: 'notes',
        key: 'notes',
        width: 170,
        ellipsis: true,
        render: (v: string | null, r) => {
          if (editingLedgerId === r.ledgerId) {
            return (
              <Input
                size="small"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                placeholder="Optional notes"
              />
            );
          }
          return v ? (
            <Tooltip title={v}>
              <Text style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{v}</Text>
            </Tooltip>
          ) : (
            <Text type="secondary">—</Text>
          );
        },
      },
      {
        title: 'Edit',
        key: 'actions',
        width: 85,
        align: 'center',
        render: (_: any, r) => {
          if (isReversed) {
            return (
              <Tooltip title="Restore batch first to edit lines">
                <Text type="secondary" style={{ fontSize: 11 }}>Locked</Text>
              </Tooltip>
            );
          }
          if (!canUpdateLine) {
            return <Text type="secondary" style={{ fontSize: 11 }}>Read-only</Text>;
          }
          if (editingLedgerId === r.ledgerId) {
            return (
              <Space size={4}>
                <Button
                  type="primary"
                  size="small"
                  icon={<CheckOutlined />}
                  loading={savingLine}
                  onClick={() => handleSaveLineEdit(r.ledgerId)}
                />
                <Button
                  size="small"
                  icon={<CloseOutlined />}
                  disabled={savingLine}
                  onClick={() => setEditingLedgerId(null)}
                />
              </Space>
            );
          }
          return (
            <Tooltip title="Edit Quantity / Unit Cost / Notes">
              <Button
                type="text"
                size="small"
                icon={<EditOutlined />}
                onClick={() => {
                  setEditingLedgerId(r.ledgerId);
                  setEditQty(Number(r.quantity || 0));
                  setEditUnitCost(Number(r.unitCost || 0));
                  setEditNotes(r.notes || '');
                }}
              />
            </Tooltip>
          );
        },
      },
    ];
  };

  const batchColumns: ColumnsType<OpeningStockHistoryBatch> = [
    {
      title: 'Batch Reference #',
      dataIndex: 'referenceNumber',
      key: 'referenceNumber',
      width: 175,
      render: (v: string, r) => (
        <Button
          type="link"
          size="small"
          style={{ padding: 0, fontWeight: 700, fontFamily: 'monospace', whiteSpace: 'nowrap' }}
          onClick={() => toggleExpand(r.key)}
        >
          {v}
        </Button>
      ),
    },
    {
      title: 'Date',
      dataIndex: 'transactionDate',
      key: 'transactionDate',
      width: 105,
      render: (v: string) => (
        <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
          {v ? dayjs(v).format('DD-MMM-YYYY') : '—'}
        </span>
      ),
    },
    {
      title: 'Division',
      dataIndex: 'divisionName',
      key: 'divisionName',
      width: 165,
      ellipsis: true,
      render: (v: string) => (
        <Tooltip title={v}>
          <span style={{ whiteSpace: 'nowrap' }}>{v || '—'}</span>
        </Tooltip>
      ),
    },
    {
      title: 'Warehouse',
      dataIndex: 'warehouseName',
      key: 'warehouseName',
      width: 185,
      ellipsis: true,
      render: (v: string) => (
        <Tooltip title={v}>
          <Text strong style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>{v || '—'}</Text>
        </Tooltip>
      ),
    },
    {
      title: 'Items Count',
      dataIndex: 'lineCount',
      key: 'lineCount',
      width: 95,
      align: 'center',
      render: (v: number) => (
        <Tag style={{ margin: 0, color: token.colorInfoText, background: token.colorInfoBg, borderColor: token.colorInfoBorder, fontVariantNumeric: 'tabular-nums' }}>
          {v}
        </Tag>
      ),
    },
    {
      title: 'Total Qty',
      dataIndex: 'totalQuantity',
      key: 'totalQuantity',
      width: 105,
      align: 'right',
      render: (v: number) => (
        <Text strong style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
          {Number(v || 0).toLocaleString()}
        </Text>
      ),
    },
    {
      title: 'Total Value',
      key: 'totalValue',
      width: 135,
      align: 'right',
      render: (_: any, r) => {
        const val =
          r.totalValue != null
            ? Number(r.totalValue)
            : (r.lines || []).reduce(
                (sum, line) => sum + Number(line.quantity || 0) * Number(line.unitCost || 0),
                0,
              );
        return val > 0 ? (
          <Text strong style={{ color: token.colorPrimary, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            PKR {val.toLocaleString()}
          </Text>
        ) : (
          <Text type="secondary" style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
            PKR 0
          </Text>
        );
      },
    },
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 105,
      align: 'center',
      render: (st: string | undefined, r) => {
        const normalized = String(st || 'POSTED').toUpperCase();
        if (normalized === 'REVERSED') {
          const tip = r.reversedAt
            ? `Reversed on ${dayjs(r.reversedAt).format('DD-MMM-YYYY HH:mm')}${r.reversedByName ? ` by ${r.reversedByName}` : ''}`
            : 'Reversed';
          return (
            <Tooltip title={tip}>
              <Tag style={{ margin: 0, color: token.colorWarningText, background: token.colorWarningBg, borderColor: token.colorWarningBorder, fontWeight: token.fontWeightStrong }}>
                REVERSED
              </Tag>
            </Tooltip>
          );
        }
        return (
          <Tag style={{ margin: 0, color: token.colorSuccessText, background: token.colorSuccessBg, borderColor: token.colorSuccessBorder, fontWeight: token.fontWeightStrong }}>
            POSTED
          </Tag>
        );
      },
    },
    {
      title: 'Posted By',
      dataIndex: 'createdByName',
      key: 'createdByName',
      width: 120,
      ellipsis: true,
      render: (v: string) => (
        <Tooltip title={v}>
          <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{v || 'System'}</Text>
        </Tooltip>
      ),
    },
    {
      title: 'Actions',
      key: 'actions',
      width: canDelete ? 116 : 92,
      fixed: 'right',
      align: 'center',
      render: (_: any, r) => {
        const isReversed = String(r.status || 'POSTED').toUpperCase() === 'REVERSED';
        const isExpanded = expandedKeys.includes(r.key);
        return (
          <Space size={token.marginXXS} style={{ whiteSpace: 'nowrap' }}>
            <Tooltip title={isExpanded ? 'Hide Lines' : 'View Lines'}>
              <Button
                size="small"
                icon={isExpanded ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                aria-label={isExpanded ? 'Hide Lines' : 'View Lines'}
                onClick={() => toggleExpand(r.key)}
              />
            </Tooltip>
            {canReverseRestore && !isReversed && (
              <Tooltip title="Undo / Reverse: safely deduct stock balances">
                <Button
                  size="small"
                  danger
                  icon={<RollbackOutlined />}
                  aria-label="Undo / Reverse"
                  onClick={() =>
                    setActionTarget({
                      kind: 'reverse',
                      referenceNumber: r.referenceNumber,
                      warehouseId: r.warehouseId,
                      warehouseName: r.warehouseName,
                      lineCount: r.lineCount,
                      totalQuantity: Number(r.totalQuantity || 0),
                    })
                  }
                />
              </Tooltip>
            )}
            {canReverseRestore && isReversed && (
              <Tooltip title="Restore / Re-Post: re-post this reversed batch into stock">
                <Button
                  size="small"
                  type="primary"
                  ghost
                  icon={<RedoOutlined />}
                  aria-label="Restore / Re-Post"
                  onClick={() =>
                    setActionTarget({
                      kind: 'restore',
                      referenceNumber: r.referenceNumber,
                      warehouseId: r.warehouseId,
                      warehouseName: r.warehouseName,
                      lineCount: r.lineCount,
                      totalQuantity: Number(r.totalQuantity || 0),
                    })
                  }
                />
              </Tooltip>
            )}
            {canDelete && r.warehouseId && (r.batchId || r.referenceNumber !== 'OPN-UNREF') && (
              <Tooltip title="Delete batch">
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  aria-label="Delete"
                  onClick={() => setActionTarget({
                    kind: 'delete',
                    referenceNumber: r.referenceNumber,
                    warehouseId: r.warehouseId,
                    warehouseName: r.warehouseName,
                    batchId: r.batchId,
                    isReversed,
                    lineCount: r.lineCount,
                    totalQuantity: Number(r.totalQuantity || 0),
                  })}
                />
              </Tooltip>
            )}
          </Space>
        );
      },
    },
  ];

  const scopedWarehouses = divisionFilter
    ? warehouses.filter((w) => (w.divisionId || w.division_id) === divisionFilter)
    : warehouses;

  const batchActionCopy = {
    reverse: { title: 'Undo / Reverse Opening Stock Batch?', confirm: 'Confirm Safe Reversal', danger: true },
    restore: { title: 'Restore / Re-Post Opening Stock Batch?', confirm: 'Confirm Restore & Re-Post', danger: false },
    delete: { title: 'Delete Opening Stock Batch?', confirm: 'Delete Batch', danger: true },
  };
  const confirmation = actionTarget && batchActionCopy[actionTarget.kind];
  const expandColumnWidth = 48;
  const batchTableWidth = batchColumns.reduce((width, column) => width + Number(column.width), expandColumnWidth);

  return (
    <>
      <style>{`
        .opening-stock-history-compact .ant-table-cell {
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }
      `}</style>

      <DraggableResizableModal
        open={open}
        onCancel={onClose}
        title="Opening Stock Batch History"
        subtitle="Inspect batch lines, safely undo/reverse accidental imports, or restore reversed batches"
        infoTooltip="Drag header to move, drag edges or corner to resize, or click Minimize to collapse to a floating dock."
        footer={null}
        width={1240}
        height={680}
        minWidth={820}
        minHeight={440}
        allowMinimize
        allowMaximize
        destroyOnHidden
      >
        <div>
          <Space style={{ marginBottom: 12, width: '100%', justifyContent: 'space-between' }} wrap>
            <Space wrap size={8}>
              <Input
                placeholder="Search Batch #, Item Code, or Item Name..."
                prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                onPressEnter={fetchHistory}
                style={{ width: 250 }}
                allowClear
              />
              {divisions.length > 0 && (
                <Select
                  allowClear
                  placeholder="All Divisions"
                  value={divisionFilter}
                  onChange={(v) => {
                    setDivisionFilter(v);
                    setWarehouseFilter(undefined);
                  }}
                  style={{ width: 190 }}
                  showSearch
                  optionFilterProp="label"
                  options={divisions.map((d) => ({ value: d.id, label: d.name }))}
                />
              )}
              <Select
                allowClear
                placeholder="All Warehouses"
                value={warehouseFilter}
                onChange={setWarehouseFilter}
                style={{ width: 215 }}
                showSearch
                optionFilterProp="label"
                options={scopedWarehouses.map((w) => ({
                  value: w.id,
                  label: `${w.warehouseCode || w.code || w.warehouse_code || ''} — ${w.name}`.replace(/^ — /, ''),
                }))}
              />
              <Select
                value={statusFilter}
                onChange={setStatusFilter}
                style={{ width: 145 }}
                options={[
                  { value: 'ALL', label: 'All Statuses' },
                  { value: 'POSTED', label: 'Posted Only' },
                  { value: 'REVERSED', label: 'Reversed Only' },
                ]}
              />
            </Space>
            <Button icon={<ReloadOutlined />} onClick={fetchHistory} loading={loading}>
              Refresh
            </Button>
          </Space>

          <Table
            className="opening-stock-history-compact"
            columns={batchColumns}
            dataSource={batches}
            rowKey="key"
            loading={loading}
            size="small"
            scroll={{ x: batchTableWidth }}
            pagination={{ pageSize: 12, showTotal: (t) => `${t} batch vouchers` }}
            expandable={{
              columnWidth: expandColumnWidth,
              expandedRowKeys: expandedKeys,
              onExpandedRowsChange: (keys) => setExpandedKeys([...keys]),
              expandedRowRender: (batch) => (
                <Table
                  className="opening-stock-history-compact"
                  columns={buildLineColumns(batch.status || 'POSTED')}
                  dataSource={batch.lines}
                  rowKey="ledgerId"
                  pagination={false}
                  size="small"
                  scroll={{ x: 'max-content' }}
                />
              ),
            }}
          />
        </div>
      </DraggableResizableModal>

      <Modal
        open={Boolean(actionTarget)}
        centered
        zIndex={2700}
        title={
          <Space>
            <ExclamationCircleOutlined
              style={{ color: confirmation?.danger ? token.colorError : token.colorPrimary }}
            />
            <span>{confirmation?.title}</span>
          </Space>
        }
        onCancel={() => { if (!acting) { setActionTarget(null); setActionReason(''); } }}
        onOk={handleConfirmBatchAction}
        confirmLoading={acting}
        okText={confirmation?.confirm}
        cancelText="Cancel"
        okButtonProps={{ danger: confirmation?.danger }}
      >
        <Text type="secondary">
          {actionTarget?.kind === 'reverse' &&
            `This will reverse ${actionTarget.totalQuantity.toLocaleString()} units from ${actionTarget.referenceNumber} in ${actionTarget.warehouseName}. Reversal is blocked if there is insufficient stock.`}
          {actionTarget?.kind === 'restore' &&
            `This will re-post ${actionTarget.totalQuantity.toLocaleString()} units from ${actionTarget.referenceNumber} into ${actionTarget.warehouseName}.`}
          {actionTarget?.kind === 'delete' && (
            <>
              {`This will permanently delete batch ${actionTarget.referenceNumber} from ${actionTarget.warehouseName}. `}
              {actionTarget.isReversed
                ? 'The batch stock has already been reversed.'
                : 'The posted quantity will be deducted from stock.'}
            </>
          )}
          {' '}Any opening journal adjustment is made in the same transaction.
        </Text>
        <div style={{ marginTop: 12 }}>
          <Text strong>Reason (required)</Text>
          <Input.TextArea
            rows={3}
            maxLength={500}
            style={{ marginTop: 4 }}
            value={actionReason}
            placeholder="Enter at least 5 characters. The reason is recorded in the audit trail."
            onChange={(e) => setActionReason(e.target.value)}
          />
        </div>
      </Modal>
    </>
  );
};

export default OpeningStockHistoryModal;
