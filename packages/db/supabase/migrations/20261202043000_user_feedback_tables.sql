-- User feedback, the passages a submission quotes, and the triage thread.
--
-- Feedback is tenant-scoped: `domain` carries the same predicate as the patient records, so a
-- domain admin sees their tenant's feedback and a superadmin sees every tenant's. There is no
-- policy for anonymous or public callers, and none is expected: feedback is only submitted by a
-- signed-in admin. `username` is the JWT claim that identifies them today; `user_id` links to
-- the identity model once auth reads `users`, so the attribution does not need a later backfill.
--
-- A highlighted passage lives in `user_feedback_selections`, one row per selection, because one
-- submission can quote several passages. `selection_anchor` holds the relocatable selector —
-- exact quote, prefix/suffix, start/end offsets, heading path and the source's hash — so a
-- reader can re-find the passage after the report was edited. `selection_text` keeps the quote
-- itself so a triage list renders without re-reading the report. Both carry clinical text
-- lifted out of a report: do not log them, and do not send them to a third party.
--
-- `attachments` is a JSON array of storage descriptors (`id`, `name`, `mimeType`, `size`, `url`)
-- for screenshots submitted with the feedback. `metadata` holds non-queryable context such as
-- the app version, user agent and viewport.
--
-- Retention is 90 days from arrival: `expires_at` defaults to `now() + interval '90 days'`, and
-- `npm run purge:user-feedback` hard-deletes expired rows (selections and notes cascade). Rows
-- soft-deleted through `deleted_at` stay until then, so triage history survives a mistaken delete.
--
-- Readers: `/api/admin/feedback` lists one domain and inserts one submission plus its selections
-- in one transaction, and `/api/settings/feedback` reads every domain as a superadmin session.
-- That cross-tenant read is why `domain` is a first-class column on all three tables rather than
-- being derived from a parent record.

create table if not exists public.user_feedback (
    id              uuid         primary key default gen_random_uuid(),
    domain          varchar(100) not null,
    user_id         uuid         references public.users(id) on delete set null,
    username        varchar(100) not null,
    category        varchar(32)  not null default 'general'
        check (category in ('general', 'bug', 'idea', 'praise', 'content')),
    body            text         not null
        check (char_length(btrim(body)) between 1 and 10000),
    status          varchar(24)  not null default 'new'
        check (status in ('new', 'triaged', 'planned', 'in_progress', 'resolved', 'closed')),
    resolution_note text,
    external_ref    text,
    attachments     jsonb        not null default '[]'::jsonb
        check (jsonb_typeof(attachments) = 'array'),
    page_path       text,
    metadata        jsonb        not null default '{}'::jsonb
        check (jsonb_typeof(metadata) = 'object'),
    created_at      timestamptz  not null default now(),
    updated_at      timestamptz  not null default now(),
    resolved_at     timestamptz,
    deleted_at      timestamptz,
    expires_at      timestamptz  not null default (now() + interval '90 days'),
    -- Redundant with the primary key, but it lets the child tables carry `domain`
    -- with a foreign key that pins it to the parent's tenant. Neither table can then
    -- be given a domain that disagrees with the submission it belongs to.
    unique (id, domain)
);

create table if not exists public.user_feedback_selections (
    id               uuid         primary key default gen_random_uuid(),
    feedback_id      uuid         not null,
    domain           varchar(100) not null,
    position         integer      not null
        check (position >= 0),
    target_type      varchar(32)  not null
        check (target_type in ('patient_report', 'report_draft', 'transcript_summary',
                               'patient_transcription', 'assistant_message', 'page', 'other')),
    target_id        text,
    target_field     varchar(64),
    selection_text   text         not null
        check (char_length(btrim(selection_text)) between 1 and 20000),
    selection_anchor jsonb        not null
        check (jsonb_typeof(selection_anchor) = 'object'),
    created_at       timestamptz  not null default now(),
    unique (feedback_id, position),
    foreign key (feedback_id, domain)
        references public.user_feedback (id, domain) on delete cascade
);

create table if not exists public.user_feedback_notes (
    id              uuid         primary key default gen_random_uuid(),
    feedback_id     uuid         not null,
    domain          varchar(100) not null,
    author_username varchar(100) not null,
    body            text         not null
        check (char_length(btrim(body)) between 1 and 10000),
    created_at      timestamptz  not null default now(),
    foreign key (feedback_id, domain)
        references public.user_feedback (id, domain) on delete cascade
);

create index if not exists user_feedback_domain_created_idx
    on public.user_feedback (domain, created_at desc);

create index if not exists user_feedback_domain_status_idx
    on public.user_feedback (domain, status, created_at desc);

create index if not exists user_feedback_user_idx
    on public.user_feedback (user_id)
    where user_id is not null;

-- The retention purge deletes by this column rather than `created_at`, so an operator
-- can extend or shorten one submission's window without touching when it arrived.
create index if not exists user_feedback_expires_idx
    on public.user_feedback (expires_at);

create index if not exists user_feedback_selections_feedback_idx
    on public.user_feedback_selections (feedback_id, position);

-- "What feedback is attached to this report?" reads by target, not by submission.
create index if not exists user_feedback_selections_target_idx
    on public.user_feedback_selections (domain, target_type, target_id)
    where target_id is not null;

create index if not exists user_feedback_notes_feedback_idx
    on public.user_feedback_notes (feedback_id, created_at);

alter table public.user_feedback enable row level security;
alter table public.user_feedback_selections enable row level security;
alter table public.user_feedback_notes enable row level security;

drop policy if exists user_feedback_domain_policy on public.user_feedback;
create policy user_feedback_domain_policy on public.user_feedback
    for all to practice_manager_app
    using (current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true))
    with check (current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true));

drop policy if exists user_feedback_selections_domain_policy on public.user_feedback_selections;
create policy user_feedback_selections_domain_policy on public.user_feedback_selections
    for all to practice_manager_app
    using (current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true))
    with check (current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true));

drop policy if exists user_feedback_notes_domain_policy on public.user_feedback_notes;
create policy user_feedback_notes_domain_policy on public.user_feedback_notes
    for all to practice_manager_app
    using (current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true))
    with check (current_setting('app.current_role', true) = 'superadmin'
        or domain = current_setting('app.current_domain', true));

grant select, insert, update, delete on table public.user_feedback to practice_manager_app;
grant select, insert, update, delete on table public.user_feedback_selections to practice_manager_app;
grant select, insert, update, delete on table public.user_feedback_notes to practice_manager_app;
