-- Verz Company Brain — 0019: Lark's reminder columns were deleted at source
--
-- Rupash removed ten reminder-tracking fields from the renewals Base on
-- 2026-08-15 ("I deleted the Reminders columns from the lark sheet as we are
-- not using it"):
--
--   1 Month Before   1 Month Email   1st Remind   2nd Remind   3rd Reminder
--   Final Reminder   Final Done      R1 Done      R2 Done      R3 Done
--
-- Three survive and are still captured: Owner, Final Done (2),
-- Final Reminder (2).
--
-- The sync needed no change — `details` is built by EXCLUSION (every field
-- without its own column), so the removed keys simply stopped appearing on
-- the next run. That is the payoff for building it that way rather than as
-- an allow-list.
--
-- THE VIEW DID NEED CHANGING, AND THE REASON IS A TRAP WORTH REMEMBERING.
--
-- v_service_expiry derived booleans like:
--     (details ->> 'R1 Done') = 'true'   AS r1_done
--
-- With the key gone, `details ->> 'R1 Done'` is NULL, so the comparison
-- yields NULL — not false. The `expiring_services` tool filtered unchased
-- work with `.eq("r1_done", false)`, and in SQL `NULL = false` is not true,
-- so that filter would have matched NOTHING. The tool would have reported
-- "no renewals need chasing" for a book of 178 expiring lines, and looked
-- entirely healthy doing it. A silent zero is worse than an error.
--
-- So the reminder columns are removed from the view outright rather than
-- left to return NULL, and the tool's not_yet_chased option goes with them.
-- If reminder tracking returns to Lark later, add the columns back here and
-- restore the filter deliberately.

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
  (sl.expires_at - current_date)           as days_until_expiry,
  sl.status,
  sl.renew_note,
  sl.price,
  sl.currency,
  sl.years_purchased,
  -- The three reminder-ish fields that still exist in Lark. Kept because
  -- they are real, not because they are complete: only "(2)" variants
  -- survived the cleanup, so treat them as supplementary rather than as the
  -- authoritative record of what has been chased. `renew_note` is now the
  -- most reliable signal of where a renewal conversation stands.
  (sl.details ->> 'Owner')                    as owner_raw,
  (sl.details ->> 'Final Reminder (2)')       as final_reminder_2_at,
  ((sl.details ->> 'Final Done (2)') = 'true') as final_done_2
from service_lines sl
left join clients c  on c.id = sl.client_id
left join websites w on w.id = sl.website_id
where sl.expires_at is not null;

comment on view v_service_expiry is
  'One row per dated domain/hosting/SSL/CDN line with client name, domain and days_until_expiry. Lark''s reminder trail was deleted at source on 2026-08-15, so renew_note is now the best indicator of where a renewal conversation stands.';
