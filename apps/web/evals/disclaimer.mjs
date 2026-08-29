/**
 * Note 12 — the AI-generated notice is appended by CODE, on every model answer,
 * exactly once.
 *
 * OFFLINE ON PURPOSE. No credentials, no network, so this runs in CI and in
 * `gate:push` rather than skipping there like the live suites. The property it
 * guards is pure logic, and a check that only runs where `.env.local` exists is
 * a check that does not run on the machine that ships the code.
 *
 * It asserts the WIRING as well as the helper, because the helper being correct
 * says nothing about whether anything calls it — and this repo's most repeated
 * failure is a control that exists and is never read.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withDisclaimer, AI_DISCLAIMER } from "../lib/brain/disclaimer.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROUTE = path.join(HERE, "..", "app", "api", "brain", "ask", "route.ts");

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

console.log("Note 12 — the AI-generated notice");

section("1. The helper's contract");
{
  const answer = "SNM's domain expires on 30 September 2026.";
  const once = withDisclaimer(answer);
  ok("the notice is appended", once.includes(AI_DISCLAIMER));
  ok("the original answer survives unchanged", once.startsWith(answer), JSON.stringify(once.slice(0, 45)));

  const twice = withDisclaimer(once);
  ok("IDEMPOTENT — a second call adds nothing", twice === once);
  const occurrences = (twice.match(new RegExp(AI_DISCLAIMER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length;
  ok("...and exactly one notice is present", occurrences === 1, `${occurrences} occurrence(s)`);

  // A refusal, an error string or a blank has no model-generated claim to
  // qualify. Stamping "AI-generated" on a hardcoded refusal would be false.
  ok("an empty answer is left alone", withDisclaimer("") === "" && withDisclaimer(null) === "" && withDisclaimer(undefined) === "");
  ok("whitespace-only is treated as empty", withDisclaimer("   \n  ") === "");
}

section("2. It says something a person can act on");
{
  // Not a style check. A notice nobody reads protects nobody, and answers here
  // are median ~300 characters — a three-line disclaimer would frequently be
  // longer than the answer it qualifies.
  ok("short enough not to dwarf a short answer", AI_DISCLAIMER.length < 160, `${AI_DISCLAIMER.length} chars`);
  ok("says it is AI-generated", /AI[- ]generated/i.test(AI_DISCLAIMER));
  ok("says it can be wrong", /wrong|incorrect|mistake/i.test(AI_DISCLAIMER));
  ok("tells the reader what to do about it", /check|verify|confirm/i.test(AI_DISCLAIMER));

  // "Very very small italic" is not available on every surface: the Lark text
  // fallback renders no markdown at all and the web chat's renderer supports
  // bold only. Styling markers in the text itself would arrive as literal
  // punctuation, which looks like a bug.
  ok("carries no markdown styling of its own", !/[*_`]/.test(AI_DISCLAIMER), JSON.stringify(AI_DISCLAIMER));
}

section("3. THE WIRING — a helper nothing calls is worth nothing");
{
  const route = fs.readFileSync(ROUTE, "utf8");
  const calls = (route.match(/withDisclaimer\(/g) ?? []).length;

  // Two payloads: the single-agent return and the fan-out assembly 350 lines
  // away. The fan-out one is the easy one to forget, which is exactly why the
  // count is asserted rather than the presence.
  ok("the ask route calls it on BOTH payload paths", calls === 2, `${calls} call site(s) — single-agent and fan-out`);

  ok("it is imported from the shared module, not redefined locally", /import \{[^}]*withDisclaimer[^}]*\} from "@\/lib\/brain\/disclaimer"/.test(route));

  // Appended AFTER the conversation insert and the cache write, so the log and
  // the cache keep the raw model answer and a cache HIT still gets the notice.
  const disclaimerAt = route.indexOf("withDisclaimer(answer)");
  const cacheWriteAt = route.lastIndexOf("storeAnswer");
  ok(
    "appended after the cache write, so the cache holds the RAW answer",
    cacheWriteAt === -1 || disclaimerAt > cacheWriteAt,
    cacheWriteAt === -1 ? "no storeAnswer call found to compare against" : `disclaimer@${disclaimerAt} > cache@${cacheWriteAt}`
  );

  // WIDENED 2026-08-29. This asserted the literal
  // `lane === "static_answer" ? answer : withDisclaimer(answer)`, which was
  // exactly right until a SECOND model-free lane appeared. The fast path also
  // composes its answer in code — it even says so in its own text — and was
  // still being labelled AI-generated, contradicting itself in one message.
  //
  // Now asserts the PROPERTY (a named set gates the disclaimer) rather than
  // one spelling of it, so adding a third deterministic lane does not require
  // editing this line, while REMOVING the gate still fails.
  ok(
    "model-free lanes are exempted, as a named set",
    route.includes("MODEL_FREE_LANES.has(lane) ? answer : withDisclaimer(answer)")
  );
  ok(
    "...and the static introduction is still one of them",
    route.includes('MODEL_FREE_LANES = new Set(["static_answer"')
  );
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
