# §13 — Multi-assistant platform: implementation plan

Verified against the working tree before writing. Where the audit's line numbers had drifted I re-grepped; see the note at the end.

---

## 1. The three questions, answered first

### Q1. A Reasoners page with settings inside it, now?

**Yes, but not the page you are describing, and the settings must move before the page exists.**

Judged on content rather than instance count, there is one item that justifies the page on its own and it does not depend on a second reasoner ever existing: **nothing tells an administrator what flipping `BRAIN_REASONER` to `dify` turns off.** That flip is one dropdown on a screen that says changes take effect within thirty seconds on every channel, it is live for 126 people, and it silently drops tool gating, money redaction, tool tracing and cost accounting. That disclosure is not a nice-to-have, it is the missing half of a control that already ships.

The second item is where reasoner values come from. Today `MAX_TOOL_ROUNDS = 6` (`apps/web/lib/brain/reasoner.ts:57`), the answer token cap (`options.maxTokens ?? 4096`, `apps/web/lib/brain/llm/moonshot.ts:172`, never passed by the reasoner), and the classifier's `maxTokens: 512` (`apps/web/lib/brain/router.ts:136`) are the three levers on a measured p90 of 38s, and all three need a git push.

**The trap, and the condition I would put on building it:** a Reasoners page backed by a `reasoners` table with a `settings jsonb` column that the reasoner never reads is `model_profile` at screen scale. So the rule for this page is: **every value on it is either editable and read on the request path, or explicitly labelled code-only with the reason printed next to it.** No third category. Move the constants through `apps/web/lib/settings.ts`'s existing database → environment → default resolution first (Phase B1), then render (B2). If B1 slips, B2 ships as a pure disclosure page with zero editable fields, which is still worth having.

### Q2. Per-assistant model selection and per-assistant channels, now?

**Per-assistant model selection: no, the feature. Yes, its precondition, and it is worth doing anyway.**

The feature has no consumer today, and the column an implementer would reach for is a confirmed dead one. Worse, you cannot currently *prove* a per-assistant model change did anything: `ai_conversations` records no assistant and no tier, and `TIER_MODELS` maps medium and strong to the same `kimi-k3`, so medium and strong questions are literally indistinguishable in the database. Build the ledger now (A1). It pays for itself immediately on your own START HERE list, because #79, #83, #85 and #86 are all latency and cost work that currently has no per-tier record to measure against. Build the selection when a second assistant is scheduled, and build it as `assistant_models(assistant_key, tier, model_id, fallback_order)`, shaped like the `models` chain that already demonstrably works, not as a jsonb profile blob.

**Per-assistant channels: partly now, and the part that is now is a live defect rather than a future feature.**

The `channels` row must become load-bearing now, because three things are wrong today with one assistant:

- The web channel is served Lark's formatting rules. `reasoner.ts:41-46` tells the model never to use markdown tables because Lark renders them as pipes, and `app/chat.tsx:174` renders markdown fine. Web answers are degraded right now for a constraint that does not apply to them.
- `channels.status` and `assistants.status` are never read on the request path. Pause does not pause. That is an incident control that does not exist, today, with one assistant.
- `channels.config` was seeded with `dm_policy`, `reply_in_thread` and `acknowledge_receipt` and has no reader; the live policy is `MIRA_DM_ALLOWED_OPEN_IDS`, an assistant-prefixed global.

The per-channel-**kind** work (adapters, a second Lark app, `channel_events`) is genuinely deferrable and should be deferred. See §6.

### Q3. Is this future-proof, or will it need another restructure?

**The schema will not need restructuring. The code needs exactly one restructure, and you should not do it yet.**

The schema decisions were made well and they hold: assistants → channels as parent/child, `assistant_chats` keyed `(assistant_key, chat_id)`, `escalation_routes` per assistant, `employee_adjustments.channel_key` nullable, capabilities resolved in one SQL function. Adding TINA is rows, not migrations. That part of the 2026-08 design is sound and should not be re-litigated.

Three qualifications, in order of how much they will cost if ignored:

1. **`ai_conversations` has no assistant and no channel foreign key, and that is real schema debt.** It is cheap now (432 rows) and expensive later. Every per-assistant number in the system, cost, rating, latency, spend cap, is inferred from a free-text `channel` string that already disagrees with `channels.kind` on one of three values. Fix it in the next week, not in the week a second assistant arrives.
2. **`lark_events` is holding production idempotency state under a Lark-shaped primary key.** Renaming it to `channel_events` with a composite `(channel_key, external_event_id)` key gets harder every week it accumulates rows, and it is the table whose failure mode is silently dropping a real message as a duplicate. Not urgent, but do not let it become a five-year-old table.
3. **The one code restructure is the `ChannelAdapter` extraction out of the 871-line Lark webhook.** It is unavoidable and it is correct to postpone it. You cannot design that interface from zero instances; you can design it well from one working implementation plus one concrete chosen target. Doing it speculatively now produces an abstraction shaped by guesses about Telegram.

Everything else on the list is threading a variable through code that is already parameterised. `allowedToolNames`, `getAssistantConfig`, `getPromptVersion` and `getEscalationRoutes` all already take an assistant key and filter by it correctly. That is why Phase C is two days and not two weeks.

---

## 2. Where this goes in the roadmap

**Proposal: a new `## 13. Multi-assistant platform`, placed after §12, at the end of the file.**

Rationale for the position: appending renumbers nothing, and §10 (cost), §11 (adoption) and §12 (rules) are already cross-cutting rather than chronological, so a platform section at the tail is consistent with how the document is used.

**Rejected alternative: `§9.5` under "The other Brains".** §9 opens with *"Deliberately deferred until Maintenance is proven"*. Filing this there would inherit that deferral, and roughly half of §13 is defects that are wrong today with one assistant. Filing live defects under a deliberately-deferred heading is how they stop getting done.

Three small edits into existing text, which are part of the deliverable and not optional:

| Where | Edit |
|---|---|
| `§9.4.2` | `✅ Assistant/channel model that generalises (0029)` → `🔨 Schema generalises; the request path does not. Nine hardcoded "mira" literals in ask/route.ts, seven in the Lark webhook. See §13.` This is the third confirmed instance of the recurring failure and leaving it green is the single most misleading line in the roadmap. |
| `§0 → "What each blocked item holds up"` | Add a row: `§9 Web / Sales / Digital Marketing Brains` waits on `§13.3` as well as on Maintenance being proven. |
| `§6` header | One line: reasoner-owned configuration and its disclosure live in §13.4, so §6's latency work has somewhere to put the levers it needs. |

Suggested internal numbering: 13.1 conversation ledger, 13.2 channels made load-bearing, 13.3 assistant addressability, 13.4 reasoner disclosure and configuration, 13.5 deferred, with triggers.

---

## 3. Every setting, its owning layer, and its actual status

Status vocabulary, used strictly:

- **Correct** — written where it belongs, read on the path it claims to govern.
- **Mis-scoped** — read, but the query is wider or narrower than the setting claims.
- **Decorative** — exists in schema and/or console; no reader on any path it claims to govern.
- **Hardcoded** — the value lives in code; the schema either does not exist or is not the live control.
- **Floor** — hardcoded on purpose, with the database path taking precedence. Correct as designed.

### Global catalogue (one value for the whole deployment)

| Setting | Lives at | Status | Action |
|---|---|---|---|
| `BRAIN_ACCESS_MODE` | `settings` → `access.ts:66` | Correct | none |
| `BRAIN_REASONER` | `settings` → `ask/route.ts:142` | Correct | disclose consequences (B2) |
| `BRAIN_LLM_PROVIDER` | `settings` → `llm/index.ts:24` | Correct | none |
| `BRAIN_MFA_REQUIRED` | `settings` (0066) → `requireAdmin()` | Correct | none |
| `models.fallback_order` / `quota_amount` / `quota_warn_pct` / `status` | `models` → `registry.ts:112-118` | Correct | none. This is the pattern everything else should copy |
| model prices | `models` → `computeCost` | Correct | none |
| `TIER_MODELS` | `moonshot.ts:50-58` | Floor | keep one provider-agnostic floor; do not write a second map in the Anthropic adapter |
| `ESCALATION` cross-tier map | `registry.ts:101-107` | Hardcoded, deliberate | do not move to config. Render read-only with the up-before-down rationale (B2) |
| 429 cooldown `30_000` | `registry.ts:77`, never passed at `moonshot.ts:233` | Hardcoded | add `models.cooldown_seconds` beside `quota_warn_pct` (B1) |
| registry snapshot TTL `60_000` | `registry.ts:51` | Hardcoded, fine | disclose read-only (B2) |
| `MAX_ATTEMPTS = 3`, backoff curve | `moonshot.ts:191`, `:21-22` | Hardcoded, fine | disclose read-only (B2) |
| Tier vocabulary `cheap/medium/strong` | four places: `registry.ts:35`, `types.ts:85`, `reasoner.ts:116`, `0038:52` | Hardcoded ×4 | import `Tier` from registry in the other two TS files (B1, 20 minutes) |
| `provider.modelFor(tier)` | `moonshot.ts:138` | Hardcoded, and **prices wrong rows** | delete from the interface; nothing else calls it (A4) |

### Assistant layer

| Setting | Lives at | Status | Action |
|---|---|---|---|
| `assistants.system_prompt` | → `getAssistantConfig` → `ask/route.ts:227` | Correct | none |
| `assistants.introduction` | → `ask/route.ts:172` | Correct | none |
| `assistants.model_routing` | → `ask/route.ts:258-263` | **Correct, and the counter-example** | none. This is what per-assistant config looks like when it is real |
| `assistant_tools` | → `allowedToolNames`, fails closed | Correct | add empty-set refusal (A3) |
| `assistant_prompt_versions` + `live_prompt_version_id` | 0036 / 0050, read at `:239` | Correct | preserve the id-not-text property through every refactor |
| `escalation_routes` | → `getEscalationRoutes` | Correct | none |
| `assistants.rate_limit_per_hour` | `limits.ts:46-50` reads per-assistant; `:60-66` counts globally | **Mis-scoped** | A1 |
| `assistants.spend_cap_usd` | cap per-assistant; spend summed across every row, `limits.ts:87-94` | **Mis-scoped** | A1 |
| `assistants.spend_cap_action` | same query | Mis-scoped by association | A1 |
| refusal text "MIRA has reached today's..." | `limits.ts:102` | Hardcoded name | take the name from the row already fetched at `:46` (A1) |
| `assistants.status` | written on create, read only for display | **Decorative** | enforce (A2) |
| `assistants.model_profile` | `0029:146`, three console reads, zero `lib/brain/` reads | **Decorative, confirmed** | stop rendering it now (B3); replace with `assistant_models` when triggered (C2) |
| `role_assistants` | `0029:184`, admin reads and writes only | **Decorative** | enforce in the resolver (C1) |
| `assistant_sources` | one read, `admin/assistants/[key]/page.tsx:60` | Display only | watch item for the CI assertion; no code change |
| `assistant_chats` | correct per assistant, always queried with `'mira'` | Correct schema, hardcoded caller | C1 for the literal; channel dimension deferred (D) |
| eval suite question set | `eval-suite.ts:171`, no assistant parameter | Hardcoded to MIRA | deferred (C3) |
| eval run tool surface | `admin/assistants/route.ts:279`, `allowedTools = undefined` | **Mis-scoped**, scores under a toolset the assistant will not have | C3 |
| `roles.max_approval_tier` | `0029:100`, zero readers anywhere | Decorative, honestly labelled as future | annotate; wire at the first write-capable tool |

### Reasoner layer

| Setting | Lives at | Status | Action |
|---|---|---|---|
| `SYSTEM_PROMPT` floor | `reasoner.ts:28` | Floor | keep. Also strip the Lark formatting block out of it (A2) |
| `MAX_TOOL_ROUNDS = 6` | `reasoner.ts:57` | Hardcoded | move through `settings.ts` (B1) |
| answer token cap `4096` | `moonshot.ts:172`, reasoner never passes one | Hardcoded, per-adapter | move through `settings.ts` (B1) |
| `CLASSIFIER_PROMPT` | `router.ts:27-37` | Hardcoded, **no version history, no eval gate** | B1 moves the numbers; state on the page that the prompt is deliberately code-only, or give it versions. Same blast radius as the answer prompt, different governance, currently no note saying so |
| classifier `maxTokens: 512` | `router.ts:136` | Hardcoded | B1 |
| classifier tier and fallback tier | `router.ts` | Hardcoded | B1 |
| which tier answered | never persisted, `console.log` at `ask/route.ts:279` | **Not recorded** | A1 |
| tier chosen by the route, not the reasoner | `ask/route.ts:263-279` | Misplaced ownership | fold into the options-object change at C1; do not add an eighth positional parameter |

### Channel layer

| Setting | Lives at | Status | Action |
|---|---|---|---|
| `employee_adjustments.channel_key` | read in SQL, `employee_capabilities` narrows correctly | Correct mechanism, **fed the wrong key** for any non-MIRA assistant by `ask/route.ts:93` | A2 |
| `channels.kind` | `0029:155` CHECK `('lark','web','api')`, no runtime reader | Decorative | A2 makes it load-bearing. Do **not** widen the CHECK on its own, see §5 |
| `channels.status` | display only | Decorative | enforce (A2) |
| `channels.config.dm_policy` | seeded `0029`, zero readers | Decorative | read it, `settingOrEnv` as fallback for one release (A2) |
| `channels.config.reply_in_thread` | hardcoded `chat_type === "group"`, webhook | Hardcoded | A2 |
| `channels.config.acknowledge_receipt` | hardcoded receipt string in the webhook | Hardcoded | A2 |
| Lark formatting rules | inside the **shared** `SYSTEM_PROMPT`, `reasoner.ts:41-46` | **Wrong layer, degrading web today** | move to channel config, append at request time like `escalationPromptBlock` (A2) |
| `MIRA_DM_ALLOWED_OPEN_IDS` | `settings` → webhook | Correct, but assistant-prefixed and global | A2 folds it into channel config |
| `LARK_APP_ID` / `LARK_APP_SECRET` / `LARK_VERIFICATION_TOKEN` | `requireEnv` at module scope, `lark.ts:39-40` | Hardcoded, single-tenant | deferred (D) |
| cached bot open_id | process-wide cache, `lark.ts:398-413` | Hardcoded, single-tenant | deferred (D) |
| `ai_conversations.channel` | free text, `0003:8`; `web_ui` vs `channels.kind='web'` | **Broken join, silently under-reports** | A1 |
| `lark_events` (dedupe, refusals, audit) | Lark-named, Lark-keyed, no channel column | Single-channel by construction | deferred (D) |
| `message_templates.channel` | `0063:40`, third channel vocabulary | Duplicated | leave. R26 already decided Lark stays; fold in only if D happens |
| `BRAIN_SERVICE_TOKEN` | one unscoped shared string | Correct incident fix, unscoped credential | not in §13. Belongs in §2.12 security, noted below |

---

## 4. Phases

Single implementer, working days. Each phase is listed with what it pays for **on its own**, since none may depend on a later one.

### Phase A — things that are wrong today, with one assistant (≈4 days)

**A1. The conversation ledger (1.5 days)**

One migration: `ai_conversations` gains `assistant_key` (FK to `assistants`), `channel_key` (FK to `channels`), `tier`, `routing_label`; `tool_calls` gains `assistant_key`. Backfill `'mira'` and derive `channel_key` from the existing text column. Two insert sites only, `ask/route.ts:324` and `trace.ts:215`, both verified. Then add `.eq("assistant_key", ...)` to both queries in `limits.ts`, fix `admin/assistants/[key]/page.tsx:98-107` to filter on `assistant_key` instead of `.in("channel", kinds)`, and scope the tool stats on the same page.

*Pays for itself now, without a second assistant:* the per-assistant dashboard currently drops **every** web conversation, because it filters `channel IN ('lark','web')` while the web UI writes `web_ui`. The comment above that code claims the opposite of what the code does. Separately, `tier` and `routing_label` are computed and in scope at `ask/route.ts:278-279` and thrown away, which is why #79, #83, #85 and #86 on your START HERE list have no per-tier record to measure against.

*Acceptance:* ask one question from the web UI and one from Lark; both appear on MIRA's page with the right tier; the page's cost total matches the Overview's. Check the rendered page, per the habit that caught this class of bug twice already.

**A2. Make the `channels` row load-bearing (2 days)**

Resolve the channel in the ask route by `(assistant_key, kind)` instead of the ternary at `:93`. Refuse when `channels.status <> 'active'` or `assistants.status <> 'active'`, with distinct reasons. Move the FORMATTING block out of `SYSTEM_PROMPT` into channel config, appended at request time exactly the way `escalationPromptBlock` already is at `:253-254`. Read `dm_policy`, `reply_in_thread` and `acknowledge_receipt` from `channels.config` in the webhook, keeping `settingOrEnv` as the fallback for one release so the flip is observable.

*Pays for itself now:* web answers stop being written under Lark's no-tables constraint; pause becomes a real kill switch during an incident; the per-channel exception mechanism (`employee_adjustments.channel_key`) starts receiving a correctly resolved key.

*Acceptance:* set `mira-web` to `paused`, ask from the web UI, get a refusal naming the channel; ask from Lark, get an answer. Then ask the web UI for something table-shaped and confirm you get a table.

**A3. Empty toolset refusal, plus the catalogue assertion (0.5 day)**

`if (allowedTools && allowedTools.size === 0)` returns an explicit refusal rather than calling the model with no tools against a prompt whose first rule is "never guess". Add a CI check that every name in `brainTools` has at least one `assistant_tools` row.

*Pays for itself now:* the failure mode is a confident answer about a real client with no tool available to contradict it, and today it is silent. The CI check also catches the inverse, a tool added in code and never registered.

**A4. Delete `modelFor()` (0.5 day)**

`reasoner.ts:131` seeds `lastModel` from a compile-time constant that `chat()` does not use. The MAX_TOOL_ROUNDS-exhausted branch writes that constant to `model_used`, which is then **priced** at `ask/route.ts:316`. Rare today, systematically wrong the moment a tier chain has two entries, which is the entire point of chains. Delete it from the interface and seed `lastModel` as null until a response arrives.

### Phase B — surfacing configuration that already exists (≈2.75 days)

**B1. Reasoner constants through `settings.ts` (1 day)**

`settings.ts:93-95` already resolves database → environment → the reader's hardcoded default, every row shipping NULL, which means moving a constant changes nothing on the day of the change. Move: `MAX_TOOL_ROUNDS`, answer token cap, classifier tier and token cap, classifier fallback tier. Add `models.cooldown_seconds` beside `quota_warn_pct` and pass it at `moonshot.ts:233`. Import `Tier` from `registry.ts` in `types.ts` and `reasoner.ts` instead of re-declaring it twice.

*Pays for itself now:* three of the levers on your measured 38s p90 stop requiring a deploy, which is a prerequisite for §6.16 work you have already scheduled.

**B2. `/admin/reasoners` (1.5 days)**

In this order, as one change: active reasoner and where that value comes from (using `settingOrEnv` / `settingSource`, the same functions the running app uses, per the Settings screen's own discipline); the settings it owns with their effective source; a read-only block for the deliberately-code-only ones (`ESCALATION`, backoff, TTL, `MAX_ATTEMPTS`) with the reason printed; and **a "what this reasoner does not do" block** naming the four guarantees the Dify branch drops.

*Pays for itself now:* it is the only place that would tell an administrator what the `dify` dropdown actually costs. That is true with one reasoner.

*Acceptance, borrowed from this repo's own habit:* change `MAX_TOOL_ROUNDS` on the page, ask a question, confirm the trace shows the new round count. Do not accept "the field saved".

**B3. Stop rendering `model_profile` (0.25 day)**

Remove it from `admin/assistants/[key]/page.tsx:393`, or label it "not read by anything, see §13.5". A value on screen is a claim that something reads it, and this one has been rendering "default" to an administrator for weeks, implying a live fallback that does not exist.

### Phase C — assistant addressability (≈2.5 days, triggered)

**Trigger: the day a second assistant is scheduled with a named owner and a data source.** Not "when someone clicks Create Assistant" in the console, which can happen accidentally today.

**C1. Thread `assistantKey`, enforce `role_assistants` (2.5 days)**

Add `assistantKey` to `AskRequestBody`, defaulting to `"mira"` for back-compat, resolve once at the top of POST, thread it through all nine sites plus the seven Lark webhook literals. Pass it into `resolveIdentity`; enforce `role_assistants` as a second SQL function `employee_can_use_assistant(uuid, text)` beside `employee_capabilities` rather than in application code, with the super-admin exemption matching the existing rule; return the already-declared-but-never-set `no_channel_access`. Replace the tail positional parameters of `answerQuestion` with an options object at the same time, since the signature has already blocked one intended change (recorded at `trace.ts:186-188`). Add the channel-neutral `access_refusals` table and point the Refusals screen at it, because access-control refusals currently leave no queryable record on any channel.

Also in this phase, the five small re-pins: `admin/roles/route.ts:131` auto-granting MIRA to every new role, `lib/admin/guard.ts:52-55` resolving every admin adjustment against `mira-web`, `new-assistant.tsx:53`'s hardcoded `copyToolsFrom`, `admin/page.tsx:238`'s link, and `chat.tsx`'s `role: "you" | "mira"`. These are the residue that makes a partial fix look complete.

*Independently useful:* a second assistant becomes reachable, and the assistant-axis version of the `client.money` failure is closed before it can be exploited rather than after.

**C2. Per-assistant model selection (1.5 days, triggered by C1 landing)**

`assistant_models(assistant_key, tier, model_id, fallback_order)`, read in `loadChains`, falling back to the global chain when an assistant has no rows. Drop `model_profile` in the same migration. Add the service-caller-only `model` override alongside the existing `tier` override at `ask/route.ts:277`, so a `fallback_order: 2` model can be benchmarked without first being promoted into production traffic, which is currently impossible and inverts the purpose of 0059.

**C3. Per-assistant eval suites (2 days, triggered by the second assistant having a live prompt)**

Question set into `assistant_eval_questions` keyed by assistant, with fixture id and check expressions per row. Pass `await allowedToolNames(supabase, assistantKey, serviceIdentity)` into the eval run instead of `undefined`, so a prompt is scored under the tool surface it will actually have. Keep the gate soft; surface `eval_status` per assistant on save.

### Phase D — second channel kind (≈5 to 8 days, hard-deferred)

Extract `ChannelAdapter` (`verify`, `handshake`, `parse`, `send`) from the 871-line Lark webhook, keeping the neutral middle (dedupe claim, DM policy, group approval, feedback, ask, reply) in one shared handler. Lark credentials into `channels.config` or a `channel_secrets` table; the Lark client takes a credential argument instead of reading env at module scope. `lark_events` → `channel_events` with composite `(channel_key, external_event_id)`, keeping a `lark_events` view during transition. `assistant_chats` gains `channel_key`, primary key moves to `(channel_key, chat_id)`, `touch_assistant_chat` gains the parameter, `added_by_open_id` → `added_by_external_id`. `channels.kind` CHECK replaced by a `channel_kinds` lookup table with an FK.

---

## 5. What NOT to build, and why

1. **A `reasoners` table with a `settings jsonb` column.** This is `model_profile` at screen scale: a whole page of settable values gating nothing. If a value is not read on the request path, it does not go on the page as editable.

2. **`channels.kind` widened to include `telegram` as a standalone change.** It is the cheapest item on the entire list and the one most likely to be mistaken for the whole job. Shipping a wider CHECK alone creates a false "multi-channel is done" signal for a column that no code reads, which is precisely how 9.4.2 got marked green. Widen it only inside the migration that makes the row load-bearing.

3. **A generic channel plugin registry or abstract Channel SDK before a specific second channel is chosen.** The six channel-specific concerns differ substantively between Telegram and WhatsApp (header token vs HMAC-SHA256; no handshake vs GET `hub.challenge`; entity offsets vs open_id equality; `message_thread_id` vs `context.message_id`). An interface designed from zero instances will be wrong in ways only the second implementation reveals. One working implementation plus one concrete target is the right input.

4. **A Lark credential vault before a second Lark bot exists in the Lark console.** That step is a Lark admin action, not code. Building the multi-credential path first produces an untested abstraction with one user.

5. **A fourth tier, or a configurable `ESCALATION` map.** No consumer, and the up-before-down reasoning at `registry.ts:93-100` is sound and belongs in code. Surface it read-only; do not make it data.

6. **Email as a `message_templates` channel.** Already decided (R26): stay on Lark. Building it now builds a channel you would then not use.

7. **Wiring `roles.max_approval_tier`.** Honestly labelled as future and nothing claims it works. Gate it at the first write-capable tool, not before.

8. **A separate multi-tenant refactor of `BRAIN_SERVICE_TOKEN`.** The unscoped shared secret is real and worth fixing, but it belongs in §2.12's security work, not here. Folding it into §13 makes §13 the section that never finishes. Note it, cross-reference it, leave it.

---

## 6. Triggers for the deferred work, stated so nobody has to guess

| Deferred | Ships when |
|---|---|
| C1 assistant addressability | a second assistant has a named owner and at least one data source decided. Not when a row is created |
| C2 per-assistant models | C1 has landed **and** A1's ledger has at least two weeks of `assistant_key` + `tier` rows, so the change can be measured rather than asserted |
| C3 per-assistant evals | the second assistant has a live prompt someone intends to edit |
| D channel adapter | a specific second channel kind is chosen with a business reason, not "Telegram might be useful" |
| D second Lark app | a second Lark bot is registered in the Lark console, which is Rupash's action and not code |
| `channel_events` rename | done inside D, never on its own |
| `max_approval_tier` | the first write-capable tool is registered |

---

## 7. The one mechanism worth more than any single fix

This is the fourth confirmed instance of the same failure (`client.money`, `model_profile`, 9.4.2, now `role_assistants`), and vigilance has not caught any of them. Add a CI assertion, roughly half a day, in Phase A alongside A3:

> Every column in the access-control and assistant schema must have at least one reader under `apps/web/lib/brain/`, or an explicit `-- not yet read: <owner>, <date>, <why>` annotation on the column.

`assistant_sources`, `roles.max_approval_tier` and `channels.config` would all trip it today, and each would then carry a dated note instead of an implied promise. It is the only item here that makes the fifth instance impossible rather than merely less likely.

---

## 8. Two notes on the audit itself

**The refuted finding, dropped:** "a second assistant introduces itself as MIRA via the built-in prompt fallback". The headline is true, the mechanism is not. `assistant-config.ts:58-59`'s fallback fires only when MIRA's own row is NULL, and it sits downstream of a gate no second assistant reaches, since the route names `"mira"` as a literal. Writing TINA's prompt into TINA's row changes nothing, so treating that column as the live control inverts the very failure pattern being hunted. The real identity leaks are elsewhere and survive the proposed fix: `reasoner.ts:122`'s second floor, and `introduction.ts:97-108`, where `IDENTITY_PATTERNS` hardcodes the name in the matcher, so "who is TINA" is not recognised as an identity question at all while "who is MIRA" asked of TINA is. Those two are one line each in C1; no separate work item.

**Line-number drift.** The Lark webhook is 871 lines, not the 792 the audit assumed, and its `"mira"` literals are now at `:481`, `:512`, `:718`, `:728`, `:739`, `:745`, `:786`, not the cited `:402`/`:433`/`:639`/`:649`/`:666`/`:707`. Seven sites, not six. The findings are correct; the coordinates moved. Grep for the literal, do not trust the line number, including the ones in this plan.

**Total do-now: 6.75 days (Phase A 4.0, Phase B 2.75), plus 0.5 for the CI assertion.** Everything after that is trigger-gated.