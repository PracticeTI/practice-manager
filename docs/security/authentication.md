# Authentication specification

Last updated: 2026-12-23

This document describes the current authentication contract for admin accounts.

## Account identity

`users.id` is the stable account identifier. Email addresses, internal handles and provider
subjects are attributes or linked credentials; none of them is the account identity.

The identity model is:

```sql
users            (id uuid pk, display_name, status, created_at, updated_at)
user_emails      (id uuid pk, user_id fk, address, is_primary, verified_at,
                  verification_token_hash, verification_expires_at, removed_at, created_at)
user_credentials (user_id pk fk, password_hash, updated_at)
user_tokens      (id uuid pk, user_id fk, purpose, token_hash, expires_at, consumed_at, meta)
auth_identities  (id uuid pk, user_id fk, provider, provider_account_id,
                  UNIQUE (provider, provider_account_id))
```

Implementation:

- [Identity schema](../../apps/core/src/lib/identitySchema.js)
- [Identity backfill](../../apps/core/scripts/backfill-admin-users-identity.mjs)
- [Migrations](../../packages/db/supabase/migrations)

## Email and verification

`user_emails` stores each address, its primary status, verification state and removal state.
Verified addresses are unique case-insensitively.

An address change creates a pending claim:

1. The existing primary address remains active.
2. A single-use verification link is sent to the pending address.
3. The change completes only after verification.
4. The retired address is retained with `removed_at` rather than deleted.

Pending addresses cannot authenticate, receive notifications or receive password-reset links.
Retaining retired addresses prevents reassigned mailboxes from claiming an account.

Implementation: [Email changes](../../apps/core/src/lib/identityEmails.js).

## Login

`/api/auth/login` authenticates by the verified primary address in `user_emails` and the
password hash in `user_credentials`. Login is rate-limited independently by source IP and
account.

The login page accepts an email address. Internal usernames remain for routing and row-level
security compatibility; they are not login identifiers.

Implementation: [Admin login](../../apps/core/src/lib/adminLogin.js).

## Password setup and reset

Password setup and reset use purpose-specific `password_reset` or `invite` entries in
`user_tokens`. Tokens are:

- Single-use
- Stored only as hashes
- Valid for one hour
- Sent only to a verified primary address

Password setup and reset bump `users.session_version`, revoking existing sessions. A password
change from the profile page mints a replacement session for the current browser.

Implementation: [Password reset](../../apps/core/src/lib/adminPasswords.js).

## Sessions

Admin sessions are HS256 JWTs with a 24-hour lifetime. The token contains:

| Claim | Purpose |
|-------|---------|
| `sub` | Stable `users.id` identifier |
| `username` | Internal compatibility handle |
| `role` | Admin role |
| `domain` | Tenant domain |
| `sv` | Account session-generation version |

Consumers prefer `sub`. Session validation checks `sv` when the account row exists.

Implementation: [Admin sessions](../../apps/core/src/lib/adminSessions.js).

## Per-admin state

`user_settings` is keyed by `(domain, user_id, key)`. The primary predicate uses
`app.current_user_id`; the username column and predicate remain for deployment compatibility.

Implementation:

- [RLS context](../../apps/core/src/lib/postgresRlsContext.js)
- [RLS policies](../../apps/core/src/lib/rlsPolicies.js)
- [Per-admin settings](../../apps/core/src/lib/appSettings.js)

## Superadmin setup

Superadmins are real identity accounts. Initial setup uses a one-time invite/setup token rather
than a password in environment variables.

Implementation: [Superadmin seeding](../../apps/core/scripts/seed-superadmin.mjs).

## Database protection

Identity tables use row-level security and backend-runtime-role policies. Public Data API roles
cannot read or modify identity addresses or credentials.

The live backend is the source of truth for authentication policy and must enforce claims,
verification state and session revocation rather than relying on UI restrictions.

## Development sessions

Localhost and preview bypass sessions are development scaffolding. They do not create or modify
identity records and must not be treated as supported credential or identity mechanisms.
