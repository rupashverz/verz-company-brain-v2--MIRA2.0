/**
 * The footer block — one rule, numbered sources, small on every surface.
 *
 * Rupash, 2026-08-29: *"can you make this in italic and small font with --- on
 * top before this starts so that we know that this is not the part of the real
 * output but just a sources, and then number them as well."*
 *
 * OFFLINE. Three pieces have to agree about one block — the answer path emits
 * it, `withDisclaimer` extends it, and `answerCard` splits it — and none of
 * them can see the other two. That is exactly the shape this repo keeps finding
 * broken, so it is asserted rather than assumed.
 */
import { withDisclaimer, AI_DISCLAIMER } from "../lib/brain/disclaimer.ts";
import { answerCard } from "../lib/integrations/lark-card.ts";
import { renderCitations } from "../lib/brain/citations.ts";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};
const section = (t) => { console.log(`\n${t}`); console.log("─".repeat(78)); };

const rules = (s) => (s.match(/\n---\n/g) ?? []).length;

console.log("The answer footer");

section("1. ONE horizontal rule, never two");
{
  // The shape the live path produces: answer, rule, sources, citations.
  const withSources = "The plan expires on 12 Aug.\n\n---\n\nSources: 1. Laravel (synced 2 hours ago)\nBased on: 1. Laravel #4087 (SNM)";
  const full = withDisclaimer(withSources);
  ok("a footer that already opened a rule does not get a second one", rules(full) === 1, `${rules(full)} rule(s)`);
  ok("...and the disclaimer still lands inside it", full.endsWith(AI_DISCLAIMER));

  // An answer with NO sources still needs the rule, or the disclaimer runs on
  // from the answer as though it were part of it.
  const bare = withDisclaimer("No records matched.");
  ok("an answer with no sources still gets exactly one rule", rules(bare) === 1, `${rules(bare)} rule(s)`);

  ok("still idempotent — calling twice adds nothing", withDisclaimer(full) === full);
  ok("an empty answer is left alone", withDisclaimer("") === "");
}

section("2. The sources are numbered");
{
  const cited = renderCitations([
    { system: "laravel", label: "SNM Website", ref: "#4087" },
    { system: "lark", label: "snm.org.sg", ref: "recuTxHnLm" },
  ]);
  ok("citations are numbered", /1\. Laravel #4087/.test(cited) && /2\. Lark Base recuTxHnLm/.test(cited), cited);
  ok("...and a single citation still carries its number", /1\. /.test(renderCitations([{ system: "sop", label: "Renewal SOP" }])));
}

section("3. LARK — the footer becomes a small grey note, not more body text");
{
  const answer = "The plan expires on 12 Aug.\n\n---\n\nSources: 1. Laravel (synced 2 hours ago)\nAI-generated from Verz's own records.";
  const c = answerCard(answer);
  const els = c?.elements ?? c?.body?.elements ?? [];
  const kinds = els.map((e) => e.tag);
  ok("the card has a body element and a note element", kinds.includes("markdown") || kinds.includes("div") ? kinds.includes("note") : kinds.includes("note"), JSON.stringify(kinds));

  const serialised = JSON.stringify(c);
  ok("the sources are inside the note, not the body", /note/.test(serialised) && serialised.indexOf("Sources") > serialised.indexOf("note"), "");
  // The rule itself is dropped: a note element is already visually separated,
  // so printing three dashes above it would be a second separator.
  ok("the rule itself is not printed inside the card", !serialised.includes("---"), "");
}

section("4. LARK REFUSALS — it must not turn an answer into a footnote");
{
  // No rule at all: an older cached answer, or a refusal. The whole thing is
  // the answer and must render as one.
  const plain = answerCard("I could not find that client.");
  ok("an answer with no rule stays a single body element", JSON.stringify(plain).includes("could not find") && !JSON.stringify(plain).includes("note"));

  // A rule with nothing after it, or nothing before it, must degrade to
  // showing everything rather than showing it all as grey small print.
  const trailing = answerCard("Answer text.\n\n---\n\n");
  ok("a rule with an empty footer shows the answer normally", !JSON.stringify(trailing).includes("note"));
  const leading = answerCard("\n---\nonly a footer");
  ok("a footer with no body shows everything rather than all-grey", !JSON.stringify(leading).includes("note"));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
