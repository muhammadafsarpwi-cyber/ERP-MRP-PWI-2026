import React, { useEffect, useRef } from 'react';
import { theme } from 'antd';
import { MessageOutlined, TeamOutlined, WhatsAppOutlined } from '@ant-design/icons';

const pakistanTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: true,
});

interface PreviewProps {
  text: string;
  children: React.ReactNode;
}

export default function DirectorWhatsAppPreview({ text, children }: PreviewProps) {
  const { token } = theme.useToken();
  const scroll = useRef<HTMLDivElement>(null);
  const timestamp = React.useMemo(() => pakistanTime.format(new Date()).toUpperCase(), [text]);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [text]);

  return (
    <section aria-label="WhatsApp preview" style={{
      flex: '1 1 360px', minWidth: 0, fontVariantNumeric: 'tabular-nums',
      background: token.colorFillAlter, borderRadius: 16, padding: token.padding,
    }}>
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
        gap: token.marginXS, marginBottom: token.margin, color: token.colorTextSecondary,
      }}>
        <span style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.09em', fontWeight: 600 }}>
          WhatsApp Preview
        </span>
        <span role="status" style={{ fontSize: token.fontSizeSM }}>
          {text.length.toLocaleString('en-US')} characters
        </span>
      </div>
      <div style={{
        maxWidth: 388, marginInline: 'auto', background: token.colorBgContainer,
        border: '6px solid ' + token.colorBorder, borderRadius: 28, overflow: 'hidden',
        boxShadow: token.boxShadowSecondary, display: 'flex', flexDirection: 'column',
        height: 'clamp(410px, 61vh, 560px)',
      }}>
        <div style={{
          display: 'flex', gap: token.marginSM, alignItems: 'center', padding: token.padding,
          borderBottom: '1px solid ' + token.colorBorderSecondary,
        }}>
          <TeamOutlined style={{
            padding: 10, borderRadius: '50%', color: token.colorSuccessText,
            fontSize: token.fontSizeLG, background: token.colorSuccessBg,
          }} />
          <strong style={{ flex: 1, color: token.colorTextHeading }}>Director Summary</strong>
          <WhatsAppOutlined style={{ color: token.colorSuccess, fontSize: 22 }} />
        </div>
        <div ref={scroll} tabIndex={0} role="region" aria-label="Message content" style={{
          flex: 1, overflowY: 'auto', background: token.colorFillAlter, padding: token.paddingSM,
          scrollbarGutter: 'stable', overscrollBehavior: 'contain',
        }}>
          {text ? (
            <div style={{
              marginInlineStart: '6%', padding: token.paddingSM, borderRadius: '14px 3px 14px 14px',
              background: token.colorSuccessBg, border: '1px solid ' + token.colorSuccessBorder,
              color: token.colorText, boxShadow: token.boxShadowTertiary,
            }}>
              <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.55, fontSize: token.fontSize }}>
                {children}
              </div>
              <div style={{ textAlign: 'right', marginTop: token.marginXS, fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
                {timestamp} PKT
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', color: token.colorTextSecondary, padding: token.paddingLG, marginTop: '30%' }}>
              <MessageOutlined style={{ fontSize: 26, marginBottom: token.marginSM }} />
              <div>Select a section to preview the message.</div>
            </div>
          )}
        </div>
        <div aria-hidden style={{
          width: 94, height: 4, borderRadius: 4, background: token.colorTextTertiary, margin: '10px auto',
        }} />
      </div>
    </section>
  );
}
