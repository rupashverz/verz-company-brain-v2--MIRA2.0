# Company Brain — full programme checklist

> ## SUPERSEDED 2026-08-21 — read `docs/ROADMAP.md` instead
>
> **This file is a second roadmap, and the newer one is the one that is kept
> honest.** `docs/ROADMAP.md` is 284 kB to this file's 20 kB, is regenerated
> into `/admin/roadmap`, and is a **hard CI gate** — editing it without
> regenerating the page fails the build. This file was last touched
> **2026-08-15** and nothing checks it.
>
> **Its 43 green ticks are not trustworthy, and one is provably wrong.** The
> "Knowledge schema + retrieval" row below is ticked and says
> *"knowledge_documents/knowledge_chunks with pgvector"*. Measured against the
> live database on 2026-08-21: **`knowledge_chunks` holds 0 rows** and the
> `embedding vector(1536)` column added by migration 0002 is populated on
> nothing. `knowledge_search` is live and is **lexical** — migration 0022's
> tsvector + GIN. Vector retrieval is Phase G and has not started.
>
> **The other 42 ticks have not been audited.** That is a statement of what was
> checked, not a suggestion that the rest are fine.
>
> Kept rather than deleted, the same way `docs/ARCHITECTURE.md` is kept: the
> reasoning in it is worth reading even where the status is not. **Deleting it,
> or auditing the remaining 42, is Rupash's call.**
>
> *Found while sweeping for the defect he caught on the blueprint — two tables
> disagreeing about which tools are in use. Same shape: a document that reads as
> current because nothing on it says otherwise.*

The one place that answers "what's done, what's next" across the **whole**
programme, mapped to the ten phases in
[`docs/PROGRAMME_PLAN.md`](docs/PROGRAMME_PLAN.md) §6 — not just the
Maintenance data layer.

Narrative version for a quick read: [`STATUS.md`](STATUS.md).
Technical detail: [`CLAUDE.md`](CLAUDE.md).
Anything sync-related: [`docs/SYNC_RUNBOOK.md`](docs/SYNC_RUNBOOK.md).

Last updated: 2026-08-15 (evening).

Legend: ✅ done and verified · 🟡 partly done · ⬜ not started · ⏸ deliberately deferred

---

## Where the programme actually stands

| Phase | Status | One-line |
|---|---|---|
| **1 — Foundation** | 🟡 **~70%** | Database, auth, API, logging, permissions and data sync are live and verified. **Dify and n8n do not exist yet** — that is the gap. |
| **2 — Maintenance Brain v1** | ✅ **Done** | All nine questions answer correctly against real data, 9/9 automated. |
| **3 — Knowledge Brain** | ⬜ **Not started** | One fixture SOP only. Google Drive parked by Rupash; Lark Docs untouched. |
| **4 — Lark AI (@-mention)** | 🟢 **~95%** | **MIRA is live and fully configured.** `npm run lark:doctor` passes every configuration check — credentials, published version, event subscription (`["接收消息"]`), all 20 scopes, Base access as the app. Warm ack 0.59-0.81s against Lark's 3s limit; duplicate delivery refused; forged token 401; acknowledges receipt with a 👀 reaction before answering. **Answering real questions in production since 2026-08-15**: "who are you?" (7.8s), "When is SNM Hosting expiring?" (26.8s, correctly resolving SNM → Sree Narayana Mission and quoting the plan, linked domain, status and renew note), "hello MIRA" (7.9s). DM access restricted to Rupash; group questions still have no per-user check — see Waiting on Rupash |
| **4b — Access control + Admin Console** | 🔨 **In progress** | v1.0.0 has NO access control. Assistant→channel hierarchy, capabilities/roles, Lark directory, whitelist, and /admin. Started 2026-08-15 |
| **5 — Freshdesk AI assistant** | ⬜ **Not started** | Ticket data is in and real-time; no AI analysis or draft replies. |
| **6 — Human + AI support tiers** | ⬜ **Not started** | Risk tiers documented, never enforced. |
| **7 — AI investigation agent** | ⬜ **Not started** | Needs Phase 3 and richer infrastructure data. |
| **8 — AI actions (tiered)** | ⬜ **Not started** | `ai_actions` schema and audit contract exist; nothing writes to them. |
| **9 — Proactive maintenance** | ⬜ **Not started** | Data is ready — 178 renewals expire within 30 days. Needs a scheduler. |
| **10 — Autonomous maintenance** | ⏸ Long-term | Not before 7–9 are proven. |

**The honest summary:** Phase 2 is genuinely finished and the data beneath it
is verified to a high standard. Phase 4's assistant, MIRA, is configured and
answering. Phases 5–10 are almost entirely ahead of us, and the two Phase-1
components that need a server — Dify and n8n — are written, committed and
tested but **not running anywhere**, because no server exists yet.

---

## Phase 1 — Foundation 🟡

| Item | Status | Notes |
|---|---|---|
| Supabase project + schema | ✅ | Singapore, 17 migrations applied |
| Auth (`@verzdesign.com` only) | ✅ | Enforced in middleware, re-checked server-side in the callback |
| API framework | ✅ | Next.js on Vercel, auto-deploy from GitHub, confirmed live |
| Logging / audit trail | ✅ | `ai_conversations` + `audit_logs`, exercised for real not just built |
| Permission model | 🟡 | Risk tiers in `docs/PERMISSIONS.md`; **not enforced** — nothing to gate until Phase 8 |
| Laravel read-only sync | ✅ | 4,538 records, **0 field mismatches** against source |
| Lark read-only sync | ✅ | 6,211 records from the **production** base, 0 mismatches |
| Freshdesk sync + real-time | ✅ | ~30,000 tickets; two Automation Rules pushing live |
| Read-only guarantee | ✅ | Verified in code; SELECT-only at the database grant |
| **Dify** | 🟡 code ready / ⬜ not running | The piece that mattered is built and live: `POST /api/knowledge/retrieval` serves Dify's External Knowledge contract from Supabase, so Verz's SOPs are never copied into Dify. Verified in production. Standing Dify itself up needs the server |
| **n8n** | 🟡 code ready / ⬜ not running | Three workflows rewritten against the real schema (the originals queried tables deleted in migration 0005 and an endpoint deleted in 0010). Every query and every Code node run against live data. `infra/vps/` holds the full stack. Needs the server |
| **Scheduled syncing** | 🟡 **1 of 3 running** | GitHub Actions runs Freshdesk nightly at 02:00 SGT — verified green, 1,356 tickets, 15/15 checks. **Laravel cannot run there**: its MySQL only accepts whitelisted IPs and runners get a fresh one each time (real error: "Host '64.236.134.56' is not allowed"). **Lark is now schedulable too** — it runs `--as bot` under MIRA's credentials rather than a personal keychain token (needed `base:record:read` plus MIRA added as a Base collaborator; verified by a bot-identity dry run returning 6,211 records, 0 new clients, 0 new websites). Both Laravel and Lark have live cron entries in `infra/vps/crontab.example` and are waiting only on the droplet |

## Phase 2 — Maintenance Brain v1 ✅

The nine questions from `docs/PROGRAMME_PLAN.md` §7 all answer correctly
against real client data.

| Item | Status | Notes |
|---|---|---|
| Client-360 endpoint + reasoner | ✅ | `BRAIN_REASONER=direct`; Moonshot/Kimi behind a swappable provider interface |
| The nine v1 questions | ✅ **9/9** | `apps/web/evals/v1-questions.mjs` asserts on answer content against live data |
| Search coverage | ✅ **16/16** | Every form staff use: company name, contact name, all 8 URL permutations, colleague email, project name |
| Cross-source client-360 | ✅ | One answer blending Laravel + Lark + Freshdesk, proven on real clients |
| **Cross-client query tools** | ✅ | Gap found by live testing and closed same day. Migration 0018 (two views + an aggregate function) plus three tools: `expiring_services`, `expiring_maintenance`, `portfolio_summary`. Verified live — the question the AI previously refused now returns 178 renewals, flags which are unchased, and cross-references the renew note to separate "declined" from "needs chasing" |

## Phase 2.5 — Data quality (not in the original plan; earned its place)

| Item | Status | Notes |
|---|---|---|
| Source-vs-Brain reconcilers | ✅ | Read source and Brain independently and compare field by field. Both report 0 missing / 0 extra / 0 mismatches |
| 15 integrity checks | ✅ | Run at the end of every sync, exit non-zero on failure |
| Merge rulebook CP0–CP6 + sync rules S1–S5 | ✅ | `scripts/merge-rules.mjs` — one authoritative ladder, no second copy |
| Off-by-one on every date | ✅ Fixed | 4,464 start and 4,450 end dates were a day early. **Every expiry was wrong** |
| Lark base was a stale copy | ✅ Fixed | Switched to production; two live renewals were a year out of date |
| Contact identity = email | ✅ Fixed | "Michelle" is 10 people; 294 names cover more than one email. Recovered 629 contacts |
| Client identity = company | ✅ in sync / 🟡 repair pending | 425 records had absorbed 1,295 companies. Split script ready, **needs Rupash's go-ahead** |
| 13 dropped Lark fields | ✅ Fixed | Including the whole renewal-reminder trail and Owner |
| Client dedup | ✅ 161 merged | **0 automatic merges remain**; 36 groups + ~127 records held for a human |
| Laravel enum lookups | ✅ | `maintenance_types`, `project_types`, `hosting_types` — all now resolve to real labels |

## Phase 3 — Knowledge Brain ⬜

| Item | Status | Notes |
|---|---|---|
| Knowledge schema + retrieval | ⚠️ | **PARTLY.** `knowledge_documents` holds 16 docs and `knowledge_search` is live over migration 0022's **tsvector + GIN**, which works. `knowledge_chunks` was created by 0002 with an `embedding vector(1536)` column and holds **0 rows, 0 embeddings** — verified against the live database 2026-08-21. Vector retrieval is Phase G. *This row previously read ✅ and named pgvector as the working path* |
| Real SOPs ingested | ⬜ | **One fixture document only** — which is why Q8 works against a test doc, not Verz's real process |
| Google Drive ingestion | ⏸ | Rupash's call; he'll handle the content later |
| Lark Docs ingestion | ⬜ | Untouched, not yet decided |
| Embedding model pinned | ⬜ | `vector(1536)` assumes an OpenAI-compatible model; changing it later means re-embedding everything |

## Phase 4 — Lark AI: the Maintenance Agent app 🟡

**This is the interface Rupash wants staff to actually use.**

| Item | Status | Notes |
|---|---|---|
| Webhook route | ✅ | `/api/integrations/lark/webhook` handles the verification handshake and forwards to `/api/brain/ask` |
| Lark app registered + published | ⬜ **Rupash** | No app exists — the credentials in `.env.local` are literally `FILL_ME`. Placeholders were briefly pushed to production and removed: a guessable verification token would let anyone make the bot speak |
| Bot identity for Base access | ✅ | `base:record:read` granted and MIRA added as a Base collaborator (Lark gates the document separately from the scope — the error went 99991672 → 91403 → ok). The renewals sync now runs as the app |
| @-mention answering in chat | ✅ code | Replies in-thread, strips `@_user_1` placeholders, apologises in-chat on failure and logs why. Verified end-to-end locally — the only step that failed was the final Lark call, on placeholder credentials |
| 3-second ack + async reply | ✅ | Fixed. Acks in **0.82s** measured, then answers via `waitUntil`. Duplicate delivery is blocked by `lark_events` (migration 0021) whose PRIMARY KEY is the event id — the insert IS the lock, so two concurrent retries cannot both answer |
| `open_id` → employee mapping | ✅ code / 🟡 data | Now matches `employees.lark_user_id` instead of passing the id through as an email (which matched nobody and labelled every Lark question "anonymous"). `employees` has 1 row, so nobody is attributed yet |
| Lark Base real-time push | 🟡 | Endpoint built and tested; Rupash couldn't find Automations in the UI (possible plan limit). Not a blocker |

## Phase 4b — Access control and the Admin Console 🔨 IN PROGRESS

Started 2026-08-15, after v1.0.0 was tagged. The gap it closes: **v1 has no
access control at all** — anyone in the Verz Lark tenant who can reach MIRA in
a group can ask it anything about any client.

**The structural decision, made before any code:** an *assistant* has
*channels*. MIRA-Web is not a second agent, it is MIRA's web channel — same
brain, same data, same permissions, different door. TIRA later is a different
assistant with its own channels. This is why data sources, sync status and
review queues live on the assistant's page rather than a global list: once
there are two assistants, "whose sync is this?" has to have an answer.

| Item | Status | Notes |
|---|---|---|
| Assistant → channel hierarchy | 🔨 | `assistants` + `channels`, MIRA with `mira-lark` and `mira-web` |
| Capabilities, roles, permissions | 🔨 | Three layers: permissions (machine, I maintain) → capabilities (7 human-level words) → roles (freely composed). Adding a tool never forces a role review |
| Per-person adjustments | 🔨 | Grant or deny one capability on top of a role; **deny always wins**; nullable channel scope so "web but not Lark" needs no migration later |
| Employee directory from Lark | ⬜ | `sync-lark-users.mjs`; needs `contact:user.base:readonly` |
| **Whitelist mode** | ⬜ | Only people in the directory may use the Brain. Flipped **after** the directory is populated, so nobody is locked out mid-day |
| Suspension | ⬜ | A role with no capabilities — same verb as everything else, applied across every channel at once |
| Who may add MIRA to a group | ⬜ | `im.chat.member.bot.added_v1` carries `operator_id`; MIRA leaves if added by anyone not permitted. Needs `im:chat.members:bot_access` |
| Direct messages restricted | ✅ | Live — `MIRA_DM_ALLOWED_OPEN_IDS`. Moves into the channel config in Phase C |
| Admin Console `/admin` | 🔨 | Three sections: **Assistants**, **People**, **Platform** |
| Multi-assistant ready | 🔨 | TIRA is a row plus its channels — no schema change, no code change |
| Automated backups | ⬜ | `npm run backup` exists and is manual. Manual backups are the ones that stop happening; needs the droplet |

### Admin Console — what it replaces

Every one of these is currently me running a script, editing code, or setting
an environment variable:

run a sync · switch reasoner · change model or provider · edit a system
prompt · edit MIRA's introduction · restrict who DMs · approve the 163
flagged records · add an SOP · see what has been asked · see why MIRA refused
something · take a backup · add an employee (no path exists at all today)

### Build phases

| | | Needs Rupash |
|---|---|---|
| **A** | Schema, `/admin` shell, People + Roles, MIRA and its channels seeded | no |
| **B** | Lark directory sync, then flip the whitelist | contact scopes |
| **C** | MIRA › Brain and Channels — prompt, introduction, tools, DM policy, group-add | one more scope |
| **D** | MIRA › Data — sources, sync status, run now, review queues | no |
| **E** | Activity, refusals, audit log, backups, settings | no |
| **F** | Models & providers, knowledge base, scheduled jobs | after the droplet |

---

## Phase 5 — Freshdesk AI assistant ⬜

| Item | Status | Notes |
|---|---|---|
| Ticket sync + real-time | ✅ | Delivered in Phase 1 |
| AI ticket classification | ⬜ | Cheap-tier model per plan §5 |
| AI analysis as a **private note** | ⬜ | Nothing client-visible, ever |
| Draft replies for human approval | ⬜ | |
| `ticket_similarities` populated | ⬜ | Table exists but empty — needs an embedding job, which needs n8n |
| Ticket briefing workflow | 🟡 built | `02-freshdesk-ticket-briefing.json` — calls `/api/brain/ask`, posts a **private note**, skips tickets with no resolved client. The handoff from the Freshdesk route now carries `clientId` (it never did) and a shared secret (there was none). Runs the moment n8n exists |

## Phase 6 — Human + AI support tiers ⬜

Three tiers: AI answers directly / AI drafts for approval / human handles with
AI support. Nothing built; depends on Phase 5.

## Phase 7 — AI investigation agent ⬜

Correlate hosting, Cloudflare, SSL, DNS, prior tickets and incidents into a
proposed root cause rather than a summary. Depends on Phase 3 and richer
infrastructure data.

## Phase 8 — AI actions, tiered ⬜

| Item | Status | Notes |
|---|---|---|
| `ai_actions` / `ai_decisions` schema | ✅ | Present from day one per plan §4 |
| Risk-tier enforcement | ⬜ | Documented, never enforced |
| Low-risk automatic actions | ⬜ | Clear cache, check SSL/uptime, update a ticket |
| Medium/high-risk approval gate | ⬜ | Always human, regardless of AI confidence |

## Phase 9 — Proactive maintenance ⬜

**The data is ready, and this is the nearest large win.**

| Item | Status | Notes |
|---|---|---|
| Expiry data complete + verified | ✅ | 2,108 active renewals; **178 expire within 30 days** |
| Existing reminder trail captured | ✅ | Lark's R1/R2/R3 Done, 1st/2nd/3rd Remind and Owner are now stored — a sweep must read these or it will chase renewals already chased |
| Cross-client query tools | ✅ | Done — `expiring_services` exposes the reminder trail so a sweep can filter to `not_yet_chased` |
| Daily sweep + risk scoring | ⬜ | Needs a scheduler |
| Lark alerts | ⬜ | Depends on Phase 4 |
| Collision check with the two existing reminder systems | 🟡 | Both understood (Laravel `maientance_email_trigger`, Lark's own fields); what actually *fires* Laravel's cron is still unknown — **must not become a third** |

## Phase 10 — Autonomous maintenance ⏸

Long-term. Not before 7–9 are proven.

---

## Other Brains ⏸

| Brain | Status |
|---|---|
| Web Brain | ⏸ Deferred by design — begins once Maintenance is proven, and reuses this foundation rather than duplicating it |
| Sales Brain | ⏸ Same |
| Digital Marketing Brain | ⏸ Named in the vision, never scoped — needs business input before any design |

---

## Cost stage

**Stage A** — $0–30/month plus small AI usage. Still Stage A: nothing is
running on a server yet.

Stage B starts the day the VPS is created (~$25–50/month for 8 GB / 4 vCPU in
Singapore, plus AI usage). Everything that runs on it is written and
committed — see `infra/vps/README.md`. 4 GB would save about $20 a month and
then swap under any real Dify load, which is not a saving.

---

## Waiting on Rupash

1. ~~**Access policy — DM restriction**~~ ✅ **DONE 2026-08-15, live and
   verified in production.** Rupash's `open_id` under MIRA's app came in with
   his first message (`ou_e8d9…`, cross-checked against the app's own
   `creator_id`), `MIRA_DM_ALLOWED_OPEN_IDS` is set, and the three cases behave:
   a stranger's DM is refused with a redirect, Rupash's DM is accepted, and a
   stranger in a group is accepted. Original note kept below.

   <details><summary>How it was built</summary>
   Rupash's rule: **only Rupash may chat with MIRA privately. Everyone else
   must ask in a group.** A one-to-one chat carries no witnesses; a group does,
   and that is the point — client financials and contact details get quoted in
   these answers.

   Built and deployed, inert until configured: the webhook reads the event's
   `chat_type` and enforces an allowlist on `p2p` only, leaving group chats
   open to whoever is in the group. Someone outside the allowlist who DMs MIRA
   gets a polite redirect rather than silence.

   **The one blocker, and it is a real trap: a Lark `open_id` is per-app.**
   The id we already have for Rupash (`ou_6a08…`) belongs to lark-cli's app,
   not to MIRA, so hardcoding it would silently match nobody. His id *as MIRA
   sees it* arrives with his first DM and is recorded in
   `lark_events.sender_id`. One env var then closes it.
   </details>

2. **🔴 THE WIDER ACCESS QUESTION — still open, and broader than the above.**
   There is no per-user check. The webhook authenticates the *event*, never the
   *asker*, so anyone in the Lark tenant who can reach MIRA gets full client
   data: contracts, prices, contacts, tickets. The web UI is gated to
   `@verzdesign.com`; Lark is not. Either restrict the app's availability scope
   at release (console-side, immediate) or say the word and I will add a staff
   allowlist — which also fixes attribution, since every question is currently
   logged as "anonymous" against a one-row `employees` table.
3. **A server** — a DigitalOcean droplet is the only thing between you and all
   three syncs running unattended. Both cron entries are written and waiting.
4. **Bundle split** go/no-go — 292 records → 593 proper company records
5. **4 sister-company cases** — Kumon `id.`/`au.`, Solis `benelux.`/`swiss.`, 10 NUS departments, HCLI
6. **2 ambiguous merges** — Dr. Mortgage vs OneStop; Emporio Team vs MultiNine
7. **~163 flagged records** — 36 merge groups + ~127 leftovers
8. **A decision on writes** — Phases 5 and 8 involve writing *additive* things (a private note, a chat reply). Not source-of-truth edits, but not read-only either
9. ~~**Lark app publishing**~~ ✅ done — MIRA is published with all 20 scopes and the message event subscribed

## What I'm building next

1. ~~Cross-client query tools~~ ✅ **done** — see Phase 2
2. ~~Scheduled syncing~~ ✅ Freshdesk nightly; Laravel's cron written and waiting on the server
3. ~~Dify + n8n~~ ✅ **everything that does not need a server is done** — retrieval endpoint live in production, three workflows rewritten and tested against real data, the VPS stack committed

The next build item is **knowledge ingestion**: `knowledge_documents` holds
one fixture SOP. The retrieval endpoint, the ranking and the Dify wiring are
all finished and will answer almost nothing until the real SOPs are in — that
is now a content gap, not a code gap, and it is the largest remaining one.

After that, two things blocked on Rupash rather than on me: the VPS, and the
Lark app's credentials.
