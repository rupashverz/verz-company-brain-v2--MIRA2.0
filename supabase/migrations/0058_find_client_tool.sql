-- 0058: register find_client, the search-and-load-in-one-call tool.
--
-- Measured on 2026-08-17: the database is 4% of a question's ~30 seconds and
-- the model is the other 96%, spread across sequential round trips. Nearly
-- every "tell me about client X" question ran search_clients and then
-- client_360 in a fixed order, so making the model ask twice cost a whole
-- round trip — about 7 seconds — to learn something we already knew it wanted.
-- It also cost a second full resend of the conversation, so merging them is
-- cheaper as well as faster.
--
-- `client.read`, NOT `client.search`, and the difference matters. find_client
-- returns exactly what client_360 returns, so granting it on the weaker
-- capability would hand every full client record to anyone who could merely
-- search — a quiet privilege escalation through a convenience wrapper. A tool
-- inherits the permission of the MOST it can reveal, never of the way in.
--
-- search_clients stays registered and enabled: "how many clients have Group in
-- the name" wants a candidate list, not forty full records, and someone with
-- search but not read must still be able to ask it.

insert into assistant_tools (assistant_key, tool_name, permission_key, enabled)
values ('mira', 'find_client', 'client.read', true)
on conflict (assistant_key, tool_name) do update
  set permission_key = excluded.permission_key,
      enabled        = excluded.enabled;
