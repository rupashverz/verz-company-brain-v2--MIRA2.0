-- 0114 — §16.A.2. Sampled replayable traces.
--
-- ── WHY tool_calls KEEPS SUMMARIES, AND WHY THAT NEEDS AN EXCEPTION ─────────
--
-- 0049 stores `result_summary` and never the payload, and its reasoning is
-- sound for the job it was written for: a trace exists for DIAGNOSIS, and for
-- that the useful facts are whether the tool worked, how much came back, and
-- which entity was involved.
--
-- 16.A.1 added a second job. A golden corpus can now certify a component swap —
-- run the graded set, swap the reasoner or the model, run it again, compare two
-- rows in `corpus_runs`. What it cannot do is replay a question against
-- **exactly the data the first run saw**, because that data was never kept. So
-- a corpus run measures the model AND whatever the database happened to hold
-- that morning, and a renewal processed overnight looks like a regression.
--
-- ── THE VOLUME ARGUMENT IS WEAKER THAN 0049 THOUGHT. MEASURED 2026-08-24 ────
--
-- 0049's comment says storing payloads "would make this table larger than every
-- business table combined". At the traffic this system actually carries:
--
--   683 tool calls over 7 days           = 98 calls/day
--   one client_360 payload               = 5,634 bytes (9,783 for a priced client)
--   100% capture                         ~ 0.5 MB/day, ~0.19 GB/year
--   5% capture                           ~ 27 KB/day,  ~10 MB/year
--
-- 0.19 GB/year is not a volume problem. Recorded because the original claim is
-- still in the code and a future reader would otherwise inherit a constraint
-- that measurement does not support.
--
-- ── THE REAL CONSTRAINT IS DISCLOSURE, NOT SIZE ────────────────────────────
--
-- A raw `client_360` payload for a priced client carries **all four
-- MONEY_FIELDS with numeric values** — `contract_value`, `maintenance_value`,
-- `renewal_rate_amount`, `price`. Verified, not assumed. Storing raw payloads
-- would put commercial values in a trace table, outside the redaction path that
-- 0046 and the 2026-08-18 `hosting` leak exist to enforce.
--
-- SO WHAT IS STORED IS THE PAYLOAD **AS THE MODEL RECEIVED IT** — already
-- through `redactMoney` for that asker's capabilities. That is not a compromise
-- between replay and safety; it is what replay actually wants. Replaying "what
-- would a different model have answered" means giving it the same input the
-- first model had, and the first model never saw the unredacted rows.
--
-- A consequence worth stating: a Money-capable asker's trace DOES contain
-- money, because that is what they were shown. The trace read path must keep
-- respecting `client.money`; this column does not create that obligation, it
-- inherits it.
--
-- ── SAMPLING IS PER CONVERSATION, NOT PER CALL ─────────────────────────────
--
-- 16.A.2 says "capture full payloads on ~5%". Read as 5% of CALLS that gives a
-- fraction of the calls in many conversations and a complete chain for none —
-- and a partial chain cannot be replayed, because round 3 depends on what round
-- 2 returned. The sample is therefore taken on the conversation id, so a
-- sampled question keeps EVERY payload and an unsampled one keeps none.
--
-- ── "AND ON EVERY RATED CONVERSATION" CAPTURES NOTHING TODAY ────────────────
--
-- The item also asks for every rated conversation. Measured: **0 of 751
-- conversations have a rating** — `rating` is null on every row. That half of
-- the rule is correct and currently inert. It cannot retroactively capture a
-- payload that was never stored, which is itself the argument for the sampling
-- floor: by the time somebody presses a thumb, the only payloads that exist are
-- the ones the sample already kept.

alter table tool_calls
  add column if not exists result_payload jsonb;

comment on column tool_calls.result_payload is
  '16.A.2. The tool result AS THE MODEL RECEIVED IT - already through redactMoney for that asker, so a staff member''s trace carries no commercial values and a Money-capable asker''s does, because that is what each was shown. NULL on most rows by design: sampled per CONVERSATION, not per call, because a partial chain cannot be replayed - round 3 depends on what round 2 returned. Exists because 16.A.1''s corpus can certify a component swap but cannot replay one against the data the first run saw, so a renewal processed overnight reads as a regression. 0049''s volume argument was re-measured on 2026-08-24 and does not hold at this traffic - 98 calls/day, 100% capture is about 0.19 GB/year - the real constraint is disclosure, not size.';

create index if not exists tool_calls_replayable
  on tool_calls (conversation_id)
  where result_payload is not null;

comment on index tool_calls_replayable is
  '16.A.2. Partial on purpose: the replay path asks only for sampled conversations, which are a few percent of the table. A full index would be mostly nulls and would cost a write on every trace to serve a query that never wants them.';
