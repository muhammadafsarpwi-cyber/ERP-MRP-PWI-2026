/**
 * Login / logout tracking. `user_auth_sessions` has one row per sign-in and
 * `user_auth_audit_logs` one row per login, logout, expiry or forced sign-out.
 *
 * Name, role and division are copied at the time of the event, so the history
 * stays true after a user is renamed or moved. There is deliberately no foreign
 * key: nothing here may lock, block or cascade into an existing table.
 *
 * Supabase grants every new public table to `anon` and `authenticated`, so those
 * grants are revoked and row-level security is enabled with no policy. The
 * backend connects as the table owner and is not affected.
 *
 * Additive and idempotent; run by AuthSessionService when the tables are missing.
 */
export const AUTH_SESSION_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS public.user_auth_sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL,
    auth_user_id uuid NOT NULL,
    display_name text NOT NULL,
    username text NULL,
    role_name text NULL,
    division_name text NULL,
    login_method varchar(20) NOT NULL CHECK (login_method IN ('PASSWORD', 'FINGERPRINT', 'EXISTING')),
    login_at timestamptz NOT NULL,
    logout_at timestamptz NULL,
    last_seen_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    end_reason varchar(20) NULL CHECK (end_reason IN ('LOGOUT', 'IDLE_TIMEOUT', 'EXPIRED', 'FORCED')),
    ip_address varchar(45) NULL,
    user_agent text NULL,
    CHECK ((logout_at IS NULL) = (end_reason IS NULL))
  );
  CREATE INDEX IF NOT EXISTS idx_user_auth_sessions_open
    ON public.user_auth_sessions (last_seen_at) WHERE logout_at IS NULL;
  CREATE INDEX IF NOT EXISTS idx_user_auth_sessions_last_seen ON public.user_auth_sessions (last_seen_at);

  CREATE TABLE IF NOT EXISTS public.user_auth_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL,
    event_type varchar(20) NOT NULL CHECK (event_type IN ('LOGIN', 'LOGOUT', 'SESSION_EXPIRED', 'FORCE_LOGOUT')),
    occurred_at timestamptz NOT NULL DEFAULT now(),
    details text NULL,
    actor_user_id uuid NULL,
    actor_name text NULL,
    user_id uuid NOT NULL,
    display_name text NOT NULL,
    username text NULL,
    role_name text NULL,
    division_name text NULL,
    login_at timestamptz NOT NULL,
    logout_at timestamptz NULL,
    last_seen_at timestamptz NOT NULL,
    ip_address varchar(45) NULL,
    user_agent text NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_auth_audit_logs_time
    ON public.user_auth_audit_logs (occurred_at DESC);
  CREATE INDEX IF NOT EXISTS idx_user_auth_audit_logs_user
    ON public.user_auth_audit_logs (user_id, occurred_at DESC);

  ALTER TABLE public.user_auth_sessions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.user_auth_audit_logs ENABLE ROW LEVEL SECURITY;

  DO $$
  DECLARE r text;
  BEGIN
    REVOKE ALL ON TABLE public.user_auth_sessions, public.user_auth_audit_logs FROM PUBLIC;
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'erp_ai_reader'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.user_auth_sessions, public.user_auth_audit_logs FROM %I', r);
      END IF;
    END LOOP;
  END $$;
`;
