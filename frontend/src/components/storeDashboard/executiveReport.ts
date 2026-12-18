import type { VoucherReport } from '../../utils/storeVoucherExport';
import { isLow, type Snapshot } from './snapshot';

const numeric = (value: number) => Number.isFinite(value) ? value : 'Unavailable';

export function executiveReport(s: Snapshot): VoucherReport {
  return {
    title: 'Store 2027 Dashboard',
    filters: [s.scope, 'Snapshot ' + s.timestamp, 'Stock is current. Returns are estimated at issue or warehouse cost.',
      ...s.warnings].join(' · '),
    headers: ['Section', 'Item / Department / Date', 'Warehouse', 'UOM', 'Count / On Hand', 'Available', 'Minimum',
      'Reusable Qty', 'Received (PKR)', 'Issued (PKR)', 'Value (PKR)'],
    body: [
      ['Stock', 'On hand · Active SKUs', '', '', numeric(s.skus), '', '', '', '', '', numeric(s.stock)],
      ['Receipts', 'Posted GRNs', '', '', numeric(s.receiptCount), '', '', '', numeric(s.receipts), '', ''],
      ['Consumption', 'Posted store issues', '', '', numeric(s.issueCount), '', '', '', '', numeric(s.issues), ''],
      ['Returns', 'Holding Reusable', '', '', '', '', '', '', '', '', numeric(s.holding)],
      ['Returns', 'Scrap', '', '', '', '', '', '', '', '', numeric(s.scrap)],
      ...s.trend.map(p => ['Daily activity', p.day, '', '', '', '', '', '', numeric(p.receipts), numeric(p.issues), '']),
      ...s.departments.map(d => ['Department', d.name, '', '', d.count, '', '', '', '', numeric(d.value), '']),
      ...s.parts.map(d => ['Issued items', d.name, '', '', d.count, '', '', '', '', numeric(d.value), '']),
      ...s.watch.map(r => [
        [isLow(r) ? r.available <= 0 ? 'Out of stock' : 'Low stock' : '', r.holding && r.available > 0 ? 'Holding Reusable' : ''].filter(Boolean).join(' · '),
        [r.code, r.name, r.latest].filter(Boolean).join(' · '), r.warehouse, r.unit, r.onHand, r.available, r.threshold, r.holding, '', '', '',
      ]),
    ],
    totals: ['Totals', 'Low / Out of Stock · Receipts · Issues · Stock', '', '', numeric(s.low), '', '', '',
      numeric(s.receipts), numeric(s.issues), numeric(s.stock)],
  };
}
