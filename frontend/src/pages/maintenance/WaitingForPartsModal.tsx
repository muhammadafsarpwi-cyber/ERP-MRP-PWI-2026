import React, { useEffect, useState } from 'react';
import { App as AntApp, Modal } from 'antd';
import { errorText, type JobCard } from './jobCards.types';
import { EMPTY_PART_REQUEST, holdForPart, PartRequestFields, partRequestError } from './partRequest';

/** Requests a part and holds the job card until it arrives. Stays open with its entries when the save fails. */
export const WaitingForPartsModal: React.FC<{
  open: boolean;
  card: JobCard;
  onClose: () => void;
  onSaved: () => void;
}> = ({ open, card, onClose, onSaved }) => {
  const { message } = AntApp.useApp();
  const [request, setRequest] = useState(EMPTY_PART_REQUEST);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) { setRequest(EMPTY_PART_REQUEST); setError(''); }
  }, [open]);

  const save = async () => {
    const missing = partRequestError(request);
    setError(missing);
    if (missing) return;
    setSaving(true);
    try {
      await holdForPart(card.id, request);
    } catch (e) {
      setError(errorText(e));
      return;
    } finally {
      setSaving(false);
    }
    message.success(`Job Card ${card.jobCardNo} is waiting for "${request.partName.trim()}".`);
    onClose();
    onSaved();
  };

  return (
    <Modal
      title={`Wait for Parts: Job Card ${card.jobCardNo}`}
      open={open}
      width={680}
      maskClosable={false}
      destroyOnClose
      okText="Put on Hold"
      confirmLoading={saving}
      cancelButtonProps={{ disabled: saving }}
      onOk={() => void save()}
      onCancel={() => { if (!saving) onClose(); }}
    >
      <PartRequestFields
        value={request}
        onChange={(next) => { setRequest(next); setError(''); }}
        divisionId={card.divisionId || card.machine?.divisionId}
        error={error}
      />
    </Modal>
  );
};
