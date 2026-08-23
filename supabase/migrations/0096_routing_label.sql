-- 0096 — §15.1.4 / ROADMAP 16.0.2.4. Record WHY a tier was chosen, not only
-- which one answered.
--
-- 0092 persisted `tier`, which makes *"is the cheap tier hurting quality?"* a
-- query instead of an inference. It does not make *"did the classifier choose
-- cheap, or did something force it there?"* answerable, and those are different
-- questions with different fixes.
--
-- `routingLabel` is computed on every request at `ask/route.ts:296` and
-- `console.log`ged one line later. Logs on a serverless platform are retained
-- for days and cannot be joined against anything, so the label exists exactly
-- long enough to be useless.
--
-- WHAT IT HOLDS, and why each value is worth telling apart:
--
--   simple | standard | hard   the cheap classifier's own verdict
--   forced:<tier>              a caller pinned the tier, so the classifier's
--                              opinion is not what produced this answer
--   routing-off                the model_routing switch is off; every question
--                              goes to medium and no classification happened
--   (null)                     rows written before this migration, and the
--                              identity fast path, which answers without
--                              routing at all
--
-- The distinction that matters most is **routing-off versus standard**. Both
-- land on medium. One is a decision about this question; the other is a switch
-- somebody flipped and may have forgotten. A quality regression traced to "the
-- medium tier" reads identically in both cases and has opposite causes.
--
-- NO CHECK CONSTRAINT, deliberately. `forced:` carries a tier suffix, and the
-- classifier's vocabulary is defined in `router.ts` where it can change with a
-- deploy. A constraint here would either enumerate values that drift or be
-- loose enough to allow anything — and a write REFUSED at 3am because a new
-- label was added is a question that goes unanswered to protect a column that
-- is read by dashboards. `tier` is constrained because its three values are
-- structural; this one is descriptive.
--
-- SHIPPED WITH ITS WRITER, per §13. The same commit persists it at the insert
-- site. A column that describes an intention is one a future reader trusts.

alter table ai_conversations
  add column if not exists routing_label text;

comment on column ai_conversations.routing_label is
  '15.1.4. WHY this tier was chosen: the cheap classifier verdict (simple|standard|hard), forced:<tier> when a caller pinned it, or routing-off when the switch is off. Null on rows before 0096 and on the identity fast path, which answers without routing. Distinguishes routing-off from standard - both land on medium, one is a decision about the question and the other a switch somebody flipped.';

-- Reporting reads this beside `tier`, and both are low-cardinality, so the
-- composite is what a "how did each routing outcome perform" query wants.
-- Partial: every row before this migration is null and an index over them
-- helps nobody, the same reasoning as 0092's assistant_key index.
create index if not exists idx_ai_conversations_routing
  on ai_conversations (routing_label, tier, created_at desc)
  where routing_label is not null;
