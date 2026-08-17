-- 0059 — the audit log becomes append-only, 2026-08-17. Roadmap §2.10.1.4.
--
-- `audit_logs` has recorded every role change, every group approval, every
-- prompt save and every export since 0001, with the actor and the before/after.
-- It is what answers "who changed Poonam's role, and when" after the first
-- surprise. In 58 migrations nothing ever stopped it being rewritten: no
-- policy, no revoke, no trigger. Every admin route runs as `service_role`, so
-- one UPDATE from application code, or one hand-run statement, could edit the
-- record of what happened and leave no trace that it had.
--
-- **An audit trail the application can rewrite is not an audit trail.** It is
-- a log that happens to be true so far.
--
-- TWO MECHANISMS, ON PURPOSE, and they fail differently:
--
--   REVOKE is the boundary. `service_role` is a normal role in Postgres, not a
--   superuser, so a revoked privilege genuinely cannot be exercised by the
--   application no matter what its code says. This is the one that holds.
--
--   The trigger is the backstop and the EXPLANATION. A revoke produces
--   "permission denied for table audit_logs", which reads like a
--   misconfiguration and sends whoever hits it looking for a grant to add. The
--   trigger names the rule instead, so the next person meets the decision
--   rather than what looks like a bug. It also still fires for a role that was
--   granted privileges later by somebody who did not read this file.
--
-- Same reasoning as the super-admin lock in 0055: the trigger is the boundary
-- and the route handler is courtesy. Here it is the other way round, and the
-- pair is what makes the intent legible.
--
-- INSERT stays open to everything that writes today: the console, all three
-- syncs, the reasoner, the webhooks. Nothing about recording MORE is restricted.
--
-- RETENTION IS A SEPARATE DECISION and is deliberately not taken here (§2.5.3.3
-- has been open since 2026-08-16). When it is taken it needs a deliberate,
-- privileged path — a `SECURITY DEFINER` function that deletes by age and
-- records that it did — not a quiet re-grant of DELETE to the application. If
-- you find yourself about to write `GRANT DELETE ... TO service_role` to make a
-- cleanup job work, that is the moment this migration exists for.

-- ---------------------------------------------------------------------------
-- 1. The boundary
-- ---------------------------------------------------------------------------
revoke update, delete, truncate on table public.audit_logs from anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. The backstop, which is also the explanation
-- ---------------------------------------------------------------------------
create or replace function public.audit_logs_are_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'audit_logs is append-only (migration 0059): % is not permitted. Correct a wrong entry by INSERTing the correction, so both the mistake and the fix stay visible. Retention is roadmap 2.5.3.3 and needs its own SECURITY DEFINER path, not a re-grant.',
    tg_op;
end;
$$;

drop trigger if exists trg_audit_logs_append_only on public.audit_logs;
create trigger trg_audit_logs_append_only
  before update or delete on public.audit_logs
  for each row execute function public.audit_logs_are_append_only();

comment on table public.audit_logs is
  'Append-only since 0059. INSERT freely; UPDATE and DELETE are revoked and additionally refused by trg_audit_logs_append_only. Fix a wrong entry with a new entry.';
