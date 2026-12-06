import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Product Costing & Margin Sheet (Finance).
 * Additive only: persists period factory overheads per division and the
 * division's saved material recipe / rate / selling-price overrides.
 */
export const PRODUCT_COSTING_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS public.finance_costing_overheads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL,
    division_key varchar(16) NOT NULL CHECK (division_key IN ('CCD', 'SPOKE')),
    period_start date NOT NULL,
    period_end date NOT NULL,
    electricity numeric(19, 4) NOT NULL DEFAULT 0 CHECK (electricity >= 0),
    generator_fuel numeric(19, 4) NOT NULL DEFAULT 0 CHECK (generator_fuel >= 0),
    salaries_wages numeric(19, 4) NOT NULL DEFAULT 0 CHECK (salaries_wages >= 0),
    water_gas numeric(19, 4) NOT NULL DEFAULT 0 CHECK (water_gas >= 0),
    maintenance_tooling numeric(19, 4) NOT NULL DEFAULT 0 CHECK (maintenance_tooling >= 0),
    rent_admin_other numeric(19, 4) NOT NULL DEFAULT 0 CHECK (rent_admin_other >= 0),
    notes text,
    created_by uuid,
    updated_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chk_finance_costing_overheads_period CHECK (period_end >= period_start),
    CONSTRAINT uq_finance_costing_overheads_period UNIQUE (company_id, division_key, period_start, period_end)
  );

  CREATE INDEX IF NOT EXISTS idx_finance_costing_overheads_company_div
    ON public.finance_costing_overheads (company_id, division_key, period_start DESC);

  CREATE TABLE IF NOT EXISTS public.finance_costing_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL,
    division_key varchar(16) NOT NULL CHECK (division_key IN ('CCD', 'SPOKE')),
    rates jsonb NOT NULL DEFAULT '{}'::jsonb,
    recipes jsonb NOT NULL DEFAULT '{}'::jsonb,
    selling_prices jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_finance_costing_profiles_division UNIQUE (company_id, division_key)
  );
`;

export class ProductCostingSheet1832000000000 implements MigrationInterface {
  name = 'ProductCostingSheet1832000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(PRODUCT_COSTING_SCHEMA_SQL);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public.finance_costing_profiles`);
    await queryRunner.query(`DROP TABLE IF EXISTS public.finance_costing_overheads`);
  }
}
