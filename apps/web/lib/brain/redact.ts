import { redactMoneyText } from "./money-text.ts";
/**
 * Field-level redaction for the Money capability.
 *
 * WHY THIS EXISTS — AND WHY IT SHOULD HAVE EXISTED SOONER
 *
 * `client.money` has been in the capability matrix since migration 0029,
 * togglable on every role, described as "Contract values, prices, service
 * credits and man-hours" — and it gated nothing at all. No tool mapped to it,
 * and `client_360` spreads whole database rows into its response, so contract
 * values and prices reached every asker regardless of role.
 *
 * That was verified rather than reasoned about: asked as a Staff-role user,
 * MIRA returned Beauty Language's service-credit hours, usage, remaining
 * balance and contract value. Staff does not hold `client.money`.
 *
 * A capability that appears in an admin screen and enforces nothing is worse
 * than an absent one. It reads as a decision somebody made.
 *
 * TOOL FILTERING WAS NOT ENOUGH, and that is the design point. The existing
 * model gates whole TOOLS by capability, which works when a capability maps
 * onto a tool — renewals to `expiring_services`, knowledge to
 * `knowledge_search`. Money is not like that: it is a handful of FIELDS inside
 * the client_360 result, alongside contacts, websites and ticket history that
 * everyone should see. Removing the tool would take the whole client record
 * away to hide three numbers.
 *
 * So money is redacted at field level, and the response says plainly that it
 * was — a missing key would let the reasoner conclude "no contract value on
 * file", which is a different and misleading claim from "you may not see it".
 */

/** Columns that carry a commercial figure. */
export const MONEY_FIELDS = [
  "contract_value",
  "maintenance_value",
  "renewal_rate_amount",
  "price",
] as const;

/* ===========================================================================
 * COVERED TOTALS — an aggregate that cannot be reported without its denominator
 * (roadmap 16.A.9)
 * ===========================================================================
 *
 * The measured defect: "17,264 expiring in the next 30 days" is the sum of
 * every price the database holds for that window, and it covers 51 of 176
 * lines. The other 125 carry no price at all. Nothing in the data layer said
 * so, so every caller — a tool result, a trace, a digest, a dashboard, an
 * answer — received a total with no sign that most of the rows behind it
 * contributed nothing. Prices exist on 700 of 2,920 dated service lines (24%)
 * and a real contract value on 261 of 4,544 plans (6%), so this is the normal
 * case here, not an edge.
 *
 * THE FIX IS THE SHAPE, NOT AN INSTRUCTION. The roadmap is explicit that this
 * belongs in the data layer and not in the system prompt: "a prompt instruction
 * is not an enforcement". A model told to mention coverage mentions it when it
 * feels like it. A number that arrives welded to its denominator cannot be
 * lifted out of the object without the denominator coming too — the caller
 * would have to reach past `rows` and `with_value` to get at `total`.
 *
 * So there is ONE shape, `CoveredTotal`, and every money aggregate this
 * codebase produces is one. A total that arrives as a bare number in one place
 * and as a covered object in another is two conventions, which is the same
 * defect one layer up.
 *
 * IT LIVES IN THIS FILE, beside MONEY_FIELDS, because the aggregate and its
 * redaction are one decision. Getting them apart is how `redactMoney` came to
 * know about `maintenance_plans` and `service_lines` and not about `hosting`.
 *
 * NAMING: the discriminator is `aggregate: "covered"`, NOT a key called
 * `coverage`. `website_360` already returns a `coverage` object meaning
 * "is this site covered by a live maintenance contract", which is a different
 * idea entirely. Two things called coverage in one response is how a reader —
 * human or model — starts answering the wrong question.
 */

/**
 * A total that carries the population it was computed over.
 *
 * `rows` is the DENOMINATOR: every row the aggregate ranged over, priced or
 * not. `with_value` is how many of those actually contributed. The gap is the
 * whole point, and `without_value` is stated rather than left as arithmetic —
 * a reader who has to subtract will not.
 */
export interface CoveredTotal {
  /** Discriminator. Found by a walk, so a new aggregate is handled because it exists. */
  aggregate: "covered";
  /** What the rows are, in words, for an answer to quote. */
  of_what: string;
  /** Rows the aggregate ranged over. The denominator. Never redacted — see below. */
  rows: number;
  /** Rows carrying a usable figure. What the total is really over. */
  with_value: number;
  /** rows - with_value. Stated, not implied. */
  without_value: number;
  /**
   * The sum. NULL when nothing contributed — a sum over zero contributors is
   * not zero revenue, it is an unknown one, and reporting 0 there is the CP8
   * mistake (an empty set corroborating a claim) wearing a currency symbol.
   */
  total: number | null;
  /** The single currency of the contributors, "mixed" when they disagree. */
  currency: string | null;
  /** One sentence, written to be repeated verbatim. */
  note: string;
  /** Set only when the total was removed for lack of the Money capability. */
  total_withheld?: true;
}

/**
 * THE FIELDS OF A COVERED TOTAL THAT ARE NOT COMMERCIAL.
 *
 * Note the POLARITY, which is the opposite of `MONEY_FIELDS` and deliberately
 * so. The outer walk is a denylist because a client_360 response is mostly not
 * money and only a few named columns are. Inside a covered total the reverse
 * holds: the object exists in order to carry a money figure, so everything on
 * it is commercial unless it is named here.
 *
 * That means a `median`, a `largest_line` or a `by_currency` breakdown added to
 * this interface tomorrow is withheld by default rather than leaked by default.
 * The four keys that leaked through `hosting` leaked because a list of what to
 * REMOVE fell behind a shape that grew; a list of what to KEEP cannot fail that
 * way, it can only be too strict, and too strict is visible immediately.
 */
const COVERAGE_SAFE_FIELDS = [
  "aggregate",
  "of_what",
  "rows",
  "with_value",
  "without_value",
  "note",
  "total_withheld",
];

/**
 * IS THIS ROW'S FIGURE USABLE? One predicate, one place.
 *
 * A stored ZERO counts as absent, and that is a judgement worth stating rather
 * than burying. Measured on this database: `contract_value` is non-null on
 * 3,292 of 4,544 plans and NON-ZERO on 261. Migration 0091 already settled the
 * same question for the watchlist — it had ranked 709 sites into a
 * "contract_value" tier on the strength of a zero, and the fix was to require a
 * real figure. "This client pays zero" is not a fact Laravel is asserting; it
 * is the column's default arriving where nobody typed anything.
 *
 * `service_lines.price` is unaffected either way: of 912 priced rows, zero hold
 * a value of 0, so no genuinely-free line is being miscounted here today. If
 * one ever appears, this is the single line to revisit.
 */
function hasFigure(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n !== 0;
}

function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/**
 * Build a covered total from the rows themselves.
 *
 * The rows go in, not a pre-computed count — so `rows` and `with_value` cannot
 * be derived by two different rules at two call sites, which is the
 * "one implementation, two callers" rule this repo keeps re-learning.
 *
 * MIXED CURRENCIES PRODUCE NO TOTAL. Adding SGD to USD to get one number is a
 * quieter version of the same lie this whole mechanism exists to stop. Today
 * every one of the 912 priced service lines is SGD, so this branch is
 * defensive — and it is exactly the kind of branch that is cheap now and
 * impossible to retrofit once an answer has been believed.
 */
export function coveredTotal(
  ofWhat: string,
  rows: ReadonlyArray<Record<string, unknown> | null | undefined>,
  amountField: string,
  currencyField: string = "currency"
): CoveredTotal {
  const present = rows.filter((r): r is Record<string, unknown> => !!r);
  const contributing = present.filter((r) => hasFigure(r[amountField]));
  const currencies = new Set(
    contributing.map((r) => {
      const c = r[currencyField];
      return typeof c === "string" && c.trim() ? c.trim() : "SGD";
    })
  );
  const mixed = currencies.size > 1;
  const currency = contributing.length === 0 ? null : mixed ? "mixed" : [...currencies][0];
  const sum = contributing.reduce((acc, r) => acc + Number(r[amountField]), 0);
  const total = contributing.length === 0 || mixed ? null : Math.round(sum * 100) / 100;

  const base: CoveredTotal = {
    aggregate: "covered",
    of_what: ofWhat,
    rows: present.length,
    with_value: contributing.length,
    without_value: present.length - contributing.length,
    total,
    currency,
    note: "",
  };

  // AN AGGREGATE OVER ZERO ROWS STILL REPORTS ITS ZERO. It is not omitted and
  // it is not left implicit: "no lines at all" and "lines that all lack a
  // price" are different facts and lead to different next actions, and a key
  // that vanishes when the answer is uninteresting is how a reader learns to
  // stop looking for it.
  if (base.rows === 0) {
    base.note =
      `There are no ${ofWhat} at all, so there is nothing to total. This is a genuine zero over zero ` +
      `rows, not a figure that is missing.`;
  } else if (base.with_value === 0) {
    base.note =
      `None of the ${base.rows} ${ofWhat} carries a recorded amount, so no total can be given. ` +
      `Do NOT report 0 — nothing was recorded, which is not the same as nothing being charged. ` +
      `Say that the figure is not on file.`;
  } else if (mixed) {
    base.note =
      `The ${base.with_value} of ${base.rows} ${ofWhat} that carry an amount are in more than one ` +
      `currency, so they have deliberately not been added together. Report them per currency or not at all.`;
  } else if (base.without_value > 0) {
    base.note =
      `${fmt(base.total as number)} ${currency} across the ${base.with_value} of ${base.rows} ${ofWhat} ` +
      `that carry a recorded amount; the other ${base.without_value} carry none, so the real figure is ` +
      `HIGHER by an unknown amount. Never quote this total without saying it covers ` +
      `${base.with_value} of ${base.rows}.`;
  } else {
    base.note =
      `${fmt(base.total as number)} ${currency} across all ${base.rows} ${ofWhat} — every one carries a ` +
      `recorded amount, so this total is complete.`;
  }
  return base;
}

function isCoveredTotal(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    (v as Record<string, unknown>).aggregate === "covered"
  );
}

/**
 * WHAT A NON-MONEY ASKER SEES OF A COVERED TOTAL, AND THE ARGUMENT FOR IT.
 *
 * The total goes. The DENOMINATOR STAYS. That is a decision, not an oversight,
 * and it is the one place where 16.A.9 and 0046 pull against each other.
 *
 * The case against keeping it: "51 of 176 lines carry a price" tells someone
 * without the Money capability that prices exist on 51 specific-ish rows, and
 * `stripDeep` REMOVES the `price` key rather than nulling it, so the rows
 * themselves no longer distinguish a priced line from an unpriced one. On a
 * single-row result, `with_value: 1` does say "this line has a price on file".
 *
 * Why it stays anyway:
 *
 *  1. EXISTENCE IS NOT MAGNITUDE, and this capability has never hidden
 *     existence. 0046 chose FIELD-level redaction precisely so the record's
 *     shape survives, and `redactMoney`'s own note already tells the asker that
 *     contract values and prices "have been removed from this result" — an
 *     explicit statement that such values exist. A count of how many cannot
 *     reconstruct any of them; counts do not leak amounts, and no differencing
 *     of counts across queries produces one either.
 *  2. WITHHOLDING IT RECREATES THE DEFECT FOR THE MAJORITY OF ASKERS. Most
 *     staff do not hold Money. If the denominator left with the total, a
 *     support agent would be told only that commercial values were removed,
 *     with no way to know that 71% of the lines never had one — and would then
 *     ask a colleague who does hold Money for "the renewal total" and be given
 *     a number covering 29% of the rows. The defect would propagate through a
 *     person instead of a field, which is worse, because nothing can test it.
 *  3. THE FAILURE MODES ARE ASYMMETRIC. Disclosing the denominator costs, at
 *     worst, the knowledge that a price exists — already implied by the note.
 *     Withholding it costs the honesty of every downstream figure.
 *
 * The mechanism is an ALLOWLIST, not a subtraction: everything on the object
 * that is not in COVERAGE_SAFE_FIELDS is dropped, so a field added to
 * `CoveredTotal` later is withheld by default. `total_withheld` is set so the
 * absence of `total` can never be read as zero, and the note is rewritten to
 * carry the coverage without the figure.
 */
function stripCoveredTotal(agg: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(agg)) {
    if (COVERAGE_SAFE_FIELDS.includes(k)) out[k] = v;
  }
  out.total_withheld = true;
  const rows = Number(agg.rows ?? 0);
  const withValue = Number(agg.with_value ?? 0);
  const withoutValue = Number(agg.without_value ?? 0);
  out.note =
    `${withValue} of ${rows} ${String(agg.of_what ?? "rows")} carry a recorded amount and ` +
    `${withoutValue} carry none. THE TOTAL ITSELF HAS BEEN WITHHELD because the person asking does not ` +
    `hold the Money capability — it is not zero and it is not missing from the database. ` +
    `You may say how many rows carry a figure; never state, estimate or infer the amount.`;
  return out;
}

/**
 * SERVICE CREDITS ARE DELIBERATELY NOT REDACTED.
 *
 * Rupash, 2026-08-15: "service credits balances can be visible to staffs as
 * those are not sensitive data."
 *
 * He is right, and the distinction is real. `hours_remaining` is operational —
 * how much work a client can still draw — and the person answering the ticket
 * needs it. `contract_value` is commercial. The original capability
 * description bundled them, which is why they need separating rather than the
 * whole lot being hidden together.
 */
const NEVER_REDACTED = ["man_hours", "used_man_hours", "bal_man_hours", "credit_type"];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Strip every money field from anywhere in the structure.
 *
 * IT USED TO NAME THE KEYS IT CLEANED, AND THAT IS THE BUG THIS EXISTS TO
 * CLOSE. The first version rewrote `out.maintenance_plans` and
 * `out.service_lines` and stopped there, which read as complete because those
 * are the two tables that hold prices. But `client_360` also returns `domains`,
 * `hosting`, `ssl` and `cdn` — `byType()` filters of the SAME service-line row
 * objects — and `stripRow` returned a shallow COPY, so rewriting
 * `service_lines` left the originals sitting in those four arrays with `price`
 * intact. Someone without the Money capability got line prices back through
 * `hosting`, underneath a note telling them commercial values had been removed.
 *
 * A key list has to be kept in step with a response shape that grows; a walk
 * does not. Anything added to client_360 later — another `byType` bucket, a
 * nested summary, a joined row — is covered because it exists, not because
 * somebody remembered to add it here.
 *
 * That is not hypothetical: `service_lines_removed_from_lark` (migration 0067)
 * arrived while this was being written and needed a branch of its own under the
 * old shape. A line deleted in Lark is still a service_lines row and still
 * carries a price — a historical charge is exactly as commercially sensitive as
 * a current one — and the walk covers it without being told.
 *
 * Returns copies; the input is never mutated, since callers (the admin console,
 * the reasoner) may hold the unredacted object for their own use.
 *
 * `seen` MAPS EACH ORIGINAL TO ITS CLEANED COPY rather than merely recording
 * that it has been visited. A visited-set is the reflex, and it recreates this
 * exact bug: the second sighting of a shared row returns the ORIGINAL, price
 * intact — which is what `service_lines` and `hosting` are, the same object
 * twice. Written that way first, and the eval caught it. The map also closes
 * the cycle case, since the copy is registered before its own fields are
 * walked.
 */
function stripDeep<T>(value: T, seen: Map<object, unknown> = new Map()): T {
  // ── MONEY INSIDE FREE TEXT (4.6, 2026-08-29) ────────────────────────────
  //
  // Removing a KEY protects a contract value that is a named column. It does
  // nothing about a price written INSIDE a string, and Lark's dual-purpose
  // Address field holds exactly that: measured, **31 of 1,476 addresses carry
  // a price** rather than an address —
  //
  //     "1 Account - $96.00 per year"
  //     "Based Price / acc - $100.33"
  //
  // Proven against production before this branch existed: a staff member
  // without `client.money` received `contract_value` and `price` correctly
  // stripped and **$348.00, $96.00 and $972.00 still in the body**.
  //
  // Adding `address` to MONEY_FIELDS would have been the wrong fix — it strips
  // 1,351 real postal addresses to hide 31 prices. **The channel is the
  // problem, not the column**, which is why this is a walk over VALUES and
  // reuses 16.E.6's proven patterns rather than growing a second key list.
  if (typeof value === "string") {
    return redactMoneyText(value).text as unknown as T;
  }
  if (Array.isArray(value)) {
    const hit = seen.get(value);
    if (hit) return hit as T;
    const out: unknown[] = [];
    seen.set(value, out);
    for (const v of value) out.push(stripDeep(v, seen));
    return out as unknown as T;
  }
  if (isPlainObject(value)) {
    const hit = seen.get(value);
    if (hit) return hit as T;
    /**
     * A COVERED TOTAL IS HANDLED AS A UNIT, NOT FIELD BY FIELD — and this is
     * the branch whose absence would have leaked the whole thing.
     *
     * `total`, `currency`, `rows` and `with_value` are not in MONEY_FIELDS and
     * never should be: `total` is far too generic a key to strip everywhere,
     * and `rows` is not money at all. So the generic walk below would have
     * copied a covered total through UNTOUCHED — a sum of every price in the
     * result, delivered underneath the note saying commercial values had been
     * removed. That is the `hosting` leak of 2026-08-18 exactly, reintroduced
     * by the very mechanism added to make totals honest.
     *
     * Keyed on the DISCRIMINATOR, not on where the object sits, so an
     * aggregate nested anywhere — inside `summary`, inside a future per-site
     * breakdown, inside an array — is covered because it is one.
     */
    if (isCoveredTotal(value)) {
      const stripped = stripCoveredTotal(value as Record<string, unknown>);
      seen.set(value, stripped);
      return stripped as unknown as T;
    }
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [k, v] of Object.entries(value)) {
      if ((MONEY_FIELDS as readonly string[]).includes(k) && !NEVER_REDACTED.includes(k)) continue;
      out[k] = stripDeep(v, seen);
    }
    return out as unknown as T;
  }
  // Strings, numbers, nulls, dates — and anything else with a prototype of its
  // own, which is left by reference rather than being flattened into a plain
  // object it is not.
  return value;
}

export interface RedactionResult<T> {
  data: T;
  /** Non-null when something was removed, so the caller can say so. */
  note: string | null;
}

/**
 * Remove commercial figures from a client-360 response when the asker lacks
 * the Money capability.
 *
 * `canSeeMoney` true returns the object untouched — including for service
 * callers and anyone in allow_all mode, so nothing changes for n8n, Dify or
 * the eval suite.
 */
export function redactMoney<T extends Record<string, unknown>>(
  client360: T,
  canSeeMoney: boolean
): RedactionResult<T> {
  if (canSeeMoney) return { data: client360, note: null };

  return {
    data: stripDeep(client360),
    // Written for the model to repeat, not for a log. Somebody who cannot see
    // a contract value should be told that plainly and pointed somewhere,
    // rather than left believing none is recorded.
    note:
      "Contract values, plan prices and renewal amounts have been removed from this result because " +
      "the person asking does not hold the Money capability. Do not guess at them or infer them from " +
      "other figures. If asked, say plainly that you cannot show commercial values at their access " +
      "level and that Rupash can grant it. Service-credit hours are NOT restricted — report those normally. " +
      "Any object marked `aggregate: \"covered\"` has kept its COVERAGE (how many rows carry an amount, " +
      "out of how many) and lost only the amount — you may state the coverage, and should, because it is " +
      "how the reader knows the figure they cannot see is itself incomplete.",
  };
}
