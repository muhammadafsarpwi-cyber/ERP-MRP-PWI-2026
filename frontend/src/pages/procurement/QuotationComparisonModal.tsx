import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, App, Button, Empty, Grid, Input, Modal, Space, Table, Tag, Typography, theme } from 'antd';
import { FileExcelOutlined, FilePdfOutlined, PrinterOutlined, ShoppingCartOutlined, WhatsAppOutlined } from '@ant-design/icons';
import { DraggableResizableModal } from '../../components/shared';
import { LoadingState } from '../../components/shared/LoadingState';
import { apiErrorMessage, useProcurementConfirm } from '../../components/procurement/procurementActions';
import { resolveQuotationIdentity } from '../../components/procurement/quotationIdentity';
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
    const failure = await convert(id, code, expectedUpdatedAt);
    if (failure) message.error(failure);
  }

  /** Creates the draft PO. Call only after the user has confirmed the award. Returns the reason when it fails. */
  async function convert(id: string, code: string, expectedUpdatedAt?: string, note?: string): Promise<string | undefined> {
    if (awardingId) return undefined;
    setAwardingId(id);
    try {
      const res = await apiService.post<{ data: { id: string; poCode: string } }>(
        '/procurement/quotations/' + id + '/convert-to-po', {
          expectedUpdatedAt,
          // A custom note replaces the server default, so keep the source reference.
          ...(note?.trim() && { notes: 'Converted from Quotation ' + code + '\nDirector approval note: ' + note.trim() }),
        });
      message.success('Draft purchase order created · ' + res.data.poCode);
      onSuccess();
      navigate('/procurement/orders?poId=' + res.data.id);
      return undefined;
    } catch (err) {
      return apiErrorMessage(err, 'Could not create the purchase order.');
    } finally {
      setAwardingId(null);
    }
  }
  return { award, convert, awardingId, allowed };
}

type Column = Comparison['columns'][number];

export default function QuotationComparisonModal({ rfqId, quotationIds, open, onClose, onAwardSuccess }: Props) {
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const { message } = App.useApp();
  const [data, setData] = useState<Comparison>();
  const [error, setError] = useState('');
  const [pick, setPick] = useState<Column>();
  const [note, setNote] = useState('');
  const [awardError, setAwardError] = useState('');
  const { convert, awardingId, allowed } = useAwardOrder(() => { onClose(); onAwardSuccess?.(); });
  const ids = quotationIds?.join(',');
  useEffect(() => {
    setData(undefined);
    setError('');
    setPick(undefined);
    if (!open || (!rfqId && !ids)) return;
    const controller = new AbortController();
    apiService.get<{ data: Statement }>('/procurement/quotations/statement', rfqId ? { rfqId } : { ids },
      { signal: controller.signal }).then(async ({ data: statement }) => {
        if (controller.signal.aborted) return;
        const quotes = await Promise.all(statement.quotes.map(quote =>
          resolveQuotationIdentity(quote, statement.rfq?.title, controller.signal)));
        if (!controller.signal.aborted) setData(compare({ ...statement, quotes }));
      }).catch(err => {
        if (!controller.signal.aborted) setError(apiErrorMessage(err, 'Could not load the selected quotations.'));
      });
    return () => controller.abort();
  }, [open, rfqId, ids]);

  const muted = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  // Deepen the status hues toward the theme ink so solid fills and text stay legible in every palette.
  const deep = (color: string) => `color-mix(in srgb, ${color} 62%, ${token.colorTextHeading})`;
  const emerald = deep(token.colorSuccess);
  const amber = deep(token.colorWarning);
  const badge = (background: string) => ({
    background, color: token.colorTextLightSolid, fontWeight: 600, margin: 0, whiteSpace: 'normal' as const,
  });
  const microLabel = { ...muted, textTransform: 'uppercase' as const, letterSpacing: '0.04em' };
  // Inverse surface: theme ink as the fill, container color as the text.
  const inkBar = { background: token.colorTextHeading, color: token.colorBgContainer };
  const card = (accent: string) => ({
    padding: 12, borderRadius: token.borderRadiusLG, background: token.colorBgContainer,
    border: `1px solid ${accent}`, borderLeftWidth: 4,
  });
  const isL1 = ({ eligible, complete, quoted }: Column) =>
    eligible && complete && quoted === data?.lowest && data.savings != null;
  const leadDays = ({ bid }: Column) => {
    const days = bid.lines.flatMap(l => l.days ?? []);
    return days.length ? Math.max(...days) : bid.days;
  };
  const itemCount = ({ bid }: Column) => new Set(bid.lines.map(l => l.itemId)).size;
  const exportSheet = (action: () => void) => {
    try { action(); } catch (err) { message.error(err instanceof Error ? err.message : 'Could not prepare the statement.'); }
  };
  return (<>
    <DraggableResizableModal title="Director Comparative Statement" open={open} onCancel={onClose}
      width={1320} height={760} footer={null} wrapClassName="director-statement-window">
      {/* The shared window controls are muted and use !important. Make this close control stand out. */}
      <style>{`.director-statement-window .erp-window-control-btn.erp-modal-close-btn:not(:hover) {
        background: ${token.colorTextHeading} !important;
        border-color: ${token.colorTextHeading} !important;
        color: ${token.colorBgContainer} !important;
      }
      .director-statement-window .erp-modal-close-btn .anticon { font-size: 16px !important; }`}</style>
      {error ? <Alert type="error" showIcon message={error} /> : !data ?
        <LoadingState title="Loading supplier quotations" /> : !data.columns.length ?
          <Empty description={'No supplier quotations received for ' + data.title} /> :
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 20, fontVariantNumeric: 'tabular-nums' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'center', justifyContent: 'space-between',
              ...inkBar, padding: 20, borderRadius: token.borderRadiusLG }}>
              <div style={{ display: 'grid', gap: 8, justifyItems: 'start' }}>
                <div style={{ fontSize: token.fontSizeSM, fontWeight: 600 }}>{data.title} · {data.rows.length} items · PKR</div>
                <strong style={{ ...badge(data.savings == null ? amber : emerald), fontSize: token.fontSizeLG, fontWeight: 700,
                  padding: '6px 12px', borderRadius: token.borderRadius }}>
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
              // The shared table styles read these variables with !important, so inline cell colors would lose.
              style={{ '--erp-table-header-bg': inkBar.background, '--erp-table-header-text': inkBar.color,
                '--erp-table-header-accent': token.colorPrimary } as React.CSSProperties}
              scroll={{ x: 220 + data.columns.length * 270 }}
              columns={[{
                title: 'Item / Required Qty', width: 220, fixed: screens.md ? 'left' : undefined,
                render: (_, r) => <div><div style={muted}>{r.itemCode}</div><strong>{r.itemName}</strong>
                  <div>{r.required == null ? 'Varies' : fmt(r.required)} {r.uom}</div></div>,
              }, ...data.columns.map(column => {
                const { bid, expired } = column;
                const best = isL1(column);
                return {
                key: bid.id, width: 270,
                onHeaderCell: () => ({
                  style: { '--erp-table-header-accent': best ? token.colorSuccess : token.colorPrimary } as React.CSSProperties,
                }),
                title: <div style={{ overflowWrap: 'anywhere', textTransform: 'none', letterSpacing: 'normal', display: 'grid',
                  gap: 4, justifyItems: 'start', fontSize: token.fontSizeSM, fontWeight: 400 }}>
                  {best && <Tag bordered={false} style={badge(emerald)}>L1 Lowest Bid</Tag>}
                  <div style={{ fontSize: token.fontSizeLG, fontWeight: 700 }}>{bid.supplier}</div>
                  <div style={{ fontSize: token.fontSize, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{bid.code}</div>
                  <div>{bid.rfqCode || 'Independent'} · {expired ? 'Expired' : bid.status}</div>
                  <div>Payment · {bid.terms || 'Not specified'}</div>
                  {bid.delivery && <div>Delivery · {bid.delivery}</div>}
                  {bid.validUntil && <div>Valid until {bid.validUntil}</div>}
                  <Tag bordered={false} style={badge(amber)}>Lead time · {lead(leadDays(column))}</Tag>
                </div>,
                render: (_: unknown, r: MatrixRow) => {
                  const c = r.cells[bid.id];
                  if (!c) return <Typography.Text type="secondary">Not quoted</Typography.Text>;
                  return <div style={card(c.best ? token.colorSuccess : token.colorBorder)}>
                    <div style={{ color: c.best ? emerald : token.colorText }}>
                      Unit rate <strong>{fmt(c.rate)}</strong> {c.best && <Tag bordered={false}
                        style={badge(emerald)}>L1 Best Rate</Tag>}
                    </div>
                    <div>Line total <strong>{fmt(c.total)}</strong></div>
                    <div style={muted}>{fmt(c.quantity)} {r.uom} · Lead time {lead(c.days)}</div>
                  </div>;
                },
                };
              })]}
              summary={() => <Table.Summary.Row>
                <Table.Summary.Cell index={0}><strong>Draft PO total · PKR</strong>
                  <div style={muted}>After discounts and tax</div></Table.Summary.Cell>
                {data.columns.map((column, index) => {
                  const { bid, complete, total, quoted, eligible } = column;
                  const best = isL1(column);
                  const canAward = eligible && allowed(bid.status);
                  const enabled = canAward && !awardingId;
                  return <Table.Summary.Cell index={index + 1} key={bid.id}>
                    <div style={{ ...card(best ? token.colorSuccess : eligible ? token.colorPrimary : token.colorBorder),
                      display: 'grid', gap: 8, justifyItems: 'start' }}>
                      <div style={muted}>Discount {fmt(bid.discount)}% · Tax {fmt(bid.tax)}%</div>
                      <strong style={{ fontSize: token.fontSizeXL, color: best ? emerald : token.colorText }}>{fmt(total)}</strong>
                      {quoted !== total && <Tag bordered={false} style={badge(amber)}>Quoted amount · {fmt(bid.amount)}</Tag>}
                      {best ? <Tag bordered={false} style={badge(emerald)}>L1 Lowest Bid</Tag>
                        : eligible && !complete ? <Tag bordered={false} style={badge(amber)}>Items or quantities differ</Tag>
                          : <div style={muted}>{eligible ? 'Complete package' : 'Not eligible for award'}</div>}
                      {bid.poCode ? <Tag bordered={false} style={badge(token.colorPrimary)}>PO created · {bid.poCode}</Tag> : <>
                        <Button block type="primary" size="large" icon={<ShoppingCartOutlined />}
                          style={{ height: 'auto', minHeight: token.controlHeightLG, whiteSpace: 'normal', fontWeight: 600,
                            ...(best && enabled && { background: emerald, borderColor: emerald, color: token.colorTextLightSolid }) }}
                          disabled={!enabled} onClick={() => { setNote(''); setAwardError(''); setPick(column); }}>
                          Award &amp; Convert to PO
                        </Button>
                        {eligible && !canAward && <div style={muted}>You do not have permission to award this quotation.</div>}
                      </>}
                    </div>
                  </Table.Summary.Cell>;
                })}
              </Table.Summary.Row>}
            />
            <div style={muted}>L1 compares quoted unit rates before discounts. Repeated lines use quantity-weighted rates and the longest lead time.
              Line totals include line discounts. Without a common RFQ quantity, matching offered quantities are used.
              Savings compare the highest and lowest eligible complete quoted totals.</div>
          </div>}
    </DraggableResizableModal>
    {pick && <Modal title="Confirm PO Award" open={open} centered width={600} zIndex={2000} maskClosable={false}
      closable={!awardingId} keyboard={!awardingId} onCancel={() => { if (!awardingId) setPick(undefined); }}
      cancelText="Cancel" cancelButtonProps={{ disabled: !!awardingId }}
      okText="Confirm & Create Purchase Order" confirmLoading={awardingId === pick.bid.id}
      onOk={async () => {
        setAwardError('');
        setAwardError(await convert(pick.bid.id, pick.bid.code, pick.bid.updatedAt, note) || '');
      }}>
      <div style={{ display: 'grid', gap: 20, fontVariantNumeric: 'tabular-nums' }}>
        {awardError && <Alert type="error" showIcon message="The purchase order was not created" description={awardError} />}
        <div style={{ ...inkBar, padding: 20, borderRadius: token.borderRadiusLG, display: 'grid', gap: 8,
          justifyItems: 'start', overflowWrap: 'anywhere', borderLeft: `4px solid ${isL1(pick) ? token.colorSuccess : token.colorPrimary}` }}>
          {isL1(pick) && <Tag bordered={false} style={badge(emerald)}>L1 Lowest Bid</Tag>}
          <strong style={{ fontSize: token.fontSizeXL, fontWeight: 700 }}>{pick.bid.supplier}</strong>
          <div>Quotation <strong>{pick.bid.code}</strong>{pick.bid.rfqCode && ' · ' + pick.bid.rfqCode}</div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 20 }}>
          {([
            ['Total PO value', 'PKR ' + fmt(pick.total)],
            ['Item count', fmt(itemCount(pick))],
            ['Lead time', lead(leadDays(pick))],
            ['Payment terms', pick.bid.terms || 'Not specified (PO defaults to NET 30)'],
          ]).map(([label, value], index) => <div key={label}>
            <div style={microLabel}>{label}</div>
            <strong style={{ fontSize: index ? token.fontSizeLG : token.fontSizeHeading3, fontWeight: 700,
              color: index ? token.colorText : isL1(pick) ? emerald : token.colorPrimaryText }}>{value}</strong>
          </div>)}
        </div>
        {(!pick.complete || pick.quoted !== pick.total) && <Alert type="warning" showIcon message={[
          !pick.complete && 'Items or quantities differ from the requirement.',
          pick.quoted !== pick.total && 'The supplier quoted PKR ' + fmt(pick.bid.amount) + ', which differs from the PO total.',
        ].filter(Boolean).join(' ')} />}
        <label>
          <div style={{ ...microLabel, marginBottom: 8 }}>Director approval note (optional)</div>
          <Input.TextArea rows={2} maxLength={500} showCount value={note} disabled={!!awardingId}
            placeholder="Saved in the purchase order notes" onChange={e => setNote(e.target.value)} />
        </label>
        <div style={muted}>This creates a draft purchase order for the entire quotation. Competing quotes for its RFQ will be
          rejected. Other RFQs are unchanged.</div>
      </div>
    </Modal>}
  </>);
}
