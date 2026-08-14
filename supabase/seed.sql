-- Verz Company Brain — sample data for local testing.
-- Mirrors the worked example used in the roadmap doc ("Tell me about ABC")
-- so the Maintenance Brain v1 questions have something real to answer.
-- Safe to re-run: guarded with a fixed UUID + not-exists checks.

do $$
declare
  v_client_id uuid := '00000000-0000-0000-0000-000000000001';
  v_pm_id uuid := '00000000-0000-0000-0000-0000000000a1';
  v_website_id uuid := '00000000-0000-0000-0000-000000000002';
  v_domain_id uuid := '00000000-0000-0000-0000-000000000003';
  v_maint_id uuid := '00000000-0000-0000-0000-000000000004';
begin
  if not exists (select 1 from employees where id = v_pm_id) then
    insert into employees (id, full_name, email, role, active)
    values (v_pm_id, 'Priya Menon', 'priya@verzdesign.com', 'pm', true);
  end if;

  if not exists (select 1 from clients where id = v_client_id) then
    insert into clients (id, name, status, account_manager_id)
    values (v_client_id, 'ABC Pte Ltd', 'active', v_pm_id);
  end if;

  insert into contacts (client_id, full_name, email, role, is_primary)
  select v_client_id, 'John Tan', 'john@abc.com', 'primary', true
  where not exists (select 1 from contacts where client_id = v_client_id and email = 'john@abc.com');

  if not exists (select 1 from websites where id = v_website_id) then
    insert into websites (id, client_id, name, primary_url, technology, pm_id, status)
    values (v_website_id, v_client_id, 'ABC Corporate Site', 'https://abc.com', 'WordPress', v_pm_id, 'live');
  end if;

  if not exists (select 1 from domains where id = v_domain_id) then
    insert into domains (id, website_id, domain_name, registrar, expires_at, managed_by)
    values (v_domain_id, v_website_id, 'abc.com', 'GoDaddy', current_date + interval '65 days', 'verz');
  end if;

  insert into hosting_plans (website_id, provider, plan_name, expires_at, managed_by)
  select v_website_id, 'DigitalOcean', 'Managed WordPress', current_date + interval '103 days', 'verz'
  where not exists (select 1 from hosting_plans where website_id = v_website_id);

  insert into ssl_certificates (domain_id, issuer, expires_at, auto_renew)
  select v_domain_id, 'Let''s Encrypt', current_date + interval '12 days', true
  where not exists (select 1 from ssl_certificates where domain_id = v_domain_id);

  if not exists (select 1 from maintenance_plans where id = v_maint_id) then
    insert into maintenance_plans (id, client_id, website_id, plan_tier, status, started_at, expires_at, monthly_ticket_allowance)
    values (v_maint_id, v_client_id, v_website_id, 'standard', 'active', current_date - interval '200 days', current_date + interval '45 days', 5);
  end if;

  insert into service_credits (maintenance_plan_id, credits_total, credits_used, period_start, period_end)
  select v_maint_id, 5, 2, date_trunc('month', current_date), (date_trunc('month', current_date) + interval '1 month' - interval '1 day')
  where not exists (select 1 from service_credits where maintenance_plan_id = v_maint_id);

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
