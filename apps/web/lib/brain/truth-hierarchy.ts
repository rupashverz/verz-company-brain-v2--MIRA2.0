/**
 * THE TRUTH HIERARCHY'S READER. Migration 0125, roadmap 16.B.4.
 *
 * A table of precedence nothing consults is the `client.money` defect wearing
 * a schema, and this repository has found that shape often enough to have a
 * rule about it (§13: a capability ships with the code that enforces it). So
 * 0125 declares which source wins for a given fact and THIS FILE is the thing
 * that answers the question. Both callers import it rather than re-deriving:
 *
 *   scripts/truth-measure.mjs    the de facto rules, counted on live rows
 *   evals/truth-conflicts.mjs    the resolver, exercised on real conflicts
 *
 * That arrangement is the `readFixtureDates()` lesson generalised. Two
 * implementations of "which source wins" would eventually disagree, and the
 * disagreement would be invisible: both would return a plausible date.
 *
 * ── RAW NODE HAS TO BE ABLE TO LOAD THIS ────────────────────────────────────
 *
 * Both callers are `.mjs` importing this `.ts` directly (Node 24 strips types
 * on import). So: no path aliases, `.ts` extensions on relative imports, and
 * nothing type-stripping cannot erase — no enums, namespaces, decorators or
 * constructor parameter properties. There are no imports at all here on
 * purpose; the Supabase client arrives as a parameter, which also means this
 * module cannot reach a database by itself and cannot be pointed at v1.
 * `scripts/check-eval-imports.mjs` fails the gate if any of that is broken.
 *
 * ── THE FOUR DECISIONS IN THIS FILE ─────────────────────────────────────────
 *
 * 1. **AN UNDECLARED FACT RESOLVES TO NOTHING.** Not to the highest-ranked
 *    candidate. Picking a winner for a fact nobody declared is inventing the
 *    rule at read time, which is exactly what 16.B.4 exists to stop — and it
 *    would be invisible, because the invented answer looks like a declared
 *    one. `outcome: "undeclared"` names the gap instead.
 *
 * 2. **EQUAL BEST RANK WITH DIFFERENT VALUES IS A CONFLICT AND RESOLVES TO
 *    NOTHING.** 16.B.4: *"two sources of equal rank disagreeing is a genuine
 *    conflict and goes to a human."* `lib/brain/corpus-expectations.ts` already
 *    does this for one resolver (*"returns null when there is not exactly one
 *    distinct date"*, the `momentum.asia` case); this generalises it.
 *
 * 3. **EQUAL BEST RANK WITH THE SAME VALUE IS AGREEMENT, NOT A CONFLICT.**
 *    Measured, because the distinction pays: of 196 (website, line_type) groups
 *    holding more than one dated live service line, **164 disagree and 32
 *    agree**. Escalating all 196 would send a third of them to a human to
 *    confirm that two rows say 2027-03-04.
 *
 * 4. **A CANDIDATE WHOSE ORIGIN IS NOT DECLARED IS AN ERROR, NOT A SKIP.**
 *    Dropping it would let a typo'd origin key quietly remove the only tier-1
 *    value and hand the answer to tier 2 — a wrong answer arriving in the shape
 *    of a right one. It surfaces as `outcome: "unknown_origin"`.
 *
 * ── WHAT THIS FILE DOES NOT DO ──────────────────────────────────────────────
 *
 * It never writes. Resolving a conflict by overwriting the losing column is
 * the one thing 0125 has no verb for — rules S6/S7, a one-off fix the sync
 * will undo is not a fix — and a resolver that offered a `.apply()` would be
 * an invitation to break them.
 */

// ---------------------------------------------------------------------------
// The declaration, as it comes out of the three tables
// ---------------------------------------------------------------------------

export interface TruthTier {
  key: string;
  /** 1 is most authoritative. Compared as an integer, never as a string. */
  rank: number;
  name: string;
  description: string;
}

export interface TruthOrigin {
  key: string;
  tier_key: string;
  /** Set only where the origin is an external system with a `connections` row. */
  connection_key: string | null;
  name: string;
  description: string;
}

export interface TruthFact {
  entity: string;
  field: string;
  /** `*`, or a predicate in the data's own words, e.g. `line_type=ssl`. */
  qualifier: string;
  authority_origin: string;
  competing_origin: string | null;
  stored_at: string | null;
  contradiction: "defer" | "keep_beside" | "flag" | "escalate";
  surfaced_by: string | null;
  rationale: string;
  /** NULL when nothing implements this rule. The holes are part of the answer. */
  enforced_by: string | null;
}

export interface TruthDeclaration {
  tiers: TruthTier[];
  origins: TruthOrigin[];
  facts: TruthFact[];
  tierByKey: Map<string, TruthTier>;
  originByKey: Map<string, TruthOrigin>;
  /** `entity/field/qualifier` -> fact. */
  factByKey: Map<string, TruthFact>;
}

/** A value in hand, and where it came from. */
export interface Candidate {
  origin: string;
  value: unknown;
  /** Free-form, carried through so a caller can say WHICH row lost. */
  label?: string;
}

export interface Resolution {
  outcome:
    | "resolved" // exactly one best-ranked value
    | "conflict" // several best-ranked values that disagree — a human decides
    | "undeclared" // no rule for this fact; deliberately not guessed
    | "unknown_origin" // a candidate named an origin the declaration does not know
    | "no_candidates"; // nothing to resolve
  /** Only set when `outcome === "resolved"`. */
  value: unknown;
  /** The winning origin, when there is one. */
  origin: string | null;
  tier: string | null;
  rank: number | null;
  /** Every candidate that lost, with its rank — never discarded silently. */
  alsoHeld: Array<{ origin: string; rank: number; value: unknown; label?: string }>;
  /** True when a losing candidate disagrees AND the declared rule says `flag`. */
  flag: boolean;
  /** Where a human is supposed to see that flag, from the declaration. */
  surfacedBy: string | null;
  /** The declared rule that produced this, so a caller can quote it. */
  fact: TruthFact | null;
  /** Why, in one line, for a log or an eval failure message. */
  why: string;
}

// A NUL byte sat here until 2026-08-24 - real file corruption from an
// interrupted write, not a design choice. "/" cannot appear in a Postgres
// identifier (table or column name), so it cannot collide with a real
// entity, field or qualifier value.
const KEY_SEP = "/";

// EXPORTED - this file's own header says both callers import rather than
// re-derive, and truth-measure.mjs had quietly stopped doing that: it built
// `${f.entity} ${f.field} ${f.qualifier}` itself, a second copy of exactly
// this join. The two happened to agree on a space separator until this
// file's NUL-byte corruption made them disagree - proving the duplication
// was a live bug waiting for a reason to fire, not a hypothetical one.
export function factKey(entity: string, field: string, qualifier: string): string {
  return entity + KEY_SEP + field + KEY_SEP + qualifier;
}

/**
 * A qualifier in the same shape 0125 stores, so a caller never hand-builds the
 * string and gets `line_type = ssl` where the table says `line_type=ssl`.
 * Matching is EXACT by design (see `authorityFor`), which makes a formatting
 * difference a silent miss — hence one function producing it.
 */
export function qualifier(column: string, value: string): string {
  return column + "=" + value;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/**
 * Read the declaration.
 *
 * `sb` is any supabase-js client. Errors are thrown, never swallowed: a bad
 * column name comes back as an ERROR with a null `data`, which reads exactly
 * like an empty table — four bugs in one day, per CLAUDE.md. An empty
 * declaration would then make every fact `undeclared`, which is the failure
 * mode most likely to be mistaken for "nothing conflicts".
 */
export async function loadTruth(sb: {
  from: (t: string) => {
    select: (c: string) => Promise<{ data: unknown[] | null; error: { message: string } | null }>;
  };
}): Promise<TruthDeclaration> {
  const read = async (table: string, cols: string) => {
    const { data, error } = await sb.from(table).select(cols);
    if (error) throw new Error(`select ${table}: ${error.message}`);
    if (!data) throw new Error(`select ${table}: no rows and no error — refusing to continue`);
    return data;
  };

  const tiers = (await read("truth_tiers", "key, rank, name, description")) as unknown as TruthTier[];
  const origins = (await read(
    "truth_origins",
    "key, tier_key, connection_key, name, description",
  )) as unknown as TruthOrigin[];
  const facts = (await read(
    "truth_facts",
    "entity, field, qualifier, authority_origin, competing_origin, stored_at, contradiction, surfaced_by, rationale, enforced_by",
  )) as unknown as TruthFact[];

  // An empty ladder is not a valid declaration, and silently returning one
  // would make every later call answer "undeclared" — a hierarchy that agrees
  // with everything because it knows nothing.
  if (tiers.length === 0) throw new Error("truth_tiers is empty — the ladder is not declared");
  if (origins.length === 0) throw new Error("truth_origins is empty — nothing has an origin");

  tiers.sort((a, b) => a.rank - b.rank);

  return {
    tiers,
    origins,
    facts,
    tierByKey: new Map(tiers.map((t) => [t.key, t])),
    originByKey: new Map(origins.map((o) => [o.key, o])),
    factByKey: new Map(facts.map((f) => [factKey(f.entity, f.field, f.qualifier), f])),
  };
}

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------

/** The rank of an origin, or null when the declaration does not know it. */
export function rankOf(decl: TruthDeclaration, originKey: string): number | null {
  const origin = decl.originByKey.get(originKey);
  if (!origin) return null;
  const tier = decl.tierByKey.get(origin.tier_key);
  return tier ? tier.rank : null;
}

export function tierOf(decl: TruthDeclaration, originKey: string): string | null {
  const origin = decl.originByKey.get(originKey);
  return origin ? origin.tier_key : null;
}

/**
 * "For this field, which source is authoritative?"
 *
 * Exact qualifier first, then the `*` rule — the same order as the SQL
 * `truth_authority()`, and deliberately not a pattern match. A rule that fires
 * on a qualifier nobody wrote is a rule nobody can predict, and this is a
 * permissions-shaped surface: it decides which number a person is told.
 *
 * Returns null for an undeclared fact. Never a default.
 */
export function authorityFor(
  decl: TruthDeclaration,
  entity: string,
  field: string,
  qual?: string,
): TruthFact | null {
  if (qual && qual !== "*") {
    const exact = decl.factByKey.get(factKey(entity, field, qual));
    if (exact) return exact;
  }
  return decl.factByKey.get(factKey(entity, field, "*")) ?? null;
}

/** Facts whose rule nothing implements. Printed first, never hidden. */
export function unenforced(decl: TruthDeclaration): TruthFact[] {
  return decl.facts.filter((f) => !f.enforced_by);
}

/**
 * Facts where the two sides sit at the same rank, so ranking cannot settle
 * them. 0125's trigger forces these to `escalate`; this recomputes it from the
 * ladder rather than trusting the column, so a declaration edited past the
 * trigger is still caught.
 */
export function equalRankFacts(decl: TruthDeclaration): TruthFact[] {
  return decl.facts.filter((f) => {
    if (!f.competing_origin) return false;
    const a = rankOf(decl, f.authority_origin);
    const b = rankOf(decl, f.competing_origin);
    return a !== null && b !== null && a === b;
  });
}

// ---------------------------------------------------------------------------
// Resolving
// ---------------------------------------------------------------------------

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  // Dates arrive from PostgREST as strings; `2026-09-30` and
  // `2026-09-30T00:00:00+00:00` are the same day and must not read as two
  // answers. Timestamps compare as INSTANTS, not strings (0056's lesson) —
  // here the cheap, correct form is to compare the calendar prefix when both
  // sides are ISO-shaped.
  if (typeof a === "string" && typeof b === "string") {
    const iso = /^\d{4}-\d{2}-\d{2}(?:[T ]|$)/;
    if (iso.test(a) && iso.test(b)) return a.slice(0, 10) === b.slice(0, 10);
  }
  return false;
}

/**
 * Given several values for one fact, say which one wins — or refuse.
 *
 * This is the whole item in one function. Everything else in 0125 exists so
 * that this can be answered from data rather than from a paragraph somebody
 * wrote in a migration header two months ago.
 */
export function resolveFact(
  decl: TruthDeclaration,
  entity: string,
  field: string,
  qual: string,
  candidates: Candidate[],
): Resolution {
  const fact = authorityFor(decl, entity, field, qual);

  const empty: Resolution = {
    outcome: "no_candidates",
    value: null,
    origin: null,
    tier: null,
    rank: null,
    alsoHeld: [],
    flag: false,
    surfacedBy: fact ? fact.surfaced_by : null,
    fact,
    why: "",
  };

  if (candidates.length === 0) {
    return { ...empty, why: `no candidate values for ${entity}.${field}[${qual}]` };
  }

  // DECISION 1. An undeclared fact is not resolved to the best-looking
  // candidate; it is reported as undeclared. Guessing here would invent the
  // rule at read time and be indistinguishable from a declared answer.
  if (!fact) {
    return {
      ...empty,
      outcome: "undeclared",
      why:
        `no rule declared for ${entity}.${field}[${qual}] — refusing to pick a winner. ` +
        `Add a truth_facts row, or the answer is whichever source the caller happened to read last.`,
    };
  }

  // DECISION 4. An origin the declaration does not know is an error. Skipping
  // it could remove the only tier-1 value and hand the answer to tier 2.
  const unknown = candidates.filter((c) => rankOf(decl, c.origin) === null);
  if (unknown.length > 0) {
    return {
      ...empty,
      outcome: "unknown_origin",
      why:
        `candidate origin(s) not in truth_origins: ${unknown.map((c) => c.origin).join(", ")}. ` +
        `Refusing rather than dropping them — a dropped tier-1 value hands the answer to tier 2 silently.`,
    };
  }

  const ranked = candidates.map((c) => ({
    origin: c.origin,
    rank: rankOf(decl, c.origin) as number,
    value: c.value,
    label: c.label,
  }));

  let best = ranked[0].rank;
  for (const r of ranked) if (r.rank < best) best = r.rank;

  const winners = ranked.filter((r) => r.rank === best);
  const losers = ranked.filter((r) => r.rank !== best);

  // DECISION 3. Several best-ranked candidates that AGREE are agreement, not a
  // conflict. Measured: 32 of 196 duplicated (website, line_type) groups agree.
  const distinctWinners: typeof winners = [];
  for (const w of winners) {
    if (!distinctWinners.some((d) => sameValue(d.value, w.value))) distinctWinners.push(w);
  }

  // DECISION 2. Equal rank, different values — nothing in the ladder can break
  // the tie, so it goes to a human and the resolver returns no value.
  if (distinctWinners.length > 1) {
    const tierKey = tierOf(decl, winners[0].origin);
    return {
      outcome: "conflict",
      value: null,
      origin: null,
      tier: tierKey,
      rank: best,
      alsoHeld: ranked,
      flag: false,
      surfacedBy: fact.surfaced_by,
      fact,
      why:
        `${distinctWinners.length} values at rank ${best} (${winners
          .map((w) => `${w.origin}=${String(w.value)}`)
          .join(" vs ")}) — equal rank is not resolvable by ranking. Goes to a human.`,
    };
  }

  const winner = distinctWinners[0];
  const disagreeing = losers.filter((l) => !sameValue(l.value, winner.value));

  // A `flag` rule only fires when a lower tier actually disagrees. Flagging on
  // agreement is how an alarm gets ignored, and this table's own headline
  // defect is a comparison that fires on two values that were never the same
  // fact (`verzdesign.com`, 217 days apart, both correct).
  const flag = fact.contradiction === "flag" && disagreeing.length > 0;

  return {
    outcome: "resolved",
    value: winner.value,
    origin: winner.origin,
    tier: tierOf(decl, winner.origin),
    rank: best,
    alsoHeld: [...losers, ...winners.filter((w) => w !== winner)],
    flag,
    surfacedBy: fact.surfaced_by,
    fact,
    why:
      disagreeing.length === 0
        ? `${winner.origin} (rank ${best}) wins; nothing disagrees`
        : `${winner.origin} (rank ${best}) wins over ${disagreeing
            .map((d) => `${d.origin} (rank ${d.rank})`)
            .join(", ")}; rule is '${fact.contradiction}'` +
          (fact.stored_at ? `, losing value kept at ${fact.stored_at}` : ""),
  };
}
