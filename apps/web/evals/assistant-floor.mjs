/**
 * 15.3.2 — a null config row must not hand a second agent MIRA's identity.
 *
 * WHAT THIS IS ACTUALLY GUARDING. `assistants.system_prompt` is nullable and
 * NULL is the documented way to say "use the default". Until this change the
 * default was MIRA's prompt and MIRA's introduction, for every key. So the
 * second agent Verz creates — a sales agent, a web agent — would introduce
 * itself as the maintenance assistant and answer under her instructions, on a
 * row somebody left blank on purpose. Nothing would error.
 *
 * There is exactly ONE agent in the database today, so this cannot be exercised
 * against live rows: the interesting case is a row that does not exist yet.
 * That is precisely why the decision was moved into a pure function — it can be
 * tested now, before the row exists, rather than discovered by the first person
 * to create one. The database-level wiring (which floor, chosen by key) is a
 * single ternary in getAssistantConfig and is asserted in the probe, not here.
 *
 * No database, no network. Runs in the gate.
 */
import { floorPrompt, floorIntroduction } from "../lib/brain/assistant-floor.ts";

let pass = 0;
const fail = [];
const ok = (name, cond, detail = "") => {
  if (cond) {
    pass++;
    console.log(`  pass  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    fail.push(name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

/* A plausible second agent, written the way somebody would actually create it. */
const SALES_NAME = "Aria";
const SALES_DESC = "Answers questions about proposals, quotes and the sales pipeline.";

console.log("\n1. a second agent gets ITS OWN identity, never MIRA's");
const salesPrompt = floorPrompt(SALES_NAME, SALES_DESC);
const salesIntro = floorIntroduction(SALES_NAME, SALES_DESC);

/* THE ASSERTION THIS FILE EXISTS FOR. Case-insensitive and substring, because
   "MIRA", "Mira" and "MIRA 2.0" are all the same leak. */
const mentionsMira = (s) => /mira/i.test(s);
ok("the floor prompt does not mention MIRA", !mentionsMira(salesPrompt));
ok("the floor introduction does not mention MIRA", !mentionsMira(salesIntro));
ok("the floor prompt names the agent it is for", salesPrompt.includes(SALES_NAME));
ok("the floor introduction names the agent it is for", salesIntro.includes(SALES_NAME));
ok("the remit from `description` is carried through", salesPrompt.includes(SALES_DESC));

console.log("\n2. it says it is unconfigured, rather than sounding configured");
/* A fluent default is worse than an obviously-empty one: it is how an agent
   nobody wrote a prompt for goes unnoticed for a month. */
ok(
  "the prompt states outright that no prompt has been written",
  /NO SYSTEM PROMPT HAS BEEN WRITTEN/i.test(salesPrompt)
);
ok(
  "and it forbids guessing, since it has no domain instructions to give",
  /do not guess/i.test(salesPrompt) && /do not invent figures/i.test(salesPrompt)
);

console.log("\n3. degrading honestly when the row is thin");
const noDesc = floorPrompt(SALES_NAME, null);
ok("a null description still produces a usable prompt", noDesc.includes(SALES_NAME) && noDesc.length > 80);
ok("and does not emit an empty remit line", !/Your remit:\s*$/m.test(noDesc));
const noName = floorPrompt("", null);
ok("an empty name falls back to a placeholder, not to MIRA", !mentionsMira(noName) && /this assistant/.test(noName));
const noNameIntro = floorIntroduction("   ", null);
ok("so does the introduction", !mentionsMira(noNameIntro) && /an assistant/.test(noNameIntro));

console.log("\n4. whitespace is not a value");
ok(
  "a whitespace-only description is treated as absent",
  !/Your remit:/.test(floorPrompt(SALES_NAME, "   \n  "))
);

if (fail.length) {
  console.error(`\nFAIL  ${fail.length} of ${pass + fail.length}: ${fail.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`\nok    ${pass} assertions — a second agent cannot inherit MIRA's identity from a blank row.`);
  process.exitCode = 0;
}
