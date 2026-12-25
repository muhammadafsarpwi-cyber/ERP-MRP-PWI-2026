// From backend after npm run build, with @electric-sql/pglite@0.6.1 on NODE_PATH:
// node --test test/dashboard-production.test.cjs
// No ERP connection, environment file, real schema or data is used.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { DashboardService } = require('../dist/modules/dashboard/services/dashboard.service');

const db = new PGlite();
const service = Object.create(DashboardService.prototype);
const range = { dateFrom: '2026-01-01', dateTo: '2026-01-02' };
const close = (actual, expected) => assert.ok(actual != null && Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

// Substitute only the ORM scope and unrelated master/receipts lookups.
// Run the dashboard's actual PostgreSQL aggregation and response mapping.
function builder(rows = []) {
  const qb = new Proxy({}, {
    get(_, method) {
      if (method === 'getMany') return async () => rows;
      if (method === 'getQueryAndParameters') return () => [
        `SELECT pe.*, d.name AS stage, pe.machine_no AS machine_code
         FROM production_entries pe JOIN departments d ON d.id = pe.department_id
         WHERE pe.company_id = $1 AND pe.entry_date BETWEEN $2 AND $3`,
        ['company', range.dateFrom, range.dateTo],
      ];
      return () => qb;
    },
  });
  return qb;
}
service.departmentRepo = { createQueryBuilder: () => builder() };
service.machineRepo = { createQueryBuilder: () => builder([{ id: 'machine', machineCode: 'M1' }]) };
service.entryRepo = {
  createQueryBuilder: () => builder(),
  query: async (sql, params) => {
    if (/FROM (purchase_orders|raw_material_)/.test(sql)) return [];
    return (await db.query(sql, params)).rows;
  },
};

before(async () => {
  await db.exec(`
    CREATE TEMP TABLE uoms(id text PRIMARY KEY, code text);
    CREATE TEMP TABLE items(id text PRIMARY KEY, base_uom_id text, weight_per_piece numeric,
      pieces_per_kg numeric, weight_per_meter numeric);
    CREATE TEMP TABLE departments(id text PRIMARY KEY, name text, division_id text, reporting_uom text,
      secondary_uom text, enable_conversion_bridge boolean, department_code text,
      is_active boolean DEFAULT true, status text DEFAULT 'ACTIVE');
    CREATE TEMP TABLE production_entries(id text PRIMARY KEY, department_id text, item_id text,
      uom_id text, actual_quantity numeric, target_quantity numeric, scrap_quantity numeric,
      process_scrap_kg numeric, remarks text, entry_date date, company_id text DEFAULT 'company',
      shift_id text DEFAULT 'day', running_hours numeric DEFAULT 1, downtime_hours numeric DEFAULT 0,
      overtime_hours numeric DEFAULT 0, is_active boolean DEFAULT true, machine_id text DEFAULT 'machine',
      machine_no text DEFAULT 'M1', achievement_percentage numeric DEFAULT 80);
    CREATE TEMP TABLE production_entry_items(production_entry_id text, item_id text, uom_id text,
      actual_quantity numeric, scrap_quantity numeric, entry_kind text, deleted_at timestamp,
      company_id text DEFAULT 'company');
    INSERT INTO uoms VALUES ('p','PCS'),('g','GRS'),('m','MTR'),('k','KG');
    INSERT INTO items VALUES ('a','p',0.005,NULL,NULL),('b','p',0.015,NULL,NULL),
      ('c','g',NULL,100,NULL),('wire','m',NULL,NULL,0.02),('unknown','p',0,NULL,NULL);
    INSERT INTO departments(id,name,division_id,reporting_uom) VALUES
      ('make','Spoke','SPI','PCS'),('plate','Spoke Plating','SPI','GRS'),
      ('pack','Spoke Packing','SPI','GRS'),('cable','Packing','CCD','PCS'),
      ('flat','Flattening','CCD','KG'),('cut','Cutting & Packing','CCD','M');
    INSERT INTO production_entries(id,department_id,item_id,uom_id,actual_quantity,target_quantity,
      scrap_quantity,process_scrap_kg,remarks,entry_date) VALUES
      ('1','make','a','p',100000,110000,12,3,NULL,'2026-01-01'),
      ('2','plate','a','g',10,11,1,5,NULL,'2026-01-01'),
      ('3','pack','c','p',144,288,1,4,NULL,'2026-01-01'),
      ('4','cable','wire','m',10,15,2,1,NULL,'2026-01-02'),
      ('5','flat','wire','k',50,60,1,0,NULL,'2026-01-02'),
      ('6','cut','wire','p',100,120,0,2,'[CUT TO LENGTH] Weight: 12.5 KG','2026-01-02'),
      ('7','make','unknown','p',11,12,1,0,NULL,'2026-01-03');
    INSERT INTO production_entry_items(production_entry_id,item_id,uom_id,actual_quantity,scrap_quantity,
      entry_kind,deleted_at) VALUES
      ('1','a','p',90000,10,'OUTPUT',NULL),('1','b','p',10000,2,'OUTPUT',NULL),
      ('1','b','p',500,500,'INPUT',NULL),('1','b','p',50,50,'OUTPUT',now()),
      ('3','c','g',1,0,'OUTPUT',NULL);
  `);
});
after(() => db.close());

test('summary reconciles weighted output lines, native rejects, GRS and cut net KG', async () => {
  const { departments, summary, totalEntries } = await service.getProductionSummary('company', range);
  const row = name => departments.find(d => d.departmentName === name);
  assert.equal(totalEntries, 6);
  assert.equal(summary.totalRunningHours, 6);
  assert.equal(row('Spoke').actualQuantity, 100000);
  assert.equal(row('Spoke').targetQuantity, 110000);
  close(row('Spoke').outputKg, 600);
  close(row('Spoke').productRejectionKg, 0.08);
  assert.equal(row('Spoke Plating').scrapQuantity, 144);
  assert.equal(row('Spoke Plating').targetQuantity, 1584);
  assert.equal(row('Spoke Packing').actualQuantity, 144);
  assert.equal(row('Spoke Packing').targetQuantity, 288);
  close(row('Spoke Packing').outputKg, 1.44);
  assert.equal(row('Packing').recordedUom, 'M');
  assert.equal(row('Packing').productRejectionPieces, 0);
  close(row('Packing').productRejectionKg, 0.04);
  assert.equal(row('Flattening').productRejectionPieces, 0);
  assert.equal(row('Cutting & Packing').processCuttingScrap, 2);
  assert.equal(row('Cutting & Packing').productRejectionPieces, 0);
  assert.equal(summary.productRejectionPieces, 157);
  assert.equal(summary.legacyScrapKg, 10);
  assert.equal(summary.processCuttingScrap, 5);
  close(summary.productRejectionKg, 1.85);
  close(summary.outputKg, 671.34);
});

test('daily buckets reconcile independently to period output and targets in each unit', async () => {
  const { summary } = await service.getProductionSummary('company', range);
  const days = await service.getProductionTrend('company', 31, range);
  assert.equal(days.length, 2);
  for (const unit of ['PCS','M','KG']) {
    for (const k of ['actual','target']) {
      assert.equal(days.reduce((n, day) => n + day.byUom[unit][k], 0), summary.byUom[unit][k]);
    }
  }
  assert.equal(days.reduce((n, day) => n + day.scrapPieces, 0), 157);
  close(days.reduce((n, day) => n + day.scrapKg, 0), 6.85);
});

test('machine reports never add legacy kg to rejects or mix units', async () => {
  const rows = await service.getMachinePerformance('company', range);
  assert.deepEqual(rows.map(r => [r.recordedUom, r.scrapQuantity]), [['KG',1],['M',2],['PCS',157]]);
  assert.equal(rows.reduce((n, r) => n + r.legacyScrapKg, 0), 10);
});

test('one missing item weight invalidates the department and period KG, preserving PCS', async () => {
  const extended = { ...range, dateTo: '2026-01-03' };
  const days = await service.getProductionTrend('company', 31, extended);
  assert.equal(days[2].scrapKg, null);
  const original = range.dateTo;
  try {
    range.dateTo = extended.dateTo;
    const { summary, departments } = await service.getProductionSummary('company', range);
    assert.equal(summary.outputKg, null);
    assert.equal(summary.productRejectionKg, null);
    assert.equal(summary.productRejectionPieces, 158);
    const spoke = departments.find(d => d.departmentName === 'Spoke');
    assert.equal(spoke.actualQuantity, 100011);
    assert.equal(spoke.outputKg, null);
    assert.equal(spoke.totalScrapKg, null);
  } finally {
    range.dateTo = original;
  }
});
