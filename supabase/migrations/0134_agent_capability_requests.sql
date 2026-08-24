-- 0134 — §16.B.15. Agent to agent is a CAPABILITY CALL, never a conversation.
--
-- ── THE GAP 16.B.13 LEFT NAMED, ON PURPOSE ──────────────────────────────────
--
-- 0131's own header: "16.B.15 ... settles the SHAPE of a delegated request.
-- 16.B.13 settles WHOSE RIGHTS apply. Neither table below carries a column
-- for which capability was requested inside the target agent, because that
-- shape does not exist yet and a column nothing can populate is exactly the
-- client.money-gates-nothing failure this repo has already shipped more than
-- once. When 16.B.15 lands, its request name is additive to assistant_calls,
-- not a reason to have guessed one now." This is that column, landing now
-- that there is something real to populate it with.
--
-- ── WHY A CLOSED VOCABULARY, AND WHY IT IS CHECKED IN TWO PLACES ────────────
--
-- The item's own framing: "a free-text hop is a prompt-injection surface
-- between two trusted components... request_renewal_status(client_id) and
-- not 'ask the Renewal Agent about this client'." A free-text field has a
-- slot for an injected instruction to occupy; a closed set of named requests,
-- each with its OWN fixed argument shape, does not — there is no field on
-- `{ name: "request_renewal_status", args: { clientId } }` an attacker's
-- prose could hide in that a TypeScript compiler would accept.
--
-- lib/brain/agent-links.ts's `AgentCapabilityRequest` discriminated union is
-- the compile-time half of that guarantee. `request_name_check` below is the
-- RUNTIME half, over the identical three names — the same reason
-- `capability_row_scopes.match_type` (0132) is a CHECK constraint rather than
-- free text: "a typo here fails at migration time, not at question time."
-- Two independently-checked copies of one closed set, not one hand-maintained
-- convention trusted to stay in sync — matching this repo's own scar for the
-- shape where it did not (0057's despacing running one way only, 0006's
-- status mapping read backwards for two months).
--
-- ── request_name AND request_args TRAVEL TOGETHER ───────────────────────────
--
-- `assistant_calls_request_pair_check` refuses a row naming a request with no
-- args, or carrying args with no name — the same discipline
-- `assistant_links_no_self_edge` (0131) and `capability_row_scopes`'s unique
-- index (0132) apply: a shape the schema itself can refuse is a shape a
-- reader never has to reason about by convention.
--
-- ── TWO NEW VERDICTS, REACHABLE ONLY AFTER THE ORIGINAL FIVE CLEAR ──────────
--
-- decideAgentCall (0131) already answers four ways a call is refused
-- (no_user_identity, self_call, edge_not_allowed, user_not_permitted) plus
-- `allowed`. None of those five is about a RECORD — decideAgentCall has no
-- parameter for one. A typed capability request always names one (client_id,
-- ticket_id, ...), and 16.B.15.1 requires the receiving side to re-validate
-- it: "is this record in scope" is a DIFFERENT question from "does this
-- person reach this agent at all", the same distinction 16.B.14 draws between
-- a capability and a row inside it. `capability_not_held` and
-- `record_not_in_scope` are the two new answers a TYPED request can produce
-- that a bare edge/identity check never could — see
-- lib/brain/agent-links.ts's `decideCapabilityRequest`, which composes them
-- STRICTLY AFTER the original five, never instead of them: both new verdicts
-- are unreachable unless `decideAgentCall` already returned `allowed`.
--
-- ── WHY THIS IS A SECOND LOGGED ROW, NOT A REWRITE OF THE FIRST ─────────────
--
-- resolveAgentCall (0131, untouched by this item — see lib/brain/agent-links.ts's
-- own file-ownership boundary) still logs exactly one row per edge/identity
-- evaluation, `request_name IS NULL`, precisely as it did before this
-- migration. resolveAgentCapabilityRequest calls that function VERBATIM
-- (never re-derives its branches — the readFixtureDates() discipline aimed at
-- a permission check two levels up now) and then logs a SEPARATE row of its
-- own, `request_name IS NOT NULL`, carrying the request-specific verdict.
-- These are genuinely two different evaluations — "may A ever call B for this
-- person" versus "may A ask B this SPECIFIC thing about this SPECIFIC
-- record" — and collapsing them into one row (by, say, UPDATEing
-- resolveAgentCall's fire-and-forget insert after the fact) would mean
-- racing an insert this file does not own against a read with no way to
-- recover the row's id. `request_name IS NULL` vs `IS NOT NULL` is how a
-- reader tells the two evaluations apart on one table, not a modification of
-- what 0131 already writes.
--
-- ── WHAT THIS MIGRATION DELIBERATELY DOES NOT DO ────────────────────────────
--
-- No new table. `assistant_calls` already exists for exactly this kind of
-- event (0131: "one row per agent-to-agent call this mechanism evaluates"),
-- and a second table logging a second flavour of the same kind of event would
-- be two ledgers a reader has to know to join. No FK from request_name to a
-- lookup table — capabilities and roles already are FK-backed tables in this
-- schema (0029), and a request name is closer in kind to `verdict` (a fixed,
-- code-level vocabulary with no independent existence outside the two files
-- that define it) than to a capability (a business concept with a console
-- screen of its own). If a future request needs metadata beyond a name and an
-- argument shape, that is when a lookup table earns its keep — not before,
-- per this codebase's own rule about a column entering only in the change
-- that adds its reader.

-- ---------------------------------------------------------------------------
-- 1. The two additive columns, per 0131's own reservation
-- ---------------------------------------------------------------------------
alter table assistant_calls add column if not exists request_name text;
alter table assistant_calls add column if not exists request_args jsonb;

comment on column assistant_calls.request_name is
  '16.B.15. The TYPED capability request this call carried, e.g. request_renewal_status - one of the closed set lib/brain/agent-links.ts''s AgentCapabilityRequest union and this column''s own CHECK constraint both enumerate. NULL on every row 0131 (16.B.13) itself writes via resolveAgentCall/logAgentCall, which evaluates the edge and the user''s reach only and has no request to name - NOT NULL only on rows resolveAgentCapabilityRequest writes, one level up. A row with request_name set and verdict IN (capability_not_held, record_not_in_scope) is a refusal decideAgentCall alone could never have produced, because decideAgentCall has no concept of a record.';

comment on column assistant_calls.request_args is
  '16.B.15. The typed request''s own arguments, e.g. {"clientId": "..."} - never a result payload, matching tool_calls'' (0049) and assistant_calls'' (0131) own discipline of recording the PATH, not what the target returned. Always non-null exactly when request_name is (assistant_calls_request_pair_check).';

-- ---------------------------------------------------------------------------
-- 2. The closed vocabulary, checked - the SQL twin of the TS discriminated
--    union in lib/brain/agent-links.ts. Change one, change the other; the eval
--    (npm run eval:agent-capability-requests) asserts they still agree.
-- ---------------------------------------------------------------------------
alter table assistant_calls drop constraint if exists assistant_calls_request_name_check;
alter table assistant_calls add constraint assistant_calls_request_name_check
  check (request_name is null or request_name in (
    'request_renewal_status',
    'request_client_summary',
    'request_ticket_status'
  ));

alter table assistant_calls drop constraint if exists assistant_calls_request_pair_check;
alter table assistant_calls add constraint assistant_calls_request_pair_check
  check ((request_name is null) = (request_args is null));

-- ---------------------------------------------------------------------------
-- 3. Widen the verdict vocabulary - 16.B.15.1's two new re-validation
--    outcomes, additive to 0131's original five.
-- ---------------------------------------------------------------------------
alter table assistant_calls drop constraint if exists assistant_calls_verdict_check;
alter table assistant_calls add constraint assistant_calls_verdict_check
  check (verdict in (
    'allowed', 'no_user_identity', 'self_call', 'edge_not_allowed', 'user_not_permitted',
    'capability_not_held', 'record_not_in_scope'
  ));

comment on constraint assistant_calls_verdict_check on assistant_calls is
  '0131''s original five (allowed, no_user_identity, self_call, edge_not_allowed, user_not_permitted) plus 16.B.15''s two record-level outcomes (capability_not_held, record_not_in_scope). The two new verdicts are reachable only on a row that also carries request_name - decideCapabilityRequest never produces them without a typed request to evaluate, but the constraint itself cannot express that cross-column rule, only the closed set; agent-capability-request-probe.mjs proves the cross-column shape live instead.';

-- ---------------------------------------------------------------------------
-- 4. Assert what this migration is actually FOR
-- ---------------------------------------------------------------------------
do $$
declare
  n_cols          int;
  n_name_check    int;
  n_pair_check    int;
  verdict_def     text;
begin
  select count(*) into n_cols
    from information_schema.columns
   where table_name = 'assistant_calls' and column_name in ('request_name', 'request_args');
  if n_cols <> 2 then
    raise exception '0134: assistant_calls is missing request_name/request_args - expected 2 new columns, found %', n_cols;
  end if;

  select count(*) into n_name_check
    from pg_constraint
   where conname = 'assistant_calls_request_name_check' and conrelid = 'assistant_calls'::regclass;
  if n_name_check <> 1 then
    raise exception '0134: assistant_calls_request_name_check is missing - a request_name outside the closed vocabulary would insert silently.';
  end if;

  select count(*) into n_pair_check
    from pg_constraint
   where conname = 'assistant_calls_request_pair_check' and conrelid = 'assistant_calls'::regclass;
  if n_pair_check <> 1 then
    raise exception '0134: assistant_calls_request_pair_check is missing - request_name and request_args could drift independently.';
  end if;

  select pg_get_constraintdef(oid) into verdict_def
    from pg_constraint
   where conname = 'assistant_calls_verdict_check' and conrelid = 'assistant_calls'::regclass;
  if verdict_def is null
     or verdict_def not like '%capability_not_held%'
     or verdict_def not like '%record_not_in_scope%' then
    raise exception '0134: assistant_calls_verdict_check was not widened to include the two new verdicts - found: %', coalesce(verdict_def, '(missing)');
  end if;

  -- The five ORIGINAL verdicts must still be accepted - this migration widens,
  -- it must never narrow. A DROP + re-ADD with a typo'd list would silently
  -- make a real 0131-era verdict start failing every insert.
  if verdict_def not like '%allowed%' or verdict_def not like '%no_user_identity%'
     or verdict_def not like '%self_call%' or verdict_def not like '%edge_not_allowed%'
     or verdict_def not like '%user_not_permitted%' then
    raise exception '0134: assistant_calls_verdict_check lost one of 0131''s original five verdicts - found: %', verdict_def;
  end if;
end $$;
