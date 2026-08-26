-- 0157 — mira-lark becomes a ROUTING door. Roadmap 16.F.17.
--
-- 16.F.15.2 (2026-08-26, earlier the same day) wired decideAgent()'s cascade
-- into /api/brain/ask and left its own closing line stating plainly what it
-- did not do: "setting a channel's assistant_key to NULL turns that door
-- into a routing door with no deploy. Nothing here performs that act."
-- This is that act, for exactly one of the three real doors.
--
-- ── WHICH DOOR, AND WHY ONLY ONE ────────────────────────────────────────────
--
-- Rupash's own choice: mira-lark. `mira-api` and `mira-web` are separate rows
-- and this migration does not touch either — see the self-check below, which
-- asserts that rather than assuming it. They are not "not yet migrated"; a
-- door staying bound is a complete, stable state on its own, not a stopgap.
-- mira-api is mostly machine/eval traffic today (measured 2026-08-26: source
-- distribution over the last 2000 rows was 806 eval / 120 machine / 74
-- human), so routing it too would make every eval run's answers depend on
-- which specialist a rule or classifier picks, at no benefit to anyone
-- actually asking. mira-web sees far less real traffic than Lark. Rolling
-- this out one door at a time, watched, is the point — not a limitation of
-- the mechanism.
--
-- ── WHAT ACTUALLY CHANGES FOR A REAL LARK QUESTION, STATED PLAINLY ─────────
--
-- Today: every Lark question resolves to `mira` (the generalist) with her
-- full 9-tool set, unconditionally.
--
-- After this migration: `resolveDoor()` reads `mira-lark.assistant_key` as
-- NULL and reports the door as ROUTING (lib/brain/channels.ts, 16.F.15.2).
-- `resolveAgentForDoor()` then runs `decideAgent()`'s three-step cascade
-- (lib/brain/agent-router.ts, 16.F.15.1):
--
--   1. Channel binding — null for a routing door, so this step never
--      resolves here; it exists for OTHER doors that stay bound.
--   2. Rules — a fixed, high-precision set of phrase-shape matchers
--      (records/tickets/renewals/hosting/domains/ssl/troubleshooting).
--      Measured against every real question ever asked through mira-lark
--      (evals/agent-router.mjs, 74 rows / 50 distinct): 24 routed on a rule
--      alone, 5 ambiguous, 21 named no shape at all — the last two groups
--      fall through.
--   3. Classifier — a real cheap-tier model call (`resolveProviderForTier
--      ("cheap")`, `maxTokens: 512`), reached only when step 2 also fails.
--      Measured at 26 of 50 distinct real questions.
--   4. Undecided (no rule, classifier also declines, or classify not
--      offered) — falls back to the department's declared default, `mira`.
--      Every real staff/maintenance/super_admin role can reach `mira`, so
--      this branch always resolves rather than refusing.
--
-- A person who cannot reach the specialist a rule or the classifier names is
-- REFUSED that specific answer (403, naming the agent and the reason) rather
-- than silently rerouted to someone else's tool set — 16.F.15.1's own
-- property, unchanged by this migration. Measured before this migration: no
-- REAL person currently holds a role that is refused any of the seven
-- specialists (0152 grants all seven to staff/maintenance/super_admin, and
-- the roles that are refused some have zero holders today) — so in practice
-- every real Lark asker either gets routed to a specialist or falls to
-- `mira`, never a refusal, at least until a role's grants change.
--
-- ── WHAT DOES NOT CHANGE ─────────────────────────────────────────────────
--
-- Streaming, the security context's shape, redaction, capability filtering,
-- the acknowledgement card, the 100s wall-clock budget, the answer cache
-- (16.A.16, gated on turnSource/tool-call/capability independently of which
-- agent answers) — all untouched. mira-lark's own `config` (formatting_rules,
-- dm_policy, stream_to_card) is unaffected; `resolveDoor()` reads it off the
-- same row regardless of what `assistant_key` holds.
--
-- ── THE UNDO ─────────────────────────────────────────────────────────────
--
-- `update channels set assistant_key = 'mira' where key = 'mira-lark';` —
-- the exact mirror of this migration's own UPDATE, reversible with no
-- deploy, the same lever 16.F.15's Settings-screen-shaped items all carry.

-- ---------------------------------------------------------------------------
-- 1. The flip. One row, by primary key.
-- ---------------------------------------------------------------------------

update channels
   set assistant_key = null
 where key = 'mira-lark';

-- ---------------------------------------------------------------------------
-- 2. Assert exactly what changed and, as importantly, what did not — the
--    "byte-identical for every other door" property this whole item exists
--    to prove rather than promise.
-- ---------------------------------------------------------------------------
do $$
declare
  v_lark_assistant_key text;
  v_lark_kind           text;
  v_api_assistant_key   text;
  v_web_assistant_key   text;
  n_lark_kind_rows      int;
  n_null_rows_total     int;
begin
  select assistant_key, kind into v_lark_assistant_key, v_lark_kind
    from channels where key = 'mira-lark';
  if v_lark_assistant_key is not null then
    raise exception '0157: mira-lark.assistant_key is % after the UPDATE, expected NULL -- the flip did not take.', v_lark_assistant_key;
  end if;
  if v_lark_kind is distinct from 'lark' then
    raise exception '0157: mira-lark.kind is %, expected ''lark'' -- wrong row touched.', v_lark_kind;
  end if;

  select assistant_key into v_api_assistant_key from channels where key = 'mira-api';
  select assistant_key into v_web_assistant_key from channels where key = 'mira-web';
  if v_api_assistant_key is distinct from 'mira' then
    raise exception '0157: mira-api.assistant_key is %, expected ''mira'' -- this migration must not touch the other doors.', v_api_assistant_key;
  end if;
  if v_web_assistant_key is distinct from 'mira' then
    raise exception '0157: mira-web.assistant_key is %, expected ''mira'' -- this migration must not touch the other doors.', v_web_assistant_key;
  end if;

  -- 0147's own named gap: Postgres does not treat two NULLs as colliding in
  -- channels_one_door_per_kind, so nothing stops two routing doors of one
  -- kind coexisting. Not a live risk for THIS migration specifically --
  -- there is exactly one 'lark'-kind row in `channels` today -- but asserted
  -- rather than assumed, since that is exactly the kind of premise that goes
  -- stale silently.
  select count(*) into n_lark_kind_rows from channels where kind = 'lark';
  if n_lark_kind_rows <> 1 then
    raise exception '0157: expected exactly one lark-kind channel row (mira-lark); found %. 0147''s named gap (two NULL rows of one kind do not collide) may now be live -- read that migration''s header before proceeding.', n_lark_kind_rows;
  end if;

  select count(*) into n_null_rows_total from channels where assistant_key is null;
  if n_null_rows_total <> 1 then
    raise exception '0157: expected exactly 1 routing channel to exist after this migration (mira-lark only); found %.', n_null_rows_total;
  end if;

  raise notice '0157: mira-lark now routes (assistant_key null); mira-api and mira-web remain bound to mira, unchanged.';
end $$;
