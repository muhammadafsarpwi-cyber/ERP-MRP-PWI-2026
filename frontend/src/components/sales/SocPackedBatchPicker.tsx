import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, InputNumber, Spin, theme } from 'antd';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { DiagonalArrowsSvg } from '../../pages/sales/salesAnalyticsUi';
import { lineRequestedGrs, lineSocNo } from '../../utils/socPackingGate';
import {
  BatchLine,
  PackedBatchGroup,
  SocPackedBatch,
  batchLoadCartons,
  groupLoad,
  groupPackedBatches,
  lineBatchKey,
  lineBatchScope,
  linePackUnit,
  setGroupCartons,
} from './socPackedBatches.util';

const fmt = (n: number, dp = 2) => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: dp });

export interface SocPackedBatchesState {
  /** null until loaded. */
  batches: SocPackedBatch[] | null;
  failed: boolean;
  reload: () => void;
}

/** Packed batches of the SOCs on the open Delivery Note. `socKey` is a comma-separated list. */
export function useSocPackedBatches(socKey: string, excludeDeliveryId: string | undefined, active: boolean): SocPackedBatchesState {
  const [batches, setBatches] = useState<SocPackedBatch[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    setBatches(null);
    setFailed(false);
    if (!active || !socKey) return undefined;
    let current = true;
    apiService
      .get<any>('/sales/deliveries/soc-packed-batches', {
        socNos: socKey,
        ...(excludeDeliveryId ? { excludeDeliveryId } : {}),
      })
      .then((res: any) => {
        const rows = Array.isArray(res?.data) ? res.data : res?.data?.data;
        if (current) setBatches(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [socKey, excludeDeliveryId, active, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { batches, failed, reload };
}

/**
 * Hub and rim with the spokes that are in the carton: outer spokes lean one
 * way, inner spokes the other, a full set crosses both.
 */
const SpokeGlyph: React.FC<{ mode: string }> = ({ mode }) => {
  const { token } = theme.useToken();
  const lines = (lean: number) =>
    [0, 60, 120, 180, 240, 300].map((deg) => {
      const at = (r: number, a: number) => [12 + r * Math.cos((a * Math.PI) / 180), 12 + r * Math.sin((a * Math.PI) / 180)];
      const [x1, y1] = at(3, deg);
      const [x2, y2] = at(10, deg + lean);
      return <line key={`${lean}-${deg}`} x1={x1} y1={y1} x2={x2} y2={y2} />;
    });
  return (
    <svg width={22} height={22} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle cx={12} cy={12} r={10.5} stroke={token.colorBorder} strokeWidth={1.5} />
      <circle cx={12} cy={12} r={2.5} stroke={token.colorTextSecondary} strokeWidth={1.5} />
      <g stroke={token.colorPrimary} strokeWidth={1.5} strokeLinecap="round">
        {mode !== 'INNER_ONLY' && lines(32)}
        {mode !== 'OUTER_ONLY' && lines(-32)}
      </g>
    </svg>
  );
};

interface SocPackedBatchPickerProps {
  lines: BatchLine[];
  onChange: (lines: BatchLine[]) => void;
  state: SocPackedBatchesState;
}

/**
 * Packed stock of every SOC item on the Delivery Note, one row per packing mode
 * and packing style. The user enters one total per row; it is split over the
 * underlying batches, oldest first, and each batch used is its own delivery
 * line, so the saved note still names every batch.
 */
const SocPackedBatchPicker: React.FC<SocPackedBatchPickerProps> = ({ lines, onChange, state }) => {
  const { token } = theme.useToken();
  const [showDispatched, setShowDispatched] = useState(false);
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());
  const { batches, failed, reload } = state;

  const groups = useMemo(() => groupPackedBatches(batches ?? []), [batches]);
  const items = useMemo(() => {
    const scopes = [...new Set(lines.map(lineBatchScope).filter(Boolean))];
    return scopes
      .map((scope) => ({
        scope,
        line: lines.find((l) => lineBatchScope(l) === scope)!,
        rows: groups.filter((g) => g.scope === scope),
      }))
      // Batches are counted in GRS; goods sold in meters or kilograms are not loaded from them.
      .filter((i) => i.rows.length > 0 && lineRequestedGrs(i.line) !== null);
  }, [lines, groups]);
  const loadedKeys = useMemo(() => new Set(lines.map(lineBatchKey).filter(Boolean)), [lines]);

  if (failed) {
    return (
      <Alert
        type="warning"
        showIcon
        style={{ margin: `${token.marginSM}px 0` }}
        message="Packed batches could not be loaded. Load them before choosing what to dispatch."
        action={<Button size="small" onClick={reload}>Load again</Button>}
      />
    );
  }
  if (batches === null) {
    return lines.some(lineBatchScope) ? (
      <div style={{ padding: token.paddingSM, color: token.colorTextSecondary }}>
        <Spin size="small" /> <span style={{ marginInlineStart: token.marginXS }}>Loading packed batches…</span>
      </div>
    ) : null;
  }
  if (items.length === 0) return null;

  const isAwaiting = (g: PackedBatchGroup) => g.batches.every((b) => b.awaitingNipples);
  const isDone = (g: PackedBatchGroup) => !isAwaiting(g) && g.batches.every((b) => b.remainingGrs <= 0.0001 && !loadedKeys.has(b.key));
  const doneCount = items.reduce((s, i) => s + i.rows.filter(isDone).length, 0);
  const toggleRow = (key: string) =>
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const cell: React.CSSProperties = { padding: `${token.paddingSM}px`, textAlign: 'left', verticalAlign: 'middle' };
  const num: React.CSSProperties = { ...cell, textAlign: 'right', whiteSpace: 'nowrap' };
  const head: React.CSSProperties = {
    color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 600, textTransform: 'uppercase', whiteSpace: 'nowrap',
  };
  const muted: React.CSSProperties = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  const total = (rows: SocPackedBatch[], pick: (b: SocPackedBatch) => number) => rows.reduce((s, b) => s + pick(b), 0);

  return (
    <section
      aria-label="Packed stock to dispatch"
      style={{
        margin: `${token.marginSM}px 0 ${token.marginLG}px`, padding: token.padding, background: token.colorBgContainer,
        border: `1px solid ${token.colorBorder}`, borderRadius: token.borderRadiusLG, fontVariantNumeric: 'tabular-nums',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: token.marginXS }}>
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700, color: token.colorText }}>Packed stock to dispatch</div>
          <div style={muted}>Enter one total for each packing mode and style. The oldest batches are loaded first.</div>
        </div>
        {doneCount > 0 && (
          <Button type="link" size="small" onClick={() => setShowDispatched((v) => !v)} aria-expanded={showDispatched}>
            {showDispatched ? 'Hide' : 'Show'} fully dispatched ({doneCount})
          </Button>
        )}
      </div>

      {items.map(({ scope, line, rows }) => {
        const unit = linePackUnit(line);
        const first = rows[0].batches[0];
        const visible = rows.filter((g) => showDispatched || !isDone(g));
        return (
          <div key={scope} style={{ marginTop: token.marginLG }}>
            <div style={{ color: token.colorText, fontWeight: 600 }}>{first.itemName || line.itemName}</div>
            <div style={muted}>{[lineSocNo(line), first.itemCode].filter(Boolean).join(', ')}</div>
            {visible.length === 0 ? (
              <div style={{ ...muted, marginTop: token.marginXS }}>Everything packed for this item is already dispatched.</div>
            ) : (
              <div style={{ overflowX: 'auto', marginTop: token.marginXS }}>
                <table style={{ width: '100%', minWidth: 900, borderCollapse: 'collapse', color: token.colorText }}>
                  <thead>
                    <tr>
                      <th scope="col" style={{ ...cell, ...head }}>Packing mode</th>
                      <th scope="col" style={{ ...cell, ...head }}>Packing style</th>
                      <th scope="col" style={{ ...num, ...head }}>Packed {unit}</th>
                      <th scope="col" style={{ ...num, ...head }}>Dispatched {unit}</th>
                      <th scope="col" style={{ ...num, ...head }}>Remaining {unit}</th>
                      <th scope="col" style={{ ...num, ...head }}>Remaining PCS</th>
                      <th scope="col" style={{ ...num, ...head }}>Net KG</th>
                      <th scope="col" style={{ ...num, ...head }}>This delivery {unit}</th>
                    </tr>
                  </thead>
                  {visible.map((g) => {
                    const load = groupLoad(lines, g);
                    const awaiting = isAwaiting(g);
                    const open = openRows.has(g.key);
                    const loaded = load.grs > 0;
                    const name = [g.packingModeLabel, g.packingStyle].filter(Boolean).join(', ');
                    return (
                      <tbody key={g.key} style={{ borderTop: `1px solid ${token.colorBorder}` }}>
                        <tr style={{ background: loaded ? token.colorPrimaryBg : undefined }}>
                          <th scope="row" style={{ ...cell, fontWeight: 600 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: token.marginXS }}>
                              <SpokeGlyph mode={g.packingMode} />
                              <div>
                                <div>{g.packingModeLabel}</div>
                                <Button
                                  shape="round"
                                  size="small"
                                  icon={<DiagonalArrowsSvg expanded={open} />}
                                  onClick={() => toggleRow(g.key)}
                                  aria-expanded={open}
                                  aria-label={`${open ? 'Hide' : 'View'} batches of ${name}`}
                                  style={{ marginTop: token.marginXXS, fontSize: token.fontSizeSM }}
                                >
                                  {open ? 'Hide' : 'View'} {g.batches.length} {g.batches.length === 1 ? 'batch' : 'batches'}
                                </Button>
                              </div>
                            </div>
                          </th>
                          <td style={cell}>
                            {g.packingStyle || '—'}
                            {awaiting && <div style={muted}>Add nipples in Daily Packing Entry before dispatch</div>}
                          </td>
                          <td style={num}>{fmt(total(g.batches, (b) => b.packedCartons))}</td>
                          <td style={num}>{fmt(total(g.batches, (b) => b.dispatchedCartons))}</td>
                          <td style={{ ...num, fontWeight: 700, fontSize: token.fontSizeLG }}>{fmt(load.remainingCartons)}</td>
                          <td style={num}>{fmt(total(g.batches, (b) => b.remainingPcs), 0)}</td>
                          <td style={num}>{fmt(total(g.batches, (b) => b.remainingNetKg))}</td>
                          <td style={num}>
                            {awaiting || (load.remainingGrs <= 0.0001 && !loaded) ? '—' : (
                              <>
                                <InputNumber
                                  className="sheet-qty"
                                  min={0}
                                  placeholder="0"
                                  value={loaded ? load.cartons : null}
                                  status={load.over || load.uneven ? 'error' : undefined}
                                  onChange={(v) => onChange(setGroupCartons(lines, g, Number(v) || 0))}
                                  aria-label={`${unit} to dispatch from ${name}`}
                                  style={{ width: 112 }}
                                />
                                {load.over && (
                                  <div style={{ ...muted, color: token.colorErrorText }}>Only {fmt(load.remainingCartons)} {unit} left</div>
                                )}
                                {load.uneven && (
                                  <div>
                                    <Button
                                      type="link"
                                      size="small"
                                      onClick={() => onChange(setGroupCartons(lines, g, load.cartons))}
                                      style={{ padding: 0, height: 'auto', fontSize: token.fontSizeSM }}
                                    >
                                      Spread over batches
                                    </Button>
                                  </div>
                                )}
                                {loaded && !load.over && !load.uneven && (
                                  <div style={muted}>{fmt(load.grs)} GRS · {fmt(load.grs * 144, 0)} PCS</div>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                        {open && g.batches.map((b) => {
                          const cartons = batchLoadCartons(lines, b);
                          return (
                            <tr key={b.key} style={{ borderTop: `1px solid ${token.colorBorderSecondary}`, background: token.colorFillAlter }}>
                              <td style={{ ...cell, paddingInlineStart: token.paddingSM + 22 + token.marginXS }}>
                                <div>{b.batchNo}</div>
                                {b.entryNumber && b.entryNumber !== b.batchNo && <div style={muted}>{b.entryNumber}</div>}
                              </td>
                              <td style={{ ...cell, ...muted }}>
                                {[b.packedAt && dayjs(b.packedAt).format('DD MMM YYYY'), b.shiftedFromSafetyStock && 'from safety stock'].filter(Boolean).join(', ')}
                              </td>
                              <td style={num}>{fmt(b.packedCartons)}</td>
                              <td style={num}>{fmt(b.dispatchedCartons)}</td>
                              <td style={num}>{fmt(b.remainingCartons)}</td>
                              <td style={num}>{fmt(b.remainingPcs, 0)}</td>
                              <td style={num}>{fmt(b.remainingNetKg)}</td>
                              <td style={{ ...num, fontWeight: cartons > 0 ? 700 : 400, color: cartons > 0 ? token.colorPrimaryText : token.colorTextSecondary }}>
                                {cartons > 0 ? fmt(cartons) : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    );
                  })}
                </table>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
};

export default SocPackedBatchPicker;
