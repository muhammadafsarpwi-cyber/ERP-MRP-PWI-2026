import React, { useState, useMemo } from 'react';
import { Button, Input, Radio, Space, Switch, message, theme } from 'antd';
import {
  WhatsAppOutlined,
  CopyOutlined,
  CheckOutlined,
  SendOutlined,
  DownloadOutlined,
  GlobalOutlined,
} from '@ant-design/icons';
import { DraggableResizableModal } from '../../../components/shared';
import '../../../components/procurement/EngineeringSheetForm.css';
import {
  DailyProductionReport,
  WhatsAppReportMode,
  buildDailyProductionWhatsApp,
} from './dailyProductionReport';
import {
  formatWhatsAppPhoneWithCountryCode,
  useWhatsAppSettingsVersion,
} from '../../../utils/whatsappSettingsStore';

export interface DailyProductionWhatsAppModalProps {
  open: boolean;
  onClose: () => void;
  reportModel: DailyProductionReport | null;
}

/** WhatsApp shows *text* as bold and _text_ as italic; the preview does the same.
 *  A mark inside a word, as in `CD-250*17`, is plain text. */
export function whatsAppPreview(text: string): React.ReactNode[] {
  return text.split(/((?<![A-Za-z0-9])\*(?=\S)[^\n]*?\S\*(?![A-Za-z0-9])|(?<![A-Za-z0-9])_[^_\n]+_(?![A-Za-z0-9]))/g).map((part, i) => {
    if (/^\*.+\*$/.test(part)) return <strong key={i}>{part.slice(1, -1)}</strong>;
    if (/^_[^_]+_$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

export const DailyProductionWhatsAppModal: React.FC<DailyProductionWhatsAppModalProps> = ({
  open,
  onClose,
  reportModel,
}) => {
  const { token } = theme.useToken();
  const settingsVersion = useWhatsAppSettingsVersion();
  const [reportMode, setReportMode] = useState<WhatsAppReportMode>('full');
  const [phone, setPhone] = useState('');
  const [includeRuntime, setIncludeRuntime] = useState(true);
  const [includeItems, setIncludeItems] = useState(true);
  const [copied, setCopied] = useState(false);

  // Generate the formatted text in real-time
  const formattedText = useMemo(() => {
    if (!reportModel || !open) return '';
    return buildDailyProductionWhatsApp(reportModel, {
      mode: reportMode,
      includeItems,
      includeRuntime,
    });
  }, [reportModel, reportMode, includeItems, includeRuntime, open, settingsVersion]);

  const cleanPhone = formatWhatsAppPhoneWithCountryCode(phone);

  const handleCopy = async () => {
    if (!formattedText) return;
    try {
      await navigator.clipboard.writeText(formattedText);
      setCopied(true);
      message.success('Report copied to clipboard! You can now paste it into WhatsApp.');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      message.error('Failed to copy to clipboard');
    }
  };

  const handleOpenWhatsApp = () => {
    if (!formattedText) return;
    const baseUrl = cleanPhone
      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(formattedText)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(formattedText)}`;
    window.open(baseUrl, '_blank');
  };

  const handleOpenWhatsAppWeb = () => {
    if (!formattedText) return;
    const baseUrl = cleanPhone
      ? `https://web.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(formattedText)}`
      : `https://web.whatsapp.com/send?text=${encodeURIComponent(formattedText)}`;
    window.open(baseUrl, '_blank');
  };

  const handleDownloadTxt = () => {
    if (!formattedText) return;
    const blob = new Blob([formattedText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStr = reportModel?.dateLabel.replace(/[^a-zA-Z0-9-_]/g, '_') || 'report';
    link.href = url;
    link.download = `PWI_Daily_Production_Report_${dateStr}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    message.success('Text file downloaded successfully');
  };

  if (!reportModel) return null;

  const label: React.CSSProperties = {
    display: 'block', marginBottom: token.marginXS, fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary,
  };
  const scopes: Array<{ value: WhatsAppReportMode; name: string; help: string }> = [
    { value: 'full', name: 'Full report', help: 'Department summary and every machine' },
    { value: 'executive', name: 'Executive summary', help: 'Department totals only' },
    { value: 'machine', name: 'Machine-wise', help: 'Every machine with its totals' },
  ];
  const machines = reportModel.grand.machines;

  return (
    <DraggableResizableModal
      open={open}
      onCancel={onClose}
      width={880}
      height={760}
      destroyOnHidden
      minimizedTitle="Share Daily Production Report"
      wrapClassName="engineering-sheet-window"
      styles={{ wrapper: {
        '--sheet-frame-fill': token.colorFillSecondary,
        '--sheet-frame-border': token.colorBorder,
        '--sheet-frame-surface': token.colorBgContainer,
        '--sheet-frame-shadow': token.boxShadow,
        '--sheet-inner-shadow': token.boxShadowSecondary,
      } as React.CSSProperties }}
      title={
        <div className="sheet-title" style={{ lineHeight: 1.35, fontVariantNumeric: 'tabular-nums' }}>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700, color: token.colorTextHeading }}>
            <WhatsAppOutlined style={{ marginInlineEnd: token.marginXS, color: token.colorSuccess }} />
            Share Daily Production Report via WhatsApp
          </div>
          <div style={{ fontSize: token.fontSizeSM, fontWeight: 400, color: token.colorTextSecondary }}>
            {reportModel.divisionName}, {reportModel.dateLabel.replace(/^Date:\s*/, '')}, {machines} machine{machines === 1 ? '' : 's'}
          </div>
        </div>
      }
      footer={[
        <Button key="close" onClick={onClose}>Close</Button>,
        <Button key="download" icon={<DownloadOutlined />} onClick={handleDownloadTxt}>Download .txt</Button>,
        <Button
          key="copy"
          icon={copied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
          onClick={handleCopy}
        >
          {copied ? 'Copied' : 'Copy to Clipboard'}
        </Button>,
        <Button key="wa-web" icon={<GlobalOutlined />} onClick={handleOpenWhatsAppWeb}>WhatsApp Web</Button>,
        <Button key="send" type="primary" icon={<SendOutlined />} onClick={handleOpenWhatsApp}>Send via WhatsApp</Button>,
      ]}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginLG }}>
        <div style={{ flex: '1 1 300px', display: 'flex', flexDirection: 'column', gap: token.marginLG }}>
          <div>
            <span style={label}>Report format</span>
            <Radio.Group value={reportMode} onChange={(e) => setReportMode(e.target.value)}>
              <Space direction="vertical" size={token.marginSM}>
                {scopes.map((scope) => (
                  <Radio key={scope.value} value={scope.value}>
                    <span style={{ fontWeight: 600 }}>{scope.name}</span>
                    <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{scope.help}</div>
                  </Radio>
                ))}
              </Space>
            </Radio.Group>
          </div>
          <div>
            <span style={label}>Include</span>
            <Space direction="vertical" size={token.marginSM}>
              <label>
                <Switch size="small" checked={includeItems} onChange={setIncludeItems} style={{ marginInlineEnd: token.marginXS }} />
                Items produced
              </label>
              <label>
                <Switch size="small" checked={includeRuntime} onChange={setIncludeRuntime} style={{ marginInlineEnd: token.marginXS }} />
                Machine runtime and downtime
              </label>
            </Space>
          </div>
          <div>
            <label htmlFor="daily-report-whatsapp-number" style={label}>WhatsApp number (optional)</label>
            <Input
              id="daily-report-whatsapp-number"
              placeholder="923001234567"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              allowClear
            />
            <div style={{ marginTop: token.marginXXS, fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
              Include the country code. Leave blank to choose a contact or group in WhatsApp.
            </div>
          </div>
        </div>

        <div style={{ flex: '1 1 380px', minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontVariantNumeric: 'tabular-nums' }}>
            <span style={label}>Message preview</span>
            <span style={{ ...label, fontWeight: 400 }}>{formattedText.length.toLocaleString('en-US')} characters</span>
          </div>
          {/* Phone width, so lines wrap here as they will in the chat. */}
          <div style={{ padding: token.paddingSM, borderRadius: token.borderRadiusLG, background: token.colorFillTertiary }}>
            <div
              style={{
                maxWidth: 380,
                marginInlineStart: 'auto',
                padding: token.paddingSM,
                borderRadius: token.borderRadiusLG,
                background: token.colorSuccessBg,
                color: token.colorText,
                fontSize: token.fontSize,
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {whatsAppPreview(formattedText)}
            </div>
          </div>
        </div>
      </div>
    </DraggableResizableModal>
  );
};

export default DailyProductionWhatsAppModal;
