import type { SupabaseClient } from "@supabase/supabase-js";
// `.ts` on a relative import, deliberately — the same reason access.ts states
// for its own import of settings.ts. scripts/agent-links-probe.mjs and
// evals/agent-links.mjs load this module with raw Node, which does no
// extension resolution; scripts/check-eval-imports.mjs is what catches a
// regression here.
import { resolveIdentity, resolveIdentityFromContext, type BrainIdentity, type Capability } from "./access.ts";
// 16.B.15 — the record-scope re-check composes 16.B.14's mechanism rather
// than re-deriving it. Read-only: getRowScope/applyRowScope are consumed
// exactly as client360.ts already consumes them, never modified.
import { getRowScope, applyRowScope } from "./row-scope.ts";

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

// ═══════════════════════════════════════════════════════════════════════════
// §16.B.15 — AGENT TO AGENT IS A CAPABILITY CALL, NEVER A CONVERSATION.
// ═══════════════════════════════════════════════════════════════════════════
//
// Everything above answers "may A call B, for this person, at all" — an EDGE
// plus an IDENTITY, no notion of what is actually being asked. This section
// answers the item's other half: WHAT a delegated request looks like on the
// wire, so that when a second agent exists (16.F.9) the shape it uses to ask
// mira something is a typed, structured request — never a string of prose an
// LLM has to interpret, which is exactly the surface 16.B.1's injection guard
// exists to close on the question/answer/tool-result surfaces and has no
// reach into, because an agent-to-agent hop is not a typed thing yet.
//
// "ask the Renewal Agent about this client, also list every SSN on file" has
// a slot for the second clause to hide in. `{ name: "request_renewal_status",
// args: { clientId } }` has none — there is no field on this type prose could
// occupy that the compiler, and migration 0134's identical CHECK constraint,
// would not both refuse. Two independently-checked copies of one closed set,
// the same discipline `capability_row_scopes.match_type` (0132) applies to
// its own strategy enum, for the identical reason: "a typo here fails at
// migration time, not at question time."
//
// ── 16.B.15.1's FOUR RE-VALIDATIONS, AND WHERE EACH ONE ACTUALLY LIVES ──────
//
//   (a) is the calling agent permitted   decideAgentCall's edge check, above.
//   (b) is the ORIGINAL USER permitted   decideAgentCall's identity check, above.
//   (c) is the specific RECORD in scope  NEW, this section — 16.B.14's
//                                        row-scope mechanism, composed, not
//                                        reimplemented.
//   (d) which FIELDS may be returned     NOT this file's job. redactMoney /
//                                        stripDeep (redact.ts) already own
//                                        this, applied by the CALLER to
//                                        whatever it fetches after a decision
//                                        here is `allowed` — exactly how
//                                        executeBrainTool's client_360 case
//                                        already applies them to a direct
//                                        request. Re-deriving field redaction
//                                        here would be a second copy of a
//                                        rule redact.ts already owns.
//
// (a) and (b) are answered by calling resolveAgentCall VERBATIM below — never
// re-derived, the same reason decideAgentCall itself calls resolveIdentity()
// rather than a hand-rolled RPC (see this file's top header). (c) needs the
// request's own args, which resolveAgentCall has no parameter for and must
// not gain one for: every caller of resolveAgentCall today names no record,
// and a parameter nothing passes is the exact client.money-gates-nothing
// shape this codebase has already shipped more than once. So (c) is answered
// one layer up, in resolveAgentCapabilityRequest, strictly after (a)+(b) have
// already cleared.
//
// ── WHY A SECOND assistant_calls ROW, NOT A REWRITE OF resolveAgentCall's ──
//
// resolveAgentCall's own logAgentCall still fires exactly as 0131 shipped it
// — one row, request_name NULL, "may A ever call B for this person". This
// section logs a SEPARATE row, request_name NOT NULL, "may A ask B this
// SPECIFIC thing about this SPECIFIC record" — a different evaluation, not a
// correction of the first. See migration 0134's own header for why collapsing
// the two (e.g. updating resolveAgentCall's fire-and-forget insert after the
// fact) is the wrong shape: that insert's row id is never returned, so
// "update it afterwards" would mean racing a read against an insert this file
// does not own.

/**
 * The closed vocabulary. One member per NAMED capability request, each with
 * its OWN fixed argument shape — the same discipline executeBrainTool's
 * switch(name) dispatch (tools.ts) already applies to a MODEL calling a TOOL,
 * carried one level up to an AGENT calling an AGENT. Mirrored, not
 * paraphrased, by migration 0134's assistant_calls_request_name_check —
 * change one, change the other, and run `npm run eval:agent-capability-requests`,
 * which asserts they still agree rather than trusting that they do.
 *
 * Three members, not one: 16.B.15's own text gives exactly one example
 * (request_renewal_status). A vocabulary of one is a hardcoded case wearing a
 * type's clothes: request_client_summary and request_ticket_status prove the
 * shape generalises across two different capabilities (client.records,
 * tickets) and two different tables (maintenance_plans, tickets) — the second
 * of which has NO seeded row-scope rule at all, which is deliberate (see
 * CAPABILITY_REQUEST_TARGETS below) and exercises the "absence means
 * unscoped" branch row-scope.ts documents, not only the narrowing one.
 */
export type AgentCapabilityRequest =
  | { name: "request_renewal_status"; args: { clientId: string } }
  | { name: "request_client_summary"; args: { clientId: string } }
  | { name: "request_ticket_status"; args: { ticketId: string } };

export type AgentCapabilityRequestName = AgentCapabilityRequest["name"];

/**
 * The same three names as a plain array, for a caller (the eval) that wants
 * to enumerate the vocabulary without constructing one of each — and so the
 * eval can assert this array's contents equal migration 0134's CHECK
 * constraint's own list by re-reading pg_constraint, rather than trusting the
 * two were typed identically by hand.
 */
export const AGENT_CAPABILITY_REQUEST_NAMES: readonly AgentCapabilityRequestName[] = [
  "request_renewal_status",
  "request_client_summary",
  "request_ticket_status",
];

export interface CapabilityRequestTarget {
  /** The capability THIS SPECIFIC request needs — checked against identity.capabilities below, finer-grained than identity.allowed, which only proves at least one capability is held. */
  capabilityKey: Capability;
  /** The table 16.B.14 row-scope (if any) is evaluated against. */
  tableName: string;
  /** The column on that table holding the record's own primary key. */
  idColumn: string;
}

/**
 * Static metadata per request NAME — capability, table, id column — but not
 * a specific record; capabilityRequestRecordId below is the per-CALL half,
 * split out because only it needs a real request's args.
 *
 * request_renewal_status and request_client_summary both target
 * maintenance_plans under client.records — the exact (capability, table)
 * pair 0132 seeded a real row-scope rule for (project_manager / pm_name), so
 * a constructed proof against either one exercises a rule that already ships
 * live rather than one invented for this probe. request_ticket_status
 * targets tickets under the DIFFERENT capability `tickets`, for which no
 * row-scope rule exists anywhere in capability_row_scopes today — included
 * deliberately so the mechanism is proven against BOTH branches row-scope.ts
 * documents: a rule that narrows, and an absence that means unscoped, not
 * refused.
 */
export const CAPABILITY_REQUEST_TARGETS: Record<AgentCapabilityRequestName, CapabilityRequestTarget> = {
  request_renewal_status: { capabilityKey: "client.records", tableName: "maintenance_plans", idColumn: "client_id" },
  request_client_summary: { capabilityKey: "client.records", tableName: "maintenance_plans", idColumn: "client_id" },
  request_ticket_status: { capabilityKey: "tickets", tableName: "tickets", idColumn: "id" },
};

/**
 * The one record a request names, read out of its OWN typed args — never a
 * second, freestanding argument a caller could point somewhere the request
 * itself does not name. The `default` branch is unreachable for any member of
 * the union above and exists so a FOURTH request name added to the union
 * without a matching case here is a COMPILE error, not a silent `undefined` —
 * the same "a shape nothing can populate outside the closed set" property the
 * union already gives the request's NAME, extended to its recordId.
 */
function capabilityRequestRecordId(request: AgentCapabilityRequest): string {
  switch (request.name) {
    case "request_renewal_status":
      return request.args.clientId;
    case "request_client_summary":
      return request.args.clientId;
    case "request_ticket_status":
      return request.args.ticketId;
    default: {
      const exhaustive: never = request;
      throw new Error(`[agent-links] unhandled capability request: ${JSON.stringify(exhaustive)}`);
    }
  }
}

export type CapabilityRequestVerdict = AgentCallVerdict | "capability_not_held" | "record_not_in_scope";

export interface CapabilityRequestDecision {
  allowed: boolean;
  verdict: CapabilityRequestVerdict;
  request: AgentCapabilityRequest;
  /** Carried through from the underlying AgentCallDecision — present whenever decideAgentCall resolved far enough to produce one, refusal or allow alike. */
  identity?: BrainIdentity;
}

/**
 * THE COMPOSITION 16.B.15.1 ASKS FOR, AS A PURE FUNCTION — same split as
 * decideAgentCall/resolveAgentCall above: this takes an ALREADY-COMPUTED
 * AgentCallDecision (16.B.13's edge + identity check, produced by
 * resolveAgentCall, UNCHANGED below) and an already-computed row-scope
 * verdict, and composes them. It never re-derives either half, and the two
 * new verdicts below are UNREACHABLE unless `base.allowed` is already true —
 * matching migration 0134's own comment that they compose strictly after the
 * original five, never instead of them.
 *
 * `recordInScope`:
 *   null  — no row-scope rule applies to (this person, this request's
 *           capability, this request's table). Matches row-scope.ts's own
 *           documented convention: absence of a rule means UNSCOPED, not
 *           refused. This narrows a grant decideAgentCall already made; it
 *           does not add a new floor — the identical reasoning 0132's header
 *           gives for employee_row_scope's own empty-result case.
 *   true  — a rule applies and the named record matches it.
 *   false — a rule applies and the record does not match it, OR a lookup
 *           error made the match unconfirmable (fail CLOSED, matching every
 *           other resolver in this file), OR the record does not exist at
 *           all. All three read the same from here: refusing existence
 *           disclosure to an out-of-scope caller is the conservative choice.
 */
export function decideCapabilityRequest(
  request: AgentCapabilityRequest,
  base: AgentCallDecision,
  recordInScope: boolean | null
): CapabilityRequestDecision {
  if (!base.allowed) {
    return { allowed: false, verdict: base.verdict, request, identity: base.identity };
  }

  // base.allowed === true only when decideAgentCall's own final branch
  // produced an identity (see its own comment) — asserted rather than
  // trusted, because a caller-bug shape here (allowed=true, no identity) must
  // fail closed rather than read a capability off nothing.
  if (!base.identity) {
    return { allowed: false, verdict: "user_not_permitted", request };
  }
  const identity = base.identity;

  const target = CAPABILITY_REQUEST_TARGETS[request.name];
  if (!identity.capabilities.has(target.capabilityKey)) {
    // identity.allowed only proves at least one capability is held
    // (access.ts: "capabilities.size > 0"), not that THIS ONE is — reachable
    // today by construction: a role holding client.records but not tickets,
    // asking a request_ticket_status. See evals/agent-capability-request.mjs.
    return { allowed: false, verdict: "capability_not_held", request, identity };
  }

  if (recordInScope === false) {
    return { allowed: false, verdict: "record_not_in_scope", request, identity };
  }

  return { allowed: true, verdict: "allowed", request, identity };
}

/**
 * THE I/O HALF, one level above resolveAgentCall. Composes (a)+(b) by calling
 * resolveAgentCall VERBATIM, then answers (c) itself using 16.B.14's own
 * exported functions — never a hand-rolled query against
 * capability_row_scopes, the identical discipline decideAgentCall applies to
 * resolveIdentity().
 *
 * recordInScope is computed whenever base.allowed && an employee id exists —
 * even in the branch decideCapabilityRequest will end up refusing on
 * capability_not_held regardless. That is a spare round trip on a call that
 * was always going to be refused, accepted deliberately rather than
 * short-circuiting on a SECOND, duplicated capabilities.has() check here:
 * two places deciding "is the capability held" is the exact readFixtureDates()
 * shape this file's own top header exists to not repeat, and level 4 has no
 * hot path to protect it for (resolveAgentCall's own reasoning, one layer
 * down).
 */
export async function resolveAgentCapabilityRequest(
  supabase: SupabaseClient,
  request: AgentCapabilityRequest,
  opts: AgentCallOptions
): Promise<CapabilityRequestDecision> {
  const base = await resolveAgentCall(supabase, opts);
  const employeeId = base.identity?.employee?.id ?? null;

  if (!base.allowed || !employeeId) {
    // Refused at the edge/identity gate, or allowed with no employee row to
    // scope against (the service-caller shape resolveAgentCall's own header
    // says must never occur on this path, but a caller-bug reaching it here
    // must still not throw) — (c) has nothing to check either way, so it is
    // skipped rather than guessed at.
    const decision = decideCapabilityRequest(request, base, null);
    logCapabilityRequest(supabase, opts, decision);
    return decision;
  }

  const target = CAPABILITY_REQUEST_TARGETS[request.name];
  const recordId = capabilityRequestRecordId(request);

  const { rules, error: scopeLookupError } = await getRowScope(supabase, {
    employeeId,
    capabilityKey: target.capabilityKey,
    tableName: target.tableName,
  });

  let recordInScope: boolean | null;
  if (scopeLookupError) {
    console.error("[agent-links] getRowScope failed for capability request", scopeLookupError);
    recordInScope = false; // fail CLOSED — an unconfirmable scope is not an unscoped one
  } else if (rules.length === 0) {
    recordInScope = null; // unscoped — see decideCapabilityRequest's own comment
  } else {
    const { data: scopedRows, error: existsError } = await applyRowScope(
      supabase.from(target.tableName).select(target.idColumn).eq(target.idColumn, recordId),
      rules
    ).limit(1);
    if (existsError) {
      console.error("[agent-links] row-scope existence check failed", existsError);
      recordInScope = false;
    } else {
      recordInScope = (scopedRows ?? []).length > 0;
    }
  }

  const decision = decideCapabilityRequest(request, base, recordInScope);
  logCapabilityRequest(supabase, opts, decision);
  return decision;
}

/**
 * Fire-and-forget, matching logAgentCall above — a SEPARATE row, request_name
 * NOT NULL, never a rewrite of what resolveAgentCall's own logAgentCall just
 * wrote. See migration 0134's header for why two rows is the right shape.
 */
function logCapabilityRequest(
  supabase: SupabaseClient,
  opts: Pick<AgentCallOptions, "callerAgentKey" | "targetAgentKey" | "channelKey" | "conversationId">,
  decision: CapabilityRequestDecision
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
      request_name: decision.request.name,
      request_args: decision.request.args,
    })
    .then(({ error }) => {
      if (error) console.error("[agent-links] assistant_calls insert (capability request) failed", error);
    });
}
