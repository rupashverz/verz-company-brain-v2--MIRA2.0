# Company Brain — full checklist

The living milestone tracker for the whole programme, not just Maintenance
Brain. Update this whenever a status changes — it's the one place meant to
answer "what's done, what's pending" at a glance. For narrative detail see
[`STATUS.md`](STATUS.md); for technical detail see [`CLAUDE.md`](CLAUDE.md)
and [`docs/PROGRAMME_PLAN.md`](docs/PROGRAMME_PLAN.md).

Last updated: 2026-08-15 (evening).

## Foundation (shared underneath all four Brains)

| Item | Status | Notes |
|---|---|---|
| Git repo, CI, clean build | ✅ Done | |
| Supabase project live (Singapore) | ✅ Done | Migrations 0001–0006 applied |
| Vercel deployed + GitHub auto-deploy | ✅ Done | Confirmed working end to end |
| Auth layer (`@verzdesign.com` only) | ✅ Done | Confirmed live, including the redirect URL step Rupash completed |
| Provider-neutral LLM layer | ✅ Done | Moonshot/Kimi live; Anthropic adapter deferred to eval phase, not stubbed |
| Audit log contract | ✅ Built | Not yet exercised — no real AI action exists yet to log |
| Risk-tier permission model | ✅ Documented | Not yet enforced — nothing to gate yet |
| Dify | ⬜ Not started | Zero infrastructure |
| n8n | ⬜ Not started | Zero infrastructure |
| Real Laravel data sync | ✅ Done | Direct read-only MySQL, not a push endpoint — see below |
| Lark real-time push (Base Automation) | 🟡 Endpoint live, needs Rupash to wire the Lark side | Lark Base has a native Automation engine with a Send-HTTP-request action (a plain Lark Sheet does not — and this has always been a Base). `/api/integrations/lark/base-webhook` is built, deployed and tested against production: auth rejects correctly, a partial payload updates only what it sent, timezone conversion verified. Setup steps in [docs/LARK_BASE_AUTOMATION_SETUP.md](docs/LARK_BASE_AUTOMATION_SETUP.md); the secret goes to Rupash directly, not into the repo. Does NOT replace the full sync, which is what resolves families and runs the integrity checks |
| Real Lark data sync | ✅ Now on the PRODUCTION base | Switched 2026-08-15 to base ONS5b3T0RaFxcjsdq5buaQP1smd / tblXOwOgQnqtrMxs, resolved from Rupash's URL. The old base shared all 6,211 record ids and the same 29 fields, which made it look identical — a full record-by-record comparison proved it was a STALE COPY missing renewals already processed (two hosting lines still showed 2026 expiry where production says 2027, and a "Renewed" note the copy had as "No Reply"). Reconciles clean against production: 0 missing, 0 extra, every field matching on all 6,211 records |
| Real Freshdesk data sync | ✅ Done | 30,000 tickets (full history — hit Freshdesk's own 300-page API ceiling, detected and flagged rather than silently truncated; oldest ticket Aug 2022), 69% resolved to a client — see below. Real-time path also fixed and live (webhook route no longer assumes a nonexistent custom field) |
| Google Drive knowledge ingestion | ⬜ KIV | Rupash's call, 2026-08-15 — not much content there yet, he'll handle it himself later. Not a technical blocker, deliberately parked |
| Xero integration (read-only) | ⬜ Not started | |

## Maintenance Brain — discovery & schema

| Item | Status | Notes |
|---|---|---|
| Laravel schema confirmed | ✅ Done | All 33 tables read against a real `mysqldump` export |
| Lark base structure confirmed | ✅ Done | 29 fields, hierarchy, reminder fields, live |
| Brain schema corrected to match real data | ✅ Done | Migrations 0001, 0005, 0006 |
| `maintenance_types` real lookup table + FK | ✅ Done | Migrations 0007/0008 — `laravel_type_id` now has a real FK target instead of being a bare int, so a Laravel-side rename can't desync `plan_type` |
| Lark parent/child data — contacts + company name | ✅ Fixed | Rupash caught both: POC info only lived on parent rows (2,144/2,155 clients had zero contacts, now fixed — 2,098 contacts added); `parent_company_name` only walked one hop, not to the true root (confirmed at scale, fixed with a proper root-walk). `client_id` linkage itself was never affected — verified directly |
| Laravel ↔ Lark client bridging (domain matching) | ✅ Fixed | Rupash doubted this too, and was right — child records never got their own chance at domain matching (only top-level "company header" rows did), so 304/308 (98.7%) of domains present in both systems resolved to two different client rows instead of one. Fixed in `sync-lark.mjs` (family-based resolution — every record checks its own domain, not just the top-level one); re-sync took correctly-linked clients from 22 to 1,061. Cleaned up 1,046 now-orphaned duplicate clients left over from the bug (`scripts/cleanup-orphaned-lark-clients.mjs`), 209 left for manual review (had unique data not found elsewhere). 15 domains still split — same root cause as the Ace/Vic contact-name issue below, not a new bug |
| Lark multi-domain families understood + encoded | ✅ Done | Rupash's Ucommune example: one family = one client but several DIFFERENT domains (a domain line for `uclub.asia`, a hosting line whose domain is `ucommune.com.sg`), and the domain sits in Task Description on one line type and the Domain Linked column on the other. Verified correct against the real Ucommune records. Rules written into `sync-lark.mjs` and `docs/DATA_SOURCES.md` so a future change can't quietly break them |
| Search coverage proven, not assumed | ✅ Done — 16/16 passing | `apps/web/evals/search-combinations.mjs` — 16 cases covering every form Rupash listed (all 8 www/http/https/trailing-slash permutations, sibling domain in the same family, company full + short name, contact name, client email, colleague on the same @domain, project name). Runs against the deployed API, not a local reimplementation |
| Read-only guarantee verified in code | ✅ Confirmed | Laravel: `SELECT` only, and SELECT-only at the DB-grant level; the old push endpoint deleted. Lark: `record-list` only, no write commands anywhere. Freshdesk: read + receive webhooks. The only outbound POSTs are to our own n8n handoff, our own `/api/brain/ask`, and Lark's auth endpoint. Phases 5/6 do plan *additive* writes (a Lark chat reply, an AI private note on a ticket) — neither touches a source-of-truth record, but if Verz wants a hard never-write rule those phases need rescoping |
| Client dedup — stub clients via contact email | ✅ 98 merged | Second evidence class, same principle: a stub client (no plans/lines/tickets) whose contact's email domain is another client's website domain is that company. Judged per-stub, NOT via connected components — a stub holds no data so it can't fuse two firms, and graph-edge treatment lost valid merges to one 7-client blob. Survivor never renamed (several are bundle rows holding many firms); the company name is kept as an alias and `search_clients` now queries aliases. Orphans 200 → 102 |
| Client dedup — Lark-family evidence | ✅ 63 merged, 38 held | Rupash approved merging where the evidence is conclusive. `scripts/merge-duplicate-clients.mjs` joins ONLY on a shared domain (never a name — that's what created the fictional "Ace" client), builds connected components so transitive chaining can't fuse unrelated firms, and holds back components of 3+, families spanning several company names, and org-vs-org pairs where a shared domain could mean a vendor/parent relationship. 63 merged (55 also corroborated by a shared contact email domain), 38 held for a human. Cross-client mismatches 203 → 99; Laravel↔Lark merge rate 95.8% → 98.3% |
| Merges survive re-syncing | ✅ Fixed | Merging alone is NOT durable: Laravel's rows still carry the old `client_name`, so the next sync recreated a merged-away client ("Agnes" came straight back). Migration 0014 `client_aliases` records the discarded name against the survivor, and both syncs consult it during name fallback. Verified: re-running both syncs now creates 0 clients |
| Sync integrity enforced in code | ✅ Done | `apps/web/scripts/sync-verify.mjs` — 10 checks, one per bug that actually happened, run automatically at the end of all three syncs and exiting non-zero on failure. Checks aggregates, never a single example. Caught 3 real problems immediately, including a row being silently recreated on every run |
| Both syncs proven idempotent | ✅ Verified | Run-twice-and-diff found 3 separate causes: JS/SQL normalizer disagreement (created 6 clients + 16 websites on a "no-op" run), a Lark website whose lookup key and stored URL came from different fields (recreated forever), and an ambiguous-name match that flagged for review then created a client anyway (compounding every run). All fixed; run B now writes 0/0/0 |
| Dead `laravel_client_id`/`laravel_project_id` removed | ✅ Done | Migration 0010. Laravel has no client or project id column to sync — both were 0% populated while docs called them the join keys and two code paths trusted them. Dead push endpoint deleted with them |
| `websites.domain` canonical generated column | ✅ Done | Migrations 0009→0011→0012. `primary_url` really is stored in every format at once (markdown syntax, protocol, www, trailing slash, multi-url, free text). Normalization now lives in Postgres so no read path can forget it, and returns NULL for non-domains so free text can't act as a shared key |
| `search_clients` tool — real search coverage | ✅ Broadened | Was name + URL substring only. Now also matches contact name, contact/colleague email (searching one person's email surfaces colleagues at the same @domain), project name, and normalizes URL variants (https/www/trailing-slash) before matching — verified live against the exact client this was found broken on |
| `type_of_projects` mapping | ✅ Resolved | Migration 0013 `project_types`. Not read from PHP — reconstructed and then *corroborated against real data*: `project_type_raw` is exactly 1–7 contiguous over 3,329 rows matching the 7-item dropdown, and maintenance-type titles (an independent signal) put WordPress plans on 1 (710/718, 98.9%) and Shopify plans on 3 (170/171, 99.4%). Per-row `confidence` column records which ids are corroborated vs. display-order-inferred. No FK on purpose (lookup isn't synced from Laravel); verify check 12 catches an unmapped value instead |
| `type_of_hosting` mapping | ✅ Resolved | Migration 0015 `hosting_types`. Not derivable from the DB — all 31 dump tables enumerated (no lookup), and the hosting names in `remarks`/`login_details` are narrative ("migrated from Business 40 to…") so they correlate to 4 different ints. Rupash read the labels off the portal, one project per stored value; SOURCE-VERIFIED, unlike 0013. Cross-checked against Lark descriptions: value 3 → ISV20 dominates (382 v 222), 4 → Business 40 dominates (1,938 v 209), 12 → VPS peaks (110). `is_verz_hosting` flags the three values that mean we DON'T host it (Client's Own Hosting, Not Available, No Hosting Records) so a renewal sweep can't chase them |
| `expiry_type`/`email_type` mapping | ⬜ Open | On `maintenance_email_templates`. Same problem, not yet attempted — no lookup table in the DB |
| Client dedup policy | ✅ Rules codified, 161 merged, rest held | `scripts/merge-rules.mjs` is the single rulebook: CP0 history never collapsed, CP1 a name alone is never sufficient, CP2 different company names = different clients, CP3 shared domain is the only primary evidence, CP4 no transitive chaining, CP5 never fuse two data-holding records on different domains, CP6 org-vs-org needs a second signal. Codifying it immediately caught a flaw in CP6 that had let through the exact pair it existed for. 161 merged (63 by shared website domain + 98 stubs by contact email domain); **0 automatic merges now remain** — 36 groups + ~127 records held for a human, each labelled with the checkpoint that stopped it |
| Source-vs-Brain reconciliation | ✅ Built, both clean | `scripts/reconcile-laravel.mjs` and `reconcile-lark.mjs` read source and destination INDEPENDENTLY and compare field by field, re-deriving every expected value from the raw source row rather than importing the sync's mapping — a test that reuses the mapping only proves the sync agrees with itself. Both now report 0 missing, 0 extra, every field matching (4,538 Laravel rows / 6,211 Lark records), and no source field dropped |
| Off-by-one on EVERY date | ✅ Fixed | Found by the reconciler, invisible to code review: 4,464 start_dates and 4,450 end_dates were a day early. mysql2 built a JS Date in local time, so `new Date(v).toISOString()` turned 2016-02-20 00:00 SGT into 2016-02-19T16:00Z and a `date` column truncated it. Expiry dates being a day early is not cosmetic. Fixed with `dateStrings: true` + a `laravelDate` helper |
| Lark fields silently dropped | ✅ Fixed | 13 fields were never read, including the whole renewal-reminder trail (R1/R2/R3 Done, 1st/2nd/3rd Remind, Final Reminder, 1 Month Before) and Owner — 801 records naming the person who chases the renewal. That is exactly the state a Phase 9 expiry sweep must read before chasing something already chased. Now preserved in `service_lines.details`, built by EXCLUSION so a new Lark column lands automatically |
| Contact identity = email, never name | ✅ Fixed | Rupash: "many person with same name … unless you verify the email addresses". Rows named 'Michelle' carry TEN emails at nine companies; 294 client names cover more than one email ("David" spans 14). The sync kept only the FIRST email per client, so nine of ten were never written — recovering that added 629 contacts. Migration 0016 also puts contact name/email/phone on `maintenance_plans` so it records WHICH person belongs to WHICH company |
| Client identity = company, never person | ✅ Fixed in sync, repair pending | Laravel's `client_name` is often the contact; `project_name` is the company. Resolving on the person fused firms: 425 records had absorbed 1,295 companies, worst holding 22, and every bundle name is a person. `sync-laravel.mjs` now keys on the COMPANY and refuses to attach a person-name-only row to an existing client. `scripts/split-bundled-clients.mjs` repairs existing data — dry-run only, 292 bundles → 593 new records, **needs Rupash's go-ahead** |
| Laravel `project_manager` never synced | ✅ Fixed | Populated on 4,514/4,537 rows, 70 distinct values, silently dropped. Migration 0017 |
| Audit log contract | ✅ Exercised | Wired into all three sync scripts (was already live on the webhook routes); verified with a real audit_logs row, not just code review |

## Maintenance Brain — v1 reasoner (reliable Q&A)

| Item | Status | Notes |
|---|---|---|
| Client-360 endpoint | ✅ Done | Verified against live data |
| Reasoner wired (`BRAIN_REASONER=direct`) | ✅ Done | Verified end-to-end with real questions |
| Verified against real client data | ✅ Done | Spot-checked a real synced client (not the seed fixture) through both the client-360 endpoint and the reasoner |
| Laravel read-only sync | ✅ Done | 1,961 clients / 2,548 websites / 1,813 contacts / 4,537 maintenance plans synced from live MySQL. `apps/web/scripts/sync-laravel.mjs`, re-runnable, confirmed idempotent |
| Formal eval suite (9 v1 questions) | ✅ Done — 9/9 passing | `apps/web/evals/v1-questions.mjs`, runs against the live deployed API, asserts on real answer content. First run found 3 assertion bugs (checking for full month names like "September" when the reasoner correctly answered in ISO/abbreviated form) — fixed the checks, not loosened them |
| Lark renewals sync | ✅ Done | 2,134 clients / 1,032 websites / 6,211 service_lines synced from the (test) base. `apps/web/scripts/sync-lark.mjs`, re-runnable, confirmed idempotent. Spot-checked a client with data merged from *both* Laravel and Lark — reasoner correctly synthesized 7 maintenance plans + 5 service lines into one answer and identified the client had churned |
| Freshdesk ticket sync | ✅ Done | **30,000 tickets synced (full history)**, 20,776 (69%) resolved to a client. `apps/web/scripts/sync-freshdesk.mjs --full`, re-runnable, now detects and warns if it hits Freshdesk's own 300-page cap instead of silently truncating. Hit that cap on this run — oldest synced ticket is Aug 2022, but tickets older than that likely exist and weren't reachable in one pass (would need date-range chunking to close that gap, not attempted). **Real-time live and verified**: two Freshdesk Automation Rules (Ticket Updates, Ticket Creation) active, tested with a real ticket created and updated via the Freshdesk API — confirmed Freshdesk itself triggered the webhook and the ticket landed correctly linked within seconds. System-auto-close can't be caught this way (Freshdesk's "System" event category only covers mail-delivery failures on this account) — not a real gap, since auto-close only follows a human resolution the Updates rule already caught |
| Real knowledge base (Lark Docs + Google Drive SOPs) | ⬜ KIV (Google Drive side) | One fixture SOP exists for testing only. Google Drive side deliberately parked — see Foundation table. Lark Docs untouched, not yet decided whether to pursue separately |
| **All three data sources now feeding one client-360** | ✅ Verified | A real client with maintenance history (Laravel), service lines (Lark) and support tickets (Freshdesk) all merged correctly by the reasoner into one answer — the actual product of this whole program |

## Maintenance Brain — beyond v1

| Item | Status | Notes |
|---|---|---|
| Dify as alternate reasoner | ⬜ Not started | Route exists, no Dify instance to point it at |
| Lark bot live in chat (@-mention) | ⬜ Not started | Bot identity unproven for Base access |
| Freshdesk AI assistant | ⬜ Not started | Draft replies, human-approved |
| AI investigation agent | ⬜ Not started | Root-cause correlation across hosting/DNS/SSL/tickets |
| Tiered AI actions | ⬜ Not started | Low-risk auto, medium/high human-approved |
| Proactive daily expiry sweep | ⬜ Not started | Two existing legacy reminder systems found — must not collide with either |
| Autonomous maintenance loop | ⬜ Not started | Long-term |

## Web Brain / Sales Brain / Digital Marketing Brain

| Brain | Status | Notes |
|---|---|---|
| Web Brain | ⬜ Deliberately deferred | Not overlooked — plan's own rule: design begins once Maintenance foundation is proven. Preview scope: Projects, Websites, Developers, Designers, PMs, Technology |
| Sales Brain | ⬜ Deliberately deferred | Same rule. Preview scope: CRM/Leads, Quotations, Sales history, Client history, Proposals, Pricing |
| Digital Marketing Brain | ⬜ Deliberately deferred | Named in the vision but not scoped anywhere in the plan — needs business input before any design |

## Org adoption & cost

| Item | Status | Notes |
|---|---|---|
| Adoption target set | ⬜ Not started | Nothing live for real staff use yet |
| Weekly usage review cadence | ⬜ Not started | |
| Cost stage | **Stage A** | $0–30/mo + small AI usage. Nothing has forced a move to Stage B (~$75–300/mo) yet |
