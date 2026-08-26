import type { FanoutRequest } from "./fanout.ts";
import type { SecurityContext } from "./security-context.ts";
// A VALUE import, and a deliberate one — see "THE MATCH DECISION IS THE
// SUPERVISOR'S OWN" below. `.ts` on the relative specifier, no `@/` alias, for
// the reason `fanout.ts`/`supervisor.ts` both state: `evals/span-detect.mjs`
// loads this module with raw Node, which does no extension resolution.
import { decideFromRules } from "./supervisor.ts";
import type { DepartmentRule } from "./supervisor.ts";

/**
 * §16.F.16 — "Detecting that a question spans two departments, and building the
 * request `fanOut()` is waiting for."
 *
 * `fanOut()` (16.F.8) dispatches a pre-built `FanoutRequest[]` and has no
 * opinion about how that list gets built. `decideSupervisor()` (16.F.4)
 * deliberately CANNOT supply it: 16.F.13.1 hardened
 * `SupervisorDecision.departmentKey` to `string | undefined` specifically so a
 * question could never be sent to every department to see who answers — *"the
 * function signature forbids it."* That item names the intended caller only as
 * *"a caller choosing to"* and never built one. This file is that caller's
 * decision half, and nothing else.
 *
 * ── THIS IS NOT A LOOSENING OF 16.F.13.1, AND THE DISTINCTION IS THE WHOLE ──
 * ── DESIGN ──────────────────────────────────────────────────────────────────
 *
 * `supervisor.ts` is untouched. Its return type still cannot name two
 * departments, and this file does not import, extend, subclass or re-implement
 * `decideSupervisor()`. What is genuinely new here is that this IS the one
 * place in the codebase that produces an ARRAY of department keys — so the
 * entire burden of this file is showing that the array can only ever be built
 * from EXPLICIT, COORDINATED, GUARDED mentions the asker actually typed, and
 * never by enumerating the department list.
 *
 * There is no code path here that reads "all departments" and hands them to
 * `fanOut`. `detectDepartmentSpan` cannot return a department the question did
 * not NAME: every key in its output traces back to a keyword that matched the
 * question text, carried in `evidence` so a trace can show which word fired.
 * A question naming nothing returns `null`, and a question naming exactly one
 * department also returns `null` — the single-department flow is the default
 * and this function's job is to stay out of its way.
 *
 * ── THE BAR IS DELIBERATELY HIGH, AND 16.F.13'S MEASUREMENT IS WHY ──────────
 *
 * 16.F.13's own basis: **220 of 232 conversations answered in one or two tool
 * rounds.** Most questions are not multi-step, and a fan-out buys nothing on
 * them while costing a second model call (11–16s), a second permission check,
 * and a second place for an error to compound. A FALSE "this spans two
 * departments" is therefore expensive in a way a false negative is not: a
 * missed span degrades to today's behaviour exactly (one department answers,
 * as it does for every question in production right now), while a false span
 * spends real money and latency to answer a question one department already
 * covered fine.
 *
 * So the shape of this file is `fast-path-rules.ts` (16.A.6), not a classifier:
 * a small number of anchored, explicit, high-precision requirements with
 * disqualifying guards, in the same discipline as that file's
 * `JUDGEMENT_WORDS_RE` — *"A question phrased differently correctly does not
 * match and falls through to the model — which is the whole safety argument,
 * not a gap in this file."* Read that sentence as applying to every guard
 * below.
 *
 * ── WHAT CANNOT HONESTLY BE BUILT TODAY, STATED BEFORE ANYTHING ELSE ────────
 *
 * **VERZ HAS EXACTLY ONE DEPARTMENT.** `departments` holds one active row,
 * 'maintenance' — re-verified live rather than assumed, the same discipline
 * `fanout.ts` and `supervisor.ts` each applied to their own opening claim. So
 * there is no such thing as a real question that spans two departments, and
 * there is no corpus of real "Sales-shaped" or "Web-shaped" phrasing to learn
 * a vocabulary from.
 *
 * That constraint decides the interface. **This file ships no department
 * vocabulary of its own.** It takes `DepartmentRule[]` — the SAME
 * caller-supplied array `decideSupervisor()`'s step 2 already takes, imported
 * as a type rather than redeclared — for exactly the reason `supervisor.ts`
 * gives for not putting that array in a table: *"a rule table today would hold
 * rows for departments that do not exist, to be read by a routing channel that
 * does not exist either — `client.money`-gates-nothing shipped a second time."*
 * Inventing a plausible-sounding Sales lexicon here and calling it evidence
 * would be worse than that: it would be a fixture masquerading as a measured
 * fact.
 *
 * What IS real, testable and shipped here is the DECISION LOGIC — the
 * requirements, the guards, and the construction of a `FanoutRequest[]` the
 * real `fanOut()` consumes unmodified. `evals/span-detect.mjs` proves it by
 * calling the real `fanOut()` with this function's real output.
 *
 * ── THE MATCH DECISION IS THE SUPERVISOR'S OWN, NOT A SECOND COPY ───────────
 *
 * "Does this question name department X's vocabulary" is a question
 * `supervisor.ts` already answers, in `decideFromRules`. Writing a second
 * matcher here would be the duplication this repo keeps paying for (one
 * `readFixtureDates()`, one `canonical_domain()`, one filter inside
 * `v_service_expiry`) — and the failure would be quiet: the supervisor routes
 * a question to Sales while this file reports Sales was never mentioned, or
 * the reverse.
 *
 * So the authoritative per-department decision here is literally
 * `decideFromRules(question, [rule]) === rule.departmentKey` — the real,
 * already-exported supervisor function, called once per rule with a
 * single-rule array. One implementation, no drift possible, and
 * `supervisor.ts` needed no change to allow it.
 *
 * `findDepartmentMentions` exists ALONGSIDE that, not instead of it, because
 * the coordination requirement below needs to know WHERE in the question each
 * mention sits and `decideFromRules` returns only a key. The two are held
 * together by failing closed rather than by hoping they agree: a department
 * `decideFromRules` confirms but the mention finder cannot locate produces NO
 * span (see `departmentReferences`), and a mention the finder locates for a
 * department `decideFromRules` did not confirm is discarded. **Drift between
 * the two can therefore only ever make this file MORE conservative, never
 * less** — which is the one direction a disagreement is allowed to go.
 *
 * ── THE FOUR REQUIREMENTS, AND WHAT EACH ONE IS FOR ─────────────────────────
 *
 * All four must hold. Any one failing returns `null`.
 *
 *   R1  TWO DISTINCT DEPARTMENTS ARE NAMED. Confirmed by `decideFromRules`,
 *       per department, against the caller's vocabulary. One department, or
 *       none, is not a span — it is the ordinary case.
 *
 *   R2  EACH MENTION IS A DEPARTMENT REFERENCE, NOT A RECORD-TYPE MODIFIER.
 *       This is the guard that does almost all of the work, and it is the one
 *       grounded in real data rather than in reasoning — see the measurement
 *       below.
 *
 *   R3  THE TWO REFERENCES ARE COORDINATED, IN ONE SENTENCE. There must be a
 *       coordinator (`and`, `plus`, `as well as`, `along with`, `&`, a comma…)
 *       between the first reference and the last, and no sentence break
 *       between them. Two departments named in unrelated clauses is not one
 *       request that needs both.
 *
 *   R4  NO DISQUALIFYING CONSTRUCTION ANYWHERE IN THE QUESTION. Disjunction,
 *       comparison, or exclusion — each of which names two departments while
 *       asking for one. See `spanDisqualifier`.
 *
 * ── R2, MEASURED AGAINST EVERY REAL QUESTION, NOT REASONED ABOUT ────────────
 *
 * `ai_conversations` where `source = 'human'` holds **74 rows, 50 distinct
 * after normalising** (read live 2026-08-26; 16.F.13's own "232 conversations"
 * is a different, larger denominator — every conversation, not just the human
 * ones — and the two must not be quoted as though they measured the same
 * thing). Every real occurrence of the one real department's own name in that
 * corpus is a RECORD-TYPE MODIFIER, not a reference to the department:
 *
 *     "the maintenance plan for sree narayana mission"
 *     "their maintenance contract worth"
 *     "how many wordpress maintenance expiring today"
 *     "who handles maintenance renewals ?"
 *     "when is snm hosting and maintenance expiring?"
 *     "laravel maintenance portal"
 *
 * **Every one. There is not a single real question in which "maintenance"
 * refers to the department.** So a bare vocabulary hit is a terrible span
 * signal, and R2 is what stands between this detector and firing on the
 * ordinary compound questions people actually ask.
 *
 * The last example is the sharpest, and it is why R3 alone is not enough:
 * *"when is snm hosting and maintenance expiring?"* names two topics, joined
 * by "and", in one sentence. Under any vocabulary that assigns "hosting" and
 * "maintenance" to different departments it satisfies R1, R3 and R4 outright.
 * R2 is the only thing that stops it — "maintenance" is followed by
 * "expiring", so it is naming a record that expires, not a department to ask.
 *
 * **This was found by running the detector over the real corpus, not by
 * inspection.** The first draft of `RECORD_NOUN_AFTER_RE` carried "expiry" and
 * not "expiring", and that question was flagged as a span. The list below is
 * the widened one. A guard written from imagination and never run against the
 * questions people actually type would have shipped that false positive.
 *
 * ── REACHABILITY IS DELIBERATELY NOT CHECKED HERE ───────────────────────────
 *
 * `security` is used for EXACTLY ONE THING below: the `allowed === false`
 * short-circuit, the same defensive guard `planFanout` and `decideSupervisor`
 * each keep for the identical reason (it should be unreachable via the real
 * request path, and must fail closed if it is not).
 *
 * It is **not** used to filter the detected departments down to the ones this
 * asker can reach, and that is a decision rather than an omission. Dropping an
 * unreachable department here would hand `fanOut()` a shorter list, and the
 * asker would get a combined answer with no indication that a department they
 * named was never asked — the "half-answer that reads as complete" failure
 * `fanout.ts`'s property (b) exists to prevent, reintroduced one layer above
 * it. `planFanout` is the ONE place that decides reachability; it turns an
 * unreachable department into a `verdict: "refused"` part with a message
 * naming it. This file's job is to report what the question NAMED. Whether the
 * asker may address it is the next layer's decision, made once.
 *
 * The same reasoning `supervisor.ts` already applies to its classifier
 * candidates — *"NEVER pre-filtered to what this asker can reach… filtering
 * first would let a wrong-but-reachable department silently win"* — pointed at
 * the other end of the same mechanism.
 *
 * ── EACH DEPARTMENT GETS THE WHOLE QUESTION, VERBATIM ───────────────────────
 *
 * `FanoutRequest.question` is the original question, unmodified, for every
 * department. The alternative — splitting the question into a per-department
 * sub-question — would mean either a model call (the 11–16s cost this entire
 * item exists to avoid spending, and the cost 16.F.13's measurement argues
 * against) or a heuristic rewrite of the asker's own words, where being wrong
 * means asking a department a question nobody asked. Nothing is invented and
 * nothing is dropped: each department's own agent sees exactly what was typed
 * and answers the part within its scope, and `FanoutPart.question` therefore
 * shows in the trace precisely what each department was asked.
 *
 * The honest cost, stated rather than hidden: each agent sees text outside its
 * own remit. That is a PROMPT concern, not a permission one — every hop still
 * re-checks the same `SecurityContext`, and 16.F.10.2's `deriveForAgent` can
 * only narrow it. Splitting the question is a reasonable later refinement once
 * a second department exists to measure it against; it is not something to
 * guess at now.
 *
 * ── NOT WIRED INTO ANY LIVE PATH, FOR THE SAME REASON AS ITS TWO NEIGHBOURS ─
 *
 * `app/api/brain/ask/route.ts` is untouched. With one department there is
 * nothing to detect a span ACROSS: R1 cannot be satisfied by a vocabulary with
 * one entry, so wiring this in today would add a call that provably returns
 * `null` on every question in production. `fanout.ts` and `supervisor.ts` both
 * shipped unwired on this same reasoning, and both name the same unblocker:
 * **16.F.5, a second real department.** Until then the live proof does not
 * exist and claiming it would be the CP8 vacuous pass.
 */

/** One place in the question where one department's vocabulary matched. */
export interface DepartmentMention {
  departmentKey: string;
  /** The keyword from that department's rule that matched, as authored. */
  keyword: string;
  /** Index into the original question of the first character of the match. */
  at: number;
  /** Index one past the last character of the match. */
  end: number;
}

/** What the caller hands `fanOut()`, plus the evidence for why. */
export interface DepartmentSpan {
  /** Two or more distinct keys, in order of first surviving reference. */
  departmentKeys: string[];
  /** Exactly what `fanOut()` consumes, one per department, in the same order. */
  requests: FanoutRequest[];
  /**
   * Which words actually fired, per department, after the R2 filter. For a
   * trace and for a human reading why a question was split — NEVER read by a
   * gate, the same standing `SecurityContext.origin` has.
   */
  evidence: DepartmentMention[];
}

export type SpanDisqualifier = "disjunction" | "comparison" | "exclusion";

// ---------------------------------------------------------------------------
// R2 — a department reference vs a record-type modifier.
// ---------------------------------------------------------------------------

/**
 * A department's own name immediately followed by one of these is naming a
 * RECORD, not the department: "maintenance plan", "domain renewal", "hosting
 * expiring". Grounded in the real corpus (see this file's header) rather than
 * imagined — and widened once already, after running it over that corpus
 * flagged "snm hosting and maintenance expiring?" as a span because the first
 * draft carried "expiry" and not "expiring".
 *
 * Anchored at the start of the remaining text so it only ever inspects the
 * word DIRECTLY after the match, never anything later in the sentence.
 */
// Exported since 16.F.19 — reused unmodified by `agent-span-detect.ts`'s own
// R2. Neither regex reads a department name or anything else department-
// specific; both only inspect the word immediately before/after WHATEVER
// matched, so they are already correct at any altitude.
export const RECORD_NOUN_AFTER_RE =
  /^[\s'’-]*(?:s\b[\s'’]*)?(?:plans?|contracts?|records?|renewals?|renewing|renews|portals?|expiry|expiries|expir(?:e|es|ed|ing)|due|dates?|hours?|credits?|tickets?|invoices?|fees?|costs?|prices?|reports?|history|agreements?|packages?|subscriptions?|quotes?|orders?|types?|status|statuses|balances?|notes?|lines?|items?)\b/i;

/**
 * A department's own name immediately preceded by one of these is naming a
 * PRODUCT, not the department: "wordpress maintenance", "laravel maintenance
 * portal", "website maintenance". Also grounded in the real corpus — Verz's
 * own plan titles are literally of this shape ("WP Maintenance (Basic)",
 * "Website Maintenance Gold"), which is why the word appears this way in the
 * questions people type.
 *
 * Anchored at the END of the preceding text, so only the word DIRECTLY before
 * the match is inspected.
 */
export const PRODUCT_WORD_BEFORE_RE =
  /\b(?:wordpress|wp|shopify|magento|woocommerce|drupal|laravel|website|site|annual|monthly|yearly|custom|free|paid|basic|optimize|optimise|gold|platinum|silver|turquoise|premium)[\s-]*$/i;

/**
 * Is this particular mention a modifier use rather than a reference to the
 * department itself? Per-MENTION, not per-department, deliberately: a question
 * that says "the maintenance plan expires — can maintenance and sales both
 * confirm?" mentions the same department twice, once as a modifier and once as
 * a reference, and the reference is the one that counts.
 *
 * Typed to exactly `{at, end}` since 16.F.19, not the wider `DepartmentMention`
 * — the body below never reads `.departmentKey`, and narrowing to what is
 * actually used is what lets `agent-span-detect.ts` reuse this function
 * unmodified against its own positioned mentions, without either file
 * needing to share a field name that would only be true by coincidence.
 * `DepartmentMention` itself stays untouched (8 call sites inside this
 * file's own proven 44/44 detector — no reason to touch it for this).
 */
export function isModifierUse(question: string, mention: { at: number; end: number }): boolean {
  const after = question.slice(mention.end);
  if (RECORD_NOUN_AFTER_RE.test(after)) return true;
  const before = question.slice(0, mention.at);
  return PRODUCT_WORD_BEFORE_RE.test(before);
}

// ---------------------------------------------------------------------------
// R3 — coordination, in one sentence.
// ---------------------------------------------------------------------------

/**
 * Any of these strictly between the first and last reference means the two are
 * in different sentences, and two departments named in unrelated sentences is
 * not one request that needs both.
 *
 * A dot inside a domain ("acme.com") also trips this, which costs a span in
 * the conservative direction and is left as-is: refusing to split a question
 * because it happened to contain a URL degrades to today's single-department
 * behaviour exactly, which is the cheap failure.
 */
// Exported since 16.F.19 — reused unmodified by `agent-span-detect.ts`'s own
// R3. Pure sentence-structure regexes, no department vocabulary at all.
export const SENTENCE_BREAK_RE = /[.?!;\n]/;

/** An explicit coordinator joining the two references — "and", "&", a comma, … */
export const COORDINATOR_RE = /\band\b|\bplus\b|\balso\b|\bas\s+well\s+as\b|\balong\s+with\b|\btogether\s+with\b|&|,/i;

// ---------------------------------------------------------------------------
// R4 — question-wide disqualifiers.
// ---------------------------------------------------------------------------

/**
 * "maintenance OR sales?" names two departments and asks WHICH ONE. Fanning
 * out to both answers a question nobody asked, and it is the exact shape
 * 16.F.4's supervisor exists to resolve — one department, chosen. Deliberately
 * aggressive (a bare "or" anywhere disqualifies): a false span is the
 * expensive error, a false negative degrades to today's behaviour.
 */
const DISJUNCTION_RE = /\bor\b|\beither\b|\bneither\b|\bwhether\b|\bwhich\s+(?:one|of|team|department|agent|side)\b/i;

/**
 * "what's the difference between the maintenance and sales process?" names two
 * departments and asks about the RELATION between them. Two disconnected
 * half-answers do not answer it. Kin to `fast-path-rules.ts`'s
 * `JUDGEMENT_WORDS_RE`, and deliberately NOT an import of it — that constant
 * guards a different question (is this asking for a stored attribute, or for a
 * judgement about one), and coupling two unrelated rule sets so they must
 * change together is its own defect.
 */
const COMPARISON_RE =
  /\bcompar\w*\b|\bdifference[s]?\b|\bvs\.?\b|\bversus\b|\binstead\s+of\b|\brather\s+than\b|\bbetter\b|\bworse\b|\bbest\b|\bworst\b|\bprefer\w*\b|\bbetween\b/i;

/**
 * "maintenance but not sales", "everything except sales" — two named, one
 * wanted. `only`/`just` are included because both narrow to one; a bare "no"
 * is deliberately NOT, being far commoner as ordinary prose than as an
 * exclusion.
 */
// `\b\w*n['’]t\b` and not `\bn't\b`, which never fires: there is no word
// boundary between the "o" and the "n" of "don't", so the naive form silently
// matches nothing. Caught by testing the guard rather than reading it.
const EXCLUSION_RE =
  /\bnot\b|\b\w*n['’]t\b|\bwithout\b|\bexclud\w*\b|\bexcept\b|\bapart\s+from\b|\bother\s+than\b|\bonly\b|\bjust\b|\bbut\b|\bnone\b/i;

/**
 * Which disqualifier fired, by name, or null.
 *
 * Returns the NAME rather than a boolean so a test can prove a question was
 * rejected for the RIGHT reason. A suite asserting only `detect(...) === null`
 * passes just as happily when an unrelated guard did the work — the same
 * "a test that fails for the wrong reason is worse than one that fails for the
 * right one" trap CLAUDE.md records, pointed at a passing test instead.
 */
export function spanDisqualifier(question: string): SpanDisqualifier | null {
  const q = String(question ?? "");
  if (DISJUNCTION_RE.test(q)) return "disjunction";
  if (COMPARISON_RE.test(q)) return "comparison";
  if (EXCLUSION_RE.test(q)) return "exclusion";
  return null;
}

// ---------------------------------------------------------------------------
// R1 — which departments the question names, and where.
// ---------------------------------------------------------------------------

/** The same escape + whole-word construction `supervisor.ts`'s `matchesKeyword` uses, with `g` so every occurrence is located rather than only the first. */
function keywordRegex(keyword: string): RegExp | null {
  const escaped = String(keyword ?? "").trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return null;
  return new RegExp(`\\b${escaped}\\b`, "gi");
}

/**
 * Every position at which any rule's vocabulary matches, sorted by position.
 *
 * LOCATION ONLY. Whether a department counts as named is `decideFromRules`'s
 * decision, applied in `departmentReferences` below — see this file's header
 * for why the two are separate and why a disagreement between them can only
 * make this file more conservative.
 */
export function findDepartmentMentions(
  question: string,
  rules: readonly DepartmentRule[]
): DepartmentMention[] {
  const q = String(question ?? "");
  const out: DepartmentMention[] = [];
  for (const rule of rules) {
    if (!rule?.departmentKey?.trim()) continue;
    for (const keyword of rule.keywords ?? []) {
      const re = keywordRegex(keyword);
      if (!re) continue;
      let m = re.exec(q);
      while (m) {
        out.push({ departmentKey: rule.departmentKey, keyword, at: m.index, end: m.index + m[0].length });
        m = re.exec(q);
      }
    }
  }
  out.sort((a, b) => a.at - b.at || a.end - b.end);
  return out;
}

/**
 * The mentions that survive R1 and R2 — confirmed by the supervisor's own
 * matcher, and used as a department reference rather than as a record-type
 * modifier.
 *
 * Returns an empty array when the two matchers disagree in the direction that
 * matters (a department `decideFromRules` confirms but no mention can be
 * located for), rather than proceeding on the half it does have. See this
 * file's header: failing closed is what keeps the two in step without a second
 * copy of the rule.
 */
export function departmentReferences(
  question: string,
  rules: readonly DepartmentRule[]
): DepartmentMention[] {
  const q = String(question ?? "").trim();
  if (!q) return [];

  // R1, decided by the REAL supervisor function, one rule at a time.
  const confirmed = new Set<string>();
  for (const rule of rules) {
    if (!rule?.departmentKey?.trim()) continue;
    if (decideFromRules(q, [rule]) === rule.departmentKey) confirmed.add(rule.departmentKey);
  }
  if (confirmed.size === 0) return [];

  const located = findDepartmentMentions(q, rules).filter((m) => confirmed.has(m.departmentKey));

  // The fail-closed half. A department the supervisor confirms but the mention
  // finder cannot place means the two have drifted; refusing outright is the
  // only direction that cannot produce a wrong span.
  const locatedKeys = new Set(located.map((m) => m.departmentKey));
  for (const key of confirmed) {
    if (!locatedKeys.has(key)) return [];
  }

  // R2.
  return located.filter((m) => !isModifierUse(q, m));
}

// ---------------------------------------------------------------------------
// THE DETECTOR.
// ---------------------------------------------------------------------------

/**
 * Does this question genuinely need more than one department, and if so which?
 *
 * Returns `null` for the overwhelming majority — a question naming nothing, a
 * question naming one department, a question naming two where one of them is a
 * record-type modifier, an uncoordinated pair, or anything carrying a
 * disqualifying construction. A `null` means the caller falls through to the
 * existing single-department flow, unchanged.
 *
 * `security` gates nothing here except the defensive `allowed` check; see this
 * file's header for why reachability is `planFanout`'s decision and not this
 * function's.
 */
export function detectDepartmentSpan(
  security: SecurityContext,
  question: string,
  rules: readonly DepartmentRule[]
): DepartmentSpan | null {
  const q = String(question ?? "").trim();
  if (!q) return null;
  // Defensive, and should be unreachable via a real request path — the
  // top-level gate refuses the whole request long before this. Kept for the
  // same reason `planFanout` and `decideSupervisor` keep theirs.
  if (!security?.allowed) return null;
  if (!rules || rules.length === 0) return null;

  // R4 first: it is the cheapest check and the only one that reads the whole
  // question at once, so a disqualified question costs one regex pass rather
  // than a full mention scan.
  if (spanDisqualifier(q)) return null;

  const references = departmentReferences(q, rules);
  if (references.length < 2) return null;

  // R1, on the surviving references only.
  const order: string[] = [];
  for (const ref of references) {
    if (!order.includes(ref.departmentKey)) order.push(ref.departmentKey);
  }
  if (order.length < 2) return null;

  // R3, measured between the FIRST and LAST surviving reference.
  const first = references[0];
  const last = references[references.length - 1];
  const between = q.slice(first.end, last.at);
  if (SENTENCE_BREAK_RE.test(between)) return null;
  if (!COORDINATOR_RE.test(between)) return null;

  return {
    departmentKeys: order,
    // The whole question, verbatim, to each department — see this file's
    // header for why nothing is split, rewritten or dropped.
    // FanoutRequest.key, generalized for 16.F.19 — this caller's own `key`
    // is always a department key, unchanged.
    requests: order.map((departmentKey): FanoutRequest => ({ key: departmentKey, question: q })),
    evidence: references,
  };
}
