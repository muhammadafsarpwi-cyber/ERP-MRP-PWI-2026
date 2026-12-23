import React from 'react';
import { DatePicker, theme } from 'antd';
import { ClockCircleOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import {
  ACTION_TIME_FUTURE_TOLERANCE_MINUTES,
  JOB_CARD_DATE_TIME_FORMAT,
  JobCardTimeReference,
  SheetFieldLabel,
  completionClass,
} from './jobCardFrame';

/**
 * Machine downtime of a job card (keep in step with job-card-downtime.util.ts in the backend):
 * from the reported breakdown to the entered Work Completed / Closed time.
 */
const WORK_FINISHED = new Set(['PENDING_VERIFICATION', 'COMPLETED', 'VERIFIED', 'CLOSED', 'APPROVED']);

export const CLOSE_TIME_LABEL = 'Work Completed / Closed Date & Time';

const toMs = (v: unknown): number | null => {
  if (!v) return null;
  const t = new Date(v as string).getTime();
  return Number.isNaN(t) ? null : t;
};

export const downtimeStartMs = (card: any): number | null => toMs(card?.requestedAt) ?? toMs(card?.createdAt);

/** When the machine was back in service, or null while the downtime clock still runs. */
export function downtimeEndMs(card: any): number | null {
  if (!WORK_FINISHED.has(String(card?.currentStatus || ''))) return null;
  return toMs(card.downtimeEnd) ?? toMs(card.closedAt) ?? toMs(card.approvedAt) ?? toMs(card.completedAt);
}

const minutesBetween = (from: number, to: number) => Math.max(0, Math.round((to - from) / 60000));

/** Downtime in minutes: locked once the work is finished, up to now before that. Null without a start time. */
export function jobCardDowntimeMinutes(card: any, now = Date.now()): number | null {
  const start = downtimeStartMs(card);
  if (start == null || card?.currentStatus === 'CANCELLED') return null;
  return minutesBetween(start, downtimeEndMs(card) ?? now);
}

/** 2 hrs 15 mins */
export function formatDowntimeWords(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = `${h} ${h === 1 ? 'hr' : 'hrs'}`;
  const mins = `${m} ${m === 1 ? 'min' : 'mins'}`;
  if (!h) return mins;
  return m ? `${hours} ${mins}` : hours;
}

/** The earliest closing time allowed: work start, else the reported breakdown. */
function earliestCloseTime(card: any): { date: Dayjs; label: string } | null {
  const started = toMs(card?.startedAt);
  const from = started ?? downtimeStartMs(card);
  return from == null ? null : { date: dayjs(from), label: started != null ? 'Work Started Date & Time' : 'Breakdown / Start Time' };
}

/** The completion time already on the card, else the current time (or the start, when that is slightly ahead of the clock). */
export function defaultCloseTime(card: any): Dayjs {
  const recorded = downtimeEndMs(card);
  if (recorded != null) return dayjs(recorded);
  const min = earliestCloseTime(card)?.date;
  const now = dayjs();
  return min && min.isAfter(now) ? min : now;
}

/** Why a closing time cannot be saved, or an empty string. */
export function closeTimeError(card: any, value: Dayjs | null): string {
  if (!value || !value.isValid()) return `${CLOSE_TIME_LABEL} is required.`;
  if (value.isAfter(dayjs().add(ACTION_TIME_FUTURE_TOLERANCE_MINUTES, 'minute'), 'minute')) {
    return `${CLOSE_TIME_LABEL} cannot be more than ${ACTION_TIME_FUTURE_TOLERANCE_MINUTES} minutes ahead of the current time.`;
  }
  const min = earliestCloseTime(card);
  if (min && value.isBefore(min.date, 'minute')) {
    return `${CLOSE_TIME_LABEL} cannot be earlier than ${min.label} (${min.date.format(JOB_CARD_DATE_TIME_FORMAT)}).`;
  }
  return '';
}

/** Breakdown start, editable closing time and the downtime they give, updated on every change before saving. */
export function JobCardCloseTimeFields({ card, value, onChange }: { card: any; value: Dayjs | null; onChange: (value: Dayjs) => void }) {
  const { token } = theme.useToken();
  const error = closeTimeError(card, value);
  const min = earliestCloseTime(card)?.date;
  const start = downtimeStartMs(card);
  const pick = (next: Dayjs | Dayjs[] | null) => {
    if (next && !Array.isArray(next)) onChange(next);
  };
  return (
    <div style={{ marginBottom: 14 }}>
      <JobCardTimeReference openedAt={card?.requestedAt || card?.createdAt} startedAt={card?.startedAt} />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'stretch' }}>
        <div style={{ flex: '1 1 260px' }}>
          <SheetFieldLabel required>{CLOSE_TIME_LABEL}</SheetFieldLabel>
          <DatePicker
            aria-label={CLOSE_TIME_LABEL}
            className={completionClass(!error)}
            showTime={{ format: 'HH:mm' }}
            format={JOB_CARD_DATE_TIME_FORMAT}
            allowClear={false}
            needConfirm={false}
            style={{ width: '100%', fontVariantNumeric: 'tabular-nums' }}
            value={value}
            onChange={pick}
            // Follows each click in the calendar, so the downtime and the saved time never wait for the picker to close.
            onCalendarChange={pick}
            disabledDate={(d) =>
              Boolean(d && ((min && d.isBefore(min.startOf('day'))) ||
                d.isAfter(dayjs().add(ACTION_TIME_FUTURE_TOLERANCE_MINUTES, 'minute').endOf('day'))))
            }
            status={error ? 'error' : undefined}
          />
          <div style={{ color: error ? token.colorError : token.colorTextSecondary, fontSize: token.fontSizeSM, marginTop: 4 }}>
            {error || 'Enter when the machine was actually back in service. Past dates are allowed.'}
          </div>
        </div>
        <div
          role="status"
          style={{
            flex: '1 1 200px', padding: '10px 14px', borderRadius: token.borderRadiusLG,
            background: error ? token.colorErrorBg : token.colorPrimaryBg,
            border: `1px solid ${error ? token.colorErrorBorder : token.colorPrimaryBorder}`,
          }}
        >
          <SheetFieldLabel><ClockCircleOutlined style={{ marginInlineEnd: 6 }} />Calculated Downtime</SheetFieldLabel>
          <div style={{
            fontSize: token.fontSizeHeading3, lineHeight: 1.25, fontWeight: 700, fontVariantNumeric: 'tabular-nums',
            color: error ? token.colorError : token.colorPrimaryText,
          }}>
            {error || !value || start == null ? '—' : formatDowntimeWords(minutesBetween(start, value.valueOf()))}
          </div>
          <div style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>Breakdown start to closing time</div>
        </div>
      </div>
    </div>
  );
}
