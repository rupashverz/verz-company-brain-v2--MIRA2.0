-- Verz Company Brain — 0192: `channels` is addressable by `key`.
--
-- ── SPLIT OUT OF 0191, WHICH WAS ALREADY APPLIED ──────────────────────────
--
-- The key-column allowlist was discovered a minute after 0191 landed. The
-- instinct is to append to 0191 and re-push; `supabase db push` then answers
-- "Remote database is up to date" and runs nothing, leaving the FILE saying
-- something the database never executed. That divergence is invisible — the
-- migration is recorded as applied, its text has grown, and only a replay
-- against a fresh database would ever behave differently from production.
--
-- CLAUDE.md's rule about migration numbers is about collision. This is the
-- same instinct pointed at content: an applied migration is a record of what
-- ran, not a document to keep editing.
--
-- ── WHY 0191 WAS NOT ENOUGH ───────────────────────────────────────────────
--
-- 0191 made `channels.status` settable, and the call still failed:
--
--   admin_audited_write: key is not an allowed key column on channels
--
-- 0076 keeps TWO lists on purpose — `admin_writable_fields` for what may be
-- SET, `admin_writable_keys` for what may appear in the WHERE — so a column
-- can be matchable without being settable, and the reverse. `channels` had
-- neither entry, so it was not addressable through this path at all. Two
-- guards, two separate errors, each found only by actually calling the thing
-- rather than by reading the route.
--
-- `key` only. Adding `assistant_key` would let a single call re-point every
-- door of an agent at once — not an operation anything needs, and a large
-- blast radius to leave lying about for the convenience of a WHERE clause.

insert into public.admin_writable_keys (table_name, column_name) values
  ('channels', 'key')
on conflict do nothing;

do $$
begin
  if not exists (
    select 1 from public.admin_writable_keys
     where table_name = 'channels' and column_name = 'key'
  ) then
    raise exception '0192: channels.key is still not an allowed key column.';
  end if;

  -- The pause control addresses ONE door at a time. If this ever appears,
  -- something has widened the blast radius of a WHERE clause.
  if exists (
    select 1 from public.admin_writable_keys
     where table_name = 'channels' and column_name = 'assistant_key'
  ) then
    raise exception '0192: channels.assistant_key must not be a key column - it addresses every door of an agent at once.';
  end if;
end
$$;
