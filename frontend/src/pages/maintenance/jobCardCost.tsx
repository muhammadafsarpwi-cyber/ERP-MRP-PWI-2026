import React from 'react';
import { Modal, Tag, Typography } from 'antd';
import apiService from '../../services/api';
import { JOB_CARD_BASE, errorText } from './jobCards.types';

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
}

/** Fields the backend requires on Close Job / Review / Close actions. */
export interface JobCardCostConfirmation {
  costConfirmed: true;
  confirmedTotalCost: number;
}

export const formatRs = (n: number | string | null | undefined): string =>
  `Rs ${Number(n || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const formatMinutes = (m: number | null | undefined): string => {
  const v = Math.max(0, Math.round(Number(m || 0)));
  if (v < 60) return `${v}m`;
  const d = Math.floor(v / 1440);
  const h = Math.floor((v % 1440) / 60);
  const mm = v % 60;
  return d > 0 ? `${d}d ${h}h${mm ? ` ${mm}m` : ''}` : `${h}h${mm ? ` ${mm}m` : ''}`;
};

export const sourceTag = (source?: string | null) => {
  const src = String(source || '').toUpperCase();
  if (src === 'SIN') return <Tag color="blue" style={{ margin: 0 }}>Issued (SIN)</Tag>;
  if (src === 'LINKED_SIN') return <Tag color="purple" style={{ margin: 0 }}>Linked SIN</Tag>;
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
                {l.unitCost != null ? ` × ${formatRs(l.unitCost)}` : ''}
              </span>
              {sourceTag(l.issueSource)}
              {l.issueNumber && <span>{l.issueNumber}</span>}
            </div>
          </div>
          <div style={{ fontWeight: 600, fontSize: 13, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{formatRs(l.totalCost)}</div>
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
            <span>Total Material / Parts Cost</span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatRs(summary.totalCost)}</span>
          </div>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 4, marginBottom: 0 }}>
            {summary.totalCost === 0 && summary.lines.length === 0
              ? 'No spare parts or materials were issued to this job card. Confirm only if that is correct.'
              : `${summary.issuedLines} issued line(s)${summary.requestedLines ? `, ${summary.requestedLines} requested line(s) with no cost yet` : ''}. Confirm that every part and material used is listed before the job card is closed.`}
          </Typography.Paragraph>
        </div>
      ),
      onOk: () => resolve({ costConfirmed: true, confirmedTotalCost: summary.totalCost }),
      onCancel: () => resolve(null),
    });
  });
}
