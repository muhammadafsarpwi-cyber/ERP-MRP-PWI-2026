import {
  NAV_ENTRIES,
  findNavEntry,
  isNavGroup,
  resolveNavActiveKeys,
  NavItem,
  NavGroup,
} from './navigationConfig';

/**
 * Canonical permission seeds loaded from the RPC permission migrations.
 * Every leaf navigation permission MUST be present here, otherwise the
 * Sidebar entry is invisible to every role and the route is unreachable.
 */
const SEEDED_VIEW_PERMISSIONS: string[] = [
  // workspace
  'workspace.dashboard.view', 'workspace.team_chat.view', 'workspace.reports.view', 'workspace.development.view',
  // organization + admin
  'company.view', 'branch.view', 'division.view', 'section.view',
  'department.view', 'warehouse.view', 'organization.warehouse_location.view',
  'admin.users.view', 'admin.roles.view', 'admin.permissions.view', 'admin.matrix.view', 'admin.recycle_bin.view',
  // item / master data
  'item.view', 'item_category.view', 'item_route_type.view', 'item_type.view', 'uom.view', 'uom_conversion.view', 'item_barcode.view',
  // inventory
  'inventory.view', 'inventory.reports.view', 'inventory.policy.view',
  'inventory.reservation.view', 'inventory.batch.view', 'inventory.adjustment.view', 'inventory.adjustment.approve',
  'inventory.transfer.view', 'inventory.transfer.approve',
  'inventory.serial.view', 'inventory.opening_stock.view', 'inventory.opening_stock.create',
  'inventory.ledger.view', 'inventory.nipple_demand.view',
  // procurement
  'procurement.supplier.view', 'procurement.requisition.view',
  'procurement.rfq.view', 'procurement.quotation.view',
  'procurement.order.view', 'procurement.receipt.view',
  'procurement.return.view', 'procurement.invoice.view',
  // customers / CRM
  'customer.customer.view', 'customer.analytics.view',
  // sales
  'sales.quotations.view', 'sales.orders.view', 'sales.order_command.view', 'sales.division_review.view',
  'sales.deliveries.view', 'sales.dispatch_packages.view', 'sales.finished_goods.view',
  'sales.invoices.view', 'sales.receipts.view', 'sales.returns.view', 'sales.analytics.view', 'sales.customers_ledger.view',
  // manufacturing
  'manufacturing.dashboard.view', 'manufacturing.open_stock.view',
  'manufacturing.bom.view', 'manufacturing.routing.view',
  'manufacturing.production.entries.view', 'manufacturing.packing.view',
  'manufacturing.production.orders.view', 'manufacturing.units.view',
  'manufacturing.production.entries.report', 'manufacturing.production_reports.view',
  'manufacturing.inventory_report.view', 'manufacturing.item_wise_ledger.view',
  'manufacturing.traceability.view', 'manufacturing.rework_return.view',
  'manufacturing.component_change.view',
  'manufacturing.machine.view', 'manufacturing.machine_target.view',
  'manufacturing.operation.view', 'manufacturing.tool_component.view',
  'manufacturing.material_receiving.view', 'manufacturing.material_return.view',
  'manufacturing.material_receiving.report',
  // maintenance
  'maintenance.job_card.view', 'maintenance.job_card.create',
  'maintenance.job_card.assign', 'maintenance.job_card.start',
  'maintenance.job_card.verify', 'maintenance.job_card.approve',
  'maintenance.job_card.reject', 'maintenance.job_card.close',
  'maintenance.team.view', 'maintenance.category.view', 'maintenance.pm.view', 'maintenance.reports.view',
  // store department
  'store.view', 'store.create', 'store.update', 'store.delete',
  'store.master.view', 'store.master.edit', 'store.stock_balance.view',
  'store.item.view', 'store.item.create', 'store.item.update',
  'store.request.view', 'store.request.create', 'store.request.submit',
  'store.request.approve', 'store.request.reject', 'store.request.gm_approve',
  'store.request.convert', 'store.request.acknowledge',
  'store.issue.view', 'store.issue.create', 'store.issue.post', 'store.issue.cancel',
  'store.receive.view', 'store.receive.create', 'store.receive.post',
  'store.return.view', 'store.return.create', 'store.return.post',
  'store.transfer.view', 'store.adjustment.view',
  'store.reports.view', 'store.ledger.view', 'store.settings.view', 'store.settings.edit',
  'store.eta.view', 'store.eta.update',
  'store.replenishment.view', 'store.replenishment.run',
  'store.replenishment.create', 'store.replenishment.override', 'store.replenishment.convert',
  // finance, HR, QC, communication, notifications, AI, settings
  'finance.account.view', 'finance.journal.view', 'finance.report.cash_bank_book',
  'finance.report.trial_balance', 'finance.report.general_ledger', 'finance.report.pl',
  'finance.report.balance_sheet', 'finance.report.ar', 'finance.report.ap',
  'hr.employee.view', 'hr.employee_documents.view', 'hr.attendance.view', 'hr.leave.view', 'hr.advance.view', 'hr.payroll.view', 'hr.final_settlement.view',
  'hr.dashboard.view', 'hr.shift_roster.view', 'hr.live_map.view', 'hr.regularization.view', 'hr.overtime.view',
  'qc.inspection.view', 'qc.ncr.view', 'qc.capa.view',
  'notifications.view', 'notifications.rules.view', 'notifications.audit.view',
  'communication.email_settings.view', 'communication.email_templates.view', 'communication.email_logs.view',
  'communication.whatsapp_settings.view', 'communication.whatsapp_templates.view', 'communication.whatsapp_logs.view',
  'email.settings.manage', 'email.template.manage', 'email.log.view',
  'whatsapp.settings.manage', 'whatsapp.template.manage', 'whatsapp.log.view',
  'visitor.entry.view', 'location.view',
  'ai.assistant.view', 'ai.query', 'ai.settings.view',
  'settings.overview.view', 'settings.appearance.view', 'settings.profile_branding.view',
  'settings.invoice.view', 'settings.payment_details.view', 'settings.reminders_alerts.view',
  'settings.whatsapp.view', 'settings.inventory.view', 'settings.document_options.view',
  'settings.edit_lock.view', 'settings.late_fees.view', 'settings.loyalty.view',
  'settings.document_numbering.view', 'settings.tax.view', 'settings.currency.view',
  'settings.payment_terms.view', 'settings.organization.view', 'settings.print_templates.view',
  'settings.email.view', 'settings.notifications.view', 'settings.security.view',
  'settings.audit.view', 'settings.data_tools.view', 'settings.install_app.view',
];

/** Every authenticated route registered in App.tsx / Production routers. */
const DISCOVERED_ROUTES: string[] = [
  '/dashboard',
  '/dashboard-2027',
  '/team-chat',
  '/settings',
  '/ai-assistant',
  // General Reports (pre-existing route that was missing from this list and
  // therefore failed the "every leaf nav key maps to a registered route" test).
  '/reports',
  '/customers',
  '/customers/analytics',
  '/sales/customers-ledger',
  '/sales/analytics',
  '/sales/marketing-dashboard',
  '/sales/finished-goods',
  '/sales/quotations', '/sales/orders', '/sales/order-command', '/sales/orders-division-review', '/sales/deliveries',
  '/sales/invoices', '/sales/receipts', '/sales/returns',
  '/inventory', '/inventory/policies', '/inventory/batches',
  '/inventory/serial-numbers',
  '/inventory/adjustments', '/inventory/adjustments/pending-approval', '/inventory/transfers', '/inventory/transfers/pending-approval', '/inventory/reservations',
  '/inventory/ledger', '/inventory/reports', '/inventory/nipple-demand', '/inventory/pe-liner-demand', '/inventory/import-demand',
  '/procurement/suppliers', '/procurement/requisitions', '/procurement/rfqs',
  '/procurement/quotations', '/procurement/orders', '/procurement/receipts',
  '/procurement/returns', '/procurement/invoices',
  '/production/dashboard-2027', '/production/dashboard', '/production/open-stock', '/production/entries', '/production/packing', '/production/cutting-packing', '/production/receiving',
  '/production/rework-returns',
  '/production/returns', '/production/receiving-report',
  '/production/bom', '/production/routings', '/production/targets',
  '/production/traceability', '/production/reports', '/production/inventory-report',
  '/production/item-wise-ledger',
  '/production/dept-wise-ledger',
  '/production/orders',
  '/maintenance', '/maintenance/dashboard-2027', '/maintenance/job-cards', '/maintenance/job-cards/new',
  '/maintenance/teams',
  '/maintenance/categories', '/maintenance/pm-plans',
  '/maintenance/pm-schedules', '/maintenance/checklists', '/maintenance/reports',
  '/finance', '/finance/accounts', '/finance/journals', '/finance/cash-bank', '/finance/costing-sheet', '/finance/reports',
  '/hr/dashboard', '/hr/my-attendance', '/hr/attendance-register', '/hr/shift-roster',
  '/hr/live-map', '/hr/leaves', '/hr/regularizations', '/hr/overtime-approval',
  '/hr/advances', '/hr/employee-documents', '/hr/attendance-exceptions',
  '/hr/payroll', '/hr/final-settlement', '/hr/employees',
  '/qc', '/qc/inspections', '/qc/ncr', '/qc/capa',
  '/notifications', '/notifications/settings',
  '/communication', '/communication/email-settings', '/communication/email-templates',
  '/communication/email-logs', '/communication/whatsapp-settings',
  '/communication/whatsapp-templates', '/communication/whatsapp-logs',
  '/communication/rules',
  '/organization/companies', '/organization/branches',
  '/organization/divisions', '/organization/sections',
  '/organization/departments', '/organization/warehouses',
  '/organization/locations',
  '/visitor-management/visitors', '/visitor-management/locations',
  '/admin/users', '/admin/roles', '/admin/permissions',
  '/admin/permissions-matrix',
  '/admin/recycle-bin', '/admin/login-audit',
  '/master-data/items', '/master-data/item-types', '/master-data/categories', '/master-data/route-types',
  '/master-data/uom', '/master-data/uom-conversions', '/master-data/machines', '/master-data/operations',
  '/master-data/machine-tools',
  '/barcode-management', '/barcode-management/scan', '/barcode-management/items',
  '/barcode-management/customers', '/barcode-management/machines', '/barcode-management/warehouses',
  '/barcode-management/suppliers',
  '/barcode-management/employees', '/barcode-management/production', '/barcode-management/job-cards',
  '/barcode-management/invoices',
  // store department — StoreDashboard / StoreManagement / requests / issues / receipts / returns / transfers / adjustments / segments
  '/store/dashboard', '/store/dashboard-2027', '/store/goods-receipts', '/store/master', '/store/items',
  '/store/my-requests', '/store/material-requests', '/store/pending-approvals',
  '/store/material-issues', '/store/material-receipts', '/store/material-returns',
  '/store/opening-stock',
  '/store/stock-balance', '/store/stock-ledger', '/store/ledger', '/store/tool-life-history', '/store/material-trace',
  '/store/low-stock', '/store/reports', '/store/settings',
  // Pre-existing omissions from this list (all registered: gate-passes and
  // packages in App.tsx, units via the nested /production/* router).
  '/barcode-management/gate-passes', '/dispatch/packages', '/production/units',
];

/** Routes that redirect or render inside a parent entry (not in the menu). */
const DETAIL_AND_ALIAS_ROUTES: Array<{ url: string; parent: string }> = [
  { url: '/store/transfers', parent: '/inventory' },
  { url: '/store/adjustments', parent: '/inventory' },
  { url: '/production/entries/new', parent: '/production/entries' },
  { url: '/production/entries/select', parent: '/production/entries' },
  { url: '/production/entries/123', parent: '/production/entries' },
  { url: '/production/entries/123/edit', parent: '/production/entries' },
  { url: '/production/bom/456', parent: '/production/bom' },
  { url: '/production/routings/789', parent: '/production/routings' },
  { url: '/production/targets/321', parent: '/production/targets' },
  { url: '/production/machines/a1', parent: '/master-data/machines' },
  { url: '/maintenance/job-cards/new', parent: '/maintenance/job-cards' },
  { url: '/maintenance/job-cards/99', parent: '/maintenance/job-cards' },
  { url: '/maintenance/preventive-maintenance', parent: '/maintenance/pm-plans' },
];

const NON_NAV_ROUTES = ['/products', '/development/status', '/change-password'];

function leafEntries(): Array<{ key: string; permissions: string[] }> {
  const leaves: Array<{ key: string; permissions: string[] }> = [];
  for (const entry of NAV_ENTRIES) {
    if (isNavGroup(entry)) {
      for (const child of entry.children) {
        leaves.push({ key: child.key, permissions: child.permissions ?? [] });
      }
    } else {
      leaves.push({ key: entry.key, permissions: entry.permissions ?? [] });
    }
  }
  return leaves;
}

describe('navigationConfig canonical reconciliation', () => {
  it('opens the Production Department menu with the 2027 dashboard', () => {
    const group = NAV_ENTRIES.find((entry): entry is NavGroup => isNavGroup(entry) && entry.key === 'production');
    expect(group?.children[0]).toMatchObject({
      key: '/production/dashboard-2027', label: 'Production 2027 Dashboard', permissions: ['manufacturing.dashboard.view'],
    });
  });

  it('places Store 2027 Dashboard directly after Store Dashboard', () => {
    const group = NAV_ENTRIES.find((entry): entry is NavGroup => isNavGroup(entry) && entry.key === 'store');
    expect(group?.children.slice(0, 2).map(child => child.key)).toEqual(['/store/dashboard', '/store/dashboard-2027']);
    expect(findNavEntry('/store/dashboard-2027')).toMatchObject({
      label: 'Store 2027 Dashboard', permissions: ['store.view'],
    });
  });

  it('resolves every discovered authenticated route to a nav entry', () => {
    for (const route of DISCOVERED_ROUTES) {
      const entry = findNavEntry(route);
      expect(entry).not.toBeNull();
      expect(entry?.key).toBeTruthy();
    }
  });

  it('shows the complete Master Data route inventory in the sidebar', () => {
    const masterKeys = NAV_ENTRIES
      .filter((e): e is NavGroup => isNavGroup(e) && e.key === 'master-data')
      .flatMap((e) => e.children.map((c) => c.key));
    expect(masterKeys).toEqual(expect.arrayContaining([
      '/master-data/items',
      '/master-data/categories',
      '/master-data/uom',
      '/master-data/uom-conversions',
      '/master-data/machines',
    ]));
  });

  it('shows the complete Organization route inventory in the sidebar', () => {
    const orgKeys = NAV_ENTRIES
      .filter((e): e is NavGroup => isNavGroup(e) && e.key === 'organization')
      .flatMap((e) => e.children.map((c) => c.key));
    expect(orgKeys).toEqual(expect.arrayContaining([
      '/organization/companies',
      '/organization/branches',
      '/organization/divisions',
      '/organization/sections',
      '/organization/departments',
      '/organization/warehouses',
      '/organization/locations',
    ]));
  });

  it('every leaf permission code exists in the seeded permission set', () => {
    const seeded = new Set(SEEDED_VIEW_PERMISSIONS);
    for (const leaf of leafEntries()) {
      for (const code of leaf.permissions) {
        expect(seeded.has(code)).toBe(true);
      }
    }
  });

  it('every leaf nav key maps to a registered route or intended non-route', () => {
    const registered = new Set([
      ...DISCOVERED_ROUTES,
      ...NON_NAV_ROUTES,
    ]);
    for (const leaf of leafEntries()) {
      // Group structural keys like "organization" are not routes.
      if (!leaf.key.startsWith('/')) continue;
      // Maintenance queue entries live on the same page via ?status= — their
      // base route must itself be a registered route.
      const base = leaf.key.split('?')[0];
      const isReg = registered.has(leaf.key) || registered.has(base);
      if (!isReg) console.log('UNREGISTERED LEAF:', leaf.key);
      expect(isReg).toBe(true);
    }
  });

  it('resolves detail routes to their canonical parent entry', () => {
    for (const { url, parent } of DETAIL_AND_ALIAS_ROUTES) {
      expect(findNavEntry(url)?.key).toBe(parent);
    }
  });

  describe('Visitor Management (Prompt #17)', () => {
    const group = NAV_ENTRIES.find(
      (e): e is NavGroup => isNavGroup(e) && e.key === 'visitor-management',
    );

    it('registers a Visitor Management group with both leaf routes', () => {
      expect(group).toBeDefined();
      expect(group!.children.map((c) => c.key)).toEqual([
        '/visitor-management/visitors',
        '/visitor-management/locations',
      ]);
      expect(group!.children.map((c) => c.label)).toEqual(['Visitors', 'Locations']);
    });

    it('gates both leaves behind the seeded visitor/location permissions', () => {
      expect(group!.children[0].permissions).toEqual(['visitor.entry.view']);
      expect(group!.children[1].permissions).toEqual(['location.view']);
      // Guard: the seed list above must contain them, or the entries never show.
      const seeded = new Set(SEEDED_VIEW_PERMISSIONS);
      expect(seeded.has('visitor.entry.view')).toBe(true);
      expect(seeded.has('location.view')).toBe(true);
    });

    it('keeps the pre-existing Warehouse Locations entry mapped to organization.warehouse_location.view', () => {
      const warehouseLocations = findNavEntry('/organization/locations');
      expect(warehouseLocations?.label).toBe('Warehouse Locations');
      expect(warehouseLocations?.permissions).toEqual(['organization.warehouse_location.view']);
    });

    it('resolves both routes for the sidebar highlight', () => {
      expect(findNavEntry('/visitor-management/visitors')?.key).toBe('/visitor-management/visitors');
      expect(findNavEntry('/visitor-management/locations')?.key).toBe('/visitor-management/locations');

      const resolved = resolveNavActiveKeys('/visitor-management/visitors');
      expect(resolved.selectedKey).toBe('/visitor-management/visitors');
      expect(resolved.openKeys).toEqual(expect.arrayContaining(['visitor-management']));
    });
  });

  describe('active parent / child resolution', () => {
    const cases: Array<{ url: string; open: string; active: string }> = [
      { url: '/master-data/items', open: 'master-data', active: '/master-data/items' },
      { url: '/master-data/machines', open: 'master-data', active: '/master-data/machines' },
      { url: '/organization/departments', open: 'organization', active: '/organization/departments' },
      { url: '/organization/divisions', open: 'organization', active: '/organization/divisions' },
      { url: '/sales/orders', open: 'sales', active: '/sales/orders' },
      { url: '/procurement/orders', open: 'procurement', active: '/procurement/orders' },
      { url: '/production/routings', open: 'production', active: '/production/routings' },
      { url: '/master-data/machine-tools', open: 'production', active: '/master-data/machine-tools' },
      { url: '/maintenance/job-cards', open: 'maintenance', active: '/maintenance/job-cards' },
      { url: '/maintenance/job-cards?statuses=OPEN,ASSIGNED', open: 'maintenance', active: '/maintenance/job-cards?statuses=OPEN,ASSIGNED' },
      { url: '/maintenance/job-cards?statuses=IN_PROGRESS,ON_HOLD,WAITING_FOR_PARTS', open: 'maintenance', active: '/maintenance/job-cards?statuses=IN_PROGRESS,ON_HOLD,WAITING_FOR_PARTS' },
      { url: '/maintenance/job-cards?status=PENDING_VERIFICATION', open: 'maintenance', active: '/maintenance/job-cards?status=PENDING_VERIFICATION' },
      { url: '/maintenance/job-cards?status=REJECTED', open: 'maintenance', active: '/maintenance/job-cards?status=REJECTED' },
      { url: '/admin/users', open: 'admin', active: '/admin/users' },
      { url: '/dashboard', open: '', active: '/dashboard' },
    ];

    it.each(cases)('$url -> parent $open, child $active', ({ url, open, active }) => {
      const resolved = resolveNavActiveKeys(url);
      expect(resolved.selectedKey).toBe(active);
      expect(resolved.openKeys).toEqual(open ? expect.arrayContaining([open]) : []);
    });

    it('status routing wins over hierarchy query params on the job cards page', () => {
      const resolved = resolveNavActiveKeys('/maintenance/job-cards', 'divisionId=abc&statuses=OPEN,ASSIGNED&machineId=xyz');
      expect(resolved.selectedKey).toBe('/maintenance/job-cards?statuses=OPEN,ASSIGNED');
      expect(resolved.openKeys).toContain('maintenance');
    });

    it('non-status query params collapse to the plain job cards entry', () => {
      const resolved = resolveNavActiveKeys('/maintenance/job-cards', 'search=tail&machineId=xyz');
      expect(resolved.selectedKey).toBe('/maintenance/job-cards');
    });
  });
});
