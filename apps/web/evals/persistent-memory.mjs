#!/usr/bin/env node
/**
 * §16.E.18 — PERSISTENT MEMORY: the storage/retrieval mechanism, proven the
 * same way 16.E.17 proved session memory.
 *
 *   node evals/persistent-memory.mjs
 *
 * Proves `lib/brain/persistent-memory.ts`'s own header claims:
 *
 *   1. `resolvePersistentMemoryAccess` — the pure decision — over every
 *      branch: client/website gated on the CLIENT_RECORDS_TOOL signal,
 *      employee gated on self-match OR admin, unfiltered means unfiltered.
 *   2. THE ADVERSARIAL PROOF, against REAL identities and REAL, live-resolved
 *      capabilities — the same pairing 16.E.17.2 used (Rupash; the real
 *      'viewer' role's real client-records-free tool set) plus a second real
 *      employee (Irah) for the employee-kind gate specifically, because that
 *      gate needs a DIFFERENT real person, not merely a downgraded one.
 *   3. `findPersistentMemory`/`resolvePersistentMemory` degrade gracefully
 *      against the REAL live database, where `persistent_memory` (migration
 *      0151) is not yet applied — proven by actually calling them, not by
 *      asserting the try/catch exists.
 *   4. `buildMemoryContextLine` never asserts a 'belief' row as a settled
 *      fact — the actual text is inspected, not merely its length.
 *
 * ── SCOPE, RESTATED ──────────────────────────────────────────────────────
 *
 * This file does not test extraction/inference — there is none to test.
 * `lib/brain/teaching.ts`'s own eval (`evals/teaching.mjs`) proves the
 * STORAGE half (`pickMemoryEntity`/`writeMemory`); this file proves the
 * RETRIEVAL half. Together they cover the claim; neither alone does — the
 * same split `teaching-probe.mjs`/`evals/teaching.mjs` already established
 * for 0141.
 */
import { loadEnvLocal, v2Client } from "../scripts/corpus-measure.mjs";

const {
  resolvePersistentMemoryAccess,
  buildMemoryContextLine,
  findPersistentMemory,
  resolvePersistentMemory,
  CLIENT_RECORDS_TOOL,
  MEMORY_STORE_KINDS,
  MEMORY_ENTITY_KINDS,
} = await import("../lib/brain/persistent-memory.ts");

let pass = 0;
let fail = 0;
const notExercised = [];

function ok(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS  ${name}${detail ? `  — ${detail}` : ""}`);
  } else {
    fail++;
    console.log(`  FAIL  ${name}${detail ? `  — ${detail}` : ""}`);
  }
}
function section(title) {
  console.log(`\n${title}`);
  console.log("─".repeat(78));
}

console.log("\n16.E.18 — PERSISTENT MEMORY: STORE AND RETRIEVE, PERMISSION-CHECKED EVERY TIME\n");

function row(overrides) {
  return {
    entityKind: "client",
    subjectEmployeeId: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Section 1 — the vocabulary itself
// ---------------------------------------------------------------------------
section("1. the declared vocabulary matches migration 0151's own CHECK constraints");

ok(
  "MEMORY_STORE_KINDS is exactly {belief, memory} — never fact/policy/experience (16.E.18.1's rule)",
  MEMORY_STORE_KINDS.length === 2 && MEMORY_STORE_KINDS.includes("belief") && MEMORY_STORE_KINDS.includes("memory"),
  JSON.stringify(MEMORY_STORE_KINDS)
);
ok(
  "MEMORY_ENTITY_KINDS is exactly {client, website, employee}",
  MEMORY_ENTITY_KINDS.length === 3 && ["client", "website", "employee"].every((k) => MEMORY_ENTITY_KINDS.includes(k)),
  JSON.stringify(MEMORY_ENTITY_KINDS)
);
ok("CLIENT_RECORDS_TOOL is 'client_360' — the same tool session-memory.ts's own entity table names for client lookups", CLIENT_RECORDS_TOOL === "client_360");

// ---------------------------------------------------------------------------
// Section 2 — resolvePersistentMemoryAccess, IN MEMORY, over every branch
// ---------------------------------------------------------------------------
section("2. resolvePersistentMemoryAccess — the pure decision, exhaustively");

{
  const r = row({ entityKind: "client" });
  ok(
    "client-kind row: asker WITH client_360 in their allowed tools sees it",
    resolvePersistentMemoryAccess(r, { employeeId: "e1", allowedTools: new Set(["client_360", "knowledge_search"]), isAdmin: false })
  );
}
{
  const r = row({ entityKind: "client" });
  ok(
    "client-kind row: asker WITHOUT client_360 (e.g. the 'viewer' shape) is refused, even as admin=true — admin does not substitute for the tool signal here",
    resolvePersistentMemoryAccess(r, { employeeId: "e1", allowedTools: new Set(["knowledge_search"]), isAdmin: true }) === false
  );
}
{
  const r = row({ entityKind: "website" });
  ok(
    "website-kind row: same CLIENT_RECORDS_TOOL gate as client-kind, not a separate signal",
    resolvePersistentMemoryAccess(r, { employeeId: "e1", allowedTools: new Set(["client_360"]), isAdmin: false }) === true &&
      resolvePersistentMemoryAccess(r, { employeeId: "e1", allowedTools: new Set([]), isAdmin: false }) === false
  );
}
{
  const r = row({ entityKind: "client" });
  ok(
    "client-kind row: allowedTools === undefined means UNFILTERED — same contract session-memory.ts's own resolver uses for a service caller / allow_all",
    resolvePersistentMemoryAccess(r, { employeeId: null, allowedTools: undefined, isAdmin: false }) === true
  );
}
{
  const r = row({ entityKind: "employee", subjectEmployeeId: "emp-A" });
  ok(
    "employee-kind row: the SUBJECT sees their own record, even with an empty tool set and isAdmin=false",
    resolvePersistentMemoryAccess(r, { employeeId: "emp-A", allowedTools: new Set([]), isAdmin: false }) === true
  );
}
{
  // THE PRIMARY ADVERSARIAL PROOF (16.E.18.2), in memory first — mirrors
  // 16.E.17.2's own "different asker, however permissive, still refused".
  const r = row({ entityKind: "employee", subjectEmployeeId: "emp-A" });
  ok(
    "employee-kind row: a DIFFERENT employee, non-admin, is refused OUTRIGHT regardless of how permissive their tool set is",
    resolvePersistentMemoryAccess(r, {
      employeeId: "emp-B",
      allowedTools: new Set(["client_360", "find_client", "website_360", "search_clients", "knowledge_search"]),
      isAdmin: false,
    }) === false
  );
}
{
  const r = row({ entityKind: "employee", subjectEmployeeId: "emp-A" });
  ok(
    "employee-kind row: a DIFFERENT employee WITH admin=true sees it — the oversight case, and the only thing that grants it",
    resolvePersistentMemoryAccess(r, { employeeId: "emp-B", allowedTools: new Set([]), isAdmin: true }) === true
  );
}
{
  const r = row({ entityKind: "employee", subjectEmployeeId: "emp-A" });
  ok(
    "employee-kind row: no current identity at all (machine/unknown caller), not admin: refused — mirrors resolveSessionReference's own 'no identity, no match' guard",
    resolvePersistentMemoryAccess(r, { employeeId: null, allowedTools: undefined, isAdmin: false }) === false
  );
}
{
  const r = row({ entityKind: "employee", subjectEmployeeId: "emp-A" });
  ok(
    "employee-kind row: no current identity, but isAdmin=true (the service-caller shape — ALL_CAPABILITIES already includes admin): sees it",
    resolvePersistentMemoryAccess(r, { employeeId: null, allowedTools: undefined, isAdmin: true }) === true
  );
}
{
  const r = row({ entityKind: "employee", subjectEmployeeId: null });
  ok(
    "employee-kind row with a NULL subjectEmployeeId (should not exist per the DB's own entity_matches_kind CHECK, but this function must still fail closed if it ever sees one): refused for anyone but an admin",
    resolvePersistentMemoryAccess(r, { employeeId: "emp-A", allowedTools: undefined, isAdmin: false }) === false
  );
}

// ---------------------------------------------------------------------------
// Section 3 — buildMemoryContextLine: never asserts a belief as fact
// ---------------------------------------------------------------------------
section("3. buildMemoryContextLine — the injected text itself, not just its presence");

{
  const line = buildMemoryContextLine([]);
  ok("no rows: returns empty string, appends nothing", line === "", JSON.stringify(line));
}
{
  const line = buildMemoryContextLine([
    { storeKind: "belief", content: "This client may be unhappy with response times.", observedAt: null },
    { storeKind: "memory", content: "This client prefers email over phone.", observedAt: null },
  ]);
  ok("a 'belief' row is tagged as an inference, not a confirmed fact, IN THE TEXT ITSELF", /belief, not a confirmed fact/.test(line), line);
  ok("a 'memory' row is tagged as remembered context, not asserted as current truth", /remembered context/.test(line), line);
  ok("both source sentences are actually present verbatim", line.includes("may be unhappy") && line.includes("prefers email"), line);
  ok(
    "the line instructs the reader never to repeat a belief as though it were a system-of-record fact",
    /never repeat it as though it came from a system of record/.test(line),
    line
  );
}
{
  const line = buildMemoryContextLine([{ storeKind: "memory", content: "This domain was escalated last week.", observedAt: "2026-08-18T00:00:00.000Z" }]);
  ok("an observedAt timestamp, when present, is surfaced in the line rather than silently dropped", line.includes("2026-08-18"), line);
}

// ---------------------------------------------------------------------------
// Section 4 — live: real identities, real capabilities, real degradation
// ---------------------------------------------------------------------------
section("4. LIVE — real identities and real capabilities against the real (not-yet-applied) table");

const env = loadEnvLocal();
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("\n  SKIPPED — no Supabase credentials in this environment (expected in CI).\n");
  notExercised.push("the entire live section — no credentials available");
} else {
  const sb = v2Client(env);

  // ---- persistent_memory's OWN liveness, checked rather than assumed -----
  const { error: probeErr } = await sb.from("persistent_memory").select("id").limit(1);
  const TABLE_LIVE = !probeErr;
  console.log(`  persistent_memory live in this database: ${TABLE_LIVE}`);
  if (!TABLE_LIVE) {
    ok(
      "persistent_memory not yet applied — the expected state while this lane runs (told not to `supabase db push`)",
      probeErr?.code === "PGRST205" || /schema cache/i.test(probeErr?.message ?? ""),
      JSON.stringify(probeErr)
    );
  }

  // findPersistentMemory / resolvePersistentMemory called FOR REAL against
  // whatever state the table is actually in — proves the graceful-
  // degradation path with a real network round trip, not a mock.
  const liveFind = await findPersistentMemory(sb, { entityKind: "client", clientId: "00000000-0000-0000-0000-000000000000" });
  ok(
    "findPersistentMemory against the real database returns [] rather than throwing, whatever the table's live state",
    Array.isArray(liveFind) && liveFind.length === 0,
    JSON.stringify(liveFind)
  );
  const liveResolve = await resolvePersistentMemory(sb, {
    entityKind: "client",
    clientId: "00000000-0000-0000-0000-000000000000",
    employeeId: null,
    allowedTools: undefined,
    isAdmin: true,
  });
  ok("resolvePersistentMemory composes the same way, live, with no throw", Array.isArray(liveResolve) && liveResolve.length === 0, JSON.stringify(liveResolve));

  // ---- REAL IDENTITIES ----------------------------------------------------
  const RUPASH_ID = "2a9f6b5b-4aba-4ed1-bdb1-bda5feadcddf"; // super_admin, verified live in session-memory.mjs
  const IRAH_ID = "035ce641-8048-4682-ab53-ef6e02a31382"; // staff, verified live in session-memory.mjs — has client.records, no admin

  const { data: rupashRow } = await sb.from("employees").select("id, email, role_key, active").eq("id", RUPASH_ID).maybeSingle();
  const { data: irahRow } = await sb.from("employees").select("id, email, role_key, active").eq("id", IRAH_ID).maybeSingle();

  if (!rupashRow || !irahRow) {
    notExercised.push("the live identity proofs — Rupash's and/or Irah's employee rows no longer exist (data changed since investigation)");
  } else {
    ok("Rupash's real employee row resolves, active", Boolean(rupashRow.active), JSON.stringify(rupashRow));
    ok("Irah's real employee row resolves, active, genuinely a DIFFERENT person from Rupash", Boolean(irahRow.active) && irahRow.id !== RUPASH_ID, JSON.stringify(irahRow));

    const toolsFor = async (capabilities) =>
      new Set(
        ((await sb.rpc("assistant_permitted_tools", { p_assistant_key: "mira" })).data ?? [])
          .filter((r) => capabilities.includes(r.capability_key))
          .map((r) => r.tool_name)
      );

    const { data: rupashCtx } = await sb.rpc("resolve_access_context", {
      p_lark_open_id: null,
      p_email: rupashRow.email,
      p_assistant_key: "mira",
      p_channel_key: "mira-lark",
    });
    const rupashCaps = rupashCtx?.capabilities ?? [];
    const rupashTools = await toolsFor(rupashCaps);
    const rupashIsAdmin = rupashCaps.includes("admin");
    ok("Rupash's REAL, live-resolved capabilities include admin AND client.records", rupashIsAdmin && rupashTools.has(CLIENT_RECORDS_TOOL), JSON.stringify(rupashCaps));

    const { data: irahCtx } = await sb.rpc("resolve_access_context", {
      p_lark_open_id: null,
      p_email: irahRow.email,
      p_assistant_key: "mira",
      p_channel_key: "mira-lark",
    });
    const irahCaps = irahCtx?.capabilities ?? [];
    const irahTools = await toolsFor(irahCaps);
    const irahIsAdmin = irahCaps.includes("admin");
    ok(
      "Irah's REAL, live-resolved capabilities include client.records but NOT admin — the exact shape this gate needs isolated",
      irahTools.has(CLIENT_RECORDS_TOOL) && !irahIsAdmin,
      JSON.stringify(irahCaps)
    );

    const { data: viewerCaps } = await sb.from("role_capabilities").select("capability_key").eq("role_key", "viewer");
    const viewerCapSet = new Set((viewerCaps ?? []).map((r) => r.capability_key));
    ok("re-verified live: the real 'viewer' role carries neither client.records nor admin today", !viewerCapSet.has("client.records") && !viewerCapSet.has("admin"), JSON.stringify([...viewerCapSet]));
    const viewerTools = await toolsFor([...viewerCapSet]);

    // ---- THE ADVERSARIAL PROOF, CLIENT-KIND, ON REAL CAPABILITIES ----------
    const constructedClientRow = row({ entityKind: "client" });
    ok(
      "REAL Rupash capabilities: sees a client-kind memory",
      resolvePersistentMemoryAccess(constructedClientRow, { employeeId: RUPASH_ID, allowedTools: rupashTools, isAdmin: rupashIsAdmin })
    );
    ok(
      "REAL 'viewer' role's real, client-records-free tool set (same role 16.E.17.2 used): refused a client-kind memory, despite being a genuine live capability set and not a fixture",
      resolvePersistentMemoryAccess(constructedClientRow, { employeeId: null, allowedTools: viewerTools, isAdmin: viewerCapSet.has("admin") }) === false
    );

    // ---- THE ADVERSARIAL PROOF, EMPLOYEE-KIND, ON REAL IDENTITIES ----------
    const memoryAboutRupash = row({ entityKind: "employee", subjectEmployeeId: RUPASH_ID });
    ok(
      "REAL Rupash: sees an employee-kind memory ABOUT HIMSELF, via self-match, independent of his admin capability",
      resolvePersistentMemoryAccess(memoryAboutRupash, { employeeId: RUPASH_ID, allowedTools: new Set([]), isAdmin: false })
    );
    ok(
      "REAL Irah (a genuinely different real person, WITH client.records but WITHOUT admin): refused an employee-kind memory about Rupash — client.records does not substitute for admin here",
      resolvePersistentMemoryAccess(memoryAboutRupash, { employeeId: IRAH_ID, allowedTools: irahTools, isAdmin: irahIsAdmin }) === false
    );
    ok(
      "REAL Rupash (admin=true): sees an employee-kind memory about a DIFFERENT real person (Irah) — the oversight case",
      resolvePersistentMemoryAccess(row({ entityKind: "employee", subjectEmployeeId: IRAH_ID }), { employeeId: RUPASH_ID, allowedTools: rupashTools, isAdmin: rupashIsAdmin })
    );
  }

  notExercised.push(
    "a real end-to-end write-then-read round trip through persistent_memory itself — deliberately not duplicated here. scripts/memory-probe.mjs proves the schema (inside a rolled-back transaction), and evals/teaching.mjs proves writeMemory()'s own live round trip, dynamically detecting whether the table exists yet rather than assuming either way — this suite's own job is resolvePersistentMemoryAccess(), proven above against real identities"
  );
}

console.log(`\n${pass} passed, ${fail} failed`);
if (notExercised.length) {
  console.log("\nNOT EXERCISED:");
  for (const n of notExercised) console.log(`  · ${n}`);
}
console.log("");

process.exitCode = fail === 0 ? 0 : 1;
