import type { SupabaseClient } from "@supabase/supabase-js";
import { executeBrainTool } from "@/lib/brain/tools";
import { summariseToolResult, type ToolTrace } from "@/lib/brain/trace";
import { fastPathCitations } from "@/lib/brain/fast-path-rules";
import { planFastPathRule, interpretFastPathResult } from "@/lib/brain/fast-path-rules";
import type { SecurityContext } from "@/lib/brain/security-context";

/**
 * 16.A.6 — FAST-PATH ROUTER, the Supabase-dependent half.
 *
 * Everything that decides WHETHER a question qualifies and WHAT the answer
 * says lives in fast-path-rules.ts, dependency-free and unit-testable
 * without a database. This file is deliberately thin: resolve a plan, call
 * the ONE real tool through `executeBrainTool` — never a second,
 * parallel implementation of search_clients/client_360/website_360's own
 * matching — and hand the raw result back to be interpreted.
 *
 * ── THE SAME GATE, NOT A NEW ONE (16.A.6.3) ──────────────────────────────────
 *
 * `security` is the exact object route.ts's gateway built for the live model
 * call (16.F.10) — the same one `direct.run()` is handed a few lines later. If
 * the tool this plan needs is not in `security.allowedTools`, this returns null
 * (fall through) without calling anything — the identical refusal shape
 * `firePrefetchForQuestion` already uses for the same reason.
 * `security.capabilities` is threaded into `executeBrainTool` unchanged, so
 * `redactMoney`/`stripDeep` run on the result exactly as they do on the slow
 * path — there is no second call to `client_360`/`website_360` with a looser
 * gate, because there is no second implementation of either.
 *
 * This used to take `{capabilities, tools}` as a two-field options object whose
 * fields were the identical type, filled at the call site by two hand-written
 * ternaries that had to match `direct.run()`'s own two. "The SAME gate" was
 * therefore a claim about two expressions being written identically, checked by
 * an eval matching their literal text. It is now a claim about one object being
 * passed twice, which is not a claim at all.
 *
 * ── WHY THIS RUNS BEFORE THE PREFETCH, NOT ALONGSIDE IT ──────────────────────
 *
 * A fast-path hit means no reasoner runs at all, so firing 16.A.7's
 * speculative prefetch first would be Postgres load spent on a model call
 * that is never going to happen. This is `await`ed fully before route.ts
 * decides whether to fire the prefetch and call the reasoner — see
 * app/api/brain/ask/route.ts for the exact placement, in the same family of
 * early-exit checks as the identity fast path and the answer-cache lookup,
 * cache lookup first (cheapest — a stored string, zero tool calls), this
 * second (one Postgres round trip, no model), reasoner last.
 */
export interface FastPathHit {
  answer: string;
  /** One entry, appended to the request's trace — a tool genuinely ran. */
  trace: ToolTrace;
}

export async function tryFastPath(
  supabase: SupabaseClient,
  question: string,
  security: SecurityContext
): Promise<FastPathHit | null> {
  const plan = planFastPathRule(question);
  if (!plan) return null;

  // THE TOOL IS REFUSED IF THE ASKER MAY NOT CALL IT (16.A.6.3), checked
  // BEFORE any Postgres round trip — the identical early-bailout shape
  // firePrefetchForQuestion already uses in tools.ts.
  if (security.allowedTools && !security.allowedTools.has(plan.toolName)) return null;

  const startedAt = Date.now();
  // `identity` (row-level ABAC, 16.B.14) is omitted here — see route.ts's
  // call site for why matching reasoner.ts's own omission is the correct
  // parity, not a gap.
  const result = await executeBrainTool(supabase, plan.toolName, plan.toolArgs, security.capabilities);
  const durationMs = Date.now() - startedAt;

  const answer = interpretFastPathResult(plan, result);
  if (!answer) return null; // ambiguous/insufficient once the real data came back — fall through

  const { summary, rows, ok, error } = summariseToolResult(plan.toolName, result);
  // The fast path answers without a model round, so its citations matter as
  // much as the reasoner’s — an answer nobody deliberated over still has to
  // say what it rested on.
  // NOT extractCitations(): that reads every record the TOOL returned, and
  // this path runs find_client, which returns the client’s whole 360. Citing
  // it credited a one-line hosting answer to five Laravel maintenance records
  // and Freshdesk — the bug Rupash reported 2026-08-29. fastPathCitations
  // names the single row the answer was actually built from.
  const citations = fastPathCitations(plan, result);
  return {
    answer,
    trace: {
      seq: 1,
      // Round 0: this tool call happened OUTSIDE any model round — there was
      // no model turn for it to belong to. The reasoner's own rounds start
      // at 1 (reasoner.ts: `round: round + 1`), so 0 cannot collide with a
      // real round number.
      round: 0,
      toolName: plan.toolName,
      arguments: plan.toolArgs,
      ok,
      // The same bracketed-marker shape `[prefetch]` and `[money redacted]`
      // already use (16.A.7.4's own precedent) — no new column needed to say
      // a tool call was served through the fast lane rather than a model's
      // own tool dispatch.
      resultSummary: `${summary} [fast_path]`,
      resultRows: rows,
      ...(citations.length ? { citations } : {}),
      error,
      durationMs,
    },
  };
}
