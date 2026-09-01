/**
 * 6.15.5 — flag an answer quoting a date or an amount that appears in no tool
 * result from that same turn.
 *
 * ── THE TRACE CANNOT DO THIS, WHICH IS THE FIRST THING TO SAY ─────────────
 *
 * The roadmap item reads *"the trace makes them possible (compare what the
 * answer asserts against what the tools actually returned)"*. It does not.
 * `tool_calls` (0049) stores `result_summary` — "7 matches", "no rows" — and
 * never the payload, deliberately: a `client_360` result is 10KB+ and six
 * rounds of those across thousands of questions would dwarf every business
 * table. So a check written against the trace would be comparing an answer to
 * a sentence about the data rather than to the data.
 *
 * The place where the answer and the real results are both in hand is INSIDE
 * the reasoner, for the few seconds of one turn. That is where this runs.
 *
 * ── DATES AND MONEY ONLY. NOT COUNTS, AND THAT IS THE WHOLE DESIGN ────────
 *
 * A model legitimately DERIVES numbers: "5 tickets" is counted from an array,
 * "three of them expired" from a filter. Neither string appears anywhere in the
 * payload, and flagging them would make this fire on almost every correct
 * answer — a detector that cries wolf on the true cases is worse than none,
 * because the first thing anybody does is stop reading it.
 *
 * A DATE is different: MIRA is instructed never to compute one, and every date
 * she may quote came from a record. An AMOUNT is the same — a contract value is
 * read, not derived. Those two are the "cheapest useful version" the item asks
 * for, and they are also the two where being wrong matters most: a wrong expiry
 * date is what somebody acts on.
 *
 * ── IT NEVER TOUCHES THE ANSWER ───────────────────────────────────────────
 *
 * It records a flag. It does not withhold, rewrite or annotate anything a
 * person sees, and every entry point is wrapped so a malformed payload costs a
 * flag rather than an answer — the same trade `buildProvenanceLine` and
 * `extractCitations` already make.
 *
 * ── AND IT IS DELIBERATELY A HAYSTACK MATCH, NOT A PARSE ──────────────────
 *
 * "Did this string appear anywhere in anything a tool returned this turn" is a
 * weaker question than "is this claim true", and it is the one that can be
 * answered without a second model call and without a second definition of what
 * each tool returns. It cannot catch a real figure attached to the wrong
 * client. It can catch a figure that came from nowhere, which is what a
 * hallucinated date is.
 */

/** Every way a stored date may legitimately be written in an answer. */
function dateVariants(y: number, m: number, d: number): string[] {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const full = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    `${y}-${pad(m)}-${pad(d)}`,
    `${d}/${m}/${y}`,
    `${pad(d)}/${pad(m)}/${y}`,
    `${d} ${months[m - 1]} ${y}`,
    `${d} ${full[m - 1]} ${y}`,
    `${months[m - 1]} ${d}, ${y}`,
    `${full[m - 1]} ${d}, ${y}`,
  ].map((s) => s.toLowerCase());
}

/**
 * Dates the answer states, as a normalised (y, m, d) key each.
 *
 * A YEAR ALONE IS NOT A DATE and is not collected: "since 2019" is prose, and
 * treating it as a claim would flag every sentence with a year in it.
 */
export function datesIn(text: string): string[] {
  const out = new Set<string>();
  const add = (y: number, m: number, d: number) => {
    if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return;
    out.add(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  };
  const MONTHS: Record<string, number> = {};
  ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].forEach(
    (m, i) => (MONTHS[m] = i + 1)
  );

  for (const m of text.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) add(+m[1], +m[2], +m[3]);
  // Day-first, which is how Singapore writes it and how every screen here
  // renders it. Ambiguous with month-first for days under 13; both readings
  // are added, because the cost of a missed variant is a FALSE ALARM and the
  // cost of an extra one is only a missed flag.
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)) {
    add(+m[3], +m[2], +m[1]);
    add(+m[3], +m[1], +m[2]);
  }
  for (const m of text.matchAll(/\b(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g)) {
    const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mon) add(+m[3], mon, +m[1]);
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mon) add(+m[3], mon, +m[2]);
  }
  return [...out];
}

/**
 * Amounts the answer states, as bare digit strings.
 *
 * ONLY WITH A CURRENCY MARKER. A number on its own is a count nine times out of
 * ten, and this fires on none of them. `$1,234.50` and `SGD 1234.50` both
 * reduce to `1234.5`, because the payload may hold either `"1234.50"` or
 * `1234.5` and a string compare on the raw text would miss its own source.
 */
export function amountsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:\$|\bSGD\s?|\bUSD\s?)\s?([\d,]+(?:\.\d+)?)/gi)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(n) || n === 0) continue;
    out.add(String(n));
  }
  return [...out];
}

export type FigureCheck = {
  /** How many distinct figures were examined. Zero means the check was vacuous. */
  checked: number;
  /** The ones that appear in no tool result this turn. */
  unsupported: string[];
};

/**
 * Compare an answer against everything the tools returned this turn.
 *
 * `payloads` is the raw JSON handed back to the model, exactly as it went into
 * the conversation — not a summary of it. The QUESTION is included in the
 * haystack: a figure the asker supplied and MIRA repeated back is quoted, not
 * invented, and flagging it would be the commonest false alarm there is.
 */
export function checkFigures(answer: string, payloads: string[], question = ""): FigureCheck {
  try {
    const dates = datesIn(answer);
    const amounts = amountsIn(answer);
    const checked = dates.length + amounts.length;
    if (checked === 0) return { checked: 0, unsupported: [] };

    const hay = (payloads.join(" ") + " " + question).toLowerCase();
    const unsupported: string[] = [];

    for (const iso of dates) {
      const [y, m, d] = iso.split("-").map(Number);
      // A stored date may be `2026-10-18`, `2026-10-18T00:00:00+00:00`, or
      // already rendered — so every variant is tried, and a hit on any of them
      // is support. Missing a variant here produces a FALSE ALARM, which is
      // the failure this detector must not have.
      if (!dateVariants(y, m, d).some((v) => hay.includes(v))) unsupported.push(iso);
    }

    for (const n of amounts) {
      // `1234.5` must match a payload holding `1234.50` or `1234`, so the
      // integer and the two-decimal forms are all tried.
      const num = Number(n);
      const forms = [n, num.toFixed(2), String(Math.round(num))];
      if (!forms.some((f) => hay.includes(f.toLowerCase()))) unsupported.push(`$${n}`);
    }

    return { checked, unsupported };
  } catch {
    // A flag is a courtesy on top of a working answer. Never let it cost one.
    return { checked: 0, unsupported: [] };
  }
}
