import type { SupabaseClient } from "@supabase/supabase-js";
// `.ts` on a relative import, deliberately — the same reason access.ts states
// for its own import of settings.ts. scripts/agent-links-probe.mjs and
// evals/agent-links.mjs load this module with raw Node, which does no
// extension resolution; scripts/check-eval-imports.mjs is what catches a
// regression here.
import { resolveIdentity, resolveIdentityFromContext, type BrainIdentity } from "./access.ts";

/**
 * §16.B.13 — LEVEL 4, agent -> agent, evaluated with the ORIGINAL USER's
 * rights, never the calling agent's.
 *
 * ── THE MISTAKE THIS FILE EXISTS TO NOT REPEAT ──────────────────────────────
 *
 * `serviceCallerExemption` (access.ts) used to exempt any caller holding a
 * service token, unconditionally — the Lark webhook is trusted
 * infrastructure and authenticates that way, but it is asking ON BEHALF of a
 * named person, and that person is who the whitelist is about. A service
 * token attests WHERE a request came from, not that it is on nobody's
 * behalf.
 *
 * Agent A calling agent B is the identical shape: A is trusted
 * infrastructure, asking for a person, and that person — never A — is who
 * reach into B is checked against. So `decideAgentCall` below never asks "is
 * A permitted" as a standalone question with its own answer; A only ever
 * gets to ask "does THIS PERSON reach B", exactly the question a direct human
 * request to B would ask, through the exact same function.
 *
 * ── TWO FACTS, COMPOSED, NOT REIMPLEMENTED ──────────────────────────────────
 *
 *   1. assistant_links (0131) — may A call B AT ALL. Structural, per pair of
 *      agents, says nothing about any one person.
 *   2. resolveIdentity(), called with the ORIGINAL USER's identity and the
 *      TARGET agent — the SAME function /api/brain/ask calls for a direct
 *      human request. Not a copy of its branches: this file calls it.
 *
 * Both must hold. Neither alone is level 4 — an open edge with no user check
 * is the historical bug; a user check against the CALLING agent instead of
 * the target is a different way to reach the same bug.
 *
 * ── WHY resolveIdentity() AND NOT A HAND-ROLLED RPC CALL ────────────────────
 *
 * `resolveIdentity` already carries: the service-caller guard (inert here,
 * see below), the missing-function fallback to `resolveIdentityLegacy` for
 * the migrate-before-deploy window, and fail-closed handling of a resolver
 * error. Calling the RPC directly here would mean re-deriving all three the
 * day any of them changes — the readFixtureDates() failure this repo keeps
 * re-learning, aimed at a permission check this time.
 *
 * `isServiceCaller` is never set on the options passed through. That is not
 * an oversight to revisit: an agent-to-agent call has no legitimate
 * "genuinely nobody" case the way a scheduled digest does, so
 * `serviceCallerExemption` must never fire on this path at all. Leaving it
 * unset means `!opts.isServiceCaller` is true and the exemption returns null
 * immediately, unconditionally — which is what SHOULD happen here, not a
 * coincidence being relied on. The real guard against an unnamed caller is
 * `no_user_identity`, below, checked BEFORE any round trip.
 */

export type AgentCallVerdict =
  | "allowed"
  | "no_user_identity"
  | "self_call"
  | "edge_not_allowed"
  | "user_not_permitted";

export interface AgentCallOptions {
  callerAgentKey: string;
  targetAgentKey: string;
  /** The ORIGINAL user, never the calling agent. At least one of these two must be set. */
  larkOpenId?: string | null;
  email?: string | null;
  /** Travels with the call unchanged — 16.F.10.2. Scopes employee_adjustments the same way a direct request would. */
  channelKey?: string | null;
  /** Pass-through only, matching tool_calls.conversation_id's own no-FK reasoning (0049) — may not exist yet when this fires. */
  conversationId?: string | null;
}

export interface AgentCallDecision {
  allowed: boolean;
  verdict: AgentCallVerdict;
  /**
   * The TARGET agent's identity resolution for this user — present whenever
   * a user was named and an edge existed, even on a refusal, so the reason is
   * traceable. Callers that proceed after `allowed: true` should read tool
   * access off `identity.tools` / `allowedToolNames(targetAgentKey, identity)`
   * exactly as the direct request path does — this file does not hand back a
   * second, parallel notion of what B may show.
   */
  identity?: BrainIdentity;
}

/**
 * THE DECISION, SEPARATE FROM THE FETCH — same split as
 * `resolveIdentityFromContext` / `resolveIdentity` in access.ts, and for the
 * identical reason stated there: `agent-links-probe.mjs` has to reach exactly
 * this logic from inside a raw, rolled-back transaction, where `edgeExists`
 * and `identity` are produced by direct SQL against the UNCOMMITTED state —
 * PostgREST cannot see a transaction it is not part of, so anything that goes
 * through `resolveAgentCall`'s own Supabase client would silently miss a
 * probe's constructed rows entirely, not merely fail to roll back.
 *
 * `identity` is already the resolved `BrainIdentity` — this function does not
 * take a raw `AccessContext` and does not know the jsonb shape
 * `resolve_access_context` returns. That knowledge lives in exactly one
 * place, `resolveIdentityFromContext`, and stays there.
 */
export function decideAgentCall(
  opts: Pick<AgentCallOptions, "callerAgentKey" | "targetAgentKey" | "larkOpenId" | "email">,
  edgeExists: boolean,
  identity: BrainIdentity | null
): AgentCallDecision {
  // Not delegation — an agent continuing its own reasoning loop needs no
  // grant to do so. Refused here, ahead of the table, so this can never be
  // read as "no edge configured yet" (edge_not_allowed) when the real reason
  // is that a self-call is not what this mechanism is for. The table's own
  // CHECK constraint (assistant_links_no_self_edge) is a backstop, not the
  // only place this is decided.
  if (opts.callerAgentKey === opts.targetAgentKey) {
    return { allowed: false, verdict: "self_call" };
  }

  // THE GUARD THIS ITEM GENERALISES. serviceCallerExemption's fix required a
  // NAMED PERSON for its exemption to be WITHHELD; level 4 has no exemption
  // to withhold in the first place. Falling through to resolveIdentity()
  // with neither hint set would hit its "unknown person" branch, which reads
  // BRAIN_ACCESS_MODE's allow_all default — the LIVE default — as permission.
  // An agent-to-agent call that names nobody is not "an unrecognised person"
  // in the sense allow_all exists to let through; it is a caller that never
  // named anyone, and granting that would make every future edge a way to
  // reach every capability the target agent has, for whichever access mode
  // happens to be configured. Refused unconditionally, before any round trip
  // that could reach that branch.
  if (!opts.larkOpenId && !opts.email) {
    return { allowed: false, verdict: "no_user_identity" };
  }

  if (!edgeExists) {
    return { allowed: false, verdict: "edge_not_allowed" };
  }

  if (!identity) {
    // Reachable only if a caller invokes this with edgeExists=true and no
    // identity — a caller bug (skipped the resolution step), not a state
    // resolveAgentCall below can produce. Fails closed rather than assuming
    // permission because the shape looks like it should have one.
    return { allowed: false, verdict: "user_not_permitted" };
  }

  // THE COMPOSITION. `identity.allowed` already carries 16.B.11's department
  // gate and 16.B.12's agent/source gate, resolved for the TARGET agent
  // because `identity` was resolved with `assistantKey: targetAgentKey` —
  // never re-derived here. A caller with `identity.allowed === true` reaches
  // B on their own rights exactly as if they had asked B directly; this
  // function has added only the fact that A was permitted to ask on their
  // behalf at all.
  return {
    allowed: identity.allowed,
    verdict: identity.allowed ? "allowed" : "user_not_permitted",
    identity,
  };
}

/**
 * The I/O half. Two round trips when an edge might exist (the edge lookup,
 * then the SAME resolve_access_context call a direct request to the target
 * agent would make) — level 4 has no caller today, so there is no hot path
 * to protect the way 16.B.16.4 protected the single-agent request path.
 * Every evaluation is logged, fire-and-forget, whatever the verdict.
 */
export async function resolveAgentCall(
  supabase: SupabaseClient,
  opts: AgentCallOptions
): Promise<AgentCallDecision> {
  // Both of these terminate before any round trip — see decideAgentCall's own
  // comments for why neither may be short-circuited by falling through to
  // resolveIdentity() instead.
  if (opts.callerAgentKey === opts.targetAgentKey || (!opts.larkOpenId && !opts.email)) {
    const decision = decideAgentCall(opts, false, null);
    logAgentCall(supabase, opts, decision);
    return decision;
  }

  const { data: edgeRows, error: edgeError } = await supabase
    .from("assistant_links")
    .select("caller_key")
    .eq("caller_key", opts.callerAgentKey)
    .eq("target_key", opts.targetAgentKey)
    .eq("status", "active")
    .limit(1);

  if (edgeError) {
    // Fail CLOSED on a resolver error, matching resolveIdentity's own
    // discipline: an unconfirmable edge is treated as no edge. The refusal is
    // visible and gets fixed; a silent grant on a database hiccup is not.
    console.error("[agent-links] assistant_links lookup failed", edgeError);
    const decision = decideAgentCall(opts, false, null);
    logAgentCall(supabase, opts, decision);
    return decision;
  }

  const edgeExists = (edgeRows ?? []).length > 0;
  if (!edgeExists) {
    const decision = decideAgentCall(opts, false, null);
    logAgentCall(supabase, opts, decision);
    return decision;
  }

  // THE REUSE THIS ITEM REQUIRES. Not resolve_access_context called by hand:
  // resolveIdentity() carries the missing-function fallback and the
  // fail-closed error handling too, so a change to either is inherited here
  // rather than re-derived. isServiceCaller is left unset — see this file's
  // header for why that must never be set to true on this path.
  const identity = await resolveIdentity(supabase, {
    larkOpenId: opts.larkOpenId ?? null,
    email: opts.email ?? null,
    channelKey: opts.channelKey ?? null,
    assistantKey: opts.targetAgentKey,
  });

  const decision = decideAgentCall(opts, true, identity);
  logAgentCall(supabase, opts, decision);
  return decision;
}

/**
 * Fire-and-forget, matching `touchEmployee` (access.ts): a logging failure
 * must never be the reason a call is refused, delayed, or double-evaluated.
 * Never the result payload — assistant_calls (0131) records the VERDICT, not
 * what the target agent returned, the same discipline tool_calls (0049)
 * applies to result_summary vs a full result.
 */
function logAgentCall(
  supabase: SupabaseClient,
  opts: Pick<AgentCallOptions, "callerAgentKey" | "targetAgentKey" | "channelKey" | "conversationId">,
  decision: AgentCallDecision
): void {
  void supabase
    .from("assistant_calls")
    .insert({
      caller_key: opts.callerAgentKey,
      target_key: opts.targetAgentKey,
      employee_id: decision.identity?.employee?.id ?? null,
      channel_key: opts.channelKey ?? null,
      conversation_id: opts.conversationId ?? null,
      verdict: decision.verdict,
      reason: decision.identity?.reason ?? null,
    })
    .then(({ error }) => {
      if (error) console.error("[agent-links] assistant_calls insert failed", error);
    });
}

// resolveIdentityFromContext is re-exported for exactly one reader:
// agent-links-probe.mjs constructs a BrainIdentity from a raw
// resolve_access_context jsonb the same way department-gate-probe.mjs does,
// inside a transaction PostgREST cannot see into. Importing it from access.ts
// directly would work identically; re-exporting here means the probe has one
// import line for both halves of this file's own logic instead of two files
// to know about.
export { resolveIdentityFromContext };
