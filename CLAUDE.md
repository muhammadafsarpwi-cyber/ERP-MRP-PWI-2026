# Pakistan Wire Industries (PWI) ERP — Working Standards

These rules apply to every change in this repository. When a request conflicts with them, say so before going ahead.

## 1. Executive UI/UX craft (Linear / Stripe / 2027 standard)

- **Spatial rhythm:** use 20–24px grid gaps (`token.marginLG` / `gutter={[24, 24]}`). Keep each viewport to 3–4 focal blocks; never pack 8 widgets onto one screen.
- **Typography:** set `font-variant-numeric: tabular-nums` on every KPI and money figure. Use muted, uppercase micro-labels (`token.colorTextSecondary`, `token.fontSizeSM`) and clear weight contrast (700 for values, 600 for labels, 400 for body).
- **Color restraint:** two calm neutral surfaces plus one deliberate bold accent. Take every color from Ant Design theme tokens (`theme.useToken()` → `token.*`). Never hardcode light/dark hex colors: they break the Light, Dark, Crystal and 3-Color Studio palettes.
- **Labels:** use clean English for every UI label, message and export header.
- **Expandable table rows:** use the diagonal two-way arrow pill (`↖↘`, see `diagonalExpandIcon` / `SA_TABLE_EXPANDABLE` in `frontend/src/pages/sales/salesAnalyticsUi.tsx`), never `+` / `-`.
- **Analytics filters:** edit draft filters locally and query only when the user clicks **Apply Filters**. Never fetch on every dropdown change.
- **Segmented filters and views** across the ERP must follow `StoreIssues.tsx` with a rounded `token.colorFillAlter` track, 1px `token.colorBorder` outline and solid `token.colorPrimary` active pills with bold `token.colorTextLightSolid` text and `token.boxShadowSecondary`.
  Use bordered `token.colorBgContainer` inactive pills with a pointer cursor, `token.colorPrimaryBg` hover fill, `token.colorPrimaryHover` border, `token.colorPrimaryText` hover text and visible keyboard focus.

## 2. PWI domain and unit integrity

| Division | Quantity units | Packaging |
| --- | --- | --- |
| Spoke — `DIV-001-SPI` | `GRS` / `PCS` | `CTN` / `Cartons` |
| Control Cable — `DIV-002-CCD` | `M` (Flattening in `KG`) | `Coils` |

- Never show `CTN` or `Cartons` for Control Cable. Use the shared rule `resolvePackConfig` (`frontend/src/pages/sales/orderCommandFilters.util.ts`) instead of hardcoding units.
- Never add quantities in different units together (GRS + M). Show them side by side, e.g. `31,700 GRS · 881,750 M`.
- **Manufacturing stage order:**
  - Spoke: `Straightener → Swagging → Spoke → Spoke Plating → Spoke Packing`
  - Control Cable: `Flattening → Spiral → PVC → Packing → Cutting & Packing`

## 3. Reports and exports

- Every report view offers **Export Excel**, **Export PDF** and **Print View**.
- Timestamps are in PKT (`Asia/Karachi`) and say `PKT`.
- Use auto-fitted columns, at most 2 decimals and bold total rows.
- Never mix different currencies in one total.

### WhatsApp Formatting

- Whenever you create or change a WhatsApp message format anywhere in the ERP, you MUST update both its saved/reusable template builder and its legacy template normalizer in the same commit so all paths produce the same format.

## 4. Repository safety

- Never commit `scripts/.erp-dev-pids.json` or anything under `scripts/data-corrections/*`. Stage files by explicit path, never `git add -A` / `git add .`.
- Never call the mutating legacy `/sales/analytics/*` endpoints from new work. Build on the read-only list APIs (`GET /sales/orders`, `/sales/deliveries`, `/sales/invoices`).
- The database pooler runs in transaction mode: never use session-level `SET`. Use `BEGIN READ ONLY` for read-only queries.
- Default verification for frontend work is `npx tsc --noEmit` in `frontend` (0 errors). Run Jest suites or open a browser only when asked.
