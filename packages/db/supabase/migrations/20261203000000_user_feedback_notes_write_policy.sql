-- Notes are written by superadmins and read by the domain that submitted the feedback.
--
-- 20261202043000 created `user_feedback_notes` with the tenant-scoped `FOR ALL` policy the
-- other feedback tables use. That let any domain admin's runtime-role session insert a note
-- straight through the database. A note is the team's reply on a submission, so the write
-- side is narrowed here while reads stay tenant-scoped — that is what lets the submitting
-- domain see the answer. `apps/core/src/lib/rlsPolicies.js` builds the same set for
-- `npm run db:prepare`, so a prepared database and a branch agree.
--
-- Policies are replaced, never added to: RLS ORs every applicable policy, so leaving the old
-- permissive one in place would keep the write path open.

alter table public.user_feedback_notes enable row level security;

drop policy if exists user_feedback_notes_domain_policy on public.user_feedback_notes;
drop policy if exists user_feedback_notes_rls_policy on public.user_feedback_notes;
drop policy if exists user_feedback_notes_access_policy on public.user_feedback_notes;
drop policy if exists user_feedback_notes_read_policy on public.user_feedback_notes;
drop policy if exists user_feedback_notes_insert_policy on public.user_feedback_notes;
drop policy if exists user_feedback_notes_update_policy on public.user_feedback_notes;
drop policy if exists user_feedback_notes_delete_policy on public.user_feedback_notes;

create policy user_feedback_notes_read_policy on public.user_feedback_notes
    for select to practice_manager_app
    using (
        current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true)
    );

create policy user_feedback_notes_insert_policy on public.user_feedback_notes
    for insert to practice_manager_app
    with check (current_setting('app.current_role', true) = 'superadmin');

create policy user_feedback_notes_update_policy on public.user_feedback_notes
    for update to practice_manager_app
    using (current_setting('app.current_role', true) = 'superadmin')
    with check (current_setting('app.current_role', true) = 'superadmin');

create policy user_feedback_notes_delete_policy on public.user_feedback_notes
    for delete to practice_manager_app
    using (current_setting('app.current_role', true) = 'superadmin');
