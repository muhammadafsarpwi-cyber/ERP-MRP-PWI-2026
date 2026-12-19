import React from 'react';
import { theme } from 'antd';

export type LifeStatus = 'ACTIVE' | 'HOLDING' | 'CLOSED';
type Run = {
  status: string; dispositionType?: string | null; dispositionNote?: string | null;
  productionLife?: number | null; unitCost?: number | null; reason?: string | null;
};
export const lifeNumber = (value?: number | null) => value == null ? '—' :
  value.toLocaleString('en-US', { maximumFractionDigits: 2 });

export function lifeStatus(run: Run): LifeStatus {
  if (run.status === 'HOLDING' || run.status === 'STANDBY' || run.dispositionType === 'RETURN_TO_STORE'
    || run.dispositionNote === 'Holding (Reusable)') return 'HOLDING';
  return run.status === 'ACTIVE' ? 'ACTIVE' : 'CLOSED';
}

export function isScrappedRun(run: Run) {
  return lifeStatus(run) === 'CLOSED' && (run.dispositionType === 'SCRAPPED'
    || run.dispositionNote === 'Scrapped / Replaced'
    || (!run.dispositionType && /^Replaced by new issue/i.test(run.reason || '')));
}

export function summarizeLife(rows: Run[]) {
  let active = 0, holding = 0, closed = 0, missing = 0, cost = 0, production = 0;
  for (const run of rows) {
    const status = lifeStatus(run);
    production += Number(run.productionLife ?? 0);
    if (status === 'ACTIVE') active++;
    else if (status === 'HOLDING') holding++;
    else if (isScrappedRun(run)) {
      closed++;
      if (run.unitCost == null || !Number.isFinite(run.unitCost)) missing++;
      else cost += run.unitCost;
    }
  }
  return { installs: rows.length, active, holding, closed, other: rows.length - active - holding - closed, missing, cost,
    totalProductionLife: production, avgLife: rows.length ? production / rows.length : null };
}
type Summary = ReturnType<typeof summarizeLife>;

export function LifeStatusPill({ run }: { run: Run }) {
  const { token } = theme.useToken();
  const status = lifeStatus(run);
  const [color, background, border] = status === 'HOLDING'
    ? [token.colorSuccessText, token.colorSuccessBg, token.colorSuccessBorder]
    : status === 'ACTIVE' ? [token.colorPrimaryText, token.colorPrimaryBg, token.colorPrimaryBorder]
    : isScrappedRun(run) ? [token.colorErrorText, token.colorErrorBg, token.colorErrorBorder]
    : [token.colorTextSecondary, token.colorFillAlter, token.colorBorderSecondary];
  return <span style={{ display: 'inline-block', borderRadius: 999, padding: '3px 10px', fontWeight: 700,
    fontSize: token.fontSizeSM, color, background, border: '1px solid ' + border }}>{status}</span>;
}

export default function ToolLifeOverview({ summary: s, selected, onSelect }: {
  summary: Summary; selected?: LifeStatus; onSelect: (value?: LifeStatus) => void;
}) {
  const { token } = theme.useToken();
  const cards = [
    { label: 'Total Tool Runs', tab: 'All Runs', value: s.installs, detail: 'All matching runs', color: token.colorPrimary },
    { label: 'Active (Live on Machine)', tab: 'Active', status: 'ACTIVE', value: s.active, detail: 'Currently installed', color: token.colorPrimary },
    { label: 'Holding (Reusable Stock)', tab: 'Holding (Reusable)', status: 'HOLDING', value: s.holding, detail: 'Returned or on standby', color: token.colorSuccessText },
    { label: 'Scrapped / Closed', tab: 'Scrapped / Closed', status: 'CLOSED', value: s.closed, color: token.colorErrorText,
      detail: 'PKR ' + lifeNumber(s.cost) + (s.missing ? ' recorded · ' + s.missing + ' unpriced' : ' scrap cost') },
    { label: 'Production Life', value: s.totalProductionLife, detail: lifeNumber(s.avgLife) + ' avg PCS / run', color: token.colorPrimary },
  ] satisfies Array<{ label: string; tab?: string; status?: LifeStatus; value: number; detail: string; color: string }>;
  return <section className="tool-life-overview" style={{ padding: token.paddingLG, fontVariantNumeric: 'tabular-nums' }}>
    <style>{`
      .tool-life-overview .life-grid { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:${token.marginLG}px; }
      @media(max-width:1200px) { .tool-life-overview .life-grid { grid-template-columns:repeat(auto-fit,minmax(175px,1fr)); } }
      .tool-life-overview .life-grid button {
        cursor:pointer; text-align:left; display:flex; flex-direction:column; gap:${token.marginXS}px;
        padding:${token.paddingMD}px; border-radius:${token.borderRadiusLG}px; font:inherit;
        background:${token.colorBgElevated}; border:1px solid ${token.colorBorderSecondary}; overflow-wrap:anywhere;
      }
      .tool-life-overview .life-grid button:hover, .tool-life-overview .life-grid button[aria-pressed=true] {
        border-color:${token.colorPrimaryHover}; box-shadow:${token.boxShadowTertiary};
      }
      .tool-life-overview .life-grid button:focus-visible { outline:2px solid ${token.colorPrimary}; outline-offset:2px; }
        .tool-life-overview .life-pills {
          display: inline-flex;
          white-space: nowrap;
          gap: ${token.marginXXS}px;
          padding: ${token.paddingXXS}px;
          border: 1px solid ${token.colorBorder};
          background: ${token.colorFillAlter};
          border-radius: 22px;
        }
        .tool-life-overview .life-pills > button {
          padding: 6px ${token.paddingXS}px;
          min-height: 34px;
          border: 1px solid ${token.colorBorder};
          border-radius: 999px;
          background: ${token.colorBgContainer};
          color: ${token.colorText};
          font: inherit;
          font-size: ${token.fontSizeSM}px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
          cursor: pointer;
          transition: background ${token.motionDurationFast}, border-color ${token.motionDurationFast}, box-shadow ${token.motionDurationFast};
        }
        .tool-life-overview .life-pills > button[aria-pressed="true"] {
          background: ${token.colorPrimary};
          border-color: ${token.colorPrimary};
          color: ${token.colorTextLightSolid};
          font-weight: 700;
          box-shadow: ${token.boxShadowSecondary};
        }
        .tool-life-overview .life-pills > button[aria-pressed="false"]:hover {
          background: ${token.colorPrimaryBg};
          border-color: ${token.colorPrimaryHover};
          color: ${token.colorPrimaryText};
        }
        .tool-life-overview .life-pills > button:focus-visible {
          outline: 2px solid ${token.colorPrimary};
          outline-offset: 2px;
        }
    `}</style>
    <div className="life-grid">
      {cards.map(card => <button type="button" key={card.label} onClick={() => onSelect(card.status)}
        aria-pressed={card.tab ? selected === card.status : undefined}
        title={'Show ' + (card.tab || 'All Runs')}>
        <span style={{ fontWeight: 600, fontSize: token.fontSizeSM, color: token.colorTextSecondary,
          textTransform: 'uppercase', minHeight: '3em' }}>{card.label}</span>
        <strong style={{ fontWeight: 700, fontSize: token.fontSizeHeading3, color: token.colorText,
          fontVariantNumeric: 'tabular-nums', borderLeft: '3px solid ' + card.color, paddingLeft: token.paddingXS }}>
          {lifeNumber(card.value)}{!card.tab && ' PCS'}
        </strong>
        <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{card.detail}</span>
      </button>)}
    </div>
    <div style={{ marginTop: token.marginLG, overflowX: 'auto' }}>
      <div className="life-pills" role="group" aria-label="Filter tool runs">
        {cards.map(card => card.tab && <button key={card.tab} type="button" aria-pressed={selected === card.status}
          onClick={() => onSelect(card.status)}>{card.tab} ({lifeNumber(card.value)})</button>)}
      </div>
    </div>
    {s.other > 0 && <div style={{ marginTop: token.marginSM, color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
      All Runs includes {lifeNumber(s.other)} closed {s.other === 1 ? 'run' : 'runs'} without a scrap or replacement record.
    </div>}
  </section>;
}
