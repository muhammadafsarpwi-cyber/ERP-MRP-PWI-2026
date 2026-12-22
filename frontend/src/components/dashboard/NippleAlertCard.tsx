import React, { useEffect, useMemo, useState } from 'react';
import { Button } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { fetchNippleImportAlerts, type NippleImportAlert } from '../../services/nippleAlertsService';
import { SectionCard } from './dashboardShared';
import { fmtFigure, fmtInt } from './dashboardHomeUi';

const NIPPLE_DEMAND_PATH = '/inventory/nipple-demand';
/** The API reports this many months or more when an item has no usage. */
const NO_USAGE_MONTHS = 999;

const coverText = (a: NippleImportAlert): string => {
  const months = Number(a.coverageMonths) || 0;
  const cover = months >= NO_USAGE_MONTHS ? 'No recent usage' : `${fmtFigure(months)} months of stock left`;
  return a.projectedStockoutDate ? `${cover}, runs out ${dayjs(a.projectedStockoutDate).format('D MMM YYYY')}` : cover;
};

/**
 * Nipple items that must be ordered today to arrive before stock runs out.
 * Renders nothing without alerts, so its neighbour takes the whole row.
 */
const NippleAlertCard: React.FC<{ nav: (path: string) => void }> = ({ nav }) => {
  const [alerts, setAlerts] = useState<NippleImportAlert[]>([]);

  useEffect(() => {
    let active = true;
    void fetchNippleImportAlerts().then((data) => { if (active) setAlerts(data); });
    return () => { active = false; };
  }, []);

  // Least stock first.
  const rows = useMemo(
    () => [...alerts].sort((a, b) =>
      Number(a.coverageMonths) - Number(b.coverageMonths)
      || String(a.itemCode).localeCompare(String(b.itemCode), undefined, { numeric: true })),
    [alerts],
  );
  if (rows.length === 0) return null;

  const total = rows.reduce((sum, a) => sum + (Number(a.orderTodayQty) || 0), 0);
  return (
    <SectionCard
      title="Import Lead-Time Alert"
      subtitle={`${rows.length} nipple ${rows.length === 1 ? 'item' : 'items'}`}
      extra={
        <Button size="small" type="primary" onClick={() => nav(NIPPLE_DEMAND_PATH)}>
          Review &amp; Place PO <RightOutlined />
        </Button>
      }
    >
      <div className="dh-moment__head">
        <span className="dh-figure">{fmtInt(total)} <small>GRS</small></span>
        <span className="dh-muted">to order today</span>
      </div>
      <ul className="dh-rows dh-rows--scroll">
        {rows.map((a) => {
          const late = Number(a.coverageMonths) < Number(a.importLeadTimeMonths);
          return (
            <li key={a.itemId || a.itemCode}>
              <button type="button" className="dh-row" onClick={() => nav(NIPPLE_DEMAND_PATH)}>
                <span className="dh-row__main">
                  <strong title={a.itemName}>{a.itemName}</strong>
                  <span className="dh-muted">{a.itemCode}</span>
                </span>
                <span className="dh-row__side">
                  <strong>{fmtInt(a.orderTodayQty)} GRS</strong>
                  <span className={late ? 'dh-error' : 'dh-warning'}>{coverText(a)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
};

export default NippleAlertCard;
