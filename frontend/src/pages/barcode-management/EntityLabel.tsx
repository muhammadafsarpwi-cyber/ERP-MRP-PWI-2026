import React, { useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Segmented, Space, theme, message } from 'antd';
import { DownloadOutlined, PrinterOutlined } from '@ant-design/icons';
import { QRCodeCanvas, QRCodeSVG } from '@rc-component/qrcode';
import JsBarcode from 'jsbarcode';
import { buildEntityQrUrl } from '../../utils/barcodeUrl';
import { BarcodeEntityType, ENTITY_TYPE_LABELS } from './types';

// Keep printed modules dark on light stock in every application theme.
const paper = theme.getDesignToken();
const ink = { fgColor: paper.colorTextBase, bgColor: paper.colorBgBase, marginSize: 4, level: 'M' } as const;

export function EntityQr({ entityType, code, size }: { entityType: string; code: string; size: number }) {
  const value = buildEntityQrUrl(entityType, code);
  const style = { width: size, height: size, display: 'block' };
  return size < 100 ? <QRCodeSVG {...ink} value={value} size={size} style={style} />
    : <QRCodeCanvas {...ink} value={value} size={560} style={style} />;
}

export const LinearBarcode = React.memo(function LinearBarcode({ value }: { value: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    svg.replaceChildren();
    try {
      JsBarcode(svg, value, { format: 'CODE128', width: 2, height: 76, displayValue: false,
        margin: 4, marginLeft: 20, marginRight: 20, lineColor: paper.colorTextBase, background: paper.colorBgBase });
      svg.setAttribute('preserveAspectRatio', 'none');
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [value]);
  return <>
    <svg ref={ref} role="img" aria-label={'Code 128 ' + value}
      style={{ display: failed ? 'none' : 'block', width: '100%', height: '100%' }} />
    {failed && <span data-linear-error>Code 128 unavailable</span>}
  </>;
});

export interface LabelData {
  itemCode: string;
  itemName: string;
  sku?: string;
  barcode?: string | null;
  entityType: string;
}
type Dialog = { open: boolean; onClose: () => void };
type Format = 'Both' | 'QR Code' | 'Code 128';

// The same label markup and proportions are used in the dialog and print document.
const labelCss = `
  .pwi-sticker { container-type:inline-size; width:100%; aspect-ratio:5/3; box-sizing:border-box;
    color:${paper.colorTextBase}; background:${paper.colorBgBase}; font-family:Arial,sans-serif;
    font-variant-numeric:tabular-nums; line-height:1.12; break-inside:avoid; print-color-adjust:exact; }
  .pwi-sticker .face { box-sizing:border-box; height:100%; display:grid; padding:2.4cqw 3cqw;
    grid-template-rows:6cqw 10cqw minmax(0,1fr) 5cqw; border:1px solid ${paper.colorBorder}; }
  .pwi-sticker .brand { display:flex; justify-content:space-between; align-items:center;
    font-size:3.7cqw; letter-spacing:.08em; font-weight:800; border-bottom:.3cqw solid; }
  .pwi-sticker .badge { border:1px solid; border-radius:1cqw; padding:.25cqw 1.2cqw;
    font-size:2.7cqw; letter-spacing:.03em; text-transform:uppercase; }
  .pwi-sticker .identity { display:flex; align-items:center; line-height:1.04; font-weight:700;
    overflow-wrap:anywhere; overflow:hidden; }
  .pwi-sticker .symbols { display:flex; align-items:center; justify-content:center; gap:2cqw; min-height:0; }
  .pwi-sticker .symbols > svg { height:32cqw; width:32cqw; flex:none; }
  .pwi-sticker .linear { flex:1; min-width:0; text-align:center; overflow-wrap:anywhere; }
  .pwi-sticker .bars { height:16cqw; margin:1.2cqw 0; }
  .pwi-sticker .caption { border-top:1px solid ${paper.colorBorder}; text-align:center;
    font-size:3cqw; line-height:5cqw; }
`;

function Sticker({ label, format }: { label: LabelData; format: Format }) {
  const { itemName, itemCode, barcode, entityType, sku } = label;
  const value = barcode || itemCode;
  const name = [itemName, sku, format === 'QR Code' && itemCode].filter(Boolean).join(' · ');
  const nameSize = name.length > 120 ? 2.15 : name.length > 62 ? 2.9 : name.length > 40 ? 3.6 : 4.2;
  return <div className="pwi-sticker">
    <div className="face">
      <div className="brand">PWI ERP
        <span className="badge">{ENTITY_TYPE_LABELS[entityType as BarcodeEntityType] || entityType}</span>
      </div>
      <div className="identity" style={{ fontSize: nameSize + 'cqw' }}>{name}</div>
      <div className="symbols">
        {format !== 'Code 128' && <QRCodeSVG {...ink} value={buildEntityQrUrl(entityType, value)} />}
        {format !== 'QR Code' && <div className="linear">
          <strong style={{ fontSize: itemCode.length > 40 ? '2.2cqw' : itemCode.length > 20 ? '3cqw' : '4cqw' }}>{itemCode}</strong>
          <div className="bars"><LinearBarcode value={value} /></div>
          <span style={{ fontSize: value.length > 32 ? '2cqw' : '2.9cqw', letterSpacing: '.04em' }}>{value === itemCode ? 'CODE 128' : value}</span>
        </div>}
      </div>
      <div className="caption">{format === 'Code 128' ? 'Scan with barcode scanner' : 'Scan with phone camera or barcode scanner'}</div>
    </div>
  </div>;
}

export function LabelSheet({ labels, open, onClose }: Dialog & { labels: LabelData[] }) {
  const { token } = theme.useToken();
  const [stock, setStock] = useState('Thermal');
  const [format, setFormat] = useState<Format>('Both');
  const preview = useRef<HTMLDivElement>(null);
  const qr = useRef<HTMLDivElement>(null);
  const first = labels[0];
  if (!first || !open) return null;
  const thermal = stock === 'Thermal';
  const perPage = thermal ? 1 : 8;

  const download = () => {
    const canvas = qr.current?.querySelector('canvas');
    if (!canvas) return;
    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = first.itemCode + '-QR.png';
    link.click();
  };

  const print = () => {
    const stickers = preview.current?.querySelectorAll('.pwi-sticker');
    if (!stickers || stickers.length !== labels.length) return;
    if (preview.current?.querySelector('[data-linear-error]')) {
      message.warning('A selected value cannot be encoded in Code 128. Choose QR Code or change the selection.');
      return;
    }
    const clipped = Array.from(stickers).some(sticker =>
      Array.from(sticker.querySelectorAll<HTMLElement>('.identity, .symbols')).some(part =>
        part.scrollHeight > part.clientHeight + 1 || part.scrollWidth > part.clientWidth + 1));
    if (clipped) {
      message.warning('A selected label is too long for this format. Check its preview and choose a different format.');
      return;
    }
    const popup = window.open('', '_blank', 'width=900,height=800');
    if (!popup) return message.warning('Allow pop-ups to print labels.');
    const doc = popup.document;
    doc.title = 'PWI ERP Labels';
    const style = doc.createElement('style');
    style.textContent = labelCss + `
      @page { size:${thermal ? '100mm 60mm' : 'A4 portrait'}; margin:0; }
      body { margin:0; }
      .sheet { display:grid; box-sizing:border-box; break-after:page; align-content:start;
        ${thermal ? 'width:100mm;grid-template-columns:100mm;' :
          'width:210mm;padding:12mm 10mm;grid-template-columns:repeat(2,93mm);gap:6mm 4mm;'} }
      .sheet:last-child { break-after:auto; }
    `;
    doc.head.append(style);
    for (let start = 0; start < stickers.length; start += perPage) {
      const sheet = doc.createElement('div');
      sheet.className = 'sheet';
      for (let i = start; i < Math.min(stickers.length, start + perPage); i++) {
        sheet.append(stickers[i].cloneNode(true));
      }
      doc.body.append(sheet);
    }
    popup.onafterprint = () => popup.close();
    popup.focus();
    popup.print();
  };

  return <Modal open onCancel={onClose} title={labels.length === 1 ? 'Print Label' : 'Batch Print Labels'}
    width={620} wrapClassName="erp-barcode-modal-wrap" zIndex={68000}
    footer={<Space wrap>
      {labels.length === 1 && <Button onClick={download} icon={<DownloadOutlined />}>Download QR PNG</Button>}
      <Button type="primary" onClick={print} icon={<PrinterOutlined />}>
        {labels.length === 1 ? 'Print Label' : 'Print ' + labels.length + ' Labels'}
      </Button>
    </Space>}>
    <style>{labelCss}</style>
    <Space wrap size={12}>
      <Segmented options={['Thermal', 'A4']} value={stock} onChange={v => setStock(String(v))} />
      <Segmented options={['Both', 'QR Code', 'Code 128']} value={format} onChange={v => setFormat(v as Format)} />
    </Space>
    <p style={{ color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
      {thermal ? '100 × 60 mm · One label per page' : 'A4 · 2 columns × 4 rows · 93 × 55.8 mm'} · Print at 100% scale
    </p>
    {format !== 'QR Code' && labels.some(l => (l.barcode || l.itemCode).length > 24) &&
      <Alert showIcon type="warning" message="Long barcodes may require a higher resolution printer. Check a sample before batch printing." />}
    <div ref={preview} style={{ background: token.colorFillAlter, padding: 12, overflowY: 'auto',
      maxHeight: '49vh', display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: 20 }}>
      {labels.map((label, i) => <Sticker key={i} label={label} format={format} />)}
    </div>
    {labels.length === 1 && <div ref={qr} hidden>
      <EntityQr entityType={first.entityType} code={first.barcode || first.itemCode} size={200} />
    </div>}
  </Modal>;
}

export default function EntityLabel({ open, onClose, ...label }: LabelData & Dialog) {
  return open ? <LabelSheet open onClose={onClose} labels={[label]} /> : null;
}
