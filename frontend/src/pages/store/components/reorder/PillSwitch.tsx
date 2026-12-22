import React from 'react';
import { theme } from 'antd';

/** Segmented pills matching the Store Issues register. */
export default function PillSwitch<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  const { token } = theme.useToken();
  return <>
    <style>{`
      .store-pill-track { display: inline-flex; flex-wrap: wrap; gap: ${token.marginXXS}px; padding: ${token.paddingXXS}px;
        border: 1px solid ${token.colorBorder}; background: ${token.colorFillAlter}; border-radius: 22px; }
      .store-pill-track > button { padding: 6px ${token.paddingSM}px; min-height: 34px; border: 1px solid ${token.colorBorder};
        border-radius: 999px; background: ${token.colorBgContainer}; color: ${token.colorText}; font: inherit;
        font-size: ${token.fontSizeSM}px; font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer;
        transition: background ${token.motionDurationFast}, border-color ${token.motionDurationFast}; }
      .store-pill-track > button[aria-pressed="true"] { background: ${token.colorPrimary}; border-color: ${token.colorPrimary};
        color: ${token.colorTextLightSolid}; font-weight: 700; box-shadow: ${token.boxShadowSecondary}; }
      .store-pill-track > button[aria-pressed="false"]:hover { background: ${token.colorPrimaryBg};
        border-color: ${token.colorPrimaryHover}; color: ${token.colorPrimaryText}; }
      .store-pill-track > button:focus-visible { outline: 2px solid ${token.colorPrimary}; outline-offset: 2px; }
    `}</style>
    <div className="store-pill-track" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  </>;
}
