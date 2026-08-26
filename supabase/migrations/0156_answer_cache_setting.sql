-- 0156 — BRAIN_ANSWER_CACHE becomes a Settings-screen switch, 2026-08-26.
-- Roadmap 16.A.16.
--
-- 16.A.5 shipped the answer cache 2026-08-24 with BRAIN_ANSWER_CACHE default
-- OFF and no way to turn it on except a Vercel env var plus a redeploy.
-- Checked live before writing this, not assumed: unset in .env.local, unset
-- in `vercel env ls production` against the real verz-company-brain-v2
-- project, no override row in this table (it holds none matching "%CACHE%"
-- today), and zero cache_hit rows exist in ai_conversations, ever. Not a
-- bug — a switch with no lever, which is exactly the shape 0061 exists to
-- fix for every OTHER policy decision that used to mean a git push.
--
-- NULL LANDS FIRST, same as every row 0061 seeded, so this migration is a
-- no-op on the day it is applied. `isCacheEnabled()` already reads
-- `settingOrEnv("BRAIN_ANSWER_CACHE")` (lib/settings.ts) — that reader has
-- existed since 16.A.5. Nothing about the cache's own logic changes here;
-- what was missing was somewhere to flip it that is not a deploy.
--
-- 'enum', not 'boolean', though the column's own check constraint allows
-- either. Every row ever actually seeded into this table is 'enum' or
-- 'csv' (0061, 0066, 0127) — 'boolean' is schema-legal and has never been
-- exercised, and settings-form.tsx only special-cases 'enum' with a real
-- dropdown built from allowed_values; anything else falls through to a
-- plain text field. Being the first row to test an unused UI path is not
-- this migration's job. 'on' is also isCacheEnabled()'s own first-listed
-- truthy spelling, so the enum value and the reader agree with no
-- translation in between.
--
-- is_security = true, following 0066 (BRAIN_MFA_REQUIRED) and 0127
-- (BRAIN_PII_SCAN) rather than 0061's original four rows: this setting does
-- not grant a new access path — every cached answer was correctly gated by
-- capabilities when it was first computed, and 16.A.5.1's cache key already
-- carries the asker's full capability list, never role_key or an employee
-- id — but a role change mid-TTL can still serve a stale ANSWER to someone
-- whose rights just changed, which is data-handling risk of the same shape
-- PII_SCAN and MFA_REQUIRED were both marked security-relevant for, not
-- the "which vendor answers" shape BRAIN_REASONER/BRAIN_LLM_PROVIDER are.

insert into public.settings
  (key, value, value_type, allowed_values, category, label, description, is_security, sort_order)
values
  ('BRAIN_ANSWER_CACHE', null, 'enum', array['on', 'off'], 'reasoning',
   'Answer cache',
   'on: a repeated question, from an asker with the identical capability set, is served from a prior answer instead of a new model call — see roadmap 16.A.5. off (default): every question reaches the reasoner, which is every question''s behaviour today. The cache key carries the asker''s full capability LIST, never role_key or an employee id, so a permission change is a changed key rather than a stale hit — but a TTL (up to 6 hours, or Singapore midnight if sooner) still means a role change can serve one already-cached answer before the key catches up. Reversible from this screen with no deploy.',
   true, 45)
on conflict (key) do nothing;
