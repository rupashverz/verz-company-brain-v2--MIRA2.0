-- Verz Company Brain — 0190: an adoption target, so reach is measured against
-- something instead of merely reported.
--
-- Roadmap §11.2, §11.3. Rupash, 2026-09-01, approving Wave 1.
--
-- ── WHY THIS IS THE GAP, WHEN THE DASHBOARD ALREADY COUNTS PEOPLE ─────────
--
-- `/admin` already answers "how many people asked this week" and shows it
-- against the active staff count, with a week-on-week arrow. That half is
-- built and it is good. Two things are missing, and both are the difference
-- between a number and a measurement:
--
-- 1. **There is nothing to compare it against.** "4 people asked" is not a
--    result. "4 against a target of 10" is. Without a target every week's
--    figure is equally acceptable, which is the same as having no expectation.
--
-- 2. **Nobody is looking.** The figure sits on a page that has to be opened.
--    Measured on 2026-09-01, in the thirty days since whitelist mode went
--    live: 4 distinct people have ever asked MIRA anything, 2 of them in the
--    last week, against 126 whitelisted staff. That is a number nobody saw,
--    for a month.
--
-- The daily digest already solves "nobody is looking" for FAULTS, and it is
-- deliberately silent when there is nothing wrong — a daily all-clear trains
-- the reader to archive it unread. **A trend cannot use that rule.** The week
-- where reach falls is precisely a week with no fault to report, so an
-- exception-based adoption message would go quiet exactly when it matters.
-- The weekly review therefore always sends. It is a review, not an alert.
--
-- ── WHY value_type = 'number', AND WHY THE VALIDATOR SHIPS WITH IT ────────
--
-- `settings` has only ever held 'enum', 'csv' and 'string', and
-- `/api/admin/settings` validates exactly two of those — 'enum' against
-- `allowed_values`, and 'boolean', a type no row uses. Everything else falls
-- through as free text.
--
-- So storing a target as 'string' would let an administrator save "ten" and
-- get a control that reads as configured and silently is not — the defect
-- this repository keeps re-learning: `client.money` gating nothing, three
-- `channels.config` keys with no reader, a provider switched on with no key.
-- CLAUDE.md's rule is that a config key enters the table only in the change
-- that adds its READER. The same applies to a value TYPE: it enters in the
-- change that adds its validator, which lands beside this migration.
--
-- ── THE DEFAULTS ARE §11.2'S OWN EXAMPLE, NOT A NEW INVENTION ─────────────
--
-- The roadmap already proposes "10 distinct people asking 50+ questions a
-- week". Seeding those exact numbers keeps the target a decision Rupash can
-- revise from the console in ten seconds, rather than one this migration
-- makes on his behalf and hides in SQL.

-- ── THE COLUMN CONSTRAINT HAS TO MOVE FIRST, AND IT CAUGHT THIS ──────────
--
-- 0061 declared `check (value_type in ('string','boolean','enum','csv'))`,
-- and the first run of this migration was refused by it:
--
--   new row for relation "settings" violates check constraint
--   "settings_value_type_check"
--
-- Exactly the right behaviour, and worth recording rather than quietly
-- widening: the type system for settings is enforced in the DATABASE, not
-- only in the route, so a new type cannot be introduced by a stray insert
-- from anywhere. Three places now have to agree before 'number' exists — this
-- constraint, the API validator, and the form — which is the point.
alter table public.settings drop constraint if exists settings_value_type_check;
alter table public.settings add constraint settings_value_type_check
  check (value_type in ('string', 'boolean', 'enum', 'csv', 'number'));

insert into settings (key, value, value_type, allowed_values, category, label, description, is_security, sort_order)
values
  (
    'BRAIN_ADOPTION_TARGET_PEOPLE',
    '10',
    'number',
    null,
    'access',
    'Adoption target: distinct people per week',
    'How many different staff should ask MIRA something in a week for adoption to count as on track. The Monday review reports actual reach against this. Roadmap 11.2 proposed 10; 126 people are whitelisted and 4 have ever asked. Set to 0 to report reach with no target.',
    false,
    80
  ),
  (
    'BRAIN_ADOPTION_TARGET_QUESTIONS',
    '50',
    'number',
    null,
    'access',
    'Adoption target: questions per week',
    'How many questions from real people in a week counts as on track. Machine traffic is excluded, for the same reason the Overview excludes it: counting eval runs as adoption overstates it roughly eightfold, in the flattering direction.',
    false,
    81
  )
on conflict (key) do nothing;

do $$
declare
  v_bad int;
  v_staff int;
begin
  -- Both rows must exist and both must parse as whole numbers. A target that
  -- does not parse is not a strict target, it is a review that reports
  -- "target unreadable" every Monday — so it is caught here, where the row is
  -- created, rather than in a message nobody can act on.
  if (select count(*) from settings
       where key in ('BRAIN_ADOPTION_TARGET_PEOPLE','BRAIN_ADOPTION_TARGET_QUESTIONS')) <> 2 then
    raise exception '0190: both adoption target settings should exist.';
  end if;

  select count(*) into v_bad from settings
   where key in ('BRAIN_ADOPTION_TARGET_PEOPLE','BRAIN_ADOPTION_TARGET_QUESTIONS')
     and (value is null or value !~ '^[0-9]+$');
  if v_bad > 0 then
    raise exception '0190: % adoption target(s) are not whole numbers.', v_bad;
  end if;

  -- The people target cannot exceed the staff it could possibly reach. A
  -- target of 200 against 126 whitelisted people is unreachable by
  -- construction, and a permanently unreachable target reads as failure
  -- forever — indistinguishable from having no target at all.
  select count(*) into v_staff from employees where active;
  if v_staff > 0
     and (select value::int from settings where key = 'BRAIN_ADOPTION_TARGET_PEOPLE') > v_staff then
    raise exception '0190: the people target (%) exceeds the % active staff it could reach.',
      (select value from settings where key = 'BRAIN_ADOPTION_TARGET_PEOPLE'), v_staff;
  end if;
end
$$;
