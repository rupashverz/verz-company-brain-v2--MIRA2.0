-- 0147 — §16.F.1. Router-bound channels. `channels.assistant_key` becomes
-- nullable, so a channel that ROUTES rather than BINDS can be represented.
--
-- ── THE ITEM'S OWN TEXT OFFERED TWO OPTIONS. THIS IS THE LIVE COUNT THAT ────
-- ── DECIDED BETWEEN THEM ──────────────────────────────────────────────────
--
-- "Nullable column, or a `supervisor` row in `assistants`." Grepped rather
-- than guessed, 2026-08-25. Every live reader/writer of `channels.assistant_key`
-- specifically (not the unrelated `assistant_key` columns on `assistant_tools`,
-- `role_assistants`, `assistant_chats`, `escalation_routes`,
-- `assistant_prompt_versions`, `assistant_sources`, `ai_conversations` or
-- `tool_calls`, every one of which FKs straight to `assistants(key)` and does
-- not touch `channels` at all):
--
--   apps/web/lib/brain/channels.ts        resolveChannel() -- filters BY it
--                                          (assistantKey is a required, always
--                                          non-null argument); reads it back
--                                          into ResolvedChannel.agentKey
--                                          agentsBehind() -- selects it via the
--                                          assistants(...) embed, keyed off the
--                                          DOOR, not the agent
--   apps/web/app/api/brain/ask/route.ts        1 call to resolveChannel(),
--                                               value threaded through 5 sites
--   apps/web/app/api/integrations/lark/webhook/route.ts
--                                               2 calls to resolveChannel()
--   apps/web/app/admin/assistants/page.tsx     1 query, client-side === filter
--   apps/web/app/admin/assistants/[key]/page.tsx  1 query, .eq("assistant_key")
--   apps/web/scripts/set-assistant-name.mjs    1 query, always a concrete key
--   apps/web/scripts/probe-channel-resolver.mjs  the resolver's own eval —
--                                               extended by this wave, not
--                                               written fresh
--
-- 8 live call sites. Every one is SAFE under a nullable column without being
-- touched, for a structural reason rather than luck: `resolveChannel()` takes
-- the assistant key as a REQUIRED, caller-supplied filter
-- (`.eq("assistant_key", assistantKey)`), and both live callers
-- (`ask/route.ts:185`, the webhook's `BUILT_IN_ASSISTANT_KEY`) always resolve
-- to a concrete, non-empty string today. A NULL row can never satisfy
-- `.eq("assistant_key", "mira")` — Postgres equality never matches NULL, and
-- PostgREST does not special-case a non-null right-hand side the way it does
-- `eq.null`. So every EXISTING bound channel keeps resolving exactly as
-- before, and nothing today can accidentally load a routing row through the
-- one function that answers real questions. The two admin console queries
-- filter or compare by a concrete key too, so a routing channel simply does
-- not appear under any agent's card — a display gap, not a crash, and moot
-- until a routing channel actually exists (see the probe, not this
-- migration). `agentsBehind()` is the one function that looks up by DOOR
-- rather than by agent, and its existing guard (`if (!agent?.key) return
-- [];`) already reports `[]` for a routing row without any code change --
-- "nobody is BOUND behind this door", which is the honest, correct answer
-- until 16.F.4 exists to make it dynamic.
--
-- ── WHY NOT THE SUPERVISOR ROW: THE CONFLICT IS IN THE COLUMN LIST THE ─────
-- ── ITEM ITSELF SAID TO READ FIRST ──────────────────────────────────────────
--
-- `assistants` as of 0144 (the immediately preceding wave):
--
--   key, name, description, status, system_prompt, introduction,
--   spend_cap_usd, rate_limit_per_hour, spend_cap_action, model_routing,
--   live_prompt_version_id, reasoner_key, department_key,
--   preferred_tier, fallback_tier, task_ceiling_tier
--   (model_profile -- dropped 0144)
--
-- One of those has no default and is enforced NOT NULL with no carve-out:
-- `department_key text references departments(key) on delete restrict`,
-- `alter table assistants alter column department_key set not null` --
-- 0129, one wave before 0144, the wave immediately before this one's own
-- predecessor. A `supervisor` row would have to satisfy that constraint like
-- any other row, and `departments` holds exactly one active row today,
-- 'maintenance' (reconfirmed live before writing this migration, matching
-- 0146's own count). Every option for satisfying it is worse than the
-- nullable column:
--
--   * file the supervisor under 'maintenance' -- wrong on its face; a
--     cross-department router is not part of the one department that
--     currently exists, and would misreport department membership on every
--     screen and query that reads assistants.department_key from that day on
--   * invent a placeholder department ('none', 'routing') -- a schema
--     decision about the department model, not about channels, and squarely
--     16.F.5's call ("which department is second" is an explicit open
--     decision, R45) -- not this item's to make by side effect
--   * relax department_key back to nullable for this one row -- undoes an
--     invariant 0129 shipped NOT NULL with no default specifically so "a new
--     agent cannot be registered without declaring it" one wave ago, in the
--     very column list this item's own brief said to check
--
-- The nullable column has no equivalent conflict: NULL trivially satisfies
-- `channels.assistant_key`'s FK to `assistants(key)` by definition (there is
-- no row to reference), so it introduces no second constraint anywhere else
-- in the schema. Smaller blast radius AND no collateral conflict -- not a
-- close call once the column list was actually read rather than assumed.
--
-- `docs/MULTI_ASSISTANT_PLAN.md` was checked for this exact shape before
-- writing a line of SQL, per this item's own instruction. It is silent: §3's
-- setting-by-setting audit and §4's phases cover addressability
-- (`assistantKey` threaded through the request, Phase C1) and per-assistant
-- models (C2), never a channel that routes rather than binds. This is a new
-- decision, not one the plan already made and this migration merely applies.
--
-- ── WHAT THIS DOES NOT DO ────────────────────────────────────────────────
--
-- No routing channel exists after this migration runs — `select count(*)
-- from channels where assistant_key is null` is 0 immediately after this
-- file applies, asserted below rather than assumed. Constructing one to
-- prove the mechanism is `probe-channel-resolver.mjs` section 11's job, and
-- it is self-cleaning (insert, verify, delete, re-verify the delete), the
-- same discipline `cross-department-grant-probe.mjs` and
-- `mistakes-probe.mjs` used the two immediately preceding waves for a
-- migration that cannot be armed and disarmed by flipping a status column.
-- No routing DECISION logic is built here either — which agent a routed
-- question goes to is 16.F.4, deterministic-supervisor, untouched. No second
-- agent and no second department are created — 16.F.9 and 16.F.5, both
-- explicitly gated on a business decision that has not been made.
--
-- ── THE ONE KNOWN GAP THIS INHERITS RATHER THAN CLOSES ──────────────────────
--
-- `channels_one_door_per_kind unique (assistant_key, kind)` (0104). Postgres
-- unique indexes treat NULL as distinct from every other NULL by default, so
-- this index does NOT stop two routing channels of the same kind coexisting
-- (e.g. two NULL/'lark' rows). Not fixed here: a partial unique index
-- (`where assistant_key is null`) constrains a shape nothing creates yet, the
-- same "sized for a fleet of one" trap 0144's header names for
-- `assistant_models`. Left as a named gap for whoever builds the first real
-- routing channel (16.F.4 or later) to close with a real second row to test
-- against, rather than guessed at here against zero.

-- ---------------------------------------------------------------------------
-- 1. The column.
-- ---------------------------------------------------------------------------

alter table channels
  alter column assistant_key drop not null;

comment on column channels.assistant_key is
  '16.F.1 (0147). The single agent BOUND to this door, or NULL when the door ROUTES instead -- its agent is chosen elsewhere, not built by this migration (16.F.4). UNIQUE with kind for bound rows (channels_one_door_per_kind, 0104); Postgres does not treat two NULLs as colliding in that index, so this schema does not yet stop two routing channels of the same kind coexisting -- see this migration''s header for why that is a named, deferred gap rather than a fixed one. resolveChannel() (lib/brain/channels.ts) filters BY assistant_key as a required argument, so it structurally cannot load a routing row through either live caller today; agentsBehind() looks up by DOOR and already reports [] for one -- "nobody BOUND behind this door", true until 16.F.4 exists.';

comment on table channels is
  'A DOOR onto zero or one agent (16.F.1, 0147; was "onto one or more agents, not an agent itself", 0104). mira-lark, mira-web and mira-api are three BOUND doors of ONE agent -- same brain and data, different entrance -- which is why the row is a child of assistants rather than a second assistant with its own prompt. A door with assistant_key NULL ROUTES: which agent answers is a decision made behind it, not encoded in the row (16.F.4). agentsBehind() in lib/brain/channels.ts already returns an array, and now correctly reports [] for a routing door, so "which agent(s) stand behind this door" stops being an assumption its callers encode either way.';

-- ---------------------------------------------------------------------------
-- 2. Assert the change landed, changed nothing for existing rows, and
--    introduced no accidental conflict with department_key -- the exact
--    decorative-migration failure this repo keeps re-finding, checked rather
--    than trusted.
-- ---------------------------------------------------------------------------
do $$
declare
  v_is_nullable      text;
  n_channels_total    int;
  n_channels_null      int;
  n_channels_bound     int;
  n_departments        int;
begin
  select is_nullable into v_is_nullable
    from information_schema.columns
   where table_schema = 'public' and table_name = 'channels' and column_name = 'assistant_key';
  if v_is_nullable is distinct from 'YES' then
    raise exception '0147: channels.assistant_key is still NOT NULL (is_nullable=%) -- the alter did not take.', v_is_nullable;
  end if;

  -- Every channel that existed before this migration is still bound. A
  -- nullable column changes what is POSSIBLE, not what is already true.
  select count(*) into n_channels_total from channels;
  select count(*) filter (where assistant_key is null)     into n_channels_null  from channels;
  select count(*) filter (where assistant_key is not null) into n_channels_bound from channels;
  if n_channels_null <> 0 then
    raise exception '0147: expected 0 routing channels immediately after this migration (none created here); found %. If 16.F.4 or later work has since created real ones this exception is stale -- re-read before silencing.', n_channels_null;
  end if;
  if n_channels_total <> n_channels_bound then
    raise exception '0147: % channels total but only % bound -- arithmetic should be impossible given the check above.', n_channels_total, n_channels_bound;
  end if;

  -- The conflict this migration's header argues the supervisor-row option
  -- would have hit, confirmed still true at apply time so the header's
  -- reasoning is not stated against stale data.
  select count(*) into n_departments from departments where status = 'active';
  if n_departments <> 1 then
    raise exception '0147: this migration''s header claims exactly one active department exists today (maintenance), which is what makes a supervisor row''s department_key have no honest value. Found %. Re-read the header''s reasoning before assuming it still holds.', n_departments;
  end if;

  raise notice '0147: channels.assistant_key is nullable; % existing channel(s) remain bound, 0 routing channels exist yet.', n_channels_bound;
end $$;
