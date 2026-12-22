import React, { useMemo, useState } from 'react';
import { Empty, Input, Select, Tooltip, theme } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { ChartPanel } from './ChartPanel';
import { fmt, naturalCompare, type PmRow, type ReliabilityRow } from './model';

type Health = 'operational' | 'repair' | 'pm';
const HEALTH_LABEL: Record<Health, string> = { operational: 'Operational', repair: 'Under Repair', pm: 'PM Overdue' };
/** Open job cards that mean the machine is still being worked on (not those only awaiting supervisor review). */
const ACTIVE_REPAIR = new Set(['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'WAITING_FOR_PARTS', 'REJECTED']);
const PRIORITY_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };

/** PWI stage order for department filters: Spoke, then Control Cable; anything else after, by name. */
const STAGES = ['straightener', 'swagging', 'spoke', 'spoke plating', 'spoke packing', 'flattening', 'spiral', 'pvc', 'packing', 'cutting & packing'];
const stageRank = (name: string) => {
  const i = STAGES.indexOf(name.trim().toLowerCase().replace(/\s+and\s+/g, ' & '));
  return i === -1 ? STAGES.length : i;
};

const hours = (n: number | null) => (n == null ? '—' : `${fmt(n, n >= 100 ? 0 : 1)} h`);
const shortPkr = (n: number) => (n >= 1e6 ? `${fmt(n / 1e6, 1)}M` : n >= 1e3 ? `${fmt(n / 1e3, 1)}k` : fmt(n, 0));

type Tile = ReliabilityRow & { machineId: string; health: Health; jobCardNo?: string; overdueDays?: number };

/**
 * Every machine in the division as a health tile, in natural machine-code order: live status, availability
 * bar and MTTR / MTBF / breakdowns-and-cost. Selecting a tile opens the machine's history.
 */
export function MachineHealthGrid({ machines, open, watchlist, inspect }: {
  machines: ReliabilityRow[];
  /** Job cards not yet closed, right now. */
  open: any[];
  watchlist: PmRow[];
  inspect: (machineId: string) => void;
}) {
  const { token: t } = theme.useToken();
  const [department, setDepartment] = useState('');
  const [search, setSearch] = useState('');
  const [health, setHealth] = useState<Health | 'all'>('all');

  const tiles = useMemo<Tile[]>(() => {
    const repairs = new Map<string, any>();
    for (const c of open) {
      const id = c.machineId || c.machine?.id;
      if (!id || !ACTIVE_REPAIR.has(String(c.currentStatus || '').toUpperCase())) continue;
      const prev = repairs.get(id);
      const rank = (x: any) => PRIORITY_RANK[String(x?.priority || 'MEDIUM').toUpperCase()] ?? 9;
      if (!prev || rank(c) < rank(prev)) repairs.set(id, c);
    }
    const overdue = new Map<string, number>();
    for (const w of watchlist) {
      if (w.status === 'Overdue' && w.machineId) overdue.set(w.machineId, Math.min(overdue.get(w.machineId) ?? 0, w.days));
    }
    return machines
      .filter((m): m is ReliabilityRow & { machineId: string } => Boolean(m.machineId))
      .map(m => {
        const card = repairs.get(m.machineId);
        if (card) return { ...m, health: 'repair' as const, jobCardNo: card.jobCardNo };
        if (overdue.has(m.machineId)) return { ...m, health: 'pm' as const, overdueDays: -(overdue.get(m.machineId) ?? 0) };
        return { ...m, health: 'operational' as const };
      })
      .sort((a, b) => naturalCompare(a.code || a.name, b.code || b.name));
  }, [machines, open, watchlist]);

  const departments = useMemo(() => [...new Set(tiles.map(m => m.department))]
    .sort((a, b) => stageRank(a) - stageRank(b) || naturalCompare(a, b)), [tiles]);
  const inDept = tiles.filter(m => !department || m.department === department);
  const q = search.trim().toLowerCase();
  const searched = inDept.filter(m => !q || `${m.code} ${m.name}`.toLowerCase().includes(q));
  const shown = searched.filter(m => health === 'all' || m.health === health);
  const countOf = (h: Health) => searched.filter(m => m.health === h).length;

  const healthColor: Record<Health, string> = { operational: t.colorSuccess, repair: t.colorError, pm: t.colorWarning };

  return (
    <ChartPanel title="Machine Health & Reliability"
      subtitle="Every machine in the division, in machine-code order. Select a machine for its maintenance history and spare parts."
      context={<span>{fmt(countOf('operational'), 0)} operational · {fmt(countOf('repair'), 0)} under repair · {fmt(countOf('pm'), 0)} PM overdue</span>}>
      <style>{`
        .md-mh-tools{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-bottom:${t.marginLG}px}
        .md-mh-tools .md-switch{flex-wrap:wrap;max-width:100%}
        /* Tiles are at least 290px and never narrower than a quarter of the row, so a row holds four at most. */
        .md-mh-grid{display:grid;min-width:0;gap:${t.marginLG}px;
          grid-template-columns:repeat(auto-fill,minmax(min(100%,max(290px,calc((100% - ${3 * t.marginLG + 1}px) / 4))),1fr))}
        .md-mh{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:14px;width:100%;box-sizing:border-box;text-align:left;padding:18px;border-radius:14px;border:1px solid ${t.colorBorderSecondary};
          background:${t.colorBgContainer};color:${t.colorText};font:inherit;cursor:pointer;min-width:0;
          box-shadow:${t.boxShadowTertiary};transition:border-color .18s,box-shadow .18s,transform .18s}
        .md-mh:hover{border-color:${t.colorPrimaryHover};box-shadow:${t.boxShadowSecondary};transform:translateY(-1px)}
        .md-mh:focus-visible{outline:2px solid ${t.colorPrimaryHover};outline-offset:2px}
        .md-mh>*,.md-mh-head>*{min-width:0}
        .md-mh-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px}
        .md-mh small{overflow-wrap:anywhere}
        .md-mh-code{font-size:18px;font-weight:700;letter-spacing:-.01em;line-height:1.2}
        .md-mh-pill{display:inline-flex;align-items:center;gap:6px;max-width:100%;box-sizing:border-box;padding:3px 10px;border-radius:14px;font-size:${t.fontSizeSM}px;font-weight:600;
          overflow-wrap:anywhere;color:var(--md-h);background:color-mix(in srgb,var(--md-h) 12%,transparent);border:1px solid color-mix(in srgb,var(--md-h) 32%,transparent)}
        .md-mh-pill i{flex:none;width:7px;height:7px;border-radius:50%;background:var(--md-h)}
        .md-mh-bar{display:flex;height:8px;border-radius:999px;overflow:hidden;background:${t.colorFillSecondary}}
        .md-mh-bar span{display:block;height:100%}
        .md-mh-metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px;padding-top:12px;border-top:1px solid ${t.colorBorderSecondary}}
        .md-mh-metrics div{display:grid;gap:2px;min-width:0}
        .md-mh-metrics .md-mh-wide{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:2px 10px}
        .md-mh-metrics strong{font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
      `}</style>
      <div className="md-mh-tools">
        <Select aria-label="Department" value={department} onChange={setDepartment} style={{ minWidth: 220 }}
          options={[{ value: '', label: 'All Departments' }, ...departments.map(d => ({ value: d, label: d }))]} />
        <Input allowClear prefix={<SearchOutlined />} placeholder="Search machine code or name" value={search}
          onChange={e => setSearch(e.target.value)} aria-label="Search machines" style={{ width: 260 }} />
        <div className="md-switch" role="group" aria-label="Machine status" style={{ marginInlineStart: 'auto' }}>
          {(['all', 'operational', 'repair', 'pm'] as const).map(h => (
            <button key={h} type="button" aria-pressed={health === h} onClick={() => setHealth(h)}>
              {h === 'all' ? `All ${fmt(searched.length, 0)}` : `${HEALTH_LABEL[h]} ${fmt(countOf(h), 0)}`}
            </button>
          ))}
        </div>
      </div>
      {!shown.length ? <Empty description={tiles.length ? 'No machines match these filters.' : 'No machines in this division.'} /> : (
        <div className="md-mh-grid">
          {shown.map(m => {
            const avail = m.availability;
            const pill = m.health === 'repair' ? `Under Repair${m.jobCardNo ? ` · ${m.jobCardNo}` : ''}`
              : m.health === 'pm' ? `PM Overdue${m.overdueDays ? ` · ${fmt(m.overdueDays, 0)} d` : ''}` : 'Operational';
            return (
              <button key={m.machineId} type="button" className="md-mh" onClick={() => inspect(m.machineId)}
                aria-label={`${m.code || m.name}, ${pill}. Open maintenance history.`}>
                <div style={{ display: 'grid', gap: 4 }}>
                  <div className="md-mh-head">
                    <span className="md-mh-code">{m.code || m.name}</span>
                    <span className="md-mh-pill" style={{ '--md-h': healthColor[m.health] } as React.CSSProperties}><i aria-hidden />{pill}</span>
                  </div>
                  <small>{m.code && m.name !== m.code ? `${m.name} · ` : ''}{m.department}</small>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 6 }}>
                  <div className="md-between" style={{ gap: 8 }}>
                    <span className="md-label">Availability</span>
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{avail == null ? '—' : `${fmt(avail, 1)}%`}</strong>
                  </div>
                  <Tooltip title={avail == null ? 'No planned hours in this period for this machine.'
                    : `Uptime ${fmt(avail, 1)}% · ${fmt(m.lost, 1)} h lost of ${fmt(m.hours, 0)} planned h · Breakdown downtime ${fmt(m.downtime, 1)} clock h`}>
                    <div className="md-mh-bar" aria-hidden>
                      {avail != null && <>
                        <span style={{ width: `${Math.max(0, Math.min(100, avail))}%`, background: t.colorSuccess }} />
                        <span style={{ width: `${Math.max(0, 100 - avail)}%`, background: t.colorError }} />
                      </>}
                    </div>
                  </Tooltip>
                  {m.plan && <small>{m.plan}</small>}
                </div>
                <div className="md-mh-metrics">
                  <div><span className="md-label">MTTR</span><strong>{hours(m.mttr)}</strong></div>
                  <div><span className="md-label">MTBF</span><strong>{hours(m.mtbf)}</strong></div>
                  <div className="md-mh-wide">
                    <span className="md-label">Breakdowns / Cost</span>
                    <strong>{fmt(m.breakdowns, 0)} · {shortPkr(m.partsCost)}</strong>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </ChartPanel>
  );
}
