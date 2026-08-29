// 16.F.15 — the layer BELOW `supervisor.ts`. That file resolves a question to
// one DEPARTMENT and stops; this one resolves it to one AGENT inside a
// department already chosen. Type-only where possible, `.ts` on every relative
// import, nothing non-erasable: `evals/agent-router.mjs` loads this module with
// raw Node, which does no extension resolution.
import type { SecurityContext } from "./security-context.ts";
// The department gate (level 1), imported rather than reimplemented — the same
// composition `supervisor.ts` itself makes, and for the same reason.
import { isDepartmentReachable } from "./fanout.ts";
// THE SAME FUNCTION OBJECT, not a copy — see `extractAgentLabel` below.
import { extractDepartmentLabel } from "./supervisor.ts";
import type { ClassifierResponse } from "./supervisor.ts";

/**
 * §16.F.15 — AGENT-WITHIN-DEPARTMENT ROUTING, the decision function.
 *
 * 16.F.9 (migration 0152) put eight real agents behind one door and gave
 * nothing a way to choose among them. Its own closing sentence is this file's
 * whole reason to exist: **"a door with eight agents behind it and no rule for
 * picking one is not more routable than a door with one."**
 *
 * `decideSupervisor()` (16.F.4, `supervisor.ts`) stops one level above.
 * `SupervisorDecision.departmentKey` is `string | undefined` with no notion of
 * an agent, and 16.F.13.1 made that a property of the TYPE rather than merely
 * of the behaviour. **That decision stands and this file does not reopen it**:
 * nothing here imports `SupervisorDecision`, widens it, or returns a
 * department. This module takes a department as an INPUT — already settled by
 * that cascade — and answers the strictly narrower question it deliberately
 * never asked.
 *
 * ── SCOPE: THE FIRST OF TWO REVIEWED STEPS, AND THE ITEM SAYS SO ────────────
 *
 * 16.F.15's own text: *"Ship as two reviewed steps, not one: the decision
 * function proven first, live wiring second, once the first is trusted against
 * real traffic shapes."* This is step one. **Nothing here is wired into
 * `/api/brain/ask` or the Lark webhook, and no channel resolves differently
 * than it did yesterday** — all three real doors still point at `mira`, which
 * is asserted live by `evals/agent-router.mjs` §6 rather than promised here.
 * That is the identical restraint 16.F.4, 16.F.7, 16.F.8 and 16.F.9 each
 * applied and each wrote down; the difference is only that for this item the
 * wiring is a named second half rather than a permanent omission.
 *
 * ── THE LIVE FACTS THIS SHIPS AGAINST, MEASURED, NOT ASSUMED (2026-08-26) ───
 *
 * Re-verified against jevlmkmfchxuwpuehmgy immediately before writing this
 * file, the discipline every Phase F item applied to its own opening claim —
 * and 0152 IS applied now, which is the change since 16.F.9's own header was
 * written:
 *
 *   departments        1 row   — 'maintenance', active
 *   assistants         8 rows  — mira + records/tickets/renewals/hosting/
 *                                domains/ssl/troubleshooting, ALL 'maintenance'
 *   channels           3 rows  — mira-lark/mira-api/mira-web, ALL bound to mira
 *   role_assistants   49 rows  — 6 distinct grant sets across 8 roles
 *   assistant_links    2 rows  — troubleshooting↔tickets, both directions
 *
 * So step 1 (channel binding) is the ONLY step any real door exercises today,
 * exactly as in `supervisor.ts`; steps 2 and 3 have no live routing door to
 * fire behind. What is DIFFERENT here, and what makes this item worth building
 * now rather than deferring it the way `supervisor.ts` deferred its own rule
 * table, is that **there are genuinely eight real agents with real, distinct
 * remits to choose between** — where `supervisor.ts` had exactly one real
 * department and could only ever have written rules for fixtures.
 *
 * ── STEP 1 — CHANNEL BINDING ────────────────────────────────────────────────
 *
 * `channels.assistant_key` names ONE agent when non-null (16.F.1, 0147). If
 * the door names an agent, that IS the answer: zero decision to make, the same
 * wording 16.F.4 used for its own step 1. Null means the door routes, and
 * steps 2 and 3 below are what routing means.
 *
 * No real channel is bound to a specialist today, so in practice this step
 * always resolves to `mira` — which is precisely why wiring this in later is a
 * no-op for every existing door, and why the wiring half can be reviewed on its
 * own merits rather than bundled in here.
 *
 * **The bound agent's department must MATCH the department being routed
 * within**, and a mismatch is refused rather than ignored. Ignoring it and
 * falling through to the rules would let a rule pick a specialist while the
 * door itself names an agent in another department — the "silently reroute"
 * failure this whole item exists to prevent, one level down. It should be
 * unreachable through `decideSupervisor()` (its step 1 returns that same
 * agent's department), so this is a "cannot happen, guarded anyway" branch,
 * the same discipline `decideFromChannelBinding` applies to its own two-field
 * disagreement.
 *
 * ── STEP 2 — RULES ON QUESTION SHAPE, AND WHY THESE ARE A REAL TABLE ────────
 *
 * `supervisor.ts` takes its `DepartmentRule[]` from the caller and ships no
 * table, because a rule table there would hold rows for departments that do not
 * exist. **The opposite is true here.** Seven real specialists exist, with real
 * prompts, real tool sets and real role grants, and their remits are not
 * guesses — 16.F.9 drew them off `escalation_routes`, the routing Verz staff
 * already use. So the rules below are CONCRETE and live in this file, keyed by
 * department, with only `maintenance` populated because it is the only
 * department holding more than one agent.
 *
 * The discipline is `lib/brain/fast-path-rules.ts`'s (16.A.6), deliberately,
 * because the failure mode is the same shape: **a wrong specialist answering is
 * worse than no specialist answering.** Anchored word-boundary markers, an
 * explicit disqualifier list, and a hard refusal to guess when two agents'
 * markers both fire. It is NOT that file's rules and does not import them —
 * 16.A.6 decides whether a question can be answered from a record with no model
 * at all, this decides which model's prompt and tool set answers it; the same
 * words can be right for one and wrong for the other (see INTERNAL_ROUTING_RE
 * below, which is deliberately narrower here than fast-path's).
 *
 * **THE WORD "EXPIRE" IS NOT A MARKER FOR ANY AGENT, and that is the design.**
 * Expiry spans hosting, domains, SSL and maintenance contracts — four of the
 * seven. What decides the agent is the LINE TYPE the question names, never the
 * verb. A question naming two line types names two agents and therefore names
 * none: `"when is snm hosting and maintenance expiring?"` — a real question
 * from this system's own history — matches `hosting` and `renewals` and
 * correctly falls through to the department's generalist.
 *
 * ── STEP 3 — A CHEAP CLASSIFIER, REUSING THE PARSER RATHER THAN COPYING IT ──
 *
 * `extractAgentLabel` below is `extractDepartmentLabel` — the SAME function
 * object, re-exported under a name that reads correctly at this altitude, not a
 * second implementation. That function was written generic over an arbitrary
 * candidate list precisely so the next caller would not "re-derive the same two
 * rules a third time" (its own header says so), and the two rules it carries —
 * CONTENT BEATS REASONING, and WITHIN A TEXT THE LAST MENTION WINS — are facts
 * about how a reasoning model answers a forced-choice prompt, not facts about
 * departments. `evals/agent-router.mjs` asserts the two names are the same
 * function reference, so a future copy-paste is a failing test rather than a
 * silent divergence.
 *
 * The classifier CALL is injected, the same DI shape `DepartmentClassifierCall`
 * and `DepartmentDispatcher` already use, for the same two reasons: this file
 * must stay raw-Node loadable with no model call and no database, and a "real"
 * implementation belongs with whoever wires this in (it should call
 * `resolveProviderForTier("cheap")`, never a second hardcoded provider pick,
 * and `maxTokens=512` — never 8 or 64, the documented reasoning-model
 * truncation trap).
 *
 * Failure direction, carried over unchanged: **fail to `null`, never to a
 * guessed agent.** `routeQuestion`'s "fail to medium, ALWAYS" has no equivalent
 * here for the same reason it had none for departments — there is no safe
 * middle specialist.
 *
 * ── REACHABILITY: REFUSED, NEVER REROUTED ───────────────────────────────────
 *
 * Whatever a step proposes, the asker must actually be able to reach it. Two
 * gates, at two altitudes, both composed rather than reimplemented:
 *
 *   LEVEL 1, department — `isDepartmentReachable()` from `fanout.ts` (0129's
 *   `employee_reaches_department()` read off the already-resolved capability
 *   set). Synchronous, no round trip. Checked here as well as by the supervisor
 *   because a caller that skipped level 1 must not get level 2 for free.
 *
 *   LEVEL 2, agent — `employee_reaches_assistant()` (0108), INJECTED as
 *   `AgentReachCheck`. This one cannot be read off the capability set the way
 *   the department gate can: `resolve_access_context()` resolves agent reach
 *   for exactly the ONE agent a request already named, not for all eight, so
 *   there is genuinely no in-memory set to consult and a real RPC is required.
 *   That asymmetry with `isDepartmentReachable`'s synchronous check is a fact
 *   about what is already resolved, not a style choice.
 *
 * **An unreachable proposal is REFUSED. The cascade does not fall through to
 * try another step, and it never substitutes a different specialist that
 * happens to be reachable.** Answering out of the wrong specialist's prompt and
 * tool set because the right one is unreachable would be its own correctness
 * bug — the identical rule 16.F.4 states as "refused, not rerouted" and
 * 16.F.13.1 restates. Proven in the eval by a case where a different, reachable
 * specialist WOULD have matched and is still not chosen.
 *
 * ── THE FALLBACK IS THE DEPARTMENT'S DECLARED DEFAULT, OR NOTHING ───────────
 *
 * A refusal and an undecided both carry `fallbackAgentKey` — but it can ONLY
 * ever be the roster's one `isDefault` agent, and only when the asker can
 * actually reach it. There is no code path by which a refused specialist
 * becomes a *different specialist*; the field is populated from the default
 * alone, and the eval proves it stays the default even when a reachable
 * specialist matched the same question.
 *
 * It is a SEPARATE FIELD rather than a rewritten `agentKey`, deliberately.
 * `agentKey` on a refusal names the agent that was REFUSED, so a caller reading
 * only that field cannot accidentally be handed a substitute; taking the
 * fallback is an explicit second read. Same shape as `FanoutPart` keeping a
 * refused part in the array instead of dropping it.
 *
 * **One honest observation, because it reads like a privilege escalation and
 * is not.** `mira` offers all nine tools; every specialist's set is a proper
 * subset (measured live: records 5, tickets 3, renewals 4, hosting 4, domains
 * 6, ssl 5, troubleshooting 5). So falling back from a refused specialist to
 * `mira` hands the asker a WIDER tool set, not a narrower one. That is not
 * something this file introduces: `role_assistants` gates which agent's REMIT a
 * person may address, while what data they may actually reach is the separate
 * intersection of `assistant_permitted_tools()` with `employee_capabilities()`
 * — and every real door already resolves to `mira` today. The fallback is
 * literally the status quo, which is why it is safe; rerouting to another
 * specialist would be a new invented behaviour, which is why it is refused.
 *
 * ── NO MIGRATION, AND WHICH COLUMN WAS CONSIDERED ───────────────────────────
 *
 * `assistants` gains no `is_default` column. §13's rule — a column enters the
 * table only in the change that adds its reader — bites exactly here: the only
 * reader would be a function that no door calls yet, which is
 * `client.money`-gates-nothing in a ninth table. `DepartmentAgent.isDefault` is
 * a FACT the caller supplies from what it already has (`BUILT_IN_ASSISTANT_KEY`
 * today, `channels.assistant_key` once a routing door exists). The day the
 * live-wiring half lands and something must persist which agent a department
 * falls back to, that column arrives with its reader, in one change.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AgentRouteMethod = "channel_binding" | "rule" | "classifier";
export type AgentRouteVerdict = "decided" | "refused" | "undecided";

/**
 * Reuses `RefusalReason`'s own vocabulary (`lib/brain/refusals.ts`) rather than
 * inventing a parallel one, the same call `fanout.ts` made: the underlying fact
 * behind `agent_not_permitted` here is the exact fact that reason code already
 * names when `/api/brain/ask` refuses a whole request. `department_mismatch` is
 * the one addition, because no existing code names a door and a supervisor
 * disagreeing about which department a question is in.
 */
export type AgentRefusalReason =
  | "agent_not_permitted"
  | "department_not_permitted"
  | "identity_not_allowed"
  | "department_mismatch";

/** What the caller already knows about the door — both fields read off `channels` and the joined `assistants` row, never decided here. */
export interface AgentChannelBindingFacts {
  /** `channels.assistant_key`. Null means the door ROUTES rather than naming an agent. */
  boundAgentKey: string | null;
  /** That agent's own `assistants.department_key`. Meaningful only when `boundAgentKey` is non-null. */
  boundAgentDepartmentKey: string | null;
}

/** One agent inside the department being routed within — straight off `assistants`. */
export interface DepartmentAgent {
  /** `assistants.key`. */
  key: string;
  /** `assistants.department_key`. */
  departmentKey: string;
  /**
   * The department's fall-through generalist — `mira` today. A FACT the caller
   * supplies; see this file's header for why it is not a column yet. Exactly
   * one roster entry may carry it: zero or two-plus means no fallback is named
   * at all, rather than one being picked.
   */
  isDefault?: boolean;
}

/**
 * `employee_reaches_assistant(p_employee_id, p_assistant_key)` (0108), injected.
 *
 * Injected rather than called directly so this module stays loadable and
 * testable with no Supabase client — the same reason `DepartmentDispatcher` and
 * `DepartmentClassifierCall` are injected. A real caller closes over the
 * supabase client and the resolved employee id; the eval closes over a live
 * client and a REAL employee, so the composition is proven against the real
 * function rather than a copy of its rule.
 *
 * Must resolve `false`, never throw, for "not permitted". A rejection is
 * treated as a refusal — see `reachable()`.
 */
export type AgentReachCheck = (agentKey: string) => Promise<boolean>;

/** Raw text back from a cheap-tier model call. Re-exported from `supervisor.ts` so the two cascades cannot drift on the shape. */
export type { ClassifierResponse };

export type AgentClassifierCall = (
  question: string,
  candidates: readonly string[]
) => Promise<ClassifierResponse>;

export interface AgentClassifyStep {
  /**
   * Optional. Omit and the candidate list is EVERY agent in the roster.
   *
   * NEVER pre-filter this to what the asker can reach — the same rule
   * `ClassifyStep.candidates` states in `supervisor.ts`. Filtering first lets a
   * wrong-but-reachable agent silently win, where checking afterwards produces
   * an honest refusal naming the agent that was actually right.
   */
  candidates?: readonly string[];
  call: AgentClassifierCall;
}

export interface AgentRouterInput {
  /** Already resolved — by `decideSupervisor()` on the live path. This module never decides it. */
  departmentKey: string;
  question: string;
  channel: AgentChannelBindingFacts;
  /** Every agent in `departmentKey`, from `assistants`. An entry naming another department is ignored, not trusted. */
  roster: readonly DepartmentAgent[];
  /** `employee_reaches_assistant()`. Omit and every level-2 check refuses — fails closed, never open. */
  reaches?: AgentReachCheck;
  /** Omit to skip step 3 entirely — a caller declining to spend a model call at all. */
  classify?: AgentClassifyStep;
  /**
   * 16.G.1, `assistant_capabilities`. OPTIONAL: omit and routing is exactly
   * what it was before the matrix existed. Consulted only when step 2 matched
   * MORE than one agent, and only ever to pick among those.
   */
  capabilities?: readonly AgentPrecedence[];
}

export interface AgentRouteDecision {
  verdict: AgentRouteVerdict;
  /** Which step proposed something. Absent only when no step proposed anything at all. */
  method?: AgentRouteMethod;
  /**
   * On "decided", the agent to answer with. On "refused", the agent that was
   * REFUSED — never a substitute. Absent on "undecided" and on a refusal that
   * named no agent (an identity-level or department-level refusal).
   */
  agentKey?: string;
  refusalReason?: AgentRefusalReason;
  refusalMessage?: string;
  /**
   * The department's own default agent, when one is declared and this asker can
   * reach it. **Only ever the default** — never another specialist. Present on
   * "refused" and "undecided"; absent on "decided", where there is nothing to
   * fall back from.
   */
  fallbackAgentKey?: string;
  /** Present only when verdict === "undecided". */
  undecidedReason?: string;
}

// ---------------------------------------------------------------------------
// STEP 1 — channel binding.
// ---------------------------------------------------------------------------

/**
 * If the door names an agent, that is the answer. Returns null when the door
 * routes (`boundAgentKey` null) or when the caller's two facts disagree with
 * each other — the same fails-closed-on-an-impossible-state guard
 * `decideFromChannelBinding` applies in `supervisor.ts`.
 *
 * Does NOT check the department here — a bound agent in the WRONG department is
 * a refusal, not a fall-through, and that decision belongs in the cascade where
 * a refusal can be returned. See this file's header.
 */
export function decideAgentFromChannelBinding(channel: AgentChannelBindingFacts): string | null {
  if (!channel.boundAgentKey || !channel.boundAgentDepartmentKey) return null;
  return channel.boundAgentKey;
}

// ---------------------------------------------------------------------------
// STEP 2 — rules on question shape. Concrete, because seven real agents exist.
// ---------------------------------------------------------------------------

/**
 * A DISQUALIFIER, checked before any marker: a question about who at VERZ
 * handles something is an escalation-routing question, answered from
 * `escalation_routes` (0054) via the system prompt, and belongs to no
 * specialist at all.
 *
 * Two real questions from this system's own history are exactly this shape —
 * *"who i can contact for domain renewal ?"* and *"who handles maintenance
 * renewals ?"* — and without this the first routes to `domains` on the word
 * "domain", confidently and wrongly.
 *
 * **Deliberately NARROWER than `fast-path-rules.ts`'s own INTERNAL_ROUTING_RE**,
 * which is `/\b(?:renew\w*|escalat\w*|handles?)\b/` and is applied only inside
 * its contact rule. That breadth is right there (it guards answering with no
 * model at all, for one narrow rule) and would be actively wrong here:
 * `renewals` IS an agent, so a blanket "renew" disqualifier would make the
 * agent that owns renewals unreachable by every question that names one.
 * Anchored on the WHO-AT-VERZ shape instead. Not shared, and not a copy — the
 * same words, a different judgement, stated rather than left to look like
 * duplication.
 *
 * `who is our contact` / `contact person of` must NOT be caught by this: those
 * ask about the CLIENT's contact and are `records` questions. Both real
 * phrasings are asserted in the eval for exactly this reason.
 */
const INTERNAL_ROUTING_RE =
  /\bwho\s+(?:can\s+i|do\s+i|should\s+i|i\s+can|to)\s+contact\b|\bwho\s+handles?\b|\bwho\s+(?:is|are)\s+(?:responsible|in\s+charge)\b|\bescalat\w*\b/i;

/** One agent's recognisable question shapes. Word-boundary anchored, never bare substrings. */
export interface AgentRule {
  agentKey: string;
  markers: readonly RegExp[];
}

/**
 * Keyed by department, because rules are a property of a department's own
 * roster and not of the system. Only `maintenance` is populated — it is the
 * only department with more than one agent, so it is the only one where there
 * is anything to decide. A department with no entry skips step 2 entirely
 * rather than falling back to another department's rules.
 *
 * Every `agentKey` below is checked against the live roster before it can fire
 * (see `decideAgentFromRules`), so a rule naming an agent this department does
 * not hold is inert rather than wrong — the same closed-vocabulary discipline
 * `extractDepartmentLabel` applies to a classifier's answer.
 *
 * Exported since 16.F.19 — `agent-span-detect.ts` needs the raw, positioned
 * markers themselves (which `matchAgentRules` below deliberately does not
 * return — it answers "which agents", not "where"), the same reason
 * `findDepartmentMentions` needs `DepartmentRule[]` rather than a
 * yes/no verdict. Read-only from the outside; nothing about how THIS file
 * uses it changes.
 */
export const AGENT_RULES: Readonly<Record<string, readonly AgentRule[]>> = {
  maintenance: [
    {
      // Certificates. `\bhttps\b` was CONSIDERED AND REJECTED: a real question
      // in the history is `"websiet name is https://www.carecorner.org.sg/"` —
      // a follow-up handing over a URL, not an SSL question at all.
      agentKey: "ssl",
      markers: [/\bssl\b/i, /\bcertificates?\b/i, /\bcerts?\b/i],
    },
    {
      agentKey: "domains",
      markers: [/\bdomains?\b/i, /\bdns\b/i, /\bname\s?servers?\b/i, /\bregistrar\b/i, /\bwhois\b/i],
    },
    {
      // `\bserver\b` was CONSIDERED AND REJECTED — "server error" is a
      // troubleshooting question, and one marker collecting both is how a
      // diagnosis gets answered by the hosting agent's four tools.
      agentKey: "hosting",
      markers: [/\bhosting\b/i, /\bcpanel\b/i, /\bweb\s?host(?:ing)?\b/i],
    },
    {
      // Jen's remit (0054): contracts and service credits. `\bmaintenance\b`
      // alone is correct here and is what makes `"snm hosting and maintenance"`
      // ambiguous rather than silently hosting-only.
      agentKey: "renewals",
      markers: [
        /\bmaintenance\b/i,
        /\bservice[\s-]?credits?\b/i,
        /\bcredit\s+hours?\b/i,
        /\bman[\s-]?hours?\b/i,
        /\bcontract\s+(?:value|worth|price)\b/i,
      ],
    },
    {
      agentKey: "tickets",
      markers: [/\btickets?\b/i, /\bfreshdesk\b/i, /\bsupport\s+(?:request|history)\b/i],
    },
    {
      // The identity generalist. Anchored on the two shapes that actually
      // recur, not on the bare word "contact" — which appears in every
      // escalation question the disqualifier above exists to catch.
      agentKey: "records",
      markers: [
        /\bcontact\s+(?:person|details?)\b/i,
        /\bwho\s+is\s+(?:our|the|their)\s+contact\b/i,
        /\bwhat\s+services\b/i,
      ],
    },
    {
      // The only agent that can reach an SOP (`knowledge_search`), so an
      // SOP-shaped question routing anywhere else cannot be answered at all.
      agentKey: "troubleshooting",
      markers: [
        /\bsop\b/i,
        /\bhow\s+do\s+i\b/i,
        /\bprocess\s+for\b/i,
        /\bcache\s+(?:purge|clear\w*)\b/i,
        /\b(?:clear\w*|purg\w*)\s+(?:the\s+)?\w*\s?cache\b/i,
        /\btroubleshoot\w*\b/i,
      ],
    },
  ],
};

/**
 * Which agents this question's shape names. Exported so the eval — and a future
 * measurement pass over real traffic — can see the AMBIGUITY rather than only
 * the verdict: an empty array and a two-element array both mean "no rule
 * fires", and they are different findings.
 *
 * Filtered against the roster first, so an agent this department does not hold
 * can never appear.
 */
export function matchAgentRules(
  departmentKey: string,
  question: string,
  roster: readonly DepartmentAgent[]
): string[] {
  const q = String(question ?? "").trim();
  if (!q) return [];
  if (INTERNAL_ROUTING_RE.test(q)) return [];

  const inRoster = new Set(roster.filter((a) => a.departmentKey === departmentKey).map((a) => a.key));
  const rules = AGENT_RULES[departmentKey] ?? [];
  const hit: string[] = [];
  for (const rule of rules) {
    if (!inRoster.has(rule.agentKey)) continue;
    if (rule.markers.some((re) => re.test(q))) hit.push(rule.agentKey);
  }
  return hit;
}

/**
 * EXACTLY ONE agent, or nothing.
 *
 * Two agents' markers firing means the question spans two remits, and picking
 * either would answer half of it out of a tool set built for the other half —
 * the same "if the match is not unambiguous, fall through" rule 16.A.6.2 states
 * and `planExpiry`'s `distinctTypes.size !== 1` check enforces. Falling through
 * costs the department's generalist, which holds every specialist's tools; a
 * wrong pick costs a wrong answer.
 */
export function decideAgentFromRules(
  departmentKey: string,
  question: string,
  roster: readonly DepartmentAgent[],
  /**
   * 16.G.1 — the capability matrix (`assistant_capabilities`, 0172).
   *
   * OPTIONAL, and omitting it leaves this function byte-identical to what it
   * did before. That is the point: the matrix is an addition to a fall-through
   * that is already correct and safe, not a replacement for it.
   */
  capabilities?: readonly AgentPrecedence[]
): string | null {
  const hit = matchAgentRules(departmentKey, question, roster);
  if (hit.length === 1) return hit[0];
  // A single unambiguous match is NEVER revisited — see resolveByPrecedence.
  if (hit.length > 1 && capabilities?.length) return resolveByPrecedence(hit, capabilities);
  return null;
}

/** One row of `assistant_capabilities`, reduced to what the tie-break needs. */
export interface AgentPrecedence {
  assistant_key: string;
  precedence: number;
}

/**
 * 16.G.1 — break a tie between agents that ALREADY matched, or decline.
 *
 * ── WHY PRECEDENCE ALONE, WITH NO QUESTION CLASSIFICATION ───────────────────
 *
 * The obvious design maps the question to a capability and then picks the agent
 * that owns it. That needs a second classifier — another model call, another
 * thing to be wrong — to decide something the agent rules have already decided
 * by matching. The agents that matched ARE the signal; what was missing was an
 * ordering among them.
 *
 * So precedence is read as SPECIFICITY: `records` sits at 80 and every
 * specialist at 90, which encodes the one relationship that is unambiguous —
 * **a narrow agent should beat the broad one.** A question mentioning a client
 * and their certificate matches both `records` and `ssl`; `ssl` is the better
 * answer and today neither gets it.
 *
 * ── AND TWO SPECIALISTS STILL FALL THROUGH, DELIBERATELY ────────────────────
 *
 * `ssl` and `domains` are both at 90, so a question matching both resolves to
 * nothing and behaviour is exactly what it is today: the generalist answers, or
 * fan-out handles it. That is not a gap in the seed — it is the seed refusing
 * to invent an ordering between two genuine peers. A question about a
 * certificate AND a registrar really is two subjects, and 0172's own assertion
 * forbids equal precedences within one capability precisely so this stays a
 * fall-through rather than becoming list order.
 *
 * Returns null unless exactly ONE agent holds a strict maximum.
 */
export function resolveByPrecedence(
  matched: readonly string[],
  capabilities: readonly AgentPrecedence[]
): string | null {
  const best = new Map<string, number>();
  for (const c of capabilities) {
    // Only agents the question already pointed at. The matrix can never
    // introduce one, which is the second of the three safety constraints in
    // 0172's header.
    if (!matched.includes(c.assistant_key)) continue;
    const current = best.get(c.assistant_key);
    if (current === undefined || c.precedence > current) best.set(c.assistant_key, c.precedence);
  }
  if (best.size < 2) return null;

  let top = -1;
  let winners: string[] = [];
  for (const [key, p] of best) {
    if (p > top) {
      top = p;
      winners = [key];
    } else if (p === top) {
      winners.push(key);
    }
  }
  // A STRICT maximum, or nothing. Two agents tied at the top is the genuine-span
  // case, and picking one would answer half the question out of the other half's
  // tool set — the exact failure the fall-through above exists to avoid.
  return winners.length === 1 ? winners[0] : null;
}

// ---------------------------------------------------------------------------
// STEP 3 — cheap classifier.
// ---------------------------------------------------------------------------

/**
 * THE SAME FUNCTION OBJECT as `extractDepartmentLabel`, re-exported under the
 * name that reads correctly at this altitude — not a second implementation.
 *
 * `supervisor.ts`'s own header asks for exactly this: it generalised
 * `router.ts`'s `extractLabel` from a fixed 3-word tier vocabulary to an
 * arbitrary candidate list "so a real implementation calls THIS function rather
 * than re-deriving the same two rules a third time". Agent keys are a candidate
 * list like any other. `evals/agent-router.mjs` asserts
 * `extractAgentLabel === extractDepartmentLabel` by reference, so a future
 * copy-paste fails a test instead of drifting quietly — the `readFixtureDates()`
 * rule applied to a parser.
 */
export const extractAgentLabel = extractDepartmentLabel;

/**
 * Runs the injected classifier and parses its answer. Short-circuits before the
 * call on a blank question or an empty candidate list — never a model call for
 * nothing. Fails to `null` on ANY error or on an unrecognisable answer, never
 * to a guessed agent; see this file's header.
 */
export async function decideAgentFromClassifier(
  question: string,
  candidates: readonly string[],
  call: AgentClassifierCall
): Promise<string | null> {
  const q = String(question ?? "").trim();
  if (!q || candidates.length === 0) return null;
  try {
    const response = await call(q, candidates);
    return extractAgentLabel(response.content, response.reasoning, candidates);
  } catch (err) {
    console.error("[agent-router] classifier call failed, deferring to undecided", err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// THE CASCADE, composed with both reachability gates.
// ---------------------------------------------------------------------------

/**
 * The department's declared default, when there is exactly one. Zero or two-plus
 * means NO fallback is named — refusing to guess which generalist a department
 * falls back to, the same way the rules refuse to guess between two specialists.
 */
function defaultAgentOf(departmentKey: string, roster: readonly DepartmentAgent[]): string | null {
  const defaults = roster.filter((a) => a.isDefault === true && a.departmentKey === departmentKey);
  return defaults.length === 1 ? defaults[0].key : null;
}

/**
 * Level 2, with a rejection treated as a refusal.
 *
 * An absent `reaches` refuses everything rather than allowing it — an omitted
 * permission check must fail CLOSED. That is the opposite polarity to
 * `SecurityContext.capabilities`, where `undefined` deliberately means
 * unfiltered, and the difference is real: that field's absence describes a
 * service caller who legitimately sees everything, where an absent RPC here
 * describes a caller who never asked the question.
 */
async function agentReachable(agentKey: string, reaches: AgentReachCheck | undefined): Promise<boolean> {
  if (!reaches) return false;
  try {
    return (await reaches(agentKey)) === true;
  } catch (err) {
    console.error("[agent-router] employee_reaches_assistant failed, refusing", err);
    return false;
  }
}

/**
 * THE AGENT ROUTER. Channel binding → rules → cheap classifier, each tried only
 * if the previous produced nothing, then settled against both reachability
 * gates. See this file's header for the reasoning; this is the composition
 * alone.
 *
 * Never returns an agent this asker cannot reach, and never returns an agent
 * outside `input.departmentKey`, whichever step proposed it.
 */
export async function decideAgent(
  security: SecurityContext,
  input: AgentRouterInput
): Promise<AgentRouteDecision> {
  const fallback = async (): Promise<string | undefined> => {
    const key = defaultAgentOf(input.departmentKey, input.roster);
    if (!key) return undefined;
    return (await agentReachable(key, input.reaches)) ? key : undefined;
  };

  // Defensive, and unreachable via a real request path — the top-level gate
  // already refuses the whole request. Its own reason rather than folded into
  // agent_not_permitted, matching `planFanout` and `decideSupervisor`: this is
  // "may not use the Brain at all", a broader fact.
  if (!security.allowed) {
    return {
      verdict: "refused",
      refusalReason: "identity_not_allowed",
      refusalMessage: "This asker is not permitted to use the Brain at all, so no agent could be chosen.",
    };
  }

  // LEVEL 1, re-checked rather than trusted. `decideSupervisor()` settles this
  // on the live path, but a caller that skipped it must not get level 2 free.
  if (!isDepartmentReachable(security, input.departmentKey)) {
    return {
      verdict: "refused",
      refusalReason: "department_not_permitted",
      refusalMessage:
        `You are not set up to ask the ${input.departmentKey} department anything at all, so no agent ` +
        `inside it could be chosen for you.`,
    };
  }

  const settle = async (agentKey: string, method: AgentRouteMethod): Promise<AgentRouteDecision> => {
    if (await agentReachable(agentKey, input.reaches)) {
      return { verdict: "decided", method, agentKey };
    }
    const fallbackAgentKey = await fallback();
    return {
      verdict: "refused",
      method,
      agentKey,
      refusalReason: "agent_not_permitted",
      refusalMessage:
        `${method === "channel_binding" ? "This door is bound to" : "This question was matched to"} the ` +
        `${agentKey} agent, and your role is not granted access to it. ` +
        (fallbackAgentKey
          ? `The ${input.departmentKey} department's general agent (${fallbackAgentKey}) remains available.`
          : `No general agent is available for the ${input.departmentKey} department either.`),
      ...(fallbackAgentKey ? { fallbackAgentKey } : {}),
    };
  };

  const bound = decideAgentFromChannelBinding(input.channel);
  if (bound) {
    // A door naming an agent in ANOTHER department than the one being routed
    // within — refused, never ignored. See this file's header.
    if (input.channel.boundAgentDepartmentKey !== input.departmentKey) {
      const fallbackAgentKey = await fallback();
      return {
        verdict: "refused",
        method: "channel_binding",
        agentKey: bound,
        refusalReason: "department_mismatch",
        refusalMessage:
          `This door is bound to the ${bound} agent, which belongs to the ` +
          `${input.channel.boundAgentDepartmentKey} department, but this question was routed to ` +
          `${input.departmentKey}. No agent was chosen rather than overriding the door.`,
        ...(fallbackAgentKey ? { fallbackAgentKey } : {}),
      };
    }
    return settle(bound, "channel_binding");
  }

  // 16.G.1 — the matrix is passed INTO step 2 rather than added as a step of
  // its own. It is not a way of choosing an agent; it is a tie-break inside
  // the rules, and a separate step would imply it can decide on its own.
  //
  // WHAT IT DISPLACES IS THE CLASSIFIER, NOT THE GENERALIST. When the rules
  // match several agents this router does not give up — it falls to step 3,
  // which on the live path is a real model call. So resolving a tie here
  // replaces a model’s guess with a declared rule: cheaper, deterministic and
  // reviewable. Measured on the real corpus that is 5 of 198 questions; the
  // other 79 multi-matches are peers the matrix declines, and the classifier
  // still handles those exactly as before.
  const ruled = decideAgentFromRules(input.departmentKey, input.question, input.roster, input.capabilities);
  if (ruled) return settle(ruled, "rule");

  if (input.classify) {
    const candidates =
      input.classify.candidates ??
      input.roster.filter((a) => a.departmentKey === input.departmentKey).map((a) => a.key);
    const classified = await decideAgentFromClassifier(input.question, candidates, input.classify.call);
    // A classifier naming an agent outside this department is discarded, not
    // settled — the candidate list is normally already scoped, but a caller may
    // supply its own, and a closed vocabulary has to be closed at the point it
    // is USED, not only where it is built.
    const inDepartment = new Set(
      input.roster.filter((a) => a.departmentKey === input.departmentKey).map((a) => a.key)
    );
    if (classified && inDepartment.has(classified)) return settle(classified, "classifier");
  }

  const fallbackAgentKey = await fallback();
  return {
    verdict: "undecided",
    undecidedReason:
      "no step resolved an agent: the door names none (or routes), no rule matched the question " +
      "unambiguously, and the classifier either was not run or named nothing in this department",
    ...(fallbackAgentKey ? { fallbackAgentKey } : {}),
  };
}
