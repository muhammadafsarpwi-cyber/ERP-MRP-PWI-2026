import React, { useEffect, useState } from 'react';
import { App, Button, Form, Input, InputNumber, Select, theme } from 'antd';
import { EngineeringSheetModal } from '../../../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetFrame } from '../../../../components/procurement/ProcurementSheet';
import { SheetCancelButton } from '../../../../components/procurement/SheetCloseGuard';
import apiService from '../../../../services/api';
import StockLevelBar from './StockLevelBar';
import {
  LEAD_TIME_LABEL, MAX_LEAD_TIME_DAYS, STOCK_LEVEL_FIELDS, STOCK_LEVEL_LABELS, stockLevelErrors, suggestedOrderQty, type StockLevelField, type StockLevels,
} from '../stockLevels/stockLevelModel';
import { errorText, formatQty, partyLabel, saveItemLinks, type ItemLink, type Parties, type Party } from './reorderData';

export interface StoreItemSheetRecord extends StockLevels {
  itemId: string;
  itemCode: string;
  itemName: string;
  uomCode?: string;
  category?: string;
  /** Store whose levels are edited. Empty when the item is shown across all stores. */
  storeId?: string;
  storeName?: string;
  locationDetail: string | null;
  /** On hand less reserved, in the stores being shown. */
  availableStock: number;
}

export type StoreItemLevels = Partial<Pick<StoreItemSheetRecord, 'locationDetail' | 'minimumStock' | 'reorderLevel' | 'maximumStock'>>;

interface FormValues {
  locationDetail?: string;
  minimumStock?: number | null;
  reorderLevel?: number | null;
  maximumStock?: number | null;
  leadTimeDays?: number | null;
  preferredSupplierId?: string;
  linkedCustomerId?: string;
}

const levelsOf = (values: Partial<Record<StockLevelField, number | null>>): StockLevels => ({
  minimumStock: Number(values.minimumStock || 0),
  reorderLevel: Number(values.reorderLevel || 0),
  maximumStock: Number(values.maximumStock || 0),
});

/** Active parties, plus the saved one when it has since become inactive. */
const partyOptions = (list: Party[], saved?: Party | null) =>
  [...(saved && !list.some((p) => p.id === saved.id) ? [saved] : []), ...list]
    .map((p) => ({ value: p.id, label: partyLabel(p) }));

/** Store Item Engineering Sheet: storage, stock levels, and optional supplier / customer links. */
export default function StoreItemSheet({ record, link, linksReady, parties, onClose, onLevelsSaved, onLinkSaved }: {
  record: StoreItemSheetRecord | null;
  link?: ItemLink;
  /** false when the saved links could not be loaded; the pickers are then locked. */
  linksReady: boolean;
  parties: Parties;
  onClose: () => void;
  onLevelsSaved: (itemId: string, levels: StoreItemLevels) => void;
  onLinkSaved: (link: ItemLink) => void;
}) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const levels = levelsOf({
    minimumStock: Form.useWatch('minimumStock', form),
    reorderLevel: Form.useWatch('reorderLevel', form),
    maximumStock: Form.useWatch('maximumStock', form),
  });
  const available = record?.availableStock ?? 0;
  const orderQty = suggestedOrderQty(available, levels);
  const [saving, setSaving] = useState(false);
  /** The links the pickers were filled with. Undefined until they are loaded. */
  const [savedLinks, setSavedLinks] = useState<{ supplierId: string | null; customerId: string | null; leadTimeDays: number }>();

  // Fill the form when an item is opened. Later refreshes must not overwrite what the user typed.
  useEffect(() => {
    if (!record) return;
    form.resetFields();
    form.setFieldsValue({
      locationDetail: record.locationDetail || undefined,
      minimumStock: record.minimumStock,
      reorderLevel: record.reorderLevel,
      maximumStock: record.maximumStock,
    });
    setSavedLinks(undefined);
  }, [record, form]);

  // The links may finish loading after the sheet opens. Fill the pickers once, then leave them to the user.
  useEffect(() => {
    if (!record || !linksReady || savedLinks) return;
    form.setFieldsValue({ preferredSupplierId: link?.preferredSupplier?.id, linkedCustomerId: link?.linkedCustomer?.id, leadTimeDays: link?.leadTimeDays ?? 0 });
    setSavedLinks({
      supplierId: link?.preferredSupplier?.id || null, customerId: link?.linkedCustomer?.id || null, leadTimeDays: link?.leadTimeDays ?? 0,
    });
  }, [record, linksReady, link, savedLinks, form]);

  // The levels limit each other, so an edit to one checks all three.
  useEffect(() => {
    if (record) form.validateFields(STOCK_LEVEL_FIELDS).catch(() => undefined);
  }, [record, form, levels.minimumStock, levels.reorderLevel, levels.maximumStock]);

  const save = async () => {
    if (!record) return;
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const levels = {
      locationDetail: values.locationDetail?.trim() || null,
      ...levelsOf(values),
    };
    // Send only what changed, so an open sheet does not undo someone else's edit.
    const levelChanges = {
      ...(levels.locationDetail !== (record.locationDetail || null) && { locationDetail: levels.locationDetail }),
      // The three levels go together, so a store that had other levels never ends up with them out of order.
      ...(STOCK_LEVEL_FIELDS.some((f) => levels[f] !== record[f]) && {
        minStock: levels.minimumStock, reorderLevel: levels.reorderLevel, maxStock: levels.maximumStock,
      }),
    };
    const supplierId = values.preferredSupplierId || null;
    const customerId = values.linkedCustomerId || null;
    const leadTimeDays = Number(values.leadTimeDays || 0);
    const linkChanges = savedLinks ? {
      ...(supplierId !== savedLinks.supplierId && { preferredSupplierId: supplierId }),
      ...(customerId !== savedLinks.customerId && { linkedCustomerId: customerId }),
      ...(leadTimeDays !== savedLinks.leadTimeDays && { leadTimeDays }),
    } : {};

    setSaving(true);
    try {
      // Links first: they are validated on the server, so a rejected supplier leaves the levels unchanged.
      if (Object.keys(linkChanges).length) {
        onLinkSaved(await saveItemLinks(record.itemId, linkChanges));
        setSavedLinks({ supplierId, customerId, leadTimeDays });
      }
      if (Object.keys(levelChanges).length) {
        try {
          await apiService.put(`/store/items/${record.itemId}/inline-sync`, { storeId: record.storeId, ...levelChanges });
        } catch (error) {
          const reason = errorText(error, 'Stock levels could not be saved.');
          throw new Error(Object.keys(linkChanges).length ? `Supplier, customer and lead time saved, but the stock levels were not: ${reason}` : reason);
        }
        onLevelsSaved(record.itemId, {
          ...('locationDetail' in levelChanges && { locationDetail: levels.locationDetail }),
          ...('minStock' in levelChanges && { minimumStock: levels.minimumStock }),
          ...('reorderLevel' in levelChanges && { reorderLevel: levels.reorderLevel }),
          ...('maxStock' in levelChanges && { maximumStock: levels.maximumStock }),
        });
      }
      message.success(`${record.itemName} saved.`);
      onClose();
    } catch (error) {
      message.error(errorText(error, 'The store item could not be saved.'));
    } finally {
      setSaving(false);
    }
  };

  const unit = record?.uomCode;
  const level = (name: StockLevelField, extra: string) => (
    <Form.Item name={name} label={STOCK_LEVEL_LABELS[name]} extra={extra}
      rules={[({ getFieldsValue }) => ({
        validator: () => {
          const typed = levelsOf(getFieldsValue(STOCK_LEVEL_FIELDS));
          // Levels nobody edited are not checked, so an old mismatch does not block a supplier change.
          if (!record || STOCK_LEVEL_FIELDS.every((f) => typed[f] === record[f])) return Promise.resolve();
          const reason = stockLevelErrors(typed)[name];
          return reason ? Promise.reject(new Error(reason)) : Promise.resolve();
        },
      })]}>
      <InputNumber min={0} controls={false} addonAfter={unit || undefined} style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }} />
    </Form.Item>
  );

  return <EngineeringSheetModal
    title={<div className="sheet-title" style={{ lineHeight: 1.3 }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', color: token.colorTextSecondary }}>
        STORE DEPARTMENT · STORE ITEM · EDIT
      </div>
      <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>
        {record?.itemName}
      </div>
    </div>}
    minimizedTitle="Store Item" open={Boolean(record)} onCancel={onClose} width={960} height={700} destroyOnHidden
    footer={[
      <SheetCancelButton key="cancel" />,
      <Button key="save" type="primary" loading={saving} onClick={() => void save()}>Save Store Item</Button>,
    ]}
  >
    <ProcurementSheetFrame form={form}>
      <h3>Item details</h3>
      <div className="sheet-fields">
        <Form.Item label="Item Code"><Input value={record?.itemCode} readOnly /></Form.Item>
        <Form.Item label="Category"><Input value={record?.category || '—'} readOnly /></Form.Item>
        <Form.Item name="locationDetail" label="Storage Location"><Input placeholder="e.g. Rack A-01 / Bin 14" maxLength={150} /></Form.Item>
      </div>
      <h3>Stock levels</h3>
      <p className="sheet-note">
        {record?.storeName ? `These levels apply to ${record.storeName} and the Item Master.` : 'These levels apply to every store that holds this item.'}
        {' '}Set all three to 0 to turn them off.
      </p>
      <div className="sheet-fields">
        {level('minimumStock', 'The safety floor. Stock should not fall below it.')}
        {level('reorderLevel', 'Low Stock lists the item at or below this level.')}
        {level('maximumStock', 'Orders are suggested up to this level.')}
        <Form.Item name="leadTimeDays" label={LEAD_TIME_LABEL}
          extra={savedLinks ? 'From ordering to delivery, for every store. It sets the required date of a requisition.'
            : 'The lead time could not be loaded. Reload the page to edit it.'}>
          <InputNumber min={0} max={MAX_LEAD_TIME_DAYS} precision={0} controls={false} addonAfter="Days" disabled={!savedLinks}
            style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }} />
        </Form.Item>
        <Form.Item label="Order Qty" style={{ gridColumn: '1 / -1' }}
          extra={orderQty > 0 ? `Maximum Stock ${formatQty(levels.maximumStock)} less available ${formatQty(available)}.`
            : levels.reorderLevel > 0 && levels.maximumStock > 0
              ? 'No order is needed at the current stock.' : 'Set a Reorder Level and a Maximum Stock to get an order quantity.'}>
          <Input value={formatQty(orderQty)} addonAfter={unit || undefined} readOnly aria-live="polite"
            style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }} />
        </Form.Item>
      </div>
      <div style={{ marginBottom: token.marginLG }}>
        <StockLevelBar available={available} levels={levels} uomCode={unit} orderQuantity={orderQty} />
      </div>
      <h3>Supplier and customer</h3>
      <p className="sheet-note">
        {savedLinks ? 'Both are optional. Without a preferred supplier, Supply Chain compares quotations from several suppliers.'
          : 'Supplier and customer links could not be loaded. Reload the page to edit them.'}
      </p>
      <div className="sheet-fields">
        <Form.Item name="preferredSupplierId" label="Preferred Supplier">
          <Select allowClear showSearch optionFilterProp="label" disabled={!savedLinks} placeholder="Open for quotation"
            options={partyOptions(parties.suppliers, link?.preferredSupplier)} />
        </Form.Item>
        <Form.Item name="linkedCustomerId" label="Linked Customer">
          <Select allowClear showSearch optionFilterProp="label" disabled={!savedLinks} placeholder="General use"
            options={partyOptions(parties.customers, link?.linkedCustomer)} />
        </Form.Item>
      </div>
    </ProcurementSheetFrame>
  </EngineeringSheetModal>;
}
