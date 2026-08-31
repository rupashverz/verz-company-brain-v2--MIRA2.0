/**
 * 16.F.39 — THE LEARNING LOOP, AND THE GATE THAT KEEPS IT HONEST.
 *
 *   node evals/learning-loop.mjs
 *
 * Rupash, 2026-08-31, after pressing 👎 in Lark: *"how the system will self
 * learn and improve when we give the feedbacks like hitting 👎 or 👍?"* — and
 * then: *"Yes build learning loop so that it can self learn and improve."*
 *
 * ── WHAT WAS ACTUALLY MISSING, WHICH WAS NOT THE MACHINERY ─────────────────
 *
 * `teaching_corrections`, five destination handlers, the PII scan on the way
 * in and `persistent_memory` on the way out all shipped in 16.E.9/16.E.18.
 * The table held **zero rows**. Everything was built and nothing called it
 * from the one place corrections actually get typed — the same shape as
 * session memory before 16.F.29, and as `client.money` before 0046.
 *
 * So a rating was a dead end: it wrote four columns onto `ai_conversations`
 * and stopped. Nothing retrained, no prompt changed, and the reply MIRA's own
 * downvote acknowledgement asks for (*"reply with what you expected
 * instead"*) went nowhere.
 *
 * ── THE ASSERTION THAT MATTERS IS §2, AND IT IS A NEGATIVE ONE ─────────────
 *
 * `persistent_memory` is INJECTED INTO FUTURE ANSWERS — proven live by
 * `eval:memory-wiring-live`. So a wrong entry does not sit inertly in a
 * table; it argues with the records in every later answer, in MIRA's voice,
 * for as long as it exists. **An automatic write from chat text into that
 * corpus is how one annoyed message becomes a permanent false fact.**
 *
 * That is why capture and application are two different functions, and why
 * the test that matters proves the first one does NOT do the second.
 *
 * Live half needs Supabase and self-skips without it; it writes one row and
 * deletes it.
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
const section = (t) => {
  console.log(`\n${t}`);
  console.log("─".repeat(78));
};

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.resolve(here, "..", p), "utf8");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

try {
  for (const line of fs.readFileSync(path.resolve(here, "..", ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* CI has no .env.local; the live half self-skips below */
}

console.log("LEARNING LOOP — 16.F.39");
console.log("═".repeat(78));

// ── §1 — the loop is connected at all ──────────────────────────────────────
section("§1  The correction channel finally has a caller");

const hook = strip(read("app/api/integrations/lark/webhook/route.ts"));
const teaching = read("lib/brain/teaching.ts");

ok(
  "the Lark door proposes a correction",
  /proposeCorrection\(/.test(hook),
  "teaching_corrections had zero rows: built, and never called from chat"
);
// THE TRIGGER IS A REAL DOWNVOTE, not a guess about tone. The person pressed
// 👎 on an answer and this is what they said next about it.
ok(
  "…only after a real downvote on that conversation",
  /rating !== -1/.test(hook),
  "a specific signal, not sentiment analysis of the message"
);
ok(
  "…bounded by the same window a rating is collected in",
  /feedbackWindowStart\(\)/.test(hook),
  "a downvote from yesterday must not claim an unrelated message"
);
// ANSWERED FIRST, CAPTURED SECOND. The obvious design — treat the message
// after a downvote as feedback rather than a question — would have swallowed
// the exact message that prompted this work.
// SCOPED BY INDEX, not by a character distance. A first version allowed 400
// characters between `waitUntil(` and the call and failed because the
// explanation between them is longer than that — an assertion whose truth
// depends on how much prose sits inside a block is measuring the prose.
const proposeAt = hook.indexOf("proposeCorrection(");
const waitAt = hook.lastIndexOf("waitUntil(", proposeAt);
ok(
  "the capture runs beside the answer, never instead of it",
  proposeAt > 0 && waitAt > 0 && !hook.slice(waitAt, proposeAt).includes("askRes"),
  "'it is not showing the Terumo 13 websites' is a correction AND a question"
);

// ── §2 — THE GATE. A proposal is not a learned fact. ───────────────────────
section("§2  Proposed, never applied — the assertion that matters");

const proposeBody = teaching.slice(
  teaching.indexOf("export async function proposeCorrection"),
  teaching.indexOf("export async function captureCorrection")
);
const proposeCode = strip(proposeBody);

ok(
  "proposeCorrection exists and is separate from captureCorrection",
  proposeBody.length > 0,
  "capture applies; propose must not"
);
// It must not call ANY destination handler. `writeMemory` is the one that
// reaches the corpus MIRA answers from.
ok(
  "…and runs NO destination handler",
  !/writeMemory\(|writeDepartmentKnowledge\(|writeTestCase\(|queueNewSkill\(|queueCompanyPolicy\(/.test(proposeCode),
  "a wrong fact here argues with the records in every later answer"
);
// SCOPED TO THE INSERT, because the function legitimately READS the status
// back to return it. The first version grepped the whole body and failed on
// `status: inserted.status` in the return value — reading a column and
// setting it are opposite things, and a check that cannot tell them apart
// forbids reporting what happened.
const insertObject = proposeCode.slice(
  proposeCode.indexOf(".insert({"),
  proposeCode.indexOf("})", proposeCode.indexOf(".insert({"))
);
ok(
  "…and never sets a status or processed_at, so the row stays queued",
  insertObject.length > 0 && !/status:/.test(insertObject) && !/processed_at/.test(insertObject),
  "0141 already defines queued as captured-but-not-acted-on"
);
// It sits beside a real answer, so it must fail quietly.
ok(
  "…and returns null rather than throwing, so a reply is never lost",
  /return null;/.test(proposeCode) && !/throw new Error/.test(proposeCode),
  "the same contract resolveSessionMemory keeps"
);

// ── §3 — the human half ────────────────────────────────────────────────────
section("§3  Applying a proposal is a person's act, and reuses one implementation");

const adminRoute = strip(read("app/api/admin/teaching/route.ts"));
ok(
  "the console can apply a queued proposal",
  /applyCorrectionId/.test(adminRoute),
  ""
);
ok(
  "…only while it is still queued, so it cannot be applied twice",
  /status !== "queued"/.test(adminRoute),
  "re-applying would write the fact twice"
);
// ONE IMPLEMENTATION OF WHAT A DESTINATION DOES. Re-deriving the write here
// would be a second opinion about what "learn this" means.
ok(
  "…by running the same captureCorrection the console form uses",
  /applyCorrectionId[\s\S]{0,2200}captureCorrection\(/.test(adminRoute),
  "two implementations of one decision drift and then disagree"
);
ok(
  "the proposal is superseded rather than deleted",
  /superseded_by/.test(adminRoute),
  "deleting it would erase the evidence that a human decided"
);

// ── §4 — LIVE: capturing really does not learn ─────────────────────────────
section("§4  LIVE — a proposal lands queued and nothing is learned");

const U = process.env.NEXT_PUBLIC_SUPABASE_URL;
const K = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!U || !K || process.env.GATE_OFFLINE === "1") {
  console.log("  SKIPPED — GATE_OFFLINE or no Supabase credentials.");
} else if (!/jevlmkmfchxuwpuehmgy/.test(U)) {
  console.log(`  REFUSING — this writes a row, and the target is not v2.`);
  process.exitCode = 2;
} else {
  const rest = (p, init = {}) =>
    fetch(`${U}/rest/v1/${p}`, {
      ...init,
      headers: {
        apikey: K,
        authorization: `Bearer ${K}`,
        "content-type": "application/json",
        ...(init.headers ?? {}),
      },
    });
  const count = async (q) => {
    const r = await rest(q, { headers: { prefer: "count=exact", range: "0-0" } });
    return Number((r.headers.get("content-range") ?? "/0").split("/")[1]);
  };

  const MARKER = "evaltest-16F39 — synthetic correction, not a real fact";
  // Clean any leftovers from an interrupted run before measuring.
  await rest(`teaching_corrections?correction_text=eq.${encodeURIComponent(MARKER)}`, { method: "DELETE" });

  const memoryBefore = await count("persistent_memory?select=id");

  const { proposeCorrection } = await import("../lib/brain/teaching.ts");
  const { createClient } = await import("@supabase/supabase-js");
  const sb = createClient(U, K, { auth: { persistSession: false } });

  const made = await proposeCorrection(sb, {
    destination: "memory",
    correctionText: MARKER,
    correctedByHint: "evaltest",
    channelKey: "mira-lark",
  });

  ok("the proposal was captured", made !== null && typeof made?.id === "string", made?.id ?? "null");
  ok(
    "…at status 'queued', not written",
    made?.status === "queued",
    `status=${made?.status}`
  );

  const memoryAfter = await count("persistent_memory?select=id");
  // THE WHOLE POINT. If this ever fails, chat text is reaching the corpus
  // MIRA answers from with nobody having approved it.
  ok(
    "and NOTHING was learned — persistent_memory is untouched",
    memoryAfter === memoryBefore,
    `${memoryBefore} rows before, ${memoryAfter} after`
  );

  const rows = await rest(
    `teaching_corrections?select=status,processed_at&correction_text=eq.${encodeURIComponent(MARKER)}`
  ).then((r) => r.json());
  ok(
    "the row carries no processed_at, which is what queued means",
    Array.isArray(rows) && rows.length === 1 && !rows[0].processed_at,
    JSON.stringify(rows?.[0] ?? null)
  );

  await rest(`teaching_corrections?correction_text=eq.${encodeURIComponent(MARKER)}`, { method: "DELETE" });
  const left = await count(`teaching_corrections?select=id&correction_text=eq.${encodeURIComponent(MARKER)}`);
  ok("the synthetic row is removed again", left === 0, `${left} left behind`);
}

console.log("");
console.log("═".repeat(78));
console.log(`  ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
