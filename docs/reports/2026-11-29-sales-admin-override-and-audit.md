# Sales module: Admin Override Edit and end-to-end audit (2026-11-29)

Nothing in this report has been committed. No production data was changed; every database check below was read-only.

## 1. Why the Edit icon on SOC-2026-05831 was disabled

Muhammad Afsar's role is named **Super Administrator** (role code `SUPER_ADMIN`). Both admin checks missed it:

| Layer | Problem |
|---|---|
| Frontend `usePermission().isAdmin` | Matched only the names `administrator`, `super admin`, `superadmin`, `admin`, and read `role.code` while the entity field is `roleCode`. Always `false` for this user, so every non-draft Edit button was disabled. |
| Backend `isAdministratorRequest()` | Same name list. Its database fallback queried a table `users` and a column `roles.code`, neither of which exists (real: `erp_users`, `roles.role_code`), so the query threw and returned `false`. |

Result: the override path that already existed for Sales Orders, Deliveries and Invoices was never reachable, and `activity_logs` contains **zero** `ADMIN_OVERRIDE_EDIT` rows.

Fix: both sides now accept exactly these names / codes (case-insensitive): Administrator, Super Administrator, System Administrator, Super Admin, Admin / `ADMIN`, `SUPER_ADMIN`, `SYSTEM_ADMIN`, `ADMINISTRATOR`. Deactivated role links are ignored. "Admin & Security" (`SECURITY`) is deliberately **not** treated as an administrator.

## 2. Admin Override Edit per document type

Regular users can still edit Draft documents only (unchanged, enforced on the backend). Administrators can open every Sales document in any status except Cancelled / Void / Rejected. Every override save writes an `ADMIN_OVERRIDE_EDIT` row to `activity_logs` (actor, IP, previous status, totals before → after, and a "Lines changed" summary with item codes). Every edit form shows the amber **Admin Override Mode** banner with the type-specific rule below.

| Document | What an override can change | What is blocked, and why | Downstream kept consistent |
|---|---|---|---|
| Quotation | Everything, including lines | – | Totals recomputed from lines. A sales order already converted from it is not changed (stated in the banner). |
| Sales Order (SOC) | Header, replace / add / re-price lines | Removing a dispatched item, or cutting its quantity below the shipped quantity | Totals; shipped quantities carried to the matching item; line IDs reused per item so production orders keep their `sales_order_item_id`; order status re-derived (Delivered / Processing) from the new ordered vs shipped balance. |
| Delivery (DN), not yet confirmed | Everything | – | Stock and SOC shipped quantities are posted only at confirmation, from the edited lines. |
| Delivery (DN), confirmed (stock posted) | Prices, tax, dates, carrier, tracking, gate pass, notes | Item, quantity, UOM, warehouse, SOC allocation, linked SOC | Changing goods would need a full stock + SOC reversal; the user is told to record a Sales Return and issue a new DN. Line IDs are reused so `sales_return_lines.sales_delivery_line_id` stays valid. |
| Invoice (Posted / Partial / Paid) | Prices, discounts, GST, dates, due date, terms, notes | Items and quantities (must equal delivered goods); total below the amount already settled; changing the customer | Totals recomputed server-side from lines; balance and status (Posted / Partial / Paid) re-derived; the invoice's customer-ledger row restated and running balances recalculated; a balancing GL adjustment journal (`SALES_INVOICE_ADJUSTMENT`: AR 1100 / Revenue 4000 / GST 2150) posted in the same transaction. |
| Customer Payment (receipt) | Reference, remarks, PO reference, bank name; cheque number / date while pending clearance | Amount, customer, date, payment mode, deposit account, allocations | Those drove the GL, customer ledger and invoice allocations; the user is told to bounce / reverse and re-record. Cheque number is mirrored onto the posted journal. |
| Sales Return | Return date, reason, notes; lines too if stock and credit are not posted yet | Items / quantities / prices (and warehouse) once returned stock or the credit note is posted | – |
| Dispatch Package | Package date, vehicle, driver, driver phone, dispatch location, remarks | Packed units, customer, sales order, warehouse, gate pass (they have their own actions) | A package does not move stock or post to a ledger. Edits are also written to the package's own audit trail (`PACKAGE_EDITED`). |

### Other bugs fixed on the way
- **Quotation edit never saved lines** (backend ignored `items`; frontend opened the form without loading the saved lines, so saving always failed with "Add at least one line item").
- **Invoice edit used a placeholder product**: the edit form replaced the invoice's real lines with a demo product ("High Tensile Galvanized Wire 2.5mm"). It now loads the saved lines. Line totals were also rounded to whole rupees; now 2 decimals.
- **Invoice "Cancel" on the list did nothing**: it sent `PATCH {status: 'Cancelled'}` which `update` ignored. It now routes to the guarded cancel, which also refuses to cancel an invoice that is already posted to the customer ledger or has payments (reverse it with a Sales Return / credit note instead), so no ledger debit can be orphaned.
- **Receipt detail returned "You do not have access" for older receipts**: `getReceipt` loaded the newest 200 receipts and searched them. It now filters by id.
- **SOC override over-counted shipped quantity** for multi-SOC deliveries (header-linked DN lines tagged for another SOC were counted).
- **Delivery note text** labelled carton items as "Coils × … M" when the packaging unit was missing.

## 3. Live data audit (PostgreSQL, read-only)

Chain checked: ordered → shipped (SOC) → confirmed DN lines → stock ledger → invoiced → customer ledger → receipts.

### Mismatches found (need your decision; nothing changed)
| # | Evidence | Likely cause | Suggested fix |
|---|---|---|---|
| A | **SOC-2026-05827**: SPK-006 ordered 500 / shipped 1,000; SPK-007 100 / 200; SPK-001 50 / 100; SPK-002 50 / 100. Confirmed DN lines total exactly the ordered quantities. | DN-2026-00037 was confirmed twice before the atomic-confirm fix (already known). | The correction in `docs/reports/2026-11-29-packing-data-corrections.md`. |
| B | **SOC-2026-05870** (status Delivered): CCD-FGR-001 ordered 2,500 M, shipped 5,000 (DN-2026-00094 and DN-2026-00097, 2,500 each); CCD-FGR-002 ordered 2,500 M, shipped 0. | DN-2026-00097 line 1 was most likely booked as 5 MM (FGR-001) instead of 6 MM (FGR-002). The order was then marked Delivered although FGR-002 is unshipped. | Confirm with dispatch. If confirmed: record a Sales Return for 2,500 M FGR-001 on DN-00097 and a new DN for FGR-002 (stock for both items is affected), or a stock-neutral data correction if the goods physically left as 6 MM. |
| C | **SOC-2026-05555**: CCD-FGR-001 ordered 99,500 M, shipped 100,000 (over by one 500 M coil on DN-2026-00103). | Over-dispatch of one coil. | Either raise the SOC line to 100,000 M with an override edit (now possible) or return the coil. |
| D | **104 CONFIRMED deliveries, Rs 131,770,552** have no invoice. | Invoicing backlog, or invoices raised outside the system. | Review the list on the Deliveries page (filter: Confirmed, not invoiced). |
| E | **SPI-FG-SPK-004 @ SPI FG Dispatch Warehouse**: `inventory_balances.on_hand` 182,880 vs `stock_ledger` net 182,750 (+130). | A balance update without a matching ledger row (or vice versa). | Investigate the item's stock ledger; post an adjustment so both agree. |

### Verified clean
- Every confirmed DN has stock-ledger OUT rows; no unconfirmed DN has any; no duplicated deductions.
- Invoiced quantity equals delivered quantity on every invoiced DN; no DN is invoiced twice; invoice headers match their lines.
- Every posted invoice's total equals its customer-ledger debit; no cancelled / pending invoice sits in the ledger.
- Invoice paid amounts equal posted receipt allocations; receipt amounts equal their ledger credits; customer running balances are consistent.
- Returns: posted flags agree with ledger rows.
- Legacy DN lines tag SOCs without the leading zero (`[SOC: SOC-2026-5810]`); once normalised, SOC-2026-05810 and SOC-2026-05817 reconcile exactly.

### Correction for B (SOC-2026-05870): APPLIED 2026-11-29 18:14 PKT at Rs 33.50

Applied on the user's instruction with `--apply --price=33.5`. Verified afterwards: SOC-2026-05870 reconciles (5 MM 2,500 / 2,500, 6 MM 2,500 / 2,500, status Delivered consistent); 5 MM and 6 MM balances agree with the stock ledger; DN-2026-00097 subtotal 426,250 + GST 76,725 = 502,975, equal to its lines; `DATA_CORRECTION` row written to `activity_logs`. Servers restarted to clear the response cache.

Evidence (AINEY CABLES, both DNs dated 12-Nov, warehouse CCD FG Dispatch):

| Document | Line | Item | Qty | Rate | Gate pass |
|---|---|---|---|---|---|
| SOC-2026-05870 | 1 | CCD-FGR-001 5 MM | 2,500 M (shipped 5,000) | 24.00 | |
| SOC-2026-05870 | 2 | CCD-FGR-002 6 MM | 2,500 M (shipped 0) | 33.50 | |
| DN-2026-00094 | 1 | CCD-FGR-001 5 MM | 2,500 M (5 coils × 500) | 24.00 | GP-14778 |
| DN-2026-00097 | 1 | CCD-FGR-001 5 MM | 2,500 M (5 coils × 500) | **23.00** | GP-14781 |

Neither DN is invoiced or linked to a dispatch package, so no customer-ledger or GL entry is involved. Caution: the Rs 23 rate on DN-00097 matches neither item's SOC price, so "booked as 5 MM instead of 6 MM" is likely but **not proven**; confirm with dispatch against gate pass GP-14781.

Script: [`scripts/data-corrections/2026-11-29-soc-05870-dn-00097-item.js`](../../scripts/data-corrections/2026-11-29-soc-05870-dn-00097-item.js) (run from `backend/`). Dry run by default (rolls back); `--apply` commits; `--price=33.5` also re-prices the line and DN totals. It refuses to run if the line is no longer 5 MM, the DN is now invoiced, or SOC shipped quantities have moved. In one transaction it posts:

| Change | Before | After |
|---|---|---|
| stock_ledger (ref DN-2026-00097, dated 12-Nov) | – | IN 2,500 M CCD-FGR-001 (`RETURN_IN`); OUT 2,500 M CCD-FGR-002 (`SALES_DELIVERY`) |
| 5 MM balance (unbatched) on hand / available | 6,300 / 6,300 | 8,800 / 8,800 |
| 6 MM balance (batch row) on hand / available | 91,500 / 88,329 | 89,000 / 85,829 |
| DN-00097 line 1 | 5 MM, Rs 23 | 6 MM, Rs 23 (or Rs 33.50 with `--price`: DN total 472,000 → 502,975) |
| SOC shipped 5 MM / 6 MM | 5,000 / 0 | 2,500 / 2,500; order stays Delivered |
| activity_logs | – | `DATA_CORRECTION` entry |

The 6 MM stock is taken from the positive batch row, exactly as the delivery-confirm service does, because the 6 MM unbatched row is at −3,171. That negative row is a separate stock issue worth reviewing. `available` is lowered by exactly 2,500 so the existing netting of that row is kept.

If dispatch confirms 5 MM really was shipped, do not run the script. Instead, use an Admin Override Edit to raise SOC line 1 to 5,000 M; the order then goes back to Processing with 6 MM still open.

## 4. Tests, builds and servers

- Backend typecheck (`tsconfig.build.json`) clean; `nest build` passes.
- Backend tests (sales, dispatch, customer, admin-override, in band): 311 passed, 15 failed. All 15 failures are mock gaps in code this change did not touch: `sales-delivery.service.spec` (5, known), `fg-packing-to-delivery-lifecycle.spec` (1, known), `sales-analytics.service.spec` (1, known), `customer.service.spec` (7, mock lacks `manager.query`), `dispatch-package.service.spec` (1, mock lacks `packageRepo.query` in `createPackage`). New `admin-override.util.spec.ts` passes.
- Frontend typecheck clean; production build passes.
- Frontend tests (sales, dispatch, usePermission): 64 passed, 1 failed — `SalesInvoiceManagement.test.tsx` expects 9 action buttons and gets 4. It fails identically on `HEAD` without these changes (checked in a temporary worktree), so it was already failing.
- Servers restarted with `scripts\start-dev.ps1`: frontend :3000 and backend :3001 PASS, health 200; new routes `PATCH /sales/receipts/:id` and `PATCH /dispatch/packages/:id` mapped.
- Not verified: clicking through each override edit in the browser while signed in as the Administrator.

## 5. Not done
- No data corrections (A–E above) were applied.
- Performance: the Sales list pages already use ETag + `tabSessionCache` and the analytics endpoints are response-cached; no new slow endpoint was measured in this pass.
- A full-suite `react-scripts test` process started at 06:59 (not by this session) had held ~3.6 GB for ~10 hours and caused out-of-memory crashes during testing; it was left running.
