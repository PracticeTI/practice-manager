-- Feedback submissions are created and read by their domain, but managed by superadmins.
--
-- 20261202043000 created `user_feedback` with the tenant-scoped `FOR ALL` policy the other
-- tenant tables use. That let any domain admin's runtime-role session update or delete its
-- tenant's submissions straight through the database. Submitting feedback is still a tenant
-- action (`POST /api/admin/feedback` runs domain-bound), but editing the body/status or
-- deleting a submission is superadmin-only (`PATCH`/`DELETE /api/settings/feedback/[id]`).
-- `apps/core/src/lib/rlsPolicies.js` builds the same set for `npm run db:prepare`, so a
-- prepared database and a branch agree.
--
-- Policies are replaced, never added to: RLS ORs every applicable policy, so leaving the old
-- permissive one in place would keep the write path open.

alter table public.user_feedback enable row level security;

drop policy if exists user_feedback_domain_policy on public.user_feedback;
drop policy if exists dev_allow_all_user_feedback on public.user_feedback;
drop policy if exists user_feedback_rls_policy on public.user_feedback;
drop policy if exists user_feedback_access_policy on public.user_feedback;
drop policy if exists user_feedback_read_policy on public.user_feedback;
drop policy if exists user_feedback_insert_policy on public.user_feedback;
drop policy if exists user_feedback_update_policy on public.user_feedback;
drop policy if exists user_feedback_delete_policy on public.user_feedback;

create policy user_feedback_read_policy on public.user_feedback
    for select to practice_manager_app
    using (
        current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true)
    );

create policy user_feedback_insert_policy on public.user_feedback
    for insert to practice_manager_app
    with check (
        current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true)
    );

create policy user_feedback_update_policy on public.user_feedback
    for update to practice_manager_app
    using (current_setting('app.current_role', true) = 'superadmin')
    with check (current_setting('app.current_role', true) = 'superadmin');

create policy user_feedback_delete_policy on public.user_feedback
    for delete to practice_manager_app
    using (current_setting('app.current_role', true) = 'superadmin');
