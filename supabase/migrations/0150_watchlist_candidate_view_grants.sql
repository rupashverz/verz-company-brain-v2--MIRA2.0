-- 0150 — ROADMAP 16.0.6 verification. Close the anon grant gap on the three
-- views that make up the ranked watchlist-candidate list, found while
-- verifying 16.0.6 against live data rather than trusting its migrations.
--
-- WHAT WAS FOUND. v_watchlist_candidates (0090, 0091) and its two data
-- sources, v_uptime_signal and v_ticket_corpus (0089), all carry
-- `security_invoker = true` and none of them carries the paired
-- `revoke ... from anon` that 0140 (v_episode_summary) later established as
-- the convention: "a view does not inherit the base tables' RLS [without
-- security_invoker] and Supabase grants SELECT on it by name regardless."
-- All three predate that convention, written 2026-08-21, three days before
-- 0140 landed on 2026-08-24.
--
-- WHETHER IT IS LIVE, CHECKED WITH THE REAL ANON KEY RATHER THAN ASSUMED.
-- `evals/watchlist-candidates.mjs` queries all three with
-- NEXT_PUBLIC_SUPABASE_ANON_KEY, the same published key that ships in the
-- browser bundle. Result: 0 rows on all three, because every table they read
-- (service_lines, maintenance_plans, websites, clients, tickets) already
-- restricts its own SELECT policy to `to authenticated` (0004, 0005, 0080),
-- and security_invoker makes that apply to whichever role actually issues the
-- query. So this is NOT a live leak today — v_watchlist_candidates surfaces
-- client names, domains and real contract values, and none of it has reached
-- the anon key.
--
-- IT IS STILL WORTH CLOSING, on the same reasoning 0140 gives rather than a
-- new one: the grant is DEFENCE IN DEPTH, not the primary control.
-- security_invoker is what makes the underlying RLS apply to the caller; the
-- revoke is what stops the anon key from ever reaching that evaluation at
-- all, so a future change that loosens any ONE of five underlying tables'
-- RLS (a policy widened for an unrelated reason, a new table added to a join
-- without the same restriction) does not silently reopen a view nobody is
-- watching for that. The gap sat unnoticed for four days because nothing
-- checked for it — this migration plus the eval that proves it stay in step,
-- the same relationship `sync-verify.mjs` has with the syncs it guards.
--
-- ALL THREE IN ONE MIGRATION, THOUGH ONLY ONE OF THEM IS 16.0.6'S OWN VIEW.
-- v_watchlist_candidates joins v_uptime_signal directly, so verifying its
-- safety required reading v_uptime_signal's grants too, and v_ticket_corpus
-- carries the identical defect from the same migration (0089) for the same
-- reason. Leaving two open after finding and fixing the third would be an
-- odd half-measure over three lines of SQL with no logic change and nothing
-- else plausibly touching these views' grants in the same wave.

revoke all on table public.v_watchlist_candidates from anon;
revoke all on table public.v_uptime_signal from anon;
revoke all on table public.v_ticket_corpus from anon;

comment on view public.v_watchlist_candidates is
  '16.0.6. Sites worth ADDING to site_watchlist, ranked, reason named. Suggests only - Rupash adds rows, nothing auto-enrols, because on 2026-08-18 he chose depth on a named list over breadth on everything. Ranked on RECENT FAILURE not contract value: 41 of 1,401 candidates actually went down in the last 90 days. The contract tier requires a value ABOVE ZERO (0091) - 709 sites had a summed value of exactly zero and were ranked on it. In the bottom tier, next_expiry is the useful sub-order. security_invoker plus revoke from anon (0150): the base tables already restrict anon (verified live, 0 rows both before and after this migration), the revoke is defence in depth against a future change to any one of them.';
comment on view public.v_uptime_signal is
  '16.0.7.5. Monitor alerts counted per site instead of discarded. Reports what the monitor SAID and when - it is not a health verdict, which is site_checks job. The 90-day window is pinned to Asia/Singapore because current_date is the session date and Supabase sessions are UTC (0025). security_invoker plus revoke from anon (0150), matching v_episode_summary''s convention (0140) - v_watchlist_candidates joins this view directly, so its safety depends on this one''s.';
comment on view public.v_ticket_corpus is
  '16.0.7.4. The only ticket set 16.E.6 may synthesise from: human AND resolved. Read this rather than writing a fresh query, for the same reason v_service_expiry exists: two copies of one rule is how a question gets two answers. security_invoker plus revoke from anon (0150), matching v_episode_summary''s convention (0140), closed alongside v_watchlist_candidates and v_uptime_signal because all three share the same 2026-08-21 origin and the same gap.';
