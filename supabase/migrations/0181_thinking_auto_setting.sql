-- Verz Company Brain — 0181: the thinking switch, on the Settings screen.
--
-- Rupash, 2026-08-31: *"I want that the simple questions that doesn't need
-- thinking should not have thinking and it should be turned off so that we can
-- get fatser result."*
--
-- 6.16.7 built the behaviour and gated it on `BRAIN_THINKING_AUTO`, which until
-- now existed only as an environment variable — meaning the only way to change
-- it was a Vercel edit and a redeploy. This puts it in `settings`, where
-- `settingOrEnv()` reads it FIRST, so it becomes a switch on
-- `/admin/platform/settings` that takes effect on the next request.
--
-- ── THE KEY ENTERS THE TABLE WITH ITS READER ALREADY WRITTEN ───────────────
--
-- 15.2.2's rule, and the reason it exists: three keys were seeded on
-- `channels.config` in 0029 and NOT ONE was ever read, so the console showed
-- controls that governed nothing. This is the opposite order — `ai-sdk.ts`
-- already reads this key and already changes what it sends because of it;
-- the row is what makes it reachable without a deploy.
--
-- ── IT SHIPS OFF, AND THAT IS DELIBERATE ──────────────────────────────────
--
-- `value` is 'off', which is exactly what the code does today with the key
-- unset. CLAUDE.md: *"When you wire a key, default to what the code did
-- YESTERDAY, not to what is safest."* Turning it on is then an act somebody
-- takes and can point at, rather than a behaviour change that arrived with a
-- migration — and the same switch reverses it in one click if the answers get
-- worse.
--
-- ── WHAT IT ACTUALLY CHANGES, IN THE DESCRIPTION PEOPLE WILL READ ─────────
--
-- Kimi is a reasoning model: it deliberates in a hidden channel before
-- answering, and that deliberation is most of the wait. Measured on the nine
-- v1 questions through the real tool loop: **20.5s → 10.9s with identical
-- correctness and identical tool choice.** It applies ONLY to the cheap tier —
-- the questions the classifier already judged simple — so anything that needs
-- thinking still gets it. That is the whole design: automatic, per question.

insert into settings (key, value, value_type, allowed_values, category, label, description, is_security, sort_order)
values (
  'BRAIN_THINKING_AUTO',
  'off',
  'enum',
  ARRAY['off','on'],
  'models',
  'Skip thinking on simple questions',
  'Kimi deliberates in a hidden channel before answering, and that is most of the wait. With this ON, questions the router already judged SIMPLE skip it and answer roughly twice as fast; anything harder still thinks. Measured on the nine v1 questions through the real tool loop: 20.5s to 10.9s, with identical correctness and identical tool choice. Applies to Moonshot only - disabling thinking on Claude Opus 5 makes it occasionally write a tool call into visible text instead of running it, so that provider ignores this and would use effort instead.',
  false,
  70
)
on conflict (key) do nothing;

do $$
declare
  v_value text;
  v_type  text;
begin
  select value, value_type into v_value, v_type from settings where key = 'BRAIN_THINKING_AUTO';
  if v_type is null then
    raise exception '0181: BRAIN_THINKING_AUTO was not inserted.';
  end if;
  -- SHIPS OFF. If this ever fails, a migration changed live answering
  -- behaviour for 126 people as a side effect of adding a control.
  if v_value is distinct from 'off' then
    raise exception '0181: the setting must ship as off, found %.', coalesce(v_value, 'null');
  end if;
  if v_type <> 'enum' then
    raise exception '0181: expected an enum so the screen renders a two-way switch, found %.', v_type;
  end if;
end
$$;
