import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigationType } from 'react-router-dom';
import { theme } from 'antd';
import { GearEmblem } from '../../pages/auth/Login';
import CosmicStarfieldBackground from './CosmicStarfieldBackground';
import './workspaceTransition.css';

const WorkspaceReady = createContext<(() => void) | null>(null);

function WorkspaceLoader({ leaving }: { leaving: boolean }) {
  const { token } = theme.useToken();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);

  return createPortal(
    <dialog ref={ref} className="pwi-workspace-loader" aria-labelledby="workspace-welcome" aria-describedby="workspace-subtitle"
      style={{
        '--pl-surface': token.colorBgContainer,
        '--pl-ink': token.colorText,
        '--pl-accent': token.colorPrimary,
        '--pl-ink-soft': token.colorTextSecondary,
        '--pl-crystal': token.cyan5,
        '--pl-white': token.colorWhite,
        '--pl-black': theme.getDesignToken().colorTextBase,
        '--pl-crystal-blue': token.blue6,
        fontFamily: token.fontFamily,
      } as React.CSSProperties}
      data-leaving={leaving} onCancel={e => e.preventDefault()}>
      <CosmicStarfieldBackground />
      <div className="pwi-workspace-card">
        <GearEmblem />
        <h1 id="workspace-welcome">Welcome to Pakistan Wire Industries (Pvt.) Ltd.</h1>
        <p id="workspace-subtitle">Enterprise Resource Planning (ERP) System</p>
      </div>
    </dialog>,
    document.body,
  );
}

/** Keep one overlay mounted across the permission check and the dashboard's first render. */
export function WorkspaceTransition({ children }: React.PropsWithChildren) {
  const location = useLocation();
  const action = useNavigationType();
  // A reload or history traversal can retain route state from an earlier login.
  const [opening, setOpening] = useState(() => action === 'REPLACE' && Boolean(location.state?.openingWorkspace));
  const [leaving, setLeaving] = useState(false);
  const finish = useCallback(() => setLeaving(true), []);
  const active = opening && location.pathname === '/dashboard';

  useEffect(() => {
    if (!opening) return;
    if (!active) {
      setOpening(false);
      return;
    }
    // A failed route mount or stalled request must never lock the workspace.
    const timer = window.setTimeout(() => setOpening(false), leaving ? 240 : 90000);
    return () => window.clearTimeout(timer);
  }, [active, opening, leaving]);

  return (
    <WorkspaceReady.Provider value={active && !leaving ? finish : null}>
      {children}
      {active && <WorkspaceLoader leaving={leaving} />}
    </WorkspaceReady.Provider>
  );
}

export function useWorkspaceReady(ready: boolean) {
  const finish = useContext(WorkspaceReady);
  useEffect(() => {
    if (!finish || !ready) return;
    // Allow a cached dashboard to start its refresh before accepting readiness.
    const frame = requestAnimationFrame(finish);
    return () => cancelAnimationFrame(frame);
  }, [finish, ready]);
}
