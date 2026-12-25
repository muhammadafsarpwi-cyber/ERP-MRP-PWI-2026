import React, { useEffect, useMemo, useState } from 'react';
import apiService from '../../services/api';
import type { PeLinerDemandItem } from '../analytics/peLinerDemandRows';
import { fmtInt } from './dashboardHomeUi';
import ImportAlertCard, { coverText } from './ImportAlertCard';
import { peLinerAlerts } from './peLinerAlerts';

/**
 * PE Liners that must be ordered today to arrive before stock runs out.
 * Renders nothing without alerts, or for a user who may not view inventory.
 */
const PeLinerAlertCard: React.FC<{ nav: (path: string) => void }> = ({ nav }) => {
  const [items, setItems] = useState<PeLinerDemandItem[]>([]);

  useEffect(() => {
    let active = true;
    apiService
      .get<{ data?: PeLinerDemandItem[] }>('/inventory/import-demand/pe-liner', undefined, { silent: true })
      .then((res) => { if (active) setItems(Array.isArray(res?.data) ? res.data : []); })
      .catch((err) => { console.warn('PE Liner alerts could not be loaded:', err); });
    return () => { active = false; };
  }, []);

  const { alerts, needsReview } = useMemo(() => peLinerAlerts(items), [items]);
  if (alerts.length === 0 && needsReview === 0) return null;

  const total = alerts.reduce((sum, a) => sum + a.orderTodayQty, 0);
  const totalKg = alerts.reduce((sum, a) => sum + (a.orderTodayKg ?? 0), 0);
  return (
    <ImportAlertCard
      title="Imported PE Liner Lead-Time Alert"
      subtitle={`${alerts.length} PE Liner ${alerts.length === 1 ? 'item' : 'items'}`}
      total={<>{fmtInt(total)} <small>M</small>{totalKg > 0 && <small className="dh-sub">{fmtInt(totalKg)} KG</small>}</>}
      note={needsReview > 0 ? `${needsReview} more ${needsReview === 1 ? 'item needs' : 'items need'} a unit review` : undefined}
      rows={alerts.map((a) => ({
        key: a.itemId,
        name: a.itemName,
        detail: `${a.itemCode} · ${fmtInt(a.stock)} M in stock`,
        quantity: `${fmtInt(a.orderTodayQty)} M${a.orderTodayKg ? ` · ${fmtInt(a.orderTodayKg)} KG` : ''}`,
        // Open orders can exceed stock and shipments, which leaves nothing rather than less than nothing.
        cover: coverText(Math.max(0, a.coverageMonths), a.projectedStockoutDate),
        late: a.coverageMonths < a.importLeadTimeMonths,
      }))}
      onOpen={() => nav('/inventory/pe-liner-demand')}
    />
  );
};

export default PeLinerAlertCard;
