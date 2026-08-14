-- Verz Company Brain — 0020: stop surfacing the last three reminder fields
--
-- Rupash: "don't have these fields as well in my Lark sheet — Final Done (2),
-- Final Reminder (2) and Owner as I can't see it in my sheet".
--
-- Worth recording precisely, because the API disagrees: all three still
-- EXIST on the table (`base +field-list` reports 19 fields including them).
-- They are almost certainly hidden in the view he works in. So this is not
-- a deletion at source like the ten reminder columns in 0019 — it is a
-- decision to stop surfacing fields the business does not use.
--
-- They are therefore removed from the view but STILL CAPTURED in
-- service_lines.details, which costs nothing and loses nothing. That matters
-- for Owner in particular: it holds real names (Jie Ying, John Rañola) on
-- 801 records. If those columns become useful again, the data is already
-- there and only the view needs changing.
--
-- renew_note remains the reliable signal of where a renewal conversation
-- stands: "Renewed", "No Reply", "Reply No Renew", "To Renew", "Downgraded".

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
  sl.years_purchased
from service_lines sl
left join clients c  on c.id = sl.client_id
left join websites w on w.id = sl.website_id
where sl.expires_at is not null;

comment on view v_service_expiry is
  'One row per dated domain/hosting/SSL/CDN line with client name, domain and days_until_expiry. Lark''s reminder columns are not surfaced — ten were deleted at source (0019) and the remaining three are unused by the business. renew_note is the signal of where a renewal conversation stands.';
