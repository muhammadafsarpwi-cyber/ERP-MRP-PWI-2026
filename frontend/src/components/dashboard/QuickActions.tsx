import React from 'react';
import { SectionCard } from './dashboardShared';

const ACTIONS = [
  { label: 'Log Production', desc: 'Record a production entry', path: '/production/entries/select' },
  { label: 'Goods Receipt', desc: 'Confirm an inbound receipt', path: '/procurement/receipts' },
  { label: 'Transfer Stock', desc: 'Move stock between locations', path: '/inventory/transfers' },
  { label: 'Machines', desc: 'Machine list and capability', path: '/master-data/machines' },
];

const QuickActions: React.FC<{ nav: (path: string) => void }> = ({ nav }) => (
  <SectionCard title="Quick Actions">
    <div className="dh-quick">
      {ACTIONS.map((action) => (
        <button key={action.path} type="button" onClick={() => nav(action.path)}>
          <strong>{action.label}</strong>
          <span className="dh-muted">{action.desc}</span>
        </button>
      ))}
    </div>
  </SectionCard>
);

export default QuickActions;
