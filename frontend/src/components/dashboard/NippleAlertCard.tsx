import React, { useEffect, useMemo, useState } from 'react';
import { fetchNippleImportAlerts, type NippleImportAlert } from '../../services/nippleAlertsService';
import { fmtInt } from './dashboardHomeUi';
import ImportAlertCard, { coverText } from './ImportAlertCard';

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
    <ImportAlertCard
      title="Imported Nipple Lead-Time Alert"
      subtitle={`${rows.length} nipple ${rows.length === 1 ? 'item' : 'items'}`}
      total={<>{fmtInt(total)} <small>GRS</small></>}
      rows={rows.map((a) => ({
        key: a.itemId || a.itemCode,
        name: a.itemName,
        detail: a.itemCode,
        quantity: `${fmtInt(a.orderTodayQty)} GRS`,
        cover: coverText(a.coverageMonths, a.projectedStockoutDate),
        late: Number(a.coverageMonths) < Number(a.importLeadTimeMonths),
      }))}
      onOpen={() => nav('/inventory/nipple-demand')}
    />
  );
};

export default NippleAlertCard;
