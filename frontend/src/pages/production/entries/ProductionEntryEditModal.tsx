import React, { useEffect, useState } from 'react';
import { Modal, Grid, theme } from 'antd';
import { SavedEntrySheet } from '../fastSheet/SavedEntrySheet';
import EntryForm from './EntryForm';
import { entrySheetVars } from './entrySheet';
import type { EntryContextParams } from './entryDockStore';

export interface ProductionEntryEditModalProps {
  open: boolean;
  mode?: 'create' | 'edit';
  entryId?: string | null;
  modalParams?: EntryContextParams | null;
  onClose: () => void;
  onSuccess?: () => void;
  /** Layer of the edit sheet, for a caller that is a high window itself. */
  zIndex?: number;
  /** Opens the full entry form elsewhere. By default it opens here, in place of the sheet. */
  onFullForm?: (entryId: string) => void;
}

/**
 * Enterprise In-Modal Dual-Pane Dialog for Daily Production Entries.
 * - Mode 'edit': The 2028 sheet with the figures of the shift. Its "Full entry form" opens the form below,
 *   which also changes the manufactured item, machine, date, shift and warehouses.
 * - Mode 'create': Pre-populates selected machine, date, shift, division/department and opens dual-pane entry form.
 * - Left Pane: Operational inputs (Item, Wire Size, Warehouses IN/OUT, Quantities, Scrap KG, Running Hours, Downtime).
 * - Right Pane: Live production, target analysis, and inventory reconciliation impacts.
 * - Fully responsive on mobile, tablets, and wide screens.
 * - 100% theme-aligned with dark/light glassmorphic styling.
 */
export const ProductionEntryEditModal: React.FC<ProductionEntryEditModalProps> = ({
  open,
  mode = 'edit',
  entryId,
  modalParams,
  onClose,
  onSuccess,
  zIndex = 2400,
  onFullForm,
}) => {
  const { token } = theme.useToken();
  const [full, setFull] = useState(false);
  useEffect(() => setFull(false), [open, entryId]);
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;

  if (!open) return null;
  if (mode === 'edit' && !entryId) return null;
  if (mode === 'edit' && !full) {
    return (
      <SavedEntrySheet
        key={entryId!} mode="edit" entryId={entryId!} zIndex={zIndex} onClose={onClose}
        onFull={() => (onFullForm ? onFullForm(entryId!) : setFull(true))}
        onSaved={() => { onClose(); onSuccess?.(); }}
      />
    );
  }

  const effectiveModalParams: EntryContextParams = modalParams || (entryId ? { entryId } : ({} as EntryContextParams));

  return (
    <Modal
      open={open}
      className="entry-sheet-dialog"
      zIndex={zIndex}
      centered={!isMobile}
      width={isMobile ? '100vw' : '96vw'}
      style={
        isMobile
          ? { ...entrySheetVars(token), maxWidth: '100vw', width: '100vw', top: 0, left: 0, margin: 0, padding: 0, height: '100vh' }
          : { ...entrySheetVars(token), maxWidth: 1560, top: 20 }
      }
      styles={{
        body: {
          padding: isMobile ? '6px 6px' : '8px 12px',
          maxHeight: isMobile ? '100vh' : 'calc(92vh - 60px)',
          height: isMobile ? '100vh' : undefined,
          borderRadius: isMobile ? 0 : undefined,
          overflowY: 'auto',
        },
      }}
      destroyOnHidden
      footer={null}
      onCancel={onClose}
      closable={true}
    >
      <EntryForm
        mode={mode}
        isModal={true}
        modalParams={effectiveModalParams}
        showLinkedDetails={true}
        onCloseModal={() => {
          onClose();
          onSuccess?.();
        }}
      />
    </Modal>
  );
};

export default ProductionEntryEditModal;
