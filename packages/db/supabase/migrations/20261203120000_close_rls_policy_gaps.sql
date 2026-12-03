-- Close the remaining RLS audit gaps.
--
-- The identity model is global, not tenant-scoped. Login and password-reset work
-- needs access before a tenant or authenticated user exists, so its policies are
-- available only to the backend runtime role. They are deliberately not issued to
-- PUBLIC, anon, or authenticated.
--
-- `public.schema_migrations` is owner bookkeeping, never application data. It may
-- not exist on a Supabase-only branch (which records history under
-- supabase_migrations), so protect it conditionally while keeping owner migration
-- connections working.

alter table public.auth_identities enable row level security;
drop policy if exists auth_identities_service_policy on public.auth_identities;
create policy auth_identities_service_policy on public.auth_identities
    for all to practice_manager_app
    using (true)
    with check (true);

alter table public.user_credentials enable row level security;
drop policy if exists user_credentials_service_policy on public.user_credentials;
create policy user_credentials_service_policy on public.user_credentials
    for all to practice_manager_app
    using (true)
    with check (true);

alter table public.user_emails enable row level security;
drop policy if exists user_emails_service_policy on public.user_emails;
create policy user_emails_service_policy on public.user_emails
    for all to practice_manager_app
    using (true)
    with check (true);

alter table public.user_tokens enable row level security;
drop policy if exists user_tokens_service_policy on public.user_tokens;
create policy user_tokens_service_policy on public.user_tokens
    for all to practice_manager_app
    using (true)
    with check (true);

alter table public.users enable row level security;
drop policy if exists users_service_policy on public.users;
create policy users_service_policy on public.users
    for all to practice_manager_app
    using (true)
    with check (true);

do $$
begin
    if to_regclass('public.schema_migrations') is not null then
        execute 'alter table public.schema_migrations enable row level security';
        execute 'drop policy if exists schema_migrations_owner_only_policy on public.schema_migrations';
        execute 'create policy schema_migrations_owner_only_policy on public.schema_migrations
            for all to practice_manager_app
            using (false)
            with check (false)';
    end if;
end
$$;
