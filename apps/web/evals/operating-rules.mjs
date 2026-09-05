/**
 * §12.4 — the source-of-truth precedence rule reaches a real request.
 *
 *   node evals/operating-rules.mjs
 *
 * ── WHY A RULE IN A FILE IS NOT A RULE IN EFFECT ───────────────────────────
 *
 * Until 2026-09-01 the system prompt said dates in tool results were
 * authoritative and said NOTHING about which SYSTEM wins when Laravel and the
 * Lark Base disagree. Every conflict was therefore settled by whatever the
 * model felt like, on every answer, with nothing on screen to say so.
 *
 * The fix is text in `SYSTEM_PROMPT`. That makes this eval's job specific:
 * **grepping the constant would prove nothing.** This repository has shipped a
 * correct fix into a branch that never ran (the Lark thread context) and has
 * twice written assertions that matched their own explanatory comments. So
 * this loads the prompt the way a REQUEST loads it — through
 * `assistant-config`, which resolves the stored prompt or falls back to the
 * constant — and asserts on what comes back.
 *
 * That distinction is live right now, not hypothetical: `assistants.mira`
 * holds an EMPTY `system_prompt`, so the constant is what ships. If somebody
 * saves a prompt in the console tomorrow, the constant stops being the answer
 * and this eval starts checking the thing that actually runs.
 *
 * Needs Supabase and self-skips without it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
};

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* CI has no .env.local */
}

console.log("OPERATING RULES — §12.4 source precedence");
console.log("═".repeat(78));

if (
  process.env.GATE_OFFLINE === "1" ||
  !process.env.NEXT_PUBLIC_SUPABASE_URL ||
  !process.env.SUPABASE_SERVICE_ROLE_KEY
) {
  console.log("  SKIPPED — GATE_OFFLINE or no Supabase credentials.");
} else {
  // ── RESOLVING THE PROMPT THE WAY A REQUEST DOES, WITHOUT IMPORTING IT ───
  //
  // `assistant-config.ts` cannot be loaded by raw Node: it imports
  // `./reasoner`, and reasoner.ts is built on `@/` path aliases throughout —
  // deliberately, since it is server code that Next resolves. Making it
  // loadable would be a refactor of the largest file in the project to satisfy
  // a test, which is the tail wagging the dog.
  //
  // So this reproduces `storedOrBuiltIn`: the STORED prompt wins, and the
  // constant is the floor when the stored one is blank. The important part is
  // that it CHECKS WHICH ONE APPLIES rather than assuming — today
  // `assistants.mira.system_prompt` is empty, so the constant ships; the day
  // somebody saves a prompt in the console, this starts checking that instead,
  // which is the only version that would then be running.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const rows = await fetch(`${url}/rest/v1/assistants?select=system_prompt&key=eq.mira`, {
    headers: { apikey: key, authorization: `Bearer ${key}` },
  }).then((r) => r.json());
  const stored = (Array.isArray(rows) ? rows[0]?.system_prompt : null) ?? "";

  let prompt = stored.trim();
  let source = "the stored prompt in `assistants.mira`";
  if (!prompt) {
    const src = fs.readFileSync(path.resolve(here, "..", "lib", "brain", "reasoner.ts"), "utf8");
    prompt = src.match(/export const SYSTEM_PROMPT\s*=\s*`([\s\S]*?)`;/)?.[1] ?? "";
    source = "the SYSTEM_PROMPT floor in reasoner.ts (no stored prompt)";
  }

  // CP8 FIRST. An empty prompt would make every assertion below pass or fail
  // for the wrong reason, so establish there is something real to check and
  // say WHERE it came from — a check that cannot name its source is a check
  // that cannot be trusted when it disagrees with production.
  ok("a system prompt resolves for the live agent", prompt.length > 500, `${prompt.length} chars from ${source}`);

  // Each source named with what it owns. Asserted as PAIRS, not as bare
  // vendor names — "Laravel" alone appears in this repository's prose
  // constantly, and a prompt that merely mentions it decides nothing.
  const owns = (system, thing) =>
    new RegExp(`${thing}[^\\n]*${system}|${system}[^\\n]*${thing}`, "i").test(prompt);

  ok("Laravel is named as the system of record for man-hours", owns("Laravel", "man-hour"));
  ok("the Lark Base is named for renewals", owns("Lark Base", "renewal"));
  ok("Freshdesk is named for tickets", owns("Freshdesk", "ticket"));
  ok(
    "client identity is claimed as OURS, not the sources'",
    /which records belong to one company is ours/i.test(prompt),
    "the row that stops a source's name outranking a recorded merge"
  );

  // THE BEHAVIOURAL HALF: what to do when nobody owns the fact. A precedence
  // table alone would leave the residual case — two sources, same fact, no
  // owner — resolved silently, which is the defect being fixed.
  ok(
    "an unowned disagreement must be REPORTED, not resolved silently",
    /say they disagree/i.test(prompt) && /never pick one silently/i.test(prompt)
  );
  ok(
    "…and never averaged",
    /never average/i.test(prompt),
    "the same rule computeCost follows for a model priced twice"
  );

  // And the counter-case, which is the one that produces wrong answers in the
  // other direction: two different things are not a contradiction.
  ok(
    "two different facts are not treated as a contradiction",
    /is not a contradiction/i.test(prompt),
    "maintenance ended in March, hosting renews in November — both true"
  );

  // The document exists and says it is a draft. R8 is closed by a document
  // somebody signs off, so a version claiming to be final before that would
  // be the wrong kind of done.
  const doc = path.resolve(here, "..", "..", "..", "docs", "OPERATING_RULES.md");
  const text = fs.existsSync(doc) ? fs.readFileSync(doc, "utf8") : "";
  ok("the five definitions are written down", text.length > 2000, `${text.length} chars`);
  // ── WHAT THIS ASSERTED UNTIL 2026-09-05, AND WHY IT CHANGED ─────────────
  //
  // It asserted `Status: DRAFT`, with the note "R8 closes when a person owns
  // it, not when a file exists". That was the right check while nobody owned
  // it: a document declaring itself final before anyone had signed it off
  // would have been the wrong kind of done.
  //
  // Rupash signed it off and took ownership on 2026-09-05, so the assertion
  // has to move to the thing it was standing in for. NOT flipped to match the
  // new text -- that would be a test following the document again, which this
  // file has already been caught doing once. An OWNER and a REVIEW DATE are
  // strictly more than DRAFT ever proved: they are the two facts that make
  // this policy rather than an engineering artefact, and neither can be
  // satisfied by editing a status line.
  const owner = text.match(/Owner:\s*([^\n.]+?)\s*\./);
  ok(
    "the document names a person who owns it",
    Boolean(owner && owner[1].trim().length > 2),
    owner ? owner[1].trim() : "no owner line"
  );

  const review = text.match(/Next review:\s*(\d{4}-\d{2}-\d{2})/);
  const reviewDate = review ? new Date(review[1]) : null;
  ok(
    "…and a review date that parses",
    Boolean(reviewDate) && !Number.isNaN(reviewDate?.getTime()),
    review ? review[1] : "no review date"
  );

  // ── OVERDUE IS A WARNING, NOT A FAILURE, AND THAT IS DELIBERATE ─────────
  //
  // Failing the build when a policy review falls due would stop deploys over
  // a documentation date. That is exactly the argument that kept browser form
  // checks off until R39 had a selector: a nightly red on a question nobody
  // has answered is how a job stops being read.
  //
  // The reminder reaches a PERSON instead -- send-sync-report.mjs carries a
  // line in the 06:30 message once the date passes. A build log is not a
  // person.
  if (reviewDate && !Number.isNaN(reviewDate.getTime()) && reviewDate.getTime() < Date.now()) {
    console.log(`  NOTE  the operating-rules review fell due on ${review[1]} — the morning report will say so`);
  }
  // ── WHY THIS NO LONGER PINS THE COUNT (2026-09-03) ──────────────────────
  //
  // It asserted `opens === 4` against a hardcoded `\d of 4`. That encodes the
  // NUMBER of open decisions, which is the one thing about this document
  // guaranteed to change: answering a question or migrating one in breaks the
  // check, and the check is then "fixed" by editing the number — which is a
  // test that follows the document instead of holding it to anything.
  //
  // It fired on exactly that: two questions migrated in from the superseded
  // MIRA_OPERATING_RULES.md, one of them answered, and a correct edit went red.
  //
  // What actually matters is that the document still MARKS its open decisions
  // rather than quietly reading as settled, and that the marking is coherent.
  // So: every marker shares one denominator, and the numbers run 1..m with no
  // gaps and no duplicates — which catches the real failure (a decision
  // silently dropped, leaving 1,2,4 of 5) without caring how many there are.
  const marks = [...text.matchAll(/\*\*(OPEN|ANSWERED) \((\d+) of (\d+)\)/g)].map((m) => ({
    kind: m[1],
    n: Number(m[2]),
    of: Number(m[3]),
  }));
  const denominators = new Set(marks.map((m) => m.of));
  const numbers = marks.map((m) => m.n).sort((a, b) => a - b);
  const expected = marks.length ? Array.from({ length: marks[0].of }, (_, i) => i + 1) : [];
  const coherent =
    marks.length > 0 &&
    denominators.size === 1 &&
    numbers.length === expected.length &&
    numbers.every((n, i) => n === expected[i]);
  ok(
    "…with the genuinely open decisions marked, and numbered coherently",
    coherent,
    marks.length
      ? `${marks.filter((m) => m.kind === "OPEN").length} open, ${marks.filter((m) => m.kind === "ANSWERED").length} answered, numbered ${numbers.join(",")} of ${[...denominators].join("/")}`
      : "no decision markers at all"
  );
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
