import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The record of how an answer was actually reached.
 *
 * Built up during the reasoning loop and written once at the end. Not written
 * per call, deliberately: six inserts racing a 20-second answer buys nothing —
 * nobody reads a trace while it is still being produced — and a write that
 * fails mid-loop must not be able to disturb the answer.
 */

export interface ToolTrace {
  seq: number;
  round: number;
  toolName: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  resultSummary: string;
  resultRows: number | null;
  /**
   * The specific records this call rested on — Rupash's "quote the source".
   *
   * IDENTIFIERS ONLY, never the rows themselves. `resultPayload` above is
   * sampled per conversation precisely because payloads are large; these are
   * a handful of ids and labels, so they can be captured on EVERY call
   * without the cost that made payloads a sample.
   */
  citations?: import("./citations.ts").Citation[];
  error?: string;
  durationMs: number;
  /**
   * The result AS THE MODEL RECEIVED IT — 16.A.2, migration 0114.
   *
   * Undefined on most turns, and that is the design: sampled per CONVERSATION,
   * because a partial chain cannot be replayed. Round 3 depends on what round 2
   * returned, so half a trace is not half a replay — it is none.
   *
   * Already through `redactMoney` for this asker, because that is what the tool
   * handed back. Not a compromise between replay and safety: replaying "what
   * would another model have said" means giving it the input the first model
   * had, and the first model never saw the unredacted rows.
   */
  resultPayload?: unknown;
}

/**
 * Does this conversation keep its payloads? — 16.A.2.
 *
 * Deterministic on the conversation id rather than `Math.random()`, for two
 * reasons. The decision is taken once per tool call and must agree with itself
 * across all of them, or the chain comes out with holes in it. And a
 * deterministic sample can be reasoned about afterwards: the same id always
 * gives the same answer, so "why was this one kept" has a checkable answer.
 *
 * A uuid's last hex pair is uniformly distributed, which is all this needs.
 */
export function keepsPayloads(conversationId: string, percent = 5): boolean {
  const tail = conversationId.replace(/[^0-9a-f]/gi, "").slice(-2);
  if (tail.length < 2) return false;
  return (parseInt(tail, 16) / 256) * 100 < percent;
}

/**
 * Describe a tool result in one line, without keeping it.
 *
 * The point of a trace is diagnosis, and for that the useful facts are: did it
 * work, how much came back, and which entity was involved. The payload itself
 * is reconstructible by re-running the tool, and storing it would make this
 * table larger than every business table combined — the same reasoning that
 * keeps Freshdesk conversation threads out of `tickets`.
 *
 * `resultRows` carries most of the diagnostic weight. A tool erroring and a
 * tool returning nothing look identical from the final answer, and they are
 * completely different problems: one is a bug, the other is a search that
 * needs loosening or a question that needed a clarification.
 */
/**
 * EVERY COVERED TOTAL IN THE RESULT, RENDERED — found by walking, never named.
 *
 * Roadmap 16.A.9: a total may not reach a caller without the denominator it was
 * computed over, and the trace is one of the callers. "17,264 expiring in 30
 * days" in a trace row is the same lie as in an answer, and it is the version
 * that gets read months later by somebody reconstructing what happened.
 *
 * IT IS A WALK, AND THAT IS THE WHOLE DESIGN. Writing the coverage into each
 * `case` below would put the guarantee back on the same footing as the key list
 * that leaked prices through `hosting`: correct until the response shape grows,
 * and then quietly not. Because this searches for the discriminator, a tool that
 * starts returning a covered total gets it in its trace without anyone
 * remembering — including a tool whose `case` does not exist yet and falls to
 * the default.
 *
 * The result reaching this function has ALREADY been redacted, so for an asker
 * without the Money capability the amount is gone and only the coverage
 * remains. That is the intended reading: the trace records what that person was
 * actually shown.
 */
function coverageSuffix(result: unknown): string {
  const parts: string[] = [];
  const seen = new Set<object>();

  const walk = (value: unknown, label: string): void => {
    if (value === null || typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      // Aggregates are not expected inside row arrays, but a walk that assumes
      // where a thing lives is the walk that misses it.
      value.forEach((v, i) => walk(v, `${label}[${i}]`));
      return;
    }
    const obj = value as Record<string, unknown>;
    if (obj.aggregate === "covered") {
      const rows = Number(obj.rows ?? 0);
      const withValue = Number(obj.with_value ?? 0);
      const amount =
        obj.total_withheld === true
          ? "withheld"
          : typeof obj.total === "number"
            ? `${obj.total.toLocaleString("en-US", { maximumFractionDigits: 0 })} ${obj.currency ?? ""}`.trim()
            : "no value";
      parts.push(`${label} ${amount} over ${withValue}/${rows}`);
      return;
    }
    for (const [k, v] of Object.entries(obj)) walk(v, k);
  };

  walk(result, "value");
  if (!parts.length) return "";
  // Capped: `result_summary` is read as one line on the trace screen, and a
  // client with several aggregates would otherwise push the actual summary off
  // the end of it.
  const shown = parts.slice(0, 3).join(" · ") + (parts.length > 3 ? ` (+${parts.length - 3})` : "");
  return ` [cov: ${shown}]`;
}

export function summariseToolResult(
  toolName: string,
  result: unknown
): { summary: string; rows: number | null; ok: boolean; error?: string } {
  const core = summariseCore(toolName, result);
  // Appended HERE, once, rather than inside each case — so no case can forget
  // and `find_client` (which delegates to the client_360 case) cannot get it
  // twice.
  const suffix = core.ok ? coverageSuffix(result) : "";
  return suffix ? { ...core, summary: core.summary + suffix } : core;
}

function summariseCore(
  toolName: string,
  result: unknown
): { summary: string; rows: number | null; ok: boolean; error?: string } {
  if (result == null) return { summary: "no result", rows: null, ok: false, error: "null result" };

  const r = result as Record<string, unknown>;

  if (typeof r.error === "string") {
    return { summary: `error: ${r.error.slice(0, 120)}`, rows: 0, ok: false, error: r.error.slice(0, 300) };
  }

  switch (toolName) {
    // ── THE SPECIALISTS (2026-08-29) ──────────────────────────────────────
    //
    // One case for all eight: they share a return shape on purpose
    // (`{ clientId, rows, found }`), so the summariser does not need eight
    // near-identical branches that could drift. The tool NAME already says
    // which specialist ran — repeating it in the summary would be noise.
    //
    // `found` rather than `rows.length`: the field is stated on every result
    // including the empty one, because "no hosting on file" and "we did not
    // fetch the hosting" are different facts and a bare empty array cannot
    // tell them apart.
    case "get_maintenance":
    case "get_service_credits":
    case "get_domains":
    case "get_hosting":
    case "get_ssl":
    case "get_cdn":
    case "get_contacts":
    case "get_websites": {
      const n = typeof r.found === "number" ? r.found : Array.isArray(r.rows) ? r.rows.length : 0;
      const withheld = typeof r.access_note === "string" ? " [money redacted]" : "";
      return { summary: `${n} row(s)${withheld}`, rows: n, ok: true };
    }

    case "search_clients": {
      const n = Array.isArray(r.matches) ? r.matches.length : 0;
      const names = (r.matches as Array<{ name?: string }> | undefined)
        ?.slice(0, 3)
        .map((m) => m.name)
        .filter(Boolean)
        .join(", ");
      // A zero here is the single most actionable value in the whole trace:
      // it means the asker named a client we could not find, and what MIRA
      // does next decides whether the answer is useful or a shrug.
      return {
        summary: n ? `${n} match${n === 1 ? "" : "es"}: ${names}${n > 3 ? " …" : ""}` : "NO MATCH",
        rows: n,
        ok: true,
      };
    }

    // find_client returns EITHER a candidate list or one full 360, so the
    // summary has to say which. A trace reading "1 match" when the record was
    // actually loaded, or vice versa, would hide the exact thing this tool
    // exists to change: whether the answer took one round trip or two.
    case "find_client": {
      const matches = Array.isArray(r.matches) ? r.matches.length : null;
      if (matches !== null) {
        return {
          ok: true,
          rows: matches,
          summary: matches === 0 ? "no client matched" : `${matches} candidates, none loaded`,
        };
      }
      // summariseCore, not summariseToolResult: the coverage suffix is appended
      // once at the boundary, and delegating to the public function here would
      // stamp it on twice.
      const loaded = summariseCore("client_360", result);
      const matched = r.matched as { name?: string } | undefined;
      return { ...loaded, summary: `resolved "${matched?.name ?? "?"}" and loaded: ${loaded.summary}` };
    }

    case "client_360": {
      // Field names verified against lib/brain/client360.ts, not guessed.
      // The first version of this read `r.tickets` and `summary.client_name`,
      // neither of which exists, and reported every client as
      // "client: … 0 tickets" — a summariser that quietly lies is worse than
      // no summariser, because it reads as evidence.
      const summary = r.summary as Record<string, unknown> | undefined;
      const client = r.client as Record<string, unknown> | undefined;
      const name =
        (summary?.client_record_name as string) ?? (client?.name as string) ?? "unnamed client";
      const plans = Array.isArray(r.maintenance_plans) ? r.maintenance_plans.length : 0;
      const lines = Array.isArray(r.service_lines) ? r.service_lines.length : 0;
      const tickets = Array.isArray(r.recent_tickets) ? r.recent_tickets.length : 0;
      // Laravel keeps one row per renewal year, so a long-standing client has
      // many plans of which usually one is live. "5 plans" and "5 plans, 0
      // active" describe a healthy client and a churned one identically
      // without this.
      const maint = summary?.maintenance as Record<string, unknown> | undefined;
      const active = typeof maint?.active === "number" ? `, ${maint.active} active` : "";
      const redacted = r.access_note ? " [money redacted]" : "";
      return {
        summary: `${name}: ${plans} plans${active}, ${lines} lines, ${tickets} tickets${redacted}`,
        rows: plans + lines + tickets,
        ok: true,
      };
    }

    /**
     * Written from website360.ts's actual return shape, not guessed — the
     * client_360 case above exists as a warning about exactly that.
     *
     * The most diagnostic thing here is `covered`, not the row counts: the
     * question this tool was built for is "is work on this site chargeable",
     * and a trace that records only how many lines came back cannot tell you
     * whether MIRA had the answer in front of it. The ambiguous-domain branch
     * returns `matches` instead and has to be distinguished, or a trace would
     * read as a loaded site when nothing was loaded.
     */
    case "website_360": {
      if (Array.isArray(r.matches)) {
        const n = r.matches.length;
        return {
          ok: true,
          rows: n,
          summary: n === 0 ? "NO WEBSITE for that domain" : `${n} website rows share that domain, none loaded`,
        };
      }
      const website = r.website as Record<string, unknown> | undefined;
      const coverage = r.coverage as Record<string, unknown> | undefined;
      const domain = (website?.domain as string) ?? "unnamed site";
      const covered = coverage?.covered_by_live_contract
        ? `covered to ${coverage.contract_ends ?? "?"} (${coverage.hours_remaining ?? "?"}h left)`
        : "NOT covered by a live contract";
      const lines =
        (Array.isArray(r.hosting) ? r.hosting.length : 0) +
        (Array.isArray(r.ssl) ? r.ssl.length : 0) +
        (Array.isArray(r.domains) ? r.domains.length : 0) +
        (Array.isArray(r.cdn) ? r.cdn.length : 0);
      const tickets = Array.isArray(r.tickets) ? r.tickets.length : 0;
      const redacted = r.access_note ? " [money redacted]" : "";
      return {
        ok: true,
        rows: lines + tickets,
        summary: `${domain}: ${r.site_status}, ${covered}, ${lines} lines, ${tickets} tickets${redacted}`,
      };
    }

    case "knowledge_search": {
      const n = Array.isArray(r.documents) ? r.documents.length : 0;
      // Also high-signal while the corpus holds one document: every zero here
      // is a question the SOPs should have answered and did not.
      return { summary: n ? `${n} document${n === 1 ? "" : "s"}` : "NO DOCUMENTS", rows: n, ok: true };
    }

    case "client_tickets": {
      // 16.F.20. `note` only appears when the result hit its own limit — the
      // same truncation-is-not-silent discipline expiring_services applies
      // to `total_matching` above, pointed at a per-client cap instead of a
      // cross-client one.
      const n = Array.isArray(r.tickets) ? r.tickets.length : 0;
      const truncated = r.note ? " (capped)" : "";
      return { summary: n ? `${n} ticket${n === 1 ? "" : "s"}${truncated}` : "NO TICKETS", rows: n, ok: true };
    }

    case "expiring_services": {
      const returned = Array.isArray(r.services) ? r.services.length : 0;
      const total = typeof r.total_matching === "number" ? r.total_matching : returned;
      // The gap between the two is a truncation the answer never mentions.
      // "50 of 412 due in 30 days" and "50 due in 30 days" produce very
      // different follow-up actions.
      const truncated = total > returned ? ` of ${total}` : "";
      return {
        summary: returned
          ? `${returned}${truncated} services expiring in ${r.window_days}d`
          : `NONE expiring in ${r.window_days}d`,
        rows: returned,
        ok: true,
      };
    }

    case "expiring_maintenance": {
      const n = Array.isArray(r.contracts) ? r.contracts.length : 0;
      return {
        summary: n ? `${n} contracts expiring in ${r.window_days}d` : `NONE expiring in ${r.window_days}d`,
        rows: n,
        ok: true,
      };
    }

    case "portfolio_summary": {
      const n = Array.isArray(r.buckets) ? r.buckets.length : 0;
      return { summary: `${r.dimension}: ${n} buckets`, rows: n, ok: true };
    }

    case "live_site_check": {
      const domain = r.domain as string;
      const reachable = r.reachable ? `HTTP ${r.httpStatus}` : "unreachable";
      const disagrees = r.record_disagrees_with_reality ? " — RECORD DISAGREES" : "";
      return { summary: `${domain}: ${reachable}${disagrees}`, rows: 1, ok: true };
    }

    default: {
      // Generic shape: find the first array and count it. Better than nothing
      // for tools added later that nobody remembered to describe here.
      //
      // It SAYS it is a fallback, deliberately. A generic count that reads
      // like a real summary is how a tool goes years without anyone noticing
      // its traces say nothing — the reader has no way to tell "3 rows" from
      // "3 rows and we never looked at what they are". Seeing this string in
      // a report is the prompt to add a case above.
      const arr = Object.values(r).find(Array.isArray) as unknown[] | undefined;
      const n = arr?.length ?? null;
      return {
        summary: `${n != null ? `${n} row${n === 1 ? "" : "s"}` : "ok"} (no summariser for ${toolName})`,
        rows: n,
        ok: true,
      };
    }
  }
}

/**
 * A reasoner failure that still carries the path taken up to the failure.
 *
 * Without this the trace dies with the exception, and the answers whose path
 * we most want to see — the ones that fell over — are exactly the ones that
 * would record nothing. A plain `throw` loses a local array; this hands it to
 * the caller, which is the only place that knows the conversation id.
 *
 * The alternative was an out-parameter the caller passes in and the reasoner
 * pushes into. Rejected: `answerQuestion` already takes seven positional
 * arguments, and an eighth that exists only to be mutated is the kind of
 * signature nobody reads correctly at the call site.
 */
export class ReasonerError extends Error {
  readonly trace: ToolTrace[];

  constructor(message: string, trace: ToolTrace[], options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ReasonerError";
    this.trace = trace;
  }
}

/**
 * Persist a trace. Never throws.
 *
 * A failure to record how an answer was produced must not affect the answer
 * itself — the observability is worth less than the thing being observed. It
 * is also called from the error path, where the trace matters most and the
 * request is already going badly.
 */
export async function writeTrace(
  supabase: SupabaseClient,
  conversationId: string,
  trace: ToolTrace[],
  /**
   * Which agent produced these calls (0092, populated from 15.1.5).
   *
   * The column existed for a day with 0 of 494 rows set, because the migration
   * added it and this function never did — so the per-agent screen had nothing
   * to scope on and rendered the whole deployment's traces as one agent's.
   * Recorded as it was AT THE TIME, no FK, same as on the conversation.
   */
  assistantKey?: string | null
): Promise<void> {
  if (!trace.length) return;
  try {
    const { error } = await supabase.from("tool_calls").insert(
      trace.map((t) => ({
        conversation_id: conversationId,
        assistant_key: assistantKey ?? null,
        seq: t.seq,
        round: t.round,
        tool_name: t.toolName,
        arguments: t.arguments,
        ok: t.ok,
        result_summary: t.resultSummary,
        // 0114. Undefined becomes NULL, which is what an unsampled turn should
        // look like — the column means "kept", not "empty".
        result_payload: t.resultPayload ?? null,
        result_rows: t.resultRows,
        error: t.error ?? null,
        duration_ms: t.durationMs,
      }))
    );
    if (error) console.warn(`[trace] could not record tool calls: ${error.message}`);
  } catch (err) {
    console.warn(`[trace] could not record tool calls: ${String(err)}`);
  }
}
