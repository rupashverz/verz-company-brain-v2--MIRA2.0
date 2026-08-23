-- 0099 — §15.2.1 / ROADMAP 16.0.5.1. The `api` door becomes a row like the
-- other two.
--
-- `channels.kind` has allowed `'api'` since 0029 and no row has ever existed
-- for it, while **522 of 586 conversations arrive that way** — evals, the
-- scheduled jobs, verification calls, and anything integrating later. So the
-- busiest door is the one the table does not know about.
--
-- That is not a cosmetic gap. It is why:
--
--   * the per-agent screen scoped `.in("channel", channels.kind)` and silently
--     dropped 89% of turns (15.1.5, fixed by scoping on the agent instead)
--   * `/api/brain/ask` cannot check a channel's status before answering,
--     because for the door most traffic uses there is nothing to check
--   * the three `config` keys seeded on `mira-lark` have no counterpart here,
--     so per-channel behaviour has nowhere to live for API callers
--
-- ── ACTIVE, NOT PAUSED ──────────────────────────────────────────────────────
--
-- Seeded `active` deliberately. This row describes what is ALREADY happening —
-- 522 conversations have already been served through this door — so paused
-- would not be a safe default, it would be a lie that starts refusing traffic
-- the moment 15.2.1's status check lands. A migration should not change
-- behaviour while claiming to describe it.
--
-- ── EMPTY CONFIG, NOT COPIED ────────────────────────────────────────────────
--
-- `mira-lark` carries `dm_policy`, `reply_in_thread` and `acknowledge_receipt`.
-- None of them means anything to an API caller: there are no DMs, no threads,
-- and nobody to acknowledge to. Copying them across so the rows "look
-- consistent" would create exactly the sort of setting that appears configured,
-- is read by nothing, and is trusted by the next person to look — which is the
-- defect this session has spent the day removing. Empty is the honest value.

insert into channels (key, assistant_key, kind, name, status, config)
values (
  'mira-api',
  'mira',
  'api',
  'MIRA 2.0-API',
  'active',
  '{}'::jsonb
)
on conflict (key) do nothing;

comment on table channels is
  'One row per door an assistant can be reached through. The api row was added by 0099 - kind allowed it from 0029 and no row existed, while 522 of 586 conversations arrived that way, so the busiest door was the one the table did not know about. Config is per-channel and deliberately NOT copied between kinds: dm_policy and reply_in_thread mean nothing to an API caller, and a setting that looks configured and is read by nothing is worse than an absent one.';

-- ── AND `ai_conversations.channel_key` STARTS MEANING WHAT ITS NAME SAYS ────
--
-- Measured before touching it: it holds the KIND, not the key.
--
--     channel | channel_key   count
--     api     | (null)         418     written before 0092
--     api     | api            115     written since 0092
--     lark    | (null)          60
--     web     | (null)           4
--
-- So of the rows that have a value, every one duplicates `channel`, in a column
-- named as though it referenced `channels.key`. That is the shape this repo
-- keeps meeting: `laravel_client_id` was called "the join key" in two documents
-- while holding nothing, and two code paths came to depend on it. A column that
-- reads like a foreign key and is not one gets joined on eventually.
--
-- 0092 intended it to record which channel served a turn. It could not: there
-- was no `api` row to point at, and nothing resolved the channel. Both are true
-- now, so the route writes the real key from here, and the backfill maps the
-- rows we can map.
--
-- THE BACKFILL IS UNAMBIGUOUS, WHICH IS WHY IT IS DONE AT ALL. One assistant,
-- one row per kind, so `api` can only have meant `mira-api`. If a second
-- assistant existed this would be a guess and would be left alone — the same
-- reason 179 orphaned service lines were moved on an exact name match and 1,209
-- were reported instead.

update ai_conversations c
set channel_key = ch.key
from channels ch
where ch.assistant_key = 'mira'
  and ch.kind = c.channel
  and (c.channel_key is null or c.channel_key = c.channel);

comment on column ai_conversations.channel_key is
  '15.2.1. The channels.key that served this turn (mira-lark, mira-web, mira-api). It held the KIND until 0099 - duplicating `channel`, in a column named as though it referenced channels.key. Backfilled where unambiguous: one assistant, one row per kind. `channel` still holds the kind, which is what every screen filters on.';
