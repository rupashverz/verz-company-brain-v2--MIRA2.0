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
  /**
   * The records this call returned, as `citations.ts` read them. Already on
   * every `ToolTrace` — the reasoner has captured it beside the summary since
   * record-level citations shipped — and declared here because the FALLBACK
   * below now reads it. See "WHEN THE RESULT KNOWS ITS OWN ORIGIN".
   */
  citations?: readonly CitedRecord[] | null;
}

/**
 * What this module needs from a citation: which system a reader would recognise,
 * and — for a knowledge document — which corpus it actually came from.
 */
export interface CitedRecord {
  system: string;
  sourceKey?: string | null;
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
  // Only the DEFAULT for a knowledge document, and only when the result did
  // not name its own source. 15 of 19 documents are the wiki's, so it is the
  // right guess to keep making — but it is a guess, and `sourceKey` overrides
  // it wherever the document said otherwise. See roadmap 5.9.
  sop: "lark_wiki",
  website: "live_checks",
};

/**
 * Sources that are real origins but NOT rows in `connections`, with the name a
 * reader should see and no freshness figure at all.
 *
 * ── WHY NOT JUST ADD A `connections` ROW FOR `manual` ────────────────────────
 *
 * It was the obvious fix and it is the wrong one, for a reason that is written
 * down in the schema rather than inferred. Migration 0123's
 * `knowledge_department_from_source()` trigger takes a document's
 * `department_key` FROM the connections row named by its `source`, and forces
 * it on every insert and update. A `manual` connection would therefore rewrite
 * the ownership of every hand-added document on its next write:
 *
 *   scope = 'department' -> all four forced into that one department
 *   scope = 'company'    -> `department_key` forced to NULL
 *
 * The second is a live regression, not a hypothetical. `seed-package-brochures`
 * assigns `department_key: "maintenance"` itself and `package-brochures.ts`
 * says why in as many words: `source` is `manual` "rather than a new connection
 * key" precisely BECAUSE 0123 leaves a non-connection source alone, "the path
 * this seeder needs in order to assign ownership itself." Registering the key
 * would take that path away and un-own three brochures on the next `--apply`.
 *
 * `connections` is also the sync-health surface. A row there means "a system we
 * pull from", and one that can never run would sit permanently unsynced in a
 * table whose whole job is to say when things last did.
 *
 * ── AND WHY NOT "(no sync recorded)" ────────────────────────────────────────
 *
 * That phrase exists for `lark_wiki`: a real sync that has genuinely never
 * recorded a run, where "we have not logged one" is the true and useful thing
 * to say. On a hand-written document it would be false in a subtler direction —
 * it implies a sync is expected and overdue, when nothing will ever sync these
 * and their currency is a question about the person who last edited them. So
 * the parenthetical says that instead, and no time appears in it.
 */
const NON_CONNECTION_SOURCE_NAMES: Record<string, string> = {
  manual: "Verz knowledge base",
};

/** The parenthetical for a source nothing syncs. Deliberately timeless. */
const NOT_SYNCED = "added by hand, not synced";

export function buildProvenanceLine(
  trace: readonly ProvenanceTrace[] | null | undefined,
  toolSources: ToolSourceMap,
  connections: readonly ConnectionFreshness[],
  /**
   * The records actually cited for this answer. When present these DECIDE the
   * systems named; `toolSources` is only the fallback.
   */
  cited?: readonly CitedRecord[]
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
  //
  // ── AND BY THE RECORD'S OWN ORIGIN, NOT ITS SYSTEM'S (2026-09-01, 5.9) ────
  //
  // `system` is a reader-facing grouping and every knowledge document shares
  // one, so mapping it to a connection assumed the corpus had a single origin.
  // It stopped having one: 4 of 19 documents are `manual`. A citation that
  // knows its own source is believed over the system default.
  for (const c of cited ?? []) {
    const key = c.sourceKey || CONNECTION_FOR_CITED_SYSTEM[c.system];
    if (key) keys.add(key);
  }

  // FALLBACK ONLY. A turn can legitimately have sources and no citable
  // records — knowledge_search returning a document with no title, or a tool
  // whose rows carry no external id — and going silent there would lose a true
  // statement rather than avoid a false one.
  //
  // ── WHEN THE RESULT KNOWS ITS OWN ORIGIN, IT OUTRANKS THE BINDING ────────
  //
  // This is the half that actually fires for a brochure question, and fixing
  // only the cited path above would have left the reported footer unchanged.
  // Measured 2026-09-01 against the live corpus: "How much is the WordPress
  // Compliance maintenance package?" retrieves 5 documents (3 of them
  // `manual`), and `citationsUsedIn` keeps NONE of them — it requires a
  // distinctive value to appear in the answer and a knowledge document's only
  // distinctive value is its whole title, which a written answer does not
  // quote. So `cited` is empty, control reaches here, and `tool_sources` binds
  // `knowledge_search` to `lark_wiki` alone.
  //
  // `tool_sources` is a per-TOOL declaration — it cannot know which corpus a
  // given call drew from, and 0117 built it to gate permission, where naming
  // every system a tool might touch is the correct conservative answer. Reused
  // here it names one origin for a corpus that now has three.
  //
  // The result itself does know. `citations.ts` reads each document's own
  // `source`, so a call that returned documents can say which origins were in
  // play instead of being told. Still an upper bound over what the ANSWER used
  // — the same bound this fallback has always been, and a strictly tighter one
  // than the binding it replaces, because it can neither omit a real origin nor
  // invent an absent one.
  if (keys.size === 0) {
    for (const t of trace) {
      // Ran, succeeded, and came back with something. See the header.
      if (!t.ok) continue;
      if ((t.resultRows ?? 0) <= 0) continue;
      // A result that named its own origins replaces the declaration. Falls
      // through when it named none — every non-knowledge tool, and a knowledge
      // result whose documents all lacked a title and so were never cited.
      const own = (t.citations ?? []).map((c) => c.sourceKey).filter((k): k is string => !!k);
      if (own.length) {
        for (const key of own) keys.add(key);
        continue;
      }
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
    // A REAL ORIGIN THAT IS NOT A SYNC. Named, and given no freshness figure of
    // any kind — see NON_CONNECTION_SOURCE_NAMES for why this is not a
    // `connections` row and why "(no sync recorded)" would be its own small lie.
    if (!conn && NON_CONNECTION_SOURCE_NAMES[key]) {
      parts.push(`${NON_CONNECTION_SOURCE_NAMES[key]} (${NOT_SYNCED})`);
      continue;
    }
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
      // The third case is a source that is neither a connection nor registered
      // above — a corpus somebody ingests without telling this file. It is
      // named BARE: no freshness phrase, because there is no run to describe
      // and "(no sync recorded)" would assert a sync that may not exist. The
      // raw key is deliberately not prettied up; an unfamiliar word in the
      // footer is how somebody finds out the source needs registering, and it
      // is the honest failure — it names the right origin awkwardly rather
      // than the wrong one fluently.
      parts.push(
        conn
          ? conn.last_run_at
            ? `${name} (synced ${whenPhrase(conn.last_run_at)})`
            : `${name} (no sync recorded)`
          : name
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
