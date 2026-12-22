import React from 'react';
import { Skeleton } from 'antd';
import { formatMoney, type PoListSummary } from './purchaseOrderRegister';

/** Order value per currency for the whole filtered list. Currencies are never combined. */
const PoRegisterSummary: React.FC<{ summary: PoListSummary | null; divisionName?: string; loading: boolean }> = ({
  summary, divisionName, loading,
}) => {
  if (!summary) {
    return loading ? <div className="po-summary"><div className="po-summary-card"><Skeleton active title={false} paragraph={{ rows: 3 }} /></div></div> : null;
  }
  if (!summary.currencies.length) return null;
  return (
    <section className="po-summary" aria-label="Order value by currency">
      {summary.currencies.map((c) => (
        <div key={c.currencyCode} className="po-summary-card">
          <div className="po-summary-head">
            <span className="po-micro-label">Ordered value · {c.currencyCode}</span>
            <span className="po-summary-meta">
              {[divisionName, `${c.orders.toLocaleString('en-US')} ${c.orders === 1 ? 'order' : 'orders'}`].filter(Boolean).join(' · ')}
            </span>
          </div>
          <div className="po-summary-value"><small>{c.currencyCode}</small> {formatMoney(c.total)}</div>
          <dl className="po-summary-split">
            <div><dt className="po-micro-label">Paid</dt><dd>{formatMoney(c.paid)}</dd></div>
            <div><dt className="po-micro-label">Due</dt><dd>{formatMoney(c.due)}</dd></div>
          </dl>
        </div>
      ))}
    </section>
  );
};

export default PoRegisterSummary;
