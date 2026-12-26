import React from 'react';
import { Link } from 'react-router-dom';
import {
  CheckOutlined, CopyOutlined, DeleteOutlined, InboxOutlined, LoadingOutlined, PlusOutlined, ReloadOutlined, StopOutlined, WarningOutlined,
} from '@ant-design/icons';
import { nameCode } from '../../../components/sales/SheetGuide';
import { formatNumber } from '../../../utils/numberFormat';
import { StockBadge } from '../../store/components/StoreEntrySheet';
import {
  MODES, PART_NAMES, SAFETY_STOCK, customerChoices, customerText, itemText, orderChoices, packingStyles, packingText, packsText, pickCustomer, rejectParts,
  type PackView, type PartUse,
} from './packingSheet.util';
import { PackRejects } from './PackRejects';
import { rejectTotals } from './packReject.util';
import { ChoiceSelect, FxButton, Pills, QuantityInput, fillOf, moveInColumn } from './SheetControls';
import type { PackingSheet } from './usePackingSheet';
import './cuttingSheet.css';
import './packingSheet.css';

interface StepProps { sheet: PackingSheet }

const gross = (value: number) => `${formatNumber(value)} GRS`;
const pieces = (value: number) => `${formatNumber(value)} PCS`;
const cartons = (value: number) => `${formatNumber(value)} CTN`;
const kilos = (value: number) => `${formatNumber(value)} KG`;
const orderText = ({ pack }: PackView) => (pack.customer === SAFETY_STOCK ? 'Safety Stock' : `${pack.customer}, ${pack.soc}`);

const Pick: React.FC<{ label: string; filled: unknown; children: React.ReactNode }> = ({ label, filled, children }) => (
  <div className="fx-pick" data-fill={fillOf(filled)}><span className="fx-label">{label}</span>{children}</div>
);

// ─── Step 2: what is packed, how and for whom ────────────────────────────────

/** One carton drawn to scale: its parts by pieces, as the packing mode fills it, each with its live stock. */
const CartonRecipe: React.FC<{ view: PackView }> = ({ view: { pack, parts, tightest, piecesPerCarton } }) => {
  const inCarton = (part: PartUse) => Math.round(part.perCarton * part.piecesPerUnit * (part.share || 1));
  const later = (part: PartUse) => !part.share && pack.mode === 'WITHOUT_NIPPLE';
  return (
    <div className="fx-recipe">
      <div className="fx-recipe-head">
        <span className="fx-label">One carton</span>
        <strong>{gross(piecesPerCarton / 144)} = {pieces(piecesPerCarton)}</strong>
      </div>
      <div className="fx-carton" aria-hidden="true">
        {parts.map((p) => <span key={p.id} data-part={p.kind} data-later={later(p) || undefined} style={{ flexGrow: p.share || later(p) ? inCarton(p) : 0 }} />)}
      </div>
      <ul>
        {parts.map((p) => (
          <li key={p.id} data-part={p.kind} data-out={!p.share || undefined}>
            <div>
              <strong>{PART_NAMES[p.kind]}</strong> {p.share ? pieces(inCarton(p)) : later(p) ? 'added later' : 'not packed'}
              <div className="fx-note fx-from">{nameCode(p.name, p.code)}</div>
            </div>
            <div className="fx-part-stock">
              <StockBadge quantity={p.available} unit={p.unit} />
              {p.cartons !== undefined && (
                <span className={`fx-from ${p === tightest ? 'fx-warn' : 'fx-note'}`}>
                  Enough for <strong>{cartons(p.cartons)}</strong>{p === tightest && ', the limit'}
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** How many cartons the stock is good for, and the part that sets the limit. */
const StockLimit: React.FC<{ view: PackView }> = ({ view: { stockCartons, tightest } }) => (
  <div>
    <div className="fx-target">Stock is enough for <strong>{cartons(stockCartons)}</strong></div>
    {tightest && (
      <div className="fx-note fx-from">
        Limited by {nameCode(tightest.name, tightest.code)}: {formatNumber(tightest.available)} {tightest.unit} in stock
        {tightest.other > 0 && <>, {formatNumber(tightest.other)} {tightest.unit} taken by the other cards</>}, {formatNumber(tightest.perCarton * tightest.share)} {tightest.unit} per CTN.
      </div>
    )}
  </div>
);

/** Cartons of the item that are packed and still in the store, so nobody packs what is already there. */
const ReadyStock: React.FC<{ readyPieces: number | null; piecesPerCarton: number; store?: string }> = ({ readyPieces, piecesPerCarton, store }) => (
  readyPieces === null || !piecesPerCarton
    ? <div className="fx-ready">Already packed stock could not be read. Press Refresh stock.</div>
    : (
      <div className="fx-ready" data-some={readyPieces > 0 || undefined} title={`${pieces(readyPieces)} in ${store}`}>
        <InboxOutlined aria-hidden="true" />
        <span>Already Packed (Un-dispatched): <strong>{cartons(readyPieces / piecesPerCarton)} · {gross(readyPieces / 144)}</strong></span>
      </div>
    )
);

export const PackSetupStep: React.FC<StepProps & { loading: boolean; onRefresh: () => void }> = ({ sheet, loading, onRefresh }) => {
  const { data, views, blocks, numberOf } = sheet;
  if (!data) return null;
  const styles = packingStyles();
  const items = data.items.map((i) => ({ value: i.id, name: i.name, code: i.itemCode }));

  const card = (view: PackView) => {
    const { pack, item, detail, order } = view;
    const name = `Batch ${numberOf(pack.key)}`;
    const block = blocks[pack.key];
    const ready = typeof detail === 'object';
    if (pack.posted) {
      return (
        <article key={pack.key} className="fx-machine" data-state="locked" aria-label={name}>
          <div className="fx-machine-head">
            <div className="fx-code">{name}</div>
            <span className="fx-badge" data-tone="success"><CheckOutlined /> Posted</span>
          </div>
          <dl><dt>{pack.posted.batchNo}</dt><dd>{cartons(pack.cartons ?? 0)}</dd></dl>
        </article>
      );
    }
    return (
      <article key={pack.key} className="fx-machine" aria-label={name}
        data-state={!block ? 'ready' : ready && view.stockCartons < 1 ? 'blocked' : undefined}>
        <div className="fx-machine-head">
          <div className="fx-code">{name}</div>
          <div className="fx-tools">
            {item && (
              <FxButton size="small" tone="slate" icon={<CopyOutlined />} title="Adds a batch of the same item and packing, for another order" onClick={() => sheet.add(pack)}>
                Same item
              </FxButton>
            )}
            {views.length > 1 && (
              <button type="button" className="fx-icon-btn" title="Remove batch" aria-label={`Remove ${name}`} onClick={() => sheet.remove(pack.key)}>
                <DeleteOutlined />
              </button>
            )}
          </div>
        </div>
        <Pick label="Finished good" filled={item}>
          <ChoiceSelect label={`${name} finished good`} placeholder="Select the finished good" value={item?.id} options={items}
            empty="No spoke finished goods in Products & Items" onChange={(itemId) => sheet.patch(pack.key, { itemId })} />
        </Pick>
        <Pick label="Customer (optional)" filled={pack.customer}>
          <ChoiceSelect label={`${name} customer`} placeholder="Select the customer" value={pack.customer} disabled={!ready}
            options={customerChoices(view)} current={{ value: pack.customer, name: customerText(pack.customer) }}
            onChange={(customer) => sheet.patch(pack.key, pickCustomer(view, customer))} />
        </Pick>
        {pack.customer !== SAFETY_STOCK && (
          <Pick label="Open sales order (SOC)" filled={order}>
            <ChoiceSelect label={`${name} sales order`} placeholder="Select an open SOC" value={pack.soc} disabled={!ready}
              options={orderChoices(view)} current={pack.soc ? { value: pack.soc, name: pack.soc } : undefined}
              empty="This customer has no open SOC for this item" onChange={(soc) => sheet.patch(pack.key, { soc })} />
          </Pick>
        )}
        {order && (
          <div className="fx-need">
            <div><span className="fx-label">Order remaining</span><strong>{gross(view.orderGross)}</strong></div>
            <div><span className="fx-label">Full cartons</span><strong>{cartons(view.orderCartons)}</strong></div>
          </div>
        )}
        <Pick label="Packing mode" filled={pack.mode}>
          <Pills size="small" label={`${name} packing mode`} options={MODES} value={pack.mode} onChange={(mode) => sheet.patch(pack.key, { mode })} />
        </Pick>
        <Pick label="Packing style" filled={pack.style}>
          <ChoiceSelect label={`${name} packing style`} placeholder="Select the packing style" value={pack.style} options={styles}
            onChange={(style) => sheet.patch(pack.key, { style })} />
        </Pick>
        {ready && view.parts.length > 0 && <CartonRecipe view={view} />}
        {pack.style && (
          <div className="fx-packing" role="status">
            <span className="fx-label">Packing summary</span>
            <strong>{packingText(pack)}</strong>
          </div>
        )}
        {item && ready && block && <p className="fx-note fx-bad" role="status">{block}</p>}
        <div className="fx-machine-foot">
          {!item ? <span className="fx-note">Live stock of the spokes and nipples shows here.</span>
            : detail === 'failed' ? (
              <>
                <span className="fx-bad" role="status">Stock and open orders could not be checked.</span>
                <FxButton size="small" tone="error" icon={<ReloadOutlined />} onClick={() => sheet.retry(item.id)}>Retry</FxButton>
              </>
            ) : !ready ? <span className="fx-note" role="status"><LoadingOutlined /> Checking stock and open orders…</span>
              : view.stockCartons > 0 ? <StockLimit view={view} />
                : <span className="fx-badge" data-tone="error"><StopOutlined /> Stock for no carton</span>}
          {item && typeof detail === 'object' && (
            <ReadyStock readyPieces={detail.readyPieces} piecesPerCarton={view.piecesPerCarton} store={data.stores.finished.name} />
          )}
        </div>
      </article>
    );
  };

  return (
    <section className="fx-stack" aria-label="Packing batches">
      <div className="fx-bar">
        <p className="fx-note">
          Add one card for each item, order and packing mode. Spokes leave {data.stores.spokes.name}, nipples leave {data.stores.nipples.name}.
        </p>
        <FxButton size="small" tone="slate" icon={<ReloadOutlined />} busy={loading} onClick={onRefresh}>Refresh stock</FxButton>
        <FxButton size="small" icon={<PlusOutlined />} onClick={() => sheet.add()}>Add another batch</FxButton>
      </div>
      {!data.items.length && (
        <p className="fx-note fx-bad" role="alert">
          <WarningOutlined /> There are no spoke finished goods yet. Add them to <Link to="/master-data/items">Products &amp; Items</Link>.
        </p>
      )}
      <div className="fx-fleet">{views.map(card)}</div>
    </section>
  );
};

// ─── Step 3: cartons ─────────────────────────────────────────────────────────

/** The part that runs out first: this batch, what it rejects, the other batches of the sheet, and what stays in the store. */
const StockBar: React.FC<{ part: PartUse }> = ({ part: { available, needed, rejected, other } }) => {
  const whole = Math.max(available, needed + rejected + other) || 1;
  const width = (value: number) => ({ width: `${(value / whole) * 100}%` });
  return (
    <div className="fx-coil" data-short={needed + rejected + other > available || undefined} aria-hidden="true">
      <span data-part="net" style={width(needed)} /><span data-part="scrap" style={width(rejected)} /><span data-part="other" style={width(other)} />
    </div>
  );
};

export const PackQuantityStep: React.FC<StepProps & { attempted: boolean; /** The OT field of the shift. */ overtime: React.ReactNode }> = ({ sheet, attempted, overtime }) => {
  const { openViews, issues, totals, numberOf } = sheet;

  const row = (view: PackView) => {
    const { pack, item, order, tightest } = view;
    const name = `Batch ${numberOf(pack.key)}`;
    const found = issues[pack.key];
    const showIssues = found && (attempted || Boolean(pack.cartons));
    const most = order ? Math.min(view.stockCartons, view.orderCartons) : view.stockCartons;
    const left = view.stockCartons - (pack.cartons ?? 0);
    return (
      <article key={pack.key} id={`fx-pack-${pack.key}`} className="fx-row" data-kind="pack" aria-label={name}
        data-ready={!found || undefined} data-issues={showIssues || undefined}>
        <div className="fx-cell" data-cell="items">
          <div>
            <div className="fx-code">{name}</div>
            <div>{itemText(item)}</div>
            <strong className="fx-from">{packingText(pack)}</strong>
            <div className="fx-note fx-from">
              For {orderText(view)}{order && <>: <span className={(pack.cartons ?? 0) > view.orderCartons ? 'fx-bad' : undefined}>{cartons(view.orderCartons)} remaining</span></>}
            </div>
          </div>
        </div>
        <div className="fx-cell">
          <span className="fx-label">Cartons (CTN)</span>
          <span className="fx-output" data-fill={fillOf(pack.cartons)}>
            <QuantityInput aria-label={`${name} cartons`} placeholder="Cartons" precision={0} max={100_000} value={pack.cartons}
              onChange={(value) => sheet.patch(pack.key, { cartons: value })} onKeyDown={moveInColumn} />
          </span>
          <span className="fx-note fx-from">Up to {cartons(most)}</span>
        </div>
        <div className="fx-cell" data-cell="figure">
          <span className="fx-label">Total GRS</span>
          <span className="fx-reached">{pack.cartons ? gross(view.gross) : '–'}</span>
          <span className="fx-note fx-from">{formatNumber(view.piecesPerCarton / 144)} per CTN</span>
        </div>
        <div className="fx-cell" data-cell="figure">
          <span className="fx-label">Total PCS</span>
          <span className="fx-reached">{pack.cartons ? pieces(view.pieces) : '–'}</span>
          <span className="fx-note fx-from">{formatNumber(view.piecesPerCarton)} per CTN</span>
        </div>
        <div className="fx-cell" data-cell="figure">
          <span className="fx-label">Net weight</span>
          <span className="fx-reached">{pack.cartons ? kilos(view.weightKg) : '–'}</span>
        </div>
        <div className="fx-cell" data-cell="figure">
          <span className="fx-label">Stock left</span>
          <span className={`fx-reached${left < 0 ? ' fx-bad' : ''}`}>{left < 0 ? `Short ${cartons(-left)}` : cartons(left)}</span>
          {tightest && <StockBar part={tightest} />}
          {tightest && <span className="fx-note fx-from">{PART_NAMES[tightest.kind]} run out first</span>}
        </div>
        <div className="fx-cell" data-cell="rejects">
          <PackRejects label={name} parts={rejectParts(view.parts)} value={pack.rejects} onChange={(rejects) => sheet.patch(pack.key, { rejects })} />
        </div>
        {showIssues && <ul className="fx-issues">{found.map((text) => <li key={text}>{text}</li>)}</ul>}
      </article>
    );
  };

  return (
    <section className="fx-stack" aria-label="Cartons">
      <div className="fx-bar">
        <p className="fx-note">Type the full cartons and press Enter to move to the next batch. Gross, pieces and weight follow.</p>
        {overtime}
        {totals.cartons > 0 && (
          <p className="fx-note" role="status">
            Sheet total: <strong className="fx-sum">{cartons(totals.cartons)}, {gross(totals.gross)}, {pieces(totals.pieces)}, {kilos(totals.weightKg)}</strong>
            {totals.rejectedPcs > 0 && <>, rejected <strong className="fx-warn">{pieces(totals.rejectedPcs)}</strong></>}
          </p>
        )}
      </div>
      <div className="fx-glass fx-panel fx-grid">
        <div className="fx-row-head" data-kind="pack" aria-hidden="true">
          {['Batch', 'Cartons (CTN)'].map((t) => <span key={t} className="fx-label">{t}</span>)}
          {['Total GRS', 'Total PCS', 'Net weight', 'Stock left'].map((t) => <span key={t} className="fx-label" data-num>{t}</span>)}
          <span className="fx-reject">{['Rejected (PCS)', 'Reason'].map((t) => <span key={t} className="fx-label">{t}</span>)}</span>
        </div>
        <div className="fx-rows">{openViews.map(row)}</div>
      </div>
    </section>
  );
};

// ─── Step 4: check and post ──────────────────────────────────────────────────

export const PackSummaryStep: React.FC<StepProps> = ({ sheet }) => {
  const { data, totals, views, postingKey, unclear, numberOf } = sheet;
  const status = ({ pack }: PackView) => {
    if (pack.posted) return <><strong className="fx-good"><CheckOutlined /> {pack.posted.batchNo}</strong><div className="fx-note">{pack.posted.entryNumber}</div></>;
    if (pack.key === postingKey) return <span><LoadingOutlined /> Posting…</span>;
    if (pack.key === unclear) return <span className="fx-warn"><WarningOutlined /> Not confirmed</span>;
    return <span className="fx-note">Not posted yet</span>;
  };
  return (
    <>
      <section className="fx-glass fx-panel fx-totals" data-kind="pack" aria-label="Totals of all batches">
        <div data-tone="success"><span className="fx-label">Total cartons</span><span className="fx-figure">{cartons(totals.cartons)}</span></div>
        <div data-tone="primary"><span className="fx-label">Total gross</span><span className="fx-figure">{gross(totals.gross)}</span></div>
        <div data-tone="primary"><span className="fx-label">Total pieces</span><span className="fx-figure">{pieces(totals.pieces)}</span></div>
        <div data-tone="primary"><span className="fx-label">Net weight</span><span className="fx-figure">{kilos(totals.weightKg)}</span></div>
        <div data-tone={totals.rejectedPcs > 0 ? 'warning' : 'primary'}>
          <span className="fx-label">Total rejection</span><span className="fx-figure">{pieces(totals.rejectedPcs)}</span>
          {totals.rejectedPcs > 0 && <span className="fx-note">{kilos(totals.rejectedKg)}</span>}
        </div>
      </section>
      <section className="fx-glass fx-panel fx-review-panel" aria-label="Batches to post">
        <table className="fx-review">
          <thead>
            <tr>
              {['Batch', 'Customer and SOC', 'Packing'].map((t) => <th key={t} className="fx-label" style={{ display: 'table-cell' }}>{t}</th>)}
              {['Cartons', 'Gross', 'Pieces', 'Net weight', 'Rejected'].map((t) => (
                <th key={t} data-num className="fx-label" style={{ display: 'table-cell' }}>{t}</th>
              ))}
              <th className="fx-label" style={{ display: 'table-cell' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {views.map((v) => (
              <tr key={v.pack.key}>
                <td data-label="Batch">
                  <strong>Batch {numberOf(v.pack.key)}</strong>
                  <div>{itemText(v.item)}</div>
                </td>
                <td data-label="Customer and SOC">
                  {customerText(v.pack.customer)}
                  {v.pack.soc && <div className="fx-note">{v.pack.soc}</div>}
                </td>
                <td data-label="Packing"><strong>{packingText(v.pack)}</strong></td>
                <td data-label="Cartons" data-num><strong>{cartons(v.pack.cartons ?? 0)}</strong></td>
                <td data-label="Gross" data-num>{gross(v.gross)}</td>
                <td data-label="Pieces" data-num>{pieces(v.pieces)}</td>
                <td data-label="Net weight" data-num>{kilos(v.weightKg)}</td>
                <td data-label="Rejected" data-num>
                  {pieces(v.rejectedPcs)}
                  {rejectTotals(v.pack.rejects).map((r) => (
                    <div key={r.part ?? ''} className="fx-note">
                      {rejectParts(v.parts).find((p) => p.code === r.part)?.label} {formatNumber(r.pieces)}{r.reason && `, ${r.reason}`}
                    </div>
                  ))}
                </td>
                <td data-label="Status">{status(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {views.some((v) => v.pack.mode !== 'WITHOUT_NIPPLE') && (
        <p className="fx-note">Finished cartons enter {data?.stores.finished.name}, ready for Sales Dispatch.</p>
      )}
      {views.some((v) => v.pack.mode === 'WITHOUT_NIPPLE') && (
        <p className="fx-note fx-warn">
          Batches packed Without Nipple do not enter {data?.stores.finished.name} yet. Add their nipples in Daily Packing Entry first.
        </p>
      )}
    </>
  );
};

export const PacksPosted: React.FC<StepProps & { action: React.ReactNode }> = ({ sheet: { views }, action }) => (
  <section className="fx-glass fx-panel fx-stack" aria-label="Posted">
    <div className="fx-bar">
      <h2 className="fx-heading" role="status"><CheckOutlined className="fx-good" /> {packsText(views.length)} posted</h2>
      {action}
    </div>
    <ul className="fx-posted">
      {views.map((v) => (
        <li key={v.pack.key}>
          <strong>{v.pack.posted?.batchNo}</strong>
          <span>{cartons(v.pack.cartons ?? 0)} for {v.pack.soc ?? 'Safety Stock'}</span>
        </li>
      ))}
    </ul>
    {views.some((v) => v.pack.mode === 'WITHOUT_NIPPLE') && (
      <p className="fx-note">Batches packed without nipples are ready for dispatch once their nipples are added in Daily Packing Entry.</p>
    )}
  </section>
);
