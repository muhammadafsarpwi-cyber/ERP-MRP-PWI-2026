import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, Skeleton, Switch, Tag, Tooltip, theme } from 'antd';
import type { GlobalToken } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  ExclamationCircleOutlined,
  TrophyOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';

// ===================== DATA =====================

/** One API result. `error` is set when it could not be read, so a missing figure never shows as zero. */
export interface Source<T> {
  data?: T;
  error?: string;
}

type DueStatus = 'OVERDUE' | 'DUE_7' | 'DUE_15';

interface DueRow {
  id: string;
  party: string;
  documentNo: string;
  kind: string;
  dueDate: string;
  dueStatus: DueStatus;
  currency: string;
  amount: number;
}

export interface SupplierCommitments {
  asOf: string;
  currencies: Array<{
    currency: string;
    openOrders: number;
    receivedNotBilled: number;
    unpaidInvoices: number;
    interDivision: number;
  }>;
  upcoming: Array<{
    id: string;
    type: 'PURCHASE_ORDER' | 'SUPPLIER_INVOICE';
    documentNo: string;
    supplierName: string;
    dueDate: string;
    dueStatus: DueStatus;
    currency: string;
    amount: number;
  }>;
}

interface MonthResult {
  month: string;
  revenue: number;
  costs: number;
  margin: number;
}

type ExpenseKey = 'RAW_MATERIALS' | 'PACKAGING' | 'MAINTENANCE_SPARES' | 'PAYROLL_ADMIN';

export interface PerformanceOverview {
  asOf: string;
  current: MonthResult;
  best: MonthResult | null;
  lastYear: MonthResult | null;
  costOfGoodsPosted: boolean;
  expenses: { from: string; to: string; total: number; buckets: Array<{ key: ExpenseKey; amount: number; share: number }> };
}

/** The parts of GET /finance/reports/ar used here. */
export interface ReceivablesReport {
  data?: Array<{
    customerName?: string;
    invoices?: Array<{ id: string; invoiceNo: string; dueOn?: string | null; currency?: string; balance: number }>;
  }>;
}

// ===================== FORMATTING =====================

const LEDGER_CURRENCY = 'PKR';
const CURRENCIES = [LEDGER_CURRENCY, 'USD', 'CNY'];

const money = (currency: string, value: number): string => {
  const rounded = Math.round(value);
  return `${rounded < 0 ? '−' : ''}${currency} ${Math.abs(rounded).toLocaleString('en-PK')}`;
};

const compact = (value: number): string =>
  value.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 });

const percent = (value: number): string => {
  if (value > 0 && value < 0.1) return '<0.1%';
  return `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
};

const day = (date: string): string => dayjs(date).format('DD/MM/YYYY');
const monthName = (month: string): string => dayjs(`${month}-01`).format('MMMM YYYY');
const pktToday = (): string => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });

/** One total per currency. Currencies are never added together. */
const totalsByCurrency = (rows: Array<{ currency: string; amount: number }>): Array<[string, number]> => {
  const totals = new Map<string, number>();
  rows.forEach((r) => totals.set(r.currency, (totals.get(r.currency) || 0) + r.amount));
  return Array.from(totals);
};

/** Every unpaid customer invoice, as one formatted total per currency. */
export const receivableTotals = (report: ReceivablesReport): string[] => {
  const totals = totalsByCurrency((report.data ?? []).flatMap((c) => (c.invoices ?? []).map((inv) => ({
    currency: inv.currency || LEDGER_CURRENCY,
    amount: Number(inv.balance) || 0,
  }))));
  return totals.length > 0 ? totals.map(([currency, total]) => money(currency, total)) : [money(LEDGER_CURRENCY, 0)];
};

// ===================== SHARED PIECES =====================

const cardCss = (token: GlobalToken): string => `
  .fo-card.ant-card {
    height: 100%;
    background: linear-gradient(165deg,
      color-mix(in srgb, ${token.colorPrimary} 6%, ${token.colorBgContainer}),
      ${token.colorBgContainer} 42%);
    border-color: color-mix(in srgb, ${token.colorPrimary} 14%, ${token.colorBorderSecondary});
    box-shadow: ${token.boxShadowTertiary};
    font-variant-numeric: tabular-nums;
  }
  .fo-card > .ant-card-head { border-bottom: 0; padding-top: ${token.paddingSM}px; }
  .fo-card > .ant-card-head .ant-card-head-wrapper { flex-wrap: wrap; row-gap: ${token.marginXS}px; }
  .fo-card > .ant-card-head .ant-card-head-title { white-space: normal; font-weight: 700; }
  .fo-card > .ant-card-body { padding-top: ${token.paddingXS}px; }
  .fo-label {
    color: ${token.colorTextSecondary};
    font-size: ${token.fontSizeSM}px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }
  .fo-note { color: ${token.colorTextSecondary}; font-size: ${token.fontSizeSM}px; margin: 0; }
  .fo-hero {
    color: ${token.colorText};
    font-size: clamp(${token.fontSizeHeading3}px, 3vw, ${token.fontSizeHeading1}px);
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.2;
  }
  .fo-line { display: flex; align-items: baseline; justify-content: space-between; gap: ${token.marginSM}px; flex-wrap: wrap; }
  .fo-value { color: ${token.colorText}; font-weight: 700; white-space: nowrap; }
  .fo-track {
    position: relative;
    height: 10px;
    margin-top: ${token.marginXXS}px;
    border-radius: 4px;
    background: ${token.colorFillTertiary};
    overflow: hidden;
  }
  .fo-track[data-thin='true'] { height: 5px; }
  .fo-track > span {
    position: absolute;
    inset-block: 0;
    min-width: 2px;
    border-radius: 4px;
    transition: left ${token.motionDurationSlow}, width ${token.motionDurationSlow};
  }
  .fo-pill-track {
    display: inline-flex;
    gap: ${token.marginXXS}px;
    padding: ${token.paddingXXS}px;
    border: 1px solid ${token.colorBorder};
    border-radius: 22px;
    background: ${token.colorFillAlter};
    white-space: nowrap;
  }
  .fo-pill-track > button {
    min-height: 34px;
    padding: 6px ${token.paddingSM}px;
    border: 1px solid ${token.colorBorder};
    border-radius: 999px;
    background: ${token.colorBgContainer};
    color: ${token.colorText};
    font: inherit;
    font-size: ${token.fontSizeSM}px;
    font-weight: 600;
    cursor: pointer;
    transition: background ${token.motionDurationFast}, border-color ${token.motionDurationFast};
  }
  .fo-pill-track > button[aria-pressed='true'] {
    background: ${token.colorPrimary};
    border-color: ${token.colorPrimary};
    color: ${token.colorTextLightSolid};
    font-weight: 700;
    box-shadow: ${token.boxShadowSecondary};
  }
  .fo-pill-track > button[aria-pressed='false']:hover {
    background: ${token.colorPrimaryBg};
    border-color: ${token.colorPrimaryHover};
    color: ${token.colorPrimaryText};
  }
  .fo-pill-track > button:focus-visible, .fo-scroll:focus-visible, .fo-tile:focus-visible {
    outline: 2px solid ${token.colorPrimary};
    outline-offset: 2px;
  }
  .fo-tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: ${token.marginSM}px; }
  .fo-tile {
    padding: ${token.paddingSM}px;
    border: 1px solid ${token.colorBorderSecondary};
    border-radius: ${token.borderRadiusLG}px;
    background: color-mix(in srgb, ${token.colorBgContainer} 70%, transparent);
    transition: border-color ${token.motionDurationFast};
  }
  .fo-due { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: ${token.marginLG}px; }
  .fo-scroll { max-height: 336px; overflow-y: auto; margin: 0; padding: 0; list-style: none; }
  .fo-scroll > li { padding-block: ${token.paddingSM}px; border-top: 1px solid ${token.colorBorderSecondary}; }
  .fo-party { color: ${token.colorText}; font-weight: 600; min-width: 0; overflow-wrap: anywhere; flex: 1 1 140px; }
  @media (prefers-reduced-motion: reduce) {
    .fo-track > span, .fo-tile, .fo-pill-track > button { transition: none; }
  }
`;

function PillTrack<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: Array<{ key: T; label: string }>;
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="fo-pill-track">
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={value === o.key} onClick={() => onChange(o.key)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const Unavailable: React.FC<{ message: string; onRetry: () => void }> = ({ message, onRetry }) => (
  <div role="status">
    <p className="fo-note" style={{ marginBottom: 12 }}>{message}</p>
    <Button size="small" onClick={onRetry}>Try again</Button>
  </div>
);

// ===================== 1. NET AVAILABLE WORKING CAPITAL =====================

interface CardProps {
  onRetry: () => void;
  onOpen: (path: string) => void;
}

export const WorkingCapitalCard: React.FC<CardProps & {
  /** Ledger cash and bank balance, in PKR. */
  cash: Source<number>;
  commitments: Source<SupplierCommitments>;
}> = ({ cash, commitments, onRetry, onOpen }) => {
  const { token } = theme.useToken();
  const [currency, setCurrency] = useState(LEDGER_CURRENCY);

  const rows = commitments.data?.currencies ?? [];
  const options = Array.from(new Set([...CURRENCIES, ...rows.map((r) => r.currency)]));
  const error = cash.error || commitments.error;
  const ready = cash.data !== undefined && commitments.data !== undefined;

  const renderBody = () => {
    if (error) return <Unavailable message={error} onRetry={onRetry} />;
    if (!ready) return <Skeleton active paragraph={{ rows: 6 }} />;

    const owed = rows.find((r) => r.currency === currency);
    // The ledger keeps every account in PKR, so cash only ever offsets PKR commitments.
    const isLedgerCurrency = currency === LEDGER_CURRENCY;
    const cashValue = isLedgerCurrency ? cash.data! : 0;
    const deductions = [
      { label: 'Open supplier orders', value: owed?.openOrders ?? 0 },
      { label: 'Unpaid payables: goods received, not billed', value: owed?.receivedNotBilled ?? 0 },
      { label: 'Unpaid payables: supplier invoices', value: owed?.unpaidInvoices ?? 0 },
    ];
    const committed = deductions.reduce((sum, d) => sum + d.value, 0);
    if (!isLedgerCurrency && committed === 0) {
      return <p className="fo-note">No open supplier orders or unpaid payables in {currency}.</p>;
    }

    const net = cashValue - committed;
    let running = cashValue;
    const steps = [
      { label: 'Cash & bank balance', value: cashValue, from: 0, to: cashValue, color: token.colorPrimary, sign: 1 },
      ...deductions.map((d) => {
        const from = running;
        running -= d.value;
        return { label: d.label, value: d.value, from, to: running, color: token.colorWarning, sign: -1 };
      }),
      { label: 'Net available', value: net, from: 0, to: net, color: net < 0 ? token.colorError : token.colorSuccess, sign: 1 },
    ];
    const low = Math.min(0, ...steps.map((s) => s.to));
    const span = Math.max(0, ...steps.map((s) => Math.max(s.from, s.to))) - low || 1;

    return (
      <>
        <div className="fo-line" style={{ alignItems: 'center', marginBottom: token.margin }}>
          <span className="fo-hero">{money(currency, net)}</span>
          {net < 0 ? (
            <Tag color="error" icon={<WarningOutlined />}>Commitments exceed cash</Tag>
          ) : cashValue > 0 && (
            <Tag color="success" icon={<CheckCircleOutlined />}>{percent((net / cashValue) * 100)} of cash is free</Tag>
          )}
        </div>
        <div style={{ display: 'grid', gap: token.marginSM }}>
          {steps.map((s) => (
            <div key={s.label}>
              <div className="fo-line">
                <span style={{ color: token.colorTextSecondary }}>{s.label}</span>
                <span className="fo-value">{money(currency, s.sign * s.value)}</span>
              </div>
              <div className="fo-track" aria-hidden>
                {s.value !== 0 && (
                  <span
                    style={{
                      left: `${((Math.min(s.from, s.to) - low) / span) * 100}%`,
                      width: `${(Math.abs(s.to - s.from) / span) * 100}%`,
                      background: s.color,
                    }}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
        <p className="fo-note" style={{ marginTop: token.margin }}>
          Order and goods values include purchase tax.
          {!isLedgerCurrency && ' The ledger keeps all cash in PKR, so no cash is shown against this currency.'}
          {owed && owed.interDivision > 0 &&
            ` Orders between PWI divisions (${money(currency, owed.interDivision)}) are left out because no cash leaves the company.`}
        </p>
        <div style={{ marginTop: token.marginXS, marginInlineStart: -token.paddingXS }}>
          <Button type="link" size="small" onClick={() => onOpen('/finance/cash-bank')}>Cash & bank book</Button>
          <Button type="link" size="small" onClick={() => onOpen('/finance/reports?tab=ap')}>Payables report</Button>
        </div>
      </>
    );
  };

  return (
    <Card
      className="fo-card"
      title="Net Available Working Capital"
      extra={
        <PillTrack label="Currency" value={currency} onChange={setCurrency}
          options={options.map((c) => ({ key: c, label: c }))} />
      }
    >
      {renderBody()}
    </Card>
  );
};

// ===================== 2. CURRENT MONTH VS BEST MONTH =====================

const changeText = (now: number, then: number): string | null => {
  if (then === 0) return null;
  const change = ((now - then) / Math.abs(then)) * 100;
  return `${change >= 0 ? '+' : '−'}${percent(Math.abs(change))}`;
};

export const PerformanceCard: React.FC<CardProps & { performance: Source<PerformanceOverview> }> = ({
  performance, onRetry, onOpen,
}) => {
  const { token } = theme.useToken();
  const [compareLastYear, setCompareLastYear] = useState(false);
  const p = performance.data;

  const renderBody = () => {
    if (performance.error) return <Unavailable message={performance.error} onRetry={onRetry} />;
    if (!p) return <Skeleton active paragraph={{ rows: 6 }} />;

    const { current, best, lastYear } = p;
    const lastYearMonth = dayjs(p.asOf).subtract(1, 'year');
    const compared = [
      ...(best ? [{ key: 'best', name: monthName(best.month), result: best, color: token.colorTextTertiary }] : []),
      ...(compareLastYear && lastYear
        ? [{ key: 'lastYear', name: monthName(lastYear.month), result: lastYear, color: token.colorTextQuaternary }]
        : []),
    ];
    const lines = [
      { key: 'revenue' as const, label: 'Gross Revenue', color: token.colorPrimary },
      { key: 'costs' as const, label: 'Raw Material & Operating Cost', color: token.colorWarning },
      { key: 'margin' as const, label: 'Net Margin', color: current.margin < 0 ? token.colorError : token.colorSuccess },
    ];
    const scale = Math.max(1, ...[current, ...compared.map((c) => c.result)]
      .flatMap((r) => [r.revenue, r.costs, r.margin].map(Math.abs)));
    const bar = (value: number, color: string, thin = false) => (
      <div className="fo-track" data-thin={thin} aria-hidden>
        {value !== 0 && <span style={{ left: 0, width: `${(Math.abs(value) / scale) * 100}%`, background: color }} />}
      </div>
    );

    return (
      <>
        <div className="fo-line" style={{ alignItems: 'center', marginBottom: token.margin }}>
          <span style={{ fontWeight: 600 }}>
            {monthName(current.month)} to date{best ? `, against ${monthName(best.month)}` : ''}
          </span>
          {best && current.revenue > best.revenue && (
            <Tag color="success" icon={<TrophyOutlined />}>New best month</Tag>
          )}
        </div>
        <div style={{ display: 'grid', gap: token.marginMD }}>
          {lines.map((line) => (
            <div key={line.key}>
              <div className="fo-line">
                <span className="fo-label">{line.label}</span>
                <span className="fo-value" style={{ fontSize: token.fontSizeLG }}>
                  {money(LEDGER_CURRENCY, current[line.key])}
                </span>
              </div>
              {bar(current[line.key], line.color)}
              {compared.map((c) => {
                const change = changeText(current[line.key], c.result[line.key]);
                return (
                  <div key={c.key} style={{ marginTop: token.marginXXS }}>
                    {bar(c.result[line.key], c.color, true)}
                    <div className="fo-line fo-note">
                      <span>{c.name}{c.key === 'best' ? ' (best month)' : ` (to ${lastYearMonth.format('D MMM')})`}</span>
                      <span>{money(LEDGER_CURRENCY, c.result[line.key])}{change ? `, now ${change}` : ''}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gap: token.marginXXS, marginTop: token.margin }}>
          {current.revenue > 0 && (
            <p className="fo-note">Net margin is {percent((current.margin / current.revenue) * 100)} of revenue this month.</p>
          )}
          {!p.costOfGoodsPosted && (
            <p className="fo-note" style={{ color: token.colorWarningText }}>
              <WarningOutlined /> No cost of goods sold is posted for this month, so costs read low and the margin reads high.
            </p>
          )}
          {!best && <p className="fo-note">No earlier month has posted revenue to compare with.</p>}
          {compareLastYear && !lastYear && (
            <p className="fo-note">Nothing was posted for {lastYearMonth.format('MMMM YYYY')}, so there is no last-year comparison.</p>
          )}
        </div>
        <div style={{ marginTop: token.marginXS, marginInlineStart: -token.paddingXS }}>
          <Button type="link" size="small" onClick={() => onOpen('/finance/reports?tab=pl')}>Profit & loss statement</Button>
        </div>
      </>
    );
  };

  return (
    <Card
      className="fo-card"
      title="Current Month vs Best Month"
      extra={
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: token.marginXS, cursor: 'pointer' }}>
          <span>Compare Last Year</span>
          <Switch size="small" checked={compareLastYear} onChange={setCompareLastYear} aria-label="Compare Last Year" />
        </label>
      }
    >
      {renderBody()}
    </Card>
  );
};

// ===================== 3. WHERE IT GOES =====================

type ExpenseView = 'donut' | 'bar';

const RING = { width: 420, height: 176, radius: 62, thickness: 26, top: 26, barTop: 104, gap: 2 };
const RING_LENGTH = 2 * Math.PI * RING.radius;

/** A piece of the strip from `start` to `end` along its length. t = 0 is a closed ring, t = 1 a straight bar. */
const stripPath = (start: number, end: number, t: number): string => {
  const curve = (1 - t) / RING.radius;
  const top = RING.top + (RING.barTop - RING.top) * t;
  const steps = Math.max(2, Math.ceil((end - start) / 5));
  const points: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const s = start + ((end - start) * i) / steps - RING_LENGTH / 2;
    const x = curve < 1e-5 ? s : Math.sin(curve * s) / curve;
    const y = curve < 1e-5 ? 0 : (1 - Math.cos(curve * s)) / curve;
    points.push(`${(RING.width / 2 + x).toFixed(2)},${(top + y).toFixed(2)}`);
  }
  return `M${points.join('L')}`;
};

/** Eases between ring (0) and bar (1) after the user switches view. Jumps when reduced motion is on. */
const useMorph = (view: ExpenseView): number => {
  const target = view === 'bar' ? 1 : 0;
  const [t, setT] = useState(target);
  const latest = useRef(target);
  useEffect(() => {
    const from = latest.current;
    if (from === target) return undefined;
    const apply = (value: number) => {
      latest.current = value;
      setT(value);
    };
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      apply(target);
      return undefined;
    }
    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - started) / 520));
      const eased = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
      apply(k === 1 ? target : from + (target - from) * eased);
      if (k < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return t;
};

export const ExpenseBreakdownCard: React.FC<CardProps & { performance: Source<PerformanceOverview> }> = ({
  performance: source, onRetry,
}) => {
  const { token } = theme.useToken();
  const [view, setView] = useState<ExpenseView>('donut');
  const [active, setActive] = useState<ExpenseKey | null>(null);
  const t = useMorph(view);
  const expenses = source.data?.expenses;

  // Preset hues, not the theme accent: they stay apart from each other in every palette.
  const buckets: Record<ExpenseKey, { label: string; color: string; hint: string }> = {
    RAW_MATERIALS: { label: 'Raw Materials', color: token.blue6, hint: 'Wire, liners, plating chemicals, purchases and cost of goods sold' },
    PACKAGING: { label: 'Packaging', color: token.orange6, hint: 'Cartons, boxes, tape and wrapping' },
    MAINTENANCE_SPARES: { label: 'Maintenance & Spares', color: token.cyan6, hint: 'Repairs, tooling, spare parts and shop consumables' },
    PAYROLL_ADMIN: { label: 'Payroll & Admin', color: token.magenta6, hint: 'Salaries, rent, utilities, freight, bank charges and other overheads' },
  };

  const renderBody = () => {
    if (source.error) return <Unavailable message={source.error} onRetry={onRetry} />;
    if (!expenses) return <Skeleton active paragraph={{ rows: 6 }} />;

    let offset = 0;
    const segments = expenses.buckets.map((b) => {
      const start = offset;
      offset += (b.share / 100) * RING_LENGTH;
      return { ...b, start, end: offset };
    }).filter((b) => b.share > 0);
    const gap = segments.length > 1 ? RING.gap / 2 : 0;
    const textY = (RING.top + RING.radius) * (1 - t) + (RING.barTop - 46) * t;

    return (
      <>
        <p className="fo-note">
          Expenses posted this financial year, {day(expenses.from)} to {day(expenses.to)}
        </p>
        {segments.length === 0 ? (
          <p className="fo-note" style={{ marginBlock: token.marginLG }}>No expenses are posted for this period.</p>
        ) : (
          <svg
            viewBox={`0 0 ${RING.width} ${RING.height}`}
            role="img"
            aria-label={`Expense split: ${segments.map((b) => `${buckets[b.key].label} ${percent(b.share)}`).join(', ')}`}
            style={{ display: 'block', width: '100%', maxWidth: 480, marginInline: 'auto' }}
          >
            {segments.map((b) => {
              const start = b.start + gap;
              return (
                <Tooltip key={b.key} title={`${buckets[b.key].label}: ${money(LEDGER_CURRENCY, b.amount)} (${percent(b.share)})`}>
                  <path
                    d={stripPath(start, Math.max(b.end - gap, start + 1), t)}
                    fill="none"
                    stroke={buckets[b.key].color}
                    strokeWidth={RING.thickness}
                    opacity={active && active !== b.key ? 0.3 : 1}
                    onMouseEnter={() => setActive(b.key)}
                    onMouseLeave={() => setActive(null)}
                  />
                </Tooltip>
              );
            })}
            <text x={RING.width / 2} y={textY - 6} textAnchor="middle" fill={token.colorTextSecondary} fontSize={12}>
              Total {LEDGER_CURRENCY}
            </text>
            <text x={RING.width / 2} y={textY + 16} textAnchor="middle" fill={token.colorText} fontSize={20} fontWeight={700}>
              {compact(expenses.total)}
            </text>
          </svg>
        )}
        <div className="fo-tiles">
          {expenses.buckets.map((b) => (
            <Tooltip key={b.key} title={buckets[b.key].hint}>
              <div
                className="fo-tile"
                tabIndex={0}
                onFocus={() => setActive(b.key)}
                onBlur={() => setActive(null)}
                style={active === b.key ? { borderColor: buckets[b.key].color } : undefined}
                onMouseEnter={() => setActive(b.key)}
                onMouseLeave={() => setActive(null)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: token.marginXS }}>
                  <span aria-hidden style={{ width: 10, height: 10, borderRadius: 3, flex: 'none', background: buckets[b.key].color }} />
                  <span style={{ fontWeight: 600 }}>{buckets[b.key].label}</span>
                </div>
                <div className="fo-value" style={{ fontSize: token.fontSizeHeading4 }}>{percent(b.share)}</div>
                <div className="fo-note">{b.amount === 0 ? 'Nothing posted' : money(LEDGER_CURRENCY, b.amount)}</div>
              </div>
            </Tooltip>
          ))}
        </div>
      </>
    );
  };

  return (
    <Card
      className="fo-card"
      title="Where It Goes"
      extra={
        <PillTrack<ExpenseView> label="Chart type" value={view} onChange={setView}
          options={[{ key: 'donut', label: 'Donut' }, { key: 'bar', label: 'Bar' }]} />
      }
    >
      {renderBody()}
    </Card>
  );
};

// ===================== 4. UPCOMING PAYABLES & RECEIVABLES =====================

const DUE_TAGS: Record<DueStatus, { label: string; color: string; icon: React.ReactNode }> = {
  OVERDUE: { label: 'Overdue', color: 'error', icon: <ExclamationCircleOutlined /> },
  DUE_7: { label: 'Due in 7d', color: 'warning', icon: <ClockCircleOutlined /> },
  DUE_15: { label: 'Due in 15d', color: 'default', icon: <ClockCircleOutlined /> },
};

/** Same windows as the backend uses for supplier rows. */
const dueStatusOf = (dueDate: string, today: string): DueStatus | null => {
  const days = dayjs(dueDate).diff(dayjs(today), 'day');
  if (days < 0) return 'OVERDUE';
  if (days <= 7) return 'DUE_7';
  return days <= 15 ? 'DUE_15' : null;
};

const receivableRows = (report: ReceivablesReport): DueRow[] => {
  const today = pktToday();
  return (report.data ?? [])
    .flatMap((customer) => (customer.invoices ?? []).flatMap((inv): DueRow[] => {
      const dueStatus = inv.dueOn ? dueStatusOf(inv.dueOn, today) : null;
      return inv.dueOn && dueStatus ? [{
        id: inv.id,
        party: customer.customerName || 'Customer',
        documentNo: inv.invoiceNo,
        kind: 'Sales invoice',
        dueDate: inv.dueOn,
        dueStatus,
        currency: inv.currency || LEDGER_CURRENCY,
        amount: Number(inv.balance) || 0,
      }] : [];
    }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.documentNo.localeCompare(b.documentNo));
};

const DueColumn: React.FC<{
  title: string;
  rows?: DueRow[];
  error?: string;
  empty: string;
  linkText: string;
  onLink: () => void;
  onRetry: () => void;
}> = ({ title, rows, error, empty, linkText, onLink, onRetry }) => {
  const { token } = theme.useToken();
  const renderRows = () => {
    if (error) return <Unavailable message={error} onRetry={onRetry} />;
    if (!rows) return <Skeleton active paragraph={{ rows: 4 }} />;
    if (rows.length === 0) return <p className="fo-note">{empty}</p>;
    return (
      <ul className="fo-scroll" tabIndex={0} aria-label={title}>
        {rows.map((r) => (
          <li key={r.id}>
            <div className="fo-line">
              <span className="fo-party">{r.party}</span>
              <span className="fo-value">{money(r.currency, r.amount)}</span>
            </div>
            <div className="fo-line" style={{ alignItems: 'center', marginTop: token.marginXXS }}>
              <span className="fo-note">{r.kind} {r.documentNo}</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: token.marginXS }}>
                <span className="fo-note">{day(r.dueDate)}</span>
                <Tag color={DUE_TAGS[r.dueStatus].color} icon={DUE_TAGS[r.dueStatus].icon}
                  style={{ marginInlineEnd: 0, borderRadius: 999 }}>
                  {DUE_TAGS[r.dueStatus].label}
                </Tag>
              </span>
            </div>
          </li>
        ))}
      </ul>
    );
  };
  return (
    <section aria-label={title}>
      <div className="fo-line" style={{ marginBottom: token.marginXS }}>
        <span className="fo-label">{title}</span>
        <Button type="link" size="small" onClick={onLink} style={{ paddingInline: 0 }}>{linkText}</Button>
      </div>
      {rows && rows.length > 0 && (
        <div style={{ marginBottom: token.marginSM }}>
          {totalsByCurrency(rows).map(([currency, total]) => (
            <div key={currency} className="fo-value" style={{ fontSize: token.fontSizeHeading4 }}>{money(currency, total)}</div>
          ))}
        </div>
      )}
      {renderRows()}
    </section>
  );
};

export const UpcomingDuesCard: React.FC<CardProps & {
  commitments: Source<SupplierCommitments>;
  receivables: Source<ReceivablesReport>;
}> = ({ commitments, receivables, onRetry, onOpen }) => {
  const { token } = theme.useToken();
  const payableRows = useMemo<DueRow[] | undefined>(() => commitments.data?.upcoming.map((r) => ({
    ...r,
    party: r.supplierName,
    kind: r.type === 'PURCHASE_ORDER' ? 'Purchase order' : 'Supplier invoice',
  })), [commitments.data]);
  const customerRows = useMemo(
    () => (receivables.data ? receivableRows(receivables.data) : undefined),
    [receivables.data],
  );
  const undated = (commitments.data?.currencies ?? []).filter((c) => c.receivedNotBilled > 0);

  return (
    <Card className="fo-card" title="Upcoming Payables & Receivables"
      extra={<span className="fo-note">Overdue and next 15 days</span>}>
      <div className="fo-due">
        <DueColumn title="Supplier Payables" rows={payableRows} error={commitments.error} onRetry={onRetry}
          empty="No supplier orders or invoices are due in the next 15 days."
          linkText="Payables report" onLink={() => onOpen('/finance/reports?tab=ap')} />
        <DueColumn title="Customer Receivables" rows={customerRows} error={receivables.error} onRetry={onRetry}
          empty="No customer invoices are overdue or due in the next 15 days."
          linkText="Receivables report" onLink={() => onOpen('/finance/reports?tab=ar')} />
      </div>
      <p className="fo-note" style={{ marginTop: token.margin }}>
        Purchase orders are listed on their expected arrival date.
        {undated.length > 0 &&
          ` Goods received but not billed (${undated.map((c) => money(c.currency, c.receivedNotBilled)).join(', ')}) have no due date until the supplier invoice is posted.`}
      </p>
    </Card>
  );
};

/** Styles shared by the four cards. Render once per page. */
export const DirectorOverviewStyles: React.FC = () => {
  const { token } = theme.useToken();
  return <style>{cardCss(token)}</style>;
};
