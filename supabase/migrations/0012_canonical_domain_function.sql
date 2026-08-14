-- Verz Company Brain — 0012: canonical_domain() as one immutable function
--
-- Replaces the inline expression from 0009/0011. Two reasons, both real:
--
--   1. CORRECTNESS. 0011 used btrim(), which trims SPACES ONLY — not tabs
--      or newlines. Two live rows whose primary_url began with a newline
--      ("   \nwww.wrinkledpages.sg\n \n") therefore still started with \n
--      after btrim, so the '^www\.' strip didn't match and the cut-at-first-
--      whitespace step reduced the whole value to an empty string -> NULL.
--      The JS twin used .trim(), which DOES strip newlines, and returned
--      "wrinkledpages.sg". Exactly the silent divergence that produces
--      duplicate clients. Caught by scripts/check-domain-parity.mjs, which
--      compares both implementations across every real row.
--
--   2. SINGLE DEFINITION. 0011 had to repeat the same four nested
--      regexp_replace calls twice (once in the CASE test, once in the
--      result) because a generated column can't reference a CTE. Two copies
--      of one rule is two things to keep in step; a function is one.
--
-- Marked IMMUTABLE so it's legal in a generated column: same input always
-- gives the same output, no table or setting access.
--
-- apps/web/scripts/canonical-domain.mjs mirrors this exactly and MUST be
-- changed in lockstep. scripts/check-domain-parity.mjs proves they agree —
-- run it after touching either side.

create or replace function canonical_domain(raw text)
returns text
language sql
immutable
strict
as $$
  select nullif(
    case
      when candidate ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
        then candidate
      else null
    end,
    '')
  from (
    select regexp_replace(
             regexp_replace(
               regexp_replace(
                 -- strip markdown links, lowercase, drop leading whitespace
                 regexp_replace(lower(regexp_replace(raw, '\[([^\]]*)\]\([^)]*\)', '\1', 'g')), '^[[:space:]]+', ''),
                 '^https?://', ''),
               '^www\.', ''),
             -- cut at the first character that can't be in a hostname:
             -- path, query, fragment, and every real multi-value separator
             '[/?#,&[:space:]].*$', '') as candidate
  ) normalized
$$;

comment on function canonical_domain(text) is
  'Canonical bare hostname from a messy url-ish string, or NULL if it holds no usable domain. Mirrored exactly by apps/web/scripts/canonical-domain.mjs — verify with scripts/check-domain-parity.mjs after changing either.';

drop index if exists idx_websites_domain;
alter table websites drop column domain;

alter table websites
  add column domain text generated always as (canonical_domain(coalesce(primary_url, ''))) stored;

create index idx_websites_domain on websites (domain);

comment on column websites.domain is
  'Canonical bare hostname derived from primary_url, or NULL when primary_url holds no usable domain (free text like "Mobile App"). Generated — never write to this directly. Match and search on this, not primary_url.';
