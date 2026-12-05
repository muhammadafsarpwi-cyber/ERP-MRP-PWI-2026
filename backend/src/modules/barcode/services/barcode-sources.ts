import { BarcodeEntityType } from '../entities/barcode.entity';

export const SALES_BARCODE_PERMISSIONS = {
  [BarcodeEntityType.GATE_PASS]: 'sales.deliveries.view',
  [BarcodeEntityType.INVOICE]: 'sales.invoices.view',
} as const;
export type SalesBarcodeType = keyof typeof SALES_BARCODE_PERMISSIONS;
export type SalesBarcodeScopes = Record<SalesBarcodeType, string[] | undefined>;
export const SALES_BARCODE_TYPES = Object.keys(SALES_BARCODE_PERMISSIONS) as SalesBarcodeType[];

export function isSalesBarcode(type: BarcodeEntityType): type is SalesBarcodeType {
  return Object.prototype.hasOwnProperty.call(SALES_BARCODE_PERMISSIONS, type);
}

export const BARCODE_VIEW_PERMISSIONS = {
  ...SALES_BARCODE_PERMISSIONS,
  [BarcodeEntityType.SUPPLIER]: 'procurement.supplier.view',
} as const;
export type PermissionedBarcodeType = keyof typeof BARCODE_VIEW_PERMISSIONS;
export type BarcodeViewScopes = Record<PermissionedBarcodeType, string[] | undefined>;

export function isPermissionedBarcode(type: BarcodeEntityType): type is PermissionedBarcodeType {
  return Object.prototype.hasOwnProperty.call(BARCODE_VIEW_PERMISSIONS, type);
}

interface BarcodeSource {
  from: string;
  eligible: string;
  division: string;
  companyWide?: boolean;
  code: string;
  label: string;
  aliases?: string[];
  value?: string;
  sourceBarcode?: string;
}

export const BARCODE_SOURCES: Record<BarcodeEntityType, BarcodeSource> = {
  ITEM: {
    from: 'items s',
    eligible: 's.is_active',
    division: 's.division_id',
    companyWide: true,
    code: 's.item_code',
    label: 's.name',
    value: "NULLIF(BTRIM(s.barcode), '')",
    aliases: [
      's.sku',
      's.name',
      's.barcode',
    ],
    sourceBarcode: 's.barcode',
  },
  CUSTOMER: {
    from: 'customers s',
    eligible: 's.is_active AND s.deleted_at IS NULL',
    division: 's.division_id',
    companyWide: true,
    code: 's.customer_code',
    label: 's.name',
    aliases: ['s.name'],
  },
  SUPPLIER: {
    from: 'public.suppliers s',
    // The supplier master deactivates records through status. Also exclude
    // soft-deleted rows in schemas that provide a deleted_at column.
    eligible: "s.is_active AND s.status = 'ACTIVE' AND (TO_JSONB(s)->>'deleted_at') IS NULL",
    division: 'NULL::uuid',
    companyWide: true,
    code: 's.supplier_code',
    label: 's.name',
    value: 's.supplier_code',
    aliases: ['s.name'],
  },
  MACHINE: {
    from: 'machines s',
    eligible: 's.is_active',
    division: 's.division_id',
    code: 's.machine_code',
    label: 's.machine_name',
    aliases: ['s.machine_name', 's.qr_code'],
    sourceBarcode: 's.qr_code',
  },
  WAREHOUSE: {
    from: 'warehouses s',
    eligible: 's.is_active',
    division: 's.division_id',
    code: 's.warehouse_code',
    label: 's.name',
    aliases: ['s.name'],
  },
  EMPLOYEE: {
    from: 'hr_employees s LEFT JOIN departments d ON d.id = s.department_id AND d.company_id = s.company_id',
    eligible: 's.is_active',
    division: 'd.division_id',
    code: 's.employee_code',
    label: "CONCAT_WS(' ', s.first_name, s.last_name)",
  },
  PRODUCTION_ENTRY: {
    from: 'production_entries s',
    eligible: 's.is_active AND s.deleted_at IS NULL',
    division: 's.division_id',
    code: "COALESCE(s.entry_number, 'PE-' || LEFT(s.id::text, 8))",
    label: "CONCAT('Production: ', s.machine_no, ' (', s.entry_date, ')')",
  },
  PRODUCTION_UNIT: {
    from: `production_units s
      LEFT JOIN production_entries pe ON pe.id = s.production_entry_id AND pe.company_id = s.company_id
      LEFT JOIN items i ON i.id = s.item_id AND i.company_id = s.company_id`,
    eligible: 's.is_active',
    division: 'COALESCE(pe.division_id, i.division_id)',
    code: 's.unit_serial_no',
    label: "CONCAT('Production Unit: ', s.unit_serial_no, ' (', s.coil_no, ')')",
    aliases: ['s.coil_no', 's.qr_payload', 's.barcode_payload'],
  },
  DISPATCH_PACKAGE: {
    from: `dispatch_packages s
      LEFT JOIN erp_sales.sales_deliveries sd ON sd.id = s.sales_delivery_id AND sd.company_id = s.company_id
      LEFT JOIN erp_sales.sales_orders so ON so.id = COALESCE(sd.sales_order_id, s.sales_order_id) AND so.company_id = s.company_id
      LEFT JOIN warehouses w ON w.id = s.warehouse_id AND w.company_id = s.company_id`,
    eligible: 's.is_active AND s.deleted_at IS NULL',
    division: 'COALESCE(so.division_id, w.division_id)',
    code: 's.package_no',
    label: "CONCAT_WS(' - ', s.package_no, s.customer_name)",
    aliases: ['s.package_qr_payload'],
  },
  JOB_CARD: {
    from: `maintenance_job_cards s
      LEFT JOIN machines m ON m.id = s.machine_id AND m.company_id = s.company_id`,
    eligible: 's.is_active AND s.deleted_at IS NULL',
    division: 'COALESCE(s.division_id, m.division_id)',
    code: 's.job_card_no',
    label: "CONCAT(s.job_card_no, ' - Job Card')",
  },
  GATE_PASS: {
    from: `erp_sales.sales_deliveries s
      LEFT JOIN erp_sales.sales_orders so ON so.id = s.sales_order_id AND so.company_id = s.company_id`,
    eligible: "s.deleted_at IS NULL AND NULLIF(BTRIM(s.gate_pass_number), '') IS NOT NULL",
    division: 'so.division_id',
    code: 'BTRIM(s.gate_pass_number)',
    label: "CONCAT('Outward Gate Pass: ', BTRIM(s.gate_pass_number))",
    value: 'BTRIM(s.gate_pass_number)',
    aliases: ['s.delivery_number'],
  },
  INVOICE: {
    from: `erp_sales.sales_invoices s
      LEFT JOIN erp_sales.customers c ON c.id = s.customer_id AND c.company_id = s.company_id
      LEFT JOIN erp_sales.sales_orders so ON so.id = s.sales_order_id AND so.company_id = s.company_id`,
    eligible: "s.deleted_at IS NULL AND NULLIF(BTRIM(s.invoice_no), '') IS NOT NULL",
    division: 'COALESCE(so.division_id, s.division_id)',
    code: 'BTRIM(s.invoice_no)',
    label: "CONCAT_WS(' - ', BTRIM(s.invoice_no), NULLIF(BTRIM(c.company_name), ''), TO_CHAR(s.invoice_date, 'YYYY-MM-DD'))",
    value: 'BTRIM(s.invoice_no)',
  },
};

export function sourceDivisionFilter(
  source: BarcodeSource,
  allowedDivisionIds: string[] | undefined,
  parameter: string,
): string {
  if (allowedDivisionIds === undefined) return 'TRUE';
  if (allowedDivisionIds.length === 0) return 'FALSE';
  const inScope = `${source.division} = ANY(CAST(${parameter} AS uuid[]))`;
  return source.companyWide ? `(${inScope} OR ${source.division} IS NULL)` : inScope;
}

// Raw queries represent unrestricted scope as NULL and an explicit deny as [].
export function boundSourceDivisionFilter(source: BarcodeSource, parameter: string): string {
  const ids = `CAST(${parameter} AS uuid[])`;
  const match = `${source.division} = ANY(${ids})`;
  const allowed = source.companyWide ? `(${match} OR ${source.division} IS NULL)` : match;
  return `(${ids} IS NULL OR (CARDINALITY(${ids}) > 0 AND ${allowed}))`;
}
