-- 0044 — a runaway loop must not be able to produce a surprise invoice.
--
-- From the original plan's Phase 2 hardening: "per-employee rate limiting and a
-- daily token-spend ceiling on /api/brain/ask". It could not be built before
-- now because nothing recorded what a question cost — 0038 fixed that, so the
-- ceiling can finally be arithmetic rather than a guess.
--
-- TWO DIFFERENT CONTROLS, and conflating them is why this is worth a comment.
--
-- The RATE LIMIT is a runaway-loop guard, and it is uncontroversial: no human
-- asks sixty questions an hour, so tripping it means something is looping. It
-- refuses.
--
-- The SPEND CAP is a business decision wearing a technical hat. What should
-- happen at the cap — refuse everyone, fall back to the cheap tier, or just
-- say something — depends on whether Verz would rather over-spend or under-
-- serve, and that is Rupash's call, not a default I get to pick. So the
-- mechanism is built and `spend_cap_action` defaults to **alert**: it logs
-- loudly and answers the question. Flipping it to 'refuse' is one edit once he
-- has decided.
--
-- Defaulting to refuse would have been the "safe" choice in the narrow sense
-- and the wrong one in the real one — a cap silently switching MIRA off mid-
-- morning, with no warning anybody had agreed to, is worse than a bill.

alter table assistants
  add column if not exists rate_limit_per_hour int not null default 60,
  add column if not exists spend_cap_action    text not null default 'alert'
    check (spend_cap_action in ('alert', 'refuse'));

comment on column assistants.rate_limit_per_hour is
  'Questions per person per hour before refusing. 60 is far above human use — tripping it means something is looping, which is exactly what it is for.';
comment on column assistants.spend_cap_action is
  'What happens at spend_cap_usd. Defaults to alert, deliberately: refusing is a business decision about over-spending vs under-serving, and a cap that silently switches MIRA off mid-morning is worse than a bill.';

-- The rate-limit lookup is "this person, this hour", and the spend lookup is
-- "everything today". Without this index both become sequential scans of a
-- table that grows with every question ever asked.
create index if not exists idx_conversations_employee_recent
  on ai_conversations (requested_by_employee_id, created_at desc);

create index if not exists idx_conversations_created
  on ai_conversations (created_at desc);
