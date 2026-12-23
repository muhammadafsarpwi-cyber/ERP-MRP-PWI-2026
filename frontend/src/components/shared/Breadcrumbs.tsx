import React from 'react';
import { Breadcrumb } from 'antd';
import { Link, useLocation } from 'react-router-dom';
import { HomeOutlined } from '@ant-design/icons';
import { SETTINGS_CATEGORIES } from '../settings/settingsNavigationConfig';

interface RouteLabel {
  pattern: RegExp;
  label: string;
}

const ROUTE_LABELS: RouteLabel[] = [
  { pattern: /^\/dashboard$/, label: 'Dashboard' },
  { pattern: /^\/master-data$/, label: 'Master Data' },
  { pattern: /^\/master-data\/items/, label: 'Products & Items' },
  { pattern: /^\/master-data\/item-types/, label: 'Item Types' },
  { pattern: /^\/master-data\/categories/, label: 'Item Categories' },
  { pattern: /^\/master-data\/uom-conversions/, label: 'UOM Conversions' },
  { pattern: /^\/master-data\/uom/, label: 'Units of Measure' },
  { pattern: /^\/master-data\/machines/, label: 'Machine Master' },
  { pattern: /^\/organization\/companies/, label: 'Companies' },
  { pattern: /^\/organization\/branches/, label: 'Branches' },
  { pattern: /^\/organization\/divisions/, label: 'Divisions' },
  { pattern: /^\/organization\/sections/, label: 'Sections' },
  { pattern: /^\/organization\/departments/, label: 'Departments' },
  { pattern: /^\/organization\/warehouses/, label: 'Warehouses' },
  { pattern: /^\/organization\/locations/, label: 'Locations' },
  { pattern: /^\/admin\/users/, label: 'Users' },
  { pattern: /^\/admin\/roles/, label: 'Roles' },
  { pattern: /^\/admin\/permissions/, label: 'Permissions' },
  { pattern: /^\/inventory$/, label: 'Inventory' },
  { pattern: /^\/inventory\/policies/, label: 'Inventory Policies' },
  { pattern: /^\/inventory\/batches/, label: 'Batch Management' },
  { pattern: /^\/inventory\/adjustments/, label: 'Stock Adjustments' },
  { pattern: /^\/inventory\/transfers/, label: 'Stock Transfers' },
  { pattern: /^\/inventory\/reservations/, label: 'Reservations' },
  { pattern: /^\/inventory\/ledger/, label: 'Stock Ledger' },
  { pattern: /^\/inventory\/reports/, label: 'Inventory Reports' },
  { pattern: /^\/inventory\/nipple-demand/, label: 'Nipple Demand & Balance' },
  { pattern: /^\/procurement\/suppliers/, label: 'Suppliers' },
  { pattern: /^\/procurement\/requisitions/, label: 'Purchase Requisitions' },
  { pattern: /^\/procurement\/rfqs/, label: 'RFQs' },
  { pattern: /^\/procurement\/quotations/, label: 'Quotations' },
  { pattern: /^\/procurement\/orders/, label: 'Purchase Orders' },
  { pattern: /^\/procurement\/receipts/, label: 'Goods Receipts' },
  { pattern: /^\/procurement\/returns/, label: 'Purchase Returns' },
  { pattern: /^\/procurement\/invoices/, label: 'Purchase Invoices' },
  { pattern: /^\/customers/, label: 'Customers' },
  { pattern: /^\/sales\/quotations/, label: 'Sales Quotations' },
  { pattern: /^\/sales\/orders/, label: 'Sales Orders' },
  { pattern: /^\/sales\/deliveries/, label: 'Sales Deliveries' },
  { pattern: /^\/sales\/invoices/, label: 'Invoices' },
  { pattern: /^\/invoices/, label: 'Invoices' },
  { pattern: /^\/sales\/returns/, label: 'Sales Returns' },
  { pattern: /^\/products/, label: 'Products' },
  { pattern: /^\/production\/inventory-report/, label: 'Inventory Report' },
  { pattern: /^\/production\/reports/, label: 'Production Reports' },
  { pattern: /^\/production\/targets/, label: 'Machine Targets' },
  { pattern: /^\/production\/receiving-report/, label: 'Receiving & Return Report' },
  { pattern: /^\/production\/receiving/, label: 'Daily Raw Material Receiving' },
  { pattern: /^\/production\/returns/, label: 'Raw Material Return' },
  { pattern: /^\/production\/routings/, label: 'Routing' },
  { pattern: /^\/production\/bom/, label: 'Bill of Materials' },
  { pattern: /^\/production\/traceability/, label: 'Traceability' },
  { pattern: /^\/production\/units/, label: 'Unit Serialization & Labels' },
  { pattern: /^\/production\/open-stock/, label: 'Production Item Open Stock' },
  { pattern: /^\/production\/dashboard/, label: 'Production Dashboard' },
  { pattern: /^\/production\/(entries\/)?packing(\/.*)?$/, label: 'Daily Packing Entry' },
  { pattern: /^\/production\/packing-dept(\/.*)?$/, label: 'Daily Packing Entry' },
  { pattern: /^\/production\/cutting-packing$/, label: 'CCD Cutting & Packing' },
  { pattern: /^\/production\/entries\/new$/, label: 'New Daily Production Entry' },
  { pattern: /^\/production\/entries\/select$/, label: 'New Daily Production Entry' },
  { pattern: /^\/production\/entries\/[^/]+\/edit$/, label: 'Edit Daily Production Entry' },
  { pattern: /^\/production\/entries\/[^/]+$/, label: 'Production Entry Details' },
  { pattern: /^\/production\/entries$/, label: 'Daily Production Entry' },
  { pattern: /^\/production$/, label: 'Production Department' },
  { pattern: /^\/qc\/inspections/, label: 'Inspections' },
  { pattern: /^\/qc\/ncr/, label: 'NCR' },
  { pattern: /^\/qc\/capa/, label: 'CAPA' },
  { pattern: /^\/hr\/dashboard/, label: 'HR Dashboard' },
  { pattern: /^\/hr\/my-attendance/, label: 'My Attendance' },
  { pattern: /^\/hr\/attendance-register/, label: 'Attendance Register' },
  { pattern: /^\/settings$/, label: 'Settings' },
  { pattern: /^\/maintenance$/, label: 'Maintenance Dashboard' },
  { pattern: /^\/maintenance\/job-cards/, label: 'Maintenance Job Cards' },
  { pattern: /^\/maintenance\/teams/, label: 'Maintenance Teams' },
  { pattern: /^\/maintenance\/categories/, label: 'Maintenance Categories' },
  { pattern: /^\/maintenance\/pm-plans/, label: 'Maintenance PM Plans' },
  { pattern: /^\/maintenance\/pm-schedules/, label: 'Maintenance PM Schedules' },
  { pattern: /^\/maintenance\/reports/, label: 'Maintenance Reports' },
  { pattern: /^\/reports/, label: 'Reports' },
  { pattern: /^\/store\/dashboard/, label: 'Store Dashboard' },
  { pattern: /^\/store\/items/, label: 'Store Items' },
  { pattern: /^\/store\/stock-balance/, label: 'Store Stock Balance' },
  { pattern: /^\/store\/opening-stock/, label: 'Opening Stock' },
  { pattern: /^\/store\/material-receipts/, label: 'Material Receipts' },
  { pattern: /^\/store\/material-issues/, label: 'Store Issue Notes (SIN)' },
  { pattern: /^\/store\/material-returns/, label: 'Material Returns' },
  { pattern: /^\/store\/ledger/, label: 'Store Item Ledger' },
  { pattern: /^\/store\/tool-life-history/, label: 'Machine Tooling & Belt Life History' },
  { pattern: /^\/store\/low-stock/, label: 'Low Stock / Reorder' },
  { pattern: /^\/store\/reports/, label: 'Store Reports' },
  { pattern: /^\/store\/material-trace\/[^/]+$/, label: 'Item Lifecycle Details' },
  { pattern: /^\/store\/material-trace/, label: 'Store Material Lifecycle' },
];

// Settings categories carry their own display labels so the trail reads
// "Settings / Invoice Settings" instead of title-casing the URL slug.
// Generated from the single settings navigation registry.
for (const item of SETTINGS_CATEGORIES) {
  ROUTE_LABELS.push({ pattern: new RegExp(`^${item.path}$`), label: item.label });
}

const PARENT_LABELS: Record<string, string> = {
  'master-data': 'Master Data',
  organization: 'Organization',
  admin: 'Administration',
  inventory: 'Inventory',
  store: 'Store Department',
  procurement: 'Procurement',
  sales: 'Sales',
  production: 'Production',
  qc: 'QC',
  hr: 'HR',
  settings: 'Settings',
  maintenance: 'Maintenance',
};

/** Prefix-based overrides: when the next child path starts with the key, show the value as parent label. */
const PARENT_OVERRIDES: Array<[string, string]> = [
  ['/production/targets', 'Master Data'],
];

function getLabelForPath(pathname: string): string | undefined {
  for (const route of ROUTE_LABELS) {
    if (route.pattern.test(pathname)) return route.label;
  }
  return undefined;
}

interface BreadcrumbsProps {
  style?: React.CSSProperties;
}

const Breadcrumbs: React.FC<BreadcrumbsProps> = ({ style }) => {
  const location = useLocation();
  const segments = location.pathname.split('/').filter(Boolean);

  const items: Array<{ title: React.ReactNode }> = [
    {
      title: (
        <Link to="/dashboard">
          <HomeOutlined aria-hidden="true" style={{ marginRight: 4 }} /> Home
        </Link>
      ),
    },
  ];

  if (segments.length === 0) return null;

  const builtPaths: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    builtPaths.push('/' + segments.slice(0, i + 1).join('/'));
  }

  let prevLabel = 'Home';

  for (let i = 0; i < builtPaths.length; i++) {
    const path = builtPaths[i];
    const segment = segments[i];
    const isLast = i === builtPaths.length - 1;

    let label = getLabelForPath(path);
    // When on the root maintenance dashboard (/maintenance), display hierarchy: Home / Maintenance / Maintenance Dashboard
    if (path === '/maintenance' && isLast) {
      if (prevLabel !== 'Maintenance') {
        items.push({
          title: <Link to="/maintenance">Maintenance</Link>,
        });
      }
      items.push({
        title: <span style={{ color: 'var(--theme-text, #222)', fontWeight: 500 }}>Maintenance Dashboard</span>,
      });
      continue;
    }
    // "/maintenance" is a plain "Maintenance" parent crumb for deeper maintenance pages.
    if (path === '/maintenance' && i < builtPaths.length - 1) label = 'Maintenance';
    if (!label && i < builtPaths.length - 1) {
      const nextPath = builtPaths[i + 1];
      const override = PARENT_OVERRIDES.find(([prefix]) => nextPath.startsWith(prefix));
      label = override ? override[1] : PARENT_LABELS[segment];
    }
    if (!label) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment);
      label = isUuid
        ? 'Details'
        : segment
            .replace(/[-_]+/g, ' ')
            .replace(/\b\w/g, (c) => c.toUpperCase());
    }

    // Deduplicate adjacent identical breadcrumb labels (safeguard against "Production / Production")
    if (label === prevLabel) continue;
    prevLabel = label;

    items.push({
      title: isLast ? (
        <span style={{ color: 'var(--theme-text, #222)', fontWeight: 500 }}>{label}</span>
      ) : (
        <Link to={path}>{label}</Link>
      ),
    });
  }

  return (
    <Breadcrumb
      items={items}
      style={{ marginBottom: 12, fontSize: 13, ...style }}
    />
  );
};

export default Breadcrumbs;
