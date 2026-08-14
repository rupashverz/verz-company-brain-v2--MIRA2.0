-- Verz Company Brain — 0009: canonical domain on websites
--
-- WHY THIS EXISTS
--
-- `websites.primary_url` holds whatever the source system happened to
-- store, and the real data is inconsistent in every possible way at once
-- (measured against 3,583 live rows before this migration):
--   * 230 rows carried literal markdown link syntax that leaked out of
--     Lark's ndjson export — "[www.x.com](http://www.x.com)"
--   * 2,217 had a protocol prefix, 1,366 did not
--   * 782 had a "www." prefix, the rest did not
--   * 1,985 had a trailing slash, the rest did not
--   * a handful hold SEVERAL urls in one field, newline-separated
--
-- Every one of those is the same website to a human, and Rupash's own
-- description of how staff search names exactly these permutations. Two
-- separate classes of bug come from matching on the raw column:
--   1. Sync resolution misses an existing website and creates a duplicate
--      client (this is what broke Laravel<->Lark bridging for 98.7% of
--      shared domains — see sync-lark.mjs's family-resolution comment).
--   2. Search misses records that plainly exist.
--
-- Both were previously "fixed" by normalizing in application code. That is
-- not enough: it only works where someone remembered to call the helper,
-- and every new read path is a fresh chance to forget. A GENERATED column
-- moves the guarantee into Postgres — it cannot drift from primary_url,
-- cannot be forgotten by a sync script, and is computed identically for
-- every reader.
--
-- Deliberately NOT unique: duplicate domains genuinely exist in the data
-- today (~21 pairs, most spanning two client rows that should be one), and
-- a unique constraint here would make the next sync fail outright rather
-- than report the problem. sync-verify.mjs checks the duplicate count
-- instead, so it surfaces as a loud failed check with examples.

alter table websites
  add column domain text
  generated always as (
    regexp_replace(
      regexp_replace(
        regexp_replace(
          lower(btrim(regexp_replace(coalesce(primary_url, ''), '\[([^\]]*)\]\([^)]*\)', '\1', 'g'))),
          '^https?://', ''),
        '^www\.', ''),
      '[/?#[:space:]].*$', '')
  ) stored;

create index idx_websites_domain on websites (domain);

comment on column websites.domain is
  'Canonical bare hostname derived from primary_url (markdown stripped, lowercased, protocol/www/path removed). Generated — never write to this directly. Match and search on this, not primary_url.';
