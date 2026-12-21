import React from 'react';
import { Spin, Tag, Tooltip, theme } from 'antd';
import type { ItemStatus, OverallStatus } from './api';
import { OVERALL_LABEL } from './api';

/** Token-driven styles for every checklist tab. Rendered once by the page. */
export function ChecklistStyles() {
  const { token: t } = theme.useToken();
  return (
    <style>{`
      .mc-page{display:grid;gap:24px;min-width:0;color:${t.colorText};font-variant-numeric:tabular-nums}
      .mc-page h2{margin:0;font-size:18px;font-weight:700;letter-spacing:-.02em;color:${t.colorText}}
      .mc-page small{display:block;color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px;font-weight:400}
      .mc-label{display:block;font-size:${t.fontSizeSM}px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:${t.colorTextSecondary}}
      .mc-surface{min-width:0;border:1px solid ${t.colorBorderSecondary};background:${t.colorBgContainer};border-radius:16px;box-shadow:${t.boxShadowTertiary}}
      .mc-pad{padding:20px}
      .mc-between{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
      .mc-fields{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));align-items:end}
      .mc-fields label{display:grid;gap:6px;min-width:0}
      .mc-fields .ant-select,.mc-fields .ant-picker,.mc-fields .ant-input-affix-wrapper{width:100%}
      .mc-switch{display:inline-flex;gap:4px;padding:3px;border-radius:28px;background:${t.colorFillAlter};border:1px solid ${t.colorBorder};flex-wrap:wrap}
      .mc-switch button{display:inline-flex;align-items:center;gap:6px;padding:4px 14px;border-radius:24px;border:1px solid ${t.colorBorder};
        background:${t.colorBgContainer};color:${t.colorText};font:inherit;font-size:${t.fontSizeSM}px;font-weight:600;white-space:nowrap;cursor:pointer;
        transition:background ${t.motionDurationMid},border-color ${t.motionDurationMid},color ${t.motionDurationMid}}
      .mc-switch button:hover:not(:disabled){background:${t.colorPrimaryBg};border-color:${t.colorPrimaryHover};color:${t.colorPrimaryText}}
      .mc-switch button[aria-pressed=true]{background:${t.colorPrimary};border-color:${t.colorPrimary};color:${t.colorTextLightSolid};font-weight:700;box-shadow:${t.boxShadowSecondary}}
      .mc-switch button:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
      .mc-switch button:disabled{cursor:not-allowed;opacity:.5}
      .mc-switch.is-large button{padding:7px 18px;font-size:${t.fontSize}px}
      .mc-ticks{display:inline-flex;gap:6px}
      .mc-tick{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:96px;padding:5px 10px;border-radius:10px;
        border:1px solid ${t.colorBorder};background:${t.colorBgContainer};color:${t.colorTextSecondary};font:inherit;font-weight:600;font-size:${t.fontSizeSM}px;cursor:pointer;
        transition:all ${t.motionDurationMid}}
      .mc-tick b{font-size:15px;line-height:1}
      .mc-tick:hover:not(:disabled){border-color:var(--mc-tone);color:var(--mc-tone)}
      .mc-tick[aria-pressed=true]{background:var(--mc-tone);border-color:var(--mc-tone);color:${t.colorTextLightSolid};box-shadow:${t.boxShadowSecondary}}
      .mc-tick:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
      .mc-tick:disabled{cursor:not-allowed;opacity:.6}
      .mc-kpis{display:grid;gap:20px;grid-template-columns:repeat(4,minmax(0,1fr))}
      .mc-kpi{position:relative;overflow:hidden;padding:18px;display:grid;gap:6px}
      .mc-kpi::before{content:"";position:absolute;inset:0 0 auto 0;height:3px;background:var(--mc-tone)}
      .mc-kpi strong{font-size:28px;line-height:1.1;font-weight:700;letter-spacing:-.02em}
      .mc-kpi-icon{display:inline-grid;place-items:center;width:36px;height:36px;border-radius:12px;font-size:17px;color:var(--mc-tone);
        background:color-mix(in srgb,var(--mc-tone) 14%,transparent);border:1px solid color-mix(in srgb,var(--mc-tone) 30%,transparent)}
      .mc-sheet-head{display:flex;align-items:center;gap:12px;padding:14px 20px;color:${t.colorTextLightSolid};
        background:linear-gradient(110deg,${t.colorPrimaryActive},${t.colorPrimary});border-radius:16px 16px 0 0}
      .mc-sheet-head h2{color:inherit}
      .mc-sheet-head small{color:inherit;opacity:.85}
      .mc-no{border:1px solid currentColor;border-radius:${t.borderRadius}px;font-weight:700;padding:3px 8px;letter-spacing:.05em}
      .mc-table .ant-table-thead>tr>th{text-transform:uppercase;font-size:${t.fontSizeSM}px;font-weight:600;color:${t.colorTextSecondary}}
      .mc-table .ant-table-tbody>tr.is-fail>td{background:${t.colorErrorBg}}
      .mc-table .ant-table-tbody>tr.is-attention>td{background:${t.colorWarningBg}}
      .mc-total td{font-weight:700;background:${t.colorFillAlter}}
      .mc-machine-list{display:grid;gap:6px;max-height:calc(100vh - 360px);min-height:240px;overflow-y:auto;padding:4px}
      .mc-machine{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:10px 12px;border-radius:10px;
        border:1px solid transparent;background:none;color:${t.colorText};font:inherit;text-align:left;cursor:pointer}
      .mc-machine:hover{background:${t.colorFillAlter}}
      .mc-machine[aria-pressed=true]{background:${t.colorPrimaryBg};border-color:${t.colorPrimaryBorder}}
      .mc-machine:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
      .mc-count{min-width:28px;text-align:center;padding:1px 8px;border-radius:12px;font-size:${t.fontSizeSM}px;font-weight:700;background:${t.colorFillSecondary}}
      .mc-loading{display:flex;align-items:center;justify-content:center;gap:12px;min-height:180px;width:100%;color:${t.colorTextSecondary};font-size:${t.fontSize}px}
      .mc-callout{display:grid;justify-items:center;gap:12px;padding:36px 24px;text-align:center;border-radius:14px;
        border:1px dashed ${t.colorBorder};background:${t.colorFillAlter}}
      .mc-callout-icon{display:inline-grid;place-items:center;width:48px;height:48px;border-radius:14px;font-size:22px;color:${t.colorPrimary};
        background:${t.colorPrimaryBg};border:1px solid ${t.colorPrimaryBorder}}
      .mc-callout h3{margin:0;font-size:${t.fontSizeLG}px;font-weight:700;color:${t.colorText}}
      .mc-callout p{margin:0;max-width:460px;color:${t.colorTextSecondary}}
      .mc-setup{display:grid;gap:24px;grid-template-columns:minmax(260px,320px) minmax(0,1fr)}
      @media(max-width:1200px){.mc-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media(max-width:960px){.mc-setup{grid-template-columns:minmax(0,1fr)}.mc-machine-list{max-height:280px}}
      @media(max-width:600px){.mc-kpis{grid-template-columns:minmax(0,1fr)}.mc-tick{min-width:0}.mc-tick span{display:none}}
    `}</style>
  );
}

/** Centered, inline loading row: never overlays or blocks the rest of the page. */
export function InlineLoading({ text }: { text: string }) {
  return <div className="mc-loading" role="status" aria-live="polite"><Spin /><span>{text}</span></div>;
}

/** Empty-state panel with an icon, a message and an action. */
export function Callout({ icon, title, text, action }: { icon: React.ReactNode; title: React.ReactNode; text: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mc-callout">
      <span className="mc-callout-icon" aria-hidden>{icon}</span>
      <h3>{title}</h3>
      <p>{text}</p>
      {action}
    </div>
  );
}

/** Segmented pill switch in the shared ERP style. */
export function PillSwitch<T extends string>({ value, options, onChange, label, large, disabled }: {
  value: T; options: Array<{ value: T; label: React.ReactNode; disabled?: boolean }>; onChange: (v: T) => void;
  label: string; large?: boolean; disabled?: boolean;
}) {
  return (
    <div className={`mc-switch${large ? ' is-large' : ''}`} role="group" aria-label={label}>
      {options.map(o => (
        <button key={o.value} type="button" aria-pressed={value === o.value} disabled={disabled || o.disabled} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function useStatusTones() {
  const { token: t } = theme.useToken();
  return {
    OK: t.colorSuccess, ATTENTION: t.colorWarning, FAIL: t.colorError,
    PASS: t.colorSuccess,
  } as Record<ItemStatus | OverallStatus, string>;
}

const TICKS: Array<{ value: ItemStatus; glyph: string; label: string }> = [
  { value: 'OK', glyph: '✓', label: 'OK' },
  { value: 'ATTENTION', glyph: '!', label: 'Attention' },
  { value: 'FAIL', glyph: '✕', label: 'Fail' },
];

/** OK (✓) / Attention (!) / Fail (✕) tick buttons for one checkpoint. */
export function StatusTicks({ value, onChange, disabled, name }: {
  value?: ItemStatus; onChange: (v: ItemStatus) => void; disabled?: boolean; name: string;
}) {
  const tones = useStatusTones();
  return (
    <div className="mc-ticks" role="group" aria-label={`Result for ${name}`}>
      {TICKS.map(o => (
        <button key={o.value} type="button" className="mc-tick" aria-pressed={value === o.value} disabled={disabled}
          style={{ '--mc-tone': tones[o.value] } as React.CSSProperties} onClick={() => onChange(o.value)}>
          <b aria-hidden>{o.glyph}</b><span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

export function OverallTag({ status }: { status: OverallStatus }) {
  const color = status === 'PASS' ? 'success' : status === 'ATTENTION' ? 'warning' : 'error';
  return <Tag color={color} style={{ margin: 0, fontWeight: 600 }}>{OVERALL_LABEL[status]}</Tag>;
}

export function ItemGlyph({ status }: { status: ItemStatus }) {
  const tones = useStatusTones();
  const glyph = status === 'OK' ? '✓' : status === 'FAIL' ? '✕' : '!';
  return (
    <Tooltip title={status === 'OK' ? 'OK' : status === 'FAIL' ? 'Fail' : 'Attention'}>
      <span style={{ display: 'inline-grid', placeItems: 'center', width: 22, height: 22, borderRadius: 6, fontWeight: 700, color: tones[status],
        background: `color-mix(in srgb, ${tones[status]} 14%, transparent)`, border: `1px solid color-mix(in srgb, ${tones[status]} 32%, transparent)` }}>
        {glyph}
      </span>
    </Tooltip>
  );
}

export function Kpi({ icon, label, value, note, tone }: { icon: React.ReactNode; label: string; value: React.ReactNode; note: React.ReactNode; tone: string }) {
  return (
    <article className="mc-surface mc-kpi" style={{ '--mc-tone': tone } as React.CSSProperties}>
      <div className="mc-between" style={{ flexWrap: 'nowrap' }}>
        <span className="mc-label">{label}</span>
        <span className="mc-kpi-icon" aria-hidden>{icon}</span>
      </div>
      <strong>{value}</strong>
      <small>{note}</small>
    </article>
  );
}

export function SheetTitle({ eyebrow, title, icon }: { eyebrow: string; title: React.ReactNode; icon: React.ReactNode }) {
  const { token: t } = theme.useToken();
  return (
    <div style={{ lineHeight: 1.3, minWidth: 0 }}>
      <div style={{ fontSize: t.fontSizeSM, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.colorTextSecondary }}>{eyebrow}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: t.fontSizeLG, fontWeight: 700, color: t.colorText }}>
        <span style={{ color: t.colorPrimary }}>{icon}</span>{title}
      </div>
    </div>
  );
}
