import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { theme } from 'antd';
import CosmicStarfieldBackground from './CosmicStarfieldBackground';
import './workspaceTransition.css';

const WorkspaceReady = createContext<(() => void) | null>(null);

export function LoginProgress({ complete }: { complete: boolean }) {
  return (
    <svg className="pwi-login-progress" data-complete={complete} viewBox="0 0 32 32"
      fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
      <circle cx="16" cy="16" r="13" pathLength="100" />
      <path d="M9 16l5 5 10-11" strokeLinejoin="round" pathLength="100" />
    </svg>
  );
}

function WorkspaceLoader({ complete, leaving }: { complete: boolean; leaving: boolean }) {
  const { token } = theme.useToken();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);

  return createPortal(
    <dialog ref={ref} className="pwi-workspace-loader" aria-label="Signing in"
      style={{
        '--pl-surface': token.colorBgContainer,
        '--pl-ink': token.colorText,
        '--pl-accent': token.colorPrimary,
        '--pl-success': token.colorSuccess,
        '--pl-crystal': token.cyan5,
        '--pl-white': token.colorWhite,
        '--pl-black': theme.getDesignToken().colorTextBase,
        '--pl-crystal-blue': token.blue6,
        fontFamily: token.fontFamily,
      } as React.CSSProperties}
      data-leaving={leaving} onCancel={e => e.preventDefault()}>
      <CosmicStarfieldBackground />
      <div role="status">
        <LoginProgress complete={complete} />
        <strong>Pakistan Wire Industries (Pvt.) Ltd.</strong>
        <small>{complete ? 'Signed in' : 'Preparing your workspace…'}</small>
      </div>
    </dialog>,
    document.body,
  );
}

/** Keep one overlay mounted across the permission check and the dashboard's first render. */
export function WorkspaceTransition({ children }: React.PropsWithChildren) {
  const location = useLocation();
  const [opening, setOpening] = useState(() => Boolean(location.state?.openingWorkspace));
  const [complete, setComplete] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const finish = useCallback(() => setComplete(true), []);
  const active = opening && location.pathname === '/dashboard';

  useEffect(() => {
    if (!opening) return;
    if (!active) {
      setOpening(false);
      return;
    }
    if (complete && !leaving) {
      const timer = window.setTimeout(() => setLeaving(true), 520);
      return () => window.clearTimeout(timer);
    }
    // A failed route mount or stalled request must never lock the workspace.
    const timer = window.setTimeout(() => setOpening(false), leaving ? 240 : 90000);
    return () => window.clearTimeout(timer);
  }, [active, opening, complete, leaving]);

  return (
    <WorkspaceReady.Provider value={active && !complete ? finish : null}>
      {children}
      {active && <WorkspaceLoader complete={complete} leaving={leaving} />}
    </WorkspaceReady.Provider>
  );
}

export function useWorkspaceReady(ready: boolean) {
  const finish = useContext(WorkspaceReady);
  useEffect(() => {
    if (!finish || !ready) return;
    const home = document.querySelector('.erp-dash-home');
    let frame = 0;
    // Independent cards can keep their own skeleton after both dashboard waves settle.
    const pending = () => home?.matches('.erp-dashboard--charts-enter')
      || home?.querySelector('.erp-sk, .ant-spin-spinning');
    const check = () => {
      if (pending() || frame) return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (!pending()) finish();
        });
      });
    };
    const observer = new MutationObserver(check);
    if (home) observer.observe(home, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    check();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [finish, ready]);
}
