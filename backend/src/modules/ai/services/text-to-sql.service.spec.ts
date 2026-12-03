import { TextToSqlService, TOP_CUSTOMER_RANKING_RE } from './text-to-sql.service';

/**
 * Regression tests for the "machine-wise production" grouping bug: the LLM
 * used to produce an ITEM-grouped query for machine-wise questions, and the
 * UI received chart metadata pointing at product columns.
 *
 * The fix has two deterministic (non-probabilistic) parts tested here:
 *   1. assertKeyphraseShape()  — SQL whose GROUP BY contradicts the user's
 *      key-phrase is rejected and fed back into the LLM self-repair loop.
 *   2. buildChartMetadata()    — the UI payload always maps machine-wise
 *      results to Machine Names + target + average production.
 */
describe('TextToSqlService — machine-wise shape enforcement & chart payload', () => {
  let service: any;

  beforeEach(() => {
    // Minimal stubs: the methods under test are pure (no DI used).
    const fakeConfig = { get: (_key: string, fallback: unknown) => fallback };
    service = new TextToSqlService(
      fakeConfig as any,
      {} as any, // gemini
      {} as any, // catalogService
      {} as any, // guard
      {} as any, // db
      {} as any, // advisor
      {} as any, // activityLog
    );
  });

  const machineWiseSql = `SELECT pe.division_id, m.machine_name, m.machine_code,
         SUM(pe.actual_quantity) AS total_production,
         AVG(pe.actual_quantity) AS avg_production,
         SUM(pe.target_quantity)  AS target_quantity
    FROM production_entries pe
    JOIN machines m ON m.id = pe.machine_id
   GROUP BY pe.division_id, m.id, m.machine_name, m.machine_code
   ORDER BY total_production DESC`;

  const itemWiseSql = `SELECT pe.division_id, i.item_name, i.sku,
         SUM(pe.actual_quantity) AS total_production
    FROM production_entries pe
    JOIN items i ON i.id = pe.production_in_item_id
   GROUP BY pe.division_id, i.id, i.item_name, i.sku`;

  // ── 1. key-phrase → query shape ───────────────────────────────────────────

  it('accepts a correctly shaped machine-wise query', () => {
    expect(service.assertKeyphraseShape('Show machine-wise production for SPT', machineWiseSql)).toBeNull();
  });

  it('REJECTS an item-grouped query for a machine-wise question (the reported bug)', () => {
    const issue = service.assertKeyphraseShape('SPT ka machine-wise production dikhao', itemWiseSql);
    expect(issue).toMatch(/MACHINE-wise/);
    expect(issue).toMatch(/JOIN machines/);
  });

  it('rejects machine-wise SQL that forgot to join the machines table', () => {
    const sql = `SELECT pe.division_id, SUM(pe.actual_quantity) AS total_production
                   FROM production_entries pe GROUP BY pe.division_id`;
    expect(service.assertKeyphraseShape('machine-wise production', sql)).toMatch(/JOIN machines/);
  });

  it('accepts an item-wise question grouped by item (no false positive)', () => {
    expect(service.assertKeyphraseShape('item-wise production last month', itemWiseSql)).toBeNull();
  });

  it('leaves unrelated questions untouched', () => {
    expect(service.assertKeyphraseShape('total production last month', machineWiseSql)).toBeNull();
  });

  // ── 2. UI chart payload ───────────────────────────────────────────────────

  const machineColumns = [
    'division_id', 'machine_name', 'machine_code',
    'total_production', 'avg_production', 'target_quantity',
  ];

  it('maps machine-wise results to a BAR chart on Machine Names with target + average', () => {
    const chart = service.buildChartMetadata('Show machine-wise production', machineColumns, undefined);
    expect(chart.chartType).toBe('bar');
    expect(chart.dimension).toBe('machine');
    expect(chart.x).toEqual({ column: 'machine_name', label: 'Machine Names' });
    expect(chart.series.map((s: any) => s.column)).toEqual([
      'total_production', 'avg_production', 'target_quantity',
    ]);
    expect(chart.series.map((s: any) => s.label)).toEqual([
      'Total Production', 'Average Production', 'Target',
    ]);
  });

  it('never maps machine-wise to product columns, even when the LLM hint says so', () => {
    const chart = service.buildChartMetadata('machine-wise production', machineColumns, {
      chartType: 'bar',
      dimension: 'item',
      xColumn: 'item_name', // hostile/wrong hint from the model
      series: [{ column: 'item_name', label: 'Products' }],
    });
    expect(chart.x.column).toBe('machine_name');
    expect(chart.dimension).toBe('machine');
  });

  it('only advertises series columns that actually exist in the result', () => {
    const chart = service.buildChartMetadata('machine-wise production', ['division_id', 'machine_name'], undefined);
    expect(chart.series).toEqual([]); // no aggregate columns present → no phantom series
  });

  it('REJECTS a supplier query when the user asks for top customers by sales volume', () => {
    const supplierSql = `SELECT s.id, s.supplier_name, SUM(po.total_amount) AS total_amount
                           FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id GROUP BY s.id, s.supplier_name`;
    expect(service.assertKeyphraseShape('Top Customers by sales volume', supplierSql)).toMatch(/ACTUAL DISPATCHED/);
    expect(service.assertKeyphraseShape('customer sales by month', supplierSql)).toMatch(/Customers and Suppliers/i);
  });

  it('accepts a dispatched-lines query for top customers, and a sales_orders query for non-ranking customer questions', () => {
    const dispatchSql = `SELECT customer_name, uom, SUM(dispatched_quantity) AS dispatched_quantity
                           FROM ai_v_sales_dispatch_lines GROUP BY customer_name, uom ORDER BY 3 DESC LIMIT 5`;
    expect(service.assertKeyphraseShape('Top Customers by sales volume', dispatchSql)).toBeNull();
    const orderSql = `SELECT customer_name, COUNT(*) AS order_count FROM ai_v_sales_orders GROUP BY customer_name`;
    expect(service.assertKeyphraseShape('customer order count', orderSql)).toBeNull();
  });

  it('REJECTS a production_entries query when the user asks for top customers by sales volume', () => {
    const prodSql = `SELECT c.name AS customer_name, SUM(pe.actual_quantity) AS total_sales
                       FROM production_entries pe JOIN customers c ON c.id = pe.customer_id GROUP BY c.name`;
    expect(service.assertKeyphraseShape('Top Customers by sales volume', prodSql)).toMatch(/ACTUAL DISPATCHED/);
    expect(service.assertKeyphraseShape('customer sales volume', prodSql)).toMatch(/NEVER query production_entries/);
  });

  it('REJECTS a static items master query when user asks for department production', () => {
    const itemMasterSql = `SELECT i.id, i.item_name FROM items i`;
    const issue = service.assertKeyphraseShape('Spoke Department production this week', itemMasterSql);
    expect(issue).toMatch(/operational production logs/);
  });

  it('maps customer questions to a BAR chart on customer names', () => {
    const chart = service.buildChartMetadata('Top customers by sales volume', ['customer_name', 'total_sales', 'order_count'], undefined);
    expect(chart.chartType).toBe('bar');
    expect(chart.x).toEqual({ column: 'customer_name', label: 'Customers' });
    expect(chart.series.map((s: any) => s.column)).toEqual(['total_sales', 'order_count']);
  });

  it('accepts department-wise last entry SQL and rejects undated machine summaries', () => {
    const validLastEntrySql = `SELECT d.division_id, d.name AS "DEPARTMENT / SECTION",
      COALESCE(TO_CHAR(latest.entry_date, 'YYYY-MM-DD'), 'No entries recorded') AS "LAST ENTRY DATE"
      FROM departments d
      LEFT JOIN LATERAL (
        SELECT pe.entry_date, pe.entry_number FROM production_entries pe WHERE pe.department_id = d.id ORDER BY pe.entry_date DESC LIMIT 1
      ) latest ON TRUE`;
    expect(service.assertKeyphraseShape('When was the last entry made?', validLastEntrySql)).toBeNull();

    const issue = service.assertKeyphraseShape('When was the last entry made?', machineWiseSql);
    expect(issue).toMatch(/LAST\/LATEST production entry/);

    const chart = service.buildChartMetadata(
      'When was the last entry made?',
      ['division_id', 'DEPARTMENT / SECTION', 'LAST ENTRY DATE'],
      undefined,
    );
    expect(chart.chartType).toBe('table');
  });

  it('routes item-wise raw material receiving to raw_material_receipts and rejects production_entries', () => {
    const validRmSql = `SELECT r.division_id, i.item_code AS "ITEM CODE", i.name AS "RAW MATERIAL ITEM NAME",
      COUNT(DISTINCT r.id) AS "RECEIPTS / GATE PASSES",
      ROUND(SUM(l.received_quantity)::numeric, 2) AS "TOTAL RECEIVED QTY / WEIGHT (KG)",
      TO_CHAR(MAX(r.receipt_date), 'YYYY-MM-DD') AS "LAST RECEIVED DATE"
      FROM raw_material_receipts r
      JOIN raw_material_receipt_lines l ON l.receipt_id = r.id
      JOIN items i ON i.id = l.item_id
      GROUP BY r.division_id, i.item_code, i.name`;

    expect(
      service.assertKeyphraseShape('Show item-wise raw material received this month in this division', validRmSql),
    ).toBeNull();

    const wrongProdIssue = service.assertKeyphraseShape(
      'Show item-wise raw material received this month in this division',
      itemWiseSql,
    );
    expect(wrongProdIssue).toMatch(/Raw Material Receiving/i);

    // Gate Pass-Wise must reject item-collapsed COUNT(DISTINCT r.id) summary and require individual gate_pass_no/receipt_code lines + table chart
    const collapsedIssue = service.assertKeyphraseShape(
      'Item-Wise Raw Material Receiving Report Gate pass wise',
      validRmSql,
    );
    expect(collapsedIssue).toMatch(/Gate Pass-Wise/i);

    const validGatePassWiseSql = `SELECT r.division_id,
      TO_CHAR(r.receipt_date, 'DD-Mon-YYYY') AS "DATE",
      'GP #' || r.gate_pass_no || ' · ' || r.receipt_code AS "GATE PASS # / GRN #",
      i.item_code || ' — ' || i.name AS "ITEM CODE & NAME",
      COALESCE(s.name, '—') AS "SUPPLIER / PARTY",
      '—' AS "VEHICLE / CHALLAN #",
      ROUND(l.received_quantity::numeric, 2)::text || ' ' || COALESCE(u.code, 'KG') AS "RECEIVED QTY / WEIGHT",
      COALESCE(dv.name, '—') AS "DIVISION"
      FROM raw_material_receipts r
      JOIN raw_material_receipt_lines l ON l.receipt_id = r.id
      JOIN items i ON i.id = l.item_id
      LEFT JOIN uoms u ON u.id = l.uom_id
      LEFT JOIN divisions dv ON dv.id = r.division_id
      LEFT JOIN purchase_orders po ON po.id = r.purchase_order_id
      LEFT JOIN suppliers s ON s.id = po.supplier_id
      ORDER BY i.item_code ASC, r.receipt_date DESC`;
    expect(
      service.assertKeyphraseShape('Item-Wise Raw Material Receiving Report Gate pass wise', validGatePassWiseSql),
    ).toBeNull();

    const gpChart = service.buildChartMetadata(
      'Item-Wise Raw Material Receiving Report Gate pass wise',
      ['division_id', 'DATE', 'GATE PASS # / GRN #', 'ITEM CODE & NAME', 'RECEIVED QTY / WEIGHT'],
      undefined,
    );
    expect(gpChart.chartType).toBe('table');
  });

  it('returns a polite clarification response without executing SQL when LLM flags needs_clarification', async () => {
    const fakeConfig = { get: (_key: string, fallback: unknown) => fallback };
    const runSelect = jest.fn();
    const clarifyService = new TextToSqlService(
      fakeConfig as any,
      {
        getActiveProviderInfo: jest.fn().mockResolvedValue({ model: 'gemini-2.0-flash', source: 'database' }),
        generateJson: jest.fn().mockResolvedValue({
          needs_clarification: true,
          clarification_question: 'Would you like to see Raw Material Received this month or Current Closing Raw Material Stock?',
          clarification_options: [
            'Show item-wise raw material received this month in this division',
            'Show current raw material stock balance item-wise',
          ],
          sql: '',
        }),
      } as any,
      {
        getCatalog: jest.fn().mockResolvedValue({ tables: [], divisions: [], departments: [], schema: 'public', generatedAt: '' }),
        renderSchemaPrompt: jest.fn().mockReturnValue(''),
        renderDivisionsPrompt: jest.fn().mockReturnValue(''),
        renderDepartmentsPrompt: jest.fn().mockReturnValue(''),
        forAccess: jest.fn((c) => c),
      } as any,
      {} as any,
      { ensureReady: jest.fn().mockResolvedValue(undefined), runSelect } as any,
      {} as any,
      { log: jest.fn().mockResolvedValue(undefined) } as any,
    );

    const ans = await clarifyService.ask({
      question: 'raw material?',
      allowedDivisionIds: ['d1000000-0000-0000-0000-000000000001'],
      mode: 'text',
    });
    expect(ans.status).toBe('clarification');
    expect(ans.explanation.en).toContain('Raw Material Received');
    expect(ans.clarificationOptions).toHaveLength(2);
    expect(ans.meta.model).toBe('gemini-2.0-flash');
    expect(runSelect).not.toHaveBeenCalled();
  });

  describe('caller access (H3, H5, H7)', () => {
    const access = {
      erpUserId: '33333333-3333-4333-8333-333333333333',
      authUserId: 'auth-1',
      email: 'floor@example.com',
      companyId: '44444444-4444-4444-8444-444444444444',
      canViewFinancials: false,
      canViewSql: false,
    };
    const build = (
      llmAnswer: Record<string, unknown>,
      rows: Record<string, unknown>[] = [{ division_id: 'x', qty: 5 }],
      guardedSql = 'SELECT 1 FROM t',
    ) => {
      const fakeConfig = { get: (_key: string, fallback: unknown) => fallback };
      const log = jest.fn().mockResolvedValue({ id: 'log-1' });
      const generateJson = jest.fn().mockResolvedValue(llmAnswer);
      const forAccess = jest.fn((c) => c);
      const svc = new TextToSqlService(
        fakeConfig as any,
        { getActiveProviderInfo: jest.fn().mockResolvedValue({ model: 'm' }), generateJson } as any,
        {
          getCatalog: jest.fn().mockResolvedValue({ tables: [], divisions: [], departments: [], schema: 'public', generatedAt: '' }),
          renderSchemaPrompt: jest.fn().mockReturnValue(''),
          renderDivisionsPrompt: jest.fn().mockReturnValue(''),
          renderDepartmentsPrompt: jest.fn().mockReturnValue(''),
          forAccess,
        } as any,
        { validate: jest.fn().mockReturnValue({ ok: true, sql: guardedSql }) } as any,
        {
          ensureReady: jest.fn().mockResolvedValue(undefined),
          runSelect: jest.fn().mockResolvedValue({ ok: true, rows, columns: Object.keys(rows[0] ?? {}), rowCount: rows.length, truncated: false }),
        } as any,
        {} as any,
        { log } as any,
      );
      return { svc, log, generateJson, forAccess };
    };

    it('hides SQL from callers without ai.sql.view and masks financials in the catalog', async () => {
      const { svc, forAccess, generateJson } = build({ sql: 'SELECT 1 FROM t', explanation_en: 'ok' });
      const ans = await svc.ask({ question: 'show production', allowedDivisionIds: undefined, mode: 'text', access });
      expect(ans.sql).toBe('');
      expect(ans.meta.sqlHidden).toBe(true);
      expect(ans.meta.financialMasked).toBe(true);
      expect(forAccess).toHaveBeenCalledWith(expect.anything(), { canViewFinancials: false });
      // H6: provider resolved for the caller's organization
      expect(generateJson.mock.calls[0][3]).toBe(access.companyId);
    });

    it('returns rows exactly as the database produced them (no post-filter)', async () => {
      const rows = [{ customer_name: 'Pakistan Wire Industries', qty: 1 }, { customer_name: 'Crown', qty: 2 }];
      const { svc } = build({ sql: 'x' }, rows, 'SELECT customer_name, qty FROM ai_v_sales_dispatch_lines');
      const ans = await svc.ask({ question: 'top customers', allowedDivisionIds: undefined, mode: 'text', access });
      expect(ans.rowCount).toBe(2);
    });

    it('fills the Urdu block only when Urdu is requested', async () => {
      const llm = { sql: 'SELECT 1 FROM t', explanation_en: 'Total production', explanation_ur: 'کل پیداوار' };
      const en = await build(llm).svc.ask({ question: 'total production', allowedDivisionIds: undefined, mode: 'text', access });
      expect(en.explanation.ur).toBe('');
      const ur = await build(llm).svc.ask({ question: 'total production', allowedDivisionIds: undefined, mode: 'text', access, language: 'ur' });
      expect(ur.explanation.ur).toBe('کل پیداوار');
    });

    it('writes an audit row with the erp user id, company and division scope', async () => {
      const { svc, log } = build({ sql: 'SELECT 1 FROM t' });
      await svc.ask({ question: 'q?', allowedDivisionIds: ['d1'], mode: 'text', access, uiDivisionId: 'd1' });
      const entry = log.mock.calls[0][0];
      expect(entry.actorUserId).toBe(access.erpUserId);
      const details = JSON.parse(entry.details);
      expect(details).toMatchObject({ companyId: access.companyId, uiDivisionId: 'd1', allowedDivisionIds: ['d1'], status: 'success' });
    });
  });
  describe('top-customer ranking uses dispatched volume', () => {
    it('recognises top / dispatch / sales customer ranking questions', () => {
      for (const q of [
        'top dispatch customer',
        'Top five customers to dispatch',
        'top 5 customers',
        'top sales customers this month',
        'best customers',
        'customer ranking',
      ]) {
        expect(TOP_CUSTOMER_RANKING_RE.test(q)).toBe(true);
      }
      expect(TOP_CUSTOMER_RANKING_RE.test('Show dispatch to Crown Fit')).toBe(false);
    });

    it('rejects a ranking built from ordered volume', () => {
      const sql =
        'SELECT customer_name, SUM(total_amount) AS ordered FROM ai_v_sales_orders GROUP BY customer_name ORDER BY 2 DESC LIMIT 5';
      const hint = service.assertKeyphraseShape('Top five customers to dispatch', sql);
      expect(hint).toMatch(/ACTUAL DISPATCHED/);
    });

    it('accepts a ranking built from dispatched lines', () => {
      const sql =
        'SELECT customer_name, uom, SUM(dispatched_quantity) AS dispatched_quantity FROM ai_v_sales_dispatch_lines ' +
        'GROUP BY customer_name, uom HAVING SUM(dispatched_quantity) > 0 ORDER BY dispatched_quantity DESC LIMIT 5';
      expect(service.assertKeyphraseShape('top dispatch customer', sql)).toBeNull();
    });
  });
});
