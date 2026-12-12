import { resolveRoutePermissions } from './navigationConfig';

/** Page that shows a notification's record. Only job cards and customers can be opened directly by id. */
const ROUTES: Record<string, (id: string) => string> = {
  job_card: (id) => `/maintenance/job-cards/${id}`,
  customer: (id) => `/customers?customerId=${encodeURIComponent(id)}&tab=overview`,
  sales_order: () => '/sales/orders',
  sales_invoice: () => '/sales/invoices',
  purchase_requisition: () => '/procurement/requisitions',
  purchase_order: () => '/procurement/orders',
  goods_receipt: () => '/procurement/receipts',
  purchase_invoice: () => '/procurement/invoices',
  user: () => '/admin/users',
};

/** Null when there is no such page or the user may not open it. */
export function notificationRoute(
  entityType: string | null | undefined,
  entityId: string | null | undefined,
  canAny: (...codes: string[]) => boolean,
): string | null {
  const build = ROUTES[String(entityType || '').toLowerCase()];
  if (!build || !entityId) return null;
  const route = build(entityId);
  const required = resolveRoutePermissions(route.split('?')[0]);
  return required.length === 0 || canAny(...required) ? route : null;
}
