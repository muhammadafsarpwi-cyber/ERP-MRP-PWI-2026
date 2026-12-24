import React, { useMemo, useState } from 'react';
import { AutoComplete, Input, Popover, theme } from 'antd';
import { CheckOutlined, ClockCircleOutlined, CloseOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { formatNumber } from '../../../utils/numberFormat';
import { DowntimeReasonSelect } from '../entries/DowntimeReasonSelect';
import { fastSheetVars } from './fastSheetTheme';
import {
  MAX_DOWNTIMES, MAX_REJECTIONS, inUnit, ownDowntime, rejectedQuantity, rejectionCategories,
  type DowntimeLine, type Hours, type MachineRow, type RejectionLine,
} from './fastSheet.util';
import { AmountInput, FxButton, QuantityInput, UnitToggle, amountText, fillOf } from './SheetControls';

interface Props {
  code: string;
  row: MachineRow;
  onChange: (patch: Partial<MachineRow>) => void;
}

const replaceAt = <T,>(rows: T[], index: number, patch: Partial<T>) => rows.map((r, i) => (i === index ? { ...r, ...patch } : r));

/** Escape leaves the popover only. Without this it would also reach the dialog the sheet is in. */
const closeOnEscape = (close: () => void) => (event: React.KeyboardEvent) => {
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  close();
};

const SheetPopover: React.FC<{
  open: boolean; onOpenChange: (open: boolean) => void; content: React.ReactNode; children: React.ReactNode;
}> = ({ children, ...props }) => {
  const { token } = theme.useToken();
  return (
    <Popover {...props} trigger="click" placement="bottom" arrow={false} destroyOnHidden
      classNames={{ root: 'fx-pop' }} styles={{ root: fastSheetVars(token) }}>
      {children}
    </Popover>
  );
};

export const RejectionPopover: React.FC<Props & {
  unit: string; mainItem: string; processScrap: boolean;
  /** KG per metre of the main item. With it the rejection can be typed by weight. */
  perMetre: number;
  /** Spiral records its rejected PVC here, where other stages have process scrap. */
  pvc: boolean;
}> = ({ code, row, unit, mainItem, processScrap, perMetre, pvc, onChange }) => {
  const [open, setOpen] = useState(false);
  const categories = useMemo(() => rejectionCategories().map((value) => ({ value })), []);
  const total = rejectedQuantity(row);
  const pvcKg = row.pvcRejectionKg ?? 0;
  const byWeight = perMetre > 0 && row.rejectionUnit === 'KG';
  const recorded = total > 0 || pvcKg > 0 || row.noRejection;
  const summary = total > 0 ? `${formatNumber(total)} ${unit}` : pvcKg > 0 ? `PVC ${formatNumber(pvcKg)} KG` : row.noRejection ? 'None' : 'Rejection';

  const toggle = (next: boolean) => {
    setOpen(next);
    if (next && !row.rejections.length && !row.noRejection) onChange({ rejections: [{ category: '', quantity: null }] });
    // A line nobody filled in is not a rejection.
    if (!next) onChange({ rejections: row.rejections.filter((r) => r.category.trim() || r.quantity || r.kg) });
  };
  const setLines = (rejections: RejectionLine[]) => onChange({ rejections, noRejection: false });

  const content = (
    <div className="fx-pop-body" role="group" aria-label={`Rejection on ${code}`} onKeyDown={closeOnEscape(() => toggle(false))}>
      <div className="fx-pop-head">
        <h3 className="fx-heading">Rejection on {code}</h3>
        {perMetre > 0 && (
          <UnitToggle label="Unit of the rejection" value={row.rejectionUnit}
            onChange={(rejectionUnit) => onChange({ rejectionUnit, rejections: row.rejections.map((r) => inUnit(r, rejectionUnit, perMetre)) })} />
        )}
        <p className="fx-note">
          Up to {MAX_REJECTIONS} categories, in {byWeight ? 'KG' : unit}.{perMetre > 0 && ` 1 M = ${perMetre} KG.`}
          {row.lines.length > 1 && ` Recorded against ${mainItem}.`}
        </p>
      </div>
      {row.rejections.map((line, i) => (
        // eslint-disable-next-line react/no-array-index-key
        <div className="fx-pop-line" key={i}>
          <span data-fill={fillOf(line.category.trim())}>
            <AutoComplete
              aria-label={`Rejection category ${i + 1}`} placeholder="Category" value={line.category || undefined} options={categories} maxLength={100}
              filterOption={(text, option) => String(option?.value).toLowerCase().includes(text.trim().toLowerCase())}
              onChange={(category) => setLines(replaceAt(row.rejections, i, { category: category ?? '' }))}
            />
          </span>
          <span className="fx-qty" data-fill={fillOf(line.quantity)}>
            <AmountInput label={`Rejected quantity ${i + 1}`} unit={unit} perMetre={perMetre} byWeight={byWeight} value={line}
              onChange={(amount) => setLines(replaceAt(row.rejections, i, amount))} />
          </span>
          <button type="button" className="fx-icon-btn" aria-label={`Remove rejection ${i + 1}`}
            onClick={() => setLines(row.rejections.filter((_, n) => n !== i))}>
            <DeleteOutlined />
          </button>
          {amountText(line, byWeight, perMetre) && <span className="fx-note fx-pop-sum">{amountText(line, byWeight, perMetre)}</span>}
        </div>
      ))}
      {row.noRejection && <p className="fx-note fx-good"><CheckOutlined /> Confirmed: no rejection on this machine.</p>}
      <div>
        <FxButton size="small" tone="error" icon={<PlusOutlined />} disabled={row.rejections.length >= MAX_REJECTIONS}
          onClick={() => setLines([...row.rejections, { category: '', quantity: null }])}>
          Add category
        </FxButton>
      </div>
      {processScrap && (
        <label className="fx-pop-line">
          <span>Process scrap (KG), optional</span>
          <span className="fx-qty">
            <QuantityInput aria-label="Process scrap in KG" placeholder="KG" precision={2} value={row.processScrapKg}
              onChange={(processScrapKg) => onChange({ processScrapKg })} />
          </span>
        </label>
      )}
      {pvc && (
        <label className="fx-pop-line">
          <span>PVC Rejection (KG), optional</span>
          <span className="fx-qty">
            <QuantityInput aria-label="PVC Rejection in KG" placeholder="KG" precision={2} value={row.pvcRejectionKg}
              onChange={(kg) => onChange({ pvcRejectionKg: kg, noRejection: row.noRejection && !kg })} />
          </span>
        </label>
      )}
      <div className="fx-pop-foot">
        <FxButton tone="slate" onClick={() => { onChange({ rejections: [], noRejection: true, pvcRejectionKg: null }); setOpen(false); }}>No rejection</FxButton>
        <FxButton onClick={() => toggle(false)}>Done</FxButton>
      </div>
    </div>
  );

  return (
    <SheetPopover open={open} onOpenChange={toggle} content={content}>
      <FxButton tone={row.noRejection ? 'success' : 'error'} icon={row.noRejection ? <CheckOutlined /> : <CloseOutlined />} aria-expanded={open}
        aria-label={`Rejection on ${code}: ${recorded ? summary : 'not recorded'}`}>
        {summary}
      </FxButton>
    </SheetPopover>
  );
};

export const DowntimePopover: React.FC<Props & {
  hours: Hours; commonReason?: string; reasons: Array<{ id: string; name: string; code?: string }>;
  /** False where the remarks have their own field, or are not for typing. */
  withRemarks?: boolean;
}> = ({ code, row, hours, commonReason, reasons, withRemarks = true, onChange }) => {
  const [open, setOpen] = useState(false);
  const own = ownDowntime(row);
  const total = own + hours.common;
  const summary = total > 0 ? `${formatNumber(total)} min` : withRemarks && row.remarks.trim() ? 'Reason noted' : 'Downtime';

  const toggle = (next: boolean) => {
    setOpen(next);
    if (next && !row.downtimes.length) onChange({ downtimes: [{ minutes: null }] });
    if (!next) onChange({ downtimes: row.downtimes.filter((d) => d.reason || d.minutes) });
  };
  const setLines = (downtimes: DowntimeLine[]) => onChange({ downtimes });
  /** Gives the last line whatever is left of the shift. */
  const fillShift = () => {
    const lines: DowntimeLine[] = row.downtimes.length ? row.downtimes : [{ minutes: null }];
    const last = lines.length - 1;
    const left = Math.max(0, Math.min(hours.limit, hours.shift) - hours.common - (own - (lines[last].minutes ?? 0)));
    setLines(replaceAt(lines, last, { minutes: left }));
  };

  const content = (
    <div className="fx-pop-body" role="group" aria-label={`Downtime on ${code}`} onKeyDown={closeOnEscape(() => toggle(false))}>
      <div>
        <h3 className="fx-heading">Downtime on {code}</h3>
        <p className="fx-note">In minutes. The target is reduced for the time the machine was stopped.</p>
      </div>
      {hours.common > 0 && (
        <div className="fx-pop-fixed">
          <span>{commonReason} (all machines)</span>
          <strong>{formatNumber(hours.common)} min</strong>
        </div>
      )}
      {row.downtimes.map((line, i) => (
        // eslint-disable-next-line react/no-array-index-key
        <div className="fx-pop-line" key={i}>
          <span data-fill={fillOf(line.reason)}>
            <DowntimeReasonSelect lookups={reasons} placeholder="Reason" value={line.reason}
              onChange={(reason) => setLines(replaceAt(row.downtimes, i, { reason }))} />
          </span>
          <span className="fx-qty" data-fill={fillOf(line.minutes)}>
            <QuantityInput aria-label={`Downtime minutes ${i + 1}`} placeholder="Minutes" precision={0} value={line.minutes}
              onChange={(minutes) => setLines(replaceAt(row.downtimes, i, { minutes }))} />
          </span>
          <button type="button" className="fx-icon-btn" aria-label={`Remove downtime ${i + 1}`}
            onClick={() => setLines(row.downtimes.filter((_, n) => n !== i))}>
            <DeleteOutlined />
          </button>
        </div>
      ))}
      <div className="fx-bar">
        <FxButton size="small" tone="warning" icon={<PlusOutlined />} disabled={row.downtimes.length >= MAX_DOWNTIMES}
          onClick={() => setLines([...row.downtimes, { minutes: null }])}>
          Add downtime
        </FxButton>
        <FxButton size="small" tone="slate" onClick={fillShift}>Down for the rest of the shift</FxButton>
      </div>
      {withRemarks && (
        <label>
          <span className="fx-label">Reason for low output or other remarks</span>
          <Input.TextArea rows={2} maxLength={500} value={row.remarks} onChange={(e) => onChange({ remarks: e.target.value })} />
        </label>
      )}
      <div className="fx-pop-foot">
        <strong style={{ marginRight: 'auto', alignSelf: 'center' }}>Total {formatNumber(total)} min</strong>
        <FxButton onClick={() => toggle(false)}>Done</FxButton>
      </div>
    </div>
  );

  return (
    <SheetPopover open={open} onOpenChange={toggle} content={content}>
      <FxButton tone="warning" icon={<ClockCircleOutlined />} aria-expanded={open} aria-label={`Downtime on ${code}: ${total > 0 ? summary : 'none'}`}>
        {summary}
      </FxButton>
    </SheetPopover>
  );
};
