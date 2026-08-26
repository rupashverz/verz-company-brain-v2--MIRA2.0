-- 0161 — §16.F.18. save_agent_settings would have failed on its first real
-- write, and did — caught before shipping by calling the real RPC, not by
-- reading the code.
--
-- ── THE DEFECT, REPRODUCED LIVE BEFORE WRITING THIS MIGRATION ───────────────
--
-- admin_writable_fields (0076) is the allowlist admin_audited_write() checks
-- every SET column against before it is ever concatenated into a query. For
-- `assistants` it has only ever held the columns 0076/0104's own write
-- actions needed: system_prompt, introduction, live_prompt_version_id — the
-- three save_prompt/revert_prompt already write. preferred_tier,
-- fallback_tier, task_ceiling_tier (0144) and reasoner_key (0110) were never
-- added, because nothing had ever tried to write them before this item.
--
-- Reproduced directly against production: `admin_audited_write('update',
-- 'assistants', {"key":"<probe>"}, {"reasoner_key":"dify", ...}, ...)`
-- raised `admin_audited_write: reasoner_key is not a writable field on
-- assistants`. Same exact shape as 0154's own finding for `models` —
-- "a column that exists, is read, is written by the ORM-level code, and is
-- refused only by a gate that has no reference back to the column at all."
-- That migration's own diagnosis applies here unchanged: nothing short of
-- calling the live function catches this, because the allowlist table and
-- the route code that assumes it share no syntax a lint rule could compare.
--
-- ── WHY THIS IS SEEDING, NOT A NEW FUNCTION ──────────────────────────────────
--
-- Unlike 0154's `add_model` half (a genuine INSERT of a new row's identity),
-- every one of these four columns is a plain mutable ATTRIBUTE on a row that
-- already exists — the same shape `models.supports_tools` was. Seeding the
-- allowlist is the complete fix, matching what the other three assistants
-- columns already do.

insert into public.admin_writable_fields (table_name, column_name) values
  ('assistants', 'preferred_tier'),
  ('assistants', 'fallback_tier'),
  ('assistants', 'task_ceiling_tier'),
  ('assistants', 'reasoner_key')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Self-check — the REAL admin_audited_write call save_agent_settings sends,
-- against a throwaway agent created via admin_assistants_create (0160),
-- proving the exact failure reproduced above no longer happens. Cleaned up
-- immediately; audit_logs rows are left (append-only by design, 0060).
-- ---------------------------------------------------------------------------
do $$
declare
  probe_key text := '__0161_self_check_probe__';
  created jsonb;
  row_before jsonb;
  write_result jsonb;
  row_after record;
begin
  delete from public.role_assistants where assistant_key = probe_key;
  delete from public.assistant_tools where assistant_key = probe_key;
  delete from public.channels where assistant_key = probe_key;
  delete from public.assistants where key = probe_key;

  created := public.admin_assistants_create(
    probe_key, 'Self-Check Probe', 'migration 0161 self-check, deleted immediately',
    null, array[]::text[], 'migration', '0161', 'maintenance'
  );
  if not (created ->> 'ok')::boolean then
    raise exception '0161: admin_assistants_create did not report ok=true — %', created;
  end if;

  select to_jsonb(a.*) into row_before from public.assistants a where key = probe_key;

  write_result := public.admin_audited_write(
    'update', 'assistants', jsonb_build_object('key', probe_key),
    jsonb_build_object('preferred_tier', 'cheap', 'fallback_tier', 'medium', 'task_ceiling_tier', 'strong', 'reasoner_key', 'dify'),
    'migration', '0161', 'assistants', probe_key, 'update', row_before,
    jsonb_build_object('preferred_tier', 'cheap', 'fallback_tier', 'medium', 'task_ceiling_tier', 'strong', 'reasoner_key', 'dify')
  );
  if not (write_result ->> 'ok')::boolean then
    raise exception '0161: admin_audited_write did not report ok=true — %', write_result;
  end if;

  select preferred_tier, fallback_tier, task_ceiling_tier, reasoner_key
    into row_after from public.assistants where key = probe_key;
  if row_after.preferred_tier is distinct from 'cheap'
     or row_after.fallback_tier is distinct from 'medium'
     or row_after.task_ceiling_tier is distinct from 'strong'
     or row_after.reasoner_key is distinct from 'dify' then
    raise exception '0161: probe row after the write is %, expected all four fields set — the write this migration fixed did not actually take.', row_after;
  end if;

  delete from public.role_assistants where assistant_key = probe_key;
  delete from public.assistant_tools where assistant_key = probe_key;
  delete from public.channels where assistant_key = probe_key;
  delete from public.assistants where key = probe_key;
end $$;
