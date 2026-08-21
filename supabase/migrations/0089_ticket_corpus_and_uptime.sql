-- 0089 — ROADMAP 16.0.7.4 and 16.0.7.5. Two views over the classification 0088
-- added: what 16.E.6 may read, and what the discarded half is worth.
--
-- WHY VIEWS AND NOT A RULE SOMEBODY REMEMBERS. 16.0.7.4 says "exclude machine
-- from the corpus AT THE QUERY, not by remembering", and this repo already
-- learned that lesson the expensive way: the soft-delete filter lives in
-- `v_service_expiry` rather than in each caller, because MIRA's tool and the
-- 08:00 digest both read it and two copies of one rule is how the same
-- question starts getting two answers depending on which door it came in.
--
-- A future 16.E.6 that writes its own `select ... from tickets` will forget.
-- One that reads `v_ticket_corpus` cannot.
--
-- BOTH USE security_invoker, matching 0018: a view that silently bypassed RLS
-- for a future authenticated caller would be a hole nobody could see.
--
-- ---------------------------------------------------------------------------
-- 16.0.7.4 — what ticket synthesis is allowed to learn from
--
-- AND THE NUMBER 16.E.6 CARRIES IS WRONG. It says "30,107 resolved tickets
-- against 16 knowledge documents". Measured after classification: **17,938**.
-- The 30,107 counted every resolved ticket including 12,229 pieces of
-- automated mail, so the corpus was overstated by 40% — and the overstatement
-- was in the direction that makes the work look more valuable than it is.
-- ---------------------------------------------------------------------------
create or replace view v_ticket_corpus with (security_invoker = true) as
select
  t.id,
  t.freshdesk_ticket_id,
  t.client_id,
  t.website_id,
  t.subject,
  t.category,
  t.requester_email,
  t.created_at,
  t.resolved_at
from tickets t
where t.source_class = 'human'
  and t.resolved_at is not null;

comment on view v_ticket_corpus is
  '16.0.7.4. The only ticket set 16.E.6 may synthesise from: human AND resolved. 17,938 rows on 2026-08-21, not the 30,107 that item claims - that figure counted 12,229 pieces of automated mail. Read this rather than writing a fresh query, for the same reason v_service_expiry exists: two copies of one rule is how a question gets two answers.';

-- ---------------------------------------------------------------------------
-- 16.0.7.5 — the half that was never noise
--
-- 4,655 down-alerts across 76 sites is an operational fact nobody has read.
-- `paccom.com.sg` alone has gone down **2,257 times**. Filed as support
-- tickets they were noise; counted per site they are the answer to "why does
-- this client keep complaining".
--
-- Deliberately NOT a health verdict. It reports what the monitor said and how
-- recently; whether a site is *currently* healthy is `site_checks`'s job, and
-- inventing a second source of truth for that is the failure this repo keeps
-- re-learning.
-- ---------------------------------------------------------------------------
create or replace view v_uptime_signal with (security_invoker = true) as
select
  t.website_id,
  t.client_id,
  count(*) filter (where t.source_class_rule = 'uptime-monitor-down')                          as down_alerts,
  count(*) filter (where t.source_class_rule = 'uptime-monitor-up')                            as up_alerts,
  count(*) filter (
    where t.source_class_rule = 'uptime-monitor-down'
      and t.created_at >= (now() at time zone 'Asia/Singapore')::date - interval '90 days'
  )                                                                                            as down_alerts_90d,
  max(t.created_at) filter (where t.source_class_rule = 'uptime-monitor-down')                 as last_down_at
from tickets t
where t.source_class = 'machine'
  and t.source_class_rule in ('uptime-monitor-down', 'uptime-monitor-up')
group by t.website_id, t.client_id;

comment on view v_uptime_signal is
  '16.0.7.5. Monitor alerts counted per site instead of discarded. 4,655 down-alerts across 76 sites on 2026-08-21, paccom.com.sg alone 2,257. Reports what the monitor SAID and when - it is not a health verdict, which is site_checks job. The 90-day window is pinned to Asia/Singapore because current_date is the session date and Supabase sessions are UTC (0025).';
