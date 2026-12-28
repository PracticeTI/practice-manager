-- Record a SHA-256 checksum for each applied migration and allow read-only
-- status queries to inspect migration history.

CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version text PRIMARY KEY,
    name text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now(),
    checksum char(64)
);

ALTER TABLE public.schema_migrations
    ADD COLUMN IF NOT EXISTS checksum char(64);

ALTER TABLE public.schema_migrations
    DROP COLUMN IF EXISTS app_version;

DO $$
BEGIN
    IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
        INSERT INTO public.schema_migrations (version, name, applied_at, checksum)
        SELECT
            version,
            version || ' (Supabase migration)',
            coalesce(inserted_at, now()),
            null
        FROM supabase_migrations.schema_migrations
        ON CONFLICT (version) DO NOTHING;
    END IF;
END
$$;

DO $$
BEGIN
    IF to_regclass('public.schema_migrations') IS NOT NULL THEN
        ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;
        DROP POLICY IF EXISTS schema_migrations_owner_only_policy ON public.schema_migrations;
        DROP POLICY IF EXISTS schema_migrations_status_policy ON public.schema_migrations;

        CREATE POLICY schema_migrations_status_policy ON public.schema_migrations
            FOR SELECT TO practice_manager_app
            USING (true);

        CREATE POLICY schema_migrations_owner_only_policy ON public.schema_migrations
            FOR ALL TO practice_manager_app
            USING (false)
            WITH CHECK (false);
    END IF;
END
$$;
