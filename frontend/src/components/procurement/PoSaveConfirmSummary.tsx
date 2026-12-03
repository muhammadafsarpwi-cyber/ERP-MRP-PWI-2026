import React from 'react';
import { Button, Modal, Table, Tag, theme } from 'antd';
import { CheckOutlined, ShoppingCartOutlined } from '@ant-design/icons';

export interface PoSummaryLine {
  key: string;
  itemCode: string;
  itemName: string;
  quantity: number;
  unit: string;
  rate: number;
  total: number;
}

export interface PoSaveSummary {
  isEdit: boolean;
  poNumber: string;
  divisionLabel: string;
  supplierLabel: string;
  origin: 'LOCAL' | 'IMPORT';
  currencyCode: string;
  exchangeRate?: number;
  warehouseLabel: string;
  lines: PoSummaryLine[];
  subtotal: number;
  gstAmount: number;
  discountAmount: number;
  grandTotal: number;
}

interface Props {
  summary: PoSaveSummary | null;
  saving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

const fmt = (v: number) => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Centered pre-save confirmation summary for a purchase order. */
const PoSaveConfirmSummary: React.FC<Props> = ({ summary, saving, onCancel, onConfirm }) => {
  const { token } = theme.useToken();
  const money = summary?.currencyCode === 'PKR' || !summary ? 'Rs' : summary.currencyCode;

  const row = (label: string, value: React.ReactNode) => (
    <div style={{ display: 'flex', gap: 6, minWidth: 0 }}>
      <span style={{ color: token.colorTextSecondary, whiteSpace: 'nowrap' }}>{label}:</span>
      <strong style={{ color: token.colorText, overflow: 'hidden', textOverflow: 'ellipsis' }}>{value}</strong>
    </div>
  );

  return (
    <Modal
      centered
      open={Boolean(summary)}
      width={760}
      zIndex={2000}
      maskClosable={!saving}
      closable={!saving}
      onCancel={() => { if (!saving) onCancel(); }}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <ShoppingCartOutlined style={{ color: token.colorPrimary }} />
          {summary?.isEdit ? 'Confirm Purchase Order Update' : 'Confirm New Purchase Order'}
        </span>
      }
      footer={[
        <Button key="cancel" onClick={onCancel} disabled={saving}>Cancel</Button>,
        <Button key="ok" type="primary" icon={<CheckOutlined />} loading={saving} onClick={onConfirm}>
          {summary?.isEdit ? 'Confirm & Update PO' : 'Confirm & Save PO'}
        </Button>,
      ]}
    >
      {summary && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px 16px',
              padding: '12px 14px', borderRadius: token.borderRadiusLG, background: token.colorFillAlter,
              border: `1px solid ${token.colorBorderSecondary}`, fontSize: 13,
            }}
          >
            {row('PO Number', <span style={{ fontFamily: 'monospace' }}>{summary.poNumber || 'Generated on save'}</span>)}
            {row('Division', summary.divisionLabel)}
            {row('Supplier', summary.supplierLabel)}
            {row('Origin', (
              <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                <Tag color={summary.origin === 'IMPORT' ? 'purple' : 'blue'} style={{ margin: 0 }}>
                  {summary.origin === 'IMPORT' ? 'Import' : 'Local'}
                </Tag>
                {summary.currencyCode}
                {summary.origin === 'IMPORT' && summary.currencyCode !== 'PKR'
                  ? ` @ ${summary.exchangeRate ? `${summary.exchangeRate} PKR` : 'rate not set'}`
                  : ''}
              </span>
            ))}
            {row('Target Warehouse', summary.warehouseLabel)}
          </div>

          <Table<PoSummaryLine>
            size="small"
            pagination={false}
            rowKey="key"
            dataSource={summary.lines}
            scroll={{ x: 560, y: 260 }}
            columns={[
              { title: '#', width: 44, render: (_v, _r, i) => i + 1 },
              {
                title: 'Item (Code & Name)',
                render: (_v, r) => (
                  <span>
                    <strong style={{ color: token.colorPrimary }}>{r.itemCode}</strong>
                    <span style={{ color: token.colorText }}> — {r.itemName}</span>
                  </span>
                ),
              },
              { title: 'Quantity', align: 'right', width: 120, render: (_v, r) => `${r.quantity.toLocaleString()} ${r.unit}` },
              { title: `Rate (${money})`, align: 'right', width: 120, render: (_v, r) => fmt(r.rate) },
              { title: `Total (${money})`, align: 'right', width: 130, render: (_v, r) => <strong>{fmt(r.total)}</strong> },
            ]}
          />

          <div
            style={{
              display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, fontSize: 13,
              padding: '10px 14px', borderRadius: token.borderRadiusLG, border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <span style={{ color: token.colorTextSecondary }}>
              Items: <strong style={{ color: token.colorText }}>{summary.lines.length}</strong>
              {'  ·  '}Subtotal: <strong style={{ color: token.colorText }}>{money} {fmt(summary.subtotal)}</strong>
              {'  ·  '}GST: <strong style={{ color: token.colorText }}>{money} {fmt(summary.gstAmount)}</strong>
              {summary.discountAmount > 0 && (
                <>{'  ·  '}Discount: <strong style={{ color: token.colorText }}>{money} {fmt(summary.discountAmount)}</strong></>
              )}
            </span>
            <span style={{ fontWeight: 800, color: token.colorSuccess, fontSize: 15 }}>
              Grand Total: {money} {fmt(summary.grandTotal)}
            </span>
          </div>
        </div>
      )}
    </Modal>
  );
};

export default PoSaveConfirmSummary;
