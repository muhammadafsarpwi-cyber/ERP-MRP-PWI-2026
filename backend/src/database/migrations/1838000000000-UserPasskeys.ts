import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Biometric login: one row per registered fingerprint / passkey device.
 *
 * ERP accounts live in `public.erp_users` (there is no `public.users`), so the
 * foreign key points there. Only the public key is stored — fingerprints never
 * leave the phone. Additive and idempotent.
 *
 * Supabase grants every new public table to `anon` and `authenticated`. Anyone
 * able to insert here could add their own key to another account, so those
 * grants are revoked and row-level security is enabled with no policy. The
 * backend connects as the table owner and is not affected.
 *
 * The UNIQUE constraint on `credential_id` also provides its index.
 */
export const USER_PASSKEYS_SQL = `
  CREATE TABLE IF NOT EXISTS public.user_passkeys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.erp_users(id) ON DELETE CASCADE,
    credential_id text NOT NULL UNIQUE,
    public_key text NOT NULL,
    counter bigint NOT NULL DEFAULT 0,
    device_label varchar(120) NOT NULL,
    transports jsonb NULL,
    last_used_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );

  CREATE INDEX IF NOT EXISTS idx_user_passkeys_user_id ON public.user_passkeys (user_id);

  ALTER TABLE public.user_passkeys ENABLE ROW LEVEL SECURITY;

  DO $$
  DECLARE r text;
  BEGIN
    REVOKE ALL ON TABLE public.user_passkeys FROM PUBLIC;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'erp_ai_reader'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.user_passkeys FROM %I', r);
      END IF;
    END LOOP;
  END $$;
`;

export class UserPasskeys1838000000000 implements MigrationInterface {
  name = 'UserPasskeys1838000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(USER_PASSKEYS_SQL);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS public.user_passkeys`);
  }
}
