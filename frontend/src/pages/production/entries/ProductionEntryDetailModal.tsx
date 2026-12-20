import React from 'react';
import { Modal, theme } from 'antd';
import EntryDetail from './EntryDetail';

export interface ProductionEntryDetailModalProps {
  open: boolean;
  entryId: string | null;
  onClose: () => void;
  onEdit?: (entryId: string) => void;
  onDeleted?: () => void;
}

/**
 * Enterprise Production Entry Detail Modal
 * Opens full shift production entry breakdown in a classic, professional,
 * high-fidelity popup modal responsive on both laptop and mobile viewports.
 */
export const ProductionEntryDetailModal: React.FC<ProductionEntryDetailModalProps> = ({
  open,
  entryId,
  onClose,
  onEdit,
  onDeleted,
}) => {
  const { token } = theme.useToken();
  if (!open || !entryId) return null;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width="96vw"
      zIndex={65000}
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
