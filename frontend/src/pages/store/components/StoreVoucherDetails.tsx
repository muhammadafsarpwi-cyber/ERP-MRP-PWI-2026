import React, { useEffect, useState } from 'react';
import { Button, Modal, Popover, Space, Table, Tag, theme } from 'antd';
import { CloseOutlined, FileTextOutlined, UserOutlined } from '@ant-design/icons';
import apiService from '../../../services/api';
import { formatSin } from '../../../utils/storeIssueExport';
import { amount, bounded, quantities, storeItems, valueOf, type Line, type Voucher } from './storeVoucherData';
import { usePermission } from '../../../hooks/usePermission';

export const pretty = (text: string) => text.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

type Balance = { itemId: string; available: number | null; uomCode?: string };

function StockBreakdown({ row }: { row: Voucher }) {
  const { token } = theme.useToken();
  const { can } = usePermission();
  const readStore = can('store.item.view');
  const readInventory = can('inventory.view');
  const [stock, setStock] = useState<Map<string, Balance>>();
  useEffect(() => {
    const request = new AbortController();
    const load = async () => {
      const result = new Map<string, Balance>();
      const ids = [...new Set(row.lines.map(l => l.itemId).filter(Boolean))];
      if (row.storeId && readStore) {
        const items = await storeItems(row.storeId, request.signal).catch(() => []);
        items.forEach(i => result.set(i.itemId, { itemId: i.itemId, available: i.availableStock ?? null, uomCode: i.item?.uomCode }));
      }
      if (row.warehouseId && readInventory) {
        // The preview endpoint keeps only one batch per item. Request consolidated balances instead.
        await bounded(ids.filter(id => !result.has(id)), request.signal, async itemId => {
          const res = await apiService.get<{ data: Array<Balance & { uom?: { code: string } }> }>('/inventory/balances', {
            warehouseId: row.warehouseId, itemId, consolidate: true, limit: 1,
          }, { signal: request.signal }).catch(() => null);
          const balance = res?.data?.[0];
          if (balance) result.set(itemId, { ...balance, uomCode: balance.uom?.code });
        });
      }
      return result;
    };
    load().catch(() => new Map<string, Balance>()).then(result => {
      if (!request.signal.aborted) setStock(result);
    });
    return () => request.abort();
  }, [row, readStore, readInventory]);
  return <div style={{ width: row.grn ? 'min(660px, calc(100vw - 56px))' : 'min(510px, calc(100vw - 56px))', fontVariantNumeric: 'tabular-nums' }}>
    <strong>{row.number} · {row.store}</strong>
    <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, marginBlock: token.marginXS }}>
      {stock ? 'Available warehouse stock' : 'Checking warehouse stock…'}
    </div>
    <div style={{ maxHeight: '48vh', overflowY: 'auto' }}>
      {row.lines.map(line => {
        const balance = stock?.get(line.itemId);
        return <div key={line.id} style={{ display: 'grid', gridTemplateColumns: row.grn ? 'minmax(130px, 1fr) repeat(3, minmax(110px, auto))' : 'minmax(0, 1fr) auto auto',
          gap: token.marginSM, alignItems: 'center', paddingBlock: token.paddingXS,
          borderTop: `1px solid ${token.colorBorderSecondary}` }}>
          <div style={{ overflowWrap: 'anywhere' }}>
            <div style={{ fontSize: token.fontSizeSM, color: token.colorPrimaryText }}>{line.code}</div>
            <strong>{line.name}</strong>
          </div>
          <div>{row.grn && <><small>Received</small><br /></>}{formatSin(line.qty)} {line.unit}<div style={{ fontSize: token.fontSizeSM }}>{pretty(line.condition)}</div></div>
          {row.grn && <div style={{ textAlign: 'right' }}><small>Unit Rate ({row.grn.currency})</small><br />
            {amount(line.unitRate ?? null)}</div>}
          <div style={{ textAlign: 'right' }}><small>Available</small><br />
            <strong>{!stock ? '…' : balance?.available == null ? 'Unavailable'
              : formatSin(Number(balance.available)) + ' ' + (balance.uomCode || line.unit)}</strong>
          </div>
        </div>;
      })}
    </div>
  </div>;
}

export function VoucherItems({ row }: { row: Voucher }) {
  const { token } = theme.useToken();
  const [open, setOpen] = useState(false);
  if (!row.lines.length) return <span>{row.missing ? 'Details unavailable' : '—'}</span>;
  const more = row.lines.length - 2;
  const pill: React.CSSProperties = {
    display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap', minWidth: 0,
    background: token.colorFillAlter, borderRadius: 999, paddingInline: token.paddingXS,
    border: `1px solid ${token.colorBorderSecondary}`, lineHeight: '24px', fontSize: token.fontSizeSM,
  };
  return <Popover trigger={['hover', 'focus']} mouseEnterDelay={0.2} open={open} onOpenChange={setOpen}
    content={open && <StockBreakdown row={row} />}>
    <div tabIndex={0} aria-label={`Items and available stock for ${row.number}`} style={{
      display: 'flex', alignItems: 'center', width: 456, gap: token.marginXS, cursor: 'help', paddingBlock: token.paddingXS }}>
      {row.lines.slice(0, 2).map(line => <span key={line.id} style={{ ...pill, flex: '0 1 auto', overflow: 'hidden' }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{line.name}</span>
        <strong style={{ flexShrink: 0 }}>&nbsp;· {formatSin(line.qty)} {line.unit}</strong>
      </span>)}
      {more > 0 && <span style={{ ...pill, color: token.colorPrimaryText, background: token.colorPrimaryBg,
        fontWeight: 600, flexShrink: 0 }}>+{more} more {more === 1 ? 'item' : 'items'}</span>}
    </div>
  </Popover>;
}

export function VoucherDetails({ row, receipt, close, actions }: {
  row: Voucher; receipt: boolean; close: () => void; actions: React.ReactNode;
}) {
  const { token } = theme.useToken();
  const qtyLabel = receipt ? 'Received' : 'Returned';
  const card = (title: string, icon: React.ReactNode, fields: [string, string][]) => (
    <section style={{ background: token.colorBgContainer, border: `1px solid ${token.colorBorderSecondary}`,
      borderRadius: token.borderRadiusLG, padding: token.paddingLG }}>
      <Space style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}><span style={{ color: token.colorPrimary }}>{icon}</span>{title}</Space>
      <dl style={{ margin: 0, marginTop: token.marginLG, display: 'grid', gap: token.marginLG,
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, max(185px, 45%)), 1fr))' }}>
        {fields.map(([key, value], index) => <div key={key} style={{ gridColumn: index === fields.length - 1 ? '1 / -1' : undefined }}>
          <dt style={{ textTransform: 'uppercase', color: token.colorTextSecondary, fontWeight: 600, fontSize: token.fontSizeSM }}>{key}</dt>
          <dd style={{ margin: 0, marginTop: token.marginXXS, fontWeight: 700, overflowWrap: 'anywhere',
            whiteSpace: value === row.stamp ? 'nowrap' : 'pre-wrap' }}>{value || '—'}</dd>
        </div>)}
      </dl>
    </section>
  );
  return <Modal open onCancel={close} footer={null} centered width={1060} style={{ maxWidth: '96vw' }}
    wrapClassName="erp-draggable-modal-wrap" closable={false}
    styles={{ content: { padding: 0, overflow: 'hidden', background: token.colorBgContainer },
      body: { padding: 0, display: 'flex', flexDirection: 'column', maxHeight: '90dvh', fontVariantNumeric: 'tabular-nums' } }}>
    <header style={{ display: 'flex', gap: token.marginMD, justifyContent: 'space-between', alignItems: 'center',
      flexWrap: 'wrap', padding: token.paddingLG }}>
      <Space><strong style={{ fontSize: token.fontSizeLG }}>{receipt ? 'Goods Receipt' : 'Material Return'}</strong>
        <Tag>{pretty(row.status)}</Tag></Space>
      <Space wrap>{actions}<Button type="text" icon={<CloseOutlined />} onClick={close}>Close</Button></Space>
    </header>
    <div style={{ padding: token.paddingLG, overflowY: 'auto', background: token.colorBgLayout }}>
      <div style={{ display: 'grid', gap: token.marginLG, marginBottom: token.marginLG,
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 450px), 1fr))' }}>
        {card(receipt ? 'Voucher & Source' : 'Voucher & Destination', <FileTextOutlined />, [
          ...(row.grn ? [['Receipt Code', row.grn.code], ['GRN Number', row.grn.number],
            ['Division', row.division]] : [['Return #', row.number]]) as [string, string][], ['Date & Time (PKT)', row.stamp],
          [receipt ? 'Supplier' : 'Returning Department', row.party], ['Destination Store', row.store],
          [receipt ? 'PR → PO Reference' : 'Issue Note', row.reference],
        ])}
        {card('Personnel & Notes', <UserOutlined />, [
          [receipt ? 'Received By' : 'Returned By', row.personnel], [receipt ? 'Inspected By' : 'Reason', row.reason],
          ...(row.grn ? [['Delivery Note', row.grn.delivery || '—'], ['Value Basis', 'Accepted quantity before tax']] : []) as [string, string][],
          ['Remarks', row.notes],
        ])}
      </div>
      <Table<Line> rowKey="id" pagination={false} size="small" scroll={{ x: 850 }} dataSource={row.lines}
        columns={[
          { title: '#', width: 42, render: (_, __, index) => index + 1 },
          { title: 'Item Code', dataIndex: 'code', width: 138 },
          { title: 'Item Description', dataIndex: 'name', render: (name, line) => <><strong>{name}</strong>
            {line.remarks && <div style={{ color: token.colorTextSecondary }}>{line.remarks}</div>}</> },
          { title: 'UOM', dataIndex: 'unit', width: 80 },
          { title: qtyLabel + ' Qty', dataIndex: 'qty', width: 136, align: 'right', render: (qty, l) => <>{formatSin(qty)}
            {receipt && l.accepted != null && l.accepted !== qty && <div>Accepted {formatSin(l.accepted)}</div>}</> },
          { title: receipt ? 'Unit Rate (' + row.grn?.currency + ')' : 'Condition', width: 130,
            align: receipt ? 'right' : undefined, render: (_, l) => receipt ? amount(l.unitRate ?? null) : <Tag>{pretty(l.condition)}</Tag> },
          { title: 'Value (PKR)', dataIndex: 'value', align: 'right', width: 155, render: amount },
        ]} summary={() => <Table.Summary.Row style={{ fontWeight: 700, background: token.colorFillAlter }}>
          <Table.Summary.Cell index={0} colSpan={4}>Total</Table.Summary.Cell>
          <Table.Summary.Cell index={4} align="right">{quantities(row.lines)}</Table.Summary.Cell>
          <Table.Summary.Cell index={5} />
          <Table.Summary.Cell index={6} align="right">{amount(valueOf(row.lines))}</Table.Summary.Cell>
        </Table.Summary.Row>} />
    </div>
  </Modal>;
}
