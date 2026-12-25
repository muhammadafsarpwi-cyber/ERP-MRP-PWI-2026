import React from 'react';
import { Button } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { SectionCard } from './dashboardShared';
import { fmtFigure } from './dashboardHomeUi';

/** Planners report this many months or more when an item has no usage. */
const NO_USAGE_MONTHS = 999;

export const coverText = (coverageMonths: number, stockoutDate?: string | null): string => {
  const months = Number(coverageMonths) || 0;
  const cover = months >= NO_USAGE_MONTHS ? 'No recent usage' : `${fmtFigure(months)} months of stock left`;
  return stockoutDate ? `${cover}, runs out ${dayjs(stockoutDate).format('D MMM YYYY')}` : cover;
};

export interface ImportAlertRow {
  key: string;
  name: string;
  detail: string;
  quantity: string;
  cover: string;
  /** Stock runs out before a new import can arrive. */
  late: boolean;
}

/** Imported items to order today, least stock first. Every row and the button open the item's planner. */
const ImportAlertCard: React.FC<{
  title: string;
  subtitle: string;
  total: React.ReactNode;
  note?: string;
  rows: ImportAlertRow[];
  onOpen: () => void;
}> = ({ title, subtitle, total, note, rows, onOpen }) => (
  <SectionCard
    title={title}
    subtitle={subtitle}
    extra={
      <Button size="small" type="primary" onClick={onOpen}>
        Review &amp; Place PO <RightOutlined />
      </Button>
    }
  >
    <div className="dh-moment__head">
      <span className="dh-figure">{total}</span>
      <span className="dh-muted">to order today</span>
      {note && <span className="dh-warning">{note}</span>}
    </div>
    <ul className="dh-rows dh-rows--scroll">
      {rows.map((r) => (
        <li key={r.key}>
          <button type="button" className="dh-row" onClick={onOpen}>
            <span className="dh-row__main">
              <strong title={r.name}>{r.name}</strong>
              <span className="dh-muted">{r.detail}</span>
            </span>
            <span className="dh-row__side">
              <strong>{r.quantity}</strong>
              <span className={r.late ? 'dh-error' : 'dh-warning'}>{r.cover}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  </SectionCard>
);

export default ImportAlertCard;
