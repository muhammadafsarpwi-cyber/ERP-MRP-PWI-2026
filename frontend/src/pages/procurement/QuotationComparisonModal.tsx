import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, App, Button, Empty, Grid, Space, Table, Tag, Typography, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined, PrinterOutlined, WhatsAppOutlined } from '@ant-design/icons';
import { DraggableResizableModal } from '../../components/shared';
import { LoadingState } from '../../components/shared/LoadingState';
import { apiErrorMessage, useProcurementConfirm } from '../../components/procurement/procurementActions';
import { usePermission } from '../../hooks/usePermission';
import apiService from '../../services/api';
import { compare, Comparison, fmt, lead, MatrixRow, Statement } from './comparison';
import { directorExcel, directorPdf, shareStatement } from './statementExports';

interface Props {
  rfqId: string | null;
  quotationIds?: string[];
  open: boolean;
  onClose: () => void;
  onAwardSuccess?: () => void;
}

export function useAwardOrder(onSuccess: () => void) {
  const { message } = App.useApp();
  const confirm = useProcurementConfirm();
  const navigate = useNavigate();
  const { can, isAdmin } = usePermission();
  const [awardingId, setAwardingId] = useState<string | null>(null);
  const allowed = (status: string) => isAdmin || (can('procurement.order.create')
    && (status === 'SELECTED' || can('procurement.quotation.select')));

  async function award(id: string, code: string, detail: string, expectedUpdatedAt?: string) {
    if (awardingId || !await confirm({
      title: 'Create a draft purchase order from ' + code + '?',
      content: <Space direction="vertical"><strong>{detail}</strong>
        This orders the entire quotation. Competing quotes for its RFQ will be rejected. Other RFQs are unchanged.
      </Space>,
      okText: 'Award & Create Draft PO',
    })) return;
    setAwardingId(id);
    try {
      const res = await apiService.post<{ data: { id: string; poCode: string } }>(
        '/procurement/quotations/' + id + '/convert-to-po', { expectedUpdatedAt });
      message.success('Draft purchase order created · ' + res.data.poCode);
      onSuccess();
      navigate('/procurement/orders?poId=' + res.data.id);
    } catch (err) {
      message.error(apiErrorMessage(err, 'Could not create the purchase order.'));
    } finally {
      setAwardingId(null);
    }
  }
  return { award, awardingId, allowed };
}

export default function QuotationComparisonModal({ rfqId, quotationIds, open, onClose, onAwardSuccess }: Props) {
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const { message } = App.useApp();
  const [data, setData] = useState<Comparison>();
  const [error, setError] = useState('');
  const { award, awardingId, allowed } = useAwardOrder(() => { onClose(); onAwardSuccess?.(); });
  const ids = quotationIds?.join(',');
  useEffect(() => {
    setData(undefined);
    setError('');
    if (!open || (!rfqId && !ids)) return;
    const controller = new AbortController();
    apiService.get<{ data: Statement }>('/procurement/quotations/statement', rfqId ? { rfqId } : { ids },
      { signal: controller.signal }).then(res => {
        if (!controller.signal.aborted) setData(compare(res.data));
      }).catch(err => {
        if (!controller.signal.aborted) setError(apiErrorMessage(err, 'Could not load the selected quotations.'));
      });
    return () => controller.abort();
  }, [open, rfqId, ids]);

  const muted = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  const exportSheet = (action: () => void) => {
    try { action(); } catch (err) { message.error(err instanceof Error ? err.message : 'Could not prepare the statement.'); }
  };
  return (
    <DraggableResizableModal title="Director Comparative Statement" open={open} onCancel={onClose}
      width={1320} height={760} footer={null}>
      {error ? <Alert type="error" showIcon message={error} /> : !data ?
        <LoadingState title="Loading supplier quotations" /> : !data.columns.length ?
          <Empty description={'No supplier quotations received for ' + data.title} /> :
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 20, fontVariantNumeric: 'tabular-nums' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <div style={muted}>{data.title} · {data.rows.length} items · PKR</div>
                <strong style={{ fontSize: token.fontSizeLG, color: data.savings == null ? token.colorText : token.colorSuccessText }}>
                  {data.summary}
                </strong>
              </div>
              <Space wrap>
                <Button icon={<PrinterOutlined />} onClick={() => exportSheet(() => directorPdf(data, true))}>Print Director Sheet</Button>
                <Button icon={<FilePdfOutlined />} onClick={() => exportSheet(() => directorPdf(data))}>Export PDF</Button>
                <Button icon={<FileExcelOutlined />} onClick={() => exportSheet(() => directorExcel(data))}>Export Excel</Button>
                <Button icon={<WhatsAppOutlined />} onClick={() => shareStatement(data)}>Share via WhatsApp</Button>
              </Space>
            </div>
            <Table<MatrixRow> rowKey="key" dataSource={data.rows} pagination={false} bordered
              scroll={{ x: 220 + data.columns.length * 270 }}
              columns={[{
                title: 'Item / Required Qty', width: 220, fixed: screens.md ? 'left' : undefined,
                render: (_, r) => <div><div style={muted}>{r.itemCode}</div><strong>{r.itemName}</strong>
                  <div>{r.required == null ? 'Varies' : fmt(r.required)} {r.uom}</div></div>,
              }, ...data.columns.map(({ bid, expired }) => ({
                key: bid.id, width: 270,
                title: <div style={{ overflowWrap: 'anywhere' }}>
                  <div style={{ fontSize: token.fontSizeLG }}>{bid.supplier}</div>
                  <div style={muted}>{bid.code} · {bid.rfqCode || 'Independent'} · {expired ? 'Expired' : bid.status}</div>
                  <div>Payment · {bid.terms || 'Not specified'}</div>
                  {bid.delivery && <div>Delivery · {bid.delivery}</div>}
                  {bid.validUntil && <div style={muted}>Valid until {bid.validUntil}</div>}
                </div>,
                render: (_: unknown, r: MatrixRow) => {
                  const c = r.cells[bid.id];
                  if (!c) return <Typography.Text type="secondary">Not quoted</Typography.Text>;
                  return <div style={{ padding: 10, borderRadius: token.borderRadiusLG,
                    background: c.best ? token.colorSuccessBg : token.colorFillAlter }}>
                    <div style={{ color: c.best ? token.colorSuccessText : token.colorText }}>
                      Unit rate <strong>{fmt(c.rate)}</strong> {c.best && <Tag bordered={false}
                        style={{ background: token.colorSuccess, color: token.colorTextLightSolid, margin: 0 }}>L1 Best Rate</Tag>}
                    </div>
                    <div>Line total <strong>{fmt(c.total)}</strong></div>
                    <div style={muted}>{fmt(c.quantity)} {r.uom} · Lead time {lead(c.days)}</div>
                  </div>;
                },
              }))]}
              summary={() => <Table.Summary.Row>
                <Table.Summary.Cell index={0}><strong>Draft PO total · PKR</strong>
                  <div style={muted}>After discounts and tax</div></Table.Summary.Cell>
                {data.columns.map(({ bid, complete, total, quoted, eligible }, index) => {
                  const best = eligible && complete && quoted === data.lowest && data.savings != null;
                  return <Table.Summary.Cell index={index + 1} key={bid.id}>
                    <div style={muted}>Discount {fmt(bid.discount)}% · Tax {fmt(bid.tax)}%</div>
                    <strong style={{ fontSize: token.fontSizeXL, color: best ? token.colorSuccessText : token.colorText }}>{fmt(total)}</strong>
                    {quoted !== total && <div style={{ color: token.colorWarningText }}>Quoted amount · {fmt(bid.amount)}</div>}
                    <div style={{ ...muted, marginBottom: 8 }}>{!eligible ? 'Excluded from ranking' : !complete ?
                      'Items or quantities differ' : best ? 'Lowest complete package' : 'Complete package'}</div>
                    {bid.poCode ? <Tag>{bid.poCode}</Tag> :
                      <Button block type={best ? 'primary' : 'default'} style={{ height: 'auto', whiteSpace: 'normal' }}
                        disabled={!eligible || !allowed(bid.status) || !!awardingId} loading={awardingId === bid.id}
                        onClick={() => award(bid.id, bid.code, [bid.supplier, bid.rfqCode, 'PKR ' + fmt(total),
                          !complete && 'Items or quantities differ', quoted !== total && 'Quoted amount differs'].filter(Boolean).join(' · '), bid.updatedAt)}>
                        Award &amp; Convert to Purchase Order (PO)
                      </Button>}
                  </Table.Summary.Cell>;
                })}
              </Table.Summary.Row>}
            />
            <div style={muted}>L1 compares quoted unit rates before discounts. Repeated lines use quantity-weighted rates and the longest lead time.
              Line totals include line discounts. Without a common RFQ quantity, matching offered quantities are used.
              Savings compare the highest and lowest eligible complete quoted totals.</div>
          </div>}
    </DraggableResizableModal>
  );
}
