import React, { useState, useMemo } from 'react';
import { Button, Input, Radio, Space, Switch, Tag, message, theme } from 'antd';
import {
  WhatsAppOutlined,
  CopyOutlined,
  CheckOutlined,
  SendOutlined,
} from '@ant-design/icons';
import { DraggableResizableModal } from '../../../components/shared';
import '../../../components/procurement/EngineeringSheetForm.css';
import { whatsAppPreview } from './DailyProductionWhatsAppModal';
import {
  DailyProductionReport,
  DirectorSummaryOptions,
  buildDirectorSummaryWhatsApp,
} from './dailyProductionReport';
import {
  formatWhatsAppPhoneWithCountryCode,
  useWhatsAppSettingsVersion,
} from '../../../utils/whatsappSettingsStore';

export interface DirectorSummaryWhatsAppModalProps {
  open: boolean;
  onClose: () => void;
  reportModel: DailyProductionReport | null;
}

export const DirectorSummaryWhatsAppModal: React.FC<DirectorSummaryWhatsAppModalProps> = ({
  open,
  onClose,
  reportModel,
}) => {
  const { token } = theme.useToken();
  const settingsVersion = useWhatsAppSettingsVersion();
  const [phone, setPhone] = useState('');
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<NonNullable<DirectorSummaryOptions['mode']>>('full');
  const [includeItems, setIncludeItems] = useState(true);
  const [includeRejection, setIncludeRejection] = useState(true);
  const [includeHours, setIncludeHours] = useState(true);

  const formattedText = useMemo(() => {
    if (!reportModel || !open) return '';
    return buildDirectorSummaryWhatsApp(reportModel, undefined, { mode, includeItems, includeRejection, includeHours });
  }, [reportModel, open, mode, includeItems, includeRejection, includeHours, settingsVersion]);

  const cleanPhone = formatWhatsAppPhoneWithCountryCode(phone);

  const handleCopy = async () => {
    if (!formattedText) return;
    try {
      await navigator.clipboard.writeText(formattedText);
      setCopied(true);
      message.success('Executive summary copied to clipboard.');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      message.error('Failed to copy message to clipboard');
    }
  };

  const handleOpenWhatsApp = () => {
    if (!formattedText) return;
    const baseUrl = cleanPhone
      ? `https://api.whatsapp.com/send?phone=${cleanPhone}&text=${encodeURIComponent(formattedText)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(formattedText)}`;
    window.open(baseUrl, '_blank');
  };

  if (!reportModel) return null;

  const label: React.CSSProperties = {
    display: 'block', marginBottom: token.marginXS, fontSize: token.fontSizeSM, fontWeight: 600,
    textTransform: 'uppercase', color: token.colorTextSecondary,
  };
  const formats: Array<{ value: typeof mode; name: string; help: string }> = [
    { value: 'full', name: 'Full summary', help: 'Division totals, every department and its items' },
    { value: 'executive', name: 'Executive summary', help: 'Division and department totals only' },
  ];
  const toggles = [
    { name: 'Item breakdown', checked: mode === 'full' && includeItems, onChange: setIncludeItems, disabled: mode === 'executive' },
    { name: 'Rejection & scrap', checked: includeRejection, onChange: setIncludeRejection },
    { name: 'Downtime & overtime', checked: includeHours, onChange: setIncludeHours },
  ];
  const departments = reportModel.sections.length;

  return (
    <DraggableResizableModal
      open={open}
      onCancel={onClose}
      width={880}
      height={760}
      destroyOnHidden
      minimizedTitle="Director WhatsApp Summary"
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
            Director WhatsApp Summary Preview
          </div>
          <div style={{ fontSize: token.fontSizeSM, fontWeight: 400, color: token.colorTextSecondary }}>
            {reportModel.divisionName}, {reportModel.dateLabel.replace(/^Date:\s*/, '')}, {departments} department{departments === 1 ? '' : 's'}
          </div>
        </div>
      }
      footer={[
        <Button key="close" onClick={onClose}>Close</Button>,
        <Button
          key="copy"
          icon={copied ? <CheckOutlined style={{ color: token.colorSuccess }} /> : <CopyOutlined />}
          onClick={handleCopy}
        >
          {copied ? 'Copied' : 'Copy to Clipboard'}
        </Button>,
        <Button key="send" type="primary" icon={<SendOutlined />} onClick={handleOpenWhatsApp}>Send via WhatsApp</Button>,
      ]}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginLG }}>
        <div style={{ flex: '1 1 300px', display: 'flex', flexDirection: 'column', gap: token.marginLG }}>
          <div>
            <span style={label}>Report format</span>
            <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
              <Space direction="vertical" size={token.marginSM}>
                {formats.map((format) => (
                  <Radio key={format.value} value={format.value}>
                    <span style={{ fontWeight: 600 }}>{format.name}</span>
                    <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{format.help}</div>
                  </Radio>
                ))}
              </Space>
            </Radio.Group>
          </div>
          <div>
            <span style={label}>Include</span>
            <Space direction="vertical" size={token.marginSM}>
              {toggles.map(({ name, ...toggle }) => (
                <label key={name} style={{ color: toggle.disabled ? token.colorTextDisabled : token.colorText }}>
                  <Switch size="small" {...toggle} style={{ marginInlineEnd: token.marginXS }} />
                  {name}
                </label>
              ))}
            </Space>
          </div>
          <div>
            <label htmlFor="director-summary-whatsapp-number" style={label}>WhatsApp number (optional)</label>
            <Input
              id="director-summary-whatsapp-number"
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <span style={label}>Message preview</span>
            <Tag style={{ marginInlineEnd: 0, fontVariantNumeric: 'tabular-nums' }}>
              {formattedText.length.toLocaleString('en-US')} characters
            </Tag>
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

export default DirectorSummaryWhatsAppModal;
