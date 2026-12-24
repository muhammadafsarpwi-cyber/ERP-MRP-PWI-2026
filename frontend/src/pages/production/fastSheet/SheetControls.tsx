import React from 'react';
import { InputNumber, Select, type InputNumberProps } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { nameCode } from '../../../components/sales/SheetGuide';
import { formatDecimalInput } from '../../../utils/numberFormat';
import { productionUnit } from '../entries/ScrapEntryWarnings';
import { isCounted, kgOf, quantityOf, type Amount, type Choice, type SheetItem } from './fastSheet.util';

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
    precision={precision ?? (isCounted(unit) ? 0 : 2)}
    formatter={(value, info) => formatDecimalInput(value, info)}
    {...props}
  />
);

/** The box that only shows what the other one converts to. */
const CONVERTED = { readOnly: true, tabIndex: -1, placeholder: '—' };

/**
 * An amount by weight and in the item's own unit, side by side: one box is typed in, the other is read-only and follows it.
 * The own unit is what gets saved. An item counted in KG has nothing to convert, so it gets one box.
 */
export const AmountInput: React.FC<{
  label: string; unit: string; byWeight: boolean; perUnit: number; value: Amount;
  /** The item is not selected yet. Only the figure that was entered shows, as its conversion is not known. */
  itemOpen?: boolean;
  onChange: (amount: Amount) => void;
}> = ({ label, unit, byWeight, perUnit, value: { quantity, kg = null }, itemOpen, onChange }) => {
  const weight = kg ?? (itemOpen || quantity === null || !perUnit ? null : kgOf(quantity, perUnit));
  const own = itemOpen && kg !== null ? null : quantity;
  const box = (name: string, typed: boolean, shown: number | null, input: React.ReactNode) => (
    <span className="fx-qty fx-unit-box" data-fill={typed ? fillOf(quantity && shown) : undefined} data-converted={!typed || undefined}>
      {input}
      <small aria-hidden="true">{name}</small>
    </span>
  );
  return (
    <>
      {productionUnit(unit) !== 'KG' && box('KG', byWeight, weight,
        <QuantityInput aria-label={`${label} in KG`} precision={4} value={weight}
          // Grams count here: the usual 2 decimals would move the metres or pieces.
          formatter={(value, info) => (info.userTyping ? info.input : value === undefined || String(value) === '' ? '' : String(Number(value)))}
          onChange={(typed) => onChange({ kg: typed, quantity: typed === null ? null : quantityOf(typed, perUnit, unit) })}
          {...(byWeight ? {} : CONVERTED)} />)}
      {box(unit, !byWeight, own,
        <QuantityInput aria-label={`${label} in ${unit}`} unit={unit} value={own}
          onChange={(typed) => onChange({ quantity: typed, kg: null })}
          {...(byWeight ? CONVERTED : {})} />)}
    </>
  );
};
