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

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
