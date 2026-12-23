import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { App, Button, Card, Input, Space, Table, Tag, Typography } from 'antd';
import {
  CheckCircleOutlined, FileExcelOutlined, FilePdfOutlined, PlusOutlined, PrinterOutlined, SearchOutlined, SwapOutlined,
} from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import apiService from '../../services/api';
import usePermission from '../../hooks/usePermission';
import { PageHeader } from '../../components/shared';
import { StorePillTrack } from '../../components/storeDashboard/StoreWatchlist';
import { nameCode } from '../../components/sales/SheetGuide';
import { diagonalExpandIcon } from '../sales/salesAnalyticsUi';
import { apiMessage, StockTransferSheet } from './components/StockTransferSheet';
import {
  exportTransfers, formatDay, formatQty, printTransferGatePass, storeName, totalsByUnit, type TransferNote,
} from './components/stockTransfer';

const { Text } = Typography;
const STATUS = {
  ALL: { label: 'All', color: undefined },
  DRAFT: { label: 'Draft', color: 'default' },
  POSTED: { label: 'Posted', color: 'success' },
} as const;
type StatusKey = keyof typeof STATUS;
/** What the server returns without a date range. */
const PERIOD = 'Last 60 days and all drafts';

/** Stock transfers between stores and divisions (STN). */
const MaterialTransfers: React.FC = () => {
  const { message, modal } = App.useApp();
  const { can } = usePermission();
  const canCreate = can('store.issue.create');
  const canPost = can('store.issue.post');
  const [notes, setNotes] = useState<TransferNote[]>([]);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<StatusKey>('ALL');
  const [search, setSearch] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setNotes(await apiService.get<TransferNote[]>('/store/transfers', { limit: 500 }));
    } catch (error) {
      message.error(apiMessage(error, 'The stock transfers could not be loaded. Try again.'));
    } finally {
      setLoading(false);
    }
  }, [message]);
  useEffect(() => { void load(); }, [load]);

  const matches = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return notes.filter(note => {
      const text = [note.mtnNumber, storeName(note.fromStore), storeName(note.toStore), note.purpose,
        ...note.lines.map(l => `${l.itemName} ${l.itemCode}`)].join(' ').toLowerCase();
      return words.every(word => text.includes(word));
    });
  }, [notes, search]);
  const rows = status === 'ALL' ? matches : matches.filter(note => note.status === status);

  const announce = (note: TransferNote) => modal.confirm({
    title: `${note.mtnNumber} posted`,
    content: `${totalsByUnit(note.lines)} moved from ${note.fromStore?.storeName} to ${note.toStore?.storeName}.`,
    icon: <CheckCircleOutlined />,
    okText: 'Print gate pass',
    cancelText: 'Close',
    onOk: () => printTransferGatePass(note),
  });

  const postDraft = (note: TransferNote) => modal.confirm({
    title: `Post ${note.mtnNumber}?`,
    content: `This moves ${totalsByUnit(note.lines)} from ${storeName(note.fromStore)} to ${storeName(note.toStore)}.`,
    okText: 'Post transfer',
    onOk: async () => {
      try {
        const posted = await apiService.patch<TransferNote>(`/store/transfers/${note.id}/post`, {});
        void load();
        announce(posted);
      } catch (error) {
        message.error(apiMessage(error, 'The transfer could not be posted. Try again.'));
        void load();
      }
    },
  });

  const exportRows = (mode: 'excel' | 'pdf' | 'print') => exportTransfers(rows, [
    PERIOD, `Status: ${STATUS[status].label}`, search.trim() && `Search: ${search.trim()}`, `${rows.length} transfers`,
  ].filter(Boolean).join(' · '), mode);

  const columns: ColumnsType<TransferNote> = [
    { title: 'STN number', dataIndex: 'mtnNumber', width: 150, render: value => <Text strong>{value}</Text> },
    { title: 'Date', dataIndex: 'transferDate', width: 120, render: formatDay },
    { title: 'From', key: 'from', render: (_, note) => storeName(note.fromStore) },
    { title: 'To', key: 'to', render: (_, note) => storeName(note.toStore) },
    { title: 'Items', key: 'items', width: 80, align: 'right', render: (_, note) => note.lines.length },
    { title: 'Quantity', key: 'quantity', align: 'right', render: (_, note) => <Text strong>{totalsByUnit(note.lines)}</Text> },
    { title: 'Status', dataIndex: 'status', width: 110, render: (value: string) => {
      const shown = STATUS[value as StatusKey];
      return <Tag color={shown?.color}>{shown?.label || value}</Tag>;
    } },
    { title: 'Actions', key: 'actions', width: 150, render: (_, note) => {
      if (note.status === 'POSTED') {
        return <Button size="small" icon={<PrinterOutlined />} onClick={() => printTransferGatePass(note)}>Gate pass</Button>;
      }
      return note.status === 'DRAFT' && canPost && note.canSend
        ? <Button size="small" type="primary" onClick={() => postDraft(note)}>Post transfer</Button> : null;
    } },
  ];

  return <div className="stn-register">
    <PageHeader icon={<SwapOutlined />} title="Stock Transfers (STN)" subtitle={`Move stock between stores and divisions. ${PERIOD}`}
      extra={canCreate || canPost
        ? <Button type="primary" icon={<PlusOutlined />} onClick={() => setSheetOpen(true)}>New transfer</Button> : null} />
    <Card>
      <div className="stn-toolbar">
        <StorePillTrack label="Transfer status">
          {(Object.keys(STATUS) as StatusKey[]).map(key => <button key={key} type="button" aria-pressed={status === key} onClick={() => setStatus(key)}>
            {STATUS[key].label} ({key === 'ALL' ? matches.length : matches.filter(note => note.status === key).length})
          </button>)}
        </StorePillTrack>
        <Input allowClear prefix={<SearchOutlined />} aria-label="Search transfers" placeholder="Search number, store or item"
          value={search} onChange={e => setSearch(e.target.value)} />
        <Space wrap>
          <Button icon={<FileExcelOutlined />} disabled={!rows.length} onClick={() => exportRows('excel')}>Export Excel</Button>
          <Button icon={<FilePdfOutlined />} disabled={!rows.length} onClick={() => exportRows('pdf')}>Export PDF</Button>
          <Button icon={<PrinterOutlined />} disabled={!rows.length} onClick={() => exportRows('print')}>Print View</Button>
        </Space>
      </div>
      <Table columns={columns} dataSource={rows} rowKey="id" loading={loading} scroll={{ x: 'max-content' }} pagination={{ pageSize: 15 }}
        locale={{ emptyText: notes.length ? 'No transfers match these filters' : 'No stock transfers in the last 60 days' }}
        expandable={{
          expandIcon: diagonalExpandIcon,
          expandedRowRender: note => <>
            {note.purpose && <p style={{ margin: '0 0 12px' }}><Text type="secondary">Purpose:</Text> {note.purpose}</p>}
            <Table size="small" pagination={false} rowKey="id" dataSource={note.lines} columns={[
              { title: 'Item', key: 'item', render: (_, line) => nameCode(line.itemName, line.itemCode) },
              { title: 'Quantity', key: 'quantity', align: 'right', render: (_, line) => `${formatQty(line.quantity)} ${line.uomCode || ''}` },
            ]} />
          </>,
        }} />
    </Card>
    {sheetOpen && <StockTransferSheet canCreate={canCreate} canPost={canPost} onClose={() => setSheetOpen(false)} onUncertain={() => void load()}
      onSaved={note => {
        setSheetOpen(false);
        void load();
        if (note.status === 'POSTED') announce(note);
        else message.success(`${note.mtnNumber} saved as a draft. No stock has moved yet.`);
      }} />}
  </div>;
};

export default MaterialTransfers;
