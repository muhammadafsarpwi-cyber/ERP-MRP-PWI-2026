import React from 'react';
import { Button, Space, theme } from 'antd';
import { BarcodeOutlined, CloseOutlined, EditOutlined } from '@ant-design/icons';

const tabs = {
  items: 'Production Items',
  downtime: 'Shift Duty',
  material: 'Material Flow',
  ledger: 'Stock Ledger Movements',
  route: 'Machine Route',
  coils: 'Coil QR',
  audit: 'Order Linkages',
};
type Panel = keyof typeof tabs;
type Fields = [string, React.ReactNode][];
type Metric = { label: string; value: string; detail: string; color?: string };

export function DetailRows({ fields }: { fields: Fields }) {
  return <dl className="pe-fields">
    {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}
  </dl>;
}

interface Props {
  date: string;
  posted: boolean;
  close: () => void;
  edit: () => void;
  deleteAction: React.ReactNode;
  metrics: Metric[];
  station: Fields;
  active: Panel;
  select: (tab: Panel) => void;
  panels: Record<Panel, React.ReactNode>;
}

export default function EntryDetailWorkspace({
  date, posted, close, edit, deleteAction, metrics, station, active, select, panels,
}: Props) {
  const { token: t } = theme.useToken();
  const workspace = React.useRef<HTMLElement>(null);
  const header = React.useRef<HTMLElement>(null);
  const showCoils = () => {
    select('coils');
    const panel = workspace.current;
    if (panel) {
      const bar = header.current;
      const inset = bar && getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
      panel.style.scrollMarginTop = (inset + 20) + 'px';
      panel.scrollIntoView({ block: 'start' });
    }
  };
  return <div className="pe-view">
    <style>{`
      .pe-view{container-type:inline-size;color:${t.colorText};font-variant-numeric:tabular-nums}
      .pe-view .pe-header{position:sticky;top:0;z-index:5;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;background:${t.colorBgContainer};border-bottom:1px solid ${t.colorBorderSecondary};padding:16px 24px}
      .pe-view h2,.pe-view h3{margin:0;color:${t.colorText};line-height:1.35;font-weight:700}
      .pe-view h2{font-size:${t.fontSizeHeading4}px;letter-spacing:-.02em}
      .pe-view h3{font-size:${t.fontSizeLG}px}
      .pe-view .pe-body,.pe-view .pe-metrics,.pe-view .pe-columns,.pe-view .pe-panel{display:grid;gap:20px;min-width:0;grid-template-columns:minmax(0,1fr)}
      .pe-view .pe-body{padding:24px}
      .pe-view .pe-metrics{grid-template-columns:repeat(5,minmax(0,1fr))}
      .pe-view .pe-columns{grid-template-columns:minmax(285px, .8fr) minmax(0,2.2fr);align-items:start}
      .pe-view .pe-card{min-width:0;padding:20px;background:${t.colorBgContainer};border:1px solid ${t.colorBorderSecondary};border-radius:${t.borderRadiusLG}px;box-shadow:${t.boxShadowTertiary}}
      .pe-view .pe-metric{display:flex;flex-direction:column;gap:6px;overflow-wrap:anywhere}
      .pe-view .pe-metric span,.pe-view dt{font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary};font-weight:600}
      .pe-view .pe-metric span{text-transform:uppercase;letter-spacing:.05em}
      .pe-view .pe-metric strong{margin-top:auto;font-size:clamp(20px,2cqw,28px);line-height:1.2;font-weight:700}
      .pe-view small{font-size:${t.fontSizeSM}px;color:${t.colorTextSecondary}}
      .pe-view .pe-fields{margin:0}
      .pe-view h3+.pe-fields{margin-top:12px}
      .pe-view .pe-fields>div{display:grid;grid-template-columns:minmax(90px,30%) minmax(0,1fr);align-items:baseline;gap:16px;padding:12px 0}
      .pe-view .pe-fields>div+div{border-top:1px solid ${t.colorBorderSecondary}}
      .pe-view dd{margin:0;font-weight:600;overflow-wrap:anywhere;white-space:pre-wrap}
      .pe-view .pe-tabs{display:flex;flex-wrap:wrap;gap:6px;padding-bottom:16px;margin-bottom:16px;border-bottom:1px solid ${t.colorBorderSecondary}}
      .pe-view .pe-tabs button{font:inherit;font-weight:600;font-size:13px;padding:7px 12px;cursor:pointer;border:1px solid ${t.colorBorderSecondary};border-radius:24px;background:${t.colorFillAlter};color:${t.colorTextSecondary}}
      .pe-view .pe-tabs button:hover{border-color:${t.colorPrimaryHover};color:${t.colorPrimaryText}}
      .pe-view .pe-tabs button[aria-pressed=true]{background:${t.colorPrimary};color:${t.colorTextLightSolid};border-color:${t.colorPrimary}}
      .pe-view .pe-tabs button:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
      .pe-view .pe-panel{overflow-wrap:anywhere}
      .pe-view .pe-panel>*{min-width:0}
      .pe-view .pe-panel .ant-table{font-variant-numeric:tabular-nums}
      .pe-view .pe-panel .ant-table-thead>tr>th{color:${t.colorTextSecondary};font-size:${t.fontSizeSM}px;font-weight:600;background:${t.colorFillAlter}}
      @container(max-width:1040px){.pe-view .pe-metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.pe-view .pe-columns{grid-template-columns:minmax(0,1fr)}}
      @container(max-width:640px){.pe-view .pe-header{position:static;padding:16px}.pe-view h2{font-size:${t.fontSizeLG}px}.pe-view .pe-body,.pe-view .pe-card{padding:14px}.pe-view .pe-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.pe-view .pe-metric:last-child{grid-column:1/-1}}
    `}</style>
    <header ref={header} className="pe-header">
      <Space wrap size={12}>
        <Button icon={<CloseOutlined />} onClick={close}>Close</Button>
        <h2>Production Entry — {date}</h2>
        <span style={{ display: 'inline-block', fontSize: t.fontSizeSM, fontWeight: 700, padding: '3px 10px',
          borderRadius: 20, color: posted ? t.colorSuccessText : t.colorWarningText,
          background: posted ? t.colorSuccessBg : t.colorWarningBg }}>{posted ? 'POSTED' : 'DRAFT'}</span>
      </Space>
      <Space wrap>
        <Button icon={<BarcodeOutlined />} onClick={showCoils}>Coil QR</Button>
        <Button type="primary" icon={<EditOutlined />} onClick={edit}>Edit Entry</Button>
        {deleteAction}
      </Space>
    </header>
    <div className="pe-body">
      <section className="pe-metrics" aria-label="Production performance">
        {metrics.map(m => <div key={m.label} className="pe-card pe-metric">
          <span>{m.label}</span><strong style={{ color: m.color }}>{m.value}</strong><small>{m.detail}</small>
        </div>)}
      </section>
      <div className="pe-columns">
        <aside className="pe-card"><h3>Station &amp; Shift Summary</h3><DetailRows fields={station} /></aside>
        <section className="pe-card" ref={workspace}>
          <div className="pe-tabs" role="group" aria-label="Production entry sections">
            {(Object.keys(tabs) as Panel[]).map(key => <button key={key} type="button"
              aria-pressed={key === active} onClick={() => select(key)}>{tabs[key]}</button>)}
          </div>
          <div className="pe-panel" aria-label={tabs[active]} role="region">{panels[active]}</div>
        </section>
      </div>
    </div>
  </div>;
}
