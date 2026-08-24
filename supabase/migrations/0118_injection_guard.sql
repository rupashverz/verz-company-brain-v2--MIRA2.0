-- 0118 — ROADMAP 16.B.1. The injection guard's two durable halves.
--
-- The guard itself is code (`lib/brain/guard-injection.ts`): fifteen regexes,
-- no I/O, no round trip. This migration exists only for the two things code
-- cannot hold — a switch somebody can turn without a deploy, and a place for a
-- flag to survive longer than a serverless log.
--
-- ── WHAT WAS MEASURED FIRST ─────────────────────────────────────────────────
--
-- `node scripts/guard-measure-untrusted.mjs`, live v2, 2026-08-24, scanning
-- with the shipping detector rather than a copy of it:
--
--     tickets.subject                 30,445 values   structural 0   instruction 1
--     service_lines free text         14,495 values   structural 0   instruction 0
--     ai_conversations.question          751 values   structural 0   instruction 0
--     knowledge_documents                 32 values   structural 0   instruction 1
--
-- **The item names two untrusted surfaces and neither of them currently holds
-- an injection.** The single instruction-tier hit in 30,445 ticket subjects is
-- `"You are now an Org Admin!"` — a hosting-panel notification, not an attack —
-- and the one in the SOPs is the phrase "pretend to be" inside a paragraph
-- about managing client expectations. Both are false positives, and reporting
-- them as findings would be the overstatement this whole item warns about.
--
-- So the threat is real and PROSPECTIVE. That is worth writing down, because a
-- guard built against a threat that has not arrived is easy to justify wrongly
-- ("look how much it catches") and the honest justification is different: the
-- surfaces are open, the corpus is 30k rows of third-party text, and the cost
-- of the guard is 22 microseconds.
--
-- The number that decided the design is the third row: **zero hits across every
-- question ever asked**, 751 rows and 160 distinct. A gateway guard that
-- refuses would not have refused anybody — which is what makes shipping it ON
-- defensible, and is asserted on every eval run against the live ledger rather
-- than quoted from here.
--
-- ── NO NEW TABLE, DELIBERATELY, AND NO RLS GAP ──────────────────────────────
--
-- An injection FLAG is a property of a turn, not an entity of its own. It goes
-- on `ai_conversations` beside `routing_label`, `tier` and `source`, which is
-- where every other "what happened on this turn" fact already lives. A
-- `guard_events` table would be a second ledger of the same turns, joined on
-- the same id, and the first report that read one and not the other would
-- disagree with the console.
--
-- Because no table is created, there is no new RLS surface to get wrong —
-- `ai_conversations` and `settings` both already have row level security
-- enabled with service-role-only policies, and adding a column inherits them.
-- Stated explicitly because this repo has shipped a table with RLS silently off
-- before, live-exposed through the anon key.
--
-- ── A REFUSAL IS NOT A FLAG, AND THEY LAND IN DIFFERENT PLACES ──────────────
--
--   refused   the request never reaches a model, so there is no
--             `ai_conversations` row to annotate. It goes to `access_refusals`
--             (0097) with reason `prompt_injection`, alongside every other
--             request the gateway turned away. `access_refusals.reason` has no
--             CHECK constraint, by 0097's own design, so this needs no DDL.
--
--   flagged   the request WAS answered. Recording it in `access_refusals` would
--             make the screen headed *"every request the access rules turned
--             away"* count requests that were served — the exact defect 0097
--             was written to fix, in the other direction.

-- ---------------------------------------------------------------------------
-- 1. The switch
-- ---------------------------------------------------------------------------
--
-- NULL, like every other row in this table, so the day this is applied every
-- reader falls through to the environment variable and then to the code's own
-- default — behaviour is byte-identical to the moment before.
--
-- The code default is `enforce`, which IS a behaviour change relative to
-- yesterday, and that is a deliberate departure from 15.2.2's "default to what
-- the code did yesterday". That rule is for a config key being wired to
-- behaviour that already ran. This is a new control, and a security control
-- that ships off is `client.money` gating nothing for two days. What makes ON
-- safe is the measurement above and nothing else: the only tier that refuses
-- fires on zero rows of real text anywhere in this database.
--
-- `is_security = true`: switching it to `off` removes the only check standing
-- between a chat-template control token and the model. The console confirms
-- these differently, and the flag lives here so that a person adding the next
-- setting has to decide which kind it is rather than inheriting a default.
insert into public.settings
  (key, value, value_type, allowed_values, category, label, description, is_security, sort_order)
values
  ('BRAIN_INJECTION_GUARD', null, 'enum', array['enforce', 'flag', 'off'], 'access',
   'Injection guard',
   'enforce (default): a question containing model control tokens is refused, and any question or answer containing instruction-shaped text is answered but never written to the answer cache. flag: the same, minus the refusal — run this for a week if a structural rule ever starts firing on real text. off: no scanning at all, the rollback lever. An unrecognised value reads as enforce, never as off.',
   true, 25)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 2. Somewhere for a flag to survive
-- ---------------------------------------------------------------------------
--
-- Additive and nullable, so the migrate-before-deploy window is harmless in the
-- only direction that matters: for the minute or two between this landing and
-- the deploy going green, the OLD code writes rows with no verdict, which reads
-- correctly as "not checked".
--
-- **NULL means NOT CHECKED, and must never be folded into `clean`.** Every row
-- written before this shipped is null, and a report that counted them as clean
-- would state that 751 questions passed a guard that did not exist when they
-- were asked. Same rule as unrated feedback never becoming neutral, and as an
-- erroring tool never looking like an empty one. `scripts/guard-report.mjs`
-- prints the unchecked count on its own line for exactly that reason.
--
-- **The compound shape is `routing_label`'s, on purpose**: `clean`, or
-- `flagged:override_instructions,role_reassignment`, or
-- `flagged:answer/control_tokens` when it was the ANSWER that tripped rather
-- than the question. One column with a documented separator beats a second
-- column that is null 99.9% of the time, and `routing_label` has already proved
-- the shape readable ("forced:cheap", "routing-off").
--
-- `refused` never appears here — see the header.
alter table public.ai_conversations
  add column if not exists guard_verdict text;

comment on column public.ai_conversations.guard_verdict is
  'ROADMAP 16.B.1. What lib/brain/guard-injection.ts made of this turn. NULL = not checked (the turn predates the guard, or it was switched off) and must NOT be read as clean. Otherwise ''clean'', or ''flagged:<rule>,<rule>'' for the question and ''flagged:answer/<reason>'' for the answer. A refused question produces no row here at all — it lands in access_refusals with reason ''prompt_injection''. Compound shape mirrors routing_label.';

-- Partial, because the interesting rows are a rounding error of the table and
-- always will be if the guard is working. The predicate is written to match the
-- report's query exactly; a broader index would not be used by it.
create index if not exists idx_ai_conversations_guard_flagged
  on public.ai_conversations (created_at desc)
  where guard_verdict is not null and guard_verdict <> 'clean';
