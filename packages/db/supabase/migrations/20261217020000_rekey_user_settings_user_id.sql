-- Re-key per-admin settings from username to users.id.
--
-- `username` stays as a compatibility column and in the RLS predicate until the
-- follow-up drops it. Every row is mapped to a `users.id` first; legacy usernames
-- with settings but no identity row (for example an env-configured superadmin)
-- get a stub user row so the primary key can become (domain, user_id, key).

ALTER TABLE public.user_settings ADD COLUMN IF NOT EXISTS user_id UUID;

INSERT INTO public.users (display_name, username, status)
SELECT MIN(btrim(s.username)), MIN(btrim(s.username)), 'active'
FROM public.user_settings s
WHERE btrim(coalesce(s.username, '')) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM public.users u WHERE lower(u.username) = lower(btrim(s.username))
  )
GROUP BY lower(btrim(s.username))
ON CONFLICT (username) DO NOTHING;

INSERT INTO public.users (display_name, username, status)
SELECT 'legacy-admin', 'legacy-admin', 'active'
WHERE EXISTS (
    SELECT 1 FROM public.user_settings s WHERE btrim(coalesce(s.username, '')) = ''
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.users u WHERE u.username = 'legacy-admin'
  )
ON CONFLICT (username) DO NOTHING;

UPDATE public.user_settings s
SET user_id = (
    SELECT u.id
    FROM public.users u
    WHERE lower(u.username) = lower(btrim(s.username))
       OR (btrim(coalesce(s.username, '')) = '' AND u.username = 'legacy-admin')
    ORDER BY (u.username = btrim(s.username)) DESC, u.created_at ASC, u.id ASC
    LIMIT 1
)
WHERE s.user_id IS NULL;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.user_settings WHERE user_id IS NULL) THEN
        RAISE EXCEPTION 'user_settings rows could not be mapped to users.id';
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'user_settings_user_id_fkey'
          AND conrelid = 'public.user_settings'::regclass
    ) THEN
        ALTER TABLE ONLY public.user_settings
            ADD CONSTRAINT user_settings_user_id_fkey FOREIGN KEY (user_id)
            REFERENCES public.users(id) ON DELETE CASCADE;
    END IF;
END $$;

ALTER TABLE public.user_settings DROP CONSTRAINT IF EXISTS user_settings_pkey;
ALTER TABLE public.user_settings ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.user_settings ADD CONSTRAINT user_settings_pkey PRIMARY KEY (domain, user_id, key);

CREATE INDEX IF NOT EXISTS user_settings_domain_username_key_idx
    ON public.user_settings USING btree (domain, username, key);

ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_settings_user_policy ON public.user_settings;
CREATE POLICY user_settings_user_policy ON public.user_settings FOR ALL TO practice_manager_app
USING (
    (current_setting('app.current_role'::text, true) = 'superadmin'::text)
    OR (
        (domain)::text = current_setting('app.current_domain'::text, true)
        AND (
            user_id::text = current_setting('app.current_user_id'::text, true)
            OR (username)::text = current_setting('app.current_username'::text, true)
        )
    )
)
WITH CHECK (
    (current_setting('app.current_role'::text, true) = 'superadmin'::text)
    OR (
        (domain)::text = current_setting('app.current_domain'::text, true)
        AND (
            user_id::text = current_setting('app.current_user_id'::text, true)
            OR (username)::text = current_setting('app.current_username'::text, true)
        )
    )
);
