-- Verz Company Brain — 0171: record what actually gates `client_tickets`,
-- because 0158 says one thing and the database holds another.
--
-- 0158 added the `client_tickets` tool and tried to map its permission with:
--
--   insert into permissions (key, capability_key, ...)
--   values ('tickets.read', 'client.records', ...)
--   on conflict (key) do nothing;
--
-- `tickets.read` has existed since 0029, mapped to capability **`tickets`**.
-- So the conflict clause fired, the 0029 row survived, and the insert was a
-- silent no-op — while 0158's header explains at length that the tool is
-- *"mapped to the SAME capability client.read/client.search already require
-- (client.records) — deliberately not a new capability"*. That sentence has
-- never been true of this database.
--
-- Found independently by two separate reviews on 2026-08-29, then settled by
-- query rather than by reading:
--
--   select capability_key from permissions where key = 'tickets.read';
--   -> 'tickets'
--
-- ── THE DECISION: KEEP `tickets`, FIX THE DOCUMENTATION ─────────────────────
--
-- The instinct is to make the database match the migration. That would be
-- backwards. `tickets` is the STRICTER and more sensible gate — a ticket tool
-- asking for the tickets capability is what a reader would expect, and
-- `client.records` would widen ticket history to anyone holding basic client
-- search. Changing a live gate to match a comment, in the LOOSER direction, to
-- fix a documentation error, is the worst available trade.
--
-- ── AND IT CHANGES NOBODY, WHICH IS WHY NOTHING BROKE ───────────────────────
--
-- Measured before deciding: no role holds `client.records` without also
-- holding `tickets`. `viewer` holds neither; every other non-suspended role
-- holds both. So the two gates select the identical population today and the
-- no-op was invisible. That is exactly why it survived — and why the assertion
-- below pins it, so the day a role is created with records-but-not-tickets
-- somebody is told, rather than discovering it from a support ticket.
--
-- No behaviour changes here. This migration exists so the database carries the
-- true statement, since `comment on` is the one place a future reader looks
-- that cannot drift from the schema it describes.

comment on table public.permissions is
  'Tool-level permission keys and the capability each requires. NOTE (0171): permissions row tickets.read maps to capability `tickets`, NOT `client.records` - migration 0158 attempted to remap it with `on conflict do nothing` against the row 0029 had already created, so that insert was a silent no-op and 0158 header is wrong about it. `tickets` is kept deliberately: it is the stricter gate, and client.records would widen ticket history to anyone with basic client search.';

do $$
declare
  v_capability text;
  v_leaky int;
begin
  select capability_key into v_capability
    from public.permissions where key = 'tickets.read';

  if v_capability is distinct from 'tickets' then
    raise exception '0171: tickets.read maps to %, expected tickets - 0158 or a later migration changed the gate; re-read 0171 header before assuming which is right.', v_capability;
  end if;

  -- THE ASSERTION THAT EARNS ITS KEEP. The no-op was harmless only because the
  -- two capabilities select the same people. Pin that, so the day it stops
  -- being true it is a failure rather than a surprise.
  select count(*) into v_leaky
    from public.role_capabilities rc_records
   where rc_records.capability_key = 'client.records'
     and not exists (
       select 1 from public.role_capabilities rc_tickets
        where rc_tickets.role_key = rc_records.role_key
          and rc_tickets.capability_key = 'tickets'
     );

  if v_leaky > 0 then
    raise exception '0171: % role(s) now hold client.records without tickets. The two gates no longer select the same population, so 0158 no-op has become a real difference - decide which gate client_tickets should use before proceeding.', v_leaky;
  end if;
end
$$;
