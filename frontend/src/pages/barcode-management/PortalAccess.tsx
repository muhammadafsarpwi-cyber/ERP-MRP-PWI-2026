import React, { useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Popconfirm, Space, Typography, message, theme } from 'antd';
import { CopyOutlined, DownloadOutlined, PrinterOutlined } from '@ant-design/icons';
import { apiService } from '../../services/api';
import { buildEntityQrUrl } from '../../utils/barcodeUrl';
import { EntityQr } from './EntityLabel';
import type { BarcodeRecord } from './types';

type Credentials = { email: string; temporaryPassword: string; name: string; code: string };
const paper = theme.getDesignToken();

export default function PortalAccess({ party, close }: { party: BarcodeRecord; close: () => void }) {
  const { token } = theme.useToken();
  const [access, setAccess] = useState<Credentials>();
  const [pending, setPending] = useState(false);
  const qr = useRef<HTMLDivElement>(null);
  const code = access?.code || party.entityCode || party.barcodeValue;
  const name = access?.name || party.entityLabel || code;
  const title = party.entityType === 'CUSTOMER' ? 'Customer Ledger' : 'Supplier Ledger';
  const url = buildEntityQrUrl(party.entityType, code);

  const provision = async () => {
    setPending(true);
    try {
      const result = await apiService.post<Credentials>('/portal/provision-party-user',
        { type: party.entityType, id: party.entityId });
      setAccess(result);
    } catch {
      message.error('Could not provision this account. Check administrator access and party status.');
    } finally { setPending(false); }
  };

  const copy = async () => {
    if (!access) return;
    try {
      await navigator.clipboard.writeText([name, url, 'Login: ' + access.email,
        'Temporary password: ' + access.temporaryPassword, 'Sign in within 24 hours and choose your own password.'].join('\n'));
      message.success('Access details copied. Share only with the verified recipient.');
    } catch { message.warning('Clipboard unavailable. Copy the access details manually.'); }
  };

  // Draw only the public face of the card. Credentials never enter the PNG or print window.
  const card = (print: boolean) => {
    const image = qr.current?.querySelector('canvas');
    if (!image) return;
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = paper.colorBgBase;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = 'center';
    ctx.fillStyle = token.colorPrimary;
    ctx.fillRect(0, 0, canvas.width, 14);
    ctx.fillStyle = paper.colorTextBase;
    ctx.font = '600 28px sans-serif';
    ctx.fillText('Pakistan Wire Industries  /  ' + title, 500, 75);
    ctx.font = '700 40px sans-serif';
    ctx.fillText(name, 500, 139, 940);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 280, 156, 440, 440);
    ctx.font = '600 30px sans-serif';
    ctx.fillText(code, 500, 625, 940);
    ctx.font = '26px sans-serif';
    ctx.fillText('Scan and sign in to view your statement.', 500, 678);
    if (print) {
      const popup = window.open('', '_blank', 'width=640,height=540');
      if (!popup) return message.warning('Allow pop-ups to print your QR card.');
      popup.document.title = title;
      canvas.style.cssText = 'width:140mm;max-width:100%;display:block;margin:auto';
      popup.document.body.append(canvas);
      popup.onafterprint = () => popup.close();
      popup.print();
    } else {
      const link = document.createElement('a');
      link.download = code + '-ledger.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
    }
  };

  return <Modal open title="Portal Access & QR" onCancel={close} closable={!pending} maskClosable={false}
    keyboard={!pending} footer={null} width={540} wrapClassName="erp-barcode-modal-wrap">
    <div style={{ display: 'grid', gap: 20, gridTemplateColumns: 'minmax(0,1fr)' }}>
      <div style={{ textAlign: 'center', padding: 20, background: token.colorFillAlter, borderRadius: 16,
        border: '1px solid ' + token.colorBorderSecondary }}>
        <Typography.Text type="secondary">{title} · {code}</Typography.Text>
        <Typography.Title level={4} style={{ margin: '4px 0' }}>{name}</Typography.Title>
        <div ref={qr} style={{ display: 'flex', justifyContent: 'center', marginBlock: 12 }}>
          <EntityQr entityType={party.entityType} code={code} size={180} />
        </div>
        <Space wrap>
          <Button icon={<PrinterOutlined />} onClick={() => card(true)}>Print QR Card</Button>
          <Button icon={<DownloadOutlined />} onClick={() => card(false)}>Download PNG</Button>
        </Space>
        <div style={{ marginTop: 12 }}><Typography.Text copyable={{ text: url }}>Copy Portal Link</Typography.Text></div>
      </div>
      {access ? <>
        <Alert type="warning" showIcon message="Temporary password expires in 24 hours"
          description="Copy it before closing. Existing passwords cannot be retrieved." />
        <label>Login<Input readOnly value={access.email} /></label>
        <label>Temporary password<Input.Password readOnly value={access.temporaryPassword} autoComplete="off" /></label>
        <Button type="primary" icon={<CopyOutlined />} onClick={copy}>Copy Party Portal Access</Button>
      </> : <Popconfirm title="Create or reset access?" description="This replaces any current password and signs out the party."
        okText="Create or Reset" onConfirm={provision}>
        <Button type="primary" loading={pending}>Create or Reset Portal Access</Button>
      </Popconfirm>}
    </div>
  </Modal>;
}
