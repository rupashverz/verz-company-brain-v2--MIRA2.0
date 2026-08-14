-- Verz Company Brain — 0014: client_aliases, so merges survive a re-sync
--
-- THE PROBLEM THIS SOLVES, observed for real
--
-- Merging duplicate clients is not durable on its own. Laravel has no
-- clients table: every maintenances row carries `client_name` as text, and
-- the sync resolves it by matching the project URL first and falling back
-- to the client name. So after "Agnes" was merged into "Hong Seh Marine Pte
-- Ltd", the very next Laravel sync hit a maintenance row whose client_name
-- is still "Agnes" and whose project_url does not resolve to any website —
-- found no client called "Agnes" any more, and helpfully created her again.
-- Every merge would be partially undone on every sync, forever.
--
-- An alias table is the missing piece: it remembers that the NAME "Agnes"
-- now means the client "Hong Seh Marine Pte Ltd", so the name-matching
-- fallback resolves to the survivor instead of creating a duplicate.
--
-- WHY THIS IS NOT NAME-BASED MERGING (the thing that created the fictional
-- "Ace" client). Nothing here decides that two records are the same company.
-- The merge decision is made elsewhere and rests on a SHARED DOMAIN plus,
-- for most rows, a shared contact email domain. This table only records a
-- conclusion already reached and verified, so it doesn't have to be
-- re-derived — and so a human's merge decision isn't silently reverted by
-- the next scheduled sync.
--
-- alias is UNIQUE. If a later merge tries to claim an alias already pointing
-- at a different client, that is genuinely ambiguous ("Ann" could belong to
-- two companies) and the insert is skipped and reported rather than
-- overwriting — same rule the syncs follow for ambiguous name matches.

create table client_aliases (
  alias text primary key,           -- normalized: lowercased, whitespace collapsed
  client_id uuid not null references clients(id) on delete cascade,
  source text not null,             -- which process recorded it, e.g. 'merge-duplicate-clients'
  note text,                        -- the evidence, so it can be audited later
  created_at timestamptz not null default now()
);

create index idx_client_aliases_client on client_aliases (client_id);

alter table client_aliases enable row level security;

create policy "client_aliases readable by authenticated"
  on client_aliases for select to authenticated using (true);

comment on table client_aliases is
  'Former client names that now resolve to a surviving client after a merge. Consulted by the Laravel and Lark syncs during name-based fallback resolution so a merge is not undone on the next run. ON DELETE CASCADE: if the surviving client is ever deleted the alias is meaningless.';
