/**
 * Rupash's note 14 — "In Replies of answers, should show the reference of where
 * you get this data from and the last updated/sync of this data."
 *
 * Both halves in one module on purpose. They are one sentence to a reader, and
 * splitting them would be two things to keep in step — this repo's most
 * repeated failure. A source with no date and a date with no source are each
 * half an answer to the same question.
 *
 * ── DERIVED FROM THE TRACE, NOT ASKED OF THE MODEL ──────────────────────────
 *
 * The tempting alternative is to tell the model to cite its sources. That
 * produces the nicer sentence — it could say "maintenance record #4087" — and
 * it is **unverifiable**: a model that invents a plausible record number
 * produces a citation more convincing than none at all. This repo already has a
 * phrase for that shape, from `provenance.ts`: *"an inference wearing a
 * citation."*
 *
 * The trace records what actually executed. It cannot flatter and it cannot
 * hallucinate, and the ceiling it imposes — system names, not record numbers —
 * is the honest one to accept.
 *
 * ── ONLY TOOLS THAT ACTUALLY RETURNED SOMETHING ─────────────────────────────
 *
 * `tool_sources` binds a tool to every connection its result CAN contain, and
 * that binding is ALL-not-ANY by design (0117) because it gates permission: a
 * tool is offered only if the agent holds every source it might touch. Reused
 * naively for citation it over-claims — a `client_360` call on a client with no
 * tickets would still cite Freshdesk.
 *
 * So a tool contributes its sources only when it ran successfully AND returned
 * rows. `result_rows` is exactly the column 0049 added to tell "the tool ran and
 * found nothing" apart from "the tool errored", and this is the second job it
 * has earned.
 *
 * It is still an upper bound within a successful call — `client_360` returning
 * a client with plans but no tickets will name Freshdesk. Narrowing further
 * means inspecting the payload per tool, which is the key-list-versus-walk
 * hazard `redact.ts` already paid for once. Stated rather than hidden.
 *
 * ── WHY THE FRESHNESS FIGURE IS PER SOURCE, NEVER PER ROW ───────────────────
 *
 * The instinct is to print a row's own `updated_at`. It would be wrong on the
 * tool behind most answers: `clients`, `websites` and `contacts` are INSERT-only
 * in both syncs, so their `updated_at` is a creation date. A "last updated"
 * line built from it would report a date from weeks ago about data verified
 * last night.
 *
 * `connections.last_run_at` answers the question a reader is actually asking —
 * *"is this still true?"* — which reduces to when we last successfully checked
 * the system it came from, not when we last wrote our copy of the row.
 */

/** The shape this needs from a trace. `ToolTrace` satisfies it. */
export interface ProvenanceTrace {
  toolName: string;
  ok: boolean;
  resultRows: number | null;
}

export interface ConnectionFreshness {
  key: string;
  name: string | null;
  last_run_at: string | null;
  last_run_status: string | null;
}

/** tool_name -> connection_key, from `tool_sources`. */
export type ToolSourceMap = ReadonlyMap<string, readonly string[]>;

/**
 * "2 hours ago", "yesterday", "on 12 Aug".
 *
 * Deliberately coarse. A precise timestamp on a nightly sync invites the reader
 * to compute a staleness the number cannot support — the run is nightly, so
 * "03:14" implies a precision that "today" states honestly.
 */
function whenPhrase(iso: string | null): string {
  if (!iso) return "never recorded";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "never recorded";
  const hours = (Date.now() - then) / 3_600_000;
  if (hours < 1) return "in the last hour";
  if (hours < 24) return `${Math.round(hours)} hours ago`;
  if (hours < 48) return "yesterday";
  return `${Math.round(hours / 24)} days ago`;
}

/**
 * The line appended under an answer, or null when there is nothing honest to
 * say — no tools ran, or none of them returned anything.
 *
 * Returning null rather than "Sources: none" is deliberate: a turn the model
 * answered from its own prompt has no source to cite, and printing an empty
 * provenance line would imply a check that did not happen.
 */
/**
 * Citation system -> `connections.key`. The two vocabularies exist for
 * different reasons — one is what a reader recognises, the other is what the
 * sync table calls itself — so the mapping is explicit rather than assumed to
 * be the same word.
 */
const CONNECTION_FOR_CITED_SYSTEM: Record<string, string> = {
  laravel: "laravel",
  lark: "lark",
  freshdesk: "freshdesk",
  sop: "lark_wiki",
  website: "live_checks",
};

export function buildProvenanceLine(
  trace: readonly ProvenanceTrace[] | null | undefined,
  toolSources: ToolSourceMap,
  connections: readonly ConnectionFreshness[],
  /**
   * The records actually cited for this answer. When present these DECIDE the
   * systems named; `toolSources` is only the fallback.
   */
  cited?: readonly { system: string }[]
): string | null {
  if (!trace || trace.length === 0) return null;

  const keys = new Set<string>();

  // ── NARROWED BY WHAT WAS ACTUALLY CITED (2026-08-29) ──────────────────────
  //
  // Rupash asked "when is SNM hosting expiring?", was answered from ONE Lark
  // service line, and this line named Freshdesk, Laravel, Lark AND live checks.
  // He was right that it is wrong.
  //
  // The cause is `tool_sources` being ALL-not-ANY by design (0117): it binds a
  // tool to every connection its result CAN contain, because it gates
  // PERMISSION — a tool is offered only if the agent holds every source it
  // might touch. Reused for citation it names everything the tool could have
  // read rather than what this answer used. The module header already called
  // that an upper bound; the fast path made the gap wide enough to be a lie.
  //
  // So when the answer cites specific records, those records decide which
  // systems are named. One Lark row cited -> "Lark renewals Base" and nothing
  // else.
  for (const c of cited ?? []) {
    const key = CONNECTION_FOR_CITED_SYSTEM[c.system];
    if (key) keys.add(key);
  }

  // FALLBACK ONLY. A turn can legitimately have sources and no citable
  // records — knowledge_search returning a document with no title, or a tool
  // whose rows carry no external id — and going silent there would lose a true
  // statement rather than avoid a false one.
  if (keys.size === 0) {
    for (const t of trace) {
      // Ran, succeeded, and came back with something. See the header.
      if (!t.ok) continue;
      if ((t.resultRows ?? 0) <= 0) continue;
      for (const key of toolSources.get(t.toolName) ?? []) keys.add(key);
    }
  }
  if (keys.size === 0) return null;

  const byKey = new Map(connections.map((c) => [c.key, c]));
  const parts: string[] = [];
  // Stable order, so the same question does not produce a different-looking
  // line each time and invite somebody to wonder what changed.
  for (const key of [...keys].sort()) {
    const conn = byKey.get(key);
    const name = conn?.name ?? key;
    // A failed last run is said out loud. Reporting "synced 2 hours ago" when
    // that run failed is the reassuring-but-false shape this whole line exists
    // to avoid.
    if (conn && conn.last_run_status && conn.last_run_status !== "ok") {
      parts.push(`${name} (last sync ${whenPhrase(conn.last_run_at)} — it did not succeed)`);
    } else {
      // "(synced never recorded)" is what the naive composition produces and it
      // reads as broken. A source with no recorded run gets its own phrasing —
      // and it is not a hypothetical case: lark_wiki has never recorded one,
      // because that sync has no schedule and only began recording runs today.
      parts.push(
        conn?.last_run_at
          ? `${name} (synced ${whenPhrase(conn.last_run_at)})`
          : `${name} (no sync recorded)`
      );
    }
  }

  // NUMBERED, on Rupash’s ask 2026-08-29. With four systems on one line the
  // separator alone stops being scannable — a reader cannot tell at a glance
  // whether they are looking at three sources or five. Numbers also give him
  // something to point at when one of them is wrong.
  // ONE PER LINE, numbered. Rupash, 2026-08-29: "numbering should be in next
  // line and not the same line." Four systems separated by middots wrapped
  // mid-item in Lark, so "3." ended one visual line and its source began the
  // next — which is worse than no numbering at all.
  return [`Sources:`, ...parts.map((t, k) => `${k + 1}. ${t}`)].join("\n");
}
