-- 0100 — close the migrate-before-deploy window that 0099 left open.
--
-- ── WHAT HAPPENED, AND WHY IT WILL HAPPEN AGAIN ─────────────────────────────
--
-- 0099 backfilled `ai_conversations.channel_key` from the kind to the real
-- `channels.key`. It ran correctly. Then, checking the distribution afterwards:
--
--     mira-api    535
--     mira-lark    60
--     mira-web      4
--     api           2     <- still the old value
--
-- Two rows written AFTER the migration and BEFORE the deploy that teaches the
-- route to write the real key. `supabase db push` is manual and immediate;
-- Vercel builds and ships a minute or two later. **Every schema change with a
-- matching code change has that gap**, and anything arriving inside it is
-- written by the old code against the new schema.
--
-- This is the mirror image of the failure this repo already knows: a one-off
-- data fix the sync will undo (rule S6). There, the repair ran and the writer
-- put the old values straight back. Here, the repair ran and the writer had not
-- yet stopped producing them. Same shape — **ask what is still writing the
-- thing you just fixed** — and the answer is "the previous deploy, for another
-- ninety seconds".
--
-- ── WHY A MIGRATION AND NOT A ONE-LINE UPDATE ───────────────────────────────
--
-- Two rows could be fixed by hand in a second and nobody would know it had
-- happened. A migration is how the next person finds out that this window
-- exists, and it re-runs safely if the same two minutes are ever replayed
-- against a restored snapshot. The fix is worth less than the record of it.
--
-- ── AND WHY NOT A CONSTRAINT ────────────────────────────────────────────────
--
-- A CHECK forbidding a bare kind in `channel_key` was tempting and is wrong:
-- it would have REFUSED those two writes rather than mis-recording them, so
-- two real questions would have failed to log at all — and the ledger's own
-- header says a failed insert means that turn's cost never reaches the spend
-- cap. A slightly wrong value beats a lost row on a logging table.

update ai_conversations c
set channel_key = ch.key
from channels ch
where ch.assistant_key = 'mira'
  and ch.kind = c.channel
  and c.channel_key = c.channel;
