import React from 'react';
import { Alert, InputNumber, Modal, Tag, Typography, theme } from 'antd';
import apiService from '../../services/api';
import { JOB_CARD_BASE, errorText } from './jobCards.types';
import { formatHoursMinutes } from './machineShiftPlan';

/** One spare part / material line on a job card, as costed by the server. */
export interface JobCardCostLine {
  id: string;
  partName: string | null;
  partCode: string | null;
  itemType?: string | null;
  quantity: number;
  uomCode: string | null;
  unitCost: number | null;
  totalCost: number;
  issueSource: string | null;
  stockStatus?: string | null;
  issueNumber: string | null;
  storeName?: string | null;
}

/** Spare parts and material cost of a job card (labour is not costed - technicians are salaried). */
export interface JobCardCostSummary {
  partsCost: number;
  totalCost: number;
  issuedLines: number;
  requestedLines: number;
  lines: JobCardCostLine[];
  /** Store Issue Notes posted for the machine during this repair that no job card carries yet. */
  unlinkedIssues?: { lines: number; cost: number };
}

/** Fields the backend requires on Close Job / Review / Close actions. */
export interface JobCardCostConfirmation {
  costConfirmed: true;
  confirmedTotalCost: number;
}

export const formatPkr = (n: number | string | null | undefined): string =>
  `PKR ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const positive = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Part line figures as saved: never a guess from the Item Master, so the screen always matches the stored cost. */
export const partQuantity = (part: any): number => positive(part?.quantity);
export const partLineTotal = (part: any): number =>
  Number((positive(part?.totalCost) || partQuantity(part) * positive(part?.unitCost)).toFixed(2));
export const partUnitCost = (part: any): number | null =>
  positive(part?.unitCost) || (partQuantity(part) ? partLineTotal(part) / partQuantity(part) : 0) || null;
export const partsCostOf = (parts: any): number =>
  Array.isArray(parts) ? parts.reduce((sum: number, part: any) => sum + partLineTotal(part), 0) : 0;

/** Store cost of an item: the selected store's valuation, else the Item Master cost. 0 when Store holds none. */
export const storeUnitCost = (item: any, valuation?: number | string | null): number => positive(valuation) || positive(item?.costPrice);

/** Asked for but not issued yet: no cost, and not a part that was used. */
export const isRequestedPart = (part: any): boolean => String(part?.issueSource || '').toUpperCase() === 'REQUESTED';

/** Unit Cost and Line Total columns shared by every job card parts table. */
export const partCostColumns = [
  {
    title: 'Unit Cost (PKR)', key: 'unitCost', width: 130, align: 'right' as const,
    render: (_: unknown, part: any) => {
      const unit = partUnitCost(part);
      if (unit === null) return <Typography.Text type="secondary">{isRequestedPart(part) ? 'On issue' : 'No cost'}</Typography.Text>;
      return <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatPkr(unit)}</span>;
    },
  },
  {
    title: 'Line Total (PKR)', key: 'lineTotal', width: 140, align: 'right' as const,
    render: (_: unknown, part: any) => (
      <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{formatPkr(partLineTotal(part))}</strong>
    ),
  },
];

/** Bold total under a parts table. */
export const TotalPartsCostBar: React.FC<{ parts: any[] }> = ({ parts }) => {
  const { token } = theme.useToken();
  return (
    <div
      role="status"
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: token.marginSM,
        marginTop: token.marginSM, padding: `${token.paddingSM}px ${token.padding}px`,
        background: token.colorPrimaryBg, border: `1px solid ${token.colorPrimaryBorder}`, borderRadius: token.borderRadiusLG,
        color: token.colorText,
      }}
    >
      <span style={{ fontWeight: 600 }}>Total Parts Cost</span>
      <strong style={{ fontSize: token.fontSizeLG, fontWeight: 700, color: token.colorPrimaryText, fontVariantNumeric: 'tabular-nums' }}>
        {formatPkr(partsCostOf(parts))}
      </strong>
    </div>
  );
};

/** Unit cost of the part being added: Store's own cost is shown read-only, otherwise the user enters the rate. */
export const PartUnitCostInput: React.FC<{
  storeCost: number;
  value?: number;
  onChange?: (value?: number) => void;
}> = ({ storeCost, value, onChange }) => (
  <InputNumber<number>
    min={0}
    precision={2}
    step={100}
    controls={false}
    aria-label="Unit Cost (PKR)"
    placeholder="Enter rate"
    disabled={storeCost > 0}
    value={storeCost > 0 ? storeCost : value}
    onChange={(v) => onChange?.(v ?? undefined)}
    style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
  />
);

/** Live quantity x unit cost of the part being added. */
export const LiveLineTotal: React.FC<{ quantity?: number | null; unitCost: number; requested?: boolean }> = ({ quantity, unitCost, requested }) => {
  const { token } = theme.useToken();
  const qty = positive(quantity);
  return (
    <div aria-live="polite" style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM, fontVariantNumeric: 'tabular-nums' }}>
      {requested ? 'A requested part has no cost until Store issues it.' : (
        <>
          Line Total: {qty.toLocaleString('en-PK')} × {formatPkr(unitCost)} ={' '}
          <strong style={{ color: token.colorText, fontSize: token.fontSize }}>{formatPkr(qty * unitCost)}</strong>
        </>
      )}
    </div>
  );
};

/** Rounded pill switch, in the Store Issues register style. */
export function PartSourceSwitch<T extends string>({ options, value, onChange }: {
  options: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  const { token } = theme.useToken();
  return (
    <div role="group" aria-label="Part source" className="jc-part-source">
      <style>{`
        .jc-part-source { display: inline-flex; flex-wrap: wrap; gap: ${token.marginXXS}px; padding: ${token.paddingXXS}px; margin-bottom: ${token.marginSM}px;
          border: 1px solid ${token.colorBorder}; background: ${token.colorFillAlter}; border-radius: 22px; }
        .jc-part-source > button { padding: 6px ${token.paddingSM}px; min-height: 34px; border: 1px solid ${token.colorBorder}; border-radius: 999px;
          background: ${token.colorBgContainer}; color: ${token.colorText}; font: inherit; font-size: ${token.fontSizeSM}px; font-weight: 600; cursor: pointer; }
        .jc-part-source > button[aria-pressed="true"] { background: ${token.colorPrimary}; border-color: ${token.colorPrimary};
          color: ${token.colorTextLightSolid}; font-weight: 700; box-shadow: ${token.boxShadowSecondary}; }
        .jc-part-source > button[aria-pressed="false"]:hover { background: ${token.colorPrimaryBg}; border-color: ${token.colorPrimaryHover}; color: ${token.colorPrimaryText}; }
        .jc-part-source > button:focus-visible { outline: 2px solid ${token.colorPrimary}; outline-offset: 2px; }
      `}</style>
      {options.map((option) => (
        <button key={option.key} type="button" aria-pressed={value === option.key} onClick={() => onChange(option.key)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export const formatMinutes = formatHoursMinutes;

export const sourceTag = (source?: string | null) => {
  const src = String(source || '').toUpperCase();
  if (src === 'SIN') return <Tag color="blue" style={{ margin: 0 }}>Issued (SIN)</Tag>;
  if (src === 'LINKED_SIN') return <Tag color="purple" style={{ margin: 0 }}>Linked SIN</Tag>;
  if (src === 'CUSTOM') return <Tag color="cyan" style={{ margin: 0 }}>Custom Part</Tag>;
  if (src === 'REQUESTED') return <Tag color="orange" style={{ margin: 0 }}>Requested</Tag>;
  return <Tag style={{ margin: 0 }}>Legacy</Tag>;
};

export async function fetchJobCardCost(jobCardId: string): Promise<JobCardCostSummary> {
  const res: any = await apiService.get<any>(`${JOB_CARD_BASE}/${jobCardId}/cost-summary`);
  const d = res?.data && typeof res.data === 'object' && !Array.isArray(res.data) ? res.data : res;
  return {
    partsCost: Number(d?.partsCost || 0),
    totalCost: Number(d?.totalCost || 0),
    issuedLines: Number(d?.issuedLines || 0),
    requestedLines: Number(d?.requestedLines || 0),
    lines: Array.isArray(d?.lines) ? d.lines : [],
    unlinkedIssues: d?.unlinkedIssues,
  };
}

/** Compact, mobile-friendly list of the parts / material lines with their cost. */
export const CostLinesList: React.FC<{ lines: JobCardCostLine[] }> = ({ lines }) => {
  if (!lines.length) {
    return (
      <div style={{ padding: '10px 0', color: 'var(--theme-text-muted, #64748b)', fontSize: 13 }}>
        No spare parts or materials are recorded on this job card.
      </div>
    );
  }
  return (
    <div style={{ maxHeight: 280, overflowY: 'auto' }}>
      {lines.map((l) => (
        <div
          key={l.id}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            gap: 10,
            padding: '7px 0',
            borderBottom: '1px solid var(--theme-border, #e5e7eb)',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {l.partName || 'Part'}
              {l.partCode ? <span style={{ fontWeight: 400, color: 'var(--theme-text-muted, #64748b)' }}> · {l.partCode}</span> : null}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--theme-text-muted, #64748b)', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 2 }}>
              <span>
                {Number(l.quantity)} {l.uomCode || ''}
                {l.unitCost != null ? ` × ${formatPkr(l.unitCost)}` : ''}
              </span>
              {sourceTag(l.issueSource)}
              {l.issueNumber && <span>{l.issueNumber}</span>}
            </div>
          </div>
          <div style={{ fontWeight: 600, fontSize: 13, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{formatPkr(l.totalCost)}</div>
        </div>
      ))}
    </div>
  );
};

/**
 * Pre-close cost review: lists every spare part / material line with its cost
 * and the Total Material / Parts Cost (even Rs 0.00), and asks the user to
 * confirm it. Resolves with the confirmation fields, or null when cancelled.
 */
export async function confirmJobCardCost(
  jobCardId: string,
  jobCardNo: string | undefined,
  actionLabel = 'Close Job Card',
): Promise<JobCardCostConfirmation | null> {
  let summary: JobCardCostSummary;
  try {
    summary = await fetchJobCardCost(jobCardId);
  } catch (err) {
    Modal.error({ title: 'Parts and material cost unavailable', content: errorText(err) });
    return null;
  }
  return new Promise((resolve) => {
    Modal.confirm({
      title: `Review Parts & Material Cost${jobCardNo ? ` - Job Card ${jobCardNo}` : ''}`,
      width: 'min(560px, calc(100vw - 24px))' as any,
      okText: `Confirm & ${actionLabel}`,
      cancelText: 'Cancel',
      content: (
        <div style={{ marginTop: 8 }}>
          {!!summary.unlinkedIssues?.lines && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 8 }}
              message={`Store issued ${summary.unlinkedIssues.lines} more line(s) to this machine during the repair, worth ${formatPkr(summary.unlinkedIssues.cost)}`}
              description="They are not part of this job card's cost. If they were used here, cancel and link the Store Issue Note in the parts section first."
            />
          )}
          <CostLinesList lines={summary.lines} />
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: 12,
              padding: '10px 0 4px',
              fontWeight: 700,
              fontSize: 15,
            }}
          >
            <span>Total Parts Cost</span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatPkr(summary.totalCost)}</span>
          </div>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4, marginBottom: 0 }}>
            {summary.totalCost === 0 && summary.lines.length === 0
              ? 'No parts are recorded on this job card, so it closes with no cost. Confirm only if that is correct.'
              : `${summary.issuedLines} issued line(s)${summary.requestedLines ? `, ${summary.requestedLines} requested line(s) with no cost yet` : ''}. Confirm that every part and material used is listed before the job card is closed.`}
          </Typography.Paragraph>
        </div>
      ),
      onOk: () => resolve({ costConfirmed: true, confirmedTotalCost: summary.totalCost }),
      onCancel: () => resolve(null),
    });
  });
}
