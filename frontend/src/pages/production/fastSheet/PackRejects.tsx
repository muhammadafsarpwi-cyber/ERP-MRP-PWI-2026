import React, { useMemo } from 'react';
import { AutoComplete } from 'antd';
import { CloseOutlined, PlusOutlined } from '@ant-design/icons';
import { toNum } from '../../../utils/numberFormat';
import { noReject, rejectReasons, type Reject, type RejectPart } from './packReject.util';
import { ChoiceSelect, QuantityInput, fillOf } from './SheetControls';

/** Rejected pieces and their reason. Stock is kept per part, so a quantity also asks which part it was. */
export const PackRejects: React.FC<{
  /** Name of the batch, for screen readers. */
  label: string; parts: RejectPart[]; value: Reject[]; onChange: (rejects: Reject[]) => void;
}> = ({ label, parts, value, onChange }) => {
  const reasons = useMemo(() => rejectReasons().map(({ value: reason }) => ({ value: reason })), []);
  const lines = value.length ? value : [noReject()];
  const patch = (at: number, change: Partial<Reject>) => onChange(lines.map((line, i) => (i === at ? { ...line, ...change } : line)));
  const free = parts.filter((p) => !lines.some((l) => l.part === p.code));
  const last = lines[lines.length - 1];

  return (
    <div className="fx-rejects">
      {lines.map((line, i) => {
        const name = `${label} rejection${lines.length > 1 ? ` ${i + 1}` : ''}`;
        const some = toNum(line.pieces) > 0;
        const known = parts.some((p) => p.code === line.part);
        return (
          // eslint-disable-next-line react/no-array-index-key
          <div className="fx-reject" key={i}>
            <span className="fx-qty">
              <span className="fx-label">Rejected (PCS)</span>
              <QuantityInput aria-label={`${name} in PCS`} precision={0} max={10_000_000} value={line.pieces ?? 0}
                onFocus={(e) => e.target.select()} onChange={(pieces) => patch(i, { pieces: pieces ?? 0, ...(parts.length === 1 && { part: parts[0].code }) })} />
            </span>
            <span>
              <span className="fx-label">Reason</span>
              <AutoComplete aria-label={`${name} reason`} placeholder="Reason" value={line.reason} options={reasons} maxLength={100} popupMatchSelectWidth={false}
                filterOption={(text, option) => String(option?.value).toLowerCase().includes(text.trim().toLowerCase())}
                onChange={(reason) => patch(i, { reason: reason ?? '' })} />
            </span>
            {(some || lines.length > 1) && (
              <span className="fx-reject-part" data-fill={fillOf(known)}>
                <ChoiceSelect label={`${name} part`} placeholder="Which part was rejected?" value={known ? line.part : undefined}
                  options={parts.filter((p) => p.code === line.part || free.includes(p)).map((p) => ({ value: p.code, name: p.label, code: p.code }))}
                  onChange={(part) => patch(i, { part })} />
                {lines.length > 1 && (
                  <button type="button" className="fx-icon-btn" title="Remove this rejection" aria-label={`Remove ${name}`}
                    onClick={() => onChange(lines.filter((_, n) => n !== i))}><CloseOutlined /></button>
                )}
              </span>
            )}
          </div>
        );
      })}
      {toNum(last.pieces) > 0 && last.part && free.length > 0 && (
        <button type="button" className="fx-add-item" onClick={() => onChange([...lines, noReject()])}><PlusOutlined /> Another part</button>
      )}
    </div>
  );
};
