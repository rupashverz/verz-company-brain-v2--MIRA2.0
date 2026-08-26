import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Which door a request came through, resolved from the `channels` table.
 *
 * ── WHY THIS EXISTS (15.2.1) ────────────────────────────────────────────────
 *
 * `/api/brain/ask` took the channel as `body.channel ?? "api"` — a
 * caller-supplied string with a fallback, never compared to anything. So:
 *
 *   * a typo produced a new channel silently. `"lark "` with a trailing space
 *     is a different string and nothing objected; it would simply never match
 *     any screen's filter again.
 *   * `channels.status` was a control the console offered and nothing read.
 *     Pausing a channel changed nothing — the same shape as
 *     `model_providers.status` before 16.0.4, and `client.money` before 0046.
 *   * `assistants.status` likewise: an assistant could be `paused` or
 *     `retired` and still answer every question.
 *
 * ── THE REASONS ARE DISTINCT ON PURPOSE ─────────────────────────────────────
 *
 * §15.0.8 deleted `no_channel_access` from `AccessDecision.reason` because
 * nothing produced it, leaving a note that §16.0.5 would "add the member back
 * in the same commit as the code that produces it". This is that commit — and
 * it comes back as FOUR reasons rather than one, because the item asks for
 * distinct ones and because they need different actions:
 *
 *   channel_unknown     the door is not registered. A bug or a typo, and the
 *                       fix is a row, not a permission.
 *   channel_paused      somebody switched this door off. Deliberate; the fix
 *                       is to switch it back on.
 *   assistant_paused    the agent is off everywhere, not just here. Fixing
 *                       the channel would not help.
 *   assistant_retired   the agent is gone. Nothing to switch back on.
 *
 * One `no_channel_access` would have told an operator none of that. "Access
 * denied" for a typo sends somebody hunting a permission that was never the
 * problem.
 *
 * ── FAILS CLOSED, WITH ONE DELIBERATE EXCEPTION ─────────────────────────────
 *
 * An unresolvable channel refuses. The exception is a database ERROR, which is
 * not the same as a channel being absent: the whole point of the check is to
 * enforce a decision somebody made, and a lookup that could not run has not
 * discovered a decision — it has failed. Refusing every question because the
 * channels table is briefly unreachable would turn a read blip into an outage,
 * so an error is logged and allowed through. That is the opposite of
 * `access.ts`, where a resolver error DENIES, and the difference is what is at
 * stake: there, a wrong answer leaks somebody's contract value; here, it serves
 * a question through a door that is almost certainly fine.
 *
 * ── A DOOR IS NOT AN AGENT (16.0.5.4) ───────────────────────────────────────
 *
 * Rupash: *"Channel is the door that user/staff will be using and may call the
 * agents (multiple agents) based on the tasks. Don't treat MIRA as an agent —
 * it is just a door inside the channel."*
 *
 * Today there is one agent (`assistants` holds exactly one row, `mira`) behind
 * three doors (`mira-lark`, `mira-web`, `mira-api`), so the two collapse into
 * one object and nothing breaks. In Phase F, Maintenance alone holds seven
 * specialised agents reachable through that same Lark door, and at that point
 * "which agent answered?" is unanswerable if what was recorded was the door.
 *
 * MEASURED 2026-08-24 before changing anything, because the item allows for
 * the possibility that the ledger was already right — and it mostly was:
 *
 *   ai_conversations   607 rows. `channel_key` 607/607, all three values real
 *                      `channels.key`s, 0 disagreeing with the agent's own
 *                      doors. `assistant_key` 125/607 — and 114 of 114 on the
 *                      first full day after 0092 deployed. The ledger records
 *                      BOTH, and the nulls are history, not a broken writer.
 *   tool_calls         513 rows, `assistant_key` on 18. Same shape: 0 rows
 *                      written after the writer shipped are null. 113 of the
 *                      remaining 495 belong to a conversation that DOES carry
 *                      an agent, so they are recoverable rather than lost.
 *
 * So this is not a rewrite of the ledger. What was missing is that the two
 * concepts were **indistinguishable in the type system** — both `string`, both
 * called "key", passed adjacently into the same insert — and that the only
 * direction the code could travel was agent → door. `AgentKey`/`ChannelKey`
 * and `agentsBehind()` below are the two halves of that.
 *
 * ── WHAT WAS DELIBERATELY NOT CHANGED HERE, AS OF 0104 ──────────────────────
 *
 * `channels.assistant_key` stayed NOT NULL and single-valued. Making a door
 * reach many agents is a join table, and §13 says a column ships with its
 * reader: nothing routes between agents yet, so a `channel_agents` table today
 * would be seven rows nothing reads. `agentsBehind()` returns an ARRAY so that
 * the day it becomes a join, the query changes and its callers do not.
 *
 * ── CORRECTED 16.F.1 (0147) — assistant_key IS NOW NULLABLE ─────────────────
 *
 * Single-valued still holds: a door reaches AT MOST one agent, exactly as
 * above. What changed is "at most one" now genuinely includes zero. NULL
 * means this door ROUTES — its agent is chosen elsewhere, a decision 16.F.4
 * builds and this file still does not. That is a *different* axis from the
 * join-table case just above: `channel_agents` would be one door reaching
 * SEVERAL agents at once (fan-out, 16.F.8's territory); a routing door reaches
 * exactly one agent, just not one fixed at channel-creation time.
 *
 * `resolveChannel()` below is unaffected by this in practice: it filters BY
 * `assistant_key` as a required argument, and both live callers
 * (`/api/brain/ask`, the Lark webhook) always resolve a concrete, non-null key
 * today — a NULL row can never satisfy `.eq("assistant_key", "mira")`, so
 * every bound channel keeps resolving exactly as it did before this. Its
 * `ResolvedChannel.agentKey` return type stays the non-null `AgentKey` for
 * that reason: nothing today can make it hold a null. `agentsBehind()` is the
 * function that looks up by DOOR rather than by agent, and it already
 * reports `[]` for a routing door via its existing `if (!agent?.key) return
 * [];` guard — see that function's own comment.
 */

export type ChannelKind = "lark" | "web" | "api";

export const CHANNEL_KINDS: ChannelKind[] = ["lark", "web", "api"];

/**
 * The key of an AGENT — a row in `assistants`. The thing that answers.
 *
 * Branded, not a bare `string`, and the reason is one line in `/api/brain/ask`:
 *
 *     assistant_key: "mira",
 *     channel_key:   channel.key,
 *
 * Two adjacent text columns whose values are both lowercase keys beginning
 * "mira". Nothing in the type system objected to them being swapped, or to the
 * door's key being written into the agent's column, and the ledger would have
 * looked entirely plausible afterwards — the failure mode this repo keeps
 * naming, a wrong value that arrives looking exactly like a right one.
 */
export type AgentKey = string & { readonly __keyOf: "assistants" };

/**
 * The key of a DOOR — a row in `channels`. The thing a person arrives through.
 *
 * NOT the same as `ChannelKind`. The kind is `lark`; the door is `mira-lark`.
 * `ai_conversations` has one column of each and they held the same value until
 * 0099, which is how a column named as though it referenced `channels.key`
 * spent months holding a kind.
 */
export type ChannelKey = string & { readonly __keyOf: "channels" };

/**
 * Assert that a string is one kind of key or the other.
 *
 * These do not validate — a key's existence is a database question and these
 * are compile-time labels. What they buy is that labelling has to be a
 * deliberate act at the boundary, so `agentsBehind(db, "mira")` does not
 * compile: `"mira"` is an agent and that argument wants a door.
 */
export const asAgentKey = (key: string): AgentKey => key as AgentKey;
export const asChannelKey = (key: string): ChannelKey => key as ChannelKey;

/**
 * Old spellings of our own kinds.
 *
 * `web_ui` is what `chat.tsx` has always sent. When 15.2.1 replaced a mapping
 * ternary with strict validation it stopped being accepted, and **every
 * question from the web console returned 400 for about two hours** until this
 * landed.
 *
 * An ALIAS rather than a loosened check. What is and is not accepted, TESTED
 * against production rather than described:
 *
 *     slack, teams, web_v2, ""   refused, 400
 *     web_ui                     accepted, mapped to web
 *     "lark " (trailing space)   accepted, TRIMMED to lark
 *
 * That last one is deliberate, and an earlier version of this comment claimed
 * the opposite. **Whitespace is trimmed on purpose**: `BRAIN_ACCESS_MODE` once
 * sat at `"whitelist\r"` because PowerShell appends a carriage return when it
 * pipes, `"whitelist\r" === "whitelist"` is false, and access control was
 * switched off while every listing showed it on. A channel kind arriving with
 * stray whitespace from a config file or a shell is that hazard again, and
 * refusing it would be the same mistake aimed at a different value.
 *
 * The strictness that matters is that an UNKNOWN kind is refused, so a new door
 * cannot appear by typo and become a channel nobody can filter for. What was
 * wrong was treating one of our own historical spellings as a typo.
 *
 * Temporary by intent. `chat.tsx` now sends `web`; this exists so that a
 * browser tab loaded before that deploy keeps working, and can go once no
 * `web_ui` has been seen for a release.
 */
const KIND_ALIASES: Record<string, ChannelKind> = {
  web_ui: "web",
};

/** The kind a caller meant, or null if it is not one of ours. */
export function normaliseKind(raw: string | null | undefined): ChannelKind | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if ((CHANNEL_KINDS as string[]).includes(v)) return v as ChannelKind;
  return KIND_ALIASES[v] ?? null;
}

/**
 * Something is wrong with the DOOR. The agent behind it is fine.
 *
 * Split from the agent reasons rather than left as one flat union, because the
 * two send an operator to different screens: a door problem is fixed on the
 * channel row, and pausing a second door would not have helped.
 */
export type DoorRefusal = "channel_unknown" | "channel_paused" | "channel_unroutable";

/**
 * Something is wrong with the AGENT. Every door onto it refuses, not just this
 * one — which is precisely the sentence `channelRefusalMessage` has to produce
 * so nobody goes looking for a channel setting that was never the problem.
 */
export type AgentRefusal = "assistant_paused" | "assistant_retired";

/** Kept as one union for callers that only need "did this refuse". */
export type ChannelRefusal = DoorRefusal | AgentRefusal;

/**
 * Which of the two a refusal is about.
 *
 * Its reader is `probe-channel-resolver.mjs`, and that is stated rather than
 * glossed. What it buys is that a fifth reason cannot be added without landing
 * in one half or the other: the union members are what make the classification
 * total, and the probe is what notices when one drifts to the wrong side.
 */
export function refusalSubject(reason: ChannelRefusal): "door" | "agent" {
  return reason === "channel_unknown" || reason === "channel_paused" || reason === "channel_unroutable"
    ? "door"
    : "agent";
}

export interface ResolvedChannel {
  /** The door's own key — `mira-lark`, never `lark` and never `mira`. */
  key: ChannelKey;
  kind: ChannelKind;
  name: string;
  config: Record<string, unknown>;
  /**
   * The agent standing behind this door, READ FROM THE ROW.
   *
   * The caller passed an agent key in, so today this is the same value it
   * handed over and the distinction is invisible. It stops being invisible the
   * moment a door fronts more than one agent, and it exists now so that
   * `/api/brain/ask` can record `channel.agentKey` instead of the string
   * literal `"mira"` it currently writes into the ledger.
   *
   * On the error fallback below this is the agent that was ASKED FOR rather
   * than one read from a row. Said out loud because it is the one case where
   * the field means something weaker than everywhere else.
   */
  agentKey: AgentKey;
  /**
   * The agent's DISPLAY name — "MIRA 2.0" — for text a person reads.
   *
   * Free: it rides on the `assistants` embed this query already makes, so no
   * extra round trip, which matters because 16.B.16 measured one at 301ms and
   * this sits on the pre-model path of every question.
   *
   * Distinct from `name`, which is the DOOR's name, and from `agentKey`, which
   * is an identifier and not something to show anybody. Three names on one
   * object is a lot; two of them being interchangeable is how a refusal ends up
   * naming the wrong agent, which is exactly what step 2's probe caught.
   *
   * Falls back to the key when the row has no name, and on the error branch
   * there is no row at all — so it names the agent that was ASKED FOR, which is
   * the honest answer to "who is refusing you".
   */
  agentName: string;
  /**
   * Which reasoner answers for this AGENT — 15.4.3. NULL means the platform
   * default (settings.BRAIN_REASONER), which is what every row holds today.
   *
   * Free: it rides on the assistants embed this query already makes. 16.B.16
   * measured a production round trip at 301ms on the pre-model path of every
   * question, so a second query to learn one nullable string would cost more
   * than the feature is worth.
   */
  agentReasonerKey: string | null;
  /**
   * The AGENT's own `assistants.department_key` — 16.F.10.
   *
   * Free, for the same reason `agentReasonerKey` is: it rides on the
   * `assistants` embed this query already makes, and 16.B.16 measured a
   * production round trip at 301ms on the pre-model path of every question.
   * Asking a second time for one string that is already coming back would cost
   * more than the field is worth.
   *
   * NOT NULL in the schema since 0129, so a real row always has one. Nullable
   * here anyway because the error branch below fabricates a channel from NO
   * row at all, and inventing `"maintenance"` there would assert a department
   * nobody read — the same reason `agentReasonerKey` is null on that branch
   * and `agentName` falls back to the key.
   *
   * This is what lets `/api/brain/ask` put a real department on the security
   * context without a query of its own, and it is the first live producer of
   * the fact `supervisor.ts`'s `ChannelBindingFacts.boundAgentDepartmentKey`
   * has been declaring since 16.F.4. Wiring the supervisor to it is that
   * item's job, not this one's.
   */
  agentDepartmentKey: string | null;
}

export type ChannelResolution =
  | { ok: true; channel: ResolvedChannel }
  | { ok: false; reason: ChannelRefusal; detail: string };

/** The sentence an asker sees. Operator specifics stay in `detail`. */
export function channelRefusalMessage(reason: ChannelRefusal, assistantName = "MIRA"): string {
  switch (reason) {
    case "channel_unknown":
      // Deliberately not "you don't have access" — nobody's permissions are
      // involved, and sending someone to ask for access wastes their time and
      // Rupash's.
      return (
        `${assistantName} is not set up to answer here yet. ` +
        `This is a configuration gap rather than a permission — worth telling Rupash.`
      );
    case "channel_paused":
      return `${assistantName} has been switched off for this channel. Rupash can turn it back on.`;
    case "channel_unroutable":
      // 16.F.15.2. A ROUTING door (assistant_key NULL) whose fall-through agent
      // could not be read. Deliberately not "you don't have access" and not
      // `channel_unknown` either: the door is registered and switched on, and
      // the gap is that nothing behind it can be named. Same reasoning as
      // `channel_unknown`'s own wording — sending somebody to ask for a
      // permission that was never the problem wastes their time and Rupash's.
      return (
        `${assistantName} is set up to route this channel to a specialist, but no agent could be ` +
        `resolved to take the question. This is a configuration gap rather than a permission — worth telling Rupash.`
      );
    case "assistant_paused":
      return `${assistantName} is paused everywhere at the moment, not just here. Rupash can resume it.`;
    case "assistant_retired":
      return `${assistantName} has been retired and is no longer answering.`;
  }
}

/**
 * A DOOR, resolved without having to name an agent first — 16.F.15.2.
 *
 * Everything `ResolvedChannel` carries, plus the two BINDING FACTS
 * `AgentChannelBindingFacts` (`lib/brain/agent-router.ts`) has been declaring
 * since 16.F.15.1 and nothing could supply. It is a strict superset, so every
 * existing reader of a `ResolvedChannel` reads one of these unchanged.
 */
export interface ResolvedDoor extends ResolvedChannel {
  /**
   * `channels.assistant_key` VERBATIM. **NULL means the door ROUTES** — its
   * agent is chosen by `decideAgent()` rather than fixed on the row.
   *
   * Distinct from `agentKey`, and the distinction is the whole point of this
   * type. `agentKey` is "which agent is this request gated as", which is never
   * null because a request must always be attributable to one; `boundAgentKey`
   * is "what does the ROW say", which is null precisely when the row declines
   * to say. On every real door today they are the same string, `mira`.
   */
  boundAgentKey: string | null;
  /** The BOUND agent's `assistants.department_key`. Null exactly when `boundAgentKey` is. */
  boundAgentDepartmentKey: string | null;
}

export type DoorResolution =
  | { ok: true; door: ResolvedDoor }
  | { ok: false; reason: ChannelRefusal; detail: string };

/** The `assistants` embed, which PostgREST returns as an object OR an array depending on how it reads the relationship. */
function embeddedAgent(row: { assistants?: unknown }): {
  name?: string;
  status?: string;
  reasoner_key?: string | null;
  department_key?: string | null;
} | null {
  const embedded = row.assistants;
  const one = Array.isArray(embedded) ? embedded[0] : embedded;
  return (one ?? null) as ReturnType<typeof embeddedAgent>;
}

const DOOR_SELECT =
  "key, kind, name, status, config, assistant_key, assistants(name, status, reasoner_key, department_key)";

/**
 * ── 16.F.15.2 — THE DIRECTION THE CODE COULD NOT TRAVEL ────────────────────
 *
 * `agentsBehind()`'s own comment, written for 16.0.5.4 and still exactly right:
 * *"`resolveChannel` goes agent → door, and every caller therefore has to know
 * the agent BEFORE it can find the door. Both live call sites work around that
 * by hardcoding the string `"mira"`."* That is backwards for a routing door,
 * whose whole definition is that the agent is NOT known until the door has
 * been found and something has decided.
 *
 * This function travels the other way. **`kind` is the only filter that
 * reaches the database** — `.eq("kind", kind)`, never `.eq("assistant_key",
 * …)` — so a row with `assistant_key IS NULL` is reachable here, where
 * `resolveChannel` structurally cannot load one (0147's header says so, and it
 * is still true of that function, which is now a thin wrapper over this one).
 *
 * ── WHICH DOOR, WHEN A KIND COULD HAVE SEVERAL ─────────────────────────────
 *
 * Three preferences, in order, each of which is a decision rather than a
 * tiebreak that happened to fall out of the query:
 *
 *   1. **The caller NAMED an agent** (`requestedAgentKey`, from
 *      `body.assistantKey` — 15.3.2). Then it is asking for that agent's door,
 *      and only that agent's door will do. This branch is `resolveChannel`'s
 *      entire behaviour, preserved exactly: no match is `channel_unknown`, not
 *      a fall-through to somebody else's door.
 *   2. **Exactly one door of this kind exists.** Then it IS the door, whatever
 *      it is bound to and whether it is bound at all. This is the branch every
 *      real request takes today (`channels` holds three rows, one per kind),
 *      and it is what makes routing REACHABLE BY ONE EDIT: set
 *      `mira-lark.assistant_key = NULL` and the same row keeps being found,
 *      now as a routing door.
 *   3. **Several doors, none named.** Fall back to `defaultAgentKey`'s door —
 *      which is literally what `/api/brain/ask` did before this existed
 *      (`body.assistantKey ?? BUILT_IN_ASSISTANT_KEY`). Deterministic, and the
 *      same row as yesterday.
 *
 * MEASURED BEFORE RELYING ON IT, 2026-08-26: `channels` holds mira-api/api,
 * mira-lark/lark, mira-web/web — one row per kind, all bound to `mira`. So
 * preference 2 fires for every real request and returns the identical row
 * preference 1 would have. **No real caller changes behaviour**, which is
 * asserted live by `evals/door-routing.mjs` §1 rather than argued here.
 *
 * ── A ROUTING DOOR STILL HAS TO ANSWER "WHO IS THIS REQUEST GATED AS" ──────
 *
 * `ResolvedChannel.agentKey` is non-null and half the request path reads it.
 * A routing door has no agent on the row, so this reads `defaultAgentKey`'s own
 * `assistants` row for the name, reasoner and department — one extra round trip
 * **only on the routing path**, never on any path a real request takes today.
 * That agent is the department's generalist, so gating on it is the honest
 * answer to "may this person use this door at all"; WHICH specialist finally
 * answers is `decideAgent()`'s call, one step later, and its own
 * `employee_reaches_assistant()` check is what gates that.
 */
export async function resolveDoor(
  supabase: SupabaseClient,
  kind: ChannelKind,
  opts: { requestedAgentKey?: string | null; defaultAgentKey: string }
): Promise<DoorResolution> {
  const requested = (opts.requestedAgentKey ?? "").trim() || null;
  const fallbackAgentKey = requested ?? opts.defaultAgentKey;

  const { data, error } = await supabase
    .from("channels")
    // `department_key` added to the EXISTING embed (16.F.10) rather than
    // queried separately — see `ResolvedChannel.agentDepartmentKey`. Safe to
    // add to this select: the column is NOT NULL and live since 0129, so this
    // is not the migrate-before-deploy direction that breaks (deploying a read
    // of a column that does not exist yet).
    .select(DOOR_SELECT)
    .eq("kind", kind);

  if (error) {
    // See the header: a failed lookup has not discovered a decision. Logged
    // loudly, allowed through, because a read blip must not become an outage.
    //
    // 16.F.15.2 NARROWED WHAT THIS BRANCH CATCHES, and that is an improvement
    // worth naming. `resolveChannel` used `.maybeSingle()`, so a NON-UNIQUE
    // filter — two rows for one `(assistant_key, kind)` pair — came back as
    // PGRST116 with `data: null` and was indistinguishable here from the
    // database being unreachable, then served by the fabricated channel below
    // whose `config` is EMPTY (losing `formatting_rules`, so a Lark answer
    // arrives as the wall of pipe characters 0101 exists to prevent, and
    // `dm_policy` silently falling back to `allowlist`). This query asks for a
    // LIST, so several rows is an ordinary result the preference order above
    // decides between, and only a genuine read failure reaches here.
    console.error(`[channels] door lookup failed for kind "${kind}", allowing through`, error);
    return {
      ok: true,
      door: {
        key: asChannelKey(`${fallbackAgentKey}-${kind}`),
        kind,
        name: fallbackAgentKey,
        config: {},
        // No row was read, so there is no display name to report. Naming the
        // agent that was ASKED FOR is the honest answer to "who is refusing
        // you" — inventing a friendly name here would assert a row we did not get.
        agentName: fallbackAgentKey,
        // No row was read, so no per-agent choice is known. Null falls back to
        // the platform default, which is the behaviour that existed before this.
        agentReasonerKey: null,
        // No row was read, so no department is known. Null rather than a
        // plausible guess: a fabricated "maintenance" here would put a
        // department on the security context that nothing ever confirmed, and
        // `isDepartmentReachable` would then be checking a capability against
        // a key this code invented.
        agentDepartmentKey: null,
        agentKey: asAgentKey(fallbackAgentKey),
        // A fabricated door is treated as BOUND to the agent that was asked
        // for, not as a routing door. Reporting NULL here would send a read
        // blip down the routing path — spending a classifier call, and a model
        // call, to re-derive an agent we already have a perfectly good name
        // for. Degrade to yesterday's behaviour, never to a new one.
        boundAgentKey: fallbackAgentKey,
        boundAgentDepartmentKey: null,
      },
    };
  }

  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const row =
    (requested ? rows.find((r) => r.assistant_key === requested) : undefined) ??
    (!requested && rows.length === 1 ? rows[0] : undefined) ??
    (!requested ? rows.find((r) => r.assistant_key === opts.defaultAgentKey) : undefined);

  if (!row) {
    return {
      ok: false,
      reason: "channel_unknown",
      detail: requested
        ? `no channels row for assistant "${requested}" kind "${kind}"`
        : `no channels row for kind "${kind}" (${rows.length} door(s) of this kind, none bound to "${opts.defaultAgentKey}")`,
    };
  }

  const boundAgentKey = (row.assistant_key as string | null) ?? null;
  const bound = embeddedAgent(row);

  // ── THE ROUTING BRANCH — unreachable for every real door today ────────────
  //
  // `channels.assistant_key IS NULL`, so the embed resolved to nothing and
  // there is no agent row to read a name, a reasoner or a department off. The
  // department's declared generalist supplies all three; see this function's
  // header for why gating on it is the honest answer.
  let agent = bound;
  if (boundAgentKey === null) {
    const { data: fallbackRow, error: fallbackErr } = await supabase
      .from("assistants")
      .select("name, status, reasoner_key, department_key")
      .eq("key", opts.defaultAgentKey)
      .maybeSingle();
    if (fallbackErr || !fallbackRow) {
      // FAILS CLOSED, unlike the read-blip branch above, and the asymmetry is
      // deliberate. There, the agent was known and only the door's decoration
      // was missing, so serving the question was strictly better than an
      // outage. Here nothing can name who would answer — proceeding would mean
      // inventing an agent key, and an invented key is what
      // `agentDepartmentKey`'s own comment refuses a few lines up.
      return {
        ok: false,
        reason: "channel_unroutable",
        detail:
          `channel ${String(row.key)} routes (assistant_key is null) but its fall-through agent ` +
          `"${opts.defaultAgentKey}" could not be read: ${fallbackErr?.message ?? "no assistants row"}`,
      };
    }
    agent = fallbackRow as NonNullable<ReturnType<typeof embeddedAgent>>;
  }

  const agentKey = boundAgentKey ?? opts.defaultAgentKey;
  const agentStatus = agent?.status ?? "active";

  if (agentStatus === "retired") {
    return { ok: false, reason: "assistant_retired", detail: `assistant ${agentKey} is retired` };
  }
  if (agentStatus === "paused") {
    return { ok: false, reason: "assistant_paused", detail: `assistant ${agentKey} is paused` };
  }
  if (row.status !== "active") {
    return {
      ok: false,
      reason: "channel_paused",
      detail: `channel ${String(row.key)} is ${String(row.status)}`,
    };
  }

  return {
    ok: true,
    door: {
      key: asChannelKey(row.key as string),
      kind: row.kind as ChannelKind,
      name: row.name as string,
      config: (row.config ?? {}) as Record<string, unknown>,
      agentName: agent?.name?.trim() || agentKey,
      agentReasonerKey: agent?.reasoner_key ?? null,
      // `?? null` rather than a fallback to anything: an absent department is
      // reported as absent, and the one caller that acts on it (fan-out's
      // level-1 check) refuses a blank key outright.
      agentDepartmentKey: agent?.department_key ?? null,
      // From the ROW where there is one, and from the department's generalist
      // where the row declines to name an agent. Never echoed back from the
      // argument.
      agentKey: asAgentKey(agentKey),
      boundAgentKey,
      boundAgentDepartmentKey: boundAgentKey === null ? null : agent?.department_key ?? null,
    },
  };
}

/**
 * Resolve the channel for an assistant and a kind.
 *
 * `kind` comes from the ENTRY POINT — the Lark webhook knows it is Lark — and
 * not from a ternary over the request body. 15.2.1 asks for that specifically:
 * a value derived from what the caller happened to send is a value the caller
 * controls.
 *
 * ── 16.F.15.2: NOW A THIN WRAPPER OVER `resolveDoor`, NOT A SECOND QUERY ────
 *
 * The behaviour is unchanged and that is the point: naming an agent takes
 * `resolveDoor`'s preference 1, which is this function's original
 * `(assistant_key, kind)` filter applied to the rows of that kind. What would
 * NOT have been safe is leaving two functions that each know how to find a
 * door — "which door is this" would have had two answers, which is the
 * `readFixtureDates()` mistake this repo keeps re-learning. The Lark webhook
 * still calls THIS, with `BUILT_IN_ASSISTANT_KEY`, deliberately: its two calls
 * read the door's CONFIG (`dm_policy`, `formatting_rules`, `stream_to_card`)
 * and the answer itself travels through `/api/brain/ask`, so moving them buys
 * nothing today and spends risk on the busiest door. That remaining literal is
 * named on 16.0.5.4.6, which stays open.
 */
export async function resolveChannel(
  supabase: SupabaseClient,
  assistantKey: string,
  kind: ChannelKind
): Promise<ChannelResolution> {
  const resolved = await resolveDoor(supabase, kind, {
    requestedAgentKey: assistantKey,
    defaultAgentKey: assistantKey,
  });
  return resolved.ok ? { ok: true, channel: resolved.door } : resolved;
}

/** One agent reachable through a door, with enough to render it. */
export interface AgentBehindDoor {
  key: AgentKey;
  name: string;
  status: string;
}

/**
 * Which agents stand behind a door — the direction the code could not travel.
 *
 * `resolveChannel` goes agent → door, and every caller therefore has to know
 * the agent BEFORE it can find the door. Both live call sites work around that
 * by hardcoding the string `"mira"`: `/api/brain/ask` and the Lark webhook each
 * ask for "mira's lark door". That is backwards for the thing being built. The
 * Lark webhook genuinely knows which door it is; what it does not know, and in
 * Phase F will have to choose, is which of the agents behind that door should
 * take the question.
 *
 * RETURNS AN ARRAY on purpose, over a column that held exactly one value for
 * every row through 0104. When a door fronts seven agents, the query inside
 * changes and no caller does. Building the join table now instead would put
 * seven unread rows in the database, which is the defect this repo keeps
 * finding.
 *
 * `null` MEANS "COULD NOT TELL", `[]` MEANS "NOBODY IS BEHIND THIS DOOR". They
 * are different findings and a screen must not render them the same way: an
 * unreachable database showing as "no agents" is the empty-table-reads-as-a-
 * pass trap, the same one that makes an erroring tool look like an empty one.
 *
 * Since 16.F.1 (0147), `[]` has a SECOND honest cause beside a lookup that
 * legitimately found nothing: a door whose `assistant_key` is NULL because it
 * ROUTES rather than binds. The embedded `assistants(...)` relation resolves
 * to nothing for such a row, so the existing `!agent?.key` guard below already
 * reports `[]` for it with no code change — which is correct today (no agent
 * is statically bound) and will stay correct after 16.F.4 exists, because this
 * function's job is to report the STATIC binding, not to run the router. A
 * caller that needs to tell "routing door, nobody bound yet" apart from
 * "unknown door" from `[]` alone cannot — that distinction needs a read of
 * `channels.status`/`key` existing at all, which this function's caller
 * already has before calling it.
 */
export async function agentsBehind(
  supabase: SupabaseClient,
  door: ChannelKey
): Promise<AgentBehindDoor[] | null> {
  const { data, error } = await supabase
    .from("channels")
    .select("assistant_key, assistants(key, name, status)")
    .eq("key", door);

  if (error) {
    console.error(`[channels] could not resolve the agents behind "${door}"`, error);
    return null;
  }

  return (data ?? []).flatMap((row) => {
    // PostgREST returns an embedded row as an object or an array depending on
    // how it reads the relationship, so both are handled rather than assumed —
    // the same guard `resolveChannel` already carries a few lines above.
    const embedded = (row as { assistants?: unknown }).assistants;
    const agent = (Array.isArray(embedded) ? embedded[0] : embedded) as
      | { key?: string; name?: string; status?: string }
      | null
      | undefined;
    if (!agent?.key) return [];
    return [
      {
        key: asAgentKey(agent.key),
        name: agent.name ?? agent.key,
        status: agent.status ?? "active",
      },
    ];
  });
}


/**
 * The three keys seeded on `mira-lark` in 0029, given readers in 15.2.2.
 *
 * Every one of them was hardcoded in the webhook, hundreds of lines apart,
 * while the config row said otherwise and nothing compared the two. The rule
 * adopted with this change: **a key enters config only in the change that adds
 * its reader** — §13 for configuration rather than for columns.
 */
export interface LarkChannelConfig {
  /**
   * Who may DM the assistant.
   *
   *   super_admin_only  the open_ids of active super admins, resolved from
   *                     `employees` — self-maintaining
   *   allowlist         MIRA_DM_ALLOWED_OPEN_IDS, hand-maintained
   *   open              anyone in the tenant
   */
  dmPolicy: "super_admin_only" | "allowlist" | "open";
  /** Reply in a thread. Only ever meaningful in a group; see the reader. */
  replyInThread: boolean;
  /** Post "on it" before the 20-40 second wait. */
  acknowledgeReceipt: boolean;
  /**
   * 16.A.15 — acknowledge with a patchable CARD and write the answer into it as
   * it arrives, rather than posting a line of text and a second message later.
   *
   * A FOURTH KEY, ADDED WITH ITS READER, which is the rule this block records.
   *
   * DEFAULTS TO ON, unlike the §13-for-configuration guidance that a new key
   * should preserve yesterday's behaviour — and the exception is deliberate
   * rather than an oversight. That guidance exists because a key that quietly
   * changes behaviour is a behaviour change wearing a refactor's clothes; here
   * the behaviour change IS the change, the roadmap item is nothing else, and
   * shipping it defaulted off would ship it dark. What makes ON safe is that
   * every failure path degrades to the exact text flow that preceded it: no
   * card id, a refused patch, an oversized answer or a dead stream all end in
   * `replyToMessage`, unchanged.
   *
   * Setting it false on the `mira-lark` row reverts the channel with no deploy,
   * which is what the key is for.
   */
  streamToCard: boolean;
}

/**
 * Read the three keys, with the pre-15.2.2 behaviour as the default.
 *
 * DEFAULTS ARE THE OLD HARDCODED VALUES, not the "safest" ones. A channel row
 * with no config must behave exactly as it did yesterday, or this change is a
 * behaviour change wearing a refactor's clothes. `allowlist` is the default
 * policy because the env var is what governed before.
 */
export function larkChannelConfig(config: Record<string, unknown>): LarkChannelConfig {
  const policy = config.dm_policy;
  return {
    dmPolicy:
      policy === "super_admin_only" || policy === "open" || policy === "allowlist"
        ? policy
        : "allowlist",
    replyInThread: config.reply_in_thread !== false,
    acknowledgeReceipt: config.acknowledge_receipt !== false,
    streamToCard: config.stream_to_card !== false,
  };
}

/**
 * The open_ids a `super_admin_only` DM policy permits.
 *
 * Resolved from `employees` rather than typed into a setting. A Lark open_id
 * is scoped PER APP, so a hand-maintained list stops matching the moment the
 * app changes — which happened here: the id on file from lark-cli's app matched
 * nobody under MIRA, and the same class of drift is why `eval:mention-gate`
 * began failing when the tenant moved to MIRA 2.0.
 *
 * ACTIVE ONLY. Someone deactivated is "not here" — the resolver already refuses
 * them everywhere else, and a DM policy that still admitted them would be the
 * one door that disagreed.
 */
export async function superAdminOpenIds(supabase: SupabaseClient): Promise<string[]> {
  const { data, error } = await supabase
    .from("employees")
    .select("lark_open_id")
    .eq("is_super_admin", true)
    .eq("active", true)
    .not("lark_open_id", "is", null);

  if (error) {
    // Fails CLOSED, unlike `resolveChannel`. The difference is what is at
    // stake: there, refusing costs a question through a door that is almost
    // certainly fine; here, returning "everyone" on a lookup failure would open
    // private DMs to the whole tenant. An empty list refuses every DM, which is
    // loud and safe.
    console.error("[channels] could not resolve super admins, refusing all DMs", error);
    return [];
  }
  return (data ?? []).map((r) => r.lark_open_id as string).filter(Boolean);
}
