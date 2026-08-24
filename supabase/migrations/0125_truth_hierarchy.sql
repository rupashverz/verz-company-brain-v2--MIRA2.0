-- 0125 — ROADMAP 16.B.4. The truth hierarchy, declared once, in a table a
-- reader consults rather than in prose thirteen files disagree about.
--
-- ── THE HIERARCHY IS ALREADY HERE. IT IS SCATTERED, AND TWO PARTS OF IT ARE
--    WRONG ─────────────────────────────────────────────────────────────────
--
-- This migration does not invent a ranking. It writes down the one the syncs
-- already implement, because a hierarchy that contradicted them would be worse
-- than none. Measured on live v2, 2026-08-24, with `scripts/truth-measure.mjs`:
--
--   * **Human-beats-sync exists FIVE times, in five shapes, with no shared
--     name.** `client_aliases` (527 rows) is consulted by both syncs before
--     their own name matching; `employees.active_locked` (0055) makes the
--     directory sync skip a row; `renewal_queue.outcome_source = 'console'`
--     (0112) makes the seeder skip one; `knowledge_documents.shared_at` is
--     kept safe by being OMITTED from the sync's upsert payload; and
--     `employee_departments.source = 'manual'` distinguishes a person's row
--     from a backfill's. Five mechanisms, one rule, nowhere stating it.
--
--   * **Nothing anywhere resolves a contradiction by overwriting a synced
--     column.** Every one of those five puts the local value SOMEWHERE ELSE —
--     a second table, a second column, a flag beside the value. That is not
--     five coincidences, it is rules S6/S7 (*a one-off fix the sync will undo
--     is not a fix*) forcing the same answer five times. So `keep_beside` is
--     the RULE and there is no `overwrite` verb in this schema at all.
--
--   * **`service_lines`'s verification layer (0005) has never held a value.**
--     `registrar_expires_at`, `tls_expires_at`, `verified_at` and
--     `verification_error` are populated on **0 of 6,221 rows**, and
--     `v_expiry_discrepancies` — the view that reads them — has **no caller in
--     the repository**. A declared hierarchy that nothing consults is the
--     `client.money` defect, and it has been sitting inside the one table this
--     item is about since migration 0005.
--
--   * **AND IT WOULD HAVE BEEN WRONG IF IT HAD.** `v_expiry_discrepancies`
--     flags `abs(expires_at - tls_expires_at) > 7` as a data-quality alarm.
--     A TLS certificate is renewed on a 90-day cycle; a hosting line is billed
--     annually. Live proof from `site_checks`, which makes the same comparison
--     in different columns: `verzdesign.com` holds `cert_valid_to` 2026-11-09
--     against `recorded_expiry` 2027-06-14 — **a 217-day gap on a correctly
--     configured site**, because `recorded_expiry` is `rows[0].expires_at`,
--     which for that domain is the **hosting** line. `seo.verzdesign.com` is
--     the same shape at 123 days. Both are recorded `finding = 'ok'`, which is
--     right by accident: the finding logic never compares those two numbers.
--
-- ── SO THE FIRST THING THIS TABLE HAS TO CARRY IS A QUALIFIER ───────────────
--
-- `service_lines.expires_at` is not one fact. It is at least three, and they
-- have three different systems of record:
--
--   line_type = 'domain'  (735 live)  the REGISTRAR decides when it lapses
--   line_type = 'ssl'     (212 live)  the CERTIFICATE decides
--   line_type = 'hosting' (1,760)     Verz's own Lark Base decides; there is
--                                     no upstream system to check against
--
-- 0005 says *"the sheet stays authoritative for billing; these exist so drift
-- is detectable"*. 0039/0040 and `lib/brain/live-check.ts` say *"the
-- certificate is the only authority on when the certificate expires"*. Read
-- side by side those look like a contradiction and they are not: **they are
-- right about different facts.** The Lark Base is the system of record for
-- what Verz BILLS; the certificate is the system of record for when the
-- CERTIFICATE expires. Neither overrides the other because they were never
-- the same value. The defect is the comparison, not the ranking — which is
-- exactly what a per-field declaration with a qualifier prevents and a
-- one-line table comment does not.
--
-- ── THE LADDER, AND THE ONE PLACE THE ROADMAP'S WORDING NEEDED A CHANGE ─────
--
-- 16.B.4 names six levels: primary system of record -> our synced database ->
-- approved document -> agent-generated knowledge -> learned experience ->
-- model inference. That ladder is kept verbatim. One thing it does not say,
-- and which the five human-beats-sync mechanisms all depend on:
--
--   **A HUMAN OBSERVATION RECORDED IN OUR OWN CONSOLE IS TIER 1, NOT TIER 2.**
--
-- It is not a copy of anything upstream; it is the original and only record of
-- something a person saw. That single sentence is why `active_locked` beats
-- the directory sync, why a `console` outcome beats a `renew_note`, and why a
-- `client_aliases` row beats name similarity — three "exceptions" that stop
-- being exceptions once the tier is right. Without it the hierarchy would rank
-- a nightly copy above the person who watched the thing happen.
--
-- ── WHAT HAPPENS WHEN A LOWER TIER CONTRADICTS A HIGHER ONE ─────────────────
--
-- Four verbs, and which one applies is decided by where the values LIVE, not
-- by preference. **There is deliberately no `overwrite`.**
--
--   defer        the lower value is not stored at all; the reader simply reads
--                the higher one. The default, and the cheapest correct answer.
--   keep_beside  both are stored, in different columns or tables, and the
--                declaration says which wins. THE RULE — all five
--                human-beats-sync mechanisms are this.
--   flag         keep_beside PLUS a named surface a human sees. Reserved for
--                the cases where the disagreement is itself the finding.
--   escalate     the two sides are the SAME RANK. Not resolvable by ranking,
--                so a resolver must return NOTHING rather than pick. 16.B.4:
--                *"two sources of equal rank disagreeing is a genuine conflict
--                and goes to a human."*
--
-- `escalate` is not hypothetical. **164 (website, line_type) groups hold two
-- or more live Lark lines whose `expires_at` disagree** — one source
-- contradicting itself, which is why `competing_origin` is allowed to equal
-- `authority_origin` and why the trigger below forces `escalate` when it does.
-- `lib/brain/corpus-expectations.ts` already implements exactly this for the
-- corpus resolver (*"returns null when there is not exactly one distinct
-- date"*, `momentum.asia`); this declares it once so the next resolver does
-- not have to rediscover it.
--
-- ── §13: IT SHIPS WITH ITS READER ───────────────────────────────────────────
--
--   lib/brain/truth-hierarchy.ts   loads this declaration and resolves a fact
--                                  from candidate values. ONE implementation,
--                                  imported by both callers below.
--   scripts/truth-measure.mjs      the de facto rules, counted against live
--                                  rows. Read-only, refuses a non-v2 project.
--   evals/truth-conflicts.mjs      exercises the resolver on REAL conflicting
--                                  rows, and fails when a declared column does
--                                  not exist.
--
-- ── `enforced_by` IS NULLABLE ON PURPOSE, AND THE NULLS ARE THE POINT ───────
--
-- A fact whose rule nothing implements gets `enforced_by = null`, and
-- `truth-measure.mjs` prints those FIRST under an UNENFORCED heading. The
-- alternative — omitting the row until something enforces it — makes the
-- declaration read as complete when it is not, which is the failure this
-- migration's own header spends four paragraphs on. **A declared hole is
-- worth more than a tidy table.**
--
-- ── RLS FROM THE FIRST LINE (0080) ──────────────────────────────────────────
--
-- Read for `authenticated`, writes service-role only. This is a declaration,
-- not operational data; it changes in a migration, not from a screen.

-- ---------------------------------------------------------------------------
-- 1. THE LADDER — six tiers, declared once
-- ---------------------------------------------------------------------------

create table if not exists truth_tiers (
  key         text primary key,
  /* 1 is the most authoritative. Ordered so a resolver compares integers and
     never string keys — a rank that reads as text sorts 'approved_document'
     above 'system_of_record', which is the ranking upside down. */
  rank        smallint not null unique check (rank between 1 and 9),
  name        text not null,
  description text not null
);

insert into truth_tiers (key, rank, name, description) values
  ('system_of_record', 1, 'Primary system of record',
   'The place the fact is created or administered, or a person who observed it directly. The registrar for a domain lapse, the certificate for its own expiry, Freshdesk for a ticket, the Lark Base for what Verz bills, and OUR OWN CONSOLE for a decision a person made here. A console observation is tier 1 because it is the original, not a copy.'),
  ('synced_record', 2, 'Our synced copy',
   'A row in this database copied from a tier-1 system by a sync, correct as of its synced_at watermark and no fresher. Everything in clients, websites, service_lines, maintenance_plans and tickets is this.'),
  ('approved_document', 3, 'Approved document',
   'An SOP or policy document a human approved, ingested into knowledge_documents. Authoritative about PROCEDURE; never about the value of a record.'),
  ('agent_knowledge', 4, 'Derived by us',
   'Something WE concluded and wrote down rather than copied: ticket synthesis, synthesis candidates, and every heuristic inside a sync script — name similarity, the family cascade, a domain read out of a description. Reviewable, and outranked by any record it was derived from. The ladder had no rung for a sync''s own guesswork until this item; it needs one, because ranking a heuristic level with the record it guessed from is how three of eight "confident" merges were wrong.'),
  ('learned_experience', 5, 'Learned experience',
   'A pattern accumulated from past answers and signals (learning_signals). Evidence about what usually happens, never evidence about this row.'),
  ('model_inference', 6, 'Model inference',
   'The model said so and nothing else did. The floor. A tier-6 value may be spoken but must never be stored as a fact.')
on conflict (key) do update
  set rank = excluded.rank, name = excluded.name, description = excluded.description;

comment on table truth_tiers is
  '16.B.4. The truth hierarchy, declared once. Lower rank wins. Tier 1 includes a human observation recorded in our own console: it is an original record, not a copy, which is why active_locked, a console renewal outcome and a client_aliases row all outrank the sync that would otherwise overwrite them.';

-- ---------------------------------------------------------------------------
-- 2. THE ORIGINS — every place a value in this database can have come from
-- ---------------------------------------------------------------------------
--
-- An origin is not a connection. Five of them ARE connections and carry the
-- FK; `console_observation`, `agent_synthesis`, `learned_signal` and
-- `model_inference` are not external systems and never will be. Registrar
-- lookups have no connection row yet either — nothing performs them (see
-- `enforced_by` below), and inventing a connection for a sync that does not
-- exist would put a row in the console's health screen that can never be
-- green.

create table if not exists truth_origins (
  key            text primary key,
  tier_key       text not null references truth_tiers(key) on delete restrict,
  /* Set when this origin is an external system the Brain reads. NULL for the
     four that are not — a console entry, an agent, a learned signal, a model. */
  connection_key text references connections(key) on delete restrict,
  name           text not null,
  description    text not null
);

insert into truth_origins (key, tier_key, connection_key, name, description) values
  ('lark_base', 'system_of_record', 'lark', 'Lark renewals Base',
   'Verz staff maintain it by hand and invoice from it. For hosting, CDN and the renewal note there is no upstream system to check against: this IS the record.'),
  ('laravel_portal', 'system_of_record', 'laravel', 'Laravel maintenance portal',
   'Where maintenance contracts, contracted hours and project managers are administered.'),
  ('freshdesk', 'system_of_record', 'freshdesk', 'Freshdesk',
   'Where a ticket exists. Its own updated_at is the only authority on when the ticket last changed.'),
  ('lark_directory', 'system_of_record', 'lark_directory', 'Lark staff directory',
   'Who works here. Authoritative in both directions for presence — never for role, which is a decision made here.'),
  ('tls_certificate', 'system_of_record', 'live_checks', 'The TLS certificate on the wire',
   'The only authority on when the certificate expires. Read from the socket, never inferred.'),
  ('registrar', 'system_of_record', null, 'The domain registrar (RDAP)',
   'The only authority on when a domain lapses. NOTHING PERFORMS THIS LOOKUP TODAY: service_lines.registrar_expires_at is populated on 0 of 6,221 rows. Declared so the hole is visible rather than absent.'),
  ('console_observation', 'system_of_record', null, 'A person, in our console',
   'A decision or observation recorded here by a named human. Tier 1 because it is the original record, not a copy — this is the rank that makes active_locked, a console renewal outcome and a client_aliases row outrank a nightly sync.'),
  ('brain_sync', 'synced_record', null, 'This database, via a sync',
   'Our copy of a tier-1 fact, as of synced_at. The origin of nearly every value a tool returns, and the origin named by competing_origin whenever the losing value is one a sync wrote into our own column.'),
  ('sync_inference', 'agent_knowledge', null, 'A heuristic inside a sync script',
   'Name similarity, the Lark family cascade, a domain parsed out of a free-text description. Not a copy of anything: a guess we made and then stored, which is why a recorded human decision outranks it and why the merge checkpoints exist.'),
  ('lark_wiki', 'approved_document', 'lark_wiki', 'Lark Wiki SOP library',
   'Approved procedure. Outranks anything an agent or a model concluded about how work is done; never outranks a record about what a client actually has.'),
  ('agent_synthesis', 'agent_knowledge', null, 'An agent, writing something down',
   'ticket_synthesis and synthesis_candidates. Reviewable, and outranked by every record it was derived from.'),
  ('learned_signal', 'learned_experience', null, 'Accumulated signals',
   'learning_signals. Evidence about what usually happens; never evidence about the row in front of you.'),
  ('model_inference', 'model_inference', null, 'The model',
   'No record supports it. May be spoken, must never be stored as a fact.')
on conflict (key) do update
  set tier_key       = excluded.tier_key,
      connection_key = excluded.connection_key,
      name           = excluded.name,
      description    = excluded.description;

create index if not exists idx_truth_origins_tier on truth_origins (tier_key);

comment on table truth_origins is
  '16.B.4. Every place a value in this database can have come from, each carrying its tier. Five carry a connections FK; console_observation, agent_synthesis, learned_signal and model_inference are not external systems. registrar carries no connection because nothing performs the lookup — the row exists so the gap is declared rather than silently absent.';

-- ---------------------------------------------------------------------------
-- 3. THE FACTS — per field, which origin wins, and what happens if another
--    one disagrees
-- ---------------------------------------------------------------------------

create table if not exists truth_facts (
  /* Where WE store it. `entity` is a table (or a view), `field` a column. */
  entity    text not null,
  field     text not null,

  /* THE COLUMN THIS TABLE EXISTS FOR.
     `service_lines.expires_at` is three facts with three systems of record,
     separated by line_type, and comparing the hosting one against a
     certificate is the 217-day false alarm in this migration's header.
     '*' means the rule holds for every row. Anything else is a predicate
     stated in the same words the data uses, e.g. "line_type=ssl". */
  qualifier text not null default '*',

  authority_origin text not null references truth_origins(key) on delete restrict,

  /* WHERE THE LOSING VALUE IN OUR DATABASE CAME FROM — not the upstream system
     it ultimately descends from. For a column a sync wrote, that is
     `brain_sync`; for a guess a sync made, `sync_inference`; for one source
     disagreeing with itself, the source again. Getting this wrong is easy and
     the trigger below catches it: naming `lark_directory` rather than
     `brain_sync` as what a console decision beats would make both sides tier 1
     and demand escalation for a case the code settles cleanly.
     NULL when nothing competing is held at all. */
  competing_origin text references truth_origins(key) on delete restrict,

  /* Where the competing value — OR the marker that protects the winner — is
     kept. `employees.active_locked` and `renewal_queue.outcome_source` are
     markers rather than second values, and they are how the tier-1 decision
     survives the next sync, so they belong here. Required whenever anything is
     kept: "we keep it beside" with nowhere named is a rule nobody can follow. */
  stored_at text,

  /*  defer        the lower value is not stored; read the higher one
      keep_beside  both stored, in different places, higher one wins
      flag         keep_beside plus a named surface a human sees
      escalate     equal rank — resolve to NOTHING and tell a human
     There is no `overwrite`, deliberately: rules S6/S7. */
  contradiction text not null default 'defer'
    check (contradiction in ('defer', 'keep_beside', 'flag', 'escalate')),

  /* The view, column or script where a human sees the disagreement. Required
     for `flag`, because a flag nobody can see is not a flag. */
  surfaced_by text,

  /* WHY. Not decoration — every rule here was derived from a measurement or an
     incident, and the next person needs the reason to know when it stops
     applying. */
  rationale text not null,

  /* The file that implements this rule today, or NULL when NOTHING DOES.
     truth-measure.mjs prints the NULLs first. A declaration that hides its own
     holes is the client.money defect wearing a table. */
  enforced_by text,

  created_at timestamptz not null default now(),

  primary key (entity, field, qualifier),

  /* Keeping a value beside means naming where it is kept. */
  constraint truth_facts_keep_beside_is_located
    check (contradiction not in ('keep_beside', 'flag')
           or (stored_at is not null and competing_origin is not null)),

  /* A flag nobody sees is not a flag. */
  constraint truth_facts_flag_is_surfaced
    check (contradiction <> 'flag' or surfaced_by is not null),

  /* Escalation needs something to escalate against. */
  constraint truth_facts_escalate_has_a_second_side
    check (contradiction <> 'escalate' or competing_origin is not null),

  /* `defer` means nothing competing is stored. If a value IS stored somewhere,
     the rule is keep_beside or flag, not defer — otherwise a reader is told to
     ignore a column that exists and holds data. */
  constraint truth_facts_defer_stores_nothing
    check (contradiction <> 'defer' or stored_at is null)
);

create index if not exists idx_truth_facts_authority on truth_facts (authority_origin);
create index if not exists idx_truth_facts_unenforced on truth_facts (entity) where enforced_by is null;

-- ---------------------------------------------------------------------------
-- 3a. EQUAL RANK MUST ESCALATE — enforced, not remembered
-- ---------------------------------------------------------------------------
--
-- A CHECK constraint cannot join to truth_origins, and this is precisely the
-- rule most worth enforcing: 16.B.4's own second sentence. Written as a
-- trigger rather than a note, for the reason this repo keeps relearning —
-- a rule written down is not a rule enforced.

create or replace function truth_facts_equal_rank_escalates()
returns trigger
language plpgsql
as $$
declare
  a_rank smallint;
  b_rank smallint;
begin
  if new.competing_origin is null then
    return new;
  end if;

  select t.rank into a_rank
    from truth_origins o join truth_tiers t on t.key = o.tier_key
   where o.key = new.authority_origin;

  select t.rank into b_rank
    from truth_origins o join truth_tiers t on t.key = o.tier_key
   where o.key = new.competing_origin;

  if a_rank = b_rank and new.contradiction <> 'escalate' then
    raise exception
      'truth_facts %.%[%]: authority_origin (%) and competing_origin (%) are both tier rank % — equal rank is not resolvable by ranking, so contradiction must be ''escalate'', not ''%''',
      new.entity, new.field, new.qualifier,
      new.authority_origin, new.competing_origin, a_rank, new.contradiction;
  end if;

  if a_rank > b_rank then
    raise exception
      'truth_facts %.%[%]: competing_origin (% rank %) OUTRANKS authority_origin (% rank %). Swap them, or the declaration says the loser wins',
      new.entity, new.field, new.qualifier,
      new.competing_origin, b_rank, new.authority_origin, a_rank;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_truth_facts_equal_rank on truth_facts;
create trigger trg_truth_facts_equal_rank
  before insert or update on truth_facts
  for each row execute function truth_facts_equal_rank_escalates();

-- ---------------------------------------------------------------------------
-- 4. THE DECLARATION ITSELF
-- ---------------------------------------------------------------------------
--
-- Every row below was derived from a measurement or from an incident this
-- repository already paid for. Counts are from live v2 on 2026-08-24.

insert into truth_facts
  (entity, field, qualifier, authority_origin, competing_origin, stored_at,
   contradiction, surfaced_by, rationale, enforced_by)
values

-- ── EXPIRY: THREE FACTS, THREE SYSTEMS OF RECORD ───────────────────────────
  ('service_lines', 'expires_at', 'line_type=ssl',
   'tls_certificate', 'brain_sync', 'service_lines.expires_at',
   'flag', 'site_checks.finding',
   'The certificate is the only authority on when the certificate expires (0039, lib/brain/live-check.ts). 212 live ssl lines carry a date a person typed and a sync copied here; the socket carries the real one. Keep both — the typed date is what Verz BILLS and a client conversation needs both numbers — and flag the gap. Unlike hosting, these two SHOULD agree: a gap means somebody renewed without recording it, or the certificate on the wire is not the one that was bought.',
   'scripts/check-live-vs-records.mjs'),

  ('service_lines', 'expires_at', 'line_type=domain',
   'registrar', 'brain_sync', 'service_lines.expires_at',
   'flag', 'v_expiry_discrepancies',
   'The registrar decides when a domain lapses; 735 live domain lines hold a typed date instead. UNENFORCED AND SAYING SO: registrar_expires_at is populated on 0 of 6,221 rows and v_expiry_discrepancies has no caller in the repository. This row is the hole, declared.',
   null),

  ('service_lines', 'expires_at', 'line_type=hosting',
   'lark_base', 'lark_base', 'service_lines.expires_at',
   'escalate', null,
   'THERE IS NO UPSTREAM SYSTEM. Verz operates the hosting and bills annually from this Base, so the Base is the system of record and a certificate is NOT a second opinion about it — comparing them produced a 217-day false gap on verzdesign.com. The only real conflict is the Base disagreeing with itself: 164 (website, line_type) groups hold two or more live lines with different expires_at. Equal rank, so a resolver returns nothing.',
   'lib/brain/truth-hierarchy.ts'),

  ('service_lines', 'tls_expires_at', '*',
   'tls_certificate', null, null,
   'defer', null,
   'Observed, never typed. Deliberately NOT compared against expires_at across all line types — that comparison is the 90-day certificate against the annual invoice, and v_expiry_discrepancies makes it at a 7-day threshold. Populated on 0 of 6,221 rows.',
   null),

  ('service_lines', 'registrar_expires_at', '*',
   'registrar', null, null,
   'defer', null,
   'Observed, never typed. Populated on 0 of 6,221 rows: nothing performs an RDAP lookup.',
   null),

-- ── THE FIVE HUMAN-BEATS-SYNC MECHANISMS, UNDER ONE RULE ───────────────────
  ('renewal_queue', 'outcome', '*',
   'console_observation', 'brain_sync', 'renewal_queue.outcome_source',
   'keep_beside', null,
   'A person who watched a renewal happen is tier 1; renew_note copied forward into service_lines by a sync is tier 2. The seeder skips any row whose outcome_source is console rather than overwriting it, and never writes back to service_lines at all (S6/S7). Live: 94 outcomes from lark_note, 0 from console — the rule is implemented and NOT YET EXERCISED by real data, which is what it says here rather than being counted as a pass.',
   'scripts/renewal-seed.mjs'),

  ('employees', 'active', '*',
   'console_observation', 'brain_sync', 'employees.active_locked',
   'keep_beside', null,
   'The Lark directory is authoritative for presence in BOTH directions until an administrator overrides it by hand; then active_locked is set and the nightly sync leaves the row alone (0055). Without it an admin deactivating someone at 10am finds them back at 2am. Live: 0 employees carry active_locked — implemented and unexercised.',
   'scripts/sync-lark-users.mjs'),

  ('clients', 'id', 'resolved from a name',
   'console_observation', 'sync_inference', 'client_aliases',
   'keep_beside', null,
   'A recorded alias is a verified human merge decision and outranks the sync''s own name-similarity fallback; both syncs consult it BEFORE matching. 527 rows. Without it every merge undid itself on the next run — "Agnes" came straight back. THE ONE OF THE FIVE THAT IS ACTIVELY EXERCISED, and the one with a known stale set: 20 aliases route a name to a survivor that a LATER human decision (the bundle split) moved that company away from. Two tier-1 decisions, and nothing here records which came second.',
   'scripts/sync-laravel.mjs, scripts/sync-lark.mjs'),

  ('knowledge_documents', 'shared_at', '*',
   'console_observation', null, null,
   'defer', null,
   'Publication company-wide is a human act with an author, and the Lark Wiki holds no such value at all — so there is nothing to keep beside. Protected by OMISSION rather than by a check: PostgREST upserts only the columns named in the payload, so sync-lark-wiki.mjs leaves shared_at out entirely. Adding it to the payload would unshare every SOP on the next run, which makes this the most fragile rule in the table and the reason it is written down.',
   'scripts/sync-lark-wiki.mjs'),

  ('employee_departments', 'department_key', '*',
   'console_observation', 'sync_inference', 'employee_departments.source',
   'keep_beside', null,
   'source = manual marks a row a person set; role_backfill is a heuristic (a department guessed from a role) and lark_directory is a copy. 0123 cited 0055 explicitly when it was written, which is this same rule found for the sixth time.',
   'supabase/migrations/0123_department_ownership.sql'),

-- ── SOURCE TIMESTAMPS: TWO CLOCKS, ONE ROW ─────────────────────────────────
  ('tickets', 'source_updated_at', '*',
   'freshdesk', 'brain_sync', 'tickets.updated_at',
   'keep_beside', null,
   'trg_set_updated_at fires BEFORE UPDATE and overwrites updated_at with now(), so the column has always meant "when WE last wrote this row" and Freshdesk''s own timestamp was discarded on arrival. 0056 gave the source''s clock its own column instead of removing the trigger — "when did we last write this" is what updated_at means on every table here. Compare as INSTANTS: Postgres returns +00:00 where Freshdesk sends Z.',
   'scripts/sync-freshdesk.mjs'),

-- ── CONTRACTED HOURS: ONE SOURCE, THREE OF ITS OWN COLUMNS ─────────────────
  ('maintenance_plans', 'man_hours', '*',
   'laravel_portal', 'laravel_portal', 'maintenance_plans.used_man_hours + bal_man_hours',
   'escalate', null,
   'used + bal = man_hours is an EMPTINESS DETECTOR, not an integrity check. Live: 3,220 plans carry contracted hours, 2,066 have any usage logged at all, and only 3 of those genuinely disagree — Fixwerks, Ledgen, Love for Craft. Both figures are tier 1 from the same portal, independently editable, so no ranking can settle them: it is three named rows for a human, not a class of defect. The other 1,154 are not drift, they are absence.',
   'lib/brain/hours-tracking.ts'),

-- ── IDENTITY: WHAT THE SYNCS ALREADY DO, WRITTEN DOWN ──────────────────────
  ('websites', 'domain', '*',
   'brain_sync', null, null,
   'defer', null,
   'A GENERATED column over canonical_domain(primary_url), so no read path can forget to normalise and no application copy can drift from it. The JS twin in scripts/canonical-domain.mjs is proven equal by scripts/check-domain-parity.mjs on every real row — a second implementation kept honest by a checker, which is the only acceptable form of a second implementation.',
   'supabase/migrations/0012_canonical_domain_function.sql'),

  ('service_lines', 'client_id', '*',
   'lark_base', 'sync_inference', 'service_lines.lark_parent_record_id',
   'keep_beside', null,
   'A line follows its own WEBSITE''s owner, not its Lark family''s. The website link is EVIDENCE from the Base (tier 1); "therefore it belongs to the family root''s client" is an INFERENCE we make (tier 4). The parent id is kept, because it is real data and the inference drawn from it is what was wrong: the bundle split made one family mean several clients, and the family cascade put 138 lines back on the wrong client in a single evening (rule S6).',
   'scripts/sync-lark.mjs'),

  ('contacts', 'email', '*',
   'laravel_portal', 'lark_base', 'contacts.email',
   'escalate', null,
   'A CONTACT IS IDENTIFIED BY EMAIL, NEVER BY NAME. Both syncs write contacts and both are skip-if-exists, but THEY USE DIFFERENT IDENTITY KEYS: sync-laravel keys on client_id:email, sync-lark on client_id:(email|full_name|phone). The same person can pass one dedupe and fail the other. Equal rank, genuinely unresolved, and named here rather than settled by fiat.',
   null),

-- ── GRADING: A PAST ANSWER IS NOT A TRUTH ──────────────────────────────────
  ('corpus_expectations', 'assertion', '*',
   'console_observation', 'model_inference', 'corpus_expectations.baseline_answer',
   'keep_beside', null,
   'A human grade (5 rows) states what must be true and is cited; a prior_run baseline (71 rows) is literally what the MODEL said last time — tier 6 — and can never produce a pass. counts_as_correctness is GENERATED so no query can sum one into a pass rate by forgetting to filter. The whole distance of this table, tier 1 against tier 6, in two rows of one table; treating them alike is how a suite certifies a regression as correct.',
   'supabase/migrations/0105_golden_corpus.sql'),

-- ── THE FLOOR ──────────────────────────────────────────────────────────────
  ('ai_conversations', 'answer', '*',
   'model_inference', null, null,
   'defer', null,
   'An answer with no record behind it is tier 6. It may be spoken and must never be stored as a fact about a client. 0092 dropped ai_conversations.confidence for the adjacent reason: a confidence number with no definition is a tier-6 value wearing a measurement.',
   'lib/brain/reasoner.ts')

on conflict (entity, field, qualifier) do update
  set authority_origin = excluded.authority_origin,
      competing_origin = excluded.competing_origin,
      stored_at        = excluded.stored_at,
      contradiction    = excluded.contradiction,
      surfaced_by      = excluded.surfaced_by,
      rationale        = excluded.rationale,
      enforced_by      = excluded.enforced_by;

comment on table truth_facts is
  '16.B.4. For one fact, which origin wins and why. Keyed (entity, field, qualifier) because service_lines.expires_at is THREE facts with three systems of record and comparing the hosting one against a TLS certificate produced a 217-day false gap on verzdesign.com. enforced_by is NULL where nothing implements the rule, and truth-measure.mjs prints those first.';

comment on column truth_facts.qualifier is
  'The predicate that narrows the rule to a subset of rows, in the data''s own words (e.g. line_type=ssl). ''*'' means every row. This column is what separates a domain lapse, a certificate expiry and a hosting invoice — three facts that shared one column and one wrong comparison.';

comment on column truth_facts.contradiction is
  'defer / keep_beside / flag / escalate. There is deliberately no ''overwrite'': rules S6/S7 — a one-off fix the sync will undo is not a fix, so every local value in this repo lives BESIDE the synced one rather than on top of it. keep_beside is the rule; escalate is reserved for equal rank and resolves to nothing.';

comment on column truth_facts.enforced_by is
  'The file implementing this rule today, or NULL when nothing does. The NULLs are the deliverable as much as the rows: a declaration that omits its unimplemented rules reads as complete, which is the client.money defect in a new table.';

-- ---------------------------------------------------------------------------
-- 5. THE READERS — SQL side
-- ---------------------------------------------------------------------------

create or replace view v_truth_hierarchy as
select
  f.entity,
  f.field,
  f.qualifier,
  f.authority_origin,
  ao.name                  as authority_name,
  at.key                   as authority_tier,
  at.rank                  as authority_rank,
  f.competing_origin,
  co.name                  as competing_name,
  ct.key                   as competing_tier,
  ct.rank                  as competing_rank,
  (f.competing_origin is not null and ct.rank = at.rank) as same_rank,
  f.stored_at,
  f.contradiction,
  f.surfaced_by,
  f.enforced_by,
  (f.enforced_by is null)  as unenforced,
  f.rationale
from truth_facts f
join truth_origins ao on ao.key = f.authority_origin
join truth_tiers   at on at.key = ao.tier_key
left join truth_origins co on co.key = f.competing_origin
left join truth_tiers   ct on ct.key = co.tier_key
order by at.rank, f.entity, f.field, f.qualifier;

comment on view v_truth_hierarchy is
  '16.B.4. The declaration, flattened, with tiers and ranks resolved. `same_rank` is the escalate condition made visible; `unenforced` is the hole count.';

/**
 * Which origin wins for one fact, resolved through the ladder.
 *
 * Qualifier matching is EXACT and falls back to '*', in that order — the same
 * shape as the reader in lib/brain/truth-hierarchy.ts, and deliberately not a
 * pattern match: a rule that fires on a qualifier nobody wrote is a rule
 * nobody can predict.
 *
 * STABLE search_path and no SECURITY DEFINER — it reads three declaration
 * tables and needs no privilege it does not already have (0120).
 */
create or replace function truth_authority(p_entity text, p_field text, p_qualifier text default '*')
returns table (
  entity           text,
  field            text,
  qualifier        text,
  authority_origin text,
  authority_tier   text,
  authority_rank   smallint,
  competing_origin text,
  competing_rank   smallint,
  same_rank        boolean,
  contradiction    text,
  stored_at        text,
  surfaced_by      text,
  enforced_by      text,
  rationale        text
)
language sql
stable
set search_path = public
as $$
  select v.entity, v.field, v.qualifier,
         v.authority_origin, v.authority_tier, v.authority_rank,
         v.competing_origin, v.competing_rank, v.same_rank,
         v.contradiction, v.stored_at, v.surfaced_by, v.enforced_by, v.rationale
    from v_truth_hierarchy v
   where v.entity = p_entity
     and v.field  = p_field
     and v.qualifier in (p_qualifier, '*')
   order by (v.qualifier = p_qualifier) desc
   limit 1;
$$;

comment on function truth_authority(text, text, text) is
  '16.B.4. For one fact, which source is authoritative. Exact qualifier first, then the ''*'' rule. Returns NO ROW for an undeclared fact — never a guess: inventing the rule at read time is what this item exists to stop.';

-- ---------------------------------------------------------------------------
-- 6. RLS — on from the first line (0080)
-- ---------------------------------------------------------------------------

alter table truth_tiers   enable row level security;
alter table truth_origins enable row level security;
alter table truth_facts   enable row level security;

drop policy if exists "truth_tiers readable by authenticated" on truth_tiers;
create policy "truth_tiers readable by authenticated"
  on truth_tiers for select to authenticated using (true);

drop policy if exists "truth_origins readable by authenticated" on truth_origins;
create policy "truth_origins readable by authenticated"
  on truth_origins for select to authenticated using (true);

drop policy if exists "truth_facts readable by authenticated" on truth_facts;
create policy "truth_facts readable by authenticated"
  on truth_facts for select to authenticated using (true);

-- 0116/0120: the anon role executes nothing here.
revoke execute on function truth_authority(text, text, text) from anon;
revoke execute on function truth_facts_equal_rank_escalates() from anon;
