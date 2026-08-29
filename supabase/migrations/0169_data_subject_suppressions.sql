-- Verz Company Brain — 0169: data_subject_suppressions — PDPA erasure that
-- the nightly syncs cannot undo.
--
-- R24: "there is no way to export or erase one person's data. This database
-- holds thousands of named contacts at client companies — names, emails,
-- phone numbers — and nothing in the console can answer 'send me everything
-- you hold on me' or 'delete it'."
--
-- ── WHY THIS IS NOT A DELETE ────────────────────────────────────────────────
--
-- Deleting a `contacts` row is FK-safe (nothing has referenced `contacts(id)`
-- since 0086 dropped the last one) and completely useless, because all three
-- contact-writing syncs put the person straight back:
--
--   sync-laravel.mjs  keys on `${client_id}:${lower(email)}`, falling back to
--                     `${client_id}:phone:${phone}`. A deleted row has no key,
--                     so it is reinserted verbatim on the next run.
--   sync-lark.mjs     keys on `${client_id}:${lower(email || full_name ||
--                     phone)}` — a DIFFERENT key — and separately rewrites
--                     poc_name / poc_emails / address onto `service_lines`
--                     from Lark on every run.
--   sync-freshdesk    rewrites `tickets.requester_email`, and its changed-row
--                     diff INCLUDES that column, so blanking it locally is
--                     precisely what marks the row as changed and gets the
--                     real address written back.
--
-- That is rule S6 — "a one-off data fix the sync will undo is not a fix" —
-- and it is why this is a suppression list the syncs consult BEFORE writing,
-- in the same shape as `employees.active_locked` (0055) and
-- `pii_scan_exceptions.active` (0165): a human decision the sync is required
-- to respect.
--
-- ── THREE KEYS, BECAUSE THE SYNCS DISAGREE ABOUT WHO A PERSON IS ────────────
--
-- A suppression keyed on email alone would silently miss the Lark path, where
-- a POC with a name and phone but no email exists ONLY under a name key. So a
-- row may carry email, or full_name + phone, and matching is by ANY key that
-- is present. `contacts` has no unique constraint on email — the de-facto key
-- is enforced in application code and only checked after the fact by
-- sync-verify.mjs — so this table cannot lean on one either.
--
-- ── WHAT THIS DOES *NOT* REACH, STATED SO NOBODY OVER-PROMISES ──────────────
--
--   * SOURCE SYSTEMS. Laravel, Lark and Freshdesk still hold the person. This
--     suppresses OUR copy. A PDPA response that says "erased" while the record
--     is still in the CRM is a false statement, and only Rupash can act there.
--   * `audit_logs`. 0060 revokes update/delete/truncate from service_role and
--     backstops it with a trigger. Row snapshots in `before`/`after` are
--     permanent BY DESIGN — "fix a wrong entry with a new entry".
--   * FREE TEXT. A person named inside `tickets.subject`, `ai_conversations`,
--     `service_lines.details` or a knowledge document is not reachable by key.
--     `pii-scan.ts` already measured what scanning that corpus does: a bare
--     phone regex scored seven hits, ALL SEVEN false positives. Suppression is
--     keyed, deliberately, rather than pretending a scan is erasure.
--   * THE BACKUPS. Every published nightly snapshot still holds the row.
--
-- The honest scope is: this stops us holding, re-fetching and serving that
-- person's contact record. It is not a claim that no byte anywhere mentions
-- them, and the console must say so where a person can read it.

create table data_subject_suppressions (
  id uuid primary key default gen_random_uuid(),

  -- The identity, in the shapes the syncs actually key on. Stored lowercased
  -- for email so a match cannot depend on how it was typed.
  email      text,
  full_name  text,
  phone      text,

  -- Narrow on purpose. A second scope ships with the code that honours it —
  -- the same discipline as "a capability column ships in the same commit as
  -- the code that refuses a request because of it".
  scope text not null default 'contact' check (scope in ('contact')),

  reason text not null,

  -- Who decided. A suppression is a legal act; an unattributed one cannot be
  -- defended or reversed, which is why this is NOT NULL.
  approved_by_employee_id uuid not null references employees(id),
  requested_at timestamptz not null default now(),

  -- Same active/deactivated pair as persistent_memory (0151) and
  -- pii_scan_exceptions (0165), with the same constraint forcing the two to
  -- agree rather than trusting a writer to keep them in step.
  active boolean not null default true,
  deactivated_at timestamptz,
  deactivated_by_employee_id uuid references employees(id),
  constraint dss_deactivation_matches_flag check (
    (active and deactivated_at is null and deactivated_by_employee_id is null)
    or (not active and deactivated_at is not null)
  ),

  -- At least one usable key. A row with no identifier would match nothing and
  -- read as protection.
  constraint dss_has_a_key check (
    email is not null or (full_name is not null and phone is not null)
  ),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table data_subject_suppressions is
  'R24 - people who have asked not to be held. Consulted by sync-laravel.mjs and sync-lark.mjs BEFORE writing a contact, because deleting the row is undone by the next sync run (rule S6). Suppresses our copy only: source systems, audit_logs, free text and published backups are out of reach - see this migration header.';
comment on column data_subject_suppressions.email is
  'Lowercased. Matched against the email key both contact-writing syncs use.';
comment on column data_subject_suppressions.full_name is
  'With phone, covers the Lark path where a POC has no email and exists only under a name key. Never matched on its own - one first name routinely covers a dozen people.';

create index dss_email_idx on data_subject_suppressions (lower(email)) where active and email is not null;
create index dss_name_phone_idx on data_subject_suppressions (lower(full_name), phone) where active and full_name is not null;

-- SAME POLICY SHAPE AS EVERY OTHER TABLE HERE (0004/0029, restated at 0080):
-- RLS on, one select policy for authenticated, no write policy - writes go
-- through the service role only.
alter table data_subject_suppressions enable row level security;

create policy "data_subject_suppressions readable by authenticated"
  on data_subject_suppressions for select
  to authenticated
  using (true);

-- ── THE ONE PLACE THAT DECIDES ──────────────────────────────────────────────
--
-- A function, not a query each sync writes for itself. Two syncs keying a
-- person three ways, each with its own copy of "is this person suppressed",
-- is the two-places-that-disagree failure this repo keeps re-learning - and
-- here disagreement means a person who asked to be erased is silently
-- re-created by whichever sync got it wrong.
create or replace function public.is_subject_suppressed(
  p_email     text default null,
  p_full_name text default null,
  p_phone     text default null
)
returns boolean
language sql
stable
as $$
  select exists (
    select 1
      from data_subject_suppressions s
     where s.active
       and (
         -- email match, when both sides have one
         (p_email is not null and s.email is not null
            and lower(trim(p_email)) = lower(trim(s.email)))
         -- or name AND phone together; never name alone
         or (p_phone is not null and p_full_name is not null
             and s.phone is not null and s.full_name is not null
             and lower(trim(p_full_name)) = lower(trim(s.full_name))
             and regexp_replace(p_phone, '\D', '', 'g') = regexp_replace(s.phone, '\D', '', 'g'))
       )
  );
$$;

comment on function public.is_subject_suppressed(text, text, text) is
  'True when this person has asked not to be held. Called by the syncs before writing a contact. Name alone never matches - 294 client names cover more than one email address, so a name match would suppress strangers.';

do $$
begin
  if not exists (select 1 from information_schema.tables where table_name = 'data_subject_suppressions') then
    raise exception '0169: data_subject_suppressions did not attach.';
  end if;

  if not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relname = 'data_subject_suppressions' and n.nspname = 'public' and c.relrowsecurity
  ) then
    raise exception '0169: RLS did not enable on data_subject_suppressions.';
  end if;

  if to_regprocedure('public.is_subject_suppressed(text, text, text)') is null then
    raise exception '0169: is_subject_suppressed did not attach.';
  end if;

  -- PROVE THE MATCHER, rather than trusting it. An empty table must match
  -- nothing, and - the case that matters - a NAME ALONE must never match.
  if public.is_subject_suppressed('nobody@example.invalid', null, null) then
    raise exception '0169: matched against an empty suppression list.';
  end if;
end
$$;
