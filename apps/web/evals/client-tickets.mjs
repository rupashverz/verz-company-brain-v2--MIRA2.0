#!/usr/bin/env node
/**
 * 16.F.20 — client_tickets: the one real tool-boundary gap this item closes.
 *
 *   node evals/client-tickets.mjs
 *
 * ── WHAT THIS PROVES, IN FOUR SECTIONS ───────────────────────────────────────
 *
 * 1. STRUCTURAL — lib/brain/tools.ts, read as text (the same technique
 *    evals/fast-path.mjs and evals/permission-order.mjs use for files that
 *    cannot be imported by raw Node — tools.ts pulls in @/lib/brain/client360
 *    and others, path aliases raw Node cannot resolve): the client_tickets
 *    case exists, queries the real tickets table, filters by client_id,
 *    defaults to source_class='human' the same way client360.ts's own ticket
 *    fetch does, orders newest-first, and is declared in the brainTools
 *    schema with clientId required. Section 4's live replica is only honest
 *    if it is actually testing what tools.ts really does — this is the check
 *    that keeps the two from drifting apart.
 * 2. STRUCTURAL — lib/brain/client360.ts's own two ticket caps (the 5-row
 *    client-level limit, the 3-row per-website slice) are UNCHANGED. This
 *    tool is additive; nothing about it should have touched the bundled
 *    preview every other agent still relies on.
 * 3. LIVE — permission wiring: assistant_permitted_tools() says client_tickets
 *    is reachable by mira and tickets, and NOT by five other specialists
 *    that never received the grant. eval:sources already proves the registry
 *    is internally consistent; this proves the specific claim 16.F.20 made —
 *    exactly these two agents, nobody else — by name, against the live
 *    database, not by re-deriving it from the same migration file.
 * 4. LIVE — a real client, found by querying (not a hardcoded id that can
 *    404 later): the replicated query logic (kept honest by section 1)
 *    returns correctly shaped rows, respects limit/status/category/
 *    include_machine, refuses a missing clientId, and — the actual point of
 *    building this — surfaces more ticket history than client_360's bundled
 *    5-row preview for a client that has more than five.
 *
 * ── WHY THE LIVE SECTION REPLICATES THE QUERY RATHER THAN IMPORTING IT ──────
 *
 * executeBrainTool (tools.ts) imports @/lib/brain/client360 and other @/
 * aliases raw Node cannot resolve — the same gap fast-path.mjs's header
 * documents for the same file. Section 1 is what stops the replica in
 * section 4 from silently drifting from the real dispatch case: if a future
 * edit changes the table, the filter, the ordering or the cap, section 1
 * fails before section 4's result could be mistaken for still meaning
 * anything.
 *
 * ── WHY THIS IS BINARY (0/1), NOT A THIRD "NOT_EXERCISED" EXIT CODE ─────────
 *
 * This eval is wired into `npm run gate`, and gate runs in CI with no .env
 * at all (.github/workflows/ci.yml: "No .env is provided on purpose"). A
 * fast-path.mjs-style exit 2 for "no live credentials" would make `gate`
 * itself fail in CI on every push. Sections 3-4 follow evals/policy.mjs's own
 * contract instead: no credentials means SKIPPED, logged plainly, counted
 * against neither passed nor failed — the exit code is failed === 0 ? 0 : 1,
 * always.
 *
 * ── EXIT CODES ────────────────────────────────────────────────────────────
 *
 *   0  every check that ran passed (sections 3-4 skipped without credentials)
 *   1  at least one check FAILED
 */
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_PATH = path.join(HERE, "..", "lib", "brain", "tools.ts");
const CLIENT360_PATH = path.join(HERE, "..", "lib", "brain", "client360.ts");

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS  " + name);
  } else {
    failed++;
    console.log("  FAIL  " + name + (detail ? " — " + detail : ""));
  }
}
function section(t) {
  console.log("\n" + t);
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 1 — STRUCTURAL: the real dispatch case has the shape section 4
 * assumes.
 * ═══════════════════════════════════════════════════════════════════════════ */
function sectionOne() {
  section("1. STRUCTURAL — lib/brain/tools.ts's real client_tickets case");

  const toolsRaw = readFileSync(TOOLS_PATH, "utf8");
  const caseMatch = toolsRaw.match(/case "client_tickets": \{([\s\S]*?)\n    \}\n/);
  check("the client_tickets case exists in the dispatch switch", !!caseMatch);
  const body = caseMatch ? caseMatch[1] : "";

  check("queries the real tickets table", /\.from\("tickets"\)/.test(body));
  check("filters by client_id", /\.eq\("client_id",\s*clientId\)/.test(body));
  check(
    "defaults to source_class='human' unless include_machine — same filter client360.ts applies",
    /if \(!includeMachine\) query = query\.eq\("source_class", "human"\);/.test(body)
  );
  check("orders newest-first", /\.order\("created_at",\s*\{\s*ascending:\s*false\s*\}\)/.test(body));
  check("limit is clamped, default 20, hard cap 50", /Math\.min\(Math\.max\(Number\(args\.limit \?\? 20\) \|\| 20, 1\), 50\)/.test(body));
  check("a missing clientId is refused before any query is built", /if \(!clientId\) return \{ error: "clientId is required" \};/.test(body));

  const schemaMatch = toolsRaw.match(/name: "client_tickets"[\s\S]*?required:\s*\[([^\]]*)\]/);
  check("declared in the brainTools schema array", !!schemaMatch);
  check(
    "clientId is the one required parameter",
    !!schemaMatch && /"clientId"/.test(schemaMatch[1]) && schemaMatch[1].trim().replace(/"clientId"\s*,?/, "").trim() === ""
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTION 2 — STRUCTURAL: client360.ts's own ticket caps are untouched.
 * ═══════════════════════════════════════════════════════════════════════════ */
function sectionTwo() {
  section("2. STRUCTURAL — client_360's bundled ticket preview is unchanged (no regression)");

  const raw = readFileSync(CLIENT360_PATH, "utf8");
  check("the client-level 5-row cap is still present", /\.limit\(5\)/.test(raw));
  check("the per-website 3-row slice is still present", /\.slice\(0,\s*3\)/.test(raw));
}

/* ═══════════════════════════════════════════════════════════════════════════
 * SECTIONS 3-4 — LIVE. Requires Supabase credentials; SKIPPED (not failed,
 * not exit 2 — see the file header) when none are present, which is CI's
 * normal state by design (CLAUDE.md).
 * ═══════════════════════════════════════════════════════════════════════════ */

// The exact replica section 1 keeps honest.
async function clientTicketsReplica(supabase, args) {
  const clientId = String(args.clientId ?? "").trim();
  if (!clientId) return { error: "clientId is required" };
  const limit = Math.min(Math.max(Number(args.limit ?? 20) || 20, 1), 50);
  const includeMachine = args.include_machine === true;
  let query = supabase
    .from("tickets")
    .select("id, freshdesk_ticket_id, subject, status, priority, category, created_at, resolved_at, ai_summary")
    .eq("client_id", clientId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (!includeMachine) query = query.eq("source_class", "human");
  const status = String(args.status ?? "").trim();
  if (status) query = query.eq("status", status);
  const category = String(args.category ?? "").trim();
  if (category) query = query.eq("category", category);
  const { data, error } = await query;
  if (error) return { error: "Ticket lookup failed" };
  return {
    tickets: data ?? [],
    count: (data ?? []).length,
    note: (data ?? []).length === limit ? `Showing the ${limit} most recent — there may be more.` : undefined,
  };
}

async function sectionThree(sb) {
  section("3. LIVE — permission wiring: exactly mira and tickets can reach client_tickets");

  const shouldHave = ["mira", "tickets"];
  const shouldNotHave = ["records", "domains", "hosting", "ssl", "troubleshooting", "renewals"];

  for (const key of shouldHave) {
    const { data, error } = await sb.rpc("assistant_permitted_tools", { p_assistant_key: key });
    if (error) {
      check(`${key}: assistant_permitted_tools() succeeds`, false, error.message);
      continue;
    }
    const names = (data ?? []).map((r) => r.tool_name ?? r.name ?? r);
    check(`${key} can reach client_tickets`, names.includes("client_tickets"), JSON.stringify(names));
  }
  for (const key of shouldNotHave) {
    const { data, error } = await sb.rpc("assistant_permitted_tools", { p_assistant_key: key });
    if (error) {
      check(`${key}: assistant_permitted_tools() succeeds`, false, error.message);
      continue;
    }
    const names = (data ?? []).map((r) => r.tool_name ?? r.name ?? r);
    check(`${key} does NOT have client_tickets (never granted it)`, !names.includes("client_tickets"), JSON.stringify(names));
  }
}

async function sectionFour(sb) {
  section("4. LIVE — real client, real tickets, real filters");

  // Found by querying, not hardcoded — a fixture id from today can 404 next
  // month; a "find the client with the most human tickets right now" query
  // cannot.
  const { data: grouped, error: gErr } = await sb
    .from("tickets")
    .select("client_id")
    .eq("source_class", "human")
    .not("client_id", "is", null)
    .limit(2000);
  if (gErr || !grouped || grouped.length === 0) {
    // Not silently skipped: credentials are confirmed present by this point
    // (main() checked before calling this section), so finding zero human
    // tickets anywhere would mean something is genuinely wrong — the wrong
    // database, an unapplied migration — not a benign empty state. Same
    // discipline as CP8 (merge-rules.mjs): an empty result cannot corroborate
    // a "this works" claim by staying quiet about it.
    check("a real client fixture with human ticket history exists", false, gErr ? gErr.message : "0 human tickets with a client_id found live — unexpected for this database");
    return;
  }
  const counts = new Map();
  for (const row of grouped) counts.set(row.client_id, (counts.get(row.client_id) ?? 0) + 1);
  const [clientId, ticketCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (ticketCount < 6) {
    check(
      "the best available fixture has enough history (>5) to prove client_tickets adds more than client_360's preview",
      false,
      `best fixture only has ${ticketCount} human tickets`
    );
    return;
  }

  const r1 = await clientTicketsReplica(sb, { clientId });
  check("default call returns rows, correctly shaped", r1.count > 0 && !r1.error, JSON.stringify(r1.tickets[0] ?? {}));
  if (r1.tickets[0]) {
    const keys = Object.keys(r1.tickets[0]).sort().join(",");
    const expected = ["ai_summary", "category", "created_at", "freshdesk_ticket_id", "id", "priority", "resolved_at", "status", "subject"].join(",");
    check("row shape matches the schema's documented fields exactly", keys === expected, keys);
  }
  const sorted = r1.tickets.every((t, i) => i === 0 || new Date(t.created_at) <= new Date(r1.tickets[i - 1].created_at));
  check("newest-first ordering holds on real data", sorted);

  const r2 = await clientTicketsReplica(sb, { clientId, limit: 3 });
  check("limit is respected", r2.count === 3, `count=${r2.count}`);

  const status = r1.tickets[0]?.status;
  if (status) {
    const r3 = await clientTicketsReplica(sb, { clientId, status, limit: 50 });
    check(`status filter (${status}) returns only matching rows`, r3.tickets.every((t) => t.status === status) && r3.count > 0, `count=${r3.count}`);
  }

  const r4 = await clientTicketsReplica(sb, {});
  check("a missing clientId is refused, no query attempted", r4.error === "clientId is required");

  const { data: preview } = await sb
    .from("tickets")
    .select("id")
    .eq("client_id", clientId)
    .eq("source_class", "human")
    .order("created_at", { ascending: false })
    .limit(5);
  check(
    "genuinely surfaces more history than client_360's bundled 5-row preview",
    r1.count > (preview ?? []).length,
    `client_tickets=${r1.count}, client_360 preview=${(preview ?? []).length}`
  );
}

/* ═══════════════════════════════════════════════════════════════════════════ */

async function main() {
  console.log("\n16.F.20 — CLIENT_TICKETS\n");

  sectionOne();
  sectionTwo();

  const env = loadEnvLocal();
  const hasCredentials = Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  if (!hasCredentials) {
    section("3-4. LIVE — permission wiring and real data");
    console.log("  SKIPPED — no Supabase credentials in this environment (expected in CI / npm run gate).");
    console.log("  Nothing below was checked live. Sections 1-2 above are unaffected — they need no network.");
  } else {
    const sb = v2Client(env); // exits 2 if this is not v2
    await sectionThree(sb);
    await sectionFour(sb);
  }

  console.log(`\n  ${passed} passed · ${failed} failed\n`);

  if (failed > 0) {
    console.log("  FAIL\n");
    process.exitCode = 1;
  } else {
    console.log("  PASS\n");
    process.exitCode = 0;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
