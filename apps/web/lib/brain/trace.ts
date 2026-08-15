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
  error?: string;
  durationMs: number;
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
export function summariseToolResult(
  toolName: string,
  result: unknown
): { summary: string; rows: number | null; ok: boolean; error?: string } {
  if (result == null) return { summary: "no result", rows: null, ok: false, error: "null result" };

  const r = result as Record<string, unknown>;

  if (typeof r.error === "string") {
    return { summary: `error: ${r.error.slice(0, 120)}`, rows: 0, ok: false, error: r.error.slice(0, 300) };
  }

  switch (toolName) {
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

    case "client_360": {
      const summary = r.summary as Record<string, unknown> | undefined;
      const name = (summary?.client_name as string) ?? (r.name as string) ?? "client";
      const plans = Array.isArray(r.maintenance_plans) ? r.maintenance_plans.length : 0;
      const lines = Array.isArray(r.service_lines) ? r.service_lines.length : 0;
      const tickets = Array.isArray(r.tickets) ? r.tickets.length : 0;
      const redacted = r.access_note ? " [money redacted]" : "";
      return {
        summary: `${name}: ${plans} plans, ${lines} lines, ${tickets} tickets${redacted}`,
        rows: plans + lines + tickets,
        ok: true,
      };
    }

    case "knowledge_search": {
      const n = Array.isArray(r.documents) ? r.documents.length : 0;
      // Also high-signal while the corpus holds one document: every zero here
      // is a question the SOPs should have answered and did not.
      return { summary: n ? `${n} document${n === 1 ? "" : "s"}` : "NO DOCUMENTS", rows: n, ok: true };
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
      const arr = Object.values(r).find(Array.isArray) as unknown[] | undefined;
      const n = arr?.length ?? null;
      return { summary: n != null ? `${n} row${n === 1 ? "" : "s"}` : "ok", rows: n, ok: true };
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
  trace: ToolTrace[]
): Promise<void> {
  if (!trace.length) return;
  try {
    const { error } = await supabase.from("tool_calls").insert(
      trace.map((t) => ({
        conversation_id: conversationId,
        seq: t.seq,
        round: t.round,
        tool_name: t.toolName,
        arguments: t.arguments,
        ok: t.ok,
        result_summary: t.resultSummary,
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
