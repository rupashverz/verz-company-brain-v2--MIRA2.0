-- Verz Company Brain — 0198: record which figures an answer could not support.
--
-- Roadmap 6.15.5, whose own wording had to be corrected to build it: *"the
-- trace makes them possible (compare what the answer asserts against what the
-- tools actually returned)"*. **It does not.** `tool_calls` (0049) stores
-- `result_summary` — "7 matches", "no rows" — and never the payload, on
-- purpose: a `client_360` result is 10KB+ and six rounds of those across
-- thousands of questions would dwarf every business table. A check written
-- against the trace would be comparing an answer to a SENTENCE ABOUT the data.
--
-- So the comparison happens inside the reasoner, where the answer and the real
-- results are both in hand for a few seconds, and only the verdict is stored.
-- The payloads are still never persisted; that decision stands.
--
-- ── WHAT IS IN THE COLUMN, AND WHY IT IS NOT A BOOLEAN ────────────────────
--
--   { "checked": 3, "unsupported": ["2027-03-03"] }
--
-- THREE STATES, deliberately:
--
--   NULL              not checked — an older row, or a reasoner that cannot
--                     compute it (the Dify handoff does not see its own tool
--                     results, so it honestly cannot)
--   checked = 0       checked, and the answer quoted no dates or amounts
--   checked > 0       checked, and `unsupported` is the verdict
--
-- A boolean would collapse the first two into "fine", and "not checked"
-- rendering as "checked and clean" is the failure this repository has now
-- recorded five times — an erroring tool looking like an empty one, unrated
-- feedback folded into neutral, a vacuous eval passing, a null department read
-- as "everyone".
--
-- ── DATES AND AMOUNTS ONLY. COUNTS ARE DELIBERATELY NOT CHECKED ───────────
--
-- A model legitimately DERIVES numbers — "5 tickets" is counted from an array,
-- "three of them expired" from a filter — and neither string appears anywhere
-- in a payload. Flagging them would make this fire on almost every correct
-- answer, and a detector that cries wolf on the true cases is worse than none,
-- because the first thing anybody does is stop reading it.
--
-- A date is different: the system prompt forbids computing one, so every date
-- MIRA may quote came from a record. An amount is read, not derived. Those two
-- are also where being wrong costs most: a wrong expiry date is what somebody
-- acts on.
--
-- ── IT IS A FLAG, NOT A GATE ─────────────────────────────────────────────
--
-- Nothing withholds, rewrites or annotates an answer because of this column.
-- It is a column an admin screen reads, and `checkFigures` returns an empty
-- verdict rather than throwing, so a malformed payload costs a flag and never
-- an answer.

alter table public.ai_conversations
  add column if not exists figure_check jsonb;

comment on column public.ai_conversations.figure_check is
  '6.15.5. { checked, unsupported } — dates and amounts the answer stated that appear in no tool result from that turn. NULL means NOT CHECKED (an older row, or a reasoner that cannot see its own tool results); checked = 0 means the answer quoted no figures. Never a boolean, because "not checked" must not render as "clean". Counts are deliberately excluded: a model derives them, so they appear in no payload and flagging them would fire on almost every correct answer.';

-- Partial, because the only query anybody runs against this is "show me the
-- flagged ones" and they are meant to be rare. A full index on a jsonb column
-- nothing else filters would cost writes on every question for no read.
create index if not exists idx_ai_conversations_figure_flagged
  on public.ai_conversations ((figure_check->>'checked'))
  where figure_check is not null
    and jsonb_array_length(coalesce(figure_check->'unsupported', '[]'::jsonb)) > 0;

do $$
declare
  v_nulls int;
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'ai_conversations' and column_name = 'figure_check'
  ) then
    raise exception '0198: figure_check was not added.';
  end if;

  -- The three states must all be REPRESENTABLE and DISTINGUISHABLE, which a
  -- bare "the column exists" check does not prove. A temporary table, so
  -- nothing is written to the real one.
  create temporary table _0198_probe (v jsonb) on commit drop;
  insert into _0198_probe (v) values
    (null),
    ('{"checked":0,"unsupported":[]}'::jsonb),
    ('{"checked":3,"unsupported":["2027-03-03"]}'::jsonb);

  select count(*) into v_nulls from _0198_probe where v is null;
  if v_nulls <> 1 then
    raise exception '0198: NULL is not distinguishable from an empty verdict';
  end if;
  if (select count(*) from _0198_probe
       where v is not null and jsonb_array_length(v->'unsupported') > 0) <> 1 then
    raise exception '0198: a flagged verdict is not distinguishable from a clean one';
  end if;
end
$$;
