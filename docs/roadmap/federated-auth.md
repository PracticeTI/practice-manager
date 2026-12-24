# Federated authentication roadmap

Last updated: 2026-12-23

Federated sign-in will add Google and Microsoft authentication to the current
[authentication specification](../security/authentication.md). Native email and password
authentication remains the baseline.

## Planned work

| Work | Status |
|------|--------|
| OAuth provider registry and shared start/callback routes | Planned |
| Google sign-in | Planned |
| Microsoft Entra sign-in, with optional tenant pinning | Planned |
| Safe link and unlink operations | Planned |
| Per-domain sign-in policy | Planned |
| Admin UI for linked identities and provider buttons | Planned |

## Required behavior

- The authorization flow must use provider state and PKCE.
- Provider access and refresh tokens must not be stored.
- `auth_identities` must link on the provider's stable subject, never by email alone.
- A verified-address auto-link may occur only when the provider verifies the address and the
  account already has that verified primary address.
- Linking or unlinking an identity requires re-authentication and must produce an audit record.
- The final usable credential cannot be removed.
- Domain sign-in policy must be enforced server-side on login and OAuth start routes.
- A superadmin must not be locked out by a domain sign-in policy.

## Open questions

- Which Google and Microsoft provider options belong in the shared policy and which belong in
  provider-specific configuration.
- Whether an account may hold multiple verified notification addresses.
- Whether Google Workspace hosted-domain restrictions and Microsoft tenant restrictions use the
  same per-domain policy mechanism.
- Whether multiple verification links or provider claims should trigger a provider-link review
  before an account is changed.
