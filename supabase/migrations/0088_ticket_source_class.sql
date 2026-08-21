-- 0088 — ROADMAP 16.0.7. Separate the machines from the people.
--
-- MEASURED, NOT ESTIMATED. 12,229 of 30,240 tickets are automated mail —
-- **40.4%**, not the 14.9% first reported. That earlier figure came from
-- looking at the single heaviest client and finding 4,493 uptime alerts under
-- it; a spotlight, not a sweep. The sweep found monitor alerts spread across
-- 78 clients, plus site-lockout notices from 20 different senders, security
-- digests from 24, and seven other automated shapes.
--
-- WHAT IT CHANGES. Four of the five heaviest "clients" are almost entirely
-- noise:
--
--   Nan Nan      4,506 -> 13
--   Garibaldi      926 ->  4
--   Grace Wong     541 -> 13
--   Melody Lim     501 ->  6
--   VERZ DESIGN     686 -> 686   (genuinely 686 human tickets)
--
-- And ROADMAP 16.E.6 plans to synthesise resolved tickets into knowledge.
-- Without this it would ingest 4,655 copies of "Monitor is DOWN" as support
-- history. Filtering a corpus is cheap; re-synthesising one is not, which is
-- why this lands before that item rather than after.
--
-- WHY TWO COLUMNS. `source_class` is the answer and `source_class_rule` is why
-- — the named rule that decided. A classification with no reason attached is
-- un-auditable, and when one of these rules turns out to be wrong the rule
-- name is what makes the blast radius visible in one query.
--
-- DEFAULT 'human', AND THAT IS THE DESIGN. A ticket nothing recognises is
-- somebody's problem until proven otherwise. Misfiling a real request as noise
-- costs far more than leaving an alert in the counts, so the failure direction
-- is chosen rather than inherited — the same direction as `isExternalDomain`
-- being an allowlist.
--
-- NOTHING IS DELETED. Every row stays. 16.0.7.5 turns the monitor alerts into
-- an uptime series per client, which is an operational fact nobody is reading
-- today: 4,655 down-alerts is information about which sites keep falling over.
--
-- The classifier is `lib/tickets/classify.ts`, imported by BOTH the sync and
-- the webhook so a backfilled ticket and a live one cannot disagree.

alter table tickets
  add column if not exists source_class text not null default 'human'
    check (source_class in ('human', 'machine')),
  add column if not exists source_class_rule text;

-- Every read that counts tickets per client filters on this, so it must be
-- cheap. Partial on 'machine' because that is the minority and the common
-- query is "human only".
create index if not exists idx_tickets_source_class
  on tickets (source_class)
  where source_class = 'machine';

comment on column tickets.source_class is
  '16.0.7. human | machine. 12,229 of 30,240 were automated mail on 2026-08-21 - monitor up/down, site lockout, security digests, update managers, scan reports, OTPs. Defaults to human: an unrecognised ticket is somebody problem until proven otherwise.';

comment on column tickets.source_class_rule is
  'Which named rule in lib/tickets/classify.ts decided. Null means nothing matched and the human default applied. Kept so a wrong classification is one query away from its blast radius rather than a mystery.';
