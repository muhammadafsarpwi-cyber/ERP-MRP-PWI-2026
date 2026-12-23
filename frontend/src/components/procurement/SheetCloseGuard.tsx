import React, { createContext, useContext, useEffect, useState } from 'react';
import { Button, Modal, theme } from 'antd';
import './EngineeringSheetForm.css';

const SheetClose = createContext<(() => void) | undefined>(undefined);

/** The "Close Form" question, shared by the engineering sheets and the job card windows. */
export function CloseFormDialog({ open, onKeep, onDiscard }: { open: boolean; onKeep: () => void; onDiscard: () => void }) {
  const { token } = theme.useToken();
  return <Modal title="Close Form" open={open} onCancel={onKeep} centered width={420} zIndex={2500}
    wrapClassName="erp-sheet-confirm-wrap sheet-close-guard"
    styles={{ wrapper: {
      '--guard-error': token.colorError,
      '--guard-surface': token.colorBgContainer,
      '--guard-solid-text': token.colorTextLightSolid,
    } as React.CSSProperties }}
    footer={<div className="sheet-close-actions">
      <Button autoFocus onClick={onKeep}>Keep Editing</Button>
      <Button danger className="sheet-discard" onClick={onDiscard}>Discard & Close</Button>
    </div>}>
    <span style={{ color: token.colorTextSecondary }}>
      Are you sure you want to close this form? Any unsaved entries will be lost.
    </span>
  </Modal>;
}

/** Asks before a form sheet closes. The sheet's close button, Escape and SheetCancelButton all come through here. */
export function SheetCloseGuard({ open, onClose, children }: {
  open: boolean; onClose: () => void; children: (requestClose: () => void) => React.ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const requestClose = () => setAsking(true);
  // A save that finishes while the question is open closes the sheet itself.
  useEffect(() => { if (!open) setAsking(false); }, [open]);

  return <SheetClose.Provider value={requestClose}>
    {children(requestClose)}
    <CloseFormDialog open={open && asking} onKeep={() => setAsking(false)}
      onDiscard={() => { setAsking(false); onClose(); }} />
  </SheetClose.Provider>;
}

/** The footer's Cancel button. It only works inside an EngineeringSheetModal. */
export function SheetCancelButton() {
  return <Button onClick={useContext(SheetClose)}>Cancel</Button>;
}
