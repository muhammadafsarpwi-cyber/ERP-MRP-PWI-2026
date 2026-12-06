import { MigrationInterface, QueryRunner } from 'typeorm';

export class ImportedMaterialPlanning1831000000000 implements MigrationInterface {
  name = 'ImportedMaterialPlanning1831000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE public.items
        ADD COLUMN IF NOT EXISTS origin varchar(12) NOT NULL DEFAULT 'LOCAL' CHECK (origin IN ('LOCAL', 'IMPORTED')),
        ADD COLUMN IF NOT EXISTS import_category varchar(24) CHECK (import_category IN ('PE_LINER', 'TOOLING', 'OTHER_IMPORTED')),
        ADD COLUMN IF NOT EXISTS grams_per_meter numeric(15, 6) CHECK (grams_per_meter > 0),
        ADD COLUMN IF NOT EXISTS import_monthly_forecast numeric(19, 6) CHECK (import_monthly_forecast >= 0);

      UPDATE public.items i
         SET origin = 'IMPORTED', import_category = 'PE_LINER', grams_per_meter = seed.rate
        FROM public.divisions d,
             (VALUES ('CCD-221002', 2.40), ('CCD-212003', 3.20), ('CCD-221004', 4.30),
                     ('CCD-221013', 5.40), ('CCD-221014', 6.60)) AS seed(code, rate)
       WHERE i.division_id = d.id AND i.company_id = d.company_id AND d.division_code = 'DIV-002-CCD'
         AND d.company_id = '7725aa04-a270-4314-9e82-90949cbe7791'::uuid
         AND i.item_code = seed.code AND i.origin = 'LOCAL'
         AND i.import_category IS NULL AND i.grams_per_meter IS NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE public.items DROP COLUMN IF EXISTS import_monthly_forecast,
      DROP COLUMN IF EXISTS grams_per_meter, DROP COLUMN IF EXISTS import_category, DROP COLUMN IF EXISTS origin`);
  }
}
