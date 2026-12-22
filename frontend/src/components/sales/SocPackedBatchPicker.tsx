import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Checkbox, InputNumber, Spin, theme } from 'antd';
import dayjs from 'dayjs';
import apiService from '../../services/api';
import { lineSocNo } from '../../utils/socPackingGate';
import {
  BatchLine,
  SocPackedBatch,
  batchScopeOf,
  deselectBatch,
  lineBatchKey,
  lineBatchScope,
  lineCartons,
  selectBatch,
  setBatchCartons,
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
 * Packed batches of every SOC item on the Delivery Note, grouped by packing
 * mode. Ticking a batch makes it a delivery line, so outer-only and inner-only
 * cartons always travel on separate lines.
 */
const SocPackedBatchPicker: React.FC<SocPackedBatchPickerProps> = ({ lines, onChange, state }) => {
  const { token } = theme.useToken();
  const [showDispatched, setShowDispatched] = useState(false);
  const { batches, failed, reload } = state;

  const groups = useMemo(() => {
    const scopes = [...new Set(lines.map(lineBatchScope).filter(Boolean))];
    return scopes
      .map((scope) => {
        const own = (batches ?? []).filter((b) => batchScopeOf(b.socNo, b.itemId) === scope);
        const line = lines.find((l) => lineBatchScope(l) === scope)!;
        const modes = [...new Set(own.map((b) => b.packingMode))].map((mode) => ({ mode, rows: own.filter((b) => b.packingMode === mode) }));
        return { scope, line, own, modes };
      })
      .filter((g) => g.own.length > 0);
  }, [lines, batches]);
  const lineByBatch = useMemo(() => new Map(lines.map((l) => [lineBatchKey(l), l] as const).filter(([k]) => k)), [lines]);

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
  if (groups.length === 0) return null;

  const isDone = (b: SocPackedBatch) => !b.awaitingNipples && b.remainingGrs <= 0.0001 && !lineByBatch.has(b.key);
  const doneCount = groups.reduce((s, g) => s + g.own.filter(isDone).length, 0);
  const cell: React.CSSProperties = { padding: `${token.paddingXS}px ${token.paddingSM}px`, textAlign: 'left', verticalAlign: 'middle' };
  const num: React.CSSProperties = { ...cell, textAlign: 'right', whiteSpace: 'nowrap' };
  const head: React.CSSProperties = {
    color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontWeight: 600, textTransform: 'uppercase', whiteSpace: 'nowrap',
  };
  const muted: React.CSSProperties = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  const total = (rows: SocPackedBatch[], pick: (b: SocPackedBatch) => number) => rows.reduce((s, b) => s + pick(b), 0);
  const loading = (b: SocPackedBatch) => {
    const l = lineByBatch.get(b.key);
    return l ? lineCartons(l, b) : 0;
  };

  return (
    <section
      aria-label="Packed batches to dispatch"
      style={{
        margin: `${token.marginSM}px 0 ${token.marginLG}px`, padding: token.padding, background: token.colorBgContainer,
        border: `1px solid ${token.colorBorder}`, borderRadius: token.borderRadiusLG, fontVariantNumeric: 'tabular-nums',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: token.marginXS }}>
        <div>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700, color: token.colorText }}>Packed batches to dispatch</div>
          <div style={muted}>Tick the batches going on this vehicle. Each one becomes its own delivery line.</div>
        </div>
        {doneCount > 0 && (
          <Button type="link" size="small" onClick={() => setShowDispatched((v) => !v)} aria-expanded={showDispatched}>
            {showDispatched ? 'Hide' : 'Show'} {doneCount} fully dispatched {doneCount === 1 ? 'batch' : 'batches'}
          </Button>
        )}
      </div>

      {groups.map((g) => (
        <div key={g.scope} style={{ marginTop: token.marginLG }}>
          <div style={{ color: token.colorText, fontWeight: 600 }}>{g.own[0].itemName || g.line.itemName}</div>
          <div style={muted}>{[lineSocNo(g.line), g.own[0].itemCode].filter(Boolean).join(', ')}</div>
          <div style={{ overflowX: 'auto', marginTop: token.marginXS }}>
            <table style={{ width: '100%', minWidth: 860, borderCollapse: 'collapse', color: token.colorText }}>
              <thead>
                <tr>
                  <th style={{ ...cell, ...head }}>Mode / batch</th>
                  <th style={{ ...cell, ...head }}>Packing style</th>
                  <th style={{ ...num, ...head }}>Packed CTN</th>
                  <th style={{ ...num, ...head }}>Dispatched CTN</th>
                  <th style={{ ...num, ...head }}>Remaining CTN</th>
                  <th style={{ ...num, ...head }}>Remaining PCS</th>
                  <th style={{ ...num, ...head }}>Net KG</th>
                  <th style={{ ...num, ...head }}>This delivery CTN</th>
                </tr>
              </thead>
              {g.modes.map(({ mode, rows }) => {
                const awaiting = rows.every((b) => b.awaitingNipples);
                const visible = rows.filter((b) => showDispatched || !isDone(b));
                const now = total(rows, loading);
                const strong: React.CSSProperties = { fontWeight: 700, background: token.colorFillAlter };
                return (
                  <tbody key={mode}>
                    <tr style={{ borderTop: `1px solid ${token.colorBorder}` }}>
                      <th scope="rowgroup" style={{ ...cell, ...strong }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: token.marginXS }}>
                          <SpokeGlyph mode={mode} />
                          {rows[0].packingModeLabel}
                        </span>
                      </th>
                      <td style={{ ...cell, ...strong, ...muted, fontWeight: 400 }}>
                        {awaiting ? 'Add nipples in Daily Packing Entry before dispatch' : null}
                      </td>
                      <td style={{ ...num, ...strong }}>{fmt(total(rows, (b) => b.packedCartons))}</td>
                      <td style={{ ...num, ...strong }}>{fmt(total(rows, (b) => b.dispatchedCartons))}</td>
                      <td style={{ ...num, ...strong }}>{fmt(total(rows, (b) => b.remainingCartons))}</td>
                      <td style={{ ...num, ...strong }}>{fmt(total(rows, (b) => b.remainingPcs), 0)}</td>
                      <td style={{ ...num, ...strong }}>{fmt(total(rows, (b) => b.remainingNetKg))}</td>
                      <td style={{ ...num, ...strong, color: now > 0 ? token.colorPrimaryText : token.colorTextSecondary }}>
                        {now > 0 ? `${fmt(now)}, leaves ${fmt(Math.max(0, total(rows, (b) => b.remainingCartons) - now))}` : '—'}
                      </td>
                    </tr>
                    {visible.map((b) => {
                      const line = lineByBatch.get(b.key);
                      const over = !!line && lineCartons(line, b) > b.remainingCartons + 0.01;
                      return (
                        <tr key={b.key} style={{ borderTop: `1px solid ${token.colorBorderSecondary}`, background: line ? token.colorPrimaryBg : undefined }}>
                          <td style={cell}>
                            <Checkbox
                              checked={!!line}
                              disabled={!line && (b.awaitingNipples || b.remainingGrs <= 0.0001)}
                              onChange={(e) => onChange(e.target.checked ? selectBatch(lines, b) : deselectBatch(lines, b))}
                              aria-label={`Dispatch ${b.packingModeLabel} batch ${b.batchNo}, ${b.key}`}
                            >
                              <span style={{ fontWeight: 600 }}>{b.batchNo}</span>
                              <span style={{ ...muted, display: 'block' }}>
                                {[b.entryNumber !== b.batchNo && b.entryNumber, b.packedAt && dayjs(b.packedAt).format('DD MMM YYYY'),
                                  b.shiftedFromSafetyStock && 'from safety stock'].filter(Boolean).join(', ')}
                              </span>
                            </Checkbox>
                          </td>
                          <td style={cell}>{b.packingStyle}</td>
                          <td style={num}>{fmt(b.packedCartons)}</td>
                          <td style={num}>{fmt(b.dispatchedCartons)}</td>
                          <td style={{ ...num, fontWeight: 700 }}>{fmt(b.remainingCartons)}</td>
                          <td style={num}>{fmt(b.remainingPcs, 0)}</td>
                          <td style={num}>{fmt(b.remainingNetKg)}</td>
                          <td style={num}>
                            {line ? (
                              <InputNumber
                                size="small"
                                className="sheet-qty"
                                min={0}
                                value={lineCartons(line, b)}
                                status={over ? 'error' : undefined}
                                onChange={(v) => onChange(setBatchCartons(lines, b, Number(v) || 0))}
                                aria-label={`Cartons to dispatch from ${b.packingModeLabel} batch ${b.batchNo}, ${b.key}`}
                                style={{ width: 96 }}
                              />
                            ) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                );
              })}
            </table>
          </div>
        </div>
      ))}
    </section>
  );
};

export default SocPackedBatchPicker;
