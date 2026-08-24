-- 0115 — ROADMAP 16.A.5. The answer cache, keyed on the normalised question
--
-- RENUMBERED from 0111 on 2026-08-24, and the reason is a lesson worth keeping.
-- 0111 was RESERVED for this lane while it worked, and 0114 was written and
-- APPLIED first by another. Supabase then refused this file outright: "local
-- migration files to be inserted before the last migration on remote". So
-- reserving a number is not enough — a reservation holds the NAME, and what the
-- CLI enforces is the ORDER. CLAUDE.md warns that migration numbers are a
-- shared namespace; this is the second half of that: a reserved-but-unwritten
-- number becomes unusable the moment a higher one is applied. Renumbering is
-- cheap, which is the same conclusion 0059 reached for the collision case.
-- PLUS the asker's capability set.
--
-- ── THE MEASUREMENT THE DESIGN IS BUILT ON ──────────────────────────────────
--
-- `node scripts/cache-measure.mjs`, live v2, 2026-08-24:
--
--     737 conversations, 155 distinct normalised questions, 4.75x repeat
--     73.6% machine · 17.7% eval · 8.7% human
--     126 active people, 112 of them on `staff`
--     `staff` holds: client.records, knowledge, renewals, tickets
--     `staff` does NOT hold: client.money
--     9 active people hold client.money (8 maintenance + 1 super admin)
--     ONLY 4 DISTINCT CAPABILITY FINGERPRINTS across all 126
--
-- The item says "3.3x repeat rate measured". It is 4.75x. The item is
-- understated, not wrong.
--
-- ── WHY THE CAPABILITY SET IS IN THE KEY, PROVEN FROM THE LEDGER ────────────
--
-- Redaction here happens on the TOOL RESULT before the model sees it
-- (`lib/brain/redact.ts`). The stored answer is therefore already
-- post-redaction PROSE, and there is no second redaction pass available on a
-- cache hit — re-redacting English means pattern-matching numbers out of a
-- sentence, which is the guessing game the field-level design exists to avoid.
--
-- So an entry may only ever be served back to the rights it was computed under.
--
-- This is not a hypothetical. Replaying `ai_conversations` through a
-- question-only key: **10 distinct questions were asked under more than one
-- capability fingerprint, and 3 of those cross the money boundary.** Two of the
-- three are explicitly commercial:
--
--     "For beautylanguage.com - what is their contract value, and how many
--      service credit hours remain?"                        3 fingerprints
--     "What is the contract value and price of the maintenance plan for
--      Sree Narayana Mission..."                            2 fingerprints
--
-- On 2026-08-24, 16.A.9 found `expiring_services` and `expiring_maintenance`
-- returning `price` and `maintenance_value` to all 112 non-Money staff. That
-- leak needed a tool call to happen. A question-only cache reproduces it with
-- **no tool call at all**: one Money-capable ask, and the priced prose is then
-- served from a table until it expires.
--
-- ── AND THE COST OF DOING IT SAFELY IS 2.6 PERCENTAGE POINTS ────────────────
--
-- Replayed both ways over the same 737 asks:
--
--     question-only key                155 keys, 79.0% hit  (unsafe)
--     question + capability set        174 keys, 76.4% hit  (this)
--
-- Nineteen extra rows and 2.6pp. The reason it is that cheap is the fingerprint
-- count: 126 people hold **four** distinct capability sets, not 126. Keying on
-- rights multiplies the table by the number of RIGHTS, never by the number of
-- people — which is why keying on `employee_id` would have been the design that
-- destroys the cache, and keying on `role_key` would have been the one that
-- silently serves yesterday's rights after an edit at /admin/roles.
--
-- ── WHAT IS NOT CACHED, AND WHY EACH EXCLUSION IS ARGUED ────────────────────
--
-- The reader that enforces all of this is `lib/brain/answer-cache.ts`
-- (`cacheEligibility`), not this file — a CHECK constraint cannot see a tool
-- trace. This header records the reasoning so the two cannot drift apart
-- silently.
--
--   SERVICE CALLERS — neither read nor write. Decisive and structural: the ask
--   route passes `capabilities: undefined` for a service caller, and
--   `!capabilities || capabilities.has("client.money")` in tools.ts means that
--   value is "apply NO redaction". A service-caller answer is unredacted prose.
--   There is no capability fingerprint under which it is safe to hand to a
--   person, and an unredacted answer canonicalising to the empty capability
--   list would produce the SAME key as the most restricted asker in the
--   building. That is 73.6% of today's traffic deliberately given up.
--
--   source = 'eval' — never, in either direction. `evals/corpus-run.mjs` exists
--   to answer "did answers get worse after a component swap". A cached answer
--   written before the swap would report PASS for a reasoner that was never
--   invoked — a green run over a NOT_EXERCISED suite, which is precisely the
--   verdict 0105 added a third enum value to prevent. Caching our own eval
--   suite makes the suite measure the cache.
--
--   TIME-RELATIVE TOOLS — `expiring_services`, `expiring_maintenance`,
--   `live_site_check`. A TTL does not rescue these and it is worth being exact
--   about why: their answer is not merely AGEING, it is computed against a
--   window that MOVES. "What expires in the next 7 days" asked on Monday and on
--   Thursday is the same normalised question with two different correct
--   answers, and no TTL shorter than the window is a cache. `live_site_check`
--   says it in its own tool description: "AS IT IS RIGHT NOW".
--
--   ZERO-ROW TURNS — `resultRows = 0` on an `ok` call is this system's known
--   dead-end signal, already surfaced at /admin/platform/quality. 0105's header
--   carries the worked example: conversation 71bfc46c is MIRA saying no client
--   named CareCorner exists, and the client exists. Freezing a dead end serves
--   the bug instantly to everyone for the life of the entry.
--
--   ZERO-TOOL TURNS — an answer with no successful tool call has no grounding
--   in the database. It is the cheapest kind to reproduce and the likeliest to
--   be wrong; storing it multiplies its reach.
--
--   ERRORED TURNS and EMPTY ANSWERS — nothing to serve.
--
-- ── THE TTL IS A CEILING, NOT THE MECHANISM ────────────────────────────────
--
-- The tool gate above prevents WRONG answers. The TTL bounds STALE ones, and it
-- is computed in Postgres, never in JavaScript — `answer_cache_expiry()` below:
--
--     least( now() + 6 hours , next 00:00 Asia/Singapore )
--
-- The MIDNIGHT bound is not a round number. Every day-count in this schema —
-- `days_until_expiry`, `days_until_end`, `contract_status`, `lifecycle` — is
-- computed against `(now() at time zone 'Asia/Singapore')::date`, pinned there
-- by 0025 after `current_date` (a UTC session date) reported "expires today"
-- for a domain that had expired yesterday, for eight hours every morning. An
-- entry that survives Singapore midnight is an entry whose answer changed while
-- it sat still. And computing that bound in JS would rebuild the exact bug 0025
-- fixed, in a second place.
--
-- The SIX-HOUR bound covers the sources that change INTRA-day: Freshdesk is a
-- push source (its webhook writes tickets in real time) and `client_360`
-- returns recent tickets, so an entry written at 09:00 must not still be
-- serving at 20:00.
--
-- ── WHAT HAPPENS WHEN SOMEBODY'S CAPABILITIES CHANGE ────────────────────────
--
-- Nothing needs to happen, and that is the payoff rather than an omission.
-- The rights are IN the key, so the moment `employee_capabilities()` returns a
-- different list, that person computes different keys and stops reaching their
-- old entries. A promotion costs one model call; a demotion moves them onto the
-- narrower fingerprint's entries, which are correctly redacted for it.
--
-- The same holds one level up: an edit to `role_capabilities` at /admin/roles
-- changes every holder's RESOLVED list, so the fingerprint moves for all of
-- them at once. This is the reason the key carries the capability LIST and not
-- the role name — a role-keyed cache would keep serving yesterday's rights
-- under today's role, with nothing on screen to say so.
--
-- What is genuinely NOT covered by any data-derived field is a change in what a
-- capability MEANS: `MONEY_FIELDS` gaining a column, or `stripDeep` learning a
-- new shape. That is a code change. Two levers exist for it, both deliberate:
-- `key_version` (bump it and every old entry orphans itself with no DELETE) and
-- `answer_cache_purge()`. And the TTL bounds the worst case at six hours
-- regardless of whether anyone remembers either.
--
-- ── §13: THE TABLE SHIPS WITH ITS READER ────────────────────────────────────
--
-- Three arrive in this change:
--   lib/brain/answer-cache.ts        the request path — lookup, store, eligibility
--   scripts/cache-inspect.mjs        the operator view, and --purge / --sweep
--   evals/cache-capability-split.mjs the proof, with three seedable failures
--
-- ── RLS: ENABLED WITH NO READ POLICY, DELIBERATELY UNLIKE 0105 ──────────────
--
-- Every other table in this schema follows 0080's posture: read for
-- `authenticated`, writes service-role only. **This one does not, and the
-- departure is the point.** The table's whole purpose is to keep answers
-- stratified by capability. A blanket SELECT grant to `authenticated` would let
-- any signed-in staff member run
--
--     select answer from answer_cache where 'client.money' = any(capability_keys)
--
-- through PostgREST and read every priced answer in it — collapsing, in one
-- query, the stratification the primary key exists to maintain. So: RLS on, no
-- policy, service role only in both directions. The console reads it through a
-- service-role route like every other admin screen.
--
-- 16.A.1.3's warning applies and is answered by the eval rather than by this
-- comment: an RLS-protected table and an empty table both answer `[]` to the
-- anon key, so the policy proves nothing until something has been written.
-- `evals/cache-capability-split.mjs` seeds a row FIRST and then reads with the
-- anon key, and reports NOT_EXERCISED rather than PASS if it could not seed.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. CANONICAL CAPABILITIES — the schema enforcing the property, not the writer
-- ─────────────────────────────────────────────────────────────────────────────
--
-- The JS twin is `canonicalCapabilities()` in lib/brain/answer-cache-key.ts.
-- These two must agree, the same standing obligation as canonical_domain() and
-- canonical-domain.mjs, and `evals/cache-capability-split.mjs` asserts it.
--
-- NOT btrim(). Postgres's btrim() trims spaces and NOT newlines — migration
-- 0012 exists because two `primary_url` values beginning with a newline
-- normalised to NULL in SQL and to a real domain in JS, and the row was
-- recreated on every sync forever. JavaScript's `.trim()` DOES remove newlines,
-- so an explicit `[[:space:]]` strip is what makes the two halves meet.
create or replace function answer_cache_canonical_caps(p_caps text[])
returns text[]
language sql
immutable
as $$
  select coalesce(
    array_agg(distinct c order by c),
    array[]::text[]
  )
  from (
    select lower(regexp_replace(x, '^[[:space:]]+|[[:space:]]+$', '', 'g')) as c
    from unnest(coalesce(p_caps, array[]::text[])) as x
  ) t
  where c <> ''
$$;

comment on function answer_cache_canonical_caps(text[]) is
  '16.A.5. Lower, whitespace-stripped, deduped, sorted. The JS twin is canonicalCapabilities() in lib/brain/answer-cache-key.ts and evals/cache-capability-split.mjs proves they agree. Uses an explicit [[:space:]] regexp rather than btrim() because btrim does not remove newlines and JS .trim() does - migration 0012 is what that mismatch costs.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. THE EXPIRY — computed here so no caller can compute it in the wrong zone
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function answer_cache_expiry(p_now timestamptz default now())
returns timestamptz
language sql
stable
as $$
  select least(
    p_now + interval '6 hours',
    /* Tomorrow 00:00 in Singapore, converted back to an instant. Written in
       three steps on purpose: to a Singapore wall clock, to a date, plus one
       day, and back. A `current_date + 1` here would be UTC's tomorrow, which
       is 0025's bug with a different sign. */
    (((p_now at time zone 'Asia/Singapore')::date + 1)::timestamp)
      at time zone 'Asia/Singapore'
  )
$$;

comment on function answer_cache_expiry(timestamptz) is
  '16.A.5. least(now + 6h, next Singapore midnight). The midnight bound exists because every day-count in this schema is computed against (now() at time zone Asia/Singapore)::date per 0025 - an entry that outlives midnight has silently changed its answer. The 6h bound covers Freshdesk, which is a push source and changes ticket data intra-day.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. THE TABLE
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists answer_cache (
  /* sha256 hex of the canonical key material. Built by cacheKey() in
     lib/brain/answer-cache-key.ts over: key version, normalised question,
     canonical capability list, agent, channel, client hint, prompt digest. */
  key text primary key,

  /* Bumped in code when the MEANING of a stored answer changes under a fixed
     key - new MONEY_FIELDS, a changed tool set, different redaction. Stored as
     a column as well as being inside the hash so that a purge can target one
     generation without recomputing anything. */
  key_version int not null default 1,

  /* The normalised fold, stored plainly. NOT unique: the same question under
     four capability sets is four legitimate rows, which is the entire item. */
  question_key text not null,
  /* The raw spelling that produced this entry. Audit only - never compared. */
  question text not null,

  /* THE LOAD-BEARING COLUMN. Canonical form enforced by the database rather
     than by every writer remembering, the same posture as
     corpus_expectations.counts_as_correctness in 0105. */
  capability_keys text[] not null,

  assistant_key text not null,
  channel_key   text not null,
  client_id_hint uuid,

  /* sha256 of the FULL assembled system prompt: base or pinned version, plus
     the escalation block (0054) and the channel formatting block (0101/0102).
     Wider than lib/brain/prompt-digest.ts's own documented scope, and
     deliberately so - that digest answers "is this VERDICT still valid" and
     needs one digest per version; a cache must key on the bytes that were
     actually sent. When Jen changes role, every entry orphans itself. */
  prompt_digest text not null,

  answer text not null,

  /* Provenance of the ORIGINAL answer, so a hit can say what produced it
     rather than reporting a model that did not run this turn. */
  model_used   text,
  tier         text,
  provider_key text,
  /* The turn that produced it. NOT a foreign key, for 0049's reason: a
     conversation row can be absent or pruned, and an entry must survive that. */
  source_conversation_id uuid,

  /* Which tools ran. Makes the cacheability decision auditable after the fact -
     "why is this in here" is answerable from the row rather than from a log
     that scrolled away. */
  tools_used text[] not null default '{}',

  created_at timestamptz not null default now(),
  expires_at timestamptz not null,

  hit_count       int not null default 0,
  last_hit_at     timestamptz,
  /* Incremented when an expired entry is rewritten. hit_count resets with the
     answer because it counts THIS generation; without a second counter a
     frequently-refreshed entry looks unused. */
  refreshed_count int not null default 0,

  /* Defence in depth, surfaced rather than silent. Incremented when a lookup
     matches this key but presents a different capability list - which can only
     be a key-construction bug or a sha256 collision, and both are things to be
     told about rather than to count. See answer_cache_take. */
  capability_mismatch_count int not null default 0,

  /* The property the whole item is about, asserted by the database. A row whose
     capability list is unsorted or duplicated would hash to a key nobody can
     reproduce, so it would be a permanent miss - invisible, and it would look
     like the cache simply not working. */
  constraint answer_cache_caps_canonical
    check (capability_keys = answer_cache_canonical_caps(capability_keys)),

  /* An entry that expires before it exists is not a cache entry. */
  constraint answer_cache_expiry_after_creation
    check (expires_at > created_at),

  /* A blank answer is a miss wearing a hit's clothes. */
  constraint answer_cache_answer_not_blank
    check (btrim(answer) <> ''),

  /* At least one tool ran. The zero-tool exclusion is enforced in
     cacheEligibility() where the trace lives, but a constraint here means a
     future writer that skips that helper still cannot store an ungrounded
     answer. */
  constraint answer_cache_grounded
    check (cardinality(tools_used) > 0)
);

/* The sweep, and the "what is about to go cold" view. */
create index if not exists idx_answer_cache_expires on answer_cache (expires_at);
/* Inspection: every capability variant of one question, side by side. This is
   the index the operator screen and the leak check both read. */
create index if not exists idx_answer_cache_question on answer_cache (question_key, created_at desc);
/* Purge by capability - "drop everything that could carry a price". */
create index if not exists idx_answer_cache_caps on answer_cache using gin (capability_keys);

comment on table answer_cache is
  '16.A.5. Answer cache keyed on the normalised question PLUS the asker canonical capability set. The stored answer is post-redaction prose and there is no second redaction pass on a hit, so an entry may only ever be served back to the rights it was computed under - that is what the key enforces. Measured: 112 of 126 active people hold renewals and NOT client.money, and 3 questions in the live ledger were already asked across that boundary.';
comment on column answer_cache.capability_keys is
  'The asker RESOLVED capability list, canonical (lower, trimmed, deduped, sorted) and CHECK-enforced. The LIST, never the role name: an edit to role_capabilities changes every holder resolved list and therefore their key, where a role-keyed cache would keep serving yesterday rights under today role.';
comment on column answer_cache.key_version is
  'Bumped in code when what a capability MEANS changes - new MONEY_FIELDS, a changed tool set. No data-derived field can see a code change, so this is the lever, and bumping it orphans every old entry without a DELETE.';
comment on column answer_cache.expires_at is
  'From answer_cache_expiry(): least(now + 6h, next Singapore midnight). A TTL is the CEILING here, not the mechanism - time-relative tools are refused outright by cacheEligibility() because their window moves, and no TTL shorter than the window is a cache.';
comment on column answer_cache.capability_mismatch_count is
  'Defence in depth. Incremented when a lookup key matches but the presented capability list does not equal the stored one - a key-construction bug or a sha256 collision. Both are incidents; this makes them visible instead of merely absent.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. THE READ — one round trip, and the second gate
-- ─────────────────────────────────────────────────────────────────────────────
--
-- WHY AN RPC RATHER THAN A SELECT. Three things have to happen together: the
-- expiry filter, the hit counter, and the capability re-check. Doing them as a
-- select plus an update is two round trips on the path whose entire purpose is
-- to be fast (16.B.16 measured a production round trip at 301ms), and it lets
-- the hit counter drift from the reads it is supposed to count.
--
-- AND WHY IT TAKES THE CAPABILITY LIST AS WELL AS THE KEY. The key already
-- contains the capabilities. This checks them again anyway, against the stored
-- column, because the sentence this item is judged on is "a redacted answer can
-- never be served to someone with different rights" — and a single hash
-- comparison is a single point of failure for it. Two independent gates on one
-- property, costing one array comparison.
--
-- A mismatch returns NOTHING (a miss, so answering continues normally), raises
-- a warning, and increments a counter on the row. It deliberately does not
-- throw: a key-construction bug should be loud in the logs and on the operator
-- screen, not a 502 for the person who asked.
create or replace function answer_cache_take(
  p_key text,
  p_capability_keys text[]
)
returns table (
  answer text,
  model_used text,
  tier text,
  provider_key text,
  source_conversation_id uuid,
  tools_used text[],
  created_at timestamptz,
  expires_at timestamptz,
  hit_count int
)
language plpgsql
as $$
declare
  v_stored text[];
  v_caps text[] := answer_cache_canonical_caps(p_capability_keys);
begin
  select ac.capability_keys into v_stored
    from answer_cache ac
   where ac.key = p_key and ac.expires_at > now();

  if v_stored is null then
    return;  -- ordinary miss, or expired
  end if;

  if v_stored <> v_caps then
    update answer_cache ac
       set capability_mismatch_count = ac.capability_mismatch_count + 1
     where ac.key = p_key;
    raise warning
      'answer_cache: key % matched but capability list differs (stored %, presented %). Treating as a MISS. This is a key-construction bug or a hash collision.',
      p_key, v_stored, v_caps;
    return;
  end if;

  return query
    update answer_cache ac
       set hit_count = ac.hit_count + 1,
           last_hit_at = now()
     where ac.key = p_key and ac.expires_at > now()
    returning ac.answer, ac.model_used, ac.tier, ac.provider_key,
              ac.source_conversation_id, ac.tools_used,
              ac.created_at, ac.expires_at, ac.hit_count;
end $$;

comment on function answer_cache_take(text, text[]) is
  '16.A.5. Fetch a live entry and count the hit in one round trip. Re-checks the capability list against the stored column even though the key already encodes it: two independent gates on the property the item is judged on. A mismatch is a MISS plus a warning plus a counter, never a throw - answering must continue.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. THE WRITE — the expiry is computed here, never by the caller
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function answer_cache_store(
  p_key text,
  p_key_version int,
  p_question_key text,
  p_question text,
  p_capability_keys text[],
  p_assistant_key text,
  p_channel_key text,
  p_client_id_hint uuid,
  p_prompt_digest text,
  p_answer text,
  p_model_used text,
  p_tier text,
  p_provider_key text,
  p_tools_used text[],
  p_source_conversation_id uuid
)
returns timestamptz
language plpgsql
as $$
declare
  v_expires timestamptz := answer_cache_expiry();
begin
  insert into answer_cache (
    key, key_version, question_key, question, capability_keys,
    assistant_key, channel_key, client_id_hint, prompt_digest,
    answer, model_used, tier, provider_key, tools_used,
    source_conversation_id, created_at, expires_at
  ) values (
    p_key, coalesce(p_key_version, 1), p_question_key, p_question,
    answer_cache_canonical_caps(p_capability_keys),
    p_assistant_key, p_channel_key, p_client_id_hint, p_prompt_digest,
    p_answer, p_model_used, p_tier, p_provider_key,
    coalesce(p_tools_used, array[]::text[]),
    p_source_conversation_id, now(), v_expires
  )
  on conflict (key) do update set
    /* Reached only when the previous generation had expired - a live entry
       would have been served. Everything is rewritten because the answer is
       new; hit_count resets because it counts THIS generation, and
       refreshed_count carries the lifetime signal that would otherwise be
       lost. */
    key_version = excluded.key_version,
    question = excluded.question,
    answer = excluded.answer,
    model_used = excluded.model_used,
    tier = excluded.tier,
    provider_key = excluded.provider_key,
    tools_used = excluded.tools_used,
    source_conversation_id = excluded.source_conversation_id,
    prompt_digest = excluded.prompt_digest,
    created_at = now(),
    expires_at = v_expires,
    hit_count = 0,
    last_hit_at = null,
    refreshed_count = answer_cache.refreshed_count + 1;

  return v_expires;
end $$;

comment on function answer_cache_store(text, int, text, text, text[], text, text, uuid, text, text, text, text, text, text[], uuid) is
  '16.A.5. Write an entry. The expiry is computed HERE, by answer_cache_expiry(), so no caller can compute a Singapore midnight in a UTC session - which is 0025 bug, and a JS caller would rebuild it in a second place.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. THE LEVERS — purge and sweep
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Purge is what covers the one case no data-derived field can see: a change in
-- what a capability MEANS. Filters are ANDed and every one is optional, so
-- `answer_cache_purge()` with no arguments empties the table - which is the
-- correct blunt instrument after a redaction change and should not need a
-- second function to express.
create or replace function answer_cache_purge(
  p_capability text default null,
  p_question_key text default null,
  p_assistant_key text default null,
  p_key_version int default null
)
returns int
language plpgsql
as $$
declare
  v_deleted int;
begin
  delete from answer_cache ac
   where (p_capability   is null or p_capability = any(ac.capability_keys))
     and (p_question_key is null or ac.question_key = p_question_key)
     and (p_assistant_key is null or ac.assistant_key = p_assistant_key)
     and (p_key_version  is null or ac.key_version = p_key_version);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end $$;

comment on function answer_cache_purge(text, text, text, int) is
  '16.A.5. Delete entries by capability, question, agent or key version. All filters optional and ANDed; no arguments empties the table. This is the lever for the one thing the key cannot see - a change in what a capability MEANS, e.g. MONEY_FIELDS gaining a column.';

create or replace function answer_cache_sweep()
returns int
language plpgsql
as $$
declare
  v_deleted int;
begin
  delete from answer_cache where expires_at <= now();
  get diagnostics v_deleted = row_count;
  return v_deleted;
end $$;

comment on function answer_cache_sweep() is
  '16.A.5. Delete expired entries. Housekeeping only - answer_cache_take already refuses to serve them, so a table that is never swept is correct and merely large.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. RLS — enabled, and DELIBERATELY WITHOUT the usual authenticated read
-- ─────────────────────────────────────────────────────────────────────────────
--
-- See the header. Every other table here grants SELECT to `authenticated` per
-- 0080. This one must not: the table exists to keep answers stratified by
-- capability, and one PostgREST query filtering on capability_keys would
-- collapse that stratification entirely. Service role only, both directions.
-- RLS is never applied to the service role, so the request path, the inspect
-- script and the eval all work unchanged.
alter table answer_cache enable row level security;

/* No policy is created on purpose. A table with RLS enabled and no policy is
   readable by nothing except the service role — which is the intent, and is
   worth stating in the file because "no policy" otherwise reads like an
   omission of exactly the kind 0080 was written to sweep up. */
