import { accountLabel } from '../../utils/financeDisplay';
import React from 'react';
import { Button, Input, InputNumber, Select } from 'antd';
import { DeleteOutlined, PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { JournalLine } from '../shared';
import { formatPkr } from '../../utils/financeHelpers';
import { requiredClass } from './FinanceSheet';

const paisa = (value: unknown) => Math.round(Number(value || 0) * 100);

export function journalTotals(lines: JournalLine[]) {
  const debit = lines.reduce((sum, l) => sum + paisa(l.debit), 0);
  const credit = lines.reduce((sum, l) => sum + paisa(l.credit), 0);
  return { debit: debit / 100, credit: credit / 100, difference: (debit - credit) / 100, balanced: debit === credit && debit > 0 };
}

/** The first problem that stops a journal from being saved. The API applies the same rules. */
export function journalProblem(lines: JournalLine[]): string | undefined {
  const line = lines.findIndex(l => !l.accountId || (paisa(l.debit) <= 0 && paisa(l.credit) <= 0));
  if (line >= 0) return `Line ${line + 1} needs an account and a debit or credit amount`;
  const { balanced, difference } = journalTotals(lines);
  return balanced ? undefined : `Total debit and total credit differ by ${formatPkr(Math.abs(difference))}`;
}

interface Props {
  accounts: { id: string; accountCode: string; accountName: string; accountType?: string }[];
  value: JournalLine[];
  onChange: (lines: JournalLine[]) => void;
}

export function JournalLinesSheet({ accounts, value: lines, onChange }: Props) {
  const totals = journalTotals(lines);
  const options = accounts.map(a => ({ value: a.id, label: accountLabel(a) }));

  // A line holds a debit or a credit, never both.
  const patch = (key: string, change: Partial<JournalLine>) => onChange(lines.map(l => {
    if (l.key !== key) return l;
    const next = { ...l, ...change };
    if (Number(change.debit) > 0) next.credit = 0;
    if (Number(change.credit) > 0) next.debit = 0;
    return next;
  }));

  const balanceLastLine = () => {
    const rest = lines.slice(0, -1);
    const gap = journalTotals(rest).difference;
    onChange([...rest, { ...lines[lines.length - 1], debit: gap < 0 ? -gap : 0, credit: gap > 0 ? gap : 0 }]);
  };

  const amount = (line: JournalLine, side: 'debit' | 'credit', index: number) => {
    const own = Number(line[side]) > 0;
    const entered = Number(line.debit) > 0 || Number(line.credit) > 0;
    // The unused side of a completed line stays neutral.
    return <div className={own || !entered ? requiredClass(own) : undefined}>
      <span className="po-sheet-label">{side === 'debit' ? 'Debit (PKR)' : 'Credit (PKR)'}</span>
      <InputNumber aria-label={`Line ${index + 1} ${side}`} min={0} precision={2} controls={false} placeholder="0.00"
        value={line[side] || null} onChange={v => patch(line.key, { [side]: Number(v ?? 0) })} />
    </div>;
  };

  return <>
    <h3>Journal lines · {String(lines.length).padStart(2, '0')}</h3>
    <ol className="fin-lines">
      {lines.map((line, index) => <li key={line.key} className="fin-line">
        <span className="fin-line-number">{String(index + 1).padStart(2, '0')}</span>
        <div className={'fin-line-wide ' + requiredClass(!!line.accountId)}>
          <span className="po-sheet-label">Account</span>
          <Select popupMatchSelectWidth={false} aria-label={`Line ${index + 1} account`} showSearch optionFilterProp="label" placeholder="Select a ledger account"
            value={line.accountId} onChange={accountId => patch(line.key, { accountId })} options={options} />
        </div>
        <div className="fin-line-wide">
          <span className="po-sheet-label">Line narration</span>
          <Input aria-label={`Line ${index + 1} narration`} maxLength={500} placeholder="Optional"
            value={line.description} onChange={e => patch(line.key, { description: e.target.value })} />
        </div>
        {amount(line, 'debit', index)}
        {amount(line, 'credit', index)}
        <Button className="fin-line-remove" type="text" danger icon={<DeleteOutlined />} aria-label={`Remove line ${index + 1}`}
          disabled={lines.length <= 2} onClick={() => onChange(lines.filter(l => l.key !== line.key))} />
      </li>)}
    </ol>
    <div className="fin-line-actions">
      <Button icon={<PlusOutlined />}
        onClick={() => onChange([...lines, { key: String(Date.now() + Math.random()), debit: 0, credit: 0 }])}>Add line</Button>
      {totals.difference !== 0 && <Button icon={<ThunderboltOutlined />} onClick={balanceLastLine}>Balance last line</Button>}
    </div>
    <div className={'fin-tally ' + requiredClass(totals.balanced)} role="status">
      <div><span className="po-sheet-label">Total debit</span><strong>{formatPkr(totals.debit)}</strong></div>
      <div><span className="po-sheet-label">Total credit</span><strong>{formatPkr(totals.credit)}</strong></div>
      <div>
        <span className="po-sheet-label">{totals.balanced ? 'Status' : 'Difference'}</span>
        <strong className="fin-tally-result">{totals.balanced ? 'Balanced' : formatPkr(Math.abs(totals.difference))}</strong>
      </div>
    </div>
  </>;
}
