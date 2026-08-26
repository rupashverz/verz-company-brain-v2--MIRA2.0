import type { Capability } from "./access.ts";
import type { SecurityContext } from "./security-context.ts";

/**
 * §16.F.8 — "Multi-department requests fan out; rights never merge."
 *
 * Rupash's rule, from the roadmap item verbatim: a question needing
 * Maintenance and Web calls EACH agent separately, each inside its own
 * scope, CONCURRENTLY, and the results are combined. Two failure modes this
 * repo already knows, both must not happen here:
 *
 *   (a) The combiner runs with the USER's rights, not the union of the
 *       agents' — otherwise fan-out is a privilege-escalation machine, where
 *       two individually-permitted results are assembled into something
 *       neither agent could have returned.
 *   (b) A refused sub-agent is SAID, never silently dropped — a half-answer
 *       that reads as complete is the same defect as a total computed over
 *       only the populated rows (16.A.9), and it is worse here because the
 *       missing half is a permission decision the person needs to know
 *       about.
 *
 * ── THE LIVE FACT THIS SHIPS AGAINST, MEASURED, NOT ASSUMED (2026-08-25) ────
 *
 * Exactly one department exists ('maintenance', active) and exactly one
 * agent exists ('mira') — re-verified live immediately before writing this
 * file: `departments` 1 row, `assistants` 1 row, `assistant_links` 0 rows
 * (0131 still ships empty). This item's own worked example (Maintenance +
 * Web) has no second department or agent to actually fan out to today — the
 * identical honest-scoping shape `assistant_links` (16.B.13) and
 * `department.read.maintenance` (16.F.7, migration 0146) already shipped
 * against. What ships here is the MECHANISM — a real fan-out/combine
 * function with the four safety properties below, provably correct against
 * CONSTRUCTED fixtures (`evals/fanout.mjs`) — not a production
 * multi-department feature. See that eval and `docs/ROADMAP.md`'s struck
 * 16.F.8 entry for exactly what would need to change to wire this in live.
 *
 * ── A DIFFERENT SHAPE FROM agent-links.ts, ON PURPOSE ───────────────────────
 *
 * `lib/brain/agent-links.ts` (16.B.13/16.B.14/16.B.18) is the existing
 * mechanism for ONE AGENT reaching toward ANOTHER AGENT's scope on a named
 * person's behalf — `decideAgentCall`/`resolveAgentCall` answer "may agent A
 * ask agent B this, for this person" and are evaluated with the ORIGINAL
 * USER's rights rather than agent A's, which is the identical principle this
 * file also has to uphold. But the SHAPE is different, not merely the name:
 *
 *   agent-links.ts   ONE caller (an agent, mid-reasoning-loop) asks ONE
 *                    target agent ONE specific, typed capability request
 *                    (`AgentCapabilityRequest`), sequentially, as part of
 *                    delegating a sub-task. There is a caller AGENT with its
 *                    own identity in the edge check (`assistant_links`,
 *                    level 4) — agent-to-agent is its own permission axis.
 *
 *   fanout.ts (here) THE ORIGINAL ASKER's own question is split across
 *                    SEVERAL departments UP FRONT, dispatched CONCURRENTLY
 *                    (not sequentially, not mid-loop), and the results are
 *                    combined for that SAME asker. There is no calling
 *                    agent and no agent-to-agent edge to check at all — this
 *                    is the top-level gateway (identity resolved once by
 *                    `/api/brain/ask`) fanning its own dispatch out, not one
 *                    agent delegating to another.
 *
 * So this file does not import or extend `decideAgentCall`/`resolveAgentCall`
 * — there is no second agent's identity to resolve here, no
 * `assistant_links` edge to check, and no `AgentCapabilityRequest` being
 * made. It DOES reuse the same underlying fact agent-links.ts's own identity
 * check rests on — `BrainIdentity.capabilities`, resolved exactly once by
 * `resolveIdentityFromContext` — because that is the one place "what may
 * this person do" is allowed to be decided (access.ts's own header: "ONE
 * resolver, used by every entry point"). If a future item finds these two
 * files' composition logic converging (e.g. 16.F.9's specialised agents
 * wanting BOTH a fan-out AND an agent-to-agent hop), that is a finding for
 * whoever builds it, not something to pre-merge or duplicate here now.
 *
 * ── 16.F.10: WHAT TRAVELS IS THE SECURITY CONTEXT, NOT A BARE IDENTITY ──────
 *
 * This file took a `BrainIdentity` until 2026-08-25. It now takes the
 * `SecurityContext` the gateway built (`lib/brain/security-context.ts`), and
 * that is the whole of 16.F.10.2 — *"the asker's context travels with the call,
 * and the receiving agent re-checks it rather than trusting the caller."*
 *
 * The distinction is not cosmetic. A `BrainIdentity` carries WHO and WHAT THEY
 * MAY DO but not WHICH TOOLS this hop may reach, so a dispatcher handed one had
 * to RE-DERIVE the tool set for its own department — which is precisely
 * 16.F.10.2's "invented one hop down". A dispatcher handed a `SecurityContext`
 * either passes it straight to its own agent, or narrows it through
 * `deriveForAgent()`, which copies the subject verbatim and can only INTERSECT
 * the tool set. There is no third option, because there is no exported function
 * that widens one.
 *
 * `identity.capabilities` became `security.capabilities` and nothing else about
 * the checks below changed: they read the SAME already-resolved capability set,
 * still computed exactly once by `resolve_access_context()` before `fanOut` was
 * ever called.
 *
 * ── GENERICIZED FOR 16.F.19, AND WHY THAT WAS A REAL CHANGE, NOT A RENAME ───
 *
 * Until 2026-08-26 every type here spelled `departmentKey` as a literal field,
 * and `planFanout` called `isDepartmentReachable` directly, hardcoded — true
 * to how this file reads above, and NOT what 16.F.16's own text claimed
 * ("fanOut() is generic and already proven"). It was proven concurrent,
 * rights-preserving and non-dropping; it was not yet generic. 16.F.19 needed
 * agent-level fan-out ("domain + hosting + ssl, combined") and grepping the
 * whole repo first found ZERO live callers of `fanOut`/`planFanout` — not in
 * `route.ts`, nowhere outside `span-detect.ts`'s doc comments and the two
 * eval files — so this generalization costs nothing in production behaviour;
 * the concurrency, refusal-shape and rights-never-merge properties above are
 * unchanged and still hold at every altitude that calls this file.
 *
 * `departmentKey` is now `key` everywhere, and the ONE reachability check
 * (`isDepartmentReachable`) is now an INJECTED `reachable` parameter rather
 * than a hardcoded call — `isDepartmentReachable` itself is untouched, still
 * exported, still exactly what a department-level caller passes in (wrapped:
 * `(key) => isDepartmentReachable(security, key)`); an agent-level caller
 * passes `makeAgentReachCheck(supabase, identity)` (`door-agent.ts`) instead,
 * unmodified — that factory already exists and is already live at
 * `route.ts`'s `decideAgent()` call site. Because agent reachability needs a
 * real RPC per key (`employee_reaches_assistant`, no in-memory set to
 * consult — `agent-router.ts`'s own header explains why) where department
 * reachability is synchronous, `reachable` returns `boolean | Promise<boolean>`
 * and `planFanout` is now `async` — its reachability checks run CONCURRENTLY
 * via `Promise.all`, the identical discipline `fanOut` itself already applies
 * to dispatch, not serialized behind an `await` in a loop.
 *
 * The refusal WORDING for "this key is unreachable" is also now supplied by
 * the caller (`unreachableRefusal`), rather than fixed to the word
 * "department" — a department refusal and an agent refusal are genuinely
 * differently worded elsewhere in this codebase already
 * (`isDepartmentReachable`'s message here vs. `decideAgent()`'s own
 * `agent_not_permitted` message in `agent-router.ts`), and forcing both
 * through one noun-substituted template would make one of them read worse
 * than the wording this repo already shipped for it. What stays fixed HERE,
 * because it is not department/agent-specific at all: `invalid_request` (a
 * blank key or question) and `identity_not_allowed` (the asker may not use
 * the Brain at all) — both facts about the REQUEST or the ASKER, identical
 * regardless of what altitude is being fanned out to.
 *
 * ── PROPERTY (a): THE COMBINER RUNS WITH THE ASKER'S RIGHTS ─────────────────
 *
 * Every dispatched call receives the exact SAME `SecurityContext` object the
 * caller passed to `fanOut` — never re-resolved per department, never a
 * per-department clone, never a union with anything. `isDepartmentReachable`
 * reads `security.capabilities` directly rather than issuing a fresh
 * `employee_reaches_department()` round trip per department: that RPC (0129)
 * and this check decide the identical fact — is `'department.' || key` in
 * this person's resolved capability set — and the capability set was already
 * computed ONCE, for this question, by `resolve_access_context()` before
 * `fanOut` was ever called. Re-querying per department would not be MORE
 * correct, it would be a SECOND resolution of the same fact that could read
 * a different answer than the one the rest of the request is using — exactly
 * the drift `resolveIdentityFromContext`'s own header warns against
 * ("A caller here never knew which table backed the report... moving that
 * table out from under it is invisible on this side by construction"), aimed
 * at a within-one-request race instead of a schema migration.
 * `evals/fanout.mjs` proves the two checks agree against a REAL employee's
 * REAL resolved identity (no drift), and proves the identity object handed
 * to a dispatcher is referentially the SAME object passed to `fanOut` (no
 * clone that could itself go stale).
 *
 * `isDepartmentReachable` is level 1 ONLY — "may this person address this
 * department's agents at all" (0129), the same altitude
 * `employee_reaches_department()` checks and no further. Level 2 (does this
 * person's role reach the SPECIFIC agent inside that department once one
 * exists — 16.F.9), level 3 (row scope) and level 5 (field redaction) are
 * each that department's OWN agent's job once dispatched, exactly as they
 * already are for a normal single-department ask — this file does not
 * reimplement them and must not, or a future second layer of scoping would
 * have two places deciding the same thing.
 *
 * ── PROPERTY (b): A REFUSED KEY IS A REAL, INSPECTABLE FIELD ────────────────
 *
 * `FanoutResult.parts` carries exactly one `FanoutPart` per REQUESTED
 * key — reachable or not, successful or not — in request order.
 * Nothing is ever dropped from that array; a department (or agent) this
 * asker may not address gets a part with `verdict: "refused"` and a
 * human-readable
 * `refusalMessage`, not an absent entry. `hasGaps` is the cheap, impossible-
 * to-miss flag a future caller (16.F.4's supervisor, most likely) checks
 * before treating a combined answer as complete — the identical shape this
 * repo already uses for "unrated is never folded into neutral" and "an
 * erroring tool looks different from an empty one": absence of a result is
 * always visible as its own state, never silently equivalent to zero
 * results existing.
 *
 * `verdict: "refused"` (permission) is kept distinct from `verdict: "error"`
 * (the dispatcher for a REACHABLE department threw or rejected) for the same
 * reason `tool_calls.result_rows` distinguishes "the tool ran and found
 * nothing" from "the tool errored" — CLAUDE.md: "a tool that errors and a
 * tool that returns nothing look identical from the answer and are different
 * problems." Conflating "you may not ask this" with "this broke" would send
 * a future supervisor's wording down the wrong path for both.
 *
 * ── PROPERTY: GENUINELY CONCURRENT ───────────────────────────────────────────
 *
 * `fanOut` maps every planned dispatch through `dispatchOne` and passes the
 * whole array to a SINGLE `Promise.all` — every reachable department's
 * dispatcher is invoked in the same synchronous pass (an async function
 * starts running up to its first `await` the moment it is called, so
 * `plan.map(...)` itself starts every dispatch before any of them is
 * awaited), never one at a time behind an `await` in a loop. Proven with a
 * timing-shaped test in `evals/fanout.mjs`, the same proof 16.A.7's own
 * prefetch eval used for its "not awaited" ordering check: two mocked
 * dispatchers with different artificial delays, and the WHOLE fan-out's
 * elapsed time must land near the SLOWER one, not the sum.
 *
 * ── PROPERTY: RIGHTS NEVER MERGE, RESULTS NEVER LEAK ────────────────────────
 *
 * Two guarantees, both structural rather than a rule to remember:
 *
 *   1. `isDepartmentReachable` only ever NARROWS what gets dispatched — it
 *      filters the requested departments down to a subset of what this one
 *      identity's capability set already contains. There is no code path by
 *      which two different identities' capabilities could be combined,
 *      because there is only ever one identity in scope for the whole call.
 *      A refused department's dispatcher is never even invoked (proven with
 *      a call-counting spy in the eval) — "never dispatch, and never skip
 *      the check by trusting the sub-agent would refuse anyway" from the
 *      item's own text, satisfied by construction rather than by a second
 *      check inside the (untrusted, caller-supplied) dispatcher.
 *   2. Every dispatch's return value is carried under ITS OWN `FanoutPart`,
 *      keyed by that department alone — never spread or `Object.assign`-ed
 *      into one flat object, where two departments returning an overlapping
 *      key could silently let one overwrite the other. `redactMoney`/
 *      `stripDeep` already own field-level redaction for what a single
 *      dispatch returns (CLAUDE.md's MONEY IS A REAL CAPABILITY section);
 *      this file's only obligation is to never flatten two of those results
 *      together in a way that could undo it.
 *
 * ── NOT WIRED INTO THE LIVE ASK ROUTE, DELIBERATELY ─────────────────────────
 *
 * DEPARTMENT-level fan-out (this file's original job, 16.F.8) still has
 * genuinely nothing to fan out to — Verz has exactly one department. That
 * half is unchanged by the 2026-08-26 generalization: still a proven, ready
 * primitive, still not wired into `/api/brain/ask`'s hot path, the same
 * restraint 16.A.7's own header applies to its speculative prefetch.
 * AGENT-level fan-out (16.F.19) is different in exactly one way — the
 * roster is real (16.F.9/16.F.20's seven specialists) — and is STILL not
 * wired here either, for the same reason every other Phase F decision
 * function shipped unwired first: `lib/brain/agent-span-detect.ts` proves
 * the decision against real `AGENT_RULES` markers, this file proves the
 * dispatch mechanism against a fixture dispatcher, and live wiring is its
 * own later, named step — not a rewrite of either.
 *
 * Wiring department-level fan-out in later most likely needs 16.F.4's
 * deterministic supervisor deciding a question genuinely spans departments
 * and building the `FanoutRequest[]` to call `fanOut` with. Either
 * altitude's real caller supplies its own dispatcher — this file will never
 * import `reasoner.ts`/`tools.ts` itself, the same reason `prefetch.ts`
 * takes a runner rather than importing `executeBrainTool` (see that file's
 * own header: importing would risk a cycle, and it would also cost this
 * module its raw-Node loadability, which is what lets `evals/fanout.mjs`
 * and `evals/agent-span-detect.mjs` test the
 * concurrency and refusal-shape logic directly, with no live database).
 */

/** One thing the asker wants to know from one department, or (16.F.19) one agent. */
export interface FanoutRequest {
  key: string;
  question: string;
}

/**
 * What one dispatch — one department's or one agent's own reasoner turn —
 * produced for this asker. Deliberately minimal rather than shaped after any
 * one reasoner's return type — `answer` is the one field any future
 * combiner-of-prose would need at minimum; everything else (model, usage,
 * trace, …) rides through under its own keys exactly as the dispatcher
 * produced them, opaque to this file.
 */
export interface DispatchResult {
  answer: string;
  [key: string]: unknown;
}

/**
 * Injected by the caller — the same "hand the runner in" shape
 * `lib/brain/prefetch.ts` already uses, for the identical reason: this
 * module must not import `reasoner.ts`/`tools.ts` (not raw-Node-loadable,
 * and importing either here for real would risk the same import cycle
 * `prefetch.ts`'s header describes) to stay independently, database-free
 * testable. A real caller's dispatcher would close over `supabase` and call
 * that department's or agent's own reasoner turn; a test's dispatcher is a
 * plain function returning a fixture.
 */
export type FanoutDispatcher = (
  key: string,
  question: string,
  security: SecurityContext
) => Promise<DispatchResult>;

export type FanoutVerdict = "ok" | "refused" | "error";

/**
 * How the caller decides whether ONE key is reachable by this asker.
 * Department-level: `(key) => isDepartmentReachable(security, key)`, sync.
 * Agent-level (16.F.19): `makeAgentReachCheck(supabase, identity)`
 * (`door-agent.ts`), unmodified — a real RPC per key, no in-memory set to
 * consult (`agent-router.ts`'s own header explains why), hence the
 * `Promise<boolean>` half of this union.
 */
export type FanoutReachCheck = (key: string) => boolean | Promise<boolean>;

/**
 * How the caller wants an unreachable key described. `fanout.ts` itself does
 * not know whether `key` names a department or an agent, so it cannot word
 * this refusal — see this file's header for why forcing both through one
 * shared template would read worse than the wording each altitude already
 * has.
 */
export interface FanoutReachabilityRefusal {
  reason: FanoutRefusalReason;
  message: (key: string) => string;
}

export interface FanoutPart {
  key: string;
  question: string;
  verdict: FanoutVerdict;
  /** Present only when verdict === "ok". */
  result?: DispatchResult;
  /**
   * Present only when verdict === "refused". Machine-readable, and
   * deliberately reuses `RefusalReason`'s own vocabulary
   * ("department_not_permitted", `lib/brain/refusals.ts`) plus
   * `agent-router.ts`'s own `AgentRefusalReason` ("agent_not_permitted")
   * rather than inventing a parallel one — the underlying fact ("this
   * person's role does not carry the standing this key needs") is the exact
   * same fact that reason code already names one level up, at each altitude.
   */
  refusalReason?: FanoutRefusalReason;
  /**
   * Present only when verdict === "refused". A self-contained sentence, NOT
   * a call to `refusalMessage()` — that function is written for refusing an
   * entire request ("You are not set up to use MIRA") and its grammar
   * assumes the asker got nothing back at all. Here the asker DID get an
   * answer, just not from every part asked, so the sentence has to say that:
   * naming the specific key and staying legible as one part of an
   * otherwise-successful combined answer, not the whole verdict.
   */
  refusalMessage?: string;
  /** Present only when verdict === "error" — the dispatcher itself threw or rejected for a REACHABLE key. Never confused with "refused": this asker COULD address it; something else went wrong. */
  error?: string;
  /** Wall-clock time for this one part. ~0 for a refused part — no dispatcher was ever invoked. */
  tookMs: number;
}

export type FanoutRefusalReason =
  | "department_not_permitted"
  | "agent_not_permitted"
  | "identity_not_allowed"
  | "invalid_request";

export interface FanoutResult {
  /** One entry per REQUESTED key, in request order. Never shorter than `requests` — nothing is ever dropped from this array. */
  parts: FanoutPart[];
  okCount: number;
  refusedCount: number;
  erroredCount: number;
  /** True the instant any part is not "ok". The one field a caller must check before treating a combined answer as complete. */
  hasGaps: boolean;
  /** Wall-clock time for the WHOLE fan-out — close to the slowest part, not the sum of all parts. */
  tookMs: number;
}

/** Internal — the pure half's per-request verdict, before any dispatcher runs. */
interface FanoutPlanItem {
  request: FanoutRequest;
  reachable: boolean;
  refusalReason?: FanoutPart["refusalReason"];
  refusalMessage?: string;
}

/**
 * Level 1 ONLY — "may this person address this department's agents at all"
 * (0129's `employee_reaches_department()`), evaluated against the ALREADY-
 * RESOLVED capability set rather than a fresh round trip. See this file's
 * own header for why re-querying per department would be a second, possibly
 * drifting resolution of the same fact rather than a more careful one.
 *
 * Exported on its own (not only used internally by `planFanout`) so a future
 * caller — or this file's own eval, proving no drift against the live
 * `employee_reaches_department()` RPC — can call the identical rule this
 * module uses without re-deriving it.
 */
export function isDepartmentReachable(security: SecurityContext, departmentKey: string): boolean {
  if (!security.allowed) return false;
  if (!departmentKey.trim()) return false;
  // Cast for the same reason `resolveIdentityFromContext` casts
  // `ctx.capabilities` to `Capability[]` (access.ts): the capability
  // vocabulary is DATA (one `department.<key>` literal per department,
  // added by hand in the migration that seeds it — access.ts's own header),
  // and `Capability` only lists the departments that exist today. A future
  // department's migration extends that union in the same change it adds
  // the capability row; this check does not need to change either time.
  // `undefined` capabilities means UNRESTRICTED (a service caller), matching
  // security-context.ts's stated polarity and tools.ts's own
  // `!capabilities || capabilities.has(...)` money gate. A machine caller
  // already holds every `department.*` key via ALL_CAPABILITIES, so this is the
  // same answer that set would have given — written as its own branch so it is
  // a decision rather than an accident of which object is being read.
  if (security.capabilities === undefined) return true;
  return security.capabilities.has(`department.${departmentKey}` as Capability);
}

/**
 * THE DECISION, separate from the dispatch — same split as
 * `decideAgentCall`/`resolveAgentCall` in agent-links.ts, for the identical
 * reason: the refusal SHAPE (who gets refused, and why) is provable in
 * memory, exhaustively, with no timing or I/O concerns at all, and the
 * concurrency property is a completely separate thing to prove about the
 * async half below.
 *
 * A blank `key` or `question` is refused outright as `invalid_request`
 * rather than silently reaching `reachable("")` (which, for
 * `isDepartmentReachable`, would also correctly refuse, since no capability
 * is named `"department."` — but naming the REASON honestly is worth the one
 * extra branch, the same discipline `firePrefetch` applies to a blank
 * conversationId: "refused outright, not silently namespaced under an empty
 * string"). Not assumed to hold for every future `reachable` a caller might
 * inject, so the branch stays regardless.
 *
 * ASYNC since 16.F.19 (see this file's header): `reachable` may need a real
 * RPC per key. Every request's check runs CONCURRENTLY —
 * `Promise.all(requests.map(...))` — the identical discipline `fanOut`
 * itself already applies to dispatch one phase later, not serialized behind
 * an `await` in a loop.
 */
export async function planFanout(
  security: SecurityContext,
  requests: readonly FanoutRequest[],
  reachable: FanoutReachCheck,
  unreachableRefusal: FanoutReachabilityRefusal
): Promise<FanoutPlanItem[]> {
  return Promise.all(
    requests.map(async (request): Promise<FanoutPlanItem> => {
      if (!request.key?.trim() || !request.question?.trim()) {
        return {
          request,
          reachable: false,
          refusalReason: "invalid_request",
          refusalMessage: "This request named no key or no question, so it was never dispatched.",
        };
      }
      // Defensive, and should be unreachable via the real request path: the
      // top-level `/api/brain/ask` gate already refuses the whole request
      // before anything downstream (fanOut included) would ever be reached
      // when `security.allowed` is false. Kept as its own reason rather than
      // folding into the caller's own unreachable-key reason, because it is
      // not really a key-shaped refusal — it is "this asker may not use the
      // Brain at all", which is a different, broader fact, identical
      // regardless of what altitude is being fanned out to.
      if (!security.allowed) {
        return {
          request,
          reachable: false,
          refusalReason: "identity_not_allowed",
          refusalMessage: "This asker is not permitted to use the Brain at all, so no part of it was addressed.",
        };
      }
      if (await reachable(request.key)) {
        return { request, reachable: true };
      }
      return {
        request,
        reachable: false,
        refusalReason: unreachableRefusal.reason,
        refusalMessage: unreachableRefusal.message(request.key),
      };
    })
  );
}

/** One dispatch, refused or attempted. Never throws — a rejecting dispatcher becomes verdict "error", not a rejected promise, so `Promise.all` in `fanOut` needs no `allSettled`. */
async function dispatchOne(
  item: FanoutPlanItem,
  security: SecurityContext,
  dispatch: FanoutDispatcher
): Promise<FanoutPart> {
  const startedAt = Date.now();

  if (!item.reachable) {
    // THE PROPERTY: a refused key's dispatcher is never invoked. Nothing
    // below this branch calls `dispatch` at all.
    return {
      key: item.request.key,
      question: item.request.question,
      verdict: "refused",
      refusalReason: item.refusalReason,
      refusalMessage: item.refusalMessage,
      tookMs: Date.now() - startedAt,
    };
  }

  try {
    // `security` here is the exact object `fanOut` was called with — never
    // cloned, never re-derived, never unioned with anything. See this
    // file's header, property (a).
    const result = await dispatch(item.request.key, item.request.question, security);
    return {
      key: item.request.key,
      question: item.request.question,
      verdict: "ok",
      result,
      tookMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      key: item.request.key,
      question: item.request.question,
      verdict: "error",
      error: err instanceof Error ? err.message : String(err),
      tookMs: Date.now() - startedAt,
    };
  }
}

/**
 * THE COMBINER. Given the asker's already-resolved security context and a set
 * of {key, question} pairs — one department each (16.F.8), or (16.F.19) one
 * agent each — dispatch to every key that context may reach, CONCURRENTLY,
 * and combine the results — refused and errored parts included, never
 * dropped. See this file's header for the four properties this satisfies and
 * how, and for what `reachable`/`unreachableRefusal` are at each altitude.
 */
export async function fanOut(
  security: SecurityContext,
  requests: readonly FanoutRequest[],
  dispatch: FanoutDispatcher,
  reachable: FanoutReachCheck,
  unreachableRefusal: FanoutReachabilityRefusal
): Promise<FanoutResult> {
  const startedAt = Date.now();
  const plan = await planFanout(security, requests, reachable, unreachableRefusal);

  // THE CONCURRENCY PROPERTY. `plan.map(...)` calls `dispatchOne` for every
  // item in one synchronous pass — each reachable item's `dispatch(...)`
  // call is issued before any of them is awaited, because an async function
  // begins executing synchronously up to its first `await` the moment it is
  // invoked. `Promise.all` then waits for the slowest one, not the sum.
  // `dispatchOne` never rejects (it catches internally, see above), so
  // `Promise.all` is safe here — no `allSettled` needed.
  const parts = await Promise.all(plan.map((item) => dispatchOne(item, security, dispatch)));

  let okCount = 0;
  let refusedCount = 0;
  let erroredCount = 0;
  for (const part of parts) {
    if (part.verdict === "ok") okCount++;
    else if (part.verdict === "refused") refusedCount++;
    else erroredCount++;
  }

  return {
    parts,
    okCount,
    refusedCount,
    erroredCount,
    hasGaps: refusedCount + erroredCount > 0,
    tookMs: Date.now() - startedAt,
  };
}
