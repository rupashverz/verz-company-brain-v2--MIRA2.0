# Verz Company Brain — context for Claude Code

This file is auto-loaded by Claude Code. Read it before making changes —
it captures decisions already made so you don't re-litigate them.

## What this project is

The Verz AI Transformation programme: a shared **Company Brain** data/AI
foundation, with the **Maintenance Brain** as the first system built on top
of it. Web Brain, Sales Brain and Digital Marketing Brain are explicitly
deferred — don't build toward them yet, but don't design anything that
would block them later either (see `docs/DATA_MODEL.md` §"What's
deliberately not modeled yet").

Full narrative plan: `docs/PROGRAMME_PLAN.md` (exported from the original
planning document — read this for the "why" behind phases, cost staging,
and the AI model routing strategy). This CLAUDE.md is the "where things
stand" complement to it.

## The one architectural rule not to break

Never wire two external tools directly to each other (Lark → Dify, or
Freshdesk → Dify, etc.). Everything routes through this repo's own API
layer (`apps/web/app/api`) and data layer (`supabase/`). This is what lets
Dify, n8n, or the AI model vendor be swapped later without touching
Freshdesk/Laravel/Lark configuration. See `docs/ARCHITECTURE.md`.

## Current status (as of 2026-08-14, afternoon)

Everything below in "Built and verified" was actually run, not just written —
see git log for the session that did it. Earlier same-day CLAUDE.md claims
about a clean `next build`/`tsc --noEmit` referred to a sandbox that produced
the original scaffold zip, not a real machine; that distinction no longer
matters because this has since been genuinely built, deployed, and queried
end to end.

**Live infrastructure:**
- **Supabase project `verz-company-brain`**, ref `ykrlztftkfzpgulyulgk`,
  region `ap-southeast-1` (Singapore). Created via `supabase projects create`.
  All five migrations applied (`supabase migration list` confirms `local` ==
  `remote` on every row) and `seed.sql` run against it.
- **Deployed to Vercel**: https://verz-company-brain.vercel.app
  (`verz-ai/verz-company-brain`). Confirmed live by curling
  `/api/brain/client/00000000-0000-0000-0000-000000000001` against the
  production URL and getting back real data from the Singapore database, not
  just a successful build.
- Repo pushed to `github.com/rupashverz/verz-company-brain`, private, CI green.
- **⚠️ `/api/brain/client/[id]` and `/api/brain/ask` still have no
  authentication.** Deploying was acceptable only because the database holds
  nothing but the fictional `seed.sql` fixture. **Auth must land before any
  real client data is synced in** — see `docs/SETUP_CLI.md` "On deploying
  before the auth layer exists" for the rule. Do not run the Lark or Laravel
  importer against this deployment until that's built.
- **✅ GitHub→Vercel auto-deploy is live and confirmed**, as of commit
  `957a045`. Two separate problems, both fixed:
  1. The Vercel GitHub App had no access to this (brand-new) repo — fixed by
     Rupash under GitHub → Settings → Applications → Installed GitHub Apps →
     Vercel → Configure → Repository access. (Note: `gh api .../hooks`
     returning `[]` is **not** a reliable diagnostic for this — GitHub Apps
     don't populate classic per-repo webhooks at all, so that check proves
     nothing either way. Use the commit status instead:
     `gh api repos/.../commits/<sha>/status`.)
  2. Separately, Vercel refused to trust the commit author:
     `"description":"GitHub couldn't verify an account for the commit."` The
     repo's git config had `user.email` set to `aseem@verzdesign.com` early
     in the session — not a verified email on the `rupashverz` GitHub
     account. Fixed by setting `user.email`/`user.name` to GitHub's own
     `{numeric_id}+rupashverz@users.noreply.github.com` address, which is
     always pre-verified for that exact account. Every commit from `957a045`
     onward carries this. If a fresh clone/session ever resets local git
     config, redo this before assuming a future deploy failure is
     App-access-related again — check the commit author first.
  Root Directory is correctly set to `apps/web` (was wrongly `.` right after
  `vercel link`, which only mattered for CLI-triggered deploys; fixed via
  `vercel project update --root-directory apps/web`).

**Schema corrected against real sources, not the original guesses:**
- `0001_core_entities.sql` — `maintenance_plans` rewritten against Laravel's
  actual `maintenances` table (confirmed via `INFORMATION_SCHEMA.COLUMNS`
  against `seove573369_digitalverz_newdb`). `service_credits` removed
  entirely — no period-based credit system exists at Verz, man-hours are four
  running-total columns on the maintenance record itself. **Laravel has no
  `clients` table** — client identity is denormalized onto every
  `maintenances` row; the sync must resolve `client_id` by matching
  `contacts.email`, not by a Laravel-side id — **and email alone isn't enough
  either**: real sample rows show `client_name`/`client_email` frequently
  `NULL` while `project_name`/`project_url` are populated almost everywhere.
  Rupash confirmed staff actually look records up by domain/company/client
  name, not email. Match `websites.primary_url` first, `client_name` as
  fallback, `client_email` as a bonus signal — not the primary key.
- `0006_maintenance_plan_corrections.sql` — two corrections caught *after*
  `0001` was already live, so they needed a real migration rather than an
  in-place edit (applied + verified against the live DB). `status` was wrongly
  declared `text`; Laravel's `maintenances.status` is `tinyint`, renamed to
  `status_raw int` (one observed value, `2` = "Ongoing"-looking rows, is not a
  confirmed full mapping). `maintenance_types` is now a **real, confirmed
  25-row lookup** (id 21 = "WP Maintenance (Basic)", 15 = "Shopify
  Maintenance (Turquoise)", full list in `docs/DATA_SOURCES.md`) —
  `laravel_type_id` added alongside the denormalized `plan_type` title.
  **`type_of_hosting`/`type_of_projects` are still genuinely unresolved**:
  the requested `SELECT DISTINCT` came back with 43 bare integer pairs and no
  labels, and no lookup table exists anywhere in the database for either
  column — only the Laravel PHP source can resolve this, stored as raw ints
  (`hosting_type_raw`/`project_type_raw`) until then, not guessed at.
- `0005_service_lines.sql` — collapsed the `domains`/`hosting_plans`/
  `ssl_certificates`/`cloudflare_configs` split into one `service_lines`
  table, because the renewals data turned out to live in a **Lark Base**
  (not a plain Sheet, despite the `/sheets/` URL — see
  `docs/LARK_APP_SETUP.md`), where every record already has this shape. The
  parent/child hierarchy is a real `link` field (`Parent items`), not
  something to reconstruct. `Status` is a `formula` field computed by Lark
  from `Date of Expiry` — confirms, rather than just assumes, that `Status`
  is authoritative and `Renew Note` is commentary only.
- `0004_rls_policies.sql` — its RLS array is kept in sync with what actually
  exists; `service_lines` gets its own RLS block inside `0005` since it
  postdates `0004`.
- **Full Laravel database exported and its schema fully read**, 2026-08-14 —
  Rupash provided a full `mysqldump` (42MB, local-only at
  `C:\Claude\AI Transformation\seove573369_digitalverz_newdb.sql`, contains
  real plaintext client credentials in `activity_log` — **never commit it,
  never read/grep it broadly, schema-only extraction (`schema_only.sql`,
  local-only) is the safe way to inspect it**). All 33 tables' structure
  reviewed. Confirms every correction already made above and adds no new
  schema change — see `docs/DATA_SOURCES.md` "Full schema confirmed" for the
  remaining detail (mainly: the Laravel reminder system is more than an
  alert, it includes a PDF quote + e-signature acceptance flow).

**Provider-neutral LLM layer, built but not yet wired into the reasoner:**
- `apps/web/lib/brain/llm/` — `LlmProvider` interface plus a working
  Moonshot/Kimi adapter (`api.moonshot.ai`, verified live: `kimi-k3` returns
  correct tool calls). Selected via `BRAIN_LLM_PROVIDER` env var; the
  Anthropic adapter deliberately throws rather than being stubbed, landing
  with the eval suite in Phase 3 so the two can be benchmarked against each
  other on the nine v1 questions, per Section 5 of the programme plan.
- **`/api/brain/ask` does not use this yet** — it's still the original
  Dify-only route and will 503 without `DIFY_API_BASE_URL`/`DIFY_APP_API_KEY`
  configured. Wiring `BRAIN_REASONER=direct` through to this route is Phase 3
  work, not done.

**Lark: two identity paths, only one proven:**
- Exploration and one-off scripting work today via `lark-cli` under **user
  identity** (Rupash's own OAuth, keychain-stored) — this is what read the
  real Base structure and is documented in `docs/DATA_SOURCES.md`.
- The deployed app's **bot identity** path (`LARK_APP_ID`/`LARK_APP_SECRET` →
  `tenant_access_token`) is unproven for Base access — the one bot-identity
  scope tested needed a version-release approval, and was never retried with
  the `base:*` scopes. Don't assume it inherits what worked under user
  identity. See `docs/LARK_APP_SETUP.md` "Bot identity vs. user identity".
- The Lark base read so far is **explicitly a test base**, confirmed by
  Rupash, not production. Re-verify the field set against the real one before
  trusting it for import.

**Not built:**
- No live Dify or n8n instance whatsoever — no VPS, no Docker, nothing
  running. Zero, not "partial." Phase 4 work.
- Laravel/Freshdesk sync code — still stubs. Blocked on `type_of_hosting`/
  `type_of_projects` mapping and the client-dedup decision, plus the auth
  layer.
- Auth layer on the Next.js app — the next concrete piece of work, in
  progress.
- No AI actions (Phase 8) — unchanged from before.

**Open questions, not blocking, don't guess at them:**
- The Laravel reminder system's **structure** is now understood (confirmed
  2026-08-14 against the full schema, all 33 tables —
  `docs/DATA_SOURCES.md` "Full schema confirmed"): `maintenance_email_templates`
  is the rule engine (type × expiry stage → subject/content/recipients/cadence),
  `maientance_email_trigger` is the per-send execution log, and it's genuinely
  more than an alert — `pdf_name` + `client_signature` +
  `accepted`/`rejected` describe a renewal quote/PDF + e-signature acceptance
  flow. **Still open:** what actually fires it (Laravel's cron schedule isn't
  visible from the database, only from PHP source) and the same question for
  the Lark base's `1 Month Before`/`R1 Done`/etc. fields (Lark Automation,
  external script, or manual — not yet checked). Understand both trigger
  mechanisms before Phase 9 adds a third that might disagree with either.
- `type_of_hosting`/`type_of_projects` integer mapping — confirmed
  unmappable from the database (see above). Same problem now confirmed for
  two more columns: `maintenance_email_templates.expiry_type` and `.email_type`.
  All four need the Laravel PHP source, not a guess.
- Client dedup policy when `websites.primary_url` matching still finds
  near-duplicates.

**Sync pipeline, as it actually stands:** local commits push to GitHub
automatically (every commit in this session's git log did). GitHub→Vercel
auto-deploy is broken until the App-access step above happens — right now
deploys are manual (`vercel deploy --prod`). GitHub→Supabase is deliberately
manual always — migrations are applied by hand (`supabase db push`) and the
result is checked before moving on, not run unattended in CI.

## Build order (don't parallelize phases)

Follow `docs/PROGRAMME_PLAN.md` Section 6/11: stand up real infra first
(Supabase project + apply migrations, Dify, n8n), get Laravel/Freshdesk
syncing read-only, verify the 9 Maintenance Brain v1 questions
(`docs/PROGRAMME_PLAN.md` Section 7) work reliably end to end — only then
move to Lark/Freshdesk automation (Phase 4–5). Building AI actions (Phase
8) before v1's basic Q&A is solid is the most likely way to waste effort.

## Conventions established so far

- Every AI-initiated write should call `writeAuditLog()` from
  `apps/web/lib/audit.ts` — see that file's header comment.
- Server-side Supabase access always goes through `supabaseService()` in
  `apps/web/lib/supabase.ts` (service role, bypasses RLS) — never expose
  the service role key to the browser.
- External system ids (`laravel_client_id`, `laravel_project_id`,
  `freshdesk_ticket_id`) are the join keys back to source systems — match
  on those, not on names, when syncing.
- Risk-tiered actions (`docs/PERMISSIONS.md`): low/medium/high, with
  medium+high always requiring human approval regardless of AI confidence.

## Reference docs in this repo

- `docs/ARCHITECTURE.md` — component map, request flow, deployment topology
- `docs/DATA_MODEL.md` — table-by-table schema reference
- `docs/PERMISSIONS.md` — risk tiers and audit contract
- `docs/PROGRAMME_PLAN.md` — the full narrative roadmap and cost strategy
- `README.md` — local dev setup steps

<!-- GitHub App access to this repo confirmed by Rupash 2026-08-14T07:56:59Z -->

<!-- Commit author corrected to a GitHub-verified address, retrying auto-deploy check -->
