-- 0104 — ROADMAP 16.0.5.4. A channel is not an agent.
--
-- Rupash, 2026-08-21: *"Channel is the door that user/staff will be using and
-- may call the agents (multiple agents) based on the tasks. Don't treat MIRA
-- as an agent — it is just a door inside the channel."*
--
-- ── WHAT WAS MEASURED FIRST, BECAUSE MOST OF THIS ITEM WAS ALREADY DONE ─────
--
-- The item allows for two different defects: `channels` and `assistants` being
-- read as one object, OR 16.0.2's ledger recording the door instead of the
-- agent. Read against live on 2026-08-24 before writing a line of SQL:
--
--   ai_conversations   607 rows
--                      channel_key  607/607, every value a real channels.key,
--                                   0 rows naming a door that belongs to a
--                                   different agent
--                      assistant_key 125/607 — but 114 of 114 on 2026-08-23,
--                                   the first full day after 0092 deployed
--   tool_calls         513 rows, assistant_key on 18, and 0 rows written after
--                      the writer shipped are null
--
-- **The ledger records the agent. It always did, from the moment it had a
-- column to put it in.** The nulls are history either side of a deploy, not a
-- writer that records the wrong thing — so the large half of 16.0.5.4 needed
-- no migration at all, and saying that plainly is worth more than a refactor.
--
-- Two things did need doing, and they are what this file is.
--
-- ── 1. THE RESOLVER'S UNIQUENESS ASSUMPTION IS UNDECLARED, AND FAILS OPEN ───
--
-- `resolveChannel` has read a door as:
--
--     .eq("assistant_key", …).eq("kind", …).maybeSingle()
--
-- since 0029. `.maybeSingle()` is a request for AT MOST ONE ROW, and nothing
-- in the schema has ever guaranteed that. `channels` has a primary key on
-- `key` and a plain index on `assistant_key`; the pair is unconstrained.
--
-- What a second `(mira, lark)` row would do, reproduced READ-ONLY against live
-- by filtering on `assistant_key` alone, which matches all three doors:
--
--     {"code":"PGRST116","details":"Results contain 3 rows,
--       application/vnd.pgrst.object+json requires 1 row"}
--     data: null
--
-- PostgREST returns that as an ERROR with a null body — and `resolveChannel`'s
-- error branch **deliberately allows the request through** with a fabricated
-- channel, because a read blip must not become an outage. That is right for a
-- blip and wrong for this. The fabricated channel carries `config: {}`, so:
--
--   * `formatting_rules` is gone, and a Lark answer without it arrives as the
--     wall of pipe characters migration 0101 exists to prevent
--   * `dm_policy` falls back to `allowlist` rather than `super_admin_only`
--   * the ledger records a `channel_key` that is not a row in this table
--
-- All of it silent, all of it looking exactly like a working request. The only
-- thing standing between today and that is that somebody would have had to add
-- the row — which is precisely the shape of every other defect this repo keeps
-- finding: a control that is a convention rather than a boundary.
--
-- **The unique index ships with its reader already in place**, which is the
-- unusual direction for §13. `resolveChannel` has depended on this constraint
-- for eighty migrations without it existing. Adding it does not enable a new
-- read path; it converts a quiet degradation into a loud insert failure, which
-- is the only outcome an operator can act on.
--
-- Verified safe before writing: `select assistant_key, kind, count(*) from
-- channels group by 1,2 having count(*) > 1` returns no rows today.
--
-- ── 2. 113 TRACES CAN NAME THEIR AGENT AND DO NOT ──────────────────────────
--
-- `tool_calls.assistant_key` is null on 495 rows. 113 of those belong to a
-- conversation that DOES carry an agent — same request, same turn, written
-- seconds apart by the same route. That is not a guess about history, it is
-- history recorded twice with one copy left blank, and the per-agent tool
-- panel on /admin/assistants/[key] is currently reporting on 18 calls when it
-- could report on 131.
--
-- The other 382 stay null and MUST stay null: their conversation has no agent
-- either, so nothing about them is recoverable. "Unattributable" is a third
-- thing beside "this agent's" and "another agent's", and the screen now prints
-- the remaining count rather than letting a small number read as the whole
-- story — the same rule that stops unrated feedback being folded into neutral.
--
-- NO MIGRATE-BEFORE-DEPLOY WINDOW HERE, and that is checked rather than hoped
-- (0100). Rule S6 asks what is still writing the thing you just fixed: for the
-- backfill, nothing — `writeTrace` has stamped every row since 2026-08-23
-- 12:57 UTC, so there is no old writer left to reproduce the nulls. For the
-- index, the only inserters are `admin_assistants_create`, which writes one
-- `<key>-web` door per new agent, and hand-written seeds; neither can produce
-- a duplicate pair that the primary key would not already have refused.
--
-- ── WHAT THIS DELIBERATELY DOES NOT CHANGE ─────────────────────────────────
--
-- **`channels.assistant_key` stays `NOT NULL` and single-valued.** This is the
-- structural half of "a channel is not an agent" and it is genuinely not fixed
-- here: a door still belongs to exactly one agent, and Phase F needs one Lark
-- door reaching seven. That is a `channel_agents` join table, and §13 is why it
-- is not in this file — nothing routes between agents yet, so it would ship as
-- seven rows no code reads, which is the exact defect `laravel_client_id` and
-- `client.money` and the three unread `channels.config` keys all were.
--
-- What has been done instead is to make the change cheap when it comes:
-- `agentsBehind()` in `lib/brain/channels.ts` resolves door → agents and
-- returns an ARRAY over a column that holds one value, so the day it becomes a
-- join, the query changes and its callers do not. The unique index below is
-- explicitly about ONE AGENT'S doors, not about the door's agents, and does
-- not have to be dropped to get there.
--
-- **`ai_conversations` gets no new column.** It already records both halves.
-- Adding a third would be inventing work the measurement says is done.
--
-- **`access_refusals.channel` is left alone**, and it is worth naming rather
-- than quietly skipping: it is `NOT NULL`, has no agent column, and holds a
-- KIND (`api`) where `ai_conversations.channel_key` holds a door (`mira-api`)
-- — two spellings of "which door" in one database. 3 rows. Defensible as it
-- stands, because a refusal happens at the WHO gate before any agent is
-- chosen, so there is no agent to record; the spelling inconsistency is real
-- and is a finding for its own item, not something to smuggle in here.
--
-- **`idx_channels_assistant` is not dropped.** The composite unique index
-- below serves an `assistant_key`-only lookup just as well, so it is now
-- redundant. Removing it changes nothing observable and is not what this
-- change is about; an unrelated tidy inside a correctness migration is how a
-- rollback stops being a single decision.

-- ---------------------------------------------------------------------------
-- 1. One door per kind, per agent — the constraint `resolveChannel` assumed
-- ---------------------------------------------------------------------------

create unique index if not exists channels_one_door_per_kind
  on channels (assistant_key, kind);

comment on table channels is
  'A DOOR onto one or more agents, not an agent itself (16.0.5.4). mira-lark, mira-web and mira-api are three doors of ONE agent - same brain and data, different entrance - which is why the row is a child of assistants rather than a second assistant with its own prompt. Read the other way round it is the Phase F shape: a door is where a person arrives, and which agent takes the question is a routing decision made behind it. Today assistant_key is NOT NULL and single-valued, so each door reaches exactly one agent; agentsBehind() in lib/brain/channels.ts already returns an array so that stops being an assumption its callers encode.';

comment on column channels.assistant_key is
  '16.0.5.4. The single agent behind this door. UNIQUE with kind (channels_one_door_per_kind), because resolveChannel reads the pair with .maybeSingle() and has done since 0029 - a second row would come back as PGRST116 with a null body, which that function treats as a read blip and ALLOWS THROUGH with an empty config, losing formatting_rules and the DM policy in silence. Phase F replaces this column with a join table when something actually routes between agents, not before.';

-- ---------------------------------------------------------------------------
-- 2. Give the 113 recoverable traces their agent back
-- ---------------------------------------------------------------------------
--
-- Derived from the conversation the trace belongs to, which is the same turn
-- written by the same request — not an inference about who "probably" answered.
-- Only ever fills nulls, so it is safe to replay against a restored snapshot.

update tool_calls t
set assistant_key = c.assistant_key
from ai_conversations c
where c.id = t.conversation_id
  and t.assistant_key is null
  and c.assistant_key is not null;

comment on column tool_calls.assistant_key is
  '15.1.5 / 0092. Which AGENT made this call, as it was at the time - no FK, so the history survives an agent being renamed or retired. Null means UNATTRIBUTABLE, never zero: 0104 backfilled the rows whose conversation names an agent, and the remainder belong to conversations written before 0092 that carry no agent either. /admin/assistants/[key] prints that remaining count rather than reporting on the attributed rows alone.';
