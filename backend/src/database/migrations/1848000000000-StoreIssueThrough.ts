import { MigrationInterface, QueryRunner } from 'typeorm';

export const STORE_ISSUE_THROUGH_SQL = `
  -- Set the insert default separately so historical issues remain unattributed.
  ALTER TABLE public.material_issues ADD COLUMN IF NOT EXISTS issued_through varchar(40)
    CONSTRAINT chk_material_issues_issued_through
    CHECK (issued_through IN ('MAINTENANCE_TEAM', 'PRODUCTION_DIRECT'));
  ALTER TABLE public.material_issues ALTER COLUMN issued_through SET DEFAULT 'PRODUCTION_DIRECT';

  DO $sin$
  DECLARE
    target_id uuid;
  BEGIN
    target_id := (SELECT d.id
      FROM public.departments d
      JOIN public.sections s ON s.id = d.section_id AND s.company_id = d.company_id
      JOIN public.divisions v ON v.id = d.division_id AND v.id = s.division_id
     WHERE d.department_code = 'SPD-DEPT009' AND d.name = 'Facility Maintenance'
       AND s.section_code = 'SEC-014' AND s.name = 'Maintenance'
       AND v.division_code = 'DIV-001-SPI');
    IF target_id IS NOT NULL THEN
      UPDATE public.departments SET status = 'ACTIVE', is_active = true
       WHERE id = target_id AND (status = 'INACTIVE' OR is_active IS FALSE);
    END IF;
  END;
  $sin$;
`;

export class StoreIssueThrough1848000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(STORE_ISSUE_THROUGH_SQL);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // An active department may have received issues since deployment.
    await queryRunner.query('ALTER TABLE public.material_issues DROP COLUMN IF EXISTS issued_through');
  }
}
