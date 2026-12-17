-- Session generation for admin tokens.
--
-- Password reset and password change increment this value; verifyAdminToken
-- rejects tokens whose `sv` claim no longer matches, which revokes every
-- outstanding session for the account without a server-side session store.
-- Tokens minted before this column existed carry no `sv` claim and are treated
-- as version 1, so the migration does not force-expire existing sessions.

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1;
