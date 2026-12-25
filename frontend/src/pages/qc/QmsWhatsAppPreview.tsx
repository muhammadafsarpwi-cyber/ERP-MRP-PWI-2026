import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { App, Button, Input, Modal, Switch, theme } from 'antd';
import { CopyOutlined, WhatsAppOutlined } from '@ant-design/icons';
import { whatsAppPreview } from '../production/entries/DailyProductionWhatsAppModal';
import { buildWhatsAppShareUrl, useWhatsAppSettingsVersion } from '../../utils/whatsappTemplateRenderer';
import { buildBatchQmsWhatsAppMessage } from './exportQmsWhatsApp';
import type { QmsInProcessInspection } from './types';

export function useQmsWhatsAppPreview() {
  const [reports, setReports] = useState<QmsInProcessInspection[]>([]);
  return {
    openPreview: (selection: QmsInProcessInspection | QmsInProcessInspection[]) =>
      setReports(Array.isArray(selection) ? selection : [selection]),
    preview: reports.length ? <QmsWhatsAppPreview reports={reports} onClose={() => setReports([])} /> : null,
  };
}

function QmsWhatsAppPreview({ reports, onClose }: { reports: QmsInProcessInspection[]; onClose: () => void }) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const settingsVersion = useWhatsAppSettingsVersion();
  const [metadata, setMetadata] = useState(true);
  const [dimensions, setDimensions] = useState(true);
  const [note, setNote] = useState('');
  const noteId = useId();
  const content = useRef<HTMLDivElement>(null);
  const hasSamples = reports.some(r => r.samples?.length);
  const report = useMemo(() => buildBatchQmsWhatsAppMessage(reports, { metadata, dimensions }),
    [reports, metadata, dimensions, settingsVersion]);
  const text = note.trim() ? report + '\n\n*Additional Remarks:*\n' + note.trim() : report;
  const reference = reports.length === 1 ? reports[0].inspectionNo : `${reports.length} inspections`;

  useEffect(() => {
    const panel = content.current;
    if (panel) panel.scrollTop = note.trim() ? panel.scrollHeight : 0;
  }, [note]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      message.success('Message copied.');
    } catch {
      message.error('Could not copy the message. Select the preview text to copy it manually.');
    }
  };
  const border = '1px solid ' + token.colorBorderSecondary;
  const row: React.CSSProperties = {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: token.marginSM,
    padding: token.padding, fontWeight: 600,
  };
  const caption: React.CSSProperties = {
    fontSize: token.fontSizeSM, fontWeight: 600, color: token.colorTextSecondary,
    textTransform: 'uppercase', letterSpacing: '0.06em',
  };

  return (
    <Modal open centered width={920} onCancel={onClose} title="Share Quality Inspection"
      styles={{ body: { maxHeight: '70vh', overflowY: 'auto' } }}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: token.marginSM }}>
          <Button icon={<CopyOutlined />} onClick={copy}>Copy Message</Button>
          <Button type="primary" icon={<WhatsAppOutlined />} href={buildWhatsAppShareUrl(text)}
            target="_blank" rel="noopener noreferrer">Send on WhatsApp</Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginLG, paddingBlock: token.paddingSM }}>
        <div style={{ flex: '1 1 320px', minWidth: 0, display: 'grid', alignContent: 'start', gap: token.marginLG }}>
          <section>
            <div style={{ ...caption, marginBottom: token.marginXS }}>Report sections</div>
            <div style={{ border, borderRadius: token.borderRadiusLG }}>
              <div style={row}>
                General Metadata
                <Switch aria-label="General Metadata" checked={metadata} onChange={setMetadata} />
              </div>
              <div style={{ ...row, borderTop: border }}>
                Dimensional Checks (5 Samples)
                <Switch aria-label="Dimensional Checks (5 Samples)" disabled={!hasSamples}
                  checked={hasSamples && dimensions} onChange={setDimensions} />
              </div>
            </div>
            {!hasSamples && <div style={{ color: token.colorTextSecondary }}>No dimensional samples recorded.</div>}
          </section>
          <div>
            <label htmlFor={noteId} style={caption}>Additional Remarks / Note</label>
            <Input.TextArea id={noteId} value={note} onChange={event => setNote(event.target.value)}
              autoSize={{ minRows: 5, maxRows: 9 }} style={{ marginTop: token.marginXS }}
              placeholder="Add a note for the recipient" />
            <div style={{ marginTop: token.marginXS, fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
              This note appears at the end of the message and does not change the inspection.
            </div>
          </div>
        </div>
        <section aria-label="Live WhatsApp preview" style={{ flex: '1 1 380px', minWidth: 0,
          background: token.colorFillAlter, padding: token.padding, borderRadius: token.borderRadiusLG,
          fontVariantNumeric: 'tabular-nums' }}>
          <div style={{ ...row, padding: 0, marginBottom: token.marginSM }}>
            <span style={caption}>WhatsApp Preview</span>
            <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
              {text.length.toLocaleString('en-US')} characters
            </span>
          </div>
          <div style={{ maxWidth: 388, marginInline: 'auto', border: '5px solid ' + token.colorBorder,
            borderRadius: 26, overflow: 'hidden', background: token.colorBgContainer, boxShadow: token.boxShadowSecondary }}>
            <div style={{ ...row, borderBottom: border }}>
              <WhatsAppOutlined style={{ color: token.colorSuccess, fontSize: token.fontSizeHeading3 }} />
              <span style={{ flex: 1 }}>Quality Inspection</span>
              <span style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{reference}</span>
            </div>
            <div ref={content} tabIndex={0} role="region" aria-label="Message content"
              style={{ height: 'clamp(300px, 48vh, 480px)', overflowY: 'auto', overscrollBehavior: 'contain',
                background: token.colorFillAlter, padding: token.paddingSM }}>
              <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.55,
                padding: token.paddingSM, borderRadius: '14px 3px 14px 14px', color: token.colorText,
                background: token.colorSuccessBg, border: '1px solid ' + token.colorSuccessBorder }}>
                {whatsAppPreview(text)}
              </div>
            </div>
          </div>
        </section>
      </div>
    </Modal>
  );
}
