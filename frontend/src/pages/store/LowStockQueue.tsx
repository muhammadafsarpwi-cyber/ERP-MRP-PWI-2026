import React from 'react';
import { Alert, Button, Spin } from 'antd';
import { useSearchParams } from 'react-router-dom';
import { useUserStore } from '../../store/userStore';
import type { DivisionAccess } from '../../hooks/usePermission';
import type { AllowedDivision } from '../../hooks/useAllowedDivisions';
import apiService from '../../services/api';
import PillSwitch from './components/reorder/PillSwitch';
import ReorderWorkbench from './components/reorder/ReorderWorkbench';
import ReplenishmentQueue from './ReplenishmentQueue';

/** Low Stock / Reorder: the reorder workbench, and the queue of automatic replenishment requests. */
export interface LowStockViewProps {
  viewSwitch: React.ReactNode;
  divisions: AllowedDivision[];
  initialDivisionId: string;
  locked: boolean;
  scopeKey: string;
}

const LowStockQueue: React.FC = () => {
  const user = useUserStore(state => state.user);
  if (!user?.id) return null;
  const access: DivisionAccess | undefined = user.divisions;
  const scopeKey = JSON.stringify([user.id, user.defaultCompanyId, access?.unrestricted,
    access?.items?.map(d => d.id), access?.permissionScopes?.['store.view']]);
  // Discard drafts, results and in-flight lookups when the account or its scope changes.
  return <ScopedLowStock key={scopeKey} scopeKey={scopeKey} access={access} />;
};

function ScopedLowStock({ scopeKey, access }: { scopeKey: string; access?: DivisionAccess }) {
  const [params, setParams] = useSearchParams();
  const [lookup, setLookup] = React.useState<AllowedDivision[]>();
  const [failed, setFailed] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const assigned = access?.items;
  const needsLookup = !assigned?.length && access?.unrestricted !== false;
  React.useEffect(() => {
    if (!needsLookup) return;
    let active = true;
    // The scoped dashboard lookup also works for operators without division master access.
    apiService.get<{ data: AllowedDivision[] }>('/dashboard/divisions')
      .then(res => { if (active) setLookup(res.data || []); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [needsLookup, attempt]);

  if (failed) return <Alert type="error" showIcon message="Could not load your divisions."
    action={<Button onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>Try again</Button>} />;
  if (needsLookup && !lookup) return <Spin aria-label="Loading divisions" />;
  const roleIds = access?.permissionScopes?.['store.view'];
  const divisions = (needsLookup ? lookup : assigned)?.filter(d => d.id && (!roleIds || roleIds.includes(d.id))) ?? [];
  if (!divisions.length) return <Alert type="warning" showIcon message="No divisions are available for Store." />;
  const initial = divisions.find(d => d.divisionCode === 'DIV-001-SPI')
    ?? divisions.find(d => d.divisionCode === 'DIV-SPD' || /^spoke division$/i.test(d.name.trim()))
    ?? divisions[0];
  const view = params.get('view') === 'queue' ? 'queue' : 'reorder';
  const viewSwitch = (
    <PillSwitch label="Low stock section" value={view}
      options={[{ value: 'reorder', label: 'Reorder Workbench' }, { value: 'queue', label: 'Replenishment Queue' }]}
      onChange={(next) => setParams(next === 'queue' ? { view: 'queue' } : {}, { replace: true })} />
  );
  const props = { viewSwitch, divisions, initialDivisionId: initial.id, locked: divisions.length === 1, scopeKey };
  return view === 'queue' ? <ReplenishmentQueue {...props} /> : <ReorderWorkbench {...props} />;
}

export default LowStockQueue;
