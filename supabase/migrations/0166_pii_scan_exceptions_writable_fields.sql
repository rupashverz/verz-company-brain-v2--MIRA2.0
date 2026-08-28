-- 0166 — the identical gap 0161 named for `assistants`, found the same way:
-- calling the real RPC before trusting the table it was just built for.
--
-- admin_writable_fields (0076) is the allowlist admin_audited_write() checks
-- every SET column against before it is ever concatenated into a query. A
-- brand-new table registers NOTHING in it just by existing — 0165 created
-- pii_scan_exceptions and its self-check proved the table, the RLS policy
-- and the CHECK constraints all attach, but never called admin_audited_write
-- itself, so this exact refusal ("reason is not a writable field on
-- pii_scan_exceptions") was not caught until the real insert for the real
-- UptimeRobot exception hit it live, moments after 0165 shipped. Same shape
-- as 0154 for `models` and 0161 for `assistants`: a column that exists and
-- is meant to be written is refused by a gate with no reference back to it.
--
-- Not folded back into 0165 — that migration is already applied, and this
-- repo's own rule is a new migration for a gap found after one ships, never
-- an edit to one already recorded as run.
--
-- id, approved_at default (gen_random_uuid()/now()) and are never meant to be
-- admin-set directly, so they are deliberately absent from this list — the
-- same exclusion 0161's four columns implicitly made for `assistants.key`.
insert into public.admin_writable_fields (table_name, column_name) values
  ('pii_scan_exceptions', 'source'),
  ('pii_scan_exceptions', 'source_url'),
  ('pii_scan_exceptions', 'rule_key'),
  ('pii_scan_exceptions', 'value_hash'),
  ('pii_scan_exceptions', 'reason'),
  ('pii_scan_exceptions', 'approved_by_employee_id'),
  ('pii_scan_exceptions', 'active'),
  ('pii_scan_exceptions', 'deactivated_at'),
  ('pii_scan_exceptions', 'deactivated_by_employee_id')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Self-check — the REAL admin_audited_write insert, against a throwaway row,
-- proving the exact failure reproduced above no longer happens. Cleaned up
-- immediately; audit_logs rows are left (append-only by design, 0060).
-- ---------------------------------------------------------------------------
do $$
declare
  probe_url text := '__0166_self_check_probe__';
  probe_employee uuid;
  write_result jsonb;
  row_after record;
begin
  delete from public.pii_scan_exceptions where source_url = probe_url;

  -- Any real, active employee stands in — the probe checks the WRITE PATH,
  -- not which specific person approved it. Refuses loudly rather than
  -- guessing if the table this FK depends on is somehow empty.
  select id into probe_employee from public.employees where active limit 1;
  if probe_employee is null then
    raise exception '0166: no active employee row exists to satisfy pii_scan_exceptions.approved_by_employee_id — cannot self-check.';
  end if;

  write_result := public.admin_audited_write(
    'insert', 'pii_scan_exceptions', '{}'::jsonb,
    jsonb_build_object(
      'source', 'migration_probe',
      'source_url', probe_url,
      'rule_key', 'credential-assignment',
      'value_hash', repeat('0', 64),
      'reason', '0166 self-check, deleted immediately',
      'approved_by_employee_id', probe_employee
    ),
    'migration', '0166', 'pii_scan_exceptions', probe_url, 'create', null,
    jsonb_build_object('source', 'migration_probe', 'source_url', probe_url)
  );
  if not (write_result ->> 'ok')::boolean then
    raise exception '0166: admin_audited_write did not report ok=true — %', write_result;
  end if;

  select rule_key, value_hash into row_after
    from public.pii_scan_exceptions where source_url = probe_url;
  if row_after.rule_key is distinct from 'credential-assignment'
     or row_after.value_hash is distinct from repeat('0', 64) then
    raise exception '0166: probe row after the write is %, expected both fields set — the write this migration fixed did not actually take.', row_after;
  end if;

  delete from public.pii_scan_exceptions where source_url = probe_url;
end $$;
