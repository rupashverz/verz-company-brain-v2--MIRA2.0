-- 0046 — make the Money capability real, and add the roles Rupash named.
--
-- THE CAPABILITY WAS DECORATIVE. `client.money` has sat in the matrix since
-- 0029, togglable on every role, described as "Contract values, prices, service
-- credits and man-hours" — and it gated nothing. No tool mapped to it, and
-- client_360 spreads whole database rows, so contract values reached everyone.
--
-- Verified rather than reasoned about: asked as a Staff-role user, MIRA
-- returned Beauty Language's contract value and service-credit balance. Staff
-- does not hold client.money.
--
-- A capability that appears in an admin screen and enforces nothing is worse
-- than an absent one, because it reads as a decision somebody made. It is now
-- enforced by field-level redaction in lib/brain/redact.ts.
--
-- SERVICE CREDITS ARE SPLIT OUT OF IT. Rupash: "service credits balances can be
-- visible to staffs as those are not sensitive data." The old description
-- bundled two different things: `hours_remaining` is OPERATIONAL — how much
-- work a client can still draw, which whoever answers the ticket needs — and
-- `contract_value` is COMMERCIAL. Only the second is restricted.

update capabilities
   set description = 'Contract values, plan prices and renewal amounts. NOT service-credit hours — those are operational and come with Client records.'
 where key = 'client.money';

update capabilities
   set description = 'Find clients; see contacts, websites, projects and service-credit hours'
 where key = 'client.records';

-- The two roles Rupash named that did not exist. Both get money: a project
-- manager quoting a variation and a marketer scoping a campaign both need the
-- commercial picture.
insert into roles (key, name, description, is_system, is_default)
values
  ('project_manager', 'Project Manager',
   'Runs delivery. Sees the full client picture including contract values, so a variation or a scope change can be priced against what is already agreed.',
   false, false),
  ('digital_marketing', 'Digital Marketing',
   'SEO, SEM and social engagements. Sees the client picture and commercial values for scoping and renewals.',
   false, false)
on conflict (key) do nothing;

-- Everything except Money and Administration — the same ground Maintenance
-- covers, since both are client-facing delivery roles.
insert into role_capabilities (role_key, capability_key)
select r.key, c.key
  from (values ('project_manager'), ('digital_marketing')) as r(key)
  cross join (values ('client.records'), ('client.money'), ('renewals'), ('tickets'), ('portfolio'), ('knowledge')) as c(key)
on conflict do nothing;

-- Both can reach MIRA. A role that reaches no assistant holds capabilities and
-- does nothing, which is a confusing way to arrive.
insert into role_assistants (role_key, assistant_key)
values ('project_manager', 'mira'), ('digital_marketing', 'mira')
on conflict do nothing;

-- Sales lacked tickets and knowledge. Rupash listed Sales among the roles that
-- should see the commercial picture, and someone quoting a renewal needs to
-- know what the client has been complaining about.
insert into role_capabilities (role_key, capability_key)
values ('sales', 'tickets'), ('sales', 'knowledge')
on conflict do nothing;

comment on table role_capabilities is
  'Which capabilities each role holds. Editable at /admin/roles — this table is the policy, not a seed. Money is now genuinely enforced (0046); before that it was in the matrix and gated nothing.';
