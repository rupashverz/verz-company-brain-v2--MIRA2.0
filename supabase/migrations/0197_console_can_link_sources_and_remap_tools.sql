-- Verz Company Brain — 0197: the last three things the assistant page shows
-- and cannot change.
--
-- Roadmap 2.4.5.4 (link/unlink a source), 2.4.2.3 (re-map a tool to a
-- different permission) and 2.4.7.3 (archive an assistant without deleting its
-- history). All three are already RENDERED on `/admin/assistants/[key]`, and
-- changing any of them has meant a migration.
--
-- ── NO NEW WRITE PATH, FOR THE THIRD TIME ─────────────────────────────────
--
-- Like 0180 and 0191 this adds no function and no privilege. `admin_audited_
-- write` (0076) already performs every mutating admin action so the change and
-- its audit row commit together, and refuses any column not on the two
-- allowlists. A new editable table is a data change, not a SECURITY DEFINER
-- function nobody reviews.
--
-- 0191's lesson is why the assertions at the bottom perform a REAL WRITE: a
-- Pause button shipped that could not write, three times over, because every
-- check in this repository tests that a route REFUSES the wrong caller and
-- none tested that it ACCEPTS the right one.
--
-- ── 2.4.7.3 IS ALREADY POSSIBLE AND THAT IS WORTH SAYING ──────────────────
--
-- `assistants.status` became writable in 0191, and `retired` is the value
-- 0178/0179 already use for the seven collapsed specialists. So archiving
-- needs no schema change — it needs the console to OFFER the value, and the
-- assertion below is here to prove the write really lands rather than to
-- enable it. Recorded because the alternative is a fourth migration adding a
-- column that already exists.
--
-- ── WHAT IS DELIBERATELY NOT WRITABLE ─────────────────────────────────────
--
-- `assistant_tools.tool_name` IS a writable field, and this migration's first
-- draft asserted it must not be — the assertion fired on 0076's own seed and
-- was wrong, not the schema. It has to be settable because 2.4.7.2 ("copy
-- another assistant's tools") INSERTs whole rows, and `admin_audited_write`
-- checks one field list for INSERT and UPDATE alike. The protection against a
-- rename is therefore not the allowlist: it is that no route ever puts
-- `tool_name` in `p_set` for an update, which is a property of the ROUTES and
-- is what `eval:console-writes` reads. Recorded because "the allowlist stops
-- it" was a comfortable and false thing to believe for ten minutes.
--
-- Renaming would matter: the row would detach from the tool the reasoner
-- actually registers, leaving a permission mapping for a name nothing calls —
-- enforcement that reads as configured and does nothing, which this console
-- has shipped once already (`client.money`).
--
-- `channels.key` stays a key and never a field, for the same reason plus a
-- sharper one: `ai_conversations.channel_key` carries it, so renaming a
-- channel would orphan every question ever asked through that door. Adding a
-- channel (2.4.3.4) is therefore NOT enabled here — see the roadmap entry. A
-- `channels` row with no delivery path behind it is a door that leads nowhere,
-- and this console does not need another control that looks configured and is
-- not.

-- ── FIELDS: what may be SET or INSERTed ───────────────────────────────────
insert into public.admin_writable_fields (table_name, column_name) values
  -- 2.4.5.4. Both columns, because linking a source is an INSERT of the whole
  -- row: the table is nothing but its composite key.
  ('assistant_sources', 'assistant_key'),
  ('assistant_sources', 'connection_key'),
  -- 2.4.2.3. `enabled` was already reachable through the existing toggle;
  -- `permission_key` is the new one, and it is the point of the item.
  ('assistant_tools', 'permission_key'),
  ('assistant_tools', 'enabled')
on conflict do nothing;

-- ── KEYS: what may appear in a WHERE ──────────────────────────────────────
insert into public.admin_writable_keys (table_name, column_name) values
  -- Composite. Unlinking needs BOTH halves, or a delete would take every
  -- source off one assistant or the same source off every assistant.
  -- `admin_audited_write` refuses an empty WHERE but cannot know that half a
  -- composite key is not enough, so the ROUTE must always send both — which is
  -- what `eval:console-writes` reads.
  ('assistant_sources', 'assistant_key'),
  ('assistant_sources', 'connection_key'),
  ('assistant_tools', 'assistant_key'),
  ('assistant_tools', 'tool_name')
on conflict do nothing;

do $$
declare
  v_bad text;
  v_perm text;
  v_status text;
begin
  -- 1. THE NEGATIVE ASSERTIONS FIRST — columns that must never become
  -- settable. Written as a check rather than as a comment, because a comment
  -- does not fail.
  select table_name || '.' || column_name into v_bad
    from public.admin_writable_fields
   where (table_name = 'channels'   and column_name = 'key')
      or (table_name = 'assistants' and column_name = 'key')
   limit 1;
  if v_bad is not null then
    raise exception '0197: % must never be a writable FIELD — see the header', v_bad;
  end if;

  -- 2. AND THE POSITIVE ONE, which is the half this repository keeps missing.
  -- A real write, through the real function, on a real row, setting the value
  -- it already holds — so the check is "was this refused?", not "did anything
  -- change?".
  select permission_key into v_perm from public.assistant_tools
   where assistant_key = 'mira' and tool_name = 'search_clients';

  if v_perm is null then
    raise notice '0197: mira/search_clients is absent, so the accept-path could not be proven here';
  else
    perform public.admin_audited_write(
      'update',
      'assistant_tools',
      jsonb_build_object('assistant_key', 'mira', 'tool_name', 'search_clients'),
      jsonb_build_object('permission_key', v_perm),
      'system', '0197-assertion',
      'assistant_tools', 'mira/search_clients', 'assert_writable'
    );
  end if;

  -- 3. Archiving, likewise.
  select status into v_status from public.assistants where key = 'mira';
  if v_status is not null then
    perform public.admin_audited_write(
      'update',
      'assistants',
      jsonb_build_object('key', 'mira'),
      jsonb_build_object('status', v_status),
      'system', '0197-assertion',
      'assistants', 'mira', 'assert_writable'
    );
  end if;

  -- 4. Linking and unlinking, end to end, on a pair that does not exist —
  -- created and removed inside this block so the migration leaves nothing
  -- behind. `tira` (2.4.7.1) is the assistant created to prove the detail page
  -- works against a second row; if it is gone, this half is skipped rather
  -- than faked against `mira`, whose real sources must not be touched.
  if exists (select 1 from public.assistants where key = 'tira')
     and exists (select 1 from public.connections where key = 'freshdesk')
     and not exists (
       select 1 from public.assistant_sources
        where assistant_key = 'tira' and connection_key = 'freshdesk'
     ) then
    perform public.admin_audited_write(
      'insert', 'assistant_sources', null,
      jsonb_build_object('assistant_key', 'tira', 'connection_key', 'freshdesk'),
      'system', '0197-assertion',
      'assistant_sources', 'tira/freshdesk', 'assert_link'
    );
    if not exists (
      select 1 from public.assistant_sources
       where assistant_key = 'tira' and connection_key = 'freshdesk'
    ) then
      raise exception '0197: the link was accepted and no row appeared';
    end if;

    perform public.admin_audited_write(
      'delete', 'assistant_sources',
      jsonb_build_object('assistant_key', 'tira', 'connection_key', 'freshdesk'),
      null, 'system', '0197-assertion',
      'assistant_sources', 'tira/freshdesk', 'assert_unlink'
    );
    if exists (
      select 1 from public.assistant_sources
       where assistant_key = 'tira' and connection_key = 'freshdesk'
    ) then
      raise exception '0197: the unlink was accepted and the row survived';
    end if;
  else
    raise notice '0197: no spare assistant to prove link/unlink against — the console route is covered by eval:console-writes';
  end if;
end
$$;
