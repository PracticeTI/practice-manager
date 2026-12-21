-- Retire the legacy credential column on admin_users.
--
-- Passwords now live only in user_credentials. Copy any hash that has not yet
-- reached a mapped identity before dropping the column, so an admin who was not
-- backfilled cannot be locked out by the removal. The legacy admin_users username
-- lookup and ADMIN_USERNAME/ADMIN_PASSWORD break-glass are gone from the app.

INSERT INTO public.user_credentials (user_id, password_hash, updated_at)
SELECT matched.user_id, a.password_hash, NOW()
FROM public.admin_users a
JOIN LATERAL (
    SELECT u.id AS user_id
    FROM public.users u
    WHERE u.legacy_admin_user_id = a.id
       OR lower(u.username) = lower(a.username)
    ORDER BY (u.legacy_admin_user_id = a.id) DESC, u.created_at ASC, u.id ASC
    LIMIT 1
) matched ON TRUE
WHERE a.password_hash IS NOT NULL
ON CONFLICT (user_id) DO NOTHING;

ALTER TABLE public.admin_users DROP COLUMN IF EXISTS password_hash;
