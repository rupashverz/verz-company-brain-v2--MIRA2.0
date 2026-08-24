-- 16.B.20 — three real tool_sources gaps found by check:sources-drift,
-- 2026-08-24: a tool's declared connections did not match what its query
-- actually reads, through the view it queries, live pg_depend-resolved.
--
-- search_clients declared laravel+lark but its view (v_client_rollup) also
-- joins tickets (freshdesk-owned) for lifecycle.  expiring_services declared
-- only lark but reads clients/websites, which laravel owns jointly with lark.
-- expiring_maintenance declared only laravel but reads the same two tables,
-- which lark also owns.  All three are the exact shape 16.B.20 names:
-- "one selected column away from needing a connection, with nothing that
-- would fail" — now something fails.
--
-- Confirmed behaviour-preserving before writing this, not after: mira's
-- assistant_sources already holds freshdesk, laravel AND lark (0117's own
-- rollout already needed all three for client_360/find_client/website_360),
-- so assistant_permitted_tools()'s source-bound intersection is unchanged by
-- adding rows for connections the agent already reaches. This is a
-- declaration correction, not a permission change — the same distinction
-- 0117's own header draws between "reads" and "may draw on".
insert into tool_sources (tool_name, connection_key) values
  ('search_clients',        'freshdesk'),
  ('expiring_services',     'laravel'),
  ('expiring_maintenance',  'lark')
on conflict do nothing;

do $$
declare
  v_missing int;
begin
  select count(*) into v_missing
  from (values
    ('search_clients',       'freshdesk'),
    ('expiring_services',    'laravel'),
    ('expiring_maintenance', 'lark')
  ) as expected(tool_name, connection_key)
  where not exists (
    select 1 from tool_sources ts
    where ts.tool_name = expected.tool_name
      and ts.connection_key = expected.connection_key
  );
  if v_missing > 0 then
    raise exception '0130: % expected tool_sources row(s) still missing after insert', v_missing;
  end if;
end $$;
