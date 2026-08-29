-- Verz Company Brain — 0170: phone matching for suppressions compares the
-- SIGNIFICANT DIGITS, not the whole string.
--
-- 0169 compared `regexp_replace(phone, '\D', '', 'g')` on both sides, so
-- "+65 9123 4567" and "91234567" — the same Singapore mobile — did not match.
-- Found by `evals/suppression.mjs` on its first run, and it is a real defect
-- rather than a bad test case: **Lark records phone numbers with the country
-- code and Laravel frequently does not**, and name+phone is precisely the key
-- that exists for the Lark path where a POC has no email at all. So the one
-- scenario this key was added for was the one it failed.
--
-- Both sides agreed on the wrong answer, which is worth noting: the parity
-- check between the SQL and the JS twin passed throughout. Parity proves the
-- two implementations match each other, never that either is right.
--
-- ── THE RULE, AND ITS TRADE-OFF STATED HONESTLY ─────────────────────────────
--
-- Two numbers match when one's digits are a SUFFIX of the other's and at least
-- 8 significant digits are being compared.
--
--   +65 9123 4567  vs  91234567     -> match   (8 digits, suffix)
--   +65 9123 4567  vs  9123 4567    -> match
--   91234567       vs  81234567     -> no      (differ in the significant part)
--   1234567        vs  91234567     -> no      (7 digits, under the floor)
--
-- The floor is what stops it being dangerous. Without it a 4-digit extension
-- would match every number ending in those digits. At 8 digits a false match
-- requires two genuinely different subscribers sharing their last eight
-- digits, which under the Singapore numbering plan means the same number.
--
-- IT IS STILL LOOSER THAN EQUALITY, AND THE DIRECTION MATTERS. A false
-- negative means a person who asked to be erased is silently re-created by the
-- next sync. A false positive means a stranger's contact record is withheld —
-- visible, complained about, and reversible by deactivating the row. Given one
-- has to be risked, the reversible one is the right way round. Name-alone
-- matching stays refused precisely because it fails the other way.

create or replace function public.is_subject_suppressed(
  p_email     text default null,
  p_full_name text default null,
  p_phone     text default null
)
returns boolean
language sql
stable
as $$
  with probe as (
    select lower(trim(p_email)) as email,
           lower(trim(p_full_name)) as name,
           regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') as digits
  )
  select exists (
    select 1
      from data_subject_suppressions s, probe
     where s.active
       and (
         (probe.email is not null and s.email is not null
            and probe.email = lower(trim(s.email)))
         or (
           probe.name is not null and s.full_name is not null
           and probe.name = lower(trim(s.full_name))
           and length(probe.digits) >= 8
           and length(regexp_replace(coalesce(s.phone, ''), '\D', '', 'g')) >= 8
           and (
             probe.digits like '%' || regexp_replace(s.phone, '\D', '', 'g')
             or regexp_replace(s.phone, '\D', '', 'g') like '%' || probe.digits
           )
         )
       )
  );
$$;

comment on function public.is_subject_suppressed(text, text, text) is
  'True when this person has asked not to be held. Email matches exactly (lowercased, trimmed). Name matches only WITH a phone, and phones match on significant digits - one a suffix of the other, minimum 8 - because Lark stores country codes and Laravel does not (0170). Name alone never matches: 294 client names cover more than one email address.';

do $$
begin
  -- Prove the rule in both directions, IN the migration, against a real row —
  -- because 0169's version passed its own self-test while being wrong about
  -- the only case this key exists for.
  insert into data_subject_suppressions (full_name, phone, reason, approved_by_employee_id)
  select 'Migration 0170 Selftest', '+65 9123 4567', 'migration-0170-selftest', id
    from employees limit 1;

  if not public.is_subject_suppressed(null, 'migration 0170 selftest', '91234567') then
    raise exception '0170: a country-coded suppression did not match the bare national number.';
  end if;

  if public.is_subject_suppressed(null, 'Migration 0170 Selftest', '81234567') then
    raise exception '0170: a DIFFERENT number matched — the suffix rule is too loose.';
  end if;

  if public.is_subject_suppressed(null, 'Migration 0170 Selftest', '4567') then
    raise exception '0170: a 4-digit fragment matched — the 8-digit floor is not holding.';
  end if;

  if public.is_subject_suppressed(null, 'Migration 0170 Selftest', null) then
    raise exception '0170: a name alone matched.';
  end if;

  delete from data_subject_suppressions where reason = 'migration-0170-selftest';
end
$$;
