-- Verz Company Brain — 0011: make websites.domain reject non-domains
--
-- Refines the generated column added in 0009. Two defects surfaced when it
-- was matched against Laravel's real `project_url` values, which are far
-- messier than "a url with some formatting variance":
--
--   1. MULTI-VALUE FIELDS. One field routinely holds several urls at once,
--      separated by newlines, commas, spaces or "&". 0009 only cut at
--      /, ? , # and whitespace, so
--        "http://www.taisin.com.sg,http://www.taisin.com.my ..."
--      normalized to "taisin.com.sg,http:" instead of "taisin.com.sg".
--
--   2. FREE TEXT. Some project_url values are not urls at all — real
--      examples: "Mobile App", "All Multi9 projects", "Digital Roundabout",
--      "Released Live app in App Store", "https : //fboconsultation.com/".
--      0009 happily reduced these to "mobile", "all", "digital",
--      "released", "https" — and because those become the join key, TWO
--      UNRELATED CLIENTS whose project_url both began "Released..." looked
--      like they shared a domain. A false match is worse than no match: it
--      merges clients that have nothing to do with each other.
--
-- So: cut at any character that cannot appear in a hostname (adding "," and
-- "&"), then return NULL unless the result actually looks like a domain —
-- dot-separated alphanumeric/hyphen labels. NULL is the correct answer for
-- "Mobile App"; it simply carries no domain, and a null never joins to
-- another null in the matching code.
--
-- apps/web/scripts/canonical-domain.mjs is the JS twin of this expression
-- and MUST be changed in lockstep — the sync scripts compare keys they
-- compute themselves against the values Postgres computes here, so any
-- divergence silently produces duplicate clients.

drop index if exists idx_websites_domain;
alter table websites drop column domain;

alter table websites
  add column domain text
  generated always as (
    nullif(
      case
        when regexp_replace(
               regexp_replace(
                 regexp_replace(
                   lower(btrim(regexp_replace(coalesce(primary_url, ''), '\[([^\]]*)\]\([^)]*\)', '\1', 'g'))),
                   '^https?://', ''),
                 '^www\.', ''),
               '[/?#,&[:space:]].*$', '')
             ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
        then regexp_replace(
               regexp_replace(
                 regexp_replace(
                   lower(btrim(regexp_replace(coalesce(primary_url, ''), '\[([^\]]*)\]\([^)]*\)', '\1', 'g'))),
                   '^https?://', ''),
                 '^www\.', ''),
               '[/?#,&[:space:]].*$', '')
        else null
      end,
      '')
  ) stored;

create index idx_websites_domain on websites (domain);

comment on column websites.domain is
  'Canonical bare hostname derived from primary_url, or NULL when primary_url holds no usable domain (free text like "Mobile App"). Generated — never write to this directly. Match and search on this, not primary_url. Kept in exact lockstep with apps/web/scripts/canonical-domain.mjs.';
