import React from 'react';
import { useSearchParams } from 'react-router-dom';
import PillSwitch from './components/reorder/PillSwitch';
import ReorderWorkbench from './components/reorder/ReorderWorkbench';
import ReplenishmentQueue from './ReplenishmentQueue';

/** Low Stock / Reorder: the reorder workbench, and the queue of automatic replenishment requests. */
const LowStockQueue: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'queue' ? 'queue' : 'reorder';
  const viewSwitch = (
    <PillSwitch label="Low stock section" value={view}
      options={[{ value: 'reorder', label: 'Reorder Workbench' }, { value: 'queue', label: 'Replenishment Queue' }]}
      onChange={(next) => setParams(next === 'queue' ? { view: 'queue' } : {}, { replace: true })} />
  );
  return view === 'queue' ? <ReplenishmentQueue viewSwitch={viewSwitch} /> : <ReorderWorkbench viewSwitch={viewSwitch} />;
};

export default LowStockQueue;
