import React, { useMemo, useState } from 'react';
import { AutoComplete, Input, Popover, theme } from 'antd';
import { CheckOutlined, ClockCircleOutlined, CloseOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { formatNumber } from '../../../utils/numberFormat';
import { DowntimeReasonSelect } from '../entries/DowntimeReasonSelect';
import { fastSheetVars } from './fastSheetTheme';
import {
  MAX_DOWNTIMES, MAX_REJECTIONS, kgOf, kgPerUnit, ownDowntime, rejectedQuantity, rejectionCategories, weigh, weightText,
  type DowntimeLine, type Hours, type ItemWeight, type MachineRow, type RejectionLine,
} from './fastSheet.util';
import { AmountInput, ChoiceSelect, FxButton, Pills, QuantityInput, fillOf } from './SheetControls';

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
  unit: string; processScrap: boolean;
  /** The items of the output lines, in their order. */
  items: Array<(ItemWeight & { name: string; itemCode: string }) | null | undefined>;
  /** The output line whose material is drawn for all rejection on the machine. */
  main?: number;
  /** Spiral records its rejected PVC here, where other stages have process scrap. */
  pvc: boolean;
}> = ({ code, row, unit, items, main = 0, processScrap, pvc, onChange }) => {
  const [open, setOpen] = useState(false);
  /** Rejection is mostly weighed, so KG comes first. It only changes how the amounts are shown and typed. */
  const [entry, setEntry] = useState<'KG' | 'UNIT'>('KG');
  const categories = useMemo(() => rejectionCategories().map((value) => ({ value })), []);
  const total = rejectedQuantity(row);
  const pvcKg = row.pvcRejectionKg ?? 0;
  const several = row.lines.length > 1;
  const weights = items.map((item) => kgPerUnit(unit, item));
  const canWeigh = weights.some((w) => w > 0);
  const recorded = total > 0 || pvcKg > 0 || row.noRejection;
  const summary = total > 0 ? `${formatNumber(total)} ${unit}` : pvcKg > 0 ? `PVC ${formatNumber(pvcKg)} KG` : row.noRejection ? 'None' : 'Rejection';

  /** The next category is mostly for the same item. The first one asks for it when the machine made several. */
  const emptyLine = (): RejectionLine => ({
    category: '', quantity: null, output: row.rejections[row.rejections.length - 1]?.output ?? (several ? undefined : 0),
  });
  const toggle = (next: boolean) => {
    setOpen(next);
    if (next && !row.rejections.length && !row.noRejection) onChange({ rejections: [emptyLine()] });
    // A line nobody filled in is not a rejection.
    if (!next) onChange({ rejections: row.rejections.filter((r) => r.category.trim() || r.quantity || r.kg) });
  };
  const setLines = (rejections: RejectionLine[]) => onChange({ rejections, noRejection: false });
  /** The figure in the box stays when the item changes, and what it converts to follows. */
  const pickItem = (index: number, output: number) => {
    const { kg: typed, ...line } = row.rejections[index];
    const perUnit = weights[line.output ?? 0];
    const shown = line.output === undefined || line.quantity === null ? null : kgOf(line.quantity, perUnit);
    const kg = entry === 'KG' && perUnit > 0 ? typed ?? shown : null;
    setLines(replaceAt(row.rejections, index, weigh({ ...line, output, kg }, unit, items[output])));
  };

  const content = (
    <div className="fx-pop-body" role="group" aria-label={`Rejection on ${code}`} onKeyDown={closeOnEscape(() => toggle(false))}>
      <div>
        <div className="fx-bar">
          <h3 className="fx-heading">Rejection on {code}</h3>
          {canWeigh && (
            <Pills label="Enter rejection in" size="small" value={entry} onChange={setEntry}
              options={[{ value: 'KG', label: 'KG', title: 'Enter the weight' }, { value: 'UNIT', label: unit, title: `Enter the quantity in ${unit}` }]} />
          )}
        </div>
        <p className="fx-note">
          Up to {MAX_REJECTIONS} categories{canWeigh ? '' : `, in ${unit}`}.
          {several && ` Select the item of each one${canWeigh ? ': its own weight is used' : ''}.`}
        </p>
      </div>
      {row.rejections.map((line, i) => {
        const item = items[line.output ?? 0];
        const perUnit = weights[line.output ?? 0] ?? 0;
        const byWeight = entry === 'KG' && perUnit > 0;
        const unpicked = several && line.output === undefined;
        const converted = !byWeight ? weightText(line.quantity, unit, item) : line.quantity === null ? null : `= ${formatNumber(line.quantity)} ${unit}`;
        const rate = perUnit > 0 ? `1 ${unit} = ${Number(perUnit.toFixed(6))} KG` : canWeigh && item ? `No weight in Item Master, so enter ${unit}.` : null;
        return (
        // eslint-disable-next-line react/no-array-index-key
        <div className="fx-pop-line" key={i}>
          {several && (
            <span className="fx-pop-item" data-fill={fillOf(!unpicked)}>
              <ChoiceSelect label={`Item of rejection ${i + 1}`} placeholder="Select item" value={unpicked ? undefined : String(line.output)}
                options={items.flatMap((x, n) => (x ? [{ value: String(n), name: `Item ${n + 1}: ${x.name}`, code: x.itemCode }] : []))}
                onChange={(output) => pickItem(i, Number(output))} />
            </span>
          )}
          <span data-fill={fillOf(line.category.trim())}>
            <AutoComplete
              aria-label={`Rejection category ${i + 1}`} placeholder="Category" value={line.category || undefined} options={categories} maxLength={100}
              filterOption={(text, option) => String(option?.value).toLowerCase().includes(text.trim().toLowerCase())}
              onChange={(category) => setLines(replaceAt(row.rejections, i, { category: category ?? '' }))}
            />
          </span>
          <AmountInput label={`Rejected quantity ${i + 1}`} unit={unit} byWeight={byWeight} perUnit={perUnit} value={line}
            onChange={(amount) => setLines(replaceAt(row.rejections, i, amount))} />
          <button type="button" className="fx-icon-btn" aria-label={`Remove rejection ${i + 1}`}
            onClick={() => setLines(row.rejections.filter((_, n) => n !== i))}>
            <DeleteOutlined />
          </button>
          {!unpicked && (converted || rate) && (
            <span className="fx-note fx-pop-sum">{converted && <strong className="fx-converted">{converted}</strong>}{rate}</span>
          )}
        </div>
        );
      })}
      {row.noRejection && <p className="fx-note fx-good"><CheckOutlined /> Confirmed: no rejection on this machine.</p>}
      <div>
        <FxButton size="small" tone="error" icon={<PlusOutlined />} disabled={row.rejections.length >= MAX_REJECTIONS * row.lines.length}
          onClick={() => setLines([...row.rejections, emptyLine()])}>
          Add category
        </FxButton>
      </div>
      {several && row.rejections.some((r) => r.output !== undefined && r.output !== main) && (
        <p className="fx-note">
          Stock: the material of {items[main]?.name ?? 'the first item'} is used for all rejection on {code}. The items you select are saved in the remarks.
        </p>
      )}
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
      <label>
        <span className="fx-label">Rejection Remarks / Reason</span>
        <Input maxLength={200} placeholder="Overall reason or notes, optional" value={row.rejectionReason}
          onChange={(e) => onChange({ rejectionReason: e.target.value, noRejection: row.noRejection && !e.target.value.trim() })} />
      </label>
      <div className="fx-pop-foot">
        <FxButton tone="slate" onClick={() => { onChange({ rejections: [], noRejection: true, pvcRejectionKg: null, rejectionReason: '' }); setOpen(false); }}>No rejection</FxButton>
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
