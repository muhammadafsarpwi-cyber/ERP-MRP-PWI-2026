import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Input, Spin, theme } from 'antd';
import type { InputRef } from 'antd';
import { ArrowsAltOutlined, ClearOutlined, CloseOutlined, RobotOutlined, SendOutlined, ShrinkOutlined } from '@ant-design/icons';
import AnalystAnswer, { AnalystExportMenu } from '../ai/AnalystAnswer';
import { aiAssistantService, extractAiErrorMessage } from '../../services/aiAssistantService';
import type { AnalystReply } from '../../services/aiAssistantService';

interface Message {
  text: string;
  mine?: boolean;
  /** Set on every answer; missing on questions and on requests that failed. */
  reply?: AnalystReply;
}

const obstacles = [
  '.smd-ticker-bar', '.d27-ticker-bar', 'section[aria-label="Minimized dialogs"]',
  '.rm-persistent-dock', '[title="Click to restore Production Entry Form"]',
].join(',');

const dashboardSlot = '[data-dashboard-assistant]';
const placementTargets = `${obstacles},${dashboardSlot}`;

// Inactive workspace tabs stay mounted. Measure only visible bars, including
// the full stack when several dialogs are minimized above the ticker.
function useAssistantPlacement() {
  const [bottom, setBottom] = useState(24);
  const [dock, setDock] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const slot = Array.from(document.querySelectorAll<HTMLElement>(dashboardSlot))
        .find(node => !node.closest('[hidden], [aria-hidden="true"]'));
      setDock(slot ?? null);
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
          node instanceof Element && (node.matches(placementTargets) || node.querySelector(placementTargets))))) schedule();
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
  return { bottom, dock };
}

export default function FloatingAiAssistant() {
  const { token } = theme.useToken();
  const { bottom, dock } = useAssistantPlacement();
  const [open, setOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const history = useRef<HTMLDivElement>(null);
  const input = useRef<InputRef>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  /** Goes up when the chat is cleared, so an answer still on its way is dropped. */
  const chat = useRef(0);

  // Bring the start of a new answer into view, not its end.
  useEffect(() => {
    const box = history.current;
    const last = box?.querySelector<HTMLElement>('[data-last="true"]');
    if (open && box) box.scrollTop = busy || !last ? box.scrollHeight : last.offsetTop - box.offsetTop - token.padding;
  }, [open, messages, busy, token.padding]);

  function close() {
    setOpen(false);
    launcher.current?.focus();
  }

  function clear() {
    chat.current += 1;
    setMessages([]);
    setBusy(false);
    input.current?.focus();
  }

  async function send(value: string) {
    const question = value.trim();
    if (!question || busy) return;
    const current = chat.current;
    const next = [...messages, { mine: true, text: question }];
    setBusy(true);
    setDraft('');
    input.current?.focus();
    setMessages(next);
    let answer: Message;
    try {
      const turns = next.filter(m => m.mine || m.reply)
        .map(m => ({ role: m.mine ? 'user' as const : 'assistant' as const, content: m.text }));
      const reply = await aiAssistantService.askAnalyst(turns);
      answer = { text: reply.answer, reply };
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      answer = {
        text: status === 403 ? 'Your account cannot use the assistant yet. An administrator can grant access.'
          : status === 400 ? extractAiErrorMessage(error)
          // The address is gone when this page is older or newer than the server.
          : status === 404 ? 'The ERP was updated while this page was open. Refresh the page, then ask again.'
          : 'The ERP server did not answer. Check your connection, then ask again.',
      };
    }
    if (current !== chat.current) return;
    setMessages(prev => [...prev, answer]);
    setBusy(false);
  }

  const muted = { color: token.colorTextSecondary, fontSize: token.fontSizeSM };
  return createPortal(
    <div style={{
      position: 'fixed', right: token.marginLG, bottom,
      // The dashboard launcher moves into the header. Keep the open panel's
      // close control above the sticky workspace on shorter screens.
      zIndex: token.zIndexPopupBase + (dock ? 2 : -1),
      color: token.colorText, fontFamily: token.fontFamily, fontSize: token.fontSize,
      lineHeight: token.lineHeight, fontVariantNumeric: 'tabular-nums',
    }} onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    }}>
      {open && (
        <section role="dialog" aria-label="PWI Executive AI Analyst" id="pwi-ai-analyst" style={{
          position: 'absolute', right: 0, bottom: dock ? 0 : 60, display: 'flex', flexDirection: 'column',
          width: wide ? 880 : 460, height: wide ? 820 : 640, maxWidth: 'calc(100vw - 40px)', maxHeight: `calc(100dvh - ${bottom + (dock ? 12 : 72)}px)`,
          background: token.colorBgElevated, border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG * 2, boxShadow: token.boxShadowSecondary, overflow: 'hidden',
        }}>
          <header style={{
            display: 'flex', alignItems: 'center', gap: token.marginXS, padding: `${token.paddingSM}px ${token.padding}px`,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}>
            <RobotOutlined style={{ color: token.colorPrimary, fontSize: token.fontSizeHeading4 }} />
            <strong style={{ flex: 1, minWidth: 0 }}>PWI Executive AI Analyst</strong>
            {messages.length > 0 && <Button type="text" size="small" icon={<ClearOutlined />} onClick={clear}>Clear Chat</Button>}
            <Button type="text" size="small" icon={wide ? <ShrinkOutlined /> : <ArrowsAltOutlined />} aria-pressed={wide}
              aria-label={wide ? 'Make the window smaller' : 'Make the window larger'} title={wide ? 'Smaller' : 'Larger'} onClick={() => setWide(!wide)} />
            <Button type="text" size="small" icon={<CloseOutlined />} aria-label="Close" title="Close" onClick={close} />
          </header>
          <div ref={history} role="log" aria-live="polite" aria-busy={busy} style={{
            flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: token.padding,
          }}>
            {!messages.length && (
              <div style={{ height: '100%', display: 'grid', alignContent: 'center', gap: token.marginXS, maxWidth: 340 }}>
                <strong style={{ fontSize: token.fontSizeHeading4, lineHeight: token.lineHeightHeading4 }}>What do you want to know?</strong>
                <span style={{ color: token.colorTextSecondary }}>
                  Ask about production, stock, orders, purchasing, maintenance or finance, in English, Urdu or Roman Urdu. Then keep asking: I remember what we are talking about.
                </span>
              </div>
            )}
            {messages.map((message, index) => {
              const last = index === messages.length - 1;
              if (message.mine) return (
                <div key={index} dir="auto" style={{
                  width: 'fit-content', maxWidth: '85%', marginLeft: 'auto', marginBottom: token.margin, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap',
                  background: token.colorPrimaryBg, borderRadius: token.borderRadiusLG, padding: `${token.paddingXS}px ${token.paddingSM}px`,
                }}>{message.text}</div>
              );
              return (
                <div key={index} data-last={last} style={{ marginBottom: token.marginLG }}>
                  {message.reply
                    ? <AnalystAnswer compact={!wide} reply={message.reply} onAsk={last && !busy ? question => void send(question) : undefined}
                      actions={message.reply.tools.length > 0 && <AnalystExportMenu reply={message.reply} />} />
                    : <div role="alert" style={{ color: token.colorErrorText }}>{message.text}</div>}
                </div>
              );
            })}
            {busy && <div style={{ ...muted, display: 'flex', alignItems: 'center', gap: token.marginXS }}><Spin size="small" /> Reading ERP records…</div>}
          </div>
          <footer style={{ display: 'flex', gap: token.marginXS, padding: token.paddingSM, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
            <Input ref={input} autoFocus dir="auto" maxLength={2000} value={draft} aria-label="Ask a question"
              placeholder="Ask anything about the business" onChange={event => setDraft(event.target.value)}
              onPressEnter={event => {
                if (!event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send(draft);
                }
              }} />
            <Button type="primary" icon={<SendOutlined />} disabled={!draft.trim() || busy}
              aria-label="Send question" onClick={() => void send(draft)} />
          </footer>
        </section>
      )}
      {dock ? createPortal(
        <Button ref={launcher} icon={<RobotOutlined />} aria-label="PWI Executive AI Analyst"
          aria-expanded={open} aria-controls={open ? 'pwi-ai-analyst' : undefined}
          onClick={() => setOpen(!open)}>Assistant</Button>,
        dock,
      ) : <Button ref={launcher} type="primary" shape="circle" icon={<RobotOutlined />}
        aria-expanded={open} aria-controls={open ? 'pwi-ai-analyst' : undefined}
        aria-label="PWI Executive AI Analyst" title="PWI Executive AI Analyst" onClick={() => setOpen(!open)}
        style={{ width: 48, height: 48, background: token.colorPrimary, fontSize: token.fontSizeHeading4, boxShadow: token.boxShadowSecondary }} />}
    </div>, document.body,
  );
}
