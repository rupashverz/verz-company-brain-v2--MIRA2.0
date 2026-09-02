/**
 * "Quote the source of the information" — the record-level citation line.
 *
 * OFFLINE, so it runs in CI and gate:push.
 *
 * THE ASSERTIONS THAT MATTER ARE ABOUT WHAT IT REFUSES TO CITE. A citation is
 * a claim that a specific record backs the answer. Getting that wrong is worse
 * than having no citations at all, because a wrong reference is checkable,
 * gets checked, and destroys trust in every other line on the page.
 *
 * The fixtures below use the REAL field names, dumped from live
 * `tool_calls.result_payload` and from the tables themselves — the same
 * discipline CLAUDE.md demands after `summariseToolResult` shipped guessing
 * `r.tickets` and `summary.client_name`, neither of which exists.
 */
import { extractCitations, renderCitations, citationsUsedIn } from "../lib/brain/citations.ts";

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`); }
};
const section = (t) => { console.log(`\n${t}`); console.log("─".repeat(78)); };

const CLIENT_360 = {
  client: { id: "c1", name: "Sree Narayana Mission" },
  maintenance_plans: [
    { laravel_maintenance_id: 4087, project_name: "SNM Website", plan_type: "WP Maintenance (Basic)" },
    { laravel_maintenance_id: null, project_name: "Unsynced plan", plan_type: "SEO" },
  ],
  service_lines: [
    { lark_record_id: "recuTxHnLm", domain_linked: "snm.org.sg", line_type: "Domain" },
    { lark_record_id: null, description: "orphan line", line_type: "Hosting" },
  ],
  recent_tickets: [{ freshdesk_ticket_id: 12345, subject: "Site down after update" }],
  websites: [{ domain: "sreenarayanamission.org" }],
};

console.log("Citations — quoting the actual records");

section("1. It names records a person can go and check");
{
  const c = extractCitations("client_360", CLIENT_360);
  const line = renderCitations(c);
  ok("cites the Laravel maintenance record by its real id", line?.includes("Laravel #4087"), line ?? "(null)");
  ok("cites the Lark Base record by its record id", line?.includes("recuTxHnLm"), line ?? "");
  ok("cites the Freshdesk ticket by its number", line?.includes("Freshdesk #12345"));
  ok("...and carries a human label beside each id", line?.includes("SNM Website") && line?.includes("snm.org.sg"));
  // ONE RECORD PER LINE, changed 2026-08-29 on Rupash’s report: joined by
  // middots, six citations wrapped mid-item in Lark and split a number from
  // the record it belonged to. This assertion required ONE line before, and is
  // inverted rather than deleted so the change of intent stays visible.
  ok("one record per line, under a label", line?.startsWith("Based on:") && line.split("\n").length === 4, JSON.stringify(line));
  ok("...each numbered", /^1\. /m.test(line) && /^2\. /m.test(line));
}

section("2. THE REFUSALS — what it must never claim");
{
  const c = extractCitations("client_360", CLIENT_360);
  // A record with no external id cannot be looked up. Citing it points a
  // reader at something they cannot find, which is the failure this exists to
  // prevent, in miniature.
  ok("a plan with no Laravel id is NOT cited", !renderCitations(c)?.includes("Unsynced plan"));
  ok("a service line with no Lark record id is NOT cited", !renderCitations(c)?.includes("orphan line"));

  ok("an errored result cites nothing", extractCitations("client_360", { error: "boom" }).length === 0);
  ok("a null result cites nothing", extractCitations("client_360", null).length === 0);
  ok("an unknown tool cites nothing rather than guessing", extractCitations("some_new_tool", CLIENT_360).length === 0);
  ok("nothing to cite → no line at all, not an empty one", renderCitations([]) === null);

  // search_clients only NARROWS the field; the records get cited by the call
  // that actually read them. Crediting the answer to a search would attribute
  // it to a lookup that returned names, not facts.
  ok("search_clients is deliberately not cited", extractCitations("search_clients", { matches: [{ id: "c1", name: "X" }] }).length === 0);
}

section("3. SOPs are cited by title, because that is what a person searches");
{
  // `source: "manual"` is the LIVE value on this row — the Cloudflare note is
  // one of the four hand-seeded documents, not a wiki SOP. The fixture carried
  // no source at all before 5.9, which is how the misattribution stayed
  // invisible here: the eval agreed with the bug.
  const c = extractCitations("knowledge_search", {
    documents: [
      { id: "b59578cd-2f2c-491b-bc9d-1448cfa4d43d", title: "Cloudflare cache issues — standard response", source: "manual" },
      { id: "x", title: "" },
    ],
  });
  const line = renderCitations(c);
  ok("names the SOP by title", line?.includes("Cloudflare cache issues"), line ?? "(null)");
  // A uuid is precise and useless — nobody types it into the Lark Wiki.
  ok("does NOT print the uuid", !line?.includes("b59578cd"), line ?? "");
  ok("a document with no title is skipped rather than cited as blank", c.length === 1);
}

section("3b. 5.9 — a knowledge citation carries the document's OWN origin");
{
  // The defect: every knowledge hit was stamped `system: "sop"`, which
  // `answer-provenance` mapped to `lark_wiki`, so a hand-added brochure was
  // footed as a Lark Wiki SOP. The fix is per-DOCUMENT, so it is asserted per
  // document — on one result carrying all three origins the corpus has.
  const c = extractCitations("knowledge_search", {
    documents: [
      { id: "1", title: "Renewal / Invoice SOP", source: "lark_wiki" },
      { id: "2", title: "WordPress Website Maintenance Packages and Prices", source: "manual" },
      { id: "3", title: "Recurring Cloudflare 520s on shared hosting", source: "ticket_synthesis" },
      { id: "4", title: "A document ingested before source was carried", source: null },
    ],
  });
  const bySource = Object.fromEntries(c.map((x) => [x.label.slice(0, 12), x.sourceKey]));
  ok("a wiki SOP carries lark_wiki", c[0].sourceKey === "lark_wiki", JSON.stringify(bySource));
  ok("a hand-added brochure carries manual, NOT lark_wiki", c[1].sourceKey === "manual", String(c[1].sourceKey));
  // Zero rows today, but `synthesis-write.mjs` writes this source and 0139
  // registers the connection — the same misattribution was waiting for it.
  ok("a synthesised document carries ticket_synthesis", c[2].sourceKey === "ticket_synthesis", String(c[2].sourceKey));

  // THE REFUSAL. A document whose result carried no source must not be given
  // one here; the provenance line falls back to the tool's declared binding
  // rather than this file inventing an origin.
  ok("a document with NO source carries no key rather than a guessed one", c[3].sourceKey === undefined, String(c[3].sourceKey));

  // The grouping a reader sees is unchanged — 5.9 fixes the named SOURCE, not
  // the footer's structure, which has its own agreed contract.
  ok("the reader-facing system is still 'sop' for all of them", c.every((x) => x.system === "sop"));
  ok("...so the Based-on line is unchanged in shape", renderCitations(c)?.startsWith("Based on:"));
}

section("4. It stays short enough to sit under an answer");
{
  const many = Array.from({ length: 40 }, (_, i) => ({
    lark_record_id: `rec${i}`,
    domain_linked: `client${i}.com.sg`,
    line_type: "Hosting",
  }));
  const line = renderCitations(extractCitations("client_360", { service_lines: many }));
  // COUNTS LINES, not middots. When the separator changed to a newline this
  // assertion kept passing on zero middots — vacuously true, and it would have
  // gone on passing if the cap had been removed entirely.
  const bodyLines = line.split("\n").filter((l) => /^\d+[.] /.test(l));
  ok("caps the list rather than printing forty records", bodyLines.length <= 7, `${bodyLines.length} numbered line(s)`);
  // SAYS SO. A silently truncated list reads as "these are the sources",
  // which is a smaller claim than the truth and just as misleading.
  ok("...and says how many were left out", /and 3[0-9] more records/.test(line), line);
  ok("stays under 400 characters", line.length < 400, `${line.length} chars`);
}

section("5. Deduplicated — one record cited once");
{
  // The same plan appears under `maintenance_plans` AND inside a site's own
  // `maintenance` array in a real client_360 result.
  const dupes = extractCitations("client_360", {
    maintenance_plans: [
      { laravel_maintenance_id: 4087, project_name: "SNM Website" },
      { laravel_maintenance_id: 4087, project_name: "SNM Website" },
    ],
  });
  const line = renderCitations(dupes);
  ok("a record cited twice appears once", (line.match(/#4087/g) ?? []).length === 1, line);
}

section("6. IT CITES WHAT THE ANSWER SAYS, not what the tool returned");
{
  // The real case Rupash reported twice. A correct one-line hosting answer
  // cited FOURTEEN Laravel maintenance records, because client_360 returns a
  // client’s entire history and every row of it was credited.
  const answer =
    "The hosting for Care Corner (carecorner.org.sg) expires on 17 Oct 2026. " +
    "Plan: Biz Value (Vodien). Renewal status: Lark shows \"Migrating out\".";

  const payload = {
    client: { name: "Care Corner" },
    maintenance_plans: [
      { laravel_maintenance_id: 1640, project_name: "Care Corner", plan_type: "WP Maintenance (Basic)", end_date: "2025-04-30" },
      { laravel_maintenance_id: 4621, project_name: "Care Corner", plan_type: "SEO", end_date: "2024-01-01" },
    ],
    service_lines: [
      { lark_record_id: "recfF1fXLb", line_type: "hosting", plan_name: "Vodien", domain_linked: "www.carecorner.org.sg", expires_at: "2026-10-17", renew_note: "Migrating out" },
      { lark_record_id: "recOTHER01", line_type: "domain", plan_name: "Domain", domain_linked: "www.carecorner.org.sg", expires_at: "2027-02-02", renew_note: "No Reply" },
    ],
    recent_tickets: [{ freshdesk_ticket_id: 99881, subject: "Please update the banner image" }],
  };

  const all = extractCitations("client_360", payload);
  const used = citationsUsedIn(answer, all);
  ok("the tool returned several records", all.length >= 5, `${all.length} returned`);
  ok("only the record the answer USED is cited", used.length === 1, `${used.length} cited`);
  ok("...and it is the hosting line", used[0]?.ref === "recfF1fXLb", used[0]?.ref ?? "(none)");

  // THE SIBLING ROW IS THE SHARPEST CASE. Same client, same domain, also a
  // Lark service line — excluded because ITS date and note appear nowhere in
  // the answer. Matching on the domain alone would have kept it.
  ok("a sibling line on the same domain is NOT cited", !used.some((c) => c.ref === "recOTHER01"));
  ok("Laravel plans that contributed nothing are not cited", !used.some((c) => c.system === "laravel"));
  ok("an unrelated ticket is not cited", !used.some((c) => c.system === "freshdesk"));

  // A date written as the answer writes it, not as the record stores it.
  const byDate = citationsUsedIn("It expires on 17 Oct 2026.", all);
  ok("a date quoted in words matches a record stored as ISO", byDate.some((c) => c.ref === "recfF1fXLb"), `${byDate.length} matched`);

  // THE CLIENT NAME MUST NEVER CONFIRM ANYTHING. Every record carries it, so
  // matching on it would confirm all of them and prove nothing.
  const byClientName = citationsUsedIn("Care Corner is a client of ours.", all);
  ok("the client name alone cites NOTHING", byClientName.length === 0, `${byClientName.length} cited`);

  ok("an answer quoting no record values cites nothing", citationsUsedIn("I could not find that.", all).length === 0);
  ok("an empty answer cites nothing", citationsUsedIn("", all).length === 0);
}


/**
 * ── 5.10 — KNOWLEDGE DOCUMENTS, WHICH HAD NEVER ONCE BEEN CITED ───────────
 *
 * Measured before the fix: the match value was the document's whole title, and
 * an answer about the Compliance plan does not contain the string "WordPress
 * Website Maintenance Packages and Prices — Basic, Optimize, Compliance,
 * Secure". So every knowledge citation was dropped on every question and a
 * reader was never told which SOP an answer rested on.
 *
 * The fix changes the CLAIM rather than loosening the evidence, and these
 * cases are here to hold that line: a retrieved document is cited and SAYS it
 * was retrieved; a record still has to be quoted; and a knowledge_search that
 * comes back with a pile of documents falls back to the strict rule, because
 * "the model was handed this" stops being fair at that point.
 */
{
  console.log("\n5.10 — retrieved SOPs, and the line that separates them from quoted records\n");
  const doc = (title) => ({ title, content: "…", source: "lark_wiki" });
  const few = extractCitations("knowledge_search", {
    documents: [doc("How to clear a Cloudflare cache"), doc("SSL renewal SOP")],
  });
  ok("a knowledge_search returning a few documents produces citations", few.length === 2, `${few.length}`);
  ok(
    "…marked as RETRIEVED, not as quoted",
    few.every((c) => c.evidence === "retrieved"),
    few.map((c) => c.evidence ?? "quoted").join(", ")
  );

  const answer = "Purge the zone from the Cloudflare dashboard, then re-test with a hard refresh.";
  const kept = citationsUsedIn(answer, few);
  ok(
    "…and they SURVIVE an answer that paraphrases rather than quotes the title",
    kept.length === 2,
    "this is the whole defect: the answer never repeats a 70-character SOP title"
  );
  const line = renderCitations(kept);
  ok(
    "…and the rendered line says which kind of evidence it is",
    /retrieved for this question/.test(line ?? ""),
    "a reader who cannot tell the two claims apart is being told the weaker one is the stronger one"
  );

  const many = extractCitations("knowledge_search", {
    documents: [doc("A"), doc("B"), doc("C"), doc("D")],
  });
  ok(
    "ABOVE the threshold the weak claim is withdrawn",
    many.every((c) => c.evidence === undefined),
    "four documents is the model picking from a pile again, which is what the verbatim rule is for"
  );
  ok(
    "…so a paraphrasing answer cites none of them",
    citationsUsedIn(answer, many).length === 0,
    "honestly weaker, rather than quietly looser"
  );

  // AND THE GUARANTEE FOR RECORDS IS UNCHANGED — asserted here rather than
  // assumed from the sections above, because this change edits the shared
  // filter and a regression would show up as MORE citations, which reads
  // like an improvement.
  const lark = extractCitations("client_360", {
    service_lines: [{ lark_record_id: "recZZZ", domain_linked: "example.com", plan_name: "Business 40" }],
  });
  ok(
    "a record still has to be QUOTED to be cited",
    citationsUsedIn("Nothing in this answer names that line.", lark).length === 0,
    "the strong guarantee is untouched"
  );
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
