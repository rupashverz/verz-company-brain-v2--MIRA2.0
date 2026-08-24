import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 16.B.14 — the ONE place a caller turns "who is asking" into a row-level
 * WHERE clause. The retrieval-scope.ts twin of this file, for ABAC instead of
 * department scoping, and deliberately the same shape:
 *
 * The RULE lives in the database (migration 0132, `capability_row_scopes` +
 * `employee_row_scope()`) — never re-derived here, matching 0029's own
 * instruction about employee_capabilities: "the single definition; never
 * reimplement this in application code." What is here is turning that report
 * into an actual filter on a supabase-js query builder, because there are
 * (today, and more later) several call sites that need the same three lines
 * and a typo in one of them should not silently ship an unfiltered query.
 *
 * ── `employeeId` IS THE ONLY WAY IN, AND IT MAY NOT BE ASSERTED BY THE ROW ──
 *
 * `getRowScope` resolves the match VALUE from the employee's own record inside
 * the database function — never accepts one as an argument here — for the same
 * reason 0126's p_employee_id is a person and not a caller-supplied department
 * list: the thing being checked may not supply what it is being checked
 * against.
 *
 * ── ABSENCE OF AN IDENTITY MEANS "DO NOT SCOPE", NOT "SCOPE TO NOBODY" ──────
 *
 * `employeeId: null` short-circuits to no rules and no round trip. This is the
 * opposite convention from search_knowledge's p_employee_id (there, null means
 * "nobody", which under department_row_visible yields the published floor and
 * nothing else) — and the difference is deliberate, not an inconsistency.
 * department_row_visible guards a NEW floor that nothing was ever entitled to
 * before 0123 existed, so absence must refuse. This mechanism narrows a
 * capability the existing RBAC resolver ALREADY granted; a caller with no
 * employee id (a service caller, the eval suite, a request that predates this
 * item) gets exactly what it always got. See migration 0132's header for the
 * full argument.
 *
 * ── WHY THIS IS NOT YET CALLED FROM THE LIVE REASONER LOOP ──────────────────
 *
 * `executeBrainTool` (lib/brain/tools.ts) accepts an optional identity and
 * threads it into client_360's query — that part is real and is proven
 * directly in `scripts/pm-scope-probe.mjs`. What is NOT done is the reasoner
 * loop passing a real employee id into that parameter: `ReasonerRequest`
 * carries no employee id today, and reasoner.ts / app/api/brain/ask/route.ts
 * are both outside this lane's file ownership. This is the exact gap 0126
 * documented for search_knowledge — "no caller passes an identity yet ... one
 * line in each of three files this lane may not edit" — reproduced here
 * faithfully rather than silently claimed finished.
 */

/** The RPC name, in one place. */
export const ROW_SCOPE_FUNCTION = "employee_row_scope";

export interface RowScopeRule {
  match_column: string;
  match_type: string;
  /** Null only if a future match_type has no resolvable value; every match_type shipped today always produces one. */
  match_value: string | null;
}

export interface RowScopeOptions {
  /** The person a tool result is being scoped FOR. Null means "do not scope". */
  employeeId: string | null;
  capabilityKey: string;
  tableName: string;
}

export interface RowScopeResult {
  rules: RowScopeRule[];
  /** Null on success. A message, not a thrown error: every caller reports differently. */
  error: string | null;
}

/**
 * The RPC payload, exported so a test can assert the key names without going
 * through a database — the same reason retrievalRpcArgs is exported.
 */
export function rowScopeRpcArgs(options: RowScopeOptions): Record<string, unknown> {
  return {
    p_employee_id: options.employeeId,
    p_capability_key: options.capabilityKey,
    p_table_name: options.tableName,
  };
}

/**
 * Which row-scope rules, if any, apply to this (employee, capability, table).
 *
 * No round trip when there is no employee to scope for — the same
 * short-circuit searchKnowledgeScoped applies to an empty query, for the same
 * reason: a call that cannot produce a result should not spend one.
 */
export async function getRowScope(
  supabase: SupabaseClient,
  options: RowScopeOptions
): Promise<RowScopeResult> {
  if (!options.employeeId) return { rules: [], error: null };

  const { data, error } = await supabase.rpc(ROW_SCOPE_FUNCTION, rowScopeRpcArgs(options));

  // Not optional. PostgREST returns an ERROR and a null `data` for a bad
  // argument name, and an unchecked error reads exactly like "no rules apply"
  // — the failure CLAUDE.md records costing four bugs in one day, and here it
  // would fail OPEN (unscoped) rather than merely wrong.
  if (error) return { rules: [], error: error.message };

  return { rules: (data ?? []) as RowScopeRule[], error: null };
}

/** What a supabase-js query builder needs to expose for applyRowScope to work on it. */
export interface IlikeFilterable<Q> {
  ilike(column: string, pattern: string): Q;
}

/**
 * Turn a set of reported rules into an actual filter on the SAME query a tool
 * already runs — a WHERE clause addition, not a second retrieval path.
 *
 * Every rule shipped today is `full_name_ci`, matched with a plain `.ilike()`
 * and no `%` wildcards — Postgres's ILIKE with no wildcard characters is a
 * case-insensitive EXACT match, which is what an identity comparison needs; a
 * substring match here would let "Lance Lin" match a hypothetical "Lance
 * Linus". A rule of an unrecognised match_type is skipped rather than thrown
 * on, so a future match_type can be added to the database (migration first)
 * before this function is taught to apply it, without breaking every existing
 * caller in between — the same additive-migration-first discipline CLAUDE.md
 * already states for schema changes, applied to a strategy enum instead of a
 * column.
 */
export function applyRowScope<Q extends IlikeFilterable<Q>>(query: Q, rules: RowScopeRule[]): Q {
  let scoped = query;
  for (const rule of rules) {
    if (rule.match_type === "full_name_ci" && rule.match_value) {
      scoped = scoped.ilike(rule.match_column, rule.match_value);
    }
  }
  return scoped;
}
