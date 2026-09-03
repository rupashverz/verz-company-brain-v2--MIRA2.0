-- Verz Company Brain — 0201: what the Data sources screen says about WHO runs
-- each sync, corrected against what actually runs it.
--
-- Rupash, 2026-09-03, reading /admin/platform: *"I think need to update the who
-- is doing sync as it seems not updated properly."* Five of seven rows were
-- wrong.
--
-- ── THESE STRINGS WERE SEEDED IN 0029 ON 2026-08-15 AND NEVER TOUCHED ─────
--
-- Every automation since was built without anyone updating the row that
-- describes it. The drift is not random — it is uniformly in one direction,
-- because a seed describes the world at the moment it is written and nothing
-- ever re-asserts it:
--
--   freshdesk       said 02:00                actually 03:00
--   lark            said 02:45, NEEDS THE VPS actually 03:00, GitHub Actions
--   lark_wiki       said MANUAL, Rupash's own actually 03:00, GitHub, as the app
--   live_checks     said MANUAL, "once there   actually 05:30, GitHub Actions
--                   is somewhere to run it"
--   lark_directory  said "nightly"             actually 01:30
--
-- Only `laravel` (02:15, VPS) and `ticket_synthesis` (manual, human-gated)
-- were right, and `laravel` is right by accident — it is the one sync whose
-- home never changed, because the Laravel MySQL host whitelists IPs.
--
-- ── IT IS NOT COSMETIC: `/admin` BRANCHES ON THIS COLUMN ──────────────────
--
-- `app/admin/page.tsx` reads `c.schedule && c.schedule !== "manual"` to decide
-- whether a stale `last_run_at` is worth WARNING about. A connection described
-- as manual is exempt from that check — correctly, since nobody should be
-- alerted that an on-demand script has not been run.
--
-- So `lark_wiki` and `live_checks` being described as manual meant **the two
-- newest scheduled syncs were the two the console would never warn about.**
-- They could stop for a week in silence. That is the same family as
-- `client.money` gating nothing: a description that has quietly become a
-- CONTROL, and is wrong.
--
-- The new `send-sync-report.mjs` reads the same column to decide what belongs
-- in the morning roll-up, so before this migration its first run reported
-- "All 4 syncs ran" — omitting two that had, and would have omitted them on
-- the morning they did not. A status report that silently drops the rows it
-- is least sure about is worse than none.
--
-- ── THE FORMAT IS "WHEN (WHERE — WHICH FILE)" ON PURPOSE ─────────────────
--
-- The old strings said `(needs the VPS)`, which was a REASON rather than a
-- location, and it survived long after it stopped being true for `lark`. A
-- runner plus the file that holds the schedule is checkable: anyone can open
-- the named workflow and read the cron. `laravel` keeps its reason, because
-- there it is still load-bearing — that sync cannot move to GitHub at all.
--
-- No new column, no new table: the values are wrong, not the shape. Times are
-- SGT because every human reading this screen is in Singapore; the workflow
-- files hold UTC and say the SGT time in a comment beside it.

update public.connections set schedule = 'daily 03:00 SGT (GitHub Actions — scheduled-sync.yml)'
 where key = 'freshdesk';

update public.connections set schedule = 'daily 02:15 SGT (VPS cron — the Laravel MySQL host whitelists IPs, so this one cannot run on GitHub)'
 where key = 'laravel';

update public.connections set schedule = 'daily 03:00 SGT (GitHub Actions — scheduled-sync.yml)'
 where key = 'lark';

update public.connections set schedule = 'daily 01:30 SGT (GitHub Actions — sync-users.yml) + real-time contact.user.* events'
 where key = 'lark_directory';

update public.connections set schedule = 'daily 03:00 SGT (GitHub Actions — scheduled-sync.yml, as the app since 2026-09-03)'
 where key = 'lark_wiki';

update public.connections set schedule = 'daily 05:30 SGT (GitHub Actions — live-site-checks.yml)'
 where key = 'live_checks';

-- `ticket_synthesis` is deliberately untouched. It IS manual and human-gated
-- at /admin/synthesis, and describing it otherwise would be the mirror of the
-- defect above — claiming an automation that does not exist.

do $$
declare
  v_bad text;
  v_manual int;
begin
  -- 1. Every sync that runs on a schedule must now say so, or `/admin` will
  --    go on exempting it from the staleness warning and the morning report
  --    will go on omitting it.
  select string_agg(key, ', ') into v_bad
    from public.connections
   where key in ('freshdesk','laravel','lark','lark_directory','lark_wiki','live_checks')
     and (schedule is null or schedule ~* '^manual');
  if v_bad is not null then
    raise exception '0201: % still described as manual — /admin would not warn if it stopped', v_bad;
  end if;

  -- 2. Every one of them must name WHERE it runs. A time with no runner is
  --    what the old `lark` row had, and it is why nobody noticed that sync
  --    had moved off the VPS months ago.
  select string_agg(key, ', ') into v_bad
    from public.connections
   where key in ('freshdesk','laravel','lark','lark_directory','lark_wiki','live_checks')
     and schedule !~* '(GitHub Actions|VPS)';
  if v_bad is not null then
    raise exception '0201: % names a time but not a runner', v_bad;
  end if;

  -- 3. AND THE NEGATIVE ONE, which is the half that keeps this honest: a
  --    connection with no automation must NOT be dressed up as scheduled.
  --    Asserted rather than commented, because a comment does not fail.
  select count(*) into v_manual
    from public.connections
   where key = 'ticket_synthesis' and schedule ~* '^manual';
  if v_manual <> 1 then
    raise exception '0201: ticket_synthesis is human-gated and must still say manual';
  end if;
end $$;

comment on column public.connections.schedule is
  'Human-readable cadence in SGT, formatted "when (where — which file)". READ AS A CONTROL, not just a label: /admin exempts a connection whose schedule starts with "manual" from its staleness warning, and send-sync-report.mjs omits it from the morning roll-up. Seeded in 0029 and left to rot until 0201, by which point 5 of 7 rows were wrong and the two newest scheduled syncs were the two nothing would have warned about.';
