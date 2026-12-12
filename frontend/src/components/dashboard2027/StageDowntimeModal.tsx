import React, { useEffect, useState } from 'react';
import { Button, Empty, Modal, Result, Skeleton, theme } from 'antd';
import { fmtQty } from '../dashboard/dashboardShared';
import { groupReasons, loadStageDowntime } from './dashboard2027Data';
import type { Dashboard2027Filters, DowntimeReasonRow, PeriodRange, StageDowntime } from './dashboard2027Data';

interface StageDowntimeModalProps {
  /** null keeps the modal closed. */
  stage: { id: string; name: string } | null;
  filters: Dashboard2027Filters | null;
  range: PeriodRange | null;
  periodLabel: string;
  onClose: () => void;
}

const plural = (count: number, one: string, many: string): string => `${fmtQty(count)} ${count === 1 ? one : many}`;
const sumHours = (rows: DowntimeReasonRow[]): number => rows.reduce((s, r) => s + r.hours, 0);

const otherNote = (rows: DowntimeReasonRow[]): string => {
  const logged = rows.filter((r) => /^others?$/i.test(r.reason.trim()));
  const minor = rows.length - logged.length;
  return [
    logged.length ? `${fmtQty(sumHours(logged))} h logged as "Other"` : '',
    minor ? plural(minor, 'smaller reason', 'smaller reasons') : '',
  ].filter(Boolean).join(' and ');
};

/** Downtime of one stage: its largest reasons, with the rest grouped as Other. */
const StageDowntimeModal: React.FC<StageDowntimeModalProps> = ({ stage, filters, range, periodLabel, onClose }) => {
  const { token } = theme.useToken();
  const [data, setData] = useState<StageDowntime | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!stage || !range) return undefined;
    let stale = false;
    setData(null);
    setFailed(false);
    loadStageDowntime(stage.id, range, filters ?? {})
      .then((next) => { if (!stale) setData(next); })
      .catch(() => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [stage, range, filters, attempt]);

  const { top, other } = groupReasons(data?.reasons ?? []);
  const total = data?.totalHours ?? 0;
  const rows = [
    ...top.map((r) => ({
      name: r.reason, hours: r.hours, note: plural(r.entryCount, 'entry', 'entries'), color: token.colorPrimary,
    })),
    ...(other.length
      ? [{ name: 'Other', hours: sumHours(other), note: otherNote(other), color: token.colorTextTertiary }]
      : []),
  ];
  const longest = Math.max(0, ...rows.map((r) => r.hours));
  const jobCards = data?.jobCards;

  return (
    <Modal
      open={Boolean(stage)}
      title={stage ? `${stage.name}: Downtime by Reason` : ''}
      onCancel={onClose}
      footer={null}
      width={560}
      destroyOnHidden
    >
      <div style={{ color: token.colorTextSecondary, marginBottom: 16 }}>{periodLabel}</div>
      {failed && (
        <Result
          status="warning"
          title="Downtime could not be loaded"
          extra={<Button onClick={() => setAttempt((n) => n + 1)}>Try Again</Button>}
        />
      )}
      {!failed && !data && <Skeleton active paragraph={{ rows: 6 }} />}
      {data && (
        <>
          <div style={{ fontSize: token.fontSizeHeading2, fontWeight: 700, lineHeight: 1.2, color: token.colorTextHeading }}>
            {fmtQty(total)} h
          </div>
          <div style={{ color: token.colorTextSecondary, marginBottom: 16 }}>
            {total > 0
              ? `Total downtime on ${plural(data.entryCount, 'production entry', 'production entries')}`
              : 'Total downtime'}
          </div>
          {rows.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No downtime recorded for this stage in this period" />
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {rows.map((row) => (
                <li key={row.name}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
                    <span style={{ flex: 1, minWidth: 0, color: token.colorText, fontWeight: 600, overflowWrap: 'anywhere' }}>{row.name}</span>
                    <span style={{ color: token.colorText, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{fmtQty(row.hours)} h</span>
                    <span style={{ width: 52, textAlign: 'right', color: token.colorTextSecondary, fontVariantNumeric: 'tabular-nums' }}>
                      {`${((row.hours / total) * 100).toFixed(1)}%`}
                    </span>
                  </div>
                  <div aria-hidden="true" style={{ height: 8, margin: '4px 0', borderRadius: 4, background: token.colorFillSecondary }}>
                    <div style={{ width: `${(row.hours / longest) * 100}%`, minWidth: 4, height: '100%', borderRadius: 4, background: row.color }} />
                  </div>
                  <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>{row.note}</div>
                </li>
              ))}
            </ul>
          )}
          {jobCards && jobCards.count > 0 && (
            <div style={{ marginTop: 20, paddingTop: 16, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
              <div style={{ color: token.colorText, fontWeight: 600 }}>Maintenance Job Cards</div>
              <div style={{ color: token.colorTextSecondary }}>
                {[
                  plural(jobCards.count, 'job card', 'job cards'),
                  jobCards.openCount ? `${fmtQty(jobCards.openCount)} still open` : '',
                  jobCards.hours > 0 ? `${fmtQty(jobCards.hours)} h from reported to closed` : '',
                ].filter(Boolean).join(' · ')}
              </div>
              <div style={{ color: token.colorTextSecondary, fontSize: token.fontSizeSM }}>
                Not added to the total, because the same stoppage may already be on a production entry.
              </div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
};

export default StageDowntimeModal;
