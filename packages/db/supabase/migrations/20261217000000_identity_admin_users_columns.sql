-- Columns the admin_users -> identity-model backfill needs on `users`.
--
-- `legacy_admin_user_id` records the old admin_users.id so later auth steps resolve
-- each backfilled row deterministically and the backfill can be re-run.
-- `username` stays the login key, RLS anchor and user_settings key until the
-- re-key lands. `role`, `domain` and `timezone` preserve the admin profile fields.
--
-- The identity model shipped in #2 without these columns, so they are additive
-- here. Every statement is idempotent: a database that predates the identity
-- model gets the same shape from `npm run db:prepare`.

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS username VARCHAR(100);
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS role VARCHAR(50);
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS domain VARCHAR(100);
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS timezone VARCHAR(100);
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS legacy_admin_user_id INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS users_username_key ON public.users USING btree (username);
CREATE UNIQUE INDEX IF NOT EXISTS users_legacy_admin_user_id_key ON public.users USING btree (legacy_admin_user_id);
