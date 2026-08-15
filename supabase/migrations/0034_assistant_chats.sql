-- 0034 — which group chats an assistant is allowed to work in.
--
-- WHY
--
-- Rupash: "Currently, anyone can add MIRA to the group. can you restrict that
-- only the Lark User Name Rupash is able to add MIRA in the Group."
--
-- Until now group chats were the hole in the access model. The DM allowlist
-- meant only Rupash could talk to MIRA one-to-one, and 0029 gave us per-person
-- capabilities — but ANY tenant user could drop MIRA into ANY group, and every
-- message there was answered. So the whole RBAC layer could be walked around by
-- creating a group.
--
-- Two things are deliberately separated here, because they are different
-- questions and conflating them is what makes access models rot:
--
--   * WHO may speak to an assistant  -> employees.role_key + adjustments (0029)
--   * WHERE the assistant may work   -> this table
--
-- A person who holds `client.records` still gets nothing in an unapproved
-- group, and an approved group still gives nobody a capability they lack. Deny
-- beats grant on both axes.
--
-- KEYED BY ASSISTANT, NOT GLOBAL. Rupash: "there may be many such agents in
-- future like MIRA, TIRA etc." TIRA will live in different groups from MIRA,
-- and a single `allowed_chats` list would force one of them to be wrong. The
-- composite primary key means adding TIRA is rows, not a schema change.
--
-- The default is 'blocked', which is the entire point: a chat nobody approved
-- is refused, rather than a chat nobody REMEMBERED to block being allowed.

create table if not exists assistant_chats (
  assistant_key         text not null references assistants(key) on delete cascade,
  chat_id               text not null,
  name                  text,
  status                text not null default 'blocked'
                          check (status in ('approved', 'blocked')),
  -- Who put the assistant here. Kept as the raw open_id as well as the
  -- resolved employee, because the interesting case is precisely the one where
  -- the person ISN'T in the directory — that row still has to be readable
  -- afterwards, and a null FK would lose the only identifying detail we have.
  added_by_open_id      text,
  added_by_employee_id  uuid references employees(id) on delete set null,
  added_at              timestamptz not null default now(),
  decided_by            uuid references employees(id) on delete set null,
  decided_at            timestamptz,
  last_message_at       timestamptz,
  message_count         int not null default 0,
  note                  text,
  primary key (assistant_key, chat_id)
);

create index if not exists idx_assistant_chats_status
  on assistant_chats (assistant_key, status);

comment on table assistant_chats is
  'Group chats an assistant may work in. Default blocked — an unapproved chat is refused, not allowed by omission.';
comment on column assistant_chats.added_by_open_id is
  'Raw Lark open_id of whoever added the assistant, kept even when they resolve to no employee — that is the case worth being able to read later.';

-- Atomic counter, same shape and same reason as touch_employee (0030): two
-- messages landing in the same group at once must not lose a count to a
-- read-modify-write race, and this doubles as "is this group actually used"
-- for the console.
create or replace function touch_assistant_chat(p_assistant_key text, p_chat_id text)
returns void
language sql
as $$
  update assistant_chats
     set last_message_at = now(),
         message_count   = message_count + 1
   where assistant_key = p_assistant_key
     and chat_id       = p_chat_id;
$$;

-- Seed the one group MIRA is already in, confirmed live via GET /im/v1/chats:
-- "Maintenance Team" (oc_d9d1e5a9fc76b303e4724f23c4b85b50), owned by Rupash.
--
-- Without this the very first deploy of the gate would silently stop answering
-- in the one group that legitimately uses MIRA — shipping an access control
-- that locks out the actual users is not a safe default, it is an outage.
insert into assistant_chats (assistant_key, chat_id, name, status, note, decided_at)
values (
  'mira',
  'oc_d9d1e5a9fc76b303e4724f23c4b85b50',
  'Maintenance Team',
  'approved',
  'Pre-existing group, owned by Rupash. Approved in migration 0034 so enabling the gate did not cut off the group already using MIRA.',
  now()
)
on conflict (assistant_key, chat_id) do nothing;
