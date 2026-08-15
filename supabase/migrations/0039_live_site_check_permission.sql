-- 0039 — live_site_check: reality, not the record.
--
-- Every expiry answer MIRA gives comes from a date a human typed into a Lark
-- row. That is fine until the record and reality disagree, and they disagree in
-- both directions:
--
--   * a certificate renewed and the row never updated -> MIRA warns about an
--     expiry that already passed harmlessly
--   * a row marked renewed when the certificate was NOT -> MIRA reassures
--     somebody about a site days from a browser warning
--
-- The second costs Verz a client conversation, and no amount of querying our
-- own database can catch it, because our database is the thing that is wrong.
-- The certificate is the only authority on when the certificate expires.
--
-- MAPPED TO `renewals`, NOT A NEW CAPABILITY. Rupash asked for seven "few
-- enough to hold in your head", and this answers the same question renewals
-- already covers — when does this expire — just from a better source. A tool
-- joining an existing capability is the indirection working as designed: every
-- role that already holds renewals picks this up, and the Roles matrix needs no
-- revisiting.
insert into permissions (key, capability_key, description)
values ('renewals.live_check', 'renewals',
        'Check a site as it is now — reachability, the live SSL certificate, DNS — and flag where that disagrees with our records.')
on conflict (key) do nothing;

insert into assistant_tools (assistant_key, tool_name, permission_key, enabled)
values ('mira', 'live_site_check', 'renewals.live_check', true)
on conflict (assistant_key, tool_name) do update set enabled = true;
