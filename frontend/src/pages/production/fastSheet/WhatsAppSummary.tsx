import React, { useState } from 'react';
import { App } from 'antd';
import { WhatsAppOutlined } from '@ant-design/icons';
import { formatApiError } from '../../../utils/apiError';
import type { DailyProductionReport, ReportRowSource } from '../entries/dailyProductionReport';
import { DirectorSummaryWhatsAppModal } from '../entries/DirectorSummaryWhatsAppModal';
import type { useLookups } from '../entries/lookups';
import { shiftReport, type ShiftScope } from './shiftSummary.util';
import { FxButton } from './SheetControls';

interface Props {
  scope: ShiftScope | null;
  lookups: ReturnType<typeof useLookups>;
  /** Figures of the sheet that are not posted yet. They are added to what the shift already has. */
  drafts?: () => ReportRowSource[];
  disabled?: boolean;
}

/** Opens the message of one shift, read from the register at that moment. */
export const WhatsAppSummaryButton: React.FC<Props> = ({ scope, lookups, drafts, disabled }) => {
  const { message } = App.useApp();
  const [reading, setReading] = useState(false);
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<{ model: DailyProductionReport; unposted: number } | null>(null);

  const operatorName = (name?: string) => {
    const employee = lookups.hrEmployees.find((e) => e.id === name || e.employeeCode === name);
    return employee ? lookups.employeeFullName(employee) : name || '—';
  };
  const show = async () => {
    if (!scope) return;
    setReading(true);
    try {
      const rows = drafts?.() ?? [];
      const model = await shiftReport(scope, lookups.shifts, operatorName, rows);
      if (!model) { message.info('Nothing is posted for this shift yet.'); return; }
      setReport({ model, unposted: rows.length });
      setOpen(true);
    } catch (err) {
      message.error(formatApiError(err, 'The entries of this shift could not be read. Try again.'));
    } finally {
      setReading(false);
    }
  };

  return (
    <>
      <FxButton icon={<WhatsAppOutlined />} busy={reading} disabled={disabled || !scope} onClick={() => void show()}>WhatsApp Summary</FxButton>
      <DirectorSummaryWhatsAppModal
        shift open={open} onClose={() => setOpen(false)} reportModel={report?.model ?? null}
        note={report?.unposted ? 'This message includes figures from the sheet that are not posted yet. Post them first if the numbers can still change.' : undefined}
      />
    </>
  );
};
