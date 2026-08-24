-- 0137 — v_service_expiry gains synced_at and verified_at, 2026-08-24.
--
-- Roadmap 16.B.5: "expires 30 Sep, from the Lark Base, synced 40 minutes ago"
-- is the item's own example of what provenance should let MIRA say. Checked
-- against the live view rather than assumed: `service_lines.synced_at` and
-- `service_lines.verified_at` are real columns (0005), 99.95% and 0%
-- populated respectively — but `v_service_expiry` (last redefined in 0067)
-- never selected either one. `expiring_services`, the tool that answers every
-- "what's expiring" question, reads this view; it could not surface a
-- timestamp the view itself does not carry, however complete the underlying
-- table's data is.
--
-- `sl.id` was ALREADY on the view and simply never selected by the TypeScript
-- side — that half of this fix is a query-string change in tools.ts, not a
-- migration. What genuinely cannot be fixed without touching SQL is that the
-- two timestamp columns do not reach PostgREST at all today.
--
-- SAME PATTERN AS 0067, deliberately: this view has exactly one definition
-- (0067's own comment: "the single filter both MIRA's expiring_services tool
-- and the 08:00 digest inherit, so a renewal cannot be reported by one and
-- not the other"), so extending it here benefits both readers at once rather
-- than letting the tool grow a second, divergent query against
-- `service_lines` directly. Nothing else in this schema selects from this
-- view via `select("*")` (checked: only tools.ts, with a named column list),
-- so two new nullable columns are additive for every existing reader.
drop view if exists v_service_expiry;

create view v_service_expiry with (security_invoker = true) as
select
  sl.id,
  sl.client_id,
  c.name                                   as client_name,
  sl.line_type,
  sl.description,
  sl.provider,
  coalesce(w.domain, sl.domain_linked, sl.domain_from_description) as domain,
  sl.start_date,
  sl.expires_at,
  (sl.expires_at - (now() at time zone 'Asia/Singapore')::date) as days_until_expiry,
  sl.status,
  sl.renew_note,
  sl.price,
  sl.currency,
  sl.years_purchased,
  -- Provenance (16.B.5). synced_at: when the Lark sync last wrote this row,
  -- whether or not anything on it changed (same meaning as
  -- tickets.source_updated_at's sibling, updated_at — this is the ONE table
  -- where the sync bookkeeping timestamp already has its own dedicated
  -- column instead of overloading the trigger-managed one).
  sl.synced_at,
  -- verified_at: an INDEPENDENT check (live TLS handshake or registrar RDAP
  -- lookup), never the Lark sync. Measured 2026-08-24: 0 of 6,221 rows carry
  -- one. Exposed anyway, honestly null, rather than waiting for it to be
  -- populated before a reader can even ask the question.
  sl.verified_at
from service_lines sl
left join clients c  on c.id = sl.client_id
left join websites w on w.id = sl.website_id
where sl.expires_at is not null
  and sl.source_deleted_at is null;

comment on view v_service_expiry is
  'One row per dated, STILL-PRESENT-IN-LARK domain/hosting/SSL/CDN line with client name, domain and days_until_expiry, where "today" is Singapore''s date, not the database session''s. Lines deleted at source are excluded (0067) — the single filter both MIRA''s expiring_services tool and the 08:00 digest inherit, so a renewal cannot be reported by one and not the other. Lark''s reminder columns are not surfaced — ten were deleted at source (0019) and the remaining three are unused by the business. renew_note is the signal of where a renewal conversation stands. synced_at/verified_at (0137) carry this line''s own provenance: synced_at is when the Lark sync last wrote the row (99.95% populated); verified_at is an independent TLS/registrar check, never populated by the sync — see lib/brain/provenance.ts for what reads these.';
