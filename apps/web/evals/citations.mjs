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
import { extractCitations, renderCitations } from "../lib/brain/citations.ts";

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
  const c = extractCitations("knowledge_search", {
    documents: [
      { id: "b59578cd-2f2c-491b-bc9d-1448cfa4d43d", title: "Cloudflare cache issues — standard response" },
      { id: "x", title: "" },
    ],
  });
  const line = renderCitations(c);
  ok("names the SOP by title", line?.includes("Cloudflare cache issues"), line ?? "(null)");
  // A uuid is precise and useless — nobody types it into the Lark Wiki.
  ok("does NOT print the uuid", !line?.includes("b59578cd"), line ?? "");
  ok("a document with no title is skipped rather than cited as blank", c.length === 1);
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

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exitCode = fail === 0 ? 0 : 1;
