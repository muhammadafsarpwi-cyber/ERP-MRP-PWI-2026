import React from 'react';
import { InputNumber, Select, type InputNumberProps } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { nameCode } from '../../../components/sales/SheetGuide';
import { formatDecimalInput, formatNumber } from '../../../utils/numberFormat';
import { metresOf, kgOf, type Amount, type Choice, type EntryUnit, type SheetItem } from './fastSheet.util';

type FxButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'primary' | 'slate' | 'success' | 'warning' | 'error';
  size?: 'small';
  icon?: React.ReactNode;
  busy?: boolean;
  /** The step's main action: it fills the dock on a phone. */
  main?: boolean;
};

/** Outlined at rest, solid only on hover and press. Forwards its ref so a Popover can anchor to it. */
export const FxButton = React.forwardRef<HTMLButtonElement, FxButtonProps>(
  ({ tone = 'primary', size, icon, busy, main, disabled, children, className, ...rest }, ref) => (
    <button
      {...rest} ref={ref} type="button" className={['fx-btn', className].filter(Boolean).join(' ')}
      data-tone={tone} data-size={size} data-main={main || undefined} disabled={disabled || busy} aria-busy={busy || undefined}
    >
      {(busy || icon) && <span className="fx-btn-icon" aria-hidden="true">{busy ? <LoadingOutlined /> : icon}</span>}
      {children}
    </button>
  ),
);
FxButton.displayName = 'FxButton';

interface PillsProps<T extends string> {
  label: string;
  options: Array<{ value: T; label: string; title?: string }>;
  value?: T;
  size?: 'small';
  disabled?: boolean;
  onChange: (value: T) => void;
}

export function Pills<T extends string>({ label, options, value, size, disabled, onChange }: PillsProps<T>) {
  return (
    <div role="group" aria-label={label} className="fx-pills" data-size={size}>
      {options.map((o) => (
        <button key={o.value} type="button" title={o.title} aria-pressed={o.value === value} disabled={disabled}
          onClick={() => { if (o.value !== value) onChange(o.value); }}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Name of a field, with a small count at its end when there is something to count. */
export const FieldLabel: React.FC<{ badge?: string; children: React.ReactNode }> = ({ badge, children }) => (
  <span className="fx-label" data-counted={badge ? true : undefined}>
    {children}{badge && <span className="fx-badge" data-tone="success">{badge}</span>}
  </span>
);

/** Marks a required field: soft red while empty, soft green once filled. Undefined leaves an optional field plain. */
export type Fill = 'empty' | 'filled' | undefined;
export const fillOf = (filled: unknown): Fill => (filled ? 'filled' : 'empty');

interface ChoiceSelectProps {
  label: string;
  placeholder: string;
  options: Choice[];
  /** Shown as the value while `options` does not hold it, e.g. before the list is loaded. */
  current?: Choice;
  value?: string;
  disabled?: boolean;
  empty?: string;
  onOpen?: () => void;
  onChange: (value: string) => void;
}

/** Picker for anything with a name and a code. When space is short the name is cut, never the code. */
export const ChoiceSelect: React.FC<ChoiceSelectProps> = ({ label, placeholder, options, current, value, disabled, empty, onOpen, onChange }) => (
  <Select
    aria-label={label} placeholder={placeholder} showSearch optionFilterProp="label" popupMatchSelectWidth={false}
    value={value} disabled={disabled} notFoundContent={empty}
    onChange={onChange} onOpenChange={(open) => { if (open) onOpen?.(); }}
    options={options.map((o) => ({ value: o.value, label: nameCode(o.name, o.code), note: o.note }))}
    labelRender={(selected) => {
      const picked = options.find((o) => o.value === selected.value) ?? current;
      return picked ? (
        <span className="fx-choice" title={nameCode(picked.name, picked.code)}>
          <span className="fx-choice-name">{picked.name}</span>{picked.code && <span>· [{picked.code}]</span>}
        </span>
      ) : selected.label;
    }}
    optionRender={(option) => (option.data.note
      ? <span className="fx-option"><span>{option.label}</span><span>{option.data.note}</span></span> : option.label)}
  />
);

/** Item picker: name first, then the code. */
export const ItemSelect: React.FC<{
  label: string; items: SheetItem[]; value?: string; disabled?: boolean; onChange: (itemId: string) => void;
}> = ({ items, ...props }) => (
  <ChoiceSelect {...props} placeholder="Select item" options={items.map((i) => ({ value: i.id, name: i.name, code: i.itemCode }))} />
);

/** Enter and the arrow keys walk down the output column of the grid, as in a spreadsheet. */
export const moveInColumn = (event: React.KeyboardEvent<HTMLInputElement>) => {
  const direction = event.key === 'Enter' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!direction) return;
  event.preventDefault();
  const input = event.target as HTMLInputElement;
  const inputs = Array.from(input.closest('.fx-grid')?.querySelectorAll<HTMLInputElement>('.fx-output input') ?? []);
  const next = inputs[inputs.indexOf(input) + direction];
  next?.focus();
  next?.select();
};

/** Quantity field without spinner arrows. Pieces are whole numbers. */
export const QuantityInput: React.FC<InputNumberProps<number> & { unit?: string }> = ({ unit, precision, ...props }) => (
  <InputNumber<number>
    min={0} controls={false} keyboard={false} inputMode="decimal" changeOnWheel={false}
    precision={precision ?? (/^(PCS|PC|NOS|EA)$/i.test(unit ?? '') ? 0 : 2)}
    formatter={(value, info) => formatDecimalInput(value, info)}
    {...props}
  />
);

interface AmountInputProps {
  label: string;
  /** The item's own unit. */
  unit: string;
  /** KG per metre. 0 while the item is not picked, or when it has none. */
  perMetre: number;
  /** Typed in KG and saved in metres. */
  byWeight: boolean;
  value: Amount;
  placeholder?: string;
  onChange: (amount: Amount) => void;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
}

/** Quantity of an item, typed in its own unit or by weight. */
export const AmountInput: React.FC<AmountInputProps> = ({ label, unit, perMetre, byWeight, value, placeholder, onChange, onKeyDown }) => (byWeight ? (
  <QuantityInput aria-label={`${label} in KG`} placeholder={placeholder ?? 'KG'} precision={4} onKeyDown={onKeyDown}
    value={value.kg ?? (value.quantity !== null && perMetre > 0 ? kgOf(value.quantity, perMetre) : null)}
    // Grams count here: the usual 2 decimals would move the metres.
    formatter={(kg, info) => (info.userTyping ? info.input : kg === undefined || String(kg) === '' ? '' : String(Number(kg)))}
    onChange={(kg) => onChange({ kg, quantity: kg !== null && perMetre > 0 ? metresOf(kg, perMetre) : null })} />
) : (
  <QuantityInput aria-label={label} placeholder={placeholder ?? unit} unit={unit} value={value.quantity} onKeyDown={onKeyDown}
    onChange={(quantity) => onChange({ quantity, kg: null })} />
));

/** The other side of what was typed: metres for a weight, weight for metres. */
export const amountText = ({ quantity, kg }: Amount, byWeight: boolean, perMetre: number) => (quantity === null || !(perMetre > 0)
  ? null : byWeight ? `= ${formatNumber(quantity)} M` : `= ${formatNumber(kg ?? kgOf(quantity, perMetre))} KG`);

export const UnitToggle: React.FC<{ label: string; value: EntryUnit; onChange: (unit: EntryUnit) => void }> = (props) => (
  <Pills {...props} size="small" options={[{ value: 'KG', label: 'KG', title: 'Enter the weight' }, { value: 'M', label: 'M', title: 'Enter the metres' }]} />
);
