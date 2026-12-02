import React from 'react';
import { Modal, Typography } from 'antd';
import apiService from '../../services/api';
import { JOB_CARD_BASE, errorText } from './jobCards.types';

export interface JobCardCostSummary {
  partsCost: number;
  labourCost: number;
  labourMinutes: number;
  totalCost: number;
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

export async function fetchJobCardCost(jobCardId: string): Promise<JobCardCostSummary> {
  const res: any = await apiService.get<any>(`${JOB_CARD_BASE}/${jobCardId}/cost-summary`);
  const d = res?.data && typeof res.data === 'object' && !Array.isArray(res.data) ? res.data : res;
  return {
    partsCost: Number(d?.partsCost || 0),
    labourCost: Number(d?.labourCost || 0),
    labourMinutes: Number(d?.labourMinutes || 0),
    totalCost: Number(d?.totalCost || 0),
  };
}

const row = (label: string, value: string, strong = false) => (
  <div
    style={{
      display: 'flex',
      justifyContent: 'space-between',
      gap: 12,
      padding: '8px 0',
      borderBottom: strong ? 'none' : '1px solid var(--theme-border, #e5e7eb)',
      fontWeight: strong ? 700 : 500,
      fontSize: strong ? 15 : 13,
    }}
  >
    <span>{label}</span>
    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value}</span>
  </div>
);

/**
 * Pre-close cost review: shows Parts Cost + Labour Cost = Total Cost (even
 * Rs 0.00) and asks the user to confirm it. Resolves with the confirmation
 * fields to send with the action, or null when the user cancels.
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
    Modal.error({ title: 'Cost breakdown unavailable', content: errorText(err) });
    return null;
  }
  return new Promise((resolve) => {
    Modal.confirm({
      title: `Review Cost Breakdown${jobCardNo ? ` - Job Card ${jobCardNo}` : ''}`,
      width: 'min(480px, calc(100vw - 32px))' as any,
      okText: `Confirm & ${actionLabel}`,
      cancelText: 'Cancel',
      content: (
        <div style={{ marginTop: 8 }}>
          {row('Spare Parts Cost (Store Issue Notes)', formatRs(summary.partsCost))}
          {row(`Labour Cost (${formatMinutes(summary.labourMinutes)} logged)`, formatRs(summary.labourCost))}
          {row('Total Cost', formatRs(summary.totalCost), true)}
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
            {summary.totalCost === 0
              ? 'No spare parts or labour cost are recorded on this job card. Confirm only if that is correct.'
              : 'Confirm that this cost is complete before the job card is closed. The confirmed amounts are recorded on the job card.'}
          </Typography.Paragraph>
        </div>
      ),
      onOk: () => resolve({ costConfirmed: true, confirmedTotalCost: summary.totalCost }),
      onCancel: () => resolve(null),
    });
  });
}
