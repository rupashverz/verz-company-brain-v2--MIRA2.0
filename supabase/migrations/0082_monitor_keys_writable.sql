-- 0082_monitor_keys_writable.sql
--
-- Lets the console write site_monitor_keys through admin_audited_write, so
-- generating a key is one transaction with its audit row like every other
-- mutation in this console (0076).
--
-- `secret` is writable and deliberately never appears in an audit PAYLOAD —
-- the route passes only {domain, operation} as the after-image. audit_logs is
-- append-only (0060) and is included in the nightly backup, so a secret
-- written into an audit row could never be removed from either.

insert into admin_writable_fields (table_name, column_name) values
  ('site_monitor_keys', 'domain'),
  ('site_monitor_keys', 'secret'),
  ('site_monitor_keys', 'created_by'),
  ('site_monitor_keys', 'rotated_at')
on conflict do nothing;

insert into admin_writable_keys (table_name, column_name) values
  ('site_monitor_keys', 'domain')
on conflict do nothing;
