/**
 * Report what `docs/ARCHITECTURE_DECISION.md` says that `content/architecture.html`
 * does not.
 *
 * WHY THIS EXISTS. `roadmap.html` is GENERATED from `docs/ROADMAP.md`, so the
 * two cannot drift and no check is needed. The architecture page is
 * hand-authored, because it is a designed document — a drawn system map, a
 * technology table, a set of comparisons — and rendering it from markdown
 * would lose the part that makes it worth having. The cost of that choice is
 * that it CAN drift, and a designed page reads as authoritative whether or not
 * it still is. This is what makes the drift visible.
 *
 * WHY IT IS A REPORT AND NOT A GATE. The blueprint is deliberately a summary
 * and will always be shorter than the ADR. A hard check would either fail
 * forever or be loosened until it never fired, and this repo already knows
 * what a check nobody can satisfy turns into. Same reasoning as the prompt
 * eval gate in §6.15: soft on purpose, stated on purpose.
 *
 *   npm run architecture:check
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ADR = path.resolve(here, "../../../docs/ARCHITECTURE_DECISION.md");
const PAGE = path.resolve(here, "../content/architecture.html");

const adr = fs.readFileSync(ADR, "utf8");
const page = fs.readFileSync(PAGE, "utf8");

// Compare on TEXT, not markup: the page writes "&mdash;" where the ADR writes
// "—", and every heading carries HTML around it. Without this, everything
// looks missing and the report is noise.
const plain = (s) =>
  s.replace(/<[^>]+>/g, " ")
    .replace(/&mdash;|&ndash;/g, "-")
    .replace(/&middot;/g, "·")
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&sect;/g, "§")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();

const pageText = plain(page);

// Every ## section of the ADR, and a distinctive phrase from each — the
// section's own heading words are the cheapest signal that survives rewording
// inside the section.
const sections = [...adr.matchAll(/^## (\d+(?:\.\d+)?)\. (.+)$/gm)].map((m) => ({
  n: m[1],
  title: m[2].replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, "").replace(/\s+—.*$/, ""),
}));

// Numbers are the part of a document that goes stale silently and the part a
// reader will act on, so they are checked individually.
const FACTS = [
  ["31.2s", "average total latency - re-measured 2026-08-23 over all 605"],
  ["12,857", "input tokens per call"],
  ["354 of 361", "conversations using 1-2 tool rounds - re-measured 2026-08-23"],
  ["605", "questions asked - re-measured 2026-08-23"],
  ["2 sites", "verification watchlist - curated, his 2026-08-18 call"],
  ["17,950", "16.E.6 ticket corpus - HUMAN-raised only, re-measured 2026-08-21"],
  ["12,230", "machine tickets excluded from that corpus"],
  ["2,500", "questions/day design point"],
  ["61", "revised build estimate low"],
  ["74", "revised build estimate high"],
];

/* The coverage half is a JUDGEMENT — the blueprint is a summary and is allowed
   to be shorter, which is why ci.yml has always left this script out. The
   claims half below is not a judgement, so it runs in CI under --claims-only. */
const CLAIMS_ONLY = process.argv.includes("--claims-only");

if (!CLAIMS_ONLY) {
  console.log("ADR sections vs the blueprint page\n");
  let missing = 0;
  for (const s of sections) {
    const words = s.title.toLowerCase().split(/\s+/).filter((w) => w.length > 4);
    const hit = words.length === 0 || words.some((w) => pageText.includes(w));
    if (!hit) missing++;
    console.log(`  ${hit ? "covered" : "ABSENT "}  §${s.n} ${s.title}`);
  }

  console.log("\nFacts the page states, checked individually\n");
  let stale = 0;
  for (const [needle, what] of FACTS) {
    const inAdr = plain(adr).includes(needle.toLowerCase());
    const inPage = pageText.includes(needle.toLowerCase());
    /* A fact in NEITHER document is not agreement — it is a row that stopped
       checking anything, and it will sit here reading as green forever. That is
       how `4 of 3,583` survived its own retraction in this list. */
    const flag = !inAdr && !inPage ? "GONE FROM BOTH"
      : inAdr && !inPage ? "ONLY IN ADR   "
      : !inAdr && inPage ? "ONLY ON PAGE  "
      : "agree         ";
    if (flag.trim() !== "agree") stale++;
    console.log(`  ${flag}  ${needle.padEnd(12)} ${what}`);
  }

  console.log(
    `\n${sections.length} sections, ${missing} not represented · ${FACTS.length} facts, ${stale} disagreeing`
  );
  console.log(
    missing || stale
      ? "\nNot a failure. The blueprint is a summary and is allowed to be shorter.\nRead the list and decide; docs/ARCHITECTURE_DECISION.md wins on any fact."
      : "\nThe page represents every ADR section and agrees on every checked fact."
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CLAIMED vs RUNNING — added 2026-08-21, because Rupash found this by reading.
//
// The page had TWO tables over the same layers: one headed "Using" and filled
// with the tool chosen for each layer, one correctly showing those layers empty.
// Seven rows disagreed. They are now one table, which removes the disagreement
// but not the underlying hazard — that a tool can be named on a page about the
// system and read as part of the system.
//
// Each entry: the tool, and the roadmap item that would put it into service.
// Naming the tool is fine. Naming it with nothing nearby to say it is not
// running yet is the defect.
const NOT_YET_RUNNING = [
  // "LiteLLM" REMOVED 2026-08-25: 16.D.1 landed, and — exactly like LLM Guard
  // below — it landed by CLOSING THE GAP rather than by building the named
  // tool. Failover across providers now works via an OpenRouter adapter
  // (lib/brain/llm/openrouter.ts, migration 0153), proven by forcing Moonshot
  // to 503 and watching the same question answered by another vendor.
  //
  // LiteLLM was not merely skipped, it was DECLINED: it is a standalone Python
  // proxy server, this codebase is TypeScript end to end, and the host that
  // would run one is 16.D.5 — deferred. So there is no longer a live trigger
  // that would bring it in, and leaving the pair here would force the page to
  // keep marking a decision as open that no longer is one.
  //
  // The page still NAMES LiteLLM once, to say why it was not chosen. That is
  // the "framed as a choice" case this list's own FRAMING regex exists for, so
  // it stays honest without needing an entry here.
  //
  // LLM Guard REMOVED 2026-08-25: 16.B.19 landed, and unlike "golden corpus"
  // below, it landed by CLOSING the gap rather than by BUILDING the named
  // tool — tool-result scanning shipped natively in guard-injection.ts, not
  // via LLM Guard. The outcome for this list is the same either way: there is
  // no longer a live trigger that would bring LLM Guard in, so leaving the
  // pair here would force the page to keep marking a decision as open that
  // no longer is one.
  // "Langfuse" REMOVED 2026-09-01: 16.D.3 landed, and unlike LiteLLM and LLM
  // Guard above it landed by BUILDING THE NAMED TOOL rather than by closing
  // the gap around it. Langfuse v2 runs on the VPS at /opt/verz-langfuse,
  // localhost-only, fed hourly by a pull job that reads Supabase and pushes in
  // from inside the network — 1,492 conversations and 1,418 tool calls on
  // first load.
  //
  // This checker found the transition in BOTH directions within a minute,
  // which is the argument for it existing. First it reported "marked PENDING
  // on the page, and their roadmap item is DONE" the moment 16.D.3 was struck
  // through; then, once the page was corrected, it reported the tool as named
  // with nothing to say it is not running — because the pair was still here.
  // Neither state is wrong for long, and neither would have been noticed by
  // reading.
  //
  // `tool_calls` remains the system of record. Langfuse is a viewer, which is
  // why the page's Observability row still says "owned" with Langfuse beside
  // it rather than instead of it.
  ["Docling", "Phase G"],
  ["pgvector", "Phase G"],
  ["LangBot", "Phase G"],
  ["Dify", "Phase G"],
  // "AI SDK" REMOVED 2026-08-25: 16.A.3 landed, and unlike LiteLLM and LLM Guard
  // above it landed by BUILDING the named tool rather than by closing the gap
  // another way — `lib/brain/llm/ai-sdk.ts` runs every model call through `ai@7`,
  // both adapters configure it, and `npm run eval:streaming` exercises it.
  //
  // So naming it on the page is now a true statement about a thing that runs,
  // and leaving the pair here would force the page to keep marking it PENDING —
  // which is the too-modest direction this checker also guards, and the one
  // nobody reports because a page is never wrong for understating itself.
  //
  // The page still says what the SDK does NOT do (it owns the wire, not the
  // tool loop). That distinction is the safety argument for the swap and is a
  // statement about scope, not about pendingness.
  // "golden corpus" REMOVED 2026-08-24: 16.A.1 landed. The tables are applied
  // and seeded (155 questions, 23 with resolved ground truth) and a clean
  // baseline of 23/23 is recorded, so naming it on the page is now a true
  // statement about a thing that runs. This list is what is NOT running yet;
  // leaving it here would force the page to keep marking it pending, which is
  // the too-modest direction this checker also guards.
];

// Words that frame a name as a CHOICE rather than a running component. Kept
// short on purpose: a generous list makes the check pass by accident, which is
// the same as not having it.
const FRAMING = /\b(decision|decided|adopt|target|would|chosen|choose|instead|alternativ|not yet|when |once |replace|escape hatch|deferred|soon|until |lands)/i;
const WINDOW = 260;   // 170 clipped a real marker one line below its tool

console.log("\nTools named on the page that are not running yet\n");
let unmarked = 0;
for (const [tool, item] of NOT_YET_RUNNING) {
  // Search the RAW page, not the flattened text: the marker that clears an
  // occurrence is markup (class="soon"), and plain() would strip it away.
  const re = new RegExp(tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  let m, total = 0, bare = 0, firstBare = null;
  while ((m = re.exec(page))) {
    total++;
    // A section may declare itself target-state once, rather than every
    // sentence inside it carrying a marker. Naming Dify in a risk table is not
    // a claim that Dify is running.
    const secOpen = page.lastIndexOf("<section", m.index);
    const secTag = page.slice(secOpen, page.indexOf(">", secOpen) + 1);
    if (secTag.includes('data-scope="target"')) continue;
    const from = Math.max(0, m.index - WINDOW);
    const near = page.slice(from, m.index + tool.length + WINDOW);
    // Cleared by: the item that builds it, or language framing it as a choice.
    if (near.includes(item) || FRAMING.test(near)) continue;
    bare++;
    if (firstBare === null) firstBare = page.slice(from, m.index + tool.length + 60).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  }
  if (bare) unmarked++;
  const label = bare ? `UNMARKED x${bare}` : total ? "marked     " : "absent     ";
  console.log(`  ${label}  ${tool.padEnd(14)} ${item}`);
  if (bare) console.log(`               ...${firstBare}`);
}

if (unmarked) {
  console.error(
    `\n${unmarked} tool(s) named with nothing to say they are not running yet.\n` +
    "Add the roadmap item beside it, or wrap it in <span class=\"soon\">…<i>ITEM</i></span>.\n" +
    "A page about the system reads as a description OF the system; an unqualified\n" +
    "tool name on it is a claim that we are using it."
  );
  process.exit(1);
}
console.log("\n  Every one carries its item or is framed as a choice.");

// ── AND THE OTHER DIRECTION ─────────────────────────────────────────────────
// Above guards one way: a tool named as running that is not. The opposite
// drifts too, and more quietly. When 16.A.3 lands and the AI SDK IS the
// reasoner, every 'soon' mark on it is wrong the other way — the page
// understating what the system has. Nobody reports a page for being too modest.
//
// The signal already exists and is already gated: ROADMAP.md strikes a done id
// as ~~16.A.3~~, and roadmap:check keeps that honest. No second source of truth.
const ROADMAP_DONE = fs.readFileSync(path.resolve(here, "../../../docs/ROADMAP.md"), "utf8");
const NL = String.fromCharCode(10);
const numbered = NOT_YET_RUNNING.filter(([, i]) => /^[0-9]+\./.test(i));
const contradictions = numbered.filter(([, item]) => {
  /* Anchored to the START of a list item, which is how ROADMAP.md marks a
     task done — the same shape as TASK_ID in build-roadmap-page.mjs. An
     unanchored match reads a struck id QUOTED INSIDE A SENTENCE as a
     completed task, which this check did on its own roadmap entry the
     minute that entry was written. */
  const struck = new RegExp("^[ ]*[-*][ ]+~~[ ]*" + item.replace(/\./g, "[.]") + "[ ]*~~", "m");
  return struck.test(ROADMAP_DONE) && page.includes(item);
});
if (contradictions.length) {
  console.error(
    [
      "",
      "These are marked PENDING on the page, and their roadmap item is DONE:",
      ...contradictions.map(([t, i]) => "  " + t.padEnd(14) + i + " is struck through in ROADMAP.md"),
      "",
      "Either the tool is adopted and the page should say so plainly, or the",
      "roadmap item is marked done too early. Both are worth knowing.",
    ].join(NL)
  );
  process.exit(1);
}
console.log("  " + numbered.length + " numbered items cross-checked against the roadmap; none marked done yet.");


// This half exits non-zero and the coverage half above does not, deliberately.
// Coverage is a judgement — the blueprint is a summary and is ALLOWED to be
// shorter, so a hard gate there would be loosened until it never fired. Whether
// a tool name carries its item is not a judgement; it is true or it is not.


// ── THE PAGE STATES THE SIZE OF §16 IN TWO PLACES AND BOTH HAD GONE STALE ────
// The header under the title and the footer both read "47 items" while §16 held
// 72, and both would have read it forever: nobody re-counts a figure like that.
// It is also exactly the figure a reader acts on — it says how much programme
// is left.
//
// TWO OCCURRENCES, AND THE FIRST VERSION OF THIS CHECK ONLY READ ONE. It took
// `page.lastIndexOf("<footer")`, passed green, and left the header wrong four
// lines under the title. **One figure living in two places is the defect this
// page was rebuilt to remove**, and I recreated it inside the check written to
// prevent it. Found by rendering the page and looking at it, not by reasoning
// about the file — which is the whole argument for looking.
//
// Deterministic, so it gates. Phases come from the `### Phase X` headings and
// items from the top-level ids, both read from the document that generates
// /admin/roadmap, so there is no second source of truth.
const S16 = ROADMAP_DONE.slice(ROADMAP_DONE.indexOf(NL + "## 16. "));
if (!S16) throw new Error("§16 not found in ROADMAP.md");

const phases = new Set([...S16.matchAll(/^### Phase ([0-9A-Z]+)\b/gm)].map((m) => m[1]));
const items = new Set(
  [...S16.matchAll(/^[ ]*[-*][ ]+~?~?(16\.[0A-Z]+\.[0-9]+)(?![.0-9])/gm)].map((m) => m[1])
);

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
// Both spellings the page uses: "§16 — 72 items" in the header, "§16, eight
// phases and 72 items" in the footer. A shape this check cannot read is a
// shape it silently stops guarding, so the miss is reported rather than passed.
const stated = [...page.matchAll(/&sect;16\s*(?:&mdash;|,)\s*(?:([a-z]+)\s+phases and\s+)?(\d+)\s+items/gi)];

console.log("\nEvery place the page states the size of §16, against ROADMAP.md\n");
if (!stated.length) {
  console.error("  The page no longer states an item count in a shape this check can read.");
  console.error("  Restore it or delete this check — one that silently stops looking is worse than none.");
  process.exit(1);
}
let sizeStale = 0;
for (const m of stated) {
  const line = page.slice(0, m.index).split(NL).length;
  if (m[1] !== undefined) {
    const ok = m[1].toLowerCase() === WORDS[phases.size];
    if (!ok) sizeStale++;
    console.log(`  ${ok ? "agree " : "STALE "} phases  line ${String(line).padStart(4)}  page says ${m[1]}, roadmap has ${phases.size} (${[...phases].join(", ")})`);
  }
  const ok = Number(m[2]) === items.size;
  if (!ok) sizeStale++;
  console.log(`  ${ok ? "agree " : "STALE "} items   line ${String(line).padStart(4)}  page says ${m[2]}, roadmap has ${items.size}`);
}
if (sizeStale) {
  console.error("\nThe blueprint is stating the size of a programme it has stopped counting.");
  process.exit(1);
}

// This half exits non-zero and the coverage half above does not, deliberately.
// Coverage is a judgement — the blueprint is a summary and is ALLOWED to be
// shorter, so a hard gate there would be loosened until it never fired. Whether
// a tool name carries its item is not a judgement; it is true or it is not.
