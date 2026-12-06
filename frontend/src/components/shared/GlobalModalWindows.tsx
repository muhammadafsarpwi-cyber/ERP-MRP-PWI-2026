import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Button, InputNumber, Modal, Space, theme } from 'antd';
import type { ModalProps } from 'antd';
import { CloseOutlined, FullscreenExitOutlined, FullscreenOutlined, MinusOutlined } from '@ant-design/icons';
import { formatDecimalInput } from '../../utils/numberFormat';

type WindowModalProps = ModalProps & { erpWindowMinimized?: boolean };
type ModalComponent = React.ComponentType<WindowModalProps>;

interface DockEntry {
  id: string;
  title: string;
  restore: () => void;
  close?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

let dockEntries: DockEntry[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getDockEntries = () => dockEntries;

export function useModalDock(
  minimized: boolean,
  title: string,
  restore: DockEntry['restore'],
  close?: DockEntry['close'],
): void {
  const id = React.useId();
  const actions = useRef({ restore, close });
  actions.current = { restore, close };
  const canClose = Boolean(close);
  useLayoutEffect(() => {
    if (!minimized) return;
    dockEntries = [...dockEntries, {
      id, title, restore: () => actions.current.restore(),
      close: canClose ? (event) => actions.current.close?.(event) : undefined,
    }];
    listeners.forEach((listener) => listener());
    return () => {
      dockEntries = dockEntries.filter((entry) => entry.id !== id);
      listeners.forEach((listener) => listener());
    };
  }, [id, minimized, title, canClose]);
}

export function ModalWindowDock() {
  const { token } = theme.useToken();
  const entries = useSyncExternalStore(subscribe, getDockEntries, getDockEntries);
  if (!entries.length || typeof document === 'undefined') return null;
  return createPortal(
    <section aria-label="Minimized dialogs" style={{
      position: 'fixed',
      insetInlineEnd: token.marginMD,
      bottom: token.marginMD,
      zIndex: token.zIndexPopupBase + 10,
      display: 'grid',
      gap: token.marginXS,
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: '50dvh',
      overflowY: 'auto',
    }}>
      {entries.map((entry) => (
        <Space key={entry.id} style={{
          justifyContent: 'space-between',
          padding: token.paddingXS,
          borderRadius: token.borderRadiusLG,
          border: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorBgElevated,
          color: token.colorText,
          boxShadow: token.boxShadowSecondary,
        }}>
          <span title={entry.title} style={{
            display: 'block', maxWidth: 'min(220px, 32vw)', overflow: 'hidden',
            textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          }}>{entry.title}</span>
          <Button type="primary" size="small" autoFocus onClick={entry.restore} aria-label={`Restore ${entry.title}`}>
            Restore Modal
          </Button>
          {entry.close && <Button type="text" size="small" icon={<CloseOutlined />}
            aria-label={`Close ${entry.title}`} onClick={entry.close} />}
        </Space>
      ))}
    </section>,
    document.body,
  );
}

export function getModalTitle(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node).trim();
  if (Array.isArray(node)) return node.map(getModalTitle).filter(Boolean).join(' ');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return getModalTitle(node.props.children);
  return '';
}

export function getMinimizedWindowProps(props: ModalProps, minimized: boolean): WindowModalProps {
  if (!minimized) return {};
  return {
    erpWindowMinimized: true,
    mask: false,
    keyboard: false,
    wrapProps: { ...props.wrapProps, 'aria-hidden': true, inert: '' },
    styles: {
      ...props.styles,
      wrapper: { ...props.styles?.wrapper, visibility: 'hidden', pointerEvents: 'none' },
    },
  };
}

const origin = { x: 0, y: 0 };
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export function clampModalDrag(x: number, y: number, controls: DOMRect) {
  return {
    x: clamp(x, -controls.left, window.innerWidth - controls.right),
    y: clamp(y, -controls.top, window.innerHeight - controls.bottom),
  };
}

function ModalWindow({ core: Core, props }: { core: ModalComponent; props: ModalProps }) {
  const { token } = theme.useToken();
  const open = props.open ?? props.visible ?? false;
  const [minimized, setMinimized] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [offset, setOffset] = useState(origin);
  const [dragging, setDragging] = useState(false);
  const minimizeButton = useRef<HTMLButtonElement>(null);
  const windowControls = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    id: number; startX: number; startY: number; x: number; y: number; controls: DOMRect;
  }>();
  const title = getModalTitle(props.title) || 'Dialog';

  useLayoutEffect(() => {
    if (!open) return;
    setMinimized(false);
    setMaximized(false);
    setOffset(origin);
    setDragging(false);
    drag.current = undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Recenter after a viewport change so off-screen controls are always recoverable.
    const recenter = () => {
      drag.current = undefined;
      setDragging(false);
      setOffset(origin);
    };
    window.addEventListener('resize', recenter);
    return () => window.removeEventListener('resize', recenter);
  }, [open]);

  const restore = () => {
    setMinimized(false);
    requestAnimationFrame(() => minimizeButton.current?.focus({ preventScroll: true }));
  };
  useModalDock(open && minimized, title, restore);

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (maximized || event.button !== 0 || event.pointerType !== 'mouse') return;
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest('button, a, input, select, textarea, [contenteditable], [role="button"], [tabindex]');
    if (control && event.currentTarget.contains(control)) return;
    const controls = windowControls.current?.getBoundingClientRect();
    if (!controls) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId, startX: event.clientX, startY: event.clientY,
      ...offset, controls,
    };
    setDragging(true);
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current?.id !== event.pointerId) return;
    const movement = clampModalDrag(event.clientX - current.startX, event.clientY - current.startY, current.controls);
    setOffset({
      x: current.x + movement.x,
      y: current.y + movement.y,
    });
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = undefined;
    setDragging(false);
  };

  const confirm = props.className?.split(/\s+/).includes(`${props.prefixCls || 'ant-modal'}-confirm`);
  const closeSpace = props.closable === false || props.closeIcon === null ? 0 : token.controlHeight + token.marginXS;
  const header = (
    <div
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: token.marginXS, minHeight: token.controlHeightSM,
        cursor: maximized ? undefined : dragging ? 'grabbing' : 'grab',
      }}
    >
      <div style={{ minWidth: 0, flex: 1 }}>
        {confirm || !props.title ? (
          <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{title}</span>
        ) : props.title}
      </div>
      <div ref={windowControls} style={{ display: 'flex', flexShrink: 0, gap: token.marginXXS, paddingInlineEnd: closeSpace }}>
        <Button type="text" size="small" ref={minimizeButton} icon={<MinusOutlined />}
          title="Minimize" aria-label="Minimize" onClick={() => {
            minimizeButton.current?.blur();
            setMinimized(true);
          }} />
        <Button type="text" size="small" icon={maximized ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
          title={maximized ? 'Restore Size' : 'Maximize'} aria-label={maximized ? 'Restore Size' : 'Maximize'}
          onClick={() => setMaximized((value) => !value)} />
      </div>
    </div>
  );

  const styles: ModalProps['styles'] = {
    ...props.styles,
    header: { ...props.styles?.header, display: confirm ? 'block' : props.styles?.header?.display },
    ...(maximized && {
      content: {
        ...props.styles?.content, display: 'flex', flexDirection: 'column', height: '96dvh', boxSizing: 'border-box',
      },
      body: { ...props.styles?.body, flex: 1, minHeight: 0, overflow: 'auto' },
    }),
  };
  const minimizedProps = getMinimizedWindowProps({ ...props, styles }, minimized);
  const windowStyle: React.CSSProperties = {
    ...props.style,
    transition: dragging ? 'none' : props.style?.transition ?? 'width 140ms ease-out, top 140ms ease-out, translate 120ms ease-out',
    ...(maximized
      ? { top: '2vh', margin: '0 auto', paddingBottom: 0, maxWidth: '96vw', translate: 'none' }
      : (offset.x || offset.y) ? { translate: `${offset.x}px ${offset.y}px` } : {}),
  };

  return (
    <Core
      {...props}
      {...minimizedProps}
      title={header}
      width={maximized ? '96vw' : props.width}
      centered={maximized ? false : props.centered}
      style={windowStyle}
      styles={minimizedProps.styles ?? styles}
    />
  );
}

// The installed Ant Design patch exposes a shared render hook used by declarative,
// hook-based, and static modals. Existing ERP windows already own their controls.
export function installGlobalModalWindows() {
  const antModal = Modal as typeof Modal & { erpRender?: (props: ModalProps, core: ModalComponent) => React.ReactNode };
  antModal.erpRender = (props, Core) =>
    props.wrapClassName?.split(/\s+/).includes('erp-draggable-modal-wrap')
      ? <Core {...props} />
      : <ModalWindow core={Core} props={props} />;
  const antInput = InputNumber as typeof InputNumber & { erpFormatter?: typeof formatDecimalInput };
  antInput.erpFormatter = formatDecimalInput;
}
