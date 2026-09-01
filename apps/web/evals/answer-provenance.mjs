/**
 * Note 14 — the "where this came from, and how old it is" line.
 *
 * OFFLINE, so it runs in CI and gate:push rather than skipping where there are
 * no credentials. The logic is pure; the database only supplies inputs.
 *
 * The cases that matter here are the ones where the line must stay SILENT.
 * A provenance line that appears when nothing was checked is worse than none,
 * because it implies a verification that did not happen — which is the exact
 * failure this repo keeps naming.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildProvenanceLine } from "../lib/brain/answer-provenance.ts";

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

const hourAgo = new Date(Date.now() - 3_600_000 * 2).toISOString();
const CONNS = [
  { key: "laravel", name: "Laravel maintenance portal", last_run_at: hourAgo, last_run_status: "ok" },
  { key: "lark", name: "Lark renewals Base", last_run_at: hourAgo, last_run_status: "ok" },
  { key: "freshdesk", name: "Freshdesk", last_run_at: hourAgo, last_run_status: "failed" },
  { key: "lark_wiki", name: "Lark Wiki SOP library", last_run_at: null, last_run_status: null },
  // Registered by 0139 and named here because a knowledge document can now
  // resolve to it. Zero rows carry this source today — see the note in 6.
  { key: "ticket_synthesis", name: "Ticket knowledge synthesis", last_run_at: null, last_run_status: null },
];
const SOURCES = new Map([
  ["client_360", ["laravel", "lark", "freshdesk"]],
  ["knowledge_search", ["lark_wiki"]],
  ["expiring_maintenance", ["laravel"]],
]);

console.log("Note 14 — the provenance line");

section("1. When it must say NOTHING");
{
  ok("no trace at all → no line", buildProvenanceLine(null, SOURCES, CONNS) === null);
  ok("empty trace → no line", buildProvenanceLine([], SOURCES, CONNS) === null);

  // THE ONE THAT MATTERS. A tool that ran and found nothing has contributed no
  // data, so citing its source would claim a check that produced nothing. This
  // is why `result_rows` exists (0049) — to tell "ran and found nothing" apart
  // from "errored".
  const foundNothing = [{ toolName: "client_360", ok: true, resultRows: 0 }];
  ok("a tool that returned ZERO rows contributes no source", buildProvenanceLine(foundNothing, SOURCES, CONNS) === null);

  const errored = [{ toolName: "client_360", ok: false, resultRows: null }];
  ok("a tool that ERRORED contributes no source", buildProvenanceLine(errored, SOURCES, CONNS) === null);

  const unknownTool = [{ toolName: "some_new_tool", ok: true, resultRows: 5 }];
  ok("a tool with no source mapping contributes nothing rather than guessing", buildProvenanceLine(unknownTool, SOURCES, CONNS) === null);
}

section("2. When it speaks, it names the systems and their age");
{
  const line = buildProvenanceLine([{ toolName: "expiring_maintenance", ok: true, resultRows: 3 }], SOURCES, CONNS);
  ok("names the source system", line?.includes("Laravel maintenance portal"), line ?? "(null)");
  ok("carries how long ago it synced", /synced 2 hours ago/.test(line ?? ""), line ?? "");
  // ONE SOURCE PER LINE, changed 2026-08-29. This asserted the opposite and is
  // inverted rather than deleted, because the reason it once wanted a single
  // line — that the footer sits under an answer and must stay compact — is
  // still true; what changed is that middots wrapped mid-item in Lark and
  // split a number from its source.
  ok("one source per line, under a label", line?.startsWith("Sources:") && line.split("\n").length === 2, JSON.stringify(line));
}

section("3. A failed or missing sync is said OUT LOUD");
{
  // Reporting "synced 2 hours ago" when that run FAILED is the reassuring-but-
  // false shape the whole line exists to avoid.
  const line = buildProvenanceLine([{ toolName: "client_360", ok: true, resultRows: 9 }], SOURCES, CONNS);
  ok("a failed last run is disclosed, not hidden behind its timestamp", /did not succeed/.test(line ?? ""), line ?? "");
  ok("...and the two healthy sources still read normally", /Laravel maintenance portal \(synced/.test(line ?? "") && /Lark renewals Base \(synced/.test(line ?? ""));

  const wiki = buildProvenanceLine([{ toolName: "knowledge_search", ok: true, resultRows: 2 }], SOURCES, CONNS);
  ok("a source that has NEVER recorded a run says so", /no sync recorded/.test(wiki ?? ""), wiki ?? "");
}

section("4. Stable and deduplicated");
{
  const twice = [
    { toolName: "expiring_maintenance", ok: true, resultRows: 3 },
    { toolName: "expiring_maintenance", ok: true, resultRows: 1 },
  ];
  const line = buildProvenanceLine(twice, SOURCES, CONNS);
  const occurrences = (line.match(/Laravel maintenance portal/g) ?? []).length;
  ok("a source used twice is named once", occurrences === 1, `${occurrences} occurrence(s)`);

  const a = buildProvenanceLine([{ toolName: "client_360", ok: true, resultRows: 9 }], SOURCES, CONNS);
  const b = buildProvenanceLine([{ toolName: "client_360", ok: true, resultRows: 9 }], SOURCES, CONNS);
  ok("the same inputs produce the identical line", a === b);
}

section("5. THE WIRING, and where it sits relative to the cache");
{
  const route = fs.readFileSync(ROUTE, "utf8");
  ok("the ask route calls it", route.includes("buildProvenanceLine("));
  ok("imported from the shared module", /import \{ buildProvenanceLine \} from "@\/lib\/brain\/answer-provenance"/.test(route));

  // BEFORE the cache write, unlike the disclaimer. This line is a fact about
  // THIS answer — which systems it used and when they last synced — so it must
  // be cached WITH the answer. Recomputed at hit time it would stamp a cached
  // answer with a sync that answer never saw.
  const provAt = route.indexOf("buildProvenanceLine(trace");
  const cacheAt = route.indexOf("storeAnswer(supabase");
  const disclaimerAt = route.indexOf("withDisclaimer(answer)");
  ok("appended BEFORE the cache write, so it is cached with the answer", provAt !== -1 && cacheAt !== -1 && provAt < cacheAt, `provenance@${provAt} < cache@${cacheAt}`);
  ok("and before the disclaimer, which is deliberately after the cache", provAt < disclaimerAt, `provenance@${provAt} < disclaimer@${disclaimerAt}`);
}

section("6. 5.9 — the ORIGIN named is the document's own, not its system's");
{
  // `sop` maps to `lark_wiki` and that stays the default, because 15 of 19
  // documents are the wiki's. What changed is that a document which knows its
  // own source is believed instead.
  const T = [{ toolName: "knowledge_search", ok: true, resultRows: 3 }];

  const wiki = buildProvenanceLine(T, SOURCES, CONNS, [{ system: "sop", sourceKey: "lark_wiki" }]);
  ok("a wiki SOP still names the Lark Wiki", /Lark Wiki SOP library/.test(wiki ?? ""), wiki ?? "(null)");

  const manual = buildProvenanceLine(T, SOURCES, CONNS, [{ system: "sop", sourceKey: "manual" }]);
  // THE BUG, INVERTED. This is the exact string Rupash was shown under a
  // brochure answer: a system the document did not come from.
  ok("a hand-added document is NOT attributed to the Lark Wiki", !/Lark Wiki/.test(manual ?? ""), manual ?? "(null)");
  ok("...it is named as what it is", /Verz knowledge base/.test(manual ?? ""), manual ?? "");
  // "(no sync recorded)" is true of lark_wiki — a real sync that has never
  // logged a run — and false in spirit here: nothing will ever sync these, so
  // it would imply a sync merely overdue. Forbids both freshness phrasings,
  // "(synced …)" and "(no sync recorded)", while allowing "not synced", which
  // is the denial this line exists to make.
  ok("...with NO freshness claim, because nothing will ever sync it", !/synced |no sync recorded/.test(manual ?? ""), manual ?? "");
  ok("...and no time of any kind", !/ago|yesterday|never/.test(manual ?? ""), manual ?? "");

  const synth = buildProvenanceLine(T, SOURCES, CONNS, [{ system: "sop", sourceKey: "ticket_synthesis" }]);
  ok("a synthesised document names its own connection", /Ticket knowledge synthesis/.test(synth ?? ""), synth ?? "");

  // A citation with no source key falls back to the system default rather than
  // going silent — old cached traces and documents ingested before the mapper
  // carried source must still name something true.
  const legacy = buildProvenanceLine(T, SOURCES, CONNS, [{ system: "sop" }]);
  ok("a citation with no source key still falls back to the wiki", /Lark Wiki SOP library/.test(legacy ?? ""), legacy ?? "");

  // Mixed retrieval is the real case: 5 documents, 2 origins, both named.
  const mixed = buildProvenanceLine(T, SOURCES, CONNS, [
    { system: "sop", sourceKey: "lark_wiki" },
    { system: "sop", sourceKey: "manual" },
    { system: "sop", sourceKey: "manual" },
  ]);
  ok("both origins are named when an answer drew on both", /Lark Wiki SOP library/.test(mixed) && /Verz knowledge base/.test(mixed), mixed);
  ok("...and the repeated one is named once", (mixed.match(/Verz knowledge base/g) ?? []).length === 1);

  // A source nobody registered. It must name the right origin awkwardly rather
  // than the wrong one fluently — and must not claim a sync it cannot have.
  const unknown = buildProvenanceLine(T, SOURCES, CONNS, [{ system: "sop", sourceKey: "notion" }]);
  ok("an unregistered source is not attributed to the wiki either", !/Lark Wiki/.test(unknown ?? ""), unknown ?? "");
  ok("...and makes no sync claim at all", !/sync/.test(unknown ?? ""), unknown ?? "");
}

section("7. 5.9 — THE FALLBACK, which is the path that actually fired");
{
  // Measured against the live corpus 2026-09-01: the brochure question retrieves
  // 5 documents and `citationsUsedIn` keeps NONE — a knowledge document's only
  // distinctive value is its whole title, which an answer does not quote. So
  // `cited` is empty and control reaches the fallback, where `tool_sources`
  // binds knowledge_search to lark_wiki alone. Fixing only the cited path would
  // have left the reported footer byte-for-byte unchanged.
  const RETRIEVED = [
    { system: "sop", sourceKey: "lark_wiki" },
    { system: "sop", sourceKey: "manual" },
    { system: "sop", sourceKey: "manual" },
  ];
  const trace = [{ toolName: "knowledge_search", ok: true, resultRows: 3, citations: RETRIEVED }];

  // NOT VACUOUS: assert the precondition first, or this whole section could
  // pass while testing the cited path by accident.
  const noCited = buildProvenanceLine(trace, SOURCES, CONNS, []);
  ok("with NOTHING cited, the fallback is what runs", noCited !== null, noCited ?? "(null)");
  ok("...and it names the hand-added origin the answer used", /Verz knowledge base/.test(noCited ?? ""), noCited ?? "");
  ok("...alongside the wiki, which was also in context", /Lark Wiki SOP library/.test(noCited ?? ""), noCited ?? "");

  // The binding is still the answer for every tool whose result names no
  // origin of its own — nothing about client_360 changes.
  const client = [{ toolName: "client_360", ok: true, resultRows: 9 }];
  const line = buildProvenanceLine(client, SOURCES, CONNS, []);
  ok("a tool whose result names no origin still uses tool_sources", /Laravel maintenance portal/.test(line ?? "") && /Freshdesk/.test(line ?? ""), line ?? "");

  // A knowledge result whose documents were all untitled produces no citations
  // at all, and must degrade to the declaration rather than to silence.
  const untitled = [{ toolName: "knowledge_search", ok: true, resultRows: 2 }];
  ok("a knowledge call that cited nothing falls back to the binding", /Lark Wiki SOP library/.test(buildProvenanceLine(untitled, SOURCES, CONNS, []) ?? ""));

  // The refusals this file exists for are unchanged by any of the above.
  ok("a fallback still requires the tool to have RETURNED something", buildProvenanceLine([{ toolName: "knowledge_search", ok: true, resultRows: 0, citations: RETRIEVED }], SOURCES, CONNS, []) === null);
  ok("...and to have succeeded", buildProvenanceLine([{ toolName: "knowledge_search", ok: false, resultRows: 3, citations: RETRIEVED }], SOURCES, CONNS, []) === null);
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
