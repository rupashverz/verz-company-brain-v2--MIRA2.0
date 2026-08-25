import type { SupabaseClient } from "@supabase/supabase-js";
// 16.F.14. Type-only, same as the SupabaseClient import above — erased by
// Node's type-stripping, so this stays true to "no imports beyond the
// Supabase type" at runtime: nothing is actually loaded, so access.ts's own
// settings.ts/supabase.ts imports never enter this module's dependency graph
// either. See access.ts's header for what CapabilitySet/ToolNameSet are.
import type { ToolNameSet } from "./access.ts";

/**
 * §16.B.8 — policy as enforceable data, not prose.
 *
 * ── ONE TABLE, ONE READER, ONE CALL SITE ────────────────────────────────────
 *
 * `policies` (migration 0133) is the data; this file is the reader; the one
 * call site is `app/api/brain/ask/route.ts`, immediately after `tools` is
 * resolved. Shipped together, per this item's own text: "the version that
 * works is a table the gateway reads and refuses against, shipped with its
 * reader in the same commit." See 0133's header for why the seeded rule is
 * PERMISSIONS.md's only stated rule, why it is an allowlist rather than a
 * denylist, and what this deliberately does not cover (16.B.3's risk tiers,
 * 16.E.8's learned-strategy scope, an admin UI, multi-policy priority).
 *
 * ── THE DECISION, SEPARATE FROM THE FETCH ───────────────────────────────────
 *
 * Same split as `resolveIdentityFromContext`/`resolveIdentity` (access.ts) and
 * `decideAgentCall`/`resolveAgentCall` (agent-links.ts), for the identical
 * reason stated in both: `evals/policy.mjs` exercises `evaluateToolCallPolicies`
 * exhaustively, in memory, against hand-built rows — a suite that reimplemented
 * "what counts as a violation" would prove the suite agrees with itself, the
 * readFixtureDates() failure aimed at a permission gate one level down from
 * where access.ts and agent-links.ts already point it.
 *
 * ── WHY THIS FILE HAS NO IMPORTS BEYOND THE SUPABASE TYPE ───────────────────
 *
 * (Plus one more type-only one, 16.F.14's `ToolNameSet` from `./access.ts` —
 * erased at compile time, so it changes nothing about what loads at runtime.
 * Kept out of this rule's title because the rule is about VALUE imports:
 * `access.ts` itself pulls in `settings.ts`, and this file still never does.)
 *
 * `lib/brain/tools.ts` (brainTools, the full tool registry) would be the
 * obvious place to source "every tool that exists" for the service-caller
 * fallback below — and it is deliberately NOT imported here. `tools.ts`
 * itself imports `@/lib/brain/client360`, `@/lib/brain/website360` and others
 * via path aliases, which raw Node cannot resolve (no tsconfig awareness) —
 * exactly the trap access.ts's own header warns about for `lib/brain/llm/`,
 * and the reason access.ts and agent-links.ts import each other and
 * `settings.ts` only via relative `.ts` paths. `evals/policy.mjs` loads this
 * module directly with raw Node, so an `@/`-aliased transitive import here
 * would break it the same way, and `check-eval-imports.mjs` exists precisely
 * to catch that class of regression. See `checkToolCallPolicies` below for
 * how the service-caller case is handled without it.
 */

/** The three actions 16.B.8's own text names. */
export type PolicyActionKind = "refuse" | "require_approval" | "flag";

/** One row of `policies`, as read off the table. */
export interface PolicyRow {
  policy_key: string;
  scope: string;
  condition_type: string;
  condition: unknown;
  action: PolicyActionKind;
  reason: string;
  active: boolean;
}

export interface PolicyDecision {
  verdict: "allow" | PolicyActionKind;
  /** Which row produced this verdict — absent only for `allow`. */
  policyKey?: string;
  /** Machine-readable, for `access_refusals.reason` and the JSON response. */
  reason?: string;
  /** Human-facing sentence — the seeded row's own `reason` column. */
  message?: string;
  /** Operator-facing: which tool name(s) triggered it. Never shown to the asker. */
  detail?: string;
}

const ALLOW: PolicyDecision = { verdict: "allow" };

/**
 * Several fired policies resolve to the single MOST SEVERE action rather than
 * being reported individually — deliberately simple while exactly one rule
 * exists to fire at all (0133's own "what this does not do" #3). `flag` never
 * outranks a refusal: a request that is both refused and flagged is refused,
 * not flagged-and-let-through.
 */
const SEVERITY: Record<PolicyActionKind, number> = { flag: 1, require_approval: 2, refuse: 3 };

/**
 * ONE strategy live today — tool_not_in_allowed_set — the same "checked
 * enum, one live value" discipline `capability_row_scopes.match_type` (0132)
 * uses, so a second strategy is an ADD CONSTRAINT away, not a schema
 * redesign.
 *
 * AN UNRECOGNISED condition_type FAILS CLOSED (every offered tool counts as a
 * violation), not open. A CHECK constraint on the table can accept a new
 * value before this switch learns it — the same migrate-before-deploy gap
 * 0129 documents for `reaches_department`, pointed at a policy row instead of
 * a permission bit. Treating a rule this code cannot read as SATISFIED would
 * be the exact defect 16.B.8 exists to close, recreated one layer down: "a
 * rule nothing enforces is a comment."
 */
function violatingToolNames(policy: PolicyRow, toolNames: string[]): string[] {
  switch (policy.condition_type) {
    case "tool_not_in_allowed_set": {
      const raw = (policy.condition as { allowed_tool_names?: unknown } | null)?.allowed_tool_names;
      const allowed = new Set(Array.isArray(raw) ? raw.filter((n): n is string => typeof n === "string") : []);
      return toolNames.filter((t) => !allowed.has(t));
    }
    default:
      return toolNames.slice();
  }
}

/**
 * THE DECISION. Pure, synchronous, no I/O — `evals/policy.mjs` calls this
 * directly with hand-built `PolicyRow[]` to exercise every branch, including
 * ones no live data can produce (there is exactly one active row today).
 *
 * Only `scope === "tool_call"` rows are considered, so a caller may pass every
 * active policy without pre-filtering and get the right answer regardless of
 * what other scopes exist by the time 16.B.3/16.E.8 add them.
 *
 * `toolNames: Iterable<string>` STAYS unbranded (16.F.14) — deliberately, not
 * an oversight. This function does not sit beside a same-shaped sibling
 * parameter the way `checkToolCallPolicies`'s `offeredTools` sits beside
 * `security.capabilities`: there is nothing here to swap it WITH. It is a
 * pure evaluator over "some collection of tool-name strings", proven against
 * hand-built `PolicyRow[]` fixtures that have no reason to know or care
 * whether the caller's tool names arrived as a `ToolNameSet`, a plain array,
 * or anything else iterable — narrowing this to `ToolNameSet` would only
 * make the function harder to test for no hazard closed. It still accepts a
 * `ToolNameSet` unchanged: a branded set is still an `Iterable<string>`.
 */
export function evaluateToolCallPolicies(policies: PolicyRow[], toolNames: Iterable<string>): PolicyDecision {
  const names = [...toolNames];
  let worst: PolicyDecision = ALLOW;
  let worstSeverity = 0;

  for (const policy of policies) {
    if (!policy.active || policy.scope !== "tool_call") continue;

    const offending = violatingToolNames(policy, names);
    if (offending.length === 0) continue;

    const severity = SEVERITY[policy.action] ?? 0;
    if (severity <= worstSeverity) continue;

    worstSeverity = severity;
    worst = {
      verdict: policy.action,
      policyKey: policy.policy_key,
      reason: `policy:${policy.policy_key}`,
      message: policy.reason,
      detail: `not covered by policy "${policy.policy_key}": ${offending.join(", ")}`,
    };
  }

  return worst;
}

/** PostgREST's "no such table" (PGRST205) and Postgres's own 42P01, undefined_table. */
function isMissingRelation(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  if (code === "PGRST205" || code === "42P01") return true;
  return /could not find the table|does not exist|schema cache/i.test(error.message ?? "");
}

/**
 * THE I/O HALF.
 *
 * `offeredTools` mirrors `allowedToolNames()`'s own return shape exactly, and
 * the one live caller passes the SAME value it already computed: `undefined`
 * means "not resolved for this request" — today that is only
 * `identity.isServiceCaller ? undefined : await allowedToolNames(...)` in
 * route.ts, the documented "16.B.18.3 NAMED HOLE": a service caller is
 * offered every tool in the registry, unfiltered, current behaviour and not
 * fixed by this item. This function INHERITS that gap rather than closing it
 * a different way for policy specifically — it does not reconstruct "every
 * tool that exists" from `assistant_tools` or by importing `tools.ts` (see
 * this file's header for why the latter would also break raw-Node
 * loadability). A policy check that quietly used a DIFFERENT notion of "all
 * tools" than the reasoner's own fallback would be the exact two-sources-of-
 * truth failure this codebase keeps re-learning, applied to a permission
 * gate. Closing 16.B.18.3 for real is 16.D.2's job, not this one's.
 *
 * FAILS CLOSED on a genuine read error, matching `resolveIdentity`'s own
 * discipline for `resolve_access_context`: a policy table this code cannot
 * read must not be read as "no rules apply". The ONE exception is the table
 * not existing yet at all (`isMissingRelation`) — the migrate-before-deploy
 * window `isMissingFunction` (access.ts) and `0129`'s own header name at
 * length: `supabase db push` and the matching deploy do not land atomically,
 * and this function may run against a database that has not been migrated
 * yet. Absence, and ONLY absence, defers to the behaviour that ran
 * yesterday — allow, because there was no policy check at all before this
 * item — exactly `isMissingFunction`'s contract, applied one table over.
 *
 * `offeredTools: ToolNameSet | undefined` (16.F.14), not a bare `Set<string>`
 * — this is the live call site (`route.ts`) handing over `security.allowedTools`
 * directly, the exact same value `direct.run()` and the fast path also read
 * off the same `SecurityContext`. Branded so a future edit cannot reach for
 * `security.capabilities` here by mistake and have it type-check.
 * `evaluateToolCallPolicies` below stays a plain `Iterable<string>` on
 * purpose — see its own comment.
 */
export async function checkToolCallPolicies(
  supabase: SupabaseClient,
  offeredTools: ToolNameSet | undefined
): Promise<PolicyDecision> {
  if (!offeredTools) return ALLOW;

  const { data, error } = await supabase
    .from("policies")
    .select("policy_key, scope, condition_type, condition, action, reason, active")
    .eq("scope", "tool_call")
    .eq("active", true);

  if (error) {
    if (isMissingRelation(error)) {
      console.warn(
        "[policy] policies table not found — treating as no policy configured (the migrate-before-deploy " +
          "window; see access.ts's isMissingFunction for the same contract one layer up). " +
          "Apply supabase/migrations/0133_policies.sql."
      );
      return ALLOW;
    }
    console.error("[policy] could not read policies", error);
    return {
      verdict: "refuse",
      reason: "policy_unavailable",
      message: "This request could not be checked against policy, so it cannot proceed. Ask Rupash if this persists.",
      detail: error.message,
    };
  }

  return evaluateToolCallPolicies((data ?? []) as PolicyRow[], offeredTools);
}

// ═══════════════════════════════════════════════════════════════════════════
// §16.B.3 — ACTION RISK TIERS MADE ARCHITECTURAL, NOT CONVENTIONAL.
// ═══════════════════════════════════════════════════════════════════════════
//
// docs/PERMISSIONS.md states one concrete rule (0133's header already
// established this by reading the whole document): `ai_actions.risk_tier`
// ('low' | 'medium' | 'high'), `requires_approval`, and "medium/high risk
// actions check requires_approval and block on a human setting status =
// 'approved' ... before executing." Migration 0135 makes that rule data, the
// same shape 0133 gave the tool-offering rule, in the `ai_action` scope and
// `risk_tier_requires_approval` condition_type it reserved for exactly this.
//
// ── THE NAMING DISCREPANCY, RECONCILED (asked for explicitly by this item) ─
//
// This item's own roadmap text reads "READ -> RECOMMEND -> ACT -> HIGH-RISK,
// approval required from ACT upward" — four names that appear NOWHERE else:
// not in docs/PERMISSIONS.md, not on ai_actions.risk_tier's own column
// comment (real schema since 0003, predating this roadmap item's prose).
// PERMISSIONS.md and the schema agree on a three-way low/medium/high
// vocabulary with worked examples per tier. Schema wins here — see migration
// 0135's header for the full reasoning — and the mapping is:
//
//   READ       an ordinary tool call, never an ai_actions row. Already
//              governed by evaluateToolCallPolicies above; untouched by this
//              section.
//   RECOMMEND  risk_tier = 'low' ("Default requires_approval = false once
//              the system has a track record").
//   ACT        risk_tier = 'medium' ("Default requires_approval = true
//              until there's enough history").
//   HIGH-RISK  risk_tier = 'high' ("Always requires_approval = true, no
//              exceptions, regardless of AI confidence").
//
// "Approval required from ACT upward" and "medium/high risk actions ...
// block on a human setting status = 'approved'" are the same sentence in two
// vocabularies, not two different rules.
//
// ── WHY THIS TAKES ONE SUBJECT, NOT AN ITERABLE ─────────────────────────────
//
// evaluateToolCallPolicies evaluates every tool name a single conversation
// might offer, because a conversation genuinely offers several at once. An
// ai_actions row is proposed and executed individually — there is no batch of
// actions being decided on together — so evaluateActionRiskPolicies below
// takes exactly one ActionRiskSubject. A different shape from its sibling
// for a real reason, not an inconsistency: see this file's own top header for
// why a fourth shape must not be invented where an existing one already fits,
// which is exactly why every other part of this section (PolicyRow, the
// PolicyDecision return type, the pure/IO split, ALLOW, SEVERITY,
// isMissingRelation) is REUSED rather than re-declared.
//
// ── SAME ALLOWLIST DISCIPLINE AS tool_not_in_allowed_set ────────────────────
//
// The condition names the SAFE side (`tiers_not_requiring_approval`), not the
// dangerous one. A tier absent from that list — medium, high, or one nobody
// has named yet — requires approval by construction, the identical reasoning
// 0133 gives for allowlisting tool names rather than denylisting them: a
// hand-maintained "these are dangerous" list fails OPEN the moment a new tier
// arrives and nobody updates it.
//
// ── WHERE THIS IS NOT WIRED, AND WHY THAT IS CORRECT TODAY ──────────────────
//
// There is no route.ts call site for this pair. checkToolCallPolicies answers
// "which tools may this conversation be OFFERED" — a question every request
// already has an answer to. checkActionRiskPolicies answers "may THIS
// PROPOSED ACTION execute now" — a question with no real subject anywhere in
// this codebase: the system is read-only by design (CLAUDE.md's own section,
// verified in code), no tool call ever inserts an ai_actions row, and
// measured live 2026-08-24, ai_actions has 0 rows. The real call site is
// Phase 8's action-execution dispatcher — the future analogue of
// executeBrainTool's switch(name) dispatch in tools.ts, but for actions
// instead of read-only tools — which does not exist yet. Forcing a call site
// into route.ts today would check a fabricated subject against a real gate
// and read as more finished than it is; the same restraint
// resolveAgentCapabilityRequest (agent-links.ts) already shows, fully built
// and fully tested with zero live callers because no second agent exists yet
// either. scripts/action-risk-tiers-probe.mjs and evals/action-risk-tiers.mjs
// are where this is proven instead — a constructed case, not a live one,
// stated as exactly that rather than oversold.

/**
 * The one proposed action being evaluated — never a full `ai_actions` row.
 * `status` mirrors that table's own column: `undefined`/`null` and any value
 * other than `'approved'` are read identically (not yet cleared by a human);
 * this function does not know or care about `pending` vs `rejected` vs
 * `executed` as distinct states, only whether `'approved'` has been reached.
 */
export interface ActionRiskSubject {
  riskTier: string;
  status?: string | null;
}

/**
 * ONE strategy live today — risk_tier_requires_approval — checked enum, same
 * "one live value" discipline as violatingToolNames' own switch. An
 * unrecognised condition_type returns the EMPTY safe set, so every tier is
 * read as requiring approval: fails closed, never open, matching
 * violatingToolNames' identical default branch for the tool_call scope.
 */
function tiersNotRequiringApproval(policy: PolicyRow): Set<string> {
  switch (policy.condition_type) {
    case "risk_tier_requires_approval": {
      const raw = (policy.condition as { tiers_not_requiring_approval?: unknown } | null)
        ?.tiers_not_requiring_approval;
      return new Set(Array.isArray(raw) ? raw.filter((t): t is string => typeof t === "string") : []);
    }
    default:
      return new Set();
  }
}

/**
 * THE DECISION. Pure, synchronous, no I/O — mirrors evaluateToolCallPolicies
 * exactly: same severity resolution (SEVERITY, defined above), same ALLOW
 * sentinel, same "several fired policies resolve to the single most severe
 * action" rule. scripts/action-risk-tiers-probe.mjs calls this directly
 * inside a rolled-back transaction with a constructed subject, because no
 * real ACT-tier or HIGH-RISK-tier action exists to construct one from.
 *
 * Only `scope === "ai_action"` rows are considered, so a caller may pass
 * every active policy without pre-filtering — identical contract to
 * evaluateToolCallPolicies for `scope === "tool_call"`.
 */
export function evaluateActionRiskPolicies(policies: PolicyRow[], subject: ActionRiskSubject): PolicyDecision {
  let worst: PolicyDecision = ALLOW;
  let worstSeverity = 0;

  for (const policy of policies) {
    if (!policy.active || policy.scope !== "ai_action") continue;

    const safe = tiersNotRequiringApproval(policy);
    if (safe.has(subject.riskTier)) continue;
    if (subject.status === "approved") continue;

    const severity = SEVERITY[policy.action] ?? 0;
    if (severity <= worstSeverity) continue;

    worstSeverity = severity;
    worst = {
      verdict: policy.action,
      policyKey: policy.policy_key,
      reason: `policy:${policy.policy_key}`,
      message: policy.reason,
      detail:
        `risk tier "${subject.riskTier}" is not cleared to execute without approval by policy "${policy.policy_key}"` +
        (subject.status ? ` (status: ${subject.status})` : " (no status set)"),
    };
  }

  return worst;
}

/**
 * THE I/O HALF. Same shape as checkToolCallPolicies: `subject === undefined`
 * means "no action is being proposed on this call" and short-circuits with
 * zero round trips — there is no live caller today that would ever pass
 * anything else, matching that function's own service-caller short circuit.
 * Same fail-closed discipline on a genuine read error, and the same single
 * exception for the table not existing yet at all (the migrate-before-deploy
 * window `isMissingRelation` exists to handle, unchanged, reused verbatim).
 */
export async function checkActionRiskPolicies(
  supabase: SupabaseClient,
  subject: ActionRiskSubject | undefined
): Promise<PolicyDecision> {
  if (!subject) return ALLOW;

  const { data, error } = await supabase
    .from("policies")
    .select("policy_key, scope, condition_type, condition, action, reason, active")
    .eq("scope", "ai_action")
    .eq("active", true);

  if (error) {
    if (isMissingRelation(error)) {
      console.warn(
        "[policy] policies table not found — treating as no policy configured (16.B.3, ai_action scope; " +
          "see checkToolCallPolicies for the identical migrate-before-deploy contract). " +
          "Apply supabase/migrations/0135_action_risk_tiers.sql."
      );
      return ALLOW;
    }
    console.error("[policy] could not read ai_action policies", error);
    return {
      verdict: "refuse",
      reason: "policy_unavailable",
      message: "This action could not be checked against policy, so it cannot proceed. Ask Rupash if this persists.",
      detail: error.message,
    };
  }

  return evaluateActionRiskPolicies((data ?? []) as PolicyRow[], subject);
}
