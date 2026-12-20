import React, { createContext, useContext, useEffect, useState } from 'react';
import { Button, Modal, theme } from 'antd';

const SheetClose = createContext<(() => void) | undefined>(undefined);

/** Asks before a form sheet closes. The sheet's close button, Escape and SheetCancelButton all come through here. */
export function SheetCloseGuard({ open, onClose, children }: {
  open: boolean; onClose: () => void; children: (requestClose: () => void) => React.ReactNode;
}) {
  const { token } = theme.useToken();
  const [asking, setAsking] = useState(false);
  const requestClose = () => setAsking(true);
  const keepEditing = () => setAsking(false);
  // A save that finishes while the question is open closes the sheet itself.
  useEffect(() => { if (!open) setAsking(false); }, [open]);

  return <SheetClose.Provider value={requestClose}>
    {children(requestClose)}
    <Modal title="Close Form" open={open && asking} onCancel={keepEditing} centered width={420} zIndex={2500}
      footer={[
        <Button key="keep" autoFocus onClick={keepEditing}>Keep Editing</Button>,
        <Button key="discard" type="primary" danger onClick={() => { setAsking(false); onClose(); }}>Discard & Close</Button>,
      ]}>
      <span style={{ color: token.colorTextSecondary }}>
        Are you sure you want to close this form? Any unsaved entries will be lost.
      </span>
    </Modal>
  </SheetClose.Provider>;
}

/** The footer's Cancel button. It only works inside an EngineeringSheetModal. */
export function SheetCancelButton() {
  return <Button onClick={useContext(SheetClose)}>Cancel</Button>;
}
