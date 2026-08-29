/**
 * 16.G.1 — the agent capability matrix breaks a tie, or declines.
 *
 * OFFLINE, so it runs in CI and gate:push. The resolver is pure; the database
 * only supplies rows.
 *
 * THE ASSERTIONS THAT MATTER ARE THE REFUSALS. This table's whole risk is that
 * it quietly starts deciding things it should not — overriding an unambiguous
 * match, introducing an agent the question never pointed at, or resolving a
 * genuine two-subject question by list order. Each of those is asserted to be
 * impossible rather than assumed not to happen.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveByPrecedence, decideAgentFromRules } from "../lib/brain/agent-router.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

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

// Mirrors 0172's seed.
const CAPS = [
  { assistant_key: "ssl", precedence: 90 },
  { assistant_key: "domains", precedence: 90 },
  { assistant_key: "hosting", precedence: 90 },
  { assistant_key: "tickets", precedence: 90 },
  { assistant_key: "renewals", precedence: 90 },
  { assistant_key: "records", precedence: 80 },
];

console.log("16.G.1 — the agent capability matrix");

section("1. It resolves the one relationship that is unambiguous");
{
  // A narrow agent beats the broad one. This is the case the matrix exists for
  // and the case that today reaches the generalist instead.
  ok("a specialist beats the broad records agent", resolveByPrecedence(["records", "ssl"], CAPS) === "ssl", String(resolveByPrecedence(["records", "ssl"], CAPS)));
  ok("...whichever specialist it is", resolveByPrecedence(["records", "renewals"], CAPS) === "renewals");
  ok("...and regardless of the order they matched in", resolveByPrecedence(["ssl", "records"], CAPS) === "ssl");
}

section("2. THE REFUSALS — what it must never decide");
{
  // Two peers is a genuine span. Picking one answers half the question out of
  // the other half's tool set, which is exactly what the router's existing
  // fall-through exists to prevent.
  ok("two specialists at equal precedence resolve to NOTHING", resolveByPrecedence(["ssl", "domains"], CAPS) === null, String(resolveByPrecedence(["ssl", "domains"], CAPS)));
  ok("three specialists likewise", resolveByPrecedence(["ssl", "domains", "hosting"], CAPS) === null);

  // It can only choose among agents the question already pointed at.
  ok("an agent that did NOT match can never be introduced", resolveByPrecedence(["records"], CAPS) === null, "one matched agent is not a tie to break");
  const invented = resolveByPrecedence(["records", "hosting"], CAPS);
  ok("...and the winner is always one of the matched agents", invented === null || ["records", "hosting"].includes(invented), String(invented));

  ok("no capability rows means no opinion", resolveByPrecedence(["records", "ssl"], []) === null);
  ok("an agent with no row does not compete at zero — it does not compete", resolveByPrecedence(["records", "troubleshooting"], CAPS) === null, "troubleshooting has no seeded row, so there is no pair to compare");
}

section("3. It cannot revisit an unambiguous match");
{
  // decideAgentFromRules returns early on a single hit. Asserted through the
  // real function with a roster, because the guarantee is about that call path
  // and not about the resolver in isolation.
  const roster = [
    { key: "ssl", departmentKey: "maintenance" },
    { key: "records", departmentKey: "maintenance" },
    { key: "domains", departmentKey: "maintenance" },
  ];
  const single = decideAgentFromRules("maintenance", "is the ssl certificate valid", roster, CAPS);
  const singleWithout = decideAgentFromRules("maintenance", "is the ssl certificate valid", roster);
  ok(
    "a question the rules answer unambiguously gives the SAME agent with or without the matrix",
    single === singleWithout,
    `with=${single} without=${singleWithout}`
  );
}

section("4. Omitting the matrix leaves behaviour byte-identical");
{
  const roster = [
    { key: "ssl", departmentKey: "maintenance" },
    { key: "records", departmentKey: "maintenance" },
    { key: "hosting", departmentKey: "maintenance" },
    { key: "domains", departmentKey: "maintenance" },
    { key: "renewals", departmentKey: "maintenance" },
    { key: "tickets", departmentKey: "maintenance" },
  ];
  const questions = [
    "when does the ssl certificate expire",
    "what is the hosting plan",
    "show me the client record",
    "what tickets were raised last month",
    "renew the maintenance contract",
    "the domain and the certificate both expire soon",
    // A REAL question from production, not an invented one. Without it this
    // section passed with "0 questions differ" — proving the matrix does no
    // HARM while proving nothing about whether it ever fires, which is the
    // CP8 shape this repo names: an empty result corroborating nothing.
    // Measured across all 198 real human questions: 84 match more than one
    // agent and the matrix resolves 5 of them, all records+tickets.
    "what services SNM has with us along with their expiry dates and any recent support tickets",
    "",
  ];
  let differing = 0;
  let improved = 0;
  for (const q of questions) {
    const without = decideAgentFromRules("maintenance", q, roster);
    const with_ = decideAgentFromRules("maintenance", q, roster, CAPS);
    if (without !== with_) {
      differing++;
      // The ONLY permitted difference: the matrix resolved something that was
      // previously null. It must never change one agent into another.
      if (without === null && with_ !== null) improved++;
    }
  }
  ok(
    "the matrix ACTUALLY FIRES on a real question — not merely harmless",
    improved > 0,
    `${improved} previous fall-through(s) resolved`
  );
  ok(
    "every difference the matrix makes is null → an agent, never agent → different agent",
    differing === improved,
    `${differing} question(s) differ, ${improved} of them by resolving a previous fall-through`
  );
}

section("5. THE WIRING — it is actually reachable from a real request");
{
  // A matrix nothing loads is the "control that looks configured and is not"
  // failure this repo names three times over (client.money, model_providers
  // .status, channels.config). Sections 1-4 all pass against a resolver no
  // request can reach, so the wiring is asserted rather than assumed.
  const route = fs.readFileSync(path.join(HERE, "..", "app", "api", "brain", "ask", "route.ts"), "utf8");
  const router = fs.readFileSync(path.join(HERE, "..", "lib", "brain", "agent-router.ts"), "utf8");
  ok("the live ask route loads the capability rows", route.includes("capabilities: await loadAgentCapabilities(supabase)"));
  ok("...and imports the loader", route.slice(0, 2000).includes("loadAgentCapabilities"));
  ok("the router passes them into the RULES step, not as a step of its own", router.includes("input.roster, input.capabilities"));

  // The tie-break must sit BEFORE the classifier or it can never fire: the
  // classifier already returns an agent for these questions, so a matrix
  // consulted afterwards would be dead code that still reads as wired.
  const rulesAt = router.indexOf("const ruled = decideAgentFromRules(");
  const classifyAt = router.indexOf("decideAgentFromClassifier(input.question");
  ok("and the rules step runs BEFORE the classifier it displaces", rulesAt !== -1 && classifyAt !== -1 && rulesAt < classifyAt, `rules@${rulesAt} < classifier@${classifyAt}`);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
