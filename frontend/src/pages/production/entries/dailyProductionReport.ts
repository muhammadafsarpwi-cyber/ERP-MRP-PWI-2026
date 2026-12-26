import dayjs from 'dayjs';
import { getCompanyName } from '../../../utils/companyProfile';
import { formatNumber, toNum } from '../../../utils/numberFormat';
import {
  calcActualKg,
  entryRejectionKg,
  parsePartRejectionKgFromRemarks,
  parseWeightKgFromRemarks,
  perUnitWeightLabel,
} from '../../../utils/productionWeight';
/* Both are pure (no React, no antd, no EntryList), so importing them keeps
 * this module unit-testable while guaranteeing the printed OT / running hours
 * are EXACTLY the figures the on-screen grid and its KPIs render. */
import { effectiveDowntime, effectiveRunning } from './downtimeHours';
import { shiftPlanHours } from './packingHours';
import { crewText, entryOvertimeHours, machineRunText, manHours, manpowerOvertime, type ShiftCrew } from './overtimeHours';
import { isHandPackingRow, shiftLabelParts } from '../shiftLabel';
import {
  DEFAULT_DAILY_PRODUCTION_REPORT_TEMPLATE,
  DEFAULT_DIRECTOR_SUMMARY_DEPT_TEMPLATE,
  DEFAULT_DIRECTOR_SUMMARY_TEMPLATE,
  WHATSAPP_CREDIT_LINE_RE,
  WHATSAPP_SETTINGS_STORAGE_KEY,
  renderWhatsAppTemplate,
  resolveWhatsAppTemplate,
} from '../../../utils/whatsappTemplateRenderer';

/**
 * PHASE 7 — DAILY PRODUCTION REPORT model (Print / PDF / Excel-CSV).
 * ---------------------------------------------------------------------------
 * ONE model, consumed by the three export surfaces in `EntryList.tsx`:
 *   1. Print   → buildPrintHtml(model)  (hidden print window, A4 landscape)
 *   2. PDF     → exportPdf()            (jsPDF + autoTable, column order/widths)
 *   3. Excel   → buildDailyProductionCsv(model) (UTF-8 CSV, numeric columns)
 *
 * Business rules encoded here (identical for all three):
 *   HEADER      · Division: <selected division>          (filter, else the one
 *                 division present in the rows, else "All Divisions")
 *               · Daily Production Report                (title)
 *               · the LEFT run carries only the shift and the entry counts.
 *                 The production date (`Date: 2026-10-02`, falling back to
 *                 the rows' single date, else `Date: All dates` — never a
 *                 hardcoded "today") and the generation stamp sit on the FAR
 *                 RIGHT of the same line, right-aligned to the margin. The
 *                 PDF repeats that header, stamp included, on every sheet.
 *                 Nothing in the left run may push the stamp off the right
 *                 edge, so the meta line drops the shift first when space
 *                 runs short.
 *   DEPARTMENTS · fixed production sequence instead of A→Z:
 *                 1 Straightener → 2 Swagging → 3 Spoke → 4 Plating →
 *                 5 Packing (present only when entries exist). Any other
 *                 department keeps its name and follows those five (A→Z).
 *                 Matching is exact first, then the LONGEST keyword, so
 *                 "Spoke Plating" lands in Plating (not Spoke) and
 *                 "Spoke Packing"/"Nipple Packing" land in Packing.
 *   ROW ORDER   · inside a department: SHIFT first — Day Shift rows, then
 *                 Night Shift rows — and inside each shift the machine
 *                 number ascending (SPK-01, SPK-02, …, SPK-10; the numeric-
 *                 aware compare keeps SPK-10 after SPK-02). Ties break on
 *                 date, then shift name.
 *   SUB-TOTALS  · `DAY SHIFT TOTAL — <dept>` at the end of the Day rows,
 *                 `NIGHT SHIFT TOTAL — <dept>` at the end of the Night rows
 *                 (only when that shift has entries), then
 *                 `DEPARTMENT GRAND TOTAL — <dept>`, then a report
 *                 `GRAND TOTAL — N departments`. Each row sums Target /
 *                 Actual / Actual KG / Rejection / Rejection % and shows the
 *                 WEIGHTED achievement (ΣActual / ΣTarget), never a row mean.
 *   COLUMNS     · Sr. # | Shift | Machine | OT (H) | Operator | Item /
 *                 Product | Target | Actual | Achievement % | WEIGHT (KG) |
 *                 Breakdown Reason / Status | REJECTION / SCRAP
 *                 — `Date` is appended only when the result spans more than
 *                 one day. The widths always total 100 and are budgeted so
 *                 no cell needs a third line (see the comment on
 *                 BASE_COLUMNS): Machine 5 and the two 11/10-point merged
 *                 columns free up the space Item / Product needs to keep a
 *                 product name on ONE line.
 *   TWO-LINE    · HARD MAXIMUM — no printed or PDF row is taller than two
 *                 lines. FIVE columns are stacked, and all five are nowrap +
 *                 ellipsized in the print CSS and by autoTable in the PDF,
 *                 so a long value can never wrap onto a 3rd line:
 *                 · Item / Product: line 1 = product name (bold, dark),
 *                   line 2 = Item/WIP code (light gray) — never the bundled
 *                   `Name (CODE)` form;
 *                 · Shift: line 1 = shift name, line 2 = the shift timing
 *                   (`6:00 AM - 2:00 PM`), `-` when the timing is unknown;
 *                 · TARGET: line 1 = the hourly baseline plus the runtime it
 *                   was scaled over (`1,620 /h (For 7 hrs Run)`, small and
 *                   muted), line 2 = the Dynamic Operational Target with its
 *                   UOM (`11,340 PCS`, bold) — see TARGET below;
 *                 · WEIGHT (KG): line 1 = Per Unit Weight (small, muted),
 *                   line 2 = Actual KG (bold, prominent) — the two former
 *                   columns fused into one;
 *                 · REJECTION / SCRAP: line 1 = Rejection KG (flat count),
 *                   line 2 = Rejection % — likewise fused.
 *                 Operator / breakdown reason are clamped to 2 lines.
 *   TARGET       · PRO-RATA. The stored master target is an 8-hour standard,
 *                 so a machine that really ran 7 hours must not be credited
 *                 with a full shift:
 *                     Per Hour Target = Stored Standard Target / 8
 *                     Dynamic Target   = Per Hour Target × Actual Running
 *                                         Hours   (12,960 / 8 × 7 = 11,340)
 *                 `line.target` IS that dynamic value, so Σ Target, the
 *                 weighted Achievement % and every KPI reconcile against it.
 *                 Actual Running Hours is the SAME figure the grid and the
 *                 runtime cell resolve (`Planned + Overtime − Downtime`,
 *                 falling back to the stored column). A row with no usable
 *                 run hours keeps its stored standard unchanged — pro-rating
 *                 it would zero the target — and says so on line 1
 *                 (`… (Standard 8h basis)`). Achievement is always
 *                 recomputed here against the dynamic denominator, never
 *                 echoed from a stale `achievementPercentage`.
 *                 The CSV keeps TARGET as a bare number (so Excel can still
 *                 SUM it) — only the arithmetic, not the context line,
 *                 travels to the spreadsheet.
 *   PER UNIT WT · the bare number (`0.00967`): the trailing ` KG/PCS` suffix
 *                 would wrap the narrow column, and the UOM travels in its
 *                 own trailing column anyway.
 *   OT          · `OT (H)` reads the canonical overtime rule (`overtime_hours`
 *                 → legacy `OT: X h` in remarks) via `entryOvertimeHours`, so
 *                 the paper figure always equals the grid's OT column and the
 *                 OT KPI. `—` when the entry has none.
 *   REJECTION % · `Rejection KG / (Actual KG + Rejection KG) × 100`, always
 *                 `.toFixed(2)` + `%`. The denominator is the TOTAL produced
 *                 (good + rejected), which is the same formula
 *                 `aggregateProductionTotals` already uses for the on-screen
 *                 scrap KPI — the two surfaces can no longer disagree. Both
 *                 operands are hard-cast with `Number()` (a decimal string
 *                 from the driver can never compare as 0) and only a zero
 *                 TOTAL produces `0.00%` (100% rejected of a zero-good run
 *                 correctly reads `100.00%`).
 *   ACHIEVEMENT · >= 70% → green ▲ next to the percentage; < 70% → red ▼.
 *                 The 70% threshold drives ONLY the arrow colour. The
 *                 denominator is ALWAYS the Dynamic Operational Target
 *                 (TARGET above), row by row, so the percentage tracks the
 *                 hours the machine was actually on the floor.
 *   RUNTIME     · the status cell NEVER shows a static word ("COMPLETED").
 *                 It is always the live runtime summary —
 *                 `11.5 hrs Running (95.8%) / 0.5 hrs Breakdown`, or
 *                 `8 hrs Running (100%)` when the shift had no downtime —
 *                 with the operator's downtime remark appended (` - Wire
 *                 jam`) when one was logged. Running / downtime are resolved
 *                 against `Shift Planned + Overtime` through the SAME
 *                 `effectiveRunning` / `effectiveDowntime` helpers the grid
 *                 renders, so paper and screen always agree. A row carrying
 *                 no hour data at all (no shift plan, nothing stored, no
 *                 downtime) prints the operator's remark on its own, or `—`
 *                 when there is none, rather than inventing a 100%.
 *   EXEC SUMMARY· always the standalone LAST page. One boxed card per
 *                 department — Target, Actual, the highlighted Achievement
 *                 %, and TWO further rows underneath it:
 *                   · Total Rejection:  the cumulative scrap, in KG;
 *                   · Scrap Percentage: that department's own pooled rate at
 *                     FOUR decimals (`0.0025%`) — see `rejectionPct4Label`,
 *                     because two digits round a low-weight wire's scrap to
 *                     a flat `0.00%` that reads as "nothing was rejected".
 *                 The KG still reuses the REJECTION / SCRAP cell renderer,
 *                 so a card can never disagree with the table above it.
 *   NESTED ITEMS · there is NO standalone item card. Each department's parts
 *                 are pooled BY ITEM CODE into the FOOTER of that SAME
 *                 department's card, giving a vertical hierarchy of
 *                 `department → its items`: `WIP-ST*` lands under
 *                 STRAIGHTENER, `WIP-SW*` under SWAGING, `WIP-SP*` under
 *                 SPOKE — because grouping follows the section the line was
 *                 booked into, never a sniffed code prefix. Every row carries
 *                 the code over the full product name, then the piece count
 *                 and the completed weight as two aligned right-hand columns,
 *                 plus a light `Scrap (Pcs / KG)` sub-metric only when that
 *                 item actually rejected something. Sorted by Σ Actual KG
 *                 descending with an alphabetical tie-break.
 *   DENSITY     · WEIGHT (KG) sheds the default horizontal cell padding (see
 *                 `tightColumnClass`) because it is the narrowest numeric
 *                 column in the table, and REJECTION / SCRAP runs a tighter
 *                 leading than the other fused cells. Both changes are
 *                 print + PDF; the on-screen grid keeps its own spacing.
 *
 * GLYPH MODE   · 'display' (print HTML + Excel) keeps the ▲/▼ glyphs;
 *               · 'pdf'     drops them to ASCII, because jsPDF writes UTF-16
 *                 for characters outside WinAnsiEncoding while embedding
 *                 WinAnsi fonts — the PDF draws the arrows as vector
 *                 triangles instead (see EntryList.exportPdf).
 *
 * This module is deliberately pure (no React, no antd, no import from
 * EntryList) so it can be unit-tested — see dailyProductionReport.test.ts.
 */

/* ------------------------------------------------------------------ *
 * Input shape — `ProductionEntryRow` (EntryList.tsx) satisfies it
 * structurally, so rows can be passed straight in.
 * ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ *
 * MULTI-ITEM DOCUMENTS — one entry, several produced parts.
 *
 * `production_entries.item_id` can only point at the FIRST produced item,
 * while every OUTPUT line lives in `production_entry_items` and ships back as
 * `nestedItems`. The interactive grid expands them behind a ➕; the three
 * record surfaces below must show them WITHOUT the operator clicking
 * anything, because a printed or exported document is the audit copy:
 *
 *   · print / PDF → a SUB-ROW indented under its parent entry (hierarchical);
 *   · Excel / CSV → N independent, consecutive, fully-populated rows
 *                   (flat, 1NF — sortable and filterable on its own).
 *
 * The gate is SHARED with the grid: one constant decides the toggle, the
 * sub-rows and the flat expansion, so the screen can never disagree with the
 * paper it was printed from.
 * ------------------------------------------------------------------ */

/** How many produced lines a document must hold before ANY surface expands
 *  it — grid toggle, printed sub-row, PDF sub-row and Excel flat rows all
 *  read this single value. */
export const MULTI_ITEM_THRESHOLD = 2;

/** One OUTPUT child line exactly as the list API ships it. */
export interface ReportNestedSource {
  lineNumber?: number | null;
  itemCode?: string | null;
  itemName?: string | null;
  uomCode?: string | null;
  actualQuantity?: number | string | null;
  scrapQuantity?: number | string | null;
  weightPerPiece?: number | string | null;
  weightPerMeter?: number | string | null;
  /** Spoke Packing batches only: what was packed and in which batch. */
  packingModeLabel?: string | null;
  batchNo?: string | null;
  cartons?: number | string | null;
}

/**
 * One nested item as it appears on a SUB-ROW / a flat Excel row.
 *
 * Deliberately carries NO `target` and NO `achievement`: both are
 * document-level figures owned by the parent row, and repeating them on every
 * sub-row would multiply Σ Target each time the sheet is summed — breaking
 * exactly the reconciliation an audit copy exists to protect. Excel restores
 * the figure once, on the first row of the block (see `csvSubLineRow`).
 */
export interface ReportNestedLine {
  /** Child line number inside the document (1, 2, 3 …). */
  lineNumber: number;
  /** Line 1 of the Item cell — the nested product's full name. */
  item: string;
  /** Product name without the packing mode, for totals pooled by item. */
  productName?: string;
  /** Packing mode and batch, for Spoke Packing batches. */
  packing?: string;
  /** Cartons packed, for Spoke Packing batches. */
  cartons?: number | null;
  /** Line 2 of the Item cell — the nested Item / WIP code. */
  itemCode: string;
  /** GOOD production pieces recorded against THIS nested line. */
  actual: number;
  /** Bare per-unit weight (`0.01053`), falling back to the UOM / `—`. */
  perUnitWeight: string;
  /** Weight (KG) of this nested line's good production. */
  actualKg: number | null;
  /** Rejected pieces recorded against THIS nested line. */
  rejection: number;
  /** Rejected weight (KG) for this nested line. */
  rejectionKg: number | null;
  /** `Rejection KG / (Actual KG + Rejection KG) × 100` for this line alone. */
  rejectionPct: number;
  /** This line's own unit of measure (`PCS`, `M`, …). */
  uom: string;
}

/** Either the raw API child lines or the built report sub-lines — the gate
 *  only ever inspects the COUNT, so both shapes are legal input here. */
type NestedLineHost = { nestedItems?: ReportNestedLine[] | ReportNestedSource[] | null };

/** The child lines of a report line, tolerant of rows that predate the field. */
export function nestedLinesOf(line: NestedLineHost | null | undefined): ReportNestedLine[] {
  const items = line?.nestedItems;
  return Array.isArray(items) ? (items as ReportNestedLine[]) : [];
}

/** True only for genuinely multi-item documents — a single child would be a
 *  byte-for-byte duplicate of its parent (verified: 92/92 single-child rows
 *  carry the parent's own item code and quantity), so it never expands. */
export function isMultiItemLine(line: NestedLineHost | null | undefined): boolean {
  return nestedLinesOf(line).length >= MULTI_ITEM_THRESHOLD;
}

/** One packing batch or one cut of a shift, as the WhatsApp Summary of that shift lists it. */
export interface ShiftLine { name: string; itemCode?: string; quantity: string; operator: string }

export interface ReportRowSource {
  entryDate?: string;
  departmentId?: string | null;
  shiftId?: string | null;
  /** Who worked the entry's shift. Overtime totals count these people, not the machines. */
  shiftCrew?: ShiftCrew | null;
  division?: { name?: string; divisionCode?: string } | null;
  department?: { name?: string; departmentCode?: string } | null;
  shift?: {
    name?: string;
    shiftCode?: string;
    startTime?: string | null;
    /** Shift master end time — line 2 of the Shift cell (`6:00 AM - 2:00 PM`). */
    endTime?: string | null;
    /** Shift master planned hours — the base of the runtime column. */
    plannedHours?: number | string | null;
  } | null;
  machine?: { machineCode?: string; name?: string } | null;
  machineNo?: string;
  /** Set on a consolidated Spoke Packing entry. */
  packingBatches?: ReportRowSource[];
  operatorName?: string;
  supervisorName?: string | null;
  /** Set only for the WhatsApp Summary of one shift. */
  shiftLines?: ShiftLine[];
  item?: {
    name?: string;
    itemCode?: string;
    weightPerPiece?: number | null;
    weightPerMeter?: number | null;
  } | null;
  uom?: { code?: string } | null;
  /** Every OUTPUT child line of this document (`nestedItems` on the list
   *  API). Present on multi-item and single-item entries alike; only the
   *  former is ever expanded (see `MULTI_ITEM_THRESHOLD`). */
  nestedItems?: ReportNestedSource[] | null;
  targetQuantity?: number | string;
  /** LOCKED planned hourly rate hydrated from this row's Target Master
   *  record (`machine_targets.target_quantity ÷ standard_hours`). Present on
   *  every machine-linked entry; absent on manual entries. */
  targetPerHour?: number | string | null;
  /** The Target Master row's own standard-hours basis (8, 12, 14 …). */
  targetStandardHours?: number | string | null;
  /** The Target Master row's own standard quantity. */
  targetStandardQuantity?: number | string | null;
  actualQuantity?: number | string;
  achievementPercentage?: number | string | null;
  scrapQuantity?: number | string;
  processScrapKg?: number | string | null;
  /** Downtime shown in the runtime column (hours + reason). */
  downtimeHours?: number | string;
  downtimeReasonText?: string | null;
  /** The entry's stop lines. Some entries keep their reason only here. */
  downtimes?: Array<{ reason?: string | null }> | null;
  /** Persisted running hours — fallback when the row has no shift plan. */
  runningHours?: number | string;
  /** Persisted overtime hours (the `OT (H)` column). Read by the canonical
   *  `entryOvertimeHours` rule, so legacy remarks `OT: X h` are honoured too. */
  overtimeHours?: number | string | null;
  /** Entry remarks — the legacy home of `OT: X h`, read by that same rule. */
  remarks?: string | null;
}

export interface ReportOptions {
  /** Division selected in the filter (already resolved to a name). */
  divisionName?: string | null;
  /** Filter date range, both `YYYY-MM-DD`. */
  dateFrom?: string | null;
  dateTo?: string | null;
  /** Label of the shift selected in the filter; used when no entry matches. */
  shiftName?: string | null;
  /** Timestamp shown in the header; defaults to now. */
  generatedAt?: string;
  /** Operator display name (lookup-aware) — supplied by EntryList. */
  operatorName?: (row: ReportRowSource) => string;
  /** Authoritative row status — `getEntryStatus` supplied by EntryList. */
  status?: (row: ReportRowSource) => string;
}

/* ------------------------------------------------------------------ *
 * Columns
 * ------------------------------------------------------------------ */
export type ReportColumnKey =
  | 'sr' | 'shift' | 'machine' | 'ot' | 'operator' | 'item' | 'target' | 'actual'
  | 'achievement' | 'weight' | 'status' | 'rejectionScrap' | 'remarks' | 'date';

export interface ReportColumn {
  key: ReportColumnKey;
  label: string;
  align: 'left' | 'center' | 'right';
  /** Percentage of the table width (columns always total 100). */
  width: number;
}

/* ------------------------------------------------------------------ *
 * FUSED (stacked) COLUMNS — the two-line cells.
 *
 * `weight` fuses the former `Per Unit Weight` + `Actual KG` columns and
 * `rejectionScrap` fuses `Rejection` + `Rejection %`. Each holds its pair as
 * line 1 / line 2 instead of two independent grid columns.
 *
 * This registry is the SINGLE source of truth for all three surfaces:
 *   · print  → `reportTwoLineHtml` maps main/sub onto the CSS classes;
 *   · PDF    → `STACKED_PDF` supplies the per-line colour + weight;
 *   · Excel  → `csvLineCell` joins the pair with a newline in one cell.
 *
 * Note the reversed emphasis: Item/Shift lead with the BOLD line and trail
 * with the muted one, while WEIGHT and TARGET lead muted (the small context
 * figure) and trail bold/prominent (Actual KG / the Dynamic Operational
 * Target — the numbers people read).
 *
 * TARGET deliberately breaks the "Excel joins the pair with a newline" rule
 * above: its cell stays a BARE NUMBER in the CSV so a spreadsheet can still
 * SUM / AVERAGE it. The per-hour + runtime context lives on print and PDF
 * only; the arithmetic (`line.target`) is pro-rated on every surface.
 * ------------------------------------------------------------------ */
export type StackedCellKey = 'item' | 'shift' | 'target' | 'weight' | 'rejectionScrap';

const STACKED_CELLS: Record<StackedCellKey, { main: string; sub: string }> = {
  item: { main: 'rp-item-name', sub: 'rp-item-code' },
  shift: { main: 'rp-shift-name', sub: 'rp-shift-time' },
  target: { main: 'rp-tg-top', sub: 'rp-tg-bottom' },
  weight: { main: 'rp-wt-top', sub: 'rp-wt-bottom' },
  rejectionScrap: { main: 'rp-rj-top', sub: 'rp-rj-bottom' },
};

export const STACKED_KEYS = Object.keys(STACKED_CELLS) as StackedCellKey[];

export function isStackedColumn(key: ReportColumnKey): key is StackedCellKey {
  return Object.prototype.hasOwnProperty.call(STACKED_CELLS, key);
}

/**
 * `c-tight` — the class that sheds the default horizontal cell padding.
 * WEIGHT (KG) carries it because it is the narrowest numeric column in the
 * table (two short stacked figures), so the 4px of breathing room the wide
 * text columns need is pure dead space there. TARGET carries it for the
 * opposite reason: its top line is the longest single line in the table
 * (`1,620 /h (For 7 hrs Run)`) and every one of its 4 pixels has to be
 * available to keep that context line on ONE physical line.
 * Applied to the header, the data rows and the total rows alike.
 */
export function tightColumnClass(key: ReportColumnKey): string {
  return key === 'weight' || key === 'target' ? 'c-tight' : '';
}

/** Phase 7 column order — Shift and Machine lead, OT audits the extra hours
 *  right beside the shift/machine parameters, achievement precedes the two
 *  fused columns, and the live runtime summary replaces the static status.
 *
 *  COMPACT 2-LINE RHYTHM — the width budget guarantees that no cell ever
 *  needs a third line (print CSS keeps every cell at ≤ 2 physical lines):
 *    · Machine 5 and OT 5 are the narrowest cells (short codes / `2.5h`);
 *    · Operator gives up 1% (7 → 6) and Item / Product 5% (22 → 15) to fund
 *      OT and the widened TARGET stack — 15% is the width the multi-day
 *      export already ships at, so a product name still sits on ONE line
 *      above its Item/WIP code;
 *    · TARGET widened 6 → 11: it is now a TWO-line cell (`1,620 /h (For
 *      7 hrs Run)` over `11,340 PCS`) and the context line is the longest
 *      single line in the table, so it needs the room plus `c-tight`;
 *    · WEIGHT (KG) keeps the 5 + 6 the two fused columns used to own (11),
 *      REJECTION / SCRAP the 6 + 6 (12 → trimmed to 10, since one header
 *      now covers both words) — those savings also fund OT;
 *    · Shift 9 holds the shift name (`General Shift`) on line 1 and the
 *      timing (`6:00 AM - 2:00 PM`) on line 2, neither one wrapping;
 *    · Status 10 is clamped to 2 lines and carries the runtime summary.
 *  The columns ALWAYS total 100 (asserted by dailyProductionReport.test.ts). */
const BASE_COLUMNS: ReportColumn[] = [
  { key: 'sr', label: 'Sr. #', align: 'center', width: 3.5 },
  { key: 'machine', label: 'Machine', align: 'left', width: 4.5 },
  { key: 'ot', label: 'OT (H)', align: 'right', width: 4 },
  { key: 'operator', label: 'Operator', align: 'left', width: 6 },
  { key: 'item', label: 'Item / Product', align: 'left', width: 14 },
  { key: 'target', label: 'Target', align: 'right', width: 10 },
  { key: 'actual', label: 'Actual', align: 'right', width: 6 },
  { key: 'achievement', label: 'Achievement %', align: 'right', width: 7.5 },
  { key: 'weight', label: 'WEIGHT (KG)', align: 'right', width: 9.5 },
  { key: 'status', label: 'Breakdown Reason / Status', align: 'left', width: 9 },
  { key: 'rejectionScrap', label: 'REJECTION / SCRAP', align: 'right', width: 8.5 },
  { key: 'remarks', label: 'Remarks', align: 'left', width: 17.5 },
];

const DATE_COLUMN: ReportColumn = { key: 'date', label: 'Date', align: 'center', width: 6 };

/** Columns available only when the export spans several days. The Date column
 *  costs 6%, taken from Item (2), Operator (1), Status (1),
 *  REJECTION / SCRAP (1) and Remarks (1) so the set still totals 100. */
function buildColumns(showDate: boolean): ReportColumn[] {
  if (!showDate) return BASE_COLUMNS.map((c) => ({ ...c }));
  const narrower: Partial<Record<ReportColumnKey, number>> = {
    item: 13,
    operator: 5,
    status: 8,
    rejectionScrap: 8,
    remarks: 15,
  };
  return [
    ...BASE_COLUMNS.map((c) => (narrower[c.key] != null ? { ...c, width: narrower[c.key]! } : { ...c })),
    { ...DATE_COLUMN },
  ];
}

/** Number of leading columns merged into the single summary/label cell
 *  (Sr. # + Shift + Machine + OT + Operator). */
export function reportLabelSpan(columns: ReportColumn[]): number {
  const idx = columns.findIndex((c) => c.key === 'item');
  return idx > 0 ? idx : 1;
}

/* ------------------------------------------------------------------ *
 * Rows / totals
 * ------------------------------------------------------------------ */
export type ShiftKind = 'DAY' | 'NIGHT';

export interface ReportLine {
  sr: number;
  machine: string;
  operator: string;
  /** Line 1 of the Item / Product cell — the product name (bold, dark). */
  item: string;
  /** Line 2 of the Item / Product cell — the Item/WIP code (light gray). */
  itemCode: string;
  /** The Master Plan figure recovered on the standard-shift basis
   *  (`perHour × 8`). Kept for audit; `target` is the value actually
   *  reported. */
  standardTarget: number;
  /** `Master Plan factor = Master Standard Target ÷ Master Standard Hours`
   *  — line 1 of the TARGET cell, `4,320 /h`. Recovered from the stored plan
   *  figure ÷ its running hours; NEVER production output ÷ hours. */
  targetPerHour: number;
  /** Actual machine running hours the target was scaled to
   *  (`Planned + Overtime − Downtime`). 0 = no run hours logged, in which
   *  case `target` stays at `standardTarget`. */
  targetHours: number;
  /** The DYNAMIC OPERATIONAL TARGET: `targetPerHour × targetHours`, or the
   *  untouched plan figure when the row carries no run hours. This is
   *  what every surface prints AND what achievement is divided by, so Σ
   *  target, Σ actual and Achievement % always reconcile. */
  target: number;
  /** The configured / entered target before the Packing bench-rate
   *  override (`PACKING_HOURLY_TARGET_PCS × hours`) replaced `target`.
   *  Set only on lines that override touched; the Director WhatsApp summary
   *  reads it so it never reports a synthesised target. */
  configuredTarget?: number;
  actual: number;
  perUnitWeight: string;
  actualKg: number | null;
  achievement: number | null;
  /** Authoritative status from `getEntryStatus` — carried as data only; the
   *  rendered cell always shows `runtime`, never this word. */
  status: string;
  /** Line 1 of the Shift cell — the shift name. */
  shift: string;
  /** Line 2 of the Shift cell — `6:00 AM - 2:00 PM`, or `-` when unknown. */
  shiftTime: string;
  shiftKind: ShiftKind;
  /** Cartons packed. Spoke Packing only; Control Cable packs in coils. */
  cartons?: number | null;
  /** Overtime hours (canonical `overtime_hours` → legacy remarks fallback): how long this machine ran extra. */
  ot: number;
  /** The entry behind the line. Man-hours of several lines are worked out from it. */
  source: ReportRowSource;
  rejection: number;
  rejectionKg: number | null;
  /** `Rejection KG / (Actual KG + Rejection KG) × 100`, 2 decimals — the same
   *  formula `aggregateProductionTotals` uses on screen. 0 only when the total
   *  produced KG is zero / unknown. */
  rejectionPct: number;
  /** Process Cutting Scrap (KG) — reported independently from part scrap. */
  processScrapKg: number;
  /** OUTPUT child lines — built for EVERY entry, but only ever rendered when
   *  `isMultiItemLine` is true (single-child lines would repeat the parent). */
  nestedItems?: ReportNestedLine[];
  /** Live runtime summary replacing the static status word —
   *  `11.5 hrs Running (95.8%) / 0.5 hrs Breakdown - Wire jam`. */
  runtime: string;
  /** Hours stopped, as shown in `runtime`, and the reasons recorded for them. */
  downtime?: number;
  downtimeReasons?: string[];
  remarks: string;
  uom: string;
  date: string;
}

export interface ReportTotals {
  departments: number;
  entries: number;
  machines: number;
  target: number;
  actual: number;
  actualKg: number;
  /** Man-hours of overtime (`manpowerOvertime`), never the sum of the lines' machine hours. */
  ot: number;
  rejection: number;
  rejectionKg: number;
  /** Σ Rejection KG / (Σ Actual KG + Σ Rejection KG) × 100. */
  rejectionPct: number;
  /** Cumulative Process Cutting Scrap (KG). */
  processScrapKg: number;
  /** Weighted achievement: ΣActual / ΣTarget × 100 (null when no target). */
  achievement: number | null;
}

/** Day-shift rows + their total, night-shift rows + their total. */
export interface ReportShiftGroup {
  kind: ShiftKind;
  /** `Day Shift` / `Night Shift` — the total row reads `<label> Total`. */
  label: string;
  lines: ReportLine[];
  totals: ReportTotals;
}

export interface ReportSection {
  name: string;
  /** Every line of the department, already in report (shift → machine) order. */
  lines: ReportLine[];
  /** Only the shifts that actually have entries. */
  shiftGroups: ReportShiftGroup[];
  totals: ReportTotals;
}

/** One printable/exportable block: a shift group (or the department roll-up)
 *  followed by its total row. Shared by Print, PDF and Excel. */
export interface ReportBlock {
  kind: 'shift' | 'department';
  label: string;
  lines: ReportLine[];
  totals: ReportTotals;
}

export interface DailyProductionReport {
  title: string;
  divisionName: string;
  divisionLabel: string;
  dateLabel: string;
  shiftLabel: string | null;
  metaLine: string;
  generatedLabel: string;
  showDate: boolean;
  columns: ReportColumn[];
  sections: ReportSection[];
  grand: ReportTotals;
}

/* ------------------------------------------------------------------ *
 * Constants + helpers
 * ------------------------------------------------------------------ */

/**
 * Fixed production sequence (Phase 6). Departments not listed here are kept
 * after these five, sorted A→Z by name.
 */
export const DEPARTMENT_ORDER = ['Straightener', 'Swagging', 'Spoke', 'Plating', 'Packing'] as const;

/** Achievement at or above this percentage counts as "on target". */
export const ACHIEVEMENT_THRESHOLD = 70;

export type AchievementTone = 'up' | 'down';

export type ReportGlyphMode = 'display' | 'pdf';

/** `▲` / `▼` shown next to the achievement percentage (print + Excel). */
export const TONE_GLYPH: Record<AchievementTone, string> = { up: '▲', down: '▼' };

export const TONE_COLOR: Record<AchievementTone, [number, number, number]> = {
  up: [22, 163, 74],
  down: [220, 38, 38],
};

/** Natural (numeric-aware) compare: SPK-02 < SPK-10, SW-01 < SW-02. */
export function compareMachineNo(a?: string, b?: string): number {
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

/**
 * Day vs Night classification for the shift master of this system:
 *   · explicit keyword first — "Shift C (Night)", "General Shift (Night)" are
 *     NIGHT; "Shift A (Morning)", "Shift B (Afternoon)", "General Shift (Day)"
 *     are DAY;
 *   · else the shift's start hour (18:00–04:59 = NIGHT, e.g. E2E 12h = 06:00
 *     → DAY);
 *   · else DAY (safe default — Day Shift is always printed first).
 */
export function classifyShift(
  shift?: { name?: string; shiftCode?: string; startTime?: string | null } | null,
): ShiftKind {
  const text = `${shift?.name ?? ''} ${shift?.shiftCode ?? ''}`.toUpperCase();
  if (/\b(NIGHT|GRAVEYARD|SWING)\b/.test(text)) return 'NIGHT';
  if (/\b(DAY|MORNING|AFTERNOON)\b/.test(text)) return 'DAY';
  const m = /^(\d{1,2}):(\d{2})/.exec((shift?.startTime ?? '').trim());
  if (m) {
    const hour = Number(m[1]);
    return hour >= 18 || hour < 5 ? 'NIGHT' : 'DAY';
  }
  return 'DAY';
}

/**
 * Rank of a department name in the fixed sequence (lower prints first).
 * Exact name wins; otherwise the LONGEST matching keyword wins so
 * "Spoke Plating" → Plating and "Spoke Packing" → Packing. Unlisted
 * departments get `DEPARTMENT_ORDER.length` and sort A→Z after the sequence.
 */
export function departmentRank(name: string): number {
  const lower = String(name ?? '').trim().toLowerCase();
  let best = -1;
  let bestLen = -1;
  let exact = false;
  DEPARTMENT_ORDER.forEach((key, index) => {
    const k = key.toLowerCase();
    if (k === lower) {
      best = index;
      exact = true; // an exact name beats any partial match
      return;
    }
    if (exact) return;
    if (lower.includes(k) && k.length > bestLen) {
      best = index;
      bestLen = k.length;
    }
  });
  return best >= 0 ? best : DEPARTMENT_ORDER.length;
}

/** Single bench/station base packing target: 125 Cartons (180,000 PCS) / 8 Hours = 22,500 PCS / hour. */
export const PACKING_HOURLY_TARGET_PCS = 22500;

export function isPackingDepartment(name: string): boolean {
  return String(name ?? '').toLowerCase().includes('pack');
}

/** ▲ when the achievement reaches the threshold, ▼ below it (null when the
 *  achievement cannot be computed). */
export function achievementTone(value: number | null | undefined): AchievementTone | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return value >= ACHIEVEMENT_THRESHOLD ? 'up' : 'down';
}

const blank = (v?: string | null): string => (v ?? '').trim();
const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;

/**
 * Line 1/2 of the runtime column — ALWAYS the live operation summary, never a
 * static status word:
 *
 *   `11.5 hrs Running (95.8%) / 0.5 hrs Breakdown - Coil change`
 *   `8 hrs Running (100%)`
 *
 * The hours are formatted with `formatNumber(…, 1)`, which drops trailing
 * zeros — that is what renders `8 hrs` and `(100%)` without a spurious
 * `.0`, while `95.8` keeps its single decimal. The breakdown half is omitted
 * entirely when the shift had no downtime, and the operator's logged remark
 * is appended last so the cause is auditable on paper.
 *
 * `available` is `Shift Planned + Overtime`, where a 12-hour shift already holds
 * its overtime (0 when the row carries no shift plan); `running`/`downtime` are the figures already resolved against it by
 * `effectiveRunning` / `effectiveDowntime`, so the printed percentage is the
 * share of the AVAILABLE hours the machine actually ran.
 */
export function runtimeText(
  running: number,
  downtime: number,
  available: number,
  reason: string,
): string {
  // No hour data at all on this row (no shift plan, nothing stored, no
  // downtime): the report must not fabricate a confident "100%" for a
  // machine it knows nothing about. A remark the operator DID log still
  // stands on its own as the reason text — never silently discarded.
  if (!(available > 0) && !(running > 0) && !(downtime > 0)) return reason || '—';
  // With a shift plan the share is against the AVAILABLE hours; without one
  // it can only be against the hours the row actually accounts for.
  const base = available > 0 ? available : running + downtime;
  const pct = base > 0 ? (running / base) * 100 : 0;
  const head = `${formatNumber(running, 1)} hrs Running (${formatNumber(pct, 1)}%)`;
  const body = downtime > 0 ? `${head} / ${formatNumber(downtime, 1)} hrs Breakdown` : head;
  return reason ? `${body} - ${reason}` : body;
}

/* ------------------------------------------------------------------ *
 * PRO-RATA TARGET — the TARGET cell's math
 *
 * THE PLANNED HOURLY RATE IS A STORED ASSET, NOT A CALCULATION.
 *
 * The Target Master table (machine_targets) stores the absolute, locked
 * planned rate for every machine/shift row:
 *
 *     machine_targets.target_quantity ÷ machine_targets.standard_hours
 *         34,560 PCS ÷ 8 h = 4,320 PCS/h      (SPK-01 … SPK-05)
 *
 * The production entry keeps the FK that points at that exact row
 * (production_entries.machine_target_id), and the server now ships the rate
 * with every row as `targetPerHour`. It is READ, never re-derived — not from
 * actual floor output, not from an assumed 8-hour basis, not by dividing a
 * running-hours figure blindly.
 *
 * WHY THE ENTRY'S OWN `target_quantity` CANNOT BE THE SOURCE:
 * it is a snapshot written as
 *
 *     stored = master quantity × working hours ÷ standard hours
 *
 * taken at SAVE time, so it silently goes stale the moment the hour matrix
 * is edited afterwards. A live audit proved it — only 179 of 211 master-
 * linked rows still satisfy `stored ÷ running hours = master rate`, e.g.
 * Tanveer Hussain / SPK-01 / 07-Oct: stored 12,960 (= 4,320 × 3, hours at
 * save) while the grid displays a 7-hour run. Re-deriving a rate from that
 * stale figure invents 1,851 /h for a machine whose master says 4,320 /h.
 *
 * THE ONE CORRECT FORMULA, applied ONCE here so the grid, the printed page,
 * the PDF and the CSV can never disagree:
 *
 *     Per Hour Target          = machine_targets rate (READ, e.g. 4,320 /h)
 *     Dynamic Operational Target = rate × Actual Machine Running Hours
 *                                  (4,320 × 7 = 30,240 PCS)
 *
 * NEVER divide actual production output by hours — output is the result,
 * not the plan. `achievement` is then recomputed against that DYNAMIC
 * target, so the percentage can no longer be inflated by a stale denominator.
 * ------------------------------------------------------------------ */

/** The stored master targets are mapped against this standard shift. */
export const STANDARD_SHIFT_HOURS = 8;

export interface ProRataTarget {
  /** The Master's own standard figure (`quantity ÷ hours × standard hours`). */
  standard: number;
  /** THE LOCKED PLANNED HOURLY RATE, read straight from the Target Master
   *  row — e.g. 4,320. Never output ÷ hours, never `stored ÷ 8`, never
   *  `stored ÷ run hours`. 0 means the row carries no machine-linked
   *  target, so there is genuinely no rate to show. */
  perHour: number;
  /** Actual machine running hours the target was scaled to; 0 = none. */
  hours: number;
  /** `Planned Hourly Rate × Actual Running Hours` — what screen and paper show. */
  target: number;
  /** False when no run hours were available, so `target` is the plan figure. */
  proRated: boolean;
}

/**
 * The locked planned-hourly-rate fields the server hydrates onto every entry
 * straight from its Machine Target Master row (see `hydrateMasterTargetRates`
 * in the backend). `null`/absent means the entry has NO machine-linked target
 * (a manual entry), in which case `proRataTarget` reports NO hourly rate at
 * all — because none exists anywhere in the data — instead of inventing one
 * by dividing the saved snapshot.
 */
export interface MasterTargetRate {
  /** `machine_targets.target_quantity ÷ machine_targets.standard_hours`. */
  perHour: number;
  /** The master row's own standard-hours basis (8, 12, 14 …), if known. */
  standardHours?: number | null;
  /** The master row's own standard quantity over `standardHours`. */
  standardQuantity?: number | null;
}

/**
 * Read the locked master rate off a grid/report row, or `null` when the row
 * carries no machine-linked target. Purely a reader — it performs no target
 * arithmetic of its own beyond a `Number()` cast of what the DB supplied.
 */
export function masterRateOf(
  row: {
    targetPerHour?: number | string | null;
    targetStandardHours?: number | string | null;
    targetStandardQuantity?: number | string | null;
  } | null
  | undefined,
): MasterTargetRate | null {
  const perHour = Math.max(0, toNum(row?.targetPerHour));
  if (!(perHour > 0)) return null;
  return {
    perHour,
    standardHours: toNum(row?.targetStandardHours) || null,
    standardQuantity: toNum(row?.targetStandardQuantity) || null,
  };
}

/**
 * `Per Hour Target × Actual Running Hours`, anchored on the locked master rate.
 *
 * THREE CASES, in strict priority order — and they are the ONLY three:
 *
 *  1. Master rate present + run hours present →
 *         target = rate × hours   (4,320 × 7 = 30,240)
 *     This is the normal path and the whole point of this function.
 *  2. Master rate present + NO run hours →
 *         the entry's stored plan figure stands. Nothing can be pro-rated
 *     against zero hours without silently zeroing a perfectly good target
 *     (or dividing by it), and `proRated` is false so line 1 admits it
 *     (`4,320 /h (Standard 12h basis)`).
 *  3. NO master rate (manual entry) →
 *         `perHour` is 0 and the entry's stored plan figure stands.
 *     THIS FUNCTION NEVER REVERSE-DIVIDES A SAVED SNAPSHOT. `stored ÷ hours`
 *     is the backwards arithmetic this whole feature exists to kill: it reads
 *     the floor's own output back as if it were the plan, so an under-producing
 *     line reports a low "target" (12,960 ÷ 7 = 1,851 /h on SPK-01) and an
 *     over-producing line reports a high one. For the SAME machine + item the
 *     rate must be identical on every row, and the only value that can do that
 *     is the one READ from the Target Master. With no master row there is no
 *     rate to read, so line 1 says exactly that rather than fabricating one.
 */
export function proRataTarget(
  standardTarget: number | string | null | undefined,
  runningHours: number | string | null | undefined,
  master?: MasterTargetRate | null,
): ProRataTarget {
  const stored = Math.max(0, toNum(standardTarget));
  const hours = round2(Math.max(0, toNum(runningHours)));

  // ── 1 & 2 — the locked rate, read from the Target Master row ──────────
  const rate = master ? Math.max(0, round4(master.perHour)) : 0;
  if (rate > 0) {
    const masterHours = Math.max(0, toNum(master!.standardHours));
    const masterQty = Math.max(0, toNum(master!.standardQuantity));
    // The master's own standard figure: its stored quantity when it knows
    // it, otherwise the rate expressed over its standard hours.
    const standard = round4(masterQty > 0 ? masterQty : rate * (masterHours > 0 ? masterHours : STANDARD_SHIFT_HOURS));
    if (hours > 0) return { standard, perHour: rate, hours, target: round4(rate * hours), proRated: true };
    // No hours to scale over: the entry's stored plan figure stands (it is
    // what the row was saved with), while `standard` still carries the
    // master's real basis so line 1 reports the master's own hour count.
    return { standard, perHour: rate, hours: 0, target: stored, proRated: false };
  }

  // ── 3 — no machine-linked target: report NO rate, never derive one ────
  return { standard: stored, perHour: 0, hours: 0, target: stored, proRated: false };
}

/**
 * Line 1 (the muted top tier) of the TARGET cell.
 *
 * With a locked rate it reads the rate plus the runtime it was scaled over —
 * `4,320 /h (For 7 hrs Run)` — or, when the row has no run hours, the rate
 * against its own standard (`4,320 /h (Standard 12h basis)`), the basis being
 * `standard ÷ perHour` so it can never disagree with line 2.
 *
 * Without a locked rate there is NOTHING to print here. The only way to
 * manufacture a `/h` figure would be `stored ÷ hours`, which reports the
 * floor's own output back as the plan and made the same machine+item read
 * 4,320 on one row and 1,851 on another — so the cell says so plainly.
 */
export const NO_MASTER_RATE_TEXT = 'Master rate not linked';

export function targetTopText(t: ProRataTarget): string {
  if (!(t.perHour > 0)) return NO_MASTER_RATE_TEXT;
  const perHour = formatNumber(t.perHour, 2);
  if (t.proRated) return `${perHour} /h (For ${formatNumber(t.hours, 2)} hrs Run)`;
  return `${perHour} /h (Standard ${formatNumber(t.standard / t.perHour, 0)}h basis)`;
}

/** Line 2 (the bold bottom tier) of the TARGET cell — the Dynamic Operational
 *  Target with its UOM: `11,340 PCS`. */
export function targetBottomText(t: ProRataTarget, uom?: string | null): string {
  const value = formatNumber(t.target, 2);
  const unit = blank(uom);
  return unit ? `${value} ${unit}` : value;
}

/** The pro-rata figures behind one report line's TARGET cell, rebuilt from the
 *  line itself so the printer, the PDF and the grid all read the same source. */
export function lineProRata(line: ReportLine): ProRataTarget {
  return {
    standard: line.standardTarget,
    perHour: line.targetPerHour,
    hours: line.targetHours,
    target: line.target,
    // Only a row that BOTH has a locked rate and real run hours was scaled.
    // A manual entry has hours but no rate, and it was never pro-rated.
    proRated: line.targetHours > 0 && line.targetPerHour > 0,
  };
}

/** Rejection % — `Rejection KG / (Actual KG + Rejection KG) × 100`, 2 decimals.
 *  The denominator is the TOTAL produced (good + rejected), which is exactly
 *  what `aggregateProductionTotals` uses for the on-screen scrap KPI, so the
 *  two surfaces can never disagree. Both operands are hard-cast to Number
 *  first so a decimal string coming back from the driver can never silently
 *  compare as 0. Only a zero / unknown TOTAL yields `0.00%` — a run that
 *  produced nothing but scrap correctly reads `100.00%`. */
function rejectionPercent(rejectionKg: number | null | undefined, actualKg: number | null | undefined): number {
  const actual = Number(toNum(actualKg));
  const rejected = Number(toNum(rejectionKg));
  const total = actual + rejected;
  if (!(total > 0)) return 0; // 0, null, '' or NaN total → 0.00%
  return round2((rejected / total) * 100);
}

/** `0.15%` — always exactly 2 decimals, so an empty weight reads `0.00%`. */
export function rejectionPctLabel(pct: number | null | undefined): string {
  return `${toNum(pct).toFixed(2)}%`;
}

/**
 * `0.1135%` — the pooled rejection rate at EXACTLY FOUR decimal places,
 * computed straight from the kilogrammes:
 * `Rejection KG / (Actual KG + Rejection KG) × 100`.
 *
 * This is deliberately NOT `rejectionPctLabel(rejectionPercent(...))`.
 * `rejectionPercent` runs `round2` before returning, so re-formatting its
 * result could only ever pad zeros — `0.11%` would become `0.1100%`, and the
 * low-weight wire fractions this exists for (`0.0025%`, `0.0310%`) would
 * still be flat `0.0000%`. The denominator is the TOTAL produced (good +
 * rejected), the same one `aggregateProductionTotals` uses on screen, so card
 * and KPI still agree — only the precision differs. A zero / unknown total
 * yields `0.0000%`; the body table keeps `rejectionPctLabel`'s two digits so
 * its narrow 10% column never wraps onto a second line.
 */
export function rejectionPct4Label(
  rejectionKg: number | null | undefined,
  actualKg: number | null | undefined,
): string {
  const actual = Number(toNum(actualKg));
  const rejected = Number(toNum(rejectionKg));
  const total = actual + rejected;
  if (!(total > 0)) return '0.0000%';
  return `${((rejected / total) * 100).toFixed(4)}%`;
}

/** Bare per-unit weight (`0.00967`) — `perUnitWeightLabel`'s trailing
 *  ` KG/<UOM>` suffix is dropped: in the narrow weight column it pushes the
 *  cell onto a third line. Empty when the item has no usable weight, so the
 *  caller can fall back to the UOM / `—`. */
export function perUnitWeightValue(
  uom: string,
  weightPerPiece?: number | null,
  weightPerMeter?: number | null,
): string {
  const label = perUnitWeightLabel(uom, weightPerPiece, weightPerMeter);
  return label ? label.split(' ')[0] : '';
}

/** Shift name with its time window, as written in the header and messages. */
function shiftText(line: Pick<ReportLine, 'shift' | 'shiftTime'>): string {
  return line.shiftTime && line.shiftTime !== '-' ? `${line.shift} (${line.shiftTime})` : line.shift;
}

function addLine(acc: { totals: ReportTotals; machines: Set<string> }, line: ReportLine): void {
  acc.totals.entries += 1;
  acc.totals.target += line.target;
  acc.totals.actual += line.actual;
  acc.totals.actualKg += line.actualKg ?? 0;
  acc.totals.rejection += line.rejection;
  acc.totals.rejectionKg += line.rejectionKg ?? 0;
  acc.totals.processScrapKg += line.processScrapKg ?? 0;
  if (line.machine) acc.machines.add(line.machine);
  acc.totals.machines = acc.machines.size;
}

function finishTotals(totals: ReportTotals, lines: ReportLine[]): ReportTotals {
  totals.actualKg = round4(totals.actualKg);
  totals.ot = manpowerOvertime(lines.map((l) => l.source)).manHours;
  totals.rejection = Math.round(totals.rejection);
  totals.rejectionKg = round4(totals.rejectionKg);
  totals.processScrapKg = round4(totals.processScrapKg);
  totals.rejectionPct = rejectionPercent(totals.rejectionKg, totals.actualKg);
  totals.achievement = totals.target > 0 ? round2((totals.actual / totals.target) * 100) : null;
  return totals;
}

function emptyTotals(departments: number): ReportTotals {
  return {
    departments, entries: 0, machines: 0, target: 0, actual: 0, actualKg: 0, ot: 0,
    rejection: 0, rejectionKg: 0, rejectionPct: 0, processScrapKg: 0, achievement: null,
  };
}

/* ------------------------------------------------------------------ *
 * Model builder
 * ------------------------------------------------------------------ */

/** Σ of a document's nested KG figures. Returns `null` — NEVER a partial
 *  sum — when any child has no usable weight basis, so a part whose weight is
 *  unknown cannot quietly make the parent row under-report itself. */
function sumNestedKg(nested: readonly ReportNestedLine[]): number | null {
  let total = 0;
  for (const sub of nested) {
    if (sub.actualKg == null) return null;
    total += sub.actualKg;
  }
  return total;
}

/** Map one row's OUTPUT child lines into report-ready sub-lines, each with its
 *  own unit weight, KG and scrap percentage. */
function buildNestedLines(row: ReportRowSource, parentUom: string): ReportNestedLine[] {
  const source = row.nestedItems;
  if (!Array.isArray(source)) return [];
  return source.map((n) => {
    const uom = blank(n.uomCode) || parentUom;
    const wpp = toNum(n.weightPerPiece);
    const wpm = toNum(n.weightPerMeter);
    const actual = toNum(n.actualQuantity);
    const rejection = toNum(n.scrapQuantity);
    const actualKg = calcActualKg(uom, actual, wpp, wpm);
    const rejectionKg = calcActualKg(uom, rejection, wpp, wpm);
    const actualKgRounded = actualKg == null ? null : round4(actualKg);
    const rejectionKgRounded = rejectionKg == null ? null : round4(rejectionKg);
    const code = blank(n.itemCode);
    const name = blank(n.itemName);
    const packing = [blank(n.packingModeLabel), blank(n.batchNo)].filter(Boolean).join(', ');
    return {
      lineNumber: toNum(n.lineNumber),
      item: [name || code || '—', packing && `(${packing})`].filter(Boolean).join(' '),
      productName: name || code || '—',
      packing,
      cartons: n.cartons == null ? null : toNum(n.cartons),
      /* Two clean lines, matching the parent cell: a code equal to the name
       * is dropped rather than printed twice. */
      itemCode: code && code !== (name || code) ? code : '',
      actual,
      perUnitWeight: perUnitWeightValue(uom, wpp, wpm) || uom || '—',
      actualKg: actualKgRounded,
      rejection,
      rejectionKg: rejectionKgRounded,
      rejectionPct: rejectionPercent(rejectionKgRounded, actualKgRounded),
      uom,
    };
  });
}

/** Cartons of the packing batches, else the figure written on the batch, else pieces / 1,440. */
function cartonsOf(row: ReportRowSource, pieces: number, nested: ReportNestedLine[]): number {
  if (nested.length > 0 && nested.every((n) => n.cartons != null)) {
    return round2(nested.reduce((sum, n) => sum + (n.cartons ?? 0), 0));
  }
  return toNum(/\bCartons:\s*([\d.]+)/i.exec(row.remarks ?? '')?.[1]) || round2(pieces / PIECES_PER_CARTON);
}

export function buildDailyProductionReport(
  rows: readonly ReportRowSource[],
  opts: ReportOptions = {},
): DailyProductionReport {
  const operatorName = opts.operatorName ?? ((r: ReportRowSource) => r.operatorName || '—');
  const statusOf = opts.status ?? (() => '—');
  /* Hand packing prints as day work, but its target is still shared per SAVED
   * shift, so the department target does not move with the label. */
  const savedShiftKind = new Map<ReportLine, ShiftKind>();

  /* --- map + group by department ---------------------------------- */
  const groups = new Map<string, ReportLine[]>();
  for (const row of rows) {
    const departmentName = blank(row.department?.name) || blank(row.department?.departmentCode) || 'Unassigned Department';
    const machine = blank(row.machine?.machineCode) || blank(row.machineNo) || '—';
    const uom = blank(row.uom?.code);
    const actual = toNum(row.actualQuantity);
    const isPieceUom = !uom || uom.toUpperCase() === 'PCS' || uom.toUpperCase() === 'PC' || uom.toUpperCase() === 'PIECES';
    const rawRejection = toNum(row.scrapQuantity);
    const rejection = isPieceUom && rawRejection >= 1 ? Math.round(rawRejection) : rawRejection;
    const processScrapKg = Math.max(0, toNum(row.processScrapKg));
    const nested = buildNestedLines(row, uom);
    const handPacking = isHandPackingRow(row);
    const spokePacking = handPacking && /spoke/i.test(departmentName);
    // The API counts cartons per line only when it merges several batches.
    if (spokePacking && nested.length >= MULTI_ITEM_THRESHOLD) {
      nested.forEach((n) => { n.cartons = n.cartons ?? round2(n.actual / PIECES_PER_CARTON); });
    }

    /* --- WEIGHT (KG) -------------------------------------------------
     * A multi-item document's pieces come from SEVERAL parts, each with its
     * OWN unit weight, so `calcActualKg` on the parent would apply child #1's
     * weight to every piece in the document (measured deltas up to 18.4 KG on
     * live rows). Every child ships weight data, so the parent ROLLS UP from
     * its children — which is also what makes the printed parent row and the
     * flat Excel rows sum to exactly the same figure.
     *
     * SCRAP deliberately does NOT roll up: older entries record it at ENTRY
     * level only (one live entry holds 12.87 KG while all of its children
     * report 0). Taking scrap from the children would delete real rejected
     * stock from the audit copy, so the parent keeps the entry figure, with
     * what the lines do record weighed as their own part. Excel carries the
     * rest on the block's first row — see `csvSubLineRow`. */
    const rolledUp = nested.length >= MULTI_ITEM_THRESHOLD;
    const actualKg =
      (rolledUp
        ? sumNestedKg(nested)
        : calcActualKg(uom, actual, row.item?.weightPerPiece, row.item?.weightPerMeter)) ??
      parseWeightKgFromRemarks(row.remarks);
    const rejectionKg =
      entryRejectionKg({ ...row, uom: { code: uom }, scrapQuantity: rejection }) ??
      parsePartRejectionKgFromRemarks(row.remarks);
    const itemCode = blank(row.item?.itemCode);
    const itemName = blank(row.item?.name);
    const actualKgRounded = actualKg == null ? null : round4(actualKg);
    const rejectionKgRounded = rejectionKg == null ? null : round4(rejectionKg);

    /* --- OT (H) + the live runtime summary -------------------- */
    const ot = entryOvertimeHours(row);
    const planned = shiftPlanHours(row, toNum(row.shift?.plannedHours));
    const storedRunning = round2(Math.max(0, toNum(row.runningHours)));
    const downtime = round2(Math.max(0, toNum(row.downtimeHours)));
    // Same resolution the grid renders: running = Planned + OT − Downtime,
    // falling back to the stored column when the row carries no shift plan.
    const running = effectiveRunning(storedRunning, downtime, planned, ot);
    const downShown = effectiveDowntime(storedRunning, downtime, planned, ot);
    // What the shift holds without any stop. The 12 hours of a long shift already include its overtime.
    const available = planned > 0 ? effectiveRunning(storedRunning, 0, planned, ot) : 0;

    /* --- PRO-RATA TARGET + the achievement that rides on it -----
     * `target` is the DYNAMIC operational target: the LOCKED planned hourly
     * rate read from this row's Target Master record × the real running
     * hours (4,320 × 7 = 30,240) — never the raw master number and never a
     * rate re-derived from floor output. Achievement is therefore ALWAYS
     * recomputed here: a stale `achievementPercentage` the backend derived
     * from a stale snapshot target would silently undo the whole repair. */
    const prorata = proRataTarget(row.targetQuantity, running, masterRateOf(row));
    const achievement = prorata.target > 0 ? round2((actual / prorata.target) * 100) : null;

    const shiftParts = shiftLabelParts(row.shift, { handPacking });
    const shiftKind = classifyShift(row.shift);

    const line: ReportLine = {
      sr: 0,
      machine,
      operator: blank(operatorName(row)) || '—',
      /* two clean lines: product name, then the Item/WIP code (never
       * bundled as `Name (CODE)`). A code equal to the name is dropped. */
      item: itemName || itemCode || '—',
      itemCode: itemCode && itemCode !== (itemName || itemCode) ? itemCode : '',
      standardTarget: prorata.standard,
      targetPerHour: prorata.perHour,
      targetHours: prorata.hours,
      target: prorata.target,
      actual,
      perUnitWeight: perUnitWeightValue(uom, row.item?.weightPerPiece, row.item?.weightPerMeter) || uom || '—',
      actualKg: actualKgRounded,
      achievement,
      status: blank(statusOf(row)) || '—',
      ot,
      source: row,
      shift: shiftParts?.name ?? '—',
      shiftTime: shiftParts?.window || '-',
      shiftKind: handPacking && shiftParts?.name === 'General Shift' ? 'DAY' : shiftKind,
      cartons: spokePacking ? cartonsOf(row, actual, nested) : null,
      rejection,
      rejectionKg: rejectionKgRounded,
      rejectionPct: rejectionPercent(rejectionKgRounded, actualKgRounded),
      processScrapKg,
      nestedItems: nested,
      runtime: runtimeText(running, downShown, available, blank(row.downtimeReasonText)),
      downtime: downShown,
      downtimeReasons: (blank(row.downtimeReasonText) ? [row.downtimeReasonText] : (row.downtimes ?? []).map((d) => d.reason))
        .map(blank).filter(Boolean),
      remarks: blank(row.remarks) || '—',
      uom,
      date: row.entryDate ? dayjs(row.entryDate).format('YYYY-MM-DD') : '',
    };

    savedShiftKind.set(line, shiftKind);
    const bucket = groups.get(departmentName);
    if (bucket) bucket.push(line);
    else groups.set(departmentName, [line]);
  }

  /* --- fixed department sequence, then shift (Day → Night), then
   *    machine number ascending inside each shift ------------------ */
  const departmentNames = [...groups.keys()].sort(
    (a, b) => departmentRank(a) - departmentRank(b) || compareMachineNo(a, b),
  );

  let sr = 0;
  const sections: ReportSection[] = departmentNames.map((name) => {
    const lines = [...(groups.get(name) ?? [])].sort(
      (a, b) =>
        (a.shiftKind === b.shiftKind ? 0 : a.shiftKind === 'DAY' ? -1 : 1) ||
        compareMachineNo(a.machine, b.machine) ||
        compareMachineNo(a.date, b.date) ||
        compareMachineNo(a.shift, b.shift),
    );

    const isPacking = isPackingDepartment(name);
    if (isPacking && lines.length > 0) {
      // One packing target per shift of EACH day, so a date range adds up.
      const shifts = new Map<string, ReportLine[]>();
      for (const l of lines) {
        const key = `${l.date}|${savedShiftKind.get(l)}`;
        shifts.set(key, [...(shifts.get(key) ?? []), l]);
      }
      for (const groupLines of shifts.values()) {
        const hasHours = groupLines.some((l) => l.targetHours > 0 || l.ot > 0);
        const hasBulkTarget = groupLines.some((l) => l.standardTarget >= 50000 || l.target >= 50000);
        if (hasHours || hasBulkTarget) {
          const maxShiftHours = Math.max(
            ...groupLines.map((l) => (l.targetHours > 0 ? l.targetHours : (l.ot > 0 ? 8 + l.ot : 8))),
            8,
          );
          const shiftPackingTarget = Math.round(PACKING_HOURLY_TARGET_PCS * maxShiftHours);
          const totalActual = groupLines.reduce((sum, l) => sum + l.actual, 0);
          groupLines.forEach((l) => {
            const share = totalActual > 0 ? l.actual / totalActual : 1 / groupLines.length;
            if (l.configuredTarget === undefined) l.configuredTarget = l.target;
            l.target = Math.round(shiftPackingTarget * share);
            l.standardTarget = shiftPackingTarget;
            l.targetPerHour = PACKING_HOURLY_TARGET_PCS;
            l.targetHours = maxShiftHours;
            l.achievement = l.target > 0 ? round2((l.actual / l.target) * 100) : null;
          });
        }
      }
    }

    const shiftGroups: ReportShiftGroup[] = [];
    for (const kind of ['DAY', 'NIGHT'] as ShiftKind[]) {
      const groupLines = lines.filter((l) => l.shiftKind === kind);
      if (groupLines.length === 0) continue;
      const acc = { totals: emptyTotals(1), machines: new Set<string>() };
      for (const line of groupLines) {
        line.sr = ++sr;
        addLine(acc, line);
      }
      shiftGroups.push({
        kind,
        label: kind === 'DAY' ? 'Day Shift' : 'Night Shift',
        lines: groupLines,
        totals: finishTotals(acc.totals, groupLines),
      });
    }

    const acc = { totals: emptyTotals(1), machines: new Set<string>() };
    for (const line of lines) addLine(acc, line);
    return { name, lines, shiftGroups, totals: finishTotals(acc.totals, lines) };
  });

  /* --- grand totals ----------------------------------------------- */
  const grandAcc = { totals: emptyTotals(sections.length), machines: new Set<string>() };
  for (const section of sections) {
    for (const line of section.lines) addLine(grandAcc, line);
  }
  const grand = finishTotals(grandAcc.totals, sections.flatMap((s) => s.lines));

  /* --- header ------------------------------------------------------ */
  const dates = [...new Set(sections.flatMap((s) => s.lines.map((l) => l.date)).filter(Boolean))].sort(compareMachineNo);
  const shifts = [...new Set(sections.flatMap((s) => s.lines.filter((l) => l.shift !== '—').map(shiftText)))].sort(
    compareMachineNo,
  );
  const showDate = dates.length > 1;

  return {
    title: 'Daily Production Report',
    divisionName: resolveDivisionName(rows, opts.divisionName),
    divisionLabel: `Division: ${resolveDivisionName(rows, opts.divisionName)}`,
    dateLabel: resolveDateLabel(opts, dates),
    shiftLabel: opts.shiftName ? `Shift: ${shifts.join(', ') || opts.shiftName}` : shifts.length === 1 ? `Shift: ${shifts[0]}` : null,
    metaLine: `${grand.entries} entr${grand.entries === 1 ? 'y' : 'ies'} · ${sections.length} department${sections.length === 1 ? '' : 's'}`,
    generatedLabel: `Generated: ${opts.generatedAt ?? dayjs().format('DD MMM YYYY, HH:mm')}`,
    showDate,
    columns: buildColumns(showDate),
    sections,
    grand,
  };
}

function resolveDivisionName(rows: readonly ReportRowSource[], filterName?: string | null): string {
  const filtered = blank(filterName);
  if (filtered) return filtered;
  const names = new Set(rows.map((r) => blank(r.division?.name) || blank(r.division?.divisionCode)).filter(Boolean));
  if (names.size === 1) return [...names][0];
  return 'All Divisions';
}

function resolveDateLabel(opts: ReportOptions, dates: string[]): string {
  const from = blank(opts.dateFrom);
  const to = blank(opts.dateTo);
  if (from && to) return from === to ? `Date: ${from}` : `Date: ${from} to ${to}`;
  if (from) return `Date: ${from} onwards`;
  if (to) return `Date: up to ${to}`;
  if (dates.length === 1) return `Date: ${dates[0]}`;
  return 'Date: All dates';
}

/* ------------------------------------------------------------------ *
 * Summary labels + blocks (identical wording on print / PDF / Excel)
 * ------------------------------------------------------------------ */
export function shiftTotalLabel(kind: ShiftKind, department: string, shiftName?: string): string {
  const shiftPart = shiftName ? ` (${shiftName})` : '';
  return `${kind === 'DAY' ? 'DAY' : 'NIGHT'} SHIFT TOTAL${shiftPart} — ${department}`;
}

export function departmentTotalLabel(department: string): string {
  return `DEPARTMENT GRAND TOTAL — ${department}`;
}

export function grandTotalLabel(sectionCount: number): string {
  return `GRAND TOTAL — ${sectionCount} department${sectionCount === 1 ? '' : 's'}`;
}

/**
 * Ordered blocks of a department: Day rows + `Day Shift Total`, Night rows +
 * `Night Shift Total`, then the `Department Grand Total`. A shift without
 * entries is omitted (no empty subtotal row).
 */
export function sectionBlocks(section: ReportSection): ReportBlock[] {
  return [
    ...section.shiftGroups.map((group) => {
      const shiftNames = [...new Set(group.lines.map((l) => l.shift).filter((s) => s && s !== '-'))];
      const shiftName = shiftNames.length > 0 ? shiftNames.join(', ') : '';
      return {
        kind: 'shift' as const,
        label: shiftTotalLabel(group.kind, section.name, shiftName),
        lines: group.lines,
        totals: group.totals,
      };
    }),
    {
      kind: 'department' as const,
      label: departmentTotalLabel(section.name),
      lines: [],
      totals: section.totals,
    },
  ];
}

/* ------------------------------------------------------------------ *
 * Cell renderers (Print + PDF share these; CSV has its own numeric ones)
 *
 * A column is either single-line (`reportCellText`) or FUSED/stacked, in
 * which case `reportCellText` returns line 1 and `reportCellSubText` returns
 * line 2 (see STACKED_CELLS). All three surfaces read the same two functions,
 * so the printed page, the PDF and the spreadsheet cannot drift apart.
 * ------------------------------------------------------------------ */
export function reportCellText(line: ReportLine, key: ReportColumnKey, mode: ReportGlyphMode = 'display'): string {
  switch (key) {
    case 'sr': return String(line.sr);
    case 'machine': return line.machine;
    case 'operator': return line.operator;
    case 'item': return line.item;
    /* Line 1 of TARGET — the Dynamic Operational Target (prominent in bold red). */
    case 'target': return targetBottomText(lineProRata(line), line.uom);
    case 'actual': return formatNumber(line.actual, 2);
    /* Line 1 of WEIGHT (KG) — the small, muted per-unit figure. */
    case 'weight': return line.perUnitWeight;
    case 'ot': return line.ot > 0 ? `${formatNumber(line.ot, 2)}h` : '—';
    case 'achievement': {
      if (line.achievement == null) return '—';
      const base = `${line.achievement.toFixed(1)}%`;
      if (mode === 'pdf') return base;
      const tone = achievementTone(line.achievement);
      return tone ? `${base} ${TONE_GLYPH[tone]}` : base;
    }
    /* NEVER the static status word — always the live runtime summary. */
    case 'status': return line.runtime;
    case 'shift': return line.shift;
    /* Line 1 of REJECTION / SCRAP — the flat Rejection KG count. */
    case 'rejectionScrap': return formatNumber(line.rejectionKg ?? 0, 2);
    case 'remarks': return line.remarks || '—';
    case 'date': return line.date || '—';
    default: return '';
  }
}

/** Line 2 of the fused cells: the Item/WIP code, the shift timing, the hourly
 *  baseline runtime context for target, the bold Actual KG under the per-unit
 *  weight, and the Rejection % under the Rejection KG. Empty for every
 *  single-line column. */
export function reportCellSubText(line: ReportLine, key: ReportColumnKey): string {
  if (key === 'item') return line.itemCode;
  if (key === 'shift') return line.shiftTime;
  /* Line 2 of TARGET — the hourly baseline plus the runtime it was scaled over. */
  if (key === 'target') return targetTopText(lineProRata(line));
  if (key === 'weight') return line.actualKg == null ? '—' : formatNumber(line.actualKg, 2);
  if (key === 'rejectionScrap') return rejectionPctLabel(line.rejectionPct);
  if (key === 'remarks') return '';
  return '';
}

/** Fused-cell print/PDF-HTML: line 1 then line 2, each `display:block` so
 *  they are real lines. Class pairs come from the single STACKED_CELLS
 *  registry, which is why every fused column keeps the same rhythm. */
export function reportTwoLineHtml(line: ReportLine, key: StackedCellKey): string {
  const classes = STACKED_CELLS[key];
  const main = reportCellText(line, key);
  const subText = reportCellSubText(line, key);
  const second = subText ? `<span class="${classes.sub}">${escapeHtml(subText)}</span>` : '';
  return `<span class="${classes.main}">${escapeHtml(main)}</span>${second}`;
}

/** Display value for line 1 of a shift / department / grand total cell. */
export function reportTotalText(
  totals: ReportTotals,
  key: ReportColumnKey,
  mode: ReportGlyphMode = 'display',
): string {
  switch (key) {
    case 'target': return formatNumber(totals.target, 2);
    case 'actual': return formatNumber(totals.actual, 2);
    // Shorter than `Man-Hrs`: the OT column is 4% wide, and this wraps onto two whole lines.
    case 'ot': return totals.ot > 0 ? `${formatNumber(totals.ot, 2)} Man-h` : '—';
    case 'achievement': {
      if (totals.achievement == null) return '—';
      const base = `${totals.achievement.toFixed(1)}%`;
      if (mode === 'pdf') return base;
      const tone = achievementTone(totals.achievement);
      return tone ? `${base} ${TONE_GLYPH[tone]}` : base;
    }
    /* Line 1 of the fused totals — a per-unit weight is never summable, so
     * WEIGHT (KG) shows `—` above Σ Actual KG, while REJECTION / SCRAP leads
     * with Σ Rejection KG above the pooled Rejection %. */
    case 'weight': return '—';
    case 'rejectionScrap': return formatNumber(totals.rejectionKg, 2);
    case 'remarks': return '';
    case 'item': return '';
    case 'status': return '';
    case 'shift': return '';
    case 'date': return '';
    case 'sr': return '';
    case 'machine': return '';
    case 'operator': return '';
    default: return '';
  }
}

/** Line 2 of the fused total cells (Σ Actual KG / pooled Rejection %). */
export function reportTotalSubText(totals: ReportTotals, key: ReportColumnKey): string {
  if (key === 'weight') return formatNumber(totals.actualKg, 2);
  if (key === 'rejectionScrap') return rejectionPctLabel(totals.rejectionPct);
  if (key === 'remarks') return '';
  return '';
}

/* ------------------------------------------------------------------ *
 * PDF (jsPDF + autoTable) row builders — shared with EntryList.exportPdf
 * and exercised by the node smoke test, so the Print/PDF/Excel layout
 * cannot drift apart.
 * ------------------------------------------------------------------ */

export type PdfRowKind = 'shift' | 'department' | 'grand';

/** PDF colours for the two-line cells — mirrors the print CSS. */
export const PDF_MAIN_TEXT: [number, number, number] = [15, 23, 42];     /* #0f172a */
export const PDF_SUB_TEXT: [number, number, number] = [148, 163, 184];   /* #94a3b8 */
export const PDF_MUTED_TEXT: [number, number, number] = [100, 116, 139]; /* #64748b */

/** Per-line colour, weight AND spacing for every fused column — the PDF
 *  twin of the print CSS classes in STACKED_CELLS. WEIGHT (KG) is the one
 *  column that leads muted/light (the small per-unit figure) and trails
 *  bold + dark (Actual KG, the value people actually read); the other three
 *  lead dark and trail light gray.
 *
 *  `subGap` is a nudge in points applied to line 2's baseline. autoTable v5
 *  exposes no per-cell line spacing (its line height comes straight from
 *  `doc.getLineHeightFactor()`), so tightening the gap between the two
 *  stacked REJECTION / SCRAP figures has to happen on this side.
 *
 *  `mainSize` shrinks the WHOLE cell (line 1 is drawn by autoTable, line 2 by
 *  `drawSubLine` at the cell's own size) — TARGET needs it because its top
 *  line is a full sentence, `1,620 /h (For 7 hrs Run)`, and the column is
 *  only 11% wide. 6.5pt is the PDF twin of the print CSS's 8.5px, and the
 *  value underneath turns BOLD for contrast, exactly like the print cell.
 *  It is applied only when the cell actually HAS a second line, so total
 *  rows (a bare Σ Target) stay at the table's normal 9pt. */
const STACKED_PDF: Record<StackedCellKey, {
  mainColor: [number, number, number];
  mainBold: boolean;
  subColor: [number, number, number];
  subBold: boolean;
  subGap: number;
  mainSize?: number;
}> = {
  item: { mainColor: [29, 78, 216], mainBold: true, subColor: [217, 119, 6], subBold: false, subGap: 0 },
  shift: { mainColor: PDF_MAIN_TEXT, mainBold: false, subColor: PDF_SUB_TEXT, subBold: false, subGap: 0 },
  target: { mainColor: [185, 28, 28], mainBold: true, subColor: PDF_MUTED_TEXT, subBold: false, subGap: 0, mainSize: 7.5 },
  weight: { mainColor: PDF_MUTED_TEXT, mainBold: false, subColor: PDF_MAIN_TEXT, subBold: true, subGap: 0 },
  rejectionScrap: { mainColor: PDF_MAIN_TEXT, mainBold: false, subColor: PDF_SUB_TEXT, subBold: false, subGap: -1.5 },
};

/** AutoTable object for a fused cell: line 1 is drawn by autoTable itself
 *  (styled by `styles`) and line 2 is left for EntryList's `didDrawCell`
 *  (`drawSubLine`) to paint, which is the only way jsPDF can give one cell
 *  two different colours, weights and spacing. `subBold` switches line 2 to
 *  the bold font — WEIGHT (KG) needs it for Actual KG — and `subGap` pulls
 *  line 2 up (REJECTION / SCRAP runs the tightest rhythm in the table).
 *  `mainSize` resizes BOTH lines of a data row only: a total row's TARGET is
 *  a single bare Σ figure and must stay at the table's normal size. */
function pdfStackedCell(
  key: StackedCellKey,
  main: string,
  sub: string,
  align: ReportColumn['align'],
  baseStyles: Record<string, unknown> = {},
): any {
  const style = STACKED_PDF[key];
  const hasSub = Boolean(sub);
  return {
    content: hasSub ? `${main}\n\u00A0` : main,
    sub,
    subColor: style.subColor,
    subBold: style.subBold,
    subGap: style.subGap,
    styles: {
      ...baseStyles,
      halign: align,
      textColor: style.mainColor,
      ...(style.mainBold ? { fontStyle: 'bold' as const } : {}),
      ...(style.mainSize != null && hasSub ? { fontSize: style.mainSize } : {}),
    },
  };
}

/** One PDF data row: plain strings, except the achievement cell which carries
 *  the ▲/▼ colour (the arrow itself is drawn in `didDrawCell` as a vector
 *  triangle — jsPDF cannot embed those glyphs in its WinAnsi fonts) and the
 *  FIVE fused cells (Item / Shift / TARGET / WEIGHT / REJECTION-SCRAP)
 *  which are two lines each: autoTable draws line 1 and leaves a
 *  non-breaking space on line 2, keeping the row tall enough for `sub` to be
 *  painted over it. */
export function pdfLineRow(columns: ReportColumn[], line: ReportLine): any[] {
  const tone = achievementTone(line.achievement);
  return columns.map((c) => {
    if (isStackedColumn(c.key)) {
      return pdfStackedCell(c.key, reportCellText(line, c.key, 'pdf'), reportCellSubText(line, c.key), c.align);
    }
    const text = reportCellText(line, c.key, 'pdf');
    if (c.key !== 'achievement') return text;
    const styles: any = { halign: c.align };
    if (tone) {
      styles.fontStyle = 'bold';
      styles.textColor = TONE_COLOR[tone];
    }
    return { content: text, styles };
  });
}

/**
 * ONE PDF SUB-ROW for a nested item of a multi-item document.
 *
 * The Item cell is indented with NON-BREAKING spaces rather than ASCII ones:
 * autoTable collapses a leading plain space, which would silently drop the
 * only visual cue that this row belongs to the entry above it. TARGET stays
 * blank on every sub-row (the parent owns the document's pro-rated target) so
 * a reader — or a screen reader — can never sum the column twice, and
 * Achievement / runtime / date are left to the parent for the same reason.
 */
export function pdfSubRow(columns: ReportColumn[], sub: ReportNestedLine): any[] {
  return columns.map((c) => {
    switch (c.key) {
      case 'item':
        return pdfStackedCell('item', `\u00A0\u00A0${sub.item}`, sub.itemCode, c.align);
      case 'actual':
        return formatNumber(sub.actual, 2);
      case 'weight':
        return pdfStackedCell(
          'weight',
          sub.perUnitWeight,
          sub.actualKg == null ? '—' : formatNumber(sub.actualKg, 2),
          c.align,
        );
      case 'rejectionScrap':
        return pdfStackedCell(
          'rejectionScrap',
          formatNumber(sub.rejectionKg ?? 0, 2),
          rejectionPctLabel(sub.rejectionPct),
          c.align,
        );
      default:
        // Sr / Shift / Machine / OT / Operator / TARGET / Achievement /
        // Runtime / Date are document-level values owned by the parent row.
        return '';
    }
  });
}

/** One PDF summary row: label merged over the leading columns (Sr. # / Shift
 *  / Machine / OT / Operator), then Σ Target, Σ Actual, weighted Achievement
 *  %, WEIGHT (KG) (— / Σ Actual KG), Σ OT, and REJECTION / SCRAP (Σ KG /
 *  pooled %). Shift sub-totals use a lighter fill than the department /
 *  grand totals, and the fused columns keep BOTH of their lines here too. */
export function pdfSummaryRow(
  model: DailyProductionReport,
  totals: ReportTotals,
  label: string,
  kind: PdfRowKind,
): any[] {
  const span = reportLabelSpan(model.columns);
  const tone = achievementTone(totals.achievement);
  const totalStyle = {
    fontStyle: 'bold' as const,
    fillColor: (kind === 'shift' ? [232, 237, 243] : [226, 232, 240]) as number[],
    textColor: [15, 23, 42] as number[],
  };
  return [
    { content: label, colSpan: span, styles: { ...totalStyle, halign: 'left' as const } },
    ...model.columns.slice(span).map((c) => {
      const main = reportTotalText(totals, c.key, 'pdf');
      const sub = reportTotalSubText(totals, c.key);
      // A fused column whose TOTAL row carries only ONE line (TARGET's Σ of
      // the pro-rated targets) is a plain numeric total like Σ Actual: it must
      // not borrow line 1's muted colour or the shrunken cell size. Columns
      // with a real pair (WEIGHT, REJECTION) keep both of their lines.
      if (isStackedColumn(c.key) && main && sub) {
        return pdfStackedCell(c.key, main, sub, c.align, totalStyle);
      }
      const styles: any = { ...totalStyle, halign: c.align };
      if (c.key === 'achievement' && tone) styles.textColor = TONE_COLOR[tone];
      return { content: main, styles };
    }),
  ];
}

/* ------------------------------------------------------------------ *
 * Print / PDF HTML
 * ------------------------------------------------------------------ */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PRINT_CSS = `
  @page { size: A4 landscape; margin: 8mm; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
         font-size: 11px; color: #0f172a; margin: 0; padding: 12px; background: #fff; }
  .rp-header { border-bottom: 2px solid #0f172a; padding-bottom: 6px; margin-bottom: 10px;
               break-inside: avoid; page-break-inside: avoid; }
  .rp-title { font-size: 17px; font-weight: 700; letter-spacing: .02em; margin: 0; }
  .rp-division { font-size: 13px; font-weight: 700; color: #1d4ed8; margin: 3px 0 0; }
  /* Meta line: shift + counts on the LEFT, and the production date +
     generation stamp pinned to the FAR RIGHT (margin-left:auto always wins
     over the space-between gap, so the stamp hugs the right rule even when
     the left run is short). The date is deliberately NOT in the left run. */
  .rp-meta { font-size: 11px; color: #475569; margin-top: 4px; display: flex; gap: 16px;
             flex-wrap: wrap; justify-content: space-between; align-items: baseline; }
  .rp-meta-left { display: flex; gap: 16px; flex-wrap: wrap; }
  .rp-meta-stamp { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; margin-left: auto; text-align: right; }
  .rp-stamp-date { font-weight: 700; color: #0f172a; font-size: 11px; white-space: nowrap; }
  .rp-stamp-shift { font-weight: 700; color: #1e40af; font-size: 11px; white-space: nowrap; }
  .rp-stamp-gen { font-weight: 500; color: #64748b; font-size: 10px; white-space: nowrap; }
  .rp-meta span { white-space: nowrap; }
  .rp-dept { break-inside: avoid; page-break-inside: avoid; margin-bottom: 12px; }
  .rp-dept-head { display: flex; justify-content: space-between; gap: 12px;
                  background: #0f172a; color: #fff; font-size: 11px; font-weight: 700;
                  letter-spacing: .04em; padding: 4px 8px;
                  break-after: avoid; page-break-after: avoid; }
  table.rp-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 11px; }
  .rp-table th, .rp-table td { border: 1px solid #94a3b8; padding: 3px 4px; line-height: 1.2;
                               vertical-align: middle; overflow-wrap: anywhere; word-break: break-word;
                               white-space: normal; }
  .rp-table thead { display: table-header-group; }
  .rp-table tfoot { display: table-footer-group; }
  .rp-table tr { break-inside: avoid; page-break-inside: avoid; }
  /* Header: 10px + normal word breaking - a narrow label wraps BETWEEN words
     ("Per Unit" / "Weight") and never through the middle of one. */
  .rp-table th { background: #e2e8f0; color: #1e293b; font-weight: 700; font-size: 10px;
                 word-break: normal; overflow-wrap: break-word; line-height: 1.2; }
  .rp-table tbody tr:nth-child(even) td { background: #f8fafc; }
  .rp-subtotal td { background: #e8edf3 !important; font-weight: 700; color: #1e293b; }
  .rp-total td { background: #e2e8f0 !important; font-weight: 700; }
  .a-left { text-align: left; } .a-center { text-align: center; } .a-right { text-align: right; }
  .muted { color: #64748b; } .strong { font-weight: 700; }
  /* WEIGHT (KG) is a narrow two-figure column — it sheds the horizontal dead
     space the wider columns need, so its digits sit tight against the rule.
     (2 classes beat the .rp-table td rule above.) */
  .rp-table .c-tight { padding-left: 1px; padding-right: 1px; }
  /* ---- FUSED (stacked) CELLS: line 1 on top, line 2 underneath -------
     Item / Shift lead with the informative line and trail with the muted
     one. WEIGHT (KG) is inverted on purpose — the small per-unit figure sits
     on top and the Actual KG is the bold, prominent line underneath, which
     is the number the reader is actually looking for. */
  .rp-item-name { display: block; font-weight: 700; color: #1d4ed8; }
  .rp-item-code { display: block; font-weight: 500; color: #d97706; }
  .rp-shift-name { display: block; font-weight: 400; color: #0f172a; }
  .rp-shift-time { display: block; font-weight: 400; color: #94a3b8; }
  .rp-wt-top { display: block; font-weight: 400; color: #64748b; }
  .rp-wt-bottom { display: block; font-weight: 700; color: #0f172a; }
  .rp-tg-top { display: block; font-weight: 700; color: #b91c1c; }
  .rp-tg-bottom { display: block; font-weight: 400; color: #64748b; }
  .rp-rj-top { display: block; font-weight: 400; color: #0f172a; }
  .rp-rj-bottom { display: block; font-weight: 400; color: #64748b; }
  /* ---- 2-LINE MAXIMUM -------------------------------------------------
     Each of those ten lines is ONE physical line: nowrap + ellipsis, so
     "General Shift" / "6:00 AM - 2:00 PM", the product name and the fused
     WEIGHT / REJECTION values can never push a row onto a 3rd or 4th line.
     Shift sits at 10px / 9px to fit its 9%; the two fused columns sit at
     11px / 10px so the bold line always outweighs the muted one. */
  .rp-item-name, .rp-item-code, .rp-shift-name, .rp-shift-time,
  .rp-tg-top, .rp-tg-bottom,
  .rp-wt-top, .rp-wt-bottom, .rp-rj-top, .rp-rj-bottom {
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rp-item-name { font-size: 11px; line-height: 1.2; }
  .rp-item-code { font-size: 10px; line-height: 1.2; }
  .rp-shift-name { font-size: 10px; line-height: 1.2; }
  .rp-shift-time { font-size: 9px; line-height: 1.2; }
  /* TARGET is inverted: Line 1 is the bold red Dynamic Operational Target (11px);
     Line 2 is the hourly rate + runtime context underneath (8.5px). */
  .rp-tg-top { font-size: 11px; line-height: 1.2; }
  .rp-tg-bottom { font-size: 8.5px; line-height: 1.2; }
  .rp-wt-top { font-size: 10px; line-height: 1.2; }
  .rp-wt-bottom { font-size: 11px; line-height: 1.2; }
  /* REJECTION / SCRAP runs the tightest rhythm of the fused cells: its
     two values are short numerals (no descenders), so the leading drops from
     1.2 to 1.1 and the top line pulls 2px up onto the bottom one — roughly a
     fifth less dead space between the KG figure and its percentage. */
  .rp-rj-top { font-size: 11px; line-height: 1.1; margin-bottom: -2px; }
  .rp-rj-bottom { font-size: 10px; line-height: 1.1; }
  /* Long free text (operator, breakdown reason) may use AT MOST 2 lines. */
  .rp-clamp2 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .tone-up { color: #15803d !important; font-weight: 700; }
  .tone-down { color: #b91c1c !important; font-weight: 700; }
  /* ---- EXEC KPI CARDS — the standalone LAST page of the report ---------
     The page break lives on .rp-exec, so the KPI cards always start a fresh
     sheet right after the final department's grand total row. The grid is
     responsive: minmax(300px, 1fr) gives 3 cards per A4 landscape row and 2
     on a narrower sheet, never more. (Keep this comment free of the printed
     heading text — the styles ship with EVERY report, including empty ones.) */
  .rp-exec { break-before: page; page-break-before: always; padding-top: 2px; }
  .rp-exec-title { text-align: center; font-weight: 700; font-size: 18px;
                   letter-spacing: .06em; color: #0f172a; margin: 0 0 14px;
                   break-after: avoid; page-break-after: avoid; }
  /* align-items:start keeps a short department card from stretching to match
     a tall one — a card whose nested item list is long stays its own height
     instead of padding out the cards in its row. */
  .rp-kpi-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
                 gap: 12px; align-items: start; }
  .rp-kpi-card { border: 1px solid #cbd5e1; background: #f8fafc; padding: 10px 12px;
                 break-inside: avoid; page-break-inside: avoid; }
  .rp-kpi-name { font-weight: 700; font-size: 12px; letter-spacing: .05em; color: #0f172a;
                 padding-bottom: 5px; margin-bottom: 6px; border-bottom: 1px solid #cbd5e1; }
  .rp-kpi-row { display: flex; justify-content: space-between; gap: 10px;
                font-size: 11.5px; line-height: 1.55; font-variant-numeric: tabular-nums; }
  .rp-kpi-row span { color: #64748b; }
  .rp-kpi-row b { font-weight: 700; color: #0f172a; }
  /* Row 4 — the highlighted achievement line (green ▲ / red ▼). */
  .rp-kpi-ach { margin-top: 6px; padding-top: 5px; border-top: 1px dashed #cbd5e1;
                font-size: 12.5px; }
  /* ---- nested item footer (KEEP THIS COMMENT FREE OF ANY PRINTED STRING
     — the stylesheet ships with EVERY report, empty ones included).
     Line 1 is a three-column grid: the pooled code on the left, the piece
     count and the weight right-aligned so they stay in register down the
     card. Line 2 carries the full product name in a smaller, muted layer
     and — only when that part actually rejected something — its light
     Pcs / KG sub-metric. */
  .rp-iw-head, .rp-iw-main { display: grid; grid-template-columns: 1fr 78px 84px;
                             gap: 6px; font-variant-numeric: tabular-nums; }
  .rp-iw-head { font-size: 8px; font-weight: 700; color: #64748b; letter-spacing: .03em;
                margin-top: 8px; padding: 6px 0 4px;
                border-top: 1px solid #cbd5e1; border-bottom: 1px solid #cbd5e1; }
  .rp-iw-head span + span, .rp-iw-main span + span { text-align: right; }
  .rp-iw-main { font-size: 11px; line-height: 1.35; }
  /* min-width:0 lets a long code ellipsize instead of widening its column
     and shoving the two numerals off the right edge. */
  .rp-iw-code { min-width: 0; color: #334155; font-weight: 600;
                white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rp-iw-pcs { font-weight: 700; color: #0f172a; }
  .rp-iw-kg { color: #0f172a; }
  .rp-iw-row { padding-bottom: 4px; margin-bottom: 4px;
               border-bottom: 1px dotted #e2e8f0; }
  .rp-iw-row:last-child { padding-bottom: 0; margin-bottom: 0; border-bottom: 0; }
  .rp-iw-sub { display: flex; justify-content: space-between; gap: 8px; margin-top: 1px; }
  .rp-iw-name { font-size: 9.5px; line-height: 1.3; color: #64748b; overflow-wrap: anywhere; }
  .rp-iw-scrap { flex: 0 0 auto; font-size: 9.5px; line-height: 1.3; color: #94a3b8;
                 white-space: nowrap; }
  /* ---- multi-item SUB-ROWS (KEEP THIS COMMENT FREE OF ANY PRINTED STRING
     — the stylesheet ships with EVERY report, empty ones included).
     Each nested OUTPUT line is BAKED INTO THE PRINTED HTML directly under its
     parent entry, so a paper copy shows every produced part and not just the
     one the parent row can name. They carry only the item-specific columns —
     the document-level columns stay blank because the row above owns them,
     which is what keeps Σ Target counted exactly once. The hairline rules are
     deliberately the SAME #e2e8f0 baseline used by the KPI item footer, so a
     reader sees one visual language for "this belongs to the row above". */
  .rp-sub > td { background: #f8fafc; font-size: 10.5px;
                 padding-top: 3px; padding-bottom: 3px;
                 border-top: 1px solid #e2e8f0;
                 border-bottom: 1px solid #e2e8f0; }
  .rp-sub .rp-item-name { font-weight: 600; color: #334155; }
  .rp-sub .rp-item-code { font-size: 9.5px; color: #64748b; }
  /* The indent that visually subordinates the row to its parent entry. */
  .rp-sub-ind { padding-left: 14px !important; }
  .rp-sub .rp-wt-top, .rp-sub .rp-rj-top { font-size: 10px; color: #64748b; }
  .rp-sub .rp-wt-bottom, .rp-sub .rp-rj-bottom { font-size: 10.5px; color: #0f172a; }
  @media print {
    body { margin: 0; padding: 0; }
    .rp-dept { break-inside: avoid; page-break-inside: avoid; }
    .rp-table thead { display: table-header-group; }
    /* Nested sub-rows are ALWAYS present in the printed DOM — the report
       builder emits them, so there is no collapsed state to un-hide. These
       rules exist only to make that guarantee explicit and to stop a page
       break from ever separating a sub-row from its parent entry. */
    .rp-sub { display: table-row !important; visibility: visible !important;
              height: auto !important;
              break-inside: avoid; page-break-inside: avoid; }
    .rp-sub > td { border-top: 1px solid #e2e8f0 !important;
                   border-bottom: 1px solid #e2e8f0 !important; }
  }
`;

function tableHtml(model: DailyProductionReport, withHead: boolean, bodyHtml: string): string {
  const colgroup = `<colgroup>${model.columns.map((c) => `<col style="width:${c.width}%">`).join('')}</colgroup>`;
  const head = withHead
    ? `<thead><tr>${model.columns
        .map((c) => {
          const tight = tightColumnClass(c.key);
          return `<th class="a-${c.align}${tight ? ` ${tight}` : ''}" style="width:${c.width}%"><span class="rp-clamp2">${escapeHtml(c.label)}</span></th>`;
        })
        .join('')}</tr></thead>`
    : '';
  return `<table class="rp-table">${colgroup}${head}<tbody>${bodyHtml}</tbody></table>`;
}

function lineRowHtml(model: DailyProductionReport, line: ReportLine): string {
  const tone = achievementTone(line.achievement);
  const parent = `<tr>${model.columns
    .map((c) => {
      const cls = [
        `a-${c.align}`,
        tightColumnClass(c.key),
        c.key === 'actual' || c.key === 'achievement' ? 'strong' : '',
        c.key === 'achievement' && tone ? `tone-${tone}` : '',
      ].filter(Boolean).join(' ');
      let text: string;
      if (isStackedColumn(c.key)) {
        // Item / Shift / TARGET / WEIGHT (KG) / REJECTION (SCRAP) — two real
        // lines, each nowrap + ellipsized by the CSS above.
        text = reportTwoLineHtml(line, c.key);
      } else {
        const value = escapeHtml(reportCellText(line, c.key));
        // Long free text (operator name, runtime/breakdown reason, remarks) is
        // hard-capped at 2 lines, so no data row can ever outgrow the rhythm
        // of the fused cells. Numeric cells stay plain — they never need a
        // 3rd line.
        text = c.key === 'operator' || c.key === 'status' || c.key === 'remarks' ? `<span class="rp-clamp2">${value}</span>` : value;
      }
      return `<td class="${cls}">${text}</td>`;
    })
    .join('')}</tr>`;
  if (!isMultiItemLine(line)) return parent;
  return parent + nestedLinesOf(line).map((sub) => nestedRowHtml(model, sub)).join('');
}

/**
 * ONE nested sub-row of a multi-item document, printed DIRECTLY beneath its
 * parent entry.
 *
 * The printed document is a standalone HTML string (`buildPrintHtml`) opened * in its own window — NOT the live antd grid — so these rows are simply
 * BAKED IN at build time. There is no expand/collapse state to override and no
 * operator to click a ➕: every produced part is on the paper the moment the
 * dialog opens.
 *
 * Only the item-specific columns carry values (Item, good pieces, WEIGHT (KG),
 * REJECTION / SCRAP). Shift / Machine / Operator / runtime / TARGET are
 * document-level figures already printed on the parent row immediately above,
 * so repeating them would both waste the row and risk a reader summing
 * Σ Target twice.
 */
function nestedRowHtml(model: DailyProductionReport, sub: ReportNestedLine): string {
  return `<tr class="rp-sub">${model.columns
    .map((c) => {
      const cls = [
        `a-${c.align}`,
        tightColumnClass(c.key),
        c.key === 'actual' ? 'strong' : '',
        /* The indent that marks the row as a child of the one above. */
        c.key === 'item' ? 'rp-sub-ind' : '',
      ].filter(Boolean).join(' ');
      let text = '';
      switch (c.key) {
        case 'item':
          text =
            `<span class="rp-item-name">${escapeHtml(sub.item)}</span>` +
            (sub.itemCode ? `<span class="rp-item-code">${escapeHtml(sub.itemCode)}</span>` : '');
          break;
        case 'actual':
          text = escapeHtml(formatNumber(sub.actual, 2));
          break;
        case 'weight':
          text =
            `<span class="rp-wt-top">${escapeHtml(sub.perUnitWeight)}</span>` +
            `<span class="rp-wt-bottom">${sub.actualKg == null ? '—' : escapeHtml(formatNumber(sub.actualKg, 2))}</span>`;
          break;
        case 'rejectionScrap':
          text =
            `<span class="rp-rj-top">${escapeHtml(formatNumber(sub.rejectionKg ?? 0, 2))}</span>` +
            `<span class="rp-rj-bottom">${escapeHtml(rejectionPctLabel(sub.rejectionPct))}</span>`;
          break;
        default:
          text = '';
      }
      return `<td class="${cls}">${text}</td>`;
    })
    .join('')}</tr>`;
}

function totalRowHtml(
  model: DailyProductionReport,
  totals: ReportTotals,
  label: string,
  kind: 'shift' | 'department' | 'grand',
): string {
  const span = reportLabelSpan(model.columns);
  const tone = achievementTone(totals.achievement);
  let cells = `<td class="a-left" colspan="${span}">${escapeHtml(label)}</td>`;
  cells += model.columns
    .slice(span)
    .map((c) => {
      const extraCls = [
        tightColumnClass(c.key),
        c.key === 'achievement' && tone ? `tone-${tone}` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const cellCls = `a-${c.align}${extraCls ? ` ${extraCls}` : ''}`;
      // The fused columns keep BOTH lines in their total row too, so Σ Actual
      // KG still sits under the `—` of WEIGHT (KG) and the pooled Rejection %
      // under Σ Rejection KG. Item / Shift have no total value at all, so
      // they stay a plain empty cell rather than emitting stray spans.
      // TARGET's total is ONE bare figure (Σ of the pro-rated targets), so it
      // must NOT borrow line 1's muted 8.5px class — it falls through to the
      // ordinary cell and reads exactly like Σ Actual.
      if (isStackedColumn(c.key)) {
        const classes = STACKED_CELLS[c.key];
        const main = reportTotalText(totals, c.key);
        const sub = reportTotalSubText(totals, c.key);
        if (main && sub) {
          return `<td class="${cellCls}"><span class="${classes.main}">${escapeHtml(main)}</span><span class="${classes.sub}">${escapeHtml(sub)}</span></td>`;
        }
        if (!main && !sub) return `<td class="${cellCls}"></td>`;
        return `<td class="${cellCls}">${escapeHtml(main)}</td>`;
      }
      return `<td class="${cellCls}">${escapeHtml(reportTotalText(totals, c.key))}</td>`;
    })
    .join('');
  const rowClass = kind === 'shift' ? 'rp-subtotal' : 'rp-total';
  return `<tr class="${rowClass}">${cells}</tr>`;
}

/* ------------------------------------------------------------------ *
 * EXECUTIVE DEPARTMENT SUMMARY — the standalone LAST page of the report.
 * The data below is shared by the print cards (executiveSummaryHtml) and
 * the jsPDF card grid in EntryList.exportPdf, so both surfaces always show
 * the very same totals as the table above them.
 * ------------------------------------------------------------------ */

/** Heading of that last page — an `<h2>` in print, a centred PDF title. */
export const EXECUTIVE_TITLE = 'EXECUTIVE DEPARTMENT SUMMARY';

/** One boxed KPI card: a department's grand totals, formatted exactly like
 *  the report's own total rows, plus the Phase 7 achievement tone. */
export interface ExecutiveKpi {
  /** Uppercased department name — the card's header row. */
  name: string;
  /** `4,000` — the value the Target total cell prints. */
  target: string;
  /** `4,400` — the value the Actual total cell prints. */
  actual: string;
  /** `110.0% ▲` — the print form (glyph included). */
  achievement: string;
  /** `110.0%` — the PDF form: jsPDF embeds WinAnsi fonts, so ▲ / ▼ cannot be
   *  embedded and are drawn as vector triangles beside this value instead. */
  achievementText: string;
  /** Green ▲ / red ▼ by the >= 70% rule (null when there is no target). */
  tone: AchievementTone | null;
  /** The weighted achievement itself, for callers that need the number. */
  achievementValue: number | null;
  /** Formatted Part Rejection piece count (`4 Pcs`). */
  partRejectPcs: string;
  /** Formatted Part Rejection weight (`0.25 KG`). */
  partRejectKg: string;
  /** Combined Part Rejection label (`4 Pcs (0.25 KG)`). */
  partRejectText: string;
  /** Process Cutting Scrap (`6.25 KG` or `0 KG`). */
  processScrapKg: string;
  /** True when process cutting scrap was recorded for this department. */
  hasProcessScrap: boolean;
  /** `1.75 KG` — the department's cumulative part scrap, in KG. Comes straight
   *  from the Σ Rejection KG the REJECTION / SCRAP total cell prints, so the
   *  card and the table can never show two different figures. */
  rejectionKg: string;
  /** `0.1135%` — this department's OWN pooled rejection rate
   *  (Σ Rejection KG / (Σ Actual KG + Σ Rejection KG)) at FOUR decimal
   *  places: see `rejectionPct4Label`. Two digits round a low-weight wire's
   *  scrap to a flat `0.00%`, which reads as "nothing was rejected". */
  rejectionPct: string;
  /** The department's OWN item rows, pooled by item code — this is what
   *  renders as the card's nested footer (there is no standalone card). */
  items: ItemTotal[];
}

/** One KPI card per department, in report order (one per section). */
export function executiveKpis(model: DailyProductionReport): ExecutiveKpi[] {
  return model.sections.map((section) => {
    const totals = section.totals;
    const achievementValue = totals.achievement;
    const partRejectPcs = formatNumber(Math.round(totals.rejection), 0);
    const partRejectKg = formatNumber(totals.rejectionKg, 2);
    const processScrapKg = formatNumber(totals.processScrapKg ?? 0, 2);
    const hasProcessScrap = (totals.processScrapKg ?? 0) > 0;
    const partRejectText = `${partRejectPcs} Pcs (${partRejectKg} KG)`;

    return {
      name: section.name.toUpperCase(),
      target: reportTotalText(totals, 'target'),
      actual: reportTotalText(totals, 'actual'),
      achievement: reportTotalText(totals, 'achievement'),
      achievementText: reportTotalText(totals, 'achievement', 'pdf'),
      tone: achievementTone(achievementValue),
      achievementValue,
      partRejectPcs,
      partRejectKg: `${partRejectKg} KG`,
      partRejectText,
      processScrapKg: `${processScrapKg} KG`,
      hasProcessScrap,
      // The rows under Achievement % — the KG reuses the table's own
      // cell renderer so card and table agree; the percentage is deliberately
      // re-formatted at four decimals for the card only.
      rejectionKg: `${partRejectKg} KG`,
      rejectionPct: rejectionPct4Label(totals.rejectionKg, totals.actualKg),
      // The nested item footer — pooled from THIS section's lines only.
      items: sectionItemTotals(section),
    } as ExecutiveKpi;
  });
}

/* ------------------------------------------------------------------ *
 * NESTED ITEM TOTALS — each department's OWN item footer.
 *
 * There is no standalone item card: every department's parts are pooled
 * INSIDE that department's card, as a footer block under the KPI rows, so
 * the Executive Summary reads as a vertical hierarchy —
 *
 *   STRAIGHTENER
 *     Target / Actual / Achievement % / Total Rejection / Scrap Percentage
 *     ────────────────────────────────────────────────────────────────────
 *     ITEM         PRODUCTION (Pcs)  WEIGHT (KG)
 *     WIP-ST-01    1,000             50
 *       Straightener Wire 4mm        Scrap 4 Pcs / 0.2 KG
 *
 * Grouping is by SECTION, not by code prefix: a line only ever reaches a
 * section's card if it was recorded against that department, which is exactly
 * what makes `WIP-ST*` land in STRAIGHTENER, `WIP-SW*` in SWAGING and
 * `WIP-SP*` in SPOKE. Sniffing the prefix would break the moment a part whose
 * code follows some other scheme were booked into one of those departments.
 *
 * Inside a card the rows are sorted by Σ Actual KG descending (the heaviest
 * contributors lead), ties broken alphabetically so the order is stable
 * between exports.
 * ------------------------------------------------------------------ */

/** One pooled row of a department card's nested item footer. */
export interface ItemTotal {
  /** The aggregation key — the Item / WIP code (`WIP-ST-01`), falling back
   *  to the product name for rows that carry no code. */
  code: string;
  /** `Straightener Wire 4mm` — the full, human-readable product name printed
   *  under the code in a smaller, muted layer. */
  name: string;
  /** `1,000` — Σ completed PIECES for this item inside THIS department. */
  actualPcs: string;
  /** `50` — Σ completed weight in KG over those same entries. */
  actualKg: string;
  /** `4` — Σ rejected pieces (the first half of the scrap sub-metric). */
  scrapPcs: string;
  /** `0.2` — Σ rejected weight in KG (the second half). */
  scrapKg: string;
  /** True when EITHER scrap figure is non-zero — gates the `Scrap (Pcs / KG)`
   *  sub-metric, so a clean item stays a tidy two-line row. */
  hasScrap: boolean;
  /** Unrounded Σ Actual KG — the sort key. */
  actualKgValue: number;
}

/**
 * Pool ONE department's lines by item code — see the block comment above for
 * why this is scoped to a section instead of the whole report.
 */
export function sectionItemTotals(section: ReportSection): ItemTotal[] {
  const byCode = new Map<
    string,
    { name: string; actualPcs: number; actualKg: number; scrapPcs: number; scrapKg: number }
  >();
  const add = (
    code: string,
    name: string,
    actualPcs: number,
    actualKg: number,
    scrapPcs: number,
    scrapKg: number,
  ): void => {
    if (!code) return;
    const agg = byCode.get(code) ?? { name, actualPcs: 0, actualKg: 0, scrapPcs: 0, scrapKg: 0 };
    agg.actualPcs += actualPcs;
    agg.actualKg += actualKg;
    agg.scrapPcs += scrapPcs;
    agg.scrapKg += scrapKg;
    if (!agg.name) agg.name = name;
    byCode.set(code, agg);
  };

  for (const line of section.lines) {
    /* A multi-item document's `item` names only child #1 while `line.actual`
     * is the WHOLE document's output — pooling it would pin every nested
     * part's pieces onto one code and leave the remaining parts off the KPI
     * card entirely. Pool the children instead, so the footer lists every part
     * the department actually produced. */
    if (isMultiItemLine(line)) {
      const subs = nestedLinesOf(line);
      subs.forEach((sub) => {
        add(sub.itemCode || sub.item, sub.productName || sub.item, sub.actual, sub.actualKg ?? 0, sub.rejection, sub.rejectionKg ?? 0);
      });
      /* …but the document's own scrap may NOT be allocated to those child lines
       * (an older entry can hold 12.87 KG while every child reports 0).
       * Attribute the UNALLOCATED REMAINDER to the first part so the card's
       * Σ Scrap still equals Σ entry scrap. In the common case the remainder
       * is 0 and nothing is added, so nothing is ever double counted. */
      const lead = subs[0];
      const childScrap = subs.reduce((sum, sub) => sum + sub.rejection, 0);
      const childScrapKg = subs.reduce((sum, sub) => sum + (sub.rejectionKg ?? 0), 0);
      const residual = round4(Math.max(0, (line.rejection ?? 0) - childScrap));
      const residualKg = round4(Math.max(0, (line.rejectionKg ?? 0) - childScrapKg));
      if (lead && (residual > 0 || residualKg > 0)) {
        add(lead.itemCode || lead.item, lead.productName || lead.item, 0, 0, residual, residualKg);
      }
      continue;
    }
    add(line.itemCode || line.item, line.item, line.actual ?? 0, line.actualKg ?? 0, line.rejection, line.rejectionKg ?? 0);
  }
  return [...byCode.entries()]
    .map(([code, agg]) => ({
      code,
      name: agg.name,
      actualPcs: formatNumber(agg.actualPcs, 2),
      actualKg: formatNumber(agg.actualKg, 2),
      scrapPcs: formatNumber(Math.round(agg.scrapPcs), 0),
      scrapKg: formatNumber(agg.scrapKg, 2),
      hasScrap: agg.scrapPcs !== 0 || agg.scrapKg !== 0,
      actualKgValue: agg.actualKg,
    }))
    .sort((a, b) => b.actualKgValue - a.actualKgValue || a.code.localeCompare(b.code));
}

/**
 * The nested footer of ONE card: a compact column header over that
 * department's pooled item rows. Returns `''` when the department produced
 * nothing, so a card never prints an empty rule.
 */
function itemFooterHtml(items: ItemTotal[]): string {
  if (items.length === 0) return '';
  const rows = items
    .map((it) => {
      const scrap = it.hasScrap
        ? `<span class="rp-iw-scrap">Scrap ${escapeHtml(it.scrapPcs)} Pcs / ${escapeHtml(it.scrapKg)} KG</span>`
        : '';
      return `        <div class="rp-iw-row">
          <div class="rp-iw-main">
            <span class="rp-iw-code">${escapeHtml(it.code)}</span>
            <span class="rp-iw-pcs">${escapeHtml(it.actualPcs)}</span>
            <span class="rp-iw-kg">${escapeHtml(it.actualKg)}</span>
          </div>
          <div class="rp-iw-sub"><span class="rp-iw-name">${escapeHtml(it.name)}</span>${scrap}</div>
        </div>`;
    })
    .join('\n');
  return `
        <div class="rp-iw-head"><span>ITEM</span><span>PRODUCTION (Pcs)</span><span>WEIGHT (KG)</span></div>
${rows}`;
}

/** The last-page block: centred heading over a grid of department cards.
 *  Each card carries its own KPI rows AND, beneath them, that department's
 *  pooled item rows — there is no separate card any more, so the summary is a
 *  vertical stack of `department → its items`. Empty when the report has no
 *  department, so nothing is ever printed for an empty export. */
export function executiveSummaryHtml(model: DailyProductionReport): string {
  const cards = executiveKpis(model);
  if (cards.length === 0) return '';
  const grid = cards
    .map((card) => {
      const toneClass = card.tone ? ` class="tone-${card.tone}"` : '';
      const footer = itemFooterHtml(card.items);
      return `      <div class="rp-kpi-card">
        <div class="rp-kpi-name">${escapeHtml(card.name)}</div>
        <div class="rp-kpi-row"><span>Target:</span><b>${escapeHtml(card.target)}</b></div>
        <div class="rp-kpi-row"><span>Actual:</span><b>${escapeHtml(card.actual)}</b></div>
        <div class="rp-kpi-row rp-kpi-ach"><span>Achievement %:</span><b${toneClass}>${escapeHtml(card.achievement)}</b></div>
        <div class="rp-kpi-row"><span>Part Rejection:</span><b>${escapeHtml(card.partRejectText)}</b></div>
        <div class="rp-kpi-row"><span>Process Scrap:</span><b>${escapeHtml(card.processScrapKg)}</b></div>
        <div class="rp-kpi-row"><span>Scrap Percentage:</span><b>${escapeHtml(card.rejectionPct)}</b></div>${footer}
      </div>`;
    })
    .join('\n');
  return `  <section class="rp-exec">
    <h2 class="rp-exec-title">${EXECUTIVE_TITLE}</h2>
    <div class="rp-kpi-grid">
${grid}
    </div>
  </section>`;
}

/** Full print document — opened in a new window and printed on load. */
export function buildPrintHtml(model: DailyProductionReport): string {
  const sections = model.sections
    .map((sec) => {
      const body = sectionBlocks(sec)
        .map((block) =>
          block.lines.map((line) => lineRowHtml(model, line)).join('') +
          totalRowHtml(model, block.totals, block.label, block.kind),
        )
        .join('');
      return `  <section class="rp-dept">
    <div class="rp-dept-head">
      <span>DEPARTMENT — ${escapeHtml(sec.name)}</span>
      <span>${sec.totals.machines} machine${sec.totals.machines === 1 ? '' : 's'} · ${sec.totals.entries} entr${sec.totals.entries === 1 ? 'y' : 'ies'}</span>
    </div>
    ${tableHtml(model, true, body)}
  </section>`;
    })
    .join('\n');

  const grand = model.sections.length
    ? `  <section class="rp-dept">
    ${tableHtml(model, false, totalRowHtml(model, model.grand, grandTotalLabel(model.sections.length), 'grand'))}
  </section>`
    : '';

  // The KPI summary ALWAYS comes last — after the grand total row — and its
  // own page break (.rp-exec) puts it on a fresh, standalone final page.
  const execBody = executiveSummaryHtml(model);
  const exec = execBody ? `\n${execBody}` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(model.title)} — ${escapeHtml(model.divisionName)}</title>
<style>${PRINT_CSS}</style>
</head>
<body>
  <header class="rp-header">
    <div class="rp-title">${escapeHtml(model.title)}</div>
    <div class="rp-division">${escapeHtml(model.divisionLabel)}</div>
    <div class="rp-meta">
      <div class="rp-meta-left">
        <span>${escapeHtml(model.metaLine)}</span>
      </div>
      <div class="rp-meta-stamp">
        <span class="rp-stamp-date">${escapeHtml(model.dateLabel)}</span>
        ${model.shiftLabel ? `<span class="rp-stamp-shift">${escapeHtml(model.shiftLabel)}</span>` : ''}
        <span class="rp-stamp-gen">${escapeHtml(model.generatedLabel)}</span>
      </div>
    </div>
  </header>
${sections}
${grand}${exec}
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
}

/* ------------------------------------------------------------------ *
 * Excel (UTF-8 CSV) — mirrors the print layout column-for-column
 * ------------------------------------------------------------------ */
const csvQuote = (value: unknown): string => {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** Numeric cell left UNQUOTED so Excel keeps it a number (SUM/AVERAGE work). */
const csvNum = (value: number | null | undefined): string =>
  value == null ? '' : String(round4(value));

/** Numeric half of a FUSED cell. It rides inside a quoted (multi-line) cell,
 *  so it cannot stay a bare Excel number — the raw `round4` form is used
 *  instead of `formatNumber` to keep thousands separators out of the value
 *  (Excel can still re-parse it as a number). */
const csvStackNum = (value: number | null | undefined): string =>
  value == null ? '—' : String(round4(value));

/** Two stacked values in ONE CSV cell, mirroring the printed cell exactly. */
const csvStacked = (top: string, bottom: string): string => csvQuote(`${top}\n${bottom}`);

function csvLineCell(line: ReportLine, key: ReportColumnKey): string {
  switch (key) {
    case 'sr': return String(line.sr);
    case 'machine': return csvQuote(line.machine);
    case 'operator': return csvQuote(line.operator);
    case 'item': return csvQuote(line.itemCode ? `${line.item}\n${line.itemCode}` : line.item);
    case 'target':
      // Deliberately NOT `csvStacked` — the pro-rated value stays a bare
      // Excel number so SUM / AVERAGE still work. The per-hour baseline and
      // the runtime context live on the print and PDF cells instead.
      return csvNum(line.target);
    case 'actual': return csvNum(line.actual);
    case 'ot': return csvNum(line.ot);
    /* WEIGHT (KG) — per-unit weight on line 1, Actual KG on line 2. */
    case 'weight': return csvStacked(line.perUnitWeight, csvStackNum(line.actualKg));
    case 'achievement': {
      if (line.achievement == null) return '';
      const tone = achievementTone(line.achievement);
      // Arrow synced with print/PDF — Excel shows it as a text cell.
      return `${round2(line.achievement)}${tone ? ` ${TONE_GLYPH[tone]}` : ''}`;
    }
    /* Live runtime summary — never the static status word. */
    case 'status': return csvQuote(line.runtime);
    case 'shift': return csvQuote(`${line.shift}\n${line.shiftTime}`);
    /* REJECTION / SCRAP — flat Rejection KG on line 1, Rejection % on line 2. */
    case 'rejectionScrap': return csvStacked(csvStackNum(line.rejectionKg), rejectionPctLabel(line.rejectionPct));
    case 'remarks': return csvQuote(line.remarks || '');
    case 'date': return csvQuote(line.date);
    default: return '';
  }
}

/**
 * ONE Excel row for a nested item of a multi-item document.
 *
 * Excel gets NORMALIZED (1NF) output, not the hierarchical shape the paper
 * surfaces use: an entry with 3 parts becomes 3 independent, consecutive,
 * fully-populated rows so management can sort and filter by any single part
 * without a merged cell getting in the way.
 *
 *  · Machine / Operator / Shift / OT / runtime / Date / Remarks are DUPLICATED verbatim
 *    across every row of the block — they describe the document, not a part.
 *  · Item / good pieces / WEIGHT (KG) / REJECTION (SCRAP) are SWAPPED for
 *    this row's own child record.
 *  · TARGET and Achievement are document-level: they are emitted on the FIRST
 *    row only. Carrying them on all N rows would multiply Σ Target by N the
 *    moment the column is summed, which is precisely the reconciliation the
 *    printed report depends on.
 *  · SCRAP leads with the ENTRY figure on row 1, less what the other rows
 *    show as their own: older entries record scrap at entry level only, and
 *    taking it from the children would silently drop real rejected stock.
 */
function csvSubLineRow(
  model: DailyProductionReport,
  line: ReportLine,
  sub: ReportNestedLine,
  isBlockLead: boolean,
): string {
  const others = nestedLinesOf(line).reduce((sum, other) => sum + (other === sub ? 0 : other.rejectionKg ?? 0), 0);
  const leadKg = others > 0 ? round4(Math.max(0, (line.rejectionKg ?? 0) - others)) : line.rejectionKg;
  const leadPct = others > 0 ? rejectionPercent(leadKg, sub.actualKg) : line.rejectionPct;
  return [
    ...model.columns.map((c) => {
      switch (c.key) {
        /* ---- duplicated: identical across the whole document ---- */
        case 'sr': return String(line.sr);
        case 'machine': return csvQuote(line.machine);
        case 'operator': return csvQuote(line.operator);
        case 'ot': return csvNum(line.ot);
        case 'status': return csvQuote(line.runtime);
        case 'shift': return csvQuote(`${line.shift}\n${line.shiftTime}`);
        case 'remarks': return csvQuote(line.remarks || '');
        case 'date': return csvQuote(line.date);
        /* ---- swapped: this row's own part record ---- */
        case 'item': return csvQuote(sub.itemCode ? `${sub.item}\n${sub.itemCode}` : sub.item);
        case 'actual': return csvNum(sub.actual);
        case 'weight': return csvStacked(sub.perUnitWeight, csvStackNum(sub.actualKg));
        case 'rejectionScrap':
          return isBlockLead
            ? csvStacked(csvStackNum(leadKg), rejectionPctLabel(leadPct))
            : csvStacked(csvStackNum(sub.rejectionKg), rejectionPctLabel(sub.rejectionPct));
        /* ---- document-level: first row of the block only ---- */
        case 'target': return isBlockLead ? csvNum(line.target) : '';
        case 'achievement': return isBlockLead ? csvLineCell(line, 'achievement') : '';
        default: return '';
      }
    }),
    csvQuote(sub.uom),
  ].join(',');
}

function csvTotalCell(totals: ReportTotals, key: ReportColumnKey): string {
  switch (key) {
    case 'target': return csvNum(totals.target);
    case 'actual': return csvNum(totals.actual);
    // The lines hold machine hours, so the total names its own unit.
    case 'ot': return totals.ot > 0 ? csvQuote(manHours(totals.ot)) : csvNum(0);
    case 'achievement': {
      if (totals.achievement == null) return '';
      const tone = achievementTone(totals.achievement);
      return `${round2(totals.achievement)}${tone ? ` ${TONE_GLYPH[tone]}` : ''}`;
    }
    /* A per-unit weight is never summable → `—` above Σ Actual KG. */
    case 'weight': return csvStacked('—', csvStackNum(totals.actualKg));
    case 'rejectionScrap': return csvStacked(csvStackNum(totals.rejectionKg), rejectionPctLabel(totals.rejectionPct));
    case 'remarks': return '';
    default: return '';
  }
}

/** Structured CSV: report header block, department sections, shift grouping
 *  with Day/Night sub-totals, machine order, department grand total and a
 *  report grand total. Opens straight in Excel. */
export function buildDailyProductionCsv(model: DailyProductionReport): string {
  const out: string[] = [];
  const span = reportLabelSpan(model.columns);

  out.push(model.title);
  out.push(model.divisionLabel);
  out.push(model.dateLabel);
  if (model.shiftLabel) out.push(model.shiftLabel);
  out.push(`${model.metaLine} · ${model.generatedLabel}`);
  out.push('');
  out.push([...model.columns.map((c) => csvQuote(c.label)), 'UOM'].join(','));
  out.push('');

  const totalRow = (label: string, totals: ReportTotals): string =>
    [
      ...model.columns.map((c, i) =>
        i < span ? (i === 0 ? csvQuote(label) : '') : csvTotalCell(totals, c.key),
      ),
      '',
    ].join(',');

  for (const section of model.sections) {
    out.push(csvQuote(`DEPARTMENT — ${section.name}`));
    for (const block of sectionBlocks(section)) {
      for (const line of block.lines) {
        /* MULTI-ITEM documents are FLATTENED: the parent row is replaced by
         * N consecutive, independent rows — one per produced part — rather
         * than emitted alongside them. Emitting both would double count, since
         * a document's pieces are exactly the sum of its children (verified
         * 8/8 on live data), and the parent's item code is child #1's. */
        if (isMultiItemLine(line)) {
          nestedLinesOf(line).forEach((sub, i) => {
            out.push(csvSubLineRow(model, line, sub, i === 0));
          });
          continue;
        }
        out.push([...model.columns.map((c) => csvLineCell(line, c.key)), csvQuote(line.uom)].join(','));
      }
      out.push(totalRow(block.label, block.totals));
    }
    out.push('');
  }

  out.push(totalRow(grandTotalLabel(model.sections.length), model.grand));
  out.push('');

  // BOM so Excel reads UTF-8 (and the em-dash) correctly.
  return `\uFEFF${out.join('\r\n')}`;
}

/* ------------------------------------------------------------------ *
 * WhatsApp Formatted Report — Executive Summary & Machine Breakdown
 * ------------------------------------------------------------------ */

export type WhatsAppReportMode = 'full' | 'executive' | 'machine';

export interface WhatsAppReportOptions {
  mode?: WhatsAppReportMode;
  includeItems?: boolean;
  includeRuntime?: boolean;
}

const PIECES_PER_CARTON = 1440;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const isPieces = (uom: string): boolean => /^(PCS|PC|PIECES)$/i.test(uom);
const quantityText = (value: number, uom: string): string => `${formatNumber(value, isPieces(uom) ? 0 : 2)} ${uom}`.trim();

/** `57 / 125 CTN · 82,080 / 180,000 PCS (45.6%) ▼`, one line per unit: units are never added together. */
function outputLines(lines: ReportLine[]): string[] {
  const byUom = new Map<string, ReportLine[]>();
  for (const line of lines) {
    const uom = (line.uom || 'PCS').toUpperCase();
    byUom.set(uom, [...(byUom.get(uom) ?? []), line]);
  }
  return [...byUom].map(([uom, group]) => {
    const actual = group.reduce((sum, l) => sum + l.actual, 0);
    const target = group.reduce((sum, l) => sum + l.target, 0);
    const cartons = group.every((l) => l.cartons != null) ? group.reduce((sum, l) => sum + (l.cartons ?? 0), 0) : null;
    const amount = (done: number, plan: number, unit: string) =>
      (plan > 0 ? `${quantityText(done, unit).replace(` ${unit}`, '')} / ${quantityText(plan, unit)}` : quantityText(done, unit));
    const parts = [
      cartons != null ? amount(cartons, target / PIECES_PER_CARTON, 'CTN') : '',
      amount(actual, target, uom),
    ].filter(Boolean).join(' · ');
    if (!(target > 0)) return `*${parts}*`;
    const pct = round2((actual / target) * 100);
    return `*${parts} (${formatNumber(pct, 1)}%)* ${pct >= ACHIEVEMENT_THRESHOLD ? '▲' : '▼'}`;
  });
}

/** `Overtime: 20 Man-Hours · 5 Operators @ 4h`, then how long the machines ran extra when that is another figure. */
function overtimeLines(lines: ReportLine[]): string[] {
  const overtime = manpowerOvertime(lines.map((l) => l.source));
  const machineRun = machineRunText(overtime);
  return [
    overtime.manHours > 0 ? `Overtime: ${[manHours(overtime.manHours), crewText(overtime)].filter(Boolean).join(' · ')}` : '',
    machineRun ? `Machine extra run: ${machineRun}` : '',
  ];
}

/**
 * Weight, rejection, process scrap and overtime. Empty figures are left out.
 * `machine`: one machine of a department whose man-hours stand in its summary, so only its own extra run is told.
 */
function detailLines(lines: ReportLine[], machine = false): string[] {
  const sum = (pick: (l: ReportLine) => number | null | undefined) => lines.reduce((total, l) => total + (pick(l) ?? 0), 0);
  const kg = sum((l) => l.actualKg);
  const rejectionKg = sum((l) => l.rejectionKg);
  const scrapKg = sum((l) => l.processScrapKg);
  const uoms = new Set(lines.map((l) => (l.uom || 'PCS').toUpperCase()));
  const uom = uoms.size === 1 ? [...uoms][0] : '';
  const rejection = [
    uom && uom !== 'KG' && sum((l) => l.rejection) > 0 ? quantityText(sum((l) => l.rejection), uom) : '',
    rejectionKg > 0 ? `${formatNumber(rejectionKg, 2)} KG (${rejectionPctLabel(rejectionPercent(rejectionKg, kg))})` : '',
  ].filter(Boolean).join(' · ');
  return [
    kg > 0 && uom !== 'KG' ? `Weight: ${formatNumber(kg, 2)} KG` : '',
    rejection ? `Rejection: ${rejection}` : '',
    scrapKg > 0 ? `Process scrap: ${formatNumber(scrapKg, 2)} KG` : '',
    ...(!machine ? overtimeLines(lines)
      : lines[0].ot > 0 && !isHandPackingRow(lines[0].source) ? [`Machine extra run: ${formatNumber(lines[0].ot, 2)}h`] : []),
  ].filter(Boolean);
}

/** Cartons packed per item code. Empty for every department except Spoke Packing. */
function sectionItemCartons(section: ReportSection): Map<string, number> {
  const cartons = new Map<string, number>();
  for (const line of section.lines) {
    for (const part of isMultiItemLine(line) ? nestedLinesOf(line) : [line]) {
      const code = part.itemCode || part.item;
      if (part.cartons != null) cartons.set(code, (cartons.get(code) ?? 0) + part.cartons);
    }
  }
  return cartons;
}

/** One produced item: name, then its code and packing, then its quantities. */
function itemLines(
  item: { name: string; notes: string[]; cartons?: number | null; quantity: string; kg: string },
  index: number,
): string[] {
  return [
    `${index + 1}. *${item.name}*`,
    item.notes.length > 0 ? `    _${item.notes.join(' · ')}_` : '',
    `    ${[item.cartons != null ? quantityText(item.cartons, 'CTN') : '', item.quantity, item.kg].filter(Boolean).join(' · ')}`,
  ].filter(Boolean);
}

/**
 * Daily Production Report as a WhatsApp message, laid out for a phone screen.
 *
 * Every figure is stated once: the department summary appears only when it
 * covers more than one entry, and the grand total only when it covers more
 * than one department.
 */
export function buildDailyProductionWhatsApp(
  model: DailyProductionReport,
  options?: WhatsAppReportOptions,
): string {
  const mode = options?.mode || 'full';
  const includeItems = options?.includeItems !== false;
  const includeRuntime = options?.includeRuntime !== false;
  const allLines = model.sections.flatMap((s) => s.lines);
  const manyDates = new Set(allLines.map((l) => l.date)).size > 1;
  const single = allLines.length === 1;
  const blocks: string[][] = [];

  if (mode === 'executive' || (mode === 'full' && !single)) {
    blocks.push(['*EXECUTIVE DEPARTMENT SUMMARY*']);
    const kpis = executiveKpis(model);
    model.sections.forEach((section, s) => {
      const uoms = buildSectionItemUomMap(section, resolveSectionPrimaryUom(section));
      const cartons = sectionItemCartons(section);
      blocks.push([
        `*${section.name.toUpperCase()}*`,
        ...outputLines(section.lines),
        ...detailLines(section.lines),
      ]);
      if (!includeItems || kpis[s].items.length === 0) return;
      blocks.push(kpis[s].items.flatMap((item, i) => {
        const uom = uoms.get(item.code) || 'PCS';
        return [
          ...itemLines({
            name: item.name || item.code,
            notes: item.name && item.name !== item.code ? [item.code] : [],
            cartons: cartons.get(item.code),
            quantity: `${item.actualPcs} ${uom}`,
            kg: uom === 'KG' ? '' : `${item.actualKg} KG`,
          }, i),
          item.hasScrap ? `    Rejection: ${uom === 'KG' ? '' : `${item.scrapPcs} ${uom} · `}${item.scrapKg} KG` : '',
        ].filter(Boolean);
      }));
    });
  }

  if (mode === 'full' || mode === 'machine') {
    if (!single) blocks.push(['*MACHINE-WISE PRODUCTION BREAKDOWN*']);
    for (const section of model.sections) {
      if (!single) blocks.push([`*${section.name.toUpperCase()}*`, '────────────────────']);
      for (const line of section.lines) {
        const shift = shiftText(line);
        const itemName = isMultiItemLine(line) || line.item === '—' ? '' : line.item;
        blocks.push([
          single ? `*${section.name.toUpperCase()} · ${line.machine}*` : `*${line.machine}*`,
          // The header already names the shift when the whole report has one.
          [manyDates && line.date ? dayjs(line.date).format('DD MMM YYYY') : '',
            model.shiftLabel === `Shift: ${shift}` || shift === '—' ? '' : shift].filter(Boolean).join(' · '),
          line.operator && line.operator !== '—' ? `Operator: ${line.operator}` : '',
          itemName ? `Item: ${itemName}${line.itemCode ? ` _${line.itemCode}_` : ''}` : '',
          ...outputLines([line]),
          ...detailLines([line], !single && (mode === 'full' || section.lines.length > 1)),
          includeRuntime && line.runtime && line.runtime !== '—' ? `Runtime: ${line.runtime}` : '',
        ].filter(Boolean));

        if (isMultiItemLine(line) && includeItems) {
          const parts = nestedLinesOf(line);
          blocks.push([`*Items (${parts.length})*`, ...parts.flatMap((sub, i) => itemLines({
            name: sub.productName || sub.item,
            notes: [sub.itemCode, sub.packing ?? ''].filter(Boolean),
            cartons: sub.cartons,
            quantity: quantityText(sub.actual, (sub.uom || line.uom || 'PCS').toUpperCase()),
            kg: sub.actualKg != null && (sub.uom || line.uom || '').toUpperCase() !== 'KG' ? `${formatNumber(sub.actualKg, 2)} KG` : '',
          }, i))]);
        }
      }
      // In the full report the summary at the top already holds this total.
      if (mode === 'machine' && section.lines.length > 1) {
        blocks.push([`*${section.name.toUpperCase()} TOTAL*`, ...outputLines(section.lines), ...detailLines(section.lines)]);
      }
    }
  }

  if (model.sections.length > 1) {
    blocks.push([
      '━━━━━━━━━━━━━━━━━━━━',
      '*GRAND TOTAL SUMMARY*',
      `${plural(model.sections.length, 'department')} · ${plural(model.grand.machines, 'machine')}`,
      ...outputLines(allLines),
      ...detailLines(allLines),
    ]);
  }

  return renderWhatsAppTemplate('[PROD-FULL]', {
    company: getCompanyName(),
    division: model.divisionName.toUpperCase(),
    date: model.dateLabel,
    shift_suffix: model.shiftLabel ? `\n*Shift:* ${model.shiftLabel.replace(/^Shift:\s*/, '')}` : '',
    audited: [plural(model.grand.machines, 'machine'), plural(model.grand.entries, 'entry').replace('entrys', 'entries'),
      plural(model.sections.length, 'department')].join(' · '),
    report_body: blocks.map((b) => b.join('\n')).join('\n\n'),
    generated_label: model.generatedLabel,
  });
}


function formatDirectorSummaryDate(dateLabel: string): string {
  const clean = dateLabel.replace(/^Date:\s*/i, '').trim();
  if (!clean || clean.toLowerCase() === 'all dates') return 'All dates';
  const fmtOne = (raw: string) => {
    const parsed = dayjs(raw.trim(), 'YYYY-MM-DD', true);
    return parsed.isValid() ? parsed.format('DD-MMM-YYYY') : raw.trim();
  };
  if (clean.includes(' to ')) {
    const [from, to] = clean.split(' to ');
    return `${fmtOne(from)} to ${fmtOne(to)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return fmtOne(clean);
  }
  return clean.replace(/\d{4}-\d{2}-\d{2}/g, (iso) => fmtOne(iso));
}

function resolveSectionPrimaryUom(section: ReportSection): string {
  const counts = new Map<string, number>();
  for (const line of section.lines) {
    const u = (line.uom || '').trim().toUpperCase();
    if (u) counts.set(u, (counts.get(u) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return sorted[0]?.[0] || 'PCS';
}

function buildSectionItemUomMap(section: ReportSection, fallbackUom: string): Map<string, string> {
  const uomByCode = new Map<string, string>();
  for (const line of section.lines) {
    if (isMultiItemLine(line)) {
      for (const sub of nestedLinesOf(line)) {
        const code = sub.itemCode || sub.item;
        const u = (sub.uom || line.uom || fallbackUom).trim().toUpperCase();
        if (code && u && !uomByCode.has(code)) uomByCode.set(code, u);
      }
      continue;
    }
    const code = line.itemCode || line.item;
    const u = (line.uom || fallbackUom).trim().toUpperCase();
    if (code && u && !uomByCode.has(code)) uomByCode.set(code, u);
  }
  return uomByCode;
}

export const PROD_DIR_SUMMARY_STORAGE_KEY = WHATSAPP_SETTINGS_STORAGE_KEY;

export {
  DEFAULT_DAILY_PRODUCTION_REPORT_TEMPLATE,
  DEFAULT_DIRECTOR_SUMMARY_TEMPLATE,
  DEFAULT_DIRECTOR_SUMMARY_DEPT_TEMPLATE,
};

export interface DirectorSummaryTemplateOptions {
  mainTemplate?: string;
  deptTemplate?: string;
}

/**
 * Retrieves saved Director Executive Summary WhatsApp templates configured in
 * Settings -> WhatsApp Messages, falling back cleanly to defaults.
 */
export function getStoredDirectorSummaryTemplates(): {
  mainTemplate: string;
  deptTemplate: string;
} {
  return {
    mainTemplate: resolveWhatsAppTemplate(
      'dailyProductionDirectorSummary',
      DEFAULT_DIRECTOR_SUMMARY_TEMPLATE,
    ),
    deptTemplate: resolveWhatsAppTemplate(
      'dailyProductionDirectorDeptBlock',
      DEFAULT_DIRECTOR_SUMMARY_DEPT_TEMPLATE,
    ),
  };
}

function applyTemplateTokens(template: string, replacements: Record<string, string>): string {
  let result = template;
  for (const [token, value] of Object.entries(replacements)) {
    result = result.split(token).join(value);
  }
  return result;
}

/**
 * Process-sequence rank for the Director summary and department report:
 *   Control Cable — Flattening → Spiral → PVC → Packing → Cutting & Packing
 *   Spoke         — Straightener → Swagging → Spoke → Spoke Plating → Spoke Packing
 * Checked most-specific first so "Spoke Plating" / "Spoke Packing" do not
 * fall into "Spoke", and "Cutting & Packing" lands after plain Packing.
 * Unknown stages sort after the sequence (stable by original order).
 */
export function directorStageRank(name: string): number {
  const n = String(name ?? '').toLowerCase();
  if (n.includes('cutting')) return 5;
  if (n.includes('flatten') || n.includes('straighten')) return 0;
  if (n.includes('spiral') || n.includes('swag')) return 1;
  if (n.includes('pvc')) return 2;
  if (n.includes('plating')) return 3;
  if (n.includes('pack')) return 4;
  if (n.includes('spoke')) return 2;
  return 6;
}

/** Drops an Item / WIP code (e.g. `CCD-FGR-011`, `WIP-PVC-006`) from a label. */
function stripItemCode(label: string, code: string): string {
  let out = String(label ?? '').trim();
  const c = String(code ?? '').trim();
  if (c && out !== c) {
    out = out.split(`(${c})`).join('').trim();
    if (out.startsWith(c)) out = out.slice(c.length).replace(/^[\s\-–:|]+/, '').trim();
    if (out.endsWith(c)) out = out.slice(0, -c.length).replace(/[\s\-–:|]+$/, '').trim();
  }
  // A leading code-shaped token such as `FLAT-STRIP-002 - ` (only when a name follows).
  out = out.replace(/^[A-Z]{2,}(?:-[A-Z0-9.]+)+\s*[-–:|]\s*(?=\S)/, '').trim();
  return out;
}

/** Fixed two decimals with thousand separators: 2.37, 0.05, 1,234.00. */
function fixed2(value: number): string {
  return (Number.isFinite(value) ? value : 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export interface DirectorSummaryOptions {
  /** `executive` keeps the division and department totals and drops every item. */
  mode?: 'full' | 'executive';
  includeItems?: boolean;
  includeRejection?: boolean;
  includeHours?: boolean;
  /** Lists the output of each machine below the items. For one shift: over a longer period the list would be too long to read. */
  includeMachines?: boolean;
}

/** Every operator named on these texts, once. Consolidated entries join theirs with a comma, daily cutting entries with a slash. */
const operatorNames = (texts: Iterable<string | null | undefined>): string =>
  [...new Set([...texts].flatMap((text) => (text ?? '').split(/\s*[,/]\s*/)).filter((name) => name && name !== '—'))].join(', ') || '—';

/** Who made each item of a shift, by item code. A packing batch or a cut names its own operator, else the machine does. */
function itemOperators(lines: ReportLine[]): Map<string, string> {
  const found = new Map<string, string[]>();
  const add = (code: string, operator: string) => found.set(code, [...(found.get(code) ?? []), operator]);
  for (const line of lines) {
    for (const part of isMultiItemLine(line) ? nestedLinesOf(line) : [line]) {
      const code = part.itemCode || part.item;
      const own = (line.source.shiftLines ?? []).filter((l) => l.itemCode === code);
      if (own.length) own.forEach((l) => add(code, l.operator));
      else add(code, line.operator);
    }
  }
  return new Map([...found].map(([code, names]) => [code, operatorNames(names)]));
}

/** `  ▪ PKG-2026-0012 Spoke Set 250: *10 CTN · 14,400 PCS* · Operator: Ali`, one line per packing batch or cut. */
function shiftLineRows(lines: ReportLine[]): string[] {
  const rows = lines.flatMap((l) => l.source.shiftLines ?? []);
  return rows.length ? [
    lines.some((l) => l.cartons != null) ? '*Batch Breakdown:*' : '*Cut Breakdown:*',
    ...rows.map((r) => `  ▪ ${r.name}: *${r.quantity}* · Operator: ${operatorNames([r.operator])}`),
  ] : [];
}

/** `  ▪ SPK-01: *12,960 PCS* (▲ 95.0%) · Operator: Ali`, one line per machine and unit. Packing batches and cuts have their own lines. */
function machineLines(lines: ReportLine[]): string[] {
  const machines = new Map<string, { name: string; uom: string; actual: number; target: number; operators: string[] }>();
  for (const line of lines) {
    if (line.cartons != null || line.source.shiftLines?.length) continue;
    const key = `${line.machine}|${line.uom}`;
    const machine = machines.get(key) ?? { name: line.machine, uom: line.uom, actual: 0, target: 0, operators: [] };
    machine.operators.push(line.operator);
    machine.actual += line.actual;
    machine.target += line.configuredTarget ?? line.target ?? 0;
    machines.set(key, machine);
  }
  return [...machines.values()].sort((a, b) => compareMachineNo(a.name, b.name)).map(({ name, uom, actual, target, operators }) => {
    const reached = target > 0 ? (actual / target) * 100 : null;
    const share = reached === null ? '' : ` (${TONE_GLYPH[reached >= ACHIEVEMENT_THRESHOLD ? 'up' : 'down']} ${reached.toFixed(1)}%)`;
    return `  ▪ ${name}: *${quantityText(actual, uom)}*${share} · Operator: ${operatorNames(operators)}`;
  });
}

/** One shift is signed by its supervisor and by the user who sends the message, in place of "Generated By". */
function shiftFooter(template: string, supervisor: string): string {
  const lines = template.split('\n');
  const signature = [`*Supervisor:* ${supervisor}`, '*Created By:* {generated_by}'];
  const generated = lines.findIndex((l) => l.includes('{generated_by}'));
  const credit = lines.findIndex((l) => WHATSAPP_CREDIT_LINE_RE.test(l));
  if (generated >= 0) lines.splice(generated, 1, ...signature);
  else if (credit >= 0) lines.splice(credit, 0, ...signature);
  else lines.push('', ...signature);
  return lines.join('\n');
}

/** `Downtime: 1.5h (Wire jam)` and the overtime lines; hours that are zero are left out. */
function hoursLines(lines: ReportLine[]): string[] {
  const downtime = lines.reduce((sum, l) => sum + (l.downtime ?? 0), 0);
  const reasons = [...new Set(lines.filter((l) => (l.downtime ?? 0) > 0)
    .flatMap((l) => l.downtimeReasons ?? []))];
  const more = reasons.length > 2 ? ` +${reasons.length - 2} more` : '';
  return [
    downtime > 0 ? `Downtime: ${formatNumber(downtime, 2)}h${reasons.length > 0 ? ` (${reasons.slice(0, 2).join(', ')}${more})` : ''}` : '',
    ...overtimeLines(lines),
  ].filter(Boolean);
}

/**
 * Fits a department template to the chosen options. Saved templates carry no
 * place for hours, so these go above the item list, and an item list with no
 * items goes together with its heading.
 */
function directorDeptTemplate(template: string, hours: string[], hasItems: boolean): string {
  const lines = template.split('\n');
  const rows = lines.findIndex((l) => l.includes('{item_rows}'));
  if (rows < 0) return [...lines, ...hours].join('\n');
  const hasHeading = rows > 0 && /:[*_~\s]*$/.test(lines[rows - 1]) && !lines[rows - 1].includes('{');
  const start = hasHeading ? rows - 1 : rows;
  lines.splice(start, hasItems ? 0 : rows - start + 1, ...hours);
  return lines.join('\n');
}

/**
 * Builds the concise Executive Department Summary WhatsApp message for Directors
 * from the filtered DailyProductionReport model using Settings -> WhatsApp Messages templates.
 */
export function buildDirectorSummaryWhatsApp(
  model: DailyProductionReport,
  customTemplates?: DirectorSummaryTemplateOptions,
  options?: DirectorSummaryOptions,
): string {
  const includeItems = options?.mode !== 'executive' && options?.includeItems !== false;
  const includeRejection = options?.includeRejection !== false;
  const includeHours = options?.includeHours !== false;
  const stored = getStoredDirectorSummaryTemplates();
  const mainTemplate = customTemplates?.mainTemplate?.trim() || stored.mainTemplate;
  const deptTemplate = customTemplates?.deptTemplate?.trim() || stored.deptTemplate;

  const kpis = executiveKpis(model);
  const ordered = model.sections
    .map((section, idx) => ({ section, kpi: kpis[idx], idx }))
    .filter((s) => !!s.kpi)
    .sort((a, b) => directorStageRank(a.section.name) - directorStageRank(b.section.name) || a.idx - b.idx);

  const deptBlocks: string[] = [];
  ordered.forEach(({ section, kpi }, position) => {
    const deptUom = resolveSectionPrimaryUom(section);
    const itemUomMap = buildSectionItemUomMap(section, deptUom);
    const totals = section.totals;
    const isCount =
      deptUom === 'PCS' || deptUom === 'PC' || deptUom === 'PIECES' || deptUom === 'GRS' || deptUom === 'CTN';
    const isKg = deptUom === 'KG' || deptUom === 'KGS';

    /* Target = only what was configured / entered. The Packing bench-rate
     * override (22,500 /h × shift hours) is a report-side estimate, never a
     * configured target, so the Director message reads the pre-override value. */
    const target = section.lines.reduce((sum, l) => sum + (l.configuredTarget ?? l.target ?? 0), 0);
    const cartons = section.lines.every((l) => l.cartons != null)
      ? section.lines.reduce((sum, l) => sum + (l.cartons ?? 0), 0) : null;
    const itemCartons = sectionItemCartons(section);
    const achievement = target > 0 ? (totals.actual / target) * 100 : null;
    const achText =
      achievement != null
        ? `${achievement >= ACHIEVEMENT_THRESHOLD ? '▲' : '▼'} ${achievement.toFixed(1)}%`
        : '';

    /* Part Rejection: two decimals; a KG stage shows the KG figure once. */
    const rejQty = toNum(totals.rejection);
    const rejKg = toNum(totals.rejectionKg);
    const hasRejQty = Math.round(rejQty * 100) !== 0;
    const hasRejKg = Math.round(rejKg * 100) !== 0;
    // An empty figure drops its template line, see below.
    let partRejection = '';
    if (!includeRejection) {
      // Turned off for this message.
    } else if (isKg) {
      const kg = hasRejKg ? rejKg : rejQty;
      if (Math.round(kg * 100) !== 0) partRejection = `${fixed2(kg)} KG`;
    } else if (hasRejQty || hasRejKg) {
      const qtyText = isCount ? formatNumber(Math.round(rejQty), 0) : fixed2(rejQty);
      partRejection = hasRejQty
        ? `${qtyText} ${deptUom}${hasRejKg ? ` (${fixed2(rejKg)} KG)` : ''}`
        : `${fixed2(rejKg)} KG`;
    }

    const scrapKg = toNum(totals.processScrapKg);
    const processScrap = includeRejection && Math.round(scrapKg * 100) !== 0 ? `${fixed2(scrapKg)} KG` : '';

    const itemRowLines: string[] = [];
    const operators = options?.includeMachines ? itemOperators(section.lines) : null;
    for (const item of includeItems ? kpi.items : []) {
      const qty = Number(String(item.actualPcs).replace(/,/g, ''));
      if (!(Number.isFinite(qty) && qty !== 0)) continue;
      const itemUom = itemUomMap.get(item.code) || deptUom;
      const name = stripItemCode(item.name || '', item.code) || item.code;
      const packed = itemCartons.get(item.code);
      itemRowLines.push(`  ▪ ${name}: *${packed != null ? `${quantityText(packed, 'CTN')} · ` : ''}${item.actualPcs} ${itemUom}*${operators ? ` · Operator: ${operators.get(item.code) ?? '—'}` : ''}`);
    }
    const machines = includeItems && options?.includeMachines ? machineLines(section.lines) : [];
    if (machines.length > 0) itemRowLines.push('*Machine Breakdown:*', ...machines);
    if (includeItems && options?.includeMachines) itemRowLines.push(...shiftLineRows(section.lines));

    let tpl = directorDeptTemplate(deptTemplate, includeHours ? hoursLines(section.lines) : [], itemRowLines.length > 0);
    if (!achText) tpl = tpl.replace(/\s*\(\s*\{achievement\}\s*\)/g, '');
    /* A line made only of empty figures is dropped. One that also carries another
     * figure stays, with a dash in the empty place. */
    const empty = [partRejection ? '' : '{part_rejection}', processScrap ? '' : '{process_scrap}'];
    tpl = tpl.split('\n').filter((line) => {
      const figures = line.match(/\{\w+\}/g) ?? [];
      return figures.length === 0 || !figures.every((f) => empty.includes(f));
    }).join('\n');
    const block = applyTemplateTokens(tpl, {
      '{index}': String(position + 1),
      '{department}': kpi.name,
      '{target}': target > 0
        ? `${cartons != null ? `${quantityText(target / PIECES_PER_CARTON, 'CTN')} · ` : ''}${formatNumber(target, 2)} ${deptUom}` : '0',
      '{actual}': `${cartons != null ? `${quantityText(cartons, 'CTN')} · ` : ''}${kpi.actual} ${deptUom}`,
      '{achievement}': achText,
      '{part_rejection}': partRejection || '—',
      '{process_scrap}': processScrap || '—',
      '{item_rows}': itemRowLines.join('\n'),
    });

    deptBlocks.push(block);
  });

  /* One department is its own total. Several are the stages of one flow, so a
   * piece counts once at each stage it passed; the heading says so. */
  if (ordered.length > 1) {
    const all = ordered.flatMap(({ section }) => section.lines)
      .map((l) => ({ ...l, target: l.configuredTarget ?? l.target }));
    const rejectionKg = all.reduce((sum, l) => sum + (l.rejectionKg ?? 0), 0);
    const scrapKg = all.reduce((sum, l) => sum + l.processScrapKg, 0);
    deptBlocks.unshift([
      '*DIVISION TOTALS (ALL STAGES)*',
      ...outputLines(all),
      includeRejection && Math.round(rejectionKg * 100) !== 0 ? `Part Rejection: ${fixed2(rejectionKg)} KG` : '',
      includeRejection && Math.round(scrapKg * 100) !== 0 ? `Process Scrap: ${fixed2(scrapKg)} KG` : '',
      ...(includeHours ? hoursLines(all) : []),
    ].filter(Boolean).join('\n'));
  }

  /* Through the shared renderer so {generated_by} becomes the signed-in
   * user's name (and {operator_name} resolves) exactly like every other
   * WhatsApp message; it falls back to "—" when no user is signed in. */
  /* Header lines are plain text: drop the 📊 / 🏭 / 📅 lead emojis, also from
   * copies saved in Settings before the default template lost them. */
  const plainMainTemplate = mainTemplate.replace(/^[ \t]*(?:📊|🏭|📅)️?[ \t]*/gmu, '');
  const supervisor = operatorNames(model.sections.flatMap((s) => s.lines.map((l) => l.source.supervisorName)));
  return renderWhatsAppTemplate(options?.includeMachines ? shiftFooter(plainMainTemplate, supervisor) : plainMainTemplate, {
    company: getCompanyName(),
    division: model.divisionName,
    date: [formatDirectorSummaryDate(model.dateLabel), options?.includeMachines && model.shiftLabel].filter(Boolean).join('\n'),
    department_blocks: deptBlocks.join('\n\n'),
  });
}
