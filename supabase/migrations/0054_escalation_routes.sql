-- 0054 — who to hand a question to when MIRA cannot answer it.
--
-- Until now every refusal ended "ask Rupash", which is correct for one person
-- and wrong for a company. Rupash's routing, 2026-08-16:
--
--   maintenance questions  -> Maria, Poonam, Akashdeep (the Freshdesk agents)
--   maintenance renewals   -> Jen
--   domain/hosting/SSL/email renewals -> Janice
--   anything they cannot answer, or high-risk / sensitive -> Elly (supervisor)
--
-- A TABLE, NOT A PROMPT CONSTANT. People leave, change desks and swap
-- responsibilities; a name hardcoded in a prompt means a deploy to fix a
-- routing error, and nobody will remember it is there. This is also the kind of
-- thing Rupash has repeatedly asked to be editable from the console rather than
-- from code.
--
-- FOREIGN KEY TO employees, so a route cannot name somebody who is not in the
-- directory, and ON DELETE CASCADE so removing a person cannot leave MIRA
-- confidently directing people to a colleague who has left. The failure of a
-- missing route is visible and mild — MIRA falls back to the default. The
-- failure of a stale route is invisible and sends real client escalations into
-- a void.
--
-- TWO SEPARATE THINGS, DELIBERATELY NOT MERGED. `topic` is what the question is
-- ABOUT; `escalate_when` is why it is leaving MIRA. Elly is the route for RISK,
-- not for uncertainty: an answer MIRA is merely unsure about goes to the agents
-- like any other question, while a sensitive or high-consequence one goes to
-- her even when MIRA is confident. Collapsing those two tests into one field
-- would send her everything, which is the same as sending her nothing.

create table if not exists escalation_routes (
  id            uuid primary key default gen_random_uuid(),
  assistant_key text not null references assistants(key) on delete cascade,
  /* What the question is about: 'maintenance' | 'renewal_maintenance' |
     'renewal_service' | 'risk' | 'default'. Deliberately not an enum — a new
     topic should be an insert, not a migration. */
  topic         text not null,
  employee_id   uuid not null references employees(id) on delete cascade,
  /* Several people can hold one topic (the three Freshdesk agents do). Lower
     sorts first; MIRA names them in this order. */
  priority      int not null default 100,
  /* Shown to the asker, in MIRA's own words: "handles maintenance plan
     renewals". Without it a name is just a name, and the person being sent to
     Janice does not know why. */
  note          text,
  active        boolean not null default true,
  created_at    timestamptz not null default now()
);

create index if not exists idx_escalation_routes_lookup
  on escalation_routes (assistant_key, topic, priority)
  where active;

comment on table escalation_routes is
  'Who a question goes to when MIRA cannot answer it. A table rather than a prompt constant because people change roles and a hardcoded name means a deploy to fix a misdirected escalation.';
comment on column escalation_routes.topic is
  'What the question is ABOUT. Kept separate from why it is escalating: "risk" routes to the supervisor even when MIRA is confident, while uncertainty on any other topic routes to the agents.';

-- Seed from Rupash's own routing. Matched on email, which is the identity rule
-- this project settled on: names are not unique — "Akash" matched two people in
-- the directory, and Freshdesk's agent list is what resolved it to Akashdeep.
insert into escalation_routes (assistant_key, topic, employee_id, priority, note)
select 'mira', v.topic, e.id, v.priority, v.note
from (values
  ('maintenance',         'maria@verzdesign.com',        10, 'maintenance and support tickets'),
  ('maintenance',         'poonam.verz19@gmail.com',     20, 'maintenance and support tickets'),
  ('maintenance',         'akashdeep23.verz@gmail.com',  30, 'maintenance and support tickets'),
  ('renewal_maintenance', 'jen@verzdesign.com',          10, 'handles maintenance plan renewals'),
  ('renewal_service',     'janice.verz@gmail.com',       10, 'handles domain, hosting, SSL and email renewals'),
  ('risk',                'elly@verzdesign.com',         10, 'supervisor — anything high-risk, sensitive, or the agents cannot answer'),
  ('default',             'elly@verzdesign.com',         50, 'supervisor')
) as v(topic, email, priority, note)
join employees e on lower(e.email) = v.email
on conflict do nothing;
