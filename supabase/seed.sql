-- Verz Company Brain — sample data for local testing.
-- Mirrors the worked example used in the roadmap doc ("Tell me about ABC")
-- so the Maintenance Brain v1 questions have something real to answer.
-- Safe to re-run: guarded with a fixed UUID + not-exists checks.
--
-- Rewritten 2026-08-14 against the schema as it now stands: domains /
-- hosting_plans / ssl_certificates were replaced by service_lines in 0005,
-- and maintenance_plans / service_credits were rewritten in 0001 to match
-- Laravel's real `maintenances` table rather than a guessed shape. See
-- docs/DATA_SOURCES.md "Laravel: confirmed schema" for why.

do $$
declare
  v_client_id uuid := '00000000-0000-0000-0000-000000000001';
  -- v_pm_id is gone with the fixture employee. If a future seed needs a PM,
  -- point it at a REAL person synced from Lark rather than inventing one — see
  -- the note above the clients insert.
  v_website_id uuid := '00000000-0000-0000-0000-000000000002';
  v_maint_id uuid := '00000000-0000-0000-0000-000000000004';
begin
  -- NO FIXTURE EMPLOYEE. There used to be one here — "Priya Menon" — as the
  -- account manager and PM for the fixture client, which was harmless when
  -- `employees` was just a lookup table.
  --
  -- It stopped being harmless at migration 0029. `employees` is now the
  -- identity table the whole access-control model resolves against: a row here
  -- is a person who can hold a role, be granted capabilities and ask MIRA
  -- questions. A fabricated person in it is a real principal in the permission
  -- system — one that shows up in the admin console beside actual staff, and
  -- that someone has to decide about.
  --
  -- She was deleted from production on 2026-08-15 at Rupash's request. Leaving
  -- the insert here would have quietly recreated her on the next seed run,
  -- which is the same class of bug as the merged clients Laravel kept
  -- re-asserting (see client_aliases, migration 0014).
  --
  -- The fixture client and website simply have no manager. None of the nine v1
  -- eval questions ask who the PM is, so nothing is lost.
  if not exists (select 1 from clients where id = v_client_id) then
    insert into clients (id, name, status, account_manager_id)
    values (v_client_id, 'ABC Pte Ltd', 'active', null);
  end if;

  insert into contacts (client_id, full_name, email, role, is_primary)
  select v_client_id, 'John Tan', 'john@abc.com', 'primary', true
  where not exists (select 1 from contacts where client_id = v_client_id and email = 'john@abc.com');

  if not exists (select 1 from websites where id = v_website_id) then
    insert into websites (id, client_id, name, primary_url, technology, pm_id, status)
    values (v_website_id, v_client_id, 'ABC Corporate Site', 'https://abc.com', 'WordPress', null, 'live');
  end if;

  -- Domain / hosting / SSL, now service_lines rows rather than three separate
  -- tables. lark_record_id is left null — this is fixture data, not synced
  -- from the real base, and the column allows multiple nulls under its
  -- unique constraint.
  insert into service_lines (client_id, website_id, line_type, description, domain_linked, provider, expires_at, status)
  select v_client_id, v_website_id, 'domain', 'Domain: abc.com', 'abc.com', 'GoDaddy', current_date + interval '65 days', 'Active'
  where not exists (select 1 from service_lines where client_id = v_client_id and line_type = 'domain' and domain_linked = 'abc.com');

  insert into service_lines (client_id, website_id, line_type, description, domain_linked, provider, plan_name, expires_at, status)
  select v_client_id, v_website_id, 'hosting', 'Managed WordPress', 'abc.com', 'DigitalOcean', 'Managed WordPress', current_date + interval '103 days', 'Active'
  where not exists (select 1 from service_lines where client_id = v_client_id and line_type = 'hosting' and domain_linked = 'abc.com');

  insert into service_lines (client_id, website_id, line_type, description, domain_linked, provider, expires_at, status)
  select v_client_id, v_website_id, 'ssl', 'Let''s Encrypt SSL', 'abc.com', 'Let''s Encrypt', current_date + interval '12 days', 'Active'
  where not exists (select 1 from service_lines where client_id = v_client_id and line_type = 'ssl' and domain_linked = 'abc.com');

  -- maintenance_plans: real Laravel column shapes, not the old guessed ones.
  -- pm_id here is a bigint (Laravel's own user id), deliberately NOT v_pm_id
  -- (the Brain's employees.id uuid) — those are two different identifier
  -- spaces until the employees sync resolves one to the other.
  -- plan_type/laravel_type_id use a real row from maintenance_types
  -- (id 21, "WP Maintenance (Basic)"), confirmed 2026-08-14. status_raw uses
  -- 2, the value observed on "Ongoing" rows in the sample data Rupash pulled
  -- — one observed value, not a confirmed full mapping, see the column
  -- comment in 0001.
  if not exists (select 1 from maintenance_plans where id = v_maint_id) then
    insert into maintenance_plans (
      id, client_id, website_id, laravel_type_id, plan_type, project_name, project_url,
      start_date, end_date, man_hours, total_man_hours, used_man_hours, bal_man_hours,
      pm_id, pm_name, alert_30_days_before, alert_on_expiry_date,
      client_email_alerts_enabled, status_raw, maintenance_history
    )
    values (
      v_maint_id, v_client_id, v_website_id, 21, 'WP Maintenance (Basic)', 'ABC Corporate Site', 'https://abc.com',
      current_date - interval '200 days', current_date + interval '45 days', 10, 10, 4, 6,
      101, 'Priya Menon', true, true,
      true, 2, 'See tickets #12345, #12410'
    );
  end if;

  insert into tickets (freshdesk_ticket_id, client_id, website_id, subject, status, priority, category, ai_summary, ai_sentiment, created_at, resolved_at)
  select '12345', v_client_id, v_website_id, 'Contact form not sending emails', 'resolved', 'medium', 'bug',
         'SMTP misconfiguration after host migration; fixed by resetting SMTP credentials in WP Mail SMTP.', 'neutral',
         now() - interval '40 days', now() - interval '39 days'
  where not exists (select 1 from tickets where freshdesk_ticket_id = '12345');

  insert into tickets (freshdesk_ticket_id, client_id, website_id, subject, status, priority, category, ai_summary, ai_sentiment, created_at)
  select '12410', v_client_id, v_website_id, 'Website loading slowly on mobile', 'open', 'high', 'performance',
         'Client reports slow mobile load; likely uncompressed hero images, unconfirmed.', 'negative', now() - interval '2 days'
  where not exists (select 1 from tickets where freshdesk_ticket_id = '12410');

  insert into knowledge_documents (doc_type, title, source, content, tags)
  select 'troubleshooting', 'Cloudflare cache issues — standard response', 'manual',
         'When a client reports stale content: 1) Confirm the zone in Cloudflare. 2) Purge cache for the affected URL(s), not the whole zone unless necessary. 3) Check for a page rule or Cache Rule overriding TTL. 4) If WordPress, also clear the site''s own cache plugin. 5) Confirm resolution with the client before closing.',
         array['cloudflare','cache','sop']
  where not exists (select 1 from knowledge_documents where title = 'Cloudflare cache issues — standard response');
end $$;
