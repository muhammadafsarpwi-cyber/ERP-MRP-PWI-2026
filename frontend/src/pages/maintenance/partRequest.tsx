import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Col, Input, InputNumber, Row, Select, Space, theme } from 'antd';
import apiService from '../../services/api';
import { isMaintenanceMaterialItem } from '../../utils/storeItemScope';
import { JOB_CARD_BASE } from './jobCards.types';
import { SheetFieldLabel, unitText } from './jobCardFrame';
import { PartSourceSwitch } from './jobCardCost';
import { itemLabel, loadAllPartItems, scopeItems, STOCK_STATUS_OPTIONS, widePopup } from './jobCardPartSources';

/** A part a job card is waiting for: a Store Item, or a typed part the Item Master does not hold. */
export interface PartRequest {
  source: 'STORE' | 'OTHER';
  itemId: string;
  partName: string;
  partCode: string;
  quantity: number | null;
  uom: string;
  stockStatus: string;
  notes: string;
}

export const EMPTY_PART_REQUEST: PartRequest = {
  source: 'STORE', itemId: '', partName: '', partCode: '', quantity: 1, uom: 'Pcs', stockStatus: 'OUT_OF_STOCK', notes: '',
};

const partMissing = (r: PartRequest) => (r.source === 'STORE' ? !r.itemId : !r.partName.trim());
const quantityMissing = (r: PartRequest) => !(Number(r.quantity) > 0);

/** What still has to be entered, as one sentence; empty when the request can be saved. */
export const partRequestError = (r: PartRequest): string => {
  if (partMissing(r)) return r.source === 'STORE' ? 'Select the Store Item you need.' : 'Enter the name of the part you need.';
  if (quantityMissing(r)) return 'Enter a quantity greater than zero.';
  if (!r.notes.trim()) return 'Enter the reason for the hold or the procurement notes.';
  return '';
};

/** Saves the request and the hold together; when it fails, neither is saved. */
export const holdForPart = (jobCardId: string, r: PartRequest) =>
  apiService.post(`${JOB_CARD_BASE}/${jobCardId}/waiting-for-parts`, {
    ...(r.source === 'STORE'
      ? { itemId: r.itemId }
      : { partName: r.partName.trim(), partCode: r.partCode.trim() || undefined, uom: r.uom }),
    quantity: r.quantity,
    stockStatus: r.stockStatus,
    remarks: r.notes.trim(),
  });

const REASONS = [
  'Out of stock in the main maintenance store',
  'Purchase order placed, awaiting supplier shipment',
  'Non-standard size, custom fabrication required',
  'Critical OEM module ordered on an emergency basis',
];

/** Part, quantity and notes of a Waiting for Parts hold. `error` stays above the entries until they change. */
export const PartRequestFields: React.FC<{
  value: PartRequest;
  onChange: (value: PartRequest) => void;
  divisionId?: string;
  error?: string;
}> = ({ value, onChange, divisionId, error }) => {
  const { token } = theme.useToken();
  const [items, setItems] = useState<any[]>([]);
  const [listState, setListState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const set = (change: Partial<PartRequest>) => onChange({ ...value, ...change });
  const alertRef = useRef<HTMLDivElement>(null);
  // The save button can be far below the alert, so a new error is brought into view.
  useEffect(() => { if (error) alertRef.current?.scrollIntoView({ block: 'center' }); }, [error]);
  const status = (missing: boolean) => (error && missing ? 'error' as const : undefined);

  useEffect(() => {
    let current = true;
    loadAllPartItems()
      .then((list) => { if (current) { setItems(list.filter((i) => isMaintenanceMaterialItem(i))); setListState('ready'); } })
      .catch(() => { if (current) setListState('failed'); });
    return () => { current = false; };
  }, []);

  const options = useMemo(
    () => scopeItems(items, divisionId, null).map((i) => ({ value: i.id, label: itemLabel(i, null) })),
    [items, divisionId],
  );

  return (
    <div>
      {error && (
        <div ref={alertRef} style={{ marginBottom: token.marginSM }}>
          <Alert type="error" showIcon message="The job card was not put on hold" description={error} />
        </div>
      )}
      <PartSourceSwitch
        options={[{ key: 'STORE', label: 'Store Item' }, { key: 'OTHER', label: 'Not a Store Item' }]}
        value={value.source}
        onChange={(source) => source !== value.source && set({
          source, itemId: '', partName: '', partCode: '', uom: 'Pcs',
          stockStatus: source === 'STORE' ? 'OUT_OF_STOCK' : 'PENDING_PROCUREMENT',
        })}
      />
      <Row gutter={[token.marginSM, token.marginSM]}>
        {value.source === 'STORE' ? (
          <Col span={24}>
            <SheetFieldLabel required>Store Item / Material</SheetFieldLabel>
            <Select
              showSearch
              allowClear
              aria-label="Store Item / Material"
              style={{ width: '100%' }}
              status={status(partMissing(value))}
              optionFilterProp="label"
              loading={listState === 'loading'}
              placeholder="Search by name or code"
              notFoundContent={listState === 'loading' ? 'Loading Store Items…'
                : listState === 'failed' ? 'Store Items could not be loaded. Close the form and try again.'
                  : 'No matching Store Item. Use "Not a Store Item" to type the part.'}
              value={value.itemId || undefined}
              onChange={(itemId?: string) => {
                const item = items.find((i) => i.id === itemId);
                set({
                  itemId: itemId || '',
                  partName: item?.name || item?.itemName || '',
                  partCode: item?.itemCode || item?.code || '',
                  uom: unitText(item?.baseUom) || unitText(item?.uom) || 'Pcs',
                });
              }}
              {...widePopup(420)}
              options={options}
            />
          </Col>
        ) : (
          <>
            <Col xs={24} sm={16}>
              <SheetFieldLabel required>Part Name</SheetFieldLabel>
              <Input
                aria-label="Part Name"
                maxLength={255}
                status={status(partMissing(value))}
                placeholder="e.g. SKF 6205-2RS deep groove ball bearing"
                value={value.partName}
                onChange={(e) => set({ partName: e.target.value })}
              />
            </Col>
            <Col xs={24} sm={8}>
              <SheetFieldLabel>Part Code</SheetFieldLabel>
              <Input aria-label="Part Code" maxLength={100} placeholder="Optional" value={value.partCode} onChange={(e) => set({ partCode: e.target.value })} />
            </Col>
          </>
        )}
        <Col xs={12} sm={8}>
          <SheetFieldLabel required>Quantity Needed</SheetFieldLabel>
          <InputNumber<number>
            aria-label="Quantity Needed"
            min={0}
            max={9999999}
            precision={4}
            formatter={(v, { userTyping, input }) => (userTyping ? input : v === undefined || String(v) === '' ? '' : String(Number(v)))}
            status={status(quantityMissing(value))}
            style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
            value={value.quantity}
            onChange={(quantity) => set({ quantity })}
          />
        </Col>
        <Col xs={12} sm={8}>
          <SheetFieldLabel>Unit</SheetFieldLabel>
          {value.source === 'STORE' ? (
            <Input aria-label="Unit" disabled value={value.itemId ? value.uom : ''} placeholder="Item unit" />
          ) : (
            <Select
              aria-label="Unit"
              style={{ width: '100%' }}
              value={value.uom}
              onChange={(uom) => set({ uom })}
              options={['Pcs', 'Set', 'Mtr', 'Kg', 'Ltr', 'Roll'].map((uom) => ({ value: uom, label: uom }))}
            />
          )}
        </Col>
        <Col xs={24} sm={8}>
          <SheetFieldLabel>Availability</SheetFieldLabel>
          <Select
            aria-label="Availability"
            style={{ width: '100%' }}
            value={value.stockStatus}
            onChange={(stockStatus) => set({ stockStatus })}
            options={STOCK_STATUS_OPTIONS.filter((o) => o.value !== 'IN_STOCK')}
          />
        </Col>
        <Col span={24}>
          <SheetFieldLabel required>Reason for Hold / Procurement Notes</SheetFieldLabel>
          <Input.TextArea
            aria-label="Reason for Hold / Procurement Notes"
            rows={3}
            maxLength={1000}
            status={status(!value.notes.trim())}
            placeholder="Why the part is unavailable, and when it is expected"
            value={value.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
          <Space size={token.marginXS} wrap style={{ marginTop: token.marginXS }}>
            {REASONS.map((reason) => <Button key={reason} size="small" onClick={() => set({ notes: reason })}>{reason}</Button>)}
          </Space>
        </Col>
      </Row>
      <div style={{ marginTop: token.marginSM, color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
        The part is saved on the job card as requested. It has no cost until Store issues it.
      </div>
    </div>
  );
};
