import { MigrationInterface, QueryRunner } from 'typeorm';
import { AI_SENSITIVE_PREFIXES, AI_SENSITIVE_TABLES } from '../../modules/ai/ai-sensitive-tables';

/**
 * AI assistant — least-privilege database identity (audit finding C1).
 *
 * The AI read-only DataSource must authenticate as `erp_ai_reader`, not as the
 * Supabase `postgres` login (BYPASSRLS / CREATEROLE). Migration erp_00073
 * created the role but granted SELECT on only six tables, and every public
 * table has RLS enabled with `auth.uid()`-based policies, so the role saw no
 * rows. This migration:
 *
 *   1. resets the role's table grants in `public`;
 *   2. GRANTs SELECT on every ERP base table EXCEPT the sensitive ones
 *      (AI_SENSITIVE_TABLES / AI_SENSITIVE_PREFIXES — same list the schema
 *      catalog hides from the LLM);
 *   3. adds a SELECT-only RLS policy `erp_ai_reader_select` for that role on
 *      the granted tables that have RLS enabled;
 *   4. stops future tables being auto-granted (fail-closed: a new table is
 *      invisible to the AI until a migration grants it deliberately).
 *
 * Division scoping is enforced by the application SQL guard (per-table source
 * filters). The role has no write privilege, no USAGE on auth / vault /
 * storage, and keeps `default_transaction_read_only = on` from erp_00073.
 *
 * The role's password is NOT set here (it must not live in git). Rotate it
 * out-of-band:  ALTER ROLE erp_ai_reader PASSWORD '<strong secret>';
 * and put the same value in AI_DB_PASSWORD.
 */
export class AiReaderLeastPrivilege1826000000000 implements MigrationInterface {
  name = 'AiReaderLeastPrivilege1826000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const exists = (await queryRunner.query(
      `SELECT 1 FROM pg_roles WHERE rolname = 'erp_ai_reader'`,
    )) as unknown[];
    if (exists.length === 0) return; // role not provisioned in this environment

    const sensitive = [...AI_SENSITIVE_TABLES];
    const prefixes = AI_SENSITIVE_PREFIXES.map((p) => `${p.replace(/_/g, '\\_')}%`);

    await queryRunner.query(`
      DO $$
      DECLARE
        t RECORD;
      BEGIN
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM erp_ai_reader;
        REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM erp_ai_reader;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM erp_ai_reader;
        GRANT USAGE ON SCHEMA public TO erp_ai_reader;

        FOR t IN
          SELECT c.relname AS name, c.relrowsecurity AS rls
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relkind IN ('r', 'p')
             AND NOT (c.relname = ANY ($1::text[]))
             AND NOT (c.relname LIKE ANY ($2::text[]))
        LOOP
          EXECUTE format('GRANT SELECT ON TABLE public.%I TO erp_ai_reader', t.name);
          IF t.rls AND NOT EXISTS (
            SELECT 1 FROM pg_policies
             WHERE schemaname = 'public' AND tablename = t.name
               AND policyname = 'erp_ai_reader_select'
          ) THEN
            EXECUTE format(
              'CREATE POLICY erp_ai_reader_select ON public.%I FOR SELECT TO erp_ai_reader USING (true)',
              t.name
            );
          END IF;
        END LOOP;
      END $$;
    `.replace('$1::text[]', toTextArray(sensitive)).replace('$2::text[]', toTextArray(prefixes)));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const exists = (await queryRunner.query(
      `SELECT 1 FROM pg_roles WHERE rolname = 'erp_ai_reader'`,
    )) as unknown[];
    if (exists.length === 0) return;

    await queryRunner.query(`
      DO $$
      DECLARE
        p RECORD;
      BEGIN
        FOR p IN
          SELECT tablename FROM pg_policies
           WHERE schemaname = 'public' AND policyname = 'erp_ai_reader_select'
        LOOP
          EXECUTE format('DROP POLICY IF EXISTS erp_ai_reader_select ON public.%I', p.tablename);
        END LOOP;
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM erp_ai_reader;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO erp_ai_reader;
      END $$;
    `);
  }
}

/** Render a SQL text[] literal from trusted constants (identifiers / LIKE patterns only). */
function toTextArray(values: string[]): string {
  for (const v of values) {
    if (!/^[a-z0-9_\\%]+$/.test(v)) throw new Error(`Unsafe value in AI sensitive-table list: ${v}`);
  }
  return `ARRAY[${values.map((v) => `'${v}'`).join(', ')}]::text[]`;
}
