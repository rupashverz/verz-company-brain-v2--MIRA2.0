# Roadmap — Verz Company Brain

Last updated 2026-08-15.

Organised by **workstream**, not by phase number. The original phase order
(`docs/PROGRAMME_PLAN.md`) still describes the intent, but the work stopped
being a single line some time ago — access control, the admin console and the
infrastructure now advance independently and block each other in specific
places rather than in sequence. Naming the blockers is the point of this file.

Status key: **✅ done** · **🔨 in progress** · **⛔ blocked** · **⬜ not started**

---

## 0. What blocks what, in one place

| # | Blocked item | Waiting on | Who |
|---|---|---|---|
| 1.5 | Directory sync covers the team | Lark contacts **data range** is 1 user | Rupash |
| 1.6 | Whitelist mode | 1.5 | — |
| 3.2 | Laravel + Lark nightly sync | DigitalOcean droplet (Laravel MySQL whitelists IPs) | Rupash, Monday |
| 3.3 | Dify | 3.1 droplet | Rupash, Monday |
| 3.4 | n8n | 3.1 droplet | Rupash, Monday |
| 4.x | Four data decisions | Rupash's judgement — guessing fuses real companies | Rupash, Monday |
| 5.1 | MIRA answering from SOPs | Someone writing the SOPs | Rupash |

Everything else is mine and unblocked.

---

## 1. Access & identity

The question "who may ask what, where". Three gates, all failing closed.

### 1.1 Schema foundation — ✅
- 1.1.1 ✅ `capabilities` (7), `permissions` (11), `roles` (6) — three layers so a
  new tool joins an existing capability and no role needs revisiting
- 1.1.2 ✅ `assistants` / `channels` — MIRA with `mira-lark` + `mira-web`
- 1.1.3 ✅ `employee_adjustments` — per-person grant/deny, deny wins
- 1.1.4 ✅ `employee_capabilities()` — the one resolver; super admin holds
  everything, denies cannot strip a super admin
- 1.1.5 ✅ `guard_last_super_admin()` — refuses to remove the last administrator
- 1.1.6 ✅ `employee_emails` — several addresses per person, one primary
- 1.1.7 ✅ Staff as the default role (migration 0033)

### 1.2 The resolver — ✅
- 1.2.1 ✅ `lib/brain/access.ts` — resolves by Lark open_id or any email alias
- 1.2.2 ✅ Fails **closed** on resolver error
- 1.2.3 ✅ Service callers exempt first (n8n, Dify, the Lark webhook)
- 1.2.4 ✅ `allowedToolNames()` — tools filtered per person, refused mid-loop too
- 1.2.5 ✅ Single gate at `/api/brain/ask`, so every channel inherits it

### 1.3 Lark direct messages — ✅
- 1.3.1 ✅ Allowlist on `chat_type === "p2p"`, Rupash only
- 1.3.2 ✅ Refusals recorded, not dropped — who tried privately is worth knowing

### 1.4 Lark group chats — ✅
- 1.4.1 ✅ `assistant_chats` (migration 0034), default `blocked`, keyed by
  assistant so TIRA is a row not a schema change
- 1.4.2 ✅ Join handler — `im.chat.member.bot.added_v1`; an existing approval
  outranks the adder, `admin` capability approves implicitly, anyone else gets
  told why and MIRA leaves
- 1.4.3 ✅ Message gate — re-checked every message, because MIRA can be added
  while the endpoint is down
- 1.4.4 ✅ Maintenance Team pre-approved so the gate did not cause an outage
- 1.4.5 ✅ Verified both ways in production
- 1.4.6 ⬜ Handle `im.chat.member.bot.deleted_v1` (removed from group) — not
  subscribed; low value, the row simply goes stale

### 1.5 Directory sync — ⛔ **blocked on the Lark data range**
- 1.5.1 ✅ `scripts/sync-lark-users.mjs` — enumerates via `/contact/v3/scopes`
- 1.5.2 ✅ Nightly via GitHub Actions, verified green and idempotent
- 1.5.3 ✅ Real-time via `contact.user.created/updated/deleted` — **proven** by
  corrupting a row and watching Lark correct it in 15s
- 1.5.4 ✅ Never touches role or adjustments; deactivates, never deletes; never
  deactivates a super admin
- 1.5.5 ✅ `MIN_USERS_TO_TRUST_DEACTIVATION = 5` — a truncated read cannot
  deactivate the company
- 1.5.6 ⛔ **The app sees 1 user.** A contact *scope* says the app may read
  contacts; the *data range* says whose, and it defaults to the app owner. This
  makes both halves above silent no-ops rather than errors.
- 1.5.7 ✅ `npm run lark:doctor` check 6 reports it explicitly

### 1.6 Whitelist mode — ⛔ blocked on 1.5
- 1.6.1 ⬜ Rupash reviews `/admin/people`, corrects roles off the Staff default
- 1.6.2 ⬜ Flip `BRAIN_ACCESS_MODE=whitelist`
- 1.6.3 ⬜ Verify a non-directory user is refused on both MIRA and MIRA-Web

---

## 2. Admin Console

Rupash: *"where is the backend through which I as a SUPER ADMIN can see
everything and can manage this entire Company brain etc. instead of using
commands?"* — and *"should be easy and should not be very complicated for super
admin (me) to manage it."*

The information architecture is his: *"data source, syncs etc are more or less
depends per agent and should be within the interface of agent detail page not
on the dashboard of admin portal."* So anything that differs per assistant
lives under §2.4; only genuinely shared things live under §2.5.

### 2.1 Shell — ✅
- 2.1.1 ✅ `/admin` layout, guarded by the `admin` capability
- 2.1.2 ✅ Guarded in the layout, not middleware — one resolver, not two
- 2.1.3 ✅ Nav: Overview · MIRA · People · Roles
- 2.1.4 ✅ Overview shows what is **wrong** — unhealthy syncs and the refusal
  count — rather than a wall of healthy numbers. A sync that has never run
  counts as unhealthy: it is not fine merely for having no bad status yet
- 2.1.5 ⬜ Nav: Platform will need sub-pages once the tables grow past a
  20-row preview

### 2.2 People — ✅
- 2.2.1 ✅ Directory table: name, emails, role, status, question count
- 2.2.2 ✅ Change role
- 2.2.3 ✅ Per-person grant / deny / clear
- 2.2.4 ✅ Add or remove additional email addresses
- 2.2.5 ✅ Add a person by hand (for anyone not in Lark)
- 2.2.6 ⬜ Search / filter — fine at 1 person, not at 60
- 2.2.7 ⬜ Show *effective* capabilities per person (role ∪ grants − denies) so
  the answer to "what can this person actually see" is not a mental calculation
- 2.2.8 ⬜ Bulk role assignment — matters the day the directory lands

### 2.3 Roles — ✅
- 2.3.1 ✅ Editable role × capability matrix
- 2.3.2 ✅ Set the default role
- 2.3.3 ✅ Create a role
- 2.3.4 ✅ Super Admin locked — it always holds everything, and offering to
  remove one would show a change that never takes effect
- 2.3.5 ⬜ Delete / rename a role
- 2.3.6 ⬜ Attach roles to assistants from the UI (`role_assistants` is
  seed-only today)

### 2.4 Assistants — 🔨 **Phase C, next**

Route is `/admin/assistants/[key]`, parameterised on purpose: TIRA should be a
row, not a copied page.

- 2.4.1 **Identity & behaviour** — ✅
  - 2.4.1.1 ⬜ Edit name, description, status
  - 2.4.1.2 ✅ Edit the system prompt. The TypeScript constant stays as the
    **floor**: NULL in the column means "use the built-in", so reverting is
    clearing a field rather than remembering the old wording, and an empty
    textarea cannot leave MIRA unprompted
  - 2.4.1.3 ✅ Edit the introduction — proven live: built-in → override →
    revert, all three served correctly from production
  - 2.4.1.4 ✅ Version history + restore (migration 0036). Making a prompt
    editable *without* this would be a downgrade: today every change is a
    commit, so it is attributable, diffable and revertable
- 2.4.2 **Tools** — ✅
  - 2.4.2.1 ✅ Listed with their permission and enabled state
  - 2.4.2.2 ✅ Toggle a tool on/off, audited
  - 2.4.2.3 ⬜ Re-map a tool to a different permission
- 2.4.3 **Channels (the sister arrangement)** — 🔨
  - 2.4.3.1 ✅ MIRA + MIRA-Web listed as one assistant reached two ways
  - 2.4.3.2 ⬜ Enable/disable a channel
  - 2.4.3.3 🔨 DM policy **shown** on the page, read from where it actually
    lives. Deliberately not editable yet: the list is Lark `open_id`s, which
    are scoped per app and cannot be typed from memory, so a free-text box is
    mostly a way to lock yourself out of your own DMs. It becomes a picker once
    the directory sync can offer real people — i.e. after 1.5
  - 2.4.3.4 ⬜ Add a channel (API, future)
- 2.4.4 **Group chats** — ✅
  - 2.4.4.1 ✅ List with status, who added it, message count, last used
  - 2.4.4.2 ✅ Approve / block / forget, all audited
  - 2.4.4.3 ⬜ Show group members — "who can see MIRA's answers here" is the
    question approval is really asking
- 2.4.5 **Data sources** — 🔨
  - 2.4.5.1 ✅ Listed per assistant with schedule
  - 2.4.5.2 ✅ **Real last-run status.** All four syncs record `ok` /
    `degraded` / `failed` with a summary. The point is recording FAILURES:
    writing "ok" on success alone leaves a crashed sync showing its last
    success, so one broken for a week looks identical to one that ran a week
    ago. `degraded` is its own state — rows landed, checks did not pass
  - 2.4.5.3 ⬜ Run a sync from the UI
  - 2.4.5.4 ⬜ Link/unlink a source
  - 2.4.5.5 ⬜ Row counts and last-run summary
- 2.4.6 **Activity** — ⬜
  - 2.4.6.1 ⬜ Recent questions with asker, latency, tools used
  - 2.4.6.2 ⬜ Refusals, and why
  - 2.4.6.3 ⬜ Failures with the error
  - 2.4.6.4 ⬜ Cost per question, against `spend_cap_usd`
- 2.4.7 **Assistant lifecycle** — ⬜
  - 2.4.7.1 ⬜ Create an assistant (TIRA) from the UI
  - 2.4.7.2 ⬜ Clone an existing one as a starting point

### 2.5 Platform — 🔨 **Phase D, the read half done**

Only what is genuinely shared across assistants. Live at `/admin/platform`.

Everything here was already being *written* and read by nothing — 85 audit
rows, every refusal, every question with its latency — so it existed purely as
forensic material for someone willing to write SQL. Read-only for now: the
actions that belong here mostly need somewhere to execute, and buttons that
cannot work are worse than none.

- 2.5.0 ✅ The staff directory is registered as a platform connection (0035) —
  it is not one of MIRA's data sources, but it was the one scheduled job whose
  failure would silently freeze access control and it had nowhere to report
- 2.5.1 **Connections** — 🔨
  - 2.5.1.1 ✅ Every source with schedule, last run, status and summary
  - 2.5.1.2 ⬜ Credential status / test-connection button
  - 2.5.1.3 ⬜ Re-run a sync from the UI (needs the droplet)
- 2.5.2 **Backups** — ⬜ list, trigger, download; `npm run backup` exists but is
  CLI-only
- 2.5.3 **Audit log** — 🔨
  - 2.5.3.1 ✅ Last 20 writes: who, what, when, detail
  - 2.5.3.2 ⬜ Filter by actor, table, date — needed once 85 rows becomes 8,500
- 2.5.4 **Refusals** — ✅ surfaced with the reason. The point: someone turned
  away by access control reports it as the bot being broken, and a refusal and
  an outage are the same symptom from the chat
- 2.5.5 **Questions** — ✅ every question, channel, model and latency; this is
  also the adoption measure in §7
- 2.5.6 **Settings** — ⬜ `BRAIN_ACCESS_MODE` and similar, currently env vars

### 2.6 Models & providers — ⬜ **Phase E**

Rupash: *"including adding Models, agents etc."*

- 2.6.1 ⬜ `model_providers` / `models` tables
- 2.6.2 ⬜ Register a provider with its key
- 2.6.3 ⬜ Model profiles (cheap / medium / strong) mapped to real models
- 2.6.4 ⬜ Assign a profile per assistant — `assistants.model_profile` exists
  and is null
- 2.6.5 ⬜ Spend caps enforced, not just recorded
- 2.6.6 ⬜ Usage and cost per model
- 2.6.7 ⬜ Test a model before making it live

Today: Moonshot `kimi-k3` via `BRAIN_LLM_PROVIDER`. The Anthropic adapter
deliberately throws rather than being stubbed, so it lands with a benchmark
rather than silently becoming the default.

### 2.7 Knowledge — ⬜ **Phase F**
- 2.7.1 ⬜ List documents, with their chunk counts
- 2.7.2 ⬜ Upload / paste a document
- 2.7.3 ⬜ Edit and re-index
- 2.7.4 ⬜ Test a search query and see the real ranking
- 2.7.5 ⬜ Which assistants may read which documents

---

## 3. Infrastructure — ⛔ Monday

### 3.1 DigitalOcean droplet — ⬜
- 3.1.1 ⬜ Create it
- 3.1.2 ⬜ Whitelist its IP on the Laravel MySQL host — **the real reason this
  matters**: GitHub runners are refused outright (`Host '64.236.134.56' is not
  allowed to connect`), so a stable IP is the only way Laravel ever syncs
  unattended
- 3.1.3 ⬜ Run `infra/vps/bootstrap.sh` (written; installs and configures but
  deliberately does not start)
- 3.1.4 ⬜ Caddy + TLS

### 3.2 Scheduled syncs — ⛔ on 3.1
- 3.2.1 ✅ Freshdesk nightly, GitHub Actions, 02:00 SGT
- 3.2.2 ✅ Lark user directory nightly, GitHub Actions
- 3.2.3 ⛔ Laravel 02:15 SGT — cron written, commented out, needs the IP
- 3.2.4 ⛔ Lark renewals 02:45 SGT — same

### 3.3 Dify — ⛔ on 3.1
- 3.3.1 ✅ `/api/knowledge/retrieval` live and verified in production
- 3.3.2 ✅ Ranking is real (`search_knowledge`, migrations 0022–0024) — a flat
  1.0 would make `score_threshold` silently inert
- 3.3.3 ⛔ Stand up Dify
- 3.3.4 ⛔ Point its knowledge at our endpoint, **`score_threshold` = 0** (its
  default of 0.5 discards half of the correct hits)
- 3.3.5 ⛔ Diff the agent template before trusting it

### 3.4 n8n — ⛔ on 3.1
- 3.4.1 ✅ Three workflows rewritten against the real schema and tested
- 3.4.2 ⛔ Stand up n8n
- 3.4.3 ⛔ Import and schedule
- 3.4.4 ⛔ Morning expiry digest into Lark

---

## 4. Data quality — ⛔ Monday, needs Rupash's judgement

Each of these is held deliberately. Guessing fuses real companies, and that is
harder to undo than to decide.

- 4.1 ⛔ ~127 flagged leftover client records
- 4.2 ⛔ 38 held-back merge groups — components of 3+, or org-vs-org with no
  second signal
- 4.3 ⛔ The bundled-client split — Laravel files a person's name against many
  companies ("Michelle" holds 23 plans across four firms)
- 4.4 ⛔ Four sister-company families — `kumonasiaoceania.com` + `id.` + `au.`,
  `benelux.solis.com` + `swiss.solis.com`, ten `nus.edu.sg` departments,
  `hcli.org` + `sgln.hcli.org`
- 4.5 ⬜ `type_of_hosting` labels — unresolvable from the database; needs the
  dropdown's `value=` attributes
- 4.6 ⬜ Lark's dual-purpose Address field — real addresses on some rows, renewal
  notes on others

---

## 5. Knowledge content

- 5.1 ⛔ **`knowledge_documents` holds one fixture.** The retrieval endpoint,
  the ranking and the Dify wiring are finished and will answer almost nothing
  until real SOPs exist. **The largest remaining gap in the product, and it is
  content, not code.**
- 5.2 ⬜ Google Drive ingestion — KIV, Rupash's call
- 5.3 ⬜ Lark Docs ingestion

---

## 6. Later phases

Unchanged from `docs/PROGRAMME_PLAN.md`; listed so nothing looks forgotten.

- 6.1 ⬜ Freshdesk AI assistant — AI analysis as a **private note** only, never
  client-visible
- 6.2 ⬜ Xero, read-only — makes "everything about ABC before I call them"
  actually complete
- 6.3 ⬜ Investigation agent
- 6.4 ⬜ Tiered AI actions — medium and high risk always human-approved
- 6.5 ⬜ Proactive sweeps

---

## 7. Adoption

The half of the programme that is not code. `ai_conversations` already logs
every question with channel, asker and latency, so this costs a query, not a
build.

- 7.1 ⬜ Set a target (e.g. 10 distinct people asking 50+ questions a week by
  end of month 3)
- 7.2 ⬜ Weekly query against that table
- 7.3 ⬜ Review it

A Brain nobody asks questions of is a failed project regardless of the schema.
