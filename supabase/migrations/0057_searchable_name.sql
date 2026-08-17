-- 0057: spacing, case and punctuation stop mattering in a name search.
--
-- Rupash asked MIRA about "CareCorner" and got nothing. The client is on file,
-- and only "Care Corner" — with the space — found it. His instruction:
--
--   "it will give the result and should show the result instead of assuming
--    don't have for not having space or capital letter or small cap etc."
--
-- He is right, and this was HALF fixed already, which is the interesting part.
-- `search_clients` de-spaces a MULTI-WORD query so "Care Corner" can match the
-- domain `carecorner.org.sg`. It never does the reverse: a one-word query is
-- passed through untouched, so `ilike '%CareCorner%'` is compared against the
-- stored text "Care Corner" and cannot match. One direction of a two-way
-- problem reads as solved until somebody types it the other way round.
--
-- WHY GENERATED COLUMNS RATHER THAN `replace()` IN THE QUERY. The exact same
-- decision as `websites.domain` in 0009-0012: a normalisation that lives in
-- application code is one a future read path can forget, and then two callers
-- disagree about whether a client exists. Stored beside the value it derives
-- from, it cannot drift and no query can skip it. It also indexes, which
-- `replace(lower(name), ...)` in a WHERE clause would not.
--
-- WHAT IT STRIPS: everything that is not a letter or a digit, then lowercases.
-- So "Care Corner", "CareCorner", "CARE-CORNER" and "care  corner" all reduce
-- to `carecorner`, and matching is done normalised-against-normalised so the
-- query and the stored value meet in the middle rather than one being bent
-- toward the other.

create or replace function searchable_name(value text)
returns text
language sql
immutable
as $$
  select nullif(regexp_replace(lower(coalesce(value, '')), '[^a-z0-9]+', '', 'g'), '')
$$;

comment on function searchable_name(text) is
  'Lowercase, strip every non-alphanumeric. "Care Corner" and "CareCorner" both '
  'become carecorner. IMMUTABLE so it is legal in a generated column. Keep it '
  'that way: making it depend on anything external breaks every column below.';

-- The four places a company or person name is actually stored. `websites.domain`
-- already has its own normalisation (canonical_domain) and is deliberately left
-- alone — a domain has different rules and its own function.
alter table clients
  add column if not exists name_searchable text
  generated always as (searchable_name(name)) stored;

alter table maintenance_plans
  add column if not exists project_name_searchable text
  generated always as (searchable_name(project_name)) stored;

alter table contacts
  add column if not exists full_name_searchable text
  generated always as (searchable_name(full_name)) stored;

alter table client_aliases
  add column if not exists alias_searchable text
  generated always as (searchable_name(alias)) stored;

-- Every one of these is queried as `%needle%`, so a btree is useless and
-- pg_trgm's GIN index is what actually serves a leading-wildcard LIKE.
create extension if not exists pg_trgm;

create index if not exists idx_clients_name_searchable
  on clients using gin (name_searchable gin_trgm_ops);
create index if not exists idx_plans_project_name_searchable
  on maintenance_plans using gin (project_name_searchable gin_trgm_ops);
create index if not exists idx_contacts_full_name_searchable
  on contacts using gin (full_name_searchable gin_trgm_ops);
create index if not exists idx_aliases_alias_searchable
  on client_aliases using gin (alias_searchable gin_trgm_ops);

comment on column clients.name_searchable is
  'Generated from name via searchable_name(). Search against this with a query '
  'put through the SAME function, so spacing, case and punctuation stop being '
  'the difference between finding a client and reporting they do not exist.';
