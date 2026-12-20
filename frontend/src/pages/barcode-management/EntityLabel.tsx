import React, { useEffect, useRef, useState } from 'react';
import { Button, Modal, Segmented, Space, theme, message } from 'antd';
import { DownloadOutlined, PrinterOutlined } from '@ant-design/icons';
import { QRCodeCanvas } from '@rc-component/qrcode';
import JsBarcode from 'jsbarcode';
import { buildEntityQrUrl } from '../../utils/barcodeUrl';
import { getCompanyName } from '../../utils/companyProfile';

const paper = theme.getDesignToken();

export function EntityQr({ entityType, code, size }: { entityType: string; code: string; size: number }) {
  return <QRCodeCanvas value={buildEntityQrUrl(entityType, code)} level="M" marginSize={4}
    size={size < 100 ? 180 : 560} fgColor={paper.colorTextBase} bgColor={paper.colorBgBase}
    style={{ width: size, height: size, display: 'block' }} />;
}

type Props = {
  open: boolean; onClose: () => void; itemCode: string; itemName: string; sku?: string;
  barcode?: string | null; entityType: string;
};

export default function EntityLabel({ open, onClose, itemCode, itemName, sku, barcode, entityType }: Props) {
  const { token } = theme.useToken();
  const qr = useRef<HTMLDivElement>(null);
  const linear = useRef<HTMLCanvasElement>(null);
  const [format, setFormat] = useState('Both');
  const [invalid, setInvalid] = useState(false);
  const value = barcode || itemCode;

  useEffect(() => {
    if (!open) { setFormat('Both'); return; }
    if (!linear.current) return;
    try {
      JsBarcode(linear.current, value, { format: 'CODE128', height: 72, width: 2,
        background: paper.colorBgBase, lineColor: paper.colorTextBase });
      setInvalid(false);
    } catch {
      setInvalid(true);
      setFormat('QR Code');
    }
  }, [open, value]);

  const download = () => {
    const canvas = qr.current?.querySelector('canvas');
    if (!canvas) return;
    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = itemCode + '-QR.png';
    link.click();
  };

  const print = () => {
    const popup = window.open('', '_blank', 'width=520,height=560');
    if (!popup) return message.warning('Allow pop-ups to print this label.');
    const doc = popup.document;
    doc.title = 'Label – ' + itemCode;
    doc.body.style.cssText = 'text-align:center;font:12pt sans-serif;overflow-wrap:anywhere';
    const heading = doc.createElement('strong');
    heading.textContent = getCompanyName();
    doc.body.append(heading);
    for (const text of [itemName, itemCode, sku, value !== itemCode ? value : null]) {
      if (!text) continue;
      const field = doc.createElement('div');
      field.textContent = text;
      doc.body.append(field);
    }
    const add = (source: HTMLCanvasElement | null | undefined, width: string) => {
      if (!source) return;
      const copy = doc.createElement('canvas');
      copy.width = source.width;
      copy.height = source.height;
      copy.getContext('2d')?.drawImage(source, 0, 0);
      copy.style.cssText = 'display:block;margin:2mm auto;max-width:100%;width:' + width;
      doc.body.append(copy);
    };
    if (format !== 'Code 128') add(qr.current?.querySelector('canvas'), '36mm');
    if (format !== 'QR Code') add(linear.current, '65mm');
    popup.onafterprint = () => popup.close();
    popup.print();
  };

  return <Modal open={open} onCancel={onClose} title="Print Barcode & QR Code Label" forceRender
    wrapClassName="erp-barcode-modal-wrap" zIndex={68000}
    footer={<Space wrap><Button onClick={download} icon={<DownloadOutlined />}>Download QR PNG</Button>
      <Button type="primary" onClick={print} icon={<PrinterOutlined />}>Print Label</Button></Space>}>
    <Segmented block options={['Both', 'QR Code', 'Code 128']} value={format} disabled={invalid}
      onChange={v => setFormat(String(v))} />
    <div style={{ display: 'grid', justifyItems: 'center', gap: 12, marginBlock: 20, color: token.colorText }}>
      <strong>{itemName}</strong>
      <span>{[itemCode, sku].filter(Boolean).join(' · ')}</span>
      <div ref={qr} hidden={format === 'Code 128'}><EntityQr entityType={entityType} code={value} size={200} /></div>
      <canvas ref={linear} hidden={format === 'QR Code' || invalid} style={{ maxWidth: '100%' }} />
      {invalid && <span>This value supports QR printing only.</span>}
    </div>
  </Modal>;
}
