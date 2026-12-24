import React, { useEffect, useState } from 'react';
import { Modal, theme } from 'antd';
import { SavedEntrySheet } from '../fastSheet/SavedEntrySheet';
import EntryDetail from './EntryDetail';

export interface ProductionEntryDetailModalProps {
  open: boolean;
  entryId: string | null;
  onClose: () => void;
  onEdit?: (entryId: string) => void;
  onDeleted?: () => void;
}

/** Above the entry wizard, which opens it too. */
const LAYER = 65000;

/**
 * View of one production entry: the 2028 sheet first, and from there the full
 * record with route, stock movements, coil QR and Delete.
 */
export const ProductionEntryDetailModal: React.FC<ProductionEntryDetailModalProps> = ({
  open,
  entryId,
  onClose,
  onEdit,
  onDeleted,
}) => {
  const { token } = theme.useToken();
  const [full, setFull] = useState(false);
  useEffect(() => setFull(false), [open, entryId]);
  if (!open || !entryId) return null;
  if (!full) {
    return <SavedEntrySheet key={entryId} mode="view" entryId={entryId} zIndex={LAYER} onClose={onClose} onEdit={onEdit} onFull={() => setFull(true)} />;
  }

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width="96vw"
      zIndex={LAYER}
      wrapClassName="erp-draggable-modal-wrap erp-production-detail-wrap"
      closable={false}
      style={{ maxWidth: 1520, paddingBottom: 0 }}
      styles={{
        content: { padding: 0, overflow: 'hidden', borderRadius: token.borderRadiusLG },
        body: { maxHeight: '94dvh', overflowY: 'auto', background: token.colorBgLayout },
      }}
      destroyOnClose
      centered
      className="erp-entry-detail-modal"
    >
      {/* Opting out of the global controls must keep the detail window above the wizard mask. */}
      <style>{`
        .erp-draggable-modal-wrap.erp-production-detail-wrap { z-index: 65000 !important; pointer-events: auto; }
      `}</style>
      <EntryDetail
        id={entryId}
        isModal={true}
        onClose={onClose}
        onEdit={onEdit}
        onDeleted={onDeleted}
      />
    </Modal>
  );
};

export default ProductionEntryDetailModal;
