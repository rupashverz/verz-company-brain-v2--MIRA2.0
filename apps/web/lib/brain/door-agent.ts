// 16.F.15.2 — the LIVE WIRING half. Type-only where possible, `.ts` on every
// relative import, nothing non-erasable: `evals/door-routing.mjs` loads this
// module with raw Node, which does no extension resolution. Deliberately does
// NOT import `./agent-classifier.ts` — that one reaches `./llm/index.ts` and a
// real provider, and this file has to stay loadable with no model and no
// credentials. The CALLER composes the two.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SecurityContext } from "./security-context.ts";
import { decideAgent, decideAgentFromChannelBinding, type AgentPrecedence } from "./agent-router.ts";
import type {
  AgentClassifyStep,
  AgentReachCheck,
  AgentRouteDecision,
  DepartmentAgent,
} from "./agent-router.ts";

/**
 * §16.F.15.2 — WIRING `decideAgent()` INTO A LIVE DOOR, AND THE WHOLE POINT
 * BEING THAT NOTHING CHANGES TODAY.
 *
 * 16.F.15.1 shipped the decision function and said, in its own header, that it
 * was "not wired into `/api/brain/ask` or the Lark webhook". This is that
 * wiring. It exists as its own module rather than inline in the route for one
 * reason that is worth more than tidiness: **a Next.js route handler cannot be
 * called from an eval.** `route.ts` imports `next/server` and a dozen `@/lib`
 * aliases, so `evals/permission-order.mjs` has to read it as TEXT. Text can
 * prove an ORDER; it cannot prove that a constructed routing door resolves to
 * the right specialist. Putting the composition here means the eval drives
 * **the same function production calls**, not a re-implementation of it —
 * `readFixtureDates()`'s rule, applied to a router.
 *
 * ── WHAT IS A NO-OP TODAY, STATED AS A PROPERTY RATHER THAN A HOPE ─────────
 *
 * `channels` holds three rows — `mira-lark`, `mira-api`, `mira-web` — and all
 * three carry `assistant_key = 'mira'` (re-measured live 2026-08-26, and
 * asserted on every run by `evals/door-routing.mjs` §1 rather than quoted from
 * here). A non-null `boundAgentKey` is exactly `decideAgentFromChannelBinding`'s
 * "if the door names an agent, that IS the answer" case, so:
 *
 *   * `loadRoster` is NEVER AWAITED for a bound door — the query does not run,
 *     so this adds zero round trips to every real request;
 *   * `reaches` is never called, so no `employee_reaches_assistant()` RPC is
 *     added to a path 16.B.16 measured at ~301ms per trip;
 *   * no classifier is built and no model is called;
 *   * the returned `agentKey` is the string on the row, which is what the
 *     route already used.
 *
 * **Reachable is not the same as reached.** The routing branch below is real,
 * correctly wired and proven end to end against a constructed door; what stands
 * between it and live traffic is one deliberate act — setting a channel's
 * `assistant_key` to NULL. That decision (which door, and whether staff are
 * ready to be answered by a narrower specialist instead of the generalist they
 * know) is a business call nobody has made, and this item does not make it.
 *
 * ── WHY THE CASCADE IS NOT RUN FOR A BOUND DOOR ────────────────────────────
 *
 * `decideAgent()` re-checks `security.allowed`, the department gate and then
 * `employee_reaches_assistant()` before settling. For a bound door every one of
 * those has ALREADY been decided one step earlier and more strictly:
 * `resolveIdentity()` refuses with `department_not_permitted` / `agent_not_
 * permitted` for that exact agent, and the route returns 403 before reaching
 * here. So running the full cascade would spend a round trip to re-derive a
 * verdict the request could not have got this far without, and would put every
 * live answer behind a code path that has no way to change the outcome. Step 1
 * — `decideAgentFromChannelBinding`, the router's own exported function, not a
 * hardcoded `"mira"` — is what a bound door genuinely needs, and it is what it
 * gets.
 *
 * ── THE FALLBACK IS THE DEPARTMENT'S DEFAULT, OR THE REQUEST REFUSES ───────
 *
 * `AgentRouteDecision` distinguishes three verdicts and this maps them without
 * inventing a fourth behaviour. `decided` takes the agent. `refused` and
 * `undecided` take `fallbackAgentKey` — which `agent-router.ts` guarantees is
 * ONLY EVER the roster's one declared default, and only when this asker can
 * reach it. When there is no fallback the request refuses rather than picking
 * something: a specialist substituted for a refused specialist is the "silently
 * reroute" failure the whole item exists to prevent.
 */

/** Everything the routing branch needs, with the expensive parts LAZY so a bound door pays for none of it. */
export interface DoorAgentInput {
  question: string;
  /** `channels.assistant_key`, verbatim. NULL means the door ROUTES. */
  boundAgentKey: string | null;
  /** The BOUND agent's department. Null exactly when `boundAgentKey` is. */
  boundAgentDepartmentKey: string | null;
  /**
   * Which department this door routes WITHIN — `ResolvedDoor.agentDepartmentKey`,
   * which for a routing door is the department's generalist's own department.
   *
   * NOT decided here, and deliberately not guessed at either. Once a second
   * department exists (16.F.5) the honest producer of this value is
   * `decideSupervisor()` (16.F.4), whose own live wiring is a separate item;
   * until then there is exactly one active department and the generalist
   * belongs to it, so the two answers cannot differ.
   */
  departmentKey: string | null;
  /** Called ONLY when the door routes. */
  loadRoster: () => Promise<readonly DepartmentAgent[]>;
  reaches: AgentReachCheck;
  /** Omit to skip the classifier step entirely — a caller declining to spend a model call. */
  classify?: AgentClassifyStep;
  /**
   * 16.G.1, from `loadAgentCapabilities()`. Threaded rather than loaded here:
   * this module takes its inputs and does not reach the database itself, the
   * same reason `loadRoster` is a callback. Omit and routing is unchanged.
   */
  capabilities?: readonly AgentPrecedence[];
}

export type DoorAgentOutcome =
  | {
      ok: true;
      /** The agent that will answer. Never null — a request must be attributable to one agent. */
      agentKey: string;
      /** Did the full cascade run? `false` for every bound door, which is every real door today. */
      routed: boolean;
      /** Null when the door was bound, so nothing beyond step 1 was consulted. */
      decision: AgentRouteDecision | null;
    }
  | { ok: false; detail: string; decision: AgentRouteDecision };

export async function resolveAgentForDoor(
  security: SecurityContext,
  input: DoorAgentInput
): Promise<DoorAgentOutcome> {
  // STEP 1, through the router's own function rather than a literal. For every
  // real door this returns `mira` and the function is finished.
  const bound = decideAgentFromChannelBinding({
    boundAgentKey: input.boundAgentKey,
    boundAgentDepartmentKey: input.boundAgentDepartmentKey,
  });
  if (bound) return { ok: true, agentKey: bound, routed: false, decision: null };

  // ── FROM HERE DOWN: ROUTING DOORS ONLY. Unreachable today. ────────────────

  const departmentKey = (input.departmentKey ?? "").trim();
  if (!departmentKey) {
    // `decideAgent` would refuse this anyway (`isDepartmentReachable` rejects a
    // blank key outright), but refusing here names the real cause. A blank
    // department on a routing door means `resolveDoor` could not read the
    // generalist's row, not that the asker lacks a capability.
    return {
      ok: false,
      detail: "a routing door was resolved with no department, so no roster could be assembled",
      decision: {
        verdict: "refused",
        refusalReason: "department_mismatch",
        refusalMessage:
          "This channel routes to a specialist, but no department could be resolved for it, so no agent was chosen.",
      },
    };
  }

  const roster = await input.loadRoster();
  const decision = await decideAgent(security, {
    departmentKey,
    question: input.question,
    // Passed through verbatim. `decideAgent` runs its own step 1 over these two
    // facts; for a routing door both are null and it falls to the rules, which
    // is the whole reason this branch exists.
    channel: {
      boundAgentKey: input.boundAgentKey,
      boundAgentDepartmentKey: input.boundAgentDepartmentKey,
    },
    roster,
    reaches: input.reaches,
    ...(input.classify ? { classify: input.classify } : {}),
    ...(input.capabilities?.length ? { capabilities: input.capabilities } : {}),
  });

  if (decision.verdict === "decided" && decision.agentKey) {
    return { ok: true, agentKey: decision.agentKey, routed: true, decision };
  }

  // `fallbackAgentKey` can only ever hold the roster's one declared default,
  // and only when this asker can reach it — `agent-router.ts` enforces both.
  if (decision.fallbackAgentKey) {
    return { ok: true, agentKey: decision.fallbackAgentKey, routed: true, decision };
  }

  return {
    ok: false,
    detail:
      decision.verdict === "refused"
        ? `agent ${decision.agentKey ?? "(none)"} refused (${decision.refusalReason ?? "unknown"}) and no reachable default agent is declared for ${departmentKey}`
        : `no agent was decided for ${departmentKey} and no reachable default agent is declared`,
    decision,
  };
}

/**
 * Every ACTIVE agent in a department, shaped as `decideAgent` wants them.
 *
 * `isDefault` is a FACT the caller supplies, exactly as `agent-router.ts`'s own
 * header says: `assistants` gains no `is_default` column, because §13's rule —
 * a column enters the table only in the change that adds its reader — would
 * otherwise put a ninth unread column in the schema. `BUILT_IN_ASSISTANT_KEY`
 * is the fact today.
 *
 * STATUS IS FILTERED HERE, not left to the router. A paused or retired agent is
 * refused by `resolveChannel`/`resolveDoor` when a door names it directly, and
 * a routing door must not reach one by a side door — the same reason
 * `loadChains()` reads `model_providers.status`.
 */
export async function loadDepartmentRoster(
  supabase: SupabaseClient,
  departmentKey: string,
  defaultAgentKey: string
): Promise<DepartmentAgent[]> {
  const { data, error } = await supabase
    .from("assistants")
    .select("key, department_key, status")
    .eq("department_key", departmentKey)
    .eq("status", "active");
  // POSTGREST FAILS SILENTLY ON A BAD COLUMN NAME — `data` is null and it reads
  // as "no rows". An empty roster would make `decideAgent` return `undecided`
  // with no fallback, which is a REFUSAL for the asker, so this is loud.
  if (error) {
    console.error(`[door-agent] could not load the ${departmentKey} roster`, error);
    return [];
  }
  return (data ?? []).map((row) => ({
    key: row.key as string,
    departmentKey: row.department_key as string,
    isDefault: row.key === defaultAgentKey,
  }));
}

/**
 * 16.G.1 — the agent capability matrix, for `decideAgent`’s tie-break.
 *
 * FAILS TO AN EMPTY LIST, NOT TO A THROW, AND THAT IS THE RIGHT DIRECTION
 * HERE — unlike the roster above, which fails loudly because an empty roster
 * turns into a refusal for the asker. An empty capability list is not a
 * degraded state: it is precisely the behaviour this router had before the
 * matrix existed, so a table that is missing, empty or unreadable costs the
 * tie-break and nothing else. The error is still logged, because silently
 * reverting to the old behaviour forever is how a control comes to look
 * configured while doing nothing.
 *
 * Not filtered by department: the resolver only ever considers agents that
 * already matched, so a row for another department’s agent cannot be selected
 * and filtering here would only add a way for the two to disagree.
 */
export async function loadAgentCapabilities(
  supabase: SupabaseClient
): Promise<AgentPrecedence[]> {
  const { data, error } = await supabase
    .from("assistant_capabilities")
    .select("assistant_key, precedence");
  if (error) {
    console.error("[door-agent] could not load assistant_capabilities — routing falls back to the classifier", error);
    return [];
  }
  return (data ?? []).map((row) => ({
    assistant_key: row.assistant_key as string,
    precedence: Number(row.precedence),
  }));
}

/**
 * Each agent's own remit prose, for the classifier's forced-choice prompt.
 *
 * `assistants.description` — the SAME rows an operator edits in the console, so
 * the remits a model is asked to choose between are the remits a person can
 * read. A separate function from `loadDepartmentRoster` because it is loaded at
 * a different moment and for a different reason: the roster is needed the
 * instant a door is known to route, the descriptions only if the rules also
 * failed, which `evals/agent-router.mjs` measured at 26 of 50 real questions.
 */
export async function loadAgentDescriptions(
  supabase: SupabaseClient,
  departmentKey: string
): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .from("assistants")
    .select("key, description")
    .eq("department_key", departmentKey)
    .eq("status", "active");
  if (error) {
    // Degrades to bare keys in the prompt rather than refusing — a classifier
    // choosing between `ssl` and `domains` with no prose is worse than one with
    // it, and better than no step 3 at all.
    console.error(`[door-agent] could not load ${departmentKey} agent descriptions`, error);
    return {};
  }
  const out: Record<string, string> = {};
  for (const row of data ?? []) {
    const description = (row.description as string | null) ?? "";
    if (description.trim()) out[row.key as string] = description;
  }
  return out;
}

/**
 * `employee_reaches_assistant(p_employee_id, p_assistant_key)` (0108), as the
 * `AgentReachCheck` the router asks for.
 *
 * THREE BRANCHES, and each is a decision:
 *
 *   * A SERVICE CALLER reaches every agent. Consistent with the rest of the
 *     request path rather than a special case invented here:
 *     `buildSecurityContext` gives a machine caller `capabilities: undefined`
 *     and `isDepartmentReachable` reads that as unrestricted, so refusing at
 *     the agent gate would make one layer disagree with the one above it.
 *   * NO EMPLOYEE and not a service caller — refuse. Fails CLOSED. In practice
 *     unreachable: such a request has already been turned away as
 *     `unknown_person`.
 *   * Otherwise the REAL RPC, per agent. A rejection refuses; `decideAgent`'s
 *     own `agentReachable()` also catches a throw, so this is belt and braces
 *     rather than the only guard.
 *
 * Called at most twice per routed question (the proposal, then the fallback),
 * and NEVER for a bound door — see this file's header.
 */
export function makeAgentReachCheck(
  supabase: SupabaseClient,
  identity: { employee?: { id: string } | null; isServiceCaller?: boolean }
): AgentReachCheck {
  return async (agentKey: string): Promise<boolean> => {
    if (identity.isServiceCaller) return true;
    const employeeId = identity.employee?.id;
    if (!employeeId) return false;
    const { data, error } = await supabase.rpc("employee_reaches_assistant", {
      p_employee_id: employeeId,
      p_assistant_key: agentKey,
    });
    if (error) {
      console.error(`[door-agent] employee_reaches_assistant(${agentKey}) failed, refusing`, error);
      return false;
    }
    return data === true;
  };
}
