-- admin_users was created by 20261127040000_runtime_tables.sql without its primary
-- key or username uniqueness, so duplicate ids could be inserted. Repair duplicate
-- ids, restore the keys, and sync the sequence.
--
-- Self-service profile edits run on a domain-bound runtime session where
-- `app.current_username` is bound. Allow that session to update its own row while
-- keeping inserts, deletes and cross-account edits superadmin-only.

DO $$
DECLARE
    duplicate record;
    max_id integer;
BEGIN
    SELECT COALESCE(MAX(id), 0) INTO max_id FROM public.admin_users;

    PERFORM setval(
        'public.admin_users_id_seq',
        GREATEST(max_id, 1),
        max_id > 0
    );

    FOR duplicate IN
        SELECT ctid
        FROM (
            SELECT ctid,
                   row_number() OVER (PARTITION BY id ORDER BY created_at NULLS LAST, ctid) AS rn
            FROM public.admin_users
        ) ranked
        WHERE ranked.rn > 1
    LOOP
        UPDATE public.admin_users
           SET id = nextval('public.admin_users_id_seq')
         WHERE ctid = duplicate.ctid;
    END LOOP;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'admin_users_pkey'
          AND conrelid = 'public.admin_users'::regclass
    ) THEN
        ALTER TABLE ONLY public.admin_users
            ADD CONSTRAINT admin_users_pkey PRIMARY KEY (id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'admin_users_username_key'
          AND conrelid = 'public.admin_users'::regclass
    ) THEN
        ALTER TABLE ONLY public.admin_users
            ADD CONSTRAINT admin_users_username_key UNIQUE (username);
    END IF;
END $$;

DROP POLICY IF EXISTS admin_users_update_policy ON public.admin_users;
CREATE POLICY admin_users_update_policy ON public.admin_users FOR UPDATE TO practice_manager_app
    USING (
        (current_setting('app.current_role'::text, true) = 'superadmin'::text)
        OR (
            NULLIF(current_setting('app.current_username'::text, true), '') IS NOT NULL
            AND lower(username) = lower(current_setting('app.current_username'::text, true))
        )
    )
    WITH CHECK (
        (current_setting('app.current_role'::text, true) = 'superadmin'::text)
        OR (
            NULLIF(current_setting('app.current_username'::text, true), '') IS NOT NULL
            AND lower(username) = lower(current_setting('app.current_username'::text, true))
        )
    );
