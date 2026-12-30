import React, { useMemo, useState } from 'react';
import { App, Button, Modal, Space, Tooltip, Typography, theme } from 'antd';
import { CopyOutlined, WhatsAppOutlined } from '@ant-design/icons';
import { buildWhatsAppShareUrl, FGR_REPORT_FORMATS, type FgrReportFormat } from '../../utils/whatsappTemplateRenderer';
import { buildFgrAvailableDispatchWhatsApp } from './fgrAvailableWhatsApp';
import { filterFgrRows, type FgrRow } from './fulfillmentView.util';

interface Props {
  rows: FgrRow[];
  search: string;
  warehouse: string;
}

export default function FgrWhatsAppShare({ rows, search, warehouse }: Props) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [format, setFormat] = useState<FgrReportFormat | null>(null);
  const filtered = useMemo(() => filterFgrRows(rows, search), [rows, search]);
  const text = useMemo(() => format
    ? buildFgrAvailableDispatchWhatsApp({ rows: filtered, warehouse, format })
    : '', [filtered, warehouse, format]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      message.success('Message copied');
    } catch {
      message.warning('Clipboard access is blocked. Select and copy the preview text manually.');
    }
  };

  return (
    <>
      <Tooltip title="Choose a format and preview the FGR Available report">
        <Button icon={<WhatsAppOutlined />} disabled={!filtered.length}
          onClick={() => setFormat('customer')}
          style={{ color: token.colorSuccessText, borderColor: token.colorSuccessBorder }}>
          WhatsApp
        </Button>
      </Tooltip>
      <Modal title="FGR Available — Ready for Dispatch" width={760} open={format !== null}
        onCancel={() => setFormat(null)}
        footer={
          <Space wrap>
            <Button icon={<CopyOutlined />} disabled={!filtered.length} onClick={copy}>Copy Message</Button>
            <Button type="primary" icon={<WhatsAppOutlined />} disabled={!filtered.length}
              onClick={() => window.open(buildWhatsAppShareUrl(text), '_blank', 'noopener,noreferrer')}>
              Send via WhatsApp
            </Button>
          </Space>
        }>
        <Typography.Text strong>Message format</Typography.Text>
        <div role="group" aria-label="Message format" style={{
          display: 'flex', flexWrap: 'wrap', gap: token.marginXS, padding: token.paddingXS,
          background: token.colorFillAlter, border: `1px solid ${token.colorBorder}`,
          borderRadius: token.borderRadiusLG, marginTop: token.marginXS, marginBottom: token.marginLG,
        }}>
          {(Object.keys(FGR_REPORT_FORMATS) as FgrReportFormat[]).map(key => (
            <Button key={key} shape="round" type={format === key ? 'primary' : 'default'}
              aria-pressed={format === key} onClick={() => setFormat(key)}
              style={{ flex: '1 1 auto', fontWeight: format === key ? 700 : 400,
                boxShadow: format === key ? token.boxShadowSecondary : undefined }}>
              {FGR_REPORT_FORMATS[key]}
            </Button>
          ))}
        </div>
        <Typography.Text strong>Live preview</Typography.Text>
        <div key={format} role="region" aria-label="WhatsApp message preview" tabIndex={0} style={{
          marginTop: token.marginXS, padding: token.padding, background: token.colorFillAlter,
          border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG,
          whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', overflowY: 'auto', maxHeight: '45vh',
          color: token.colorText, lineHeight: token.lineHeightLG, fontVariantNumeric: 'tabular-nums',
        }}>
          {text.split(/((?<!\S)\*[^*\n]+\*(?=\s|$)|^_[^\n]+_$)/gm).map((part, i) =>
            i % 2 === 0 ? part : part.startsWith('*')
              ? <strong key={i}>{part.slice(1, -1)}</strong>
              : <em key={i}>{part.slice(1, -1)}</em>)}
        </div>
      </Modal>
    </>
  );
}
