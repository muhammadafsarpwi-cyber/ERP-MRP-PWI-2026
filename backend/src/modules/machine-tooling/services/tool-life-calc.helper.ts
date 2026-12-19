import { EntityManager } from 'typeorm';
import { ComponentChange, ToolLifecycleStatus } from '../entities/component-change.entity';
import { numOrNull } from './machine-component.service';

export interface ComponentLifeSpec {
  id: string;
  machineId: string;
  machineIds: string[];
  itemId: string | null;
  componentCode: string;
  expectedLifeQuantity: number | null;
  minThreshold: number | null;
  maxThreshold: number | null;
}

/**
 * Fetch the live cumulative production counter per machine from real,
 * active, non-deleted `production_entries`.
 * Shared across Active Tools, Tool Life History, Change History, and Monthly Consumption.
 */
type ToolCounters = Map<string, number> & { byRun?: Map<string, number> };

export async function fetchLiveMachineCounters(
  manager: EntityManager | undefined,
  companyId: string,
  machineIds: string[],
  runs: Array<{ id: string }> = [],
): Promise<ToolCounters> {
  const counters: ToolCounters = new Map();
  const uniqueMachineIds = [...new Set(machineIds.filter(Boolean))];
  if (typeof manager?.query !== 'function') return counters;
  // Legacy SIN counters can include the installation day. Read single-mount
  // windows directly so backfilled entries cannot leak across a replacement.
  // Remounted tools keep their recorded session totals and standby gaps.
  const ids = runs.map(r => r.id).filter(Boolean);
  if (ids.length) {
    const totals = await manager.query(
      `SELECT cc.id, COALESCE(SUM(pe.actual_quantity), 0)::numeric(19,4) AS qty
         FROM component_changes cc
         LEFT JOIN production_entries pe ON pe.company_id = cc.company_id
          AND pe.machine_id = cc.machine_id AND pe.is_active AND pe.deleted_at IS NULL
          AND pe.entry_date >= cc.change_date
          AND pe.entry_date <= (COALESCE(cc.closed_at, NOW()) AT TIME ZONE 'Asia/Karachi')::date
        WHERE cc.company_id = $1 AND cc.id = ANY($2::uuid[]) AND cc.is_active
          AND cc.store_issue_id IS NOT NULL AND cc.lifecycle_status IN ('ACTIVE', 'CLOSED')
          AND COALESCE(jsonb_array_length(cc.mounting_sessions), 0) <= 1
        GROUP BY cc.id`,
      [companyId, ids],
    );
    counters.byRun = new Map(totals.map((r: { id: string; qty: string }) => [r.id, Number(r.qty)]));
  }
  if (!uniqueMachineIds.length) return counters;

  const rows = await manager.query(
    `SELECT machine_id, COALESCE(SUM(actual_quantity), 0)::numeric(19,4) AS counter_value
       FROM production_entries
      WHERE company_id = $1 AND machine_id = ANY($2) AND is_active = TRUE AND deleted_at IS NULL
      GROUP BY machine_id`,
    [companyId, uniqueMachineIds],
  );
  for (const r of rows || []) {
    counters.set(r.machine_id, numOrNull(r.counter_value) ?? 0);
  }
  return counters;
}

/**
 * Resolve cumulative production life for a `component_changes` record:
 *   - ACTIVE runs (`closedAt == null` and not STANDBY/CLOSED):
 *     accumulatedLifeBeforeCurrentSession + max(0, derivedCounter - productionCounterAfter)
 *     (or `derivedCounter` when `productionCounterAfter` is null).
 *   - Legacy manual snapshot rows without counters/ACTIVE lifecycle preserve stored `productionSincePrevious`.
 *   - STANDBY / CLOSED runs: stored `productionSincePrevious` (or `accumulatedLifeBeforeCurrentSession`).
 */
export function computeChangeCumulativeLife(
  change: Pick<
    ComponentChange,
    | 'machineId'
    | 'closedAt'
    | 'lifecycleStatus'
    | 'productionCounterAfter'
    | 'accumulatedLifeBeforeCurrentSession'
    | 'productionSincePrevious'
  > & { id?: string },
  liveCounters: ToolCounters,
): number {
  const windowTotal = change.id ? liveCounters.byRun?.get(change.id) : undefined;
  if (windowTotal !== undefined) return windowTotal;
  const installCounter = numOrNull(change.productionCounterAfter);
  const priorAccumulated = numOrNull(change.accumulatedLifeBeforeCurrentSession) ?? 0;
  const storedLife = numOrNull(change.productionSincePrevious);

  const isExplicitLegacySnapshot =
    (change.closedAt === null || change.closedAt === undefined) &&
    change.lifecycleStatus !== ToolLifecycleStatus.ACTIVE &&
    installCounter === null &&
    storedLife !== null;
  if (isExplicitLegacySnapshot) {
    return storedLife;
  }

  const isActive =
    (change.closedAt === null || change.closedAt === undefined) &&
    change.lifecycleStatus !== ToolLifecycleStatus.STANDBY &&
    change.lifecycleStatus !== ToolLifecycleStatus.CLOSED;

  if (isActive) {
    const derived = liveCounters.get(change.machineId) ?? 0;
    const currentSessionUsed =
      installCounter !== null ? Math.max(0, Number((derived - installCounter).toFixed(4))) : derived;
    return Number((priorAccumulated + currentSessionUsed).toFixed(4));
  }

  return storedLife ?? priorAccumulated;
}

/**
 * Load active `machine_components` specs for the company so Expected Life & Life Window
 * configured in Tool & Component Setup link cleanly onto Active Tools & Tool Life History runs
 * by componentId, (machineId + itemId/componentCode), or global itemId/componentCode.
 */
export async function fetchComponentLifeSpecs(
  manager: EntityManager | undefined,
  companyId: string,
): Promise<ComponentLifeSpec[]> {
  if (typeof manager?.query !== 'function') return [];
  try {
    const rows = await manager.query(
      `SELECT id, machine_id, machine_ids, item_id, component_code,
              expected_life_quantity, min_threshold, max_threshold
         FROM machine_components
        WHERE company_id = $1 AND is_active = TRUE`,
      [companyId],
    );
    return (rows || []).map((r: any) => {
      const mIds = Array.isArray(r.machine_ids) && r.machine_ids.length > 0
        ? r.machine_ids.map(String)
        : r.machine_id
          ? [String(r.machine_id)]
          : [];
      return {
        id: r.id,
        machineId: r.machine_id,
        machineIds: mIds,
        itemId: r.item_id ?? null,
        componentCode: String(r.component_code || ''),
        expectedLifeQuantity: numOrNull(r.expected_life_quantity),
        minThreshold: numOrNull(r.min_threshold),
        maxThreshold: numOrNull(r.max_threshold),
      };
    });
  } catch {
    return [];
  }
}

export function resolveComponentLifeSpec(
  change: { machineId: string; component?: any },
  specs: ComponentLifeSpec[],
): {
  expectedLifeQuantity: number | null;
  minThreshold: number | null;
  maxThreshold: number | null;
} {
  const comp = change.component;
  const ownExpected = numOrNull(comp?.expectedLifeQuantity);
  const ownMin = numOrNull(comp?.minThreshold);
  const ownMax = numOrNull(comp?.maxThreshold);

  if (ownExpected !== null && ownMin !== null && ownMax !== null) {
    return { expectedLifeQuantity: ownExpected, minThreshold: ownMin, maxThreshold: ownMax };
  }

  const itemId = comp?.itemId ?? comp?.item?.id ?? null;
  const codeLower = String(comp?.componentCode || '').trim().toLowerCase();
  const machineId = change.machineId;
  const matchesMachine = (s: ComponentLifeSpec) =>
    s.machineId === machineId || s.machineIds.includes(machineId);

  const byId = comp?.id ? specs.find((s) => s.id === comp.id && s.expectedLifeQuantity !== null) : undefined;
  const sameMachineMatch = specs.find(
    (s) =>
      s.expectedLifeQuantity !== null &&
      matchesMachine(s) &&
      ((itemId && s.itemId === itemId) || (codeLower && s.componentCode.toLowerCase() === codeLower)),
  );
  const globalMatch = specs.find(
    (s) =>
      s.expectedLifeQuantity !== null &&
      ((itemId && s.itemId === itemId) || (codeLower && s.componentCode.toLowerCase() === codeLower)),
  );

  const fallback = byId || sameMachineMatch || globalMatch;
  return {
    expectedLifeQuantity: ownExpected ?? fallback?.expectedLifeQuantity ?? null,
    minThreshold: ownMin ?? fallback?.minThreshold ?? null,
    maxThreshold: ownMax ?? fallback?.maxThreshold ?? null,
  };
}
