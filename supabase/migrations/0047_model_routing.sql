-- 0047 — route each question to a tier instead of always using `medium`.
--
-- Rupash: "the model should be smart to pick which model to pick for this task
-- instead of default models else I will lose a lot of token for small simple
-- things but might use the strongest model."
--
-- Now measurable rather than theoretical. A real question costs $0.046 on
-- kimi-k3 — $4.62 per 100 — and "when does abc.com expire" is charged the same
-- as a multi-step investigation because `reasoner.ts` hardcodes tier "medium".
--
-- DEFAULTS TO OFF, and that is not timidity.
--
-- Routing a simple lookup to the cheap tier only saves money if the cheap model
-- can still run the tool loop: call search_clients, read the result, call
-- client_360 with the id it returned, and not invent a figure. A model that
-- does that worse produces a WRONG ANSWER at a lower price, which is not a
-- saving — it is the most expensive possible outcome for a system people are
-- meant to trust about client contracts.
--
-- So the switch exists, the measurement comes next, and it goes on when the
-- eval suite says the cheap tier holds up. Shipping it on by default and
-- finding out afterwards would be doing to Verz's answers exactly what the
-- unmeasured cost figures did to its spend reporting.

alter table assistants
  add column if not exists model_routing boolean not null default false;

comment on column assistants.model_routing is
  'Pick a tier per question instead of always using medium. OFF until the eval suite shows the cheap tier can run the tool loop — a cheaper wrong answer is not a saving.';
