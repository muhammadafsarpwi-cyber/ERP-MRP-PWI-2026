import { BadRequestException } from '@nestjs/common';

/**
 * Read-side helpers for company settings stored in `system_settings`
 * (Settings → Inventory & Store Options, Edit Lock & Approval Rules).
 *
 * They use raw SQL so any service can call them with the EntityManager /
 * Repository / DataSource it already has, without importing SettingsModule.
 * Every reader is defensive: when the setting is missing or unreadable the
 * historical behaviour applies.
 */

interface Queryable {
  query?: (sql: string, params?: unknown[]) => Promise<any>;
}

export async function readCompanySetting(
  db: Queryable | null | undefined,
  companyId: string | null | undefined,
  key: string,
): Promise<Record<string, any> | null> {
  if (!db || typeof db.query !== 'function') return null;
  try {
    const rows = await db.query(
      `SELECT value FROM system_settings
        WHERE setting_key = $1 AND ($2::uuid IS NULL OR company_id = $2::uuid)
        ORDER BY updated_at DESC LIMIT 1`,
      [key, companyId || null],
    );
    const value = Array.isArray(rows) ? rows[0]?.value : null;
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

// ── Inventory & Store Options ─────────────────────────────────────────────

/** Company default for negative stock (an item / warehouse policy overrides it). Default: not allowed. */
export async function companyAllowsNegativeStock(db: Queryable | null | undefined, companyId?: string | null): Promise<boolean> {
  const v = await readCompanySetting(db, companyId, 'inventory_store');
  return v?.allowNegativeStock === true;
}

/** Multiplier applied to minimum stock for low-stock alerts (1 = at or below minimum). */
export async function lowStockThresholdFactor(db: Queryable | null | undefined, companyId?: string | null): Promise<number> {
  const v = await readCompanySetting(db, companyId, 'inventory_store');
  const pct = Number(v?.lowStockBufferPercent);
  return Number.isFinite(pct) && pct > 0 && pct <= 500 ? 1 + pct / 100 : 1;
}

// ── Edit Lock & Approval Rules ────────────────────────────────────────────

export interface EditLockCheck {
  companyId?: string | null;
  /** e.g. "Sales invoice SI-2026-00012" */
  documentLabel: string;
  /** Document date (YYYY-MM-DD or a Date). */
  documentDate?: string | Date | null;
  /** Draft / pending documents may still be edited inside the edit window. */
  isDraft: boolean;
  isAdmin: boolean;
  action?: 'edited' | 'cancelled';
}

const toIsoDay = (d: string | Date | null | undefined): string | null => {
  if (!d) return null;
  const s = d instanceof Date ? d.toISOString() : String(d);
  const day = s.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
};

/** Pure rule check (exported for tests). Returns an English error message or null. */
export function editLockViolation(
  settings: { periodLockDate?: string | null; adminEditWindowDays?: number } | null,
  check: EditLockCheck,
  today: Date = new Date(),
): string | null {
  if (!settings) return null;
  const action = check.action || 'edited';
  const docDay = toIsoDay(check.documentDate);
  const lockDay = typeof settings.periodLockDate === 'string' ? settings.periodLockDate : null;
  if (lockDay && docDay && docDay <= lockDay) {
    return `${check.documentLabel} is dated ${docDay}, inside the closed period (up to ${lockDay}), and cannot be ${action}. An Administrator can change the closed period in Settings → Edit Lock & Approval Rules.`;
  }
  const windowDays = Number(settings.adminEditWindowDays || 0);
  if (!check.isDraft && check.isAdmin && windowDays > 0 && docDay) {
    const ageDays = Math.floor((Date.parse(toIsoDay(today)!) - Date.parse(docDay)) / 86_400_000);
    if (ageDays > windowDays) {
      return `${check.documentLabel} is ${ageDays} days old. Posted documents can be ${action} only within ${windowDays} days of their date (Settings → Edit Lock & Approval Rules).`;
    }
  }
  return null;
}

/** Throws a 400 when Settings → Edit Lock & Approval Rules forbids the change. */
export async function assertDocumentEditable(db: Queryable | null | undefined, check: EditLockCheck): Promise<void> {
  const settings = await readCompanySetting(db, check.companyId, 'edit_lock');
  const message = editLockViolation(settings as any, check);
  if (message) throw new BadRequestException(message);
}
