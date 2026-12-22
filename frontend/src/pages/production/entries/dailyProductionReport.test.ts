import {
  ACHIEVEMENT_THRESHOLD,
  DEPARTMENT_ORDER,
  EXECUTIVE_TITLE,
  NO_MASTER_RATE_TEXT,
  TONE_GLYPH,
  achievementTone,
  buildDailyProductionReport,
  buildDailyProductionCsv,
  buildDailyProductionWhatsApp,
  buildDirectorSummaryWhatsApp,
  DEFAULT_DIRECTOR_SUMMARY_TEMPLATE,
  DEFAULT_DIRECTOR_SUMMARY_DEPT_TEMPLATE,
  PROD_DIR_SUMMARY_STORAGE_KEY,
  buildPrintHtml,
  classifyShift,
  compareMachineNo,
  departmentRank,
  executiveKpis,
  executiveSummaryHtml,
  grandTotalLabel,
  masterRateOf,
  pdfLineRow,
  pdfSummaryRow,
  PDF_MAIN_TEXT,
  PDF_MUTED_TEXT,
  PDF_SUB_TEXT,
  proRataTarget,
  rejectionPct4Label,
  reportCellSubText,
  reportCellText,
  reportLabelSpan,
  reportTotalSubText,
  reportTwoLineHtml,
  reportTotalText,
  sectionBlocks,
  sectionItemTotals,
  STANDARD_SHIFT_HOURS,
  targetBottomText,
  targetTopText,
  tightColumnClass,
  TONE_COLOR,
} from './dailyProductionReport';
import type {
  DailyProductionReport,
  ItemTotal,
  ReportOptions,
  ReportRowSource,
} from './dailyProductionReport';

/* ------------------------------------------------------------------ *
 * Fixtures — deliberately shuffled so the builder has to group + sort.
 * ------------------------------------------------------------------ */
const NIGHT = { name: 'Shift C (Night)', shiftCode: 'SHIFT-C' };

const makeRow = (over: Partial<ReportRowSource> = {}): ReportRowSource => ({
  entryDate: '2026-10-02',
  division: { name: 'Rims Division', divisionCode: 'RIM' },
  department: { name: 'Spoke', departmentCode: 'SPK' },
  shift: { name: 'SHIFT-A', shiftCode: 'A' },
  machineNo: 'SPK-01',
  operatorName: 'OP-1',
  item: { name: 'Spoke 40T', itemCode: 'SP-40', weightPerPiece: 0.05 },
  uom: { code: 'PCS' },
  targetQuantity: 1000,
  actualQuantity: 1000,
  achievementPercentage: null, // derived from target/actual
  scrapQuantity: 0,
  ...over,
});

const opts = (over: Partial<ReportOptions> = {}): ReportOptions => ({
  divisionName: 'Rims Division',
  dateFrom: '2026-10-02',
  dateTo: '2026-10-02',
  generatedAt: '02 Oct 2026, 06:00',
  operatorName: (r) => r.operatorName || '—',
  status: () => 'COMPLETED',
  ...over,
});

const rows: ReportRowSource[] = [
  makeRow({ department: { name: 'Swagging', departmentCode: 'SW' }, machineNo: 'SW-01', targetQuantity: 3000, actualQuantity: 1500 }),
  makeRow({ machineNo: 'SPK-10', targetQuantity: 1000, actualQuantity: 1200, scrapQuantity: 10, downtimeHours: 2, downtimeReasonText: 'Coil change' }),
  makeRow({ machineNo: 'SPK-02', targetQuantity: 500, actualQuantity: 250 }),
  makeRow({ department: { name: 'Straightener', departmentCode: 'ST' }, machineNo: 'ST-01', targetQuantity: 4000, actualQuantity: 4400, scrapQuantity: 5 }),
  // Master-linked like every real entry: 2,000 over a standard 8h = 250 /h.
  makeRow({ machineNo: 'SPK-01', targetQuantity: 2000, actualQuantity: 2000, scrapQuantity: 20,
    targetPerHour: 250, targetStandardHours: 8, targetStandardQuantity: 2000 }),
  // Night shift rows for the same department (same machine as a day row).
  makeRow({ shift: NIGHT, machineNo: 'SPK-01', targetQuantity: 1000, actualQuantity: 900 }),
  makeRow({ shift: NIGHT, machineNo: 'SPK-03', targetQuantity: 1000, actualQuantity: 100 }),
  // Real department names of this system — must map onto the fixed sequence.
  makeRow({ department: { name: 'Spoke Plating', departmentCode: 'SPD-DEPT006' }, machineNo: 'PL-01' }),
  makeRow({ department: { name: 'Spoke Packing', departmentCode: 'SPD-DEPT008' }, machineNo: 'PK-01' }),
  // A department outside the fixed sequence + a long breakdown on a missed target.
  makeRow({ department: { name: 'Flattening', departmentCode: 'CCD-DEPT001' }, machineNo: 'FL-01', targetQuantity: 1000, actualQuantity: 500, downtimeHours: 8, downtimeReasonText: 'Wire jam' }),
];

const model = () => buildDailyProductionReport(rows, opts());

/* ------------------------------------------------------------------ *
 * 1. Column structure (Phase 6 order)
 * ------------------------------------------------------------------ */
describe('Daily Production Report — columns', () => {
  it('uses the specified order: Shift + Machine + OT lead, REJECTION / SCRAP last', () => {
    expect(model().columns.map((c) => c.label)).toEqual([
      'Sr. #', 'Machine', 'OT (H)', 'Operator', 'Item / Product',
      'Target', 'Actual', 'Achievement %', 'WEIGHT (KG)',
      'Breakdown Reason / Status', 'REJECTION / SCRAP', 'Remarks',
    ]);
  });

  it('keeps Machine 2nd, OT beside the machine params, and Achievement before the fused columns', () => {
    const keys = model().columns.map((c) => c.key);
    expect(keys[1]).toBe('machine');
    expect(keys[2]).toBe('ot'); // OT (H) audits the extra hours right after Machine
    expect(keys.indexOf('achievement')).toBeLessThan(keys.indexOf('weight'));
    expect(keys.indexOf('weight')).toBeLessThan(keys.indexOf('status'));
    expect(keys.indexOf('status')).toBeLessThan(keys.indexOf('rejectionScrap'));
    expect(keys.indexOf('rejectionScrap')).toBeLessThan(keys.indexOf('remarks'));
  });

  it('always totals 100% width and merges the first 4 columns for totals', () => {
    const m = model();
    expect(m.columns.reduce((s, c) => s + c.width, 0)).toBe(100);
    // Sr. # + Machine + OT + Operator
    expect(reportLabelSpan(m.columns)).toBe(4);
  });

  it('adds a Date column only when the export spans more than one day', () => {
    expect(model().showDate).toBe(false);
    const multi = buildDailyProductionReport(
      [rows[0], makeRow({ entryDate: '2026-10-03' })],
      opts({ dateFrom: null, dateTo: null }),
    );
    expect(multi.showDate).toBe(true);
    expect(multi.columns.map((c) => c.label)).toContain('Date');
    expect(multi.columns.reduce((s, c) => s + c.width, 0)).toBe(100);
    expect(reportLabelSpan(multi.columns)).toBe(4);
  });
});

/* ------------------------------------------------------------------ *
 * 1b. PHASE 7 — two-line Item / Shift cells + Rejection %
 * ------------------------------------------------------------------ */
describe('Daily Production Report — Phase 7 cell cleanup', () => {
  const line = (machine: string) =>
    model().sections.flatMap((s) => s.lines).find((l) => l.machine === machine)!;

  it('splits the Item cell into name (line 1) and code (line 2), never Name (CODE)', () => {
    const spokeLine = line('SPK-10');
    expect(spokeLine.item).toBe('Spoke 40T');
    expect(spokeLine.itemCode).toBe('SP-40');
    expect(reportCellText(spokeLine, 'item')).toBe('Spoke 40T');
    expect(reportCellSubText(spokeLine, 'item')).toBe('SP-40');
    expect(reportTwoLineHtml(spokeLine, 'item')).toBe(
      '<span class="rp-item-name">Spoke 40T</span><span class="rp-item-code">SP-40</span>',
    );
    expect(buildPrintHtml(model())).not.toContain('Spoke 40T (SP-40)');
  });

  it('shows the shift name on line 1 and the shift timing (or -) on line 2', () => {
    const sp = line('SPK-10');
    expect(sp.shift).toBe('SHIFT-A');
    expect(sp.shiftTime).toBe('-'); // the fixture rows carry no shift window
    expect(reportCellSubText(sp, 'shift')).toBe('-');
    expect(reportTwoLineHtml(sp, 'shift')).toBe(
      '<span class="rp-shift-name">SHIFT-A</span><span class="rp-shift-time">-</span>',
    );

    const timed = buildDailyProductionReport(
      [makeRow({ shift: { name: 'Day Shift', shiftCode: 'DAY', startTime: '06:00:00', endTime: '14:00:00' } })],
      opts(),
    ).sections[0].lines[0];
    expect(timed.shiftTime).toBe('6:00 AM - 2:00 PM');
    expect(reportTwoLineHtml(timed, 'shift')).toContain('>6:00 AM - 2:00 PM<');

    // Hand packing saved under the night code is day work.
    const night = { name: 'General Shift   (N+OT)', shiftCode: 'GENERAL  (Night)', startTime: '20:30:00', endTime: '08:30:00' };
    const [packed, machine] = ['HAND-PACK-PKG-01', 'SPK-10'].map((machineNo) => buildDailyProductionReport(
      [makeRow({ shift: night, machine: null, machineNo })], opts(),
    ).sections[0].lines[0]);
    expect([packed.shift, packed.shiftTime, packed.shiftKind]).toEqual(['General Shift', '8:30 AM - 5:30 PM', 'DAY']);
    expect([machine.shift, machine.shiftTime, machine.shiftKind]).toEqual(['Night Shift', '8:30 PM - 8:30 AM', 'NIGHT']);
  });

  it('fuses Rejection KG + Rejection % into ONE stacked column', () => {
    const spoke10 = line('SPK-10');
    // 0.5 KG rejected out of 60.5 KG produced (60 good + 0.5 scrap) → 0.83%
    expect(spoke10.rejectionPct).toBe(0.83);
    expect(reportCellText(spoke10, 'rejectionScrap')).toBe('0.5'); // line 1 — flat KG
    expect(reportCellSubText(spoke10, 'rejectionScrap')).toBe('0.83%'); // line 2 — the fixed %
    expect(reportTwoLineHtml(spoke10, 'rejectionScrap')).toBe(
      '<span class="rp-rj-top">0.5</span><span class="rp-rj-bottom">0.83%</span>',
    );
    // SPK-01: 1 KG out of 101 KG produced → 0.99%. The retired
    // `/ Actual KG` maths reported 1.00% here, which is the bug being fixed.
    expect(reportCellSubText(line('SPK-01'), 'rejectionScrap')).toBe('0.99%');
    expect(reportCellSubText(line('SPK-02'), 'rejectionScrap')).toBe('0.00%');
    // Totals pool both KG figures BEFORE dividing: 1.75 / (642.5 + 1.75).
    expect(reportTotalText(model().grand, 'rejectionScrap')).toBe('1.75');
    expect(reportTotalSubText(model().grand, 'rejectionScrap')).toBe('0.27%');
    // The two standalone columns are gone.
    expect(model().columns.some((c) => c.label === 'Rejection (KG)')).toBe(false);
    expect(model().columns.some((c) => c.label === 'Rejection %')).toBe(false);
    expect(model().columns.some((c) => c.label === 'REJECTION / SCRAP')).toBe(true);
  });

  it('reads a zero-good run as 100.00% and a zero TOTAL as 0.00%', () => {
    const zero = buildDailyProductionReport(
      [makeRow({ actualQuantity: 0, scrapQuantity: 20 })],
      opts(),
    );
    // 1 KG rejected out of 1 KG produced (nothing good) — all scrap → 100.00%
    expect(zero.sections[0].lines[0].rejectionPct).toBe(100);
    expect(reportCellSubText(zero.sections[0].lines[0], 'rejectionScrap')).toBe('100.00%');
    expect(reportTotalSubText(zero.grand, 'rejectionScrap')).toBe('100.00%');
    // …and when NEITHER operand exists the divide-by-zero guard still holds.
    const nothing = buildDailyProductionReport(
      [makeRow({ actualQuantity: 0, scrapQuantity: 0 })],
      opts(),
    );
    expect(nothing.grand.rejectionPct).toBe(0);
    expect(reportTotalSubText(nothing.grand, 'rejectionScrap')).toBe('0.00%');
  });
});

/* ------------------------------------------------------------------ *
 * 1c. COMPACT 2-LINE RHYTHM — width budget, bare per-unit weight
 * ------------------------------------------------------------------ */
describe('Daily Production Report — compact 2-line layout', () => {
  const width = (key: string) => model().columns.find((c) => c.key === key)!.width;

  it('funds the widened pro-rata TARGET stack and Remarks column and still totals 100', () => {
    expect(width('item')).toBe(14);
    expect(width('machine')).toBe(4.5);
    expect(width('ot')).toBe(4);
    expect(width('operator')).toBe(6);
    expect(width('target')).toBe(10);
    expect(width('weight')).toBe(9.5);
    expect(width('status')).toBe(9);
    expect(width('rejectionScrap')).toBe(8.5);
    expect(width('remarks')).toBe(17.5);
    // and the budget still adds up to exactly 100
    expect(model().columns.reduce((s, c) => s + c.width, 0)).toBe(100);
  });

  it('keeps the multi-day DATE variant on the same 100-point budget', () => {
    const multi = buildDailyProductionReport(
      [rows[0], makeRow({ entryDate: '2026-10-03' })],
      opts({ dateFrom: null, dateTo: null }),
    );
    const w = (key: string) => multi.columns.find((c) => c.key === key)!.width;
    expect(w('date')).toBe(6);
    expect(w('target')).toBe(10);
    expect(w('item')).toBe(13);
    expect(w('operator')).toBe(5);
    expect(w('status')).toBe(8);
    expect(w('rejectionScrap')).toBe(8);
    expect(w('remarks')).toBe(15);
    expect(multi.columns.reduce((s, c) => s + c.width, 0)).toBe(100);
  });

  it('prints the bare per-unit weight — no KG/PCS suffix on any surface', () => {
    const spoke = model().sections.flatMap((s) => s.lines).find((l) => l.machine === 'SPK-01')!;
    expect(reportCellText(spoke, 'weight')).toBe('0.05');
    expect(buildPrintHtml(model())).not.toContain('KG/PCS');
    expect(buildDailyProductionCsv(model())).not.toContain('KG/PCS');
  });

  it('caps every printed cell at 2 lines (nowrap two-line cells + clamp)', () => {
    const html = buildPrintHtml(model());
    // line 1 / line 2 of the FIVE fused cells can never wrap …
    expect(html).toContain(
      '.rp-item-name, .rp-item-code, .rp-shift-name, .rp-shift-time,\n  .rp-tg-top, .rp-tg-bottom,\n  .rp-wt-top, .rp-wt-bottom, .rp-rj-top, .rp-rj-bottom {',
    );
    expect(html).toContain('white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }');
    // … long free text (operator, runtime reason) is hard-clamped to 2 …
    expect(html).toContain('.rp-clamp2 { display: -webkit-box; -webkit-line-clamp: 2;');
    expect(html).toContain('<span class="rp-clamp2">');
    // … and a narrow header breaks BETWEEN words, never through one.
    expect(html).toContain('word-break: normal; overflow-wrap: break-word;');
  });
});

/* ------------------------------------------------------------------ *
 * 1d. FUSED WEIGHT (KG) COLUMN + the injected OT (H) column
 * ------------------------------------------------------------------ */
describe('Daily Production Report — WEIGHT (KG) fusion & OT (H)', () => {
  const line = (machine: string) =>
    model().sections.flatMap((s) => s.lines).find((l) => l.machine === machine)!;

  it('stacks Per Unit Weight on top (small) and Actual KG below (bold)', () => {
    const spoke = line('SPK-01'); // 2,000 pcs × 0.05 KG/PCS = 100 KG
    expect(reportCellText(spoke, 'weight')).toBe('0.05'); // line 1 — per unit
    expect(reportCellSubText(spoke, 'weight')).toBe('100'); // line 2 — actual KG
    expect(reportTwoLineHtml(spoke, 'weight')).toBe(
      '<span class="rp-wt-top">0.05</span><span class="rp-wt-bottom">100</span>',
    );
    // …and the print CSS carries the reversed emphasis (muted top / bold bottom).
    const html = buildPrintHtml(model());
    expect(html).toContain('.rp-wt-top { display: block; font-weight: 400; color: #64748b; }');
    expect(html).toContain('.rp-wt-bottom { display: block; font-weight: 700; color: #0f172a; }');
    expect(html).toContain('<span class="rp-wt-top">0.05</span><span class="rp-wt-bottom">100</span>');
  });

  it('shows `—` over Σ Actual KG in the total rows (a per-unit weight is not summable)', () => {
    expect(reportTotalText(model().grand, 'weight')).toBe('—');
    expect(reportTotalSubText(model().grand, 'weight')).toBe('642.5');
    const html = buildPrintHtml(model());
    expect(html).toContain('<span class="rp-wt-top">—</span><span class="rp-wt-bottom">642.5</span>');
  });

  it('reads OT (H) from the canonical overtime rule, never from running hours', () => {
    expect(reportCellText(line('SPK-01'), 'ot')).toBe('—'); // no OT on the fixture rows
    const ot = buildDailyProductionReport([makeRow({ overtimeHours: 2.5 })], opts()).sections[0].lines[0];
    expect(ot.ot).toBe(2.5);
    expect(reportCellText(ot, 'ot')).toBe('2.5h');
    // A legacy row whose OT survives only in remarks still audits it.
    const legacy = buildDailyProductionReport([makeRow({ remarks: 'OT: 3 h' })], opts()).sections[0].lines[0];
    expect(reportCellText(legacy, 'ot')).toBe('3h');
    expect(reportTotalText(model().grand, 'ot')).toBe('—');
  });
});

/* ------------------------------------------------------------------ *
 * 2. Fixed department sequence
 * ------------------------------------------------------------------ */
describe('Daily Production Report — department order', () => {
  it('ranks Straightener → Swagging → Spoke → Plating → Packing', () => {
    expect([...DEPARTMENT_ORDER]).toEqual(['Straightener', 'Swagging', 'Spoke', 'Plating', 'Packing']);
    expect(departmentRank('Straightener')).toBe(0);
    expect(departmentRank('Swagging')).toBe(1);
    expect(departmentRank('Spoke')).toBe(2);
    expect(departmentRank('Plating')).toBe(3);
    expect(departmentRank('Packing')).toBe(4);
  });

  it('maps real department names with the LONGEST keyword (Spoke Plating → Plating)', () => {
    expect(departmentRank('Spoke Plating')).toBe(3);
    expect(departmentRank('Nipple Plating')).toBe(3);
    expect(departmentRank('Spoke Packing')).toBe(4);
    expect(departmentRank('Nipple Packing')).toBe(4);
    expect(departmentRank('Cutting & Packing')).toBe(4);
    expect(departmentRank('Flattening')).toBe(DEPARTMENT_ORDER.length); // keeps its name, prints last
  });

  it('prints the sections in the production sequence, not A→Z', () => {
    expect(model().sections.map((s) => s.name)).toEqual([
      'Straightener', 'Swagging', 'Spoke', 'Spoke Plating', 'Spoke Packing', 'Flattening',
    ]);
    // A→Z would have been: Flattening, Spoke, Spoke Packing, Spoke Plating, Straightener, Swagging
    expect(model().sections[0].lines).toHaveLength(1);
    expect(model().sections[2].lines).toHaveLength(5);
  });
});

/* ------------------------------------------------------------------ *
 * 3. Two-level sort: shift (Day → Night), then machine ascending
 * ------------------------------------------------------------------ */
describe('Daily Production Report — shift grouping & machine order', () => {
  const spoke = model().sections.find((s) => s.name === 'Spoke')!;

  it('classifies this system’s shifts (keywords first, then start hour)', () => {
    expect(classifyShift({ name: 'Shift C (Night)' })).toBe('NIGHT');
    expect(classifyShift({ name: 'General Shift   (Night)' })).toBe('NIGHT');
    expect(classifyShift({ name: 'Shift A (Morning)' })).toBe('DAY');
    expect(classifyShift({ name: 'Shift B (Afternoon)' })).toBe('DAY');
    expect(classifyShift({ name: 'General Shift (Day)' })).toBe('DAY');
    expect(classifyShift({ name: 'E2E 12h Shift', startTime: '06:00:00' })).toBe('DAY');
    expect(classifyShift({ name: 'General Shift', startTime: '20:30:00' })).toBe('NIGHT');
    expect(classifyShift(undefined)).toBe('DAY'); // Day Shift always prints first
  });

  it('splits the department into a Day group and a Night group, Day first', () => {
    expect(spoke.shiftGroups.map((g) => g.kind)).toEqual(['DAY', 'NIGHT']);
    expect(spoke.shiftGroups.map((g) => g.label)).toEqual(['Day Shift', 'Night Shift']);
    expect(spoke.shiftGroups[0].lines.map((l) => l.machine)).toEqual(['SPK-01', 'SPK-02', 'SPK-10']);
    expect(spoke.shiftGroups[1].lines.map((l) => l.machine)).toEqual(['SPK-01', 'SPK-03']);
    expect(spoke.lines.map((l) => l.machine)).toEqual([
      'SPK-01', 'SPK-02', 'SPK-10', 'SPK-01', 'SPK-03',
    ]);
  });

  it('omits a shift group that has no entries', () => {
    const flat = model().sections.find((s) => s.name === 'Flattening')!;
    expect(flat.shiftGroups.map((g) => g.kind)).toEqual(['DAY']);
  });

  it('numbers rows sequentially across departments after sorting', () => {
    expect(model().sections.flatMap((s) => s.lines.map((l) => l.sr))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('keeps the natural machine compare (SPK-02 before SPK-10)', () => {
    expect(compareMachineNo('SPK-02', 'SPK-10')).toBeLessThan(0);
    expect(compareMachineNo('SW-10', 'SW-9')).toBeGreaterThan(0);
  });

  it('exposes Day / Night / Department blocks for the three export surfaces', () => {
    expect(sectionBlocks(spoke).map((b) => b.label)).toEqual([
      'DAY SHIFT TOTAL (SHIFT-A) — Spoke',
      'NIGHT SHIFT TOTAL (Shift C (Night)) — Spoke',
      'DEPARTMENT GRAND TOTAL — Spoke',
    ]);
  });
});

/* ------------------------------------------------------------------ *
 * 4. Totals: per shift, per department, grand (all weighted)
 * ------------------------------------------------------------------ */
describe('Daily Production Report — shift & department totals', () => {
  const spoke = model().sections.find((s) => s.name === 'Spoke')!;

  it('sums each shift separately', () => {
    const [day, night] = spoke.shiftGroups;
    expect(day.totals).toMatchObject({ entries: 3, machines: 3, target: 3500, actual: 3450, rejection: 30 });
    expect(day.totals.actualKg).toBe(172.5); // 3450 × 0.05 KG/PCS
    expect(day.totals.rejectionKg).toBe(1.5);
    expect(day.totals.achievement).toBe(98.57); // ΣActual / ΣTarget

    expect(night.totals).toMatchObject({ entries: 2, machines: 2, target: 2000, actual: 1000, achievement: 50 });
    expect(night.totals.actualKg).toBe(50);
  });

  it('rolls the shifts into the department total with a weighted achievement', () => {
    expect(spoke.totals).toMatchObject({ entries: 5, machines: 4, target: 5500, actual: 4450, actualKg: 222.5, rejection: 30, rejectionKg: 1.5 });
    expect(spoke.totals.achievement).toBe(80.91); // 4450 / 5500 — not a mean of 98.57 and 50
  });

  it('accumulates everything into the grand total', () => {
    expect(model().grand).toMatchObject({
      departments: 6, entries: 10, machines: 9,
      target: 15500, actual: 12850, actualKg: 642.5,
      rejection: 35, rejectionKg: 1.75, achievement: 82.9,
    });
    expect(grandTotalLabel(model().sections.length)).toBe('GRAND TOTAL — 6 departments');
  });
});

/* ------------------------------------------------------------------ *
 * 5. Achievement indicators + breakdown / status column
 * ------------------------------------------------------------------ */
describe('Daily Production Report — achievement arrows & breakdown column', () => {
  const line = (machine: string) =>
    model().sections.flatMap((s) => s.lines).find((l) => l.machine === machine)!;

  it('tones the achievement at 70% (>= 70 up, < 70 down)', () => {
    expect(ACHIEVEMENT_THRESHOLD).toBe(70);
    expect(achievementTone(70)).toBe('up');
    expect(achievementTone(69.99)).toBe('down');
    expect(achievementTone(null)).toBeNull();
    expect(TONE_GLYPH).toEqual({ up: '▲', down: '▼' });
    expect(line('SPK-10').achievement).toBe(120);
    expect(line('SPK-02').achievement).toBe(50);
  });

  it('appends the green ▲ / red ▼ glyph to the printed percentage', () => {
    expect(reportCellText(line('SPK-10'), 'achievement')).toBe('120.0% ▲');
    expect(reportCellText(line('SPK-02'), 'achievement')).toBe('50.0% ▼');
    expect(reportTotalText(model().sections[0].totals, 'achievement')).toBe('110.0% ▲');
  });

  it('renders the live runtime summary, never the static status word', () => {
    // These fixture rows carry no shift plan, so the share falls back to the
    // hours the row itself accounts for.
    expect(reportCellText(line('FL-01'), 'status')).toBe('0 hrs Running (0%) / 8 hrs Breakdown - Wire jam');
    expect(reportCellText(line('SPK-10'), 'status')).toBe('0 hrs Running (0%) / 2 hrs Breakdown - Coil change');
    // A row with no hour data at all must not invent a confident "100%".
    expect(reportCellText(line('SPK-03'), 'status')).toBe('—');
    // The raw status survives as DATA but is never rendered.
    expect(line('SPK-01').status).toBe('COMPLETED');
    expect(reportCellText(line('SPK-01'), 'status')).not.toContain('COMPLETED');
  });

  it('computes the runtime % against Planned + Overtime (the spec examples)', () => {
    // 0.5h breakdown on a 12h available cycle → 11.5 hrs Running (95.8%).
    const cycle = buildDailyProductionReport(
      [
        makeRow({
          shift: { name: 'Day Shift', shiftCode: 'DAY', plannedHours: 12 },
          downtimeHours: 0.5,
          downtimeReasonText: 'Coil change',
        }),
      ],
      opts(),
    ).sections[0].lines[0];
    expect(reportCellText(cycle, 'status')).toBe(
      '11.5 hrs Running (95.8%) / 0.5 hrs Breakdown - Coil change',
    );

    // Zero downtime on an 8h plan → the breakdown half disappears entirely.
    const clean = buildDailyProductionReport(
      [makeRow({ shift: { name: 'Day Shift', shiftCode: 'DAY', plannedHours: 8 } })],
      opts(),
    ).sections[0].lines[0];
    expect(reportCellText(clean, 'status')).toBe('8 hrs Running (100%)');
  });

  it('widens the available cycle by the OT hours (8h plan + 2h OT − 2h down)', () => {
    const ot = buildDailyProductionReport(
      [
        makeRow({
          shift: { name: 'Day Shift', shiftCode: 'DAY', plannedHours: 8 },
          overtimeHours: 2,
          downtimeHours: 2,
        }),
      ],
      opts(),
    ).sections[0].lines[0];
    expect(ot.ot).toBe(2);
    expect(reportCellText(ot, 'status')).toBe('8 hrs Running (80%) / 2 hrs Breakdown');
  });

  it('keeps a logged remark even when the row carries no hour data at all', () => {
    const noted = buildDailyProductionReport(
      [makeRow({ downtimeReasonText: 'Coil jam cleared' })],
      opts(),
    ).sections[0].lines[0];
    // An operator's remark is real information — it is never discarded just
    // because no hours were logged alongside it.
    expect(reportCellText(noted, 'status')).toBe('Coil jam cleared');
  });

  it('drops the warning comment and the "No reason logged" placeholder', () => {
    expect(line('FL-01').achievement).toBe(50); // still below the 70% threshold…
    expect(reportCellText(line('FL-01'), 'status')).not.toContain('Below 70% target');
    expect(reportCellText(line('FL-01'), 'status')).not.toContain('⚠');
    const noReason = buildDailyProductionReport(
      [makeRow({ downtimeHours: 8, downtimeReasonText: null })],
      opts(),
    );
    expect(reportCellText(noReason.sections[0].lines[0], 'status')).toBe('0 hrs Running (0%) / 8 hrs Breakdown');
  });

  it('keeps the PDF variant ASCII (jsPDF embeds WinAnsi fonts)', () => {
    const pdfCells = model().sections.flatMap((s) =>
      s.lines.flatMap((l) => model().columns.map((c) => reportCellText(l, c.key, 'pdf'))),
    );
    expect(pdfCells.join('')).not.toMatch(/[▲▼⚠]/);
    expect(reportCellText(line('FL-01'), 'achievement', 'pdf')).toBe('50.0%');
    expect(reportCellText(line('FL-01'), 'status', 'pdf')).toBe('0 hrs Running (0%) / 8 hrs Breakdown - Wire jam');
    expect(reportTotalText(model().sections[2].totals, 'achievement', 'pdf')).toBe('80.9%');
    expect(reportTotalText(model().sections[2].totals, 'achievement')).toBe('80.9% ▲');
  });
});

/* ------------------------------------------------------------------ *
 * 6. Dynamic header (division + the exact selected date)
 * ------------------------------------------------------------------ */
describe('Daily Production Report — header', () => {
  it('shows the selected division, the report title and the selected date', () => {
    const m = model();
    expect(m.title).toBe('Daily Production Report');
    expect(m.divisionLabel).toBe('Division: Rims Division');
    expect(m.dateLabel).toBe('Date: 2026-10-02');
    expect(m.generatedLabel).toBe('Generated: 02 Oct 2026, 06:00');
    expect(m.metaLine).toBe('10 entries · 6 departments');
  });

  it('changes the date label with the filter selection', () => {
    expect(buildDailyProductionReport(rows, opts({ dateFrom: '2026-10-05', dateTo: '2026-10-05' })).dateLabel)
      .toBe('Date: 2026-10-05');
    expect(buildDailyProductionReport(rows, opts({ dateFrom: '2026-10-01', dateTo: '2026-10-07' })).dateLabel)
      .toBe('Date: 2026-10-01 to 2026-10-07');
    expect(buildDailyProductionReport(rows, opts({ dateFrom: null, dateTo: null })).dateLabel).toBe('Date: 2026-10-02');
  });

  it('uses the division filter name, else the single division in the rows, else "All Divisions"', () => {
    expect(buildDailyProductionReport(rows, opts({ divisionName: 'Spokes Division' })).divisionName).toBe('Spokes Division');
    expect(buildDailyProductionReport(rows, opts({ divisionName: null })).divisionName).toBe('Rims Division');
    const two = buildDailyProductionReport(
      [rows[0], makeRow({ division: { name: 'Spokes Division', divisionCode: 'SPK' } })],
      opts({ divisionName: null }),
    );
    expect(two.divisionName).toBe('All Divisions');
  });

  it('pins the production date + generation stamp to the FAR RIGHT of the header', () => {
    const html = buildPrintHtml(model());
    const leftAt = html.indexOf('<div class="rp-meta-left">');
    const stampAt = html.indexOf('<div class="rp-meta-stamp">');
    expect(leftAt).toBeGreaterThan(-1);
    expect(stampAt).toBeGreaterThan(leftAt);
    const stampBlock = html.slice(stampAt, html.indexOf('</div>', stampAt));
    expect(stampBlock).toContain('<span class="rp-stamp-date">Date: 2026-10-02</span>');
    expect(stampBlock).toContain('<span class="rp-stamp-gen">Generated: 02 Oct 2026, 06:00</span>');
    const leftBlock = html.slice(leftAt, stampAt);
    expect(leftBlock).toContain('<span>10 entries · 6 departments</span>');
    expect(leftBlock).not.toContain('Date:');
    expect(leftBlock).not.toContain('Generated:');
    expect(html).toContain('.rp-meta-stamp { display: flex; flex-direction: column; align-items: flex-end;');
  });
});

/* ------------------------------------------------------------------ *
 * 7. Print layout (HTML → @media print)
 * ------------------------------------------------------------------ */
describe('Daily Production Report — print layout', () => {
  const html = buildPrintHtml(model());
  const machineOrder = [...html.matchAll(/<td class="a-left">(SPK-\d+|SW-\d+|ST-\d+|PL-\d+|PK-\d+|FL-\d+)<\/td>/g)]
    .map((m) => m[1]);

  it('renders the dynamic header (division, title, selected date)', () => {
    expect(html).toContain('<title>Daily Production Report — Rims Division</title>');
    expect(html).toContain('Division: Rims Division');
    expect(html).toContain('Date: 2026-10-02');
    expect(html).toContain('10 entries · 6 departments');
  });

  it('emits one boxed section per department in the fixed sequence', () => {
    const order = [
      'DEPARTMENT — Straightener', 'DEPARTMENT — Swagging', 'DEPARTMENT — Spoke</span>',
      'DEPARTMENT — Spoke Plating', 'DEPARTMENT — Spoke Packing', 'DEPARTMENT — Flattening',
    ];
    const at = order.map((label) => html.indexOf(label));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html.match(/<section class="rp-dept">/g)).toHaveLength(7); // 6 + grand total
  });

  it('orders rows by department → shift (Day first) → machine ascending', () => {
    expect(machineOrder).toEqual([
      'ST-01',
      'SW-01',
      'SPK-01', 'SPK-02', 'SPK-10', // Day
      'SPK-01', 'SPK-03',          // Night
      'PL-01', 'PK-01', 'FL-01',
    ]);
  });

  it('adds Day Shift / Night Shift sub-totals and a department grand total', () => {
    expect(html).toContain('DAY SHIFT TOTAL (SHIFT-A) — Spoke');
    expect(html).toContain('NIGHT SHIFT TOTAL (Shift C (Night)) — Spoke');
    expect(html).toContain('DEPARTMENT GRAND TOTAL — Spoke');
    expect(html).toContain('GRAND TOTAL — 6 departments');
    expect(html).not.toContain('NIGHT SHIFT TOTAL — Flattening'); // no night entries
    const at = [
      html.indexOf('DAY SHIFT TOTAL (SHIFT-A) — Spoke'),
      html.indexOf('NIGHT SHIFT TOTAL (Shift C (Night)) — Spoke'),
      html.indexOf('DEPARTMENT GRAND TOTAL — Spoke'),
      html.indexOf('GRAND TOTAL — 6 departments'),
    ];
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toContain('class="rp-subtotal"');
    expect(html).toContain('class="rp-total"');
    expect(html).toContain('3,450'); // Σ Actual (Spoke day)
    expect(html).toContain('98.6% ▲'); // weighted day achievement
    expect(html).toContain('15,500'); // Σ Target (grand)
  });

  it('prints the achievement arrows and the live runtime summary', () => {
    expect(html).toContain('120.0% ▲');
    expect(html).toContain('50.0% ▼');
    expect(html).toContain('tone-up');
    expect(html).toContain('tone-down');
    expect(html).toContain('0 hrs Running (0%) / 8 hrs Breakdown - Wire jam');
    expect(html).toContain('0 hrs Running (0%) / 2 hrs Breakdown - Coil change');
    expect(html).toContain('Breakdown Reason / Status');
    expect(html).not.toContain('⚠');
    expect(html).not.toContain('No reason logged');
    expect(html).not.toContain('Below 70% target');
    // The static status word is gone from every rendered cell.
    expect(html).not.toContain('>COMPLETED<');
  });

  it('prints Item, TARGET, WEIGHT (KG) and REJECTION / SCRAP as stacked pairs', () => {
    expect(html).toContain('<span class="rp-item-name">Spoke 40T</span><span class="rp-item-code">SP-40</span>');
    expect(html).toContain('.rp-item-name { display: block; font-weight: 700; color: #1d4ed8; }');
    expect(html).toContain('.rp-item-code { display: block; font-weight: 500; color: #d97706; }');
    // TARGET — the bold red Dynamic Operational Target on top, hourly rate underneath
    expect(html).toContain('<span class="rp-tg-top">2,000 PCS</span><span class="rp-tg-bottom">250 /h (Standard 8h basis)</span>');
    expect(html).toContain('.rp-tg-top { display: block; font-weight: 700; color: #b91c1c; }');
    expect(html).toContain('.rp-tg-bottom { display: block; font-weight: 400; color: #64748b; }');
    // WEIGHT (KG) — per unit on top, the bold Actual KG underneath.
    expect(html).toContain('<span class="rp-wt-top">0.05</span><span class="rp-wt-bottom">100</span>');
    // REJECTION / SCRAP — flat KG on top, the fixed % underneath.
    expect(html).toContain('<span class="rp-rj-top">1</span><span class="rp-rj-bottom">0.99%</span>');
    expect(html).toContain('WEIGHT (KG)');
    expect(html).toContain('REJECTION / SCRAP');
    expect(html).toContain('OT (H)');
    expect(html).not.toContain('Rejection (KG)');
    expect(html).not.toContain('Per Unit Weight');
    expect(html).toContain('0.83%');
    expect(html).toContain('0.00%');
  });

  it('sheds dead space in WEIGHT (KG) and TARGET and tightens the REJECTION leading', () => {
    // ONLY those two columns are tightened — verified straight off the headers,
    // where the class sits beside its width and its label.
    expect(html).toContain(
      '<th class="a-right c-tight" style="width:10%"><span class="rp-clamp2">Target</span></th>',
    );
    expect(html).toContain(
      '<th class="a-right c-tight" style="width:9.5%"><span class="rp-clamp2">WEIGHT (KG)</span></th>',
    );
    expect(html).toContain('.rp-table .c-tight { padding-left: 1px; padding-right: 1px; }');
    const keys = model().columns.map((c) => c.key);
    expect(keys.filter((k) => tightColumnClass(k) === 'c-tight')).toEqual(['target', 'weight']);
    expect(html).not.toContain('a-left c-tight');
    expect(html).not.toContain('a-center c-tight');
    // The fused cell's two lines sit closer together than every other fused
    // cell's (the non-SCRAP ones keep the standard 1.2 leading).
    expect(html).toContain('.rp-rj-top { font-size: 11px; line-height: 1.1; margin-bottom: -2px; }');
    expect(html).toContain('.rp-rj-bottom { font-size: 10px; line-height: 1.1; }');
    expect(html).toContain('.rp-wt-top { font-size: 10px; line-height: 1.2; }');
    expect(html).toContain('.rp-wt-bottom { font-size: 11px; line-height: 1.2; }');
    // TARGET: Line 1 is the bold red dynamic target at 11px, Line 2 is rate at 8.5px
    expect(html).toContain('.rp-tg-top { font-size: 11px; line-height: 1.2; }');
    expect(html).toContain('.rp-tg-bottom { font-size: 8.5px; line-height: 1.2; }');
  });

  it('has print-safe CSS: 11px data, boxed borders, repeating header, no section splitting', () => {
    expect(html).toContain('@media print');
    expect(html).toContain('font-size: 11px');
    expect(html).toContain('border: 1px solid #94a3b8');
    expect(html).toContain('display: table-header-group');
    expect(html).toContain('table-layout: fixed');
    expect(html).toContain('overflow-wrap: anywhere');
    expect(html).toContain('.rp-dept { break-inside: avoid; page-break-inside: avoid; }');
    expect(html).toContain('break-after: avoid; page-break-after: avoid;');
    expect(html).toContain('.rp-subtotal td { background: #e8edf3 !important;');
  });

  it('escapes row content so injected markup cannot break the layout', () => {
    const injected = buildDailyProductionReport(
      [makeRow({ operatorName: '<script>alert("x")</script>', downtimeReasonText: '<b>down</b>' })],
      opts(),
    );
    const unsafe = buildPrintHtml(injected);
    expect(unsafe).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(unsafe).toContain('&lt;b&gt;down&lt;/b&gt;');
    expect(unsafe).not.toContain('<script>alert');
  });
});

/* ------------------------------------------------------------------ *
 * 8. PDF row builders (jsPDF / autoTable shapes, ASCII-safe content)
 * ------------------------------------------------------------------ */
describe('Daily Production Report — PDF rows', () => {
  const m = model();
  const spoke = m.sections.find((s) => s.name === 'Spoke')!;
  const achIdx = m.columns.findIndex((c) => c.key === 'achievement');

  it('builds a data row with the achievement colour and an ASCII-only cell', () => {
    const low = spoke.lines.find((l) => l.machine === 'SPK-02')!;
    const row = pdfLineRow(m.columns, low);
    expect(row).toHaveLength(m.columns.length);
    expect(row[1]).toBe('SPK-02'); // Machine is the 2nd column
    expect(row[m.columns.findIndex((c) => c.key === 'ot')]).toBe('—');
    expect(row[achIdx]).toEqual({
      content: '50.0%',
      styles: { halign: 'right', fontStyle: 'bold', textColor: TONE_COLOR.down },
    });
    // No hour data on this row → the runtime cell is the neutral dash,
    // never the retired "COMPLETED" word.
    expect(row[m.columns.findIndex((c) => c.key === 'status')]).toBe('—');
  });

  it('emits the four fused cells as two-line cells for didDrawCell', () => {
    const low = spoke.lines.find((l) => l.machine === 'SPK-02')!;
    const row = pdfLineRow(m.columns, low);
    const item = row[m.columns.findIndex((c) => c.key === 'item')];
    const weight = row[m.columns.findIndex((c) => c.key === 'weight')];
    const scrap = row[m.columns.findIndex((c) => c.key === 'rejectionScrap')];
    expect(item.content).toBe('Spoke 40T\n\u00A0');
    expect(item.sub).toBe('SP-40');
    expect(item.styles.fontStyle).toBe('bold');
    expect(reportCellSubText(low, 'item')).toBe('SP-40');

    // WEIGHT (KG) is the reversed one: muted per-unit on line 1, the Actual
    // KG painted underneath in BOLD dark — subBold switches the font, and
    // subGap stays 0 (its leading is normal).
    expect(weight).toEqual({
      content: '0.05\n\u00A0',
      sub: '12.5',
      subColor: PDF_MAIN_TEXT,
      subBold: true,
      subGap: 0,
      styles: { halign: 'right', textColor: PDF_MUTED_TEXT },
    });
    // REJECTION / SCRAP — flat KG over the muted %, normal weight, and the
    // ONE fused cell that pulls line 2 up to tighten the gap between the two
    // stacked figures (autoTable v5 has no per-cell line spacing of its own).
    expect(scrap).toEqual({
      content: '0\n\u00A0',
      sub: '0.00%',
      subColor: PDF_SUB_TEXT,
      subBold: false,
      subGap: -1.5,
      styles: { halign: 'right', textColor: PDF_MAIN_TEXT },
    });
    expect([item, weight, scrap].map((c: any) => c.subGap)).toEqual([0, 0, -1.5]);
  });

  it('spans the label over 4 columns and shades shift totals lighter', () => {
    const day = pdfSummaryRow(m, spoke.shiftGroups[0].totals, 'DAY SHIFT TOTAL — Spoke', 'shift');
    expect(day[0]).toEqual(
      expect.objectContaining({ content: 'DAY SHIFT TOTAL — Spoke', colSpan: 4 }),
    );
    expect(day[0].styles.fillColor).toEqual([232, 237, 243]);
    // columns 4..n start at array index 1 → achievement sits at 1 + (achIdx - 4)
    expect(day[1 + (achIdx - 4)]).toEqual(
      expect.objectContaining({
        content: '98.6%', // totals show one decimal, like the print output
        styles: expect.objectContaining({ textColor: TONE_COLOR.up }),
      }),
    );
    const dept = pdfSummaryRow(m, spoke.totals, 'DEPARTMENT GRAND TOTAL — Spoke', 'department');
    expect(dept[0].styles.fillColor).toEqual([226, 232, 240]);
    expect(dept[1 + (achIdx - 4)]).toEqual(
      expect.objectContaining({ content: '80.9%', styles: expect.objectContaining({ textColor: TONE_COLOR.up }) }),
    );
  });

  it('keeps BOTH lines of the fused columns in the total rows too', () => {
    const day = pdfSummaryRow(m, spoke.shiftGroups[0].totals, 'DAY SHIFT TOTAL — Spoke', 'shift');
    const weight = day[1 + (m.columns.findIndex((c) => c.key === 'weight') - 4)];
    const scrap = day[1 + (m.columns.findIndex((c) => c.key === 'rejectionScrap') - 4)];
    // Σ Actual KG rides under a `—`, because a per-unit weight is not summable.
    expect(weight).toEqual(expect.objectContaining({
      content: '—\n\u00A0',
      sub: '172.5',
      subBold: true,
    }));
    // Σ Rejection KG over the POOLED percentage (1.5 / 174 = 0.86%).
    expect(scrap).toEqual(expect.objectContaining({
      content: '1.5\n\u00A0',
      sub: '0.86%',
    }));
    // Both stay legible on the shaded total background.
    expect(weight.styles.fillColor).toEqual([232, 237, 243]);
    expect(scrap.styles.fillColor).toEqual([232, 237, 243]);
  });
});

/* ------------------------------------------------------------------ *
 * 9. Excel (CSV) mirror
 * ------------------------------------------------------------------ */
describe('Daily Production Report — Excel (CSV) export', () => {
  const csv = buildDailyProductionCsv(model());
  const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
  const headerIdx = lines.findIndex((l) => l.startsWith('Sr. #'));

  it('is BOM-prefixed and opens with the report header block', () => {
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(lines[0]).toBe('Daily Production Report');
    expect(lines[1]).toBe('Division: Rims Division');
    expect(lines[2]).toBe('Date: 2026-10-02');
    expect(lines[3]).toBe('10 entries · 6 departments · Generated: 02 Oct 2026, 06:00');
  });

  it('uses the same column labels as print/PDF, plus UOM', () => {
    expect(lines[headerIdx]).toBe(
      'Sr. #,Machine,OT (H),Operator,Item / Product,Target,Actual,Achievement %,WEIGHT (KG),Breakdown Reason / Status,REJECTION / SCRAP,Remarks,UOM',
    );
  });

  it('writes the sections in sequence with Day rows before Night rows', () => {
    const sections = lines.filter((l) => l.startsWith('DEPARTMENT — '));
    expect(sections).toEqual([
      'DEPARTMENT — Straightener', 'DEPARTMENT — Swagging', 'DEPARTMENT — Spoke',
      'DEPARTMENT — Spoke Plating', 'DEPARTMENT — Spoke Packing', 'DEPARTMENT — Flattening',
    ]);
    const spokeIdx = lines.indexOf('DEPARTMENT — Spoke');
    const cells = (i: number) => lines[i].split(',');
    expect(cells(spokeIdx + 1)[1]).toBe('SPK-01');
    expect(cells(spokeIdx + 2)[1]).toBe('SPK-02');
    expect(cells(spokeIdx + 3)[1]).toBe('SPK-10');
    expect(cells(spokeIdx + 4)[0]).toBe('DAY SHIFT TOTAL (SHIFT-A) — Spoke');
    expect(cells(spokeIdx + 5)[1]).toBe('SPK-01');
    expect(cells(spokeIdx + 6)[1]).toBe('SPK-03');
    expect(cells(spokeIdx + 7)[0]).toBe('NIGHT SHIFT TOTAL (Shift C (Night)) — Spoke');
    expect(cells(spokeIdx + 8)[0]).toBe('DEPARTMENT GRAND TOTAL — Spoke');
  });

  it('writes Day / Night / department totals as numeric cells with the arrow', () => {
    const spokeIdx = lines.indexOf('DEPARTMENT — Spoke');
    const day = lines[spokeIdx + 4].split(',');
    expect(day[0]).toBe('DAY SHIFT TOTAL (SHIFT-A) — Spoke');
    expect(day[5]).toBe('3500'); // Σ Target — unquoted number for Excel
    expect(day[6]).toBe('3450'); // Σ Actual
    expect(day[7]).toBe('98.57 ▲'); // weighted achievement + indicator
    expect(day[2]).toBe(''); // OT — nothing to sum on these fixtures
    expect(day[8]).toBe('"—\n172.5"');
    expect(day[10]).toBe('"1.5\n0.86%"');

    const night = lines[spokeIdx + 7].split(',');
    expect(night[5]).toBe('2000');
    expect(night[6]).toBe('1000');
    expect(night[7]).toBe('50 ▼');

    const dept = lines[spokeIdx + 8].split(',');
    expect(dept[5]).toBe('5500');
    expect(dept[6]).toBe('4450');
    expect(dept[7]).toBe('80.91 ▲');
    expect(dept[8]).toBe('"—\n222.5"');

    const grand = lines.find((l) => l.startsWith('GRAND TOTAL'))!.split(',');
    expect(grand[5]).toBe('15500');
    expect(grand[6]).toBe('12850');
    expect(grand[7]).toBe('82.9 ▲');
    expect(grand[8]).toBe('"—\n642.5"');
    expect(grand[10]).toBe('"1.75\n0.27%"'); // 1.75 / (642.5 + 1.75)
  });

  it('keeps quantity cells numeric and carries the runtime reason', () => {
    const first = lines[headerIdx + 3]; // DEPARTMENT — Straightener is +2
    const cells = first.split(',');
    expect(Number.isFinite(Number(cells[5]))).toBe(true); // Target
    expect(Number.isFinite(Number(cells[6]))).toBe(true); // Actual
    expect(cells[7]).toBe('110 ▲');
    expect(first.endsWith(',PCS')).toBe(true); // UOM column last

    const flatIdx = lines.indexOf('DEPARTMENT — Flattening');
    const flat = lines[flatIdx + 1].split(',');
    expect(flat[9]).toBe('0 hrs Running (0%) / 8 hrs Breakdown - Wire jam');
    expect(flat[7]).toBe('50 ▼');
    expect(flat[2]).toBe('0'); // OT (H) — still a plain numeric cell
  });

  it('writes Item and the two fused columns as stacked pairs', () => {
    const first = lines[headerIdx + 3].split(',');
    expect(first[4]).toBe('"Spoke 40T\nSP-40"'); // name, then code — no "Name (CODE)"
    // ST-01: 0.25 KG rejected of 220.25 KG produced → 0.11%
    expect(first[10]).toBe('"0.25\n0.11%"');
    // ST-01: per-unit 0.05 over Σ 220 KG actual.
    expect(first[8]).toBe('"0.05\n220"');
    expect(lines.join('\r\n')).not.toContain('Rejection (KG)');
  });
});

/* ------------------------------------------------------------------ *
 * 12. EXECUTIVE DEPARTMENT SUMMARY — the standalone last page
 * ------------------------------------------------------------------ */
describe('Daily Production Report — Executive KPI summary', () => {
  const html = buildPrintHtml(model());
  const cards = executiveKpis(model());

  it('is placed after the grand total and forced onto its own page', () => {
    const grandAt = html.indexOf('GRAND TOTAL — 6 departments');
    const finalDeptAt = html.indexOf('DEPARTMENT GRAND TOTAL — Flattening');
    const execAt = html.indexOf('<section class="rp-exec">');
    expect(finalDeptAt).toBeGreaterThan(-1);
    expect(grandAt).toBeGreaterThan(finalDeptAt);
    expect(execAt).toBeGreaterThan(grandAt); // strictly LAST
    expect(html).toContain('break-before: page; page-break-before: always;');
    expect(html).toContain(`<h2 class="rp-exec-title">${EXECUTIVE_TITLE}</h2>`);
    expect(html.indexOf(EXECUTIVE_TITLE)).toBeGreaterThan(execAt); // heading is ON that page
    expect(html.slice(execAt)).not.toContain('<section class="rp-dept">'); // nothing after it
  });

  it('builds one card per department with its printed grand totals', () => {
    expect(cards.map((c) => c.name)).toEqual([
      'STRAIGHTENER', 'SWAGGING', 'SPOKE', 'SPOKE PLATING', 'SPOKE PACKING', 'FLATTENING',
    ]);
    expect(cards[0]).toMatchObject({
      target: '4,000',
      actual: '4,400',
      achievement: '110.0% ▲',   // print form
      achievementText: '110.0%', // PDF form — no glyph (WinAnsi)
      tone: 'up',
      achievementValue: 110,
    });
    expect(cards[1]).toMatchObject({ target: '3,000', actual: '1,500', tone: 'down', achievement: '50.0% ▼' });
    expect(cards[2].achievementValue).toBeCloseTo(80.91, 1); // weighted ΣActual / ΣTarget
    expect(cards[5].tone).toBe('down');
    // Same numbers the table above them prints (no second source of truth).
    expect(cards[0].target).toBe(reportTotalText(model().sections[0].totals, 'target'));
    expect(cards[0].actual).toBe(reportTotalText(model().sections[0].totals, 'actual'));
  });

  it('renders the responsive card grid with the green/red highlight row', () => {
    // One card per department — the item summary is NESTED inside each of
    // them, so there is no extra card any more.
    expect(html.match(/class="rp-kpi-card"/g)).toHaveLength(6);
    expect(html).toContain('grid-template-columns: repeat(auto-fill, minmax(300px, 1fr))');
    // A card with a long item list must not stretch the card beside it.
    expect(html).toContain('gap: 12px; align-items: start; }');
    expect(html).toContain('border: 1px solid #cbd5e1');
    expect(html).toContain('background: #f8fafc');
    expect(html).toContain('<div class="rp-kpi-name">STRAIGHTENER</div>');
    expect(html).toContain('<span>Target:</span><b>4,000</b>');
    expect(html).toContain('<span>Actual:</span><b>4,400</b>');
    expect(html).toContain('<span>Achievement %:</span><b class="tone-up">110.0% ▲</b>');
    expect(html).toContain('<span>Achievement %:</span><b class="tone-down">50.0% ▼</b>');
    expect(html).toContain('.rp-kpi-ach { margin-top: 6px; padding-top: 5px; border-top: 1px dashed #cbd5e1;');
  });

  it('stacks Total Rejection + Scrap Percentage straight under Achievement %', () => {
    // The department's own pooled figures, not the grand total's — and the
    // percentage is printed at FOUR decimals, because two digits round a
    // low-weight wire's scrap to a flat `0.00%` that reads as "nothing".
    expect(cards[0]).toMatchObject({ rejectionKg: '0.25 KG', rejectionPct: '0.1135%' });
    expect(cards[1]).toMatchObject({ rejectionKg: '0 KG', rejectionPct: '0.0000%' });
    expect(cards[2]).toMatchObject({ rejectionKg: '1.5 KG', rejectionPct: '0.6696%' });
    // The KG still comes from the REJECTION / SCRAP total cell, so a card can
    // never disagree with the table above it (no second source of truth).
    const straightener = model().sections[0].totals;
    expect(cards[0].rejectionKg).toBe(`${reportTotalText(straightener, 'rejectionScrap')} KG`);
    expect(cards[0].rejectionPct).toBe(rejectionPct4Label(straightener.rejectionKg, straightener.actualKg));
    // Scope guard: the BODY table keeps its two digits so the narrow
    // REJECTION / SCRAP column can never wrap onto a second line — and the
    // card recomputes from the RAW kilogrammes rather than padding that
    // already-rounded figure (`0.11` → `0.1100%` would be worthless).
    expect(reportTotalSubText(straightener, 'rejectionScrap')).toBe('0.11%');
    expect(cards[0].rejectionPct).toBe('0.1135%');

    // Printed order inside the card: Target → Actual → Achievement → Rejection.
    const achAt = html.indexOf('<span>Achievement %:</span><b class="tone-up">110.0% ▲</b>');
    const rejAt = html.indexOf('<span>Part Rejection:</span><b>5 Pcs (0.25 KG)</b>');
    const pctAt = html.indexOf('<span>Scrap Percentage:</span><b>0.1135%</b>');
    expect(achAt).toBeGreaterThan(-1);
    expect(rejAt).toBeGreaterThan(achAt);
    expect(pctAt).toBeGreaterThan(rejAt);
    expect(html).toContain('<div class="rp-kpi-row"><span>Part Rejection:</span><b>30 Pcs (1.5 KG)</b></div>');
    expect(html).toContain('<div class="rp-kpi-row"><span>Scrap Percentage:</span><b>0.6696%</b></div>');
  });

  it('nests each part inside the department card it was booked to', () => {
    // Three departments, one distinctly-coded part each — the item list has
    // to follow the SECTION the row was recorded against, never a sniffed
    // code prefix, so `WIP-ST*` / `WIP-SW*` / `WIP-SP*` each land home.
    const src: ReportRowSource[] = [
      makeRow({
        department: { name: 'Straightener', departmentCode: 'ST' },
        machineNo: 'ST-01',
        item: { name: 'Straightener Wire 4mm', itemCode: 'WIP-ST-01', weightPerPiece: 0.05 },
        targetQuantity: 1000,
        actualQuantity: 1000,
        scrapQuantity: 4,
      }),
      makeRow({
        department: { name: 'Swagging', departmentCode: 'SW' },
        machineNo: 'SW-01',
        item: { name: 'Swaging Die 8mm', itemCode: 'WIP-SW-03', weightPerPiece: 0.05 },
        targetQuantity: 600,
        actualQuantity: 600,
        scrapQuantity: 0,
      }),
      makeRow({
        machineNo: 'SPK-01',
        item: { name: 'Spoke 40T', itemCode: 'WIP-SP-07', weightPerPiece: 0.05 },
        targetQuantity: 800,
        actualQuantity: 800,
        scrapQuantity: 0,
      }),
    ];
    const nestedReport = buildDailyProductionReport(src, opts());
    const nestedHtml = buildPrintHtml(nestedReport);
    const nested = executiveKpis(nestedReport);
    const itemsOf = (name: string): ItemTotal[] =>
      nested.find((c) => c.name === name)?.items ?? [];
    expect(itemsOf('STRAIGHTENER').map((i) => i.code)).toEqual(['WIP-ST-01']);
    expect(itemsOf('SWAGGING').map((i) => i.code)).toEqual(['WIP-SW-03']);
    expect(itemsOf('SPOKE').map((i) => i.code)).toEqual(['WIP-SP-07']);

    // Each list is rendered as the FOOTER of its OWN card: the straightener's
    // header must sit after its Scrap Percentage and before the next card.
    const strPct = nestedHtml.indexOf('<span>Scrap Percentage:</span>');
    const strHead = nestedHtml.indexOf('<div class="rp-iw-head">');
    expect(strHead).toBeGreaterThan(strPct);
    expect(strHead).toBeLessThan(nestedHtml.indexOf('<span class="rp-iw-name">Swaging Die 8mm</span>'));
    // Code over full item name, then the two aligned metric columns.
    expect(nestedHtml).toContain('<span class="rp-iw-code">WIP-ST-01</span>');
    expect(nestedHtml).toContain('<span class="rp-iw-name">Straightener Wire 4mm</span>');
    expect(nestedHtml).toContain(
      '<div class="rp-iw-head"><span>ITEM</span><span>PRODUCTION (Pcs)</span><span>WEIGHT (KG)</span></div>',
    );
    // Scrap sub-metric only where the part actually rejected something.
    expect(nestedHtml).toContain('Scrap 4 Pcs / 0.2 KG');
    expect(nestedHtml).not.toContain('Scrap 0 Pcs');
    // The standalone consolidation card is GONE — 6 cards, never 7.
    expect(nestedHtml.match(/class="rp-kpi-card"/g)).toHaveLength(3);
    expect(nestedHtml).not.toContain('ITEM-WISE TOTALS');
  });

  it('pools pieces AND weight per part inside one department, heaviest first', () => {
    const src: ReportRowSource[] = [
      // The same part on two machines in one shift — must be ONE line.
      makeRow({ machineNo: 'SPK-01', targetQuantity: 1000, actualQuantity: 1000, scrapQuantity: 4 }),
      makeRow({ machineNo: 'SPK-02', targetQuantity: 500, actualQuantity: 500, scrapQuantity: 6 }),
      // A second, lighter part on a third machine — its own line, ranked 2nd.
      makeRow({
        machineNo: 'SPK-03',
        item: { name: 'Spoke 36T', itemCode: 'SP-36', weightPerPiece: 0.05 },
        targetQuantity: 200,
        actualQuantity: 200,
        scrapQuantity: 0,
      }),
    ];
    const report = buildDailyProductionReport(src, opts());
    expect(report.sections).toHaveLength(1); // one department → one card
    const items = sectionItemTotals(report.sections[0]);
    expect(items.map((i) => i.code)).toEqual(['SP-40', 'SP-36']);
    expect(items[0]).toMatchObject({
      name: 'Spoke 40T',
      actualPcs: '1,500',
      actualKg: '75', // (1000+500)*.05
      scrapPcs: '10',
      scrapKg: '0.5', // (4+6)*.05
      hasScrap: true,
    });
    expect(items[1]).toMatchObject({
      actualPcs: '200',
      actualKg: '10',
      scrapPcs: '0',
      scrapKg: '0',
      hasScrap: false,
    });
    expect(items[0].actualKgValue).toBeGreaterThan(items[1].actualKgValue);
    // An empty department simply has no footer rows.
    expect(sectionItemTotals({ ...report.sections[0], lines: [], shiftGroups: [] })).toEqual([]);
  });

  it('keeps the PDF value free of the glyphs jsPDF cannot embed', () => {
    expect(cards.every((c) => !/[\u25B2\u25BC]/.test(c.achievementText))).toBe(true);
    expect(cards.every((c) => /^[\x20-\x7E\u2014]+$/.test(c.achievementText))).toBe(true);
    expect(cards.filter((c) => c.tone).every((c) => /\d/.test(c.achievementText))).toBe(true);
  });

  it('disappears when the report has no department', () => {
    const empty: DailyProductionReport = { ...model(), sections: [] };
    expect(executiveKpis(empty)).toEqual([]);
    expect(executiveSummaryHtml(empty)).toBe('');
    const emptyHtml = buildPrintHtml(empty);
    expect(emptyHtml).not.toContain(EXECUTIVE_TITLE);
    // The stylesheet always ships with the report — assert on the MARKUP instead.
    expect(emptyHtml).not.toContain('<section class="rp-exec">');
    expect(emptyHtml).not.toContain('<div class="rp-kpi-grid">');
    expect(emptyHtml).not.toContain('<div class="rp-kpi-card">');
  });
});

/* ------------------------------------------------------------------ *
 * PRO-RATA TARGET — the TARGET cell's math + its two stacked lines
 * ------------------------------------------------------------------ */
describe('Daily Production Report — pro-rata TARGET', () => {
  const line = (machine: string) =>
    model().sections.flatMap((s) => s.lines).find((l) => l.machine === machine)!;

  /* Locked Target Master rows, READ by the engine and never re-derived.
     12,960 over a standard 8h shift = 1,620 /h; 34,560 over 8h = 4,320 /h. */
  const MASTER_1620 = { perHour: 1620, standardHours: 8, standardQuantity: 12960 };
  const MASTER_4320 = { perHour: 4320, standardHours: 8, standardQuantity: 34560 };

  it('scales the stored plan figure by the hours the machine really ran', () => {
    expect(STANDARD_SHIFT_HOURS).toBe(8);
    // The live-grid case: an 8h master of 12,960 (1,620 /h) whose entry was
    // SAVED while 7 hours were in force, so the snapshot itself already holds
    // 11,340. The rate is READ off the master and scaled against the hours the
    // machine really ran — 1,620 × 7 = 11,340. It is never recovered from the
    // snapshot: that reverse division is precisely what this cell forbids.
    const p = proRataTarget(11340, 7, MASTER_1620);
    expect(p.perHour).toBe(1620);
    expect(p.standard).toBe(12960); // the master's own 8h figure
    expect(p.target).toBe(11340); // 1,620 × 7 — the plan for that 7-hour run
    expect(p.proRated).toBe(true);
    expect(targetTopText(p)).toBe('1,620 /h (For 7 hrs Run)');
    expect(targetBottomText(p, 'PCS')).toBe('11,340 PCS');
  });

  it('reads ONE identical per-hour baseline for identical machines', () => {
    // The corruption this fixes: the same SPK master printed three different
    // "hourly rates" because each row re-divided its own stored figure by 8.
    // Every run length now collapses back to the same locked master factor.
    const short = proRataTarget(12960, 3, MASTER_4320); // 3h @ 4,320/h
    const long = proRataTarget(60480, 14, MASTER_4320); // 14h @ 4,320/h
    expect(short.perHour).toBe(4320);
    expect(long.perHour).toBe(4320);
    expect(short.standard).toBe(34560);
    expect(long.standard).toBe(34560);
    expect(short.target).toBe(12960);
    expect(long.target).toBe(60480);
  });

  it('keeps the stored standard when the row has no run hours at all', () => {
    // Pro-rating against 0 hours would ZERO the target and erase achievement.
    const p = proRataTarget(12960, 0);
    expect(p.target).toBe(12960);
    expect(p.hours).toBe(0);
    expect(p.proRated).toBe(false);
    // NO master linked → NO hourly figure. It must not fall back to
    // `12,960 ÷ 8`, which would read a rate straight off the saved snapshot.
    expect(p.perHour).toBe(0);
    expect(targetTopText(p)).toBe(NO_MASTER_RATE_TEXT);
    expect(targetBottomText(p, 'PCS')).toBe('12,960 PCS');
    expect(proRataTarget(0, 7).target).toBe(0);
    expect(proRataTarget(null as any, undefined).target).toBe(0);
  });

  it('NEVER reverse-divides a saved snapshot, with or without run hours', () => {
    // THE INVARIANT. For a manual entry (no Target Master link) the only way
    // to print an hourly factor would be `stored ÷ hours` — which reads the
    // floor's own output back as the plan, so the same machine+item could
    // read 4,320 /h on one row and 1,851 /h on the next purely because of
    // how much the line produced. The rate is therefore reported as ABSENT.
    const withHours = proRataTarget(12960, 7);
    expect(withHours.perHour).toBe(0); // never 12,960 ÷ 7 = 1,851.43
    expect(withHours.target).toBe(12960); // the stored plan figure stands
    expect(withHours.proRated).toBe(false);
    expect(targetTopText(withHours)).toBe(NO_MASTER_RATE_TEXT);

    const noHours = proRataTarget(12960, 0);
    expect(noHours.perHour).toBe(0); // never 12,960 ÷ 8 = 1,620
    expect(targetTopText(noHours)).toBe(NO_MASTER_RATE_TEXT);

    // …and a machine-linked row must ALWAYS report its master, even when the
    // snapshot it carries would have produced a wildly different figure.
    const linked = proRataTarget(12960, 7, MASTER_4320);
    expect(linked.perHour).toBe(4320);
    expect(targetTopText(linked)).toBe('4,320 /h (For 7 hrs Run)');
  });

  it('drives the printed cell, the totals and Achievement % off that one number', () => {
    const m = buildDailyProductionReport(
      [makeRow({
        targetQuantity: 11340,
        // Locked 8h master of 12,960 → 1,620 /h. Shipped by the API on every
        // real entry; without it the row has no rate to print at all.
        targetPerHour: 1620,
        targetStandardHours: 8,
        targetStandardQuantity: 12960,
        actualQuantity: 11340,
        shift: { name: 'DAY', shiftCode: 'D', plannedHours: 8 },
        downtimeHours: 1,
      })],
      opts(),
    );
    const l = m.sections[0].lines[0];
    expect(l.target).toBe(11340);
    expect(l.standardTarget).toBe(12960);
    expect(l.targetPerHour).toBe(1620);
    expect(l.targetHours).toBe(7);
    // Achievement is RECOMPUTED against the dynamic target — 11,340 / 11,340
    // = 100%, never against the 8-hour master figure (12,960) this run was
    // never scheduled to reach.
    expect(l.achievement).toBe(100);
    expect(reportCellText(l, 'target')).toBe('11,340 PCS');
    expect(reportCellSubText(l, 'target')).toBe('1,620 /h (For 7 hrs Run)');
    expect(reportTwoLineHtml(l, 'target')).toBe(
      '<span class="rp-tg-top">11,340 PCS</span><span class="rp-tg-bottom">1,620 /h (For 7 hrs Run)</span>',
    );
    expect(m.grand.target).toBe(11340);
    expect(m.grand.achievement).toBe(100);
    // Σ Target in a total row is ONE bare figure — it must not borrow line 1's
    // muted 8.5px class, or the grand total would print smaller than Σ Actual.
    expect(reportTotalText(m.grand, 'target')).toBe('11,340');
    expect(reportTotalSubText(m.grand, 'target')).toBe('');
    const html = buildPrintHtml(m);
    expect(html).toContain('<td class="a-right c-tight">11,340</td>');
    expect(html).not.toContain('<span class="rp-tg-top">11,340</span>');
  });

  it('ignores a stale stored achievement percentage', () => {
    const m = buildDailyProductionReport(
      [makeRow({ targetQuantity: 11340, actualQuantity: 11340, achievementPercentage: 87.5, shift: { name: 'DAY', shiftCode: 'D', plannedHours: 8 }, downtimeHours: 1 })],
      opts(),
    );
    expect(m.sections[0].lines[0].achievement).toBe(100);
  });

  it('keeps TARGET numeric in the CSV so a spreadsheet can still SUM it', () => {
    const m = buildDailyProductionReport(
      [makeRow({ targetQuantity: 11340, actualQuantity: 11340, shift: { name: 'DAY', shiftCode: 'D', plannedHours: 8 }, downtimeHours: 1 })],
      opts(),
    );
    const csv = buildDailyProductionCsv(m).replace(/^\uFEFF/, '').split('\r\n');
    const headerIdx = csv.findIndex((l) => l.startsWith('Sr. #'));
    const deptIdx = csv.findIndex((l, i) => i > headerIdx && l.startsWith('DEPARTMENT — '));
    const cells = csv[deptIdx + 1].split(',');
    expect(cells[6]).toBe('11340'); // the pro-rated number, still a bare Excel number
    expect(cells[5]).not.toContain('/h'); // only the ARITHMETIC travels to Excel
  });

  it('shrinks only the PDF data cell — totals stay at the normal table size', () => {
    const m = buildDailyProductionReport(
      [makeRow({ targetQuantity: 11340, actualQuantity: 11340, targetPerHour: 1620, shift: { name: 'DAY', shiftCode: 'D', plannedHours: 8 }, downtimeHours: 1 })],
      opts(),
    );
    const l = m.sections[0].lines[0];
    const targetIdx = m.columns.findIndex((c) => c.key === 'target');
    const dataCell = pdfLineRow(m.columns, l)[targetIdx] as any;
    expect(dataCell.styles.fontSize).toBe(7.5);
    expect(dataCell.sub).toBe('1,620 /h (For 7 hrs Run)');
    expect(dataCell.subBold).toBe(false);
    // pdfSummaryRow = [merged label, ...columns.slice(span)] — Σ Target keeps
    // the table's own 9pt and its bold total styling.
    const summary = pdfSummaryRow(m, m.grand, 'GRAND TOTAL', 'grand');
    const totalCell = summary[1 + targetIdx - reportLabelSpan(m.columns)] as any;
    expect(totalCell.content).toBe('11,340');
    expect(totalCell.styles.fontSize).toBeUndefined();
    expect(totalCell.styles.fontStyle).toBe('bold');
  });
});

/* ------------------------------------------------------------------ *
 * LOCKED TARGET MASTER RATE — hydrated from the DB row, never re-derived
 *
 * The exact production row this feature exists for: SPK-01 / 07-Oct /
 * Tanveer Hussain. `machine_targets` holds 34,560 over 8h = 4,320 /h;
 * the entry's own `target_quantity` snapshot still holds 12,960
 * (= 4,320 × the 3 hours in force when it was SAVED) while the grid
 * displays a 7-hour run. Nothing on the row itself can recover 4,320 —
 * it has to be READ off the master.
 * ------------------------------------------------------------------ */
describe('Daily Production Report — locked Target Master rate', () => {
  const SPK01 = { perHour: 4320, standardHours: 8, standardQuantity: 34560 };

  it('READS the master rate and scales it over the real running hours', () => {
    const p = proRataTarget(12960, 7, SPK01);
    expect(p.perHour).toBe(4320); // 34,560 ÷ 8 — hydrated, not calculated
    expect(p.target).toBe(30240); // 4,320 × 7 — NOT the stale 12,960
    expect(p.standard).toBe(34560); // the master's own standard figure
    expect(p.hours).toBe(7);
    expect(p.proRated).toBe(true);
    expect(targetTopText(p)).toBe('4,320 /h (For 7 hrs Run)');
    expect(targetBottomText(p, 'PCS')).toBe('30,240 PCS');
  });

  it('never invents a rate from the stale snapshot or from floor output', () => {
    // Both forbidden derivations for this row: `stored ÷ hours` = 1,851.43
    // and `actual output ÷ hours` = 3,000. The hydrated rate is neither.
    const p = proRataTarget(12960, 7, SPK01);
    expect(p.perHour).toBe(4320);
    expect(p.perHour).not.toBe(1851.43);
    expect(p.perHour).not.toBe(3000);
  });

  it('gives identical machines ONE locked baseline for every run length', () => {
    // 3h, 7h and 14h rows all report 4,320 /h despite carrying three
    // different stale snapshots — the whole point of reading the master.
    expect(proRataTarget(12960, 3, SPK01).perHour).toBe(4320);
    expect(proRataTarget(12960, 7, SPK01).perHour).toBe(4320);
    expect(proRataTarget(60480, 14, SPK01).perHour).toBe(4320);
    expect(proRataTarget(12960, 3, SPK01).target).toBe(12960);
    expect(proRataTarget(60480, 14, SPK01).target).toBe(60480);
  });

  it('keeps the stored figure when a master-linked row has no run hours', () => {
    // A machine down the WHOLE shift (planned 8, downtime 8) has
    // stored = 0 → target 0 → Achievement `—`. It must NOT be inflated to
    // the 34,560 master standard, or the grid would invent a target for a
    // line that never turned. The rate itself is still a true fact.
    const zero = proRataTarget(0, 0, SPK01);
    expect(zero.target).toBe(0);
    expect(zero.perHour).toBe(4320);
    expect(zero.hours).toBe(0);
    expect(zero.proRated).toBe(false);
    expect(targetTopText(zero)).toBe('4,320 /h (Standard 8h basis)');
    expect(proRataTarget(12960, 0, SPK01).target).toBe(12960);
  });

  it('exposes the hydrated rate, and a manual entry keeps its plan figure', () => {
    expect(masterRateOf(null)).toBeNull();
    expect(masterRateOf(undefined)).toBeNull();
    expect(masterRateOf({ targetPerHour: null })).toBeNull();
    expect(masterRateOf({ targetPerHour: '0' })).toBeNull();
    expect(masterRateOf({ targetPerHour: '4320', targetStandardHours: 8, targetStandardQuantity: 34560 }))
      .toEqual({ perHour: 4320, standardHours: 8, standardQuantity: 34560 });
    // A manual entry has no machine-linked target: the stored plan figure
    // still stands as the target, but it reports NO hourly rate rather than
    // deriving one by dividing that figure by its run hours.
    const manual = proRataTarget(11340, 7, masterRateOf({}));
    expect(manual.target).toBe(11340);
    expect(manual.perHour).toBe(0);
    expect(targetTopText(manual)).toBe(NO_MASTER_RATE_TEXT);
  });

  it('drives the printed cell, Σ Target and Achievement off that one rate', () => {
    const m = buildDailyProductionReport(
      [makeRow({
        targetQuantity: 12960,
        targetPerHour: 4320,
        targetStandardHours: 8,
        targetStandardQuantity: 34560,
        actualQuantity: 21000,
        shift: { name: 'SHIFT-A', shiftCode: 'A', plannedHours: 8 },
        overtimeHours: 4,
        downtimeHours: 5,
      })],
      opts(),
    );
    const l = m.sections[0].lines[0];
    expect(l.targetPerHour).toBe(4320);
    expect(l.targetHours).toBe(7); // 8 planned + 4 OT − 5 downtime
    expect(l.target).toBe(30240); // 4,320 × 7
    expect(l.standardTarget).toBe(34560);
    // 21,000 against the stale 12,960 read 162.04%; against the corrected
    // denominator it reads the honest 69.44%.
    expect(l.achievement).toBe(69.44);
    expect(reportCellText(l, 'target')).toBe('30,240 PCS');
    expect(reportCellSubText(l, 'target')).toBe('4,320 /h (For 7 hrs Run)');
    expect(reportTwoLineHtml(l, 'target')).toBe(
      '<span class="rp-tg-top">30,240 PCS</span><span class="rp-tg-bottom">4,320 /h (For 7 hrs Run)</span>',
    );
    expect(m.grand.target).toBe(30240);
    expect(m.grand.achievement).toBe(69.44);
  });
});

describe('Daily Production Report — WhatsApp message export', () => {
  it('generates a formatted WhatsApp message with executive summary, machine breakdown and grand total', () => {
    const rows = [
      makeRow({
        department: { name: 'Straightener' },
        machineNo: 'ST-01',
        operatorName: 'Afsar',
        targetQuantity: 1000,
        actualQuantity: 950,
      }),
      makeRow({
        department: { name: 'Swagging' },
        machineNo: 'SW-01',
        operatorName: 'Tariq',
        targetQuantity: 2000,
        actualQuantity: 1800,
      }),
    ];
    const m = buildDailyProductionReport(rows, opts({ divisionName: 'Spoke Division' }));
    const waText = buildDailyProductionWhatsApp(m);

    // Header check
    expect(waText).toContain('Pakistan Wire Industries (Pvt.) LTD');
    expect(waText).toContain('DAILY PRODUCTION REPORT — SPOKE DIVISION');

    // Executive summary check
    expect(waText).toContain('EXECUTIVE DEPARTMENT SUMMARY');
    expect(waText).toContain('STRAIGHTENER');
    expect(waText).toContain('SWAGGING');

    // Machine-wise breakdown check
    expect(waText).toContain('MACHINE-WISE PRODUCTION BREAKDOWN');
    expect(waText).toContain('ST-01');
    expect(waText).toContain('SW-01');

    // Grand total check
    expect(waText).toContain('GRAND TOTAL SUMMARY');
    expect(waText).toContain('2,750 / 3,000 PCS (91.7%)* ▲');
    expect(waText).not.toContain('▲ ▲');
  });

  const twoMachines = () => buildDailyProductionReport([
    makeRow({ department: { name: 'Straightener' }, machineNo: 'ST-01', actualQuantity: 500 }),
    makeRow({ department: { name: 'Straightener' }, machineNo: 'ST-02', actualQuantity: 400 }),
  ], opts());

  it('supports executive-only mode', () => {
    const waText = buildDailyProductionWhatsApp(twoMachines(), { mode: 'executive' });
    expect(waText).toContain('EXECUTIVE DEPARTMENT SUMMARY');
    expect(waText).not.toContain('MACHINE-WISE PRODUCTION BREAKDOWN');
    expect(waText).not.toContain('GRAND TOTAL SUMMARY'); // one department: its summary is the total
  });

  it('supports machine-only mode', () => {
    const waText = buildDailyProductionWhatsApp(twoMachines(), { mode: 'machine' });
    expect(waText).not.toContain('EXECUTIVE DEPARTMENT SUMMARY');
    expect(waText).toContain('MACHINE-WISE PRODUCTION BREAKDOWN');
    expect(waText).toContain('ST-01');
    expect(waText).toContain('STRAIGHTENER TOTAL');
  });

  it('states a single packing entry once, with cartons beside pieces', () => {
    const batch = (cartons: number, packingModeLabel: string) => ({
      itemCode: 'SPI-FG-SPK-006', itemName: 'Spoke 300X17', uomCode: 'PCS', actualQuantity: cartons * 1440,
      weightPerPiece: 0.0146, cartons, packingModeLabel, batchNo: 'PKG-2026-0001',
    });
    const waText = buildDailyProductionWhatsApp(buildDailyProductionReport([makeRow({
      department: { name: 'Spoke Packing' }, machine: null, machineNo: 'HAND-PACK', uom: { code: 'PCS' },
      shift: { name: 'General Shift (D)', plannedHours: 8 }, runningHours: 8, downtimeHours: 0,
      targetQuantity: 180000, actualQuantity: 82080,
      nestedItems: [batch(18, 'Without Nipple'), batch(25, 'Only Inner Packing'), batch(14, 'Only Outer Packing')],
    })], opts()));
    expect(waText.split('57 / 125 CTN · 82,080 / 180,000 PCS (45.6%)')).toHaveLength(2);
    expect(waText).toContain('18 CTN · 25,920 PCS');
    expect(waText).not.toContain('SUMMARY');
  });
});

describe('buildDirectorSummaryWhatsApp', () => {
  it('formats executive department summary cleanly for Directors', () => {
    const rows = [
      makeRow({
        department: { name: 'Straightener' },
        machineNo: 'ST-01',
        item: { itemCode: 'WIP-ST-001', name: 'CD-250*17 Butted', weightPerPiece: 0.00967 },
        uom: { code: 'PCS' },
        targetQuantity: 1000,
        actualQuantity: 950,
        scrapQuantity: 10,
        processScrapKg: 2.5,
      }),
      makeRow({
        department: { name: 'Swaging' },
        machineNo: 'SW-01',
        item: { itemCode: 'WIP-SW-001', name: 'CD-250*17 Swagged', weightPerPiece: 0.0095 },
        uom: { code: 'PCS' },
        targetQuantity: 0,
        actualQuantity: 1800,
      }),
    ];
    const m = buildDailyProductionReport(rows, {
      ...opts({ divisionName: 'Spoke Division' }),
      dateFrom: '2026-11-19',
      dateTo: '2026-11-19',
    });
    const text = buildDirectorSummaryWhatsApp(m);

    expect(text).toContain('📊 *DAILY PRODUCTION SUMMARY*');
    expect(text).toContain('🏭 *Division:* Spoke Division');
    expect(text).toContain('📅 *Date:* 19-Nov-2026');
    expect(text).not.toContain('━━━━━━━━━━━━━━━━━━━━');
    expect(text).not.toContain('Machines ·');

    expect(text).toContain('🔹 *1. STRAIGHTENER*');
    expect(text).toContain('Target: 1,000 PCS');
    expect(text).toContain('Actual: 950 PCS (▲ 95.0%)');
    expect(text).toContain('Part Rejection: 10 PCS (0.1 KG)');
    expect(text).toContain('Process Scrap: 2.5 KG (');
    expect(text).toContain('*Item Breakdown:*');
    expect(text).toContain('▪ WIP-ST-001 (CD-250*17 Butted): *950 PCS*');
    expect(text).not.toContain('Scrap 10 Pcs');

    expect(text).toContain('🔹 *2. SWAGING*');
    expect(text).toContain('Actual: 1,800 PCS (—)');
    expect(text).toContain('✅ *Generated via PWI ERP System*');
  });

  it('formats date ranges and non-count UOMs (Meters) accurately', () => {
    const rows = [
      makeRow({
        department: { name: 'Spiral' },
        machineNo: 'CC-01',
        item: { itemCode: 'WIP-CS-001', name: 'Spiral Core 3.75mm', weightPerMeter: 0.033 },
        uom: { code: 'M' },
        targetQuantity: 1000,
        actualQuantity: 904.66,
      }),
    ];
    const m = buildDailyProductionReport(rows, {
      ...opts({ divisionName: 'Control Cable Division' }),
      dateFrom: '2026-11-10',
      dateTo: '2026-11-19',
    });
    const text = buildDirectorSummaryWhatsApp(m);

    expect(text).toContain('🏭 *Division:* Control Cable Division');
    expect(text).toContain('📅 *Date:* 10-Nov-2026 to 19-Nov-2026');
    expect(text).toContain('🔹 *1. SPIRAL*');
    expect(text).toContain('▪ WIP-CS-001 (Spiral Core 3.75mm): *904.66 M*');
  });
});

describe('buildDirectorSummaryWhatsApp options', () => {
  const model = () => buildDailyProductionReport([
    makeRow({
      department: { name: 'Straightener' }, machineNo: 'ST-01', uom: { code: 'PCS' }, targetQuantity: 1000,
      actualQuantity: 900, scrapQuantity: 10, processScrapKg: 2.5, shift: { name: 'Shift A', plannedHours: 8 },
      runningHours: 6.5, downtimeHours: 1.5, downtimeReasonText: 'Wire jam',
    }),
    makeRow({
      department: { name: 'Spoke Packing' }, machine: null, machineNo: 'HAND-PACK', uom: { code: 'PCS' },
      shift: { name: 'General Shift (D)', plannedHours: 8 }, targetQuantity: 180000, actualQuantity: 82080,
      item: { itemCode: 'SPI-FG-SPK-006', name: 'Spoke 300X17', weightPerPiece: 0.0146 },
    }),
  ], opts());

  it('shows division totals, cartons, scrap and downtime by default', () => {
    const text = buildDirectorSummaryWhatsApp(model());
    expect(text).toContain('*DIVISION TOTALS (ALL STAGES)*');
    expect(text).toContain('Target: 125 CTN · 180,000 PCS');
    expect(text).toContain('Actual: 57 CTN · 82,080 PCS (▼ 45.6%)');
    expect(text).toContain('Spoke 300X17: *57 CTN · 82,080 PCS*');
    expect(text).toContain('Downtime: 1.5h (Wire jam)');
  });

  it('drops whatever is turned off, with its heading', () => {
    const text = buildDirectorSummaryWhatsApp(model(), undefined, { mode: 'executive', includeRejection: false, includeHours: false });
    expect(text).not.toMatch(/Item Breakdown|Rejection|Scrap|Downtime|Overtime/);
    expect(text).toContain('57 CTN');
  });

  it('keeps the other figures of a shared template line, and reads reasons from the stop lines', () => {
    const m = buildDailyProductionReport([makeRow({
      department: { name: 'Straightener' }, machineNo: 'ST-01', uom: { code: 'PCS' }, actualQuantity: 900,
      shift: { name: 'Shift A', plannedHours: 8 }, downtimeHours: 2, downtimeReasonText: null, downtimes: [{ reason: 'Wire jam' }],
    })], opts());
    const text = buildDirectorSummaryWhatsApp(m, { deptTemplate: '{department}\nActual: {actual} | Rejection: {part_rejection}' }, { includeRejection: false });
    expect(text).toContain('Actual: 900 PCS | Rejection: —');
    expect(text).toContain('Downtime: 2h (Wire jam)');
  });
});

describe('buildDirectorSummaryWhatsApp settings template integration', () => {
  afterEach(() => {
    window.localStorage.removeItem(PROD_DIR_SUMMARY_STORAGE_KEY);
  });

  it('uses custom templates saved in WhatsApp Settings and restores defaults when cleared', () => {
    const rows = [
      makeRow({
        department: { name: 'Straightener' },
        machineNo: 'ST-01',
        item: { itemCode: 'WIP-ST-001', name: 'CD-250*17 Butted', weightPerPiece: 0.00967 },
        uom: { code: 'PCS' },
        targetQuantity: 1000,
        actualQuantity: 950,
        scrapQuantity: 10,
        processScrapKg: 2.5,
      }),
    ];
    const m = buildDailyProductionReport(rows, {
      ...opts({ divisionName: 'Spoke Division' }),
      dateFrom: '2026-11-19',
      dateTo: '2026-11-19',
    });

    window.localStorage.setItem(
      PROD_DIR_SUMMARY_STORAGE_KEY,
      JSON.stringify({
        countryCode: '92',
        templates: {
          dailyProductionDirectorSummary: 'CUSTOM DIRECTOR HEADER\nDiv={division} | On={date}\n\n{department_blocks}\n\nCUSTOM FOOTER',
          dailyProductionDirectorDeptBlock: '[{index}] {department} => {actual} / {target} ({achievement})\nREJ:{part_rejection} | SCRAP:{process_scrap}\n{item_rows}',
        },
      }),
    );

    const customized = buildDirectorSummaryWhatsApp(m);
    expect(customized).toContain('CUSTOM DIRECTOR HEADER');
    expect(customized).toContain('Div=Spoke Division | On=19-Nov-2026');
    expect(customized).toContain('[1] STRAIGHTENER => 950 PCS / 1,000 PCS (▲ 95.0%)');
    expect(customized).toContain('REJ:10 PCS (0.1 KG) | SCRAP:2.5 KG (');
    expect(customized).toContain('▪ WIP-ST-001 (CD-250*17 Butted): *950 PCS*');
    expect(customized).toContain('CUSTOM FOOTER');

    // Restoring default templates brings back the exact built-in structure
    window.localStorage.setItem(
      PROD_DIR_SUMMARY_STORAGE_KEY,
      JSON.stringify({
        countryCode: '92',
        templates: {
          dailyProductionDirectorSummary: DEFAULT_DIRECTOR_SUMMARY_TEMPLATE,
          dailyProductionDirectorDeptBlock: DEFAULT_DIRECTOR_SUMMARY_DEPT_TEMPLATE,
        },
      }),
    );
    const restored = buildDirectorSummaryWhatsApp(m);
    expect(restored).toContain('📊 *DAILY PRODUCTION SUMMARY*');
    expect(restored).toContain('🔹 *1. STRAIGHTENER*');
    expect(restored).toContain('✅ *Generated via PWI ERP System*');
  });
});

describe('buildDirectorSummaryWhatsApp — Spoke Packing vs Nipple Packing & remark KG fallback', () => {
  it('keeps Spoke Packing Department separate from Nipple Packing and parses Part Rejection KG from remarks', () => {
    const rows = [
      makeRow({
        department: { name: 'Spoke Packing Department' },
        machineNo: '—',
        item: {
          itemCode: 'SPI-FG-SPK-011',
          name: '300X17 S9 Inn / Out Spoke Straight (CS)__125-S9 Nipple',
          weightPerPiece: null,
        },
        uom: { code: 'PCS' },
        targetQuantity: 180000,
        actualQuantity: 194560,
        scrapQuantity: 200,
        processScrapKg: 0,
        remarks:
          '[HAND PACKING] Batch: PKG-2026-0990 | Weight: 3118.2 KG | Part Rejection: 200 PCS (2.11 KG) | Reject Detail: WIP-SPL-013=100, WIP-SPL-014=100',
      }),
      makeRow({
        department: { name: 'Nipple Packing' },
        machineNo: '—',
        item: {
          itemCode: 'SPI-FG-SPK-010',
          name: 'DS Front Inn / Out Spoke Straight__225X17 Nipple',
          weightPerPiece: 0.01034,
        },
        uom: { code: 'PCS' },
        targetQuantity: 180000,
        actualQuantity: 21600,
        scrapQuantity: 16,
        processScrapKg: 0,
      }),
    ];

    const m = buildDailyProductionReport(rows, {
      ...opts({ divisionName: 'Spoke Division' }),
      dateFrom: '2026-11-19',
      dateTo: '2026-11-19',
    });
    const text = buildDirectorSummaryWhatsApp(m);

    expect(text).toContain('NIPPLE PACKING*');
    expect(text).toContain('SPOKE PACKING DEPARTMENT*');
    const spkSection = text.slice(text.indexOf('SPOKE PACKING DEPARTMENT'));
    expect(spkSection).toContain('Part Rejection: 200 PCS (2.11 KG)');
    expect(spkSection).toContain('▪ SPI-FG-SPK-011');

    const nipSection = text.slice(text.indexOf('NIPPLE PACKING'), text.indexOf('SPOKE PACKING DEPARTMENT'));
    expect(nipSection).toContain('▪ SPI-FG-SPK-010');
    expect(nipSection).not.toContain('SPI-FG-SPK-011');
  });
});
