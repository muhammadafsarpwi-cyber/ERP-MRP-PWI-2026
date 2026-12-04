import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Settings Phase 1.
 *
 * 1. `system_settings` — company-wide configuration documents (one JSONB row
 *    per company and setting key). The first key is `whatsapp`, which replaces
 *    the browser-only `localStorage` copy of Settings → WhatsApp Messages so a
 *    template saved by an Administrator applies to every user and device.
 * 2. `companies.ntn` / `companies.strn` — dedicated National Tax Number and
 *    Sales Tax Registration Number fields used on printed documents.
 */
export class SystemSettingsAndCompanyTaxIds1829000000000 implements MigrationInterface {
  name = 'SystemSettingsAndCompanyTaxIds1829000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS public.system_settings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
        setting_key varchar(100) NOT NULL,
        value jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        created_by uuid NULL,
        updated_by uuid NULL,
        is_active boolean NOT NULL DEFAULT true,
        CONSTRAINT uq_system_settings_company_key UNIQUE (company_id, setting_key)
      )
    `);
    await queryRunner.query(`ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS ntn varchar(30) NULL`);
    await queryRunner.query(`ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS strn varchar(30) NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public.companies DROP COLUMN IF EXISTS strn`);
    await queryRunner.query(`ALTER TABLE public.companies DROP COLUMN IF EXISTS ntn`);
    await queryRunner.query(`DROP TABLE IF EXISTS public.system_settings`);
  }
}
