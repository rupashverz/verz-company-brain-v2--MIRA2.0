/**
 * 16.E.11.12 — the line MIRA adds when an answer rested on nothing.
 *
 * OFFLINE, so it runs in CI and gate:push.
 *
 * THIS ONE CHANGES WHAT COLLEAGUES SEE IN A REAL LARK GROUP, which is why it
 * was held until Rupash decided it, and why the assertions here lean on what it
 * must NOT do: never name the supervisor, never name nobody, never fire on a
 * confident answer, never fire on machine traffic.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildUncertaintyLine } from "../lib/brain/uncertainty-line.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROUTE = path.join(HERE, "..", "app", "api", "brain", "ask", "route.ts");

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};
const section = (t) => { console.log(`\n${t}`); console.log("─".repeat(78)); };

// Mirrors the live `escalation_routes`, in the order getEscalationRoutes
// returns them (topic, then priority).
const ROUTES = [
  { topic: "default", name: "Elly Noor", larkOpenId: null, note: "supervisor" },
  { topic: "maintenance", name: "Maria", larkOpenId: null, note: "maintenance and support tickets" },
  { topic: "maintenance", name: "Poonam", larkOpenId: null, note: "maintenance and support tickets" },
  { topic: "maintenance", name: "Akashdeep", larkOpenId: null, note: "maintenance and support tickets" },
  { topic: "renewal_maintenance", name: "Jen", larkOpenId: null, note: "maintenance plan renewals" },
  { topic: "renewal_service", name: "Janice", larkOpenId: null, note: "domain, hosting, SSL and email renewals" },
  { topic: "risk", name: "Elly Noor", larkOpenId: null, note: "supervisor" },
];

const line = (agent, reasons, question) => buildUncertaintyLine(agent, reasons, ROUTES, question);

console.log("16.E.11.12 — the uncertainty line");

section("1. THE RULE THAT SHAPED THIS — never the supervisor");
{
  // CLAUDE.md, on escalation_routes: "Elly is the route for RISK, not for
  // uncertainty ... Conflating them would send her everything, which is the
  // same as sending her nothing." A low-confidence answer IS uncertainty.
  const cases = [
    line("mira", ["all_tools_empty"], "what is the domain expiry for kumon.com.sg"),
    line(null, ["all_tools_empty"], "is Monwai smart"),
    line("troubleshooting", ["tool_errored"], "the site is down"),
    line(null, ["no_tools_ran"], ""),
    line("records", ["all_tools_empty"], "who is the contact at CareCorner"),
  ];
  ok("no case names the supervisor", cases.every((c) => c === null || !c.includes("Elly")), cases.filter((c) => c?.includes("Elly")).join(" | ") || "none");
  ok("...and every case that speaks names SOMEBODY", cases.filter(Boolean).every((c) => /check with \w/.test(c)));
}

section("2. It routes to the person who owns the subject");
{
  // The question is consulted because assistant_key is the GENERALIST on
  // almost every real turn — measured on all six live low-confidence rows.
  ok("a domain question goes to Janice", line("mira", ["all_tools_empty"], "what is the domain expiry for kumon.com.sg")?.includes("Janice"));
  ok("a hosting question goes to Janice", line(null, ["all_tools_empty"], "tell which hosting expiring today")?.includes("Janice"));
  ok("an SSL question goes to Janice too — one topic, three agents", line(null, ["all_tools_empty"], "is the ssl certificate valid")?.includes("Janice"));
  ok("a maintenance-plan renewal goes to Jen", line(null, ["all_tools_empty"], "how many WordPress Maintenance expiring today")?.includes("Jen"));
  ok("anything else goes to the support team", line(null, ["all_tools_empty"], "who is the contact at CareCorner")?.includes("Maria"));

  // ONE name, not the rota. Three people hold `maintenance`; a line naming all
  // three is a line nobody owns.
  const support = line(null, ["all_tools_empty"], "who is the contact at CareCorner");
  ok("names ONE person, not the whole rota", !support.includes("Poonam") && !support.includes("Akashdeep"), support);
}

section("3. THE REFUSALS");
{
  // Called DIRECTLY, not through the helper: the helper injects ROUTES, so the
  // first version of this case could never have exercised the empty path and
  // failed for that reason rather than finding a defect.
  ok("no routes loaded → no line, rather than a line naming nobody", buildUncertaintyLine("mira", ["all_tools_empty"], [], "anything") === null);

  // A question spanning two DIFFERENT topics is a genuine span; picking either
  // sends it to someone who owns half. Falls back to the support team.
  const span = line(null, ["all_tools_empty"], "renew the maintenance plan and the domain");
  ok("a question spanning two topics falls back rather than guessing", span?.includes("Maria"), span ?? "(null)");
}

section("4. It says WHAT went wrong, not just that something did");
{
  ok("empty results are named as such", line(null, ["all_tools_empty"], "x")?.includes("could not find any records"));
  ok("an error reads differently from an empty result", line(null, ["tool_errored"], "x")?.includes("part of the lookup failed"));
  ok("every lookup failing reads differently again", line(null, ["every_tool_errored"], "x")?.includes("every lookup I tried failed"));
  ok("answering with no lookup at all is named honestly", line(null, ["no_tools_ran"], "x")?.includes("without checking"));
  ok("it always tells the reader the answer is unconfirmed", line(null, ["all_tools_empty"], "x")?.includes("unconfirmed"));
}

section("5. THE WIRING — when it fires, and when it must not");
{
  const route = fs.readFileSync(ROUTE, "utf8");
  ok("the ask route builds it", route.includes("buildUncertaintyLine("));
  ok("the question is passed, not only the agent", route.includes("escalationRoutes, body.question"));

  // Only below the threshold, and never for machine callers.
  ok("gated on the confidence threshold", /answerConfidence\.score < LOW_CONFIDENCE/.test(route));
  ok("NOT on the api channel — a machine has nobody to ask", /body\.channel !== "api" && answerConfidence\.score < LOW_CONFIDENCE/.test(route));

  // BEFORE the cache write, like provenance: it is a fact about THIS answer's
  // evidence, so a cache hit re-serving it re-serves something still true.
  const uncAt = route.indexOf("buildUncertaintyLine(");
  const cacheAt = route.indexOf("storeAnswer(supabase");
  ok("appended BEFORE the cache write, so it is cached with the answer", uncAt !== -1 && cacheAt !== -1 && uncAt < cacheAt, `line@${uncAt} < cache@${cacheAt}`);

  // ONE derivation feeding both the text and the stored row.
  ok("the score behind the line is the same one stored on the row", (route.match(/const answerConfidence = deriveConfidence\(trace\)/g) ?? []).length === 1);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
