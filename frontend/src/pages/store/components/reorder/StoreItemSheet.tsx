import React, { useEffect, useState } from 'react';
import { App, Button, Form, Input, InputNumber, Select, theme } from 'antd';
import { EngineeringSheetModal } from '../../../../components/procurement/EngineeringSheetForm';
import { ProcurementSheetFrame } from '../../../../components/procurement/ProcurementSheet';
import { SheetCancelButton } from '../../../../components/procurement/SheetCloseGuard';
import apiService from '../../../../services/api';
import { errorText, partyLabel, saveItemLinks, type ItemLink, type Parties, type Party } from './reorderData';

export interface StoreItemSheetRecord {
  itemId: string;
  itemCode: string;
  itemName: string;
  uomCode?: string;
  category?: string;
  /** Store whose levels are edited. Empty when the item is shown across all stores. */
  storeId?: string;
  storeName?: string;
  locationDetail: string | null;
  minimumStock: number;
  reorderLevel: number;
  maximumStock: number;
}

export type StoreItemLevels = Partial<Pick<StoreItemSheetRecord, 'locationDetail' | 'minimumStock' | 'reorderLevel' | 'maximumStock'>>;

interface FormValues {
  locationDetail?: string;
  minimumStock?: number | null;
  reorderLevel?: number | null;
  maximumStock?: number | null;
  preferredSupplierId?: string;
  linkedCustomerId?: string;
}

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
  const [saving, setSaving] = useState(false);
  /** The links the pickers were filled with. Undefined until they are loaded. */
  const [savedLinks, setSavedLinks] = useState<{ supplierId: string | null; customerId: string | null }>();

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
    form.setFieldsValue({ preferredSupplierId: link?.preferredSupplier?.id, linkedCustomerId: link?.linkedCustomer?.id });
    setSavedLinks({ supplierId: link?.preferredSupplier?.id || null, customerId: link?.linkedCustomer?.id || null });
  }, [record, linksReady, link, savedLinks, form]);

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
      minimumStock: Number(values.minimumStock || 0),
      reorderLevel: Number(values.reorderLevel || 0),
      maximumStock: Number(values.maximumStock || 0),
    };
    // Send only what changed, so an open sheet does not undo someone else's edit.
    const levelChanges = {
      ...(levels.locationDetail !== (record.locationDetail || null) && { locationDetail: levels.locationDetail }),
      ...(levels.minimumStock !== record.minimumStock && { minStock: levels.minimumStock }),
      ...(levels.reorderLevel !== record.reorderLevel && { reorderLevel: levels.reorderLevel }),
      ...(levels.maximumStock !== record.maximumStock && { maxStock: levels.maximumStock }),
    };
    const supplierId = values.preferredSupplierId || null;
    const customerId = values.linkedCustomerId || null;
    const linkChanges = savedLinks ? {
      ...(supplierId !== savedLinks.supplierId && { preferredSupplierId: supplierId }),
      ...(customerId !== savedLinks.customerId && { linkedCustomerId: customerId }),
    } : {};

    setSaving(true);
    try {
      // Links first: they are validated on the server, so a rejected supplier leaves the levels unchanged.
      if (Object.keys(linkChanges).length) {
        onLinkSaved(await saveItemLinks(record.itemId, linkChanges));
        setSavedLinks({ supplierId, customerId });
      }
      if (Object.keys(levelChanges).length) {
        try {
          await apiService.put(`/store/items/${record.itemId}/inline-sync`, { storeId: record.storeId, ...levelChanges });
        } catch (error) {
          const reason = errorText(error, 'Stock levels could not be saved.');
          throw new Error(Object.keys(linkChanges).length ? `Supplier and customer saved, but the stock levels were not: ${reason}` : reason);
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
  const level = (name: 'minimumStock' | 'reorderLevel' | 'maximumStock', label: string, extra?: string, below?: 'minimumStock' | 'reorderLevel') => (
    <Form.Item name={name} label={label} extra={extra} dependencies={below ? [below] : undefined}
      rules={below ? [({ getFieldValue }) => ({
        warningOnly: true,
        validator: (_, value) => (Number(value) > 0 && Number(value) < Number(getFieldValue(below) || 0)
          ? Promise.reject(new Error(below === 'reorderLevel' ? 'Target is below the reorder level.' : 'Reorder level is below the minimum stock.'))
          : Promise.resolve()),
      })] : undefined}>
      <InputNumber min={0} controls={false} addonAfter={unit || undefined} style={{ width: '100%' }} />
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
        {' '}Leave a level at 0 to turn it off.
      </p>
      <div className="sheet-fields">
        {level('minimumStock', 'Minimum Stock')}
        {level('reorderLevel', 'Reorder Level', 'Low Stock lists the item at this level.', 'minimumStock')}
        {level('maximumStock', 'Target / Max Stock', 'Orders are suggested up to this level.', 'reorderLevel')}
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
