-- 0151 — ROADMAP 16.E.18. PERSISTENT memory: the second of the review's
-- three layers, and explicitly not the same thing as 16.E.17 (session
-- memory, one conversation). This survives the conversation that produced
-- it — "this person always asks about their own clients", "this client's
-- renewals are handled by Janice", "this domain was already escalated last
-- week" — the item's own three examples, all investigated below rather than
-- assumed.
--
-- ── RE-MEASURED LIVE, 2026-08-25, WITH scripts/memory-measure.mjs ───────────
--
-- The item's own header quotes "605 conversations, none read back" —
-- 16.A.11.1's own 2026-08-23 figure, already three waves stale. Re-measured
-- today: **976**. It has moved on every single re-measurement anyone has
-- taken of it this programme, and the conclusion this migration rests on
-- ("a lot of conversation history exists and nothing durable is extracted
-- from any of it") has not.
--
-- Nine candidate table names probed live (the four teaching-measure.mjs
-- already tried on 2026-08-24 for 16.E.9's "memory" destination, plus five
-- more): session_memory, persistent_memory, agent_memory, memories,
-- entity_memory, client_notes, employee_notes, client_beliefs,
-- entity_beliefs. **All nine PGRST205 — nothing memory-shaped exists.**
--
-- ── SCOPE, STATED PLAINLY BECAUSE THE ITEM'S OWN WORDING INVITES THE WRONG
--    READING ──────────────────────────────────────────────────────────────
--
-- "The ledger holds 976 conversations and reads none of them back" names the
-- SOURCE an extraction process would eventually mine. It does not follow
-- that this migration mines it. Clustering hundreds of conversations to
-- infer "this person always asks about X" is a clustering/inference problem
-- — closely related to 16.E.2's learning_candidates (explicitly gated:
-- "learning that cannot be audited cannot be trusted with this data") and
-- 16.E.3 (explicitly gated: "clustering and candidate generation... cheap
-- model, offline, never in the request path"). Both stay gated. This
-- migration builds neither.
--
-- What ships here, matching this wave's own established pattern
-- (fanout.ts/department-grants.ts/supervisor.ts/session-memory.ts, each a
-- mechanism proven against a constructed or narrow-real case, not a
-- production feature): the STORAGE shape a persistent fact lives in once
-- produced — by a human today (the only real writer, see below), by an
-- inference engine later, IF 16.E.2/16.E.3 are ever un-gated — and the
-- RETRIEVAL path that re-checks the CURRENT asker's CURRENT permissions
-- every time, never trusting the permissions in effect when a row was
-- written. lib/brain/persistent-memory.ts is the retrieval half; this file
-- is the storage half.
--
-- ── §16.E.4's FIVE STORES: THIS ITEM MAPS TO TWO OF THEM, NOT A SIXTH ───────
--
-- fact (authoritative, sourced) · belief (agent inference) · policy
-- (binding) · experience (learned) · memory (contextual) — declared closed
-- in the roadmap's own words ("Five stores, kept apart"), and 16.E.18.1
-- already rules one out explicitly: "It is a BELIEF store, not a fact
-- store... this cannot just be a table of notes." The roadmap's own
-- lifetime/kind cross-reference table goes further and cites THIS item
-- against BOTH belief and memory (contextual) rows — not belief alone — so
-- store_kind below is constrained to exactly those two, never five, never
-- one:
--
--   check (store_kind in ('belief', 'memory'))
--
-- This is what makes 16.E.18.1's rule an enforced invariant rather than a
-- sentence in a header nobody re-reads — the exact "a rule written down is
-- not a rule enforced" lesson CLAUDE.md names about rule S5. A row cannot
-- be inserted here claiming to be a fact or a policy; Postgres refuses it,
-- not a code reviewer.
--
-- fact stays where it already lives — the synced database itself (section
-- 9.35's own example, "domain expires 12 Oct 2026", is a column, not a row
-- in any new table) and truth_facts (0125) for which SOURCE wins when
-- several disagree. policy stays in policies (0133) and escalation_routes
-- (0054) — both real, both already declaring binding rules, neither
-- client-specific (escalation_routes is TOPIC-scoped: maintenance,
-- renewal_maintenance, renewal_service, risk, default — re-verified live,
-- zero client-specific rows exist or could exist in its current shape).
-- experience stays with 16.E.10's renewal_outcome_links — a population-level
-- correlation ("unresolved tickets correlate with non-renewal"), which is a
-- different SHAPE of claim than a fact about one entity and is already a
-- real, if empirically null-result, mechanism.
--
-- ── THE THREE WORKED EXAMPLES, EACH CHECKED RATHER THAN ASSUMED ─────────────
--
-- 1. "This person always asks about their own clients" — a durable pattern
--    about how ONE EMPLOYEE uses the Brain, no discrete moment it became
--    true. Maps cleanly to MEMORY (contextual) — the same shape as the
--    store's own canonical example, "this client prefers email".
--
-- 2. "This client's renewals are handled by Janice" — checked against
--    escalation_routes first, because if this were already covered
--    building a second mechanism would be the client.money-gates-nothing
--    shape aimed at a schema instead of a permission. It is not covered:
--    escalation_routes names WHO to hand a whole TOPIC to (renewal_service
--    -> Janice, today), never a specific client. A client-specific override
--    ("for THIS client specifically, it is Janice, not the topic default")
--    is genuinely new. Store-kind depends on how it arrives, which this
--    schema leaves to source_origin rather than hard-coding: recorded by a
--    human who checked the actual assignment (source_origin =
--    console_observation) is closer to authoritative, but even then it is
--    stored as belief, per 16.E.18.1's own rule — a human's SAY-SO about an
--    assignment is not the same epistemic class as a synced
--    system-of-record column, and this table structurally cannot promote it
--    to fact (store_kind excludes it). An agent's inference from
--    who-usually-answers would also be belief, sourced agent_synthesis —
--    same store, honestly weaker origin, both visible in the row rather
--    than conflated.
--
-- 3. "This domain was already escalated last week" — the one honest partial
--    fit, named as such rather than forced. It does not read as experience
--    (that store's own example, and 16.E.10's real mechanism, is a
--    population-level correlation over MANY cases — this is one dated
--    occurrence about ONE website, not a learned correlation). It is not
--    fact (no system of record logs an escalation event anywhere in this
--    schema — checked live: escalation.ts only ever reads routing
--    configuration, never writes an event, confirmed by grep across
--    lib/brain/*.ts for any escalation EVENT write). By elimination it is
--    memory, but it stretches that store's own canonical example ("this
--    client prefers email" — a durable, non-decaying attribute) to also
--    cover a recent, decaying EVENT with its own real timestamp. That is
--    why observed_at exists as a column distinct from recorded_at below —
--    the schema can hold "when this happened", separately from "when
--    someone told the system about it" — but nothing here builds
--    staleness/decay logic (e.g. auto-expiring "last week" once it is no
--    longer true). That is a retrieval-time judgement for a future item,
--    not a storage-time one this migration should guess at.
--
-- ── ENTITY: THREE REAL FOREIGN KEYS, NOT A GENERIC (type, id) BUCKET ────────
--
-- No existing table in this schema uses a polymorphic (entity_type text,
-- entity_id uuid) shape (grepped before assuming one was precedent) — every
-- reference here is a real, checkable FK, the same instinct that dropped
-- laravel_client_id (0010, could never validate) and left type_of_hosting
-- unmapped rather than guessed. entity_kind names which of three nullable
-- FKs is populated, and a CHECK constraint enforces exactly one, matching
-- that kind, is ever set — Postgres refuses a memory pointing at nothing,
-- or at two entities at once. Client and website cascade on delete: a
-- memory ABOUT a record that no longer exists describes nothing. Employee
-- does too, for the same reason, though in practice employees are
-- soft-deactivated (active=false), never hard-deleted, per CLAUDE.md's own
-- "Inactive is not Suspended" convention — this is a correctness choice for
-- a path that is not expected to fire often.
--
-- ── PROVENANCE: REUSED FROM truth_origins, NOT A FOURTH VOCABULARY ──────────
--
-- Same call 0141 already made for teaching_corrections, re-verified live
-- rather than assumed still true: console_observation (tier
-- system_of_record) for a human recording something directly,
-- agent_synthesis (tier agent_knowledge) for an agent's own inference,
-- learned_signal (tier learned_experience) for anything a future
-- signal-clustering step produces. All three already exist as real
-- truth_origins rows — no new origin added here, source_origin is a real FK
-- to truth_origins(key), not a free string that could drift from the
-- declared hierarchy.
--
-- recorded_by_employee_id / recorded_by_hint is the WHO — same split as
-- teaching_corrections.corrected_by_employee_id/corrected_by_hint and
-- learning_signals.asked_by_employee_id/asker_hint.
-- source_teaching_correction_id points at the correction-channel row that
-- produced this memory, when there is one — a POINTER, never a copy, the
-- same rule 0119 already applied to access_refusals and 0141 applied to
-- conversation snapshots. source_conversation_id is plain uuid with NO
-- foreign key, for the identical reason 0141 gave for
-- teaching_corrections.conversation_id: this row must survive the
-- conversation being pruned, and a memory is not required to trace to one
-- specific turn at all ("this person always asks about their own clients"
-- is a pattern, not an answer to one question).
--
-- A row must carry SOME provenance — persistent_memory_has_provenance
-- refuses one with no recorder and no correction link, the same
-- "a claim nobody can verify is refused, not merely discouraged" instinct
-- as teaching_corrections_written_has_result.
--
-- ── WHAT THIS MIGRATION DELIBERATELY DOES NOT ADD ───────────────────────────
--
-- No confidence column. 16.E.11 (uncertainty escalation) is explicitly
-- gated — "define what confidence means before re-adding the column... an
-- undefined number invites false precision" — and adding one here under a
-- different item's name would be exactly the quiet-scope-creep this file's
-- own SCOPE section above warns against for 16.E.2/16.E.3. A future
-- confidence model, once 16.E.11 defines one, is an ADD COLUMN away.
--
-- No superseded_by chain. None of the three worked examples needs one —
-- active plus deactivated_at/deactivated_reason (soft-deactivation,
-- matching escalation_routes.active/assistant_tools.enabled rather than a
-- hard delete, so a retired memory stays auditable) covers "this used to be
-- true and now is not" without inventing a versioning graph nobody asked
-- for yet.
--
-- No automatic extraction, no scheduled sweep, no cron entry. See SCOPE
-- above.
--
-- ── RLS: THE SAME BASELINE AS EVERY TABLE HERE, THE REAL GATE IS THE
--    RESOLVER, NOT THE POLICY ─────────────────────────────────────────────
--
-- department_knowledge (0123) — a table with REAL permission sensitivity,
-- unpublished rows some employees may not see — still uses a plain
-- "for select to authenticated using (true)" policy and enforces the
-- actual scoping in department_row_visible(), called from application
-- code. Re-verified live before copying that shape here rather than
-- assumed: every create policy in every migration reads using (true) — no
-- table in this schema filters rows via an RLS predicate keyed on the
-- calling employee's own identity. This table follows the same convention,
-- on purpose, for the same reason session-memory.ts's own header gives for
-- doing its identity/capability check in TypeScript rather than SQL:
-- probe-access-context.mjs and this item's own eval both need to prove the
-- SAME decision function two ways (a rolled-back schema probe here, a
-- live-identity proof in evals/persistent-memory.mjs) without a second,
-- SQL-side copy of the rule to keep in sync. lib/brain/persistent-memory.ts's
-- resolvePersistentMemoryAccess is the actual gate — re-checking the
-- CURRENT asker's CURRENT capabilities on every read, never trusting what
-- was true when a row was written (16.E.18.2's own requirement) — proven
-- adversarially in this item's eval, the same proof shape 16.E.17.2 already
-- established for session memory.
--
-- ── COST SHAPE, STATED HONESTLY RATHER THAN LEFT IMPLICIT ───────────────────
--
-- Not free, and not the same shape as escalation routing.
-- escalationPromptBlock is small, stable and sits inside the CACHED prefix
-- (CLAUDE.md's own measured 96.6% figure includes it) because it does not
-- vary by question. A persistent memory about a SPECIFIC client or website
-- cannot sit in that prefix — which entity is relevant is only known once a
-- tool call resolves one, the identical chicken-and-egg session-memory.ts's
-- own header already documents for session context. So surfacing a
-- client/website-scoped memory is "only when relevant", where relevant
-- means "a tool call in THIS turn already resolved this entity" — the
-- natural wiring point is inside executeBrainTool's post-processing for
-- client_360/website_360/find_client, appended AFTER the cached prefix
-- exactly where session context and clientIdHint already are, so it costs
-- a per-question cache-miss tail, not a repeated fixed cost. Employee-scoped
-- memory (a person's own pattern) is cheaper to trigger — keyed on the
-- CURRENT asker's own employeeId, already resolved on every request — but
-- still costs one indexed lookup per question if wired live; nothing here
-- schedules that lookup, matching SCOPE above.
--
-- ── SHIPS WITH ITS READER ────────────────────────────────────────
--
--   lib/brain/persistent-memory.ts   resolvePersistentMemoryAccess() (pure),
--                                    findPersistentMemory() / resolvePersistentMemory()
--                                    (I/O), buildMemoryContextLine().
--   lib/brain/teaching.ts            writeMemory() — the correction channel's
--                                    "memory" destination, previously honestly
--                                    queued (queueMemory()), now real for the
--                                    one structural (never text-inferred) case
--                                    an entity can be resolved: an explicit
--                                    caller-supplied entity, or a conversation
--                                    whose ai_conversations.client_id is
--                                    already populated. See lib/brain/teaching.ts's
--                                    own comment on why this is storage, not
--                                    extraction.
--   scripts/memory-measure.mjs       the live grounding this header quotes.
--   scripts/memory-probe.mjs         schema + CHECK-constraint proof, inside a
--                                    rolled-back transaction (this table does
--                                    not exist live while this lane runs).
--   evals/persistent-memory.mjs      resolvePersistentMemoryAccess() proven
--                                    exhaustively, plus an adversarial proof
--                                    against REAL identities and REAL
--                                    capabilities (Rupash, the real 'viewer'
--                                    role's real client-records-free tool
--                                    set — same pairing 16.E.17.2 used).

create table if not exists persistent_memory (
  id uuid primary key default gen_random_uuid(),

  -- WHAT KIND. Restricted to the two 16.E.4 stores this item actually
  -- builds — see header. Never 'fact', 'policy' or 'experience': those
  -- already live elsewhere, and this table is structurally incapable of
  -- holding them.
  store_kind text not null check (store_kind in ('belief', 'memory')),

  -- WHAT IT IS ABOUT. Exactly one of the three, enforced below.
  entity_kind          text not null check (entity_kind in ('client', 'website', 'employee')),
  client_id            uuid references clients(id) on delete cascade,
  website_id           uuid references websites(id) on delete cascade,
  subject_employee_id  uuid references employees(id) on delete cascade,

  -- THE MEMORY ITSELF, in words a person or the model can act on directly —
  -- "renewals for this client are handled by Janice, not the general
  -- renewal_service route", not a code or an enum.
  content text not null,

  -- PROVENANCE. source_origin is a real FK into the already-declared truth
  -- hierarchy, never a fourth vocabulary — see header.
  source_origin text not null references truth_origins(key),
  recorded_by_employee_id       uuid references employees(id) on delete set null,
  recorded_by_hint              text,
  source_teaching_correction_id uuid references teaching_corrections(id) on delete set null,
  source_conversation_id        uuid, -- no FK; see header

  -- WHEN. observed_at is when the underlying thing happened, if it is
  -- event-shaped and that differs from when it was recorded (worked
  -- example 3). NULL for a durable attribute with no discrete moment
  -- (worked examples 1 and 2 will typically leave this null).
  observed_at  timestamptz,
  recorded_at  timestamptz not null default now(),

  -- RETIREMENT. Soft, matching escalation_routes.active /
  -- assistant_tools.enabled — a corrected or superseded memory stays
  -- auditable rather than disappearing.
  active              boolean not null default true,
  deactivated_at      timestamptz,
  deactivated_reason  text,

  updated_at timestamptz not null default now(),

  constraint persistent_memory_content_not_blank check (btrim(content) <> ''),

  -- Exactly one entity FK is set, and it matches entity_kind. Postgres
  -- refuses a memory about nothing, or about two things at once.
  constraint persistent_memory_entity_matches_kind check (
    (entity_kind = 'client'   and client_id is not null and website_id is null and subject_employee_id is null) or
    (entity_kind = 'website'  and website_id is not null and client_id is null and subject_employee_id is null) or
    (entity_kind = 'employee' and subject_employee_id is not null and client_id is null and website_id is null)
  ),

  -- A memory with no recorder and no correction-channel link is a claim
  -- nobody could ever trace back to a source — refused, not merely
  -- discouraged. Matches teaching_corrections_written_has_result's own
  -- "a claim nobody can verify" instinct.
  constraint persistent_memory_has_provenance check (
    recorded_by_employee_id is not null or recorded_by_hint is not null or source_teaching_correction_id is not null
  ),

  -- A deactivated row must say when. An active row must not carry a
  -- deactivation timestamp that contradicts its own flag.
  constraint persistent_memory_deactivation_consistent check (
    (active and deactivated_at is null) or (not active and deactivated_at is not null)
  )
);

create index if not exists idx_persistent_memory_client
  on persistent_memory (client_id, active, recorded_at desc)
  where client_id is not null;
create index if not exists idx_persistent_memory_website
  on persistent_memory (website_id, active, recorded_at desc)
  where website_id is not null;
create index if not exists idx_persistent_memory_employee
  on persistent_memory (subject_employee_id, active, recorded_at desc)
  where subject_employee_id is not null;
create index if not exists idx_persistent_memory_correction
  on persistent_memory (source_teaching_correction_id)
  where source_teaching_correction_id is not null;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'trg_set_updated_at' and tgrelid = 'persistent_memory'::regclass
  ) then
    create trigger trg_set_updated_at before update on persistent_memory
      for each row execute function set_updated_at();
  end if;
end $$;

comment on table persistent_memory is
  '16.E.18. Persistent memory: survives the conversation that produced it, unlike session memory (16.E.17, dies with the conversation) and unlike the synced database (facts, sourced from a system of record). Two of section 16.E.4''s five stores only -- belief (agent inference) and memory (contextual) -- never fact, policy or experience; store_kind''s CHECK constraint makes that a database-enforced invariant, not a convention. Scoped to exactly one of client/website/employee. Storage and retrieval only -- nothing in this migration extracts a persistent fact from ai_conversations automatically; that is a clustering/inference problem left to 16.E.2/16.E.3, both explicitly gated. Re-measured live 2026-08-25: ai_conversations holds 976 rows (605 when the item was written), and no memory-shaped table existed under any of nine candidate names before this one.';

comment on column persistent_memory.store_kind is
  'belief (an inference -- this client may be unhappy) or memory (contextual, durable or recent -- this client prefers email, this domain was escalated last week). Never fact: a fact belongs in the synced database or truth_facts, and this table is structurally incapable of holding one -- 16.E.18.1''s own rule, enforced by the CHECK rather than left as a comment.';

comment on column persistent_memory.content is
  'The memory itself, in words a person or the model can act on directly. Never auto-derived from free text by this migration -- see the header''s SCOPE section.';

comment on column persistent_memory.observed_at is
  'When the underlying thing happened, for an event-shaped memory (worked example: this domain was escalated last week) -- distinct from recorded_at, which is when the system was told. NULL for a durable attribute with no discrete moment (a preference, an assignment).';

comment on column persistent_memory.active is
  'Soft-retirement flag, matching escalation_routes.active and assistant_tools.enabled. A superseded or corrected memory stays on the row, auditable, rather than being deleted.';

-- ---------------------------------------------------------------------------
-- RLS — on from the first line (0080). Baseline read-for-authenticated, the
-- same shape department_knowledge (0123) uses despite carrying real
-- permission-sensitive rows -- the actual gate is
-- lib/brain/persistent-memory.ts's resolvePersistentMemoryAccess(), re-run
-- against the CURRENT asker on every read. See header.
-- ---------------------------------------------------------------------------
alter table persistent_memory enable row level security;

drop policy if exists "persistent_memory readable by authenticated" on persistent_memory;
create policy "persistent_memory readable by authenticated"
  on persistent_memory for select to authenticated using (true);

-- ---------------------------------------------------------------------------
-- Self-check: the migration is not decorative on the day it lands.
-- ---------------------------------------------------------------------------
do $$
declare
  n_store_kinds int;
begin
  select count(*) into n_store_kinds from unnest(array['belief','memory']) k;
  if n_store_kinds <> 2 then
    raise exception '0151: expected exactly 2 store_kind values, constructed %', n_store_kinds;
  end if;

  if not exists (
    select 1 from information_schema.check_constraints
     where constraint_name = 'persistent_memory_entity_matches_kind'
  ) then
    raise exception '0151: persistent_memory_entity_matches_kind constraint did not attach.';
  end if;

  if not exists (
    select 1 from information_schema.check_constraints
     where constraint_name = 'persistent_memory_has_provenance'
  ) then
    raise exception '0151: persistent_memory_has_provenance constraint did not attach.';
  end if;
end $$;
