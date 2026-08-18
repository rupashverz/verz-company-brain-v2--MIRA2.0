# Verz Company Brain — Architecture Review
## Deliverables A–D: current state, findings, target architecture, domain model

**Reviewed:** `C:\Claude\AI Transformation\verz-company-brain` — Next.js 14 App Router (`apps/web`), Supabase Postgres, 71 migrations.
**Method:** code, schema, live production data, config and integration files inspected directly. Every claim below is cited to `file:line` and was re-checked against the file rather than against the prior audit at `docs/MULTI_ASSISTANT_PLAN.md`.

---

## Summary before the detail

**Your conceptual model is correct, and the schema already agrees with it. The request path does not.**

`User → Channel → Agent → Reasoner → Model Resolution → Model` is expressed properly in migration `0029_access_control_foundation.sql` — assistants are parents, channels are children, tools and roles and prompts all hang off the assistant key. Every helper function underneath the entry point already takes an assistant key and filters on it correctly. What is missing is a single layer: **the entry point never names the agent.** `apps/web/app/api/brain/ask/route.ts` supplies the string `"mira"` nine times across eight lines, and the Lark webhook supplies it seven more. That one gap is what makes the whole rest of the model unreachable rather than merely unfinished.

The second structural gap is that **Reasoner is not a layer, it is an `if/else` inside an HTTP handler** (`route.ts:174` and `:219`). Because there is no interface, the Dify branch is not a different way of executing MIRA — it is a different agent, with its own prompt, its own model and its own tools, and it silently drops tool gating, money redaction, tracing, token accounting and the spend cap.

The third is that **the execution record cannot say what happened**. `ai_conversations` has no `assistant_key`, no `tier`, no reasoner, no provider and no channel foreign key. Every per-agent and per-tier number the console shows is therefore either global or wrong.

### Direct answers to the three questions you asked

**1. Should Provider be separated from Model?**
It already is, in the schema, and it is not separated in execution — which is the worst of the two states. `models.provider_key` is selected at `registry.ts:114`, attached to the entry at `registry.ts:145`, and read by nothing. The only consumers, `moonshot.ts:152` and `:234`, take `.modelId` and discard the provider. The adapter is chosen independently and globally by `settingOrEnv("BRAIN_LLM_PROVIDER")` at `llm/index.ts:24`. **Register an Anthropic or OpenAI model with a tier in `/admin/models` today and the Moonshot adapter will POST that model id to `api.moonshot.ai`.** Keep the separation; finish it by making the resolved row choose the adapter.

**2. Does a Model Policy abstraction beat a plain `Agent → Model` column?**
Yes — but three of the four policy kinds you named already exist and work, and none of them is bound to an agent:
- *primary + fallback* → `models.fallback_order` + `ESCALATION` (`registry.ts:101-107`, `:186`). Real, wired, request-path.
- *cost-optimised* → `router.ts`'s classifier and label→tier map, measured not assumed (`router.ts:42-58`).
- *fixed* → the `TIER_MODELS` floor (`moonshot.ts:50-58`).
- *capability-based* → **has no data, no consumer and no caller anywhere.** There are no per-model capability columns.

So what the agent needs is a **binding to mechanisms that already work**, not a fifth mechanism. Do not build a `policy_type` enum with a `settings jsonb` beside it — that would be a fifth abstraction over three working ones, and it is exactly the shape of `assistants.model_profile`.

**3. Should models expose capabilities?**
Only the two that already have a reader on day one. Tool calling is load-bearing and unchecked (`reasoner.ts:119` builds the tool list unconditionally); reasoning-channel behaviour is load-bearing and hardcoded (`router.ts:136`'s `maxTokens: 512` exists because Kimi thinks in a separate channel). Add `supports_tools` and `reasoning_style`. Defer `vision`, `structured_output`, `streaming` — none has a caller, and adding them now creates three more dead columns.

### The recurring failure, now at seven confirmed instances

You named four. I found three more, and one of them is armed:

| # | Capability declared | Reader | Status |
|---|---|---|---|
| 1 | `client.money` capability | gated nothing for two days | known, fixed |
| 2 | `assistants.model_profile` | console only, NULL live | known |
| 3 | roadmap 9.4.2 "assistant/channel model" | 16 hardcoded `"mira"` literals | known |
| 4 | `role_assistants` | zero readers under `lib/` — confirmed by grep | known |
| **5** | **`models.provider_key`** | **loaded per request, read by nothing** | **new — and it can send an Anthropic model id to Moonshot** |
| **6** | **`channels.status` / `.config` / `.kind`** | **console badge only; `config` is not even selected anywhere** | **new — "pause" does not pause** |
| **7** | **`ai_conversations.confidence`** | **no writer since migration 0003** | **new — oldest instance in the repo** |

Also new: `website_360` is a fully built tool the model is told to prefer, and it has **no `assistant_tools` row in any migration** — so no human can reach it, and it cannot be added from the console.

---

# A. Current architecture — how it actually works today

```mermaid
flowchart TB

  subgraph CH["CHANNELS - converge on one ENDPOINT, not on one FORMAT"]
    direction LR
    LARK["LARK WEBHOOK - 871 lines<br/>api/integrations/lark/webhook/route.ts<br/>7 x literal 'mira'<br/>ALSO holds: DM allowlist, group approval,<br/>directory sync, rating inference, refusal ledger"]
    WEB["WEB CHAT<br/>app/chat.tsx:72<br/>employeeEmail sent FROM THE BROWSER"]
    SVC["n8n, evals, benchmarks<br/>channel = 'api'<br/>379 of 439 live conversation rows"]
  end

  LARK -->|"channel:'lark' + employeeExternalId"| ASK
  WEB -->|"channel:'web_ui' + employeeEmail"| ASK
  SVC -->|"channel omitted"| ASK

  ASK["/api/brain/ask - THE single gate<br/>route.ts:44-62 AskRequestBody has NO assistantKey field"]

  ASK --> TERN["channelKey TERNARY :93<br/>'lark' to 'mira-lark' / 'web_ui' to 'mira-web' / else NULL<br/>the channels TABLE is never queried on any request"]
  TERN --> IDENT["resolveIdentity access.ts:83<br/>lark_open_id OR email only<br/>service token with no person = ALL capabilities"]
  IDENT --> LIM["checkLimits :130 - assistantKey: 'mira' HARDCODED"]
  LIM --> SW{"reasoner = settingOrEnv BRAIN_REASONER :142<br/>ONE GLOBAL VALUE FOR THE WHOLE DEPLOYMENT"}

  SW -->|"dify"| DIFY["DIFY BRANCH :174-218 - 44 inline lines<br/>sends ONLY query, client_id, user label"]
  SW -->|"direct - what is live today"| DIRIN

  DIFY --> DIFYAPP["DIFY APP owns its own prompt, model and tools<br/>ai/dify/apps/maintenance-brain-agent.yml<br/>pre_prompt :33-52, claude-sonnet :11-13<br/>the file never says MIRA"]
  DIFYAPP --> DROP["SILENTLY DROPPED under dify:<br/>tool gating, money redaction, tool tracing,<br/>token usage, cost, spend cap, tier,<br/>escalation routes, prompt version"]

  subgraph DIRIN["DIRECT BRANCH :219-298 - EVERYTHING THAT CONSTITUTES THE AGENT LIVES HERE"]
    direction TB
    T1["allowedToolNames( 'mira' ) :226<br/>service callers get undefined = all 9 tools"]
    T2["getAssistantConfig( 'mira' ) :227 - system prompt"]
    T3["getPromptVersion( 'mira' ) :239"]
    T4["getEscalationRoutes( 'mira' ) :253"]
    T5["assistants.model_routing WHERE key='mira' :261"]
    T1 --> T2 --> T3 --> T4 --> T5
  end

  DIRIN --> ROUTER["routeQuestion router.ts:111<br/>REAL cheap-tier model call<br/>its tokens and cost are DISCARDED"]
  ROUTER --> REASONER["answerQuestion reasoner.ts:74<br/>7 positional args, MAX_TOOL_ROUNDS = 6<br/>SYSTEM_PROMPT constant lives HERE :28<br/>including the Lark-only FORMATTING block :41-46"]
  REASONER --> TOOLS["executeBrainTool tools.ts<br/>9 tools declared, 8 registered<br/>website_360 unreachable by any human"]
  REASONER --> PROV["getLlmProvider llm/index.ts:24<br/>ONE global adapter, cached for the whole<br/>life of the serverless instance"]
  PROV --> MOON["MOONSHOT ADAPTER moonshot.ts<br/>model = pickModel(tier).modelId :152<br/>providerKey is LOADED AND THROWN AWAY"]
  MOON --> REG[("models table - tier, fallback_order,<br/>quota, cooldown<br/>THIS PART IS GENUINELY WIRED")]
  MOON --> KIMI(["api.moonshot.ai<br/>base_url and api_key read from process.env,<br/>NOT from model_providers"])

  REASONER --> LEDGER[("ai_conversations<br/>NO assistant_key, NO tier, NO reasoner,<br/>NO provider, channel is unvalidated free text")]
  REASONER --> TRACE[("tool_calls - correct and useful,<br/>but no actor and no assistant column")]

  ASK -.->|"NEVER CONSULTED ON ANY REQUEST"| DEC

  subgraph DEC["SCHEMA THAT LOOKS WIRED AND IS NOT - console reads only"]
    direction LR
    D1["channels.status / .config / .kind"]
    D2["assistants.status"]
    D3["assistants.model_profile"]
    D4["role_assistants"]
    D5["assistant_sources"]
    D6["models.provider_key"]
    D7["model_providers.base_url / api_key_env / status"]
    D8["employee_adjustments.channel_key"]
    D9["ai_conversations.confidence"]
    D10["message_templates.channel"]
  end

  classDef hard stroke-width:2.5px,stroke-dasharray:0
  classDef dead stroke-width:1.5px,stroke-dasharray:4 3
  class TERN,LIM,SW,DIFY,DROP,MOON,LEDGER hard
  class DEC,D1,D2,D3,D4,D5,D6,D7,D8,D9,D10 dead
```

**Read the diagram this way.** The left-to-right spine is correct and worth protecting: both channels really do come through one endpoint (`webhook:630`, `chat.tsx:69`), neither channel holds any part of MIRA's reasoning, and the models registry underneath is the best-built component in the repo. The failures are all *vertical*: the agent name never descends from the caller, the channel row never ascends into the request, the reasoner switch replaces the whole stack instead of one layer of it, and the ledger at the bottom cannot record which of any of them ran.

---

# B. Current codebase findings

Ordered by severity. Each follows **CURRENT → PROBLEM → RECOMMENDED → MIGRATION APPROACH**.

---

## Part 1 — Blocking findings

### B1. The agent is a constant, not a parameter — `/api/brain/ask` cannot name an assistant at all

**CURRENT.** `AskRequestBody` (`apps/web/app/api/brain/ask/route.ts:44-62`) declares `question`, `channel`, `employeeEmail`, `employeeExternalId`, `clientId`, `tier`, `promptVersionId`. There is no `assistantKey`. The assistant is supplied as a literal nine times across eight lines — `:93`, `:130`, `:172`, `:226`, `:227`, `:239`, `:253`, `:261` — and seven more times in `apps/web/app/api/integrations/lark/webhook/route.ts` at `:481`, `:512`, `:718`, `:728`, `:739`, `:745`, `:786`. Verified by grep: exactly 9 and 7.

What the prior audit does not state: **every function underneath already takes the key and filters on it.** `getAssistantConfig` (`assistant-config.ts:44-52`), `allowedToolNames` (`access.ts:221-229`), `getPromptVersion` (`:85-95`, which refuses a version belonging to another assistant at `:93-94`), `getEscalationRoutes` (`escalation.ts:21-31`), `checkLimits` (`limits.ts:36-50`). The entry point is the only unparameterised layer in the stack.

**PROBLEM.** An agent that cannot be named is not an agent, it is a deployment. Roadmap item 9.4.2 is marked done on the strength of the schema; the schema generalises and the request path does not. Creating "TINA" in `/admin/assistants` writes rows that no request can ever address — the console will show a fully configured assistant that answers nobody. It also means every per-agent control below it (tools, prompt, escalation, limits) has only ever been exercised for one value and has never been proven to *select*.

There is a second-order trap. `create_assistant` (`api/admin/assistants/route.ts:69-131`) inserts no `system_prompt` and no `introduction`, and `assistant-config.ts:58-59` falls back to the built-in `SYSTEM_PROMPT` — which is `reasoner.ts:28`, "You are MIRA — Maintenance Intelligence & Records Assistant". **The moment addressability lands without the identity fix, a new agent called TINA answers as MIRA, in MIRA's voice, with MIRA's Lark formatting rules.**

**RECOMMENDED.** `assistantKey?: string` on `AskRequestBody`, defaulting to `"mira"`, resolved once immediately after the body parse — preferably from the channel row (see B3) rather than from the request body — and threaded through all nine sites plus the seven webhook literals. Make the built-in floor a *template*, `buildFloorPrompt({ name, description })`, so a NULL row yields a correct prompt for whichever agent asked; or require a prompt for any assistant other than `mira` and refuse to answer without one, so a new agent is visibly unfinished rather than silently MIRA. Replace `answerQuestion`'s seven positional parameters (`reasoner.ts:135-180`, called at `ask/route.ts:282-291` with `undefined` as a positional placeholder) with an options object in the same change — `trace.ts:186-188` records that this signature has already blocked one intended change.

**MIGRATION APPROACH.** No DB migration. The default keeps Lark, n8n, the eval CLI and the benchmark scripts byte-identical. Land it together with the prompt-floor fix and `role_assistants` enforcement (B10) — an addressable second agent with no reachability check and a MIRA-named prompt floor is worse than an unaddressable one. Also fix `limits.ts:102` ("MIRA has reached today's spending limit") in the same change: **correcting the prior audit, the select at `limits.ts:47-48` is `rate_limit_per_hour, spend_cap_usd, spend_cap_action` and does not include `name`**, so the column has to be added to the select first.

*Over-engineering risk: low, and it runs the other way. This deletes a constant. No new table, no new interface.*

---

### B2. Flipping the Reasoner replaces the Agent rather than executing it — and the flip is global

**CURRENT.** `ask/route.ts:142` — `const reasoner = settingOrEnv("BRAIN_REASONER") || "direct";`. The Dify branch (`:174-218`) posts `{ inputs: { client_id }, query, response_mode: "blocking", user }`. It sends **no system prompt, no tool list, no capabilities, no assistant key, no tier**. Everything that constitutes the agent sits in the `else` branch at `:219-298` and is never reached. The replacement agent is a YAML file: `ai/dify/apps/maintenance-brain-agent.yml` carries its own `pre_prompt` at `:33-52`, its own `model_config: provider: anthropic / name: claude-sonnet` at `:11-13`, and its own `agent_mode.tools` at `:53-78`. A case-insensitive grep for "mira" in that file returns nothing.

Nothing binds a reasoner to an assistant. `BRAIN_REASONER` appears in exactly two live locations: the global settings row at `supabase/migrations/0061_settings.sql:78` (live value NULL) and `route.ts:142`. The `assistants` table has no reasoner column and there is no `reasoners` table. **Per-agent reasoner assignment is not unimplemented, it is unrepresentable.**

**PROBLEM.** This is the sharpest violation of your stated model. Your rule is that a Reasoner is a *replaceable execution mechanism* and that Dify must not become the foundation. Today the Reasoner is a **replaceable agent**: one global dropdown swaps identity, prompt, model, tool surface and authorisation enforcement at once, for every assistant simultaneously.

Precisely what drops, and what does not:
- **Still enforced under Dify** (they sit above the branch): identity resolution, the whitelist gate (`:94-109`), rate limits (`:129-138`). A suspended person is still refused.
- **Dropped**: tool-level gating (`:224-226`), field-level money redaction (`:289`), tool tracing (`:298`), token usage, tier.
- **Consequence not recorded in the prior audit:** `limits.ts:80-84` sums `ai_conversations.cost_usd` with `.not("cost_usd","is",null)`. Every Dify row is null, so `spent` is permanently 0 and **`assistants.spend_cap_usd` can never trip on any question.** The check still runs and still reports "allowed". A spend cap that under-counts is worse than one that is absent, because the console number looks authoritative.
- **Worse than an omission:** the Dify agent's structured-data tool points at `{{env.BRAIN_API_BASE_URL}}/api/brain/client/{client_id}` (`yml:64-70`). That route — `apps/web/app/api/brain/client/[id]/route.ts:24-39` — has **no identity resolution, no capability check and no redaction**; it calls `getClient360(supabaseService(), params.id)` and returns the result whole. So under Dify, money fields are not merely un-redacted by omission; the replacement agent's tool surface reaches a full-fidelity endpoint. This reopens the exact failure `redact.ts:4-30` documents as found and fixed.
- **One surviving fragment, instructively:** the identity short-circuit at `:169-172` sits *above* the branch, so after the flip the only surviving piece of MIRA is the canned "who are you" script. The assistant keeps its self-description while a different prompt, model and tool set answer every real question.

**RECOMMENDED.** Define the Reasoner boundary as a value type, not a branch:

```ts
interface Reasoner {
  key: string;
  capabilities: { tools: boolean; redaction: boolean; trace: boolean; usage: boolean; promptVersions: boolean };
  run(spec: AgentSpec, question: string, ctx: RequestContext): Promise<ReasonResult>;
}
type AgentSpec = { assistantKey; systemPrompt; tools; capabilities; tier };
```

`answerQuestion` already has almost exactly this shape and becomes `DirectReasoner` — the direct branch moves into `lib/brain/reasoners/direct.ts` unchanged, the Dify branch into `reasoners/dify.ts`. Add `assistants.reasoner_key` (nullable = platform default) so the choice is per-agent, with the global setting demoted to the default so it survives as a deployment-wide rollback lever.

The `capabilities` block is the load-bearing half. It makes a reasoner **declare what it does not do**, so the console can print it beside the dropdown and a third reasoner cannot quietly drop redaction. A Dify implementation must either carry the spec across (Dify `inputs` / system override) or refuse loudly when it cannot.

**MIGRATION APPROACH.** Extract the interface from the one working implementation — that is exactly the input needed before designing an adapter. One nullable column; NULL preserves today's behaviour. **Do not build the Dify implementation before Dify actually stands up** (task #44 is still pending); until then the branch should hold the spec check and a refusal. The highest value-per-hour item available today is a one-line warning on the Settings screen naming what the flip turns off.

*Over-engineering risk: medium, and worth naming. Designing a plugin registry from one instance is the same mistake correctly refused for `ChannelAdapter`. The defensible minimum is the `AgentSpec` type plus a refusal — a day's work that closes a live silent-degradation path. A `reasoners` table with a `settings jsonb` nobody reads would be `model_profile` at screen scale.*

---

### B3. The agent does not own its channels at runtime — the channel row is decorative, and "pause" does not pause

**CURRENT.** `ask/route.ts:93` — `const channelKey = body.channel === "lark" ? "mira-lark" : body.channel === "web_ui" ? "mira-web" : null;`. The `channels` table is never queried on any request path. Verified: every read in the repo is the console —

- `apps/web/app/admin/assistants/page.tsx:38` — `.select("assistant_key, kind, status")`
- `apps/web/app/admin/assistants/[key]/page.tsx:53` — `.select("key, kind, name, status")`
- `apps/web/app/api/admin/assistants/route.ts:93` — an insert on assistant creation

`config` is never named in any select anywhere in the repo, so it is **neither read nor displayed**. The live rows carry `{"dm_policy":"super_admin_only","reply_in_thread":true,"acknowledge_receipt":true}` (seeded `0029:176-179`) and all three are hardcoded elsewhere instead: `reply_in_thread` is `const inThread = message.chat_type === "group";` (`webhook:431`); `acknowledge_receipt` is the literal `"🔎 MIRA is on it..."` (`webhook:622`); `dm_policy` is the global `settingOrEnv("MIRA_DM_ALLOWED_OPEN_IDS")` (`webhook:434`).

Two facts not in the prior audit: **(1)** `channel: "api"` yields `channelKey = null`, and **379 of 439 live `ai_conversations` rows are `api`** — 86% of all traffic runs outside any channel, and no assistant has an `api` channel row even though `0029:155`'s CHECK permits the kind. **(2)** The channel is declared by the caller, so a signed-in web user can POST `channel: "lark"`.

**PROBLEM.** The parent/child relationship `0029` argues for at length exists in the console and nowhere else. "An Agent has Channels" is not a runtime fact: nothing traverses assistant → channels, so a second agent's channels are rows that cannot route, cannot be paused, and cannot scope an exception.

The operational consequence is the one that will bite first: **`channels.status` is an incident control that does not exist.** Setting `mira-lark` to `paused` in the console changes the badge at `[key]/page.tsx` and nothing else — the webhook answers exactly as before. That is worse than having no pause button, because someone will use it during a bad-answer incident and believe MIRA is silenced. `assistants.status` (`0029:140`) is identical, and is worse still: there is no writer either — `create_assistant` hardcodes `status: "active"` and the `set_limit` allowlist at `api/admin/models/route.ts:284` is `["rate_limit_per_hour","spend_cap_usd","spend_cap_action"]`. **Pausing MIRA today means a Vercel env change or a SQL statement.**

The `mira-` prefix in the ternary also means the string is simultaneously an assistant identifier, so channel resolution and agent resolution are the same hardcode wearing two hats.

**RECOMMENDED.** Resolve the channel by `(assistant_key, kind)` from `channels` at the top of POST, with the kind derived from the *entry point* rather than the request body — the web route knows it is web, the Lark webhook knows it is Lark. Select `key, status, config, assistants(status)` and refuse before `checkLimits`, with **distinct reasons** for "assistant paused" and "channel paused", because they are different incidents and go to different people. Take `assistant_key` from that row — which is also how B1 gets solved without trusting the caller. The Lark webhook then reads `dm_policy`, `reply_in_thread` and `acknowledge_receipt` from `config`. Give `config` a typed discriminated union per `kind`, parsed on read, rather than treating it as a free settings bag.

**MIGRATION APPROACH.** One query at the top of the ask route, plus a seed for the `api` channel per assistant (or remove `'api'` from the CHECK, so the largest traffic class stops being channel-less). No schema change — the column already exists and is already seeded. Keep `settingOrEnv("MIRA_DM_ALLOWED_OPEN_IDS")` as the fallback for one release so the cutover is observable in the logs rather than a flip. Add a status action to `/api/admin/assistants` with an audit row and render status as a control, not a badge.

Acceptance test, in this repo's own habit: **pause `mira-web`, ask from the browser, get a refusal that names the channel; ask from Lark, still get an answer.**

*Over-engineering risk: low for the resolution. High for what usually gets bundled with it — do not widen `channels.kind` and do not build a `ChannelAdapter` here. Rule for `config`: a key goes in only in the same change that adds its reader. Three keys are already seeded with no reader; wire those three, add none.*

---

### B4. `website_360` — a tool the agent executes but was never registered to it

**CURRENT.** `brainTools` declares nine tools (`apps/web/lib/brain/tools.ts:22, 38, 54, 69, 93, 113, 136, 160, 176`). Production `assistant_tools` holds **eight** rows: `client_360`, `expiring_maintenance`, `expiring_services`, `find_client`, `knowledge_search`, `live_site_check`, `portfolio_summary`, `search_clients`. `website_360` is absent, and **no migration ever inserts it** — verified by grep across all 71 migrations; the only inserts are `0029:242`, `0039:27` and `0058:21`.

The tool is fully built: parameters, a 60-word description telling the model to "PREFER THIS over client_360 when the question is about a specific domain", execution at `tools.ts:609-638`, money redaction at `:635`, trace summarisation at `trace.ts:124`, and an eval at `evals/money-redaction.mjs:236`. Its own multi-match branch returns *"Pick one by websiteId and call website_360 again"* (`tools.ts:623`) — an instruction no human-facing request can follow.

At `ask/route.ts:224-226` humans get `await allowedToolNames(...)` and **machines get `undefined`** — so service callers see nine tools and every member of staff sees at most eight.

**PROBLEM.** A capability declared in code, described to the model, and reachable by nobody. `tools.ts` records that 178 clients hold more than one website and 18 domains carry more than one website row — `website_360` exists precisely for those questions, and every one of the 126 staff gets `client_360`'s whole-company answer instead. It also means **machine traffic and human traffic run measurably different agents**, which is why the eval gate scores a surface production does not have.

It cannot be fixed from the console: `toggle_tool` 404s when no row exists (`api/admin/assistants/route.ts:391`) and `create_assistant` only copies rows from an existing assistant (`:103-113`). There is no add-tool action anywhere.

**RECOMMENDED.** One migration registering `('mira','website_360','client.read', true)` with `on conflict do update`, mirroring `0058`. `client.read`, not `client.search`, for `0058`'s stated reason: `website_360` returns full contract history and contract values, so it inherits the permission of the most it can reveal. Then implement the CI assertion: **`brainTools` reconciled against `assistant_tools` at deploy**, so a tool added in code cannot again ship unregistered. That assertion is not hypothetical — it fails today.

**MIGRATION APPROACH.** One insert, no schema change, no behaviour change for anyone lacking `client.read`. Add an `add_tool` action to `/api/admin/assistants` so this class of gap is console-fixable next time.

*Over-engineering risk: none. The risk is in the neighbour — do not build a generic tool-registry sync service. One insert plus one CI assertion.*

---

### B5. The execution record cannot say which agent, channel, reasoner, tier or provider answered

**CURRENT.** `ai_conversations` (`0003_ai_ops_audit.sql`) carries `channel`, `model_used`, `cost_usd`, `latency_ms`, `rating`, `requested_by_employee_id`, token counts — and:

- **no `assistant_key`.** Verified absent across all 71 migrations. The only appearance of the assistant on the request path is the literal at `route.ts:130`.
- **no `tier`.** `route.ts:278-280` computes `tier` and `routingLabel` and does `console.log(...)`; the insert at `:325-339` does not carry them. Because `TIER_MODELS` maps `medium` and `strong` to the same `kimi-k3` (`moonshot.ts:55,57`), **medium and strong answers are indistinguishable in the database even by model.**
- **no reasoner, no provider.**
- **`channel` is unvalidated free text** written as `body.channel ?? "api"` (`:327`), with no CHECK and no FK, from a compile-time union over `await req.json()`.
- **`confidence numeric(4,3)`** (`0003:15`) — zero writers since 2024, zero readers. Seventh instance of the pattern.

There are five spellings of "channel" in the system: the request union `lark|web_ui|api`, the channel key `mira-lark|mira-web`, `channels.kind` = `lark|web|api`, the free-text `ai_conversations.channel`, and `message_templates.channel`. `web_ui` vs `web` is a live mismatch, and it already costs something: `admin/assistants/[key]/page.tsx:106` filters conversations `.in("channel", ['lark','web'])`, so **every web conversation is dropped from MIRA's own dashboard.** On the same screen, the `tool_calls` query at `:108` has no assistant or channel filter at all — it renders the entire deployment's 30-day trace data as MIRA's, directly contradicting the file's own comment at `:86-91` that "a wrong number is worse than a missing one".

Refusals are equally blind. On the Lark path every turn-away is written to `lark_events` (`webhook:452-461`, `:495-506`, `:120-134`). On the web path, `ask/route.ts:101-109` (403) and `:136-138` (429) return JSON and **write nothing**. `/admin/activity/refusals` describes itself as "Every request the access rules turned away" and covers one of two live channels. `access.ts:44` declares a refusal reason `no_channel_access` that is never assigned anywhere in the repo.

**PROBLEM.** Everything else in this review is unmeasurable until this is fixed. You cannot answer "what did the second agent cost", "did the cheap tier actually help", "which vendor served this answer", "how often did we fail over", or "who was refused and why" — and roadmap items #79, #83, #85 and #86 are all cost and latency work with no per-tier record to measure against. This is also why five capability regressions were found by inspection rather than by monitoring: **there is no outside view.**

**RECOMMENDED.** One migration, four additions:

1. `ai_conversations`: add `assistant_key`, `channel_key` (FK to `channels.key`), `tier`, `reasoner_key`, `provider_key`, `source` (`'human' | 'eval'`). Keep the free-text `channel` for one release, write both, compare the counts, then drop it — the comparison is the point, it turns a vocabulary mismatch into a number rather than a screen that quietly reads $0.00.
2. `tool_calls`: add `assistant_key` and `employee_id`. The actor column matters because on the reasoner-failure path `route.ts:304` writes the trace and returns at `:305`, **before** the `ai_conversations` insert at `:323` — so on exactly the requests worth investigating, the join has nothing to join to.
3. New `access_refusals(id, occurred_at, assistant_key, channel_key, principal_kind, external_id, employee_id, reason, detail)`, written at all three refusal returns on every channel. Rate-limit refusals go in the same table.
4. Drop `ai_conversations.confidence` — no readers, no writers, and superseded by the rating columns from `0051`.

Also: record fallback rather than logging it. `registry.ts:190-193` and `:211-213` already know the model asked for and the model used; write that pair. And fold the classifier's usage into the conversation total (`router.ts` currently discards `response.usage`), because `model_usage()` derives the cheap model's quota — and therefore its own failover threshold — from `ai_conversations`, and is short by exactly one request per routed question.

**MIGRATION APPROACH.** Additive and non-breaking; backfill `assistant_key = 'mira'` and `channel_key` from the `web_ui → mira-web` / `lark → mira-lark` mapping explicitly in the migration rather than deriving it, because two spellings already exist in production rows. Repoint `refusals/page.tsx` to the union of `access_refusals` and `lark_events` for one release. **Do this early** — it is cheap while the tables are small, and every later change wants to be measured against it.

*Over-engineering risk: low. Resist making it a general `events` table with a jsonb payload — that is how a refusal ledger becomes an unqueryable log. Typed columns, one row per refusal, four reasons.*

---

### B6. The one shared system prompt carries Lark's formatting rules, and the web renderer was then built to match them

**CURRENT.** `apps/web/lib/brain/reasoner.ts:41-46`, inside the `SYSTEM_PROMPT` every channel receives — verified verbatim in the file:

```
FORMATTING — these answers are read in a Lark chat, not on a web page:
- Use **bold** for the things that matter…
- NEVER use markdown tables. They do not render in Lark and arrive as a wall of pipe characters…
- No headings (#, ##)…
- Bare URLs are fine; Lark linkifies them.
```

`getAssistantConfig(supabase, assistantKey)` takes an assistant parameter and **no channel parameter** (`assistant-config.ts:44-52`), so whether the live prompt is the DB override or this built-in floor, it is one string for every door. `assistants.system_prompt` is NULL in production, so **this constant is MIRA's actual live prompt today.**

The coupling then runs the other way. `apps/web/app/chat.tsx:264-271`, above the web renderer: *"The system prompt tells it to use bold, bullets and no tables, because that is what renders in a Lark chat — so the web only has to handle the same subset."* `chat.tsx:273-292` implements exactly that subset and nothing else.

**PROBLEM.** The most literal violation of "neither channel may hold its own copy of MIRA's reasoning" — inverted: **the agent is holding one channel's presentation rules, and the other channel has been built around them.** Web answers are degraded right now, with one assistant and one prompt: a renewals question that is naturally a table gets a bulleted list because Lark cannot render pipes, in a browser that can.

It also cannot be fixed from the console. Because the block lives in the code floor and the DB column is NULL, an admin who wants tables on the web has to paste an entire replacement prompt into the textarea — which then makes the built-in floor dead for every future improvement. "Built-in is the floor" and "channel rules are editable" cannot both hold while the rules live inside the floor.

**RECOMMENDED.** Formatting is channel-owned. Move the FORMATTING block out of `SYSTEM_PROMPT` into `channels.config.formatting`, and append it at request time **exactly the way `escalationPromptBlock` already is** at `ask/route.ts:253-254` — same mechanism, same cache-prefix argument, already proven in this codebase.

**MIGRATION APPROACH.** Two steps, in this order, or web output breaks:

1. Put today's Lark text into `channels.config` for **both** rows and append it after the escalation block. Behaviour is byte-identical — that is the point.
2. Extend `chat.tsx`'s `Markdown` to render `|` tables and `##` headings, verify by rendering the page, *then* relax `mira-web`'s block.

**Correcting the prior audit:** its acceptance test for this item is "ask the web UI for something table-shaped and confirm you get a table". That test would fail today regardless of the prompt, because the renderer cannot draw a table. Shipping step 1 alone produces a change that looks done, tests green on "the field saved", and degrades nothing — but shipping the relaxation without the renderer degrades the answers it was meant to improve.

*Over-engineering risk: low. One jsonb key, one string concatenation at a site that already does this, ~30 lines of renderer. Do not build a per-channel "capability descriptor" (supportsTables, supportsHeadings, maxLength) driving prompt generation from two channels.*

---

### B7. The Lark webhook holds platform logic — and two rules exist twice, in code that says so

**CURRENT.** `apps/web/app/api/integrations/lark/webhook/route.ts` is 871 lines. I classified it line by line. **Correctly channel-specific and should stay:** `maxDuration = 120` (`:23-26`), the wire format (`:53-90`), `cleanQuestion` stripping `@_user_N` (`:99-101`), the `url_verification` handshake (`:173-188`), verification-token auth (`:193-214`), the mention gate comparing `open_id` rather than a name (`:304-330`), `inThread = chat_type === "group"` (`:431`), the event claim (`:518-539`), the reply calls. That is genuine, correct concreteness — a Lark adapter should say Lark.

**Platform logic that has leaked in:**

- `:807-870` **`syncOneUser`** — the whole directory/identity lifecycle: `employees` insert/update, `active:false` deactivation, super-admin protection (`:820`, `:841`), default-role lookup (`:851-855`). This duplicates `scripts/sync-lark-users.mjs`, and the duplication is *admitted in the code*: `lib/integrations/lark.ts:488-495` — "the rule exists twice. KEEP THEM IN STEP."
- `:711-792` `handleBotAddedToChat` — assistant-level authorisation, `resolveIdentity` at `:739`, `can(identity,"admin")` at `:741`.
- `:477-516` the group-approval gate, with `.eq("assistant_key","mira")` at `:481`.
- `:439-464` the DM policy — who may speak to the assistant at all.
- `:366` — `const windowStart = new Date(Date.now() - 30 * 60_000)`, a second unimported copy of `FEEDBACK_WINDOW_MINUTES = 30` (`lib/brain/feedback.ts:17`, not exported), with the webhook's own comment at `:364` saying it must match.
- `:511-515` the usage counter `touch_assistant_chat` fires **before** the idempotency claim at `:521`, so every Lark redelivery increments `message_count` again — contradicting `0034:61-64`, which added the atomic counter specifically to keep the count honest.

**PROBLEM.** Three live consequences with only one channel:

**(a)** The 30-minute rating window is defined twice, so changing `feedback.ts` silently desynchronises "is this message heard" from "is there anything to rate".
**(b)** The directory sync rule exists twice, and I found **three divergences the prior audit did not**: the webhook never reads `active_locked` while `sync-lark-users.mjs:456` does (so a person hand-activated in the console is protected from the nightly job and *not* from a `contact.user.*` event); the webhook gives every new joiner `defaultRole.key` while the nightly sync gives outside-domain people `role_key: "suspended"` (`sync-lark-users.mjs:159-166`); and the webhook matches on `lark_open_id` only (`:836`) while the nightly sync matches open_id *then* email (`:345`), so a hand-seeded employee with no open_id gets a duplicate row. There are no test files anywhere in the repo, so nothing guards the twins.
**(c)** `message_count` over-reports and `last_message_at` moves on a message that was never answered — the console's only "is this group actually used" signal.

**RECOMMENDED — in falling order of risk, not all at once.**

1. **Export `FEEDBACK_WINDOW_MINUTES` and import it at `:366`.** 10 minutes. Removes a live desync.
2. **Move the `touch_assistant_chat` call below the claim** (`:539`). Three-line move, no migration. Ships on its own.
3. **Move `syncOneUser` into a shared module and have both callers import it**, adding the missing `active_locked` / external-domain / email-match rules in the process. Half a day, kills three live bugs.
4. Extract the group-approval decision into `lib/brain/chat-approval.ts`.
5. **Only then** consider a `ChannelAdapter` interface — and only with a second concrete channel chosen.

**MIGRATION APPROACH — two corrections to the obvious plan.**

**The shared module must be `.mjs`, not `.ts`.** `.github/workflows/sync-users.yml:67` runs `node scripts/sync-lark-users.mjs` with `npm ci` and no transpile step; no `.mjs` in `scripts/` can import TypeScript. The repo already solved this exact problem — `lib/fill-template.mjs` is imported by both `lib/templates.ts` and `scripts/send-digest.mjs`, and its header explains why. So: `lib/directory/sync-one.mjs`. This is also the actual reason the twin exists, stated at `lark.ts:488-495` — it is a constraint, not laziness.

**Refusal copy must not move into `message_templates`.** `supabase/migrations/0063_message_templates.sql` explicitly lists refusals as OUT, on the security ground that "an unauthorised person must not be able to influence what they are told, and a refusal that could be edited is a refusal that could be softened." That reasoning is correct and should be preserved. The real problem is that the same two refusals are worded **three different ways** — `ask/route.ts:104-107`, `app/page.tsx:36-38`, and `webhook:446-448`/`:491`. Fix: one `lib/brain/refusals.ts` exporting canonical strings by reason, imported by all three. Still code, still uneditable, just once. Only the greeting (`:732-734`) and the receipt line (`:667-669`) are `message_templates`-eligible.

*Over-engineering risk: high for step 5, near-zero for 1–4. Steps 1–4 are de-duplication with a named victim each; they do not need a second channel to justify them and should not wait for one. Do not build an abstract Channel SDK, a plugin registry, or a `channel_adapters` table.*

---

### B8. No wall-clock timeout exists anywhere on the request path

**CURRENT.** `grep -rn "AbortSignal|AbortController|signal:" apps/web/lib apps/web/app` returns **zero hits**. Every outbound fetch is unbounded: `moonshot.ts:196` (the model call), `route.ts:190` (Dify), `webhook:630` (the webhook's own call back into the Brain).

The retry budget is bounded in *attempts*, not seconds: `MAX_TOOL_ROUNDS = 6` (`reasoner.ts:57`) multiplies `MAX_ATTEMPTS = 3` (`moonshot.ts:191`), so a single question can make **up to 18 provider requests**. The comment at `moonshot.ts:188-190` reasons "bounded to roughly six seconds of waiting, well inside the route's maxDuration" — true per `chat()` call, and there are six of them, and it bounds the *sleeping*, not the *hanging*.

The only ceiling is `maxDuration = 120` (`route.ts:25`), which is a platform kill: the function dies, **no conversation row is written**, and on Lark it surfaces as the generic "Sorry — MIRA couldn't answer that just now" (`webhook:667-669`).

Separately, a conversation row that fails to insert is a `console.error` and nothing else (`route.ts:343-345`). Execution continues, the answer is delivered and never recorded, it cannot be rated, it does not count toward the rate limit or the spend cap or `model_usage` — and `writeTrace` at `:352` still runs, so the `tool_calls` rows land as permanent orphans indistinguishable from a genuinely failed answer, which is exactly the signal `scripts/trace-report.mjs:183-186` treats as "the reasoner threw".

**PROBLEM.** A hung socket on round 4 burns the whole 120s budget with the retry counter still at 1, and the user gets a generic apology with no record of what happened. And a transient Supabase blip during a busy period silently uncaps spending, uncaps the rate limit, and poisons the orphan signal at the same time — every one of those failures reads as normal operation.

**RECOMMENDED.** State the principle and enforce it in one place: **retry belongs at the model-call boundary and nowhere else.**

- Compute `deadline = startedAt + BUDGET_MS` once in `ask/route.ts`, pass it through `LlmChatOptions` (which already carries `maxTokens` and `tier`), and have `moonshot.ts:194` refuse to *start* an attempt that cannot finish before it.
- Retry the conversation insert once, and if it still fails, return `recorded: false` in the response body and log it as a distinguishable line. Do not fail the request — the answer is already produced and paid for. The point is that "not recorded" must be a state something can see.
- Write down now, in the same place `BRAIN_REASONER` is described (`0061:78-81`), that **no Brain-side retry is added around Dify** — Dify's own retry *is* the model-call retry for that reasoner, and adding one produces exactly the nested-retry problem you are guarding against.
- The eval scripts already nest: `evals/v1-questions.mjs:181-189` re-asks a failed question up to 3 times and takes a majority verdict, and `evals/search-combinations.mjs:173-182` re-asks once after an 8s sleep. Each re-ask is a full trip through provider retry, so one eval question can reach 9 provider attempts — and each writes an `ai_conversations` row with nothing marking it as an eval. Stamp them with the `source` column from B5.

**MIGRATION APPROACH.** Additive and small. `deadlineMs: number` on `LlmChatOptions` and one check before each attempt. Five lines at the insert site plus one response field — `chat.tsx` and the Lark webhook already tolerate a null `conversationId`.

*Over-engineering risk: a deadline object threaded through a provider interface grows into a cancellation framework. Keep it to one number and one check. Do NOT build a retry policy abstraction, a circuit breaker, or configurable backoff — `MAX_ATTEMPTS` and the backoff curve are fine as constants and should be disclosed read-only rather than made editable.*

---

## Part 2 — Important, not blocking

### B9. Model policy — two model columns on the agent: one rendered and never read, one read and never rendered

**CURRENT.** `assistants.model_profile` (`0029:146`): live value NULL. Four references, all console — `admin/assistants/[key]/page.tsx:45` (select) and `:393` (renders `model profile default`), `admin/models/page.tsx:42` (select), `models-table.tsx:61` (typed into a prop and **never rendered**; the Limits panel headers at `:502` do not include it). **Zero readers under `apps/web/lib/`, confirmed by grep. Zero writers anywhere** — `set_limit`'s allowlist at `api/admin/models/route.ts:284` excludes it.

`assistants.model_routing` (`0047:25`): live value TRUE, read on the request path at `ask/route.ts:258-263`. It has **no console reader and no writer anywhere.** So tier routing is on for 126 people, no screen says so, and turning it off requires SQL.

**PROBLEM.** `model_profile` rendering as "default" reads to an administrator as "this assistant is on the default profile, and there are others". There is no profile mechanism at all — it is the strongest single claim in the console that per-agent model selection exists. Meanwhile the one per-agent model control that *is* real is invisible and unwritable. And the schema actively prevents a per-agent chain: `0045:54` creates `unique index idx_models_tier_order on models (tier, fallback_order)`, so there is exactly one first-choice medium model for the entire deployment.

**RECOMMENDED.** Delete `model_profile`'s render and prop plumbing now (three lines); drop the column in the same migration that introduces real per-agent resolution, so the drop and the replacement land together and the roadmap line moves once. Replace it with `assistant_models(assistant_key, tier, model_id, fallback_order)` — the shape that demonstrably works — read inside `loadChains` and falling back to the global chain when an agent has no rows. Surface `model_routing` on the assistant page and make it writable. And either route the picked `Entry.providerKey` into adapter selection or delete the field, so the schema stops implying a separation execution does not have.

**MIGRATION APPROACH.** `assistant_models` with no rows changes nothing. Do it **after** the ledger records `assistant_key` and `tier` (B5), so the change can be measured rather than asserted.

*Over-engineering risk: high on one specific shape — a `policy_type` enum (fixed | primary_fallback | cost_optimised | capability_based) with a `settings jsonb` beside it would be a fifth abstraction over three working mechanisms and one that has never had a consumer. Capability-based routing has no data to route on. Bind the agent to the existing chain; add a policy vocabulary only when two agents genuinely need different ones.*

---

### B10. `role_assistants` is never enforced — who may reach which agent is the one access axis with no gate

**CURRENT.** `0029:184` defines it with the comment "Which assistants a role may use". Readers: three console pages and the toggle at `api/admin/assistants/route.ts:134-166`. **Nothing under `lib/brain` reads it — confirmed by grep.** `resolveIdentity` (`access.ts:83-91`) takes `larkOpenId`, `email`, `channelKey`, `isServiceCaller` — it has no assistant parameter, so it *structurally cannot* consult the table. `api/admin/roles/route.ts:131` auto-grants MIRA to every newly created role.

**PROBLEM.** The assistant-axis twin of `client.money`. The console offers a per-role switch, writes it, audits it, and no request path consults it. Today the table is a constant meaning "everyone, always". The moment a second agent exists, the console will show "Reachable by N roles" while the request path grants everyone.

**RECOMMENDED.** A second SQL function beside the existing one — `employee_can_use_assistant(p_employee_id uuid, p_assistant_key text)` — with the same super-admin exemption shape as `0029:356-360`, so authorisation stays resolved in one place rather than reimplemented in TypeScript. Call it from `resolveIdentity` once `assistantKey` exists, and return the already-declared-and-never-assigned `no_channel_access`. Delete the auto-grant and make role→assistant an explicit choice on the role form.

**MIGRATION APPROACH.** One function, one call site, one UI change. **Sequence strictly after B1** — enforcing a per-assistant grant while the route hardcodes one assistant adds a query per question and changes no outcome.

*Over-engineering risk: low. Keep it a sibling SQL function rather than folding the assistant into `employee_capabilities` — capabilities and reachability are different questions.*

---

### B11. `getLlmProvider` caches for the instance's whole lifetime, so `BRAIN_LLM_PROVIDER` does not honour the 30-second promise its own screen makes

**CURRENT.** `llm/index.ts:18-24` — `let cached: LlmProvider | null = null; ... if (cached) return cached;`. `resetLlmProvider` (`:50-52`) has **zero callers outside its own definition.** The screen above it, `admin/platform/settings/page.tsx:65`, says: "Every change here takes effect within thirty seconds, on every channel, and is recorded in the audit log with your name against it." `BRAIN_REASONER` — the adjacent row in the same category, rendered by the same form — is read per request at `route.ts:142` and genuinely honours that. `BRAIN_LLM_PROVIDER` is read once per serverless instance and is inert for that instance's remaining life.

**PROBLEM.** Two rows, same screen, same printed promise, opposite behaviour — and the one that does not work is the one whose whole purpose is "the model vendor is replaceable". Bounded today only because there is one working adapter; it becomes a live incident the day the Anthropic adapter lands and someone tries to switch back after a bad answer.

**RECOMMENDED.** Key the cache on the resolved name rather than a boolean:

```ts
let cached: { name: string; provider: LlmProvider } | null = null;
const name = (settingOrEnv("BRAIN_LLM_PROVIDER") || "moonshot").toLowerCase();
if (cached?.name === name) return cached.provider;
```

That inherits the settings layer's 30-second TTL for free, on every instance, with no coordination hook.

**MIGRATION APPROACH.** Four lines, one file, no schema change, no behaviour change while one adapter exists.

*Note the obvious fix is wrong: calling `resetLlmProvider()` from the admin write path would appear to work locally and fail in production, because the write happens on one Vercel instance and the cache is per-instance.*

---

### B12. Model identity is global, not `(provider, model)` — the same model cannot be registered twice

**CURRENT.** `api/admin/models/route.ts:169` derives the primary key from the model id alone: `const key = modelId.toLowerCase().replace(/[^a-z0-9]+/g,"-")...`. `models.model_id` has **no unique index**, while `cost.ts:52-56` prices via `.eq("model_id", modelId).maybeSingle()`.

**PROBLEM.** `gpt-4o` on `openai` and `gpt-4o` on `azure-openai` both derive `key = 'gpt-4o'`; the second insert 23505s. This blocks exactly the realistic multi-provider cases: the same model direct vs through a gateway, or **the same model on two accounts with different quotas — which is `0045`'s own stated scenario** ("some models has limit like claude has 4 hours limit... but some are purchased token that has no limit"). Two accounts for one model is precisely the failover chain the system was built for, and it cannot be expressed. And because `model_id` is not unique, two rows sharing one would make PostgREST error, which `cost.ts:58` maps to `costUsd: null` — the answer silently recorded as unpriced.

**RECOMMENDED.** `unique (provider_key, model_id)`. Price lookups take the provider too, which requires `provider_key` on `ai_conversations` — worth doing regardless, since today there is no way to answer "which vendor served this answer" for any historical row.

**MIGRATION APPROACH.** `alter table models add constraint models_provider_model_uniq unique (provider_key, model_id);` — safe today, two rows, no collisions. Add the constraint now; defer the key rename until it actually blocks a registration, and verify `audit_logs.entity_id` references before renaming.

---

### B13. The console states a routing rule that migration 0045 deleted, and the error message sends the administrator to fix the wrong field

**CURRENT.** `0038:66` created `idx_models_one_active_per_tier`. `0045:49` dropped it — with the reason stated in the migration: "The unique index from 0038 allowed only ONE active model per tier, which is exactly what a failover chain needs to stop being true." `0045:54` replaced it with `idx_models_tier_order on models (tier, fallback_order)`.

Three places still assert the deleted rule. `models-table.tsx:203`, verified verbatim: *"Only one active model may hold a tier, enforced by the database. Order is the failover chain"* — self-contradictory in one sentence. `ROADMAP.md:466-468`. And both 23505 handlers, `api/admin/models/route.ts:93-97` and `:119-127`: *"Another active model already serves that tier. Set that one to 'not routed' first."*

**PROBLEM.** Since 0045 that 23505 can only mean a duplicate `(tier, fallback_order)` **position**. An administrator following the on-screen instruction will un-route a model that is serving traffic, to resolve a collision that changing one order number would have fixed without touching production routing. The screen is actively teaching the wrong mental model of the feature it is the console for — and the chain, the single most important model-layer capability that actually works, is invisible on the screen where it is edited.

**RECOMMENDED.** Correct all three. Both 23505 handlers read the constraint name from the error detail and produce the right instruction. While there: the models table shows no provider column (`models-table.tsx:210-211`) — once provider separation is real, that is the first thing an administrator needs on the row.

**MIGRATION APPROACH.** Text edits and two error branches. Under half a day. Verify by rendering the page — which is what would have caught it.

---

### B14. The eval gate scores a tool surface production does not have, is bound to one reasoner, and spends unrecorded money

**CURRENT.** `api/admin/assistants/route.ts:279-287` calls `answerQuestion(supabase, question.question, EVAL_CLIENT_ID, undefined, version.systemPrompt, undefined, "medium")`. The fourth argument is `allowedTools`, so the run is scored against **all nine** `brainTools` including `website_360`, which no live human request can reach (B4). It imports `answerQuestion` directly from `@/lib/brain/reasoner` at `:5` and **never consults `BRAIN_REASONER`**. `result.usage` and `result.trace` are discarded — `computeCost` and `writeTrace` are imported by exactly one file in the repo (`ask/route.ts`), so an eval produces zero conversation rows, zero trace rows and zero recorded cost. `buildEvalQuestions` (`eval-suite.ts:171`) takes no assistant key and hardcodes MIRA's fixture client and vocabulary.

On the other side, `promptVersionId` handling sits inside the `else` branch, so under `BRAIN_REASONER=dify` a caller pinning a version gets a normal Dify answer with **no error and no indication the pin was ignored**.

**PROBLEM.** Three failures of the same gate. (a) It measures an agent that differs from the shipped one in exactly the tool that is missing, so a green run is a weaker claim than it reads as. (b) Under a non-direct reasoner it tests an engine that answers nobody, against a prompt that engine does not use — and `ROADMAP.md:1583` conditions the Dify cutover on `npm run eval:v1` at 9/9 **plus a redaction test**. If `money-redaction.mjs` also exercises the direct path, it will pass on the day the Dify path is wide open. **Check that before any cutover; the whole gate rests on it.** (c) A nine-question run on `medium` at the measured ~$0.046/question is ~$0.41 per run, invisible to `spend_cap_usd` and to `model_usage`.

**RECOMMENDED.** Pass `await allowedToolNames(supabase, assistantKey, serviceIdentity)` instead of `undefined` — **one line, and it is wrong today with one agent.** Record eval executions like any other, with `source = 'eval'` so they are excluded from adoption and quality figures but *included* in cost and quota: an eval is not a real question, but it is a real charge. Record which reasoner produced a run (`assistant_prompt_versions.eval_reasoner`) — an eval result that does not say which engine produced it is not evidence. Make `promptVersionId` under a reasoner that cannot honour it a hard 400, the same discipline the route already applies at `:239-245`. Per-agent question sets (`assistant_eval_questions`) are triggered work — they earn nothing until a second agent has a prompt somebody intends to edit.

**MIGRATION APPROACH.** The tool-surface fix and the execution recording are independent and immediate. The rest falls out of B2's interface almost for free.

*Note: pinning the tier at `"medium"` is correct as designed — comparing version A on one engine against version B on another is meaningless. The defect is the silence, not the pinning.*

---

### B15. Knowledge is global at every layer, and none of it can be scoped without a migration

**CURRENT.** `knowledge_documents` (`0002:67-77`, plus `0022`, `0052`, `0062`) has no `assistant_key`, no capability and no visibility column. `search_knowledge()` (`0062:42-102`) filters on exactly one thing: `d.deleted_at is null`. Both readers use it unchanged — `tools.ts:653-656` and `api/knowledge/retrieval/route.ts:138-141`. `assistant_sources` (`0029:220`) links assistants to `laravel`/`lark`/`freshdesk` and is rendered under "Data sources — What {name} reads" with **one reader, the console page**. No tool consults it. The corpus registry is a code constant: `retrieval/route.ts:55-57`.

**PROBLEM.** Two agents cannot have different knowledge — there is no column to differ on. A second assistant would answer from Verz's maintenance SOPs by construction. Access is all-or-nothing: the `knowledge` capability gates the whole tool and nothing gates a document, even though `doc_type` already distinguishes `'policy'` from `'troubleshooting'`. And the `assistant_sources` screen states the opposite of what is true — the same failure shape as `model_profile`: a value on screen is a claim that something reads it.

**RECOMMENDED.** Do **not** build per-document ACLs. Add one axis, enforced inside the single SQL function both readers already share: `knowledge_documents.audience text not null default 'all'`, and `search_knowledge(search_query, match_count, p_assistant_key)` with the parameter defaulting to null (no filter). Separately, either make `assistant_sources` load-bearing or retitle it "Sync status for the sources this agent draws on" and annotate the column `-- not yet read: <owner>, <date>, <why>`.

**MIGRATION APPROACH.** One column with a default, one `create or replace function`, one line at each of two call sites. Nothing changes on the day it ships. **Do it before the SOP ingest, not after** — retro-classifying documents is manual work that grows with the corpus.

*Over-engineering risk: real in one direction — a three-table `knowledge_collections` + `assistant_knowledge` + `collection_capabilities` design for a corpus of one document is a taxonomy with nothing in it. A single column with a default cannot become decorative, because the filter sits in the function every reader already calls.*

---

### B16. Person identity is one unique column per identifier kind

**CURRENT.** `0029:257-263` adds a single external identifier: `add column if not exists lark_open_id text unique`. Web identity is the separate `employee_emails` table (`0031`), matched via `employee_by_email` at `access.ts:147`. `resolveIdentity` takes `larkOpenId` and `email` as two named options and tries them in that fixed order (`:132-156`).

**PROBLEM.** Narrower than "a third channel has nowhere to store an id" — **correcting the framing**: the email branch is channel-agnostic, so any channel that can surface a work email (Slack, Teams, Google Chat) resolves today with zero schema change. The two real cases are (a) a channel whose only identifier is not an email — a WhatsApp number, a Telegram id — and (b) **a second Lark app**: `0029:270` notes that open_ids are per-app, "an id issued to a different Lark app matches nobody here", and `lark_open_id` is a single unique column. A second Lark bot is an explicitly listed deferred trigger.

The precedent is in the repo and it already cost something: `employees.lark_user_id` (`0001:32`) is a dead per-channel identifier with two references, both comments — and `ask/route.ts:115` records "The previous lookup here matched on `lark_user_id`, a different and never-populated column, which is why every Lark question was logged anonymous." The column-per-identifier pattern has already produced one silent attribution failure here.

**RECOMMENDED.** `employee_identities(employee_id, channel_kind, external_id, source, created_at)` with `unique (channel_kind, external_id)` — the same normalisation `0031` applied to email. `employees.lark_open_id` survives as a mirrored convenience column, exactly as `employees.email` survived `0031`.

**MIGRATION APPROACH — and the timing matters more than the shape.** **Do not do this now.** Shipped standalone today it produces a table with exactly one populated `channel_kind`, a trigger keeping two representations of one single-valued fact in sync, a rewritten resolver, and six readers still reading the old column — a table that *can* express multi-channel identity while nothing reads it. That is the identical shape to `model_profile`. Deferring costs nothing, because no identifier is being lost: the later migration is a one-line backfill from one column. Schedule it beside its siblings (`assistant_chats.added_by_open_id` → `added_by_external_id`, `lark_events.sender_id` → `channel_events.sender_external_id`), triggered by "a second channel kind or a second Lark app is chosen with a business reason".

**One thing worth doing now, at near-zero cost:** `ask/route.ts:49` names the field neutrally (`employeeExternalId`) and documents it as "Lark open_id", then hard-maps it at `:95` to `larkOpenId`. Note that in the docs, so nobody reads the neutral name as evidence the work is done — the exact mistake pattern this codebase keeps repeating.

---

### B17. `message_templates.channel` is selected and then ignored

**CURRENT.** `lib/templates.ts:45-53` selects `channel` and returns it in `RenderedMessage`. Both call sites send via Lark unconditionally — `api/admin/export/route.ts:257-266` and `api/admin/templates/route.ts:124`, both using `sendMessage` from `@/lib/integrations/lark`. `message.channel` appears in **no conditional anywhere in the repo**.

**PROBLEM.** An administrator who sets `export_alert` to `channel='email'` in `/admin/platform/templates` gets it delivered to a Lark open_id, silently, with no error.

**RECOMMENDED.** Either a `deliver(rendered, target)` helper that switches on `rendered.channel` and **throws** on a channel with no transport, or drop `email` from the CHECK and document that Lark is the only outbound transport. The dispatch option is preferable because it is the shape a third channel needs anyway and it costs a switch statement.

**MIGRATION APPROACH.** Ten lines either way; no migration for the dispatch option.

*Over-engineering risk: do not build an `OutboundChannel` provider registry. That would create a second, competing channel abstraction alongside the inbound one — worse than honest single-transport code.*

---

### B18. The DM policy is enforced from one source and displayed from another

**CURRENT.** Enforcement, `webhook:433-437`: `settingOrEnv("MIRA_DM_ALLOWED_OPEN_IDS")` — settings table first, environment second. Display, `apps/web/app/admin/assistants/[key]/page.tsx:158`, verified verbatim: `const dmAllowed = (process.env.MIRA_DM_ALLOWED_OPEN_IDS ?? "")`. The comment three lines above states the exact failure it is trying to prevent — "An env var that was never set would otherwise render as 'restricted' on a screen while the bot answered everyone" — and then reads the wrong source.

**PROBLEM.** If the allowlist is set through the Settings screen (which `0061` exists to make possible) rather than in Vercel, the assistant page renders the red **open** badge and the sentence "Anyone in the tenant can DM MIRA privately" while the webhook is enforcing an allowlist. That is the inverse of the stated concern and the more dangerous direction for a security control shown to an administrator. `config-editor.tsx:578` reinforces it: "Set by `MIRA_DM_ALLOWED_OPEN_IDS` in Vercel, not from this screen" — no longer the whole truth after `0061`. I could not determine which source is populated in the live deployment; both paths are code-reachable.

**RECOMMENDED.** The page reads through the same functions the running app enforces with — `settingOrEnv` for the value and `settingSource` for the provenance — and renders which of database/environment/default it came from, which is already the house discipline on the Settings screen.

**MIGRATION APPROACH.** Two-line fix today (import, and call `refreshSettings()` first as the webhook does at `:140`). The longer-term move of this value into `channels.config.dm_policy` rides along with B3 and is not worth doing on its own.

---

## Part 3 — The decorative-schema register

Everything below is declared in schema or types, rendered or typed somewhere, and read by no code that affects a request. Listed so the count is in one place. **Rule going forward: a column ships in the same commit as its reader, or it ships with a dated `-- not yet read: <owner>, <date>, <why>` annotation, and CI asserts that every unannotated column has one.**

| Object | Declared | Only readers | Consequence |
|---|---|---|---|
| `assistants.status` | `0029:140` | console badge; **no writer either** | agent cannot be paused |
| `channels.status` | `0029:157` | console badge | channel cannot be paused |
| `channels.config` | `0029:162`, seeded `:176-179` | **none — not even selected** | 3 seeded keys, 0 readers |
| `channels.kind` | `0029:155` | one display ternary | a third kind would be mislabelled |
| `assistants.model_profile` | `0029:146` | 4 console sites, 1 never rendered | implies per-agent model selection |
| `role_assistants` | `0029:184` | console only | no reachability gate exists |
| `assistant_sources` | `0029:220` | one console page | claims to scope knowledge; does not |
| `employee_adjustments.channel_key` | `0029:283` | resolver handles it correctly | **sole writer hardcodes `null`** (`api/admin/people/route.ts:293`), so no row can ever be channel-scoped |
| `models.provider_key` | `0038:44` | loaded at `registry.ts:145`, read by nothing | **armed** — can POST a foreign model id to Moonshot |
| `model_providers.base_url` / `.api_key_env` / `.status` | `0038` | console display/toggle | live values come from `process.env` |
| `models.context_tokens` | `0038:56` | typed at `models-table.tsx:31`, never rendered, not settable via `add_model` | unsettable and unread |
| `ai_conversations.confidence` | `0003:15` | none since 2024 | oldest instance |
| `message_templates.channel` | `0063:40` | selected, returned, never branched on | silent misrouting |
| `access.ts:44` reason `no_channel_access` | type declaration | never assigned | declared refusal with no producer |
| `assistant_tools.permission_key` granularity | `0029:61-82` | `access.ts:228` dereferences straight to `capability_key` | 11 permissions collapse to 7 capabilities; the console displays a grain that is not enforced |

---

## Part 4 — Investigated and dismissed

Checked, and either false or not worth acting on. Recorded so they are not re-raised.

1. **"A `null` channel_key applies every adjustment regardless of channel — a silently wider grant." FALSE.** `0029:370` and `:377` both filter `and (a.channel_key is null or a.channel_key = p_channel_key)`. Under SQL three-valued logic a NULL parameter applies a strict *subset*. And it is unreachable anyway: every adjustment in the system has `channel_key IS NULL` because the sole writer hardcodes it, so `p_channel_key` currently changes nothing at all for any value. The finding worth having here is that the *column has no writer* (Part 3), not that the resolver is wrong.

2. **"`provider.modelFor()` causes live mispricing" (prior audit A4). FALSE.** `reasoner.ts:131` does seed `lastModel` from the constant, but `:139-141` overwrites it on the first round and `MAX_TOOL_ROUNDS = 6` guarantees the loop body runs. A thrown call exits via `ReasonerError` and writes no conversation row at all. The scenario cannot occur. *The recommendation to remove `modelFor` from the interface survives on a different ground* — it forces every future adapter to ship a compile-time tier→model map, which is what `0038` was written to replace. Note also that the prior audit's A4 contradicts its own settings catalogue, which says "keep one provider-agnostic floor". Both cannot hold: `TIER_MODELS` contains Moonshot ids and is meaningless to another vendor. Resolution: keep a per-adapter floor, move it out of the adapter into the resolution module, and seed `lastModel` as null so an exhausted loop reports no model rather than a wrong one.

3. **"The Lark webhook is a second agent implementation." OVERSTATED.** The agent half is already shared — `ask/route.ts:86` is genuinely "THE single gate", and the webhook calls it at `:645`. What remains is policy enforcement plus one genuinely misplaced function (`syncOneUser`). The corrected finding is B7.

4. **"A second channel must reimplement ratings, approval and sync." FALSIFIED by the channel that already exists.** `chat.tsx:72` posts to the same route and re-implements none of it; ratings work there via an explicit `conversationId` and a shared `recordFeedback`. The Lark bare-token + 30-minute inference is compensation for a channel with no button to carry an id, and roadmap task #80 would retire it. So `detectFeedback` and `findRateableConversation` are more channel-specific than they look.

5. **"A third channel's users would all be refused as `unknown_person`." HYPOTHETICAL, not a live defect.** No third channel exists, `channels.kind` is CHECK-constrained, and refusing an unresolvable identity under whitelist is correct fail-closed behaviour. It is a developer trap, and it is narrower than stated — see the correction in B16.

6. **"`employee_emails` is the web channel's identity table." WRONG.** The email branch of `resolveIdentity` is channel-agnostic; nothing binds it to web. Any channel that can surface a work email resolves today with no schema change.

7. **The prior audit's §8 dismissal of "a second assistant introduces itself as MIRA" is CONDITIONAL and should not be relied on.** It is true today only because the fallback sits behind a gate no second assistant can reach — and it stops being true the instant addressability lands. The two must ship in the same change (B1).

8. **Prior audit A2's acceptance test — "ask the web UI for something table-shaped and confirm you get a table" — WOULD FAIL TODAY** regardless of the prompt, because `chat.tsx:273-292` renders only bold, bullets and blank lines. Do not use it as the test (B6).

9. **Prior audit's "take the refusal name from the row already fetched at `limits.ts:46`" — NOT POSSIBLE AS WRITTEN.** That select is `rate_limit_per_hour, spend_cap_usd, spend_cap_action`; `name` has to be added (B1).

10. **"Move `syncOneUser` to `lib/directory/sync-one.ts`" — WOULD NOT RUN.** `.github/workflows/sync-users.yml:67` runs plain Node with no transpile. It must be `.mjs`, following the `lib/fill-template.mjs` precedent (B7).

11. **"Move refusal copy into `message_templates`" — FORBIDDEN by `0063`'s own security reasoning**, which is correct and should be preserved. Use a shared code module instead (B7).

12. **A `ChannelAdapter` interface, a channel plugin registry, a `channel_adapters` table, or widening `channels.kind` on its own — DEFER.** The prior audit's argument (header token vs HMAC, no handshake vs GET challenge, entity offsets vs id equality) is right. Widening the CHECK alone is the cheapest-looking item on any list and would create a false "multi-channel is done" signal — which is precisely how 9.4.2 got marked green.

13. **`ESCALATION`, the backoff curve, `MAX_ATTEMPTS`, the registry TTL — LEAVE AS CONSTANTS.** No consumer is asking for them and their current values are reasoned about in comments; making them data loses the reasoning and gains nothing. *One caveat:* the up-before-down justification at `registry.ts:92-99` is provider-blind. Once tiers can span vendors it becomes a data-residency decision, and `ROADMAP.md:494-497` already records an open PDPA question about routing Singapore client PII to a Chinese provider. Add a cross-provider veto only while that question is open; if it closes by ruling MiniMax out, delete the veto from the plan.

14. **Automatic model promotion from benchmark results — LEAVE MANUAL.** With 9 scenarios and a 21.9s–39.5s spread on identical input, the sample is far too small. Surface the evidence next to the control, which is already done, and leave the decision with a person.

---

# C. Recommended architecture

```mermaid
flowchart TB

  subgraph L1["1. CHANNEL - transport and presentation ONLY"]
    direction LR
    CL["Lark adapter<br/>verify token, mention gate, thread rule,<br/>3s ack, event dedupe, message format"]
    CW["Web adapter<br/>identity from the SESSION, not the body"]
    CF["Future adapter<br/>raw body FIRST, verify, then parse"]
  end

  CL --> ENV
  CW --> ENV
  CF --> ENV

  ENV["AgentRequest envelope<br/>assistantKey, channelKey, principal,<br/>text, clientIdHint<br/>ONLY fields a live channel populates"]

  ENV --> GATE["/api/brain/ask - the one gate<br/>resolve channels row by key -> assistant_key<br/>REFUSE if channel.status or assistant.status is not active<br/>with DISTINCT reasons"]

  GATE --> ACC["ACCESS<br/>resolveIdentity by principal<br/>employee_capabilities SQL function<br/>employee_can_use_assistant - role_assistants<br/>checkLimits - rate + spend"]

  ACC --> L2

  subgraph L2["2. AGENT - owns identity, reach and rules"]
    direction TB
    A1["assistants row<br/>system_prompt, introduction, status,<br/>model_routing, reasoner_key, policy_key"]
    A2["assistant_tools - which tools<br/>role_assistants - who may reach it<br/>escalation_routes - who it hands over to<br/>assistant_chats - where it may work<br/>assistant_knowledge - what it may read"]
    A3["+ channels.config.formatting<br/>appended per channel, like escalation routes"]
    A1 --> A2 --> A3
  end

  L2 --> SPEC["AgentSpec<br/>assistantKey, systemPrompt, tools,<br/>capabilities, tier hint, knowledge scope"]

  SPEC --> L3

  subgraph L3["3. REASONER - replaceable execution mechanism"]
    direction LR
    R1["DirectReasoner<br/>tool loop, MAX_TOOL_ROUNDS<br/>classifier / tier decision<br/>capabilities: all true"]
    R2["DifyReasoner<br/>MUST carry the spec across<br/>or REFUSE loudly<br/>declares what it cannot honour"]
    R3["Future reasoner<br/>new FILE, not a new else-if"]
  end

  R1 --> L4
  R2 -->|"declares ownsModelPolicy = true"| DIFYBOX
  R3 --> L4

  subgraph L4["4. MODEL RESOLUTION - policy applied, above the adapter"]
    direction TB
    M1["resolveModel( policy, tier, requiredCapabilities )"]
    M2["model_policy: fixed | primary+fallback |<br/>cost-optimised | capability-gated<br/>bound to the AGENT, defaults to platform"]
    M3["chain: models.tier + fallback_order<br/>quota exhaustion, 429 cooldown,<br/>cross-tier escalation, provider veto"]
    M1 --> M2 --> M3
  end

  L4 --> L5

  subgraph L5["5. MODEL and PROVIDER"]
    direction LR
    P1["models row<br/>(provider_key, model_id) UNIQUE<br/>prices, quota, supports_tools, reasoning_style"]
    P2["model_providers row<br/>base_url, api_key_env, status<br/>ACTUALLY READ"]
    P3["adapter chosen BY THE ROW<br/>getProvider(providerKey)<br/>Moonshot | Anthropic | OpenAI"]
    P1 --> P2 --> P3
  end

  DIFYBOX["DIFY sits HERE - as ONE Reasoner implementation<br/>it owns its own model choice, and says so<br/>the console prints 'this reasoner selects its own model'<br/>knowledge still served FROM Supabase via<br/>/api/knowledge/retrieval - never migrated into Dify"]

  L5 --> EXEC
  DIFYBOX --> EXEC

  EXEC[("6. EXECUTION RECORD - the spine<br/>ai_conversations: assistant_key, channel_key, tier,<br/>reasoner_key, provider_key, model, usage, cost, source<br/>tool_calls: + assistant_key, employee_id<br/>access_refusals: every refusal, every channel<br/>model_calls: one row per provider call, incl. classifier")]

  classDef layer stroke-width:2px
  class L1,L2,L3,L4,L5 layer
```

**What this changes, in one sentence per layer.**

- **Channel** stops declaring the agent and stops holding policy. It builds an envelope and hands it over. Lark-specific code stays Lark-specific.
- **Agent** becomes addressable and becomes the owner of its own name, reach, tools, knowledge scope and *choice of reasoner*. The formatting block moves out of its prompt and into the channel.
- **Reasoner** becomes a type with declared capabilities, not a branch. Adding one is a file, not a route edit plus a migration to a settings enum. Dify becomes one implementation among several rather than the thing that replaces everything.
- **Model Resolution** moves *above* the adapter. Today it lives inside `moonshot.ts`, which is why swapping the reasoner loses model selection, quota, cooldown and cost all at once.
- **Model/Provider** — the row chooses the adapter. `provider_key` stops being decoration.
- **Execution record** can finally answer which agent, which door, which engine, which tier, which vendor, and at what cost.

**Where Dify sits, explicitly.** Behind the Reasoner interface, as one implementation, with `ownsModelPolicy: true` and a `capabilities` block that declares what it cannot honour. The knowledge corpus stays in Supabase and Dify pulls from it through `/api/knowledge/retrieval` — that endpoint is the single best anti-lock-in decision in the codebase and should be preserved exactly as it is. Dify never becomes the foundation because nothing above it depends on it: swap it out and you change one row in `assistants.reasoner_key`.

---

# D. Domain model

```mermaid
erDiagram
  ASSISTANT     ||--|{ CHANNEL            : "has 1..n"
  ASSISTANT     ||--o{ ASSISTANT_TOOL     : "registers 0..n"
  ASSISTANT     ||--o{ PROMPT_VERSION     : "versions 0..n"
  ASSISTANT     ||--o{ ESCALATION_ROUTE   : "escalates via 0..n"
  ASSISTANT     ||--o{ ASSISTANT_CHAT     : "approved in 0..n"
  ASSISTANT     }o--o{ ROLE               : "reachable by, via ROLE_ASSISTANT"
  ASSISTANT     }o--|| REASONER           : "executes on exactly 1"
  ASSISTANT     }o--|| MODEL_POLICY       : "resolves models by exactly 1"
  ASSISTANT     }o--o{ KNOWLEDGE_SCOPE    : "may read 0..n"

  MODEL_POLICY  ||--|{ POLICY_ENTRY       : "orders 1..n"
  POLICY_ENTRY  }o--|| MODEL              : "names exactly 1"
  MODEL         }o--|| PROVIDER           : "served by exactly 1"
  MODEL         ||--o| MODEL_CAPABILITY   : "declares 0..1"

  ASSISTANT_TOOL }o--|| TOOL              : "registers exactly 1"
  TOOL          }o--|| PERMISSION         : "gated by exactly 1"
  PERMISSION    }o--|| CAPABILITY         : "rolls up to exactly 1"

  EMPLOYEE      ||--o{ EMPLOYEE_IDENTITY  : "has 1..n"
  EMPLOYEE      }o--|| ROLE               : "holds exactly 1"
  EMPLOYEE_IDENTITY }o--|| CHANNEL_KIND   : "scoped to exactly 1"

  EXECUTION     }o--|| ASSISTANT          : "answered by exactly 1"
  EXECUTION     }o--|| CHANNEL            : "arrived through exactly 1"
  EXECUTION     }o--|| REASONER           : "executed by exactly 1"
  EXECUTION     }o--o| EMPLOYEE           : "asked by 0..1"
  EXECUTION     ||--o{ MODEL_CALL         : "made 0..n"
  EXECUTION     ||--o{ TOOL_CALL          : "made 0..n"
  MODEL_CALL    }o--|| MODEL              : "served by exactly 1"
  REFUSAL       }o--|| CHANNEL            : "refused at exactly 1"
  REFUSAL       }o--|| ASSISTANT          : "refused for exactly 1"
```

### Entity register

| Entity | Exists today? | Where it lives | Cardinality | What must change |
|---|---|---|---|---|
| **Agent** (`assistants`) | ✅ **Exists, correct** | `0029:136-150` (+`0044`,`0047`,`0050`) | 1 agent → 1..n channels; 1 agent → 0..n tools, prompts, routes, chats | Must become **addressable from the request path**. Gains `reasoner_key` and `policy_key`. `model_profile` deleted. `status` gains a reader and a writer. |
| **Channel** (`channels`) | ✅ **Exists, decorative** | `0029:152-179`; 3 console readers only | 1 channel → exactly 1 agent (child, correct) | Must be **resolved on every request**. `status` enforced, `config` read (dm_policy, reply_in_thread, acknowledge_receipt, formatting). Needs an `api` row per assistant, or `'api'` removed from the CHECK. |
| **Reasoner** | ❌ **New — does not exist** | An `if/else` at `route.ts:174`/`:219`; legal values hardcoded in a settings enum at `0061:78` | 1 agent → exactly 1 reasoner; 1 reasoner → 0..n agents | Create the **interface first** (`key`, `capabilities`, `run(spec, …)`). Registry, not a branch. Table optional and second. |
| **Model** (`models`) | ✅ **Exists, wired** | `0038:44-58`, `0045`, `0048` — read on the request path at `registry.ts:112-152` | 1 model → exactly 1 provider | Identity becomes `(provider_key, model_id)`. Gains `supports_tools`, `reasoning_style`, `cooldown_seconds`. `context_tokens` gains a reader or an annotation. |
| **Provider** (`model_providers`) | ⚠️ **Exists, decorative** | `0038:30-40`; only readers are a console badge and a toggle | 1 provider → 0..n models | `base_url`, `api_key_env` and `status` must be **read by adapter selection**. The rule that credentials are the *name* of an env var, never a value, must survive — it is correct and load-bearing. |
| **Model Policy** | ⚠️ **Partly exists, unbound** | The chain (`models.tier` + `fallback_order` + quota + `ESCALATION`) is real and works; it is **global, not per-agent** — `0045:54`'s unique index makes it globally unique | 1 agent → exactly 1 policy; 1 policy → 1..n ordered entries | Bind it to the agent. Do **not** add a `policy_type` enum + `settings jsonb`. Start as `assistant_models(assistant_key, tier, model_id, fallback_order)` falling back to the global chain. |
| **Tool** (`brainTools`) | ✅ **Exists in code, correct there** | `tools.ts:20-195` — 9 declared | Catalogue is platform-level | Stays code. Definition is not the gap. |
| **Tool registration** (`assistant_tools`) | ⚠️ **Exists, incomplete** | `0029:242`, `0039:27`, `0058:21` — 8 rows for 9 tools | 1 agent → 0..n registered tools | Register `website_360`. Add an `add_tool` console action. CI reconciles code against rows. |
| **Permission / Capability** | ⚠️ **Exists, granularity decorative** | `0029:61-82` — 11 permissions, 7 capabilities; `access.ts:228` dereferences to the capability | 1 tool → 1 permission → 1 capability | Either demote `permissions` to a label and rename the column to `capability_key`, or make `employee_capabilities()` return permissions. The first, unless a tool needs the finer grain — I found none. |
| **Knowledge** (`knowledge_documents`) | ⚠️ **Exists, unscoped** | `0002:67-77`, `0022`, `0052`, `0062`; `search_knowledge()` filters only `deleted_at` | Today: 1 corpus → all agents | Add `audience` + an optional `p_assistant_key` filter in the one shared SQL function. Before the SOP ingest. |
| **Knowledge → Agent binding** | ❌ **New — does not exist** | `assistant_sources` covers *connections*, not knowledge, and has no reader | 1 agent → 0..n scopes | New. Small. One column plus one function parameter, not three tables. |
| **Execution** (`ai_conversations`) | ⚠️ **Exists, cannot identify itself** | `0003_ai_ops_audit.sql` | 1 execution → 1 agent, 1 channel, 1 reasoner, 0..1 employee, 0..n tool calls, 0..n model calls | Gains `assistant_key`, `channel_key` (FK), `tier`, `reasoner_key`, `provider_key`, `source`. Drops `confidence`. |
| **Tool call** (`tool_calls`) | ✅ **Exists, well designed** | `0049` — deliberately **no FK** to conversations, and that is correct | 0..n per execution | Gains `assistant_key` and `employee_id`. Preserve the no-FK decision through any restructure. |
| **Model call** | ❌ **New — does not exist** | Usage is accumulated across rounds and priced against the last round's model (`reasoner.ts:141-156`, `:202`); the classifier's call is discarded entirely | 0..n per execution | One row per provider call: model, provider, tokens, cost, duration, purpose (`answer` / `classify`), fallback-from. This is what makes failover and classifier cost provable. |
| **Refusal** (`access_refusals`) | ❌ **New** — Lark-only today, in `lark_events` | `0021:26-38`, Lark-shaped PK | 1 refusal → 1 agent, 1 channel | New channel-neutral table; `/admin/activity/refusals` reads it. `lark_events` keeps dedupe and the question log only. |
| **Person** (`employees`) | ✅ **Exists** | `0001`, `0029:257-263`, `0031` | 1 person → 1 role, 1..n identities | Unchanged for now. |
| **Person identity** (`employee_identities`) | ❌ **New — deferred** | Today: `employees.lark_open_id` (one unique column) + `employee_emails` | 1 person → 1..n identities, unique on `(channel_kind, external_id)` | Build only when a second channel kind **or a second Lark app** has a date. Backfill is one line; deferring loses nothing. |
| **Role / role→agent** (`roles`, `role_assistants`) | ⚠️ **Exists, unenforced** | `0029:184-191`; **no reader under `lib/`** | m:n | Needs `employee_can_use_assistant()` and one call site. Delete the auto-grant at `api/admin/roles/route.ts:131`. |
| **Group approval** (`assistant_chats`) | ✅ **Exists, enforced** | `0034` — keyed `(assistant_key, chat_id)`, default `blocked` | 1 agent → 0..n chats | Correct axis, correctly enforced. Gains `channel_key` and `added_by_external_id` **only inside the second-channel change**. Fix the counter ordering now (B7). |
| **Prompt version** (`assistant_prompt_versions`) | ✅ **Exists, correct** | `0036:30`, `0050` — id-not-text, refuses another assistant's version | 1 agent → 0..n versions, 0..1 live | Gains `eval_reasoner`. The **id-not-text property must survive every refactor** — accepting text would make the endpoint execute a caller-supplied system prompt. |
| **Escalation route** (`escalation_routes`) | ✅ **Exists, correct** | `0054`, appended at request time (`ask/route.ts:253-254`) | 1 agent → 0..n routes | None. **This is the template** the formatting fix should copy. |

### Cardinality decisions worth stating explicitly

- **Agent → Channel is 1..n, and the channel is the child.** `0029`'s reasoning ("the alternative lets them drift") is right. Do not re-open it. The defect is that no request traverses it.
- **Agent → Reasoner is exactly 1** (nullable in the column, meaning "platform default"). Not m:n — an agent that could run on two engines at once would produce answers you could not compare.
- **Agent → Model Policy is exactly 1; Policy → Model is 1..n ordered.** The ordering *is* the policy. This is why a plain `Agent → Model` column is insufficient and why a `policy_type` enum is unnecessary: the chain already expresses fixed (one entry), primary+fallback (n entries), and cost-optimised (tier selection above it).
- **Model → Provider is exactly 1, and identity is the pair.** A model on two providers is two rows, which is the whole point.
- **Execution → Model Call is 0..n.** One conversation is currently priced as if it were one model call. It is up to six, plus a classifier call that is not counted at all.
- **A second agent on the same Lark channel is not supported and should be ruled out deliberately.** Two agents sharing one bot would leave a group with no way to address one rather than the other except by parsing the message — which is the ambiguity @-mentions exist to remove. Two agents in Lark means two Lark bots, which means per-channel credentials, which is Phase D work.

---

# Architecture Review — Deliverables E–I

*Repo: `C:\Claude\AI Transformation\verz-company-brain`. All line numbers verified against working tree, 2026-08-18. Two corrections to the input findings are marked ⚠ where the code disagrees with what was recorded.*

---

## E. CONFIGURATION OWNERSHIP MATRIX

**The plain point:** of 78 configuration items below, **19 are correctly owned and wired**. The rest split into four failure shapes, and the shapes are not evenly distributed across the layers. The Agent layer is mostly *decorative* (columns exist, console renders them, nothing reads them). The Model layer is mostly *correct* — it is the best-built layer in the system. The Reasoner layer is mostly *missing* — there is no layer, only an `if/else`. The Channel layer is mostly *hardcoded* — the rows exist and the code ignores them.

Legend: ● = single owner. Status: **correct** (declared, wired, read on a live path) · **decorative** (exists, rendered or seeded, zero readers) · **hardcoded** (real behaviour, but the value is a code constant or literal where it should be owned data) · **duplicated** (two or more sources of truth for one fact) · **missing** (no mechanism at all).

### E.1 Identity and instructions

| Configuration | Agent | Reasoner | Model | Channel | Dify | Platform | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| System prompt (identity, domain rules) | ● | | | | | | correct | `assistant-config.ts:44-52`, read `ask/route.ts:227`. Live value NULL → the git floor `reasoner.ts:28` is what production runs |
| Built-in prompt floor (NULL → constant) | ● | | | | | | correct | `assistant-config.ts:8-42`. Floor-in-git is right; do not move it into the DB |
| FORMATTING block ("read in a Lark chat", no tables) | | | | ● | | | hardcoded | `reasoner.ts:41-46`, inside the *shared* prompt. `getAssistantConfig` takes an assistant and no channel |
| Introduction / "who are you" text | ● | | | | | | correct | `assistants.introduction`, read `ask/route.ts:172`. Live row holds a real override |
| Identity-question patterns | ● | | | | | | hardcoded | `introduction.ts:97-108` matches the literal `mira`; gates `ask/route.ts:169` |
| Prompt versions + live pointer | ● | | | | | | correct | `assistant_prompt_versions` (0036:30), `live_prompt_version_id` (0050:53-62), id-not-text at `assistant-config.ts:85-98` |
| Escalation routes | ● | | | | | | correct | 0054; `escalation.ts:21-31` appended at `ask/route.ts:253-254`. The template every per-agent prompt fragment should copy |
| Agent name in refusal copy (spend cap) | ● | | | | | | hardcoded | `limits.ts:102` literal "MIRA"; ⚠ the row fetched at `limits.ts:47-48` selects only `rate_limit_per_hour, spend_cap_usd, spend_cap_action` — `name` is **not** already in hand |
| Agent name in web UI | ● | | | | | | hardcoded | `chat.tsx:21` `role: "you" \| "mira"`; `layout.tsx:33`; `new-assistant.tsx:53` `copyToolsFrom: "mira"` |
| `assistants.status` (pause / retire) | ● | | | | | | decorative | 0029:140. Read only for a Badge (`[key]/page.tsx:171-174`). **No writer either** — `set_limit` allowlist is `["rate_limit_per_hour","spend_cap_usd","spend_cap_action"]` (`models/route.ts:284`) |

### E.2 Model selection, fallback, routing

| Configuration | Agent | Reasoner | Model | Channel | Dify | Platform | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| Which model serves a tier (the chain) | | | ● | | | | correct | `models.tier` + `fallback_order` → `registry.ts:112-118` → `:186` → `moonshot.ts:152`. Genuinely data-driven |
| Within-tier failover | | | ● | | | | correct | `registry.ts:186`; `fallback_order` NULL = never auto-selected, enforced in the query not the docs |
| Quota + exhaustion threshold | | | ● | | | | correct | 0045:26-34, `registry.ts:128-141`. Usage derived from `ai_conversations`, not a counter |
| Model prices (in/out/cached) | | | ● | | | | correct | 0038:57-58, 0048:22; `cost.ts:52-56`, stamped at call time |
| 429 cooldown + re-pick | | | ● | | | | correct | `moonshot.ts:233-234` cools then re-picks rather than hammering |
| Cross-tier escalation order | | | ● | | | | hardcoded | `registry.ts:101-107`. Correct *layer*, constant *form*. Becomes a data-residency decision once tiers span providers (`ROADMAP.md:494-497`) |
| `TIER_MODELS` floor | | | ● | | | | correct | `moonshot.ts:50-58` via `modelFor()`. ⚠ **Correcting the prior audit both ways:** a floor is per-adapter by construction (Kimi ids mean nothing to Anthropic), so `modelFor` on `LlmProvider` (`types.ts:91-92`) is the right home and should **not** be deleted. The real defect is narrower — see E.7 |
| Routing on/off | ● | | | | | | correct | `assistants.model_routing` (0047:25), read `ask/route.ts:258-263`. The one per-agent column that is genuinely wired |
| Console control for `model_routing` | ● | | | | | | missing | No page renders it, no route writes it; `set_limit` excludes it. Live TRUE for 126 people, changeable only by SQL |
| Which tier answers this question | | ● | | | | | hardcoded | `routeQuestion` called by the *HTTP handler* (`ask/route.ts:263`) and handed down as positional arg 7 (`:290`) |
| Classifier prompt + label→tier map | | ● | | | | | hardcoded | `router.ts:27-37`, `:39-61`. Same blast radius as `system_prompt`, none of the governance |
| Per-agent model binding | ● | | | | | | decorative | `assistants.model_profile` (0029:146). NULL globally; rendered as `model profile default` at `[key]/page.tsx:393`; also selected at `models/page.tsx:42` and typed at `models-table.tsx:61` **and never rendered there** |
| `models.provider_key` on the request path | | | ● | | | | decorative | Loaded at `registry.ts:145`, read by nothing. `moonshot.ts:152`/`:234` take only `.modelId`. An `anthropic`-keyed row is POSTed to `api.moonshot.ai` |
| `BRAIN_LLM_PROVIDER` (which vendor) | | | ● | | | | duplicated | `llm/index.ts:24` global vs `models.provider_key` per row; the global silently wins |
| `BRAIN_LLM_PROVIDER` liveness | | | | | | ● | decorative | `llm/index.ts:18-24` caches on a boolean with no TTL; `resetLlmProvider` (`:50-52`) has zero callers. Settings screen promises 30 seconds (`settings/page.tsx:65`) — true for its neighbour `BRAIN_REASONER`, false for this row |
| `model_providers.base_url` / `api_key_env` / `status` | | | ● | | | | decorative | Read only for a badge (`models/page.tsx:63`) and a toggle. Live values are `process.env.MOONSHOT_BASE_URL` / `MOONSHOT_API_KEY` (`moonshot.ts:125-126`) |
| Model identity (which row is which model) | | | ● | | | | missing | `key` derived from `model_id` alone (`models/route.ts:169`); no `unique(provider_key, model_id)`. Same model on two providers/accounts collides with 23505 |
| Model capabilities (tools, reasoning style, vision) | | | ● | | | | missing | No columns. Two are already load-bearing as assumptions: tool calling (`reasoner.ts:119` builds tools unconditionally) and reasoning-channel behaviour (`router.ts:122-136`) |
| `models.context_tokens` | | | ● | | | | decorative | 0038:56. Typed at `models-table.tsx:31`, absent from the headers at `:210-211`, not accepted by `add_model` (`models/route.ts:171-182`). Unsettable and unread |
| Answer output cap (4096) | | | ● | | | | hardcoded | `moonshot.ts:172` `?? 4096`; `reasoner.ts:140` never passes `maxTokens`. The one lever for the "answer was cut off" failure (`reasoner.ts:193-200`) is in a file the reasoner does not touch |

### E.3 Reasoner and execution

| Configuration | Agent | Reasoner | Model | Channel | Dify | Platform | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| Which reasoner executes | ● | | | | | | missing | `BRAIN_REASONER` is one **deployment-global** settings row (0061:78) read at `ask/route.ts:142`. No `assistants.reasoner_key`; per-agent choice is unrepresentable |
| Reasoner implementation contract | | ● | | | | | missing | No interface anywhere. Direct = 7-positional function (`reasoner.ts:74-116`); Dify = 45 inline lines (`ask/route.ts:174-218`). No shared type, no registry |
| Legal set of reasoner keys | | | | | | ● | duplicated | `array['direct','dify']` hardcoded in a migration (0061:78) and validated at `settings/route.ts:70-78`; a third reasoner needs a migration |
| `MAX_TOOL_ROUNDS` | | ● | | | | | hardcoded | `reasoner.ts:57`. Genuinely reasoner-layer — Dify has no equivalent we control |
| Classifier tier + `maxTokens: 512` | | ● | | | | | hardcoded | `router.ts:121`, `:136`. The 512 encodes one *model's* reasoning behaviour into a shared classifier |
| Provider retry budget (`MAX_ATTEMPTS=3`, backoff) | | | ● | | | | hardcoded | `moonshot.ts:191`, `:21-22`. Fine as a constant with one adapter; becomes per-adapter duplication with two |
| Retry cooldown duration | | | ● | | | | hardcoded | `registry.ts:77` `ms = 30_000`; `moonshot.ts:233` calls `coolDown(model)` with no argument, so the default is the only value |
| Registry snapshot TTL | | | | | | ● | hardcoded | `registry.ts:51`. The number behind the console's "within a minute" claim (`models/page.tsx:113`), shown nowhere |
| Wall-clock timeout on any outbound call | | | | | | ● | missing | Zero `AbortSignal`/`AbortController` in `apps/web/lib` or `apps/web/app`. Up to 18 unbounded provider fetches per question (6 rounds × 3 attempts). Only ceiling is `maxDuration = 120` (`ask/route.ts:25`), a platform kill that writes no row |
| Route wall-clock ceiling | | | | | | ● | correct | `ask/route.ts:25`, `webhook:23-26` |
| Reasoner re-entrancy / loop guard | | | | | | ● | missing | `docs/DIFY_SETUP.md` §2 instructs creating an `ask_brain` tool pointed at `/api/brain/ask`; reasoner is resolved per request from a global with no depth counter → us → Dify → us |

### E.4 Tools and knowledge

| Configuration | Agent | Reasoner | Model | Channel | Dify | Platform | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| Tool catalogue (which tools exist) | | | | | | ● | correct | `brainTools` (`tools.ts:20-195`) is code and should stay code |
| Tool registration per agent | ● | | | | | | missing | 9 in code, 8 in `assistant_tools`. `website_360` (`tools.ts:69`, executed `:609-638`) has no row in any migration; `toggle_tool` 404s without one (`assistants/route.ts:391`) and there is no add action |
| Permission granularity per tool | ● | | | | | | decorative | `access.ts:228` selects `permissions(capability_key)` and `:243-244` checks the **capability** — `client.search` and `client.read` are indistinguishable. `[key]/page.tsx:63` displays `permission_key`, implying a grain not enforced |
| Tool surface for service callers | ● | | | | | | hardcoded | `ask/route.ts:224` — machines get `undefined` (all nine), humans get the registered eight, filtered |
| Tool gating enforcement point | | | | | | ● | missing | `allowedToolNames` called only inside the `else` (`ask/route.ts:226`); the Dify branch filters nothing |
| Money redaction | | | | | | ● | missing | Reached only from `tools.ts:605`/`:636` inside `executeBrainTool`. `tools.ts:699` (`price, currency`) and `:747` (`maintenance_value`) return unredacted; `api/brain/client/[id]/route.ts:24-39` has no identity check at all |
| Knowledge corpus registry | | | | | | ● | hardcoded | `KNOWLEDGE_BASES` constant (`knowledge/retrieval/route.ts:55-57`). A second corpus is a deploy |
| Knowledge → agent binding | ● | | | | | | missing | `knowledge_documents` has no assistant/audience/capability column; `search_knowledge` (0062:42-102) filters only `deleted_at is null`. Two agents cannot have different knowledge |
| `assistant_sources` (what the agent reads) | ● | | | | | | decorative | 0029:220, one reader (`[key]/page.tsx:59-62`) rendered as "What {name} reads". No tool consults it |
| Knowledge retrieval authentication | | | | | | ● | hardcoded | `retrieval/route.ts:85-101` is the whole check; request contract (`:62-66`) has no actor field |
| `BRAIN_SERVICE_TOKEN` scope | | | | | | ● | hardcoded | `auth.ts:83`, `middleware.ts:27-32`. With no person named → `ALL_CAPABILITIES` (`access.ts:123`) |

### E.5 Channel

| Configuration | Agent | Reasoner | Model | Channel | Dify | Platform | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| Which channel a request arrived on | | | | ● | | | hardcoded | `ask/route.ts:93` ternary with the assistant key in the prefix. `channel:"api"` → null (379 of 439 live rows). Also hardcoded at `guard.ts:55` and `webhook:739` — three sites restating what `channels` holds |
| `channels.status` (pause one door) | | | | ● | | | decorative | Every read is console: `assistants/page.tsx:38`, `[key]/page.tsx:53`, insert at `assistants/route.ts:93`. Pausing changes the badge and nothing else |
| `channels.config.dm_policy` | | | | ● | | | decorative | Seeded 0029:177-178 on **`mira-lark` only** — ⚠ `mira-web` is seeded `'{}'::jsonb`. Live gate is `settingOrEnv("MIRA_DM_ALLOWED_OPEN_IDS")` (`webhook:434`) |
| `channels.config.reply_in_thread` | | | | ● | | | hardcoded | `webhook:431` `chat_type === "group"`. Seeded value has no reader |
| `channels.config.acknowledge_receipt` | | | | ● | | | hardcoded | `webhook:622` literal `"🔎 MIRA is on it..."` |
| `channels.kind` (which kinds exist) | | | | ● | | | decorative | 0029:155 CHECK. No runtime branch; only a display ternary at `[key]/page.tsx:291-293` that would mislabel a third kind |
| Channel credentials + bot identity | | | | ● | | | hardcoded | `lark.ts:34-40` module-level token cache calling `requireEnv`; `:397` module-level `cachedBotOpenId`; `webhook:174`/`:194` read `process.env` directly. One Lark app per deployment |
| Asker identity verification | | | | ● | | | missing | `ask/route.ts` never reads a session; `chat.tsx:72` sends `employeeEmail` from the browser. `api/brain/feedback/route.ts:35` does it correctly with `getAdminSession()` for a lower-stakes action |
| Channel identity of a person | | | | | | ● | hardcoded | One column per kind: `employees.lark_open_id` (0029:259) + `employee_emails` (0031). Precedent for the cost: `employees.lark_user_id` (0001:32) is a dead twin that silently made every Lark question anonymous (`ask/route.ts:115`) |
| Per-channel capability adjustment | | | | ● | | | decorative | Resolver correct (0029:370, :377); sole writer hardcodes null (`people/route.ts:287`, `:293`). ⚠ **Correcting a high-severity finding:** a NULL `p_channel_key` yields a strict *subset*, not "every adjustment" — `a.channel_key = null` is never true under three-valued logic. And since every row is channel-agnostic, the parameter currently has *no possible effect* either way |
| Outbound delivery transport | | | | ● | | | decorative | `templates.ts:45-53` selects `channel` and returns it; both call sites send via Lark unconditionally (`export/route.ts:264`, `templates/route.ts:124`). `message.channel` appears in no conditional |
| DM policy as displayed | | | | ● | | | duplicated | Enforcement `settingOrEnv` (`webhook:434`); display `process.env.MIRA_DM_ALLOWED_OPEN_IDS` (`[key]/page.tsx:159`). The page's own comment at `:156-158` names the exact failure it then commits, inverted |
| Group approval (where the agent may work) | ● | | | | | | correct | 0034, enforced on both the join path (`webhook:711-790`) and the answer path (`:477-508`), default `blocked`. Assistant key supplied as a literal at `:481`, `:512`, `:718`, `:728`, `:745`, `:786` |
| Group usage counter | | | | ● | | | hardcoded | `webhook:511-515` calls `touch_assistant_chat` **before** the dedupe claim at `:521`, so every Lark redelivery increments — contradicting 0034:61-64, which added the atomic counter to keep the count honest |
| Event de-duplication | | | | ● | | | correct | `lark_events` PK insert-as-lock (0021:15-19, `webhook:521-539`). Correct primitive; wrong table name for a second channel |
| Feedback window (30 min) | | | | | | ● | duplicated | `feedback.ts:17` (not exported) and `webhook:366` — two unlinked copies, and `webhook:364`'s comment says they are meant to be the same |
| Rateable-conversation lookup | | | | | | ● | duplicated | `feedback.ts:81-91` `.eq("channel", channel)` against free text; webhook passes the literal `"lark"` |

### E.6 Access control

| Configuration | Agent | Reasoner | Model | Channel | Dify | Platform | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| Capability resolution | | | | | | ● | correct | `employee_capabilities()` (0029:340-390): role ∪ grants − denies, deny wins, super-admin floor. One definition, four consumers. Never reimplement in TS |
| Fail-closed on resolver error | | | | | | ● | correct | `access.ts:176-188` |
| `role_assistants` (who may reach this agent) | ● | | | | | | decorative | 0029:184. Console reads/writes only; `resolveIdentity` (`access.ts:83-91`) has no assistant parameter so it *structurally cannot* consult it. `roles/route.ts:131` auto-grants `mira` to every new role |
| Refusal reason `no_channel_access` | | | | | | ● | decorative | `access.ts:44` declares it; grep finds no assignment anywhere |
| Machine-caller exemption trigger | | | | | | ● | hardcoded | `access.ts:119-123` — *absence* of an identity hint yields `ALL_CAPABILITIES` |
| Rate limit per hour | ● | | | | | | correct | `limits.ts:56-75` counts **rows**, written on both branches — survives a reasoner swap |
| Daily spend cap | ● | | | | | | correct | `limits.ts:80-94` sums `cost_usd`. Works today because `BRAIN_REASONER` is `direct`; goes permanently inert under `dify` (see E.8) |
| Refusal wording | | | | | | ● | duplicated | Three phrasings of the same two refusals: `ask/route.ts:104-107`, `page.tsx:36-38`, `webhook:446-448`/`:491`. 0063's exclusion of refusals from `message_templates` is a correct security decision — the defect is "in code" having become "in three places" |
| Admin console dual-client pattern | | | | | | ● | correct | `guard.ts:31-66` — SSR client for *who*, service client for *what*. The pattern `/api/brain/ask` should adopt |

### E.7 Observability and the ledger

| Configuration | Agent | Reasoner | Model | Channel | Dify | Platform | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| Which **agent** answered | | | | | | ● | missing | No `assistant_key` on `ai_conversations`; absent across all 70 migrations |
| Which **channel** answered | | | | | | ● | duplicated | `ask/route.ts:327` writes `body.channel ?? "api"` into free text (0003:8), no CHECK, no FK, no runtime validation (cast at `:65`). Five vocabularies: request union, `mira-*` keys, `channels.kind`, `ai_conversations.channel`, `message_templates.channel` |
| Which **reasoner** answered | | | | | | ● | missing | Resolved `:142`, branched `:174`, absent from the insert `:325-339` |
| Which **tier** answered | | | | | | ● | missing | Computed `:278`, `console.log` at `:280`, never persisted. Compounded by `medium`/`strong` both resolving to `kimi-k3` |
| Which **provider** answered | | | ● | | | | missing | Only `model_used` is stored; `model_id` has no unique index, so no historical answer can be attributed to a vendor |
| Which model served each provider **call** | | | ● | | | | missing | `reasoner.ts:141` reassigns `lastModel` every round while `:142-156` accumulates usage across all rounds; `:202` returns the final one and `ask/route.ts:316` prices the total against it. ⚠ **Correcting prior A4:** the `provider.modelFor(tier)` seed at `reasoner.ts:131` is *not* a live mispricing — `MAX_TOOL_ROUNDS = 6` guarantees the loop body runs at least once. The real defect is multi-round attribution, and the fix is `let lastModel: string \| null = null`, not deleting `modelFor` |
| Whether fallback occurred | | | ● | | | | missing | Five sites, all console-only: `registry.ts:190-193`, `:211-212`, `:223-225`, `:160-166`, `moonshot.ts:248-252` |
| Whether the request failed, and why | | | | | | ● | missing | All three failure exits skip the insert (`ask/route.ts:101-109`, `:136-138`, `:299-309`). Recovered for Lark only, into `lark_events.status` (`webhook:676-679`) |
| Conversation insert failure | | | | | | ● | missing | `ask/route.ts:343-345` is a `console.error` and execution continues — the row every cost control, rate limit and quality measure depends on |
| Token usage (answer call) | | | ● | | | | correct | `ask/route.ts:334-337`; `reasoner.ts:153-156` accumulates cached and reasoning tokens correctly |
| Token usage (classifier call) | | ● | | | | | missing | `router.ts:114-137` makes a real cheap-tier call; `RoutingDecision` (`:103-109`) drops `usage`. `model_usage` therefore undercounts the cheap model by one request per routed question — the number that governs its own failover |
| Token usage (eval runs) | | | | | | ● | missing | `assistants/route.ts:279-288` reads only `.answer`. `computeCost`/`writeTrace` are imported by exactly one file. ~$0.41/run invisible to the spend cap |
| Tool trace | | ● | | | | | correct | `trace.ts:255-267`, written on both the failure path (`:304`) and success path (`:352`). No FK to `ai_conversations`, deliberately (0049:25-30) — the best decision in the observability design |
| Per-person attribution of a tool call | | | | | | ● | missing | `tool_calls` has no actor column; on the failure path the conversation row is never written, so the join has nothing to join to |
| Access refusals ledger | | | | | | ● | missing | Web refusals persist nothing; `/admin/activity/refusals` reads `lark_events` only (`refusals/page.tsx:35`) while claiming to show "every request the access rules turned away" |
| Request duration | | | | | | ● | correct | `ask/route.ts:312`/`:333`, plus `tool_calls.duration_ms` |
| `ai_conversations.confidence` | | | | | | ● | decorative | 0003:15. Zero writers since 2024, zero readers, not on the detail page's select. Oldest instance of the pattern |
| Tier vocabulary declaration | | | | | | ● | duplicated | Canonical `registry.ts:35`; re-declared at `types.ts:85`, `:92`, `reasoner.ts:116`, `ask/route.ts:52`, `:278`, `models-table.tsx:42`, `models/route.ts:109`, `registry.ts:233`, plus the SQL CHECK. `router.ts:2` imports it correctly and is the model to follow |

### E.8 Dify

| Configuration | Agent | Reasoner | Model | Channel | Dify | Platform | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| Dify workflow graph / node wiring | | | | | ● | | correct | `ai/dify/apps/maintenance-brain-agent.yml`. Dify's internals are legitimately Dify's |
| Dify `pre_prompt` (agent instructions) | ● | | | | | | duplicated | `maintenance-brain-agent.yml:33-52` — "You are the Verz Maintenance Brain". Never says MIRA. A second copy of the agent, editable only inside Dify, while the console prompt editor and eval gate govern the copy that is no longer running |
| Dify model choice | | | | | ● | | correct | `yml:11-14` `provider: anthropic / name: claude-sonnet`. Dify owning its own model is *correct*; the defect is that nothing discloses that flipping the reasoner also changes vendor |
| Dify `agent_mode.tools` | ● | | | | | | duplicated | `yml:53-78`. Its structured-data tool points at `/api/brain/client/{client_id}` (`:64-70`), which has no auth and no redaction |
| Knowledge corpus served to Dify | | | | | | ● | correct | `knowledge/retrieval/route.ts` — the corpus stays in Supabase and Dify pulls. The single best anti-lock-in decision in the codebase. Preserve exactly |
| Cost / usage crossing the Dify boundary | | | | | | ● | missing | `ask/route.ts:216-218` reads only `metadata.usage.model`; `usage` stays undefined → `cost_usd` null → `spend_cap_usd` reads $0.00 forever and `model_usage()` sees no rows for any registered model |
| n8n's entry point | | | | | | ● | correct | `automation/n8n/workflows/02-freshdesk-ticket-briefing.json:32,46` posts to `/api/brain/ask`, not to Dify. The no-tool-to-tool rule is honoured here |

---

## F. ADMIN UI STRUCTURE

**The plain point:** the console already models the hierarchy correctly for Agents. It has **no Reasoner concept at all**, and Channels exist only as a badge strip inside the assistant page. Three new route families are needed; one panel moves; almost nothing gets deleted.

### F.1 What exists today (from `apps/web/app/admin/`, nav from `components/admin/app-shell.tsx:65-113`)

```
/admin                                  Overview
/admin/clients            · /[id]
/admin/websites           · /[id]
── group: assistants/people/roles/knowledge/models ──
/admin/assistants         · /[key]            ← the only agent hierarchy
/admin/people             · /[id]
/admin/roles
/admin/knowledge
/admin/models                                  ← flat: providers + models + limits on one page
── group: platform ──
/admin/platform                                Connections & syncs
/admin/platform/connections/[key]
/admin/platform/site-health · /backups · /settings · /templates · /history · /quality · /audit
/admin/security
── group: activity ──
/admin/activity/questions · /[id]
/admin/activity/refusals
```

`/admin/assistants/[key]/page.tsx` (398 lines) renders, in order: header + status Badge (`:171-174`), DM policy panel (`:156-163`), channels as a badge strip (`:53`, `:288-293`), data sources (`:59-62`), roles-with-access (`:64`), 30-day stats (`:98-109`), group chats (`groups-table.tsx`), and `<ConfigEditor>` (588 lines) whose panels are: System prompt (`:221`), Prompt history (`:278`), Prompt test (`:341`), Test run (`:426`), Introduction (`:464`), Tools (`:505`), Direct messages (`:551`).

### F.2 Recommended hierarchy

```
/admin/assistants                       LIST — key, name, status, #channels, reasoner, 7d volume
  /admin/assistants/[key]               DETAIL — identity, prompt, tools, escalation, limits, chats
    /channels                           (inline list on the detail page, links out)
    /channels/[channelKey]              NEW — one door: status, config, formatting, credentials ref
/admin/reasoners                        NEW LIST — key, kind, status, which agents use it
  /admin/reasoners/[key]                NEW DETAIL — guarantees table (see F.4)
/admin/models                           LIST — split into two tabs/sections
  /admin/models/[key]                   NEW DETAIL — capabilities, quota, prices, benchmarks
  /admin/models/providers/[key]         NEW DETAIL — base_url, key presence, models, veto flag
```

**New (4 route families):**

| Route | Why it must exist |
|---|---|
| `/admin/reasoners` + `/[key]` | Today the only place a reasoner appears is one row in `/admin/platform/settings` (0061:78) whose dropdown is a hardcoded SQL array. A dropdown cannot say *what the choice turns off* — and the choice currently turns off tool gating, money redaction, tracing, usage and the spend cap. See F.4 |
| `/admin/assistants/[key]/channels/[channelKey]` | `channels.status` and `channels.config` are the only configuration in the system with **no screen at all** — `config` is not named in any `select` in the repo, so it is neither read nor displayed. A channel needs a page before its config can stop being decorative |
| `/admin/models/[key]` | `context_tokens` (0038:56) is typed at `models-table.tsx:31` and absent from the headers at `:210-211`; benchmarks (0059) live on a different screen from the `fallback_order` control they should inform |
| `/admin/models/providers/[key]` | There is no `add_provider` action anywhere in `models/route.ts:56-279` — a provider can only be created by migration. Provider is about to become load-bearing (E.2) |

**What moves:**

| Item | From | To | Why |
|---|---|---|---|
| "Direct messages" panel | `config-editor.tsx:551-585` | channel detail | DM policy is a property of the Lark door, not of MIRA. It is also read from the wrong source today (`[key]/page.tsx:159` vs `webhook:434`) — fix the source **in the same change as the move**, or the move ships the bug to a new address |
| Formatting rules | invisible (inside `reasoner.ts:41-46`) | channel detail | Currently unreachable from the console entirely: with `system_prompt` NULL, changing the formatting rules means pasting a whole replacement prompt, which kills the floor |
| Channel status badge (`[key]/page.tsx:288`) | display | control on channel detail | A red badge is a positive claim that a state is enforced |
| Assistant status badge (`:171-174`) | display | control in the header | Same. Needs a `set_status` action — none exists |
| `model profile` line (`:393`) | assistant detail | **deleted** | Nothing to move it to; it has never had a reader |
| Reasoner selection | `/admin/platform/settings` row | assistant detail (with the settings row demoted to the platform default) | Per the owner's model, the reasoner is an agent's choice |

**What stays exactly as-is:** Prompt / Prompt history / Prompt test / Test run panels (`config-editor.tsx:221-460`) — the strongest part of the console; Introduction; Tools panel (gains an *add* control, keeps its position); group chats table; roles-with-access; People, Roles, Knowledge, Clients, Websites, Security, Connections, Backups, Templates, History, Audit, Questions, Answer quality. **17 of the 25 existing pages are structurally untouched.**

### F.3 What the assistants LIST must gain

Currently `assistants/page.tsx:37-38` selects status and `channels(assistant_key, kind, status)`. Add: **reasoner** and **live volume**, because the two questions an operator actually has are "is this agent on?" and "which engine is answering it?" — and today neither is on any screen.

### F.4 Reasoner detail page — Direct vs Dify

This is the page that fixes the biggest disclosure gap in the system. Same layout, different content, and the difference is the point.

**Both show:** key, status, which assistants use it, 7-day volume, median latency, and the **guarantees table** — one row per guarantee, three states: `enforced` / `managed by the reasoner` / `not available`.

| Guarantee | Direct | Dify |
|---|---|---|
| Assistant system prompt honoured | **enforced** — `assistant-config.ts:44-52` | **not available** — the call sends only `{inputs:{client_id}, query, response_mode, user}` (`ask/route.ts:196-205`) |
| Pinned prompt version (`promptVersionId`) | **enforced** — `ask/route.ts:235-247` | **not available** — silently ignored; must become a 400 |
| Per-person tool gating | **enforced** — `access.ts:221-247` | **not available** — no tool list crosses |
| Money redaction | **enforced** — `redact.ts` via `tools.ts:605,636` | **not available**, and worse: Dify's own tool targets `/api/brain/client/{id}` (`yml:64-70`), which has no identity check |
| Escalation routes | **enforced** — appended `ask/route.ts:253-254` | **not available** |
| Tool trace | **enforced** — `trace.ts:255-267` | **not available** — `trace` stays `[]` |
| Token usage → cost | **enforced** — `ask/route.ts:334-337` | **not available** → `cost_usd` null |
| Daily spend cap | **enforced** — `limits.ts:80-94` | **not available** — sums null, reads $0.00, never trips |
| Rate limit per hour | **enforced** | **enforced** — counts rows, not dollars |
| Identity + whitelist | **enforced** | **enforced** — sits above the branch |
| Tier / model selection | **enforced** — `registry.ts:180-228` | **Managed by Dify** — pinned per app at `yml:11-14` |
| Retry / failover | **enforced** — `moonshot.ts:191-255` | **Managed by Dify** |
| Tool loop depth | **enforced** — `MAX_TOOL_ROUNDS` | **Managed by Dify** (its agent max-iterations) |

**The "Managed by Dify" block must render as three things, not one badge:**

1. **What Dify decides** — model, provider, retry, loop depth, and the tool set inside the workflow. Each with the sentence *"This value is set in Dify and is not editable here."* Not a greyed-out input: an absent input with an explanation. A disabled field implies we could enable it.
2. **What Dify's copy of the agent says** — the `pre_prompt` from `yml:33-52`, read-only, with a plain warning that it is a **second prompt** and that the console's prompt editor and eval gate govern the other one. Today nothing anywhere says this.
3. **What we still measure** — usage and cost mapped from `metadata.usage`, plus which guarantees above are lost. The rule: *the platform duplicates no selection settings and duplicates all measurement.*

**Corollary for `/admin/models`:** when the active reasoner reports `ownsModelPolicy`, the Models page must say so at the top. An unlabelled table showing kimi-k3 while `claude-sonnet` is answering is worse than an empty one.

---

## G. DATABASE CHANGES

**The plain point:** the schema is in better shape than the code. Most tables are correct and need no change; the gap is columns on three tables and exactly **one new table**. I considered nine other tables and rejected eight of them.

### G.1 Correct as-is — do not touch

`assistants` / `channels` parent-child (0029:136-179) · `assistant_tools` · `assistant_prompt_versions` (0036, 0050) · `escalation_routes` (0054) · `roles`, `capabilities`, `permissions`, `role_capabilities` · `employee_capabilities()` function (0029:340-390) · `employee_emails` (0031) · `models`, `model_providers`, `model_benchmarks` + `v_model_benchmarks` (0038, 0045, 0048, 0059) · `settings` (0061) · `audit_logs` · `tool_calls` (0049 — including the deliberate absence of an FK) · `connections` · `knowledge_documents` + `search_knowledge()` ranking (0062) · `message_templates` body/subject/enabled (0063).

### G.2 Columns to add (no new tables, no behaviour change on the day)

**`ai_conversations`** — the ledger gap. Every per-agent, per-channel, per-tier and per-reasoner question is currently unanswerable, and four roadmap items (#79, #83, #85, #86) are cost/latency work with nothing to measure against.
```sql
alter table ai_conversations
  add column assistant_key text references assistants(key),
  add column channel_key   text references channels(key),
  add column reasoner_key  text,
  add column tier          text check (tier in ('cheap','medium','strong')),
  add column provider_key  text references model_providers(key),
  add column source        text not null default 'human',   -- 'human' | 'eval'
  add column status        text not null default 'ok',      -- 'ok' | 'truncated' | 'rounds_exhausted' | 'failed'
  drop column confidence;                                    -- 0003:15, zero writers, superseded by 0051
```
Backfill `assistant_key = 'mira'`; backfill `channel_key` from the legacy free-text `channel` **with an explicit `web_ui → mira-web` statement**, not a derivation — two spellings already exist in production rows. Keep `channel` text for one release and compare the two; the count of disagreements is the finding.

**`tool_calls`** — add `assistant_key text` and `employee_id uuid`. `employee_id` is the one column that makes a trace self-contained on the failure path, where `ask/route.ts:304` writes the trace and returns at `:305` before the conversation row exists. `assistant_key` is what `[key]/page.tsx:108` needs to stop rendering the whole deployment's tool statistics as one assistant's.

**`models`** — three additions, each with a reader in the same commit:
```sql
alter table models
  add column cooldown_seconds int not null default 30,       -- passed at moonshot.ts:233
  add column supports_tools   boolean not null default true, -- checked before routing a tools request
  add column reasoning_style  text not null default 'separate_channel'
    check (reasoning_style in ('none','separate_channel','inline')); -- sizes router.ts:136
alter table models add constraint models_provider_model_uniq unique (provider_key, model_id);
```
The unique constraint is one line, correct regardless of whether a second provider arrives, and closes the silent-mispricing path at `cost.ts:52-56` (`.maybeSingle()` on a non-unique column errors → `costUsd: null`). Do **not** add `vision`, `structured_output` or `streaming`: no image path, no JSON-mode call, streaming considered and rejected (`ROADMAP.md:2066-2070`). The discipline is the whole point — *a capability column ships in the same commit as the code that refuses a request because of it.*

**`assistants`** — `add column reasoner_key text` (nullable; NULL = the platform default from `BRAIN_REASONER`). Deliberately **not** an FK — see G.4.

**`assistants`** — `drop column model_profile`, in the same migration as the console edits. NULL in production, so the drop is a no-op.

**`knowledge_documents`** — `add column audience text not null default 'all'`, plus an optional `p_assistant_key` parameter on `search_knowledge()` defaulting to null (no filter). Both call sites (`tools.ts:653`, `retrieval/route.ts:138`) pass it. **Do this before the SOP ingest, not after** — retro-classifying documents is manual work that grows with the corpus, and task #60 is marked done.

### G.3 The one new table

```sql
create table access_refusals (
  id             uuid primary key default gen_random_uuid(),
  occurred_at    timestamptz not null default now(),
  assistant_key  text, channel_key text,
  principal_kind text, external_id text, employee_id uuid references employees(id),
  reason         text not null,   -- unknown_person | suspended | rate_limited | capability_denied | channel_paused | assistant_paused
  detail         text
);
```
Justified because it is **wrong today, with one agent**: `/admin/activity/refusals` describes itself as "every request the access rules turned away" and reads only `lark_events` (`refusals/page.tsx:35`), so a web visitor refused at `ask/route.ts:101-109` or rate-limited at `:136-138` leaves no trace anywhere. Three inserts in the ask route and a union in the page for one release. Typed columns, not a jsonb payload — that is how a refusal ledger becomes an unqueryable log.

### G.4 Tables I considered and **rejected**

| Rejected | Why |
|---|---|
| **`reasoners`** (key, name, status) | Tempting as the FK target for `assistants.reasoner_key` and as the source for the settings `allowed_values` array. Rejected: the registry of what a reasoner *is* lives in code (`getReasoner(key)`), so a table would be a second source of truth that can drift into naming an implementation that does not exist. Use a plain `text` column validated against the code registry, and enforce both directions with the CI assertion in H.6. Less schema, same safety |
| **`assistant_models(assistant_key, tier, model_id, fallback_order)`** | With one agent this is four rows duplicating four rows, and it needs the global `unique(tier, fallback_order)` index (0045:63-65) reshaped to make room. Rejected **until a second agent needs a different chain with a stated business reason.** Nothing is lost by waiting: the later migration is an insert, not an archaeology |
| **`model_policies` + `policy_type` enum** | The owner asked whether a model-policy abstraction beats `Agent → Model`. The answer is that **three of the four policy kinds already exist and work**: primary+fallback is `models.fallback_order` + `ESCALATION`, cost-optimised is `router.ts`'s `MAP`, fixed is `TIER_MODELS`. Capability-based has no data to route on. A `policy_type` + `settings jsonb` would be a fifth abstraction over three working mechanisms — `model_profile` at table scale |
| **`employee_identities(employee_id, channel_kind, external_id)`** | Right shape, wrong time. Shipped today it produces a table with exactly one populated `channel_kind`, a mirror trigger keeping two representations of one single-valued fact in step, and six readers still reading `employees.lark_open_id`. Defer to the second-channel/second-Lark-app change; the backfill is one `insert … select` |
| **`channel_events`** (rename of `lark_events`) | Renaming a live idempotency table whose failure mode is silently dropping a real message is not a standalone-ship change. Do it inside the second-channel work, with a `lark_events` view during transition |
| **`channel_secrets`** / credentials in `channels.config` | Rejected until a second Lark bot exists in the Lark console — that is an admin action, not code. And the rule that survives regardless (0038:38-40): the database holds the **name** of an env var, never the value, because `npm run backup` writes every table to a folder that already holds real client data |
| **`knowledge_collections` + `assistant_knowledge` + `collection_capabilities`** | A three-table taxonomy for a corpus of one document. One `audience` column with a default cannot become decorative, because the filter sits inside the function every reader already calls |
| **`role_channels`** | 0029:181-183 already made the right call — grants at assistant level with channel as the rare per-person exception. Do not reopen |
| **A generic `events` / `execution_records` table with a jsonb payload** | Rejected in favour of typed columns on the tables that already exist. This is how observability becomes unqueryable |

### G.5 Which tables become a problem at scale, and when

| Table | Breaks at | Why |
|---|---|---|
| `lark_events` (0021:26-38) | second channel kind | PK is Lark's `event_id`; carries four jobs (dedupe, refusal ledger, question log, console screen). A WhatsApp adapter gets no dedupe and leaves no refusal record. Split the refusal job out **now** (G.3); rename later |
| `assistant_chats` (0034:32-51) | second channel kind | PK `(assistant_key, chat_id)` with no channel qualifier; `added_by_open_id` names one channel's id format in the column name. A WhatsApp group and a Lark group would be indistinguishable rows |
| `employees.lark_open_id` (0029:259) | second Lark **app**, or a non-email channel | Single unique column, and 0029:270 notes open_ids are per-app. Email-bearing channels (Slack, Teams) resolve today with zero schema change — the gap is narrower than "a third channel" |
| `models` | second provider, or two accounts for one model | `key` derived from `model_id` alone (`models/route.ts:169`); `unique(tier, fallback_order)` is global, so a per-agent chain is unexpressible without reshaping it |
| `ai_conversations.channel` | already broken | Free text vs `channels.kind` — `[key]/page.tsx:104` uses `c.kind`, so every `web_ui` row is dropped from MIRA's own dashboard **today** |
| `settings` | second agent needing a different reasoner | PK is `key text` alone; no assistant dimension by construction |
| `knowledge_documents` | second agent | No axis to differ on. TINA would answer from Verz's maintenance SOPs by construction |
| `message_templates.channel` | first non-Lark outbound | A label with no dispatcher; setting `email` reroutes to Lark silently |

---

## H. BACKEND ARCHITECTURE CHANGES

**The plain point:** four changes, in strict order. The first is deleting a constant, not adding an abstraction. The last is deliberately not being done yet.

### H.1 Order of work, and why it is this order

1. **Parameterise the agent** (H.2) — no new types, no migration. But land it *with* the prompt-floor fix, because the moment `getAssistantConfig(supabase, "tina")` becomes reachable, a NULL row returns MIRA's identity (`assistant-config.ts:58`).
2. **Resolve the channel from the table** (H.3) — replaces a ternary with a lookup; makes `status` and `config` load-bearing.
3. **Extract the Reasoner contract** (H.4) — from the one working implementation, which already has almost exactly the right shape.
4. **Move model resolution above the reasoner** (H.5).
5. **Do not extract a ChannelAdapter** (H.7) until a second channel kind is chosen. The prior audit's deferral argument is correct and should stand.

### H.2 The request envelope — smaller than proposed

The over-engineered version invents fields no channel writes. Keep only what a live channel populates, plus the two resolved keys.

```ts
// apps/web/app/api/brain/ask/route.ts — replaces AskRequestBody:44-62
interface AskRequestBody {
  question: string;
  channel: "lark" | "web_ui" | "api";
  assistantKey?: string;        // NEW. defaults to "mira"
  employeeEmail?: string;       // KEEP BOTH — see note
  employeeExternalId?: string;
  clientId?: string;
  tier?: "cheap" | "medium" | "strong";
  promptVersionId?: string;
}

// resolved once, immediately after the body parse, and threaded everywhere
interface AgentContext {
  assistantKey: string;
  channelKey: string;           // from `channels`, validated — never a ternary
  channelKind: "lark" | "web" | "api";
  channelConfig: ChannelConfig; // discriminated on kind
  identity: Identity;
  reasonerKey: string;          // assistants.reasoner_key ?? platform default
}
```

**Do not collapse `employeeEmail` and `employeeExternalId` into one `principal.externalId`.** `access.ts:132-156` tries open_id first and falls back to email through `employee_by_email` so an alias resolves — documented at `:142-146` as the fix for staff whose Lark address differs from their web sign-in. One `externalId` cannot express "I have both, try open_id then email." **Do not add `requestId`** for idempotency: nothing would consume it, and Lark idempotency is already solved by the PK insert at `webhook:521-522`. Adding an unread field is precisely the pattern this codebase has six confirmed instances of.

Then replace the nine `"mira"` literals in `ask/route.ts` (`:93, :130, :172, :226, :227, :239, :253, :261`) and the seven in `webhook/route.ts` (`:481, :512, :718, :728, :739, :745, :786`) with `ctx.assistantKey`. **Every function underneath already takes the key and filters on it** — `getAssistantConfig` (`assistant-config.ts:44-52`), `allowedToolNames` (`access.ts:221-229`), `getPromptVersion` (`:85-95`, which refuses another assistant's version at `:93-94`), `getEscalationRoutes` (`escalation.ts:21-31`), `checkLimits` (`limits.ts:36-50`). The entry point is the only unparameterised layer in the stack, which is why this is substitution rather than redesign.

**MUST also change in the same commit:** `assistant-config.ts:58-59` — fall back to the MIRA constants only when `assistantKey === "mira"`; for any other key with a NULL prompt, refuse to answer. A new agent with no prompt should be visibly unfinished, not silently MIRA.

### H.3 Channel resolution

```ts
// top of POST, replacing ask/route.ts:93
const kind = kindForEntryPoint(body.channel);          // never trusted blindly
const channel = await resolveChannel(supabase, ctx.assistantKey, kind);
if (!channel)                     return refuse(400, "unknown_channel");
if (channel.status !== "active")  return refuse(503, "channel_paused", channel.key);
if (assistant.status !== "active") return refuse(503, "assistant_paused");
```
Distinct reasons, because "MIRA is off" and "the web door is off" go to different people. Cache the channel rows beside the settings cache — they change about never. Seed the `api` channel per assistant, or drop `'api'` from the 0029:155 CHECK: 379 of 439 live conversations are `api` and belong to no channel.

`channels.config` gets a typed shape parsed on read, not a free settings bag:
```ts
type ChannelConfig =
  | { kind: "lark"; dmPolicy: "open" | "allowlist" | "super_admin_only";
      replyInThread: boolean; acknowledgeReceipt: boolean; formatting: string }
  | { kind: "web";  formatting: string }
  | { kind: "api" };
```
**Rule that must hold:** a key goes into `config` only in the same change that adds its reader. Three keys are seeded on `mira-lark` with no reader — wire those three, add none. ⚠ Note `mira-web` is seeded `'{}'::jsonb` (0029:179), so the web channel has nothing to wire; it needs its `formatting` key written by the migration that adds the reader.

### H.4 The Reasoner contract

```ts
// apps/web/lib/brain/reasoners/types.ts — NEW

/** Everything that constitutes the agent, resolved before any reasoner runs. */
export interface AgentSpec {
  assistantKey: string;
  systemPrompt: string;          // already includes escalation + channel formatting blocks
  allowedTools: Set<string> | undefined;   // undefined = no filtering (service callers)
  capabilities: Set<string> | undefined;   // for FIELD-level redaction inside a tool result
  promptVersionId: string | null;
}

/** What a reasoner promises. A reasoner that cannot honour one says so. */
export interface ReasonerGuarantees {
  systemPrompt: boolean;   // honours AgentSpec.systemPrompt
  promptVersion: boolean;  // can be pinned to a specific version
  toolGating: boolean;     // only allowedTools are reachable
  redaction: boolean;      // capabilities applied to tool results
  trace: boolean;          // returns a per-tool-call trace
  usage: boolean;          // returns token counts
  modelPolicy: "platform" | "self";  // "self" => it picks its own model
}

export interface ReasonRequest {
  spec: AgentSpec;
  question: string;
  clientIdHint?: string;
  routingEnabled: boolean;       // assistants.model_routing
  forcedTier?: Tier;             // service callers only
  deadlineMs: number;            // absolute epoch ms — see H.6
}

export interface ReasonResult {
  answer: string;
  model: string | null;          // null when no model call completed
  providerKey: string | null;
  tier: Tier | null;             // null when the reasoner chose internally
  routingLabel: string | null;
  usage?: LlmUsage;
  trace: ToolTrace[];
}

export interface Reasoner {
  readonly key: string;
  readonly guarantees: ReasonerGuarantees;
  run(supabase: SupabaseClient, req: ReasonRequest): Promise<ReasonResult>;
}
```

**Every implementation MUST:**
- Return a `ReasonResult` whose `model`/`usage`/`tier` are **null or absent when not measured, never zeroed or defaulted.** `ask/route.ts:145-147` already gets this right for `usage` and the comment explains why: zero is a claim that a call consumed nothing, which is a different statement from "not measured."
- Declare `guarantees` truthfully, and **refuse loudly** rather than silently degrade when the caller asks for something the guarantees exclude. Concretely: `promptVersionId` supplied to a reasoner with `guarantees.promptVersion === false` is a **400**, not a normal answer. This is the same discipline the route already applies at `:239-245`, where a missing version is a hard 404 because "an eval that quietly tests the wrong prompt reports a green run for a change it never exercised."
- Throw `ReasonerError` carrying the partial trace on failure (`trace.ts:230-238`), so a loop that dies on round four still surrenders the path it took.
- Respect `req.deadlineMs`.

**An implementation MAY:**
- Choose its own model (`modelPolicy: "self"`), as Dify legitimately does — `yml:11-14` pins one model per app, and `ai/dify/README.md:35-43` says tier routing means separate apps. Then it MUST report `tier: null` and `providerKey` naming itself, so the ledger records honestly instead of recording a tier that never applied.
- Ignore `routingEnabled` and `forcedTier`, provided `modelPolicy: "self"`.
- Return an empty `trace` — but only if `guarantees.trace === false`, so "no tools were needed" and "tracing was skipped" stop being indistinguishable.

**`DirectReasoner` is `answerQuestion` with its seven positional parameters replaced by this object** — `trace.ts:186-188` records that the existing signature has already blocked one intended change. Move the `routeQuestion` call from `ask/route.ts:263` into `direct.ts`, because how to pick a model is a property of how you reason: Dify demonstrably routes differently, so the current shape encodes an assumption already known to be false.

**`DifyReasoner` MUST, on day one, before Dify is stood up:** declare `{ systemPrompt: false, promptVersion: false, toolGating: false, redaction: false, trace: false, usage: false, modelPolicy: "self" }`, and either carry the spec across via Dify `inputs` / system override, or **refuse**. Silently answering under a different prompt is the live failure mode. Do not build the working implementation before task #44 lands.

### H.5 Model resolution moves above the reasoner

Today model resolution lives *inside one reasoner's provider adapter* (`moonshot.ts:152`), which is why swapping the reasoner drops selection, failover, quota, cooldown and cost simultaneously.

```ts
// lib/brain/llm/resolve.ts — NEW
export async function resolveModel(
  tier: Tier,
  required?: { tools?: boolean }
): Promise<{ providerKey: string; modelId: string } | { refused: string }>;
```
`pickModel` already returns `providerKey` (`registry.ts:145`) and nothing reads it. Route it into provider selection — or delete the field, so the schema stops implying a separation execution does not have. Then `getProvider(providerKey)` replaces the module-global `cached` in `llm/index.ts:18-24`.

**Four-line fix worth shipping immediately, independent of everything above** — key the provider cache on the resolved name so it inherits the settings layer's 30-second TTL:
```ts
let cached: { name: string; provider: LlmProvider } | null = null;
const name = (settingOrEnv("BRAIN_LLM_PROVIDER") || "moonshot").toLowerCase();
if (cached?.name === name) return cached.provider;
```
This is the *correct* fix rather than the obvious one: calling `resetLlmProvider()` from the settings write path would appear to work locally and fail in production, because the write lands on one Vercel instance and the cache is per-instance.

**Keep `modelFor(tier)` on `LlmProvider`.** A floor is per-adapter by construction. The defect is its misuse as a seed: change `reasoner.ts:131` to `let lastModel: string | null = null` and let the return type carry the null.

### H.6 Cross-cutting services

| Change | Size | Why now |
|---|---|---|
| Export `FEEDBACK_WINDOW_MINUTES` (`feedback.ts:17`) and import it at `webhook:366` | 5 min | Removes a live desync between "is this message heard" and "is there anything to rate" |
| Move `syncOneUser` (`webhook:807-870`) to **`lib/directory/sync-one.mjs`** | half a day | Must be `.mjs`, not `.ts`: `.github/workflows/sync-users.yml:67` runs `node scripts/sync-lark-users.mjs` with no transpile step. The repo already solved this — `lib/fill-template.mjs` is imported by both `lib/templates.ts` and `scripts/send-digest.mjs`. Fixes three live divergences the twin has accumulated: the webhook never reads `active_locked` (`sync-lark-users.mjs:456` does), gives outside-domain joiners the default role instead of `suspended` (`:159-166`), and matches on `lark_open_id` only where the nightly job also matches email |
| `lib/brain/refusals.ts` — canonical strings keyed by reason | 1 hour | Three phrasings of two refusals. Still in code, still not editable, still **not** `message_templates` — 0063 excludes refusals as a security property and that reasoning is correct. Just once |
| `recordExecution(supabase, {...})` shared by the ask route and the eval runner | 20 lines | An eval is not a real question but it *is* a real charge (~$0.41/run, invisible today). `source='eval'` excludes it from adoption figures and includes it in cost and quota |
| `deadlineMs` on `LlmChatOptions`, checked before each attempt | small | The only wall-clock bound today is `maxDuration = 120`, a platform kill that writes no row. Keep it to one number and one check — **do not** build a retry policy abstraction or circuit breaker |
| Move `touch_assistant_chat` (`webhook:511-515`) below the dedupe claim (`:539`) | 3 lines | Every Lark redelivery currently increments `message_count`, contradicting the reason 0034:61-64 gives for the atomic counter |
| Raw-body ordering in webhook routes: `const raw = await req.text(); const body = JSON.parse(raw)` | 2 lines | "Copy the Lark webhook" is the obvious approach for a second channel and it fails at line one — Meta's `X-Hub-Signature-256` is an HMAC over raw bytes, and `req.json()` has already consumed them |
| **CI assertion** — every `settings.allowed_values` entry for `BRAIN_REASONER` resolves to a registered `Reasoner`, and every registered `Reasoner` appears in that array; every name in `brainTools` has an `assistant_tools` row | 1 hour | Highest prevention-per-hour item on this list, and it **fails today** (`website_360`). Vigilance has caught none of the six declared-but-unwired instances |

### H.7 The Channel adapter contract — sketched, deliberately not built

```ts
export interface ChannelAdapter {
  readonly kind: "lark" | "web" | "api";
  verify(req: Request, raw: string): Promise<VerifyResult>;   // MUST run before parse
  normalise(raw: string): AskRequestBody | null;              // null = not a question
  send(target: string, text: string, opts: SendOptions): Promise<void>;
}
```
**This should not be built yet.** The prior audit's argument (§5.3) is correct and I would not overturn it: header token vs HMAC, no handshake vs GET challenge, entity offsets vs id equality — an interface designed from one instance would encode Lark's shape as the abstraction. The `handleBotAddedToChat` decision, the DM gate and the group gate stay in the webhook until a second channel kind is chosen with a business reason. What moves *now* is only the three items in H.6 with a named victim each.

Also correcting the proposed extraction: `chat-approval.ts` taking `(assistantKey, channelKey, chatId, operator)` designs against a schema that does not exist — `assistant_chats` has no `channel_key` column, and adding it is Phase D work.

---

## I. FRONTEND CHANGES

**The plain point:** 8 of 25 pages change, 4 are new, 17 are untouched. Two of the changes fix screens that are reporting wrong numbers to the person who makes budget decisions from them.

### I.1 Pages that change

| File | Change | Severity |
|---|---|---|
| `admin/assistants/[key]/page.tsx:104-106` | `channelKeys = channels.map(c => c.kind)` filters `ai_conversations.channel` against `['lark','web']` while the web UI writes `'web_ui'` (`chat.tsx:72`). **Every web conversation is dropped from MIRA's own dashboard.** Filter on `assistant_key` once the column exists | wrong number, live |
| `…/page.tsx:108` | `tool_calls` query has **no assistant or channel filter at all** — the entire deployment's 30-day trace data rendered as one assistant's. The comment at `:86-91` says the page was written so it "reports nothing rather than reporting another assistant's numbers as this one's"; the conversations query honours that, this one does not. Until `tool_calls.assistant_key` exists, label the block "all assistants" | wrong number, live |
| `…/page.tsx:156-163` | Reads `process.env.MIRA_DM_ALLOWED_OPEN_IDS` while enforcement reads `settingOrEnv` (`webhook:434`). If the allowlist is set via the Settings screen, the page renders the red `open` badge while an allowlist is being enforced. Use `settingOrEnv` + `settingSource`, and `refreshSettings()` first | wrong direction on a security control |
| `…/page.tsx:393` | Delete `· model profile <code>{assistant.model_profile ?? "default"}</code>` — renders `default` to an administrator, implying a profile mechanism that has never existed | delete |
| `…/page.tsx:171-174`, `:288` | Status Badges become controls (assistant pause, channel pause), with a confirm dialog and an audit row | badge → control |
| `admin/assistants/[key]/config-editor.tsx:551-585` | "Direct messages" panel moves to the new channel detail page, reading `channels.config.dm_policy` | move |
| `…/config-editor.tsx:505-548` | Tools panel gains an **add** control. Today a tool in code with no `assistant_tools` row cannot be registered from anywhere — `toggle_tool` 404s (`assistants/route.ts:391`) and `create_assistant` only copies (`:103-113`) | new action |
| `admin/models/page.tsx:42` + `models-table.tsx:61` | Remove the `model_profile` prop plumbing — selected on the server, typed into the props, serialised across the boundary, and never rendered (headers at `models-table.tsx:502` do not include it) | delete |
| `models-table.tsx:203` | Description says *"Only one active model may hold a tier, enforced by the database. Order is the failover chain"* — self-contradictory in one sentence, and the first half was deleted by `0045:57 drop index idx_models_one_active_per_tier`. Rewrite: a tier is an ordered chain; positions are unique; a model with no order never auto-selects | teaches the wrong model |
| `models/route.ts:92-97`, `:119-127` | The 23505 handlers say *"Another active model already serves that tier. Set that one to 'not routed' first"* — since 0045 that error can only mean a duplicate `(tier, fallback_order)` **position**. The message tells an administrator to un-route a model that is serving traffic, when the fix is to change one order number | actively harmful instruction |
| `models-table.tsx:210-211` | Add a **provider** column and render `context_tokens`; extend `add_model` (`models/route.ts:171-182`) and the form (`:424-480`) to accept capability declarations | prerequisite for E.2 |
| `admin/platform/settings/settings-form.tsx:146-156` | `BRAIN_REASONER` renders a select from `row.allowed_values`, a hardcoded SQL array (0061:78). Source it from the reasoner registry, and print the guarantees the choice turns off beside the dropdown | disclosure |
| `admin/assistants/new-assistant.tsx:53` | `copyToolsFrom: copyTools ? "mira" : null` — "copy from" must name a chosen assistant | literal |
| `app/chat.tsx:264-292` | The `Markdown` function renders bold, bullets and blank lines only, and its header comment says it handles that subset *because the Lark-shaped prompt produces nothing else*. Add `\|` tables and `##` headings **before** relaxing `mira-web`'s formatting block — shipping the prompt change first produces tables the renderer cannot draw | order matters |
| `app/chat.tsx:21`, `:168`, `:212` | `role: "you" \| "mira"` → `"you" \| "assistant"`, display name passed in | literal |
| `app/chat.tsx:72` | Stop sending `employeeEmail` from the browser once the route reads the session server-side — `page.tsx:29` already has the verified email, and `api/brain/feedback/route.ts:35` does it correctly with `getAdminSession()` for a lower-stakes action | security shape |
| `app/page.tsx:36-38` | Refusal copy imports from `lib/brain/refusals.ts` and interpolates the email, rather than being a third rewording | dedupe |
| `app/layout.tsx:33` | Title `"MIRA-Web — Verz Company Brain"` derives from the resolved assistant | literal |
| `admin/activity/refusals/page.tsx:35` | Read the union of `access_refusals` and `lark_events` for one release; then drop the `lark_events` half. Fixes the "Every request the access rules turned away" claim, which is false for one of two live channels | wrong claim, live |

### I.2 New pages

| Route | Contents |
|---|---|
| `/admin/reasoners` | key, kind, status, agents using it, 7-day volume, median latency |
| `/admin/reasoners/[key]` | the guarantees table from F.4, the "Managed by Dify" block, the read-only `pre_prompt` with its "this is a second prompt" warning |
| `/admin/assistants/[key]/channels/[channelKey]` | status control, typed `config` editor (only keys with readers), formatting block, credential-source display (name of the env var, never the value), 30-day volume for this door |
| `/admin/models/[key]` and `/admin/models/providers/[key]` | capabilities, quota, prices, benchmark history beside the `fallback_order` control; provider page needs an `add_provider` action — none exists in `models/route.ts:56-279` |

### I.3 Unaffected

`admin/page.tsx` (Overview), `clients/` + `[id]`, `websites/` + `[id]`, `people/` + `[id]` + `people-table.tsx`, `roles/` + `roles-table.tsx`, `knowledge/` + `knowledge-table.tsx`, `platform/` (connections), `platform/connections/[key]`, `platform/site-health/` (+ its three components), `platform/backups/`, `platform/history/`, `platform/quality/` + `triage.tsx`, `platform/templates/` + `templates-editor.tsx`, `platform/audit/` + `audit-filters.tsx`, `security/` + `mfa-setup.tsx`, `activity/questions/` + `[id]`, `admin/layout.tsx`, `components/admin/app-shell.tsx` (nav gains two entries, structure unchanged), `admin/error.tsx`, `admin/loading.tsx`.

`people-table.tsx:64` declares `channel_key: string | null` in its row type and never renders it — leave it alone until the grant/deny action gains a channel selector, at which point it becomes the column that shows the scope.

### I.4 The frontend rule worth writing down

Three of the live defects above are the same failure: **a value rendered in the console is a claim that something reads it.** `model profile default`, the `paused` badge, the `open` DM badge, and "Only one active model may hold a tier" are each a sentence the system cannot honour. The cheapest guard is the CI assertion in H.6 plus the convention the prior audit proposes — a schema column with no reader carries `-- not yet read: <owner>, <date>, <why>`, and a console component may not render a column carrying that annotation.

---

**Plain point first: the architecture is sound and needs wiring, not restructuring — with exactly one exception, the Reasoner boundary, which does not exist and has to be built.** Everything else in this audit is a column with no reader, a constant that should be a parameter, or a screen making a claim the request path does not honour. The schema already encodes the owner's model (`assistants` → `channels`, `assistant_tools`, `models` chain, `employee_capabilities`); five layers below the entry point already take an assistant key and filter on it. One HTTP handler is the unparameterised layer, and one if/else is standing in for a Reasoner interface. That is a fortnight of wiring plus three days of new abstraction, not a rebuild.

---

# J. MIGRATION PLAN

## J.0 Rules that make every step reversible

These are not preamble; they are what makes the step list safe on a system 126 people use.

- **No step removes a reader before the writer moves.** Old source stays as fallback for one release (the pattern `settingOrEnv` already establishes), so a cutover is observable in logs rather than a flip.
- **Every migration in Phases 0–3 is additive and nullable.** Down-migration is `drop column`, and leaving the column in place is harmless.
- **No step changes what MIRA says** unless it is explicitly a copy change. Where a value moves (prompt block → `channels.config`), it moves with byte-identical text first and is edited in a later step.
- **Proof is a command or a query, run before and after.** There is no test suite anywhere in this repo — `find apps/web -name "*.test.*"` returns nothing — so "proof" means `npm run eval:*`, a SQL query against production, or looking at the rendered page. Reading the diff is not proof.
- **`npm run verify` (typecheck + lint + build) passes on every step.** That is the only automated gate that exists today.

---

## PHASE 0 — Corrections that are wrong today, with one assistant (Steps 1–8)

Nothing here depends on anything else. Each is shippable alone, in any order, on any day.

### Step 1. One feedback window, not two
**Change:** export `FEEDBACK_WINDOW_MINUTES` from `apps/web/lib/brain/feedback.ts:17`; replace `apps/web/app/api/integrations/lark/webhook/route.ts:366` (`const windowStart = new Date(Date.now() - 30 * 60_000)...`) with the imported constant.
**Why safe:** same number, one source.
**Revert:** revert the commit.
**Proof:** `grep -rn "30 \* 60_000" apps/web` returns nothing; `npm run eval:feedback` passes as before.

### Step 2. Count answered deliveries, not deliveries
**Change:** move the `touch_assistant_chat` call (`webhook/route.ts:511-515`) to below the successful `lark_events` claim (after `:539`).
**Why safe:** the RPC is atomic and idempotent-safe either way; this only stops counting Lark redeliveries.
**Revert:** move it back.
**Proof:** record today `select chat_id, message_count from assistant_chats;` and `select chat_id, count(*) from lark_events where status='answered' group by 1;`. Before the fix the first number drifts above the second; a week after, the gap stops growing.

### Step 3. `BRAIN_LLM_PROVIDER` honours its own 30-second promise
**Change:** `apps/web/lib/brain/llm/index.ts:18-24` — cache keyed on the resolved name (`cached?.name === name`) instead of a boolean.
**Why safe:** four lines; identical behaviour while one adapter exists.
**Revert:** revert.
**Proof:** on a warm deployment set `BRAIN_LLM_PROVIDER = anthropic` from `/admin/platform/settings`, ask from the browser within a minute, and expect the explicit "adapter not implemented" failure (`index.ts:31-41`). Today a warm instance keeps serving Moonshot. Set it back to `moonshot`, ask again, get an answer.

### Step 4. Stop reporting a model that never answered
**Change:** `apps/web/lib/brain/reasoner.ts:131` — seed `let lastModel: string | null = null` and let the exhausted-loop return carry the null.
**Resolved contradiction, stated because two of these findings disagreed:** do **not** delete `modelFor()` from `LlmProvider`. The floor (`moonshot.ts:50-58`) is Kimi model ids, which mean nothing to another vendor, so a floor is per-adapter by construction and `modelFor` is how it is expressed. The defect was using it as a seed, not its existence.
**Proof:** `select count(*) from ai_conversations where model_used is null;` — expect 0 today and 0 after (the loop always runs at least once, so this is a correctness guard, not a live fix).

### Step 5. Three screens that state a rule the database deleted
**Change:** `models-table.tsx:203` copy ("Only one active model may hold a tier, enforced by the database" — `0045:57` dropped that index); the two 23505 handlers at `api/admin/models/route.ts:93-97` and `:119-127`, which currently tell an administrator to un-route a working model when the real collision is on `(tier, fallback_order)`; and `ROADMAP.md:466-468`.
**Proof:** in `/admin/models`, set a second model's order to an already-used position in the same tier; the error must name the order field. Then read the page.

### Step 6. Delete the `model_profile` render
**Change:** remove `admin/assistants/[key]/page.tsx:393`, the select at `:45`, `admin/models/page.tsx:42` and `models-table.tsx:61`. **Do not drop the column yet** — drop it in the same migration that introduces real per-agent model binding, so the roadmap line moves once.
**Proof:** `grep -rn "model_profile" apps/web` returns nothing.

### Step 7. The DM policy screen reads what the app enforces
**Change:** `admin/assistants/[key]/page.tsx:156-163` uses `settingOrEnv("MIRA_DM_ALLOWED_OPEN_IDS")` and `settingSource(...)` after `refreshSettings()`, and renders the provenance (database / environment / default). Fix the panel text at `config-editor.tsx:578`.
**Why this one matters more than its size:** the page's own comment says it exists to prevent showing "restricted" when the bot answers everyone. Since `0061` it can show the more dangerous inverse — "open" while an allowlist is live.
**Proof:** set the value in the Settings screen (not Vercel), reload the assistant page, and confirm it reads *restricted, from the database*.

### Step 8. One set of refusal words
**Change:** `lib/brain/refusals.ts` exporting the canonical strings by reason; imported by `ask/route.ts:104-107`, `app/page.tsx:36-38`, and the Lark webhook. Still in code, still not editable — `0063`'s decision that refusals must not be softenable stands.
**Proof:** `grep -rn "staff list" apps/web` returns one definition plus imports.

---

## PHASE 1 — The ledger, and the tool that nobody can reach (Steps 9–13)

Everything downstream is measured from here. Ship this before anything that changes behaviour, so the change can be measured rather than asserted.

### Step 9. Register `website_360`
**Change:** one migration, mirroring `0058`: `insert into assistant_tools values ('mira','website_360','client.read', true) on conflict do update`. `client.read`, not `client.search`, because the tool returns contract values.
**Why safe:** anyone without `client.read` sees no change. It cannot be done from the console — `toggle_tool` 404s when no row exists (`api/admin/assistants/route.ts:391`).
**Revert:** `delete from assistant_tools where tool_name='website_360'`.
**Proof:** `select count(*) from assistant_tools where assistant_key='mira';` → 9. Then ask MIRA in Lark about a domain belonging to one of the 178 multi-site clients and run `select tool_name from tool_calls order by created_at desc limit 5;` — `website_360` appears.

### Step 10. The CI assertion (highest value-per-hour item in this document)
**Change:** a check in `npm run verify` that every name in `brainTools` has an `assistant_tools` row for every active assistant, and fails the build otherwise. This is the mechanism the prior plan proposes in §7; it is not hypothetical, it fails today at Step 9's absence.
**Proof:** delete the Step 9 row locally, run `npm run verify`, watch it fail; restore.

### Step 11. The ledger migration
**Change:** one migration, all additive:
- `ai_conversations`: `assistant_key text`, `channel_key text`, `tier text`, `reasoner_key text`, `provider_key text`; backfill `assistant_key='mira'`, and `channel_key` from `channel` with an explicit `'web_ui' → 'mira-web'` statement (two spellings already exist in production rows).
- `tool_calls`: `assistant_key text`, `employee_id uuid` — the second makes a trace self-contained on the failure path, where `ask/route.ts:304-305` writes the trace and returns *before* the conversation insert, so the join has nothing to join to.
- `drop column if exists ai_conversations.confidence` — declared `0003:15`, zero writers in the project's life.

**Why safe:** nullable columns, no reader yet.
**Revert:** `drop column`. (`confidence` restore is a one-line add; there is nothing to restore into it.)
**Proof:** `select count(*) from ai_conversations where assistant_key is null;` → 0 after backfill.

### Step 12. Write the ledger, and stop losing answers silently
**Change:** populate the new columns at the two insert sites (`ask/route.ts:325-339`, `trace.ts:255-267`); `routingLabel` and `tier`, currently computed at `:279-280` and `console.log`ged, get persisted. Add one retry on the conversation insert and a `recorded: false` field on the response when it still fails — today `ask/route.ts:343-345` logs to console and returns 200, which silently uncaps the spend cap, the rate limit and the quota accounting at once.
**Proof:** ask three questions (Lark, browser, service token) and run `select assistant_key, channel_key, tier, reasoner_key from ai_conversations order by created_at desc limit 3;` — no nulls. `npm run trace` still renders.

### Step 13. Two screens stop reporting wrong numbers
**Change:** `admin/assistants/[key]/page.tsx:106` filters on `channel_key` instead of `.in("channel", ['lark','web'])`, which today drops every web conversation; `:108`'s `tool_calls` query gains `.eq('assistant_key', key)` — until Step 11 it had nothing to filter on, and was rendering the whole deployment's traces as MIRA's.
**Proof:** the page's 30-day question count now equals `select count(*) from ai_conversations where assistant_key='mira' and created_at > now() - interval '30 days';`. Today it is short by every `web_ui` row.

*Also in this phase, cheap and independent:* `access_refusals(id, occurred_at, assistant_key, channel_key, principal_kind, external_id, employee_id, reason, detail)` written at the three refusal returns in `ask/route.ts` (`:101-109`, `:136-138`), with `/admin/activity/refusals` reading the union of it and `lark_events` for one release. That screen currently claims to show "every request the access rules turned away" and is blind to one of the two live channels. And stamp eval runs with `source='eval'` so their ~$0.41/run reaches the spend cap while staying out of adoption figures.

---

## PHASE 2 — Make the channel row load-bearing (Steps 14–16)

### Step 14. Resolve the channel instead of deriving it
**Change:** at the top of `POST /api/brain/ask`, resolve the channel from the `channels` table by `(assistant_key, kind)`, with the **kind derived from the entry point** — the web route knows it is web, the Lark webhook knows it is Lark — replacing the ternary at `:93`. Unknown channel is a 400, never a null. Refuse when `channels.status <> 'active'` or `assistants.status <> 'active'`, with distinct reasons. Seed the `api` channel row per assistant: 379 of 439 live conversations are `api` and no assistant has a row for it, though `0029:155`'s CHECK permits the kind.
**Why safe:** the two live channel keys are unchanged; the only new outcome is a refusal on a paused row, which nothing sets today.
**Revert:** revert; the seeded row is inert without the reader.
**Proof:** set `mira-web` to `paused` in SQL, ask from the browser → refusal naming the web channel; ask the same question in Lark → answered. Set back to `active`. This is the acceptance test the console's badge has been implying since `0029`.

### Step 15. The three seeded `config` keys get readers
**Change:** the Lark webhook reads `dm_policy`, `reply_in_thread` and `acknowledge_receipt` from `channels.config`, with `settingOrEnv("MIRA_DM_ALLOWED_OPEN_IDS")` retained as the fallback for one release so the flip is visible in logs. Type `config` as a discriminated union per `kind` on read.
**Rule to adopt with it:** a key enters `channels.config` only in the change that adds its reader. Three keys are already seeded with none; wire those three, add none.
**Proof:** move one open_id out of the env var and into `config.dm_policy`, DM the bot from that account, get answered; remove it, DM again, get refused.

### Step 16. Formatting becomes channel-owned — renderer first
**Order matters, or web output breaks.**
1. Extend `chat.tsx:273-292` (`Markdown`) to render `|` tables and `##` headings. Verify by rendering the page, not by reading the diff.
2. Copy the FORMATTING block out of `reasoner.ts:41-46` into `channels.config.formatting` for **both** rows with today's Lark text in both, and append it at request time exactly the way `escalationPromptBlock` is appended at `ask/route.ts:253-254`. Behaviour is byte-identical — that is the point.
3. Only then relax `mira-web`'s block to permit tables.

**Proof:** step 2 — `npm run eval:v1` 9/9 and answers unchanged word-for-word. Step 3 — ask "which maintenance plans expire next month" in the browser and get a table; ask the same in Lark and get bullets.

---

## PHASE 3 — Addressability (Steps 17–19)

Do not start this before Step 14: the assistant should come from the resolved channel row, not from a second caller-supplied string.

### Step 17. `answerQuestion` takes an options object
**Change:** replace the seven positional parameters (`reasoner.ts:135-180`, called at `ask/route.ts:282-291` with `undefined` as a positional placeholder) with one object. `trace.ts:186-188` already records that this signature blocked an intended change once.
**Proof:** `npm run verify`; `npm run eval:v1` 9/9 with identical answers.

### Step 18. The agent becomes a parameter
**Change, all in one commit because they are unsafe apart:**
- `assistantKey?: string` on `AskRequestBody`, defaulting to `"mira"`, resolved once and threaded through the nine literals in `ask/route.ts` (`:93, :130, :172, :226, :227, :239, :253, :261`) and the seven in the Lark webhook (`:481, :512, :718, :728, :739, :745, :786`), which should send its own channel's assistant key.
- `SYSTEM_PROMPT` becomes `buildFloorPrompt({ name, description })`, so a NULL row does not hand a second agent MIRA's identity (`assistant-config.ts:58`). The floor stays in git — that arrangement is correct and is what production runs.
- `IDENTITY_PATTERNS` (`introduction.ts:97-108`) built from the agent's name at request time.
- `name` added to the limits select (`limits.ts:47-48`) and interpolated at `:102` — correcting the prior plan, which said the name was already in hand.
- `chat.tsx:21` typed `role: "you" | "assistant"` with the display name passed in.

**Why safe:** the default keeps Lark, n8n, the eval CLI and the benchmark scripts byte-identical.
**Revert:** revert; no schema change.
**Proof:** `grep -o '"mira[a-z-]*"' apps/web/app/api/brain/ask/route.ts | wc -l` → 0. Create `tira` in the console with its own prompt and introduction; `POST /api/brain/ask` with `assistantKey: "tira"` and the service token; the answer uses TIRA's prompt and `select assistant_key from ai_conversations order by created_at desc limit 1;` returns `tira`. Ask MIRA the same question from Lark and get MIRA's answer.

### Step 19. `role_assistants` starts gating
**Change:** a sibling SQL function `employee_can_use_assistant(p_employee_id, p_assistant_key)` with the same super-admin exemption shape as `0029:356-360`, called from `resolveIdentity` once `assistantKey` exists, returning the already-declared-and-never-assigned `no_channel_access` (`access.ts:44`). Delete the auto-grant at `api/admin/roles/route.ts:131` and make role→assistant an explicit choice on the role form.
**Why strictly after Step 18:** enforcing a per-assistant grant while the route hardcodes one assistant adds a query per question and changes no outcome.
**Proof:** revoke `mira` from the `viewer` role, ask as a viewer, get a refusal whose reason is `no_channel_access`, and confirm a row in `access_refusals`. Restore the grant, ask again, answered.

---

## PHASE 4 — The Reasoner seam (Steps 20–22)

**This is the only genuinely new abstraction in the plan, and it has a deadline: it must land before Dify stands up (ROADMAP §3.3.3, blocked on §3.1).** Retrofitting it after Dify is answering real questions means changing a live path.

### Step 20. Extract the interface from the one working implementation
**Change:** `interface Reasoner { key; guarantees: { tools, redaction, trace, usage, promptVersions }; run(spec: AgentSpec, question, ctx): Promise<ReasonResult> }` where `AgentSpec = { assistantKey, systemPrompt, tools, capabilities, tier }`. `answerQuestion` becomes `DirectReasoner` essentially unchanged — it is already a pure function of its inputs, which is why this is days and not weeks. The 45 inline lines at `ask/route.ts:174-218` become `DifyReasoner`, and **it refuses loudly when it cannot honour the spec** rather than answering under a different prompt.
**Why safe:** `direct` is the live value; the move is mechanical.
**Revert:** revert; `BRAIN_REASONER` still resolves to `direct`.
**Proof:** `npm run eval:v1` 9/9 and `npm run eval:money` pass, answers unchanged. Then select `dify` in the Settings screen with Dify unconfigured and confirm the refusal names the guarantee it cannot provide, before any outbound call. Set back to `direct`.

### Step 21. The second CI assertion
**Change:** every value in `settings.allowed_values` for `BRAIN_REASONER` must resolve to a registered `Reasoner`, and every registered `Reasoner` must appear in that array. One check, both directions of drift.
**Proof:** add a bogus value to the array locally, run `npm run verify`, watch it fail.

### Step 22. Reasoner choice becomes per-agent, and calls get a deadline
**Change:** `assistants.reasoner_key text` (nullable = platform default), read from the assistant row already being fetched for `model_routing` at `ask/route.ts:258-262`. The global setting stays as the deployment-wide rollback lever `ROADMAP.md:1583` asks for. Separately: a `deadlineMs` on `LlmChatOptions` derived from one per-request budget, checked before each attempt — today `grep -rn "AbortSignal\|AbortController" apps/web` returns zero hits and a question can make up to 18 unbounded provider requests (6 rounds × 3 attempts) under a single 120s platform kill.
**Proof:** `select reasoner_key from ai_conversations order by created_at desc limit 1;` → `direct`. Set `assistants.reasoner_key='dify'` for a throwaway assistant only, ask as MIRA, still direct. For the deadline: point `MOONSHOT_BASE_URL` at a black-hole endpoint locally and confirm the route returns a named timeout well inside 120s rather than being killed with no conversation row.

---

## PHASE 5 — Provider separation, executed (Steps 23–25)

### Step 23. Model identity becomes `(provider, model)`
**Change:** `alter table models add constraint models_provider_model_uniq unique (provider_key, model_id);` — safe today, two rows, no collisions. Defer the key rename until a registration is actually blocked.
**Proof:** attempt to insert a duplicate `(moonshot, kimi-k3)` and get 23505 with the right message from Step 5.

### Step 24. `provider_key` starts choosing the adapter
**Change:** `getProvider(providerKey)` memoised per key; move model selection out of the adapter so `pickModel(tier)` is called by the caller and both `modelId` **and** `providerKey` travel down. Today `registry.ts:145` loads `providerKey` on every request and `moonshot.ts:152` discards it, so a row keyed `anthropic` would be POSTed to `api.moonshot.ai`. This is the one decorative column that is *armed*.
**Proof:** register a model with `provider_key='anthropic'`, `tier='strong'`, `fallback_order=1`; ask a hard question; expect an explicit "no adapter for provider anthropic" refusal, not a vendor 404. Delete the row.

### Step 25. Two model capabilities, each with a reader in the same commit
**Change:** `models.supports_tools boolean not null default true` (checked in resolution; refuse to route a tools-required request to a model without it) and `models.reasoning_style text check (in ('none','separate_channel','inline'))` (read by `router.ts` to size the classifier cap — the `512` at `:136` exists because of one model's reasoning behaviour). Plus `models.cooldown_seconds` passed at `moonshot.ts:233`, which today can only ever be the 30s default. Extend `add_model` and the console form in the same change, or the defaults quietly become wrong. Render `context_tokens` or annotate it `-- not yet read`.
**Discipline that keeps this from becoming instance #7:** a capability column ships in the commit that adds the code refusing a request because of it. `supports_tools` passes that test. `vision`, `structured_output` and `streaming` do not — no image path, no JSON-mode call, streaming recorded as considered and not built.
**Proof:** set `supports_tools=false` on the medium model, ask any question, get the named refusal; set it back.

---

# K. IMPLEMENTATION ROADMAP

**Assumptions behind the estimates:** one developer; no test suite exists, so every step carries manual or eval-script verification (this is roughly 30% of each estimate and is not padding); Supabase migrations applied by the existing process; Vercel deploy per step.

| Phase | Contains | Days | Depends on | Independently useful because… |
|---|---|---|---|---|
| **0. Corrections** | Steps 1–8 | **1.5** | nothing | Eight live defects gone, including one screen that can show a security control as the inverse of reality. |
| **1. Ledger & the missing tool** | Steps 9–13 + `access_refusals` + eval cost stamping | **2.5** | 0 (loosely) | Every per-assistant, per-tier, per-channel number becomes answerable; two screens stop reporting wrong figures; the fifth declared-but-unwired instance is caught by CI, not by the next audit. |
| **2. Channels load-bearing** | Steps 14–16 | **3.0** | 1 (for measurement) | `paused` actually pauses; web answers can use tables; three seeded config keys get readers. |
| **3. Addressability** | Steps 17–19 | **3.5** | 2 (channel resolves the assistant) | A second agent becomes reachable, with its own prompt and its own reachability rules. Roadmap 9.4.2 becomes true. |
| **4. Reasoner seam** | Steps 20–22 | **3.0** | 3 (spec needs a real assistant key) | Dify can be stood up without silently replacing MIRA. **Hard deadline: before §3.3.3.** |
| **5. Provider executed** | Steps 23–25 | **2.5** | 4 (selection moves above the reasoner) | A second vendor becomes registerable without a code change per model; two live-but-hardcoded model capabilities get columns. |
| | **Total** | **16 days ≈ 3.2 working weeks** | | |

**Critical path:** 1 → 2 → 3 → 4. Phase 0 and the `access_refusals` half of Phase 1 can be done by anyone, any time, in any order.

**If only five days are available:** Phase 0 (1.5) + Steps 9–13 (2.5) + Step 20's interface extraction alone (1.0). That closes every live defect, installs the two CI assertions, and puts the Dify seam in place before it is needed. Addressability can wait for a second agent with a business reason; the seam cannot wait for Dify.

## Deferred, with the trigger stated

| Work | Trigger | Est. |
|---|---|---|
| `employee_identities(employee_id, channel_kind, external_id)` | a third channel kind **or a second Lark bot** is registered — open_ids are per-app (`0029:270`) | 2 d |
| `lark_events` → `channel_events`, `assistant_chats.channel_key`, `added_by_open_id` → `added_by_external_id` | same trigger; one migration, same day | 2 d |
| `ChannelAdapter` extraction from the 871-line webhook | a second channel kind is chosen with a business reason | 5–8 d |
| Per-agent model binding (FK to a named policy, and drop `model_profile`) | two agents genuinely need different models | 2 d |
| Per-agent eval question sets | a second agent has a prompt somebody intends to edit | 1.5 d |
| `knowledge_documents.audience` + `search_knowledge(..., p_assistant_key)` | **before the SOP ingest, not after** — check whether task #60 already fired; if so this is already late and retro-classification is manual work that grows with the corpus | 1 d |

Three de-duplications inside the Lark webhook do **not** wait for a second channel, because each has a named victim: Step 1 (done in Phase 0); moving `syncOneUser` to **`lib/directory/sync-one.mjs`** — `.mjs`, not `.ts`, because `.github/workflows/sync-users.yml:67` runs plain Node with no transpile step, which is the constraint `lib/integrations/lark.ts:488-495` is actually describing — imported by both the webhook and `scripts/sync-lark-users.mjs`, picking up the three rules the webhook is missing (`active_locked`, `isExternalDomain` suspension, email-match); and reading the three `channels.config` keys (Step 15). Half a day.

---

# THE TEN SCENARIOS

| # | Scenario | Works today | What breaks (shortest true statement) | Works after | Effort |
|---|---|---|---|---|---|
| 1 | Add GPT as a new Model | **No** | `provider_key` is loaded and discarded; the Moonshot adapter POSTs any registered model id to `api.moonshot.ai`. No `add_provider` action exists; `BRAIN_LLM_PROVIDER`'s allowed values reject `openai`. | Yes | Phase 5 + ~1 d for the adapter |
| 2 | Add a new Agent | **No** | The console creates it and no request can name it — nine `"mira"` literals in one route. Worse: a NULL prompt row returns MIRA's identity, so TIRA would answer as MIRA. | Yes | Phase 3 (3.5 d) |
| 3 | Add a new Reasoner | **No** | There is no interface. It is a third `else if` plus a migration to a settings array — and nothing would fail if it enforced no tool gating, no redaction, no tracing and reported no usage. | Yes | Phase 4 (3 d) |
| 4 | Move MIRA from Direct to Dify | **No** | The flip does not move MIRA, it replaces her: no prompt, no tools, no capabilities, no assistant key cross the boundary. Spend cap silently reads $0.00 forever; the only surviving MIRA is the canned "who are you" script. | Yes | Phase 4 + spec forwarding (~1 d) |
| 5 | Add WhatsApp as a Channel | **No** | Channel ternary yields null; `channels.kind` CHECK rejects it; no column holds a phone number; and MIRA's shared prompt carries Lark's formatting rules. | Partly | Phases 2–3 + deferred identity/events work (≈6 d) |
| 6 | Second Agent on the SAME Lark channel | **No** | One Lark app per deployment by construction: module-level token cache, one verification token, one memoised bot open_id. Schema is fine; credentials and six literals are not. | Partly — and sharing one bot should be ruled out; two bots, two channels | Phase 3 + per-channel credentials (≈3 d, triggered) |
| 7 | Two Agents on different Reasoners | **No** | Not expressible: `BRAIN_REASONER` is one flat settings key, `assistants` has no reasoner column. | Yes | Phase 4, Step 22 |
| 8 | Two Agents on different Models | **No** | `model_profile` is dead; resolution is agent-blind end to end; and `unique (tier, fallback_order)` makes the chain globally unique, so two agents *cannot* each have a first choice. | Yes | Deferred per-agent binding (2 d), after Phase 1's ledger makes it measurable |
| 9 | Direct reasoner routing + fallback without affecting Dify | **Partly** | It works and does not affect Dify — but only because they are mutually exclusive at runtime. Routing and fallback are invisible after the fact, and the classifier's own tokens are missing from the quota that governs its model's failover. | Yes | Phase 1 (ledger) + classifier usage (0.5 d) |
| 10 | Dify handles routing/fallback internally — avoid duplicating settings | **Partly** | Zero duplication of *settings*, because the platform contributes nothing — and the Models screen still presents Kimi rows while the live model is pinned in a YAML the console cannot see. Also: Dify pins one model per app, so it has no tier routing either. | Yes | Phase 4 + `ownsModelPolicy` disclosure (0.5 d) |

---

# WHAT NOT TO BUILD

Each of these is a real finding whose obvious fix is larger than the problem. The reason matters more than the rule.

1. **No `ChannelAdapter` interface, plugin registry, or `channel_adapters` table.** Designed from one instance it will encode Lark's assumptions as the contract — header token vs HMAC, no handshake vs GET challenge, entity offsets vs id equality. The prior plan's deferral is right and stands. What is *not* deferred is the three de-duplications above, which need no second channel to justify them.
2. **No `AgentRequest` envelope with speculative fields.** Include only what a live channel populates. Specifically: drop `requestId` (Lark idempotency is already solved by the primary-key insert; an unread field is exactly the pattern this codebase has failed at five times), drop `"whatsapp"` from a principal enum that would contradict the `channels.kind` CHECK, and **do not collapse `employeeEmail` + `employeeExternalId` into one `externalId`** — `access.ts:132-156` deliberately tries open_id then falls back to email so staff whose Lark address differs from their sign-in still resolve. One field cannot express that. The proportionate change is ~15 lines: a validated `channels` lookup plus `assistantKey`.
3. **No `employee_identities` table yet.** It is the right shape at the wrong time. Shipped today it produces a table with exactly one populated `channel_kind`, a mirror trigger keeping two copies of a single-valued fact in sync, and six readers still reading the old column — a table that *can* express multi-channel identity while nothing reads it. That is the `model_profile` failure at schema scale. Deferring costs nothing: the later backfill is one `insert … select` from one column.
4. **No `reasoners` table with a `settings jsonb`, and no plugin registry.** The defensible minimum is the `AgentSpec` type, the `guarantees` block, and a refusal in the Dify branch. A settings bag nobody reads would be `model_profile` at screen scale.
5. **No model-policy enum (`fixed | primary_fallback | cost_optimised | capability_based`) with a settings blob.** Three of those four already exist and work — `models.fallback_order` is primary+fallback, `router.ts`'s map is cost-optimised, `TIER_MODELS` is fixed. The fourth, capability-based, has no data to route on. Bind the agent to the chain that works; add a policy vocabulary when two agents actually need different ones.
6. **No `assistant_models` per-agent chain today.** With one agent it is four rows duplicating four rows.
7. **No seven-column model capability matrix.** Two capabilities are load-bearing right now; add those two. `vision`, `structured_output` and `streaming` have no caller and no data path.
8. **Do not move refusal copy into `message_templates`.** `0063` excludes it deliberately and the reasoning is a security property: an editable refusal is a refusal that can be softened. A shared constants module keeps the property and removes the divergence. Only the greeting and the receipt line are eligible.
9. **Do not make `ESCALATION`, the backoff curve, `MAX_ATTEMPTS` or the registry TTL configurable.** Their current values are reasoned about in comments; turning them into rows loses the reasoning and gains nothing, because nobody has asked to change them. Disclose them read-only. (The three latency levers — `MAX_TOOL_ROUNDS`, the answer token cap, the classifier cap — are the narrow exception, because §6.16 is scheduled work that needs them.)
10. **No retry-policy abstraction, circuit breaker, or configurable backoff.** One `deadlineMs` and one check before each attempt. The principle to write down instead: *retry belongs at the model-call boundary and nowhere else* — so when Dify lands, no Brain-side retry is wrapped around it.
11. **No durable outbox or retry queue for conversation logging.** One retry and an honest `recorded: false` is proportionate at this volume.
12. **No generic `events` table with a jsonb payload for refusals.** Typed columns, one row per refusal, four reasons. A jsonb log is how a refusal ledger becomes unqueryable.
13. **Do not widen `channels.kind` on its own.** It is the cheapest-looking item on the whole list and shipping it alone creates a false "multi-channel is done" signal for a column nothing reads — which is precisely how 9.4.2 got marked green.
14. **Do not rename the tiers.** `cheap/medium/strong` is in a SQL CHECK, nine TypeScript sites and the console. The measured problem (the cheap model is also the *faster* one, 28.2s vs 31.9s on identical questions) is fixed by ordering on the benchmark data that `0059` already records, not by new vocabulary.
15. **No automatic benchmark-driven model promotion.** Nine scenarios with a 21.9s–39.5s spread on identical input is far too small a sample. Surface the evidence beside the control — already done — and leave the decision with a person.
16. **No `/admin/channels` screen of editable `config` fields.** A key enters `config` only with its reader.
17. **Do not rewrite `employee_capabilities` to return permissions.** Eleven permissions for one assistant with nine tools is a taxonomy with no consumer. Rename the column to say what is enforced instead.
18. **No per-document knowledge ACLs.** One `audience` column with a default, filtered inside the single SQL function both readers already share.

---

# VERDICT

**The architecture is fundamentally sound and needs wiring, not restructuring — with one exception: the Reasoner boundary, which does not exist and must be built, and which has a deadline set by Dify standing up.**

Here is the justification, in the shape of his own model.

**The layer model he states is already the schema, and it is right.** `assistants` → `channels` as parent/child (`0029:136-179`); tools registered per assistant; escalation routes per assistant appended at request time rather than baked into a prompt; capability resolution in one SQL function with deny-beats-grant; a tier chain with `fallback_order`, quota and cooldown that is genuinely read on the request path. Five of the six per-agent functions below the entry point — `getAssistantConfig`, `allowedToolNames`, `getPromptVersion`, `getEscalationRoutes`, `checkLimits` — already take an assistant key and filter on it, and `getPromptVersion` even refuses a version belonging to another assistant. That is why Step 18 is substitution rather than redesign: the parameterisation was done everywhere except at the door.

**The defect is a single unparameterised entry point plus a set of columns with no readers.** Counted across this audit: roughly two-thirds of the findings are "give this existing column a reader" or "delete this constant and pass the value that is already in scope". Nine `"mira"` literals in one file, seven in another. `channels.status`, `channels.config`, `role_assistants`, `assistant_sources`, `models.provider_key`, `model_providers.base_url/api_key_env/status`, `models.context_tokens`, `employee_adjustments.channel_key`, `message_templates.channel`, `ai_conversations.confidence` — every one is a table that *can* express X sitting next to code that does not do X. None of them is evidence of a wrong model. They are evidence of a process gap: **the recurring failure is not architectural, it is that nothing fails when a declaration is not wired.** That is why the two CI assertions (Steps 10 and 21) are the highest value-per-hour items in this document, above any single fix. Four audits and considerable vigilance caught none of these five instances; a build check catches the sixth for free.

**The one place the model genuinely is not implemented is the Reasoner.** There is no `Reasoner` type anywhere in the repo. Selection is `settingOrEnv("BRAIN_REASONER")` and an if/else inside an HTTP handler; the two arms are not peers and share no shape. The consequence is exactly the inversion he named: today the Reasoner is a replaceable **Agent**, not a replaceable execution mechanism. One global dropdown swaps identity, prompt, model, tool surface and authorization at once, for every assistant simultaneously, because the Dify call takes no agent as input — and the only surviving fragment of MIRA after the flip is her canned "who are you" script. Under that flip the spend cap reads $0.00 and reports all-clear forever, which is worse than having no cap, because the number on the screen looks authoritative. This is not wiring. It is a missing boundary, and it is three days of work that must happen before §3.3.3.

**His two direct questions, answered from the code.**

*Should Provider be separated from Model?* It already is — in the schema. `models.provider_key` exists, is selected on every request, is attached to the entry, and is read by nothing; the adapter is chosen by an unrelated global. So the separation is half-built and the half that exists is the half nothing reads. Register an Anthropic-keyed model with a tier today and its id is POSTed to `api.moonshot.ai`. The fix is to read the column that is already there (Step 24), not to add a layer.

*Does a Model Policy abstraction beat a plain Agent → Model column?* Yes, and three of the four policy kinds already exist and work — primary+fallback is `fallback_order` plus the escalation map, cost-optimised is the classifier (whose `simple → cheap` mapping is measured, 9/9 and 5.3× cheaper, not assumed), fixed is the `TIER_MODELS` floor. Capability-based has no data, no consumer and no caller. So what the Agent needs is a **binding to mechanisms that already work**, not a fifth mechanism. A `policy_type` enum with a `settings jsonb` would be an abstraction over three working things and one imaginary one.

**And the Dify question, plainly.** Dify is not the foundation today, and one decision in this codebase is the reason: `/api/knowledge/retrieval` serves Dify's own contract *from Supabase*, so the corpus never moves and swapping Dify out costs a config change. That is the correct way to depend on a vendor and it should be preserved exactly. The inline branch in the ask route is the mechanism by which the opposite would happen — not because Dify is used, but because the branch hands it everything and asks nothing back. Fix the seam before the vendor arrives, and Dify stays one implementation behind an interface, which is what he asked for.

**One honest caveat against my own recommendation.** Addressability (Phase 3) is the finding that reads most urgent and is the least urgent *operationally*: nobody is being harmed today by a second agent being unreachable, whereas the paused-channel badge, the DM-policy inversion, the unreachable `website_360`, and the eval gate scoring a tool surface production does not have are all wrong right now, with one assistant, for 126 people. Order the work by what is wrong today, which is what Phases 0–2 do — and note that Phase 3 is only safe *after* Phase 2, because an addressable second agent with no `role_assistants` enforcement and a MIRA-named prompt floor is worse than an unaddressable one.

---

# WHAT HAPPENS TO `docs/ROADMAP.md`

## Where this work goes

**Create `## 15. Agent / Channel / Reasoner / Model platform`, appended after §14.** The prior plan proposed §13; **that number is now taken** — §13 is "Money redaction leaked through the byType buckets" (✅ 2026-08-18) and §14 is the domain spine. Every "§13" cross-reference inside `docs/MULTI_ASSISTANT_PLAN.md` is therefore stale and should be rewritten to §15 in the same edit. The placement argument still holds: appending renumbers nothing, and §10–§12 are already cross-cutting rather than chronological. The rejected alternative also still holds — do **not** file it under §9 "The other Brains", which opens "deliberately deferred until Maintenance is proven"; roughly half of this work is defects that are wrong today with one assistant, and filing live defects under a deferred heading is how they stop getting done.

Suggested internal numbering, mapping one-to-one onto the phases above:
- **15.1** Ledger and refusal record (Steps 9–13) — unblocks §2.4.6 entirely
- **15.2** Channels made load-bearing (Steps 14–16)
- **15.3** Assistant addressability (Steps 17–19) — the real §9.4.2
- **15.4** The Reasoner seam and its disclosure (Steps 20–22) — precondition of §3.3.6
- **15.5** Provider executed and model capabilities (Steps 23–25)
- **15.6** Deferred, with triggers stated

## Lines that are wrong today and must change

| Line | Status now | Correction |
|---|---|---|
| **§9.4.2** `✅ Assistant/channel model that generalises (0029)` | **False** | → `🔨 Schema generalises; the request path does not — nine "mira" literals in ask/route.ts, seven in the Lark webhook. See §15.3.` This is the single most misleading line in the document and the third confirmed instance of the recurring failure. |
| **§2.6.3** `One active model per tier is a partial unique index` | **Factually false since `0045:57` dropped that index** | → the tier is an ordered chain; positions within a tier are unique. The same false rule is in the console copy and in two 23505 error messages that send an administrator to un-route a working model (Step 5). |
| **§2.4.3.3** `DM policy shown, read from where it lives` | **False** | The page reads `process.env` only, while enforcement reads settings-then-env — so it can render "open" while an allowlist is live. Fixed by Step 7; the line becomes true afterwards. |
| **§2.4.7.1** `Create an assistant from the UI — proven with no code change` | **Misleading** | True of the console, false end to end: `tira` was created and could not be addressed by any request. → `✅ console; ⬜ reachable — see §15.3`. |
| **§2.4.3.2** `⬜ Enable/disable a channel` | **Understated** | The column exists and is rendered as an enforcement badge; setting it changes nothing. Note that the control is currently a claim, and that Step 14 makes it real. |
| **§10.2.4** `spend_cap_usd exists and is unused` | **Stale, and now understates the risk** | It is enforced on the direct path and *structurally unenforceable* under Dify, where every row is unpriced and the cap reads $0.00 of $X forever. |
| **§2.6.4** `⬜ Per-assistant profile (model_profile exists, still null globally)` | **Points at a dead column** | → delete `model_profile`; per-agent binding is an FK to a chain, not this column. Otherwise the next implementer builds against it. |
| **§3.3.6** `Decide whether Dify replaces the direct reasoner or sits beside it` | **Now has a technical precondition** | Add: blocked on §15.4. Deciding this before the seam exists means deciding it inside a branch that drops six guarantees silently. |
| **§2.4.6** (Activity: per-assistant questions, refusals, failures, cost, quality) | **Unbuildable as written** | Every item needs `assistant_key` on `ai_conversations` and `tool_calls`. Mark blocked on §15.1. |
| **§0 "What each blocked item holds up"** | **Missing a row** | §9 Web / Sales / Digital Marketing Brains waits on §15.3 as well as on Maintenance being proven. |
| **§6.16 (latency)** | **Missing its largest finding** | No outbound call anywhere carries a timeout; a question can make up to 18 unbounded provider requests under one 120s platform kill, and the kill writes no conversation row. Add it, and note that the three levers §6.16 needs (`MAX_TOOL_ROUNDS`, the answer token cap, the classifier cap) need layer assignment in §15.4 first — three of the five constants the prior plan proposed moving are provider-layer, not reasoner-layer, and putting them on a Reasoners page would hardcode the wrong ownership into a screen. |
| **§2.4.1.6 / §6.15.2** (the eval gate) | **Overstated** | It is scored against all nine tools including one production cannot reach, it records no cost or trace, and it always runs the direct reasoner regardless of which one is live. Note all three; Step 9 plus the eval tool-surface fix closes the first two. |
| **§2.6.9** (PDPA / MiniMax) | **Still open, now load-bearing** | It is the only live caller for a cross-provider escalation veto. If the answer is "MiniMax is out entirely", delete the veto from the plan; while it is open, `ESCALATION` is a data-residency decision sitting in a compile-time constant. |
| **§2.6.8** (benchmark providers) | **Fine, with a note** | The benchmark harness cannot run against an unrouted model, which is exactly the state a candidate provider is in. Worth recording before §2.6.8 is attempted. |

## What stays exactly as it is

§2.6.10/2.6.11/2.6.12 (quotas, failover-on-busy, cached-input pricing), §3.3.1/3.3.2 (the retrieval endpoint), §1.x (access and identity), §6.14 (cost orchestration) and §13 (money redaction) are all accurate. The models registry, the retrieval endpoint, `employee_capabilities`, the built-in-as-floor arrangement and the `promptVersionId`-is-an-id property are the load-bearing correct decisions in this codebase, and every step above is written to leave them intact.