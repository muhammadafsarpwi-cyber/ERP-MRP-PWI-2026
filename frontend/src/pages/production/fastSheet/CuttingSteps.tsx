import React from 'react';
import { Link } from 'react-router-dom';
import { AutoComplete } from 'antd';
import {
  CheckOutlined, CopyOutlined, DeleteOutlined, LoadingOutlined, PlusOutlined, ReloadOutlined, StopOutlined, UserOutlined, WarningOutlined,
} from '@ant-design/icons';
import { formatNumber } from '../../../utils/numberFormat';
import { StockBadge } from '../../store/components/StoreEntrySheet';
import type { OrderLine } from '../cutting/cutData';
import {
  cutsText, orderChoices, pickCustomer, pickOrder, pickOrderItem, pickPiece, refText, stockChoices, weightText, type CutView,
} from './cuttingSheet.util';
import { ChoiceSelect, FxButton, QuantityInput, fillOf, moveInColumn } from './SheetControls';
import type { CuttingSheet } from './useCuttingSheet';
import './cuttingSheet.css';

interface StepProps { sheet: CuttingSheet }

const contains = (text: string, option?: { value?: unknown }) => String(option?.value).toLowerCase().includes(text.trim().toLowerCase());
const metres = (value: number) => `${formatNumber(value)} M`;
const sizeText = ({ cut }: CutView) => `${formatNumber(cut.cutLengthMm)} mm`;
const ordered = (order: OrderLine, value: number) => `${formatNumber(value)} ${order.unit}`;

const Pick: React.FC<{ label: string; filled: unknown; children: React.ReactNode }> = ({ label, filled, children }) => (
  <div className="fx-pick" data-fill={fillOf(filled)}><span className="fx-label">{label}</span>{children}</div>
);

// ─── Step 2: for which order, and which coil becomes which cut length ────────

/** What the masters are missing, when no cut can be set up at all. */
const missingSetup = ({ data }: CuttingSheet): React.ReactNode => {
  if (!data) return null;
  const items = <Link to="/master-data/items">Products &amp; Items</Link>;
  if (!data.warehouses.length) return 'Control Cable has no active Finished Goods store. Add one in Warehouses.';
  if (!data.coils.length) return <>There are no finished coils yet. Add them to {items} as Control Cable Finished Goods with M as the base unit.</>;
  if (!data.cutItems.length) return <>There are no cut-length items yet. Add each one to {items} as a Control Cable Finished Good with PCS as the base unit.</>;
  if (!data.orderLines.some((l) => l.remaining > 0)) return 'No customer has an open Control Cable SOC that still needs cutting. Confirm the order in Sales Orders first.';
  return null;
};

/** How far the order line is: dispatched and cut against what was ordered. */
const OrderNeed: React.FC<{ order: OrderLine }> = ({ order }) => {
  const width = (value: number) => ({ width: `${Math.min(100, Math.max(0, (value / order.ordered) * 100))}%` });
  return (
    <div className="fx-need">
      <div><span className="fx-label">Ordered</span><strong>{ordered(order, order.ordered)}</strong></div>
      <div><span className="fx-label">Remaining</span><strong>{ordered(order, order.remaining)}</strong></div>
      <div className="fx-coil" aria-hidden="true">
        <span data-part="other" style={width(order.dispatched)} />
        <span data-part="net" style={width(order.ordered - order.remaining - order.dispatched)} />
      </div>
      <p className="fx-note">
        {order.dispatched || order.cut ? `${ordered(order, order.dispatched)} dispatched, ${ordered(order, order.cut)} cut` : 'Nothing dispatched or cut yet.'}
      </p>
    </div>
  );
};

export const CutSetupStep: React.FC<StepProps & { loading: boolean; onRefresh: () => void }> = ({ sheet, loading, onRefresh }) => {
  const { data, storeId, store, views, blocks, numberOf } = sheet;
  if (!data) return null;
  const missing = missingSetup(sheet);
  const coils = stockChoices(data.coils, storeId, 'M');
  const pieces = stockChoices(data.cutItems, storeId, 'PCS');

  const card = (view: CutView) => {
    const { cut, order, coil, available, masterWeight, namedSize } = view;
    const name = `Cut ${numberOf(cut.key)}`;
    const block = blocks[cut.key];
    const choices = orderChoices(cut, data);
    // An order can be closed in Sales while it is still picked here.
    const closed = (value?: string) => (value ? { value, name: 'No longer open' } : undefined);
    if (cut.posted) {
      return (
        <article key={cut.key} className="fx-machine" data-state="locked" aria-label={name}>
          <div className="fx-machine-head">
            <div className="fx-code">{name}</div>
            <span className="fx-badge" data-tone="success"><CheckOutlined /> Posted</span>
          </div>
          <dl><dt>{cut.posted.entryNumber}</dt><dd>{formatNumber(cut.outputPcs)} PCS</dd></dl>
        </article>
      );
    }
    return (
      <article key={cut.key} className="fx-machine" data-state={!block ? 'ready' : coil && available <= 0 ? 'blocked' : undefined} aria-label={name}>
        <div className="fx-machine-head">
          <div className="fx-code">{name}</div>
          <div className="fx-tools">
            {coil && (
              <FxButton size="small" tone="slate" icon={<CopyOutlined />} title="Adds a cut from the same coil, for another length" onClick={() => sheet.add(cut)}>
                Same coil
              </FxButton>
            )}
            {views.length > 1 && (
              <button type="button" className="fx-icon-btn" title="Remove cut" aria-label={`Remove ${name}`} onClick={() => sheet.remove(cut.key)}>
                <DeleteOutlined />
              </button>
            )}
          </div>
        </div>
        <Pick label="Customer" filled={cut.customerId}>
          <ChoiceSelect label={`${name} customer`} placeholder="Select the customer" value={cut.customerId} options={choices.customers}
            current={closed(cut.customerId)} empty="No customer with an open Control Cable SOC"
            onChange={(id) => sheet.patch(cut.key, pickCustomer(cut, data, id))} />
        </Pick>
        <Pick label="Sales order (SOC)" filled={cut.orderId}>
          <ChoiceSelect label={`${name} sales order`} placeholder={cut.customerId ? 'Select an open SOC' : 'Select the customer first'}
            value={cut.orderId} options={choices.orders} current={closed(cut.orderId)} disabled={!cut.customerId}
            empty="This customer has no open SOC, so nothing can be cut" onChange={(id) => sheet.patch(cut.key, pickOrder(cut, data, id))} />
        </Pick>
        <Pick label="Order item" filled={order}>
          <ChoiceSelect label={`${name} order item`} placeholder={cut.orderId ? 'Select the ordered item' : 'Select the SOC first'}
            value={cut.orderItemId} options={choices.items} current={closed(cut.orderItemId)} disabled={!cut.orderId}
            empty="Every item of this SOC is already cut" onChange={(id) => sheet.patch(cut.key, pickOrderItem(cut, data, id))} />
        </Pick>
        {order && <OrderNeed order={order} />}
        <Pick label="Input coil (M)" filled={coil}>
          <ChoiceSelect label={`${name} input coil`} placeholder={order ? 'Select a finished coil' : 'Select the order item first'}
            value={cut.coilId} options={coils} disabled={order?.kind !== 'PIECE'}
            empty="No finished coils in Products & Items" onChange={(coilId) => sheet.patch(cut.key, { coilId })} />
        </Pick>
        <Pick label="Cut-length item (PCS)" filled={view.piece}>
          <ChoiceSelect label={`${name} cut-length item`} placeholder={order ? 'Select a finished cut piece' : 'Select the order item first'}
            value={cut.pieceId} options={pieces} disabled={order?.kind !== 'COIL'}
            empty="No cut-length items in Products & Items" onChange={(pieceId) => sheet.patch(cut.key, pickPiece(cut, data, pieceId))} />
        </Pick>
        <div className="fx-pair">
          <Pick label="Cut size (mm)" filled={cut.cutLengthMm}>
            <QuantityInput aria-label={`${name} cut size in millimetres`} placeholder="675" min={1} max={1_000_000} value={cut.cutLengthMm}
              onChange={(cutLengthMm) => sheet.patch(cut.key, { cutLengthMm })} />
          </Pick>
          <Pick label="Station" filled={cut.stationNo.trim()}>
            <AutoComplete aria-label={`${name} cutting station`} placeholder="CUT-01" maxLength={50} value={cut.stationNo || undefined}
              options={data.stations.map((value) => ({ value }))} filterOption={contains}
              onChange={(stationNo) => sheet.patch(cut.key, { stationNo: stationNo ?? '' })} />
          </Pick>
        </div>
        {view.piece && cut.cutLengthMm && !masterWeight && (
          <Pick label="Weight per metre (KG/M)" filled={cut.weightPerMetre}>
            <QuantityInput aria-label={`${name} weight per metre in KG`} placeholder="0.025" max={1000} precision={6}
              formatter={(value, info) => (info.userTyping ? info.input : value ? String(value) : '')}
              value={cut.weightPerMetre} onChange={(weightPerMetre) => sheet.patch(cut.key, { weightPerMetre })} />
          </Pick>
        )}
        {namedSize && <p className="fx-note fx-warn"><WarningOutlined /> The item name says {formatNumber(namedSize)} mm.</p>}
        {coil && block && <p className="fx-note fx-bad" role="status">{block}</p>}
        <div className="fx-machine-foot">
          {!coil ? <span className="fx-note">The coil's live stock shows here.</span>
            : available > 0 ? <StockBadge quantity={available} unit="M" />
              : <span className="fx-badge" data-tone="error"><StopOutlined /> No Coil Stock</span>}
          {masterWeight && <span className="fx-target">Weight: <strong>{weightText(masterWeight)} KG/M</strong></span>}
        </div>
      </article>
    );
  };

  return (
    <section className="fx-stack" aria-label="Coils and cut lengths">
      <div className="fx-bar">
        <p className="fx-note">
          Every cut is made for an open customer order. Add one card for each order item and cut length. The coil leaves {store?.name ?? 'the store'} and the cut pieces enter the same store.
        </p>
        {data.warehouses.length > 1 && (
          <div className="fx-store" data-fill={fillOf(store)}>
            <ChoiceSelect label="Finished Goods store" placeholder="Select the Finished Goods store" value={storeId}
              options={data.warehouses.map((w) => ({ value: w.id, name: w.name, code: w.code }))} onChange={sheet.setStoreId} />
          </div>
        )}
        <FxButton size="small" tone="slate" icon={<ReloadOutlined />} busy={loading} onClick={onRefresh}>Refresh stock</FxButton>
        <FxButton size="small" icon={<PlusOutlined />} onClick={() => sheet.add()}>Add another cut</FxButton>
      </div>
      {missing && <p className="fx-note fx-bad" role="alert"><WarningOutlined /> {missing}</p>}
      <div className="fx-fleet">{views.map(card)}</div>
    </section>
  );
};

// ─── Step 3: pieces and scrap ────────────────────────────────────────────────

/** The coil drawn to scale: this cut, its scrap, the other cuts on this sheet, and what stays on the coil. */
const CoilBar: React.FC<{ view: CutView }> = ({ view: { netMetres, scrapMetres, otherMetres, available, left } }) => {
  const whole = Math.max(available, netMetres + scrapMetres + otherMetres) || 1;
  const part = (name: string, value: number) => <span data-part={name} style={{ width: `${(value / whole) * 100}%` }} />;
  return (
    <div className="fx-coil" data-short={left < 0 || undefined} aria-hidden="true">
      {part('net', netMetres)}{part('scrap', scrapMetres)}{part('other', otherMetres)}
    </div>
  );
};

export const CutQuantityStep: React.FC<StepProps & { attempted: boolean; /** The OT field of the shift. */ overtime: React.ReactNode }> = ({ sheet, attempted, overtime }) => {
  const { data, openViews, issues, numberOf } = sheet;
  if (!data) return null;
  const operators = [...new Set(data.operators.map((o) => o.name))].map((value) => ({ value }));
  const operator = openViews.find((v) => v.cut.operator.trim())?.cut.operator.trim();
  const withoutOperator = openViews.filter((v) => !v.cut.operator.trim());

  const row = (view: CutView) => {
    const { cut, order, orderLeft, coil, piece, netMetres, weightKg, left } = view;
    const name = `Cut ${numberOf(cut.key)}`;
    const found = issues[cut.key];
    // Problems show once the row looks finished, or after Next was pressed. A coil that is too short and an order that needs less show at once.
    const showIssues = found && (attempted || left < 0 || orderLeft < 0 || Boolean(cut.outputPcs && cut.operator.trim()));
    return (
      <article key={cut.key} id={`fx-cut-${cut.key}`} className="fx-row" data-kind="cut" aria-label={name}
        data-ready={!found || undefined} data-issues={showIssues || undefined}>
        <div className="fx-cell" data-cell="items">
          <div>
            <div className="fx-code">{name}: {sizeText(view)}</div>
            <div>{refText(piece)}</div>
            <div className="fx-note fx-from">From {refText(coil)} on {cut.stationNo}</div>
            {order && (
              <div className="fx-note fx-from">
                For {order.customerName}, {order.orderNumber}:{' '}
                <span className={orderLeft < 0 ? 'fx-bad' : undefined}>{ordered(order, Math.abs(orderLeft))} {orderLeft < 0 ? 'too much' : 'remaining'}</span>
              </div>
            )}
          </div>
        </div>
        <div className="fx-cell">
          <span className="fx-label">Output (PCS)</span>
          <span className="fx-output" data-fill={fillOf(cut.outputPcs)}>
            <QuantityInput aria-label={`${name} output pieces`} placeholder="Pieces" unit="PCS" max={100_000_000} value={cut.outputPcs}
              onChange={(outputPcs) => sheet.patch(cut.key, { outputPcs })} onKeyDown={moveInColumn} />
          </span>
        </div>
        <div className="fx-cell">
          <span className="fx-label">Scrap (M)</span>
          <span className="fx-qty">
            <QuantityInput aria-label={`${name} scrap in metres`} placeholder="Optional" unit="M" value={cut.scrapMetres}
              onChange={(scrapMetres) => sheet.patch(cut.key, { scrapMetres })} />
          </span>
        </div>
        <div className="fx-cell">
          <span className="fx-label">Operator</span>
          <div data-fill={fillOf(cut.operator.trim())}>
            <AutoComplete aria-label={`${name} operator`} placeholder="Operator" value={cut.operator || undefined} options={operators} maxLength={255}
              filterOption={contains} onChange={(value) => sheet.patch(cut.key, { operator: value ?? '' })} />
          </div>
        </div>
        <div className="fx-cell">
          <span className="fx-label">Run hours</span>
          <span className="fx-qty" data-fill={fillOf(view.hours)}>
            <QuantityInput aria-label={`${name} running hours`} title="Shared evenly between the cuts of a station until you type your own"
              max={24} value={cut.runningHours === undefined ? view.hours : cut.runningHours}
              onChange={(runningHours) => sheet.patch(cut.key, { runningHours })}
              onBlur={() => { if (cut.runningHours === null) sheet.patch(cut.key, { runningHours: undefined }); }} />
          </span>
        </div>
        <div className="fx-cell" data-cell="figure">
          <span className="fx-label">Net metres</span>
          <span className="fx-reached">{netMetres ? metres(netMetres) : '–'}</span>
        </div>
        <div className="fx-cell" data-cell="figure">
          <span className="fx-label">Weight</span>
          <span className="fx-reached">{weightKg ? `${formatNumber(weightKg)} KG` : '–'}</span>
        </div>
        <div className="fx-cell" data-cell="figure">
          <span className="fx-label">Coil left</span>
          <span className={`fx-reached${left < 0 ? ' fx-bad' : ''}`}>{left < 0 ? `Short ${metres(-left)}` : metres(left)}</span>
          <CoilBar view={view} />
        </div>
        {showIssues && <ul className="fx-issues">{found.map((text) => <li key={text}>{text}</li>)}</ul>}
      </article>
    );
  };

  return (
    <section className="fx-stack" aria-label="Cut quantities and scrap">
      <div className="fx-bar">
        <p className="fx-note">Type the good pieces and press Enter to move to the next cut. Metres, weight and the coil that is left follow.</p>
        {overtime}
        <FxButton size="small" tone="slate" icon={<UserOutlined />} disabled={!operator || !withoutOperator.length}
          title="Fills empty operators with the first one entered"
          onClick={() => withoutOperator.forEach((v) => sheet.patch(v.cut.key, { operator }))}>
          Same operator on the rest
        </FxButton>
      </div>
      <div className="fx-glass fx-panel fx-grid">
        <div className="fx-row-head" data-kind="cut" aria-hidden="true">
          {['Cut', 'Output (PCS)', 'Scrap (M)', 'Operator', 'Run hours'].map((t) => <span key={t} className="fx-label">{t}</span>)}
          {['Net metres', 'Weight', 'Coil left'].map((t) => <span key={t} className="fx-label" data-num>{t}</span>)}
        </div>
        <div className="fx-rows">{openViews.map(row)}</div>
      </div>
    </section>
  );
};

// ─── Step 4: check and post ──────────────────────────────────────────────────

export const CutSummaryStep: React.FC<StepProps> = ({ sheet }) => {
  const { totals, views, postingKey, unclear, numberOf } = sheet;
  const status = ({ cut }: CutView) => {
    if (cut.posted) return <strong className="fx-good"><CheckOutlined /> {cut.posted.entryNumber}</strong>;
    if (cut.key === postingKey) return <span><LoadingOutlined /> Posting…</span>;
    if (cut.key === unclear) return <span className="fx-warn"><WarningOutlined /> Not confirmed</span>;
    return <span className="fx-note">Not posted yet</span>;
  };
  return (
    <>
      <section className="fx-glass fx-panel fx-totals" data-kind="cut" aria-label="Totals of all cuts">
        <div data-tone="success"><span className="fx-label">Total pieces</span><span className="fx-figure">{formatNumber(totals.pieces)} PCS</span></div>
        <div data-tone="primary"><span className="fx-label">Total metres</span><span className="fx-figure">{metres(totals.metres)}</span></div>
        <div data-tone="primary"><span className="fx-label">Total weight</span><span className="fx-figure">{formatNumber(totals.weightKg)} KG</span></div>
        <div data-tone="warning"><span className="fx-label">Total scrap</span><span className="fx-figure">{metres(totals.scrap)}</span></div>
      </section>
      <section className="fx-glass fx-panel fx-review-panel" aria-label="Cuts to post">
        <table className="fx-review">
          <thead>
            <tr>
              {['Cut', 'Customer and SOC', 'Station and operator'].map((t) => <th key={t} className="fx-label" style={{ display: 'table-cell' }}>{t}</th>)}
              {['Output', 'Net metres', 'Weight', 'Scrap', 'Coil used'].map((t) => (
                <th key={t} data-num className="fx-label" style={{ display: 'table-cell' }}>{t}</th>
              ))}
              <th className="fx-label" style={{ display: 'table-cell' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {views.map((v) => (
              <tr key={v.cut.key}>
                <td data-label="Cut">
                  <strong>Cut {numberOf(v.cut.key)}: {sizeText(v)}</strong>
                  <div>{refText(v.piece)}</div>
                  <div className="fx-note fx-from">From {refText(v.coil)}</div>
                </td>
                <td data-label="Customer and SOC">
                  {v.order?.customerName ?? '–'}
                  {v.order && <div className="fx-note">{v.order.orderNumber}, {ordered(v.order, Math.max(0, v.orderLeft))} remaining</div>}
                </td>
                <td data-label="Station and operator">{v.cut.stationNo}<div className="fx-note">{v.cut.operator}, {formatNumber(v.hours)} h</div></td>
                <td data-label="Output" data-num><strong>{formatNumber(v.cut.outputPcs)} PCS</strong></td>
                <td data-label="Net metres" data-num>{metres(v.netMetres)}</td>
                <td data-label="Weight" data-num>{formatNumber(v.weightKg)} KG</td>
                <td data-label="Scrap" data-num>{metres(v.scrapMetres)}</td>
                <td data-label="Coil used" data-num>{metres(v.coilMetres)}</td>
                <td data-label="Status">{status(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
};

export const CutsPosted: React.FC<StepProps & { action: React.ReactNode }> = ({ sheet: { views }, action }) => (
  <section className="fx-glass fx-panel fx-stack" aria-label="Posted">
    <div className="fx-bar">
      <h2 className="fx-heading" role="status"><CheckOutlined className="fx-good" /> {cutsText(views.length)} posted</h2>
      {action}
    </div>
    <ul className="fx-posted">
      {views.map(({ cut, order }) => (
        <li key={cut.key}>
          <strong>{cut.posted?.entryNumber}</strong>
          <span>{formatNumber(cut.outputPcs)} PCS{order && ` for ${order.orderNumber}`}</span>
        </li>
      ))}
    </ul>
  </section>
);
