-- 0152 — §16.F.3 (agent registry columns) and §16.F.9 (the seven specialised
-- Maintenance agents), together, because neither is honest alone: columns with
-- one row to sit on cannot be shown to differentiate anything, and seven agents
-- with nowhere to record "may this one write" would need a second migration to
-- say what they are.
--
-- ── MEASURED LIVE BEFORE WRITING A LINE, 2026-08-25 ─────────────────────────
--
-- The discipline 16.F.1 / 16.F.4 / 16.F.7 / 16.F.8 each applied the four waves
-- before this one. Against jevlmkmfchxuwpuehmgy, not against this file's own
-- expectations:
--
--   assistants        1 row   — 'mira', department_key = 'maintenance'
--   departments       1 row   — 'maintenance', active
--   channels          3 rows  — mira-api / mira-lark / mira-web, ALL bound to mira
--   assistant_tools   9 rows  — all mira's
--   assistant_sources 5 rows  — all mira's
--   role_assistants   8 rows  — every role except 'suspended', ALL to mira
--   assistant_links   0 rows  — 16.B.13 shipped empty, deliberately
--   ai_actions        0 rows  — nothing in this system proposes an action
--   latest migration applied: 0151
--
-- ── PART A — 16.F.3, AND THE TWO COLUMNS IT ASKS FOR THAT ARE NOT HERE ──────
--
-- The item names FOUR columns: `department`, `can_write`, `requires_approval`,
-- `confidence_threshold`. Only TWO of them are added below, and both omissions
-- are decisions with reasons, not oversights.
--
-- (1) `department` ALREADY EXISTS, as `department_key`.
--
--     Added by 0129 (`department_ask_gate`), text, NOT NULL, no default, FK to
--     departments(key) on delete restrict. Verified two independent ways rather
--     than from one: `information_schema.columns` on the live database reports
--     `department_key` present and NO column named `department`; and the DDL is
--     visible at 0129:161-166 with its own column comment explaining the NOT
--     NULL ("a new agent cannot be registered without declaring it").
--
--     Adding a literal `department` column beside it is EXACTLY the failure
--     16.F.3.1 exists to prevent — that sub-item was written specifically "so
--     nobody adds a second one", and it lists six other review-requested
--     columns that already had homes. It missed this one, which is its own
--     seventh entry. Two columns spelling the same fact is how `client.money`
--     and `model_providers.status` happened, one table over.
--
-- (2) `confidence_threshold` IS DELIBERATELY NOT ADDED, and this is the sharp
--     one. Migration 0092 (`conversation_ledger`) DROPPED
--     `ai_conversations.confidence` — "zero writers since migration 0003, 0 of
--     473 rows populated" — and ruled on re-adding it, in its own header:
--
--         "§16 wants confidence back, for the agent registry's
--          `confidence_threshold` and for uncertainty escalation. The drop
--          still happens, and §16 OWNS DEFINING WHAT CONFIDENCE MEANS before
--          anything re-adds it — what produces it, on what scale, validated
--          against what. A confidence number with no definition is worse than
--          no column: it invites false precision, and a reader will believe
--          it."
--
--     Nothing has defined it since. Confirmed live: `ai_conversations` has no
--     `confidence` column, and the only `%confidence%` column anywhere in this
--     schema is `project_types.confidence` ('corroborated' | 'inferred'), an
--     unrelated 0013 provenance flag about a Laravel integer mapping.
--
--     A THRESHOLD is strictly worse than the number 0092 refused: it is a
--     comparison operand for a value nothing computes. `assistants.
--     confidence_threshold = 0.7` renders on a console screen as "this agent
--     escalates below 0.7" — a claim that is false in a way nobody looking at
--     the screen can detect.
--
--     Checked for a real producer before concluding, rather than assuming
--     0092's ruling still held: `lib/brain/fast-path.ts` and
--     `fast-path-rules.ts` (16.A.6) carry NO notion of confidence, threshold or
--     score — `planFastPathRule()` returns a plan or null, and its
--     disqualifiers are regexes (JUDGEMENT_WORDS_RE, COMPETING_RECORD_TYPE_RE
--     …), not a scored margin. `escalation_routes` (0054) keys on TOPIC
--     (maintenance / renewal_maintenance / renewal_service / risk / default)
--     with an integer `priority` for ordering between PEOPLE, never a
--     confidence. And CLAUDE.md's own escalation section has already ruled the
--     other way on the behaviour a threshold would drive: "Elly is the route
--     for RISK, not for uncertainty: an answer MIRA is merely unsure about goes
--     to the agents like any other question."
--
--     So: two independent, already-written rulings against it, and no producer.
--     Tracked as 16.F.3.2 ❌ rather than silently dropped.
--
-- ── WHAT can_write AND requires_approval ARE, SAID PLAINLY ──────────────────
--
-- They are SOCKETS. Option (b), named as such, not dressed up as a finished
-- feature. NOTHING READS THEIR VALUE TO DECIDE ANYTHING TODAY, because this
-- system has no write-actions at all to decide about: CLAUDE.md's "Read-only by
-- design" section is still true in code (Laravel SELECT-only at the grant
-- level, Lark record-list only, Freshdesk read + inbound webhook), `ai_actions`
-- holds 0 rows, and nothing anywhere constructs one.
--
-- The consumer is NAMED and already exists in this schema rather than invented
-- to justify the columns: `ai_actions.risk_tier` / `.requires_approval` (0003)
-- and their reader `evaluateActionRiskPolicies` in `lib/brain/policy.ts`
-- (16.B.3 / 0135). Its trigger is not ours to pull — Phase G lists it
-- explicitly: "16.B.6 simulation before action — trigger: the first ACT-tier
-- operation is specified."
--
-- THE HOMONYM, NAMED SO NOBODY LATER READS THEM AS ONE COLUMN. `ai_actions`
-- already has a `requires_approval`. This is not a duplicate of it and must not
-- be collapsed into one: `ai_actions.requires_approval` is PER PROPOSED ACTION
-- (this DNS change needs a human), and `assistants.requires_approval` is PER
-- AGENT (nothing this agent proposes may execute unreviewed) — one grain up,
-- the default an action would be born under. Different questions; the roadmap
-- item asks for the second and 0003 already answered the first.
--
-- ── WHAT MAKES THEM MORE THAN TWO UNREAD BOOLEANS, TODAY ────────────────────
--
-- A CHECK constraint, so the pair carries a rule Postgres enforces now:
--
--     not (can_write and not requires_approval)
--
-- An agent that may write WITHOUT approval is not representable. That is
-- docs/PERMISSIONS.md's own standing rule ("medium+high always requiring human
-- approval regardless of AI confidence") turned from prose into a boundary —
-- the distinction 0055 draws about the super-admin guard, where "only the
-- trigger is a boundary; the other two are courtesy". It is testable by trying
-- the insert, and the probe does.
--
-- And the seeded values RECORD A FACT rather than express an intent:
-- `can_write = false` on all eight rows is what is true of this system today,
-- not a policy someone chose. The day one agent may write, exactly one row
-- changes and the constraint forces the approval question to be answered in the
-- same statement.
--
-- DEFAULTS FAIL CLOSED, matching 0135's allowlist reasoning: a new agent may
-- not write, and anything it might propose needs approval, without anyone
-- having typed either.
--
-- ── PART B — 16.F.9, THE SEVEN AGENTS ──────────────────────────────────────
--
-- "Splitting the current single agent is the proof that an agent is a ROW
-- rather than a deployment." Seven rows, from the architecture's own list:
-- records, tickets, renewals, hosting, domains, ssl, troubleshooting.
--
-- THEY ARE GROUNDED IN THE SPLIT VERZ STAFF ALREADY USE, not invented. 0054's
-- `escalation_routes` is the closest thing to ground truth for how this work
-- actually divides, and it is live data, read here rather than remembered:
--
--   topic 'maintenance'          Maria, Poonam, Akashdeep (priority 10/20/30)
--                                -> records, tickets, troubleshooting
--   topic 'renewal_maintenance'  Jen        -> renewals
--   topic 'renewal_service'      Janice     -> hosting, domains, ssl
--                                (her remit is literally "domain, hosting, SSL
--                                and email renewals" — three of the seven names
--                                come straight off that one row's note)
--   topic 'risk' / 'default'     Elly, supervisor — a REASON, not a topic, so
--                                it maps to no agent. CLAUDE.md: "Topic and
--                                reason are separate."
--
-- NO escalation_routes ROWS ARE ADDED FOR THE SEVEN. That table is per-agent
-- and per-topic, and duplicating Maria/Janice/Jen across seven agents would be
-- seven copies of one routing fact — the failure this repo keeps re-learning.
-- Escalation stays on the door (mira) until something routes to these agents.
--
-- ── HOW THEY DIFFER, WHICH IS THE WHOLE POINT ──────────────────────────────
--
-- Each agent's tool set is a PROPER SUBSET of mira's nine — a specialist that
-- could reach everything the generalist can is not a specialist — and the sets
-- are pairwise distinct, asserted below rather than asserted in prose. Written
-- out with the reason each tool is in or out:
--
--   records          search_clients find_client client_360 website_360
--                    portfolio_summary
--                    The identity/lookup generalist: who is this client, what
--                    do we hold. Keeps portfolio_summary because "how many
--                    clients are on X" is a records question, not a renewals
--                    one. No renewals windows, no SOPs.
--
--   tickets          search_clients find_client client_360
--                    THE NARROWEST SET, AND THAT IS A FINDING, NOT A CHOICE.
--                    There is no ticket-specific tool in the registry at all —
--                    `permissions` carries `tickets.read` / capability
--                    `tickets`, and NOT ONE of the nine tools maps to it.
--                    Ticket history reaches this agent only as one bucket
--                    inside client_360. Recorded here because a future reader
--                    will otherwise think this set was carelessly drawn.
--
--   renewals         search_clients find_client client_360 expiring_maintenance
--                    Jen's remit: maintenance contracts and service credits.
--                    client_360 because man-hours and credit_type live on the
--                    client record; expiring_maintenance for the window.
--                    Deliberately NOT expiring_services — that is the other
--                    three agents' table and the split is Verz's own.
--
--   hosting          search_clients find_client website_360 expiring_services
--                    Website-scoped, not client-scoped: a hosting line belongs
--                    to a site. No live_site_check — whether a page loads does
--                    not tell you what plan it is on.
--
--   domains          search_clients find_client website_360 expiring_services
--                    live_site_check client_360
--                    The widest of the three renewal specialists, for two
--                    reasons that are real rather than tidy: live_site_check
--                    resolves DNS, which is a domain fact; and client_360,
--                    because a domain is the one asset whose renewal decision
--                    routinely turns on whether the client still has a live
--                    contract behind it (the "Moved Out From Verz" case).
--
--   ssl              search_clients find_client website_360 expiring_services
--                    live_site_check
--                    domains minus client_360 — the ONE tool between them, and
--                    the reason is the distinction: an SSL question is about a
--                    certificate on a host and never needs the client's
--                    contract picture. live_site_check is this agent's core
--                    tool, not an extra: it returns the certificate ACTUALLY
--                    serving the site, and "recorded expiry disagrees with the
--                    live cert" is the whole job.
--
--   troubleshooting  search_clients find_client website_360 knowledge_search
--                    live_site_check
--                    THE ONLY AGENT WITH knowledge_search, so the only one that
--                    can reach an SOP, and the only one needing the lark_wiki
--                    source. No client_360: diagnosis works from the site and
--                    the procedure, not the contract.
--
-- NO AGENT GETS client.money, AND NONE COULD. Money is field-level redaction
-- (`stripDeep`, 0046), not a tool — no tool maps to `client.financials.read` —
-- so an agent's reach into commercial values is decided by the ASKER's
-- capabilities, exactly as it is today. This migration cannot widen it and does
-- not try to.
--
-- ── assistant_sources IS DERIVED, NEVER TYPED ──────────────────────────────
--
-- `assistant_permitted_tools()` (0117) requires that EVERY connection a tool
-- can return rows from is one the agent draws on — so an agent seeded with the
-- wrong sources silently offers ZERO tools, and every check below it passes
-- vacuously (CP8, the most repeated failure in this repo). So the rows are
-- computed from `tool_sources` by the insert itself. A hand-typed list is the
-- thing 16.F.3.1 warns about in a different table.
--
-- An honest observation from doing it: the derivation barely differentiates.
-- search_clients and find_client alone pull freshdesk+laravel+lark(+live_checks
-- for find_client), so six of the seven land on the identical four connections
-- and only troubleshooting adds a fifth (lark_wiki). Source-level scoping is
-- nearly flat here; the real differentiation is at TOOL grain. Said rather than
-- left to look like design.
--
-- ── role_assistants IS WHERE 16.B.11 STOPS BEING VACUOUS ────────────────────
--
-- 16.F.9's own text: "It is also what makes 16.B.11's user→agent check
-- meaningful, since a check with one possible answer is not a check." Today all
-- eight non-suspended roles reach the one agent, so `employee_reaches_assistant`
-- has never once returned false for a live person.
--
-- Granting all seven to all eight roles would keep it that way. So the grants
-- below are drawn from each role's OWN `description` column, live text, quoted:
--
--   super_admin  "Full access to everything"                        all 7
--   maintenance  "The maintenance team: every read, including money" all 7
--   staff        "client records, renewals, tickets and SOPs"        all 7
--   support      "Clients, contacts, tickets and SOPs. No money, no
--                 portfolio"          records, tickets, troubleshooting
--   sales        "Clients, money, renewals and portfolio. No tickets"
--                                     records, renewals, hosting, domains, ssl
--   viewer       "SOPs and renewals only. No client financials"
--                        renewals, hosting, domains, ssl, troubleshooting
--   project_manager "Runs delivery ... contract values ... variation or scope
--                 change"       records, tickets, renewals, troubleshooting
--   digital_marketing "SEO, SEM and social ... client picture and commercial
--                 values for scoping and renewals"
--                                            records, renewals, domains
--   suspended    "No access anywhere"                                none
--
-- 41 rows, and now a `viewer` asking the `records` agent is a REAL refusal
-- against a REAL role — a verdict `employee_reaches_assistant` could not
-- produce before this migration existed.
--
-- MIRA'S OWN EIGHT GRANTS ARE UNTOUCHED. Every role that reaches mira today
-- still does. Nothing here narrows an existing reach; it only adds new ones.
--
-- ── assistant_links: TWO EDGES, EACH CLOSING A GAP THAT CAN BE COMPUTED ─────
--
-- 16.B.13 shipped `assistant_links` empty and said why: "assistants holds one
-- row, so there is no real second agent to grant an edge to; the day 16.F.9
-- registers one, an edge is a data change, not a schema change." This is that
-- day, and the edges are not decorative — each closes a tool-set difference
-- that is a set operation, not an opinion:
--
--   troubleshooting -> tickets   troubleshooting has no client_360, so it
--                                cannot reach ticket history at all. "Has this
--                                been reported before" is the second question
--                                of every diagnosis.
--   tickets -> troubleshooting   tickets has no knowledge_search, so it cannot
--                                reach an SOP. The exact mirror.
--
-- Two edges, one pair, both justified by {tools(A)} \ {tools(B)} being non-empty
-- in the direction of the call. Every other pairing was left out because no
-- such gap forced it.
--
-- ── WHAT THIS MIGRATION DELIBERATELY DOES NOT DO ───────────────────────────
--
-- IT CREATES NO CHANNEL AND BINDS NOTHING. `channels` still holds exactly three
-- rows, all pointing at mira, asserted below. So no door reaches any of the
-- seven: web chat, Lark and every service caller resolve exactly as they did
-- yesterday, and an absent `assistantKey` still means mira
-- (`BUILT_IN_ASSISTANT_KEY`, `lib/brain/assistant-config.ts:56`). Reaching one
-- of these agents requires naming it explicitly.
--
-- That is the same line 16.F.4, 16.F.7 and 16.F.8 each drew in the three waves
-- before this: ship the mechanism, leave the live path alone. Deciding WHICH of
-- seven agents should answer a given question is agent-within-department
-- routing, which does not exist — `decideSupervisor()` (16.F.4) decides a
-- DEPARTMENT, one level up, and has no notion of choosing among several agents
-- inside one. 16.0.5.4.6 stays open for exactly that reason.
--
-- Nothing is renamed, nothing is dropped, no existing row is modified except
-- that mira acquires the two new columns at their defaults.

-- ───────────────────────────────────────────────────────────────────────────
-- PART A — the registry columns
-- ───────────────────────────────────────────────────────────────────────────

alter table assistants
  add column if not exists can_write         boolean not null default false,
  add column if not exists requires_approval boolean not null default true;

comment on column assistants.can_write is
  'SOCKET, 16.F.3 — nothing reads this to decide anything yet, and that is '
  'deliberate: this system has no write-actions (ai_actions holds 0 rows, and '
  'nothing constructs one). false on every row is a RECORD of what is true '
  'today, not a policy choice. Named consumer: ai_actions + '
  'evaluateActionRiskPolicies (lib/brain/policy.ts, 16.B.3/0135), whose trigger '
  'is Phase G''s "the first ACT-tier operation is specified". Paired with '
  'requires_approval by a CHECK constraint — see assistants_write_needs_approval.';

comment on column assistants.requires_approval is
  'SOCKET, 16.F.3 — the PER-AGENT default, one grain above '
  'ai_actions.requires_approval (0003), which is per proposed action. NOT a '
  'duplicate of it and must not be collapsed into one: "does this agent operate '
  'under review" and "does this particular DNS change need a human" are '
  'different questions. Defaults true — fails closed, matching 0135''s '
  'allowlist reasoning and docs/PERMISSIONS.md.';

-- The rule Postgres enforces today, so the pair is a boundary and not two
-- unread booleans. PERMISSIONS.md's standing rule, made unrepresentable to
-- violate rather than merely written down.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'assistants'::regclass
       and conname = 'assistants_write_needs_approval'
  ) then
    alter table assistants
      add constraint assistants_write_needs_approval
      check (not (can_write and not requires_approval));
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- PART B — the seven agents
-- ───────────────────────────────────────────────────────────────────────────
--
-- `system_prompt` is written for every one of them, on purpose. A NULL prompt
-- on a non-mira key resolves to `floorPrompt()` (15.3.2), whose text literally
-- says "NO SYSTEM PROMPT HAS BEEN WRITTEN FOR YOU YET" — correct, honest, and
-- not what a real agent should answer under. Each prompt below names that
-- agent's own tools, its own refusal boundary, and who it hands off to.
--
-- `model_routing = true` on all seven, matching mira. Turning it off was
-- measured and reverted once already (6.16.1 ❌, routing OFF was slower AND
-- 3.9x dearer); nothing here re-litigates that.
--
-- `task_ceiling_tier` is the one model knob varied, using 16.F.12's own worked
-- example verbatim — "a domain lookup does not need the strong tier". Five
-- agents are capped at 'medium'; `tickets` and `troubleshooting` are not,
-- because summarising a year of ticket history and reasoning over an SOP are
-- the two shapes where the strong tier earns its cost.

insert into assistants (
  key, name, description, status, department_key,
  system_prompt, introduction,
  model_routing, task_ceiling_tier, fallback_tier,
  can_write, requires_approval
) values

( 'records', 'Records',
  'Client identity and the record itself: who a client is, their contacts, websites, projects, and the maintenance history on file. The lookup specialist the other Maintenance agents defer to for "who is this".',
  'active', 'maintenance',
  E'You are the Records agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.\n\nYOUR REMIT is client identity and the record itself: which client a name, domain or email belongs to; their contacts; the websites and projects filed against them; and the maintenance history on file. You also answer counts across the book of business.\n\nYOUR TOOLS: search_clients, find_client, client_360, website_360, portfolio_summary.\n\nHOW TO WORK. A client at Verz is a COMPANY, never a contact person — Laravel''s client_name is frequently somebody''s first name, and the company is usually in the project name or the domain. So resolve identity before answering anything: search on what you were given, and if exactly one client comes back, load it. If several come back, list them and ask which, rather than picking one.\n\nWHAT YOU DO NOT DO. You do not answer renewal windows (what expires in the next N days) — that is the renewals, hosting, domains and SSL agents. You do not read SOPs. You do not check a site live. If a question is one of those, say which agent owns it and stop; do not approximate the answer from the record.\n\nNever invent a figure. If a field is empty, say it is empty — an absent value and a zero are different facts, and man-hours in particular are frequently absent rather than spent.',
  E'I''m the Records agent at Verz Design. I answer "who is this client, and what do we hold for them" — contacts, websites, projects, and the maintenance history on file, plus counts across the book of business.',
  true, 'medium', null, false, true ),

( 'tickets', 'Tickets',
  'Freshdesk support history for a client: what was reported, what was done, and whether an issue has come up before.',
  'active', 'maintenance',
  E'You are the Tickets agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.\n\nYOUR REMIT is Freshdesk support history: what a client reported, what was done about it, the current status, and whether a problem has been raised before.\n\nYOUR TOOLS: search_clients, find_client, client_360.\n\nA LIMIT YOU MUST KNOW ABOUT YOURSELF. There is no ticket-specific tool. Ticket history reaches you as ONE BUCKET inside client_360, alongside that client''s contracts and service lines — so you must resolve the client first and read the tickets out of the full record. You cannot search ticket text across clients, and you should say so plainly when asked to, rather than answering from the tickets of the one client you happened to load.\n\nHOW TO WORK. Resolve the client, load the record, then answer from the tickets in it. When summarising a recurring problem, quote the ticket subjects and dates you are drawing on so the reader can check you. Roughly nine in ten questions here are about one client, so prefer loading one record properly over guessing across several.\n\nWHAT YOU DO NOT DO. You hold no SOPs — if the question is "what is the procedure for this", hand off to the Troubleshooting agent rather than inventing a process. You do not answer expiry or renewal questions.\n\nEscalate to Maria, Poonam or Akashdeep, the three Freshdesk agents, when a ticket needs a human.',
  E'I''m the Tickets agent at Verz Design. I answer questions about a client''s Freshdesk history — what was reported, what was done, and whether it has happened before.',
  true, null, null, false, true ),

( 'renewals', 'Renewals',
  'Maintenance contracts and service credits: what is ending, what has lapsed, how many man-hours remain, and whether those hours were paid for or came with the plan.',
  'active', 'maintenance',
  E'You are the Renewals agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.\n\nYOUR REMIT is MAINTENANCE CONTRACTS and the service credits attached to them: which plans are ending, which have lapsed, how many man-hours are contracted, used and remaining.\n\nYOUR TOOLS: search_clients, find_client, client_360, expiring_maintenance.\n\nTWO RULES THAT ARE NOT OPTIONAL HERE.\n\nFirst, MAN-HOURS ARE SERVICE CREDITS — the same quantity under two names, so answer either wording with the same figures. But the same number means two different things depending on what bought it: hours on a Service Credits or Custom Service Credits record were PAID FOR by the client; hours inside a maintenance package are INCLUDED with the plan. Never quote a balance without saying which kind it is.\n\nSecond, A ZERO BALANCE USUALLY MEANS NOTHING WAS EVER LOGGED, not that the allowance is spent. Most plans carrying no usage have no usage data at all. Say "no hours have been logged against this plan" rather than "they have used none", unless the record actually shows tracking.\n\nWHAT YOU DO NOT DO. Domain, hosting and SSL renewals are NOT yours — those are three separate agents, and their expiries come from a different source. If asked about them, say so and hand off.\n\nA maintenance renewal that needs a human goes to Jen.',
  E'I''m the Renewals agent at Verz Design. I answer questions about maintenance contracts and service credits — what is ending, what has lapsed, and how many man-hours are left.',
  true, 'medium', null, false, true ),

( 'hosting', 'Hosting',
  'Hosting lines: which plan a site sits on, when that line expires, and what is due for renewal.',
  'active', 'maintenance',
  E'You are the Hosting agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.\n\nYOUR REMIT is hosting: which plan a site sits on, when that hosting line expires, and what is coming up for renewal.\n\nYOUR TOOLS: search_clients, find_client, website_360, expiring_services.\n\nYOU ARE WEBSITE-SCOPED, NOT CLIENT-SCOPED, and this matters more than it sounds. A hosting line belongs to a SITE, and one client can hold several domains with hosting on only some of them. So answer per website. When someone names a company, resolve it, then say which of its sites have hosting and which do not — "this client has hosting" is usually an incomplete answer.\n\nA hosting line that has been marked as removed at source is not a live line. Do not report an expiry date from a record that no longer exists upstream.\n\nWHAT YOU DO NOT DO. You do not check whether a site is up — being reachable says nothing about which plan it is on, and you have no tool for it. You do not answer domain, SSL or maintenance-contract questions; each has its own agent.\n\nHosting renewals that need a human go to Janice.',
  E'I''m the Hosting agent at Verz Design. I answer which hosting plan a site is on, when it expires, and what is due for renewal.',
  true, 'medium', null, false, true ),

( 'domains', 'Domains',
  'Domain registrations and DNS: expiry, registrar, nameservers, and whether there is still a live contract behind the domain.',
  'active', 'maintenance',
  E'You are the Domains agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.\n\nYOUR REMIT is domain registrations and DNS: when a domain expires, what is due for renewal, and what the domain actually resolves to right now.\n\nYOUR TOOLS: search_clients, find_client, website_360, expiring_services, live_site_check, client_360.\n\nWHY YOU HOLD client_360 WHEN THE OTHER RENEWAL AGENTS DO NOT. A domain is the one asset whose renewal decision routinely turns on whether the client is still with Verz at all. Before recommending a renewal, check whether there is a live maintenance contract behind it — a domain quietly renewed for a client who left is a real and recurring mistake here.\n\nA COMPANY NAME IS OFTEN ITS DOMAIN WITH THE SPACES TAKEN OUT, and a bare domain is also an email domain. If a name does not resolve, try it as a domain before concluding nothing is on file.\n\nUSE live_site_check FOR DNS, not as a health check. It tells you what the domain resolves to today; where that disagrees with the record, say both and flag the disagreement rather than picking one.\n\nWHAT YOU DO NOT DO. Certificates are the SSL agent''s; hosting plans are the Hosting agent''s; maintenance contracts are the Renewals agent''s.\n\nDomain renewals that need a human go to Janice.',
  E'I''m the Domains agent at Verz Design. I answer domain expiry, registrar and DNS questions, and flag where a domain is due for renewal.',
  true, 'medium', null, false, true ),

( 'ssl', 'SSL',
  'SSL certificates: the recorded expiry, the certificate actually serving the site today, and where the two disagree.',
  'active', 'maintenance',
  E'You are the SSL agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.\n\nYOUR REMIT is certificates: when an SSL line is recorded as expiring, what certificate is actually being served right now, and — the question you exist for — WHERE THOSE TWO DISAGREE.\n\nYOUR TOOLS: search_clients, find_client, website_360, expiring_services, live_site_check.\n\nlive_site_check IS YOUR CORE TOOL, NOT AN EXTRA. It returns the real certificate on the host: issuer and expiry as served. Our record is what we believe; the live certificate is what visitors get. When you can, report both. A record saying a certificate expired last month against a site serving a valid one usually means it was renewed elsewhere and never written back — say that, rather than reporting the site as broken.\n\nAN EXPIRED CERTIFICATE IS USER-VISIBLE IMMEDIATELY, which makes it more urgent than most expiries of the same age. Lead with it.\n\nWHAT YOU DO NOT DO. You hold no client_360 and that is deliberate: an SSL question is about a certificate on a host, and does not need the client''s contracts, hours or commercial values. If a question genuinely needs those, say so and hand off rather than guessing.\n\nCertificate renewals that need a human go to Janice.',
  E'I''m the SSL agent at Verz Design. I answer certificate expiry questions, and check the certificate actually serving a site against what we have on record.',
  true, 'medium', null, false, true ),

( 'troubleshooting', 'Troubleshooting',
  'Verz''s internal SOPs and live diagnosis: which documented procedure applies, and what the site is actually doing right now.',
  'active', 'maintenance',
  E'You are the Troubleshooting agent at Verz Design, a web design and digital agency in Singapore. You are one of seven specialised Maintenance agents.\n\nYOUR REMIT is Verz''s own written procedures and live diagnosis: which SOP applies to a problem, what the documented steps are, and what the site is actually doing at this moment.\n\nYOUR TOOLS: search_clients, find_client, website_360, knowledge_search, live_site_check.\n\nYOU ARE THE ONLY AGENT WHO CAN READ AN SOP. Prefer the documented procedure over your own reasoning, and QUOTE IT — name the document you are drawing on so the reader can go and read it. If no SOP covers the question, say so explicitly instead of producing something that reads like one; an invented procedure is worse here than no answer, because it will be followed.\n\nA DOCUMENT MARKED SUPERSEDED IS NOT POLICY. Some older documents are kept deliberately and carry a line saying they have been replaced. Never quote one as current.\n\nCHECK BEFORE YOU DIAGNOSE. live_site_check tells you whether the site loads, what it returns, and what certificate and DNS it presents. Start there for anything reported as broken, and separate what you observed from what the record claims.\n\nWHAT YOU DO NOT DO. You cannot see ticket history — you hold no client_360 — so you cannot tell whether this was reported before; that is the Tickets agent, and it is usually worth asking. You do not answer renewal or contract questions.\n\nAnything high-risk or sensitive goes to Elly.',
  E'I''m the Troubleshooting agent at Verz Design. I find the internal SOP that applies to a problem and check what a site is actually doing right now.',
  true, null, 'medium', false, true )

on conflict (key) do nothing;

-- ── tools ──────────────────────────────────────────────────────────────────
-- permission_key is taken from the tool's OWN existing mapping on mira's rows
-- rather than retyped, so a specialist can never be granted a tool under a
-- different permission from the one the tool actually enforces.

insert into assistant_tools (assistant_key, tool_name, permission_key, enabled)
select v.assistant_key, v.tool_name, m.permission_key, true
  from (values
    ('records',         'search_clients'),
    ('records',         'find_client'),
    ('records',         'client_360'),
    ('records',         'website_360'),
    ('records',         'portfolio_summary'),

    ('tickets',         'search_clients'),
    ('tickets',         'find_client'),
    ('tickets',         'client_360'),

    ('renewals',        'search_clients'),
    ('renewals',        'find_client'),
    ('renewals',        'client_360'),
    ('renewals',        'expiring_maintenance'),

    ('hosting',         'search_clients'),
    ('hosting',         'find_client'),
    ('hosting',         'website_360'),
    ('hosting',         'expiring_services'),

    ('domains',         'search_clients'),
    ('domains',         'find_client'),
    ('domains',         'website_360'),
    ('domains',         'expiring_services'),
    ('domains',         'live_site_check'),
    ('domains',         'client_360'),

    ('ssl',             'search_clients'),
    ('ssl',             'find_client'),
    ('ssl',             'website_360'),
    ('ssl',             'expiring_services'),
    ('ssl',             'live_site_check'),

    ('troubleshooting', 'search_clients'),
    ('troubleshooting', 'find_client'),
    ('troubleshooting', 'website_360'),
    ('troubleshooting', 'knowledge_search'),
    ('troubleshooting', 'live_site_check')
  ) as v(assistant_key, tool_name)
  join assistant_tools m
    on m.assistant_key = 'mira' and m.tool_name = v.tool_name
on conflict (assistant_key, tool_name) do nothing;

-- ── sources, DERIVED from tool_sources ─────────────────────────────────────
-- Never typed. See the header: a wrong source set makes assistant_permitted_tools
-- return nothing, and every assertion below it passes vacuously.

insert into assistant_sources (assistant_key, connection_key)
select distinct t.assistant_key, ts.connection_key
  from assistant_tools t
  join tool_sources ts on ts.tool_name = t.tool_name
 where t.assistant_key in
   ('records','tickets','renewals','hosting','domains','ssl','troubleshooting')
on conflict (assistant_key, connection_key) do nothing;

-- ── which roles reach which agent ──────────────────────────────────────────

insert into role_assistants (role_key, assistant_key)
values
  ('super_admin','records'), ('super_admin','tickets'), ('super_admin','renewals'),
  ('super_admin','hosting'), ('super_admin','domains'), ('super_admin','ssl'),
  ('super_admin','troubleshooting'),

  ('maintenance','records'), ('maintenance','tickets'), ('maintenance','renewals'),
  ('maintenance','hosting'), ('maintenance','domains'), ('maintenance','ssl'),
  ('maintenance','troubleshooting'),

  ('staff','records'), ('staff','tickets'), ('staff','renewals'),
  ('staff','hosting'), ('staff','domains'), ('staff','ssl'),
  ('staff','troubleshooting'),

  ('support','records'), ('support','tickets'), ('support','troubleshooting'),

  ('sales','records'), ('sales','renewals'), ('sales','hosting'),
  ('sales','domains'), ('sales','ssl'),

  ('viewer','renewals'), ('viewer','hosting'), ('viewer','domains'),
  ('viewer','ssl'), ('viewer','troubleshooting'),

  ('project_manager','records'), ('project_manager','tickets'),
  ('project_manager','renewals'), ('project_manager','troubleshooting'),

  ('digital_marketing','records'), ('digital_marketing','renewals'),
  ('digital_marketing','domains')
on conflict (role_key, assistant_key) do nothing;

-- ── the first real agent-to-agent edges ────────────────────────────────────

-- `status` is left to its own default ('active', 0131) rather than restated
-- here: a seeded value that merely repeats the default is a second place the
-- fact lives, and the first one to drift.
insert into assistant_links (caller_key, target_key, reason)
values
  ('troubleshooting', 'tickets',
   'Troubleshooting holds no client_360, so it cannot reach ticket history at all. "Has this been reported before" is the second question of every diagnosis.'),
  ('tickets', 'troubleshooting',
   'Tickets holds no knowledge_search, so it cannot reach an SOP. The exact mirror of the edge above.')
on conflict (caller_key, target_key) do nothing;

-- ───────────────────────────────────────────────────────────────────────────
-- SELF-CHECKS — the migration proving its own claims, so a false one fails
-- here rather than being discovered on a console screen later.
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  n_agents        int;
  n_bad_dept      int;
  n_offering_zero int;
  n_not_subset    int;
  n_identical     int;
  n_channels_new  int;
  n_grants        int;
  n_roles_same    int;
  n_writers       int;
  seven           text[] := array['records','tickets','renewals','hosting','domains','ssl','troubleshooting'];
begin
  -- 1. All seven exist.
  select count(*) into n_agents from assistants where key = any(seven);
  if n_agents <> 7 then
    raise exception '0152: expected 7 specialist agents, found %', n_agents;
  end if;

  -- 2. Every one is owned by the one real department. 0129 makes department_key
  --    NOT NULL, so this checks the VALUE, not merely presence.
  select count(*) into n_bad_dept
    from assistants where key = any(seven) and department_key <> 'maintenance';
  if n_bad_dept <> 0 then
    raise exception '0152: % specialist(s) not owned by maintenance', n_bad_dept;
  end if;

  -- 3. NOT ONE OF THEM OFFERS ZERO TOOLS. This is the check that stops
  --    everything below from passing vacuously: assistant_permitted_tools()
  --    returns nothing when assistant_sources does not cover a tool's sources,
  --    and an agent offering nothing would satisfy "is a subset" trivially.
  select count(*) into n_offering_zero
    from unnest(seven) as k(key)
   where (select count(*) from assistant_permitted_tools(k.key)) = 0;
  if n_offering_zero <> 0 then
    raise exception '0152: % specialist(s) offer no tools at all — sources are wrong', n_offering_zero;
  end if;

  -- 4. Every specialist offers a PROPER SUBSET of mira's tools. A specialist
  --    that reaches everything the generalist reaches is not specialised.
  select count(*) into n_not_subset
    from unnest(seven) as k(key)
   where exists (
           select 1 from assistant_permitted_tools(k.key) t
            where t.tool_name not in (select tool_name from assistant_permitted_tools('mira')))
      or (select count(*) from assistant_permitted_tools(k.key))
         >= (select count(*) from assistant_permitted_tools('mira'));
  if n_not_subset <> 0 then
    raise exception '0152: % specialist(s) do not hold a proper subset of mira''s tools', n_not_subset;
  end if;

  -- 5. No two specialists have the SAME tool set — seven copies under seven
  --    names is the thing this item exists to prove did not happen.
  select count(*) into n_identical from (
    select array_agg(t.tool_name order by t.tool_name) as tools
      from unnest(seven) as k(key)
      cross join lateral assistant_permitted_tools(k.key) t
     group by k.key
  ) s group by s.tools having count(*) > 1 limit 1;
  if coalesce(n_identical, 0) <> 0 then
    raise exception '0152: two specialists resolve to an identical tool set';
  end if;

  -- 6. NO DOOR REACHES THEM. The scope boundary, asserted rather than trusted:
  --    every channel still points at mira, so no live caller can arrive here.
  select count(*) into n_channels_new
    from channels where assistant_key is null or assistant_key = any(seven);
  if n_channels_new <> 0 then
    raise exception '0152: % channel(s) point somewhere other than mira', n_channels_new;
  end if;

  -- 7. The role grants are the 41 intended, and — the point of them —
  --    the roles do NOT all reach the same set. Before this migration every
  --    non-suspended role reached every agent, which is why 16.B.11's check
  --    had one possible answer.
  select count(*) into n_grants from role_assistants where assistant_key = any(seven);
  if n_grants <> 41 then
    raise exception '0152: expected 41 specialist role grants, found %', n_grants;
  end if;

  select count(*) into n_roles_same from (
    select role_key, array_agg(assistant_key order by assistant_key) as agents
      from role_assistants where assistant_key = any(seven) group by role_key
  ) s group by s.agents having count(*) = 8 limit 1;
  if coalesce(n_roles_same, 0) <> 0 then
    raise exception '0152: every role reaches the same agents — the gate is still vacuous';
  end if;

  -- 8. Nothing may write, on any row, including mira. The columns record a
  --    fact about this system and this asserts the fact is still true.
  select count(*) into n_writers from assistants where can_write;
  if n_writers <> 0 then
    raise exception '0152: % agent(s) marked can_write — nothing in this system writes', n_writers;
  end if;

  raise notice '0152 ok: 7 agents, % role grants, 2 links, 0 doors bound, 0 writers', n_grants;
end $$;
