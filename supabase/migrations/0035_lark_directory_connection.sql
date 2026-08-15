-- 0035 — the staff directory is a connection too.
--
-- 0029 seeded three connections: laravel, lark, freshdesk. Those are MIRA's
-- DATA sources — what it reads to answer a question. The Lark user directory
-- is not one of those: it feeds access control, which spans every assistant,
-- so it belongs to the platform rather than to MIRA.
--
-- It is added here anyway, and deliberately NOT linked into assistant_sources,
-- because it is currently the most important scheduled job in the system and
-- the console could not show its health at all. The one sync whose failure
-- would silently freeze access control was the one with nowhere to report.
--
-- The distinction is worth keeping rather than collapsing: §2.5 of
-- docs/ROADMAP.md is the Platform area, and this is its first real inhabitant.

insert into connections (key, name, kind, status, schedule)
values (
  'lark_directory',
  'Lark staff directory',
  'lark_contact',
  'active',
  'nightly (GitHub Actions) + real-time contact.user.* events'
)
on conflict (key) do update
  set name     = excluded.name,
      schedule = excluded.schedule;

comment on table connections is
  'External systems the Brain reads. Some are an assistant''s data sources (see assistant_sources); some, like the staff directory, are platform-wide.';
