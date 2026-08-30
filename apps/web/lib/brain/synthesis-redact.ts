/**
 * REDACT BEFORE YOU WRITE — the constraint 16.E.6 is built around.
 *
 * The item states it plainly: *"synthesis must redact before it writes — an
 * entry from a money-bearing ticket would otherwise carry contract values into
 * a document anyone can read, bypassing field-level redaction entirely."*
 *
 * ── WHY `redactMoney` IS NOT ENOUGH, WHICH IS THE WHOLE POINT ───────────────
 *
 * `lib/brain/redact.ts` is field-level and correct at what it does: it walks a
 * result object and removes any key in MONEY_FIELDS at any depth. That protects
 * `client_360` because a contract value there is a NAMED COLUMN in a row.
 *
 * A ticket body is prose. `"Attached is a receipt for your payment of SGD
 * 1,308.00."` has no key called `price`, so `stripDeep` copies it through
 * untouched — and that is not a bug in `stripDeep`, it is the boundary of what
 * field-level redaction can do. `evals/synthesis-redaction.mjs` asserts exactly
 * that on real ticket 28957 before asserting this file fixes it, because a
 * proof that only shows the fix working never shows what it was for.
 *
 * And the destination is what makes it matter. `knowledge_documents` has **no
 * per-field gating at all** — `search_knowledge()` returns `content` whole to
 * anyone who can search knowledge, regardless of `client.money`. Once a figure
 * is inside a document, every gate this codebase built in 0046 and 0067 is
 * behind it. So the redaction has to happen on the way IN, once, and it has to
 * fail closed.
 *
 * ── THREE THINGS THIS DELIBERATELY DOES NOT DO ──────────────────────────────
 *
 *  1. **It does not redact service credits or man-hours.** Rupash, 2026-08-15:
 *     *"service credits balances can be visible to staffs as those are not
 *     sensitive data."* `hours_remaining` is operational — it is what the
 *     person answering the ticket needs. A synthesis entry saying "the client
 *     had 8 hours left" is fine; one saying "the client paid SGD 1,308" is not.
 *     `NUMBER_UNITS` exists to keep that line, and the eval tests it in both
 *     directions.
 *  2. **It does not redact bare numbers.** `1308` on its own is a version, a
 *     ticket id, a port, a postcode. Stripping every number would make the
 *     documents useless and would still not be complete, so the rules are about
 *     MONEY MARKERS: a currency token, or a commercial noun within reach of a
 *     figure. Where that leaves a hole, the hole is stated below rather than
 *     papered over.
 *  3. **It does not decide whether an entry is safe.** `assertNoMoney` throws;
 *     it never returns a boolean nobody checks. A redactor that reports a
 *     problem to a caller who ignores it is the `client.money` defect again —
 *     a control that looks configured and is not.
 *
 * ── THE KNOWN HOLE, STATED ──────────────────────────────────────────────────
 *
 * An amount written with no currency marker and no nearby commercial noun —
 * *"we agreed twelve hundred for the migration"* — is not caught. Words are not
 * matched, only digits. This is a real limit and the honest mitigation is the
 * one already in the design: a human approves each candidate cluster before any
 * body is fetched, and the *entry* is reviewed before it is written. The
 * detector narrows the review; it does not replace it.
 *
 * RAW-NODE LOADABLE (`scripts/check-eval-imports.mjs`): no path aliases, no
 * extension-less local imports, no enums, no parameter properties.
 */

import { redactMoney } from "./redact.ts";

export const REDACTOR_VERSION = "16.E.6-1";

/** What replaces a figure. Never an empty string — see below. */
// Re-exported from money-text.ts — see the note below.

/**
 * Currency tokens seen in this tenant's mail plus the obvious neighbours.
 *
 * `S$` before `$` matters: alternation is first-match, and putting `$` first
 * would leave a stranded `S` in front of every placeholder.
 */
// MOVED to `money-text.ts` (4.6) so `redact.ts` can use the same patterns
// without a circular import. Re-exported so this module’s callers are
// unchanged — one definition of what counts as money, two readers.
import { findMoney, redactMoneyText, MONEY_PLACEHOLDER, type MoneyHit, type TextRedaction } from "./money-text.ts";
export { findMoney, redactMoneyText, MONEY_PLACEHOLDER, type MoneyHit, type TextRedaction } from "./money-text.ts";

export interface SynthesisEntry {
  title: string;
  content: string;
  /** Structured evidence the entry was built from — client rows, ticket rows. */
  context?: Record<string, unknown>;
}

export interface RedactedEntry {
  entry: SynthesisEntry;
  /** Every figure removed, with the rule that caught it. For the audit trail. */
  removed: MoneyHit[];
  redactorVersion: string;
}

/**
 * Run the text redactor over every string in a structure, at any depth.
 *
 * THIS EXISTS BECAUSE THE FIRST VERSION DID NOT HAVE IT AND THE GATE CAUGHT IT.
 * `redactEntry` originally cleaned the title and the content and handed the
 * structured context to `redactMoney` alone — which is field-level, so the
 * ticket SUBJECT copied into `context.ticket.subject` kept its "SGD 1,308.00"
 * verbatim. `assertNoMoney` refused the write on the first live run of
 * `evals/synthesis-redaction.mjs`, which is the gate doing precisely its job:
 * **the same prose leak, one key over.**
 *
 * The lesson is the one `stripDeep` already carries. A rule applied to the
 * surfaces somebody listed falls behind a payload that grows; a walk does not.
 * So the text rule now applies to every string in the entry, not to the two
 * fields that happened to be named.
 */
function redactStringsDeep(value: unknown, hits: MoneyHit[], seen: Map<object, unknown> = new Map()): unknown {
  if (typeof value === "string") {
    const r = redactMoneyText(value);
    hits.push(...r.hits);
    return r.text;
  }
  if (Array.isArray(value)) {
    const cached = seen.get(value);
    if (cached) return cached;
    const out: unknown[] = [];
    seen.set(value, out);
    for (const v of value) out.push(redactStringsDeep(v, hits, seen));
    return out;
  }
  if (typeof value === "object" && value !== null) {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const cached = seen.get(value);
    if (cached) return cached;
    const out: Record<string, unknown> = {};
    seen.set(value, out);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactStringsDeep(v, hits, seen);
    }
    return out;
  }
  return value;
}

/**
 * The one function a writer may call. Both halves, in the right order.
 *
 * FIELD REDACTION FIRST, THEN TEXT. `redactMoney` REMOVES a money key outright,
 * so running it first means the text pass never has to reason about a numeric
 * `contract_value`; running it second would leave the text pass to turn
 * `contract_value: 12000` into a placeholder string and call it handled, which
 * reads as redacted while the key survives.
 *
 * Structured context goes through the EXISTING `redactMoney` rather than a
 * second implementation of it — `stripDeep`'s walk already covers a shape that
 * grows, and reimplementing it here is how `hosting` came to keep its prices
 * for two days while `service_lines` lost them.
 */
export function redactEntry(entry: SynthesisEntry): RedactedEntry {
  const title = redactMoneyText(entry.title);
  const content = redactMoneyText(entry.content);
  const removed: MoneyHit[] = [...title.hits, ...content.hits];

  // `canSeeMoney: false` unconditionally. There is no caller identity here and
  // there must not be one: a knowledge document has no reader at write time, so
  // "who is asking" is unanswerable and the only safe answer is nobody.
  const context = entry.context
    ? (redactStringsDeep(redactMoney(entry.context, false).data, removed) as Record<string, unknown>)
    : undefined;

  return {
    entry: { title: title.text, content: content.text, context },
    removed,
    redactorVersion: REDACTOR_VERSION,
  };
}

export class MoneySurvivedError extends Error {
  hits: MoneyHit[];
  constructor(hits: MoneyHit[]) {
    super(
      `refusing to write: ${hits.length} commercial figure(s) survived redaction — ` +
        hits.map((h) => `${h.rule}:"${h.text}"`).join(", ")
    );
    this.name = "MoneySurvivedError";
    this.hits = hits;
  }
}

/**
 * THE GATE. Re-scan the FINAL text and refuse rather than report.
 *
 * It runs the detector again over what would actually be written, not over what
 * the redactor believed it produced. Those are different claims, and the gap
 * between them is where every silent redaction failure in this repo has lived:
 * `stripDeep` returning the original object on a second sighting, `redactMoney`
 * rewriting `service_lines` while `hosting` pointed at the same rows.
 *
 * It also walks the structured context, so a money field that arrives under a
 * key `stripDeep` does not know about is caught here as prose in its own value.
 */
export function assertNoMoney(redacted: RedactedEntry): void {
  const surfaces = [
    redacted.entry.title,
    redacted.entry.content,
    redacted.entry.context ? JSON.stringify(redacted.entry.context) : "",
  ];
  const hits: MoneyHit[] = [];
  for (const s of surfaces) {
    for (const h of findMoney(s)) {
      // The placeholder itself must not re-trigger a rule.
      if (!h.text.includes(MONEY_PLACEHOLDER)) hits.push(h);
    }
  }
  if (hits.length) throw new MoneySurvivedError(hits);
}

/**
 * Redact, then refuse if anything survived. This is what a writer calls.
 *
 * Two steps in one function because separating them is how the second gets
 * skipped — the same reason `coveredTotal` builds the total from the rows
 * rather than taking a count somebody else computed.
 */
export function redactForWrite(entry: SynthesisEntry): RedactedEntry {
  const redacted = redactEntry(entry);
  assertNoMoney(redacted);
  return redacted;
}
