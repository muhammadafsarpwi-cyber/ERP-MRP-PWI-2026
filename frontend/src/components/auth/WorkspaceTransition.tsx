import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import './workspaceTransition.css';

const WorkspaceReady = createContext<(() => void) | null>(null);

export function WorkspaceLoader({ verifying = false, leaving = false }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);

  return createPortal(
    <dialog ref={ref} className="pwi-workspace-loader" aria-label="Preparing Executive Workspace"
      data-verifying={verifying} data-leaving={leaving} onCancel={e => e.preventDefault()}>
      <div role="status">
        <span aria-hidden="true" />
        <strong>Welcome to Pakistan Wire Industries (Pvt.) Ltd</strong>
        <small>Preparing Executive Workspace...</small>
      </div>
    </dialog>,
    document.body,
  );
}

/** Keep one overlay mounted across the permission check and the dashboard's first render. */
export function WorkspaceTransition({ children }: React.PropsWithChildren) {
  const location = useLocation();
  const [opening, setOpening] = useState(() => Boolean(location.state?.openingWorkspace));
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
