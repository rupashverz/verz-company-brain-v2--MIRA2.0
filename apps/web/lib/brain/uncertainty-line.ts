/**
 * 16.E.11.12 — when an answer rested on nothing, say so and name who to ask.
 *
 * Rupash's decision, 2026-08-29, having seen the measured rate: *"you can add
 * in the live group chat."* Before that this was console-only, because adding
 * a line to a real Lark group is a change to what colleagues see and not a call
 * to make from a confidence score alone.
 *
 * ── IT NEVER GOES TO THE SUPERVISOR, AND THAT IS THE RULE THAT SHAPED THIS ──
 *
 * The obvious build routes every low-confidence answer to Elly, the supervisor.
 * CLAUDE.md forbids it in as many words, from `escalation_routes`' own design:
 *
 *   *"Topic and reason are separate. Elly is the route for RISK, not for
 *   uncertainty: an answer MIRA is merely unsure about goes to the agents like
 *   any other question. Conflating them would send her everything, which is the
 *   same as sending her nothing."*
 *
 * A low-confidence answer is uncertainty by definition — the tools came back
 * empty. So `risk` and `default` are both excluded here, both being Elly, and
 * the line names the specialist who actually handles that subject.
 *
 * ── THE TOPIC COMES FROM THE AGENT THAT ANSWERED, NOT FROM A CLASSIFIER ─────
 *
 * A second model call to decide "what was this question about" would be another
 * thing to be wrong, on a turn already known to have gone badly. The agent that
 * answered has already been chosen by the router from the question's own words,
 * so it IS the classification — reused rather than recomputed.
 *
 * Where an agent has no obvious owner, this falls back to `maintenance` (the
 * support team) and never to the supervisor, per the rule above.
 *
 * ── IT SAYS WHAT WENT WRONG, NOT JUST THAT SOMETHING DID ────────────────────
 *
 * "I'm not confident" tells a reader nothing they can act on. "I found no
 * records for this" and "one of the lookups failed" need different responses —
 * the first may mean the client is not in the Brain at all, the second means
 * try again. The reasons already exist on the row (0174), so the wording is
 * chosen from them.
 */
import type { EscalationRoute } from "./escalation.ts";
import { AGENT_RULES } from "./agent-router.ts";

/**
 * Agent → the `escalation_routes` topic that owns its subject.
 *
 * Deliberately partial. An agent absent from this map falls through to
 * `maintenance`, which is where an unowned support question belongs.
 */
const TOPIC_FOR_AGENT: Record<string, string> = {
  renewals: "renewal_maintenance",
  domains: "renewal_service",
  hosting: "renewal_service",
  ssl: "renewal_service",
  records: "maintenance",
  tickets: "maintenance",
  troubleshooting: "maintenance",
};

/**
 * ── WHY THE QUESTION IS CONSULTED AND NOT ONLY THE AGENT ────────────────────
 *
 * The first version of this file used `assistant_key` alone. Measured against
 * the six real low-confidence turns, **every one of them named Maria**, because
 * `assistant_key` was `mira` or null on all six — the specialist agents are
 * rarely selected, since the router falls through to the generalist whenever
 * more than one specialist matches (42% of real questions, see 16.G.1).
 *
 * So the routing this file exists for was inert, and *"which hosting is
 * expiring today"* would have gone to the support team rather than to Janice,
 * who handles hosting. That is the failure `escalation_routes` was designed
 * against — *"send her everything and it is the same as sending her nothing"* —
 * pointed at Maria instead of at the supervisor.
 *
 * The fix reuses `AGENT_RULES`, the SAME marker set the router matches on,
 * rather than a second keyword list here. Two lists of what counts as a hosting
 * question would drift, and this repo's most repeated failure is two things
 * that must agree and eventually do not.
 *
 * **And the ambiguity that blocks the ROUTER does not block this.** A question
 * matching `domains`, `hosting` and `ssl` at once is unroutable to one agent —
 * that is why the router gives up — but all three map to the SAME escalation
 * topic, `renewal_service`. Three agents, one Janice. The tie resolves itself.
 */
function topicFromQuestion(question: string | null | undefined): string | null {
  const q = String(question ?? "");
  if (!q.trim()) return null;

  const topics = new Set<string>();
  for (const rule of AGENT_RULES.maintenance ?? []) {
    if (!rule.markers.some((re) => re.test(q))) continue;
    const topic = TOPIC_FOR_AGENT[rule.agentKey];
    if (topic) topics.add(topic);
  }

  // Exactly one topic, or nothing. Two DIFFERENT topics — a question about a
  // maintenance plan AND a domain — is a genuine span, and picking either would
  // send it to somebody who owns half of it. Falling through to the support
  // team is the honest answer there, the same reasoning as the router's own
  // refusal to choose between two matched agents.
  return topics.size === 1 ? [...topics][0] : null;
}

/**
 * NEVER these two. Both resolve to the supervisor, and uncertainty is not risk.
 * Named as a set rather than checked inline so the rule is greppable and a
 * future topic added for her cannot be picked up by accident.
 */
const SUPERVISOR_TOPICS = new Set(["risk", "default"]);

/**
 * The phrase for what actually went wrong, chosen from 0174's reasons.
 *
 * Ordered by how much it matters to the reader: an error is more actionable
 * than an empty result, because it might simply work on a retry.
 */
function whatWentWrong(reasons: readonly string[]): string {
  if (reasons.includes("every_tool_errored")) {
    return "every lookup I tried failed, so this answer is not based on Verz's records";
  }
  if (reasons.includes("tool_errored")) {
    return "part of the lookup failed, so this may be incomplete";
  }
  if (reasons.includes("no_tools_ran")) {
    return "I answered this without checking Verz's records";
  }
  // all_tools_empty, and the default. The commonest case by far.
  return "I could not find any records for this";
}

/**
 * The line to append, or null when there is nothing to say.
 *
 * Returns null unless the answer is genuinely low-confidence AND a specialist
 * can be named. Naming nobody — "this might be wrong, good luck" — is worse
 * than silence: it transfers doubt without transferring it to anyone.
 */
export function buildUncertaintyLine(
  agentKey: string | null | undefined,
  reasons: readonly string[] | null | undefined,
  routes: readonly EscalationRoute[],
  /** The question itself. Omit and this degrades to the agent-only routing. */
  question?: string | null
): string | null {
  if (!routes.length) return null;

  // AGENT FIRST, because when a specialist really did answer, that is the
  // strongest available signal — the router chose it from the same words. The
  // question is the fallback, and in practice it is the one that fires: the
  // generalist answers most turns.
  const wanted =
    TOPIC_FOR_AGENT[String(agentKey ?? "")] ??
    topicFromQuestion(question) ??
    "maintenance";

  // Routes arrive sorted by topic then priority, so the first match for a topic
  // is the highest-priority person — Maria at p10 before Poonam at p20. One
  // name, not the whole rota: a line naming three people is one nobody owns.
  const candidates = routes.filter((r) => r.topic === wanted && !SUPERVISOR_TOPICS.has(r.topic));

  // Fall back to the support team rather than to the supervisor. An agent with
  // no route of its own is still an ordinary support question.
  const chosen =
    candidates[0] ??
    routes.filter((r) => r.topic === "maintenance" && !SUPERVISOR_TOPICS.has(r.topic))[0] ??
    null;

  if (!chosen) return null;

  return `⚠️ ${whatWentWrong(reasons ?? [])} — please treat the above as unconfirmed and check with ${chosen.name}.`;
}
