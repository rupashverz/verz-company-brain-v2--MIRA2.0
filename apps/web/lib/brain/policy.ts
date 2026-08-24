import type { SupabaseClient } from "@supabase/supabase-js";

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
 */
export async function checkToolCallPolicies(
  supabase: SupabaseClient,
  offeredTools: Set<string> | undefined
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
