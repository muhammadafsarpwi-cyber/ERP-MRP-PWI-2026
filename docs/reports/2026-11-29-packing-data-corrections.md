# Packing & Nipple Data — Correction List for Review

Prepared 29 Nov 2026 from live PostgreSQL. **Nothing in this list has been applied.** Each item says what the
records show, the evidence, the recommended action, and what changes once it is done. Figures move as the floor
keeps working; re-run the checks before applying anything.

## 0. Not a data error: the 11 "off-order" delivery lines (3,266.72 GRS)

These lines looked as if they were dispatched against SOCs that do not order the item. They are not errors: one
delivery note can carry lines for several SOCs of the same customer (ALI SHAH AUTOS), and every line names its
real SOC in its description, e.g. `... (5 Carton × 10 GRS) [SOC: SOC-2026-05813]`. Delivery confirmation already
credits the line to that SOC, and Customer Analytics already reads it.

The shared rule used by Nipple Demand attributed every line to the delivery **header** SOC instead. That affected
26 confirmed spoke lines (18,086.80 GRS), not only these 11. **Fixed in code** (`resolveDeliveryLineOrderId` in
`spoke-nipple-position.util.ts`). Effect on live data:

| | Before | After |
|---|---|---|
| Lines not on their SOC | 11 (3,266.72 GRS) | 0 |
| Spoke pending | 44,709.18 GRS | 42,325.82 GRS |
| Packing records with no stock behind them | 3,209.95 GRS | 510 GRS |
| `shipped_quantity` lines disagreeing with confirmed DN lines | 18 | 4 |

No data change is needed for these lines.

## 1. PE-2026-02232 — 960 GRS (96 CTN) SPK-006 shifted to SOC-2026-05819 without nipples

**Records**

- Packed 11 Nov 2026 as WITHOUT_NIPPLE in Safety Stock (batch PKG-2026-0968). `packing_mode` is still
  `WITHOUT_NIPPLE`; no nipple deduction and no FG Dispatch Warehouse receipt were ever posted for it.
- Shifted 16 Nov 2026 to CROWN FIT PAKISTAN, SOC-2026-05819 (packing activity log `SHIFTED_TO_SOC`). The shift
  rewrote the remarks, so Daily Packing Entry stopped showing it in the Without Nipple queue. Today's code blocks
  this kind of shift; this batch predates the guard.
- SOC-2026-05819 is **Delivered**: SPK-006 ordered 5,000 GRS, dispatched 5,000 GRS
  (DN-2026-00022 1,000 · DN-2026-00033 500 · DN-2026-00039 1,100 · DN-2026-00041 2,400),
  but full-set batches packed for it total only 4,040 GRS. The missing 960 GRS is exactly this batch.

**Most likely:** the 96 cartons were shipped to Crown Fit on SOC-2026-05819, and the stock system never received
them into SPI-FGDW-007 (so the dispatch drew 960 GRS of someone else's full-set stock on paper).

**Recommended action** — confirm on the floor first:

| Finding on the floor | Action |
|---|---|
| Shipped to Crown Fit **with** nipples | Daily Packing Entry → Without Nipple queue → PE-2026-02232 → **+ Add Nipple** (96 CTN). Posts 960 GRS FG-NP-005 out of SPI-NP-006 (balance 18,943.86 GRS) and 960 GRS SPK-006 into SPI-FGDW-007. |
| Shipped **without** nipples | No nipples to deduct. Post a 960 GRS SPK-006 receipt into SPI-FGDW-007 through Stock Adjustment (approval flow), then mark the batch completed. |
| Still physically on the floor | It was not on SOC-2026-05819. Move it back to Safety Stock (remarks `Customer: SAFETY STOCK | SOC: SAFETY_STOCK | Status: WITHOUT_NIPPLE`) and find which stock SOC-2026-05819's 960 GRS actually came from. |

Before this audit, "+ Add Nipple" on this batch would have deducted the **wrong nipple**: its remarks carry no
`Pending Nipple:` / `NippleCode:`, and the code then defaulted to FG-NP-001 (225X17). It now resolves the nipple
from the spoke set's name (SPK-006 → FG-NP-005, 125-S9; all 13 spoke sets map to exactly one nipple item) and
takes GRS from the batch's pieces instead of cartons × 10.

**Effect of the first two options:** SPK-006 records match stock exactly (gap 460 → 0); Crown Fit SOC-2026-05831
keeps its 500 GRS ready to dispatch; Without Nipple drops by 960 GRS.

## 2. SPK-002 — 50 GRS (5 CTN) shipped to Swabi Autos with no packing batch for it

**Records**

- DN-2026-00038 (17 Nov 2026, CONFIRMED) shipped 50 GRS SPK-002 to Swabi Autos, SOC-2026-05826
  (`[SOC: SOC-2026-05826]`). No packing batch is tagged to SOC-2026-05826.
- CROWN FIT PAKISTAN SOC-2026-05831 has 1,250 GRS SPK-002 packed and nothing dispatched, but SPI-FGDW-007 holds
  1,200 GRS. Its batches: PE-2026-02313 160 · PE-2026-02485 40 · PE-2026-03506 450 · PE-2026-01378 80 ·
  PE-2026-03510 270 · PE-2026-04447 220 · PE-2026-03799 30.

**Recommended action:** count SPK-002 cartons in SPI-FGDW-007 (records expect 120 CTN). If 120 are there,
the 5 cartons came from one of Crown Fit's batches: in Daily Packing Entry, reduce that batch by 5 CTN and record
a 5 CTN batch for Swabi Autos / SOC-2026-05826 on the same date. **Effect:** SPK-002 gap 50 → 0; Crown Fit
SOC-2026-05831 ready to dispatch 1,250 → 1,200.

## 3. SOC-2026-05827 — `shipped_quantity` credited twice by DN-2026-00037

DN-2026-00037 (17 Nov 2026) was confirmed before the atomic-confirm fix and credited the order lines twice.
Stock moved once (one `SALES_DELIVERY` OUT per item), so only the order lines are wrong. The order is Delivered
either way. No screen in this audit uses `shipped_quantity` any more, but order screens may.

| Line | Item | Ordered | `shipped_quantity` | Confirmed DN lines |
|---|---|---|---|---|
| db8d0681-dad7-42b4-9ef1-61d5930b8942 | SPK-001 | 50 | 100 | 50 |
| eed7e50c-462d-4353-b72e-003425ecc9ee | SPK-002 | 50 | 100 | 50 |
| 824cd0b1-1465-43f1-b3a7-5189708aba29 | SPK-006 | 500 | 1,000 | 500 |
| 32171953-7066-4891-84a5-a91ae83805d1 | SPK-007 | 100 | 200 | 100 |

**Proposed statement (not run):**

```sql
UPDATE erp_sales.sales_order_items
SET shipped_quantity = quantity
WHERE id IN (
  'db8d0681-dad7-42b4-9ef1-61d5930b8942',
  'eed7e50c-462d-4353-b72e-003425ecc9ee',
  '824cd0b1-1465-43f1-b3a7-5189708aba29',
  '32171953-7066-4891-84a5-a91ae83805d1'
)
AND shipped_quantity = quantity * 2;
```

## 4. Minor — PE-2026-02741 posted 0.9 GRS of scrap out of SPI-FGDW-007

Hand packing for ALI SHAH AUTOS SOC-2026-05805 (SPK-004, 300 GRS) received 300 GRS but also posted a
`PRODUCTION_SCRAP` OUT of 0.9 GRS from the FG Dispatch Warehouse. The packing rule says the FG store receives the
full packed quantity. Optional: a 0.9 GRS stock adjustment IN, or leave it.

## How to re-check

After any correction, Nipple Demand & Stock Balance should show, per row:
`Pending − Packed applied = Balance to Pack`, `SOC + Safety + Other = Packed (w/ Nipple)`, and the total of
Packed equal to the SPI-FGDW-007 balance of spoke sets in Inventory Overview. The Packed tooltip shows any
remaining "packing records exceed stock" amount; after items 1 and 2 it should be 0.
