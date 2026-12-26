import type { ComponentType } from 'react';
import {
  AimOutlined,
  ApartmentOutlined,
  AppstoreAddOutlined,
  AppstoreOutlined,
  ArrowDownOutlined,
  ArrowUpOutlined,
  BarcodeOutlined,
  BankOutlined,
  BarChartOutlined,
  BellOutlined,
  BranchesOutlined,
  PieChartOutlined,
  BugOutlined,
  BuildOutlined,
  CalculatorOutlined,
  CalendarOutlined,
  CarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  ClusterOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  EditOutlined,
  EnvironmentOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  HomeOutlined,
  InboxOutlined,
  KeyOutlined,
  LayoutOutlined,
  MailOutlined,
  MessageOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  QrcodeOutlined,
  RobotOutlined,
  RollbackOutlined,
  SafetyCertificateOutlined,
  ScissorOutlined,
  SafetyOutlined,
  ScanOutlined,
  ScheduleOutlined,
  CarryOutOutlined,
  SettingOutlined,
  ShoppingCartOutlined,
  SwapOutlined,
TagsOutlined,
  TeamOutlined,
  ToolOutlined,
  UserOutlined,
  UsergroupAddOutlined,
  WalletOutlined,

  UnorderedListOutlined,
  WarningOutlined,
  RiseOutlined,
  FieldTimeOutlined,
  HistoryOutlined,
} from '@ant-design/icons';
import {
  SETTINGS_NAV_ENTRIES,
  SETTINGS_NAV_KEYS,
  SETTINGS_VIEW_PERMISSIONS,
} from '../settings/settingsNavigationConfig';

/**
 * Centralized navigation metadata — the single source of truth for every
 * sidebar entry AND every page-header icon/title.
 *
 * Sidebar + PageHeader both consume this config so a page can never show a
 * different icon than its sidebar entry.
 */

export type NavColorToken =
  | 'primary'
  | 'info'
  | 'indigo'
  | 'success'
  | 'warning'
  | 'purple'
  | 'orange'
  | 'cyan'
  | 'violet'
  | 'neutral';

export interface NavItem {
  /** Unique navigation identity (Menu key). For leaf entries it is normally
   *  the route path; when the same existing route is exposed from a second
   *  context (e.g. a Store link into an existing Procurement/Inventory page),
   *  the key must remain globally unique while `path` carries the real route. */
  key: string;
  /** Actual destination route. Defaults to `key` when omitted, so existing
   *  entries keep their current behaviour unchanged. */
  path?: string;
  label: string;
  icon: ComponentType;
  color: NavColorToken;
  /**
   * Permission codes required to reveal this item in the Sidebar and to
   * permit access at the route level. Codes MUST match the ERP permission
   * seeds (see the persisted `permissions.permission_code` values).
   * Empty / undefined means "no permission required".
   */
  permissions?: string[];
  /** Shown only to the Administrator and Super Administrator roles, whatever permissions others hold. */
  adminOnly?: boolean;
}

export interface NavGroup extends NavItem {
  children: NavItem[];
}

export type NavEntry = NavItem | NavGroup;

/** Maps a semantic token to the theme CSS variable that drives its color. */
export const NAV_ICON_COLOR: Record<NavColorToken, string> = {
  primary: 'var(--theme-icon-primary)',
  info: 'var(--theme-icon-info)',
  indigo: 'var(--theme-icon-indigo)',
  success: 'var(--theme-icon-success)',
  warning: 'var(--theme-icon-warning)',
  purple: 'var(--theme-icon-purple)',
  orange: 'var(--theme-icon-orange)',
  cyan: 'var(--theme-icon-cyan)',
  violet: 'var(--theme-icon-violet)',
  neutral: 'var(--theme-icon-neutral)',
};

export function isNavGroup(entry: NavEntry): entry is NavGroup {
  return Array.isArray((entry as NavGroup).children);
}

/**
 * Sidebar queue entries for the Maintenance Job Card workflow. Each item is a
 * real navigation entry. The routes either point straight at the dedicated
 * page (Open Job Card → the New Job Card form, intentionally NOT a list and
 * carrying NO count badge) or carry a `statuses` / `status` query parameter
 * that pre-filters the Job Cards table to that workflow queue. The keys are
 * shared with the sidebar badge store so every queue shows its live DB count.
 *
 * Queue semantics (source of truth):
 *   started  = opened, not yet started             = OPEN + ASSIGNED
 *   closed   = started, work active, not closed    = IN_PROGRESS + ON_HOLD + WAITING_FOR_PARTS
 *   review   = closed by technician, awaiting check= PENDING_VERIFICATION
 *   returned = returned to technician for rework   = REJECTED
 *   complete = passed approval (final, view/report)= CLOSED + APPROVED (legacy)
 */
export const MAINTENANCE_QUEUE_NAV_KEYS = {
  all: '/maintenance/job-cards',
  open: '/maintenance/job-cards/new',
  started: '/maintenance/job-cards?statuses=OPEN,ASSIGNED',
  closed: '/maintenance/job-cards?statuses=IN_PROGRESS,ON_HOLD,WAITING_FOR_PARTS',
  review: '/maintenance/job-cards?status=PENDING_VERIFICATION',
  returned: '/maintenance/job-cards?status=REJECTED',
  complete: '/maintenance/job-cards?statuses=CLOSED,APPROVED',
} as const;

export type MaintenanceQueueNavKey = (typeof MAINTENANCE_QUEUE_NAV_KEYS)[keyof typeof MAINTENANCE_QUEUE_NAV_KEYS];

const PURCHASE_REQUISITIONS_PATH = '/procurement/requisitions';
const STORE_REQUISITION_PERMISSIONS = ['procurement.requisition.view', 'inventory.store.view', 'store.view'];

export const NAV_ENTRIES: NavEntry[] = [
  { key: '/dashboard', label: 'Dashboard', icon: DashboardOutlined, color: 'primary', permissions: ['workspace.dashboard.view'] },
  { key: '/dashboard-2027', label: '2027 Dashboard', icon: PieChartOutlined, color: 'primary', permissions: ['workspace.dashboard.view'] },

  { key: '/team-chat', label: 'Team Chat', icon: MessageOutlined, color: 'indigo', permissions: ['workspace.team_chat.view'] },

  { key: '/reports', label: 'Reports', icon: BarChartOutlined, color: 'success', permissions: ['workspace.reports.view'] },

  { key: '/ai-assistant', label: 'AI Assistant', icon: RobotOutlined, color: 'cyan', permissions: ['ai.assistant.view', 'ai.query'] },

  {
    key: 'organization',
    label: 'Organization',
    icon: BankOutlined,
    color: 'indigo',
    children: [
      { key: '/organization/companies', label: 'Companies', icon: BankOutlined, color: 'indigo', permissions: ['company.view'] },
      { key: '/organization/branches', label: 'Branches', icon: BranchesOutlined, color: 'indigo', permissions: ['branch.view'] },
      { key: '/organization/divisions', label: 'Divisions', icon: ApartmentOutlined, color: 'indigo', permissions: ['division.view'] },
      { key: '/organization/sections', label: 'Sections', icon: LayoutOutlined, color: 'indigo', permissions: ['section.view'] },
      { key: '/organization/departments', label: 'Departments', icon: TeamOutlined, color: 'indigo', permissions: ['department.view'] },
      { key: '/organization/warehouses', label: 'Warehouses', icon: HomeOutlined, color: 'indigo', permissions: ['warehouse.view'] },
      { key: '/organization/locations', label: 'Warehouse Locations', icon: EnvironmentOutlined, color: 'indigo', permissions: ['organization.warehouse_location.view'] },
    ],
  },

  {
    key: 'visitor-management',
    label: 'Visitor Management',
    icon: UsergroupAddOutlined,
    color: 'violet',
    children: [
      {
        key: '/visitor-management/visitors',
        label: 'Visitors',
        icon: TeamOutlined,
        color: 'violet',
        permissions: ['visitor.entry.view'],
      },
      {
        key: '/visitor-management/locations',
        label: 'Locations',
        icon: EnvironmentOutlined,
        color: 'violet',
        permissions: ['location.view'],
      },
    ],
  },

  {
    key: 'admin',
    label: 'Administration',
    icon: SafetyOutlined,
    color: 'warning',
    children: [
      { key: '/admin/users', label: 'Users', icon: TeamOutlined, color: 'warning', permissions: ['admin.users.view'] },
      { key: '/admin/roles', label: 'Roles', icon: SafetyCertificateOutlined, color: 'warning', permissions: ['admin.roles.view'] },
      { key: '/admin/permissions', label: 'Permissions', icon: KeyOutlined, color: 'warning', permissions: ['admin.permissions.view'] },
      { key: '/admin/permissions-matrix', label: 'Roles & Permissions', icon: SafetyCertificateOutlined, color: 'indigo', permissions: ['admin.matrix.view'] },
      { key: '/admin/recycle-bin', label: 'Recycle Bin', icon: DeleteOutlined, color: 'warning', permissions: ['admin.recycle_bin.view'] },
      { key: '/admin/login-audit', label: 'Login & Session Audit', icon: HistoryOutlined, color: 'warning', permissions: ['admin.users.view'], adminOnly: true },
    ],
  },

  {
    key: 'master-data',
    label: 'Master Data',
    icon: DatabaseOutlined,
    color: 'info',
    children: [
      { key: '/master-data/items', label: 'Products & Items', icon: DatabaseOutlined, color: 'info', permissions: ['item.view'] },
      { key: '/master-data/item-types', label: 'Item Types', icon: AppstoreOutlined, color: 'info', permissions: ['item_type.view'] },
      { key: '/master-data/categories', label: 'Item Categories', icon: TagsOutlined, color: 'info', permissions: ['item_category.view'] },
      { key: '/master-data/route-types', label: 'Route Types', icon: BranchesOutlined, color: 'info', permissions: ['item_route_type.view'] },
      { key: '/master-data/uom', label: 'Units of Measure', icon: CalculatorOutlined, color: 'info', permissions: ['uom.view'] },
      { key: '/master-data/uom-conversions', label: 'UOM Conversions', icon: SwapOutlined, color: 'info', permissions: ['uom_conversion.view'] },
      { key: '/master-data/machines', label: 'Machine Master', icon: ToolOutlined, color: 'info', permissions: ['manufacturing.machine.view'] },
      { key: '/master-data/operations', label: 'Operations', icon: SettingOutlined, color: 'info', permissions: ['manufacturing.operation.view'] },
      { key: '/production/targets', label: 'Machine Targets', icon: AimOutlined, color: 'info', permissions: ['manufacturing.machine_target.view'] },
    ],
  },

  {
    key: 'production',
    label: 'Production Department',
    icon: BuildOutlined,
    color: 'cyan',
    children: [
      { key: '/production/dashboard-2027', label: 'Production 2027 Dashboard', icon: DashboardOutlined, color: 'primary', permissions: ['manufacturing.dashboard.view'] },
      { key: '/production/dashboard', label: 'Production Dashboard', icon: DashboardOutlined, color: 'cyan', permissions: ['manufacturing.dashboard.view'] },
      { key: '/master-data/machine-tools', label: 'Machine Tools & Components', icon: ToolOutlined, color: 'info', permissions: ['manufacturing.tool_component.view', 'manufacturing.component_change.view'] },
      { key: '/production/open-stock', label: 'Production Item Open Stock', icon: DatabaseOutlined, color: 'cyan', permissions: ['manufacturing.open_stock.view'] },
      { key: '/production/receiving', label: 'Daily Raw Material Receiving', icon: InboxOutlined, color: 'success', permissions: ['manufacturing.material_receiving.view'] },
      { key: '/production/entries', label: 'Daily Production Entry', icon: EditOutlined, color: 'cyan', permissions: ['manufacturing.production.entries.view'] },
      { key: '/production/packing', label: 'Daily Packing Entry', icon: InboxOutlined, color: 'success', permissions: ['manufacturing.packing.view'] },
      { key: '/production/rework-returns', label: 'Production Rework & Return', icon: RollbackOutlined, color: 'warning', permissions: ['manufacturing.rework_return.view'] },
      { key: '/production/returns', label: 'Raw Material Return', icon: RollbackOutlined, color: 'warning', permissions: ['manufacturing.material_return.view'] },
      { key: '/production/receiving-report', label: 'Receiving & Return Report', icon: BarChartOutlined, color: 'violet', permissions: ['manufacturing.material_receiving.report'] },
      { key: '/production/units', label: 'Unit Serialization & Labels', icon: BarcodeOutlined, color: 'cyan', permissions: ['manufacturing.units.view'] },
      { key: 'production:dispatch:packages', path: '/dispatch/packages', label: 'Dispatch Packages & QR Scan', icon: QrcodeOutlined, color: 'cyan', permissions: ['sales.dispatch_packages.view'] },
      { key: '/production/bom', label: 'Bill of Materials', icon: ClusterOutlined, color: 'cyan', permissions: ['manufacturing.bom.view'] },
      { key: '/production/routings', label: 'Routing', icon: ApartmentOutlined, color: 'cyan', permissions: ['manufacturing.routing.view'] },
      { key: '/production/traceability', label: 'Traceability', icon: BranchesOutlined, color: 'cyan', permissions: ['manufacturing.traceability.view'] },
      { key: '/production/reports', label: 'Production Reports', icon: BarChartOutlined, color: 'cyan', permissions: ['manufacturing.production.entries.report', 'manufacturing.production_reports.view'] },
      { key: '/production/inventory-report', label: 'Inventory Report', icon: PieChartOutlined, color: 'violet', permissions: ['manufacturing.inventory_report.view'] },
      { key: '/production/item-wise-ledger', label: 'Item-Wise Production Ledger', icon: HistoryOutlined, color: 'cyan', permissions: ['manufacturing.item_wise_ledger.view'] },
      { key: '/production/dept-wise-ledger', label: 'Dept-Wise Production Ledger', icon: ApartmentOutlined, color: 'cyan', permissions: ['manufacturing.item_wise_ledger.view'] },
    ],
  },

  {
    key: 'sales',
    label: 'Sales',
    icon: ShoppingCartOutlined,
    color: 'purple',
    children: [
      { key: '/sales/analytics', label: 'Sales Intelligence', icon: DashboardOutlined, color: 'purple', permissions: ['sales.analytics.view'] },
      { key: '/sales/marketing-dashboard', label: 'Sales & Marketing Dashboard', icon: RiseOutlined, color: 'purple', permissions: ['sales.analytics.view'] },
      { key: '/sales/finished-goods', label: 'Finished Goods Inventory', icon: DatabaseOutlined, color: 'purple', permissions: ['sales.finished_goods.view'] },
      { key: '/sales/quotations', label: 'Quotations', icon: AppstoreOutlined, color: 'purple', permissions: ['sales.quotations.view'] },
      { key: '/sales/orders', label: 'Sales Orders', icon: ShoppingCartOutlined, color: 'purple', permissions: ['sales.orders.view'] },
      { key: '/sales/order-command', label: 'Order Command & Fulfillment', icon: BranchesOutlined, color: 'purple', permissions: ['sales.order_command.view'] },
      { key: '/sales/orders-division-review', label: 'Order Division Review', icon: ApartmentOutlined, color: 'purple', permissions: ['sales.division_review.view'] },
      { key: '/sales/deliveries', label: 'Deliveries', icon: InboxOutlined, color: 'purple', permissions: ['sales.deliveries.view'] },
      { key: '/dispatch/packages', label: 'Dispatch Packages', icon: QrcodeOutlined, color: 'purple', permissions: ['sales.dispatch_packages.view'] },
      { key: '/sales/invoices', label: 'Invoices', icon: CalculatorOutlined, color: 'purple', permissions: ['sales.invoices.view'] },
      { key: '/sales/receipts', label: 'Customer Payments', icon: WalletOutlined, color: 'purple', permissions: ['sales.receipts.view'] },
      { key: '/sales/customers-ledger', label: 'Customers & Ledger', icon: TeamOutlined, color: 'purple', permissions: ['sales.customers_ledger.view'] },
      { key: '/sales/returns', label: 'Sales Returns', icon: SwapOutlined, color: 'purple', permissions: ['sales.returns.view'] },
    ],
  },

  {
    key: 'procurement',
    label: 'Procurement',
    icon: ShoppingCartOutlined,
    color: 'orange',
    children: [
      { key: '/procurement/suppliers', label: 'Suppliers', icon: BankOutlined, color: 'orange', permissions: ['procurement.supplier.view'] },
      { key: PURCHASE_REQUISITIONS_PATH, label: 'Purchase Requisitions', icon: EditOutlined, color: 'orange', permissions: ['procurement.requisition.view'] },
      { key: '/procurement/rfqs', label: 'Request for Quotations', icon: SwapOutlined, color: 'orange', permissions: ['procurement.rfq.view'] },
      { key: '/procurement/quotations', label: 'Quotations', icon: AppstoreOutlined, color: 'orange', permissions: ['procurement.quotation.view'] },
      { key: '/procurement/orders', label: 'Purchase Orders', icon: ShoppingCartOutlined, color: 'orange', permissions: ['procurement.order.view'] },
      { key: '/procurement/receipts', label: 'Goods Receipts', icon: InboxOutlined, color: 'orange', permissions: ['procurement.receipt.view'] },
      { key: '/procurement/returns', label: 'Purchase Returns', icon: SwapOutlined, color: 'orange', permissions: ['procurement.return.view'] },
      { key: '/procurement/invoices', label: 'Invoices', icon: CalculatorOutlined, color: 'orange', permissions: ['procurement.invoice.view'] },
    ],
  },

  {
    key: 'maintenance',
    label: 'Maintenance',
    icon: ToolOutlined,
    color: 'cyan',
    children: [
      { key: '/maintenance', label: 'Maintenance Dashboard', icon: DashboardOutlined, color: 'cyan', permissions: ['maintenance.job_card.view'] },
      { key: '/maintenance/dashboard-2027', label: 'Maintenance 2027 Dashboard', icon: DashboardOutlined, color: 'primary', permissions: ['maintenance.job_card.view'] },
      { key: MAINTENANCE_QUEUE_NAV_KEYS.all, label: 'All Job Cards', icon: UnorderedListOutlined, color: 'info', permissions: ['maintenance.job_card.view'] },
      { key: MAINTENANCE_QUEUE_NAV_KEYS.started, label: 'Started Job Cards', icon: FolderOpenOutlined, color: 'warning', permissions: ['maintenance.job_card.view'] },
      { key: MAINTENANCE_QUEUE_NAV_KEYS.closed, label: 'Closed Job Cards', icon: PlayCircleOutlined, color: 'primary', permissions: ['maintenance.job_card.view'] },
      { key: MAINTENANCE_QUEUE_NAV_KEYS.review, label: 'Pending Review', icon: ClockCircleOutlined, color: 'purple', permissions: ['maintenance.job_card.view'] },
      { key: MAINTENANCE_QUEUE_NAV_KEYS.returned, label: 'Returned Job Cards', icon: RollbackOutlined, color: 'warning', permissions: ['maintenance.job_card.view'] },
      { key: MAINTENANCE_QUEUE_NAV_KEYS.complete, label: 'Complete Job Cards', icon: CheckCircleOutlined, color: 'success', permissions: ['maintenance.job_card.view'] },
      { key: '/maintenance/teams', label: 'Teams', icon: TeamOutlined, color: 'cyan', permissions: ['maintenance.team.view'] },
      { key: '/maintenance/categories', label: 'Categories', icon: TagsOutlined, color: 'cyan', permissions: ['maintenance.category.view'] },
      { key: '/maintenance/pm-plans', label: 'PM Plans', icon: CalendarOutlined, color: 'cyan', permissions: ['maintenance.pm.view'] },
      { key: '/maintenance/pm-schedules', label: 'PM Schedules', icon: ScheduleOutlined, color: 'cyan', permissions: ['maintenance.pm.view'] },
      { key: '/maintenance/checklists', label: 'Machine Checklists', icon: CarryOutOutlined, color: 'success', permissions: ['maintenance.pm.view'] },
      { key: '/maintenance/reports', label: 'Reports', icon: BarChartOutlined, color: 'violet', permissions: ['maintenance.reports.view'] },
    ],
  },

  {
    key: 'customers',
    label: 'Customers',
    icon: TeamOutlined,
    color: 'success',
    children: [
      { key: '/customers', label: 'Customer List', icon: TeamOutlined, color: 'success', permissions: ['customer.customer.view'] },
      { key: '/customers/analytics', label: 'Customer Analytics', icon: BarChartOutlined, color: 'success', permissions: ['customer.analytics.view'] },
    ],
  },

  {
    key: 'barcode-management',
    label: 'Barcode Management',
    icon: BarcodeOutlined,
    color: 'success',
    children: [
      { key: '/barcode-management', label: 'Barcode Dashboard', icon: DashboardOutlined, color: 'success', permissions: ['item.view'] },
      { key: '/barcode-management/scan', label: 'Scan Barcode', icon: ScanOutlined, color: 'success', permissions: ['item.view'] },
      { key: '/barcode-management/items', label: 'Item Barcodes', icon: DatabaseOutlined, color: 'success', permissions: ['item.view', 'item_barcode.view'] },
      { key: '/barcode-management/customers', label: 'Customer Barcodes', icon: TeamOutlined, color: 'success', permissions: ['customer.customer.view'] },
      { key: '/barcode-management/suppliers', label: 'Supplier Barcodes', icon: BankOutlined, color: 'success', permissions: ['procurement.supplier.view'] },
      { key: '/barcode-management/machines', label: 'Machine Barcodes', icon: ToolOutlined, color: 'success', permissions: ['manufacturing.machine.view'] },
      { key: '/barcode-management/warehouses', label: 'Warehouse Barcodes', icon: HomeOutlined, color: 'success', permissions: ['warehouse.view'] },
      { key: '/barcode-management/employees', label: 'Employee Barcodes', icon: TeamOutlined, color: 'success', permissions: ['hr.employee.view'] },
      { key: '/barcode-management/production', label: 'Production Barcodes', icon: BuildOutlined, color: 'success', permissions: ['manufacturing.production.entries.view', 'manufacturing.units.view'] },
      { key: '/barcode-management/job-cards', label: 'Job Card Barcodes', icon: ToolOutlined, color: 'success', permissions: ['maintenance.job_card.view'] },
      { key: '/barcode-management/gate-passes', label: 'Gate Pass Barcodes', icon: CarOutlined, color: 'success', permissions: ['sales.deliveries.view'] },
      { key: '/barcode-management/invoices', label: 'Invoice Barcodes', icon: CalculatorOutlined, color: 'success', permissions: ['sales.invoices.view'] },
    ],
  },

  {
    key: 'inventory',
    label: 'Inventory',
    icon: InboxOutlined,
    color: 'indigo',
    children: [
      { key: '/inventory', label: 'Overview', icon: InboxOutlined, color: 'indigo', permissions: ['inventory.view'] },
      { key: '/inventory/policies', label: 'Inventory Policies', icon: SafetyOutlined, color: 'indigo', permissions: ['inventory.policy.view'] },
      { key: '/inventory/ledger', label: 'Stock Ledger', icon: DatabaseOutlined, color: 'indigo', permissions: ['inventory.ledger.view'] },
      { key: '/inventory/reports', label: 'Reports', icon: BarChartOutlined, color: 'violet', permissions: ['inventory.reports.view'] },
      { key: '/inventory/nipple-demand', label: 'Nipple Demand & Balance', icon: BuildOutlined, color: 'cyan', permissions: ['inventory.nipple_demand.view'] },
      { key: '/inventory/pe-liner-demand', label: 'PE Liner Demand & Balance', icon: BuildOutlined, color: 'cyan', permissions: ['inventory.view'] },
    ],
  },

  {
    key: 'store',
    label: 'Store Department',
    icon: InboxOutlined,
    color: 'info',
    permissions: ['store.view'],
    children: [
      { key: '/store/dashboard', label: 'Store Dashboard', icon: DashboardOutlined, color: 'info', permissions: ['store.view'] },
      { key: '/store/dashboard-2027', label: 'Store 2027 Dashboard', icon: BarChartOutlined, color: 'primary', permissions: ['store.view'] },
      { key: 'store:purchase-requisitions', path: PURCHASE_REQUISITIONS_PATH, label: 'Purchase Requisitions', icon: EditOutlined, color: 'orange', permissions: STORE_REQUISITION_PERMISSIONS },
      { key: '/store/goods-receipts', label: 'Goods Receipts', icon: ArrowDownOutlined, color: 'success', permissions: ['store.receive.view', 'procurement.receipt.view'] },
      { key: '/store/material-issues', label: 'Store Issue Notes (SIN)', icon: ArrowUpOutlined, color: 'warning', permissions: ['store.issue.view'] },
      { key: '/store/material-returns', label: 'Material Returns', icon: RollbackOutlined, color: 'info', permissions: ['store.return.view'] },
      { key: '/store/low-stock', label: 'Low Stock / Reorder', icon: WarningOutlined, color: 'orange', permissions: ['store.replenishment.view'] },
      { key: '/store/items', label: 'Store Items', icon: AppstoreOutlined, color: 'info', permissions: ['store.item.view'] },
      { key: '/store/stock-balance', label: 'Store Stock Balance', icon: DatabaseOutlined, color: 'info', permissions: ['store.stock_balance.view'] },
      { key: '/store/stock-ledger', label: 'Store Stock Ledger', icon: DatabaseOutlined, color: 'indigo', permissions: ['store.ledger.view'] },
      { key: '/store/ledger', label: 'Store Item Ledger', icon: DatabaseOutlined, color: 'cyan', permissions: ['store.ledger.view'] },
      { key: '/store/tool-life-history', label: 'Machine Tooling & Belt', icon: ToolOutlined, color: 'info', permissions: ['store.view'] },
      { key: '/store/opening-stock', label: 'Opening Stock', icon: PlusOutlined, color: 'success', permissions: ['inventory.opening_stock.view'] },
      { key: '/store/reports', label: 'Store Reports', icon: BarChartOutlined, color: 'violet', permissions: ['store.reports.view'] },
    ],
  },

  {
    key: 'development',
    label: 'Development',
    icon: BugOutlined,
    color: 'neutral',
    children: [
      { key: '/development/status', label: 'Development Status', icon: BugOutlined, color: 'neutral', permissions: ['workspace.development.view'] },
    ],
  },

  {
    key: 'notifications',
    label: 'Notifications',
    icon: BellOutlined,
    color: 'warning',
    permissions: ['notifications.view'],
    children: [
      { key: '/notifications', label: 'Notification Center', icon: BellOutlined, color: 'warning', permissions: ['notifications.view'] },
      { key: '/notifications/settings', label: 'Notification Settings', icon: SettingOutlined, color: 'warning', permissions: ['notifications.view'] },
    ],
  },

  {
    key: 'communication-admin',
    label: 'Communication',
    icon: MailOutlined,
    color: 'cyan',
    permissions: ['email.settings.manage'],
    children: [
      { key: '/communication', label: 'Communication Center', icon: MailOutlined, color: 'cyan', permissions: ['email.settings.manage', 'whatsapp.settings.manage', 'email.log.view', 'whatsapp.log.view'] },
      { key: '/communication/email-settings', label: 'Email Settings', icon: MailOutlined, color: 'cyan', permissions: ['email.settings.manage', 'communication.email_settings.view'] },
      { key: '/communication/email-templates', label: 'Email Templates', icon: EditOutlined, color: 'cyan', permissions: ['email.template.manage', 'communication.email_templates.view'] },
      { key: '/communication/email-logs', label: 'Email Logs', icon: UnorderedListOutlined, color: 'cyan', permissions: ['email.log.view'] },
      { key: '/communication/whatsapp-settings', label: 'WhatsApp Settings', icon: MessageOutlined, color: 'success', permissions: ['whatsapp.settings.manage', 'communication.whatsapp_settings.view'] },
      { key: '/communication/whatsapp-templates', label: 'WhatsApp Templates', icon: EditOutlined, color: 'success', permissions: ['whatsapp.template.manage', 'communication.whatsapp_templates.view'] },
      { key: '/communication/whatsapp-logs', label: 'WhatsApp Logs', icon: UnorderedListOutlined, color: 'success', permissions: ['whatsapp.log.view'] },
      { key: '/communication/rules', label: 'Notification Rules', icon: BellOutlined, color: 'cyan', permissions: ['notifications.rules.view'] },
    ],
  },

  {
    key: 'finance',
    label: 'Finance',
    icon: CalculatorOutlined,
    color: 'success',
    permissions: ['finance.account.view'],
    children: [
      { key: '/finance', label: 'Director Overview', icon: DashboardOutlined, color: 'success', permissions: ['finance.account.view', 'finance.journal.view', 'finance.report.trial_balance'] },
      { key: '/finance/accounts', label: 'Chart of Accounts', icon: DatabaseOutlined, color: 'success', permissions: ['finance.account.view'] },
      { key: '/finance/journals', label: 'Vouchers & Journals', icon: EditOutlined, color: 'success', permissions: ['finance.journal.view'] },
      { key: '/finance/cash-bank', label: 'Cash & Bank Book', icon: WalletOutlined, color: 'success', permissions: ['finance.report.cash_bank_book'] },
      { key: '/finance/costing-sheet', label: 'Product Costing Sheet', icon: CalculatorOutlined, color: 'warning', permissions: ['finance.report.pl'] },
      {
        key: '/finance/reports',
        label: 'Financial Reports',
        icon: BarChartOutlined,
        color: 'success',
        permissions: [
          'finance.report.trial_balance',
          'finance.report.general_ledger',
          'finance.report.cash_bank_book',
          'finance.report.pl',
          'finance.report.balance_sheet',
          'finance.report.ar',
          'finance.report.ap',
        ],
      },
    ],
  },

  {
    key: 'hr',
    label: 'HR',
    icon: TeamOutlined,
    color: 'purple',
    permissions: ['hr.employee.view'],
    children: [
      { key: '/hr/dashboard', label: 'Dashboard', icon: DashboardOutlined, color: 'purple', permissions: ['hr.dashboard.view'] },
      { key: '/hr/my-attendance', label: 'My Attendance', icon: UserOutlined, color: 'purple', permissions: ['hr.attendance.view'] },
      { key: '/hr/attendance-register', label: 'Attendance Register', icon: ClockCircleOutlined, color: 'purple', permissions: ['hr.attendance.view'] },
      { key: '/hr/shift-roster', label: 'Shift Roster', icon: ScheduleOutlined, color: 'purple', permissions: ['hr.shift_roster.view'] },
      { key: '/hr/live-map', label: 'Live Map', icon: EnvironmentOutlined, color: 'purple', permissions: ['hr.live_map.view'] },
      { key: '/hr/leaves', label: 'Leaves', icon: CalendarOutlined, color: 'purple', permissions: ['hr.leave.view'] },
      { key: '/hr/regularizations', label: 'Regularizations', icon: EditOutlined, color: 'purple', permissions: ['hr.regularization.view'] },
      { key: '/hr/overtime-approval', label: 'Overtime Approval', icon: FieldTimeOutlined, color: 'purple', permissions: ['hr.overtime.view'] },
      { key: '/hr/advances', label: 'Employee Advances', icon: WalletOutlined, color: 'purple', permissions: ['hr.advance.view'] },
      { key: '/hr/employee-documents', label: 'Employee Documents', icon: FileTextOutlined, color: 'purple', permissions: ['hr.employee_documents.view'] },
      { key: '/hr/attendance-exceptions', label: 'Attendance Exceptions', icon: WarningOutlined, color: 'purple', permissions: ['hr.attendance.view'] },
      { key: '/hr/payroll', label: 'HR Payroll', icon: CalculatorOutlined, color: 'purple', permissions: ['hr.payroll.view'] },
      { key: '/hr/final-settlement', label: 'Final Settlement', icon: CheckCircleOutlined, color: 'purple', permissions: ['hr.final_settlement.view'] },
      { key: '/hr/employees', label: 'Employees', icon: TeamOutlined, color: 'purple', permissions: ['hr.employee.view'] },
    ],
  },

  {
    key: 'qc',
    label: 'Quality Control',
    icon: CheckCircleOutlined,
    color: 'cyan',
    permissions: ['qc.inspection.view'],
    children: [
      { key: '/qc/inspections', label: 'Inspections', icon: CheckCircleOutlined, color: 'cyan', permissions: ['qc.inspection.view'] },
      { key: '/qc/ncr', label: 'NCR', icon: ToolOutlined, color: 'warning', permissions: ['qc.ncr.view'] },
      { key: '/qc/capa', label: 'CAPA', icon: SafetyOutlined, color: 'cyan', permissions: ['qc.capa.view'] },
    ],
  },

  {
    key: 'production-orders',
    label: 'Production Orders',
    icon: PlayCircleOutlined,
    color: 'info',
    permissions: ['manufacturing.production.orders.view'],
    children: [
      { key: '/production/orders', label: 'Production Orders', icon: PlayCircleOutlined, color: 'info', permissions: ['manufacturing.production.orders.view'] },
    ],
  },
];

/** Extra routes that reuse a canonical nav entry's icon/color (detail pages, aliases). */
const NAV_DETAIL_ALIASES: Record<string, string> = {
  '/store/material-receipts': '/store/goods-receipts',
  '/inventory/batches': '/inventory',
  '/inventory/serial-numbers': '/inventory',
  '/inventory/adjustments': '/inventory',
  '/inventory/adjustments/pending-approval': '/inventory',
  '/inventory/stock-adjustments': '/inventory',
  '/inventory/stock-adjustments/pending-approval': '/inventory',
  '/inventory/transfers': '/inventory',
  '/inventory/transfers/pending-approval': '/inventory',
  '/inventory/stock-transfers': '/inventory',
  '/inventory/stock-transfers/pending-approval': '/inventory',
  '/inventory/reservations': '/inventory',
  '/store/transfers': '/inventory',
  '/store/adjustments': '/inventory',
  '/production/entries/new': '/production/entries',
  '/production/entries/select': '/production/entries',
  '/production/fast-entry': '/production/entries',
  '/maintenance/preventive-maintenance': '/maintenance/pm-plans',
  '/qc': '/qc/inspections',
  '/communication': '/communication/email-settings',
};

/** Detail routes of the form `/section/parent/:id` reuse their parent's icon/color. */
const NAV_DETAIL_PATTERNS: Array<{ pattern: RegExp; key: string }> = [
  { pattern: /^\/production\/entries\//, key: '/production/entries' },
  { pattern: /^\/production\/receiving\//, key: '/production/receiving' },
  { pattern: /^\/production\/returns\//, key: '/production/returns' },
  { pattern: /^\/production\/rework-returns\//, key: '/production/rework-returns' },
  { pattern: /^\/production\/bom\//, key: '/production/bom' },
  { pattern: /^\/production\/routings\//, key: '/production/routings' },
  { pattern: /^\/production\/targets\//, key: '/production/targets' },
  { pattern: /^\/production\/machines\//, key: '/master-data/machines' },
  { pattern: /^\/maintenance\/job-cards\//, key: '/maintenance/job-cards' },
  { pattern: /^\/barcode-management\//, key: '/barcode-management' },
  { pattern: /^\/store\/material-trace\//, key: '/store/material-trace' },
];

export interface ResolvedNavMeta {
  key: string;
  label: string;
  icon: ComponentType;
  colorVar: string;
}

/**
 * Explicit permission-gated route entries for secondary/hidden routes that are
 * not directly in the main sidebar (or redirect/nested aliases) so `ProtectedRoute`
 * enforces each module's true RBAC permission without relying on a coarse parent.
 */
const SECONDARY_ROUTE_ENTRIES: NavItem[] = [
  { key: '/settings', label: 'Settings', icon: SettingOutlined, color: 'neutral', permissions: SETTINGS_VIEW_PERMISSIONS },
  { key: '/ai-assistant/settings', label: 'AI Configuration (BYOK)', icon: RobotOutlined, color: 'cyan', permissions: ['ai.settings.view'] },
  { key: '/products', label: 'Products & Items', icon: DatabaseOutlined, color: 'info', permissions: ['item.view'] },
  { key: '/sales/packages', label: 'Dispatch Packages', icon: QrcodeOutlined, color: 'purple', permissions: ['sales.dispatch_packages.view'] },
  { key: '/invoices', label: 'Invoices', icon: CalculatorOutlined, color: 'purple', permissions: ['sales.invoices.view'] },
  { key: '/inventory/batches', label: 'Batch Tracking', icon: DatabaseOutlined, color: 'indigo', permissions: ['inventory.batch.view'] },
  { key: '/inventory/serial-numbers', label: 'Serial Numbers', icon: BarcodeOutlined, color: 'indigo', permissions: ['inventory.serial.view'] },
  { key: '/inventory/adjustments', label: 'Stock Adjustments', icon: EditOutlined, color: 'indigo', permissions: ['inventory.adjustment.view'] },
  { key: '/inventory/adjustments/pending-approval', label: 'Stock Adjustments', icon: EditOutlined, color: 'indigo', permissions: ['inventory.adjustment.approve', 'inventory.adjustment.view'] },
  { key: '/inventory/stock-adjustments/pending-approval', label: 'Stock Adjustments', icon: EditOutlined, color: 'indigo', permissions: ['inventory.adjustment.approve', 'inventory.adjustment.view'] },
  { key: '/inventory/transfers', label: 'Stock Transfers', icon: SwapOutlined, color: 'indigo', permissions: ['inventory.transfer.view'] },
  { key: '/inventory/transfers/pending-approval', label: 'Stock Transfers', icon: SwapOutlined, color: 'indigo', permissions: ['inventory.transfer.approve', 'inventory.transfer.view'] },
  { key: '/inventory/stock-transfers/pending-approval', label: 'Stock Transfers', icon: SwapOutlined, color: 'indigo', permissions: ['inventory.transfer.approve', 'inventory.transfer.view'] },
  { key: '/inventory/reservations', label: 'Reservations', icon: SafetyOutlined, color: 'indigo', permissions: ['inventory.reservation.view'] },
  { key: '/production/fast-entry', label: 'Production Entry 2028', icon: EditOutlined, color: 'cyan', permissions: ['manufacturing.production.entries.create'] },
  { key: '/production/cutting-packing', label: 'CCD Cutting & Packing', icon: ScissorOutlined, color: 'cyan', permissions: ['manufacturing.production.entries.view'] },
  { key: '/store/master', label: 'Store Master', icon: InboxOutlined, color: 'info', permissions: ['store.master.view'] },
  { key: '/store/settings', label: 'Store Settings', icon: SettingOutlined, color: 'info', permissions: ['store.settings.view'] },
  { key: '/store/transfers', label: 'Store Transfers', icon: SwapOutlined, color: 'info', permissions: ['store.transfer.view'] },
  { key: '/store/adjustments', label: 'Store Adjustments', icon: EditOutlined, color: 'info', permissions: ['store.adjustment.view'] },
  { key: '/store/my-requests', label: 'Material Requests', icon: EditOutlined, color: 'info', permissions: ['store.request.view'] },
  { key: '/store/material-requests', label: 'Material Requests', icon: EditOutlined, color: 'info', permissions: ['store.request.view'] },
  { key: '/store/pending-approvals', label: 'Material Requests', icon: CheckCircleOutlined, color: 'info', permissions: ['store.request.approve', 'store.request.gm_approve', 'store.request.view'] },
  { key: '/store/gate-passes', label: 'Store Issues', icon: CarOutlined, color: 'info', permissions: ['store.issue.view'] },
  { key: '/store/scrap-disposals', label: 'Material Returns', icon: DeleteOutlined, color: 'info', permissions: ['store.return.view'] },
  { key: '/store/material-trace', label: 'Store Item Ledger', icon: HistoryOutlined, color: 'info', permissions: ['store.ledger.view', 'store.item.view'] },
  { key: '/notifications/preferences', label: 'Notification Settings', icon: SettingOutlined, color: 'warning', permissions: ['notifications.view'] },
  { key: '/finance/reports', label: 'Financial Reports', icon: BarChartOutlined, color: 'success', permissions: ['finance.report.trial_balance', 'finance.report.general_ledger', 'finance.report.cash_bank_book', 'finance.report.pl', 'finance.report.balance_sheet', 'finance.report.ar', 'finance.report.ap'] },
  { key: '/qc', label: 'Inspections', icon: CheckCircleOutlined, color: 'cyan', permissions: ['qc.inspection.view', 'qc.ncr.view', 'qc.capa.view'] },
];

/** Looks up a leaf nav item by its exact route key. */
function getNavItemByKey(key: string): NavItem | null {
  for (const secondary of SECONDARY_ROUTE_ENTRIES) {
    if (secondary.key === key) return secondary;
  }
  for (const entry of NAV_ENTRIES) {
    if (isNavGroup(entry)) {
      for (const child of entry.children) {
        if (child.key === key) return child;
      }
    } else if (entry.key === key) {
      return entry;
    }
  }
  // Settings categories are registered in their own registry so the main
  // sidebar keeps a single flat "Settings" entry while `ProtectedRoute`
  // (which resolves permissions through this lookup) still enforces each
  // category's permission on a directly typed URL.
  for (const settingsEntry of SETTINGS_NAV_ENTRIES) {
    if (settingsEntry.key === key) return settingsEntry;
  }
  return null;
}

/**
 * Returns the first permitted route for a signed-in user (prioritizing Dashboard,
 * then sidebar leaves in visual order, falling back to `/profile`).
 */
export function getFirstPermittedRoute(hasPermission: (code: string) => boolean): string {
  const canVisit = (perms?: string[]) => !perms || perms.length === 0 || perms.some((c) => hasPermission(c));
  for (const entry of NAV_ENTRIES) {
    if (entry.key === 'development') continue;
    if (isNavGroup(entry)) {
      for (const child of entry.children) {
        if (canVisit(child.permissions)) return child.path || child.key;
      }
    } else if (canVisit(entry.permissions)) {
      return entry.path || entry.key;
    }
  }
  if (SETTINGS_VIEW_PERMISSIONS.some((code) => hasPermission(code))) {
    return '/settings';
  }
  return '/profile';
}

/** Every leaf route key, longest first, used for prefix fallback matching. */
const LEAF_KEYS: string[] = (() => {
  const keys: string[] = [];
  for (const entry of NAV_ENTRIES) {
    if (isNavGroup(entry)) {
      for (const child of entry.children) keys.push(child.key);
    } else {
      keys.push(entry.key);
    }
  }
  return keys.sort((a, b) => b.length - a.length);
})();

/**
 * Normalizes a route key (possibly carrying a query string) to its canonical
 * navigation form. Queue entries use `?status=`/`?statuses=` so the sidebar can
 * separately expose each workflow queue while all of them render the Job Cards
 * page. Hierarchy/other query params are ignored for navigation matching — only
 * the `status`/`statuses` param selects a distinct queue entry; q-less keys
 * collapse to the plain route (All Job Cards).
 */
export function canonicalQueueKey(path: string): string {
  const q = path.indexOf('?');
  if (q === -1) return path;
  const base = path.slice(0, q);
  const params = new URLSearchParams(path.slice(q + 1));
  const statuses = params.get('statuses');
  if (statuses) return `${base}?statuses=${statuses}`;
  const status = params.get('status');
  if (status) return `${base}?status=${status}`;
  return base;
}

/**
 * Resolves the actual destination route for a navigation key. Leaf keys that
 * are also the route path map to themselves; keys with an explicit `path`
 * (Store cross-links into existing Procurement/Inventory/Barcode pages)
 * map to that path. Used by the layout so clicking a Store alias navigates to
 * the real page while the Menu key stays globally unique.
 */
export const navPathForKey = (key: string): string =>
  getNavItemByKey(key)?.path ?? key;

/**
 * Resolves a route path to its canonical navigation entry (label, icon,
 * color, permission metadata). Exact matches win, then route aliases, then
 * detail-route prefixes, then the longest registered prefix. Queue keys are
 * canonicalized via their `status` query param. Returns null for paths with no
 * navigable parent.
 */
export function findNavEntry(path: string): NavItem | null {
  if (!path) return null;

  const key = canonicalQueueKey(path);

  const aliased = NAV_DETAIL_ALIASES[key];
  if (aliased) {
    const target = getNavItemByKey(aliased);
    if (target) return target;
  }

  const exact = getNavItemByKey(key);
  if (exact) return exact;

  for (const rule of NAV_DETAIL_PATTERNS) {
    if (rule.pattern.test(key)) {
      const target = getNavItemByKey(rule.key);
      if (target) return target;
    }
  }

  for (const leafKey of LEAF_KEYS) {
    if (leafKey !== key && key.startsWith(leafKey)) {
      const target = getNavItemByKey(leafKey);
      if (target) return target;
    }
  }

  return null;
}

/**
 * Resolves the required permission codes for route-level access control.
 * Secondary/sub-routes (such as `/store/transfers`) keep their sidebar highlight
 * mapped to a canonical parent via `findNavEntry`, while enforcing their own
 * module permission via direct entry lookup first.
 */
export function resolveRoutePermissions(path: string): string[] {
  if (!path) return [];
  const key = canonicalQueueKey(path);
  if (key === PURCHASE_REQUISITIONS_PATH) return STORE_REQUISITION_PERMISSIONS;
  const direct = getNavItemByKey(key);
  if (direct) return direct.permissions ?? [];
  return findNavEntry(path)?.permissions ?? [];
}

export interface ResolvedNavKeys {
  /** Menu key that should be rendered as selected. */
  selectedKey: string;
  /** Top-level group keys that should be expanded for the active route. */
  openKeys: string[];
}

/**
 * Single source of truth for "which sidebar item is active". Drives both the
 * highlighted child (selectedKey) and the auto-expanded parent group
 * (openKeys) so URL-driven navigation, refresh and click-through all agree.
 * The pathname and search are combined so a `?status=` queue filter highlights
 * its matching sidebar entry (e.g. `/maintenance/job-cards?status=OPEN` →
 * "Open Job Cards").
 */
export function resolveNavActiveKeys(path: string, search = ''): ResolvedNavKeys {
  const combined = search ? `${path}?${search.replace(/^\?/, '')}` : path;
  const entry = findNavEntry(combined);
  // Every `/settings/*` category lives inside the settings shell, and the main
  // sidebar exposes a single flat "Settings" entry — so all of them keep that
  // entry selected instead of pointing the Menu at a key it never renders.
  const selectedKey = entry
    ? SETTINGS_NAV_KEYS.has(entry.key)
      ? '/settings'
      : entry.key
    : path;

  const openKeys: string[] = [];
  if (entry) {
    for (const nav of NAV_ENTRIES) {
      if (!isNavGroup(nav)) continue;
      if (nav.children.some((child) => child.key === selectedKey)) {
        openKeys.push(nav.key);
        break;
      }
    }
  }

  return { selectedKey, openKeys };
}

/**
 * Resolves the canonical navigation metadata (label, icon, semantic color)
 * for a given route path + search. Exact matches win, then route aliases,
 * then detail-route prefixes. Returns null for non-navigable paths.
 */
export function resolveNavMeta(path: string, search = ''): ResolvedNavMeta | null {
  const combined = search ? `${path}?${search.replace(/^\?/, '')}` : path;
  // Transfers share the Overview sidebar selection, but have their own workspace title.
  const item = /^\/inventory\/(?:stock-)?transfers(?:\/pending-approval)?\/?(?:[?#]|$)/.test(path)
    ? getNavItemByKey('/inventory/transfers')
    : findNavEntry(combined);
  if (!item) return null;
  return {
    key: item.key,
    label: item.label,
    icon: item.icon,
    colorVar: NAV_ICON_COLOR[item.color],
  };
}
