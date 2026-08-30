/**
 * MONEY INSIDE FREE TEXT — the patterns, extracted 2026-08-29 (roadmap 4.6).
 *
 * These lived in `synthesis-redact.ts`, which needs them to scrub a synthesized
 * document before writing it. `redact.ts` needs the same patterns for a
 * different reason, and could not import them: synthesis-redact imports
 * redact.ts, so the dependency would have been circular.
 *
 * ── WHY redact.ts NEEDS THEM: 31 ADDRESSES CONTAIN PRICES ───────────────────
 *
 * Lark's Address field is dual-purpose — roadmap 4.6 records it as "addresses
 * on some rows, renewal notes on others". Measured: 1,476 service lines carry
 * one, and **31 of those hold a price** rather than an address:
 *
 *     "$348.00 / Upgrading to Linode 40 (wait for details) 10 accounts $96.00"
 *     "1 Account - $96.00 per year"
 *     "Based Price / acc - $100.33"
 *
 * `address` is free text and not a MONEY_FIELD, so field-level redaction
 * cannot see it. Proven against production before this landed: a staff member
 * without `client.money` got `contract_value` and `price` correctly stripped
 * and **$348.00, $96.00 and $972.00 still in the body**.
 *
 * Adding `address` to MONEY_FIELDS would have been the wrong fix — it would
 * strip 1,351 real postal addresses to hide 31 prices. The channel is the
 * problem, not the column.
 *
 * MOVED, NOT COPIED. Two copies of what counts as money is the failure this
 * repo keeps re-learning; `synthesis-redact.ts` re-exports these so its own
 * callers are untouched.
 */

/** What replaces a redacted figure. Shared, so the two callers cannot drift. */
export const MONEY_PLACEHOLDER = "[commercial value removed]";

const CURRENCY = "(?:SGD|S\\$|USD|US\\$|MYR|RM|AUD|A\\$|EUR|GBP|HKD|CNY|RMB|IDR|THB|PHP|INR|JPY|[$€£¥])";

/** 1,308.00 · 1308 · 1.308,00 · 64.80 · 12k · 1.2m */
const AMOUNT = "\\d[\\d,.\\s]*\\d|\\d";
const SCALE = "(?:\\s*[kKmM]\\b)?";

/**
 * Units that make a number NOT money, checked immediately after the figure.
 *
 * Hours are the load-bearing entry — see the header. The rest stop obvious
 * false positives: "$" never precedes them, but the commercial-noun rule below
 * would otherwise eat "the fee covers 3 pages".
 */
const NUMBER_UNITS = "(?:hours?|hrs?|man[- ]?hours?|credits?|days?|weeks?|months?|years?|pages?|items?|users?|sites?|posts?|px|%)";

/**
 * Nouns that make a nearby figure commercial.
 *
 * The window is deliberately tight — up to 24 characters of filler between the
 * noun and the figure — because a wide window turns "the price is right, call
 * me on 6555 3687" into a redaction. Measured against the real bodies fetched
 * for the eval, 24 covers "the total comes to", "at a cost of", "quoted at
 * around" and stops short of the next sentence.
 */
const MONEY_NOUNS = "(?:price[sd]?|pricing|cost(?:s|ing)?|fee[s]?|charge[sd]?|quote[sd]?|quotation|amount|total|subtotal|invoiced?|payable|payment|paid|deposit|balance due|budget|rate card|contract value)";

interface Pattern {
  key: string;
  re: RegExp;
}

/**
 * ORDER IS SIGNIFICANT. `currency-amount` runs first so that "SGD 1,308.00" is
 * consumed whole; the noun-proximity rule running first would replace "1,308.00"
 * and leave a naked "SGD" behind, which reads as a redaction that half worked.
 */
const PATTERNS: ReadonlyArray<Pattern> = [
  {
    key: "currency-amount",
    re: new RegExp(`${CURRENCY}\\s*(?:${AMOUNT})${SCALE}`, "gi"),
  },
  {
    key: "amount-currency",
    re: new RegExp(`(?:${AMOUNT})${SCALE}\\s*(?:${CURRENCY}|dollars?|euros?|pounds?|ringgit)\\b`, "gi"),
  },
  {
    key: "noun-amount",
    // The negative lookahead is what keeps service credits and man-hours out of
    // it: "8 hours" after "the cost" is a quantity, not a figure.
    re: new RegExp(`\\b${MONEY_NOUNS}\\b[^\\d\\n]{0,24}(?:${AMOUNT})${SCALE}(?!\\s*${NUMBER_UNITS})`, "gi"),
  },
];

export interface MoneyHit {
  rule: string;
  text: string;
}

/**
 * WHAT THE DETECTOR FOUND. Separate from the redactor on purpose.
 *
 * The eval asserts this fires on the UNREDACTED input first. A redaction test
 * that only checks the output is clean passes vacuously against an input that
 * never had money in it — CP8, one layer over, and the reason `eval:money`
 * asserts the unredacted `client_360` carries money in those buckets before it
 * asserts the redacted one does not.
 */
export function findMoney(text: string | null | undefined): MoneyHit[] {
  const hits: MoneyHit[] = [];
  const s = String(text ?? "");
  for (const p of PATTERNS) {
    // A fresh RegExp per call: a module-level /g regex carries `lastIndex`
    // between calls and would skip the first hit of every second invocation.
    const re = new RegExp(p.re.source, p.re.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) {
      if (m[0].trim()) hits.push({ rule: p.key, text: m[0].trim() });
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  return hits;
}

export interface TextRedaction {
  text: string;
  hits: MoneyHit[];
}

/**
 * Replace every commercial figure with a placeholder.
 *
 * A PLACEHOLDER, NOT A DELETION, for the same reason `redactMoney` attaches a
 * note rather than dropping the key: an absent figure reads as "no price was
 * discussed", which is a different and misleading claim from "there was one and
 * it is not shown". A future reader of the document — human or model — has to
 * be able to tell those apart.
 */
export function redactMoneyText(text: string | null | undefined): TextRedaction {
  const hits = findMoney(text);
  let out = String(text ?? "");
  for (const p of PATTERNS) {
    out = out.replace(new RegExp(p.re.source, p.re.flags), MONEY_PLACEHOLDER);
  }
  // Collapse "[…removed] [—removed]" runs produced by two adjacent figures.
  out = out.replace(new RegExp(`(?:${MONEY_PLACEHOLDER.replace(/[[\]]/g, "\\$&")}[\\s,;.]*){2,}`, "g"), `${MONEY_PLACEHOLDER} `);
  return { text: out.trim(), hits };
}
