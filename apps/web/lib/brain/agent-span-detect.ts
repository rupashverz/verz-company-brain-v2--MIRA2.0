import type { FanoutRequest } from "./fanout.ts";
import type { SecurityContext } from "./security-context.ts";
// VALUE imports, deliberate — this module is `agent-router.ts`'s own
// span-detection half, the same relationship `span-detect.ts` has to
// `supervisor.ts` one altitude up. `.ts` on every relative specifier, no
// `@/` alias: `evals/agent-span-detect.mjs` loads this module with raw
// Node, which does no extension resolution.
import { matchAgentRules, AGENT_RULES } from "./agent-router.ts";
import type { DepartmentAgent } from "./agent-router.ts";
import { isModifierUse, spanDisqualifier, SENTENCE_BREAK_RE, COORDINATOR_RE } from "./span-detect.ts";

/**
 * §16.F.19 — "Detecting that a question spans two AGENTS inside one already-
 * chosen department, and building the request `fanOut()` is waiting for" —
 * `span-detect.ts`'s own job, one altitude down.
 *
 * `decideAgent()` (16.F.15, `agent-router.ts`) stops at exactly one agent or
 * `undecided`; nothing in that cascade can name two. This file is the
 * caller that CAN, mirroring `span-detect.ts` deliberately rather than
 * loosening `decideAgent()` itself — that cascade is untouched, unimported
 * beyond its already-exported `matchAgentRules` and `AGENT_RULES`.
 *
 * ── MOST OF THIS IS REUSE, NOT NEW LOGIC — NAMED EXPLICITLY SO IT STAYS THAT
 * ── WAY ─────────────────────────────────────────────────────────────────────
 *
 * R1 (which agents does the question name) is `matchAgentRules`
 * (`agent-router.ts`) — it already returns every hit, not a single verdict,
 * which is exactly `findDepartmentMentions`'s job one level up. R2 (modifier
 * use vs. genuine reference), R3 (coordination) and R4 (disqualifiers) are
 * `span-detect.ts`'s `isModifierUse`/`spanDisqualifier`/
 * `SENTENCE_BREAK_RE`/`COORDINATOR_RE`, imported and applied unmodified —
 * none of the four read a department name or anything department-specific,
 * only sentence structure and the word immediately before/after whatever
 * matched. The one genuinely new piece is `findAgentMentions` below, and it
 * exists only because `AGENT_RULES` stores pre-built `RegExp` markers where
 * `findDepartmentMentions` compiles its own from plain string keywords — the
 * two functions can't share a body, only the underlying idea.
 *
 * ── R2's REUSE IS NOT A GUESS — IT IS THE EXACT REAL CASE THIS REPO ALREADY
 * ── HAS ──────────────────────────────────────────────────────────────────────
 *
 * `agent-router.ts`'s own header names a real historical question —
 * *"when is snm hosting and maintenance expiring?"* — that fires both
 * `hosting`'s and `renewals`'s markers and says it "correctly falls through
 * to the department's generalist" today. That must stay true here: it is a
 * compound RECORD lookup (two dates off the same client), not two
 * independent investigations, and fanning it out would cost two model calls
 * to answer worse than `mira` already does in one. Traced by hand before
 * writing the eval: `isModifierUse` already disqualifies "maintenance"
 * here — "expiring" is in `RECORD_NOUN_AFTER_RE`'s own list — leaving only
 * one surviving reference (`hosting`), which is `< 2` and therefore not a
 * span. Reusing R2 unmodified is independently justified by this exact
 * example, not merely convenient.
 *
 * ── ONE KNOWN, HONEST, UNMEASURED LIMITATION ─────────────────────────────────
 *
 * `RECORD_NOUN_AFTER_RE` also lists "status"/"statuses" — right for
 * "maintenance status" (a field), arguably too broad for "domain, hosting
 * and SSL status", which would lose its SSL reference to the same guard.
 * `span-detect.ts`'s own R2 was tuned against **74 real human questions** —
 * there is no equivalent corpus of real agent-span-shaped questions to tune
 * THIS against yet, and inventing one would be exactly the "guard written
 * from imagination, never run against real questions" trap that file's own
 * header warns about. Left as-is, on purpose: the failure direction is a
 * missed span, which degrades to today's behaviour (the department's
 * generalist answers) — the cheap error, per this file's own stated
 * preference, not the expensive one. Revisit once real traffic exists to
 * measure against, the same discipline `span-detect.ts` itself was built
 * under.
 *
 * ── REACHABILITY IS DELIBERATELY NOT CHECKED HERE, FOR THE IDENTICAL REASON
 * ── `span-detect.ts` GIVES ─────────────────────────────────────────────────
 *
 * Dropping an unreachable agent here would hand `fanOut()` a shorter list
 * and the asker would get a combined answer with no sign an agent they
 * effectively named was never asked. `planFanout`'s injected `reachable`
 * (16.F.19's own generalization of `fanout.ts`) is the one place that
 * decides it, turning an unreachable agent into a `verdict: "refused"` part
 * with a message naming it — never a silently shorter list.
 *
 * ── NOT WIRED INTO ANY LIVE PATH ─────────────────────────────────────────────
 *
 * Same reasoning as every other Phase F decision function: this is a proven,
 * ready primitive (`evals/agent-span-detect.mjs`), not yet a change to
 * `route.ts`. Live wiring is its own later, named step.
 */

/** One place in the question where one agent's marker matched. */
export interface AgentMention {
  agentKey: string;
  /** The marker's own regex source, as authored in `AGENT_RULES` — for a trace, never read by a gate. */
  keyword: string;
  /** Index into the original question of the first character of the match. */
  at: number;
  /** Index one past the last character of the match. */
  end: number;
}

/** What the caller hands `fanOut()`, plus the evidence for why. */
export interface AgentSpan {
  /** Two or more distinct agent keys, in order of first surviving reference. */
  agentKeys: string[];
  /** Exactly what the (genericized, 16.F.19) `fanOut()` consumes, one per agent, in the same order. */
  requests: FanoutRequest[];
  /** Which markers actually fired, per agent, after the R2 filter. For a trace, never read by a gate. */
  evidence: AgentMention[];
}

// ---------------------------------------------------------------------------
// R1 — which agents this question's shape names, and where.
// ---------------------------------------------------------------------------

/**
 * Every position at which any of `departmentKey`'s agent markers match, for
 * agents actually on the roster. LOCATION ONLY — whether an agent counts as
 * named is `matchAgentRules`'s decision, applied in `agentReferences` below,
 * the identical split `findDepartmentMentions`/`departmentReferences` keep.
 *
 * Can't reuse `findDepartmentMentions`: `AGENT_RULES` stores already-built
 * `RegExp` markers (some non-trivial — `troubleshooting`'s cache-purge
 * pattern), where that function compiles its own from plain string
 * keywords. Cloned with a `g` flag so every occurrence is found, not just
 * the first — `AGENT_RULES` markers are authored without one, since
 * `matchAgentRules`'s own `.some((re) => re.test(q))` only ever needs the
 * first.
 */
export function findAgentMentions(
  question: string,
  departmentKey: string,
  roster: readonly DepartmentAgent[]
): AgentMention[] {
  const q = String(question ?? "");
  const inRoster = new Set(roster.filter((a) => a.departmentKey === departmentKey).map((a) => a.key));
  const rules = AGENT_RULES[departmentKey] ?? [];
  const out: AgentMention[] = [];
  for (const rule of rules) {
    if (!inRoster.has(rule.agentKey)) continue;
    for (const marker of rule.markers) {
      const global = new RegExp(marker.source, marker.flags.includes("g") ? marker.flags : marker.flags + "g");
      let m = global.exec(q);
      while (m) {
        out.push({ agentKey: rule.agentKey, keyword: marker.source, at: m.index, end: m.index + m[0].length });
        m = global.exec(q);
      }
    }
  }
  out.sort((a, b) => a.at - b.at || a.end - b.end);
  return out;
}

/**
 * The mentions that survive R1 and R2 — confirmed by `matchAgentRules`
 * itself, and used as a genuine reference rather than a record-type
 * modifier. Same fail-closed composition as `departmentReferences`: an agent
 * `matchAgentRules` confirms but the mention finder cannot place produces NO
 * span, rather than proceeding on the half that does agree.
 */
export function agentReferences(
  question: string,
  departmentKey: string,
  roster: readonly DepartmentAgent[]
): AgentMention[] {
  const q = String(question ?? "").trim();
  if (!q) return [];

  // R1, decided by the REAL agent-router function — also applies its own
  // INTERNAL_ROUTING_RE guard and roster filter, transparently, since this
  // calls the function rather than re-deriving its rule.
  const confirmed = new Set(matchAgentRules(departmentKey, q, roster));
  if (confirmed.size === 0) return [];

  const located = findAgentMentions(q, departmentKey, roster).filter((m) => confirmed.has(m.agentKey));

  const locatedKeys = new Set(located.map((m) => m.agentKey));
  for (const key of confirmed) {
    if (!locatedKeys.has(key)) return [];
  }

  // R2.
  return located.filter((m) => !isModifierUse(q, m));
}

// ---------------------------------------------------------------------------
// THE DETECTOR.
// ---------------------------------------------------------------------------

/**
 * Does this question, already routed to `departmentKey`, genuinely need more
 * than one of its agents, and if so which? Mirrors `detectDepartmentSpan`
 * exactly one altitude down — same four requirements, same `null`-for-the-
 * overwhelming-majority contract, same reason `security` gates only the
 * defensive `allowed` check and nothing about reachability.
 */
export function detectAgentSpan(
  security: SecurityContext,
  question: string,
  departmentKey: string,
  roster: readonly DepartmentAgent[]
): AgentSpan | null {
  const q = String(question ?? "").trim();
  if (!q) return null;
  // Defensive, and should be unreachable via a real request path — the
  // top-level gate refuses the whole request long before this. Kept for the
  // same reason `detectDepartmentSpan` keeps its own.
  if (!security?.allowed) return null;
  if (!departmentKey?.trim()) return null;
  if (!roster || roster.length === 0) return null;

  // R4 first — cheapest, and the only check that reads the whole question
  // at once.
  if (spanDisqualifier(q)) return null;

  const references = agentReferences(q, departmentKey, roster);
  if (references.length < 2) return null;

  // R1, on the surviving references only.
  const order: string[] = [];
  for (const ref of references) {
    if (!order.includes(ref.agentKey)) order.push(ref.agentKey);
  }
  if (order.length < 2) return null;

  // R3, measured between the FIRST and LAST surviving reference.
  const first = references[0];
  const last = references[references.length - 1];
  const between = q.slice(first.end, last.at);
  if (SENTENCE_BREAK_RE.test(between)) return null;
  if (!COORDINATOR_RE.test(between)) return null;

  return {
    agentKeys: order,
    // The whole question, verbatim, to each agent — same reasoning
    // `detectDepartmentSpan` states in full: splitting it needs either a
    // model call or a heuristic rewrite, and being wrong either way costs
    // more than the honest cost of each agent seeing text outside its own
    // remit (a prompt concern, not a permission one).
    requests: order.map((agentKey): FanoutRequest => ({ key: agentKey, question: q })),
    evidence: references,
  };
}
