/**
 * PROVENANCE. Roadmap 16.B.5 (16.B.7 merged into it 2026-08-21): value,
 * source, retrieved-at, authority, the record behind the claim, and the
 * denominator it was computed over — one shape, because two schemas for one
 * idea is the failure this file's own header keeps warning about elsewhere.
 *
 * ── MEASURED FIRST, AGAINST LIVE v2, BEFORE ANY OF THIS WAS DESIGNED ────────
 *
 * The item's own wording says "partly present as synced_at / verified_at, but
 * never surfaced." Checked column by column rather than assumed:
 *
 *   service_lines.synced_at     6,218 / 6,221 (99.95%) — real, per-run, the
 *                                best-populated timestamp in the schema
 *   service_lines.verified_at   0 / 6,221 — the column truth_facts already
 *                                names as tier-1 authority for SSL/domain
 *                                expiry (tls_certificate / registrar) has
 *                                NEVER been written by anything. Not
 *                                "unsurfaced" — genuinely empty.
 *   tickets.source_updated_at   15,396 / 30,500 (50.5%) — half, not "partly"
 *   knowledge_documents.
 *     source_synced_at          15 / 16 (93.75%)
 *   clients / websites /
 *     maintenance_plans         NO dedicated sync timestamp exists at all,
 *                                only the generic updated_at every table gets
 *                                from trg_set_updated_at — which CLAUDE.md's
 *                                own tickets.updated_at section already
 *                                establishes means "when WE last wrote this
 *                                row", not "when this fact last changed"
 *
 * So this is NOT purely a surfacing problem. Two of the item's own named
 * columns (verified_at, and by extension registrar_expires_at/
 * tls_expires_at) carry no live data to surface, and three whole tables carry
 * no sync timestamp under any name. What follows is written to degrade
 * honestly through all three cases — present, absent-but-declared, and
 * absent-and-undeclared — rather than assume the happy path.
 *
 * ── WHAT ALREADY EXISTS, AND WHY THIS IS NOT A SECOND COPY OF EITHER ────────
 *
 * 1. `redact.ts`'s `CoveredTotal` (16.A.9) already welds a SUM to the
 *    population it ranged over ("$X across 51 of 176 lines"). That is
 *    provenance for a MONEY AGGREGATE specifically, it already works, and
 *    `redactMoney`'s walk already special-cases its `aggregate: "covered"`
 *    discriminator. This file does not touch it and does not reshape it —
 *    `DenominatedCount` below is its sibling for a COUNT rather than a SUM
 *    ("17 of 23 SSL lines", not "$4,200 of $6,100"), with its own
 *    discriminator (`"denominated"`, never `"covered"`) so the two can never
 *    be confused by a reader or by `stripDeep`'s walk.
 * 2. `truth-hierarchy.ts` (16.B.4) already declares which ORIGIN is
 *    authoritative for a field, and this file CALLS `authorityFor()` — it
 *    does not re-derive a second ranking. That import is real, not
 *    structural mimicry: `cite()` takes the same `TruthDeclaration` both
 *    `truth-measure.mjs` and `truth-conflicts.mjs` already load via
 *    `loadTruth()`, and asks the one function this repo already trusts to
 *    answer "which source wins" — the `readFixtureDates()` lesson applied
 *    again. Both files are written to be raw-Node-loadable with no
 *    dependencies of their own, so importing one from the other (relative,
 *    `.ts` extension) is the same shape as `cross-source.ts` importing
 *    `renewal-vocabulary.ts` — nothing new, no path alias, nothing
 *    type-stripping cannot erase. Raw Node loads THIS file directly from
 *    `evals/provenance.mjs`.
 * 3. `tool_calls.result_rows` (0049) records how many rows a call returned;
 *    16.B.7's original wording pointed at it as evidence "the data exists"
 *    for citing a claim's record. It does not: `result_rows` is a COUNT for
 *    the whole call, not a reference to any specific row, and nothing before
 *    this file put an actual row id where a person or the model could see
 *    it. `RecordRef` is what that gap needed — the smallest possible
 *    pointer (table + id) a human could paste into the admin console to go
 *    look.
 *
 * ── THE ONE HONEST DISTINCTION THIS FILE EXISTS TO MAKE ─────────────────────
 *
 * "This SSL certificate expires 30 Sep, from the Lark Base, synced 40 minutes
 * ago" is the item's own example of provenance. What it does not say, and
 * what turned out to matter once truth_facts and the live data were read
 * together: for an SSL line, `tls_certificate` — an actual handshake against
 * the live server — is the DECLARED tier-1 authority, and it has never once
 * been checked (0 of 6,221 rows). So every SSL/domain expiry date MIRA has
 * ever quoted is the declared authority's understudy, not its witness.
 * `cite()`'s `authority` field says this outright when it is true
 * (`is_declared_source: false`) — which, measured today, is every single SSL
 * and domain line in the database. That is the difference between a sourced
 * fact and an inference wearing a citation, and it is worth being blunt
 * about rather than letting a source name alone imply more confidence than
 * the data earns.
 */
import { authorityFor, type TruthDeclaration } from "./truth-hierarchy.ts";

export interface RecordRef {
  table: string;
  id: string;
}

export type Authority =
  | {
      outcome: "declared";
      /** The origin key truth_facts names as authoritative, e.g. "tls_certificate". */
      origin: string;
      tier: string;
      rank: number;
      /** Is the SOURCE THIS VALUE ACTUALLY CAME FROM the declared authority, or a fallback? */
      is_declared_source: boolean;
    }
  | { outcome: "undeclared" };

export interface Provenance {
  value: unknown;
  /** The origin key this value was read from, e.g. "lark_base". Always present. */
  source_key: string;
  /** truth_origins.name when a declaration was supplied, else the bare key. */
  source: string;
  /** The raw timestamp value, verbatim, or null when the column carried nothing. */
  retrieved_at: string | null;
  /** Which column supplied retrieved_at, e.g. "synced_at" — null when none was passed at all. */
  retrieved_at_field: string | null;
  /** "synced 40 minutes ago" / "no verified_at on file for this record" — never empty. */
  retrieved_at_note: string;
  authority: Authority;
  /** table + id a human could go look up. Null when the caller has no id (a derived value). */
  record: RecordRef | null;
  /** One sentence, assembled from every field above, written to be repeated verbatim. */
  note: string;
}

/**
 * A count that carries the population it was drawn from — the sibling to
 * `CoveredTotal` (redact.ts) for a COUNT rather than a SUM. Same reasoning:
 * a number that arrives welded to its denominator cannot be lifted out
 * without the denominator coming too.
 */
export interface DenominatedCount {
  /** Discriminator, deliberately never "covered" — that means a money sum. */
  aggregate: "denominated";
  of_what: string;
  /** matching.length, always computed here — never accepted as a bare number
   *  from a caller, the same "rows go in, not a pre-computed count" rule
   *  `coveredTotal` already follows, for the same reason: two call sites
   *  computing the same count two different ways is how they drift. */
  value: number;
  /** Everything the claim ranged over, including what was cut off to reach `value`. */
  population: number;
  source: string;
  retrieved_at_note: string;
  /** Up to `recordCap` of the actual rows behind `value`, so the count is checkable. */
  record: RecordRef[] | null;
  note: string;
}

const RETRIEVAL_VERBS: Record<string, string> = {
  synced_at: "synced",
  verified_at: "independently verified",
  source_synced_at: "synced",
  source_updated_at: "last changed at source",
  last_checked_at: "checked",
  updated_at: "last written",
};

function verbFor(field: string | null): string {
  if (!field) return "recorded";
  return RETRIEVAL_VERBS[field] ?? "recorded";
}

/**
 * "40 minutes ago" / "3 days ago" — prose, not an ISO string, because the
 * note this feeds is meant to be read aloud by a person or repeated verbatim
 * by the model. A future timestamp is named rather than turned into nonsense
 * ("-5 minutes ago") — clock skew between this process and whatever wrote
 * the record is a real condition, not a formatting edge case to hide.
 */
function agoWords(fromIso: string, now: Date): string {
  const then = Date.parse(fromIso);
  if (!Number.isFinite(then)) return "at an unreadable timestamp";
  const ms = now.getTime() - then;
  if (ms < 0) return "at a timestamp in the future — this process's clock disagrees with the record's";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "moments ago";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(ms / 3_600_000);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(ms / 86_400_000);
  if (days < 60) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.round(days / 30);
  return `${months} month${months === 1 ? "" : "s"} ago`;
}

/**
 * One factual claim, cited. The atomic unit: "value X, from source Y,
 * retrieved at time Z, backed by record W, against the authority truth-
 * hierarchy declares for this exact field."
 *
 * `truth` is optional throughout — omit it and every claim reads as
 * `{outcome: "undeclared"}` rather than throwing, because most callers of
 * this function will not have a `TruthDeclaration` in hand and a citation
 * with an honestly-empty authority is still a citation. When it IS supplied,
 * this calls straight into `authorityFor()` — the one function this repo
 * already trusts to answer "which source wins" — rather than inspecting
 * `truth.factByKey` itself.
 */
export function cite(args: {
  value: unknown;
  table: string;
  id: string | null;
  sourceKey: string;
  retrievedAtField: string | null;
  retrievedAt: string | null | undefined;
  /** Defaults to `table` — override when the fact is declared under a
   *  different entity name than the physical table (rare; none of today's
   *  callers need it, but truth_facts.entity is sometimes a view). */
  entity?: string;
  field: string;
  qualifier?: string;
  truth?: TruthDeclaration | null;
  now?: Date;
}): Provenance {
  const now = args.now ?? new Date();
  const entity = args.entity ?? args.table;
  const qual = args.qualifier ?? "*";
  const retrievedAt = args.retrievedAt ?? null;

  const retrieved_at_note = retrievedAt
    ? `${verbFor(args.retrievedAtField)} ${agoWords(retrievedAt, now)}`
    : `no ${args.retrievedAtField ?? "retrieval timestamp"} on file for this record`;

  const source = (args.truth && args.truth.originByKey.get(args.sourceKey)?.name) ?? args.sourceKey;

  let authority: Authority = { outcome: "undeclared" };
  let authorityNote = "";
  const fact = args.truth ? authorityFor(args.truth, entity, args.field, qual) : null;
  if (fact && args.truth) {
    const originRow = args.truth.originByKey.get(fact.authority_origin);
    const tierRow = originRow ? args.truth.tierByKey.get(originRow.tier_key) : undefined;
    const isDeclaredSource = fact.authority_origin === args.sourceKey;
    authority = {
      outcome: "declared",
      origin: fact.authority_origin,
      tier: originRow?.tier_key ?? "",
      rank: tierRow?.rank ?? 0,
      is_declared_source: isDeclaredSource,
    };
    if (!isDeclaredSource) {
      const declaredName = originRow?.name ?? fact.authority_origin;
      authorityNote =
        ` ${declaredName} is the declared authority for ${entity}.${args.field} and has nothing on file for ` +
        `this record, so this is a fallback value, not an independently verified one.`;
    }
  }

  const record = args.id ? { table: args.table, id: args.id } : null;

  const note =
    `${String(args.value)} — from ${source}, ${retrieved_at_note}.${authorityNote}` +
    (record ? ` Record: ${record.table}.${record.id}.` : "");

  return {
    value: args.value,
    source_key: args.sourceKey,
    source,
    retrieved_at: retrievedAt,
    retrieved_at_field: args.retrievedAtField,
    retrieved_at_note,
    authority,
    record,
    note,
  };
}

/**
 * A count with its population attached, and up to `recordCap` of the actual
 * rows so the figure is checkable rather than merely asserted.
 *
 * `matching.length > population` is refused rather than silently clamped —
 * it can only mean the caller passed a population that does not actually
 * contain everything it claims to, which is a bug at the call site, not a
 * shape this function should paper over. The same instinct as
 * truth-hierarchy's `unknown_origin` refusal: a wrong number here would look
 * exactly like a right one.
 */
export function denominatedCount(args: {
  ofWhat: string;
  matching: ReadonlyArray<{ id?: string | number | null } & Record<string, unknown>>;
  population: number;
  table: string;
  sourceKey: string;
  truth?: TruthDeclaration | null;
  recordCap?: number;
  /** Which field on each `matching` row to read a retrieval timestamp from,
   *  e.g. "synced_at". Omit when the count is itself a live query result with
   *  no per-row timestamp to point at. */
  retrievedAtField?: string;
  now?: Date;
}): DenominatedCount {
  const now = args.now ?? new Date();
  const value = args.matching.length;
  if (value > args.population) {
    throw new Error(
      `denominatedCount: ${value} matching rows exceeds a population of ${args.population} for "${args.ofWhat}" ` +
        `— the population must be a superset of what matched, or it is not the right denominator`
    );
  }

  const source = (args.truth && args.truth.originByKey.get(args.sourceKey)?.name) ?? args.sourceKey;
  const cap = args.recordCap ?? 20;
  const record: RecordRef[] = [];
  for (const r of args.matching) {
    if (record.length >= cap) break;
    if (r.id !== null && r.id !== undefined) record.push({ table: args.table, id: String(r.id) });
  }

  const field = args.retrievedAtField ?? null;
  const stamps: string[] = [];
  if (field) {
    for (const r of args.matching) {
      const v = r[field];
      if (typeof v === "string") stamps.push(v);
    }
  }
  const oldest = stamps.length ? stamps.reduce((a, b) => (a < b ? a : b)) : null;
  const retrieved_at_note = oldest
    ? `the least-recently ${verbFor(field)} row behind this figure was ${agoWords(oldest, now)}`
    : "computed live against the current database, just now";

  let note: string;
  if (args.population === 0) {
    // The CP8 shape, generalised from money to counts: an empty population is
    // a genuine zero, not a coverage figure that happens to read as complete.
    note = `There are no ${args.ofWhat} at all, so there is nothing to count. This is a genuine zero over zero, not a truncated result.`;
  } else if (value === args.population) {
    note = `${value} of ${args.population} ${args.ofWhat} — every matching row is included here, nothing was cut off. ${retrieved_at_note}.`;
  } else {
    note =
      `${value} of ${args.population} ${args.ofWhat} are shown; the other ${args.population - value} exist and ` +
      `match too, but were cut off by a display cap, not excluded from the true count. ${retrieved_at_note}.`;
  }

  return {
    aggregate: "denominated",
    of_what: args.ofWhat,
    value,
    population: args.population,
    source,
    retrieved_at_note,
    record: record.length ? record : null,
    note,
  };
}
