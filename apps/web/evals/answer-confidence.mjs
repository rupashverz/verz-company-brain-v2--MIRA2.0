/**
 * 16.E.11 — the derived confidence score.
 *
 * OFFLINE, so it runs in CI and gate:push. The derivation is pure; the database
 * only supplies traces.
 *
 * THE ASSERTIONS THAT MATTER ARE THE LOW ONES. A confidence score that is
 * generous is worse than none: it puts a number on an answer nobody checked and
 * makes the unchecked answer look examined. So the cases below concentrate on
 * the states that MUST score low — nothing ran, everything came back empty, a
 * tool errored — rather than on the happy path.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deriveConfidence, isLowConfidence, LOW_CONFIDENCE } from "../lib/brain/answer-confidence.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROUTE = path.join(HERE, "..", "app", "api", "brain", "ask", "route.ts");

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};
const section = (t) => { console.log(`\n${t}`); console.log("─".repeat(78)); };

const T = (ok_, rows) => ({ toolName: "client_360", ok: ok_, resultRows: rows });

console.log("16.E.11 — answer confidence, derived from the trace");

section("1. THE LOW CASES — what must never score well");
{
  const none = deriveConfidence([]);
  ok("no tools ran at all scores 0", none.score === 0, JSON.stringify(none));
  ok("...and says WHY", none.reasons.includes("no_tools_ran"));
  ok("a missing trace is the same, not an error", deriveConfidence(null).score === 0);
  ok("...and is NOT null — 'answered from the prompt' is a knowable state", deriveConfidence(null).score !== null);

  // The tool ran, found nothing, and an answer was produced anyway. This is
  // the dead-end signal reaching the row that describes it.
  const empty = deriveConfidence([T(true, 0), T(true, 0)]);
  ok("every tool returned zero rows scores 0", empty.score === 0, JSON.stringify(empty));
  ok("...named as all_tools_empty", empty.reasons.includes("all_tools_empty"));

  const allErr = deriveConfidence([T(false, null)]);
  ok("every tool errored scores 0", allErr.score === 0);
  ok("...and is distinguished from finding nothing", allErr.reasons.includes("every_tool_errored"), JSON.stringify(allErr.reasons));

  ok("all of those are below the escalation threshold", [none, empty, allErr].every(isLowConfidence));
}

section("2. An error CAPS the score, it does not merely reduce it");
{
  // Five good calls and one failure must not out-score the failure. A fixed
  // penalty would let volume drown it; a cap cannot be outvoted.
  const many = deriveConfidence([T(true, 5), T(true, 5), T(true, 5), T(true, 5), T(true, 5), T(false, null)]);
  ok("five successes and one error stays at or below 0.5", many.score <= 0.5, `score ${many.score}`);
  ok("...and is therefore escalated", isLowConfidence(many) || many.score === LOW_CONFIDENCE, `score ${many.score} vs threshold ${LOW_CONFIDENCE}`);
  ok("...and says an error happened", many.reasons.includes("tool_errored"));
}

section("3. The high case, and the ceiling it does NOT claim");
{
  const good = deriveConfidence([T(true, 3), T(true, 12)]);
  ok("every tool succeeded and returned rows scores 1", good.score === 1, JSON.stringify(good));
  ok("...and is not escalated", !isLowConfidence(good));

  // A PROPORTION, not a count. Two-of-two is a stronger position than two-of-
  // six, and a count cannot tell them apart.
  const partial = deriveConfidence([T(true, 3), T(true, 0), T(true, 0), T(true, 0)]);
  ok("one hit out of four scores below one hit out of one", partial.score < good.score, `${partial.score} < ${good.score}`);
  ok("...and is named as partial rather than clean", partial.reasons.includes("some_tools_empty"), JSON.stringify(partial.reasons));
}

section("4. It fits the column it is written to");
{
  const samples = [
    deriveConfidence([]),
    deriveConfidence([T(true, 1), T(true, 0), T(false, null)]),
    deriveConfidence([T(true, 1), T(true, 1), T(true, 1)]),
    deriveConfidence([T(true, 7), T(true, 0), T(true, 0), T(true, 0), T(true, 0), T(true, 0), T(true, 0)]),
  ];
  ok("every score is within 0..1, matching the CHECK constraint", samples.every((s) => s.score >= 0 && s.score <= 1));
  // numeric(3,2) stores two decimals. Rounding in the code rather than letting
  // the column do it is what stops a value being treated as low confidence in
  // the route and read back as exactly the threshold.
  ok("every score has at most two decimals, matching numeric(3,2)", samples.every((s) => Number.isInteger(Math.round(s.score * 100)) && String(s.score).replace(/^\d+\.?/, "").length <= 2), samples.map((s) => s.score).join(", "));
  ok("every score carries at least one reason", samples.every((s) => s.reasons.length > 0));
}

section("5. THE WIRING — every live write path scores its turn");
{
  const route = fs.readFileSync(ROUTE, "utf8");
  ok("the ask route derives it", route.includes("deriveConfidence("));
  ok("imported from the shared module", route.includes('from "@/lib/brain/answer-confidence"'));

  // BOTH write paths. A leg left unscored would write NULL, which 0174 defines
  // as "never scored" — making a live row indistinguishable from one that
  // predates the column.
  const writes = (route.match(/confidence: /g) ?? []).length;
  ok("BOTH conversation write paths carry it — the main turn and the fan-out leg", writes >= 2, `${writes} write site(s)`);
  const reasons = (route.match(/confidence_reasons: /g) ?? []).length;
  ok("...and both carry the reasons beside the number", reasons === writes, `${writes} scores, ${reasons} reason lists`);

  // Written WITH the row, never patched in afterwards: a follow-up UPDATE
  // fails independently and would leave the row NULL.
  ok("no separate UPDATE patches it in afterwards", !/update\([^)]*\)[\s\S]{0,200}confidence:/i.test(route));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
