import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Input, Spin, theme } from 'antd';
import type { InputRef } from 'antd';
import { CloseOutlined, DatabaseOutlined, RobotOutlined, SendOutlined } from '@ant-design/icons';
import { apiService } from '../../services/api';
import { resolvePackConfig } from '../../pages/sales/orderCommandFilters.util';

interface SalesRow {
  customer: string;
  item_code: string;
  unit: string;
  division: string;
  packaging_size: string | null;
  dispatched: string;
  pending?: string;
}

interface Message {
  mine?: boolean;
  answer: string;
  tool?: string;
  timestamp?: string;
  truncated?: boolean;
  sales?: SalesRow[];
}

const samples = [
  'Check Zinc Ingots stock by warehouse',
  'Show today’s production by stage',
  'Which customers have pending orders?',
  'Show recent store issues',
];

const obstacles = [
  '.smd-ticker-bar', '.d27-ticker-bar', 'section[aria-label="Minimized dialogs"]',
  '.rm-persistent-dock', '[title="Click to restore Production Entry Form"]',
].join(',');

// Inactive workspace tabs stay mounted. Measure only visible bars, including
// the full stack when several dialogs are minimized above the ticker.
function useBottomOffset() {
  const [bottom, setBottom] = useState(24);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      let offset = 24;
      document.querySelectorAll<HTMLElement>(obstacles).forEach(node => {
        const rect = node.getBoundingClientRect();
        if (!rect.height || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth
          || node.closest('[hidden], [aria-hidden="true"]') || getComputedStyle(node).visibility === 'hidden') return;
        offset = Math.max(offset, 68, Math.ceil(window.innerHeight - rect.top) + 6);
      });
      setBottom(offset);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.type === 'attributes'
        || (change.target instanceof Element && change.target.closest(obstacles))
        || [...Array.from(change.addedNodes), ...Array.from(change.removedNodes)].some(node =>
          node instanceof Element && (node.matches(obstacles) || node.querySelector(obstacles))))) schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['aria-hidden', 'hidden'] });
    window.addEventListener('resize', schedule);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
  }, []);
  return bottom;
}

function packSummary(row: SalesRow) {
  const pack = resolvePackConfig(row.unit, row.division, Number(row.packaging_size));
  const cable = row.division === 'DIV-002-CCD';
  if (!row.unit || pack.uomCode !== (cable ? 'M' : 'GRS') || !pack.defaultPackSize) return null;
  const format = (value: string) => {
    const qty = Number(value);
    const count = (qty / pack.defaultPackSize).toLocaleString('en-US', { maximumFractionDigits: 2 });
    return `${qty.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${pack.uomCode} · ${count} ${pack.packUnitLabel}`;
  };
  return `${row.customer} · ${row.item_code}\nDispatched ${format(row.dispatched)}`
    + (row.pending == null ? '' : `\nPending ${format(row.pending)}`);
}

export default function FloatingAiAssistant() {
  const { token } = theme.useToken();
  const bottom = useBottomOffset();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const history = useRef<HTMLDivElement>(null);
  const input = useRef<InputRef>(null);
  const launcher = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open && history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [open, messages, busy]);

  function close() {
    setOpen(false);
    launcher.current?.focus();
  }

  async function send(value: string) {
    const question = value.trim();
    if (!question || busy) return;
    setBusy(true);
    setDraft('');
    input.current?.focus();
    setMessages(prev => [...prev, { mine: true, answer: question }]);
    try {
      const response = await apiService.post<{ success: boolean; data: Message }>(
        '/ai/quick-ask', { question }, { timeout: 90000 },
      );
      if (!response?.success || !response.data?.answer) throw new Error();
      setMessages(prev => [...prev, response.data]);
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      const answer = status === 403 ? 'You do not have permission for this lookup.'
        : status === 400 ? 'Please check your question and date range.'
        : 'I couldn’t complete this lookup. Please try again.';
      setMessages(prev => [...prev, { answer }]);
    } finally {
      setBusy(false);
    }
  }

  const muted = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  return createPortal(
    <div style={{
      position: 'fixed', right: token.marginLG, bottom, zIndex: token.zIndexPopupBase - 1,
      color: token.colorText, fontFamily: token.fontFamily, fontSize: token.fontSize,
      lineHeight: token.lineHeight, fontVariantNumeric: 'tabular-nums',
    }} onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    }}>
      {open && (
        <section role="dialog" aria-label="PWI AI Assistant" id="pwi-quick-ask" style={{
          position: 'absolute', right: 0, bottom: 60, display: 'flex', flexDirection: 'column',
          width: 380, height: 480, maxWidth: 'calc(100vw - 40px)', maxHeight: `calc(100dvh - ${bottom + 72}px)`,
          background: token.colorBgElevated, border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG * 2, boxShadow: token.boxShadowSecondary, overflow: 'hidden',
        }}>
          <header style={{
            display: 'flex', alignItems: 'center', gap: token.marginSM, padding: token.paddingMD,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}>
            <RobotOutlined style={{ color: token.colorPrimary, fontSize: token.fontSizeHeading3 }} />
            <div style={{ flex: 1 }}>
              <strong>PWI AI Assistant</strong>
              <div style={muted}>Read-only ERP lookups</div>
            </div>
            <Button type="text" icon={<CloseOutlined />} aria-label="Close assistant" onClick={close} />
          </header>
          <div ref={history} role="log" aria-live="polite" style={{
            flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: token.paddingMD,
          }}>
            {!messages.length && <>
              <strong style={{ fontSize: token.fontSizeLG }}>Hello! What can I look up?</strong>
              <div style={{ ...muted, marginTop: token.marginXS, marginBottom: token.marginLG }}>
                Ask in English, Roman Urdu or Urdu.
              </div>
              {samples.map(prompt => (
                <Button key={prompt} block onClick={() => send(prompt)} style={{
                  justifyContent: 'flex-start', height: 'auto', whiteSpace: 'normal', textAlign: 'left',
                  paddingBlock: token.paddingXS, marginBottom: token.marginXS, borderRadius: token.borderRadiusLG,
                }}>{prompt}</Button>
              ))}
            </>}
            {messages.map((message, index) => {
              const packs = message.sales?.map(packSummary).filter(Boolean);
              return <div key={index} style={{
                marginBottom: token.marginMD, marginLeft: message.mine ? 'auto' : 0,
                maxWidth: message.mine ? '85%' : '100%', width: 'fit-content', overflowWrap: 'anywhere',
              }}>
                <div dir="auto" style={{
                  background: message.mine ? token.colorPrimaryBg : token.colorFillQuaternary,
                  borderRadius: token.borderRadiusLG, padding: token.paddingSM, whiteSpace: 'pre-wrap',
                }}>{message.answer}</div>
                {!!packs?.length && <details style={{ ...muted, marginTop: token.marginXS }}>
                  <summary style={{ cursor: 'pointer' }}>Packaging details</summary>
                  {packs.map((pack, i) => <div key={i} style={{ whiteSpace: 'pre-line', marginTop: token.marginXS }}>{pack}</div>)}
                </details>}
                {message.truncated && <div style={muted}>Showing the first 40 matches. Try a narrower search.</div>}
                {message.tool && <div style={{
                  ...muted, background: token.colorFillTertiary, borderRadius: token.borderRadiusLG,
                  paddingInline: token.paddingXS, marginTop: token.marginXS, width: 'fit-content',
                }}><DatabaseOutlined /> Looked up: {message.tool}</div>}
                {message.timestamp && <div style={{ ...muted, marginTop: token.marginXXS }}>{message.timestamp}</div>}
              </div>;
            })}
            {busy && <div style={muted}><Spin size="small" /> Checking ERP records…</div>}
          </div>
          <footer style={{ display: 'flex', gap: token.marginXS, padding: token.paddingSM, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
            <Input ref={input} autoFocus dir="auto" maxLength={800} value={draft} aria-label="Ask a question"
              placeholder="Ask about your ERP data…" onChange={event => setDraft(event.target.value)}
              onPressEnter={event => {
                if (!event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send(draft);
                }
              }} />
            <Button type="primary" icon={<SendOutlined />} disabled={!draft.trim() || busy}
              aria-label="Send question" onClick={() => send(draft)} />
          </footer>
        </section>
      )}
      <Button ref={launcher} type="primary" shape="circle" icon={<RobotOutlined />}
        aria-expanded={open} aria-controls={open ? 'pwi-quick-ask' : undefined}
        aria-label="PWI AI Assistant" title="PWI AI Assistant" onClick={() => setOpen(!open)}
        style={{ width: 48, height: 48, background: token.colorPrimary, fontSize: token.fontSizeHeading4, boxShadow: token.boxShadowSecondary }} />
    </div>, document.body,
  );
}
