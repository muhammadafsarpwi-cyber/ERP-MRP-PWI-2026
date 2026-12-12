import React, { useState } from 'react';
import { ConfigProvider, Segmented } from 'antd';
import { fmtCompact, fmtQty } from '../dashboard/dashboardShared';
import { useHeroTone } from './primitives';
import SpotlightCard from './SpotlightCard';
import { percentChange } from './dashboard2027Data';
import type { DispatchDigest, SalesDigest } from './dashboard2027Data';

type View = 'Dispatched' | 'Invoiced';

interface SalesSpotlightCardProps {
  dispatch: DispatchDigest | null;
  sales: SalesDigest | null;
  changeLabel: string;
  scopeKey: string;
  loading: boolean;
}

const plural = (count: number, one: string, many: string): string => `${fmtQty(count)} ${count === 1 ? one : many}`;
const pkr = (value: number): string => `PKR ${fmtCompact(value)}`;

const valueText = (dispatch: DispatchDigest): string => {
  if (dispatch.deliveryCount === 0) return 'Nothing to value yet';
  if (dispatch.estimatedValue <= 0) return 'No prices on these delivery notes';
  const unpriced = dispatch.unpricedLines
    ? ` (${plural(dispatch.unpricedLines, 'line', 'lines')} without a price)`
    : '';
  return `Est. order value ${pkr(dispatch.estimatedValue)}${unpriced}`;
};

const paidText = (sales: SalesDigest): string => {
  if (sales.gross <= 0) return 'No invoiced amount';
  return `${pkr(sales.paid)} paid (${((sales.paid / sales.gross) * 100).toFixed(1)}%)`;
};

/** Dark hero card: goods dispatched, or amounts invoiced and paid. */
const SalesSpotlightCard: React.FC<SalesSpotlightCardProps> = ({ dispatch, sales, changeLabel, scopeKey, loading }) => {
  const hero = useHeroTone('charcoal');
  const [choice, setChoice] = useState<View | null>(null);
  const view: View = choice ?? (!dispatch && sales ? 'Invoiced' : 'Dispatched');

  const extra = (
    <ConfigProvider
      theme={{
        components: {
          Segmented: {
            trackBg: hero.badge,
            itemColor: hero.inkSoft,
            itemHoverColor: hero.ink,
            itemHoverBg: hero.badge,
            itemSelectedBg: hero.ink,
            itemSelectedColor: hero.background,
          },
        },
      }}
    >
      <Segmented<View>
        size="small"
        aria-label="Sales figures"
        options={['Dispatched', 'Invoiced']}
        value={view}
        onChange={setChoice}
      />
    </ConfigProvider>
  );
  const shared = { tone: 'charcoal', chart: 'line', extra, chartKey: `${scopeKey}|${view}`, loading } as const;

  if (view === 'Dispatched') {
    return (
      <SpotlightCard
        {...shared}
        title="Total Dispatched"
        headline={dispatch && `${fmtQty(Math.round(dispatch.quantity))} ${dispatch.unit}`}
        exact={dispatch?.total}
        caption={dispatch
          ? `${dispatch.packages ? `${dispatch.packages} · ` : ''}${plural(dispatch.deliveryCount, 'delivery', 'deliveries')}`
          : 'Delivery notes could not be loaded'}
        change={null}
        detail={dispatch ? valueText(dispatch) : ''}
        series={dispatch?.series ?? []}
        formatValue={(v) => `${fmtQty(v)} ${dispatch?.unit ?? ''}`}
      />
    );
  }

  return (
    <SpotlightCard
      {...shared}
      title="Gross Sales"
      headline={sales && pkr(sales.gross)}
      exact={sales ? `PKR ${fmtQty(Math.round(sales.gross))}` : undefined}
      caption={sales
        ? `${plural(sales.invoiceCount, 'invoice', 'invoices')} · ${paidText(sales)}`
        : 'Sales invoices could not be loaded'}
      change={sales && percentChange(sales.gross, sales.previousGross)}
      detail={sales && sales.previousGross > 0 ? changeLabel : 'No earlier period to compare'}
      series={sales?.series ?? []}
      formatValue={(v) => `PKR ${fmtQty(Math.round(v))}`}
    />
  );
};

export default SalesSpotlightCard;
