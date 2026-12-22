import React, { useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, DatePicker, Form, Input, InputNumber, Select, Table, Tooltip, theme } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useNavigate } from 'react-router-dom';
import dayjs, { type Dayjs } from 'dayjs';
import { ConfirmAndSuccessModal, type ConfirmAndSuccessPhase } from '../../../../components/shared';
import { EngineeringSheetModal } from '../../../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetFrame } from '../../../../components/procurement/ProcurementSheet';
import { SheetCancelButton } from '../../../../components/procurement/SheetCloseGuard';
import { usePermission } from '../../../../hooks/usePermission';
import {
  createRequisitions, describeOpenOrder, errorText, formatQty, formatTotals, partyLabel, totalsByUnit,
  type CreatedRequisition, type Party, type ReorderRow,
} from './reorderData';

export interface ReorderSelection { row: ReorderRow; quantity: number }
interface LineDraft { quantity: number | null; supplierId?: string; acknowledged: boolean }
interface FormValues { requiredDate: Dayjs; requestType: string; action: 'DRAFT' | 'SUBMIT'; notes?: string }

/** Today in Pakistan, whatever the computer's time zone is. */
const today = () => dayjs(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }));

/** Review sheet for the selected low-stock items. Creates one requisition per store. */
export default function ReorderRequisitionSheet({ selection, suppliers, onClose, onCreated }: {
  /** null keeps the sheet closed. */
  selection: ReorderSelection[] | null;
  suppliers: Party[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const { can } = usePermission();
  const canSubmit = can('procurement.requisition.submit');
  const [form] = Form.useForm<FormValues>();
  const action = Form.useWatch('action', form);
  const [drafts, setDrafts] = useState<Record<string, LineDraft>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [phase, setPhase] = useState<ConfirmAndSuccessPhase>('idle');
  const [failure, setFailure] = useState('');
  const [created, setCreated] = useState<CreatedRequisition[]>([]);

  useEffect(() => {
    if (!selection) return;
    setShowErrors(false);
    setDrafts(Object.fromEntries(selection.map(({ row, quantity }) => [row.key, {
      quantity,
      // An inactive preferred supplier cannot be suggested, so the line opens for quotation.
      supplierId: suppliers.some((s) => s.id === row.preferredSupplier?.id) ? row.preferredSupplier?.id : undefined,
      acknowledged: false,
    }])));
    form.setFieldsValue({ requiredDate: today().add(7, 'day'), requestType: 'STANDARD', action: 'DRAFT', notes: undefined });
    // The supplier list is loaded before the sheet can open; a refresh must not reset the user's choices.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection]);

  const stores = useMemo(() => {
    const groups = new Map<string, ReorderRow[]>();
    for (const { row } of selection || []) groups.set(row.storeId, [...(groups.get(row.storeId) || []), row]);
    return Array.from(groups.values());
  }, [selection]);

  const patch = (key: string, change: Partial<LineDraft>) =>
    setDrafts((current) => ({ ...current, [key]: { ...current[key], ...change } }));
  const lineError = (row: ReorderRow): string | null => {
    const draft = drafts[row.key];
    if (!draft) return null;
    if (!draft.quantity || draft.quantity <= 0) return 'Enter a quantity.';
    if (row.openOrders.length && !draft.acknowledged) return 'Confirm the additional order.';
    return null;
  };

  const generate = async () => {
    setShowErrors(true);
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const rows = (selection || []).map((s) => s.row);
    if (rows.some(lineError)) return;
    setPhase('saving');
    try {
      const result = await createRequisitions({
        requiredDate: values.requiredDate.format('YYYY-MM-DD'),
        requestType: values.requestType,
        submit: canSubmit && values.action === 'SUBMIT',
        notes: values.notes?.trim() || undefined,
        lines: rows.map((row) => ({
          storeId: row.storeId,
          itemId: row.itemId,
          quantity: drafts[row.key].quantity!,
          supplierId: drafts[row.key].supplierId,
          acknowledgeOpenOrders: drafts[row.key].acknowledged || undefined,
        })),
      });
      setCreated(result);
      setPhase('success');
      onCreated();
    } catch (error) {
      setFailure(errorText(error, 'The purchase requisition could not be created.'));
      setPhase('error');
    }
  };

  const columns: ColumnsType<ReorderRow> = [
    {
      title: 'Item', key: 'item',
      render: (_, row) => {
        const error = showErrors ? lineError(row) : null;
        return <div>
          <div style={{ fontWeight: 600 }}>{row.itemName}</div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
            {row.itemCode} · Available {formatQty(row.available)} of {formatQty(row.targetStock)} {row.uomCode}
            {row.linkedCustomer && <> · For {row.linkedCustomer.name}</>}
          </div>
          {row.openOrders.length > 0 && (
            <Checkbox checked={drafts[row.key]?.acknowledged} onChange={(e) => patch(row.key, { acknowledged: e.target.checked })}
              style={{ marginTop: 6, color: token.colorWarningText, fontSize: token.fontSizeSM }}>
              <Tooltip title={row.openOrders.map((o) => <div key={o.type + o.code}>{describeOpenOrder(o)}</div>)}>
                Already on {row.openOrders.map((o) => o.code).join(', ')}. Order more anyway
              </Tooltip>
            </Checkbox>
          )}
          {error && <div role="alert" style={{ color: token.colorErrorText, fontSize: token.fontSizeSM, marginTop: 4 }}>{error}</div>}
        </div>;
      },
    },
    {
      title: 'Order Qty', key: 'quantity', width: 180,
      render: (_, row) => (
        <InputNumber min={0} controls={false} value={drafts[row.key]?.quantity} addonAfter={row.uomCode}
          aria-label={`Order quantity for ${row.itemName}`} style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
          status={showErrors && !(Number(drafts[row.key]?.quantity) > 0) ? 'error' : undefined}
          onChange={(quantity) => patch(row.key, { quantity })} />
      ),
    },
    {
      title: 'Suggested Supplier', key: 'supplier', width: 300,
      render: (_, row) => (
        <Select allowClear showSearch optionFilterProp="label" placeholder="Open for quotation" style={{ width: '100%' }}
          aria-label={`Suggested supplier for ${row.itemName}`}
          value={drafts[row.key]?.supplierId} onChange={(supplierId) => patch(row.key, { supplierId })}
          options={suppliers.map((s) => ({ value: s.id, label: partyLabel(s) }))} />
      ),
    },
  ];

  const total = (rows: ReorderRow[]) =>
    formatTotals(totalsByUnit(rows.map((row) => ({ quantity: Number(drafts[row.key]?.quantity || 0), uomCode: row.uomCode }))));
  const codes = created.map((c) => c.requisitionCode).join(', ');
  const submitted = created[0]?.status === 'SUBMITTED';

  return <>
    <EngineeringSheetModal
      title={<div className="sheet-title" style={{ lineHeight: 1.3 }}>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', color: token.colorTextSecondary }}>
          STORE DEPARTMENT · PURCHASE REQUISITION · NEW
        </div>
        <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>
          Reorder {selection?.length || 0} {selection?.length === 1 ? 'item' : 'items'}
        </div>
      </div>}
      minimizedTitle="Purchase Requisition" open={Boolean(selection)} onCancel={onClose} width={1120} height={800} destroyOnHidden
      footer={[
        <SheetCancelButton key="cancel" />,
        <Button key="save" type="primary" loading={phase === 'saving'} onClick={() => void generate()}>
          Generate Purchase Requisition (PR)
        </Button>,
      ]}
    >
      <ProcurementSheetFrame form={form}>
        <h3>Requisition details</h3>
        <div className="sheet-fields">
          <Form.Item name="requiredDate" label="Required Date" rules={[{ required: true, message: 'Select the required date.' }]}>
            <DatePicker format="DD/MM/YYYY" allowClear={false} disabledDate={(d) => d.isBefore(today(), 'day')} />
          </Form.Item>
          <Form.Item name="requestType" label="Priority">
            <Select options={[{ value: 'STANDARD', label: 'Standard' }, { value: 'URGENT', label: 'Urgent' }]} />
          </Form.Item>
          <Form.Item name="action" label="Save As"
            extra={action === 'SUBMIT' ? 'Goes to the approver now.' : 'Can still be edited in Purchase Requisitions before it is submitted.'}>
            <Select options={[{ value: 'DRAFT', label: 'Draft' }, ...(canSubmit ? [{ value: 'SUBMIT', label: 'Submit for approval' }] : [])]} />
          </Form.Item>
          <Form.Item name="notes" label="Notes for Supply Chain">
            <Input placeholder="Optional" maxLength={2000} />
          </Form.Item>
        </div>
        {stores.map((rows) => (
          <section key={rows[0].storeId} style={{ marginBottom: 24 }}>
            <h3>{rows[0].storeName}</h3>
            <p className="sheet-note">
              {[rows[0].divisionName, stores.length > 1 ? 'This store gets its own requisition.' : ''].filter(Boolean).join(' · ')}
            </p>
            <Table<ReorderRow> rowKey="key" columns={columns} dataSource={rows} pagination={false} size="middle" scroll={{ x: 820 }}
              summary={() => (
                <Table.Summary.Row style={{ background: token.colorFillAlter }}>
                  <Table.Summary.Cell index={0}><strong>Total ({rows.length} {rows.length === 1 ? 'item' : 'items'})</strong></Table.Summary.Cell>
                  <Table.Summary.Cell index={1} colSpan={2}>
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{total(rows)}</strong>
                  </Table.Summary.Cell>
                </Table.Summary.Row>
              )} />
          </section>
        ))}
      </ProcurementSheetFrame>
    </EngineeringSheetModal>

    <ConfirmAndSuccessModal
      open={phase !== 'idle'}
      phase={phase}
      savingText="Generating..."
      savingSubtext="Creating the purchase requisition"
      referenceNumber={codes}
      successMessage={submitted
        ? 'Purchase requisition submitted for approval.'
        : 'Draft purchase requisition created. Submit it from Purchase Requisitions when it is ready.'}
      errorMessage={failure}
      summaryRows={created.map((c) => ({
        label: c.requisitionCode, value: `${c.storeName}, ${c.lineCount} ${c.lineCount === 1 ? 'item' : 'items'}`,
      }))}
      extraSuccessAction={can('procurement.requisition.view') ? {
        label: 'Open Purchase Requisitions',
        onClick: () => navigate('/procurement/requisitions', {
          state: created.length === 1 ? { plannerRequisitionCode: created[0].requisitionCode } : undefined,
        }),
      } : undefined}
      onConfirm={() => void generate()}
      onCancel={() => setPhase('idle')}
      onOk={() => setPhase('idle')}
    />
  </>;
}
