-- Verz Company Brain — 0003: AI operations + audit trail
-- Every AI conversation, decision and action is logged here from day one.
-- This is what makes Phase 8 (AI Actions) and Phase 10 (Autonomous Maintenance)
-- reviewable and safe: nothing the AI does is invisible.

create table if not exists ai_conversations (
  id uuid primary key default gen_random_uuid(),
  channel text not null, -- 'lark' | 'freshdesk' | 'web_ui' | 'api'
  requested_by_employee_id uuid references employees(id),
  requested_by_client_contact_id uuid references contacts(id),
  client_id uuid references clients(id),
  question text not null,
  model_used text, -- e.g. 'claude-sonnet', 'minimax-abab', identifies which tier answered
  answer text,
  confidence numeric(4,3), -- 0..1, self-reported or heuristic
  latency_ms integer,
  created_at timestamptz not null default now()
);
create index if not exists idx_ai_conversations_client on ai_conversations(client_id);
create index if not exists idx_ai_conversations_created on ai_conversations(created_at);

-- A "decision" is a discrete judgment the AI made while answering or acting:
-- e.g. classifying a ticket, choosing a root cause, deciding to escalate.
create table if not exists ai_decisions (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid references ai_conversations(id) on delete set null,
  ticket_id uuid references tickets(id) on delete set null,
  decision_type text not null, -- 'classification' | 'root_cause' | 'escalation' | 'reply_draft'
  reasoning text,
  inputs jsonb, -- snapshot of what data was retrieved/considered
  output jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_ai_decisions_conversation on ai_decisions(conversation_id);
create index if not exists idx_ai_decisions_ticket on ai_decisions(ticket_id);

-- An "action" is anything the AI attempted to DO in the outside world
-- (as opposed to just answering a question). risk_tier drives whether
-- approval is required before execution — see docs/PERMISSIONS.md.
create table if not exists ai_actions (
  id uuid primary key default gen_random_uuid(),
  decision_id uuid references ai_decisions(id) on delete set null,
  ticket_id uuid references tickets(id) on delete set null,
  website_id uuid references websites(id) on delete set null,
  action_type text not null, -- e.g. 'clear_cache', 'update_dns', 'restart_service', 'send_reply'
  risk_tier text not null default 'low', -- 'low' | 'medium' | 'high'
  requires_approval boolean not null default true,
  approved_by_employee_id uuid references employees(id),
  approved_at timestamptz,
  status text not null default 'pending', -- pending | approved | rejected | executed | failed | verified
  parameters jsonb,
  result jsonb,
  executed_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_ai_actions_status on ai_actions(status);
create index if not exists idx_ai_actions_risk on ai_actions(risk_tier);

-- Append-only audit log. Every write the AI (or an automation) makes to any
-- Company Brain table should also insert a row here — enforce via app-layer
-- writes in apps/web/lib, not by trusting callers.
create table if not exists audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_type text not null, -- 'ai' | 'employee' | 'system' | 'n8n_workflow'
  actor_id text, -- employee id, workflow name, or model identifier
  entity_table text not null,
  entity_id uuid,
  action text not null, -- 'create' | 'update' | 'delete' | 'ai_action_executed'
  before jsonb,
  after jsonb,
  metadata jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_logs_entity on audit_logs(entity_table, entity_id);
create index if not exists idx_audit_logs_created on audit_logs(created_at);
