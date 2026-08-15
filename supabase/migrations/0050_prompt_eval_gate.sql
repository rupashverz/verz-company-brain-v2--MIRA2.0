-- 0050 — a prompt edit is a deploy, so give it a test result.
--
-- 0036 made the prompt editable from the console and kept every version, which
-- solved attribution and revertability. It did not solve the thing its own
-- header names as the real danger:
--
--   "A prompt regression is invisible in a way a code regression is not.
--    Nothing throws. The answers just get worse."
--
-- Today an edit to MIRA's system prompt goes live for 126 people the instant
-- Save is pressed, and the only detection mechanism is somebody eventually
-- complaining. The eval suite that would catch it (evals/v1-questions.mjs, the
-- nine v1 questions) exists, but it can only ever test whatever prompt happens
-- to be live at the moment it runs — so it cannot be run BEFORE a change, and a
-- failing run tells you the prompt is already bad in production.
--
-- This makes a version testable. `/api/brain/ask` accepts a `promptVersionId`
-- from a service caller and answers using THAT version's prompt, so the suite
-- can be pointed at a candidate. The verdict lands here, on the version row,
-- and the console can then say which prompt was last known good and offer one
-- click back to it.
--
-- WHY A VERSION ID AND NOT THE PROMPT TEXT. The obvious design is to let the
-- eval harness POST the candidate prompt directly. That would make
-- `/api/brain/ask` accept an arbitrary caller-supplied system prompt — prompt
-- injection as a documented feature, gated only by a shared token. Referring to
-- a row instead means the worst a leaked service token can do is re-run a
-- prompt an authenticated admin already saved. The set of prompts that can ever
-- execute stays exactly the set a human wrote.
--
-- NOT A HARD GATE, DELIBERATELY. Save still goes live. Verz has one
-- administrator; a publish flow that refuses to ship until a 9-question suite
-- passes locks Rupash out of fixing a bad prompt at the exact moment he most
-- needs to — including when the suite itself is what is broken. The control
-- here is visibility plus a cheap way back, which is the trade a single-admin
-- system should take. Revisit if that stops being true.

alter table assistant_prompt_versions
  add column if not exists eval_status text not null default 'untested'
    check (eval_status in ('untested', 'passed', 'failed')),
  -- Score AND total, not a percentage. The suite grows; "7/9" and "7/12" are
  -- different results and a stored 78% cannot tell them apart later.
  add column if not exists eval_score int,
  add column if not exists eval_total int,
  add column if not exists eval_ran_at timestamptz,
  /* Per-question verdicts: [{id, question, passed, why, answer}]. Kept because
     "7/9" says a regression happened and nothing about what broke, and the
     answers themselves are the evidence — a failing check on a factually
     correct answer means the CHECK is wrong, and that has already happened
     three times in this suite's history. */
  add column if not exists eval_detail jsonb;

-- Which version is live right now.
--
-- `assistants.system_prompt` holds the text and stays the read path — resolving
-- the prompt through a join on every question would be a needless second query
-- on the hot path. This is the pointer back to the row that text came from, so
-- the console can show the live version's test result rather than guessing that
-- the newest version is the live one (it usually is; after a revert it is not).
alter table assistants
  add column if not exists live_prompt_version_id uuid
    references assistant_prompt_versions(id) on delete set null;

-- Backfill: the most recent version of each assistant is, today, the live one —
-- true because nothing has ever reverted, and stated here rather than assumed
-- forever.
update assistants a
set live_prompt_version_id = v.id
from (
  select distinct on (assistant_key) id, assistant_key
  from assistant_prompt_versions
  order by assistant_key, changed_at desc
) v
where v.assistant_key = a.key
  and a.live_prompt_version_id is null;

create index if not exists idx_prompt_versions_eval
  on assistant_prompt_versions (assistant_key, eval_status, changed_at desc);

comment on column assistant_prompt_versions.eval_status is
  'Verdict of the v1 question suite run against THIS version. "untested" is the honest default and is meant to be visible in the console, not quietly treated as fine.';
comment on column assistant_prompt_versions.eval_detail is
  'Per-question verdicts including the answer text. A failing check on a correct answer means the check is wrong - that has happened three times here - and without the answer there is no way to tell the two apart.';
comment on column assistants.live_prompt_version_id is
  'The version `system_prompt` currently came from. Not derivable as "the newest version": after a revert, it is not.';
