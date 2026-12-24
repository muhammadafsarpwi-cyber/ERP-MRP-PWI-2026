import React, { useMemo, useState } from 'react';
import { Alert, Button, Input, Switch, message, theme } from 'antd';
import { CopyOutlined, WhatsAppOutlined } from '@ant-design/icons';
import DirectorWhatsAppPreview from '../../../components/dashboard/DirectorWhatsAppPreview';
import { EngineeringSheetModal } from '../../../components/procurement/EngineeringSheetForm';
import { whatsAppPreview } from './DailyProductionWhatsAppModal';
import { DailyProductionReport, buildDirectorSummaryWhatsApp } from './dailyProductionReport';
import {
  formatWhatsAppPhoneWithCountryCode,
  useWhatsAppSettingsVersion,
} from '../../../utils/whatsappSettingsStore';

export interface DirectorSummaryWhatsAppModalProps {
  open: boolean;
  onClose: () => void;
  reportModel: DailyProductionReport | null;
  /** Opened for one shift: the message names the shift and lists its machines too. */
  shift?: boolean;
  /** Shown above the sections, e.g. that some figures are not posted yet. */
  note?: string;
}

const sections = [
  { key: 'output', name: 'Production Totals', help: 'Target, output and achievement' },
  { key: 'items', name: 'Item/Machine Breakdown', help: 'Output by item, and by machine for a single shift' },
  { key: 'rejection', name: 'Rejection & Scrap', help: 'Part rejection and process scrap' },
  { key: 'hours', name: 'Downtime & Overtime', help: 'Reported hours by department' },
] as const;

type Section = typeof sections[number]['key'];
const allSections: Record<Section, boolean> = { output: true, items: true, rejection: true, hours: true };
const noSections: Record<Section, boolean> = { output: false, items: false, rejection: false, hours: false };

export const DirectorSummaryWhatsAppModal: React.FC<DirectorSummaryWhatsAppModalProps> = ({
  open, onClose, reportModel, shift = false, note,
}) => {
  const { token } = theme.useToken();
  const settingsVersion = useWhatsAppSettingsVersion();
  const [phone, setPhone] = useState('');
  const [selected, setSelected] = useState(allSections);
  const count = sections.filter(({ key }) => selected[key]).length;

  // The existing renderer always includes output. Details depend on that base section.
  const changeSection = (key: Section, checked: boolean) => {
    setSelected(previous => key === 'output' && !checked
      ? noSections
      : { ...previous, output: true, [key]: checked });
  };

  const formattedText = useMemo(() => {
    if (!reportModel || !open || !selected.output) return '';
    return buildDirectorSummaryWhatsApp(reportModel, undefined, {
      mode: selected.items ? 'full' : 'executive',
      includeItems: selected.items,
      includeRejection: selected.rejection,
      includeHours: selected.hours,
      includeMachines: shift,
    });
  }, [reportModel, open, selected, shift, settingsVersion]);

  const handleCopy = async () => {
    if (!formattedText) return;
    try {
      await navigator.clipboard.writeText(formattedText);
      message.success('Message copied.');
    } catch {
      message.error('Could not copy the message to the clipboard.');
    }
  };

  const handleOpenWhatsApp = () => {
    if (!formattedText) return;
    const cleanPhone = formatWhatsAppPhoneWithCountryCode(phone);
    const recipient = cleanPhone ? 'phone=' + cleanPhone + '&' : '';
    window.open('https://api.whatsapp.com/send?' + recipient + 'text=' + encodeURIComponent(formattedText), '_blank', 'noopener,noreferrer');
  };

  if (!reportModel) return null;

  const label: React.CSSProperties = {
    display: 'block', fontSize: 11, fontWeight: 600, letterSpacing: '.09em',
    textTransform: 'uppercase', color: token.colorTextSecondary,
  };
  const row: React.CSSProperties = {
    display: 'flex', gap: token.marginSM, alignItems: 'center', justifyContent: 'space-between',
  };
  const departments = reportModel.sections.length;
  const allChecked = count === sections.length;

  return (
    <EngineeringSheetModal
      open={open}
      onCancel={onClose}
      width={980}
      height={740}
      destroyOnHidden
      minimizedTitle={shift ? 'WhatsApp Summary' : 'Director WhatsApp Summary'}
      footer={null}
      title={
        <div className="sheet-title" style={{ lineHeight: 1.4, fontVariantNumeric: 'tabular-nums' }}>
          <div style={{ fontSize: token.fontSizeLG, fontWeight: 700, color: token.colorTextHeading }}>
            {shift ? 'WhatsApp Summary' : 'Director WhatsApp Summary Preview'}
          </div>
          <div style={{ fontSize: token.fontSizeSM, fontWeight: 400, color: token.colorTextSecondary }}>
            {reportModel.divisionName} · {reportModel.dateLabel.replace(/^Date:\s*/, '')} · {shift
              ? [reportModel.sections[0]?.name, reportModel.shiftLabel?.replace(/^Shift:\s*/, '')].filter(Boolean).join(' · ')
              : `${departments} department${departments === 1 ? '' : 's'}`}
          </div>
        </div>
      }
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginLG, alignItems: 'flex-start' }}>
        <section aria-label="Message options" style={{
          flex: '1 1 340px', minWidth: 0, display: 'grid', gap: token.marginLG, fontVariantNumeric: 'tabular-nums',
        }}>
          {note && <Alert type="warning" showIcon message={note} />}
          <div>
            <div style={{ ...row, flexWrap: 'wrap', marginBottom: token.marginXS }}>
              <span style={label}>Sections · {count} of {sections.length}</span>
              <div>
                <Button size="small" type="link" disabled={allChecked} onClick={() => setSelected(allSections)}>Select All</Button>
                <Button size="small" type="link" disabled={!count} onClick={() => setSelected(noSections)}>Clear</Button>
              </div>
            </div>
            <div style={{ border: '1px solid ' + token.colorBorderSecondary, borderRadius: 12, overflow: 'hidden' }}>
              <div style={{ ...row, padding: token.padding, background: token.colorFillAlter }}>
                <strong>All Sections</strong>
                <Switch aria-label="All Sections" checked={allChecked} onChange={on => setSelected(on ? allSections : noSections)} />
              </div>
              {sections.map(({ key, name, help }) => (
                <div key={key} style={{
                  ...row, padding: token.paddingSM, paddingInline: token.padding,
                  borderTop: '1px solid ' + token.colorBorderSecondary,
                }}>
                  <div>
                    <div style={{ fontWeight: 600 }}>{name}</div>
                    <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>{help}</div>
                  </div>
                  <Switch aria-label={name} checked={selected[key]} onChange={on => changeSection(key, on)} />
                </div>
              ))}
            </div>
            <div style={{ marginTop: token.marginXS, color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
              Every message includes the production totals. Turning them off clears all sections.
            </div>
          </div>
          <div>
            <label htmlFor="director-summary-whatsapp-number" style={label}>WhatsApp Number (Optional)</label>
            <Input
              id="director-summary-whatsapp-number"
              type="tel"
              placeholder="923001234567"
              value={phone}
              onChange={e => setPhone(e.target.value)}
              allowClear
              style={{ marginBlock: token.marginXS, height: 42, borderRadius: 8 }}
            />
            <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
              Include the country code or leave blank to choose a contact or group in WhatsApp.
            </div>
          </div>
          <div style={{ display: 'flex', gap: token.marginSM, flexWrap: 'wrap' }}>
            <Button type="primary" size="large" style={{ flex: '1 1 auto' }} disabled={!formattedText} icon={<CopyOutlined />} onClick={handleCopy}>
              Copy Message
            </Button>
            <Button type="primary" size="large" style={{ flex: '1 1 auto' }} disabled={!formattedText} icon={<WhatsAppOutlined />} onClick={handleOpenWhatsApp}>
              Send via WhatsApp
            </Button>
          </div>
        </section>
        <DirectorWhatsAppPreview text={formattedText}>{whatsAppPreview(formattedText)}</DirectorWhatsAppPreview>
      </div>
    </EngineeringSheetModal>
  );
};

export default DirectorSummaryWhatsAppModal;
