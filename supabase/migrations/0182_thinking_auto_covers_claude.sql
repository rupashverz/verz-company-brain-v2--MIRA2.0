-- Verz Company Brain — 0182: the thinking switch covers Claude too.
--
-- Rupash, 2026-08-31: *"Ensure I will use Claude API also in near future so it
-- should take care of it also and not just KIMI."*
--
-- 0181 shipped this setting with a description ending:
--
--   "Applies to Moonshot only - disabling thinking on Claude Opus 5 makes it
--    occasionally write a tool call into visible text instead of running it,
--    so that provider ignores this and would use effort instead."
--
-- The REASONING there is still exactly right and is why the two vendors use
-- different mechanisms. The CONCLUSION — that Claude ignores the switch — is
-- no longer true: `lib/brain/llm/anthropic.ts` now carries its own fragment
-- sending `effort: "low"` on the cheap tier, so one switch governs both.
--
-- ── WHY A MIGRATION FOR A SENTENCE ────────────────────────────────────────
--
-- Because this sentence is the ONLY explanation anyone gets. It renders on
-- /admin/platform/settings beside the switch, and it currently tells whoever
-- reads it that turning this on does nothing for Claude. Someone acting on
-- that would switch providers expecting the old speed back and be puzzled
-- twice over — once when it is faster than they were told, and again when
-- they go looking for the reason.
--
-- Same family as the `client.money` capability that described a protection it
-- did not provide: a control whose label and behaviour disagree is worse than
-- one with no label, because somebody believes the label.
--
-- ── WHAT IS DELIBERATELY NOT CLAIMED ──────────────────────────────────────
--
-- It says the Claude lever is not yet PROVEN, because it is not. Moonshot's
-- own probe found three knobs that returned 200 and changed nothing, and the
-- Claude equivalent cannot be measured until a workspace-scoped key exists
-- (the key on file is identity-linked and 400s). `evals/thinking-auto.mjs` §5
-- prints UNMEASURED rather than skipping. Writing "and Claude too, verified"
-- here would be the vacuous pass this system keeps catching itself at.

update settings
set description =
  'Reasoning models deliberate in a hidden channel before answering, and that is most of the wait. '
  'With this ON, questions the router already judged SIMPLE skip it and answer roughly twice as fast; '
  'anything harder still thinks. Measured on the nine v1 questions through the real tool loop: '
  '20.5s to 10.9s, with identical correctness and identical tool choice. '
  'Covers BOTH providers, by different means: Moonshot turns thinking off outright, while Claude '
  'lowers reasoning effort instead - disabling thinking on Opus 5 makes it occasionally write a tool '
  'call into visible text instead of running it, which would look like an answer while skipping the '
  'lookup. The Claude half is wired but not yet proven against a live key.'
where key = 'BRAIN_THINKING_AUTO';

do $$
declare
  v_desc  text;
  v_value text;
begin
  select description, value into v_desc, v_value from settings where key = 'BRAIN_THINKING_AUTO';

  if v_desc is null then
    raise exception '0182: BRAIN_THINKING_AUTO is missing - 0181 should have inserted it.';
  end if;

  -- THE CLAIM THIS MIGRATION EXISTS TO REMOVE. If it is still there, the
  -- update matched nothing and the console still says Claude is unaffected.
  if v_desc like '%Applies to Moonshot only%' then
    raise exception '0182: the description still says Moonshot only.';
  end if;

  if v_desc not like '%Covers BOTH providers%' then
    raise exception '0182: the new description did not land.';
  end if;

  -- DESCRIPTION ONLY. This migration must not change how anything answers;
  -- the switch position is a decision somebody made in the console, and a
  -- migration silently flipping it is the exact shape 0181 guarded against.
  if v_value not in ('on', 'off') then
    raise exception '0182: value is %, which is not a valid switch position.', coalesce(v_value, 'null');
  end if;
end
$$;
