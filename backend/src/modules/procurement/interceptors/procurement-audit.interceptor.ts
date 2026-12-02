import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';

/**
 * Procurement document type for an API route (by its URL prefix). Routes not
 * listed are not audited by this interceptor.
 */
const ROUTE_TARGETS: Array<{ prefix: string; targetType: string; label: string }> = [
  { prefix: '/procurement/suppliers', targetType: 'SUPPLIER', label: 'Supplier' },
  { prefix: '/procurement/requisitions', targetType: 'PURCHASE_REQUISITION', label: 'Purchase requisition' },
  { prefix: '/procurement/rfqs', targetType: 'RFQ', label: 'Request for quotation' },
  { prefix: '/procurement/quotations', targetType: 'QUOTATION', label: 'Quotation' },
  { prefix: '/procurement/orders', targetType: 'PURCHASE_ORDER', label: 'Purchase order' },
  { prefix: '/procurement/receipts', targetType: 'GOODS_RECEIPT', label: 'Goods receipt' },
  { prefix: '/procurement/returns', targetType: 'PURCHASE_RETURN', label: 'Purchase return' },
  { prefix: '/procurement/invoices', targetType: 'PURCHASE_INVOICE', label: 'Purchase invoice' },
  { prefix: '/inventory/receipts/gate-pass', targetType: 'RAW_MATERIAL_RECEIPT', label: 'Raw material receipt' },
];

/** Route suffix (last path segment) -> audit action. */
const SUFFIX_ACTIONS: Record<string, string> = {
  submit: 'SUBMIT',
  approve: 'APPROVE',
  cancel: 'CANCEL',
  reopen: 'REOPEN',
  post: 'POST',
  close: 'CLOSE',
  send: 'SEND',
  evaluate: 'EVALUATE',
  select: 'SELECT',
  award: 'SELECT',
  reject: 'REJECT',
  receive: 'RECEIVE',
  inspect: 'INSPECT',
  accept: 'ACCEPT',
  ship: 'SHIP',
  complete: 'COMPLETE',
  'record-payment': 'PAYMENT',
  'convert-to-po': 'CONVERT_TO_PO',
  'import-updates': 'IMPORT_UPDATE',
  lines: 'UPDATE_LINES',
  suppliers: 'UPDATE_SUPPLIERS',
  items: 'UPDATE_ITEMS',
};

const CODE_FIELDS = [
  'poCode', 'receiptCode', 'grnNumber', 'invoiceCode', 'returnCode', 'requisitionCode',
  'rfqCode', 'quotationCode', 'supplierCode', 'gatePassNo', 'code',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ProcurementAuditEntry {
  action: string;
  targetType: string;
  label: string;
}

/** Pure mapping from an HTTP request to the audit action (exported for tests). */
export function resolveProcurementAudit(method: string, path: string): ProcurementAuditEntry | null {
  const m = String(method || '').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(m)) return null;
  const clean = String(path || '').split('?')[0].replace(/^\/api(\/v\d+)?/, '').replace(/\/+$/, '');
  const target = ROUTE_TARGETS.find((t) => clean === t.prefix || clean.startsWith(`${t.prefix}/`));
  if (!target) return null;
  const rest = clean.slice(target.prefix.length).split('/').filter(Boolean);
  // Document attachments / share actions are not document changes.
  if (rest.includes('documents') || rest.includes('whatsapp-share')) return null;

  let action: string;
  if (rest.length === 0) {
    action = m === 'POST' ? 'CREATE' : m === 'DELETE' ? 'DELETE' : 'UPDATE';
  } else if (rest.length === 1) {
    action = m === 'DELETE' ? 'DELETE' : m === 'POST' ? (SUFFIX_ACTIONS[rest[0]] || 'CREATE') : 'UPDATE';
  } else {
    const suffix = rest[rest.length - 1];
    action = SUFFIX_ACTIONS[suffix] || SUFFIX_ACTIONS[rest[1]] || (m === 'DELETE' ? 'DELETE' : 'UPDATE');
    if (m === 'DELETE' && ['lines', 'items'].includes(rest[1])) action = 'DELETE_LINE';
  }
  return { action, targetType: target.targetType, label: target.label };
}

function pickCode(data: any): string | null {
  if (!data || typeof data !== 'object') return null;
  for (const f of CODE_FIELDS) {
    if (data[f]) return String(data[f]);
  }
  return null;
}

/**
 * Writes one activity_logs row for every successful create / update /
 * approve / cancel / delete / reopen / post ... on a procurement document,
 * with the authenticated ERP user as the actor. Failures are never logged as
 * actions, and a logging failure never breaks the business request.
 */
@Injectable()
export class ProcurementAuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(ProcurementAuditInterceptor.name);

  constructor(@Optional() private readonly dataSource?: DataSource) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const entry = resolveProcurementAudit(req?.method, req?.originalUrl || req?.url);
    if (!entry || !this.dataSource) return next.handle();

    return next.handle().pipe(
      tap((response: any) => {
        void this.write(req, entry, response).catch((err) =>
          this.logger.warn(`Audit log write failed: ${err?.message || err}`),
        );
      }),
    );
  }

  private async write(req: any, entry: ProcurementAuditEntry, response: any): Promise<void> {
    const data = response && typeof response === 'object' && 'data' in response ? response.data : response;
    const targetId = String(req?.params?.id || data?.id || '') || null;
    const code = pickCode(data);
    const status = data && typeof data === 'object' && data.status ? String(data.status) : null;
    const actorId = req?.erpUser?.id && UUID_RE.test(String(req.erpUser.id)) ? String(req.erpUser.id) : null;
    const reason = req?.body?.reason ? ` Reason: ${String(req.body.reason).slice(0, 500)}.` : '';
    const forced = req?.body?.force === true || String(req?.query?.force) === 'true' ? ' Forced by an administrator.' : '';
    const details =
      `${entry.label} ${code || targetId || ''} - ${entry.action.replace(/_/g, ' ').toLowerCase()}` +
      `${status ? ` (status: ${status})` : ''}.${reason}${forced}`;

    await this.dataSource!.query(
      `INSERT INTO activity_logs (actor_user_id, actor_email, action, target_type, target_id, target_name, details, ip_address, user_agent, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $1)`,
      [
        actorId,
        req?.erpUser?.email || req?.user?.email || null,
        `PROCUREMENT_${entry.action}`,
        entry.targetType,
        targetId,
        code,
        details.replace(/\s+/g, ' ').trim(),
        req?.ip ? String(req.ip).slice(0, 45) : null,
        req?.headers?.['user-agent'] || null,
      ],
    );
  }
}
