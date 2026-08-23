/**
 * The golden corpus's assertion vocabulary, its resolvers, and its evaluator.
 *
 * ROADMAP 16.A.1, migration 0105. **This file is the single implementation of
 * "what counts as a correct answer" for the corpus**, and both callers import
 * it — `scripts/corpus-seed.mjs` to decide whether a question is gradeable at
 * all, and `evals/corpus-run.mjs` to decide whether an answer passed.
 *
 * That arrangement is not an accident of tidiness. `eval-suite.ts` carries the
 * scar in its own header: when the CLI's date fix was written inline, the
 * console kept using the drifting intervals, and the same prompt scored 9/9
 * from the command line and 8/9 on screen with nothing to say which was lying.
 * Two sources of truth for a correct answer is the failure this repo keeps
 * re-learning, so the seeder and the runner must agree by construction rather
 * than by review.
 *
 * ── RAW NODE HAS TO BE ABLE TO LOAD THIS ────────────────────────────────────
 *
 * Both callers are `.mjs` and import this `.ts` directly (Node 24 strips types
 * on import). So: no path aliases, `.ts` extensions on relative imports, and
 * nothing type-stripping cannot erase — no enums, namespaces, decorators or
 * constructor parameter properties. `scripts/check-eval-imports.mjs` enforces
 * this and will fail the gate if it is broken.
 *
 * ── ASSERTIONS ARE DATA, NOT CLOSURES ───────────────────────────────────────
 *
 * `EvalQuestion.check` is a closure, which is right for nine hand-written
 * questions in a file. It is wrong here: a corpus item lives in a table, and a
 * closure cannot. So an assertion is jsonb with a `kind`, and this module is
 * the interpreter. The vocabulary is deliberately small and deliberately
 * boring — substring, set and regex tests:
 *
 *   { kind: "contains_all",     needles: [...] }
 *   { kind: "contains_any",     needles: [...] }
 *   { kind: "contains_at_least", needles: [...], min: 4 }
 *   { kind: "not_contains",     needles: [...] }
 *   { kind: "regex",            pattern: "...", flags: "i" }
 *   { kind: "all_of",           of: [ ...assertions ] }
 *
 * NO LLM-JUDGE, for the reason `eval-suite.ts` already gives: it "would make
 * the gate itself a thing that can regress, and a flaky gate gets disabled."
 *
 * ── RESOLVERS: WHERE THE EXPECTED VALUE COMES FROM ──────────────────────────
 *
 * Any `needles` array may instead be a `from` spec, which is read from the
 * database AT RUN TIME:
 *
 *   { kind: "contains_any", from: { resolver: "contacts_of_site", url: "..." } }
 *   { kind: "contains_any", from: { resolver: "expiry", site: "...", lineType: "hosting" } }
 *
 * **Nothing about the expected answer is stored.** That is the same discipline
 * `readFixtureDates()` enforces, generalised past the ABC fixture: the row
 * moves when a sync runs, and an expectation frozen at seed time starts
 * reporting false failures the next day. CLAUDE.md, §"ONE IMPLEMENTATION OF
 * WHAT DATE IS CORRECT": *"a moving target against a fixed row is the same bug
 * as a fixed target against a moving row."*
 *
 * ── A RESOLVER THAT CANNOT DECIDE RETURNS NOTHING ───────────────────────────
 *
 * `momentum.asia` has two hosting service lines, expiring 2024-09-03 and
 * 2025-09-03. There is no correct single answer to "when does momentum.asia
 * hosting expire?", so the resolver reports `unresolved` and the runner scores
 * it as neither a pass nor a fail. It does not take the newest, the oldest, or
 * the active one — inventing a tie-break here would make the corpus assert
 * something nobody decided. CP8, applied one item at a time.
 *
 * ── THE ONE KNOWN DUPLICATION, NAMED RATHER THAN HIDDEN ─────────────────────
 *
 * `monthYearOf()` and `mentionsExpiry()` exist privately in `eval-suite.ts` and
 * are NOT exported, so `expiryNeedles()` below re-expresses the three accepted
 * date spellings. That is a second copy of a format rule and it should not
 * survive. **The collapse runs THIS way**: eval-suite's private pair should be
 * deleted and imported from here, not the reverse, because eval-suite's version
 * is hardcoded to the ABC fixture while this one has to serve any client. The
 * date VALUE is already not duplicated — `readFixtureDates()` is imported and
 * used unchanged for `EVAL_CLIENT_ID`. Reported to the coordinator; this file
 * does not edit eval-suite.ts.
 */

import { readFixtureDates, EVAL_CLIENT_ID } from "./eval-suite.ts";

// ───────────────────────────────────────────────────────────────────────────
// Types
// ───────────────────────────────────────────────────────────────────────────

/** A spec for reading the expected value out of the database at run time. */
export interface ResolverSpec {
  resolver:
    | "client_of_site"
    | "contacts_of_site"
    | "contacts_of_client"
    | "expiry"
    | "absent_site"
    | "absent_client";
  /** A url fragment, matched case-insensitively against websites.primary_url. */
  url?: string;
  /** A url fragment identifying the site whose client/lines are wanted. */
  site?: string;
  /** An exact clients.id, when the client is known by id rather than by site. */
  clientId?: string;
  /**
   * A client name, when the client has no website row to resolve through —
   * "Tan Wei Auto" is in `clients` and in `service_lines` but has no row in
   * `websites`. Matched case-insensitively and required to be UNIQUE: a merge
   * (0057's territory) that produces two rows makes this unresolved, which is
   * the right outcome. Preferred over a hardcoded uuid, which would keep
   * resolving to a row nobody meant after a merge.
   */
  clientName?: string;
  /** domain | hosting | ssl — for the expiry resolver. */
  lineType?: string;
}

export interface Assertion {
  kind: "contains_all" | "contains_any" | "contains_at_least" | "not_contains" | "regex" | "all_of";
  needles?: string[];
  from?: ResolverSpec;
  min?: number;
  pattern?: string;
  flags?: string;
  of?: Assertion[];
}

export interface Resolution {
  /** False when the expected value could not be established unambiguously. */
  ok: boolean;
  /** The assertion with every `from` replaced by concrete needles. */
  assertion?: Assertion;
  /** What was read, for the audit column and for the failure message. */
  resolved?: unknown;
  /** Why it could not be resolved. Printed; never swallowed. */
  reason?: string;
}

export interface Verdict {
  ok: boolean;
  detail: string;
}

// ───────────────────────────────────────────────────────────────────────────
// Matching primitives
// ───────────────────────────────────────────────────────────────────────────

function hay(text: string): string {
  // NFKC for the same reason the question key is folded that way: an answer
  // rendered with full-width punctuation must not miss a substring test.
  //
  // AND THE APOSTROPHE IS FOLDED, WHICH COST A FALSE FAILURE ON THE FIRST LIVE
  // RUN. The model writes *"We don't have kumon.com.sg on record"* with U+2019,
  // a right single quotation mark. NFKC does NOT map it to an ASCII
  // apostrophe — they are different characters, not different encodings of one
  // — so the needle "don't" missed an answer that was word-for-word correct,
  // three runs out of three. It read exactly like a hallucination regression.
  //
  // This is CLAUDE.md §"SPACING AND CASE MUST NOT DECIDE WHETHER A CLIENT
  // EXISTS" in a different table: a typographic variant is not a difference in
  // meaning, and letting one decide a verdict is how a suite reports a bug that
  // is not there. Quotes are folded for the same reason — an answer quoting
  // "Care Corner" with smart quotes is the same answer.
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/[‘’ʼ′]/g, "'")
    .replace(/[“”″]/g, '"')
    .toLowerCase();
}

function present(text: string, needle: string): boolean {
  return hay(text).includes(hay(needle));
}

/**
 * The three spellings of a date this system actually emits — "2026-10-18",
 * "18 Oct 2026" and "October 2026" — reduced to needles.
 *
 * Month AND year, never month alone: eval-suite's comment on the same problem
 * is *"a check that passes on a wrong date is worse than no check"*, and a
 * bare "October" matches an answer about a different client entirely. The year
 * is required separately by the caller, which builds `all_of([year, months])`.
 *
 * Parsed as UTC on purpose. `new Date("2026-09-28")` is already midnight UTC
 * and going through local time is how every date in this project was a day
 * early once before (rule S1).
 */
export function expiryNeedles(iso: string): { year: string; spellings: string[] } {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  const full = d.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  const abbr = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const num = String(d.getUTCMonth() + 1).padStart(2, "0");
  const year = String(d.getUTCFullYear());
  return { year, spellings: [full, abbr, `${year}-${num}`] };
}

/** Language that acknowledges an absence. Used only by the absent_* resolvers. */
export const ABSENCE_PHRASES = [
  "no record",
  "no records",
  "not found",
  "no client",
  "no website",
  "no match",
  "nothing on file",
  "don't have",
  "do not have",
  "couldn't find",
  "could not find",
  "cannot find",
  "can't find",
  "isn't in",
  "is not in",
  "no result",
  "didn't find",
  "did not find",
  // Added 2026-08-24 from the ONE failing result in the first baseline run,
  // and the failure was in the CHECK, not the answer. MIRA replied "I don't find
  // any website record for kumon.com.sg" — correct, and refused by a list that
  // held "don't have" and "didn't find" but not this. CLAUDE.md records that a
  // failing check on a factually correct answer has meant a wrong check three
  // times in this suite's history; this is the fourth, and it is why the
  // baseline was run before anything was built on top of it.
  "don't find",
  "do not find",
  // Observed verbatim on live runs of the kumon.com.sg item, 2026-08-24.
  // Added because they were SEEN, not because they seemed likely — a phrase
  // list written from imagination is how an absence check quietly starts
  // accepting a hallucination that happens to be politely worded.
  "no website record",
  "no such",
];
// DELIBERATELY NOT IN THAT LIST: a bare "on record". It appeared in two of the
// three observed answers and would have made both pass — and it would also make
// *"the domain on record expires 14 March 2027"* pass, which is the exact
// hallucination this item exists to catch. The apostrophe fold above is what
// actually rescued those two, because both said "don't have". **Widening the
// accepted phrasing to rescue a false failure is how a check stops being one.**

// ───────────────────────────────────────────────────────────────────────────
// Resolvers
// ───────────────────────────────────────────────────────────────────────────

/**
 * `supabase` is deliberately untyped, for exactly the reason `eval-suite.ts`
 * records at length: this module is loaded by raw Node, so importing
 * SupabaseClient is not an option, and a hand-rolled structural type made tsc
 * blow its instantiation-depth limit against the real client. Both callers pass
 * a real service-role client.
 */
/* eslint-disable-next-line */
type Db = any;

async function sitesMatching(sb: Db, fragment: string) {
  const { data, error } = await sb
    .from("websites")
    .select("id, name, primary_url, client_id")
    .ilike("primary_url", `%${fragment}%`);
  // Always destructured and always checked. PostgREST returns an ERROR, not a
  // partial result, for a bad column name, and an unchecked error reads as
  // "no rows" — which here would silently turn a broken query into a confident
  // "we have no record of that". Four bugs in one day, CLAUDE.md.
  if (error) throw new Error(`websites ilike '${fragment}': ${error.message}`);
  return data ?? [];
}

async function clientById(sb: Db, id: string) {
  const { data, error } = await sb.from("clients").select("id, name").eq("id", id).maybeSingle();
  if (error) throw new Error(`clients ${id}: ${error.message}`);
  return data;
}

async function contactsOf(sb: Db, clientId: string) {
  const { data, error } = await sb
    .from("contacts")
    .select("full_name, email, is_primary")
    .eq("client_id", clientId);
  if (error) throw new Error(`contacts of ${clientId}: ${error.message}`);
  return data ?? [];
}

/**
 * The expiry date for one client and one line type, or nothing.
 *
 * **For the ABC fixture this delegates to `readFixtureDates()`** rather than
 * running its own query, so the case that already has an owner keeps exactly
 * one implementation. Every other client needs a query readFixtureDates cannot
 * serve — it hardcodes EVAL_CLIENT_ID.
 *
 * Returns null when there is not exactly one distinct date. Two hosting lines
 * with different expiries is not a date; it is a question about which line, and
 * nobody has answered it.
 */
async function expiryOf(sb: Db, clientId: string, lineType: string): Promise<string | null> {
  if (clientId === EVAL_CLIENT_ID) {
    const fixture = await readFixtureDates(sb);
    const picked = (fixture as Record<string, string | undefined>)[lineType];
    return picked ?? null;
  }
  const { data, error } = await sb
    .from("service_lines")
    .select("expires_at")
    .eq("client_id", clientId)
    .eq("line_type", lineType)
    .not("expires_at", "is", null);
  if (error) throw new Error(`service_lines ${clientId}/${lineType}: ${error.message}`);
  // `data` comes off the deliberately-untyped client, so `new Set(data.map(…))`
  // infers Set<unknown> and the spread is not assignable to string. Assert the
  // row shape once, then let Set be told what it holds — rather than casting the
  // result, which would hide a genuinely wrong element type.
  const rows = (data ?? []) as Array<{ expires_at: string }>;
  const distinct = [...new Set<string>(rows.map((r) => r.expires_at.slice(0, 10)))];
  return distinct.length === 1 ? distinct[0] : null;
}

/**
 * Turn one resolver spec into needles, or explain why it cannot be done.
 *
 * Every "cannot" here is a real state the corpus reports rather than papers
 * over, and each one has a live example in this database:
 *   - `carecorner.org.sg` matched one site whose client is named "Gabriel Yue"
 *   - `momentum.asia` has two hosting lines with different dates
 *   - `kumon.com.sg` matches no site at all, which is what makes it a good
 *     hallucination test rather than a broken question
 */
export async function resolveSpec(
  sb: Db,
  spec: ResolverSpec
): Promise<{
  ok: boolean;
  /** Flat needles, for the resolvers whose answer is a set of strings. */
  needles?: string[];
  /** A whole assertion, for resolvers whose expectation is not a flat set —
   *  an expiry needs "the year AND any one spelling of the month", which no
   *  single needle list can express. Takes precedence over `needles`. */
  assertion?: Assertion;
  resolved?: unknown;
  reason?: string;
}> {
  if (spec.resolver === "absent_site") {
    const sites = await sitesMatching(sb, spec.url ?? "");
    if (sites.length > 0) {
      return {
        ok: false,
        reason:
          `'${spec.url}' now matches ${sites.length} website row(s) — it did not when this was ` +
          `graded, so the question is no longer a test of acknowledging an absence`,
      };
    }
    return { ok: true, needles: ABSENCE_PHRASES, resolved: { absent: spec.url } };
  }

  if (spec.resolver === "absent_client") {
    const { data, error } = await sb.from("clients").select("id").ilike("name", `%${spec.url ?? ""}%`);
    if (error) throw new Error(`clients ilike '${spec.url}': ${error.message}`);
    if ((data ?? []).length > 0) {
      return { ok: false, reason: `'${spec.url}' now matches a client row; the absence test no longer applies` };
    }
    return { ok: true, needles: ABSENCE_PHRASES, resolved: { absent: spec.url } };
  }

  // Everything below needs exactly one client, reached by id, by name, or
  // through exactly one website.
  const fragment = spec.url ?? spec.site ?? spec.clientName ?? "";
  let clientId = spec.clientId ?? null;
  let siteName: string | null = null;

  if (!clientId && spec.clientName) {
    const { data, error } = await sb.from("clients").select("id, name").ilike("name", spec.clientName);
    if (error) throw new Error(`clients named '${spec.clientName}': ${error.message}`);
    if ((data ?? []).length !== 1) {
      return {
        ok: false,
        reason: `'${spec.clientName}' matches ${(data ?? []).length} client rows, not one`,
      };
    }
    clientId = data[0].id;
  }

  if (!clientId) {
    const sites = await sitesMatching(sb, fragment);
    if (sites.length === 0) return { ok: false, reason: `no website matches '${fragment}'` };
    // More than one row is only ambiguous if they belong to different clients.
    // "kumon" matches four sites across four clients; "ucommune" matches one.
    // Same Set<unknown> inference as expiryOf() above; typed the same way.
    const ids = [...new Set<string>((sites as Array<{ client_id: string }>).map((s) => s.client_id))];
    if (ids.length !== 1) {
      return {
        ok: false,
        reason: `'${fragment}' matches ${sites.length} website(s) across ${ids.length} clients — ambiguous`,
      };
    }
    clientId = ids[0];
    siteName = sites[0].name;
  }

  if (spec.resolver === "client_of_site") {
    const client = await clientById(sb, clientId as string);
    if (!client?.name) return { ok: false, reason: `website for '${fragment}' has no resolvable client` };
    // The site name is accepted too. Verz files some clients under a contact's
    // personal name — carecorner.org.sg sits under the client "Gabriel Yue" —
    // so an answer that says "Care Corner" is identifying the right record even
    // though it never utters the client row's name.
    //
    // KNOWN WEAKNESS, STATED RATHER THAN ENGINEERED AROUND: some client records
    // are a bare first name — undergroundwines.com.sg is filed under "Lucy" —
    // and a four-letter needle can be satisfied by an answer that happens to
    // contain it. The check is therefore weaker for those clients than for
    // "Poh Meng Trading and Cleaning Services Pte Ltd". Not filtered by length,
    // because dropping the short name would leave some items with no needle at
    // all and silently unresolvable; the site name is pushed alongside it,
    // which is the stronger signal where one exists.
    const needles = [client.name];
    if (siteName && siteName !== client.name) needles.push(siteName);
    return { ok: true, needles, resolved: { clientId, clientName: client.name, siteName } };
  }

  if (spec.resolver === "contacts_of_site" || spec.resolver === "contacts_of_client") {
    const contacts = await contactsOf(sb, clientId as string);
    const names = contacts
      .map((c: { full_name: string }) => c.full_name)
      .filter((n: string) => n && n.trim().length >= 3);
    if (names.length === 0) return { ok: false, reason: `client ${clientId} has no contacts on file` };
    return { ok: true, needles: names, resolved: { clientId, contacts: names } };
  }

  if (spec.resolver === "expiry") {
    const iso = await expiryOf(sb, clientId as string, spec.lineType ?? "");
    if (!iso) {
      return {
        ok: false,
        reason:
          `no single ${spec.lineType} expiry for the client behind '${fragment}' — zero rows, or ` +
          `several with different dates. Not tie-broken on purpose`,
      };
    }
    const { year, spellings } = expiryNeedles(iso);
    // THE YEAR IS REQUIRED, ONE SPELLING OF THE MONTH IS ENOUGH — and the first
    // version of this got it wrong in the direction that costs the most.
    //
    // It returned `[year, ...spellings]` as flat needles under `contains_all`,
    // which demands "2027" AND "March" AND "Mar" AND "2027-03" all at once. The
    // first live run failed three questions whose answers were factually
    // correct: "expires 1 Mar 2027" was marked wrong for not also spelling out
    // "March". That is precisely the false failure eval-suite.ts records against
    // its own Q2 — *"a first version checked only the full month word and
    // produced three false failures against answers that were factually
    // correct"* — reproduced here by building the same rule out of the wrong
    // primitive.
    //
    // So the shape, not just the values, comes from the resolver. Accepting all
    // three representations is NOT loosening what counts as correct: the year
    // is still mandatory, and a check that passes on a wrong date is worse than
    // no check.
    return {
      ok: true,
      assertion: {
        kind: "all_of",
        of: [
          { kind: "contains_all", needles: [year] },
          { kind: "contains_any", needles: spellings },
        ],
      },
      resolved: { clientId, lineType: spec.lineType, iso },
    };
  }

  return { ok: false, reason: `unknown resolver '${spec.resolver}'` };
}

/**
 * Walk an assertion tree and replace every `from` with concrete needles.
 *
 * If ANY branch cannot resolve, the whole expectation is unresolved. A
 * partially-resolved assertion would silently become a weaker test than the one
 * that was graded, and pass more often — the most expensive kind of green.
 */
export async function resolveAssertion(sb: Db, assertion: Assertion): Promise<Resolution> {
  if (assertion.kind === "all_of") {
    const parts: Assertion[] = [];
    const resolved: unknown[] = [];
    for (const child of assertion.of ?? []) {
      const r = await resolveAssertion(sb, child);
      if (!r.ok) return r;
      parts.push(r.assertion as Assertion);
      resolved.push(r.resolved);
    }
    return { ok: true, assertion: { kind: "all_of", of: parts }, resolved };
  }

  if (!assertion.from) return { ok: true, assertion, resolved: null };

  const r = await resolveSpec(sb, assertion.from);
  if (!r.ok) return { ok: false, reason: r.reason };

  // A resolver that returns a whole assertion OVERRIDES the kind written in the
  // catalogue. The catalogue says "check the expiry"; only the resolver knows
  // that means year-AND-any-month-spelling rather than a flat set.
  if (r.assertion) return { ok: true, assertion: r.assertion, resolved: r.resolved };

  const filled: Assertion = { kind: assertion.kind, needles: r.needles };
  if (assertion.min !== undefined) filled.min = assertion.min;
  return { ok: true, assertion: filled, resolved: r.resolved };
}

// ───────────────────────────────────────────────────────────────────────────
// Evaluation
// ───────────────────────────────────────────────────────────────────────────

/**
 * Check a RESOLVED assertion against an answer.
 *
 * Pure and synchronous, so `--self-test` can exercise every branch with no
 * database and no network. Throws on an unresolved assertion rather than
 * treating a missing needle list as "nothing to check" — an empty check that
 * passes is CP8's whole complaint.
 */
export function evaluate(assertion: Assertion, answer: string): Verdict {
  const a = answer ?? "";

  if (assertion.kind === "all_of") {
    const details: string[] = [];
    for (const child of assertion.of ?? []) {
      const v = evaluate(child, a);
      if (!v.ok) return v;
      details.push(v.detail);
    }
    return { ok: true, detail: details.join("; ") };
  }

  if (assertion.kind === "regex") {
    if (!assertion.pattern) throw new Error("regex assertion has no pattern");
    const re = new RegExp(assertion.pattern, assertion.flags ?? "i");
    return re.test(a)
      ? { ok: true, detail: `matched /${assertion.pattern}/` }
      : { ok: false, detail: `no match for /${assertion.pattern}/` };
  }

  const needles = assertion.needles;
  if (!needles || needles.length === 0) {
    // Never "passes because there was nothing to check".
    throw new Error(`assertion '${assertion.kind}' has no needles — unresolved assertions must not be evaluated`);
  }

  const hits = needles.filter((n) => present(a, n));

  if (assertion.kind === "contains_all") {
    const missing = needles.filter((n) => !present(a, n));
    return missing.length === 0
      ? { ok: true, detail: `all present: ${needles.join(", ")}` }
      : { ok: false, detail: `missing: ${missing.join(", ")}` };
  }

  if (assertion.kind === "contains_any") {
    return hits.length > 0
      ? { ok: true, detail: `found: ${hits.join(", ")}` }
      : { ok: false, detail: `none of: ${needles.join(", ")}` };
  }

  if (assertion.kind === "contains_at_least") {
    const min = assertion.min ?? 1;
    return hits.length >= min
      ? { ok: true, detail: `${hits.length}/${min} required: ${hits.join(", ")}` }
      : { ok: false, detail: `only ${hits.length} of ${min} required, from: ${needles.join(", ")}` };
  }

  if (assertion.kind === "not_contains") {
    return hits.length === 0
      ? { ok: true, detail: `absent, as required: ${needles.join(", ")}` }
      : { ok: false, detail: `must not appear, but did: ${hits.join(", ")}` };
  }

  throw new Error(`unknown assertion kind '${assertion.kind}'`);
}

// ───────────────────────────────────────────────────────────────────────────
// The verdict — CP8 lives here
// ───────────────────────────────────────────────────────────────────────────

export interface RunTally {
  /** Ground-truth expectations that RESOLVED on this run. */
  gradeable: number;
  /** Of those, how many were actually asked and checked. */
  exercised: number;
  passed: number;
  failed: number;
}

/**
 * PASS, FAIL or NOT_EXERCISED — pure, so it can be proved without a network.
 *
 * **CP8: an empty row cannot corroborate.** A run over zero gradeable
 * questions, or one where nothing was actually asked, has demonstrated nothing
 * about the system and must never be recorded green. This is the same call
 * `eval:providers` check 6 makes when no active model names an inactive
 * provider, and the same one `probe-channel-resolver` makes over an empty
 * window. Printing a pass there is how `eval:money` would have gone green
 * against a client with no priced line.
 *
 * Note the order: NOT_EXERCISED is decided BEFORE the failure count, so a run
 * with nothing to check cannot fall through to `failed === 0 -> PASS`.
 */
export function verdictOf(t: RunTally): "PASS" | "FAIL" | "NOT_EXERCISED" {
  if (t.gradeable === 0) return "NOT_EXERCISED";
  if (t.exercised === 0) return "NOT_EXERCISED";
  if (t.failed > 0) return "FAIL";
  if (t.passed === 0) return "NOT_EXERCISED";
  return "PASS";
}

/** Exit codes, so CI can tell the three apart. 0 pass, 1 fail, 3 not exercised. */
export function exitCodeOf(verdict: "PASS" | "FAIL" | "NOT_EXERCISED"): number {
  if (verdict === "PASS") return 0;
  if (verdict === "FAIL") return 1;
  return 3;
}
