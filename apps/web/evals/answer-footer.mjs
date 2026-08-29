/**
 * The footer block — one rule, one source per line, small on every surface.
 *
 * Rupash, 2026-08-29: *"can you make this in italic and small font with --- on
 * top before this starts so that we know that this is not the part of the real
 * output but just a sources, and then number them as well."*
 *
 * OFFLINE. Four pieces have to agree about one block — the answer path emits
 * it, `withDisclaimer` extends it, `answerCard` splits it, and the web renderer
 * styles it — and none of them can see the other three. That is exactly the
 * shape this repo keeps finding broken, so it is asserted rather than assumed.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withDisclaimer, AI_DISCLAIMER } from "../lib/brain/disclaimer.ts";
import { answerCard } from "../lib/integrations/lark-card.ts";
import { renderCitations } from "../lib/brain/citations.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));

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
  const withSources = "The plan expires on 12 Aug.\n\n---\n\nSources:\n1. Laravel (synced 2 hours ago)";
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

section("2. One record per line, numbered");
{
  const cited = renderCitations([
    { system: "laravel", label: "SNM Website", ref: "#4087" },
    { system: "lark", label: "snm.org.sg", ref: "recuTxHnLm" },
  ]);
  const lines = cited.split("\n");
  ok("a label line, then one record per line", lines[0] === "Based on:" && lines.length === 3, JSON.stringify(cited));
  ok("...each numbered", /^1\. Laravel #4087/.test(lines[1]) && /^2\. Lark Base recuTxHnLm/.test(lines[2]));
}

section("3. LARK — the footer becomes a small grey note, not more body text");
{
  const answer = "The plan expires on 12 Aug.\n\n---\n\nSources:\n1. Laravel (synced 2 hours ago)\nAI-generated from Verz's own records.";
  const c = answerCard(answer);
  const serialised = JSON.stringify(c);
  ok("the card carries a note element", serialised.includes('"note"'), serialised.slice(0, 90));
  ok("the sources are inside the note, not the body", serialised.indexOf("Sources") > serialised.indexOf('"note"'));
  // A note element is already visually separated, so printing three dashes
  // above it would be a second separator.
  ok("the rule itself is not printed inside the card", !serialised.includes("---"));
}

section("4. LARK REFUSALS — it must not turn an answer into a footnote");
{
  const plain = answerCard("I could not find that client.");
  ok("an answer with no rule stays a single body element", JSON.stringify(plain).includes("could not find") && !JSON.stringify(plain).includes('"note"'));

  // A rule with nothing after it, or nothing before it, must degrade to
  // showing everything rather than showing it all as grey small print.
  const trailing = answerCard("Answer text.\n\n---\n\n");
  ok("a rule with an empty footer shows the answer normally", !JSON.stringify(trailing).includes('"note"'));
  const leading = answerCard("\n---\nonly a footer");
  ok("a footer with no body shows everything rather than all-grey", !JSON.stringify(leading).includes('"note"'));
}

section("5. A DETERMINISTIC ANSWER IS NOT LABELLED AI-GENERATED");
{
  // Rupash, 2026-08-29: the fast path ends its own answer with "no AI model was
  // involved in composing this reply", and the line immediately below read
  // "AI-generated from Verz's own records". One message asserting both.
  //
  // Asserted against the ROUTE rather than against the disclaimer, because the
  // disclaimer is right to be unconditional — only the caller knows which lane
  // produced the answer.
  const route = fs.readFileSync(path.join(HERE, "..", "app", "api", "brain", "ask", "route.ts"), "utf8");
  ok("the model-free lanes are a named set, not a chain of comparisons", route.includes("MODEL_FREE_LANES"));
  ok("...and fast_path is one of them", /MODEL_FREE_LANES = new Set\(\["static_answer", "fast_path"\]\)/.test(route));
  ok("...and the set gates the disclaimer", route.includes("MODEL_FREE_LANES.has(lane) ? answer : withDisclaimer(answer)"));
}

section("6. WEB — the renderer styles the footer rather than the text carrying markers");
{
  // disclaimer.ts's header is explicit that the text must carry no styling
  // markers: this renderer supports **bold** and nothing else, and Lark's
  // `post` fallback renders no markdown at all, so `*italic*` would reach real
  // colleagues as literal asterisks.
  const md = fs.readFileSync(path.join(HERE, "..", "components", "markdown.tsx"), "utf8");
  ok("the web renderer handles a horizontal rule at all", /\^\\s\*---\+\\s\*\$|---\+/.test(md) || md.includes("---+"), "it rendered three literal dashes before this");
  ok("...and styles everything after it as small italic", md.includes("fontStyle: \"italic\"") && md.includes("fontSize: 11"));

  const prov = fs.readFileSync(path.join(HERE, "..", "lib", "brain", "answer-provenance.ts"), "utf8");
  ok("the provenance text itself carries NO italic markers", !/\*[A-Za-z]/.test(prov.split("export function")[1] ?? ""));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
