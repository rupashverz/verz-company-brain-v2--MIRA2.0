-- 0078_site_health_atomic_audit.sql
--
-- Extends the atomic write+audit infrastructure from 0076/0077 to the three
-- site-health routes, closing the last gap in the atomic-audit conversion.
--
-- SITE_WATCHLIST AND SITE_CHECKS JOIN THE ALLOWLIST. Both are keyed by
-- `domain` (text), not a uuid, which is exactly the shape 0077 fixed
-- audit_logs.entity_id to accept — these tables would have hit the same
-- silent-failure bug the moment they were converted.
--
-- ONE NEW BESPOKE FUNCTION: admin_site_checks_batch_acknowledge. The batch
-- acknowledge in site-checks/route.ts is the single largest blast radius in
-- the console — one UPDATE across up to 500 domains, followed by up to 500
-- individual audit inserts done as a Promise.all of separate writeAuditLog
-- calls. A crash after the UPDATE but before all 500 audit inserts land was
-- the worst-case gap admin_audited_write's design already ruled out for
-- every single-row route; this does the same thing for a batch, in one
-- transaction: one UPDATE, N audit inserts via admin_record_audit, all or
-- nothing.
--
-- site_watchlist's add/update action and site_check_now's result-store are
-- NOT bespoke functions — both fit the existing insert/update shape in
-- admin_audited_write once the route branches on whether the row already
-- exists (the same branch both routes already compute for the audit
-- action), so no new SQL is needed for either.

insert into admin_writable_fields (table_name, column_name) values
  ('site_watchlist', 'client_id'),
  ('site_watchlist', 'label'),
  ('site_watchlist', 'note'),
  ('site_watchlist', 'active'),
  ('site_watchlist', 'forms'),
  ('site_watchlist', 'added_by'),
  ('site_checks', 'domain'),
  ('site_checks', 'last_checked_at'),
  ('site_checks', 'reachable'),
  ('site_checks', 'http_status'),
  ('site_checks', 'cert_valid_to'),
  ('site_checks', 'cert_days_remaining'),
  ('site_checks', 'cert_issuer'),
  ('site_checks', 'ns_ok'),
  ('site_checks', 'ns_records'),
  ('site_checks', 'a_ok'),
  ('site_checks', 'a_records'),
  ('site_checks', 'mx_ok'),
  ('site_checks', 'mx_records'),
  ('site_checks', 'forms_ok'),
  ('site_checks', 'form_results'),
  ('site_checks', 'check_error'),
  ('site_checks', 'checked_scope'),
  ('site_checks', 'recorded_status'),
  ('site_checks', 'recorded_expiry'),
  ('site_checks', 'finding'),
  ('site_checks', 'acknowledged_at'),
  ('site_checks', 'acknowledged_by')
on conflict do nothing;

insert into admin_writable_keys (table_name, column_name) values
  ('site_watchlist', 'domain'),
  ('site_checks', 'domain')
on conflict do nothing;

-- admin_site_checks_batch_acknowledge — the one UPDATE + N audits, atomic.
--
-- p_domains is the already-resolved "found" list (the caller has already
-- read site_checks and dropped anything not on record — same division of
-- labour as every other route: the route decides WHAT to do, the function
-- makes sure it happens as one transaction). p_before is a jsonb object
-- keyed by domain, each value {acknowledged_at, finding} — the route already
-- has this from its own read, so the function does not re-read it.
create or replace function admin_site_checks_batch_acknowledge(
  p_domains text[],
  p_acknowledge boolean,
  p_acknowledged_by uuid,
  p_note text,
  p_before jsonb,
  p_actor_type text,
  p_actor_id text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d text;
  audit_id uuid;
  audit_ids uuid[] := '{}';
begin
  if p_domains is null or array_length(p_domains, 1) is null then
    raise exception 'admin_site_checks_batch_acknowledge needs at least one domain';
  end if;

  update site_checks
  set acknowledged_at = case when p_acknowledge then now() else null end,
      acknowledged_by = case when p_acknowledge then p_acknowledged_by else null end
  where domain = any(p_domains);

  foreach d in array p_domains loop
    audit_id := admin_record_audit(
      p_actor_type,
      p_actor_id,
      'site_checks',
      d,
      'update',
      p_before -> d,
      jsonb_build_object(
        'domain', d,
        'finding', (p_before -> d) -> 'finding',
        'acknowledged', p_acknowledge,
        'note', nullif(p_note, ''),
        'batch', case when array_length(p_domains, 1) > 1 then array_length(p_domains, 1) else null end
      ),
      null
    );
    audit_ids := audit_ids || audit_id;
  end loop;

  return jsonb_build_object('ok', true, 'updated', array_length(p_domains, 1), 'audit_ids', audit_ids);
end;
$$;

revoke all on function admin_site_checks_batch_acknowledge(text[], boolean, uuid, text, jsonb, text, text) from public;
grant execute on function admin_site_checks_batch_acknowledge(text[], boolean, uuid, text, jsonb, text, text) to service_role;
