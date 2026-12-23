import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App, Button, DatePicker, Form, Input, InputNumber, Select, Slider, theme } from 'antd';
import { ArrowRightOutlined, DeleteOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import apiService from '../../../services/api';
import { EngineeringSheetModal } from '../../../components/procurement/EngineeringSheetForm';
import { SheetCancelButton } from '../../../components/procurement/SheetCloseGuard';
import { ProcurementSheetFrame } from '../../../components/procurement/ProcurementSheet';
import { nameCode } from '../../../components/sales/SheetGuide';
import {
  formatQty, round4, storeName, todayPkt, totalsByUnit,
  type TransferNote, type TransferStock, type TransferStore,
} from './stockTransfer';
import './StockTransferSheet.css';

interface Line { key: number; stock?: TransferStock; quantity: number }

/** Units that cannot be split, so the slider and the input move in whole numbers. A gross or a box can be split. */
const COUNTED = new Set(['PCS', 'PC', 'NOS', 'EA', 'SET', 'PR', 'PAIR']);
const isWhole = (stock: TransferStock) => COUNTED.has(stock.uomCode?.toUpperCase()) && Number.isInteger(stock.sourceAvailable);

export const apiMessage = (error: any, fallback: string): string => {
  const text = error?.response?.data?.message;
  return (Array.isArray(text) ? text[0] : text) || fallback;
};

/** Why this line cannot be transferred yet, or null when it is ready. */
function lineProblem({ stock, quantity }: Line): string | null {
  if (!stock) return 'Select an item';
  if (stock.unitConflict) return 'These stores keep this item in different units. Correct the unit first';
  if (stock.sourceAvailable <= 0) return 'Nothing is available in the source store';
  if (quantity > stock.sourceAvailable) return `Only ${formatQty(stock.sourceAvailable, 4)} ${stock.uomCode} is available`;
  return quantity > 0 ? null : 'Set the quantity to transfer';
}

function StoreCard({ side, stores, line, children }: {
  side: 'from' | 'to'; stores: TransferStore[]; line?: Line; children?: React.ReactNode;
}) {
  const from = side === 'from';
  const stock = line?.stock;
  const before = stock ? (from ? stock.sourceAvailable : stock.destinationOnHand) : null;
  const groups = useMemo(() => {
    const byDivision = new Map<string, TransferStore[]>();
    for (const store of stores) {
      const division = store.divisionName || 'No division';
      byDivision.set(division, [...(byDivision.get(division) || []), store]);
    }
    return Array.from(byDivision, ([label, list]) => ({
      label, title: label,
      options: list.map(s => ({ value: s.id, label: `${s.storeName} · [${s.storeCode}]`, search: `${label} ${s.storeName} ${s.storeCode}` })),
    }));
  }, [stores]);

  let balance = <span className="stn-idle">{stock ? 'Select the destination store' : 'Select an item to see its stock here'}</span>;
  let level: React.ReactNode = null;
  if (stock && before != null) {
    const moving = line!.quantity;
    const after = round4(from ? before - moving : before + moving);
    // One scale for both cards, so the slice that leaves is the slice that arrives.
    const scale = stock.sourceAvailable + Math.max(0, stock.destinationOnHand || 0);
    const width = (value: number) => ({ width: `${scale > 0 ? (Math.min(Math.max(value, 0), scale) / scale) * 100 : 0}%` });
    balance = <>
      <div><small>Before</small><strong className="stn-before">{formatQty(before)}</strong></div>
      <ArrowRightOutlined aria-hidden />
      <div><small>After</small><strong>{formatQty(after)} <small>{stock.uomCode}</small></strong></div>
    </>;
    level = <div className="stn-level" aria-hidden>
      <span style={width(from ? after : before)} />
      <span className={from ? 'stn-leaving' : 'stn-arriving'} style={width(moving)} />
    </div>;
  }

  return <section className="stn-card" aria-label={from ? 'Source store' : 'Destination store'}>
    <Form.Item name={from ? 'fromStoreId' : 'toStoreId'} label={from ? 'From division & store' : 'To division & store'}
      rules={[{ required: true, message: `Select the ${from ? 'source' : 'destination'} store` }]}>
      <Select showSearch optionFilterProp="search" options={groups}
        placeholder={from ? 'Select the store sending stock' : 'Select the store receiving stock'}
        labelRender={({ value }) => {
          const store = stores.find(s => s.id === value);
          return store ? storeName(store) : '';
        }} />
    </Form.Item>
    <div>
      <span className="po-sheet-label">{from ? 'Source available' : 'Destination on hand'}</span>
      <div className="stn-balance">{balance}</div>
    </div>
    {level}
    {children}
  </section>;
}

export function StockTransferSheet({ canCreate, canPost, onClose, onSaved, onUncertain }: {
  canCreate: boolean; canPost: boolean; onClose: () => void; onSaved: (note: TransferNote) => void;
  /** The save failed or got no reply: reload the list, so it shows whether the transfer exists. */
  onUncertain: () => void;
}) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const fromStoreId: string | undefined = Form.useWatch('fromStoreId', form);
  const toStoreId: string | undefined = Form.useWatch('toStoreId', form);
  const [stores, setStores] = useState<TransferStore[]>([]);
  const nextKey = useRef(1);
  const [lines, setLines] = useState<Line[]>([{ key: 0, quantity: 0 }]);
  const [activeKey, setActiveKey] = useState(0);
  const [found, setFound] = useState<TransferStock[]>([]);
  const [searching, setSearching] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState<'draft' | 'post' | null>(null);
  const searchTimer = useRef<number>();
  const searchRequest = useRef<AbortController>();
  const stockRequest = useRef<AbortController>();

  const active = lines.find(l => l.key === activeKey) || lines[0];
  const senders = useMemo(() => stores.filter(s => s.canSend && s.id !== toStoreId), [stores, toStoreId]);
  const receivers = useMemo(() => stores.filter(s => s.id !== fromStoreId), [stores, fromStoreId]);

  useEffect(() => {
    apiService.get<TransferStore[]>('/store/transfers/stores', undefined, { silent: true }).then(list => {
      setStores(list);
      const own = list.filter(s => s.canSend);
      if (own.length === 1) form.setFieldValue('fromStoreId', own[0].id);
    }).catch(error => message.error(apiMessage(error, 'The stores could not be loaded. Close the form and try again.')));
    return () => {
      window.clearTimeout(searchTimer.current);
      searchRequest.current?.abort();
      stockRequest.current?.abort();
    };
  }, [form, message]);

  const findItems = useCallback((search: string, wait = 0) => {
    window.clearTimeout(searchTimer.current);
    searchRequest.current?.abort();
    if (!fromStoreId) return;
    const controller = new AbortController();
    searchRequest.current = controller;
    setSearching(true);
    searchTimer.current = window.setTimeout(() => {
      apiService.get<TransferStock[]>('/store/transfers/stock', { fromStoreId, toStoreId, search: search.trim() || undefined },
        { signal: controller.signal, silent: true })
        .then(rows => { if (!controller.signal.aborted) setFound(rows); })
        .catch(error => {
          if (controller.signal.aborted) return;
          setFound([]);
          message.error(apiMessage(error, 'The items could not be loaded. Try again.'));
        })
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, wait);
  }, [fromStoreId, toStoreId, message]);

  /** Reads both balances again for the items already on the sheet. Quantities stay as entered. */
  const refreshStock = useCallback((itemIds: string[]) => {
    stockRequest.current?.abort();
    if (!fromStoreId || !itemIds.length) return;
    const controller = new AbortController();
    stockRequest.current = controller;
    setRefreshing(true);
    apiService.get<TransferStock[]>('/store/transfers/stock', { fromStoreId, toStoreId, itemIds: itemIds.join(',') },
      { signal: controller.signal, silent: true })
      .then(rows => {
        if (controller.signal.aborted) return;
        const byItem = new Map(rows.map(r => [r.itemId, r]));
        setLines(current => current.map(l => ({ ...l, stock: l.stock && (byItem.get(l.stock.itemId) || l.stock) })));
      })
      .catch(error => {
        if (!controller.signal.aborted) message.error(apiMessage(error, 'The stock could not be refreshed. Try again.'));
      })
      .finally(() => { if (!controller.signal.aborted) setRefreshing(false); });
  }, [fromStoreId, toStoreId, message]);

  const itemIds = lines.flatMap(l => l.stock ? [l.stock.itemId] : []);
  const latest = useRef({ itemIds, fromStoreId });
  useEffect(() => {
    const previous = latest.current.fromStoreId;
    latest.current.fromStoreId = fromStoreId;
    // A search still running would bring back the balances of the stores chosen before.
    window.clearTimeout(searchTimer.current);
    searchRequest.current?.abort();
    setSearching(false);
    setFound([]);
    if (previous && previous !== fromStoreId) {
      // The items belong to the store that was chosen before.
      stockRequest.current?.abort();
      setRefreshing(false);
      const key = nextKey.current++;
      setLines([{ key, quantity: 0 }]);
      setActiveKey(key);
      return;
    }
    refreshStock(latest.current.itemIds);
  }, [fromStoreId, toStoreId, refreshStock]);
  useEffect(() => { latest.current.itemIds = itemIds; });

  const setLine = (key: number, change: Partial<Line>) =>
    setLines(current => current.map(l => l.key === key ? { ...l, ...change } : l));
  const addLine = () => {
    const key = nextKey.current++;
    setLines(current => [...current, { key, quantity: 0 }]);
    setActiveKey(key);
  };
  const removeLine = (key: number) => {
    if (lines.length > 1) setLines(current => current.filter(l => l.key !== key));
    else setLine(key, { stock: undefined, quantity: 0 });
  };

  const save = async (post: boolean) => {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    const wrong = lines.find(lineProblem);
    if (wrong) {
      setActiveKey(wrong.key);
      message.warning(`Item ${lines.indexOf(wrong) + 1}: ${lineProblem(wrong)}.`);
      return;
    }
    setSaving(post ? 'post' : 'draft');
    try {
      const note = await apiService.post<TransferNote>(post ? '/store/transfers/post' : '/store/transfers', {
        fromStoreId: values.fromStoreId,
        toStoreId: values.toStoreId,
        transferDate: values.transferDate.format('YYYY-MM-DD'),
        purpose: values.purpose?.trim() || undefined,
        lines: lines.map(l => ({ itemId: l.stock!.itemId, uomId: l.stock!.uomId, quantity: l.quantity })),
      });
      onSaved(note);
    } catch (error: any) {
      if (error?.response) message.error(apiMessage(error, 'The transfer could not be saved. Try again.'));
      else message.warning('No reply from the server, so the transfer may have been saved. Check the transfer list before you try again.', 10);
      onUncertain();
      refreshStock(itemIds);
      setSaving(null);
    }
  };

  const variables = {
    '--stn-rail': token.colorFillSecondary, '--stn-held': token.colorTextTertiary, '--stn-leaving': token.colorPrimaryBorder,
    '--stn-accent-text': token.colorPrimaryText, '--stn-problem': token.colorErrorText,
  } as React.CSSProperties;
  const fromName = stores.find(s => s.id === fromStoreId)?.storeName;
  const toName = stores.find(s => s.id === toStoreId)?.storeName;
  const ready = lines.filter(l => l.stock && l.quantity > 0);

  return <EngineeringSheetModal open onCancel={onClose} width={1160} height={800} minimizedTitle="New stock transfer"
    title={<div className="sheet-title" style={{ lineHeight: 1.3 }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.09em', textTransform: 'uppercase', color: token.colorTextSecondary }}>
        Store Department · Stock transfer (STN) · New
      </div>
      <div style={{ fontSize: token.fontSizeHeading3, fontWeight: 700, color: token.colorTextHeading }}>Transfer stock between stores</div>
    </div>}
    footer={[
      <SheetCancelButton key="cancel" />,
      canCreate && <Button key="draft" loading={saving === 'draft'} disabled={!!saving} onClick={() => void save(false)}>Save draft</Button>,
      canPost && <Button key="post" type="primary" loading={saving === 'post'} disabled={!!saving} onClick={() => void save(true)}>Post transfer</Button>,
    ]}>
    <ProcurementSheetFrame form={form}>
      <div style={variables}>
        <h3>Stores</h3>
        <div className="stn-route">
          <StoreCard side="from" stores={senders} line={active}>
            {!!active?.stock?.sourceReserved && <span className="stn-note">
              {formatQty(active.stock.sourceOnHand)} {active.stock.uomCode} on hand, {formatQty(active.stock.sourceReserved)} reserved
            </span>}
          </StoreCard>
          <div className="stn-moving">
            <ArrowRightOutlined aria-hidden />
            {active?.stock && <strong>{formatQty(active.quantity)} {active.stock.uomCode}</strong>}
          </div>
          <StoreCard side="to" stores={receivers} line={active}>
            {active?.stock?.destinationOnHand === 0 && <span className="stn-note">This store does not hold the item yet</span>}
          </StoreCard>
        </div>

        <h3>Items to transfer</h3>
        <ul className="stn-lines">
          {lines.map((line, index) => {
            const { stock } = line;
            const problem = stock ? lineProblem(line) : null;
            const max = stock?.sourceAvailable || 0;
            const whole = !!stock && isWhole(stock);
            const chosen = new Set(itemIds.filter(id => id !== stock?.itemId));
            const choices = found.filter(row => !chosen.has(row.itemId) && row.itemId !== stock?.itemId);
            const name = stock ? nameCode(stock.itemName, stock.itemCode) : `item ${index + 1}`;
            const setQuantity = (value: number | null) => setLine(line.key, { quantity: Math.max(0, round4(value || 0)) });
            return <li key={line.key} className={'stn-line' + (line === active ? ' is-active' : '')}
              onFocusCapture={() => setActiveKey(line.key)} onPointerDown={() => setActiveKey(line.key)}>
              <span className="stn-line-number">{index + 1}</span>
              <div className="stn-line-item">
                <span className="po-sheet-label">Item</span>
                <Select showSearch filterOption={false} aria-label={`Item ${index + 1}`} disabled={!fromStoreId} loading={searching}
                  placeholder={fromStoreId ? 'Search by item name or code' : 'Select the source store first'}
                  notFoundContent={searching ? 'Loading items…' : 'No available stock matches in this store'}
                  value={stock?.itemId} onDropdownVisibleChange={open => { if (open) findItems(''); }}
                  onSearch={text => findItems(text, 250)}
                  onChange={id => {
                    const next = found.find(row => row.itemId === id);
                    if (next) setLine(line.key, { stock: next, quantity: 0 });
                  }}
                  options={[...(stock ? [stock] : []), ...choices].map(row => ({
                    value: row.itemId, label: nameCode(row.itemName, row.itemCode), row,
                  }))}
                  optionRender={({ data }) => <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, fontVariantNumeric: 'tabular-nums' }}>
                    <span style={{ whiteSpace: 'normal' }}>{data.label}</span>
                    <span style={{ color: token.colorTextSecondary, whiteSpace: 'nowrap' }}>{formatQty(data.row.sourceAvailable)} {data.row.uomCode}</span>
                  </div>} />
              </div>
              <div>
                <span className="po-sheet-label">Slide to set quantity</span>
                <Slider min={0} max={max || 1} step={whole || max > 1000 ? 1 : 0.01} value={Math.min(line.quantity, max)}
                  disabled={!max || stock?.unitConflict} onChange={setQuantity}
                  marks={max ? { 0: '0', [max]: `All ${formatQty(max)}` } : undefined}
                  tooltip={{ formatter: value => `${formatQty(value || 0)} ${stock?.uomCode || ''}` }}
                  ariaLabelForHandle={`Quantity of ${name}`} />
              </div>
              <div>
                <span className="po-sheet-label">Quantity</span>
                <InputNumber<number> min={0} precision={whole ? 0 : undefined} value={line.quantity}
                  disabled={!max || stock?.unitConflict} status={stock && line.quantity > max ? 'error' : undefined}
                  addonAfter={stock?.uomCode} aria-label={`Quantity of ${name}`} onChange={setQuantity}
                  formatter={(value, info) => info.userTyping ? info.input : formatQty(Number(value), 4)}
                  parser={text => Number((text || '').replace(/,/g, ''))} />
              </div>
              <Button className="stn-line-remove" icon={<DeleteOutlined />} aria-label={`Remove ${name}`} onClick={() => removeLine(line.key)} />
              {stock && <div className="stn-line-stock">
                <span>{fromName}: {formatQty(max)} → <b>{formatQty(round4(max - line.quantity))} {stock.uomCode}</b></span>
                {stock.destinationOnHand != null && <span>
                  {toName}: {formatQty(stock.destinationOnHand)} → <b>{formatQty(round4(stock.destinationOnHand + line.quantity))} {stock.uomCode}</b>
                </span>}
                {problem && line.quantity > 0 && <span className="stn-problem">{problem}</span>}
                {problem && !line.quantity && (stock.unitConflict || !max) && <span className="stn-problem">{problem}</span>}
              </div>}
            </li>;
          })}
        </ul>
        <div className="stn-foot">
          <span style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
            <Button icon={<PlusOutlined />} disabled={!fromStoreId || lines.length >= 50} onClick={addLine}>Add item</Button>
            <Button icon={<ReloadOutlined />} loading={refreshing} disabled={!itemIds.length} onClick={() => refreshStock(itemIds)}>Refresh stock</Button>
          </span>
          {ready.length > 0 && <span><span className="po-sheet-label">Total to transfer</span>
            <strong>{totalsByUnit(ready.map(l => ({ uomCode: l.stock!.uomCode, quantity: l.quantity })))}</strong></span>}
        </div>

        <h3>Details</h3>
        <div className="sheet-fields">
          <Form.Item name="transferDate" label="Transfer date" initialValue={dayjs(todayPkt())} rules={[{ required: true, message: 'Select the transfer date' }]}>
            <DatePicker format="DD/MM/YYYY" allowClear={false} disabledDate={day => day.format('YYYY-MM-DD') > todayPkt()} />
          </Form.Item>
          <Form.Item name="purpose" label="Purpose">
            <Input maxLength={500} placeholder="Why the stock is moving" />
          </Form.Item>
        </div>
      </div>
    </ProcurementSheetFrame>
  </EngineeringSheetModal>;
}
