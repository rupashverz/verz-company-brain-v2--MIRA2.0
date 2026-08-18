-- 0066 — a switch for mandatory two-factor, 2026-08-18. Roadmap §2.12.1.
--
-- Rupash's question, and it was the right one to ask: the plan said "make it
-- mandatory the day a second person gets admin", and there was no way to make
-- it mandatory. Enforcement followed enrolment and nothing else — a person with
-- no factor was simply never challenged. That is correct as a DEFAULT and
-- useless as a policy, because the day it matters is the day somebody who has
-- not enrolled needs to be made to.
--
-- OFF IS THE DEFAULT AND STAYS THE DEFAULT. Today Verz has one administrator,
-- already enrolled, so switching this on protects nothing and adds a way to be
-- locked out of the system holding every client record. It earns its keep when
-- a second person holds `admin`.
--
-- IT IS A SETTING RATHER THAN AN ENV VAR because the whole point is to change
-- it on the day the second admin is created, and an env var means a deploy —
-- which is exactly when nobody wants to be waiting on a build. It also lands
-- in the audit log like every other setting change, so "who made 2FA
-- compulsory, and when" has an answer.
--
-- ENFORCED IN `requireAdmin()`, NOT IN MIDDLEWARE, and that is a deliberate
-- choice rather than convenience. Middleware runs on the Edge, and this repo
-- has already been bitten once by Vercel's "Sensitive" environment variables
-- being invisible there: the service-token bypass returned 401 for the CORRECT
-- token until two vars were re-added as non-sensitive. Reading the settings
-- table needs the service role key, so an Edge check would either be
-- unreliable or would force that key into the Edge bundle. `requireAdmin()`
-- runs in Node on every admin page and route already, and `npm run
-- eval:admin-auth` proves all 64 of them call it — so this inherits complete
-- coverage instead of asking for it again.
--
-- THE SETTING CANNOT BE TURNED ON BY SOMEBODY WHO HAS NOT ENROLLED. The API
-- refuses it. Without that refusal the first use of this switch would be an
-- administrator locking themselves out with one click, which is the single
-- most likely way this feature causes harm.

insert into public.settings
  (key, value, value_type, allowed_values, category, label, description, is_security, sort_order)
values
  ('BRAIN_MFA_REQUIRED', null, 'enum', array['off', 'admins'], 'access',
   'Two-factor required for admins',
   'off: two-factor is opt-in, and only people who have enrolled are challenged — the safe default while there is one administrator. admins: anyone holding the Administration capability must enrol before they can use the console; they are sent to Platform → Security rather than refused, so it is never a dead end. Nobody can switch this on without a verified factor of their own.',
   true, 15)
on conflict (key) do nothing;
